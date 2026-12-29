import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { validateFileConfig } from "../src/contracts/config.js";
import {
  listRuns,
  readRunArtifact,
  RunRepositoryError,
} from "../src/resources/runRepository.js";
import {
  characterManifestFile,
  listCharacterManifests,
  packPromptsDir,
  validateLorebookPayload,
} from "../src/resources/worldRepository.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { createApiHandler, type ApiDeps } from "../src/server/http/router.js";
import { validateCharacterManifestForPath } from "../src/server/http/routes/characters.js";
import {
  placeholdersCatalog,
  readPromptTemplates,
  validatePromptPayload,
} from "../src/server/http/routes/prompts.js";
import { resolveWorldDir } from "../src/config.js";
import { Lorebook } from "../src/truth/lorebook.js";
import { CharacterManifestSchema } from "../src/agents/character.js";
import { ASSEMBLED_SOURCES } from "../src/compile/placeholders.js";
import { loadPackPlaceholders } from "../src/application/sessionFactory.js";
import { SAVE_SCHEMA_VERSION } from "../src/truth/saveSchema.js";
import type { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { buildPlayerActorProjection } from "../src/application/actorProjection.js";
import { RevisionConflictError } from "../src/truth/validation/errors.js";
import { tempDir } from "./harness/tempDir.js";
import type { CharacterState } from "../src/truth/charactersStore.js";
import { parseSys, type SysFile } from "../src/truth/sysStore.js";
import { buildCharacterState, buildSysFile, buildTruthStores, characterTreeOf } from "./builders/index.js";

/** 出厂世界包目录（data/assets/baitan/）与其内 prompts/。 */
const FACTORY_WORLD_DIR = resolveWorldDir();
const FACTORY_PROMPTS_DIR = packPromptsDir(FACTORY_WORLD_DIR);

describe("validateFileConfig（contracts FileConfigSchema）", () => {
  it("合法结构通过并保留未知注释字段", () => {
    const raw = {
      _说明: "注释",
      api_key: "sk-x",
      agents: { character: { model: "m" }, gm: {}, prose: { api_key: "sk-y" } },
    };
    const out = validateFileConfig(raw);
    assert.equal(out._说明, "注释");
    assert.deepEqual(out.agents, raw.agents);
  });

  it("非法结构拒绝", () => {
    assert.throws(() => validateFileConfig(null), /JSON 对象/);
    assert.throws(() => validateFileConfig([]), /JSON 对象/);
    assert.throws(() => validateFileConfig({ api_key: 123 }), /api_key/);
    assert.throws(() => validateFileConfig({ agents: [] }), /agents/);
    assert.throws(() => validateFileConfig({ agents: { npc: {} } }), /npc/);
    assert.throws(() => validateFileConfig({ agents: { gm: { timeout: 5 } } }), /timeout/);
    assert.throws(() => validateFileConfig({ agents: { gm: { model: 1 } } }), /agents\.gm\.model/);
  });

  it("memory 块：合法通过，非法拒绝", () => {
    const ok = validateFileConfig({ memory: { prose_window_turns: 5 } });
    assert.deepEqual(ok.memory, { prose_window_turns: 5 });
    assert.throws(() => validateFileConfig({ memory: [] }), /memory/);
    assert.throws(() => validateFileConfig({ memory: { foo: 1 } }), /foo/);
    assert.throws(() => validateFileConfig({ memory: { prose_window_turns: "5" } }), /prose_window_turns/);
    assert.throws(() => validateFileConfig({ memory: { prose_window_turns: -1 } }), /prose_window_turns/);
    assert.throws(() => validateFileConfig({ memory: { prose_window_turns: 1.5 } }), /prose_window_turns/);
  });

  it("gm_interval_cycles：≥1 整数通过，非法拒绝", () => {
    assert.equal(validateFileConfig({ gm_interval_cycles: 5 }).gm_interval_cycles, 5);
    assert.throws(() => validateFileConfig({ gm_interval_cycles: 0 }), /gm_interval_cycles/);
    assert.throws(() => validateFileConfig({ gm_interval_cycles: -2 }), /gm_interval_cycles/);
    assert.throws(() => validateFileConfig({ gm_interval_cycles: 1.5 }), /gm_interval_cycles/);
    assert.throws(() => validateFileConfig({ gm_interval_cycles: "3" }), /gm_interval_cycles/);
  });

  it("json_mode / reasoning_effort：顶层与 agents 块同规校验", () => {
    const ok = validateFileConfig({
      json_mode: true,
      reasoning_effort: "high",
      agents: { gm: { json_mode: false, reasoning_effort: "minimal" } },
    });
    assert.equal(ok.json_mode, true);
    assert.equal(ok.reasoning_effort, "high");
    // json_mode 必须 boolean
    assert.throws(() => validateFileConfig({ json_mode: "true" }), /json_mode/);
    assert.throws(() => validateFileConfig({ json_mode: 1 }), /json_mode/);
    assert.throws(() => validateFileConfig({ agents: { gm: { json_mode: "yes" } } }), /agents\.gm\.json_mode/);
    // reasoning_effort 必须 string
    assert.throws(() => validateFileConfig({ reasoning_effort: 5 }), /reasoning_effort/);
    assert.throws(
      () => validateFileConfig({ agents: { prose: { reasoning_effort: true } } }),
      /agents\.prose\.reasoning_effort/,
    );
  });
});

describe("validateLorebookPayload", () => {
  it("合法条目数组通过（全末端外壳；tags 落在 content 末端）", () => {
    const entries = validateLorebookPayload([
      {
        id: { value: "a", tags: [] },
        content: { value: "c", tags: [{ name: "白滩镇：常识", level: 1 }] },
        enabled: { value: true, tags: [] },
      },
    ]);
    assert.equal(entries[0]!.id.value, "a");
  });

  it("缺字段 / 重复 ID 拒绝", () => {
    assert.throws(() => validateLorebookPayload([{ id: { value: "a", tags: [] } }]));
    assert.throws(
      () =>
        validateLorebookPayload([
          { id: { value: "a", tags: [] }, content: { value: "1", tags: [] } },
          { id: { value: "a", tags: [] }, content: { value: "2", tags: [] } },
        ]),
      /重复/,
    );
  });
});

describe("listRuns / readRunArtifact（存档 v7 Generation 布局）", () => {
  it("只认目录、按 mtime 倒序；Generation 内七文件 + run 根 stats 读取回环", () => {
    const dir = tempDir("airp-runs-");
    // readRunArtifact 是纯读取（不校验版本），fixture 跟随当前 SAVE_SCHEMA_VERSION
    const v = SAVE_SCHEMA_VERSION;
    const mk = (id: string, mtime: Date) => {
      const d = path.join(dir, id);
      const gen = path.join(d, "generations", "000001");
      fs.mkdirSync(gen, { recursive: true });
      fs.writeFileSync(path.join(d, "CURRENT"), "000001");
      fs.writeFileSync(path.join(gen, "events.json"), `{"events":[{"id":{"value":"evt_1","tags":[]},"t":{"value":0,"tags":[]},"seq":{"value":3,"tags":[]},"kind":{"value":"world","tags":[]},"content":{"value":"甲","tags":[]}}]}`);
      fs.writeFileSync(path.join(gen, "world.json"), `{"world":{"time":{"clock":{"value":120,"tags":[]}},"weather":"雾"}}`);
      fs.writeFileSync(path.join(gen, "characters.json"), `{"characters":{"C1001":{"name":"林雾","gender":"女","age":"26","personality":"寡言谨慎。","tags":[],"reaction":0,"location":{"name":"灯塔","level":1},"timer":5,"group":0,"initiative":null,"channel":null,"acted":false,"level":1,"isPlayer":false,"relations":[],"long_term_memory":[],"vars":{}}}}`);
      fs.writeFileSync(path.join(gen, "archive.json"), `{"entries":[{"seq":1,"kind":"player","result":{"input":"你好"},"changes":{"setup":[],"effects":[]}}]}`);
      fs.writeFileSync(path.join(gen, "lores.json"), `{"entries":[],"changelog":[]}`);
      fs.writeFileSync(path.join(gen, "prompts.json"), `{"templates":{},"placeholders":{}}`);
      fs.writeFileSync(path.join(gen, "sys.json"), `{"schema_version":${v},"varsTemplate":{},"varsTags":{"world":{},"character":{}},"cycles_since_gm":0,"gm_trigger":false,"gm_trigger_batch":null,"pipeline":{"seq":3,"current":null}}`);
      fs.utimesSync(d, mtime, mtime);
    };
    mk("run-old", new Date(2020, 0, 1));
    mk("run-new", new Date(2026, 0, 1));
    fs.writeFileSync(path.join(dir, "stray-file.txt"), "not a dir");

    const runs = listRuns(dir);
    assert.deepEqual(
      runs.map((r) => r.id),
      ["run-new", "run-old"],
    );

    assert.deepEqual(readRunArtifact(dir, "run-new", "events"), {
      events: [{ id: { value: "evt_1", tags: [] }, t: { value: 0, tags: [] }, seq: { value: 3, tags: [] }, kind: { value: "world", tags: [] }, content: { value: "甲", tags: [] } }],
    });
    const world = readRunArtifact(dir, "run-new", "world") as { world: { time: { clock: { value: number } } } };
    assert.equal(world.world.time.clock.value, 120);
    const sys = readRunArtifact(dir, "run-new", "sys") as { schema_version: number; pipeline: { seq: number } };
    assert.equal(sys.schema_version, v);
    assert.equal(sys.pipeline.seq, 3);
    const characters = readRunArtifact(dir, "run-new", "characters") as { characters: Record<string, { personality: string }> };
    assert.equal(characters.characters.C1001?.personality, "寡言谨慎。");
    const archive = readRunArtifact(dir, "run-new", "archive") as { entries: unknown[] };
    assert.equal(archive.entries.length, 1);
    assert.deepEqual(readRunArtifact(dir, "run-new", "lore"), { entries: [], changelog: [] });
    assert.deepEqual(readRunArtifact(dir, "run-new", "stats"), []); // 缺文件 → 空
    assert.throws(() => readRunArtifact(dir, "..", "events"), /非法名称/);
  });

  it("D3 清理：不存在/旧平铺档/损坏/产物缺失 → 类型化错误（无 readJson fallback、无平铺回落）", () => {
    const dir = tempDir("airp-runs-err-");
    const codeOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        assert.ok(err instanceof RunRepositoryError);
        return err.code;
      }
      throw new Error("应抛错");
    };
    // 存档目录不存在 → RUN_NOT_FOUND
    assert.equal(codeOf(() => readRunArtifact(dir, "nope", "events")), "RUN_NOT_FOUND");
    // 旧平铺档（无 CURRENT）→ LEGACY_RUN_UNSUPPORTED
    const legacy = path.join(dir, "run-legacy");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "events.json"), `{"schema_version":1,"events":[]}`);
    assert.equal(codeOf(() => readRunArtifact(dir, "run-legacy", "events")), "LEGACY_RUN_UNSUPPORTED");
    // CURRENT 非数字 → RUN_CORRUPT
    const badPtr = path.join(dir, "run-bad-ptr");
    fs.mkdirSync(badPtr, { recursive: true });
    fs.writeFileSync(path.join(badPtr, "CURRENT"), "abc");
    assert.equal(codeOf(() => readRunArtifact(dir, "run-bad-ptr", "events")), "RUN_CORRUPT");
    // 目标文件缺失 → RUN_NOT_FOUND
    const missing = path.join(dir, "run-missing");
    fs.mkdirSync(path.join(missing, "generations", "000001"), { recursive: true });
    fs.writeFileSync(path.join(missing, "CURRENT"), "000001");
    assert.equal(codeOf(() => readRunArtifact(dir, "run-missing", "events")), "RUN_NOT_FOUND");
    // JSON 损坏 → RUN_CORRUPT
    const corrupt = path.join(dir, "run-corrupt");
    const corruptGen = path.join(corrupt, "generations", "000001");
    fs.mkdirSync(corruptGen, { recursive: true });
    fs.writeFileSync(path.join(corrupt, "CURRENT"), "000001");
    fs.writeFileSync(path.join(corruptGen, "events.json"), "{bad json");
    assert.equal(codeOf(() => readRunArtifact(dir, "run-corrupt", "events")), "RUN_CORRUPT");
  });

  it("不存在的 runs 目录返回空列表", () => {
    assert.deepEqual(listRuns(path.join(os.tmpdir(), "airp-no-such-dir")), []);
  });
});

