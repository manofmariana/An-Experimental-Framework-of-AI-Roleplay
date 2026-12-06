/**
 * 按分类插入（truth 层；纯内存）：按元素自带的 `category` 找到同名分类数组，
 * 校验成员资格与容量后整数组 `=` 经 `writeVars` 落账。唯一写出口仍是 writeVars，
 * 本模块只做定位、容量策略与组装，不直接调 writeRaw、不打印、不落盘。
 *
 * 分类数组由变量模板注册（`category: true` 的数组，数组名 = 分类名）；world 与
 * character 各自解析：world 路径 = `world.<根内路径>`，character 路径 =
 * `characters.<cid>.<根内路径>`。未知分类 = 本 API 拒绝并列出既有分类名（落普通库存
 * 由调用方决定）。
 *
 * 容量：当前长度 < maxItems 或 maxItems 缺省 = 追加到末尾；已满时按 overflow 策略
 * 处理——`reject` 抛错，确定性策略 `evict-oldest` 淘汰下标 0 并追加（数组顺序即时间序，
 * 插入永远追加）。交互策略（`confirm-evict-oldest` / `choose-victim` / `choose-replace`）
 * 由调用方经 `inspectCategoryOverflow` 预检后给出 `resolution`：confirm = 淘汰下标 0 并追加、
 * evict = 淘汰指定下标并追加、replace = 原地替换指定下标、skip = 放弃插入。未提供
 * resolution（无 UI 的 headless/CLI 路径）= 三种交互策略确定性兜底为淘汰下标 0 并追加。
 * 决策与策略不匹配或下标越界 = 抛错且零落账。脏数据超容量 = 直接抛错（不静默淘汰多个）。
 * 元素须补齐元素结构声明的全部 required 字段（插入 API 是元素创建主入口）；元素类型、
 * 分类成员与容量最终由 writeVars 再校验。
 *
 * 在 draft 上调用：各类拒绝均抛错且零落账；writeVars 的落账不是事务，写入后的从动
 * 级联失败由调用方丢弃整个 draft。
 */
import {
  isInteractiveOverflowPolicy,
  type ArrayOverflowPolicy,
  type CategoryArrayEntry,
  type InteractiveOverflowPolicy,
} from "../vars/template.js";
import { validateRequiredNodes } from "../vars/tree.js";
import { getByPath, type VarChange } from "./varChanges.js";
import { writeVars, type VarWriteDeps, type VarWriteStores, type WriteChannel } from "./varWrite.js";

/** 插入目标根：world 单树，或某个角色树。 */
export type CategoryInsertTarget =
  | { kind: "world" }
  | { kind: "character"; cid: string };

/** 满容量时的一次溢出决策（无 UI 场景省略 = 确定性兜底淘汰下标 0）。 */
export type OverflowResolution =
  /** 确认淘汰最旧（仅 confirm-evict-oldest / evict-oldest）。 */
  | { kind: "confirm" }
  /** 淘汰指定下标，新元素追加到末尾（仅 choose-victim）。 */
  | { kind: "evict"; index: number }
  /** 用新元素原地替换指定下标（仅 choose-replace）。 */
  | { kind: "replace"; index: number }
  /** 放弃本次插入（不写盘）。 */
  | { kind: "skip" };

/** 按分类插入请求：item 必须是普通对象，含非空 string `category` 并补齐元素结构全部 required 字段。 */
export interface InsertByCategorySpec {
  target: CategoryInsertTarget;
  /** 待插入元素（原始对象，必须含 string category 字段与全部 required 字段）。 */
  item: unknown;
  /** 写入通道，缺省 program。 */
  channel?: WriteChannel;
  /** 满容量决策；省略 = 无 UI 确定性兜底（交互策略淘汰下标 0，等价 evict-oldest）。 */
  resolution?: OverflowResolution;
}

/** 按分类插入结果：落点定位信息与本次全部 VarChange（含写入后的从动级联）。 */
export interface InsertByCategoryResult {
  category: string;
  /** 绝对真值路径，如 characters.C0.equipments.head / world.slots.head。 */
  arrayPath: string;
  /** 新元素在数组中的下标（skip = -1；replace = 被替换位）。 */
  index: number;
  /** 被淘汰/被替换的旧元素（确实发生淘汰时存在）；不做深拷贝。 */
  evicted?: unknown;
  /** 玩家放弃插入（仅 resolution = skip）：不写盘、changes 为空。 */
  skipped?: true;
  /** 原地替换的落点（仅 replace 决策）。 */
  replacedIndex?: number;
  changes: VarChange[];
}

