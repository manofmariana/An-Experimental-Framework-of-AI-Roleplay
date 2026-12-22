/**
 * web/views/stage-enrich-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 stage-enrich-model.js）。
 */

export type EntityKind = "character" | "status" | "skill" | "item" | "world";

export interface EntityField {
  key: string;
  value: string;
}

export interface VisibleEntityEntry {
  kind: EntityKind;
  name: string;
  subtitle: string;
  summary: string;
  fields: EntityField[];
  avatarUrl: string | null;
  iconUrl: string | null;
  path: string;
}

export interface VisibleEntityIndex {
  entries: VisibleEntityEntry[];
  byKey: Map<string, VisibleEntityEntry>;
  sortedNames: string[];
}

export interface BuildVisibleEntityIndexOptions {
  state?: any;
  mode?: "realistic" | "omniscient" | string;
  runId?: string | number | null;
}

export interface EnrichedTextToken {
  type: "text" | "code" | "entity";
  text: string;
  entity?: VisibleEntityEntry;
}

export interface RollRecordInput {
  source?: "action" | "initiative" | "incident" | "status_save" | "status_periodic" | "upgrade" | "other" | string;
  label?: string;
  formula?: string;
  face?: number;
  dice?: number;
  times?: number;
  keep?: "high" | "low" | string;
  rolls?: number[][];
  kept?: number;
  total?: number;
  gate?: { passed: boolean; expr?: string; dc?: number };
  actorCid?: string;
  targetCid?: string;
}

export interface FormattedRollDetail {
  sourceLabel: string;
  label: string;
  formulaText: string;
  diceGroupsText: string;
  keptText: string;
  totalText: string;
  gateBadge: { text: string; tone: "success" | "danger" } | null;
}

export interface RollBadgeSummary {
  count: number;
  badgeText: string;
  tone: "neutral" | "success" | "danger";
}

export function sessionIconUrl(
  filename: string | null | undefined,
  runId?: string | number | null,
): string | null;

export function buildVisibleEntityIndex(options?: BuildVisibleEntityIndexOptions): VisibleEntityIndex;

export function tokenizeEnrichedText(
  text: string,
  entityIndex: VisibleEntityIndex | null | undefined,
): EnrichedTextToken[];

export function formatRollDetail(record: RollRecordInput): FormattedRollDetail;

export function summarizeRollBadge(rolls: RollRecordInput[] | null | undefined): RollBadgeSummary;