describe("prompts API（提示词模板端点的纯逻辑）", () => {
  it("readPromptTemplates：矩阵全量出厂模板结构完整（含 gm.incident 突发功能组与技能/升级功能组）", () => {
    const templates = readPromptTemplates(FACTORY_PROMPTS_DIR);
    assert.deepEqual(
      templates.map((t) => t.id),
      [
        "character.decision",
        "character.upgrade",
        "secondary.decision",
        "skill.generate",
        "gm.adjudication",
        "gm.incident",
        "gm.create_character",
        "prose.render",
      ],
    );
    for (const t of templates) {
      assert.ok(t.modules.length >= 2);
      for (const m of t.modules) assert.ok(["system", "user", "assistant"].includes(m.role));
    }
  });

  it("placeholdersCatalog：声明式目录导出（条目名 + description + source，读者无关）", () => {
    const catalog = placeholdersCatalog(loadPackPlaceholders(FACTORY_WORLD_DIR));
    const keys = catalog.map((p) => p.key);
    for (const k of [
      "lore", "events", "current_scene", "prose_window", "last_prose",
      "time", "cast", "contacts", "channel_actions", "character_tools", "incoming_contact", "incoming_wake", "wake_candidates", "timers", "fortune",
      "gm_event", "target_group", "group_members", "character_panel", "character_items",
      "character_relations", "action_catalog",
      "long_term_memory", "self_name", "self_location", "present_cid",
    ]) {
      assert.ok(keys.includes(k), `目录缺 ${k}`);
    }
    // 每项都带描述与段列全文；source 二分类（组装源封闭枚举 / 键缺省 = 落盘四根）
    for (const p of catalog) {
      assert.ok(p.description.length > 0);
      assert.ok(p.source === undefined || (ASSEMBLED_SOURCES as readonly string[]).includes(p.source));
      assert.ok(Array.isArray(p.segments) && p.segments.length > 0);
    }
    // setting/tone_card 占位符源已删除（静态文本内嵌进模板静态文案）
    assert.ok(!keys.includes("setting") && !keys.includes("tone_card"));
    // 离场来源已删除；挂断说明为新增组装源
    assert.ok(!keys.includes("departure_notices") && !(ASSEMBLED_SOURCES as readonly string[]).includes("departure_notices"));
    assert.equal(catalog.find((p) => p.key === "channel_actions")?.source, "channel_actions");
    // 新增程序组装源 character_tools（角色自身 tools 的 name/methods/list）
    assert.equal(catalog.find((p) => p.key === "character_tools")?.source, "character_tools");
    // 唤醒两源：待答唤醒通知 + 可唤醒对象候选
    assert.equal(catalog.find((p) => p.key === "incoming_wake")?.source, "incoming_wake");
    assert.equal(catalog.find((p) => p.key === "wake_candidates")?.source, "wake_candidates");
  });

  it("validatePromptPayload：合法通过；未知占位符列出名字；id 不符拒绝", () => {
    const catalog = loadPackPlaceholders(FACTORY_WORLD_DIR);
    const ok = validatePromptPayload("gm.adjudication", {
      id: "gm.adjudication",
      modules: [{ key: "m", role: "system", content: "设定：{{lore}}" }],
    }, catalog);
    assert.equal(ok.id, "gm.adjudication");

    assert.throws(
      () =>
        validatePromptPayload("gm.adjudication", {
          id: "gm.adjudication",
          modules: [{ key: "m", role: "system", content: "{{nope}}" }],
        }, catalog),
      /nope/,
    );
    assert.throws(
      () =>
        validatePromptPayload("gm.adjudication", {
          id: "character.decision",
          modules: [{ key: "m", role: "system", content: "{{lore}}" }],
        }, catalog),
      /不一致/,
    );
  });
});

