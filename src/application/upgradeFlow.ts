/**
 * 升级流程（技能线）编排：一次升级事件内连续 n 轮「生成候选 → 框架校验 → 选择」。
 *
 * 在行动者步内、统一效果规划器之前异步执行（不新增 seq、不单独提交）：
 * - 加点先在 draft 副本上结算一次（executeUpgradeMarker）——非法加点在此整步拒绝，
 *   且预览副本 = 生成上下文（面板/等级/属性/可分配点数）与候选校验的真相基准；
 *   预览算出的逐条 delta/rolls 随结果返回，planner 在 live 上原样复用（一次升级步只掷一次骰）；
 *   加点/技能/upgraded 均由 planner 在该步一次提交；result 另留完整子对话。
 * - 轮数 = `max(0, level.current − level.upgraded)`（升级处理前的差值）：一次升级事件内
 *   连续跑 n 轮；每轮 = 生成（候选数 skillOptions）→ 玩家界面选择 / NPC 契约选择 →
 *   记录本轮。后续轮次的生成与选择输入显式携带前几轮的候选与最终选择摘要。
 * - 所有轮结束后返回按轮摘要 + 完整 SkillDialogue：planner 把选中技能/动作连同加点、
 *   upgraded 在该步一次提交，并把 skills 摘要 + dialogue 写进 result（不额外落账）。
 * - 单轮生成（含校验）重试一次仍失败 = 该轮无技能（note 记原因），继续下一轮；
 *   选择失败 = chosen:null + note，放弃 = chosen:null 无 note；中止（LLMAbortedError）
 *   直接上抛让步进入 interrupted。
 * - 校验（validateSkillCandidates）在生成 parse 内执行：技能四必需键 + 可选 category + 角色内 name 唯一 +
 *   动作八键/公式可编译/路径口径（复用 actionsStore 编译）+ 动作名与技能名一致 +
 *   动作名在该角色可见作用域内唯一（公共 ∪ 既有私有，含前几轮已选）。
 *   违规 = 本次生成尝试失败。
 */
