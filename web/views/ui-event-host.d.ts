import type {
  NormalizedUiGenerateMessage,
  NormalizedUiMessage,
  NormalizedUiSubmitMessage,
  PartitionUiEventsResult,
  PlayerOverridesPayload,
  UiEventItemInput,
  UiEventRegistryEntry,
  UiInitPayload,
} from "./ui-event-host-model.js";

export interface MountUiIframeHostOptions {
  el: (tag: string, cls?: string | null, text?: string) => any;
  win?: any;
  doc?: any;
  trackModal?: ((overlay: any) => any) | undefined;
  openCropper?: ((options: any) => any) | undefined;
  container?: any;
  entryUrl: string;
  title?: string | undefined;
  className?: string | undefined;
  initialHeight?: number | undefined;
  getInitPayload?: ((options: { theme: "light" | "dark" }) => UiInitPayload | null | undefined) | undefined;
  getAvatarCharacterName?: (() => string | undefined) | undefined;
  onReady?: ((msg: NormalizedUiMessage) => void) | undefined;
  onState?: ((raw: Record<string, unknown>, msg: NormalizedUiMessage) => void) | undefined;
  onSubmit?: ((payload: NormalizedUiSubmitMessage, msg: NormalizedUiMessage) => void | Promise<void>) | undefined;
  onGenerate?: ((payload: NormalizedUiGenerateMessage, msg: NormalizedUiMessage) => void | Promise<void>) | undefined;
  onClose?: ((raw: Record<string, unknown>, msg: NormalizedUiMessage) => void) | undefined;
  onResize?: ((height: number, msg: NormalizedUiMessage) => void) | undefined;
}

export interface UiIframeHostHandle {
  iframe: any;
  postMessage(payload: unknown): void;
  postInit(): void;
  destroy(): void;
}

export interface UiEventBusyState {
  cid: string;
  name?: string;
  event: string;
  title?: string;
  round?: number;
  maxRounds?: number;
  phase?: "deciding" | "generating" | string;
}

export interface UiEventModalHostOptions {
  el: (tag: string, cls?: string | null, text?: string) => any;
  api?: ((path: string, method?: string, body?: unknown, options?: { signal?: AbortSignal }) => Promise<any>) | undefined;
  fetchGenerate?: ((body: Record<string, unknown>, signal?: AbortSignal) => Promise<any>) | undefined;
  mountModal?: ((overlay: any) => void) | undefined;
  trackModal?: ((overlay: any) => (() => void) | void) | undefined;
  getRunId?: (() => string | null) | undefined;
  win?: any;
  doc?: any;
  openCropper?: ((options: any) => any) | undefined;
  onMountedChange?: ((mountedEvents: UiEventItemInput[]) => void) | undefined;
  onUiBusyChange?: ((uiBusy: UiEventBusyState | null) => void) | undefined;
}

export interface HandleUiEventsOptions {
  onFallbackToast?: ((item: UiEventItemInput) => void) | undefined;
}

export interface SyncPendingEventsOptions extends HandleUiEventsOptions {
  autoOpen?: boolean | undefined;
}

export interface SyncPendingEventsResult extends PartitionUiEventsResult {
  mountedEvents: UiEventItemInput[];
  uiBusy: UiEventBusyState | null;
  activeImmediate: UiEventItemInput | null;
}

export interface UiEventModalHost {
  prefetch(worldSetId?: string): Promise<Map<string, UiEventRegistryEntry>>;
  handleUiEvents(
    items: readonly UiEventItemInput[] | null | undefined,
    options?: HandleUiEventsOptions,
  ): Promise<PartitionUiEventsResult>;
  syncPendingEvents(options?: SyncPendingEventsOptions): Promise<SyncPendingEventsResult>;
  openMountedEvent(
    mountedItem: UiEventItemInput,
    options?: HandleUiEventsOptions,
  ): Promise<boolean>;
  reset(): void;
  dispose(): void;
}

export interface CreationHostChangeEvent {
  hasCustomCreator: boolean;
  valid: boolean;
  error: string;
}

export interface CreationHostOptions {
  el: (tag: string, cls?: string | null, text?: string) => any;
  api?: (path: string, method?: string, body?: unknown) => Promise<any>;
  win?: any;
  doc?: any;
  trackModal?: (overlay: any) => any;
  openCropper?: (options: any) => any;
  onChange?: (state: CreationHostChangeEvent) => void;
}

export interface CreationHostView {
  root: any;
  loadForWorld(setId: string): Promise<void>;
  hasCustomCreator(): boolean;
  isValid(): boolean;
  getError(): string;
  getPlayerOverrides(): PlayerOverridesPayload | undefined;
  destroy(): void;
}

export function mountUiIframeHost(options: MountUiIframeHostOptions): UiIframeHostHandle;

export function createUiEventModalHost(options?: UiEventModalHostOptions): UiEventModalHost;

export function createCreationHost(options: CreationHostOptions): CreationHostView;
