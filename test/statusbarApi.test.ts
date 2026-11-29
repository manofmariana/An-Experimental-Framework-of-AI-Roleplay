/**
 * /api/statusbar 集成（integration 套件；真实路由表 + 真实文件 IO，会话协调器注入 fake）：
 * - GET 包基线（?set=，缺省 DEFAULT_WORLD_SET）/ 档内副本（活跃会话），缺文件空 zones；
 * - PUT 包基线：语义机检后原子写包文件 + markStale，非法 400 零落盘；
 * - PUT 档内：写 run 根副本，不触 Coordinator 直编、不推 revision；
 * - 损坏的既有文件 GET 按 500 INTERNAL_ERROR 报，PUT 用户输入按 400。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { DEFAULT_WORLD_SET } from "../src/config.js";
import type { UserDirectories } from "../src/resources/userDirectories.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { createApiHandler, type ApiDeps } from "../src/server/http/router.js";
import { buildSysFile, TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";
import { tempDir } from "./harness/tempDir.js";

/** 活跃会话 sys（模板 = 测试变量模板；parseSys 可完整解析）。 */
const STUB_SYS = buildSysFile();

/** 协调器桩：可设活跃 runId / activeSys / revision，记录 markStale 与直编调用次数。 */
interface StubState {
  runId: string | null;
  sys: unknown | null;
  revision: number | null;
  markStaleCalls: number;
  applyDirectEditCalls: number;
}

function stubState(overrides?: Partial<StubState>): StubState {
  return {
    runId: null,
    sys: STUB_SYS,
    revision: 7,
    markStaleCalls: 0,
    applyDirectEditCalls: 0,
    ...overrides,
  };
}

/** 临时根 + 注入依赖（assets/save 全部指向临时目录）。 */
function makeDeps(root: string, state: StubState): ApiDeps {
  const dirs: UserDirectories = {
    ...resolveUserDirectories("test"),
    root,
    assetsDir: path.join(root, "assets"),
    saveDir: path.join(root, "save"),
    presetsDir: path.join(root, "api-presets"),
    secretsFile: path.join(root, "secrets.json"),
    settingsFile: path.join(root, "settings.json"),
  };
  const coordinator = {
    get currentRunId() {
      return state.runId;
    },
    get currentRevision() {
      return state.revision;
    },
    activeSys: () => (state.runId === null ? null : state.sys),
    markStale: () => {
      state.markStaleCalls += 1;
    },
    applyDirectEdit: () => {
      state.applyDirectEditCalls += 1;
      throw new Error("档内副本写入不应调用 applyDirectEdit");
    },
  } as unknown as SessionCoordinator;
  return { coordinator, dirs, config: { dirs, env: {}, legacyConfigFile: path.join(root, "config.json") } };
}

/** 世界包最小夹具：vars-template + effects 必需，statusbar 可选（对象或原文）。 */
function setupWorld(deps: ApiDeps, setId: string, statusbar?: unknown): string {
  const dir = path.join(deps.dirs.assetsDir, setId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vars-template.json"), JSON.stringify(TEST_VARS_TEMPLATE_RAW, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "effects.json"), JSON.stringify({ patterns: {} }, null, 2) + "\n");
  if (statusbar !== undefined) {
    fs.writeFileSync(
      path.join(dir, "statusbar.json"),
      typeof statusbar === "string" ? statusbar : JSON.stringify(statusbar, null, 2) + "\n",
    );
  }
  return dir;
}

function mockReq(method: string, url: string, body?: unknown): IncomingMessage {
  const req = Readable.from(
    body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))],
  ) as unknown as IncomingMessage;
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

/** 走一次完整路由；返回状态码与 envelope 解析结果。 */
async function call(
  handleApi: ReturnType<typeof createApiHandler>,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const { res, out } = mockRes();
  assert.equal(await handleApi(mockReq(method, url, body), res), true);
  return { status: out.status, body: JSON.parse(out.text) as unknown };
}

const VALID_ZONES = {
  side: [{ part: "card", bind: "characters.C0.name", label: "姓名" }],
  bottom: [{ part: "progress", bind: "world.hp", label: "生命", min: 0, max: 100 }],
};

