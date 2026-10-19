/**
 * 升级流程（技能线）编排：加点 → 生成候选 → 框架校验 → 二次选择 → 返回待写入项。
 *
 * 在行动者步内、统一效果规划器之前异步执行（不新增 seq、不单独提交）：
 * - 加点先在 draft 副本上结算一次（executeUpgradeMarker）——非法加点在此整步拒绝，
 *   且预览副本 = 生成上下文（面板/等级/属性/可加点项）与候选校验的真相基准；
 *   真正的落账仍由 planner 在 live 上同一步完成（一次提交，无中间态）。
 * - 生成（技能 activation）失败重试一次仍失败 = 本步不做技能（加点照常，note 记原因）；
 *   选择失败/放弃 = 不加技能；中止（LLMAbortedError）直接上抛让步进入 interrupted。
 * - 校验（validateSkillCandidates）在生成 parse 内执行：技能四键 + 角色内 name 唯一 +
 *   动作九键/公式可编译/路径口径（复用 actionsStore 编译）+ 动作名与技能名一致 +
 *   动作名在该角色可见作用域内唯一（公共 ∪ 既有私有）。违规 = 本次生成尝试失败。
 * - 选中的技能/动作由 planner 经 appendSkillVars 与该步其它 changes 一次提交。
 */
