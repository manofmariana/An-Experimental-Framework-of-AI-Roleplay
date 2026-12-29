/**
 * web/ui/overlays.js 的类型声明（供 TS 测试 import；权威运行时行为见 overlays.js）。
 */

import type { ElementFactory } from "./primitives.js";

export type ModalSize = "md" | "lg" | "xl";

export interface NativeDialogOptions {
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  onCancel?: (event?: any) => void;
  onClose?: () => void;
}

export interface NativeDialogHandle {
  hasNativeDialog: boolean;
  open(): void;
  dispose(): void;
}

export function wireNativeDialog(dialog: any, options?: NativeDialogOptions): NativeDialogHandle;

export interface ModalOptions {
  el: ElementFactory;
  title?: string;
  body?: any;
  footer?: any;
  size?: ModalSize;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  onClose?: () => void;
  doc?: any;
  triggerEl?: any;
  ariaLabel?: string;
}

export interface ModalHandle {
  overlay: any;
  box: any;
  header: any;
  content: any;
  footer: any;
  open(): void;
  close(): void;
}

export function createModal(options: ModalOptions): ModalHandle;

export type BannerTone = "info" | "success" | "warning" | "error";

export interface BannerOptions {
  el: ElementFactory;
  tone?: BannerTone;
  message?: string;
  detail?: string;
  dismissible?: boolean;
  onDismiss?: () => void;
}

export interface BannerHandle {
  root: any;
  setMessage(message: string, detail?: string): void;
  setTone(tone: BannerTone): void;
  dismiss(): void;
}

export function createBanner(options: BannerOptions): BannerHandle;

export type PopoverPlacement = "top-start" | "top-end" | "bottom-start" | "bottom-end";

export interface PopoverOptions {
  el: ElementFactory;
  trigger: any;
  content?: any;
  placement?: PopoverPlacement;
  doc?: any;
  onOpenChange?: (open: boolean) => void;
}

export interface PopoverHandle {
  root: any;
  panel: any;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  dispose(): void;
}

export function createPopover(options: PopoverOptions): PopoverHandle;

export interface PopoverGroupHandle {
  add(popover: PopoverHandle): PopoverHandle;
  closeAll(): void;
  dispose(): void;
}

export function createPopoverGroup(): PopoverGroupHandle;

export type HoverCardPlacement = "top" | "bottom" | "left" | "right";

export interface HoverCardOptions {
  el: ElementFactory;
  trigger: any;
  renderContent: () => any;
  placement?: HoverCardPlacement;
  openDelay?: number;
  closeDelay?: number;
  doc?: any;
}

export interface HoverCardHandle {
  open(): void;
  close(): void;
  isOpen(): boolean;
  dispose(): void;
  panel: any;
}

export function createHoverCard(options: HoverCardOptions): HoverCardHandle;
