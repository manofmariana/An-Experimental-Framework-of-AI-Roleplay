/**
 * web/views/var-decl-model.js 单元测试（unit 层）：
 * 变量模板声明树结构编辑（世界页包级编辑；纯声明，无实例列）。覆盖：
 * - 视图模型：declTerminal/declContainer/declArray 投影、formula 结构化视图、
 *   character 根必需声明 canDelete 保护、类型区 typeRoot/声明字段投影；
 * - 结构新增：扁平末端（字符串简写声明）/ 结构体（{children:{}} 可递归）/ 结构化数组
 *   （{array:{type}} 引用已有类型或 {array:{children}} 内联元素结构）；保留名/冲突/
 *   程序键拒绝；character 根必需声明补齐豁免；
 * - 删除声明：摘声明（容器级联）、character 根必需声明保护、引用类型数组元素内拒绝；
 * - 类型区：新建类型（命名空结构体）、类型字段增删（只摘声明不波及实例——世界包编辑
 *   无实例）、删除类型前端预检引用（含数组元素 {type} 引用）；
 * - formula 声明编辑：简写升级完整形 / 清空、expr/union 校验、character 根
 *   attachtags/tags 模板契约保护；类型声明内末端 formula 编辑（路径以类型根为基准，
 *   数组层经 [*] 段）；
 * - get_buffs 内置算子：视图第三支默认值（pattern/target）、根级与类型内编辑的成功与
 *   拒绝、内联元素作用域 base 解析与 sources 延后校验、结构化来源字段保留、不触发
 *   scan 只读锁；
 * - 含 scan 绑定的公式只读保护：视图 hasScan 标记 + binds 原样浅拷贝、无关编辑不丢
 *   scan 字段、setDeclFormula/setTypeDeclFormula 编辑与清空一律拒（纵深：新写入的
 *   binds 含 scan 同口径拒）；
 * - getTemplate 返回编辑后的模板工作副本本体；
 * - 系统声明并入（系统树形态定权限）：character 根视图 = 框架声明与作者子树深合并
 *   （同名系统节点只出现一次，作者扩展子节点随后）；系统核心末端只读锁，系统沿途
 *   容器/数组不可删/改名/改型但可稀疏新增作者分叉（删空后自动回剪空系统壳）；保存
 *   载荷不含系统末端；character 根新增与系统键同名 = 冲突拒绝；作者 formula 可绑
 *   系统 number 末端与系统沿途下的作者扩展末端。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARRAY_OVERFLOW_POLICIES,
  HIDDEN_META_KEYS,
  classifyRawDecl,
  createVarDeclModel,
  defaultValueFor,
  formulaHasScan,
  formulaViewOf,
  isDynamicKeyName,
  mergeRawDeclChildren,
  VALUE_ROUTE_DIRECTIONS,
  VALUE_ROUTE_MODES,
  VALUE_TYPES,
  type DeclArrayNode,
  type DeclContainerNode,
  type DeclMapNode,
  type DeclTerminalNode,
  type FormulaSpec,
  type FormulaView,
  type TypeDeclArrayNode,
  type TypeDeclContainerNode,
  type TypeDeclMapNode,
  type TypeDeclTerminalNode,
  type TypeRootNode,
  type ValueRouteRule,
  type VarDeclModel,
  type VarDeclNode,
} from "../web/views/var-decl-model.js";

/** 框架声明键序（= character 根视图呈现序前缀；与服务端 GET /api/framework 同形）。 */
const SYSTEM_KEYS = [
  "cid", "name", "reaction", "level", "bonus",
  "location", "initiative", "relations", "long_term_memory", "tools",
  "acted", "action_used", "group", "channel", "timer", "isPlayer", "appearance",
];

/** 框架声明载荷（GET /api/framework 形状：原始 spec + 内联数组元素 + 策略表）。 */
const FRAMEWORK = {
  character: {
    cid: "string",
    name: "string",
    reaction: "number",
    level: { children: { current: "number", upgraded: "number" } },
    bonus: "number",
    location: { children: { name: "string" } },
    initiative: { children: { value: { valueType: "number", nullable: true }, group: { valueType: "number", nullable: true } } },
    relations: { array: { children: { cid: "string", name: "string", impression: "string" } } },
    long_term_memory: "string_list",
    tools: { array: { children: { name: "string", methods: "string_list", list: "string_list" } } },
    acted: "boolean",
    action_used: "boolean",
    group: "number",
    channel: { valueType: "number", nullable: true },
    timer: { valueType: "number", nullable: true },
    isPlayer: "boolean",
    appearance: "boolean",
  },
  world: {
    time: {
      children: {
        clock: { valueType: "number", required: true },
      },
    },
  },
  policies: { character: {}, world: {} },
};

// ---------------------------------------------------------------------------
// 夹具：原始模板（字符串简写 / 完整形末端 / 容器 / 结构化数组 / 类型区）
// ---------------------------------------------------------------------------

function makeTemplate() {
  return {
    world: {
      children: {
        hp: "number",
        pool: "string_list",
        loc: { children: { name: "string", items: "string_list" } },
        bag: { array: { type: "item" } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: {
          valueType: "tag_object_list",
          formula: { op: "union", terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }] },
        },
        mood: "string",
        str: "number",
        double_str: { valueType: "number", formula: { expr: "str * 2", binds: { str: "str" } } },
        gear: { array: { type: "item" } },
      },
    },
    types: {
      item: { children: { count: "number", note: "string", parts: { array: { type: "part" } } } },
      part: { children: { w: "number" } },
    },
  };
}

/**
 * 含 scan 绑定的模板：世界根 hp = expr（base 路径 + scan 绑定，source 指向同根 string
 * 末端）；类型区 item.score 同构（以类型根为基准）。
 */
function makeScanTemplate() {
  return {
    world: {
      children: {
        base: "number",
        desc: "string",
        hp: {
          valueType: "number",
          formula: {
            expr: "base + bonus",
            binds: {
              base: "base",
              bonus: { scan: { source: ["desc"], pattern: "stat_mod", target: "HP", base: "base" } },
            },
          },
        },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      },
    },
    types: {
      item: {
        children: {
          count: "number",
          note: "string",
          score: {
            valueType: "number",
            formula: {
              expr: "count + bonus",
              binds: { bonus: { scan: { source: ["note"], pattern: "stat_mod", target: "HP", base: "count" } } },
            },
          },
        },
      },
    },
  };
}

function modelOf(template: unknown): VarDeclModel {
  return createVarDeclModel({ template, framework: FRAMEWORK });
}

/**
 * get_buffs 模板：world 根 number 末端 origin + 字符串来源（equipments.head[*].effects /
 * skills[*].effects）；types 内同构并带内联元素结构（inline[*]），供根级 / 类型内 /
 * 内联元素作用域的 get_buffs 编辑测试。
 */
function makeGetBuffsTemplate() {
  return {
    world: {
      children: {
        origin: "number",
        label: "string",
        equipments: { children: { head: { array: { children: { effects: "string" } } } } },
        skills: { array: { children: { effects: "string" } } },
        slots: { array: { children: { value: "number", power: "number", note: "string" } } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      },
    },
    types: {
      item: {
        children: {
          origin: "number",
          label: "string",
          inline: { array: { children: { value: "number", power: "number", note: "string" } } },
        },
      },
    },
  };
}

/** 按键取子节点（断言存在）。 */
function childAt(view: { children: VarDeclNode[] }, key: string): VarDeclNode {
  const hit = view.children.find((n) => n.key === key);
  assert.ok(hit, `缺节点 ${key}`);
  return hit;
}

// ---------------------------------------------------------------------------
// 视图模型
// ---------------------------------------------------------------------------

describe("var-decl-model：视图模型", () => {
  it("声明树投影：末端 valueType/formula 视图、容器递归、引用类型数组不展开", () => {
    const m = modelOf(makeTemplate());
    const view = m.buildRootView("world");
    // world 根 = 框架 time（只读注入）+ 作者子树
    assert.deepEqual(view.children.map((n) => n.key), ["time", "hp", "pool", "loc", "bag"]);

    const hp = childAt(view, "hp") as DeclTerminalNode;
    assert.equal(hp.kind, "declTerminal");
    assert.equal(hp.valueType, "number");
    assert.equal(hp.derived, false);
    assert.equal(hp.canDelete, true);

    const loc = childAt(view, "loc") as DeclContainerNode;
    assert.equal(loc.kind, "declContainer");
    assert.deepEqual(loc.children.map((n) => n.key), ["name", "items"]);

    const bag = childAt(view, "bag") as DeclArrayNode;
    assert.equal(bag.kind, "declArray");
    assert.equal(bag.elementType, "item");
    assert.equal(bag.children, undefined, "引用类型数组不展开元素字段");
    assert.equal(bag.canDelete, true);
  });

  it("内联元素结构数组展开并经 `[*]` 路径呈现", () => {
    const t = makeTemplate();
    (t.world.children as any).bag = { array: { children: { count: "number" } } };
    const m = modelOf(t);
    const bag = childAt(m.buildRootView("world"), "bag") as DeclArrayNode;
    assert.equal(bag.kind, "declArray");
    assert.equal(bag.elementType, null);
    assert.deepEqual(bag.children!.map((n) => [n.key, n.path]), [["count", "bag[*].count"]]);
  });

  it("character 根必需声明保护（attachtags/has_tag 不可删），formula 出结构化视图", () => {
    const m = modelOf(makeTemplate());
    const view = m.buildRootView("character");
    const attachtags = childAt(view, "attachtags") as DeclTerminalNode;
    assert.equal(attachtags.canDelete, false);
    const hasTag = childAt(view, "has_tag") as DeclTerminalNode;
    assert.equal(hasTag.canDelete, false);
    assert.equal(hasTag.valueType, "tag_object_list");
    assert.equal(hasTag.derived, true);
    assert.deepEqual(hasTag.formula, {
      kind: "union",
      paths: [],
      bans: [],
      sys: { cid: true, location: true, channel: true },
      hasAttach: true,
    });
    const dbl = childAt(view, "double_str") as DeclTerminalNode;
    assert.deepEqual(dbl.formula, { kind: "expr", expr: "str * 2", binds: { str: "str" }, hasScan: false });
    assert.equal((childAt(view, "mood") as DeclTerminalNode).canDelete, true);
  });

  it("buildTypesView：类型根 + 声明字段（末端/容器/数组字段）；listTypeNames", () => {
    const m = modelOf(makeTemplate());
    assert.deepEqual(m.listTypeNames(), ["item", "part"]);
    const view = m.buildTypesView();
    assert.deepEqual(view.children.map((n) => n.key), ["item", "part"]);
    const item = view.children[0] as TypeRootNode;
    assert.equal(item.kind, "typeRoot");
    const count = childAt(item, "count") as TypeDeclTerminalNode;
    assert.equal(count.kind, "typeDeclTerminal");
    assert.equal(count.valueType, "number");
    assert.equal(count.typeName, "item");
    const parts = childAt(item, "parts") as TypeDeclArrayNode;
    assert.equal(parts.kind, "typeDeclArray");
    assert.equal(parts.elementType, "part");
  });

  it("listRoots = 世界 + 角色（共享模板）", () => {
    const m = modelOf(makeTemplate());
    assert.deepEqual(
      m.listRoots().map((r) => r.id),
      ["world", "character"],
    );
  });
});

// ---------------------------------------------------------------------------
// 结构新增（扁平末端 / 结构体 / 结构化数组——只动声明）
// ---------------------------------------------------------------------------

describe("var-decl-model：结构新增", () => {
  it("扁平末端 = 字符串简写声明（根/嵌套容器/角色域）；视图立刻反映", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "gold", valueType: "number" });
    assert.equal((t.world.children as any).gold, "number");
    m.addDecl("world", "loc", { name: "open", valueType: "boolean" });
    assert.equal((t.world.children.loc.children as any).open, "boolean");
    m.addDecl("character", "", { name: "mp", valueType: "string_list" });
    assert.equal((t.character.children as any).mp, "string_list");
    const gold = childAt(m.buildRootView("world"), "gold") as DeclTerminalNode;
    assert.equal(gold.valueType, "number");
  });

  it("结构体：{children:{}} 声明，可递归加子字段（任意嵌套）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "base", kind: "struct" });
    assert.deepEqual((t.world.children as any).base, { children: {} });
    m.addDecl("world", "base", { name: "core", kind: "struct" });
    m.addDecl("world", "base.core", { name: "hp", valueType: "number" });
    assert.equal((t.world.children as any).base.children.core.children.hp, "number");
  });

  it("结构化数组：引用类型 / 内联元素结构；未声明类型拒绝", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "warehouse", kind: "array", typeName: "item" });
    assert.deepEqual((t.world.children as any).warehouse, { array: { type: "item" } });
    m.addDecl("world", "", { name: "pack", kind: "arrayInline" });
    assert.deepEqual((t.world.children as any).pack, { array: { children: {} } });
    // 内联元素结构可经 [*] 路径加字段
    m.addDecl("world", "pack[*]", { name: "count", valueType: "number" });
    assert.equal((t.world.children as any).pack.array.children.count, "number");
    assert.throws(
      () => m.addDecl("world", "", { name: "bad", kind: "array", typeName: "nosuch" }),
      /未声明/,
    );
  });

  it("保留名/分隔符/下标括号/冲突/程序键/未知种类一律拒绝；引用类型数组元素内不开放", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.addDecl("world", "", { name: "value", valueType: "number" }), /保留名/);
    assert.throws(() => m.addDecl("world", "", { name: "tags", valueType: "number" }), /保留名/);
    assert.throws(() => m.addDecl("world", "", { name: "detags", valueType: "number" }), /保留名/);
    assert.throws(() => m.addDecl("world", "", { name: "extend_tags", valueType: "number" }), /保留名/);
    assert.throws(() => m.addDecl("world", "", { name: "a.b", valueType: "number" }), /不得包含/);
    assert.throws(() => m.addDecl("world", "", { name: "a[0]", valueType: "number" }), /不得包含/);
    assert.throws(() => m.addDecl("world", "", { name: "hp", valueType: "number" }), /已存在/);
    assert.throws(() => m.addDecl("world", "", { name: "time", valueType: "number" }), /框架声明/);
    assert.throws(() => m.addDecl("world", "", { name: "x", valueType: "wat" as never }), /未知 valueType/);
    assert.throws(() => m.addDecl("world", "hp", { name: "x", valueType: "number" }), /不是普通容器/);
    assert.throws(() => m.addDecl("world", "bag[*]", { name: "x", valueType: "number" }), /不开放新增/);
    assert.throws(() => m.addDecl("world", "", { name: "x", kind: "wat" as never }), /未知种类/);
  });

  it("character 根必需声明补齐豁免保留名（手改缺省模板修复通道）", () => {
    const t = { world: { children: {} }, character: { children: {} } };
    const m = modelOf(t);
    m.addDecl("character", "", { name: "attachtags", valueType: "string_list" });
    assert.equal((t.character.children as any).attachtags, "string_list");
    m.addDecl("character", "", { name: "has_tag", valueType: "tag_object_list" });
    assert.equal((t.character.children as any).has_tag, "tag_object_list");
    assert.throws(() => m.addDecl("character", "", { name: "has_tag", valueType: "tag_object_list" }), /已存在/);
    // tags 不再是 character 根豁免名：保留名一律拒绝
    assert.throws(() => m.addDecl("character", "", { name: "tags", valueType: "string_list" }), /保留名/);
  });
});

