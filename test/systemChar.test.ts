import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SYSTEM_CHAR_CHILDREN,
  characterEvalScope,
  characterFieldPolicy,
  isSystemTerminalPath,
  validateFrameworkTree,
  validateFrameworkValue,
} from "../src/vars/systemChar.js";
import { parseVarsTags, parseVarsTemplate, resolveAttachTags, type TerminalDecl } from "../src/vars/template.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import { normalizeInstance } from "../src/vars/tree.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

const TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      hp: "number",
    },
  },
};

const TPL = parseVarsTemplate(TEMPLATE_RAW);

/** 最小单树实例（框架字段与作者变量同树；外壳 = {value, tags}）。 */
function charTree(): Record<string, unknown> {
  const shell = (value: unknown): { value: unknown; tags: [] } => ({ value, tags: [] });
  return {
    cid: shell("C1001"),
    name: shell("林雾"),
    level: { current: shell(1), upgraded: shell(1) },
    bonus: shell(0),
    location: { name: shell("灯塔"), level: shell(2) },
    initiative: { value: shell(null), group: shell(null) },
    hp: shell(10),
  };
}

// ---------------------------------------------------------------------------
// 系统声明分支并入
// ---------------------------------------------------------------------------

describe("系统声明分支并入", () => {
  it("character 根并入系统子树；characterVars 保留系统容器/数组、不含系统末端；types 并入 relation/tool", () => {
    for (const key of Object.keys(SYSTEM_CHAR_CHILDREN)) {
      assert.ok(Object.hasOwn(TPL.character.children, key), `character 根缺系统键 ${key}`);
    }
    // 系统末端不接受实例（走 typed 顶层）；沿途容器/数组保留给作者扩展
    for (const key of ["cid", "name", "reaction", "bonus", "long_term_memory", "acted", "timer"]) {
      assert.equal(Object.hasOwn(TPL.characterVars.children, key), false, `characterVars 不应含系统末端 ${key}`);
    }
    for (const key of ["level", "location", "initiative", "relations", "tools"]) {
      assert.ok(Object.hasOwn(TPL.characterVars.children, key), `characterVars 应保留系统沿途分支 ${key}`);
    }
    assert.ok(Object.hasOwn(TPL.characterVars.children, "hp"));
    assert.equal(TPL.types["relation"]?.kind, "container");
    // relation 元素结构含 cid 字段（消费侧按 cid 匹配）
    assert.deepEqual(Object.keys(TPL.types["relation"]!.children), ["cid", "name", "impression"]);
    // tool 元素结构 = {name, methods, list}（三末端必须有）
    assert.deepEqual(Object.keys(TPL.types["tool"]!.children), ["name", "methods", "list"]);
    for (const key of ["name", "methods", "list"]) {
      assert.equal(TPL.types["tool"]!.children[key]!.required, true, key);
    }
    // 系统路径可解析（投影视角）：location 容器 / relations/tools 结构化数组按下标穿越
    assert.equal(TPL.resolve("character", "location.name").kind, "terminal");
    assert.equal(TPL.resolve("character", "relations").kind, "array");
    assert.equal(TPL.resolve("character", "relations[0].impression").kind, "terminal");
    assert.equal(TPL.resolve("character", "relations[*].cid").kind, "terminal");
    assert.equal(TPL.resolve("character", "tools").kind, "array");
    assert.equal(TPL.resolve("character", "tools[0].methods").kind, "terminal");
  });

  it("cid 与调度字段带 system 元数据；tools 不带（作者内容，自由可写）；其余系统末端不带", () => {
    for (const key of ["cid", "acted", "action_used", "group", "channel", "channel_role", "channel_methods", "timer", "isPlayer", "alive"]) {
      assert.equal((TPL.character.children[key] as TerminalDecl).system, true, key);
    }
    for (const key of ["name", "reaction", "level", "long_term_memory", "tools"]) {
      assert.equal((TPL.character.children[key] as TerminalDecl).system, undefined, key);
    }
  });

  it("世界作者声明与系统分支同名 = 拒装（冲突报错带名）", () => {
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: {
            children: {
              attachtags: "string_list",
              has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              name: "string",
            },
          },
        }),
      /"name" 与系统声明分支同名冲突/,
    );
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: {
            children: {
              attachtags: "string_list",
              has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
            },
          },
          types: { relation: { children: { x: "number" } } },
        }),
      /类型 "relation" 与系统声明分支类型同名冲突/,
    );
  });

  it("实例 normalize 走 characterVars：系统分支键无实例（拒收）", () => {
    assert.throws(
      () => normalizeInstance({ name: "冒名" }, TPL.characterVars, "c"),
      /未声明的键/,
    );
    assert.deepEqual(normalizeInstance({ hp: 3 }, TPL.characterVars, "c"), { hp: { value: 3, tags: [] } });
  });

  it("character 根挂条目级联到系统分支全部末端（cid 类别按属主分发；数组层 [*] 占位）", () => {
    const tags = parseVarsTags({ tags: [[{ category: "cid" }]] }, TPL.character);
    const resolved = resolveAttachTags(tags, TPL.character, {
      categories: new Set(["cid"]),
      ownerCid: "C1001",
    });
    assert.deepEqual(resolved.get("cid"), [["C1001"]], "cid 系统末端同样可被附加规则瞄准");
    assert.deepEqual(resolved.get("name"), [["C1001"]]);
    assert.deepEqual(resolved.get("location.name"), [["C1001"]]);
    assert.deepEqual(resolved.get("relations[*].impression"), [["C1001"]]);
    assert.deepEqual(resolved.get("timer"), [["C1001"]]);
    assert.deepEqual(resolved.get("hp"), [["C1001"]]);
  });
});

