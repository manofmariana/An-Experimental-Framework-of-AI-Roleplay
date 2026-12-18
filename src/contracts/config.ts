/**
 * 配置契约：共享 zod schema 唯一出处。GET /api/config 返回 ConfigStateView（脱敏，
 * secrets 只有掩码态）；FileConfigSchema/validateFileConfig 为迁移专用——唯一消费方是
 * configService 的一次性迁移闸（旧 config.json → 三资源），长期保留供旧版升级。
 * contracts/ 不依赖 truth / agents / server / llm / loop（依赖审计守护）。
 */
import { z } from "zod";
import { SecretKindSchema, SecretMutationSchema, SecretStateSchema } from "./secrets.js";

// ---------------------------------------------------------------------------
// activation 对象枚举（提示词矩阵对象轴）
// ---------------------------------------------------------------------------
/** 五类 activation（每类独立 adapter/preset 绑定）；唯一出处，config.ts 与 configResolver.ts re-export。 */
export const AGENT_KINDS = ["character", "secondary", "gm", "prose", "skill"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

// ---------------------------------------------------------------------------
// LLM 协议与认证模式
// ---------------------------------------------------------------------------
/** 三大官方原生协议（OpenAI 兼容 / Anthropic Claude 原生 / Google Gemini 原生）。 */
export const LLM_PROTOCOLS = ["openai", "anthropic", "google"] as const;
export type LLMProtocol = (typeof LLM_PROTOCOLS)[number];

/** 认证模式：default = 协议原生默认头；bearer = Authorization Bearer；header = 自定义头；none = 免密钥。 */
export const AUTH_MODES = ["default", "bearer", "header", "none"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/**
 * 从 preset 推导协议：显式 protocol 优先；否则按 provider 命名（anthropic/claude、google/gemini），
 * 其余一律 OpenAI 兼容。纯函数，无 IO。
 */
export function inferProtocol(preset: {
  protocol?: LLMProtocol | undefined;
  provider?: string | undefined;
  /** 来源渠道（如 google_vertex / claude）；比 provider 更具体，优先于 provider 推导。 */
  sourceId?: string | undefined;
}): LLMProtocol {
  if (preset.protocol !== undefined) return preset.protocol;
  const source = (preset.sourceId ?? "").toLowerCase();
  if (source.includes("vertex") || source === "google_ai_studio" || source === "google") {
    return "google";
  }
  if (source === "claude" || source === "anthropic") return "anthropic";
  const provider = (preset.provider ?? "").toLowerCase();
  if (provider === "anthropic" || provider === "claude") return "anthropic";
  if (provider === "google" || provider === "gemini") return "google";
  return "openai";
}

// ---------------------------------------------------------------------------
// config.json 文件形状（迁移闸读取源）
// 顶层 passthrough——未知字段（如 "_说明" 注释）原样保留；agents/memory 块 strict——
// 未知 agent / 块内未知字段即拒。
// ---------------------------------------------------------------------------

/** 顶层与 agents 块同规的覆盖块（json_mode 布尔、reasoning_effort 字符串原样透传）。 */
export const AgentOverrideBlockSchema = z
  .object({
    api_key: z.string().optional(),
    base_url: z.string().optional(),
    model: z.string().optional(),
    json_mode: z.boolean().optional(),
    reasoning_effort: z.string().optional(),
  })
  .strict();
export type AgentOverrideBlock = z.infer<typeof AgentOverrideBlockSchema>;

export const FileConfigSchema = z
  .object({
    api_key: z.string().optional(),
    base_url: z.string().optional(),
    model: z.string().optional(),
    json_mode: z.boolean().optional(),
    reasoning_effort: z.string().optional(),
    agents: z
      .object({
        character: AgentOverrideBlockSchema.optional(),
        secondary: AgentOverrideBlockSchema.optional(),
        gm: AgentOverrideBlockSchema.optional(),
        prose: AgentOverrideBlockSchema.optional(),
        skill: AgentOverrideBlockSchema.optional(),
      })
      .strict()
      .optional(),
    memory: z
      .object({ prose_window_turns: z.number().int().min(0).optional() })
      .strict()
      .optional(),
    gm_interval_cycles: z.number().int().min(1).optional(),
  })
  .passthrough();
export type FileConfigPayload = z.infer<typeof FileConfigSchema>;

/**
 * 校验旧 config.json 结构（迁移专用：唯一消费方 = configService 迁移闸，长期保留供旧版升级）。
 * 未知顶层字段（注释）原样保留；结构非法抛 Error（消息 = 逐 issue 路径 + 原因）。
 */
export function validateFileConfig(raw: unknown): FileConfigPayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("配置必须是 JSON 对象");
  }
  const result = FileConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(顶层)"}: ${issue.message}`)
      .join("；");
    throw new Error(`配置校验失败：${issues}`);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// 服务端/部署配置（server.json 文件形状）
// 只管部署面（listen/白名单/密钥暴露/认证/SSL/代理/广播），不承担用户 API
// preset/secret（那是 data/<username>/ 三资源）。顶层 passthrough——
// 未知字段（如 "_说明" 注释）原样保留；嵌套块 strict，笔误即拒。
// basicAuth/ssl/proxy/broadcast 四块接受配置但加载时 warn「未实现，忽略」
// （见 src/serverConfig.ts——不做半成品假安全）。
// ---------------------------------------------------------------------------
export const ServerConfigSchema = z
  .object({
    listen: z
      .object({
        host: z.string().min(1).optional(),
        port: z.number().int().min(0).max(65535).optional(),
      })
      .strict()
      .optional(),
    /** Host 头白名单（hostname 精确匹配，大小写不敏感；空 = 只放行监听地址/loopback 默认） */
    hostWhitelist: z.array(z.string().min(1)).optional(),
    /** 来源 IP 白名单（非空时 remoteAddress 必须命中；"::ffff:" 前缀归一后比较） */
    ipWhitelist: z.array(z.string().min(1)).optional(),
    /** 明文密钥暴露开关：仅服务端配置可持有，普通 Secrets API 不得自行修改 */
    allowKeysExposure: z.boolean().optional(),
    /** 未实现：浏览器 WS 无法携带 Authorization 头，凭证需 cookie/session 设计 */
    basicAuth: z
      .object({ username: z.string().min(1), password: z.string().min(1) })
      .strict()
      .optional(),
    /** 未实现：SSL 需 https server 分叉，超出本地应用可行性边界 */
    ssl: z
      .object({
        cert: z.string().min(1),
        key: z.string().min(1),
        passphrase: z.string().optional(),
      })
      .strict()
      .optional(),
    /** 未实现：出站请求代理 */
    proxy: z
      .object({ url: z.string().min(1), bypass: z.array(z.string().min(1)).optional() })
      .strict()
      .optional(),
    /** 未实现：局域网广播/发现 */
    broadcast: z.boolean().optional(),
  })
  .passthrough();
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

// ---------------------------------------------------------------------------
// 用户设置（data/<username>/settings.json）
// agentPresets（四 activation → presetId 绑定）+ proxyPresets（反代预设）
// + configRevision（配置乐观并发版本，与游戏 Generation revision 分离；缺省 0）。
// ---------------------------------------------------------------------------
/** 反代预设：只存 URL 与密钥引用，明文密码在 secrets["proxy"]（绝不落 settings.json）。 */
export const ProxyPresetSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    url: z.string().min(1),
    /** 指向 secrets["proxy"] 中的可选代理密码 ID（绝不把明文密码落进 settings.json） */
    secretId: z.string().min(1).optional(),
  })
  .strict();
