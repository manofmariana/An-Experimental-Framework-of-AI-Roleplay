/**
 * 持续效果生命周期规划器（application 层，纯内存变异产出标准 VarChange[]）。
 *
 * - `applyStatusEffect`：免疫校验 → 施加豁免（negate / half）→ 计算时间锚 →
 *   同 id 叠层/刷新写入 `characters.<cid>.statuses[]` → 一次性 `delay_timer` 推迟宿主 `timer`；
 * - `settleTimeStatuses`：在轻量内存草稿层上按自动耦合判定分流 `batch`（O(1) 快进）与
 *   `step`（共同时间轴逐事件推演 + 触发器联动 + 中途 `trigger_gm` 即停），末尾输出合并后的净 `VarChange[]`；
 * - `settleTurnStatuses`：角色自己行动结束时对该角色执行 `fixed_turns` 周期效果与到期清算；
 * - 末尾按需调用 `reconcileDeadCharacters` 与 `rederiveGroups`，全变更经标准 `VarChange[]` 保证回溯可逆。
 */
import {
  annotateRollsSince,
  markRollCollectorIndex,
  withRollContext,
  type DicePort,
} from "../ports.js";
import type { FormulaValue } from "../shared/formula.js";
import {
  buildWorkingSetItemNode,
  CharactersStore,
  type CharacterTree,
} from "../truth/charactersStore.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys, SysStore, type SysFile } from "../truth/sysStore.js";
import { getByPath, makeVarChange, type VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, bindCascade, varWriteDepsOf, writeVars, type VarWriteDeps } from "../truth/varWrite.js";
import { WorldStore, type StateTree } from "../truth/worldStore.js";
import { compileScopedFormula } from "../vars/activeWhen.js";
import { buildDerivedPlan } from "../vars/derived.js";
import { resolveNodeOverlay } from "../vars/refs.js";
import {
  normalizeHostTagExtend,
  normalizeTagExtend,
  type HostTagExtendInput,
  type TagChains,
  type TagExtendInput,
} from "../tags/evaluate.js";
import { decodeRawValueRouteFields, splitRoutePath } from "../vars/routing.js";
import {
  effectiveTickModeOf,
  evalStatusFormula,
  evalStatusSaveCheck,
  isActorActionBlockedByStatus,
  readCharacterStatuses,
  resolveStatusEffectNode,
  type ResolvedStatusEffect,
  type StatusDurationMode,
  type StatusExpireAction,
  type StatusFormulaScope,
  type StatusPeriodicEffect,
  type StatusPeriodicSaveMode,
  type StatusSaveOnPass,
  type StatusTickMode,
} from "../vars/statusEffects.js";
import { characterEvalScope } from "../vars/systemChar.js";
import type { DeclNode } from "../vars/template.js";
import { isShellInstance, resolvePath } from "../vars/tree.js";
import {
  reconcileDeadCharacters,
  rederiveGroups,
  registerTimeStatusSettler,
} from "./scheduleEffects.js";

export interface TimeTickUiEvent {
  event: string;
  payload: Record<string, unknown>;
  triggerId: string;
  bindingKey?: string;
}

export type TimeTickTriggerEvaluator = (
  truth: TruthStores,
  options?: {
    rollDice?: DicePort;
    parsedSys?: ReturnType<typeof parseSys>;
    deps?: VarWriteDeps;
  },
) => { changes: VarChange[]; uiEvents: TimeTickUiEvent[]; triggerGm: boolean };

export interface SettleTimeStatusesOptions {
  evaluateTriggers?: TimeTickTriggerEvaluator;
}

export interface SettleTimeStatusesResult {
  changes: VarChange[];
  triggeredGm: boolean;
  uiEvents: TimeTickUiEvent[];
}

let registeredTimeTickTriggerEvaluator: TimeTickTriggerEvaluator | null = null;

/** 注册定长状态时间轴推演期间的触发器求值回调（由 triggerEffects 模块加载时注册，避免循环依赖）。 */
export function registerTimeTickTriggerEvaluator(evaluator: TimeTickTriggerEvaluator): void {
  registeredTimeTickTriggerEvaluator = evaluator;
}

export type StatusStackMode = "refresh" | "stack" | "ignore" | "add_separate";

export interface ApplyStatusInput {
  id?: string;
  name?: string;
  describe?: string;
  source_cid?: string | null;
  stacks?: number;
  enabled?: boolean;
  duration_mode?: StatusDurationMode;
  durationMinutes?: number;
  expires_at?: number | null;
  remaining_turns?: number | null;
  tick_interval?: number | null;
  next_tick_at?: number | null;
  tick_mode?: StatusTickMode;
  wake_scheduler?: boolean;
  turns_until_tick?: number | null;
  on_expire?: StatusExpireAction;
  block_action?: boolean;
  delay_timer?: number | null;
  attachtags?: string[];
  removetags?: string[];
  attachabilities?: string[];
  removeabilities?: string[];
  host_extend_tags?: HostTagExtendInput;
  immune_tags?: string[];
  modifiers?: string[];
  periodic_effects?: StatusPeriodicEffect[];
  routes?: Array<{
    source: string;
    mode: string;
    direction: string;
    target: string;
    threshold: string | number;
    ratio?: number | null;
    priority?: number | null;
  }>;
  apply_save?: {
    formula: string;
    dc: number;
    on_pass?: StatusSaveOnPass;
  };
  periodic_save?: {
    formula: string;
    dc: number;
    interval_mode?: StatusPeriodicSaveMode;
  };
  ref?: string;
  active_when?: string;
  tags?: TagChains;
  detags?: string[];
  extend_tags?: TagExtendInput;
  stackMode?: StatusStackMode;
}

export interface ApplyStatusResult {
  applied: boolean;
  reason?: "dead" | "immune" | "saved";
  halfEffect?: boolean;
  changes: VarChange[];
}

const MAX_TIME_SIM_STEPS = 10000;
const TRIGGER_KEYWORDS = new Set(["true", "false", "null", "and", "or", "not"]);
const ROOT_ONLY_NAMES = new Set(["characters", "world", "sys"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function writeDepsOf(truth: TruthStores): VarWriteDeps {
  return varWriteDepsOf(parseSys(truth.sys.saveData()), new Set(truth.characters.cids()));
}

function buildScope(
  truth: TruthStores,
  targetCid: string,
  selfNode: unknown,
  sourceCid: string | null,
): StatusFormulaScope {
  const ownerRoot = characterEvalScope(truth.characters.tree(targetCid), truth.world.world);
  const sourceRoot =
    sourceCid !== null && truth.characters.trees()[sourceCid] !== undefined
      ? characterEvalScope(truth.characters.tree(sourceCid), truth.world.world)
      : undefined;
  return {
    selfNode,
    ownerRoot,
    ...(sourceRoot !== undefined ? { sourceRoot } : {}),
    worldRoot: truth.world.world,
  };
}

function rawStatusesArray(truth: TruthStores, cid: string): unknown[] {
  const raw = truth.characters.tree(cid)["statuses"];
  return Array.isArray(raw) ? [...raw] : [];
}

function buildStatusRawEntry(
  spec: ApplyStatusInput,
  sourceCid: string | null,
  overrides: {
    stacks?: number;
    expires_at?: number | null;
    remaining_turns?: number | null;
    next_tick_at?: number | null;
    turns_until_tick?: number | null;
  },
): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (spec.ref !== undefined) entry["ref"] = spec.ref;
  if (spec.active_when !== undefined) entry["active_when"] = spec.active_when;
  if (spec.tags !== undefined && spec.tags.length > 0) entry["tags"] = spec.tags;
  if (spec.detags !== undefined && spec.detags.length > 0) entry["detags"] = spec.detags;
  if (spec.extend_tags !== undefined) entry["extend_tags"] = normalizeTagExtend(spec.extend_tags);

  if (spec.id !== undefined) entry["id"] = spec.id;
  if (spec.name !== undefined) entry["name"] = spec.name;
  if (spec.describe !== undefined) entry["describe"] = spec.describe;
  if (sourceCid !== null || spec.source_cid === null) entry["source_cid"] = sourceCid;
  if (overrides.stacks !== undefined) entry["stacks"] = overrides.stacks;
  else if (spec.stacks !== undefined) entry["stacks"] = spec.stacks;
  if (spec.enabled !== undefined) entry["enabled"] = spec.enabled;
  if (spec.duration_mode !== undefined) entry["duration_mode"] = spec.duration_mode;
  if (overrides.expires_at !== undefined) entry["expires_at"] = overrides.expires_at;
  else if (spec.expires_at !== undefined) entry["expires_at"] = spec.expires_at;
  if (overrides.remaining_turns !== undefined) entry["remaining_turns"] = overrides.remaining_turns;
  else if (spec.remaining_turns !== undefined) entry["remaining_turns"] = spec.remaining_turns;
  if (spec.tick_interval !== undefined) entry["tick_interval"] = spec.tick_interval;
  if (overrides.next_tick_at !== undefined) entry["next_tick_at"] = overrides.next_tick_at;
  else if (spec.next_tick_at !== undefined) entry["next_tick_at"] = spec.next_tick_at;
  if (spec.tick_mode !== undefined) entry["tick_mode"] = spec.tick_mode;
  if (spec.wake_scheduler !== undefined) entry["wake_scheduler"] = spec.wake_scheduler;
  if (overrides.turns_until_tick !== undefined) entry["turns_until_tick"] = overrides.turns_until_tick;
  else if (spec.turns_until_tick !== undefined) entry["turns_until_tick"] = spec.turns_until_tick;
  if (spec.on_expire !== undefined) entry["on_expire"] = spec.on_expire;
  if (spec.block_action !== undefined) entry["block_action"] = spec.block_action;
  if (spec.delay_timer !== undefined) entry["delay_timer"] = spec.delay_timer;
  if (spec.attachtags !== undefined) entry["attachtags"] = spec.attachtags;
  if (spec.removetags !== undefined) entry["removetags"] = spec.removetags;
  if (spec.attachabilities !== undefined) entry["attachabilities"] = spec.attachabilities;
  if (spec.removeabilities !== undefined) entry["removeabilities"] = spec.removeabilities;
  if (spec.host_extend_tags !== undefined) {
    entry["host_extend_tags"] = normalizeHostTagExtend(spec.host_extend_tags);
  }
  if (spec.immune_tags !== undefined) entry["immune_tags"] = spec.immune_tags;
  if (spec.modifiers !== undefined) entry["modifiers"] = spec.modifiers;
  if (spec.periodic_effects !== undefined) entry["periodic_effects"] = spec.periodic_effects;
  if (spec.routes !== undefined) {
    entry["routes"] = spec.routes.map((r) => ({
      source: r.source,
      mode: r.mode,
      direction: r.direction,
      target: r.target,
      threshold: String(r.threshold),
      ...(r.ratio !== undefined ? { ratio: r.ratio } : {}),
      ...(r.priority !== undefined ? { priority: r.priority } : {}),
    }));
  }
  if (spec.apply_save !== undefined) entry["apply_save"] = spec.apply_save;
  if (spec.periodic_save !== undefined) entry["periodic_save"] = spec.periodic_save;
  return entry;
}

function mergeRefreshedEntry(
  existingRaw: unknown,
  patch: Record<string, unknown>,
  nextStacks?: number,
): Record<string, unknown> {
  const base = isPlainObject(existingRaw) ? { ...existingRaw } : {};
  for (const [k, v] of Object.entries(patch)) {
    base[k] = v;
  }
  if (nextStacks !== undefined) {
    base["stacks"] = nextStacks;
  }
  return base;
}

function resolveDeltaPath(cid: string, rawPath: string): string {
  if (rawPath.startsWith("characters.") || rawPath.startsWith("world.")) return rawPath;
  return `characters.${cid}.${rawPath}`;
}

function coerceFormulaResultForPath(
  path: string,
  val: number | string | boolean,
  deps: VarWriteDeps,
): number | string | boolean {
  if (typeof val !== "number" || Number.isNaN(val)) return val;
  try {
    let declRoot = deps.template.character;
    let rel = path;
    if (path.startsWith("world.")) {
      declRoot = deps.template.world;
      rel = path.slice("world.".length);
    } else if (path.startsWith("characters.")) {
      const rest = path.slice("characters.".length);
      const dot = rest.indexOf(".");
      if (dot < 0) return val;
      rel = rest.slice(dot + 1);
    }
    const targetDecl = resolvePath(declRoot, rel);
    if (targetDecl.kind === "terminal" && targetDecl.valueType === "boolean") {
      return val !== 0;
    }
  } catch {
    // 路径未在模板显式声明时保持原值交由 writeVars 校验
  }
  return val;
}

function runPeriodicEffects(
  truth: TruthStores,
  cid: string,
  status: ResolvedStatusEffect,
  deps: VarWriteDeps,
  rollDice: DicePort,
  locals?: Record<string, FormulaValue>,
): VarChange[] {
  if (status.periodic_effects.length === 0) return [];
  const changes: VarChange[] = [];
  for (const eff of status.periodic_effects) {
    const scope = buildScope(truth, cid, status.rawNode, status.source_cid);
    const mark = markRollCollectorIndex(rollDice);
    const rawVal = withRollContext(
      rollDice,
      { source: "status_periodic", label: `持续效果 · ${status.name}`, formula: eff.expr, actorCid: cid },
      () => evalStatusFormula(eff.expr, scope, rollDice, locals),
    );
    if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      annotateRollsSince(rollDice, mark, { total: rawVal });
    }
    const op = eff.op === "+=" || eff.op === "-=" ? eff.op : "=";
    const val = op === "=" ? coerceFormulaResultForPath(eff.path, rawVal, deps) : rawVal;
    changes.push(
      ...applyVarDeltas(
        truth,
        [{ path: resolveDeltaPath(cid, eff.path), op, value: val }],
        deps,
      ),
    );
  }
  return changes;
}

