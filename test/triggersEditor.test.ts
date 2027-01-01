/**
 * web/views/triggers-model.js + web/views/triggers-editor.js 单元测试（unit 层，零 IO，fake DOM）。
 *
 * 覆盖：
 * - 从 GET {triggers, raw} 加载工作副本、脏态/保存快照/重置；
 * - 内置只读触发器保护（不可删除、id/name/绑定轴/启用不可改、只读核心分支与条件不可删改、
 *   内置效果前缀不可删改），以及允许追加作者平行分支与尾部效果；
 * - 自定义触发器增删改启停、自动 id 去重且不用 sys_ 前缀、绑定轴与 DNF 分支/条件编辑、
 *   10 类共享效果与可选 lifecycle、buildSavePayload 通过后端 parseTriggersRegistry；
 * - 从变量画布预填草稿（character.* 绑定 + c.<path> 条件、world.* 条件）；
 * - 编辑器：主从列表、只读分支虚线类与 R 徽章、无删改控件、保存/400 原位错误/重置/删除、
 *   变量预填与效果表单渲染。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTriggersRegistry } from "../src/vars/triggers.js";
import {
  TRIGGER_EFFECT_TYPES,
  createDraftForVariable,
  createTriggersModel,
  isBuiltinEffect,
  isBuiltinTrigger,
  isReadonlyBranch,
} from "../web/views/triggers-model.js";
import { createTriggersEditor } from "../web/views/triggers-editor.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖编辑器与通用组件用到的 DOM 面）
// ---------------------------------------------------------------------------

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
  checked = false;
  selected = false;
  rows = 0;
  min: string | number = "";
  max: string | number = "";
  step: string | number = "";
  scrollTop = 0;
  parent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly classList: FakeClassList;
  onclick: Handler | null = null;
  onchange: Handler | null = null;
  oninput: Handler | null = null;
  onkeydown: Handler | null = null;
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
  removeAttribute(name: string): void {
    this.attributes.delete(name);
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

function hasClass(node: FakeEl, className: string): boolean {
  return node.classList.contains(className);
}

function findAll(root: FakeEl, className: string): FakeEl[] {
  return walk(root).filter((node) => hasClass(node, className));
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 后端内置只读触发器的规范视图基线（含全部四个内置触发器）。 */
const BUILTINS = parseTriggersRegistry([]).triggers as any[];

function builtinsClone(): any[] {
  return clone(BUILTINS);
}

const CUSTOM_TRIGGER = {
  id: "t_weather",
  name: "雨天",
  description: "下雨时发出提示",
  enabled: true,
  bindings: [],
  branches: [{ id: "b1", conditions: ['world.weather == "雨"'] }],
  effects: [{ type: "ui_event", event: "rain_start", payload: {} }],
};

function makeEditor(onSave?: (payload: any[]) => any) {
  const calls: any[][] = [];
  const view = createTriggersEditor({
    el: fakeEl as any,
    onSave:
      onSave ??
      (async (payload: any[]) => {
        calls.push(payload);
        return { ok: true, note: "已保存，修改在新会话生效" };
      }),
  });
  return { view, root: view.root as FakeEl, calls };
}

// ---------------------------------------------------------------------------
// 模型：加载 / 脏态 / 干净保存载荷
// ---------------------------------------------------------------------------

