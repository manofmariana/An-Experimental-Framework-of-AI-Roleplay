/**
 * sessions 域路由（runs 列表/回放产物/llm-recent/重命名/删除）。
 * 存档读写全部在 resources/runRepository（错误码由 HTTP 层映射：
 * RUN_NOT_FOUND/LEGACY_RUN_UNSUPPORTED→404、SESSION_ACTIVE→409、RUN_CORRUPT→500）。
 *
 * GET /api/sessions 在仓储列出的每条存档上补全所属世界设定集与「原生 / 已修改 / 原包缺失」
 * 判定（会话页按世界包分组并显示修改状态）：逐域对比档内副本与世界包基线。
 * 对比口径见 inspectRunPackStatus（纯辅助，留在本层——resources 不依赖 compile/truth）。
 */
import fs from "node:fs";
import path from "node:path";
import { readRecent } from "../../../llm/recent.js";
import { parsePlaceholders } from "../../../compile/placeholders.js";
import { parseStatusBarTemplate } from "../../../compile/statusBarTemplate.js";
import { loadTemplate } from "../../../compile/template.js";
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  deleteRun,
  listRuns,
  readRunArtifact,
  writeAlias,
  type RunArtifactKind,
  type RunInfo,
} from "../../../resources/runRepository.js";
import { readStatusBarFile } from "../../../resources/statusBarRepository.js";
import {
  packPromptsDir,
  readAbilitiesFile,
  readEffectsFile,
  readLorebooks,
  readPlaceholdersFile,
  readWorldVarsFile,
  resolveWorldDir,
} from "../../../resources/worldRepository.js";
import { safeSegment } from "../../../shared/safeSegment.js";
import { PROMPT_TEMPLATE_IDS } from "../../../truth/promptsStore.js";
import { ApiError } from "../errors.js";
import { parseJsonBody, readBody, requireStringField } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

const ARTIFACT_KINDS: readonly RunArtifactKind[] = ["events", "world", "characters", "archive", "lore", "sys", "prompts", "stats"];

// ---------------------------------------------------------------------------
// 存档 ↔ 世界包状态判定
// ---------------------------------------------------------------------------

/** 档内副本可被独立修改的域（对应会话页的修改状态显示）。 */
export type ModifiedDomain = "sys" | "prompts" | "lores" | "statusbar";

/** 存档相对世界包基线的状态：原生 / 已修改 / 原包缺失。 */
export interface RunPackStatus {
  packStatus: "native" | "modified" | "pack_missing";
  modifiedDomains: ModifiedDomain[];
}