describe("角色 manifest API/前端往返契约", () => {
  it("characters manifest 列表纳入 player.json/C0 并映射正确路径", () => {
    const worldDir = tempDir("airp-character-api-");
    fs.mkdirSync(path.join(worldDir, "characters"));
    const base = {
      name: "玩家", gender: "未设定", age: "未设定", personality: "谨慎。", reaction: 0,
      location: { name: "起点", level: 1 }, timer: 0, group: 0, initiative: null, channel: null, acted: false,
      level: { current: 1, upgraded: 1 }, omniscience: 0, relations: [], initial_memories: [], vars: {},
    };
    fs.writeFileSync(path.join(worldDir, "player.json"), JSON.stringify({ ...base, id: "C0", isPlayer: true }));
    fs.writeFileSync(path.join(worldDir, "characters", "C1001.json"), JSON.stringify({ ...base, id: "C1001", name: "甲", isPlayer: false }));
    assert.equal(characterManifestFile(worldDir, "C0"), path.join(worldDir, "player.json"));
    assert.deepEqual(listCharacterManifests(worldDir).map((item) => item.id), ["C0", "C1001"]);
  });

  it("characters PUT 路径校验拒绝 id/isPlayer 不一致并允许 C0 roundtrip", () => {
    const player = {
      id: "C0", name: "玩家", gender: "未设定", age: "未设定", personality: "谨慎。", reaction: 0,
      location: { name: "起点", level: 1 }, timer: 0, group: 0, initiative: null, channel: null, acted: false,
      level: { current: 1, upgraded: 1 }, omniscience: 0, isPlayer: true, relations: [],
      tools: [{ name: "电话", methods: ["A", "V"], list: ["@C1001"] }],
      initial_memories: [], vars: {},
    };
    assert.deepEqual(validateCharacterManifestForPath("C0", JSON.parse(JSON.stringify(player))), player);
    assert.throws(() => validateCharacterManifestForPath("C1001", player), /路径 id/);
    assert.throws(() => validateCharacterManifestForPath("C0", { ...player, isPlayer: false }), /isPlayer=true/);
    assert.throws(() => validateCharacterManifestForPath("C1001", { ...player, id: "C1001" }), /只有 C0/);
  });

  it("统一字段 parse→JSON→parse 不丢失", () => {
    const manifest = CharacterManifestSchema.parse({
      id: "C1001", name: "林雾", gender: "女", age: "26", personality: "谨慎。", reaction: 5,
      location: { name: "塔顶", level: 2 }, timer: 30, group: 0, initiative: null, channel: null, acted: false, level: { current: 1, upgraded: 1 },
      omniscience: 0, isPlayer: false, relations: [], initial_memories: ["记忆"],
      // 固有 TAG 写在 vars.attachtags（string_list 纯名集合；简写：数组即末端值）
      vars: { attachtags: ["灯塔"] },
    });
    assert.deepEqual(CharacterManifestSchema.parse(JSON.parse(JSON.stringify(manifest))), manifest);
  });
});

