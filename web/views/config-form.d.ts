/**
 * web/views/config-form.js 的类型声明（供 TS 测试 import；权威运行时行为见 config-form.js）。
 */

export const SECRET_KIND: string;

export interface ProtocolOption {
  id: string;
  label: string;
}

/** 三大官方原生协议（OpenAI 兼容 / Anthropic Claude 原生 / Google Gemini 原生）。 */
export const LLM_PROTOCOLS: ProtocolOption[];

/** 认证模式（协议默认 / Bearer / 自定义认证头 / 免密钥）。 */
export const AUTH_MODES: ProtocolOption[];

export interface ProviderTemplate {
  id: string;
  label: string;
  provider: string;
  /** 协议 id（openai / anthropic / google）。 */
  protocol: string;
  baseUrl: string;
  secretKind: string;
  /** 认证模式 id（default / bearer / header / none）。 */
  authMode: string;
  model: string;
}

/** 酒馆式一键快捷填充模板。 */
export const PROVIDER_TEMPLATES: ProviderTemplate[];

/** 多站点来源的站点（region = id）。 */
export interface AiSourceSite {
  id: string;
  label: string;
  url: string;
}

/** 权威 AI 来源（配置页下拉的一行；未知 id 回落 custom_openai）。 */
export interface AiSource {
  id: string;
  label: string;
  /** 协议 id（openai / anthropic / google）。 */
  protocol: string;
  provider: string;
  secretKind: string;
  /** 是否需要用户手填端点（只有 OpenAI 兼容为 true）。 */
  needsBaseUrl: boolean;
  /** 官方端点（sites / vertex 源不使用）。 */
  defaultBaseUrl?: string;
  defaultModel: string;
  baseUrlPlaceholder?: string;
  /** Google Vertex AI 专属（验证模式 + 项目 ID + 地区）。 */
  vertex?: boolean;
  defaultRegion?: string;
  regions?: string[];
  sites?: AiSourceSite[];
  modelHint?: string;
}

/** 12 个主流 AI 来源（顺序即配置页下拉顺序）。 */
export const AI_SOURCES: AiSource[];

export function getAiSource(sourceId?: string): AiSource;

export interface ResolveSourceBaseUrlInput {
  sourceId?: string;
  region?: string;
  vertexProjectId?: string;
  /** express（快速模式）/ full（完整模式）。 */
  vertexAuthMode?: string;
  baseUrl?: string;
}

/** 按来源解析真实端点（官方源免手填；Vertex 拼项目级端点；多站点按 region 选站）。 */
export function resolveSourceBaseUrl(input?: ResolveSourceBaseUrlInput): string;

/** 从预设推断来源 id（sourceId 优先，其次 provider / baseUrl / protocol）。 */
export function inferSourceIdFromPreset(preset: {
  sourceId?: string;
  provider?: string;
  protocol?: string;
  baseUrl?: string;
}): string;

export function isMaskedValue(value: unknown): boolean;
export function assertNotMasked(value: string, field: string): void;

export interface SecretWriteBody {
  kind: string;
  value: string;
  label: string;
}
export function buildSecretWriteBody(form: {
  label: string;
  value: string;
  kind?: string;
}): SecretWriteBody;

export function buildSecretRenameBody(form: { label: string }): { label: string };

/** 自定义请求头：对象或每行 `Key: Value` / JSON 对象文本。 */
export type CustomHeadersInput = string | Record<string, string>;
/** 额外请求体：JSON 对象或 JSON 对象文本。 */
export type ExtraBodyInput = string | Record<string, unknown>;

export interface PresetFormInput {
  id?: string;
  name: string;
  /** 提供 sourceId 时可省略（按来源推导）。 */
  provider?: string;
  /** 提供 sourceId 时可省略（按来源推导）。 */
  baseUrl?: string;
  model: string;
  secretKind?: string;
  secretId?: string;
  jsonMode?: string | boolean;
  reasoningEffort?: string;
  protocol?: string;
  authMode?: string;
  authHeaderName?: string;
  customHeaders?: CustomHeadersInput;
  temperature?: string | number;
  maxTokens?: string | number;
  topP?: string | number;
  frequencyPenalty?: string | number;
  presencePenalty?: string | number;
  thinkingBudget?: string | number;
  extraBody?: ExtraBodyInput;
  /** 权威来源 id；给出时 provider / baseUrl / protocol / secretKind 自动推导。 */
  sourceId?: string;
  /** 多站点来源的站点 id / Vertex 地区。 */
  region?: string;
  vertexProjectId?: string;
  /** express（快速模式）/ full（完整模式）。 */
  vertexAuthMode?: string;
  proxyPresetId?: string;
  proxyUrl?: string;
}

