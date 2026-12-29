/**
 * web/views/play-stream.js 玩家卡单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩（与 webStateEditor.test.ts 同型），覆盖玩家卡同构渲染：
 * - 结构化输入（DecisionPackage JSON）与 NPC 决策卡同一分节渲染
 *  （行动/台词/内心想法/人际关系更新；缺省节不显示），标记 chips 保留，标签"你"区分身份；
 * - 纯文本输入原样显示（player-card-text）；
 * - 寻址与编辑入口：seq > 0 的玩家卡带 data-kind="player"/data-seq 与 "..." 菜单
 *  （原始返回/编辑与 NPC 卡同一入口 edit_result，仅最新步可编辑；回滚同 NPC 语义），
 *  renderHistory 与 appendSelfCard 两条上卡路径均带寻址属性；
 * - onEditedResult 对 kind="player" 原地重渲：卡壳（"你"标签/菜单/#N 徽标）保留，
 *  内容区按编辑后决策包重渲（分节 + 标记 chips）。
 * - renderHistory 突发卡（incident 步）：标题"突发事件"，正文过 renderRefs 身份渲染，
 *  副信息 = 目标地点 + 良恶 + 程度取整；突发步同其他步可编辑/回滚/重 roll（菜单 + 寻址）。
 * - dropCardsFrom 重 roll 乐观清卡：移除 data-seq ≥ seq 的卡片（复合命令的合并
 *   Transition 到达前防新旧双卡并存）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlayStream } from "../web/views/play-stream.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖 playerCard/菜单/编辑模态/onEditedResult 用到的 DOM 面）
// ---------------------------------------------------------------------------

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
    for (const token of tokens) set.add(token);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.delete(token);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.read().has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.contains(token);
    if (on) this.add(token);
    else this.remove(token);
    return on;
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
  readOnly = false;
  rows = 0;
  scrollTop = 0;
  readonly style: Record<string, string> = {};
  readonly classList: FakeClassList;
  private readonly attrs = new Map<string, string>();
  onclick: ((e?: any) => void) | null = null;
  parent: FakeEl | null = null;
  _cardState: any;
  private _text = "";
  readonly children: FakeEl[] = [];
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点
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
    for (const c of cs) c.parent = this;
    this.children.push(...cs);
  }
  replaceWith(node: FakeEl): void {
    const p = this.parent;
    if (!p) return;
    const i = p.children.indexOf(this);
    if (i < 0) return;
    node.parent = p;
    p.children[i] = node;
    this.parent = null;
  }
  focus(): void {}
  addEventListener(): void {}
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  /** 从父节点摘除（view 的重 roll 乐观清卡用）。 */
  remove(): void {
    const p = this.parent;
    if (!p) return;
    const i = p.children.indexOf(this);
    if (i >= 0) p.children.splice(i, 1);
    this.parent = null;
  }
  /** 仅支持本 view 使用的属性选择器形态：[data-kind="X"][data-seq="N"] */
  querySelector(selector: string): FakeEl | null {
    const m = /^\[data-kind="([^"]+)"\]\[data-seq="([^"]+)"\]$/.exec(selector);
    if (!m) return null;
    return walk(this).find((n) => n.dataset.kind === m[1] && n.dataset.seq === m[2]) ?? null;
  }
  /** 仅支持 [data-seq] 单属性选择器（view 的重 roll 乐观清卡用；返回静态副本同 DOM NodeList）。 */
  querySelectorAll(selector: string): FakeEl[] {
    if (selector !== "[data-seq]") return [];
    return walk(this).filter((n) => n.dataset.seq !== undefined);
  }
}

/** 流式文本节点桩：只有 textContent 与空 children（walk 可安全穿过）。 */
function fakeTextNode(text: string): any {
  return { textContent: text, children: [] };
}