describe("triggers-model：加载与 buildSavePayload", () => {
  it("从 {triggers, raw} 初始化工作副本；脏态从 false 开始；载荷通过后端解析", () => {
    const model = createTriggersModel({ triggers: [...builtinsClone(), clone(CUSTOM_TRIGGER)], raw: [] });
    assert.equal(model.isDirty(), false);
    assert.equal(model.getTriggers().length, 5);

    const payload = model.buildSavePayload();
    assert.equal(payload.length, 5);
    const savedCustom = payload.find((item: any) => item.id === "t_weather") as any;
    assert.equal(savedCustom.branches[0].readonly, undefined, "自定义分支不带 readonly: true");
    assert.equal(savedCustom.branches[0].conditions[0], 'world.weather == "雨"');
    assert.deepEqual(savedCustom.effects, [{ type: "ui_event", event: "rain_start" }], "空 payload 被清理");

    const savedBuiltin = payload.find((item: any) => item.id === "sys_gm_interval") as any;
    assert.equal(savedBuiltin.enabled, true);
    assert.equal(savedBuiltin.branches[0].readonly, true);
    assert.deepEqual(savedBuiltin.effects, [{ type: "trigger_gm" }]);

    const registry = parseTriggersRegistry(payload);
    assert.equal(registry.triggers.length, 5);
    assert.equal(registry.triggers.find((item) => item.id === "t_weather")?.branches[0]?.readonly, false);
  });

  it("编辑/保存/重置的脏态切换", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const original = model.getTrigger("sys_upgrade_ready")?.description;
    assert.equal(model.isDirty(), false);
    model.setTriggerField("sys_upgrade_ready", { description: "改过的说明" });
    assert.equal(model.isDirty(), true);
    model.resetToSaved();
    assert.equal(model.isDirty(), false);
    assert.equal(model.getTrigger("sys_upgrade_ready")?.description, original);

    model.setTriggerField("sys_upgrade_ready", { description: "保存前说明" });
    model.markSaved();
    assert.equal(model.isDirty(), false);
    assert.equal(model.getTrigger("sys_upgrade_ready")?.description, "保存前说明");
  });

  it("支持直接传触发器数组，以及空载荷过滤非对象", () => {
    const model = createTriggersModel([clone(CUSTOM_TRIGGER), null as any, { id: "", name: "" }]);
    assert.equal(model.getTriggers().length, 2);
    assert.equal(isBuiltinTrigger(model.getTrigger("t_weather")), false);
    const modelEmpty = createTriggersModel({ triggers: [], raw: [] });
    assert.deepEqual(modelEmpty.getTriggers(), []);
    assert.deepEqual(modelEmpty.buildSavePayload(), []);
  });
});

// ---------------------------------------------------------------------------
// 模型：内置只读保护与允许的追加
// ---------------------------------------------------------------------------

describe("triggers-model：内置触发器保护", () => {
  it("识别内置触发器与只读分支；内置不可删除/改名/改 id/停用/改绑定轴", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const gm = model.getTrigger("sys_gm_interval")!;
    assert.equal(isBuiltinTrigger(gm), true);
    assert.equal(isBuiltinTrigger({ id: "t_x", branches: [{ readonly: true, conditions: ["true"] }] }), true);
    assert.equal(isBuiltinTrigger({ id: "t_x", branches: [{ conditions: ["true"] }] }), false);
    assert.equal(isReadonlyBranch(gm.branches?.[0]), true);

    assert.throws(() => model.removeTrigger("sys_gm_interval"), /内置触发器不可删除/);
    assert.throws(() => model.setTriggerField("sys_gm_interval", { id: "t_x" }), /id 不可修改/);
    assert.throws(() => model.setTriggerField("sys_gm_interval", { name: "改名" }), /名称不可修改/);
    assert.throws(() => model.setTriggerField("sys_gm_interval", { enabled: false }), /不可停用/);
    assert.throws(
      () => model.setTriggerField("sys_gm_interval", { bindings: [] }),
      /绑定轴不可修改/,
    );
    assert.throws(() => model.setTriggerEnabled("sys_gm_interval", false), /不可停用/);
    assert.throws(() => model.addBinding("sys_gm_interval", { var: "c", source: "characters[*]" }), /绑定轴不可修改/);
    // 描述允许修改
    model.setTriggerField("sys_gm_interval", { description: "作者说明" });
    assert.equal(model.getTrigger("sys_gm_interval")?.description, "作者说明");
  });

  it("只读核心分支与内置效果前缀不可删改，可追加作者分支与尾部效果", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    assert.throws(() => model.updateCondition("sys_gm_interval", 0, 0, "false"), /只读分支/);
    assert.throws(() => model.removeCondition("sys_gm_interval", 0, 0), /只读分支/);
    assert.throws(() => model.addCondition("sys_gm_interval", 0), /只读分支/);
    assert.throws(() => model.removeBranch("sys_gm_interval", 0), /只读分支/);
    assert.equal(isBuiltinEffect(model.getTrigger("sys_gm_interval"), 0), true);
    assert.throws(() => model.updateEffect("sys_gm_interval", 0, { type: "set_dead" }), /内置效果不可修改/);
    assert.throws(() => model.removeEffect("sys_gm_interval", 0), /内置效果不可删除/);

    const branch = model.addBranch("sys_gm_interval", { conditions: ["world.time.clock > 0"] });
    assert.equal(branch.readonly, false);
    const added = model.addEffect("sys_gm_interval", "ui_event");
    assert.equal(added.type, "ui_event");
    model.updateEffect("sys_gm_interval", 1, { event: "custom_event" });

    const payload = model.buildSavePayload();
    const saved = payload.find((item: any) => item.id === "sys_gm_interval") as any;
    assert.equal(saved.branches.length, 2);
    assert.equal(saved.branches[0].readonly, true);
    assert.equal(saved.branches[0].conditions[0], "sys.gm_trigger == true");
    assert.equal(saved.branches[1].readonly, undefined);
    assert.equal(saved.branches[1].conditions[0], "world.time.clock > 0");
    assert.equal(saved.effects.length, 2);
    assert.deepEqual(saved.effects[0], { type: "trigger_gm" });
    assert.equal(saved.effects[1].event, "custom_event");

    const registry = parseTriggersRegistry(payload);
    const merged = registry.triggers.find((item) => item.id === "sys_gm_interval")!;
    assert.equal(merged.branches.length, 2);
    assert.equal(merged.branches[0]!.readonly, true);
    assert.equal(merged.branches[1]!.readonly, false);
    assert.equal(merged.effects.length, 2);
  });
});

