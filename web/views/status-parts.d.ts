/**
 * web/views/status-parts.js 的类型声明（供 TS 测试 import；权威运行时行为见 status-parts.js）。
 */

import type { StatusNode, StatusPartView } from "./status-model.js";

/** 部件渲染上下文由宿主 view 注入（el 构造器、树节点渲染器、共享揭示状态）。 */
export interface StatusPartRenderContext {
  el: (tag: string, className?: string | null, text?: string) => any;
  renderNode: (node: StatusNode, depth: number) => any;
  revealed: Set<string>;
  onToggleReveal: (path: string) => boolean;
}

export function renderPart(part: StatusPartView, ctx: StatusPartRenderContext): any;