/** 流式区用到的 document 面：createTextNode + 模态挂载 body + 菜单互斥查询。 */
function fakeDocument(): any {
  return {
    body: new FakeEl("body"),
    createTextNode: (text: string) => fakeTextNode(text),
    querySelectorAll: () => [],
  };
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

/** 卡片内某分节标题对应的内容节点文本（card-title 的兄弟节点）。 */
function sectionTexts(card: FakeEl, title: string): string[] {
  return walk(card)
    .filter((n) => n.className === "card-section" && n.children[0]?.textContent === title)
    .map((n) => n.children[1]?.textContent ?? "");
}

/** 卡片 "..." 菜单的项标签序列。 */
function menuLabels(card: FakeEl): string[] {
  return walk(card)
    .filter((n) => n.className === "menu-item")
    .map((n) => n.textContent);
}

interface StreamOpts {
  pipeline?: { seq: number; kind: string | null };
  sent?: { type: string; fields?: any }[];
  initialCompact?: boolean;
  onNewSession?: () => void;
  onOpenSessions?: () => void;
}

function makeStream(opts: StreamOpts = {}) {
  const sentCommands = opts.sent ?? [];
  const view = createPlayStream({
    el: fakeEl,
    api: async () => ({}),
    getState: () => ({
      runId: null,
      streaming: null,
      pipeline: opts.pipeline ?? { seq: 0, kind: null },
    }),
    sendCmd: (type: string, fields?: object) => {
      sentCommands.push({ type, fields });
    },
    sendCommand: async (type: string, fields?: object) => {
      sentCommands.push({ type, fields });
      return {};
    },
    trackModal: () => () => {},
    confirm: () => true,
    ...(opts.initialCompact !== undefined ? { initialCompact: opts.initialCompact } : {}),
    ...(opts.onNewSession !== undefined ? { onNewSession: opts.onNewSession } : {}),
    ...(opts.onOpenSessions !== undefined ? { onOpenSessions: opts.onOpenSessions } : {}),
  });
  return { view, sentCommands };
}

const PKG_TEXT = JSON.stringify({
  action: "走向门口",
  dialogue: "等等我。",
  inner: "想跟上甲",
  relations: [{ target: "C1001", name: "林凡", impression: "鞋上有青苔的男人" }],
  markers: [{ type: "leave" }],
});

describe("play-stream 玩家卡（与 NPC 决策卡同一分节渲染）", () => {
  it("结构化输入按决策包分节渲染（行动/台词/内心想法/人际关系更新）+ 标记 chips", () => {
    const { view } = makeStream();
    const card = view.playerCard(PKG_TEXT, 7) as FakeEl;

    assert.equal(card.className, "player-card");
    assert.ok(walk(card).some((n) => n.className === "player-card-label" && n.textContent === "你"));
    assert.deepEqual(sectionTexts(card, "行动"), ["走向门口"]);
    assert.deepEqual(sectionTexts(card, "台词"), ["等等我。"]);
    assert.deepEqual(sectionTexts(card, "内心想法"), ["想跟上甲"]);
    assert.deepEqual(sectionTexts(card, "人际关系更新"), ["C1001 → 名字：林凡 · 印象：鞋上有青苔的男人"]);
    assert.ok(walk(card).some((n) => n.className === "marker-chip" && n.textContent === "挂断"));
    assert.ok(walk(card).some((n) => n.className === "seq-badge" && n.textContent === "#7"));
  });

  it("缺省节不显示（无 action/relations 时只有台词与内心）", () => {
    const { view } = makeStream();
    const card = view.playerCard(JSON.stringify({ dialogue: "嗯。", inner: "应付一下" })) as FakeEl;
    assert.deepEqual(sectionTexts(card, "台词"), ["嗯。"]);
    assert.deepEqual(sectionTexts(card, "内心想法"), ["应付一下"]);
    assert.deepEqual(sectionTexts(card, "行动"), []);
    assert.deepEqual(sectionTexts(card, "人际关系更新"), []);
  });

  it("纯文本输入原样显示（player-card-text）", () => {
    const { view } = makeStream();
    const card = view.playerCard("随便说点什么") as FakeEl;
    assert.ok(walk(card).some((n) => n.className === "player-card-text" && n.textContent === "随便说点什么"));
    assert.equal(walk(card).filter((n) => n.className === "card-section").length, 0);
  });

  it("升级摘要分节：耗费/剩余/等级与逐轮技能结果；未获得时显示原因", () => {
    const { view } = makeStream();
    const upgrade = {
      level: 2,
      spent: 1,
      remaining: 2,
      allocations: [],
      skills: {
        rounds: [
          { options: [], chosen: "灵光" },
          { options: [], chosen: null },
          { options: [], chosen: null, note: "技能生成失败" },
        ],
      },
    };
    const card = view.playerCard(JSON.stringify({ dialogue: "变强。", inner: "突破" }), 3, undefined, upgrade) as FakeEl;
    assert.deepEqual(sectionTexts(card, "升级"), [
      "耗费 1 点 · 剩余 2 点 · 等级 2 · 技能 第 1 轮：选中 灵光 · 技能 第 2 轮：放弃 · 技能 第 3 轮：未获得（技能生成失败）",
    ]);

    const failed = view.playerCard(
      JSON.stringify({ dialogue: "变强。", inner: "突破" }),
      4,
      undefined,
      { ...upgrade, skills: { rounds: [{ options: [], chosen: null, note: "技能生成失败" }] } },
    ) as FakeEl;
    assert.deepEqual(sectionTexts(failed, "升级"), ["耗费 1 点 · 剩余 2 点 · 等级 2 · 技能 第 1 轮：未获得（技能生成失败）"]);
  });

  it("升级摘要分节：逐条加点结果（骰子面值 / 负数 delta）；旧 result 无 allocations 不追加", () => {
    const { view } = makeStream();
    const withAllocations = {
      level: 3,
      spent: 3,
      remaining: 7,
      allocations: [
        { target: "HP", points: 3, delta: 14, rolls: [3, 5, 6] },
        { target: "STA", points: 2, delta: -3 },
        { target: "MP", points: 1, delta: 5, rolls: [] },
      ],
      skills: { rounds: [] },
    };
    const card = view.playerCard(JSON.stringify({ dialogue: "变强。", inner: "突破" }), 5, undefined, withAllocations) as FakeEl;
    assert.deepEqual(sectionTexts(card, "升级"), [
      "HP +14（3/5/6） · STA -3 · MP +5 · 耗费 3 点 · 剩余 7 点 · 等级 3",
    ]);

    const legacy = view.playerCard(JSON.stringify({ dialogue: "变强。", inner: "突破" }), 6, undefined, {
      level: 2,
      spent: 1,
      remaining: 2,
      skills: { rounds: [] },
    }) as FakeEl;
    assert.deepEqual(sectionTexts(legacy, "升级"), ["耗费 1 点 · 剩余 2 点 · 等级 2"]);
  });

  it("升级子对话面板：历史卡逐轮候选/选择；当前步给重开编辑工具", () => {
    const upgrade = {
      level: 2,
      spent: 1,
      remaining: 2,
      allocations: [],
      skills: { rounds: [{ options: [], chosen: "灵光" }] },
      dialogue: {
        cid: "C0",
        rounds: [
          {
            options: [
              {
                skill: { name: "灵光", describe: "灵光的描述", effects: "灵光效果", attachtags: [] },
                action: { id: "lingguang", name: "灵光" },
              },
            ],
            chosen: "灵光",
          },
        ],
      },
    };
    const { view } = makeStream({ pipeline: { seq: 3, kind: "player" } });
    const card = view.playerCard(JSON.stringify({ dialogue: "变强。", inner: "突破" }), 3, undefined, upgrade) as FakeEl;
    assert.ok(walk(card).some((n) => n.className === "upgrade-dialogue"), "子对话折叠面板存在");
    assert.ok(walk(card).some((n) => n.className === "skill-option-name" && n.textContent === "灵光"));
    assert.ok(
      walk(card).some((n) => n.tag === "button" && n.textContent === "应用（提交本步）"),
      "当前步可重开编辑",
    );
  });
});

describe("play-stream 玩家卡寻址与编辑入口", () => {
  it("seq > 0 的玩家卡带 data-kind=player/data-seq 与 \"...\" 菜单（原始返回/回滚）", () => {
    const { view } = makeStream();
    const card = view.playerCard(PKG_TEXT, 7) as FakeEl;
    assert.equal(card.dataset.kind, "player");
    assert.equal(card.dataset.seq, "7");
    assert.deepEqual(menuLabels(card), ["原始返回", "回滚"]);
  });

  it("无 seq 的玩家卡不带寻址属性与菜单（纯展示）", () => {
    const { view } = makeStream();
    const card = view.playerCard(PKG_TEXT) as FakeEl;
    assert.equal(card.dataset.kind, undefined);
    assert.equal(menuLabels(card).length, 0);
  });

  it("renderHistory 玩家分支带寻址属性与菜单", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 7, playerInput: PKG_TEXT, characters: [], seqs: { player: 7 } }],
    });
    const card = stream.querySelector('[data-kind="player"][data-seq="7"]');
    assert.ok(card);
    assert.deepEqual(menuLabels(card!), ["原始返回", "回滚"]);
    assert.ok(walk(card!).some((n) => n.className === "seq-badge" && n.textContent === "#7"));
  });

  it("renderHistory：interrupted 角色卡无 decision → 安全占位", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 1, playerInput: PKG_TEXT, seqs: { player: 1 }, characters: [{ cid: "C1001", seq: 2, interrupted: true }] }],
    });
    const card = stream.querySelector('[data-kind="character"][data-seq="2"]');
    assert.ok(card);
    assert.ok(
      walk(card!).some((n) => n.className === "line-info" && n.textContent === "（已停止，原始返回可编辑补全）"),
    );
  });

  it("appendSelfCard 即时上卡带寻址属性（seq = 已提交步 + 1）", () => {
    const { view } = makeStream({ pipeline: { seq: 3, kind: "prose" } });
    const stream = view.mount() as FakeEl;
    view.appendSelfCard(PKG_TEXT);
    const card = stream.querySelector('[data-kind="player"][data-seq="4"]');
    assert.ok(card);
    assert.ok(menuLabels(card!).includes("原始返回"));
  });

  it("回滚菜单项发送 rollback 命令（与 NPC 卡同语义）", () => {
    const sent: { type: string; fields?: any }[] = [];
    const { view } = makeStream({ sent });
    const card = view.playerCard(PKG_TEXT, 7) as FakeEl;
    const rollbackItem = walk(card).find((n) => n.className === "menu-item" && n.textContent === "回滚")!;
    rollbackItem.onclick!({ stopPropagation() {} });
    assert.deepEqual(sent, [{ type: "rollback", fields: { targetSeq: 7 } }]);
  });

  it("编辑入口：原始返回模态仅最新步可编辑，保存发送 edit_result", async () => {
    (globalThis as any).document = { body: new FakeEl("body"), querySelectorAll: () => [] };
    try {
      const sent: { type: string; fields?: any }[] = [];
      const { view } = makeStream({ pipeline: { seq: 7, kind: "player" }, sent });
      const card = view.playerCard(PKG_TEXT, 7) as FakeEl;
      const rawItem = walk(card).find((n) => n.className === "menu-item" && n.textContent === "原始返回")!;
      rawItem.onclick!({ stopPropagation() {} });
      const overlay = ((globalThis as any).document.body as FakeEl).children[0]!;
      const editBtn = walk(overlay).find((n) => n.tag === "button" && n.textContent === "编辑")!;
      assert.equal(editBtn.disabled, false); // pipeline 当前步 = 本卡（seq+kind 匹配）
      editBtn.onclick!({ stopPropagation() {} });
      const ta = walk(overlay).find((n) => n.className === "raw-editor")!;
      assert.equal(ta.value, PKG_TEXT); // 编辑种子 = 组装的决策包 JSON
      const saveBtn = walk(overlay).find((n) => n.tag === "button" && n.textContent === "保存")!;
      saveBtn.onclick!({ stopPropagation() {} });
      assert.deepEqual(sent, [{ type: "edit_result", fields: { text: PKG_TEXT } }]);
    } finally {
      delete (globalThis as any).document;
    }
  });

  it("编辑入口：非最新步禁用编辑按钮", () => {
    (globalThis as any).document = { body: new FakeEl("body"), querySelectorAll: () => [] };
    try {
      const { view } = makeStream({ pipeline: { seq: 9, kind: "gm" } });
      const card = view.playerCard(PKG_TEXT, 7) as FakeEl;
      const rawItem = walk(card).find((n) => n.className === "menu-item" && n.textContent === "原始返回")!;
      rawItem.onclick!({ stopPropagation() {} });
      const overlay = ((globalThis as any).document.body as FakeEl).children[0]!;
      const editBtn = walk(overlay).find((n) => n.tag === "button" && n.textContent === "编辑")!;
      assert.equal(editBtn.disabled, true);
    } finally {
      delete (globalThis as any).document;
    }
  });
});

