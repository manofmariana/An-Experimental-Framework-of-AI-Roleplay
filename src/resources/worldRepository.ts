/**
 * 世界设定集仓储。
 *
 * data/assets/{setId}/ 世界包：lores/{bookId}.json 多世界书（向后兼容旧单文件 lores.json）、
 * 突发公式配置（incident.json）、变量体系文件（tags.json 注册表只读 + vars-template.json / vars-tags.json 可写，
 * 缺文件读 → null 由路由层给缺省空结构）、数值规则注册表（effects.json，可选，缺文件 =
 * 空注册表）、能力注册表（abilities.json，可选，缺文件 = 空注册表）、触发器定义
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
import { safeSegment } from "../shared/safeSegment.js";
import {
  assertLorebookId,
  isValidLorebookId,
  LoreEntrySchema,
  sortLoreEntries,
  type LoreEntry,
} from "../types.js";

export { assertLorebookId, isValidLorebookId };

/** 仓储错误码（HTTP 映射：NOT_FOUND→404，INVALID_*→400，CONFLICT→409）。 */
export type WorldErrorCode =
  | "WORLD_SET_NOT_FOUND"
  | "INVALID_WORLD_SET"
  | "CHARACTER_NOT_FOUND"
  | "INVALID_LOREBOOK_ID"
  | "LOREBOOK_NOT_FOUND"
  | "LOREBOOK_CONFLICT";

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
  if (!/^[\w-]+$/.test(id)) {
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
// 变量体系文件（tags.json 注册表只读；vars-template.json / vars-tags.json 可写）
// ---------------------------------------------------------------------------

export const WORLD_VARS_FILES = {
  "vars-template": "vars-template.json",
  "vars-tags": "vars-tags.json",
  tags: "tags.json",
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
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith(".json")) : [];
  const all = ["C0", ...files.map((file) => file.slice(0, -".json".length))];
  return all.map((id) => ({
    id,
    manifest: JSON.parse(fs.readFileSync(characterManifestFile(worldDir, id), "utf8")) as unknown,
  }));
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
