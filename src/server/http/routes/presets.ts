/**
 * presets 域路由。
 * 全部变更走 configService 配置事务（baseConfigRevision 乐观并发闸）：
 * - GET    /api/presets                  → preset 列表（引用 secret，不含 key）
 * - POST   /api/presets                  {preset（id 可省 = 新建）, baseConfigRevision} → save(upsert)
 * - POST   /api/presets/:id/duplicate    {baseConfigRevision}
 * - DELETE /api/presets/:id              {baseConfigRevision}
 *   被任一 agent 绑定引用的 preset 拒删 → 409 PRESET_IN_USE。
 * - POST   /api/presets/models           一键拉取模型列表（三协议原生端点；表单临时覆盖）
 * - POST   /api/presets/test             连通性测试（极短探针；上游失败 502，入参非法 400）
 *   两个静态段路由必须排在 `:id` 动态段之前（路径优先匹配下避免被截走）。
 *   探针支持 test/preset 表单的 apiKey/baseUrl/authMode、Vertex 字段，以及反代
 *   proxyPresetId / proxyUrl / proxyPassword（临时密码只走内存与错误脱敏，绝不落盘）。
 * 错误码经 errors.ts 映射：PRESET_NOT_FOUND→404，CONFIG_REVISION_CONFLICT→409。
 */
import { z } from "zod";
import {
  applyConfigMutation,
  loadConfigState,
} from "../../../application/configService.js";
import type { LLMConfig } from "../../../config.js";
import {
  ApiPresetSchema,
  AUTH_MODES,
  LLM_PROTOCOLS,
  inferProtocol,
  resolveVertexBaseUrl,
  type ApiPreset,
  type AuthMode,
  type LLMProtocol,
} from "../../../contracts/config.js";
import { SecretKindSchema, type SecretsFile } from "../../../contracts/secrets.js";
import { fetchProtocolModels, testProtocolConnection } from "../../../llm/adapterFactory.js";
import { readSecretsFile } from "../../../resources/secretsRepository.js";
import { ApiError, errorMessage } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

const BaseRevisionBodySchema = z.object({ baseConfigRevision: z.number().int().min(0) }).strict();

/** save 请求体：preset 的 id 可省（新建由服务端生成 id）。 */
const SaveBodySchema = BaseRevisionBodySchema.extend({
  preset: ApiPresetSchema.extend({ id: z.string().min(1).optional() }),
});

/** 模型列表/连通性测试的共同入参：可只传 presetId 从已存预设补全，也可临时覆盖。 */
const ProbeBodyBaseSchema = z
  .object({
    presetId: z.string().min(1).optional(),
    protocol: z.enum(LLM_PROTOCOLS).optional(),
    provider: z.string().min(1).optional(),
    baseUrl: z.string().min(1).optional(),
    /** 连通性测试必填；模型列表忽略此字段。 */
    model: z.string().min(1).optional(),
    secretKind: SecretKindSchema.optional(),
    secretId: z.string().min(1).optional(),
    /** 表单临时密钥：仅本次请求服务端内存使用，绝不落盘/回显。 */
    apiKey: z.string().optional(),
    authMode: z.enum(AUTH_MODES).optional(),
    authHeaderName: z.string().min(1).optional(),
    customHeaders: z.record(z.string().min(1), z.string()).optional(),
    /** 来源渠道（google_vertex 等；用于 Vertex 端点/认证推导）。 */
    sourceId: z.string().min(1).optional(),
    region: z.string().min(1).optional(),
    vertexProjectId: z.string().min(1).optional(),
    vertexAuthMode: z.enum(["express", "full"]).optional(),
    /** 反代预设：从当前 settings.proxyPresets 取 URL 与密码引用。 */
    proxyPresetId: z.string().min(1).optional(),
    /** 一次性反代 URL 覆盖。 */
    proxyUrl: z.string().min(1).optional(),
    /** 表单临时反代密码：仅本次请求内存使用，绝不落盘/回显/进入错误消息。 */
    proxyPassword: z.string().optional(),
  })
  .strict();

