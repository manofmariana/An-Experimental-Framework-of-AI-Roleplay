/**
 * web/views/side-panel.js 单元测试（unit 层：零 IO）：
 * 只读侧栏——head 分段页签 + side-body（状态面板 / 事件面板）两子区；页签切换只换显示区与
 * 文本；状态页渲染结构树（世界/角色/timer 格式化）而非 JSON；视图不持有命令通道，
 * 页签点击不改 store；会话未建立时两区各自占位。
 * 事件视图双形态：默认时间线可读事件卡（序号/id/时间/标签/内容/已知者），切「JSON」展示
 * 完整事件数组；无会话/零事件显示空态提示。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSidePanel } from "../web/views/side-panel.js";
import { createStatusMode } from "../web/views/status-panel.js";
import type { StatusModeStorage } from "../web/views/status-panel.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖侧栏 + 状态面板用到的 DOM 面）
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
  hidden = false;
  disabled = false;
  open = false;
  title = "";
  scrollTop = 0;
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  private readonly attrs = new Map<string, string>();
  onclick: ((e?: any) => unknown) | null = null;
  private text = "";
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    this.children.push(...cs);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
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

function findByText(root: FakeEl, tag: string, text: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === tag && n.textContent === text);
  assert.ok(hit, `未找到 <${tag}>「${text}」`);
  return hit;
}

function memoryStorage(): StatusModeStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

const shell = (value: unknown, tags: string[] = []) => ({ value, tags });

function makeState() {
  return {
    runId: "000001",
    world: { time: { y: shell(1), m: shell(1), d: shell(1), h: shell(0), min: shell(0) } },
    characters: { C1001: { name: shell("林雾"), timer: shell(90), group: shell(1) } },
    events: [{ id: shell("evt_1"), content: shell("测试事件") }],
    status: { playerCid: "C1001", denied: [] },
  };
}

/** 编排：head 之后的 side-body。 */
function bodyOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return panel.root.children[1]!;
}

/** 状态面板根（side-body 第一个子节点）与事件面板（第二个）。 */
function statusRootOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return bodyOf(panel).children[0]!;
}

function eventsPanelOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return bodyOf(panel).children[1]!;
}

/** 状态面板内容树（工具条之后的第二个子节点）。 */
function statusTreeOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return statusRootOf(panel).children[1]!;
}

/** 事件面板内的三件：工具条 / 时间线 / 原始 JSON。 */
function eventsListOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return eventsPanelOf(panel).children[1]!;
}

function eventsRawOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return eventsPanelOf(panel).children[2]!;
}

