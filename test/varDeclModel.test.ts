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
 * - 系统声明分支并入：character 根视图 = 系统分支（system 标记 + 全操作禁）+ 作者
 *   子树原序；系统路径写操作全拒且副本不波及；保存载荷不含系统分支；character 根
 *   新增与系统键同名 = 冲突拒绝；作者 formula 可绑系统 number 末端。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARRAY_OVERFLOW_POLICIES,
  classifyRawDecl,
  createVarDeclModel,
  defaultValueFor,
  formulaHasScan,
  formulaViewOf,
  type DeclArrayNode,
  type DeclContainerNode,
  type DeclMapNode,
  type DeclTerminalNode,
  type FormulaSpec,
  type TypeDeclArrayNode,
  type TypeDeclMapNode,
  type TypeDeclTerminalNode,
  type TypeRootNode,
  type VarDeclModel,
  type VarDeclNode,
} from "../web/views/var-decl-model.js";

/** 框架声明键序（= character 根视图呈现序前缀；与服务端 GET /api/framework 同形）。 */
const SYSTEM_KEYS = [
  "cid", "name", "gender", "age", "personality", "reaction", "level", "bonus", "omniscience",
  "location", "initiative", "relations", "long_term_memory",
  "acted", "action_used", "group", "channel", "timer", "isPlayer", "appearance",
];

/** 框架声明载荷（GET /api/framework 形状：原始 spec + 内联数组元素 + 策略表）。 */
const FRAMEWORK = {
  character: {
    cid: "string",
    name: "string",
    gender: "string",
    age: "string",
    personality: "string",
    reaction: "number",
    level: { children: { current: "number", upgraded: "number" } },
    bonus: "number",
    omniscience: "number",
    location: { children: { name: "string", level: "number" } },
    initiative: { children: { value: { valueType: "number", nullable: true }, group: { valueType: "number", nullable: true } } },
    relations: { array: { children: { cid: "string", name: "string", impression: "string" } } },
    long_term_memory: "string_list",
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
        y: "number",
        m: "number",
        d: "number",
        h: "number",
        min: "number",
        periods: { array: { children: { key: "string", from: "number", to: "number" } } },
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
        tags: {
          valueType: "string_list",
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
        tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
      children: { attachtags: "string_list", tags: "string_list" },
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

  it("character 根必需声明保护（attachtags/tags 不可删），formula 出结构化视图", () => {
    const m = modelOf(makeTemplate());
    const view = m.buildRootView("character");
    const attachtags = childAt(view, "attachtags") as DeclTerminalNode;
    assert.equal(attachtags.canDelete, false);
    const tags = childAt(view, "tags") as DeclTerminalNode;
    assert.equal(tags.canDelete, false);
    assert.equal(tags.derived, true);
    assert.deepEqual(tags.formula, {
      kind: "union",
      paths: [],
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
    m.addDecl("character", "", { name: "tags", valueType: "string_list" });
    assert.equal((t.character.children as any).tags, "string_list");
    assert.throws(() => m.addDecl("character", "", { name: "tags", valueType: "string_list" }), /已存在/);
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
    assert.throws(() => m.deleteDecl("character", "tags"), /不可删/);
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
      () => m.setDeclFormula("character", "tags", { op: "union", terms: [{ sys: "cid" }, { sys: "cid" }] }),
      /重复/,
    );
  });

  it("expr：仅 number 末端；binds 须解析到同根 number 末端（数组层经下标段）；标识符合法", () => {
    const m = modelOf(makeTemplate());
    // 数组元素内末端可作 binds 目标（[*] 通配或精确下标）
    m.setDeclFormula("world", "hp", { expr: "w + 1", binds: { w: "bag[*].count" } });
    m.setDeclFormula("world", "hp", { expr: "w + 1", binds: { w: "bag[0].count" } });
    assert.throws(() => m.setDeclFormula("world", "loc.name", { expr: "1", binds: {} }), /number 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "  ", binds: {} }), /不能为空/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { x: "loc.name" } }), /number 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { x: "nosuch" } }), /number 末端/);
    assert.throws(() => m.setDeclFormula("world", "hp", { expr: "x + 1", binds: { "1x": "hp" } }), /标识符/);
    assert.throws(() => m.setDeclFormula("world", "hp", { wat: true } as never), /formula 须为/);
  });

  it("character 根模板契约保护：attachtags 不得挂 formula；tags 必须保持 union", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.setDeclFormula("character", "attachtags", { op: "union", terms: [{ attach: [] }] }), /attachtags/);
    assert.throws(() => m.setDeclFormula("character", "tags", null), /union/);
  });

  it("character 根 tags 维持 union 的合法改写放行（attach + sys 项）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setDeclFormula("character", "tags", { op: "union", terms: [{ attach: ["gear"] }, { sys: "cid" }] });
    assert.deepEqual((t.character.children as any).tags.formula, { op: "union", terms: [{ attach: ["gear"] }, { sys: "cid" }] });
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

  it("binds 可穿越嵌套数组元素解析（与服务端内联口径一致）；跨元素结构末端拒绝", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    // parts = {array:{type:part}} 嵌套数组：parts[*].w / parts[0].w 均可解析
    m.setTypeDeclFormula("item", "count", { expr: "w * 2", binds: { w: "parts[*].w" } });
    m.setTypeDeclFormula("item", "count", { expr: "w * 2", binds: { w: "parts[0].w" } });
    assert.throws(() => m.setTypeDeclFormula("item", "count", { expr: "x + 1", binds: { x: "note" } }), /number 末端/);
    assert.throws(() => m.setTypeDeclFormula("item", "count", { expr: "x + 1", binds: { x: "nosuch" } }), /number 末端/);
    assert.throws(() => m.setTypeDeclFormula("item", "note", { expr: "1" }), /number 末端/);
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
    assert.deepEqual(Object.keys(out.character.children), ["attachtags", "tags", "mood", "str", "double_str", "gear", "mp"]);
    assert.deepEqual(Object.keys(out.world.children), ["hp", "pool", "loc", "bag"]);
  });
});