// ---------------------------------------------------------------------------
// 删除声明
// ---------------------------------------------------------------------------

describe("var-decl-model：删除声明", () => {
  it("摘声明（容器级联）；视图立刻反映", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.deleteDecl("world", "loc.items");
    assert.equal((t.world.children.loc.children as any).items, undefined);
    m.deleteDecl("world", "loc");
    assert.equal((t.world.children as any).loc, undefined);
    assert.equal(m.buildRootView("world").children.some((n) => n.key === "loc"), false);
  });

  it("内联元素结构内字段可删；引用类型数组元素内拒绝", () => {
    const t = makeTemplate();
    (t.world.children as any).pack = { array: { children: { count: "number", note: "string" } } };
    const m = modelOf(t);
    m.deleteDecl("world", "pack[*].note");
    assert.deepEqual((t.world.children as any).pack.array.children, { count: "number" });
    assert.throws(() => m.deleteDecl("world", "bag[*].count"), /元素内的节点不可删/);
  });

  it("character 根必需声明保护；不可解析拒绝", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.deleteDecl("character", "attachtags"), /不可删/);
    assert.throws(() => m.deleteDecl("character", "has_tag"), /不可删/);
    assert.throws(() => m.deleteDecl("world", "nosuch"), /不可解析/);
  });
});

// ---------------------------------------------------------------------------
// 类型区（新建类型 / 类型字段增删 / 删除类型）
// ---------------------------------------------------------------------------

describe("var-decl-model：类型区", () => {
  it("新建类型 = 命名 + 空结构体；随后逐字段定义（含结构体嵌套与数组字段）", () => {
    const t = makeTemplate();
    const m = modelOf(t);

    m.addType("tool");
    assert.deepEqual((t.types as any).tool, { children: {} });
    assert.throws(() => m.addType("tool"), /已存在/);
    assert.throws(() => m.addType("a.b"), /不得包含/);

    m.addTypeField("tool", "", { name: "name", valueType: "string" });
    m.addTypeField("tool", "", { name: "count", valueType: "number" });
    m.addTypeField("tool", "", { name: "attachtags", valueType: "string_list" });
    m.addTypeField("tool", "", { name: "spec", kind: "struct" });
    m.addTypeField("tool", "spec", { name: "w", valueType: "number" }); // 结构体内递归子字段
    m.addTypeField("tool", "", { name: "parts", kind: "array", typeName: "part" });
    m.addTypeField("tool", "", { name: "slots", kind: "arrayInline" });
    m.addTypeField("tool", "slots[*]", { name: "n", valueType: "number" }); // 内联元素结构经 [*] 加字段
    assert.deepEqual((t.types as any).tool.children, {
      name: "string",
      count: "number",
      attachtags: "string_list",
      spec: { children: { w: "number" } },
      parts: { array: { type: "part" } },
      slots: { array: { children: { n: "number" } } },
    });
    assert.throws(() => m.addTypeField("tool", "", { name: "name", valueType: "string" }), /已存在/);
    assert.throws(() => m.addTypeField("tool", "parts", { name: "x", valueType: "number" }), /数组层需要 \[\*\] 段/);
    assert.throws(() => m.addTypeField("tool", "parts[*]", { name: "x", valueType: "number" }), /请到类型/); // 穿越引用类型数组元素
    assert.throws(() => m.addTypeField("tool", "name", { name: "x", valueType: "number" }), /穿越末端/);
    assert.throws(() => m.addTypeField("nosuch", "", { name: "x", valueType: "number" }), /未声明/);
  });

  it("删除类型：未引用可删；被数组元素 {type} 引用前端预检拒绝", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addType("tmp");
    m.deleteType("tmp");
    assert.equal((t.types as any).tmp, undefined);

    assert.throws(() => m.deleteType("item"), /引用/); // world.bag / character.gear 数组引用
    assert.throws(() => m.deleteType("part"), /引用/); // item 声明内嵌套数组引用
    assert.throws(() => m.deleteType("nosuch"), /未声明/);
  });

  it("类型字段删除：只摘声明（世界包编辑无实例可波及）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.removeTypeField("item", "count");
    assert.equal((t.types as any).item.children.count, undefined);
    assert.equal((t.types as any).item.children.note, "string"); // 其余字段不动
    assert.throws(() => m.removeTypeField("item", "nosuch"), /不可解析/);
  });
});

// ---------------------------------------------------------------------------
// formula 声明编辑与清空
// ---------------------------------------------------------------------------

describe("var-decl-model：formula 声明编辑", () => {
  it("expr 挂上（简写升级完整形）→ 视图从动；清空变回普通末端", () => {
    const t = makeTemplate();
    const m = modelOf(t);

    m.setDeclFormula("world", "hp", { expr: "str2 + 1", binds: { str2: "hp" } });
    assert.deepEqual((t.world.children as any).hp, { valueType: "number", formula: { expr: "str2 + 1", binds: { str2: "hp" } } });
    assert.equal((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).derived, true);

    m.setDeclFormula("world", "hp", null);
    assert.deepEqual((t.world.children as any).hp, { valueType: "number" }); // formula 键移除
    assert.equal((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).derived, false);
  });

  it("union：仅 string_list 末端；attach 路径须解析到同根容器/数组声明；sys 项 world 根拒", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setDeclFormula("world", "pool", { op: "union", terms: [{ attach: ["loc", "bag"] }] });
    assert.deepEqual((t.world.children as any).pool, {
      valueType: "string_list",
      formula: { op: "union", terms: [{ attach: ["loc", "bag"] }] },
    });

    assert.throws(() => m.setDeclFormula("world", "hp", { op: "union", terms: [{ attach: [] }] }), /string_list/);
    assert.throws(() => m.setDeclFormula("world", "pool", { op: "union", terms: [{ attach: ["loc.name"] }] }), /容器\/数组声明/);
    assert.throws(() => m.setDeclFormula("world", "pool", { op: "union", terms: [{ attach: ["nosuch"] }] }), /不可解析/);
    assert.throws(() => m.setDeclFormula("world", "pool", { op: "union", terms: [{ sys: "cid" }] }), /只允许出现在 character 根/);
    assert.throws(() => m.setDeclFormula("world", "pool", { op: "union", terms: [] }), /terms/);
    assert.throws(
      () => m.setDeclFormula("character", "has_tag", { op: "union", terms: [{ sys: "cid" }, { sys: "cid" }] }),
      /重复/,
    );
  });

  it("expr：可挂 number / string / boolean 末端；binds 须解析到同根标量末端（数组层经下标段）；标识符合法", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    // 数组元素内末端可作 binds 目标（[*] 通配或精确下标）
    m.setDeclFormula("world", "hp", { expr: "w + 1", binds: { w: "bag[*].count" } });
    m.setDeclFormula("world", "hp", { expr: "w + 1", binds: { w: "bag[0].count" } });
    // string 末端可挂 expr；binds 也可指向同根 string 末端
    m.setDeclFormula("world", "loc.name", { expr: '"固定"', binds: {} });
    assert.deepEqual((t.world.children as any).loc.children.name, {
      valueType: "string",
      formula: { expr: '"固定"', binds: {} },
    });
    m.setDeclFormula("world", "hp", { expr: "x", binds: { x: "loc.name" } });
    // 列表末端仍拒挂 expr / 拒作 binds 目标
    assert.throws(() => m.setDeclFormula("world", "pool", { expr: "1", binds: {} }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "  ", binds: {} }), /不能为空/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { x: "nosuch" } }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { x: "pool" } }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { "1x": "hp" } }), /标识符/);
    assert.throws(() => m.setDeclFormula("world", "hp", { wat: true } as never), /formula 须为/);
  });

  it("character 根模板契约保护：attachtags / removetags 不得挂 formula；has_tag 必须保持 union", () => {
    const m = modelOf(makeTemplate());
    m.addDecl("character", "", { name: "removetags", valueType: "string_list" });
    assert.throws(() => m.setDeclFormula("character", "attachtags", { op: "union", terms: [{ attach: [] }] }), /attachtags/);
    assert.throws(() => m.setDeclFormula("character", "removetags", { op: "union", terms: [{ attach: [] }] }), /removetags/);
    assert.throws(() => m.setDeclFormula("character", "has_tag", null), /union/);
  });

  it("character 根 has_tag 维持 union 的合法改写放行（attach + sys 项）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setDeclFormula("character", "has_tag", { op: "union", terms: [{ attach: ["gear"] }, { sys: "cid" }] });
    assert.deepEqual((t.character.children as any).has_tag.formula, { op: "union", terms: [{ attach: ["gear"] }, { sys: "cid" }] });
  });
});

// ---------------------------------------------------------------------------
// ability_list 类型与 union ban 扣除项
// ---------------------------------------------------------------------------

/** 能力列表模板：世界/角色/类型三处 ability_list 末端 + 可扣除的列表与容器。 */
function makeAbilityTemplate() {
  return {
    world: {
      children: {
        hp: "number",
        pool: "string_list",
        abilities: "ability_list",
        loc: { children: { name: "string", abilities: "ability_list" } },
        bag: { array: { children: { w: "number" } } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        attachabilities: "ability_list",
        has_abilities: "ability_list",
      },
    },
    types: {
      item: {
        children: {
          abilities: "ability_list",
          pool: "string_list",
          rank: "number",
          loc: { children: { abilities: "ability_list" } },
        },
      },
    },
  };
}

describe("var-decl-model：ability_list 与 union ban", () => {
  /** union 视图的 ban 路径（非 union = null）。 */
  function unionBans(formula: FormulaView | null): string[] | null {
    return formula !== null && formula.kind === "union" ? formula.bans : null;
  }

  it("VALUE_TYPES / defaultValueFor / classifyRawDecl / addDecl 识别 ability_list", () => {
    assert.equal(VALUE_TYPES.includes("ability_list"), true);
    assert.deepEqual(defaultValueFor("ability_list"), []);
    assert.deepEqual(classifyRawDecl("ability_list"), {
      kind: "terminal",
      valueType: "ability_list",
      formula: undefined,
      required: false,
      secondary: false,
      routing: [],
    });

    const t = makeAbilityTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "abilities2", valueType: "ability_list" });
    assert.equal((t.world.children as any).abilities2, "ability_list");
    const node = childAt(m.buildRootView("world"), "abilities2") as DeclTerminalNode;
    assert.equal(node.kind, "declTerminal");
    assert.equal(node.valueType, "ability_list");
  });

  it("formulaViewOf：union 视图带 bans（路径序接），无 ban 时为空数组", () => {
    assert.deepEqual(formulaViewOf({ op: "union", terms: [{ attach: ["loc", "bag"] }, { ban: ["abilities"] }, { sys: "cid" }] }), {
      kind: "union",
      paths: ["loc", "bag"],
      bans: ["abilities"],
      sys: { cid: true, location: false, channel: false },
      hasAttach: true,
    });
    assert.deepEqual(formulaViewOf({ op: "union", terms: [{ attach: [] }] }), {
      kind: "union",
      paths: [],
      bans: [],
      sys: { cid: false, location: false, channel: false },
      hasAttach: true,
    });
  });

  it("setDeclFormula：ability_list 可挂 union（attach + ban），写入原样保留", () => {
    const t = makeAbilityTemplate();
    const m = modelOf(t);
    m.setDeclFormula("world", "abilities", { op: "union", terms: [{ attach: ["loc"] }, { ban: ["pool"] }] });
    assert.deepEqual((t.world.children as any).abilities, {
      valueType: "ability_list",
      formula: { op: "union", terms: [{ attach: ["loc"] }, { ban: ["pool"] }] },
    });
    const node = childAt(m.buildRootView("world"), "abilities") as DeclTerminalNode;
    assert.equal(node.derived, true);
    assert.deepEqual(node.formula, {
      kind: "union",
      paths: ["loc"],
      bans: ["pool"],
      sys: { cid: false, location: false, channel: false },
      hasAttach: true,
    });

    // string_list 同样可保留 ban 扣除路径
    m.setDeclFormula("world", "pool", { op: "union", terms: [{ attach: [] }, { ban: ["abilities"] }] });
    assert.deepEqual(unionBans((childAt(m.buildRootView("world"), "pool") as DeclTerminalNode).formula), ["abilities"]);
  });

  it("setDeclFormula：ability_list 拒绝 sys / expr；ban 路径须解析到列表类型末端或容器", () => {
    const m = modelOf(makeAbilityTemplate());
    m.setDeclFormula("character", "has_abilities", {
      op: "union",
      terms: [{ attach: [] }, { ban: ["attachabilities"] }],
    });

    const m2 = modelOf(makeAbilityTemplate());
    assert.throws(
      () => m2.setDeclFormula("character", "has_abilities", { op: "union", terms: [{ attach: [] }, { sys: "cid" }] }),
      /只服务对象侧 TAG 池/,
    );
    assert.throws(
      () => m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ attach: [] }, { sys: "cid" }] }),
      /只允许出现在 character 根/,
    );
    assert.throws(() => m2.setDeclFormula("world", "abilities", { expr: "1", binds: {} }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m2.setDeclFormula("world", "hp", { op: "union", terms: [{ attach: [] }] }), /string_list/);

    m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ attach: [] }, { ban: ["loc"] }] });
    assert.deepEqual(unionBans((childAt(m2.buildRootView("world"), "abilities") as DeclTerminalNode).formula), ["loc"]);
    assert.throws(() => m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ ban: ["nosuch"] }] }), /不可解析/);
    assert.throws(() => m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ ban: [""] }] }), /空路径/);
    assert.throws(
      () => m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ ban: ["loc.name"] }] }),
      /列表类型末端/,
    );
    assert.throws(
      () => m2.setDeclFormula("world", "abilities", { op: "union", terms: [{ attach: ["loc.name"] }] }),
      /容器\/数组声明/,
    );
  });

  it("setTypeDeclFormula：类型内 ability_list 可挂 union + ban，sys 项拒绝", () => {
    const t = makeAbilityTemplate();
    const m = modelOf(t);
    m.setTypeDeclFormula("item", "abilities", { op: "union", terms: [{ attach: [] }, { ban: ["pool"] }] });
    assert.deepEqual((t.types as any).item.children.abilities, {
      valueType: "ability_list",
      formula: { op: "union", terms: [{ attach: [] }, { ban: ["pool"] }] },
    });
    const item = m.buildTypesView().children[0] as TypeRootNode;
    const node = childAt(item, "abilities") as TypeDeclTerminalNode;
    assert.deepEqual(unionBans(node.formula), ["pool"]);

    assert.throws(
      () => m.setTypeDeclFormula("item", "abilities", { op: "union", terms: [{ attach: [] }, { sys: "cid" }] }),
      /sys/,
    );
    assert.throws(
      () => m.setTypeDeclFormula("item", "abilities", { op: "union", terms: [{ ban: ["rank"] }] }),
      /列表类型末端/,
    );
  });
});

// ---------------------------------------------------------------------------
// 类型声明内 formula 编辑（binds/paths 以类型根为基准）
// ---------------------------------------------------------------------------

