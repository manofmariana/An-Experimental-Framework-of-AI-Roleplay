import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { createApiHandler, type ApiDeps } from "../src/server/http/router.js";
import { buildTagRegistryRaw } from "./builders/index.js";
import { tempDir } from "./harness/tempDir.js";

// ---------------------------------------------------------------------------
// actions API（integration 层，route + envelope）：
// GET 双模式（session = 档内动作表 / pack = 世界包 actions.json，缺文件 = 空表）；
// PUT 档内 = 先语义校验（失败 400 零落盘）再 applyDirectEdit（应答 note + revision）；
// PUT 包基线 = 同闸后原子写 actions.json + markStale（新会话生效）；包不存在 404。
// ---------------------------------------------------------------------------

/** 合法动作定义（target=character：{actor} 输入 + {target} 效果）。 */
const ATTACK = {
  name: "攻击",
  description: "对目标造成伤害",
  target: "single",
  inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP.current" }],
  formulas: ["max(1, 1d6 + atk)"],
  effects: [{ path: "characters.{target}.vars.stats.HP.current", op: "-=", expr: "result1" }],
  notice: "{actor} 攻击了 {target}",
};

/** 档内 sys 根（parseSys 合法：character 根必须有 attachtags + union tags）。 */
const SESSION_SYS = {
  tagRegistry: buildTagRegistryRaw(),
  varsTemplate: {
    world: { children: { hp: "number" } },
    character: {
      children: {
        attachtags: "string_list",
        tags: {
          valueType: "string_list",
          formula: {
            op: "union",
            terms: [{ attach: [] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
          },
        },
        stats: {
          children: {
            HP: { children: { current: "number" } },
            ATKP: { children: { current: "number" } },
          },
        },
      },
    },
    types: {},
  },
  varsTags: { world: {}, character: {} },
  effectsRegistry: { patterns: {} },
  cycles_since_gm: 0,
  gm_trigger: false,
  gm_trigger_batch: null,
  pipeline: { seq: 0, working_set: [], current: null },
};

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

interface StubOptions {
  /** null = 无活跃会话（包基线模式）；PUT 模式判定仍读 activeActions。 */
  activeActions: { actions: Record<string, unknown> } | null;
  /** GET 档内模式的动作视图（定义 + 按玩家可见性过滤的目录 id）。省略 = 由 activeActions 推导（全部可见）。 */
  actionsView?: { actions: Record<string, unknown>; visible: string[] } | null;
  activeSys?: unknown;
  revision?: number;
  onDirectEdit?: (payload: unknown) => void | Promise<void>;
  onMarkStale?: () => void;
}

/** 临时 assets 根 + 世界包 **setId**（含 vars-template.json 与 options.actions）。 */
function makeAssets(setId: string, actions?: unknown): string {
  const assets = tempDir("airp-actions-assets-");
  const worldDir = path.join(assets, setId);
  fs.mkdirSync(worldDir, { recursive: true });
  fs.writeFileSync(
    path.join(worldDir, "vars-template.json"),
    JSON.stringify(SESSION_SYS.varsTemplate, null, 2) + "\n",
  );
  if (actions !== undefined) {
    fs.writeFileSync(path.join(worldDir, "actions.json"), JSON.stringify(actions, null, 2) + "\n");
  }
  return assets;
}

function stubDeps(assetsDir: string, opts: StubOptions): ApiDeps {
  const root = tempDir("airp-actions-user-");
  const dirs = {
    ...resolveUserDirectories(),
    username: "test_user",
    root,
    assetsDir,
    saveDir: path.join(root, "save"),
    presetsDir: path.join(root, "api-presets"),
    secretsFile: path.join(root, "secrets.json"),
    settingsFile: path.join(root, "settings.json"),
  };
  return {
    coordinator: {
      activeActions: () => opts.activeActions,
      actionsView: () =>
        opts.actionsView !== undefined
          ? opts.actionsView
          : opts.activeActions === null
            ? null
            : { actions: opts.activeActions.actions, visible: Object.keys(opts.activeActions.actions) },
      activeSys: () => opts.activeSys ?? null,
      currentRevision: opts.revision ?? 7,
      applyDirectEdit: opts.onDirectEdit ?? (() => {}),
      markStale: opts.onMarkStale ?? (() => {}),
    } as unknown as SessionCoordinator,
    dirs,
    config: { dirs, env: {}, legacyConfigFile: path.join(root, "config.json") },
  };
}

describe("GET /api/actions（双模式）", () => {
  it("有活跃会话：返回档内定义 + 可见目录 id + mode=session", async () => {
    const assets = makeAssets("w");
    const handle = createApiHandler(
      stubDeps(assets, {
        activeActions: { actions: { attack: ATTACK } },
        actionsView: { actions: { attack: ATTACK }, visible: ["attack"] },
      }),
    );
    const { res, out } = mockRes();
    assert.equal(await handle(mockReq("GET", "/api/actions"), res), true);
    assert.equal(out.status, 200);
    const body = JSON.parse(out.text) as { ok: true; data: { actions: unknown; visible: string[]; mode: string } };
    assert.equal(body.ok, true);
    assert.deepEqual(body.data, {
      actions: { attack: ATTACK },
      visible: ["attack"],
      mode: "session",
    });
  });

  it("档内 visible 按玩家可见性过滤（定义原样供编辑器）", async () => {
    const assets = makeAssets("w");
    const handle = createApiHandler(
      stubDeps(assets, {
        activeActions: { actions: { attack: ATTACK, secret: ATTACK } },
        actionsView: { actions: { attack: ATTACK, secret: ATTACK }, visible: ["attack"] },
      }),
    );
    const { res, out } = mockRes();
    await handle(mockReq("GET", "/api/actions"), res);
    const data = (JSON.parse(out.text) as { data: { actions: Record<string, unknown>; visible: string[] } }).data;
    assert.deepEqual(Object.keys(data.actions), ["attack", "secret"], "编辑器拿到全部定义");
    assert.deepEqual(data.visible, ["attack"], "游玩面板只拿可见 id");
  });

  it("无活跃会话：读世界包 actions.json（?set= 定位）+ mode=pack；visible = 全部定义 id；缺文件 = 空动作表", async () => {
    const root = tempDir("airp-actions-pack-");
    for (const [setId, actions] of [
      ["with-actions", { actions: { attack: ATTACK } }],
      ["empty", undefined],
    ] as const) {
      const dir = path.join(root, setId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "vars-template.json"),
        JSON.stringify(SESSION_SYS.varsTemplate, null, 2) + "\n",
      );
      if (actions !== undefined) fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify(actions));
    }
    const handle = createApiHandler(stubDeps(root, { activeActions: null }));

    const first = mockRes();
    await handle(mockReq("GET", "/api/actions?set=with-actions"), first.res);
    assert.equal(first.out.status, 200);
    assert.deepEqual(JSON.parse(first.out.text).data, {
      actions: { attack: ATTACK },
      visible: ["attack"],
      mode: "pack",
    });

    const second = mockRes();
    await handle(mockReq("GET", "/api/actions?set=empty"), second.res);
    assert.equal(second.out.status, 200);
    assert.deepEqual(JSON.parse(second.out.text).data, { actions: {}, visible: [], mode: "pack" });
  });

  it("包不存在：404 WORLD_SET_NOT_FOUND", async () => {
    const assets = makeAssets("w");
    const handle = createApiHandler(stubDeps(assets, { activeActions: null }));
    const { res, out } = mockRes();
    await handle(mockReq("GET", "/api/actions?set=nope"), res);
    assert.equal(out.status, 404);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "WORLD_SET_NOT_FOUND");
  });
});

