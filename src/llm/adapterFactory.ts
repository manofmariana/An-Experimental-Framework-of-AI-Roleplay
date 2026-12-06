/**
 * 多协议 ChatPort 工厂与动态适配器。
 *
 * - createChatAdapter：按 config.protocol（缺省 "openai"）装配具体 adapter，统一返回可热更新端口。
 * - DynamicChatAdapter：协议不变 → 内部 adapter 原地 updateConfig；协议变化 → 无缝重建
 *   （OpenAI ↔ Claude ↔ Gemini 热切无需重启会话；在途调用仍持旧实例，不受影响）。
 * - fetchProtocolModels：一键拉取模型列表（三协议原生端点；只保留 LLM 对话模型，
 *   Vertex AI 的 publishers/google 路径与 Express/Bearer 认证均可直接工作）。
 * - testProtocolConnection：发极短探针验证连通性（失败抛带真实上游状态与消息的 Error）。
 *
 * 三协议均走 Node 原生 fetch，fetchImpl 可注入（纯内存单测）；零新增第三方依赖。
 */
import type { LLMConfig } from "../config.js";
import {
  isVertexAiBaseUrl,
  vertexApiBase,
  type LLMProtocol,
} from "../contracts/config.js";
import {
  anthropicV1Url,
  buildAnthropicHeaders,
  AnthropicChatAdapter,
} from "./anthropicChatAdapter.js";
import type { ConfigurableChatPort } from "./chatPort.js";
import { buildGoogleHeaders, googleApiBase, GoogleChatAdapter } from "./googleChatAdapter.js";
import { OpenAIChatAdapter } from "./openaiChatAdapter.js";

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