import { LLMAbortedError } from "../llm/chatPort.js";
import type { Display } from "../display.js";
import type { RenderHost } from "../compile/render.js";
import type { DicePort } from "../ports.js";
import { compileCharacterSkills } from "../truth/skillsStore.js";
import { cloneTruth, type TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type {
  PreviousSkillRound,
  SkillRoundSummary,
  UpgradeMarker,
} from "../types.js";
import type { CharacterActivation } from "../agents/character.js";
import type { SkillActivation, SkillCandidatePackage } from "../agents/skill.js";
import { openAllocTargets } from "../vars/progression.js";
import {
  appendSkillVars,
  executeUpgradeMarker,
  type SkillDialogue,
  type SkillDialogueRound,
  type SkillWrite,
  type UpgradeAllocationResult,
  type UpgradeSkillsSummary,
} from "./upgradeEffects.js";
import { skillOptionSummary, validateSkillCandidates, type ValidatedSkillOption } from "./skillValidation.js";
import { varWriteDepsOf } from "../truth/varWrite.js";

/** 技能流程结果（planner 输入：按轮摘要 + 完整子对话 + 预览副本算出的加点结果）。 */
export interface UpgradeSkillFlowResult {
  summary: UpgradeSkillsSummary;
  /** 完整子对话（无轮次时省略） */
  dialogue?: SkillDialogue;
  /** 预览副本上结算出的加点结果（planner 在 live 上复用它，不重复掷骰） */
  allocations: UpgradeAllocationResult[];
}

export interface UpgradeFlowDeps {
  /** live 真相（加点预览走 clone，不在此变异） */
  truth: TruthStores;
  /** 档内 sys 严格解析产物（进度配置 + 模板 + 注册表） */
  parsed: ParsedSys;
  cid: string;
  marker: UpgradeMarker;
  seq: number;
  signal: AbortSignal;
  skill: SkillActivation;
  character: CharacterActivation;
  /** 逐次投影（入参 truth 可为预览副本） */
  buildHost: (truth: TruthStores) => RenderHost;
  display?: Display | undefined;
  /** 当前步 activation ID（嵌套调用的流式身份与 stop 定向中止共用） */
  activationId: string;
  /** 单骰端口（加点预览的 dice 目标消费一次） */
  rollDice: DicePort;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 执行技能线（无进度配置 / skillOptions=0 / 模板未声明 skills = 不进入）。
 * 返回 undefined = 本步只做加点（无 skills 摘要，planner 直接推进 upgraded）。
 */
export async function executeUpgradeFlow(
  deps: UpgradeFlowDeps,
): Promise<UpgradeSkillFlowResult | undefined> {
  const { parsed, cid, marker } = deps;
  const progression = parsed.progression;
  if (progression === null || progression.skillOptions === 0) return undefined;
  // 世界模板不支持技能 = 不进入（否则每次升级都白跑 LLM）
  if (!declaresSkills(parsed)) return undefined;

  // 1. 加点在预览副本上先行结算（校验 + 生成上下文基准；live 落账由 planner 复用同一份结果）
  const preview = cloneTruth(deps.truth);
  const writeDeps = varWriteDepsOf(parsed, new Set(Object.keys(preview.characters.all())));
  const previewed = executeUpgradeMarker(preview, {
    cid,
    marker,
    runtime: { progression, writeDeps, rollDice: deps.rollDice },
  });
  const allocations = previewed.upgrade.allocations;

  // 2. 轮数 = 升级处理前的等级差（upgraded 尚未推进）
  const state = preview.characters.get(cid);
  const totalRounds = Math.max(0, Math.floor(state.level.current - state.level.upgraded));
  if (totalRounds === 0) return { summary: { rounds: [] }, allocations };

  const summaries: SkillRoundSummary[] = [];
  const dialogueRounds: SkillDialogueRound[] = [];

  for (let round = 1; round <= totalRounds; round += 1) {
    const previous = previousRoundsOf(summaries);
    const record = await runSkillRound(deps, preview, {
      round,
      totalRounds,
      previous,
    });
    summaries.push(record.summary);
    dialogueRounds.push(record.dialogue);
    if (record.write !== undefined) {
      // 下一轮的校验与上下文以本轮已选为基准（只为校验追加到预览副本，不落盘）
      appendSkillVars(preview, cid, record.write, writeDeps);
    }
  }

  return { summary: { rounds: summaries }, dialogue: { cid, rounds: dialogueRounds }, allocations };
}

/** 前几轮摘要（候选名 + 最终选择/放弃/失败原因），作为后续轮次的显式输入。 */
function previousRoundsOf(rounds: readonly SkillRoundSummary[]): PreviousSkillRound[] {
  return rounds.map((round, index) => ({
    round: index + 1,
    candidates: round.options.map((option) => option.name),
    chosen: round.chosen,
    ...(round.note !== undefined ? { note: round.note } : {}),
  }));
}

/** 单轮产物：本轮摘要 + 完整对话记录 + 选中技能的待写入项（未选 = 无）。 */
interface RoundOutcome {
  summary: SkillRoundSummary;
  dialogue: SkillDialogueRound;
  write?: SkillWrite;
}

/**
 * 单轮：生成候选（框架校验在 parse 内）→ 角色单选或放弃 → 返回本轮记录。
 * 生成失败（重试后仍失败）记 note 并返回空候选；选择失败/无效记 note；
 * 放弃 = chosen:null 无 note；中止直接上抛。
 */
async function runSkillRound(
  deps: UpgradeFlowDeps,
  preview: TruthStores,
  ctx: {
    round: number;
    totalRounds: number;
    previous: readonly PreviousSkillRound[];
  },
): Promise<RoundOutcome> {
  const { parsed, cid } = deps;
  const progression = parsed.progression!;
  const state = preview.characters.get(cid);
  const existingSkills = compileCharacterSkills(
    state.vars,
    parsed.template,
    `characters.${cid}.skills`,
  ).map((skill) => skill.name);
  const host = deps.buildHost(preview);
  const label = `${ctx.round}/${ctx.totalRounds}`;
  const agent = `skill:${cid}`;

  // 1. 生成候选（parse 内含框架校验 → 失败重试一次）
  deps.display?.agentStart(agent, `── 技能生成 · 第 ${label} 轮 · ${state.name} ──`, deps.seq, deps.activationId);
  let generationRaw = "";
  let options: readonly ValidatedSkillOption[];
  try {
    const generated = await deps.skill.generate(
      host,
      {
        count: progression.skillOptions,
        existingSkills,
        availablePoints: state.bonus,
        allocatable: openAllocTargets(progression.allocate, state.vars, state.level).map((target) => target.label),
        previousRounds: ctx.previous,
        validate: (candidate: SkillCandidatePackage) =>
          validateSkillCandidates(preview, cid, parsed, candidate, progression.skillOptions),
      },
      deps.seq,
      deps.signal,
      deps.display,
    );
    generationRaw = generated.raw;
    options = generated.pkg.options;
  } catch (err) {
    if (err instanceof LLMAbortedError) throw err;
    const note = `技能生成失败：${errorText(err)}`;
    return {
      summary: { options: [], chosen: null, note },
      dialogue: { options: [], chosen: null, note },
    };
  } finally {
    deps.display?.agentEnd(agent);
  }

  const summaries = options.map(skillOptionSummary);
  if (options.length === 0) {
    const note = "技能生成未返回候选";
    return {
      summary: { options: [], chosen: null, note },
      dialogue: { options: [], chosen: null, note, ...(generationRaw !== "" ? { generationRaw } : {}) },
    };
  }

  // 2. 本轮二次选择：玩家走交互端口（Web），NPC 走 character.upgrade 契约；
  //    无交互端口（CLI/headless）= 回落 AI，保持既有行为。
  let choice: string | null;
  let choiceRaw: string | undefined;
  const playerChooses = state.isPlayer && deps.display?.skillChoice !== undefined;
  const chooserAgent = `character:${cid}:upgrade`;
  if (!playerChooses) {
    deps.display?.agentStart(
      chooserAgent,
      `── 技能选择 · 第 ${label} 轮 · ${state.name} ──`,
      deps.seq,
      deps.activationId,
    );
  }
  try {
    if (playerChooses) {
      choice = await deps.display!.skillChoice!(
        {
          cid,
          name: state.name,
          round: ctx.round,
          totalRounds: ctx.totalRounds,
          options: summaries,
          previous: ctx.previous,
        },
        deps.signal,
      );
    } else {
      const result = await deps.character.upgrade(
        host,
        summaries,
        deps.seq,
        deps.signal,
        deps.display,
        ctx.previous,
      );
      choice = result.choice;
      choiceRaw = result.raw;
    }
  } catch (err) {
    if (err instanceof LLMAbortedError) throw err;
    const note = `技能选择失败：${errorText(err)}`;
    return {
      summary: { options: summaries, chosen: null, note },
      dialogue: {
        options: [...options],
        chosen: null,
        note,
        ...(generationRaw !== "" ? { generationRaw } : {}),
      },
    };
  } finally {
    if (!playerChooses) deps.display?.agentEnd(chooserAgent);
  }

  const baseDialogue: SkillDialogueRound = {
    options: [...options],
    chosen: null,
    ...(generationRaw !== "" ? { generationRaw } : {}),
    ...(choiceRaw !== undefined ? { choiceRaw } : {}),
  };
  if (choice === null) {
    return { summary: { options: summaries, chosen: null }, dialogue: baseDialogue };
  }
  const picked = options.find((option) => option.skill.name === choice);
  if (picked === undefined) {
    const note = `技能选择无效：${choice}`;
    return {
      summary: { options: summaries, chosen: null, note },
      dialogue: { ...baseDialogue, note },
    };
  }
  return {
    summary: { options: summaries, chosen: choice },
    dialogue: { ...baseDialogue, chosen: choice },
    write: {
      skill: picked.skill,
      ...(picked.action !== undefined ? { action: picked.action } : {}),
    },
  };
}

/** 世界模板是否声明了角色 skills（未声明 = 该世界不启用技能线）。 */
function declaresSkills(parsed: ParsedSys): boolean {
  return parsed.template.characterVars.children["skills"]?.kind === "array";
}