describe("play-stream onEditedResult 玩家步原地重渲", () => {
  const editedPkg = {
    action: "改为坐下",
    dialogue: "你先走。",
    inner: "改主意了",
    markers: [{ type: "confirm" }],
  };
  const editedRaw = JSON.stringify(editedPkg);

  function mountWithHistory() {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 7, playerInput: PKG_TEXT, characters: [], seqs: { player: 7 } }],
    });
    return { view, stream };
  }

  it("按 data-kind=player/data-seq 寻址并原地重渲（卡壳保留，内容换为编辑后决策包）", () => {
    const { view, stream } = mountWithHistory();
    const before = stream.querySelector('[data-kind="player"][data-seq="7"]')!;
    assert.ok(before);

    view.onEditedResult({ seq: 7, kind: "player", result: { raw: editedRaw, decision: editedPkg } });

    // 同一卡壳原地重渲（不换根节点）："你"标签/菜单/#N 徽标保留
    const after = stream.querySelector('[data-kind="player"][data-seq="7"]')!;
    assert.equal(after, before);
    assert.ok(walk(after).some((n) => n.className === "player-card-label" && n.textContent === "你"));
    assert.ok(walk(after).some((n) => n.className === "seq-badge" && n.textContent === "#7"));
    assert.deepEqual(menuLabels(after), ["原始返回", "回滚"]);
    // 内容区 = 编辑后决策包分节 + 标记 chips（旧内容被替换）
    assert.deepEqual(sectionTexts(after, "行动"), ["改为坐下"]);
    assert.deepEqual(sectionTexts(after, "台词"), ["你先走。"]);
    assert.deepEqual(sectionTexts(after, "内心想法"), ["改主意了"]);
    assert.ok(walk(after).some((n) => n.className === "marker-chip" && n.textContent === "确认"));
    assert.ok(!walk(after).some((n) => n.className === "marker-chip" && n.textContent === "挂断"));
  });

  it("寻址未命中（无该 seq 玩家卡）静默跳过", () => {
    const { view, stream } = mountWithHistory();
    view.onEditedResult({ seq: 99, kind: "player", result: { raw: editedRaw, decision: editedPkg } });
    const card = stream.querySelector('[data-kind="player"][data-seq="7"]')!;
    assert.deepEqual(sectionTexts(card, "行动"), ["走向门口"]); // 原内容未动
  });
});

