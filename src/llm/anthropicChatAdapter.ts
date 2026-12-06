/**
 * Anthropic Claude 原生协议 ChatPort adapter（Messages API）。
 * 直接使用 Node 原生 fetch + SSE 解析，不引入第三方 SDK；fetchImpl 可注入（纯内存单测）。
 * URL 规范化兼容官方与任意反代路径；认证模式四态（default/bearer/header/none）。
 * 中止：signal 由调用方按 activation 传入，abort 后抛 LLMAbortedError（含已收到的部分文本/思维链）。
 */
import type { LLMConfig } from "../config.js";
import {
  LLMAbortedError,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ConfigurableChatPort,
} from "./chatPort.js";

export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
/** Anthropic Messages API 版本头（customHeaders 可显式覆盖）。 */
export const ANTHROPIC_VERSION = "2023-06-01";

/**
 * 规范化 Messages 端点：末尾已是 /v1/messages 直接用；末尾是 /v1 拼 /messages；
 * 其余（含仅域名/反代前缀）拼 /v1/messages。
 */
export function anthropicMessagesUrl(baseURL?: string): string {
  const base = (baseURL ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, "");
  if (base.endsWith("/v1/messages")) return base;
  if (base.endsWith("/v1")) return `${base}/messages`;
  return `${base}/v1/messages`;
}

/** 规范化 /v1 根（模型列表用）：去掉 /v1/messages 或 /messages 尾段后统一到 /v1。 */
export function anthropicV1Url(baseURL?: string): string {
  const base = (baseURL ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, "");
  if (base.endsWith("/v1/messages")) return base.slice(0, -"/messages".length);
  if (base.endsWith("/v1")) return base;
  return `${base}/v1`;
}

/** 认证 + 版本 + 自定义头（customHeaders 最后合并，可覆盖任何默认头）。 */
export function buildAnthropicHeaders(
  config: Pick<LLMConfig, "apiKey" | "authMode" | "authHeaderName" | "customHeaders">,
): Record<string, string> {
  const headers: Record<string, string> = { "anthropic-version": ANTHROPIC_VERSION };
  switch (config.authMode ?? "default") {
    case "bearer":
      headers.Authorization = `Bearer ${config.apiKey}`;
      break;
    case "header":
      if (config.authHeaderName !== undefined) headers[config.authHeaderName] = config.apiKey;
      break;
    case "none":
      break;
    default:
      headers["x-api-key"] = config.apiKey;
  }
  Object.assign(headers, config.customHeaders ?? {});
  return headers;
}

export interface AnthropicMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AnthropicRequestParams {
  model: string;
  messages: AnthropicMessage[];
  max_tokens: number;
  system?: string;
  temperature?: number;
  top_p?: number;
  thinking?: { type: "enabled"; budget_tokens: number };
  stream: boolean;
  [key: string]: unknown;
}

/**
 * 转换请求体（纯函数，可单测）：
 * - 全部 system 消息按 \n\n 合并到顶层 system；
 * - 其余消息映射 user/assistant，连续同角色合并，首条保证为 user；
 * - max_tokens 必填（缺省 4096）；采样参数按配置透传；
 * - thinkingBudget > 0 → thinking.enabled（启用 thinking 时不发 temperature/top_p，避免不兼容）；
 * - extraBody 浅合并，不覆盖 messages/system/stream。
 */
export function buildAnthropicRequestParams(
  config: LLMConfig,
  messages: ChatMessage[],
  stream: boolean,
): AnthropicRequestParams {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const converted: AnthropicMessage[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const role: AnthropicMessage["role"] = message.role === "assistant" ? "assistant" : "user";
    const last = converted[converted.length - 1];
    if (last !== undefined && last.role === role) {
      last.content = `${last.content}\n\n${message.content}`;
    } else {
      converted.push({ role, content: message.content });
    }
  }
  if (converted.length === 0) converted.push({ role: "user", content: "..." });
  if (converted[0]!.role === "assistant") converted.unshift({ role: "user", content: "..." });

const EFFORT_TO_ANTHROPIC_BUDGET: Readonly<Record<string, number>> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 32768,
};

function resolveAnthropicThinkingBudget(config: Pick<LLMConfig, "thinkingBudget" | "reasoningEffort">): number | undefined {
  if (config.thinkingBudget !== undefined) return config.thinkingBudget > 0 ? config.thinkingBudget : undefined;
  const effort = config.reasoningEffort?.trim().toLowerCase();
  if (!effort || effort === "none") return undefined;
  return EFFORT_TO_ANTHROPIC_BUDGET[effort];
}

  const budget = resolveAnthropicThinkingBudget(config);
  const thinkingEnabled = budget !== undefined && budget > 0;
  const baseMaxTokens = config.maxTokens ?? 4096;
  const maxTokens = thinkingEnabled && baseMaxTokens <= budget ? budget + 1024 : baseMaxTokens;
  const params: AnthropicRequestParams = {
    model: config.model,
    messages: converted,
    max_tokens: maxTokens,
    stream,
  };
  if (system !== "") params.system = system;
  if (!thinkingEnabled) {
    if (config.temperature !== undefined) params.temperature = config.temperature;
    if (config.topP !== undefined) params.top_p = config.topP;
  }
  if (thinkingEnabled) {
    params.thinking = { type: "enabled", budget_tokens: budget };
  }
  for (const [key, value] of Object.entries(config.extraBody ?? {})) {
    if (key === "messages" || key === "system" || key === "stream") continue;
    if (value !== undefined) params[key] = value;
  }
  return params;
}

