/**
 * web/views/var-decl-editor.js 的类型声明（供 TS 测试 import；权威运行时行为见 .js）。
 */
export function createVarDeclEditor(deps: {
  el: (tag: string, className?: string | null, text?: string) => any;
  model: any;
}): { root: any };

export function createVarsTagsEditor(deps: {
  el: (tag: string, className?: string | null, text?: string) => any;
  model: any;
  tagNames: string[];
}): { root: any };
