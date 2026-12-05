/**
 * 全局应用壳单元测试（unit 层：零 IO、零网络）：
 * 极简 fake DOM + fake storage 覆盖状态投影（deriveShellStatus）、导航渲染与激活态、
 * 折叠态持久化与降级、窄屏抽屉（含遮罩与 Escape）以及顶栏状态更新。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NAV_COLLAPSED_KEY,
  NAV_ITEMS,
  createAppShell,
  deriveShellStatus,
} from "../web/shell.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM（覆盖壳用到的那一面）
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
  id = "";
  className = "";
  hidden = false;
  disabled = false;
  type = "";
  title = "";
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((event?: any) => unknown) | null = null;
  private text = "";
  private readonly attrs = new Map<string, string>();

  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    for (const child of this.children) child.parent = null;
    this.children.length = 0;
  }

  appendChild(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeEl[]): void {
    for (const node of nodes) this.appendChild(node);
  }
  remove(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
}

class FakeDoc {
  private readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  dispatchEvent(event: any): void {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) listener(event);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeEl() {
  return (tag: string, className?: string | null, text?: string): FakeEl => {
    const node = new FakeEl(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
}

class FakeStorage {
  readonly writes: Array<{ key: string; value: string }> = [];
  private readonly data = new Map<string, string>();
  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.data.set(key, value);
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes.push({ key, value });
    this.data.set(key, value);
  }
}

class ThrowingStorage {
  getItem(): string | null {
    throw new Error("storage blocked");
  }
  setItem(): void {
    throw new Error("storage blocked");
  }
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function byClass(root: FakeEl, token: string): FakeEl {
  const hit = walk(root).find((node) => node.classList.contains(token));
  assert.ok(hit, `未找到 .${token}`);
  return hit;
}

function byClassAll(root: FakeEl, token: string): FakeEl[] {
  return walk(root).filter((node) => node.classList.contains(token));
}

function navButtons(root: FakeEl): FakeEl[] {
  const buttons = byClassAll(root, "shell-nav-item");
  assert.equal(buttons.length, 6, "六个页签导航按钮");
  return buttons;
}

function buttonFor(root: FakeEl, page: string): FakeEl {
  const hit = navButtons(root).find((node) => node.getAttribute("data-page") === page);
  assert.ok(hit, `未找到页签按钮 ${page}`);
  return hit;
}

// ---------------------------------------------------------------------------
// 状态投影
// ---------------------------------------------------------------------------

describe("deriveShellStatus", () => {
  it("无会话：未开始会话 + 未连接 + 待命", () => {
    for (const state of [null, undefined, {}]) {
      const status = deriveShellStatus(state);
      assert.equal(status.runText, "未开始会话");
      assert.equal(status.hasSession, false);
      assert.equal(status.connectionTone, "danger");
      assert.equal(status.connectionText, "未连接");
      assert.equal(status.runStateTone, "neutral");
      assert.equal(status.runStateText, "待命");
    }
  });

  it("连接三态映射到色调与文案", () => {
    const opened = deriveShellStatus({ connection: "open" });
    assert.equal(opened.connectionTone, "success");
    assert.equal(opened.connectionText, "已连接");

    const connecting = deriveShellStatus({ connection: "connecting" });
    assert.equal(connecting.connectionTone, "warning");
    assert.equal(connecting.connectionText, "连接中");

    const closed = deriveShellStatus({ connection: "closed" });
    assert.equal(closed.connectionTone, "danger");
    assert.equal(closed.connectionText, "未连接");

    const unknown = deriveShellStatus({ connection: "mystery" });
    assert.equal(unknown.connectionTone, "danger");
    assert.equal(unknown.connectionText, "未连接");
  });

  it("会话身份进入顶栏文本", () => {
    const status = deriveShellStatus({ runId: "run-42" });
    assert.equal(status.runText, "会话 run-42");
    assert.equal(status.hasSession, true);
  });

  it("运行态全谱：就绪/生成中/已中止/待突发评估/待继续", () => {
    const ready = deriveShellStatus({ runId: "r1", pipeline: { phase: "await_player" } });
    assert.equal(ready.runStateText, "就绪");
    assert.equal(ready.runStateTone, "neutral");

    const streaming = deriveShellStatus({
      runId: "r1",
      streaming: { activationId: "a1" },
      pipeline: { phase: "await_player" },
    });
    assert.equal(streaming.runStateText, "生成中");
    assert.equal(streaming.runStateTone, "accent");

    const interrupted = deriveShellStatus({
      runId: "r1",
      pipeline: { phase: "await_player", interrupted: true },
    });
    assert.equal(interrupted.runStateText, "已中止");
    assert.equal(interrupted.runStateTone, "danger");

    const incident = deriveShellStatus({
      runId: "r1",
      pipeline: { phase: "await_player", pending_incident: true },
    });
    assert.equal(incident.runStateText, "待突发评估");
    assert.equal(incident.runStateTone, "warning");

    const pending = deriveShellStatus({ runId: "r1", pipeline: { phase: "gm_acting" } });
    assert.equal(pending.runStateText, "待继续");
    assert.equal(pending.runStateTone, "warning");
  });

  it("优先级：生成中 > 已中止 > 待突发评估 > 待继续", () => {
    const streaming = deriveShellStatus({
      runId: "r1",
      streaming: { activationId: "a1" },
      pipeline: { interrupted: true, pending_incident: true, phase: "gm_acting" },
    });
    assert.equal(streaming.runStateText, "生成中");

    const interrupted = deriveShellStatus({
      runId: "r1",
      pipeline: { interrupted: true, pending_incident: true, phase: "gm_acting" },
    });
    assert.equal(interrupted.runStateText, "已中止");

    const incident = deriveShellStatus({
      runId: "r1",
      pipeline: { pending_incident: true, phase: "gm_acting" },
    });
    assert.equal(incident.runStateText, "待突发评估");
  });

  it("无流水线字段时按待输入位兜底为就绪", () => {
    const status = deriveShellStatus({ runId: "r1" });
    assert.equal(status.runStateText, "就绪");
  });
});

// ---------------------------------------------------------------------------
// 导航项常量
// ---------------------------------------------------------------------------

describe("NAV_ITEMS", () => {
  it("六项顺序、短标与折叠键固定", () => {
    assert.equal(NAV_COLLAPSED_KEY, "ofair.navCollapsed");
    assert.equal(NAV_ITEMS.length, 6);
    assert.deepEqual(
      NAV_ITEMS.map((item) => [item.id, item.label, item.shortLabel]),
      [
        ["play", "游玩", "游"],
        ["sessions", "会话", "会"],
        ["characters", "角色", "角"],
        ["world", "世界", "世"],
        ["prompts", "提示词", "提"],
        ["config", "配置", "配"],
      ],
    );
  });

  it("数组与条目均冻结", () => {
    assert.equal(Object.isFrozen(NAV_ITEMS), true);
    for (const item of NAV_ITEMS) assert.equal(Object.isFrozen(item), true);
  });
});

// ---------------------------------------------------------------------------
// 应用壳
// ---------------------------------------------------------------------------

function createShell(options: Record<string, any> = {}) {
  const doc = (options.doc as FakeDoc | null | undefined) ?? new FakeDoc();
  const storage = options.storage ?? new FakeStorage();
  const el = makeEl();
  const navigations: string[] = [];
  const shell = createAppShell({
    el,
    storage,
    doc,
    onNavigate: (page: string) => navigations.push(page),
    ...options,
  });
  return { shell, el, doc, storage, navigations };
}

describe("createAppShell 结构", () => {
  it("根节点/导航/顶栏/内容宿主结构与语义属性", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    assert.equal(root.classList.contains("app-shell"), true);
    assert.equal(root.children[0]?.classList.contains("shell-backdrop"), true);

    const nav = shell.nav as FakeEl;
    assert.equal(nav.tag, "nav");
    assert.equal(nav.id, "side");
    assert.equal(nav.classList.contains("shell-nav"), true);
    assert.equal(nav.getAttribute("aria-label"), "主导航");

    const topbar = shell.topbar as FakeEl;
    assert.equal(topbar.tag, "header");
    assert.equal(topbar.id, "topbar");
    assert.equal(topbar.classList.contains("shell-topbar"), true);

    const content = shell.content as FakeEl;
    assert.equal(content.tag, "main");
    assert.equal(content.id, "content");
    assert.equal(content.classList.contains("shell-content"), true);

    const brand = byClass(root, "brand");
    assert.equal(brand.textContent.includes("Ofair"), true);
    assert.ok(byClass(root, "shell-brand-full"));
    assert.ok(byClass(root, "shell-brand-short"));
  });

  it("六个导航项带短标、完整标题与 title", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const buttons = navButtons(root);

    assert.deepEqual(
      buttons.map((button) => button.getAttribute("data-page")),
      ["play", "sessions", "characters", "world", "prompts", "config"],
    );
    buttons.forEach((button, index) => {
      const item = NAV_ITEMS[index];
      assert.ok(item);
      assert.equal(button.tag, "button");
      assert.equal(button.type, "button");
      assert.equal(button.title, item.label);
      assert.equal(byClass(button, "shell-nav-label").textContent, item.label);
      assert.equal(byClass(button, "shell-nav-short").textContent, item.shortLabel);
    });
  });

  it("顶栏含菜单按钮、页标题、会话文本与两枚徽章", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    const menuBtn = byClass(root, "shell-menu-btn");
    assert.equal(menuBtn.tag, "button");
    assert.equal(menuBtn.getAttribute("aria-label"), "打开导航");
    assert.equal(menuBtn.getAttribute("aria-expanded"), "false");

    assert.equal(byClass(root, "shell-page-title").textContent, "游玩");
    assert.equal(byClass(root, "shell-run-text").textContent, "未开始会话");

    const badges = byClassAll(root, "of-badge");
    assert.equal(badges.length, 2);
    assert.equal(badges[0]?.textContent, "未连接");
    assert.equal(badges[0]?.classList.contains("of-badge--danger"), true);
    assert.equal(badges[1]?.textContent, "待命");
    assert.equal(badges[1]?.classList.contains("of-badge--neutral"), true);
  });
});

describe("createAppShell 激活页", () => {
  it("默认激活 play：高亮、aria-current、content-play 与标题", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    const play = buttonFor(root, "play");
    assert.equal(play.classList.contains("active"), true);
    assert.equal(play.getAttribute("aria-current"), "page");
    assert.equal((shell.content as FakeEl).classList.contains("content-play"), true);
    assert.equal(byClass(root, "shell-page-title").textContent, "游玩");
  });

  it("切页移动激活态与 aria-current，并同步标题", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    shell.setActivePage("world");
    const play = buttonFor(root, "play");
    const world = buttonFor(root, "world");
    assert.equal(play.classList.contains("active"), false);
    assert.equal(play.getAttribute("aria-current"), null);
    assert.equal(world.classList.contains("active"), true);
    assert.equal(world.getAttribute("aria-current"), "page");
    assert.equal(byClass(root, "shell-page-title").textContent, "世界");
    assert.equal(shell.getState().activePage, "world");
  });

  it("content-play 只属于 play 页", () => {
    const { shell } = createShell();
    const content = shell.content as FakeEl;

    for (const page of ["sessions", "characters", "world", "prompts", "config"]) {
      shell.setActivePage(page);
      assert.equal(content.classList.contains("content-play"), false, page);
    }
    shell.setActivePage("play");
    assert.equal(content.classList.contains("content-play"), true);
  });

  it("点击导航项触发 onNavigate 并切页、收起抽屉", () => {
    const { shell, navigations } = createShell();
    const root = shell.root as FakeEl;

    shell.setDrawerOpen(true);
    buttonFor(root, "characters").onclick?.();
    assert.deepEqual(navigations, ["characters"]);
    assert.equal(buttonFor(root, "characters").classList.contains("active"), true);
    assert.equal(root.classList.contains("is-drawer-open"), false);
    assert.equal(byClass(root, "shell-backdrop").hidden, true);
  });

  it("未注入 onNavigate 时点击不抛错", () => {
    const doc = new FakeDoc();
    const el = makeEl();
    const shell = createAppShell({ el, storage: new FakeStorage(), doc });
    const root = shell.root as FakeEl;
    assert.doesNotThrow(() => buttonFor(root, "config").onclick?.());
    assert.equal(buttonFor(root, "config").classList.contains("active"), true);
  });
});

describe("createAppShell 折叠态", () => {
  it("切换折叠：类名、aria 语义与存储写入", () => {
    const storage = new FakeStorage();
    const { shell } = createShell({ storage });
    const root = shell.root as FakeEl;
    const collapseBtn = byClass(root, "shell-collapse-btn");

    assert.equal(root.classList.contains("is-nav-collapsed"), false);
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "true");
    assert.equal(collapseBtn.getAttribute("aria-label"), "收起侧栏");
    assert.equal(collapseBtn.type, "button");

    shell.setCollapsed(true);
    assert.equal(root.classList.contains("is-nav-collapsed"), true);
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "false");
    assert.equal(collapseBtn.getAttribute("aria-label"), "展开侧栏");
    assert.deepEqual(storage.writes, [{ key: NAV_COLLAPSED_KEY, value: "1" }]);
    assert.equal(shell.getState().collapsed, true);

    shell.setCollapsed(false);
    assert.equal(root.classList.contains("is-nav-collapsed"), false);
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "true");
    assert.deepEqual(storage.writes[1], { key: NAV_COLLAPSED_KEY, value: "0" });
  });

  it("初始化读取已持久化折叠态且不回写", () => {
    const storage = new FakeStorage({ [NAV_COLLAPSED_KEY]: "1" });
    const { shell } = createShell({ storage });
    const root = shell.root as FakeEl;
    const collapseBtn = byClass(root, "shell-collapse-btn");

    assert.equal(root.classList.contains("is-nav-collapsed"), true);
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "false");
    assert.equal(collapseBtn.getAttribute("aria-label"), "展开侧栏");
    assert.deepEqual(storage.writes, []);
  });

  it("存储抛错时降级纯内存", () => {
    const { shell } = createShell({ storage: new ThrowingStorage() });
    const root = shell.root as FakeEl;

    assert.doesNotThrow(() => shell.setCollapsed(true));
    assert.equal(root.classList.contains("is-nav-collapsed"), true);
    assert.equal(shell.getState().collapsed, true);
    assert.doesNotThrow(() => shell.setCollapsed(false));
    assert.equal(shell.getState().collapsed, false);
  });
});

describe("createAppShell 抽屉与生命周期", () => {
  it("开关抽屉同步类名、遮罩与菜单按钮语义", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const backdrop = byClass(root, "shell-backdrop");
    const menuBtn = byClass(root, "shell-menu-btn");

    assert.equal(backdrop.hidden, true);
    shell.setDrawerOpen(true);
    assert.equal(root.classList.contains("is-drawer-open"), true);
    assert.equal(backdrop.hidden, false);
    assert.equal(menuBtn.getAttribute("aria-expanded"), "true");
    assert.equal(shell.getState().drawerOpen, true);

    shell.setDrawerOpen(false);
    assert.equal(root.classList.contains("is-drawer-open"), false);
    assert.equal(backdrop.hidden, true);
    assert.equal(menuBtn.getAttribute("aria-expanded"), "false");
  });

  it("菜单按钮点击切换抽屉", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    byClass(root, "shell-menu-btn").onclick?.();
    assert.equal(shell.getState().drawerOpen, true);
    byClass(root, "shell-menu-btn").onclick?.();
    assert.equal(shell.getState().drawerOpen, false);
  });

  it("点击遮罩关闭抽屉", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    shell.setDrawerOpen(true);
    byClass(root, "shell-backdrop").onclick?.();
    assert.equal(shell.getState().drawerOpen, false);
    assert.equal(root.classList.contains("is-drawer-open"), false);
  });

  it("Escape 关闭抽屉，其它键不关", () => {
    const { shell, doc } = createShell();
    shell.setDrawerOpen(true);
    doc.dispatchEvent({ type: "keydown", key: "Enter" });
    assert.equal(shell.getState().drawerOpen, true);

    doc.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(shell.getState().drawerOpen, false);
  });

  it("抽屉关闭时 Escape 无副作用", () => {
    const { shell, doc } = createShell();
    doc.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(shell.getState().drawerOpen, false);
  });

  it("dispose 移除文档监听且幂等", () => {
    const { shell, doc } = createShell();
    assert.equal(doc.listenerCount("keydown"), 1);

    shell.dispose();
    assert.equal(doc.listenerCount("keydown"), 0);
    assert.doesNotThrow(() => shell.dispose());

    shell.setDrawerOpen(true);
    doc.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(shell.getState().drawerOpen, true, "监听已移除");
  });

  it("未注入 doc 时创建与 dispose 都安全", () => {
    const el = makeEl();
    const shell = createAppShell({ el, storage: new FakeStorage(), doc: null });
    assert.doesNotThrow(() => shell.dispose());
  });
});

describe("createAppShell 顶栏状态", () => {
  it("会话身份、连接态与运行态实时更新", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const runText = byClass(root, "shell-run-text");
    const badges = () => byClassAll(root, "of-badge");

    shell.updateSessionStatus({
      runId: "r1",
      connection: "open",
      streaming: { activationId: "a1" },
      pipeline: { phase: "await_player" },
    });

    assert.equal(runText.textContent, "会话 r1");
    const [connectionBadge, runStateBadge] = badges();
    assert.equal(connectionBadge?.textContent, "已连接");
    assert.equal(connectionBadge?.classList.contains("of-badge--success"), true);
    assert.equal(connectionBadge?.classList.contains("of-badge--danger"), false);
    assert.equal(runStateBadge?.textContent, "生成中");
    assert.equal(runStateBadge?.classList.contains("of-badge--accent"), true);

    shell.updateSessionStatus({
      runId: "r1",
      connection: "connecting",
      pipeline: { phase: "await_player", interrupted: true },
    });
    const [connectionBadge2, runStateBadge2] = badges();
    assert.equal(connectionBadge2?.textContent, "连接中");
    assert.equal(connectionBadge2?.classList.contains("of-badge--warning"), true);
    assert.equal(runStateBadge2?.textContent, "已中止");
    assert.equal(runStateBadge2?.classList.contains("of-badge--danger"), true);

    shell.updateSessionStatus(null);
    const [connectionBadge3, runStateBadge3] = badges();
    assert.equal(connectionBadge3?.textContent, "未连接");
    assert.equal(runStateBadge3?.textContent, "待命");
    assert.equal(runStateBadge3?.classList.contains("of-badge--neutral"), true);
  });
});
