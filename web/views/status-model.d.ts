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
