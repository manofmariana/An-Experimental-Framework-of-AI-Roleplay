/**
 * 游玩页布局与状态单元测试（unit 层：严格零 IO、零网络、无 jsdom）。
 *
 * 极简 fake element 桩覆盖本次布局升级涉及的全部 view：
 * - 顶部状态横幅的八级优先级派生与流区空态判定；
 * - 流区空态挂载/摘除、流式卡片进行中标记与技能卡；
 * - 只读侧栏默认状态页、页签 active 与 aria-selected 联动、抽屉关闭钮；
 * - 游玩页侧栏状态工具条：右下角拟真/全知分段胶囊，不渲染来源徽记与模板入口；
 * - 动作面板折叠摘要随动作数与选中名变化；
 * - 升级加点 modal 的统一弹窗骨架、Esc/取消/确认幂等关闭与会话注册注销。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlayStream } from "../web/views/play-stream.js";
import { derivePlayBanner, derivePlayerDeathState, isPlayEmpty } from "../web/views/play-status-model.js";
import { createSidePanel } from "../web/views/side-panel.js";
import { createStatusMode, createStatusPanel } from "../web/views/status-panel.js";
// 这两个视图模块只随本测试首次被消费，运行时行为以 .js 为准
// @ts-expect-error 视图模块无类型声明文件（浏览器 JS 模块）
import { createActionsPanel } from "../web/views/actions-panel.js";
// @ts-expect-error 视图模块无类型声明文件（浏览器 JS 模块）
import { openUpgradePanel } from "../web/views/upgrade-panel.js";
import { createPlayInput } from "../web/views/play-input.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM：只实现被这些 view 触碰到的面
// ---------------------------------------------------------------------------

type Listener = (event: any) => void;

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
  id = "";
  hidden = false;
  disabled = false;
  checked = false;
  readOnly = false;
  open = false;
  type = "";
  value = "";
  title = "";
  rows = 0;
  min = "";
  step = "";
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((event?: any) => unknown) | null = null;
  oninput: ((event?: any) => unknown) | null = null;
  onchange: ((event?: any) => unknown) | null = null;
  onkeydown: ((event?: any) => unknown) | null = null;
  private text = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.children.length = 0;
    this.text = value;
  }

  appendChild(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeEl[]): void {
    for (const node of nodes) node.parent = this;
    this.children.push(...nodes);
  }
  insertBefore(node: FakeEl, reference: FakeEl | null): FakeEl {
    const index = reference === null ? -1 : this.children.indexOf(reference);
    node.parent = this;
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
    return node;
  }
  remove(): void {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parent = null;
  }
  replaceWith(node: FakeEl): void {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index < 0) return;
    node.parent = parent;
    parent.children[index] = node;
    this.parent = null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== fn),
    );
  }
  /** 触发已注册监听（模拟用户滚动 / 键盘事件）。 */
  trigger(type: string, event: any = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  focus(): void {}
  querySelectorAll(): FakeEl[] {
    return [];
  }
  querySelector(): FakeEl | null {
    return null;
  }
}

/** 文档级桩：createElement/createTextNode 与 keydown 监听表。 */
class FakeDoc {
  readonly body = new FakeEl("body");
  activeElement: FakeEl | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }
  createTextNode(text: string): FakeEl {
    const node = new FakeEl("#text");
    node.textContent = text;
    return node;
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== fn),
    );
  }
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  dispatch(type: string, event: any): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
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

function hasClass(node: FakeEl, className: string): boolean {
  return node.className.split(/\s+/).includes(className);
}

function findAll(root: FakeEl, className: string): FakeEl[] {
  return walk(root).filter((node) => hasClass(node, className));
}

/** 角色/世界树末端外壳（wire = 单树，末端 {value, tags}）。 */
const shell = (value: unknown) => ({ value, tags: [] });

function memoryStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

