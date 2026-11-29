/**
 * statusbar 域路由（状态栏可定制区读写）。
 *
 * 双模式（与提示词模板同判据）：有活跃会话 → 读写 run 根档内副本（save/{runId}/
 * statusbar.json，旁路产物，不触 Coordinator 直编、不推 revision，保存后立即生效）；
 * 无活跃会话 → 读写世界包基线（?set= 定位包，缺省 DEFAULT_WORLD_SET，包不存在 →
 * WORLD_SET_NOT_FOUND 404；写包文件 + markStale，新会话生效）。
 *
 * 校验：PUT 请求体先过严格 schema（compile/statusBarTemplate），再按当前模式的变量
 * 声明树做语义机检（档内 = 活跃会话 sys 模板；包基线 = 该包 vars-template.json +
 * effects.json），失败 400 零落盘。GET 读既有文件时同样解析 + 机检，但损坏按 500
 * INTERNAL_ERROR 报（读不该因存档损坏变成 400）。
 */
import path from "node:path";
import {
  emptyStatusBarTemplate,
  parseStatusBarTemplate,
  validateStatusBarTemplate,
  type StatusBarTemplate,
} from "../../../compile/statusBarTemplate.js";
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  readStatusBarFile,
  writeStatusBarFile,
} from "../../../resources/statusBarRepository.js";
import { readEffectsFile, readWorldVarsFile, resolveWorldDir } from "../../../resources/worldRepository.js";
import { parseSys } from "../../../truth/sysStore.js";
import { parseEffectsRegistryOrEmpty } from "../../../vars/effects.js";
import { parseVarsTemplate, type VarsTemplate } from "../../../vars/template.js";
import { ApiError, errorMessage, validate } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

/** 世界包基线的变量声明树（缺 vars-template.json = 包损坏 → 500；解析失败同样按 500 收敛）。 */
function packVarsTemplate(worldDir: string): VarsTemplate {
  const templateRaw = readWorldVarsFile(worldDir, "vars-template");
  if (templateRaw === null) {
    throw new ApiError(500, "INTERNAL_ERROR", `世界设定集缺少变量模板（vars-template.json）: ${worldDir}`);
  }
  return parseVarsTemplate(templateRaw, parseEffectsRegistryOrEmpty(readEffectsFile(worldDir)));
}

/**
 * 读既有 statusbar.json：缺文件 = 空模板；存在则解析 + 语义机检，任何失败按
 * 500 INTERNAL_ERROR「损坏」报（GET 语义）。模板取得失败（如会话状态不可用）
 * 原样抛出，不归入文件损坏。
 */
function readStoredTemplate(dir: string, templateOf: () => VarsTemplate): StatusBarTemplate {
  const raw = readStatusBarFile(dir);
  if (raw === null) return emptyStatusBarTemplate();
  const template = templateOf();
  try {
    const parsed = parseStatusBarTemplate(JSON.parse(raw) as unknown);
    validateStatusBarTemplate(parsed, { template });
    return parsed;
  } catch (err) {
    throw new ApiError(500, "INTERNAL_ERROR", `statusbar.json 损坏: ${errorMessage(err)}`);
  }
}

/** 世界包模式目录解析（?set= 缺省 DEFAULT_WORLD_SET；包不存在 → 404）。 */
function worldDirOf(deps: ApiDeps, url: URL): string {
  return resolveWorldDir(deps.dirs.assetsDir, url.searchParams.get("set") ?? undefined, DEFAULT_WORLD_SET);
}

export function statusbarRoutes(deps: ApiDeps): Route[] {
  /** 当前模式的变量声明树提供者：有会话 = 档内 sys；无会话 = 包基线文件。 */
  const activeTemplateOf = (): VarsTemplate => {
    const sysData = deps.coordinator.activeSys();
    if (sysData === null) throw new ApiError(500, "INTERNAL_ERROR", "会话状态不可用");
    return parseSys(sysData).template;
  };
  return [
    {
      method: "GET",
      pattern: "/api/statusbar",
      handler: ({ url }) => {
        const runId = deps.coordinator.currentRunId;
        if (runId !== null) {
          const template = readStoredTemplate(path.join(deps.dirs.saveDir, runId), activeTemplateOf);
          return { zones: template.zones, mode: "active" };
        }
        const worldDir = worldDirOf(deps, url);
        const template = readStoredTemplate(worldDir, () => packVarsTemplate(worldDir));
        return { zones: template.zones, mode: "pack" };
      },
    },
    {
      method: "PUT",
      pattern: "/api/statusbar",
      handler: async ({ req, url }) => {
        const body = parseJsonBody(await readBody(req));
        const template = validate(() => parseStatusBarTemplate(body));
        const runId = deps.coordinator.currentRunId;
        if (runId !== null) {
          // 档内模式：语义机检上下文 = 活跃会话 sys 模板；直接写档内副本，
          // 不进直编队列、不推 revision（旁路产物，下一轮读取即生效）
          const sysTemplate = activeTemplateOf();
          validate(() => validateStatusBarTemplate(template, { template: sysTemplate }));
          writeStatusBarFile(path.join(deps.dirs.saveDir, runId), JSON.stringify(template, null, 2) + "\n");
          return { note: "已保存，立即生效", zones: template.zones };
        }
        // 包基线模式：语义机检上下文 = 该包变量体系文件；写包文件，新会话生效
        const worldDir = worldDirOf(deps, url);
        const varsTemplate = packVarsTemplate(worldDir);
        validate(() => validateStatusBarTemplate(template, { template: varsTemplate }));
        writeStatusBarFile(worldDir, JSON.stringify(template, null, 2) + "\n");
        deps.coordinator.markStale();
        return { note: "已保存，新会话生效", zones: template.zones };
      },
    },
  ];
}