const ModelsBodySchema = ProbeBodyBaseSchema;

const TestBodySchema = ProbeBodyBaseSchema.extend({
  jsonMode: z.boolean().optional(),
  reasoningEffort: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).optional(),
  topP: z.number().min(0).max(1).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  thinkingBudget: z.number().int().min(0).optional(),
  extraBody: z.record(z.unknown()).optional(),
});

type ProbeBody = z.infer<typeof ProbeBodyBaseSchema>;
type TestBody = z.infer<typeof TestBodySchema>;

const PROTOCOL_DEFAULT_BASE_URL: Record<LLMProtocol, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  google: "https://generativelanguage.googleapis.com",
};

function presetId(params: Record<string, string>): string {
  return z.string().min(1).parse(params.id);
}

/** 在已存 secrets 中按 id 查找明文（只在服务端内存使用，绝不回显）。 */
function findSecretValue(secrets: SecretsFile, kind: string | undefined, id: string): string | undefined {
  if (kind !== undefined) return (secrets[kind] ?? []).find((r) => r.id === id)?.value;
  for (const records of Object.values(secrets)) {
    const found = records.find((r) => r.id === id);
    if (found !== undefined) return found.value;
  }
  return undefined;
}

/**
 * 把请求体 + 已存预设解析成一次探针调用配置。
 * 密钥优先级：表单临时 apiKey > 表单 secretId > 已存预设 secretId > secretKind 的 active
 * secret > 表单临时 proxyPassword > 反代预设密码（secrets["proxy"]）；
 * authMode === "none" 时为免密钥模式（key 允许空串）。
 * 反代 URL 覆盖：表单 proxyUrl > proxyPreset.url > 预设 proxyUrl > 表单 baseUrl > Vertex > 预设 baseUrl。
 * 明文 key/密码只在本函数返回值内流转，返回的 sensitive 供错误消息脱敏。
 */
