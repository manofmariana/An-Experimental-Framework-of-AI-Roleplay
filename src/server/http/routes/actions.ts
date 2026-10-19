/**
 * actions 域路由（动作定义只读视图）。
 *
 * 动作定义 = 世界变量树的 `world.actions` 元素，定义随变量树落账、经状态编辑器维护；
 * 本路由不再提供整表写入口（PUT 一律 400 并说明）。
 *
 * GET 双模式（与 prompts 同判据）：
 * - 有活跃会话 → 读会话当前 world 树（元素现算编译）：actions = 按 id 的完整定义、
 *   visible = 同一目录按玩家 TAG/condition 过滤后的动作 id、mode = "session"；
 * - 无活跃会话 → 读世界包基线 world.json（?set= 定位包，缺省 DEFAULT_WORLD_SET，
 *   包不存在 → WORLD_SET_NOT_FOUND 404；缺 world.json/缺 actions = 空动作表），
 *   按包内 vars-template + effects.json 解析模板后 normalize + 编译；
 *   visible = 全部目录 id（无玩家读者可过滤）、mode = "pack"。
 *
 * 校验失败一律 400 零副作用。
 */
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  readEffectsFile,
  readWorldInstanceFile,
  readWorldVarsFile,
  resolveWorldDir,
} from "../../../resources/worldRepository.js";
import { compileWorldActions, type ActionDefinition } from "../../../truth/actionsStore.js";
import { parseEffectsRegistryOrEmpty } from "../../../vars/effects.js";
import { normalizeInstance } from "../../../vars/tree.js";
import { parseVarsTemplate, type VarsTemplate } from "../../../vars/template.js";
import { ApiError, validate } from "../errors.js";
import type { ApiDeps, Route } from "../router.js";

/** 包基线动作视图：world.json 按包内模板 normalize 后现算编译。 */
export function readPackActions(
  worldDir: string,
  template: VarsTemplate,
): { actions: Record<string, ActionDefinition>; visible: string[] } {
  const raw = readWorldInstanceFile(worldDir) ?? {};
  const normalized = normalizeInstance(raw, template.world, "world") as Record<string, unknown>;
  const compiled = compileWorldActions(normalized, template);
  return {
    actions: { ...compiled.raw },
    visible: compiled.entries.map((entry) => entry.id),
  };
}

/**
 * 包基线动作编译模板：同包 vars-template + effects 注册表（缺文件 = 包损坏）。
 * 与装配口径一致（sessionFactory 用同一对文件解析档内模板）。
 */
export function packActionsTemplate(worldDir: string): VarsTemplate {
  const templateRaw = readWorldVarsFile(worldDir, "vars-template");
  if (templateRaw === null) {
    throw new Error(`世界设定集缺少变量体系文件（vars-template.json）: ${worldDir}`);
  }
  return parseVarsTemplate(templateRaw, parseEffectsRegistryOrEmpty(readEffectsFile(worldDir)));
}

export function actionRoutes(deps: ApiDeps): Route[] {
  return [
    {
      method: "GET",
      pattern: "/api/actions",
      handler: ({ url }) => {
        // 档内模式：定义与可见集都来自活跃会话的 world 树
        const active = deps.coordinator.actionsView();
        if (active !== null) {
          return { actions: active.actions, visible: active.visible, mode: "session" };
        }
        // 包基线模式：?set= 定位世界包；world.json 缺失/无 actions = 空动作表
        const worldDir = resolveWorldDir(
          deps.dirs.assetsDir,
          url.searchParams.get("set") ?? undefined,
          DEFAULT_WORLD_SET,
        );
        const template = validate(() => packActionsTemplate(worldDir));
        const pack = validate(() => readPackActions(worldDir, template));
        return { actions: pack.actions, visible: pack.visible, mode: "pack" };
      },
    },
    {
      method: "PUT",
      pattern: "/api/actions",
      handler: () => {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "动作定义经状态编辑器维护（world.actions 变量树），PUT /api/actions 已停用",
        );
      },
    },
  ];
}