interface AnthropicUsage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

interface AnthropicContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
}

interface AnthropicResponse {
  content?: AnthropicContentBlock[];
  usage?: AnthropicUsage;
}

interface AnthropicStreamEvent {
  type?: string;
  message?: { usage?: AnthropicUsage };
  delta?: { type?: string; text?: string; thinking?: string };
  usage?: AnthropicUsage;
  error?: { message?: string; type?: string };
}

function usageFrom(u: AnthropicUsage | undefined): ChatResult["usage"] {
  return {
    hit: u?.cache_read_input_tokens ?? 0,
    miss: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
  };
}

function contentFrom(content: AnthropicContentBlock[] | undefined): {
  text: string;
  reasoning: string;
} {
  let text = "";
  let reasoning = "";
  for (const block of content ?? []) {
    if (block.type === "text") text += block.text ?? "";
    else if (block.type === "thinking") reasoning += block.thinking ?? "";
  }
  return { text, reasoning };
}

async function upstreamError(response: Response): Promise<never> {
  let detail = "";
  try {
    detail = (await response.text()).slice(0, 500);
  } catch {
    detail = "";
  }
  throw new Error(
    `Anthropic API 请求失败（HTTP ${response.status}）${detail !== "" ? `：${detail}` : ""}`,
  );
}

/** 逐行解析 SSE：只认 `data:` 行；[DONE] 终止；非法 JSON 行跳过。 */
async function* readSseData(response: Response): AsyncGenerator<Record<string, unknown>> {
  const body = response.body;
  if (body === null) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parseLine = (line: string): string | undefined => {
    if (!line.startsWith("data:")) return undefined;
    return line.slice(5).trim();
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        const payload = parseLine(line);
        if (payload === "[DONE]") return;
        if (payload !== undefined && payload !== "") {
          try {
            yield JSON.parse(payload) as Record<string, unknown>;
          } catch {
            // 反代心跳/非 JSON 注释行：忽略
          }
        }
        newline = buffer.indexOf("\n");
      }
    }
    const payload = parseLine(buffer.replace(/\r$/, ""));
    if (payload !== undefined && payload !== "" && payload !== "[DONE]") {
      try {
        yield JSON.parse(payload) as Record<string, unknown>;
      } catch {
        // 末尾不完整行：忽略
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class AnthropicChatAdapter implements ConfigurableChatPort {
  private config: LLMConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: LLMConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  /** 热更新配置（在途调用已持有旧请求，不受影响）。 */
  updateConfig(config: LLMConfig): void {
    this.config = config;
  }

  async chat(request: ChatRequest, signal: AbortSignal): Promise<ChatResult> {
    return request.onDelta !== undefined
      ? this.chatStreaming(request, signal)
      : this.chatOnce(request, signal);
  }

  private async chatOnce(request: ChatRequest, signal: AbortSignal): Promise<ChatResult> {
    const url = anthropicMessagesUrl(this.config.baseURL);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: buildAnthropicHeaders(this.config),
        body: JSON.stringify(buildAnthropicRequestParams(this.config, request.messages, false)),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw new LLMAbortedError("", "");
      throw err;
    }
    if (!response.ok) await upstreamError(response);
    const data = (await response.json()) as AnthropicResponse;
    const { text, reasoning } = contentFrom(data.content);
    return { text, reasoning, usage: usageFrom(data.usage) };
  }

  private async chatStreaming(request: ChatRequest, signal: AbortSignal): Promise<ChatResult> {
    const url = anthropicMessagesUrl(this.config.baseURL);
    let text = "";
    let reasoning = "";
    let usage: ChatResult["usage"] = { hit: 0, miss: 0, output: 0 };
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { ...buildAnthropicHeaders(this.config), Accept: "text/event-stream" },
        body: JSON.stringify(buildAnthropicRequestParams(this.config, request.messages, true)),
        signal,
      });
      if (!response.ok) await upstreamError(response);

      for await (const event of readSseData(response)) {
        const streamEvent = event as AnthropicStreamEvent;
        switch (streamEvent.type) {
          case "message_start":
            usage = usageFrom(streamEvent.message?.usage);
            break;
          case "content_block_delta": {
            const delta = streamEvent.delta;
            if (delta?.type === "text_delta" && delta.text !== undefined) {
              text += delta.text;
              request.onDelta?.(delta.text);
            } else if (delta?.type === "thinking_delta" && delta.thinking !== undefined) {
              reasoning += delta.thinking;
              request.onReasoningDelta?.(delta.thinking);
            }
            break;
          }
          case "message_delta":
            if (streamEvent.usage?.output_tokens !== undefined) {
              usage = { ...usage, output: streamEvent.usage.output_tokens };
            }
            break;
          case "error":
            throw new Error(
              `Anthropic 流式响应错误：${streamEvent.error?.message ?? streamEvent.error?.type ?? "未知错误"}`,
            );
          default:
            break;
        }
      }
    } catch (err) {
      if (signal.aborted) throw new LLMAbortedError(text, reasoning);
      throw err;
    }
    // abort 不保证从流里抛错（流可能"正常结束"）——显式检查，避免部分文本被当成成功
    if (signal.aborted) throw new LLMAbortedError(text, reasoning);
    return { text, reasoning, usage };
  }
}
