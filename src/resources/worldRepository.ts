/**
 * 世界设定集仓储。
 *
 * data/assets/{setId}/ 世界包：lores/{bookId}.json 多世界书（向后兼容旧单文件 lores.json）、
 * 突发公式配置（incident.json）、变量体系文件（vars-template.json / vars-tags.json 可写，
 * 缺文件读 → null 由路由层给缺省空结构）、数值规则注册表（effects.json，可选，缺文件 =
 * 空注册表）、能力注册表
 * （abilities.json，可选，缺文件 = 空注册表）、触发器定义
 * （triggers.json，可选，缺文件 = 仅内置只读核心触发器）、角色 manifest
 * （player.json + characters/*.json）、包内提示词模板（prompts/{object}.{function}.prompt.json，每包
 * 矩阵全量副本，无全局默认；键集 = truth/promptsStore 的 PROMPT_MATRIX）与占位符目录
 * （prompts/placeholders.json，可写）的读写，以及世界设定集列表/目录解析（canonical 实现——config.ts 的
 * listWorldSets/resolveWorldDir 委托到此处，消除两份实现的漂移）。
 *
 * 全部函数显式接收目录参数（组成根经 UserDirectories 注入），本模块不 import config。
 * 结构校验（CharacterManifest/PromptTemplate zod schema 在 agents/compile，本层不可依赖）
 * 留在 server 路由层；本层只做路径计算与文件 IO。领域错误抛 WorldRepositoryError。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  detectImageMime,
  isSafeImageAssetFilename,
  mimeTypeForImageAsset,
  type ImageAssetMime,
} from "../shared/imageAsset.js";
import { safeSegment } from "../shared/safeSegment.js";
import {
  assertLorebookId,
  isValidLorebookId,
  LoreEntrySchema,
  sortLoreEntries,
  validateOpeningsPayload,
  type LoreEntry,
  type OpeningGreeting,
} from "../types.js";
import {
  UI_EVENT_MODES,
  UI_EVENT_SCOPES,
  parseUiEventGenerators,
  parseUiEventNpcConfig,
  type UiEventGeneratorConfig,
  type UiEventMode,
  type UiEventNpcConfig,
  type UiEventScope,
} from "../vars/uiEvents.js";

export { assertLorebookId, isValidLorebookId, validateOpeningsPayload };

/** 仓储错误码（HTTP 映射：NOT_FOUND→404，INVALID_*→400，CONFLICT→409）。 */
export type WorldErrorCode =
  | "WORLD_SET_NOT_FOUND"
  | "WORLD_SET_CONFLICT"
  | "INVALID_WORLD_SET"
  | "CHARACTER_NOT_FOUND"
  | "CHARACTER_CONFLICT"
  | "INVALID_CHARACTER_ID"
  | "INVALID_LOREBOOK_ID"
  | "LOREBOOK_NOT_FOUND"
  | "LOREBOOK_CONFLICT"
  | "INVALID_MAP_ASSET"
  | "MAP_ASSET_TOO_LARGE"
  | "INVALID_IMAGE_ASSET"
  | "IMAGE_ASSET_TOO_LARGE";

export class WorldRepositoryError extends Error {
  constructor(
    public readonly code: WorldErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorldRepositoryError";
  }
}

// ---------------------------------------------------------------------------
// 世界设定集目录
// ---------------------------------------------------------------------------

/** 校验世界设定集 ID 合法性（只允许字母、数字、下划线或连字符，且通过 safeSegment）。 */
export function isValidWorldSetId(id: string): boolean {
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) return false;
  try {
    return safeSegment(id) === id;
  } catch {
    return false;
  }
}

/** 列出可选世界设定集（worldsDir 下的目录名，按字典序，确定性）。 */
export function listWorldSets(worldsDir: string): string[] {
  if (!fs.existsSync(worldsDir)) return [];
  return fs
    .readdirSync(worldsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * 解析世界设定集目录。setId 省略/空串 = 缺省（defaultSetId）。
 * 非法名 → INVALID_WORLD_SET；不存在/非目录 → WORLD_SET_NOT_FOUND。
 */
export function resolveWorldDir(worldsDir: string, setId: string | undefined, defaultSetId: string): string {
  const id = setId === undefined || setId === "" ? defaultSetId : setId;
  if (!isValidWorldSetId(id)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `非法世界设定集名: ${JSON.stringify(id)}`);
  }
  const dir = path.join(worldsDir, id);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new WorldRepositoryError(
      "WORLD_SET_NOT_FOUND",
      `世界设定集不存在: ${id}（可选：${listWorldSets(worldsDir).join(", ") || "无"}）`,
    );
  }
  return dir;
}

/**
 * 新建世界设定集目录（空白骨架或从现有世界包递归克隆）。
 * - setId 非法 → INVALID_WORLD_SET
 * - 目标已存在 → WORLD_SET_CONFLICT
 * - cloneFrom 非法/不存在 → INVALID_WORLD_SET / WORLD_SET_NOT_FOUND
 * 克隆时排除 .DS_Store；空白包创建 lores/、characters/、prompts/ 并写入 files。
 */