describe("GET /api/statusbar（包基线模式）", () => {
  it("缺 statusbar.json → 200 空 zones + mode pack", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState());
    setupWorld(deps, "w");
    const { status, body } = await call(createApiHandler(deps), "GET", "/api/statusbar?set=w");
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, data: { zones: { side: [], bottom: [] }, mode: "pack" } });
  });

  it("既有文件 → 返回规范化 zones（缺省区补空数组）", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState());
    setupWorld(deps, "w", { zones: { side: [{ part: "card", bind: "characters.C0.name" }] } });
    const { status, body } = await call(createApiHandler(deps), "GET", "/api/statusbar?set=w");
    assert.equal(status, 200);
    assert.deepEqual(body.data.zones, { side: [{ part: "card", bind: "characters.C0.name" }], bottom: [] });
    assert.equal(body.data.mode, "pack");
  });

  it("缺省 ?set= → DEFAULT_WORLD_SET", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState());
    setupWorld(deps, DEFAULT_WORLD_SET, { zones: { side: [{ part: "menu", bind: "world" }] } });
    const { status, body } = await call(createApiHandler(deps), "GET", "/api/statusbar");
    assert.equal(status, 200);
    assert.equal(body.data.mode, "pack");
    assert.deepEqual(body.data.zones.side, [{ part: "menu", bind: "world" }]);
  });

  it("包不存在 → 404 WORLD_SET_NOT_FOUND；损坏文件 → 500 INTERNAL_ERROR", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState());
    setupWorld(deps, "w", "{not json");
    const handle = createApiHandler(deps);
    const missing = await call(handle, "GET", "/api/statusbar?set=nope");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "WORLD_SET_NOT_FOUND");
    const corrupt = await call(handle, "GET", "/api/statusbar?set=w");
    assert.equal(corrupt.status, 500);
    assert.equal(corrupt.body.error.code, "INTERNAL_ERROR");
    assert.match(corrupt.body.error.message, /statusbar\.json 损坏/);
  });
});

describe("GET /api/statusbar（档内副本模式）", () => {
  it("有活跃会话：读 run 根副本，mode active；缺文件 → 空 zones", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const state = stubState({ runId: "run-1" });
    const deps = makeDeps(root, state);
    fs.mkdirSync(path.join(deps.dirs.saveDir, "run-1"), { recursive: true });
    const handle = createApiHandler(deps);
    const empty = await call(handle, "GET", "/api/statusbar");
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.data, { zones: { side: [], bottom: [] }, mode: "active" });
    // 写入档内副本后按档内内容返回（不读包基线）
    fs.writeFileSync(
      path.join(deps.dirs.saveDir, "run-1", "statusbar.json"),
      JSON.stringify({ zones: VALID_ZONES }, null, 2) + "\n",
    );
    const stored = await call(handle, "GET", "/api/statusbar");
    assert.equal(stored.status, 200);
    assert.deepEqual(stored.body.data.zones, VALID_ZONES);
    assert.equal(stored.body.data.mode, "active");
  });

  it("档内副本损坏 → 500 INTERNAL_ERROR（不是 400）", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState({ runId: "run-1" }));
    const dir = path.join(deps.dirs.saveDir, "run-1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "statusbar.json"), JSON.stringify({ zones: { side: [{ part: "card", bind: "world" }] } }));
    const { status, body } = await call(createApiHandler(deps), "GET", "/api/statusbar");
    assert.equal(status, 500);
    assert.equal(body.error.code, "INTERNAL_ERROR");
    assert.match(body.error.message, /statusbar\.json 损坏/);
  });
});

