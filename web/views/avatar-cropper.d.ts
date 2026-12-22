/**
 * web/views/avatar-cropper.js 的类型声明（供 TS 测试 import；权威运行时行为见 avatar-cropper.js）。
 */

export interface CropTransformInput {
  imgW: number;
  imgH: number;
  viewportSize: number;
  scale: number;
  offsetX?: number;
  offsetY?: number;
  maxZoom?: number;
}

export interface ClampedCropTransform {
  scale: number;
  minScale: number;
  maxScale: number;
  offsetX: number;
  offsetY: number;
}

export interface SourceCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export function computeCoverScale(imgW: number, imgH: number, viewportSize: number): number;

export function clampCropTransform(input: CropTransformInput): ClampedCropTransform;

export function computeSourceCropRect(input: Omit<CropTransformInput, "maxZoom">): SourceCropRect;

export function avatarFilenameFor(characterId: string, mimeType?: string): string;

export function worldAvatarUrl(
  setId: string,
  filename: string | null | undefined,
  cacheBust?: string | number | null,
): string | null;

export function sessionAvatarUrl(
  filename: string | null | undefined,
  runId?: string | number | null,
): string | null;

export interface ApplyAvatarContentOptions {
  el: (tag: string, className?: string | null, text?: string) => any;
  avatarUrl?: string | null;
  fallbackChar?: string | null;
  alt?: string;
}

export function applyAvatarContent(container: any, options: ApplyAvatarContentOptions): any;

export interface AvatarCropResult {
  filename: string;
  mimeType: string;
  dataBase64: string;
}

export interface OpenAvatarCropperModalOptions {
  el: (tag: string, className?: string | null, text?: string) => any;
  trackModal?: (overlay: any) => any;
  characterId: string;
  characterName?: string;
  onConfirm: (result: AvatarCropResult) => Promise<any>;
  doc?: any;
  triggerEl?: any;
}

export function openAvatarCropperModal(options: OpenAvatarCropperModalOptions): any;
