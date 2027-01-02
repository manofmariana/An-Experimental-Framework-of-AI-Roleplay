/**
 * 抽象持续效果纯逻辑与查询（禁 IO/LLM/server/truth/application/agents/scheduler，审计守护）。
 *
 * - 支持参数化模板（经 `ref` 展开并合并实例覆写）、条件激活（`active_when`）与显式开关（`enabled`）；
 * - 统一解码外壳 `{ value, tags }` 与原始简写；
 * - 提取生效状态的动态数值路由（`collectStatusRoutes`）、按相对路径向宿主注入的内容侧 `host_extend_tags`
 *   （`collectStatusHostExtendTags`）、主动行动封锁判定（`isActorActionBlockedByStatus`）与
 *   定长分钟事件最近时刻（`nextStatusEventTimeOf`）；
 * - 支持含骰子公式求值（`evalStatusFormula`）与豁免检定求值（`evalStatusSaveCheck`）。
 */
import { defaultDice, type DicePort } from "../shared/dice.js";
import type { FormulaValue } from "../shared/formula.js";
import {
  normalizeHostTagExtend,
  type HostTagExtendInput,
  type HostTagExtendRule,
} from "../tags/evaluate.js";
import { compileScopedFormula, isNodeActive, readScopedVariable } from "./activeWhen.js";
import { resolveNodeOverlay } from "./refs.js";
import {
  expandValueRouteRule,
  normalizeValueRouteRule,
  splitRoutePath,
  type RawValueRouteRule,
  type ValueRouteDirection,
  type ValueRouteMode,
  type ValueRouteRule,
} from "./routing.js";

export const STATUS_DURATION_MODES = ["fixed_time", "fixed_turns", "indefinite"] as const;
export type StatusDurationMode = (typeof STATUS_DURATION_MODES)[number];

export const STATUS_EXPIRE_ACTIONS = ["clear", "resume_actor", "trigger_gm"] as const;
export type StatusExpireAction = (typeof STATUS_EXPIRE_ACTIONS)[number];

export const STATUS_SAVE_ON_PASS = ["negate", "half"] as const;
export type StatusSaveOnPass = (typeof STATUS_SAVE_ON_PASS)[number];

export const STATUS_PERIODIC_SAVE_MODES = ["tick", "turn"] as const;
export type StatusPeriodicSaveMode = (typeof STATUS_PERIODIC_SAVE_MODES)[number];

export const STATUS_TICK_MODES = ["auto", "step", "batch"] as const;
export type StatusTickMode = (typeof STATUS_TICK_MODES)[number];

export interface StatusPeriodicEffect {
  path: string;
  op: string;
  expr: string;
}

export interface StatusDynamicRoute {
  source: string;
  mode: string;
  direction: string;
  target: string;
  threshold: string;
  ratio: number | null;
  priority: number | null;
}

export interface StatusApplySaveConfig {
  formula: string;
  dc: number;
  on_pass: StatusSaveOnPass;
}

export interface StatusPeriodicSaveConfig {
  formula: string;
  dc: number;
  interval_mode: StatusPeriodicSaveMode;
}

export type StatusSaveConfig = StatusApplySaveConfig | StatusPeriodicSaveConfig;

export interface ResolvedStatusEffect {
  index: number;
  active: boolean;
  rawNode: unknown;
  id: string;
  name: string;
  describe: string;
  source_cid: string | null;
  stacks: number;
  enabled: boolean;
  duration_mode: StatusDurationMode;
  expires_at: number | null;
  remaining_turns: number | null;
  tick_interval: number | null;
  next_tick_at: number | null;
  tick_mode: StatusTickMode;
  wake_scheduler: boolean | null;
  turns_until_tick: number | null;
  on_expire: StatusExpireAction;
  block_action: boolean;
  delay_timer: number | null;
  attachtags: string[];
  removetags: string[];
  attachabilities: string[];
  removeabilities: string[];
  host_extend_tags: HostTagExtendRule[];
  immune_tags: string[];
  modifiers: string[];
  periodic_effects: StatusPeriodicEffect[];
  routes: StatusDynamicRoute[];
  apply_save: StatusApplySaveConfig | null;
  periodic_save: StatusPeriodicSaveConfig | null;
}

