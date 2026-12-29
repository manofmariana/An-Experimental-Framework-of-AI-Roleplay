/**
 * 配置页请求体构造纯逻辑：
 * 零 DOM 零网络——表单原始字符串 → 请求 payload；页面层（pages/config.js）只负责
 * 把这些构造函数接到真实 api 与 DOM 上。与 contracts/config.ts、contracts/secrets.ts
 * 的 schema 对齐（前端先行校验，服务端 zod 仍是权威）。
 *
 * 语义：
 * - settings patch 留空 = 保持不变（留空字段不出现在 payload；服务端各字段缺省即保留）；
 * - 掩码防呆：任何值形如服务端掩码（含 "…" 或连续 4 个以上 "*"）即拒构造抛错——
 *   防止把公共视图里的掩码（"****3456"）当新 key/新值写回；
 * - preset 表单 → ApiPreset payload（jsonMode 三态：留空 = 省略 = 默认关；
 *   协议 / 认证 / 采样 / 高级透传字段同样「留空即省略」）；
 * - 模型列表 / 连通性测试探针 body 与 POST /api/presets/models、/api/presets/test 对齐；
 * - 模型分配 patch：agentPresets 整体替换语义（未选 = 不再指定，key 不出现）。
 */

/** UI 固定的密钥种类（契约层是开放字符串；当前服务端只有 deepseek 一类）。 */
export const SECRET_KIND = "deepseek";

/** 三大官方原生协议（值 = 服务端契约枚举）。 */
export const LLM_PROTOCOLS = [
  { id: "openai", label: "OpenAI 兼容协议" },
  { id: "anthropic", label: "Anthropic Claude 原生" },
  { id: "google", label: "Google Gemini 原生" },
];

/** 认证模式（值 = 服务端契约枚举）。 */
export const AUTH_MODES = [
  { id: "default", label: "协议默认认证头" },
  { id: "bearer", label: "Bearer Token" },
  { id: "header", label: "自定义认证头" },
  { id: "none", label: "无需密钥（本地反代/Ollama）" },
];

/**
 * 酒馆式一键快捷填充模板：选中后只填默认值，不锁死任何字段。
 * secretKind 是「密钥分类」标签，与服务端开放字符串一致。
 */
export const PROVIDER_TEMPLATES = [
  {
    id: "deepseek",
    label: "DeepSeek 官方",
    provider: "deepseek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com",
    secretKind: "deepseek",
    authMode: "default",
    model: "deepseek-chat",
  },
  {
    id: "openai",
    label: "OpenAI 官方",
    provider: "openai",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    secretKind: "openai",
    authMode: "default",
    model: "gpt-4o",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude 官方",
    provider: "anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    secretKind: "anthropic",
    authMode: "default",
    model: "claude-sonnet-4-20250514",
  },
  {
    id: "google",
    label: "Google Gemini 官方",
    provider: "google",
    protocol: "google",
    baseUrl: "https://generativelanguage.googleapis.com",
    secretKind: "google",
    authMode: "default",
    model: "gemini-2.5-pro",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    provider: "openrouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    secretKind: "openrouter",
    authMode: "default",
    model: "anthropic/claude-sonnet-4",
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    provider: "siliconflow",
    protocol: "openai",
    baseUrl: "https://api.siliconflow.cn/v1",
    secretKind: "siliconflow",
    authMode: "default",
    model: "deepseek-ai/DeepSeek-V3",
  },
  {
    id: "local-proxy",
    label: "自定义反代 / 本地端口",
    provider: "local-proxy",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8080/v1",
    secretKind: "custom",
    authMode: "none",
    model: "local-model",
  },
];

/**
 * 权威 AI 来源表（12 个主流平台，顺序即配置页下拉顺序）。
 *
 * 字段语义：
 * - needsBaseUrl：是否由用户手填端点（只有 OpenAI 兼容需要；官方源一律用内置端点）；
 * - defaultBaseUrl：官方端点（sites / vertex 源不使用）；
 * - sites：国内站 / 国际站双站点（glm / minimax / siliconflow），region = site.id；
 * - vertex：Google Vertex AI 专属（验证模式 + 项目 ID + 地区）；
 * - modelHint：模型输入框下方的额外提示。
 */
