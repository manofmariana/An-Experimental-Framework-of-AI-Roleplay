/**
 * 升级 marker 结算（planner 内调用；先于动作与其它标记）。
 *
 * 语义：参与升级 = 有未处理等级（`current > upgraded`，否则整步拒绝）；可用点数 = `bonus`
 * （唯一账本）；每个 `target` 解析到 `vars.stats.<target>.origin`
 * （number 末端），按 `points × perPoint` 累加；随后 `bonus -= spent` 经 setVars 落账。
 * `upgraded` 不在此推进——技能线多轮全部结束后由 planner 一次性置为 `current`
 * （升级事件处理完成的水位）。非法（无配置/超池/目标未声明）= 抛错整步拒绝。
 *
 * 技能线（升级流程的 LLM 编排在 upgradeFlow.ts）：选中技能/动作由 appendSkillVars
 * 整组追加进 `vars.skills` / `vars.actions`（读现值 + 追加，经 applyVarDeltas 同一写入通道）。
 *
 * 只变异传入的 draft/live 视图并返回 VarChange[]；永不持久化。
 */
import { z } from "zod";
import { SkillCandidateOptionSchema, type SkillCandidateOption } from "../agents/skill.js";
import type { SkillDefinition } from "../truth/skillsStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, type VarWriteDeps } from "../truth/varWrite.js";
import type { ActionDefinition } from "../truth/actionsStore.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type { SkillRoundSummary, UpgradeAllocation, UpgradeMarker } from "../types.js";
import type { CompiledProgression } from "../vars/progression.js";
import { readTerminal } from "../vars/tree.js";
import type { ContainerDecl, TerminalDecl } from "../vars/template.js";
import { skillOptionSummary, validateSkillCandidates } from "./skillValidation.js";