function resolveProbeConfig(
  deps: ApiDeps,
  body: ProbeBody,
  requireModel: boolean,
): { config: LLMConfig; sensitive: string[] } {
  let loaded: ReturnType<typeof loadConfigState> | undefined;
  const view = (): ReturnType<typeof loadConfigState>["view"] => {
    loaded ??= loadConfigState(deps.config);
    return loaded.view;
  };
  const preset: ApiPreset | undefined =
    body.presetId === undefined ? undefined : view().presets.find((p) => p.id === body.presetId);
  if (body.presetId !== undefined && preset === undefined) {
    throw new ApiError(404, "PRESET_NOT_FOUND", `预设不存在: ${body.presetId}`);
  }

  const provider = body.provider ?? preset?.provider;
  const sourceId = body.sourceId ?? preset?.sourceId;
  const protocol = inferProtocol({
    ...(body.protocol !== undefined ? { protocol: body.protocol } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(sourceId !== undefined ? { sourceId } : {}),
  });

  // 反代预设：URL 与密码引用都来自 settings.proxyPresets + secrets["proxy"]。
  const proxyPresetId = body.proxyPresetId ?? preset?.proxyPresetId;
  const proxyPreset =
    proxyPresetId === undefined
      ? undefined
      : (view().settings.proxyPresets ?? []).find((p) => p.id === proxyPresetId);
  if (body.proxyPresetId !== undefined && proxyPreset === undefined) {
    throw new ApiError(400, "VALIDATION_ERROR", `反代预设不存在: ${body.proxyPresetId}`);
  }

  const secrets = readSecretsFile(deps.dirs.secretsFile);
  const proxyPresetPassword =
    proxyPreset?.secretId === undefined
      ? undefined
      : findSecretValue(secrets, "proxy", proxyPreset.secretId);

  const baseUrlOverride = body.baseUrl ?? preset?.baseUrl;
  const region = body.region ?? preset?.region;
  const vertexProjectId = body.vertexProjectId ?? preset?.vertexProjectId;
  const vertexAuthMode = body.vertexAuthMode ?? preset?.vertexAuthMode;
  const vertexBase = resolveVertexBaseUrl({
    ...(sourceId !== undefined ? { sourceId } : {}),
    ...(baseUrlOverride !== undefined ? { baseUrl: baseUrlOverride } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(vertexProjectId !== undefined ? { vertexProjectId } : {}),
    ...(vertexAuthMode !== undefined ? { vertexAuthMode } : {}),
  });
  const proxyUrl = body.proxyUrl ?? proxyPreset?.url;
  const hasProxyOverride = proxyUrl !== undefined || preset?.proxyUrl !== undefined;
  const baseURL =
    proxyUrl ??
    preset?.proxyUrl ??
    body.baseUrl ??
    vertexBase ??
    preset?.baseUrl ??
    PROTOCOL_DEFAULT_BASE_URL[protocol];

  // Express = API Key（协议默认头）；Regional/Full = Bearer Token。
  const vertexFull = vertexBase !== undefined && !hasProxyOverride && vertexAuthMode === "full";
  const authMode: AuthMode = body.authMode ?? preset?.authMode ?? (vertexFull ? "bearer" : "default");
  const authHeaderName = body.authHeaderName ?? preset?.authHeaderName;
  const customHeaders = body.customHeaders ?? preset?.customHeaders;
  const secretKind = body.secretKind ?? preset?.secretKind;

  let apiKey: string | undefined;
  if (body.apiKey !== undefined && body.apiKey !== "") apiKey = body.apiKey;
  else if (body.secretId !== undefined) apiKey = findSecretValue(secrets, secretKind, body.secretId);
  else if (preset?.secretId !== undefined) {
    apiKey = findSecretValue(secrets, preset.secretKind, preset.secretId);
  } else if (secretKind !== undefined) {
    apiKey = (secrets[secretKind] ?? []).find((r) => r.active)?.value;
  }
  if (apiKey === undefined || apiKey === "") {
    const temporary =
      body.proxyPassword !== undefined && body.proxyPassword !== ""
        ? body.proxyPassword
        : undefined;
    apiKey = temporary ?? proxyPresetPassword;
  }
  if (apiKey === undefined) {
    if (authMode === "none") apiKey = "";
    else throw new ApiError(400, "VALIDATION_ERROR", "缺少 API 密钥：请临时填写或选择已保存密钥");
  }

  const model = body.model ?? preset?.model;
  if (requireModel && model === undefined) {
    throw new ApiError(400, "VALIDATION_ERROR", "缺少 model：请指定要测试的模型");
  }

  const testBody = body as TestBody;
  const reasoningEffort = testBody.reasoningEffort ?? preset?.reasoningEffort;
  const temperature = testBody.temperature ?? preset?.temperature;
  const maxTokens = testBody.maxTokens ?? preset?.maxTokens;
  const topP = testBody.topP ?? preset?.topP;
  const frequencyPenalty = testBody.frequencyPenalty ?? preset?.frequencyPenalty;
  const presencePenalty = testBody.presencePenalty ?? preset?.presencePenalty;
  const thinkingBudget = testBody.thinkingBudget ?? preset?.thinkingBudget;
  const extraBody = testBody.extraBody ?? preset?.extraBody;
  const config: LLMConfig = {
    apiKey,
    baseURL,
    model: model ?? "unused",
    jsonMode: testBody.jsonMode ?? preset?.jsonMode ?? false,
    protocol,
    authMode,
    ...(authHeaderName !== undefined ? { authHeaderName } : {}),
    ...(customHeaders !== undefined ? { customHeaders } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(frequencyPenalty !== undefined ? { frequencyPenalty } : {}),
    ...(presencePenalty !== undefined ? { presencePenalty } : {}),
    ...(thinkingBudget !== undefined ? { thinkingBudget } : {}),
    ...(extraBody !== undefined ? { extraBody } : {}),
  };
  const sensitive = [apiKey, body.proxyPassword, proxyPresetPassword].filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  return { config, sensitive };
}

/** 上游超时（AbortSignal.timeout）判定：适配器会把 signal abort 收敛成 LLMAbortedError，
 * 这里用同一个 signal 的 reason 还原「超时」语义。 */
function isTimeout(signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  const reason = signal.reason as { name?: string } | undefined;
  return reason?.name === "TimeoutError";
}

/** 上游失败 → 502（消息清洗全部临时 key/反代密码，绝不泄漏）；超时给明确提示。 */
function toUpstreamApiError(err: unknown, sensitive: readonly string[], signal?: AbortSignal): ApiError {
  if (err instanceof ApiError) return err;
  if (signal !== undefined && isTimeout(signal)) {
    return new ApiError(502, "INTERNAL_ERROR", "上游请求超时，请检查基址与网络");
  }
  if (err instanceof Error && err.name === "TimeoutError") {
    return new ApiError(502, "INTERNAL_ERROR", "上游请求超时，请检查基址与网络");
  }
  const raw = errorMessage(err);
  let message = raw;
  for (const secret of sensitive) {
    if (secret !== "") message = message.split(secret).join("****");
  }
  return new ApiError(502, "INTERNAL_ERROR", message);
}

export function presetRoutes(deps: ApiDeps): Route[] {
  const cfg = deps.config;
  return [
    {
      method: "GET",
      pattern: "/api/presets",
      handler: () => loadConfigState(cfg).view.presets,
    },
    {
      method: "POST",
      pattern: "/api/presets/models",
      handler: async ({ req }) => {
        const body = ModelsBodySchema.parse(parseJsonBody(await readBody(req)));
        const { config, sensitive } = resolveProbeConfig(deps, body, false);
        const signal = AbortSignal.timeout(15_000);
        try {
          const models = await fetchProtocolModels(config, signal);
          return { models };
        } catch (err) {
          throw toUpstreamApiError(err, sensitive, signal);
        }
      },
    },
    {
      method: "POST",
      pattern: "/api/presets/test",
      handler: async ({ req }) => {
        const body = TestBodySchema.parse(parseJsonBody(await readBody(req)));
        const { config, sensitive } = resolveProbeConfig(deps, body, true);
        const signal = AbortSignal.timeout(20_000);
        try {
          const result = await testProtocolConnection(config, signal);
          return { latencyMs: result.latencyMs, model: result.model, preview: result.preview };
        } catch (err) {
          throw toUpstreamApiError(err, sensitive, signal);
        }
      },
    },
    {
      method: "POST",
      pattern: "/api/presets",
      handler: async ({ req }) => {
        const body = SaveBodySchema.parse(parseJsonBody(await readBody(req)));
        return applyConfigMutation(
          cfg,
          { domain: "preset", mutation: { type: "save", preset: body.preset } },
          body.baseConfigRevision,
        );
      },
    },
    {
      method: "POST",
      pattern: "/api/presets/:id/duplicate",
      handler: async ({ req, params }) => {
        const body = BaseRevisionBodySchema.parse(parseJsonBody(await readBody(req)));
        return applyConfigMutation(
          cfg,
          { domain: "preset", mutation: { type: "duplicate", id: presetId(params) } },
          body.baseConfigRevision,
        );
      },
    },
    {
      method: "DELETE",
      pattern: "/api/presets/:id",
      handler: async ({ req, params }) => {
        const body = BaseRevisionBodySchema.parse(parseJsonBody(await readBody(req)));
        return applyConfigMutation(
          cfg,
          { domain: "preset", mutation: { type: "delete", id: presetId(params) } },
          body.baseConfigRevision,
        );
      },
    },
  ];
}