export const AI_SOURCES = [
  {
    id: "custom_openai",
    label: "OpenAI 兼容",
    protocol: "openai",
    provider: "custom",
    secretKind: "openai",
    needsBaseUrl: true,
    defaultBaseUrl: "http://127.0.0.1:8080/v1",
    defaultModel: "",
    baseUrlPlaceholder: "https://your-endpoint.example/v1",
  },
  {
    id: "google_ai_studio",
    label: "Google AI Studio",
    protocol: "google",
    provider: "google",
    secretKind: "google",
    needsBaseUrl: false,
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    defaultModel: "gemini-2.5-pro",
  },
  {
    id: "google_vertex",
    label: "Google Vertex AI",
    protocol: "google",
    provider: "vertex",
    secretKind: "vertex",
    needsBaseUrl: false,
    vertex: true,
    defaultRegion: "us-central1",
    regions: [
      "us-central1",
      "global",
      "us-east5",
      "us-west1",
      "europe-west4",
      "asia-northeast1",
      "asia-southeast1",
    ],
    defaultModel: "gemini-2.5-pro",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    protocol: "anthropic",
    provider: "anthropic",
    secretKind: "anthropic",
    needsBaseUrl: false,
    defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai",
    provider: "openai",
    secretKind: "openai",
    needsBaseUrl: false,
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    protocol: "openai",
    provider: "xai",
    secretKind: "xai",
    needsBaseUrl: false,
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3",
  },
  {
    id: "glm",
    label: "Z.AI (GLM)",
    protocol: "openai",
    provider: "glm",
    secretKind: "glm",
    needsBaseUrl: false,
    sites: [
      { id: "cn", label: "国内站 (open.bigmodel.cn)", url: "https://open.bigmodel.cn/api/paas/v4" },
      { id: "intl", label: "国际站 (api.z.ai)", url: "https://api.z.ai/api/paas/v4" },
    ],
    defaultRegion: "cn",
    defaultModel: "glm-4.5",
  },
  {
    id: "minimax",
    label: "MiniMax",
    protocol: "openai",
    provider: "minimax",
    secretKind: "minimax",
    needsBaseUrl: false,
    sites: [
      { id: "cn", label: "国内站 (api.minimaxi.com)", url: "https://api.minimaxi.com/v1" },
      { id: "intl", label: "国际站 (api.minimax.io)", url: "https://api.minimax.io/v1" },
    ],
    defaultRegion: "cn",
    defaultModel: "MiniMax-M1",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai",
    provider: "deepseek",
    secretKind: "deepseek",
    needsBaseUrl: false,
    defaultBaseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
  },
  {
    id: "doubao",
    label: "豆包 (火山方舟 Doubao)",
    protocol: "openai",
    provider: "doubao",
    secretKind: "doubao",
    needsBaseUrl: false,
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "",
    modelHint: "填写模型 ID 或火山方舟接入点 ID（如 ep-...）",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai",
    provider: "openrouter",
    secretKind: "openrouter",
    needsBaseUrl: false,
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
  },
  {
    id: "siliconflow",
    label: "硅基流动 (SiliconFlow)",
    protocol: "openai",
    provider: "siliconflow",
    secretKind: "siliconflow",
    needsBaseUrl: false,
    sites: [
      { id: "cn", label: "国内站 (api.siliconflow.cn)", url: "https://api.siliconflow.cn/v1" },
      { id: "intl", label: "国际站 (api.siliconflow.com)", url: "https://api.siliconflow.com/v1" },
    ],
    defaultRegion: "cn",
    defaultModel: "deepseek-ai/DeepSeek-V3",
  },
];

/** 未知 id 回落到 OpenAI 兼容（作者手输 / 旧预设不认识的来源）。 */
export function getAiSource(sourceId) {
  const id = trimmed(sourceId);
  return AI_SOURCES.find((source) => source.id === id) ?? AI_SOURCES[0];
}

/**
 * 按来源解析真实端点：
 * - OpenAI 兼容：用户手填的 Base URL 必填；
 * - Google Vertex AI：完整模式或「非默认地区 + 有项目 ID」拼项目级端点，否则走快速模式官方端点；
 * - 多站点来源：按 region 选国内 / 国际站；
 * - 其余官方源：内置端点（不需要手填）。
 * @param {{sourceId?: string, region?: string, vertexProjectId?: string,
 *          vertexAuthMode?: string, baseUrl?: string}} input
 * @returns {string}
 */
