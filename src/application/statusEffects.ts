/**
 * 持续效果生命周期规划器（application 层，纯内存变异产出标准 VarChange[]）。
 *
 * - `applyStatusEffect`：免疫校验 → 施加豁免（negate / half）→ 计算时间锚 →
 *   同 id 叠层/刷新写入 `characters.<cid>.statuses[]` → 一次性 `delay_timer` 推迟宿主 `timer`；
 * - `settleTimeStatuses`：时钟推进时按角色与状态序执行 `fixed_time` 周期效果（走 `applyVarDeltas`
 *   享动态数值路由）、tick 期豁免检定与到期清算（`clear` / `resume_actor` / `trigger_gm`）；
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
import { buildWorkingSetItemNode } from "../truth/charactersStore.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys } from "../truth/sysStore.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, varWriteDepsOf, writeVars, type VarWriteDeps } from "../truth/varWrite.js";
import { resolveNodeOverlay } from "../vars/refs.js";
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
import { resolvePath, type TagMount } from "../vars/tree.js";
import {
  reconcileDeadCharacters,
  rederiveGroups,
  registerTimeStatusSettler,
} from "./scheduleEffects.js";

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
  host_detags?: TagMount[];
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
  tags?: TagMount[];
  detags?: TagMount[];
  stackMode?: StatusStackMode;
}

export interface ApplyStatusResult {
  applied: boolean;
  reason?: "dead" | "immune" | "saved";
  halfEffect?: boolean;
  changes: VarChange[];
}

const MAX_TICKS_PER_STATUS = 64;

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
  if (spec.host_detags !== undefined) entry["host_detags"] = spec.host_detags;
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
  const collectMountList = (value: unknown): void => {
    const raw = isPlainObject(value) && Object.hasOwn(value, "value") ? value["value"] : value;
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (isPlainObject(item) && typeof item["name"] === "string") names.add(item["name"]);
      else if (typeof item === "string") names.add(item);
    }
  };
  collectMountList(node["tags"]);
  collectMountList(node["detags"]);
  collectMountList(node["attachtags"]);
  collectMountList(node["removetags"]);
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

/**
 * 时钟推进后的定长分钟状态结算：
 * 按 CID 升序遍历存活角色的生效 `fixed_time` 状态，执行周期 tick（含数值路由与 tick 期豁免）
 * 及到期清算（`clear` / `resume_actor` / `trigger_gm`），并在末尾统一死亡收口与组重派生。
 */
export function settleTimeStatuses(
  truth: TruthStores,
  clock: number,
  rollDice: DicePort,
): { changes: VarChange[]; triggeredGm: boolean } {
  const changes: VarChange[] = [];
  let triggeredGm = false;
  let mutated = false;
  const deps = writeDepsOf(truth);
  const cids = Object.keys(truth.characters.all()).sort();

  for (const cid of cids) {
    if (truth.characters.get(cid).alive === false) continue;
    const statuses = readCharacterStatuses(truth.characters.tree(cid), truth.world.world).filter(
      (st) => st.active && st.duration_mode === "fixed_time",
    );
    if (statuses.length === 0) continue;

    let removedCount = 0;
    for (const st of statuses) {
      if (truth.characters.get(cid).alive === false) break;
      const curIdx = st.index - removedCount;

      let ticks = 0;
      let nextTick = st.next_tick_at;
      let savedOut = false;
      const mode = effectiveTickModeOf(st);

      if (mode === "batch") {
        if (nextTick !== null && nextTick <= clock && (st.expires_at === null || nextTick <= st.expires_at)) {
          if (st.tick_interval !== null && st.tick_interval > 0) {
            const effectiveEnd = st.expires_at !== null ? Math.min(clock, st.expires_at) : clock;
            const batchTicks = Math.floor((effectiveEnd - nextTick) / st.tick_interval) + 1;
            const elapsed = batchTicks * st.tick_interval;
            if (st.periodic_effects.length > 0) {
              changes.push(
                ...runPeriodicEffects(truth, cid, st, deps, rollDice, { ticks: batchTicks, elapsed }),
              );
              mutated = true;
            }
            nextTick = nextTick + elapsed;
            if (st.expires_at !== null && nextTick > st.expires_at) {
              nextTick = null;
            }
          } else {
            if (st.periodic_effects.length > 0) {
              changes.push(...runPeriodicEffects(truth, cid, st, deps, rollDice, { ticks: 1, elapsed: 0 }));
              mutated = true;
            }
            nextTick = null;
          }
        }
      } else {
        const stepElapsed = st.tick_interval !== null && st.tick_interval > 0 ? st.tick_interval : 0;
        while (
          ticks < MAX_TICKS_PER_STATUS &&
          nextTick !== null &&
          nextTick <= clock &&
          (st.expires_at === null || nextTick <= st.expires_at)
        ) {
          ticks += 1;
          if (st.periodic_effects.length > 0) {
            changes.push(
              ...runPeriodicEffects(truth, cid, st, deps, rollDice, { ticks: 1, elapsed: stepElapsed }),
            );
            mutated = true;
          }
          if (truth.characters.get(cid).alive === false) break;

          if (st.periodic_save !== null && st.periodic_save.interval_mode === "tick") {
            const saveConfig = st.periodic_save;
            const statusLabel = st.name || st.id || "未命名状态";
            const scope = buildScope(truth, cid, st.rawNode, st.source_cid);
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
              changes.push(...removeStatusAt(truth, cid, curIdx, deps));
              removedCount += 1;
              mutated = true;
              savedOut = true;
              break;
            }
          }

          if (st.tick_interval !== null && st.tick_interval > 0) {
            nextTick += st.tick_interval;
            if (st.expires_at !== null && nextTick > st.expires_at) {
              nextTick = null;
            }
          } else {
            nextTick = null;
          }
        }
      }

      if (savedOut) continue;

      if (st.expires_at !== null && st.expires_at <= clock) {
        changes.push(...removeStatusAt(truth, cid, curIdx, deps));
        removedCount += 1;
        mutated = true;
        const expired = handleExpireAction(truth, cid, st.on_expire, clock);
        changes.push(...expired.changes);
        if (expired.triggeredGm) triggeredGm = true;
      } else if (truth.characters.get(cid).alive === false) {
        break;
      } else if (nextTick !== st.next_tick_at) {
        changes.push(...writeStatusField(truth, cid, curIdx, "next_tick_at", nextTick, deps));
        mutated = true;
      }
      if (truth.characters.get(cid).alive === false) break;
    }
  }

  if (mutated) {
    changes.push(...reconcileDeadCharacters(truth));
    changes.push(...rederiveGroups(truth, rollDice));
  }
  return { changes, triggeredGm };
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