describe("var-decl-model：类型内 formula 编辑", () => {
  it("expr 挂上（简写升级完整形）→ 视图从动；清空变回普通末端；binds 以类型根为基准", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setTypeDeclFormula("item", "count", { expr: "w + 1", binds: { w: "parts[*].w" } });
    assert.deepEqual((t.types as any).item.children.count, {
      valueType: "number",
      formula: { expr: "w + 1", binds: { w: "parts[*].w" } },
    });
    const view = m.buildTypesView();
    const item = view.children[0] as TypeRootNode;
    const count = childAt(item, "count") as TypeDeclTerminalNode;
    assert.equal(count.derived, true);
    assert.deepEqual(count.formula, { kind: "expr", expr: "w + 1", binds: { w: "parts[*].w" }, hasScan: false });

    m.setTypeDeclFormula("item", "count", null);
    assert.deepEqual((t.types as any).item.children.count, { valueType: "number" });
  });

  it("binds 可穿越嵌套数组元素解析（与服务端内联口径一致）；列表末端拒绝", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    // parts = {array:{type:part}} 嵌套数组：parts[*].w / parts[0].w 均可解析
    m.setTypeDeclFormula("item", "count", { expr: "w * 2", binds: { w: "parts[*].w" } });
    m.setTypeDeclFormula("item", "count", { expr: "w * 2", binds: { w: "parts[0].w" } });
    // string 末端可挂 expr、string 末端也可作 binds 目标（同一类型根内）
    m.setTypeDeclFormula("item", "note", { expr: "x", binds: { x: "count" } });
    assert.deepEqual((t.types as any).item.children.note, {
      valueType: "string",
      formula: { expr: "x", binds: { x: "count" } },
    });
    m.addTypeField("item", "", { name: "labels", valueType: "string_list" });
    m.setTypeDeclFormula("item", "count", { expr: "x", binds: { x: "note" } });
    assert.throws(() => m.setTypeDeclFormula("item", "count", { expr: "x + 1", binds: { x: "nosuch" } }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m.setTypeDeclFormula("item", "count", { expr: "1", binds: { x: "labels" } }), /number \/ string \/ boolean 末端/);
    assert.throws(() => m.setTypeDeclFormula("item", "labels", { expr: "1" }), /number \/ string \/ boolean 末端/);
  });

  it("union 仅 string_list 末端；attach 路径以类型根为基准解析到容器/数组；sys 项类型内一律拒", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addTypeField("item", "", { name: "attachtags", valueType: "string_list" });
    m.setTypeDeclFormula("item", "attachtags", { op: "union", terms: [{ attach: ["parts"] }] });
    assert.deepEqual((t.types as any).item.children.attachtags, {
      valueType: "string_list",
      formula: { op: "union", terms: [{ attach: ["parts"] }] },
    });
    assert.throws(() => m.setTypeDeclFormula("item", "count", { op: "union", terms: [{ attach: [] }] }), /string_list/);
    assert.throws(() => m.setTypeDeclFormula("item", "attachtags", { op: "union", terms: [{ attach: ["count"] }] }), /容器\/数组声明/);
    assert.throws(() => m.setTypeDeclFormula("item", "attachtags", { op: "union", terms: [{ sys: "cid" }] }), /只允许出现在 character 根/);
  });

  it("引用类型数组元素内的末端不开放（到其类型上编辑）；不可解析拒绝", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.setTypeDeclFormula("item", "parts[*].w", { expr: "1" }), /请到类型/);
    assert.throws(() => m.setTypeDeclFormula("item", "nosuch", { expr: "1" }), /不可解析/);
    assert.throws(() => m.setTypeDeclFormula("nosuch", "count", { expr: "1" }), /未声明/);
  });
});

// ---------------------------------------------------------------------------
// 含 scan 绑定的公式只读保护（scan 内部形状由服务端解析校验，模型只挡编辑）
// ---------------------------------------------------------------------------

describe("var-decl-model：含 scan 绑定的公式只读保护", () => {
  it("视图公式带 hasScan 标记，binds 保持原始 scan 对象（不转换）", () => {
    const m = modelOf(makeScanTemplate());
    const hp = childAt(m.buildRootView("world"), "hp") as DeclTerminalNode;
    assert.equal(hp.derived, true);
    const formula = hp.formula;
    assert.equal(formula?.kind, "expr");
    if (formula === null || formula.kind !== "expr") throw new Error("hp 应呈现 expr 公式视图");
    assert.equal(formula.hasScan, true);
    assert.equal(formula.expr, "base + bonus");
    assert.equal(formula.binds.base, "base");
    assert.deepEqual(formula.binds.bonus, {
      scan: { source: ["desc"], pattern: "stat_mod", target: "HP", base: "base" },
    });
  });

  it("formulaHasScan：scan 绑定 = true；纯路径 / union / 不可判别 = false", () => {
    assert.equal(formulaHasScan({ expr: "1", binds: { a: { scan: {} } } }), true);
    assert.equal(formulaHasScan({ expr: "1", binds: { a: "base" } }), false);
    assert.equal(formulaHasScan({ op: "union", terms: [] }), false);
    assert.equal(formulaHasScan(null), false);
    assert.equal(formulaHasScan("x"), false);
  });

  it("无关编辑后 getTemplate 仍逐字段保留 scan 绑定", () => {
    const t = makeScanTemplate();
    const m = modelOf(t);
    const before = (t.world.children as any).hp.formula.binds.bonus;
    m.addDecl("world", "", { name: "gold", valueType: "number" });
    const after = (m.getTemplate().world.children as any).hp.formula.binds.bonus;
    assert.equal(after, before);
    assert.deepEqual(after, { scan: { source: ["desc"], pattern: "stat_mod", target: "HP", base: "base" } });
  });

  it("setDeclFormula 对该末端（合法字符串公式 / null 清空）一律抛 scan 只读错误且副本不变", () => {
    const t = makeScanTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "1", binds: {} }), /含数值规则扫描绑定/);
    assert.throws(() => m.setDeclFormula("world", "hp", null), /含数值规则扫描绑定/);
    assert.equal(JSON.stringify(t), before);
  });

  it("setTypeDeclFormula 对类型内含 scan 的末端同样抛错且副本不变", () => {
    const t = makeScanTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    assert.throws(() => m.setTypeDeclFormula("item", "score", { expr: "1", binds: {} }), /含数值规则扫描绑定/);
    assert.throws(() => m.setTypeDeclFormula("item", "score", null), /含数值规则扫描绑定/);
    assert.equal(JSON.stringify(t), before);
  });

  it("纵深防护：新写入公式的 binds 内出现 scan 对象同样拒（不落成字符串路径）", () => {
    const m = modelOf(makeTemplate());
    assert.throws(
      () =>
        m.setDeclFormula("world", "hp", {
          expr: "x + 1",
          binds: { x: { scan: { source: ["loc.name"] } } },
        } as never),
      /含数值规则扫描绑定/,
    );
    assert.throws(
      () =>
        m.setTypeDeclFormula("item", "count", {
          expr: "x + 1",
          binds: { x: { scan: { source: ["note"] } } },
        } as never),
      /含数值规则扫描绑定/,
    );
  });
});

// ---------------------------------------------------------------------------
// get_buffs 内置算子（base 相对作用域；sources 相对属主根）
// ---------------------------------------------------------------------------

describe("var-decl-model：get_buffs 公式", () => {
  it("formulaViewOf：第三支默认 pattern = buff / target = null，结构化来源保留全部字段", () => {
    assert.deepEqual(
      formulaViewOf({
        op: "get_buffs",
        base: "origin",
        sources: [
          "equipments.head[*].effects",
          { path: "skills[*].effects", group: "buff", groupBy: "cid", groupPrefix: "p" },
        ],
      }),
      {
        kind: "get_buffs",
        base: "origin",
        sources: [
          "equipments.head[*].effects",
          { path: "skills[*].effects", group: "buff", groupBy: "cid", groupPrefix: "p" },
        ],
        pattern: "buff",
        target: null,
        hasStructuredSources: true,
      },
    );
    assert.deepEqual(
      formulaViewOf({ op: "get_buffs", base: "origin", sources: ["label"], pattern: "stat", target: "HP" }),
      {
        kind: "get_buffs",
        base: "origin",
        sources: ["label"],
        pattern: "stat",
        target: "HP",
        hasStructuredSources: false,
      },
    );
    // 形状残缺也不崩：base 兜底空串、sources 兜底空数组
    assert.deepEqual(formulaViewOf({ op: "get_buffs" }), {
      kind: "get_buffs",
      base: "",
      sources: [],
      pattern: "buff",
      target: null,
      hasStructuredSources: false,
    });
  });

  it("根级 setDeclFormula：只写契约字段、空 pattern/target 省略、结构化来源深拷贝保留", () => {
    const t = makeGetBuffsTemplate();
    const m = modelOf(t);
    const structured = { path: "skills[*].effects", group: "buff", groupBy: "cid" };
    m.setDeclFormula("world", "origin", {
      op: "get_buffs",
      base: " origin ",
      sources: [" equipments.head[*].effects ", structured],
    } as FormulaSpec & { extra?: number });
    assert.deepEqual((t.world.children as any).origin, {
      valueType: "number",
      formula: {
        op: "get_buffs",
        base: "origin",
        sources: ["equipments.head[*].effects", { path: "skills[*].effects", group: "buff", groupBy: "cid" }],
      },
    });
    // 结构化来源逐项拷贝：调用方对象被改写不波及落盘副本
    structured.group = "mutated";
    assert.equal((t.world.children as any).origin.formula.sources[1].group, "buff");

    // 视图第三支：默认 pattern / target、结构化来源标记
    const origin = childAt(m.buildRootView("world"), "origin") as DeclTerminalNode;
    assert.equal(origin.derived, true);
    assert.equal(origin.formula?.kind, "get_buffs");
    if (origin.formula === null || origin.formula.kind !== "get_buffs") throw new Error("origin 应呈现 get_buffs 视图");
    assert.equal(origin.formula.base, "origin");
    assert.equal(origin.formula.pattern, "buff");
    assert.equal(origin.formula.target, null);
    assert.equal(origin.formula.hasStructuredSources, true);

    // 显式 pattern / target 落盘并回显；契约外顶层字段丢弃
    m.setDeclFormula("world", "origin", {
      op: "get_buffs",
      base: "origin",
      sources: ["equipments.head[*].effects"],
      pattern: "stat_mod",
      target: "HP",
      extra: 1,
    } as FormulaSpec & { extra: number });
    assert.deepEqual((t.world.children as any).origin.formula, {
      op: "get_buffs",
      base: "origin",
      sources: ["equipments.head[*].effects"],
      pattern: "stat_mod",
      target: "HP",
    });

    // 清空
    m.setDeclFormula("world", "origin", null);
    assert.deepEqual((t.world.children as any).origin, { valueType: "number" });
  });

  it("根级 get_buffs：仅 number；base/来源/pattern/target 非法一律拒且副本不变", () => {
    const t = makeGetBuffsTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    const baseSpec: FormulaSpec = { op: "get_buffs", base: "origin", sources: ["equipments.head[*].effects"] };

    assert.throws(() => m.setDeclFormula("world", "label", baseSpec), /get_buffs 公式只能挂在 number 末端/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, base: "   " }), /base 须为非空路径字符串/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, base: "label" }), /number 末端/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, base: "nosuch" }), /number 末端/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, base: "world.origin" }), /相对属主根/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, sources: [] }), /sources 须为非空数组/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, sources: ["   "] }), /含空路径/);
    assert.throws(
      () => m.setDeclFormula("world", "origin", { ...baseSpec, sources: [{ group: "g" }] as never }),
      /带非空 path 的对象/,
    );
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, sources: ["world.equipments"] }), /相对属主根/);
    assert.throws(
      () => m.setDeclFormula("world", "origin", { ...baseSpec, sources: ["characters.foo"] }),
      /相对属主根/,
    );
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, sources: ["origin"] }), /string 末端/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, pattern: "  " }), /pattern 须为非空字符串/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, target: "" }), /target 须为非空字符串/);
    assert.throws(() => m.setDeclFormula("world", "origin", { ...baseSpec, target: 1 } as never), /target 须为非空字符串/);

    assert.equal(JSON.stringify(t), before);
  });

  it("内联元素作用域：base 相对最近元素结构根；sources 不做根内存在性否决（交服务端挂载校验）", () => {
    const t = makeGetBuffsTemplate();
    const m = modelOf(t);
    m.setDeclFormula("world", "slots[*].value", {
      op: "get_buffs",
      base: "power",
      sources: ["missing.path.at.root"],
    });
    assert.deepEqual((t.world.children as any).slots.array.children.value, {
      valueType: "number",
      formula: { op: "get_buffs", base: "power", sources: ["missing.path.at.root"] },
    });
    // 根作用域没有 power：能通过即证明 base 按元素结构根解析
    assert.throws(
      () => m.setDeclFormula("world", "slots[*].value", { op: "get_buffs", base: "nosuch", sources: ["label"] }),
      /number 末端/,
    );
  });

  it("类型内 get_buffs：base 以类型根 / 内联元素结构根为基准；sources 指向属主根不否决", () => {
    const t = makeGetBuffsTemplate();
    const m = modelOf(t);
    const structured = { path: "equipments.head[*].effects", groupBy: "cid" };
    m.setTypeDeclFormula("item", "origin", { op: "get_buffs", base: "origin", sources: ["skills[*].effects", structured] });
    assert.deepEqual((t.types as any).item.children.origin, {
      valueType: "number",
      formula: {
        op: "get_buffs",
        base: "origin",
        sources: ["skills[*].effects", { path: "equipments.head[*].effects", groupBy: "cid" }],
      },
    });

    // 内联元素内 base 相对元素结构根（item 根没有 power），根级 sources 路径也不在类型内否决
    m.setTypeDeclFormula("item", "inline[*].value", {
      op: "get_buffs",
      base: "power",
      sources: ["equipments.head[*].effects"],
    });
    assert.deepEqual((t.types as any).item.children.inline.array.children.value, {
      valueType: "number",
      formula: { op: "get_buffs", base: "power", sources: ["equipments.head[*].effects"] },
    });

    assert.throws(
      () => m.setTypeDeclFormula("item", "label", { op: "get_buffs", base: "origin", sources: ["x"] }),
      /get_buffs 公式只能挂在 number 末端/,
    );
    assert.throws(
      () => m.setTypeDeclFormula("item", "origin", { op: "get_buffs", base: "nosuch", sources: ["x"] }),
      /number 末端/,
    );
    assert.throws(
      () => m.setTypeDeclFormula("item", "origin", { op: "get_buffs", base: "label", sources: ["x"] }),
      /number 末端/,
    );
    assert.throws(
      () => m.setTypeDeclFormula("item", "origin", { op: "get_buffs", base: "origin", sources: ["world.x"] }),
      /相对属主根/,
    );
  });

  it("get_buffs 不触发 scan 只读锁（formulaHasScan = false），已有 get_buffs 可反复编辑", () => {
    assert.equal(formulaHasScan({ op: "get_buffs", base: "origin", sources: ["label"] }), false);
    const t = makeGetBuffsTemplate();
    const m = modelOf(t);
    m.setDeclFormula("world", "origin", { op: "get_buffs", base: "origin", sources: ["label"] });
    m.setDeclFormula("world", "origin", { op: "get_buffs", base: "origin", sources: ["skills[*].effects"] });
    assert.deepEqual((t.world.children as any).origin.formula.sources, ["skills[*].effects"]);
    m.setDeclFormula("world", "origin", null);
    assert.equal((t.world.children as any).origin.formula, undefined);
  });
});

