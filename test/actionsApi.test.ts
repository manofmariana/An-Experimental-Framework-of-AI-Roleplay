import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { resolveUserDirectories } from "../src/resources/userDirectories.js";
import { createApiHandler, type ApiDeps } from "../src/server/http/router.js";
import type { ActionDefinition } from "../src/truth/actionsStore.js";
import { ACTION_VARS_TEMPLATE_RAW, buildActionElement, buildTagRegistryRaw } from "./builders/index.js";
import { tempDir } from "./harness/tempDir.js";

// ---------------------------------------------------------------------------
// actions API（integration 层，route + envelope）：
// GET 双模式（session = 活跃会话 world.actions / pack = 世界包 world.json 经模板编译）；
// PUT 已停用：一律 400（动作定义经状态编辑器维护），不写文件、不触达协调器。
// ---------------------------------------------------------------------------

/** 合法动作定义（完整七键；group=false：{actor} 输入 + {target} 阶段操作）。 */
const ATTACK: ActionDefinition = {
  id: "attack",
  name: "攻击",
  description: "对目标造成伤害",
  group: false,
  inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP.current" }],
  stages: [
    {
      vars: [{ name: "dmg", expr: "max(1, 1d6 + atk)" }],
      ops: [
        {
          kind: "set",
          path: "characters.{target}.stats.HP.current",
          op: "-=",
          expr: "dmg",
        },
      ],
    },
  ],
  notice: "{actor} 攻击了 {target}",
};

const VARS_TEMPLATE = {
  world: ACTION_VARS_TEMPLATE_RAW.world,
  character: {
    children: {
      ...ACTION_VARS_TEMPLATE_RAW.character.children,
      stats: {
        children: {
          HP: { children: { current: "number" } },
          ATKP: { children: { current: "number" } },
        },
      },
    },
  },
  types: ACTION_VARS_TEMPLATE_RAW.types,
};

/** 档内 sys 根（parseSys 合法：character 根必须有 attachtags + union tags）。 */
const SESSION_SYS = {
  tagRegistry: buildTagRegistryRaw(),
  varsTemplate: VARS_TEMPLATE,
  varsTags: { world: {}, character: {} },
  effectsRegistry: { patterns: {} },
  cycles_since_gm: 0,
  gm_trigger: false,
  gm_trigger_batch: null,
  pipeline: { seq: 0, current: null },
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
  /** GET 档内模式的动作视图（玩家作用域定义数组）；null/省略 = 无活跃会话（包基线模式）。 */
  actionsView?: { actions: ActionDefinition[] } | null;
  onDirectEdit?: (payload: unknown) => void | Promise<void>;
  onMarkStale?: () => void;
}

/** 临时 assets 根 + 世界包 **setId**（含 vars-template.json 与可选 world.json）。 */
function makeAssets(setId: string, world?: unknown): string {
  const assets = tempDir("airp-actions-assets-");
  const worldDir = path.join(assets, setId);
  fs.mkdirSync(worldDir, { recursive: true });
  fs.writeFileSync(
    path.join(worldDir, "vars-template.json"),
    JSON.stringify(VARS_TEMPLATE, null, 2) + "\n",
  );
  if (world !== undefined) {
    fs.writeFileSync(path.join(worldDir, "world.json"), JSON.stringify(world, null, 2) + "\n");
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
      actionsView: () => opts.actionsView ?? null,
      applyDirectEdit: opts.onDirectEdit ?? (() => {}),
      markStale: opts.onMarkStale ?? (() => {}),
    } as unknown as SessionCoordinator,
    dirs,
    config: { dirs, env: {}, legacyConfigFile: path.join(root, "config.json") },
  };
}

