/**
 * web/views/action-path-menu.js 的类型声明（供 TS 测试 import；权威运行时行为见 action-path-menu.js）。
 */

/** 角色路径的两个占位根。 */
export const ACTION_ROLE_ROOTS: readonly { role: "{actor}" | "{target}"; label: string }[];

/** 末端项：选定即写入完整路径。 */
export interface ActionPathEndpoint {
  kind: "endpoint";
  label: string;
  path: string;
}
/** 容器项：逐级展开（角色根可带 role 标记）。 */
export interface ActionPathBranch {
  kind: "branch";
  label: string;
  role?: "{actor}" | "{target}";
  children: ActionPathNode[];
}
/** 数组层项：声明层不展开下标，expandActionArray 按数字下标展开元素结构。 */
export interface ActionPathArrayNode {
  kind: "array";
  label: string;
  prefix: string;
  elementChildren: Record<string, unknown>;
  types: Record<string, unknown>;
  typeStack: string[];
}
export type ActionPathNode = ActionPathEndpoint | ActionPathBranch | ActionPathArrayNode;

/** 构建动作路径选择树（顶层「世界」「角色」两个分支）。 */
export function buildActionPathMenu(template?: {
  world?: unknown;
  character?: unknown;
  types?: unknown;
}): ActionPathNode[];

/** 数组层节点按数字下标展开；通配/非法下标抛错。 */
export function expandActionArray(node: ActionPathArrayNode, segment: string): ActionPathNode[];

/** 末端节点 → 完整路径；容器/数组节点 = null。 */
export function actionPathOf(node: ActionPathNode | null | undefined): string | null;

/** 路径文本 → 段序列（非法路径抛错）。 */
export function actionPathSegments(path: string): string[];