// ---------------------------------------------------------------------------
// dice_sum 公式算子（string 末端 / 规范化 / 作用域校验 / scan 只读锁豁免）
// ---------------------------------------------------------------------------

function makeDiceSumTemplate(): any {
  return {
    world: {
      children: {
        summary: "string",
        count: "number",
        direct_dice: "string",
        direct_list: "string_list",
        bad_list: "number_list",
        equipment: {
          array: {
            children: {
              bonus_dice: "string",
              bonus_list: "string_list",
              applies_to: "ability_list",
              tags: "tag_list",
              element: "string",
              power: "number",
              non_scalar: "string_list",
            },
          },
        },
        statuses: {
          map: {
            children: {
              dice: "string",
              summary: "string",
              note: "string",
            },
          },
        },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      },
    },
    types: {
      DamageBonus: {
        children: {
          total: "string",
          amount: "number",
          inline: {
            array: {
              children: {
                dice: "string",
              },
            },
          },
        },
      },
    },
  };
}

describe("dice_sum 公式算子", () => {
  it("formulaViewOf 解析默认/显式字段与异常兜底", () => {
    assert.deepEqual(
      formulaViewOf({
        op: "dice_sum",
        paths: ["equipment[*]"],
        dice_field: "bonus_dice",
        ability_field: "applies_to",
        abilities: ["melee_attack"],
        filter_field: "element",
        filter_value: "fire",
        include_unscoped: false,
      }),
      {
        kind: "dice_sum",
        paths: ["equipment[*]"],
        diceField: "bonus_dice",
        abilityField: "applies_to",
        abilities: ["melee_attack"],
        filterField: "element",
        filterValue: "fire",
        includeUnscoped: false,
      },
    );
    assert.deepEqual(
      formulaViewOf({
        op: "dice_sum",
        paths: ["direct_dice"],
      }),
      {
        kind: "dice_sum",
        paths: ["direct_dice"],
        diceField: null,
        abilityField: null,
        abilities: [],
        filterField: null,
        filterValue: null,
        includeUnscoped: true,
      },
    );
    assert.deepEqual(
      formulaViewOf({
        op: "dice_sum",
        paths: ["equipment[*]"],
        filter_field: "enabled",
        filter_value: false,
      }),
      {
        kind: "dice_sum",
        paths: ["equipment[*]"],
        diceField: null,
        abilityField: null,
        abilities: [],
        filterField: "enabled",
        filterValue: false,
        includeUnscoped: true,
      },
    );
    assert.deepEqual(formulaViewOf({ op: "dice_sum" }), {
      kind: "dice_sum",
      paths: [],
      diceField: null,
      abilityField: null,
      abilities: [],
      filterField: null,
      filterValue: null,
      includeUnscoped: true,
    });
  });

  it("根级 setDeclFormula：合法配置落盘、视图回显与清空", () => {
    const t = makeDiceSumTemplate();
    const m = modelOf(t);

    m.setDeclFormula("world", "summary", {
      op: "dice_sum",
      paths: [" equipment[*] "],
      dice_field: " bonus_dice ",
      ability_field: " applies_to ",
      abilities: [" melee_attack ", "melee_attack", "ranged_attack"],
      filter_field: " element ",
      filter_value: "fire",
      include_unscoped: true,
      extra: 1,
    } as FormulaSpec & { extra?: number });
    assert.deepEqual((t.world.children as any).summary, {
      valueType: "string",
      formula: {
        op: "dice_sum",
        paths: ["equipment[*]"],
        dice_field: "bonus_dice",
        ability_field: "applies_to",
        abilities: ["melee_attack", "ranged_attack"],
        filter_field: "element",
        filter_value: "fire",
      },
    });

    const view = childAt(m.buildRootView("world"), "summary") as DeclTerminalNode;
    assert.equal(view.derived, true);
    assert.deepEqual(view.formula, {
      kind: "dice_sum",
      paths: ["equipment[*]"],
      diceField: "bonus_dice",
      abilityField: "applies_to",
      abilities: ["melee_attack", "ranged_attack"],
      filterField: "element",
      filterValue: "fire",
      includeUnscoped: true,
    });

    // 省略 dice_field 直接收集 string / string_list 末端，include_unscoped: false 显式输出
    m.setDeclFormula("world", "summary", {
      op: "dice_sum",
      paths: ["direct_dice", "direct_list"],
      include_unscoped: false,
    });
    assert.deepEqual((t.world.children as any).summary.formula, {
      op: "dice_sum",
      paths: ["direct_dice", "direct_list"],
      include_unscoped: false,
    });

    m.setDeclFormula("world", "summary", null);
    assert.deepEqual((t.world.children as any).summary, { valueType: "string" });
  });

  it("根级 dice_sum 校验：非 string / 空路径 / 跨根前缀 / 通配字段 / 孤立 filter_value / 路径与字段类型", () => {
    const t = makeDiceSumTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);

    assert.throws(
      () => m.setDeclFormula("world", "count", { op: "dice_sum", paths: ["direct_dice"] }),
      /dice_sum 公式只能挂在 string 末端/,
    );
    assert.throws(() => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: [] }), /paths 须为非空数组/);
    assert.throws(() => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["  "] }), /含空路径/);
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["world.direct_dice"] }),
      /相对属主根/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["characters.foo"] }),
      /相对属主根/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["equipment[*]"], dice_field: "a[*].b" }),
      /通配段 "\*"/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["equipment[*]"], dice_field: "world.x" }),
      /相对属主根/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["equipment[*]"], filter_value: "fire" }),
      /filter_value 必须与 filter_field 同时使用/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["bad_list"] }),
      /string 或 string_list 末端/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["equipment"], dice_field: "bonus_dice" }),
      /容器声明/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["equipment[*]"], dice_field: "power" }),
      /string 或 string_list 末端/,
    );
    assert.throws(
      () =>
        m.setDeclFormula("world", "summary", {
          op: "dice_sum",
          paths: ["equipment[*]"],
          dice_field: "bonus_dice",
          ability_field: "tags",
        }),
      /ability_list 或 string_list 末端/,
    );
    assert.throws(
      () =>
        m.setDeclFormula("world", "summary", {
          op: "dice_sum",
          paths: ["equipment[*]"],
          dice_field: "bonus_dice",
          filter_field: "non_scalar",
        }),
      /标量末端/,
    );
    assert.throws(
      () => m.setDeclFormula("world", "summary", { op: "dice_sum", paths: ["direct_dice"], abilities: ["  "] }),
      /空白能力名/,
    );
    assert.equal(JSON.stringify(t), before);
  });

  it("元素作用域与类型内 dice_sum：跳过属主根路径解析；formulaHasScan = false", () => {
    assert.equal(formulaHasScan({ op: "dice_sum", paths: ["equipment[*]"], dice_field: "bonus_dice" }), false);
    const t = makeDiceSumTemplate();
    const m = modelOf(t);

    m.setDeclFormula("world", "statuses[*].summary", {
      op: "dice_sum",
      paths: ["unmounted.path[*]"],
      dice_field: "bonus_dice",
      filter_field: "element",
    });
    assert.deepEqual((t.world.children as any).statuses.map.children.summary, {
      valueType: "string",
      formula: {
        op: "dice_sum",
        paths: ["unmounted.path[*]"],
        dice_field: "bonus_dice",
        filter_field: "element",
      },
    });

    m.setTypeDeclFormula("DamageBonus", "total", {
      op: "dice_sum",
      paths: ["equipment[*]"],
      dice_field: "bonus_dice",
      filter_field: "element",
      filter_value: "fire",
      include_unscoped: false,
    });
    assert.deepEqual((t.types as any).DamageBonus.children.total, {
      valueType: "string",
      formula: {
        op: "dice_sum",
        paths: ["equipment[*]"],
        dice_field: "bonus_dice",
        filter_field: "element",
        filter_value: "fire",
        include_unscoped: false,
      },
    });

    assert.throws(
      () => m.setTypeDeclFormula("DamageBonus", "amount", { op: "dice_sum", paths: ["equipment[*]"] }),
      /dice_sum 公式只能挂在 string 末端/,
    );
    assert.throws(
      () => m.setTypeDeclFormula("DamageBonus", "total", { op: "dice_sum", paths: ["world.x"] }),
      /相对属主根/,
    );
  });
});

// ---------------------------------------------------------------------------
// 保存载荷
// ---------------------------------------------------------------------------

describe("var-decl-model：保存载荷", () => {
  it("getTemplate 返回编辑后的模板工作副本本体", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "gold", valueType: "number" });
    assert.equal(m.getTemplate(), t);
    assert.equal((m.getTemplate().world.children as any).gold, "number");
  });

  it("保存载荷不含框架声明（显示注入不物化进模板 JSON）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("character", "", { name: "mp", valueType: "number" });
    const out = m.getTemplate();
    assert.deepEqual(Object.keys(out.character.children), ["attachtags", "has_tag", "mood", "str", "double_str", "gear", "mp"]);
    assert.deepEqual(Object.keys(out.world.children), ["hp", "pool", "loc", "bag"]);
  });
});

// ---------------------------------------------------------------------------
// 框架声明并入（系统树形态定权限：末端只读锁 / 沿途路径可扩展）
// ---------------------------------------------------------------------------

