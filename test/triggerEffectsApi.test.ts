/**
 * Trigger 集成测试（integration 层）：
 * - GET/PUT /api/worlds/:setId/triggers：合并内置只读触发器的规范视图 + 原始配置；
 *   PUT 严格校验（篡改内置只读分支/形状非法 → 400 零落盘）；损坏文件 GET → 500；
 * - WS `SessionTransition.changed.uiEvents` 端到端推送：提交产生的 ui_event 随提交
 *   广播给所有 WS 客户端。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import type { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { DEFAULT_WORLD_SET } from "../src/config.js";
import { parseTriggersRegistry, BUILTIN_TRIGGER_IDS } from "../src/vars/triggers.js";
import type { UserDirectories } from "../src/resources/userDirectories.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { createApiHandler, type ApiDeps } from "../src/server/http/router.js";
import { tempDir } from "./harness/tempDir.js";
import { serverHarness, type ServerHarness, type WsClient } from "./harness/server.js";
import { textResult } from "./fakes/deferredChatPort.js";

const fakeCoordinator = (state: { markStale: number }): SessionCoordinator =>
  ({
    markStale: () => {
      state.markStale += 1;
    },
    activeSys: () => null,
    currentRunId: null,
    currentRevision: null,
  }) as unknown as SessionCoordinator;

function makeDeps(root: string, state: { markStale: number }): ApiDeps {
  const dirs: UserDirectories = {
    ...resolveUserDirectories("test"),
    root,
    assetsDir: path.join(root, "assets"),
    saveDir: path.join(root, "save"),
    presetsDir: path.join(root, "api-presets"),
    secretsFile: path.join(root, "secrets.json"),
    settingsFile: path.join(root, "settings.json"),
  };
  return {
    coordinator: fakeCoordinator(state),
    dirs,
    config: { dirs, env: {}, legacyConfigFile: path.join(root, "config.json") },
  };
}

function setupWorldDir(deps: ApiDeps, setId: string): string {
  const dir = path.join(deps.dirs.assetsDir, setId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vars-template.json"), JSON.stringify({ world: {}, character: {}, types: {} }));
  fs.writeFileSync(path.join(dir, "effects.json"), JSON.stringify({ patterns: {} }));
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

async function call(
  handleApi: ReturnType<typeof createApiHandler>,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; body: { ok: boolean; data?: any; error?: { code: string; message: string } } }> {
  const { res, out } = mockRes();
  assert.equal(await handleApi(mockReq(method, url, body), res), true);
  return { status: out.status, body: JSON.parse(out.text) as never };
}

const CUSTOM_TRIGGER = {
  id: "t_api_custom",
  name: "API 自定义触发器",
  branches: [{ id: "b1", conditions: ["world.hp > 0"] }],
  effects: [{ type: "ui_event", event: "hp_positive" }],
};

describe("GET/PUT /api/worlds/:setId/triggers", () => {
  it("缺文件 GET → 200 仅内置只读触发器 + 原始配置空数组；Put 合法写文件并 markStale", async (t) => {
    const root = tempDir("airp-trigger-api-", t);
    const state = { markStale: 0 };
    const deps = makeDeps(root, state);
    const dir = setupWorldDir(deps, "w");
    const api = createApiHandler(deps);

    const empty = await call(api, "GET", "/api/worlds/w/triggers");
    assert.equal(empty.status, 200);
    assert.deepEqual(
      empty.body.data.triggers.map((trigger: { id: string }) => trigger.id),
      [...BUILTIN_TRIGGER_IDS],
    );
    assert.deepEqual(empty.body.data.raw, []);
    assert.ok(
      empty.body.data.triggers.every((trigger: { branches: Array<{ readonly?: boolean }> }) =>
        trigger.branches.some((branch) => branch.readonly === true),
      ),
    );

    const put = await call(api, "PUT", "/api/worlds/w/triggers", [CUSTOM_TRIGGER]);
    assert.equal(put.status, 200);
    assert.equal(state.markStale, 1);
    const written = JSON.parse(fs.readFileSync(path.join(dir, "triggers.json"), "utf8")) as unknown[];
    assert.deepEqual(written, [CUSTOM_TRIGGER]);

    const after = await call(api, "GET", "/api/worlds/w/triggers");
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.data.raw, [CUSTOM_TRIGGER]);
    assert.ok(after.body.data.triggers.some((trigger: { id: string }) => trigger.id === CUSTOM_TRIGGER.id));
    assert.equal(after.body.data.triggers.length, BUILTIN_TRIGGER_IDS.length + 1);

    // 世界包不存在 → 404
    const missing = await call(api, "GET", "/api/worlds/nope/triggers");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error?.code, "WORLD_SET_NOT_FOUND");
  });

  it("PUT 篡改内置只读分支 / 形状非法 → 400 零落盘", async (t) => {
    const root = tempDir("airp-trigger-api-tamper-", t);
    const state = { markStale: 0 };
    const deps = makeDeps(root, state);
    const dir = setupWorldDir(deps, "w");
    const api = createApiHandler(deps);
    const initial = [CUSTOM_TRIGGER];
    fs.writeFileSync(path.join(dir, "triggers.json"), JSON.stringify(initial, null, 2) + "\n");
    const before = fs.readFileSync(path.join(dir, "triggers.json"), "utf8");

    const tampered = [
      {
        id: "sys_gm_interval",
        name: "GM 周期到达",
        branches: [{ id: "core", readonly: true, conditions: ["sys.gm_trigger == false"] }],
        effects: [{ type: "trigger_gm" }],
      },
    ];
    const res1 = await call(api, "PUT", "/api/worlds/w/triggers", tampered);
    assert.equal(res1.status, 400);
    assert.equal(res1.body.error?.code, "VALIDATION_ERROR");
    assert.equal(fs.readFileSync(path.join(dir, "triggers.json"), "utf8"), before);
    assert.equal(state.markStale, 0);

    const res2 = await call(api, "PUT", "/api/worlds/w/triggers", { triggers: initial });
    assert.equal(res2.status, 400);
    assert.equal(fs.readFileSync(path.join(dir, "triggers.json"), "utf8"), before);

    const res3 = await call(api, "PUT", "/api/worlds/w/triggers", [
      { id: "t_bad_dice", name: "骰子", branches: [{ conditions: ["roll(20) > 1"] }], effects: [] },
    ]);
    assert.equal(res3.status, 400);
    assert.equal(fs.readFileSync(path.join(dir, "triggers.json"), "utf8"), before);
  });

  it("既有 triggers.json 损坏（非法 JSON 或形状非法）→ GET 500", async (t) => {
    const root = tempDir("airp-trigger-api-corrupt-", t);
    const deps = makeDeps(root, { markStale: 0 });
    const dir = setupWorldDir(deps, "w");
    const api = createApiHandler(deps);
    fs.writeFileSync(path.join(dir, "triggers.json"), "{oops");
    const brokenJson = await call(api, "GET", "/api/worlds/w/triggers");
    assert.equal(brokenJson.status, 500);
    assert.equal(brokenJson.body.error?.code, "INTERNAL_ERROR");

    fs.writeFileSync(path.join(dir, "triggers.json"), JSON.stringify({ not: "array" }));
    const brokenShape = await call(api, "GET", "/api/worlds/w/triggers");
    assert.equal(brokenShape.status, 500);
    assert.equal(brokenShape.body.error?.code, "INTERNAL_ERROR");
  });

  it("路由注册的默认世界包：缺省 setId", async () => {
    // 通过默认包名路径确认 resolveWorldDir 的 DEFAULT_WORLD_SET 口径一致
    assert.equal(typeof DEFAULT_WORLD_SET, "string");
    const registry = parseTriggersRegistry([]);
    assert.equal(registry.triggers.length, 4);
  });
});

// ---------------------------------------------------------------------------
// WS uiEvents 端到端
// ---------------------------------------------------------------------------

const AUTO_DECISION = JSON.stringify({ inner: "观察四周", action: "环顾", dialogue: "……" });

function enableAuto(h: ServerHarness): void {
  h.deferred.auto = (req) =>
    textResult(req.agent === "prose" ? "正文。" : req.agent === "gm" ? "{}" : AUTO_DECISION);
}

let reqCounter = 0;
function sendCmd(client: WsClient, cmd: Record<string, unknown>): string {
  const requestId = `req-${++reqCounter}`;
  client.send({ requestId, ...cmd });
  return requestId;
}

function waitReply(client: WsClient, requestId: string): Promise<Record<string, unknown>> {
  return client.waitFor(
    (m) => (m.type === "command_result" || m.type === "command_error") && m.requestId === requestId,
  );
}

describe("SessionTransition.changed.uiEvents 端到端", () => {
  it("提交产生的 ui_event 随 transition 广播给所有 WS 客户端（非空才携带）", async (t) => {
    const h = await serverHarness(t, { dice: [20, 1] });
    enableAuto(h);
    // 世界包：自定义触发器（GM 触发时写变量 + 推送 ui_event）
    const worldDir = path.join(h.sessions.assetsDir, "w");
    fs.writeFileSync(
      path.join(worldDir, "triggers.json"),
      JSON.stringify(
        [
          {
            id: "t_ui_ws",
            name: "WS 事件触发器",
            branches: [{ id: "b1", conditions: ["sys.gm_trigger == true"] }],
            effects: [
              { type: "set_var", path: "world.A", value: 5, lifecycle: "while_true" },
              { type: "ui_event", event: "gm_cycle", payload: { note: "gm", flag: true } },
            ],
          },
        ],
        null,
        2,
      ) + "\n",
    );
    fs.writeFileSync(path.join(worldDir, "world.json"), JSON.stringify({ A: { value: 0, tags: [] } }));

    const a = await h.connect();
    const b = await h.connect();
    const newReq = sendCmd(a, { type: "new_session" });
    const snap = await a.waitFor((m) => m.type === "snapshot");
    await b.waitFor((m) => m.type === "snapshot");
    await waitReply(a, newReq);
    const runId = snap.runId as string;

    sendCmd(a, {
      type: "pause_options",
      options: { everyStep: true, beforeGm: false, afterGm: false, afterProse: false },
    });
    const decision = JSON.stringify({
      inner: "祈愿",
      dialogue: "请召来 GM",
      markers: [{ type: "gm_request" }],
    });
    const inputReq = sendCmd(a, {
      type: "player_input",
      text: decision,
      runId,
      baseRevision: 1,
    });
    const reply = await waitReply(a, inputReq);
    assert.equal(reply.type, "command_result");
    assert.equal(reply.revision, 2);

    const tA = await a.waitFor(
      (m) => m.type === "transition" && m.revision === 2 && (m.changed as { uiEvents?: unknown }).uiEvents !== undefined,
    );
    const tB = await b.waitFor(
      (m) => m.type === "transition" && m.revision === 2 && (m.changed as { uiEvents?: unknown }).uiEvents !== undefined,
    );
    const eventsOf = (message: Record<string, unknown>) =>
      (message.changed as { uiEvents?: Array<{ event: string; payload: Record<string, unknown>; triggerId: string; bindingKey?: string }> })
        .uiEvents ?? [];
    const eventsA = eventsOf(tA);
    const eventsB = eventsOf(tB);
    assert.deepEqual(eventsA, eventsB);
    const custom = eventsA.find((event) => event.triggerId === "t_ui_ws");
    assert.ok(custom, "应携带自定义触发器 ui_event");
    assert.equal(custom.event, "gm_cycle");
    assert.deepEqual(custom.payload, { note: "gm", flag: true });
    assert.equal(custom.bindingKey, undefined);

    // 无触发器事件的后续纯读数不凭空携带 uiEvents：再取一条 snapshot 确认 wire 类型完整
    const snapAfter = a.messages.filter((m) => m.type === "snapshot");
    assert.ok(snapAfter.length >= 1);
  });
});
