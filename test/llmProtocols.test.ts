/**
 * 多协议 LLM 适配层单测（unit 层：严格零 IO，fetch 全部纯内存 mock）。
 * 覆盖：协议推导与配置解析、Anthropic/Google 原生协议非流式与 SSE 流式、
 * 反代 URL 规范化、认证四态、思维链/缓存 usage、动态协议热切换、模型列表与连通性探针。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LLMConfig } from "../src/config.js";
import type { ApiPreset, UserSettings } from "../src/contracts/config.js";
import {
  inferProtocol,
  ProxyPresetSchema,
  SettingsPatchSchema,
  UserSettingsSchema,
} from "../src/contracts/config.js";
import type { SecretsFile } from "../src/contracts/secrets.js";
import { resolveEffectiveAgentConfigs } from "../src/configResolver.js";
import {
  anthropicMessagesUrl,
  AnthropicChatAdapter,
  buildAnthropicHeaders,
  buildAnthropicRequestParams,
} from "../src/llm/anthropicChatAdapter.js";
import {
  buildGoogleRequestParams,
  googleGenerateContentUrl,
  GoogleChatAdapter,
} from "../src/llm/googleChatAdapter.js";
import { buildRequestParams } from "../src/llm/openaiChatAdapter.js";
import { createChatAdapter, extractModelIds, fetchProtocolModels, isLlmModelId, testProtocolConnection } from "../src/llm/adapterFactory.js";
import { LLMAbortedError, type ChatMessage } from "../src/llm/chatPort.js";

// ---------------------------------------------------------------------------
// fetch mock 基建（纯内存）
// ---------------------------------------------------------------------------

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FetchHandler = (url: string, init: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: FetchHandler): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as { url: string }).url;
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  };
  return { fetch: impl as unknown as typeof fetch, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 把若干 SSE 文本块拼成流式响应（每块原样入队）。 */
function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function headerValue(init: RequestInit, name: string): string | undefined {
  const headers = init.headers as Record<string, string> | undefined;
  if (headers === undefined) return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

const MESSAGES: ChatMessage[] = [
  { role: "system", content: "系统甲" },
  { role: "system", content: "系统乙" },
  { role: "user", content: "用户一" },
  { role: "assistant", content: "助手一" },
  { role: "user", content: "用户二" },
];

// ---------------------------------------------------------------------------
// 协议推导与配置解析
// ---------------------------------------------------------------------------

describe("inferProtocol（协议推导）", () => {
  it("显式 protocol 优先", () => {
    assert.equal(inferProtocol({ protocol: "google", provider: "anthropic" }), "google");
  });

  it("provider 命名推导：anthropic/claude、google/gemini，其余 OpenAI 兼容", () => {
    assert.equal(inferProtocol({ provider: "anthropic" }), "anthropic");
    assert.equal(inferProtocol({ provider: "claude" }), "anthropic");
    assert.equal(inferProtocol({ provider: "google" }), "google");
    assert.equal(inferProtocol({ provider: "gemini" }), "google");
    assert.equal(inferProtocol({ provider: "deepseek" }), "openai");
    assert.equal(inferProtocol({ provider: "openrouter" }), "openai");
    assert.equal(inferProtocol({}), "openai");
  });
});

const secrets: SecretsFile = {
  deepseek: [{ id: "s1", value: "sk-active", label: "主", active: true }],
};

const preset = (over: Partial<ApiPreset> = {}): ApiPreset => ({
  id: "p1",
  name: "预设一",
  provider: "deepseek",
  baseUrl: "https://example.com/v1",
  model: "model-x",
  secretKind: "deepseek",
  ...over,
});

const settings = (agentPresets: UserSettings["agentPresets"]): UserSettings => ({
  configRevision: 0,
  agentPresets,
});

const allBound = { character: "p1", gm: "p1", prose: "p1" };

describe("resolveEffectiveAgentConfigs（新字段与多协议隔离）", () => {
  it("authMode none：免密钥（空 apiKey）也能解析通过", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [preset({ authMode: "none", provider: "openai" })],
      secrets: {},
      env: {},
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.apiKey, "");
    assert.equal(resolved.gm.authMode, "none");
    assert.equal(resolved.gm.protocol, "openai");
  });

  it("anthropic：只读 ANTHROPIC_API_KEY，DEEPSEEK_* env 不串用", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          provider: "claude",
          baseUrl: "https://claude-proxy.example.com",
          model: "claude-x",
        }),
      ],
      secrets: {},
      env: {
        ANTHROPIC_API_KEY: "anth-key",
        DEEPSEEK_API_KEY: "ds-key",
        DEEPSEEK_BASE_URL: "https://wrong.example.com",
        DEEPSEEK_MODEL: "wrong-model",
      },
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.protocol, "anthropic");
    assert.equal(resolved.gm.apiKey, "anth-key");
    assert.equal(resolved.gm.baseURL, "https://claude-proxy.example.com");
    assert.equal(resolved.gm.model, "claude-x");
  });

  it("google：GEMINI_API_KEY / GOOGLE_API_KEY 兜底，OPENAI_* env 不串用", () => {
    const googlePreset = preset({ provider: "gemini", baseUrl: "https://g.example.com", model: "g-x" });
    const gemini = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [googlePreset],
      secrets: {},
      env: { GEMINI_API_KEY: "gem-key", DEEPSEEK_API_KEY: "ds", OPENAI_API_KEY: "oa" },
    });
    assert.ok(gemini);
    assert.equal(gemini.prose.protocol, "google");
    assert.equal(gemini.prose.apiKey, "gem-key");

    const google = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [googlePreset],
      secrets: {},
      env: { GOOGLE_API_KEY: "google-key" },
    });
    assert.ok(google);
    assert.equal(google.prose.apiKey, "google-key");
  });

  it("非 none 模式仍要求密钥：无 secret/env → null", () => {
    assert.equal(
      resolveEffectiveAgentConfigs({
        settings: settings(allBound),
        presets: [preset({ provider: "anthropic" })],
        secrets: {},
        env: {},
      }),
      null,
    );
  });

  it("采样参数 / customHeaders / thinkingBudget / extraBody 全量透传", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          authMode: "header",
          authHeaderName: "X-Custom-Key",
          customHeaders: { "HTTP-Referer": "https://app.example.com" },
          temperature: 0.3,
          maxTokens: 1024,
          topP: 0.8,
          frequencyPenalty: 0.4,
          presencePenalty: -0.2,
          thinkingBudget: 2048,
          extraBody: { seed: 7 },
        }),
      ],
      secrets,
      env: {},
    });
    assert.ok(resolved);
    const cfg = resolved.character;
    assert.equal(cfg.authMode, "header");
    assert.equal(cfg.authHeaderName, "X-Custom-Key");
    assert.deepEqual(cfg.customHeaders, { "HTTP-Referer": "https://app.example.com" });
    assert.equal(cfg.temperature, 0.3);
    assert.equal(cfg.maxTokens, 1024);
    assert.equal(cfg.topP, 0.8);
    assert.equal(cfg.frequencyPenalty, 0.4);
    assert.equal(cfg.presencePenalty, -0.2);
    assert.equal(cfg.thinkingBudget, 2048);
    assert.deepEqual(cfg.extraBody, { seed: 7 });
  });
});

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

