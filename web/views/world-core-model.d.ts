/**
 * web/views/world-core-model.js 的类型声明（供 TS 测试 import；运行时行为以 world-core-model.js 为准）。
 */
import type { ActionDraft } from "./char-author-model.js";

export interface IncidentFormulaSpecMeta {
  key: string;
  label: string;
  varsHint: string;
}

export const INCIDENT_FORMULA_SPECS: readonly IncidentFormulaSpecMeta[];
export const DEFAULT_PROGRESSION_CONFIG: Record<string, unknown>;
export const DEFAULT_INCIDENT_CONFIG: Record<string, unknown>;

export interface WorldActionDraft extends ActionDraft {
  rawMeta?: {
    ref?: unknown;
    refElement?: Record<string, unknown>;
    active_when?: unknown;
    shells?: Record<string, Record<string, unknown>>;
  };
}

export interface WorldInstanceDraft {
  clockText: string;
  timeClockShell: Record<string, unknown> | null;
  timeExtras: Record<string, unknown>;
  hasTimeKey: boolean;
  hasRoutesKey: boolean;
  routes: unknown;
  hasActionsKey: boolean;
  actions: WorldActionDraft[];
  extrasText: string;
}

export interface EffectPatternDraft {
  key: string;
  regex: string;
  flags: "" | "i";
}

export interface EffectsDraft {
  patterns: EffectPatternDraft[];
  groups: Record<string, unknown>;
}

export interface ProgressionCurveSegmentDraft {
  untilLevelText: string;
  perLevelText: string;
}

export interface ProgressionTargetDraft {
  id: string;
  label: string;
  path: string;
  modeKind: "fixed" | "dice";
  modeValueText: string;
  gate?: Record<string, unknown>;
}

export interface ProgressionDraft {
  enabled: boolean;
  expPath: string;
  pointsPerLevelText: string;
  downgrade: "keep" | "regrant";
  skillOptionsText: string;
  skillChoicesText: string;
  curve: ProgressionCurveSegmentDraft[];
  targets: ProgressionTargetDraft[];
}

export interface IncidentSectionDraft {
  expr: string;
  constsText: string;
  note?: string;
  extras?: Record<string, unknown>;
}

export interface IncidentDraft {
  rootNote?: string;
  rootExtras: Record<string, unknown>;
  dExtras: Record<string, unknown>;
  method: "log_ratio" | "absolute_diff";
  formulas: Record<string, IncidentSectionDraft>;
}

export function createWorldInstanceDraft(rawWorld: unknown): WorldInstanceDraft;
export function createEmptyWorldActionDraft(existingActions?: readonly Partial<ActionDraft>[]): WorldActionDraft;
export function syncWorldDraftRoutes(draft: WorldInstanceDraft, nextRoutes: unknown): WorldInstanceDraft;
export function serializeWorldInstanceDraft(
  draft: WorldInstanceDraft,
): { ok: true; world: Record<string, unknown> } | { ok: false; error: string };
export function snapshotWorldInstanceDraft(draft: WorldInstanceDraft): string;

export function createEffectsDraft(rawEffects: unknown): EffectsDraft;
export function createEmptyEffectPatternDraft(
  existingPatterns?: readonly Partial<EffectPatternDraft>[],
): EffectPatternDraft;
export function serializeEffectsDraft(
  draft: EffectsDraft,
): { ok: true; effects: Record<string, unknown> } | { ok: false; error: string };
export function snapshotEffectsDraft(draft: EffectsDraft): string;

export function createProgressionDraft(rawProgression: unknown): ProgressionDraft;
export function createDefaultProgressionDraft(): ProgressionDraft;
export function serializeProgressionDraft(
  draft: ProgressionDraft,
): { ok: true; progression: Record<string, unknown> | null } | { ok: false; error: string };
export function snapshotProgressionDraft(draft: ProgressionDraft): string;

export function createIncidentDraft(rawIncident: unknown): IncidentDraft;
export function createDefaultIncidentDraft(existingDraft?: IncidentDraft): IncidentDraft;
export function serializeIncidentDraft(
  draft: IncidentDraft,
): { ok: true; incident: Record<string, unknown> } | { ok: false; error: string };
export function snapshotIncidentDraft(draft: IncidentDraft): string;
