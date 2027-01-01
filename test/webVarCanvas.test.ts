/**
 * web/views/var-canvas-model.js + web/views/var-canvas-editor.js 单元测试（unit 层，零 IO）。
 *
 * 无 jsdom——极简 fake element 桩（classList / style / 属性 / 事件监听 / closest 齐备，
 * 无 createElementNS 时编辑器自动退化为 el 构造）。覆盖：
 * - 模型：三视图节点投影与 ID 约定、七类 nodeTone 分类（数组统一一类：扁平列表三种 +
 *   结构化数组两种；字典键值一层）、字典预设键行高与全层级递归分区网格零重叠、系统字段开关、
 *   折叠隐藏计数、自由拖动与持久化还原、声明树与 TAG 附加实时融合（含 {tags, map} 整型
 *   挂载）、公式编辑（expr / get_buffs / union）、类型库增删、fitToView / zoomBy、搜索命中；
 * - 模型编辑能力：renameNode（变量改名联动 vars-tags 迁移 / 类型改名同步引用 / 系统与
 *   保留名拦截）、inspectTypeChange 的破坏性预警、changeNodeType 的清理与二次确认数据、
 *   updateMapKeys 封闭键表增删、统一新增规格（数组 5 种元素 / 字典 2 种元素 + keys）；
 * - 编辑器：全幅画布（无右侧固定工作台）、七类图例、字典卡片键名预览、节点旁浮层
 *   （点击节点 / 快捷「+」/ Esc / × / 空白点击）、重命名、字典键名编辑、破坏性改型
 *   二次确认（取消不动数据、确认才修改）、添加子节点、TAG 与公式、保存回调与 409 重载。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CANVAS_VIEWS,
  NODE_TONES,
  NODE_TONE_LABELS,
  copyablePathsOfCanvasNode,
  createVarCanvasModel,
  fullPathOfCanvasNode,
} from "../web/views/var-canvas-model.js";
import { copyTextToClipboard, createVarCanvasEditor } from "../web/views/var-canvas-editor.js";
import { previewSwarmMultiplier } from "../web/views/var-decl-model.js";
import type { CanvasGraph, CanvasNode, VarCanvasModel } from "../web/views/var-canvas-model.js";
import type { VarCanvasEditor } from "../web/views/var-canvas-editor.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖两个模块用到的 DOM 面）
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

type EventHandler = (event?: any) => void;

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
  tabIndex = 0;
  parent: FakeEl | null = null;
  focusCalls = 0;
  readonly children: FakeEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly classList: FakeClassList;
  readonly style: Record<string, any>;
  readonly listeners = new Map<string, EventHandler[]>();
  onclick: EventHandler | null = null;
  onchange: EventHandler | null = null;
  oninput: EventHandler | null = null;
  onkeydown: EventHandler | null = null;
  private text = "";

  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
    this.style = { transform: "" };
    this.style.setProperty = (name: string, value: string) => {
      this.style[name] = value;
    };
  }

  get textContent(): string {
    return this.text;
  }
  /** 与 DOM 同语义：祖先链遍历（可见性判定）用。 */
  get parentElement(): FakeEl | null {
    return this.parent;
  }
  /** 与 DOM 同语义：赋值清空子节点（整屏重渲 = root.textContent = ""）。 */
  set textContent(value: string) {
    this.text = String(value ?? "");
    this.children.length = 0;
  }

  get clientWidth(): number {
    return 0;
  }
  get clientHeight(): number {
    return 0;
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
    if (name === "class") this.className = String(value);
    if (name === "id") this.id = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  addEventListener(type: string, handler: EventHandler): void {
    const list = this.listeners.get(type);
    if (list === undefined) this.listeners.set(type, [handler]);
    else list.push(handler);
  }
  removeEventListener(type: string, handler: EventHandler): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    );
  }
  focus(): void {
    this.focusCalls += 1;
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  closest(selector: string): FakeEl | null {
    const wantsClass = selector.startsWith(".");
    const name = wantsClass ? selector.slice(1) : selector;
    let cur: FakeEl | null = this;
    while (cur !== null) {
      const hit = wantsClass ? cur.classList.contains(name) : cur.tag === name;
      if (hit) return cur;
      cur = cur.parent;
    }
    return null;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 深度遍历（含根）。 */
function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap((child) => walk(child))];
}

function allByClass(root: FakeEl, className: string): FakeEl[] {
  return walk(root).filter((node) => node.classList.contains(className));
}

function oneByClass(root: FakeEl, className: string): FakeEl {
  const hit = allByClass(root, className)[0];
  assert.ok(hit, `未找到 .${className}`);
  return hit;
}

function byAttr(root: FakeEl, name: string, value: string): FakeEl {
  const hit = walk(root).find((node) => node.getAttribute(name) === value);
  assert.ok(hit, `未找到 ${name}=${value}`);
  return hit;
}

/** 分段控件里按文案找按钮。 */
function segmentedButton(root: FakeEl, label: string): FakeEl {
  const hit = allByClass(root, "of-segmented__item").find((node) => node.textContent === label);
  assert.ok(hit, `未找到分段项「${label}」`);
  return hit;
}

