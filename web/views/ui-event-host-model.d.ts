export const UI_PROTOCOL_VERSION: 1;

export const UI_MSG: Readonly<{
  READY: "ofair:ui:ready";
  INIT: "ofair:ui:init";
  STATE: "ofair:ui:state";
  SUBMIT: "ofair:ui:submit";
  RESULT: "ofair:ui:result";
  GENERATE: "ofair:ui:generate";
  GENERATE_RESULT: "ofair:ui:generate-result";
  CONTEXT: "ofair:ui:context";
  RESIZE: "ofair:ui:resize";
  CLOSE: "ofair:ui:close";
  PICK_AVATAR: "ofair:ui:pick-avatar";
  AVATAR_PICKED: "ofair:ui:avatar-picked";
}>;

export const DEFAULT_IFRAME_HEIGHT: number;
export const MIN_IFRAME_HEIGHT: number;
export const MAX_IFRAME_HEIGHT: number;

export type UiMessageKind =
  | "ready"
  | "state"
  | "submit"
  | "generate"
  | "resize"
  | "close"
  | "pick_avatar";

export interface UiAvatarEntry {
  filename: string;
  url: string;
}

export interface UiAvatarUpload {
  filename: string;
  dataBase64: string;
}

export interface NormalizedUiMessage {
  kind: UiMessageKind;
  raw: Record<string, unknown>;
}

export interface NormalizedUiSubmitMessage {
  requestId: string | null;
  vars: Record<string, unknown>;
  done: boolean;
  summary?: string;
  dismiss: boolean;
}

export interface NormalizedUiGenerateMessage {
  requestId: string | null;
  generator: string;
  spec?: unknown;
  count?: number;
  excludeNames?: string[];
  previewVars?: Record<string, unknown>;
}

export interface NormalizedCreationState {
  valid: boolean;
  error: string;
  vars: Record<string, unknown>;
  avatar: string | null | undefined;
  avatarUpload: UiAvatarUpload | undefined;
}

export interface PlayerOverridesPayload {
  vars?: Record<string, unknown>;
  avatar?: string | null;
  avatarUpload?: UiAvatarUpload;
}

export interface CreationInfoResponse {
  worldSetId?: string;
  hasCustomCreator?: boolean;
  entryUrl?: string | null;
  title?: string | null;
  playerDefaults?: Record<string, unknown> | null;
  characterTemplate?: Record<string, unknown> | null;
  avatars?: UiAvatarEntry[];
  maps?: Record<string, unknown> | null;
}

export interface UiCreationInitPayload {
  type: "ofair:ui:init";
  protocolVersion: 1;
  event: "creation";
  worldSetId: string;
  theme: "light" | "dark";
  apiBase: string;
  playerDefaults: Record<string, unknown> | null;
  characterTemplate: Record<string, unknown> | null;
  avatars: UiAvatarEntry[];
  maps: Record<string, unknown> | null;
}

export interface UiEventInitPayload {
  type: "ofair:ui:init";
  protocolVersion: 1;
  event: string;
  worldSetId: string;
  theme: "light" | "dark";
  apiBase: string;
  revision: number | null;
  payload: unknown;
  world: Record<string, unknown> | null;
  player: Record<string, unknown> | null;
  mode?: string;
  pendingId?: string;
  generators?: unknown[] | Record<string, unknown>;
}

export type UiInitPayload = UiCreationInitPayload | UiEventInitPayload;

export interface BuildUiInitPayloadOptions {
  event?: string | undefined;
  worldSetId?: string | undefined;
  theme?: string | undefined;
  apiBase?: string | undefined;
  playerDefaults?: Record<string, unknown> | null | undefined;
  characterTemplate?: Record<string, unknown> | null | undefined;
  avatars?: UiAvatarEntry[] | undefined;
  maps?: Record<string, unknown> | null | undefined;
  revision?: number | null | undefined;
  payload?: unknown;
  world?: Record<string, unknown> | null | undefined;
  player?: Record<string, unknown> | null | undefined;
  mode?: string | undefined;
  pendingId?: string | null | undefined;
  generators?: unknown[] | Record<string, unknown> | undefined;
}

export interface UiAvatarPickedPayload {
  type: "ofair:ui:avatar-picked";
  requestId: string | null;
  cancelled: boolean;
  filename?: string;
  mimeType?: string;
  dataBase64?: string;
}

export interface BuildUiAvatarPickedOptions {
  requestId?: string | null | undefined;
  cancelled: boolean;
  filename?: string | undefined;
  mimeType?: string | undefined;
  dataBase64?: string | undefined;
}

export interface UiResultPayload {
  type: "ofair:ui:result";
  requestId: string | null;
  ok: boolean;
  revision?: number | null;
  changedPaths?: string[];
  done?: boolean;
  error?: string;
}

export interface BuildUiResultOptions {
  requestId?: string | null | undefined;
  ok: boolean;
  revision?: number | null | undefined;
  changedPaths?: string[] | undefined;
  done?: boolean | undefined;
  error?: string | undefined;
}

