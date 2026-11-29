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
 * 处理——`reject` 抛错、`evict-oldest` 淘汰下标 0（数组顺序即时间序，插入永远追加）。
 * 脏数据超容量 = 直接抛错（不静默淘汰多个）。元素须补齐元素结构声明的全部 required
 * 字段（插入 API 是元素创建主入口）；元素类型、分类成员与容量最终由 writeVars 再校验。
 *
 * 在 draft 上调用：各类拒绝均抛错且零落账；writeVars 的落账不是事务，写入后的从动
 * 级联失败由调用方丢弃整个 draft。
 */
import type { CategoryArrayEntry } from "../vars/template.js";
import { validateRequiredNodes } from "../vars/tree.js";
import { getByPath, type VarChange } from "./varChanges.js";
import { writeVars, type VarWriteDeps, type VarWriteStores, type WriteChannel } from "./varWrite.js";

/** 插入目标根：world 单树，或某个角色树。 */
export type CategoryInsertTarget =
  | { kind: "world" }
  | { kind: "character"; cid: string };

/** 按分类插入请求：item 必须是普通对象，含非空 string `category` 并补齐元素结构全部 required 字段。 */
export interface InsertByCategorySpec {
  target: CategoryInsertTarget;
  /** 待插入元素（原始对象，必须含 string category 字段与全部 required 字段）。 */
  item: unknown;
  /** 写入通道，缺省 program。 */
  channel?: WriteChannel;
}

/** 按分类插入结果：落点定位信息与本次全部 VarChange（含写入后的从动级联）。 */
export interface InsertByCategoryResult {
  category: string;
  /** 绝对真值路径，如 characters.C0.equipments.head / world.slots.head。 */
  arrayPath: string;
  /** 新元素在数组中的下标。 */
  index: number;
  /** 被淘汰的旧元素（仅 evict-oldest 且确实溢出时存在）；不做深拷贝。 */
  evicted?: unknown;
  changes: VarChange[];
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
 * 按分类插入：所有校验在落账前完成（未知分类/形状/容量/required 违反 = 抛错、数组不变）；
 * 写后从动级联失败由调用方丢弃 draft（写入口落账非事务）。
 */
export function insertByCategory(
  stores: VarWriteStores,
  spec: InsertByCategorySpec,
  deps: VarWriteDeps,
): InsertByCategoryResult {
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
  let evicted: unknown;
  let evictedAny = false;
  let next: unknown[];
  if (maxItems === undefined || list.length < maxItems) {
    next = [...list, item];
  } else if (entry.decl.overflow === "evict-oldest") {
    // evict-oldest：淘汰下标 0（数组顺序即时间序）
    evicted = list[0];
    evictedAny = true;
    next = [...list.slice(list.length - (maxItems - 1)), item];
  } else if (entry.decl.overflow === "reject") {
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
    index: next.length - 1,
    changes,
  };
  if (evictedAny) result.evicted = evicted;
  return result;
}
