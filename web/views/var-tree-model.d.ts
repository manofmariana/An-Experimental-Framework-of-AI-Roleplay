/**
 * web/views/var-tree-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 var-tree-model.js）。
 */

export const WORLD_SCOPE: "world";
export const VALUE_TYPES: readonly string[];
/** 角色系统字段中任何模式都只读的身份字段（cid/isPlayer）。 */
export const CHAR_SYSTEM_READONLY_FIELDS: readonly string[];
/** 角色系统调度字段（默认只读，高级模式开启后值可编）。 */
export const CHAR_SYSTEM_ADVANCED_FIELDS: readonly string[];
export type ValueType = "number" | "string" | "boolean" | "string_list" | "tag_list";

/** 单条内容侧 TAG 挂载：{TAG 名, 等级 1-7}（末端外壳 tags；对象侧池为 string[] 纯名集合）。 */
export interface TagMount {
  name: string;
  level: number;
}

/** scan 绑定的原始声明形状（视图只读标注用；内部各字段由服务端模板解析校验）。 */
export interface ScanBindDecl {
  scan: { source: string[]; pattern: string; target: string; base: string; op?: "sum" | "count" };
}

/** formula bind 值：同根 number 末端路径，或 scan 绑定（只读展示，不在此编辑器编辑）。 */
export type BindValue = string | ScanBindDecl;

/** formula 结构化只读标注（expr 公式 / union 内置算子：attach 项路径序接 + sys 项勾选态）。 */
export type FormulaView =
  | { kind: "expr"; expr: string; binds: Record<string, BindValue>; hasScan: boolean }
  | { kind: "union"; paths: string[]; sys: { cid: boolean; location: boolean; channel: boolean }; hasAttach: boolean };

interface NodeBase {
  /** 显示名（容器/末端子键、数组元素下标）。 */
  key: string;
  /** 根内路径（数组层用 `键[下标]` 语法；框架字段与作者变量同一命名空间）。 */
  path: string;
}

/** 末端节点：按 valueType 分派控件；derived = 从动只读；system = 系统字段徽记（tags 仍可编）。 */
export interface TerminalNode extends NodeBase {
  kind: "terminal";
  valueType: ValueType;
  /** 声明带 nullable（值可为 null）。 */
  nullable: boolean;
  hasInstance: boolean;
  value: unknown;
  tags: TagMount[];
  /** 附加来源 tags（vars-tags 读取期合并的只读展示，与实例 tags 按名去重；绝不写回工作副本/保存载荷）。 */
  attachTags: TagMount[];
  derived: boolean;
  /** 仅程序字段（服务端策略 write=program，徽记「系统」）：身份字段恒只读；调度字段的值可写性见 systemWritable。 */
  system: boolean;
  /** 高级模式解锁的系统调度字段（timer/group/channel/acted/action_used/appearance）。 */
  advancedOnly: boolean;
  /** 当前模式下系统字段值是否可编（身份字段恒 false；调度字段 = 高级模式开启）。 */
  systemWritable: boolean;
  /** 系统字段只读/高级提示（可写字段为 null；编辑器落 title）。 */
  systemHint: string | null;
  formula: FormulaView | null;
  formulaText: string | null;
}

/** 普通容器节点（框架容器 location/level/initiative 同型；子末端缺失 = hasInstance false）。 */
export interface ContainerNode extends NodeBase {
  kind: "container";
  children: VarTreeNode[];
}

/** 结构化数组节点：children = 各元素（elementType = 引用类型名；null = 内联元素结构；框架数组 relations 同为数组）。 */
export interface ArrayNode extends NodeBase {
  kind: "array";
  elementType: string | null;
  children: VarTreeNode[];
}

/** 数组元素节点：canRemoveElement = 可删元素（只动实例不动模板；元素自身无 tags 挂载位）。 */
export interface ArrayElementNode extends NodeBase {
  kind: "arrayElement";
  children: VarTreeNode[];
  canRemoveElement: boolean;
}

/** 实例侧未声明键只读呈现（正常态不存在；不静默隐藏数据）。 */
export interface UnknownNode extends NodeBase {
  kind: "unknown";
  display: string;
}

export type VarTreeNode =
  | TerminalNode
  | ContainerNode
  | ArrayNode
  | ArrayElementNode
  | UnknownNode;

export interface VarTreeView {
  scope?: string;
  children: VarTreeNode[];
}

export interface VarTreeScope {
  id: string;
  label: string;
}

export interface VarTreeModel {
  listScopes(): VarTreeScope[];
  getTagNames(): string[];
  buildTree(scope: string): VarTreeView;
  /** 高级模式开关（仅当前 modal 有效，不持久化）；随后由调用方整树重渲。 */
  setAdvancedSystem(on: boolean): void;
  writeTerminalValue(scope: string, path: string, value: unknown): void;
  writeTerminalTags(scope: string, path: string, tagList: TagMount[]): void;
  addRelationEntry(scope: string, cid: string): void;
  addArrayElement(scope: string, arrayPath: string): void;
  removeArrayElement(scope: string, arrayPath: string, index: number): void;
  getPayload(): { world: any; characters: any };
}

export function defaultValueFor(valueType: ValueType): unknown;

export function createVarTreeModel(working: {
  world: any;
  characters: any;
  sys: any;
  /** GET /api/framework 载荷（{character, world, policies}：框架字段声明与写权策略；缺省 = 只按作者模板）。 */
  framework?: any;
  advancedSystem?: boolean;
}): VarTreeModel;
