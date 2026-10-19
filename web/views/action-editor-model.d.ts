/**
 * web/views/action-editor-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 action-editor-model.js）。
 */

export const ACTION_TARGET_OPTIONS: readonly { value: "none" | "character" | "characters"; label: string }[];
export const ACTION_EFFECT_OPS: readonly string[];

export interface ActionInputRow {
  name: string;
  path: string;
}
export interface ActionEffectRow {
  path: string;
  op: string;
  expr: string;
}
export interface ActionFormFields {
  name: string;
  description: string;
  target: string;
  notice: string;
  formulasText: string;
  inputs: ActionInputRow[];
  effects: ActionEffectRow[];
}

export interface ActionDefinitionPayload {
  name: string;
  description: string;
  target: string;
  inputs: ActionInputRow[];
  formulas: string[];
  effects: { path: string; op: string; expr?: string }[];
  notice: string;
}

export function normalizeActionFields(definition: unknown): ActionFormFields;

export function buildActionDefinition(fields: unknown): ActionDefinitionPayload;

export function buildActionsPayload(
  entries: readonly ({ id: string } & Partial<ActionFormFields>)[],
): { actions: Record<string, ActionDefinitionPayload> };
