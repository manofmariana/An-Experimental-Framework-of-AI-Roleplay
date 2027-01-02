export const UI_PROTOCOL_VERSION: 1;

export const UI_MSG: Readonly<{
  READY: "ofair:ui:ready";
  INIT: "ofair:ui:init";
  STATE: "ofair:ui:state";
  SUBMIT: "ofair:ui:submit";
  RESULT: "ofair:ui:result";
  RESIZE: "ofair:ui:resize";
  CLOSE: "ofair:ui:close";
  PICK_AVATAR: "ofair:ui:pick-avatar";
  AVATAR_PICKED: "ofair:ui:avatar-picked";
}>;

export const LEGACY_CREATION_MSG: Readonly<{
  READY: "ofair:creation:ready";
  INIT: "ofair:creation:init";
  STATE: "ofair:creation:state";
  RESIZE: "ofair:creation:resize";
  PICK_AVATAR: "ofair:creation:pick-avatar";
  AVATAR_PICKED: "ofair:creation:avatar-picked";
}>;

export const DEFAULT_IFRAME_HEIGHT: number;
export const MIN_IFRAME_HEIGHT: number;
export const MAX_IFRAME_HEIGHT: number;

export type UiMessageKind = "ready" | "state" | "submit" | "resize" | "close" | "pick_avatar";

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
  legacy: boolean;
  raw: Record<string, unknown>;
}

export interface NormalizedUiSubmitMessage {
  requestId: string | null;
  vars: Record<string, unknown>;
}

export interface LegacyCreationInitPayload {
  type: "ofair:creation:init";
  protocolVersion: 1;
  worldSetId: string;
  theme: "light" | "dark";
  playerDefaults: Record<string, unknown> | null;
  characterTemplate: Record<string, unknown> | null;
  avatars: UiAvatarEntry[];
  maps: Record<string, unknown> | null;
  apiBase: string;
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
}

export type UiInitPayload =
  | LegacyCreationInitPayload
  | UiCreationInitPayload
  | UiEventInitPayload;

export interface BuildUiInitPayloadOptions {
  protocol?: "legacy_creation" | "ui" | undefined;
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
}

export interface UiAvatarPickedPayload {
  type: "ofair:ui:avatar-picked" | "ofair:creation:avatar-picked";
  requestId: string | null;
  cancelled: boolean;
  filename?: string;
  mimeType?: string;
  dataBase64?: string;
}

export interface BuildUiAvatarPickedOptions {
  legacy?: boolean | undefined;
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
  error?: string;
}

export interface BuildUiResultOptions {
  requestId?: string | null | undefined;
  ok: boolean;
  revision?: number | null | undefined;
  changedPaths?: string[] | undefined;
  error?: string | undefined;
}

export interface UiEventRegistryEntry {
  event: string;
  entryUrl: string;
  title?: string;
  [key: string]: unknown;
}

export interface UiEventItemInput {
  event: string;
  payload?: Record<string, unknown> | null;
  triggerId?: string;
  bindingKey?: string;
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

export interface UiEventQueueModel {
  partitionAndEnqueue(
    items: readonly UiEventItemInput[] | null | undefined,
    eventMap: UiEventRegistryMap | null | undefined,
  ): PartitionUiEventsResult;
  current(): QueuedUiEvent | null;
  activateNext(): QueuedUiEvent | null;
  finishCurrent(): QueuedUiEvent | null;
  clear(): void;
}

export function clampIframeHeight(
  raw: unknown,
  options?: { min?: number; max?: number; fallback?: number },
): number;

export function normalizeAvatarUpload(raw: unknown): UiAvatarUpload | undefined;

export function normalizeUiMessage(raw: unknown): NormalizedUiMessage | null;

export function normalizeUiSubmitMessage(msg: unknown): NormalizedUiSubmitMessage;

export function buildUiInitPayload(
  options: BuildUiInitPayloadOptions & { protocol: "legacy_creation" },
): LegacyCreationInitPayload;
export function buildUiInitPayload(
  options: BuildUiInitPayloadOptions & { event: "creation" },
): UiCreationInitPayload;
export function buildUiInitPayload(options?: BuildUiInitPayloadOptions): UiInitPayload;

export function buildUiAvatarPickedPayload(
  options: BuildUiAvatarPickedOptions,
): UiAvatarPickedPayload;

export function buildUiResultPayload(options: BuildUiResultOptions): UiResultPayload;

export function normalizeUiEventMap(raw: unknown): Map<string, UiEventRegistryEntry>;

export function createUiEventQueueModel(): UiEventQueueModel;
