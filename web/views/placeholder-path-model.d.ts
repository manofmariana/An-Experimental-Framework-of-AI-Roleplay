/**
 * web/views/placeholder-path-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 placeholder-path-model.js）。
 */

/** 落盘四根（路径首段即根）。 */
export const DISK_ROOTS: readonly ["events", "lores", "characters", "world"];

/** 占位符遍历模式枚举。 */
export const TRAVERSAL_MODES: readonly ["per-entry", "per-placeholder"];

/** 排序键显式比较类型枚举（缺省 = 自动推断）。 */
export const SORT_TYPES: readonly ["number", "string"];

/** 排序方向枚举（缺省 = asc 升序）。 */
export const SORT_DIRS: readonly ["asc", "desc"];

export type TraversalMode = (typeof TRAVERSAL_MODES)[number];
export type SortType = (typeof SORT_TYPES)[number];
export type SortDir = (typeof SORT_DIRS)[number];

/** 排序键（Wire 契约）。 */
export interface PlaceholderSortKey {
  path: string;
  type?: SortType;
  dir?: SortDir;
}

/** 编辑器规范化后的排序行。 */
export interface NormalizedSortRow {
  path: string;
  type: "" | SortType;
  dir: SortDir;
}

/** 序列化排序行输入形态。 */
export interface SortRowInput {
  path?: string | null;
  type?: string | null;
  dir?: string | null;
}

/** events 根数组元素结构镜像（原始声明形态）。 */
export const EVENTS_ELEMENT_RAW: Record<string, unknown>;
/** lores 根数组元素结构镜像（原始声明形态）。 */
export const LORES_ELEMENT_RAW: Record<string, unknown>;
/** 末端项：选定即插入 {path}。 */
export interface RefMenuEndpoint {
  kind: "endpoint";
  label: string;
  path: string;
}
/** 容器项：逐级展开。 */
export interface RefMenuBranch {
  kind: "branch";
  label: string;
  children: RefMenuNode[];
}
/** 数组层项：expandArray 按 [*]/下标/cid 段展开。 */
export interface RefMenuArray {
  kind: "array";
  label: string;
  /** bracket = `前缀[seg]`；dot = `前缀.seg`（characters 根 cid 轴）。 */
  join: "bracket" | "dot";
  /** index = 数字下标；cid = characters 根实例轴。 */
  axis: "index" | "cid";
  prefix: string;
  elementChildren: Record<string, unknown>;
  types: Record<string, unknown>;
  typeStack: string[];
  excludeTags?: boolean;
}

/** 映射层项：keys = 封闭键表（声明序，null = 开放动态键）；children = 预设键分支 + [*] 遍历分支（元素无 `key` 字段时含 `.key` 键名末端）；手输动态键走 expandMap。 */
export interface RefMenuMap {
  kind: "map";
  label: string;
  prefix: string;
  keys: string[] | null;
  elementKind?: "array";
  elementChildren: Record<string, unknown>;
  types: Record<string, unknown>;
  typeStack: string[];
  children: RefMenuNode[];
  excludeTags?: boolean;
}

export type RefMenuNode = RefMenuEndpoint | RefMenuBranch | RefMenuArray | RefMenuMap;

/**
 * 引用寻路菜单根级项：顶层两大类——「路径」（落盘四根逐级树；varsTemplate 为
 * characters/world 两根作者声明基准，framework 为服务端框架声明基准）与「程序」
 * （sources 枚举逐源展开 content/owner 两末端）。
 */
export function buildRefMenu(
  varsTemplate: unknown,
  sources: readonly string[],
  framework?: unknown,
  loreBooks?: readonly string[] | null,
): RefMenuNode[];

/**
 * 排序键选路菜单根级项：仅含落盘四根逐级树（不含「程序」分支），并过滤掉不可作排序键的
 * `.tags` 末端，保留 `.key` 与常规末端。
 */
export function buildSortPathMenu(
  varsTemplate: unknown,
  framework?: unknown,
  loreBooks?: readonly string[] | null,
): RefMenuNode[];

/** 展开数组层节点：seg = "*" / 数字下标 / cid 字面量。 */
export function expandArray(node: RefMenuArray, seg: string): RefMenuNode[];

/**
 * 展开映射层节点：seg = "*"（只读遍历，含元素无 `key` 字段时的 `.key` 键名末端）或
 * 动态键名（封闭 keys 预设键已直接列在 children 里）。
 */
export function expandMap(node: RefMenuMap, seg: string): RefMenuNode[];

/**
 * 占位符 source 推导（编辑器保存口径）：组装类路径全同一 source 且不混落盘根路径，
 * 否则抛错；纯落盘根路径/无路径 = undefined。
 */
export function deriveEntrySource(segments: readonly unknown[], sources: readonly string[]): string | undefined;

export interface PathToken {
  type: "text" | "path";
  value: string;
}

/** 模板文本 → token 序列（path 值不含花括号，按出现顺序）。 */
export function splitPathCalls(text: string): PathToken[];

/** token 序列 → 模板文本（splitPathCalls 的逆，往返恒等）。 */
export function joinPathTokens(tokens: readonly PathToken[]): string;

/**
 * 将 `undefined | PlaceholderSortKey | PlaceholderSortKey[]` 规范化为 `{ path, type, dir }[]`
 * （过滤无效项；`type` 规范为 `"" | "number" | "string"`，`dir` 规范为 `"asc" | "desc"`）。
 */
export function normalizeSortSpec(
  spec: PlaceholderSortKey | readonly PlaceholderSortKey[] | null | undefined,
): NormalizedSortRow[];

/**
 * 将编辑器读取的排序行列表序列化为 `undefined | PlaceholderSortKey | PlaceholderSortKey[]`
 * （跳过空行、剥除首尾 `{}`；单键出对象并省略默认 `type`/`dir`，多键出数组）。
 */
export function serializeSortSpec(
  rows: readonly SortRowInput[] | null | undefined,
): PlaceholderSortKey | PlaceholderSortKey[] | undefined;

/**
 * 工作副本条目列表 → placeholders.json 保存载荷（预检空名/重名/零段/source 推导；
 * 落盘条目段默认选项省略、非默认选项保留，组装类占位符剥离落盘专用选项）。
 */
export function buildPlaceholderCatalog(
  entries: readonly Record<string, any>[],
  sources: readonly string[],
): Record<string, any>;
