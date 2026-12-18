import { z } from "zod";
import { compileScopedFormula, isNodeActive } from "./activeWhen.js";
import { assertValidRefPath, resolveNodeOverlay } from "./refs.js";
import type { ContainerDecl, DeclNode, MapDecl } from "./template.js";

/**
 * 数值流路由原语（纯逻辑，仅依赖 zod 与同层类型定义）：
 * - intercept：写入前按阈值与比例优先由代理变量吸收增量（如护盾抵伤）；
 * - overflow：原变量按阈值截断后将溢出量按比例转发至目标变量（如溢出转蓄力/反噬）。
 */

export const VALUE_ROUTE_MODES = ["intercept", "overflow"] as const;
export type ValueRouteMode = (typeof VALUE_ROUTE_MODES)[number];

export const VALUE_ROUTE_DIRECTIONS = ["increase", "decrease", "both"] as const;
export type ValueRouteDirection = (typeof VALUE_ROUTE_DIRECTIONS)[number];

export const VALUE_ROUTE_ORIGINS = ["status", "private", "universal", "static"] as const;
export type ValueRouteOrigin = (typeof VALUE_ROUTE_ORIGINS)[number];

export const RawValueRouteRuleSchema = z
  .object({
    mode: z.enum(VALUE_ROUTE_MODES),
    direction: z.enum(VALUE_ROUTE_DIRECTIONS),
    target: z.string().min(1),
    threshold: z.union([z.number().finite(), z.string().min(1)]),
    ratio: z.number().finite().optional(),
    priority: z.number().finite().optional(),
  })
  .strict();

export type RawValueRouteRule = z.infer<typeof RawValueRouteRuleSchema>;

export interface ValueRouteRule {
  mode: ValueRouteMode;
  direction: ValueRouteDirection;
  target: string;
  threshold: number | string;
  ratio: number;
  priority: number;
  origin?: ValueRouteOrigin | undefined;
}

export type ValueRouteScopeContext =
  | { kind: "world_universal"; writtenCid?: string | undefined }
  | { kind: "world_slot" }
  | { kind: "character_private"; ownerCid: string }
  | { kind: "character_status"; ownerCid: string; sourceCid?: string | null | undefined };

export interface RawDynamicValueRouteInput {
  source: string;
  mode: string;
  direction: string;
  target: string;
  threshold: number | string;
  ratio?: number | null | undefined;
  priority?: number | null | undefined;
}

export interface RoutingGraphEntry {
  sourcePath: string;
  rules: readonly ValueRouteRule[];
}

export interface RoutedNumericWrite {
  path: string;
  before: number;
  after: number;
  delta: number;
}

export interface PlanRoutedNumericWritesInput {
  sourcePath: string;
  delta: number;
  readNumber: (relPath: string) => number | undefined;
  rulesFor: (relPath: string) => readonly ValueRouteRule[];
  maxDepth?: number;
  isPathActive?: ((relPath: string) => boolean) | undefined;
}

export interface RouteActiveContext {
  ownerRoot: unknown;
  worldRoot?: unknown;
  declRoot?: DeclNode | undefined;
}

const SEG_RE = /^([^\[\]]+?)(?:\[(\d+|\*)\])?$/;
const RESERVED_CHILD_KEYS = new Set(["value", "tags", "detags", "formula", "ref", "active_when"]);
const SHELL_KEYS = new Set(["value", "tags", "detags", "formula"]);
const DEFAULT_MAX_DEPTH = 16;
const ZERO_EPSILON = 1e-12;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isTerminalLike(v: unknown): boolean {
  return isPlainObject(v) && Object.hasOwn(v, "value");
}

function isShellLike(v: unknown): v is { value: unknown } {
  return isPlainObject(v) && Object.hasOwn(v, "value") && Object.keys(v).every((k) => SHELL_KEYS.has(k));
}

function unwrapShell(v: unknown): unknown {
  return isShellLike(v) ? v.value : v;
}

/**
 * 全系统绝对路径展开口径（纯函数）：
 * - `world.*` / `characters.<cid>.*` 按显式绝对路径字面解析；
 * - 持续状态作用域内的 `source.*` 按去 `@` 前缀后的 `source_cid` 展开为 `characters.<source_cid>.*`（缺失安全忽略）；
 * - 不含根路径按作用域绑定：`world_universal` -> 当前被写角色 `characters.<writtenCid>.*`（world 根写返回 undefined），
 *   `world_slot` -> `world.*`，`character_private` / `character_status` -> 宿主 `characters.<ownerCid>.*`。
 */
export function resolveRouteScopePath(rawPath: string, ctx: ValueRouteScopeContext): string | undefined {
  if (typeof rawPath !== "string") return undefined;
  const trimmed = rawPath.trim();
  if (trimmed === "") return undefined;
  let segs: string[];
  try {
    segs = splitRoutePath(trimmed);
  } catch {
    return undefined;
  }
  if (segs.length === 0 || segs.includes("*")) return undefined;
  const head = segs[0]!;
  if (head === "world") {
    return segs.length >= 2 ? segs.join(".") : undefined;
  }
  if (head === "characters") {
    return segs.length >= 3 ? segs.join(".") : undefined;
  }
  if (head === "events" || head === "lores" || head === "sys") {
    return undefined;
  }
  if (ctx.kind === "character_status" && head === "source") {
    if (segs.length < 2) return undefined;
    const normCid = typeof ctx.sourceCid === "string" ? ctx.sourceCid.trim().replace(/^@+/, "") : "";
    if (normCid === "") return undefined;
    return `characters.${normCid}.${segs.slice(1).join(".")}`;
  }
  if (ctx.kind === "world_universal") {
    if (ctx.writtenCid === undefined || ctx.writtenCid === "") return undefined;
    return `characters.${ctx.writtenCid}.${segs.join(".")}`;
  }
  if (ctx.kind === "world_slot") {
    return `world.${segs.join(".")}`;
  }
  return `characters.${ctx.ownerCid}.${segs.join(".")}`;
}