/** 触发元素上注册的某个事件（fake DOM 无 dispatchEvent，直接调监听器）。 */
function fire(node: FakeEl, type: string, event: any = {}): void {
  for (const handler of [...(node.listeners.get(type) ?? [])]) handler(event);
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// ---------------------------------------------------------------------------
// 测试夹具（形状对齐 vars-template / vars-tags / GET /api/framework）
// ---------------------------------------------------------------------------

/**
 * 声明树：world 覆盖字符串 / 容器 / 三种扁平列表；character 覆盖标量、容器、内联数组、
 * 引用类型数组、封闭键表字典、开放动态键字典与 union 从动末端。
 */
function templateFixture(): any {
  return {
    world: {
      children: {
        weather: "string",
        time_of_day: { children: { hour: "number" } },
        flags: "tag_list",
        nums: "number_list",
        titles: "string_list",
      },
    },
    character: {
      children: {
        alive: "boolean",
        stats: { children: { hp: "number", base: "number", title: "string" } },
        attachtags: "string_list",
        traits: "string_list",
        marks: "tag_list",
        relations: { array: { children: { cid: "string" } } },
        allies: { array: { type: "Ally" } },
        registry: { map: { type: "Ally", keys: ["HP", "MP"] } },
        dynamic: { map: { children: { score: "number" } } },
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      },
    },
    types: {
      Ally: { children: { name: "string", power: "number" } },
    },
  };
}

/** TAG 附加：world.weather 挂名称条目，character.stats.hp 挂 cid 类别条目。 */
function varsTagsFixture(): any {
  return {
    world: { children: { weather: { tags: [{ name: "sunny", level: 1 }] } } },
    character: { children: { stats: { children: { hp: { tags: [{ category: "cid", level: 2 }] } } } } },
  };
}

const FRAMEWORK: any = {
  world: {
    time: {
      children: {
        clock: { valueType: "number", required: true },
      },
    },
  },
  character: {
    name: "string",
    level: { children: { current: "number" } },
    location: { children: { name: "string" } },
  },
};

function createModel(options: { storage?: any; storageKey?: string } = {}): VarCanvasModel {
  return createVarCanvasModel({
    template: templateFixture(),
    varsTags: varsTagsFixture(),
    framework: FRAMEWORK,
    ...options,
  });
}

function nodeOf(graph: CanvasGraph, id: string): CanvasNode {
  const hit = graph.nodeMap.get(id);
  assert.ok(hit, `缺节点 ${id}`);
  return hit;
}

function idsOf(graph: CanvasGraph): string[] {
  return graph.nodes.map((node) => node.id);
}

/** 内存 storage 桩（getItem / setItem / removeItem）。 */
function memoryStorage(): { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void; data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

// ---------------------------------------------------------------------------
// 模型：七类节点边框色（数组统一、字典一类）
// ---------------------------------------------------------------------------

describe("变量结构画布模型：七类节点边框色", () => {
  it("NODE_TONES 七类封闭集与中文名", () => {
    assert.deepEqual([...NODE_TONES], ["root", "container", "array", "map", "number", "string", "boolean"]);
    assert.equal(NODE_TONES.length, 7);
    assert.deepEqual(NODE_TONE_LABELS, {
      root: "根",
      container: "结构体",
      array: "数组",
      map: "键值字典",
      number: "数值",
      string: "字符串",
      boolean: "布尔",
    });
    // 旧的扁平数组独立色已并入「数组」一类
    assert.equal((NODE_TONES as readonly string[]).includes("string_list"), false);
    assert.equal((NODE_TONES as readonly string[]).includes("tag_list"), false);
  });

  it("所有数组 / 列表统一归 array，元素类别由 arrayElementKind 区分", () => {
    const model = createModel();
    const graph = model.buildGraph();

    // 扁平列表三种：number_list / string_list / tag_list
    const nums = nodeOf(graph, "world:nums");
    assert.equal(nums.nodeTone, "array");
    assert.equal(nums.arrayElementKind, "number");
    assert.equal(nums.typeLabel, "数组<数值>");
    assert.equal(nums.valueType, "number_list");

    const titles = nodeOf(graph, "world:titles");
    assert.equal(titles.nodeTone, "array");
    assert.equal(titles.arrayElementKind, "string");
    assert.equal(titles.typeLabel, "数组<字符串>");

    const flags = nodeOf(graph, "world:flags");
    assert.equal(flags.nodeTone, "array");
    assert.equal(flags.arrayElementKind, "tag");
    assert.equal(flags.typeLabel, "数组<TAG>");

    // 结构化数组：内联元素结构 / 引用类型
    model.setView("character");
    const character = model.buildGraph();
    const relations = nodeOf(character, "character:relations");
    assert.equal(relations.nodeTone, "array");
    assert.equal(relations.arrayElementKind, "inline");
    assert.equal(relations.typeLabel, "数组<内联>");
    assert.equal(relations.mapElementKind, null);
    assert.equal(relations.mapKeys, null);

    const allies = nodeOf(character, "character:allies");
    assert.equal(allies.nodeTone, "array");
    assert.equal(allies.arrayElementKind, "type");
    assert.equal(allies.typeLabel, "数组<Ally>");
    assert.equal(allies.elementType, "Ally");
    assert.equal(allies.jumpType, "Ally");

    // 标量末端：三种独立色
    assert.equal(nodeOf(character, "character:alive").nodeTone, "boolean");
    assert.equal(nodeOf(character, "character:stats.hp").nodeTone, "number");
    assert.equal(nodeOf(character, "character:stats.title").nodeTone, "string");
    assert.equal(nodeOf(character, "character:stats").nodeTone, "container");
    assert.equal(nodeOf(character, "character:stats").typeLabel, "结构体");
    assert.equal(nodeOf(character, "character:").nodeTone, "root");

    // 每个节点都落在七类封闭集内
    for (const view of CANVAS_VIEWS) {
      model.setView(view.id);
      for (const node of model.buildGraph().nodes) assert.ok(NODE_TONES.includes(node.nodeTone), `越界 ${node.id}`);
    }
  });

  it("键值字典归 map 一类：封闭键表 / 开放动态与可读标签", () => {
    const model = createModel();
    model.setView("character");
    const graph = model.buildGraph();

    const registry = nodeOf(graph, "character:registry");
    assert.equal(registry.nodeTone, "map");
    assert.equal(registry.mapElementKind, "type");
    assert.equal(registry.typeLabel, "字典<Ally>");
    assert.deepEqual(registry.mapKeys, ["HP", "MP"]);
    assert.equal(registry.arrayElementKind, null);
    assert.equal(registry.elementType, "Ally");
    assert.equal(registry.jumpType, "Ally");
    assert.equal(registry.canAddChild, false); // 引用类型元素字段在类型区编辑

    const dynamic = nodeOf(graph, "character:dynamic");
    assert.equal(dynamic.nodeTone, "map");
    assert.equal(dynamic.mapElementKind, "inline");
    assert.equal(dynamic.typeLabel, "字典<内联>");
    assert.equal(dynamic.mapKeys, null);
    assert.equal(dynamic.canAddChild, true);
    assert.equal(dynamic.addPath, "dynamic[*]");
    assert.equal(nodeOf(graph, "character:dynamic[*].score").nodeTone, "number");
  });

  it("types 视图的类型根为结构体色且可改名不可改型", () => {
    const model = createModel();
    model.setView("types");
    const graph = model.buildGraph();
    const typeRoot = nodeOf(graph, "types:Ally");
    assert.equal(typeRoot.nodeTone, "container");
    assert.equal(typeRoot.typeLabel, "类型");
    assert.equal(typeRoot.canRename, true);
    assert.equal(typeRoot.canChangeType, false);
    assert.equal(nodeOf(graph, "types:Ally:name").canRename, true);
    assert.equal(nodeOf(graph, "types:Ally:name").canChangeType, true);
  });

  it("canRename / canChangeType：根、系统字段与 character 保留名一律 false", () => {
    const model = createModel();
    const world = model.buildGraph();
    assert.equal(nodeOf(world, "world:").canRename, false);
    assert.equal(nodeOf(world, "world:").canChangeType, false);
    assert.equal(nodeOf(world, "world:time").canRename, false); // 系统字段
    assert.equal(nodeOf(world, "world:time").canChangeType, false);
    assert.equal(nodeOf(world, "world:weather").canRename, true);

    model.setView("character");
    const character = model.buildGraph();
    assert.equal(nodeOf(character, "character:attachtags").canRename, false);
    assert.equal(nodeOf(character, "character:attachtags").canChangeType, false);
    assert.equal(nodeOf(character, "character:has_tag").canRename, false);
    assert.equal(nodeOf(character, "character:has_tag").canChangeType, false);
    assert.equal(nodeOf(character, "character:stats").canRename, true);
    assert.equal(nodeOf(character, "character:relations[*].cid").canChangeType, true);

    model.setView("types");
    assert.equal(nodeOf(model.buildGraph(), "types:").canRename, false);
  });
});

// ---------------------------------------------------------------------------
// 模型：三视图投影
// ---------------------------------------------------------------------------

describe("变量结构画布模型：三视图节点投影", () => {
  it("world 视图：根 / 作者节点 / 框架系统节点 / TAG 直挂", () => {
    const model = createModel();
    assert.deepEqual(
      model.listViews().map((view) => view.id),
      CANVAS_VIEWS.map((view) => view.id),
    );
    assert.equal(model.getView(), "world");

    const graph = model.buildGraph();
    const root = nodeOf(graph, "world:");
    assert.equal(root.path, "");
    assert.equal(root.nodeTone, "root");
    assert.equal(root.canAddChild, true);
    assert.equal(root.canAttachTags, true);
    assert.deepEqual(root.tags, []);
    assert.equal(root.parentId, null);

    const weather = nodeOf(graph, "world:weather");
    assert.equal(weather.nodeTone, "string");
    assert.equal(weather.path, "weather");
    assert.deepEqual(weather.tags, [{ name: "sunny", level: 1 }]);
    assert.equal(weather.canAttachTags, true);

    assert.equal(nodeOf(graph, "world:time_of_day").nodeTone, "container");
    assert.equal(nodeOf(graph, "world:time_of_day").canAddChild, true);
    assert.equal(nodeOf(graph, "world:time_of_day.hour").nodeTone, "number");

    // 框架声明注入：系统沿途容器可扩展，其系统核心末端只读
    const system = nodeOf(graph, "world:time");
    assert.equal(system.system, false, "system 仅标记系统核心末端");
    assert.equal(system.systemTerminal, false);
    assert.equal(system.systemPath, true);
    assert.equal(system.canDelete, false);
    assert.equal(system.canAddChild, true);
    assert.equal(system.addPath, "time");
    const systemLeaf = nodeOf(graph, "world:time.clock");
    assert.equal(systemLeaf.system, true);
    assert.equal(systemLeaf.systemTerminal, true);
    assert.equal(systemLeaf.canDelete, false);
    assert.equal(systemLeaf.canRename, false);

    // 连线：仅保留根节点到顶层分区的简洁主干边，选中深层节点时所属顶层分区边高亮
    assert.deepEqual(
      graph.edges.map((item) => item.kind),
      ["group", "group"],
    );
    const authorGroup = graph.groups.find((g) => g.id === "world:group:author");
    assert.ok(authorGroup);
    const edge = graph.edges.find((item) => item.toId === "world:group:author");
    assert.ok(edge);
    const parent = nodeOf(graph, "world:");
    assert.equal(edge.x1, parent.x + parent.width);
    assert.equal(edge.y1, parent.y + parent.height / 2);
    assert.equal(edge.x2, authorGroup.x);
    assert.equal(edge.y2, authorGroup.y + authorGroup.height / 2);
    assert.equal(edge.tone, "root");
    assert.equal(edge.active, false); // 选中根 = 祖先链路只有根自身，顶层连线不高亮

    model.setSelection("world:time_of_day.hour");
    const active = model.buildGraph().edges.filter((item) => item.active).map((item) => item.toId);
    assert.deepEqual(active, ["world:group:author"]);
  });

  it("character 视图：内联数组展开、引用数组不展开、字典元素结构单层展开", () => {
    const model = createModel();
    model.setView("character");
    const graph = model.buildGraph();
    assert.equal(graph.view, "character");

    assert.equal(nodeOf(graph, "character:").label, "角色模板");
    assert.equal(nodeOf(graph, "character:relations").addPath, "relations[*]");
    assert.equal(nodeOf(graph, "character:relations[*].cid").path, "relations[*].cid");
    assert.equal(nodeOf(graph, "character:relations").canAddChild, true);
    assert.equal(nodeOf(graph, "character:allies").canAddChild, false);
    assert.equal(graph.nodeMap.has("character:allies[*].name"), false);
    assert.equal(nodeOf(graph, "character:stats.hp").tags.length, 1);

    // 派生公式文本：character 根 has_tag 的 union 视图
    assert.ok(nodeOf(graph, "character:has_tag").formulaText.includes("union_attach"));
  });

  it("types 视图：虚拟根 + 类型根 + 类型字段（不挂 TAG）", () => {
    const model = createModel();
    model.setView("types");
    const graph = model.buildGraph();

    const root = nodeOf(graph, "types:");
    assert.equal(root.label, "自定义类型库");
    assert.equal(root.nodeTone, "root");
    assert.equal(root.canAddChild, false);
    assert.equal(root.canAddType, true);
    assert.equal(root.canAttachTags, false);

    const typeRoot = nodeOf(graph, "types:Ally");
    assert.equal(typeRoot.canAddChild, true);
    assert.equal(typeRoot.canDelete, true);
    assert.equal(typeRoot.canAttachTags, false);

    assert.equal(nodeOf(graph, "types:Ally:name").nodeTone, "string");
    assert.equal(nodeOf(graph, "types:Ally:power").nodeTone, "number");
    for (const node of graph.nodes) assert.equal(node.canAttachTags, false);
  });
});

// ---------------------------------------------------------------------------
// 模型：递归分区网格行高与折叠（含字典预设键行高）
// ---------------------------------------------------------------------------

describe("变量结构画布模型：节点行高与折叠", () => {
  /** 任意两张可见卡片二维零重叠。 */
  function assertNoCardOverlap(graph: CanvasGraph, label: string): void {
    for (let i = 0; i < graph.nodes.length; i++) {
      const a = graph.nodes[i]!;
      for (let j = i + 1; j < graph.nodes.length; j++) {
        const b = graph.nodes[j]!;
        const separated =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        assert.ok(separated, `${label} 卡片二维重叠：${a.id} / ${b.id}`);
      }
    }
  }

  it("字典预设键行高 +22px，且零重叠仍然成立", () => {
    const model = createModel();
    model.setView("character");
    const graph = model.buildGraph();

    const registry = nodeOf(graph, "character:registry");
    assert.deepEqual(registry.mapKeys, ["HP", "MP"]);
    assert.equal(registry.height, 68 + 22); // 基础高 + 预设键预览行

    const dynamic = nodeOf(graph, "character:dynamic");
    assert.equal(dynamic.mapKeys, null);
    assert.equal(dynamic.height, 68); // 开放动态键不出预览行

    // 带 TAG 的字典：公式 / TAG / 键名三类行各占一行
    model.setNodeTags("character:registry", [{ name: "attr", level: 1 }]);
    const taggedGraph = model.buildGraph();
    const tagged = nodeOf(taggedGraph, "character:registry");
    assert.equal(tagged.height, 68 + 26 + 22);
    assertNoCardOverlap(taggedGraph, "character");
  });

  it("折叠隐藏后代并统计计数", () => {
    const model = createModel();
    const before = model.buildGraph();
    const target = nodeOf(before, "world:time_of_day");
    assert.equal(target.totalChildrenCount, 1);
    assert.equal(target.collapsed, false);
    assert.equal(target.hiddenDescendantCount, 0);

    model.toggleCollapse("world:time_of_day");
    const collapsed = model.buildGraph();
    assert.equal(idsOf(collapsed).includes("world:time_of_day.hour"), false);
    const folded = nodeOf(collapsed, "world:time_of_day.hour");
    assert.equal(folded.visible, false);
    assert.equal(nodeOf(collapsed, "world:time_of_day").hiddenDescendantCount, 1);
    assert.equal(nodeOf(collapsed, "world:time_of_day").collapsed, true);
    // 折叠节点自身仍在画布上
    assert.ok(idsOf(collapsed).includes("world:time_of_day"));

    // 折叠根：全部后代计数
    model.toggleCollapse("world:");
    const allFolded = model.buildGraph();
    assert.equal(idsOf(allFolded).length, 1);
    assert.equal(nodeOf(allFolded, "world:").hiddenDescendantCount, before.nodes.length - 1);

    model.expandAll();
    assert.equal(model.buildGraph().nodes.length, before.nodes.length);

    // 折叠二级：只收起深度 1 容器的子级
    model.collapseSecondLevel();
    const second = model.buildGraph();
    assert.equal(nodeOf(second, "world:time_of_day").visible, true);
    assert.equal(nodeOf(second, "world:time_of_day.hour").visible, false);

    // 展开到指定节点：清掉祖先链上的折叠态
    model.toggleCollapse("world:");
    assert.equal(idsOf(model.buildGraph()).length, 1);
    model.expandTo("world:time_of_day.hour");
    assert.ok(idsOf(model.buildGraph()).includes("world:time_of_day.hour"));
  });

  it("系统末端与系统沿途节点始终显示、不可隐藏（showSystem 恒 true）", () => {
    const model = createModel();
    const before = model.buildGraph();
    assert.equal(model.isShowSystem(), true);
    assert.equal(before.showSystem, true);
    assert.equal(nodeOf(before, "world:time").visible, true);
    assert.equal(nodeOf(before, "world:time.clock").visible, true);
    assert.equal(nodeOf(before, "world:time.clock").systemTerminal, true);

    model.setShowSystem(false);
    const after = model.buildGraph();
    assert.equal(after.showSystem, true, "显隐开关已废弃：showSystem 恒为 true");
    assert.equal(model.isShowSystem(), true);
    assert.deepEqual(idsOf(after), idsOf(before), "节点集合不因显隐调用变化");
    assert.equal(nodeOf(after, "world:time").visible, true);
    assert.equal(nodeOf(after, "world:time.clock").visible, true);
    assert.equal(nodeOf(after, "world:weather").visible, true);
  });
});

// ---------------------------------------------------------------------------
// 模型：自由拖动
// ---------------------------------------------------------------------------

describe("变量结构画布模型：自由拖动与持久化", () => {
  it("默认连带子树、includeSubtree:false 单拖、自动整理复位", () => {
    const model = createModel();
    const before = model.buildGraph();
    const target = nodeOf(before, "world:time_of_day");
    const child = nodeOf(before, "world:time_of_day.hour");

    model.moveNode("world:time_of_day", 10, 20);
    const moved = model.buildGraph();
    assert.equal(nodeOf(moved, "world:time_of_day").x, target.x + 10);
    assert.equal(nodeOf(moved, "world:time_of_day").y, target.y + 20);
    assert.equal(nodeOf(moved, "world:time_of_day.hour").x, child.x + 10);
    assert.equal(nodeOf(moved, "world:time_of_day.hour").y, child.y + 20);

    model.resetLayout();
    const reset = model.buildGraph();
    assert.equal(nodeOf(reset, "world:time_of_day").x, target.baseX);
    assert.equal(nodeOf(reset, "world:time_of_day").dy, 0);

    // Alt 单拖：只动节点，不带子树
    model.moveNode("world:time_of_day", -8, 4, { includeSubtree: false });
    const single = model.buildGraph();
    assert.equal(nodeOf(single, "world:time_of_day").x, target.baseX - 8);
    assert.equal(nodeOf(single, "world:time_of_day.hour").x, child.baseX);
    assert.equal(nodeOf(single, "world:time_of_day.hour").y, child.baseY);
  });

  it("偏移量按视图分组持久化并在新模型上还原", () => {
    const storage = memoryStorage();
    const model = createModel({ storage, storageKey: "ofair.test.offsets" });
    model.moveNode("world:weather", 12, -6, { includeSubtree: false });
    assert.equal(model.isDirty(), false); // 拖动只是视图偏好，不算未保存改动

    const raw = storage.getItem("ofair.test.offsets");
    assert.ok(raw);
    const parsed = JSON.parse(raw);
    assert.deepEqual(parsed.world["world:weather"], { dx: 12, dy: -6 });

    // 新模型读同一份存储 → 偏移还原
    const restored = createModel({ storage, storageKey: "ofair.test.offsets" });
    const graph = restored.buildGraph();
    assert.equal(nodeOf(graph, "world:weather").dx, 12);
    assert.equal(nodeOf(graph, "world:weather").dy, -6);
    assert.equal(nodeOf(graph, "world:time_of_day.hour").dx, 0);

    // 类型视图偏移单独分组
    restored.setView("types");
    restored.moveNode("types:Ally", 5, 5);
    const merged = JSON.parse(storage.getItem("ofair.test.offsets") as string);
    assert.deepEqual(merged.world["world:weather"], { dx: 12, dy: -6 });
    assert.deepEqual(merged.types["types:Ally"], { dx: 5, dy: 5 });
  });
});

// ---------------------------------------------------------------------------
// 模型：声明树 + TAG 附加融合
// ---------------------------------------------------------------------------

describe("变量结构画布模型：声明树与 TAG 附加融合", () => {
  it("新增变量后立刻可挂 TAG（共享实时模板，无需刷新）", () => {
    const model = createModel();
    const newId = model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(newId, "world:mood");
    assert.equal(model.getSelection(), newId);
    assert.equal(model.isDirty(), true);

    model.setNodeTags(newId, [{ name: "happy", level: 3 }]);
    const graph = model.buildGraph();
    assert.deepEqual(nodeOf(graph, "world:mood").tags, [{ name: "happy", level: 3 }]);
    assert.deepEqual(model.getVarsTagsPayload().world.children.mood.tags, [{ name: "happy", level: 3 }]);
    assert.equal(model.getTemplate().world.children.mood, "string");

    // 结构体 + 内联数组元素结构同样可以立刻挂 TAG
    const structId = model.addChild("world:", { name: "bag", kind: "struct" });
    model.setNodeTags(structId, [{ category: "cid", level: 7 }]);
    assert.deepEqual(model.getVarsTagsPayload().world.children.bag.tags, [{ category: "cid", level: 7 }]);

    // 根节点自身条目（级联到该根全部末端）
    model.setNodeTags("world:", [{ category: "cid", level: 1 }]);
    assert.deepEqual(nodeOf(model.buildGraph(), "world:").tags, [{ category: "cid", level: 1 }]);
    model.setNodeTags("world:", []);
    assert.deepEqual(nodeOf(model.buildGraph(), "world:").tags, []);
  });

  it("删除带 TAG 的容器节点联动修剪 vars-tags 残留子树", () => {
    const model = createModel();
    model.addChild("world:", { name: "bag", kind: "struct" });
    model.addChild("world:bag", { name: "item", kind: "terminal", valueType: "number" });
    model.setNodeTags("world:bag", [{ name: "carry", level: 1 }]);
    model.setNodeTags("world:bag.item", [{ name: "light", level: 2 }]);
    assert.equal(model.getVarsTagsPayload().world.children.bag.tags.length, 1);

    model.deleteNode("world:bag");
    assert.equal(model.getTemplate().world.children.bag, undefined);
    assert.equal(model.getVarsTagsPayload().world?.children?.bag, undefined);
    assert.equal(model.getSelection(), "world:");

    // 已存在条目的作者节点删除同样清理
    model.deleteNode("world:weather");
    assert.equal(model.getVarsTagsPayload().world?.children?.weather, undefined);
    assert.equal(model.getTemplate().world.children.weather, undefined);
    assert.equal(model.isDirty(), true);
  });

  it("内联数组元素子字段可细粒度挂 TAG，数组本身仍整型挂载", () => {
    const model = createModel();
    model.setView("character");
    const graph = model.buildGraph();
    const inner = nodeOf(graph, "character:relations[*].cid");
    assert.equal(inner.canAttachTags, true);
    assert.equal(inner.path, "relations[*].cid");
    model.setNodeTags("character:relations[*].cid", [{ name: "x", level: 1 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.relations, {
      array: "*",
      element: { children: { cid: { tags: [{ name: "x", level: 1 }] } } },
    });

    // 数组本身整型挂载（与 element 细粒度挂载并存）
    const arrayNode = nodeOf(graph, "character:relations");
    assert.equal(arrayNode.canAttachTags, true);
    model.setNodeTags("character:relations", [{ name: "relation", level: 2 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.relations, {
      tags: [{ name: "relation", level: 2 }],
      array: "*",
      element: { children: { cid: { tags: [{ name: "x", level: 1 }] } } },
    });

    // 内联数组元素结构下可继续加字段，新节点同样可细粒度挂 TAG
    const inlineChild = model.addChild("character:relations", { name: "name", kind: "terminal", valueType: "string" });
    assert.equal(inlineChild, "character:relations[*].name");
    assert.deepEqual(model.getTemplate().character.children.relations, {
      array: { children: { cid: "string", name: "string" } },
    });
    assert.equal(model.getNode(inlineChild)?.canAttachTags, true);
  });

  it("字典 {tags, map} 整型挂载与 legacy children 只读提示", () => {
    const model = createModel();
    model.setView("character");
    model.setNodeTags("character:registry", [{ name: "attr", level: 3 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.registry, {
      map: "Ally",
      tags: [{ name: "attr", level: 3 }],
    });
    const node = nodeOf(model.buildGraph(), "character:registry");
    assert.deepEqual(node.tags, [{ name: "attr", level: 3 }]);
    assert.equal(node.hasLegacyChildren, false);

    // 内联元素字典整型标记 = "*"
    model.setNodeTags("character:dynamic", [{ category: "cid", level: 1 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.dynamic, {
      map: "*",
      tags: [{ category: "cid", level: 1 }],
    });

    // legacy children 旧形态：拒绝整型覆盖、标记只读
    const legacy = createVarCanvasModel({
      template: templateFixture(),
      varsTags: { world: {}, character: { children: { registry: { children: { HP: { tags: [{ name: "old", level: 1 }] } } } } } },
      framework: FRAMEWORK,
    });
    legacy.setView("character");
    const legacyNode = nodeOf(legacy.buildGraph(), "character:registry");
    assert.equal(legacyNode.hasLegacyChildren, true);
    assert.deepEqual(legacyNode.tags, []);
    assert.throws(() => legacy.setNodeTags("character:registry", [{ name: "x", level: 1 }]), /旧形态/);
  });
});

// ---------------------------------------------------------------------------
// 模型：公式 / 类型库 / 视口 / 搜索
// ---------------------------------------------------------------------------

describe("变量结构画布模型：公式 / 类型库 / 视口 / 搜索", () => {
  it("作者末端与类型末端的公式编辑与清空", () => {
    const model = createModel();
    model.setView("character");

    model.setFormula("character:stats.hp", { expr: "base * 2", binds: { base: "stats.base" } });
    assert.deepEqual(model.getTemplate().character.children.stats.children.hp, {
      valueType: "number",
      formula: { expr: "base * 2", binds: { base: "stats.base" } },
    });
    const derived = model.getNode("character:stats.hp");
    assert.ok(derived);
    assert.equal(derived.derived, true);
    assert.ok(derived.formulaText.includes("base * 2"));
    assert.equal(derived.height, 68 + 20 + 26); // 公式简览 + TAG 行

    model.setFormula("character:stats.hp", null);
    assert.deepEqual(model.getTemplate().character.children.stats.children.hp, { valueType: "number" });
    assert.equal(model.getNode("character:stats.hp")?.derived, false);

    // union 算子（string_list 末端）
    model.setFormula("character:traits", { op: "union", terms: [{ attach: ["stats"] }] });
    assert.deepEqual(model.getTemplate().character.children.traits.formula, {
      op: "union",
      terms: [{ attach: ["stats"] }],
    });
    model.setFormula("character:traits", null);

    // ability_list 末端可挂 union：ban 扣除项进入卡片摘要
    model.setView("world");
    const abilityNodeId = model.addChild("world:", { name: "abilities", kind: "array", elementKind: "ability" });
    model.setFormula(abilityNodeId, { op: "union", terms: [{ attach: [] }, { ban: ["abilities"] }] });
    const abilityNode = model.getNode(abilityNodeId);
    assert.ok(abilityNode);
    assert.equal(abilityNode.valueType, "ability_list");
    assert.deepEqual(abilityNode.formula?.kind === "union" ? abilityNode.formula.bans : null, ["abilities"]);
    assert.match(abilityNode.formulaText, /union_attach\(\)/);
    assert.match(abilityNode.formulaText, / \\ ban\(abilities\)/);

    // 类型末端：路径以类型根为基准
    model.setView("types");
    model.setView("types");
    model.setFormula("types:Ally:power", { expr: "1 + 1", binds: {} });
    assert.deepEqual(model.getTemplate().types.Ally.children.power, {
      valueType: "number",
      formula: { expr: "1 + 1", binds: {} },
    });

    // 非末端节点拒绝
    assert.throws(() => model.setFormula("types:Ally", { expr: "1", binds: {} }), /不是可挂公式的末端/);
  });

  it("get_buffs 公式：卡片摘要（有无显式 target）与模板回写", () => {
    const model = createModel();
    model.setView("character");

    model.setFormula("character:stats.hp", { op: "get_buffs", base: "stats.base", sources: ["stats.title"] });
    const withoutTarget = model.getNode("character:stats.hp");
    assert.ok(withoutTarget);
    assert.equal(withoutTarget.formula?.kind, "get_buffs");
    assert.ok(withoutTarget.formulaText.includes("get_buffs(stats.base)"));
    assert.deepEqual(model.getTemplate().character.children.stats.children.hp, {
      valueType: "number",
      formula: { op: "get_buffs", base: "stats.base", sources: ["stats.title"] },
    });

    model.setFormula("character:stats.hp", {
      op: "get_buffs",
      base: "stats.base",
      sources: ["stats.title"],
      pattern: "stat_mod",
      target: "HP",
    });
    const withTarget = model.getNode("character:stats.hp");
    assert.ok(withTarget);
    assert.ok(withTarget.formulaText.includes("get_buffs(stats.base, HP)"));
    assert.equal(withTarget.formula?.kind === "get_buffs" ? withTarget.formula.target : null, "HP");

    // 类型视图同样畅通：base 以类型根为基准、sources 指向属主根不做类型内否决
    model.setView("types");
    model.setFormula("types:Ally:power", { op: "get_buffs", base: "power", sources: ["equipments.head[*].effects"] });
    assert.deepEqual(model.getTemplate().types.Ally.children.power, {
      valueType: "number",
      formula: { op: "get_buffs", base: "power", sources: ["equipments.head[*].effects"] },
    });
    assert.ok(model.getNode("types:Ally:power")?.formulaText.includes("get_buffs(power)"));

    model.setView("character");
    model.setFormula("character:stats.hp", null);
    assert.deepEqual(model.getTemplate().character.children.stats.children.hp, { valueType: "number" });
  });

  it("dice_sum 公式：卡片摘要（含/不含 filter_field 与 filter_value）与模板回写", () => {
    const model = createModel();
    model.setView("character");

    model.setFormula("character:stats.title", {
      op: "dice_sum",
      paths: ["stats.title"],
    });
    const basic = model.getNode("character:stats.title");
    assert.ok(basic);
    assert.equal(basic.formula?.kind, "dice_sum");
    assert.equal(basic.formulaText, "ƒ dice_sum(stats.title)");

    model.setView("types");
    model.setFormula("types:Ally:name", {
      op: "dice_sum",
      paths: ["equipment[*]", "statuses[*]"],
      dice_field: "bonus_dice",
      filter_field: "element",
      include_unscoped: false,
    });
    assert.equal(model.getNode("types:Ally:name")?.formulaText, "ƒ dice_sum(equipment[*], statuses[*], element=*)");

    model.setFormula("types:Ally:name", {
      op: "dice_sum",
      paths: ["equipment[*]"],
      dice_field: "bonus_dice",
      filter_field: "element",
      filter_value: "fire",
    });
    assert.equal(model.getNode("types:Ally:name")?.formulaText, "ƒ dice_sum(equipment[*], element=fire)");
  });

  it("类型库增删类型与字段，被引用类型拒删", () => {
    const model = createModel();
    model.setView("types");

    model.addType("Skill");
    assert.ok(model.getNode("types:Skill"));
    const fieldId = model.addChild("types:Skill", { name: "name", kind: "terminal", valueType: "string" });
    assert.equal(fieldId, "types:Skill:name");
    assert.equal(model.getNode("types:Skill:name")?.nodeTone, "string");

    const structId = model.addChild("types:Skill", { name: "detail", kind: "struct" });
    model.addChild(structId, { name: "rank", kind: "terminal", valueType: "number" });
    assert.equal(model.getTemplate().types.Skill.children.detail.children.rank, "number");

    model.deleteNode(fieldId);
    assert.equal(model.getTemplate().types.Skill.children.name, undefined);
    model.deleteNode("types:Skill");
    assert.equal(model.getNode("types:Skill"), null);
    assert.equal(model.getTemplate().types.Skill, undefined);

    // Ally 被 character.allies 引用 → 拒删
    assert.throws(() => model.deleteType("Ally"), /引用/);
    // 根节点不可删
    model.setView("types");
    assert.throws(() => model.deleteNode("types:"), /不可删除/);
  });

  it("fitToView / zoomBy 钳制、锚点不动、无尺寸回落默认", () => {
    const model = createModel();
    const vp = model.fitToView(1200, 800);
    assert.ok(vp.zoom >= 0.35 && vp.zoom <= 1.8);
    assert.ok(vp.zoom <= 1);
    const bounds = model.buildGraph().bounds;
    assert.ok(bounds.minX * vp.zoom + vp.panX >= -0.001);
    assert.ok(bounds.maxX * vp.zoom + vp.panX <= 1200.001);
    assert.ok(bounds.minY * vp.zoom + vp.panY >= -0.001);
    assert.ok(bounds.maxY * vp.zoom + vp.panY <= 800.001);

    assert.equal(model.zoomBy(1000, 10, 10).zoom, 1.8);
    assert.equal(model.zoomBy(0.00001, 10, 10).zoom, 0.35);

    // 锚点下的内容保持不动
    model.setViewport({ panX: 100, panY: 50, zoom: 1 });
    const target = nodeOf(model.buildGraph(), "world:time_of_day");
    const sx = target.x * 1 + 100;
    const sy = target.y * 1 + 50;
    const zoomed = model.zoomBy(1.5, sx, sy);
    assert.equal(target.x * zoomed.zoom + zoomed.panX, sx);
    assert.equal(target.y * zoomed.zoom + zoomed.panY, sy);

    // 无舞台尺寸 → 默认视口
    assert.deepEqual(model.fitToView(0, 0), { panX: 48, panY: 48, zoom: 1 });
    // centerNode 无尺寸同样回落默认，不抛错
    assert.deepEqual(model.centerNode("world:weather", 0, 0), { panX: 48, panY: 48, zoom: 1 });
  });

  it("搜索按名称 / 路径 / 类型标签 / 字典键名 / TAG 匹配且不区分大小写", () => {
    const model = createModel();
    assert.deepEqual(model.matchIds(), []);

    assert.deepEqual(model.setSearch("SUNNY"), ["world:weather"]); // TAG 名称
    assert.deepEqual(model.setSearch("TIME_OF_DAY"), ["world:time_of_day", "world:time_of_day.hour"]); // 路径
    assert.deepEqual(model.setSearch("number_list"), ["world:nums"]); // valueType
    assert.deepEqual(model.setSearch("数组<TAG>"), ["world:flags"]); // 类型标签
    assert.deepEqual(model.setSearch("  "), []); // 空查询 = 清空

    model.setView("character");
    assert.deepEqual(model.setSearch("cid"), ["character:stats.hp", "character:relations[*].cid"]); // 类别 + 路径
    assert.deepEqual(model.setSearch("MP"), ["character:registry"]); // 字典预设键名
    assert.equal(model.getSearch(), "mp");

    // 命中节点带 is-match（编辑器渲染用同一来源）
    const graph = model.buildGraph();
    assert.deepEqual(graph.matchIds, ["character:registry"]);
  });
});

// ---------------------------------------------------------------------------
// 模型：重命名
// ---------------------------------------------------------------------------

describe("变量结构画布模型：重命名节点", () => {
  it("变量改名联动 vars-tags 迁移，并迁移偏移量 / 折叠态 / 选中态", () => {
    const model = createModel();
    model.moveNode("world:time_of_day", 10, 8);
    model.toggleCollapse("world:time_of_day");

    const nextId = model.renameNode("world:time_of_day", "clock");
    assert.equal(nextId, "world:clock");
    assert.equal(model.getSelection(), nextId);
    assert.equal(model.isDirty(), true);
    assert.deepEqual(Object.keys(model.getTemplate().world.children), ["weather", "clock", "flags", "nums", "titles"]);

    const graph = model.buildGraph();
    assert.equal(graph.nodeMap.has("world:time_of_day"), false);
    assert.equal(nodeOf(graph, "world:clock").canAddChild, true);
    assert.equal(nodeOf(graph, "world:clock.hour").path, "clock.hour");
    // 偏移与折叠态迁到新 id
    assert.equal(nodeOf(graph, "world:clock").dx, 10);
    assert.equal(nodeOf(graph, "world:clock").dy, 8);
    assert.equal(nodeOf(graph, "world:clock").collapsed, true);
    assert.equal(nodeOf(graph, "world:clock.hour").visible, false);

    // TAG 附加同父子树迁移（条目原样保留）
    model.setView("world");
    model.renameNode("world:weather", "forecast");
    assert.deepEqual(model.getVarsTagsPayload().world.children.forecast, { tags: [{ name: "sunny", level: 1 }] });
    assert.equal(model.getVarsTagsPayload().world.children.weather, undefined);
    assert.deepEqual(nodeOf(model.buildGraph(), "world:forecast").tags, [{ name: "sunny", level: 1 }]);

    // 带子级 TAG 的子树整体迁移
    const nested = model.renameNode("world:forecast", "report");
    assert.equal(nested, "world:report");
    assert.deepEqual(model.getVarsTagsPayload().world.children.report, { tags: [{ name: "sunny", level: 1 }] });
  });

  it("系统字段 / character 保留名 / 根节点拒绝改名", () => {
    const model = createModel();
    assert.throws(() => model.renameNode("world:", "root2"), /不可重命名/);
    assert.throws(() => model.renameNode("world:time", "clock"), /不可重命名/);

    model.setView("character");
    assert.throws(() => model.renameNode("character:attachtags", "attrs"), /不可重命名/);
    assert.throws(() => model.renameNode("character:has_tag", "labels"), /不可重命名/);

    // 与既有键重名 / 保留名由声明模型兜底
    model.setView("world");
    assert.throws(() => model.renameNode("world:weather", "flags"), /已存在/);
    assert.throws(() => model.renameNode("world:weather", " "), /不能为空/);
  });

  it("类型改名同步改写全部引用，类型字段改名移动偏移", () => {
    const model = createModel();
    model.setView("types");
    model.moveNode("types:Ally:name", 4, 4);

    const nextId = model.renameNode("types:Ally", "Buddy");
    assert.equal(nextId, "types:Buddy");
    assert.equal(model.getSelection(), "types:Buddy");
    assert.deepEqual(Object.keys(model.getTemplate().types), ["Buddy"]);
    // 引用同步改写（数组与字典两种 {type}）
    assert.deepEqual(model.getTemplate().character.children.allies, { array: { type: "Buddy" } });
    assert.deepEqual(model.getTemplate().character.children.registry, { map: { type: "Buddy", keys: ["HP", "MP"] } });

    const graph = model.buildGraph();
    assert.equal(graph.nodeMap.has("types:Ally"), false);
    assert.equal(nodeOf(graph, "types:Buddy:name").dx, 4); // 偏移随类型名前缀迁移

    const fieldId = model.renameNode("types:Buddy:name", "label");
    assert.equal(fieldId, "types:Buddy:label");
    assert.equal(model.getTemplate().types.Buddy.children.label, "string");
    assert.equal(model.getSelection(), fieldId);
  });
});

// ---------------------------------------------------------------------------
// 模型：改型（破坏性预检 + 清理）
// ---------------------------------------------------------------------------

describe("变量结构画布模型：修改节点类型", () => {
  it("inspectTypeChange 报出子节点 / 从动公式 / 下级 TAG", () => {
    const model = createModel();
    model.setView("character");

    const stats = model.inspectTypeChange("character:stats");
    assert.equal(stats.destructive, true);
    assert.equal(stats.hasChildren, true);
    assert.equal(stats.childCount, 3);
    assert.equal(stats.hasSubtreeTags, true);
    assert.equal(stats.hasFormula, false);
    assert.equal(stats.summary, "修改类型将清空：3 个子节点、下级 TAG 附加");

    // 叶子无内容 = 非破坏
    const leaf = model.inspectTypeChange("character:stats.title");
    assert.equal(leaf.destructive, false);
    assert.equal(leaf.childCount, 0);
    assert.equal(leaf.summary, "修改类型不会清空现有内容");

    // 子树内从动公式单独计入
    model.setFormula("character:stats.base", { expr: "1 + 1", binds: {} });
    const withFormula = model.inspectTypeChange("character:stats");
    assert.equal(withFormula.hasFormula, true);
    assert.ok(withFormula.summary.includes("从动公式"));

    // 字典自身整型 TAG = 本节点 TAG 附加（同样算破坏性）
    model.setNodeTags("character:registry", [{ name: "attr", level: 1 }]);
    const registry = model.inspectTypeChange("character:registry");
    assert.equal(registry.childCount, 0);
    assert.equal(registry.hasSubtreeTags, true);
    assert.equal(registry.destructive, true);
    assert.ok(registry.summary.includes("本节点 TAG 附加"));

    // 类型视图字段：内联元素字段计入子节点
    model.setView("types");
    const field = model.inspectTypeChange("types:Ally:name");
    assert.equal(field.destructive, false);
  });

  it("changeNodeType 清空子节点与残留 TAG，自身条目按新形态回挂", () => {
    const model = createModel();
    model.setView("character");
    model.changeNodeType("character:stats", { kind: "terminal", valueType: "string" });

    assert.equal(model.getTemplate().character.children.stats, "string");
    assert.equal(model.isDirty(), true);
    // 子路径 TAG 全部清掉（hp 的 cid 条目）
    assert.equal(model.getVarsTagsPayload().character.children?.stats, undefined);
    const node = nodeOf(model.buildGraph(), "character:stats");
    assert.equal(node.nodeTone, "string");
    assert.equal(node.totalChildrenCount, 0);

    // 容器 → 内联数组：保留自身条目
    model.addChild("character:", { name: "bag", kind: "struct" });
    model.addChild("character:bag", { name: "item", kind: "terminal", valueType: "number" });
    model.setNodeTags("character:bag", [{ name: "carry", level: 2 }]);
    model.setNodeTags("character:bag.item", [{ name: "light", level: 1 }]);
    model.changeNodeType("character:bag", { kind: "array", elementKind: "inline" });
    assert.deepEqual(model.getTemplate().character.children.bag, { array: { children: {} } });
    assert.deepEqual(model.getVarsTagsPayload().character.children.bag, {
      array: "*",
      tags: [{ name: "carry", level: 2 }],
    });
    assert.equal(nodeOf(model.buildGraph(), "character:bag").nodeTone, "array");
  });

  it("字典 ↔ 数组 / 末端 改型同步重置整型 TAG 形态", () => {
    const model = createModel();
    model.setView("character");
    model.setNodeTags("character:registry", [{ name: "attr", level: 1 }]);
    // 字典 → 内联数组：{map, tags} 变 {array, tags}
    model.changeNodeType("character:registry", { kind: "array", elementKind: "inline" });
    assert.deepEqual(model.getTemplate().character.children.registry, { array: { children: {} } });
    assert.deepEqual(model.getVarsTagsPayload().character.children.registry, {
      array: "*",
      tags: [{ name: "attr", level: 1 }],
    });

    // 数组 → 数值：整型标记摘掉，普通 tags 保留
    model.changeNodeType("character:registry", { kind: "terminal", valueType: "number" });
    assert.equal(model.getTemplate().character.children.registry, "number");
    assert.deepEqual(model.getVarsTagsPayload().character.children.registry, { tags: [{ name: "attr", level: 1 }] });

    // 无任何附加时改型不留残留
    model.changeNodeType("character:alive", { kind: "struct" });
    assert.deepEqual(model.getTemplate().character.children.alive, { children: {} });
  });

  it("类型字段改型与数组元素类型五种 / 字典元素类型两种", () => {
    const model = createModel();
    // 数组 5 种元素类型
    model.setView("world");
    assert.equal(model.getNode("world:nums")?.arrayElementKind, "number");
    model.changeNodeType("world:nums", { kind: "array", elementKind: "tag" });
    assert.equal(model.getTemplate().world.children.nums, "tag_list");
    assert.equal(model.getNode("world:nums")?.arrayElementKind, "tag");
    model.changeNodeType("world:nums", { kind: "array", elementKind: "type", typeName: "Ally" });
    assert.deepEqual(model.getTemplate().world.children.nums, { array: { type: "Ally" } });
    model.changeNodeType("world:nums", { kind: "array", elementKind: "inline" });
    assert.deepEqual(model.getTemplate().world.children.nums, { array: { children: {} } });

    // 字典 2 种元素类型 + 预设键
    model.changeNodeType("world:flags", { kind: "map", elementKind: "inline", keys: ["HP", "MP"] });
    assert.deepEqual(model.getTemplate().world.children.flags, { map: { children: {}, keys: ["HP", "MP"] } });
    assert.deepEqual(model.getNode("world:flags")?.mapKeys, ["HP", "MP"]);
    model.changeNodeType("world:flags", { kind: "map", elementKind: "type", typeName: "Ally" });
    assert.deepEqual(model.getTemplate().world.children.flags, { map: { type: "Ally" } });

    // 类型字段改型
    model.setView("types");
    model.changeNodeType("types:Ally:power", { kind: "struct" });
    assert.deepEqual(model.getTemplate().types.Ally.children.power, { children: {} });
    // 根 / 类型根 / 保留名拒绝
    assert.throws(() => model.changeNodeType("types:", { kind: "struct" }), /不可修改类型/);
    assert.throws(() => model.changeNodeType("types:Ally", { kind: "struct" }), /不可修改类型/);
  });

  it("统一新增规格：数组八种元素 / 字典两种元素 + 可选键名", () => {
    const model = createModel();
    const worldRoot = "world:";

    const flat = model.addChild(worldRoot, { name: "flat", kind: "array", elementKind: "number" });
    assert.equal(model.getTemplate().world.children.flat, "number_list");
    assert.equal(model.getNode(flat)?.arrayElementKind, "number");

    const strings = model.addChild(worldRoot, { name: "names", kind: "array", elementKind: "string" });
    assert.equal(model.getTemplate().world.children.names, "string_list");
    assert.equal(model.getNode(strings)?.typeLabel, "数组<字符串>");

    const tags = model.addChild(worldRoot, { name: "labels", kind: "array", elementKind: "tag" });
    assert.equal(model.getTemplate().world.children.labels, "tag_list");
    assert.equal(model.getNode(tags)?.typeLabel, "数组<TAG>");

    const contentTags = model.addChild(worldRoot, { name: "content_tags", kind: "array", elementKind: "tag_content" });
    assert.equal(model.getTemplate().world.children.content_tags, "tag_content_list");
    assert.equal(model.getNode(contentTags)?.arrayElementKind, "tag_content");
    assert.equal(model.getNode(contentTags)?.typeLabel, "数组<TAG(内容)>");

    const objectTags = model.addChild(worldRoot, { name: "object_tags", kind: "array", elementKind: "tag_object" });
    assert.equal(model.getTemplate().world.children.object_tags, "tag_object_list");
    assert.equal(model.getNode(objectTags)?.arrayElementKind, "tag_object");
    assert.equal(model.getNode(objectTags)?.typeLabel, "数组<TAG(对象)>");

    const abilities = model.addChild(worldRoot, { name: "abilities", kind: "array", elementKind: "ability" });
    assert.equal(model.getTemplate().world.children.abilities, "ability_list");
    assert.equal(model.getNode(abilities)?.arrayElementKind, "ability");
    assert.equal(model.getNode(abilities)?.typeLabel, "数组<行动能力>");

    const ref = model.addChild(worldRoot, { name: "party", kind: "array", elementKind: "type", typeName: "Ally" });
    assert.deepEqual(model.getTemplate().world.children.party, { array: { type: "Ally" } });
    assert.equal(model.getNode(ref)?.jumpType, "Ally");

    const inline = model.addChild(worldRoot, { name: "rows", kind: "array", elementKind: "inline" });
    assert.deepEqual(model.getTemplate().world.children.rows, { array: { children: {} } });
    assert.equal(model.getNode(inline)?.canAddChild, true);

    const mapRef = model.addChild(worldRoot, {
      name: "attrs",
      kind: "map",
      elementKind: "type",
      typeName: "Ally",
      keys: ["HP", "MP"],
    });
    assert.deepEqual(model.getTemplate().world.children.attrs, { map: { type: "Ally", keys: ["HP", "MP"] } });
    assert.deepEqual(model.getNode(mapRef)?.mapKeys, ["HP", "MP"]);

    const mapInline = model.addChild(worldRoot, { name: "pool", kind: "map", elementKind: "inline" });
    assert.deepEqual(model.getTemplate().world.children.pool, { map: { children: {} } });
    assert.equal(model.getNode(mapInline)?.mapKeys, null);
    // 内联字典元素结构下继续加字段（元素路径带 [*]）
    const elemField = model.addChild(mapInline, { name: "v", kind: "terminal", valueType: "number" });
    assert.equal(elemField, "world:pool[*].v");
    assert.deepEqual(model.getTemplate().world.children.pool, { map: { children: { v: "number" } } });
    assert.equal(model.getNode(elemField)?.canAttachTags, true);

    // 底层 AddSpec 直接兼容
    const legacy = model.addChild(worldRoot, { name: "legacy", kind: "arrayInline" });
    assert.deepEqual(model.getTemplate().world.children.legacy, { array: { children: {} } });
    const legacyMap = model.addChild(worldRoot, { name: "legacyMap", kind: "mapInline", keys: ["a"] });
    assert.deepEqual(model.getTemplate().world.children.legacyMap, { map: { children: {}, keys: ["a"] } });
    assert.ok(legacy && legacyMap);

    // 未知元素类别拒绝
    assert.throws(() => model.addChild(worldRoot, { name: "bad", kind: "array", elementKind: "object" }), /未知数组元素类型/);
    assert.throws(() => model.addChild(worldRoot, { name: "bad2", kind: "map", elementKind: "number" }), /未知字典元素类型/);
  });

  it("updateMapKeys：封闭键表增删与转开放动态", () => {
    const model = createModel();
    model.setView("character");
    assert.deepEqual(model.getNode("character:registry")?.mapKeys, ["HP", "MP"]);

    model.updateMapKeys("character:registry", ["HP", "MP", "ATK"]);
    assert.deepEqual(model.getTemplate().character.children.registry, { map: { type: "Ally", keys: ["HP", "MP", "ATK"] } });
    assert.deepEqual(model.getNode("character:registry")?.mapKeys, ["HP", "MP", "ATK"]);
    assert.equal(model.isDirty(), true);

    model.updateMapKeys("character:registry", []);
    assert.deepEqual(model.getTemplate().character.children.registry, { map: { type: "Ally" } });
    assert.equal(model.getNode("character:registry")?.mapKeys, null);

    // 开放动态键的字典同样可加限定键
    model.updateMapKeys("character:dynamic", ["score"]);
    assert.deepEqual(model.getTemplate().character.children.dynamic, { map: { children: { score: "number" }, keys: ["score"] } });

    // 类型视图内的字典
    model.setView("types");
    model.addChild("types:Ally", { name: "stats", kind: "map", elementKind: "inline", keys: ["a"] });
    model.updateMapKeys("types:Ally:stats", ["b", "c"]);
    assert.deepEqual(model.getTemplate().types.Ally.children.stats, { map: { children: {}, keys: ["b", "c"] } });

    // 非字典节点拒绝
    model.setView("character");
    assert.throws(() => model.updateMapKeys("character:alive", ["x"]), /不是键值字典/);
  });
});

// ---------------------------------------------------------------------------
// 编辑器
// ---------------------------------------------------------------------------

function mountEditor(options: {
  model?: VarCanvasModel;
  tagNames?: string[];
  onSave?: () => any;
  onReload?: () => void;
  onCopyText?: (text: string) => void | Promise<void>;
} = {}): { model: VarCanvasModel; editor: VarCanvasEditor } {
  const model = options.model ?? createModel();
  const deps: Parameters<typeof createVarCanvasEditor>[0] = {
    el: fakeEl,
    model,
    tagNames: options.tagNames ?? ["sunny", "rainy"],
    modeHint: "包基线",
  };
  if (options.onSave !== undefined) deps.onSave = options.onSave;
  if (options.onReload !== undefined) deps.onReload = options.onReload;
  if (options.onCopyText !== undefined) deps.onCopyText = options.onCopyText;
  return { model, editor: createVarCanvasEditor(deps) };
}

/** 打开某节点编辑浮层（点击卡片本身 = 选中 + 弹出编辑菜单）。 */
function openNode(editor: VarCanvasEditor, nodeId: string): void {
  byAttr(editor.root, "data-node-id", nodeId).onclick?.();
}

/** 打开某节点新增浮层（点击节点右侧 + 钮 = 弹出添加子节点 / 新建类型菜单）。 */
function openAdd(editor: VarCanvasEditor, nodeId: string): void {
  const card = byAttr(editor.root, "data-node-id", nodeId);
  oneByClass(card, "vc-node-quick-add").onclick?.();
}

describe("变量结构画布编辑器：全幅画布与浮层骨架", () => {
  it("无右侧固定工作台与分隔线，舞台全宽且浮层初始隐藏", () => {
    const { editor } = mountEditor();
    // 旧固定检视面板与中缝分隔线已移除
    assert.equal(allByClass(editor.root, "vc-inspector").length, 0);
    assert.equal(allByClass(editor.root, "vc-splitter").length, 0);
    // 主体只有全宽舞台
    const body = oneByClass(editor.root, "vc-body");
    assert.equal(body.children.length, 1);
    assert.equal(body.children[0]?.classList.contains("vc-stage"), true);
    // 浮层挂在舞台内且初始隐藏
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, true);
    assert.equal(popover.parent, body.children[0]);
    assert.equal(oneByClass(editor.root, "vc-stage").tag, "div");
  });

  it("七类图例 + 节点卡片类型语义类 + 字典键名预览行 + 贝塞尔连线", () => {
    const { model, editor } = mountEditor();
    assert.equal(model.getView(), "world");
    assert.ok(oneByClass(editor.root, "vc-workbench"));
    assert.ok(allByClass(editor.root, "vc-toolbar").length === 1);

    // 图例七类
    assert.equal(allByClass(editor.root, "vc-legend-dot").length, 7);
    for (const tone of NODE_TONES) assert.equal(allByClass(editor.root, `vc-legend-dot--${tone}`).length, 1);

    // 节点卡片：类型语义类 + 直显 TAG 胶囊
    const weatherCard = byAttr(editor.root, "data-node-id", "world:weather");
    assert.ok(weatherCard.classList.contains("vc-node"));
    assert.ok(weatherCard.classList.contains("vc-node--string"));
    assert.ok(weatherCard.classList.contains("is-selected") === false);
    const chips = allByClass(weatherCard, "vc-node-tag");
    assert.equal(chips.length, 1);
    assert.ok(walk(weatherCard).some((node) => node.textContent === "sunny"));
    assert.ok(walk(weatherCard).some((node) => node.textContent === "Lv1"));
    // 类型徽章用可读标签
    assert.ok(walk(weatherCard).some((node) => node.classList.contains("vc-node-type") && node.textContent === "字符串"));
    // 扁平列表统一数组色
    assert.ok(byAttr(editor.root, "data-node-id", "world:flags").classList.contains("vc-node--array"));

    // 根节点卡片：选中态 + 折叠 / 快捷新增锚点
    const rootCard = byAttr(editor.root, "data-node-id", "world:");
    assert.ok(rootCard.classList.contains("is-selected"));
    assert.ok(allByClass(rootCard, "vc-node-quick-add").length === 1);

    // 系统核心徽标只在系统末端；系统沿途容器不标锁定徽记
    const systemLeafCard = byAttr(editor.root, "data-node-id", "world:time.clock");
    assert.ok(systemLeafCard.classList.contains("is-system"));
    assert.ok(walk(systemLeafCard).some((node) => node.textContent === "系统核心"));
    const systemPathCard = byAttr(editor.root, "data-node-id", "world:time");
    assert.equal(systemPathCard.classList.contains("is-system"), false);
    assert.equal(walk(systemPathCard).some((node) => node.textContent === "系统核心"), false);

    // 字典卡片：map 类 + 预设键预览行
    model.setView("character");
    const registryCard = byAttr(editor.root, "data-node-id", "character:registry");
    assert.ok(registryCard.classList.contains("vc-node--map"));
    const keysRow = oneByClass(registryCard, "vc-node-keys");
    assert.deepEqual(
      walk(keysRow)
        .filter((node) => node.classList.contains("vc-node-key-chip"))
        .map((node) => node.textContent),
      ["HP", "MP"],
    );
    assert.ok(walk(registryCard).some((node) => node.classList.contains("vc-node-type") && node.textContent === "字典<Ally>"));

    // SVG 连线（无 createElementNS 时退化为 el 构造，仍可断言管线）
    const edges = allByClass(editor.root, "vc-edge");
    assert.equal(edges.length, model.buildGraph().edges.length);
    assert.ok(edges.length > 0);
    assert.ok(edges[0]?.getAttribute("d")?.startsWith("M "));

    // 缩放：+ 放大到 120%，100% 复位
    oneByClass(editor.root, "vc-zoom-in").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-zoom-label").textContent, "120%");
    oneByClass(editor.root, "vc-zoom-label").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-zoom-label").textContent, "100%");

    // 视图切换
    segmentedButton(editor.root, "角色模板").onclick?.();
    assert.equal(model.getView(), "character");
    byAttr(editor.root, "data-node-id", "character:stats");
    assert.ok(allByClass(editor.root, "vc-node--array").length >= 1);

    segmentedButton(editor.root, "自定义类型").onclick?.();
    assert.equal(model.getView(), "types");
    byAttr(editor.root, "data-node-id", "types:Ally");
  });

  it("系统节点始终只读显示、工具栏无隐藏开关；仅系统末端带「系统核心」徽记", () => {
    const { model, editor } = mountEditor();
    assert.equal(model.isShowSystem(), true);
    byAttr(editor.root, "data-node-id", "world:time");
    byAttr(editor.root, "data-node-id", "world:time.clock");
    assert.equal(allByClass(editor.root, "vc-system-toggle").length, 0, "工具栏不再提供系统字段隐藏开关");

    // 系统末端：只读锁徽记；检视浮层标「系统核心 / 系统必备」且无改名/改型/删除入口
    const leafCard = byAttr(editor.root, "data-node-id", "world:time.clock");
    assert.ok(walk(leafCard).some((node) => node.textContent === "系统核心"));
    assert.equal(leafCard.classList.contains("is-system"), true);
    openNode(editor, "world:time.clock");
    const leafPopover = oneByClass(editor.root, "vc-popover");
    assert.ok(walk(leafPopover).some((node) => node.textContent === "系统核心"));
    assert.ok(walk(leafPopover).some((node) => node.textContent === "系统必备"));
    assert.equal(allByClass(leafPopover, "vc-rename-input").length, 0);
    assert.equal(allByClass(leafPopover, "vc-type-kind").length, 0);
    assert.equal(allByClass(leafPopover, "vc-delete").length, 0);

    // 系统沿途容器：无锁定徽记，带「+ 新增子节点」入口
    segmentedButton(editor.root, "角色模板").onclick?.();
    const pathCard = byAttr(editor.root, "data-node-id", "character:location");
    assert.equal(pathCard.classList.contains("is-system"), false);
    assert.equal(walk(pathCard).some((node) => node.textContent === "系统核心"), false);
    assert.ok(walk(pathCard).some((node) => node.classList.contains("vc-node-quick-add")));
  });

  it("系统沿途容器下可新增 / 删除作者分叉（系统末端只读锁不被破坏）", () => {
    const { model, editor } = mountEditor();
    segmentedButton(editor.root, "角色模板").onclick?.();

    // 通过节点旁「+」在系统沿途容器下新增作者分叉（走 UI 同一通道）
    openAdd(editor, "character:location");
    oneByClass(editor.root, "vc-add-name").value = "region";
    oneByClass(editor.root, "vc-add-kind").value = "string";
    oneByClass(editor.root, "vc-add-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.location, { children: { region: "string" } });
    const regionCard = byAttr(editor.root, "data-node-id", "character:location.region");
    assert.equal(regionCard.classList.contains("is-system"), false);
    assert.equal(walk(regionCard).some((node) => node.textContent === "系统核心"), false);

    const graph = model.buildGraph();
    assert.deepEqual(
      nodeOf(graph, "character:location").children.map((node) => node.key),
      ["name", "region"],
      "系统子节点在前、作者扩展随后",
    );
    assert.equal(nodeOf(graph, "character:location.name").systemTerminal, true);
    assert.equal(nodeOf(graph, "character:location.region").systemTerminal, false);
    assert.equal(nodeOf(graph, "character:location.region").canRename, true);

    // 作者分叉可改型 / 改名 / 删除，TAG 附加随节点迁移；删空后系统壳回剪，系统末端不受影响
    model.setNodeTags("character:location.region", [{ name: "sunny", level: 1 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.location.children.region, {
      tags: [{ name: "sunny", level: 1 }],
    });
    model.changeNodeType("character:location.region", { kind: "terminal", valueType: "number" });
    assert.equal(model.getTemplate().character.children.location.children.region, "number");
    model.renameNode("character:location.region", "area");
    assert.deepEqual(model.getVarsTagsPayload().character.children.location.children.area, {
      tags: [{ name: "sunny", level: 1 }],
    });
    assert.ok(nodeOf(model.buildGraph(), "character:location.area"));
    openNode(editor, "character:location.area");
    oneByClass(editor.root, "vc-delete").onclick?.();
    const pruned = model.buildGraph();
    assert.equal(pruned.nodeMap.has("character:location.area"), false);
    assert.deepEqual(
      nodeOf(pruned, "character:location").children.map((node) => node.key),
      ["name"],
    );
    assert.deepEqual(model.getTemplate().character.children.location, undefined, "空系统壳回剪，模板保持稀疏");

    // 系统末端仍不可删 / 改名
    assert.throws(() => model.deleteNode("character:location.name"), /不可删除/);
    assert.throws(() => model.renameNode("character:location.name", "label"), /不可重命名/);
  });

  it("双层存在性文案：作者 required 节点标「必须启用」", () => {
    const { model, editor } = mountEditor();
    (model.getTemplate().character.children.stats as any).required = true;
    segmentedButton(editor.root, "角色模板").onclick?.();
    openNode(editor, "character:stats");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.ok(walk(popover).some((node) => node.textContent === "必须启用"));
    assert.equal(walk(popover).some((node) => node.textContent === "系统必备"), false);
  });
});

describe("变量结构画布编辑器：节点旁浮层开合", () => {
  it("点击节点卡片就地弹出浮层（含名称 / 类型 / TAG 区块）", () => {
    const { model, editor } = mountEditor();
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);

    openNode(editor, "world:weather");
    assert.equal(model.getSelection(), "world:weather");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, false);

    // 顶头面包屑 + 类型徽标 + 关闭钮
    assert.ok(oneByClass(popover, "vc-popover-head"));
    assert.ok(oneByClass(popover, "vc-popover-close"));
    assert.ok(walk(popover).some((node) => node.textContent === "weather"));
    assert.ok(oneByClass(popover, "vc-crumb"));
    assert.equal(allByClass(popover, "vc-pop-section").length, 3); // 名称与类型 / 从动公式 / TAG 附加
    assert.ok(oneByClass(popover, "vc-rename-input"));
    assert.ok(oneByClass(popover, "vc-type-kind"));
    assert.ok(oneByClass(popover, "vc-tag-name"));
    // 末端节点不出现添加子节点表单
    assert.equal(allByClass(popover, "vc-add-name").length, 0);
  });

  it("节点快捷 + 弹出专属新增浮层并聚焦新增名称输入框（点节点本身为编辑浮层）", () => {
    const { model, editor } = mountEditor();
    const containerCard = byAttr(editor.root, "data-node-id", "world:time_of_day");
    assert.equal(model.getSelection(), "world:");

    const quickAdd = oneByClass(containerCard, "vc-node-quick-add");
    quickAdd.onclick?.();
    assert.equal(model.getSelection(), "world:time_of_day");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, false);
    assert.equal(popover.getAttribute("data-popover-mode"), "add");

    const nameInput = oneByClass(editor.root, "vc-add-name");
    assert.ok(nameInput.focusCalls >= 1);
    assert.ok(oneByClass(editor.root, "vc-add-kind"));
    assert.ok(oneByClass(editor.root, "vc-add-map-keys"));
    // 新增浮层不混入编辑区控件（重命名 / 修改类型提交 / TAG）
    assert.equal(allByClass(popover, "vc-rename-input").length, 0);
    assert.equal(allByClass(popover, "vc-type-apply").length, 0);
    assert.equal(allByClass(popover, "vc-tag-name").length, 0);

    // 同一已选节点点击卡片本身 → 立刻切换为编辑浮层（不含新增表单）
    openNode(editor, "world:time_of_day");
    assert.equal(popover.hidden, false);
    assert.equal(popover.getAttribute("data-popover-mode"), "edit");
    assert.ok(oneByClass(popover, "vc-rename-input"));
    assert.equal(allByClass(popover, "vc-add-name").length, 0);
  });

  it("真实指针点击节点（pointerdown → pointerup 无位移）直接弹出编辑浮层，且重复点击已选节点同样弹出", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");
    const card = byAttr(editor.root, "data-node-id", "world:weather");

    // 仅派发 pointerdown → pointerup（模拟浏览器点击节点后 DOM 重建、不依赖后续 click）
    fire(card, "pointerdown", { button: 0, clientX: 20, clientY: 20, target: card });
    fire(stage, "pointerup", { clientX: 20, clientY: 20 });
    assert.equal(model.getSelection(), "world:weather");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, false);
    assert.equal(popover.getAttribute("data-popover-mode"), "edit");

    // 关闭后再点同一已选节点（selectedId 未变化）依然可靠弹出
    oneByClass(editor.root, "vc-popover-close").onclick?.();
    assert.equal(popover.hidden, true);
    const sameCard = byAttr(editor.root, "data-node-id", "world:weather");
    fire(sameCard, "pointerdown", { button: 0, clientX: 20, clientY: 20, target: sameCard });
    fire(stage, "pointerup", { clientX: 20, clientY: 20 });
    assert.equal(popover.hidden, false);
    assert.equal(popover.getAttribute("data-popover-mode"), "edit");
  });

  it("× / Esc / 空白点击都收起浮层（选中态保留）", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");

    openNode(editor, "world:weather");
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    oneByClass(editor.root, "vc-popover-close").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);
    assert.equal(model.getSelection(), "world:weather");

    openNode(editor, "world:time_of_day");
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    fire(stage, "keydown", { key: "Escape" });
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);

    openNode(editor, "world:weather");
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    fire(stage, "pointerdown", {}); // 空白处按下
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);
  });

  it("拖动节点（有位移）不展开浮层，纯点击才展开", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");
    const card = byAttr(editor.root, "data-node-id", "world:weather");

    fire(card, "pointerdown", { button: 0, clientX: 10, clientY: 10, target: card });
    fire(stage, "pointermove", { clientX: 70, clientY: 50 });
    fire(stage, "pointerup", { clientX: 70, clientY: 50 });
    card.onclick?.();

    // 拖拽收尾的 click 被吞掉：节点已位移、浮层未展开、选中未变
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);
    assert.ok((model.getNode("world:weather")?.dx ?? 0) > 0);
    assert.equal(model.getSelection(), "world:");

    // 下一次纯点击照常展开
    byAttr(editor.root, "data-node-id", "world:weather").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    assert.equal(model.getSelection(), "world:weather");
  });

  it("浮层内点击不触发平移、不收起浮层", () => {
    const { editor } = mountEditor();
    openNode(editor, "world:weather");
    const popover = oneByClass(editor.root, "vc-popover");
    const stage = oneByClass(editor.root, "vc-stage");
    // 事件目标是浮层内的输入框
    fire(stage, "pointerdown", { target: oneByClass(popover, "vc-rename-input") });
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
  });

  it("切换视图收起浮层，且浮层定位随节点几何实时贴合", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, false);
    // 无舞台尺寸时：默认贴节点右侧 + 14 间距
    const node = model.getNode("world:weather");
    assert.ok(node);
    const vp = model.getViewport();
    assert.equal(popover.style.left, `${Math.round(node.x * vp.zoom + vp.panX + node.width * vp.zoom + 14)}px`);
    assert.equal(popover.style.top, `${Math.round(node.y * vp.zoom + vp.panY)}px`);

    // 缩放后定位跟随（只变视口层，不重建节点）
    oneByClass(editor.root, "vc-zoom-in").onclick?.();
    const zoomed = model.getViewport();
    assert.equal(popover.style.top, `${Math.round(node.y * zoomed.zoom + zoomed.panY)}px`);

    segmentedButton(editor.root, "角色模板").onclick?.();
    assert.equal(popover.hidden, true);
  });
});