describe("lorebook 读写回环", () => {
  it("validateLorebookPayload → 写盘 → Lorebook.load 读回一致", () => {
    const dir = tempDir("airp-lore-");
    const file = path.join(dir, "lores.json");
    const entries = validateLorebookPayload([
      {
        id: { value: "b", tags: [] },
        content: { value: "B", tags: [{ name: "白滩镇：常识", level: 1 }] },
        enabled: { value: false, tags: [] },
      },
      { id: { value: "a", tags: [] }, content: { value: "A", tags: [] } },
    ]);
    fs.writeFileSync(file, JSON.stringify(entries, null, 2) + "\n", "utf8");

    const book = Lorebook.load(file);
    assert.deepEqual(
      book.all().map((e) => e.id.value),
      ["a", "b"], // all() 按 ID 排序
    );
    assert.equal(book.getByIds(["b"])[0]!.content.value, "B");
    // TAG 挂载全部落在 content 末端（过滤在引擎，不在本容器）
    assert.deepEqual(book.getByIds(["b"])[0]!.content.tags, [{ name: "白滩镇：常识", level: 1 }]);
  });
});

// ---------------------------------------------------------------------------
// PUT /api/session/state（状态栏直接编辑端点）：路由层薄壳转发 SessionCoordinator.applyDirectEdit。
// envelope：成功 200 {ok:true,data:{note}}；LLM 在途 409 SESSION_BUSY；域校验失败 400 VALIDATION_ERROR。
// GameSession 层行为见 test/directEdit.test.ts；真实 HTTP + transition 广播见 test/httpEnvelope.test.ts。
// ---------------------------------------------------------------------------

function mockReq(method: string, url: string, body?: unknown): IncomingMessage {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  return req;
}

function mockRes(): { res: ServerResponse; out: { status: number; text: string } } {
  const out = { status: 0, text: "" };
  const res = {
    writeHead(code: number) {
      out.status = code;
      return this;
    },
    end(data?: string) {
      out.text = data ?? "";
    },
  } as unknown as ServerResponse;
  return { res, out };
}

function stubDeps(
  applyDirectEdit: (payload: unknown) => void,
  opts?: {
    activeSys?: Record<string, unknown> | null;
    revision?: number;
    snapshot?: Record<string, unknown>;
  },
): ApiDeps {
  const root = tempDir("airp-cfg-");
  const dirs = {
    ...resolveUserDirectories(),
    presetsDir: path.join(root, "api-presets"),
    secretsFile: path.join(root, "secrets.json"),
    settingsFile: path.join(root, "settings.json"),
  };
  return {
    coordinator: {
      applyDirectEdit,
      activeSys: () => opts?.activeSys ?? null,
      currentRevision: opts?.revision ?? 8,
      query: () => opts?.snapshot ?? { state: { characters: {} } },
    } as unknown as SessionCoordinator,
    dirs,
    config: { dirs, env: {}, legacyConfigFile: path.join(root, "config.json") },
  };
}

// ---------------------------------------------------------------------------
// GET /api/framework：框架声明原始形态（无会话依赖）+ 逐路径存在性/修改权策略表
// —— Web 声明树/实例树编辑器的唯一声明出处（不再有前端手写镜像）。
// ---------------------------------------------------------------------------

