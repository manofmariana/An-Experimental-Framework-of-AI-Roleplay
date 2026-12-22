/**
 * 升级 marker 结算（planner 内调用；先于动作与其它标记）。
 *
 * 语义：参与升级 = 有未处理等级（`current > upgraded`，否则整步拒绝）；可用点数 = `bonus`
 * （唯一账本）；`allocations` 按 target 合并后逐条查档内加点目标表（id → vars 相对路径 +
 * 每点增量模式 + 可选门槛），未配置目标/门槛未过 = 整步拒绝；每条按固定值或逐点掷骰得到
 * 增量，一次 applyVarDeltas 把「实例现值 + 增量」写到目标路径；随后 `bonus -= spent` 经
 * setVars 落账。`upgraded` 不在此推进——技能线多轮全部结束后由 planner 一次性置为
 * `current`（升级事件处理完成的水位）。
 *
 * 技能线在预览副本上已算出同一份加点（含掷骰结果）时经 resolved 传入：逐项核对
 * (target, points) 后直接复用其 delta/rolls，不再掷骰（一次升级步只掷一次）。
 *
 * 技能线（升级流程的 LLM 编排在 upgradeFlow.ts）：选中技能/动作由 appendSkillVars
 * 整组追加进 `characters.<cid>.skills` / `characters.<cid>.actions`（读现值 + 追加，
 * 经 applyVarDeltas 同一写入通道）。
 *
 * 只变异传入的 draft/live 视图并返回 VarChange[]；永不持久化。
 */
import { z } from "zod";
import { SkillCandidateOptionSchema, type SkillCandidateOption } from "../agents/skill.js";
import {
  annotateRollsSince,
  markRollCollectorIndex,
  withRollContext,
  type DicePort,
} from "../ports.js";
import type { SkillDefinition } from "../truth/skillsStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, type VarWriteDeps } from "../truth/varWrite.js";
import type { ActionDefinition } from "../truth/actionsStore.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type { SkillRoundSummary, StateDelta, UpgradeMarker } from "../types.js";
import {
  allocDeltaOf,
  allocTargetPath,
  gateState,
  type CompiledProgression,
} from "../vars/progression.js";
import { characterRelPathOf } from "../vars/template.js";
import { readTerminal } from "../vars/tree.js";
import { skillOptionSummary, validateSkillCandidates } from "./skillValidation.js";

export interface UpgradeRuntime {
  progression: CompiledProgression;
  /** varWrite 依赖（模板 + 名称/类别上下文 + 进度配置）。 */
  writeDeps: VarWriteDeps;
  /** 单骰端口（dice 模式逐点求值消费）。 */
  rollDice: DicePort;
}

/** 技能候选子对话摘要（result.upgrade.skills）：按轮记录候选面 + 选中名 + 失败/放弃原因。 */
export interface UpgradeSkillsSummary {
  rounds: SkillRoundSummary[];
}

/**
 * 升级技能子对话的单轮持久数据（result.upgrade.dialogue）：
 * 候选 = 完整技能/动作定义（面板重开后可编辑、step-edit 按名字取用），raw = 该轮两次生成的原文。
 */
export const SkillDialogueRoundSchema = z
  .object({
    options: z.array(SkillCandidateOptionSchema),
    chosen: z.string().min(1).nullable(),
    note: z.string().optional(),
    generationRaw: z.string().optional(),
    choiceRaw: z.string().optional(),
  })
  .strict();
export type SkillDialogueRound = z.infer<typeof SkillDialogueRoundSchema>;

/** 一次升级事件内的完整子对话（不占 seq；选择与写入同属升级步）。 */
export const SkillDialogueSchema = z
  .object({
    cid: z.string().min(1),
    rounds: z.array(SkillDialogueRoundSchema).min(1),
  })
  .strict();
export type SkillDialogue = z.infer<typeof SkillDialogueSchema>;

/** 单条加点的结算结果（result.upgrade.allocations）：target 为配置表 id，delta = 实际增量，dice 模式附逐点结果。 */
export interface UpgradeAllocationResult {
  target: string;
  points: number;
  delta: number;
  rolls?: number[];
}

/** marker 加点按 target 合并（首次出现顺序，点数相加）——结算与编辑重放共用同一口径。 */
export function mergeUpgradeAllocations(
  allocations: readonly { target: string; points: number }[],
): { target: string; points: number }[] {
  const merged: { target: string; points: number }[] = [];
  for (const item of allocations) {
    const existing = merged.find((entry) => entry.target === item.target);
    if (existing === undefined) merged.push({ target: item.target, points: item.points });
    else existing.points += item.points;
  }
  return merged;
}

