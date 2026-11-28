/**
 * web/views/var-decl-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 var-decl-model.js）。
 */

export const VALUE_TYPES: readonly string[];

export type ValueType = "number" | "string" | "boolean" | "string_list" | "tag_list";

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

/** formula 结构化视图（expr 公式 / union 内置算子：attach 项路径序接 + sys 项勾选态）。 */
export type FormulaView =
  | { kind: "expr"; expr: string; binds: Record<string, BindValue>; hasScan: boolean }
  | { kind: "union"; paths: string[]; sys: UnionSysFlags; hasAttach: boolean };

/** formula 写入形状（null = 清空）。 */
export type FormulaSpec =
  | { expr: string; binds?: Record<string, string> }
  | { op: "union"; terms: ({ attach: string[] } | { sys: "cid" | "location" | "channel" })[] };

interface NodeBase {
  key: string;
  path: string;
}

/** 声明末端节点（valueType + 结构化 formula 视图；canDelete 含 character 根必需声明保护；system = 框架声明节点，全部操作禁用）。 */
export interface DeclTerminalNode extends NodeBase {
  kind: "declTerminal";
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
  canDelete: boolean;
  system: boolean;
}

/** 声明容器节点（可递归新增子声明；system = 系统分支容器，新增/删除全禁，子节点同禁）。 */
export interface DeclContainerNode extends NodeBase {
  kind: "declContainer";
  children: VarDeclNode[];
  canDelete: boolean;
  system: boolean;
}

/** 声明结构化数组节点（elementType = 引用类型名，元素字段到类型区编辑；null = 内联元素结构，children 经 `[*]` 路径可编辑；system = 系统分支节点）。 */
export interface DeclArrayNode extends NodeBase {
  kind: "declArray";
  elementType: string | null;
  children?: VarDeclNode[];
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

/** 类型声明末端字段（derived/formula = 结构化 formula 视图；binds/paths 以类型根为基准）。 */
export interface TypeDeclTerminalNode extends NodeBase {
  kind: "typeDeclTerminal";
  typeName: string;
  valueType: ValueType;
  derived: boolean;
  formula: FormulaView | null;
}

/** 类型声明容器字段（可递归加子字段）。 */
export interface TypeDeclContainerNode extends NodeBase {
  kind: "typeDeclContainer";
  typeName: string;
  children: VarDeclNode[];
}

/** 类型声明结构化数组字段（elementType = 引用类型名；null = 内联元素结构，children 可编辑）。 */
export interface TypeDeclArrayNode extends NodeBase {
  kind: "typeDeclArray";
  typeName: string;
  elementType: string | null;
  children?: VarDeclNode[];
}

export type VarDeclNode =
  | DeclTerminalNode
  | DeclContainerNode
  | DeclArrayNode
  | DeclUnknownNode
  | TypeRootNode
  | TypeDeclTerminalNode
  | TypeDeclContainerNode
  | TypeDeclArrayNode;

export interface VarDeclView {
  root?: string;
  children: VarDeclNode[];
}

export interface VarDeclRoot {
  id: string;
  label: string;
}

/** 结构新增规格（kind 缺省 = terminal；array = 引用类型数组，arrayInline = 内联元素结构数组；只动声明，无实例联动）。 */
export interface AddSpec {
  name: string;
  kind?: "terminal" | "struct" | "array" | "arrayInline";
  valueType?: ValueType;
  typeName?: string;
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
  setDeclFormula(root: string, path: string, formula: FormulaSpec | null): void;
  setTypeDeclFormula(typeName: string, path: string, formula: FormulaSpec | null): void;
  getTemplate(): any;
}

export function isPlainObject(v: unknown): boolean;
export function classifyRawDecl(raw: unknown): any;
export function defaultValueFor(valueType: ValueType): unknown;
export function validateBaseName(name: string): void;
export function formulaViewOf(raw: unknown): FormulaView | null;
/** 原始 formula 是否含 scan 绑定（binds 任一值为 {scan:{...}} 对象）。 */
export function formulaHasScan(raw: unknown): boolean;
export function collectTypeRefs(raw: unknown, out: string[]): void;
export function splitVarPath(path: string): string[];
export function isIndexSegment(seg: string): boolean;

export function createVarDeclModel(deps: { template: any; framework?: any }): VarDeclModel;