// ---------------------------------------------------------------------------
// 模型：自定义触发器全操作与 10 类效果
// ---------------------------------------------------------------------------

describe("triggers-model：自定义触发器", () => {
  it("新建 id 自动去重且不用 sys_ 前缀；改名/改 id/启停/绑定轴编辑", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const first = model.addCustomTrigger({ name: "第一", id: "sys_hack" });
    assert.equal(first.id.startsWith("sys_"), false);
    assert.equal(model.getSelectedId(), first.id);
    const second = model.addCustomTrigger({ name: "第二" });
    assert.notEqual(second.id, first.id);
    assert.equal(second.id.startsWith("sys_"), false);
    const third = model.addCustomTrigger({ name: "第三", id: first.id });
    assert.notEqual(third.id, first.id, "重复 id 自动加后缀");

    model.setTriggerField(first.id, { id: "t_first", name: "改名", description: "说明", enabled: false });
    assert.equal(model.getTrigger("t_first")?.name, "改名");
    assert.equal(model.getTrigger("t_first")?.enabled, false);
    assert.throws(() => model.setTriggerField("t_first", { id: "sys_bad" }), /sys_/);
    assert.throws(() => model.setTriggerField("t_first", { id: second.id }), /重复/);
    assert.throws(() => model.setTriggerField("t_first", { id: "" }), /不能为空/);
    model.setTriggerEnabled("t_first", true);
    assert.equal(model.getTrigger("t_first")?.enabled, true);

    model.addBinding("t_first", { var: "c", source: "characters[*]" });
    model.addBinding("t_first", { var: "w", source: "world.items" });
    assert.equal(model.getTrigger("t_first")?.bindings?.length, 2);
    model.updateBinding("t_first", 0, { source: "characters" });
    assert.equal(model.getTrigger("t_first")?.bindings?.[0]?.source, "characters");
    model.removeBinding("t_first", 1);
    assert.equal(model.getTrigger("t_first")?.bindings?.length, 1);
  });

  it("分支/条件增删改与整支删除；至少保留一条分支", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const trigger = model.addCustomTrigger({ name: "分支", id: "t_branch" });
    model.updateCondition(trigger.id, 0, 0, "world.time.clock >= 10");
    const second = model.addBranch(trigger.id, { conditions: ['world.weather == "雨"'] });
    assert.notEqual(second.id, "b1");
    model.addCondition(trigger.id, 1);
    model.updateCondition(trigger.id, 1, 1, "world.flags.rain == true");
    assert.equal(model.getTrigger("t_branch")?.branches?.[1]?.conditions.length, 2);
    model.removeCondition(trigger.id, 1, 1);
    assert.equal(model.getTrigger("t_branch")?.branches?.[1]?.conditions.length, 1);
    assert.throws(() => model.removeCondition(trigger.id, 1, 0), /至少需要一个条件/);
    model.removeBranch(trigger.id, 1);
    assert.equal(model.getTrigger("t_branch")?.branches?.length, 1);
    assert.throws(() => model.removeBranch(trigger.id, 0), /至少需要一个分支/);
  });

  it("共享效果链支持全部 10 类效果与可选 lifecycle，清洗后通过后端解析", () => {
    const model = createTriggersModel({
      triggers: [
        ...builtinsClone(),
        {
          id: "t_effects",
          name: "全效果",
          bindings: [{ var: "c", source: "characters[*]" }],
          branches: [{ id: "b1", conditions: ['world.weather == "雨"'] }],
          effects: [],
        },
      ],
    });
    const specs: Array<{ type: string; fields: Record<string, unknown> }> = [
      { type: "object_tag", fields: { target: "c.cid", tag: "湿透", lifecycle: "while_true" } },
      {
        type: "content_tag",
        fields: { path: "world.weather", tag: "雨", channel: "detags", lifecycle: "permanent" },
      },
      { type: "set_var", fields: { path: "world.rainy", expr: "true", lifecycle: "while_true" } },
      {
        type: "copy_item",
        fields: {
          from: "world.items",
          to: "world.bag",
          preserve_tags: true,
          as_ref: false,
          overflow: "reject",
          category_target: { kind: "character", cid: "C0" },
        },
      },
      { type: "remove_item", fields: { path: "world.items[0]" } },
      {
        type: "apply_status",
        fields: { target: "c.cid", status: { id: "wet", name: "湿身", duration_mode: "indefinite" } },
      },
      { type: "remove_status", fields: { target: "c.cid", status_name: "wet" } },
      { type: "set_dead", fields: { target: "c.cid" } },
      { type: "trigger_gm", fields: {} },
      { type: "ui_event", fields: { event: "rain_start", payload: { note: "雨", level: 1 } } },
    ];
    specs.forEach((spec, index) => {
      const created = model.addEffect("t_effects", spec.type);
      assert.equal(created.type, spec.type);
      if (Object.keys(spec.fields).length > 0) {
        model.updateEffect("t_effects", index, spec.fields);
      }
    });
    assert.deepEqual(
      model.getTrigger("t_effects")?.effects?.map((effect: any) => effect.type),
      TRIGGER_EFFECT_TYPES,
    );

    const payload = model.buildSavePayload();
    const saved = payload.find((item: any) => item.id === "t_effects") as any;
    assert.deepEqual(saved.effects.map((effect: any) => effect.type), TRIGGER_EFFECT_TYPES);
    assert.equal(saved.effects[0].lifecycle, "while_true");
    assert.equal(saved.effects[1].lifecycle, "permanent");
    assert.equal(saved.effects[1].channel, "detags");
    assert.equal(saved.effects[1].tag, "雨");
    assert.equal(saved.effects[1].level, undefined);
    assert.equal(saved.effects[2].expr, "true");
    assert.equal(saved.effects[2].value, undefined, "expr 优先时清理 value");
    assert.deepEqual(saved.effects[3].category_target, { kind: "character", cid: "C0" });
    assert.equal(saved.effects[3].preserve_tags, true);
    assert.equal(saved.effects[4].path, "world.items[0]");
    assert.equal(saved.effects[6].status_name, "wet");
    assert.equal(saved.effects[6].status_id, undefined);
    assert.deepEqual(saved.effects[9].payload, { note: "雨", level: 1 });

    const registry = parseTriggersRegistry(payload);
    const compiled = registry.triggers.find((item) => item.id === "t_effects")!;
    assert.equal(compiled.effects.length, 10);
    assert.equal(compiled.effects[0]!.type, "object_tag");
  });

  it("非法内容在 buildSavePayload 抛错：空条件、缺必填、保留前缀绑定、非法 id", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const trigger = model.addCustomTrigger({ name: "校验", id: "t_validate" });
    model.updateCondition(trigger.id, 0, 0, "");
    assert.throws(() => model.buildSavePayload(), /至少需要 1 个条件/);
    model.updateCondition(trigger.id, 0, 0, "true");
    assert.doesNotThrow(() => model.buildSavePayload());

    model.addEffect(trigger.id, "object_tag");
    assert.throws(() => model.buildSavePayload(), /target 不能为空/);
    model.updateEffect(trigger.id, 0, { target: "world.x" });
    assert.throws(() => model.buildSavePayload(), /tag 不能为空/);
    model.updateEffect(trigger.id, 0, { tag: "t" });
    assert.doesNotThrow(() => model.buildSavePayload());

    const removeStatus = model.addCustomTrigger({ name: "移除状态", id: "t_remove_status" });
    model.updateCondition(removeStatus.id, 0, 0, "true");
    model.addEffect(removeStatus.id, "remove_status");
    model.updateEffect(removeStatus.id, 0, { target: "world.x" });
    assert.throws(() => model.buildSavePayload(), /remove_status/);
    model.updateEffect(removeStatus.id, 0, { status_id: "st_x" });
    assert.doesNotThrow(() => model.buildSavePayload());

    const setVar = model.addCustomTrigger({ name: "设置变量", id: "t_set_var" });
    model.updateCondition(setVar.id, 0, 0, "true");
    model.addEffect(setVar.id, "set_var");
    model.updateEffect(setVar.id, 0, { path: "world.x", value: undefined, expr: undefined });
    assert.throws(() => model.buildSavePayload(), /set_var/);
    model.updateEffect(setVar.id, 0, { value: 1 });
    assert.doesNotThrow(() => model.buildSavePayload());

    model.addBinding(trigger.id, { var: "world", source: "world.x" });
    assert.throws(() => model.buildSavePayload(), /保留标识符/);
  });

  it("删除自定义触发器后选中相邻项；内置删除抛错", () => {
    const model = createTriggersModel({ triggers: [...builtinsClone(), clone(CUSTOM_TRIGGER)] });
    model.select("t_weather");
    const removed = model.removeTrigger("t_weather");
    assert.equal(removed.id, "t_weather");
    assert.equal(model.getTrigger("t_weather"), null);
    assert.ok(model.getSelectedId() !== null);
    assert.throws(() => model.removeTrigger("sys_gm_interval"), /内置触发器不可删除/);
    assert.throws(() => model.removeTrigger("missing"), /不存在/);
  });
});