export type ProxyPreset = z.infer<typeof ProxyPresetSchema>;

/** 五 activation 的 preset 绑定（值 = presetId；缺省 = 未绑定，resolver 解析不出即 null；
 *  secondary 未绑定 = 回落到 character 的绑定；skill 未绑定 = 回落到 gm 的绑定）。 */
export const AgentPresetBindingsSchema = z.object({
  character: z.string().min(1).optional(),
  secondary: z.string().min(1).optional(),
  gm: z.string().min(1).optional(),
  prose: z.string().min(1).optional(),
  skill: z.string().min(1).optional(),
});
export type AgentPresetBindings = z.infer<typeof AgentPresetBindingsSchema>;

export const UserSettingsSchema = z.object({
  proseWindowTurns: z.number().int().min(0).optional(),
  gmIntervalCycles: z.number().int().min(1).optional(),
  pauseOptions: z
    .object({
      everyStep: z.boolean().optional(),
      beforeGm: z.boolean().optional(),
      afterGm: z.boolean().optional(),
      afterProse: z.boolean().optional(),
    })
    .optional(),
  agentPresets: AgentPresetBindingsSchema.optional(),
  /** 反向代理预设（ST proxyPresets 等价物）；密码只经 secretId 引用 secrets["proxy"]。 */
  proxyPresets: z.array(ProxyPresetSchema).optional(),
  /** 配置事务版本号（mutation 携带 baseConfigRevision 防静默互覆；缺文件/旧文件 = 0）。 */
  configRevision: z.number().int().min(0).default(0),
});
export type UserSettings = z.infer<typeof UserSettingsSchema>;

