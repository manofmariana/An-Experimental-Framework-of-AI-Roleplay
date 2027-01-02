/**
 * web/views/var-tree-model.js 单元测试（unit 层）：
 * 纯逻辑数据核心，零 DOM 零网络。只做实例状态编辑（结构编辑已迁世界页 var-decl-model，
 * 见 test/varDeclModel.test.ts）。覆盖：
 * - 视图模型：世界树 = 框架 time + 作者子树（系统末端照常呈现、只读）、实例简写
 *   读出、未声明键 unknown 呈现；
 * - 角色树 = 框架声明（注入自 GET /api/framework）与作者模板深合并后的单树，末端值
 *   直接读外壳（框架字段与作者变量同树，无 typed 投影、无 vars 层、无侧车）；框架字段
 *   里的身份字段 {cid, isPlayer} 与调度字段 {acted, action_used, group, channel,
 *   timer, appearance} 同为仅程序字段，一律只读；
 * - 仅程序字段：值恒只读（徽记与提示），任何写调用拒写；自由字段照常可编；
 *   world.time.clock 恒拒写，作者在 time 下新增的分叉与 world.calendars 照常可编；
 *   从动末端恒拒写；
 * - 结构化数组：可折叠分支、元素增删（按元素结构物化空元素/按下标摘除）、元素内
 *   字段经 `键[下标]` 路径写值（嵌套数组递归）；
 * - 末端写值：直接落实例树外壳（level 子字段、initiative 子字段/
 *   容器整体写入、relations 元素字段、long_term_memory）；world.time.clock 恒拒写；
 * - 隐藏 TAG 槽：角色根/世界根/容器/数组元素/字典条目/末端全部可编（tags: string[][]
 *   与 detags: string[]）——框架末端与作者末端同口径；数组本体不挂载；
 * - 从动判定：声明带 formula / 实例外壳带 formula 均只读且出结构化 formula 只读标注
 *   （含 scan 绑定的公式视图带 hasScan 标记）；
 * - 作者末端写值：外壳改写 / 无实例物化 / 简写物化 / 从动拒写 / valueType 校验；
 * - attachtags/tags 池 = string_list 纯名集合（值编辑走 string[] 校验）；
 * - 附加来源 tags 合并显示（sys.varsTags 读取期合并的只读 attachTags：DNF 渠道链
 *   子集吞并/detags 剥离/extend_tags 扩链/节点级级联/末端级单挂/数组整型挂载 `[*]`
 *   通配/cid 类别按属主分发，world 域 cid 跳过）+ 零泄漏红线（工作副本/保存载荷与
 *   附加前逐字节一致）；
 * - 保存载荷：world/characters = 单树工作副本本体（sys 不经本通道上送）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createVarTreeModel,
  type ArrayElementNode,
  type ArrayNode,
  type ContainerNode,
  type TerminalNode,
  type VarTreeModel,
  type VarTreeNode,
} from "../web/views/var-tree-model.js";

// ---------------------------------------------------------------------------
// 夹具：框架声明（GET /api/framework 同形）+ 作者模板 + 单树实例
// ---------------------------------------------------------------------------

type Tags = string[][];

const shell = (value: unknown, tags: Tags = []) => ({ value, tags });

/** 框架声明载荷（原始 spec + 内联数组元素 + 策略表；character 无 projectionOnly time）。 */
const FRAMEWORK = {
  systemTags: ["aud", "vis", "cid", "channel", "location"],
  tagCategories: ["cid", "channel", "location"],
  character: {
    cid: "string",
    name: "string",
    reaction: "number",
    level: { children: { current: "number", upgraded: "number" } },
    bonus: "number",
    location: { children: { name: "string" } },
    initiative: {
      children: {
        value: { valueType: "number", nullable: true, required: true },
        group: { valueType: "number", nullable: true, required: true },
      },
    },
    relations: { array: { children: { cid: "string", name: "string", impression: "string" } }, required: true },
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
  policies: {
    character: {
      cid: { presence: "required", write: "program" },
      isPlayer: { presence: "required", write: "program" },
      name: { presence: "required", write: "free" },
      level: { presence: "required", write: "free" },
      "level.current": { presence: "required", write: "free" },
      "level.upgraded": { presence: "required", write: "free" },
      bonus: { presence: "required", write: "free" },
      location: { presence: "required", write: "free" },
      "location.name": { presence: "required", write: "free" },
      initiative: { presence: "required", write: "free" },
      "initiative.value": { presence: "required", write: "free" },
      "initiative.group": { presence: "required", write: "free" },
      relations: { presence: "required", write: "free" },
      long_term_memory: { presence: "required", write: "free" },
      acted: { presence: "required", write: "program" },
      action_used: { presence: "required", write: "program" },
      group: { presence: "required", write: "program" },
      channel: { presence: "required", write: "program" },
      timer: { presence: "required", write: "program" },
      appearance: { presence: "required", write: "program" },
    },
    world: {
      time: { presence: "required", write: "program" },
      "time.clock": { presence: "required", write: "program" },
    },
  },
};

/** 角色框架字段实例（外壳；测试用例各自覆盖差异项）。 */
function frameworkTree(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cid: shell("C1001"),
    name: shell("甲"),
    gender: shell("女"),
    age: shell("20"),
    personality: shell("谨慎。"),
    tools: [],
    reaction: shell(3),
    level: { current: shell(2), upgraded: shell(1) },
    bonus: shell(4),
    location: { name: shell("酒馆"), level: shell(2) },
    initiative: { value: shell(null), group: shell(null) },
    relations: [],
    long_term_memory: shell(["记忆一", "记忆二"]),
    acted: shell(false),
    action_used: shell(false),
    group: shell(0),
    channel: shell(null),
    timer: shell(120),
    isPlayer: shell(false),
    appearance: shell(false),
    ...overrides,
  };
}

