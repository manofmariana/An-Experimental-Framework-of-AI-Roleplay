/**
 * web/views/placeholder-editor.js 的类型声明（供 TS 测试 import；权威运行时行为见 .js）。
 */
export function createPlaceholderEditor(deps: {
  el: (tag: string, className?: string | null, text?: string) => any;
  entries: any[];
  sources: readonly string[];
  tagNames: readonly string[];
  varsTemplate: unknown;
  framework?: unknown;
  save: (catalog: Record<string, any>) => Promise<{ entries?: any[]; note?: string } | void>;
}): {
  mount(parent: any): void;
  saveNow(): Promise<void>;
};