describe("变量结构画布编辑器：浮层编辑", () => {
  it("重命名节点：输入框 + Enter / 按钮提交，浮层跟随新节点", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");

    const input = oneByClass(editor.root, "vc-rename-input");
    assert.equal(input.value, "weather");
    input.value = "forecast";
    input.onkeydown?.({ key: "Enter", preventDefault: () => {} });

    assert.equal(model.getTemplate().world.children.forecast, "string");
    assert.equal(model.getTemplate().world.children.weather, undefined);
    assert.deepEqual(model.getVarsTagsPayload().world.children.forecast, { tags: [{ name: "sunny", level: 1 }] });
    assert.equal(model.getSelection(), "world:forecast");
    // 浮层已跟随到新节点
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    assert.equal(oneByClass(editor.root, "vc-rename-input").value, "forecast");
    byAttr(editor.root, "data-node-id", "world:forecast");
  });

  it("重命名失败在原位报错（重名 / 空名）", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");
    const input = oneByClass(editor.root, "vc-rename-input");
    input.value = "flags";
    oneByClass(editor.root, "vc-rename-submit").onclick?.();
    const errorRow = oneByClass(editor.root, "vc-pop-error");
    assert.equal(errorRow.hidden, false);
    assert.ok(errorRow.textContent.includes("已存在"));
    assert.equal(model.getTemplate().world.children.weather, "string");
  });

  it("字典限定键名：胶囊增删实时落模板", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:registry");

    assert.equal(allByClass(editor.root, "vc-map-key-chip").length, 2);
    const keysInput = oneByClass(editor.root, "vc-map-key-input");
    keysInput.value = "ATK, DEF";
    oneByClass(editor.root, "vc-map-key-add").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.registry, {
      map: { type: "Ally", keys: ["HP", "MP", "ATK", "DEF"] },
    });
    assert.equal(allByClass(editor.root, "vc-map-key-chip").length, 4);

    // 第一个胶囊的 × 移除
    allByClass(editor.root, "vc-map-key-remove")[0]?.onclick?.();
    assert.deepEqual(model.getNode("character:registry")?.mapKeys, ["MP", "ATK", "DEF"]);

    // 清空 = 转开放动态键
    for (let index = 0; index < 3; index++) {
      allByClass(editor.root, "vc-map-key-remove")[0]?.onclick?.();
    }
    assert.equal(model.getNode("character:registry")?.mapKeys, null);
    assert.deepEqual(model.getTemplate().character.children.registry, { map: { type: "Ally" } });
  });

  it("破坏性改型先弹原位确认：取消不动数据，确认才修改", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:stats");

    const kindSelect = oneByClass(editor.root, "vc-type-kind");
    assert.equal(kindSelect.value, "struct");
    kindSelect.value = "string";
    oneByClass(editor.root, "vc-type-apply").onclick?.();

    const confirm = oneByClass(editor.root, "vc-type-confirm");
    assert.equal(confirm.hidden, false);
    assert.ok(oneByClass(confirm, "vc-type-confirm-text").textContent.includes("3 个子节点"));
    assert.ok(oneByClass(confirm, "vc-type-confirm-text").textContent.includes("下级 TAG 附加"));
    // 未确认 = 数据不动
    assert.deepEqual(model.getTemplate().character.children.stats, {
      children: { hp: "number", base: "number", title: "string" },
    });
    assert.equal(model.isDirty(), false);

    // 取消：面板收起、数据仍不动
    oneByClass(editor.root, "vc-type-confirm-no").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-type-confirm").hidden, true);
    assert.equal(model.getTemplate().character.children.stats.children.hp, "number");
    assert.equal(model.isDirty(), false);

    // 再次应用 → 确认清空并修改
    oneByClass(editor.root, "vc-type-apply").onclick?.();
    assert.equal(oneByClass(editor.root, "vc-type-confirm").hidden, false);
    oneByClass(editor.root, "vc-type-confirm-yes").onclick?.();
    assert.equal(model.getTemplate().character.children.stats, "string");
    assert.equal(model.isDirty(), true);
    assert.equal(model.getVarsTagsPayload().character.children?.stats, undefined);
    assert.ok(byAttr(editor.root, "data-node-id", "character:stats").classList.contains("vc-node--string"));
    assert.equal(oneByClass(editor.root, "vc-type-confirm").hidden, true);
  });

  it("无破坏性内容直接改型，并联动元素类型下拉", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:titles");

    const kindSelect = oneByClass(editor.root, "vc-type-kind");
    const elemSelect = oneByClass(editor.root, "vc-type-elem");
    assert.equal(kindSelect.value, "array"); // 扁平列表也归数组
    assert.equal(elemSelect.value, "string");
    assert.equal(elemSelect.hidden, false);

    // 切到字典：元素候选项收敛为 引用类型 / 内联结构
    kindSelect.value = "map";
    kindSelect.onchange?.({});
    assert.equal(elemSelect.children.length, 2);
    assert.equal(elemSelect.hidden, false);

    // 切到数值：元素类型隐藏，直接应用
    kindSelect.value = "number";
    kindSelect.onchange?.({});
    assert.equal(elemSelect.hidden, true);
    oneByClass(editor.root, "vc-type-apply").onclick?.();
    assert.equal(model.getTemplate().world.children.titles, "number");
    assert.equal(oneByClass(editor.root, "vc-type-confirm").hidden, true);
  });

  it("添加子节点：统一类型联动 + 字典初始键名", () => {
    const { model, editor } = mountEditor();
    openAdd(editor, "world:");

    // 字符串末端
    const nameInput = oneByClass(editor.root, "vc-add-name");
    const kindSelect = oneByClass(editor.root, "vc-add-kind");
    nameInput.value = "mood";
    kindSelect.value = "string";
    oneByClass(editor.root, "vc-add-submit").onclick?.();
    assert.equal(model.getTemplate().world.children.mood, "string");
    assert.ok(byAttr(editor.root, "data-node-id", "world:mood").classList.contains("is-selected"));

    // 字典 + 初始键名（浮层跟随新节点切编辑态，回根节点点 + 继续新增）
    openAdd(editor, "world:");
    const mapName = oneByClass(editor.root, "vc-add-name");
    const mapKind = oneByClass(editor.root, "vc-add-kind");
    const mapElem = oneByClass(editor.root, "vc-add-elem");
    mapName.value = "attrs";
    mapKind.value = "map";
    mapKind.onchange?.({});
    mapElem.value = "type";
    oneByClass(editor.root, "vc-add-map-keys").value = "HP, MP";
    oneByClass(editor.root, "vc-add-submit").onclick?.();
    assert.deepEqual(model.getTemplate().world.children.attrs, { map: { type: "Ally", keys: ["HP", "MP"] } });

    // 空名 / 重名原位报错
    openAdd(editor, "world:");
    oneByClass(editor.root, "vc-add-name").value = "   ";
    oneByClass(editor.root, "vc-add-submit").onclick?.();
    const errorRow = allByClass(editor.root, "vc-pop-error").find((row) => row.hidden === false);
    assert.ok(errorRow, "缺原位错误行");
    assert.ok(errorRow.textContent.includes("变量名不能为空"));
  });

  it("TAG 附加行内增删并实时刷新卡片胶囊", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");

    const cardBefore = byAttr(editor.root, "data-node-id", "world:weather");
    assert.equal(allByClass(cardBefore, "vc-node-tag").length, 1);

    const tagName = oneByClass(editor.root, "vc-tag-name");
    const tagLevel = oneByClass(editor.root, "vc-tag-level");
    tagName.value = "rainy";
    tagLevel.value = "2";
    oneByClass(editor.root, "vc-tag-submit").onclick?.();

    assert.deepEqual(model.getVarsTagsPayload().world.children.weather.tags, [
      { name: "sunny", level: 1 },
      { name: "rainy", level: 2 },
    ]);
    const cardAfter = byAttr(editor.root, "data-node-id", "world:weather");
    assert.equal(allByClass(cardAfter, "vc-node-tag").length, 2);
    assert.ok(walk(cardAfter).some((node) => node.textContent === "rainy"));

    // 删除第一个条目（浮层内 × 钮）
    const removeButtons = allByClass(editor.root, "vc-tag-remove");
    assert.equal(removeButtons.length, 2);
    removeButtons[0]?.onclick?.();
    assert.deepEqual(model.getVarsTagsPayload().world.children.weather.tags, [{ name: "rainy", level: 2 }]);
    assert.equal(allByClass(byAttr(editor.root, "data-node-id", "world:weather"), "vc-node-tag").length, 1);
  });

  it("字典节点同样支持 {tags, map} 整型挂载与 legacy 只读提示", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:registry");
    const tagName = oneByClass(editor.root, "vc-tag-name");
    tagName.value = "attr";
    oneByClass(editor.root, "vc-tag-submit").onclick?.();
    assert.deepEqual(model.getVarsTagsPayload().character.children.registry, {
      map: "Ally",
      tags: [{ name: "attr", level: 1 }],
    });

    // legacy children 旧形态：只读提示，不出现添加行
    const legacy = createVarCanvasModel({
      template: templateFixture(),
      varsTags: { world: {}, character: { children: { registry: { children: { HP: { tags: [{ name: "old", level: 1 }] } } } } } },
      framework: FRAMEWORK,
    });
    legacy.setView("character");
    const mounted = mountEditor({ model: legacy });
    openNode(mounted.editor, "character:registry");
    assert.equal(allByClass(mounted.editor.root, "vc-tag-submit").length, 0);
    assert.ok(allByClass(mounted.editor.root, "vc-pop-note").some((node) => node.textContent.includes("旧形态")));
  });

  it("末端公式编辑与只读 scan 保护", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:stats.base");
    const modeSelect = oneByClass(editor.root, "vc-formula-mode");
    modeSelect.value = "expr";
    modeSelect.onchange?.({});
    oneByClass(editor.root, "vc-formula-expr").value = "1 + 1";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.stats.children.base, {
      valueType: "number",
      formula: { expr: "1 + 1", binds: {} },
    });

    // 含 scan 绑定的公式只读提示
    const scanned = createVarCanvasModel({
      template: {
        world: {},
        character: { children: { hp: { valueType: "number", formula: { expr: "x", binds: { x: { scan: { pattern: "a" } } } } } } },
        types: {},
      },
      varsTags: {},
      framework: {},
    });
    scanned.setView("character");
    const mounted = mountEditor({ model: scanned });
    openNode(mounted.editor, "character:hp");
    assert.ok(allByClass(mounted.editor.root, "vc-pop-note").some((node) => node.textContent.includes("扫描绑定")));
  });

  it("get_buffs 公式面板：number 末端填写 base / sources / pattern / target 应用保存，已有公式可改可清空", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:stats.base");

    // number 末端模式候选 = 无 / expr / get_buffs
    const modeSelect = oneByClass(editor.root, "vc-formula-mode");
    assert.deepEqual(
      modeSelect.children.map((option) => option.value),
      ["none", "expr", "get_buffs"],
    );
    const buffsPanel = oneByClass(editor.root, "vc-pop-formula-buffs");
    assert.equal(buffsPanel.hidden, true);

    modeSelect.value = "get_buffs";
    modeSelect.onchange?.({});
    assert.equal(buffsPanel.hidden, false);
    const baseInput = oneByClass(editor.root, "vc-formula-buffs-base");
    assert.equal(baseInput.value, "origin"); // 无现有公式时的默认基础值
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-pattern").value, "buff");
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-target").value, "");

    baseInput.value = "stats.base";
    oneByClass(editor.root, "vc-formula-buffs-sources").value = "stats.title";
    oneByClass(editor.root, "vc-formula-buffs-pattern").value = "buff";
    oneByClass(editor.root, "vc-formula-buffs-target").value = "HP";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();

    assert.deepEqual(model.getTemplate().character.children.stats.children.base, {
      valueType: "number",
      formula: { op: "get_buffs", base: "stats.base", sources: ["stats.title"], pattern: "buff", target: "HP" },
    });

    // 再次打开已有 get_buffs：字段回填，清空 target = 省略 target
    openNode(editor, "character:stats.base");
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-base").value, "stats.base");
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-sources").value, "stats.title");
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-pattern").value, "buff");
    assert.equal(oneByClass(editor.root, "vc-formula-buffs-target").value, "HP");
    oneByClass(editor.root, "vc-formula-buffs-target").value = "";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.stats.children.base.formula, {
      op: "get_buffs",
      base: "stats.base",
      sources: ["stats.title"],
      pattern: "buff",
    });

    // 结构化来源行（JSON 对象）= 原样保留 group 等配置
    openNode(editor, "character:stats.base");
    oneByClass(editor.root, "vc-formula-buffs-sources").value = '{"path":"stats.title","group":"buff"}';
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.stats.children.base.formula, {
      op: "get_buffs",
      base: "stats.base",
      sources: [{ path: "stats.title", group: "buff" }],
      pattern: "buff",
    });

    // 空 sources 原位报错，模板不变
    const before = JSON.stringify(model.getTemplate());
    openNode(editor, "character:stats.base");
    oneByClass(editor.root, "vc-formula-buffs-sources").value = "   ";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    const errorRow = allByClass(editor.root, "vc-pop-error").find((row) => row.hidden === false);
    assert.ok(errorRow, "缺原位错误行");
    assert.ok(errorRow.textContent.includes("sources 须为非空数组"));
    assert.equal(JSON.stringify(model.getTemplate()), before);

    // 选「无」清空
    openNode(editor, "character:stats.base");
    const resetMode = oneByClass(editor.root, "vc-formula-mode");
    resetMode.value = "none";
    resetMode.onchange?.({});
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.stats.children.base, { valueType: "number" });
  });

  it("string_list 末端公式模式候选只有「无 / union」", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:traits");
    assert.deepEqual(
      oneByClass(editor.root, "vc-formula-mode").children.map((option) => option.value),
      ["none", "union"],
    );
  });

  it("string 末端候选「无 / expr / dice_sum」、boolean 候选「无 / expr」，可配置表达式与 binds 保存", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:alive");
    let modeSelect = oneByClass(editor.root, "vc-formula-mode");
    assert.deepEqual(
      modeSelect.children.map((option) => option.value),
      ["none", "expr"],
    );
    modeSelect.value = "expr";
    modeSelect.onchange?.({});
    oneByClass(editor.root, "vc-formula-expr").value = "stats.hp > 0";
    oneByClass(editor.root, "vc-formula-binds").value = "hp=stats.hp";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().character.children.alive, {
      valueType: "boolean",
      formula: { expr: "stats.hp > 0", binds: { hp: "stats.hp" } },
    });

    model.setView("world");
    openNode(editor, "world:weather");
    modeSelect = oneByClass(editor.root, "vc-formula-mode");
    assert.deepEqual(
      modeSelect.children.map((option) => option.value),
      ["none", "expr", "dice_sum"],
    );
    modeSelect.value = "expr";
    modeSelect.onchange?.({});
    oneByClass(editor.root, "vc-formula-expr").value = "'晴天'";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().world.children.weather, {
      valueType: "string",
      formula: { expr: "'晴天'", binds: {} },
    });
  });

  it("dice_sum 公式面板：string 末端填写全部字段保存、重开回填、清空 filter_value 与取消 include_unscoped", () => {
    const { model, editor } = mountEditor();
    model.setView("types");
    openNode(editor, "types:Ally:name");

    const modeSelect = oneByClass(editor.root, "vc-formula-mode");
    assert.deepEqual(
      modeSelect.children.map((option) => option.value),
      ["none", "expr", "dice_sum"],
    );
    const dicePanel = oneByClass(editor.root, "vc-pop-formula-dice-sum");
    assert.equal(dicePanel.hidden, true);

    modeSelect.value = "dice_sum";
    modeSelect.onchange?.({});
    assert.equal(dicePanel.hidden, false);
    assert.equal(oneByClass(editor.root, "vc-formula-dice-include-unscoped").checked, true);

    oneByClass(editor.root, "vc-formula-dice-paths").value = "equipment[*]\nstatuses[*]";
    oneByClass(editor.root, "vc-formula-dice-field").value = "bonus_dice";
    oneByClass(editor.root, "vc-formula-dice-ability-field").value = "applies_to";
    oneByClass(editor.root, "vc-formula-dice-abilities").value = "melee_attack, melee_attack, ranged_attack";
    oneByClass(editor.root, "vc-formula-dice-filter-field").value = "element";
    oneByClass(editor.root, "vc-formula-dice-filter-value").value = "fire";
    oneByClass(editor.root, "vc-formula-dice-include-unscoped").checked = false;
    oneByClass(editor.root, "vc-formula-submit").onclick?.();

    assert.deepEqual(model.getTemplate().types.Ally.children.name, {
      valueType: "string",
      formula: {
        op: "dice_sum",
        paths: ["equipment[*]", "statuses[*]"],
        dice_field: "bonus_dice",
        ability_field: "applies_to",
        abilities: ["melee_attack", "ranged_attack"],
        filter_field: "element",
        filter_value: "fire",
        include_unscoped: false,
      },
    });

    // 再次打开已有 dice_sum：字段完整回填，清空 filter_value = 省略 filter_value（自动取字典键名）
    openNode(editor, "types:Ally:name");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-paths").value, "equipment[*]\nstatuses[*]");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-field").value, "bonus_dice");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-ability-field").value, "applies_to");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-abilities").value, "melee_attack, ranged_attack");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-filter-field").value, "element");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-filter-value").value, "fire");
    assert.equal(oneByClass(editor.root, "vc-formula-dice-include-unscoped").checked, false);

    oneByClass(editor.root, "vc-formula-dice-filter-value").value = "";
    oneByClass(editor.root, "vc-formula-dice-include-unscoped").checked = true;
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    assert.deepEqual(model.getTemplate().types.Ally.children.name.formula, {
      op: "dice_sum",
      paths: ["equipment[*]", "statuses[*]"],
      dice_field: "bonus_dice",
      ability_field: "applies_to",
      abilities: ["melee_attack", "ranged_attack"],
      filter_field: "element",
    });

    // 空 paths 原位报错，模板不变
    const before = JSON.stringify(model.getTemplate());
    openNode(editor, "types:Ally:name");
    oneByClass(editor.root, "vc-formula-dice-paths").value = "   ";
    oneByClass(editor.root, "vc-formula-submit").onclick?.();
    const errorRow = allByClass(editor.root, "vc-pop-error").find((row) => row.hidden === false);
    assert.ok(errorRow, "缺原位错误行");
    assert.ok(errorRow.textContent.includes("paths 须为非空数组"));
    assert.equal(JSON.stringify(model.getTemplate()), before);
  });

  it("其他列表末端（number_list / tag_list）公式模式候选只有「无」", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    openNode(editor, "character:marks");
    assert.deepEqual(
      oneByClass(editor.root, "vc-formula-mode").children.map((option) => option.value),
      ["none"],
    );
    model.setView("world");
    openNode(editor, "world:nums");
    assert.deepEqual(
      oneByClass(editor.root, "vc-formula-mode").children.map((option) => option.value),
      ["none"],
    );
  });

  it("类型视图根点 + 给新建类型入口，类型节点给跳转按钮", () => {
    const { model, editor } = mountEditor();
    model.setView("types");
    openAdd(editor, "types:");
    const typeName = oneByClass(editor.root, "vc-newtype-name");
    assert.ok(typeName.focusCalls >= 1);
    typeName.value = "Skill";
    oneByClass(editor.root, "vc-newtype-submit").onclick?.();
    byAttr(editor.root, "data-node-id", "types:Skill");

    // 引用类型数组 → 跳转到类型
    model.setView("character");
    openNode(editor, "character:allies");
    const jump = oneByClass(editor.root, "vc-jump-type");
    assert.ok(walk(jump).some((node) => node.textContent.includes("Ally")));
    jump.onclick?.();
    assert.equal(model.getView(), "types");
    assert.equal(model.getSelection(), "types:Ally");
  });

  it("删除节点按钮移除声明并联动清理 TAG", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");
    oneByClass(editor.root, "vc-delete").onclick?.();
    assert.equal(model.getTemplate().world.children.weather, undefined);
    assert.equal(model.getVarsTagsPayload().world?.children?.weather, undefined);
    // 浮层关闭，选中回到父节点
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, true);
    assert.equal(model.getSelection(), "world:");
  });
});