/** 从实例树条目解码原始 value_route 字段（兼容末端外壳与裸值）。 */
export function decodeRawValueRouteFields(rawEntry: unknown): RawDynamicValueRouteInput | undefined {
  if (!isPlainObject(rawEntry)) return undefined;
  const sourceVal = unwrapShell(rawEntry["source"]);
  const modeVal = unwrapShell(rawEntry["mode"]);
  const directionVal = unwrapShell(rawEntry["direction"]);
  const targetVal = unwrapShell(rawEntry["target"]);
  const thresholdRaw = unwrapShell(rawEntry["threshold"]);
  const ratioRaw = unwrapShell(rawEntry["ratio"]);
  const priorityRaw = unwrapShell(rawEntry["priority"]);

  const source = typeof sourceVal === "string" ? sourceVal : "";
  const mode = typeof modeVal === "string" ? modeVal : "";
  const direction = typeof directionVal === "string" ? directionVal : "";
  const target = typeof targetVal === "string" ? targetVal : "";
  const threshold: number | string =
    typeof thresholdRaw === "number" && Number.isFinite(thresholdRaw)
      ? thresholdRaw
      : typeof thresholdRaw === "string"
        ? thresholdRaw
        : "";
  if (source === "" || mode === "" || direction === "" || target === "" || threshold === "") {
    return undefined;
  }
  const ratio = typeof ratioRaw === "number" && Number.isFinite(ratioRaw) ? ratioRaw : null;
  const priority = typeof priorityRaw === "number" && Number.isFinite(priorityRaw) ? priorityRaw : null;
  return { source, mode, direction, target, threshold, ratio, priority };
}

/** 把单条动态路由规则展开为全系统绝对路径形态；无法解析作用域（如缺 source_cid / 无当前角色）时返回 undefined。 */
export function expandValueRouteRule(
  raw: RawDynamicValueRouteInput,
  ctx: ValueRouteScopeContext,
  atPath: string,
  origin?: ValueRouteOrigin,
): { source: string; rule: ValueRouteRule } | undefined {
  const expandedSource = resolveRouteScopePath(raw.source, ctx);
  const expandedTarget = resolveRouteScopePath(raw.target, ctx);
  if (expandedSource === undefined || expandedTarget === undefined) return undefined;

  let threshold: number | string;
  if (typeof raw.threshold === "number") {
    if (!Number.isFinite(raw.threshold)) return undefined;
    threshold = raw.threshold;
  } else {
    const trimmedThresh = raw.threshold.trim();
    if (trimmedThresh === "") return undefined;
    if (/^-?\d+(?:\.\d+)?$/.test(trimmedThresh)) {
      const parsedNum = Number(trimmedThresh);
      if (!Number.isFinite(parsedNum)) return undefined;
      threshold = parsedNum;
    } else {
      const expandedThresh = resolveRouteScopePath(trimmedThresh, ctx);
      if (expandedThresh === undefined) return undefined;
      threshold = expandedThresh;
    }
  }

  if (!(VALUE_ROUTE_MODES as readonly string[]).includes(raw.mode)) {
    throw new Error(`数值路由 mode 非法 "${raw.mode}"（${atPath}）`);
  }
  if (!(VALUE_ROUTE_DIRECTIONS as readonly string[]).includes(raw.direction)) {
    throw new Error(`数值路由 direction 非法 "${raw.direction}"（${atPath}）`);
  }
  const rawRule: RawValueRouteRule = {
    mode: raw.mode as ValueRouteMode,
    direction: raw.direction as ValueRouteDirection,
    target: expandedTarget,
    threshold,
    ...(raw.ratio !== null && raw.ratio !== undefined ? { ratio: raw.ratio } : {}),
    ...(raw.priority !== null && raw.priority !== undefined ? { priority: raw.priority } : {}),
  };
  const normalized = normalizeValueRouteRule(rawRule, atPath);
  return {
    source: expandedSource,
    rule: origin !== undefined ? { ...normalized, origin } : normalized,
  };
}

/** 从 map<value_route> 节点收集激活且源路径命中 `absSourcePath` 的路由规则（支持 ref 与 active_when）。 */
export function collectMapValueRoutes(input: {
  mapNode: unknown;
  mapDecl?: DeclNode | undefined;
  ownerRoot: unknown;
  evalOwnerRoot?: unknown;
  worldRoot?: unknown;
  scopeCtx: ValueRouteScopeContext;
  absSourcePath: string;
  origin: ValueRouteOrigin;
  pathLabel: string;
}): ValueRouteRule[] {
  const { mapNode, mapDecl, ownerRoot, evalOwnerRoot, worldRoot, scopeCtx, absSourcePath, origin, pathLabel } = input;
  if (!isPlainObject(mapNode)) return [];
  const effectiveMap =
    typeof mapNode["ref"] === "string"
      ? resolveNodeOverlay(mapNode, { ownerRoot, worldRoot }).resolved
      : mapNode;
  if (!isPlainObject(effectiveMap)) return [];
  const mapActiveWhen = mapDecl !== undefined && mapDecl.kind !== "terminal" ? mapDecl.activeWhen : undefined;
  if (!isNodeActive(effectiveMap, { ownerRoot: evalOwnerRoot ?? ownerRoot, worldRoot }, mapActiveWhen)) {
    return [];
  }
  const elemActiveWhen =
    mapDecl !== undefined && (mapDecl.kind === "map" || mapDecl.kind === "array")
      ? mapDecl.element.activeWhen
      : undefined;
  const out: ValueRouteRule[] = [];
  for (const [key, rawEntry] of Object.entries(effectiveMap)) {
    if (RESERVED_CHILD_KEYS.has(key) || !isPlainObject(rawEntry)) continue;
    const overlayed =
      typeof rawEntry["ref"] === "string"
        ? resolveNodeOverlay(rawEntry, { ownerRoot, worldRoot }).resolved
        : rawEntry;
    if (!isPlainObject(overlayed)) continue;
    if (!isNodeActive(overlayed, { ownerRoot: evalOwnerRoot ?? ownerRoot, worldRoot }, elemActiveWhen)) {
      continue;
    }
    const decoded = decodeRawValueRouteFields(overlayed);
    if (decoded === undefined) continue;
    const expanded = expandValueRouteRule(decoded, scopeCtx, `${pathLabel}.${key}`, origin);
    if (expanded !== undefined && expanded.source === absSourcePath) {
      out.push(expanded.rule);
    }
  }
  return out;
}