describe("play-stream renderHistory 突发卡（incident 步）", () => {
  const incident = {
    seq: 5,
    text: "塔外传来巨响，[[守灯人|@C1001]] 被惊醒",
    location: "灯塔外",
    malignant: true,
    severity: 3.6,
  };

  it("渲染突发卡：标题/正文（renderRefs 身份渲染）/副信息/#N 徽标 + 编辑回滚重 roll 菜单", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 5, characters: [], seqs: {}, incidents: [incident] }],
    });
    const card = walk(stream).find((n) => n.className === "agent-panel panel-incident");
    assert.ok(card, "突发卡存在");
    assert.ok(walk(card!).some((n) => n.className === "panel-title" && n.textContent === "突发事件"));
    // 正文过 renderRefs：[[守灯人|@C1001]] → 守灯人
    assert.ok(
      walk(card!).some(
        (n) => n.className === "card-action" && n.textContent === "塔外传来巨响，守灯人 被惊醒",
      ),
    );
    // 副信息一行：目标地点 + 良恶 + 程度取整
    assert.ok(
      walk(card!).some(
        (n) => n.className === "card-meta" && n.textContent === "灯塔外 · 恶性 · 程度 4",
      ),
    );
    assert.ok(walk(card!).some((n) => n.className === "seq-badge" && n.textContent === "#5"));
    // 突发步同其他步可编辑/回滚/重 roll：菜单齐全 + editedResult 寻址
    assert.deepEqual(menuLabels(card!), ["原始返回", "回滚", "重 roll"]);
    assert.equal(card!.dataset.kind, "incident");
    assert.equal(card!.dataset.seq, "5");
  });

  it("editedResult 按 data-kind=incident 寻址原地重渲突发文本与 raw 缓存", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 5, characters: [], seqs: {}, incidents: [incident] }],
    });
    const before = stream.querySelector('[data-kind="incident"][data-seq="5"]')!;
    assert.ok(before);

    view.onEditedResult({
      seq: 5,
      kind: "incident",
      result: { raw: "编辑后 raw", incident: { text: "改后的突发 [[守灯人|@C1001]]", deltas: [] } },
    });

    // 同一卡壳原地重渲：菜单/#N 徽标/副信息保留，事件文本替换（renderRefs 同渲染）
    const after = stream.querySelector('[data-kind="incident"][data-seq="5"]')!;
    assert.equal(after, before);
    assert.ok(
      walk(after).some((n) => n.className === "card-action" && n.textContent === "改后的突发 守灯人"),
    );
    assert.ok(walk(after).some((n) => n.className === "seq-badge" && n.textContent === "#5"));
  });

  it("重 roll 菜单发单条 rollback_and_continue（突发卡）", () => {
    const sent: { type: string; fields?: any }[] = [];
    const { view } = makeStream({ pipeline: { seq: 5, kind: "incident" }, sent });
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 5, characters: [], seqs: {}, incidents: [{ ...incident, seq: 5 }] }],
    });
    const card = stream.querySelector('[data-kind="incident"][data-seq="5"]')!;
    const item = walk(card).find((n) => n.className === "menu-item" && n.textContent === "重 roll")!;
    item.onclick!({ stopPropagation() {} });
    assert.deepEqual(sent, [{ type: "rollback_and_continue", fields: { targetSeq: 5 } }]);
  });

  it("dropCardsFrom 乐观清卡：移除 data-seq ≥ seq 的卡片，其余保留", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [
        { turn: 4, characters: [], seqs: {}, incidents: [{ ...incident, seq: 4 }] },
        { turn: 5, characters: [], seqs: {}, incidents: [incident] },
      ],
    });
    assert.equal(walk(stream).filter((n) => n.className === "agent-panel panel-incident").length, 2);

    // 重 roll #5：被重 roll 的旧卡立即清除（合并 Transition 到达前不与新流式卡并存）
    view.dropCardsFrom(5);
    const remaining = walk(stream).filter((n) => n.className === "agent-panel panel-incident");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.dataset.seq, "4", "seq < 5 的卡保留");
  });

  it("良性突发标注「良性」；无 incidents 的轮不渲染突发卡", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [
        { turn: 1, playerInput: "看看四周", characters: [], seqs: { player: 1 } },
        { turn: 5, characters: [], seqs: {}, incidents: [{ ...incident, malignant: false, severity: 1.2 }] },
      ],
    });
    const cards = walk(stream).filter((n) => n.className === "agent-panel panel-incident");
    assert.equal(cards.length, 1);
    assert.ok(
      walk(cards[0]!).some(
        (n) => n.className === "card-meta" && n.textContent === "灯塔外 · 良性 · 程度 1",
      ),
    );
  });
});

