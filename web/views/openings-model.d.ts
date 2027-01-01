export type OpeningTagChain = string[];
export type OpeningTagChains = OpeningTagChain[];

export interface OpeningEventDraft {
  content: string;
  tags: OpeningTagChains;
}

export interface OpeningDraft {
  id: string;
  title: string;
  summary: string;
  prose: string;
  events: OpeningEventDraft[];
}

export interface SerializedOpeningEvent {
  content: string;
  tags?: OpeningTagChains;
}

export interface SerializedOpeningGreeting {
  id: string;
  title: string;
  summary?: string;
  prose: string;
  events?: SerializedOpeningEvent[];
}

export function normalizeOpeningTag(raw: unknown): OpeningTagChain;
export function normalizeOpeningEvent(raw: unknown): OpeningEventDraft;
export function normalizeOpeningDraft(raw: unknown, index?: number): OpeningDraft;
export function normalizeOpeningsList(raw: unknown): OpeningDraft[];
export function generateOpeningId(list: readonly { id: string }[]): string;
export function createEmptyOpeningDraft(existing?: readonly { id: string }[]): OpeningDraft;
export function addOpeningDraft(list: readonly OpeningDraft[]): {
  list: OpeningDraft[];
  index: number;
  added: OpeningDraft;
};
export function removeOpeningDraft(list: readonly OpeningDraft[], index: number): OpeningDraft[];
export function moveOpeningDraft(list: readonly OpeningDraft[], index: number, delta: number): OpeningDraft[];
export function updateOpeningDraft(
  list: readonly OpeningDraft[],
  index: number,
  patch: Partial<{ id: string; title: string; summary: string; prose: string }>,
): OpeningDraft[];
export function addOpeningEvent(list: readonly OpeningDraft[], openingIndex: number): OpeningDraft[];
export function removeOpeningEvent(
  list: readonly OpeningDraft[],
  openingIndex: number,
  eventIndex: number,
): OpeningDraft[];
export function updateOpeningEventContent(
  list: readonly OpeningDraft[],
  openingIndex: number,
  eventIndex: number,
  content: string,
): OpeningDraft[];
export function addOpeningEventTag(
  list: readonly OpeningDraft[],
  openingIndex: number,
  eventIndex: number,
  chain?: readonly string[],
): OpeningDraft[];
export function removeOpeningEventTag(
  list: readonly OpeningDraft[],
  openingIndex: number,
  eventIndex: number,
  tagIndex: number,
): OpeningDraft[];
export function updateOpeningEventTag(
  list: readonly OpeningDraft[],
  openingIndex: number,
  eventIndex: number,
  tagIndex: number,
  chain: readonly string[],
): OpeningDraft[];
export function validateOpeningsDraft(list: readonly unknown[]): { ok: boolean; errors: string[] };
export function serializeOpeningsDraft(list: readonly OpeningDraft[]): SerializedOpeningGreeting[];
export function snapshotOpeningsDraft(list: readonly OpeningDraft[]): string;
export function isOpeningsDirty(list: readonly OpeningDraft[], baselineSnapshot: string): boolean;
export function openingPreviewText(opening: unknown, limit?: number): string;
