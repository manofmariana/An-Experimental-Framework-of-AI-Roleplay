/**
 * 开局创角宿主（creation-host-model.js & creation-host.js）纯逻辑与桩 DOM 桥接单测（unit 层：零 IO 零网络）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCreationInitPayload,
  buildPlayerOverrides,
  clampIframeHeight,
  CREATION_MSG,
  CREATION_PROTOCOL_VERSION,
  createCreationHostModel,
  DEFAULT_IFRAME_HEIGHT,
  MAX_IFRAME_HEIGHT,
  MIN_IFRAME_HEIGHT,
  normalizeCreationStateMessage,
} from "../web/views/creation-host-model.js";
import { createCreationHost } from "../web/views/creation-host.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM & fake window 桩（零真实浏览器依赖）
// ---------------------------------------------------------------------------

interface FakeEl {
  tag: string;
  className: string;
  hidden: boolean;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  src: string;
  onload: (() => void) | null;
  contentWindow: { postMessage: (msg: unknown, targetOrigin: string) => void } | null;
  postedMessages: Array<{ msg: unknown; targetOrigin: string }>;
  _text: string;
  textContent: string;
  append: (...nodes: FakeEl[]) => void;
  appendChild: (node: FakeEl) => FakeEl;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
}

function createFakeEl(tag: string, cls?: string | null, text?: string): FakeEl {
  const postedMessages: Array<{ msg: unknown; targetOrigin: string }> = [];
  const node: FakeEl = {
    tag,
    className: cls ?? "",
    hidden: false,
    style: {},
    attrs: {},
    children: [],
    src: "",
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
      this.children.push(...nodes);
    },
    appendChild(child: FakeEl) {
      this.children.push(child);
      return child;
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
      for (const fn of listeners.get("message") ?? []) {
        fn({ source, data });
      }
    },
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. creation-host-model 纯逻辑单测
// ---------------------------------------------------------------------------

describe("creation-host-model: 纯函数与状态机", () => {
  it("clampIframeHeight 正确钳制上下界与非法值回落", () => {
    assert.equal(clampIframeHeight(520.4), 520);
    assert.equal(clampIframeHeight(50), MIN_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(9999), MAX_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(0), DEFAULT_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight(-100), DEFAULT_IFRAME_HEIGHT);
    assert.equal(clampIframeHeight("not-a-number"), DEFAULT_IFRAME_HEIGHT);
  });

  it("normalizeCreationStateMessage 过滤原型敏感键、规范化头像与错误消息", () => {
    const malicious = JSON.parse(
      '{"valid":false,"error":"  点数未分配完  ","vars":{"name":"艾琳","__proto__":{"polluted":true},"stats.str":14},"avatar":"  hero.png  "}',
    );
    const out = normalizeCreationStateMessage(malicious);
    assert.equal(out.valid, false);
    assert.equal(out.error, "点数未分配完");
    assert.deepEqual(out.vars, { name: "艾琳", "stats.str": 14 });
    assert.equal(Object.prototype.hasOwnProperty.call(out.vars, "__proto__"), false);
    assert.equal(out.avatar, "hero.png");
    assert.equal(out.avatarUpload, undefined);

    const cleared = normalizeCreationStateMessage({ avatar: null });
    assert.equal(cleared.valid, true);
    assert.equal(cleared.avatar, null);
  });

  it("buildCreationInitPayload 原样透传 playerDefaults/characterTemplate/avatars/maps 与 theme", () => {
    const payload = buildCreationInitPayload(
      {
        worldSetId: "starfall demo",
        hasCustomCreator: true,
        entryUrl: "/api/worlds/starfall%20demo/creation/index.html",
        playerDefaults: { name: "旅人" },
        characterTemplate: { stats: { str: { type: "number" } } },
        avatars: [{ filename: "a.png", url: "/api/worlds/starfall%20demo/avatars/a.png" }],
        maps: { bindings: { map_id: "location.map_id" }, maps: [{ id: "m1" }] },
      },
      { theme: "dark" },
    );

    assert.equal(payload.type, CREATION_MSG.INIT);
    assert.equal(payload.protocolVersion, CREATION_PROTOCOL_VERSION);
    assert.equal(payload.theme, "dark");
    assert.equal(payload.apiBase, "/api/worlds/starfall%20demo");
    assert.deepEqual(payload.playerDefaults, { name: "旅人" });
    assert.deepEqual(payload.maps, { bindings: { map_id: "location.map_id" }, maps: [{ id: "m1" }] });
  });

  it("buildPlayerOverrides 空态返回 undefined，avatarUpload 优先于 avatar，保留 avatar: null", () => {
    assert.equal(buildPlayerOverrides({ vars: {} }), undefined);
    assert.deepEqual(buildPlayerOverrides({ vars: { name: "艾琳" }, avatar: null }), {
      vars: { name: "艾琳" },
      avatar: null,
    });
    assert.deepEqual(
      buildPlayerOverrides({
        vars: { "location.map_id": "overworld", "location.x": 120, "location.y": 80 },
        avatar: "preset.png",
        avatarUpload: { filename: "player.webp", dataBase64: "data:image/webp;base64,AAAA" },
      }),
      {
        vars: { "location.map_id": "overworld", "location.x": 120, "location.y": 80 },
        avatarUpload: { filename: "player.webp", dataBase64: "data:image/webp;base64,AAAA" },
      },
    );
  });

  it("createCreationHostModel 在无自定义创角页时始终 valid=true 且 overrides=undefined", () => {
    const model = createCreationHostModel();
    model.loadInfo({
      worldSetId: "baitan",
      hasCustomCreator: false,
      entryUrl: null,
      playerDefaults: null,
      characterTemplate: null,
      avatars: [],
      maps: null,
    });
    assert.equal(model.isValid(), true);
    assert.equal(model.getPlayerOverrides(), undefined);
  });
});

// ---------------------------------------------------------------------------
// 2. creation-host 宿主视图与 postMessage 桥接单测
// ---------------------------------------------------------------------------

describe("creation-host: iframe 挂载、postMessage 桥接与内置剪裁器", () => {
  it("世界包无 creation/index.html 时保持隐藏且不注册 message 监听", async () => {
    const win = createFakeWindow();
    const changes: Array<{ hasCustomCreator: boolean; valid: boolean; error: string }> = [];
    const host = createCreationHost({
      el: createFakeEl,
      win,
      api: async () => ({
        worldSetId: "plain",
        hasCustomCreator: false,
        entryUrl: null,
        playerDefaults: { name: "主角" },
        characterTemplate: null,
        avatars: [],
        maps: null,
      }),
      onChange: (s) => changes.push(s),
    });

    await host.loadForWorld("plain");
    assert.equal(host.root.hidden, true);
    assert.equal(host.hasCustomCreator(), false);
    assert.equal(host.isValid(), true);
    assert.equal(host.getPlayerOverrides(), undefined);
    assert.equal(win.listenerCount("message"), 0);
    assert.equal(changes.at(-1)?.hasCustomCreator, false);
    host.destroy();
  });

  it("世界包有 creation/index.html 时挂载 sandboxed iframe、收发 init/state/resize 并忽略异源消息", async () => {
    const win = createFakeWindow();
    const fakeDoc = {
      documentElement: { getAttribute: (k: string) => (k === "data-theme" ? "dark" : null) },
    };
    const changes: Array<{ hasCustomCreator: boolean; valid: boolean; error: string }> = [];
    const host = createCreationHost({
      el: createFakeEl,
      win,
      doc: fakeDoc,
      api: async () => ({
        worldSetId: "rpg",
        hasCustomCreator: true,
        entryUrl: "/api/worlds/rpg/creation/index.html",
        playerDefaults: { name: "旅人" },
        characterTemplate: { stats: {} },
        avatars: [{ filename: "p1.png", url: "/api/worlds/rpg/avatars/p1.png" }],
        maps: { bindings: { map_id: "location.map_id" }, maps: [{ id: "m1", backgroundUrl: null }] },
      }),
      onChange: (s) => changes.push(s),
    });

    await host.loadForWorld("rpg");
    assert.equal(host.root.hidden, false);
    assert.equal(host.hasCustomCreator(), true);
    assert.equal(win.listenerCount("message"), 1);

    const iframe = findFirst(host.root, (n) => n.tag === "iframe");
    assert.ok(iframe, "应当挂载 iframe");
    assert.equal(iframe.src, "/api/worlds/rpg/creation/index.html");
    assert.equal(iframe.getAttribute("sandbox"), "allow-scripts allow-forms allow-same-origin");

    // 1) iframe onload 主动下发 init
    iframe.onload?.();
    assert.equal(iframe.postedMessages.length, 1);
    const initMsg = iframe.postedMessages[0]!.msg as Record<string, unknown>;
    assert.equal(initMsg.type, CREATION_MSG.INIT);
    assert.equal(initMsg.theme, "dark");
    assert.equal(initMsg.worldSetId, "rpg");
    assert.ok(initMsg.maps, "init 载荷应透传 maps 给作者页面");

    // 2) ready 握手再次触发 init
    win.dispatchMessage(iframe.contentWindow, { type: CREATION_MSG.READY });
    assert.equal(iframe.postedMessages.length, 2);

    // 3) 异源消息必须被忽略
    win.dispatchMessage({ otherWindow: true }, {
      type: CREATION_MSG.STATE,
      valid: false,
      error: "恶意消息",
      vars: { name: "黑客" },
    });
    assert.equal(host.isValid(), true);
    assert.equal(host.getPlayerOverrides(), undefined);

    // 4) 同源 state：非法态禁用提交并展示错误
    win.dispatchMessage(iframe.contentWindow, {
      type: CREATION_MSG.STATE,
      valid: false,
      error: "还有 3 点属性未分配",
      vars: { name: "艾琳" },
    });
    assert.equal(host.isValid(), false);
    assert.equal(host.getError(), "还有 3 点属性未分配");
    const errBox = findFirst(host.root, (n) => n.className.includes("ns-creation-error"));
    assert.equal(errBox?.hidden, false);
    assert.equal(errBox?.textContent, "还有 3 点属性未分配");

    // 5) 同源 state：合法态含自定义变量、作者写入的地图坐标变量与预设头像
    win.dispatchMessage(iframe.contentWindow, {
      type: CREATION_MSG.STATE,
      valid: true,
      vars: {
        name: "艾琳",
        "stats.str": 16,
        "location.map_id": "m1",
        "location.x": 240,
        "location.y": 150,
      },
      avatar: "p1.png",
    });
    assert.equal(host.isValid(), true);
    assert.equal(errBox?.hidden, true);
    assert.deepEqual(host.getPlayerOverrides(), {
      vars: {
        name: "艾琳",
        "stats.str": 16,
        "location.map_id": "m1",
        "location.x": 240,
        "location.y": 150,
      },
      avatar: "p1.png",
    });

    // 6) resize 更新 iframe 高度（受上下界钳制）
    win.dispatchMessage(iframe.contentWindow, { type: CREATION_MSG.RESIZE, height: 680 });
    assert.equal(iframe.style.height, "680px");
    win.dispatchMessage(iframe.contentWindow, { type: CREATION_MSG.RESIZE, height: 5000 });
    assert.equal(iframe.style.height, `${MAX_IFRAME_HEIGHT}px`);

    host.destroy();
    assert.equal(win.listenerCount("message"), 0);
  });

  it("pick-avatar 呼起内置剪裁器并分别处理确认与取消回传", async () => {
    const win = createFakeWindow();
    const cropperCalls: Array<Record<string, any>> = [];
    const host = createCreationHost({
      el: createFakeEl,
      win,
      api: async () => ({
        worldSetId: "rpg",
        hasCustomCreator: true,
        entryUrl: "/api/worlds/rpg/creation/index.html",
        playerDefaults: { name: "默认名" },
        characterTemplate: null,
        avatars: [],
        maps: null,
      }),
      openCropper: (opts: Record<string, any>) => {
        cropperCalls.push(opts);
        return { close: () => opts.onClose?.() };
      },
    });

    await host.loadForWorld("rpg");
    const iframe = findFirst(host.root, (n) => n.tag === "iframe")!;

    // 确认剪裁路径
    win.dispatchMessage(iframe.contentWindow, {
      type: CREATION_MSG.PICK_AVATAR,
      requestId: "req-1",
      characterName: "艾琳",
    });
    assert.equal(cropperCalls.length, 1);
    assert.equal(cropperCalls[0]!.characterName, "艾琳");
    assert.equal(cropperCalls[0]!.confirmLabel, "确认剪裁");

    await cropperCalls[0]!.onConfirm({
      filename: "player.webp",
      mimeType: "image/webp",
      dataBase64: "data:image/webp;base64,UklGRg==",
    });
    cropperCalls[0]!.onClose();

    const picked = iframe.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.deepEqual(picked, {
      type: CREATION_MSG.AVATAR_PICKED,
      requestId: "req-1",
      cancelled: false,
      filename: "player.webp",
      mimeType: "image/webp",
      dataBase64: "data:image/webp;base64,UklGRg==",
    });

    // 取消剪裁路径
    win.dispatchMessage(iframe.contentWindow, {
      type: CREATION_MSG.PICK_AVATAR,
      requestId: "req-2",
    });
    assert.equal(cropperCalls.length, 2);
    cropperCalls[1]!.onClose();

    const cancelled = iframe.postedMessages.at(-1)?.msg as Record<string, unknown>;
    assert.deepEqual(cancelled, {
      type: CREATION_MSG.AVATAR_PICKED,
      requestId: "req-2",
      cancelled: true,
    });

    host.destroy();
  });

  it("切换世界包时丢弃陈旧异步响应并重置覆写状态", async () => {
    const win = createFakeWindow();
    let resolveFirst!: (value: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });

    const host = createCreationHost({
      el: createFakeEl,
      win,
      api: async (url: string) => {
        if (url.includes("/slow/")) return firstPromise;
        return {
          worldSetId: "fast",
          hasCustomCreator: false,
          entryUrl: null,
          playerDefaults: null,
          characterTemplate: null,
          avatars: [],
          maps: null,
        };
      },
    });

    const p1 = host.loadForWorld("slow");
    const p2 = host.loadForWorld("fast");
    await p2;

    resolveFirst({
      worldSetId: "slow",
      hasCustomCreator: true,
      entryUrl: "/api/worlds/slow/creation/index.html",
      playerDefaults: null,
      characterTemplate: null,
      avatars: [],
      maps: null,
    });
    await p1;

    assert.equal(host.hasCustomCreator(), false);
    assert.equal(host.root.hidden, true);
    host.destroy();
  });
});