export interface StatusFormulaScope {
  selfNode: unknown;
  ownerRoot: unknown;
  sourceRoot?: unknown;
  worldRoot?: unknown;
}

const SHELL_KEYS = new Set(["value", "tags", "detags", "extend_tags", "formula"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isShellLike(v: unknown): v is { value: unknown } {
  return isPlainObject(v) && Object.hasOwn(v, "value") && Object.keys(v).every((k) => SHELL_KEYS.has(k));
}

function unwrapTerminal(v: unknown): unknown {
  return isShellLike(v) ? v.value : v;
}

function asString(v: unknown, fallback = ""): string {
  const raw = unwrapTerminal(v);
  return typeof raw === "string" ? raw : fallback;
}

function asNullableString(v: unknown): string | null {
  const raw = unwrapTerminal(v);
  return typeof raw === "string" ? raw : null;
}

function asFiniteNumber(v: unknown, fallback: number): number {
  const raw = unwrapTerminal(v);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function asNullableNumber(v: unknown): number | null {
  const raw = unwrapTerminal(v);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function asBoolean(v: unknown, fallback: boolean): boolean {
  const raw = unwrapTerminal(v);
  return typeof raw === "boolean" ? raw : fallback;
}

function asNullableBoolean(v: unknown): boolean | null {
  const raw = unwrapTerminal(v);
  return typeof raw === "boolean" ? raw : null;
}

function asStringList(v: unknown): string[] {
  const raw = unwrapTerminal(v);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function asHostTagExtendRules(v: unknown): HostTagExtendRule[] {
  const raw = unwrapTerminal(v);
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw)) {
    const out: HostTagExtendRule[] = [];
    for (const item of raw) {
      if (!isPlainObject(item)) continue;
      const path = unwrapTerminal(item["path"]);
      if (typeof path !== "string" || (path.length > 0 && path.trim().length === 0)) continue;
      const whenRaw = unwrapTerminal(item["when"]);
      const addRaw = unwrapTerminal(item["add"]);
      const whenOk =
        typeof whenRaw === "string" ||
        (Array.isArray(whenRaw) && whenRaw.every((t) => typeof t === "string" && t.length > 0));
      const addOk =
        Array.isArray(addRaw) && addRaw.length > 0 && addRaw.every((t) => typeof t === "string" && t.length > 0);
      if (!whenOk || !addOk) continue;
      try {
        out.push(
          ...normalizeHostTagExtend([
            {
              path,
              when: whenRaw as string | readonly string[],
              add: addRaw as readonly string[],
            },
          ]),
        );
      } catch {
        continue;
      }
    }
    return out;
  }
  if (isPlainObject(raw)) {
    try {
      return normalizeHostTagExtend(raw as HostTagExtendInput);
    } catch {
      return [];
    }
  }
  return [];
}

function asEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  const raw = unwrapTerminal(v);
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function decodePeriodicEffects(v: unknown): StatusPeriodicEffect[] {
  if (!Array.isArray(v)) return [];
  const out: StatusPeriodicEffect[] = [];
  for (const item of v) {
    if (!isPlainObject(item)) continue;
    const path = asString(item["path"]);
    const op = asString(item["op"]);
    const expr = asString(item["expr"]);
    if (path !== "" && op !== "" && expr !== "") {
      out.push({ path, op, expr });
    }
  }
  return out;
}

function decodeRoutes(v: unknown, scope?: { ownerRoot: unknown; worldRoot?: unknown }): StatusDynamicRoute[] {
  if (!Array.isArray(v)) return [];
  const out: StatusDynamicRoute[] = [];
  for (const rawItem of v) {
    if (!isPlainObject(rawItem)) continue;
    const item =
      scope !== undefined && typeof rawItem["ref"] === "string"
        ? resolveNodeOverlay(rawItem, scope).resolved
        : rawItem;
    if (!isPlainObject(item)) continue;
    if (scope !== undefined && !isNodeActive(item, scope)) continue;
    const source = asString(item["source"]);
    const mode = asString(item["mode"]);
    const direction = asString(item["direction"]);
    const target = asString(item["target"]);
    const thresholdRaw = unwrapTerminal(item["threshold"]);
    const threshold =
      typeof thresholdRaw === "number" && Number.isFinite(thresholdRaw)
        ? String(thresholdRaw)
        : typeof thresholdRaw === "string"
          ? thresholdRaw
          : "";
    if (source !== "" && mode !== "" && direction !== "" && target !== "" && threshold !== "") {
      out.push({
        source,
        mode,
        direction,
        target,
        threshold,
        ratio: asNullableNumber(item["ratio"]),
        priority: asNullableNumber(item["priority"]),
      });
    }
  }
  return out;
}

function decodeApplySave(v: unknown): StatusApplySaveConfig | null {
  if (!isPlainObject(v)) return null;
  const formula = asString(v["formula"]);
  const dc = asNullableNumber(v["dc"]);
  if (formula === "" || dc === null) return null;
  return {
    formula,
    dc,
    on_pass: asEnum(v["on_pass"], STATUS_SAVE_ON_PASS, "negate"),
  };
}

function decodePeriodicSave(v: unknown): StatusPeriodicSaveConfig | null {
  if (!isPlainObject(v)) return null;
  const formula = asString(v["formula"]);
  const dc = asNullableNumber(v["dc"]);
  if (formula === "" || dc === null) return null;
  return {
    formula,
    dc,
    interval_mode: asEnum(v["interval_mode"], STATUS_PERIODIC_SAVE_MODES, "tick"),
  };
}

function safeNormalizeRoutePath(rawPath: string): string {
  try {
    return splitRoutePath(rawPath).join(".");
  } catch {
    return rawPath;
  }
}

/**
 * 解码单个持续状态节点（展开 ref 覆写、判定 enabled 与 active_when、兼容末端外壳与简写）。
 */
export function resolveStatusEffectNode(
  rawNode: unknown,
  index: number,
  ownerRoot: unknown,
  worldRoot?: unknown,
): ResolvedStatusEffect | null {
  if (!isPlainObject(rawNode)) return null;
  const overlayed =
    typeof rawNode["ref"] === "string"
      ? resolveNodeOverlay(rawNode, { ownerRoot, worldRoot }).resolved
      : rawNode;
  if (!isPlainObject(overlayed)) return null;

  const enabled = asBoolean(overlayed["enabled"], true);
  const active = enabled && isNodeActive(rawNode, { ownerRoot, worldRoot });

  return {
    index,
    active,
    rawNode,
    id: asString(overlayed["id"]),
    name: asString(overlayed["name"]),
    describe: asString(overlayed["describe"]),
    source_cid: asNullableString(overlayed["source_cid"]),
    stacks: asFiniteNumber(overlayed["stacks"], 1),
    enabled,
    duration_mode: asEnum(overlayed["duration_mode"], STATUS_DURATION_MODES, "indefinite"),
    expires_at: asNullableNumber(overlayed["expires_at"]),
    remaining_turns: asNullableNumber(overlayed["remaining_turns"]),
    tick_interval: asNullableNumber(overlayed["tick_interval"]),
    next_tick_at: asNullableNumber(overlayed["next_tick_at"]),
    tick_mode: asEnum(overlayed["tick_mode"], STATUS_TICK_MODES, "auto"),
    wake_scheduler: asNullableBoolean(overlayed["wake_scheduler"]),
    turns_until_tick: asNullableNumber(overlayed["turns_until_tick"]),
    on_expire: asEnum(overlayed["on_expire"], STATUS_EXPIRE_ACTIONS, "clear"),
    block_action: asBoolean(overlayed["block_action"], false),
    delay_timer: asNullableNumber(overlayed["delay_timer"]),
    attachtags: asStringList(overlayed["attachtags"]),
    removetags: asStringList(overlayed["removetags"]),
    attachabilities: asStringList(overlayed["attachabilities"]),
    removeabilities: asStringList(overlayed["removeabilities"]),
    host_extend_tags: asHostTagExtendRules(overlayed["host_extend_tags"]),
    immune_tags: asStringList(overlayed["immune_tags"]),
    modifiers: asStringList(overlayed["modifiers"]),
    periodic_effects: decodePeriodicEffects(overlayed["periodic_effects"]),
    routes: decodeRoutes(overlayed["routes"], { ownerRoot, worldRoot }),
    apply_save: decodeApplySave(overlayed["apply_save"]),
    periodic_save: decodePeriodicSave(overlayed["periodic_save"]),
  };
}

/** 读取并解码角色根 `statuses[]` 全量条目（展开 ref 并标出 active 状态）。 */
export function readCharacterStatuses(charTree: unknown, worldRoot?: unknown): ResolvedStatusEffect[] {
  if (!isPlainObject(charTree)) return [];
  const rawList = charTree["statuses"];
  if (!Array.isArray(rawList)) return [];
  const out: ResolvedStatusEffect[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const resolved = resolveStatusEffectNode(rawList[i], i, charTree, worldRoot);
    if (resolved !== null) out.push(resolved);
  }
  return out;
}

/** 收集所有生效状态中源路径命中 `relPath` 的动态数值路由规则（同根相对路径兼容出口）。 */
export function collectStatusRoutes(
  charTree: unknown,
  relPath: string,
  worldRoot?: unknown,
): ValueRouteRule[] {
  const normSource = safeNormalizeRoutePath(relPath);
  const out: ValueRouteRule[] = [];
  for (const status of readCharacterStatuses(charTree, worldRoot)) {
    if (!status.active) continue;
    for (const route of status.routes) {
      if (safeNormalizeRoutePath(route.source) !== normSource) continue;
      const trimmedThresh = route.threshold.trim();
      const parsedNum = /^-?\d+(?:\.\d+)?$/.test(trimmedThresh) ? Number(trimmedThresh) : undefined;
      const threshold: number | string =
        parsedNum !== undefined && Number.isFinite(parsedNum)
          ? parsedNum
          : safeNormalizeRoutePath(route.threshold);
      const rawRule: RawValueRouteRule = {
        mode: route.mode as ValueRouteMode,
        direction: route.direction as ValueRouteDirection,
        target: safeNormalizeRoutePath(route.target),
        threshold,
        ...(route.ratio !== null ? { ratio: route.ratio } : {}),
        ...(route.priority !== null ? { priority: route.priority } : {}),
      };
      out.push(normalizeValueRouteRule(rawRule, `statuses[${status.index}].routes(${route.source})`));
    }
  }
  return out;
}

/** 收集宿主角色全部生效状态中展开后源路径命中 `absSourcePath` 的绝对路径数值路由规则（支持 `source.*` 与跨根路径）。 */
export function collectStatusAbsRoutes(
  charTree: unknown,
  ownerCid: string,
  absSourcePath: string,
  worldRoot?: unknown,
): ValueRouteRule[] {
  const out: ValueRouteRule[] = [];
  for (const status of readCharacterStatuses(charTree, worldRoot)) {
    if (!status.active) continue;
    const ctx = { kind: "character_status" as const, ownerCid, sourceCid: status.source_cid };
    for (const route of status.routes) {
      const expanded = expandValueRouteRule(
        route,
        ctx,
        `characters.${ownerCid}.statuses[${status.index}].routes(${route.source})`,
        "status",
      );
      if (expanded !== undefined && expanded.source === absSourcePath) {
        out.push(expanded.rule);
      }
    }
  }
  return out;
}

/** 汇总所有生效状态按目标相对路径作用域注入的内容侧 `host_extend_tags`（按归一化规则签名去重保序）。 */
export function collectStatusHostExtendTags(charTree: unknown, worldRoot?: unknown): HostTagExtendRule[] {
  const out: HostTagExtendRule[] = [];
  const seen = new Set<string>();
  for (const status of readCharacterStatuses(charTree, worldRoot)) {
    if (!status.active) continue;
    for (const rule of status.host_extend_tags) {
      const key = JSON.stringify([rule.path, rule.when, rule.add]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ path: rule.path, when: [...rule.when], add: [...rule.add] });
    }
  }
  return out;
}

/** 判定角色当前是否被任一生效持续状态封锁主动行动。 */
export function isActorActionBlockedByStatus(charTree: unknown, worldRoot?: unknown): boolean {
  return readCharacterStatuses(charTree, worldRoot).some((status) => status.active && status.block_action);
}

/** 计算持续状态声明侧 tick 结算模式；含逐 tick 豁免检定时强制回退为 `step`，其余保留显式值或 `auto`。 */
export function effectiveTickModeOf(
  status: Pick<ResolvedStatusEffect, "tick_mode" | "periodic_save">,
): StatusTickMode {
  if (status.periodic_save !== null && status.periodic_save.interval_mode === "tick") {
    return "step";
  }
  if (status.tick_mode === "step") return "step";
  if (status.tick_mode === "batch") return "batch";
  return "auto";
}

/** 计算持续状态的 `next_tick_at` 是否唤醒调度器；未显式指定时仅 `batch` 默认不唤醒。 */
export function effectiveWakeSchedulerOf(
  status: Pick<ResolvedStatusEffect, "tick_mode" | "periodic_save" | "wake_scheduler">,
): boolean {
  if (status.wake_scheduler !== null) return status.wake_scheduler;
  return effectiveTickModeOf(status) !== "batch";
}

/** 计算角色全部生效 `fixed_time` 状态中下一次唤醒 tick 或到期的最小时刻；无则 `null`。 */
export function nextStatusEventTimeOf(charTree: unknown, worldRoot?: unknown): number | null {
  let next: number | null = null;
  for (const status of readCharacterStatuses(charTree, worldRoot)) {
    if (!status.active || status.duration_mode !== "fixed_time") continue;
    const candidates = effectiveWakeSchedulerOf(status)
      ? [status.next_tick_at, status.expires_at]
      : [status.expires_at];
    for (const candidate of candidates) {
      if (candidate === null || !Number.isFinite(candidate)) continue;
      if (next === null || candidate < next) next = candidate;
    }
  }
  return next;
}

/**
 * 求值持续状态公式（支持 `locals` 局部绑定、`self.*` / `owner.*` / `source.*` / `world.*` 点分路径别名与 `roll`/`NdM` 掷骰）。
 */
export function evalStatusFormula(
  expr: string,
  scope: StatusFormulaScope,
  dice: DicePort = defaultDice,
  locals?: Record<string, FormulaValue>,
): FormulaValue {
  const compiled = compileScopedFormula(expr, { allowDice: true, label: "状态公式" });
  const evalScope: Record<string, FormulaValue> = {};
  for (const varPath of compiled.variables) {
    const val =
      locals !== undefined && Object.hasOwn(locals, varPath)
        ? locals[varPath]
        : readScopedVariable(varPath, scope);
    if (val === undefined) {
      throw new Error(`状态公式变量 "${varPath}" 取不到标量值（表达式：${expr}）`);
    }
    evalScope[varPath] = val;
  }
  return compiled.evaluateValue(evalScope, dice);
}

/** 求值豁免检定（结果必须为有限数值；`total >= dc` 判定通过）。 */
export function evalStatusSaveCheck(
  save: { formula: string; dc: number },
  scope: StatusFormulaScope,
  dice: DicePort = defaultDice,
): { passed: boolean; total: number; dc: number } {
  const raw = evalStatusFormula(save.formula, scope, dice);
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new Error(`豁免公式结果必须是有限数值，实为 ${String(raw)}（公式：${save.formula}）`);
  }
  return {
    passed: raw >= save.dc,
    total: raw,
    dc: save.dc,
  };
}
