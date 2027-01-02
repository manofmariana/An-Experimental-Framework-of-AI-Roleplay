/**
 * activeSession 域路由（活跃会话真相层直接编辑 + 结构编辑档内副本通道）。
 *
 * PUT /api/session/state：薄壳转发 SessionCoordinator.applyDirectEdit（direct_edit 命令入队）；
 * 提交广播 = Coordinator onCommit → transition（前端输入权限立刻跟随 phase 变化）。
 * 错误映射：LLM 在途 → 409 SESSION_BUSY（toApiError 消息约定）；直编域校验失败
 * （payload 形状/角色集合一致性/store schema）一律 400 VALIDATION_ERROR。
 * body 可带可选 baseRevision（状态编辑器乐观并发闸）——非整数 → 400；
 * 与当前 revision 不符 → 409 REVISION_CONFLICT（Coordinator checkRevision）。
 * 成功应答附 revision（保存后的新 revision，前端保存不关窗时刷新闸值）。
 *
 * body 可带可选 sys {varsTemplate?, varsTags?}（世界页结构编辑档内模式）：
 * 原样并入直编载荷走同一通道（GameSession 侧并入 draft sys 根 → parseSys 严格解析 + normalize +
 * 从动级联 + baseRevision 乐观闸全部沿用；结构不合法 = 400 零落盘）；sys 与 world 可
 * 同携（两个独立域）；无活跃会话 → 404 NO_ACTIVE_SESSION（无会话时 sys 无落点）。
 *
 * GET /api/session/state/sys：活跃会话的结构编辑源——sys 根的
 * varsTemplate/varsTags + baseRevision；无活跃会话 → 404 NO_ACTIVE_SESSION
 * （前端据此判双模式：有 = 档内模式，无 = 世界包基线模式）。
 */
import path from "node:path";
import { z } from "zod";
import type { DirectEditPayload } from "../../../application/sessionCoordinator.js";
import { DEFAULT_WORLD_SET } from "../../../config.js";
import {
  IMAGE_ASSET_BUCKETS,
  readImageAssetInDir,
  readWorldImageAsset,
  resolveWorldDir,
  WorldRepositoryError,
  type ImageAssetBucket,
} from "../../../resources/worldRepository.js";
import { safeSegment } from "../../../shared/safeSegment.js";
import { CharOpRequestSchema, GenerateOpRequestSchema } from "../../../types.js";
import { ApiError, toApiError } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

const CharOpBodySchema = z
  .object({
    baseRevision: z.number().int().min(0),
    op: CharOpRequestSchema,
  })
  .strict();

const GenerateOpBodySchema = z
  .object({
    baseRevision: z.number().int().min(0),
    op: GenerateOpRequestSchema,
  })
  .strict();

const MapPreviewRouteBodySchema = z
  .object({
    mapId: z.string().min(1).optional(),
    fromCid: z.string().min(1).optional(),
    targetLocationId: z.string().min(1).optional(),
    targetX: z.number().finite().optional(),
    targetY: z.number().finite().optional(),
    mode: z.enum(["realistic", "omniscient"]).optional(),
  })
  .strict();

const UiEventSubmitBodySchema = z
  .object({
    baseRevision: z.number().int().min(0),
    event: z.string().trim().min(1),
    vars: z.record(z.string(), z.unknown()).optional(),
    dismiss: z.literal(true).optional(),
    pendingId: z.string().trim().min(1).optional(),
    done: z.boolean().optional(),
    summary: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const hasVars = body.vars !== undefined;
    const hasDismiss = body.dismiss === true;
    if (hasVars === hasDismiss) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "必须且只能提供 vars（提交）或 dismiss: true（放弃）之一",
      });
    } else if (hasDismiss && body.done !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["done"],
        message: "使用 dismiss: true 时不能同时指定 done",
      });
    }
  });