describe("PUT /api/statusbar（包基线模式）", () => {
  it("合法：写包文件（规范化）+ markStale，返回新会话生效 note", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const state = stubState();
    const deps = makeDeps(root, state);
    const worldDir = setupWorld(deps, "w");
    const { status, body } = await call(createApiHandler(deps), "PUT", "/api/statusbar?set=w", {
      zones: { side: [{ part: "menu", bind: "name", repeat: "characters.C0.skills" }] },
    });
    assert.equal(status, 200);
    assert.equal(body.data.note, "已保存，新会话生效");
    assert.deepEqual(body.data.zones, {
      side: [{ part: "menu", bind: "name", repeat: "characters.C0.skills" }],
      bottom: [],
    });
    assert.equal(state.markStaleCalls, 1);
    assert.equal(state.applyDirectEditCalls, 0);
    assert.equal(
      fs.readFileSync(path.join(worldDir, "statusbar.json"), "utf8"),
      JSON.stringify({ zones: body.data.zones }, null, 2) + "\n",
    );
  });

  it("语义非法 → 400 VALIDATION_ERROR，零落盘零 markStale", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const state = stubState();
    const deps = makeDeps(root, state);
    const worldDir = setupWorld(deps, "w");
    const { status, body } = await call(createApiHandler(deps), "PUT", "/api/statusbar?set=w", {
      zones: { side: [{ part: "card", bind: "world.region" }] },
    });
    assert.equal(status, 400);
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.match(body.error.message, /zones\.side\[0\]/);
    assert.equal(fs.existsSync(path.join(worldDir, "statusbar.json")), false);
    assert.equal(state.markStaleCalls, 0);
  });

  it("schema 非法 / 非 JSON → 400，零落盘；包缺少 vars-template → 500", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const state = stubState();
    const deps = makeDeps(root, state);
    const worldDir = setupWorld(deps, "w");
    const handle = createApiHandler(deps);
    const schema = await call(handle, "PUT", "/api/statusbar?set=w", { zones: { top: [] } });
    assert.equal(schema.status, 400);
    assert.equal(schema.body.error.code, "VALIDATION_ERROR");
    const badJson = await call(handle, "PUT", "/api/statusbar?set=w", "{not json");
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.error.code, "BAD_JSON");
    assert.equal(fs.existsSync(path.join(worldDir, "statusbar.json")), false);
    // 包损坏（缺 vars-template.json）：语义机检上下文不可得 → 500，不落盘
    fs.rmSync(path.join(worldDir, "vars-template.json"));
    const corrupt = await call(handle, "PUT", "/api/statusbar?set=w", { zones: { side: [] } });
    assert.equal(corrupt.status, 500);
    assert.equal(corrupt.body.error.code, "INTERNAL_ERROR");
    assert.match(corrupt.body.error.message, /vars-template\.json/);
    assert.equal(fs.existsSync(path.join(worldDir, "statusbar.json")), false);
    assert.equal(state.markStaleCalls, 0);
  });
});

describe("PUT /api/statusbar（档内副本模式）", () => {
  it("合法：直接写 run 根副本，不触直编、不推 revision", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const state = stubState({ runId: "run-1", revision: 7 });
    const deps = makeDeps(root, state);
    const runDir = path.join(deps.dirs.saveDir, "run-1");
    fs.mkdirSync(runDir, { recursive: true });
    const { status, body } = await call(createApiHandler(deps), "PUT", "/api/statusbar", { zones: VALID_ZONES });
    assert.equal(status, 200);
    assert.equal(body.data.note, "已保存，立即生效");
    assert.deepEqual(body.data.zones, VALID_ZONES);
    assert.equal(state.revision, 7, "不推 revision");
    assert.equal(state.markStaleCalls, 0, "档内模式不 markStale");
    assert.equal(state.applyDirectEditCalls, 0, "不触 Coordinator 直编");
    assert.equal(
      fs.readFileSync(path.join(runDir, "statusbar.json"), "utf8"),
      JSON.stringify({ zones: VALID_ZONES }, null, 2) + "\n",
    );
  });

  it("语义非法 → 400 且不覆盖既有副本", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState({ runId: "run-1" }));
    const runDir = path.join(deps.dirs.saveDir, "run-1");
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, "statusbar.json");
    fs.writeFileSync(file, JSON.stringify({ zones: VALID_ZONES }, null, 2) + "\n");
    const before = fs.readFileSync(file, "utf8");
    const { status, body } = await call(createApiHandler(deps), "PUT", "/api/statusbar", {
      zones: { side: [{ part: "progress", bind: "characters.C0.name" }] },
    });
    assert.equal(status, 400);
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.equal(fs.readFileSync(file, "utf8"), before);
  });

  it("活跃会话但 activeSys 不可用 → 500 INTERNAL_ERROR", async (t) => {
    const root = tempDir("airp-statusbar-api-", t);
    const deps = makeDeps(root, stubState({ runId: "run-1", sys: null }));
    fs.mkdirSync(path.join(deps.dirs.saveDir, "run-1"), { recursive: true });
    const { status, body } = await call(createApiHandler(deps), "PUT", "/api/statusbar", { zones: { side: [] } });
    assert.equal(status, 500);
    assert.equal(body.error.code, "INTERNAL_ERROR");
    assert.match(body.error.message, /会话状态不可用/);
  });
});