// ---------------------------------------------------------------------------
// 模型：变量画布快捷预填
// ---------------------------------------------------------------------------

describe("triggers-model：变量画布预填", () => {
  it("createDraftForVariable：world/character 路径规范化与绑定/初始条件", () => {
    const world = createDraftForVariable({ root: "world", path: "weather", type: "string" });
    assert.equal(world.id, "t_world_weather");
    assert.equal(world.name, "变量触发：world.weather");
    assert.deepEqual(world.bindings, []);
    assert.deepEqual(world.branches, [{ id: "b1", readonly: false, conditions: ['world.weather == ""'] }]);
    const worldFull = createDraftForVariable({ root: "world", path: "world.weather", type: "number" });
    assert.equal(worldFull.branches?.[0]?.conditions[0], "world.weather == 0");
    const character = createDraftForVariable({ root: "character", path: "hp", type: "number" });
    assert.deepEqual(character.bindings, [{ var: "c", source: "characters[*]" }]);
    assert.equal(character.branches?.[0]?.conditions[0], "c.hp == 0");
    const nested = createDraftForVariable({ root: "character", path: "character.level.current", type: "number" });
    assert.equal(nested.branches?.[0]?.conditions[0], "c.level.current == 0");
    const boolean = createDraftForVariable({ root: "world", path: "rainy", type: "boolean" });
    assert.equal(boolean.branches?.[0]?.conditions[0], "world.rainy == true");
  });

  it("prefillForVariable：新建草稿选中、id 去重且不以 sys_ 开头，载荷通过后端解析", () => {
    const model = createTriggersModel({ triggers: builtinsClone() });
    const character = model.prefillForVariable({ root: "character", path: "character.hp", type: "number" });
    assert.equal(character.id.startsWith("sys_"), false);
    assert.equal(model.getSelectedId(), character.id);
    assert.deepEqual(character.bindings, [{ var: "c", source: "characters[*]" }]);
    assert.match(character.branches[0]!.conditions[0]!, /^c\.hp == 0$/);

    const world = model.prefillForVariable({ root: "world", path: "world.weather", type: "string" });
    assert.equal(world.id.startsWith("sys_"), false);
    assert.notEqual(world.id, character.id);
    assert.deepEqual(world.bindings, []);
    assert.equal(world.branches[0]!.conditions[0], 'world.weather == ""');

    const duplicate = model.prefillForVariable({ root: "world", path: "world.weather", type: "string" });
    assert.notEqual(duplicate.id, world.id);
    assert.equal(model.getTriggers().length, 7);
    assert.equal(model.isDirty(), true);

    const payload = model.buildSavePayload();
    const registry = parseTriggersRegistry(payload);
    assert.equal(registry.triggers.length, 7);
  });
});

