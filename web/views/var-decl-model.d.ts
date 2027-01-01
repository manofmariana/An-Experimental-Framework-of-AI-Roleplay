/**
 * web/views/var-decl-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 var-decl-model.js）。
 */

export const VALUE_TYPES: readonly string[];

/** 实例节点隐藏元槽键（tags / detags / extend_tags / ref / active_when；不占业务键名）。 */
export const HIDDEN_META_KEYS: ReadonlySet<string>;

/** 结构化数组容量溢出策略封闭集（与服务端模板契约一致）。 */
export type ArrayOverflowPolicy =
  | "force-oldest"
  | "reject"
  | "ask-oldest"
  | "force-choose"
  | "ask-choose";

export const ARRAY_OVERFLOW_POLICIES: readonly ArrayOverflowPolicy[];

/** 数值末端路由模式封闭集。 */
export type ValueRouteMode = "intercept" | "overflow";

export const VALUE_ROUTE_MODES: readonly ValueRouteMode[];

/** 数值末端路由方向封闭集。 */
export type ValueRouteDirection = "increase" | "decrease" | "both";

export const VALUE_ROUTE_DIRECTIONS: readonly ValueRouteDirection[];

/** 群体衰减查表溢出策略封闭集。 */
export type SwarmOverflowPolicy = "clamp" | "linear";
export const SWARM_OVERFLOW_POLICIES: readonly SwarmOverflowPolicy[];

/** 顶层群体衰减配置。 */
export type SwarmScaleSpec =
  | { kind: "table"; values: number[]; overflow?: SwarmOverflowPolicy }
  | { kind: "formula"; expr: string };

/** 预览离散查表模式的群体倍率。 */
export function previewSwarmMultiplier(count: number, scale: SwarmScaleSpec | null | undefined): number;

/** 单条数值末端路由规则（与后端契约一致）。 */
export interface ValueRouteRule {
  mode: ValueRouteMode;
  direction: ValueRouteDirection;
  target: string;
  threshold: number | string;
  ratio?: number;
  priority?: number;
}

/** 结构化数组的分类与容量编辑选项：maxItems / overflow 必须成对给出或同时清空。 */
export interface ArrayOptions {
  category?: boolean;
  maxItems?: number | null;
  overflow?: string | null;
}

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

/** union sys 项勾选态（三系统字段项）。 */
export interface UnionSysFlags {
  cid: boolean;
  location: boolean;
  channel: boolean;
}

/** scan 绑定的原始声明形状（视图只读判别用；内部各字段由服务端模板解析校验）。 */
export interface ScanBindDecl {
  scan: { source: string[]; pattern: string; target: string; base: string; op?: "sum" | "count" };
}

/** formula bind 值：同根 number 末端路径，或 scan 绑定（只读，不在 WebUI 编辑）。 */
export type BindValue = string | ScanBindDecl;

/** get_buffs 结构化扫描来源（path 必填，分组字段原样保留）。 */
export interface BuffSource {
  path: string;
  group?: string;
  groupBy?: string;
  groupPrefix?: string;
}