/** 沿模板编译期收集的 `value_route` 槽位路径遍历实例树，收集激活且命中 `absSourcePath` 的路由规则。 */
export function collectSlotValueRoutes(input: {
  slotPaths: readonly string[];
  ownerRoot: unknown;
  worldRoot?: unknown;
  declRoot: ContainerDecl;
  scopeCtx: ValueRouteScopeContext;
  absSourcePath: string;
  origin?: ValueRouteOrigin;
}): ValueRouteRule[] {
  const { slotPaths, ownerRoot, worldRoot, declRoot, scopeCtx, absSourcePath, origin = "private" } = input;
  if (slotPaths.length === 0 || !isPlainObject(ownerRoot)) return [];
  const out: ValueRouteRule[] = [];
  const activeScope = { ownerRoot, worldRoot };

  for (const slotPath of slotPaths) {
    const segs = splitRoutePath(slotPath);
    const visit = (node: unknown, decl: DeclNode | undefined, segIndex: number, concreteLabel: string): void => {
      if (node === undefined || node === null) return;
      let effectiveNode: unknown = node;
      if (isPlainObject(effectiveNode) && !isTerminalLike(effectiveNode)) {
        if (typeof effectiveNode["ref"] === "string") {
          effectiveNode = resolveNodeOverlay(effectiveNode, activeScope).resolved;
        }
        const declActiveWhen = decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
        if (!isNodeActive(effectiveNode, activeScope, declActiveWhen)) return;
      } else if (Array.isArray(effectiveNode)) {
        if (decl?.kind === "array" && !isNodeActive(effectiveNode, activeScope, decl.activeWhen)) return;
      }

      if (segIndex === segs.length) {
        const elemActiveWhen =
          decl !== undefined && (decl.kind === "array" || decl.kind === "map")
            ? decl.element.activeWhen
            : undefined;
        const entries: Array<{ label: string; raw: unknown }> = [];
        if (Array.isArray(effectiveNode)) {
          effectiveNode.forEach((item, index) => entries.push({ label: `${concreteLabel}[${index}]`, raw: item }));
        } else if (isPlainObject(effectiveNode)) {
          for (const [k, item] of Object.entries(effectiveNode)) {
            if (RESERVED_CHILD_KEYS.has(k)) continue;
            entries.push({ label: `${concreteLabel}.${k}`, raw: item });
          }
        }
        for (const entry of entries) {
          if (!isPlainObject(entry.raw)) continue;
          const overlayed =
            typeof entry.raw["ref"] === "string"
              ? resolveNodeOverlay(entry.raw, activeScope).resolved
              : entry.raw;
          if (!isPlainObject(overlayed)) continue;
          if (!isNodeActive(overlayed, activeScope, elemActiveWhen)) continue;
          const decoded = decodeRawValueRouteFields(overlayed);
          if (decoded === undefined) continue;
          const expanded = expandValueRouteRule(decoded, scopeCtx, entry.label, origin);
          if (expanded !== undefined && expanded.source === absSourcePath) {
            out.push(expanded.rule);
          }
        }
        return;
      }

      const seg = segs[segIndex]!;
      if (seg === "*") {
        const nextDecl =
          decl !== undefined && (decl.kind === "array" || decl.kind === "map") ? decl.element : undefined;
        if (Array.isArray(effectiveNode)) {
          effectiveNode.forEach((item, index) =>
            visit(item, nextDecl, segIndex + 1, `${concreteLabel}[${index}]`),
          );
        } else if (isPlainObject(effectiveNode)) {
          for (const [k, item] of Object.entries(effectiveNode)) {
            if (RESERVED_CHILD_KEYS.has(k)) continue;
            visit(item, nextDecl, segIndex + 1, `${concreteLabel}.${k}`);
          }
        }
        return;
      }
      if (!isPlainObject(effectiveNode)) return;
      const nextDecl = decl?.kind === "container" ? decl.children[seg] : undefined;
      const nextLabel = concreteLabel === "" ? seg : `${concreteLabel}.${seg}`;
      visit(effectiveNode[seg], nextDecl, segIndex + 1, nextLabel);
    };

    visit(ownerRoot, declRoot, 0, "");
  }

  return out;
}

/**
 * 判定路由路径沿途各祖先节点（含所在数组/映射元素）是否全部处于激活状态；
 * 若任意祖先节点（或其 ref 基底 / 声明侧 active_when）处于休眠状态，返回 false。
 */