import { LLMAbortedError } from "../llm/chatPort.js";
import type { Display } from "../display.js";
import type { RenderHost } from "../compile/render.js";
import { ActionDefinitionSchema, assertActionScopeNameUnique, compileCharacterActions, compileWorldActions, type ActionDefinition } from "../truth/actionsStore.js";
import { compileCharacterSkills, SkillDefinitionSchema, type SkillDefinition } from "../truth/skillsStore.js";
import { cloneTruth, type TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type { SkillOptionSummary, UpgradeMarker } from "../types.js";
import type { CharacterActivation } from "../agents/character.js";
import type { SkillActivation, SkillCandidatePackage } from "../agents/skill.js";
import {
  collectAllocatable,
  executeUpgradeMarker,
  type SkillWrite,
  type UpgradeSkillsSummary,
} from "./upgradeEffects.js";
import { varWriteDepsOf } from "../truth/varWrite.js";

/** 技能流程结果（planner 输入：摘要 + 可选待写入技能）。 */
export interface UpgradeSkillFlowResult {
  summary: UpgradeSkillsSummary;
  write?: SkillWrite;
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
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 执行技能线（无进度配置 / skillOptions=0 / 模板未声明 skills = 不进入）。
 * 返回 undefined = 本步只做加点（无 skills 摘要）。
 */
export async function executeUpgradeFlow(
  deps: UpgradeFlowDeps,
): Promise<UpgradeSkillFlowResult | undefined> {
  const { parsed, cid, marker } = deps;
  const progression = parsed.progression;
  if (progression === null || progression.skillOptions === 0) return undefined;
  // 世界模板不支持技能 = 不进入（否则每次升级都白跑两次 LLM）
  if (!declaresSkills(parsed)) return undefined;

  // 1. 加点在预览副本上先行结算（校验 + 生成上下文基准；live 落账由 planner 完成）
  const preview = cloneTruth(deps.truth);
  const runtime = {
    progression,
    writeDeps: varWriteDepsOf(parsed, new Set(Object.keys(preview.characters.all()))),
  };
  executeUpgradeMarker(preview, { cid, marker, runtime });

  const state = preview.characters.get(cid);
  const existingSkills = compileCharacterSkills(
    state.vars,
    parsed.template,
    `characters.${cid}.vars.skills`,
  ).map((skill) => skill.name);
  const host = deps.buildHost(preview);
  const agent = `skill:${cid}`;

  // 2. 生成候选（parse 内含框架校验 → 失败重试一次）
  deps.display?.agentStart(agent, `── 技能生成 · ${state.name} ──`, deps.seq, deps.activationId);
  let options: readonly ValidatedSkillOption[];
  try {
    const { pkg } = await deps.skill.generate(
      host,
      {
        count: progression.skillOptions,
        existingSkills,
        pendingPoints: state.pending,
        allocatable: collectAllocatable(parsed.template.characterVars, state.vars).map(
          (attribute) => attribute.target,
        ),
        validate: (candidate: SkillCandidatePackage) =>
          validateSkillCandidates(preview, cid, parsed, candidate, progression.skillOptions),
      },
      deps.seq,
      deps.signal,
      deps.display,
    );
    options = pkg.options;
  } catch (err) {
    if (err instanceof LLMAbortedError) throw err;
    return { summary: { options: [], chosen: null, note: `技能生成失败：${errorText(err)}` } };
  } finally {
    deps.display?.agentEnd(agent);
  }

  const summaries = options.map(toSummary);
  if (options.length === 0) {
    return { summary: { options: [], chosen: null, note: "技能生成未返回候选" } };
  }

  // 3. 二次选择（放弃 = choice null；失败 = 不加技能并记原因）
  const chooserAgent = `character:${cid}:upgrade`;
  deps.display?.agentStart(chooserAgent, `── 技能选择 · ${state.name} ──`, deps.seq, deps.activationId);
  let choice: string | null;
  try {
    ({ choice } = await deps.character.upgrade(
      host,
      summaries,
      deps.seq,
      deps.signal,
      deps.display,
    ));
  } catch (err) {
    if (err instanceof LLMAbortedError) throw err;
    return { summary: { options: summaries, chosen: null, note: `技能选择失败：${errorText(err)}` } };
  } finally {
    deps.display?.agentEnd(chooserAgent);
  }

  if (choice === null) return { summary: { options: summaries, chosen: null } };
  const picked = options.find((option) => option.skill.name === choice);
  if (picked === undefined) {
    return {
      summary: { options: summaries, chosen: null, note: `技能选择无效：${choice}` },
    };
  }
  return {
    summary: { options: summaries, chosen: choice },
    write: {
      skill: picked.skill,
      ...(picked.action !== undefined ? { action: picked.action } : {}),
    },
  };
}

/** 校验后的候选（技能/动作定义已过 schema 与编译闸）。 */
interface ValidatedSkillOption {
  skill: SkillDefinition;
  action?: ActionDefinition | undefined;
}

/** 世界模板是否声明了角色 skills（未声明 = 该世界不启用技能线）。 */
function declaresSkills(parsed: ParsedSys): boolean {
  return parsed.template.characterVars.children["skills"]?.kind === "array";
}

function toSummary(option: ValidatedSkillOption): SkillOptionSummary {
  return {
    name: option.skill.name,
    describe: option.skill.describe,
    effects: option.skill.effects,
    ...(option.action !== undefined ? { action: option.action.name } : {}),
  };
}

/**
 * 框架侧候选校验（生成 parse 内调用，违规抛错 → 统一重试通道）：
 * 取前 maxOptions 个；技能四键 schema + 角色内重名 + 动作九键/编译/路径口径 +
 * 动作名等于技能名 + 动作名在角色可见作用域内唯一（公共不得重名，候选间不得重名）。
 */
export function validateSkillCandidates(
  truth: TruthStores,
  cid: string,
  parsed: ParsedSys,
  pkg: SkillCandidatePackage,
  maxOptions: number,
): SkillCandidatePackage {
  const kept = pkg.options.slice(0, Math.max(1, maxOptions));
  if (kept.length === 0) throw new Error("技能生成未返回候选");
  const state = truth.characters.get(cid);
  const vars = state.vars;
  const template = parsed.template;
  const at = `characters.${cid}.vars`;
  const existingSkills = Array.isArray(vars["skills"]) ? (vars["skills"] as unknown[]) : [];
  const existingActions = Array.isArray(vars["actions"]) ? (vars["actions"] as unknown[]) : [];

  const options: ValidatedSkillOption[] = kept.map((option) => {
    const skill = SkillDefinitionSchema.parse(option.skill);
    if (option.action === undefined) return { skill };
    const action = ActionDefinitionSchema.parse(option.action);
    if (action.name !== skill.name) {
      throw new Error(`动作名 "${action.name}" 必须等于技能名 "${skill.name}"（主动技能与动作按名字一一对应）`);
    }
    return { skill, action };
  });

  // 技能名角色内唯一（与既有 skills 一起整组编译）
  compileCharacterSkills(
    { ...vars, skills: [...existingSkills, ...options.map((option) => option.skill)] },
    template,
    `${at}.skills`,
  );

  const actions = options.flatMap((option) => (option.action === undefined ? [] : [option.action]));
  if (actions.length > 0) {
    // 动作定义九键/公式/路径口径（与既有私有定义一起整组编译；来源内 id/name 唯一）
    const privateSet = compileCharacterActions(
      { ...vars, actions: [...existingActions, ...actions] },
      template,
      `${at}.actions`,
    );
    // 执行者可见作用域内名字唯一：私有不得与公共重名（跨角色私有可同名）
    const publicSet = compileWorldActions(truth.world.world, template);
    assertActionScopeNameUnique(publicSet, privateSet, `${at}.actions`);
  }

  return { options };
}