describe("GET /api/framework（框架声明下发）", () => {
  it("返回 {character, world, policies}：raw spec、无编译产物、character 剔除 projectionOnly 的 time 投影", async () => {
    const handleApi = createApiHandler(stubDeps(() => {}));
    const { res, out } = mockRes();
    assert.equal(await handleApi(mockReq("GET", "/api/framework"), res), true);
    assert.equal(out.status, 200, "无需会话：普通 GET 一律放行");
    const body = JSON.parse(out.text) as { ok: true; data: Record<string, any> };
    assert.equal(body.ok, true);
    const data = body.data;

    // character = 框架字段声明（原始 spec；投影节点不进下发；资料字段已降级为作者扩展）
    assert.deepEqual(Object.keys(data["character"]), [
      "cid", "name", "avatar", "reaction", "level", "bonus", "omniscience",
      "location", "initiative", "relations", "long_term_memory", "tools",
      "acted", "action_used", "group", "channel", "channel_role", "channel_methods", "timer", "isPlayer", "alive", "travel",
      "unit_tier", "unit_count", "swarm_multiplier",
      "appearance", "workingset", "pending_invitation", "statuses", "routes",
    ]);
    assert.equal(Object.hasOwn(data["character"], "time"), false, "只读 time 投影不随框架声明的实例树下发");
    assert.ok(Array.isArray(data["systemTags"]) && data["systemTags"].includes("aud") && data["systemTags"].includes("系统全知"));
    assert.deepEqual(data["tagCategories"], ["cid", "channel", "location"]);
    assert.deepEqual(data["character"]["cid"], { valueType: "string", required: true });
    assert.deepEqual(data["character"]["timer"], { valueType: "number", nullable: true, required: true });
    // 存在性 = 必须有 → raw spec 带 required（与 policies 同源）
    assert.deepEqual(data["character"]["level"], {
      children: {
        current: { valueType: "number", required: true },
        upgraded: { valueType: "number", required: true },
      },
      required: true,
    });
    // relations = 框架数组：元素结构内联（无 types 引用）
    assert.deepEqual(data["character"]["relations"], {
      array: { children: { cid: "string", name: "string", impression: "string" } },
      required: true,
    });
    // tools = 框架数组：元素结构内联（name/methods/list 三末端均必须有）
    assert.deepEqual(data["character"]["tools"], {
      array: {
        children: {
          name: { valueType: "string", required: true },
          methods: { valueType: "string_list", required: true },
          list: { valueType: "string_list", required: true },
        },
      },
      required: true,
    });

    // world = time / directives / incident / routes
    const time = data["world"]["time"];
    assert.deepEqual(Object.keys(time.children), ["clock"]);
    assert.deepEqual(time.children["clock"], { valueType: "number", required: true });
    assert.deepEqual(Object.keys(data["world"]), ["time", "directives", "incident", "routes"]);

    // routes = 框架开放式键值映射（world 与 character 同构下发）
    const expectedRoutesDecl = {
      map: {
        children: {
          source: { valueType: "string", required: true },
          mode: { valueType: "string", required: true },
          direction: { valueType: "string", required: true },
          target: { valueType: "string", required: true },
          threshold: { valueType: "string", required: true },
          ratio: { valueType: "number", nullable: true },
          priority: { valueType: "number", nullable: true },
          describe: "string",
        },
      },
      required: true,
    };
    assert.deepEqual(data["world"]["routes"], expectedRoutesDecl);
    assert.deepEqual(data["character"]["routes"], expectedRoutesDecl);

    // raw 形态：无编译闭包/编译产物键（kind="terminal"|.../compiled/matcher/projectionOnly）
    const flat = JSON.stringify(data);
    for (const banned of ['"kind":"', "compiled", "matcher", "projectionOnly", "typeName"]) {
      assert.equal(flat.includes(banned), false, `下发不得含 ${banned}`);
    }

    // policies：逐路径存在性 + 修改权
    assert.deepEqual(data["policies"]["character"]["timer"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["character"]["name"], { presence: "required", write: "free" });
    assert.deepEqual(data["policies"]["character"]["isPlayer"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["character"]["alive"], { presence: "required", write: "free" });
    assert.deepEqual(data["policies"]["character"]["tools"], { presence: "required", write: "free" });
    assert.deepEqual(data["policies"]["character"]["channel_role"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["character"]["channel_methods"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["world"]["time"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["world"]["time.clock"], { presence: "required", write: "program" });
    assert.deepEqual(data["policies"]["world"]["routes"], { presence: "required", write: "free" });
    assert.deepEqual(data["policies"]["character"]["routes"], { presence: "required", write: "free" });
  });
});

describe("PUT /api/session/state（直接编辑端点，envelope）", () => {
  it("正常路径：payload 原样转发 applyDirectEdit，返回 200 + note", async () => {
    let captured: unknown = null;
    const handleApi = createApiHandler(stubDeps((payload) => {
      captured = payload;
    }));
    const body = { world: { time: { y: 1, m: 1, d: 1, h: 0, min: 0 }, hp: 1 }, characters: {}, events: [] };
    const { res, out } = mockRes();
    assert.equal(await handleApi(mockReq("PUT", "/api/session/state", body), res), true);
    assert.equal(out.status, 200);
    assert.deepEqual(captured, body);
    assert.deepEqual(JSON.parse(out.text), { ok: true, data: { note: "已保存，立即生效", revision: 8 } });
  });

  it("忙碌失败：applyDirectEdit 抛「LLM 运行中」→ 409 SESSION_BUSY", async () => {
    const handleApi = createApiHandler(
      stubDeps(() => {
        throw new Error("LLM 运行中：请等待当前生成结束后再直接编辑");
      }),
    );
    const { res, out } = mockRes();
    assert.equal(await handleApi(mockReq("PUT", "/api/session/state", { events: [] }), res), true);
    assert.equal(out.status, 409);
    const body = JSON.parse(out.text) as { ok: false; error: { code: string; message: string } };
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "SESSION_BUSY");
    assert.match(body.error.message, /运行中/);
  });

  it("域校验失败：角色集合不一致 → 400 VALIDATION_ERROR", async () => {
    const handleApi = createApiHandler(
      stubDeps(() => {
        throw new Error("角色集合必须与当前一致（直接编辑只改内容，不增删角色）");
      }),
    );
    const { res, out } = mockRes();
    await handleApi(mockReq("PUT", "/api/session/state", { characters: {} }), res);
    assert.equal(out.status, 400);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "VALIDATION_ERROR");
  });
});

// ---------------------------------------------------------------------------
// 结构编辑档内模式（世界页「变量结构」双模式的会话侧）：
// GET /api/session/state/sys = 档内取数（sys 根三件套 + baseRevision；无会话 404 NO_ACTIVE_SESSION）；
// PUT /api/session/state 带 sys = 原样并入直编载荷走同一通道（键白名单闸 400；
// sys 与 world 是两个独立域、可同携；无会话 404；409 REVISION_CONFLICT 透传）。
// ---------------------------------------------------------------------------

const STUB_SYS = {
  varsTemplate: { world: { children: { hp: "number" } }, character: { children: {} } },
  varsTags: { world: {}, character: {} },
  progression: null,
  cycles_since_gm: 0,
  gm_trigger: false,
  gm_trigger_batch: null,
  pipeline: { seq: 0, current: null },
};

describe("GET /api/session/state/sys（结构编辑档内模式取数）", () => {
  it("有活跃会话：返回 sys 根的 varsTemplate/varsTags/progression + baseRevision（不含 tagRegistry）", async () => {
    const handleApi = createApiHandler(stubDeps(() => {}, { activeSys: STUB_SYS, revision: 12 }));
    const { res, out } = mockRes();
    assert.equal(await handleApi(mockReq("GET", "/api/session/state/sys"), res), true);
    assert.equal(out.status, 200);
    const body = JSON.parse(out.text) as {
      ok: true;
      data: {
        varsTemplate: unknown;
        varsTags: unknown;
        progression: unknown;
        baseRevision: number;
      };
    };
    assert.equal(body.ok, true);
    assert.deepEqual(body.data.varsTemplate, STUB_SYS.varsTemplate);
    assert.deepEqual(body.data.varsTags, STUB_SYS.varsTags);
    assert.equal("tagRegistry" in body.data, false);
    assert.equal(body.data.progression, null);
    assert.equal(body.data.baseRevision, 12);
  });

  it("无活跃会话：404 NO_ACTIVE_SESSION（前端据此判包基线模式）", async () => {
    const handleApi = createApiHandler(stubDeps(() => {}, { activeSys: null }));
    const { res, out } = mockRes();
    await handleApi(mockReq("GET", "/api/session/state/sys"), res);
    assert.equal(out.status, 404);
    const body = JSON.parse(out.text) as { ok: false; error: { code: string } };
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "NO_ACTIVE_SESSION");
  });
});

describe("PUT /api/session/state sys 载荷（结构编辑档内副本）", () => {
  it("sys 原样并入直编载荷（独立域，不拼进 world），应答附 revision", async () => {
    let captured: { sys?: Record<string, unknown>; world?: unknown } = {};
    const handleApi = createApiHandler(
      stubDeps(
        (payload) => {
          captured = payload as typeof captured;
        },
        { activeSys: STUB_SYS, revision: 13 },
      ),
    );
    const newTemplate = { world: { children: { hp: "number", mana: "number" } }, character: { children: {} } };
    const newProgression = { pointsPerLevel: 4 };
    const { res, out } = mockRes();
    const reqBody = { sys: { varsTemplate: newTemplate, progression: newProgression }, baseRevision: 12 };
    await handleApi(mockReq("PUT", "/api/session/state", reqBody), res);
    assert.equal(out.status, 200);
    // sys 原样转发（合并/解析/级联归 GameSession 直编通道）
    assert.deepEqual(captured.sys, { varsTemplate: newTemplate, progression: newProgression });
    assert.equal(captured.world, undefined, "sys 不再拼进 world 载荷");
    // 应答附保存后 revision（前端保存不关窗时刷新闸值）
    assert.equal((JSON.parse(out.text) as { data: { revision: number } }).data.revision, 13);
  });

  it("sys 形状非法（非对象/空对象/未知字段）→ 400，不触达协调器；与 world 同携 = 两个独立域（合法）", async () => {
    let called = 0;
    const handleApi = createApiHandler(
      stubDeps(
        () => {
          called += 1;
        },
        { activeSys: STUB_SYS },
      ),
    );
    for (const body of [
      { sys: "不是对象" },
      { sys: {} },
      { sys: { tagRegistry: {} } },
    ]) {
      const { res, out } = mockRes();
      await handleApi(mockReq("PUT", "/api/session/state", body), res);
      assert.equal(out.status, 400, JSON.stringify(body));
      assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "VALIDATION_ERROR");
    }
    assert.equal(called, 0);
    // sys 与 world 同携 = 两个独立域，原样转发
    const { res, out } = mockRes();
    await handleApi(
      mockReq("PUT", "/api/session/state", { sys: { varsTags: { world: {}, character: {} } }, world: { hp: 1 } }),
      res,
    );
    assert.equal(out.status, 200);
    assert.equal(called, 1);
  });

  it("无活跃会话：sys 载荷 → 404 NO_ACTIVE_SESSION", async () => {
    const handleApi = createApiHandler(stubDeps(() => {}, { activeSys: null }));
    const { res, out } = mockRes();
    await handleApi(mockReq("PUT", "/api/session/state", { sys: { varsTags: { world: {}, character: {} } } }), res);
    assert.equal(out.status, 404);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "NO_ACTIVE_SESSION");
  });

  it("409 REVISION_CONFLICT 原样透传（details 附 baseRevision/currentRevision）", async () => {
    const handleApi = createApiHandler(
      stubDeps(
        () => {
          throw new RevisionConflictError(12, 15);
        },
        { activeSys: STUB_SYS },
      ),
    );
    const { res, out } = mockRes();
    await handleApi(mockReq("PUT", "/api/session/state", { sys: { varsTags: { world: {}, character: {} } }, baseRevision: 12 }), res);
    assert.equal(out.status, 409);
    const body = JSON.parse(out.text) as { error: { code: string; details: { baseRevision: number; currentRevision: number } } };
    assert.equal(body.error.code, "REVISION_CONFLICT");
    assert.deepEqual(body.error.details, { baseRevision: 12, currentRevision: 15 });
  });
});