export function createWorldSet(
  worldsDir: string,
  setId: string,
  options?: { cloneFrom?: string; files?: Record<string, string> },
): string {
  if (!isValidWorldSetId(setId)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `非法世界设定集名: ${JSON.stringify(setId)}`);
  }
  fs.mkdirSync(worldsDir, { recursive: true });
  const targetDir = path.join(worldsDir, setId);
  if (fs.existsSync(targetDir)) {
    throw new WorldRepositoryError("WORLD_SET_CONFLICT", `世界设定集已存在: ${setId}`);
  }
  if (options?.cloneFrom !== undefined) {
    if (!isValidWorldSetId(options.cloneFrom)) {
      throw new WorldRepositoryError("INVALID_WORLD_SET", `非法源世界设定集名: ${JSON.stringify(options.cloneFrom)}`);
    }
    const sourceDir = resolveWorldDir(worldsDir, options.cloneFrom, options.cloneFrom);
    fs.cpSync(sourceDir, targetDir, {
      recursive: true,
      filter: (src) => path.basename(src) !== ".DS_Store",
    });
    return targetDir;
  }
  fs.mkdirSync(path.join(targetDir, "lores"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "characters"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
  const resolvedTarget = path.resolve(targetDir);
  for (const [relPath, content] of Object.entries(options?.files ?? {})) {
    const dest = path.resolve(resolvedTarget, relPath);
    if (!dest.startsWith(resolvedTarget + path.sep)) {
      throw new WorldRepositoryError("INVALID_WORLD_SET", `非法骨架文件路径: ${JSON.stringify(relPath)}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content.replace(/\r\n/g, "\n"), "utf8");
  }
  return targetDir;
}

/**
 * 删除世界设定集目录（不做包名或剩余数量保护，允许删至空列表）。
 * - setId 非法 → INVALID_WORLD_SET
 * - 不存在/非目录 → WORLD_SET_NOT_FOUND
 */
export function deleteWorldSet(worldsDir: string, setId: string): void {
  if (!isValidWorldSetId(setId)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `非法世界设定集名: ${JSON.stringify(setId)}`);
  }
  const targetDir = path.join(worldsDir, setId);
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    throw new WorldRepositoryError("WORLD_SET_NOT_FOUND", `世界设定集不存在: ${setId}`);
  }
  fs.rmSync(targetDir, { recursive: true, force: false });
}

// ---------------------------------------------------------------------------
// 多世界书存储（lores/{bookId}.json，向后兼容旧单文件 lores.json）
// ---------------------------------------------------------------------------

export const LORES_DIR = "lores";
export const DEFAULT_LOREBOOK_ID = "default";

export const WORLD_FILES = {
  lorebook: "lores.json",
} as const;
export type WorldFileName = keyof typeof WORLD_FILES;

export function isWorldFileName(name: string): name is WorldFileName {
  return name in WORLD_FILES;
}

/** 读世界文件全文（缺失/损坏 → 原生 fs 错误，HTTP 层映射 500）。 */
export function readWorldFile(worldDir: string, name: WorldFileName): string {
  return fs.readFileSync(path.join(worldDir, WORLD_FILES[name]), "utf8");
}

/** 写世界文件（原样覆盖）。 */
export function writeWorldFile(worldDir: string, name: WorldFileName, content: string): void {
  fs.writeFileSync(path.join(worldDir, WORLD_FILES[name]), content, "utf8");
}

/** 校验 lorebook 条目数组（写盘前置闸），ID 重复即拒。 */
export function validateLorebookPayload(raw: unknown): LoreEntry[] {
  const entries = z.array(LoreEntrySchema).parse(raw);
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id.value)) throw new Error(`lorebook 条目 ID 重复: ${e.id.value}`);
    seen.add(e.id.value);
  }
  return entries;
}

function requireLorebookId(bookId: string): string {
  if (!isValidLorebookId(bookId)) {
    throw new WorldRepositoryError(
      "INVALID_LOREBOOK_ID",
      `非法世界书 ID: ${JSON.stringify(bookId)}（只允许非空字母、数字、下划线或连字符）`,
    );
  }
  return bookId;
}

function loresDirPath(worldDir: string): string {
  return path.join(worldDir, LORES_DIR);
}

function legacyLorebookPath(worldDir: string): string {
  return path.join(worldDir, WORLD_FILES.lorebook);
}

/**
 * 若旧单文件 lores.json 存在且新目录 lores/ 尚未建立，先迁移为 lores/default.json 并删除旧文件，
 * 避免新旧两套布局并存造成歧义或数据丢失。
 */
function migrateLegacyLorebookIfNeeded(worldDir: string, skipDefault = false): void {
  const loresDir = loresDirPath(worldDir);
  const legacyFile = legacyLorebookPath(worldDir);
  if (fs.existsSync(loresDir) || !fs.existsSync(legacyFile)) return;
  if (skipDefault) {
    fs.mkdirSync(loresDir, { recursive: true });
    fs.rmSync(legacyFile);
    return;
  }
  const raw = JSON.parse(fs.readFileSync(legacyFile, "utf8")) as unknown;
  const entries = sortLoreEntries(validateLorebookPayload(raw));
  fs.mkdirSync(loresDir, { recursive: true });
  fs.writeFileSync(
    path.join(loresDir, `${DEFAULT_LOREBOOK_ID}.json`),
    JSON.stringify(entries, null, 2) + "\n",
    "utf8",
  );
  fs.rmSync(legacyFile);
}

/** 列出世界包全部世界书 ID（按字典序；不存在 lores/ 时向后兼容旧单文件 lores.json）。 */
export function listLorebookIds(worldDir: string): string[] {
  const loresDir = loresDirPath(worldDir);
  if (fs.existsSync(loresDir)) {
    if (!fs.statSync(loresDir).isDirectory()) {
      throw new Error(`世界书目录不是有效文件夹: ${loresDir}`);
    }
    return fs
      .readdirSync(loresDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".json"))
      .map((d) => requireLorebookId(d.name.slice(0, -".json".length)))
      .sort((a, b) => a.localeCompare(b));
  }
  if (fs.existsSync(legacyLorebookPath(worldDir))) {
    return [DEFAULT_LOREBOOK_ID];
  }
  return [];
}

/** 读取单本世界书（校验条目结构、同书内 ID 唯一并按确定性序返回；不存在返回 null）。 */
export function readLorebook(worldDir: string, bookId: string): LoreEntry[] | null {
  requireLorebookId(bookId);
  const loresDir = loresDirPath(worldDir);
  if (fs.existsSync(loresDir)) {
    const file = path.join(loresDir, `${bookId}.json`);
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return sortLoreEntries(validateLorebookPayload(raw));
  }
  if (bookId === DEFAULT_LOREBOOK_ID) {
    const legacyFile = legacyLorebookPath(worldDir);
    if (!fs.existsSync(legacyFile)) return null;
    const raw = JSON.parse(fs.readFileSync(legacyFile, "utf8")) as unknown;
    return sortLoreEntries(validateLorebookPayload(raw));
  }
  return null;
}

/** 读取世界包全部世界书字典（键按 bookId 字典序，每本书内按 order + id 确定性排序）。 */
export function readLorebooks(worldDir: string): Record<string, LoreEntry[]> {
  const out: Record<string, LoreEntry[]> = {};
  for (const bookId of listLorebookIds(worldDir)) {
    out[bookId] = readLorebook(worldDir, bookId) ?? [];
  }
  return out;
}

/** 写入单本世界书（校验 bookId 与条目数组；确保迁移旧布局后写盘）。 */
export function writeLorebook(worldDir: string, bookId: string, entries: LoreEntry[]): LoreEntry[] {
  requireLorebookId(bookId);
  const sorted = sortLoreEntries(validateLorebookPayload(entries));
  migrateLegacyLorebookIfNeeded(worldDir, bookId === DEFAULT_LOREBOOK_ID);
  const loresDir = loresDirPath(worldDir);
  fs.mkdirSync(loresDir, { recursive: true });
  fs.writeFileSync(path.join(loresDir, `${bookId}.json`), JSON.stringify(sorted, null, 2) + "\n", "utf8");
  return sorted;
}

/** 删除单本世界书（成功返回 true，不存在返回 false；旧单文件布局支持删除 default）。 */
export function deleteLorebook(worldDir: string, bookId: string): boolean {
  requireLorebookId(bookId);
  const loresDir = loresDirPath(worldDir);
  if (!fs.existsSync(loresDir)) {
    const legacyFile = legacyLorebookPath(worldDir);
    if (bookId === DEFAULT_LOREBOOK_ID && fs.existsSync(legacyFile)) {
      fs.rmSync(legacyFile);
      return true;
    }
    return false;
  }
  const file = path.join(loresDir, `${bookId}.json`);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}

/** 重命名单本世界书（校验新旧 ID，源不存在报 LOREBOOK_NOT_FOUND，目标已存在报 LOREBOOK_CONFLICT）。 */
export function renameLorebook(worldDir: string, fromId: string, toId: string): void {
  requireLorebookId(fromId);
  requireLorebookId(toId);
  const loresDir = loresDirPath(worldDir);
  if (!fs.existsSync(loresDir)) {
    const legacyFile = legacyLorebookPath(worldDir);
    if (fromId !== DEFAULT_LOREBOOK_ID || !fs.existsSync(legacyFile)) {
      throw new WorldRepositoryError("LOREBOOK_NOT_FOUND", `世界书不存在: ${fromId}`);
    }
    if (fromId === toId) return;
    migrateLegacyLorebookIfNeeded(worldDir, false);
  }
  const fromFile = path.join(loresDir, `${fromId}.json`);
  if (!fs.existsSync(fromFile)) {
    throw new WorldRepositoryError("LOREBOOK_NOT_FOUND", `世界书不存在: ${fromId}`);
  }
  if (fromId === toId) return;
  const toFile = path.join(loresDir, `${toId}.json`);
  if (fs.existsSync(toFile)) {
    throw new WorldRepositoryError("LOREBOOK_CONFLICT", `目标世界书已存在: ${toId}`);
  }
  fs.renameSync(fromFile, toFile);
}

// ---------------------------------------------------------------------------
// 变量体系文件（vars-template.json / vars-tags.json 可写）
// ---------------------------------------------------------------------------

export const WORLD_VARS_FILES = {
  "vars-template": "vars-template.json",
  "vars-tags": "vars-tags.json",
} as const;
export type WorldVarsFileName = keyof typeof WORLD_VARS_FILES;

export function isWorldVarsFileName(name: string): name is WorldVarsFileName {
  return name in WORLD_VARS_FILES;
}

/** 读变量体系 JSON（缺文件 → null，路由层给缺省空结构；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function readWorldVarsFile(worldDir: string, name: WorldVarsFileName): unknown | null {
  const file = path.join(worldDir, WORLD_VARS_FILES[name]);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写变量体系 JSON（缺文件即创建；调用方已完成结构校验）。 */
export function writeWorldVarsFile(worldDir: string, name: WorldVarsFileName, content: unknown): void {
  fs.writeFileSync(path.join(worldDir, WORLD_VARS_FILES[name]), JSON.stringify(content, null, 2) + "\n", "utf8");
}

/** 数值规则注册表文件名（世界包可选文件；缺文件 = 空注册表）。 */
export const EFFECTS_FILE = "effects.json";

/** 读数值规则注册表原始形状（缺文件 → null，调用方按空注册表处理；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function readEffectsFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, EFFECTS_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写数值规则注册表（缺文件即创建；调用方已完成严格解析）。 */
export function writeEffectsFile(worldDir: string, raw: unknown): void {
  fs.writeFileSync(path.join(worldDir, EFFECTS_FILE), JSON.stringify(raw, null, 2) + "\n", "utf8");
}

/** 突发公式配置文件名（世界包核心配置）。 */
export const INCIDENT_FILE = "incident.json";

/** 读突发公式配置原始形状（缺文件 → null；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function readIncidentFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, INCIDENT_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写突发公式配置（缺文件即创建；调用方已完成严格公式编译校验）。 */
export function writeIncidentFile(worldDir: string, raw: unknown): void {
  fs.writeFileSync(path.join(worldDir, INCIDENT_FILE), JSON.stringify(raw, null, 2) + "\n", "utf8");
}

/** 能力注册表文件名（世界包可选文件；缺文件 = 空注册表 = 未启用能力体系）。 */
export const ABILITIES_FILE = "abilities.json";

/** 读能力注册表原始形状（缺文件 → null，调用方按空注册表处理；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function readAbilitiesFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, ABILITIES_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写能力注册表（缺文件即创建；调用方已完成严格解析）。 */
export function writeAbilitiesFile(worldDir: string, raw: unknown): void {
  fs.writeFileSync(path.join(worldDir, ABILITIES_FILE), JSON.stringify(raw, null, 2) + "\n", "utf8");
}

/** 触发器文件名（世界包可选文件；缺文件 = 仅内置只读核心触发器）。 */
export const TRIGGERS_FILE = "triggers.json";

/** 读触发器定义原始形状（缺文件 → null，调用方按空数组处理；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function readTriggersFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, TRIGGERS_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写触发器定义（缺文件即创建；调用方已完成严格解析与防篡改校验）。 */
export function writeTriggersFile(worldDir: string, raw: unknown): void {
  fs.writeFileSync(path.join(worldDir, TRIGGERS_FILE), JSON.stringify(raw, null, 2) + "\n", "utf8");
}

/** 初始世界变量树文件名（世界包可选文件；缺文件 = 仅代码缺省 time 分支）。 */
export const WORLD_INSTANCE_FILE = "world.json";

/**
 * 读初始 world 变量树原始形状（缺文件 → null，装配层按"仅 time 缺省实例"处理；
 * JSON 损坏 → 原生解析错误，HTTP 层 500）。结构校验在装配点按档内模板 normalize。
 */
export function readWorldInstanceFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, WORLD_INSTANCE_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/**
 * 写初始 world 变量树（缺文件即创建；调用方已完成字段校验）。
 */
export function writeWorldInstanceFile(worldDir: string, content: unknown): void {
  fs.writeFileSync(path.join(worldDir, WORLD_INSTANCE_FILE), JSON.stringify(content, null, 2) + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// 坐标地图配置与底图资产（maps.json + maps/<filename>）
// ---------------------------------------------------------------------------

export const MAPS_FILE = "maps.json";
export const MAPS_ASSETS_DIR = "maps";
export const MAX_MAP_ASSET_BYTES = 10 * 1024 * 1024;
export const AVATARS_ASSETS_DIR = "avatars";
export const MAX_AVATAR_ASSET_BYTES = 2 * 1024 * 1024;
export const ICONS_ASSETS_DIR = "icons";
export const MAX_ICON_ASSET_BYTES = 512 * 1024;

export type ImageAssetBucket = "avatars" | "icons";
export const IMAGE_ASSET_BUCKETS: readonly ImageAssetBucket[] = ["avatars", "icons"];

interface ImageAssetSpec {
  readonly dir: string;
  readonly maxBytes: number;
  readonly invalidCode: "INVALID_MAP_ASSET" | "INVALID_IMAGE_ASSET";
  readonly tooLargeCode: "MAP_ASSET_TOO_LARGE" | "IMAGE_ASSET_TOO_LARGE";
  readonly label: string;
}

const MAP_ASSET_SPEC: ImageAssetSpec = {
  dir: MAPS_ASSETS_DIR,
  maxBytes: MAX_MAP_ASSET_BYTES,
  invalidCode: "INVALID_MAP_ASSET",
  tooLargeCode: "MAP_ASSET_TOO_LARGE",
  label: "底图",
};

const IMAGE_ASSET_SPECS: Readonly<Record<ImageAssetBucket, ImageAssetSpec>> = {
  avatars: {
    dir: AVATARS_ASSETS_DIR,
    maxBytes: MAX_AVATAR_ASSET_BYTES,
    invalidCode: "INVALID_IMAGE_ASSET",
    tooLargeCode: "IMAGE_ASSET_TOO_LARGE",
    label: "头像",
  },
  icons: {
    dir: ICONS_ASSETS_DIR,
    maxBytes: MAX_ICON_ASSET_BYTES,
    invalidCode: "INVALID_IMAGE_ASSET",
    tooLargeCode: "IMAGE_ASSET_TOO_LARGE",
    label: "图标",
  },
};

/** 读世界包 maps.json 原始形状（缺文件 → null）。 */
export function readMapsFile(worldDir: string): unknown | null {
  const file = path.join(worldDir, MAPS_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写世界包 maps.json（格式化 JSON + LF）。 */
export function writeMapsFile(worldDir: string, raw: unknown): void {
  fs.writeFileSync(path.join(worldDir, MAPS_FILE), JSON.stringify(raw, null, 2) + "\n", "utf8");
}

function resolveSafeAssetPath(
  worldDir: string,
  spec: ImageAssetSpec,
  filename: string,
): { file: string; mimeType: ImageAssetMime } {
  if (!isSafeImageAssetFilename(filename)) {
    throw new WorldRepositoryError(
      spec.invalidCode,
      `非法${spec.label}文件名: ${JSON.stringify(filename)}（禁止 / \\ ..，仅支持 .png/.jpg/.jpeg/.webp）`,
    );
  }
  const mimeType = mimeTypeForImageAsset(filename)!;
  const baseDir = path.resolve(worldDir, spec.dir);
  const resolved = path.resolve(baseDir, filename);
  if (path.dirname(resolved) !== baseDir) {
    throw new WorldRepositoryError(spec.invalidCode, `${spec.label}路径越界: ${JSON.stringify(filename)}`);
  }
  return { file: resolved, mimeType };
}

function listAssetsBySpec(baseRoot: string, spec: ImageAssetSpec): string[] {
  const dir = path.join(baseRoot, spec.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && isSafeImageAssetFilename(d.name))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
}

function saveAssetBySpec(
  worldDir: string,
  spec: ImageAssetSpec,
  filename: string,
  buffer: Buffer,
): { filename: string; size: number; mimeType: ImageAssetMime } {
  const { file, mimeType } = resolveSafeAssetPath(worldDir, spec, filename);
  if (buffer.length === 0) {
    throw new WorldRepositoryError(spec.invalidCode, `${spec.label}文件不能为空`);
  }
  if (buffer.length > spec.maxBytes) {
    throw new WorldRepositoryError(
      spec.tooLargeCode,
      `${spec.label}文件超过上限（最大 ${spec.maxBytes} 字节，收到 ${buffer.length} 字节）`,
    );
  }
  const detected = detectImageMime(buffer);
  if (detected !== mimeType) {
    throw new WorldRepositoryError(
      spec.invalidCode,
      `${spec.label}文件内容与扩展名不匹配（期望 ${mimeType}，检测为 ${detected ?? "未知格式"}）`,
    );
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
  return { filename, size: buffer.length, mimeType };
}

function readAssetBySpec(
  baseRoot: string,
  spec: ImageAssetSpec,
  filename: string,
): { buffer: Buffer; mimeType: ImageAssetMime } | null {
  const { file, mimeType } = resolveSafeAssetPath(baseRoot, spec, filename);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return { buffer: fs.readFileSync(file), mimeType };
}

function deleteAssetBySpec(worldDir: string, spec: ImageAssetSpec, filename: string): boolean {
  const { file } = resolveSafeAssetPath(worldDir, spec, filename);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  fs.rmSync(file);
  return true;
}

/** 列出世界包 maps/ 目录下全部合法底图文件名（字典序）。 */
export function listMapAssets(worldDir: string): string[] {
  return listAssetsBySpec(worldDir, MAP_ASSET_SPEC);
}

/** 保存底图资产（校验大小 <= 10MB、安全文件名/扩展名、魔数匹配）。 */
export function saveMapAsset(
  worldDir: string,
  filename: string,
  buffer: Buffer,
): { filename: string; size: number; mimeType: ImageAssetMime } {
  return saveAssetBySpec(worldDir, MAP_ASSET_SPEC, filename, buffer);
}

/** 读取底图资产二进制与 MIME 类型（不存在返回 null）。 */
export function readMapAsset(
  worldDir: string,
  filename: string,
): { buffer: Buffer; mimeType: ImageAssetMime } | null {
  return readAssetBySpec(worldDir, MAP_ASSET_SPEC, filename);
}

/** 删除底图资产（不存在返回 false）。 */
export function deleteMapAsset(worldDir: string, filename: string): boolean {
  return deleteAssetBySpec(worldDir, MAP_ASSET_SPEC, filename);
}

/** 列出世界包受控图片资产（avatars/ 或 icons/）下的全部合法文件名（字典序）。 */
export function listWorldImageAssets(worldDir: string, bucket: ImageAssetBucket): string[] {
  return listAssetsBySpec(worldDir, IMAGE_ASSET_SPECS[bucket]);
}

/** 保存世界包受控图片资产（avatars <= 2MB，icons <= 512KB；校验安全文件名/扩展名/魔数）。 */
export function saveWorldImageAsset(
  worldDir: string,
  bucket: ImageAssetBucket,
  filename: string,
  buffer: Buffer,
): { filename: string; size: number; mimeType: ImageAssetMime } {
  return saveAssetBySpec(worldDir, IMAGE_ASSET_SPECS[bucket], filename, buffer);
}

/** 保存受控图片资产到指定根目录（世界包或存档 run 根；同世界包口径校验安全文件名/扩展名/魔数/体积）。 */
export function saveImageAssetInDir(
  baseDir: string,
  bucket: ImageAssetBucket,
  filename: string,
  buffer: Buffer,
): { filename: string; size: number; mimeType: ImageAssetMime } {
  return saveAssetBySpec(baseDir, IMAGE_ASSET_SPECS[bucket], filename, buffer);
}

/** 读取指定根目录（世界包或存档 run 根）下受控图片资产二进制与 MIME 类型（不存在返回 null）。 */
export function readImageAssetInDir(
  baseDir: string,
  bucket: ImageAssetBucket,
  filename: string,
): { buffer: Buffer; mimeType: ImageAssetMime } | null {
  return readAssetBySpec(baseDir, IMAGE_ASSET_SPECS[bucket], filename);
}

/** 读取世界包受控图片资产二进制与 MIME 类型（不存在返回 null）。 */
export function readWorldImageAsset(
  worldDir: string,
  bucket: ImageAssetBucket,
  filename: string,
): { buffer: Buffer; mimeType: ImageAssetMime } | null {
  return readImageAssetInDir(worldDir, bucket, filename);
}

/** 删除世界包受控图片资产（不存在返回 false）。 */
export function deleteWorldImageAsset(
  worldDir: string,
  bucket: ImageAssetBucket,
  filename: string,
): boolean {
  return deleteAssetBySpec(worldDir, IMAGE_ASSET_SPECS[bucket], filename);
}

/** 将世界包内的合法 avatars/ 与 icons/ 资产拷贝到目标存档 run 根（缺失目录静默跳过）。 */
export function copyWorldImageAssetsToDir(worldDir: string, targetRunDir: string): void {
  for (const bucket of IMAGE_ASSET_BUCKETS) {
    const names = listWorldImageAssets(worldDir, bucket);
    if (names.length === 0) continue;
    const spec = IMAGE_ASSET_SPECS[bucket];
    const srcDir = path.join(worldDir, spec.dir);
    const dstDir = path.join(targetRunDir, spec.dir);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const filename of names) {
      const srcFile = path.join(srcDir, filename);
      const dstFile = path.join(dstDir, filename);
      fs.copyFileSync(srcFile, dstFile);
    }
  }
}

// ---------------------------------------------------------------------------
// 世界包纯前端界面目录（ui/ 及可选 ui/events.json；保留事件 creation 承载开局创角）
// ---------------------------------------------------------------------------

export const UI_DIR = "ui";
export const UI_ENTRY_FILE = "index.html";
export const UI_EVENTS_FILE = "events.json";
export const CREATION_EVENT_NAME = "creation";

export interface WorldUiEventEntry {
  event: string;
  entry: string; // 相对 ui/ 的正斜杠路径
  title?: string;
  mode?: UiEventMode;
  scope?: UiEventScope;
  npc?: UiEventNpcConfig;
  generators?: Record<string, UiEventGeneratorConfig>;
}

const UNSAFE_UI_EVENT_NAMES: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"]);

const UI_ASSET_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidUiEventName(name: string): boolean {
  if (name.length === 0 || name.trim() !== name) return false;
  if (UNSAFE_UI_EVENT_NAMES.has(name)) return false;
  if (name.includes("/") || name.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  return true;
}

/**
 * 校验并定位世界包子目录内的普通文件（含符号链接实路径防逃逸）。
 * 非法路径或符号链接越界抛 WorldRepositoryError("INVALID_WORLD_SET")；
 * 不存在或非普通文件返回 null。
 */
function resolveWorldSubdirFile(
  worldDir: string,
  subdir: string,
  relPath: string,
  label: string,
): { realFile: string; mimeType: string } | null {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径不能为空`);
  }
  if (/[\u0000-\u001f\u007f]/.test(relPath)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径含控制字符: ${JSON.stringify(relPath)}`);
  }
  if (relPath.includes("\\")) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径不得含反斜杠: ${JSON.stringify(relPath)}`);
  }
  if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径不得为绝对路径: ${JSON.stringify(relPath)}`);
  }
  const segments = relPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径越界或含非法段: ${JSON.stringify(relPath)}`);
  }
  if (segments.some((seg) => seg.includes(":"))) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径段含非法字符: ${JSON.stringify(relPath)}`);
  }

  const subdirRoot = path.resolve(worldDir, subdir);
  const candidate = path.resolve(subdirRoot, ...segments);
  if (candidate !== subdirRoot && !candidate.startsWith(subdirRoot + path.sep)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径越界: ${JSON.stringify(relPath)}`);
  }
  if (!fs.existsSync(candidate)) return null;
  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = fs.realpathSync(subdirRoot);
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
    throw new WorldRepositoryError("INVALID_WORLD_SET", `${label}路径越界（符号链接逃逸）: ${JSON.stringify(relPath)}`);
  }
  if (!fs.statSync(realCandidate).isFile()) return null;
  const ext = path.extname(candidate).toLowerCase();
  const mimeType = UI_ASSET_MIME_BY_EXT[ext] ?? "application/octet-stream";
  return { realFile: realCandidate, mimeType };
}