describe("var-decl-model：框架声明并入", () => {
  it("character 根视图 = 系统核心末端只读 + 系统沿途容器/数组可扩展；作者子树原序随后", () => {
    const m = modelOf(makeTemplate());
    const view = m.buildRootView("character");
    assert.deepEqual(view.children.map((n) => n.key), [...SYSTEM_KEYS, "attachtags", "has_tag", "mood", "str", "double_str", "gear"]);

    // 系统核心末端：systemTerminal 标记 + 全部操作禁用
    const name = childAt(view, "name") as DeclTerminalNode;
    assert.equal(name.kind, "declTerminal");
    assert.equal(name.valueType, "string");
    assert.equal(name.system, true);
    assert.equal(name.systemTerminal, true);
    assert.equal(name.systemPath, false);
    assert.equal(name.canDelete, false);
    assert.equal(name.canRename, false);
    assert.equal(name.canChangeType, false);
    assert.equal(name.canAddChild, false);
    const timer = childAt(view, "timer") as DeclTerminalNode;
    assert.equal(timer.systemTerminal, true);
    assert.equal(timer.system, true);
    assert.equal(timer.valueType, "number");

    // 系统沿途容器：自身不可删/改名/改型，但开放新增子节点（普通节点外观）
    const location = childAt(view, "location") as DeclContainerNode;
    assert.equal(location.kind, "declContainer");
    assert.equal(location.system, false, "system 仅标记系统核心末端");
    assert.equal(location.systemTerminal, false);
    assert.equal(location.systemPath, true);
    assert.equal(location.canDelete, false);
    assert.equal(location.canRename, false);
    assert.equal(location.canChangeType, false);
    assert.equal(location.canAddChild, true);
    assert.deepEqual(location.children.map((n) => n.key), ["name"]);
    const locationName = location.children[0] as DeclTerminalNode;
    assert.equal(locationName.systemTerminal, true);
    assert.equal(locationName.canDelete, false);

    // relations = 框架结构化数组（declArray；元素结构内联）：沿途路径可扩展
    const relations = childAt(view, "relations") as DeclArrayNode;
    assert.equal(relations.kind, "declArray");
    assert.equal(relations.elementType, null);
    assert.deepEqual(
      (relations.children ?? []).map((n) => n.key),
      ["cid", "name", "impression"],
      "框架数组元素结构内联展开（与 /api/framework 的下发形态一致）",
    );
    assert.equal(relations.system, false);
    assert.equal(relations.systemTerminal, false);
    assert.equal(relations.systemPath, true);
    assert.equal(relations.canDelete, false);
    assert.equal(relations.canAddChild, true);
    for (const c of relations.children as DeclTerminalNode[]) {
      assert.equal(c.systemTerminal, true);
      assert.equal(c.canDelete, false);
    }

    // 作者子树不受影响：普通作者节点，必需声明保护不变
    const mood = childAt(view, "mood") as DeclTerminalNode;
    assert.equal(mood.system, false);
    assert.equal(mood.systemTerminal, false);
    assert.equal(mood.systemPath, false);
    assert.equal(mood.canDelete, true);
    assert.equal(mood.canRename, true);
    const hasTag = childAt(view, "has_tag") as DeclTerminalNode;
    assert.equal(hasTag.system, false);
    assert.equal(hasTag.canDelete, false);

    // world 根 = 框架 time（系统沿途容器）+ 作者子树
    const wview = m.buildRootView("world");
    assert.deepEqual(wview.children.map((n) => n.key), ["time", "hp", "pool", "loc", "bag"]);
    const time = childAt(wview, "time") as DeclContainerNode;
    assert.equal(time.systemTerminal, false);
    assert.equal(time.systemPath, true);
    assert.equal(time.canDelete, false);
    assert.equal(time.canAddChild, true);
    const timeClock = (childAt({ children: time.children }, "clock") as DeclTerminalNode);
    assert.equal(timeClock.systemTerminal, true);
    for (const n of wview.children.slice(1)) {
      assert.equal((n as DeclTerminalNode).systemTerminal, false);
      assert.equal((n as DeclTerminalNode).systemPath, false);
    }
  });

  it("系统核心末端禁止 addDecl/deleteDecl/renameDecl/changeDeclType/setDeclFormula，副本不被波及", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    assert.throws(() => m.addDecl("character", "cid", { name: "x", valueType: "number" }), /系统核心末端/);
    assert.throws(() => m.addDecl("character", "location.name", { name: "x", valueType: "number" }), /系统核心末端/);
    assert.throws(() => m.addDecl("world", "time.clock", { name: "x", valueType: "number" }), /系统核心末端/);
    assert.throws(() => m.deleteDecl("character", "name"), /系统核心末端/);
    assert.throws(() => m.deleteDecl("character", "location.name"), /系统核心末端/);
    assert.throws(() => m.deleteDecl("character", "relations[*].name"), /系统核心末端/);
    assert.throws(() => m.renameDecl("character", "name", "x"), /系统核心末端/);
    assert.throws(() => m.renameDecl("character", "cid", "id"), /系统核心末端/);
    assert.throws(() => m.deleteDecl("world", "time.clock"), /系统核心末端/);
    assert.throws(() => m.renameDecl("world", "time.clock", "minutes"), /系统核心末端/);
    assert.throws(() => m.changeDeclType("world", "time.clock", { kind: "terminal", valueType: "string" }), /系统核心末端/);
    assert.throws(() => m.changeDeclType("character", "timer", { kind: "terminal", valueType: "string" }), /系统核心末端/);
    assert.throws(() => m.setDeclFormula("character", "level.current", null), /系统核心末端/);
    assert.throws(() => m.setDeclFormula("character", "timer", null), /系统核心末端/);
    assert.equal(JSON.stringify(t), before);
  });

  it("系统沿途容器/数组：稀疏物化作者分叉，绝不复制系统末端进模板", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("character", "location", { name: "region", valueType: "string" });
    assert.deepEqual((t.character.children as any).location, { children: { region: "string" } });
    m.addDecl("character", "relations[*]", { name: "favor", valueType: "number" });
    assert.deepEqual((t.character.children as any).relations, { array: { children: { favor: "number" } } });
    // 系统内联数组也可直接以数组键为容器路径新增元素字段
    m.addDecl("character", "relations", { name: "trust", valueType: "number" });
    assert.deepEqual((t.character.children as any).relations, {
      array: { children: { favor: "number", trust: "number" } },
    });
    // 系统沿途容器 level / 系统数组 tools 同口径（稀疏物化）
    m.addDecl("character", "level", { name: "cap", valueType: "number" });
    assert.deepEqual((t.character.children as any).level, { children: { cap: "number" } });
    m.addDecl("character", "tools[*]", { name: "durability", valueType: "number" });
    assert.deepEqual((t.character.children as any).tools, { array: { children: { durability: "number" } } });
    m.addDecl("world", "time", { name: "season", valueType: "string" });
    assert.deepEqual((t.world.children as any).time, { children: { season: "string" } });

    // 系统末端 / 系统子键绝不复制进作者模板（上面逐节点 deepEqual 已钉死：location 只剩 region、relations 只剩 favor、time 只剩 season）
    assert.deepEqual(Object.keys((t.character.children as any).location.children), ["region"]);
    assert.deepEqual(Object.keys((t.character.children as any).relations.array.children), ["favor", "trust"]);
    assert.deepEqual(Object.keys((t.character.children as any).level.children), ["cap"]);
    assert.deepEqual(Object.keys((t.character.children as any).tools.array.children), ["durability"]);
    assert.deepEqual(Object.keys((t.world.children as any).time.children), ["season"]);

    // 视图：同名系统节点只出现一次，作者扩展子节点排系统子节点之后
    const view = m.buildRootView("character");
    assert.equal(view.children.filter((n) => n.key === "location").length, 1);
    const location = childAt(view, "location") as DeclContainerNode;
    assert.deepEqual(location.children.map((n) => n.key), ["name", "region"]);
    assert.equal((location.children[0] as DeclTerminalNode).systemTerminal, true);
    assert.equal((location.children[1] as DeclTerminalNode).systemTerminal, false);
    assert.equal((location.children[1] as DeclTerminalNode).canDelete, true);
    const relations = childAt(view, "relations") as DeclArrayNode;
    assert.deepEqual((relations.children ?? []).map((n) => n.key), ["cid", "name", "impression", "favor", "trust"]);
    const level = childAt(view, "level") as DeclContainerNode;
    assert.deepEqual(level.children.map((n) => n.key), ["current", "upgraded", "cap"]);
    const tools = childAt(view, "tools") as DeclArrayNode;
    assert.deepEqual((tools.children ?? []).map((n) => n.key), ["name", "methods", "list", "durability"]);
    const wview = m.buildRootView("world");
    const time = childAt(wview, "time") as DeclContainerNode;
    assert.deepEqual(time.children.map((n) => n.key).slice(-1), ["season"]);
    assert.deepEqual(time.children.map((n) => n.key).slice(0, 1), ["clock"]);
  });

  it("同名系统子键冲突拒绝；系统末端下的新增拒绝", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.addDecl("character", "location", { name: "name", valueType: "string" }), /同名冲突/);
    assert.throws(() => m.addDecl("character", "relations[*]", { name: "cid", valueType: "string" }), /同名冲突/);
    assert.throws(() => m.addDecl("world", "time", { name: "clock", valueType: "number" }), /同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "name", valueType: "string" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "location", kind: "struct" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "timer", valueType: "number" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "isPlayer", valueType: "boolean" }), /框架声明同名冲突/);
    // gender/age/personality/location.level 已移出系统末端：根级作者声明放行
    m.addDecl("character", "", { name: "gender", valueType: "string" });
    m.addDecl("character", "", { name: "personality", valueType: "string" });
    m.addDecl("character", "location", { name: "level", valueType: "number" });
  });

  it("删空最后一个作者分叉后自动回剪空系统沿途壳（保持模板稀疏）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("character", "location", { name: "region", valueType: "string" });
    m.deleteDecl("character", "location.region");
    assert.equal(Object.hasOwn(t.character.children as any, "location"), false, "空容器壳回剪");

    m.addDecl("character", "relations[*]", { name: "favor", valueType: "number" });
    m.addDecl("character", "relations[*]", { name: "trust", valueType: "number" });
    m.deleteDecl("character", "relations[*].favor");
    assert.deepEqual((t.character.children as any).relations, { array: { children: { trust: "number" } } });
    m.deleteDecl("character", "relations[*].trust");
    assert.equal(Object.hasOwn(t.character.children as any, "relations"), false, "空内联数组壳回剪");

    // 世界：time 下作者分叉删空后整壳回剪
    m.addDecl("world", "time", { name: "season", valueType: "string" });
    m.addDecl("world", "time", { name: "weather", valueType: "string" });
    m.deleteDecl("world", "time.season");
    assert.deepEqual((t.world.children as any).time, { children: { weather: "string" } });
    m.deleteDecl("world", "time.weather");
    assert.equal(Object.hasOwn(t.world.children as any, "time"), false);

    // 作者自有空容器不受回剪影响（只回剪系统沿途壳）
    m.addDecl("character", "", { name: "mood_box", kind: "struct" });
    m.addDecl("character", "mood_box", { name: "note", valueType: "string" });
    m.deleteDecl("character", "mood_box.note");
    assert.deepEqual((t.character.children as any).mood_box, { children: {} });
  });

  it("系统沿途容器/数组自身拒删/改名/改型/键表/数组选项", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    assert.throws(() => m.deleteDecl("character", "location"), /系统沿途路径/);
    assert.throws(() => m.deleteDecl("character", "relations"), /系统沿途路径/);
    assert.throws(() => m.deleteDecl("world", "time"), /系统沿途路径/);
    assert.throws(() => m.renameDecl("character", "location", "place"), /系统沿途路径/);
    assert.throws(() => m.renameDecl("character", "relations", "links"), /系统沿途路径/);
    assert.throws(() => m.changeDeclType("character", "location", { kind: "terminal", valueType: "string" }), /系统沿途路径/);
    assert.throws(() => m.changeDeclType("character", "relations", { kind: "arrayInline" }), /系统沿途路径/);
    assert.throws(() => m.updateMapKeys("character", "level", ["a"]), /系统沿途路径/);
    assert.throws(() => m.setArrayOptions("character", "relations", { maxItems: 2, overflow: "reject" }), /系统沿途路径/);
    assert.equal(JSON.stringify(t), before);
  });

  it("作者 formula 可绑系统 number 末端与系统沿途下的作者扩展末端（union attach 可指系统容器/数组）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setDeclFormula("character", "str", { expr: "lv * 2", binds: { lv: "level.current" } });
    assert.deepEqual((t.character.children as any).str, {
      valueType: "number",
      formula: { expr: "lv * 2", binds: { lv: "level.current" } },
    });
    // 系统沿途容器下的作者扩展末端：可作 binds 目标
    m.addDecl("character", "location", { name: "danger", valueType: "number" });
    m.setDeclFormula("character", "str", { expr: "lv + dg", binds: { lv: "level.current", dg: "location.danger" } });
    assert.deepEqual((t.character.children as any).str.formula, {
      expr: "lv + dg",
      binds: { lv: "level.current", dg: "location.danger" },
    });
    // world.time 下作者扩展末端同样可绑
    m.addDecl("world", "time", { name: "season_id", valueType: "number" });
    m.setDeclFormula("world", "hp", { expr: "sid", binds: { sid: "time.season_id" } });
    assert.deepEqual((t.world.children as any).hp, {
      valueType: "number",
      formula: { expr: "sid", binds: { sid: "time.season_id" } },
    });
    m.setDeclFormula("character", "has_tag", { op: "union", terms: [{ attach: ["gear", "location", "relations"] }] });
    assert.deepEqual((t.character.children as any).has_tag.formula, { op: "union", terms: [{ attach: ["gear", "location", "relations"] }] });
    // 系统 string / boolean 末端可作为 binds 目标（新增 boolean 末端也可挂 expr）
    m.setDeclFormula("character", "str", { expr: "x", binds: { x: "name" } });
    assert.deepEqual((t.character.children as any).str.formula, { expr: "x", binds: { x: "name" } });
    m.setDeclFormula("character", "str", { expr: "x + 1", binds: { x: "acted" } });
    m.addDecl("character", "", { name: "is_ready", valueType: "boolean" });
    m.setDeclFormula("character", "is_ready", { expr: "str > 0 && acted", binds: { str: "str", acted: "acted" } });
    assert.deepEqual((t.character.children as any).is_ready, {
      valueType: "boolean",
      formula: { expr: "str > 0 && acted", binds: { str: "str", acted: "acted" } },
    });
  });
});

describe("var-decl-model：mergeRawDeclChildren 深合并原语", () => {
  it("系统键序在前、作者新增键原序随后；不 mutate 入参、不复制系统末端", () => {
    const fw = { a: "number", b: { children: { x: "number" } }, c: { array: { children: { i: "string" } } } };
    const author = {
      b: { children: { y: "string" } },
      c: { array: { children: { j: "number" } }, maxItems: 3, overflow: "reject" },
      d: "boolean",
    };
    const fwCopy = JSON.parse(JSON.stringify(fw));
    const authorCopy = JSON.parse(JSON.stringify(author));
    const merged = mergeRawDeclChildren(fw, author) as any;
    assert.deepEqual(Object.keys(merged), ["a", "b", "c", "d"]);
    assert.equal(merged.a, "number");
    assert.deepEqual(merged.b, { children: { x: "number", y: "string" } }, "同名容器递归合并（系统子键在前）");
    assert.deepEqual(merged.c, {
      array: { children: { i: "string", j: "number" } },
      maxItems: 3,
      overflow: "reject",
    }, "同名内联数组递归合并并保留作者属性");    assert.equal(merged.d, "boolean");
    assert.deepEqual(fw, fwCopy, "不 mutate 系统声明");
    assert.deepEqual(author, authorCopy, "不 mutate 作者声明");
    assert.notEqual(merged.b, author.b);
  });

  it("同名系统末端 / 异形声明一律以系统契约为准；不可判别的系统声明按作者声明呈现", () => {
    const fw = { t: "number", c: { children: {} }, arr: { array: { type: "T" } } };
    const author = { t: { valueType: "string" }, c: "string", arr: { array: { children: {} } } };
    const merged = mergeRawDeclChildren(fw, author) as any;
    assert.equal(merged.t, "number");
    assert.deepEqual(merged.c, { children: {} });
    assert.deepEqual(merged.arr, { array: { type: "T" } });
    assert.deepEqual(mergeRawDeclChildren({}, author), { t: { valueType: "string" }, c: "string", arr: { array: { children: {} } } });
  });
});

// ---------------------------------------------------------------------------
// map（键值映射）与 number_list：声明投影 / 新增 / 键表 / 改名 / 改型 / 破坏性预检
// ---------------------------------------------------------------------------

/**
 * 映射模板：world.resources = 开放动态键（引用类型 resource）、world.traits = 封闭
 * 定键 HP/MP、world.flags = 内联元素结构；类型区 holder 内含 array/map 引用 item 的
 * 嵌套字段（验证类型改名的引用同步改写）。
 */
