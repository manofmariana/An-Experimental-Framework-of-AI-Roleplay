/**
 * web/views/vars-tags-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 vars-tags-model.js）。
 */

export type ValueType =
  | "number"
  | "string"
  | "boolean"
  | "number_list"
  | "string_list"
  | "tag_list"
  | "tag_content_list"
  | "tag_object_list";

/** 附加条目：{name, level} | {category, level}（恰居其一，level 1-19 整数）。 */
export type AttachEntry = { name: string; level: number } | { category: string; level: number };

interface NodeBase {
  key: string;
  path: string;
  /** 正向附加条目（模板 tags）。 */
  entries: AttachEntry[];
  /** 负向移除条目（模板 detags）。 */
  detags: AttachEntry[];
}

/** 附加编辑末端节点。 */
export interface TagsTerminalNode extends NodeBase {
  kind: "tagsTerminal";
  valueType: ValueType;
}

/** 附加编辑容器节点（节点级条目扇出到后代全部末端）。 */
export interface TagsContainerNode extends NodeBase {
  kind: "tagsContainer";
  children: VarsTagsNodeView[];
}

/** 附加编辑结构化数组节点（整型 {tags, array} 挂载扇出到元素结构全部末端；children = 内联元素子字段细粒度挂载视图，路径 `键[*].字段`；elementType = 元素类型名，null = 内联元素结构；hasLegacyChildren = 存在 children 旧形态，整型挂载被拒）。 */
export interface TagsArrayNode extends NodeBase {
  kind: "tagsArray";
  elementType: string | null;
  hasLegacyChildren: boolean;
  children: VarsTagsNodeView[];
}

/** 附加编辑键值映射节点（整型 {tags, map} 挂载扇出到元素结构全部末端；children = 内联元素子字段细粒度挂载视图；keys = 封闭键表，null = 开放动态键；hasLegacyChildren = 存在 children 旧形态，整型挂载被拒）。 */
export interface TagsMapNode extends NodeBase {
  kind: "tagsMap";
  elementType: string | null;
  keys: string[] | null;
  hasLegacyChildren: boolean;
  children: VarsTagsNodeView[];
}

/** 不可判别声明节点（只读呈现；不带条目表）。 */
export interface TagsUnknownNode {
  key: string;
  path: string;
  kind: "unknown";
  display: string;
}

export type VarsTagsNodeView = TagsTerminalNode | TagsContainerNode | TagsArrayNode | TagsMapNode | TagsUnknownNode;

export interface VarsTagsView {
  root?: string;
  /** 根节点自身正向条目（根挂 = 级联到该根全部末端）。 */
  rootEntries: AttachEntry[];
  /** 根节点自身负向条目。 */
  rootDetags: AttachEntry[];
  children: VarsTagsNodeView[];
}

export interface VarsTagsRoot {
  id: string;
  label: string;
}

export interface VarsTagsModel {
  listRoots(): VarsTagsRoot[];
  buildRootView(root: string): VarsTagsView;
  /** 节点已挂正向条目（副本；无 = 空表）。 */
  entriesAt(root: string, path: string): AttachEntry[];
  /** 节点已挂负向条目（副本；无 = 空表）。 */
  detagsAt(root: string, path: string): AttachEntry[];
  /** 节点正向条目整条目表替换（数组/映射节点 = 整型挂载；空表 = 摘条目并稀疏回剪）。 */
  setNodeTags(root: string, path: string, entries: AttachEntry[]): void;
  /** 节点负向条目整条目表替换（与 setNodeTags 对称；空表 = 摘条目并稀疏回剪）。 */
  setNodeDetags(root: string, path: string, entries: AttachEntry[]): void;
  removeSubtree(root: string, path: string): void;
  /** 变量节点改名时迁移同父下的附加子树（键序保留；路径不存在/目标键冲突 = 静默跳过）。 */
  renameSubtree(root: string, oldPath: string, newKey: string): void;
  getPayload(): any;
}

export function createVarsTagsModel(deps: { template: any; varsTags: any; framework?: any }): VarsTagsModel;

export function collectTagNameCandidates(framework: any, varsTags: any): string[];
