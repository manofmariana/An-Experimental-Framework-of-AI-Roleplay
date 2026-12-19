/**
 * web/views/var-canvas-model.js 的类型声明（供 TS 测试 import；权威运行时行为见
 * var-canvas-model.js）。
 */

import type { FormulaSpec, FormulaView, ValueRouteRule } from "./var-decl-model.js";
import type { AttachEntry } from "./vars-tags-model.js";

export type { AttachEntry, FormulaSpec, FormulaView, ValueRouteRule };

export const CANVAS_VIEWS: readonly { id: string; label: string }[];

export type CanvasLayoutMode = "grid" | "tree";

export const CANVAS_LAYOUTS: readonly { id: CanvasLayoutMode; label: string }[];

export const NODE_TONES: readonly ["root", "container", "array", "map", "number", "string", "boolean"];

/** 节点边框色分类（七类封闭集：数组一律归 array、键值字典归 map）。 */
export type NodeTone = "root" | "container" | "array" | "map" | "number" | "string" | "boolean";

export const NODE_TONE_LABELS: Record<NodeTone, string>;

/** 数组元素类别：扁平列表 number / string / tag / tag_content / tag_object / ability，结构化数组 type（引用类型）或 inline（内联结构）。 */
export type ArrayElementKind =
  | "number"
  | "string"
  | "tag"
  | "tag_content"
  | "tag_object"
  | "ability"
  | "type"
  | "inline";

/** 字典元素类别：type（引用类型）或 inline（内联结构）。 */
export type MapElementKind = "type" | "inline";

/** 画布视图节点（图谱投影结果；坐标 = 排版基准 + 自由拖动偏移）。 */
export interface CanvasNode {
  id: string;
  view: string;
  key: string;
  label: string;
  path: string;
  depth: number;
  parentId: string | null;
  /** root | declTerminal | declContainer | declArray | declMap | typeRoot | typeDeclTerminal | typeDeclContainer | typeDeclArray | typeDeclMap | unknown */
  kind: string;
  nodeTone: NodeTone;
  /** 直观可读类型标签（根 / 结构体 / 类型 / 数组<数值> / 数组<TAG> / 数组<item> / 数组<内联> / 字典<resources> / 字典<内联> / 数值 / 字符串 / 布尔）。 */
  typeLabel: string;
  /** = systemTerminal（兼容既有消费者：系统核心末端才带只读徽记与系统连线样式）。 */
  system: boolean;
  /** 系统核心末端（框架树上的末端；只读锁，不可删/改名/改型/新增子节点）。 */
  systemTerminal: boolean;
  /** 系统沿途容器/数组（自身不可删/改名/改型，开放新增作者子节点）。 */
  systemPath: boolean;
  /** world / character 根名；类型视图节点为 null。 */
  root: string | null;
  typeName: string | null;
  valueType: string | null;
  elementType: string | null;
  /** 数组元素类别（非数组 = null）。 */
  arrayElementKind: ArrayElementKind | null;
  /** 字典元素类别（非字典 = null）。 */
  mapElementKind: MapElementKind | null;
  /** 字典封闭键表（声明序；开放动态任意键 = null）。 */
  mapKeys: string[] | null;
  /** 必须有（required 声明；仅底层声明信息，画布不提供切换入口）。 */
  required: boolean;
  secondary: boolean;
  canToggleSecondary: boolean;
  /** 结构化数组注册为分类（category）。 */
  arrayCategory: boolean;
  /** 结构化数组容量上限（null = 不限）。 */
  arrayMaxItems: number | null;
  /** 结构化数组容量溢出策略（null = 未声明容量）。 */
  arrayOverflow: string | null;
  /** 可编辑数组分类与容量（结构化数组节点且非系统）。 */
  canEditArrayOptions: boolean;
  /** 可切换分类（世界 / 角色根内非嵌套结构化数组）。 */
  canToggleArrayCategory: boolean;
  /** 引用类型数组 / 字典 → 可跳转的类型名；其余为 null。 */
  jumpType: string | null;
  derived: boolean;
  formula: FormulaView | null;
  formulaText: string;
  /** 可写 number 末端的数值路由规则（无则 []）。 */
  routing: ValueRouteRule[];
  /** 卡片数值路由简览文本（无则 ""）。 */
  routingText: string;
  /** 本节点正向 TAG 附加（模板 tags）。 */
  tags: AttachEntry[];
  /** 本节点负向 TAG 移除（模板 detags）。 */
  detags: AttachEntry[];
  hasLegacyChildren: boolean;
  canDelete: boolean;
  canAddChild: boolean;
  canAddType: boolean;
  canAttachTags: boolean;
  /** 可重命名（根 / 系统核心末端 / 系统沿途节点 / character 根保留声明为 false）。 */
  canRename: boolean;
  /** 可改类型（根 / 系统核心末端 / 系统沿途节点 / character 根保留声明 / 类型根为 false）。 */
  canChangeType: boolean;
  /** 结构新增的容器路径（内联数组 / 内联字典元素结构以 `[*]` 结尾）；不可新增为 null。 */
  addPath: string | null;
  /** 全部子节点（含折叠隐藏的）。 */
  children: CanvasNode[];
  /** 当前可见子节点（折叠隐藏后；系统节点不会被隐藏）。 */
  visibleChildren: CanvasNode[];
  totalChildrenCount: number;
  descendantCount: number;
  hiddenDescendantCount: number;
  collapsed: boolean;
  visible: boolean;
  width: number;
  height: number;
  baseX: number;
  baseY: number;
  dx: number;
  dy: number;
  x: number;
  y: number;
  subtreeHeight: number;
}