const ANTHROPIC_CONFIG: LLMConfig = {
  apiKey: "sk-ant-test",
  baseURL: "https://proxy.example.com/anthropic",
  model: "claude-sonnet",
  jsonMode: false,
  protocol: "anthropic",
};

describe("AnthropicChatAdapter（原生 Messages API）", () => {
  it("URL 规范化：/v1/messages 直接用、/v1 补 /messages、其余补 /v1/messages", () => {
    assert.equal(
      anthropicMessagesUrl("https://api.anthropic.com"),
      "https://api.anthropic.com/v1/messages",
    );
    assert.equal(
      anthropicMessagesUrl("https://proxy.example.com/v1"),
      "https://proxy.example.com/v1/messages",
    );
    assert.equal(
      anthropicMessagesUrl("https://proxy.example.com/v1/messages/"),
      "https://proxy.example.com/v1/messages",
    );
    assert.equal(
      anthropicMessagesUrl("https://proxy.example.com/custom/path/"),
      "https://proxy.example.com/custom/path/v1/messages",
    );
  });

  it("认证四态 + anthropic-version；customHeaders 可覆盖版本头", () => {
    const base = { apiKey: "k" };
    assert.equal(buildAnthropicHeaders({ ...base, authMode: "default" })["x-api-key"], "k");
    assert.equal(
      buildAnthropicHeaders({ ...base, authMode: "bearer" }).Authorization,
      "Bearer k",
    );
    const header = buildAnthropicHeaders({
      ...base,
      authMode: "header",
      authHeaderName: "X-Custom-Key",
    });
    assert.equal(header["X-Custom-Key"], "k");
    assert.equal(header["x-api-key"], undefined);
    const none = buildAnthropicHeaders({ ...base, authMode: "none" });
    assert.equal(none["x-api-key"], undefined);
    assert.equal(none.Authorization, undefined);
    assert.equal(none["anthropic-version"], "2023-06-01");
    assert.equal(
      buildAnthropicHeaders({ ...base, customHeaders: { "anthropic-version": "2099-01-01" } })[
        "anthropic-version"
      ],
      "2099-01-01",
    );
  });

  it("请求体：system 合并、role 映射、max_tokens 缺省 4096、采样透传", () => {
    const params = buildAnthropicRequestParams(
      { ...ANTHROPIC_CONFIG, temperature: 0.2, topP: 0.9 },
      MESSAGES,
      false,
    );
    assert.equal(params.system, "系统甲\n\n系统乙");
    assert.equal(params.max_tokens, 4096);
    assert.equal(params.temperature, 0.2);
    assert.equal(params.top_p, 0.9);
    assert.equal(params.stream, false);
    assert.deepEqual(
      params.messages.map((m) => [m.role, m.content]),
      [
        ["user", "用户一"],
        ["assistant", "助手一"],
        ["user", "用户二"],
      ],
    );
  });

  it("thinkingBudget > 0：启用 thinking，不发送冲突的 temperature/top_p；首条保证 user", () => {
    const params = buildAnthropicRequestParams(
      { ...ANTHROPIC_CONFIG, temperature: 0.2, topP: 0.9, thinkingBudget: 2048 },
      [{ role: "assistant", content: "预填充" }],
      true,
    );
    assert.deepEqual(params.thinking, { type: "enabled", budget_tokens: 2048 });
    assert.equal(params.temperature, undefined);
    assert.equal(params.top_p, undefined);
    assert.equal(params.messages[0]!.role, "user");
    assert.equal(params.stream, true);
  });

  it("非流式：text/thinking 分列拼接 + cache_read_input_tokens usage", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://proxy.example.com/anthropic/v1/messages");
      assert.equal(headerValue(init, "x-api-key"), "sk-ant-test");
      const body = bodyOf(init);
      assert.equal(body.system, "系统甲\n\n系统乙");
      assert.equal(body.stream, false);
      return jsonResponse({
        content: [
          { type: "thinking", thinking: "先想想" },
          { type: "text", text: "答" },
          { type: "text", text: "案" },
        ],
        usage: { input_tokens: 120, cache_read_input_tokens: 80, output_tokens: 9 },
      });
    });
    const adapter = new AnthropicChatAdapter(ANTHROPIC_CONFIG, mock.fetch);
    const result = await adapter.chat(
      { agent: "gm", seq: 1, messages: MESSAGES },
      new AbortController().signal,
    );
    assert.equal(result.text, "答案");
    assert.equal(result.reasoning, "先想想");
    assert.deepEqual(result.usage, { hit: 80, miss: 120, output: 9 });
  });

  it("SSE 流式：message_start usage + text_delta / thinking_delta + message_delta", async () => {
    const events = [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_read_input_tokens":40,"output_tokens":0}}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"你"}}\n\n',
      'data: {"type":"ping"}\n\n',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"好"}}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
    ];
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://proxy.example.com/anthropic/v1/messages");
      assert.equal(bodyOf(init).stream, true);
      assert.equal(headerValue(init, "Accept"), "text/event-stream");
      return sseResponse(events);
    });
    const adapter = new AnthropicChatAdapter(ANTHROPIC_CONFIG, mock.fetch);
    const textDeltas: string[] = [];
    const reasoningDeltas: string[] = [];
    const result = await adapter.chat(
      {
        agent: "gm",
        seq: 1,
        messages: MESSAGES,
        onDelta: (d) => textDeltas.push(d),
        onReasoningDelta: (d) => reasoningDeltas.push(d),
      },
      new AbortController().signal,
    );
    assert.equal(result.text, "你好");
    assert.equal(result.reasoning, "想");
    assert.deepEqual(textDeltas, ["你", "好"]);
    assert.deepEqual(reasoningDeltas, ["想"]);
    assert.deepEqual(result.usage, { hit: 40, miss: 100, output: 7 });
  });

  it("abort：流中途中止抛 LLMAbortedError，携带已收到的部分文本/思维链", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"半"}}\n\n' +
              'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"截"}}\n\n',
          ),
        );
        setTimeout(() => controller.error(new Error("stream aborted")), 0);
      },
    });
    const mock = mockFetch(
      () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const adapter = new AnthropicChatAdapter(ANTHROPIC_CONFIG, mock.fetch);
    const controller = new AbortController();
    await assert.rejects(
      adapter.chat(
        {
          agent: "gm",
          seq: 1,
          messages: MESSAGES,
          onDelta: () => controller.abort(),
        },
        controller.signal,
      ),
      (err: unknown) => {
        assert.ok(err instanceof LLMAbortedError);
        assert.equal(err.partialText, "截");
        assert.equal(err.partialReasoning, "半");
        return true;
      },
    );
  });

  it("上游非 2xx：抛带真实状态码的 Error，且不泄漏 apiKey", async () => {
    const mock = mockFetch(() => jsonResponse({ error: { message: "bad key" } }, 401));
    const adapter = new AnthropicChatAdapter(ANTHROPIC_CONFIG, mock.fetch);
    await assert.rejects(
      adapter.chat({ agent: "gm", seq: 1, messages: MESSAGES }, new AbortController().signal),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /401/);
        assert.equal(err.message.includes("sk-ant-test"), false);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Google Gemini
// ---------------------------------------------------------------------------

const GOOGLE_CONFIG: LLMConfig = {
  apiKey: "google-key",
  baseURL: "https://proxy.example.com/gemini",
  model: "gemini-2.0-flash",
  jsonMode: true,
  protocol: "google",
};

describe("GoogleChatAdapter（原生 generateContent）", () => {
  it("URL 规范化：无版本段补 /v1beta，带 /v1beta 或 /v1 直接工作，模型名编码", () => {
    assert.equal(
      googleGenerateContentUrl("https://generativelanguage.googleapis.com", "gemini-x", false),
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent",
    );
    assert.equal(
      googleGenerateContentUrl("https://g.example.com/v1beta", "a/b", true),
      "https://g.example.com/v1beta/models/a%2Fb:streamGenerateContent?alt=sse",
    );
    assert.equal(
      googleGenerateContentUrl("https://g.example.com/v1", "m", false),
      "https://g.example.com/v1/models/m:generateContent",
    );
  });

  it("请求体：systemInstruction、assistant→model、generationConfig（jsonMode/thinking）", () => {
    const params = buildGoogleRequestParams(
      { ...GOOGLE_CONFIG, temperature: 0.4, maxTokens: 256, topP: 0.7, thinkingBudget: 1024 },
      MESSAGES,
    );
    assert.deepEqual(params.systemInstruction, { parts: [{ text: "系统甲\n\n系统乙" }] });
    assert.deepEqual(params.contents, [
      { role: "user", parts: [{ text: "用户一" }] },
      { role: "model", parts: [{ text: "助手一" }] },
      { role: "user", parts: [{ text: "用户二" }] },
    ]);
    assert.deepEqual(params.generationConfig, {
      temperature: 0.4,
      maxOutputTokens: 256,
      topP: 0.7,
      responseMimeType: "application/json",
      thinkingConfig: { thinkingBudget: 1024, includeThoughts: true },
    });
  });

  it("非流式：part.thought 分列 reasoning/text + cachedContentTokenCount usage", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(
        url,
        "https://proxy.example.com/gemini/v1beta/models/gemini-2.0-flash:generateContent",
      );
      assert.equal(headerValue(init, "x-goog-api-key"), "google-key");
      const body = bodyOf(init);
      assert.equal(body.systemInstruction !== undefined, true);
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: "思考", thought: true },
                { text: "回答" },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 60,
          candidatesTokenCount: 12,
        },
      });
    });
    const adapter = new GoogleChatAdapter(GOOGLE_CONFIG, mock.fetch);
    const result = await adapter.chat(
      { agent: "gm", seq: 2, messages: MESSAGES },
      new AbortController().signal,
    );
    assert.equal(result.text, "回答");
    assert.equal(result.reasoning, "思考");
    assert.deepEqual(result.usage, { hit: 60, miss: 40, output: 12 });
  });

  it("SSE 流式：逐块分派 thought→reasoning、普通 part→text，末块 usage", async () => {
    const events = [
      'data: {"candidates":[{"content":{"parts":[{"text":"思","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"答"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"案"}]}}],"usageMetadata":{"promptTokenCount":10,"cachedContentTokenCount":4,"candidatesTokenCount":3}}\n\n',
    ];
    const mock = mockFetch((url, init) => {
      assert.equal(
        url,
        "https://proxy.example.com/gemini/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse",
      );
      assert.equal(headerValue(init, "Accept"), "text/event-stream");
      return sseResponse(events);
    });
    const adapter = new GoogleChatAdapter(GOOGLE_CONFIG, mock.fetch);
    const textDeltas: string[] = [];
    const reasoningDeltas: string[] = [];
    const result = await adapter.chat(
      {
        agent: "gm",
        seq: 2,
        messages: MESSAGES,
        onDelta: (d) => textDeltas.push(d),
        onReasoningDelta: (d) => reasoningDeltas.push(d),
      },
      new AbortController().signal,
    );
    assert.equal(result.text, "答案");
    assert.equal(result.reasoning, "思");
    assert.deepEqual(textDeltas, ["答", "案"]);
    assert.deepEqual(reasoningDeltas, ["思"]);
    assert.deepEqual(result.usage, { hit: 4, miss: 6, output: 3 });
  });

  it("abort：流正常结束后显式检查 signal，抛 LLMAbortedError", async () => {
    const mock = mockFetch(() =>
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"半"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"截"}]}}]}\n\n',
      ]),
    );
    const adapter = new GoogleChatAdapter(GOOGLE_CONFIG, mock.fetch);
    const controller = new AbortController();
    await assert.rejects(
      adapter.chat(
        {
          agent: "gm",
          seq: 2,
          messages: MESSAGES,
          onDelta: () => controller.abort(),
        },
        controller.signal,
      ),
      (err: unknown) => {
        assert.ok(err instanceof LLMAbortedError);
        assert.equal(err.partialText, "半截");
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// OpenAI 兼容：新采样参数与 extraBody
// ---------------------------------------------------------------------------

describe("OpenAIChatAdapter.buildRequestParams（采样参数与 extraBody）", () => {
  it("采样参数逐个映射，缺省 temperature 0.7", () => {
    const params = buildRequestParams(
      { model: "m", jsonMode: false },
      MESSAGES,
      false,
    );
    assert.equal(params.temperature, 0.7);
    assert.equal(params.max_tokens, undefined);

    const custom = buildRequestParams(
      {
        model: "m",
        jsonMode: false,
        temperature: 0.2,
        maxTokens: 512,
        topP: 0.8,
        frequencyPenalty: 0.5,
        presencePenalty: -0.5,
      },
      MESSAGES,
      false,
    );
    assert.equal(custom.temperature, 0.2);
    assert.equal(custom.max_tokens, 512);
    assert.equal(custom.top_p, 0.8);
    assert.equal(custom.frequency_penalty, 0.5);
    assert.equal(custom.presence_penalty, -0.5);
  });

  it("extraBody 浅合并，但不覆盖 model/messages/stream", () => {
    const params = buildRequestParams(
      {
        model: "m",
        jsonMode: false,
        extraBody: {
          model: "hijack",
          messages: [],
          stream: true,
          seed: 42,
          temperature: 1.1,
          response_format: { type: "text" },
        },
      },
      MESSAGES,
      false,
    );
    assert.equal(params.model, "m");
    assert.equal(params.messages, MESSAGES);
    assert.equal(params.stream, undefined);
    assert.equal(params.seed, 42);
    assert.equal(params.temperature, 1.1);
    assert.deepEqual(params.response_format, { type: "text" });
  });
});

// ---------------------------------------------------------------------------
// 动态协议热切换
// ---------------------------------------------------------------------------

describe("DynamicChatAdapter（协议热切换）", () => {
  it("OpenAI → Anthropic → Google 无需重建会话", async () => {
    const requested: string[] = [];
    const mock = mockFetch((url) => {
      requested.push(url);
      if (url.endsWith("/chat/completions")) {
        return jsonResponse({ choices: [{ message: { content: "oa" } }], usage: {} });
      }
      if (url.endsWith("/v1/messages")) {
        return jsonResponse({
          content: [{ type: "text", text: "anth" }],
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      }
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: "goog" }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      });
    });

    const adapter = createChatAdapter(
      { apiKey: "k", baseURL: "https://a.example.com/v1", model: "m", jsonMode: false },
      mock.fetch,
    );
    const signal = new AbortController().signal;
    const first = await adapter.chat({ agent: "character:1", seq: 1, messages: MESSAGES }, signal);
    assert.equal(first.text, "oa");

    adapter.updateConfig({
      apiKey: "k",
      baseURL: "https://b.example.com",
      model: "claude",
      jsonMode: false,
      protocol: "anthropic",
    });
    const second = await adapter.chat({ agent: "character:1", seq: 1, messages: MESSAGES }, signal);
    assert.equal(second.text, "anth");

    adapter.updateConfig({
      apiKey: "k",
      baseURL: "https://c.example.com",
      model: "gemini",
      jsonMode: false,
      protocol: "google",
    });
    const third = await adapter.chat({ agent: "character:1", seq: 1, messages: MESSAGES }, signal);
    assert.equal(third.text, "goog");

    assert.deepEqual(requested, [
      "https://a.example.com/v1/chat/completions",
      "https://b.example.com/v1/messages",
      "https://c.example.com/v1beta/models/gemini:generateContent",
    ]);
  });
});

// ---------------------------------------------------------------------------
// 模型列表与连通性探针
// ---------------------------------------------------------------------------

describe("fetchProtocolModels（三协议模型列表）", () => {
  it("openai：GET {base}/models，提取 data[].id 去重排序", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://o.example.com/v1/models");
      assert.equal(headerValue(init, "Authorization"), "Bearer key");
      return jsonResponse({ data: [{ id: "b" }, { id: "a" }, { id: "a" }] });
    });
    const models = await fetchProtocolModels(
      { protocol: "openai", baseURL: "https://o.example.com/v1/", apiKey: "key", authMode: "default" },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, ["a", "b"]);
  });

  it("anthropic：GET {base}/v1/models，带 anthropic-version", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://a.example.com/v1/models");
      assert.equal(headerValue(init, "anthropic-version"), "2023-06-01");
      assert.equal(headerValue(init, "x-api-key"), "ant");
      return jsonResponse({ data: [{ id: "claude-b" }, { id: "claude-a" }] });
    });
    const models = await fetchProtocolModels(
      { protocol: "anthropic", baseURL: "https://a.example.com/v1", apiKey: "ant", authMode: "default" },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, ["claude-a", "claude-b"]);
  });

  it("google：GET {base}/v1beta/models，去 models/ 前缀", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://g.example.com/v1beta/models");
      assert.equal(headerValue(init, "x-goog-api-key"), "gk");
      return jsonResponse({ models: [{ name: "models/z" }, { name: "models/a" }] });
    });
    const models = await fetchProtocolModels(
      { protocol: "google", baseURL: "https://g.example.com", apiKey: "gk", authMode: "default" },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, ["a", "z"]);
  });

  it("反代 URL + authMode none：不发认证头", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://proxy.example.com/custom/v1beta/models");
      assert.equal(headerValue(init, "x-goog-api-key"), undefined);
      assert.equal(headerValue(init, "Authorization"), undefined);
      return jsonResponse({ models: [] });
    });
    const models = await fetchProtocolModels(
      { protocol: "google", baseURL: "https://proxy.example.com/custom", apiKey: "", authMode: "none" },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, []);
  });

  it("上游非 2xx：抛带状态码的 Error", async () => {
    const mock = mockFetch(() => jsonResponse({ error: "nope" }, 403));
    await assert.rejects(
      fetchProtocolModels(
        { protocol: "openai", baseURL: "https://o.example.com/v1", apiKey: "k", authMode: "default" },
        undefined,
        mock.fetch,
      ),
      /403/,
    );
  });
});