function normalizeProtocol(protocol: LLMProtocol | undefined): LLMProtocol {
  return protocol ?? "openai";
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------
// 模型列表过滤：只保留 LLM 对话模型（向量/重排/语音/图像/视频/审核等一律剔除）
// ---------------------------------------------------------------------------
/** 元数据 type 中的非对话模型类别。 */
const NON_LLM_METADATA_TYPES = new Set([
  "embedding",
  "rerank",
  "image",
  "audio",
  "video",
  "tts",
  "asr",
  "moderation",
]);

/**
 * 非 LLM 模型 ID 关键字（大小写不敏感）。每条模式都要求关键字从词边界开始，
 * 因此 `embed` 命中 `text-embedding-3`、`bge-` 命中 `BAAI/bge-m3`，而不会误伤
 * `gpt-4o` / `claude-*` / `gemini-*` 等正常对话模型。
 */
const NON_LLM_ID_PATTERNS: readonly RegExp[] = [
  // 向量 / 重排
  /(?:^|[^a-z0-9])embed/,
  /(?:^|[^a-z0-9])rerank/,
  /(?:^|[^a-z0-9])bge-/,
  /(?:^|[^a-z0-9])bce-/,
  /(?:^|[^a-z0-9])e5-/,
  /(?:^|[^a-z0-9])gte-/,
  // 语音 / 音频 / 音乐
  /(?:^|[^a-z0-9])whisper/,
  /(?:^|[^a-z0-9])tts/,
  /(?:^|[^a-z0-9])speech/,
  /(?:^|[^a-z0-9])transcrib/,
  /(?:^|[^a-z0-9])sensevoice/,
  /(?:^|[^a-z0-9])fun-asr/,
  /(?:^|[^a-z0-9])cosyvoice/,
  /(?:^|[^a-z0-9])fish-speech/,
  /(?:^|[^a-z0-9])suno/,
  /(?:^|[^a-z0-9])music/,
  /(?:^|[^a-z0-9])realtime/,
  /(?:^|[^a-z0-9])native-audio/,
  /(?:^|[^a-z0-9])audio-preview/,
  /(?:^|[^a-z0-9])chirp/,
  /(?:^|[^a-z0-9])lyria/,
  // 图像 / 视频 / OCR
  /(?:^|[^a-z0-9])dall-e/,
  /(?:^|[^a-z0-9])gpt-image/,
  /(?:^|[^a-z0-9])imagen/,
  /(?:^|[^a-z0-9])veo/,
  /(?:^|[^a-z0-9])flux/,
  /(?:^|[^a-z0-9])stable-diffusion/,
  /(?:^|[^a-z0-9])sdxl/,
  /(?:^|[^a-z0-9])sd3/,
  /(?:^|[^a-z0-9])kolors/,
  /(?:^|[^a-z0-9])cogview/,
  /(?:^|[^a-z0-9])cogvideo/,
  /(?:^|[^a-z0-9])wan2/,
  /(?:^|[^a-z0-9])wan-/,
  /(?:^|[^a-z0-9])kling/,
  /(?:^|[^a-z0-9])seedream/,
  /(?:^|[^a-z0-9])seedance/,
  /(?:^|[^a-z0-9])hailuo/,
  /(?:^|[^a-z0-9])sora/,
  /(?:^|[^a-z0-9])midjourney/,
  /(?:^|[^a-z0-9])ocr/,
  /(?:^|[^a-z0-9])grok-2-image/,
  /(?:^|[^a-z0-9])grok-imagine/,
  // 审核 / 旧式非对话补全 / 专用非对话
  /(?:^|[^a-z0-9])moderation/,
  /(?:^|[^a-z0-9])davinci-002/,
  /(?:^|[^a-z0-9])babbage-002/,
  /(?:^|[^a-z0-9])text-davinci/,
  /(?:^|[^a-z0-9])text-curie/,
  /(?:^|[^a-z0-9])text-babbage/,
  /(?:^|[^a-z0-9])text-ada/,
  /(?:^|[^a-z0-9])aqa/,
  /(?:^|[^a-z0-9])computer-use/,
];

/**
 * 判断模型 ID 是否为 LLM 对话模型。元数据优先（Gemini supportedGenerationMethods /
 * OpenRouter architecture.modality / 通用 type），再按 ID 关键字剔除向量、语音、
 * 图像、视频、审核等非对话模型。纯函数，零 IO。
 */
export function isLlmModelId(id: string, meta?: Record<string, unknown>): boolean {
  if (typeof id !== "string" || id.trim() === "") return false;

  // Gemini：不支持 generateContent 的一律不是对话模型（embedding/imagen/veo/chirp…）。
  const supported = meta?.supportedGenerationMethods;
  if (Array.isArray(supported) && !supported.includes("generateContent")) return false;

  // OpenRouter：输出模态不含 text（->image / ->audio / ->embeddings）即非对话模型。
  const architecture = meta?.architecture;
  if (typeof architecture === "object" && architecture !== null) {
    const modality = (architecture as Record<string, unknown>).modality;
    if (typeof modality === "string") {
      const arrow = modality.lastIndexOf("->");
      const output = (arrow >= 0 ? modality.slice(arrow + 2) : modality).toLowerCase();
      if (!output.includes("text")) return false;
    }
  }

  const type = meta?.type;
  if (typeof type === "string" && NON_LLM_METADATA_TYPES.has(type.toLowerCase())) return false;

  const lower = id.toLowerCase();
  return !NON_LLM_ID_PATTERNS.some((pattern) => pattern.test(lower));
}

/** Google 模型资源名 → 裸模型 ID（去掉 models/ 或 Vertex 的 publishers/google/models/ 前缀）。 */
function googleModelId(name: string): string {
  const marker = name.lastIndexOf("/models/");
  if (marker >= 0) return name.slice(marker + "/models/".length);
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

/** 拉模型列表的请求头（与对话 adapter 的认证口径一致，含 customHeaders）。 */
function modelListHeaders(config: Pick<LLMConfig, "apiKey" | "authMode" | "authHeaderName" | "customHeaders">, protocol: LLMProtocol): Record<string, string> {
  if (protocol === "anthropic") return buildAnthropicHeaders(config);
  if (protocol === "google") return buildGoogleHeaders(config);
  const headers: Record<string, string> = {};
  switch (config.authMode ?? "default") {
    case "bearer":
    case "default":
      headers.Authorization = `Bearer ${config.apiKey}`;
      break;
    case "header":
      if (config.authHeaderName !== undefined) headers[config.authHeaderName] = config.apiKey;
      break;
    case "none":
      break;
  }
  Object.assign(headers, config.customHeaders ?? {});
  return headers;
}

function modelsUrl(config: Pick<LLMConfig, "baseURL">, protocol: LLMProtocol): string {
  const base = stripTrailingSlash(config.baseURL);
  if (protocol === "anthropic") return `${anthropicV1Url(config.baseURL)}/models`;
  if (protocol === "google") {
    // Vertex AI：{host}/v1[/projects/<p>/locations/<r>]/publishers/google/models；
    // 常规 Gemini / 反代：{base}[/v1beta]/models。
    const googleBase = isVertexAiBaseUrl(base) ? vertexApiBase(base) : googleApiBase(base);
    return `${googleBase}/models`;
  }
  return `${base === "" ? DEFAULT_OPENAI_BASE_URL : base}/models`;
}

async function upstreamError(protocol: LLMProtocol, response: Response): Promise<never> {
  let detail = "";
  try {
    detail = (await response.text()).slice(0, 500);
  } catch {
    detail = "";
  }
  const label =
    protocol === "anthropic" ? "Anthropic" : protocol === "google" ? "Google Gemini" : "OpenAI";
  throw new Error(
    `${label} 模型列表请求失败（HTTP ${response.status}）${detail !== "" ? `：${detail}` : ""}`,
  );
}

/** 从三协议各自响应形状提取 LLM 对话模型名（过滤非对话模型 + 去重 + 字典序）。 */
export function extractModelIds(protocol: LLMProtocol, payload: unknown): string[] {
  const ids: string[] = [];
  const record = (payload ?? {}) as Record<string, unknown>;
  const push = (id: string, meta: unknown): void => {
    const metaRecord =
      typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined;
    if (isLlmModelId(id, metaRecord)) ids.push(id);
  };
  if (protocol === "google") {
    const models = Array.isArray(record.models) ? record.models : [];
    for (const item of models) {
      const name = (item as { name?: unknown } | null)?.name;
      if (typeof name === "string" && name !== "") push(googleModelId(name), item);
    }
  } else {
    const data = Array.isArray(record.data) ? record.data : [];
    for (const item of data) {
      const id = (item as { id?: unknown } | null)?.id;
      if (typeof id === "string" && id !== "") push(id, item);
    }
  }
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

export class DynamicChatAdapter implements ConfigurableChatPort {
  private config: LLMConfig;
  private protocol: LLMProtocol;
  private inner: ConfigurableChatPort;
  private readonly fetchImpl: typeof fetch | undefined;

  constructor(config: LLMConfig, fetchImpl?: typeof fetch) {
    this.config = config;
    this.protocol = normalizeProtocol(config.protocol);
    this.fetchImpl = fetchImpl;
    this.inner = this.createInner(config);
  }

  /** 协议不变 → 原地热更新；协议变化 → 重建对应协议 adapter（无缝热切）。 */
  updateConfig(next: LLMConfig): void {
    const protocol = normalizeProtocol(next.protocol);
    if (protocol === this.protocol) {
      this.inner.updateConfig(next);
    } else {
      this.inner = this.createInner(next);
      this.protocol = protocol;
    }
    this.config = next;
  }

  chat(request: Parameters<ConfigurableChatPort["chat"]>[0], signal: AbortSignal): ReturnType<ConfigurableChatPort["chat"]> {
    return this.inner.chat(request, signal);
  }

  private createInner(config: LLMConfig): ConfigurableChatPort {
    switch (normalizeProtocol(config.protocol)) {
      case "anthropic":
        return new AnthropicChatAdapter(config, this.fetchImpl ?? globalThis.fetch);
      case "google":
        return new GoogleChatAdapter(config, this.fetchImpl ?? globalThis.fetch);
      default:
        return new OpenAIChatAdapter(config, this.fetchImpl);
    }
  }
}

/** 按协议装配可热更新 ChatPort（缺省协议 = OpenAI 兼容）。 */
export function createChatAdapter(config: LLMConfig, fetchImpl?: typeof fetch): ConfigurableChatPort {
  return new DynamicChatAdapter(config, fetchImpl);
}

/**
 * 一键拉取模型列表。config 只需协议/基址/认证字段（model 不参与）。
 * 失败抛带真实上游状态与消息的 Error（不包含 apiKey）。
 */
export async function fetchProtocolModels(
  config: Pick<LLMConfig, "protocol" | "baseURL" | "apiKey" | "authMode" | "authHeaderName" | "customHeaders">,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string[]> {
  const protocol = normalizeProtocol(config.protocol);
  const response = await fetchImpl(modelsUrl(config, protocol), {
    method: "GET",
    headers: modelListHeaders(config, protocol),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) await upstreamError(protocol, response);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(
      `${protocol === "google" ? "Google Gemini" : protocol === "anthropic" ? "Anthropic" : "OpenAI"} 模型列表响应不是合法 JSON`,
    );
  }
  return extractModelIds(protocol, payload);
}

export interface ConnectionTestResult {
  ok: true;
  latencyMs: number;
  model: string;
  preview: string;
}

/**
 * 连通性测试：发一条极短探针（maxTokens ≤ 16、非 JSON 模式），返回耗时与预览。
 * 失败直接抛带真实上游状态与消息的 Error。
 */
export async function testProtocolConnection(
  config: LLMConfig,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<ConnectionTestResult> {
  const adapter = createChatAdapter(
    { ...config, maxTokens: Math.min(config.maxTokens ?? 16, 16), jsonMode: false },
    fetchImpl,
  );
  const started = Date.now();
  const result = await adapter.chat(
    {
      agent: "probe",
      seq: 0,
      messages: [{ role: "user", content: "Reply OK" }],
    },
    signal ?? new AbortController().signal,
  );
  return {
    ok: true,
    latencyMs: Date.now() - started,
    model: config.model,
    preview: result.text.slice(0, 80),
  };
}