export function resolveSourceBaseUrl(input = {}) {
  const source = getAiSource(input.sourceId);
  if (source.id === "custom_openai") {
    return requireNonEmpty(input.baseUrl, `${source.label} Base URL`);
  }
  if (source.vertex === true) {
    const mode = trimmed(input.vertexAuthMode) === "full" ? "full" : "express";
    const projectId = trimmed(input.vertexProjectId);
    const location = trimmed(input.region) || source.defaultRegion || "us-central1";
    const needsProject = mode === "full" || (projectId !== "" && location !== "us-central1");
    if (needsProject) {
      if (mode === "full" && projectId === "") {
        throw new Error("完整模式必须填写项目 ID（vertexProjectId）");
      }
      const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
      return `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google`;
    }
    return "https://aiplatform.googleapis.com/v1/publishers/google";
  }
  if (Array.isArray(source.sites) && source.sites.length > 0) {
    const region = trimmed(input.region);
    const site = source.sites.find((item) => item.id === region) ?? source.sites[0];
    return site.url;
  }
  return requireNonEmpty(source.defaultBaseUrl, `${source.label} Base URL`);
}

/** 来源 id → 判定用的来源（协议 / provider / 端点三重线索，未知回落 OpenAI 兼容）。 */
export function inferSourceIdFromPreset(preset) {
  const sourceId = trimmed(preset?.sourceId);
  if (AI_SOURCES.some((source) => source.id === sourceId)) return sourceId;

  const baseUrl = trimmed(preset?.baseUrl).toLowerCase();
  const provider = trimmed(preset?.provider).toLowerCase();
  const protocol = trimmed(preset?.protocol).toLowerCase();

  const byBaseUrl = [
    ["aiplatform.googleapis.com", "google_vertex"],
    ["generativelanguage.googleapis.com", "google_ai_studio"],
    ["api.anthropic.com", "claude"],
    ["api.openai.com", "openai"],
    ["api.x.ai", "xai"],
    ["open.bigmodel.cn", "glm"],
    ["api.z.ai", "glm"],
    ["api.minimaxi.com", "minimax"],
    ["api.minimax.io", "minimax"],
    ["api.deepseek.com", "deepseek"],
    ["ark.cn-beijing.volces.com", "doubao"],
    ["openrouter.ai", "openrouter"],
    ["api.siliconflow.cn", "siliconflow"],
    ["api.siliconflow.com", "siliconflow"],
  ].find(([hint]) => baseUrl.includes(hint));
  if (byBaseUrl !== undefined) return byBaseUrl[1];

  const byProvider = [
    ["anthropic", "claude"],
    ["claude", "claude"],
    ["xai", "xai"],
    ["grok", "xai"],
    ["glm", "glm"],
    ["zhipu", "glm"],
    ["minimax", "minimax"],
    ["deepseek", "deepseek"],
    ["doubao", "doubao"],
    ["volces", "doubao"],
    ["volcengine", "doubao"],
    ["ark", "doubao"],
    ["openrouter", "openrouter"],
    ["siliconflow", "siliconflow"],
    ["vertex", "google_vertex"],
    ["google", "google_ai_studio"],
    ["gemini", "google_ai_studio"],
    ["openai", "openai"],
    ["custom", "custom_openai"],
  ].find(([hint]) => provider.includes(hint));
  if (byProvider !== undefined) return byProvider[1];

  if (protocol === "anthropic") return "claude";
  if (protocol === "google") return "google_ai_studio";
  return "custom_openai";
}

/** 来源模式下认证模式：Vertex 按验证模式固定；OpenAI 兼容沿用表单；其余官方源走协议默认。 */
function sourceAuthMode(source, vertexAuthMode, rawAuthMode) {
  if (source.vertex === true) return trimmed(vertexAuthMode) === "full" ? "bearer" : "default";
  if (source.id === "custom_openai") return parseAuthMode(rawAuthMode) ?? "default";
  return "default";
}

/**
 * 掩码特征判定：服务端掩码形状 = "****" + 至多末 4 位（contracts/secrets.ts maskSecret）。
 * 防呆放宽到「含 … 或连续 ≥4 个 *」，宁可误拒真实值也不让掩码回流成新值。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isMaskedValue(value) {
  if (typeof value !== "string") return false;
  return value.includes("…") || /\*{4}/.test(value);
}

/**
 * 掩码防呆闸：值形如掩码即抛错（拒构造）。
 * @param {string} value 已 trim 的值
 * @param {string} field 字段中文名（进错误消息）
 */
export function assertNotMasked(value, field) {
  if (isMaskedValue(value)) {
    throw new Error(`${field}看起来是掩码值（含 … 或 ****），不是真实内容，已拒绝提交`);
  }
}

/** 统一 trim 字符串（undefined / null 视为空串）。 */
function trimmed(value) {
  return String(value ?? "").trim();
}

function requireNonEmpty(value, field) {
  const v = trimmed(value);
  if (!v) throw new Error(`${field}不能为空`);
  return v;
}