// ---------------------------------------------------------------------------
// GET /api/progression：升级入口只看等级差（canUpgrade = current > upgraded），
// bonus 照常返回供面板显示/预算——余额不为零但等级已处理完 = 不可进入升级。
// ---------------------------------------------------------------------------

describe("GET /api/progression（加点目标表与升级入口）", () => {
  const SYS_WITH_PROGRESSION = buildSysFile({ progression: { pointsPerLevel: 3 } });

  /** 显式目标表专用模板：stats.HP / stats.MP 的 origin/max/current 都声明。 */
  const ALLOC_TEMPLATE = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: {
          valueType: "tag_object_list",
          formula: {
            op: "union",
            terms: [
              { attach: [] as string[] },
              { sys: "cid" },
              { sys: "location" },
              { sys: "channel" },
              { sys: "upgradable" },
              { sys: "has_bonus" },
            ],
          },
        },
        stats: {
          children: {
            HP: { children: { origin: "number", max: "number", current: "number" } },
            MP: { children: { origin: "number", max: "number", current: "number" } },
          },
        },
      },
    },
  };

  const ALLOC_PROGRESSION = {
    pointsPerLevel: 3,
    allocate: {
      targets: [
        { id: "HP", label: "生命", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 2 } },
        {
          id: "MP",
          label: "法力",
          path: "characters.{cid}.stats.MP.origin",
          mode: { kind: "fixed", value: 1 },
          gate: { minLevel: 10 },
        },
        { id: "PEN", path: "characters.{cid}.stats.HP.current", mode: { kind: "dice", expr: "1d4" } },
      ],
    },
  };

  async function progressionOf(
    player: CharacterState,
    sys?: Record<string, unknown>,
  ): Promise<{ enabled: boolean; player: Record<string, unknown>; [key: string]: unknown }> {
    // 档内模式下玩家视图取自统一角色注入投影（与 NPC 注入/下行快照同源）
    const activeSys = sys ?? (SYS_WITH_PROGRESSION as unknown as Record<string, unknown>);
    const truth = buildTruthStores({ characters: { C0: player } });
    const actorView = buildPlayerActorProjection(truth, parseSys(activeSys as unknown as SysFile));
    // wire = 单树：快照 characters 是实例树目录
    const handleApi = createApiHandler(
      stubDeps(() => {}, {
        activeSys,
        revision: 5,
        snapshot: { state: { characters: { C0: characterTreeOf(player) } }, actorView },
      }),
    );
    const { res, out } = mockRes();
    assert.equal(await handleApi(mockReq("GET", "/api/progression"), res), true);
    assert.equal(out.status, 200);
    const body = JSON.parse(out.text) as {
      ok: true;
      data: { enabled: boolean; player: Record<string, unknown>; [key: string]: unknown };
    };
    return body.data;
  }

  it("有未处理等级：canUpgrade = true，bonus 照常返回", async () => {
    const data = await progressionOf(
      buildCharacterState({ cid: "C0", isPlayer: true, level: { current: 3, upgraded: 1 }, bonus: 7 }),
    );
    assert.equal(data.enabled, true);
    assert.equal(data.player["canUpgrade"], true);
    assert.equal(data.player["bonus"], 7);
  });

  it("等级已处理完但 bonus > 0：canUpgrade = false（余额不构成入口），bonus 仍返回", async () => {
    const data = await progressionOf(
      buildCharacterState({ cid: "C0", isPlayer: true, level: { current: 3, upgraded: 3 }, bonus: 7 }),
    );
    assert.equal(data.enabled, true);
    assert.equal(data.player["canUpgrade"], false);
    assert.equal(data.player["bonus"], 7);
  });

  it("显式目标表：逐目标属性视图（含锁定原因与 origin 详情）", async () => {
    const sys = buildSysFile({
      varsTemplate: ALLOC_TEMPLATE,
      progression: ALLOC_PROGRESSION,
    }) as unknown as Record<string, unknown>;
    const data = await progressionOf(
      buildCharacterState({
        cid: "C0",
        isPlayer: true,
        level: { current: 5, upgraded: 5 },
        bonus: 3,
        vars: {
          attachtags: { value: [], tags: [] },
          has_tag: { value: [], tags: [] },
          stats: {
            HP: {
              origin: { value: 10, tags: [] },
              max: { value: 20, tags: [] },
              current: { value: 15, tags: [] },
            },
            MP: { origin: { value: 3, tags: [] } },
          },
        },
      }),
      sys,
    );

    assert.equal(data.enabled, true);
    const attributes = data.player["attributes"] as Array<Record<string, unknown>>;
    assert.equal(attributes.length, 3);
    for (const attr of attributes) {
      for (const key of ["target", "label", "path", "value", "mode", "modeText", "enabled"] as const) {
        assert.ok(key in attr, `attribute 缺字段 ${key}`);
      }
    }

    const hp = attributes.find((attr) => attr["target"] === "HP");
    assert.ok(hp);
    assert.equal(hp["label"], "生命");
    assert.equal(hp["path"], "characters.C0.stats.HP.origin");
    assert.equal(hp["value"], 10);
    assert.deepEqual(hp["mode"], { kind: "fixed", value: 2 });
    assert.equal(hp["modeText"], "1 点 = +2");
    assert.equal(hp["enabled"], true);
    assert.equal(hp["detail"], "上限 20 / 当前 15");

    const mp = attributes.find((attr) => attr["target"] === "MP");
    assert.ok(mp);
    assert.equal(mp["enabled"], false);
    assert.equal(mp["lockedReason"], "需要等级 10");
    assert.equal(mp["modeText"], "1 点 = +1");

    const pen = attributes.find((attr) => attr["target"] === "PEN");
    assert.ok(pen);
    assert.equal(pen["label"], "PEN", "label 缺省 = id");
    assert.equal(pen["modeText"], "1 点 = 1d4");
    assert.equal(pen["detail"], null, "非 .origin 路径无同层详情");
  });
});