// ---------------------------------------------------------------------------
// 编辑器 DOM
// ---------------------------------------------------------------------------

describe("createTriggersEditor：主从列表与加载", () => {
  it("左侧列表带内置/自定义徽章与启用状态；右侧详情显示标题与操作钮", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: [...builtinsClone(), { ...clone(CUSTOM_TRIGGER), enabled: false }], raw: [] });
    const items = findAll(root, "trigger-item");
    assert.equal(items.length, 5);
    assert.ok(items[0]!.textContent.includes("内置"));
    assert.ok(items[4]!.textContent.includes("自定义"));
    assert.ok(items[4]!.textContent.includes("停用"));
    assert.equal(findAll(root, "triggers-detail").length, 1);
    assert.equal(findAll(root, "triggers-save").length, 1);
    assert.equal(findAll(root, "triggers-reset").length, 1);
    assert.equal(findAll(root, "triggers-delete").length, 1);
    assert.equal(findAll(root, "trigger-name-input")[0]!.value, "GM 周期到达");

    // 点选自定义触发器
    items[4]!.onclick!();
    assert.equal(view.model.getSelectedId(), "t_weather");
    assert.equal(findAll(root, "trigger-name-input")[0]!.value, "雨天");
    assert.equal(findAll(root, "triggers-delete")[0]!.disabled, false);
  });

  it("未选择触发器（空集合）显示空态文案", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: [], raw: [] });
    assert.equal(findAll(root, "trigger-item").length, 0);
    assert.match(findAll(root, "triggers-empty")[0]!.textContent, /未选择触发器/);
  });
});