function makeWorking() {
  const template = {
    world: {
      children: {
        hp: "number",
        luck: "number",
        pool: "tag_list",
        loc: { children: { name: "string", items: "string_list" } },
        bag: { array: { type: "item" } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        mood: "string",
        str: "number",
        double_str: { valueType: "number", formula: { expr: "str * 2", binds: { str: "str" } } },
        gear: { array: { type: "item" } },
        // 已移出系统末端的作者档案字段（作者模板自行声明，稀疏挂在系统沿途节点下）
        location: { children: { level: "number" } },
        gender: "string",
        age: "string",
        personality: "string",
      },
    },
    types: {
      item: { children: { count: "number", note: "string", parts: { array: { type: "part" } } } },
      part: { children: { w: "number" } },
    },
  };
  return {
    framework: FRAMEWORK,
    sys: {
      varsTemplate: template,
      varsTags: { world: {}, character: {} },
    },
    world: {
      time: { clock: shell(1440) }, // 程序分支（编辑器不呈现）
      hp: 5, // 简写末端
      luck: { value: 7, tags: [], formula: { expr: "1 + 1" } }, // 实例携带 formula → 从动
      loc: { name: "酒馆" }, // items 无实例
      bag: [{ count: 1, parts: [{ w: 2 }] }],
    },
    characters: {
      C1001: frameworkTree({
        name: shell("甲", [["闻名"]]),
        relations: [
          {
            cid: shell("C1002"),
            name: shell("乙"),
            impression: shell("老友"),
          },
        ],
        // 作者变量并入同一棵树（根级；外壳与简写混合）
        attachtags: shell(["暴怒"]),
        mood: "开心", // 简写末端
        str: shell(3, [["冷静"]]),
        double_str: shell(6),
      }),
      C1002: frameworkTree({
        cid: shell("C1002"),
        name: shell("乙"),
        attachtags: shell([]),
        custom: shell(9), // 未声明键 → unknown 呈现
      }),
    } as Record<string, Record<string, unknown>>,
  };
}

type Working = ReturnType<typeof makeWorking>;

function modelOf(working: Working): VarTreeModel {
  return createVarTreeModel({
    world: working.world,
    characters: working.characters,
    sys: working.sys,
    framework: working.framework,
  });
}

/** 按键取子节点（断言存在）。 */
function childAt(view: { children: VarTreeNode[] }, key: string): VarTreeNode {
  const hit = view.children.find((n) => n.key === key);
  assert.ok(hit, `缺节点 ${key}`);
  return hit;
}

function terminalOf(view: { children: VarTreeNode[] }, key: string): TerminalNode {
  const node = childAt(view, key);
  assert.equal(node.kind, "terminal", `${key} 应为末端`);
  return node as TerminalNode;
}

/** 角色树根对象（实例树本体；断言写值用）。 */
function charTree(w: Working, cid = "C1001"): Record<string, any> {
  return w.characters[cid] as Record<string, any>;
}

// ---------------------------------------------------------------------------
// 视图模型
// ---------------------------------------------------------------------------

describe("var-tree-model：视图模型", () => {
  it("世界树 = 框架 time + 作者子树；系统末端只读、简写末端读出值、结构化数组展开元素", () => {
    const m = modelOf(makeWorking());
    const tree = m.buildTree("world");
    const keys = tree.children.map((n) => n.key);
    assert.deepEqual(keys, ["time", "hp", "luck", "pool", "loc", "bag"]);

    // 框架 time：系统沿途容器照常呈现；其系统末端只读
    const time = childAt(tree, "time") as ContainerNode;
    assert.equal(time.kind, "container");
    assert.equal(terminalOf(time, "clock").system, true);
    assert.match(terminalOf(time, "clock").systemHint!, /仅程序/);

    const hp = terminalOf(tree, "hp");
    assert.equal(hp.valueType, "number");
    assert.equal(hp.hasInstance, true);
    assert.equal(hp.value, 5); // 简写容错读出
    assert.deepEqual(hp.tags, []);
    assert.equal(hp.derived, false);
    assert.equal(hp.system, false);

    const loc = childAt(tree, "loc") as ContainerNode;
    assert.equal(loc.kind, "container");
    assert.equal(terminalOf(loc, "name").value, "酒馆");
    const items = terminalOf(loc, "items");
    assert.equal(items.hasInstance, false); // 有声明无实例
    assert.equal(items.value, undefined);

    const bag = childAt(tree, "bag") as ArrayNode;
    assert.equal(bag.kind, "array");
    assert.equal(bag.elementType, "item");
    assert.equal(bag.children.length, 1);
    const sword = bag.children[0] as ArrayElementNode;
    assert.equal(sword.kind, "arrayElement");
    assert.equal(sword.key, "0");
    assert.equal(sword.path, "bag[0]");
    assert.equal(sword.canRemoveElement, true);
    assert.equal(terminalOf(sword, "count").value, 1);
    assert.equal(terminalOf(sword, "note").hasInstance, false);
    const parts = childAt(sword, "parts") as ArrayNode;
    assert.equal(parts.kind, "array"); // 嵌套数组
    assert.equal(parts.children.length, 1); // 一个零件元素
    assert.equal((parts.children[0] as ArrayElementNode).path, "bag[0].parts[0]");
  });

  it("从动判定：声明带 formula 与实例外壳带 formula 均只读且出结构化只读标注", () => {
    const m = modelOf(makeWorking());
    const world = m.buildTree("world");
    const luck = terminalOf(world, "luck"); // 实例 formula
    assert.equal(luck.derived, true);
    assert.match(luck.formulaText!, /1 \+ 1/);
    assert.deepEqual(luck.formula, { kind: "expr", expr: "1 + 1", binds: {}, hasScan: false });

    const char = m.buildTree("C1001");
    const dbl = terminalOf(char, "double_str"); // 声明 formula
    assert.equal(dbl.derived, true);
    assert.deepEqual(dbl.formula, { kind: "expr", expr: "str * 2", binds: { str: "str" }, hasScan: false });

    const hasTag = terminalOf(char, "has_tag"); // union 从动
    assert.equal(hasTag.valueType, "tag_object_list");
    assert.equal(hasTag.derived, true);
    assert.deepEqual(hasTag.formula, {
      kind: "union",
      paths: [],
      bans: [],
      sys: { cid: false, location: false, channel: false },
      hasAttach: true,
    });
  });

  it("含 scan 绑定的 formula 视图带 hasScan 标记（只读保护；不在此编辑器编辑）", () => {
    const working = makeWorking();
    (working.sys.varsTemplate.world.children as any).debuff = {
      valueType: "number",
      formula: {
        expr: "base + bonus",
        binds: {
          base: "hp",
          bonus: { scan: { source: ["loc.name"], pattern: "stat_mod", target: "HP", base: "hp" } },
        },
      },
    };
    const node = terminalOf(modelOf(working).buildTree("world"), "debuff");
    assert.equal(node.derived, true);
    assert.equal(node.formula?.kind, "expr");
    if (node.formula === null || node.formula.kind !== "expr") throw new Error("debuff 应呈现 expr 公式视图");
    assert.equal(node.formula.hasScan, true);
    assert.deepEqual(node.formula.binds.bonus, {
      scan: { source: ["loc.name"], pattern: "stat_mod", target: "HP", base: "hp" },
    });
  });

  it("角色树：框架声明在前（程序字段只读徽记）、作者变量随后，同一棵树不分区", () => {
    const m = modelOf(makeWorking());
    const tree = m.buildTree("C1001");
    const keys = tree.children.map((n) => n.key);
    assert.deepEqual(keys, [
      "cid", "name", "reaction", "level", "bonus",
      "location", "initiative", "relations", "long_term_memory", "tools",
      "acted", "action_used", "group", "channel", "timer", "isPlayer", "appearance",
      "attachtags", "has_tag", "mood", "str", "double_str", "gear",
      "gender", "age", "personality",
    ]);

    // 框架末端 = 标准末端节点（值直接读外壳）
    const name = terminalOf(tree, "name");
    assert.equal(name.valueType, "string");
    assert.equal(name.value, "甲");
    assert.equal(name.system, false);
    assert.deepEqual(name.tags, [["闻名"]]); // 外壳 tags（唯一 TAG 存储）
    assert.deepEqual(terminalOf(tree, "long_term_memory").value, ["记忆一", "记忆二"]);

    // 仅程序字段（策略表 write=program）：system 徽记（值只读）；timer 有值、channel null 原样
    for (const key of ["cid", "acted", "action_used", "group", "channel", "timer", "isPlayer", "appearance"]) {
      assert.equal(terminalOf(tree, key).system, true, key);
    }
    assert.equal(terminalOf(tree, "timer").value, 120);
    assert.equal(terminalOf(tree, "channel").value, null);
    // 自由框架字段末端不带 system 徽记（值本就可编）；容器/数组节点不参与徽记分档
    for (const key of ["name", "bonus", "long_term_memory"]) {
      assert.equal(terminalOf(tree, key).system, false, key);
    }

    // 已移出系统末端的作者档案字段：普通作者末端（可编、无「仅程序」徽记）
    for (const key of ["gender", "age", "personality"]) {
      assert.equal(terminalOf(tree, key).system, false, key);
      assert.equal(terminalOf(tree, key).hasInstance, true, key);
    }

    // location = 系统沿途容器（name 为系统末端），level 为作者在沿途路径下的分叉
    const location = childAt(tree, "location") as ContainerNode;
    assert.equal(location.kind, "container");
    assert.equal(terminalOf(location, "name").value, "酒馆");
    assert.equal(terminalOf(location, "level").value, 2);
    assert.equal(terminalOf(location, "level").system, false, "location.level 已移出系统末端");
    const initiative = childAt(tree, "initiative") as ContainerNode;
    assert.equal(initiative.kind, "container");
    assert.deepEqual(initiative.children.map((c) => (c as TerminalNode).value), [null, null]);
    assert.ok(initiative.children.every((c) => c.kind === "terminal" && c.hasInstance));

    // relations = 结构化数组（元素结构内联；元素字段为外壳，按下标展开）
    const relations = childAt(tree, "relations") as ArrayNode;
    assert.equal(relations.kind, "array");
    assert.equal(relations.elementType, null);
    const entry = relations.children[0] as ArrayElementNode;
    assert.equal(entry.kind, "arrayElement");
    assert.equal(entry.key, "0");
    assert.equal(entry.path, "relations[0]");
    assert.equal(terminalOf(entry, "cid").value, "C1002");
    assert.equal(terminalOf(entry, "name").value, "乙");
    assert.equal(terminalOf(entry, "impression").value, "老友");

    // 作者变量照常：attachtags = string_list 纯名集合、tags 从动标注
    const attachtags = terminalOf(tree, "attachtags");
    assert.equal(attachtags.valueType, "string_list");
    assert.deepEqual(attachtags.value, ["暴怒"]);
    assert.equal(terminalOf(tree, "mood").value, "开心"); // 简写读出
    assert.deepEqual(terminalOf(tree, "str").tags, [["冷静"]]);
  });

  it("实例侧未声明键以 unknown 只读呈现（不静默隐藏）", () => {
    const m = modelOf(makeWorking());
    const tree = m.buildTree("C1002");
    const custom = childAt(tree, "custom");
    assert.equal(custom.kind, "unknown");
  });

  it("listScopes = 世界 + 各 CID；getTagNames 来自 framework.systemTags", () => {
    const m = modelOf(makeWorking());
    assert.deepEqual(
      m.listScopes().map((s) => s.id),
      ["world", "C1001", "C1002"],
    );
    assert.equal(m.listScopes()[0]!.label, "世界");
    assert.deepEqual(m.getTagNames(), ["aud", "vis", "cid", "channel", "location"]);
  });
});

// ---------------------------------------------------------------------------
// 框架末端写值（直接落实例树外壳）
// ---------------------------------------------------------------------------

describe("var-tree-model：框架末端写值", () => {
  it("string/number/string_list 框架末端写值", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "name", "新名");
    assert.deepEqual(charTree(w)["name"], { value: "新名", tags: [["闻名"]] }, "外壳 value 原位改，tags 不动");
    m.writeTerminalValue("C1001", "reaction", 9);
    assert.equal(charTree(w)["reaction"].value, 9);
    m.writeTerminalValue("C1001", "long_term_memory", ["甲一", "乙二"]);
    assert.deepEqual(charTree(w)["long_term_memory"].value, ["甲一", "乙二"]);
  });

  it("location 子字段与 initiative 两末端独立写入；容器整体写入须子字段齐全", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "location.level", 5);
    assert.deepEqual(charTree(w)["location"], { name: shell("酒馆"), level: shell(5) });
    assert.deepEqual(charTree(w)["name"].tags, [["闻名"]], "同容器兄弟末端 tags 不受影响");

    m.writeTerminalValue("C1001", "initiative.value", 3);
    m.writeTerminalValue("C1001", "initiative.group", 1);
    assert.deepEqual(charTree(w)["initiative"], { value: shell(3), group: shell(1) });
    // 整容器写入缺子字段被拒
    assert.throws(() => m.writeTerminalValue("C1001", "initiative", { value: 3 }), /须齐全/);
    // 两值齐全 → 整容器写入
    m.writeTerminalValue("C1001", "initiative", { value: 4, group: 2 });
    assert.deepEqual(charTree(w)["initiative"], { value: shell(4), group: shell(2) });
    // 子字段继续可写
    m.writeTerminalValue("C1001", "initiative.group", 0);
    assert.deepEqual(charTree(w)["initiative"], { value: shell(4), group: shell(0) });
  });

  it("值类型错配即抛；仅程序字段拒写；未知路径拒写；world.time 恒拒写", () => {
    const m = modelOf(makeWorking());
    assert.throws(() => m.writeTerminalValue("C1001", "reaction", "x"), /错配/);
    assert.throws(() => m.writeTerminalValue("C1001", "long_term_memory", [1]), /错配/);
    assert.throws(() => m.writeTerminalValue("C1001", "timer", 5), /只读/);
    assert.throws(() => m.writeTerminalValue("C1001", "acted", true), /只读/);
    assert.throws(() => m.writeTerminalValue("C1001", "isPlayer", true), /只读/);
    assert.throws(() => m.writeTerminalValue("C1001", "nosuch", 1), /不是已声明的末端/);
    assert.throws(() => m.writeTerminalValue("world", "name", "x"), /不是已声明的末端/);
    // world.time 整棵子树 = 仅程序（直编不可写，模型层同样拒）
    assert.throws(() => m.writeTerminalValue("world", "time.clock", 5), /只读/);
    assert.throws(() => m.writeTerminalValue("world", "time", { y: 1 }), /只读/);
  });

  it("relations 元素字段经末端写值；条目增删走数组元素通道", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "relations[0].name", "乙改");
    assert.deepEqual(charTree(w)["relations"][0], {
      cid: shell("C1002"),
      name: shell("乙改"),
      impression: shell("老友"),
    });

    m.addRelationEntry("C1001", "C1003");
    assert.deepEqual(charTree(w)["relations"][1], {
      cid: shell("C1003"),
      name: shell(""),
      impression: shell(""),
    });
    assert.throws(() => m.addRelationEntry("C1001", "C1003"), /已存在/);
    assert.throws(() => m.addRelationEntry("C1001", "@C1002"), /已存在/, "前导 @ 归一化后判重");
    m.writeTerminalValue("C1001", "relations[1].impression", "陌生");
    assert.equal(charTree(w)["relations"][1].impression.value, "陌生");

    // 视图立刻反映
    const relationsView = childAt(m.buildTree("C1001"), "relations") as ArrayNode;
    assert.deepEqual(relationsView.children.map((c) => c.key), ["0", "1"]);

    m.removeArrayElement("C1001", "relations", 0);
    assert.deepEqual(charTree(w)["relations"].map((e: any) => e.cid.value), ["C1003"]);
    assert.throws(() => m.removeArrayElement("C1001", "relations", 5), /不存在/);
    // relations 之外的框架数组不存在；框架数组元素新增走 addRelationEntry
    assert.throws(() => m.addArrayElement("C1001", "relations"), /addRelationEntry/);
  });
});

