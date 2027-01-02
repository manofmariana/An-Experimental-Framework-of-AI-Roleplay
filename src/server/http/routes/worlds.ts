/**
 * world/worlds 域路由（世界设定集列表 + 世界三文件读写 + 变量体系文件读写）。
 * 文件 IO 在 resources/worldRepository；本层只做请求解析与校验收口。
 * PUT 生效规则：markStale 后下次 new_session 生效。
 * 变量体系端点：GET/PUT /api/world/vars-template、GET/PUT /api/world/vars-tags；
 * 缺文件 GET 回缺省空结构（EMPTY_VARS_TEMPLATE / EMPTY_VARS_TAGS），PUT 创建。
 * 能力注册表端点：GET/PUT /api/world/abilities，
 * 缺文件 GET 回空注册表，PUT 过 parseAbilitiesRegistry（失败 400 零落盘）。PUT 校验失败 400 零落盘：
 * vars-template 过 parseVarsTemplate（编译上下文 = 同包 effects.json 的数值规则注册表，
 * 缺文件按空注册表）；vars-tags 过 parseVarsTags 对拍同包模板。
 *
 * GET /api/framework（无需会话）：框架声明树的唯一 web 出处——两个变量根的框架字段
 * 原始声明形态（末端 {valueType, nullable?, required?, formula?} spec、数组内联元素结构，
 * 无编译闭包；只读求值投影节点不进下发）+ 逐路径存在性/修改权策略表。Web 编辑器用它
 * 取代本地手写声明镜像，保存载荷仍只含作者模板。
 */
import { z } from "zod";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { CharacterManifestSchema } from "../../../agents/character.js";
import { DEFAULT_WORLD_SET } from "../../../config.js";
import { SYSTEM_TAG_NAMES, TAG_CATEGORIES } from "../../../tags/registry.js";
import {
  DEFAULT_LOREBOOK_ID,
  MAX_AVATAR_ASSET_BYTES,
  MAX_ICON_ASSET_BYTES,
  MAX_MAP_ASSET_BYTES,
  createWorldSet,
  deleteLorebook,
  deleteMapAsset,
  deleteWorldImageAsset,
  deleteWorldSet,
  isWorldFileName,
  isWorldVarsFileName,
  listLorebookIds,
  listMapAssets,
  listWorldImageAssets,
  listWorldSets,
  listWorldUiEvents,
  readAbilitiesFile,
  readEffectsFile,
  readIncidentFile,
  readLorebook,
  readLorebooks,
  readMapAsset,
  readMapsFile,
  readOpeningsFile,
  readProgressionFile,
  readWorldCreationAsset,
  readWorldImageAsset,
  readWorldInstanceFile,
  readWorldUiAsset,
  readWorldVarsFile,
  readTriggersFile,
  renameLorebook,
  resolveWorldDir,
  resolveWorldCreationEntry,
  saveMapAsset,
  saveWorldImageAsset,
  validateLorebookPayload,
  validateOpeningsPayload,
  writeAbilitiesFile,
  writeEffectsFile,
  writeIncidentFile,
  writeLorebook,
  writeMapsFile,
  writeOpeningsFile,
  writeProgressionFile,
  writeTriggersFile,
  writeWorldFile,
  writeWorldInstanceFile,
  writeWorldVarsFile,
  type ImageAssetBucket,
  type WorldUiEventEntry,
} from "../../../resources/worldRepository.js";
import { compileIncidentConfig } from "../../../scheduler/incident.js";
import { ActionDefinitionSchema, compileWorldActions } from "../../../truth/actionsStore.js";
import { PROMPT_TEMPLATE_IDS, type PromptTemplateId } from "../../../truth/promptsStore.js";
import { EMPTY_ABILITIES_REGISTRY, parseAbilitiesRegistry, type AbilitiesRegistry } from "../../../vars/abilities.js";
import { parseEffectsRegistry, parseEffectsRegistryOrEmpty } from "../../../vars/effects.js";
import {
  EMPTY_MAPS_REGISTRY,
  MapBindingsSchema,
  findRegionOverlaps,
  parseMapsRegistry,
  scaffoldMapBindingsIntoTemplate,
} from "../../../vars/maps.js";
import {
  computeActorSpeed,
  planMapTravel,
  type MapEvalRoots,
  type TravelerEvalContext,
} from "../../../vars/mapTravel.js";
import { compileProgression } from "../../../vars/progression.js";
import {
  materializeRoutesDictionary,
  parseRoutesPutPayload,
  validateRoutesDictionary,
} from "../../../vars/routing.js";
import { parseTriggersRegistry } from "../../../vars/triggers.js";
import { CHARACTER_FIELD_POLICY, SYSTEM_CHAR_CHILDREN, type FieldPolicy } from "../../../vars/systemChar.js";
import {
  SYSTEM_WORLD_CHILDREN,
  WORLD_FIELD_POLICY,
  defaultWorldSystemInstance,
  readWorldClock,
} from "../../../vars/systemWorld.js";
import {
  EMPTY_VARS_TAGS,
  EMPTY_VARS_TEMPLATE,
  parseVarsTags,
  parseVarsTemplate,
  type DeclNode,
  type FormulaDecl,
  type VarsTemplate,
} from "../../../vars/template.js";
import { normalizeInstance } from "../../../vars/tree.js";
import { ApiError, validate } from "../errors.js";
import { parseJsonBody, readBinaryBody, readBody, requireStringField } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

/** vars-tags 文件顶层形状（world/character 两附加根；各根校验走 parseVarsTags 对拍模板）。 */
const VarsTagsFileSchema = z.object({ world: z.unknown(), character: z.unknown() }).strict();

const MapPreviewRoutePointSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
  })
  .strict();

const MapPreviewRouteBodySchema = z
  .object({
    mapId: z.string().min(1),
    from: MapPreviewRoutePointSchema,
    to: MapPreviewRoutePointSchema,
    registry: z.unknown().optional(),
  })
  .strict();

/** 新建世界包请求体（cloneFrom 缺省 = 新建最小合法空包骨架）。 */
const CreateWorldBodySchema = z
  .object({
    id: z.string().min(1),
    cloneFrom: z.string().min(1).optional(),
  })
  .strict();

