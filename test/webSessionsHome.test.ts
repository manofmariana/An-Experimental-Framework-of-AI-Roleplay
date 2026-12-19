/**
 * 主页与会话页单元测试（unit 层：严格零 IO、零网络、无 jsdom）。
 *
 * 纯 fake DOM + fake api 覆盖：
 * - 会话页按世界包分组、原生 / 已修改（含改动域）/ 原包缺失徽记、搜索过滤；
 * - 进行中会话的删除二次确认、DELETE 请求、409 SESSION_BUSY 原位提示；
 * - 详情四视图（概览/归档/缓存表/状态快照）与缓存表的纯 el 构建；
 * - 主页活跃存档 Hero、世界包卡片、最近存档、四 Agent 模型绑定概览；
 * - 两页源码零 innerHTML / alert / confirm 静态检查。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error 页面模块无类型声明文件（浏览器 JS 模块）
import { renderHome } from "../web/pages/home.js";
// @ts-expect-error 页面模块无类型声明文件（浏览器 JS 模块）
import { groupRunsByWorldSet, matchesSessionQuery, renderSessions } from "../web/pages/sessions.js";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

// ---------------------------------------------------------------------------
// 极简 fake DOM
// ---------------------------------------------------------------------------

type Listener = (event: any) => void;

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private read(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  add(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.add(token);
    this.node.className = [...set].join(" ");
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.delete(token);
    this.node.className = [...set].join(" ");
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
  open = false;
  type = "";
  title = "";
  value = "";
  placeholder = "";
  checked = false;
  readOnly = false;
  selected = false;
  tabIndex = 0;
  readonly style = new FakeStyle();
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((event?: any) => unknown) | null = null;
  oninput: ((event?: any) => unknown) | null = null;
  onchange: ((event?: any) => unknown) | null = null;
  onkeydown: ((event?: any) => unknown) | null = null;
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
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  addEventListener(_type: string, _listener: Listener): void {}
  removeEventListener(_type: string, _listener: Listener): void {}
  focus(): void {}
}

function makeEl() {
  return (tag: string, className?: string | null, text?: string): FakeEl => {
    const node = new FakeEl(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
}

const el = makeEl();

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function byClass(root: FakeEl, token: string): FakeEl | undefined {
  return walk(root).find((node) => node.classList.contains(token));
}

function byClassAll(root: FakeEl, token: string): FakeEl[] {
  return walk(root).filter((node) => node.classList.contains(token));
}

function byTag(root: FakeEl, tag: string): FakeEl[] {
  return walk(root).filter((node) => node.tag === tag);
}

function click(node: FakeEl): void {
  node.onclick?.({ stopPropagation() {}, preventDefault() {} });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  await flush();
  await flush();
  await flush();
}

class FakeStorage {
  readonly writes: Array<{ key: string; value: string }> = [];
  getItem(_key: string): string | null {
    return null;
  }
  setItem(key: string, value: string): void {
    this.writes.push({ key, value });
  }
}

// ---------------------------------------------------------------------------
// fake api
// ---------------------------------------------------------------------------

type ApiCall = { path: string; method: string; body: any; options: any };

function makeApi(handler: (path: string, method: string, body: any) => unknown) {
  const calls: ApiCall[] = [];
  const api = async (path: string, method = "GET", body?: unknown, options?: unknown) => {
    calls.push({ path, method, body, options });
    return handler(path, method, body);
  };
  return { api, calls };
}

function apiError(code: string, message: string): Error {
  const error = new Error(message);
  (error as Error & { code?: string }).code = code;
  return error;
}

const RUNS = [
  {
    id: "r1",
    alias: "旧档",
    mtimeMs: 1_700_000_000_000,
    worldSetId: "alpha",
    packStatus: "native",
    modifiedDomains: [],
  },
  {
    id: "r2",
    alias: "进行中档",
    mtimeMs: 1_700_000_200_000,
    worldSetId: "alpha",
    packStatus: "modified",
    modifiedDomains: ["sys", "prompts"],
  },
  {
    id: "r3",
    alias: "失包档",
    mtimeMs: 1_700_000_100_000,
    worldSetId: "gone",
    packStatus: "pack_missing",
    modifiedDomains: [],
  },
];

const CONFIG_VIEW = {
  presets: [
    { id: "p1", name: "DeepSeek", provider: "deepseek", model: "deepseek-chat" },
    { id: "p2", name: "Claude", provider: "anthropic", model: "claude-3-5-sonnet" },
  ],
  settings: { agentPresets: { character: "p1", gm: "p2" } },
};

function detailRoutes(path: string): unknown {
  if (path.endsWith("/events")) {
    return { events: [{ id: { value: "e1" }, seq: { value: 1 }, content: { value: "开场" } }] };
  }
  if (path.endsWith("/world")) {
    return {
      world: {
        time: { clock: { value: 570 } },
        calendars: [
          {
            name: { value: "安历" },
            T: [
              { name: { value: "年" }, value: { value: 1 } },
              { name: { value: "月" }, value: { value: 2 } },
              { name: { value: "日" }, value: { value: 3 } },
            ],
          },
        ],
      },
    };
  }
  if (path.endsWith("/characters")) return { characters: { C0: { name: "旅人" } } };
  if (path.endsWith("/archive")) return { entries: [{ seq: 1, kind: "prose", edited: true }] };
  if (path.endsWith("/sys")) return { pipeline: { seq: 9, phase: "await_player" } };
  if (path.endsWith("/stats")) return [{ turn: 1, agent: "gm", hit: 3, miss: 1, output: 128 }];
  throw apiError("NOT_FOUND", `未知路径 ${path}`);
}

// ---------------------------------------------------------------------------
// 纯逻辑
// ---------------------------------------------------------------------------

describe("会话列表纯逻辑", () => {
  it("按世界包分组：已声明包优先，未声明包（原包缺失）排在后面，只保留有存档的组", () => {
    const groups = groupRunsByWorldSet(RUNS, ["alpha", "beta", "gone"]);
    assert.deepEqual(
      groups.map((group: any) => [group.worldSetId, group.runs.length]),
      [
        ["alpha", 2],
        ["gone", 1],
      ],
    );
  });

  it("搜索匹配别名 / ID / 世界包名", () => {
    assert.equal(matchesSessionQuery(RUNS[1], ""), true);
    assert.equal(matchesSessionQuery(RUNS[1], "进行中"), true);
    assert.equal(matchesSessionQuery(RUNS[1], "r2"), true);
    assert.equal(matchesSessionQuery(RUNS[1], "alpha"), true);
    assert.equal(matchesSessionQuery(RUNS[1], "不存在"), false);
  });
});

// ---------------------------------------------------------------------------
// 会话页渲染
// ---------------------------------------------------------------------------

describe("会话页主从工作台", () => {
  it("按世界包分组，并渲染进行中 / 原生 / 已修改 / 原包缺失徽记", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      return detailRoutes(path);
    });
    let topbar: any = null;
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: (slots: any) => {
        topbar = slots;
      },
      storage: new FakeStorage(),
    });

    assert.equal(root.id, "sessions");
    assert.ok(root.classList.contains("sessions-page"));
    assert.equal(topbar.left.textContent, "共 3 个存档 · 2 个世界包");

    const groups = byClassAll(root, "sessions-group");
    assert.equal(groups.length, 2, "只有有存档的世界包成组");
    assert.deepEqual(
      groups.map((group) => group.getAttribute("data-world-set")),
      ["alpha", "gone"],
    );

    const alphaCards = byClassAll(groups[0]!, "session-card");
    assert.equal(alphaCards.length, 2);
    assert.equal(alphaCards[0]!.getAttribute("data-run-id"), "r1");
    assert.equal(alphaCards[0]!.classList.contains("is-active"), false);
    assert.equal(alphaCards[1]!.classList.contains("is-active"), true);

    const activeCard = alphaCards[1]!;
    assert.match(activeCard.textContent, /进行中/);
    assert.match(activeCard.textContent, /已修改/);
    assert.match(activeCard.textContent, /sys · prompts/);
    assert.match(activeCard.textContent, /进行中档/);

    assert.match(alphaCards[0]!.textContent, /原生/);
    assert.doesNotMatch(alphaCards[0]!.textContent, /已修改/);

    const missingCard = byClassAll(groups[1]!, "session-card")[0]!;
    assert.match(missingCard.textContent, /原包缺失/);
    assert.equal(byClass(missingCard, "of-badge--danger")?.textContent, "原包缺失");
  });

  it("搜索框按别名 / ID / 世界包实时过滤", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: null, runs: RUNS };
      return detailRoutes(path);
    });
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      storage: new FakeStorage(),
    });

    const search = byClass(root, "of-input") as FakeEl;
    assert.equal(search.type, "search");
    search.value = "失包";
    search.oninput?.({});
    assert.equal(byClassAll(root, "session-card").length, 1);
    assert.match(byClass(root, "session-card")!.textContent, /失包档/);

    search.value = "alpha";
    search.oninput?.({});
    assert.equal(byClassAll(root, "session-card").length, 2);
  });

  it("删除进行中会话：醒目二次确认 + DELETE 请求 + 刷新列表", async () => {
    let deleted = false;
    const { api, calls } = makeApi((path, method) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: deleted ? RUNS.filter((run) => run.id !== "r2") : RUNS };
      if (method === "DELETE" && path === "/api/sessions/r2") {
        deleted = true;
        return {};
      }
      return detailRoutes(path);
    });
    const modalRoot = el("div");
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      mountModal: (node: any) => modalRoot.appendChild(node),
      storage: new FakeStorage(),
    });

    const activeCard = byClassAll(root, "session-card").find((card) => card.getAttribute("data-run-id") === "r2")!;
    const deleteButton = walk(activeCard).find(
      (node) => node.tag === "button" && node.textContent.includes("删除"),
    )!;
    assert.equal(deleteButton.disabled, false, "进行中会话的删除钮不得禁用");
    click(deleteButton);

    const overlay = byClass(modalRoot, "of-modal-overlay")!;
    assert.ok(overlay, "应弹出二次确认 modal");
    assert.match(overlay.textContent, /正在进行中/);
    assert.match(overlay.textContent, /删除后将退出当前会话且不可恢复/);

    const confirm = walk(overlay).find(
      (node) => node.tag === "button" && node.textContent.includes("删除") && !node.classList.contains("of-modal-close"),
    )!;
    click(confirm);
    await settle();

    const deleteCall = calls.find((call) => call.method === "DELETE" && call.path === "/api/sessions/r2");
    assert.ok(deleteCall, "确认后应发出 DELETE /api/sessions/r2");
    assert.equal(byClassAll(root, "session-card").length, 2, "删除后列表刷新为 2 条");
    assert.equal(byClass(modalRoot, "of-modal-overlay"), undefined, "成功后 modal 关闭");
  });

  it("409 SESSION_BUSY 原位提示，不关闭 modal", async () => {
    const { api } = makeApi((path, method) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      if (method === "DELETE") throw apiError("SESSION_BUSY", "session busy");
      return detailRoutes(path);
    });
    const modalRoot = el("div");
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      mountModal: (node: any) => modalRoot.appendChild(node),
      storage: new FakeStorage(),
    });

    const activeCard = byClassAll(root, "session-card").find((card) => card.getAttribute("data-run-id") === "r2")!;
    const deleteButton = walk(activeCard).find(
      (node) => node.tag === "button" && node.textContent.includes("删除"),
    )!;
    click(deleteButton);
    const overlay = byClass(modalRoot, "of-modal-overlay")!;
    const confirm = walk(overlay).find(
      (node) => node.tag === "button" && node.textContent.includes("删除") && !node.classList.contains("of-modal-close"),
    )!;
    click(confirm);
    await settle();

    assert.match(overlay.textContent, /LLM 运行中，请先停止生成再删除/);
    assert.ok(byClass(modalRoot, "of-modal-overlay"), "失败时 modal 保持打开");
  });

  it("详情四视图：概览 / 归档 / 缓存表 / 状态快照", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      return detailRoutes(path);
    });
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      storage: new FakeStorage(),
    });

    const card = byClassAll(root, "session-card").find((node) => node.getAttribute("data-run-id") === "r1")!;
    click(card);
    await settle();

    const detail = byClass(root, "sessions-detail-pane")!;
    assert.match(detail.textContent, /事件时间线（1）/);
    assert.match(detail.textContent, /世界时间：1年2月3日/, "多历法优先读 calendars[0] 的 T[]");
    assert.match(detail.textContent, /开场/);

    const segmented = byClass(detail, "of-segmented")!;
    const segment = (label: string) =>
      walk(segmented).find((node) => node.tag === "button" && node.textContent === label)!;

    click(segment("归档步骤"));
    assert.match(detail.textContent, /seq 1/);
    assert.match(detail.textContent, /已编辑/);

    click(segment("缓存统计"));
    const table = byClass(detail, "sessions-stats-table")!;
    assert.ok(table, "缓存统计用 table 构建");
    assert.ok(byTag(table, "thead").length === 1);
    assert.deepEqual(
      byTag(table, "th").map((cell) => cell.textContent),
      ["轮", "agent", "hit", "miss", "命中率", "output"],
    );
    assert.match(table.textContent, /75\.0%/);

    click(segment("状态快照"));
    const snapshots = byClassAll(detail, "sessions-snapshot");
    assert.equal(snapshots.length, 3);
    assert.deepEqual(
      snapshots.map((node) => node.getAttribute("data-snapshot")),
      ["world", "pipeline", "characters"],
    );
  });

  it("世界时间：历法 format 优先于 T[] 拼装", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      if (path.endsWith("/world")) {
        return {
          world: {
            calendars: [
              {
                name: { value: "公约历" },
                format: { value: "公约 3021 年" },
                T: [
                  { name: { value: "年" }, value: { value: 9 } },
                  { name: { value: "月" }, value: { value: 9 } },
                ],
              },
            ],
          },
        };
      }
      return detailRoutes(path);
    });
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      storage: new FakeStorage(),
    });
    const card = byClassAll(root, "session-card").find((node) => node.getAttribute("data-run-id") === "r1")!;
    click(card);
    await settle();
    const detail = byClass(root, "sessions-detail-pane")!;
    assert.match(detail.textContent, /世界时间：公约 3021 年/);
  });

  it("世界时间：无历法时由 world.time.clock 兜底，无数据为占位符", async () => {
    const clockWorld = { world: { time: { clock: { value: 1440 + 570 } } } };
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      if (path.endsWith("/world")) return clockWorld;
      return detailRoutes(path);
    });
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      storage: new FakeStorage(),
    });
    const card = byClassAll(root, "session-card").find((node) => node.getAttribute("data-run-id") === "r1")!;
    click(card);
    await settle();
    const detail = byClass(root, "sessions-detail-pane")!;
    assert.match(detail.textContent, /世界时间：第 2 天 09:30（2010 分钟）/);
  });

  it("世界时间：world 无时间数据时显示占位符", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta", "gone"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      if (path.endsWith("/world")) return { world: {} };
      return detailRoutes(path);
    });
    const root = el("div");
    await renderSessions(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: () => {},
      storage: new FakeStorage(),
    });
    const card = byClassAll(root, "session-card").find((node) => node.getAttribute("data-run-id") === "r1")!;
    click(card);
    await settle();
    const detail = byClass(root, "sessions-detail-pane")!;
    assert.match(detail.textContent, /世界时间：—/);
  });
});

// ---------------------------------------------------------------------------
// 主页渲染
// ---------------------------------------------------------------------------

describe("主页", () => {
  function homeDeps(overrides: Record<string, unknown> = {}) {
    const storage = new FakeStorage();
    const navCalls: string[] = [];
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha", "beta"] };
      if (path === "/api/sessions") return { active: "r2", runs: RUNS };
      if (path === "/api/config") return CONFIG_VIEW;
      throw apiError("NOT_FOUND", `未知路径 ${path}`);
    });
    let topbar: any = null;
    return {
      storage,
      navCalls,
      api,
      getTopbar: () => topbar,
      deps: {
        el,
        api,
        navigate: async (name: string) => {
          navCalls.push(name);
        },
        setTopbarSlot: (slots: any) => {
          topbar = slots;
        },
        getSessionState: () => ({ connection: "open", runId: "r2" }),
        sendSessionCommand: async () => ({}),
        mountModal: () => {},
        storage,
        ...overrides,
      },
    };
  }

  it("Hero 显示活跃存档与世界包，顶栏含欢迎语与新建/刷新", async () => {
    const { deps, getTopbar } = homeDeps();
    const root = el("div");
    await renderHome(root, deps);

    assert.equal(root.id, "home");
    assert.ok(root.classList.contains("home-page"));

    const hero = byClass(root, "home-hero")!;
    assert.match(hero.textContent, /进行中档/);
    assert.match(hero.textContent, /alpha/);
    assert.match(hero.textContent, /继续游玩/);
    assert.match(hero.textContent, /新建会话/);

    const topbar = getTopbar();
    assert.match(topbar.left.textContent, /欢迎回来/);
    assert.match(topbar.left.textContent, /已连接/);
    assert.equal(topbar.right.length, 2);
    assert.match(topbar.right[0].textContent, /新建会话/);
    assert.match(topbar.right[1].textContent, /刷新/);
  });

  it("主菜单入口提供直达存档、世界、角色、提示词与系统配置的按钮", async () => {
    const { deps, navCalls } = homeDeps();
    const root = el("div");
    await renderHome(root, deps);

    const cards = byClassAll(root, "home-menu-card");
    assert.deepEqual(
      cards.map((card) => card.getAttribute("data-nav-target")),
      ["sessions", "world", "characters", "prompts", "config"],
    );
    click(cards[1]!);
    click(cards[4]!);
    assert.deepEqual(navCalls, ["world", "config"]);
    assert.ok(cards[4]!.classList.contains("is-warning"), "存在未配置模块时配置入口标黄提醒");
  });

  it("世界包陈列架展示每包存档数，作者按钮先写 selectedWorldSet 再导航", async () => {
    const { deps, storage, navCalls } = homeDeps();
    const root = el("div");
    await renderHome(root, deps);

    const cards = byClassAll(root, "home-pack-card");
    assert.equal(cards.length, 2);
    assert.deepEqual(
      cards.map((card) => card.getAttribute("data-world-set")),
      ["alpha", "beta"],
    );
    assert.match(cards[0]!.textContent, /2 个存档/);
    assert.match(cards[1]!.textContent, /0 个存档/);

    const worldButton = walk(cards[0]!).find((node) => node.tag === "button" && node.textContent === "世界")!;
    click(worldButton);
    assert.deepEqual(storage.writes.at(-1), { key: "ofair.selectedWorldSet", value: "alpha" });
    assert.equal(navCalls.at(-1), "world");

    const promptsButton = walk(cards[1]!).find((node) => node.tag === "button" && node.textContent === "提示词")!;
    click(promptsButton);
    assert.deepEqual(storage.writes.at(-1), { key: "ofair.selectedWorldSet", value: "beta" });
    assert.equal(navCalls.at(-1), "prompts");
  });

  it("最近存档最多 5 条、按时间倒序，并显示包状态徽记", async () => {
    const { deps } = homeDeps();
    const root = el("div");
    await renderHome(root, deps);

    const rows = byClassAll(root, "home-recent-row");
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((row) => row.getAttribute("data-run-id")),
      ["r2", "r3", "r1"],
    );
    assert.match(rows[0]!.textContent, /进行中/);
    assert.match(rows[0]!.textContent, /已修改/);
    assert.match(rows[1]!.textContent, /原包缺失/);
    assert.match(rows[2]!.textContent, /原生/);
  });

  it("模型分配概览展示四个功能模块的预设 / 协议 / 模型，未配置项高亮并给前往配置", async () => {
    const { deps } = homeDeps();
    const root = el("div");
    await renderHome(root, deps);

    assert.match(byClass(root, "home-models")!.textContent, /模型分配概览/);
    assert.doesNotMatch(byClass(root, "home-models")!.textContent, /Agent/);

    const models = byClassAll(root, "home-model-card");
    assert.equal(models.length, 4);
    const byKind = (kind: string) => models.find((node) => node.getAttribute("data-agent-kind") === kind)!;

    assert.match(byKind("character").textContent, /角色/);
    assert.match(byKind("character").textContent, /DeepSeek/);
    assert.match(byKind("character").textContent, /openai/);
    assert.match(byKind("character").textContent, /deepseek-chat/);

    assert.match(byKind("gm").textContent, /Claude/);
    assert.match(byKind("gm").textContent, /anthropic/);

    assert.match(byKind("skill").textContent, /跟随 GM/);

    assert.ok(byKind("prose").classList.contains("is-warning"));
    assert.match(byKind("prose").textContent, /未配置/);
    assert.ok(
      walk(byKind("prose")).some((node) => node.tag === "button" && node.textContent.includes("前往配置")),
    );
  });

  it("单卡降级：配置失败不阻断世界包与最近存档", async () => {
    const { api } = makeApi((path) => {
      if (path === "/api/worlds") return { sets: ["alpha"] };
      if (path === "/api/sessions") return { active: null, runs: RUNS };
      if (path === "/api/config") throw apiError("CONFIG_UNAVAILABLE", "配置炸了");
      throw apiError("NOT_FOUND", path);
    });
    let topbar: any = null;
    const root = el("div");
    await renderHome(root, {
      el,
      api,
      navigate: async () => {},
      setTopbarSlot: (slots: any) => {
        topbar = slots;
      },
      getSessionState: () => ({ connection: "closed" }),
      sendSessionCommand: async () => ({}),
      storage: new FakeStorage(),
    });

    assert.match(topbar.left.textContent, /未连接/);
    assert.equal(byClassAll(root, "home-pack-card").length, 1);
    assert.equal(byClassAll(root, "home-recent-row").length, 3);
    assert.match(byClass(root, "home-models")!.textContent, /配置读取失败/);
  });
});

// ---------------------------------------------------------------------------
// 静态契约
// ---------------------------------------------------------------------------

describe("前端冻结契约（会话页 / 主页）", () => {
  const sources = ["pages/home.js", "pages/sessions.js"].map((relative) => ({
    relative,
    source: fs.readFileSync(path.join(WEB_DIR, relative), "utf8"),
  }));

  it("零 innerHTML", () => {
    for (const { relative, source } of sources) {
      assert.doesNotMatch(source, /\.innerHTML\b/, `${relative} 不得使用 innerHTML`);
      assert.doesNotMatch(source, /insertAdjacentHTML/, `${relative} 不得使用 insertAdjacentHTML`);
    }
  });

  it("零 alert / confirm", () => {
    for (const { relative, source } of sources) {
      assert.doesNotMatch(source, /\balert\s*\(/, `${relative} 不得调用 alert()`);
      assert.doesNotMatch(source, /(?<![\w.])confirm\s*\(/, `${relative} 不得调用 confirm()`);
    }
  });

  it("会话页删除通道只走 createModal 二次确认 + DELETE 端点", () => {
    const source = fs.readFileSync(path.join(WEB_DIR, "pages/sessions.js"), "utf8");
    assert.match(source, /createModal\(/);
    assert.match(source, /SESSION_BUSY/);
    assert.match(source, /`\/api\/sessions\/\$\{encodeURIComponent\(runId\)\}`/);
  });

  it("配置页与主页不再出现「Agent 绑定」或 activation 称呼", () => {
    for (const relative of ["pages/config.js", "pages/home.js"]) {
      const source = fs.readFileSync(path.join(WEB_DIR, relative), "utf8");
      assert.doesNotMatch(source, /Agent\s*绑定/, `${relative} 仍出现「Agent 绑定」`);
      assert.doesNotMatch(source, /activation/i, `${relative} 仍出现 activation`);
      assert.doesNotMatch(source, /绑定/, `${relative} 仍出现「绑定」旧称呼`);
    }
  });

  it("配置页四区分段使用「模型分配」并保留 API 连接与预设 / 密钥库 / 运行设置", () => {
    const source = fs.readFileSync(path.join(WEB_DIR, "pages/config.js"), "utf8");
    for (const label of ["API 连接与预设", "模型分配", "密钥库", "运行设置"]) {
      assert.match(source, new RegExp(label), `配置页缺少分区「${label}」`);
    }
    assert.match(source, /为角色、次级单位、GM、正文、通用生成五个功能模块分别指定模型预设；保存即热生效。/);
  });
});

describe("布局样式契约（主页 / 会话页 / 溢出面板 / 配置页预留）", () => {
  const css = fs.readFileSync(path.join(WEB_DIR, "style.css"), "utf8");

  function hasClass(className: string): boolean {
    return new RegExp(`\\.${className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(css);
  }

  it("四组类名都有样式落点", () => {
    for (const className of [
      "home-page",
      "home-hero",
      "home-pack-grid",
      "home-recent-row",
      "home-model-grid",
      "sessions-page",
      "sessions-workbench",
      "sessions-list-pane",
      "sessions-detail-pane",
      "session-card",
      "overflow-panel",
      "overflow-candidate",
      "overflow-actions",
      "cfg-workbench",
      "cfg-grid",
      "cfg-card",
      "cfg-preset-list",
      "cfg-form-grid",
      "cfg-row",
      "cfg-status-bar",
    ]) {
      assert.ok(hasClass(className), `style.css 缺少 .${className}`);
    }
  });

  it("会话页满高主从：两栏 + 拖动柄 + 窄屏纵向堆叠且隐藏拖动柄", () => {
    assert.match(css, /#content\.shell-content:has\(> #sessions\)\s*\{[^}]*overflow:\s*hidden/);
    assert.match(css, /\.sessions-workbench\s*\{[^}]*display:\s*flex/);
    assert.match(css, /\.sessions-list-pane\s*\{[^}]*width:\s*var\(--sessions-list-width/);
    assert.match(css, /\.sessions-detail-pane\s*\{[^}]*min-height:\s*0/);

    const narrow = css.slice(css.lastIndexOf("@media (max-width: 899px)"));
    assert.match(narrow, /\.sessions-workbench\s*\{[^}]*flex-direction:\s*column/);
    assert.match(narrow, /\.sessions-splitter\s*\{[^}]*display:\s*none/);
    assert.match(narrow, /\.sessions-list-pane\s*\{[^}]*width:\s*100%/);
    assert.match(narrow, /\.home-pack-grid,[\s\S]*?grid-template-columns:\s*1fr/);
  });

  it("零裸色值契约由 webCssTokensContract 守护，本页样式只引用令牌", () => {
    const newRules = css.slice(css.indexOf("主页（默认首屏）"));
    assert.ok(newRules.length > 0);
    assert.doesNotMatch(newRules, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(newRules, /\b(?:rgb|rgba|hsl|hsla)\s*\(/);
  });
});