// ---------------------------------------------------------------------------
// 求值作用域（整树 + 只读 time）
// ---------------------------------------------------------------------------

describe("characterEvalScope", () => {
  it("实例树本身不含 time；作用域从 world.time 递归投影 clock 与作者分叉（不落盘）", () => {
    const tree = charTree();
    assert.equal(Object.hasOwn(tree, "time"), false, "实例树不含 time");
    const world = { time: { clock: { value: 480, tags: [] }, season: { value: "春", tags: [] } } };
    const scope = characterEvalScope(tree, world) as Record<string, unknown>;
    assert.deepEqual(scope["time"], {
      clock: { value: 480, tags: [] },
      season: { value: "春", tags: [] },
    });
    // 系统字段与作者变量同在一棵树（从动公式/TAG condition 共用同一作用域）
    assert.deepEqual((scope["location"] as Record<string, unknown>)["name"], { value: "灯塔", tags: [] });
    assert.deepEqual(scope["hp"], { value: 10, tags: [] });
  });

  it("world 省略/缺 time = 无 time 分支；clock 值来自 world.time 当前时钟", () => {
    assert.equal(Object.hasOwn(characterEvalScope(charTree()) as Record<string, unknown>, "time"), false);
    const time = defaultWorldTimeInstance() as Record<string, { value: number; tags: [] }>;
    time["clock"] = { value: 7, tags: [] };
    const scope = characterEvalScope(charTree(), { time }) as Record<string, unknown>;
    assert.equal(((scope["time"] as Record<string, { value: number }>)["clock"]!).value, 7);
  });
});

// ---------------------------------------------------------------------------
// 框架字段值语义
// ---------------------------------------------------------------------------