describe("PUT /api/actions（档内模式）", () => {
  it("校验失败 400 零落盘（不触达协调器）", async () => {
    let called = 0;
    const assets = makeAssets("w");
    const handle = createApiHandler(
      stubDeps(assets, {
        activeActions: { actions: {} },
        activeSys: SESSION_SYS,
        onDirectEdit: () => {
          called += 1;
        },
      }),
    );
    const { res, out } = mockRes();
    const invalid = { actions: { attack: { ...ATTACK, formulas: ["nope"] } } };
    await handle(mockReq("PUT", "/api/actions", invalid), res);
    assert.equal(out.status, 400);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "VALIDATION_ERROR");
    assert.match((JSON.parse(out.text) as { error: { message: string } }).error.message, /nope/);
    assert.equal(called, 0);
  });

  it("合法：applyDirectEdit({actions}) + 应答 {note:'已保存', revision}", async () => {
    let captured: unknown = null;
    const assets = makeAssets("w");
    const handle = createApiHandler(
      stubDeps(assets, {
        activeActions: { actions: {} },
        activeSys: SESSION_SYS,
        revision: 12,
        onDirectEdit: (payload) => {
          captured = payload;
        },
      }),
    );
    const { res, out } = mockRes();
    const body = { actions: { attack: ATTACK } };
    await handle(mockReq("PUT", "/api/actions", body), res);
    assert.equal(out.status, 200);
    // payload.actions = 整份 actions.json 文件（GameSession 侧 parseActionsFile 的输入）
    assert.deepEqual(captured, { actions: body });
    assert.deepEqual(JSON.parse(out.text), { ok: true, data: { note: "已保存", revision: 12 } });
  });
});