/** SVG 连线（父节点右中点 → 子节点左中点）。 */
export interface CanvasEdge {
  id: string;
  fromId: string;
  toId: string;
  kind?: "group" | "node";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  active: boolean;
  system: boolean;
  tone: NodeTone;
}

/** 分区矩阵布局的一级分组容器。 */
export interface CanvasGroup {
  id: string;
  kind: "author" | "system";
  label: string;
  count: number;
  collapsed: boolean;
  itemIds: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface CanvasViewport {
  panX: number;
  panY: number;
  zoom: number;
}

/** 当前视图完整图谱（showSystem 恒为 true：系统节点始终完整显示，不提供隐藏开关）。 */
export interface CanvasGraph {
  view: string;
  layoutMode: CanvasLayoutMode;
  showSystem: boolean;
  nodes: CanvasNode[];
  nodeMap: Map<string, CanvasNode>;
  edges: CanvasEdge[];
  groups: CanvasGroup[];
  bounds: CanvasBounds;
  viewport: CanvasViewport;
  matchIds: string[];
  selectedId: string | null;
  dirty: boolean;
  /** 当前历史位置之前还有可撤销的步。 */
  canUndo: boolean;
  /** 当前历史位置之后还有可重做的步。 */
  canRedo: boolean;
  /** 历史修订号：撤销 / 重做与每次数据变更都会递增（浮层刷新指纹用）。 */
  historyRev: number;
}

/**
 * 统一结构规格：`{kind:"terminal", valueType}` / `{kind:"struct"}` /
 * `{kind:"array", elementKind, typeName?}` / `{kind:"map", elementKind, typeName?, keys?}`；
 * 同时直接兼容底层 AddSpec（number_list / string_list / tag_list / array / arrayInline /
 * map / mapInline）。
 */
export interface NodeSpec {
  name?: string;
  kind?: string;
  valueType?: string;
  elementKind?: string;
  typeName?: string;
  keys?: string[] | null;
}

/** 新增子节点规格（name 必填）。 */
export type AddChildSpec = NodeSpec & { name: string };

/** 改型前破坏性预检结果。 */
export interface TypeChangeReport {
  destructive: boolean;
  hasChildren: boolean;
  hasFormula: boolean;
  hasRouting: boolean;
  hasSubtreeTags: boolean;
  childCount: number;
  /** 中文提示（destructive 时列出将清空的内容）。 */
  summary: string;
}

export interface MoveOptions {
  includeSubtree?: boolean;
}

/** 结构化数组分类与容量选项（maxItems / overflow 必须成对给出或同时清空）。 */
export interface CanvasArrayOptions {
  category?: boolean;
  maxItems?: number | null;
  overflow?: string | null;
}

export interface VarCanvasModel {
  listViews(): { id: string; label: string }[];
  getView(): string;
  setView(viewId: string): string;
  getSelection(): string | null;
  setSelection(nodeId: string | null): void;
  getNode(nodeId: string): CanvasNode | null;
  getGraph(): CanvasGraph;
  buildGraph(): CanvasGraph;
  listTypeNames(): string[];
  isDirty(): boolean;
  /** 保存成功点：不清历史栈，仅把当前历史位置记为干净点。 */
  markClean(): void;
  /** 撤销一步；无可撤销步返回 false 且不触发重绘。 */
  undo(): boolean;
  /** 重做一步；无可重做步返回 false 且不触发重绘。 */
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  getTemplate(): any;
  getVarsTagsPayload(): any;
  subscribe(listener: () => void): () => void;

