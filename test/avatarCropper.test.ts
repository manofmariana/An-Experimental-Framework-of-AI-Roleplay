/**
 * Wave 5B · Batch 2 前端头像剪裁器与全视图头像展示单元测试（unit 层：严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyAvatarContent,
  avatarFilenameFor,
  clampCropTransform,
  computeCoverScale,
  computeSourceCropRect,
  sessionAvatarUrl,
  worldAvatarUrl,
} from "../web/views/avatar-cropper.js";
import { normalizeAvatarField } from "../web/views/char-author-model.js";
import { createPlayStream } from "../web/views/play-stream.js";
import {
  buildBaselineStatusView,
  STATUS_MODE,
  SYSTEM_CHAR_KEYS,
} from "../web/views/status-model.js";

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private read(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  private write(tokens: Set<string>): void {
    this.node.className = [...tokens].join(" ");
  }
  add(...tokens: string[]): void {
    const set = this.read();
    for (const t of tokens) set.add(t);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const t of tokens) set.delete(t);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.read().has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.contains(token);
    if (next) this.add(token);
    else this.remove(token);
    return next;
  }
}

class FakeEl {
  readonly tag: string;
  className = "";
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  open = false;
  title = "";
  value = "";
  src = "";
  alt = "";
  loading = "";
  decoding = "";
  scrollTop = 0;
  readonly style: Record<string, string> = {};
  readonly classList: FakeClassList;
  private readonly attrs = new Map<string, string>();
  onclick: ((e?: any) => void) | null = null;
  onerror: ((e?: any) => void) | null = null;
  parent: FakeEl | null = null;
  _cardState: any;
  private _text = "";
  readonly children: FakeEl[] = [];
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  get textContent(): string {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.children.length = 0;
    this._text = v;
  }
  appendChild(c: FakeEl): FakeEl {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    for (const c of cs) this.appendChild(c);
  }
  addEventListener(): void {}
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function shell<T>(value: T, tags: string[] = []): { value: T; tags: string[] } {
  return { value, tags };
}

describe("avatar-cropper：纯数学计算", () => {
  it("computeCoverScale 覆盖正方形视口并兜底非法尺寸", () => {
    // 横图 800×400 放进 200×200 → 按高度放大 0.5
    assert.equal(computeCoverScale(800, 400, 200), 0.5);
    // 竖图 400×800 放进 200×200 → 按宽度放大 0.5
    assert.equal(computeCoverScale(400, 800, 200), 0.5);
    // 小方图 100×100 放进 200×200 → 2
    assert.equal(computeCoverScale(100, 100, 200), 2);
    // 非法非正尺寸返回 1
    assert.equal(computeCoverScale(0, 400, 200), 1);
    assert.equal(computeCoverScale(400, -1, 200), 1);
    assert.equal(computeCoverScale(400, 400, 0), 1);
    assert.equal(computeCoverScale(Number.NaN, 400, 200), 1);
  });

  it("clampCropTransform 钳制缩放上下限与横/竖图防露白边界", () => {
    // 横图 800×400，视口 200，minScale = 0.5，maxScale = 2.5
    const tooSmall = clampCropTransform({
      imgW: 800,
      imgH: 400,
      viewportSize: 200,
      scale: 0.1,
      offsetX: 999,
      offsetY: 999,
    });
    assert.equal(tooSmall.minScale, 0.5);
    assert.equal(tooSmall.maxScale, 2.5);
    assert.equal(tooSmall.scale, 0.5);
    // 宽度 400 vs 视口 200 → maxOffsetX = 100；高度 200 vs 视口 200 → maxOffsetY = 0
    assert.equal(tooSmall.offsetX, 100);
    assert.equal(tooSmall.offsetY, 0);

    // 竖图 400×800，缩放超上限 5x 被钳制
    const tooBig = clampCropTransform({
      imgW: 400,
      imgH: 800,
      viewportSize: 200,
      scale: 10,
      offsetX: -999,
      offsetY: -999,
    });
    assert.equal(tooBig.scale, 2.5);
    // 1000×2000 相对 200 → maxOffsetX = 400, maxOffsetY = 900
    assert.equal(tooBig.offsetX, -400);
    assert.equal(tooBig.offsetY, -900);
  });

  it("computeSourceCropRect 精确映射源图矩形且永不越界", () => {
    // 横图 800×400，minScale=0.5 居中 → 取中央 400×400
    const center = computeSourceCropRect({
      imgW: 800,
      imgH: 400,
      viewportSize: 200,
      scale: 0.5,
      offsetX: 0,
      offsetY: 0,
    });
    assert.deepEqual(center, { sx: 200, sy: 0, sw: 400, sh: 400 });

    // 向右拖满 offsetX = +100 → 露出最左侧 [0..400]
    const leftEdge = computeSourceCropRect({
      imgW: 800,
      imgH: 400,
      viewportSize: 200,
      scale: 0.5,
      offsetX: 100,
      offsetY: 0,
    });
    assert.deepEqual(leftEdge, { sx: 0, sy: 0, sw: 400, sh: 400 });

    // 向左拖超界 offsetX = -500 → 钳制到最右侧 [400..800]
    const rightEdge = computeSourceCropRect({
      imgW: 800,
      imgH: 400,
      viewportSize: 200,
      scale: 0.5,
      offsetX: -500,
      offsetY: 0,
    });
    assert.deepEqual(rightEdge, { sx: 400, sy: 0, sw: 400, sh: 400 });

    // 非法输入返回全 0 矩形
    assert.deepEqual(
      computeSourceCropRect({ imgW: 0, imgH: 400, viewportSize: 200, scale: 1, offsetX: 0, offsetY: 0 }),
      { sx: 0, sy: 0, sw: 0, sh: 0 },
    );
  });
});

describe("avatar-cropper：文件名与 URL 构造", () => {
  it("avatarFilenameFor 映射扩展名并清洗非法字符", () => {
    assert.equal(avatarFilenameFor("C0", "image/webp"), "C0.webp");
    assert.equal(avatarFilenameFor("C1001", "image/png"), "C1001.png");
    assert.equal(avatarFilenameFor("C1002", "image/jpeg"), "C1002.jpg");
    assert.equal(avatarFilenameFor("C1003"), "C1003.webp");
    assert.equal(avatarFilenameFor("../bad id", "image/png"), "___bad_id.png");
    assert.equal(avatarFilenameFor("", "image/webp"), "avatar.webp");
  });

  it("worldAvatarUrl 与 sessionAvatarUrl 正确编码并处理空值", () => {
    assert.equal(worldAvatarUrl("baitan", "C0.webp"), "/api/worlds/baitan/avatars/C0.webp");
    assert.equal(
      worldAvatarUrl("my world", "C 0.webp", 42),
      "/api/worlds/my%20world/avatars/C%200.webp?v=42",
    );
    assert.equal(worldAvatarUrl("baitan", ""), null);
    assert.equal(worldAvatarUrl("", "C0.webp"), null);

    assert.equal(sessionAvatarUrl("C0.webp"), "/api/session/assets/avatars/C0.webp");
    assert.equal(sessionAvatarUrl("C0.webp", "run 1"), "/api/session/assets/avatars/C0.webp?run=run%201");
    assert.equal(sessionAvatarUrl(null, "run-1"), null);
    assert.equal(sessionAvatarUrl("   "), null);
  });

  it("normalizeAvatarField 清洗首尾空白与非字符串值", () => {
    assert.equal(normalizeAvatarField("  C0.webp  "), "C0.webp");
    assert.equal(normalizeAvatarField(""), "");
    assert.equal(normalizeAvatarField(null), "");
    assert.equal(normalizeAvatarField(undefined), "");
    assert.equal(normalizeAvatarField(123), "");
  });
});

describe("avatar-cropper：applyAvatarContent 渲染与失败回退", () => {
  it("无 avatarUrl 时直接显示首字且不带 is-image", () => {
    const box = fakeEl("span", "sb-avatar");
    const img = applyAvatarContent(box, { el: fakeEl, avatarUrl: null, fallbackChar: "林" });
    assert.equal(img, null);
    assert.equal(box.textContent, "林");
    assert.equal(box.classList.contains("is-image"), false);
  });

  it("有 avatarUrl 时渲染 img，onerror 触发后平滑回退首字", () => {
    const box = fakeEl("span", "sb-avatar");
    const img = applyAvatarContent(box, {
      el: fakeEl,
      avatarUrl: "/api/session/assets/avatars/C0.webp?run=r1",
      fallbackChar: "甲",
      alt: "甲",
    }) as FakeEl;
    assert.ok(img);
    assert.equal(img.tag, "img");
    assert.equal(img.className, "of-avatar-img");
    assert.equal(img.src, "/api/session/assets/avatars/C0.webp?run=r1");
    assert.equal(img.alt, "甲");
    assert.equal(img.loading, "lazy");
    assert.equal(img.decoding, "async");
    assert.equal(box.classList.contains("is-image"), true);
    assert.equal(box.children.length, 1);

    // 模拟图片加载失败
    assert.equal(typeof img.onerror, "function");
    img.onerror?.();
    assert.equal(box.textContent, "甲");
    assert.equal(box.children.length, 0);
    assert.equal(box.classList.contains("is-image"), false);
  });

  it("兼容无 classList 的极简 fake DOM 节点", () => {
    const bareNode: any = {
      _text: "",
      children: [],
      get textContent() {
        return this._text;
      },
      set textContent(v: string) {
        this.children.length = 0;
        this._text = v;
      },
      appendChild(c: any) {
        this.children.push(c);
        return c;
      },
    };
    const img = applyAvatarContent(bareNode, {
      el: fakeEl,
      avatarUrl: "/api/worlds/baitan/avatars/C0.webp",
      fallbackChar: "",
    }) as FakeEl;
    assert.ok(img);
    assert.equal(bareNode.children.length, 1);
    img.onerror?.();
    assert.equal(bareNode.textContent, "?");
    assert.equal(bareNode.children.length, 0);
  });
});

describe("status-model：avatar 末端投影与拟真 denied 守卫", () => {
  it("avatar 属于 SYSTEM_CHAR_KEYS，不泄漏到作者自定义变量区", () => {
    assert.equal(SYSTEM_CHAR_KEYS.has("avatar"), true);
  });

  it("有 avatar 时正常输出 avatarFilename；拟真模式 denied 时隐藏；全知模式可见", () => {
    const state = {
      runId: "run-42",
      world: { time: { clock: shell(0) } },
      characters: {
        C0: {
          name: shell("主角"),
          isPlayer: shell(true),
          avatar: shell("C0.webp"),
        },
        C1002: {
          name: shell("神秘人"),
          isPlayer: shell(false),
          avatar: shell("C1002.png"),
        },
      },
      status: {
        playerCid: "C0",
        denied: ["characters.C1002.avatar"],
      },
    };

    const realistic = buildBaselineStatusView(state, STATUS_MODE.REALISTIC);
    const rPlayer = realistic.characters.find((c) => c.cid === "C0")!;
    const rNpc = realistic.characters.find((c) => c.cid === "C1002")!;
    assert.equal(rPlayer.avatarFilename, "C0.webp");
    assert.equal(rNpc.avatarFilename, null);
    assert.equal(rPlayer.customBlocks.length, 0);

    const omniscient = buildBaselineStatusView(state, STATUS_MODE.OMNISCIENT);
    const oNpc = omniscient.characters.find((c) => c.cid === "C1002")!;
    assert.equal(oNpc.avatarFilename, "C1002.png");
  });
});

describe("play-stream：角色卡与玩家卡头像展示与回退", () => {
  function makeStreamWithState(state: any) {
    return createPlayStream({
      el: fakeEl,
      api: async () => ({}),
      getState: () => state,
      sendCmd: () => {},
      sendCommand: async () => ({}),
      trackModal: () => () => {},
      confirm: () => true,
    });
  }

  it("角色带 avatar 时渲染 .panel-avatar img，无 avatar 或 denied 时回退首字", () => {
    const state = {
      runId: "run-7",
      streaming: null,
      pipeline: { seq: 0, kind: null },
      status: { playerCid: "C0", denied: ["characters.C1003.avatar"] },
      characters: {
        C0: { name: shell("林凡"), isPlayer: shell(true), avatar: shell("C0.webp") },
        C1001: { name: shell("苏晚"), isPlayer: shell(false), avatar: shell("C1001.webp") },
        C1002: { name: shell("周舟"), isPlayer: shell(false) },
        C1003: { name: shell("影客"), isPlayer: shell(false), avatar: shell("C1003.webp") },
      },
    };
    const stream = makeStreamWithState(state);
    const root = stream.mount() as FakeEl;

    stream.renderHistory({
      mode: "full",
      turns: [
        {
          turn: 1,
          seqs: { player: 1 },
          playerInput: "你好",
          characters: [
            { cid: "C1001", seq: 2, decision: { action: "", dialogue: "你好" }, raw: "{}" },
            { cid: "C1002", seq: 3, decision: { action: "", dialogue: "嗯" }, raw: "{}" },
            { cid: "C1003", seq: 4, decision: { action: "", dialogue: "嘘" }, raw: "{}" },
          ],
        },
      ],
    });

    const nodes = walk(root);
    // 玩家卡有图片头像且保留「你」标签
    const playerCardNode = nodes.find((n) => n.className === "player-card")!;
    const playerAvatar = walk(playerCardNode).find((n) => n.classList.contains("panel-avatar"))!;
    const playerImg = walk(playerAvatar).find((n) => n.tag === "img")!;
    assert.ok(playerImg);
    assert.equal(playerImg.src, "/api/session/assets/avatars/C0.webp?run=run-7");
    assert.ok(walk(playerCardNode).some((n) => n.className === "player-card-label" && n.textContent === "你"));

    // C1001 角色卡有图片头像，加载失败回退「苏」
    const c1001Card = nodes.find((n) => n.dataset.kind === "character" && n.dataset.seq === "2")!;
    const c1001Avatar = walk(c1001Card).find((n) => n.classList.contains("panel-avatar"))!;
    const c1001Img = walk(c1001Avatar).find((n) => n.tag === "img")!;
    assert.equal(c1001Img.src, "/api/session/assets/avatars/C1001.webp?run=run-7");
    c1001Img.onerror?.();
    assert.equal(c1001Avatar.textContent, "苏");
    assert.equal(c1001Avatar.classList.contains("is-image"), false);

    // C1002 无 avatar 回退首字「周」
    const c1002Card = nodes.find((n) => n.dataset.kind === "character" && n.dataset.seq === "3")!;
    const c1002Avatar = walk(c1002Card).find((n) => n.classList.contains("panel-avatar"))!;
    assert.equal(c1002Avatar.textContent, "周");
    assert.equal(c1002Avatar.classList.contains("is-image"), false);

    // C1003 avatar 被 denied 不展示图片，回退首字「影」
    const c1003Card = nodes.find((n) => n.dataset.kind === "character" && n.dataset.seq === "4")!;
    const c1003Avatar = walk(c1003Card).find((n) => n.classList.contains("panel-avatar"))!;
    assert.equal(c1003Avatar.textContent, "影");
    assert.equal(c1003Avatar.classList.contains("is-image"), false);
  });
});
