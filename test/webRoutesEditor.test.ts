/**
 * web/views/routes-editor.js 单元测试（unit 层，零 IO，fake DOM）。
 *
 * 覆盖：
 * - world 模式：顶栏说明「存在即生效，删除即失效」、未保存徽记与「保存路由」按钮禁用联动、
 *   增删改路由字段、前端静态校验报错、onSave 成功清除脏态与 400 失败原位保留脏态；
 * - character 模式：无独立保存钮、任意增删改实时触发 onChange(getRoutes())；
 * - 零 enabled 布尔开关；
 * - prefillRoute 草稿预填与重名自动去重。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoutesEditor, normalizeRoutesMap } from "../web/views/routes-editor.js";

function splitClasses(value: string): string[] {
  return value.split(/\s+/).filter((part) => part !== "");
}

class FakeClassList {
  private readonly node: FakeEl;
  constructor(node: FakeEl) {
    this.node = node;
  }
  add(...names: string[]): void {
    const set = new Set(splitClasses(this.node.className));
    for (const name of names) set.add(name);
    this.node.className = Array.from(set).join(" ");
  }
  remove(...names: string[]): void {
    const set = new Set(splitClasses(this.node.className));
    for (const name of names) set.delete(name);
    this.node.className = Array.from(set).join(" ");
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
  contains(name: string): boolean {
    return splitClasses(this.node.className).includes(name);
  }
}

type Handler = (event?: any) => void;

class FakeEl {
  readonly tag: string;
  className = "";
  value = "";
  type = "";
  title = "";
  placeholder = "";
  id = "";
  hidden = false;
  disabled = false;
  readOnly = false;
  selected = false;
  step: string | number = "";
  parent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly classList: FakeClassList;
  onclick: Handler | null = null;
  onchange: Handler | null = null;
  oninput: Handler | null = null;
  focused = false;
  private text = "";

  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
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
  append(...nodes: FakeEl[]): void {
    for (const node of nodes) this.appendChild(node);
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  focus(): void {
    this.focused = true;
  }
  querySelector(selector: string): FakeEl | null {
    if (!selector.startsWith(".")) return null;
    const cls = selector.slice(1);
    return walk(this).find((n) => n !== this && n.classList.contains(cls)) ?? null;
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
  return walk(root).filter((node) => node.classList.contains(className));
}

function findOne(root: FakeEl, className: string): FakeEl {
  const hits = findAll(root, className);
  assert.equal(hits.length, 1, `期望恰有 1 个 .${className}，实得 ${hits.length}`);
  return hits[0]!;
}

function setInputValue(input: FakeEl, next: string): void {
  input.value = next;
  input.oninput?.({ target: input });
}

function setSelectValue(select: FakeEl, next: string): void {
  select.value = next;
  select.onchange?.({ target: select });
}

describe("web/views/routes-editor.js（通用与私有数值路由编辑器）", () => {
  it("world 模式：载入、脏态徽记与保存按钮联动、无 enabled 开关、校验报错与保存成功", async () => {
    const savedCalls: Array<Record<string, Record<string, unknown>>> = [];
    const editor = createRoutesEditor({
      el: fakeEl,
      scope: "world",
      onSave: async (routes) => {
        savedCalls.push(routes);
        return { ok: true, note: "已保存，修改在新会话生效" };
      },
    });
    const root = editor.root as FakeEl;

    // 顶栏含说明文案且无 enabled 开关
    assert.ok(findOne(root, "routes-scope-hint").textContent.includes("存在即生效，删除即失效"));
    assert.equal(findAll(root, "of-switch").length, 0);

    editor.load({
      shield_absorb: {
        source: "resources.HP.current",
        mode: "intercept",
        direction: "decrease",
        target: "resources.SHIELD.current",
        threshold: "0",
        ratio: 1,
        priority: 10,
      },
    });

    assert.equal(editor.isDirty(), false);
    assert.equal(findOne(root, "routes-dirty").hidden, true);
    assert.equal(findOne(root, "routes-save").disabled, true);

    // 修改字段驱动脏态与保存启用
    const ratioInput = findOne(root, "routes-ratio-input");
    setInputValue(ratioInput, "0.5");
    assert.equal(editor.isDirty(), true);
    assert.equal(findOne(root, "routes-dirty").hidden, false);
    assert.equal(findOne(root, "routes-save").disabled, false);

    // 非法 intercept ratio <= 0：本地校验拦截且不调用 onSave
    setInputValue(ratioInput, "0");
    await editor.save();
    assert.equal(savedCalls.length, 0);
    const fb = findOne(root, "routes-feedback");
    assert.equal(fb.hidden, false);
    assert.ok(fb.classList.contains("is-error"));
    assert.equal(editor.isDirty(), true);

    // 修正后保存成功清除脏态
    setInputValue(ratioInput, "2");
    await editor.save();
    assert.equal(savedCalls.length, 1);
    assert.equal(savedCalls[0]!["shield_absorb"]!["ratio"], 2);
    assert.equal(editor.isDirty(), false);
    assert.equal(findOne(root, "routes-dirty").hidden, true);
    assert.equal(findOne(root, "routes-save").disabled, true);
    assert.ok(findOne(root, "routes-feedback").classList.contains("is-success"));
  });

  it("world 模式：后端返回 ok:false 时原位展示报错并保留脏态；删除即从字典移除", async () => {
    const editor = createRoutesEditor({
      el: fakeEl,
      scope: "world",
      onSave: async () => ({ ok: false, error: "保存失败：active_when 语法错误" }),
    });
    const root = editor.root as FakeEl;
    editor.load({});

    findOne(root, "routes-add").onclick?.();
    assert.equal(findAll(root, "routes-card").length, 1);
    setInputValue(findOne(root, "routes-id-input"), "rage_absorb");
    setInputValue(findOne(root, "routes-source-input"), "resources.HP.current");
    setSelectValue(findOne(root, "routes-mode-select"), "overflow");
    setSelectValue(findOne(root, "routes-direction-select"), "decrease");
    setInputValue(findOne(root, "routes-target-input"), "resources.RAGE.current");
    setInputValue(findOne(root, "routes-threshold-input"), "0");
    setInputValue(findOne(root, "routes-ratio-input"), "-1");
    setInputValue(findOne(root, "routes-active-when-input"), "bad(");

    await editor.save();
    assert.equal(editor.isDirty(), true);
    assert.ok(findOne(root, "routes-feedback").classList.contains("is-error"));
    assert.ok(findOne(root, "routes-feedback").textContent.includes("active_when"));

    // 删除按钮即刻移除条目且恢复干净态
    findOne(root, "routes-remove").onclick?.();
    assert.equal(findAll(root, "routes-card").length, 0);
    assert.deepEqual(editor.getRoutes(), {});
    assert.equal(editor.isDirty(), false);
  });

  it("character 模式：无独立保存钮，增删改实时触发 onChange(getRoutes())", () => {
    const changes: Array<Record<string, Record<string, unknown>>> = [];
    const editor = createRoutesEditor({
      el: fakeEl,
      scope: "character",
      onChange: (routes) => changes.push(routes),
    });
    const root = editor.root as FakeEl;

    assert.equal(findAll(root, "routes-save").length, 0);
    assert.equal(findAll(root, "routes-dirty").length, 0);

    editor.load({
      guard: {
        source: "hp",
        mode: "intercept",
        direction: "decrease",
        target: "shield",
        threshold: 0,
      },
    });
    assert.equal(changes.length, 0, "load 不应误触发 onChange");

    findOne(root, "routes-add").onclick?.();
    assert.equal(changes.length, 1);
    assert.equal(Object.keys(changes[0]!).length, 2);

    const sources = findAll(root, "routes-source-input");
    setInputValue(sources[1]!, "characters.C1.resources.HP.current");
    assert.equal(changes.length, 2);
    assert.equal(changes[1]!["route_2"]!["source"], "characters.C1.resources.HP.current");

    const removes = findAll(root, "routes-remove");
    removes[1]!.onclick?.();
    assert.equal(changes.length, 3);
    assert.deepEqual(Object.keys(editor.getRoutes()), ["guard"]);
  });

  it("prefillRoute 预填草稿与重名自动去重；normalizeRoutesMap 兼容外壳解包", () => {
    const editor = createRoutesEditor({ el: fakeEl, scope: "world" });
    editor.load({
      hp_to_shield: {
        source: { value: "resources.HP.current", tags: [] },
        mode: { value: "intercept", tags: [] },
        direction: { value: "decrease", tags: [] },
        target: { value: "resources.SHIELD.current", tags: [] },
        threshold: { value: "0", tags: [] },
      },
    });
    const createdId = editor.prefillRoute({
      routeId: "hp_to_shield",
      source: "resources.HP.current",
      target: "resources.SHIELD.current",
    });
    assert.equal(createdId, "hp_to_shield_2");
    assert.equal(editor.isDirty(), true);
    const routes = editor.getRoutes();
    assert.equal(routes["hp_to_shield_2"]!["source"], "resources.HP.current");
    assert.equal(routes["hp_to_shield_2"]!["target"], "resources.SHIELD.current");

    assert.deepEqual(
      normalizeRoutesMap({
        a: {
          source: { value: "hp", tags: [] },
          mode: "overflow",
          direction: "increase",
          target: "rage",
          threshold: 10,
        },
      }),
      {
        a: {
          source: "hp",
          mode: "overflow",
          direction: "increase",
          target: "rage",
          threshold: "10",
        },
      },
    );
  });

  it("字段下方渲染完整 .routes-field-hint 说明并保留简洁 placeholder", () => {
    const editor = createRoutesEditor({ el: fakeEl, scope: "world" });
    const root = editor.root as FakeEl;
    editor.load({
      shield_absorb: {
        source: "resources.HP.current",
        mode: "intercept",
        direction: "decrease",
        target: "resources.SHIELD.current",
        threshold: "0",
      },
    });

    assert.equal(findOne(root, "routes-id-input").placeholder, "shield_absorb");
    assert.equal(findOne(root, "routes-source-input").placeholder, "resources.HP.current");
    assert.equal(findOne(root, "routes-target-input").placeholder, "resources.SHIELD.current");
    assert.equal(findOne(root, "routes-threshold-input").placeholder, "0");
    assert.equal(findOne(root, "routes-active-when-input").placeholder, "resources.SHIELD.current > 0");
    assert.equal(findOne(root, "routes-describe-input").placeholder, "说明该路由用途");

    const hints = findAll(root, "routes-field-hint").map((node) => node.textContent);
    assert.ok(hints.some((t) => t.includes("唯一标识") && t.includes("shield_absorb")));
    assert.ok(hints.some((t) => t.includes("characters.C1.resources.HP.current")));
    assert.ok(hints.some((t) => t.includes("characters.C2.resources.HP.current")));
    assert.ok(hints.some((t) => t.includes("resources.HP.max")));
    assert.ok(hints.some((t) => t.includes("无骰子布尔表达式")));
  });
});
