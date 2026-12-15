/**
 * web/views/var-canvas-editor.js 的类型声明（供 TS 测试 import；权威运行时行为见
 * var-canvas-editor.js）。
 *
 * 顶栏含撤销 / 重做按钮；画布可见且焦点不在文本输入时，Ctrl+Z / Ctrl+Y 快捷键同样驱动
 * 模型历史（编辑器对外接口不变，历史栈由 VarCanvasModel 承载）。
 */

import type { VarCanvasModel } from "./var-canvas-model.js";

export interface FeedbackSpec {
  tone?: "info" | "success" | "error";
  text?: string;
  actionLabel?: string;
  onAction?: () => void;
}

/** 保存入口可返回的结果对象（saveStructAll 形状）。 */
export interface SaveResult {
  ok?: boolean;
  note?: string;
  error?: string;
  conflict?: boolean;
  onReload?: () => void;
}

export interface VarCanvasEditorDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  model: VarCanvasModel;
  tagNames?: string[];
  modeHint?: string;
  onSave?: () => SaveResult | void | Promise<SaveResult | void>;
  onReload?: () => void;
  /** 变量卡片「+ Trigger」快捷入口：传入根名、完整变量路径与值类型。 */
  onAddTrigger?: (info: { root: string; path: string; type: string }) => void;
}

export interface VarCanvasEditor {
  root: any;
  /** 整屏重渲（图谱 + 工具栏状态 + 节点旁浮层结构指纹判定）。 */
  render(): void;
  /** 自适应：整棵可见树居中铺满舞台（隐藏期无尺寸时回落默认视口）。 */
  fitView(): void;
  /** 展开祖先、选中并居中指定节点（浮层展开时跟随该节点）。 */
  focusNode(nodeId: string): void;
  /** 原位反馈条：null 隐藏；冲突带「重新加载」动作钮。 */
  setFeedback(spec: FeedbackSpec | null): void;
  dispose(): void;
}

export function createVarCanvasEditor(deps: VarCanvasEditorDeps): VarCanvasEditor;