// ---------------------------------------------------------------------------
// 仅程序字段恒只读、自由字段可写
// ---------------------------------------------------------------------------

describe("var-tree-model：仅程序字段恒只读、自由字段可写", () => {
  it("身份与调度字段一律只读，带「仅程序」提示；写调用全部拒写", () => {
    const m = modelOf(makeWorking());
    const tree = m.buildTree("C1001");
    const programValues: Record<string, unknown> = {
      cid: "C9999",
      isPlayer: true,
      timer: 5,
      group: 2,
      channel: 7,
      acted: true,
      action_used: true,
      appearance: true,
    };
    for (const [key, value] of Object.entries(programValues)) {
      const node = terminalOf(tree, key);
      assert.equal(node.system, true, key);
      assert.match(node.systemHint!, /仅程序/, key);
      assert.throws(() => m.writeTerminalValue("C1001", key, value), /只读/, key);
    }
    // world.time 整容器与系统末端一律只读
    const time = childAt(m.buildTree("world"), "time") as ContainerNode;
    assert.equal(terminalOf(time, "clock").system, true);
    assert.throws(() => m.writeTerminalValue("world", "time.clock", 1), /只读/);
    assert.throws(() => m.writeTerminalValue("world", "time", { clock: 1 }), /只读/);
  });

  it("world.time 下作者扩展字段可直编（season），系统末端仍拒写", () => {
    const w = makeWorking();
    (w.sys.varsTemplate as any).world.children.time = { children: { season: "string" } };
    (w.world as any).time.season = shell("夏");
    const m = modelOf(w);
    const time = childAt(m.buildTree("world"), "time") as ContainerNode;
    assert.equal(terminalOf(time, "season").system, false, "作者分叉不继承 time 的仅程序标记");
    assert.equal(terminalOf(time, "clock").system, true);
    m.writeTerminalValue("world", "time.season", "秋");
    assert.equal((w.world as any).time.season.value, "秋");
    assert.throws(() => m.writeTerminalValue("world", "time.clock", 2), /只读/);
    assert.throws(() => m.writeTerminalValue("world", "time", { season: "冬" }), /只读/);
  });

  it("world.calendars 是作者结构化数组：自由可编（含元素内字段）", () => {
    const w = makeWorking();
    (w.sys.varsTemplate as any).world.children.calendars = {
      array: { children: { name: "string", T: { array: { children: { name: "string", value: "string" } } } } },
    };
    (w.world as any).calendars = [
      { name: shell("安历"), T: [{ name: shell("年"), value: shell("12") }] },
    ];
    const m = modelOf(w);
    const calendars = childAt(m.buildTree("world"), "calendars") as ArrayNode;
    assert.equal(calendars.canAddElement, true, "作者数组开放元素增删");
    const element = calendars.children[0] as ArrayElementNode;
    assert.equal(terminalOf(element, "name").value, "安历");
    m.writeTerminalValue("world", "calendars[0].name", "公约历");
    assert.equal((w.world as any).calendars[0].name.value, "公约历");
    m.writeTerminalValue("world", "calendars[0].T[0].value", "99");
    assert.equal((w.world as any).calendars[0].T[0].value.value, "99");
    m.addArrayElement("world", "calendars");
    assert.equal((w.world as any).calendars.length, 2);
    m.removeArrayElement("world", "calendars", 1);
    assert.equal((w.world as any).calendars.length, 1);
  });

  it("自由字段与作者变量照常可写；从动末端仍拒写；值类型校验照旧", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "name", "乙");
    m.writeTerminalValue("C1001", "level.current", 3);
    m.writeTerminalValue("C1001", "level.upgraded", 2);
    m.writeTerminalValue("C1001", "bonus", 5);
    m.writeTerminalValue("C1001", "location.name", "广场");
    m.writeTerminalValue("C1001", "initiative.value", 12);
    m.writeTerminalValue("C1001", "attachtags", ["冷静"]);
    m.writeTerminalValue("C1001", "mood", "低落");
    assert.equal(charTree(w)["name"].value, "乙");
    assert.deepEqual(charTree(w)["level"], { current: shell(3), upgraded: shell(2) });
    assert.equal(charTree(w)["bonus"].value, 5);
    assert.equal(charTree(w)["location"].name.value, "广场");
    assert.equal(charTree(w)["initiative"].value.value, 12);
    assert.deepEqual(charTree(w)["attachtags"].value, ["冷静"]);
    assert.equal(charTree(w)["mood"].value, "低落");

    // 从动末端任何通道不接收手写值；值类型错配照旧抛
    assert.throws(() => m.writeTerminalValue("C1001", "has_tag", ["冷静"]), /从动/);
    assert.throws(() => m.writeTerminalValue("C1001", "double_str", 6), /从动/);
    assert.throws(() => m.writeTerminalValue("C1001", "level.current", "3"), /错配/);
    assert.throws(() => m.writeTerminalValue("C1001", "bonus", true), /错配/);
  });
});