describe("validateFrameworkValue", () => {
  it("非空文本 / 整数区间 / 非负数 / 可空值：合法值放行", () => {
    for (const [rel, value] of [
      ["cid", "C1001"],
      ["name", "林雾"],
      ["timer", null],
      ["timer", 0],
      ["channel", null],
      ["channel", 7],
      ["level.current", 3],
      ["bonus", 1.5],
      ["initiative.value", null],
      ["initiative.group", 2],
      ["location", { name: "灯塔", level: 0 }],
      ["channel_role", null],
      ["channel_role", "principal"],
      ["channel_role", "guest"],
      ["channel_methods", []],
      ["channel_methods", ["A", "V"]],
      ["tools", []],
      [
        "tools",
        [{ name: "电话", methods: ["A", "V"], list: ["@C1001", "C1002"] }],
      ],
    ] as const) {
      assert.doesNotThrow(() => validateFrameworkValue(rel, value), rel);
    }
  });

  it("非法值带路径拒绝（非空文本 / 非负整数 / 有限数 / 地点形状）", () => {
    assert.throws(() => validateFrameworkValue("name", ""), /name.*非空字符串/);
    assert.throws(() => validateFrameworkValue("timer", -1), /非负整数或 null/);
    assert.throws(() => validateFrameworkValue("channel", 1.5), /整数或 null/);
    assert.throws(() => validateFrameworkValue("reaction", Number.NaN), /有限数值/);
    assert.throws(() => validateFrameworkValue("location", { name: "", level: 1 }), /非空字符串/);
    assert.throws(() => validateFrameworkValue("initiative.value", "x"), /数值或 null/);
    // 容器只校验系统末端：作者扩展键（location.level / level.realm / initiative.note）原样放行
    assert.doesNotThrow(() => validateFrameworkValue("location", { name: "灯塔", level: 2, region: "北境" }));
    assert.doesNotThrow(() => validateFrameworkValue("level", { current: 1, upgraded: 1, realm: "筑基" }));
    assert.doesNotThrow(() => validateFrameworkValue("initiative", { value: null, group: null, note: "待投" }));
    // 频道程序字段：角色封闭枚举 / 方法封闭枚举、非空、不得重复
    assert.throws(() => validateFrameworkValue("channel_role", "host"), /principal\/guest 或 null/);
    assert.throws(() => validateFrameworkValue("channel_role", 1), /principal\/guest 或 null/);
    assert.throws(() => validateFrameworkValue("channel_methods", "A"), /A\/V 子集数组/);
    assert.throws(() => validateFrameworkValue("channel_methods", ["A", "A"]), /不得重复/);
    assert.throws(() => validateFrameworkValue("channel_methods", ["B"]), /只允许 A\/V/);
    // tools：数组形状 / 名称非空且唯一 / methods 非空且 A/V 无重复 / list 只收 CID
    assert.throws(() => validateFrameworkValue("tools", {}), /必须是 \{name, methods, list\} 数组/);
    assert.throws(() => validateFrameworkValue("tools", [{}]), /tools\[0\]\.name.*非空字符串/);
    assert.throws(() => validateFrameworkValue("tools", [null]), /tools\[0\].*对象/);
    assert.throws(
      () => validateFrameworkValue("tools", [
        { name: "电话", methods: ["A"], list: [] },
        { name: "电话", methods: ["V"], list: [] },
      ]),
      /tools\[1\]\.name.*工具名重复/,
    );
    assert.throws(
      () => validateFrameworkValue("tools", [{ name: "电话", methods: [], list: [] }]),
      /tools\[0\]\.methods.*不能为空/,
    );
    assert.throws(
      () => validateFrameworkValue("tools", [{ name: "电话", methods: ["A", "A"], list: [] }]),
      /tools\[0\]\.methods.*不得重复/,
    );
    assert.throws(
      () => validateFrameworkValue("tools", [{ name: "电话", methods: ["B"], list: [] }]),
      /tools\[0\]\.methods.*只允许 A\/V/,
    );
    assert.throws(
      () => validateFrameworkValue("tools", [{ name: "电话", methods: ["A"], list: ["C1001", "林雾"] }]),
      /tools\[0\]\.list.*CID 字符串/,
    );
    // 非框架路径 = 空操作（作者变量语义由声明类型管）
    assert.doesNotThrow(() => validateFrameworkValue("stats.HP.current", "任意"));
  });

  it("整树校验：只校验存在的框架字段；非法值报路径", () => {
    const tree = charTree();
    assert.doesNotThrow(() => validateFrameworkTree(tree));
    const bare = charTree();
    delete bare["timer"];
    assert.doesNotThrow(() => validateFrameworkTree(bare), "缺失 = 存在性负责，不在此报错");
    const badTools = charTree();
    badTools["tools"] = [{ name: { value: "电话", tags: [] }, methods: { value: ["A"], tags: [] }, list: { value: ["林雾"], tags: [] } }];
    assert.throws(() => validateFrameworkTree(badTools), /tools\[0\]\.list.*CID 字符串/);
    const badRole = charTree();
    badRole["channel_role"] = { value: "host", tags: [] };
    assert.throws(() => validateFrameworkTree(badRole), /channel_role.*principal\/guest 或 null/);
  });
});