/** 交互策略满容量预检结果：调用方据此向玩家发起溢出选择。 */
export interface CategoryOverflowInspection {
  policy: InteractiveOverflowPolicy;
  category: string;
  /** 绝对真值路径，如 characters.C0.equipments.head。 */
  arrayPath: string;
  maxItems: number;
  /** 当前数组元素（副本）。 */
  existing: readonly unknown[];
  /** 待插入元素（不做深拷贝）。 */
  incoming: unknown;
}

/** 定位后的分类数组上下文（insertByCategory 与 inspectCategoryOverflow 共用的校验产物）。 */
interface LocatedCategoryArray {
  category: string;
  entry: CategoryArrayEntry;
  arrayPath: string;
  /** 当前元素副本。 */
  list: unknown[];
  maxItems: number | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 分类注册表 → 未知分类报错文本（既有分类名排序；空注册表说明该根无分类）。 */
function unknownCategoryMessage(category: string, registry: ReadonlyMap<string, CategoryArrayEntry>): string {
  const known = [...registry.keys()].sort();
  return known.length === 0
    ? `未知分类 "${category}"（当前根没有注册任何分类数组）`
    : `未知分类 "${category}"（现有分类：${known.join(", ")}）`;
}

/**
 * 定位分类数组并完成全部前置校验（item 形状 / 分类存在 / 数组定位 / 容量不变量）。
 * 所有拒绝都在落账前抛出；返回值中的 list 是当前元素的副本。
 */
function locateCategoryArray(
  stores: VarWriteStores,
  spec: InsertByCategorySpec,
  deps: VarWriteDeps,
): LocatedCategoryArray {
  const item = spec.item;
  if (!isPlainObject(item)) {
    throw new Error("按分类插入的元素必须是普通对象");
  }
  const category = item["category"];
  if (typeof category !== "string" || category === "") {
    throw new Error("按分类插入的元素必须有非空 string category 字段");
  }

  const registry =
    spec.target.kind === "world"
      ? deps.template.categories.world
      : deps.template.categories.character;
  const entry = registry.get(category);
  if (entry === undefined) throw new Error(unknownCategoryMessage(category, registry));

  let root: unknown;
  let rootPrefix: string;
  if (spec.target.kind === "world") {
    const world = stores.world;
    if (world === undefined) throw new Error("world 目标需要世界根");
    root = world.world;
    rootPrefix = "world";
  } else {
    const characters = stores.characters;
    if (characters === undefined) throw new Error("character 目标需要角色表");
    const { cid } = spec.target;
    if (characters.trees()[cid] === undefined) throw new Error(`未知角色 CID: ${cid}`);
    root = characters.tree(cid);
    rootPrefix = `characters.${cid}`;
  }

  const arrayPath = `${rootPrefix}.${entry.path}`;
  const current = getByPath(root, entry.path);
  if (current !== undefined && !Array.isArray(current)) {
    throw new Error(`分类数组 "${arrayPath}" 的当前值不是数组`);
  }
  const list: unknown[] = current === undefined ? [] : [...current];

  const maxItems = entry.decl.maxItems;
  if (maxItems !== undefined && list.length > maxItems) {
    throw new Error(`分类数组 "${arrayPath}" 当前长度 ${list.length} 超出容量 ${maxItems}`);
  }
  return { category, entry, arrayPath, list, maxItems };
}

/** 决策下标校验（整数且落在 [0, length)）。 */
function assertDecisionIndex(arrayPath: string, kind: "evict" | "replace", index: number, length: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new Error(`分类数组 "${arrayPath}" 的 ${kind} 决策下标 ${index} 越界（当前长度 ${length}）`);
  }
  return index;
}

/** 决策与声明的溢出策略不匹配（拒绝且零落账）。 */
function assertPolicyAccepts(
  arrayPath: string,
  policy: ArrayOverflowPolicy | undefined,
  kind: OverflowResolution["kind"],
): void {
  throw new Error(`分类数组 "${arrayPath}" 的溢出策略 ${policy ?? "（缺省）"} 不接受 ${kind} 决策`);
}

