/**
 * web/views/side-panel.js 的类型声明（供 TS 测试 import；权威运行时行为见 side-panel.js）。
 */
export const SIDE_VIEWS: ReadonlyArray<{ id: string; label: string }>;

export function createSidePanel(deps: {
  el: (tag: string, className?: string | null, text?: string) => any;
  getState: () => any;
}): {
  root: any;
  head: any;
  render: () => void;
  setView: (view: string) => void;
  view: () => string;
};