export function isRoutePathActive(relPath: string, ctx: RouteActiveContext): boolean {
  const segs = splitRoutePath(relPath);
  const scope = { ownerRoot: ctx.ownerRoot, worldRoot: ctx.worldRoot };
  let node: unknown = ctx.ownerRoot;
  let decl: DeclNode | undefined = ctx.declRoot;

  for (const seg of segs) {
    if (node === undefined || node === null) return true;
    if (isPlainObject(node) && !isTerminalLike(node)) {
      if (typeof node["ref"] === "string") {
        node = resolveNodeOverlay(node, scope).resolved;
      }
      const declActiveWhen =
        decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
      if (!isNodeActive(node, scope, declActiveWhen)) return false;
      node = (node as Record<string, unknown>)[seg];
    } else if (Array.isArray(node)) {
      if (decl?.kind === "array" && !isNodeActive(node, scope, decl.activeWhen)) return false;
      node = (node as unknown as Record<string, unknown>)[seg];
    } else {
      break;
    }

    if (decl !== undefined && decl.kind !== "terminal") {
      if (decl.kind === "array" || decl.kind === "map") {
        decl = decl.element;
      } else {
        decl = decl.children[seg];
      }
    }
  }

  if (isPlainObject(node) && !isTerminalLike(node)) {
    const declActiveWhen =
      decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
    if (!isNodeActive(node, scope, declActiveWhen)) return false;
  }
  return true;
}

/** 拆解路由相对路径为段序列（与变量路径下标语法同口径）。 */
export function splitRoutePath(path: string): string[] {
  if (path === "") {
    throw new Error("路由路径不能为空");
  }
  const out: string[] = [];
  for (const raw of path.split(".")) {
    const m = SEG_RE.exec(raw);
    if (m === null) {
      throw new Error(`路径 "${path}" 含非法段 "${raw}"（下标语法：键[数字]）`);
    }
    out.push(m[1]!);
    if (m[2] !== undefined) out.push(m[2]);
  }
  return out;
}

function isDynamicKeyName(key: string): boolean {
  if (key === "" || key === "*") return false;
  if (RESERVED_CHILD_KEYS.has(key)) return false;
  if (key.includes(".") || key.includes("[") || key.includes("]")) return false;
  if (/^\d+$/.test(key)) return false;
  return true;
}

function assertSameScopeConcretePath(path: string, role: string, atPath: string): string[] {
  const segs = splitRoutePath(path);
  const head = segs[0];
  if (head === "world" || head === "characters") {
    throw new Error(`数值路由 ${role} "${path}" 必须是同作用域相对路径（${atPath}）`);
  }
  if (segs.includes("*")) {
    throw new Error(`数值路由 ${role} "${path}" 不得包含 [*] 通配（${atPath}）`);
  }
  return segs;
}

function resolveRelativeDecl(rootDecl: DeclNode, segs: readonly string[], rawPath: string): DeclNode {
  let node = rootDecl;
  for (const seg of segs) {
    if (node.kind === "terminal") {
      throw new Error(`路由路径 "${rawPath}" 穿越末端（段 "${seg}"）`);
    }
    if (node.kind === "container") {
      const child = node.children[seg];
      if (child === undefined) {
        throw new Error(`路由路径 "${rawPath}" 不可解析：容器缺子键 "${seg}"`);
      }
      node = child;
    } else if (node.kind === "map") {
      const mapDecl: MapDecl = node;
      if (/^\d+$/.test(seg)) {
        throw new Error(`路由路径 "${rawPath}" 的映射层不能用数字下标（段 "${seg}"）`);
      }
      if (!isDynamicKeyName(seg)) {
        throw new Error(`路由路径 "${rawPath}" 的映射键名 "${seg}" 非法`);
      }
      if (mapDecl.keys !== undefined && !mapDecl.keys.includes(seg)) {
        throw new Error(`路由路径 "${rawPath}" 的 map 节点未声明键 "${seg}"`);
      }
      node = mapDecl.element;
    } else {
      if (!/^\d+$/.test(seg)) {
        throw new Error(`路由路径 "${rawPath}" 的数组层需要 [数字] 下标（段 "${seg}"）`);
      }
      node = node.element;
    }
  }
  return node;
}

/** 规范化并校验单条原始路由规则（ratio / priority 缺省值与数值符号约束）。 */
export function normalizeValueRouteRule(raw: RawValueRouteRule, atPath: string): ValueRouteRule {
  if (raw.target.length === 0) {
    throw new Error(`数值路由 target 不能为空（${atPath}）`);
  }
  if (typeof raw.threshold === "number" && !Number.isFinite(raw.threshold)) {
    throw new Error(`数值路由 threshold 必须是有限数或非空路径（${atPath}）`);
  }
  if (typeof raw.threshold === "string" && raw.threshold.length === 0) {
    throw new Error(`数值路由 threshold 路径不能为空（${atPath}）`);
  }
  const ratio = raw.ratio ?? 1;
  const priority = raw.priority ?? 0;
  if (!Number.isFinite(ratio)) {
    throw new Error(`数值路由 ratio 必须是有限数（${atPath}）`);
  }
  if (!Number.isFinite(priority)) {
    throw new Error(`数值路由 priority 必须是有限数（${atPath}）`);
  }
  if (raw.mode === "intercept" && !(ratio > 0)) {
    throw new Error(`intercept 路由规则的 ratio 必须大于 0（${atPath}，当前 ${ratio}）`);
  }
  if (raw.mode === "overflow" && ratio === 0) {
    throw new Error(`overflow 路由规则的 ratio 不能为 0（${atPath}）`);
  }
  return {
    mode: raw.mode,
    direction: raw.direction,
    target: raw.target,
    threshold: raw.threshold,
    ratio,
    priority,
  };
}

/**
 * 校验单条路由规则在给定声明作用域内的合法性：
 * 源末端是非从动 number 末端；target 指向同作用域可写非系统非从动 number 末端且非自身；
 * threshold 若为字符串则指向同作用域 number 末端（允许从动与只读投影）。
 */