export const BLANK_INCIDENT_CONFIG = {
  d: {
    method: "log_ratio",
    log_ratio: {
      expr: "kappa * ln((L_loc + c) / (L_geo + c))",
      consts: { kappa: 33, c: 10 },
    },
    absolute_diff: {
      expr: "L_loc - L_avg",
    },
  },
  f: {
    expr: "(base + amp * tanh((D - shift) / densityScale) ^ 2) * (floor + (1 - floor) * sigmoid((D - shift) / compressScale))",
    consts: { base: 0.3, amp: 0.7, shift: 3, densityScale: 24, floor: 0.4, compressScale: 8 },
  },
  g: {
    expr: "sigmoid(a * ln(T) - b)",
    consts: { a: 0.4205, b: 4.1531 },
  },
  p_hit: { expr: "f * g" },
  p_malign: { expr: "clamp(D + offset, 0, 100)", consts: { offset: 50 } },
  severity: {
    expr: "f * scale + offset + (2d20 - 2) - (d20 - 1)",
    consts: { scale: 50, offset: 10 },
  },
};

const BLANK_PLAYER_MANIFEST = {
  id: "C0",
  name: "主角",
  isPlayer: true,
  location: { name: "初始地点" },
  timer: 0,
  reaction: 0,
  level: { current: 1, upgraded: 1 },
  initial_memories: [],
  relations: [],
  vars: { attachtags: [] },
};

const BLANK_PROMPT_LABELS: Record<PromptTemplateId, string> = {
  "character.decision": "你是角色扮演世界中的正式角色，请根据当前情境做出合理决策并返回 JSON。",
  "character.upgrade": "你是角色扮演世界中的正式角色，请在给定候选中选择升级技能并返回 JSON。",
  "secondary.decision": "你是角色扮演世界中的次级单位，请根据当前情境做出简明决策并返回 JSON。",
  "skill.generate": "你是角色扮演世界中的技能生成器，请生成符合世界设定的候选技能并返回 JSON。",
  "gm.adjudication": "你是角色扮演世界的裁判（GM），请裁决当前行动的结果并返回 JSON。",
  "gm.incident": "你是角色扮演世界的裁判（GM），请生成一次符合当前处境的突发事件并返回 JSON。",
  "gm.create_character": "你是角色扮演世界的裁判（GM），请生成符合世界设定的新角色并返回 JSON。",
  "prose.render": "你是角色扮演世界的叙事者，请将本轮事件渲染为自然流畅的正文。",
};

/** 构造新建空包的最小合法文件集合（不含 tags.json；所有提示词模板不引用未声明占位符）。 */
export function buildBlankWorldFiles(): Record<string, string> {
  const files: Record<string, string> = {
    "vars-template.json": JSON.stringify(EMPTY_VARS_TEMPLATE, null, 2) + "\n",
    "vars-tags.json": JSON.stringify(EMPTY_VARS_TAGS, null, 2) + "\n",
    "lores/default.json": "[]\n",
    "incident.json": JSON.stringify(BLANK_INCIDENT_CONFIG, null, 2) + "\n",
    "player.json": JSON.stringify(BLANK_PLAYER_MANIFEST, null, 2) + "\n",
    "prompts/placeholders.json": "{}\n",
  };
  for (const id of PROMPT_TEMPLATE_IDS) {
    files[`prompts/${id}.prompt.json`] =
      JSON.stringify(
        {
          id,
          modules: [{ key: "system", role: "system", content: BLANK_PROMPT_LABELS[id] }],
        },
        null,
        2,
      ) + "\n";
  }
  return files;
}

// ---------------------------------------------------------------------------
// 框架声明原始形态（GET /api/framework 的下发序列化）
// ---------------------------------------------------------------------------

/** 原始声明节点（Web 声明树语法：末端字符串简写 / {valueType, nullable, required, formula} / {children} / {array:{children}} / {map:{children, keys?}}）。 */
type RawFrameworkDecl =
  | string
  | { valueType: string; nullable?: true; required?: true; formula?: unknown }
  | { children: Record<string, RawFrameworkDecl>; required?: true }
  | { array: { children: Record<string, RawFrameworkDecl> }; required?: true }
  | { map: { children: Record<string, RawFrameworkDecl>; keys?: readonly string[] }; required?: true };

/** 编译后的公式声明 → 原始 spec（binds/terms 回到声明语法；编译产物 matcher/compiled 不外泄）。 */
function rawFormulaOf(formula: FormulaDecl): unknown {
  if (formula.kind === "union") {
    return {
      op: "union",
      terms: formula.terms.map((term) => {
        if (term.kind === "attach") return { attach: [...term.paths] };
        if (term.kind === "ban") return { ban: [...term.paths] };
        return { sys: term.sys };
      }),
    };
  }
  if (formula.kind === "get_buffs") {
    return {
      op: "get_buffs",
      base: formula.buffs.base,
      sources: [...formula.buffs.sources],
      pattern: formula.buffs.pattern,
      ...(formula.buffs.target !== undefined ? { target: formula.buffs.target } : {}),
    };
  }
  if (formula.kind === "dice_sum") {
    const d = formula.diceSum;
    return {
      op: "dice_sum",
      paths: [...d.paths],
      ...(d.diceField !== undefined ? { dice_field: d.diceField } : {}),
      ...(d.abilityField !== undefined ? { ability_field: d.abilityField } : {}),
      ...(d.abilities !== undefined ? { abilities: [...d.abilities] } : {}),
      ...(d.filterField !== undefined ? { filter_field: d.filterField } : {}),
      ...(d.filterValue !== undefined ? { filter_value: d.filterValue } : {}),
      ...(d.includeUnscoped === false ? { include_unscoped: false } : {}),
    };
  }
  const binds: Record<string, unknown> = {};
  for (const [name, bind] of Object.entries(formula.binds)) {
    binds[name] =
      bind.kind === "path"
        ? bind.path
        : {
            scan: {
              source: [...bind.scan.sources],
              pattern: bind.scan.pattern,
              target: bind.scan.target,
              base: bind.scan.base,
              op: bind.scan.op,
            },
          };
  }
  return { expr: formula.expr, ...(Object.keys(binds).length > 0 ? { binds } : {}) };
}