export interface UiGenerateResultPayload {
  type: "ofair:ui:generate-result";
  requestId: string | null;
  ok: boolean;
  items?: Array<{ instance: unknown; action?: unknown; key?: unknown } & Record<string, unknown>>;
  remainingCalls?: number;
  error?: string;
}

export interface BuildUiGenerateResultOptions {
  requestId?: string | null | undefined;
  ok: boolean;
  items?: Array<Record<string, unknown>> | undefined;
  remainingCalls?: number | undefined;
  error?: string | undefined;
}

export interface UiContextPayload {
  type: "ofair:ui:context";
  revision: number | null;
  world: Record<string, unknown> | null;
  player: Record<string, unknown> | null;
  payload: unknown;
  pendingId?: string;
}

export interface BuildUiContextOptions {
  revision?: number | null | undefined;
  world?: Record<string, unknown> | null | undefined;
  player?: Record<string, unknown> | null | undefined;
  payload?: unknown;
  pendingId?: string | null | undefined;
}

export interface UiEventRegistryEntry {
  event: string;
  entryUrl: string;
  title?: string;
  mode?: string;
  scope?: string;
  generators?: unknown[] | Record<string, unknown>;
  [key: string]: unknown;
}

export interface UiEventItemInput {
  id?: string;
  event: string;
  payload?: Record<string, unknown> | null;
  triggerId?: string;
  bindingKey?: string;
  pendingId?: string;
  targetCid?: string;
  mode?: string;
  scope?: string;
  locationName?: string;
  title?: string;
  [key: string]: unknown;
}

export interface QueuedUiEvent {
  item: UiEventItemInput;
  entry: UiEventRegistryEntry;
}

export type UiEventRegistryMap =
  | Map<string, UiEventRegistryEntry>
  | Record<string, UiEventRegistryEntry | undefined>;

export interface PartitionUiEventsResult {
  queuedCount: number;
  fallbackItems: UiEventItemInput[];
}

export interface PartitionUiEventsOptions {
  activePendingId?: string | null | undefined;
}

export interface UiEventQueueModel {
  partitionAndEnqueue(
    items: readonly UiEventItemInput[] | null | undefined,
    eventMap: UiEventRegistryMap | null | undefined,
    options?: PartitionUiEventsOptions | undefined,
  ): PartitionUiEventsResult;
  current(): QueuedUiEvent | null;
  activateNext(): QueuedUiEvent | null;
  finishCurrent(): QueuedUiEvent | null;
  clear(): void;
}

export interface CreationHostSnapshot {
  worldSetId: string;
  hasCustomCreator: boolean;
  entryUrl: string | null;
  title: string;
  ready: boolean;
  valid: boolean;
  error: string;
  vars: Record<string, unknown>;
  avatar: string | null | undefined;
  avatarUpload: UiAvatarUpload | undefined;
  height: number;
}

export interface CreationHostModel {
  reset(worldSetId?: string): void;
  loadInfo(info: CreationInfoResponse | null | undefined): CreationHostSnapshot;
  markReady(): void;
  applyStateMessage(msg: unknown): CreationHostSnapshot;
  applyResizeMessage(msg: unknown): number;
  getInitPayload(options?: { theme?: string }): UiCreationInitPayload;
  getPlayerOverrides(): PlayerOverridesPayload | undefined;
  isValid(): boolean;
  getError(): string;
  getSnapshot(): CreationHostSnapshot;
}

export function clampIframeHeight(
  raw: unknown,
  options?: { min?: number; max?: number; fallback?: number },
): number;

export function normalizeAvatarUpload(raw: unknown): UiAvatarUpload | undefined;

export function normalizeUiMessage(raw: unknown): NormalizedUiMessage | null;

export function normalizeUiSubmitMessage(msg: unknown): NormalizedUiSubmitMessage;

export function normalizeUiGenerateMessage(msg: unknown): NormalizedUiGenerateMessage;

export function normalizeCreationStateMessage(msg: unknown): NormalizedCreationState;

export function buildPlayerOverrides(
  state: Partial<NormalizedCreationState> | null | undefined,
): PlayerOverridesPayload | undefined;

export function buildUiInitPayload(
  options: BuildUiInitPayloadOptions & { event: "creation" },
): UiCreationInitPayload;
export function buildUiInitPayload(options?: BuildUiInitPayloadOptions): UiInitPayload;

export function buildUiAvatarPickedPayload(
  options: BuildUiAvatarPickedOptions,
): UiAvatarPickedPayload;

export function buildUiResultPayload(options: BuildUiResultOptions): UiResultPayload;

export function buildUiGenerateResultPayload(
  options: BuildUiGenerateResultOptions,
): UiGenerateResultPayload;

export function buildUiContextPayload(options: BuildUiContextOptions): UiContextPayload;

export function normalizeUiEventMap(raw: unknown): Map<string, UiEventRegistryEntry>;

export function createUiEventQueueModel(): UiEventQueueModel;

export function createCreationHostModel(): CreationHostModel;