describe("变量结构画布编辑器：保存", () => {
  it("成功回调清脏态并给成功提示", async () => {
    let saved = 0;
    const { model, editor } = mountEditor({
      onSave: async () => {
        saved += 1;
        return { ok: true, note: "变量模板与 TAG 附加已保存" };
      },
    });
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(model.isDirty(), true);
    assert.equal(oneByClass(editor.root, "vc-dirty").hidden, false);

    oneByClass(editor.root, "vc-save").onclick?.();
    await tick();

    assert.equal(saved, 1);
    assert.equal(model.isDirty(), false);
    assert.equal(oneByClass(editor.root, "vc-dirty").hidden, true);
    assert.equal(oneByClass(editor.root, "vc-save").disabled, true);
    const feedback = oneByClass(editor.root, "vc-feedback");
    assert.equal(feedback.hidden, false);
    assert.ok(feedback.classList.contains("is-success"));
    assert.ok(walk(feedback).some((node) => node.textContent === "变量模板与 TAG 附加已保存"));
  });

  it("保存按钮干净态禁用，点保存不触发回调；修改后可用", async () => {
    let saved = 0;
    const { model, editor } = mountEditor({
      onSave: async () => {
        saved += 1;
        return { ok: true };
      },
    });
    assert.equal(oneByClass(editor.root, "vc-save").disabled, true);

    oneByClass(editor.root, "vc-save").onclick?.();
    await tick();
    assert.equal(saved, 0);

    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(oneByClass(editor.root, "vc-save").disabled, false);

    oneByClass(editor.root, "vc-save").onclick?.();
    await tick();
    assert.equal(saved, 1);
    assert.equal(oneByClass(editor.root, "vc-save").disabled, true);
  });

  it("409 冲突给出一键重新加载", async () => {
    let reloaded = 0;
    const { model, editor } = mountEditor({
      onSave: async () => ({
        ok: false,
        conflict: true,
        error: "保存失败：会话状态已前进（409）。",
        onReload: () => {
          reloaded += 1;
        },
      }),
    });
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });

    oneByClass(editor.root, "vc-save").onclick?.();
    await tick();

    const feedback = oneByClass(editor.root, "vc-feedback");
    assert.equal(feedback.hidden, false);
    assert.ok(feedback.classList.contains("is-error"));
    assert.ok(walk(feedback).some((node) => node.textContent === "保存失败：会话状态已前进（409）。"));
    // 保存失败保留未保存态：按钮仍可用
    assert.equal(model.isDirty(), true);
    assert.equal(oneByClass(editor.root, "vc-save").disabled, false);

    const label = walk(feedback).find((node) => node.classList.contains("of-btn__label") && node.textContent === "重新加载");
    assert.ok(label, "缺「重新加载」动作钮");
    label.parent?.onclick?.();
    assert.equal(reloaded, 1);
  });

  it("保存抛 409 错误同样给重新加载，普通错误只落文案", async () => {
    let reloaded = 0;
    const { model, editor } = mountEditor({
      onSave: async () => {
        const error: any = new Error("版本冲突");
        error.code = "REVISION_CONFLICT";
        error.status = 409;
        throw error;
      },
      onReload: () => {
        reloaded += 1;
      },
    });
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });

    oneByClass(editor.root, "vc-save").onclick?.();
    await tick();
    const feedback = oneByClass(editor.root, "vc-feedback");
    const label = walk(feedback).find((node) => node.classList.contains("of-btn__label") && node.textContent === "重新加载");
    assert.ok(label);
    label.parent?.onclick?.();
    assert.equal(reloaded, 1);
  });
});