/** 协议枚举校验：留空 = undefined（调用方决定是否补默认值）。 */
function parseProtocol(value) {
  const v = trimmed(value);
  if (!v) return undefined;
  if (!LLM_PROTOCOLS.some((item) => item.id === v)) {
    const allowed = LLM_PROTOCOLS.map((item) => item.id).join(" / ");
    throw new Error(`protocol 必须是 ${allowed} 之一`);
  }
  return v;
}

/** 认证模式枚举校验：留空 = undefined。 */
function parseAuthMode(value) {
  const v = trimmed(value);
  if (!v) return undefined;
  if (!AUTH_MODES.some((item) => item.id === v)) {
    const allowed = AUTH_MODES.map((item) => item.id).join(" / ");
    throw new Error(`authMode 必须是 ${allowed} 之一`);
  }
  return v;
}

/**
 * 请求头对象校验（JSON 分支与对象入参共用）：键非空、值为非空字符串、值过掩码闸。
 * @param {unknown} input
 * @returns {Record<string, string> | undefined}
 */
function normalizeHeadersObject(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("自定义请求头必须是 JSON 对象（{ \"X-Foo\": \"Bar\" }）");
  }
  const headers = {};
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = trimmed(rawKey);
    if (!key) throw new Error("自定义请求头名称不能为空");
    if (typeof rawValue !== "string") {
      throw new Error(`自定义请求头「${key}」的值必须是字符串`);
    }
    const value = trimmed(rawValue);
    if (!value) throw new Error(`自定义请求头「${key}」缺少值`);
    assertNotMasked(value, `自定义请求头「${key}」的值`);
    headers[key] = value;
  }
  return headers;
}

/**
 * 自定义请求头文本解析：支持每行 `Header-Name: Value` 或 JSON 对象。
 * 空串（含纯空白）返回 undefined；非法行 / 非法 JSON / 非字符串值均抛清晰错误。
 * @param {unknown} text
 * @returns {Record<string, string> | undefined}
 */
export function parseCustomHeadersText(text) {
  const raw = trimmed(text);
  if (raw === "") return undefined;

  if (raw.startsWith("{") || raw.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`自定义请求头不是合法 JSON：${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("自定义请求头必须是 JSON 对象（{ \"X-Foo\": \"Bar\" }）");
    }
    return normalizeHeadersObject(parsed);
  }

  const headers = {};
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) {
      throw new Error(`自定义请求头第 ${index + 1} 行缺少冒号（应为 Header-Name: Value）：${line}`);
    }
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!name) throw new Error(`自定义请求头第 ${index + 1} 行缺少名称`);
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) {
      throw new Error(`自定义请求头名称含非法字符（不能有空白）：${name}`);
    }
    if (!value) throw new Error(`自定义请求头「${name}」缺少值`);
    assertNotMasked(value, `自定义请求头「${name}」的值`);
    headers[name] = value;
  }
  return headers;
}

/**
 * 请求头对象 → 多行 `Key: Value` 文本（空对象 / 非对象 → 空串）。
 * @param {unknown} headers
 * @returns {string}
 */
export function formatCustomHeadersText(headers) {
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return "";
  const lines = [];
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue;
    lines.push(`${key}: ${String(value)}`);
  }
  return lines.join("\n");
}

/**
 * 额外请求体文本解析：空串返回 undefined；其余必须是 JSON 普通对象（非数组 / 原始值）。
 * @param {unknown} text
 * @returns {Record<string, unknown> | undefined}
 */
export function parseExtraBodyText(text) {
  const raw = trimmed(text);
  if (raw === "") return undefined;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`额外请求体必须是合法 JSON：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("额外请求体必须是 JSON 对象（不能是数组或原始值）");
  }
  return parsed;
}

/** 额外请求体的对象 / 文本双形态归一。 */
function normalizeExtraBody(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input === "string") return parseExtraBodyText(input);
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("额外请求体必须是 JSON 对象（不能是数组或原始值）");
  }
  return input;
}

/**
 * 可选数字解析：空串返回 undefined；非法 / 越界抛清晰错误。
 * @param {unknown} text
 * @param {string} field 字段中文名（进错误消息）
 * @param {{min?: number, max?: number, integer?: boolean}} [options]
 * @returns {number | undefined}
 */