/** 深度规范化：对象键按字典序重排（数组保序），供稳定 JSON 对比。 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = canonicalize(source[key]);
    return sorted;
  }
  return value;
}

/** 稳定的规范化 JSON（键序无关的逐字节对比口径）。 */
function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** 读 JSON 文件（缺失 → null；损坏抛出，由各域对比的捕错兜成「已修改」）。 */
function readJsonIfExists(file: string): unknown {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

/** 世界包进度配置原始形状（可选文件；缺文件 = null = 无升级机制）。 */
function readProgressionFile(worldDir: string): unknown {
  return readJsonIfExists(path.join(worldDir, "progression.json"));
}

/** 状态栏模板（缺文件 = 空 zones 模板；解析失败抛出，由调用方兜错）。 */
function readStatusBarTemplate(dir: string): unknown {
  const raw = readStatusBarFile(dir);
  return parseStatusBarTemplate(raw === null ? { zones: {} } : JSON.parse(raw));
}

/** lore 条目按确定性序（order 升序 + id 字典序）重排，供存档与世界包比对。 */
function sortLoreEntries(entries: unknown[]): unknown[] {
  const orderOf = (entry: unknown): number => {
    const order = (entry as { order?: { value?: unknown } } | null)?.order;
    return typeof order?.value === "number" && Number.isFinite(order.value) ? order.value : 0;
  };
  const idOf = (entry: unknown): string => {
    const id = (entry as { id?: { value?: unknown } } | null)?.id;
    return typeof id?.value === "string" ? id.value : "";
  };
  return [...entries].sort((a, b) => {
    const diff = orderOf(a) - orderOf(b);
    return diff !== 0 ? diff : idOf(a).localeCompare(idOf(b));
  });
}

/** sys 域：档内结构件 vs 世界包变量体系文件（含可选数值规则/能力注册表/进度配置）。 */
function sysMatchesPack(worldDir: string, sys: Record<string, unknown>): boolean {
  try {
    return (
      sameJson(sys["tagRegistry"], readWorldVarsFile(worldDir, "tags")) &&
      sameJson(sys["varsTemplate"], readWorldVarsFile(worldDir, "vars-template")) &&
      sameJson(sys["varsTags"], readWorldVarsFile(worldDir, "vars-tags")) &&
      sameJson(sys["effectsRegistry"], readEffectsFile(worldDir) ?? { patterns: {} }) &&
      sameJson(sys["abilitiesRegistry"], readAbilitiesFile(worldDir) ?? { abilities: {}, channels: {} }) &&
      sameJson(sys["progression"], readProgressionFile(worldDir))
    );
  } catch {
    return false;
  }
}

/** prompts 域：档内全量模板 + 占位符目录 vs 世界包 prompts/（两侧同走 parsePlaceholders 规范化）。 */
function promptsMatchesPack(worldDir: string, prompts: Record<string, unknown>): boolean {
  try {
    const dir = packPromptsDir(worldDir);
    const packCatalog = parsePlaceholders(JSON.parse(readPlaceholdersFile(dir)) as unknown);
    const archiveCatalog = parsePlaceholders(prompts["placeholders"]);
    if (!sameJson(archiveCatalog, packCatalog)) return false;
    const templates = prompts["templates"] as Record<string, unknown> | undefined;
    if (templates === undefined) return false;
    const keys = Object.keys(packCatalog);
    return PROMPT_TEMPLATE_IDS.every((id) => sameJson(templates[id], loadTemplate(id, keys, dir)));
  } catch {
    return false;
  }
}

/** lores 域：档内多世界书字典 vs 世界包世界书字典（每本书按确定性序重排后比较）。 */
function loresMatchesPack(worldDir: string, lore: Record<string, unknown>): boolean {
  try {
    const archiveBooks = lore["books"];
    if (typeof archiveBooks !== "object" || archiveBooks === null || Array.isArray(archiveBooks)) return false;
    const packBooks = readLorebooks(worldDir);
    const archiveObj = archiveBooks as Record<string, unknown>;
    const archiveIds = Object.keys(archiveObj).sort((a, b) => a.localeCompare(b));
    const packIds = Object.keys(packBooks).sort((a, b) => a.localeCompare(b));
    if (!sameJson(archiveIds, packIds)) return false;
    return packIds.every((bookId) => {
      const aEntries = archiveObj[bookId];
      const pEntries = packBooks[bookId];
      if (!Array.isArray(aEntries) || !Array.isArray(pEntries)) return false;
      return sameJson(sortLoreEntries(aEntries), sortLoreEntries(pEntries));
    });
  } catch {
    return false;
  }
}

/** statusbar 域：档内副本 vs 世界包基线（两侧同一缺省口径）。 */
function statusBarMatchesPack(saveDir: string, worldDir: string, runId: string): boolean {
  try {
    return sameJson(readStatusBarTemplate(path.join(saveDir, runId)), readStatusBarTemplate(worldDir));
  } catch {
    return false;
  }
}

/**
 * 判定存档相对其世界包的状态。
 * 原包缺失（目录不存在/名非法）→ pack_missing；旧版平铺档或产物不可读 → 无法证明原生，
 * 按已修改呈现且不阻断列表；其余逐域比较，任一域不同即 modified。
 */
export function inspectRunPackStatus(saveDir: string, assetsDir: string, run: RunInfo): RunPackStatus {
  const worldSetId = run.worldSetId ?? DEFAULT_WORLD_SET;
  let worldDir: string;
  try {
    worldDir = resolveWorldDir(assetsDir, worldSetId, DEFAULT_WORLD_SET);
  } catch {
    return { packStatus: "pack_missing", modifiedDomains: [] };
  }

  let sys: Record<string, unknown>;
  let prompts: Record<string, unknown>;
  let lore: Record<string, unknown>;
  try {
    sys = readRunArtifact(saveDir, run.id, "sys") as Record<string, unknown>;
    prompts = readRunArtifact(saveDir, run.id, "prompts") as Record<string, unknown>;
    lore = readRunArtifact(saveDir, run.id, "lore") as Record<string, unknown>;
  } catch {
    // 旧版平铺档（LEGACY_RUN_UNSUPPORTED）/产物缺失/损坏：不能证明原生
    return { packStatus: "modified", modifiedDomains: [] };
  }

  const modifiedDomains: ModifiedDomain[] = [];
  if (!sysMatchesPack(worldDir, sys)) modifiedDomains.push("sys");
  if (!promptsMatchesPack(worldDir, prompts)) modifiedDomains.push("prompts");
  if (!loresMatchesPack(worldDir, lore)) modifiedDomains.push("lores");
  if (!statusBarMatchesPack(saveDir, worldDir, run.id)) modifiedDomains.push("statusbar");
  return { packStatus: modifiedDomains.length === 0 ? "native" : "modified", modifiedDomains };
}

export function sessionRoutes(deps: ApiDeps): Route[] {
  const saveDir = deps.dirs.saveDir;
  return [
    {
      method: "GET",
      pattern: "/api/sessions",
      handler: () => ({
        active: deps.coordinator.currentRunId,
        runs: listRuns(saveDir).map((run) => ({
          ...run,
          worldSetId: run.worldSetId ?? DEFAULT_WORLD_SET,
          ...inspectRunPackStatus(saveDir, deps.dirs.assetsDir, run),
        })),
      }),
    },
    {
      // GET /api/sessions/{id}/llm-recent/{agentSlug}（最近 5 轮滚动窗；超出 = 已轮换出窗）
      method: "GET",
      pattern: "/api/sessions/:id/llm-recent/:slug",
      handler: ({ params }) => {
        const id = safeSegment(params.id!);
        const slug = safeSegment(params.slug!);
        return readRecent(id, slug, path.join(saveDir, id));
      },
    },
    {
      // POST /api/sessions/{id}/rename {alias}
      method: "POST",
      pattern: "/api/sessions/:id/rename",
      handler: async ({ req, params }) => {
        const alias = requireStringField(parseJsonBody(await readBody(req)), "alias");
        writeAlias(saveDir, params.id!, alias);
        return {};
      },
    },
    {
      method: "GET",
      pattern: "/api/sessions/:id/:kind",
      handler: ({ params }) => {
        const kind = params.kind!;
        if (!(ARTIFACT_KINDS as readonly string[]).includes(kind)) {
          throw new ApiError(400, "VALIDATION_ERROR", `未知会话产物: ${kind}`);
        }
        return readRunArtifact(saveDir, params.id!, kind as RunArtifactKind);
      },
    },
    {
      // DELETE /api/sessions/{id}：活跃会话先卸载再删目录（LLM 在途 → 409 SESSION_BUSY）；
      // 非活跃会话沿用仓储默认拒删活跃闸（activeRunId 传入）
      method: "DELETE",
      pattern: "/api/sessions/:id",
      handler: ({ params }) => {
        const id = safeSegment(params.id!);
        const isActive = id === deps.coordinator.currentRunId;
        if (!isActive) {
          deleteRun(saveDir, id, deps.coordinator.currentRunId);
          return { unloaded: false };
        }
        deps.coordinator.unloadActiveSession();
        deleteRun(saveDir, id, null, { allowActive: true });
        return { unloaded: true };
      },
    },
  ];
}