/** 升级摘要（step result.upgrade 的数据源）。 */
export interface UpgradeSummary {
  level: number;
  spent: number;
  remaining: number;
  allocations: UpgradeAllocationResult[];
  /** 技能流程摘要（无 progression 技能配置或 skillOptions=0 时省略） */
  skills?: UpgradeSkillsSummary;
  /** 完整子对话（技能流程进入时存在；随该步落账技能/动作，之后仍留作重开编辑的底稿） */
  dialogue?: SkillDialogue;
}

export interface UpgradeResult {
  changes: VarChange[];
  upgrade: UpgradeSummary;
}

export function executeUpgradeMarker(
  draft: TruthStores,
  ctx: {
    cid: string;
    marker: UpgradeMarker;
    runtime: UpgradeRuntime;
    /** 预览副本已算好的加点结果（长度与合并后的标记一致时复用，不再掷骰）。 */
    resolved?: UpgradeAllocationResult[];
  },
): UpgradeResult {
  const { cid, marker, runtime, resolved } = ctx;
  const { progression, writeDeps } = runtime;
  const state = draft.characters.get(cid);
  if (state.level.current <= state.level.upgraded) {
    throw new Error(
      `没有待处理的等级：当前等级 ${state.level.current}，已处理 ${state.level.upgraded}（升级入口只看等级差）`,
    );
  }
  // 同一 target 的多次请求合并：首次出现顺序，点数相加
  const merged = mergeUpgradeAllocations(marker.allocations);
  const available = state.bonus;
  const spent = merged.reduce((sum, item) => sum + item.points, 0);
  const targets = merged.map((item) => {
    const target = progression.allocate.find((entry) => entry.id === item.target);
    if (target === undefined) {
      throw new Error(
        `升级目标 "${item.target}" 不在本档加点配置里（可用：${progression.allocate.map((entry) => entry.id).join("、")}）`,
      );
    }
    const gate = gateState(target.gate, state.vars, state.level);
    if (!gate.open) {
      throw new Error(`升级目标 "${item.target}" 未启用：${gate.reason ?? "条件未满足"}`);
    }
    return target;
  });
  if (spent > available) {
    throw new Error(`可分配点数不足：可用 ${available}，本次请求 ${spent}`);
  }
  let results: UpgradeAllocationResult[];
  if (resolved !== undefined) {
    if (resolved.length !== merged.length) throw new Error("加点解析结果与标记不一致");
    for (let i = 0; i < merged.length; i += 1) {
      const item = merged[i]!;
      const prior = resolved[i]!;
      if (prior.target !== item.target || prior.points !== item.points) {
        throw new Error("加点解析结果与标记不一致");
      }
    }
    results = resolved.map((prior) => ({
      target: prior.target,
      points: prior.points,
      delta: prior.delta,
      ...(prior.rolls !== undefined ? { rolls: [...prior.rolls] } : {}),
    }));
  } else {
    results = merged.map((item, index) => {
      const target = targets[index]!;
      const formula = target.mode.kind === "dice" ? target.mode.expr : undefined;
      const mark = markRollCollectorIndex(runtime.rollDice);
      const { delta, rolls } = withRollContext(
        runtime.rollDice,
        {
          source: "upgrade",
          label: `升级加点 · ${target.label}`,
          actorCid: cid,
          ...(formula !== undefined ? { formula } : {}),
        },
        () => allocDeltaOf(target, item.points, runtime.rollDice),
      );
      annotateRollsSince(runtime.rollDice, mark, { total: delta });
      return {
        target: item.target,
        points: item.points,
        delta,
        ...(rolls !== undefined ? { rolls } : {}),
      };
    });
  }
  // 一次落账：每条目标读实例现值（缺 = 0）后写入 现值 + 增量
  const deltas: StateDelta[] = merged.map((item, index) => {
    const target = targets[index]!;
    const targetPath = allocTargetPath(target, cid);
    const rel = characterRelPathOf(targetPath);
    const current =
      rel === undefined
        ? undefined
        : readTerminal(draft.characters.tree(cid), writeDeps.template.character, rel);
    const base = typeof current === "number" ? current : 0;
    return {
      path: targetPath,
      op: "=",
      value: base + results[index]!.delta,
    };
  });
  const changes = applyVarDeltas(draft, deltas, writeDeps);
  // 账本：只扣已发未花；upgraded 由升级事件全部处理完后推进（见 planner）
  changes.push(...draft.characters.setVars(cid, { bonus: available - spent }));
  return {
    changes,
    upgrade: {
      level: state.level.current,
      spent,
      remaining: available - spent,
      allocations: results,
    },
  };
}

/** 一次技能写入：技能数据 + 可选的对应主动技能动作定义（名字与技能名相同）。 */
export interface SkillWrite {
  skill: SkillDefinition;
  action?: ActionDefinition;
}

