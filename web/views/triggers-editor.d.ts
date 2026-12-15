/**
 * web/views/triggers-editor.js 的类型声明（供 TS 测试 import；权威运行时行为见 triggers-editor.js）。
 */

import type { TriggerDefinitionLike, TriggersModel, TriggersPayload, VariableTriggerInfo } from "./triggers-model.js";

export interface TriggersSaveResult {
  ok?: boolean;
  note?: string;
  error?: string;
}

export interface TriggersEditorDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  onSave?: (
    payload: TriggerDefinitionLike[],
  ) => TriggersSaveResult | void | Promise<TriggersSaveResult | void>;
}

export interface TriggersEditor {
  root: any;
  load(payload: TriggersPayload | TriggerDefinitionLike[] | null | undefined): void;
  isDirty(): boolean;
  prefillForVariable(info: VariableTriggerInfo | null | undefined): TriggerDefinitionLike | null;
  dispose(): void;
  model: TriggersModel;
  render(): void;
  save(): Promise<void>;
}

export function createTriggersEditor(deps: TriggersEditorDeps): TriggersEditor;