describe("play-stream 动作摘要（并入玩家/角色卡，不另立动作卡）", () => {
  const action = {
    actionId: "attack",
    actionName: "攻击",
    targets: ["C1001", "C1002"],
    noticeText: "林凡 攻击了 林雾、周砚",
  };

  it("玩家卡显示 card.action 摘要（动作名/目标/noticeText）", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 6, characters: [], seqs: { player: 6 }, playerInput: PKG_TEXT, playerAction: action }],
    });
    const card = walk(stream).find((n) => n.className === "player-card");
    assert.ok(card);
    assert.deepEqual(sectionTexts(card!, "动作"), ["攻击 → C1001、C1002 · 林凡 攻击了 林雾、周砚"]);
  });

  it("角色卡显示 decision 与 card.action 摘要；不再有独立动作卡", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [
        {
          turn: 6,
          characters: [
            { cid: "C1001", seq: 6, decision: { action: "出手", inner: "戒备" }, action },
          ],
          seqs: {},
        },
      ],
    });
    const cards = walk(stream).filter((n) => n.className === "agent-card");
    assert.equal(cards.length, 1, "角色决策卡只有一张");
    assert.deepEqual(sectionTexts(cards[0]!, "动作"), ["攻击 → C1001、C1002 · 林凡 攻击了 林雾、周砚"]);
    assert.equal(walk(stream).some((n) => n.className === "agent-panel panel-action"), false);
  });

  it("无 action 的轮不渲染动作摘要节", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory({
      mode: "full",
      turns: [{ turn: 3, characters: [], seqs: { player: 3 }, playerInput: PKG_TEXT }],
    });
    const card = walk(stream).find((n) => n.className === "player-card");
    assert.deepEqual(sectionTexts(card!, "动作"), []);
  });
});
// ---------------------------------------------------------------------------
// 过程卡折叠（角色决策 / GM 裁决 / 技能）与精简阅读模式
// ---------------------------------------------------------------------------

