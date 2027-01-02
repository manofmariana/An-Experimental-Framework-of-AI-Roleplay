import type {
  LegacyCreationInitPayload,
  UiAvatarEntry,
  UiAvatarUpload,
  UiCreationInitPayload,
} from "./ui-event-host-model.js";

export const CREATION_PROTOCOL_VERSION: 1;

export const CREATION_MSG: Readonly<{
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

export type CreationAvatarEntry = UiAvatarEntry;
export type CreationAvatarUpload = UiAvatarUpload;

export interface CreationInfoPayload {
  worldSetId: string;
  hasCustomCreator: boolean;
  entryUrl: string | null;
  playerDefaults: Record<string, unknown> | null;
  characterTemplate: Record<string, unknown> | null;
  avatars: CreationAvatarEntry[];
  maps: Record<string, unknown> | null;
  protocol?: "legacy_creation" | "ui" | string | undefined;
  title?: string | undefined;
}

export interface NormalizedCreationState {
  valid: boolean;
  error: string;
  vars: Record<string, unknown>;
  avatar: string | null | undefined;
  avatarUpload: CreationAvatarUpload | undefined;
}

export type CreationInitPayload = LegacyCreationInitPayload | UiCreationInitPayload;

export interface PlayerOverridesPayload {
  vars?: Record<string, unknown>;
  avatar?: string | null;
  avatarUpload?: CreationAvatarUpload;
}

export interface CreationHostSnapshot {
  worldSetId: string;
  hasCustomCreator: boolean;
  entryUrl: string | null;
  protocol: "legacy_creation" | "ui";
  title: string;
  ready: boolean;
  valid: boolean;
  error: string;
  vars: Record<string, unknown>;
  avatar: string | null | undefined;
  avatarUpload: CreationAvatarUpload | undefined;
  height: number;
}

export interface CreationHostModel {
  reset(worldSetId?: string): void;
  loadInfo(info: CreationInfoPayload | null | undefined): CreationHostSnapshot;
  markReady(): void;
  applyStateMessage(msg: unknown): CreationHostSnapshot;
  applyResizeMessage(msg: unknown): number;
  getInitPayload(options?: { theme?: string; legacy?: boolean }): CreationInitPayload;
  getPlayerOverrides(): PlayerOverridesPayload | undefined;
  isValid(): boolean;
  getError(): string;
  getSnapshot(): CreationHostSnapshot;
}

export function clampIframeHeight(
  raw: unknown,
  options?: { min?: number; max?: number; fallback?: number },
): number;

export function normalizeAvatarUpload(raw: unknown): CreationAvatarUpload | undefined;

export function normalizeCreationStateMessage(msg: unknown): NormalizedCreationState;

export function buildCreationInitPayload(
  info: CreationInfoPayload | null | undefined,
  options?: { theme?: string; legacy?: boolean },
): CreationInitPayload;

export function buildPlayerOverrides(
  state: Partial<NormalizedCreationState> | null | undefined,
): PlayerOverridesPayload | undefined;

export function createCreationHostModel(): CreationHostModel;