describe("角色框架字段策略表（存在性 / 修改权；nullable 在声明上）", () => {
  it("机制不变量 = 必须有 + 仅程序；系统资料字段 = 必须有 + 自由；channel/timer/initiative 值可 null", () => {
    for (const key of [
      "cid",
      "isPlayer",
      "acted",
      "action_used",
      "group",
      "channel",
      "channel_role",
      "channel_methods",
      "timer",
      "appearance",
    ]) {
      assert.deepEqual(characterFieldPolicy(key), {
        presence: "required",
        write: "program",
      }, key);
    }
    for (const key of [
      "name",
      "reaction",
      "level.current",
      "level.upgraded",
      "bonus",
      "location.name",
      "relations",
      "long_term_memory",
      "tools",
    ]) {
      assert.deepEqual(characterFieldPolicy(key), { presence: "required", write: "free" }, key);
    }
    // gender/age/personality/location.level 已降级为作者可选扩展，不占框架策略表
    for (const key of ["gender", "age", "personality", "location.level"]) {
      assert.equal(characterFieldPolicy(key), undefined, key);
    }
    // nullable 单一出处 = 声明树（系统分支可空字段带标记；normalizeInstance 据此放行 null）
    for (const key of ["channel", "channel_role", "timer"]) {
      assert.equal((SYSTEM_CHAR_CHILDREN[key] as TerminalDecl).nullable, true, key);
    }
    const initiativeDecl = SYSTEM_CHAR_CHILDREN["initiative"] as { children: Record<string, TerminalDecl> };
    assert.equal(initiativeDecl.children["value"]!.nullable, true);
    assert.equal(initiativeDecl.children["group"]!.nullable, true);
    for (const key of ["cid", "name", "acted", "bonus", "tools", "channel_methods"]) {
      assert.equal((SYSTEM_CHAR_CHILDREN[key] as { nullable?: boolean }).nullable, undefined, key);
    }
    // 数组下标不参与查表（relations[0].name → relations.name 无独立策略行 → 作者/元素默认自由）
    assert.equal(characterFieldPolicy("relations[0].name"), undefined);
    assert.equal(characterFieldPolicy("tools[0].methods"), undefined);
    // 表外 = 作者变量
    assert.equal(characterFieldPolicy("stats.HP.current"), undefined);
  });
});

// ---------------------------------------------------------------------------
// 系统末端路径契约：系统末端不可重声明，沿途容器/数组只接受作者扩展
// ---------------------------------------------------------------------------

describe("系统末端路径契约与递归深合并", () => {
  const rawTemplate = (
    characterChildren: Record<string, unknown> = {},
    worldChildren: Record<string, unknown> = {},
  ) => ({
    world: { children: worldChildren },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        ...characterChildren,
      },
    },
  });

  it("作者可在系统沿途容器/数组/time 容器下挂扩展字段（合并后可解析，系统末端保持原类型）", () => {
    const tpl = parseVarsTemplate(
      rawTemplate(
        {
          location: { children: { region: "string" } },
          level: { children: { realm: "string" } },
          relations: { array: { children: { favor: "number" } } },
          tools: { array: { children: { memo: "string" } } },
        },
        { time: { children: { season: "string" } } },
      ),
    );
    for (const [root, path] of [
      ["character", "location.region"],
      ["character", "level.realm"],
      ["character", "relations[0].favor"],
      ["character", "tools[0].memo"],
      ["world", "time.season"],
    ] as const) {
      assert.equal(tpl.resolve(root, path).kind, "terminal", path);
    }
    assert.equal((tpl.resolve("character", "location.name") as TerminalDecl).valueType, "string");
    // 作者内联元素结构扩展不改系统数组的类型引用（附加文件整型挂载仍按 relation 对拍）
    const relations = tpl.resolve("character", "relations") as { typeName?: string };
    assert.equal(relations.typeName, "relation");
  });

  it("系统末端重复声明/改型 = 拒装；沿途容器/数组改型 = 拒装", () => {
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ location: { children: { name: "number" } } })),
      /location\.name.*与系统声明分支同名冲突/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ location: "string" })),
      /location.*必须保持容器形态/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ relations: { children: {} } })),
      /relations.*必须保持结构化数组形态/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({}, { time: { children: { clock: "string" } } })),
      /time\.clock.*与系统声明分支同名冲突/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({}, { time: "number" })),
      /time.*必须保持容器形态/,
    );
    // 系统循环字段末端同样不可重声明
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ level: { children: { current: "string" } } })),
      /level\.current.*与系统声明分支同名冲突/,
    );
  });

  it("isSystemTerminalPath：系统末端命中、作者分叉与容器/数组不命中", () => {
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "cid"), true);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "location.name"), true);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "level.current"), true);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "relations[0].name"), true);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "tools[2].list"), true);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "location"), false);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "relations"), false);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "unknown.path"), false);
    assert.equal(isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, "workingset[0].ui_markers"), true);
  });

  it("workingset.ui_markers 为可选系统 string_list，缺省旧条目仍正常校验", () => {
    assert.deepEqual(characterFieldPolicy("workingset.ui_markers"), {
      presence: "optional",
      write: "program",
    });
    const tree = charTree();
    tree["workingset"] = [{ seq: { value: 1, tags: [] } }];
    assert.doesNotThrow(() => validateFrameworkTree(tree));
    tree["workingset"] = [
      { seq: { value: 2, tags: [] }, ui_markers: { value: ["shop:bought"], tags: [] } },
    ];
    assert.doesNotThrow(() => validateFrameworkTree(tree));
  });
});