/**
 * 满容量预检：需要玩家决策且确实已满时返回请求载荷，否则 null。
 * 校验口径与 insertByCategory 完全一致（同一个定位辅助函数），调用方据结果发起选择后
 * 把决策回填到 `InsertByCategorySpec.resolution`。
 */
export function inspectCategoryOverflow(
  stores: VarWriteStores,
  spec: InsertByCategorySpec,
  deps: VarWriteDeps,
): CategoryOverflowInspection | null {
  const located = locateCategoryArray(stores, spec, deps);
  const policy = located.entry.decl.overflow;
  if (located.maxItems === undefined || located.list.length < located.maxItems) return null;
  if (policy === undefined || !isInteractiveOverflowPolicy(policy)) return null;
  return {
    policy,
    category: located.category,
    arrayPath: located.arrayPath,
    maxItems: located.maxItems,
    existing: [...located.list],
    incoming: spec.item,
  };
}

/**
 * 按分类插入：所有校验在落账前完成（未知分类/形状/容量/决策/required 违反 = 抛错、数组不变）；
 * 写后从动级联失败由调用方丢弃 draft（写入口落账非事务）。
 */
export function insertByCategory(
  stores: VarWriteStores,
  spec: InsertByCategorySpec,
  deps: VarWriteDeps,
): InsertByCategoryResult {
  const { category, entry, arrayPath, list, maxItems } = locateCategoryArray(stores, spec, deps);
  const resolution = spec.resolution;
  const policy = entry.decl.overflow;

  // 玩家放弃插入：不写盘（未满时同样成立——选择语义优先于容量）
  if (resolution?.kind === "skip") {
    return { category, arrayPath, index: -1, skipped: true, changes: [] };
  }

  let evicted: unknown;
  let evictedAny = false;
  let replacedIndex: number | undefined;
  let next: unknown[];
  if (maxItems === undefined || list.length < maxItems) {
    next = [...list, spec.item];
  } else if (resolution !== undefined) {
    // 满容量且调用方给了决策：策略与决策必须匹配，下标必须落在当前长度内
    if (resolution.kind === "confirm") {
      if (policy !== "confirm-evict-oldest" && policy !== "evict-oldest") {
        assertPolicyAccepts(arrayPath, policy, resolution.kind);
      }
      evicted = list[0];
      evictedAny = true;
      next = [...list.slice(1), spec.item];
    } else if (resolution.kind === "evict") {
      if (policy !== "choose-victim") assertPolicyAccepts(arrayPath, policy, resolution.kind);
      const victim = assertDecisionIndex(arrayPath, "evict", resolution.index, list.length);
      evicted = list[victim];
      evictedAny = true;
      next = [...list.slice(0, victim), ...list.slice(victim + 1), spec.item];
    } else {
      // replace：原地替换，长度不变
      if (policy !== "choose-replace") assertPolicyAccepts(arrayPath, policy, resolution.kind);
      const target = assertDecisionIndex(arrayPath, "replace", resolution.index, list.length);
      evicted = list[target];
      evictedAny = true;
      replacedIndex = target;
      next = [...list];
      next[target] = spec.item;
    }
  } else if (policy === "evict-oldest" || (policy !== undefined && isInteractiveOverflowPolicy(policy))) {
    // 无 UI 确定性兜底：淘汰下标 0 并追加（交互策略与 evict-oldest 同口径）
    evicted = list[0];
    evictedAny = true;
    next = [...list.slice(1), spec.item];
  } else if (policy === "reject") {
    throw new Error(`分类数组 "${arrayPath}" 已达容量 ${maxItems}（分类 "${category}"，策略 reject）`);
  } else {
    throw new Error(`分类数组 "${arrayPath}" 已满且缺少溢出策略`);
  }

  validateRequiredNodes(arrayPath, entry.decl, next);

  const changes = writeVars(
    stores,
    [{ path: arrayPath, op: "=", value: next }],
    spec.channel ?? "program",
    deps,
  );
  const result: InsertByCategoryResult = {
    category,
    arrayPath,
    index: replacedIndex ?? next.length - 1,
    changes,
  };
  if (evictedAny) result.evicted = evicted;
  if (replacedIndex !== undefined) result.replacedIndex = replacedIndex;
  return result;
}
