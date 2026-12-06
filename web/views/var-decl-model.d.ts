/**
 * web/views/var-decl-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 var-decl-model.js）。
 */

export const VALUE_TYPES: readonly string[];

/** 结构化数组容量溢出策略封闭集（与服务端模板契约一致）。 */
export type ArrayOverflowPolicy =
  | "evict-oldest"
  | "reject"
  | "confirm-evict-oldest"
  | "choose-victim"
  | "choose-replace";

export const ARRAY_OVERFLOW_POLICIES: readonly ArrayOverflowPolicy[];

/** 结构化数组的分类与容量编辑选项：maxItems / overflow 必须成对给出或同时清空。 */
export interface ArrayOptions {
  category?: boolean;
  maxItems?: number | null;
  overflow?: string | null;
}

export type ValueType = "number" | "string" | "boolean" | "number_list" | "string_list" | "tag_list";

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

/** formula 结构化视图（expr 公式 / get_buffs buff 汇总 / union 内置算子：attach 项路径序接 + sys 项勾选态）。 */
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
  | { kind: "union"; paths: string[]; sys: UnionSysFlags; hasAttach: boolean };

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
  | { op: "union"; terms: ({ attach: string[] } | { sys: "cid" | "location" | "channel" })[] };

interface NodeBase {
  key: string;
  path: string;
}

/** 声明末端节点（valueType + 结构化 formula 视图；required = 必须存在；canDelete 含 character 根必需声明保护；system = 框架声明节点，全部操作禁用）。 */
export interface DeclTerminalNode extends NodeBase {
  kind: "declTerminal";
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
  required: boolean;
  canDelete: boolean;
  system: boolean;
}

/** 声明容器节点（可递归新增子声明；required = 必须存在；system = 系统分支容器，新增/删除全禁，子节点同禁）。 */
export interface DeclContainerNode extends NodeBase {
  kind: "declContainer";
  children: VarDeclNode[];
  required: boolean;
  canDelete: boolean;
  system: boolean;
}

/** 声明结构化数组节点（elementType = 引用类型名，元素字段到类型区编辑；null = 内联元素结构，children 经 `[*]` 路径可编辑；category/maxItems/overflow = 分类与容量声明；system = 系统分支节点）。 */
export interface DeclArrayNode extends NodeBase {
  kind: "declArray";
  elementType: string | null;
  children?: VarDeclNode[];
  required: boolean;
  /** 数组名注册为分类（元素结构根直接声明 string 末端 category）。 */
  category: boolean;
  /** 容量上限（null = 无上限）；与 overflow 成对声明。 */
  maxItems: number | null;
  /** 容量溢出策略（null = 未声明容量）。 */
  overflow: string | null;
  canDelete: boolean;
  system: boolean;
}

/** 声明键值映射节点（elementType = 元素类型引用名；null = 内联元素结构，children 经 `[*]` 路径可编辑；keys = 封闭键表，null = 开放动态键；required = 必须存在；system = 系统分支节点）。 */
export interface DeclMapNode extends NodeBase {
  kind: "declMap";
  elementType: string | null;
  keys: string[] | null;
  children?: VarDeclNode[];
  required: boolean;
  canDelete: boolean;
  system: boolean;
}

/** 不可判别声明节点（只读呈现）。 */
export interface DeclUnknownNode extends NodeBase {
  kind: "unknown";
  display: string;
}

/** 类型区类型根节点：children = 声明字段。 */
export interface TypeRootNode extends NodeBase {
  kind: "typeRoot";
  children: VarDeclNode[];
}

/** 类型声明末端字段（derived/formula = 结构化 formula 视图；binds/paths 以类型根为基准；required = 必须存在）。 */
export interface TypeDeclTerminalNode extends NodeBase {
  kind: "typeDeclTerminal";
  typeName: string;
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
  required: boolean;
}

/** 类型声明容器字段（可递归加子字段；required = 必须存在）。 */
export interface TypeDeclContainerNode extends NodeBase {
  kind: "typeDeclContainer";
  typeName: string;
  children: VarDeclNode[];
  required: boolean;
}

/** 类型声明结构化数组字段（elementType = 引用类型名；null = 内联元素结构，children 可编辑；category/maxItems/overflow = 分类与容量声明，类型内只开放容量）。 */
export interface TypeDeclArrayNode extends NodeBase {
  kind: "typeDeclArray";
  typeName: string;
  elementType: string | null;
  children?: VarDeclNode[];
  required: boolean;
  category: boolean;
  maxItems: number | null;
  overflow: string | null;
}

/** 类型声明键值映射字段（elementType = 元素类型引用名；null = 内联元素结构；keys = 封闭键表，null = 开放动态键；required = 必须存在）。 */
export interface TypeDeclMapNode extends NodeBase {
  kind: "typeDeclMap";
  typeName: string;
  elementType: string | null;
  keys: string[] | null;
  children?: VarDeclNode[];
  required: boolean;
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

/** 改型前破坏性预检：直接子节点数 / 是否含将从动公式（内联元素字段计入；引用类型字段不计）。 */
export interface DestructiveChangeReport {
  hasChildren: boolean;
  hasFormula: boolean;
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
  setDeclFormula(root: string, path: string, formula: FormulaSpec | null): void;
  setTypeDeclFormula(typeName: string, path: string, formula: FormulaSpec | null): void;
  /** 存在性（required）开关：系统节点 / 根节点 / 引用类型元素内拒写；字符串简写自动升完整形。 */
  setDeclRequired(root: string, path: string, required: boolean): void;
  setTypeFieldRequired(typeName: string, path: string, required: boolean): void;
  /** 结构化数组分类与容量（分类仅限根内非嵌套数组；maxItems 与 overflow 成对）。 */
  setArrayOptions(root: string, path: string, opts: ArrayOptions): void;
  /** 类型声明内数组容量（types 只开放 maxItems / overflow）。 */
  setTypeFieldArrayOptions(typeName: string, path: string, opts: ArrayOptions): void;
  getTemplate(): any;
}

export function isPlainObject(v: unknown): boolean;
export function classifyRawDecl(raw: unknown): any;
/** 映射动态键名合法性（非空、非 value/tags/formula、不含 . [ ]、非纯数字、非 "*"）。 */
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