/**
 * 读取世界包统一界面目录（ui/）内的静态资源（支持多级子目录）。
 * 路径必须严格位于 ui/ 内：拒绝空路径、控制字符、反斜杠、绝对路径、`.`/`..`/空段与
 * 符号链接逃逸（越界抛 INVALID_WORLD_SET）；不存在或非普通文件返回 null。
 * MIME 按扩展名映射，未知扩展名回落 application/octet-stream。
 */
export function readWorldUiAsset(
  worldDir: string,
  relPath: string,
): { buffer: Buffer; mimeType: string } | null {
  const resolved = resolveWorldSubdirFile(worldDir, UI_DIR, relPath, "界面资源");
  if (resolved === null) return null;
  return { buffer: fs.readFileSync(resolved.realFile), mimeType: resolved.mimeType };
}

function normalizeUiEventTitle(raw: unknown, eventName: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new WorldRepositoryError(
      "INVALID_WORLD_SET",
      `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 title 必须是字符串`,
    );
  }
  const normalized = raw.trim().replace(/\s+/g, " ");
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * 列出世界包可用的前端界面事件映射（事件名 → 入口描述）：
 * 1) 显式清单 ui/events.json（优先）；
 * 2) 自动发现 ui/<name>/index.html（子目录优先）与 ui/<name>.html。
 */