// ---------------------------------------------------------------------------
// API 预设（引用 secret，不复制 key）
// ---------------------------------------------------------------------------
export const ApiPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  baseUrl: z.string().min(1),
  model: z.string().min(1),
  /** 密钥种类（引用 secret，不复制 key）；新建时按协议填或填 "custom"/"deepseek" 等。 */
  secretKind: SecretKindSchema,
  /** 省略时使用该 kind 的 active secret */
  secretId: z.string().min(1).optional(),
  jsonMode: z.boolean().optional(),
  reasoningEffort: z.string().optional(),
  parameters: z.record(z.unknown()).optional(),
  /** 协议（缺省按 provider 推导，见 inferProtocol）；旧 preset JSON 不携带即为 OpenAI 兼容。 */
  protocol: z.enum(LLM_PROTOCOLS).optional(),
  /** 认证模式（缺省 "default"）；"none" = 免密钥（本地反代/Ollama）。 */
  authMode: z.enum(AUTH_MODES).optional(),
  /** authMode === "header" 时的自定义认证头名（如 "X-Custom-Key"）。 */
  authHeaderName: z.string().min(1).optional(),
  /** 附加请求头（反代鉴权头、OpenRouter HTTP-Referer 等）。 */
  customHeaders: z.record(z.string().min(1), z.string()).optional(),
  /** 来源渠道（如 custom_openai / google_ai_studio / google_vertex / claude / openrouter）。 */
  sourceId: z.string().min(1).optional(),
  /** 地区：Vertex AI 如 us-central1；国内/国际站如 cn / intl。 */
  region: z.string().min(1).optional(),
  /** Google Vertex AI 项目 ID（Regional/Full 模式）。 */
  vertexProjectId: z.string().min(1).optional(),
  /** Vertex AI 认证模式：express = API Key；full = Regional Bearer Token。 */
  vertexAuthMode: z.enum(["express", "full"]).optional(),
  /** 引用 settings.proxyPresets 中的反代预设（URL + 可选密码）。 */
  proxyPresetId: z.string().min(1).optional(),
  /** 一次性反代 URL 覆盖（优先于 baseUrl，低于 proxyPresetId 命中的 url）。 */
  proxyUrl: z.string().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).optional(),
  topP: z.number().min(0).max(1).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  /** 思维链预算（Anthropic budget_tokens / Google thinkingBudget）。 */
  thinkingBudget: z.number().int().min(0).optional(),
  /** 高级透传 JSON 字段（浅合并进请求体）。 */
  extraBody: z.record(z.unknown()).optional(),
});
export type ApiPreset = z.infer<typeof ApiPresetSchema>;

// ---------------------------------------------------------------------------
// Google Vertex AI 端点（纯函数：URL 规范化，供 configResolver 与 adapter 共用）
// ---------------------------------------------------------------------------
/** 取 URL 主机名（容忍缺协议；不解析端口/路径）。 */
function urlHostname(url: string): string | undefined {
  const match = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#:]+)/i.exec(url.trim());
  return match?.[1]?.toLowerCase();
}

/** 是否为 Vertex AI 主机（aiplatform.googleapis.com，含区域前缀）。 */
export function isVertexAiBaseUrl(url: string): boolean {
  const host = urlHostname(url);
  return host === "aiplatform.googleapis.com" || (host?.endsWith("-aiplatform.googleapis.com") ?? false);
}

/**
 * Vertex API 根：补 /v1 与 /publishers/google，得到 `.../v1[/projects/.../locations/...]
 * /publishers/google`。已含版本段与 publisher 段时幂等。
 */
export function vertexApiBase(baseURL: string): string {
  const base = baseURL.replace(/\/+$/, "");
  const hasVersion = /(^|\/)v1(?:beta1|beta|alpha)?(?=\/|$)/i.test(base);
  const withVersion = hasVersion ? base : `${base}/v1`;
  return /\/publishers\/google(?=\/|$)/i.test(withVersion)
    ? withVersion
    : `${withVersion}/publishers/google`;
}

/**
 * 由 Vertex 预设字段推导调用基址（express = 全球端点；full = Regional 项目路径）。
 * 仅在预设明确指向 Vertex（sourceId / vertexProjectId / vertexAuthMode）且 baseUrl
 * 未指向自定义反代时生效；自定义 baseUrl（反代）原样交由调用方使用，返回 undefined。
 */