function writeStatusesArray(
  truth: TruthStores,
  cid: string,
  nextStatuses: unknown[],
  deps: VarWriteDeps,
): VarChange[] {
  return writeVars(
    { world: truth.world, characters: truth.characters },
    [{ path: `characters.${cid}.statuses`, op: "=", value: nextStatuses }],
    "program",
    deps,
  );
}

/** 读取状态条目上的标量字段（外壳或原始值均兼容）。 */
function statusFieldScalar(node: unknown, key: string): unknown {
  if (!isPlainObject(node)) return undefined;
  const field = node[key];
  if (isPlainObject(field) && Object.hasOwn(field, "value")) return field["value"];
  return field;
}

/** 收集状态条目携带的 TAG 名（内容侧隐藏挂载与对象侧附加/移除池）。 */
function collectStatusTagNames(node: unknown): Set<string> {
  const names = new Set<string>();
  if (!isPlainObject(node)) return names;
  const collectTagList = (value: unknown): void => {
    const raw = isPlainObject(value) && Object.hasOwn(value, "value") ? value["value"] : value;
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (typeof item === "string") {
        names.add(item);
      } else if (Array.isArray(item)) {
        for (const tag of item) {
          if (typeof tag === "string") names.add(tag);
        }
      }
    }
  };
  collectTagList(node["tags"]);
  collectTagList(node["detags"]);
  collectTagList(node["attachtags"]);
  collectTagList(node["removetags"]);
  return names;
}

/**
 * 移除匹配的持续状态条目：按 statusId / statusName / 携带指定 tag（可同时给出多个条件
 * 取与）过滤 `characters.<cid>.statuses[]`，经 writeVars(program) 写回并自动级联重算
 * 从动池（has_tag / has_abilities 等），返回移除条数与全部标准 VarChange。
 */
export function removeStatusEffect(
  truth: TruthStores,
  targetCid: string,
  matcher: { statusId?: string; statusName?: string; tag?: string },
): { removed: number; changes: VarChange[] } {
  if (
    matcher.statusId === undefined &&
    matcher.statusName === undefined &&
    matcher.tag === undefined
  ) {
    throw new Error("removeStatusEffect 至少需要 statusId / statusName / tag 之一");
  }
  const targetTree = truth.characters.tree(targetCid);
  const raw = targetTree["statuses"];
  const list = Array.isArray(raw) ? [...raw] : [];
  const worldRoot = truth.world.world;
  let removed = 0;
  const next: unknown[] = [];
  for (const entry of list) {
    let effective: unknown = entry;
    if (isPlainObject(entry) && typeof entry["ref"] === "string") {
      try {
        effective = resolveNodeOverlay(entry, { ownerRoot: targetTree, worldRoot }).resolved;
      } catch {
        effective = entry;
      }
    }
    const idValue = statusFieldScalar(effective, "id") ?? statusFieldScalar(entry, "id");
    const nameValue = statusFieldScalar(effective, "name") ?? statusFieldScalar(entry, "name");
    const tagNames = new Set<string>([
      ...collectStatusTagNames(effective),
      ...collectStatusTagNames(entry),
    ]);
    const matches =
      (matcher.statusId === undefined || idValue === matcher.statusId) &&
      (matcher.statusName === undefined || nameValue === matcher.statusName) &&
      (matcher.tag === undefined || tagNames.has(matcher.tag));
    if (matches) {
      removed += 1;
      continue;
    }
    next.push(entry);
  }
  if (removed === 0) return { removed: 0, changes: [] };
  const deps = writeDepsOf(truth);
  const changes = writeStatusesArray(truth, targetCid, next, deps);
  return { removed, changes };
}

function removeStatusAt(
  truth: TruthStores,
  cid: string,
  idx: number,
  deps: VarWriteDeps,
): VarChange[] {
  const arr = rawStatusesArray(truth, cid);
  if (idx < 0 || idx >= arr.length) return [];
  arr.splice(idx, 1);
  return writeStatusesArray(truth, cid, arr, deps);
}

function writeStatusField(
  truth: TruthStores,
  cid: string,
  idx: number,
  field: string,
  value: unknown,
  deps: VarWriteDeps,
): VarChange[] {
  return writeVars(
    { world: truth.world, characters: truth.characters },
    [{ path: `characters.${cid}.statuses.${idx}.${field}`, op: "=", value }],
    "program",
    deps,
  );
}

function handleExpireAction(
  truth: TruthStores,
  cid: string,
  action: ResolvedStatusEffect["on_expire"],
  clock: number,
): { changes: VarChange[]; triggeredGm: boolean } {
  const changes: VarChange[] = [];
  let triggeredGm = false;
  if (action === "resume_actor") {
    const state = truth.characters.get(cid);
    if (
      state.alive !== false &&
      !isActorActionBlockedByStatus(truth.characters.tree(cid), truth.world.world) &&
      (state.timer === null || state.timer > clock)
    ) {
      changes.push(...truth.characters.setVars(cid, { timer: clock }));
    }
  } else if (action === "trigger_gm") {
    const state = truth.characters.get(cid);
    if (state.alive !== false && state.workingset.length === 0) {
      changes.push(
        truth.characters.appendWorkingSetItem(
          cid,
          buildWorkingSetItemNode({
            stepSeq: truth.sys.pipeline.seq + 1,
            actorCid: cid,
            visibility: "B",
            locationName: state.location.name,
            channel: state.channel,
            channelMethods: state.channel_methods,
            gmRequest: true,
          }),
        ),
      );
    }
    changes.push(truth.sys.writeRaw("gm_trigger", true));
    if (truth.sys.counters.gm_trigger_batch !== Number.MIN_SAFE_INTEGER) {
      changes.push(truth.sys.writeRaw("gm_trigger_batch", Number.MIN_SAFE_INTEGER));
    }
    triggeredGm = true;
  }
  return { changes, triggeredGm };
}