function makeMapTemplate() {
  return {
    world: {
      children: {
        nums: "number_list",
        flags: { map: { children: { on: "boolean", note: "string" } } },
        resources: { map: { type: "resource" } },
        traits: { map: { type: "resource", keys: ["HP", "MP"] } },
        bag: { array: { type: "item" } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        stats: { children: { HP: { children: { current: "number", max: "number" } } } },
        vitals: { map: { type: "resource" }, required: true as const },
      },
    },
    types: {
      item: { children: { count: "number", note: "string" } },
      resource: { children: { current: "number", max: "number", origin: "number" } },
      holder: {
        children: {
          items: { array: { type: "item" } },
          index: { map: { type: "item" } },
        },
      },
    },
  };
}

describe("var-decl-model：map 与 number_list 声明", () => {
  it("number_list：简写判别、默认值、视图与新增", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    assert.deepEqual(classifyRawDecl("number_list"), {
      kind: "terminal",
      valueType: "number_list",
      formula: undefined,
      required: false,
      secondary: false,
      routing: [],
    });
    assert.deepEqual(defaultValueFor("number_list"), []);
    const node = childAt(m.buildRootView("world"), "nums") as DeclTerminalNode;
    assert.equal(node.kind, "declTerminal");
    assert.equal(node.valueType, "number_list");
    m.addDecl("world", "", { name: "scores", valueType: "number_list" });
    assert.equal((t.world.children as any).scores, "number_list");
  });

  it("classifyRawDecl：map = {type|children, keys?}；不可判别形状 = null", () => {
    const elementChildren = { a: "number" };
    assert.deepEqual(classifyRawDecl({ map: { children: elementChildren } }), {
      kind: "map",
      elementType: undefined,
      elementChildren,
      keys: null,
      required: false,
      secondary: false,
      activeWhen: null,
    });
    assert.deepEqual(classifyRawDecl({ map: { type: "resource", keys: ["A", "B"] } }), {
      kind: "map",
      elementType: "resource",
      elementChildren: undefined,
      keys: ["A", "B"],
      required: false,
      secondary: false,
      activeWhen: null,
    });
    assert.equal(classifyRawDecl({ map: {} }), null);
    assert.equal(classifyRawDecl({ map: { type: "resource" }, children: {} }).kind, "map");
  });

  it("视图投影：declMap 的 elementType / keys / 内联元素字段经 `[*]` 路径", () => {
    const m = modelOf(makeMapTemplate());
    const view = m.buildRootView("world");

    const resources = childAt(view, "resources") as DeclMapNode;
    assert.equal(resources.kind, "declMap");
    assert.equal(resources.elementType, "resource");
    assert.equal(resources.keys, null);
    assert.equal(resources.children, undefined, "引用类型映射不展开元素字段");
    assert.equal(resources.canDelete, true);
    assert.equal(resources.system, false);

    const traits = childAt(view, "traits") as DeclMapNode;
    assert.deepEqual(traits.keys, ["HP", "MP"]);

    const flags = childAt(view, "flags") as DeclMapNode;
    assert.equal(flags.elementType, null);
    assert.deepEqual(
      flags.children!.map((n) => [n.key, n.path, (n as DeclTerminalNode).valueType]),
      [
        ["on", "flags[*].on", "boolean"],
        ["note", "flags[*].note", "string"],
      ],
    );
  });

  it("类型区 projection：typeDeclMap（引用类型 / 内联元素结构）", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.addType("bagType");
    m.addTypeField("bagType", "", { name: "index", kind: "mapInline", keys: ["A"] });
    m.addTypeField("bagType", "", { name: "note", kind: "map", typeName: "item" });
    // 内联 map 元素结构可经 [*] 路径增删字段（与内联数组同口径）
    m.addTypeField("bagType", "index[*]", { name: "score", valueType: "number" });
    assert.equal(((t.types as any).bagType.children as any).index.map.children.score, "number");

    const types = m.buildTypesView();
    const holder = types.children.find((n) => n.key === "holder") as TypeRootNode;
    const indexMap = childAt(holder, "index") as TypeDeclMapNode;
    assert.equal(indexMap.kind, "typeDeclMap");
    assert.equal(indexMap.typeName, "holder");
    assert.equal(indexMap.elementType, "item");
    assert.equal(indexMap.keys, null);
    assert.equal(indexMap.children, undefined);

    const bagType = types.children.find((n) => n.key === "bagType") as TypeRootNode;
    const inlineMap = childAt(bagType, "index") as TypeDeclMapNode;
    assert.equal(inlineMap.elementType, null);
    assert.deepEqual(inlineMap.keys, ["A"]);
    assert.deepEqual(inlineMap.children!.map((n) => [n.key, n.path]), [["score", "index[*].score"]]);
    const refMap = childAt(bagType, "note") as TypeDeclMapNode;
    assert.equal(refMap.elementType, "item");
    // 类型内 formula 编辑可穿越内联 map 的 [*] 段
    m.setTypeDeclFormula("bagType", "index[*].score", { expr: "1", binds: {} });
    assert.deepEqual(((t.types as any).bagType.children as any).index.map.children.score, {
      valueType: "number",
      formula: { expr: "1", binds: {} },
    });
    m.removeTypeField("bagType", "index[*].score");
    assert.deepEqual(((t.types as any).bagType.children as any).index.map.children, {});
    assert.throws(() => m.addTypeField("bagType", "note[*]", { name: "x", valueType: "number" }), /引用类型映射/);
  });

  it("addDecl：map 引用类型 / mapInline / 封闭 keys 校验与落盘（含内联元素结构新增）", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "res2", kind: "map", typeName: "resource", keys: ["HP", "MP"] });
    assert.deepEqual((t.world.children as any).res2, { map: { type: "resource", keys: ["HP", "MP"] } });
    m.addDecl("world", "", { name: "open2", kind: "mapInline" });
    assert.deepEqual((t.world.children as any).open2, { map: { children: {} } });
    // 空 keys 数组 = 开放动态键（不写 keys）
    m.addDecl("world", "", { name: "open3", kind: "mapInline", keys: [] });
    assert.deepEqual((t.world.children as any).open3, { map: { children: {} } });
    // 内联元素结构可经 [*] 路径加字段
    m.addDecl("world", "flags[*]", { name: "extra", valueType: "number" });
    assert.equal((t.world.children as any).flags.map.children.extra, "number");
    assert.deepEqual(classifyRawDecl((t.world.children as any).flags).keys, null);

    assert.throws(() => m.addDecl("world", "", { name: "bad", kind: "map", typeName: "ghost" }), /未声明/);
    assert.throws(
      () => m.addDecl("world", "", { name: "dup", kind: "mapInline", keys: ["a", "a"] }),
      /重复键 "a"/,
    );
    for (const key of ["value", "tags", "formula", "a.b", "a[0]", "0", "*", ""]) {
      assert.throws(
        () => m.addDecl("world", "", { name: "badkey", kind: "mapInline", keys: [key] }),
        /动态键名|重复键/,
      );
    }
    assert.throws(
      () => m.addDecl("world", "resources[*]", { name: "x", valueType: "number" }),
      /引用类型数组\/映射/,
    );
    assert.throws(() => m.addDecl("world", "resources", { name: "x", valueType: "number" }), /不是普通容器/);
    assert.throws(() => m.addDecl("character", "vitals", { name: "x", valueType: "number" }), /不是普通容器/);
  });

  it("updateMapKeys：非空写入 / null 与 [] 转开放 / 非法键拒绝 / 引用类型亦可编辑", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.updateMapKeys("world", "flags", ["note", "on"]);
    assert.deepEqual((t.world.children as any).flags.map.keys, ["note", "on"]);
    m.updateMapKeys("world", "flags", null);
    assert.equal(Object.hasOwn((t.world.children as any).flags.map, "keys"), false, "null = 转开放动态键");
    m.updateMapKeys("world", "flags", ["a"]);
    m.updateMapKeys("world", "flags", []);
    assert.equal(Object.hasOwn((t.world.children as any).flags.map, "keys"), false, "[] = 转开放动态键");
    // 引用类型映射的 keys 使用点仍在父容器声明上，可编辑
    m.updateMapKeys("world", "resources", ["A", "B"]);
    assert.deepEqual((t.world.children as any).resources.map.keys, ["A", "B"]);
    assert.deepEqual((t.world.children as any).resources.map.type, "resource", "不动元素类型引用");

    assert.throws(() => m.updateMapKeys("world", "flags", ["x", "x"]), /重复键/);
    assert.throws(() => m.updateMapKeys("world", "flags", ["a.b"]), /动态键名/);
    assert.throws(() => m.updateMapKeys("world", "flags", ["value"]), /动态键名/);
    assert.throws(() => m.updateMapKeys("world", "nums", ["a"]), /不是已声明的键值映射/);
    assert.throws(() => m.updateMapKeys("world", "nosuch", ["a"]), /不是已声明的键值映射/);
    assert.throws(() => m.updateMapKeys("character", "level", ["a"]), /系统沿途路径/);
  });

  it("updateTypeMapKeys：类型内映射键表编辑", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.updateTypeMapKeys("holder", "index", ["left", "right"]);
    assert.deepEqual((t.types.holder.children as any).index.map.keys, ["left", "right"]);
    m.updateTypeMapKeys("holder", "index", null);
    assert.equal(Object.hasOwn((t.types.holder.children as any).index.map, "keys"), false);
    assert.throws(() => m.updateTypeMapKeys("holder", "items", ["x"]), /不是键值映射/);
    assert.throws(() => m.updateTypeMapKeys("holder", "index", ["a", "a"]), /重复键/);
  });

  it("renameDecl：键序原地保留 / 返回新路径 / 保留名与系统节点保护 / 内联元素 `[*]` 改名", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    assert.equal(m.renameDecl("world", "flags", "options"), "options");
    assert.deepEqual(Object.keys(t.world.children), ["nums", "options", "resources", "traits", "bag"], "键序原地保留");
    assert.equal(m.renameDecl("character", "stats.HP", "hp"), "stats.hp");
    assert.deepEqual(Object.keys((t.character.children as any).stats.children), ["hp"]);
    // 内联 map 元素字段可经 [*] 路径改名（与内联数组同口径）
    assert.equal(m.renameDecl("world", "options[*].note", "memo"), "options[*].memo");
    assert.deepEqual(Object.keys((t.world.children as any).options.map.children), ["on", "memo"]);

    assert.throws(() => m.renameDecl("world", "", "x"), /不可解析/);
    assert.throws(() => m.renameDecl("world", "nosuch", "x"), /不可解析/);
    assert.throws(() => m.renameDecl("character", "attachtags", "x"), /必需声明/);
    assert.throws(() => m.renameDecl("character", "has_tag", "x"), /必需声明/);
    assert.throws(() => m.renameDecl("character", "stats", "has_tag"), /必需声明/);
    assert.throws(() => m.renameDecl("character", "stats", "tags"), /保留名/);
    assert.throws(() => m.renameDecl("character", "stats", "name"), /框架声明/);
    assert.throws(() => m.renameDecl("character", "name", "x"), /系统核心末端/);
    assert.throws(() => m.renameDecl("world", "options", "bag"), /已存在/);
    assert.throws(() => m.renameDecl("world", "options", "a.b"), /不得包含/);
    assert.throws(() => m.renameDecl("world", "options", "value"), /保留名/);
    assert.throws(() => m.renameDecl("world", "options", ""), /不能为空/);
    assert.throws(() => m.renameDecl("world", "bag[*].count", "n"), /引用类型元素/);
    // 原名 = 新名：直接返回原路径，不报冲突
    assert.equal(m.renameDecl("world", "nums", "nums"), "nums");
  });

  it("renameType：类型键迁移（键序保留）+ array/map 引用全量同步改写", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    assert.equal(m.renameType("item", "entry"), "entry");
    assert.deepEqual(m.listTypeNames(), ["entry", "resource", "holder"], "类型键序原地保留");
    assert.deepEqual((t.world.children as any).bag, { array: { type: "entry" } });
    assert.deepEqual((t.types.holder.children as any).items, { array: { type: "entry" } });
    assert.deepEqual((t.types.holder.children as any).index, { map: { type: "entry" } });

    assert.throws(() => m.renameType("nosuch", "x"), /未声明/);
    assert.throws(() => m.renameType("entry", "resource"), /已存在/);
    assert.throws(() => m.renameType("entry", "a.b"), /不得包含/);
    assert.equal(m.renameType("entry", "entry"), "entry");
  });

  it("renameTypeField：类型字段改名（键序保留）/ 冲突 / 引用类型元素内不可改", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    assert.equal(m.renameTypeField("item", "count", "qty"), "qty");
    assert.deepEqual(Object.keys((t.types.item.children as any)), ["qty", "note"]);
    assert.throws(() => m.renameTypeField("item", "qty", "note"), /已存在/);
    assert.throws(() => m.renameTypeField("item", "nosuch", "x"), /不可解析/);
    assert.throws(() => m.renameTypeField("holder", "items[*].count", "n"), /引用类型数组/);
  });

  it("changeDeclType / changeTypeFieldType：原地改型（键序保留、required 保留、保护拒写）", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.changeDeclType("world", "flags", { kind: "terminal", valueType: "number" });
    assert.equal((t.world.children as any).flags, "number");
    // 容器 → 映射（原 children 清空，spec 决定新声明）
    m.changeDeclType("character", "stats", { kind: "map", typeName: "resource", keys: ["HP"] });
    assert.deepEqual((t.character.children as any).stats, { map: { type: "resource", keys: ["HP"] } });
    // map → map 仅更新 keys/typeName
    m.changeDeclType("world", "traits", { kind: "map", typeName: "resource", keys: ["A", "B"] });
    assert.deepEqual((t.world.children as any).traits, { map: { type: "resource", keys: ["A", "B"] } });
    // required 标记跨改型保留
    m.changeDeclType("character", "vitals", { kind: "map", typeName: "resource", keys: ["HP"] });
    assert.deepEqual((t.character.children as any).vitals, {
      map: { type: "resource", keys: ["HP"] },
      required: true,
    });
    // 父容器键序保持
    assert.deepEqual(Object.keys(t.world.children), ["nums", "flags", "resources", "traits", "bag"]);

    m.changeTypeFieldType("item", "note", { kind: "terminal", valueType: "number" });
    assert.equal((t.types.item.children as any).note, "number");
    assert.deepEqual(Object.keys((t.types.item.children as any)), ["count", "note"]);

    assert.throws(
      () => m.changeDeclType("character", "attachtags", { kind: "terminal", valueType: "string" }),
      /必需声明/,
    );
    assert.throws(
      () => m.changeDeclType("character", "level", { kind: "terminal", valueType: "number" }),
      /系统沿途路径/,
    );
    assert.throws(
      () => m.changeDeclType("world", "nosuch", { kind: "terminal", valueType: "number" }),
      /不可解析/,
    );
    assert.throws(() => m.changeDeclType("world", "bag", { kind: "map", typeName: "ghost" }), /未声明/);
    assert.throws(
      () => m.changeDeclType("world", "bag[*].count", { kind: "terminal", valueType: "string" }),
      /引用类型元素/,
    );
  });

  it("inspectDestructiveChange / inspectTypeFieldDestructiveChange：子节点数与从动公式预检", () => {
    const t = makeMapTemplate();
    (t.world.children as any).calc = {
      children: {
        base: "number",
        dbl: { valueType: "number", formula: { expr: "base * 2", binds: { base: "base" } } },
      },
    };
    const m = modelOf(t);
    assert.deepEqual(m.inspectDestructiveChange("world", "flags"), {
      hasChildren: true,
      hasFormula: false,
      hasRouting: false,
      childCount: 2,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "traits"), {
      hasChildren: false,
      hasFormula: false,
      hasRouting: false,
      childCount: 0,
    }, "引用类型映射的元素字段在类型区，不计入");
    assert.deepEqual(m.inspectDestructiveChange("world", "calc"), {
      hasChildren: true,
      hasFormula: true,
      hasRouting: false,
      childCount: 2,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "calc.dbl"), {
      hasChildren: false,
      hasFormula: true,
      hasRouting: false,
      childCount: 0,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "nums"), {
      hasChildren: false,
      hasFormula: false,
      hasRouting: false,
      childCount: 0,
    });
    assert.deepEqual(m.inspectTypeFieldDestructiveChange("holder", "items"), {
      hasChildren: false,
      hasFormula: false,
      hasRouting: false,
      childCount: 0,
    });
    assert.deepEqual(m.inspectTypeFieldDestructiveChange("item", "note"), {
      hasChildren: false,
      hasFormula: false,
      hasRouting: false,
      childCount: 0,
    });
    assert.throws(() => m.inspectDestructiveChange("world", "nosuch"), /不可解析/);
    assert.throws(() => m.inspectTypeFieldDestructiveChange("item", "nosuch"), /不可解析/);
  });

  it("map 节点可删；内联元素字段可删；引用类型元素内不可删", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.deleteDecl("world", "flags[*].note");
    assert.deepEqual(Object.keys((t.world.children as any).flags.map.children), ["on"]);
    m.deleteDecl("world", "flags");
    assert.equal(Object.hasOwn(t.world.children, "flags"), false);
    assert.throws(() => m.deleteDecl("world", "bag[*].count"), /引用类型数组\/映射/);
  });

  it("map 内联元素字段可写 formula（`[*]` 路径穿越与内联数组同口径）", () => {
    const t = makeMapTemplate();
    const m = modelOf(t);
    m.addDecl("world", "flags[*]", { name: "score", valueType: "number" });
    m.setDeclFormula("world", "flags[*].score", { expr: "1", binds: {} });
    assert.deepEqual((t.world.children as any).flags.map.children.score, {
      valueType: "number",
      formula: { expr: "1", binds: {} },
    });
    // 封闭键表外的动态键路径不可解析（引用类型元素在其类型上编辑，此处也不穿越）
    m.updateMapKeys("world", "traits", ["HP", "MP"]);
    assert.throws(
      () => m.setDeclFormula("world", "traits.LUCK.current", { expr: "1", binds: {} }),
      /不是已声明的末端/,
    );
  });
});

// ---------------------------------------------------------------------------
// 存在性（required）与结构化数组分类 / 容量
// ---------------------------------------------------------------------------

/**
 * 存在性与数组选项夹具：world 覆盖字符串简写 / 完整形派生末端 / 容器 / 引用类型数组 /
 * 内联分类数组 / 键值映射 / 内联元素内的嵌套数组 / 两个同名（items）数组；types 覆盖
 * 带 category 末端与内联数组的类型。
 */
function makePresenceTemplate() {
  return {
    world: {
      children: {
        hp: "number",
        derived_hp: { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } },
        box: { children: { inner: "string" } },
        bag: { array: { type: "Basket" } },
        inbox: { array: { children: { category: "string", note: "string" } } },
        plain: { array: { children: { note: "string" } } },
        slots: { map: { children: { score: "number" } } },
        nested: { array: { children: { tag: "string", entries: { array: { children: { value: "number" } } } } } },
        left: { children: { items: { array: { children: { category: "string" } } } } },
        right: { children: { items: { array: { children: { category: "string" } } } } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        buffs: { array: { type: "Basket" }, required: true, maxItems: 2, overflow: "reject" },
      },
    },
    types: {
      Basket: {
        children: {
          category: "string",
          weight: "number",
          entries: { array: { children: { value: "number" } } },
          inner: { children: { score: "number" } },
        },
      },
    },
  };
}