/**
 * 选中技能落账：`characters.<cid>.skills` 整组 `=` 写（现值 + 追加），带动作时
 * `characters.<cid>.actions` 同样追加；两条写入都经 applyVarDeltas（作者变量同一写入通道：
 * 模板校验 + 从动级联 + VarChange）。
 */
export function appendSkillVars(
  draft: TruthStores,
  cid: string,
  write: SkillWrite,
  deps: VarWriteDeps,
): VarChange[] {
  const vars = draft.characters.get(cid).vars;
  const existingSkills = Array.isArray(vars["skills"]) ? (vars["skills"] as unknown[]) : [];
  const existingActions = Array.isArray(vars["actions"]) ? (vars["actions"] as unknown[]) : [];
  const deltas = [
    { path: `characters.${cid}.skills`, op: "=" as const, value: [...existingSkills, write.skill] },
    ...(write.action === undefined
      ? []
      : [
          {
            path: `characters.${cid}.actions`,
            op: "=" as const,
            value: [...existingActions, write.action],
          },
        ]),
  ];
  return applyVarDeltas(draft, deltas, deps);
}

/** 步 result 里的技能子对话（无 / 旧档 = null）。 */
export function skillDialogueOf(result: unknown): SkillDialogue | null {
  if (result === null || typeof result !== "object") return null;
  const upgrade = (result as { upgrade?: unknown }).upgrade;
  if (upgrade === null || typeof upgrade !== "object") return null;
  const dialogue = (upgrade as { dialogue?: unknown }).dialogue;
  if (dialogue === undefined) return null;
  return SkillDialogueSchema.parse(dialogue);
}

/** 从一份子对话取选中项（按轮序；放弃/空候选跳过）——planner 与 step-edit 共用。 */
export function skillWritesOfDialogue(dialogue: SkillDialogue): SkillWrite[] {
  const writes: SkillWrite[] = [];
  for (const round of dialogue.rounds) {
    if (round.chosen === null) continue;
    const picked = round.options.find((option) => option.skill.name === round.chosen);
    if (picked === undefined) continue;
    writes.push({
      skill: picked.skill,
      ...(picked.action !== undefined ? { action: picked.action } : {}),
    });
  }
  return writes;
}

/**
 * 把一份技能子对话落进 draft（重开 step-edit 与校验共用）：
 * 逐轮框架校验候选（与既有技能、前几轮已选一起编译）→ 选中项经 appendSkillVars 追加；
 * 返回 VarChange[] 与按轮摘要。只变异传入 draft，永不持久化。
 *
 * 编辑后的候选同样过校验：技能四必需键 + 可选 category/角色内唯一/动作八键与作用域唯一/动作名=技能名；
 * 空候选只允许 chosen=null。轮数由调用方保证（不在此扩张）。违规抛错 = 整份对话拒绝。
 */
export function applySkillDialogue(
  draft: TruthStores,
  dialogue: SkillDialogue,
  parsed: ParsedSys,
  deps: VarWriteDeps,
): { changes: VarChange[]; summary: UpgradeSkillsSummary } {
  const maxOptions = parsed.progression?.skillOptions ?? 0;
  const changes: VarChange[] = [];
  const rounds: SkillRoundSummary[] = [];
  for (const round of dialogue.rounds) {
    if (round.options.length === 0) {
      if (round.chosen !== null) {
        throw new Error(`技能子对话第 ${rounds.length + 1} 轮没有候选，却选择了 "${round.chosen}"`);
      }
      rounds.push({ options: [], chosen: null, ...(round.note !== undefined ? { note: round.note } : {}) });
      continue;
    }
    if (round.options.length > maxOptions) {
      throw new Error(
        `技能子对话第 ${rounds.length + 1} 轮候选数 ${round.options.length} 超过进度配置 skillOptions=${maxOptions}`,
      );
    }
    const validated = validateSkillCandidates(
      draft,
      dialogue.cid,
      parsed,
      { options: round.options },
      maxOptions,
    ).options as SkillCandidateOption[];
    const kept = validated.map((option) => ({
      skill: option.skill,
      ...(option.action !== undefined ? { action: option.action } : {}),
    }));
    if (round.chosen !== null) {
      const picked = kept.find((option) => option.skill.name === round.chosen);
      if (picked === undefined) {
        throw new Error(`技能子对话第 ${rounds.length + 1} 轮的选择 "${round.chosen}" 不在候选内`);
      }
      changes.push(
        ...appendSkillVars(
          draft,
          dialogue.cid,
          { skill: picked.skill, ...(picked.action !== undefined ? { action: picked.action } : {}) },
          deps,
        ),
      );
    }
    rounds.push({
      options: kept.map((option) =>
        skillOptionSummary(option as { skill: SkillDefinition; action?: ActionDefinition | undefined }),
      ),
      chosen: round.chosen,
      ...(round.note !== undefined ? { note: round.note } : {}),
    });
  }
  return { changes, summary: { rounds } };
}