export function listWorldUiEvents(worldDir: string): Record<string, WorldUiEventEntry> {
  const events: Record<string, WorldUiEventEntry> = {};
  const uiDir = path.join(worldDir, UI_DIR);
  const uiExists = fs.existsSync(uiDir) && fs.statSync(uiDir).isDirectory();

  if (uiExists) {
    // 1) 显式清单 ui/events.json
    const manifestResolved = resolveWorldSubdirFile(worldDir, UI_DIR, UI_EVENTS_FILE, "界面事件清单");
    if (manifestResolved !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(manifestResolved.realFile, "utf8")) as unknown;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new WorldRepositoryError("INVALID_WORLD_SET", `ui/${UI_EVENTS_FILE} JSON 解析失败: ${message}`);
      }
      if (!isPlainRecord(parsed)) {
        throw new WorldRepositoryError("INVALID_WORLD_SET", `ui/${UI_EVENTS_FILE} 顶层必须是普通对象`);
      }
      for (const [rawName, rawSpec] of Object.entries(parsed)) {
        const eventName = rawName.trim();
        if (
          !isValidUiEventName(eventName) ||
          rawName.includes("/") ||
          rawName.includes("\\") ||
          /[\u0000-\u001f\u007f]/.test(rawName)
        ) {
          throw new WorldRepositoryError("INVALID_WORLD_SET", `ui/${UI_EVENTS_FILE} 含非法事件名: ${JSON.stringify(rawName)}`);
        }
        if (Object.hasOwn(events, eventName)) {
          throw new WorldRepositoryError("INVALID_WORLD_SET", `ui/${UI_EVENTS_FILE} 含重复事件名: ${JSON.stringify(eventName)}`);
        }
        let entry: string;
        let title: string | undefined;
        let mode: UiEventMode | undefined;
        let scope: UiEventScope | undefined;
        let generators: Record<string, UiEventGeneratorConfig> | undefined;
        if (typeof rawSpec === "string") {
          entry = rawSpec;
        } else if (isPlainRecord(rawSpec)) {
          for (const key of Object.keys(rawSpec)) {
            if (
              key !== "entry" &&
              key !== "title" &&
              key !== "npc" &&
              key !== "mode" &&
              key !== "scope" &&
              key !== "generators"
            ) {
              throw new WorldRepositoryError(
                "INVALID_WORLD_SET",
                `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 含不支持字段: ${JSON.stringify(key)}`,
              );
            }
          }
          if (typeof rawSpec["entry"] !== "string") {
            throw new WorldRepositoryError(
              "INVALID_WORLD_SET",
              `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 entry 必须是字符串`,
            );
          }
          entry = rawSpec["entry"];
          title = normalizeUiEventTitle(rawSpec["title"], eventName);
          if (rawSpec["mode"] !== undefined) {
            const rawMode = rawSpec["mode"];
            if (typeof rawMode !== "string" || !(UI_EVENT_MODES as readonly string[]).includes(rawMode)) {
              throw new WorldRepositoryError(
                "INVALID_WORLD_SET",
                `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 mode 必须是 ${UI_EVENT_MODES.join(" / ")} 之一`,
              );
            }
            mode = rawMode as UiEventMode;
          }
          if (rawSpec["scope"] !== undefined) {
            const rawScope = rawSpec["scope"];
            if (typeof rawScope !== "string" || !(UI_EVENT_SCOPES as readonly string[]).includes(rawScope)) {
              throw new WorldRepositoryError(
                "INVALID_WORLD_SET",
                `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 scope 必须是 ${UI_EVENT_SCOPES.join(" / ")} 之一`,
              );
            }
            scope = rawScope as UiEventScope;
          }
          if (rawSpec["generators"] !== undefined) {
            try {
              generators = parseUiEventGenerators(rawSpec["generators"], eventName);
            } catch (err) {
              throw new WorldRepositoryError(
                "INVALID_WORLD_SET",
                `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 generators 配置非法: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
            }
          }
        } else {
          throw new WorldRepositoryError(
            "INVALID_WORLD_SET",
            `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 定义非法（仅支持字符串或 { entry, title?, mode?, scope?, npc?, generators? }）`,
          );
        }
        let npc: UiEventNpcConfig | undefined;
        if (isPlainRecord(rawSpec) && rawSpec["npc"] !== undefined) {
          try {
            npc = parseUiEventNpcConfig(rawSpec["npc"], eventName);
          } catch (err) {
            throw new WorldRepositoryError(
              "INVALID_WORLD_SET",
              `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的 npc 配置非法: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
        const entryResolved = resolveWorldSubdirFile(worldDir, UI_DIR, entry, "界面事件入口");
        if (entryResolved === null) {
          throw new WorldRepositoryError(
            "INVALID_WORLD_SET",
            `ui/${UI_EVENTS_FILE} 中事件 ${JSON.stringify(eventName)} 的入口文件不存在: ${JSON.stringify(entry)}`,
          );
        }
        const record: WorldUiEventEntry = { event: eventName, entry };
        if (title !== undefined) record.title = title;
        if (mode !== undefined) record.mode = mode;
        if (scope !== undefined) record.scope = scope;
        if (npc !== undefined) record.npc = npc;
        if (generators !== undefined) record.generators = generators;
        events[eventName] = record;
      }
    }

    // 2) 自动发现 ui/ 一级内容（子目录 index.html 优先于同名 <name>.html）
    const dirents = fs
      .readdirSync(uiDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      const name = dirent.name;
      if (name.startsWith(".") || !isValidUiEventName(name) || Object.hasOwn(events, name)) continue;
      const relEntry = `${name}/${UI_ENTRY_FILE}`;
      const resolved = resolveWorldSubdirFile(worldDir, UI_DIR, relEntry, "界面资源");
      if (resolved !== null) {
        events[name] = { event: name, entry: relEntry };
      }
    }
    for (const dirent of dirents) {
      if (!dirent.isFile()) continue;
      const filename = dirent.name;
      if (filename.startsWith(".") || !filename.endsWith(".html")) continue;
      const name = filename.slice(0, -".html".length);
      if (!isValidUiEventName(name) || Object.hasOwn(events, name)) continue;
      const resolved = resolveWorldSubdirFile(worldDir, UI_DIR, filename, "界面资源");
      if (resolved !== null) {
        events[name] = { event: name, entry: filename };
      }
    }
  }

  return events;
}

/** 解析保留事件 "creation" 对应的前端入口（来自 ui/）。 */
export function resolveWorldCreationEntry(worldDir: string): WorldUiEventEntry | null {
  const events = listWorldUiEvents(worldDir);
  return Object.hasOwn(events, CREATION_EVENT_NAME) ? (events[CREATION_EVENT_NAME] ?? null) : null;
}

// ---------------------------------------------------------------------------
// 开场白（可选 openings.json：多套开局叙事与配套初始事件）
// ---------------------------------------------------------------------------

export const OPENINGS_FILE = "openings.json";

/** 读世界包开场白数组（缺文件 → []；存在则解析并严格校验）。 */
export function readOpeningsFile(worldDir: string): OpeningGreeting[] {
  const file = path.join(worldDir, OPENINGS_FILE);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  return validateOpeningsPayload(parsed);
}

/** 写世界包开场白数组（严格校验后以格式化 JSON + LF 覆盖落盘）。 */
export function writeOpeningsFile(worldDir: string, openings: unknown): OpeningGreeting[] {
  const validated = validateOpeningsPayload(openings);
  fs.writeFileSync(path.join(worldDir, OPENINGS_FILE), JSON.stringify(validated, null, 2) + "\n", "utf8");
  return validated;
}

// ---------------------------------------------------------------------------
// 角色 manifest（结构校验在 server 路由层——schema 属 agents/character）
// ---------------------------------------------------------------------------

/** 角色 manifest 文件路径：C0 → player.json，其余 → characters/{id}.json。 */
export function characterManifestFile(worldDir: string, id: string): string {
  const safe = safeSegment(id);
  return safe === "C0" ? path.join(worldDir, "player.json") : path.join(worldDir, "characters", `${safe}.json`);
}

/** 列出全部角色 manifest（C0/player.json 在前；JSON 损坏 → 原生解析错误，HTTP 层 500）。 */
export function listCharacterManifests(worldDir: string): { id: string; manifest: unknown }[] {
  const dir = path.join(worldDir, "characters");
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort((a, b) => a.localeCompare(b))
    : [];
  const all = ["C0", ...files.map((file) => file.slice(0, -".json".length))];
  return all.map((id) => ({
    id,
    manifest: JSON.parse(fs.readFileSync(characterManifestFile(worldDir, id), "utf8")) as unknown,
  }));
}

const NON_PLAYER_CHARACTER_ID_RE = /^C[1-9]\d*$/;

/** 分配下一个可用的非主控角色 ID（至少 C1001）。 */
export function nextCharacterManifestId(worldDir: string): string {
  const dir = path.join(worldDir, "characters");
  let maxNum = 1000;
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      const m = /^C([1-9]\d*)\.json$/.exec(file);
      if (m) {
        const num = Number.parseInt(m[1]!, 10);
        if (Number.isSafeInteger(num) && num > maxNum) maxNum = num;
      }
    }
  }
  return `C${maxNum + 1}`;
}

