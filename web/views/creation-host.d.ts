import type { PlayerOverridesPayload } from "./creation-host-model.js";

export interface CreationHostChange {
  hasCustomCreator: boolean;
  valid: boolean;
  error: string;
}

export interface CreationHostOptions {
  el: (tag: string, cls?: string | null, text?: string) => any;
  api?: (path: string, method?: string, body?: unknown) => Promise<any>;
  win?: any;
  doc?: any;
  trackModal?: (overlay: any) => void;
  openCropper?: (options: any) => any;
  onChange?: (state: CreationHostChange) => void;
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

export function createCreationHost(options?: CreationHostOptions): CreationHostView;
