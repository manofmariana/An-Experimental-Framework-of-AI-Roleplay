/**
 * web/views/play-ui-events.js 的类型声明（供 TS 测试 import；权威运行时行为见 play-ui-events.js）。
 */

export interface UiEventItemLike {
  event: string;
  payload?: Record<string, unknown>;
  triggerId?: string;
  bindingKey?: string;
}

export interface UiEventText {
  title: string;
  body: string;
  event: string;
}

export interface DispatchUiEventsOptions {
  target?: any;
  CustomEventImpl?: any;
  onToast?: (item: UiEventItemLike) => void;
}

export interface DispatchUiEventsResult {
  item: UiEventItemLike;
  cancelled: boolean;
}

export interface UiToastTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

export interface UiToastStackDeps {
  el?: (tag: string, className?: string | null, text?: string) => any;
  document?: any;
  timers?: UiToastTimers;
  max?: number;
  durationMs?: number;
}

export interface UiToastEntry {
  node: any;
  title: string;
  body: string;
  event: string;
  timer: unknown;
  removed: boolean;
  remove: () => void;
}

export interface UiToastStack {
  root: any;
  push: (content: string | Record<string, unknown>, options?: { event?: string }) => UiToastEntry | null;
  pushUiEvent: (item: UiEventItemLike, options?: { event?: string }) => UiToastEntry | null;
  clear: () => void;
  dispose: () => void;
  count: () => number;
}

export const UI_EVENT_NAME: string;
export const UI_TOAST_MAX: number;
export const UI_TOAST_DURATION_MS: number;

export function uiEventText(item: UiEventItemLike | null | undefined): UiEventText;

export function dispatchUiEvents(
  items: readonly UiEventItemLike[] | null | undefined,
  options?: DispatchUiEventsOptions,
): DispatchUiEventsResult[];

export function createUiToastStack(deps?: UiToastStackDeps): UiToastStack;