/** formula 结构化视图（expr 公式 / get_buffs buff 汇总 / dice_sum 骰子汇总 / union 内置算子：attach 项路径序接 + ban 扣除项路径序接 + sys 项勾选态）。 */
export type FormulaView =
  | { kind: "expr"; expr: string; binds: Record<string, BindValue>; hasScan: boolean }
  | {
      kind: "get_buffs";
      base: string;
      sources: Array<string | BuffSource>;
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
  | { kind: "union"; paths: string[]; bans: string[]; sys: UnionSysFlags; hasAttach: boolean };

/** formula 写入形状（null = 清空）。 */
export type FormulaSpec =
  | { expr: string; binds?: Record<string, string> }
  | {
      op: "get_buffs";
      base: string;
      sources: Array<string | BuffSource>;
      pattern?: string;
      target?: string;
    }
  | {
      op: "dice_sum";
      paths: string[];
      dice_field?: string;
      ability_field?: string;
      abilities?: string[];
      filter_field?: string;
      filter_value?: string | number | boolean;
      include_unscoped?: boolean;
    }
  | {
      op: "union";
      terms: ({ attach: string[] } | { ban: string[] } | { sys: "cid" | "location" | "channel" })[];
    };

interface NodeBase {
  key: string;
  path: string;
  /** 系统核心末端（框架树上的末端；只读锁）。 */
  systemTerminal: boolean;
  /** 系统沿途容器/数组（框架树上的容器/数组；自身不可删/改名/改型，可新增子节点）。 */
  systemPath: boolean;
  /** = systemTerminal（兼容既有消费者）；细分权限看 can* 字段。 */
  system: boolean;
  /** 可删除（作者节点且非 character 根必需声明）。 */
  canDelete: boolean;
  /** 可改名（仅作者节点）。 */
  canRename: boolean;
  /** 可改型（仅作者节点）。 */
  canChangeType: boolean;
  /** 可新增子节点（容器 / 内联元素结构；系统沿途节点同样开放）。 */
  canAddChild: boolean;
}

/** 声明末端节点（valueType + 结构化 formula 视图 + routing；required = 必须存在）。 */
export interface DeclTerminalNode extends NodeBase {
  kind: "declTerminal";
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
  routing: ValueRouteRule[];
  required: boolean;
}

/** 声明容器节点（可递归新增子声明；required = 必须存在；activeWhen = 条件激活表达式）。 */
export interface DeclContainerNode extends NodeBase {
  kind: "declContainer";
  children: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
}

/** 声明结构化数组节点（elementType = 引用类型名，元素字段到类型区编辑；null = 内联元素结构，children 经 `[*]` 路径可编辑；category/maxItems/overflow = 分类与容量声明；activeWhen = 条件激活表达式）。 */
export interface DeclArrayNode extends NodeBase {
  kind: "declArray";
  elementType: string | null;
  children?: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
  /** 数组名注册为分类（元素结构根直接声明 string 末端 category）。 */
  category: boolean;
  /** 容量上限（null = 无上限）；与 overflow 成对声明。 */
  maxItems: number | null;
  /** 容量溢出策略（null = 未声明容量）。 */
  overflow: string | null;
}

/** 声明键值映射节点（elementType = 元素类型引用名；null = 内联元素结构，children 经 `[*]` 路径可编辑；keys = 封闭键表，null = 开放动态键；required = 必须存在；activeWhen = 条件激活表达式）。 */
export interface DeclMapNode extends NodeBase {
  kind: "declMap";
  elementType: string | null;
  keys: string[] | null;
  children?: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
}

/** 不可判别声明节点（只读呈现）。 */
export interface DeclUnknownNode extends NodeBase {
  kind: "unknown";
  display: string;
}/** 类型区类型根节点：children = 声明字段。 */
export interface TypeRootNode extends NodeBase {
  kind: "typeRoot";
  children: VarDeclNode[];
}

/** 类型声明末端字段（derived/formula = 结构化 formula 视图 + routing；binds/paths 以类型根为基准；required = 必须存在）。 */
export interface TypeDeclTerminalNode extends NodeBase {
  kind: "typeDeclTerminal";
  typeName: string;
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
  routing: ValueRouteRule[];
  required: boolean;
}

/** 类型声明容器字段（可递归加子字段；required = 必须存在；activeWhen = 条件激活表达式）。 */
export interface TypeDeclContainerNode extends NodeBase {
  kind: "typeDeclContainer";
  typeName: string;
  children: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
}

/** 类型声明结构化数组字段（elementType = 引用类型名；null = 内联元素结构，children 可编辑；category/maxItems/overflow = 分类与容量声明，类型内只开放容量；activeWhen = 条件激活表达式）。 */
export interface TypeDeclArrayNode extends NodeBase {
  kind: "typeDeclArray";
  typeName: string;
  elementType: string | null;
  children?: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
  category: boolean;
  maxItems: number | null;
  overflow: string | null;
}

/** 类型声明键值映射字段（elementType = 元素类型引用名；null = 内联元素结构；keys = 封闭键表，null = 开放动态键；required = 必须存在；activeWhen = 条件激活表达式）。 */
export interface TypeDeclMapNode extends NodeBase {
  kind: "typeDeclMap";
  typeName: string;
  elementType: string | null;
  keys: string[] | null;
  children?: VarDeclNode[];
  required: boolean;
  activeWhen: string | null;
}

export type VarDeclNode =
  | DeclTerminalNode
  | DeclContainerNode
  | DeclArrayNode
  | DeclMapNode
  | DeclUnknownNode
  | TypeRootNode
  | TypeDeclTerminalNode
  | TypeDeclContainerNode
  | TypeDeclArrayNode
  | TypeDeclMapNode;

export interface VarDeclView {
  root?: string;
  children: VarDeclNode[];
}

export interface VarDeclRoot {
  id: string;
  label: string;
}

/** 结构新增规格（kind 缺省 = terminal；array = 引用类型数组，arrayInline = 内联元素结构数组；map = 引用类型映射，mapInline = 内联元素结构映射；keys = 封闭键表，省略/空数组 = 开放动态键；只动声明，无实例联动）。 */
export interface AddSpec {
  name: string;
  kind?: "terminal" | "struct" | "array" | "arrayInline" | "map" | "mapInline";
  valueType?: ValueType;
  typeName?: string;
  keys?: string[] | null;
}

/** 声明改型规格（与 AddSpec 同形但不必带 name；keys 只对 map/mapInline 生效）。 */
export type ChangeSpec = Omit<AddSpec, "name">;

/** 改型前破坏性预检：直接子节点数 / 是否含将从动公式 / 是否含数值路由（内联元素字段计入；引用类型字段不计）。 */
export interface DestructiveChangeReport {
  hasChildren: boolean;
  hasFormula: boolean;
  hasRouting: boolean;
  childCount: number;
}

export interface VarDeclModel {
  listRoots(): VarDeclRoot[];
  listTypeNames(): string[];
  buildRootView(root: string): VarDeclView;
  buildTypesView(): VarDeclView;
  addDecl(root: string, containerPath: string, spec: AddSpec): void;
  deleteDecl(root: string, path: string): void;
  addType(name: string): void;
  deleteType(name: string): void;
  addTypeField(typeName: string, containerPath: string, spec: AddSpec): void;
  removeTypeField(typeName: string, path: string): void;
  /** 映射封闭键表编辑（null / 空数组 = 转开放动态键）。 */
  updateMapKeys(root: string, path: string, keys: readonly string[] | null): void;
  updateTypeMapKeys(typeName: string, path: string, keys: readonly string[] | null): void;
  /** 变量声明改名；返回改后的根内路径。 */
  renameDecl(root: string, path: string, newKey: string): string;
  /** 类型改名（同步改写 array/map 引用）；返回新类型名。 */
  renameType(oldName: string, newName: string): string;
  /** 类型字段改名；返回改后的类型内路径。 */
  renameTypeField(typeName: string, path: string, newKey: string): string;
  /** 声明改型/改值类型/改目标类型/改封闭键表（清理范围见 inspectDestructiveChange）。 */
  changeDeclType(root: string, path: string, spec: ChangeSpec): void;
  changeTypeFieldType(typeName: string, path: string, spec: ChangeSpec): void;
  /** 改型前破坏性预检（将清空的子节点数与从动公式）。 */
  inspectDestructiveChange(root: string, path: string): DestructiveChangeReport;
  inspectTypeFieldDestructiveChange(typeName: string, path: string): DestructiveChangeReport;
  /** 末端 formula 编辑/清空：expr 可挂 number/string/boolean，get_buffs 仅 number，dice_sum 仅 string，union 可挂 string_list / tag_object_list / ability_list。 */
  setDeclFormula(root: string, path: string, formula: FormulaSpec | null): void;
  /** 类型内末端 formula 编辑/清空（binds/base 以类型根为基准；类型同享同一套末端类型口径）。 */
  setTypeDeclFormula(typeName: string, path: string, formula: FormulaSpec | null): void;
  /** 可写 number 末端数值路由编辑/清空：非系统且无 formula 的 number 末端允许挂 routing，空数组清空并按需回简写。 */
  setDeclRouting(root: string, path: string, rules: ValueRouteRule[]): void;
  /** 类型声明内可写 number 末端数值路由编辑/清空（口径同 setDeclRouting）。 */
  setTypeFieldRouting(typeName: string, fieldPath: string, rules: ValueRouteRule[]): void;
  /** 存在性（required）开关：系统节点 / 根节点 / 引用类型元素内拒写；字符串简写自动升完整形。 */
  setDeclRequired(root: string, path: string, required: boolean): void;
  setTypeFieldRequired(typeName: string, path: string, required: boolean): void;
  /** 次级单位子集（secondary）开关：仅 character 根非系统节点开放。 */
  setDeclSecondary(root: string, path: string, secondary: boolean): void;
  /** 读取顶层群体衰减配置（缺省 null）。 */
  getSwarmScale(): SwarmScaleSpec | null;
  /** 设置或清除顶层群体衰减配置（null 删除 swarm_scale 键）。 */
  setSwarmScale(scale: SwarmScaleSpec | null | undefined): void;
  /** 条件激活表达式（active_when）编辑/清空：仅容器/数组/映射可设，空串/null 删除 active_when 键。 */
  setDeclActiveWhen(root: string, path: string, expr: string | null): void;
  setTypeFieldActiveWhen(typeName: string, path: string, expr: string | null): void;
  /** 结构化数组分类与容量（分类仅限根内非嵌套数组；maxItems 与 overflow 成对）。 */
  setArrayOptions(root: string, path: string, opts: ArrayOptions): void;
  /** 类型声明内数组容量（types 只开放 maxItems / overflow）。 */
  setTypeFieldArrayOptions(typeName: string, path: string, opts: ArrayOptions): void;
  getTemplate(): any;
}

export function isPlainObject(v: unknown): boolean;
export function classifyRawDecl(raw: unknown): any;
/**
 * 声明子键表深合并（显示层唯一口径）：系统键序在前、作者新增键原序随后；同名系统
 * 末端覆盖作者声明，两侧同为容器 / 内联数组 / 内联映射时递归合并子键。返回新对象。
 */
export function mergeRawDeclChildren(fwChildren: unknown, authorChildren: unknown): Record<string, unknown>;
/** 映射动态键名合法性（非空、非 value/tags/detags/extend_tags/formula/ref/active_when、不含 . [ ]、非纯数字、非 "*"）。 */
export function isDynamicKeyName(key: string): boolean;
export function defaultValueFor(valueType: ValueType): unknown;
export function validateBaseName(name: string): void;
export function formulaViewOf(raw: unknown): FormulaView | null;
/** 原始 formula 是否含 scan 绑定（binds 任一值为 {scan:{...}} 对象）。 */
export function formulaHasScan(raw: unknown): boolean;
export function collectTypeRefs(raw: unknown, out: string[]): void;
export function splitVarPath(path: string): string[];
export function isIndexSegment(seg: string): boolean;

export function createVarDeclModel(deps: { template: any; framework?: any }): VarDeclModel;
