/**
 * web/views/status-panel.js 的类型声明（供 TS 测试 import；权威运行时行为见 status-panel.js）。
 */

/** 视角偏好的最小存储接口（浏览器 localStorage 的子集；测试可注入内存桩）。 */
export interface StatusModeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StatusModeController {
  get(): string;
  set(mode: string): void;
  subscribe(fn: () => void): () => void;
}

export function createStatusMode(deps?: { storage?: StatusModeStorage | null }): StatusModeController;

export interface StatusPanelDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  getState: () => any;
  mode: StatusModeController;
  /** "side"（侧栏，渲染视角工具条）| "bottom"（预留底部区，无工具条） */
  zone?: string;
}

export function createStatusPanel(deps: StatusPanelDeps): {
  root: any;
  render: () => void;
};