export interface UpgradeRuntime {
  progression: CompiledProgression;
  /** varWrite 依赖（模板 + 名称/类别上下文 + 进度配置）。 */
  writeDeps: VarWriteDeps;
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

/** 升级摘要（step result.upgrade 的数据源）。 */
export interface UpgradeSummary {
  level: number;
  spent: number;
  remaining: number;
  allocations: UpgradeAllocation[];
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
  ctx: { cid: string; marker: UpgradeMarker; runtime: UpgradeRuntime },
): UpgradeResult {
  const { cid, marker, runtime } = ctx;
  const { progression, writeDeps } = runtime;
  const state = draft.characters.get(cid);
  if (state.level.current <= state.level.upgraded) {
    throw new Error(
      `没有待处理的等级：当前等级 ${state.level.current}，已处理 ${state.level.upgraded}（升级入口只看等级差）`,
    );
  }
  const available = state.bonus;
  const spent = marker.allocations.reduce((sum, item) => sum + item.points, 0);
  if (spent > available) {
    throw new Error(`可分配点数不足：可用 ${available}，本次请求 ${spent}`);
  }
  const deltas = marker.allocations.map((item) => allocDelta(cid, item, progression, writeDeps));
  const changes = applyVarDeltas(draft, deltas, writeDeps);
  // 账本：只扣已发未花；upgraded 由升级事件全部处理完后推进（见 planner）
  changes.push(...draft.characters.setVars(cid, { bonus: available - spent }));
  return {
    changes,
    upgrade: {
      level: state.level.current,
      spent,
      remaining: available - spent,
      allocations: marker.allocations,
    },
  };
}

/** 一次技能写入：技能数据 + 可选的对应主动技能动作定义（名字与技能名相同）。 */
export interface SkillWrite {
  skill: SkillDefinition;
  action?: ActionDefinition;
}

/**
 * 选中技能落账：`vars.skills` 整组 `=` 写（现值 + 追加），带动作时 `vars.actions` 同样追加；
 * 两条写入都经 applyVarDeltas（author vars 同一写入通道：模板校验 + 从动级联 + VarChange）。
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
    { path: `characters.${cid}.vars.skills`, op: "=" as const, value: [...existingSkills, write.skill] },
    ...(write.action === undefined
      ? []
      : [
          {
            path: `characters.${cid}.vars.actions`,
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
 * 编辑后的候选同样过校验：技能四键/角色内唯一/动作八键与作用域唯一/动作名=技能名；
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

/** 单条加点 → `characters.{cid}.vars.stats.<target>.origin` 的 += delta（先按声明校验）。 */function allocDelta(
  cid: string,
  item: UpgradeAllocation,
  progression: CompiledProgression,
  deps: VarWriteDeps,
): { path: string; op: "+="; value: number } {
  resolveOriginDecl(deps.template.characterVars, item.target);
  return {
    path: `characters.${cid}.vars.stats.${item.target}.origin`,
    op: "+=",
    value: item.points * progression.perPoint,
  };
}

/** 声明侧解析 `stats.<target>.origin`：必须是 number 末端。 */
function resolveOriginDecl(root: ContainerDecl, target: string): TerminalDecl {
  let node: unknown = root;
  for (const key of ["stats", ...target.split("."), "origin"]) {
    if (typeof node !== "object" || node === null || (node as { kind?: string }).kind !== "container") {
      throw new Error(`升级目标 "${target}" 不可用：路径不可解析`);
    }
    const child = (node as ContainerDecl).children[key];
    if (child === undefined) throw new Error(`升级目标 "${target}" 未在变量模板中声明（缺 "${key}"）`);
    node = child;
  }
  const decl = node as { kind: string; valueType?: string };
  if (decl.kind !== "terminal" || decl.valueType !== "number") {
    throw new Error(`升级目标 "${target}" 的 origin 不是 number 末端`);
  }
  return decl as TerminalDecl;
}

/** 只读校验（面板/测试共用）：目标是否可加点（声明 + 实例值均为 number）。 */
export function isAllocatable(stores: TruthStores, cid: string, target: string, deps: VarWriteDeps): boolean {
  try {
    resolveOriginDecl(deps.template.characterVars, target);
    const value = readTerminal(stores.characters.get(cid).vars, deps.template.characterVars, `stats.${target}.origin`);
    return typeof value === "number";
  } catch {
    return false;
  }
}

/** 可加点属性（面板枚举）：target = stats 下相对路径，origin/max/current 为实例当前值。 */
export interface AllocatableAttribute {
  target: string;
  origin: number;
  max?: number;
  current?: number;
}

/** 枚举 `stats` 子树下所有名为 origin 的 number 末端（有实例才列出；数组分支跳过）。 */
export function collectAllocatable(template: ContainerDecl, instance: unknown): AllocatableAttribute[] {
  const stats = template.children["stats"];
  if (stats === undefined || stats.kind !== "container") return [];
  const root = isPlainRecord(instance) ? instance["stats"] : undefined;
  const out: AllocatableAttribute[] = [];
  walk(stats, root, [], out);
  return out;
}

function walk(
  node: ContainerDecl,
  instance: unknown,
  trail: readonly string[],
  out: AllocatableAttribute[],
): void {
  const record = isPlainRecord(instance) ? instance : {};
  for (const [key, child] of Object.entries(node.children)) {
    const childInst = record[key];
    if (child.kind === "container") {
      walk(child, childInst, [...trail, key], out);
      continue;
    }
    if (key !== "origin" || child.kind !== "terminal" || child.valueType !== "number") continue;
    if (trail.length === 0) continue;
    const origin = terminalNumber(childInst);
    if (origin === undefined) continue;
    const max = terminalNumber(record["max"]);
    const current = terminalNumber(record["current"]);
    out.push({
      target: trail.join("."),
      origin,
      ...(max === undefined ? {} : { max }),
      ...(current === undefined ? {} : { current }),
    });
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function terminalNumber(value: unknown): number | undefined {
  if (!isPlainRecord(value)) return undefined;
  const raw = value["value"];
  return typeof raw === "number" ? raw : undefined;
}
