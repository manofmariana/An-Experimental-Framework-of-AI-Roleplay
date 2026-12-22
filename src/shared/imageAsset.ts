/**
 * 受控图片资产文件名安全校验、扩展名 MIME 映射与二进制魔数探测（纯逻辑，零 IO、零外部依赖）。
 *
 * 供世界包与会话副本的地图底图（maps/）、角色头像（avatars/）、实体图标（icons/）
 * 与数据契约校验共用。魔数探测仅依赖 Uint8Array 字节读取，兼容 Node Buffer 与浏览器端。
 */

export type ImageAssetMime = "image/png" | "image/jpeg" | "image/webp";

export const IMAGE_ASSET_MIME_BY_EXT: Readonly<Record<string, ImageAssetMime>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** 校验图片资产文件名是否安全（无路径分隔符/.. /控制字符/首尾空白，且扩展名为 png/jpg/jpeg/webp）。 */
export function isSafeImageAssetFilename(filename: string): boolean {
  if (typeof filename !== "string" || filename.length === 0) return false;
  if (filename === "." || filename === ".." || filename.includes("..")) return false;
  if (filename.includes("/") || filename.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(filename)) return false;
  if (filename.trim() !== filename) return false;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = filename.slice(dot).toLowerCase();
  return Object.hasOwn(IMAGE_ASSET_MIME_BY_EXT, ext);
}

/** 按扩展名返回图片资产 MIME 类型（非法文件名或不支持的扩展名返回 null）。 */
export function mimeTypeForImageAsset(filename: string): ImageAssetMime | null {
  if (!isSafeImageAssetFilename(filename)) return null;
  const dot = filename.lastIndexOf(".");
  const ext = filename.slice(dot).toLowerCase();
  return IMAGE_ASSET_MIME_BY_EXT[ext] ?? null;
}

/** 根据文件头魔数探测 PNG / JPEG / WebP（未命中返回 null）。 */
export function detectImageMime(bytes: Uint8Array): ImageAssetMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "image/webp";
  }
  return null;
}