describe("createTriggersEditor：只读分支可视化与保护", () => {
  it("只读核心分支带 --readonly 类与 R 徽章，条件只读无删改控件；内置详情控件禁用", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: builtinsClone(), raw: [] });

    const readonlyBranches = findAll(root, "trigger-branch--readonly");
    assert.equal(readonlyBranches.length, 1);
    const branch = readonlyBranches[0]!;
    assert.equal(findAll(branch, "trigger-branch-badge")[0]!.textContent, "R");
    assert.equal(findAll(branch, "trigger-condition--readonly").length, 1);
    assert.ok(findAll(branch, "trigger-condition--readonly")[0]!.textContent.includes("sys.gm_trigger == true"));
    assert.equal(findAll(branch, "trigger-condition-input").length, 0);
    assert.equal(findAll(branch, "trigger-condition-remove").length, 0);
    assert.equal(findAll(branch, "trigger-branch-remove").length, 0);
    assert.equal(findAll(branch, "trigger-condition-add").length, 0);

    assert.equal(findAll(root, "triggers-delete")[0]!.disabled, true);
    assert.equal(findAll(root, "trigger-name-input")[0]!.disabled, true);
    assert.equal(findAll(root, "trigger-id-input")[0]!.disabled, true);
    assert.equal(findAll(root, "trigger-enabled-input")[0]!.disabled, true);
    assert.equal(findAll(root, "trigger-binding-var-input").length, 0, "内置绑定轴只读展示");
    const builtinEffects = findAll(root, "trigger-effect--readonly");
    assert.equal(builtinEffects.length, 1);
    assert.equal(findAll(builtinEffects[0]!, "trigger-effect-badge")[0]!.textContent, "内置");
    assert.equal(findAll(builtinEffects[0]!, "trigger-effect-kind-select").length, 0);
    assert.equal(findAll(builtinEffects[0]!, "trigger-effect-remove").length, 0);
    assert.match(findAll(builtinEffects[0]!, "trigger-effect-summary")[0]!.textContent!, /trigger_gm/);
  });

  it("可追加作者平行分支与尾部效果（表单可编辑）并保存干净载荷", async () => {
    const calls: any[][] = [];
    const { view, root } = makeEditor(async (payload: any[]) => {
      calls.push(payload);
      return { ok: true, note: "已保存，修改在新会话生效" };
    });
    view.load({ triggers: builtinsClone(), raw: [] });

    findAll(root, "trigger-branch-add")[0]!.onclick!();
    assert.equal(findAll(root, "trigger-branch").length, 2);
    const authorBranch = findAll(root, "trigger-branch--author")[0]!;
    assert.ok(authorBranch);
    assert.equal(findAll(authorBranch, "trigger-branch-remove").length, 1);
    const conditionInput = findAll(authorBranch, "trigger-condition-input")[0]!;
    conditionInput.value = "world.time.clock > 0";
    conditionInput.oninput!();
    assert.equal(findAll(root, "trigger-branch--readonly").length, 1);

    const typeSelect = findAll(root, "trigger-effect-type-select")[0]!;
    typeSelect.value = "ui_event";
    findAll(root, "trigger-effect-add")[0]!.onclick!();
    assert.equal(findAll(root, "trigger-effect").length, 2);
    const editableEffect = findAll(root, "trigger-effect").find((node) => !hasClass(node, "trigger-effect--readonly"))!;
    const eventInput = findAll(editableEffect, "trigger-effect-input")[0]!;
    eventInput.value = "custom_event";
    eventInput.oninput!();

    assert.equal(view.isDirty(), true);
    await view.save();
    assert.equal(calls.length, 1);
    const savedGm = calls[0]!.find((item: any) => item.id === "sys_gm_interval");
    assert.equal(savedGm.branches.length, 2);
    assert.equal(savedGm.branches[0].readonly, true);
    assert.equal(savedGm.branches[1].readonly, undefined);
    assert.equal(savedGm.branches[1].conditions[0], "world.time.clock > 0");
    assert.equal(savedGm.effects.length, 2);
    assert.equal(savedGm.effects[1].type, "ui_event");
    assert.equal(savedGm.effects[1].event, "custom_event");
    assert.equal(view.isDirty(), false);
    assert.doesNotThrow(() => parseTriggersRegistry(calls[0]!));
    const feedback = findAll(root, "triggers-feedback")[0]!;
    assert.equal(feedback.hidden, false);
    assert.ok(hasClass(feedback, "is-success"));
    assert.match(feedback.textContent, /已保存/);
  });
});

