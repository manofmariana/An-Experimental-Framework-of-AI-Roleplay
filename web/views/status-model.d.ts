/**
 * web/views/status-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 status-model.js）。
 */

export type StatusModeId = "realistic" | "omniscient";

export const STATUS_MODE: { readonly REALISTIC: "realistic"; readonly OMNISCIENT: "omniscient" };

/** 状态投影（服务端下行 status 字段）。 */
export interface StatusProjectionView {
  playerCid: string | null;
  denied: string[];
}

export interface StatusNodeBase {
  key: string;
  /** 绝对路径（`键[下标]`；与 denied 路径同语法） */
  path: string;
  label: string;
}

/** 末端节点（外壳解包后的值）；denied = 拟真模式下不可见。 */
export interface StatusTerminalNode extends StatusNodeBase {
  kind: "terminal";
  value: unknown;
  display: string;
  denied: boolean;
}

/** 对象容器节点。 */
export interface StatusContainerNode extends StatusNodeBase {
  kind: "container";
  children: StatusNode[];
}

/** 数组节点：children = 逐下标元素。 */
export interface StatusArrayNode extends StatusNodeBase {
  kind: "array";
  children: StatusNode[];
}

/** 数组元素（元素本身是对象/嵌套数组时的包装层）。 */
export interface StatusArrayElementNode extends StatusNodeBase {
  kind: "arrayElement";
  children: StatusNode[];
}

export type StatusNode =
  | StatusTerminalNode
  | StatusContainerNode
  | StatusArrayNode
  | StatusArrayElementNode;

export interface StatusView {
  playerCid: string | null;
  realisticAvailable: boolean;
  effectiveMode: StatusModeId;
  roots: StatusNode[];
}

export interface StatusViewInput {
  world?: unknown;
  characters?: Record<string, unknown>;
  status?: StatusProjectionView | null;
  mode?: string;
}

export function isTerminalShell(value: unknown): boolean;

export function formatWorldTime(totalMinutes: number): { y: number; m: number; d: number; h: number; min: number };

export function formatTimer(timer: unknown, group: unknown): string;

export function formatStatusValue(value: unknown): string;

export function buildStatusView(input: StatusViewInput): StatusView;

/** statusbar.json 的单个部件（服务端已严格校验；前端只做防御性读取）。 */
export interface StatusPartTemplate {
  part: "menu" | "card" | "progress" | "text";
  bind?: string;
  label?: string;
  condition?: string;
  repeat?: string;
  text?: string;
  min?: number;
  max?: number;
}

/** GET /api/statusbar 的 data 形状（mode 不参与渲染）。 */
export interface StatusTemplate {
  zones?: {
    side?: StatusPartTemplate[];
    bottom?: StatusPartTemplate[];
  } | null;
}

export type StatusTemplateZone = "side" | "bottom";

/** 单个部件的渲染视图（前端内部约定；status-parts 消费）。 */
export interface StatusPartView {
  kind: "part";
  part: StatusPartTemplate["part"];
  label: string;
  /** 绝对路径；text 字面量 = null */
  path: string | null;
  denied: boolean;
  missing?: boolean;
  /** menu：以 bind 为根的子树节点 */
  node?: StatusNode;
  /** card / text：显示文本 */
  display?: string;
  /** text 部件文本 */
  text?: string;
  /** progress：数值与范围（缺省 0/100） */
  value?: number;
  min?: number;
  max?: number;
}

export interface StatusTemplateZones {
  side: StatusPartView[];
  bottom: StatusPartView[];
}

/**
 * 绝对/相对路径 → 原始节点（含 `{value, tags}` 外壳）；路径不存在返回 undefined。
 * 数组段支持点号数字与 `[下标]` 两种写法。
 */
export function resolveStatusNode(
  state: { world?: unknown; characters?: Record<string, unknown> },
  path: string,
): unknown;

/** statusbar.json 模板 → 两个 zone 的部件视图（空/异常形状回退空数组）。 */
export function buildTemplateZones(input: {
  template?: StatusTemplate | null;
  world?: unknown;
  characters?: Record<string, unknown>;
  status?: StatusProjectionView | null;
  mode?: string;
}): StatusTemplateZones;