/** 读单个角色 manifest（文件缺失 → CHARACTER_NOT_FOUND）。 */
export function readCharacterManifest(worldDir: string, id: string): unknown {
  const file = characterManifestFile(worldDir, id);
  if (!fs.existsSync(file)) {
    throw new WorldRepositoryError("CHARACTER_NOT_FOUND", `角色不存在: ${id}`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 写单个角色 manifest（调用方已完成结构校验）。 */
export function writeCharacterManifest(worldDir: string, id: string, manifest: unknown): void {
  fs.writeFileSync(characterManifestFile(worldDir, id), JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/** 新建非主控角色 manifest（拒绝 C0/非法 ID；已存在抛 CHARACTER_CONFLICT）。 */
export function createCharacterManifest(worldDir: string, id: string, manifest: unknown): void {
  if (typeof id !== "string" || !NON_PLAYER_CHARACTER_ID_RE.test(id)) {
    throw new WorldRepositoryError(
      "INVALID_CHARACTER_ID",
      `非法角色 ID: ${JSON.stringify(id)}（非主控角色必须匹配 C[1-9][0-9]*）`,
    );
  }
  const dir = path.join(worldDir, "characters");
  const file = path.join(dir, `${id}.json`);
  if (fs.existsSync(file)) {
    throw new WorldRepositoryError("CHARACTER_CONFLICT", `角色已存在: ${id}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/** 删除非主控角色 manifest（禁删 C0；非法 ID 400；不存在 404）。 */
export function deleteCharacterManifest(worldDir: string, id: string): void {
  if (id === "C0") {
    throw new WorldRepositoryError("INVALID_CHARACTER_ID", "主控角色 C0 不可删除");
  }
  if (typeof id !== "string" || !NON_PLAYER_CHARACTER_ID_RE.test(id)) {
    throw new WorldRepositoryError(
      "INVALID_CHARACTER_ID",
      `非法角色 ID: ${JSON.stringify(id)}（非主控角色必须匹配 C[1-9][0-9]*）`,
    );
  }
  const file = path.join(worldDir, "characters", `${id}.json`);
  if (!fs.existsSync(file)) {
    throw new WorldRepositoryError("CHARACTER_NOT_FOUND", `角色不存在: ${id}`);
  }
  fs.rmSync(file);
}

// ---------------------------------------------------------------------------
// 提示词模板文件（{packDir}/prompts/{object}.{function}.prompt.json；结构校验在 server 路由层）
// ---------------------------------------------------------------------------

/** 包内提示词目录：{worldDir}/prompts/（每包矩阵全量副本，无全局默认）。 */
export function packPromptsDir(worldDir: string): string {
  return path.join(worldDir, "prompts");
}

/** 读模板文件全文（缺失 → 原生 fs 错误，HTTP 层 500）。 */
export function readPromptFile(promptsDir: string, agent: string): string {
  return fs.readFileSync(path.join(promptsDir, `${safeSegment(agent)}.prompt.json`), "utf8");
}

/** 读包内占位符目录全文（prompts/placeholders.json；缺失 → 原生 fs 错误，HTTP 层 500）。 */
export function readPlaceholdersFile(promptsDir: string): string {
  return fs.readFileSync(path.join(promptsDir, "placeholders.json"), "utf8");
}

/** 写包内占位符目录（原样覆盖；调用方已完成结构 + 语义机检）。 */
export function writePlaceholdersFile(promptsDir: string, content: string): void {
  fs.writeFileSync(path.join(promptsDir, "placeholders.json"), content, "utf8");
}

/** 写模板文件（调用方已完成结构 + 占位符校验）。 */
export function writePromptFile(promptsDir: string, agent: string, content: string): void {
  fs.writeFileSync(path.join(promptsDir, `${safeSegment(agent)}.prompt.json`), content, "utf8");
}
