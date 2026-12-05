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
  /** "side"（侧栏，底部渲染迷你视角滑块）| "bottom"（底部区，无滑块） */
  zone?: string;
  /** 当前 statusbar.json 模板（statusbar 域 GET data）；缺省 = 无模板，走基线状态栏 */
  getTemplate?: () => StatusTemplate | null | undefined;
  /** 当前变量模板（GET /api/session/state/sys 的 varsTemplate）；驱动属性/装备/技能结构 */
  getVarsTemplate?: () => unknown;
  /** 详情弹窗挂载入口（缺省 document.body；unit 测试注入收集器） */
  mountModal?: (overlay: any) => void;
  /**
   * 兼容保留：游玩页状态栏不再渲染模板入口，该回调被忽略。
   * 模板编辑在作者页独立承接。
   */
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
