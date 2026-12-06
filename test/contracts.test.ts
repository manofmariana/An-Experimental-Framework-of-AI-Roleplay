/**
 * 契约与路径工具单测（unit：零 IO 纯逻辑）。
 * 覆盖：safeSegment（shared）、resolveUserDirectories（resources）、
 * 配置/Secrets/Preset/脱敏视图 zod 契约（contracts）。
 */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ASSETS_DIR,
  PROJECT_ROOT,
  SAVE_DIR,
  runDir,
} from "../src/config.js";
import {
  ApiPresetSchema,
  ConfigMutationSchema,
  ConfigPutBodySchema,
  ConfigStateViewSchema,
  PresetMutationSchema,
  ResolvedAgentConfigSchema,
  ServerConfigSchema,
  SettingsPatchSchema,
  UserSettingsSchema,
} from "../src/contracts/config.js";
import {
  maskSecret,
  MaskedSecretSchema,
  SecretMutationSchema,
  SecretsFileSchema,
} from "../src/contracts/secrets.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { safeSegment } from "../src/shared/safeSegment.js";

describe("safeSegment（shared 唯一出处）", () => {
  it("拒绝目录穿越与非法段", () => {
    for (const bad of ["", "..", "../x", "a/b", "a\\b", ".hidden", "a..b", "a b", "a?b"]) {
      assert.throws(() => safeSegment(bad), /非法名称/, `应拒绝: ${JSON.stringify(bad)}`);
    }
  });
  it("合法段原样返回", () => {
    assert.equal(safeSegment("run-2026-07-26"), "run-2026-07-26");
    assert.equal(safeSegment("default_user"), "default_user");
  });
});

describe("resolveUserDirectories（default_user，assets/users/save 布局）", () => {
  it("缺省用户名 = default_user（常量唯一出处）", () => {
    assert.equal(resolveUserDirectories().username, "default_user");
  });

  it("路径与 config.ts 常量值等价（单一真相）", () => {
    const dirs = resolveUserDirectories();
    assert.equal(dirs.assetsDir, ASSETS_DIR);
    assert.equal(dirs.saveDir, SAVE_DIR);
    assert.equal(runDir("some-run"), path.join(dirs.saveDir, "some-run"));
  });

  it("PROJECT_ROOT 与 config.ts 一致；用户根在 data/users/{username}/ 下，世界资产共享 data/assets/", () => {
    const dirs = resolveUserDirectories();
    assert.equal(dirs.root, path.join(PROJECT_ROOT, "data", "users", "default_user"));
    assert.equal(dirs.assetsDir, path.join(PROJECT_ROOT, "data", "assets"));
    assert.equal(dirs.saveDir, path.join(dirs.root, "save"));
    assert.equal(dirs.presetsDir, path.join(dirs.root, "api-presets"));
    assert.equal(dirs.secretsFile, path.join(dirs.root, "secrets.json"));
    assert.equal(dirs.settingsFile, path.join(dirs.root, "settings.json"));
  });

  it("自定义 handle 可用；非法 handle 拒绝", () => {
    assert.equal(resolveUserDirectories("alice-2").username, "alice-2");
    assert.equal(resolveUserDirectories("alice-2").root, path.join(PROJECT_ROOT, "data", "users", "alice-2"));
    for (const bad of ["", "..", "../x", "a/b", "a.b", ".x", "a b"]) {
      assert.throws(() => resolveUserDirectories(bad), /非法/, `应拒绝: ${JSON.stringify(bad)}`);
    }
  });
});

describe("ResolvedAgentConfigSchema（对齐 LLMConfig）", () => {
  it("合法解析结果通过（含/不含 reasoningEffort）", () => {
    ResolvedAgentConfigSchema.parse({
      apiKey: "sk-x",
      baseURL: "https://a.example",
      model: "m",
      jsonMode: false,
    });
    ResolvedAgentConfigSchema.parse({
      apiKey: "sk-x",
      baseURL: "https://a.example",
      model: "m",
      jsonMode: true,
      reasoningEffort: "high",
    });
  });
  it("空 key 允许（authMode none 免密钥，必填性由 resolver 按模式校验）；缺字段/类型错误拒绝", () => {
    // 契约层放开空串：免密钥本地反代/Ollama 无 secret 也能成形
    ResolvedAgentConfigSchema.parse({ apiKey: "", baseURL: "b", model: "m", jsonMode: false });
    ResolvedAgentConfigSchema.parse({
      apiKey: "",
      baseURL: "b",
      model: "m",
      jsonMode: false,
      authMode: "none",
    });
    assert.throws(() =>
      ResolvedAgentConfigSchema.parse({ apiKey: "sk", baseURL: "b", model: "m" }),
    );
    assert.throws(() =>
      ResolvedAgentConfigSchema.parse({ apiKey: "sk", baseURL: "b", model: "m", jsonMode: "yes" }),
    );
  });
});

