/**
 * web/views/placeholder-path-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 placeholder-path-model.js）。
 */

/** 落盘四根（路径首段即根）。 */
export const DISK_ROOTS: readonly ["events", "lores", "characters", "world"];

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
}

/** 映射层项：keys = 封闭键表（声明序，null = 开放动态键）；children = 预设键分支 + [*] 遍历分支（元素无 `key` 字段时含 `.key` 键名末端）；手输动态键走 expandMap。 */
export interface RefMenuMap {
  kind: "map";
  label: string;
  prefix: string;
  keys: string[] | null;
  elementChildren: Record<string, unknown>;
  types: Record<string, unknown>;
  typeStack: string[];
  children: RefMenuNode[];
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