  addChild(parentNodeId: string, spec: AddChildSpec): string;
  deleteNode(nodeId: string): void;
  renameNode(nodeId: string, newKey: string): string;
  inspectTypeChange(nodeId: string): TypeChangeReport;
  changeNodeType(nodeId: string, spec: NodeSpec): void;
  updateMapKeys(nodeId: string, keys: string[] | null): void;
  /** 结构化数组的分类与容量编辑（类型内只开放容量）。 */
  setArrayOptions(nodeId: string, opts: CanvasArrayOptions): void;  addType(name: string): void;
  deleteType(typeName: string): void;
  setFormula(nodeId: string, formula: FormulaSpec | null): void;
  /** 可写 number 末端数值路由编辑/清空（rules = [] 清空）。 */
  setRouting(nodeId: string, rules: ValueRouteRule[]): void;
  setNodeSecondary(nodeId: string, secondary: boolean): void;
  getSwarmScale(): { kind: "table"; values: number[]; overflow?: "clamp" | "linear" } | { kind: "formula"; expr: string } | null;
  setSwarmScale(
    scale:
      | { kind: "table"; values: number[]; overflow?: "clamp" | "linear" }
      | { kind: "formula"; expr: string }
      | null
      | undefined,
  ): void;
  setNodeTags(nodeId: string, entries: AttachEntry[]): void;
  /** TAG 负向移除条目整条目表替换（与 setNodeTags 同构）。 */
  setNodeDetags(nodeId: string, entries: AttachEntry[]): void;

  toggleCollapse(nodeId: string): void;
  toggleGroupCollapse(groupId: string): void;
  getLayoutMode(): CanvasLayoutMode;
  setLayoutMode(next: CanvasLayoutMode): CanvasLayoutMode;
  expandAll(): void;
  collapseSecondLevel(): void;
  expandTo(nodeId: string): void;
  /** 已废弃的显隐开关：保留 API，恒不改动可见性（系统节点始终显示）。 */
  setShowSystem(next: boolean): void;
  isShowSystem(): boolean;
  setSearch(query: string): string[];
  getSearch(): string;
  matchIds(): string[];

  moveNode(nodeId: string, dx: number, dy: number, options?: MoveOptions): void;
  resetLayout(): void;

  getViewport(): CanvasViewport;
  setViewport(next: Partial<CanvasViewport>): CanvasViewport;
  zoomBy(factor: number, anchorX?: number, anchorY?: number): CanvasViewport;
  fitToView(stageW?: number, stageH?: number): CanvasViewport;
  centerNode(nodeId: string, stageW?: number, stageH?: number): CanvasViewport;
}

export interface CanvasNodeKeyPath {
  key: string;
  path: string;
}

export interface CanvasCopyablePaths {
  path: string;
  isTypeRelative: boolean;
  keyPaths: CanvasNodeKeyPath[];
}

export type CanvasPathNodeInput = Partial<CanvasNode> & { keys?: string[] | null };

export function fullPathOfCanvasNode(view: string, node: CanvasPathNodeInput | null | undefined): string;

export function copyablePathsOfCanvasNode(
  view: string,
  node: CanvasPathNodeInput | null | undefined,
): CanvasCopyablePaths;

export function createVarCanvasModel(deps: {
  template: any;
  varsTags?: any;
  framework?: any;
  storage?: any;
  storageKey?: string;
  layoutMode?: CanvasLayoutMode;
  /** 打开时是否默认将三视图初始化为二级折叠状态（只展示根与一级节点）。 */
  defaultCollapseSecondLevel?: boolean;
}): VarCanvasModel;
