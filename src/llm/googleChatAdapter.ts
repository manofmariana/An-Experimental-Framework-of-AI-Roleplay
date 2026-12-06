/**
 * Google Gemini 原生协议 ChatPort adapter（generateContent / streamGenerateContent）。
 * 直接使用 Node 原生 fetch + SSE 解析，不引入第三方 SDK；fetchImpl 可注入（纯内存单测）。
 * URL 规范化兼容官方与任意反代路径（带 /v1beta 或 /v1 版本段均直接工作）。
 * 认证模式四态（default = x-goog-api-key / bearer / header / none）。
 */
import type { LLMConfig } from "../config.js";
import {
  LLMAbortedError,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ConfigurableChatPort,
} from "./chatPort.js";

export const DEFAULT_GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com";

/** 是否已包含 /v1 版本段（/v1、/v1beta、/v1alpha）。 */
function hasVersionSegment(base: string): boolean {
  return /(^|\/)v1(?:beta|alpha)?(?=\/|$)/.test(base);
}

/** Gemini API 根：去尾斜杠；不含版本段时补 /v1beta。 */
export function googleApiBase(baseURL?: string): string {
  const base = (baseURL ?? DEFAULT_GOOGLE_BASE_URL).replace(/\/+$/, "");
  return hasVersionSegment(base) ? base : `${base}/v1beta`;
}

/** generateContent / streamGenerateContent 端点（模型名 URL 编码）。 */
export function googleGenerateContentUrl(
  baseURL: string | undefined,
  model: string,
  stream: boolean,
): string {
  const base = googleApiBase(baseURL);
  const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  return `${base}/models/${encodeURIComponent(model)}:${method}`;
}

/** 认证 + 自定义头（customHeaders 最后合并，可覆盖默认认证头）。 */
export function buildGoogleHeaders(
  config: Pick<LLMConfig, "apiKey" | "authMode" | "authHeaderName" | "customHeaders">,
): Record<string, string> {
  const headers: Record<string, string> = {};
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
      headers["x-goog-api-key"] = config.apiKey;
  }
  Object.assign(headers, config.customHeaders ?? {});
  return headers;
}

export interface GoogleContent {
  role: "user" | "model";
  parts: Array<{ text: string }>;
}

export interface GoogleRequestParams {
  contents: GoogleContent[];
  systemInstruction?: { parts: Array<{ text: string }> };
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    responseMimeType?: string;
    thinkingConfig?: { thinkingBudget: number; includeThoughts: boolean };
  };
  [key: string]: unknown;
}

/**
 * 转换请求体（纯函数，可单测）：
 * - system 消息合并进 systemInstruction；
 * - 其余消息映射 contents（assistant → model，其余 → user）；
 * - generationConfig 承载采样参数 / jsonMode / thinkingBudget；
 * - extraBody 浅合并，不覆盖 contents/systemInstruction。
 */
export function buildGoogleRequestParams(config: LLMConfig, messages: ChatMessage[]): GoogleRequestParams {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const generationConfig: NonNullable<GoogleRequestParams["generationConfig"]> = {};
  if (config.temperature !== undefined) generationConfig.temperature = config.temperature;
  if (config.maxTokens !== undefined) generationConfig.maxOutputTokens = config.maxTokens;
  if (config.topP !== undefined) generationConfig.topP = config.topP;
  if (config.jsonMode) generationConfig.responseMimeType = "application/json";
  const EFFORT_TO_GOOGLE_BUDGET: Readonly<Record<string, number>> = {
    none: 0,
    minimal: 512,
    low: 2048,
    medium: 8192,
    high: 16384,
    xhigh: 24576,
    max: 24576,
  };
  const resolvedBudget =
    config.thinkingBudget !== undefined
      ? config.thinkingBudget
      : config.reasoningEffort !== undefined
        ? EFFORT_TO_GOOGLE_BUDGET[config.reasoningEffort.trim().toLowerCase()]
        : undefined;
  if (resolvedBudget !== undefined) {
    generationConfig.thinkingConfig = {
      thinkingBudget: resolvedBudget,
      includeThoughts: resolvedBudget > 0,
    };
  }

  const params: GoogleRequestParams = {
    contents: messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
  };
  if (system !== "") params.systemInstruction = { parts: [{ text: system }] };
  if (Object.keys(generationConfig).length > 0) params.generationConfig = generationConfig;
  for (const [key, value] of Object.entries(config.extraBody ?? {})) {
    if (key === "contents" || key === "systemInstruction") continue;
    if (value !== undefined) params[key] = value;
  }
  return params;
}