/** 声明子树 → 原始形态（投影节点剔除；required 取自策略表的存在性）。 */
function rawDeclChildrenOf(
  children: Readonly<Record<string, DeclNode>>,
  basePath: string,
  policies: Readonly<Record<string, FieldPolicy>>,
): Record<string, RawFrameworkDecl> {
  const out: Record<string, RawFrameworkDecl> = {};
  for (const [key, child] of Object.entries(children)) {
    const rel = basePath === "" ? key : `${basePath}.${key}`;
    const raw = rawDeclOf(child, rel, policies);
    if (raw !== null) out[key] = raw;
  }
  return out;
}

function rawDeclOf(
  decl: DeclNode,
  relPath: string,
  policies: Readonly<Record<string, FieldPolicy>>,
): RawFrameworkDecl | null {
  if (decl.projectionOnly === true) return null;
  // required 优先取策略表；数组元素结构内的字段没有独立策略行（数组下标不参与查表），
  // 由元素类型声明自带的 required 标记补足（如 tools[].name/methods/list）。
  const required = policies[relPath]?.presence === "required" || decl.required === true;
  if (decl.kind === "terminal") {
    if (decl.formula === undefined && decl.nullable !== true && !required) return decl.valueType;
    return {
      valueType: decl.valueType,
      ...(decl.nullable === true ? { nullable: true as const } : {}),
      ...(required ? { required: true as const } : {}),
      ...(decl.formula !== undefined ? { formula: rawFormulaOf(decl.formula) } : {}),
    };
  }
  if (decl.kind === "array") {
    return {
      array: { children: rawDeclChildrenOf(decl.element.children, relPath, policies) },
      ...(required ? { required: true as const } : {}),
    };
  }
  if (decl.kind === "map") {
    return {
      map: {
        children: rawDeclChildrenOf(decl.element.children, relPath, policies),
        ...(decl.keys !== undefined ? { keys: [...decl.keys] } : {}),
      },
      ...(required ? { required: true as const } : {}),
    };
  }
  return {
    children: rawDeclChildrenOf(decl.children, relPath, policies),
    ...(required ? { required: true as const } : {}),
  };
}

/** 策略表副本（只出存在性/修改权两列）。 */
function policyOf(policies: Readonly<Record<string, FieldPolicy>>): Record<string, FieldPolicy> {
  const out: Record<string, FieldPolicy> = {};
  for (const [path, policy] of Object.entries(policies)) out[path] = { ...policy };
  return out;
}

// ---------------------------------------------------------------------------
// 包基线核心文件校验助手（world.json / effects.json / progression.json / incident.json）
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 解析图片上传请求（支持原始二进制 + ?filename=... 与 JSON { filename, dataBase64 } 双模式）。 */
async function parseImageUploadRequest(
  req: IncomingMessage,
  url: URL,
  maxBytes: number,
): Promise<{ filename: string; buffer: Buffer }> {
  const rawCt = String(req.headers["content-type"] ?? "").toLowerCase();
  const isBinary =
    rawCt.startsWith("image/png") ||
    rawCt.startsWith("image/jpeg") ||
    rawCt.startsWith("image/webp") ||
    rawCt.startsWith("application/octet-stream");

  if (isBinary) {
    const qName = url.searchParams.get("filename");
    if (qName === null || qName.length === 0) {
      throw new ApiError(400, "VALIDATION_ERROR", "二进制上传缺少查询参数 filename");
    }
    return { filename: qName, buffer: await readBinaryBody(req, maxBytes) };
  }

  const maxJsonBytes = Math.ceil((maxBytes * 4) / 3) + 64 * 1024;
  const jsonBuf = await readBinaryBody(req, maxJsonBytes);
  const body = parseJsonBody(jsonBuf.toString("utf8"));
  const filename = requireStringField(body, "filename");
  const rawBase64 = requireStringField(body, "dataBase64");
  const stripped = rawBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, "").replace(/\s+/g, "");
  if (stripped.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped) || stripped.length % 4 !== 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "dataBase64 不是有效的 Base64 数据");
  }
  return { filename, buffer: Buffer.from(stripped, "base64") };
}

function imageAssetRoutesForBucket(
  deps: ApiDeps,
  worldDirOfSet: (setId: string) => string,
  bucket: ImageAssetBucket,
  maxBytes: number,
  label: string,
): Route[] {
  const urlOf = (setId: string, filename: string): string =>
    `/api/worlds/${encodeURIComponent(setId)}/${bucket}/${encodeURIComponent(filename)}`;
  return [
    {
      method: "GET",
      pattern: `/api/worlds/:setId/${bucket}`,
      handler: ({ params }) => {
        const setId = params.setId!;
        const worldDir = worldDirOfSet(setId);
        return {
          assets: listWorldImageAssets(worldDir, bucket).map((filename) => ({
            filename,
            url: urlOf(setId, filename),
          })),
        };
      },
    },
    {
      method: "POST",
      pattern: `/api/worlds/:setId/${bucket}`,
      handler: async ({ req, url, params }) => {
        const setId = params.setId!;
        const worldDir = worldDirOfSet(setId);
        const { filename, buffer } = await parseImageUploadRequest(req, url, maxBytes);
        const saved = saveWorldImageAsset(worldDir, bucket, filename, buffer);
        deps.coordinator.markStale();
        return {
          asset: {
            ...saved,
            url: urlOf(setId, saved.filename),
          },
        };
      },
    },
    {
      method: "GET",
      pattern: `/api/worlds/:setId/${bucket}/:filename`,
      handler: ({ res, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const filename = params.filename!;
        const asset = readWorldImageAsset(worldDir, bucket, filename);
        if (asset === null) {
          throw new ApiError(404, "ASSET_NOT_FOUND", `${label}资产不存在: ${filename}`);
        }
        res.writeHead(200, {
          "Content-Type": asset.mimeType,
          "Content-Length": String(asset.buffer.length),
          "Cache-Control": "no-cache",
        });
        res.end(asset.buffer);
      },
    },
    {
      method: "DELETE",
      pattern: `/api/worlds/:setId/${bucket}/:filename`,
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const filename = params.filename!;
        if (!deleteWorldImageAsset(worldDir, bucket, filename)) {
          throw new ApiError(404, "ASSET_NOT_FOUND", `${label}资产不存在: ${filename}`);
        }
        deps.coordinator.markStale();
        return { ok: true, deleted: filename, note: `已删除${label}资产` };
      },
    },
  ];
}