// ---------------------------------------------------------------------------
// 作者末端写值与 tags 编辑
// ---------------------------------------------------------------------------

describe("var-tree-model：作者末端写值", () => {
  it("外壳改写 / 无实例物化 / 简写物化（都在实例树本身上）", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("world", "hp", 42); // 简写 → 物化外壳
    assert.deepEqual(w.world.hp, { value: 42, tags: [] });
    m.writeTerminalValue("world", "loc.items", ["面包", "钥匙"]); // 无实例 → 物化
    const loc = w.world.loc as Record<string, unknown>;
    assert.deepEqual(loc.items, { value: ["面包", "钥匙"], tags: [] });
    m.writeTerminalValue("C1001", "mood", "低落"); // 角色域简写物化
    assert.deepEqual(charTree(w)["mood"], { value: "低落", tags: [] });
    m.writeTerminalValue("C1001", "str", 9); // 外壳改写：tags 保留
    assert.deepEqual(charTree(w)["str"], { value: 9, tags: [["冷静"]] });
  });

  it("从动末端拒写（声明 formula / 实例 formula）", () => {
    const m = modelOf(makeWorking());
    assert.throws(() => m.writeTerminalValue("C1001", "double_str", 9), /从动/);
    assert.throws(() => m.writeTerminalValue("world", "luck", 9), /从动/);
  });

  it("valueType 校验：错配即抛，不污染副本", () => {
    const w = makeWorking();
    const m = modelOf(w);
    assert.throws(() => m.writeTerminalValue("world", "hp", "x"), /错配/);
    assert.throws(() => m.writeTerminalValue("world", "hp", Number.NaN), /错配/);
    assert.throws(() => m.writeTerminalValue("world", "loc.items", [1]), /错配/);
    assert.equal(w.world.hp, 5); // 未污染
    assert.throws(() => m.writeTerminalValue("world", "nosuch", 1), /不是已声明的末端/);
  });

  it("attachtags（string_list 纯名集合）值编辑走 writeTerminalValue 同一校验", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "attachtags", ["自由输入名"]);
    assert.deepEqual(charTree(w)["attachtags"].value, ["自由输入名"]);
    assert.throws(() => m.writeTerminalValue("C1001", "attachtags", [{ name: "x", level: 1 }]), /错配/);
  });

  it("数组元素内末端写值（`键[下标]` 路径；嵌套数组递归）", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalValue("world", "bag[0].count", 3);
    assert.deepEqual((w.world.bag as Record<string, unknown>[])[0]!.count, { value: 3, tags: [] });
    m.writeTerminalValue("world", "bag[0].note", "锋利"); // 无实例物化
    assert.deepEqual((w.world.bag as Record<string, unknown>[])[0]!.note, { value: "锋利", tags: [] });
    m.writeTerminalValue("world", "bag[0].parts[0].w", 9); // 嵌套数组
    const parts = (w.world.bag as Record<string, unknown>[])[0]!.parts as Record<string, unknown>[];
    assert.deepEqual(parts[0]!.w, { value: 9, tags: [] });
    m.writeTerminalValue("world", "bag[2].count", 1); // 元素缺失沿途补建（防御路径，DOM 只渲染已有元素）
    assert.deepEqual((w.world.bag as Record<string, unknown>[])[2], { count: { value: 1, tags: [] } });
  });
});

// ---------------------------------------------------------------------------
// 外壳 tags 编辑（唯一 TAG 存储；框架末端与作者末端同口径）
// ---------------------------------------------------------------------------

