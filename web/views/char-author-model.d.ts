/**
 * web/views/char-author-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 char-author-model.js）。
 */

export interface ToolDraft {
  name: string;
  methods: Array<"A" | "V">;
  list: string[];
  extras?: Record<string, unknown>;
}

export interface ActionDraft {
  id: string;
  name: string;
  description: string;
  group: boolean;
  requires_target: boolean;
  consumes_action_slot: boolean;
  notice: string;
  requiredAbilitiesText: string;
  targetAlive: string;
  inputsText: string;
  stagesText: string;
  selectorsText: string;
}

export interface SplitVarsResult {
  attachtags: string[];
  actions: unknown[] | undefined;
  hasActionsKey: boolean;
  custom: Record<string, unknown>;
}

export interface TemplateVarFieldRef {
  path: string;
  kind: string;
}

export function normalizeToolDraft(raw: unknown): ToolDraft;
export function normalizeToolsList(raw: unknown): ToolDraft[];
export function parseContactListText(text: string): string[];
export function formatContactListText(list: readonly string[]): string;
export function validateAndSerializeTools(
  drafts: readonly ToolDraft[],
): { ok: true; tools: Record<string, unknown>[] } | { ok: false; error: string };

export function splitCustomVars(rawVars: unknown): SplitVarsResult;
export function buildDefaultValueFromDecl(
  decl: unknown,
  typesMap?: Record<string, unknown>,
  visited?: Set<string>,
): unknown;
export function fillMissingVarsFromTemplate(
  existingCustom: unknown,
  varsTemplate: unknown,
): { next: Record<string, unknown>; addedPaths: string[] };
export function describeTemplateVarFields(varsTemplate: unknown): TemplateVarFieldRef[];
export function parseCustomVarsJson(
  text: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string };
export function mergeCharacterVars(options: {
  customVars: Record<string, unknown>;
  attachtags: readonly string[];
  actions?: readonly unknown[];
  hadActionsKey?: boolean;
}): Record<string, unknown>;

export function createEmptyActionDraft(existingDrafts?: readonly Partial<ActionDraft>[]): ActionDraft;
export function normalizeActionDraft(raw: unknown): ActionDraft;
export function normalizeActionsDraftList(rawActions: unknown): ActionDraft[];
export function validateAndSerializeActions(
  drafts: readonly Partial<ActionDraft>[],
): { ok: true; actions: Record<string, unknown>[] } | { ok: false; error: string; index?: number };

export function normalizeAvatarField(raw: unknown): string;
