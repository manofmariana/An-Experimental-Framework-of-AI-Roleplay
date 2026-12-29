/**
 * 全局应用壳单元测试（unit 层：零 IO、零网络）：
 * 极简 fake DOM + fake storage 覆盖状态投影（deriveShellStatus）、分组导航与线性图标、
 * 激活态、折叠态持久化与降级、窄屏抽屉（含遮罩与 Escape）、顶栏左右插槽、
 * 主题解析与明暗切换以及顶栏状态更新。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NAV_COLLAPSED_KEY,
  NAV_GROUPS,
  NAV_ITEMS,
  NAV_WIDTH_KEY,
  THEME_STORAGE_KEY,
  createAppShell,
  deriveShellStatus,
  resolveInitialTheme,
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

class FakeStyle {
  private readonly values = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }
  removeProperty(name: string): void {
    this.values.delete(name);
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
  readonly style = new FakeStyle();
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((event?: any) => unknown) | null = null;
  private text = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<Listener>>();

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
  dispatch(type: string, event: any = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ ...event, type });
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeDoc {
  readonly documentElement = new FakeEl("html");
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
  assert.equal(buttons.length, 6, "工作区六个页签导航按钮");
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
  it("工作区六项顺序、短标、图标与折叠键固定（主页 home 在上一级不列入侧栏）", () => {
    assert.equal(NAV_COLLAPSED_KEY, "ofair.navCollapsed");
    assert.equal(NAV_ITEMS.length, 6);
    assert.deepEqual(
      NAV_ITEMS.map((item) => [item.id, item.label, item.shortLabel, item.icon]),
      [
        ["play", "游玩", "游", "play"],
        ["sessions", "会话", "会", "sessions"],
        ["characters", "角色", "角", "characters"],
        ["world", "世界", "世", "world"],
        ["prompts", "提示词", "提", "prompts"],
        ["config", "配置", "配", "config"],
      ],
    );
  });

  it("数组与条目均冻结", () => {
    assert.equal(Object.isFrozen(NAV_ITEMS), true);
    for (const item of NAV_ITEMS) assert.equal(Object.isFrozen(item), true);
  });
});

describe("NAV_GROUPS", () => {
  it("工作区三段分组固定：游玩 / 创作 / 系统", () => {
    assert.equal(Object.isFrozen(NAV_GROUPS), true);
    assert.deepEqual(
      NAV_GROUPS.map((group) => [group.id, group.label, [...group.items]]),
      [
        ["play-group", "游玩", ["play", "sessions"]],
        ["author-group", "创作", ["world", "characters", "prompts"]],
        ["system-group", "系统", ["config"]],
      ],
    );
  });

  it("分组与组内条目均冻结，且覆盖全部页签一次", () => {
    const ids = new Set(NAV_ITEMS.map((item) => item.id));
    for (const group of NAV_GROUPS) {
      assert.equal(Object.isFrozen(group), true);
      assert.equal(Object.isFrozen(group.items), true);
      for (const id of group.items) assert.equal(ids.has(id), true, `未知页签 ${id}`);
    }
    assert.equal(NAV_GROUPS.reduce((count, group) => count + group.items.length, 0), ids.size);
  });
});

// ---------------------------------------------------------------------------
// 主题解析
// ---------------------------------------------------------------------------

const mediaDark = () => ({ matches: true });
const mediaLight = () => ({ matches: false });

describe("resolveInitialTheme", () => {
  it("已持久化的合法值优先于系统偏好", () => {
    const light = new FakeStorage({ [THEME_STORAGE_KEY]: "light" });
    const dark = new FakeStorage({ [THEME_STORAGE_KEY]: "dark" });
    assert.equal(resolveInitialTheme({ storage: light, matchMedia: mediaDark }), "light");
    assert.equal(resolveInitialTheme({ storage: dark, matchMedia: mediaLight }), "dark");
  });

  it("未存储时跟随系统 prefers-color-scheme", () => {
    assert.equal(resolveInitialTheme({ storage: new FakeStorage(), matchMedia: mediaDark }), "dark");
    assert.equal(resolveInitialTheme({ storage: new FakeStorage(), matchMedia: mediaLight }), "light");
  });

  it("非法存储值或缺媒体查询时兜底浅色", () => {
    for (const value of ["purple", "light ", "Dark", "", "1"]) {
      const storage = new FakeStorage({ [THEME_STORAGE_KEY]: value });
      assert.equal(resolveInitialTheme({ storage, matchMedia: mediaDark }), "dark", `非法值 ${value} 应被忽略`);
    }
    assert.equal(resolveInitialTheme({ storage: new FakeStorage() }), "light");
    assert.equal(resolveInitialTheme({ storage: new FakeStorage(), matchMedia: null }), "light");
    assert.equal(resolveInitialTheme({ storage: new FakeStorage(), matchMedia: () => null }), "light");
    assert.equal(resolveInitialTheme(), "light");
  });

  it("storage 抛错时跟随系统，媒体查询抛错时兜底浅色", () => {
    assert.equal(resolveInitialTheme({ storage: new ThrowingStorage(), matchMedia: mediaDark }), "dark");

    const throwingMedia = () => {
      throw new Error("media blocked");
    };
    const stored = new FakeStorage({ [THEME_STORAGE_KEY]: "dark" });
    assert.equal(resolveInitialTheme({ storage: stored, matchMedia: throwingMedia }), "dark");
    assert.equal(resolveInitialTheme({ storage: new FakeStorage(), matchMedia: throwingMedia }), "light");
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

  it("六个工作区导航项按分组顺序带线性图标、短标、完整标题与 title，侧栏顶部设独立返回主菜单钮", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const buttons = navButtons(root);
    const itemById = new Map(NAV_ITEMS.map((item) => [item.id, item]));

    assert.deepEqual(
      buttons.map((button) => button.getAttribute("data-page")),
      ["play", "sessions", "world", "characters", "prompts", "config"],
    );
    for (const button of buttons) {
      const page = button.getAttribute("data-page") ?? "";
      const item = itemById.get(page);
      assert.ok(item, `未知页签 ${page}`);
      assert.equal(button.tag, "button");
      assert.equal(button.type, "button");
      assert.equal(button.title, item.label);
      assert.equal(byClass(button, "shell-nav-label").textContent, item.label);
      assert.equal(byClass(button, "shell-nav-short").textContent, item.shortLabel);

      const icon = byClass(button, "shell-nav-icon");
      assert.equal(icon.classList.contains("of-icon"), true);
      assert.equal(icon.getAttribute("data-icon"), item.icon);
      assert.equal(icon.getAttribute("aria-hidden"), "true");
    }

    const backHome = byClass(root, "shell-back-home");
    assert.equal(backHome.tag, "button");
    assert.equal(backHome.getAttribute("data-action"), "back-home");
    assert.equal(backHome.getAttribute("aria-label"), "返回主菜单");
    assert.equal(byClass(backHome, "shell-nav-icon").getAttribute("data-icon"), "home");
    assert.equal(byClass(backHome, "shell-nav-label").textContent, "返回主菜单");
  });

  it("侧栏按 NAV_GROUPS 渲染三组工作区容器与弱标题", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const groups = byClassAll(root, "shell-nav-group");

    assert.equal(groups.length, 3);
    assert.deepEqual(
      groups.map((group) => group.getAttribute("data-group")),
      ["play-group", "author-group", "system-group"],
    );
    assert.deepEqual(
      byClassAll(root, "shell-nav-group-label").map((label) => label.textContent),
      ["游玩", "创作", "系统"],
    );
    for (const group of groups) {
      assert.ok(byClassAll(group, "shell-nav-item").length > 0, "分组至少含一个页签按钮");
    }
  });

  it("顶部折叠钮与窄屏菜单钮使用线性图标，并保留无障碍语义", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    const collapseIcon = byClass(byClass(root, "shell-collapse-btn"), "of-icon");
    assert.equal(collapseIcon.getAttribute("data-icon"), "sidebar-left");

    const menuIcon = byClass(byClass(root, "shell-menu-btn"), "of-icon");
    assert.equal(menuIcon.getAttribute("data-icon"), "menu");
  });

  it("groups 传空数组时平铺渲染且无分组标题", () => {
    const { shell } = createShell({ groups: [] });
    const root = shell.root as FakeEl;

    assert.equal(navButtons(root).length, 6);
    assert.equal(byClassAll(root, "shell-nav-group-label").length, 0);
    assert.equal(byClassAll(root, "shell-nav-group").length, 1);
  });

  it("顶栏含菜单按钮、主界面品牌、页标题、连接圆点、会话文本与运行态徽章", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    const menuBtn = byClass(root, "shell-menu-btn");
    assert.equal(menuBtn.tag, "button");
    assert.equal(menuBtn.getAttribute("aria-label"), "打开导航");
    assert.equal(menuBtn.getAttribute("aria-expanded"), "false");

    assert.equal(byClass(root, "shell-home-brand").textContent, "Ofair");
    assert.equal(byClass(root, "shell-page-title").textContent, "主菜单");
    assert.equal(byClass(root, "shell-run-text").textContent, "未开始会话");

    const dot = byClass(root, "shell-conn-dot");
    assert.equal(dot.classList.contains("is-closed"), true);
    assert.equal(dot.getAttribute("aria-label"), "未连接");

    const badges = byClassAll(root, "of-badge");
    assert.equal(badges.length, 1);
    assert.equal(badges[0]?.textContent, "待命");
    assert.equal(badges[0]?.classList.contains("of-badge--neutral"), true);
  });

  it("顶栏左区含上下文插槽、右区含状态区与动作插槽", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    const left = byClass(root, "shell-topbar-left");
    const right = byClass(root, "shell-topbar-right");
    const slot = byClass(root, "shell-topbar-slot");
    const status = byClass(root, "shell-topbar-status");
    const actions = byClass(root, "shell-topbar-actions");

    assert.equal(left.children.includes(slot), true);
    assert.equal(left.children.includes(byClass(root, "shell-page-title")), true);
    assert.equal(right.children.includes(status), true);
    assert.equal(right.children.includes(actions), true);
    assert.equal(status.children.includes(byClass(root, "shell-conn-dot")), true);
    assert.equal(slot.hidden, true);
    assert.equal(actions.hidden, true);
  });
});

describe("createAppShell 激活页", () => {
  it("默认激活 home 主菜单态：挂 is-home、工作区无高亮项、无 content-play", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    assert.equal(root.classList.contains("is-home"), true);
    for (const button of navButtons(root)) {
      assert.equal(button.classList.contains("active"), false);
      assert.equal(button.getAttribute("aria-current"), null);
    }
    assert.equal((shell.content as FakeEl).classList.contains("content-play"), false);
    assert.equal(byClass(root, "shell-page-title").textContent, "主菜单");
  });

  it("进入工作区页签退出 is-home，移动激活态与 aria-current，并同步标题", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;

    shell.setActivePage("world");
    assert.equal(root.classList.contains("is-home"), false);
    const play = buttonFor(root, "play");
    const world = buttonFor(root, "world");
    assert.equal(play.classList.contains("active"), false);
    assert.equal(play.getAttribute("aria-current"), null);
    assert.equal(world.classList.contains("active"), true);
    assert.equal(world.getAttribute("aria-current"), "page");
    assert.equal(byClass(root, "shell-page-title").textContent, "世界");
    assert.equal(shell.getState().activePage, "world");
  });

  it("点击侧栏「返回主菜单」回到 home 主界面、触发 onNavigate 并收起抽屉", () => {
    const { shell, navigations } = createShell();
    const root = shell.root as FakeEl;

    shell.setActivePage("play");
    shell.setDrawerOpen(true);
    assert.equal(root.classList.contains("is-home"), false);

    byClass(root, "shell-back-home").onclick?.();
    assert.deepEqual(navigations, ["home"]);
    assert.equal(root.classList.contains("is-home"), true);
    assert.equal(root.classList.contains("is-drawer-open"), false);
    assert.equal(byClass(root, "shell-backdrop").hidden, true);
    assert.equal(buttonFor(root, "play").classList.contains("active"), false);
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

describe("createAppShell 左导航拖动柄", () => {
  it("在导航与主列之间挂载 .shell-nav-splitter，并带分隔条语义", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const splitter = byClass(root, "shell-nav-splitter");

    assert.equal(root.children.indexOf(splitter), 2, "遮罩 / 导航 / 拖动柄 / 主列 的固定次序");
    assert.equal(splitter.classList.contains("of-splitter"), true);
    assert.equal(splitter.classList.contains("of-splitter--horizontal"), true);
    assert.equal(splitter.getAttribute("role"), "separator");
    assert.equal(splitter.getAttribute("aria-orientation"), "vertical");
    assert.equal(splitter.getAttribute("aria-label"), "调整左侧导航宽度");
    assert.equal(splitter.getAttribute("tabindex"), "0");
  });

  it("初始化读取已持久化宽度并落到壳根的 --of-nav-width", () => {
    const { shell } = createShell({ storage: new FakeStorage({ [NAV_WIDTH_KEY]: "300" }) });
    const root = shell.root as FakeEl;
    assert.equal(root.style.getPropertyValue("--of-nav-width"), "300px");
  });

  it("拖动改 --of-nav-width，抬起后写入存储", () => {
    const { shell, doc, storage } = createShell();
    const root = shell.root as FakeEl;
    const splitter = byClass(root, "shell-nav-splitter");

    splitter.dispatch("pointerdown", { clientX: 210, button: 0 });
    assert.equal(doc.listenerCount("pointermove"), 1);
    doc.dispatchEvent({ type: "pointermove", clientX: 260 });
    assert.equal(root.style.getPropertyValue("--of-nav-width"), "260px");

    doc.dispatchEvent({ type: "pointerup" });
    assert.equal(storage.getItem(NAV_WIDTH_KEY), "260");
    assert.equal(doc.listenerCount("pointermove"), 0, "抬起后移除文档级监听");
  });

  it("dispose 清理拖动柄的根监听与进行中的文档监听", () => {
    const { shell, doc } = createShell();
    const root = shell.root as FakeEl;
    const splitter = byClass(root, "shell-nav-splitter");

    splitter.dispatch("pointerdown", { clientX: 210, button: 0 });
    assert.equal(doc.listenerCount("pointermove"), 1);

    shell.dispose();
    assert.equal(splitter.listenerCount("pointerdown"), 0);
    assert.equal(splitter.listenerCount("dblclick"), 0);
    assert.equal(splitter.listenerCount("keydown"), 0);
    assert.equal(doc.listenerCount("pointermove"), 0);
    assert.equal(doc.listenerCount("pointerup"), 0);
    assert.equal(doc.listenerCount("pointercancel"), 0);
  });
});

describe("createAppShell 顶栏状态", () => {
  it("会话身份、连接圆点与运行态实时更新", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const runText = byClass(root, "shell-run-text");
    const dot = byClass(root, "shell-conn-dot");
    const badges = () => byClassAll(root, "of-badge");

    shell.updateSessionStatus({
      runId: "r1",
      connection: "open",
      streaming: { activationId: "a1" },
      pipeline: { phase: "await_player" },
    });

    assert.equal(runText.textContent, "会话 r1");
    assert.equal(dot.classList.contains("is-open"), true);
    assert.equal(dot.classList.contains("is-closed"), false);
    assert.equal(dot.getAttribute("aria-label"), "已连接");
    assert.equal(dot.title, "已连接");
    const [runStateBadge] = badges();
    assert.equal(runStateBadge?.textContent, "生成中");
    assert.equal(runStateBadge?.classList.contains("of-badge--accent"), true);

    shell.updateSessionStatus({
      runId: "r1",
      connection: "connecting",
      pipeline: { phase: "await_player", interrupted: true },
    });
    assert.equal(dot.classList.contains("is-connecting"), true);
    assert.equal(dot.classList.contains("is-open"), false);
    assert.equal(dot.getAttribute("aria-label"), "连接中");
    const [runStateBadge2] = badges();
    assert.equal(runStateBadge2?.textContent, "已中止");
    assert.equal(runStateBadge2?.classList.contains("of-badge--danger"), true);

    shell.updateSessionStatus(null);
    assert.equal(dot.classList.contains("is-closed"), true);
    assert.equal(dot.getAttribute("aria-label"), "未连接");
    const [runStateBadge3] = badges();
    assert.equal(runStateBadge3?.textContent, "待命");
    assert.equal(runStateBadge3?.classList.contains("of-badge--neutral"), true);
  });
});

describe("createAppShell 顶栏插槽", () => {
  it("注入左区单节点，右区保持置空", () => {
    const { shell } = createShell();
    const el = makeEl();
    const root = shell.root as FakeEl;
    const slot = byClass(root, "shell-topbar-slot");
    const actions = byClass(root, "shell-topbar-actions");
    const worldPicker = el("select", "of-select");

    shell.setTopbarSlot({ left: worldPicker });
    assert.equal(slot.children.length, 1);
    assert.equal(slot.children[0], worldPicker);
    assert.equal(slot.hidden, false);
    assert.equal(actions.children.length, 0);
    assert.equal(actions.hidden, true);
  });

  it("左右同时注入节点数组，替换时先清空旧内容", () => {
    const { shell } = createShell();
    const el = makeEl();
    const root = shell.root as FakeEl;
    const slot = byClass(root, "shell-topbar-slot");
    const actions = byClass(root, "shell-topbar-actions");

    const oldPicker = el("select", "of-select");
    shell.setTopbarSlot({ left: oldPicker });

    const newSession = el("button", "of-btn", "新建会话");
    const viewToggle = el("button", "of-btn", "视图");
    const sideToggle = el("button", "of-btn", "收起侧栏");
    shell.setTopbarSlot({ left: [newSession, viewToggle], right: [sideToggle] });

    assert.equal(slot.children.length, 2);
    assert.equal(slot.children[0], newSession);
    assert.equal(slot.children[1], viewToggle);
    assert.equal(oldPicker.parent, null);
    assert.equal(slot.hidden, false);

    assert.equal(actions.children.length, 1);
    assert.equal(actions.children[0], sideToggle);
    assert.equal(actions.hidden, false);
  });

  it("空对象、缺省与 null 都清空两槽并隐藏", () => {
    const { shell } = createShell();
    const el = makeEl();
    const root = shell.root as FakeEl;
    const slot = byClass(root, "shell-topbar-slot");
    const actions = byClass(root, "shell-topbar-actions");
    const leftNode = el("div", "left");
    const rightNode = el("div", "right");

    for (const clear of [{}, undefined, null]) {
      shell.setTopbarSlot({ left: leftNode, right: rightNode });
      assert.equal(slot.hidden, false);
      assert.equal(actions.hidden, false);

      shell.setTopbarSlot(clear);
      assert.equal(slot.children.length, 0);
      assert.equal(actions.children.length, 0);
      assert.equal(slot.hidden, true);
      assert.equal(actions.hidden, true);
      assert.equal(leftNode.parent, null);
      assert.equal(rightNode.parent, null);
    }
  });

  it("null 元素被跳过，全为空时插槽保持隐藏", () => {
    const { shell } = createShell();
    const el = makeEl();
    const root = shell.root as FakeEl;
    const slot = byClass(root, "shell-topbar-slot");

    shell.setTopbarSlot({ left: [null, el("span", "chip", "世界包")] });
    assert.equal(slot.children.length, 1);
    assert.equal(slot.hidden, false);

    shell.setTopbarSlot({ left: null });
    assert.equal(slot.children.length, 0);
    assert.equal(slot.hidden, true);
  });
});

// ---------------------------------------------------------------------------
// 明暗主题
// ---------------------------------------------------------------------------

describe("createAppShell 主题", () => {
  it("主题钮位于侧栏底部，浅色态展示深色切换语义", () => {
    const { shell } = createShell();
    const root = shell.root as FakeEl;
    const nav = shell.nav as FakeEl;
    const foot = byClass(root, "shell-nav-foot");
    const themeBtn = byClass(root, "shell-theme-btn");

    assert.equal(nav.children.includes(foot), true);
    assert.deepEqual(foot.children, [themeBtn]);
    assert.equal(themeBtn.tag, "button");
    assert.equal(themeBtn.type, "button");
    assert.equal(themeBtn.getAttribute("aria-label"), "切换至深色模式");
    assert.equal(themeBtn.title, "切换至深色模式");
    const themeIcon = byClass(themeBtn, "shell-theme-icon");
    assert.equal(themeIcon.children.length, 1);
    assert.equal(themeIcon.children[0]?.getAttribute("data-icon"), "moon");
    assert.equal(themeBtn.textContent.includes("深色模式"), true);
    assert.equal(shell.getState().theme, "light");
  });

  it("初始化应用 data-theme 但不写 storage", () => {
    const storage = new FakeStorage({ [THEME_STORAGE_KEY]: "dark" });
    const doc = new FakeDoc();
    const { shell } = createShell({ storage, doc });

    assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
    assert.equal(shell.getState().theme, "dark");
    assert.deepEqual(storage.writes, []);
  });

  it("未存储时按系统深色偏好初始化", () => {
    const doc = new FakeDoc();
    createShell({ doc, matchMedia: mediaDark });
    assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");

    const lightDoc = new FakeDoc();
    createShell({ doc: lightDoc, matchMedia: mediaLight });
    assert.equal(lightDoc.documentElement.getAttribute("data-theme"), "light");
  });

  it("点击主题钮切到暗色并持久化，再点击切回浅色", () => {
    const storage = new FakeStorage();
    const doc = new FakeDoc();
    const { shell } = createShell({ storage, doc, matchMedia: mediaLight });
    const root = shell.root as FakeEl;
    const themeBtn = byClass(root, "shell-theme-btn");

    themeBtn.onclick?.();
    assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
    assert.equal(shell.getState().theme, "dark");
    assert.equal(themeBtn.getAttribute("aria-label"), "切换至浅色模式");
    assert.equal(themeBtn.title, "切换至浅色模式");
    assert.equal(byClass(themeBtn, "shell-theme-icon").children[0]?.getAttribute("data-icon"), "sun");
    assert.equal(themeBtn.textContent.includes("浅色模式"), true);
    assert.deepEqual(storage.writes, [{ key: THEME_STORAGE_KEY, value: "dark" }]);

    themeBtn.onclick?.();
    assert.equal(doc.documentElement.getAttribute("data-theme"), "light");
    assert.equal(shell.getState().theme, "light");
    assert.equal(themeBtn.getAttribute("aria-label"), "切换至深色模式");
    assert.equal(byClass(themeBtn, "shell-theme-icon").children[0]?.getAttribute("data-icon"), "moon");
    assert.equal(byClass(themeBtn, "shell-theme-icon").children.length, 1, "图标随主题替换而非叠加");
    assert.deepEqual(storage.writes[1], { key: THEME_STORAGE_KEY, value: "light" });

    // 主界面顶栏主题钮与侧栏主题钮同步
    const topbarThemeBtn = byClass(root, "shell-topbar-theme-btn");
    topbarThemeBtn.onclick?.();
    assert.equal(shell.getState().theme, "dark");
    assert.equal(byClass(topbarThemeBtn, "shell-topbar-theme-icon").children[0]?.getAttribute("data-icon"), "sun");
    assert.equal(byClass(themeBtn, "shell-theme-icon").children[0]?.getAttribute("data-icon"), "sun");
  });

  it("setTheme 只接受 light / dark，非法值零副作用", () => {
    const storage = new FakeStorage();
    const doc = new FakeDoc();
    const { shell } = createShell({ storage, doc });
    const setTheme = shell.setTheme as (next: string) => void;

    shell.setTheme("dark");
    assert.equal(shell.getState().theme, "dark");
    assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
    assert.deepEqual(storage.writes, [{ key: THEME_STORAGE_KEY, value: "dark" }]);

    for (const bogus of ["purple", "", "Dark", "auto"]) {
      assert.doesNotThrow(() => setTheme(bogus));
      assert.equal(shell.getState().theme, "dark", `非法值 ${bogus} 不得改变主题`);
      assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
    }
    assert.equal(storage.writes.length, 1);
  });

  it("存储抛错时主题切换只保留内存态", () => {
    const { shell } = createShell({ storage: new ThrowingStorage() });
    assert.doesNotThrow(() => shell.setTheme("dark"));
    assert.equal(shell.getState().theme, "dark");
  });

  it("未注入 doc 时主题切换不抛错", () => {
    const shell = createAppShell({ el: makeEl(), storage: new FakeStorage(), doc: null });
    assert.doesNotThrow(() => shell.setTheme("dark"));
    assert.equal(shell.getState().theme, "dark");
  });

  it("meta[name=color-scheme] 未存储时保持 light dark，显式主题与 setTheme 同步更新", () => {
    class MetaFakeDoc extends FakeDoc {
      readonly meta = {
        content: "light dark",
        setAttribute(name: string, value: string): void {
          if (name === "content") this.content = value;
        },
      };
      querySelector(selector: string): typeof this.meta | null {
        return selector === 'meta[name="color-scheme"]' ? this.meta : null;
      }
    }

    const doc = new MetaFakeDoc();
    const storage = new FakeStorage();
    const { shell } = createShell({ storage, doc, matchMedia: mediaDark });
    assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
    assert.equal(doc.meta.content, "light dark", "未存储显式主题时应保留 light dark");

    shell.setTheme("dark");
    assert.equal(doc.meta.content, "dark");
    shell.setTheme("light");
    assert.equal(doc.meta.content, "light");

    const storedDoc = new MetaFakeDoc();
    const stored = new FakeStorage({ [THEME_STORAGE_KEY]: "dark" });
    createShell({ storage: stored, doc: storedDoc, matchMedia: mediaLight });
    assert.equal(storedDoc.documentElement.getAttribute("data-theme"), "dark");
    assert.equal(storedDoc.meta.content, "dark", "已存储显式主题时初始化即同步 meta");
  });
});
