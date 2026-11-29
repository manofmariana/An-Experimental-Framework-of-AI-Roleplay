/**
 * web/views/side-panel.js 单元测试（unit 层：零 IO）：
 * 只读侧栏——head 页签 + side-body（状态面板 / 事件 pre）两子区；页签切换只换显示区与
 * 文本；状态页渲染结构树（世界/角色/timer 格式化）而非 JSON；视图不持有命令通道，
 * 页签点击不改 store；会话未建立时两区各自占位。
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

const shell = (value: unknown) => ({ value, tags: [] });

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

/** 状态面板根（side-body 第一个子节点）与事件 pre（第二个）。 */
function statusRootOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return bodyOf(panel).children[0]!;
}

function eventsPreOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return bodyOf(panel).children[1]!;
}

/** 状态面板内容树（工具条之后的第二个子节点）。 */
function statusTreeOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return statusRootOf(panel).children[1]!;
}

describe("只读侧栏（状态 / 事件）", () => {
  it("默认事件视图；切状态渲染结构树（世界/角色/timer 格式化）而非 JSON；再切回事件", () => {
    const state = makeState();
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });
    const statusRoot = statusRootOf(panel);
    const pre = eventsPreOf(panel);

    assert.match(pre.textContent, /evt_1/);
    assert.equal(statusRoot.style.display, "none", "默认事件视图：状态面板隐藏");

    findByText(panel.root, "button", "状态").onclick!();
    assert.equal(statusRoot.style.display, "");
    assert.equal(pre.style.display, "none");
    const treeText = statusTreeOf(panel).textContent;
    assert.match(treeText, /世界/);
    assert.match(treeText, /C1001 · 林雾/);
    assert.match(treeText, /0年1月1日 01:30/, "timer 结构化显示");
    assert.doesNotMatch(treeText, /"C1001"/, "不再是整段 JSON");
    assert.ok(findByText(panel.root, "button", "拟真"));
    assert.ok(findByText(panel.root, "button", "全知"));

    findByText(panel.root, "button", "事件").onclick!();
    assert.match(eventsPreOf(panel).textContent, /evt_1/);
    assert.equal(panel.view(), "events");
  });

  it("会话未建立 → 事件 pre 与状态树各自占位；store 就绪后 render() 刷新", () => {
    const state: any = { runId: null, world: null, characters: {}, status: null, events: [] };
    const statusMode = createStatusMode({ storage: memoryStorage() });
    const panel = createSidePanel({ el: fakeEl, getState: () => state, statusMode });
    assert.equal(eventsPreOf(panel).textContent, "（数据未到——等待服务端推送）");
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
    assert.match(eventsPreOf(panel).textContent, /evt_2/);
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