// ---------------------------------------------------------------------------
// 框架声明并入（显示注入：只读呈现，绝不写回）
// ---------------------------------------------------------------------------

describe("var-decl-model：框架声明并入", () => {
  it("character 根视图 = 框架声明（system 标记 + 全操作禁）+ 作者子树原序；world 根 = 框架 time + 作者子树", () => {
    const m = modelOf(makeTemplate());
    const view = m.buildRootView("character");
    assert.deepEqual(view.children.map((n) => n.key), [...SYSTEM_KEYS, "attachtags", "tags", "mood", "str", "double_str", "gear"]);

    // 系统节点：system 标记 + 不可删
    const name = childAt(view, "name") as DeclTerminalNode;
    assert.equal(name.kind, "declTerminal");
    assert.equal(name.valueType, "string");
    assert.equal(name.system, true);
    assert.equal(name.canDelete, false);
    const timer = childAt(view, "timer") as DeclTerminalNode;
    assert.equal(timer.system, true);
    assert.equal(timer.valueType, "number");

    // 系统容器：子字段递归同禁
    const location = childAt(view, "location") as DeclContainerNode;
    assert.equal(location.kind, "declContainer");
    assert.equal(location.system, true);
    assert.equal(location.canDelete, false);
    assert.deepEqual(location.children.map((n) => n.key), ["name", "level"]);
    for (const c of location.children as DeclTerminalNode[]) {
      assert.equal(c.system, true);
      assert.equal(c.canDelete, false);
    }

    // relations = 框架结构化数组（declArray；元素结构内联，无类型引用）
    const relations = childAt(view, "relations") as DeclArrayNode;
    assert.equal(relations.kind, "declArray");
    assert.equal(relations.elementType, null);
    assert.deepEqual(
      (relations.children ?? []).map((n) => n.key),
      ["cid", "name", "impression"],
      "框架数组元素结构内联展开（与 /api/framework 的下发形态一致）",
    );
    assert.equal(relations.system, true);
    assert.equal(relations.canDelete, false);

    // 作者子树不受影响：非 system，必需声明保护不变
    const mood = childAt(view, "mood") as DeclTerminalNode;
    assert.equal(mood.system, false);
    assert.equal(mood.canDelete, true);
    const tags = childAt(view, "tags") as DeclTerminalNode;
    assert.equal(tags.system, false);
    assert.equal(tags.canDelete, false);

    // world 根 = 框架 time（system，只读）+ 作者子树
    const wview = m.buildRootView("world");
    assert.deepEqual(wview.children.map((n) => n.key), ["time", "hp", "pool", "loc", "bag"]);
    const time = childAt(wview, "time") as DeclContainerNode;
    assert.equal(time.system, true);
    assert.equal(time.canDelete, false);
    for (const n of wview.children.slice(1)) assert.equal((n as DeclTerminalNode).system, false);
  });

  it("框架声明路径一切写操作抛错，工作副本不被波及", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    const before = JSON.stringify(t);
    assert.throws(() => m.addDecl("character", "location", { name: "x", valueType: "number" }), /框架声明/);
    assert.throws(() => m.addDecl("character", "relations", { name: "x", valueType: "number" }), /框架声明/);
    assert.throws(() => m.deleteDecl("character", "name"), /框架声明/);
    assert.throws(() => m.deleteDecl("character", "location.name"), /框架声明/);
    assert.throws(() => m.deleteDecl("character", "relations[*].name"), /框架声明/);
    assert.throws(() => m.setDeclFormula("character", "level", { expr: "1", binds: {} }), /框架声明/);
    assert.throws(() => m.setDeclFormula("character", "timer", null), /框架声明/);
    assert.equal(JSON.stringify(t), before);
  });

  it("character 根新增与框架声明键同名 = 冲突拒绝（name/location/timer/…）", () => {
    const m = modelOf(makeTemplate());
    assert.throws(() => m.addDecl("character", "", { name: "name", valueType: "string" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "location", kind: "struct" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "timer", valueType: "number" }), /框架声明同名冲突/);
    assert.throws(() => m.addDecl("character", "", { name: "isPlayer", valueType: "boolean" }), /框架声明同名冲突/);
  });

  it("作者 formula 可绑框架 number 末端 / union attach 项可指框架容器或数组（与服务端并入后解析口径一致）", () => {
    const t = makeTemplate();
    const m = modelOf(t);
    m.setDeclFormula("character", "str", { expr: "lv * 2", binds: { lv: "level.current" } });
    assert.deepEqual((t.character.children as any).str, {
      valueType: "number",
      formula: { expr: "lv * 2", binds: { lv: "level.current" } },
    });
    m.setDeclFormula("character", "tags", { op: "union", terms: [{ attach: ["gear", "location", "relations"] }] });
    assert.deepEqual((t.character.children as any).tags.formula, { op: "union", terms: [{ attach: ["gear", "location", "relations"] }] });
    // 系统 string 末端不是合法 binds 目标
    assert.throws(() => m.setDeclFormula("character", "str", { expr: "x + 1", binds: { x: "name" } }), /number 末端/);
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
        tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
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
    });
    assert.deepEqual(classifyRawDecl({ map: { type: "resource", keys: ["A", "B"] } }), {
      kind: "map",
      elementType: "resource",
      elementChildren: undefined,
      keys: ["A", "B"],
      required: false,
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
    assert.throws(() => m.updateMapKeys("character", "level", ["a"]), /框架声明/);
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
    assert.throws(() => m.renameDecl("character", "stats", "tags"), /必需声明/);
    assert.throws(() => m.renameDecl("character", "stats", "name"), /框架声明/);
    assert.throws(() => m.renameDecl("character", "name", "x"), /框架声明/);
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
      /框架声明/,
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
      childCount: 2,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "traits"), {
      hasChildren: false,
      hasFormula: false,
      childCount: 0,
    }, "引用类型映射的元素字段在类型区，不计入");
    assert.deepEqual(m.inspectDestructiveChange("world", "calc"), {
      hasChildren: true,
      hasFormula: true,
      childCount: 2,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "calc.dbl"), {
      hasChildren: false,
      hasFormula: true,
      childCount: 0,
    });
    assert.deepEqual(m.inspectDestructiveChange("world", "nums"), {
      hasChildren: false,
      hasFormula: false,
      childCount: 0,
    });
    assert.deepEqual(m.inspectTypeFieldDestructiveChange("holder", "items"), {
      hasChildren: false,
      hasFormula: false,
      childCount: 0,
    });
    assert.deepEqual(m.inspectTypeFieldDestructiveChange("item", "note"), {
      hasChildren: false,
      hasFormula: false,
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
        tags: "string_list",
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
    (t.types.Basket.children as any).entries = { array: { children: { value: "number" } }, maxItems: 4, overflow: "evict-oldest" };
    const m = modelOf(t);
    const view = m.buildTypesView();
    const basket = view.children.find((n) => n.key === "Basket") as TypeRootNode;
    const category = childAt(basket, "category") as TypeDeclTerminalNode;
    assert.equal(category.required, false);
    const entries = childAt(basket, "entries") as TypeDeclArrayNode;
    assert.equal(entries.required, false);
    assert.equal(entries.category, false);
    assert.equal(entries.maxItems, 4);
    assert.equal(entries.overflow, "evict-oldest");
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
    assert.throws(() => m.setDeclRequired("world", "time.y", true), /框架声明|只读/);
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
  it("5 种溢出策略都能落声明，清空时两键同时摘除", () => {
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
    assert.deepEqual([...ARRAY_OVERFLOW_POLICIES], [
      "evict-oldest",
      "reject",
      "confirm-evict-oldest",
      "choose-victim",
      "choose-replace",
    ]);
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
    m.setArrayOptions("world", "bag", { category: true, maxItems: 5, overflow: "choose-victim" });
    assert.equal((t.world.children.bag as any).category, true);
    assert.equal((t.world.children.bag as any).maxItems, 5);
    assert.equal((t.world.children.bag as any).overflow, "choose-victim");
    const view = m.buildRootView("world");
    assert.equal((childAt(view, "inbox") as DeclArrayNode).category, true);
    assert.equal((childAt(view, "bag") as DeclArrayNode).category, true);
    // 取消分类只删 category（编辑器同时回传容量，容量保留）
    m.setArrayOptions("world", "bag", { category: false, maxItems: 5, overflow: "choose-victim" });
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
    assert.throws(() => m.setArrayOptions("world", "time.periods", { maxItems: 2, overflow: "reject" }), /框架声明|只读/);
    assert.throws(() => m.setArrayOptions("world", "bag[*]", { maxItems: 2, overflow: "reject" }), /不是已声明的结构化数组/);
  });

  it("setTypeFieldArrayOptions：类型内只开放容量，分类明确拒绝", () => {
    const t = makePresenceTemplate();
    const m = modelOf(t);
    m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: 6, overflow: "choose-replace" });
    assert.deepEqual((t.types.Basket.children as any).entries, {
      array: { children: { value: "number" } },
      maxItems: 6,
      overflow: "choose-replace",
    });
    m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: null, overflow: null });
    assert.deepEqual((t.types.Basket.children as any).entries, { array: { children: { value: "number" } } });
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "entries", { category: true }), /分类数组不得声明在类型/);
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "weight", { maxItems: 2, overflow: "reject" }), /不是已声明的结构化数组/);
    assert.throws(() => m.setTypeFieldArrayOptions("Basket", "entries", { maxItems: 2 }), /必须同时提供或同时清空/);
  });
});