describe("var-decl-model：required / 分类容量读投影", () => {
  it("classifyRawDecl：字符串简写 required 恒 false，对象声明同步读出", () => {
    assert.deepEqual(classifyRawDecl("number"), {
      kind: "terminal",
      valueType: "number",
      formula: undefined,
      required: false,
      secondary: false,
      routing: [],
    });
    assert.equal(classifyRawDecl({ valueType: "string", required: true }).required, true);
    assert.equal(classifyRawDecl({ valueType: "string" }).required, false);
    assert.equal(classifyRawDecl({ children: {}, required: true }).required, true);
    assert.equal(classifyRawDecl({ map: { children: {} }, required: true }).required, true);
    assert.equal(classifyRawDecl({ valueType: "string", required: "yes" }).required, false, "只认字面量 true");
    const array = classifyRawDecl({
      array: { type: "Basket" },
      required: true,
      category: true,
      maxItems: 3,
      overflow: "reject",
    });
    assert.equal(array.kind, "array");
    assert.equal(array.required, true);
    assert.equal(array.category, true);
    assert.equal(array.maxItems, 3);
    assert.equal(array.overflow, "reject");
    // 非法声明值按未声明处理（maxItems 非数值 / overflow 非字符串 / category 非 true）
    const loose = classifyRawDecl({ array: { children: {} }, category: "yes", maxItems: "3", overflow: 7 });
    assert.equal(loose.category, false);
    assert.equal(loose.maxItems, null);
    assert.equal(loose.overflow, null);
  });

  it("buildRootView：所有声明节点带 required，数组额外带 category / maxItems / overflow", () => {
    const m = modelOf(makePresenceTemplate());
    const view = m.buildRootView("world");
    const hp = childAt(view, "hp") as DeclTerminalNode;
    assert.equal(hp.required, false);
    assert.equal((childAt(view, "box") as DeclContainerNode).required, false);
    assert.equal((childAt(view, "slots") as DeclMapNode).required, false);
    const nested = childAt(view, "nested") as DeclArrayNode;
    assert.equal(nested.required, false);
    assert.equal(nested.category, false);
    assert.equal(nested.maxItems, null);
    assert.equal(nested.overflow, null);

    const character = m.buildRootView("character");
    const buffs = childAt(character, "buffs") as DeclArrayNode;
    assert.equal(buffs.required, true);
    assert.equal(buffs.maxItems, 2);
    assert.equal(buffs.overflow, "reject");
    assert.equal(buffs.category, false);

    // 内联元素结构字段同样带 required
    const inbox = childAt(view, "inbox") as DeclArrayNode;
    assert.equal(inbox.category, false);
    assert.equal((inbox.children?.find((n) => n.key === "note") as DeclTerminalNode).required, false);
  });

  it("buildTypesView：typeDecl* 带 required，typeDeclArray 带分类与容量", () => {
    const t = makePresenceTemplate();
    (t.types.Basket.children as any).entries = { array: { children: { value: "number" } }, maxItems: 4, overflow: "force-oldest" };
    const m = modelOf(t);
    const view = m.buildTypesView();
    const basket = view.children.find((n) => n.key === "Basket") as TypeRootNode;
    const category = childAt(basket, "category") as TypeDeclTerminalNode;
    assert.equal(category.required, false);
    const entries = childAt(basket, "entries") as TypeDeclArrayNode;
    assert.equal(entries.required, false);
    assert.equal(entries.category, false);
    assert.equal(entries.maxItems, 4);
    assert.equal(entries.overflow, "force-oldest");
    assert.equal((childAt(basket, "inner") as any).required, false);
  });
});

describe("var-decl-model：存在性编辑（setDeclRequired / setTypeFieldRequired）", () => {
  it("字符串简写升完整形；取消后回简写（模板保持清晰）", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setDeclRequired("world", "hp", true);
    assert.deepEqual(t.world.children.hp, { valueType: "number", required: true });
    assert.equal((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).required, true);

    m.setDeclRequired("world", "hp", false);
    assert.equal(t.world.children.hp, "number");
    assert.equal((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).required, false);
  });

  it("完整形末端（含 formula）设置 / 取消 required 不改其它键", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setDeclRequired("world", "derived_hp", true);
    assert.deepEqual(t.world.children.derived_hp, {
      valueType: "number",
      formula: { expr: "hp * 2", binds: { hp: "hp" } },
      required: true,
    });
    m.setDeclRequired("world", "derived_hp", false);
    assert.deepEqual(t.world.children.derived_hp, {
      valueType: "number",
      formula: { expr: "hp * 2", binds: { hp: "hp" } },
    });
    // 有 formula 时不回简写（回简写会丢公式）
    assert.equal(typeof t.world.children.derived_hp, "object");
  });

  it("容器 / 数组 / 映射 / 内联元素字段均可设置 required", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setDeclRequired("world", "box", true);
    m.setDeclRequired("world", "bag", true);
    m.setDeclRequired("world", "slots", true);
    m.setDeclRequired("world", "inbox[*].note", true);
    assert.deepEqual(t.world.children.box, { children: { inner: "string" }, required: true });
    assert.deepEqual(t.world.children.bag, { array: { type: "Basket" }, required: true });
    assert.deepEqual(t.world.children.slots, { map: { children: { score: "number" } }, required: true });
    assert.deepEqual((t.world.children.inbox as any).array.children.note, { valueType: "string", required: true });

    m.setDeclRequired("world", "box", false);
    assert.deepEqual(t.world.children.box, { children: { inner: "string" } });
  });

  it("系统节点 / 根节点 / 引用类型元素内 / 不可解析路径一律拒写", () => {
    const m = modelOf(makePresenceTemplate());
    assert.throws(() => m.setDeclRequired("world", "time.clock", true), /框架声明|只读/);
    assert.throws(() => m.setDeclRequired("world", "", true), /根节点/);
    assert.throws(() => m.setDeclRequired("world", "bag[*].weight", true), /引用类型数组\/映射元素内/);
    assert.throws(() => m.setDeclRequired("world", "nosuch", true), /不可解析/);
  });

  it("类型字段存在性（含内联元素结构路径）", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setTypeFieldRequired("Basket", "category", true);
    m.setTypeFieldRequired("Basket", "entries[*].value", true);
    assert.deepEqual(t.types.Basket.children.category, { valueType: "string", required: true });
    assert.deepEqual((t.types.Basket.children as any).entries.array.children.value, {
      valueType: "number",
      required: true,
    });
    m.setTypeFieldRequired("Basket", "category", false);
    assert.equal(t.types.Basket.children.category, "string");
    assert.throws(() => m.setTypeFieldRequired("Basket", "nosuch", true), /不可解析/);
  });

  it("改型保留 required 标记", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setDeclRequired("world", "hp", true);
    m.changeDeclType("world", "hp", { kind: "struct" });
    assert.deepEqual(t.world.children.hp, { children: {}, required: true });
    assert.equal((childAt(m.buildRootView("world"), "hp") as DeclContainerNode).required, true);
  });
});

describe("var-decl-model：结构化数组分类与容量（setArrayOptions / setTypeFieldArrayOptions）", () => {
  it("5 种溢出策略都能落声明，清空时两键同时摘除；旧策略名被拒绝", () => {
    assert.equal(ARRAY_OVERFLOW_POLICIES.length, 5);
    assert.deepEqual(
      [...ARRAY_OVERFLOW_POLICIES],
      ["force-oldest", "reject", "ask-oldest", "force-choose", "ask-choose"],
    );
    for (const policy of ARRAY_OVERFLOW_POLICIES) {
      const t = makePresenceTemplate();
      const m = modelOf(t);
      m.setArrayOptions("world", "inbox", { maxItems: 3, overflow: policy });
      assert.deepEqual((t.world.children.inbox as any).maxItems, 3);
      assert.deepEqual((t.world.children.inbox as any).overflow, policy);
      m.setArrayOptions("world", "inbox", { maxItems: null, overflow: null });
      assert.equal(Object.hasOwn(t.world.children.inbox as any, "maxItems"), false);
      assert.equal(Object.hasOwn(t.world.children.inbox as any, "overflow"), false);
    }
    const t = makePresenceTemplate();
    const m = modelOf(t);
    for (const legacy of ["evict-oldest", "confirm-evict-oldest", "choose-victim", "choose-replace"]) {
      assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: 2, overflow: legacy }), /溢出策略/);
    }
    assert.equal(Object.hasOwn(t.world.children.inbox as any, "overflow"), false);
  });

  it("maxItems 与 overflow 必须成对；maxItems 须正整数；overflow 须合法", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: 3 }), /必须同时提供或同时清空/);
    assert.throws(() => m.setArrayOptions("world", "inbox", { overflow: "reject" }), /必须同时提供或同时清空/);
    assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: 0, overflow: "reject" }), /正整数/);
    assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: 1.5, overflow: "reject" }), /正整数/);
    assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: -2, overflow: "reject" }), /正整数/);
    assert.throws(() => m.setArrayOptions("world", "inbox", { maxItems: 2, overflow: "nope" }), /溢出策略/);
    // 失败不落盘
    assert.equal(Object.hasOwn(t.world.children.inbox as any, "maxItems"), false);
  });

  it("分类数组：内联元素结构根 / 引用类型元素结构根都认 string 末端 category", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setArrayOptions("world", "inbox", { category: true });
    assert.equal((t.world.children.inbox as any).category, true);
    m.setArrayOptions("world", "bag", { category: true, maxItems: 5, overflow: "ask-choose" });
    assert.equal((t.world.children.bag as any).category, true);
    assert.equal((t.world.children.bag as any).maxItems, 5);
    assert.equal((t.world.children.bag as any).overflow, "ask-choose");
    const view = m.buildRootView("world");
    assert.equal((childAt(view, "inbox") as DeclArrayNode).category, true);
    assert.equal((childAt(view, "bag") as DeclArrayNode).category, true);
    // 取消分类只删 category（编辑器同时回传容量，容量保留）
    m.setArrayOptions("world", "bag", { category: false, maxItems: 5, overflow: "ask-choose" });
    assert.equal(Object.hasOwn(t.world.children.bag as any, "category"), false);
    assert.equal((t.world.children.bag as any).maxItems, 5);
    // 只给 category、不给容量 = 同时清空容量限制
    m.setArrayOptions("world", "bag", { category: false });
    assert.equal(Object.hasOwn(t.world.children.bag as any, "maxItems"), false);
    assert.equal(Object.hasOwn(t.world.children.bag as any, "overflow"), false);
  });

  it("元素结构根缺 string 末端 category = 拒设分类", () => {
    const m = modelOf(makePresenceTemplate());
    assert.throws(() => m.setArrayOptions("world", "plain", { category: true }), /必须直接声明 string 末端 category/);
    // 内联元素结构根同样口径（nested 元素只有 tag / entries，无 category）
    assert.throws(() => m.setArrayOptions("world", "nested", { category: true }), /必须直接声明 string 末端 category/);
    // 分类真值只认 true：false 只做删除，不触发元素结构校验
    assert.doesNotThrow(() => m.setArrayOptions("world", "plain", { category: false }));
  });

  it("嵌套在数组元素结构内的数组不得注册分类", () => {
    const m = modelOf(makePresenceTemplate());
    assert.throws(() => m.setArrayOptions("world", "nested[*].entries", { category: true }), /不得嵌套/);
  });

  it("同根同名分类数组歧义拒绝（同路径重设放行）", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setArrayOptions("world", "left.items", { category: true });
    assert.equal((t.world.children.left as any).children.items.category, true);
    m.setArrayOptions("world", "left.items", { category: true }); // 同路径重设放行
    assert.throws(() => m.setArrayOptions("world", "right.items", { category: true }), /同名歧义/);
    assert.equal(Object.hasOwn((t.world.children.right as any).children.items, "category"), false);
    // 不同名可以共存
    m.setArrayOptions("world", "inbox", { category: true });
  });

  it("仅限数组节点；系统路径与引用类型元素内拒写", () => {
    const m = modelOf(makePresenceTemplate());
    assert.throws(() => m.setArrayOptions("world", "hp", { maxItems: 2, overflow: "reject" }), /不是已声明的结构化数组/);
    assert.throws(() => m.setArrayOptions("character", "relations", { maxItems: 2, overflow: "reject" }), /系统沿途路径/);
    assert.throws(() => m.setArrayOptions("world", "bag[*]", { maxItems: 2, overflow: "reject" }), /不是已声明的结构化数组/);
  });

  it("setTypeFieldArrayOptions：类型内只开放容量，分类明确拒绝", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: 6, overflow: "ask-choose" });
    assert.deepEqual((t.types.Basket.children as any).entries, {
      array: { children: { value: "number" } },
      maxItems: 6,
      overflow: "ask-choose",
    });
    m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: null, overflow: null });
    assert.deepEqual((t.types.Basket.children as any).entries, { array: { children: { value: "number" } } });
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "entries", { category: true }), /分类数组不得声明在类型/);
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "weight", { maxItems: 2, overflow: "reject" }), /不是已声明的结构化数组/);
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: 2 }), /必须同时提供或同时清空/);
  });
});

// ---------------------------------------------------------------------------
// 双侧 TAG 类型（内容侧带等级 / 对象侧纯名）
// ---------------------------------------------------------------------------

describe("var-decl-model：双侧 TAG 列表类型", () => {
  it("tag_content_list / tag_object_list 为合法末端类型，默认值均为空数组", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "content_pool", valueType: "tag_content_list" });
    m.addDecl("world", "", { name: "object_pool", valueType: "tag_object_list" });
    const view = m.buildRootView("world");
    const content = childAt(view, "content_pool") as DeclTerminalNode;
    const object = childAt(view, "object_pool") as DeclTerminalNode;
    assert.equal(content.valueType, "tag_content_list");
    assert.equal(object.valueType, "tag_object_list");
    assert.deepEqual(defaultValueFor("tag_content_list"), []);
    assert.deepEqual(defaultValueFor("tag_object_list"), []);
  });

  it("union 可挂 string_list 与 tag_object_list 末端；内容侧列表拒挂 union", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.addDecl("world", "", { name: "object_pool", valueType: "tag_object_list" });
    m.addDecl("world", "", { name: "content_pool", valueType: "tag_content_list" });
    m.setDeclFormula("world", "object_pool", { op: "union", terms: [{ attach: ["loc", "bag"] }] });
    assert.deepEqual((t.world.children as any).object_pool, {
      valueType: "tag_object_list",
      formula: { op: "union", terms: [{ attach: ["loc", "bag"] }] },
    });
    assert.throws(
      () => m.setDeclFormula("world", "content_pool", { op: "union", terms: [{ attach: [] }] }),
      /string_list \/ tag_object_list/,
    );
    assert.throws(() => m.setDeclFormula("world", "content_pool", { expr: "1", binds: {} }), /number \/ string \/ boolean 末端/);
  });

  it("detags、extend_tags 与 tags 同为容器子键保留名（映射键 / 变量名一律拒绝）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    (t.world.children as any).table = { map: { children: { on: "boolean" } } };
    for (const key of ["value", "tags", "detags", "extend_tags", "formula"]) {
      assert.throws(() => m.addDecl("world", "", { name: key, valueType: "number" }), /保留名/);
      assert.throws(() => m.updateMapKeys("world", "table", [key]), /保留名/);
    }
  });
});

// ---------------------------------------------------------------------------
// 数值末端路由规则（routing）
// ---------------------------------------------------------------------------