/** 会话 store 快照（默认就绪：已连接 + 玩家回合）。 */
function makeState(overrides: Record<string, any> = {}): any {
  return {
    connection: "open",
    runId: "run-1",
    streaming: null,
    history: null,
    pipeline: {
      phase: "await_player",
      interrupted: false,
      pending_incident: false,
      pendingInvitation: null,
      seq: 0,
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 顶部状态横幅与流区空态判定
// ---------------------------------------------------------------------------

describe("derivePlayBanner：八级优先级", () => {
  it("断线最高：即使有流式与中断，也返回断线重连态", () => {
    const banner = derivePlayBanner(
      makeState({
        connection: "closed",
        streaming: { activationId: "a", title: "正文" },
        pipeline: { phase: "await_player", interrupted: true, pending_incident: true, pendingInvitation: null },
      }),
    );
    assert.ok(banner);
    assert.equal(banner!.kind, "disconnected");
    assert.equal(banner!.tone, "error");
    assert.match(banner!.message, /断开/);
  });

  it("连接中：断线之下的第二级", () => {
    const banner = derivePlayBanner(makeState({ connection: "connecting", runId: null }));
    assert.equal(banner?.kind, "connecting");
    assert.equal(banner?.tone, "warning");
  });

  it("无会话：直接返回 null（横幅隐藏）", () => {
    assert.equal(derivePlayBanner(makeState({ runId: null })), null);
    assert.equal(derivePlayBanner(null), null);
    assert.equal(derivePlayBanner(undefined), null);
  });

  it("流式在途：自定义标题与默认标题两种文案，且压过中断/突发事件", () => {
    const titled = derivePlayBanner(
      makeState({
        streaming: { activationId: "a", title: "正文" },
        pipeline: { phase: "await_player", interrupted: true, pending_incident: true, pendingInvitation: null },
      }),
    );
    assert.equal(titled?.kind, "streaming");
    assert.equal(titled?.tone, "info");
    assert.equal(titled?.message, "正在生成：正文");

    const untitled = derivePlayBanner(makeState({ streaming: { activationId: "a", title: "" } }));
    assert.equal(untitled?.message, "正在生成回复…");
    const emptyStreaming = derivePlayBanner(makeState({ streaming: { activationId: "a" } }));
    assert.equal(emptyStreaming?.message, "正在生成回复…");
  });

  it("中断：流式槽清空后的第三级", () => {
    const banner = derivePlayBanner(
      makeState({ pipeline: { phase: "await_player", interrupted: true, pending_incident: true } }),
    );
    assert.equal(banner?.kind, "interrupted");
    assert.equal(banner?.tone, "warning");
  });

  it("突发事件：中断之后的第四级", () => {
    const banner = derivePlayBanner(
      makeState({ pipeline: { phase: "await_gm", interrupted: false, pending_incident: true } }),
    );
    assert.equal(banner?.kind, "incident");
    assert.equal(banner?.tone, "warning");
  });

  it("世界推进暂停（非玩家回合）：第五级", () => {
    const banner = derivePlayBanner(makeState({ pipeline: { phase: "await_character" } }));
    assert.equal(banner?.kind, "pending");
    assert.equal(banner?.tone, "info");
  });

  it("持续状态结算过渡态（await_status）：中性信息横幅且受高优先级状态覆盖", () => {
    const banner = derivePlayBanner(makeState({ pipeline: { phase: "await_status" } }));
    assert.deepEqual(banner, {
      kind: "await_status",
      tone: "info",
      message: "正在结算持续状态…",
    });

    const interruptedWins = derivePlayBanner(
      makeState({ pipeline: { phase: "await_status", interrupted: true } }),
    );
    assert.equal(interruptedWins?.kind, "interrupted");

    const incidentWins = derivePlayBanner(
      makeState({ pipeline: { phase: "await_status", pending_incident: true } }),
    );
    assert.equal(incidentWins?.kind, "incident");
  });

  it("待答邀请：唤醒用统一提示，联系邀请补邀请人与工具", () => {
    const wake = derivePlayBanner(
      makeState({ pipeline: { phase: "await_player", pendingInvitation: { kind: "wake" } } }),
    );
    assert.equal(wake?.kind, "invitation");
    assert.match(wake!.message, /唤醒请求/);

    const contact = derivePlayBanner(
      makeState({
        pipeline: { phase: "await_player", pendingInvitation: { kind: "contact", inviter: "C9", tool: "phone" } },
      }),
    );
    assert.equal(contact?.kind, "invitation");
    assert.match(contact!.message, /邀请人 C9/);
    assert.match(contact!.message, /工具「phone」/);

    const bareContact = derivePlayBanner(
      makeState({ pipeline: { phase: "await_player", pendingInvitation: { kind: "contact" } } }),
    );
    assert.match(bareContact!.message, /远程邀请/);
  });

  it("就绪：玩家回合且无待答请求 → null", () => {
    assert.equal(derivePlayBanner(makeState()), null);
  });

  it("主控阵亡（停机 / 旁观）：优先级低于流式、中断与突发事件，高于非玩家回合与邀请", () => {
    const halted = derivePlayBanner(
      makeState({
        pipeline: { phase: "player_dead", playerAlive: false, pendingInvitation: { kind: "wake" } },
      }),
    );
    assert.equal(halted?.kind, "player_dead");
    assert.equal(halted?.tone, "error");
    assert.match(halted!.message, /世界推进已停止/);

    const spectate = derivePlayBanner(
      makeState({
        pipeline: { phase: "await_character", playerAlive: false, pendingInvitation: { kind: "wake" } },
      }),
    );
    assert.equal(spectate?.kind, "player_dead_spectate");
    assert.equal(spectate?.tone, "warning");
    assert.match(spectate!.message, /旁观模式/);

    const streamingWins = derivePlayBanner(
      makeState({
        streaming: { activationId: "a", title: "旁观正文" },
        pipeline: { phase: "player_dead", playerAlive: false },
      }),
    );
    assert.equal(streamingWins?.kind, "streaming");

    const interruptedWins = derivePlayBanner(
      makeState({
        pipeline: { phase: "player_dead", playerAlive: false, interrupted: true },
      }),
    );
    assert.equal(interruptedWins?.kind, "interrupted");

    const incidentWins = derivePlayBanner(
      makeState({
        pipeline: { phase: "await_gm", playerAlive: false, pending_incident: true },
      }),
    );
    assert.equal(incidentWins?.kind, "incident");
  });
});

describe("derivePlayerDeathState：主控死亡出口态", () => {
  it("空会话 / 存活态 / 停机终态 / 旁观模式与回溯 seq 边界", () => {
    assert.deepEqual(derivePlayerDeathState(null), {
      dead: false,
      halted: false,
      canSpectate: false,
      rollbackSeq: null,
    });
    assert.deepEqual(derivePlayerDeathState(makeState({ runId: null, pipeline: { phase: "player_dead", seq: 3 } })), {
      dead: false,
      halted: true,
      canSpectate: false,
      rollbackSeq: 2,
    });
    assert.deepEqual(derivePlayerDeathState(makeState({ pipeline: { phase: "await_player", seq: 4 } })), {
      dead: false,
      halted: false,
      canSpectate: false,
      rollbackSeq: 3,
    });
    assert.deepEqual(
      derivePlayerDeathState(makeState({ pipeline: { phase: "player_dead", playerAlive: false, seq: 5 } })),
      { dead: true, halted: true, canSpectate: false, rollbackSeq: 4 },
    );
    assert.deepEqual(
      derivePlayerDeathState(makeState({ pipeline: { phase: "await_character", playerAlive: false, seq: 1 } })),
      { dead: true, halted: false, canSpectate: true, rollbackSeq: null },
    );
    assert.deepEqual(
      derivePlayerDeathState(makeState({ pipeline: { phase: "await_gm", playerAlive: false, seq: 2 } })),
      { dead: true, halted: false, canSpectate: true, rollbackSeq: 1 },
    );
  });
});

describe("isPlayEmpty：空态边界", () => {
  it("无会话 / 无历史 / 零轮历史均为空", () => {
    assert.equal(isPlayEmpty(undefined), true);
    assert.equal(isPlayEmpty(null), true);
    assert.equal(isPlayEmpty({ runId: null }), true);
    assert.equal(isPlayEmpty({ runId: "run-1", history: null }), true);
    assert.equal(isPlayEmpty({ runId: "run-1", history: { turns: [] } }), true);
    assert.equal(isPlayEmpty({ runId: "run-1", history: { turns: "bad" } }), true);
  });

  it("非空历史不算空", () => {
    assert.equal(isPlayEmpty({ runId: "run-1", history: { turns: [{ turn: 1 }] } }), false);
  });

  it("流式在途一律不算空（即使无会话/零轮历史）", () => {
    assert.equal(isPlayEmpty({ runId: null, streaming: { activationId: "a" } }), false);
    assert.equal(
      isPlayEmpty({ runId: "run-1", streaming: { activationId: "a" }, history: { turns: [] } }),
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// 流区：空态 / 流式卡片 / 钉底回调
// ---------------------------------------------------------------------------

interface StreamOptions {
  state?: any;
  onScrollPinChange?: (pinned: boolean) => void;
}

function makeStream(options: StreamOptions = {}) {
  const doc = new FakeDoc();
  (globalThis as any).document = doc;
  const state = options.state ?? makeState({ history: null });
  const view = createPlayStream({
    el: fakeEl,
    api: async () => ({}),
    getState: () => state,
    sendCmd: () => {},
    sendCommand: async () => ({}),
    trackModal: (overlay: any) => () => overlay.remove?.(),
    confirm: () => true,
    ...(options.onScrollPinChange ? { onScrollPinChange: options.onScrollPinChange } : {}),
  });
  return { doc, view, streamEl: view.mount() as FakeEl };
}

describe("createPlayStream：空态与流式卡片", () => {
  it("挂载即显示空态；首条流式卡片自动摘除空态，agent_end 移除进行中标记", () => {
    const { view, streamEl } = makeStream();
    assert.equal(findAll(streamEl, "play-stream-empty").length, 1);

    view.onStreaming({ type: "agent_start", agent: "character:C1001", title: "决策", turn: 1 });
    assert.equal(findAll(streamEl, "play-stream-empty").length, 0);
    const card = findAll(streamEl, "agent-panel")[0];
    assert.ok(card);
    assert.ok(hasClass(card!, "panel-character"));
    assert.ok(hasClass(card!, "is-streaming"));

    view.onStreaming({ type: "agent_end", agent: "character:C1001" });
    assert.equal(hasClass(card!, "is-streaming"), false);
  });

  it("技能卡走 panel-skill 通道，同样带流式进行中标记", () => {
    const { view, streamEl } = makeStream();
    view.onStreaming({ type: "agent_start", agent: "skill:C1001:upgrade", title: "技能选择", turn: 2 });
    const skillCard = findAll(streamEl, "panel-skill")[0];
    assert.ok(skillCard);
    assert.ok(hasClass(skillCard!, "is-streaming"));
    view.onStreaming({ type: "agent_end", agent: "skill:C1001:upgrade" });
    assert.equal(hasClass(skillCard!, "is-streaming"), false);
  });

  it("非空历史自动移除空态；空历史重新挂回空态", () => {
    const { view, streamEl } = makeStream();
    assert.equal(findAll(streamEl, "play-stream-empty").length, 1);

    view.renderHistory({
      mode: "full",
      turns: [{ turn: 1, seqs: { player: 1 }, playerInput: "你好", characters: [] }],
    });
    assert.equal(findAll(streamEl, "play-stream-empty").length, 0);
    assert.equal(findAll(streamEl, "player-card").length, 1);

    view.clearStream();
    view.renderHistory({ mode: "full", turns: [] });
    assert.equal(findAll(streamEl, "play-stream-empty").length, 1);
  });

  it("onScrollPinChange 只在钉底状态真正翻转时回调", () => {
    const pinned: boolean[] = [];
    const { streamEl } = makeStream({ onScrollPinChange: (next) => pinned.push(next) });
    streamEl.scrollHeight = 1000;
    streamEl.clientHeight = 100;
    streamEl.scrollTop = 0;
    streamEl.trigger("scroll");
    assert.deepEqual(pinned, [false], "离底超过阈值即松钉，只回调一次");

    streamEl.trigger("scroll");
    assert.deepEqual(pinned, [false], "状态未变不重复回调");

    streamEl.scrollTop = 980;
    streamEl.trigger("scroll");
    assert.deepEqual(pinned, [false, true], "回到底部附近恢复钉底");

    streamEl.scrollTop = 0;
    streamEl.trigger("scroll");
    assert.deepEqual(pinned, [false, true, false]);
  });
});

// ---------------------------------------------------------------------------
// 只读侧栏：默认状态页、页签语义、抽屉关闭钮
// ---------------------------------------------------------------------------

const SIDEBAR_STATE = {
  runId: "run-1",
  world: { time: { clock: shell(0) } },
  characters: { C0: { name: shell("林凡"), isPlayer: shell(true) } },
  events: [{ id: shell("evt_1"), content: shell("测试事件") }],
  status: { playerCid: "C0", denied: [] },
};

function makeSidePanel(options: { onClose?: () => void } = {}) {
  return createSidePanel({
    el: fakeEl,
    getState: () => SIDEBAR_STATE,
    statusMode: createStatusMode({ storage: memoryStorage() }),
    initialView: "state",
    ...(options.onClose ? { onClose: options.onClose } : {}),
  });
}

describe("createSidePanel：默认状态页与抽屉关闭", () => {
  it("initialView=state：默认展示状态面板，事件区隐藏", () => {
    const panel = makeSidePanel();
    assert.equal(panel.view(), "state");
    const body = panel.root.children[1]!;
    assert.equal(body.children[0]!.style.display, "");
    assert.equal(body.children[1]!.style.display, "none");
  });

  it("页签 active 与 aria-selected 联动切换", () => {
    const panel = makeSidePanel();
    const tabs = panel.head.children.filter((node: FakeEl) => hasClass(node, "side-tab"));
    assert.equal(tabs.length, 2);
    const [stateTab, eventsTab] = tabs as [FakeEl, FakeEl];
    assert.equal(stateTab.textContent, "状态");
    assert.equal(eventsTab.textContent, "事件");
    assert.ok(hasClass(stateTab, "active"));
    assert.equal(stateTab.getAttribute("aria-selected"), "true");
    assert.equal(eventsTab.getAttribute("aria-selected"), "false");

    eventsTab.onclick!();
    assert.equal(panel.view(), "events");
    assert.equal(hasClass(eventsTab, "active"), true);
    assert.equal(hasClass(stateTab, "active"), false);
    assert.equal(eventsTab.getAttribute("aria-selected"), "true");
    assert.equal(stateTab.getAttribute("aria-selected"), "false");
    const body = panel.root.children[1]!;
    assert.equal(body.children[0]!.style.display, "none");
    assert.equal(body.children[1]!.style.display, "");
  });

  it("注入 onClose 时渲染关闭钮并回调；未注入则不渲染", () => {
    let closes = 0;
    const withClose = makeSidePanel({ onClose: () => (closes += 1) });
    const closeBtn = withClose.head.children.find((node: FakeEl) => hasClass(node, "side-close-btn"));
    assert.ok(closeBtn, "应渲染 .side-close-btn");
    assert.equal(closeBtn!.getAttribute("aria-label"), "关闭侧栏");
    closeBtn!.onclick!();
    assert.equal(closes, 1);

    const withoutClose = makeSidePanel();
    assert.equal(withoutClose.head.children.some((node: FakeEl) => hasClass(node, "side-close-btn")), false);
  });
});

// ---------------------------------------------------------------------------
// 游玩页侧栏状态工具条：右下角拟真/全知分段胶囊
// ---------------------------------------------------------------------------

function makeStatusPanel(state: any, template?: any) {
  const mode = createStatusMode({ storage: memoryStorage() });
  const panel = createStatusPanel({
    el: fakeEl,
    getState: () => state,
    mode,
    ...(template !== undefined ? { getTemplate: () => template } : {}),
  });
  return { panel, mode, root: panel.root as FakeEl };
}

describe("createStatusPanel：游玩页侧栏状态工具条", () => {
  /** 侧栏右下角的视角分段胶囊。 */
  function modeSegOf(root: FakeEl): FakeEl {
    const found = findAll(root, "status-mode-seg")[0];
    assert.ok(found, "侧栏应有 .status-mode-seg");
    return found!;
  }

  /** 胶囊内的两枚按钮（拟真 / 全知）。 */
  function modeButtonsOf(root: FakeEl): FakeEl[] {
    return findAll(modeSegOf(root), "of-segmented__item");
  }

  it("无会话：只有吸底分段胶囊，不渲染来源徽记与模板按钮", () => {
    const { root } = makeStatusPanel({ runId: null });
    assert.equal(findAll(root, "status-source-badge").length, 0);
    assert.equal(findAll(root, "status-mode-footer").length, 1);
    assert.equal(findAll(root, "status-mode-seg").length, 1);
    const seg = modeSegOf(root);
    assert.equal(hasClass(seg, "of-segmented"), true);
    assert.equal(hasClass(seg, "of-segmented--sm"), true);
    assert.equal(seg.style["--seg-count"], "2");
    assert.equal(seg.style["--seg-index"], "1", "无玩家角色：滑块停在全知");
    assert.equal(hasClass(seg.children[0]!, "of-segmented__thumb"), true);
    const [realistic, omniscient] = modeButtonsOf(root) as [FakeEl, FakeEl];
    assert.deepEqual([realistic.textContent, omniscient.textContent], ["拟真", "全知"]);
    assert.equal(realistic.disabled, true, "无玩家角色时拟真不可用");
    assert.equal(hasClass(omniscient, "is-active"), true);
    assert.equal(findAll(root, "status-hint")[0]!.hidden, false);
    const buttonTexts = walk(root)
      .filter((node) => node.tag === "button")
      .map((node) => node.textContent);
    assert.equal(buttonTexts.includes("模板"), false);
  });

  it("有会话：胶囊默认拟真，点击按钮切换并同步滑块序号", () => {
    const { root, mode } = makeStatusPanel(SIDEBAR_STATE);
    assert.equal(findAll(root, "status-source-badge").length, 0);
    const [realistic, omniscient] = modeButtonsOf(root) as [FakeEl, FakeEl];
    assert.equal(realistic.disabled, false);
    assert.equal(realistic.getAttribute("role"), "radio");
    assert.equal(mode.get(), "realistic");
    assert.equal(realistic.getAttribute("aria-checked"), "true");
    assert.equal(modeSegOf(root).style["--seg-index"], "0");

    omniscient.onclick!();
    assert.equal(mode.get(), "omniscient");
    assert.equal(omniscient.getAttribute("aria-checked"), "true");
    assert.equal(hasClass(omniscient, "is-active"), true);
    assert.equal(modeSegOf(root).style["--seg-index"], "1");

    realistic.onclick!();
    assert.equal(mode.get(), "realistic");
    assert.equal(realistic.getAttribute("aria-checked"), "true");
    assert.equal(modeSegOf(root).style["--seg-index"], "0");
  });

  it("有会话无模板：回退基线状态栏，胶囊仍在最底、无来源徽记与模板按钮", () => {
    const { root } = makeStatusPanel(SIDEBAR_STATE);
    const footer = findAll(root, "status-mode-footer")[0]!;
    assert.ok(footer, "侧栏应有 .status-mode-footer");
    assert.equal(root.children[root.children.length - 1], footer, "胶囊恒为侧栏最后一个子节点");
    assert.equal(hasClass(footer, "status-toolbar"), true);
    const buttonTexts = walk(root)
      .filter((node) => node.tag === "button")
      .map((node) => node.textContent);
    assert.equal(buttonTexts.includes("模板"), false);
    // CRPG 精简侧栏：世界时间条 + 紧凑角色名片，两者都是可点击的整块按钮
    const worldBar = findAll(root, "sb-world-bar");
    assert.equal(worldBar.length, 1);
    assert.equal(worldBar[0]!.tag, "button");
    assert.equal(findAll(worldBar[0]!, "sb-clock")[0]!.textContent, "第 1 天 00:00");
    const rosterCard = findAll(root, "sb-roster-card");
    assert.equal(rosterCard.length, 1);
    assert.equal(rosterCard[0]!.tag, "button");
    assert.ok(hasClass(rosterCard[0]!, "is-player"));
    assert.equal(hasClass(rosterCard[0]!, "sb-char-card"), false);
  });

  it("模板有可见部件：模板替换基线树，胶囊仍吸底在最后", () => {
    const { root, mode } = makeStatusPanel(SIDEBAR_STATE, {
      zones: { side: [{ part: "text", text: "HP" }], bottom: [] },
    });
    assert.equal(findAll(root, "status-source-badge").length, 0);
    const parts = findAll(root, "status-text");
    assert.equal(parts.length, 1);
    assert.equal(parts[0]!.textContent, "HP");
    assert.equal(findAll(root, "status-tree")[0]!.style.display, "none");
    const footer = findAll(root, "status-mode-footer")[0]!;
    assert.equal(root.children[root.children.length - 1], footer, "模板部件插在胶囊之前");
    const partsBox = findAll(root, "status-parts")[0]!;
    assert.ok(root.children.indexOf(partsBox) < root.children.indexOf(footer), "胶囊在部件之后");
    modeButtonsOf(root)[1]!.onclick!();
    assert.equal(mode.get(), "omniscient");
  });
});

// ---------------------------------------------------------------------------
// 动作面板折叠摘要
// ---------------------------------------------------------------------------

const ACTIONS_STATE = {
  runId: "run-1",
  streaming: null,
  characters: {
    C0: { name: shell("林凡"), isPlayer: shell(true) },
    C1: { name: shell("林雾"), isPlayer: shell(false) },
  },
  // 动作面板的目标候选与可用性都只读角色注入投影（characters 已不参与）
  actorView: {
    cid: "C0",
    channel: { active: false, channel: null, role: null, methods: [], canLeave: false },
    contact: { available: true, tools: [], reachableCids: [], publicCandidates: [] },
    confirm: { pending: null, publicCandidates: [] },
    wake: { candidates: [] },
    actions: {
      used: false,
      available: [],
      targetCandidates: [
        { cid: "C0", name: "林凡", isPlayer: true },
        { cid: "C1", name: "林雾", isPlayer: false },
      ],
    },
    upgrade: {
      enabled: false,
      canUpgrade: false,
      pendingLevels: 0,
      bonus: 0,
      level: { current: 1, upgraded: 1 },
      attributes: [],
    },
  },
  pipeline: { phase: "await_player", interrupted: false },
};

function makeActionsPanel() {
  const doc = new FakeDoc();
  (globalThis as any).document = doc;
  const view = createActionsPanel({
    el: fakeEl,
    getState: () => ACTIONS_STATE,
    getMarkers: () => [],
    onSelectionChange: () => {},
  });
  return { view, root: view.mount() as FakeEl };
}

function summaryOf(root: FakeEl): FakeEl {
  const summary = root.children.find((node) => node.tag === "summary");
  assert.ok(summary, "动作面板应有 summary");
  return summary!;
}

describe("createActionsPanel：折叠摘要", () => {
  it("载入中 / 有动作 / 已选动作三种摘要文案", () => {
    const { view, root } = makeActionsPanel();
    assert.equal(summaryOf(root).textContent, "动作");

    view.setActions([
      { name: "观察", description: "看四周", group: false },
      { name: "交谈", description: "搭话", group: false },
    ]);
    assert.equal(summaryOf(root).textContent, "动作（2）");

    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio" && !node.disabled);
    assert.ok(radio, "应渲染可选动作单选钮");
    radio!.checked = true;
    radio!.onchange!();
    assert.equal(summaryOf(root).textContent, "动作 · 已选：观察");
  });

  it("清除选择后摘要回到动作条数", () => {
    const { view, root } = makeActionsPanel();
    view.setActions([{ name: "观察", description: "看四周", group: false }]);
    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio" && !node.disabled);
    radio!.checked = true;
    radio!.onchange!();
    assert.equal(summaryOf(root).textContent, "动作 · 已选：观察");

    const clear = walk(root).find((node) => node.tag === "button" && node.textContent === "清除动作选择");
    assert.ok(clear);
    clear!.onclick!();
    assert.equal(summaryOf(root).textContent, "动作（1）");
  });
});

/** 嵌入 Composer 浮层的动作面板：无 details 外壳，标题栏 + 列表。 */
function makeEmbeddedActionsPanel(onSelectionChange: (selected: boolean) => void = () => {}) {
  const doc = new FakeDoc();
  (globalThis as any).document = doc;
  const view = createActionsPanel({
    el: fakeEl,
    getState: () => ACTIONS_STATE,
    getMarkers: () => [],
    onSelectionChange,
    embedded: true,
  });
  return { view, root: view.mount() as FakeEl };
}

describe("createActionsPanel：浮层内嵌形态", () => {
  it("根为 .actions-popover-content（无 details/summary），标题栏显示动作数与提示", () => {
    const { view, root } = makeEmbeddedActionsPanel();
    assert.equal(hasClass(root, "actions-popover-content"), true);
    assert.equal(hasClass(root, "actions-panel"), false);
    assert.equal(root.children.some((node) => node.tag === "summary"), false, "不嵌套 details 外壳");

    const title = findAll(root, "actions-popover-title")[0]!;
    const status = findAll(root, "actions-popover-status")[0]!;
    assert.equal(title.textContent, "动作");
    assert.match(status.textContent, /选择一条动作/);
    const head = findAll(root, "actions-popover-head")[0]!;
    const headRow = findAll(root, "actions-popover-head-row")[0]!;
    assert.equal(head.children[0], headRow, "标题行在说明行之上");
    assert.equal(headRow.children[0], title, "标题在左");
    assert.equal(findAll(root, "actions-popover-note")[0]!.textContent, "未选择");
    assert.equal(root.children[1], findAll(root, "actions-body")[0], "列表体在头部之后");

    view.setActions([
      { name: "观察", description: "看四周", group: false },
      { name: "交谈", description: "搭话", group: false },
    ]);
    assert.equal(title.textContent, "动作（2）");
  });

  it("getSelectedSummary：未选 null；未选目标提示补目标；目标齐全给「动作 → CID」", () => {
    const { view, root } = makeEmbeddedActionsPanel();
    view.setActions([
      { name: "重击", description: "用力一击", group: false },
      { name: "群攻", description: "范围攻击", group: true },
    ]);
    assert.equal(view.getSelectedSummary(), null);

    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio" && !node.disabled);
    assert.ok(radio);
    radio!.checked = true;
    radio!.onchange!();
    assert.deepEqual(view.getSelectedSummary(), {
      name: "重击",
      valid: false,
      text: "重击（请选择目标）",
    });

    const select = walk(root).find((node) => node.tag === "select");
    assert.ok(select, "group=false 渲染单选目标下拉");
    select!.value = "C1";
    select!.onchange!();
    assert.deepEqual(view.getSelectedSummary(), { name: "重击", valid: true, text: "重击 → C1" });
  });

  it("clearSelection 清空选中与目标、通知编排层 false，标题回到动作数", () => {
    const calls: boolean[] = [];
    const { view, root } = makeEmbeddedActionsPanel((selected) => calls.push(selected));
    view.setActions([{ name: "重击", description: "", group: false }]);

    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio" && !node.disabled);
    radio!.checked = true;
    radio!.onchange!();
    assert.deepEqual(calls, [true]);
    assert.equal(findAll(root, "actions-popover-clear")[0]!.textContent, "清除选择");
    assert.equal(findAll(root, "actions-popover-note").length, 0, "选中后右侧换成清除钮");

    const select = walk(root).find((node) => node.tag === "select");
    select!.value = "C1";
    select!.onchange!();
    assert.equal(view.getSelectedSummary()?.valid, true);

    view.clearSelection();
    assert.equal(view.getSelectedSummary(), null);
    assert.equal(view.hasSelection(), false);
    assert.equal(calls.at(-1), false);
    assert.equal(findAll(root, "actions-popover-title")[0]!.textContent, "动作（1）");
    assert.equal(findAll(root, "actions-popover-clear").length, 0);
    assert.equal(findAll(root, "actions-popover-note")[0]!.textContent, "未选择");
    assert.equal(walk(root).some((node) => node.tag === "button" && node.textContent === "清除动作选择"), false);
  });

  it("target_alive 过滤候选、死亡目标带（已死亡）尾注、切换动作与刷新自动剔除不匹配目标", () => {
    const doc = new FakeDoc();
    (globalThis as any).document = doc;
    const state: any = {
      ...ACTIONS_STATE,
      actorView: {
        ...ACTIONS_STATE.actorView,
        actions: {
          used: false,
          available: [],
          targetCandidates: [
            { cid: "C0", name: "林凡", isPlayer: true, alive: true },
            { cid: "C1", name: "林雾", isPlayer: false, alive: true },
            { cid: "C2", name: "周砚", isPlayer: false, alive: false },
          ],
        },
      },
    };
    const view = createActionsPanel({
      el: fakeEl,
      getState: () => state,
      getMarkers: () => [],
      onSelectionChange: () => {},
      embedded: true,
    });
    const root = view.mount() as FakeEl;
    view.setActions([
      { name: "察看", description: "任意生死", group: false, target_alive: "any" },
      { name: "交谈", description: "默认存活", group: false },
      { name: "验尸", description: "仅死亡", group: true, target_alive: "dead" },
    ]);

    const radios = walk(root).filter((node) => node.tag === "input" && node.type === "radio");
    assert.equal(radios.length, 3);

    // 1. 选「察看」(any)：含死亡目标，带（已死亡）尾注
    radios[0]!.checked = true;
    radios[0]!.onchange!();
    const selectAny = walk(root).find((node) => node.tag === "select")!;
    assert.deepEqual(
      selectAny.children.map((opt) => opt.textContent),
      ["— 选择目标 —", "林凡（你）", "林雾", "周砚（已死亡）"],
    );
    selectAny.value = "C2";
    selectAny.onchange!();
    assert.deepEqual(view.getMarker(), { type: "action", action: "察看", targetIds: ["C2"] });

    // 2. 切换到「交谈」(默认 alive)：剔除已选死亡目标，仅列存活候选
    const radios2 = walk(root).filter((node) => node.tag === "input" && node.type === "radio");
    radios2[1]!.checked = true;
    radios2[1]!.onchange!();
    assert.equal(view.getMarker(), null);
    assert.equal(view.getSelectedSummary()?.text, "交谈（请选择目标）");
    const selectAlive = walk(root).find((node) => node.tag === "select")!;
    assert.deepEqual(
      selectAlive.children.map((opt) => opt.textContent),
      ["— 选择目标 —", "林凡（你）", "林雾"],
    );
    selectAlive.value = "C1";
    selectAlive.onchange!();
    assert.deepEqual(view.getMarker(), { type: "action", action: "交谈", targetIds: ["C1"] });

    // 3. 候选状态变更刷新：C1 死亡后，不匹配当前「交谈」(alive) 的已选目标被自动剔除
    state.actorView.actions.targetCandidates[1].alive = false;
    view.refresh();
    assert.equal(view.getMarker(), null);

    // 4. 切到「验尸」(dead, group=true)：只列死亡候选并带（已死亡）尾注
    const radios3 = walk(root).filter((node) => node.tag === "input" && node.type === "radio");
    radios3[2]!.checked = true;
    radios3[2]!.onchange!();
    const targetLabels = findAll(root, "action-target").map((label) => label.textContent);
    assert.deepEqual(targetLabels, ["林雾（已死亡）", "周砚（已死亡）"]);
  });
});

// ---------------------------------------------------------------------------
// 动作面板：不占槽动作 / 无需目标 / 数据条目选择器
// ---------------------------------------------------------------------------

function makeActionsPanelWith(state: any, onSelectionChange: (selected: boolean) => void = () => {}) {
  const doc = new FakeDoc();
  (globalThis as any).document = doc;
  const view = createActionsPanel({
    el: fakeEl,
    getState: () => state,
    getMarkers: () => [],
    onSelectionChange,
    embedded: true,
  });
  const root = view.mount() as FakeEl;
  view.setActions(state.actorView.actions.available);
  return { view, root };
}

function makeActionsState(actions: any[], selectorCandidates: Record<string, any> = {}, used = false) {
  return {
    ...ACTIONS_STATE,
    actorView: {
      ...ACTIONS_STATE.actorView,
      actions: {
        used,
        available: actions,
        targetCandidates: ACTIONS_STATE.actorView.actions.targetCandidates,
        selectorCandidates,
      },
    },
  };
}

describe("createActionsPanel：不占槽动作", () => {
  it("已用过动作时耗槽动作禁用并标示原因，不占槽动作仍可选、面板整体可用", () => {
    const state = makeActionsState(
      [
        { name: "观察", description: "不占槽", group: false, consumes_action_slot: false },
        { name: "攻击", description: "耗槽", group: false },
      ],
      {},
      true,
    );
    const { view, root } = makeActionsPanelWith(state);
    assert.equal(findAll(root, "action-badge--free").length, 1);
    assert.equal(findAll(root, "action-badge--free")[0]!.textContent, "不占槽");

    const radios = walk(root).filter((node) => node.tag === "input" && node.type === "radio");
    assert.equal(radios.length, 2);
    assert.equal(radios[0]!.disabled, false, "不占槽动作仍可选");
    assert.equal(radios[1]!.disabled, true, "耗槽动作禁用");
    assert.ok(
      walk(root).some((node) => node.textContent.includes("本回合已用过耗槽动作")),
      "耗槽动作应标示原因",
    );
    const status = findAll(root, "actions-popover-status")[0]!;
    assert.equal(status.classList.contains("is-blocked"), false);
    assert.match(status.textContent, /不占槽/);

    radios[0]!.checked = true;
    radios[0]!.onchange!();
    assert.equal(view.getSelectedSummary()?.name, "观察");
  });

  it("所有可用动作都占槽且已用过动作时：面板整体禁用并显示已使用过动作", () => {
    const state = makeActionsState(
      [{ name: "攻击", description: "耗槽", group: false }],
      {},
      true,
    );
    const { root } = makeActionsPanelWith(state);
    const status = findAll(root, "actions-popover-status")[0]!;
    assert.equal(status.classList.contains("is-blocked"), true);
    assert.match(status.textContent, /已使用过动作/);
    const radios = walk(root).filter((node) => node.tag === "input" && node.type === "radio");
    assert.equal(radios[0]!.disabled, true);
  });
});

describe("createActionsPanel：无需目标（requires_target=false）", () => {
  it("不渲染目标控件，徽记「无目标」，marker 的 targetIds 为空数组", () => {
    const state = makeActionsState([
      { name: "调息", description: "无目标", group: false, requires_target: false },
    ]);
    const { view, root } = makeActionsPanelWith(state);
    assert.equal(findAll(root, "action-badge--no-target").length, 1);
    assert.equal(findAll(root, "action-badge--no-target")[0]!.textContent, "无目标");

    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio")!;
    radio.checked = true;
    radio.onchange!();
    assert.equal(findAll(root, "action-targets").length, 0, "不渲染目标选择控件");
    assert.equal(walk(root).some((node) => node.tag === "select"), false);
    assert.deepEqual(view.getMarker(), { type: "action", action: "调息", targetIds: [] });
    assert.deepEqual(view.getSelectedSummary(), { name: "调息", valid: true, text: "调息（无需目标）" });
  });
});

describe("createActionsPanel：数据条目选择器", () => {
  const SELECTOR_ACTION = {
    name: "施法",
    description: "选法术与目标条目",
    group: false,
    selectors: [
      { name: "spell", label: "法术", source: "spells[*]" },
      { name: "focus", label: "焦点", source: "focus[*]" },
    ],
  };

  function selectorState() {
    return makeActionsState([SELECTOR_ACTION], {
      施法: {
        spell: [
          { key: "fire", label: "火焰" },
          { key: "ice", label: "冰霜" },
        ],
        focus: [{ key: "f1", label: "焦点甲" }],
      },
    });
  }

  it("渲染带标签的下拉与占位项；选齐目标与选择器后 selections 进入 marker", () => {
    const state = selectorState();
    const { view, root } = makeActionsPanelWith(state);
    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio")!;
    radio.checked = true;
    radio.onchange!();

    let selectorSelects = findAll(root, "action-selector-select");
    assert.equal(selectorSelects.length, 2);
    assert.deepEqual(
      selectorSelects[0]!.children.map((node) => node.textContent),
      ["— 请选择 —", "火焰", "冰霜"],
    );
    assert.deepEqual(
      selectorSelects[1]!.children.map((node) => node.textContent),
      ["— 请选择 —", "焦点甲"],
    );
    const selectorLabels = findAll(root, "action-selector-label").map((node) => node.textContent);
    assert.deepEqual(selectorLabels, ["法术", "焦点"]);
    assert.equal(view.getMarker(), null, "目标与选择器未选齐时 marker 为 null");

    // 先选目标
    const targetSelect = walk(root).find(
      (node) => node.tag === "select" && !node.classList.contains("action-selector-select"),
    )!;
    targetSelect.value = "C1";
    targetSelect.onchange!();
    assert.equal(view.getMarker(), null);

    // 只选一个选择器仍不完整
    selectorSelects = findAll(root, "action-selector-select");
    selectorSelects[0]!.value = "fire";
    selectorSelects[0]!.onchange!();
    assert.equal(view.getMarker(), null);
    assert.match(findAll(root, "action-hint")[0]!.textContent, /焦点/);

    selectorSelects = findAll(root, "action-selector-select");
    selectorSelects[1]!.value = "f1";
    selectorSelects[1]!.onchange!();
    assert.deepEqual(view.getMarker(), {
      type: "action",
      action: "施法",
      targetIds: ["C1"],
      selections: { spell: "fire", focus: "f1" },
    });
    assert.equal(view.getSelectedSummary()?.valid, true);
  });

  it("候选刷新剔除失效 key，选中后重新可满足；候选为空显示无可用条目提示", () => {
    const state = selectorState();
    const { view, root } = makeActionsPanelWith(state);
    const radio = walk(root).find((node) => node.tag === "input" && node.type === "radio")!;
    radio.checked = true;
    radio.onchange!();
    const targetSelect = walk(root).find(
      (node) => node.tag === "select" && !node.classList.contains("action-selector-select"),
    )!;
    targetSelect.value = "C1";
    targetSelect.onchange!();
    let selectorSelects = findAll(root, "action-selector-select");
    selectorSelects[0]!.value = "fire";
    selectorSelects[0]!.onchange!();
    selectorSelects = findAll(root, "action-selector-select");
    selectorSelects[1]!.value = "f1";
    selectorSelects[1]!.onchange!();
    assert.deepEqual(view.getMarker()?.selections, { spell: "fire", focus: "f1" });

    // 法术候选只剩冰霜：已选 fire 失效，被剔除后 marker 回到 null
    state.actorView.actions.selectorCandidates.施法.spell = [{ key: "ice", label: "冰霜" }];
    view.refresh();
    assert.equal(view.getMarker(), null);
    const refreshed = findAll(root, "action-selector-select");
    assert.deepEqual(
      refreshed[0]!.children.map((node) => node.textContent),
      ["— 请选择 —", "冰霜"],
    );
    assert.equal(refreshed[0]!.value, "");
    refreshed[0]!.value = "ice";
    refreshed[0]!.onchange!();
    assert.deepEqual(view.getMarker(), {
      type: "action",
      action: "施法",
      targetIds: ["C1"],
      selections: { spell: "ice", focus: "f1" },
    });

    // 候选清空：不渲染下拉，显示「（无可用条目）」提示
    state.actorView.actions.selectorCandidates.施法.spell = [];
    view.refresh();
    assert.equal(findAll(root, "action-selector-select").length, 1);
    assert.equal(findAll(root, "action-selector-empty")[0]!.textContent, "（无可用条目）");
    assert.equal(view.getMarker(), null);
  });
});

// ---------------------------------------------------------------------------
// 升级加点 modal：统一弹窗骨架与幂等关闭
// ---------------------------------------------------------------------------

const UPGRADE_DATA = {
  bonus: 3,
  level: { current: 2, upgraded: 1 },
  attributes: [
    { target: "hp", label: "HP", value: 10, enabled: true },
    { target: "sta", label: "STA", value: 5, enabled: false, lockedReason: "条件未满足" },
  ],
};

interface UpgradeHarness {
  doc: FakeDoc;
  handle: any;
  body: FakeEl;
  state: { tracked: number; confirmed: { target: string; points: number }[][] };
}

function makeUpgradePanel(): UpgradeHarness {
  const doc = new FakeDoc();
  (globalThis as any).document = doc;
  const body = doc.body;
  const state = { tracked: 0, confirmed: [] as { target: string; points: number }[][] };
  const handle = openUpgradePanel({
    el: fakeEl,
    data: UPGRADE_DATA,
    mountModal: (overlay: any) => body.appendChild(overlay),
    trackModal: () => () => {
      state.tracked += 1;
    },
    onConfirm: (allocations: { target: string; points: number }[]) => {
      state.confirmed.push(allocations);
    },
  });
  return { doc, handle, body, state };
}

function buttonByText(root: FakeEl, text: string): FakeEl {
  const hit = walk(root).find((node) => node.tag === "button" && node.textContent === text);
  assert.ok(hit, `未找到按钮「${text}」`);
  return hit!;
}

describe("openUpgradePanel：弹窗骨架与幂等关闭", () => {
  it("走 createModal：role=dialog、upgrade-panel 类、挂载到注入容器", () => {
    const { handle, body } = makeUpgradePanel();
    const box = handle.overlay.children[0]!;
    assert.equal(box.getAttribute("role"), "dialog");
    assert.equal(box.getAttribute("aria-modal"), "true");
    assert.equal(hasClass(box, "upgrade-panel"), true);
    assert.equal(handle.overlay.parent, body);
  });

  it("Esc 关闭：摘遮罩、注销会话注册且移除文档监听", () => {
    const { doc, handle, body, state } = makeUpgradePanel();
    assert.equal(doc.listenerCount("keydown"), 1);

    doc.dispatch("keydown", { key: "Escape", preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(body.children.includes(handle.overlay), false, "遮罩已摘除");
    assert.equal(state.tracked, 1, "会话注册已注销");
    assert.equal(doc.listenerCount("keydown"), 0, "无残留键盘监听");
  });

  it("取消关闭幂等：重复关闭只注销一次，监听不残留", () => {
    const { doc, handle, state } = makeUpgradePanel();
    const cancel = buttonByText(handle.overlay, "取消");
    cancel.onclick!();
    handle.close();
    cancel.onclick!();
    assert.equal(state.tracked, 1);
    assert.equal(doc.listenerCount("keydown"), 0);
    assert.equal(state.confirmed.length, 0);
  });

  it("确认关闭：回调分配结果、遮罩摘除、注册只注销一次", () => {
    const { doc, handle, body, state } = makeUpgradePanel();
    const inputs = walk(handle.overlay).filter((node) => node.tag === "input" && node.disabled === false);
    assert.ok(inputs.length >= 1);
    inputs[0]!.value = "2";
    inputs[0]!.oninput!();

    const confirm = buttonByText(handle.overlay, "确认加点");
    assert.equal(confirm.disabled, false, "合法点数应放开确认");
    confirm.onclick!();

    assert.deepEqual(state.confirmed, [[{ target: "hp", points: 2 }]]);
    assert.equal(body.children.includes(handle.overlay), false);
    assert.equal(state.tracked, 1);
    assert.equal(doc.listenerCount("keydown"), 0);
  });
});

describe("createPlayInput：IME 组合态 Enter 防护", () => {
  function mountPlayInput() {
    const enters: number[] = [];
    const directives: Array<{ kind: string; text: string; slot: string }> = [];
    const view = createPlayInput({
      el: fakeEl,
      api: async () => ({}),
      getCharsIdentity: () => ({ runId: null, worldSetId: "" }),
      getState: () => makeState(),
      onInputChange: () => {},
      onEnter: () => enters.push(1),
      onDirective: (kind: string, text: string, slot: string) => directives.push({ kind, text, slot }),
      onPauseChanged: () => {},
      onMarkersChange: () => {},
    });
    const root = view.mount() as FakeEl;
    const inputs = walk(root).filter((node) => node.tag === "input" && node.classList.contains("input-block-input"));
    return { root, inputs, enters, directives };
  }

  function makeKeyEvent(extra: Record<string, unknown> = {}) {
    let prevented = false;
    return {
      event: {
        key: "Enter",
        ...extra,
        preventDefault() {
          prevented = true;
        },
      },
      wasPrevented: () => prevented,
    };
  }

  it("dialogue/action/inner/writing/god 输入框在 isComposing 或 keyCode=229 时忽略 Enter，正常 Enter 触发提交", () => {
    const { inputs, enters, directives } = mountPlayInput();
    // 顺序：dialogue, action, inner, writing, god, god_writing
    assert.equal(inputs.length, 6, "应挂出全部 6 个输入块（含两处写作指令槽）");
    const [dialogue, action, inner, writing, god, godWriting] = inputs as [
      FakeEl,
      FakeEl,
      FakeEl,
      FakeEl,
      FakeEl,
      FakeEl,
    ];

    for (const input of [dialogue, action, inner, writing]) {
      const before = enters.length;
      const composing = makeKeyEvent({ isComposing: true });
      input.onkeydown?.(composing.event);
      assert.equal(enters.length, before, "isComposing=true 不得触发 onEnter");
      assert.equal(composing.wasPrevented(), false);

      const keyCode229 = makeKeyEvent({ keyCode: 229 });
      input.onkeydown?.(keyCode229.event);
      assert.equal(enters.length, before, "keyCode=229 不得触发 onEnter");
      assert.equal(keyCode229.wasPrevented(), false);

      const normal = makeKeyEvent();
      input.onkeydown?.(normal.event);
      assert.equal(enters.length, before + 1, "正常 Enter 应触发 onEnter");
      assert.equal(normal.wasPrevented(), true);
    }

    god.value = "让天空转晴";
    godWriting.value = "短句描写";
    for (const input of [god, godWriting]) {
      const before = directives.length;
      const composing = makeKeyEvent({ isComposing: true });
      input.onkeydown?.(composing.event);
      assert.equal(directives.length, before, "isComposing=true 不得触发上帝提交");
      assert.equal(composing.wasPrevented(), false);

      const keyCode229 = makeKeyEvent({ keyCode: 229 });
      input.onkeydown?.(keyCode229.event);
      assert.equal(directives.length, before, "keyCode=229 不得触发上帝提交");
      assert.equal(keyCode229.wasPrevented(), false);

      const normal = makeKeyEvent();
      input.onkeydown?.(normal.event);
      assert.equal(directives.length, before + 2, "正常 Enter 应提交上帝指令与写作指令");
      assert.equal(normal.wasPrevented(), true);
    }
  });
});