// ---------------------------------------------------------------------------
// 撤销 / 重做
// ---------------------------------------------------------------------------

describe("变量结构画布模型：撤销 / 重做", () => {
  /** 五步连续修改（新增 / 改名 / TAG / 新增数组 / 容量）后的模型。 */
  function editedModel(): { model: VarCanvasModel; initialTemplate: string; initialTags: string } {
    const model = createModel();
    const initialTemplate = JSON.stringify(model.getTemplate());
    const initialTags = JSON.stringify(model.getVarsTagsPayload());
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    model.renameNode("world:weather", "forecast");
    model.setNodeTags("world:forecast", [{ name: "rainy", level: 2 }]);
    const inbox = model.addChild("world:", { name: "inbox", kind: "array", elementKind: "inline" });
    model.setArrayOptions(inbox, { maxItems: 3, overflow: "reject" });
    return { model, initialTemplate, initialTags };
  }

  it("逐步撤销回到初始点，再逐步重做回最新态", () => {
    const { model, initialTemplate, initialTags } = editedModel();
    assert.equal(model.isDirty(), true);
    assert.equal(model.canUndo(), true);
    assert.equal(model.canRedo(), false);
    const rev = model.buildGraph().historyRev;
    assert.ok(rev > 0);

    // 撤销容量
    assert.equal(model.undo(), true);
    assert.equal(model.getNode("world:inbox")?.arrayMaxItems, null);
    // 撤销新增数组
    assert.equal(model.undo(), true);
    assert.equal(model.getNode("world:inbox"), null);
    // 撤销 TAG
    assert.equal(model.undo(), true);
    assert.deepEqual(model.getVarsTagsPayload().world?.children?.forecast, { tags: [{ name: "sunny", level: 1 }] });
    // 撤销改名
    assert.equal(model.undo(), true);
    assert.equal(model.getTemplate().world.children.weather, "string");
    assert.equal(model.getTemplate().world.children.forecast, undefined);
    // 撤销新增末端：回到初始点，脏态归零
    assert.equal(model.undo(), true);
    assert.equal(JSON.stringify(model.getTemplate()), initialTemplate);
    assert.equal(JSON.stringify(model.getVarsTagsPayload()), initialTags);
    assert.equal(model.isDirty(), false);
    assert.equal(model.canUndo(), false);
    assert.equal(model.undo(), false);
    assert.ok(model.buildGraph().historyRev > rev);

    // 逐步重做回最新态
    for (let step = 0; step < 5; step++) assert.equal(model.redo(), true);
    assert.equal(model.canRedo(), false);
    assert.equal(model.redo(), false);
    assert.equal(model.isDirty(), true);
    assert.equal(model.getNode("world:inbox")?.arrayMaxItems, 3);
    assert.deepEqual(model.getNode("world:forecast")?.tags, [{ name: "rainy", level: 2 }]);
  });

  it("失败操作原子回滚、不入历史栈", () => {
    const model = createModel();
    assert.throws(() => model.renameNode("world:weather", "flags"), /已存在/);
    assert.throws(() => model.addChild("world:weather", { name: "x", kind: "terminal", valueType: "string" }), /不支持新增/);
    assert.equal(model.isDirty(), false);
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), false);
    assert.equal(model.getTemplate().world.children.weather, "string");
    assert.equal(model.getTemplate().world.children.flags, "tag_list");
    assert.deepEqual(model.getVarsTagsPayload().world.children.weather, { tags: [{ name: "sunny", level: 1 }] });

    // 失败后仍可正常编辑并入栈
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(model.canUndo(), true);
    assert.equal(model.undo(), true);
    assert.equal(model.getTemplate().world.children.mood, undefined);
  });

  it("保存只移动干净点：保存后仍可撤销，离开保存点自动重标脏，重做回干净点", () => {
    const model = createModel();
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    model.addChild("world:", { name: "mood2", kind: "terminal", valueType: "string" });
    model.markClean();
    assert.equal(model.isDirty(), false);
    assert.equal(model.canUndo(), true);
    assert.equal(model.buildGraph().dirty, false);

    assert.equal(model.undo(), true);
    assert.equal(model.isDirty(), true);
    assert.equal(model.buildGraph().dirty, true);
    assert.equal(model.getTemplate().world.children.mood2, undefined);

    assert.equal(model.redo(), true);
    assert.equal(model.isDirty(), false);
    assert.equal(model.canRedo(), false);

    // 干净点在历史中间时撤销后新编辑：离开保存点即脏，重做分支被截断
    assert.equal(model.undo(), true);
    model.addChild("world:", { name: "mood3", kind: "terminal", valueType: "string" });
    assert.equal(model.canRedo(), false);
    assert.equal(model.isDirty(), true);
    assert.equal(model.getTemplate().world.children.mood3, "string");
  });

  it("历史栈上限 100 步：最旧快照被移出后仍可逐步撤销到底", () => {
    const model = createModel();
    for (let index = 0; index < 105; index++) {
      model.addChild("world:", { name: `n${index}`, kind: "terminal", valueType: "number" });
    }
    let undone = 0;
    while (model.canUndo()) {
      assert.equal(model.undo(), true);
      undone += 1;
    }
    assert.equal(undone, 99);
    assert.equal(model.undo(), false);
  });
});