/**
 * 向目标角色施加持续状态：
 * 死亡拦截 → ref 模板展开 → immune_tags 免疫校验 → apply_save 施加豁免（negate/half）→
 * 计算时间锚 → 同 id 叠层/刷新写入 `statuses[]` → 一次性 `delay_timer` 推迟宿主 `timer`。
 */
export function applyStatusEffect(
  truth: TruthStores,
  targetCid: string,
  spec: ApplyStatusInput,
  ctx: { rollDice: DicePort; sourceCid?: string },
): ApplyStatusResult {
  const targetState = truth.characters.get(targetCid);
  if (targetState.alive === false) {
    return { applied: false, reason: "dead", changes: [] };
  }

  const targetTree = truth.characters.tree(targetCid);
  const worldRoot = truth.world.world;
  const sourceCid = spec.source_cid !== undefined ? spec.source_cid : (ctx.sourceCid ?? null);
  const candidateRaw = buildStatusRawEntry(spec, sourceCid, {});
  const overlayed =
    typeof candidateRaw["ref"] === "string"
      ? resolveNodeOverlay(candidateRaw, { ownerRoot: targetTree, worldRoot }).resolved
      : candidateRaw;
  const resolved = resolveStatusEffectNode(candidateRaw, -1, targetTree, worldRoot);
  if (resolved === null) {
    throw new Error("持续状态输入必须是对象");
  }

  // 1. 免疫 TAG 校验
  const targetTags = new Set(truth.characters.tagNames(targetCid));
  if (resolved.immune_tags.some((tag) => targetTags.has(tag))) {
    return { applied: false, reason: "immune", changes: [] };
  }

  // 2. 施加豁免检定
  let halfEffect = false;
  let durationMinutes = spec.durationMinutes;
  let expiresAt = resolved.expires_at;
  let remainingTurns = resolved.remaining_turns;
  let stacks = spec.stacks ?? resolved.stacks;

  if (resolved.apply_save !== null) {
    const saveConfig = resolved.apply_save;
    const statusLabel = resolved.name || resolved.id || "未命名状态";
    const scope = buildScope(truth, targetCid, overlayed, sourceCid);
    const mark = markRollCollectorIndex(ctx.rollDice);
    const saveResult = withRollContext(
      ctx.rollDice,
      { source: "status_save", label: `状态豁免 · ${statusLabel}`, formula: saveConfig.formula, actorCid: targetCid },
      () => evalStatusSaveCheck(saveConfig, scope, ctx.rollDice),
    );
    annotateRollsSince(ctx.rollDice, mark, {
      total: saveResult.total,
      gate: { passed: saveResult.passed, dc: saveConfig.dc },
    });
    if (saveResult.passed) {
      if (resolved.apply_save.on_pass === "negate") {
        return { applied: false, reason: "saved", changes: [] };
      }
      halfEffect = true;
      if (durationMinutes !== undefined) {
        durationMinutes = Math.max(1, Math.floor(durationMinutes / 2));
      } else if (expiresAt !== null) {
        const span = expiresAt - truth.world.clock;
        if (span > 0) {
          expiresAt = truth.world.clock + Math.max(1, Math.floor(span / 2));
        }
      }
      if (remainingTurns !== null) {
        remainingTurns = Math.max(1, Math.floor(remainingTurns / 2));
      }
      if (stacks > 1) {
        stacks = Math.max(1, Math.floor(stacks / 2));
      }
    }
  }

  // 3. 计算时间锚
  const clock = truth.world.clock;
  if (resolved.duration_mode === "fixed_time") {
    if (spec.expires_at === undefined && durationMinutes !== undefined) {
      expiresAt = clock + durationMinutes;
    }
    if (
      spec.next_tick_at === undefined &&
      resolved.next_tick_at === null &&
      resolved.tick_interval !== null &&
      resolved.tick_interval > 0
    ) {
      // 首次 tick 锚定在 clock + tick_interval
      var nextTickAt: number | null | undefined = clock + resolved.tick_interval;
    } else {
      var nextTickAt: number | null | undefined =
        spec.next_tick_at !== undefined ? spec.next_tick_at : undefined;
    }
  } else {
    var nextTickAt: number | null | undefined =
      spec.next_tick_at !== undefined ? spec.next_tick_at : undefined;
  }

  let turnsUntilTick = spec.turns_until_tick;
  if (
    resolved.duration_mode === "fixed_turns" &&
    turnsUntilTick === undefined &&
    resolved.turns_until_tick === null &&
    resolved.tick_interval !== null &&
    resolved.tick_interval > 0
  ) {
    turnsUntilTick = resolved.tick_interval;
  }

  const entryOverrides: {
    stacks?: number;
    expires_at?: number | null;
    remaining_turns?: number | null;
    next_tick_at?: number | null;
    turns_until_tick?: number | null;
  } = {};
  if (spec.stacks !== undefined || halfEffect) entryOverrides.stacks = stacks;
  if (expiresAt !== null && (spec.expires_at !== undefined || durationMinutes !== undefined || halfEffect)) {
    entryOverrides.expires_at = expiresAt;
  }
  if (remainingTurns !== null && (spec.remaining_turns !== undefined || halfEffect)) {
    entryOverrides.remaining_turns = remainingTurns;
  }
  if (nextTickAt !== undefined) entryOverrides.next_tick_at = nextTickAt;
  if (turnsUntilTick !== undefined) entryOverrides.turns_until_tick = turnsUntilTick;

  const entryPatch = buildStatusRawEntry(spec, sourceCid, entryOverrides);

  // 4. 叠层 / 刷新模式写入 statuses[]
  const stackMode: StatusStackMode = spec.stackMode ?? "refresh";
  const existingList = readCharacterStatuses(targetTree, worldRoot);
  const existingIdx =
    resolved.id !== "" && stackMode !== "add_separate"
      ? existingList.findIndex((item) => item.id === resolved.id)
      : -1;

  const nextStatuses = rawStatusesArray(truth, targetCid);
  if (existingIdx >= 0) {
    if (stackMode === "ignore") {
      return { applied: false, changes: [] };
    }
    const prev = existingList[existingIdx]!;
    if (stackMode === "stack") {
      const addedStacks = spec.stacks ?? resolved.stacks;
      const mergedStacks = prev.stacks + (halfEffect ? Math.max(1, Math.floor(addedStacks / 2)) : addedStacks);
      nextStatuses[existingIdx] = mergeRefreshedEntry(nextStatuses[existingIdx], entryPatch, mergedStacks);
    } else {
      // refresh：刷新时长/计时，未传 stacks 时保留既有层数
      nextStatuses[existingIdx] = mergeRefreshedEntry(nextStatuses[existingIdx], entryPatch);
    }
  } else {
    nextStatuses.push(entryPatch);
  }

  const deps = writeDepsOf(truth);
  const changes = writeStatusesArray(truth, targetCid, nextStatuses, deps);

  // 5. 一次性延后 timer
  if (resolved.delay_timer !== null && resolved.delay_timer > 0) {
    const curState = truth.characters.get(targetCid);
    if (curState.timer !== null) {
      const delay = Math.trunc(resolved.delay_timer);
      if (delay > 0) {
        changes.push(...truth.characters.setVars(targetCid, { timer: curState.timer + delay }));
        changes.push(...rederiveGroups(truth, ctx.rollDice));
      }
    }
  }

  return {
    applied: true,
    ...(halfEffect ? { halfEffect: true } : {}),
    changes,
  };
}

// ---------------------------------------------------------------------------
// 自动耦合判定（纯分析：触发器读写集 + 从动公式 + 数值路由 + 状态间依赖）
// ---------------------------------------------------------------------------

interface CouplingContext {
  triggerReadPaths: Set<string>;
  triggerWrittenPaths: Set<string>;
  triggerWrittenClosure: Set<string>;
  triggerManagedStatusIds: Set<string>;
  triggerManagedStatusNames: Set<string>;
  triggerManagedTags: Set<string>;
  hasWildcardStatusMutation: boolean;
  downstreamGraph: Map<string, Set<string>>;
}

interface CompiledTriggerCouplingInfo {
  readPaths: Set<string>;
  writtenPaths: Set<string>;
  managedStatusIds: Set<string>;
  managedStatusNames: Set<string>;
  managedTags: Set<string>;
  hasWildcardStatusMutation: boolean;
  appliedPeriodicWritePaths: Set<string>;
}

interface ActiveStatusRef {
  key: string;
  cid: string;
  status: ResolvedStatusEffect;
  readPaths: Set<string>;
  writePaths: Set<string>;
  activeWhenReads: Set<string>;
  hasDice: boolean;
  hasUnboundedAssign: boolean;
  hasSelfRecursiveDelta: boolean;
}

function addGraphEdge(graph: Map<string, Set<string>>, from: string, to: string): void {
  if (from === "" || to === "" || from === to) return;
  let targets = graph.get(from);
  if (targets === undefined) {
    targets = new Set<string>();
    graph.set(from, targets);
  }
  targets.add(to);
}

function stripBracketSyntax(raw: string): string {
  return raw.replace(/\[[^\]]*\]/g, ".*").replace(/\.+/g, ".").replace(/^\.+|\.+$/g, "");
}

function normalizeCouplingPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  let normalized: string;
  try {
    normalized = splitRoutePath(trimmed).join(".");
  } catch {
    normalized = stripBracketSyntax(trimmed);
  }
  if (normalized.startsWith("characters.")) {
    const rest = normalized.slice("characters.".length);
    const dot = rest.indexOf(".");
    if (dot >= 0) return rest.slice(dot + 1);
    return "";
  }
  if (normalized.startsWith("owner.")) {
    return normalized.slice("owner.".length);
  }
  if (normalized.startsWith("source.")) {
    return normalized.slice("source.".length);
  }
  return normalized;
}