describe("var-decl-model：数值末端路由规则（routing）", () => {
  function makeRoutingTemplate() {
    return {
      world: {
        children: {
          hp: "number",
          shield: "number",
          max_hp: "number",
          label: "string",
          derived_hp: { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } },
          stats: {
            children: {
              mp: "number",
              reserve: "number",
            },
          },
          slots: {
            array: {
              children: {
                cur: "number",
                overflow_pool: "number",
              },
            },
          },
          bag: { array: { type: "item" } },
        },
      },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          vital: { valueType: "number", required: true },
          barrier: "number",
        },
      },
      types: {
        item: {
          children: {
            durability: "number",
            backup: "number",
            note: "string",
            nested: { array: { children: { val: "number", cap: "number" } } },
          },
        },
      },
    };
  }

  it("常量与视图透出：VALUE_ROUTE_MODES / VALUE_ROUTE_DIRECTIONS、classifyRawDecl 与节点视图", () => {
    assert.deepEqual(VALUE_ROUTE_MODES, ["intercept", "overflow"]);
    assert.deepEqual(VALUE_ROUTE_DIRECTIONS, ["increase", "decrease", "both"]);

    const rule: ValueRouteRule = {
      mode: "intercept",
      direction: "decrease",
      target: "shield",
      threshold: 0,
      ratio: 1,
      priority: 10,
    };
    const classified = classifyRawDecl({ valueType: "number", routing: [rule] });
    assert.deepEqual(classified.routing, [rule]);

    const t = makeRoutingTemplate();
    (t.world.children as any).hp = { valueType: "number", routing: [rule] };
    const m = modelOf(t);
    const hp = childAt(m.buildRootView("world"), "hp") as DeclTerminalNode;
    const shield = childAt(m.buildRootView("world"), "shield") as DeclTerminalNode;
    assert.deepEqual(hp.routing, [rule]);
    assert.deepEqual(shield.routing, []);

    // 视图中的数组是浅/深拷贝，外部改写不污染模板
    hp.routing[0]!.target = "mutated";
    assert.equal((t.world.children as any).hp.routing[0].target, "shield");
  });

  it("setDeclRouting：正常写入、简写升级、路径阈值、负数 overflow ratio、清空回简写与 required 保留", () => {
    const t = makeRoutingTemplate();
    const m = modelOf(t);

    const rules: ValueRouteRule[] = [
      { mode: "intercept", direction: "decrease", target: "shield", threshold: 0, ratio: 0.5, priority: 10 },
      { mode: "overflow", direction: "increase", target: "max_hp", threshold: "max_hp", ratio: -1, priority: 0 },
    ];
    m.setDeclRouting("world", "hp", rules);
    assert.deepEqual((t.world.children as any).hp, {
      valueType: "number",
      routing: rules,
    });
    assert.deepEqual((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).routing, rules);

    // 清空后无 formula / required：回退为字符串简写 "number"
    m.setDeclRouting("world", "hp", []);
    assert.equal(t.world.children.hp, "number");
    assert.deepEqual((childAt(m.buildRootView("world"), "hp") as DeclTerminalNode).routing, []);

    // 带 required 的末端：写入后再清空，保留 { valueType: "number", required: true } 不回简写
    m.setDeclRouting("character", "vital", [{ mode: "intercept", direction: "both", target: "barrier", threshold: 0 }]);
    assert.deepEqual(t.character.children.vital, {
      valueType: "number",
      required: true,
      routing: [{ mode: "intercept", direction: "both", target: "barrier", threshold: 0 }],
    });
    m.setDeclRouting("character", "vital", []);
    assert.deepEqual(t.character.children.vital, { valueType: "number", required: true });

    // 内联数组元素末端按元素作用域解析自身路径
    m.setDeclRouting("world", "slots[*].cur", [
      { mode: "overflow", direction: "increase", target: "overflow_pool", threshold: 100 },
    ]);
    assert.deepEqual((t.world.children as any).slots.array.children.cur, {
      valueType: "number",
      routing: [{ mode: "overflow", direction: "increase", target: "overflow_pool", threshold: 100 }],
    });
  });

  it("setTypeFieldRouting：类型内字段与内联数组字段写入、视图透出与清空回简写", () => {
    const t = makeRoutingTemplate();
    const m = modelOf(t);

    const rule: ValueRouteRule = { mode: "overflow", direction: "decrease", target: "backup", threshold: 0 };
    m.setTypeFieldRouting("item", "durability", [rule]);
    assert.deepEqual((t.types.item.children as any).durability, { valueType: "number", routing: [rule] });

    const typesView = m.buildTypesView();
    const item = typesView.children.find((n) => n.key === "item") as TypeRootNode;
    assert.deepEqual((childAt(item, "durability") as TypeDeclTerminalNode).routing, [rule]);

    m.setTypeFieldRouting("item", "nested[*].val", [
      { mode: "intercept", direction: "decrease", target: "cap", threshold: 0 },
    ]);
    assert.deepEqual((t.types.item.children as any).nested.array.children.val, {
      valueType: "number",
      routing: [{ mode: "intercept", direction: "decrease", target: "cap", threshold: 0 }],
    });

    m.setTypeFieldRouting("item", "durability", []);
    assert.equal(t.types.item.children.durability, "number");
  });

  it("拒绝非法类型、从动末端、系统节点、引用类型元素、非法字段、非法 ratio 与自引用", () => {
    const t = makeRoutingTemplate();
    const m = modelOf(t);
    const valid: ValueRouteRule = { mode: "intercept", direction: "decrease", target: "shield", threshold: 0 };

    // 非法类型 / 非末端 / 从动末端 / 系统节点 / 引用类型元素
    assert.throws(() => m.setDeclRouting("world", "label", [valid]), /number 末端/);
    assert.throws(() => m.setDeclRouting("world", "stats", [valid]), /不是已声明的末端/);
    assert.throws(() => m.setDeclRouting("world", "derived_hp", [valid]), /从动末端/);
    assert.throws(() => m.setDeclRouting("world", "time.clock", [valid]), /系统核心末端/);
    assert.throws(() => m.setDeclRouting("character", "reaction", [valid]), /系统核心末端/);
    assert.throws(() => m.setDeclRouting("character", "level", [valid]), /系统沿途路径/);
    assert.throws(() => m.setDeclRouting("world", "bag[*].durability", [valid]), /类型区/);
    assert.throws(() => m.setTypeFieldRouting("item", "note", [valid]), /number 末端/);

    // 规则数组与字段合法性
    assert.throws(() => m.setDeclRouting("world", "hp", null as never), /数组/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, mode: "bad" as never }]), /mode/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, direction: "bad" as never }]), /direction/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, target: "  " }]), /target/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, target: "slots[*].cur" }]), /\[\*\]/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, target: "world.shield" }]), /同作用域相对路径/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, threshold: "" }]), /threshold/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, threshold: "slots[*].cur" }]), /\[\*\]/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, threshold: "characters.max_hp" }]), /同作用域相对路径/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, threshold: Number.NaN }]), /有限数/);

    // ratio 校验：intercept > 0，overflow !== 0（允许负数）
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, ratio: 0 }]), /大于 0/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, ratio: -1 }]), /大于 0/);
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, ratio: Number.POSITIVE_INFINITY }]), /有限数/);
    assert.throws(
      () => m.setDeclRouting("world", "hp", [{ mode: "overflow", direction: "increase", target: "shield", threshold: 10, ratio: 0 }]),
      /不得为 0/,
    );
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, priority: Number.NaN }]), /有限数/);

    // 自引用拒绝（根作用域、嵌套容器、内联元素作用域、类型作用域）
    assert.throws(() => m.setDeclRouting("world", "hp", [{ ...valid, target: "hp" }]), /自身路径/);
    assert.throws(() => m.setDeclRouting("world", "stats.mp", [{ ...valid, target: "stats.mp" }]), /自身路径/);
    assert.throws(() => m.setDeclRouting("world", "slots[*].cur", [{ ...valid, target: "cur" }]), /自身路径/);
    assert.throws(() => m.setTypeFieldRouting("item", "durability", [{ ...valid, target: "durability" }]), /自身路径/);
  });

  it("切换类型或挂上 formula 自动清除 routing，并在破坏性检查中如实反映", () => {
    const t = makeRoutingTemplate();
    const m = modelOf(t);
    const rule: ValueRouteRule = { mode: "intercept", direction: "decrease", target: "shield", threshold: 0 };

    m.setDeclRouting("world", "hp", [rule]);
    assert.deepEqual(m.inspectDestructiveChange("world", "hp"), {
      hasChildren: false,
      hasFormula: false,
      hasRouting: true,
      childCount: 0,
    });

    // 容器包含挂有 routing 的子字段：破坏性预检同样报 hasRouting: true
    m.setDeclRouting("world", "stats.mp", [{ mode: "intercept", direction: "decrease", target: "stats.reserve", threshold: 0 }]);
    assert.equal(m.inspectDestructiveChange("world", "stats").hasRouting, true);

    // changeDeclType 切到同类型 number 时保留 routing；切到非 number 类型时自动清除 routing
    m.changeDeclType("world", "hp", { kind: "terminal", valueType: "number" });
    assert.deepEqual((t.world.children as any).hp.routing, [rule]);
    m.changeDeclType("world", "hp", { kind: "terminal", valueType: "string" });
    assert.equal(t.world.children.hp, "string");

    // 挂上非法 formula 失败时保留原 routing；挂上合法 formula 时自动清除 routing
    m.setDeclRouting("world", "shield", [{ mode: "overflow", direction: "increase", target: "max_hp", threshold: 100 }]);
    assert.throws(() => m.setDeclFormula("world", "shield", { expr: "x", binds: { x: "nosuch" } }), /末端/);
    assert.equal((t.world.children as any).shield.routing.length, 1);

    m.setDeclFormula("world", "shield", { expr: "max_hp + 1", binds: { max_hp: "max_hp" } });
    assert.deepEqual((t.world.children as any).shield, {
      valueType: "number",
      formula: { expr: "max_hp + 1", binds: { max_hp: "max_hp" } },
    });
    assert.equal(Object.hasOwn((t.world.children as any).shield, "routing"), false);

    // 类型内：破坏性预检、changeTypeFieldType 与 setTypeDeclFormula 对称清理 routing
    m.setTypeFieldRouting("item", "durability", [{ mode: "overflow", direction: "decrease", target: "backup", threshold: 0 }]);
    assert.equal(m.inspectTypeFieldDestructiveChange("item", "durability").hasRouting, true);
    m.setTypeDeclFormula("item", "durability", { expr: "backup + 1", binds: { backup: "backup" } });
    assert.equal(Object.hasOwn((t.types.item.children as any).durability, "routing"), false);

    m.setTypeFieldRouting("item", "backup", [{ mode: "intercept", direction: "decrease", target: "durability", threshold: 0 }]);
    m.changeTypeFieldType("item", "backup", { kind: "terminal", valueType: "boolean" });
    assert.equal(t.types.item.children.backup, "boolean");
  });
});

// ---------------------------------------------------------------------------
// 隐藏元键保留名与声明级条件激活（active_when）
// ---------------------------------------------------------------------------

describe("var-decl-model：ref / active_when 保留名与声明级 active_when", () => {
  it("保留名集合包含 ref 与 active_when（变量名、类型名、类型字段与 map 键一律拒绝）", () => {
    assert.deepEqual([...HIDDEN_META_KEYS], ["tags", "detags", "extend_tags", "ref", "active_when"]);
    const t: any = {
      world: { children: { hp: "number", table: { map: { children: { on: "boolean" } } } } },
      character: { children: { attachtags: "string_list", has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } } } },
      types: { item: { children: { label: "string" } } },
    };
    const m = modelOf(t);
    for (const key of ["value", "tags", "detags", "extend_tags", "formula", "ref", "active_when"]) {
      assert.equal(isDynamicKeyName(key), false);
      assert.throws(() => m.addDecl("world", "", { name: key, valueType: "number" }), /保留名/);
      assert.throws(() => m.renameDecl("world", "hp", key), /保留名/);
      assert.throws(() => m.addType(key), /保留名/);
      assert.throws(() => m.addTypeField("item", "", { name: key, valueType: "string" }), /保留名/);
      assert.throws(() => m.updateMapKeys("world", "table", [key]), /保留名/);
    }
  });

  it("容器 / 数组 / 映射声明视图透出 activeWhen（string | null），setDeclActiveWhen / setTypeFieldActiveWhen 读写与清空", () => {
    const t: any = {
      world: {
        children: {
          hp: "number",
          box: { children: { x: "number" }, active_when: "hp > 0" },
          arr: { array: { children: { inner: { children: { k: "string" } } } } },
          bag: { array: { type: "item" } },
          dict: { map: { children: { v: "number" } } },
        },
      },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        },
      },
      types: {
        item: {
          children: {
            sub: { children: { n: "number" }, active_when: "n > 0" },
            note: "string",
          },
        },
      },
    };
    const m = modelOf(t);

    const wv = m.buildRootView("world");
    assert.equal((childAt(wv, "box") as DeclContainerNode).activeWhen, "hp > 0");
    assert.equal((childAt(wv, "arr") as DeclArrayNode).activeWhen, null);
    assert.equal((childAt(wv, "dict") as DeclMapNode).activeWhen, null);

    const tv = m.buildTypesView();
    const itemType = tv.children.find((n) => n.key === "item") as TypeRootNode;
    const subNode = itemType.children.find((n) => n.key === "sub") as TypeDeclContainerNode;
    assert.equal(subNode.activeWhen, "n > 0");

    // 设置与 trim
    m.setDeclActiveWhen("world", "arr", "  hp >= 10  ");
    m.setDeclActiveWhen("world", "arr[*].inner", "hp > 0");
    m.setDeclActiveWhen("world", "dict", "hp == 0");
    assert.equal(t.world.children.arr.active_when, "hp >= 10");
    assert.equal(t.world.children.arr.array.children.inner.active_when, "hp > 0");
    assert.equal(t.world.children.dict.active_when, "hp == 0");
    assert.equal((childAt(m.buildRootView("world"), "arr") as DeclArrayNode).activeWhen, "hp >= 10");
    assert.equal((childAt(m.buildRootView("world"), "dict") as DeclMapNode).activeWhen, "hp == 0");

    // 空串 / 空白 / null 删除键
    m.setDeclActiveWhen("world", "box", "   ");
    assert.equal(Object.hasOwn(t.world.children.box, "active_when"), false);
    assert.equal((childAt(m.buildRootView("world"), "box") as DeclContainerNode).activeWhen, null);

    m.setDeclActiveWhen("world", "dict", null);
    assert.equal(Object.hasOwn(t.world.children.dict, "active_when"), false);

    // 类型内设置与清空
    m.setTypeFieldActiveWhen("item", "sub", "n >= 5");
    assert.equal(t.types.item.children.sub.active_when, "n >= 5");
    m.setTypeFieldActiveWhen("item", "sub", "");
    assert.equal(Object.hasOwn(t.types.item.children.sub, "active_when"), false);

    // 系统节点、根节点、引用类型元素与末端节点一律拒绝
    assert.throws(() => m.setDeclActiveWhen("world", "time", "true"), /系统|只读/);
    assert.throws(() => m.setDeclActiveWhen("world", "time.clock", "true"), /系统|只读/);
    assert.throws(() => m.setDeclActiveWhen("world", "", "true"), /根节点/);
    assert.throws(() => m.setDeclActiveWhen("world", "hp", "true"), /末端节点/);
    assert.throws(() => m.setDeclActiveWhen("world", "bag[*].sub", "true"), /引用类型/);
    assert.throws(() => m.setTypeFieldActiveWhen("item", "note", "true"), /末端节点/);
    assert.throws(() => m.setDeclActiveWhen("world", "box", 123 as any), /字符串/);
  });
});