describe("只读侧栏（状态 / 事件）", () => {
  it("默认事件视图；切状态渲染结构树（世界/角色/timer 格式化）而非 JSON；再切回事件", () => {
    const state = makeState();
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });
    const statusRoot = statusRootOf(panel);

    assert.match(eventsListOf(panel).textContent, /evt_1/);
    assert.equal(statusRoot.style.display, "none", "默认事件视图：状态面板隐藏");

    findByText(panel.root, "button", "状态").onclick!();
    assert.equal(statusRoot.style.display, "");
    assert.equal(eventsPanelOf(panel).style.display, "none");
    const treeText = statusTreeOf(panel).textContent;
    assert.match(treeText, /世界/);
    assert.match(treeText, /C1001 · 林雾/);
    assert.match(treeText, /0年1月1日 01:30/, "timer 结构化显示");
    assert.doesNotMatch(treeText, /"C1001"/, "不再是整段 JSON");
    assert.ok(findByText(panel.root, "button", "拟真"));
    assert.ok(findByText(panel.root, "button", "全知"));

    findByText(panel.root, "button", "事件").onclick!();
    assert.match(eventsListOf(panel).textContent, /evt_1/);
    assert.equal(panel.view(), "events");
  });

  it("页签为分段控件项：head 带 role=tablist，选中态同步 active / is-active / aria-selected", () => {
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => makeState(), statusMode });
    assert.equal(panel.head.classList.contains("of-segmented"), true);
    assert.equal(panel.head.classList.contains("side-tabs"), true);
    assert.equal(panel.head.getAttribute("role"), "tablist");

    const tabs = (panel.head.children as FakeEl[]).filter((node) => node.classList.contains("side-tab"));
    assert.equal(tabs.length, 2);
    const [stateTab, eventsTab] = tabs as [FakeEl, FakeEl];
    assert.equal(stateTab.textContent, "状态");
    assert.equal(eventsTab.textContent, "事件");
    for (const tab of tabs) assert.equal(tab.classList.contains("of-segmented__item"), true);

    assert.equal(stateTab.classList.contains("active"), false);
    assert.equal(eventsTab.classList.contains("active"), true, "默认事件页");

    stateTab.onclick!();
    assert.equal(stateTab.classList.contains("active"), true);
    assert.equal(stateTab.classList.contains("is-active"), true);
    assert.equal(stateTab.getAttribute("aria-selected"), "true");
    assert.equal(eventsTab.getAttribute("aria-selected"), "false");
  });

  it("会话未建立 → 事件区与状态树各自占位；store 就绪后 render() 刷新", () => {
    const state: any = { runId: null, world: null, characters: {}, status: null, events: [] };
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });
    assert.equal(eventsListOf(panel).textContent, "（数据未到——等待服务端推送）");
    assert.equal(eventsRawOf(panel).textContent, "（数据未到——等待服务端推送）");
    assert.match(statusTreeOf(panel).textContent, /数据未到/);

    findByText(panel.root, "button", "状态").onclick!();
    assert.match(statusTreeOf(panel).textContent, /数据未到/);

    state.runId = "000002";
    state.events = [{ id: shell("evt_2") }];
    state.world = { hp: shell(10) };
    state.status = { playerCid: null, denied: [] };
    panel.render();
    const treeText = statusTreeOf(panel).textContent;
    assert.equal(treeText.includes("数据未到"), false);
    assert.match(treeText, /世界/);

    findByText(panel.root, "button", "事件").onclick!();
    assert.match(eventsListOf(panel).textContent, /evt_2/);
  });

  it("只读：页签点击不改 store，视图不暴露命令/发送端口", () => {
    const state = makeState();
    const before = JSON.stringify(state);
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });
    findByText(panel.root, "button", "状态").onclick!();
    findByText(panel.root, "button", "事件").onclick!();
    assert.equal(JSON.stringify(state), before);
    assert.equal(statusMode.get(), "realistic", "切页不改视角偏好");
    for (const key of ["send", "sendCommand", "sendCmd", "command"]) assert.equal(key in panel, false);
  });
});

describe("只读侧栏：事件时间线 / 原始 JSON 双视图", () => {
  function eventState() {
    return {
      ...makeState(),
      events: [
        {
          id: shell("evt_1"),
          t: shell(42),
          kind: shell("dialogue", ["公开", "对话"]),
          content: shell("林雾在门口停下脚步"),
        },
        {
          id: shell("evt_2"),
          content: shell("玩家推门而入"),
          known_by: shell(["C0", "C1001"]),
        },
      ],
    };
  }

  it("默认时间线：逐条可读事件卡（序号/id/时间/标签/内容/已知者）", () => {
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => eventState(), statusMode });
    assert.equal(panel.eventsMode(), "list");

    const cards = walk(eventsListOf(panel)).filter((node) => node.classList.contains("event-card"));
    assert.equal(cards.length, 2);

    const first = cards[0]!;
    assert.ok(walk(first).some((n) => n.classList.contains("event-seq") && n.textContent === "#1"));
    assert.ok(walk(first).some((n) => n.classList.contains("event-id") && n.textContent === "evt_1"));
    assert.ok(walk(first).some((n) => n.classList.contains("event-time") && n.textContent === "T42"));
    assert.deepEqual(
      walk(first)
        .filter((n) => n.classList.contains("event-tag"))
        .map((n) => n.textContent),
      ["公开", "对话"],
    );
    assert.ok(walk(first).some((n) => n.textContent.includes("林雾在门口停下脚步")));

    const second = cards[1]!;
    assert.ok(walk(second).some((n) => n.classList.contains("event-card-known") && n.textContent === "已知者：C0、C1001"));

    // 顶部计数徽章与工具条切换钮
    assert.ok(walk(eventsPanelOf(panel)).some((n) => n.classList.contains("side-events-count") && n.textContent === "共 2 条事件"));
    assert.ok(findByText(panel.root, "button", "时间线"));
    assert.ok(findByText(panel.root, "button", "JSON"));
    assert.equal(eventsListOf(panel).style.display, "");
    assert.equal(eventsRawOf(panel).style.display, "none");
  });

  it("切 raw 展示完整格式化 JSON；切回时间线恢复事件卡", () => {
    const state = eventState();
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });

    findByText(panel.root, "button", "JSON").onclick!();
    assert.equal(panel.eventsMode(), "raw");
    assert.equal(eventsRawOf(panel).textContent, JSON.stringify(state.events, null, 2));
    assert.equal(eventsRawOf(panel).style.display, "");
    assert.equal(eventsListOf(panel).style.display, "none");
    // 形态按钮选中态同步
    assert.equal(findByText(panel.root, "button", "JSON").classList.contains("active"), true);
    assert.equal(findByText(panel.root, "button", "时间线").classList.contains("active"), false);

    findByText(panel.root, "button", "时间线").onclick!();
    assert.equal(panel.eventsMode(), "list");
    assert.equal(eventsRawOf(panel).style.display, "none");
    assert.equal(eventsListOf(panel).style.display, "");
    assert.ok(walk(eventsListOf(panel)).some((n) => n.classList.contains("event-card")));
  });

  it("无会话/零事件：事件区显示清晰空态提示", () => {
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const emptySession = createSidePanel({
      el: fakeEl,
      getState: () => ({ ...makeState(), runId: null, events: [] }),
      statusMode,
    });
    assert.ok(
      walk(eventsListOf(emptySession)).some(
        (n) => n.classList.contains("side-events-empty") && n.textContent === "（数据未到——等待服务端推送）",
      ),
    );

    const noEvents = createSidePanel({
      el: fakeEl,
      getState: () => ({ ...makeState(), events: [] }),
      statusMode: createStatusMode({ storage: memoryStorage() }),
    });
    assert.ok(
      walk(eventsListOf(noEvents)).some(
        (n) => n.classList.contains("side-events-empty") && n.textContent === "（本会话还没有事件）",
      ),
    );
    assert.ok(walk(eventsPanelOf(noEvents)).some((n) => n.classList.contains("side-events-count") && n.textContent === "共 0 条事件"));
  });

  it("裸值事件容错：非末端外壳的事件字段照常读出", () => {
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({
      el: fakeEl,
      getState: () => ({ ...makeState(), events: [{ id: "evt_raw", content: "裸值内容" }] }),
      statusMode,
    });
    assert.ok(walk(eventsListOf(panel)).some((n) => n.textContent === "evt_raw"));
    assert.ok(walk(eventsListOf(panel)).some((n) => n.textContent === "裸值内容"));
  });
});

