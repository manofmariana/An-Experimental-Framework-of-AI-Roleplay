/**
 * web/views/config-form.js 单元测试（unit 层）：
 * 零 IO 纯逻辑——patch/payload 构造语义：
 * - settings patch：留空字段不出现（保持不变）、非法值（非整数/越界）拒构造；
 * - 掩码防呆：形如服务端掩码（"****3456" / 含 "…"）的值一律拒构造抛错；
 * - preset payload：必填校验、jsonMode 三态（留空省略/true/false）、secretId 留空省略、
 *   编辑模式携带 id；
 * - 三协议 / 认证模式 / 采样参数 / 自定义请求头 / 额外请求体；
 * - 模型列表与连通性测试探针 body；
 * - 模型分配 patch：agentPresets 整体替换（未选 key 不出现 = 不再指定）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AI_SOURCES,
  AUTH_MODES,
  LLM_PROTOCOLS,
  PROVIDER_TEMPLATES,
  buildAgentPresetsPatch,
  buildConnectionTestBody,
  buildModelsFetchBody,
  buildPresetPayload,
  buildProxyPresetsPatch,
  buildSecretRenameBody,
  buildSecretWriteBody,
  buildSettingsPatch,
  formatCustomHeadersText,
  getAiSource,
  inferSourceIdFromPreset,
  isMaskedValue,
  parseCustomHeadersText,
  parseExtraBodyText,
  parseOptionalNumber,
  resolveSourceBaseUrl,
} from "../web/views/config-form.js";

describe("isMaskedValue 掩码特征判定", () => {
  it("识别服务端掩码形状与放宽特征", () => {
    assert.equal(isMaskedValue("****3456"), true); // 服务端掩码
    assert.equal(isMaskedValue("****"), true); // 短值整体掩码
    assert.equal(isMaskedValue("sk-…9f"), true); // 省略号特征
    assert.equal(isMaskedValue("abcdef****xx"), true); // 任意位置的连续 4 星
    assert.equal(isMaskedValue("sk-realkey1234567890"), false);
    assert.equal(isMaskedValue("a***b"), false); // 3 星不算
    assert.equal(isMaskedValue(""), false);
    assert.equal(isMaskedValue(undefined), false);
    assert.equal(isMaskedValue(42), false);
  });
});

describe("buildSecretWriteBody 新增密钥", () => {
  it("构造 {kind, value, label}，kind 缺省 deepseek", () => {
    assert.deepEqual(buildSecretWriteBody({ label: " 主力 ", value: " sk-abc " }), {
      kind: "deepseek",
      value: "sk-abc",
      label: "主力",
    });
  });

  it("掩码值拒构造（防止把公共视图的掩码写回成新 key）", () => {
    assert.throws(() => buildSecretWriteBody({ label: "x", value: "****3456" }), /掩码/);
    assert.throws(() => buildSecretWriteBody({ label: "x", value: "sk-…9f" }), /掩码/);
  });

  it("空值/空标签拒构造", () => {
    assert.throws(() => buildSecretWriteBody({ label: "x", value: "  " }), /密钥值不能为空/);
    assert.throws(() => buildSecretWriteBody({ label: " ", value: "sk-abc" }), /密钥标签不能为空/);
  });

  it("支持自定义密钥分类（多分类密钥库）", () => {
    assert.deepEqual(buildSecretWriteBody({ label: "Claude", value: "sk-ant-1", kind: " anthropic " }), {
      kind: "anthropic",
      value: "sk-ant-1",
      label: "Claude",
    });
    assert.throws(() => buildSecretWriteBody({ label: "x", value: "sk-abc", kind: " " }), /密钥分类不能为空/);
  });
});

describe("buildSecretRenameBody 重命名", () => {
  it("构造 {label}；空标签拒构造", () => {
    assert.deepEqual(buildSecretRenameBody({ label: " 备用 key " }), { label: "备用 key" });
    assert.throws(() => buildSecretRenameBody({ label: "" }), /密钥标签不能为空/);
  });
});

describe("协议 / 认证 / 快捷模板常量", () => {
  it("LLM_PROTOCOLS = 三大官方原生协议", () => {
    assert.deepEqual(
      LLM_PROTOCOLS.map((item) => item.id),
      ["openai", "anthropic", "google"],
    );
    assert.deepEqual(
      LLM_PROTOCOLS.map((item) => item.label),
      ["OpenAI 兼容协议", "Anthropic Claude 原生", "Google Gemini 原生"],
    );
  });

  it("AUTH_MODES = 四态认证", () => {
    assert.deepEqual(
      AUTH_MODES.map((item) => item.id),
      ["default", "bearer", "header", "none"],
    );
    assert.deepEqual(
      AUTH_MODES.map((item) => item.label),
      ["协议默认认证头", "Bearer Token", "自定义认证头", "无需密钥（本地反代/Ollama）"],
    );
  });

  it("PROVIDER_TEMPLATES = 酒馆式一键填充模板（7 个）", () => {
    assert.equal(PROVIDER_TEMPLATES.length, 7);
    const byId = new Map(PROVIDER_TEMPLATES.map((template) => [template.id, template]));

    assert.deepEqual(
      {
        provider: byId.get("deepseek")?.provider,
        protocol: byId.get("deepseek")?.protocol,
        baseUrl: byId.get("deepseek")?.baseUrl,
        model: byId.get("deepseek")?.model,
      },
      {
        provider: "deepseek",
        protocol: "openai",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-chat",
      },
    );
    assert.equal(byId.get("openai")?.baseUrl, "https://api.openai.com/v1");
    assert.equal(byId.get("openai")?.model, "gpt-4o");
    assert.equal(byId.get("anthropic")?.protocol, "anthropic");
    assert.equal(byId.get("anthropic")?.baseUrl, "https://api.anthropic.com");
    assert.equal(byId.get("anthropic")?.model, "claude-sonnet-4-20250514");
    assert.equal(byId.get("google")?.protocol, "google");
    assert.equal(byId.get("google")?.baseUrl, "https://generativelanguage.googleapis.com");
    assert.equal(byId.get("google")?.model, "gemini-2.5-pro");
    assert.equal(byId.get("openrouter")?.baseUrl, "https://openrouter.ai/api/v1");
    assert.equal(byId.get("openrouter")?.model, "anthropic/claude-sonnet-4");
    assert.equal(byId.get("siliconflow")?.baseUrl, "https://api.siliconflow.cn/v1");
    assert.equal(byId.get("siliconflow")?.model, "deepseek-ai/DeepSeek-V3");
    assert.equal(byId.get("local-proxy")?.authMode, "none");
    assert.equal(byId.get("local-proxy")?.baseUrl, "http://127.0.0.1:8080/v1");

    for (const template of PROVIDER_TEMPLATES) {
      assert.ok(template.label.length > 0, `${template.id} 缺少 label`);
      assert.ok(template.secretKind.length > 0, `${template.id} 缺少 secretKind`);
      assert.ok(
        LLM_PROTOCOLS.some((protocol) => protocol.id === template.protocol),
        `${template.id} protocol 非法`,
      );
      assert.ok(
        AUTH_MODES.some((mode) => mode.id === template.authMode),
        `${template.id} authMode 非法`,
      );
    }
  });
});

describe("buildPresetPayload 预设表单 → payload", () => {
  const base = {
    name: "ds-chat",
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
  };

  it("新建：id/secretId/jsonMode/reasoningEffort 留空一律省略", () => {
    const payload = buildPresetPayload({ ...base, secretId: "", jsonMode: "", reasoningEffort: " " });
    assert.deepEqual(payload, { ...base, secretKind: "deepseek" });
  });

  it("编辑模式携带 id；secretId/jsonMode/reasoningEffort 有值即带上", () => {
    const payload = buildPresetPayload({
      ...base,
      id: "p1",
      secretId: "s9",
      jsonMode: "true",
      reasoningEffort: "high",
    });
    assert.deepEqual(payload, {
      ...base,
      id: "p1",
      secretKind: "deepseek",
      secretId: "s9",
      jsonMode: true,
      reasoningEffort: "high",
    });
  });

  it("jsonMode 三态：留空省略 / true 开 / false 显式关", () => {
    assert.equal(buildPresetPayload({ ...base, jsonMode: "" }).jsonMode, undefined);
    assert.equal(buildPresetPayload({ ...base, jsonMode: "true" }).jsonMode, true);
    assert.equal(buildPresetPayload({ ...base, jsonMode: "false" }).jsonMode, false);
    assert.equal(buildPresetPayload({ ...base, jsonMode: true }).jsonMode, true);
    assert.equal(buildPresetPayload({ ...base, jsonMode: false }).jsonMode, false);
  });

  it("必填字段为空拒构造", () => {
    for (const key of ["name", "provider", "baseUrl", "model"]) {
      assert.throws(() => buildPresetPayload({ ...base, [key]: " " }), /不能为空/);
    }
  });

  it("掩码值出现在任意字段即拒构造", () => {
    assert.throws(() => buildPresetPayload({ ...base, baseUrl: "https://****" }), /掩码/);
    assert.throws(() => buildPresetPayload({ ...base, secretId: "****3456" }), /掩码/);
    assert.throws(() => buildPresetPayload({ ...base, reasoningEffort: "h…" }), /掩码/);
  });

  it("三协议 protocol 均原样带出", () => {
    for (const protocol of ["openai", "anthropic", "google"]) {
      assert.equal(buildPresetPayload({ ...base, protocol }).protocol, protocol);
    }
  });

  it("非法 protocol / authMode 拒构造", () => {
    assert.throws(() => buildPresetPayload({ ...base, protocol: "azure" }), /protocol 必须是/);
    assert.throws(() => buildPresetPayload({ ...base, authMode: "oauth" }), /authMode 必须是/);
  });

  it("authMode = none（免密钥本地反代）可保存", () => {
    assert.equal(buildPresetPayload({ ...base, authMode: "none", secretId: "" }).authMode, "none");
  });

  it("authMode = header 必须有 authHeaderName", () => {
    assert.throws(
      () => buildPresetPayload({ ...base, authMode: "header" }),
      /必须填写认证头名称/,
    );
    assert.deepEqual(
      {
        authMode: buildPresetPayload({ ...base, authMode: "header", authHeaderName: "X-Api-Key" }).authMode,
        authHeaderName: buildPresetPayload({
          ...base,
          authMode: "header",
          authHeaderName: "X-Api-Key",
        }).authHeaderName,
      },
      { authMode: "header", authHeaderName: "X-Api-Key" },
    );
  });

  it("采样参数：数字文本转 number 并原样带出", () => {
    const payload = buildPresetPayload({
      ...base,
      temperature: "0.7",
      maxTokens: "4096",
      topP: "0.9",
      frequencyPenalty: "-0.5",
      presencePenalty: "0.25",
      thinkingBudget: "2048",
    });
    assert.equal(payload.temperature, 0.7);
    assert.equal(payload.maxTokens, 4096);
    assert.equal(payload.topP, 0.9);
    assert.equal(payload.frequencyPenalty, -0.5);
    assert.equal(payload.presencePenalty, 0.25);
    assert.equal(payload.thinkingBudget, 2048);
  });

  it("采样参数边界：留空省略、越界 / 非整数拒构造", () => {
    const payload = buildPresetPayload({
      ...base,
      temperature: "",
      maxTokens: " ",
      topP: "",
      frequencyPenalty: "",
      presencePenalty: "",
      thinkingBudget: "",
    });
    for (const key of ["temperature", "maxTokens", "topP", "frequencyPenalty", "presencePenalty", "thinkingBudget"]) {
      assert.equal((payload as unknown as Record<string, unknown>)[key], undefined);
    }
    assert.throws(() => buildPresetPayload({ ...base, temperature: "2.1" }), /不能大于 2/);
    assert.throws(() => buildPresetPayload({ ...base, temperature: "-0.1" }), /不能小于 0/);
    assert.throws(() => buildPresetPayload({ ...base, topP: "1.5" }), /不能大于 1/);
    assert.throws(() => buildPresetPayload({ ...base, frequencyPenalty: "-3" }), /不能小于 -2/);
    assert.throws(() => buildPresetPayload({ ...base, presencePenalty: "3" }), /不能大于 2/);
    assert.throws(() => buildPresetPayload({ ...base, maxTokens: "1.5" }), /必须是整数/);
    assert.throws(() => buildPresetPayload({ ...base, thinkingBudget: "-1" }), /不能小于 0/);
  });

  it("customHeaders：K-V 文本 / JSON 对象两种入参", () => {
    const fromText = buildPresetPayload({
      ...base,
      customHeaders: "X-Foo: Bar\nHTTP-Referer: https://example.com",
    });
    assert.deepEqual(fromText.customHeaders, {
      "X-Foo": "Bar",
      "HTTP-Referer": "https://example.com",
    });
    const fromObject = buildPresetPayload({ ...base, customHeaders: { "X-Foo": "Bar" } });
    assert.deepEqual(fromObject.customHeaders, { "X-Foo": "Bar" });
    assert.equal(buildPresetPayload({ ...base, customHeaders: "  " }).customHeaders, undefined);
  });

  it("customHeaders 掩码 / 非法行 / 非字符串值拒构造", () => {
    assert.throws(
      () => buildPresetPayload({ ...base, customHeaders: "X-Key: ****3456" }),
      /掩码/,
    );
    assert.throws(() => buildPresetPayload({ ...base, customHeaders: "NoColon" }), /缺少冒号/);
    assert.throws(
      () => buildPresetPayload({ ...base, customHeaders: { "X-Key": 42 } as unknown as Record<string, string> }),
      /必须是字符串/,
    );
  });

  it("extraBody：JSON 文本 / 对象两种入参；数组与原始值拒构造", () => {
    assert.deepEqual(buildPresetPayload({ ...base, extraBody: '{"seed":42}' }).extraBody, { seed: 42 });
    assert.deepEqual(buildPresetPayload({ ...base, extraBody: { seed: 7 } }).extraBody, { seed: 7 });
    assert.equal(buildPresetPayload({ ...base, extraBody: "" }).extraBody, undefined);
    assert.throws(() => buildPresetPayload({ ...base, extraBody: "[1,2]" }), /JSON 对象/);
    assert.throws(() => buildPresetPayload({ ...base, extraBody: "42" }), /JSON 对象/);
  });
});

describe("parseCustomHeadersText 自定义请求头文本", () => {
  it("每行 Key: Value（值里允许冒号）", () => {
    assert.deepEqual(parseCustomHeadersText("X-Foo: Bar\nAuthorization: Bearer a:b"), {
      "X-Foo": "Bar",
      Authorization: "Bearer a:b",
    });
  });

  it("JSON 对象", () => {
    assert.deepEqual(parseCustomHeadersText('{ "X-Foo": "Bar", "X-Num": "1" }'), {
      "X-Foo": "Bar",
      "X-Num": "1",
    });
    assert.deepEqual(parseCustomHeadersText("{}"), {});
  });

  it("空串返回 undefined", () => {
    assert.equal(parseCustomHeadersText(""), undefined);
    assert.equal(parseCustomHeadersText("  \n \r\n "), undefined);
    assert.equal(parseCustomHeadersText(undefined), undefined);
  });

  it("掩码值拒构造", () => {
    assert.throws(() => parseCustomHeadersText("X-Key: ****3456"), /掩码/);
    assert.throws(() => parseCustomHeadersText('{"X-Key":"sk-…9f"}'), /掩码/);
  });

  it("非法行 / 非法名称 / 空值抛清晰错误", () => {
    assert.throws(() => parseCustomHeadersText("NoColonHere"), /缺少冒号/);
    assert.throws(() => parseCustomHeadersText(": value"), /缺少名称/);
    assert.throws(() => parseCustomHeadersText("Bad Name: value"), /非法字符/);
    assert.throws(() => parseCustomHeadersText("X-Empty:"), /缺少值/);
  });

  it("非法 JSON / 数组 / 非字符串值抛清晰错误", () => {
    assert.throws(() => parseCustomHeadersText("{bad}"), /合法 JSON/);
    assert.throws(() => parseCustomHeadersText("[1,2]"), /JSON 对象/);
    assert.throws(() => parseCustomHeadersText('{"X-Num": 1}'), /必须是字符串/);
  });
});

describe("formatCustomHeadersText 请求头对象 → 文本", () => {
  it("多行 Key: Value", () => {
    assert.equal(formatCustomHeadersText({ "X-Foo": "Bar", "X-Num": "1" }), "X-Foo: Bar\nX-Num: 1");
  });

  it("空对象 / 非对象 → 空串", () => {
    assert.equal(formatCustomHeadersText({}), "");
    assert.equal(formatCustomHeadersText(undefined), "");
    assert.equal(formatCustomHeadersText("[1]"), "");
  });
});

describe("parseExtraBodyText 额外请求体", () => {
  it("空串返回 undefined；普通对象原样返回", () => {
    assert.equal(parseExtraBodyText(""), undefined);
    assert.equal(parseExtraBodyText("   "), undefined);
    assert.deepEqual(parseExtraBodyText('{"seed":42,"nested":{"a":1}}'), { seed: 42, nested: { a: 1 } });
    assert.deepEqual(parseExtraBodyText("{}"), {});
  });

  it("非法 JSON / 数组 / 原始值拒构造", () => {
    assert.throws(() => parseExtraBodyText("{oops}"), /合法 JSON/);
    assert.throws(() => parseExtraBodyText("[1,2]"), /JSON 对象/);
    assert.throws(() => parseExtraBodyText("42"), /JSON 对象/);
    assert.throws(() => parseExtraBodyText("null"), /JSON 对象/);
  });
});

describe("parseOptionalNumber 可选数字", () => {
  it("空串 → undefined；合法数字（含首尾空白）", () => {
    assert.equal(parseOptionalNumber("", "temperature"), undefined);
    assert.equal(parseOptionalNumber("  ", "temperature"), undefined);
    assert.equal(parseOptionalNumber(" 0.7 ", "temperature", { min: 0, max: 2 }), 0.7);
    assert.equal(parseOptionalNumber("0", "temperature", { min: 0, max: 2 }), 0);
    assert.equal(parseOptionalNumber(1.5, "topP", { min: 0, max: 2 }), 1.5);
  });

  it("非法数字 / 整数约束 / 上下界", () => {
    assert.throws(() => parseOptionalNumber("abc", "temperature"), /必须是数字/);
    assert.throws(() => parseOptionalNumber("Infinity", "temperature"), /必须是数字/);
    assert.throws(() => parseOptionalNumber("1.5", "maxTokens", { integer: true }), /必须是整数/);
    assert.throws(() => parseOptionalNumber("-1", "temperature", { min: 0 }), /不能小于 0/);
    assert.throws(() => parseOptionalNumber("3", "temperature", { max: 2 }), /不能大于 2/);
  });
});

describe("buildModelsFetchBody 模型列表请求体", () => {
  const probe = {
    protocol: "openai",
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    secretKind: "deepseek",
    authMode: "default",
  };

  it("构造探针公共字段（presetId/secretId/apiKey 有值即带）", () => {
    assert.deepEqual(
      buildModelsFetchBody({
        ...probe,
        presetId: "p1",
        secretId: "s1",
        apiKey: "sk-temp",
      }),
      {
        protocol: "openai",
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
        secretKind: "deepseek",
        authMode: "default",
        presetId: "p1",
        secretId: "s1",
        apiKey: "sk-temp",
      },
    );
  });

  it("缺省协议 / 认证 / 分类补默认值", () => {
    assert.deepEqual(
      buildModelsFetchBody({ provider: "local", baseUrl: "http://127.0.0.1:8080/v1" }),
      {
        protocol: "openai",
        provider: "local",
        baseUrl: "http://127.0.0.1:8080/v1",
        secretKind: "deepseek",
        authMode: "default",
      },
    );
  });

  it("免密钥 + 自定义请求头", () => {
    const body = buildModelsFetchBody({
      ...probe,
      authMode: "none",
      customHeaders: "HTTP-Referer: https://example.com",
    });
    assert.equal(body.authMode, "none");
    assert.deepEqual(body.customHeaders, { "HTTP-Referer": "https://example.com" });
  });

  it("authMode = header 必须带 authHeaderName", () => {
    assert.throws(
      () => buildModelsFetchBody({ ...probe, authMode: "header" }),
      /必须填写认证头名称/,
    );
    assert.equal(
      buildModelsFetchBody({ ...probe, authMode: "header", authHeaderName: "X-Api-Key" }).authHeaderName,
      "X-Api-Key",
    );
  });

  it("掩码值（apiKey / secretId / baseUrl）拒构造", () => {
    assert.throws(() => buildModelsFetchBody({ ...probe, apiKey: "****3456" }), /掩码/);
    assert.throws(() => buildModelsFetchBody({ ...probe, secretId: "sk-…9f" }), /掩码/);
    assert.throws(() => buildModelsFetchBody({ ...probe, baseUrl: "https://****" }), /掩码/);
  });

  it("必填 provider / baseUrl 与非法 protocol / authMode", () => {
    assert.throws(() => buildModelsFetchBody({ ...probe, provider: " " }), /不能为空/);
    assert.throws(() => buildModelsFetchBody({ ...probe, baseUrl: " " }), /不能为空/);
    assert.throws(() => buildModelsFetchBody({ ...probe, protocol: "azure" }), /protocol 必须是/);
    assert.throws(() => buildModelsFetchBody({ ...probe, authMode: "oauth" }), /authMode 必须是/);
  });
});

describe("buildConnectionTestBody 连通性测试请求体", () => {
  const probe = {
    protocol: "anthropic",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    secretKind: "anthropic",
    authMode: "default",
    model: "claude-sonnet-4-20250514",
  };

  it("model 必填，且带出连接字段", () => {
    assert.deepEqual(buildConnectionTestBody(probe), {
      protocol: "anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      secretKind: "anthropic",
      authMode: "default",
      model: "claude-sonnet-4-20250514",
    });
    assert.throws(() => buildConnectionTestBody({ ...probe, model: " " }), /model不能为空/);
  });

  it("可选采样参数全部带出（数字归一 + extraBody）", () => {
    const body = buildConnectionTestBody({
      ...probe,
      jsonMode: "true",
      reasoningEffort: "high",
      temperature: "0.7",
      maxTokens: "4096",
      topP: "0.9",
      frequencyPenalty: "0.2",
      presencePenalty: "-0.1",
      thinkingBudget: "1024",
      extraBody: '{"seed":42}',
    });
    assert.equal(body.jsonMode, true);
    assert.equal(body.reasoningEffort, "high");
    assert.equal(body.temperature, 0.7);
    assert.equal(body.maxTokens, 4096);
    assert.equal(body.topP, 0.9);
    assert.equal(body.frequencyPenalty, 0.2);
    assert.equal(body.presencePenalty, -0.1);
    assert.equal(body.thinkingBudget, 1024);
    assert.deepEqual(body.extraBody, { seed: 42 });
  });

  it("jsonMode 三态：留空省略 / true 开 / false 显式关", () => {
    assert.equal(buildConnectionTestBody({ ...probe, jsonMode: "" }).jsonMode, undefined);
    assert.equal(buildConnectionTestBody({ ...probe, jsonMode: "true" }).jsonMode, true);
    assert.equal(buildConnectionTestBody({ ...probe, jsonMode: false }).jsonMode, false);
  });

  it("authMode = none（本地反代）无需 apiKey；header 必须带认证头名", () => {
    assert.equal(buildConnectionTestBody({ ...probe, authMode: "none" }).authMode, "none");
    assert.throws(
      () => buildConnectionTestBody({ ...probe, authMode: "header" }),
      /必须填写认证头名称/,
    );
  });

  it("采样参数越界 / 非整数 / 掩码值拒构造", () => {
    assert.throws(() => buildConnectionTestBody({ ...probe, temperature: "3" }), /不能大于 2/);
    assert.throws(() => buildConnectionTestBody({ ...probe, maxTokens: "1.5" }), /必须是整数/);
    assert.throws(() => buildConnectionTestBody({ ...probe, thinkingBudget: "-1" }), /不能小于 0/);
    assert.throws(() => buildConnectionTestBody({ ...probe, model: "****3456" }), /掩码/);
    assert.throws(() => buildConnectionTestBody({ ...probe, apiKey: "****3456" }), /掩码/);
  });
});

describe("buildAgentPresetsPatch 模型分配 patch", () => {
  it("只带选中的功能模块；整体替换语义（未选 = 不再指定）", () => {
    assert.deepEqual(buildAgentPresetsPatch({ character: "p1", gm: "", prose: "p2" }), {
      agentPresets: { character: "p1", prose: "p2" },
    });
  });

  it("技能（skill）与次级单位（secondary）分配随 patch 带出", () => {
    assert.deepEqual(
      buildAgentPresetsPatch({ character: "p1", secondary: "p5", gm: "p2", prose: "p3", skill: "p4" }),
      { agentPresets: { character: "p1", secondary: "p5", gm: "p2", prose: "p3", skill: "p4" } },
    );
  });

  it("全部未选 → agentPresets 空表（全解绑）", () => {
    assert.deepEqual(buildAgentPresetsPatch({ character: "", gm: "", prose: "" }), {
      agentPresets: {},
    });
  });
});

describe("buildSettingsPatch 运行设置 patch", () => {
  it("留空字段不出现（保持不变）", () => {
    assert.deepEqual(buildSettingsPatch({ proseWindowTurns: "", gmIntervalCycles: " " }), {});
    assert.deepEqual(buildSettingsPatch({ proseWindowTurns: "8", gmIntervalCycles: "" }), {
      proseWindowTurns: 8,
    });
    assert.deepEqual(buildSettingsPatch({ proseWindowTurns: "0", gmIntervalCycles: "3" }), {
      proseWindowTurns: 0,
      gmIntervalCycles: 3,
    });
  });

  it("非法值拒构造（对齐旧页校验：gm_interval ≥1 整数）", () => {
    assert.throws(() => buildSettingsPatch({ gmIntervalCycles: "0" }), /GM 强制间隔必须是 ≥1 的整数/);
    assert.throws(() => buildSettingsPatch({ gmIntervalCycles: "1.5" }), /GM 强制间隔/);
    assert.throws(() => buildSettingsPatch({ gmIntervalCycles: "abc" }), /GM 强制间隔/);
    assert.throws(() => buildSettingsPatch({ proseWindowTurns: "-1" }), /正文滑窗轮数必须是 ≥0 的整数/);
    assert.throws(() => buildSettingsPatch({ proseWindowTurns: "2.5" }), /正文滑窗轮数/);
  });
});

describe("AI_SOURCES 权威来源表", () => {
  it("恰好 12 个来源，覆盖指定平台且顺序稳定", () => {
    assert.deepEqual(
      AI_SOURCES.map((source) => source.id),
      [
        "custom_openai",
        "google_ai_studio",
        "google_vertex",
        "claude",
        "openai",
        "xai",
        "glm",
        "minimax",
        "deepseek",
        "doubao",
        "openrouter",
        "siliconflow",
      ],
    );
    assert.deepEqual(
      AI_SOURCES.map((source) => source.label),
      [
        "OpenAI 兼容",
        "Google AI Studio",
        "Google Vertex AI",
        "Claude (Anthropic)",
        "OpenAI",
        "xAI (Grok)",
        "Z.AI (GLM)",
        "MiniMax",
        "DeepSeek",
        "豆包 (火山方舟 Doubao)",
        "OpenRouter",
        "硅基流动 (SiliconFlow)",
      ],
    );
  });

  it("协议 / provider / 密钥分类 / 是否需要手填端点", () => {
    assert.deepEqual(
      {
        protocol: getAiSource("google_ai_studio").protocol,
        provider: getAiSource("google_ai_studio").provider,
        secretKind: getAiSource("google_ai_studio").secretKind,
        needsBaseUrl: getAiSource("google_ai_studio").needsBaseUrl,
      },
      { protocol: "google", provider: "google", secretKind: "google", needsBaseUrl: false },
    );
    assert.equal(getAiSource("custom_openai").needsBaseUrl, true);
    assert.equal(getAiSource("custom_openai").defaultBaseUrl, "http://127.0.0.1:8080/v1");
    assert.equal(getAiSource("custom_openai").defaultModel, "");
    assert.equal(getAiSource("custom_openai").baseUrlPlaceholder, "https://your-endpoint.example/v1");
    assert.equal(getAiSource("claude").protocol, "anthropic");
    assert.equal(getAiSource("claude").defaultModel, "claude-sonnet-4-20250514");
    assert.equal(getAiSource("xai").defaultModel, "grok-3");
    assert.equal(getAiSource("doubao").defaultModel, "");
    assert.match(getAiSource("doubao").modelHint ?? "", /接入点 ID/);

    for (const source of AI_SOURCES) {
      assert.equal(source.needsBaseUrl, source.id === "custom_openai", `${source.id} needsBaseUrl 语义错误`);
      assert.ok(source.label.length > 0, `${source.id} 缺少 label`);
      assert.ok(
        LLM_PROTOCOLS.some((protocol) => protocol.id === source.protocol),
        `${source.id} protocol 非法`,
      );
      assert.ok(source.provider.length > 0, `${source.id} 缺少 provider`);
      assert.ok(source.secretKind.length > 0, `${source.id} 缺少 secretKind`);
      if (source.needsBaseUrl !== true) {
        assert.ok(
          typeof source.defaultBaseUrl === "string" ||
            source.vertex === true ||
            (Array.isArray(source.sites) && source.sites.length > 0),
          `${source.id} 缺少端点来源`,
        );
      }
    }
  });

  it("Vertex 专属字段与多站点来源", () => {
    const vertex = getAiSource("google_vertex");
    assert.equal(vertex.vertex, true);
    assert.equal(vertex.defaultRegion, "us-central1");
    assert.deepEqual(vertex.regions, [
      "us-central1",
      "global",
      "us-east5",
      "us-west1",
      "europe-west4",
      "asia-northeast1",
      "asia-southeast1",
    ]);
    assert.equal(vertex.defaultModel, "gemini-2.5-pro");

    assert.deepEqual(getAiSource("glm").sites, [
      { id: "cn", label: "国内站 (open.bigmodel.cn)", url: "https://open.bigmodel.cn/api/paas/v4" },
      { id: "intl", label: "国际站 (api.z.ai)", url: "https://api.z.ai/api/paas/v4" },
    ]);
    assert.deepEqual(getAiSource("minimax").sites, [
      { id: "cn", label: "国内站 (api.minimaxi.com)", url: "https://api.minimaxi.com/v1" },
      { id: "intl", label: "国际站 (api.minimax.io)", url: "https://api.minimax.io/v1" },
    ]);
    assert.deepEqual(getAiSource("siliconflow").sites, [
      { id: "cn", label: "国内站 (api.siliconflow.cn)", url: "https://api.siliconflow.cn/v1" },
      { id: "intl", label: "国际站 (api.siliconflow.com)", url: "https://api.siliconflow.com/v1" },
    ]);
  });

  it("未知来源回落 OpenAI 兼容；缺失参数同样回落", () => {
    assert.equal(getAiSource("nope").id, "custom_openai");
    assert.equal(getAiSource(undefined).id, "custom_openai");
  });
});

describe("resolveSourceBaseUrl 来源端点解析", () => {
  it("11 个官方来源无需手填端点", () => {
    assert.equal(resolveSourceBaseUrl({ sourceId: "google_ai_studio" }), "https://generativelanguage.googleapis.com");
    assert.equal(resolveSourceBaseUrl({ sourceId: "claude" }), "https://api.anthropic.com");
    assert.equal(resolveSourceBaseUrl({ sourceId: "openai" }), "https://api.openai.com/v1");
    assert.equal(resolveSourceBaseUrl({ sourceId: "xai" }), "https://api.x.ai/v1");
    assert.equal(resolveSourceBaseUrl({ sourceId: "deepseek" }), "https://api.deepseek.com");
    assert.equal(resolveSourceBaseUrl({ sourceId: "doubao" }), "https://ark.cn-beijing.volces.com/api/v3");
    assert.equal(resolveSourceBaseUrl({ sourceId: "openrouter" }), "https://openrouter.ai/api/v1");
  });

  it("OpenAI 兼容必须手填端点（trim 后返回）", () => {
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "custom_openai", baseUrl: "  http://127.0.0.1:9000/v1  " }),
      "http://127.0.0.1:9000/v1",
    );
    assert.throws(() => resolveSourceBaseUrl({ sourceId: "custom_openai", baseUrl: " " }), /Base URL/);
  });

  it("Vertex Express 走官方快速模式端点", () => {
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "google_vertex", vertexAuthMode: "express" }),
      "https://aiplatform.googleapis.com/v1/publishers/google",
    );
    // 非默认地区但无项目 ID 仍回落快速模式端点
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "google_vertex", region: "europe-west4" }),
      "https://aiplatform.googleapis.com/v1/publishers/google",
    );
  });

  it("Vertex 地区 + 项目 ID 拼项目级端点", () => {
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "google_vertex", region: "us-east5", vertexProjectId: "proj-1" }),
      "https://us-east5-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-east5/publishers/google",
    );
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "google_vertex", region: "global", vertexProjectId: "proj-1" }),
      "https://aiplatform.googleapis.com/v1/projects/proj-1/locations/global/publishers/google",
    );
  });

  it("Vertex 完整模式必须有项目 ID；缺省地区回落 us-central1", () => {
    assert.equal(
      resolveSourceBaseUrl({
        sourceId: "google_vertex",
        vertexAuthMode: "full",
        vertexProjectId: "proj-1",
      }),
      "https://us-central1-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-central1/publishers/google",
    );
    assert.throws(
      () => resolveSourceBaseUrl({ sourceId: "google_vertex", vertexAuthMode: "full" }),
      /项目 ID/,
    );
  });

  it("多站点来源按 region 选国内 / 国际站，缺省国内站", () => {
    assert.equal(resolveSourceBaseUrl({ sourceId: "glm" }), "https://open.bigmodel.cn/api/paas/v4");
    assert.equal(resolveSourceBaseUrl({ sourceId: "glm", region: "intl" }), "https://api.z.ai/api/paas/v4");
    assert.equal(resolveSourceBaseUrl({ sourceId: "minimax" }), "https://api.minimaxi.com/v1");
    assert.equal(resolveSourceBaseUrl({ sourceId: "minimax", region: "intl" }), "https://api.minimax.io/v1");
    assert.equal(resolveSourceBaseUrl({ sourceId: "siliconflow" }), "https://api.siliconflow.cn/v1");
    assert.equal(
      resolveSourceBaseUrl({ sourceId: "siliconflow", region: "intl" }),
      "https://api.siliconflow.com/v1",
    );
  });
});

describe("inferSourceIdFromPreset 来源推断", () => {
  it("显式 sourceId 优先", () => {
    assert.equal(
      inferSourceIdFromPreset({ sourceId: "glm", provider: "openai", baseUrl: "https://api.openai.com/v1" }),
      "glm",
    );
    assert.equal(
      inferSourceIdFromPreset({ sourceId: "nope", provider: "deepseek" }),
      "deepseek",
    );
  });

  it("按 baseUrl 精准推导", () => {
    assert.equal(
      inferSourceIdFromPreset({
        baseUrl: "https://aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google",
      }),
      "google_vertex",
    );
    assert.equal(
      inferSourceIdFromPreset({ baseUrl: "https://generativelanguage.googleapis.com" }),
      "google_ai_studio",
    );
    assert.equal(inferSourceIdFromPreset({ baseUrl: "https://api.deepseek.com" }), "deepseek");
    assert.equal(inferSourceIdFromPreset({ baseUrl: "https://api.x.ai/v1" }), "xai");
    assert.equal(inferSourceIdFromPreset({ baseUrl: "https://api.z.ai/api/paas/v4" }), "glm");
    assert.equal(inferSourceIdFromPreset({ baseUrl: "https://api.minimax.io/v1" }), "minimax");
    assert.equal(inferSourceIdFromPreset({ baseUrl: "https://api.siliconflow.com/v1" }), "siliconflow");
    assert.equal(
      inferSourceIdFromPreset({ baseUrl: "https://ark.cn-beijing.volces.com/api/v3" }),
      "doubao",
    );
  });

  it("按 provider / protocol 回落，未知一律 OpenAI 兼容", () => {
    assert.equal(inferSourceIdFromPreset({ provider: "anthropic" }), "claude");
    assert.equal(inferSourceIdFromPreset({ provider: "zhipu" }), "glm");
    assert.equal(inferSourceIdFromPreset({ provider: "volcengine" }), "doubao");
    assert.equal(inferSourceIdFromPreset({ provider: "google" }), "google_ai_studio");
    assert.equal(inferSourceIdFromPreset({ protocol: "anthropic" }), "claude");
    assert.equal(inferSourceIdFromPreset({ protocol: "google" }), "google_ai_studio");
    assert.equal(inferSourceIdFromPreset({ provider: "local-proxy" }), "custom_openai");
    assert.equal(inferSourceIdFromPreset({ provider: "gpt", protocol: "openai" }), "custom_openai");
    assert.equal(inferSourceIdFromPreset({}), "custom_openai");
  });
});

describe("buildProxyPresetsPatch 反向代理预设 patch", () => {
  it("空入参 / 非数组 → 空表（清空代理预设）", () => {
    assert.deepEqual(buildProxyPresetsPatch(), { proxyPresets: [] });
    assert.deepEqual(buildProxyPresetsPatch([] as never), { proxyPresets: [] });
    assert.deepEqual(buildProxyPresetsPatch(null as never), { proxyPresets: [] });
  });

  it("规范化 id / 名称 / URL / 密码引用（trim，无密码不写 secretId）", () => {
    assert.deepEqual(
      buildProxyPresetsPatch([
        { id: " p1 ", name: " 本地反代 ", url: " http://127.0.0.1:8080 ", secretId: " s1 " },
        { id: "p2", name: "机场", url: "https://proxy.example/v1", secretId: "" },
      ]),
      {
        proxyPresets: [
          { id: "p1", name: "本地反代", url: "http://127.0.0.1:8080", secretId: "s1" },
          { id: "p2", name: "机场", url: "https://proxy.example/v1" },
        ],
      },
    );
  });

  it("非法条目与掩码值拒构造", () => {
    assert.throws(() => buildProxyPresetsPatch([{ name: "n", url: "u" }]), /缺少 id/);
    assert.throws(() => buildProxyPresetsPatch([{ id: "p", name: " ", url: "u" }]), /名称不能为空/);
    assert.throws(() => buildProxyPresetsPatch([{ id: "p", name: "n", url: " " }]), /URL 不能为空/);
    assert.throws(
      () => buildProxyPresetsPatch([{ id: "p", name: "n", url: "https://****" }]),
      /掩码/,
    );
    assert.throws(
      () => buildProxyPresetsPatch([{ id: "p", name: "n", url: "https://proxy", secretId: "sk-…9f" }]),
      /掩码/,
    );
  });
});

describe("buildPresetPayload 来源模式", () => {
  it("官方来源自动推导 provider / baseUrl / protocol / secretKind", () => {
    assert.deepEqual(buildPresetPayload({ name: "主模型", model: "gpt-4o", sourceId: "openai" }), {
      name: "主模型",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      secretKind: "openai",
      protocol: "openai",
      authMode: "default",
      sourceId: "openai",
    });
  });

  it("GLM 国际站：region 参与端点选择并写入 payload", () => {
    const payload = buildPresetPayload({
      name: "glm",
      model: "glm-4.5",
      sourceId: "glm",
      region: "intl",
    });
    assert.equal(payload.baseUrl, "https://api.z.ai/api/paas/v4");
    assert.equal(payload.provider, "glm");
    assert.equal(payload.secretKind, "glm");
    assert.equal(payload.region, "intl");
    assert.equal(payload.sourceId, "glm");
  });

  it("Vertex 完整模式：项目级端点 + bearer；快速模式走官方端点 + default", () => {
    const full = buildPresetPayload({
      name: "vertex-full",
      model: "gemini-2.5-pro",
      sourceId: "google_vertex",
      region: "us-east5",
      vertexAuthMode: "full",
      vertexProjectId: "proj-1",
      secretId: "s1",
    });
    assert.deepEqual(
      {
        provider: full.provider,
        secretKind: full.secretKind,
        protocol: full.protocol,
        authMode: full.authMode,
        baseUrl: full.baseUrl,
        region: full.region,
        vertexProjectId: full.vertexProjectId,
        vertexAuthMode: full.vertexAuthMode,
        sourceId: full.sourceId,
        secretId: full.secretId,
      },
      {
        provider: "vertex",
        secretKind: "vertex",
        protocol: "google",
        authMode: "bearer",
        baseUrl:
          "https://us-east5-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-east5/publishers/google",
        region: "us-east5",
        vertexProjectId: "proj-1",
        vertexAuthMode: "full",
        sourceId: "google_vertex",
        secretId: "s1",
      },
    );

    const express = buildPresetPayload({
      name: "vertex-express",
      model: "gemini-2.5-pro",
      sourceId: "google_vertex",
      vertexAuthMode: "express",
    });
    assert.equal(express.baseUrl, "https://aiplatform.googleapis.com/v1/publishers/google");
    assert.equal(express.authMode, "default");
    assert.equal(Object.hasOwn(express, "vertexProjectId"), false);
    assert.equal(Object.hasOwn(express, "region"), false);
  });

  it("Vertex 完整模式缺项目 ID 拒构造", () => {
    assert.throws(
      () =>
        buildPresetPayload({
          name: "v",
          model: "gemini-2.5-pro",
          sourceId: "google_vertex",
          vertexAuthMode: "full",
        }),
      /项目 ID/,
    );
  });

  it("OpenAI 兼容：端点必填、认证模式沿用表单、header 需认证头名", () => {
    const none = buildPresetPayload({
      name: "本地",
      model: "llama-3",
      sourceId: "custom_openai",
      baseUrl: " http://127.0.0.1:9000/v1 ",
      authMode: "none",
    });
    assert.equal(none.baseUrl, "http://127.0.0.1:9000/v1");
    assert.equal(none.provider, "custom");
    assert.equal(none.secretKind, "openai");
    assert.equal(none.authMode, "none");

    assert.throws(
      () => buildPresetPayload({ name: "x", model: "m", sourceId: "custom_openai", baseUrl: "" }),
      /Base URL/,
    );
    assert.throws(
      () =>
        buildPresetPayload({
          name: "x",
          model: "m",
          sourceId: "custom_openai",
          baseUrl: "http://127.0.0.1:9000/v1",
          authMode: "header",
        }),
      /必须填写认证头名称/,
    );
    assert.equal(
      buildPresetPayload({
        name: "x",
        model: "m",
        sourceId: "custom_openai",
        baseUrl: "http://127.0.0.1:9000/v1",
        authMode: "header",
        authHeaderName: "X-Api-Key",
      }).authMode,
      "header",
    );
  });

  it("反向代理字段随 payload 带出", () => {
    const payload = buildPresetPayload({
      name: "p",
      model: "gpt-4o",
      sourceId: "openai",
      proxyPresetId: "pp1",
      proxyUrl: "http://127.0.0.1:8080",
    });
    assert.equal(payload.proxyPresetId, "pp1");
    assert.equal(payload.proxyUrl, "http://127.0.0.1:8080");
    assert.throws(
      () =>
        buildPresetPayload({
          name: "p",
          model: "gpt-4o",
          sourceId: "openai",
          proxyUrl: "https://****",
        }),
      /掩码/,
    );
  });

  it("来源模式仍要求名称与模型；旧调用不再携带 sourceId", () => {
    assert.throws(() => buildPresetPayload({ name: " ", model: "m", sourceId: "openai" }), /不能为空/);
    assert.throws(() => buildPresetPayload({ name: "p", model: " ", sourceId: "openai" }), /不能为空/);

    const legacy = buildPresetPayload({
      name: "ds",
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
    });
    assert.equal(Object.hasOwn(legacy, "sourceId"), false);
    assert.equal(legacy.protocol, undefined);
  });
});

describe("探针 body 的来源模式与反向代理字段", () => {
  it("buildModelsFetchBody 自动推导官方端点 / 协议 / provider，免手填 URL", () => {
    assert.deepEqual(buildModelsFetchBody({ sourceId: "claude" }), {
      protocol: "anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      secretKind: "anthropic",
      authMode: "default",
    });
  });

  it("buildModelsFetchBody：Vertex / 多站点 / 反向代理字段", () => {
    const vertex = buildModelsFetchBody({
      sourceId: "google_vertex",
      vertexAuthMode: "full",
      vertexProjectId: "proj-1",
    });
    assert.equal(vertex.protocol, "google");
    assert.equal(vertex.provider, "vertex");
    assert.equal(vertex.authMode, "bearer");
    assert.match(vertex.baseUrl, /projects\/proj-1\/locations\/us-central1/);

    const glm = buildModelsFetchBody({ sourceId: "glm", region: "intl" });
    assert.equal(glm.baseUrl, "https://api.z.ai/api/paas/v4");

    const proxied = buildModelsFetchBody({
      sourceId: "openai",
      secretId: "s1",
      proxyPresetId: "pp1",
      proxyUrl: "http://127.0.0.1:8080",
      proxyPassword: "pw",
    });
    assert.equal(proxied.proxyPresetId, "pp1");
    assert.equal(proxied.proxyUrl, "http://127.0.0.1:8080");
    assert.equal(proxied.proxyPassword, "pw");
    assert.throws(
      () => buildModelsFetchBody({ sourceId: "openai", proxyPassword: "****3456" }),
      /掩码/,
    );
  });

  it("buildConnectionTestBody 来源模式 + model + 采样参数", () => {
    const body = buildConnectionTestBody({
      sourceId: "deepseek",
      model: "deepseek-chat",
      temperature: "0.7",
      proxyUrl: "http://127.0.0.1:8080",
    });
    assert.deepEqual(
      {
        protocol: body.protocol,
        provider: body.provider,
        baseUrl: body.baseUrl,
        secretKind: body.secretKind,
        authMode: body.authMode,
        model: body.model,
        temperature: body.temperature,
        proxyUrl: body.proxyUrl,
      },
      {
        protocol: "openai",
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
        secretKind: "deepseek",
        authMode: "default",
        model: "deepseek-chat",
        temperature: 0.7,
        proxyUrl: "http://127.0.0.1:8080",
      },
    );
  });
});