describe("ConfigStateViewSchema / 配置事务 mutation 契约", () => {
  it("ConfigStateView：掩码态通过；明文/非法掩码拒绝", () => {
    ConfigStateViewSchema.parse({
      secrets: { deepseek: [{ id: "s1", label: "主", active: true, maskedValue: "****3456" }] },
      presets: [],
      settings: { configRevision: 0 },
    });
    assert.throws(() => MaskedSecretSchema.parse("sk-abcdef123456"));
    assert.throws(() =>
      ConfigStateViewSchema.parse({
        secrets: { deepseek: [{ id: "s1", label: "主", active: true, maskedValue: "sk-plaintext" }] },
        presets: [],
        settings: { configRevision: 0 },
      }),
    );
  });

  it("SettingsPatchSchema / ConfigPutBodySchema：patch 不含 configRevision，body 必带 baseConfigRevision", () => {
    SettingsPatchSchema.parse({});
    SettingsPatchSchema.parse({ proseWindowTurns: 0, agentPresets: { gm: "p1" } });
    assert.throws(() => SettingsPatchSchema.parse({ configRevision: 2 })); // strict：版本号不接受 patch
    assert.throws(() => SettingsPatchSchema.parse({ gmIntervalCycles: 0 }));
    ConfigPutBodySchema.parse({ baseConfigRevision: 0, proseWindowTurns: 9 });
    assert.throws(() => ConfigPutBodySchema.parse({ proseWindowTurns: 9 })); // 缺并发闸
  });

  it("PresetMutationSchema：save 的 id 可省；delete/duplicate 必带 id", () => {
    PresetMutationSchema.parse({
      type: "save",
      preset: { name: "n", provider: "p", baseUrl: "https://a", model: "m", secretKind: "deepseek" },
    });
    PresetMutationSchema.parse({ type: "delete", id: "p1" });
    PresetMutationSchema.parse({ type: "duplicate", id: "p1" });
    assert.throws(() => PresetMutationSchema.parse({ type: "delete" }));
    assert.throws(() => PresetMutationSchema.parse({ type: "wipe", id: "p1" }));
  });

  it("ConfigMutationSchema：三域判别联合", () => {
    ConfigMutationSchema.parse({ domain: "secret", mutation: { type: "delete", kind: "deepseek", id: "s1" } });
    ConfigMutationSchema.parse({ domain: "preset", mutation: { type: "duplicate", id: "p1" } });
    ConfigMutationSchema.parse({ domain: "settings", patch: { gmIntervalCycles: 3 } });
    assert.throws(() => ConfigMutationSchema.parse({ domain: "secret", mutation: { type: "delete" } }));
    assert.throws(() => ConfigMutationSchema.parse({ domain: "unknown", patch: {} }));
  });

  it("maskSecret：短值整体掩码，长值仅留末 4 位", () => {
    assert.equal(maskSecret("abcd"), "****");
    assert.equal(maskSecret("sk-abcdef123456"), "****3456");
  });
});

describe("Server/UserSettings/ApiPreset 契约骨架", () => {
  it("ServerConfigSchema：最小骨架，optional 为主", () => {
    ServerConfigSchema.parse({});
    ServerConfigSchema.parse({ listen: { host: "127.0.0.1", port: 8787 }, allowKeysExposure: false });
    assert.throws(() => ServerConfigSchema.parse({ listen: { port: 70000 } }));
    assert.throws(() => ServerConfigSchema.parse({ allowKeysExposure: "yes" }));
  });

  it("UserSettingsSchema：非法值拒绝", () => {
    UserSettingsSchema.parse({});
    UserSettingsSchema.parse({ proseWindowTurns: 5, pauseOptions: { beforeGm: true } });
    assert.throws(() => UserSettingsSchema.parse({ gmIntervalCycles: 0 }));
  });

  it("ApiPresetSchema：引用 secret 不复制 key", () => {
    ApiPresetSchema.parse({
      id: "p1",
      name: "DeepSeek 主",
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      secretKind: "deepseek",
    });
    assert.throws(() =>
      ApiPresetSchema.parse({ id: "p", name: "n", provider: "p", baseUrl: "b", model: "m", secretKind: "bad kind" }),
    );
  });
});

describe("Secrets 契约", () => {
  it("SecretsFileSchema：同 kind 至多一条 active；id 不得重复", () => {
    SecretsFileSchema.parse({
      deepseek: [
        { id: "s1", value: "sk-a", label: "主", active: true },
        { id: "s2", value: "sk-b", label: "备", active: false },
      ],
    });
    assert.throws(() =>
      SecretsFileSchema.parse({
        deepseek: [
          { id: "s1", value: "sk-a", label: "一", active: true },
          { id: "s2", value: "sk-b", label: "二", active: true },
        ],
      }),
    );
    assert.throws(() =>
      SecretsFileSchema.parse({
        deepseek: [
          { id: "s1", value: "sk-a", label: "一", active: true },
          { id: "s1", value: "sk-b", label: "二", active: false },
        ],
      }),
    );
  });

  it("SecretMutationSchema：各分支合法 fixture", () => {
    SecretMutationSchema.parse({ type: "write", kind: "deepseek", value: "sk-x", label: "主" });
    SecretMutationSchema.parse({ type: "delete", kind: "deepseek", id: "s1" });
    SecretMutationSchema.parse({ type: "activate", kind: "deepseek", id: "s1" });
    SecretMutationSchema.parse({ type: "rotate", kind: "deepseek", id: "s1" });
    SecretMutationSchema.parse({ type: "rename", kind: "deepseek", id: "s1", label: "新名" });
  });

  it("SecretMutationSchema：非法 fixture 拒绝", () => {
    assert.throws(() => SecretMutationSchema.parse({ type: "write", kind: "deepseek", value: "", label: "主" }));
    assert.throws(() => SecretMutationSchema.parse({ type: "delete", kind: "deepseek" }));
    assert.throws(() => SecretMutationSchema.parse({ type: "rename", kind: "deepseek", id: "s1" }));
    assert.throws(() => SecretMutationSchema.parse({ type: "wipe", kind: "deepseek", id: "s1" }));
    assert.throws(() => SecretMutationSchema.parse({ type: "activate", kind: "bad kind", id: "s1" }));
  });
});