describe("var-tree-model：外壳 tags 编辑", () => {
  it("作者末端：合法写入；非法渠道链形状即抛；简写物化保留原值", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalTags("C1001", "str", [["暴怒"]]);
    assert.equal(charTree(w)["str"].value, 3); // 原值保留
    assert.deepEqual(charTree(w)["str"].tags, [["暴怒"]]);

    m.writeTerminalTags("C1001", "mood", [["冷静", "公开"]]); // 简写物化 + 合取链
    assert.deepEqual(charTree(w)["mood"], { value: "开心", tags: [["冷静", "公开"]] });

    // 空链（无门槛）合法
    m.writeTerminalTags("C1001", "str", [[]]);
    assert.deepEqual(charTree(w)["str"].tags, [[]]);

    assert.throws(() => m.writeTerminalTags("C1001", "str", "x" as never), /形状非法/);
    assert.throws(() => m.writeTerminalTags("C1001", "str", ["x"] as never), /形状非法/);
    assert.throws(() => m.writeTerminalTags("C1001", "str", [[""]]), /形状非法/);
    assert.throws(() => m.writeTerminalTags("C1001", "str", [[{ name: "x" } as never]]), /形状非法/);
  });

  it("数组元素内末端 tags 写外壳（元素自身无 tags 挂载位）", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalTags("world", "bag[0].count", [["暴怒"]]);
    const bag = w.world.bag as Record<string, unknown>[];
    assert.deepEqual((bag[0]!.count as { tags: unknown }).tags, [["暴怒"]]);
    // 数组节点/元素对象不是末端：拒绝
    assert.throws(() => m.writeTerminalTags("world", "bag", []), /不是已声明的末端/);
    assert.throws(() => m.writeTerminalTags("world", "bag[0]", []), /不是已声明的末端/);
  });

  it("框架末端：tags 直接写外壳（值不动，无侧车）；relations 元素同口径", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.writeTerminalTags("C1001", "name", [["冷静"]]);
    assert.deepEqual(charTree(w)["name"], { value: "甲", tags: [["冷静"]] });
    // 视图立刻反映
    assert.deepEqual(terminalOf(m.buildTree("C1001"), "name").tags, [["冷静"]]);

    m.writeTerminalTags("C1001", "relations[0].name", [["暴怒"]]);
    assert.deepEqual(charTree(w)["relations"][0].name.tags, [["暴怒"]]);
    // 调度字段的外壳 tags 同样可编（tags 不是只程序通道的值）
    m.writeTerminalTags("C1001", "timer", [["冷静"]]);
    assert.deepEqual(charTree(w)["timer"], { value: 120, tags: [["冷静"]] });

    m.writeTerminalTags("C1001", "name", []); // 空表 = 清空外壳 tags
    assert.deepEqual(charTree(w)["name"].tags, []);
    // relations 条目删除只摘元素（无侧车需要重映射）
    m.writeTerminalTags("C1001", "relations[0].impression", [["冷静"]]);
    m.addRelationEntry("C1001", "C1009");
    m.writeTerminalTags("C1001", "relations[1].name", [["闻名"]]);
    m.removeArrayElement("C1001", "relations", 0);
    assert.equal(charTree(w)["relations"].length, 1);
    assert.deepEqual(charTree(w)["relations"][0].name.tags, [["闻名"]], "下标前移");
  });
});

// ---------------------------------------------------------------------------
// 结构化数组元素增删（状态操作：只动实例不动模板）
// ---------------------------------------------------------------------------

describe("var-tree-model：数组元素增删", () => {
  it("新增元素按元素结构物化空白（嵌套容器递归、嵌套数组留空），不动模板", () => {
    const w = makeWorking();
    const m = modelOf(w);
    const tplBefore = JSON.stringify(w.sys.varsTemplate);
    m.addArrayElement("world", "bag");
    assert.deepEqual((w.world.bag as any)[1], {
      count: { value: 0, tags: [] },
      note: { value: "", tags: [] },
      parts: [], // 嵌套数组空白起步
    });
    assert.equal(JSON.stringify(w.sys.varsTemplate), tplBefore); // 模板不动

    // 角色域：数组实例整体缺失时补建
    m.addArrayElement("C1001", "gear");
    assert.deepEqual(charTree(w)["gear"][0].count, { value: 0, tags: [] });

    const bag = childAt(m.buildTree("world"), "bag") as ArrayNode;
    assert.deepEqual(bag.children.map((n) => n.key), ["0", "1"]);
  });

  it("系统数组 tools 与作者数组同口径开放元素增删（relations 仍走 cid 通道）", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.addArrayElement("C1001", "tools");
    const tools = charTree(w)["tools"] as any[];
    assert.equal(tools.length, 1);
    assert.deepEqual(tools[0], { name: shell(""), methods: shell([]), list: shell([]) });
    m.writeTerminalValue("C1001", "tools[0].name", "罗盘");
    assert.equal(tools[0].name.value, "罗盘");
    m.removeArrayElement("C1001", "tools", 0);
    assert.deepEqual(charTree(w)["tools"], []);
    assert.throws(() => m.addArrayElement("C1001", "relations"), /addRelationEntry/);
  });

  it("非数组路径拒绝；框架数组走 addRelationEntry", () => {
    const m = modelOf(makeWorking());
    assert.throws(() => m.addArrayElement("world", "loc"), /不是结构化数组/);
    assert.throws(() => m.addArrayElement("C1001", "relations"), /addRelationEntry/);
    assert.throws(() => m.removeArrayElement("world", "loc", 0), /不是结构化数组/);
    assert.throws(() => m.removeArrayElement("world", "bag", 9), /不存在/);
  });

  it("删除元素只动实例不动模板", () => {
    const w = makeWorking();
    const m = modelOf(w);
    const tplBefore = JSON.stringify(w.sys.varsTemplate);
    m.removeArrayElement("world", "bag", 0);
    assert.deepEqual(w.world.bag, []);
    assert.equal(JSON.stringify(w.sys.varsTemplate), tplBefore);
    assert.throws(() => m.removeArrayElement("world", "bag", 0), /不存在/);
  });
});

// ---------------------------------------------------------------------------
// 保存载荷
// ---------------------------------------------------------------------------

describe("var-tree-model：保存载荷", () => {
  it("getPayload 返回编辑后的工作副本本体（两域都是单树；sys 不经本通道）", () => {
    const w = makeWorking();
    const m = modelOf(w);
    const tplBefore = JSON.stringify(w.sys.varsTemplate);
    m.writeTerminalValue("world", "hp", 42);
    const payload = m.getPayload();
    assert.equal(payload.world, w.world);
    assert.equal(payload.characters, w.characters);
    assert.deepEqual((payload.world as Record<string, unknown>).hp, { value: 42, tags: [] });
    assert.equal(JSON.stringify(w.sys.varsTemplate), tplBefore); // 状态编辑不动模板
  });
});

// ---------------------------------------------------------------------------
// 附加来源 tags 合并显示（vars-tags 读取期合并的只读镜像；零泄漏红线）
// ---------------------------------------------------------------------------

/** 含 TAG 附加条目的工作副本：根级级联 / 末端级单挂 / 整型挂载 / cid 类别分发齐备。 */
function makeWorkingWithAttach() {
  const w = makeWorking();
  (w.sys as any).varsTags = {
    world: {
      tags: [["全域"]], // 根节点级：级联到 world 全部末端
      children: {
        loc: { tags: [[{ category: "cid" }]] }, // world 域无属主：cid 条目跳过（loc 子树零新增）
        bag: { tags: [[{ category: "channel" }]], array: "item" }, // 整型挂载：扇出到 item 全部末端（[*] 占位）
      },
    },
    character: {
      tags: [
        [{ category: "cid" }], // character 根：cid 按属主分发到全部末端
        ["冷静"], // 与 str 实例持有同链：显示按链签名去重（实例优先）
      ],
      children: {
        str: { tags: [["刚毅"]] }, // 末端级单挂
        gear: { tags: [["随身"]], array: "item" }, // 整型挂载
      },
    },
  };
  return w;
}