export function validateValueRouteRule(
  raw: RawValueRouteRule,
  sourceDecl: DeclNode,
  sourcePath: string,
  rootDecl: DeclNode,
  atPath = sourcePath,
): ValueRouteRule {
  if (sourceDecl.kind !== "terminal" || sourceDecl.valueType !== "number" || sourceDecl.formula !== undefined) {
    throw new Error(`数值路由只能挂在非从动的 number 末端声明上（${atPath}）`);
  }
  if (sourceDecl.projectionOnly === true || sourceDecl.system === true) {
    throw new Error(`数值路由不能挂在系统或只读投影末端上（${atPath}）`);
  }
  const rule = normalizeValueRouteRule(raw, atPath);
  const targetSegs = assertSameScopeConcretePath(rule.target, "target", atPath);
  const sourceSegs = splitRoutePath(sourcePath);
  if (targetSegs.join(".") === sourceSegs.join(".")) {
    throw new Error(`数值路由 target "${rule.target}" 不能指向自身路径（${atPath}）`);
  }
  let targetDecl: DeclNode;
  try {
    targetDecl = resolveRelativeDecl(rootDecl, targetSegs, rule.target);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`数值路由 target "${rule.target}" 不可解析（${atPath}）：${detail}`);
  }
  if (targetDecl.kind !== "terminal" || targetDecl.valueType !== "number") {
    throw new Error(`数值路由 target "${rule.target}" 必须解析到 number 末端（${atPath}）`);
  }
  if (targetDecl.projectionOnly === true) {
    throw new Error(`数值路由 target "${rule.target}" 不能指向只读投影末端（${atPath}）`);
  }
  if (targetDecl.formula !== undefined) {
    throw new Error(`数值路由 target "${rule.target}" 不能指向从动末端（${atPath}）`);
  }
  if (targetDecl.system === true) {
    throw new Error(`数值路由 target "${rule.target}" 不能指向系统末端（${atPath}）`);
  }

  if (typeof rule.threshold === "string") {
    const threshSegs = assertSameScopeConcretePath(rule.threshold, "threshold", atPath);
    let threshDecl: DeclNode;
    try {
      threshDecl = resolveRelativeDecl(rootDecl, threshSegs, rule.threshold);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`数值路由 threshold "${rule.threshold}" 不可解析（${atPath}）：${detail}`);
    }
    if (threshDecl.kind !== "terminal" || threshDecl.valueType !== "number") {
      throw new Error(`数值路由 threshold "${rule.threshold}" 必须解析到 number 末端（${atPath}）`);
    }
  }
  return rule;
}

