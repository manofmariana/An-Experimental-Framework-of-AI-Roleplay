/**
 * web/ui/ 通用组件单元测试（unit 层：零 IO、零网络）：
 * 极简 fake DOM 覆盖图标、按钮、输入、选择、进度条、徽章、开关、分段控件、页签、树、
 * 弹窗、提示条、浮层、卡片、表格、空态、错误态与加载态的关键状态、键盘交互与生命周期。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as ui from "../web/ui/index.js";
import {
  ICON_NAMES,
  createBadge,
  createBanner,
  createButton,
  createCard,
  createEmptyState,
  createErrorState,
  createIcon,
  createInput,
  createLoadingState,
  createModal,
  createPopover,
  createPopoverGroup,
  createProgressBar,
  createSegmented,
  createSelect,
  createSplitter,
  createSwitch,
  createTable,
  createTabs,
  createTree,
} from "../web/ui/index.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖组件用到的 DOM 面）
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
  hidden = false;
  disabled = false;
  readOnly = false;
  selected = false;
  type = "";
  value = "";
  title = "";
  placeholder = "";
  rows = 0;
  min: string | number = "";
  max: string | number = "";
  step: string | number = "";
  tabIndex = 0;
  removed = false;
  focused = false;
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
  private readonly doc: FakeDoc;

  constructor(doc: FakeDoc, tag: string) {
    this.doc = doc;
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }

  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点。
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
    this.removed = true;
    if (this.parent) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
      this.parent = null;
    }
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
  focus(): void {
    this.focused = true;
    this.doc.activeElement = this;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const parts = selector
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const tags = new Set(
      parts
        .filter((part) => !part.startsWith("["))
        .map((part) => part.toUpperCase()),
    );
    const wantsTabIndex = parts.includes("[tabindex]");
    const found: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const child of node.children) {
        if (tags.has(child.tag.toUpperCase()) || (wantsTabIndex && child.hasAttribute("tabindex"))) {
          found.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return found;
  }
}

class FakeDoc {
  activeElement: FakeEl | null = null;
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
    const set = this.listeners.get(event.type);
    if (!set) return;
    for (const listener of [...set]) listener(event);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeEl(doc: FakeDoc = new FakeDoc()) {
  return (tag: string, className?: string | null, text?: string): FakeEl => {
    const node = new FakeEl(doc, tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
}

// ---------------------------------------------------------------------------
// 极简 SVG 桩：只覆盖 createElementNS 与属性读写
// ---------------------------------------------------------------------------

class FakeSvgNode {
  readonly tag: string;
  readonly namespace: string;
  readonly children: FakeSvgNode[] = [];
  private readonly attrs = new Map<string, string>();

  constructor(namespace: string, tag: string) {
    this.namespace = namespace;
    this.tag = tag;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeSvgNode): FakeSvgNode {
    this.children.push(child);
    return child;
  }
}

function makeSvgDoc() {
  const created: FakeSvgNode[] = [];
  const doc = {
    createElementNS(namespace: string, tag: string): FakeSvgNode {
      const node = new FakeSvgNode(namespace, tag);
      created.push(node);
      return node;
    },
  };
  return { doc, created };
}

function makeEvent(fields: Record<string, any> = {}): any {
  const event: any = {
    type: "keydown",
    defaultPrevented: false,
    shiftKey: false,
    stopPropagation() {},
    ...fields,
  };
  event.preventDefault = () => {
    event.defaultPrevented = true;
  };
  return event;
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function byClass(root: FakeEl, token: string): FakeEl {
  const hit = walk(root).find((node) => node.classList.contains(token));
  assert.ok(hit, `未找到 .${token}`);
  return hit;
}

function byClassAllNodes(root: FakeEl, token: string): FakeEl[] {
  return walk(root).filter((node) => node.classList.contains(token));
}

function hasClassSomewhere(root: FakeEl, token: string): boolean {
  return walk(root).some((node) => node.classList.contains(token));
}

function rowByLabel(root: FakeEl, label: string): FakeEl {
  const hit = walk(root).find(
    (node) => node.classList.contains("of-tree-label") && node.textContent === label,
  );
  assert.ok(hit, `未找到树行「${label}」`);
  assert.ok(hit.parent, `树行「${label}」没有父节点`);
  return hit.parent!;
}

// ---------------------------------------------------------------------------
// 按钮
// ---------------------------------------------------------------------------

describe("createButton", () => {
  it("默认 secondary/md，绑定 type/title/aria-label 与点击回调", () => {
    const el = makeEl();
    let clicks = 0;
    const button = createButton({
      el,
      label: "保存",
      title: "保存草稿",
      ariaLabel: "保存按钮",
      onClick: () => {
        clicks += 1;
      },
    });

    assert.equal(button.tag, "button");
    assert.equal(button.classList.contains("of-btn"), true);
    assert.equal(button.classList.contains("of-btn--secondary"), true);
    assert.equal(button.classList.contains("of-btn--sm"), false);
    assert.equal(button.type, "button");
    assert.equal(button.title, "保存草稿");
    assert.equal(button.getAttribute("aria-label"), "保存按钮");
    assert.equal(button.textContent, "保存");

    button.onclick?.({});
    assert.equal(clicks, 1);
  });

  it("四种变体与 sm 尺寸各自落类", () => {
    const el = makeEl();
    for (const variant of ["primary", "secondary", "ghost", "danger"] as const) {
      const button = createButton({ el, label: variant, variant });
      assert.equal(button.classList.contains(`of-btn--${variant}`), true);
    }
    const small = createButton({ el, label: "小", size: "sm" });
    assert.equal(small.classList.contains("of-btn--sm"), true);
  });

  it("disabled 与自定义 type 透传；图标节点排在文本前", () => {
    const el = makeEl();
    const icon = el("span", "icon", "★");
    const button = createButton({
      el,
      label: "提交",
      variant: "danger",
      disabled: true,
      type: "submit",
      icon,
    });

    assert.equal(button.disabled, true);
    assert.equal(button.type, "submit");
    assert.equal(button.children[0], icon);
    assert.equal(button.textContent, "★提交");
  });
});

// ---------------------------------------------------------------------------
// 输入控件
// ---------------------------------------------------------------------------

describe("createInput", () => {
  it("文本输入：初始值、占位、读写属性与回调", () => {
    const el = makeEl();
    const calls: string[] = [];
    const field = createInput({
      el,
      value: "初始",
      placeholder: "名字",
      disabled: true,
      readonly: true,
      ariaLabel: "名称",
      onInput: (value) => calls.push(`i:${value}`),
      onChange: (value) => calls.push(`c:${value}`),
    });

    assert.equal(field.tag, "input");
    assert.equal(field.classList.contains("of-input"), true);
    assert.equal(field.type, "text");
    assert.equal(field.value, "初始");
    assert.equal(field.placeholder, "名字");
    assert.equal(field.disabled, true);
    assert.equal(field.readOnly, true);
    assert.equal(field.getAttribute("aria-label"), "名称");

    field.value = "修改后";
    field.oninput?.(makeEvent({ type: "input" }));
    field.onchange?.(makeEvent({ type: "change" }));
    assert.deepEqual(calls, ["i:修改后", "c:修改后"]);
  });

  it("数字输入设置 type/min/max/step", () => {
    const el = makeEl();
    const field = createInput({ el, type: "number", value: "3", min: 1, max: 9, step: 0.5 });
    assert.equal(field.type, "number");
    assert.equal(field.value, "3");
    assert.equal(field.min, "1");
    assert.equal(field.max, "9");
    assert.equal(field.step, "0.5");
  });

  it("textarea 使用 of-textarea 并支持 rows", () => {
    const el = makeEl();
    const field = createInput({ el, type: "textarea", rows: 4, value: "多行" });
    assert.equal(field.tag, "textarea");
    assert.equal(field.classList.contains("of-textarea"), true);
    assert.equal(field.classList.contains("of-input"), false);
    assert.equal(field.rows, 4);
    assert.equal(field.value, "多行");
  });
});

// ---------------------------------------------------------------------------
// 选择框
// ---------------------------------------------------------------------------

describe("createSelect", () => {
  it("渲染选项、默认选中与禁用项，变更回调当前值", () => {
    const el = makeEl();
    const changes: string[] = [];
    const options = [
      { value: "a", label: "甲" },
      { value: "b", label: "乙" },
      { value: "c", label: "丙", disabled: true },
    ];
    const select = createSelect({
      el,
      options,
      value: "b",
      onChange: (value) => changes.push(value),
    });

    assert.equal(select.tag, "select");
    assert.equal(select.classList.contains("of-select"), true);
    assert.equal(select.children.length, 3);
    const [first, second, third] = select.children;
    assert.equal(first?.tag, "option");
    assert.equal(first?.value, "a");
    assert.equal(first?.textContent, "甲");
    assert.equal(first?.selected, false);
    assert.equal(second?.selected, true);
    assert.equal(third?.disabled, true);
    assert.equal(select.value, "b");

    select.value = "a";
    select.onchange?.(makeEvent({ type: "change" }));
    assert.deepEqual(changes, ["a"]);
  });

  it("未指定 value 时选中第一个非禁用项", () => {
    const el = makeEl();
    const select = createSelect({
      el,
      options: [
        { value: "x", label: "X", disabled: true },
        { value: "y", label: "Y" },
      ],
    });
    assert.equal(select.value, "y");
    assert.equal(select.children[0]?.selected, false);
    assert.equal(select.children[1]?.selected, true);
  });
});

// ---------------------------------------------------------------------------
// 进度条
// ---------------------------------------------------------------------------

describe("createProgressBar", () => {
  it("常规百分比、标签、数值与 aria 属性", () => {
    const el = makeEl();
    const bar = createProgressBar({ el, value: 25, min: 0, max: 100, label: "生命" });

    assert.equal(bar.root.classList.contains("of-progress"), true);
    assert.equal(bar.root.getAttribute("role"), "progressbar");
    assert.equal(bar.root.getAttribute("aria-valuemin"), "0");
    assert.equal(bar.root.getAttribute("aria-valuemax"), "100");
    assert.equal(bar.root.getAttribute("aria-valuenow"), "25");
    assert.equal(byClass(bar.root, "of-progress__fill").style.width, "25%");
    assert.equal(byClass(bar.root, "of-progress__label").textContent, "生命");
    assert.equal(byClass(bar.root, "of-progress__value").textContent, "25");
  });

  it("越界值钳在 0–100，aria-valuenow 同样钳制", () => {
    const el = makeEl();
    const high = createProgressBar({ el, value: 150 });
    assert.equal(byClass(high.root, "of-progress__fill").style.width, "100%");
    assert.equal(high.root.getAttribute("aria-valuenow"), "100");

    const low = createProgressBar({ el, value: -5 });
    assert.equal(byClass(low.root, "of-progress__fill").style.width, "0%");
    assert.equal(low.root.getAttribute("aria-valuenow"), "0");
  });

  it("非有限值或非法范围按 0 处理", () => {
    const el = makeEl();
    const nan = createProgressBar({ el, value: Number.NaN });
    assert.equal(byClass(nan.root, "of-progress__fill").style.width, "0%");
    assert.equal(nan.root.getAttribute("aria-valuenow"), "0");

    const badRange = createProgressBar({ el, value: 50, min: 10, max: 10 });
    assert.equal(byClass(badRange.root, "of-progress__fill").style.width, "0%");
    assert.equal(badRange.root.getAttribute("aria-valuemin"), "10");
    assert.equal(badRange.root.getAttribute("aria-valuemax"), "10");
    assert.equal(badRange.root.getAttribute("aria-valuenow"), "0");
  });

  it("update 动态更新数值、范围与标签", () => {
    const el = makeEl();
    const bar = createProgressBar({ el, value: 10, label: "初始" });
    bar.update({ value: 75, min: 0, max: 150, label: "更新" });

    assert.equal(byClass(bar.root, "of-progress__fill").style.width, "50%");
    assert.equal(bar.root.getAttribute("aria-valuemin"), "0");
    assert.equal(bar.root.getAttribute("aria-valuemax"), "150");
    assert.equal(bar.root.getAttribute("aria-valuenow"), "75");
    assert.equal(byClass(bar.root, "of-progress__label").textContent, "更新");
    assert.equal(byClass(bar.root, "of-progress__value").textContent, "75");
  });

  it("showValue=false 不渲染数值节点", () => {
    const el = makeEl();
    const bar = createProgressBar({ el, value: 40, showValue: false });
    assert.equal(hasClassSomewhere(bar.root, "of-progress__value"), false);
  });
});

// ---------------------------------------------------------------------------
// 徽章
// ---------------------------------------------------------------------------

describe("createBadge", () => {
  it("初始 tone 落类，set 切换文案与色调", () => {
    const el = makeEl();
    const badge = createBadge({ el, text: "成功", tone: "success" });
    assert.equal(badge.root.classList.contains("of-badge"), true);
    assert.equal(badge.root.classList.contains("of-badge--success"), true);
    assert.equal(badge.root.textContent, "成功");

    badge.set({ tone: "danger" });
    assert.equal(badge.root.classList.contains("of-badge--success"), false);
    assert.equal(badge.root.classList.contains("of-badge--danger"), true);

    badge.set({ text: "失败" });
    assert.equal(badge.root.textContent, "失败");
  });
});

// ---------------------------------------------------------------------------
// 线性图标
// ---------------------------------------------------------------------------

describe("createIcon", () => {
  it("ICON_NAMES 覆盖导航与常用图标", () => {
    assert.ok(ICON_NAMES.length >= 24, `图标数量不足：${ICON_NAMES.length}`);
    for (const name of [
      "play",
      "sessions",
      "characters",
      "world",
      "prompts",
      "config",
      "sidebar-left",
      "sidebar-right",
      "menu",
      "sun",
      "moon",
      "zap",
      "tag",
      "users",
      "edit",
      "sliders",
      "send",
      "stop",
      "play-circle",
      "arrow-down",
      "chevron-down",
      "chevron-right",
      "plus",
      "sparkles",
      "close",
      "more",
      "eye",
      "code",
      "list",
    ]) {
      assert.equal(ICON_NAMES.includes(name), true, `缺少图标 ${name}`);
    }
    assert.equal(Object.isFrozen(ICON_NAMES), true);
  });

  it("有 SVG 命名空间时构造描边图标：属性、尺寸与形状节点", () => {
    const { doc, created } = makeSvgDoc();
    const icon = createIcon({ name: "play", size: 20, doc }) as FakeSvgNode;

    assert.equal(icon.tag, "svg");
    assert.equal(icon.namespace, "http://www.w3.org/2000/svg");
    assert.equal(icon.getAttribute("class"), "of-icon");
    assert.equal(icon.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(icon.getAttribute("width"), "20");
    assert.equal(icon.getAttribute("height"), "20");
    assert.equal(icon.getAttribute("fill"), "none");
    assert.equal(icon.getAttribute("stroke"), "currentColor");
    assert.equal(icon.getAttribute("stroke-width"), "1.75");
    assert.equal(icon.getAttribute("stroke-linecap"), "round");
    assert.equal(icon.getAttribute("stroke-linejoin"), "round");
    assert.equal(icon.getAttribute("aria-hidden"), "true");
    assert.equal(icon.getAttribute("focusable"), "false");
    assert.equal(icon.getAttribute("data-icon"), "play");
    assert.equal(icon.children.length, 1);
    assert.equal(icon.children[0]?.tag, "path");
    assert.equal(icon.children[0]?.getAttribute("d"), "M9 5.5L19 12L9 18.5Z");
    assert.ok(created.length >= 2);
  });

  it("每个图标名都至少产生一个形状节点", () => {
    for (const name of ICON_NAMES) {
      const { doc } = makeSvgDoc();
      const icon = createIcon({ name, doc }) as FakeSvgNode;
      assert.ok(icon.children.length > 0, `${name} 没有形状节点`);
    }
  });

  it("默认尺寸 16，非法尺寸回退 16，未知图标名不抛错", () => {
    const { doc } = makeSvgDoc();
    const fallbackSize = createIcon({ name: "close", doc }) as FakeSvgNode;
    assert.equal(fallbackSize.getAttribute("width"), "16");
    assert.equal(fallbackSize.getAttribute("height"), "16");

    for (const bogus of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      const sized = createIcon({ name: "close", size: bogus, doc }) as FakeSvgNode;
      assert.equal(sized.getAttribute("width"), "16", `尺寸 ${bogus}`);
    }

    const unknown = createIcon({ name: "not-a-real-icon", doc }) as FakeSvgNode;
    assert.equal(unknown.tag, "svg");
    assert.equal(unknown.children.length, 0);
    assert.equal(unknown.getAttribute("data-icon"), "not-a-real-icon");
  });

  it("无 createElementNS 的替身 DOM 退化为 data-icon 占位 span", () => {
    const el = makeEl();
    const icon = createIcon({ el, name: "moon", doc: new FakeDoc() });

    assert.equal(icon.tag, "span");
    assert.equal(icon.classList.contains("of-icon"), true);
    assert.equal(icon.getAttribute("data-icon"), "moon");
    assert.equal(icon.getAttribute("aria-hidden"), "true");
    assert.equal(icon.textContent, "");
  });
});

// ---------------------------------------------------------------------------
// 开关
// ---------------------------------------------------------------------------

describe("createSwitch", () => {
  it("结构：label 根节点、switch 语义、滑块与文本块", () => {
    const el = makeEl();
    const control = createSwitch({ el, checked: true, label: "启用", description: "启用后生效" });
    const root = control.root as FakeEl;
    const button = control.button as FakeEl;

    assert.equal(root.tag, "label");
    assert.equal(root.classList.contains("of-switch"), true);
    assert.equal(root.classList.contains("is-checked"), true);
    assert.equal(root.classList.contains("is-disabled"), false);
    assert.equal(button.tag, "button");
    assert.equal(button.type, "button");
    assert.equal(button.classList.contains("of-switch__track"), true);
    assert.equal(button.getAttribute("role"), "switch");
    assert.equal(button.getAttribute("aria-checked"), "true");
    assert.equal(button.getAttribute("aria-label"), "启用");
    assert.equal(byClass(root, "of-switch__thumb").parent, button);
    assert.equal(byClass(root, "of-switch__label").textContent, "启用");
    assert.equal(byClass(root, "of-switch__description").textContent, "启用后生效");
    assert.equal(control.isChecked(), true);
  });

  it("点击切换并回调；aria-checked 与选中类同步", () => {
    const el = makeEl();
    const seen: boolean[] = [];
    const control = createSwitch({
      el,
      label: "开关",
      onChange: (next) => {
        seen.push(next);
      },
    });
    const root = control.root as FakeEl;
    const button = control.button as FakeEl;

    assert.equal(control.isChecked(), false);
    button.onclick?.(makeEvent({ type: "click" }));
    assert.deepEqual(seen, [true]);
    assert.equal(control.isChecked(), true);
    assert.equal(button.getAttribute("aria-checked"), "true");
    assert.equal(root.classList.contains("is-checked"), true);

    button.onclick?.(makeEvent({ type: "click" }));
    assert.deepEqual(seen, [true, false]);
    assert.equal(control.isChecked(), false);
    assert.equal(button.getAttribute("aria-checked"), "false");
    assert.equal(root.classList.contains("is-checked"), false);
  });

  it("禁用态忽略点击并落 is-disabled", () => {
    const el = makeEl();
    let calls = 0;
    const control = createSwitch({
      el,
      label: "禁用",
      disabled: true,
      onChange: () => {
        calls += 1;
      },
    });
    const root = control.root as FakeEl;
    const button = control.button as FakeEl;

    assert.equal(root.classList.contains("is-disabled"), true);
    assert.equal(button.disabled, true);
    button.onclick?.(makeEvent({ type: "click" }));
    assert.equal(calls, 0);
    assert.equal(control.isChecked(), false);
  });

  it("setChecked 支持静默；setDisabled 切换可用性", () => {
    const el = makeEl();
    const seen: boolean[] = [];
    const control = createSwitch({
      el,
      checked: true,
      ariaLabel: "远程开关",
      onChange: (next) => {
        seen.push(next);
      },
    });
    const root = control.root as FakeEl;
    const button = control.button as FakeEl;
    assert.equal(button.getAttribute("aria-label"), "远程开关");

    control.setChecked(false);
    assert.deepEqual(seen, [false]);
    assert.equal(control.isChecked(), false);

    control.setChecked(true, { silent: true });
    assert.deepEqual(seen, [false]);
    assert.equal(control.isChecked(), true);
    assert.equal(button.getAttribute("aria-checked"), "true");

    control.setDisabled(true);
    assert.equal(root.classList.contains("is-disabled"), true);
    assert.equal(button.disabled, true);
    control.setDisabled(false);
    assert.equal(root.classList.contains("is-disabled"), false);
    assert.equal(button.disabled, false);
  });

  it("无文案时根节点为 div 且不渲染文本块", () => {
    const el = makeEl();
    const control = createSwitch({ el });
    assert.equal(control.root.tag, "div");
    assert.equal(byClassAllNodes(control.root as FakeEl, "of-switch__text").length, 0);
  });
});

// ---------------------------------------------------------------------------
// 分段控件
// ---------------------------------------------------------------------------

describe("createSegmented", () => {
  const items = [
    { value: "state", label: "状态" },
    { value: "events", label: "事件" },
    { value: "locked", label: "锁定", disabled: true, title: "不可用" },
  ];

  function setup(initial?: string) {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const changes: string[] = [];
    const control = createSegmented({
      el,
      items,
      ...(initial === undefined ? {} : { value: initial }),
      ariaLabel: "侧栏视图",
      onChange: (next) => changes.push(next),
    });
    const root = control.root as FakeEl;
    const buttons = (root.children as FakeEl[]).filter((node) =>
      node.classList.contains("of-segmented__item"),
    );
    return { doc, el, changes, control, root, buttons };
  }

  it("radiogroup 根、aria 语义与选中态", () => {
    const { root, buttons, control } = setup("events");
    assert.equal(root.classList.contains("of-segmented"), true);
    assert.equal(root.classList.contains("of-segmented--sm"), false);
    assert.equal(root.getAttribute("role"), "radiogroup");
    assert.equal(root.getAttribute("aria-label"), "侧栏视图");
    assert.equal(control.getValue(), "events");
    assert.equal(buttons.length, 3);

    const [state, events, locked] = buttons as [FakeEl, FakeEl, FakeEl];
    for (const button of buttons) {
      assert.equal(button.tag, "button");
      assert.equal(button.type, "button");
      assert.equal(button.classList.contains("of-segmented__item"), true);
    }
    assert.equal(state.classList.contains("is-active"), false);
    assert.equal(state.getAttribute("aria-checked"), "false");
    assert.equal(state.getAttribute("aria-pressed"), "false");
    assert.equal(state.tabIndex, -1);
    assert.equal(events.classList.contains("is-active"), true);
    assert.equal(events.getAttribute("aria-checked"), "true");
    assert.equal(events.getAttribute("aria-pressed"), "true");
    assert.equal(events.tabIndex, 0);
    assert.equal(locked.disabled, true);
    assert.equal(locked.title, "不可用");
  });

  it("白色滑块：装饰 thumb 置底且 aria 隐藏，序号与列数走 CSS 变量", () => {
    const { root, control } = setup("events");
    const thumb = root.children[0] as FakeEl;
    assert.equal(thumb.tag, "span");
    assert.equal(thumb.classList.contains("of-segmented__thumb"), true);
    assert.equal(thumb.getAttribute("aria-hidden"), "true");
    assert.equal(root.style["--seg-count"], "3");
    assert.equal(root.style["--seg-index"], "1", "第二个可用项 → 序号 1");

    control.setValue("state");
    assert.equal(root.style["--seg-index"], "0");
    control.setValue("events");
    assert.equal(root.style["--seg-index"], "1");

    const one = createSegmented({ el: makeEl(), items: [{ value: "only", label: "唯一" }] });
    assert.equal((one.root as FakeEl).style["--seg-count"], "1");
    assert.equal((one.root as FakeEl).style["--seg-index"], "0");
  });

  it("点击切换并回调；点击禁用项与当前项无副作用", () => {
    const { changes, control, buttons, root } = setup("state");
    const [state, events, locked] = buttons as [FakeEl, FakeEl, FakeEl];

    state.onclick?.(makeEvent({ type: "click" }));
    assert.deepEqual(changes, [], "点击已选中项不重复回调");
    assert.equal(control.getValue(), "state");

    events.onclick?.(makeEvent({ type: "click" }));
    assert.deepEqual(changes, ["events"]);
    assert.equal(control.getValue(), "events");
    assert.equal(events.classList.contains("is-active"), true);
    assert.equal(state.classList.contains("is-active"), false);
    assert.equal(byClassAllNodes(root, "of-segmented__item").length, 3);

    locked.onclick?.(makeEvent({ type: "click" }));
    assert.deepEqual(changes, ["events"]);
    assert.equal(control.getValue(), "events");
  });

  it("方向键循环切换并跳过禁用项、聚焦目标", () => {
    const { doc, changes, control, buttons } = setup("state");
    const [state, events, locked] = buttons as [FakeEl, FakeEl, FakeEl];

    // 当前 state → 右移到 events（其后是禁用项，不参与循环）
    const right = makeEvent({ type: "keydown", key: "ArrowRight" });
    state.onkeydown?.(right);
    assert.equal(right.defaultPrevented, true);
    assert.equal(control.getValue(), "events");
    assert.equal(doc.activeElement, events);
    assert.deepEqual(changes, ["events"]);

    // events → 右移回绕到 state
    events.onkeydown?.(makeEvent({ type: "keydown", key: "ArrowRight" }));
    assert.equal(control.getValue(), "state");
    assert.equal(doc.activeElement, state);

    // state → 左移回绕到 events
    state.onkeydown?.(makeEvent({ type: "keydown", key: "ArrowLeft" }));
    assert.equal(control.getValue(), "events");
    assert.equal(doc.activeElement, events);

    // 非方向键不切换
    state.onkeydown?.(makeEvent({ type: "keydown", key: "Enter" }));
    assert.equal(control.getValue(), "events");

    // 禁用项上的键盘同样只按当前选中项推进
    locked.onkeydown?.(makeEvent({ type: "keydown", key: "ArrowRight" }));
    assert.equal(control.getValue(), "state");
    assert.deepEqual(changes, ["events", "state", "events", "state"]);
  });

  it("setValue：静默不回调，非法值与禁用值被忽略", () => {
    const { changes, control, buttons } = setup();
    const [state, events] = buttons as [FakeEl, FakeEl];

    assert.equal(control.getValue(), "state", "默认选中第一个可用项");
    control.setValue("events");
    assert.deepEqual(changes, ["events"]);
    assert.equal(control.getValue(), "events");
    assert.equal(events.classList.contains("is-active"), true);

    control.setValue("state", { silent: true });
    assert.deepEqual(changes, ["events"]);
    assert.equal(control.getValue(), "state");
    assert.equal(state.classList.contains("is-active"), true);

    control.setValue("locked");
    control.setValue("missing");
    assert.equal(control.getValue(), "state");
    assert.deepEqual(changes, ["events"]);
  });

  it("size sm 落修饰类；指向禁用项时回退首个可用项", () => {
    const el = makeEl();
    const small = createSegmented({ el, items, size: "sm", value: "locked" });
    assert.equal(small.root.classList.contains("of-segmented--sm"), true);
    assert.equal(small.getValue(), "state");
  });
});

// ---------------------------------------------------------------------------
// 页签
// ---------------------------------------------------------------------------

describe("createTabs", () => {
  const items = [
    { id: "a", label: "甲" },
    { id: "b", label: "乙", disabled: true },
    { id: "c", label: "丙" },
    { id: "d", label: "丁" },
  ];

  function setup() {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const changes: string[] = [];
    const tabs = createTabs({
      el,
      items,
      ariaLabel: "视图",
      onChange: (id) => changes.push(id),
    });
    return { doc, el, changes, tabs, buttons: tabs.root.children as FakeEl[] };
  }

  it("根节点 tablist，默认选中第一个非禁用项", () => {
    const { tabs, buttons } = setup();
    assert.equal(tabs.root.getAttribute("role"), "tablist");
    assert.equal(tabs.root.getAttribute("aria-label"), "视图");
    assert.equal(tabs.getActive(), "a");
    assert.equal(buttons.length, 4);
    assert.equal(buttons[0]?.getAttribute("role"), "tab");
    assert.equal(buttons[0]?.getAttribute("aria-selected"), "true");
    assert.equal(buttons[0]?.tabIndex, 0);
    assert.equal(buttons[1]?.getAttribute("aria-selected"), "false");
    assert.equal(buttons[1]?.tabIndex, -1);
    assert.equal(buttons[1]?.disabled, true);
  });

  it("点击切换选中；禁用项点击被忽略", () => {
    const { tabs, buttons, changes } = setup();
    buttons[2]?.onclick?.({});
    assert.equal(tabs.getActive(), "c");
    assert.deepEqual(changes, ["c"]);
    assert.equal(buttons[2]?.getAttribute("aria-selected"), "true");
    assert.equal(buttons[0]?.getAttribute("aria-selected"), "false");

    changes.length = 0;
    buttons[1]?.onclick?.({});
    assert.equal(tabs.getActive(), "c");
    assert.deepEqual(changes, []);
  });

  it("方向键循环切换并跳过禁用项、聚焦目标", () => {
    const { tabs, buttons, changes, doc } = setup();
    tabs.setActive("c", { silent: true });
    buttons[2]?.onkeydown?.(makeEvent({ key: "ArrowRight" }));
    assert.equal(tabs.getActive(), "d");
    assert.deepEqual(changes, ["d"]);
    assert.equal(doc.activeElement, buttons[3]);

    buttons[3]?.onkeydown?.(makeEvent({ key: "ArrowRight" }));
    assert.equal(tabs.getActive(), "a");

    buttons[0]?.onkeydown?.(makeEvent({ key: "ArrowLeft" }));
    assert.equal(tabs.getActive(), "d");
  });

  it("Home / End 跳到首尾可用项", () => {
    const { tabs, buttons } = setup();
    buttons[3]?.onkeydown?.(makeEvent({ key: "Home" }));
    assert.equal(tabs.getActive(), "a");
    buttons[0]?.onkeydown?.(makeEvent({ key: "End" }));
    assert.equal(tabs.getActive(), "d");
  });

  it("setActive 静默模式不触发 onChange；禁用 id 被忽略", () => {
    const { tabs, changes } = setup();
    tabs.setActive("c", { silent: true });
    assert.equal(tabs.getActive(), "c");
    assert.deepEqual(changes, []);

    tabs.setActive("b");
    assert.equal(tabs.getActive(), "c");
  });

  it("activeId 优先；指向禁用项时回退首个可用项", () => {
    const el = makeEl();
    assert.equal(createTabs({ el, items, activeId: "d" }).getActive(), "d");
    assert.equal(createTabs({ el, items, activeId: "b" }).getActive(), "a");
  });
});

// ---------------------------------------------------------------------------
// 树
// ---------------------------------------------------------------------------

describe("createTree", () => {
  const nodes = [
    {
      id: "root",
      label: "根",
      children: [
        { id: "a", label: "甲", children: [{ id: "a1", label: "甲一" }] },
        { id: "b", label: "乙" },
      ],
    },
  ];

  function treeChildrenOf(row: FakeEl): FakeEl {
    const parent = row.parent;
    assert.ok(parent, "树行没有父节点");
    const found = parent!.children.find((node) => node.classList.contains("of-tree-children"));
    assert.ok(found, "树行没有子容器");
    return found!;
  }

  it("默认展开、aria-expanded 与折叠按钮", () => {
    const el = makeEl();
    const tree = createTree({ el, nodes, defaultExpanded: ["root"] });
    assert.equal(tree.root.getAttribute("role"), "tree");
    assert.equal(tree.isExpanded("root"), true);
    assert.equal(tree.isExpanded("a"), false);

    const rootRow = rowByLabel(tree.root, "根");
    assert.equal(rootRow.getAttribute("role"), "treeitem");
    assert.equal(rootRow.getAttribute("aria-expanded"), "true");
    assert.equal(treeChildrenOf(rootRow).hidden, false);

    const aRow = rowByLabel(tree.root, "甲");
    assert.equal(aRow.getAttribute("aria-expanded"), "false");
    assert.equal(treeChildrenOf(aRow).hidden, true);
    assert.equal(hasClassSomewhere(aRow, "of-tree-toggle"), true);
  });

  it("无子节点行不设 aria-expanded，也没有折叠按钮", () => {
    const el = makeEl();
    const tree = createTree({ el, nodes, defaultExpanded: ["root"] });
    const bRow = rowByLabel(tree.root, "乙");
    assert.equal(bRow.getAttribute("aria-expanded"), null);
    assert.equal(hasClassSomewhere(bRow, "of-tree-toggle"), false);
  });

  it("点击行折叠/展开并回调 onToggle", () => {
    const el = makeEl();
    const toggles: Array<[string, boolean]> = [];
    const tree = createTree({
      el,
      nodes,
      defaultExpanded: ["root"],
      onToggle: (id, open) => toggles.push([id, open]),
    });
    const rootRow = rowByLabel(tree.root, "根");

    rootRow.onclick?.({});
    assert.equal(tree.isExpanded("root"), false);
    assert.equal(rootRow.getAttribute("aria-expanded"), "false");
    assert.equal(treeChildrenOf(rootRow).hidden, true);
    assert.deepEqual(toggles, [["root", false]]);

    rootRow.onclick?.({});
    assert.equal(tree.isExpanded("root"), true);
    assert.deepEqual(toggles, [
      ["root", false],
      ["root", true],
    ]);
  });

  it("折叠按钮同样切换状态", () => {
    const el = makeEl();
    const tree = createTree({ el, nodes, defaultExpanded: ["root"] });
    const aRow = rowByLabel(tree.root, "甲");
    const toggle = walk(aRow).find((node) => node.classList.contains("of-tree-toggle"));
    assert.ok(toggle);
    toggle!.onclick?.(makeEvent({ type: "click" }));
    assert.equal(tree.isExpanded("a"), true);
  });

  it("键盘 ArrowRight/ArrowLeft/Enter/Space 切换", () => {
    const el = makeEl();
    const toggles: Array<[string, boolean]> = [];
    const tree = createTree({
      el,
      nodes,
      defaultExpanded: ["root"],
      onToggle: (id, open) => toggles.push([id, open]),
    });
    const aRow = rowByLabel(tree.root, "甲");

    aRow.onkeydown?.(makeEvent({ key: "ArrowRight" }));
    assert.equal(tree.isExpanded("a"), true);
    assert.deepEqual(toggles, [["a", true]]);

    aRow.onkeydown?.(makeEvent({ key: "ArrowLeft" }));
    assert.equal(tree.isExpanded("a"), false);

    aRow.onkeydown?.(makeEvent({ key: "Enter" }));
    assert.equal(tree.isExpanded("a"), true);

    aRow.onkeydown?.(makeEvent({ key: " " }));
    assert.equal(tree.isExpanded("a"), false);

    aRow.onkeydown?.(makeEvent({ key: "Space" }));
    assert.equal(tree.isExpanded("a"), true);
  });

  it("重渲保留展开记忆并重建节点", () => {
    const el = makeEl();
    const tree = createTree({ el, nodes, defaultExpanded: ["root"] });
    tree.setExpanded("a", true);
    const before = rowByLabel(tree.root, "甲");

    tree.render(nodes);
    const after = rowByLabel(tree.root, "甲");
    assert.notEqual(after, before);
    assert.equal(tree.isExpanded("a"), true);
    assert.equal(after.getAttribute("aria-expanded"), "true");
    assert.equal(treeChildrenOf(after).hidden, false);
  });

  it("render 新节点集仍沿用已展开 id", () => {
    const el = makeEl();
    const tree = createTree({ el, nodes, defaultExpanded: [] });
    tree.setExpanded("a", true);
    tree.render(nodes);
    assert.equal(tree.isExpanded("a"), true);
    assert.equal(rowByLabel(tree.root, "甲").getAttribute("aria-expanded"), "true");
  });
});

// ---------------------------------------------------------------------------
// 弹窗
// ---------------------------------------------------------------------------

describe("createModal", () => {
  class NativeFakeDialog extends FakeEl {
    open = false;
    isConnected = false;
    showModalCalls = 0;
    closeCalls = 0;
    private readonly listeners = new Map<string, Set<Listener>>();
    rect = { left: 100, right: 500, top: 80, bottom: 400 };
    constructor(doc: FakeDoc) {
      super(doc, "dialog");
    }
    showModal(): void {
      this.showModalCalls += 1;
      this.open = true;
    }
    close(): void {
      if (!this.open) return;
      this.open = false;
      this.closeCalls += 1;
      this.dispatchEvent(makeEvent({ type: "close" }));
    }
    getBoundingClientRect() {
      return this.rect;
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
    dispatchEvent(event: any): void {
      const set = this.listeners.get(event.type);
      if (!set) return;
      for (const listener of [...set]) listener(event);
    }
    listenerCount(type: string): number {
      return this.listeners.get(type)?.size ?? 0;
    }
  }

  function makeNativeEl(doc: FakeDoc = new FakeDoc()) {
    return (tag: string, className?: string | null, text?: string): FakeEl => {
      const node = tag === "dialog" ? new NativeFakeDialog(doc) : new FakeEl(doc, tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
  }

  it("结构、原生 dialog 标签、closedby、aria-labelledby、兜底关闭与触发焦点恢复", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    let closed = 0;
    const trigger = el("button", null, "打开");
    trigger.focus();

    const modal = createModal({
      el,
      title: "标题",
      body: "正文",
      size: "lg",
      doc,
      triggerEl: trigger,
      onClose: () => {
        closed += 1;
      },
    });

    assert.equal(modal.overlay.tag, "dialog");
    assert.equal(modal.overlay.classList.contains("of-modal-overlay"), true);
    assert.equal(modal.overlay.classList.contains("of-modal-overlay--lg"), true);
    assert.equal(modal.overlay.getAttribute("closedby"), "any");
    assert.equal(modal.overlay.getAttribute("role"), null);
    assert.equal(modal.overlay.getAttribute("aria-modal"), null);
    const titleEl = byClass(modal.header, "of-modal-title");
    assert.equal(titleEl.textContent, "标题");
    assert.ok(titleEl.getAttribute("id"), "标题应带唯一 id");
    assert.equal(modal.overlay.getAttribute("aria-labelledby"), titleEl.getAttribute("id"));
    assert.equal(modal.box.classList.contains("of-modal-box"), true);
    assert.equal(modal.box.classList.contains("of-modal-box--lg"), true);
    assert.equal(modal.box.getAttribute("role"), "dialog");
    assert.equal(modal.box.getAttribute("aria-modal"), "true");
    assert.equal(modal.box.getAttribute("aria-label"), "标题");
    assert.equal(byClass(modal.header, "of-modal-close").getAttribute("aria-label"), "关闭");
    assert.equal(modal.content.textContent, "正文");
    assert.equal(modal.footer, null);
    assert.equal(doc.listenerCount("keydown"), 1);

    modal.overlay.onclick?.({ target: modal.overlay });
    assert.equal(closed, 1);
    assert.equal(modal.overlay.removed, true);
    assert.equal(doc.activeElement, trigger);
    assert.equal(doc.listenerCount("keydown"), 0);

    modal.close();
    assert.equal(closed, 1);
  });

  it("closedby 按 closeOnBackdrop / closeOnEsc 组合映射，无标题时支持 ariaLabel", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);

    const anyModal = createModal({ el, title: "全开", doc });
    assert.equal(anyModal.overlay.getAttribute("closedby"), "any");

    const escOnly = createModal({ el, title: "仅 Esc", closeOnBackdrop: false, doc });
    assert.equal(escOnly.overlay.getAttribute("closedby"), "closerequest");

    const locked = createModal({ el, title: "", ariaLabel: "确认操作", closeOnEsc: false, doc });
    assert.equal(locked.overlay.getAttribute("closedby"), "none");
    assert.equal(locked.overlay.getAttribute("aria-labelledby"), null);
    assert.equal(locked.overlay.getAttribute("aria-label"), "确认操作");

    anyModal.close();
    escOnly.close();
    locked.close();
  });

  it("原生 dialog 模式：自动 showModal、无 role/aria-modal 与无文档 keydown 监听、close 事件幂等清理", async () => {
    const doc = new FakeDoc();
    const el = makeNativeEl(doc);
    let closed = 0;
    const modal = createModal({
      el,
      title: "原生弹窗",
      body: "内容",
      doc,
      onClose: () => {
        closed += 1;
      },
    });
    const dialog = modal.overlay as NativeFakeDialog;
    dialog.isConnected = true;

    assert.equal(dialog.getAttribute("role"), null);
    assert.equal(dialog.getAttribute("aria-modal"), null);
    assert.equal(modal.box.getAttribute("role"), null);
    assert.equal(modal.box.getAttribute("aria-modal"), null);
    assert.equal(doc.listenerCount("keydown"), 0);

    await Promise.resolve();
    assert.equal(dialog.showModalCalls, 1);
    assert.equal(dialog.open, true);

    dialog.close();
    assert.equal(closed, 1);
    assert.equal(dialog.removed, true);
    assert.equal(dialog.listenerCount("close"), 0);

    modal.close();
    assert.equal(closed, 1);
  });

  it("原生 dialog 模式：closeOnEsc=false 阻止 cancel 事件", () => {
    const doc = new FakeDoc();
    const el = makeNativeEl(doc);
    let closed = 0;
    const modal = createModal({
      el,
      title: "禁止 Esc",
      closeOnEsc: false,
      doc,
      onClose: () => {
        closed += 1;
      },
    });
    const dialog = modal.overlay as NativeFakeDialog;
    dialog.isConnected = true;
    modal.open();

    const cancelEvent = makeEvent({ type: "cancel" });
    dialog.dispatchEvent(cancelEvent);
    assert.equal(cancelEvent.defaultPrevented, true);
    assert.equal(dialog.open, true);
    assert.equal(closed, 0);

    modal.close();
    assert.equal(closed, 1);
    assert.equal(dialog.listenerCount("cancel"), 0);
  });

  it("原生 dialog 模式：不支持 closedBy 时仅在框外按下且框外抬起才关闭", () => {
    const prev = (globalThis as any).HTMLDialogElement;
    delete (globalThis as any).HTMLDialogElement;
    try {
      const doc = new FakeDoc();
      const el = makeNativeEl(doc);
      const modal = createModal({ el, title: "轻点兜底", doc });
      const dialog = modal.overlay as NativeFakeDialog;
      dialog.isConnected = true;
      modal.open();
      assert.equal(dialog.listenerCount("pointerdown"), 1);
      assert.equal(dialog.listenerCount("pointerup"), 1);

      // 框内按下拖到框外抬起：不关闭
      dialog.dispatchEvent(makeEvent({ type: "pointerdown", clientX: 200, clientY: 200 }));
      dialog.dispatchEvent(makeEvent({ type: "pointerup", clientX: 20, clientY: 20 }));
      assert.equal(dialog.open, true);

      // 框外按下且框外抬起：关闭
      dialog.dispatchEvent(makeEvent({ type: "pointerdown", clientX: 20, clientY: 20 }));
      dialog.dispatchEvent(makeEvent({ type: "pointerup", clientX: 25, clientY: 25 }));
      assert.equal(dialog.open, false);
      assert.equal(dialog.closeCalls, 1);
      assert.equal(dialog.removed, true);
    } finally {
      if (prev !== undefined) (globalThis as any).HTMLDialogElement = prev;
    }
  });

  it("原生 dialog 模式：原生支持 closedBy 时不注册 pointerdown/pointerup 兜底监听", () => {
    const prev = (globalThis as any).HTMLDialogElement;
    (globalThis as any).HTMLDialogElement = class {
      get closedBy() {
        return "auto";
      }
    };
    try {
      const doc = new FakeDoc();
      const el = makeNativeEl(doc);
      const modal = createModal({ el, title: "原生 closedBy", doc });
      const dialog = modal.overlay as NativeFakeDialog;
      assert.equal(dialog.listenerCount("pointerdown"), 0);
      assert.equal(dialog.listenerCount("pointerup"), 0);
      assert.equal(dialog.onclick, null);
      modal.close();
    } finally {
      if (prev === undefined) delete (globalThis as any).HTMLDialogElement;
      else (globalThis as any).HTMLDialogElement = prev;
    }
  });

  it("点击遮罩内部不关闭；关闭按钮可关闭", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    let closed = 0;
    const modal = createModal({ el, title: "A", body: "B", doc, onClose: () => { closed += 1; } });

    modal.overlay.onclick?.({ target: modal.box });
    assert.equal(closed, 0);
    assert.equal(modal.overlay.removed, false);

    byClass(modal.header, "of-modal-close").onclick?.({});
    assert.equal(closed, 1);
    assert.equal(modal.overlay.removed, true);
  });

  it("Esc 关闭并移除文档监听；closeOnEsc=false 不响应", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    let closed = 0;
    createModal({ el, title: "A", doc, onClose: () => { closed += 1; } });

    doc.dispatchEvent(makeEvent({ type: "keydown", key: "Escape" }));
    assert.equal(closed, 1);
    assert.equal(doc.listenerCount("keydown"), 0);

    let kept = 0;
    createModal({ el, title: "B", doc, closeOnEsc: false, onClose: () => { kept += 1; } });
    doc.dispatchEvent(makeEvent({ type: "keydown", key: "Escape" }));
    assert.equal(kept, 0);
  });

  it("footer 渲染；closeOnBackdrop=false 不因遮罩关闭", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const footerButton = el("button", null, "确定");
    const modal = createModal({
      el,
      title: "F",
      footer: [footerButton],
      closeOnBackdrop: false,
      doc,
    });

    assert.ok(modal.footer);
    assert.equal(modal.footer.children.length, 1);
    assert.equal(modal.footer.children[0], footerButton);

    modal.overlay.onclick?.({ target: modal.overlay });
    assert.equal(modal.overlay.removed, false);

    modal.close();
    assert.equal(modal.overlay.removed, true);
  });

  it("Tab / Shift+Tab 在首尾可聚焦元素间环绕", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const firstBody = el("button", null, "正文一");
    const lastBody = el("button", null, "正文二");
    const modal = createModal({ el, title: "陷阱", body: [firstBody, lastBody], doc });

    doc.activeElement = null;
    const initialTab = makeEvent({ type: "keydown", key: "Tab" });
    doc.dispatchEvent(initialTab);
    assert.equal(initialTab.defaultPrevented, true);
    assert.equal(doc.activeElement, byClass(modal.header, "of-modal-close"));

    const focusables = modal.box.querySelectorAll("button");
    assert.equal(focusables.length, 3);
    const first = focusables[0]!;
    const last = focusables[2]!;

    last.focus();
    const wrapForward = makeEvent({ type: "keydown", key: "Tab" });
    doc.dispatchEvent(wrapForward);
    assert.equal(wrapForward.defaultPrevented, true);
    assert.equal(doc.activeElement, first);

    first.focus();
    const wrapBack = makeEvent({ type: "keydown", key: "Tab", shiftKey: true });
    doc.dispatchEvent(wrapBack);
    assert.equal(wrapBack.defaultPrevented, true);
    assert.equal(doc.activeElement, last);
  });
});

// ---------------------------------------------------------------------------
// 渐进披露浮层
// ---------------------------------------------------------------------------

describe("createPopover", () => {
  function setup(options: Record<string, any> = {}) {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const trigger = createButton({ el, label: "更多操作" });
    const changes: boolean[] = [];
    const popover = createPopover({
      el,
      trigger,
      content: "浮层内容",
      doc,
      onOpenChange: (open) => {
        changes.push(open);
      },
      ...options,
    });
    return { doc, el, trigger, changes, popover };
  }

  it("结构：根节点、面板 placement 与默认隐藏态、内容与触发器顺序", () => {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const block = el("div", "row", "第一行");
    const trigger = createButton({ el, label: "更多操作" });
    const popover = createPopover({
      el,
      trigger,
      content: [block, "第二行"],
      placement: "bottom-end",
      doc,
    });
    const root = popover.root as FakeEl;
    const panel = popover.panel as FakeEl;

    assert.equal(root.classList.contains("of-popover"), true);
    assert.equal(panel.classList.contains("of-popover__panel"), true);
    assert.equal(panel.classList.contains("of-popover__panel--bottom-end"), true);
    assert.equal(panel.hidden, true);
    assert.equal(root.children[0], trigger);
    assert.equal(root.children[1], panel);
    assert.equal(panel.children[0], block);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(popover.isOpen(), false);
    assert.match(panel.textContent, /第一行/);
    assert.match(panel.textContent, /第二行/);
  });

  it("点击触发器开关并同步 aria、类名与文档监听", () => {
    const { doc, trigger, changes, popover } = setup();

    trigger.onclick?.(makeEvent({ type: "click" }));
    assert.equal(popover.isOpen(), true);
    assert.equal((popover.panel as FakeEl).hidden, false);
    assert.equal((popover.root as FakeEl).classList.contains("is-open"), true);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(doc.listenerCount("pointerdown"), 1);
    assert.equal(doc.listenerCount("mousedown"), 1);
    assert.equal(doc.listenerCount("keydown"), 1);
    assert.deepEqual(changes, [true]);

    trigger.onclick?.(makeEvent({ type: "click" }));
    assert.equal(popover.isOpen(), false);
    assert.equal((popover.panel as FakeEl).hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(doc.listenerCount("pointerdown"), 0);
    assert.equal(doc.listenerCount("mousedown"), 0);
    assert.equal(doc.listenerCount("keydown"), 0);
    assert.deepEqual(changes, [true, false]);
  });

  it("点击外部关闭，点击面板内部不关闭", () => {
    const { doc, el, popover } = setup();
    popover.open();
    assert.equal(popover.isOpen(), true);

    doc.dispatchEvent(makeEvent({ type: "pointerdown", target: popover.panel }));
    assert.equal(popover.isOpen(), true);

    doc.dispatchEvent(makeEvent({ type: "mousedown", target: popover.root }));
    assert.equal(popover.isOpen(), true);

    doc.dispatchEvent(makeEvent({ type: "pointerdown", target: el("div", "outside") }));
    assert.equal(popover.isOpen(), false);
    assert.equal(doc.listenerCount("pointerdown"), 0);
    assert.equal(doc.listenerCount("keydown"), 0);
  });

  it("Escape 关闭并恢复触发器焦点", () => {
    const { doc, trigger, popover } = setup();
    assert.equal(doc.activeElement, null);
    popover.open();

    const event = makeEvent({ type: "keydown", key: "Escape" });
    doc.dispatchEvent(event);
    assert.equal(popover.isOpen(), false);
    assert.equal(event.defaultPrevented, true);
    assert.equal(doc.activeElement, trigger);

    doc.dispatchEvent(makeEvent({ type: "keydown", key: "Enter" }));
    assert.equal(popover.isOpen(), false);
  });

  it("dispose 关闭并摘除文档监听，幂等且之后不再打开", () => {
    const { doc, trigger, changes, popover } = setup();
    popover.open();
    assert.equal(doc.listenerCount("keydown"), 1);

    popover.dispose();
    assert.equal(popover.isOpen(), false);
    assert.equal(doc.listenerCount("pointerdown"), 0);
    assert.equal(doc.listenerCount("mousedown"), 0);
    assert.equal(doc.listenerCount("keydown"), 0);
    assert.deepEqual(changes, [true, false]);

    trigger.onclick?.(makeEvent({ type: "click" }));
    assert.equal(popover.isOpen(), false);
    assert.doesNotThrow(() => popover.dispose());
  });

  it("toggle 与 placement 缺省值", () => {
    const { popover } = setup();
    assert.equal(
      (popover.panel as FakeEl).classList.contains("of-popover__panel--top-start"),
      true,
    );
    popover.toggle();
    assert.equal(popover.isOpen(), true);
    popover.toggle();
    assert.equal(popover.isOpen(), false);
  });
});

describe("createPopoverGroup", () => {
  function setupGroup() {
    const doc = new FakeDoc();
    const el = makeEl(doc);
    const group = createPopoverGroup();
    const first = group.add(
      createPopover({ el, trigger: createButton({ el, label: "一" }), content: "甲", doc }),
    );
    const second = group.add(
      createPopover({ el, trigger: createButton({ el, label: "二" }), content: "乙", doc }),
    );
    return { doc, el, group, first, second };
  }

  it("打开一个自动关闭组内其它成员（handle 与触发器点击两条路径）", () => {
    const { first, second } = setupGroup();

    first.open();
    assert.equal(first.isOpen(), true);
    second.open();
    assert.equal(first.isOpen(), false);
    assert.equal(second.isOpen(), true);

    // 触发器点击走手柄 toggle → 分组包裹的 open 同样互斥
    const firstTrigger = (first.root as FakeEl).children[0] as FakeEl;
    firstTrigger.onclick?.(makeEvent({ type: "click" }));
    assert.equal(first.isOpen(), true);
    assert.equal(second.isOpen(), false);
  });

  it("closeAll 收起全部；dispose 收起后成员各自独立", () => {
    const { group, first, second } = setupGroup();
    first.open();
    assert.equal(first.isOpen(), true);
    second.open();
    assert.equal(second.isOpen(), true);

    group.closeAll();
    assert.equal(first.isOpen(), false);
    assert.equal(second.isOpen(), false);

    group.dispose();
    assert.doesNotThrow(() => group.dispose());
    first.open();
    assert.equal(first.isOpen(), true);
    assert.doesNotThrow(() => group.closeAll());
  });

  it("重复注册同一成员不重复包裹", () => {
    const { group, first } = setupGroup();
    assert.equal(group.add(first), first);
    group.add(first);
    first.open();
    assert.equal(first.isOpen(), true);
  });
});

// ---------------------------------------------------------------------------
// 提示条
// ---------------------------------------------------------------------------

describe("createBanner", () => {
  it("四种 tone 与 role 语义", () => {
    const el = makeEl();
    for (const tone of ["info", "success", "warning", "error"] as const) {
      const banner = createBanner({ el, tone, message: tone });
      assert.equal(banner.root.classList.contains("of-banner"), true);
      assert.equal(banner.root.classList.contains(`of-banner--${tone}`), true);
      assert.equal(banner.root.getAttribute("role"), tone === "error" ? "alert" : "status");
    }
  });

  it("动态改文案、明细与色调", () => {
    const el = makeEl();
    const banner = createBanner({ el, tone: "info", message: "旧", detail: "旧明细" });
    banner.setMessage("新", "新明细");
    assert.equal(byClass(banner.root, "of-banner__message").textContent, "新");
    const detail = byClass(banner.root, "of-banner__detail");
    assert.equal(detail.textContent, "新明细");
    assert.equal(detail.hidden, false);

    banner.setMessage("仅消息");
    assert.equal(detail.textContent, "");
    assert.equal(detail.hidden, true);

    banner.setTone("error");
    assert.equal(banner.root.classList.contains("of-banner--info"), false);
    assert.equal(banner.root.classList.contains("of-banner--error"), true);
    assert.equal(banner.root.getAttribute("role"), "alert");
  });

  it("dismissible 关闭只回调一次并移除节点", () => {
    const el = makeEl();
    let dismissed = 0;
    const banner = createBanner({
      el,
      message: "提示",
      dismissible: true,
      onDismiss: () => {
        dismissed += 1;
      },
    });
    const close = byClass(banner.root, "of-banner__close");
    close.onclick?.({});
    assert.equal(dismissed, 1);
    assert.equal(banner.root.removed, true);

    close.onclick?.({});
    assert.equal(dismissed, 1);
  });

  it("不可关闭时不渲染关闭按钮", () => {
    const el = makeEl();
    const banner = createBanner({ el, message: "提示" });
    assert.equal(hasClassSomewhere(banner.root, "of-banner__close"), false);
  });
});

// ---------------------------------------------------------------------------
// 卡片
// ---------------------------------------------------------------------------

describe("createCard", () => {
  it("标题、副标题、操作区与正文", () => {
    const el = makeEl();
    const edit = el("button", null, "编辑");
    const card = createCard({
      el,
      title: "标题",
      subtitle: "副标题",
      actions: [edit],
      body: "正文",
      tone: "accent",
    });

    assert.equal(card.root.classList.contains("of-card"), true);
    assert.equal(card.root.classList.contains("of-card--accent"), true);
    assert.equal(byClass(card.root, "of-card-title").textContent, "标题");
    assert.equal(byClass(card.root, "of-card-subtitle").textContent, "副标题");
    assert.equal(byClass(card.root, "of-card-actions").children[0], edit);
    assert.equal(card.body.textContent, "正文");
  });

  it("无头部时只有正文；body 支持节点数组", () => {
    const el = makeEl();
    const card = createCard({ el, body: [el("p", null, "一"), el("p", null, "二")] });
    assert.equal(hasClassSomewhere(card.root, "of-card-header"), false);
    assert.equal(card.body.children.length, 2);
    assert.equal(card.body.textContent, "一二");
  });
});

// ---------------------------------------------------------------------------
// 表格
// ---------------------------------------------------------------------------

describe("createTable", () => {
  const columns = [
    { key: "name", label: "名称" },
    { key: "hp", label: "生命", render: (row: any) => `${row.hp}/${row.maxHp}` },
    { key: "tag", label: "标记", render: (row: any) => row.tagNode },
  ];

  function rows(el: (tag: string, className?: string | null, text?: string) => FakeEl) {
    return [
      { name: "甲", hp: 3, maxHp: 10, tagNode: el("strong", null, "友") },
      { name: "乙", hp: 8, maxHp: 10, tagNode: el("strong", null, "敌") },
    ];
  }

  it("列头、默认单元格与自定义 render（字符串/节点）", () => {
    const el = makeEl();
    const table = createTable({ el, columns, rows: rows(el) });
    const tableEl = byClass(table.root, "of-table");

    const headers = walk(tableEl)
      .filter((node) => node.tag === "th")
      .map((node) => node.textContent);
    assert.deepEqual(headers, ["名称", "生命", "标记"]);

    const cells = walk(tableEl)
      .filter((node) => node.tag === "td")
      .map((node) => node.textContent);
    assert.deepEqual(cells, ["甲", "3/10", "友", "乙", "8/10", "敌"]);

    assert.equal(walk(tableEl).filter((node) => node.tag === "tr").length, 3);
  });

  it("空行自动回退空态，update 双向切换", () => {
    const el = makeEl();
    const table = createTable({
      el,
      columns: [{ key: "name", label: "名称" }],
      emptyText: "没有会话",
    });

    assert.equal(hasClassSomewhere(table.root, "of-table"), false);
    assert.equal(byClass(table.root, "of-empty__title").textContent, "没有会话");

    table.update([{ name: "甲" }]);
    assert.equal(hasClassSomewhere(table.root, "of-table"), true);
    assert.equal(hasClassSomewhere(table.root, "of-empty"), false);

    table.update([]);
    assert.equal(hasClassSomewhere(table.root, "of-table"), false);
    assert.equal(hasClassSomewhere(table.root, "of-empty"), true);
  });

  it("默认空文案", () => {
    const el = makeEl();
    const table = createTable({ el });
    assert.equal(byClass(table.root, "of-empty__title").textContent, "（暂无数据）");
  });
});

// ---------------------------------------------------------------------------
// 空态 / 错误态 / 加载态
// ---------------------------------------------------------------------------

describe("createEmptyState", () => {
  it("标题、描述与操作节点", () => {
    const el = makeEl();
    const action = el("button", null, "新建");
    const root = createEmptyState({ el, title: "空", description: "还没有内容", action });

    assert.equal(root.classList.contains("of-empty"), true);
    assert.equal(byClass(root, "of-empty__title").textContent, "空");
    assert.equal(byClass(root, "of-empty__description").textContent, "还没有内容");
    assert.equal(byClass(root, "of-empty__action").children[0], action);
  });

  it("默认标题", () => {
    const el = makeEl();
    assert.equal(byClass(createEmptyState({ el }), "of-empty__title").textContent, "暂无内容");
  });
});

describe("createErrorState", () => {
  it("错误码、主消息、多条明细与重试", () => {
    const el = makeEl();
    let retries = 0;
    const details = ["world.hp 应为数字", "characters.C1.name 缺失"];
    const root = createErrorState({
      el,
      title: "参数错误",
      message: "提交被拒绝",
      code: "VALIDATION_FAILED",
      details,
      onRetry: () => {
        retries += 1;
      },
    });

    assert.equal(root.classList.contains("of-error"), true);
    assert.equal(root.getAttribute("role"), "alert");
    assert.equal(byClass(root, "of-error__title").textContent, "参数错误");
    assert.equal(byClass(root, "of-error__code").textContent, "VALIDATION_FAILED");
    assert.equal(byClass(root, "of-error__message").textContent, "提交被拒绝");

    const items = walk(root).filter((node) => node.tag === "li");
    assert.equal(items.length, 2);
    assert.equal(items[0]?.textContent, details[0]);
    assert.equal(items[1]?.textContent, details[1]);

    byClass(root, "of-error__retry").onclick?.({});
    assert.equal(retries, 1);
  });

  it("details 支持单字符串；无 onRetry 不渲染按钮", () => {
    const el = makeEl();
    const root = createErrorState({ el, details: "只有一条" });
    const items = walk(root).filter((node) => node.tag === "li");
    assert.equal(items.length, 1);
    assert.equal(items[0]?.textContent, "只有一条");
    assert.equal(hasClassSomewhere(root, "of-error__retry"), false);
  });
});

describe("createLoadingState", () => {
  it("默认阻塞态与 inline 切换", () => {
    const el = makeEl();
    const root = createLoadingState({ el });
    assert.equal(root.classList.contains("of-loading"), true);
    assert.equal(root.classList.contains("is-inline"), false);
    assert.equal(root.getAttribute("role"), "status");
    assert.equal(root.getAttribute("aria-live"), "polite");
    assert.equal(byClass(root, "of-loading__text").textContent, "加载中…");

    const inline = createLoadingState({ el, text: "读取中", inline: true });
    assert.equal(inline.classList.contains("of-loading"), true);
    assert.equal(inline.classList.contains("is-inline"), true);
    assert.equal(byClass(inline, "of-loading__text").textContent, "读取中");
  });
});

// ---------------------------------------------------------------------------
// 统一出口
// ---------------------------------------------------------------------------

describe("web/ui/index.js", () => {
  it("统一导出全部 20 个工厂与图标名表", () => {
    const names = [
      "createButton",
      "createInput",
      "createSelect",
      "createProgressBar",
      "createBadge",
      "createSwitch",
      "createSegmented",
      "createIcon",
      "createTabs",
      "createTree",
      "createModal",
      "createBanner",
      "createPopover",
      "createPopoverGroup",
      "createCard",
      "createTable",
      "createEmptyState",
      "createErrorState",
      "createLoadingState",
      "createSplitter",
    ];
    for (const name of names) {
      assert.equal(typeof (ui as Record<string, unknown>)[name], "function", name);
    }
    assert.equal(names.length, 20);
    assert.equal(Array.isArray(ui.ICON_NAMES), true);
    assert.equal(ui.ICON_NAMES.length, ICON_NAMES.length);
  });

  it("工厂可经统一出口直接调用", () => {
    const el = makeEl();
    assert.equal(createButton({ el, label: "ok" }).tag, "button");
    assert.equal(createInput({ el }).tag, "input");
    assert.equal(createSelect({ el }).tag, "select");
    assert.equal(createProgressBar({ el }).root.classList.contains("of-progress"), true);
    assert.equal(createBadge({ el }).root.classList.contains("of-badge"), true);
    assert.equal(createSwitch({ el }).root.classList.contains("of-switch"), true);
    assert.equal(createSegmented({ el }).root.classList.contains("of-segmented"), true);
    assert.equal(createIcon({ el, name: "plus" }).classList.contains("of-icon"), true);
    assert.equal(createTabs({ el }).root.getAttribute("role"), "tablist");
    assert.equal(createTree({ el }).root.getAttribute("role"), "tree");
    assert.equal(createModal({ el, doc: new FakeDoc() }).box.getAttribute("role"), "dialog");
    assert.equal(createBanner({ el }).root.getAttribute("role"), "status");
    assert.equal(
      createPopover({ el, trigger: el("button"), content: "内容", doc: new FakeDoc() }).root.classList.contains(
        "of-popover",
      ),
      true,
    );
    assert.equal(typeof createPopoverGroup().add, "function");
    assert.equal(createCard({ el }).root.classList.contains("of-card"), true);
    assert.equal(createTable({ el }).root.classList.contains("of-table-wrap"), true);
    assert.equal(createEmptyState({ el }).classList.contains("of-empty"), true);
    assert.equal(createErrorState({ el }).classList.contains("of-error"), true);
    assert.equal(createLoadingState({ el }).classList.contains("of-loading"), true);
    assert.equal(
      createSplitter({ el, doc: new FakeDoc() }).root.classList.contains("of-splitter"),
      true,
    );
  });
});