/** 流区卡片查询（data-kind + data-seq 寻址）。 */
function cardOf(stream: FakeEl, kind: string, seq: number): FakeEl {
  const card = stream.querySelector(`[data-kind="${kind}"][data-seq="${seq}"]`);
  assert.ok(card, `未找到 ${kind} #${seq} 卡`);
  return card!;
}

/** 卡片正文区（.panel-body）。 */
function bodyOfCard(card: FakeEl): FakeEl {
  const body = walk(card).find((n) => n.classList.contains("panel-body"));
  assert.ok(body, "卡片应有 .panel-body");
  return body!;
}

/** 卡片折叠钮（.panel-fold-btn）。 */
function foldBtnOf(card: FakeEl): FakeEl {
  const btn = walk(card).find((n) => n.classList.contains("panel-fold-btn"));
  assert.ok(btn, "过程卡应有 .panel-fold-btn");
  return btn!;
}

/** 卡片头摘要文本（.panel-summary）。 */
function summaryOf(card: FakeEl): string {
  const summary = walk(card).find((n) => n.classList.contains("panel-summary"));
  assert.ok(summary, "过程卡应有 .panel-summary");
  return summary!.textContent;
}

/** 一轮同时含玩家 / 角色 / GM / 正文 / 突发卡的完整历史。 */
const FOLD_HISTORY = {
  mode: "full",
  turns: [
    {
      turn: 1,
      playerInput: "推门而入",
      seqs: { player: 1, gm: 4, prose: 5 },
      characters: [
        { cid: "C1001", seq: 2, decision: { dialogue: "谁在外面？", action: "抬头", inner: "警惕" } },
      ],
      adjudication: { events: [{ text: "门被推开", location: "灯塔" }], narrativity: "high" },
      prose: "夜色很深。",
      incidents: [{ seq: 6, text: "海风骤起", location: "灯塔", malignant: false, severity: 1 }],
    },
  ],
};

