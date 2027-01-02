/**
 * 统一世界包前端事件宿主（ui-event-host-model.js / ui-event-host.js）单元测试（unit 层：零 IO 零网络）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPlayerOverrides,
  buildUiAvatarPickedPayload,
  buildUiInitPayload,
  buildUiResultPayload,
  clampIframeHeight,
  createCreationHostModel,
  createUiEventQueueModel,
  DEFAULT_IFRAME_HEIGHT,
  MAX_IFRAME_HEIGHT,
  MIN_IFRAME_HEIGHT,
  normalizeCreationStateMessage,
  normalizeUiMessage,
  normalizeUiSubmitMessage,
  UI_MSG,
  UI_PROTOCOL_VERSION,
} from "../web/views/ui-event-host-model.js";
import {
  createCreationHost,
  createUiEventModalHost,
  mountUiIframeHost,
} from "../web/views/ui-event-host.js";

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

describe("ui-event-host-model: 统一协议规范化、创角状态机与队列模型", () => {
  it("normalizeUiMessage 仅识别 ofair:ui:* 上行消息，忽略旧协议或非本协议消息", () => {
    assert.deepEqual(normalizeUiMessage({ type: UI_MSG.READY })?.kind, "ready");
    assert.equal(normalizeUiMessage({ type: UI_MSG.SUBMIT, vars: { hp: 10 } })?.kind, "submit");
    assert.equal(normalizeUiMessage({ type: UI_MSG.CLOSE })?.kind, "close");
    assert.equal(normalizeUiMessage({ type: UI_MSG.STATE, valid: true })?.kind, "state");
    assert.equal(normalizeUiMessage({ type: UI_MSG.RESIZE, height: 500 })?.kind, "resize");
    assert.equal(normalizeUiMessage({ type: UI_MSG.PICK_AVATAR })?.kind, "pick_avatar");

    assert.equal(normalizeUiMessage(null), null);
    assert.equal(normalizeUiMessage({ type: "other:event" }), null);
    assert.equal(normalizeUiMessage({ type: "ofair:creation:ready" }), null);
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

  it("clampIframeHeight / normalizeCreationStateMessage / buildPlayerOverrides 与 createCreationHostModel 状态机", () => {
    assert.equal(clampIframeHeight(50), MIN_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(5000), MAX_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(NaN), DEFAULT_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(640.4), 640);

    const parsedState = normalizeCreationStateMessage({
      valid: false,
      error: "  属性点未分配完  ",
      vars: { name: "亚瑟", "stats.str.origin": 15, ignored: undefined },
      avatar: "  hero.png  ",
      avatarUpload: { filename: "custom.webp", dataBase64: "AAAA" },
    });
    assert.equal(parsedState.valid, false);
    assert.equal(parsedState.error, "属性点未分配完");
    assert.deepEqual(parsedState.vars, { name: "亚瑟", "stats.str.origin": 15 });
    assert.equal(parsedState.avatar, "hero.png");
    assert.deepEqual(parsedState.avatarUpload, { filename: "custom.webp", dataBase64: "AAAA" });

    assert.deepEqual(buildPlayerOverrides(parsedState), {
      vars: { name: "亚瑟", "stats.str.origin": 15 },
      avatarUpload: { filename: "custom.webp", dataBase64: "AAAA" },
    });
    assert.deepEqual(buildPlayerOverrides({ avatar: null }), { avatar: null });
    assert.equal(buildPlayerOverrides({ vars: {} }), undefined);

    const model = createCreationHostModel();
    model.loadInfo({
      worldSetId: "starfall demo",
      hasCustomCreator: true,
      entryUrl: "/api/worlds/starfall%20demo/ui/creation/index.html",
      title: "星坠创角",
      playerDefaults: { name: "旅人" },
      characterTemplate: { stats: {} },
      avatars: [{ filename: "a.png", url: "/api/worlds/starfall%20demo/avatars/a.png" }],
      maps: { maps: [] },
    });
    assert.equal(model.getSnapshot().title, "星坠创角");
    const init = model.getInitPayload({ theme: "dark" });
    assert.equal(init.type, UI_MSG.INIT);
    assert.equal(init.event, "creation");
    assert.equal(init.apiBase, "/api/worlds/starfall%20demo");
    assert.equal(init.theme, "dark");
    model.applyStateMessage({ valid: true, vars: { name: "艾琳" } });
    assert.deepEqual(model.getPlayerOverrides(), { vars: { name: "艾琳" } });
  });

  it("buildUiInitPayload 覆盖 creation 与游玩期事件", () => {
    const newCreation = buildUiInitPayload({
      event: "creation",
      worldSetId: "rpg",
      theme: "light",
      playerDefaults: { name: "艾琳" },
    });
    assert.equal(newCreation.type, UI_MSG.INIT);
    assert.equal(newCreation.protocolVersion, UI_PROTOCOL_VERSION);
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
      buildUiAvatarPickedPayload({ requestId: "r1", cancelled: true }),
      { type: UI_MSG.AVATAR_PICKED, requestId: "r1", cancelled: true },
    );
    assert.deepEqual(
      buildUiAvatarPickedPayload({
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

  it("createUiEventQueueModel 对带 pendingId 的事件去重；无 pendingId 全局事件保持原行为", () => {
    const q = createUiEventQueueModel();
    const eventMap = {
      task: { event: "task", title: "待办", entryUrl: "/api/worlds/rpg/ui/task.html" },
      notice: { event: "notice", title: "通知", entryUrl: "/api/worlds/rpg/ui/notice.html" },
    };

    const first = q.partitionAndEnqueue(
      [
        { event: "task", pendingId: "C0::task::t1::", payload: { n: 1 } },
        { event: "task", pendingId: "C0::task::t1::", payload: { n: 2 } },
        { event: "task", pendingId: "C0::task::t2::", payload: { n: 3 } },
        { event: "notice", payload: { msg: "a" } },
        { event: "notice", payload: { msg: "b" } },
      ],
      eventMap,
    );
    assert.equal(first.queuedCount, 4);

    // activePendingId 与队列内已有 pendingId 均不重复入队
    const second = q.partitionAndEnqueue(
      [
        { event: "task", pendingId: "C0::task::active::" },
        { event: "task", pendingId: "C0::task::t2::" },
        { event: "notice", payload: { msg: "c" } },
      ],
      eventMap,
      { activePendingId: "C0::task::active::" },
    );
    assert.equal(second.queuedCount, 1);

    // 激活 t1 后再入队同 pendingId 被过滤
    const active = q.activateNext();
    assert.equal(active?.item.pendingId, "C0::task::t1::");
    const third = q.partitionAndEnqueue(
      [{ event: "task", pendingId: "C0::task::t1::" }],
      eventMap,
    );
    assert.equal(third.queuedCount, 0);

    assert.equal(q.finishCurrent()?.item.pendingId, "C0::task::t2::");
    assert.equal(q.finishCurrent()?.item.event, "notice");
    assert.equal(q.finishCurrent()?.item.event, "notice");
    assert.equal(q.finishCurrent()?.item.event, "notice");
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

  it("带 pendingId 的事件透传 submit pendingId、关闭时自动 dismiss（防重入 + 409 重试）且全局事件关闭不发 dismiss", async () => {
    const win = createFakeWindow();
    const doc = createFakeDoc("light");
    const mounted: FakeEl[] = [];
    const submitBodies: Array<Record<string, unknown>> = [];
    let serverRevision = 20;
    let failConflictOnce = false;
    const dismissGate: { resolve: ((value?: unknown) => void) | null } = { resolve: null };
    let contextCalls = 0;

    const host = createUiEventModalHost({
      el: createFakeEl,
      win,
      doc,
      getRunId: () => "run-pending",
      mountModal: (overlay: FakeEl) => {
        mounted.push(overlay);
      },
      trackModal: (overlay: FakeEl) => () => overlay.remove(),
      api: async (path: string, method = "GET", body?: unknown) => {
        if (path === "/api/session/ui-event/context") {
          contextCalls += 1;
          return {
            worldSetId: "rpg",
            revision: serverRevision,
            world: {},
            player: { name: "主角" },
            pendingUiEvents: [],
          };
        }
        if (path === "/api/worlds/rpg/ui-events") {
          return {
            events: [
              { event: "bound_a", title: "绑定A", entryUrl: "/api/worlds/rpg/ui/a.html" },
              { event: "bound_b", title: "绑定B", entryUrl: "/api/worlds/rpg/ui/b.html" },
              { event: "plain_c", title: "全局C", entryUrl: "/api/worlds/rpg/ui/c.html" },
            ],
          };
        }
        if (path === "/api/session/ui-event/submit" && method === "POST") {
          const record = body as Record<string, unknown>;
          submitBodies.push(record);
          if (record.dismiss === true) {
            if (failConflictOnce) {
              failConflictOnce = false;
              serverRevision += 1;
              const err = new Error("revision conflict") as Error & { code?: string };
              err.code = "REVISION_CONFLICT";
              throw err;
            }
            if (dismissGate.resolve === null) {
              return new Promise((resolve) => {
                dismissGate.resolve = (val) => {
                  serverRevision += 1;
                  resolve(val ?? { revision: serverRevision, changedPaths: [], dismissed: true });
                };
              });
            }
            serverRevision += 1;
            return { revision: serverRevision, changedPaths: [], dismissed: true };
          }
          serverRevision += 1;
          return { revision: serverRevision, changedPaths: ["player.gold"], dismissed: false };
        }
        throw new Error(`unexpected ${method} ${path}`);
      },
    });

    await host.handleUiEvents([
      { event: "bound_a", pendingId: "C0::bound_a::t1::", payload: { step: 1 } },
      { event: "bound_b", pendingId: "C0::bound_b::t2::", payload: { step: 2 } },
      { event: "plain_c", payload: { step: 3 } },
    ]);
    assert.equal(mounted.length, 1);

    // 1) 正常 submit 透传 pendingId，之后关闭不再发 dismiss
    const iframeA = findFirst(mounted[0]!, (n) => n.tag === "iframe")!;
    win.dispatchMessage(iframeA.contentWindow, {
      type: UI_MSG.SUBMIT,
      requestId: "s-pending-1",
      vars: { "player.gold": 55 },
    });
    await flushMicrotasks();
    assert.deepEqual(submitBodies[0], {
      baseRevision: 20,
      event: "bound_a",
      vars: { "player.gold": 55 },
      pendingId: "C0::bound_a::t1::",
    });
    win.dispatchMessage(iframeA.contentWindow, { type: UI_MSG.CLOSE });
    await flushMicrotasks();
    assert.equal(submitBodies.length, 1, "已提交的绑定事件关闭不得再发 dismiss");
    assert.equal(mounted.length, 2, "关闭后推进到 bound_b");

    // 2) bound_b 未提交即关闭：先模拟 409 重试一次 + 连点防重入
    const modalB = mounted[1]!;
    const closeBtnB = findFirst(modalB, (n) => n.className.includes("of-ui-event-close"))!;
    const iframeB = findFirst(modalB, (n) => n.tag === "iframe")!;
    const ctxBeforeConflict = contextCalls;
    failConflictOnce = true;
    closeBtnB.onclick?.();
    // 同步再触发关闭 / backdrop / Escape：防重入不得发第二次请求
    closeBtnB.onclick?.();
    modalB.onclick?.({ target: modalB });
    doc.dispatchKeydown("Escape");
    win.dispatchMessage(iframeB.contentWindow, { type: UI_MSG.CLOSE });
    await flushMicrotasks();
    assert.equal(contextCalls, ctxBeforeConflict + 1, "遇到 409 自动重拉 context 获取最新 revision");
    assert.equal(submitBodies.length, 3, "仅一次初始 dismiss + 一次 409 重试，无防重入泄漏");
    assert.deepEqual(submitBodies[1], {
      baseRevision: 21,
      event: "bound_b",
      dismiss: true,
      pendingId: "C0::bound_b::t2::",
    });
    assert.deepEqual(submitBodies[2], {
      baseRevision: 22,
      event: "bound_b",
      dismiss: true,
      pendingId: "C0::bound_b::t2::",
    });
    assert.equal(mounted.length, 2, "dismiss 在途期间不得提前关闭推进下一条");

    // dismiss 完成后再关闭并推进到全局事件 plain_c
    dismissGate.resolve?.(undefined);
    await flushMicrotasks();
    assert.equal(mounted.length, 3, "dismiss 成功后推进到 plain_c");

    // 3) 无 pendingId 的全局事件关闭时不发 dismiss
    const iframeC = findFirst(mounted[2]!, (n) => n.tag === "iframe")!;
    win.dispatchMessage(iframeC.contentWindow, { type: UI_MSG.CLOSE });
    await flushMicrotasks();
    assert.equal(submitBodies.length, 3, "全局事件关闭不得发送 dismiss");

    host.dispose();
  });

  it("syncPendingEvents 拉取 context 并在存在 pendingUiEvents 时自动入队弹出且不重复入队", async () => {
    const win = createFakeWindow();
    const doc = createFakeDoc("light");
    const mounted: FakeEl[] = [];
    let pendingItems: Array<Record<string, unknown>> = [];

    const host = createUiEventModalHost({
      el: createFakeEl,
      win,
      doc,
      getRunId: () => "run-sync",
      mountModal: (overlay: FakeEl) => {
        mounted.push(overlay);
      },
      trackModal: (overlay: FakeEl) => () => overlay.remove(),
      api: async (path: string) => {
        if (path === "/api/session/ui-event/context") {
          return {
            worldSetId: "rpg",
            revision: 5,
            world: {},
            player: { name: "主角" },
            pendingUiEvents: pendingItems,
          };
        }
        if (path === "/api/worlds/rpg/ui-events") {
          return {
            events: [{ event: "quest", title: "任务弹窗", entryUrl: "/api/worlds/rpg/ui/quest.html" }],
          };
        }
        throw new Error(`unexpected ${path}`);
      },
    });

    const emptyRes = await host.syncPendingEvents();
    assert.equal(emptyRes.queuedCount, 0);
    assert.equal(mounted.length, 0);

    pendingItems = [{ event: "quest", pendingId: "C0::quest::t1::", payload: { id: "q1" } }];
    const firstRes = await host.syncPendingEvents();
    assert.equal(firstRes.queuedCount, 1);
    assert.equal(mounted.length, 1);
    const title = findFirst(mounted[0]!, (n) => n.className.includes("of-ui-event-title"));
    assert.equal(title?.textContent, "任务弹窗");

    // 再次 sync 同一 pendingId 不重复入队、不重复弹窗
    const dupRes = await host.syncPendingEvents();
    assert.equal(dupRes.queuedCount, 0);
    assert.equal(mounted.length, 1);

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
// 3. createCreationHost（保留事件 creation 嵌入宿主）单测
// ---------------------------------------------------------------------------

describe("createCreationHost: 统一 ofair:ui:* 创角宿主、剪裁与切包竞态隔离", () => {
  it("下发 ofair:ui:init(event=\"creation\")、接收 state/resize/pick-avatar 并忽略异源消息", async () => {
    const win = createFakeWindow();
    const changes: Array<{ hasCustomCreator: boolean; valid: boolean; error: string }> = [];
    let cropperOpts: any = null;

    const host = createCreationHost({
      el: createFakeEl,
      win,
      doc: createFakeDoc("light"),
      openCropper: (opts: any) => {
        cropperOpts = opts;
        return { close: () => {} };
      },
      onChange: (st) => changes.push(st),
      api: async () => ({
        worldSetId: "nova",
        hasCustomCreator: true,
        entryUrl: "/api/worlds/nova/ui/creation.html",
        title: "创建你的星舰船长",
        playerDefaults: { name: "船长" },
        characterTemplate: { stats: {} },
        avatars: [],
        maps: null,
      }),
    });

    await host.loadForWorld("nova");
    assert.equal(host.root.hidden, false);
    assert.equal(host.hasCustomCreator(), true);
    const titleEl = findFirst(host.root, (n) => n.className.includes("ns-section-head"));
    assert.equal(titleEl?.textContent, "创建你的星舰船长");

    const iframe = findFirst(host.root, (n) => n.tag === "iframe")!;
    assert.equal(iframe.src, "/api/worlds/nova/ui/creation.html");
    assert.equal(iframe.attrs.sandbox, "allow-scripts allow-forms allow-same-origin");

    // 异源消息与旧协议消息一律忽略
    win.dispatchMessage({ postMessage() {} }, { type: UI_MSG.STATE, valid: false, error: "伪造" });
    win.dispatchMessage(iframe.contentWindow, { type: "ofair:creation:state", valid: false, error: "旧协议" });
    assert.equal(host.isValid(), true);

    win.dispatchMessage(iframe.contentWindow, { type: UI_MSG.READY });
    const initMsg = iframe.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.equal(initMsg.type, UI_MSG.INIT);
    assert.equal(initMsg.event, "creation");
    assert.equal(initMsg.worldSetId, "nova");

    win.dispatchMessage(iframe.contentWindow, {
      type: UI_MSG.STATE,
      valid: false,
      error: "请填写姓名",
    });
    assert.equal(host.isValid(), false);
    assert.equal(host.getError(), "请填写姓名");

    win.dispatchMessage(iframe.contentWindow, {
      type: UI_MSG.STATE,
      valid: true,
      vars: { name: "维拉" },
    });
    assert.equal(host.isValid(), true);
    assert.deepEqual(host.getPlayerOverrides(), { vars: { name: "维拉" } });

    win.dispatchMessage(iframe.contentWindow, { type: UI_MSG.RESIZE, height: 680 });
    assert.equal(iframe.style.height, "680px");

    // 头像剪裁取消与确认
    win.dispatchMessage(iframe.contentWindow, { type: UI_MSG.PICK_AVATAR, requestId: "c1" });
    assert.equal(cropperOpts.characterName, "维拉");
    cropperOpts.onClose();
    assert.deepEqual(iframe.postedMessages.at(-1)?.msg, {
      type: UI_MSG.AVATAR_PICKED,
      requestId: "c1",
      cancelled: true,
    });

    host.destroy();
    assert.equal(win.listenerCount("message"), 0);
    assert.ok(changes.length >= 2);
  });

  it("快速切换世界包时丢弃晚到的旧请求结果", async () => {
    const win = createFakeWindow();
    let resolveSlow: ((v: any) => void) | null = null;
    const host = createCreationHost({
      el: createFakeEl,
      win,
      doc: createFakeDoc("light"),
      api: async (path: string) => {
        if (path.includes("slow")) {
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return {
          worldSetId: "fast",
          hasCustomCreator: false,
          entryUrl: null,
          title: null,
        };
      },
    });

    const pSlow = host.loadForWorld("slow");
    await host.loadForWorld("fast");
    resolveSlow!({
      worldSetId: "slow",
      hasCustomCreator: true,
      entryUrl: "/api/worlds/slow/ui/creation/index.html",
    });
    await pSlow;

    assert.equal(host.hasCustomCreator(), false);
    assert.equal(host.root.hidden, true);
    host.destroy();
  });
});