/** 兼容 { <key>: payload } 包裹与直接顶层载荷。 */
function unwrapEnvelope(body: unknown, key: string): unknown {
  if (isPlainRecord(body) && Object.keys(body).length === 1 && Object.hasOwn(body, key)) {
    return body[key];
  }
  return body;
}

/** 递归解包末端外壳 { value, tags? }（仅用于动作定义 schema 校验，不改写落盘原对象）。 */
function unwrapTerminalShells(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => unwrapTerminalShells(item));
  if (!isPlainRecord(node)) return node;
  if (Object.hasOwn(node, "value")) {
    const keys = Object.keys(node);
    if (keys.every((k) => k === "value" || k === "tags" || k === "detags" || k === "formula")) {
      return unwrapTerminalShells(node["value"]);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = unwrapTerminalShells(v);
  }
  return out;
}

/** world.json 补齐系统分支（与 sessionFactory 同口径，仅用于校验，不改写落盘原对象）。 */
function withDefaultWorldSystem(raw: Record<string, unknown>): Record<string, unknown> {
  const defaults = defaultWorldSystemInstance();
  const out: Record<string, unknown> = { ...raw };
  for (const key of ["time", "directives", "incident"] as const) {
    const existing = raw[key];
    const defBranch = defaults[key] as Record<string, unknown>;
    if (existing === undefined) {
      out[key] = defBranch;
      continue;
    }
    if (isPlainRecord(existing)) {
      out[key] = { ...defBranch, ...existing };
    }
  }
  if (raw["routes"] === undefined) {
    out["routes"] = {};
  }
  return out;
}

/** 读取并编译同包 AbilitiesRegistry（缺文件返回 undefined）。 */
function loadPackAbilitiesOrUndefined(worldDir: string): AbilitiesRegistry | undefined {
  const rawAbilities = readAbilitiesFile(worldDir);
  return rawAbilities !== null ? parseAbilitiesRegistry(rawAbilities) : undefined;
}

/** 读取并编译同包 VarsTemplate（缺文件返回 EMPTY_VARS_TEMPLATE 编译产物）。 */
function loadPackTemplateOrEmpty(worldDir: string): VarsTemplate {
  const effects = parseEffectsRegistryOrEmpty(readEffectsFile(worldDir));
  const abilities = loadPackAbilitiesOrUndefined(worldDir);
  const rawTemplate = readWorldVarsFile(worldDir, "vars-template") ?? EMPTY_VARS_TEMPLATE;
  return parseVarsTemplate(rawTemplate, effects, abilities);
}

/** 校验 world.actions（支持标量或末端外壳；校验 ActionDefinitionSchema 与数组内 id/name 唯一）。 */
function validateWorldActions(rawActions: unknown): void {
  if (!Array.isArray(rawActions)) {
    throw new Error("world.actions 必须是数组");
  }
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (let i = 0; i < rawActions.length; i += 1) {
    const item = rawActions[i];
    if (!isPlainRecord(item)) {
      throw new Error(`world.actions[${i}] 必须是对象`);
    }
    if (Object.hasOwn(item, "ref") && item["ref"] !== undefined) {
      if (typeof item["ref"] !== "string") {
        throw new Error(`world.actions[${i}].ref 必须是字符串`);
      }
      continue;
    }
    if (Object.hasOwn(item, "active_when") && item["active_when"] !== undefined && typeof item["active_when"] !== "string") {
      throw new Error(`world.actions[${i}].active_when 必须是字符串`);
    }
    const stripped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item)) {
      if (key === "ref" || key === "active_when") continue;
      stripped[key] = unwrapTerminalShells(value);
    }
    const parsed = ActionDefinitionSchema.parse(stripped);
    if (parsed.id.trim() === "") {
      throw new Error(`world.actions[${i}].id 必须是非空字符串`);
    }
    if (parsed.name.trim() === "") {
      throw new Error(`world.actions[${i}].name 必须是非空字符串`);
    }
    if (seenIds.has(parsed.id)) {
      throw new Error(`world.actions[${i}].id 重复: ${parsed.id}`);
    }
    if (seenNames.has(parsed.name)) {
      throw new Error(`world.actions[${i}].name 重复: ${parsed.name}`);
    }
    seenIds.add(parsed.id);
    seenNames.add(parsed.name);
  }
}

/** 校验 world.json 顶层载荷（同包存在合法 vars-template 时进一步与 sessionFactory 同口径校验）。 */
function validateWorldInstance(raw: unknown, worldDir: string): Record<string, unknown> {
  if (!isPlainRecord(raw)) {
    throw new Error("world.json 顶层必须是普通对象");
  }
  if (Object.hasOwn(raw, "time") && raw["time"] !== undefined) {
    if (!isPlainRecord(raw["time"])) {
      throw new Error("world.time 必须是对象");
    }
    if (Object.hasOwn(raw["time"], "clock") && raw["time"]["clock"] !== undefined) {
      const clock = raw["time"]["clock"];
      const value = isPlainRecord(clock) && Object.hasOwn(clock, "value") ? clock["value"] : clock;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(
          `world.time.clock 必须是非负安全整数（收到 ${JSON.stringify(value ?? null)}）`,
        );
      }
    }
  }
  if (Object.hasOwn(raw, "actions") && raw["actions"] !== undefined) {
    validateWorldActions(raw["actions"]);
  }
  if (Object.hasOwn(raw, "routes") && raw["routes"] !== undefined) {
    validateRoutesDictionary(raw["routes"], "world.routes");
  }

  // 若同包存在合法 vars-template.json，按 sessionFactory 同口径执行归一化/时钟回读/公共动作编译
  let template: VarsTemplate | null = null;
  let abilities: AbilitiesRegistry | undefined;
  try {
    const rawTemplate = readWorldVarsFile(worldDir, "vars-template");
    if (rawTemplate !== null) {
      const effects = parseEffectsRegistryOrEmpty(readEffectsFile(worldDir));
      const rawAbilities = readAbilitiesFile(worldDir);
      abilities = rawAbilities !== null ? parseAbilitiesRegistry(rawAbilities) : undefined;
      template = parseVarsTemplate(rawTemplate, effects, abilities);
    }
  } catch {
    template = null;
  }

  if (template !== null) {
    const seeded = withDefaultWorldSystem(raw);
    const normalized = normalizeInstance(seeded, template.world, "world") as Record<string, unknown>;
    readWorldClock(normalized);
    if (Array.isArray(raw["actions"]) && raw["actions"].length > 0) {
      compileWorldActions(normalized, template, abilities);
    }
  }
  return raw;
}