describe("变量结构画布编辑器：撤销 / 重做工具栏与快捷键", () => {
  it("工具栏按钮随可用性启停，并与快捷键一起驱动模型", () => {
    const { model, editor } = mountEditor();
    assert.equal(oneByClass(editor.root, "vc-undo").disabled, true);
    assert.equal(oneByClass(editor.root, "vc-redo").disabled, true);

    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(oneByClass(editor.root, "vc-undo").disabled, false);
    assert.equal(oneByClass(editor.root, "vc-redo").disabled, true);

    oneByClass(editor.root, "vc-undo").onclick?.();
    assert.equal(model.getTemplate().world.children.mood, undefined);
    assert.equal(oneByClass(editor.root, "vc-undo").disabled, true);
    assert.equal(oneByClass(editor.root, "vc-redo").disabled, false);

    oneByClass(editor.root, "vc-redo").onclick?.();
    assert.equal(model.getTemplate().world.children.mood, "string");
    assert.equal(oneByClass(editor.root, "vc-redo").disabled, true);
  });

  it("Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z（含 Meta）联动；文本输入内不拦截", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");
    const hasMood = () => Object.hasOwn(model.getTemplate().world.children, "mood");
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    assert.equal(hasMood(), true);

    // 文本输入框焦点：不拦截 Ctrl+Z（让给浏览器原生文本撤销）
    let prevented = 0;
    const textInput = fakeEl("input");
    textInput.type = "text";
    fire(stage, "keydown", { key: "z", ctrlKey: true, target: textInput, preventDefault: () => (prevented += 1) });
    const area = fakeEl("textarea");
    fire(stage, "keydown", { key: "z", ctrlKey: true, target: area, preventDefault: () => (prevented += 1) });
    assert.equal(hasMood(), true);
    assert.equal(prevented, 0);

    // 非文本控件（复选框）与画布焦点：拦截并执行
    const checkbox = fakeEl("input");
    checkbox.type = "checkbox";
    let undoPrevented = 0;
    fire(stage, "keydown", {
      key: "z",
      ctrlKey: true,
      target: checkbox,
      preventDefault: () => (undoPrevented += 1),
    });
    assert.equal(hasMood(), false);
    assert.equal(undoPrevented, 1);

    // Ctrl+Y 重做
    fire(stage, "keydown", { key: "y", ctrlKey: true, target: stage });
    assert.equal(hasMood(), true);

    // Ctrl+Z 再撤销，Ctrl+Shift+Z 重做（大写 Z 同样识别）
    fire(stage, "keydown", { key: "z", ctrlKey: true, target: stage });
    assert.equal(hasMood(), false);
    fire(stage, "keydown", { key: "Z", ctrlKey: true, shiftKey: true, target: stage });
    assert.equal(hasMood(), true);

    // Meta+Z 同样撤销（macOS 风格）
    fire(stage, "keydown", { key: "z", metaKey: true, target: stage });
    assert.equal(hasMood(), false);
  });

  it("祖先 hidden 时快捷键不生效，也不阻止默认行为", () => {
    const { model, editor } = mountEditor();
    model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    const wrapper = fakeEl("div");
    wrapper.hidden = true;
    wrapper.appendChild(editor.root);

    let prevented = 0;
    fire(oneByClass(editor.root, "vc-stage"), "keydown", {
      key: "z",
      ctrlKey: true,
      target: oneByClass(editor.root, "vc-stage"),
      preventDefault: () => (prevented += 1),
    });
    assert.equal(model.getTemplate().world.children.mood, "string");
    assert.equal(prevented, 0);
  });

  it("撤销 / 重做后已打开浮层刷新为新值；目标节点消失时安全跟随或收起", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");
    const inbox = model.addChild("world:", { name: "inbox", kind: "array", elementKind: "inline" });
    model.setArrayOptions(inbox, { maxItems: 4, overflow: "ask-choose" });
    openNode(editor, inbox);
    assert.equal(oneByClass(editor.root, "vc-array-max").value, "4");

    fire(stage, "keydown", { key: "z", ctrlKey: true, target: stage });
    assert.equal(oneByClass(editor.root, "vc-array-max").value, "");
    fire(stage, "keydown", { key: "y", ctrlKey: true, target: stage });
    assert.equal(oneByClass(editor.root, "vc-array-max").value, "4");
    assert.equal(oneByClass(editor.root, "vc-array-overflow").value, "ask-choose");

    // 打开新节点浮层后撤销新增：节点消失，浮层安全跟随到当前选中节点（根）
    const mood = model.addChild("world:", { name: "mood", kind: "terminal", valueType: "string" });
    openNode(editor, mood);
    assert.equal(oneByClass(editor.root, "vc-popover").hidden, false);
    fire(stage, "keydown", { key: "z", ctrlKey: true, target: stage });
    assert.equal(model.getNode(mood), null);
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(popover.hidden, false);
    assert.ok(walk(popover).some((node) => node.textContent === "世界变量"));
  });
});

// ---------------------------------------------------------------------------
// 结构化数组分类 / 容量
// ---------------------------------------------------------------------------

/** 数组选项夹具（内联分类数组 / 引用类型数组 / 嵌套数组 / 类型内数组）。 */
function arrayOptionsFixture(): any {
  return {
    world: {
      children: {
        weather: "string",
        bag: { array: { type: "Basket" } },
        inbox: { array: { children: { category: "string", note: "string" } } },
        nested: { array: { children: { entries: { array: { children: { value: "number" } } } } } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        tags: "string_list",
        allies: { array: { type: "Ally" }, required: true },
      },
    },
    types: {
      Basket: {
        children: { category: "string", weight: "number", entries: { array: { children: { value: "number" } } } },
      },
      Ally: { children: { name: "string", power: "number" } },
    },
  };
}

function createArrayOptionsModel(): VarCanvasModel {
  return createVarCanvasModel({ template: arrayOptionsFixture(), varsTags: {}, framework: FRAMEWORK });
}

/** 按 section 标题定位浮层分区（多分区下各自有独立错误行）。 */
function sectionByTitle(root: FakeEl, title: string): FakeEl {
  const hit = allByClass(root, "vc-pop-section").find((section) =>
    walk(section).some((node) => node.classList.contains("vc-pop-title") && node.textContent === title),
  );
  assert.ok(hit, `未找到分区「${title}」`);
  return hit;
}

describe("变量结构画布模型：数组分类容量", () => {
  it("节点投影：required / array* / canEdit* 字段", () => {
    const model = createArrayOptionsModel();
    const world = model.buildGraph();

    const inbox = nodeOf(world, "world:inbox");
    assert.equal(inbox.required, false);
    assert.equal(inbox.arrayCategory, false);
    assert.equal(inbox.arrayMaxItems, null);
    assert.equal(inbox.arrayOverflow, null);
    assert.equal(inbox.canEditArrayOptions, true);
    assert.equal(inbox.canToggleArrayCategory, true);

    const weather = nodeOf(world, "world:weather");
    assert.equal(weather.arrayElementKind, null);
    assert.equal(weather.canEditArrayOptions, false);
    assert.equal(weather.canToggleArrayCategory, false);

    // 内联元素结构内的数组：可配置容量，但不能注册分类（嵌套）
    const nestedEntries = nodeOf(world, "world:nested[*].entries");
    assert.equal(nestedEntries.arrayElementKind, "inline");
    assert.equal(nestedEntries.canEditArrayOptions, true);
    assert.equal(nestedEntries.canToggleArrayCategory, false);

    // 根 / 系统字段不可配置数组选项
    assert.equal(nodeOf(world, "world:time").canEditArrayOptions, false);

    model.setView("character");
    const character = model.buildGraph();
    const allies = nodeOf(character, "character:allies");
    assert.equal(allies.required, true);
    assert.equal(allies.arrayElementKind, "type");
    assert.equal(allies.canToggleArrayCategory, true);

    model.setView("types");
    const types = model.buildGraph();
    assert.equal(nodeOf(types, "types:Basket:entries").canEditArrayOptions, true);
    assert.equal(nodeOf(types, "types:Basket:entries").canToggleArrayCategory, false);
  });

  it("setArrayOptions：分类 + 容量成对落模板；扁平列表 / 嵌套分类拒绝", () => {
    const model = createArrayOptionsModel();
    model.setArrayOptions("world:inbox", { category: true, maxItems: 3, overflow: "ask-oldest" });
    assert.deepEqual(model.getTemplate().world.children.inbox, {
      array: { children: { category: "string", note: "string" } },
      category: true,
      maxItems: 3,
      overflow: "ask-oldest",
    });
    // 引用类型元素结构根同样可注册分类
    model.setArrayOptions("world:bag", { category: true, maxItems: 2, overflow: "force-oldest" });
    assert.equal(model.getTemplate().world.children.bag.category, true);
    assert.equal(model.getTemplate().world.children.bag.maxItems, 2);

    const inbox = model.getNode("world:inbox");
    assert.equal(inbox?.arrayCategory, true);
    assert.equal(inbox?.arrayMaxItems, 3);
    assert.equal(inbox?.arrayOverflow, "ask-oldest");

    // 解除容量限制（成对清空）
    model.setArrayOptions("world:bag", { category: true, maxItems: null, overflow: null });
    assert.equal(Object.hasOwn(model.getTemplate().world.children.bag, "maxItems"), false);
    assert.equal(Object.hasOwn(model.getTemplate().world.children.bag, "overflow"), false);

    assert.throws(() => model.setArrayOptions("world:weather", { maxItems: 2, overflow: "reject" }), /不是可配置/);
    assert.throws(
      () => model.setArrayOptions("world:nested[*].entries", { category: true }),
      /不得嵌套/,
    );
    assert.throws(() => model.setArrayOptions("world:inbox", { maxItems: 2 }), /同时提供或同时清空/);
    // 失败不落盘
    assert.equal(model.getTemplate().world.children.inbox.maxItems, 3);
  });

  it("setArrayOptions：类型内只开放容量（分类明确拒绝）", () => {
    const model = createArrayOptionsModel();
    model.setView("types");
    model.setArrayOptions("types:Basket:entries", { maxItems: 6, overflow: "ask-choose" });
    assert.deepEqual(model.getTemplate().types.Basket.children.entries, {
      array: { children: { value: "number" } },
      maxItems: 6,
      overflow: "ask-choose",
    });
    model.setArrayOptions("types:Basket:entries", { maxItems: null, overflow: null });
    assert.deepEqual(model.getTemplate().types.Basket.children.entries, { array: { children: { value: "number" } } });
    assert.throws(
      () => model.setArrayOptions("types:Basket:entries", { category: true }),
      /分类数组不得声明在类型/,
    );
  });
});

describe("变量结构画布编辑器：数组分类容量浮层", () => {
  it("浮层与卡片都不再提供必要性开关或必填徽记", () => {
    const model = createArrayOptionsModel();
    const { editor } = mountEditor({ model });
    openNode(editor, "world:weather");

    assert.equal(allByClass(editor.root, "vc-required-toggle").length, 0);
    assert.equal(allByClass(editor.root, "vc-required-row").length, 0);
    assert.equal(
      walk(byAttr(editor.root, "data-node-id", "world:weather")).some((node) =>
        node.classList.contains("vc-node-badge--required"),
      ),
      false,
    );
    // 扁平列表没有分类 / 容量分区
    assert.equal(allByClass(editor.root, "vc-array-options").length, 0);
  });

  it("系统节点不提供分类容量分区", () => {
    const { editor } = mountEditor({ model: createArrayOptionsModel() });
    openNode(editor, "world:time");
    assert.equal(allByClass(editor.root, "vc-required-toggle").length, 0);
    assert.equal(allByClass(editor.root, "vc-array-options").length, 0);
  });

  it("分类与容量：勾选 category + 上限 + 溢出策略，应用后写回模板并渲染副行", () => {
    const model = createArrayOptionsModel();
    const { editor } = mountEditor({ model });
    openNode(editor, "world:inbox");

    const popover = oneByClass(editor.root, "vc-popover");
    const categoryBox = oneByClass(popover, "vc-array-category-toggle");
    assert.equal(categoryBox.checked, false);
    categoryBox.checked = true;
    oneByClass(popover, "vc-array-max").value = "4";
    oneByClass(popover, "vc-array-overflow").value = "ask-choose";
    oneByClass(popover, "vc-array-apply").onclick?.();

    assert.deepEqual(model.getTemplate().world.children.inbox, {
      array: { children: { category: "string", note: "string" } },
      category: true,
      maxItems: 4,
      overflow: "ask-choose",
    });
    const card = byAttr(editor.root, "data-node-id", "world:inbox");
    assert.ok(walk(card).some((node) => node.classList.contains("vc-node-key-chip") && node.textContent === "分类"));
    assert.ok(walk(card).some((node) => node.classList.contains("vc-node-key-chip") && node.textContent === "上限 4"));
    assert.ok(
      walk(card).some(
        (node) => node.classList.contains("vc-node-keys-label") && node.textContent === "可选插入·自选淘汰",
      ),
    );
    // 浮层重建后回显新值
    assert.equal(oneByClass(editor.root, "vc-array-category-toggle").checked, true);
    assert.equal(oneByClass(editor.root, "vc-array-max").value, "4");
    assert.equal(oneByClass(editor.root, "vc-array-overflow").value, "ask-choose");
  });

  it("容量溢出策略下拉保留 5 种（含中文标签），逐一应用均写回模板并渲染卡片副行", () => {
    const model = createArrayOptionsModel();
    const { editor } = mountEditor({ model });
    openNode(editor, "world:inbox");

    const labels: Record<string, string> = {
      "force-oldest": "强制插入·淘汰最旧",
      reject: "禁止插入",
      "ask-oldest": "可选插入·淘汰最旧",
      "force-choose": "强制插入·自选淘汰",
      "ask-choose": "可选插入·自选淘汰",
    };
    const select = oneByClass(editor.root, "vc-array-overflow");
    assert.deepEqual(
      Array.from(select.children ?? []).map((node: FakeEl) => node.value),
      ["force-oldest", "reject", "ask-oldest", "force-choose", "ask-choose"],
    );
    assert.deepEqual(
      Array.from(select.children ?? []).map((node: FakeEl) => node.textContent),
      Object.values(labels),
    );
    for (const [policy, label] of Object.entries(labels)) {
      oneByClass(editor.root, "vc-array-max").value = "3";
      oneByClass(editor.root, "vc-array-overflow").value = policy;
      oneByClass(editor.root, "vc-array-apply").onclick?.();
      assert.equal(model.getNode("world:inbox")?.arrayOverflow, policy);
      assert.equal(model.getNode("world:inbox")?.arrayMaxItems, 3);
      const card = byAttr(editor.root, "data-node-id", "world:inbox");
      assert.ok(
        walk(card).some((node) => node.classList.contains("vc-node-keys-label") && node.textContent === label),
        `卡片副行未显示「${policy}」的中文标签`,
      );
    }
  });

  it("容量输入非法时原位报错且不落盘", () => {
    const model = createArrayOptionsModel();
    const { editor } = mountEditor({ model });
    openNode(editor, "world:inbox");

    oneByClass(editor.root, "vc-array-max").value = "0";
    oneByClass(editor.root, "vc-array-apply").onclick?.();

    const presence = sectionByTitle(editor.root, "分类与容量");
    const errorRow = oneByClass(presence, "vc-pop-error");
    assert.equal(errorRow.hidden, false);
    assert.ok(errorRow.textContent.includes("正整数"));
    assert.equal(Object.hasOwn(model.getTemplate().world.children.inbox, "maxItems"), false);
    assert.equal(Object.hasOwn(model.getTemplate().world.children.inbox, "category"), false);
    assert.equal(model.isDirty(), false);
  });

  it("嵌套数组不出现分类勾选（只开放容量）；类型内数组同样不出分类", () => {
    const model = createArrayOptionsModel();
    const { editor } = mountEditor({ model });
    openNode(editor, "world:nested[*].entries");
    assert.equal(allByClass(editor.root, "vc-array-category-toggle").length, 0);
    assert.ok(oneByClass(editor.root, "vc-array-max"));

    model.setView("types");
    openNode(editor, "types:Basket:entries");
    assert.equal(allByClass(editor.root, "vc-array-category-toggle").length, 0);
    oneByClass(editor.root, "vc-array-max").value = "2";
    oneByClass(editor.root, "vc-array-overflow").value = "reject";
    oneByClass(editor.root, "vc-array-apply").onclick?.();
    assert.deepEqual(model.getTemplate().types.Basket.children.entries, {
      array: { children: { value: "number" } },
      maxItems: 2,
      overflow: "reject",
    });
  });
});

// ---------------------------------------------------------------------------
// 1-19 级 / detags / 双侧 TAG 列表（含浮层 DOM）
// ---------------------------------------------------------------------------

describe("变量结构画布：负向 TAG 与等级范围", () => {
  it("setNodeDetags 与 setNodeTags 对称：模型读写、稀疏回剪、元素子字段路径", () => {
    const model = createModel();
    model.setNodeDetags("world:weather", [{ name: "vis", level: 1 }]);
    assert.deepEqual(model.getVarsTagsPayload().world.children.weather, {
      tags: [{ name: "sunny", level: 1 }],
      detags: [{ name: "vis", level: 1 }],
    });
    const weather = nodeOf(model.buildGraph(), "world:weather");
    assert.deepEqual(weather.tags, [{ name: "sunny", level: 1 }]);
    assert.deepEqual(weather.detags, [{ name: "vis", level: 1 }]);

    // 元素子字段细粒度 detags
    model.setView("character");
    model.setNodeDetags("character:relations[*].cid", [{ name: "辨识", level: 19 }]);
    assert.deepEqual(model.getVarsTagsPayload().character.children.relations, {
      array: "*",
      element: { children: { cid: { detags: [{ name: "辨识", level: 19 }] } } },
    });
    assert.equal(model.getNode("character:relations[*].cid")?.canAttachTags, true);

    // 清空 detags 删键且不波及 tags
    model.setView("world");
    model.setNodeDetags("world:weather", []);
    assert.equal(Object.hasOwn(model.getVarsTagsPayload().world.children.weather, "detags"), false);
    assert.deepEqual(model.getVarsTagsPayload().world.children.weather.tags, [{ name: "sunny", level: 1 }]);

    // 20 级拒收
    assert.throws(() => model.setNodeDetags("world:weather", [{ name: "x", level: 20 }]), /1-19/);
  });

  it("浮层：等级候选 1-19、正负两组编辑区与负向卡片标记", () => {
    const { model, editor } = mountEditor();
    openNode(editor, "world:weather");

    const levelSelect = oneByClass(editor.root, "vc-tag-level");
    assert.equal(levelSelect.children.length, 19);
    assert.equal(levelSelect.children[0]?.value, "1");
    assert.equal(levelSelect.children[18]?.value, "19");

    const detagName = oneByClass(editor.root, "vc-detag-name");
    const detagLevel = oneByClass(editor.root, "vc-detag-level");
    assert.equal(detagLevel.children.length, 19);
    detagName.value = "vis";
    detagLevel.value = "19";
    oneByClass(editor.root, "vc-detag-submit").onclick?.();

    assert.deepEqual(model.getVarsTagsPayload().world.children.weather.detags, [{ name: "vis", level: 19 }]);
    const card = byAttr(editor.root, "data-node-id", "world:weather");
    const detagChips = allByClass(card, "vc-node-tag--detag");
    assert.equal(detagChips.length, 1);
    assert.ok(walk(detagChips[0]!).some((node) => node.textContent === "−vis"));

    // 负向条目删除（浮层内第 2 个 × = detags 组）
    const removeButtons = allByClass(editor.root, "vc-tag-remove");
    assert.equal(removeButtons.length, 2);
    removeButtons[1]?.onclick?.();
    assert.equal(Object.hasOwn(model.getVarsTagsPayload().world.children.weather, "detags"), false);
    assert.equal(allByClass(byAttr(editor.root, "data-node-id", "world:weather"), "vc-node-tag--detag").length, 0);
  });

  it("character 根 has_tag 保留保护：不可改名 / 不可改型；attachtags 同口径", () => {
    const model = createModel();
    model.setView("character");
    assert.throws(() => model.renameNode("character:has_tag", "labels"), /不可重命名/);
    assert.throws(() => model.changeNodeType("character:has_tag", { kind: "struct" }), /不可修改类型/);
    assert.throws(() => model.changeNodeType("character:attachtags", { kind: "struct" }), /不可修改类型/);
  });

  it("TAG（内容）/ TAG（对象）末端节点的画布标签区分", () => {
    const model = createModel();
    model.setView("world");
    assert.equal(model.getNode("world:flags")?.typeLabel, "数组<TAG>");
    const content = model.addChild("world:", { name: "content_tags", kind: "array", elementKind: "tag_content" });
    const object = model.addChild("world:", { name: "object_tags", kind: "array", elementKind: "tag_object" });
    assert.equal(model.getNode(content)?.typeLabel, "数组<TAG(内容)>");
    assert.equal(model.getNode(object)?.typeLabel, "数组<TAG(对象)>");
    assert.equal(model.getNode(content)?.arrayElementKind, "tag_content");
    assert.equal(model.getNode(object)?.arrayElementKind, "tag_object");
  });
});

// ---------------------------------------------------------------------------
// 数值末端路由规则（routing）：画布模型 + 浮层交互
// ---------------------------------------------------------------------------

describe("变量结构画布：数值末端路由规则（routing）", () => {
  it("模型：setRouting 读写、撤销重做、inspectTypeChange 反映 hasRouting 与改型/加公式清理", () => {
    const model = createModel();
    model.setView("character");

    model.setRouting("character:stats.hp", [
      { mode: "intercept", direction: "decrease", target: "stats.base", threshold: 0, ratio: 1, priority: 2 },
    ]);
    assert.equal(model.isDirty(), true);
    const hp = nodeOf(model.buildGraph(), "character:stats.hp");
    assert.equal(hp.routing.length, 1);
    assert.ok(hp.routingText.includes("stats.base"));

    // 破坏性预检如实反映数值路由
    const report = model.inspectTypeChange("character:stats.hp");
    assert.equal(report.destructive, true);
    assert.equal(report.hasRouting, true);
    assert.ok(report.summary.includes("数值路由"));

    // 撤销 / 重做生效
    assert.equal(model.undo(), true);
    model.setView("character");
    assert.deepEqual(nodeOf(model.buildGraph(), "character:stats.hp").routing, []);
    assert.equal(model.redo(), true);
    assert.equal(nodeOf(model.buildGraph(), "character:stats.hp").routing.length, 1);

    // 挂上 formula 自动清除 routing
    model.setFormula("character:stats.hp", { expr: "base * 2", binds: { base: "stats.base" } });
    assert.deepEqual(nodeOf(model.buildGraph(), "character:stats.hp").routing, []);

    // 切到非 number 类型自动清除 routing
    model.setRouting("character:stats.base", [
      { mode: "overflow", direction: "increase", target: "stats.hp", threshold: 100, ratio: -0.5 },
    ]);
    assert.equal(nodeOf(model.buildGraph(), "character:stats.base").routing.length, 1);
    model.changeNodeType("character:stats.base", { kind: "terminal", valueType: "string" });
    assert.deepEqual(nodeOf(model.buildGraph(), "character:stats.base").routing, []);

    // 类型视图字段同样支持 setRouting
    model.setView("types");
    model.setRouting("types:Ally:power", [{ mode: "intercept", direction: "both", target: "power_pool", threshold: 0 }]);
    assert.equal(nodeOf(model.buildGraph(), "types:Ally:power").routing.length, 1);
  });

  it("浮层与卡片：可写 number 末端展示数值路由面板并支持增删改与清空", () => {
    const { model, editor } = mountEditor();
    model.setView("character");
    editor.render();

    // 非 number 末端不出数值路由分区
    openNode(editor, "character:stats.title");
    assert.equal(allByClass(editor.root, "vc-routing-add").length, 0);

    // 系统核心末端不出数值路由分区
    openNode(editor, "character:level.current");
    assert.equal(allByClass(editor.root, "vc-routing-add").length, 0);

    // 可写 number 末端出现数值路由分区，支持添加规则并应用
    openNode(editor, "character:stats.hp");
    assert.equal(allByClass(editor.root, "vc-routing-add").length, 1);
    oneByClass(editor.root, "vc-routing-add").onclick?.();

    oneByClass(editor.root, "vc-routing-mode").value = "overflow";
    oneByClass(editor.root, "vc-routing-direction").value = "increase";
    oneByClass(editor.root, "vc-routing-target").value = "stats.base";
    oneByClass(editor.root, "vc-routing-threshold").value = "stats.base";
    oneByClass(editor.root, "vc-routing-ratio").value = "-1";
    oneByClass(editor.root, "vc-routing-priority").value = "3";
    oneByClass(editor.root, "vc-routing-submit").onclick?.();

    assert.deepEqual(model.getTemplate().character.children.stats.children.hp, {
      valueType: "number",
      routing: [{ mode: "overflow", direction: "increase", target: "stats.base", threshold: "stats.base", ratio: -1, priority: 3 }],
    });

    // 卡片上显示路由徽章与简览文本
    const card = byAttr(editor.root, "data-node-id", "character:stats.hp");
    assert.equal(oneByClass(card, "vc-node-badge--routing").textContent, "路由×1");
    assert.ok(oneByClass(card, "vc-node-routing").textContent.includes("stats.base"));

    // 非法自引用报错留在浮层内且不落模板
    oneByClass(editor.root, "vc-routing-target").value = "stats.hp";
    oneByClass(editor.root, "vc-routing-submit").onclick?.();
    const errs = allByClass(editor.root, "vc-pop-error").filter((e) => !e.hidden && e.textContent !== "");
    assert.equal(errs.length, 1);
    assert.match(errs[0]!.textContent, /自身路径/);

    // 清空路由还原简写并移除卡片徽章
    oneByClass(editor.root, "vc-routing-clear").onclick?.();
    assert.equal(model.getTemplate().character.children.stats.children.hp, "number");
    const updatedCard = byAttr(editor.root, "data-node-id", "character:stats.hp");
    assert.equal(allByClass(updatedCard, "vc-node-badge--routing").length, 0);
  });
});

// ---------------------------------------------------------------------------
// 变量卡片「+ Trigger」快捷入口
// ---------------------------------------------------------------------------

describe("变量结构画布：+ Trigger 快捷入口", () => {
  it("仅在提供 onAddTrigger 且节点有有效变量路径时渲染；点击传出 root/path/type", () => {
    const calls: Array<{ root: string; path: string; type: string }> = [];
    const model = createModel();
    const editor = createVarCanvasEditor({
      el: fakeEl,
      model,
      tagNames: [],
      modeHint: "",
      onAddTrigger: (info: { root: string; path: string; type: string }) => calls.push(info),
    });

    const weatherCard = byAttr(editor.root, "data-node-id", "world:weather");
    const weatherTrigger = oneByClass(weatherCard, "vc-node-trigger-add");
    assert.equal(weatherTrigger.textContent, "+ Trigger");
    // + Trigger 独立于右侧圆形锚点容器，不遮挡卡片类型徽章与端口
    const ports = allByClass(weatherCard, "vc-node-ports");
    for (const port of ports) {
      assert.equal(allByClass(port, "vc-node-trigger-add").length, 0);
    }
    weatherTrigger.onclick?.({ stopPropagation: () => {} });
    assert.deepEqual(calls, [{ root: "world", path: "world.weather", type: "string" }]);

    // 点击节点展开浮层，头部也提供 + Trigger 快捷入口
    weatherCard.onclick?.({ stopPropagation: () => {} });
    const popTrigger = oneByClass(editor.root, "vc-popover-trigger-add");
    popTrigger.onclick?.();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.at(-1), { root: "world", path: "world.weather", type: "string" });

    model.setView("character");
    editor.render();
    const hpCard = byAttr(editor.root, "data-node-id", "character:stats.hp");
    oneByClass(hpCard, "vc-node-trigger-add").onclick?.({ stopPropagation: () => {} });
    assert.deepEqual(calls.at(-1), { root: "character", path: "character.stats.hp", type: "number" });

    // 根节点路径为空：不渲染
    const rootCard = byAttr(editor.root, "data-node-id", "character:");
    assert.equal(allByClass(rootCard, "vc-node-trigger-add").length, 0);

    // 类型库视图不渲染
    model.setView("types");
    editor.render();
    const typeCard = byAttr(editor.root, "data-node-id", "types:Ally");
    assert.equal(allByClass(typeCard, "vc-node-trigger-add").length, 0);

    // 未注入 onAddTrigger 时不渲染
    const plain = createVarCanvasEditor({ el: fakeEl, model: createModel(), tagNames: [], modeHint: "" });
    assert.equal(allByClass(plain.root, "vc-node-trigger-add").length, 0);
  });
});

