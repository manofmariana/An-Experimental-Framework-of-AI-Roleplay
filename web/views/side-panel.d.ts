/**
 * web/views/side-panel.js 的类型声明（供 TS 测试 import；权威运行时行为见 side-panel.js）。
 */

import type { StatusModeController } from "./status-panel.js";
import type { StatusTemplate } from "./status-model.js";

export const SIDE_VIEWS: ReadonlyArray<{ id: string; label: string }>;

export function createSidePanel(deps: {
  el: (tag: string, className?: string | null, text?: string) => any;
  getState: () => any;
  /** 状态栏视角偏好（缺省新建 localStorage 持久化实例；测试可注入 fake） */
  statusMode?: StatusModeController;
  /** 状态栏模板（透传给状态面板；缺省无模板） */
  getTemplate?: () => StatusTemplate | null | undefined;
  /** 变量模板（透传给状态面板，驱动属性/装备/技能结构） */
  getVarsTemplate?: () => unknown;
  /** 详情弹窗挂载入口（透传给状态面板；缺省 document.body） */
  mountModal?: (overlay: any) => void;
  /** 侧栏「模板」按钮入口（透传给状态面板） */
  onEditTemplate?: () => void;
  /** 初始页签（"state" | "events"；缺省事件页） */
  initialView?: string;
  /** 窄屏抽屉关闭回调（提供时 head 尾端渲染 .side-close-btn 关闭钮） */
  onClose?: () => void;
}): {
  root: any;
  head: any;
  render: () => void;
  setView: (view: string) => void;
  view: () => string;
};
