/**
 * web/views/var-tree-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 var-tree-model.js）。
 */

export const WORLD_SCOPE: "world";
export const VALUE_TYPES: readonly string[];
export type ValueType =
  | "number"
  | "string"
  | "boolean"
  | "number_list"
  | "string_list"
  | "tag_list"
  | "tag_content_list"
  | "tag_object_list"
  | "ability_list";

/** 单条 DNF 渠道链（链内 TAG 之间取 ∧）。 */
export type TagChain = string[];

/** DNF 渠道链集合（外层链之间取 ∨）。 */
export type TagChains = TagChain[];

/** scan 绑定的原始声明形状（视图只读标注用；内部各字段由服务端模板解析校验）。 */
export interface ScanBindDecl {
  scan: { source: string[]; pattern: string; target: string; base: string; op?: "sum" | "count" };
}

/** formula bind 值：同根 number 末端路径，或 scan 绑定（只读展示，不在此编辑器编辑）。 */
export type BindValue = string | ScanBindDecl;

/** formula 结构化只读标注（expr 公式 / get_buffs buff 汇总 / dice_sum 骰子汇总 / union 内置算子：attach 项路径序接 + sys 项勾选态）。 */
export type FormulaView =
  | { kind: "expr"; expr: string; binds: Record<string, BindValue>; hasScan: boolean }
  | {
      kind: "get_buffs";
      base: string;
      sources: Array<
        string | { path: string; group?: string; groupBy?: string; groupPrefix?: string }
      >;
      pattern: string;
      target: string | null;
      hasStructuredSources: boolean;
    }
  | {
      kind: "dice_sum";
      paths: string[];
      diceField: string | null;
      abilityField: string | null;
      abilities: string[];
      filterField: string | null;
      filterValue: string | number | boolean | null;
      includeUnscoped: boolean;
    }
  | { kind: "union"; paths: string[]; sys: { cid: boolean; location: boolean; channel: boolean }; hasAttach: boolean };

interface NodeBase {
  /** 显示名（容器/末端子键、数组元素下标）。 */
  key: string;
  /** 根内路径（数组层用 `键[下标]` 语法；框架字段与作者变量同一命名空间）。 */
  path: string;
}

/** 末端节点：按 valueType 分派控件；derived = 从动只读；system = 仅程序字段徽记（值只读，tags 仍可编）。 */
export interface TerminalNode extends NodeBase {
  kind: "terminal";
  valueType: ValueType;
  /** 声明带 nullable（值可为 null）。 */
  nullable: boolean;
  hasInstance: boolean;
  value: unknown;
  tags: TagChains;
  /** 本节点负向移除 TAG 名列表（隐藏槽 detags，链内摘除门槛）。 */
  detags: string[];
  /** 本节点可编辑 tags / detags（数组本体不可挂载）。 */
  tagsMountable: boolean;
  /** 附加来源 tags（vars-tags 读取期合并的只读展示，按链签名去重；绝不写回工作副本/保存载荷）。 */
  attachTags: TagChains;
  derived: boolean;
  /** 仅程序字段（服务端策略 write=program）：值恒只读，编辑器显示「仅程序」徽记。 */
  system: boolean;
  /** 仅程序字段的只读提示（自由字段为 null；编辑器落 title）。 */
  systemHint: string | null;
  formula: FormulaView | null;
  formulaText: string | null;
}

/** 普通容器节点（框架容器 location/level/initiative 同型；子末端缺失 = hasInstance false）。 */
export interface ContainerNode extends NodeBase {
  kind: "container";
  children: VarTreeNode[];
  /** 本节点隐藏槽正向 tags（普通容器 / 字典条目）。 */
  tags: TagChains;
  /** 本节点隐藏槽负向 detags。 */
  detags: string[];
  tagsMountable: boolean;
  /** 是否为键值映射容器节点。 */
  isMap?: boolean;
  /** 开放式映射（无封闭 keys 且非程序只读）可新增动态键条目。 */
  canAddMapEntry?: boolean;
  /** 开放式映射条目节点可从父字典删除。 */
  canRemoveMapEntry?: boolean;
}

/** 结构化数组节点：children = 各元素（elementType = 引用类型名；null = 内联元素结构；框架数组 relations 同为数组）。 */
/** 结构化数组节点：canAddElement = 可新增元素（程序维护的数组为 false）。 */
export interface ArrayNode extends NodeBase {
  kind: "array";
  elementType: string | null;
  children: VarTreeNode[];
  canAddElement: boolean;
  tags: TagChains;
  detags: string[];
  /** 数组本体不挂载（JSON 数组无法持久化隐藏键）。 */
  tagsMountable: boolean;
}

/** 数组元素节点：canRemoveElement = 可删元素（只动实例不动模板；元素自身无 tags 挂载位；程序维护的数组为 false）。 */
export interface ArrayElementNode extends NodeBase {
  kind: "arrayElement";
  children: VarTreeNode[];
  canRemoveElement: boolean;
  tags: TagChains;
  detags: string[];
  tagsMountable: boolean;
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
  /** 根级隐藏槽正向 tags。 */
  tags: TagChains;
  /** 根级隐藏槽负向 detags。 */
  detags: string[];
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
  writeTerminalValue(scope: string, path: string, value: unknown): void;
  writeTerminalTags(scope: string, path: string, tagList: TagChains): void;
  /** 全类型实例节点正向 tags 编辑（path = "" 写根级隐藏槽；空表删除该键保持稀疏）。 */
  setNodeTags(scope: string, path: string, tags: TagChains): void;
  /** 全类型实例节点负向 detags 编辑（与 setNodeTags 对称；空表删除该键保持稀疏）。 */
  setNodeDetags(scope: string, path: string, detags: string[]): void;
  addRelationEntry(scope: string, cid: string): void;
  addArrayElement(scope: string, arrayPath: string): void;
  removeArrayElement(scope: string, arrayPath: string, index: number): void;
  addMapEntry(scope: string, mapPath: string, key: string): void;
  removeMapEntry(scope: string, mapPath: string, key: string): void;
  getPayload(): { world: any; characters: any };
}

export function defaultValueFor(valueType: ValueType): unknown;

export function createVarTreeModel(working: {
  world: any;
  characters: any;
  sys: any;
  /** GET /api/framework 载荷（{character, world, policies, systemTags?, tagCategories?}：框架字段声明与写权策略；缺省 = 只按作者模板）。 */
  framework?: any;
}): VarTreeModel;
