/**
 * characters 域路由（角色 manifest 列表/读取/新建/写入/删除）。
 * 文件 IO 在 resources/worldRepository；结构校验（CharacterManifestSchema 属 agents 层，
 * ActionDefinitionSchema 属 truth/actionsStore）留在本路由层。写/删生效规则：markStale 后下次 new_session 生效。
 */
import { CharacterManifestSchema } from "../../../agents/character.js";
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  WorldRepositoryError,
  createCharacterManifest,
  deleteCharacterManifest,
  listCharacterManifests,
  nextCharacterManifestId,
  readCharacterManifest,
  resolveWorldDir,
  writeCharacterManifest,
} from "../../../resources/worldRepository.js";
import { ActionDefinitionSchema } from "../../../truth/actionsStore.js";
import { validateRoutesDictionary } from "../../../vars/routing.js";
import { validate } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

const NON_PLAYER_CHARACTER_ID_RE = /^C[1-9]\d*$/;

/** 校验 manifest.vars.actions（存在时必须为数组、每项符合 ActionDefinitionSchema 且 id/name 唯一）。 */
function validatePrivateActions(rawActions: unknown): unknown[] {
  if (!Array.isArray(rawActions)) {
    throw new Error("manifest.vars.actions 必须是数组");
  }
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  return rawActions.map((item, index) => {
    const parsed = ActionDefinitionSchema.parse(item);
    if (seenIds.has(parsed.id)) {
      throw new Error(`manifest.vars.actions[${index}].id 重复: ${parsed.id}`);
    }
    if (seenNames.has(parsed.name)) {
      throw new Error(`manifest.vars.actions[${index}].name 重复: ${parsed.name}`);
    }
    seenIds.add(parsed.id);
    seenNames.add(parsed.name);
    return parsed;
  });
}

/** 校验 manifest 并与路径 id 对拍（C0 唯一 isPlayer），存在 routes / vars.actions 时逐条校验。 */
export function validateCharacterManifestForPath(id: string, raw: unknown) {
  const manifest = CharacterManifestSchema.parse(raw);
  if (manifest.id !== id) throw new Error(`manifest.id（${manifest.id}）与路径 id（${id}）不一致`);
  if (id === "C0" && !manifest.isPlayer) throw new Error("C0 必须标记 isPlayer=true");
  if (id !== "C0" && manifest.isPlayer) throw new Error(`只有 C0 可以标记 isPlayer=true: ${id}`);
  let nextManifest = manifest;
  if (manifest.routes !== undefined) {
    const normalizedRoutes = validateRoutesDictionary(manifest.routes, "manifest.routes");
    nextManifest = { ...nextManifest, routes: normalizedRoutes };
  }
  if (Object.hasOwn(manifest.vars, "actions") && manifest.vars["actions"] !== undefined) {
    const validatedActions = validatePrivateActions(manifest.vars["actions"]);
    nextManifest = { ...nextManifest, vars: { ...manifest.vars, actions: validatedActions } };
  }
  return nextManifest;
}

export function characterRoutes(deps: ApiDeps): Route[] {
  const worldDirOf = (url: URL): string =>
    resolveWorldDir(deps.dirs.assetsDir, url.searchParams.get("set") ?? undefined, DEFAULT_WORLD_SET);
  return [
    {
      method: "GET",
      pattern: "/api/characters",
      handler: ({ url }) => listCharacterManifests(worldDirOf(url)),
    },
    {
      method: "POST",
      pattern: "/api/characters",
      handler: async ({ req, url }) => {
        const worldDir = worldDirOf(url);
        const body = parseJsonBody(await readBody(req));
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
          throw new WorldRepositoryError("INVALID_CHARACTER_ID", "新建角色请求体必须是 JSON 对象");
        }
        const rawObj = body as Record<string, unknown>;
        const rawId = rawObj["id"];
        let id: string;
        if (rawId === undefined || rawId === "") {
          id = nextCharacterManifestId(worldDir);
        } else if (typeof rawId === "string" && rawId !== "C0" && NON_PLAYER_CHARACTER_ID_RE.test(rawId)) {
          id = rawId;
        } else {
          throw new WorldRepositoryError(
            "INVALID_CHARACTER_ID",
            `非法角色 ID: ${JSON.stringify(rawId)}（新建角色不能为 C0，且须匹配 C[1-9][0-9]*）`,
          );
        }
        const candidate = { ...rawObj, id };
        const manifest = validate(() => validateCharacterManifestForPath(id, candidate));
        createCharacterManifest(worldDir, id, manifest);
        deps.coordinator.markStale();
        return { id, manifest, note: "已创建角色，修改在新会话生效" };
      },
    },
    {
      method: "GET",
      pattern: "/api/characters/:id",
      handler: ({ url, params }) => readCharacterManifest(worldDirOf(url), params.id!),
    },
    {
      method: "PUT",
      pattern: "/api/characters/:id",
      handler: async ({ req, url, params }) => {
        const id = params.id!;
        const body = parseJsonBody(await readBody(req));
        const manifest = validate(() => validateCharacterManifestForPath(id, body));
        writeCharacterManifest(worldDirOf(url), id, manifest);
        deps.coordinator.markStale();
        return { note: "已保存，修改在新会话生效" };
      },
    },
    {
      method: "DELETE",
      pattern: "/api/characters/:id",
      handler: ({ url, params }) => {
        const id = params.id!;
        deleteCharacterManifest(worldDirOf(url), id);
        deps.coordinator.markStale();
        return { deleted: id, note: "已删除角色，修改在新会话生效" };
      },
    },
  ];
}
