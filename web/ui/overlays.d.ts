/**
 * web/ui/overlays.js 的类型声明（供 TS 测试 import；权威运行时行为见 overlays.js）。
 */

import type { ElementFactory } from "./primitives.js";

export type ModalSize = "md" | "lg" | "xl";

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
}

export interface ModalHandle {
  overlay: any;
  box: any;
  header: any;
  content: any;
  footer: any;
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
