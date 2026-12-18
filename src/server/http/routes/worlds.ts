/**
 * world/worlds 域路由（世界设定集列表 + 世界三文件读写 + 变量体系文件读写）。
 * 文件 IO 在 resources/worldRepository；本层只做请求解析与校验收口。
 * PUT 生效规则：markStale 后下次 new_session 生效。
 * 变量体系端点：GET/PUT /api/world/vars-template、GET/PUT /api/world/vars-tags、
 * GET /api/world/tags（注册表只读）；缺文件 GET 回缺省空结构（EMPTY_VARS_TEMPLATE /
 * EMPTY_VARS_TAGS / 空注册表），PUT 创建。能力注册表端点：GET/PUT /api/world/abilities，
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
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  DEFAULT_LOREBOOK_ID,
  deleteLorebook,
  isWorldFileName,
  isWorldVarsFileName,
  listLorebookIds,
  listWorldSets,
  readAbilitiesFile,
  readEffectsFile,
  readLorebook,
  readLorebooks,
  readWorldInstanceFile,
  readWorldVarsFile,
  readTriggersFile,
  renameLorebook,
  resolveWorldDir,
  validateLorebookPayload,
  writeAbilitiesFile,
  writeLorebook,
  writeTriggersFile,
  writeWorldFile,
  writeWorldInstanceFile,
  writeWorldVarsFile,
} from "../../../resources/worldRepository.js";
import { EMPTY_ABILITIES_REGISTRY, parseAbilitiesRegistry } from "../../../vars/abilities.js";
import { parseEffectsRegistryOrEmpty } from "../../../vars/effects.js";
import { materializeRoutesDictionary, parseRoutesPutPayload } from "../../../vars/routing.js";
import { parseTriggersRegistry } from "../../../vars/triggers.js";
import { CHARACTER_FIELD_POLICY, SYSTEM_CHAR_CHILDREN, type FieldPolicy } from "../../../vars/systemChar.js";
import { SYSTEM_WORLD_CHILDREN, WORLD_FIELD_POLICY } from "../../../vars/systemWorld.js";
import {
  EMPTY_VARS_TAGS,
  EMPTY_VARS_TEMPLATE,
  parseVarsTags,
  parseVarsTemplate,
  type DeclNode,
  type FormulaDecl,
} from "../../../vars/template.js";
import { ApiError, validate } from "../errors.js";
import { parseJsonBody, readBody, requireStringField } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

/** vars-tags 文件顶层形状（world/character 两附加根；各根校验走 parseVarsTags 对拍模板）。 */
const VarsTagsFileSchema = z.object({ world: z.unknown(), character: z.unknown() }).strict();

// ---------------------------------------------------------------------------
// 框架声明原始形态（GET /api/framework 的下发序列化）
// ---------------------------------------------------------------------------

/** 原始声明节点（Web 声明树语法：末端字符串简写 / {valueType, nullable, required, formula} / {children} / {array:{children}}）。 */
type RawFrameworkDecl =
  | string
  | { valueType: string; nullable?: true; required?: true; formula?: unknown }
  | { children: Record<string, RawFrameworkDecl>; required?: true }
  | { array: { children: Record<string, RawFrameworkDecl> }; required?: true };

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
  // 框架声明树（系统分支常量）不含键值映射节点：映射只出现在作者模板，经模板文件下发
  if (decl.kind === "map") return null;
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

export function worldRoutes(deps: ApiDeps): Route[] {
  const worldDirOf = (url: URL): string =>
    resolveWorldDir(deps.dirs.assetsDir, url.searchParams.get("set") ?? undefined, DEFAULT_WORLD_SET);
  const worldDirOfSet = (setId: string): string =>
    resolveWorldDir(deps.dirs.assetsDir, setId, DEFAULT_WORLD_SET);
  return [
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
      pattern: "/api/worlds",
      handler: () => ({ sets: listWorldSets(deps.dirs.assetsDir) }),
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
        if (name === "vars-template") return raw ?? EMPTY_VARS_TEMPLATE;
        if (name === "vars-tags") return raw ?? EMPTY_VARS_TAGS;
        return raw ?? {}; // tags.json 注册表（只读；缺文件 = 空注册表）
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
        if (name === "tags") {
          throw new ApiError(404, "UNKNOWN_ENDPOINT", `未知端点: PUT /api/world/${name}`);
        }
        const worldDir = worldDirOf(url);
        const body = parseJsonBody(await readBody(req));
        if (name === "lorebook") {
          const entries = validate(() => validateLorebookPayload(body));
          writeLorebook(worldDir, DEFAULT_LOREBOOK_ID, entries);
        } else if (name === "vars-template") {
          // 同包数值规则注册表 = scan 绑定的编译上下文（缺文件 = 空注册表；损坏 = 包损坏 500）
          const effects = parseEffectsRegistryOrEmpty(readEffectsFile(worldDir));
          validate(() => parseVarsTemplate(body, effects));
          writeWorldVarsFile(worldDir, name, body);
        } else if (name === "vars-tags") {
          // 对拍同包 vars-template（缺文件按缺省空模板）；包内模板损坏 = 包损坏（500）
          const template = parseVarsTemplate(
            readWorldVarsFile(worldDir, "vars-template") ?? EMPTY_VARS_TEMPLATE,
            parseEffectsRegistryOrEmpty(readEffectsFile(worldDir)),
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