describe("testProtocolConnection（极短探针）", () => {
  it("发 Reply OK 探针，返回耗时/模型/预览；max_tokens 上限 16", async () => {
    let seenBody: Record<string, unknown> | undefined;
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://o.example.com/v1/chat/completions");
      seenBody = bodyOf(init);
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "OK!" } }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      });
    });
    const result = await testProtocolConnection(
      { apiKey: "k", baseURL: "https://o.example.com/v1", model: "m", jsonMode: false, maxTokens: 512 },
      undefined,
      mock.fetch,
    );
    assert.equal(result.ok, true);
    assert.equal(result.model, "m");
    assert.equal(result.preview, "OK!");
    assert.equal(typeof result.latencyMs, "number");
    assert.ok(result.latencyMs >= 0);
    assert.ok(seenBody !== undefined);
    assert.equal(seenBody.max_tokens, 16);
    assert.deepEqual(seenBody.messages, [{ role: "user", content: "Reply OK" }]);
  });

  it("上游失败：抛出带真实状态与消息的 Error", async () => {
    const mock = mockFetch(() => jsonResponse({ error: { message: "rate limited" } }, 429));
    await assert.rejects(
      testProtocolConnection(
        { apiKey: "k", baseURL: "https://o.example.com/v1", model: "m", jsonMode: false },
        undefined,
        mock.fetch,
      ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /429/);
        assert.match(err.message, /rate limited/);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// 模型列表：仅保留 LLM 对话模型
// ---------------------------------------------------------------------------

describe("isLlmModelId（LLM-only 过滤）", () => {
  it("正常对话模型不误伤", () => {
    for (const id of [
      "gpt-4o",
      "gpt-4o-mini",
      "claude-3-7-sonnet",
      "gemini-2.0-flash",
      "deepseek-chat",
      "deepseek-reasoner",
      "glm-4.5",
      "glm-4.6",
      "minimax-abab6.5-chat",
      "doubao-pro-32k",
      "grok-3",
      "grok-4-fast-reasoning",
      "qwen-max",
      "llama-3.1-70b-instruct",
    ]) {
      assert.equal(isLlmModelId(id), true, id);
    }
  });

  it("向量 / 重排 / 语音 / 图像 / 视频 / 审核等 ID 一律剔除", () => {
    for (const id of [
      "text-embedding-3-small",
      "text-embedding-ada-002",
      "BAAI/bge-m3",
      "jina-reranker-v2",
      "BAAI/bce-embedding-base_v1",
      "intfloat/e5-large-v2",
      "Alibaba-NLP/gte-large",
      "whisper-1",
      "tts-1-hd",
      "gpt-4o-audio-preview",
      "gpt-4o-mini-transcribe",
      "gpt-4o-realtime-preview",
      "FunAudioLLM/SenseVoiceSmall",
      "fun-asr",
      "FunAudioLLM/CosyVoice2-0.5B",
      "fish-speech-1.5",
      "suno-v3",
      "musicgen-large",
      "gemini-2.5-flash-native-audio",
      "chirp-3-hd",
      "lyria-002",
      "dall-e-3",
      "gpt-image-1",
      "imagen-3.0-generate-001",
      "veo-3.0-generate-preview",
      "black-forest-labs/FLUX.1-schnell",
      "stable-diffusion-xl",
      "sdxl-turbo",
      "sd3.5-large",
      "kolors",
      "cogview-4-250304",
      "cogvideo-x",
      "wan2.1-t2v",
      "wan-2.1-i2v",
      "kling-v2",
      "seedream-3.0",
      "seedance-1.0",
      "hailuo-02",
      "sora-2",
      "midjourney-v6",
      "ocr-model",
      "grok-2-image-1212",
      "grok-imagine",
      "omni-moderation-latest",
      "davinci-002",
      "babbage-002",
      "text-davinci-003",
      "text-curie-001",
      "text-babbage-001",
      "text-ada-001",
      "aqa",
      "computer-use-preview",
    ]) {
      assert.equal(isLlmModelId(id), false, id);
    }
  });

  it("元数据优先：Gemini supportedGenerationMethods / OpenRouter modality / 通用 type", () => {
    assert.equal(
      isLlmModelId("models/gemini-2.0-flash", {
        supportedGenerationMethods: ["generateContent", "countTokens"],
      }),
      true,
    );
    assert.equal(
      isLlmModelId("models/gemini-embedding-001", {
        supportedGenerationMethods: ["embedContent", "countTokens"],
      }),
      false,
    );
    assert.equal(
      isLlmModelId("models/imagen-3.0-generate-001", {
        supportedGenerationMethods: ["predict"],
      }),
      false,
    );
    assert.equal(isLlmModelId("vendor/text-chat", { type: "chat" }), true);
    assert.equal(isLlmModelId("vendor/custom", { type: "EMBEDDING" }), false);
    assert.equal(isLlmModelId("vendor/custom", { type: "audio" }), false);
    assert.equal(
      isLlmModelId("google/gemini-2.0-flash", { architecture: { modality: "text+image->text" } }),
      true,
    );
    assert.equal(
      isLlmModelId("openai/gpt-4o", { architecture: { modality: "text->text" } }),
      true,
    );
    assert.equal(
      isLlmModelId("vendor/chat-with-image-out", { architecture: { modality: "text->image" } }),
      false,
    );
    assert.equal(
      isLlmModelId("vendor/chat-to-audio", { architecture: { modality: "text->audio" } }),
      false,
    );
    assert.equal(
      isLlmModelId("vendor/not-an-embedding-name", {
        architecture: { modality: "text->embeddings" },
      }),
      false,
    );
  });
});

describe("extractModelIds（LLM-only 列表）", () => {
  it("OpenAI 混合列表：只留对话模型，去重排序", () => {
    const models = extractModelIds("openai", {
      data: [
        { id: "gpt-4o-mini" },
        { id: "text-embedding-3-small" },
        { id: "dall-e-3" },
        { id: "whisper-1" },
        { id: "omni-moderation-latest" },
        { id: "deepseek-chat" },
        { id: "gpt-4o" },
        { id: "gpt-4o" },
      ],
    });
    assert.deepEqual(models, ["deepseek-chat", "gpt-4o", "gpt-4o-mini"]);
  });

  it("Google Gemini：supportedGenerationMethods + imagen/veo/embedding 过滤，去 models/ 前缀", () => {
    const models = extractModelIds("google", {
      models: [
        {
          name: "models/gemini-2.0-flash",
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
        {
          name: "models/text-embedding-004",
          supportedGenerationMethods: ["embedContent"],
        },
        {
          name: "models/imagen-3.0-generate-001",
          supportedGenerationMethods: ["predict"],
        },
        {
          name: "models/veo-3.0-generate-preview",
          supportedGenerationMethods: ["predictLongRunning"],
        },
        { name: "models/legacy-chat-model" },
      ],
    });
    assert.deepEqual(models, ["gemini-2.0-flash", "legacy-chat-model"]);
  });

  it("Vertex 资源名：publishers/google/models/ 前缀归一为裸模型 ID", () => {
    const models = extractModelIds("google", {
      models: [
        { name: "publishers/google/models/gemini-2.0-flash-001" },
        { name: "publishers/google/models/gemini-embedding-001" },
        { name: "publishers/google/models/imagen-3.0-generate-001" },
      ],
    });
    assert.deepEqual(models, ["gemini-2.0-flash-001"]);
  });

  it("SiliconFlow / Z.AI / xAI / OpenRouter 混合列表", () => {
    assert.deepEqual(
      extractModelIds("openai", {
        data: [
          { id: "BAAI/bge-m3" },
          { id: "black-forest-labs/FLUX.1-schnell" },
          { id: "FunAudioLLM/CosyVoice2-0.5B" },
          { id: "deepseek-ai/DeepSeek-V3" },
        ],
      }),
      ["deepseek-ai/DeepSeek-V3"],
    );
    assert.deepEqual(
      extractModelIds("openai", {
        data: [
          { id: "glm-4.5" },
          { id: "glm-4.6" },
          { id: "cogview-4-250304" },
          { id: "cogvideo-x" },
        ],
      }),
      ["glm-4.5", "glm-4.6"],
    );
    assert.deepEqual(
      extractModelIds("openai", {
        data: [
          { id: "grok-3" },
          { id: "grok-4" },
          { id: "grok-2-image" },
          { id: "grok-imagine" },
        ],
      }),
      ["grok-3", "grok-4"],
    );
    assert.deepEqual(
      extractModelIds("openai", {
        data: [
          { id: "anthropic/claude-3.7-sonnet", architecture: { modality: "text->text" } },
          { id: "openai/gpt-4o", architecture: { modality: "text+image->text" } },
          { id: "vendor/vision-only", architecture: { modality: "image->text" } },
          { id: "vendor/image-out", architecture: { modality: "text->image" } },
          { id: "vendor/audio-out", architecture: { modality: "text->audio" } },
          { id: "vendor/vector", architecture: { modality: "text->embeddings" } },
        ],
      }),
      ["anthropic/claude-3.7-sonnet", "openai/gpt-4o", "vendor/vision-only"],
    );
  });
});

// ---------------------------------------------------------------------------
// 反向代理预设（proxyPresets / proxyUrl）与 Vertex AI 端点
// ---------------------------------------------------------------------------

const proxySettings = (
  proxyPresets: UserSettings["proxyPresets"],
): UserSettings => ({
  configRevision: 0,
  agentPresets: allBound,
  ...(proxyPresets !== undefined ? { proxyPresets } : {}),
});

describe("resolveEffectiveAgentConfigs：反代预设", () => {
  it("proxyPresetId 命中：URL 覆盖官方基址，密码从 secrets[\"proxy\"] 作为有效 apiKey", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: proxySettings([
        {
          id: "proxy-a",
          name: "反代甲",
          url: "https://proxy.example.com/v1",
          secretId: "pp1",
        },
      ]),
      presets: [
        preset({
          proxyPresetId: "proxy-a",
          baseUrl: "https://official.example.com/v1",
          provider: "openai",
        }),
      ],
      secrets: {
        proxy: [{ id: "pp1", value: "proxy-pass-1", label: "反代密码", active: false }],
      },
      env: {},
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.baseURL, "https://proxy.example.com/v1");
    assert.equal(resolved.gm.apiKey, "proxy-pass-1");
  });

  it("预设自带官方 key 时官方 key 优先于反代密码", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: proxySettings([
        { id: "proxy-a", name: "反代甲", url: "https://proxy.example.com", secretId: "pp1" },
      ]),
      presets: [preset({ proxyPresetId: "proxy-a", secretId: "s1" })],
      secrets: {
        deepseek: [{ id: "s1", value: "sk-official", label: "官方", active: true }],
        proxy: [{ id: "pp1", value: "proxy-pass-1", label: "反代密码", active: false }],
      },
      env: {},
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.apiKey, "sk-official");
    assert.equal(resolved.gm.baseURL, "https://proxy.example.com");
  });

  it("反代预设无 secretId：回落到 kind 的 active secret，URL 仍覆盖", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: proxySettings([{ id: "proxy-b", name: "反代乙", url: "https://proxy-b.example.com" }]),
      presets: [preset({ proxyPresetId: "proxy-b" })],
      secrets,
      env: {},
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.apiKey, "sk-active");
    assert.equal(resolved.gm.baseURL, "https://proxy-b.example.com");
  });

  it("proxyUrl 一次性覆盖：无官方 key 且 authMode none 时免密钥放行", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          proxyUrl: "https://one-off.example.com/v1",
          baseUrl: "https://official.example.com/v1",
          authMode: "none",
          provider: "openai",
        }),
      ],
      secrets: {},
      env: {},
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.baseURL, "https://one-off.example.com/v1");
    assert.equal(resolved.gm.apiKey, "");
  });

  it("proxyPresetId 未命中：回落到 proxyUrl；均无则官方 baseUrl", () => {
    const fallbackProxy = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          proxyPresetId: "missing",
          proxyUrl: "https://fallback-proxy.example.com",
          secretId: "s1",
        }),
      ],
      secrets,
      env: {},
    });
    assert.ok(fallbackProxy);
    assert.equal(fallbackProxy.gm.baseURL, "https://fallback-proxy.example.com");

    const official = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [preset({ proxyPresetId: "missing" })],
      secrets,
      env: {},
    });
    assert.ok(official);
    assert.equal(official.gm.baseURL, "https://example.com/v1");
  });

  it("settings.json 只存 secretId，不存明文密码；ProxyPresetSchema 拒绝密码字段", () => {
    const settingsWithProxy = proxySettings([
      { id: "proxy-a", name: "反代甲", url: "https://proxy.example.com", secretId: "pp1" },
    ]);
    const parsed = UserSettingsSchema.parse(settingsWithProxy);
    assert.deepEqual(parsed.proxyPresets, settingsWithProxy.proxyPresets);
    assert.equal(JSON.stringify(parsed).includes("proxy-pass-1"), false);
    assert.throws(() =>
      ProxyPresetSchema.parse({
        id: "p",
        name: "n",
        url: "https://p.example.com",
        password: "plaintext",
      }),
    );
    SettingsPatchSchema.parse({ proxyPresets: settingsWithProxy.proxyPresets });
  });
});

