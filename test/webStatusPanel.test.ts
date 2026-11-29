/**
 * web/views/status-panel.js 单元测试（unit 层：零 IO）：
 * 视角工具条（默认拟真、无玩家置灰并强制全知）、denied 模糊条点击揭示、切全知解除模糊、
 * 重渲增删末端、树滚动位置保持（同一树节点）/换 runId 回顶与清揭示、折叠状态记忆、
 * 无会话占位、只读（不暴露命令端口）、视角偏好持久化。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStatusMode, createStatusPanel } from "../web/views/status-panel.js";
import type { StatusModeStorage } from "../web/views/status-panel.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖状态面板用到的 DOM 面：classList/open/scrollTop/style）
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
  parent: FakeEl | null = null;
  onclick: ((e?: any) => unknown) | null = null;
  private text = "";
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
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

function hasClass(node: FakeEl, token: string): boolean {
  return node.classList.contains(token);
}

/** key 卡片（status-key 文本命中后取父卡片）。 */
function cardOfKey(root: FakeEl, key: string): FakeEl {
  const keyNode = walk(root).find((n) => hasClass(n, "status-key") && n.textContent === key);
  assert.ok(keyNode, `未找到卡片键「${key}」`);
  assert.ok(keyNode.parent, "卡片键没有父节点");
  return keyNode.parent;
}

/** 按 summary 文本取 details 菜单。 */
function menuOfLabel(root: FakeEl, label: string): FakeEl {
  const summary = walk(root).find((n) => n.tag === "summary" && n.textContent === label);
  assert.ok(summary, `未找到菜单「${label}」`);
  assert.ok(summary.parent, "summary 没有父节点");
  return summary.parent;
}

/** 内容树（工具条之后的第二个子节点）。 */
function treeOf(panel: ReturnType<typeof createStatusPanel>): FakeEl {
  return panel.root.children[1]!;
}

const shell = (value: unknown) => ({ value, tags: [] });

function memoryStorage(): StatusModeStorage & { has(key: string): boolean } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    has: (key: string) => map.has(key),
  };
}

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    runId: "000001",
    world: { hp: shell(10), time: { h: shell(9) } },
    characters: { C1001: { name: shell("甲"), group: shell(1), timer: shell(90) } },
    events: [],
    status: { playerCid: "C1001", denied: ["world.hp"] },
    ...overrides,
  };
}

function makePanel(state: any, storage = memoryStorage()) {
  const mode = createStatusMode({ storage });
  const panel = createStatusPanel({ el: fakeEl, getState: () => state, mode });
  return { panel, mode, storage };
}

describe("状态面板：视角工具条", () => {
  it("默认拟真；有玩家时拟真可点、提示隐藏", () => {
    const { panel } = makePanel(makeState());
    const realistic = findByText(panel.root, "button", "拟真");
    const omniscient = findByText(panel.root, "button", "全知");
    assert.equal(hasClass(realistic, "active"), true);
    assert.equal(hasClass(omniscient, "active"), false);
    assert.equal(realistic.disabled, false);
    const hint = walk(panel.root).find((n) => hasClass(n, "status-hint"));
    assert.ok(hint, "工具条应有提示节点");
    assert.equal(hint.hidden, true);
  });

  it("无玩家角色：拟真 disabled、强制全知、显示提示", () => {
    const { panel } = makePanel(makeState({ status: null }));
    const realistic = findByText(panel.root, "button", "拟真");
    const omniscient = findByText(panel.root, "button", "全知");
    assert.equal(realistic.disabled, true);
    assert.equal(hasClass(realistic, "active"), false);
    assert.equal(hasClass(omniscient, "active"), true);
    const hint = walk(panel.root).find((n) => hasClass(n, "status-hint"));
    assert.ok(hint);
    assert.equal(hint.hidden, false);
    assert.equal(hint.textContent, "无玩家角色，拟真不可用");
  });

  it("bottom zone 不渲染工具条，根节点只有内容树", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    const panel = createStatusPanel({ el: fakeEl, getState: () => makeState(), mode, zone: "bottom" });
    assert.equal(panel.root.children.length, 1);
    assert.equal(panel.root.children[0]!.className, "status-tree");
  });
});

