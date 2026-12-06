/**
 * web/views/overflow-panel.js 的类型声明（供 TS 测试 import；权威运行时行为见 .js）。
 *
 * 面板是注入式纯工厂：el / sendCommand / appendLine 由游玩页注入，import 期零副作用。
 * DOM 节点统一以 any 表述（与 web/ui/*.d.ts 的注入式约定一致）。
 */
export type OverflowPolicy = "confirm-evict-oldest" | "choose-victim" | "choose-replace";

export type OverflowResolution =
  | { kind: "confirm" }
  | { kind: "evict"; index: number }
  | { kind: "replace"; index: number }
  | { kind: "skip" };

export interface OverflowPanelDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  sendCommand: (type: string, fields?: Record<string, unknown>) => Promise<unknown>;
  appendLine?: (className: string, text: string) => void;
}

export interface OverflowPanel {
  root: any;
  handleEvent(msg: Record<string, unknown>): void;
  reset(): void;
  isOpen(): boolean;
}

export const OVERFLOW_POLICIES: ReadonlyArray<OverflowPolicy>;

/** 候选名称摘要（优先 name.value / name，否则 JSON 简览）。 */
export function overflowItemLabel(item: unknown): string;

/** 候选次要信息（id / type / describe 以 · 连接）。 */
export function overflowItemDetail(item: unknown): string;

/** 决策摘要文案。 */
export function describeOverflowResolution(resolution: unknown): string;

export function createOverflowPanel(deps: OverflowPanelDeps): OverflowPanel;