export function resolveVertexBaseUrl(preset: {
  sourceId?: string | undefined;
  baseUrl?: string | undefined;
  region?: string | undefined;
  vertexProjectId?: string | undefined;
  vertexAuthMode?: "express" | "full" | undefined;
}): string | undefined {
  const isVertexPreset =
    (preset.sourceId ?? "").toLowerCase() === "google_vertex" ||
    preset.vertexProjectId !== undefined ||
    preset.vertexAuthMode !== undefined;
  if (!isVertexPreset) return undefined;

  const baseUrl = preset.baseUrl ?? "";
  if (baseUrl !== "" && isVertexAiBaseUrl(baseUrl)) return vertexApiBase(baseUrl);
  const isGoogleHost = urlHostname(baseUrl) === "generativelanguage.googleapis.com";
  if (baseUrl !== "" && !isGoogleHost) return undefined; // 自定义反代基址：不覆盖

  if (preset.vertexAuthMode !== "full") {
    return "https://aiplatform.googleapis.com/v1/publishers/google";
  }
  const region = preset.region ?? "global";
  const host = region === "global" ? "aiplatform.googleapis.com" : `${region}-aiplatform.googleapis.com`;
  const project = preset.vertexProjectId;
  if (project === undefined) return `https://${host}/v1/publishers/google`;
  return `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(region)}/publishers/google`;
}


/** 预设列表状态（api-presets/ 目录的内存投影）。 */
export const PresetsStateSchema = z.array(ApiPresetSchema);
export type PresetsState = z.infer<typeof PresetsStateSchema>;

/**
 * 配置状态公共视图（GET /api/config 的返回形状）。
 * secrets 只有掩码 state（SecretState），绝不含明文；agent 绑定与 configRevision
 * 收在 settings 内（单一出处，不在视图顶层重复）。
 */
export const ConfigStateViewSchema = z.object({
  secrets: SecretStateSchema,
  presets: PresetsStateSchema,
  settings: UserSettingsSchema,
});
export type ConfigStateView = z.infer<typeof ConfigStateViewSchema>;

// ---------------------------------------------------------------------------
// 解析后的单 agent 调用配置（对齐 src/config.ts 的 LLMConfig）
// ---------------------------------------------------------------------------
export const ResolvedAgentConfigSchema = z.object({
  /** 认证模式为 "none"（免密钥）时允许空串；其余模式由解析器保证非空。 */
  apiKey: z.string(),
  baseURL: z.string().min(1),
  model: z.string().min(1),
  jsonMode: z.boolean(),
  reasoningEffort: z.string().optional(),
  /** 协议（缺省 = OpenAI 兼容）。 */
  protocol: z.enum(LLM_PROTOCOLS).optional(),
  authMode: z.enum(AUTH_MODES).optional(),
  authHeaderName: z.string().min(1).optional(),
  customHeaders: z.record(z.string().min(1), z.string()).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).optional(),
  topP: z.number().min(0).max(1).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  thinkingBudget: z.number().int().min(0).optional(),
  extraBody: z.record(z.unknown()).optional(),
});
export type ResolvedAgentConfig = z.infer<typeof ResolvedAgentConfigSchema>;

// ---------------------------------------------------------------------------
// 配置事务 mutation（applyConfigMutation 的唯一入参契约）
// ---------------------------------------------------------------------------

/** preset 变更（save = upsert，id 缺省由服务端生成；delete/duplicate 按 id）。 */
export const PresetMutationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("save"),
    preset: ApiPresetSchema.extend({ id: z.string().min(1).optional() }),
  }),
  z.object({ type: z.literal("delete"), id: z.string().min(1) }),
  z.object({ type: z.literal("duplicate"), id: z.string().min(1) }),
]);
export type PresetMutation = z.infer<typeof PresetMutationSchema>;

/**
 * settings patch（运行设置与 agent 绑定修改；configRevision 由事务自增，不接受 patch）。
 * 各字段缺省 = 保持不变；agentPresets 携带时整体替换绑定表。
 */
export const SettingsPatchSchema = z
  .object({
    proseWindowTurns: z.number().int().min(0).optional(),
    gmIntervalCycles: z.number().int().min(1).optional(),
    pauseOptions: UserSettingsSchema.shape.pauseOptions,
    agentPresets: AgentPresetBindingsSchema.optional(),
    proxyPresets: z.array(ProxyPresetSchema).optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** PUT /api/config 请求体：settings patch + baseConfigRevision 乐观并发闸。 */
export const ConfigPutBodySchema = SettingsPatchSchema.extend({
  baseConfigRevision: z.number().int().min(0),
});
export type ConfigPutBody = z.infer<typeof ConfigPutBodySchema>;

/** 配置事务 mutation 判别联合（secret/preset/settings 三域）。 */
export const ConfigMutationSchema = z.discriminatedUnion("domain", [
  z.object({ domain: z.literal("secret"), mutation: SecretMutationSchema }),
  z.object({ domain: z.literal("preset"), mutation: PresetMutationSchema }),
  z.object({ domain: z.literal("settings"), patch: SettingsPatchSchema }),
]);
export type ConfigMutation = z.infer<typeof ConfigMutationSchema>;
