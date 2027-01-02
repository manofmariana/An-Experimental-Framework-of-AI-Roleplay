/**
 * 统一世界包前端事件宿主（ui-event-host-model.js / ui-event-host.js / creation-host 新协议）单元测试（unit 层：零 IO 零网络）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildUiAvatarPickedPayload,
  buildUiInitPayload,
  buildUiResultPayload,
  createUiEventQueueModel,
  LEGACY_CREATION_MSG,
  MAX_IFRAME_HEIGHT,
  normalizeUiMessage,
  normalizeUiSubmitMessage,
  UI_MSG,
  UI_PROTOCOL_VERSION,
} from "../web/views/ui-event-host-model.js";
import { createUiEventModalHost, mountUiIframeHost } from "../web/views/ui-event-host.js";
import { createCreationHost } from "../web/views/creation-host.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM & fake window/document 桩
// ---------------------------------------------------------------------------

interface FakeEl {
  tag: string;
  className: string;
  type: string;
  hidden: boolean;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  src: string;
  onclick: ((event?: unknown) => void) | null;
  onload: (() => void) | null;
  contentWindow: { postMessage: (msg: unknown, targetOrigin: string) => void } | null;
  postedMessages: Array<{ msg: unknown; targetOrigin: string }>;
  _text: string;
  textContent: string;
  append: (...nodes: FakeEl[]) => void;
  appendChild: (node: FakeEl) => FakeEl;
  remove: () => void;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
}

function createFakeEl(tag: string, cls?: string | null, text?: string): FakeEl {
  const postedMessages: Array<{ msg: unknown; targetOrigin: string }> = [];
  const node: FakeEl = {
    tag,
    className: cls ?? "",
    type: "",
    hidden: false,
    style: {},
    attrs: {},
    children: [],
    parent: null,
    src: "",
    onclick: null,
    onload: null,
    contentWindow:
      tag === "iframe"
        ? {
            postMessage(msg: unknown, targetOrigin: string) {
              postedMessages.push({ msg, targetOrigin });
            },
          }
        : null,
    postedMessages,
    _text: text ?? "",
    get textContent() {
      return this._text;
    },
    set textContent(value: string) {
      this._text = value;
      if (value === "") this.children = [];
    },
    append(...nodes: FakeEl[]) {
      for (const child of nodes) {
        child.parent = this;
        this.children.push(child);
      }
    },
    appendChild(child: FakeEl) {
      child.parent = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) this.parent.children.splice(idx, 1);
      this.parent = null;
    },
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
    },
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    },
  };
  return node;
}

function findFirst(root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl | null {
  if (pred(root)) return root;
  for (const child of root.children) {
    const hit = findFirst(child, pred);
    if (hit) return hit;
  }
  return null;
}

function createFakeWindow() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener(type: string, fn: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchMessage(source: unknown, data: unknown) {
      for (const fn of [...(listeners.get("message") ?? [])]) {
        fn({ source, data });
      }
    },
    dispatchKeydown(key: string) {
      for (const fn of [...(listeners.get("keydown") ?? [])]) {
        fn({ key, preventDefault() {} });
      }
    },
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function createFakeDoc(theme: "light" | "dark" = "light") {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    documentElement: {
      getAttribute: (k: string) => (k === "data-theme" ? theme : null),
    },
    addEventListener(type: string, fn: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchKeydown(key: string) {
      for (const fn of [...(listeners.get("keydown") ?? [])]) {
        fn({ key, preventDefault() {} });
      }
    },
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

// ---------------------------------------------------------------------------
// 1. ui-event-host-model 纯逻辑单测
// ---------------------------------------------------------------------------

describe("ui-event-host-model: 双协议规范化与队列模型", () => {
  it("normalizeUiMessage 同时识别 ofair:ui:* 与旧 ofair:creation:*，忽略非本协议消息", () => {
    assert.deepEqual(normalizeUiMessage({ type: UI_MSG.READY })?.kind, "ready");
    assert.equal(normalizeUiMessage({ type: UI_MSG.READY })?.legacy, false);
    assert.equal(normalizeUiMessage({ type: UI_MSG.SUBMIT, vars: { hp: 10 } })?.kind, "submit");
    assert.equal(normalizeUiMessage({ type: UI_MSG.CLOSE })?.kind, "close");
    assert.equal(normalizeUiMessage({ type: UI_MSG.STATE, valid: true })?.kind, "state");
    assert.equal(normalizeUiMessage({ type: UI_MSG.RESIZE, height: 500 })?.kind, "resize");
    assert.equal(normalizeUiMessage({ type: UI_MSG.PICK_AVATAR })?.kind, "pick_avatar");

    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.READY })?.kind, "ready");
    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.READY })?.legacy, true);
    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.STATE })?.kind, "state");
    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.STATE })?.legacy, true);
    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.RESIZE })?.kind, "resize");
    assert.equal(normalizeUiMessage({ type: LEGACY_CREATION_MSG.PICK_AVATAR })?.kind, "pick_avatar");

    assert.equal(normalizeUiMessage(null), null);
    assert.equal(normalizeUiMessage({ type: "other:event" }), null);
    assert.equal(normalizeUiMessage({ type: UI_MSG.INIT }), null);
    assert.equal(normalizeUiMessage({ type: UI_MSG.RESULT }), null);
  });

  it("normalizeUiSubmitMessage 过滤原型敏感键与 undefined", () => {
    const raw = JSON.parse(
      '{"requestId":"sub-1","vars":{"gold":120,"__proto__":{"bad":true},"constructor":"x"}}',
    );
    raw.vars.undefField = undefined;
    const out = normalizeUiSubmitMessage(raw);
    assert.equal(out.requestId, "sub-1");
    assert.deepEqual(out.vars, { gold: 120 });
    assert.equal(Object.prototype.hasOwnProperty.call(out.vars, "__proto__"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(out.vars, "constructor"), false);

    assert.deepEqual(normalizeUiSubmitMessage({}), { requestId: null, vars: {} });
  });

  it("buildUiInitPayload 覆盖 legacy_creation、新版 creation 与游玩期事件", () => {
    const legacy = buildUiInitPayload({
      protocol: "legacy_creation",
      worldSetId: "demo world",
      theme: "dark",
      playerDefaults: { name: "旅人" },
      characterTemplate: { stats: {} },
      avatars: [{ filename: "a.png", url: "/api/worlds/demo%20world/avatars/a.png" }],
      maps: { maps: [] },
    });
    assert.equal(legacy.type, LEGACY_CREATION_MSG.INIT);
    assert.equal(legacy.protocolVersion, UI_PROTOCOL_VERSION);
    assert.equal(legacy.apiBase, "/api/worlds/demo%20world");
    assert.equal("event" in legacy, false);

    const newCreation = buildUiInitPayload({
      event: "creation",
      worldSetId: "rpg",
      theme: "light",
      playerDefaults: { name: "艾琳" },
    });
    assert.equal(newCreation.type, UI_MSG.INIT);
    assert.equal(newCreation.event, "creation");
    assert.deepEqual(newCreation.playerDefaults, { name: "艾琳" });
    assert.deepEqual(newCreation.avatars, []);

    const playEvent = buildUiInitPayload({
      event: "shop_open",
      worldSetId: "rpg",
      theme: "dark",
      revision: 7,
      payload: { shopId: "inn" },
      world: { day: 3 },
      player: { name: "艾琳", gold: 50 },
    });
    assert.equal(playEvent.type, UI_MSG.INIT);
    assert.equal(playEvent.event, "shop_open");
    assert.equal(playEvent.revision, 7);
    assert.deepEqual(playEvent.payload, { shopId: "inn" });
    assert.deepEqual(playEvent.world, { day: 3 });
    assert.deepEqual(playEvent.player, { name: "艾琳", gold: 50 });
  });

  it("buildUiAvatarPickedPayload 与 buildUiResultPayload 正确构造回发载荷", () => {
    assert.deepEqual(
      buildUiAvatarPickedPayload({ legacy: true, requestId: "r1", cancelled: true }),
      { type: LEGACY_CREATION_MSG.AVATAR_PICKED, requestId: "r1", cancelled: true },
    );
    assert.deepEqual(
      buildUiAvatarPickedPayload({
        legacy: false,
        requestId: "r2",
        cancelled: false,
        filename: "p.webp",
        mimeType: "image/webp",
        dataBase64: "AAAA",
      }),
      {
        type: UI_MSG.AVATAR_PICKED,
        requestId: "r2",
        cancelled: false,
        filename: "p.webp",
        mimeType: "image/webp",
        dataBase64: "AAAA",
      },
    );
    assert.deepEqual(
      buildUiResultPayload({
        requestId: "s1",
        ok: true,
        revision: 8,
        changedPaths: ["player.gold"],
      }),
      {
        type: UI_MSG.RESULT,
        requestId: "s1",
        ok: true,
        revision: 8,
        changedPaths: ["player.gold"],
      },
    );
  });

  it("createUiEventQueueModel 正确分流弹窗与 Toast，并排除 creation 事件", () => {
    const q = createUiEventQueueModel();
    const eventMap = {
      shop_open: { event: "shop_open", title: "集市", entryUrl: "/api/worlds/rpg/ui/shop.html" },
      level_up: { event: "level_up", entryUrl: "/api/worlds/rpg/ui/level.html" },
      creation: { event: "creation", entryUrl: "/api/worlds/rpg/ui/creation.html" },
    };

    const res = q.partitionAndEnqueue(
      [
        { event: "shop_open", payload: { shopId: "s1" } },
        { event: "toast_only", payload: { message: "你好" } },
        { event: "creation", payload: {} },
        { event: "level_up", payload: { lv: 2 } },
      ],
      eventMap,
    );

    assert.equal(res.queuedCount, 2);
    assert.deepEqual(res.fallbackItems, [
      { event: "toast_only", payload: { message: "你好" } },
      { event: "creation", payload: {} },
    ]);
    assert.equal(q.current(), null);
    assert.equal(q.activateNext()?.item.event, "shop_open");
    assert.equal(q.activateNext()?.item.event, "shop_open");
    assert.equal(q.finishCurrent()?.item.event, "level_up");
    assert.equal(q.finishCurrent(), null);
  });
});

// ---------------------------------------------------------------------------
// 2. ui-event-host 弹窗闭环与共享宿主单测
// ---------------------------------------------------------------------------

describe("ui-event-host: 游玩期弹窗完整闭环与头像剪裁桥接", () => {
  it("完成拉取、分流、init、submit(含防重/报错/推进 revision)、排队下一条与 reset 清理", async () => {
    const win = createFakeWindow();
    const doc = createFakeDoc("dark");
    const mounted: FakeEl[] = [];
    const tracked: FakeEl[] = [];
    const toasts: unknown[] = [];
    const apiCalls: Array<{ path: string; method: string; body: unknown }> = [];

    let serverRevision = 10;
    let shouldFailSubmit = false;
    let pendingSubmitResolve: ((value: unknown) => void) | null = null;
    let currentRunId: string | null = "run-1";

    const host = createUiEventModalHost({
      el: createFakeEl,
      win,
      doc,
      getRunId: () => currentRunId,
      mountModal: (overlay: FakeEl) => {
        mounted.push(overlay);
      },
      trackModal: (overlay: FakeEl) => {
        tracked.push(overlay);
        return () => overlay.remove();
      },
      api: async (path: string, method = "GET", body?: unknown) => {
        apiCalls.push({ path, method, body });
        if (path === "/api/session/ui-event/context") {
          return {
            worldSetId: "rpg",
            revision: serverRevision,
            world: { time: 42 },
            player: { name: "林雾", gold: 100 },
          };
        }
        if (path === "/api/worlds/rpg/ui-events") {
          return {
            events: [
              { event: "shop_open", title: "铁匠铺", entryUrl: "/api/worlds/rpg/ui/shop.html" },
              { event: "shrine", entryUrl: "/api/worlds/rpg/ui/shrine.html" },
            ],
          };
        }
        if (path === "/api/session/ui-event/submit" && method === "POST") {
          if (shouldFailSubmit) {
            throw new Error("金币不足");
          }
          if (pendingSubmitResolve === null) {
            serverRevision += 1;
            return { revision: serverRevision, changedPaths: ["player.gold"] };
          }
          return new Promise((resolve) => {
            pendingSubmitResolve = resolve;
          });
        }
        throw new Error(`unexpected ${method} ${path}`);
      },
    });

    const result = await host.handleUiEvents(
      [
        { event: "notice", payload: { message: "纯 Toast 通知" } },
        { event: "shop_open", payload: { npc: "铁匠" } },
        { event: "shrine", payload: { title: "神龛祈祷" } },
      ],
      { onFallbackToast: (item) => toasts.push(item) },
    );

    assert.equal(result.queuedCount, 2);
    assert.equal(toasts.length, 1);
    assert.equal((toasts[0] as { event: string }).event, "notice");
    assert.equal(mounted.length, 1);
    assert.equal(tracked.length, 1);
    assert.equal(doc.listenerCount("keydown"), 1);

    const modal1 = mounted[0]!;
    const title1 = findFirst(modal1, (n) => n.className.includes("of-ui-event-title"));
    assert.equal(title1?.textContent, "铁匠铺");

    const iframe1 = findFirst(modal1, (n) => n.tag === "iframe")!;
    assert.equal(iframe1.src, "/api/worlds/rpg/ui/shop.html");
    assert.equal(iframe1.getAttribute("sandbox"), "allow-scripts allow-forms allow-same-origin");

    // ready -> 下发 init
    win.dispatchMessage(iframe1.contentWindow, { type: UI_MSG.READY });
    const init1 = iframe1.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(init1.type, UI_MSG.INIT);
    assert.equal(init1.event, "shop_open");
    assert.equal(init1.revision, 10);
    assert.equal(init1.theme, "dark");
    assert.deepEqual(init1.payload, { npc: "铁匠" });

    // 空 vars 被拒绝
    win.dispatchMessage(iframe1.contentWindow, { type: UI_MSG.SUBMIT, requestId: "e0", vars: {} });
    const emptyRes = iframe1.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(emptyRes.type, UI_MSG.RESULT);
    assert.equal(emptyRes.ok, false);
    const errBox = findFirst(modal1, (n) => n.className.includes("of-ui-event-error"))!;
    assert.equal(errBox.hidden, false);

    // 正常 submit 推进 revision
    win.dispatchMessage(iframe1.contentWindow, {
      type: UI_MSG.SUBMIT,
      requestId: "e1",
      vars: { "player.gold": 80 },
    });
    await flushMicrotasks();
    const okRes = iframe1.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.deepEqual(okRes, {
      type: UI_MSG.RESULT,
      requestId: "e1",
      ok: true,
      revision: 11,
      changedPaths: ["player.gold"],
    });
    assert.equal(errBox.hidden, true);
    const submitCall = apiCalls.find((c) => c.path === "/api/session/ui-event/submit")!;
    assert.deepEqual(submitCall.body, {
      baseRevision: 10,
      event: "shop_open",
      vars: { "player.gold": 80 },
    });

    // 失败 submit 内联报错
    shouldFailSubmit = true;
    win.dispatchMessage(iframe1.contentWindow, {
      type: UI_MSG.SUBMIT,
      requestId: "e2",
      vars: { "player.gold": -5 },
    });
    await flushMicrotasks();
    const failRes = iframe1.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(failRes.ok, false);
    assert.equal(failRes.error, "金币不足");
    assert.equal(errBox.hidden, false);
    assert.equal(errBox.textContent, "金币不足");

    // 并发 submit 防重
    shouldFailSubmit = false;
    pendingSubmitResolve = () => {};
    win.dispatchMessage(iframe1.contentWindow, {
      type: UI_MSG.SUBMIT,
      requestId: "e3",
      vars: { "player.gold": 70 },
    });
    win.dispatchMessage(iframe1.contentWindow, {
      type: UI_MSG.SUBMIT,
      requestId: "e4",
      vars: { "player.gold": 60 },
    });
    const dupRes = iframe1.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(dupRes.requestId, "e4");
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.error, "正在提交中，请稍候");

    // resize 钳制
    win.dispatchMessage(iframe1.contentWindow, { type: UI_MSG.RESIZE, height: 9999 });
    assert.equal(iframe1.style.height, `${MAX_IFRAME_HEIGHT}px`);

    // close -> 关闭当前并自动弹出下一条队列事件
    win.dispatchMessage(iframe1.contentWindow, { type: UI_MSG.CLOSE });
    await flushMicrotasks();
    assert.equal(mounted.length, 2);
    const modal2 = mounted[1]!;
    const title2 = findFirst(modal2, (n) => n.className.includes("of-ui-event-title"));
    assert.equal(title2?.textContent, "神龛祈祷");

    // reset() 切档关闭弹窗并注销全部监听
    currentRunId = "run-2";
    host.reset();
    assert.equal(win.listenerCount("message"), 0);
    assert.equal(doc.listenerCount("keydown"), 0);
    host.dispose();
  });

  it("接口失败时安全退化将所有项交给 onFallbackToast", async () => {
    const toasts: unknown[] = [];
    const host = createUiEventModalHost({
      el: createFakeEl,
      win: createFakeWindow(),
      doc: createFakeDoc(),
      api: async () => {
        throw new Error("network down");
      },
    });

    const out = await host.handleUiEvents(
      [{ event: "a" }, { event: "b" }],
      { onFallbackToast: (item) => toasts.push(item) },
    );
    assert.equal(out.queuedCount, 0);
    assert.equal(toasts.length, 2);
    host.dispose();
  });

  it("mountUiIframeHost 支持 ofair:ui:pick-avatar 回传 ofair:ui:avatar-picked", () => {
    const win = createFakeWindow();
    const container = createFakeEl("div");
    const cropCalls: Array<Record<string, any>> = [];
    const handle = mountUiIframeHost({
      el: createFakeEl,
      win,
      doc: createFakeDoc(),
      container,
      entryUrl: "/api/worlds/rpg/ui/event.html",
      openCropper: (opts: Record<string, any>) => {
        cropCalls.push(opts);
        return { close: () => opts.onClose?.() };
      },
    });

    win.dispatchMessage(handle.iframe.contentWindow, {
      type: UI_MSG.PICK_AVATAR,
      requestId: "av-1",
      characterName: "云璃",
    });
    assert.equal(cropCalls.length, 1);
    assert.equal(cropCalls[0]!.characterName, "云璃");
    cropCalls[0]!.onConfirm({
      filename: "avatar.png",
      mimeType: "image/png",
      dataBase64: "data:image/png;base64,BBBB",
    });
    assert.deepEqual(handle.iframe.postedMessages.at(-1)?.msg, {
      type: UI_MSG.AVATAR_PICKED,
      requestId: "av-1",
      cancelled: false,
      filename: "avatar.png",
      mimeType: "image/png",
      dataBase64: "data:image/png;base64,BBBB",
    });

    handle.destroy();
    assert.equal(win.listenerCount("message"), 0);
  });
});

// ---------------------------------------------------------------------------
// 3. creation-host 新协议 protocol: "ui" 与标题透传单测
// ---------------------------------------------------------------------------

describe("creation-host: 新协议 protocol=\"ui\" 与自定义标题", () => {
  it("info.protocol === \"ui\" 时下发 ofair:ui:init(event=\"creation\") 并接收 ofair:ui:state", async () => {
    const win = createFakeWindow();
    const host = createCreationHost({
      el: createFakeEl,
      win,
      doc: createFakeDoc("light"),
      api: async () => ({
        worldSetId: "nova",
        hasCustomCreator: true,
        entryUrl: "/api/worlds/nova/ui/creation.html",
        protocol: "ui",
        title: "创建你的星舰船长",
        playerDefaults: { name: "船长" },
        characterTemplate: { stats: {} },
        avatars: [],
        maps: null,
      }),
    });

    await host.loadForWorld("nova");
    assert.equal(host.root.hidden, false);
    const titleEl = findFirst(host.root, (n) => n.className.includes("ns-section-head"));
    assert.equal(titleEl?.textContent, "创建你的星舰船长");

    const iframe = findFirst(host.root, (n) => n.tag === "iframe")!;
    win.dispatchMessage(iframe.contentWindow, { type: UI_MSG.READY });
    const initMsg = iframe.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(initMsg.type, UI_MSG.INIT);
    assert.equal(initMsg.event, "creation");
    assert.equal(initMsg.worldSetId, "nova");

    win.dispatchMessage(iframe.contentWindow, {
      type: UI_MSG.STATE,
      valid: true,
      vars: { name: "维拉" },
    });
    assert.deepEqual(host.getPlayerOverrides(), { vars: { name: "维拉" } });

    // 若旧页面在 protocol="ui" 宿主内发送旧 ready，自动按旧协议回发 init
    win.dispatchMessage(iframe.contentWindow, { type: LEGACY_CREATION_MSG.READY });
    const legacyInit = iframe.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(legacyInit.type, LEGACY_CREATION_MSG.INIT);

    host.destroy();
    assert.equal(win.listenerCount("message"), 0);
  });
});