describe("PUT /api/actions（包基线模式）", () => {
  it("合法：原子写 actions.json + markStale + 应答「新会话生效」", async () => {
    let stale = 0;
    const root = tempDir("airp-actions-put-");
    const worldDir = path.join(root, "w");
    fs.mkdirSync(worldDir, { recursive: true });
    fs.writeFileSync(
      path.join(worldDir, "vars-template.json"),
      JSON.stringify(SESSION_SYS.varsTemplate, null, 2) + "\n",
    );
    const handle = createApiHandler(
      stubDeps(root, { activeActions: null, onMarkStale: () => (stale += 1) }),
    );
    const body = { actions: { attack: ATTACK } };
    const { res, out } = mockRes();
    await handle(mockReq("PUT", "/api/actions?set=w", body), res);
    assert.equal(out.status, 200);
    assert.deepEqual(JSON.parse(out.text), { ok: true, data: { note: "已保存，新会话生效" } });
    assert.equal(stale, 1);
    const written = JSON.parse(fs.readFileSync(path.join(worldDir, "actions.json"), "utf8")) as unknown;
    assert.deepEqual(written, body);
    assert.equal(fs.existsSync(path.join(worldDir, "actions.json.tmp")), false, "临时文件已 rename");
  });

  it("校验失败 400 零落盘（文件未创建/未改写）", async () => {
    const root = tempDir("airp-actions-invalid-");
    const worldDir = path.join(root, "w");
    fs.mkdirSync(worldDir, { recursive: true });
    fs.writeFileSync(
      path.join(worldDir, "vars-template.json"),
      JSON.stringify(SESSION_SYS.varsTemplate, null, 2) + "\n",
    );
    const handle = createApiHandler(stubDeps(root, { activeActions: null }));
    const { res, out } = mockRes();
    await handle(
      mockReq("PUT", "/api/actions?set=w", { actions: { attack: { ...ATTACK, extra: true } } }),
      res,
    );
    assert.equal(out.status, 400);
    assert.equal(fs.existsSync(path.join(worldDir, "actions.json")), false);
  });

  it("包不存在：404（不写盘）", async () => {
    const root = tempDir("airp-actions-missing-");
    const handle = createApiHandler(stubDeps(root, { activeActions: null }));
    const { res, out } = mockRes();
    await handle(mockReq("PUT", "/api/actions?set=nope", { actions: {} }), res);
    assert.equal(out.status, 404);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "WORLD_SET_NOT_FOUND");
  });
});
