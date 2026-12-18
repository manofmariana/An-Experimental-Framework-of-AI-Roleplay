/**
 * web/resource-context.js 的类型声明（供 TS 测试 import；权威运行时行为见 resource-context.js）。
 */
export const DEFAULT_USERNAME: string;

/** 跨页记忆的世界包选择键（作者三页共用同一基线包）。 */
export const PACK_SELECTION_KEY: string;

/** 持久化桩（localStorage 形状；读写失败由实现静默容错）。 */
export interface PackSelectionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * 读取记忆的世界包：storage 里的选择命中 availableSets 才采用，否则回落 fallback
 * （或 availableSets[0]）；storage 不可用 / 内容非法时静默回落。
 */
export function loadSelectedWorldSet(
  availableSets: readonly string[],
  fallback?: string | null,
  storage?: PackSelectionStorage | null,
): string | null;

/** 记住世界包选择：非空字符串才写入，storage 异常一律静默。 */
export function saveSelectedWorldSet(
  worldSetId: string,
  storage?: PackSelectionStorage | null,
): void;

export interface ResourceContext {
  readonly username: string;
  readonly worldSetId: string;
  worldSetsUrl(): string;
  worldUrl(): string;
  worldFileUrl(name: string): string;
  worldLorebooksUrl(): string;
  worldLorebookUrl(bookId: string): string;
  worldLorebookRenameUrl(bookId: string): string;
  charactersUrl(): string;
  characterUrl(id: string): string;
  statusbarUrl(): string;
  promptsUrl(): string;
  promptUrl(id: string): string;
  placeholdersUrl(): string;
}

export function createResourceContext(identity?: {
  username?: string;
  worldSetId?: string;
}): ResourceContext;
