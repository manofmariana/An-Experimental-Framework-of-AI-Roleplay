/**
 * web/views/play-ui-events.js 单元测试（unit 层，零 IO，fake DOM + fake timers）。
 *
 * 覆盖：
 * - transition.changed.uiEvents 逐条派发 ofair:ui-event 可取消 CustomEvent（detail = 条目）；
 * - 自定义监听器 preventDefault() 时抑制默认 Toast；无 CustomEvent/无宿主时安全降级；
 * - payload.title/message/text 优先提取 Toast 标题/正文，兜底事件名；
 * - Toast 堆叠上限、关闭钮、定时自动移除、dispose 清理定时器与节点。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  UI_EVENT_NAME,
  UI_TOAST_DURATION_MS,
  UI_TOAST_MAX,
  createUiToastStack,
  dispatchUiEvents,
  uiEventText,
} from "../web/views/play-ui-events.js";
import { createSessionStore } from "../web/session-store.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM / CustomEvent / 定时器
// ---------------------------------------------------------------------------

function splitClasses(value: string): string[] {
  return value.split(/\s+/).filter((part) => part !== "");
}

class FakeEl {
  readonly tag: string;
  className = "";
  type = "";
  title = "";
  hidden = false;
  disabled = false;
  parent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly attributes = new Map<string, string>();
  onclick: (() => void) | null = null;
  private text = "";

  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.text = String(value ?? "");
    this.children.length = 0;
  }
  appendChild(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    const parent = this.parent;
    if (parent === null) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parent = null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap((child) => walk(child))];
}

function findAll(root: FakeEl, className: string): FakeEl[] {
  return walk(root).filter((node) => splitClasses(node.className).includes(className));
}

class FakeCustomEvent {
  readonly type: string;
  readonly detail: unknown;
  readonly cancelable: boolean;
  defaultPrevented = false;
  constructor(type: string, init: { detail?: unknown; cancelable?: boolean } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.cancelable = init.cancelable === true;
  }
  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }
}

class FakeTarget {
  readonly events: FakeCustomEvent[] = [];
  private readonly listeners = new Map<string, Array<(event: FakeCustomEvent) => void>>();
  addEventListener(type: string, fn: (event: FakeCustomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event: FakeCustomEvent): boolean {
    this.events.push(event);
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return !event.defaultPrevented;
  }
}

function fakeTimers() {
  let seq = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    pending,
    setTimeout(fn: () => void, ms: number): number {
      const id = seq;
      seq += 1;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id: unknown): void {
      pending.delete(id as number);
    },
  };
}

const ITEM = {
  event: "upgrade_ready",
  payload: { title: "升级提醒", message: "林雾 可以升级", cid: "C1" },
  triggerId: "sys_upgrade_ready",
  bindingKey: "c=C1",
};

// ---------------------------------------------------------------------------
// uiEventText
// ---------------------------------------------------------------------------

describe("uiEventText：语义标题/正文优先级与兜底", () => {
  it("title > message > text > event；title 存在时正文取 message/text", () => {
    assert.deepEqual(uiEventText({ event: "e", payload: { title: "标题", message: "正文", text: "文本" } }), {
      title: "标题",
      body: "正文",
      event: "e",
    });
    assert.deepEqual(uiEventText({ event: "e", payload: { title: "标题", text: "文本" } }), {
      title: "标题",
      body: "文本",
      event: "e",
    });
    assert.deepEqual(uiEventText({ event: "e", payload: { message: "消息", text: "文本" } }), {
      title: "消息",
      body: "文本",
      event: "e",
    });
    assert.deepEqual(uiEventText({ event: "e", payload: { text: "文本" } }), {
      title: "文本",
      body: "",
      event: "e",
    });
  });

  it("payload 缺失/为空/空白字段时兜底显示事件名", () => {
    assert.deepEqual(uiEventText({ event: "custom_event" }), {
      title: "custom_event",
      body: "",
      event: "custom_event",
    });
    assert.deepEqual(uiEventText({ event: "custom_event", payload: null as any }), {
      title: "custom_event",
      body: "",
      event: "custom_event",
    });
    assert.deepEqual(uiEventText({ event: "custom_event", payload: { title: "  ", message: "" } }), {
      title: "custom_event",
      body: "",
      event: "custom_event",
    });
    assert.deepEqual(uiEventText(null), { title: "提示", body: "", event: "提示" });
  });
});

// ---------------------------------------------------------------------------
// dispatchUiEvents
// ---------------------------------------------------------------------------

describe("dispatchUiEvents：CustomEvent 派发与默认 Toast 抑制", () => {
  it("逐条派发可取消的 ofair:ui-event（detail = 条目），未取消条目触发 onToast", () => {
    const target = new FakeTarget();
    const toasts: unknown[] = [];
    const results = dispatchUiEvents([ITEM, { event: "second", payload: {} }], {
      target,
      CustomEventImpl: FakeCustomEvent,
      onToast: (item) => toasts.push(item),
    });
    assert.equal(results.length, 2);
    assert.equal(target.events.length, 2);
    assert.equal(target.events[0]!.type, UI_EVENT_NAME);
    assert.equal(target.events[0]!.detail, ITEM);
    assert.equal(target.events[0]!.cancelable, true);
    assert.deepEqual(results.map((item) => item.cancelled), [false, false]);
    assert.equal(toasts.length, 2);
    assert.equal(toasts[0], ITEM);
  });

  it("自定义监听器 preventDefault() 时抑制默认 Toast 并标记 cancelled", () => {
    const target = new FakeTarget();
    target.addEventListener(UI_EVENT_NAME, (event) => event.preventDefault());
    const toasts: unknown[] = [];
    const results = dispatchUiEvents([ITEM], {
      target,
      CustomEventImpl: FakeCustomEvent,
      onToast: (item) => toasts.push(item),
    });
    assert.equal(results[0]!.cancelled, true);
    assert.equal(toasts.length, 0);
  });

  it("只取消被拦截的条目：其余条目仍触发 Toast", () => {
    const target = new FakeTarget();
    target.addEventListener(UI_EVENT_NAME, (event) => {
      if ((event.detail as { event?: string }).event === "blocked") event.preventDefault();
    });
    const toasts: string[] = [];
    dispatchUiEvents([{ event: "blocked", payload: {} }, { event: "allowed", payload: {} }], {
      target,
      CustomEventImpl: FakeCustomEvent,
      onToast: (item) => toasts.push((item as { event: string }).event),
    });
    assert.deepEqual(toasts, ["allowed"]);
  });

  it("无 CustomEvent / 无 target / 无 dispatchEvent 的极简宿主安全降级为未取消并弹 Toast", () => {
    const toasts: unknown[] = [];
    // 无 CustomEvent 构造器
    dispatchUiEvents([ITEM], {
      target: new FakeTarget(),
      CustomEventImpl: null,
      onToast: (item) => toasts.push(item),
    });
    // target 无 dispatchEvent
    dispatchUiEvents([ITEM], {
      target: {},
      CustomEventImpl: FakeCustomEvent,
      onToast: (item) => toasts.push(item),
    });
    // 无 target 且宿主无 window 全局（Node 环境）
    dispatchUiEvents([ITEM], { onToast: (item) => toasts.push(item) });
    assert.equal(toasts.length, 3);

    // 非数组 / 非法条目被安全跳过
    assert.deepEqual(dispatchUiEvents(null as any), []);
    const target = new FakeTarget();
    const skipped = dispatchUiEvents([null as any, "x" as any, ITEM], {
      target,
      CustomEventImpl: FakeCustomEvent,
    });
    assert.equal(skipped.length, 1);
    assert.equal(target.events.length, 1);
  });

  it("session-store 的 transition.changed.uiEvents 经派发通道触达监听器并弹 Toast", () => {
    const store = createSessionStore();
    store.dispatch({
      type: "snapshot",
      runId: "run-1",
      revision: 0,
      state: { world: {}, characters: {} },
      events: [],
      history: null,
      pipeline: { seq: 0, phase: "await_player", interrupted: false, pending_incident: false, pendingInvitation: null },
    });
    const target = new FakeTarget();
    const toasts: unknown[] = [];
    let handled = 0;
    store.subscribe((state, meta) => {
      const uiEvents = meta.type === "transition" ? meta.changed?.uiEvents : undefined;
      if (!Array.isArray(uiEvents) || uiEvents.length === 0) return;
      handled += 1;
      dispatchUiEvents(uiEvents as any[], {
        target,
        CustomEventImpl: FakeCustomEvent,
        onToast: (item) => toasts.push(item),
      });
    });
    store.dispatch({
      type: "transition",
      runId: "run-1",
      fromRevision: 0,
      revision: 1,
      changed: { uiEvents: [ITEM] },
      pipeline: { seq: 1, phase: "await_player", interrupted: false, pending_incident: false, pendingInvitation: null },
    });
    assert.equal(handled, 1);
    assert.equal(target.events.length, 1);
    assert.equal(target.events[0]!.type, UI_EVENT_NAME);
    assert.equal(target.events[0]!.detail, ITEM);
    assert.deepEqual(toasts, [ITEM]);
  });
});

// ---------------------------------------------------------------------------
// createUiToastStack
// ---------------------------------------------------------------------------

describe("createUiToastStack：堆叠、关闭、自动清理与上限", () => {
  it("pushUiEvent 渲染标题/正文/关闭钮，并在 4500ms 后自动移除", () => {
    const timers = fakeTimers();
    const stack = createUiToastStack({ el: fakeEl as any, timers, document: null as any });
    assert.equal(stack.root.getAttribute("role"), "region");
    stack.pushUiEvent(ITEM);
    assert.equal(stack.count(), 1);
    assert.equal(stack.root.children.length, 1);
    const toast = stack.root.children[0]!;
    assert.equal(toast.className, "of-toast");
    assert.equal(toast.getAttribute("data-event"), "upgrade_ready");
    assert.equal(findAll(toast, "of-toast-title")[0]!.textContent, "升级提醒");
    assert.equal(findAll(toast, "of-toast-body")[0]!.textContent, "林雾 可以升级");
    assert.equal(findAll(toast, "of-toast-close").length, 1);

    assert.equal(timers.pending.size, 1);
    const [id, scheduled] = [...timers.pending.entries()][0]!;
    assert.equal(scheduled.ms, UI_TOAST_DURATION_MS);
    timers.pending.delete(id);
    scheduled.fn();
    assert.equal(stack.count(), 0);
    assert.equal(stack.root.children.length, 0);
  });

  it("点击关闭钮立即移除并取消其定时器", () => {
    const timers = fakeTimers();
    const stack = createUiToastStack({ el: fakeEl as any, timers, document: null as any });
    stack.push({ title: "提示", body: "内容" });
    assert.equal(timers.pending.size, 1);
    const close = findAll(stack.root.children[0]!, "of-toast-close")[0]!;
    assert.equal(close.type, "button");
    assert.equal(close.getAttribute("aria-label"), "关闭提示");
    close.onclick!();
    assert.equal(stack.count(), 0);
    assert.equal(timers.pending.size, 0);
    // 重复关闭幂等
    close.onclick!();
    assert.equal(stack.count(), 0);
  });

  it("超出同时展示上限（默认 5）裁剪最旧一条", () => {
    const timers = fakeTimers();
    const stack = createUiToastStack({ el: fakeEl as any, timers, document: null as any, max: UI_TOAST_MAX });
    for (let i = 1; i <= 7; i += 1) {
      stack.push({ title: `第 ${i} 条`, event: "e" });
    }
    assert.equal(stack.count(), UI_TOAST_MAX);
    assert.equal(stack.root.children.length, UI_TOAST_MAX);
    const titles = stack.root.children.map(
      (toast: any) => findAll(toast, "of-toast-title")[0]!.textContent,
    );
    assert.deepEqual(titles, ["第 3 条", "第 4 条", "第 5 条", "第 6 条", "第 7 条"]);
    assert.equal(timers.pending.size, UI_TOAST_MAX, "被裁剪条目的定时器同步清理");
  });

  it("dispose 清理全部定时器并从父节点移除容器；dispose 后 push 返回 null", () => {
    const timers = fakeTimers();
    const host = fakeEl("div", "host");
    const stack = createUiToastStack({ el: fakeEl as any, timers, document: null as any });
    host.appendChild(stack.root);
    stack.push({ title: "A" });
    stack.push({ title: "B" });
    assert.equal(timers.pending.size, 2);
    stack.dispose();
    assert.equal(stack.count(), 0);
    assert.equal(timers.pending.size, 0);
    assert.equal(host.children.length, 0);
    assert.equal(stack.push({ title: "C" }), null);
  });

  it("durationMs=0 不设定时器；push 支持字符串与 {message,text} 语义", () => {
    const timers = fakeTimers();
    const stack = createUiToastStack({ el: fakeEl as any, timers, document: null as any, durationMs: 0 });
    stack.push("纯文本提示");
    stack.push({ message: "消息标题", text: "正文文本" });
    assert.equal(stack.count(), 2);
    assert.equal(timers.pending.size, 0);
    const first = findAll(stack.root.children[0]!, "of-toast-title")[0]!;
    assert.equal(first.textContent, "纯文本提示");
    const second = stack.root.children[1]!;
    assert.equal(findAll(second, "of-toast-title")[0]!.textContent, "消息标题");
    assert.equal(findAll(second, "of-toast-body")[0]!.textContent, "正文文本");
  });
});