function normalizeStatusEffectTarget(cid: string, rawPath: string): string[] {
  const trimmed = rawPath.trim();
  if (trimmed === "") return [];
  let norm: string;
  try {
    norm = splitRoutePath(trimmed).join(".");
  } catch {
    norm = stripBracketSyntax(trimmed);
  }
  if (norm === "") return [];
  if (norm.startsWith("world.")) return [norm];
  if (norm.startsWith("characters.")) {
    const rest = norm.slice("characters.".length);
    const dot = rest.indexOf(".");
    if (dot >= 0) {
      const rel = rest.slice(dot + 1);
      return rel !== "" ? [rel, norm] : [norm];
    }
    return [norm];
  }
  return [norm, `characters.${cid}.${norm}`];
}

function pathsPotentiallyMatch(a: string, b: string): boolean {
  if (a === "" || b === "") return false;
  if (ROOT_ONLY_NAMES.has(a) || ROOT_ONLY_NAMES.has(b)) return false;
  if (a === b) return true;
  const sa = a.split(".");
  const sb = b.split(".");
  const minLen = Math.min(sa.length, sb.length);
  if (minLen === 0) return false;
  for (let i = 0; i < minLen; i += 1) {
    const pa = sa[i]!;
    const pb = sb[i]!;
    if (pa !== "*" && pb !== "*" && pa !== pb) return false;
  }
  return true;
}

function bfsDownstream(
  startPaths: Iterable<string>,
  graph: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const p of startPaths) {
    if (p === "" || visited.has(p)) continue;
    visited.add(p);
    queue.push(p);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const [edgeSrc, targets] of graph) {
      if (!pathsPotentiallyMatch(cur, edgeSrc)) continue;
      for (const target of targets) {
        if (visited.has(target)) continue;
        visited.add(target);
        queue.push(target);
      }
    }
  }
  return visited;
}

function setsPotentiallyIntersect(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) {
    for (const y of b) {
      if (pathsPotentiallyMatch(x, y)) return true;
    }
  }
  return false;
}

function isIdentStartChar(ch: string): boolean {
  return /[A-Za-z_$\u4e00-\u9fff]/.test(ch);
}

function isIdentPartChar(ch: string): boolean {
  return /[A-Za-z0-9_$\u4e00-\u9fff]/.test(ch);
}

function resolveBindingPrefix(
  source: string,
  knownPrefixes: ReadonlyMap<string, string | null>,
): string | null {
  const norm = stripBracketSyntax(source.trim());
  if (norm === "" || norm === "characters" || norm === "characters.*") return "";
  if (norm.startsWith("characters.")) {
    const parts = norm.split(".");
    if (parts.length === 2) return "";
    return parts.slice(2).join(".");
  }
  if (norm.startsWith("world.")) return norm;
  if (norm.startsWith("sys.")) return norm;
  const dot = norm.indexOf(".");
  const head = dot >= 0 ? norm.slice(0, dot) : norm;
  const tail = dot >= 0 ? norm.slice(dot + 1) : "";
  if (knownPrefixes.has(head)) {
    const base = knownPrefixes.get(head);
    if (base === null || base === undefined) return null;
    if (base === "") return tail;
    return tail === "" ? base : `${base}.${tail}`;
  }
  return null;
}

function addNormalizedTriggerPath(
  rawPath: string,
  bindingPrefixes: ReadonlyMap<string, string | null>,
  out: Set<string>,
): void {
  const norm = stripBracketSyntax(rawPath);
  if (norm === "" || ROOT_ONLY_NAMES.has(norm)) return;
  if (norm.startsWith("world.") || norm.startsWith("sys.")) {
    out.add(norm);
    return;
  }
  if (norm.startsWith("characters.")) {
    const parts = norm.split(".");
    if (parts.length >= 3) {
      const rel = parts.slice(2).join(".");
      if (rel !== "") out.add(rel);
      if (parts[1] !== "*") out.add(norm);
    }
    return;
  }
  const dot = norm.indexOf(".");
  if (dot < 0) {
    if (bindingPrefixes.has(norm)) return;
    out.add(norm);
    return;
  }
  const head = norm.slice(0, dot);
  const tail = norm.slice(dot + 1);
  if (bindingPrefixes.has(head)) {
    const prefix = bindingPrefixes.get(head);
    if (prefix === null || prefix === undefined) {
      out.add(norm);
      if (tail !== "") out.add(tail);
    } else if (prefix === "") {
      if (tail !== "") out.add(tail);
    } else {
      out.add(`${prefix}.${tail}`);
      if (tail !== "") out.add(tail);
    }
    return;
  }
  // 未知绑定前缀或相对路径：保守同时记录完整路径与剥离首段后的尾路径
  out.add(norm);
  if (tail !== "") out.add(tail);
}