interface GooglePart {
  text?: string;
  thought?: boolean;
}

interface GoogleUsageMetadata {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
}

interface GoogleCandidate {
  content?: { parts?: GooglePart[] };
}

interface GoogleResponse {
  candidates?: GoogleCandidate[];
  usageMetadata?: GoogleUsageMetadata;
}

function usageFrom(u: GoogleUsageMetadata | undefined): ChatResult["usage"] {
  const hit = u?.cachedContentTokenCount ?? 0;
  const miss = Math.max(0, (u?.promptTokenCount ?? 0) - hit);
  return { hit, miss, output: u?.candidatesTokenCount ?? 0 };
}

/** 读取候选首条的 parts（流式与非流式同构）。 */
function partsOf(response: GoogleResponse): GooglePart[] {
  return response.candidates?.[0]?.content?.parts ?? [];
}

async function upstreamError(response: Response): Promise<never> {
  let detail = "";
  try {
    detail = (await response.text()).slice(0, 500);
  } catch {
    detail = "";
  }
  throw new Error(
    `Google Gemini API 请求失败（HTTP ${response.status}）${detail !== "" ? `：${detail}` : ""}`,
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

export class GoogleChatAdapter implements ConfigurableChatPort {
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
    const url = googleGenerateContentUrl(this.config.baseURL, this.config.model, false);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: buildGoogleHeaders(this.config),
        body: JSON.stringify(buildGoogleRequestParams(this.config, request.messages)),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw new LLMAbortedError("", "");
      throw err;
    }
    if (!response.ok) await upstreamError(response);
    const data = (await response.json()) as GoogleResponse;
    let text = "";
    let reasoning = "";
    for (const part of partsOf(data)) {
      if (part.thought === true) reasoning += part.text ?? "";
      else text += part.text ?? "";
    }
    return { text, reasoning, usage: usageFrom(data.usageMetadata) };
  }

  private async chatStreaming(request: ChatRequest, signal: AbortSignal): Promise<ChatResult> {
    const url = googleGenerateContentUrl(this.config.baseURL, this.config.model, true);
    let text = "";
    let reasoning = "";
    let usage: ChatResult["usage"] = { hit: 0, miss: 0, output: 0 };
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { ...buildGoogleHeaders(this.config), Accept: "text/event-stream" },
        body: JSON.stringify(buildGoogleRequestParams(this.config, request.messages)),
        signal,
      });
      if (!response.ok) await upstreamError(response);

      for await (const event of readSseData(response)) {
        const chunk = event as GoogleResponse;
        for (const part of partsOf(chunk)) {
          if (part.text === undefined) continue;
          if (part.thought === true) {
            reasoning += part.text;
            request.onReasoningDelta?.(part.text);
          } else {
            text += part.text;
            request.onDelta?.(part.text);
          }
        }
        if (chunk.usageMetadata !== undefined) usage = usageFrom(chunk.usageMetadata);
      }
    } catch (err) {
      if (signal.aborted) throw new LLMAbortedError(text, reasoning);
      throw err;
    }
    // abort 不保证从流里抛错——显式检查，避免部分文本被当成成功
    if (signal.aborted) throw new LLMAbortedError(text, reasoning);
    return { text, reasoning, usage };
  }
}