describe("createTriggersEditor：新建/删除/重置/保存错误", () => {
  it("新建自定义触发器并选中；删除自定义触发器后列表减少", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: [...builtinsClone(), clone(CUSTOM_TRIGGER)], raw: [] });
    // 先选中已有自定义触发器并删除（列表减少且脏态为 true）
    findAll(root, "trigger-item")[4]!.onclick!();
    const originalConfirm = (globalThis as any).confirm;
    (globalThis as any).confirm = () => true;
    try {
      findAll(root, "triggers-delete")[0]!.onclick!();
    } finally {
      (globalThis as any).confirm = originalConfirm;
    }
    let items = findAll(root, "trigger-item");
    assert.equal(items.length, 4);
    assert.equal(view.isDirty(), true);

    // 新建自定义触发器并选中
    findAll(root, "triggers-add")[0]!.onclick!();
    items = findAll(root, "trigger-item");
    assert.equal(items.length, 5);
    assert.ok(items[4]!.textContent.includes("自定义"));
    const selected = view.model.getSelected()!;
    assert.equal(selected.id.startsWith("sys_"), false);
    assert.equal(findAll(root, "trigger-name-input")[0]!.disabled, false);
    assert.equal(findAll(root, "triggers-delete")[0]!.disabled, false);
  });

  it("保存后服务端返回错误（400）时原位展示错误并保留脏态", async () => {
    const { view, root } = makeEditor(async () => ({ ok: false, error: "保存失败：触发器配置形状非法" }));
    view.load({ triggers: builtinsClone(), raw: [] });
    view.model.setTriggerField("sys_gm_interval", { description: "改动" });
    await view.save();
    const feedback = findAll(root, "triggers-feedback")[0]!;
    assert.equal(feedback.hidden, false);
    assert.ok(hasClass(feedback, "is-error"));
    assert.match(feedback.textContent, /触发器配置形状非法/);
    assert.equal(view.isDirty(), true);
  });

  it("本地校验失败时不调用 onSave，原位展示校验错误", async () => {
    let called = 0;
    const { view, root } = makeEditor(async () => {
      called += 1;
      return { ok: true };
    });
    view.load({ triggers: builtinsClone(), raw: [] });
    findAll(root, "triggers-add")[0]!.onclick!();
    const conditionInput = findAll(root, "trigger-condition-input")[0]!;
    conditionInput.value = "";
    conditionInput.oninput!();
    await view.save();
    assert.equal(called, 0);
    const feedback = findAll(root, "triggers-feedback")[0]!;
    assert.ok(hasClass(feedback, "is-error"));
    assert.match(feedback.textContent, /至少需要 1 个条件/);
    assert.equal(view.isDirty(), true);
  });

  it("重置恢复上次保存内容并清脏态", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: builtinsClone(), raw: [] });
    assert.equal(findAll(root, "triggers-save")[0]!.disabled, true, "无修改时保存按钮禁用");
    assert.equal(findAll(root, "triggers-reset")[0]!.disabled, true, "无修改时重置按钮禁用");
    assert.equal(findAll(root, "triggers-dirty")[0]!.hidden, true, "无修改时未保存徽标隐藏");
    const original = view.model.getTrigger("sys_gm_interval")?.description;
    const descInput = findAll(root, "trigger-description-input")[0]!;
    descInput.value = "临时说明";
    descInput.oninput!();
    assert.equal(view.isDirty(), true);
    assert.equal(findAll(root, "triggers-save")[0]!.disabled, false, "输入修改后保存按钮实时启用");
    assert.equal(findAll(root, "triggers-reset")[0]!.disabled, false, "输入修改后重置按钮实时启用");
    assert.equal(findAll(root, "triggers-dirty")[0]!.hidden, false, "输入修改后显示未保存徽标");
    findAll(root, "triggers-reset")[0]!.onclick!();
    assert.equal(view.isDirty(), false);
    assert.equal(view.model.getTrigger("sys_gm_interval")?.description, original);
    assert.equal(findAll(root, "triggers-feedback")[0]!.hidden, false);
    assert.equal(findAll(root, "triggers-save")[0]!.disabled, true, "重置后保存按钮重新禁用");
    assert.equal(findAll(root, "triggers-reset")[0]!.disabled, true, "重置后重置按钮重新禁用");
  });

  it("保存按钮干净态点击不触发 onSave；保存成功后重新禁用", async () => {
    let saveCalls = 0;
    const { view, root } = makeEditor(async () => {
      saveCalls += 1;
      return { ok: true, note: "已保存" };
    });
    view.load({ triggers: builtinsClone(), raw: [] });
    const saveBtn = findAll(root, "triggers-save")[0]!;
    assert.equal(saveBtn.disabled, true);
    saveBtn.onclick!();
    assert.equal(saveCalls, 0);

    const descInput = findAll(root, "trigger-description-input")[0]!;
    descInput.value = "已修改说明";
    descInput.oninput!();
    assert.equal(saveBtn.disabled, false);
    await view.save();
    assert.equal(saveCalls, 1);
    assert.equal(findAll(root, "triggers-save")[0]!.disabled, true);
  });
});