describe("play-stream 过程卡折叠（默认展开 + 精简模式）", () => {
  it("默认展开过程：getCompactMode=false，过程卡不折叠、正文可见、摘要可读", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory(FOLD_HISTORY);

    assert.equal(view.getCompactMode(), false);
    const character = cardOf(stream, "character", 2);
    assert.equal(character.classList.contains("is-collapsed"), false);
    assert.equal(bodyOfCard(character).hidden, false);
    assert.equal(foldBtnOf(character).getAttribute("aria-expanded"), "true");
    assert.match(summaryOf(character), /谁在外面？/, "摘要取台词");

    const gm = cardOf(stream, "gm", 4);
    assert.equal(gm.classList.contains("is-collapsed"), false);
    assert.equal(summaryOf(gm), "门被推开（@灯塔）", "GM 摘要取事件文本");
  });

  it("setCompactMode(true)：角色/GM 折叠，正文卡/玩家卡/突发卡保持展开", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory(FOLD_HISTORY);

    view.setCompactMode(true);
    assert.equal(view.getCompactMode(), true);

    for (const [kind, seq] of [["character", 2], ["gm", 4]] as const) {
      const card = cardOf(stream, kind, seq);
      assert.equal(card.classList.contains("is-collapsed"), true, `${kind} 应折叠`);
      assert.equal(bodyOfCard(card).hidden, true);
      assert.equal(foldBtnOf(card).getAttribute("aria-expanded"), "false");
    }

    const prose = cardOf(stream, "prose", 5);
    assert.equal(prose.classList.contains("is-collapsed"), false, "正文卡永不折叠");
    assert.equal(bodyOfCard(prose).hidden, false);
    assert.equal(walk(prose).some((n) => n.classList.contains("panel-fold-btn")), false);

    const player = cardOf(stream, "player", 1);
    assert.equal(player.classList.contains("is-collapsed"), false, "玩家卡永不折叠");
    assert.equal(player.classList.contains("panel-fold-btn"), false);

    const incident = cardOf(stream, "incident", 6);
    assert.equal(incident.classList.contains("is-collapsed"), false, "突发卡永不折叠");
    assert.equal(walk(incident).some((n) => n.classList.contains("panel-fold-btn")), false);

    view.setCompactMode(false);
    assert.equal(cardOf(stream, "character", 2).classList.contains("is-collapsed"), false, "切回默认即展开");
  });

  it("单卡点击 .panel-fold-btn 原地切换展开/收起，且不影响其它过程卡", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory(FOLD_HISTORY);
    view.setCompactMode(true);

    const character = cardOf(stream, "character", 2);
    foldBtnOf(character).onclick!({});
    assert.equal(character.classList.contains("is-collapsed"), false, "单卡手动展开");
    assert.equal(bodyOfCard(character).hidden, false);
    assert.equal(foldBtnOf(character).getAttribute("aria-expanded"), "true");
    assert.equal(cardOf(stream, "gm", 4).classList.contains("is-collapsed"), true, "其它卡不受影响");

    foldBtnOf(character).onclick!({});
    assert.equal(character.classList.contains("is-collapsed"), true, "再点收起");
    assert.equal(bodyOfCard(character).hidden, true);
  });

  it("手动覆盖随 setCompactMode 清空（以新模式为基准重排）", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    view.renderHistory(FOLD_HISTORY);
    view.setCompactMode(true);
    foldBtnOf(cardOf(stream, "character", 2)).onclick!({}); // 手动展开

    view.setCompactMode(true); // 同值重设：覆盖清空 → 回到折叠
    assert.equal(cardOf(stream, "character", 2).classList.contains("is-collapsed"), true);
  });

  it("initialCompact=true：历史过程卡默认折叠（构造参数生效）", () => {
    const { view } = makeStream({ initialCompact: true });
    const stream = view.mount() as FakeEl;
    view.renderHistory(FOLD_HISTORY);
    assert.equal(view.getCompactMode(), true);
    assert.equal(cardOf(stream, "character", 2).classList.contains("is-collapsed"), true);
    assert.equal(cardOf(stream, "gm", 4).classList.contains("is-collapsed"), true);
    assert.equal(cardOf(stream, "prose", 5).classList.contains("is-collapsed"), false);
  });
});

describe("play-stream 流式进行中恒展开 + 思考链折叠胶囊", () => {
  it("精简模式下流式卡保持展开，agent_end 后自动折叠为单行过程胶囊", () => {
    (globalThis as any).document = fakeDocument();
    try {
      const { view } = makeStream({ initialCompact: true });
      const stream = view.mount() as FakeEl;

      view.onStreaming({ type: "agent_start", agent: "character:C1001", title: "决策", turn: 3 });
      const card = cardOf(stream, "character", 3);
      assert.equal(card.classList.contains("is-streaming"), true);
      assert.equal(card.classList.contains("is-collapsed"), false, "流式在途恒展开");
      assert.equal(bodyOfCard(card).hidden, false);
      assert.equal(summaryOf(card), "生成中…");

      view.onStreaming({ type: "decision", agent: "character:C1001", turn: 3, pkg: { dialogue: "走吧。" } });
      view.onStreaming({ type: "agent_end", agent: "character:C1001" });

      assert.equal(card.classList.contains("is-streaming"), false);
      assert.equal(card.classList.contains("is-collapsed"), true, "结束后按精简模式自动折叠");
      assert.equal(bodyOfCard(card).hidden, true);
      assert.match(summaryOf(card), /走吧。/, "折叠后摘要仍可读核心信息");
    } finally {
      delete (globalThis as any).document;
    }
  });

  it("思考链挂 <details class=reasoning-box> 且默认收起；点开才铺开思维链", () => {
    (globalThis as any).document = fakeDocument();
    try {
      const { view } = makeStream();
      const stream = view.mount() as FakeEl;
      view.onStreaming({ type: "agent_start", agent: "gm", title: "裁决", turn: 2 });

      const card = cardOf(stream, "gm", 2);
      const details = walk(card).find((n) => n.tag === "details" && n.classList.contains("reasoning-box"));
      assert.ok(details, "思考链应为 <details class=reasoning-box>");
      assert.equal(details!.open, false, "默认收起");
      assert.equal(details!.hidden, true, "尚无思维链不占位");

      view.onStreaming({ type: "reasoning", agent: "gm", text: "先判断事件" });
      assert.equal(details!.hidden, false);
      assert.equal(details!.open, false, "流式思维链不自动展开");
      assert.ok(
        walk(details!).some(
          (n) => n.tag === "summary" && n.classList.contains("reasoning-caption") && n.textContent === "思考过程",
        ),
      );
      assert.ok(
        walk(details!).some((n) => n.classList.contains("reasoning") && n.textContent === "先判断事件"),
      );
    } finally {
      delete (globalThis as any).document;
    }
  });
});