// ---------------------------------------------------------------------------
// 数值路由作用域提示与快捷入口（types 提示 + onAddRoute）
// ---------------------------------------------------------------------------

describe("变量结构画布：types 静态路由提示与 onAddRoute 快捷入口", () => {
  it("types 视图静态路由区渲染作用域提示条，world/character 视图不渲染", () => {
    const model = createModel();
    const editor = createVarCanvasEditor({
      el: fakeEl,
      model,
      tagNames: [],
      modeHint: "",
    });

    // character 视图可写 number 末端无 types 提示条
    model.setView("character");
    editor.render();
    byAttr(editor.root, "data-node-id", "character:stats.hp").onclick?.({ stopPropagation: () => {} });
    assert.equal(allByClass(editor.root, "vc-routing-scope-hint").length, 0);

    // types 视图可写 number 末端渲染清晰提示条
    model.setView("types");
    editor.render();
    byAttr(editor.root, "data-node-id", "types:Ally:power").onclick?.({ stopPropagation: () => {} });
    const hint = oneByClass(editor.root, "vc-routing-scope-hint");
    assert.ok(hint.textContent.includes("类型内静态路由仅适用于同类型内部字段"));
    assert.ok(hint.textContent.includes("数值路由"));
  });

  it("提供 onAddRoute 时，routes 系统节点与封闭键表字典节点（如 resources）提供快捷预填入口", () => {
    const calls: Array<{ routeId?: string; source?: string; target?: string }> = [];
    const model = createVarCanvasModel({
      template: {
        world: {
          children: {
            routes: { map: { children: { source: "string", target: "string" } } },
          },
        },
        character: {
          children: {
            attachtags: "string_list",
            resources: {
              map: {
                keys: ["HP", "SHIELD"],
                children: { current: "number", max: "number" },
              },
            },
          },
        },
        types: {
          Ally: { children: { name: "string", power: "number" } },
        },
      },
      varsTags: {},
      framework: FRAMEWORK,
    });

    const editor = createVarCanvasEditor({
      el: fakeEl,
      model,
      tagNames: [],
      modeHint: "",
      onAddRoute: (info) => calls.push(info),
    });

    // world 视图 routes 节点显示「管理通用路由」
    byAttr(editor.root, "data-node-id", "world:routes").onclick?.({ stopPropagation: () => {} });
    const worldRouteBtn = oneByClass(editor.root, "vc-popover-route-add");
    assert.equal(oneByClass(worldRouteBtn, "of-btn__label").textContent, "管理通用路由");
    worldRouteBtn.onclick?.();
    assert.deepEqual(calls.at(-1), {});

    // character 视图 resources 封闭字典显示「+ 通用路由」，点击预填 HP -> SHIELD
    model.setView("character");
    editor.render();
    byAttr(editor.root, "data-node-id", "character:resources").onclick?.({ stopPropagation: () => {} });
    const mapRouteBtn = oneByClass(editor.root, "vc-popover-route-add");
    assert.equal(oneByClass(mapRouteBtn, "of-btn__label").textContent, "+ 通用路由");
    mapRouteBtn.onclick?.();
    assert.deepEqual(calls.at(-1), {
      routeId: "hp_to_shield",
      source: "resources.HP.current",
      target: "resources.SHIELD.current",
    });

    // 普通标量节点与 types 视图不显示
    byAttr(editor.root, "data-node-id", "character:attachtags").onclick?.({ stopPropagation: () => {} });
    assert.equal(allByClass(editor.root, "vc-popover-route-add").length, 0);

    model.setView("types");
    editor.render();
    byAttr(editor.root, "data-node-id", "types:Ally").onclick?.({ stopPropagation: () => {} });
    assert.equal(allByClass(editor.root, "vc-popover-route-add").length, 0);
  });
});

// ---------------------------------------------------------------------------
// 全层级递归分区多列矩阵布局
// ---------------------------------------------------------------------------

describe("变量结构画布：全层级递归分区多列矩阵布局", () => {
  function assertNoRectOverlap(graph: CanvasGraph, label: string): void {
    for (let i = 0; i < graph.nodes.length; i++) {
      const a = graph.nodes[i]!;
      for (let j = i + 1; j < graph.nodes.length; j++) {
        const b = graph.nodes[j]!;
        const separated =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        assert.ok(separated, `${label} 卡片二维重叠：${a.id} 与 ${b.id}`);
      }
    }
  }

  function assertGroupInvariants(graph: CanvasGraph, label: string): void {
    const groupById = new Map(graph.groups.map((g) => [g.id, g]));
    // groups 按 depth 升序排列（外层底板在下、内层底板在上）
    for (let i = 1; i < graph.groups.length; i++) {
      assert.ok(
        graph.groups[i - 1]!.depth <= graph.groups[i]!.depth,
        `${label} groups 未按 depth 升序排列`,
      );
    }
    // 所有嵌套分组必须完全被父分组包围
    for (const group of graph.groups) {
      assert.equal(typeof group.depth, "number");
      assert.ok("parentId" in group);
      assert.ok("nodeId" in group);
      if (group.parentId !== null) {
        const parent = groupById.get(group.parentId);
        assert.ok(parent, `${label} 嵌套分组 ${group.id} 缺少父分组 ${group.parentId}`);
        assert.equal(group.depth, parent.depth + 1);
        assert.ok(group.x >= parent.x, `${label} ${group.id} 左越界`);
        assert.ok(group.y >= parent.y, `${label} ${group.id} 上越界`);
        assert.ok(group.x + group.width <= parent.x + parent.width, `${label} ${group.id} 右越界`);
        assert.ok(group.y + group.height <= parent.y + parent.height, `${label} ${group.id} 下越界`);
      }
      // 分组内直接子节点与分支节点必须完全落在分组内
      if (group.nodeId !== null) {
        const owner = nodeOf(graph, group.nodeId);
        assert.ok(owner.x >= group.x && owner.y >= group.y);
        assert.ok(owner.x + owner.width <= group.x + group.width);
        assert.ok(owner.y + owner.height <= group.y + group.height);
      }
      for (const itemId of group.itemIds) {
        const item = graph.nodeMap.get(itemId);
        if (!item || !item.visible) continue;
        assert.ok(item.x >= group.x, `${label} ${item.id} 左越界 ${group.id}`);
        assert.ok(item.y >= group.y, `${label} ${item.id} 上越界 ${group.id}`);
        assert.ok(item.x + item.width <= group.x + group.width, `${label} ${item.id} 右越界 ${group.id}`);
        assert.ok(item.y + item.height <= group.y + group.height, `${label} ${item.id} 下越界 ${group.id}`);
      }
    }
    // 同一父分组下的兄弟嵌套分组零重叠
    const byParent = new Map<string | null, typeof graph.groups>();
    for (const g of graph.groups) {
      const bucket = byParent.get(g.parentId) ?? [];
      bucket.push(g);
      byParent.set(g.parentId, bucket);
    }
    for (const siblings of byParent.values()) {
      for (let i = 0; i < siblings.length; i++) {
        const a = siblings[i]!;
        for (let j = i + 1; j < siblings.length; j++) {
          const b = siblings[j]!;
          const separated =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y;
          assert.ok(separated, `${label} 兄弟分组重叠：${a.id} 与 ${b.id}`);
        }
      }
    }
  }

  it("三视图默认均为全层级递归分区布局，不含 layoutMode 字段，连线仅保留主干分组边", () => {
    for (const view of CANVAS_VIEWS) {
      const model = createModel();
      model.setView(view.id);
      const graph = model.buildGraph();
      assert.equal("layoutMode" in graph, false);
      assert.ok(graph.groups.length >= 1);
      assertNoRectOverlap(graph, view.id);
      assertGroupInvariants(graph, view.id);
      const topGroups = graph.groups.filter((g) => g.depth === 0);
      assert.equal(graph.edges.length, topGroups.length);
      assert.ok(graph.edges.every((edge) => edge.kind === "group"));
    }
    const model = createModel();
    const worldGraph = model.buildGraph();
    assert.deepEqual(
      worldGraph.groups.filter((g) => g.depth === 0).map((g) => g.kind),
      ["author", "system"],
    );
    // 选中深层组内节点，所属顶层主干分组边高亮
    model.setSelection("world:time_of_day.hour");
    const activeIds = model.buildGraph().edges.filter((edge) => edge.active).map((edge) => edge.toId);
    assert.deepEqual(activeIds, ["world:group:author"]);
  });

  it("展开含 12+ 子节点的分支时延续多列网格排布（4 列同行且高度远小于单列堆叠）", () => {
    const statusFields: Record<string, string> = {};
    for (let i = 0; i < 20; i++) statusFields[`s_${i}`] = "number";
    const template = {
      world: { children: { statuses: { children: statusFields } } },
      character: { children: {} },
      types: {},
    };
    const model = createVarCanvasModel({ template, varsTags: {}, framework: {} });
    const graph = model.buildGraph();
    assertNoRectOverlap(graph, "statuses-20");
    assertGroupInvariants(graph, "statuses-20");

    const nested = graph.groups.find((g) => g.nodeId === "world:statuses");
    assert.ok(nested, "statuses 展开后应生成嵌套分区");
    assert.equal(nested.depth, 1);
    assert.equal(nested.parentId, "world:group:author");
    assert.equal(nested.count, 20);

    const leaves = nested.itemIds.map((id) => nodeOf(graph, id));
    const byRow = new Map<number, number[]>();
    for (const leaf of leaves) {
      const cols = byRow.get(leaf.y) ?? [];
      cols.push(leaf.x);
      byRow.set(leaf.y, cols);
    }
    assert.equal(byRow.size, 5, "20 个叶子按 4 列应排成 5 行");
    for (const cols of byRow.values()) {
      assert.equal(new Set(cols).size, 4, "每行应有 4 个不同的 X 列");
    }
    const singleColumnHeight = 20 * 68 + 19 * 14;
    assert.ok(
      nested.height < singleColumnHeight * 0.45,
      `期望嵌套分区高度 (${nested.height}) 显著小于单列垂直堆叠高度 (${singleColumnHeight})`,
    );
    // 仅保留 root → top-level group 主干连线，无 20 根扇形连线
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.edges[0]!.toId, "world:group:author");
  });

  it("深层嵌套展开（a → b → 多个叶子）递归生成多层嵌套分区且零越界零重叠", () => {
    const deepLeaves: Record<string, string> = {};
    for (let i = 0; i < 6; i++) deepLeaves[`k_${i}`] = "string";
    const template = {
      world: {
        children: {
          a: {
            children: {
              direct_1: "number",
              direct_2: "boolean",
              b: {
                children: deepLeaves,
              },
            },
          },
        },
      },
      character: { children: {} },
      types: {},
    };
    const model = createVarCanvasModel({ template, varsTags: {}, framework: {} });
    const graph = model.buildGraph();
    assertNoRectOverlap(graph, "deep-nested");
    assertGroupInvariants(graph, "deep-nested");

    const topGroup = graph.groups.find((g) => g.depth === 0);
    const groupA = graph.groups.find((g) => g.nodeId === "world:a");
    const groupB = graph.groups.find((g) => g.nodeId === "world:a.b");
    assert.ok(topGroup && groupA && groupB);
    assert.equal(groupA.depth, 1);
    assert.equal(groupA.parentId, topGroup.id);
    assert.equal(groupB.depth, 2);
    assert.equal(groupB.parentId, groupA.id);

    // b 内 6 个叶子按 3 列排成 2 行
    const bLeaves = groupB.itemIds.map((id) => nodeOf(graph, id));
    const bRows = new Set(bLeaves.map((n) => n.y));
    const bCols = new Set(bLeaves.map((n) => n.x));
    assert.equal(bRows.size, 2);
    assert.equal(bCols.size, 3);

    // 折叠 b 与 a 后 expandTo 可逐级展开直达深层叶子
    model.toggleCollapse("world:a.b");
    model.toggleCollapse("world:a");
    model.toggleGroupCollapse(topGroup.id);
    assert.equal(idsOf(model.buildGraph()).includes("world:a.b.k_3"), false);
    model.expandTo("world:a.b.k_3");
    assert.equal(idsOf(model.buildGraph()).includes("world:a.b.k_3"), true);

    // 通过嵌套分区 ID 折叠同样生效
    model.toggleGroupCollapse(groupB.id);
    assert.equal(idsOf(model.buildGraph()).includes("world:a.b.k_0"), false);
    assert.equal(model.buildGraph().groups.some((g) => g.nodeId === "world:a.b"), false);
  });

  it("支持分区折叠/展开、忽略旧 storage __layoutMode，且工具栏无布局切换控件", () => {
    const storage = memoryStorage();
    storage.setItem("vc-layout-test", JSON.stringify({ __layoutMode: "tree", world: { "world:weather": { dx: 12, dy: 8 } } }));
    const model = createModel({ storage, storageKey: "vc-layout-test" });
    assert.equal("getLayoutMode" in model, false);
    assert.equal("setLayoutMode" in model, false);
    const initialGraph = model.buildGraph();
    assert.ok(initialGraph.groups.length >= 2);
    assert.equal(nodeOf(initialGraph, "world:weather").dx, 12);
    assert.equal(nodeOf(initialGraph, "world:weather").dy, 8);

    const editor = createVarCanvasEditor({ el: fakeEl, model, tagNames: [], modeHint: "" });
    assert.equal(allByClass(editor.root, "vc-layout-seg").length, 0);
    const renderedGroups = allByClass(editor.root, "vc-group");
    assert.equal(renderedGroups.length, initialGraph.groups.length);
    assert.ok(renderedGroups.some((el) => el.classList.contains("vc-group--nested")));
    const renderedDepths = renderedGroups.map((el) => Number(el.getAttribute("data-group-depth")));
    for (let i = 1; i < renderedDepths.length; i++) {
      assert.ok(renderedDepths[i - 1]! <= renderedDepths[i]!);
    }

    // 收起系统分区
    model.toggleGroupCollapse("world:group:system");
    const afterFold = model.buildGraph();
    assert.equal(afterFold.groups.find((g) => g.id === "world:group:system")?.collapsed, true);
    assert.equal(idsOf(afterFold).includes("world:time"), false);
    // expandTo 自动展开所属分区
    model.expandTo("world:time.clock");
    assert.equal(idsOf(model.buildGraph()).includes("world:time.clock"), true);

    // 嵌套分区右上角仅显示项数，不重复渲染收起按钮（收起统一经分支卡片的减号触发）
    const nestedBox = allByClass(editor.root, "vc-group--nested").find(
      (el) => el.getAttribute("data-group-node-id") === "world:time_of_day",
    );
    assert.ok(nestedBox);
    assert.equal(allByClass(nestedBox, "vc-group-toggle").length, 0);
    model.toggleCollapse("world:time_of_day");
    assert.equal(idsOf(model.buildGraph()).includes("world:time_of_day.hour"), false);

    // 重排写回存储后不再携带历史遗留的 __layoutMode 字段
    model.resetLayout();
    const saved = JSON.parse(storage.getItem("vc-layout-test") ?? "{}");
    assert.equal("__layoutMode" in saved, false);
  });

  it("SVG 连线层位于分区底板之上、节点卡片之下，避免被分区背景遮挡", () => {
    const model = createModel();
    const editor = createVarCanvasEditor({ el: fakeEl, model, tagNames: [], modeHint: "" });
    const viewport = oneByClass(editor.root, "vc-viewport");
    const layerClasses = viewport.children.map((child) => child.className);
    assert.deepEqual(layerClasses, ["vc-groups", "vc-edges", "vc-nodes"]);
  });

  it("defaultCollapseSecondLevel: true 打开时三视图均为二级折叠且保持干净态", () => {
    const model = createVarCanvasModel({
      template: templateFixture(),
      varsTags: varsTagsFixture(),
      framework: FRAMEWORK,
      defaultCollapseSecondLevel: true,
    });
    assert.equal(model.isDirty(), false);
    for (const view of CANVAS_VIEWS) {
      model.setView(view.id);
      const graph = model.buildGraph();
      // 仅展示根（depth 0）与一级节点（depth 1），所有二级及以下默认收起
      assert.ok(
        graph.nodes.every((node) => node.depth <= 1),
        `${view.id} 存在未默认折叠的二级节点`,
      );
      const containers = graph.nodes.filter((node) => node.depth === 1 && node.totalChildrenCount > 0);
      assert.ok(containers.length > 0, `${view.id} 应存在带子节点的容器`);
      for (const container of containers) {
        assert.equal(container.collapsed, true);
        assert.ok(container.hiddenDescendantCount > 0);
      }
    }
    // 仍可随时展开单个容器或全部展开
    model.setView("world");
    model.toggleCollapse("world:time_of_day");
    assert.ok(idsOf(model.buildGraph()).includes("world:time_of_day.hour"));
  });
});

