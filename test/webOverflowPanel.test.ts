/**
 * 溢出选择面板单元测试（unit 层：严格零 IO、零网络、无 jsdom）。
 *
 * 纯 fake DOM 覆盖三种交互策略（ask-oldest / force-choose / ask-choose）的渲染、
 * confirm / evict / skip 命令载荷、force-choose 无跳过钮、未知策略回落 ask-oldest、
 * overflow_choice_settled 按 choiceId 收口关闭、reset() 清空，以及未选中时确认钮禁用。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OVERFLOW_POLICIES,
  createOverflowPanel,
  describeOverflowResolution,
  overflowItemDetail,
  overflowItemLabel,
} from "../web/views/overflow-panel.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM：只实现面板与 createButton 触碰到的面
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

class FakeEl {
  readonly tag: string;
  className = "";
  hidden = false;
  disabled = false;
  open = false;
  type = "";
  title = "";
  readonly style: Record<string, string> = {};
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

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function byClass(root: FakeEl, token: string): FakeEl | undefined {
  return walk(root).find((node) => node.classList.contains(token));
}

function byClassAll(root: FakeEl, token: string): FakeEl[] {
  return walk(root).filter((node) => node.classList.contains(token));
}

function buttonByText(root: FakeEl, text: string): FakeEl {
  const hit = walk(root).find(
    (node) => node.tag === "button" && !node.classList.contains("overflow-candidate") && node.textContent.includes(text),
  );
  assert.ok(hit, `未找到按钮「${text}」`);
  return hit;
}

function hasButtonByText(root: FakeEl, text: string): boolean {
  return walk(root).some(
    (node) => node.tag === "button" && !node.classList.contains("overflow-candidate") && node.textContent.includes(text),
  );
}

function click(node: FakeEl): void {
  node.onclick?.({ stopPropagation() {}, preventDefault() {} });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const el = makeEl();

function makePanel() {
  const calls: Array<{ type: string; fields: Record<string, unknown> }> = [];
  const panel = createOverflowPanel({
    el,
    sendCommand: async (type, fields) => {
      calls.push({ type, fields: fields ?? {} });
      return {};
    },
  });
  return { panel, calls };
}

const ITEMS = [{ name: { value: "火球术" }, id: { value: "S1" } }, { name: "冰锥术", type: "spell" }];

function request(overrides: Record<string, unknown> = {}) {
  return {
    type: "overflow_choice_request",
    choiceId: "ch-1",
    policy: "ask-oldest",
    category: "knownSpells",
    arrayPath: "characters.C0.knownSpells",
    maxItems: 2,
    existing: ITEMS,
    incoming: { name: "雷击" },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 纯辅助
// ---------------------------------------------------------------------------

describe("overflow 摘要辅助", () => {
  it("名称优先 name.value / name，其余走 JSON 简览", () => {
    assert.equal(overflowItemLabel({ name: { value: "火球术" } }), "火球术");
    assert.equal(overflowItemLabel({ name: "冰锥术" }), "冰锥术");
    assert.equal(overflowItemLabel("雷击"), "雷击");
    assert.equal(overflowItemLabel(null), "（空值）");
    assert.match(overflowItemLabel({ foo: "bar" }), /foo/);
  });

  it("次要信息取 id / type / describe", () => {
    assert.equal(overflowItemDetail({ id: { value: "S1" }, type: "spell" }), "S1 · spell");
    assert.equal(overflowItemDetail("纯字符串"), "");
  });

  it("决策摘要覆盖三种 kind", () => {
    assert.equal(describeOverflowResolution({ kind: "confirm" }), "确认淘汰最旧并插入");
    assert.equal(describeOverflowResolution({ kind: "evict", index: 2 }), "剔除下标 2 并插入");
    assert.equal(describeOverflowResolution({ kind: "skip" }), "跳过本次插入");
  });

  it("交互策略封闭集只有 ask-oldest / force-choose / ask-choose", () => {
    assert.deepEqual([...OVERFLOW_POLICIES], ["ask-oldest", "force-choose", "ask-choose"]);
  });
});

// ---------------------------------------------------------------------------
// ask-oldest
// ---------------------------------------------------------------------------

describe("ask-oldest 策略", () => {
  it("高亮最旧项，确认发送 confirm、跳过发送 skip", async () => {
    const { panel, calls } = makePanel();
    panel.handleEvent(request());

    assert.equal(panel.isOpen(), true);
    const panelRoot = panel.root as FakeEl;
    assert.match(panelRoot.textContent, /knownSpells/);
    assert.match(panelRoot.textContent, /上限 2/);
    assert.match(panelRoot.textContent, /将淘汰最旧/);
    assert.match(byClass(panelRoot, "overflow-doomed-name")?.textContent ?? "", /火球术/);
    assert.match(panelRoot.textContent, /雷击/);

    click(buttonByText(panelRoot, "确认淘汰并插入"));
    await flush();
    assert.deepEqual(calls[0], {
      type: "overflow_choice",
      fields: { choiceId: "ch-1", resolution: { kind: "confirm" } },
    });

    click(buttonByText(panelRoot, "跳过"));
    await flush();
    assert.deepEqual(calls[1]?.fields, { choiceId: "ch-1", resolution: { kind: "skip" } });
  });
});

// ---------------------------------------------------------------------------
// force-choose
// ---------------------------------------------------------------------------

describe("force-choose 策略", () => {
  it("渲染强制插入提示、不渲染跳过钮；选中后发送 evict(index)", async () => {
    const { panel, calls } = makePanel();
    panel.handleEvent(request({ policy: "force-choose" }));
    const panelRoot = panel.root as FakeEl;

    assert.match(panelRoot.textContent, /必须插入新元素，请选择一项淘汰/);
    assert.ok(byClass(panelRoot, "overflow-hint"));
    assert.equal(hasButtonByText(panelRoot, "跳过"), false);

    const candidates = byClassAll(panelRoot, "overflow-candidate");
    assert.equal(candidates.length, 2);
    assert.equal(byClass(panelRoot, "overflow-candidates")?.getAttribute("aria-label"), "选择要剔除的项");

    const evictButton = buttonByText(panelRoot, "剔除所选并插入");
    assert.equal(evictButton.disabled, true);

    click(candidates[0]!);
    const selectedOption = byClassAll(panelRoot, "overflow-candidate").find((node) =>
      node.classList.contains("is-selected"),
    );
    assert.equal(selectedOption?.getAttribute("data-index"), "0");
    const enabled = buttonByText(panelRoot, "剔除所选并插入");
    assert.equal(enabled.disabled, false);
    assert.equal(hasButtonByText(panelRoot, "跳过"), false);

    click(enabled);
    await flush();
    assert.deepEqual(calls[0]?.fields, { choiceId: "ch-1", resolution: { kind: "evict", index: 0 } });
  });
});

// ---------------------------------------------------------------------------
// ask-choose
// ---------------------------------------------------------------------------

describe("ask-choose 策略", () => {
  it("无强制提示、带跳过钮；evict 发送所选下标、跳过发送 skip", async () => {
    const { panel, calls } = makePanel();
    panel.handleEvent(request({ policy: "ask-choose" }));
    const panelRoot = panel.root as FakeEl;

    assert.equal(byClass(panelRoot, "overflow-hint"), undefined);
    assert.equal(hasButtonByText(panelRoot, "剔除所选并插入"), true);
    assert.equal(hasButtonByText(panelRoot, "跳过"), true);

    const candidates = byClassAll(panelRoot, "overflow-candidate");
    assert.equal(candidates.length, 2);
    click(candidates[1]!);
    click(buttonByText(panelRoot, "剔除所选并插入"));
    await flush();
    assert.deepEqual(calls[0]?.fields, { choiceId: "ch-1", resolution: { kind: "evict", index: 1 } });

    click(buttonByText(panelRoot, "跳过"));
    await flush();
    assert.deepEqual(calls[1]?.fields, { choiceId: "ch-1", resolution: { kind: "skip" } });
  });
});

// ---------------------------------------------------------------------------
// 未知 / 旧策略名
// ---------------------------------------------------------------------------

describe("未知 / 已移除的策略名", () => {
  it("按 ask-oldest 渲染确认最旧面板（含确认与跳过钮）", () => {
    const { panel } = makePanel();
    panel.handleEvent(request({ policy: "choose-victim" }));
    const panelRoot = panel.root as FakeEl;
    assert.equal(panelRoot.getAttribute("data-policy"), "ask-oldest");
    assert.equal(byClass(panelRoot, "overflow-candidates"), undefined);
    assert.match(panelRoot.textContent, /将淘汰最旧/);
    assert.equal(hasButtonByText(panelRoot, "确认淘汰并插入"), true);
    assert.equal(hasButtonByText(panelRoot, "跳过"), true);
  });
});

// ---------------------------------------------------------------------------
// 收口与清理
// ---------------------------------------------------------------------------

describe("收口与 reset", () => {
  it("overflow_choice_settled 按 choiceId 关闭；不匹配则保留", () => {
    const { panel } = makePanel();
    panel.handleEvent(request());

    panel.handleEvent({ type: "overflow_choice_settled", choiceId: "other" });
    assert.equal(panel.isOpen(), true);

    panel.handleEvent({ type: "overflow_choice_settled", choiceId: "ch-1" });
    assert.equal(panel.isOpen(), false);
    assert.equal(panel.root.hidden, true);
  });

  it("reset 清空当前请求与面板内容", () => {
    const { panel } = makePanel();
    panel.handleEvent(request());
    assert.equal(panel.isOpen(), true);

    panel.reset();
    assert.equal(panel.isOpen(), false);
    assert.equal(panel.root.hidden, true);
    assert.equal(byClass(panel.root as FakeEl, "overflow-actions"), undefined);

    // reset 后再来 settled 不抛错
    panel.handleEvent({ type: "overflow_choice_settled", choiceId: "ch-1" });
    assert.equal(panel.isOpen(), false);
  });

  it("提交失败原地显示错误且不关闭面板", async () => {
    const panel = createOverflowPanel({
      el,
      sendCommand: async () => {
        throw new Error("WS 未连接");
      },
    });
    panel.handleEvent(request());
    click(buttonByText(panel.root as FakeEl, "确认淘汰并插入"));
    await flush();
    assert.equal(panel.isOpen(), true);
    assert.match((panel.root as FakeEl).textContent, /提交失败：WS 未连接/);
  });
});