describe("play-stream 空会话白板欢迎舞台", () => {
  it("渲染居中标题/描述与快捷按钮；点击触发 onNewSession / onOpenSessions", () => {
    let started = 0;
    let browsed = 0;
    const { view } = makeStream({
      onNewSession: () => {
        started += 1;
      },
      onOpenSessions: () => {
        browsed += 1;
      },
    });
    const stream = view.mount() as FakeEl;

    assert.ok(walk(stream).some((n) => n.textContent === "开始一段新故事"));
    const actions = walk(stream).find((n) => n.classList.contains("play-empty-actions"));
    assert.ok(actions, "欢迎舞台应有 .play-empty-actions");

    const startBtn = walk(actions!).find((n) => n.tag === "button" && n.textContent === "开始新会话");
    assert.ok(startBtn);
    const browseBtn = walk(actions!).find((n) => n.tag === "button" && n.textContent === "查看历史会话");
    assert.ok(browseBtn);

    startBtn!.onclick!();
    assert.equal(started, 1);
    browseBtn!.onclick!();
    assert.equal(browsed, 1);
  });

  it("未注入快捷入口回调时不渲染按钮栏", () => {
    const { view } = makeStream();
    const stream = view.mount() as FakeEl;
    assert.equal(walk(stream).some((n) => n.classList.contains("play-empty-actions")), false);
    assert.ok(walk(stream).some((n) => n.textContent === "开始一段新故事"));
  });
});

describe("play-stream 旅途裁决与平和唤醒卡片", () => {
  it("GM 裁决卡渲染 travels 与 effectiveDurations（实际耗时）", () => {
    (globalThis as any).document = fakeDocument();
    try {
      const { view } = makeStream();
      const stream = view.mount() as FakeEl;
      view.renderHistory({
        mode: "structured",
        turns: [
          {
            turn: 1,
            playerInput: "出发前往北门。",
            characters: [],
            seqs: { player: 1, gm: 2 },
            adjudication: {
              events: [{ text: "众人启程", location: "南门" }],
              narrativity: "low",
              deltas: [],
              travels: [
                { cids: ["C0", "C1"], target_location_name: "北门" },
                { cids: ["C2"], target_location_id: "loc_camp" },
                { cids: ["C3"], target_x: 120, target_y: 80 },
              ],
              durations: [{ cid: "C0", span: { minutes: 10 } }],
            },
            effectiveDurations: [
              { cid: "C0", minutes: 45 },
              { cid: "C1", minutes: 45 },
            ],
            raws: {},
            incidents: [],
          },
        ],
      });

      const gmCard = walk(stream).find((n) => n.dataset.kind === "gm" && n.dataset.seq === "2");
      assert.ok(gmCard, "应渲染 GM 裁决卡");
      const travelTexts = sectionTexts(gmCard!, "旅途");
      assert.equal(travelTexts.length, 1);
      assert.match(travelTexts[0]!, /C0, C1 → 北门/);
      assert.match(travelTexts[0]!, /C2 → loc_camp/);
      assert.match(travelTexts[0]!, /C3 → \(120, 80\)/);

      const effTexts = sectionTexts(gmCard!, "实际耗时（地图测算）");
      assert.equal(effTexts.length, 1);
      assert.match(effTexts[0]!, /C0 → \+45 分钟/);
      assert.match(effTexts[0]!, /C1 → \+45 分钟/);
    } finally {
      delete (globalThis as any).document;
    }
  });

  it("peaceful: true 的突发卡渲染为旅途见闻与旅途平和唤醒", () => {
    (globalThis as any).document = fakeDocument();
    try {
      const { view } = makeStream();
      const stream = view.mount() as FakeEl;
      view.renderHistory({
        mode: "structured",
        turns: [
          {
            turn: 2,
            playerInput: null,
            characters: [],
            seqs: {},
            raws: {},
            incidents: [
              {
                seq: 5,
                text: "沿途遇见一片盛开的野花。",
                location: "林间小路",
                malignant: false,
                severity: 0,
                peaceful: true,
              },
            ],
          },
        ],
      });

      const incCard = walk(stream).find((n) => n.dataset.kind === "incident" && n.dataset.seq === "5");
      assert.ok(incCard, "应渲染平和唤醒卡片");
      assert.equal(incCard!.classList.contains("panel-incident--peaceful"), true);
      assert.ok(walk(incCard!).some((n) => n.className === "panel-title" && n.textContent === "旅途见闻"));
      assert.ok(walk(incCard!).some((n) => n.className === "card-meta" && n.textContent === "林间小路 · 旅途平和唤醒"));
    } finally {
      delete (globalThis as any).document;
    }
  });
});
