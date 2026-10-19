/**
 * actions 域路由（自定义动作定义读写）。
 * 双模式（与 prompts 同判据）：有活跃会话 → GET 读档内副本（actions 段 = 动作定义、visible =
 * 世界目录按玩家 TAG/condition 过滤后的动作 id；PUT 按档内变量模板校验后经 SessionCoordinator
 * 直编命令入队 + CommitExecutor 落盘，立即生效）；无活跃会话 → 读写世界包基线（?set= 定位包，
 * 缺省 DEFAULT_WORLD_SET，包不存在 → WORLD_SET_NOT_FOUND 404；缺 actions.json = 空动作表；
 * visible = 全部定义 id；包内文件 IO 在 resources/worldRepository，保存后 markStale 新会话生效）。
 *
 * 目录（world.actions）由世界变量树维护，编辑器只编辑机械定义；加载期/整代提交时做
 * 目录 × 定义的 id 集合交叉校验（truth/actionCatalog）。
 *
 * 校验：整份 {actions: {actionId: 定义}} 交 parseActionsFile（形状闸 + 公式编译/闭包 +
 * 绝对真值路径口径），失败 400 零落盘。GET 包基线只过形状闸（不依赖变量模板）。
 * 成功应答 NOTE 区分模式（档内「已保存」/ 包基线「已保存，新会话生效」）。
 */
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  readActionsFile,
  readEffectsFile,
  readWorldVarsFile,
  resolveWorldDir,
  writeActionsFile,
} from "../../../resources/worldRepository.js";
import {
  ActionsFileSchema,
  emptyActionsFile,
  parseActionsFile,
  type ActionDefinition,
} from "../../../truth/actionsStore.js";
import { parseSys } from "../../../truth/sysStore.js";
import { parseEffectsRegistryOrEmpty } from "../../../vars/effects.js";
import { parseVarsTemplate, type VarsTemplate } from "../../../vars/template.js";
import { ApiError, toApiError, validate } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

/** 包基线 GET：动作表（缺文件 = 空表；形状非法 = 400）。 */
export function readPackActions(worldDir: string): Record<string, ActionDefinition> {
  return ActionsFileSchema.parse(readActionsFile(worldDir) ?? emptyActionsFile()).actions;
}

/**
 * 包基线动作校验模板：同包 vars-template + effects 注册表（缺文件 = 包损坏）。
 * 与装配口径一致（sessionFactory 用同一对文件解析档内模板）。
 */
export function packActionsTemplate(worldDir: string): VarsTemplate {
  const templateRaw = readWorldVarsFile(worldDir, "vars-template");
  if (templateRaw === null) {
    throw new Error(`世界设定集缺少变量体系文件（vars-template.json）: ${worldDir}`);
  }
  return parseVarsTemplate(templateRaw, parseEffectsRegistryOrEmpty(readEffectsFile(worldDir)));
}

/** 档内动作校验模板：活跃会话 sys 根的已解析模板（无会话 = 500 防御）。 */
function activeActionsTemplate(deps: ApiDeps): VarsTemplate {
  const sysData = deps.coordinator.activeSys();
  if (sysData === null) throw new ApiError(500, "INTERNAL_ERROR", "会话状态不可用");
  return parseSys(sysData).template;
}

export function actionRoutes(deps: ApiDeps): Route[] {
  return [
    {
      method: "GET",
      pattern: "/api/actions",
      handler: ({ url }) => {
        // 档内模式：定义 = 已提交 actions.json 副本；visible = 目录按玩家可见性过滤
        const active = deps.coordinator.actionsView();
        if (active !== null) {
          return { actions: active.actions, visible: active.visible, mode: "session" };
        }
        // 包基线模式：?set= 定位世界包；缺文件 = 空动作表；无会话时全部定义可选
        const worldDir = resolveWorldDir(
          deps.dirs.assetsDir,
          url.searchParams.get("set") ?? undefined,
          DEFAULT_WORLD_SET,
        );
        const actions = readPackActions(worldDir);
        return { actions, visible: Object.keys(actions), mode: "pack" };
      },
    },
    {
      method: "PUT",
      pattern: "/api/actions",
      handler: async ({ req, url }) => {
        const body = parseJsonBody(await readBody(req));
        const active = deps.coordinator.activeActions();
        if (active !== null) {
          // 档内模式：先按档内模板过语义闸（失败 400 零落盘），再走直编命令
          const template = validate(() => activeActionsTemplate(deps));
          validate(() => parseActionsFile(body, template));
          try {
            await deps.coordinator.applyDirectEdit({ actions: body });
          } catch (err) {
            const apiErr = toApiError(err);
            // 未分类的直编失败本质是域校验失败（draft 机制保证零副作用），归 400
            throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
          }
          return { note: "已保存", revision: deps.coordinator.currentRevision };
        }
        // 包基线模式：同一语义闸 → 原子写包内 actions.json → 新会话生效
        const worldDir = resolveWorldDir(
          deps.dirs.assetsDir,
          url.searchParams.get("set") ?? undefined,
          DEFAULT_WORLD_SET,
        );
        const template = validate(() => packActionsTemplate(worldDir));
        const parsed = validate(() => parseActionsFile(body, template));
        writeActionsFile(worldDir, parsed.raw);
        deps.coordinator.markStale();
        return { note: "已保存，新会话生效" };
      },
    },
  ];
}
