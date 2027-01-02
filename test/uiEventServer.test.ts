/**
 * 世界包统一前端界面事件（ui/ 与旧 creation/ 兼容）契约与 HTTP 集成测试：
 * 1. listWorldUiEvents / resolveWorldCreationEntry / readWorldUiAsset：
 *    - ui/<event>/index.html 与 ui/<event>.html 自动发现（子目录优先于同名 .html，忽略点开头项）；
 *    - ui/events.json 自定义入口与标题规范化、覆盖自动发现；
 *    - 非法 JSON / 顶层非对象 / 非法事件名 / 非法 entry / 入口缺失 / 符号链接逃逸 / 路径穿越拒绝；
 *    - ui/creation/index.html 优先于旧 creation/index.html，缺失时旧 creation/index.html 兜底。
 * 2. HTTP 路由：
 *    - GET /api/worlds/:setId/ui/*assetPath（MIME/缓存头/404/路径穿越/符号链接逃逸）；
 *    - GET /api/worlds/:setId/ui-events（ui 与 legacy_creation 两种 entryUrl）；
 *    - GET /api/worlds/:setId/creation-info（protocol/title/entryUrl 及旧字段兼容）；
 *    - GET /api/session/ui-event/context（404 无会话；按玩家 TAG 过滤脱壳、剔除 denied 与其他角色/sys）；
 *    - POST /api/session/ui-event/submit（404 无会话；写入 player.* 与 world.*、保留末端 tags、
 *      触发从动公式级联、推进 revision、支持回溯、409 REVISION_CONFLICT、400 拒绝非法写入且零污染）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  WorldRepositoryError,
  listWorldUiEvents,
  readWorldUiAsset,
  resolveWorldCreationEntry,
} from "../src/resources/worldRepository.js";
import { buildPlayerVisibleContext } from "../src/application/statusbarProjection.js";
import { parseSys } from "../src/truth/sysStore.js";
import { readTerminal } from "../src/vars/tree.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { ACTION_TYPE_CHILDREN } from "./builders/index.js";
import { buildDecision } from "./builders/index.js";
import { textResult } from "./fakes/deferredChatPort.js";
import { serverHarness } from "./harness/server.js";
import { SessionHarness } from "./harness/session.js";

interface ApiReply {
  status: number;
  json: { ok: boolean; data?: unknown; error?: { code: string; message: string } };
}

async function callJson(
  port: number,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<ApiReply> {
  const resp = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const json = (await resp.json()) as ApiReply["json"];
  return { status: resp.status, json };
}

const UI_EVENT_TEMPLATE_RAW = {
  world: {
    children: {
      time: { children: { season: "string" } },
      gold_rate: "number",
      tax_amount: {
        valueType: "number",
        formula: { expr: "rate * 10", binds: { rate: "gold_rate" } },
      },
      world_secret: "string",
      rumors: { array: { children: { text: "string" } } },
    },
  },
  character: {
    children: {
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
          ],
        },
      },
      base: "number",
      cap: {
        valueType: "number",
        formula: { expr: "base + lv", binds: { base: "base", lv: "level.current" } },
      },
      coins: "number",
      hidden_note: "string",
      attachabilities: "ability_list",
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};
const UI_EVENT_TPL = parseVarsTemplate(UI_EVENT_TEMPLATE_RAW);

describe("worldRepository ui events contract", () => {
  it("自动发现 ui/<event>/index.html 与 ui/<event>.html，子目录优先且忽略点开头条目", (t) => {
    const hPromise = serverHarness(t, { worldId: "ui-discover" });
    return hPromise.then((h) => {
      const worldDir = path.join(h.dirs.assetsDir, "ui-discover");
      const uiDir = path.join(worldDir, "ui");
      fs.mkdirSync(path.join(uiDir, "shop"), { recursive: true });
      fs.mkdirSync(path.join(uiDir, ".hidden"), { recursive: true });
      fs.writeFileSync(path.join(uiDir, "shop", "index.html"), "<h1>shop dir</h1>\n");
      fs.writeFileSync(path.join(uiDir, "shop.html"), "<h1>shop file</h1>\n");
      fs.writeFileSync(path.join(uiDir, "tavern.html"), "<h1>tavern</h1>\n");
      fs.writeFileSync(path.join(uiDir, ".hidden", "index.html"), "<h1>hidden</h1>\n");
      fs.writeFileSync(path.join(uiDir, ".secret.html"), "<h1>secret</h1>\n");

      const events = listWorldUiEvents(worldDir);
      assert.deepEqual(events, {
        shop: { event: "shop", entry: "shop/index.html" },
        tavern: { event: "tavern", entry: "tavern.html" },
      });
      assert.equal(resolveWorldCreationEntry(worldDir), null);
    });
  });

  it("ui/events.json 自定义路径与标题规范化，并覆盖自动发现", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-manifest" });
    const worldDir = path.join(h.dirs.assetsDir, "ui-manifest");
    const uiDir = path.join(worldDir, "ui");
    fs.mkdirSync(path.join(uiDir, "pages"), { recursive: true });
    fs.mkdirSync(path.join(uiDir, "creation"), { recursive: true });

    fs.writeFileSync(path.join(uiDir, "pages", "custom-shop.html"), "<h1>custom shop</h1>\n");
    fs.writeFileSync(path.join(uiDir, "pages", "alt-creator.html"), "<h1>alt creator</h1>\n");
    fs.writeFileSync(path.join(uiDir, "creation", "index.html"), "<h1>auto creator</h1>\n");
    fs.writeFileSync(
      path.join(uiDir, "events.json"),
      JSON.stringify({
        shop: "pages/custom-shop.html",
        creation: { entry: "pages/alt-creator.html", title: "  自定义   创角  " },
        blank_title: { entry: "creation/index.html", title: "   " },
      }),
    );

    const events = listWorldUiEvents(worldDir);
    assert.deepEqual(events, {
      shop: { event: "shop", entry: "pages/custom-shop.html" },
      creation: { event: "creation", entry: "pages/alt-creator.html", title: "自定义 创角" },
      blank_title: { event: "blank_title", entry: "creation/index.html" },
    });
    assert.deepEqual(resolveWorldCreationEntry(worldDir), {
      event: "creation",
      entry: "pages/alt-creator.html",
      title: "自定义 创角",
    });
  });

  it("仅从 ui/ 解析 creation，不识别世界包根目录旧 creation/", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-only-creation" });
    const worldDir = path.join(h.dirs.assetsDir, "ui-only-creation");
    fs.mkdirSync(path.join(worldDir, "creation"), { recursive: true });
    fs.writeFileSync(path.join(worldDir, "creation", "index.html"), "<h1>ignored</h1>\n");

    assert.deepEqual(listWorldUiEvents(worldDir), {});
    assert.equal(resolveWorldCreationEntry(worldDir), null);

    fs.mkdirSync(path.join(worldDir, "ui", "creation"), { recursive: true });
    fs.writeFileSync(path.join(worldDir, "ui", "creation", "index.html"), "<h1>ui creation</h1>\n");
    assert.deepEqual(resolveWorldCreationEntry(worldDir), {
      event: "creation",
      entry: "creation/index.html",
    });
  });

  it("拒绝非法 events.json、缺失入口、路径穿越与符号链接逃逸", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-bad" });
    const worldDir = path.join(h.dirs.assetsDir, "ui-bad");
    const uiDir = path.join(worldDir, "ui");
    fs.mkdirSync(uiDir, { recursive: true });
    const outsideFile = path.join(worldDir, "outside.html");
    fs.writeFileSync(outsideFile, "SECRET");

    const expectInvalid = (fn: () => unknown, label: string): void => {
      assert.throws(
        fn,
        (err: unknown) => err instanceof WorldRepositoryError && err.code === "INVALID_WORLD_SET",
        label,
      );
    };

    // 顶层非对象
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify(["a.html"]));
    expectInvalid(() => listWorldUiEvents(worldDir), "顶层数组应拒绝");

    // JSON 损坏
    fs.writeFileSync(path.join(uiDir, "events.json"), "{broken");
    expectInvalid(() => listWorldUiEvents(worldDir), "损坏 JSON 应拒绝");

    // 非法事件名
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ "a/b": "ok.html" }));
    expectInvalid(() => listWorldUiEvents(worldDir), "含斜杠事件名应拒绝");
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ "   ": "ok.html" }));
    expectInvalid(() => listWorldUiEvents(worldDir), "空白事件名应拒绝");

    // 非法值形态
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ shop: 123 }));
    expectInvalid(() => listWorldUiEvents(worldDir), "非字符串/对象 spec 应拒绝");
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ shop: { entry: "ok.html", title: 42 } }));
    expectInvalid(() => listWorldUiEvents(worldDir), "非字符串 title 应拒绝");

    // 入口不存在
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ shop: "missing.html" }));
    expectInvalid(() => listWorldUiEvents(worldDir), "不存在入口应拒绝");

    // 路径穿越
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ shop: "../outside.html" }));
    expectInvalid(() => listWorldUiEvents(worldDir), "路径穿越应拒绝");
    expectInvalid(() => readWorldUiAsset(worldDir, "../outside.html"), "readWorldUiAsset 穿越应拒绝");
    expectInvalid(() => readWorldUiAsset(worldDir, "a\\b.html"), "readWorldUiAsset 反斜杠应拒绝");

    // 符号链接逃逸（环境允许建 symlink 时校验）
    const linkPath = path.join(uiDir, "escape.html");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, linkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      expectInvalid(() => readWorldUiAsset(worldDir, "escape.html"), "symlink 逃逸应拒绝");
      fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ escape: "escape.html" }));
      expectInvalid(() => listWorldUiEvents(worldDir), "events.json symlink 逃逸应拒绝");
    }
  });
});

describe("world UI events HTTP routes", () => {
  it("GET /ui/*assetPath, /ui-events, /creation-info 统一服务", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-http" });
    const worldDir = path.join(h.dirs.assetsDir, "ui-http");
    const uiDir = path.join(worldDir, "ui");
    fs.mkdirSync(path.join(uiDir, "shop"), { recursive: true });

    fs.writeFileSync(path.join(uiDir, "shop", "index.html"), "<!doctype html><h1>Shop</h1>\n");
    fs.writeFileSync(path.join(uiDir, "shop", "app.js"), "export const v = 1;\n");
    fs.writeFileSync(path.join(uiDir, "events.json"), JSON.stringify({ shop: { entry: "shop/index.html", title: "商店" } }));

    const listRes = await callJson(h.port, "GET", "/api/worlds/ui-http/ui-events");
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.json.data, {
      worldSetId: "ui-http",
      events: {
        shop: {
          event: "shop",
          entry: "shop/index.html",
          title: "商店",
          entryUrl: "/api/worlds/ui-http/ui/shop/index.html",
        },
      },
    });

    const creationInfoEmpty = await callJson(h.port, "GET", "/api/worlds/ui-http/creation-info");
    assert.equal(creationInfoEmpty.status, 200);
    const emptyData = creationInfoEmpty.json.data as Record<string, unknown>;
    assert.equal(emptyData["worldSetId"], "ui-http");
    assert.equal(emptyData["hasCustomCreator"], false);
    assert.equal(emptyData["entryUrl"], null);
    assert.equal(emptyData["title"], null);

    // 静态资源读取
    const assetResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/ui-http/ui/shop/app.js`);
    assert.equal(assetResp.status, 200);
    assert.equal(assetResp.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(assetResp.headers.get("cache-control"), "no-cache");
    assert.equal(await assetResp.text(), "export const v = 1;\n");

    const missingResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/ui-http/ui/nope.html`);
    assert.equal(missingResp.status, 404);

    // 加入 ui/creation/index.html 后 creation-info 与 ui-events 自动发现
    fs.mkdirSync(path.join(uiDir, "creation"), { recursive: true });
    fs.writeFileSync(path.join(uiDir, "creation", "index.html"), "<h1>New UI Creation</h1>\n");
    const creationInfoUi = await callJson(h.port, "GET", "/api/worlds/ui-http/creation-info");
    assert.equal(creationInfoUi.status, 200);
    const uiInfoData = creationInfoUi.json.data as Record<string, unknown>;
    assert.equal(uiInfoData["hasCustomCreator"], true);
    assert.equal(uiInfoData["entryUrl"], "/api/worlds/ui-http/ui/creation/index.html");
    assert.equal(uiInfoData["title"], null);

    // events.json 带 title 覆盖 ui/creation
    fs.writeFileSync(
      path.join(uiDir, "events.json"),
      JSON.stringify({
        shop: { entry: "shop/index.html", title: "商店" },
        creation: { entry: "creation/index.html", title: "新版创角" },
      }),
    );
    const creationInfoTitled = await callJson(h.port, "GET", "/api/worlds/ui-http/creation-info");
    const titledData = creationInfoTitled.json.data as Record<string, unknown>;
    assert.equal(titledData["entryUrl"], "/api/worlds/ui-http/ui/creation/index.html");
    assert.equal(titledData["title"], "新版创角");
  });

  it("session ui-event context 与 submit：无会话 404、TAG 过滤脱壳、保外壳级联、回溯与冲突/非法拒绝", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-session" });

    // 无活跃会话时返回 404 NO_ACTIVE_SESSION
    const noCtx = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(noCtx.status, 404);
    assert.equal(noCtx.json.error?.code, "NO_ACTIVE_SESSION");

    const noSub = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: 0,
      event: "shop",
      vars: { "player.coins": 10 },
    });
    assert.equal(noSub.status, 404);
    assert.equal(noSub.json.error?.code, "NO_ACTIVE_SESSION");

    // 准备带 TAG 限制与从动公式的世界包
    h.sessions.setupWorld(
      "ui-session",
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          vars: {
            attachtags: ["unlocked_tag"],
            base: 5,
            coins: { value: 20, tags: [["unlocked_tag"]] },
            hidden_note: { value: "玩家不可见的秘密", tags: [["secret_lock"]] },
          },
        },
        {
          id: "C1",
          name: "旁人",
          timer: 0,
          vars: {
            hidden_note: "旁人私有秘密",
          },
        },
      ],
      {
        varsTemplate: UI_EVENT_TEMPLATE_RAW,
        world: {
          time: { clock: 0, season: "春" },
          gold_rate: { value: 2, tags: [["unlocked_tag"]] },
          world_secret: { value: "世界暗线", tags: [["secret_lock"]] },
          rumors: [
            { text: { value: "公开传闻", tags: [["unlocked_tag"]] } },
            { text: { value: "封锁传闻", tags: [["secret_lock"]] } },
          ],
        },
      },
    );

    const runId = await h.coordinator.execute({ type: "new_session", worldSetId: "ui-session" });
    assert.ok(runId);
    const rev0 = h.coordinator.currentRevision;
    assert.ok(rev0 !== null);

    // 读取上下文：脱壳、隐藏 secret_lock、不含 C1 或 sys
    const ctxRes = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(ctxRes.status, 200);
    const ctx = ctxRes.json.data as {
      runId: string;
      revision: number;
      worldSetId: string;
      playerCid: string;
      world: Record<string, unknown>;
      player: Record<string, unknown>;
    };
    assert.equal(ctx.runId, runId);
    assert.equal(ctx.revision, rev0);
    assert.equal(ctx.worldSetId, "ui-session");
    assert.equal(ctx.playerCid, "C0");
    assert.equal(ctx.world["gold_rate"], 2);
    assert.equal(ctx.world["tax_amount"], 20);
    assert.equal(Object.hasOwn(ctx.world, "world_secret"), false);
    assert.deepEqual(ctx.world["rumors"], [{ text: "公开传闻" }, {}]);
    assert.equal(ctx.player["coins"], 20);
    assert.equal(ctx.player["base"], 5);
    assert.equal(ctx.player["cap"], 6);
    assert.equal(Object.hasOwn(ctx.player, "hidden_note"), false);
    assert.equal(Object.hasOwn(ctx, "sys"), false);
    assert.equal(Object.hasOwn(ctx, "characters"), false);

    // 正常提交：同时修改 player.* 与 world.*（含 world.time.season 作者分叉）
    const submitRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: rev0,
      event: "shop",
      vars: {
        "player.coins": 99,
        "player.base": 10,
        "world.gold_rate": 5,
        "world.time.season": "夏",
      },
    });
    assert.equal(submitRes.status, 200);
    const submitData = submitRes.json.data as {
      ok: boolean;
      event: string;
      revision: number;
      changedPaths: string[];
    };
    assert.equal(submitData.ok, true);
    assert.equal(submitData.event, "shop");
    assert.equal(submitData.revision, rev0 + 1);
    assert.deepEqual(submitData.changedPaths, [
      "player.coins",
      "player.base",
      "world.gold_rate",
      "world.time.season",
    ]);

    // 校验真相树：tags 外壳完整保留，从动公式级联更新
    const state = h.coordinator.query("snapshot").state as {
      world: Record<string, unknown>;
      characters: Record<string, Record<string, unknown>>;
    };
    const c0 = state.characters["C0"]!;
    const coinsShell = c0["coins"] as { value: unknown; tags: string[][] };
    assert.equal(coinsShell.value, 99);
    assert.deepEqual(coinsShell.tags, [["unlocked_tag"]]);
    assert.equal(readTerminal(c0, UI_EVENT_TPL.character, "cap"), 11);

    const goldRateShell = state.world["gold_rate"] as { value: unknown; tags: string[][] };
    assert.equal(goldRateShell.value, 5);
    assert.deepEqual(goldRateShell.tags, [["unlocked_tag"]]);
    assert.equal(readTerminal(state.world, UI_EVENT_TPL.world, "tax_amount"), 50);
    assert.equal(readTerminal(state.world, UI_EVENT_TPL.world, "time.season"), "夏");

    // 409 REVISION_CONFLICT
    const conflictRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: rev0,
      event: "shop",
      vars: { "player.coins": 1 },
    });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.json.error?.code, "REVISION_CONFLICT");

    // 400 非法写入拒绝且零污染
    const rev1 = h.coordinator.currentRevision;
    assert.ok(rev1 !== null);
    const rejectedCases: Record<string, unknown>[] = [
      { "world.time.clock": 10 },
      { "world.tax_amount": 999 },
      { "player.cid": "C9" },
      { "player.cap": 999 },
      { "sys.schema_version": 1 },
      { "characters.C1.name": "篡改" },
      {},
    ];
    for (const badVars of rejectedCases) {
      const badRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
        baseRevision: rev1,
        event: "shop",
        vars: badVars,
      });
      assert.equal(badRes.status, 400, `应拒绝 ${JSON.stringify(badVars)}`);
    }
    assert.equal(h.coordinator.currentRevision, rev1, "拒绝写入后 revision 不得变化");

    // 确认拒绝写入后状态值完好无损
    const afterState = h.coordinator.query("snapshot").state as {
      characters: Record<string, Record<string, unknown>>;
    };
    assert.equal(readTerminal(afterState.characters["C0"]!, UI_EVENT_TPL.character, "coins"), 99);
  });

  it("submitUiEventVars 并入当前步 effects 并支持 rollbackTo(1) 完整还原", async (t) => {
    const sh = new SessionHarness("airp-ui-event-rb-");
    t.after(() => fs.rmSync(sh.root, { recursive: true, force: true }));
    sh.setupWorld(
      "ui-rb",
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          vars: {
            attachtags: ["unlocked_tag"],
            base: 5,
            coins: { value: 20, tags: [["unlocked_tag"]] },
          },
        },
        { id: "C1", name: "同伴", timer: 0 },
      ],
      {
        varsTemplate: UI_EVENT_TEMPLATE_RAW,
        world: {
          time: { clock: 0, season: "春" },
          gold_rate: { value: 2, tags: [["unlocked_tag"]] },
          rumors: [{ text: { value: "公开", tags: [["unlocked_tag"]] } }],
        },
      },
    );

    const session = sh.makeSession("run-ui-rb", "ui-rb", {
      dice: [5, 20, 50, 50, 50, 50],
    });
    session.setPauseOptions({ everyStep: false, beforeGm: true, afterGm: false, afterProse: false });
    await session.continuePipeline(); // seq 1（C1）
    await session.handlePlayerInput("观察市场"); // seq 2 → GM 前停

    const submitted = session.submitUiEventVars("shop", {
      "player.coins": 88,
      "player.base": 12,
      "world.gold_rate": 7,
      "world.time.season": "冬",
    });
    assert.equal(submitted.event, "shop");
    const edited = session.getState() as {
      world: Record<string, unknown>;
      characters: Record<string, Record<string, unknown>>;
    };
    assert.equal(readTerminal(edited.characters["C0"]!, UI_EVENT_TPL.character, "coins"), 88);
    assert.equal(readTerminal(edited.characters["C0"]!, UI_EVENT_TPL.character, "cap"), 13);
    assert.equal(readTerminal(edited.world, UI_EVENT_TPL.world, "gold_rate"), 7);
    assert.equal(readTerminal(edited.world, UI_EVENT_TPL.world, "tax_amount"), 70);
    assert.equal(readTerminal(edited.world, UI_EVENT_TPL.world, "time.season"), "冬");

    // 回溯到 seq 1：player/world 与从动公式均精确还原，且原 tags 外壳保留
    session.rollbackTo(1);
    const rolled = session.getState() as {
      world: Record<string, unknown>;
      characters: Record<string, Record<string, unknown>>;
    };
    const coinsShell = rolled.characters["C0"]!["coins"] as { value: unknown; tags: string[][] };
    assert.equal(coinsShell.value, 20);
    assert.deepEqual(coinsShell.tags, [["unlocked_tag"]]);
    assert.equal(readTerminal(rolled.characters["C0"]!, UI_EVENT_TPL.character, "cap"), 6);
    const rateShell = rolled.world["gold_rate"] as { value: unknown; tags: string[][] };
    assert.equal(rateShell.value, 2);
    assert.deepEqual(rateShell.tags, [["unlocked_tag"]]);
    assert.equal(readTerminal(rolled.world, UI_EVENT_TPL.world, "tax_amount"), 20);
    assert.equal(readTerminal(rolled.world, UI_EVENT_TPL.world, "time.season"), "春");
  });

  it("buildPlayerVisibleContext 剔除数组中被拒绝的末端外壳，无玩家时返回空上下文", () => {
    const sh = new SessionHarness("airp-ui-ctx-");
    try {
      sh.setupWorld(
        "ui-ctx-arr",
        [{ id: "C0", name: "主角", isPlayer: true, timer: 0, vars: { attachtags: ["ok_tag"] } }],
        { varsTemplate: UI_EVENT_TEMPLATE_RAW },
      );
      const session = sh.makeSession("run-ui-ctx-arr", "ui-ctx-arr", { dice: [5, 20] });
      const snap = session.snapshot();
      const parsed = parseSys(snap.sys);
      const truth = {
        world: {
          world: {
            items: [
              { value: "可见项", tags: [["ok_tag"]] },
              { value: "隐藏项", tags: [["denied_tag"]] },
            ],
          },
        },
        characters: {
          all: () => ({ C0: { isPlayer: true, appearance: true, location: { name: "城镇" }, channel: null } }),
          tagNames: () => ["ok_tag"],
          tree: () => snap.characters["C0"]!,
        },
      } as unknown as Parameters<typeof buildPlayerVisibleContext>[0];

      const visible = buildPlayerVisibleContext(truth, parsed);
      assert.equal(visible.playerCid, "C0");
      assert.deepEqual(visible.world["items"], ["可见项"]);

      const noPlayerTruth = {
        world: { world: { secret: { value: "x", tags: [] } } },
        characters: {
          all: () => ({ C1: { isPlayer: false } }),
          tree: () => ({}),
        },
      } as unknown as Parameters<typeof buildPlayerVisibleContext>[0];
      assert.deepEqual(buildPlayerVisibleContext(noPlayerTruth, parsed), {
        playerCid: null,
        world: {},
        player: null,
      });
    } finally {
      fs.rmSync(sh.root, { recursive: true, force: true });
    }
  });

  it("GET /context 返回 pendingUiEvents；POST /submit 支持 dismiss: true 且拒绝 vars+dismiss 或两者皆缺", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-pending-http", dice: [5, 20] });
    h.sessions.setupWorld(
      "ui-pending-http",
      [
        { id: "C0", name: "主角", isPlayer: true, timer: 0, vars: { coins: 20 } },
        { id: "C1", name: "同伴", timer: 0 },
      ],
      { varsTemplate: UI_EVENT_TEMPLATE_RAW },
    );
    const worldDir = path.join(h.dirs.assetsDir, "ui-pending-http");
    fs.writeFileSync(
      path.join(worldDir, "triggers.json"),
      JSON.stringify(
        [
          {
            id: "t_shop",
            name: "t_shop",
            branches: [{ conditions: ["characters.C1.acted == true"] }],
            effects: [
              {
                type: "ui_event",
                event: "shop",
                target: "characters.C0",
                payload: { note: "请处理" },
              },
            ],
          },
        ],
        null,
        2,
      ) + "\n",
    );

    await h.coordinator.execute({ type: "new_session", worldSetId: "ui-pending-http" });
    assert.equal(h.coordinator.pipelineInfo?.phase, "await_character");

    // 非玩家轮：pendingUiEvents 必为空数组
    const nonPlayerCtx = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(nonPlayerCtx.status, 200);
    assert.deepEqual(
      (nonPlayerCtx.json.data as { pendingUiEvents: unknown[] }).pendingUiEvents,
      [],
    );

    // 推进同伴行动 → 触发玩家绑定事件并进入玩家常规轮 await_player
    h.deferred.auto = () => textResult(JSON.stringify(buildDecision({ action: "等待", inner: "观察" })));
    await h.coordinator.execute({ type: "continue" });
    assert.equal(h.coordinator.pipelineInfo?.phase, "await_player");

    const playerCtxRes = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(playerCtxRes.status, 200);
    const playerCtx = playerCtxRes.json.data as {
      revision: number;
      pendingUiEvents: Array<Record<string, unknown>>;
    };
    assert.equal(playerCtx.pendingUiEvents.length, 1);
    const pending = playerCtx.pendingUiEvents[0]!;
    assert.equal(pending["event"], "shop");
    assert.equal(pending["pendingId"], "C0::shop::t_shop::");
    assert.equal(pending["targetCid"], "C0");
    assert.deepEqual(pending["payload"], { note: "请处理" });

    // 同时提供 vars 与 dismiss: true，或两者皆缺 -> 400 且 revision 不变
    const bothRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: playerCtx.revision,
      event: "shop",
      vars: { "player.coins": 50 },
      dismiss: true,
      pendingId: "C0::shop::t_shop::",
    });
    assert.equal(bothRes.status, 400);
    const neitherRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: playerCtx.revision,
      event: "shop",
      pendingId: "C0::shop::t_shop::",
    });
    assert.equal(neitherRes.status, 400);
    assert.equal(h.coordinator.currentRevision, playerCtx.revision);

    // 合法 dismiss: true -> 200, dismissed: true, revision 递增并清空 pendingUiEvents
    const dismissRes = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: playerCtx.revision,
      event: "shop",
      dismiss: true,
      pendingId: "C0::shop::t_shop::",
    });
    assert.equal(dismissRes.status, 200);
    assert.deepEqual(dismissRes.json.data, {
      ok: true,
      event: "shop",
      revision: playerCtx.revision + 1,
      changedPaths: [],
      dismissed: true,
      done: true,
    });
    assert.equal(h.coordinator.currentRevision, playerCtx.revision + 1);

    const afterCtxRes = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(afterCtxRes.status, 200);
    assert.deepEqual(
      (afterCtxRes.json.data as { pendingUiEvents: unknown[] }).pendingUiEvents,
      [],
    );
    assert.deepEqual(
      (afterCtxRes.json.data as { pendingEvents: unknown[] }).pendingEvents,
      [],
    );
    assert.equal((afterCtxRes.json.data as { activeImmediate: unknown }).activeImmediate, null);
    assert.deepEqual(
      (afterCtxRes.json.data as { mountedEvents: unknown[] }).mountedEvents,
      [],
    );
    assert.equal((afterCtxRes.json.data as { uiBusy: unknown }).uiBusy, null);
  });

  it("GET /context 新契约字段 + POST /submit done:false/summary + POST /generate 预览生成", async (t) => {
    const h = await serverHarness(t, { worldId: "ui-gen-http", dice: [5, 20] });
    const genTemplate = {
      ...UI_EVENT_TEMPLATE_RAW,
      character: {
        children: {
          ...UI_EVENT_TEMPLATE_RAW.character.children,
          items: { array: { type: "item" } },
        },
      },
      types: {
        ...UI_EVENT_TEMPLATE_RAW.types,
        item: {
          children: {
            name: { valueType: "string", required: true },
            desc: "string",
          },
        },
      },
    };
    h.sessions.setupWorld(
      "ui-gen-http",
      [{ id: "C0", name: "主角", isPlayer: true, timer: 0, vars: { coins: 30, base: 5, items: [] } }],
      { varsTemplate: genTemplate },
    );
    const worldDir = path.join(h.dirs.assetsDir, "ui-gen-http");
    fs.mkdirSync(path.join(worldDir, "ui"), { recursive: true });
    fs.writeFileSync(path.join(worldDir, "ui", "forge.html"), "<h1>forge</h1>\n");
    fs.writeFileSync(
      path.join(worldDir, "ui", "events.json"),
      JSON.stringify(
        {
          forge: {
            entry: "forge.html",
            title: "铁匠铺",
            mode: "persistent",
            scope: "location",
            generators: {
              draft_item: {
                id: "draft_item",
                typeName: "item",
                targetPath: "self.items",
                defaultCount: 1,
                maxCount: 2,
                maxCalls: 2,
              },
            },
          },
        },
        null,
        2,
      ) + "\n",
    );
    fs.writeFileSync(
      path.join(worldDir, "triggers.json"),
      JSON.stringify(
        [
          {
            id: "t_forge",
            name: "t_forge",
            branches: [{ conditions: ["world.time.clock >= 0"] }],
            effects: [
              {
                type: "ui_event",
                event: "forge",
                target: "characters.C0",
                mode: "persistent",
                scope: "location",
                lifecycle: "while_true",
                payload: { stall: "铁匠铺" },
              },
            ],
          },
        ],
        null,
        2,
      ) + "\n",
    );

    const noGen = await callJson(h.port, "POST", "/api/session/ui-event/generate", {
      baseRevision: 0,
      event: "forge",
      generator: "draft_item",
    });
    assert.equal(noGen.status, 404);

    await h.coordinator.execute({ type: "new_session", worldSetId: "ui-gen-http" });
    const initRev = h.coordinator.currentRevision!;
    const editRes = await callJson(h.port, "PUT", "/api/session/state", {
      baseRevision: initRev,
      world: {
        ...h.coordinator.query("snapshot").state.world,
        gold_rate: { value: 2, tags: [] },
      },
    });
    assert.equal(editRes.status, 200);
    const rev0 = h.coordinator.currentRevision!;
    const ctxRes = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(ctxRes.status, 200);
    const ctx = ctxRes.json.data as {
      revision: number;
      mountedEvents: Array<Record<string, unknown>>;
      activeImmediate: unknown;
      uiBusy: unknown;
    };
    assert.equal(ctx.mountedEvents.length, 1);
    assert.equal(ctx.mountedEvents[0]?.["event"], "forge");
    assert.equal(ctx.mountedEvents[0]?.["mode"], "persistent");
    assert.equal(ctx.mountedEvents[0]?.["title"], "铁匠铺");
    assert.equal(ctx.activeImmediate, null);
    assert.equal(ctx.uiBusy, null);

    const pendingId = ctx.mountedEvents[0]?.["id"] as string;
    h.deferred.auto = () =>
      textResult(
        JSON.stringify({
          items: [{ instance: { name: "精铁短剑", desc: "锋利" } }],
        }),
      );
    const genRes = await callJson(h.port, "POST", "/api/session/ui-event/generate", {
      baseRevision: rev0,
      event: "forge",
      generator: "draft_item",
      pendingId,
      spec: "打造短剑",
      previewVars: { "player.base": 12 },
    });
    assert.equal(genRes.status, 200);
    const genData = genRes.json.data as {
      ok: boolean;
      event: string;
      generator: string;
      items: Array<{ instance: Record<string, unknown> }>;
      remainingCalls: number;
    };
    assert.equal(genData.ok, true);
    assert.equal(genData.event, "forge");
    assert.equal(genData.generator, "draft_item");
    assert.equal(genData.items.length, 1);
    assert.deepEqual(genData.items[0]?.instance["name"], { value: "精铁短剑", tags: [] });
    assert.equal(genData.remainingCalls, 1);
    // 零副作用：revision 未推进
    assert.equal(h.coordinator.currentRevision, rev0);

    // done: false 保留挂载并写入摘要
    const step1 = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: rev0,
      event: "forge",
      pendingId,
      vars: { "player.coins": 20 },
      done: false,
      summary: "付了定金",
    });
    assert.equal(step1.status, 200);
    const step1Data = step1.json.data as { ok: boolean; done: boolean; revision: number };
    assert.equal(step1Data.ok, true);
    assert.equal(step1Data.done, false);
    const afterStep1 = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(
      (afterStep1.json.data as { mountedEvents: unknown[] }).mountedEvents.length,
      1,
    );

    // done: true 结束并移除挂载
    const step2 = await callJson(h.port, "POST", "/api/session/ui-event/submit", {
      baseRevision: step1Data.revision,
      event: "forge",
      pendingId,
      vars: { "player.coins": 10 },
      done: true,
      summary: "取货完成",
    });
    assert.equal(step2.status, 200);
    assert.equal((step2.json.data as { done: boolean }).done, true);
    const afterStep2 = await callJson(h.port, "GET", "/api/session/ui-event/context");
    assert.equal(
      (afterStep2.json.data as { mountedEvents: unknown[] }).mountedEvents.length,
      0,
    );
  });
});
