/**
 * web/views/status-panel.js 的类型声明（供 TS 测试 import；权威运行时行为见 status-panel.js）。
 */

import type { StatusTemplate } from "./status-model.js";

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
  /** "side"（侧栏，渲染视角工具条）| "bottom"（底部区，无工具条） */
  zone?: string;
  /** 当前 statusbar.json 模板（statusbar 域 GET data）；缺省 = 无模板，走兜底树 */
  getTemplate?: () => StatusTemplate | null | undefined;
  /** 侧栏「模板」按钮入口；缺省不渲染按钮 */
  onEditTemplate?: () => void;
}

export function createStatusPanel(deps: StatusPanelDeps): {
  root: any;
  render: () => void;
};

export interface StatusTemplateEditorDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  getTemplate?: () => StatusTemplate | null | undefined;
  mountModal?: (overlay: any) => void;
  trackModal?: (overlay: any) => (() => void) | void;
  onSaved?: (zones: unknown) => void;
}

/** 极简模板编辑器：raw JSON → PUT /api/statusbar；返回 overlay。 */
export function openStatusTemplateEditor(deps: StatusTemplateEditorDeps): any;