describe("GET /api/actions（双模式）", () => {
  it("有活跃会话：返回玩家作用域定义数组 + mode=session", async () => {
    const assets = makeAssets("w");
    const handle = createApiHandler(
      stubDeps(assets, { actionsView: { actions: [ATTACK] } }),
    );
    const { res, out } = mockRes();
    assert.equal(await handle(mockReq("GET", "/api/actions"), res), true);
    assert.equal(out.status, 200);
    const body = JSON.parse(out.text) as { ok: true; data: { actions: unknown; mode: string } };
    assert.equal(body.ok, true);
    assert.deepEqual(body.data, {
      actions: [ATTACK],
      mode: "session",
    });
  });

  it("档内 actions 原样按玩家作用域给出（数组顺序 = 公共可见在前、私有在后）", async () => {
    const assets = makeAssets("w");
    const privateAction: ActionDefinition = {
      ...ATTACK,
      id: "sneak",
      name: "潜行",
    };
    const handle = createApiHandler(
      stubDeps(assets, {
        actionsView: { actions: [ATTACK, privateAction] },
      }),
    );
    const { res, out } = mockRes();
    await handle(mockReq("GET", "/api/actions"), res);
    const data = (JSON.parse(out.text) as { data: { actions: ActionDefinition[] } }).data;
    assert.deepEqual(
      data.actions.map((definition) => definition.name),
      ["攻击", "潜行"],
      "面板按数组顺序取条目（名字是 marker 的定位键）",
    );
  });

  it("无活跃会话：读世界包 world.json 经模板编译（?set= 定位）+ mode=pack；定义数组按目录顺序；缺文件 = 空动作表", async () => {
    const root = tempDir("airp-actions-pack-");
    for (const [setId, world] of [
      ["with-actions", { actions: [buildActionElement(ATTACK)] }],
      ["empty", undefined],
    ] as const) {
      const dir = path.join(root, setId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "vars-template.json"),
        JSON.stringify(VARS_TEMPLATE, null, 2) + "\n",
      );
      if (world !== undefined) fs.writeFileSync(path.join(dir, "world.json"), JSON.stringify(world));
    }
    const handle = createApiHandler(stubDeps(root, {}));

    const first = mockRes();
    await handle(mockReq("GET", "/api/actions?set=with-actions"), first.res);
    assert.equal(first.out.status, 200);
    assert.deepEqual(JSON.parse(first.out.text).data, {
      actions: [ATTACK],
      mode: "pack",
    });

    const second = mockRes();
    await handle(mockReq("GET", "/api/actions?set=empty"), second.res);
    assert.equal(second.out.status, 200);
    assert.deepEqual(JSON.parse(second.out.text).data, { actions: [], mode: "pack" });
  });

  it("包基线 world.actions 定义非法：400（不返回半成品）", async () => {
    const assets = makeAssets("w", {
      actions: [
        buildActionElement({
          ...ATTACK,
          stages: [{ vars: [{ name: "dmg", expr: "nope" }], ops: [] }],
        }),
      ],
    });
    const handle = createApiHandler(stubDeps(assets, {}));
    const { res, out } = mockRes();
    await handle(mockReq("GET", "/api/actions?set=w"), res);
    assert.equal(out.status, 400);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "VALIDATION_ERROR");
  });

  it("包不存在：404 WORLD_SET_NOT_FOUND", async () => {
    const assets = makeAssets("w");
    const handle = createApiHandler(stubDeps(assets, {}));
    const { res, out } = mockRes();
    await handle(mockReq("GET", "/api/actions?set=nope"), res);
    assert.equal(out.status, 404);
    assert.equal((JSON.parse(out.text) as { error: { code: string } }).error.code, "WORLD_SET_NOT_FOUND");
  });
});

describe("PUT /api/actions（已停用）", () => {
  it("一律 400 并说明经状态编辑器维护；不写文件、不触达协调器", async () => {
    let edited = 0;
    let stale = 0;
    const assets = makeAssets("w", { actions: [buildActionElement(ATTACK)] });
    const handle = createApiHandler(
      stubDeps(assets, {
        actionsView: { actions: [ATTACK] },
        onDirectEdit: () => {
          edited += 1;
        },
        onMarkStale: () => {
          stale += 1;
        },
      }),
    );
    const { res, out } = mockRes();
    const before = fs.readFileSync(path.join(assets, "w", "world.json"), "utf8");
    await handle(mockReq("PUT", "/api/actions", { actions: { attack: ATTACK } }), res);
    assert.equal(out.status, 400);
    const body = JSON.parse(out.text) as { ok: false; error: { code: string; message: string } };
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.match(body.error.message, /状态编辑器维护/);
    assert.equal(edited, 0);
    assert.equal(stale, 0);
    assert.equal(fs.readFileSync(path.join(assets, "w", "world.json"), "utf8"), before, "包文件零改动");
  });
});