describe("只读侧栏：初始页签与抽屉关闭钮", () => {
  it("initialView=state：默认状态页；事件区隐藏", () => {
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({
      el: fakeEl,
      getState: () => makeState(),
      statusMode,
      initialView: "state",
    });
    assert.equal(panel.view(), "state");
    assert.equal(statusRootOf(panel).style.display, "");
    assert.equal(eventsPanelOf(panel).style.display, "none");
  });

  it("注入 onClose 时 head 尾端渲染关闭钮并回调；未注入则不渲染", () => {
    let closes = 0;
    const withClose = createSidePanel({
      el: fakeEl,
      getState: () => makeState(),
      statusMode: createStatusMode({ storage: memoryStorage() }),
      onClose: () => {
        closes += 1;
      },
    });
    const closeBtn = (withClose.head.children as FakeEl[]).find((node) => node.classList.contains("side-close-btn"));
    assert.ok(closeBtn, "应渲染 .side-close-btn");
    assert.equal(closeBtn!.getAttribute("aria-label"), "关闭侧栏");
    closeBtn!.onclick!();
    assert.equal(closes, 1);

    const withoutClose = createSidePanel({
      el: fakeEl,
      getState: () => makeState(),
      statusMode: createStatusMode({ storage: memoryStorage() }),
    });
    assert.equal(
      (withoutClose.head.children as FakeEl[]).some((node) => node.classList.contains("side-close-btn")),
      false,
    );
  });
});

describe("只读侧栏：状态栏模板透传", () => {
  it("getTemplate 的 side 部件替换兜底树；onEditTemplate 的「模板」按钮出现在状态工具条", () => {
    const state = makeState();
    const statusMode = createStatusMode({ storage: memoryStorage() });
    let edits = 0;
    const panel = createSidePanel({
      el: fakeEl,
      getState: () => state,
      statusMode,
      getTemplate: () => ({ zones: { side: [{ part: "text", text: "模板侧栏" }], bottom: [] } }),
      onEditTemplate: () => {
        edits += 1;
      },
    });
    findByText(panel.root, "button", "状态").onclick!();
    assert.ok(findByText(panel.root, "p", "模板侧栏"));
    assert.equal(statusTreeOf(panel).style.display, "none", "模板有部件时隐藏兜底树");
    assert.equal(statusTreeOf(panel).textContent.includes("世界"), false);

    findByText(panel.root, "button", "模板").onclick!();
    assert.equal(edits, 1);
  });
});
