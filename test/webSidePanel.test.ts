/**
 * web/views/side-panel.js 单元测试（unit 层：零 IO）：
 * 只读侧栏——状态/事件页签只切视图并从 getState() 渲染；视图不持有命令通道，
 * 页签点击不改 store；会话未建立时显示占位。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSidePanel } from "../web/views/side-panel.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖侧栏用到的 DOM 面）
// ---------------------------------------------------------------------------

class FakeEl {
  readonly tag: string;
  className = "";
  private text = "";
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  onclick: ((e?: unknown) => unknown) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.text;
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

const shell = (value: unknown) => ({ value, tags: [] });

function makeState() {
  return {
    runId: "000001",
    world: { time: { y: shell(1), m: shell(1), d: shell(1), h: shell(0), min: shell(0) } },
    characters: { C1001: { name: shell("林雾"), timer: shell(90), group: shell(1) } },
    events: [{ id: shell("evt_1"), content: shell("测试事件") }],
  };
}

/** 输出区 = root 的第二个子节点（head 之后的 pre）。 */
function outOf(panel: ReturnType<typeof createSidePanel>): FakeEl {
  return panel.root.children[1]!;
}

describe("只读侧栏（状态 / 事件）", () => {
  it("默认事件视图；切状态显示角色树且 timer 结构化；再切回事件", () => {
    const state = makeState();
    const panel = createSidePanel({ el: fakeEl, getState: () => state });
    const out = outOf(panel);
    assert.match(out.textContent, /evt_1/);

    findByText(panel.root, "button", "状态").onclick!();
    assert.match(out.textContent, /"C1001"/);
    assert.match(out.textContent, /0年1月1日 01:30/);

    findByText(panel.root, "button", "事件").onclick!();
    assert.match(out.textContent, /evt_1/);
    assert.equal(panel.view(), "events");
  });

  it("会话未建立 → 占位；store 就绪后 render() 刷新", () => {
    const state: any = { runId: null, world: null, characters: {}, events: [] };
    const panel = createSidePanel({ el: fakeEl, getState: () => state });
    const out = outOf(panel);
    assert.equal(out.textContent, "（数据未到——等待服务端推送）");

    state.runId = "000002";
    state.events = [{ id: shell("evt_2") }];
    panel.render();
    assert.match(out.textContent, /evt_2/);
  });

  it("只读：页签点击不改 store，视图不暴露命令/发送端口", () => {
    const state = makeState();
    const before = JSON.stringify(state);
    const panel = createSidePanel({ el: fakeEl, getState: () => state });
    findByText(panel.root, "button", "状态").onclick!();
    findByText(panel.root, "button", "事件").onclick!();
    assert.equal(JSON.stringify(state), before);
    for (const key of ["send", "sendCommand", "sendCmd", "command"]) assert.equal(key in panel, false);
  });
});