export function parseOptionalNumber(text, field, options = {}) {
  const { min, max, integer = false } = options;
  const raw = trimmed(text);
  if (raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${field}必须是数字`);
  if (integer && !Number.isInteger(value)) throw new Error(`${field}必须是整数`);
  if (min !== undefined && value < min) throw new Error(`${field}不能小于 ${min}`);
  if (max !== undefined && value > max) throw new Error(`${field}不能大于 ${max}`);
  return value;
}

/**
 * 新增密钥请求体（POST /api/secrets）：{kind, value, label}。
 * @param {{label: string, value: string, kind?: string}} form 表单原始值
 */
export function buildSecretWriteBody({ label, value, kind = SECRET_KIND }) {
  const v = trimmed(value);
  if (!v) throw new Error("密钥值不能为空");
  assertNotMasked(v, "密钥值");
  return { kind: requireNonEmpty(kind, "密钥分类"), value: v, label: requireNonEmpty(label, "密钥标签") };
}

/**
 * 重命名请求体（POST /api/secrets/:kind/:id/rename）：{label}。
 * @param {{label: string}} form
 */
export function buildSecretRenameBody({ label }) {
  return { label: requireNonEmpty(label, "密钥标签") };
}

/**
 * preset 表单 → ApiPreset payload（POST /api/presets 的 preset 字段）。
 * @param {object} form
 * @param {string} [form.id] 编辑模式携带；新建省略（服务端生成）
 * @param {string} form.name
 * @param {string} form.provider
 * @param {string} form.baseUrl
 * @param {string} form.model
 * @param {string} [form.secretKind] 缺省 "deepseek"
 * @param {string} [form.secretId] 留空 = 省略（解析时用该 kind 的 active secret）
 * @param {string|boolean} [form.jsonMode] 三态："" = 省略；"true"/true = 开；"false"/false = 关
 * @param {string} [form.reasoningEffort] 留空 = 省略
 * @param {string} [form.protocol] OpenAI 兼容 / anthropic / google，留空 = 省略（服务端按 provider 推导）
 * @param {string} [form.authMode] default / bearer / header / none，留空 = 省略
 * @param {string} [form.authHeaderName] authMode === "header" 时必填
 * @param {object|string} [form.customHeaders] 请求头对象或每行 Key: Value 文本
 * @param {string|number} [form.temperature] 0–2
 * @param {string|number} [form.maxTokens] ≥1 整数
 * @param {string|number} [form.topP] 0–1
 * @param {string|number} [form.frequencyPenalty] -2–2
 * @param {string|number} [form.presencePenalty] -2–2
 * @param {string|number} [form.thinkingBudget] ≥0 整数（Claude / Gemini 思维预算）
 * @param {string} [form.extraBody] 额外请求体对象或 JSON 对象文本
 * @param {string} [form.sourceId] 权威来源 id；给出时 provider / baseUrl / protocol / secretKind 自动推导
 * @param {string} [form.region] 多站点来源的站点 id / Vertex 地区
 * @param {string} [form.vertexProjectId] Google Vertex AI 项目 ID
 * @param {string} [form.vertexAuthMode] express（快速模式）/ full（完整模式）
 * @param {string} [form.proxyPresetId] 反向代理预设引用
 * @param {string} [form.proxyUrl] 反向代理服务器 URL
 */
export function buildPresetPayload(form) {
  const sourceId = trimmed(form.sourceId);
  if (sourceId === "") {
    // 兼容旧调用：完全沿用原逻辑（provider / baseUrl / protocol / authMode 均由表单给出）
    const name = requireNonEmpty(form.name, "预设名称");
    const provider = requireNonEmpty(form.provider, "provider");
    const baseUrl = requireNonEmpty(form.baseUrl, "baseUrl");
    const model = requireNonEmpty(form.model, "model");
    return buildPresetPayloadCore(form, {
      name,
      provider,
      baseUrl,
      model,
      secretKind: trimmed(form.secretKind) || SECRET_KIND,
      protocol: parseProtocol(form.protocol),
      authMode: parseAuthMode(form.authMode),
      authHeaderName: trimmed(form.authHeaderName),
    });
  }

  const source = getAiSource(sourceId);
  const name = requireNonEmpty(form.name, "预设名称");
  const model = requireNonEmpty(form.model, "model");
  const region = trimmed(form.region);
  const vertexAuthMode = trimmed(form.vertexAuthMode);
  const vertexProjectId = trimmed(form.vertexProjectId);
  const proxyPresetId = trimmed(form.proxyPresetId);
  const proxyUrl = trimmed(form.proxyUrl);
  const baseUrl = resolveSourceBaseUrl({
    sourceId: source.id,
    region,
    vertexProjectId,
    vertexAuthMode,
    baseUrl: form.baseUrl,
  });
  const payload = buildPresetPayloadCore(form, {
    name,
    provider: source.provider,
    baseUrl,
    model,
    secretKind: source.secretKind,
    protocol: source.protocol,
    authMode: sourceAuthMode(source, vertexAuthMode, form.authMode),
    authHeaderName: trimmed(form.authHeaderName),
  });
  for (const [value, field] of [
    [source.id, "sourceId"],
    [region, "region"],
    [vertexProjectId, "vertexProjectId"],
    [vertexAuthMode, "vertexAuthMode"],
    [proxyPresetId, "代理预设引用"],
    [proxyUrl, "代理服务器 URL"],
  ]) {
    assertNotMasked(value, field);
  }
  payload.sourceId = source.id;
  if (region) payload.region = region;
  if (vertexProjectId) payload.vertexProjectId = vertexProjectId;
  if (vertexAuthMode) payload.vertexAuthMode = vertexAuthMode;
  if (proxyPresetId) payload.proxyPresetId = proxyPresetId;
  if (proxyUrl) payload.proxyUrl = proxyUrl;
  return payload;
}

/**
 * preset payload 公共装配：连接字段已由调用方解析，这里只做校验 / 采样 / 高级透传。
 * @param {object} form 原始表单
 * @param {{name: string, provider: string, baseUrl: string, model: string, secretKind: string,
 *          protocol?: string, authMode?: string, authHeaderName: string}} connection
 * @returns {object}
 */
function buildPresetPayloadCore(form, connection) {
  const {
    name,
    provider,
    baseUrl,
    model,
    secretKind,
    protocol,
    authMode,
    authHeaderName,
  } = connection;
  const secretId = trimmed(form.secretId);
  const reasoningEffort = trimmed(form.reasoningEffort);
  for (const [v, field] of [
    [name, "预设名称"],
    [provider, "provider"],
    [baseUrl, "baseUrl"],
    [model, "model"],
    [secretId, "secret 引用"],
    [reasoningEffort, "reasoningEffort"],
    [authHeaderName, "认证头名称"],
  ]) {
    assertNotMasked(v, field);
  }
  if (authMode === "header" && !authHeaderName) {
    throw new Error("认证模式为自定义认证头时必须填写认证头名称（authHeaderName）");
  }

  const payload = { name, provider, baseUrl, model, secretKind };
  if (form.id) payload.id = String(form.id);
  if (secretId) payload.secretId = secretId;
  if (form.jsonMode === true || form.jsonMode === "true") payload.jsonMode = true;
  else if (form.jsonMode === false || form.jsonMode === "false") payload.jsonMode = false;
  // "" / undefined = 三态留空 → 省略（服务端默认关）
  if (reasoningEffort) payload.reasoningEffort = reasoningEffort;
  if (protocol !== undefined) payload.protocol = protocol;
  if (authMode !== undefined) payload.authMode = authMode;
  if (authHeaderName) payload.authHeaderName = authHeaderName;

  const customHeaders = form.customHeaders === undefined || form.customHeaders === null
    ? undefined
    : typeof form.customHeaders === "string"
      ? parseCustomHeadersText(form.customHeaders)
      : normalizeHeadersObject(form.customHeaders);
  if (customHeaders !== undefined) payload.customHeaders = customHeaders;

  const temperature = parseOptionalNumber(form.temperature, "temperature", { min: 0, max: 2 });
  const maxTokens = parseOptionalNumber(form.maxTokens, "maxTokens", { min: 1, integer: true });
  const topP = parseOptionalNumber(form.topP, "topP", { min: 0, max: 1 });
  const frequencyPenalty = parseOptionalNumber(form.frequencyPenalty, "frequencyPenalty", { min: -2, max: 2 });
  const presencePenalty = parseOptionalNumber(form.presencePenalty, "presencePenalty", { min: -2, max: 2 });
  const thinkingBudget = parseOptionalNumber(form.thinkingBudget, "thinkingBudget", { min: 0, integer: true });
  if (temperature !== undefined) payload.temperature = temperature;
  if (maxTokens !== undefined) payload.maxTokens = maxTokens;
  if (topP !== undefined) payload.topP = topP;
  if (frequencyPenalty !== undefined) payload.frequencyPenalty = frequencyPenalty;
  if (presencePenalty !== undefined) payload.presencePenalty = presencePenalty;
  if (thinkingBudget !== undefined) payload.thinkingBudget = thinkingBudget;

  const extraBody = normalizeExtraBody(form.extraBody);
  if (extraBody !== undefined) payload.extraBody = extraBody;
  return payload;
}

/**
 * 探针公共字段（模型列表 / 连通性测试共用）：
 * 协议与认证缺省补 openai / default；密钥优先级交给服务端（temp apiKey > secretId > active）。
 * 给出 sourceId 时官方端点 / 协议 / provider / 密钥分类自动推导，并透传反向代理字段。
 * @param {object} form
 * @param {string} [form.presetId]
 * @param {string} [form.sourceId] 权威来源 id（给出时忽略 protocol / provider / baseUrl）
 * @param {string} [form.region]
 * @param {string} [form.vertexProjectId]
 * @param {string} [form.vertexAuthMode]
 * @param {string} [form.protocol]
 * @param {string} form.provider
 * @param {string} form.baseUrl
 * @param {string} [form.secretKind]
 * @param {string} [form.secretId]
 * @param {string} [form.apiKey] 临时密钥（仅本次请求，绝不落盘）
 * @param {string} [form.authMode]
 * @param {string} [form.authHeaderName]
 * @param {object|string} [form.customHeaders]
 * @param {string} [form.proxyPresetId]
 * @param {string} [form.proxyUrl]
 * @param {string} [form.proxyPassword] 反代密码（仅本次请求，绝不落盘）
 */
function buildProbeBase(form) {
  const presetId = trimmed(form.presetId);
  const sourceId = trimmed(form.sourceId);
  const source = sourceId === "" ? null : getAiSource(sourceId);
  let protocol;
  let provider;
  let baseUrl;
  let secretKind;
  let authMode;
  if (source === null) {
    protocol = parseProtocol(form.protocol) ?? "openai";
    provider = requireNonEmpty(form.provider, "provider");
    baseUrl = requireNonEmpty(form.baseUrl, "baseUrl");
    secretKind = trimmed(form.secretKind) || SECRET_KIND;
    authMode = parseAuthMode(form.authMode) ?? "default";
  } else {
    protocol = source.protocol;
    provider = source.provider;
    baseUrl = resolveSourceBaseUrl({
      sourceId: source.id,
      region: form.region,
      vertexProjectId: form.vertexProjectId,
      vertexAuthMode: form.vertexAuthMode,
      baseUrl: form.baseUrl,
    });
    secretKind = source.secretKind;
    authMode = sourceAuthMode(source, form.vertexAuthMode, form.authMode);
  }
  const secretId = trimmed(form.secretId);
  const apiKey = trimmed(form.apiKey);
  const authHeaderName = trimmed(form.authHeaderName);
  const proxyPresetId = trimmed(form.proxyPresetId);
  const proxyUrl = trimmed(form.proxyUrl);
  const proxyPassword = trimmed(form.proxyPassword);
  for (const [v, field] of [
    [provider, "provider"],
    [baseUrl, "baseUrl"],
    [secretId, "secret 引用"],
    [apiKey, "临时 API 密钥"],
    [authHeaderName, "认证头名称"],
    [proxyPresetId, "代理预设引用"],
    [proxyUrl, "代理服务器 URL"],
    [proxyPassword, "代理密码"],
  ]) {
    assertNotMasked(v, field);
  }
  if (authMode === "header" && !authHeaderName) {
    throw new Error("认证模式为自定义认证头时必须填写认证头名称（authHeaderName）");
  }

  const body = { protocol, provider, baseUrl, secretKind, authMode };
  if (presetId) body.presetId = presetId;
  if (secretId) body.secretId = secretId;
  if (apiKey) body.apiKey = apiKey;
  if (authHeaderName) body.authHeaderName = authHeaderName;
  if (proxyPresetId) body.proxyPresetId = proxyPresetId;
  if (proxyUrl) body.proxyUrl = proxyUrl;
  if (proxyPassword) body.proxyPassword = proxyPassword;

  const customHeaders = form.customHeaders === undefined || form.customHeaders === null
    ? undefined
    : typeof form.customHeaders === "string"
      ? parseCustomHeadersText(form.customHeaders)
      : normalizeHeadersObject(form.customHeaders);
  if (customHeaders !== undefined) body.customHeaders = customHeaders;
  return body;
}

/**
 * 模型列表请求体（POST /api/presets/models）：服务端按已存预设补全，表单值临时覆盖。
 * @param {object} form 同 buildProbeBase；model 不参与
 */
export function buildModelsFetchBody(form) {
  return buildProbeBase(form);
}

/**
 * 连通性测试请求体（POST /api/presets/test）：探针公共字段 + model 必填 + 可选采样参数。
 * @param {object} form 同 buildProbeBase 外加 model 与采样字段
 */
export function buildConnectionTestBody(form) {
  const body = buildProbeBase(form);
  const model = requireNonEmpty(form.model, "model");
  assertNotMasked(model, "model");
  const reasoningEffort = trimmed(form.reasoningEffort);
  assertNotMasked(reasoningEffort, "reasoningEffort");

  const payload = { ...body, model };
  if (form.jsonMode === true || form.jsonMode === "true") payload.jsonMode = true;
  else if (form.jsonMode === false || form.jsonMode === "false") payload.jsonMode = false;
  if (reasoningEffort) payload.reasoningEffort = reasoningEffort;

  const temperature = parseOptionalNumber(form.temperature, "temperature", { min: 0, max: 2 });
  const maxTokens = parseOptionalNumber(form.maxTokens, "maxTokens", { min: 1, integer: true });
  const topP = parseOptionalNumber(form.topP, "topP", { min: 0, max: 1 });
  const frequencyPenalty = parseOptionalNumber(form.frequencyPenalty, "frequencyPenalty", { min: -2, max: 2 });
  const presencePenalty = parseOptionalNumber(form.presencePenalty, "presencePenalty", { min: -2, max: 2 });
  const thinkingBudget = parseOptionalNumber(form.thinkingBudget, "thinkingBudget", { min: 0, integer: true });
  if (temperature !== undefined) payload.temperature = temperature;
  if (maxTokens !== undefined) payload.maxTokens = maxTokens;
  if (topP !== undefined) payload.topP = topP;
  if (frequencyPenalty !== undefined) payload.frequencyPenalty = frequencyPenalty;
  if (presencePenalty !== undefined) payload.presencePenalty = presencePenalty;
  if (thinkingBudget !== undefined) payload.thinkingBudget = thinkingBudget;

  const extraBody = normalizeExtraBody(form.extraBody);
  if (extraBody !== undefined) payload.extraBody = extraBody;
  return payload;
}

/**
 * 模型分配 patch（PUT /api/config）：agentPresets 整体替换——
 * 未选（""）的功能模块 key 不出现 = 不再指定（secondary 未指定 = 服务端回落到 character 的分配；
 * skill 未指定 = 服务端回落到 gm 的分配）。
 * @param {{character?: string, secondary?: string, gm?: string, prose?: string, skill?: string}} selected 五个下拉的当前值
 */
export function buildAgentPresetsPatch(selected) {
  const agentPresets = {};
  for (const kind of ["character", "secondary", "gm", "prose", "skill"]) {
    const v = trimmed(selected[kind]);
    if (v) agentPresets[kind] = v;
  }
  return { agentPresets };
}

/**
 * 反向代理预设 patch（PUT /api/config）：整体替换（空表 = 清空）。
 * 每条预设 {id, name, url, secretId?}；密码永远以 secretId 引用，不落明文。
 * @param {Array<{id?: string, name?: string, url?: string, secretId?: string}>} proxyPresets
 */
export function buildProxyPresetsPatch(proxyPresets) {
  const list = Array.isArray(proxyPresets) ? proxyPresets : [];
  const next = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const id = trimmed(item.id);
    const name = trimmed(item.name);
    const url = trimmed(item.url);
    if (!id) throw new Error("代理预设缺少 id");
    if (!name) throw new Error("代理预设名称不能为空");
    if (!url) throw new Error("代理服务器 URL 不能为空");
    assertNotMasked(url, "代理服务器 URL");
    const entry = { id, name, url };
    const secretId = trimmed(item.secretId);
    if (secretId) {
      assertNotMasked(secretId, "代理密码引用");
      entry.secretId = secretId;
    }
    next.push(entry);
  }
  return { proxyPresets: next };
}

/**
 * 运行设置 patch（PUT /api/config）：留空 = 保持不变（字段不出现）。
 * @param {{proseWindowTurns?: string, gmIntervalCycles?: string}} form 表单原始字符串
 */
export function buildSettingsPatch(form) {
  const patch = {};
  const pw = trimmed(form.proseWindowTurns);
  if (pw !== "") {
    const n = Number(pw);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error("正文滑窗轮数必须是 ≥0 的整数");
    }
    patch.proseWindowTurns = n;
  }
  const gm = trimmed(form.gmIntervalCycles);
  if (gm !== "") {
    const n = Number(gm);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error("GM 强制间隔必须是 ≥1 的整数");
    }
    patch.gmIntervalCycles = n;
  }
  return patch;
}
