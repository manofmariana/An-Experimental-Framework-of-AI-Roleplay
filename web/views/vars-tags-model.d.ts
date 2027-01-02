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

/** 附加条目：非空自由 TAG 名字符串，或 `{ category }` 开放类别引用（无 level）。 */
export type AttachEntry = string | { category: "cid" | "channel" | "location" | string };

/** 单条 DNF 附加渠道链（链内 TAG 之间取 ∧）。 */
export type AttachChain = AttachEntry[];

/** DNF 附加渠道链集合（外层链之间取 ∨）。 */
export type AttachChains = AttachChain[];

/** 单条就地扩链规则：链同时包含 when 中全部 TAG 时（when 为空数组 = 全局锁定所有非系统全知渠道），将 add 并入该链。 */
export interface TagExtendRule {
  when: string[];
  add: string[];
}

/** 扩链规则输入格式：简写字典（单触发 TAG 或空键 "" 全局锁定 → 追加列表）或显式规则数组（when 可为 "" 或 []）。 */
export type TagExtendInput =
  | Record<string, string[]>
  | Array<{ when: string | string[]; add: string[] }>;

interface NodeBase {
  key: string;
  path: string;
  /** 正向附加渠道链集合（模板 tags，DNF 二维数组）。 */
  entries: AttachChains;
  /** 负向移除 TAG 名列表（模板 detags，链内摘除门槛）。 */
  detags: string[];
  /** 就地扩链规则（模板 extend_tags，归一化为规则数组）。 */
  extendTags: TagExtendRule[];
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
  /** 根节点自身正向渠道链（根挂 = 级联到该根全部末端）。 */
  rootEntries: AttachChains;
  /** 根节点自身负向移除名列表。 */
  rootDetags: string[];
  /** 根节点自身扩链规则。 */
  rootExtendTags: TagExtendRule[];
  children: VarsTagsNodeView[];
}

export interface VarsTagsRoot {
  id: string;
  label: string;
}

export interface VarsTagsModel {
  listRoots(): VarsTagsRoot[];
  buildRootView(root: string): VarsTagsView;
  /** 节点已挂正向渠道链（副本；无 = 空表）。 */
  entriesAt(root: string, path: string): AttachChains;
  /** 节点已挂负向移除名列表（副本；无 = 空表）。 */
  detagsAt(root: string, path: string): string[];
  /** 节点已挂扩链规则（归一化副本；无 = 空表）。 */
  extendTagsAt(root: string, path: string): TagExtendRule[];
  /** 节点正向渠道链整表替换（数组/映射节点 = 整型挂载；空表 = 摘条目并稀疏回剪）。 */
  setNodeTags(root: string, path: string, chains: AttachChains): void;
  /** 节点负向移除名列表整表替换（与 setNodeTags 对称；空表 = 摘 detags 并稀疏回剪）。 */
  setNodeDetags(root: string, path: string, names: string[]): void;
  /** 节点扩链规则整表替换（接受简写字典或规则数组，归一化为规则数组落盘；空 = 摘 extend_tags 并稀疏回剪）。 */
  setNodeExtendTags(root: string, path: string, rules: TagExtendInput): void;
  removeSubtree(root: string, path: string): void;
  /** 变量节点改名时迁移同父下的附加子树（键序保留；路径不存在/目标键冲突 = 静默跳过）。 */
  renameSubtree(root: string, oldPath: string, newKey: string): void;
  getPayload(): any;
}

export function createVarsTagsModel(deps: { template: any; varsTags: any; framework?: any }): VarsTagsModel;

export function collectTagNameCandidates(framework: any, varsTags: any): string[];