describe("Google Vertex AI 端点与认证", () => {
  it("inferProtocol：sourceId 比 provider 更具体", () => {
    assert.equal(inferProtocol({ sourceId: "google_vertex", provider: "custom" }), "google");
    assert.equal(inferProtocol({ sourceId: "claude", provider: "custom" }), "anthropic");
  });

  it("Express：裸 aiplatform 主机补 /v1/publishers/google/models，API Key 走协议默认头", async () => {
    const mock = mockFetch((url, init) => {
      assert.equal(url, "https://aiplatform.googleapis.com/v1/publishers/google/models");
      assert.equal(headerValue(init, "x-goog-api-key"), "express-key");
      assert.equal(headerValue(init, "Authorization"), undefined);
      return jsonResponse({
        models: [{ name: "publishers/google/models/gemini-2.0-flash-001" }],
      });
    });
    const models = await fetchProtocolModels(
      {
        protocol: "google",
        baseURL: "https://aiplatform.googleapis.com",
        apiKey: "express-key",
        authMode: "default",
      },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, ["gemini-2.0-flash-001"]);
  });

  it("Regional/Full：项目路径 + Bearer Token", async () => {
    const baseURL =
      "https://us-central1-aiplatform.googleapis.com/v1/projects/proj/locations/us-central1/publishers/google";
    const mock = mockFetch((url, init) => {
      assert.equal(url, `${baseURL}/models`);
      assert.equal(headerValue(init, "Authorization"), "Bearer access-token");
      assert.equal(headerValue(init, "x-goog-api-key"), undefined);
      return jsonResponse({ models: [] });
    });
    const models = await fetchProtocolModels(
      { protocol: "google", baseURL, apiKey: "access-token", authMode: "bearer" },
      undefined,
      mock.fetch,
    );
    assert.deepEqual(models, []);
  });

  it("configResolver：Full 模式拼 Regional 项目路径并强制 Bearer", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          provider: "google",
          protocol: "google",
          sourceId: "google_vertex",
          baseUrl: "https://generativelanguage.googleapis.com",
          region: "us-central1",
          vertexProjectId: "my-proj",
          vertexAuthMode: "full",
        }),
      ],
      secrets: {},
      env: { GEMINI_API_KEY: "access-token" },
    });
    assert.ok(resolved);
    assert.equal(
      resolved.gm.baseURL,
      "https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1/publishers/google",
    );
    assert.equal(resolved.gm.apiKey, "access-token");
    assert.equal(resolved.gm.authMode, "bearer");
  });

  it("configResolver：Express 模式全球端点 + API Key（不强制 Bearer）", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          provider: "google",
          protocol: "google",
          sourceId: "google_vertex",
          baseUrl: "https://generativelanguage.googleapis.com",
          vertexAuthMode: "express",
        }),
      ],
      secrets: {},
      env: { GEMINI_API_KEY: "express-key" },
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.baseURL, "https://aiplatform.googleapis.com/v1/publishers/google");
    assert.equal(resolved.gm.apiKey, "express-key");
    assert.equal(resolved.gm.authMode, undefined);
  });

  it("configResolver：反代 URL 优先于 Vertex 推导基址", () => {
    const resolved = resolveEffectiveAgentConfigs({
      settings: settings(allBound),
      presets: [
        preset({
          provider: "google",
          protocol: "google",
          sourceId: "google_vertex",
          vertexAuthMode: "full",
          vertexProjectId: "my-proj",
          proxyUrl: "https://vertex-proxy.example.com",
        }),
      ],
      secrets: {},
      env: { GEMINI_API_KEY: "access-token" },
    });
    assert.ok(resolved);
    assert.equal(resolved.gm.baseURL, "https://vertex-proxy.example.com");
    // 反代场景不强制 Bearer；仍可按官方 token 走默认认证头
    assert.equal(resolved.gm.authMode, undefined);
  });
});