describe("var-tree-model：附加来源 tags 合并显示（只读）", () => {
  it("节点级级联：根条目挂到全部后代末端；末端级单挂只挂本末端", () => {
    const m = modelOf(makeWorkingWithAttach());
    const world = m.buildTree("world");
    // 根级级联：hp/loc.name 都挂「全域」
    assert.deepEqual(terminalOf(world, "hp").attachTags, [["全域"]]);
    const loc = childAt(world, "loc") as ContainerNode;
    assert.deepEqual(terminalOf(loc, "name").attachTags, [["全域"]]);
    // world 域无属主：loc 上的 cid 条目跳过（loc.name 只有根级「全域」）

    const tree = m.buildTree("C1001");
    // 末端级单挂：str 挂「刚毅」，mood 不挂
    assert.deepEqual(terminalOf(tree, "str").attachTags, [
      ["C1001"],
      ["刚毅"],
    ]);
    assert.deepEqual(terminalOf(tree, "mood").attachTags, [
      ["C1001"],
      ["冷静"],
    ]);
  });

  it("cid 类别按当前 scope 角色 CID 分发；与实例持有同名按名去重（实例优先）", () => {
    const m = modelOf(makeWorkingWithAttach());
    // C1001/C1002 各自分发自身 CID；框架末端同样覆盖
    assert.deepEqual(terminalOf(m.buildTree("C1001"), "name").attachTags, [
      ["C1001"],
      ["冷静"],
    ]);
    assert.deepEqual(terminalOf(m.buildTree("C1002"), "attachtags").attachTags, [
      ["C1002"],
      ["冷静"],
    ]);
    // str 实例已持有 ["冷静"]：附加同链条目去重不出现
    const strAttach = terminalOf(m.buildTree("C1001"), "str").attachTags;
    assert.ok(strAttach.every((chain) => !(chain.length === 1 && chain[0] === "冷静")), "实例持有的同链附加条目应去重");
  });

  it("整型挂载：数组层 [*] 占位按下标匹配（含嵌套数组）", () => {
    const m = modelOf(makeWorkingWithAttach());
    const world = m.buildTree("world");
    const bag = childAt(world, "bag") as ArrayNode;
    const sword = bag.children[0] as ArrayElementNode;
    // bag {tags:[channel], array:item} → bag[*] 全部末端
    assert.deepEqual(terminalOf(sword, "count").attachTags, [
      ["全域"],
      ["channel"],
    ]);
    // 嵌套数组 parts：bag[*].parts[*].w
    const parts = childAt(sword, "parts") as ArrayNode;
    const blade = parts.children[0] as ArrayElementNode;
    assert.deepEqual(terminalOf(blade, "w").attachTags, [
      ["全域"],
      ["channel"],
    ]);
  });

  it("零泄漏红线：附加来源只作显示——工作副本/保存载荷与附加前逐字节一致", () => {
    const w = makeWorkingWithAttach();
    const before = JSON.stringify({ world: w.world, characters: w.characters });
    const m = modelOf(w);
    // 显示层确认附加条目在场
    assert.ok(terminalOf(m.buildTree("C1001"), "str").attachTags.length > 0);
    assert.ok(terminalOf(m.buildTree("world"), "hp").attachTags.length > 0);
    // 保存载荷与附加前完全一致（getPayload 即工作副本本体）
    assert.equal(JSON.stringify(m.getPayload()), before, "保存载荷不得含附加来源条目");
    // 编辑实例 tags 后仍不混入附加条目
    m.writeTerminalTags("C1001", "str", [["暴怒"]]);
    assert.deepEqual(charTree(w)["str"].tags, [["暴怒"]]);
    // 除上述实例 tags 编辑外，其余与附加前一致（外壳 tags 即唯一存储，无侧车可泄漏）
    const after = JSON.parse(JSON.stringify(m.getPayload())) as any;
    after.characters.C1001.str.tags = [["冷静"]]; // 还原编辑位再整体比对
    assert.deepEqual(after, JSON.parse(before));
  });

  it("无 varsTags/无类别声明时 attachTags 恒为空（旧档兼容）", () => {
    const m = modelOf(makeWorking());
    for (const scope of ["world", "C1001"]) {
      const walk = (nodes: VarTreeNode[]): void => {
        for (const n of nodes) {
          if (n.kind === "terminal") assert.deepEqual(n.attachTags, [], `${scope}:${n.path}`);
          if ("children" in n) walk(n.children as VarTreeNode[]);
        }
      };
      walk(m.buildTree(scope).children);
    }
  });
});

// ---------------------------------------------------------------------------
// 全类型实例节点隐藏 TAG 槽（tags: string[][] / detags: string[]）
// ---------------------------------------------------------------------------

/** 追加映射声明与实例的夹具（字典条目隐藏槽用）。 */
function withMap(working: Working) {
  (working.sys.varsTemplate.world.children as any).stats = { map: { children: { value: "number" } } };
  (working.world as any).stats = { HP: { value: 3, tags: [] }, MP: { value: 5, tags: [] } };
  return working;
}

describe("var-tree-model：全类型隐藏 TAG 槽", () => {
  it("根 / 容器 / 数组元素 / 字典条目均可读写 tags 与 detags（空表删键保持稀疏）", () => {
    const w = withMap(makeWorking());
    const m = modelOf(w);

    // 角色根 / 世界根
    m.setNodeTags("C1001", "", [["公开"]]);
    m.setNodeDetags("C1001", "", ["vis"]);
    assert.deepEqual(charTree(w).tags, [["公开"]]);
    assert.deepEqual(charTree(w).detags, ["vis"]);
    assert.deepEqual(m.buildTree("C1001").tags, [["公开"]]);
    assert.deepEqual(m.buildTree("C1001").detags, ["vis"]);
    m.setNodeDetags("C1001", "", []);
    assert.equal(Object.hasOwn(charTree(w), "detags"), false, "空 detags 删键");
    m.setNodeTags("world", "", [["雾"]]);
    assert.deepEqual((w.world as any).tags, [["雾"]]);

    // 普通容器
    m.setNodeTags("world", "loc", [["室内"]]);
    m.setNodeDetags("world", "loc", ["aud"]);
    assert.deepEqual((w.world.loc as any).tags, [["室内"]]);
    assert.deepEqual((w.world.loc as any).detags, ["aud"]);
    const loc = childAt(m.buildTree("world"), "loc") as ContainerNode;
    assert.deepEqual(loc.tags, [["室内"]]);
    assert.deepEqual(loc.detags, ["aud"]);

    // 数组元素
    m.setNodeTags("world", "bag[0]", [["防火"]]);
    assert.deepEqual((w.world.bag as any)[0].tags, [["防火"]]);
    const element = (childAt(m.buildTree("world"), "bag") as ArrayNode).children[0] as ArrayElementNode;
    assert.deepEqual(element.tags, [["防火"]]);

    // 字典条目
    m.setNodeDetags("world", "stats.HP", ["辨识"]);
    assert.deepEqual(((w.world as any).stats as any).HP.detags, ["辨识"]);
    const stats = childAt(m.buildTree("world"), "stats") as ContainerNode;
    const hpEntry = stats.children.find((n) => n.key === "HP") as ContainerNode;
    assert.deepEqual(hpEntry.detags, ["辨识"]);

    // 数组本体不挂载
    assert.throws(() => m.setNodeTags("world", "bag", []), /本体不挂载/);
  });

  it("DNF 渠道链与 detags 字符串数组校验：合法接受、非法形状拒收", () => {
    const w = makeWorking();
    const m = modelOf(w);
    m.setNodeTags("C1001", "mood", [["x", "y"]]);
    assert.deepEqual(charTree(w)["mood"].tags, [["x", "y"]]);
    m.setNodeDetags("C1001", "mood", ["vis"]);
    assert.deepEqual(charTree(w)["mood"].detags, ["vis"]);
    assert.throws(() => m.setNodeTags("C1001", "mood", ["x"] as never), /形状非法/);
    assert.throws(() => m.setNodeTags("C1001", "mood", [[""]]), /形状非法/);
    assert.throws(() => m.setNodeDetags("C1001", "mood", [""]), /形状非法/);
    assert.throws(() => m.setNodeDetags("C1001", "mood", [{ name: "x" } as never]), /形状非法/);
  });

  it("隐藏 tags / detags 不被渲染为未声明业务子节点", () => {
    const w = withMap(makeWorking());
    (w.world.loc as any).tags = [["隐藏"]];
    (w.world.loc as any).detags = ["vis"];
    (w.world.bag as any)[0].tags = [["元素隐藏"]];
    const m = modelOf(w);
    const loc = childAt(m.buildTree("world"), "loc") as ContainerNode;
    assert.deepEqual(loc.children.map((n) => n.key), ["name", "items"]);
    const element = (childAt(m.buildTree("world"), "bag") as ArrayNode).children[0] as ArrayElementNode;
    assert.deepEqual(element.children.map((n) => n.key), ["count", "note", "parts"], "元素隐藏槽不出现");
  });

  it("附加来源镜像：detags 链内剥离、extend_tags 就地扩链、element.children 细粒度叠加", () => {
    const w = withMap(makeWorking());
    const template = w.sys.varsTemplate as any;
    template.world.children.skills = { array: { children: { effects: "string", note: "string" } } };
    (w.world as any).skills = [{ effects: "a", note: "b" }];
    (w.sys as any).varsTags = { world: {}, character: {} };
    (w.sys.varsTags.world as any) = {
      tags: [["世界", "aud"]],
      children: {
        loc: { detags: ["世界"], tags: [["场景"]] },
        skills: {
          array: "*",
          element: {
            children: {
              effects: {
                tags: [["声音"]],
                extend_tags: { 声音: ["高频"] },
              },
            },
          },
        },
      },
    };
    const m = modelOf(w);
    const world = m.buildTree("world");
    // loc 子末端：祖先 ["世界", "aud"] 被 detags ["世界"] 剥离为 ["aud"]，本节点 ["场景"] 并入
    assert.deepEqual(terminalOf(childAt(world, "loc") as ContainerNode, "name").attachTags, [
      ["aud"],
      ["场景"],
    ]);
    // 数组元素子字段：element.children 只叠加到 effects，extend_tags 仅在 effects 生效
    const skills = childAt(world, "skills") as ArrayNode;
    const element = skills.children[0] as ArrayElementNode;
    assert.deepEqual(terminalOf(element, "effects").attachTags, [
      ["世界", "aud"],
      ["声音", "高频"],
    ]);
    assert.deepEqual(terminalOf(element, "note").attachTags, [["世界", "aud"]]);
    // 附加来源零泄漏：实例树元素对象仍是业务字段本体，不含附加挂载
    assert.deepEqual(Object.keys(((w.world as any).skills as any)[0]), ["effects", "note"]);
  });

  it("附加来源镜像：extend_tags 全局锁定（when: []）覆盖空广播与既有链，不影响兄弟路径与系统全知链", () => {
    const w = makeWorking();
    (w.sys as any).varsTags = {
      world: {
        children: {
          hp: {
            extend_tags: [{ when: [], add: ["真视"] }],
          },
          luck: {
            tags: [[]],
            extend_tags: { "": ["真视"] },
          },
          pool: {
            tags: [["系统全知"], ["aud"]],
            extend_tags: [{ when: [], add: ["真视"] }],
          },
          loc: {
            tags: [["场景"]],
            extend_tags: { "": ["真视"] },
            children: {
              name: {
                tags: [["强制全知"], ["vis"]],
              },
            },
          },
        },
      },
      character: {},
    };
    const m = modelOf(w);
    const world = m.buildTree("world");
    // 无 tags（[]）→ 锁定为 [["真视"]]
    assert.deepEqual(terminalOf(world, "hp").attachTags, [["真视"]]);
    // 显式空链（[[]]）→ 锁定为 [["真视"]]
    assert.deepEqual(terminalOf(world, "luck").attachTags, [["真视"]]);
    // 系统全知链不受影响，同节点普通链追加真视
    assert.deepEqual(terminalOf(world, "pool").attachTags, [["系统全知"], ["aud", "真视"]]);
    // 容器级全局锁定下传：强制全知链保持不变，普通链追加真视
    const loc = childAt(world, "loc") as ContainerNode;
    assert.deepEqual(terminalOf(loc, "name").attachTags, [
      ["场景", "真视"],
      ["强制全知"],
      ["vis", "真视"],
    ]);
    assert.deepEqual(terminalOf(loc, "items").attachTags, [["场景", "真视"]]);
    // 未挂载的兄弟路径不受影响
    const bagFirst = (childAt(world, "bag") as ArrayNode).children[0] as ArrayElementNode;
    assert.deepEqual(terminalOf(bagFirst, "count").attachTags, []);
  });
});