function extractTriggerExprPaths(
  expr: string,
  bindingPrefixes: ReadonlyMap<string, string | null>,
  out: Set<string>,
): void {
  const localCursors = new Set<string>();
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < expr.length) {
        const c = expr[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (isIdentStartChar(ch)) {
      let j = i + 1;
      while (j < expr.length && isIdentPartChar(expr[j]!)) j += 1;
      let end = j;
      let hasDotOrBracket = false;
      for (;;) {
        if (expr[end] === ".") {
          let k = end + 1;
          if (k < expr.length && isIdentStartChar(expr[k]!)) {
            while (k < expr.length && isIdentPartChar(expr[k]!)) k += 1;
            end = k;
            hasDotOrBracket = true;
            continue;
          }
        }
        if (expr[end] === "[") {
          let depth = 1;
          let k = end + 1;
          while (k < expr.length && depth > 0) {
            if (expr[k] === "[") depth += 1;
            else if (expr[k] === "]") depth -= 1;
            else if (expr[k] === '"' || expr[k] === "'") {
              const q = expr[k]!;
              k += 1;
              while (k < expr.length) {
                if (expr[k] === "\\") {
                  k += 2;
                  continue;
                }
                if (expr[k] === q) break;
                k += 1;
              }
            }
            k += 1;
          }
          end = k;
          hasDotOrBracket = true;
          continue;
        }
        break;
      }
      const token = expr.slice(i, end);
      let afterWs = end;
      while (afterWs < expr.length && /\s/.test(expr[afterWs]!)) afterWs += 1;
      const nextIsParen = expr[afterWs] === "(";
      const nextIsArrow = expr.slice(afterWs, afterWs + 2) === "=>";
      if (!hasDotOrBracket && nextIsArrow) {
        localCursors.add(token);
      } else if (!hasDotOrBracket && nextIsParen) {
        if (token === "has_tag") out.add("has_tag");
        else if (token === "has_ability") out.add("has_abilities");
      } else if (!TRIGGER_KEYWORDS.has(token)) {
        const head = token.split(/[.[]/, 1)[0] ?? "";
        if (localCursors.has(head)) {
          const dot = token.indexOf(".");
          if (dot >= 0) {
            const tail = stripBracketSyntax(token.slice(dot + 1));
            if (tail !== "") out.add(tail);
          }
        } else {
          addNormalizedTriggerPath(token, bindingPrefixes, out);
        }
      }
      i = end;
      continue;
    }
    i += 1;
  }
}

function collectDerivedEdges(
  declRoot: DeclNode,
  prefix: string,
  graph: Map<string, Set<string>>,
): void {
  let plan;
  try {
    plan = buildDerivedPlan(declRoot);
  } catch {
    return;
  }
  for (const [targetPath, depsList] of Object.entries(plan.deps)) {
    const normTarget = prefix !== "" ? `${prefix}${targetPath}` : targetPath;
    for (const dep of depsList) {
      const normDep = prefix !== "" ? `${prefix}${dep}` : dep;
      addGraphEdge(graph, normDep, normTarget);
    }
  }
}

function collectStaticTemplateRouteEdges(
  decl: DeclNode,
  path: string,
  prefix: string,
  graph: Map<string, Set<string>>,
): void {
  if (decl.kind === "terminal") {
    if (decl.routing !== undefined && path !== "") {
      const source = prefix !== "" ? `${prefix}${path}` : path;
      for (const rule of decl.routing) {
        const rawTarget = rule.target;
        const target =
          rawTarget.startsWith("world.") || rawTarget.startsWith("characters.")
            ? normalizeCouplingPath(rawTarget)
            : prefix !== ""
              ? `${prefix}${normalizeCouplingPath(rawTarget)}`
              : normalizeCouplingPath(rawTarget);
        addGraphEdge(graph, source, target);
      }
    }
    return;
  }
  if (decl.kind === "array" || decl.kind === "map") {
    collectStaticTemplateRouteEdges(decl.element, path === "" ? "*" : `${path}.*`, prefix, graph);
    return;
  }
  for (const [key, child] of Object.entries(decl.children)) {
    collectStaticTemplateRouteEdges(child, path === "" ? key : `${path}.${key}`, prefix, graph);
  }
}

function collectDynamicRouteMapEdges(
  rawMap: unknown,
  defaultPrefix: string,
  graph: Map<string, Set<string>>,
): void {
  if (!isPlainObject(rawMap)) return;
  for (const rawEntry of Object.values(rawMap)) {
    const decoded = decodeRawValueRouteFields(rawEntry);
    if (decoded === undefined) continue;
    const normSrc = normalizeCouplingPath(decoded.source);
    const normTgt = normalizeCouplingPath(decoded.target);
    const src =
      decoded.source.startsWith("world.") || decoded.source.startsWith("characters.")
        ? normSrc
        : defaultPrefix !== ""
          ? `${defaultPrefix}${normSrc}`
          : normSrc;
    const tgt =
      decoded.target.startsWith("world.") || decoded.target.startsWith("characters.")
        ? normTgt
        : defaultPrefix !== ""
          ? `${defaultPrefix}${normTgt}`
          : normTgt;
    addGraphEdge(graph, src, tgt);
    if (normSrc !== src || normTgt !== tgt) {
      addGraphEdge(graph, normSrc, normTgt);
    }
  }
}

function buildDownstreamGraph(sim: TruthStores, deps: VarWriteDeps): Map<string, Set<string>> {
  const downstreamGraph = new Map<string, Set<string>>();
  const worldRoot = sim.world.world;

  // 1. 从动公式下游边
  collectDerivedEdges(deps.template.character, "", downstreamGraph);
  collectDerivedEdges(deps.template.world, "world.", downstreamGraph);

  // 2. 数值路由下游边（模板静态 routing + world.routes + 角色 routes + 生效 statuses[].routes）
  collectStaticTemplateRouteEdges(deps.template.character, "", "", downstreamGraph);
  collectStaticTemplateRouteEdges(deps.template.world, "", "world.", downstreamGraph);
  collectDynamicRouteMapEdges(worldRoot["routes"], "", downstreamGraph);
  for (const cid of Object.keys(sim.characters.all()).sort()) {
    const tree = sim.characters.tree(cid);
    collectDynamicRouteMapEdges(tree["routes"], "", downstreamGraph);
    for (const st of readCharacterStatuses(tree, worldRoot)) {
      if (!st.active) continue;
      for (const route of st.routes) {
        const src = normalizeCouplingPath(route.source);
        const tgt = normalizeCouplingPath(route.target);
        addGraphEdge(downstreamGraph, src, tgt);
        if (route.source.startsWith("characters.") || route.target.startsWith("characters.")) {
          addGraphEdge(
            downstreamGraph,
            route.source.startsWith("characters.") ? route.source : `characters.${cid}.${src}`,
            route.target.startsWith("characters.") ? route.target : `characters.${cid}.${tgt}`,
          );
        }
      }
    }
  }
  return downstreamGraph;
}

function extractAppliedPeriodicWritePaths(
  st: Record<string, unknown>,
  rawRef: unknown,
  worldRoot: unknown,
  out: Set<string>,
): void {
  if (typeof rawRef === "string" && rawRef !== "" && (rawRef.includes("${") || rawRef.includes("%"))) {
    return;
  }
  let resolved: ResolvedStatusEffect | null = null;
  try {
    resolved = resolveStatusEffectNode(st, -1, undefined, worldRoot);
  } catch {
    return;
  }
  if (resolved === null || resolved.duration_mode !== "fixed_time") return;
  for (const pe of resolved.periodic_effects) {
    const norm = normalizeCouplingPath(pe.path);
    if (norm !== "") out.add(norm);
  }
}

function buildCouplingContext(
  sim: TruthStores,
  downstreamGraph: Map<string, Set<string>>,
  allRefs: readonly ActiveStatusRef[],
  parsedSys: ReturnType<typeof parseSys>,
): CouplingContext {
  const worldRoot = sim.world.world;
  const hasTemplate = (s: string): boolean => s.includes("${") || s.includes("%");

  // 1. 预处理每条启用触发器的读写集与状态管理信息（不直接写入最终上下文）
  const triggerInfos: CompiledTriggerCouplingInfo[] = [];
  for (const trigger of parsedSys.triggers.compiled) {
    if (!trigger.enabled) continue;
    const readPaths = new Set<string>();
    const writtenPaths = new Set<string>();
    const managedStatusIds = new Set<string>();
    const managedStatusNames = new Set<string>();
    const managedTags = new Set<string>();
    const appliedPeriodicWritePaths = new Set<string>();
    let hasWildcardStatusMutation = false;

    const bindingPrefixes = new Map<string, string | null>();
    for (const binding of trigger.bindings) {
      const prefix = resolveBindingPrefix(binding.source, bindingPrefixes);
      extractTriggerExprPaths(binding.compiled.expr, bindingPrefixes, readPaths);
      bindingPrefixes.set(binding.var, prefix);
    }
    for (const branch of trigger.branches) {
      for (const cond of branch.compiled) {
        extractTriggerExprPaths(cond.expr, bindingPrefixes, readPaths);
      }
    }
    for (const eff of trigger.effects) {
      if (eff.type === "remove_status") {
        const hasAny =
          eff.status_id !== undefined || eff.status_name !== undefined || eff.tag !== undefined;
        if (!hasAny) {
          hasWildcardStatusMutation = true;
          continue;
        }
        if (eff.status_id !== undefined) {
          if (hasTemplate(eff.status_id)) hasWildcardStatusMutation = true;
          else managedStatusIds.add(eff.status_id);
        }
        if (eff.status_name !== undefined) {
          if (hasTemplate(eff.status_name)) hasWildcardStatusMutation = true;
          else managedStatusNames.add(eff.status_name);
        }
        if (eff.tag !== undefined) {
          if (hasTemplate(eff.tag)) hasWildcardStatusMutation = true;
          else managedTags.add(eff.tag);
        }
      } else if (eff.type === "apply_status") {
        const st = eff.status;
        let matchedSpecific = false;
        const rawId = statusFieldScalar(st, "id");
        const rawName = statusFieldScalar(st, "name");
        const rawRef = st["ref"];
        if (typeof rawId === "string" && rawId !== "") {
          if (hasTemplate(rawId)) hasWildcardStatusMutation = true;
          else {
            managedStatusIds.add(rawId);
            matchedSpecific = true;
          }
        }
        if (typeof rawName === "string" && rawName !== "") {
          if (hasTemplate(rawName)) hasWildcardStatusMutation = true;
          else {
            managedStatusNames.add(rawName);
            matchedSpecific = true;
          }
        }
        if (!matchedSpecific && typeof rawRef === "string" && rawRef !== "") {
          if (hasTemplate(rawRef)) {
            hasWildcardStatusMutation = true;
          } else if (rawRef.startsWith("world.")) {
            const refNode = getByPath(worldRoot, rawRef.slice("world.".length));
            const refId = statusFieldScalar(refNode, "id");
            const refName = statusFieldScalar(refNode, "name");
            if (typeof refId === "string" && refId !== "") {
              managedStatusIds.add(refId);
              matchedSpecific = true;
            }
            if (typeof refName === "string" && refName !== "") {
              managedStatusNames.add(refName);
              matchedSpecific = true;
            }
          }
        }
        if (!matchedSpecific) hasWildcardStatusMutation = true;
        extractAppliedPeriodicWritePaths(st, rawRef, worldRoot, appliedPeriodicWritePaths);
      } else if (eff.type === "set_var") {
        if (hasTemplate(eff.path)) {
          hasWildcardStatusMutation = true;
        } else {
          const norm = normalizeCouplingPath(eff.path);
          if (norm === "statuses" || norm.startsWith("statuses.")) {
            hasWildcardStatusMutation = true;
          } else if (norm !== "") {
            writtenPaths.add(norm);
          }
        }
      }
    }

    triggerInfos.push({
      readPaths,
      writtenPaths,
      managedStatusIds,
      managedStatusNames,
      managedTags,
      hasWildcardStatusMutation,
      appliedPeriodicWritePaths,
    });
  }

  // 2. 以所有生效 fixed_time 状态的周期写入为种子，不动点迭代筛选上游存在周期性的触发器
  const periodicWritePaths = new Set<string>();
  for (const ref of allRefs) {
    for (const p of ref.writePaths) {
      periodicWritePaths.add(p);
    }
  }

  const periodicTriggers: CompiledTriggerCouplingInfo[] = [];
  const included = new Set<number>();
  const maxRounds = triggerInfos.length + 1;
  for (let round = 0; round < maxRounds; round += 1) {
    const periodicClosure = bfsDownstream(periodicWritePaths, downstreamGraph);
    let grew = false;
    for (let i = 0; i < triggerInfos.length; i += 1) {
      if (included.has(i)) continue;
      const info = triggerInfos[i]!;
      if (!setsPotentiallyIntersect(info.readPaths, periodicClosure)) continue;
      included.add(i);
      periodicTriggers.push(info);
      for (const p of info.writtenPaths) {
        if (!periodicWritePaths.has(p)) {
          periodicWritePaths.add(p);
          grew = true;
        }
      }
      for (const p of info.appliedPeriodicWritePaths) {
        if (!periodicWritePaths.has(p)) {
          periodicWritePaths.add(p);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }

  // 3. 最终 CouplingContext 仅从命中的周期触发器集合提取
  const triggerReadPaths = new Set<string>();
  const triggerWrittenPaths = new Set<string>();
  const triggerManagedStatusIds = new Set<string>();
  const triggerManagedStatusNames = new Set<string>();
  const triggerManagedTags = new Set<string>();
  let hasWildcardStatusMutation = false;

  for (const info of periodicTriggers) {
    for (const p of info.readPaths) triggerReadPaths.add(p);
    for (const p of info.writtenPaths) triggerWrittenPaths.add(p);
    for (const id of info.managedStatusIds) triggerManagedStatusIds.add(id);
    for (const name of info.managedStatusNames) triggerManagedStatusNames.add(name);
    for (const tag of info.managedTags) triggerManagedTags.add(tag);
    if (info.hasWildcardStatusMutation) hasWildcardStatusMutation = true;
  }

  const triggerWrittenClosure = bfsDownstream(triggerWrittenPaths, downstreamGraph);

  return {
    triggerReadPaths,
    triggerWrittenPaths,
    triggerWrittenClosure,
    triggerManagedStatusIds,
    triggerManagedStatusNames,
    triggerManagedTags,
    hasWildcardStatusMutation,
    downstreamGraph,
  };
}

function normalizeFormulaReadPath(rawVar: string, forSelfMatch: boolean): string | null {
  if (rawVar === "ticks" || rawVar === "elapsed") return null;
  if (rawVar.startsWith("self.")) {
    return forSelfMatch ? rawVar : null;
  }
  return normalizeCouplingPath(rawVar);
}

function collectActiveTimeStatusRefs(
  sim: TruthStores,
  downstreamGraph: ReadonlyMap<string, ReadonlySet<string>>,
): ActiveStatusRef[] {
  const refs: ActiveStatusRef[] = [];
  const worldRoot = sim.world.world;
  const cids = Object.keys(sim.characters.all()).sort();
  for (const cid of cids) {
    if (sim.characters.get(cid).alive === false) continue;
    const statuses = readCharacterStatuses(sim.characters.tree(cid), worldRoot);
    for (const st of statuses) {
      if (!st.active || st.duration_mode !== "fixed_time") continue;
      const readPaths = new Set<string>();
      const writePaths = new Set<string>();
      const activeWhenReads = new Set<string>();
      let hasDice = false;
      let hasUnboundedAssign = false;
      let hasSelfRecursiveDelta = false;

      const rawAw = isPlainObject(st.rawNode) ? st.rawNode["active_when"] : undefined;
      if (typeof rawAw === "string" && rawAw.trim() !== "") {
        try {
          const awCompiled = compileScopedFormula(rawAw, { allowDice: false, label: "active_when" });
          for (const v of awCompiled.variables) {
            const norm = normalizeFormulaReadPath(v, false);
            if (norm !== null && norm !== "") {
              activeWhenReads.add(norm);
              readPaths.add(norm);
            }
          }
        } catch {
          // 无法静态解析时保守标记为不可安全 batch
          hasDice = true;
        }
      }

      for (const eff of st.periodic_effects) {
        const effTargets = normalizeStatusEffectTarget(cid, eff.path);
        for (const p of effTargets) writePaths.add(p);
        try {
          const compiled = compileScopedFormula(eff.expr, { allowDice: true, label: "状态公式" });
          if (compiled.hasDice) hasDice = true;
          const usesBatchVars =
            compiled.variables.includes("ticks") || compiled.variables.includes("elapsed");
          const effReadPaths = new Set<string>();
          for (const v of compiled.variables) {
            const norm = normalizeFormulaReadPath(v, false);
            if (norm !== null && norm !== "") {
              readPaths.add(norm);
              effReadPaths.add(norm);
            }
          }
          if (eff.op !== "+=" && eff.op !== "-=") {
            if (!usesBatchVars) hasUnboundedAssign = true;
          } else if (!usesBatchVars) {
            const targetClosure = bfsDownstream(effTargets, downstreamGraph);
            if (setsPotentiallyIntersect(effReadPaths, targetClosure)) {
              hasSelfRecursiveDelta = true;
            }
          }
        } catch {
          hasDice = true;
        }
      }

      refs.push({
        key: `${cid}\0${st.index}\0${st.id}`,
        cid,
        status: st,
        readPaths,
        writePaths,
        activeWhenReads,
        hasDice,
        hasUnboundedAssign,
        hasSelfRecursiveDelta,
      });
    }
  }
  return refs;
}

function statusMatchesTriggerManaged(status: ResolvedStatusEffect, ctx: CouplingContext): boolean {
  if (ctx.hasWildcardStatusMutation) return true;
  if (status.id !== "" && ctx.triggerManagedStatusIds.has(status.id)) return true;
  if (status.name !== "" && ctx.triggerManagedStatusNames.has(status.name)) return true;
  const tags = collectStatusTagNames(status.rawNode);
  for (const t of status.attachtags) tags.add(t);
  for (const t of status.removetags) tags.add(t);
  for (const rule of status.host_extend_tags) {
    for (const t of rule.when) tags.add(t);
    for (const t of rule.add) tags.add(t);
  }
  for (const t of tags) {
    if (ctx.triggerManagedTags.has(t)) return true;
  }
  return false;
}

function classifyStatusMode(
  ref: ActiveStatusRef,
  allRefs: readonly ActiveStatusRef[],
  ctx: CouplingContext,
): "step" | "batch" {
  const declared = effectiveTickModeOf(ref.status);
  if (declared === "step") return "step";
  if (declared === "batch") return "batch";

  // auto 判定：仅当上游存在周期性（可追溯到生效 fixed_time 状态的 periodic_effects 写入）或自身非闭式时切入 step
  if (ref.status.periodic_effects.length === 0) return "step";
  if (ref.hasDice || ref.hasUnboundedAssign || ref.hasSelfRecursiveDelta) return "step";
  if (statusMatchesTriggerManaged(ref.status, ctx)) return "step";
  if (setsPotentiallyIntersect(ref.readPaths, ctx.triggerWrittenClosure)) return "step";

  // 上游周期性闭包检测：排除自身写入后，若读路径命中其他生效周期状态或周期触发器写入的下游闭包，则切入 step
  if (ref.readPaths.size > 0) {
    const otherPeriodicWrites = new Set<string>(ctx.triggerWrittenPaths);
    for (const other of allRefs) {
      if (other.key === ref.key) continue;
      for (const p of other.writePaths) otherPeriodicWrites.add(p);
    }
    const otherPeriodicClosure = bfsDownstream(otherPeriodicWrites, ctx.downstreamGraph);
    if (setsPotentiallyIntersect(ref.readPaths, otherPeriodicClosure)) return "step";
  }

  // 下游受影响检测
  const affectedPaths = bfsDownstream(ref.writePaths, ctx.downstreamGraph);
  if (setsPotentiallyIntersect(affectedPaths, ctx.triggerReadPaths)) return "step";
  if (setsPotentiallyIntersect(affectedPaths, ref.activeWhenReads)) return "step";
  for (const other of allRefs) {
    if (other.key === ref.key) continue;
    if (setsPotentiallyIntersect(affectedPaths, other.readPaths)) return "step";
  }
  return "batch";
}

// ---------------------------------------------------------------------------
// 净 VarChange 合并与草稿回写
// ---------------------------------------------------------------------------

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.hasOwn(b, k)) return false;
      if (!deepEqualJson(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function pushDiffChanges(
  path: string,
  before: unknown,
  after: unknown,
  out: VarChange[],
  skipPaths?: ReadonlySet<string>,
  atomicPaths?: ReadonlySet<string>,
): void {
  if (skipPaths?.has(path) === true) return;
  if (before === undefined && after === undefined) return;
  if (before === undefined) {
    out.push(makeVarChange(path, undefined, structuredClone(after)));
    return;
  }
  if (after === undefined) {
    out.push({ path, before: structuredClone(before), after: null, after_exists: false });
    return;
  }
  if (atomicPaths?.has(path) === true) {
    if (!deepEqualJson(before, after)) {
      out.push(makeVarChange(path, structuredClone(before), structuredClone(after)));
    }
    return;
  }
  if (Array.isArray(before) || Array.isArray(after)) {
    if (!deepEqualJson(before, after)) {
      out.push(makeVarChange(path, structuredClone(before), structuredClone(after)));
    }
    return;
  }
  if (isShellInstance(before) || isShellInstance(after)) {
    if (!deepEqualJson(before, after)) {
      out.push(makeVarChange(path, structuredClone(before), structuredClone(after)));
    }
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set<string>([...Object.keys(before), ...Object.keys(after)]);
    for (const key of [...keys].sort()) {
      const childPath = path === "" ? key : `${path}.${key}`;
      pushDiffChanges(childPath, before[key], after[key], out, skipPaths, atomicPaths);
    }
    return;
  }
  if (!deepEqualJson(before, after)) {
    out.push(makeVarChange(path, structuredClone(before), structuredClone(after)));
  }
}

function diffNetVarChanges(
  beforeWorld: StateTree,
  afterWorld: StateTree,
  beforeSys: SysFile,
  afterSys: SysFile,
  beforeChars: Record<string, CharacterTree>,
  afterChars: Record<string, CharacterTree>,
): VarChange[] {
  const out: VarChange[] = [];
  pushDiffChanges("world", beforeWorld, afterWorld, out, new Set(["world.time.clock"]));
  pushDiffChanges(
    "sys",
    beforeSys,
    afterSys,
    out,
    new Set(["sys.pipeline"]),
    new Set(["sys.trigger_active"]),
  );
  const cids = new Set<string>([...Object.keys(beforeChars), ...Object.keys(afterChars)]);
  for (const cid of [...cids].sort()) {
    pushDiffChanges(`characters.${cid}`, beforeChars[cid], afterChars[cid], out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 定长状态 batch 快进与共同时间轴结算
// ---------------------------------------------------------------------------

function hasDueTimeStatus(truth: TruthStores, clock: number): boolean {
  const worldRoot = truth.world.world;
  for (const [cid, state] of Object.entries(truth.characters.all())) {
    if (state.alive === false) continue;
    for (const st of readCharacterStatuses(truth.characters.tree(cid), worldRoot)) {
      if (!st.active || st.duration_mode !== "fixed_time") continue;
      if (
        st.next_tick_at !== null &&
        st.next_tick_at <= clock &&
        (st.expires_at === null || st.next_tick_at <= st.expires_at)
      ) {
        return true;
      }
      if (st.expires_at !== null && st.expires_at <= clock) {
        return true;
      }
    }
  }
  return false;
}

function runBatchPeriodicEffects(
  sim: TruthStores,
  cid: string,
  status: ResolvedStatusEffect,
  deps: VarWriteDeps,
  rollDice: DicePort,
  batchTicks: number,
  elapsed: number,
  stepElapsed: number,
): void {
  if (status.periodic_effects.length === 0) return;
  for (const eff of status.periodic_effects) {
    let usesBatchVars = false;
    try {
      const compiled = compileScopedFormula(eff.expr, { allowDice: true, label: "状态公式" });
      usesBatchVars =
        compiled.variables.includes("ticks") || compiled.variables.includes("elapsed");
    } catch {
      usesBatchVars = false;
    }
    const scope = buildScope(sim, cid, status.rawNode, status.source_cid);
    const mark = markRollCollectorIndex(rollDice);
    const op = eff.op === "+=" || eff.op === "-=" ? eff.op : "=";
    let val: FormulaValue;
    if (usesBatchVars || op === "=") {
      val = withRollContext(
        rollDice,
        { source: "status_periodic", label: `持续效果 · ${status.name}`, formula: eff.expr, actorCid: cid },
        () => evalStatusFormula(eff.expr, scope, rollDice, { ticks: batchTicks, elapsed }),
      );
    } else {
      const singleVal = withRollContext(
        rollDice,
        { source: "status_periodic", label: `持续效果 · ${status.name}`, formula: eff.expr, actorCid: cid },
        () => evalStatusFormula(eff.expr, scope, rollDice, { ticks: 1, elapsed: stepElapsed }),
      );
      val = typeof singleVal === "number" && Number.isFinite(singleVal) ? singleVal * batchTicks : singleVal;
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      annotateRollsSince(rollDice, mark, { total: val });
    }
    const writeVal = op === "=" ? coerceFormulaResultForPath(eff.path, val, deps) : val;
    applyVarDeltas(sim, [{ path: resolveDeltaPath(cid, eff.path), op, value: writeVal }], deps);
  }
}

function fastForwardBatchStatus(
  sim: TruthStores,
  cid: string,
  st: ResolvedStatusEffect,
  clock: number,
  deps: VarWriteDeps,
  rollDice: DicePort,
): boolean {
  const nextTick = st.next_tick_at;
  if (nextTick === null || nextTick > clock) return false;
  if (st.expires_at !== null && nextTick > st.expires_at) return false;

  let updatedNextTick: number | null;
  if (st.tick_interval !== null && st.tick_interval > 0) {
    const effectiveEnd = st.expires_at !== null ? Math.min(clock, st.expires_at) : clock;
    const batchTicks = Math.floor((effectiveEnd - nextTick) / st.tick_interval) + 1;
    const elapsed = batchTicks * st.tick_interval;
    runBatchPeriodicEffects(sim, cid, st, deps, rollDice, batchTicks, elapsed, st.tick_interval);
    updatedNextTick = nextTick + elapsed;
    if (st.expires_at !== null && updatedNextTick > st.expires_at) {
      updatedNextTick = null;
    }
  } else {
    runBatchPeriodicEffects(sim, cid, st, deps, rollDice, 1, 0, 0);
    updatedNextTick = null;
  }
  if (updatedNextTick !== st.next_tick_at && sim.characters.get(cid).alive !== false) {
    writeStatusField(sim, cid, st.index, "next_tick_at", updatedNextTick, deps);
  }
  return true;
}

/** 生成仅反映耦合拓扑的轻量指纹（排除 next_tick_at / expires_at / remaining_turns / turns_until_tick / stacks）。 */
function statusTopologySignature(sim: TruthStores): string {
  const worldRoot = sim.world.world;
  const parts: unknown[] = [worldRoot["routes"] ?? null];
  const cids = Object.keys(sim.characters.all()).sort();
  for (const cid of cids) {
    const alive = sim.characters.get(cid).alive !== false;
    if (!alive) {
      parts.push([cid, false]);
      continue;
    }
    const tree = sim.characters.tree(cid);
    const statuses = readCharacterStatuses(tree, worldRoot).map((st) => {
      const rawAw = isPlainObject(st.rawNode) ? st.rawNode["active_when"] : undefined;
      return [
        st.id,
        st.name,
        st.active,
        st.duration_mode,
        st.tick_mode,
        st.tick_interval,
        st.periodic_effects,
        typeof rawAw === "string" ? rawAw : null,
        st.routes,
        st.periodic_save,
      ];
    });
    parts.push([cid, true, tree["routes"] ?? null, statuses]);
  }
  return JSON.stringify(parts);
}

/** 重新评估当前耦合分类，对所有判定为 batch 且仍有待结算 tick 的状态执行 O(1) 快进（到期清除留到共同时间轴）。 */
function fastForwardEligibleBatchStatuses(
  sim: TruthStores,
  clock: number,
  parsedSys: ReturnType<typeof parseSys>,
  deps: VarWriteDeps,
  rollDice: DicePort,
): boolean {
  const downstreamGraph = buildDownstreamGraph(sim, deps);
  const refs = collectActiveTimeStatusRefs(sim, downstreamGraph);
  const ctx = buildCouplingContext(sim, downstreamGraph, refs, parsedSys);
  const batchCandidates: Array<{ cid: string; index: number }> = [];
  for (const ref of refs) {
    const st = ref.status;
    if (
      st.next_tick_at === null ||
      st.next_tick_at > clock ||
      (st.expires_at !== null && st.next_tick_at > st.expires_at)
    ) {
      continue;
    }
    if (classifyStatusMode(ref, refs, ctx) === "batch") {
      batchCandidates.push({ cid: ref.cid, index: st.index });
    }
  }
  let batchMutated = false;
  for (const cand of batchCandidates) {
    if (sim.characters.get(cand.cid).alive === false) continue;
    const fresh = readCharacterStatuses(sim.characters.tree(cand.cid), sim.world.world).find(
      (s) => s.index === cand.index && s.active && s.duration_mode === "fixed_time",
    );
    if (fresh === undefined) continue;
    if (fastForwardBatchStatus(sim, cand.cid, fresh, clock, deps, rollDice)) {
      batchMutated = true;
    }
  }
  if (batchMutated) {
    reconcileDeadCharacters(sim);
  }
  return batchMutated;
}

/** 当耦合拓扑发生变化（或首次初始化）时重复重评并快进新解耦的 batch 状态，直至拓扑稳定。 */
function reconcileBatchTopology(
  sim: TruthStores,
  clock: number,
  parsedSys: ReturnType<typeof parseSys>,
  deps: VarWriteDeps,
  rollDice: DicePort,
  prevSig: string | null,
): { mutated: boolean; signature: string } {
  let currentSig = statusTopologySignature(sim);
  if (prevSig !== null && currentSig === prevSig) {
    return { mutated: false, signature: currentSig };
  }
  let mutated = false;
  while (true) {
    if (fastForwardEligibleBatchStatuses(sim, clock, parsedSys, deps, rollDice)) {
      mutated = true;
    }
    const nextSig = statusTopologySignature(sim);
    if (nextSig === currentSig) {
      return { mutated, signature: nextSig };
    }
    currentSig = nextSig;
  }
}

function uiEventKeyOf(ev: TimeTickUiEvent): string {
  return `${ev.event}\0${ev.triggerId}\0${ev.bindingKey ?? ""}`;
}

/**
 * 时钟推进后的定长分钟状态结算：
 * 零到期立即早退；否则构建轻量内存草稿层，按自动耦合判定将安全状态 O(1) 快进、
 * 耦合/非确定性状态并入共同时间轴逐事件推演（联动触发器、死亡收口与中途 `trigger_gm` 即停），
 * 末尾恢复原时钟与 pipeline 并按快照差异输出合并后的净 `VarChange[]`。
 */
export function settleTimeStatuses(
  truth: TruthStores,
  clock: number,
  rollDice: DicePort,
  options?: SettleTimeStatusesOptions,
): SettleTimeStatusesResult {
  if (!hasDueTimeStatus(truth, clock)) {
    return { changes: [], triggeredGm: false, uiEvents: [] };
  }

  const evaluator = options?.evaluateTriggers ?? registeredTimeTickTriggerEvaluator;
  const beforeWorld = structuredClone(truth.world.saveData());
  const beforeSys = structuredClone(truth.sys.saveData());
  const beforeChars = structuredClone(truth.characters.saveData().characters);
  const originalPipeline = structuredClone(truth.sys.pipeline);

  const simWorld = new WorldStore(structuredClone(beforeWorld));
  const simSys = new SysStore(structuredClone(beforeSys));
  const simChars = new CharactersStore(structuredClone(beforeChars), truth.characters.characterDecl);
  const sim: TruthStores = {
    world: simWorld,
    sys: simSys,
    characters: simChars,
    events: truth.events,
    archive: truth.archive,
    loreStore: truth.loreStore,
    promptsStore: truth.promptsStore,
  };
  const parsedSys = parseSys(sim.sys.saveData());
  const deps = varWriteDepsOf(parsedSys, new Set(sim.characters.cids()));
  bindCascade({ world: simWorld, characters: simChars }, deps);

  const uiEventMap = new Map<string, TimeTickUiEvent>();
  let triggeredGm = false;
  let mutated = false;

  // 1. 初始耦合判定：对所有判定为 batch 的状态先执行 O(1) tick 快进（到期清除留到共同时间轴）
  const initialBatch = reconcileBatchTopology(sim, clock, parsedSys, deps, rollDice, null);
  if (initialBatch.mutated) mutated = true;
  let topologySig = initialBatch.signature;

  // 2. 共同时间轴逐事件推演
  let steps = 0;
  while (steps < MAX_TIME_SIM_STEPS) {
    const cids = Object.keys(sim.characters.all()).sort();

    let nextEventAt: number | null = null;
    for (const cid of cids) {
      if (sim.characters.get(cid).alive === false) continue;
      for (const st of readCharacterStatuses(sim.characters.tree(cid), sim.world.world)) {
        if (!st.active || st.duration_mode !== "fixed_time") continue;
        if (
          st.next_tick_at !== null &&
          st.next_tick_at <= clock &&
          (st.expires_at === null || st.next_tick_at <= st.expires_at)
        ) {
          if (nextEventAt === null || st.next_tick_at < nextEventAt) {
            nextEventAt = st.next_tick_at;
          }
        }
        if (st.expires_at !== null && st.expires_at <= clock) {
          if (nextEventAt === null || st.expires_at < nextEventAt) {
            nextEventAt = st.expires_at;
          }
        }
      }
    }
    if (nextEventAt === null) break;

    steps += 1;
    sim.world.setClock(nextEventAt);
    let momentMutated = false;

    for (const cid of cids) {
      if (sim.characters.get(cid).alive === false) continue;
      const snapshotStatuses = readCharacterStatuses(sim.characters.tree(cid), sim.world.world).filter(
        (st) => st.active && st.duration_mode === "fixed_time",
      );
      if (snapshotStatuses.length === 0) continue;

      let removedCount = 0;
      for (const snap of snapshotStatuses) {
        if (sim.characters.get(cid).alive === false) break;
        const curIdx = snap.index - removedCount;
        const curTree = sim.characters.tree(cid);
        const rawArr = curTree["statuses"];
        const curRaw = Array.isArray(rawArr) ? rawArr[curIdx] : undefined;
        const st = resolveStatusEffectNode(curRaw, curIdx, curTree, sim.world.world);
        if (st === null || st.duration_mode !== "fixed_time") continue;

        const shouldTick =
          st.active &&
          st.next_tick_at === nextEventAt &&
          (st.expires_at === null || nextEventAt <= st.expires_at);
        const shouldExpire = st.expires_at !== null && st.expires_at <= nextEventAt;
        if (!shouldTick && !shouldExpire) {
          // 同分钟内被前序状态改到 active_when 失效时仍推进其 next_tick_at 避免在同一时刻死循环
          if (
            !st.active &&
            st.next_tick_at === nextEventAt &&
            (st.expires_at === null || nextEventAt <= st.expires_at)
          ) {
            const skippedNext =
              st.tick_interval !== null && st.tick_interval > 0
                ? st.expires_at !== null && nextEventAt + st.tick_interval > st.expires_at
                  ? null
                  : nextEventAt + st.tick_interval
                : null;
            if (skippedNext !== st.next_tick_at) {
              writeStatusField(sim, cid, curIdx, "next_tick_at", skippedNext, deps);
              mutated = true;
            }
          }
          continue;
        }

        let savedOut = false;
        let nextTick = st.next_tick_at;
        if (shouldTick) {
          const stepElapsed = st.tick_interval !== null && st.tick_interval > 0 ? st.tick_interval : 0;
          if (st.periodic_effects.length > 0) {
            runPeriodicEffects(sim, cid, st, deps, rollDice, { ticks: 1, elapsed: stepElapsed });
            mutated = true;
            momentMutated = true;
          }
          const aliveAfterTick = sim.characters.get(cid).alive !== false;

          if (aliveAfterTick && st.periodic_save !== null && st.periodic_save.interval_mode === "tick") {
            const saveConfig = st.periodic_save;
            const statusLabel = st.name || st.id || "未命名状态";
            const scope = buildScope(sim, cid, st.rawNode, st.source_cid);
            const mark = markRollCollectorIndex(rollDice);
            const save = withRollContext(
              rollDice,
              { source: "status_save", label: `状态豁免 · ${statusLabel}`, formula: saveConfig.formula, actorCid: cid },
              () => evalStatusSaveCheck(saveConfig, scope, rollDice),
            );
            annotateRollsSince(rollDice, mark, {
              total: save.total,
              gate: { passed: save.passed, dc: saveConfig.dc },
            });
            if (save.passed) {
              removeStatusAt(sim, cid, curIdx, deps);
              removedCount += 1;
              mutated = true;
              momentMutated = true;
              savedOut = true;
              continue;
            }
          }

          if (aliveAfterTick) {
            if (st.tick_interval !== null && st.tick_interval > 0) {
              nextTick = nextEventAt + st.tick_interval;
              if (st.expires_at !== null && nextTick > st.expires_at) {
                nextTick = null;
              }
            } else {
              nextTick = null;
            }
          }
        }

        if (savedOut) continue;

        if (shouldExpire) {
          removeStatusAt(sim, cid, curIdx, deps);
          removedCount += 1;
          mutated = true;
          momentMutated = true;
          const expired = handleExpireAction(sim, cid, st.on_expire, nextEventAt);
          if (expired.triggeredGm) triggeredGm = true;
        } else if (sim.characters.get(cid).alive === false) {
          break;
        } else if (nextTick !== st.next_tick_at) {
          writeStatusField(sim, cid, curIdx, "next_tick_at", nextTick, deps);
          mutated = true;
          momentMutated = true;
        }
        if (sim.characters.get(cid).alive === false) break;
      }
    }

    // 3. 时刻收尾：死亡收口 + 触发器求值 + 中途 trigger_gm 立即停顿
    if (momentMutated || mutated) {
      reconcileDeadCharacters(sim);
    }
    if (evaluator !== null && (momentMutated || mutated)) {
      const trig = evaluator(sim, { rollDice, parsedSys, deps });
      for (const ev of trig.uiEvents) {
        uiEventMap.set(uiEventKeyOf(ev), ev);
      }
      if (trig.changes.length > 0) {
        mutated = true;
        reconcileDeadCharacters(sim);
      }
      if (trig.triggerGm) {
        triggeredGm = true;
      }
    }
    if (triggeredGm) break;

    // 拓扑发生变化时重评耦合分类，立即 O(1) 快进新解耦的 batch 状态（含动态新挂的显式 batch）
    const reeval = reconcileBatchTopology(sim, clock, parsedSys, deps, rollDice, topologySig);
    if (reeval.mutated) mutated = true;
    topologySig = reeval.signature;
  }

  if (mutated) {
    reconcileDeadCharacters(sim);
    rederiveGroups(sim, rollDice);
  }

  // 恢复原始时钟叶子与 pipeline，确保 world.time.clock 与 sys.pipeline 不进入净 diff
  const beforeClockLeaf = getByPath(beforeWorld, "time.clock");
  if (beforeClockLeaf !== undefined) {
    sim.world.writeRaw("time.clock", structuredClone(beforeClockLeaf));
  }
  sim.sys.setPipeline(originalPipeline);

  const afterWorld = sim.world.saveData();
  const afterSys = sim.sys.saveData();
  const afterChars = sim.characters.saveData().characters;
  const netChanges = diffNetVarChanges(
    beforeWorld,
    afterWorld,
    beforeSys,
    afterSys,
    beforeChars,
    afterChars,
  );

  truth.world.restoreData(afterWorld);
  truth.sys.restoreData(afterSys);
  truth.characters.restoreSnapshot(afterChars);

  return { changes: netChanges, triggeredGm, uiEvents: [...uiEventMap.values()] };
}

/** 捕获角色当前已激活 `fixed_turns` 状态按 `id` 的数量上限，供行动后跳过本步新挂状态。 */
export function snapshotActiveTurnStatusCounts(
  charTree: unknown,
  worldRoot?: unknown,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const st of readCharacterStatuses(charTree, worldRoot)) {
    if (!st.active || st.duration_mode !== "fixed_turns") continue;
    counts.set(st.id, (counts.get(st.id) ?? 0) + 1);
  }
  return counts;
}

/**
 * 角色自己行动结束时的定长回合状态结算：
 * 对指定存活角色执行 `fixed_turns` 状态的周期效果（按 `turns_until_tick` 或每轮触发）
 * 与 `remaining_turns` 倒数清算（可选按 `allowedCountsByCid` 限制各 `id` 结算条数以跳过本步新挂状态），
 * 末尾统一死亡收口与组重派生。
 */
export function settleTurnStatuses(
  truth: TruthStores,
  actorCids: readonly string[],
  rollDice: DicePort,
  options?: { allowedCountsByCid?: ReadonlyMap<string, ReadonlyMap<string, number>> },
): { changes: VarChange[]; triggeredGm: boolean } {
  const changes: VarChange[] = [];
  let triggeredGm = false;
  let mutated = false;
  const deps = writeDepsOf(truth);
  const clock = truth.world.clock;
  const seen = new Set<string>();

  for (const cid of actorCids) {
    if (seen.has(cid)) continue;
    seen.add(cid);
    const charState = truth.characters.all()[cid];
    if (charState === undefined || charState.alive === false) continue;

    const statuses = readCharacterStatuses(truth.characters.tree(cid), truth.world.world).filter(
      (st) => st.active && st.duration_mode === "fixed_turns",
    );
    if (statuses.length === 0) continue;

    const allowed = options?.allowedCountsByCid?.get(cid);
    const remainingQuota = allowed !== undefined ? new Map(allowed) : undefined;

    let removedCount = 0;
    for (const st of statuses) {
      if (truth.characters.get(cid).alive === false) break;
      if (remainingQuota !== undefined) {
        const left = remainingQuota.get(st.id) ?? 0;
        if (left <= 0) continue;
        remainingQuota.set(st.id, left - 1);
      }
      const curIdx = st.index - removedCount;

      let nextTurnsUntilTick = st.turns_until_tick;
      let shouldTriggerPeriodic = false;
      if (st.tick_interval !== null && st.tick_interval > 0) {
        const decremented = (st.turns_until_tick ?? st.tick_interval) - 1;
        if (decremented <= 0) {
          shouldTriggerPeriodic = true;
          nextTurnsUntilTick = st.tick_interval;
        } else {
          nextTurnsUntilTick = decremented;
        }
      } else {
        shouldTriggerPeriodic = true;
      }

      if (shouldTriggerPeriodic && st.periodic_effects.length > 0) {
        changes.push(...runPeriodicEffects(truth, cid, st, deps, rollDice));
        mutated = true;
      }
      if (st.remaining_turns !== null) {
        const nextRemaining = st.remaining_turns - 1;
        if (nextRemaining <= 0) {
          changes.push(...removeStatusAt(truth, cid, curIdx, deps));
          removedCount += 1;
          mutated = true;
          const expired = handleExpireAction(truth, cid, st.on_expire, clock);
          changes.push(...expired.changes);
          if (expired.triggeredGm) triggeredGm = true;
          if (truth.characters.get(cid).alive === false) break;
          continue;
        }
        if (truth.characters.get(cid).alive === false) break;
        changes.push(...writeStatusField(truth, cid, curIdx, "remaining_turns", nextRemaining, deps));
        mutated = true;
      } else if (truth.characters.get(cid).alive === false) {
        break;
      }

      if (nextTurnsUntilTick !== st.turns_until_tick) {
        changes.push(
          ...writeStatusField(truth, cid, curIdx, "turns_until_tick", nextTurnsUntilTick, deps),
        );
        mutated = true;
      }
    }
  }

  if (mutated) {
    changes.push(...reconcileDeadCharacters(truth));
    changes.push(...rederiveGroups(truth, rollDice));
  }
  return { changes, triggeredGm };
}

registerTimeStatusSettler(settleTimeStatuses);