/** 静态成环检测：以 sourcePath -> rule.target 建有向图，存在环路时抛出含环路径的 Error。 */
export function validateRoutingGraph(entries: readonly RoutingGraphEntry[], scopeLabel?: string): void {
  const adj = new Map<string, string[]>();
  for (const entry of entries) {
    const from = splitRoutePath(entry.sourcePath).join(".");
    let list = adj.get(from);
    if (list === undefined) {
      list = [];
      adj.set(from, list);
    }
    for (const rule of entry.rules) {
      const to = splitRoutePath(rule.target).join(".");
      list.push(to);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (node: string, chain: string[]): void => {
    const s = state.get(node);
    if (s === "done") return;
    if (s === "visiting") {
      const cycle = [...chain.slice(chain.indexOf(node)), node];
      const scope = scopeLabel === undefined ? "" : `（${scopeLabel}）`;
      throw new Error(`数值路由存在静态环路${scope}：${cycle.join(" -> ")}`);
    }
    state.set(node, "visiting");
    for (const next of adj.get(node) ?? []) {
      visit(next, [...chain, next]);
    }
    state.set(node, "done");
  };
  for (const node of adj.keys()) {
    if (state.get(node) === undefined) visit(node, [node]);
  }
}

function matchesDirection(direction: ValueRouteDirection, delta: number): boolean {
  if (direction === "increase") return delta > 0;
  if (direction === "decrease") return delta < 0;
  return delta !== 0;
}

function originRank(origin: ValueRouteOrigin | undefined): number {
  switch (origin) {
    case "status":
      return 0;
    case "private":
      return 1;
    case "universal":
      return 2;
    case "static":
    default:
      return 3;
  }
}

function compareRules(a: ValueRouteRule, b: ValueRouteRule): number {
  if (b.priority !== a.priority) return b.priority - a.priority;
  return originRank(a.origin) - originRank(b.origin);
}

/**
 * 运行期确定性数值流分流求解器：
 * 先按优先级执行 intercept（代理按比例与阈值吸收剩余增量并递归），
 * 再按优先级执行 overflow（原变量按阈值截断后按比例递归转发溢出量），
 * 最终按首次受影响路径顺序合并输出净变化列表。
 */
export function planRoutedNumericWrites(input: PlanRoutedNumericWritesInput): RoutedNumericWrite[] {
  if (!Number.isFinite(input.delta)) {
    throw new Error(`数值路由增量必须是有限数值（${input.sourcePath}）`);
  }
  const maxDepth = input.maxDepth ?? DEFAULT_MAX_DEPTH;
  const initialValues = new Map<string, number>();
  const virtualValues = new Map<string, number>();
  const affectedOrder: string[] = [];
  const seenAffected = new Set<string>();
  const activeStack = new Set<string>();

  const getNum = (relPath: string): number | undefined => {
    if (virtualValues.has(relPath)) return virtualValues.get(relPath);
    const val = input.readNumber(relPath);
    if (val === undefined || !Number.isFinite(val)) return undefined;
    initialValues.set(relPath, val);
    virtualValues.set(relPath, val);
    return val;
  };

  const setNum = (relPath: string, nextVal: number): void => {
    virtualValues.set(relPath, nextVal);
    if (!seenAffected.has(relPath)) {
      seenAffected.add(relPath);
      affectedOrder.push(relPath);
    }
  };

  const applyDelta = (path: string, delta: number, depth: number, trail: string[]): void => {
    if (activeStack.has(path)) {
      const cycle = [...trail.slice(trail.indexOf(path)), path];
      throw new Error(`数值路由运行期成环：${cycle.join(" -> ")}`);
    }
    if (depth > maxDepth) {
      throw new Error(`数值路由超过最大递归深度 ${maxDepth}：${[...trail, path].join(" -> ")}`);
    }
    activeStack.add(path);
    try {
      let remainingDelta = delta;
      const isActive = input.isPathActive;
      const rawRules = isActive !== undefined && !isActive(path) ? [] : input.rulesFor(path);
      const rules =
        isActive === undefined ? rawRules : rawRules.filter((rule) => isActive(rule.target));

      // 阶段 1：intercept
      const interceptRules = rules
        .filter((rule) => rule.mode === "intercept" && matchesDirection(rule.direction, remainingDelta))
        .sort(compareRules);

      for (const rule of interceptRules) {
        if (remainingDelta === 0) break;
        const proxyVal = getNum(rule.target);
        const thresh = typeof rule.threshold === "number" ? rule.threshold : getNum(rule.threshold);
        if (proxyVal === undefined || thresh === undefined) continue;

        const neededProxyDelta = remainingDelta * rule.ratio;
        let proxyDelta = 0;
        if (neededProxyDelta < 0) {
          if (proxyVal > thresh) {
            const avail = proxyVal - thresh;
            proxyDelta = -Math.min(avail, -neededProxyDelta);
          }
        } else if (neededProxyDelta > 0) {
          if (proxyVal < thresh) {
            const avail = thresh - proxyVal;
            proxyDelta = Math.min(avail, neededProxyDelta);
          }
        }

        if (proxyDelta !== 0) {
          const consumed = proxyDelta / rule.ratio;
          remainingDelta -= consumed;
          if (Math.abs(remainingDelta) < ZERO_EPSILON) remainingDelta = 0;
          applyDelta(rule.target, proxyDelta, depth + 1, [...trail, path]);
        }
      }

      // 阶段 2：原变量落账 + overflow
      if (remainingDelta === 0) return;
      const curVal = getNum(path);
      if (curVal === undefined) {
        throw new Error(`数值路由源路径未物化或非有限数值：${path}`);
      }

      const overflowRules = rules
        .filter((rule) => rule.mode === "overflow" && matchesDirection(rule.direction, remainingDelta))
        .sort(compareRules);

      let effectiveDelta = remainingDelta;
      const forwards: Array<{ target: string; delta: number }> = [];
      for (const rule of overflowRules) {
        const targetVal = getNum(rule.target);
        if (targetVal === undefined || (isActive !== undefined && !isActive(rule.target))) continue;
        const thresh = typeof rule.threshold === "number" ? rule.threshold : getNum(rule.threshold);
        if (thresh === undefined) continue;
        if (effectiveDelta > 0 && curVal + effectiveDelta > thresh) {
          const allowed = Math.max(0, thresh - curVal);
          const overflowAmt = effectiveDelta - allowed;
          effectiveDelta = allowed;
          forwards.push({ target: rule.target, delta: overflowAmt * rule.ratio });
        } else if (effectiveDelta < 0 && curVal + effectiveDelta < thresh) {
          const allowed = Math.min(0, thresh - curVal);
          const overflowAmt = effectiveDelta - allowed;
          effectiveDelta = allowed;
          forwards.push({ target: rule.target, delta: overflowAmt * rule.ratio });
        }
      }

      if (effectiveDelta !== 0) {
        setNum(path, curVal + effectiveDelta);
      }
      for (const fwd of forwards) {
        if (Math.abs(fwd.delta) < ZERO_EPSILON) continue;
        applyDelta(fwd.target, fwd.delta, depth + 1, [...trail, path]);
      }
    } finally {
      activeStack.delete(path);
    }
  };

  if (input.delta === 0) return [];
  applyDelta(input.sourcePath, input.delta, 0, []);

  const writes: RoutedNumericWrite[] = [];
  for (const path of affectedOrder) {
    const before = initialValues.get(path);
    const after = virtualValues.get(path);
    if (before === undefined || after === undefined || after === before) continue;
    writes.push({ path, before, after, delta: after - before });
  }
  return writes;
}

// ---------------------------------------------------------------------------
// 通用 / 私有路由字典物化与 HTTP 请求校验
// ---------------------------------------------------------------------------

export interface MaterializedValueRouteEntry {
  source: string;
  mode: ValueRouteMode;
  direction: ValueRouteDirection;
  target: string;
  threshold: string;
  ratio?: number;
  priority?: number;
  describe?: string;
  active_when?: string;
  ref?: string;
}

const ROUTE_ENTRY_ALLOWED_KEYS = new Set([
  "source",
  "mode",
  "direction",
  "target",
  "threshold",
  "ratio",
  "priority",
  "describe",
  "active_when",
  "ref",
  "tags",
  "detags",
]);

function unwrapRouteField(v: unknown): unknown {
  return isTerminalLike(v) ? (v as { value: unknown }).value : v;
}

function assertValidRouteEndpointPath(rawPath: string, role: string, atPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "") {
    throw new Error(`数值路由 ${role} 不能为空（${atPath}）`);
  }
  const segs = splitRoutePath(trimmed);
  if (segs.includes("*")) {
    throw new Error(`数值路由 ${role} "${trimmed}" 不得包含 [*] 通配（${atPath}）`);
  }
  const head = segs[0]!;
  if (head === "events" || head === "lores" || head === "sys") {
    throw new Error(`数值路由 ${role} "${trimmed}" 不能指向 "${head}" 根（${atPath}）`);
  }
  if (head === "world" && segs.length < 2) {
    throw new Error(`数值路由 ${role} "${trimmed}" 缺少 world 根内路径段（${atPath}）`);
  }
  if (head === "characters" && segs.length < 3) {
    throw new Error(`数值路由 ${role} "${trimmed}" 缺少 characters.<cid>.<path> 路径段（${atPath}）`);
  }
  return trimmed;
}

function assertValidRouteKey(routeId: string, label: string): void {
  if (typeof routeId !== "string" || routeId.trim() === "" || routeId !== routeId.trim()) {
    throw new Error(`${label} 路由 ID ${JSON.stringify(routeId)} 不能为空或包含首尾空白`);
  }
  if (RESERVED_CHILD_KEYS.has(routeId)) {
    throw new Error(`${label} 路由 ID "${routeId}" 不能使用保留键名`);
  }
  if (!isDynamicKeyName(routeId)) {
    throw new Error(`${label} 路由 ID "${routeId}" 非法（不能包含 . / [ / ]、纯数字或 *）`);
  }
}

/**
 * 物化路由字典（兼容末端外壳 `{ value, tags }` 与裸值，保留可选 `active_when` / `ref` /
 * `describe` / `ratio` / `priority`）；用于 `GET /api/worlds/:setId/routes` 等读取出口。
 */
export function materializeRoutesDictionary(rawRoutes: unknown): Record<string, MaterializedValueRouteEntry> {
  if (rawRoutes === null || rawRoutes === undefined) return {};
  if (!isPlainObject(rawRoutes)) {
    throw new Error("routes 必须是字典对象");
  }
  const out: Record<string, MaterializedValueRouteEntry> = {};
  for (const [routeId, rawEntry] of Object.entries(rawRoutes)) {
    if (RESERVED_CHILD_KEYS.has(routeId)) continue;
    if (!isPlainObject(rawEntry)) continue;
    const sourceVal = unwrapRouteField(rawEntry["source"]);
    const modeVal = unwrapRouteField(rawEntry["mode"]);
    const directionVal = unwrapRouteField(rawEntry["direction"]);
    const targetVal = unwrapRouteField(rawEntry["target"]);
    const thresholdVal = unwrapRouteField(rawEntry["threshold"]);
    const ratioVal = unwrapRouteField(rawEntry["ratio"]);
    const priorityVal = unwrapRouteField(rawEntry["priority"]);
    const describeVal = unwrapRouteField(rawEntry["describe"]);
    const activeWhenVal = rawEntry["active_when"];
    const refVal = rawEntry["ref"];

    const entry: Record<string, unknown> = {};
    if (typeof sourceVal === "string") entry["source"] = sourceVal;
    if (typeof modeVal === "string") entry["mode"] = modeVal;
    if (typeof directionVal === "string") entry["direction"] = directionVal;
    if (typeof targetVal === "string") entry["target"] = targetVal;
    if (typeof thresholdVal === "number" && Number.isFinite(thresholdVal)) {
      entry["threshold"] = String(thresholdVal);
    } else if (typeof thresholdVal === "string") {
      entry["threshold"] = thresholdVal;
    }
    if (typeof ratioVal === "number" && Number.isFinite(ratioVal)) entry["ratio"] = ratioVal;
    if (typeof priorityVal === "number" && Number.isFinite(priorityVal)) entry["priority"] = priorityVal;
    if (typeof describeVal === "string" && describeVal !== "") entry["describe"] = describeVal;
    if (typeof activeWhenVal === "string" && activeWhenVal !== "") entry["active_when"] = activeWhenVal;
    if (typeof refVal === "string" && refVal !== "") entry["ref"] = refVal;

    out[routeId] = entry as unknown as MaterializedValueRouteEntry;
  }
  return out;
}

/**
 * 严格校验路由字典（用于 `PUT /api/worlds/:setId/routes` 与 `PUT /api/characters/:id`），
 * 任一条不合法即抛 Error；全部通过后返回规范化后的物化字典。
 */
export function validateRoutesDictionary(
  rawRoutes: unknown,
  label = "routes",
): Record<string, MaterializedValueRouteEntry> {
  if (!isPlainObject(rawRoutes)) {
    throw new Error(`${label} 必须是字典对象`);
  }
  const out: Record<string, MaterializedValueRouteEntry> = {};
  for (const [routeId, rawEntry] of Object.entries(rawRoutes)) {
    assertValidRouteKey(routeId, label);
    const atPath = `${label}.${routeId}`;
    if (!isPlainObject(rawEntry)) {
      throw new Error(`数值路由条目必须是对象（${atPath}）`);
    }
    for (const key of Object.keys(rawEntry)) {
      if (key === "enabled") {
        throw new Error(`数值路由不支持 enabled 开关：存在即生效、移除即失效（${atPath}）`);
      }
      if (!ROUTE_ENTRY_ALLOWED_KEYS.has(key)) {
        throw new Error(`数值路由含未知字段 "${key}"（${atPath}）`);
      }
    }

    const sourceRaw = unwrapRouteField(rawEntry["source"]);
    if (typeof sourceRaw !== "string") {
      throw new Error(`数值路由 source 必须是非空字符串（${atPath}）`);
    }
    const source = assertValidRouteEndpointPath(sourceRaw, "source", atPath);

    const modeRaw = unwrapRouteField(rawEntry["mode"]);
    if (typeof modeRaw !== "string" || !(VALUE_ROUTE_MODES as readonly string[]).includes(modeRaw)) {
      throw new Error(`数值路由 mode 必须是 intercept 或 overflow（${atPath}）`);
    }
    const mode = modeRaw as ValueRouteMode;

    const directionRaw = unwrapRouteField(rawEntry["direction"]);
    if (
      typeof directionRaw !== "string" ||
      !(VALUE_ROUTE_DIRECTIONS as readonly string[]).includes(directionRaw)
    ) {
      throw new Error(`数值路由 direction 必须是 increase、decrease 或 both（${atPath}）`);
    }
    const direction = directionRaw as ValueRouteDirection;

    const targetRaw = unwrapRouteField(rawEntry["target"]);
    if (typeof targetRaw !== "string") {
      throw new Error(`数值路由 target 必须是非空字符串（${atPath}）`);
    }
    const target = assertValidRouteEndpointPath(targetRaw, "target", atPath);
    if (splitRoutePath(source).join(".") === splitRoutePath(target).join(".")) {
      throw new Error(`数值路由 target "${target}" 不能与 source 相同（${atPath}）`);
    }

    const thresholdRaw = unwrapRouteField(rawEntry["threshold"]);
    let threshold: string;
    if (typeof thresholdRaw === "number") {
      if (!Number.isFinite(thresholdRaw)) {
        throw new Error(`数值路由 threshold 必须是有限数值或非空路径（${atPath}）`);
      }
      threshold = String(thresholdRaw);
    } else if (typeof thresholdRaw === "string") {
      const trimmed = thresholdRaw.trim();
      if (trimmed === "") {
        throw new Error(`数值路由 threshold 不能为空（${atPath}）`);
      }
      const asNum = Number(trimmed);
      if (Number.isFinite(asNum)) {
        threshold = trimmed;
      } else {
        threshold = assertValidRouteEndpointPath(trimmed, "threshold", atPath);
      }
    } else {
      throw new Error(`数值路由 threshold 必须是非空字符串或有限数字（${atPath}）`);
    }

    let ratio: number | undefined;
    if (rawEntry["ratio"] !== undefined && rawEntry["ratio"] !== null) {
      const ratioRaw = unwrapRouteField(rawEntry["ratio"]);
      if (typeof ratioRaw !== "number" || !Number.isFinite(ratioRaw)) {
        throw new Error(`数值路由 ratio 必须是有限数值（${atPath}）`);
      }
      ratio = ratioRaw;
    }
    const effectiveRatio = ratio ?? 1;
    if (mode === "intercept" && !(effectiveRatio > 0)) {
      throw new Error(`intercept 路由规则的 ratio 必须大于 0（${atPath}，当前 ${effectiveRatio}）`);
    }
    if (mode === "overflow" && effectiveRatio === 0) {
      throw new Error(`overflow 路由规则的 ratio 不能为 0（${atPath}）`);
    }

    let priority: number | undefined;
    if (rawEntry["priority"] !== undefined && rawEntry["priority"] !== null) {
      const priorityRaw = unwrapRouteField(rawEntry["priority"]);
      if (typeof priorityRaw !== "number" || !Number.isFinite(priorityRaw)) {
        throw new Error(`数值路由 priority 必须是有限数值（${atPath}）`);
      }
      priority = priorityRaw;
    }

    let describe: string | undefined;
    if (rawEntry["describe"] !== undefined) {
      const describeRaw = unwrapRouteField(rawEntry["describe"]);
      if (typeof describeRaw !== "string") {
        throw new Error(`数值路由 describe 必须是字符串（${atPath}）`);
      }
      if (describeRaw !== "") describe = describeRaw;
    }

    let activeWhen: string | undefined;
    if (rawEntry["active_when"] !== undefined) {
      if (typeof rawEntry["active_when"] !== "string") {
        throw new Error(`数值路由 active_when 必须是字符串（${atPath}）`);
      }
      const trimmed = rawEntry["active_when"].trim();
      if (trimmed !== "") {
        compileScopedFormula(trimmed, { allowDice: false, atPath: `${atPath}.active_when` });
        activeWhen = trimmed;
      }
    }

    let ref: string | undefined;
    if (rawEntry["ref"] !== undefined) {
      if (typeof rawEntry["ref"] !== "string") {
        throw new Error(`数值路由 ref 必须是字符串（${atPath}）`);
      }
      const trimmed = rawEntry["ref"].trim();
      if (trimmed !== "") {
        assertValidRefPath(trimmed, `${atPath}.ref`);
        ref = trimmed;
      }
    }

    out[routeId] = {
      source,
      mode,
      direction,
      target,
      threshold,
      ...(ratio !== undefined ? { ratio } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(describe !== undefined ? { describe } : {}),
      ...(activeWhen !== undefined ? { active_when: activeWhen } : {}),
      ...(ref !== undefined ? { ref } : {}),
    };
  }
  return out;
}

/**
 * 解析并校验 `PUT /api/worlds/:setId/routes` 请求体：
 * 支持直接传路由字典 `{ [routeId]: routeObj }`，或包装形态 `{ routes: { [routeId]: routeObj } }`。
 */
export function parseRoutesPutPayload(body: unknown): Record<string, MaterializedValueRouteEntry> {
  if (!isPlainObject(body)) {
    throw new Error("路由请求体必须是字典对象");
  }
  const keys = Object.keys(body);
  const routesObj =
    keys.length === 1 &&
    Object.hasOwn(body, "routes") &&
    isPlainObject(body["routes"]) &&
    !Object.hasOwn(body["routes"], "source")
      ? body["routes"]
      : body;
  return validateRoutesDictionary(routesObj, "routes");
}
