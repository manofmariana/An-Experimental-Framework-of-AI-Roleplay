/**
 * web/ui/resizer.js 单元测试（unit 层：零 IO、零网络）：
 * 分隔条 DOM 契约、横/纵拖动、正向/反向方向、min/max（含函数上限）钳制、
 * 双击复位（含 defaultSize=null 清存储）、存储读取/写入/异常容错、
 * 方向键/Shift/Home 键盘调节与 dispose 幂等清理。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSplitter } from "../web/ui/resizer.js";
import type { SplitterStorage } from "../web/ui/resizer.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM：元素与文档都支持监听注册、派发与移除
// ---------------------------------------------------------------------------

type Listener = (event: any) => void;

class FakeClassList {
  constructor(private readonly node: FakeNode) {}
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

class FakeNode {
  readonly tag: string;
  className = "";
  readonly children: FakeNode[] = [];
  readonly classList: FakeClassList;
  parent: FakeNode | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private text = "";

  constructor(tag: string, className?: string | null, text?: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
    if (className) this.className = className;
    if (text !== undefined) this.textContent = text;
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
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

  dispatch(type: string, fields: Record<string, any> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) listener({ type, ...fields });
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeDoc {
  readonly body = new FakeNode("body");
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

  dispatch(type: string, fields: Record<string, any> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) listener({ type, ...fields });
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeEl() {
  return (tag: string, className?: string | null, text?: string): FakeNode =>
    new FakeNode(tag, className, text);
}

interface TestStorage extends SplitterStorage {
  writes: Array<{ key: string; value: string }>;
  removes: string[];
}

function memoryStorage(): TestStorage {
  const map = new Map<string, string>();
  const writes: Array<{ key: string; value: string }> = [];
  const removes: string[] = [];
  return {
    writes,
    removes,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push({ key, value });
      map.set(key, value);
    },
    removeItem: (key: string) => {
      removes.push(key);
      map.delete(key);
    },
  };
}

interface Harness {
  doc: FakeDoc;
  el: ReturnType<typeof makeEl>;
  storage: TestStorage;
  calls: Array<number | null>;
  size: () => number | null;
  root: FakeNode;
  splitter: ReturnType<typeof createSplitter>;
}

function makeSplitter(overrides: Record<string, any> = {}): Harness {
  const doc = new FakeDoc();
  const el = makeEl();
  const storage = memoryStorage();
  let current: number | null = 200;
  const calls: Array<number | null> = [];
  const splitter = createSplitter({
    el,
    doc,
    storage,
    getSize: () => current,
    setSize: (next: number | null) => {
      current = next;
      calls.push(next);
    },
    min: 100,
    max: 400,
    defaultSize: 300,
    storageKey: "ofair.splitter.test",
    ariaLabel: "拖动调整",
    ...overrides,
  });
  return { doc, el, storage, calls, size: () => current, root: splitter.root as FakeNode, splitter };
}

describe("resizer：DOM 契约与初始化", () => {
  it("水平分隔条：类名、role、tabindex 与 aria 方向", () => {
    const { root } = makeSplitter();
    assert.equal(root.className, "of-splitter of-splitter--horizontal");
    assert.equal(root.getAttribute("role"), "separator");
    assert.equal(root.getAttribute("tabindex"), "0");
    assert.equal(root.getAttribute("aria-orientation"), "vertical");
    assert.equal(root.getAttribute("aria-label"), "拖动调整");
  });

  it("垂直分隔条：类名与 aria 方向互换", () => {
    const harness = makeSplitter({ axis: "vertical", ariaLabel: undefined });
    assert.equal(harness.root.className, "of-splitter of-splitter--vertical");
    assert.equal(harness.root.getAttribute("aria-orientation"), "horizontal");
    assert.equal(harness.root.getAttribute("aria-label"), "调整高度");
  });

  it("已存尺寸读取后应用且不回写；越界钳制；非法值忽略", () => {
    const storage = memoryStorage();
    storage.setItem("k", "250");
    const harness = makeSplitter({ storage, storageKey: "k" });
    assert.deepEqual(harness.calls, [250], "初始化应用已存尺寸");
    assert.deepEqual(storage.writes.length, 1, "初始化不回写（写入来自预置）");

    const overflow = memoryStorage();
    overflow.setItem("k", "900");
    assert.deepEqual(makeSplitter({ storage: overflow, storageKey: "k" }).calls, [400], "上限钳制");

    const underflow = memoryStorage();
    underflow.setItem("k", "10");
    assert.deepEqual(makeSplitter({ storage: underflow, storageKey: "k" }).calls, [100], "下限钳制");

    const garbage = memoryStorage();
    garbage.setItem("k", "abc");
    assert.deepEqual(makeSplitter({ storage: garbage, storageKey: "k" }).calls, [], "非法值不应用");
  });

  it("存储读取抛错：初始化不抛、按无偏好继续", () => {
    const storage: SplitterStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const harness = makeSplitter({ storage, storageKey: "k" });
    assert.deepEqual(harness.calls, []);
    assert.equal(harness.splitter.getStored(), null);

    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    harness.doc.dispatch("pointermove", { clientX: 120 });
    harness.root.dispatch("dblclick", {});
    assert.equal(harness.size(), 300, "写入失败不阻断复位");
  });
});

describe("resizer：指针拖动", () => {
  it("水平正向：右拖变大，抬起清理状态并持久化", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    assert.equal(harness.root.classList.contains("is-dragging"), true);
    assert.equal(harness.doc.body.classList.contains("of-resizing"), true);
    assert.equal(harness.doc.listenerCount("pointermove"), 1);
    assert.equal(harness.doc.listenerCount("pointerup"), 1);
    assert.equal(harness.doc.listenerCount("pointercancel"), 1);

    harness.doc.dispatch("pointermove", { clientX: 140 });
    assert.equal(harness.size(), 240);

    harness.doc.dispatch("pointerup", {});
    assert.equal(harness.root.classList.contains("is-dragging"), false);
    assert.equal(harness.doc.body.classList.contains("of-resizing"), false);
    assert.equal(harness.doc.listenerCount("pointermove"), 0);
    assert.equal(harness.doc.listenerCount("pointerup"), 0);
    assert.equal(harness.doc.listenerCount("pointercancel"), 0);
    assert.deepEqual(harness.storage.writes.at(-1), { key: "ofair.splitter.test", value: "240" });
  });

  it("水平反向（direction=-1）：左拖变大", () => {
    const harness = makeSplitter({ direction: -1 });
    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    harness.doc.dispatch("pointermove", { clientX: 60 });
    assert.equal(harness.size(), 240, "向左 40px → 反向增大 40");
  });

  it("垂直轴读 clientY；向上拖为负向", () => {
    const harness = makeSplitter({ axis: "vertical" });
    harness.root.dispatch("pointerdown", { button: 0, clientY: 50 });
    harness.doc.dispatch("pointermove", { clientY: 80 });
    assert.equal(harness.size(), 230);
    harness.doc.dispatch("pointermove", { clientY: 20 });
    assert.equal(harness.size(), 170);
  });

  it("min/max 钳制；函数上限每次求值", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    harness.doc.dispatch("pointermove", { clientX: 2000 });
    assert.equal(harness.size(), 400, "超大钳到 max");
    harness.doc.dispatch("pointermove", { clientX: -2000 });
    assert.equal(harness.size(), 100, "超小钳到 min");

    let ceiling = 260;
    const dynamic = makeSplitter({ max: () => ceiling });
    dynamic.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    dynamic.doc.dispatch("pointermove", { clientX: 600 });
    assert.equal(dynamic.size(), 260, "函数上限生效");
    ceiling = 220;
    dynamic.doc.dispatch("pointermove", { clientX: 600 });
    assert.equal(dynamic.size(), 220, "函数上限重算");
  });

  it("非主按键不开始拖动", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { button: 2, clientX: 100 });
    assert.equal(harness.root.classList.contains("is-dragging"), false);
    assert.equal(harness.doc.listenerCount("pointermove"), 0);
  });

  it("无 button 字段的 fake 事件按主键处理", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { clientX: 100 });
    assert.equal(harness.root.classList.contains("is-dragging"), true);
  });

  it("pointercancel 结束拖动并持久化", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    harness.doc.dispatch("pointermove", { clientX: 130 });
    harness.doc.dispatch("pointercancel", {});
    assert.equal(harness.doc.listenerCount("pointermove"), 0);
    assert.equal(harness.size(), 230);
  });
});

describe("resizer：双击与键盘", () => {
  it("双击恢复 defaultSize 并写入存储", () => {
    const harness = makeSplitter();
    harness.root.dispatch("dblclick", {});
    assert.equal(harness.size(), 300);
    assert.deepEqual(harness.storage.writes.at(-1), { key: "ofair.splitter.test", value: "300" });
  });

  it("defaultSize=null：双击清空尺寸并移除存储键", () => {
    const storage = memoryStorage();
    storage.setItem("k", "250");
    const harness = makeSplitter({ storage, storageKey: "k", defaultSize: null });
    harness.root.dispatch("dblclick", {});
    assert.equal(harness.size(), null);
    assert.deepEqual(storage.removes, ["k"]);
  });

  it("方向键步长 16、Shift 48，并乘以 direction", () => {
    const forward = makeSplitter();
    forward.root.dispatch("keydown", { key: "ArrowRight" });
    assert.equal(forward.size(), 216);
    forward.root.dispatch("keydown", { key: "ArrowRight", shiftKey: true });
    assert.equal(forward.size(), 264);
    forward.root.dispatch("keydown", { key: "ArrowLeft" });
    assert.equal(forward.size(), 248);

    const reverse = makeSplitter({ direction: -1 });
    reverse.root.dispatch("keydown", { key: "ArrowLeft" });
    assert.equal(reverse.size(), 216, "反向：左键增大");
    reverse.root.dispatch("keydown", { key: "ArrowRight" });
    assert.equal(reverse.size(), 200);

    const vertical = makeSplitter({ axis: "vertical" });
    vertical.root.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(vertical.size(), 216);
    vertical.root.dispatch("keydown", { key: "ArrowUp", shiftKey: true });
    assert.equal(vertical.size(), 168);
  });

  it("不匹配轴的按键与其它键忽略", () => {
    const horizontal = makeSplitter();
    horizontal.root.dispatch("keydown", { key: "ArrowUp" });
    horizontal.root.dispatch("keydown", { key: "PageDown" });
    assert.equal(horizontal.size(), 200);

    const vertical = makeSplitter({ axis: "vertical" });
    vertical.root.dispatch("keydown", { key: "ArrowLeft" });
    assert.equal(vertical.size(), 200);
  });

  it("Home 恢复默认尺寸", () => {
    const harness = makeSplitter();
    harness.root.dispatch("keydown", { key: "ArrowRight" });
    harness.root.dispatch("keydown", { key: "Home" });
    assert.equal(harness.size(), 300);

    const cleared = makeSplitter({ defaultSize: null });
    cleared.root.dispatch("keydown", { key: "Home" });
    assert.equal(cleared.size(), null);
  });
});

describe("resizer：apply / getStored / dispose", () => {
  it("apply 钳制后交给 setSize；null 原样下发", () => {
    const harness = makeSplitter();
    assert.equal(harness.splitter.apply(250), 250);
    assert.equal(harness.size(), 250);
    assert.equal(harness.splitter.apply(9999), 400);
    assert.equal(harness.size(), 400);
    assert.equal(harness.splitter.apply(null), null);
    assert.equal(harness.size(), null);
  });

  it("getStored 读取数值；无键/非法值返回 null", () => {
    const harness = makeSplitter();
    assert.equal(harness.splitter.getStored(), null, "空存储");
    harness.storage.setItem("ofair.splitter.test", "321");
    assert.equal(harness.splitter.getStored(), 321);
    harness.storage.setItem("ofair.splitter.test", "oops");
    assert.equal(harness.splitter.getStored(), null);
  });

  it("dispose：移除全部监听与拖动状态，可重复调用", () => {
    const harness = makeSplitter();
    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    assert.equal(harness.doc.listenerCount("pointermove"), 1);

    harness.splitter.dispose();
    assert.equal(harness.root.classList.contains("is-dragging"), false);
    assert.equal(harness.doc.body.classList.contains("of-resizing"), false);
    assert.equal(harness.doc.listenerCount("pointermove"), 0);
    assert.equal(harness.doc.listenerCount("pointerup"), 0);
    assert.equal(harness.doc.listenerCount("pointercancel"), 0);
    assert.equal(harness.root.listenerCount("pointerdown"), 0);
    assert.equal(harness.root.listenerCount("dblclick"), 0);
    assert.equal(harness.root.listenerCount("keydown"), 0);

    harness.root.dispatch("pointerdown", { button: 0, clientX: 100 });
    harness.root.dispatch("keydown", { key: "ArrowRight" });
    assert.equal(harness.root.classList.contains("is-dragging"), false);
    assert.equal(harness.size(), 200, "dispose 后事件不再生效");

    harness.splitter.dispose(); // 幂等
  });
});
