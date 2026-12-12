/**
 * actions 域路由（动作定义只读视图）。
 *
 * 动作定义 = 变量树的约定子树：公共 `world.actions` + 私有 `characters.{cid}.actions`；
 * 定义随变量树落账、经状态编辑器维护；本路由不提供整表写入口（PUT 一律 400 并说明）。
 *
 * GET 双模式（与 prompts 同判据）：
 * - 有活跃会话 → 玩家作用域目录（公共条目按玩家 TAG/condition 过滤 ∪ 自己的私有条目，
 *   私有恒可见）的完整定义数组、mode = "session"；与快照/增量下行的 actorView.actions.available
 *   同源（同一 readActionScope 出口，动作判定只有一份）；
 * - 无活跃会话 → 读世界包基线 world.json（?set= 定位包，缺省 DEFAULT_WORLD_SET，
 *   包不存在 → WORLD_SET_NOT_FOUND 404；缺 world.json/缺 actions = 空动作表），
 *   按包内 vars-template + effects.json 解析模板后 normalize + 编译；
 *   actions = 全部公共定义（无玩家读者可过滤）、mode = "pack"。
 *
 * 数组按目录顺序给出（不做 id 键化：公私 id 只在各自来源内唯一，键化会丢失同名 id 的条目）。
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

/** 包基线动作视图：world.json 按包内模板 normalize 后现算编译（全部公共定义，目录顺序）。 */
export function readPackActions(
  worldDir: string,
  template: VarsTemplate,
): { actions: ActionDefinition[] } {
  const raw = readWorldInstanceFile(worldDir) ?? {};
  const normalized = normalizeInstance(raw, template.world, "world") as Record<string, unknown>;
  const compiled = compileWorldActions(normalized, template);
  return { actions: compiled.entries.map((entry) => compiled.raw[entry.id]!) };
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
        // 档内模式：定义与可见集都来自活跃会话的玩家作用域（与 actorView.actions.available 同一出口）
        const active = deps.coordinator.actionsView();
        if (active !== null) {
          return { actions: active.actions, mode: "session" };
        }
        // 包基线模式：?set= 定位世界包；world.json 缺失/无 actions = 空动作表
        const worldDir = resolveWorldDir(
          deps.dirs.assetsDir,
          url.searchParams.get("set") ?? undefined,
          DEFAULT_WORLD_SET,
        );
        const template = validate(() => packActionsTemplate(worldDir));
        const pack = validate(() => readPackActions(worldDir, template));
        return { actions: pack.actions, mode: "pack" };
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