describe("状态面板：denied 模糊与视角切换", () => {
  it("denied 卡片带 status-denied；点击揭示/再点收起", () => {
    const { panel } = makePanel(makeState());
    const card = cardOfKey(panel.root, "hp");
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), false);

    card.onclick!();
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), true);

    card.onclick!();
    assert.equal(hasClass(card, "status-revealed"), false);
  });

  it("非 denied 卡片不带点击揭示", () => {
    const { panel } = makePanel(makeState());
    const card = cardOfKey(panel.root, "h");
    assert.equal(hasClass(card, "status-denied"), false);
    assert.equal(card.onclick, null);
  });

  it("切全知后重渲：同一路径卡片不再 denied；切回拟真恢复模糊", () => {
    const { panel, mode } = makePanel(makeState());
    findByText(panel.root, "button", "全知").onclick!();
    assert.equal(mode.get(), "omniscient");
    assert.equal(hasClass(findByText(panel.root, "button", "全知"), "active"), true);
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), false);

    findByText(panel.root, "button", "拟真").onclick!();
    assert.equal(mode.get(), "realistic");
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), true);
  });
});

describe("状态面板：重渲与树状态", () => {
  it("render() 后新增末端出现、删除末端消失", () => {
    const state = makeState();
    const { panel } = makePanel(state);
    assert.equal(
      walk(panel.root).some((n) => n.textContent === "紧张"),
      false,
    );
    (state.world as Record<string, unknown>).mood = shell("紧张");
    panel.render();
    assert.ok(walk(panel.root).some((n) => n.textContent === "紧张"));
    delete (state.world as Record<string, unknown>).mood;
    panel.render();
    assert.equal(
      walk(panel.root).some((n) => n.textContent === "紧张"),
      false,
    );
  });

  it("重渲保持 tree.scrollTop（树节点同一实例）；换 runId 回顶并清揭示记忆", () => {
    const state = makeState();
    const { panel } = makePanel(state);
    const tree = treeOf(panel);
    tree.scrollTop = 42;

    cardOfKey(panel.root, "hp").onclick!();
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), true);

    (state.world as Record<string, unknown>).mood = shell("紧张");
    panel.render();
    assert.equal(treeOf(panel), tree, "树节点保持同一实例");
    assert.equal(tree.scrollTop, 42);
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), true, "同 run 保持揭示");

    state.runId = "000002";
    panel.render();
    assert.equal(tree.scrollTop, 0, "换 run 回顶");
    assert.equal(
      hasClass(cardOfKey(panel.root, "hp"), "status-revealed"),
      false,
      "换 run 清揭示记忆",
    );
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), true);
  });

  it("根默认展开、嵌套默认收起；用户折叠/展开状态重渲保持", () => {
    const { panel } = makePanel(makeState());
    const world = menuOfLabel(panel.root, "世界");
    const time = menuOfLabel(panel.root, "time");
    assert.equal(world.open, true);
    assert.equal(time.open, false);

    // 展开嵌套 time，折叠根 world
    findByText(panel.root, "summary", "time").onclick!();
    assert.equal(menuOfLabel(panel.root, "time").open, true);
    findByText(panel.root, "summary", "世界").onclick!();
    assert.equal(menuOfLabel(panel.root, "世界").open, false);

    panel.render();
    assert.equal(menuOfLabel(panel.root, "time").open, true, "嵌套展开记忆");
    assert.equal(menuOfLabel(panel.root, "世界").open, false, "根折叠记忆");
  });

  it("无会话 runId=null → 占位；store 就绪后 render 出树", () => {
    const state: any = { runId: null, world: null, characters: {}, status: null, events: [] };
    const { panel } = makePanel(state);
    assert.match(treeOf(panel).textContent, /数据未到/);

    state.runId = "000003";
    state.world = { hp: shell(10) };
    state.status = { playerCid: null, denied: [] };
    panel.render();
    assert.equal(
      treeOf(panel).textContent.includes("数据未到"),
      false,
    );
    assert.ok(walk(panel.root).some((n) => n.textContent === "世界"));
  });
});

describe("状态面板：只读与视角偏好持久化", () => {
  it("不暴露命令端口", () => {
    const { panel } = makePanel(makeState());
    for (const key of ["send", "sendCommand", "sendCmd", "command", "snapshot", "socket"]) {
      assert.equal(key in panel, false, `面板不应暴露 ${key}`);
    }
  });

  it("视角偏好写 localStorage（key = ofair.statusMode），新实例读取；非法值忽略", () => {
    const storage = memoryStorage();
    const mode = createStatusMode({ storage });
    assert.equal(mode.get(), "realistic");
    mode.set("omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
    assert.equal(createStatusMode({ storage }).get(), "omniscient");

    mode.set("bogus");
    assert.equal(mode.get(), "omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
  });

  it("subscribe 退订后不再被通知", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    let calls = 0;
    const unsubscribe = mode.subscribe(() => {
      calls += 1;
    });
    mode.set("omniscient");
    assert.equal(calls, 1);
    unsubscribe();
    mode.set("realistic");
    assert.equal(calls, 1);
  });
});