describe("var-tree-model：双侧 TAG 列表值", () => {
  it("tag_content_list 收 string[][]；tag_object_list 收 string[]", () => {
    const w = makeWorking();
    (w.sys.varsTemplate.character.children as any).content_tags = "tag_content_list";
    (w.sys.varsTemplate.character.children as any).removetags = "tag_object_list";
    (w.characters.C1001 as any).content_tags = shell([]);
    (w.characters.C1001 as any).removetags = shell([]);
    const m = modelOf(w);
    m.writeTerminalValue("C1001", "content_tags", [["公开", "aud"]]);
    assert.deepEqual((charTree(w)["content_tags"] as any).value, [["公开", "aud"]]);
    assert.throws(() => m.writeTerminalValue("C1001", "content_tags", ["公开"]), /形状非法/);
    assert.throws(() => m.writeTerminalValue("C1001", "content_tags", [[""]]), /形状非法/);
    m.writeTerminalValue("C1001", "removetags", ["vis", "aud"]);
    assert.deepEqual((charTree(w)["removetags"] as any).value, ["vis", "aud"]);
    assert.throws(() => m.writeTerminalValue("C1001", "removetags", [["vis"]]), /错配/);
  });
});

describe("var-tree-model：角色与世界系统容器仅程序策略判定", () => {
  it("policies 下发 write=program 时 workingset / pending_invitation / directives / incident 均为只读程序字段", () => {
    const w = makeWorking();
    const framework = {
      ...w.framework,
      character: {
        ...w.framework.character,
        workingset: { children: { speech: { valueType: "string", nullable: true } } },
        pending_invitation: { children: { from: { valueType: "string", nullable: true } } },
      },
      world: {
        ...w.framework.world,
        directives: { array: { children: { kind: "string", content: "string" } } },
        incident: { children: { pending: "boolean" } },
      },
      policies: {
        character: {
          ...w.framework.policies.character,
          workingset: { presence: "required", write: "program" },
          "workingset.speech": { presence: "required", write: "program" },
          pending_invitation: { presence: "required", write: "program" },
          "pending_invitation.from": { presence: "required", write: "program" },
        },
        world: {
          ...w.framework.policies.world,
          directives: { presence: "required", write: "program" },
          incident: { presence: "required", write: "program" },
          "incident.pending": { presence: "required", write: "program" },
        },
      },
    };
    const c0 = frameworkTree({
      cid: shell("C0"),
      workingset: { speech: shell("准备发言") },
      pending_invitation: { from: shell("C1001") },
    });
    const m = createVarTreeModel({
      world: {
        ...w.world,
        directives: [{ kind: shell("god"), content: shell("指令") }],
        incident: { pending: shell(false) },
      },
      characters: { C0: c0 },
      sys: w.sys,
      framework,
    });

    const c0Tree = m.buildTree("C0");
    const ws = childAt(c0Tree, "workingset") as ContainerNode;
    assert.equal(terminalOf(ws, "speech").system, true);
    assert.match(terminalOf(ws, "speech").systemHint!, /仅程序/);
    assert.throws(() => m.writeTerminalValue("C0", "workingset.speech", "篡改"), /只读/);
    assert.throws(() => m.writeTerminalValue("C0", "workingset", { speech: "篡改" }), /只读/);

    const inv = childAt(c0Tree, "pending_invitation") as ContainerNode;
    assert.equal(terminalOf(inv, "from").system, true);
    assert.match(terminalOf(inv, "from").systemHint!, /仅程序/);
    assert.throws(() => m.writeTerminalValue("C0", "pending_invitation.from", "C999"), /只读/);
    assert.throws(() => m.writeTerminalValue("C0", "pending_invitation", { from: "C999" }), /只读/);

    const worldTree = m.buildTree("world");
    const directives = childAt(worldTree, "directives") as ArrayNode;
    assert.equal(directives.canAddElement, false);
    assert.equal((directives.children[0] as ArrayElementNode).canRemoveElement, false);
    assert.equal(terminalOf(directives.children[0] as ArrayElementNode, "content").system, true);
    assert.throws(() => m.addArrayElement("world", "directives"), /只读/);
    assert.throws(() => m.removeArrayElement("world", "directives", 0), /只读/);
    assert.throws(() => m.writeTerminalValue("world", "directives[0].content", "篡改"), /只读/);

    const incident = childAt(worldTree, "incident") as ContainerNode;
    assert.equal(terminalOf(incident, "pending").system, true);
    assert.match(terminalOf(incident, "pending").systemHint!, /仅程序/);
    assert.throws(() => m.writeTerminalValue("world", "incident.pending", true), /只读/);
    assert.throws(() => m.writeTerminalValue("world", "incident", { pending: true }), /只读/);
  });

  it("容器、数组元素、map 本体与 map 条目上的 ref / active_when 元槽跳过不渲染，且容器整写保留元槽", () => {
    const w = withMap(makeWorking());
    (w.world as any).ref = "world.origin";
    (w.world as any).active_when = "true";
    (w.world.loc as any).ref = "world.places[0]";
    (w.world.loc as any).active_when = "true";
    (w.world.bag as any)[0].ref = "world.items[0]";
    (w.world.bag as any)[0].active_when = "true";
    (w.world as any).stats.ref = "world.stats_base";
    (w.world as any).stats.active_when = "true";
    (w.world as any).stats.HP.ref = "world.hp_base";
    (w.world as any).stats.HP.active_when = "true";
    (w.sys.varsTemplate.world.children as any).pair = { children: { a: "number", b: "string" } };
    (w.world as any).pair = { a: shell(1), b: shell("x"), tags: [["t"]], ref: "world.p0", active_when: "a > 0" };

    const m = modelOf(w);
    const world = m.buildTree("world");
    const rootKeys = world.children.map((n) => n.key);
    assert.equal(rootKeys.includes("ref"), false);
    assert.equal(rootKeys.includes("active_when"), false);

    const loc = childAt(world, "loc") as ContainerNode;
    assert.deepEqual(loc.children.map((n) => n.key), ["name", "items"]);

    const element = (childAt(world, "bag") as ArrayNode).children[0] as ArrayElementNode;
    assert.deepEqual(element.children.map((n) => n.key), ["count", "note", "parts"]);

    const stats = childAt(world, "stats") as ContainerNode;
    assert.deepEqual(stats.children.map((n) => n.key), ["HP", "MP"]);
    const hpEntry = childAt(stats, "HP") as ContainerNode;
    assert.deepEqual(hpEntry.children.map((n) => n.key), ["value"]);

    m.writeTerminalValue("world", "pair", { a: 9, b: "y" });
    assert.equal((w.world as any).pair.ref, "world.p0");
    assert.equal((w.world as any).pair.active_when, "a > 0");
    assert.deepEqual((w.world as any).pair.tags, [["t"]]);
  });
});