describe("变量结构画布：节点完整路径格式化与一键复制", () => {
  it("world / character / types 三视图节点完整路径与封闭字典键路径格式化", () => {
    const model = createModel();
    model.setView("world");
    const worldGraph = model.buildGraph();
    assert.equal(fullPathOfCanvasNode("world", nodeOf(worldGraph, "world:")), "world");
    assert.equal(fullPathOfCanvasNode("world", nodeOf(worldGraph, "world:time.clock")), "world.time.clock");
    assert.equal(fullPathOfCanvasNode("world", nodeOf(worldGraph, "world:weather")), "world.weather");

    // world 下的内联数组子字段含 [*]
    const itemsId = model.addChild("world:", { name: "items", kind: "array", elementKind: "inline" });
    const itemNameId = model.addChild(itemsId, { name: "name", kind: "terminal", valueType: "string" });
    const worldWithItems = model.buildGraph();
    assert.equal(fullPathOfCanvasNode("world", nodeOf(worldWithItems, itemsId)), "world.items");
    assert.equal(fullPathOfCanvasNode("world", nodeOf(worldWithItems, itemNameId)), "world.items[*].name");

    // character 视图：根 = characters[*]，嵌套、数组与封闭字典键路径
    model.setView("character");
    const charGraph = model.buildGraph();
    assert.equal(fullPathOfCanvasNode("character", nodeOf(charGraph, "character:")), "characters[*]");
    assert.equal(fullPathOfCanvasNode("character", nodeOf(charGraph, "character:stats.hp")), "characters[*].stats.hp");
    assert.equal(
      fullPathOfCanvasNode("character", nodeOf(charGraph, "character:relations[*].cid")),
      "characters[*].relations[*].cid",
    );
    const registryInfo = copyablePathsOfCanvasNode("character", nodeOf(charGraph, "character:registry"));
    assert.equal(registryInfo.path, "characters[*].registry");
    assert.equal(registryInfo.isTypeRelative, false);
    assert.deepEqual(registryInfo.keyPaths, [
      { key: "HP", path: "characters[*].registry.HP" },
      { key: "MP", path: "characters[*].registry.MP" },
    ]);
    // 开放动态键字典不产生具体键路径
    assert.deepEqual(copyablePathsOfCanvasNode("character", nodeOf(charGraph, "character:dynamic")).keyPaths, []);

    // types 视图：虚拟根不可复制，类型定义返回类型名，字段返回类型内相对路径
    model.setView("types");
    const typesGraph = model.buildGraph();
    assert.equal(fullPathOfCanvasNode("types", nodeOf(typesGraph, "types:")), "");
    assert.deepEqual(copyablePathsOfCanvasNode("types", nodeOf(typesGraph, "types:")), {
      path: "",
      isTypeRelative: false,
      keyPaths: [],
    });
    const typeRootInfo = copyablePathsOfCanvasNode("types", nodeOf(typesGraph, "types:Ally"));
    assert.equal(typeRootInfo.path, "Ally");
    assert.equal(typeRootInfo.isTypeRelative, false);
    const typeFieldInfo = copyablePathsOfCanvasNode("types", nodeOf(typesGraph, "types:Ally:power"));
    assert.equal(typeFieldInfo.path, "power");
    assert.equal(typeFieldInfo.isTypeRelative, true);
  });

  it("copyTextToClipboard：优先 navigator.clipboard.writeText，失败或不可用时降级 execCommand", async () => {
    const calls: string[] = [];
    const okPrimary = await copyTextToClipboard("world.weather", {
      navigator: {
        clipboard: {
          writeText: async (text) => {
            calls.push(`nav:${text}`);
          },
        },
      },
    });
    assert.equal(okPrimary, true);
    assert.deepEqual(calls, ["nav:world.weather"]);

    const removed: FakeEl[] = [];
    const appended: FakeEl[] = [];
    const fakeDoc = {
      activeElement: null,
      body: {
        appendChild(node: FakeEl) {
          appended.push(node);
        },
        removeChild(node: FakeEl) {
          removed.push(node);
        },
      },
      createElement(tag: string) {
        const node = new FakeEl(tag);
        (node as any).select = () => {};
        (node as any).setSelectionRange = () => {};
        (node as any).remove = () => {
          removed.push(node);
        };
        return node;
      },
      execCommand(cmd: string) {
        calls.push(`exec:${cmd}:${appended[appended.length - 1]?.value ?? ""}`);
        return cmd === "copy";
      },
    };
    const okFallback = await copyTextToClipboard("characters[*].stats.hp", {
      navigator: {
        clipboard: {
          writeText: async () => {
            throw new Error("clipboard denied");
          },
        },
      },
      document: fakeDoc,
    });
    assert.equal(okFallback, true);
    assert.deepEqual(calls, ["nav:world.weather", "exec:copy:characters[*].stats.hp"]);
    assert.equal(removed.length, 1);
  });

  it("浮层内点击路径复制按钮与字典键胶囊复制路径并更新「已复制」反馈", () => {
    const copied: string[] = [];
    const { model, editor } = mountEditor({
      onCopyText: (text) => {
        copied.push(text);
      },
    });

    // 世界视图节点
    openNode(editor, "world:weather");
    const popover = oneByClass(editor.root, "vc-popover");
    assert.equal(oneByClass(popover, "vc-popover-path-text").textContent, "world.weather");
    const copyBtn = oneByClass(popover, "vc-popover-path-copy");
    assert.equal(copyBtn.textContent, "复制路径");
    copyBtn.onclick?.();
    assert.deepEqual(copied, ["world.weather"]);
    assert.equal(copyBtn.textContent, "已复制");
    assert.equal(copyBtn.classList.contains("is-copied"), true);

    // 角色视图封闭键字典节点：支持复制主路径与各具体键路径
    model.setView("character");
    openNode(editor, "character:registry");
    assert.equal(oneByClass(popover, "vc-popover-path-text").textContent, "characters[*].registry");
    const keyBtns = allByClass(popover, "vc-popover-key-copy");
    assert.deepEqual(
      keyBtns.map((btn) => btn.textContent),
      ["HP", "MP"],
    );
    keyBtns[0]!.onclick?.();
    assert.deepEqual(copied, ["world.weather", "characters[*].registry.HP"]);
    assert.equal(keyBtns[0]!.textContent, "已复制");
    assert.equal(keyBtns[1]!.textContent, "MP");
    // 原有编辑/删除键胶囊交互未受影响
    assert.equal(allByClass(popover, "vc-map-key-remove").length, 2);

    // types 视图：类型字段附带「类型内路径」标注；虚拟根不出路径复制条
    model.setView("types");
    openNode(editor, "types:Ally:power");
    assert.equal(oneByClass(popover, "vc-popover-path-scope").textContent, "类型内路径");
    assert.equal(oneByClass(popover, "vc-popover-path-text").textContent, "power");
    openNode(editor, "types:");
    assert.equal(allByClass(popover, "vc-popover-path-bar").length, 0);

    editor.dispose();
  });

  it("快捷键 Ctrl+C / Cmd+C 复制选中节点路径并在状态区提示；可编辑控件内不拦截", () => {
    const copied: string[] = [];
    const { model, editor } = mountEditor({
      onCopyText: (text) => {
        copied.push(text);
      },
    });
    const stage = oneByClass(editor.root, "vc-stage");

    model.setSelection("world:time.clock");
    let prevented = false;
    fire(stage, "keydown", {
      key: "c",
      ctrlKey: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.deepEqual(copied, ["world.time.clock"]);
    assert.equal(oneByClass(editor.root, "vc-feedback-text").textContent, "已复制：world.time.clock");

    // Cmd+C（macOS）同样生效
    model.setView("character");
    model.setSelection("character:stats.hp");
    fire(stage, "keydown", { key: "c", metaKey: true, preventDefault: () => {} });
    assert.deepEqual(copied, ["world.time.clock", "characters[*].stats.hp"]);
    assert.equal(oneByClass(editor.root, "vc-feedback-text").textContent, "已复制：characters[*].stats.hp");

    // 焦点在 INPUT / TEXTAREA / SELECT / isContentEditable 时不拦截
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      let blockedPrevented = false;
      fire(stage, "keydown", {
        key: "c",
        ctrlKey: true,
        target,
        preventDefault: () => {
          blockedPrevented = true;
        },
      });
      assert.equal(blockedPrevented, false);
    }
    assert.equal(copied.length, 2);

    // 存在文本选区时不拦截（保留浏览器原生文本复制）
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      getSelection: () => ({ toString: () => "selected text" }),
    };
    try {
      let selectionPrevented = false;
      fire(stage, "keydown", {
        key: "c",
        ctrlKey: true,
        preventDefault: () => {
          selectionPrevented = true;
        },
      });
      assert.equal(selectionPrevented, false);
    } finally {
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
    }
    assert.equal(copied.length, 2);

    // types 虚拟根不可复制：Ctrl+C 不拦截
    model.setView("types");
    model.setSelection("types:");
    let rootPrevented = false;
    fire(stage, "keydown", {
      key: "c",
      ctrlKey: true,
      preventDefault: () => {
        rootPrevented = true;
      },
    });
    assert.equal(rootPrevented, false);
    assert.equal(copied.length, 2);

    editor.dispose();
  });
});

describe("变量结构画布：浮层内滚轮回归修复", () => {
  it("浮层内触发 wheel 事件不调用 preventDefault 且 viewport.zoom 不变；画布空白区仍正常缩放", () => {
    const { model, editor } = mountEditor();
    const stage = oneByClass(editor.root, "vc-stage");
    openNode(editor, "world:weather");

    const zoomBefore = model.getViewport().zoom;
    const renameInput = oneByClass(editor.root, "vc-rename-input");
    let popoverWheelPrevented = false;
    fire(stage, "wheel", {
      deltaY: 120,
      target: renameInput,
      preventDefault: () => {
        popoverWheelPrevented = true;
      },
    });
    assert.equal(popoverWheelPrevented, false);
    assert.equal(model.getViewport().zoom, zoomBefore);

    // 无 closest 方法的极简测试桩沿 parentElement / className 回溯同样被识别为浮层内事件
    const popover = oneByClass(editor.root, "vc-popover");
    const stubTarget = { parentElement: { parentElement: { className: popover.className } } };
    let stubPrevented = false;
    fire(stage, "wheel", {
      deltaY: -120,
      target: stubTarget,
      preventDefault: () => {
        stubPrevented = true;
      },
    });
    assert.equal(stubPrevented, false);
    assert.equal(model.getViewport().zoom, zoomBefore);

    // 画布空白区触发 wheel 正常拦截默认行为并缩放
    let stageWheelPrevented = false;
    fire(stage, "wheel", {
      deltaY: -120,
      target: stage,
      clientX: 200,
      clientY: 150,
      preventDefault: () => {
        stageWheelPrevented = true;
      },
    });
    assert.equal(stageWheelPrevented, true);
    assert.ok(model.getViewport().zoom > zoomBefore);

    editor.dispose();
  });
});

describe("var-canvas：次级单位子集（secondary）与群体衰减（swarm_scale）", () => {
  it("保留顶层 swarm_scale、支持查表/公式/关闭编辑及撤销重做，并同步 dirty", () => {
    const template = {
      world: { children: { weather: "string" } },
      character: { children: { attachtags: "tag_object_list", has_tag: "tag_object_list", hp: "number" } },
      swarm_scale: { kind: "table", values: [1, 1.8, 2.4], overflow: "clamp" },
    };
    const model = createVarCanvasModel({ template, varsTags: {}, framework: {} });
    assert.deepEqual(model.getSwarmScale(), { kind: "table", values: [1, 1.8, 2.4], overflow: "clamp" });
    assert.equal(model.isDirty(), false);

    // 任意无关编辑不得丢弃 swarm_scale
    model.addChild("world:", { name: "mood", valueType: "string" });
    assert.deepEqual((model.getTemplate() as any).swarm_scale, {
      kind: "table",
      values: [1, 1.8, 2.4],
      overflow: "clamp",
    });

    // 公式模式
    model.setSwarmScale({ kind: "formula", expr: "1 + (count - 1) * 0.5" });
    assert.deepEqual(model.getSwarmScale(), { kind: "formula", expr: "1 + (count - 1) * 0.5" });

    // 关闭（删除顶层键）
    model.setSwarmScale(null);
    assert.equal(model.getSwarmScale(), null);
    assert.equal("swarm_scale" in model.getTemplate(), false);

    // 撤销恢复公式模式，再撤销恢复查表模式
    model.undo();
    assert.deepEqual(model.getSwarmScale(), { kind: "formula", expr: "1 + (count - 1) * 0.5" });
    model.undo();
    assert.deepEqual(model.getSwarmScale(), { kind: "table", values: [1, 1.8, 2.4], overflow: "clamp" });

    // 离散查表预览：clamp 与 linear
    assert.equal(previewSwarmMultiplier(2, { kind: "table", values: [1, 1.8, 2.4], overflow: "clamp" }), 1.8);
    assert.equal(previewSwarmMultiplier(5, { kind: "table", values: [1, 1.8, 2.4], overflow: "clamp" }), 2.4);
    assert.equal(
      Number(previewSwarmMultiplier(5, { kind: "table", values: [1, 1.8, 2.4], overflow: "linear" }).toFixed(2)),
      3.6,
    );
  });

  it("character 非系统节点可切换 secondary，改型时保留，取消时回落简写", () => {
    const template = {
      world: { children: {} },
      character: {
        children: {
          attachtags: "tag_object_list",
          has_tag: "tag_object_list",
          hp: "number",
          bag: { children: { note: "string" } },
        },
      },
    };
    const model = createVarCanvasModel({ template, varsTags: {}, framework: {} });
    model.setView("character");
    const hpNode = model.getGraph().nodeMap.get("character:hp")!;
    assert.equal(hpNode.canToggleSecondary, true);
    assert.equal(hpNode.secondary, false);

    model.setNodeSecondary("character:hp", true);
    assert.equal(model.getGraph().nodeMap.get("character:hp")!.secondary, true);
    assert.deepEqual((model.getTemplate() as any).character.children.hp, {
      valueType: "number",
      secondary: true,
    });

    // 改型保留 secondary
    model.changeNodeType("character:hp", { kind: "terminal", valueType: "string" });
    assert.deepEqual((model.getTemplate() as any).character.children.hp, {
      valueType: "string",
      secondary: true,
    });

    // 取消 secondary 回落简写
    model.setNodeSecondary("character:hp", false);
    assert.equal((model.getTemplate() as any).character.children.hp, "string");
    assert.equal(model.getGraph().nodeMap.get("character:hp")!.secondary, false);

    // world 视图节点不可切换 secondary
    model.setView("world");
    model.addChild("world:", { name: "flag", valueType: "boolean" });
    assert.throws(() => model.setNodeSecondary("world:flag", true), /不支持/);
  });

  it("编辑器渲染次级徽标与 character 视图专属群体衰减按钮", () => {
    const template = {
      world: { children: { weather: "string" } },
      character: {
        children: {
          attachtags: "tag_object_list",
          has_tag: "tag_object_list",
          hp: { valueType: "number", secondary: true },
        },
      },
      swarm_scale: { kind: "table", values: [1, 1.8], overflow: "clamp" },
    };
    const model = createVarCanvasModel({ template, varsTags: {}, framework: {} });
    const editor = createVarCanvasEditor({ el: fakeEl, model, tagNames: [] });
    const swarmBtn = oneByClass(editor.root, "vc-swarm-scale-btn");
    assert.equal(swarmBtn.hidden, true, "world 视图隐藏群体衰减按钮");

    model.setView("character");
    assert.equal(swarmBtn.hidden, false, "character 视图显示群体衰减按钮");
    assert.equal(swarmBtn.classList.contains("is-configured"), true);
    const badges = allByClass(editor.root, "vc-node-badge--secondary");
    assert.ok(badges.some((b) => b.textContent === "次级"));
    editor.dispose();
  });
});