export interface PresetPayload {
  id?: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  secretKind: string;
  secretId?: string;
  jsonMode?: boolean;
  reasoningEffort?: string;
  protocol?: string;
  authMode?: string;
  authHeaderName?: string;
  customHeaders?: Record<string, string>;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  thinkingBudget?: number;
  extraBody?: Record<string, unknown>;
  sourceId?: string;
  region?: string;
  vertexProjectId?: string;
  vertexAuthMode?: string;
  proxyPresetId?: string;
  proxyUrl?: string;
}

export function buildPresetPayload(form: PresetFormInput): PresetPayload;

export interface ProbeFormInput {
  presetId?: string;
  protocol?: string;
  /** 提供 sourceId 时可省略（按来源推导）。 */
  provider?: string;
  /** 提供 sourceId 时可省略（按来源推导）。 */
  baseUrl?: string;
  secretKind?: string;
  secretId?: string;
  /** 临时密钥：仅本次请求使用，绝不落盘。 */
  apiKey?: string;
  authMode?: string;
  authHeaderName?: string;
  customHeaders?: CustomHeadersInput;
  /** 权威来源 id；给出时官方端点 / 协议 / provider / 密钥分类自动推导。 */
  sourceId?: string;
  region?: string;
  vertexProjectId?: string;
  vertexAuthMode?: string;
  proxyPresetId?: string;
  proxyUrl?: string;
  /** 反代密码：仅本次探针请求使用，绝不落盘。 */
  proxyPassword?: string;
}

export interface ModelsFetchBody {
  presetId?: string;
  protocol: string;
  provider: string;
  baseUrl: string;
  secretKind: string;
  secretId?: string;
  apiKey?: string;
  authMode: string;
  authHeaderName?: string;
  customHeaders?: Record<string, string>;
  proxyPresetId?: string;
  proxyUrl?: string;
  proxyPassword?: string;
}

/** 模型列表请求体（POST /api/presets/models）。 */
export function buildModelsFetchBody(form: ProbeFormInput): ModelsFetchBody;

export interface ConnectionTestFormInput extends ProbeFormInput {
  model: string;
  jsonMode?: string | boolean;
  reasoningEffort?: string;
  temperature?: string | number;
  maxTokens?: string | number;
  topP?: string | number;
  frequencyPenalty?: string | number;
  presencePenalty?: string | number;
  thinkingBudget?: string | number;
  extraBody?: ExtraBodyInput;
}

export interface ConnectionTestBody extends ModelsFetchBody {
  model: string;
  jsonMode?: boolean;
  reasoningEffort?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  thinkingBudget?: number;
  extraBody?: Record<string, unknown>;
}

/** 连通性测试请求体（POST /api/presets/test）。 */
export function buildConnectionTestBody(form: ConnectionTestFormInput): ConnectionTestBody;

export interface AgentPresetsPatch {
  agentPresets: { character?: string; secondary?: string; gm?: string; prose?: string; skill?: string };
}
export function buildAgentPresetsPatch(selected: {
  character?: string;
  secondary?: string;
  gm?: string;
  prose?: string;
  skill?: string;
}): AgentPresetsPatch;

export interface SettingsPatch {
  proseWindowTurns?: number;
  gmIntervalCycles?: number;
}

/** 反向代理预设（密码只存 secretId，不落明文）。 */
export interface ProxyPreset {
  id: string;
  name: string;
  url: string;
  secretId?: string;
}

export interface ProxyPresetsPatch {
  proxyPresets: ProxyPreset[];
}

/** 反向代理预设整体替换 patch（PUT /api/config）。 */
export function buildProxyPresetsPatch(proxyPresets?: Array<Partial<ProxyPreset>>): ProxyPresetsPatch;
export function buildSettingsPatch(form: {
  proseWindowTurns?: string;
  gmIntervalCycles?: string;
}): SettingsPatch;

export interface ParseNumberOptions {
  min?: number;
  max?: number;
  integer?: boolean;
}

/** 可选数字解析：空串 → undefined；非法 / 越界抛错。 */
export function parseOptionalNumber(
  text: unknown,
  field: string,
  options?: ParseNumberOptions,
): number | undefined;

/** 自定义请求头文本 → 对象；空串 → undefined。 */
export function parseCustomHeadersText(text: unknown): Record<string, string> | undefined;

/** 请求头对象 → 多行 `Key: Value` 文本。 */
export function formatCustomHeadersText(headers: unknown): string;

/** 额外请求体文本 → JSON 对象；空串 → undefined。 */
export function parseExtraBodyText(text: unknown): Record<string, unknown> | undefined;