// ---------------------------------------------------------------------------
// 框架 routes 映射与开放式字典条目增删（addMapEntry / removeMapEntry）
// ---------------------------------------------------------------------------

describe("var-tree-model：routes 映射与开放式 map 条目增删", () => {
  const ROUTES_DECL = {
    map: {
      children: {
        source: { valueType: "string", required: true },
        mode: { valueType: "string", required: true },
        direction: { valueType: "string", required: true },
        target: { valueType: "string", required: true },
        threshold: { valueType: "string", required: true },
        ratio: { valueType: "number", nullable: true },
        priority: { valueType: "number", nullable: true },
        describe: "string",
      },
    },
    required: true,
  };

  function withRoutesFramework(w: Working) {
    (w.framework.world as Record<string, unknown>).routes = ROUTES_DECL;
    (w.framework.character as Record<string, unknown>).routes = ROUTES_DECL;
    (w.framework.policies.world as Record<string, unknown>).routes = { presence: "required", write: "free" };
    (w.framework.policies.character as Record<string, unknown>).routes = { presence: "required", write: "free" };
    return w;
  }

  it("world/character routes 展开为可编辑字段（非 unknown），保留 active_when 隐藏元槽", () => {
    const w = withRoutesFramework(makeWorking());
    (w.world as any).routes = {
      route_1: {
        source: shell("resources.HP.current"),
        mode: shell("intercept"),
        direction: shell("decrease"),
        target: shell("resources.SHIELD.current"),
        threshold: shell("0"),
        describe: shell("护盾抵伤"),
        active_when: "resources.SHIELD.current > 0",
      },
    };
    (charTree(w) as any).routes = {
      r_char: {
        source: shell("hp"),
        mode: shell("overflow"),
        direction: shell("decrease"),
        target: shell("rage"),
        threshold: shell("0"),
      },
    };

    const m = modelOf(w);
    const worldRoutes = childAt(m.buildTree("world"), "routes") as ContainerNode;
    assert.equal(worldRoutes.kind, "container");
    assert.equal(worldRoutes.isMap, true);
    assert.equal(worldRoutes.canAddMapEntry, true);
    const r1 = childAt(worldRoutes, "route_1") as ContainerNode;
    assert.equal(r1.kind, "container");
    assert.equal(r1.canRemoveMapEntry, true);
    assert.equal(r1.children.some((n) => n.kind === "unknown"), false);
    assert.equal(r1.children.some((n) => n.key === "active_when"), false);
    assert.equal(terminalOf(r1, "source").system, false);
    assert.equal(terminalOf(r1, "describe").value, "护盾抵伤");

    m.writeTerminalValue("world", "routes.route_1.source", "resources.MP.current");
    m.writeTerminalValue("world", "routes.route_1.describe", "蓝量抵伤");
    assert.equal((w.world as any).routes.route_1.source.value, "resources.MP.current");
    assert.equal((w.world as any).routes.route_1.describe.value, "蓝量抵伤");
    assert.equal((w.world as any).routes.route_1.active_when, "resources.SHIELD.current > 0");

    const charRoutes = childAt(m.buildTree("C1001"), "routes") as ContainerNode;
    assert.equal(charRoutes.isMap, true);
    assert.equal(charRoutes.canAddMapEntry, true);
    assert.equal(childAt(charRoutes, "r_char").kind, "container");
  });

  it("addMapEntry / removeMapEntry：开放式 map 支持增删动态键，routes 物化合法默认外壳", () => {
    const w = withRoutesFramework(makeWorking());
    (w.world as any).routes = {};
    const m = modelOf(w);

    m.addMapEntry("world", "routes", "shield_absorb");
    assert.deepEqual((w.world as any).routes.shield_absorb, {
      source: { value: "", tags: [] },
      mode: { value: "intercept", tags: [] },
      direction: { value: "decrease", tags: [] },
      target: { value: "", tags: [] },
      threshold: { value: "0", tags: [] },
      ratio: { value: null, tags: [] },
      priority: { value: null, tags: [] },
      describe: { value: "", tags: [] },
    });

    assert.throws(() => m.addMapEntry("world", "routes", "shield_absorb"), /已存在/);
    assert.throws(() => m.addMapEntry("world", "routes", "a.b"), /非法/);
    assert.throws(() => m.addMapEntry("world", "routes", "123"), /非法/);
    assert.throws(() => m.addMapEntry("world", "routes", "tags"), /非法/);
    assert.throws(() => m.addMapEntry("world", "routes", "  "), /不能为空/);

    m.removeMapEntry("world", "routes", "shield_absorb");
    assert.equal(Object.hasOwn((w.world as any).routes, "shield_absorb"), false);
    assert.throws(() => m.removeMapEntry("world", "routes", "shield_absorb"), /不存在/);
  });

  it("封闭 keys 字典禁止增删动态键，且视图不标 canAddMapEntry / canRemoveMapEntry", () => {
    const w = makeWorking();
    (w.sys.varsTemplate.world.children as any).fixed = {
      map: { keys: ["A", "B"], children: { value: "number" } },
    };
    (w.world as any).fixed = { A: { value: shell(1) }, B: { value: shell(2) } };
    const m = modelOf(w);

    const fixed = childAt(m.buildTree("world"), "fixed") as ContainerNode;
    assert.equal(fixed.isMap, true);
    assert.equal(fixed.canAddMapEntry, false);
    assert.equal((childAt(fixed, "A") as ContainerNode).canRemoveMapEntry, undefined);

    assert.throws(() => m.addMapEntry("world", "fixed", "C"), /封闭键表/);
    assert.throws(() => m.removeMapEntry("world", "fixed", "A"), /封闭键表/);
  });
});