const UiEventGenerateBodySchema = z
  .object({
    baseRevision: z.number().int().min(0),
    event: z.string().trim().min(1),
    generator: z.string().trim().min(1),
    pendingId: z.string().trim().min(1).optional(),
    spec: z.string().min(1).optional(),
    count: z.number().int().min(1).max(10).optional(),
    excludeNames: z.array(z.string().min(1)).optional(),
    previewVars: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/** sys 载荷键白名单闸（形状校验与解析在直编通道内）。 */
function checkSysKeys(sys: unknown): void {
  if (typeof sys !== "object" || sys === null || Array.isArray(sys)) {
    throw new ApiError(400, "VALIDATION_ERROR", "sys 必须是对象");
  }
  const keys = Object.keys(sys);
  for (const k of keys) {
    if (k !== "varsTemplate" && k !== "varsTags") {
      throw new ApiError(400, "VALIDATION_ERROR", `sys 不支持字段: ${k}`);
    }
  }
  if (keys.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "sys 至少携带 varsTemplate/varsTags 之一");
  }
}

export function activeSessionRoutes(deps: ApiDeps): Route[] {
  return [
    {
      method: "PUT",
      pattern: "/api/session/state",
      handler: async ({ req }) => {
        const body = parseJsonBody(await readBody(req)) as DirectEditPayload & {
          baseRevision?: unknown;
        };
        const { baseRevision, ...payload } = body;
        if (baseRevision !== undefined && (!Number.isInteger(baseRevision) || (baseRevision as number) < 0)) {
          throw new ApiError(400, "VALIDATION_ERROR", "baseRevision 必须是非负整数");
        }
        if (payload.sys !== undefined) {
          if (deps.coordinator.activeSys() === null) {
            throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话（结构编辑档内模式不可用）");
          }
          checkSysKeys(payload.sys);
        }
        try {
          await deps.coordinator.applyDirectEdit(payload, baseRevision as number | undefined);
        } catch (err) {
          const apiErr = toApiError(err);
          // RevisionConflictError（409）原样透传；未分类的直编失败本质是域校验失败
          // （draft 机制保证零副作用），归 400 而非 500
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
        return { note: "已保存，立即生效", revision: deps.coordinator.currentRevision };
      },
    },
    {
      method: "POST",
      pattern: "/api/session/char-ops",
      handler: async ({ req }) => {
        const parsed = CharOpBodySchema.parse(parseJsonBody(await readBody(req)));
        if (deps.coordinator.currentRunId === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        if (deps.coordinator.isBusy) {
          throw new ApiError(409, "SESSION_BUSY", "LLM 运行中：请等待当前操作结束再执行建角或晋升");
        }
        try {
          const result = await deps.coordinator.executeCharOp(parsed.baseRevision, parsed.op);
          return { cid: result.cid, revision: result.revision, snapshot: result.snapshot };
        } catch (err) {
          const apiErr = toApiError(err);
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
      },
    },
    {
      method: "POST",
      pattern: "/api/session/generate-ops",
      handler: async ({ req }) => {
        const parsed = GenerateOpBodySchema.parse(parseJsonBody(await readBody(req)));
        if (deps.coordinator.currentRunId === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        if (deps.coordinator.isBusy) {
          throw new ApiError(409, "SESSION_BUSY", "LLM 运行中：请等待当前操作结束再执行实例生成");
        }
        try {
          const result = await deps.coordinator.executeGenerateOp(parsed.baseRevision, parsed.op);
          return {
            targetPath: result.targetPath,
            items: result.items,
            revision: result.revision,
            snapshot: result.snapshot,
          };
        } catch (err) {
          const apiErr = toApiError(err);
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
      },
    },
    {
      method: "GET",
      pattern: "/api/session/state/sys",
      handler: () => {
        const sys = deps.coordinator.activeSys();
        if (sys === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return {
          varsTemplate: sys.varsTemplate,
          varsTags: sys.varsTags,
          baseRevision: deps.coordinator.currentRevision,
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/session/map",
      handler: ({ url }) => {
        const rawMode = url.searchParams.get("mode") ?? "realistic";
        if (rawMode !== "realistic" && rawMode !== "omniscient") {
          throw new ApiError(400, "VALIDATION_ERROR", `无效的地图视图模式: ${rawMode}（仅支持 realistic / omniscient）`);
        }
        const view = deps.coordinator.mapView(rawMode);
        if (view === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return {
          ...view,
          mode: rawMode,
          baseRevision: deps.coordinator.currentRevision,
        };
      },
    },
    {
      method: "POST",
      pattern: "/api/session/map/preview-route",
      handler: async ({ req }) => {
        const raw = parseJsonBody(await readBody(req));
        const parsed = MapPreviewRouteBodySchema.safeParse(raw);
        if (!parsed.success) {
          throw new ApiError(400, "VALIDATION_ERROR", `路线预览参数非法: ${parsed.error.message}`);
        }
        const result = deps.coordinator.previewMapRoute(parsed.data);
        if (result === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return result;
      },
    },
    {
      method: "GET",
      pattern: "/api/session/ui-event/context",
      handler: () => {
        const context = deps.coordinator.uiEventContext();
        if (context === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return context;
      },
    },
    {
      method: "POST",
      pattern: "/api/session/ui-event/submit",
      handler: async ({ req }) => {
        const parsed = UiEventSubmitBodySchema.parse(parseJsonBody(await readBody(req)));
        if (deps.coordinator.currentRunId === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        if (deps.coordinator.isBusy) {
          throw new ApiError(409, "SESSION_BUSY", "LLM 运行中：请等待当前操作结束再提交界面事件");
        }
        try {
          const res = await deps.coordinator.submitUiEvent(
            parsed.baseRevision,
            parsed.event,
            parsed.vars,
            {
              ...(parsed.dismiss !== undefined ? { dismiss: parsed.dismiss } : {}),
              ...(parsed.pendingId !== undefined ? { pendingId: parsed.pendingId } : {}),
              ...(parsed.done !== undefined ? { done: parsed.done } : {}),
              ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
            },
          );
          return {
            ok: true,
            event: res.event,
            revision: res.revision,
            changedPaths: res.changedPaths,
            ...(res.dismissed ? { dismissed: true } : {}),
            done: res.done,
          };
        } catch (err) {
          const apiErr = toApiError(err);
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
      },
    },
    {
      method: "POST",
      pattern: "/api/session/ui-event/generate",
      handler: async ({ req }) => {
        const parsed = UiEventGenerateBodySchema.parse(parseJsonBody(await readBody(req)));
        if (deps.coordinator.currentRunId === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        if (deps.coordinator.isBusy) {
          throw new ApiError(409, "SESSION_BUSY", "LLM 运行中：请等待当前操作结束再调用界面事件生成器");
        }
        try {
          const res = await deps.coordinator.previewUiEventGenerate(parsed.baseRevision, {
            event: parsed.event,
            generator: parsed.generator,
            ...(parsed.pendingId !== undefined ? { pendingId: parsed.pendingId } : {}),
            ...(parsed.spec !== undefined ? { spec: parsed.spec } : {}),
            ...(parsed.count !== undefined ? { count: parsed.count } : {}),
            ...(parsed.excludeNames !== undefined ? { excludeNames: parsed.excludeNames } : {}),
            ...(parsed.previewVars !== undefined ? { previewVars: parsed.previewVars } : {}),
          });
          return {
            ok: true,
            event: res.event,
            generator: res.generator,
            items: res.items,
            remainingCalls: res.remainingCalls,
          };
        } catch (err) {
          const apiErr = toApiError(err);
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
      },
    },
    {
      method: "GET",
      pattern: "/api/session/assets/:bucket/:filename",
      handler: ({ res, params }) => {
        const rawBucket = params.bucket!;
        if (!(IMAGE_ASSET_BUCKETS as readonly string[]).includes(rawBucket)) {
          throw new ApiError(
            400,
            "VALIDATION_ERROR",
            `无效的会话资产类别: ${rawBucket}（仅支持 ${IMAGE_ASSET_BUCKETS.join(" / ")}）`,
          );
        }
        const bucket = rawBucket as ImageAssetBucket;
        const runId = deps.coordinator.currentRunId;
        if (runId === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        const filename = params.filename!;
        const runRoot = path.join(deps.dirs.saveDir, safeSegment(runId));
        let asset = readImageAssetInDir(runRoot, bucket, filename);
        if (asset === null) {
          try {
            const worldDir = resolveWorldDir(
              deps.dirs.assetsDir,
              deps.coordinator.currentWorldSetId ?? undefined,
              DEFAULT_WORLD_SET,
            );
            asset = readWorldImageAsset(worldDir, bucket, filename);
          } catch (err) {
            if (
              err instanceof WorldRepositoryError &&
              (err.code === "WORLD_SET_NOT_FOUND" || err.code === "INVALID_WORLD_SET")
            ) {
              asset = null;
            } else {
              throw err;
            }
          }
        }
        if (asset === null) {
          throw new ApiError(404, "ASSET_NOT_FOUND", `会话资产不存在: ${bucket}/${filename}`);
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
      pattern: "/api/session/state/lore",
      handler: () => {
        const lore = deps.coordinator.activeLore();
        if (lore === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return {
          books: Object.keys(lore.books).sort((a, b) => a.localeCompare(b)),
          lorebooks: lore.books,
          baseRevision: deps.coordinator.currentRevision,
        };
      },
    },
  ];
}
