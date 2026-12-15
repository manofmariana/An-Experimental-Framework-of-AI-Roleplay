/**
 * web/views/triggers-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 triggers-model.js）。
 */

export interface TriggerBindingLike {
  var: string;
  source: string;
}

export interface TriggerBranchLike {
  id?: string;
  readonly?: boolean;
  conditions: string[];
}

export interface TriggerEffectLike {
  type: string;
  lifecycle?: "permanent" | "while_true";
  [key: string]: unknown;
}

export interface TriggerDefinitionLike {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
  bindings?: TriggerBindingLike[];
  branches: TriggerBranchLike[];
  effects?: TriggerEffectLike[];
}

export interface TriggersPayload {
  triggers?: TriggerDefinitionLike[];
  raw?: unknown[];
}

export interface VariableTriggerInfo {
  root?: string;
  path?: string;
  type?: string;
}

export const TRIGGER_LIFECYCLES: readonly string[];
export const TRIGGER_LIFECYCLE_LABELS: Record<string, string>;
export const TRIGGER_EFFECT_TYPES: readonly string[];
export const TRIGGER_EFFECT_LABELS: Record<string, string>;
export const BUILTIN_TRIGGER_IDS: readonly string[];
export const BUILTIN_EFFECT_PREFIX_COUNTS: Record<string, number>;

export function isBuiltinTrigger(trigger: unknown): boolean;
export function isReadonlyBranch(branch: unknown): boolean;
export function builtinEffectPrefixCount(trigger: unknown): number;
export function isBuiltinEffect(trigger: unknown, effectIndex: number): boolean;
export function effectDefaults(type: string): TriggerEffectLike;
export function createDraftForVariable(info: VariableTriggerInfo | null | undefined): TriggerDefinitionLike;

export interface TriggersModel {
  load(payload: TriggersPayload | TriggerDefinitionLike[] | null | undefined): TriggerDefinitionLike[];
  getTriggers(): TriggerDefinitionLike[];
  getTrigger(id: string): TriggerDefinitionLike | null;
  getSelectedId(): string | null;
  getSelected(): TriggerDefinitionLike | null;
  select(id: string): TriggerDefinitionLike | null;
  isDirty(): boolean;
  markSaved(): void;
  resetToSaved(): TriggerDefinitionLike[];
  addCustomTrigger(overrides?: Partial<TriggerDefinitionLike>): TriggerDefinitionLike;
  prefillForVariable(info: VariableTriggerInfo | null | undefined): TriggerDefinitionLike;
  removeTrigger(id: string): TriggerDefinitionLike;
  setTriggerField(id: string, patch: Record<string, unknown>): TriggerDefinitionLike;
  setTriggerEnabled(id: string, enabled: boolean): TriggerDefinitionLike;
  addBinding(id: string, binding?: Partial<TriggerBindingLike>): TriggerBindingLike;
  updateBinding(id: string, index: number, patch?: Partial<TriggerBindingLike>): TriggerBindingLike;
  removeBinding(id: string, index: number): TriggerBindingLike;
  addBranch(id: string, branch?: Partial<TriggerBranchLike>): TriggerBranchLike;
  removeBranch(id: string, branchIndex: number): TriggerBranchLike;
  updateCondition(id: string, branchIndex: number, conditionIndex: number, text: string): TriggerBranchLike;
  addCondition(id: string, branchIndex: number): TriggerBranchLike;
  removeCondition(id: string, branchIndex: number, conditionIndex: number): string;
  addEffect(id: string, type: string): TriggerEffectLike;
  updateEffect(id: string, effectIndex: number, patch?: Record<string, unknown>): TriggerEffectLike;
  removeEffect(id: string, effectIndex: number): TriggerEffectLike;
  buildSavePayload(): TriggerDefinitionLike[];
}

export function createTriggersModel(
  initialPayload?: TriggersPayload | TriggerDefinitionLike[] | null,
): TriggersModel;