export function worldRoutes(deps: ApiDeps): Route[] {
  const worldDirOf = (url: URL): string =>
    resolveWorldDir(deps.dirs.assetsDir, url.searchParams.get("set") ?? undefined, DEFAULT_WORLD_SET);
  const worldDirOfSet = (setId: string): string =>
    resolveWorldDir(deps.dirs.assetsDir, setId, DEFAULT_WORLD_SET);

  const uiEventEntryUrl = (setId: string, entry: WorldUiEventEntry): string => {
    const setUrl = encodeURIComponent(setId);
    if (entry.source === "ui") {
      const encodedPath = entry.entry.split("/").map(encodeURIComponent).join("/");
      return `/api/worlds/${setUrl}/ui/${encodedPath}`;
    }
    return `/api/worlds/${setUrl}/creation/${encodeURIComponent(entry.entry)}`;
  };

  /** 开局创角只读信息（世界包 player.json / vars-template.json 的 character 声明 / avatars / maps / creation 入口）。 */
  const creationInfoOf = (setId: string, worldDir: string): Record<string, unknown> => {
    const creationEntry = resolveWorldCreationEntry(worldDir);
    const hasCustomCreator = creationEntry !== null;
    const setUrl = encodeURIComponent(setId);

    let playerDefaults: unknown = null;
    const playerFile = path.join(worldDir, "player.json");
    if (fs.existsSync(playerFile)) {
      playerDefaults = CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(playerFile, "utf8")) as unknown);
    }

    let characterTemplate: unknown = null;
    try {
      const rawTemplate = readWorldVarsFile(worldDir, "vars-template");
      if (isPlainRecord(rawTemplate) && isPlainRecord(rawTemplate["character"])) {
        characterTemplate = rawTemplate["character"];
      }
    } catch {
      characterTemplate = null;
    }

    const avatars = listWorldImageAssets(worldDir, "avatars").map((filename) => ({
      filename,
      url: `/api/worlds/${setUrl}/avatars/${encodeURIComponent(filename)}`,
    }));

    let maps: Record<string, unknown> | null = null;
    const rawMaps = readMapsFile(worldDir);
    if (rawMaps !== null) {
      const registry = parseMapsRegistry(rawMaps);
      if (registry.maps.length > 0) {
        maps = {
          bindings: registry.bindings,
          maps: registry.maps.map((map) => ({
            ...map,
            backgroundUrl: map.background
              ? `/api/worlds/${setUrl}/map-assets/${encodeURIComponent(map.background)}`
              : null,
          })),
        };
      }
    }

    return {
      worldSetId: setId,
      hasCustomCreator,
      entryUrl: creationEntry !== null ? uiEventEntryUrl(setId, creationEntry) : null,
      protocol: creationEntry === null ? null : creationEntry.source === "ui" ? "ui" : "legacy_creation",
      title: creationEntry?.title ?? null,
      playerDefaults,
      characterTemplate,
      avatars,
      maps,
    };
  };
  return [
    {
      method: "GET",
      pattern: "/api/worlds/:setId/ui-events",
      handler: ({ params }) => {
        const setId = params.setId!;
        const rawEvents = listWorldUiEvents(worldDirOfSet(setId));
        const events: Record<string, WorldUiEventEntry & { entryUrl: string }> = {};
        for (const [name, entry] of Object.entries(rawEvents)) {
          events[name] = { ...entry, entryUrl: uiEventEntryUrl(setId, entry) };
        }
        return { worldSetId: setId, events };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/ui/*assetPath",
      handler: ({ res, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const assetPath = params.assetPath ?? "";
        const asset = readWorldUiAsset(worldDir, assetPath);
        if (asset === null) {
          throw new ApiError(404, "ASSET_NOT_FOUND", `界面资源不存在: ${assetPath}`);
        }
        res.writeHead(200, {
          "Content-Type": asset.mimeType,
          "Content-Length": String(asset.buffer.length),
          "Cache-Control": "no-cache",
        });
        res.end(asset.buffer);
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/creation-info",
      handler: ({ params }) => {
        const setId = params.setId!;
        return creationInfoOf(setId, worldDirOfSet(setId));
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/creation/info",
      handler: ({ params }) => {
        const setId = params.setId!;
        return creationInfoOf(setId, worldDirOfSet(setId));
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/creation/*assetPath",
      handler: ({ res, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const assetPath = params.assetPath ?? "";
        const asset = readWorldCreationAsset(worldDir, assetPath);
        if (asset === null) {
          throw new ApiError(404, "ASSET_NOT_FOUND", `创角资源不存在: ${assetPath}`);
        }
        res.writeHead(200, {
          "Content-Type": asset.mimeType,
          "Content-Length": String(asset.buffer.length),
          "Cache-Control": "no-cache",
        });
        res.end(asset.buffer);
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/openings",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        return { openings: readOpeningsFile(worldDir) };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/openings",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const rawOpenings = Array.isArray(body)
          ? body
          : typeof body === "object" && body !== null && "openings" in body
            ? (body as { openings: unknown }).openings
            : body;
        const validated = validate(() => validateOpeningsPayload(rawOpenings));
        const openings = writeOpeningsFile(worldDir, validated);
        deps.coordinator.markStale();
        return { ok: true, openings, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/triggers",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readTriggersFile(worldDir);
        // 合并内置只读核心触发器后的规范视图 + 原始配置；损坏/非法配置在解析处抛错 → 500
        const registry = parseTriggersRegistry(raw ?? []);
        return { triggers: registry.triggers, raw: raw ?? [] };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/triggers",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        // 严格解析失败或篡改内置只读分支 = 400 零落盘
        validate(() => parseTriggersRegistry(body));
        writeTriggersFile(worldDir, body);
        deps.coordinator.markStale();
        return { note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/routes",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const rawWorld = readWorldInstanceFile(worldDir);
        if (rawWorld === null) return { routes: {} };
        if (typeof rawWorld !== "object" || Array.isArray(rawWorld)) {
          throw new Error("world.json 顶层必须是对象");
        }
        const rawRoutes = (rawWorld as Record<string, unknown>)["routes"];
        return { routes: materializeRoutesDictionary(rawRoutes) };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/routes",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const routes = validate(() => parseRoutesPutPayload(body));
        const existingRaw = readWorldInstanceFile(worldDir);
        if (existingRaw !== null && (typeof existingRaw !== "object" || Array.isArray(existingRaw))) {
          throw new Error("world.json 顶层必须是对象");
        }
        const existing = existingRaw === null ? {} : (existingRaw as Record<string, unknown>);
        const nextWorld = { ...existing, routes };
        writeWorldInstanceFile(worldDir, nextWorld);
        deps.coordinator.markStale();
        return { ok: true, routes, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/world-instance",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readWorldInstanceFile(worldDir);
        return { exists: raw !== null, world: raw ?? { time: { clock: 0 } } };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/world-instance",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const worldObj = validate(() => validateWorldInstance(unwrapEnvelope(body, "world"), worldDir));
        writeWorldInstanceFile(worldDir, worldObj);
        deps.coordinator.markStale();
        return { ok: true, world: worldObj, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/effects",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readEffectsFile(worldDir);
        return { exists: raw !== null, effects: raw ?? { patterns: {} } };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/effects",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const effectsRaw = unwrapEnvelope(body, "effects");
        validate(() => parseEffectsRegistry(effectsRaw));
        writeEffectsFile(worldDir, effectsRaw);
        deps.coordinator.markStale();
        return { ok: true, effects: effectsRaw, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/progression",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readProgressionFile(worldDir);
        return { exists: raw !== null, progression: raw };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/progression",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const rawBody = await readBody(req);
        const body = parseJsonBody(rawBody);
        const progressionRaw = unwrapEnvelope(body, "progression");
        if (progressionRaw === null) {
          writeProgressionFile(worldDir, null);
          deps.coordinator.markStale();
          return { ok: true, progression: null, note: "已保存，已移除 progression.json（修改在新会话生效）" };
        }
        const template = loadPackTemplateOrEmpty(worldDir);
        validate(() => compileProgression(progressionRaw, template));
        writeProgressionFile(worldDir, progressionRaw);
        deps.coordinator.markStale();
        return { ok: true, progression: progressionRaw, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/incident",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readIncidentFile(worldDir);
        return { exists: raw !== null, incident: raw ?? BLANK_INCIDENT_CONFIG };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/incident",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const incidentRaw = unwrapEnvelope(body, "incident");
        validate(() => compileIncidentConfig(incidentRaw));
        writeIncidentFile(worldDir, incidentRaw);
        deps.coordinator.markStale();
        return { ok: true, incident: incidentRaw, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/maps",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const raw = readMapsFile(worldDir);
        const maps = raw !== null ? parseMapsRegistry(raw) : EMPTY_MAPS_REGISTRY;
        return { exists: raw !== null, maps, assets: listMapAssets(worldDir) };
      },
    },
    {
      method: "PUT",
      pattern: "/api/worlds/:setId/maps",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        // 注意：{ maps: [...] } 本身就是顶层 MapsRegistry 载荷；仅当 { maps: { ... } } 为对象包裹时解包
        const mapsRaw =
          isPlainRecord(body) &&
          Object.keys(body).length === 1 &&
          Object.hasOwn(body, "maps") &&
          isPlainRecord(body["maps"])
            ? body["maps"]
            : body;
        const abilities = loadPackAbilitiesOrUndefined(worldDir);
        const parsed = validate(() => parseMapsRegistry(mapsRaw, abilities));
        const overlapMessages: string[] = [];
        for (const map of parsed.maps) {
          const overlaps = findRegionOverlaps(map);
          if (overlaps.length === 0) continue;
          const seenPairs = new Set<string>();
          for (const ov of overlaps) {
            const pairKey = `${ov.regionAId}\u0000${ov.regionBId}`;
            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);
            overlapMessages.push(
              `非父子区域不得交叉：地图「${map.name || map.id}」中「${ov.regionAName || ov.regionAId}」与「${ov.regionBName || ov.regionBId}」存在重叠/交叉`,
            );
          }
        }
        if (overlapMessages.length > 0) {
          throw new ApiError(400, "VALIDATION_ERROR", overlapMessages.join("；"));
        }
        writeMapsFile(worldDir, parsed);
        deps.coordinator.markStale();
        return { ok: true, maps: parsed, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "POST",
      pattern: "/api/worlds/:setId/maps/preview-route",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const body = parseJsonBody(await readBody(req));
        const parsedBody = validate(() => MapPreviewRouteBodySchema.parse(body));
        const abilities = loadPackAbilitiesOrUndefined(worldDir);
        const registry = validate(() => {
          if (parsedBody.registry !== undefined) {
            return parseMapsRegistry(parsedBody.registry, abilities);
          }
          const raw = readMapsFile(worldDir);
          return raw !== null ? parseMapsRegistry(raw, abilities) : EMPTY_MAPS_REGISTRY;
        });
        const map = registry.maps.find((candidate) => candidate.id === parsedBody.mapId);
        if (map === undefined) {
          throw new ApiError(400, "VALIDATION_ERROR", `地图 "${parsedBody.mapId}" 不存在`);
        }

        const roots: MapEvalRoots = { world: {}, characters: {} };
        const traveler: TravelerEvalContext = {
          cid: "__editor_preview__",
          actorTree: {},
          abilities: [],
          readerScope: { tags: new Set<string>() },
        };
        let effectiveConfig = registry.travel;
        if (effectiveConfig !== undefined && effectiveConfig.speedExpr !== undefined) {
          let resolvedSpeed = effectiveConfig.baseSpeed;
          try {
            const evaluated = computeActorSpeed(effectiveConfig, roots, {});
            if (Number.isFinite(evaluated) && evaluated > 0) resolvedSpeed = evaluated;
          } catch {
            resolvedSpeed = effectiveConfig.baseSpeed;
          }
          const { speedExpr: _speedExpr, ...rest } = effectiveConfig;
          effectiveConfig = { ...rest, baseSpeed: resolvedSpeed };
        }

        const plan = planMapTravel({
          map,
          from: parsedBody.from,
          to: parsedBody.to,
          travelers: [traveler],
          roots,
          ...(effectiveConfig !== undefined ? { config: effectiveConfig } : {}),
        });
        const routingMode = map.routingMode ?? "straight";
        if (!plan.ok) {
          return {
            ok: false,
            mapId: map.id,
            routingMode,
            reason: plan.reason,
            ...(plan.blockedBy !== undefined ? { blockedBy: plan.blockedBy } : {}),
          };
        }
        const points: Array<{ x: number; y: number }> = [];
        if (plan.segments.length > 0) {
          for (let i = 0; i < plan.segments.length; i += 1) {
            const segment = plan.segments[i]!;
            if (i === 0) points.push({ x: segment.from.x, y: segment.from.y });
            points.push({ x: segment.to.x, y: segment.to.y });
          }
        } else if (parsedBody.from.x === parsedBody.to.x && parsedBody.from.y === parsedBody.to.y) {
          points.push({ x: parsedBody.from.x, y: parsedBody.from.y });
        } else {
          points.push({ x: parsedBody.from.x, y: parsedBody.from.y });
          points.push({ x: parsedBody.to.x, y: parsedBody.to.y });
        }
        return {
          ok: true,
          mapId: map.id,
          routingMode,
          points,
          totalDistance: plan.totalDistance,
          distanceUnit: plan.distanceUnit,
          speedUnit: plan.speedUnit,
          rawPixelDistance: plan.rawPixelDistance,
          speed: plan.speed,
          travelMinutes: plan.travelMinutes,
          segments: plan.segments,
          usedRoadIds: plan.usedRoadIds,
          passedRegionIds: plan.passedRegionIds,
        };
      },
    },
    {
      method: "POST",
      pattern: "/api/worlds/:setId/maps/scaffold-template",
      handler: async ({ req, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const rawBody = await readBody(req);
        const body = rawBody.trim().length === 0 ? {} : parseJsonBody(rawBody);
        const bindings = validate(() => {
          if (isPlainRecord(body) && Object.hasOwn(body, "bindings") && body["bindings"] !== undefined) {
            return MapBindingsSchema.parse(body["bindings"]);
          }
          const rawMaps = readMapsFile(worldDir);
          return (rawMaps !== null ? parseMapsRegistry(rawMaps) : EMPTY_MAPS_REGISTRY).bindings;
        });
        const rawTemplate = readWorldVarsFile(worldDir, "vars-template") ?? EMPTY_VARS_TEMPLATE;
        const nextTemplate = validate(() => {
          const scaffolded = scaffoldMapBindingsIntoTemplate(rawTemplate, bindings);
          const effects = parseEffectsRegistryOrEmpty(readEffectsFile(worldDir));
          const abilities = loadPackAbilitiesOrUndefined(worldDir);
          parseVarsTemplate(scaffolded, effects, abilities);
          return scaffolded;
        });
        writeWorldVarsFile(worldDir, "vars-template", nextTemplate);
        deps.coordinator.markStale();
        return {
          ok: true,
          template: nextTemplate,
          bindings,
          note: "已补齐地图绑定字段，修改在新会话生效",
        };
      },
    },
    {
      method: "POST",
      pattern: "/api/worlds/:setId/map-assets",
      handler: async ({ req, url, params }) => {
        const setId = params.setId!;
        const worldDir = worldDirOfSet(setId);
        const { filename, buffer } = await parseImageUploadRequest(req, url, MAX_MAP_ASSET_BYTES);
        const saved = saveMapAsset(worldDir, filename, buffer);
        deps.coordinator.markStale();
        return {
          asset: {
            ...saved,
            url: `/api/worlds/${encodeURIComponent(setId)}/map-assets/${encodeURIComponent(saved.filename)}`,
          },
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/worlds/:setId/map-assets/:filename",
      handler: ({ res, params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const filename = params.filename!;
        const asset = readMapAsset(worldDir, filename);
        if (asset === null) {
          throw new ApiError(404, "MAP_ASSET_NOT_FOUND", `底图资产不存在: ${filename}`);
        }
        res.writeHead(200, {
          "Content-Type": asset.mimeType,
          "Content-Length": String(asset.buffer.length),
          "Cache-Control": "no-cache",
        });
        res.end(asset.buffer);
      },
    },
    {
      method: "DELETE",
      pattern: "/api/worlds/:setId/map-assets/:filename",
      handler: ({ params }) => {
        const worldDir = worldDirOfSet(params.setId!);
        const filename = params.filename!;
        if (!deleteMapAsset(worldDir, filename)) {
          throw new ApiError(404, "MAP_ASSET_NOT_FOUND", `底图资产不存在: ${filename}`);
        }
        deps.coordinator.markStale();
        return { ok: true, deleted: filename, note: "已删除底图资产" };
      },
    },
    ...imageAssetRoutesForBucket(deps, worldDirOfSet, "avatars", MAX_AVATAR_ASSET_BYTES, "头像"),
    ...imageAssetRoutesForBucket(deps, worldDirOfSet, "icons", MAX_ICON_ASSET_BYTES, "图标"),
    {
      method: "GET",
      pattern: "/api/worlds",
      handler: () => ({ sets: listWorldSets(deps.dirs.assetsDir) }),
    },
    {
      method: "POST",
      pattern: "/api/worlds",
      handler: async ({ req }) => {
        const parsed = CreateWorldBodySchema.parse(parseJsonBody(await readBody(req)));
        if (parsed.cloneFrom !== undefined) {
          createWorldSet(deps.dirs.assetsDir, parsed.id, { cloneFrom: parsed.cloneFrom });
        } else {
          createWorldSet(deps.dirs.assetsDir, parsed.id, { files: buildBlankWorldFiles() });
        }
        deps.coordinator.markStale();
        return {
          id: parsed.id,
          sets: listWorldSets(deps.dirs.assetsDir),
          note: "已创建世界包",
        };
      },
    },
    {
      method: "DELETE",
      pattern: "/api/worlds/:setId",
      handler: ({ params }) => {
        const setId = params.setId!;
        deleteWorldSet(deps.dirs.assetsDir, setId);
        deps.coordinator.markStale();
        return {
          deleted: setId,
          sets: listWorldSets(deps.dirs.assetsDir),
          note: "已删除世界包",
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/framework",
      handler: () => ({
        character: rawDeclChildrenOf(SYSTEM_CHAR_CHILDREN, "", CHARACTER_FIELD_POLICY),
        world: rawDeclChildrenOf(SYSTEM_WORLD_CHILDREN, "", WORLD_FIELD_POLICY),
        policies: {
          character: policyOf(CHARACTER_FIELD_POLICY),
          world: policyOf(WORLD_FIELD_POLICY),
        },
        systemTags: [...SYSTEM_TAG_NAMES],
        tagCategories: [...TAG_CATEGORIES],
      }),
    },
    {
      method: "GET",
      pattern: "/api/world",
      handler: ({ url }) => {
        const worldDir = worldDirOf(url);
        const lorebooks = readLorebooks(worldDir);
        return {
          books: Object.keys(lorebooks),
          lorebooks,
          lorebook: lorebooks[DEFAULT_LOREBOOK_ID] ?? [],
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/world/lorebooks",
      handler: ({ url }) => {
        const worldDir = worldDirOf(url);
        return {
          books: listLorebookIds(worldDir),
          lorebooks: readLorebooks(worldDir),
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/world/lorebooks/:bookId",
      handler: ({ url, params }) => {
        const worldDir = worldDirOf(url);
        const bookId = params.bookId!;
        const entries = readLorebook(worldDir, bookId);
        if (entries === null) {
          throw new ApiError(404, "LOREBOOK_NOT_FOUND", `世界书不存在: ${bookId}`);
        }
        return { bookId, entries };
      },
    },
    {
      method: "PUT",
      pattern: "/api/world/lorebooks/:bookId",
      handler: async ({ req, url, params }) => {
        const worldDir = worldDirOf(url);
        const bookId = params.bookId!;
        const body = parseJsonBody(await readBody(req));
        const entries = validate(() => validateLorebookPayload(body));
        const sorted = writeLorebook(worldDir, bookId, entries);
        deps.coordinator.markStale();
        return { ok: true, bookId, entries: sorted, note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "DELETE",
      pattern: "/api/world/lorebooks/:bookId",
      handler: ({ url, params }) => {
        const worldDir = worldDirOf(url);
        const bookId = params.bookId!;
        if (!deleteLorebook(worldDir, bookId)) {
          throw new ApiError(404, "LOREBOOK_NOT_FOUND", `世界书不存在: ${bookId}`);
        }
        deps.coordinator.markStale();
        return { ok: true, bookId, note: "已删除，修改在新会话生效" };
      },
    },
    {
      method: "POST",
      pattern: "/api/world/lorebooks/:bookId/rename",
      handler: async ({ req, url, params }) => {
        const worldDir = worldDirOf(url);
        const fromId = params.bookId!;
        const body = parseJsonBody(await readBody(req));
        const toId = requireStringField(body, "toId");
        renameLorebook(worldDir, fromId, toId);
        deps.coordinator.markStale();
        return { ok: true, fromId, toId, note: "已重命名，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/world/abilities",
      handler: ({ url }) => readAbilitiesFile(worldDirOf(url)) ?? EMPTY_ABILITIES_REGISTRY,
    },
    {
      method: "PUT",
      pattern: "/api/world/abilities",
      handler: async ({ req, url }) => {
        const worldDir = worldDirOf(url);
        const body = parseJsonBody(await readBody(req));
        // 严格解析失败 = 400 零落盘（注册表引用未登记能力/未知通道键都在此拦截）
        validate(() => parseAbilitiesRegistry(body));
        writeAbilitiesFile(worldDir, body);
        deps.coordinator.markStale();
        return { note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/world/:name",
      handler: ({ url, params }) => {
        const name = params.name!;
        if (!isWorldVarsFileName(name)) {
          throw new ApiError(404, "UNKNOWN_ENDPOINT", `未知端点: GET /api/world/${name}`);
        }
        const raw = readWorldVarsFile(worldDirOf(url), name);
        return name === "vars-template" ? (raw ?? EMPTY_VARS_TEMPLATE) : (raw ?? EMPTY_VARS_TAGS);
      },
    },
    {
      method: "PUT",
      pattern: "/api/world/:name",
      handler: async ({ req, url, params }) => {
        const name = params.name!;
        if (!isWorldFileName(name) && !isWorldVarsFileName(name)) {
          throw new ApiError(404, "UNKNOWN_ENDPOINT", `未知端点: PUT /api/world/${name}`);
        }
        const worldDir = worldDirOf(url);
        const body = parseJsonBody(await readBody(req));
        if (name === "lorebook") {
          const entries = validate(() => validateLorebookPayload(body));
          writeLorebook(worldDir, DEFAULT_LOREBOOK_ID, entries);
        } else if (name === "vars-template") {
          // 同包数值规则/能力注册表 = scan 与 dice_sum 的编译上下文（缺文件 = 空；损坏 = 包损坏 500）
          const effects = parseEffectsRegistryOrEmpty(readEffectsFile(worldDir));
          const abilities = loadPackAbilitiesOrUndefined(worldDir);
          validate(() => parseVarsTemplate(body, effects, abilities));
          writeWorldVarsFile(worldDir, name, body);
        } else if (name === "vars-tags") {
          // 对拍同包 vars-template（缺文件按缺省空模板）；包内模板损坏 = 包损坏（500）
          const template = parseVarsTemplate(
            readWorldVarsFile(worldDir, "vars-template") ?? EMPTY_VARS_TEMPLATE,
            parseEffectsRegistryOrEmpty(readEffectsFile(worldDir)),
            loadPackAbilitiesOrUndefined(worldDir),
          );
          validate(() => {
            const file = VarsTagsFileSchema.parse(body);
            parseVarsTags(file.world, template.world);
            parseVarsTags(file.character, template.character);
          });
          writeWorldVarsFile(worldDir, name, body);
        } else if (isWorldFileName(name)) {
          writeWorldFile(worldDir, name, requireStringField(body, "content"));
        }
        deps.coordinator.markStale();
        return { note: "已保存，修改在新会话生效" };
      },
    },
  ];
}