describe("createTriggersEditor：变量预填与效果表单", () => {
  it("prefillForVariable 切到新草稿并渲染条件输入与 character 绑定编辑", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: builtinsClone(), raw: [] });
    const world = view.prefillForVariable({ root: "world", path: "world.weather", type: "string" });
    assert.ok(world !== null);
    assert.equal(view.model.getSelectedId(), world!.id);
    assert.equal(findAll(root, "trigger-item").length, 5);
    assert.match(findAll(root, "trigger-item")[4]!.textContent!, /变量触发：world\.weather/);
    let conditionInputs = findAll(root, "trigger-condition-input");
    assert.equal(conditionInputs[0]!.value, 'world.weather == ""');
    assert.equal(findAll(root, "trigger-condition--readonly").length, 0);

    const character = view.prefillForVariable({ root: "character", path: "character.hp", type: "number" });
    assert.ok(character !== null);
    assert.deepEqual(character!.bindings, [{ var: "c", source: "characters[*]" }]);
    assert.equal(findAll(root, "trigger-item").length, 6);
    const bindingVars = findAll(root, "trigger-binding-var-input");
    const bindingSources = findAll(root, "trigger-binding-source-input");
    assert.equal(bindingVars[0]!.value, "c");
    assert.equal(bindingSources[0]!.value, "characters[*]");
    conditionInputs = findAll(root, "trigger-condition-input");
    assert.equal(conditionInputs[0]!.value, "c.hp == 0");
    // 编辑绑定输入直接写模型
    bindingVars[0]!.value = "ch";
    bindingVars[0]!.oninput!();
    assert.equal(view.model.getSelected()?.bindings?.[0]?.var, "ch");
  });

  it("10 类效果在详情中各渲染可编辑表单（无内置前缀时均可删改）", () => {
    const { view, root } = makeEditor();
    view.load({ triggers: builtinsClone(), raw: [] });
    const trigger = view.model.addCustomTrigger({ name: "效果表单" });
    view.model.updateCondition(trigger.id, 0, 0, "true");
    for (const type of TRIGGER_EFFECT_TYPES) view.model.addEffect(trigger.id, type);
    view.render();
    assert.equal(findAll(root, "trigger-effect").length, 10);
    assert.equal(findAll(root, "trigger-effect--readonly").length, 0);
    assert.equal(findAll(root, "trigger-effect-remove").length, 10);
    assert.ok(findAll(root, "trigger-effect-json").length >= 3);
    // 切换效果类型会重置为该类型默认形状并重渲
    const kindSelect = findAll(root, "trigger-effect-kind-select")[0]!;
    kindSelect.value = "trigger_gm";
    kindSelect.onchange!();
    assert.equal(view.model.getTrigger(trigger.id)?.effects?.[0]?.type, "trigger_gm");
    assert.equal(findAll(root, "trigger-effect").length, 10);
  });
});
