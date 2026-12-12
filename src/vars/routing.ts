import { z } from "zod";
import { isNodeActive } from "./activeWhen.js";
import { resolveNodeOverlay } from "./refs.js";
import type { DeclNode, MapDecl } from "./template.js";

/**
 * 数值流路由原语（纯逻辑，仅依赖 zod 与同层类型定义）：
 * - intercept：写入前按阈值与比例优先由代理变量吸收增量（如护盾抵伤）；
 * - overflow：原变量按阈值截断后将溢出量按比例转发至目标变量（如溢出转蓄力/反噬）。
 */

export const VALUE_ROUTE_MODES = ["intercept", "overflow"] as const;
export type ValueRouteMode = (typeof VALUE_ROUTE_MODES)[number];

export const VALUE_ROUTE_DIRECTIONS = ["increase", "decrease", "both"] as const;
export type ValueRouteDirection = (typeof VALUE_ROUTE_DIRECTIONS)[number];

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
const DEFAULT_MAX_DEPTH = 16;
const ZERO_EPSILON = 1e-12;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isTerminalLike(v: unknown): boolean {
  return isPlainObject(v) && Object.hasOwn(v, "value");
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
        .sort((a, b) => b.priority - a.priority);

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
        .sort((a, b) => b.priority - a.priority);

      let effectiveDelta = remainingDelta;
      const forwards: Array<{ target: string; delta: number }> = [];
      for (const rule of overflowRules) {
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