// ---------------------------------------------------------------------------
// GET/PUT /api/worlds/:setId/routes 与 PUT /api/characters/:id manifest.routes
// ---------------------------------------------------------------------------

describe("GET/PUT /api/worlds/:setId/routes 与角色私有 routes 往返校验", () => {
  function setupWorldPack() {
    const root = tempDir("airp-routes-api-");
    const assetsDir = path.join(root, "assets");
    const worldDir = path.join(assetsDir, "demo");
    fs.mkdirSync(path.join(worldDir, "characters"), { recursive: true });
    let markedStale = 0;
    const baseDeps = stubDeps(() => {});
    const deps: ApiDeps = {
      ...baseDeps,
      coordinator: {
        ...baseDeps.coordinator,
        markStale: () => {
          markedStale += 1;
        },
      } as unknown as SessionCoordinator,
      dirs: {
        ...baseDeps.dirs,
        assetsDir,
      },
    };
    const handleApi = createApiHandler(deps);
    return { assetsDir, worldDir, handleApi, getMarkedStale: () => markedStale };
  }

  it("缺 world.json 时 GET 返回 { routes: {} }；存在外壳与裸值时物化并保留可选字段", async () => {
    const { worldDir, handleApi } = setupWorldPack();
    const res1 = mockRes();
    assert.equal(await handleApi(mockReq("GET", "/api/worlds/demo/routes"), res1.res), true);
    assert.equal(res1.out.status, 200);
    assert.deepEqual(JSON.parse(res1.out.text), { ok: true, data: { routes: {} } });

    fs.writeFileSync(
      path.join(worldDir, "world.json"),
      JSON.stringify({
        actions: [{ id: "keep" }],
        routes: {
          shield_absorb: {
            source: { value: "resources.HP.current", tags: [] },
            mode: { value: "intercept", tags: [] },
            direction: { value: "decrease", tags: [] },
            target: { value: "resources.SHIELD.current", tags: [] },
            threshold: { value: "0", tags: [] },
            ratio: { value: 1, tags: [] },
            priority: { value: 10, tags: [] },
            describe: { value: "护盾抵伤", tags: [] },
            active_when: "resources.SHIELD.current > 0",
          },
          cross_transfer: {
            source: "characters.C1.resources.HP.current",
            mode: "overflow",
            direction: "decrease",
            target: "characters.C2.resources.HP.current",
            threshold: 0,
            ref: "world.presets.transfer",
          },
        },
      }),
    );

    const res2 = mockRes();
    await handleApi(mockReq("GET", "/api/worlds/demo/routes"), res2.res);
    assert.equal(res2.out.status, 200);
    const body2 = JSON.parse(res2.out.text) as { ok: true; data: { routes: Record<string, any> } };
    assert.deepEqual(body2.data.routes["shield_absorb"], {
      source: "resources.HP.current",
      mode: "intercept",
      direction: "decrease",
      target: "resources.SHIELD.current",
      threshold: "0",
      ratio: 1,
      priority: 10,
      describe: "护盾抵伤",
      active_when: "resources.SHIELD.current > 0",
    });
    assert.deepEqual(body2.data.routes["cross_transfer"], {
      source: "characters.C1.resources.HP.current",
      mode: "overflow",
      direction: "decrease",
      target: "characters.C2.resources.HP.current",
      threshold: "0",
      ref: "world.presets.transfer",
    });
  });

  it("PUT /api/worlds/:setId/routes 写入合法通用与跨角色路由、保留 world.json 其余字段并 markStale", async () => {
    const { worldDir, handleApi, getMarkedStale } = setupWorldPack();
    const worldFile = path.join(worldDir, "world.json");
    fs.writeFileSync(
      worldFile,
      JSON.stringify({
        time: { clock: { value: 120, tags: [] } },
        actions: [{ id: "attack" }],
        calendars: [{ name: "标准历", T: [] }],
      }),
    );

    const payload = {
      shield_absorb: {
        source: "resources.HP.current",
        mode: "intercept",
        direction: "decrease",
        target: "resources.SHIELD.current",
        threshold: 0,
        ratio: 1,
        priority: 10,
        active_when: "resources.SHIELD.current > 0",
        describe: "护盾前置吸收",
      },
      damage_transfer: {
        source: "characters.C1.resources.HP.current",
        mode: "overflow",
        direction: "decrease",
        target: "characters.C2.resources.HP.current",
        threshold: "10",
        ratio: 0.5,
      },
    };
    const putRes = mockRes();
    await handleApi(mockReq("PUT", "/api/worlds/demo/routes", payload), putRes.res);
    assert.equal(putRes.out.status, 200);
    const putBody = JSON.parse(putRes.out.text) as { ok: true; data: Record<string, any> };
    assert.equal(putBody.data["ok"], true);
    assert.equal(putBody.data["note"], "已保存，修改在新会话生效");
    assert.equal(putBody.data["routes"]["shield_absorb"]["threshold"], "0");
    assert.equal(getMarkedStale(), 1);

    const disk = JSON.parse(fs.readFileSync(worldFile, "utf8")) as Record<string, unknown>;
    assert.deepEqual(disk["time"], { clock: { value: 120, tags: [] } });
    assert.deepEqual(disk["actions"], [{ id: "attack" }]);
    assert.deepEqual(disk["calendars"], [{ name: "标准历", T: [] }]);
    assert.equal((disk["routes"] as Record<string, any>)["damage_transfer"]["ratio"], 0.5);

    // 兼容 { routes: ... } 包装形态与空字典清空
    const putWrapRes = mockRes();
    await handleApi(mockReq("PUT", "/api/worlds/demo/routes", { routes: {} }), putWrapRes.res);
    assert.equal(putWrapRes.out.status, 200);
    const getRes = mockRes();
    await handleApi(mockReq("GET", "/api/worlds/demo/routes"), getRes.res);
    assert.deepEqual(JSON.parse(getRes.out.text), { ok: true, data: { routes: {} } });
  });

  it("PUT /api/worlds/:setId/routes 非法键名、enabled 开关、坏比例或坏 active_when 返回 400 且零落盘", async () => {
    const { worldDir, handleApi, getMarkedStale } = setupWorldPack();
    const worldFile = path.join(worldDir, "world.json");
    const original = JSON.stringify({ actions: [{ id: "keep" }], routes: {} });
    fs.writeFileSync(worldFile, original);

    const badPayloads: unknown[] = [
      [],
      { "bad.key": { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0" } },
      { active_when: { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0" } },
      { "123": { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0" } },
      { "*": { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0" } },
      { r1: { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0", enabled: true } },
      { r1: { source: "", mode: "intercept", direction: "decrease", target: "shield", threshold: "0" } },
      { r1: { source: "hp", mode: "bad_mode", direction: "decrease", target: "shield", threshold: "0" } },
      { r1: { source: "hp", mode: "intercept", direction: "bad_dir", target: "shield", threshold: "0" } },
      { r1: { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0", ratio: 0 } },
      { r1: { source: "hp", mode: "overflow", direction: "increase", target: "rage", threshold: "10", ratio: 0 } },
      { r1: { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0", active_when: "1d6 > 0" } },
      { r1: { source: "hp", mode: "intercept", direction: "decrease", target: "shield", threshold: "0", active_when: "hp > (" } },
    ];

    for (const bad of badPayloads) {
      const { res, out } = mockRes();
      await handleApi(mockReq("PUT", "/api/worlds/demo/routes", bad), res);
      assert.equal(out.status, 400, JSON.stringify(bad));
      assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "VALIDATION_ERROR");
    }
    assert.equal(fs.readFileSync(worldFile, "utf8"), original);
    assert.equal(getMarkedStale(), 0);
  });

  it("PUT /api/characters/:id 支持 manifest.routes 校验与完整往返，非法路由 400 零落盘", async () => {
    const { worldDir, handleApi } = setupWorldPack();
    const c1File = path.join(worldDir, "characters", "C1.json");
    const baseChar = {
      id: "C1",
      name: "卫兵",
      reaction: 0,
      location: { name: "门前" },
      timer: 0,
      group: 0,
      initiative: null,
      channel: null,
      acted: false,
      level: { current: 1, upgraded: 1 },
      omniscience: 0,
      isPlayer: false,
      relations: [],
      tools: [],
      initial_memories: [],
      vars: {},
    };
    fs.writeFileSync(c1File, JSON.stringify(baseChar));

    const withRoutes = {
      ...baseChar,
      routes: {
        rage_absorb: {
          source: "resources.HP.current",
          mode: "overflow",
          direction: "decrease",
          target: "resources.RAGE.current",
          threshold: 0,
          ratio: -1,
          priority: 2,
          active_when: "resources.RAGE.current < 100",
          describe: "掉血转怒气",
        },
      },
    };
    const put1 = mockRes();
    await handleApi(mockReq("PUT", "/api/characters/C1?set=demo", withRoutes), put1.res);
    assert.equal(put1.out.status, 200);

    const get1 = mockRes();
    await handleApi(mockReq("GET", "/api/characters/C1?set=demo", undefined), get1.res);
    assert.equal(get1.out.status, 200);
    const saved = (JSON.parse(get1.out.text) as { ok: true; data: Record<string, any> }).data;
    assert.deepEqual(saved["routes"], {
      rage_absorb: {
        source: "resources.HP.current",
        mode: "overflow",
        direction: "decrease",
        target: "resources.RAGE.current",
        threshold: "0",
        ratio: -1,
        priority: 2,
        active_when: "resources.RAGE.current < 100",
        describe: "掉血转怒气",
      },
    });

    // 非法路由 400 且不覆盖磁盘
    const snapshotBeforeBad = fs.readFileSync(c1File, "utf8");
    const badPut = mockRes();
    await handleApi(
      mockReq("PUT", "/api/characters/C1?set=demo", {
        ...baseChar,
        routes: {
          bad_rule: {
            source: "resources.HP.current",
            mode: "intercept",
            direction: "decrease",
            target: "resources.SHIELD.current",
            threshold: "0",
            ratio: -1,
          },
        },
      }),
      badPut.res,
    );
    assert.equal(badPut.out.status, 400);
    assert.equal(fs.readFileSync(c1File, "utf8"), snapshotBeforeBad);

    // 空 {} 路由字典可保存往返
    const emptyPut = mockRes();
    await handleApi(mockReq("PUT", "/api/characters/C1?set=demo", { ...baseChar, routes: {} }), emptyPut.res);
    assert.equal(emptyPut.out.status, 200);
    const get2 = mockRes();
    await handleApi(mockReq("GET", "/api/characters/C1?set=demo"), get2.res);
    assert.deepEqual((JSON.parse(get2.out.text) as { data: Record<string, any> }).data["routes"], {});
  });
});
