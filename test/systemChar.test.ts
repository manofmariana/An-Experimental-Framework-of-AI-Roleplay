import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHARACTER_FIELD_POLICY,
  SYSTEM_CHAR_CHILDREN,
  SYSTEM_CHAR_KEYS,
  characterEvalScope,
  characterFieldPolicy,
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
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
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
    omniscience: shell(0),
    location: { name: shell("灯塔"), level: shell(2) },
    initiative: { value: shell(null), group: shell(null) },
    hp: shell(10),
  };
}

// ---------------------------------------------------------------------------
// 系统声明分支并入
// ---------------------------------------------------------------------------

describe("系统声明分支并入", () => {
  it("character 根并入系统子树；characterVars 只含世界作者声明；types 并入 relation", () => {
    for (const key of SYSTEM_CHAR_KEYS) {
      assert.ok(Object.hasOwn(TPL.character.children, key), `character 根缺系统键 ${key}`);
      assert.equal(Object.hasOwn(TPL.characterVars.children, key), false, `characterVars 不应含系统键 ${key}`);
    }
    assert.ok(Object.hasOwn(TPL.characterVars.children, "hp"));
    assert.equal(TPL.types["relation"]?.kind, "container");
    // relation 元素结构含 cid 字段（消费侧按 cid 匹配）
    assert.deepEqual(Object.keys(TPL.types["relation"]!.children), ["cid", "name", "impression"]);
    // 系统路径可解析（投影视角）：location 容器 / relations 结构化数组按下标穿越
    assert.equal(TPL.resolve("character", "location.name").kind, "terminal");
    assert.equal(TPL.resolve("character", "relations").kind, "array");
    assert.equal(TPL.resolve("character", "relations[0].impression").kind, "terminal");
    assert.equal(TPL.resolve("character", "relations[*].cid").kind, "terminal");
  });

  it("cid 与调度字段带 system 元数据；其余系统末端不带", () => {
    for (const key of ["cid", "acted", "action_used", "group", "channel", "timer", "isPlayer"]) {
      assert.equal((TPL.character.children[key] as TerminalDecl).system, true, key);
    }
    for (const key of ["name", "reaction", "level", "omniscience", "long_term_memory"]) {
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
              tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
              tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
    const tags = parseVarsTags({ tags: [{ category: "cid", level: 1 }] }, TPL.character);
    const resolved = resolveAttachTags(tags, TPL.character, {
      categories: new Set(["cid"]),
      ownerCid: "C1001",
    });
    assert.deepEqual(resolved.get("cid"), [{ name: "C1001", level: 1 }], "cid 系统末端同样可被附加规则瞄准");
    assert.deepEqual(resolved.get("name"), [{ name: "C1001", level: 1 }]);
    assert.deepEqual(resolved.get("location.name"), [{ name: "C1001", level: 1 }]);
    assert.deepEqual(resolved.get("relations[*].impression"), [{ name: "C1001", level: 1 }]);
    assert.deepEqual(resolved.get("timer"), [{ name: "C1001", level: 1 }]);
    assert.deepEqual(resolved.get("hp"), [{ name: "C1001", level: 1 }]);
  });
});

// ---------------------------------------------------------------------------
// 求值作用域（整树 + 只读 time）
// ---------------------------------------------------------------------------

describe("characterEvalScope", () => {
  it("实例树本身不含 time；作用域从 world.time 注入 y/m/d/h/min 外壳（不落盘）", () => {
    const tree = charTree();
    assert.equal(Object.hasOwn(tree, "time"), false, "实例树不含 time");
    const scope = characterEvalScope(tree, { time: defaultWorldTimeInstance() }) as Record<string, unknown>;
    assert.deepEqual(scope["time"], {
      y: { value: 0, tags: [] },
      m: { value: 1, tags: [] },
      d: { value: 1, tags: [] },
      h: { value: 0, tags: [] },
      min: { value: 0, tags: [] },
    });
    // 系统字段与作者变量同在一棵树（从动公式/TAG condition 共用同一作用域）
    assert.deepEqual((scope["location"] as Record<string, unknown>)["name"], { value: "灯塔", tags: [] });
    assert.deepEqual(scope["hp"], { value: 10, tags: [] });
  });

  it("world 省略/缺 time = 无 time 分支；time 叶值来自 world.time 当前锚", () => {
    assert.equal(Object.hasOwn(characterEvalScope(charTree()) as Record<string, unknown>, "time"), false);
    const time = defaultWorldTimeInstance() as Record<string, { value: number; tags: [] }>;
    time["h"] = { value: 7, tags: [] };
    const scope = characterEvalScope(charTree(), { time }) as Record<string, unknown>;
    assert.equal(((scope["time"] as Record<string, { value: number }>)["h"]!).value, 7);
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
      ["personality", "谨慎。"],
      ["omniscience", 6],
      ["timer", null],
      ["timer", 0],
      ["channel", null],
      ["channel", 7],
      ["level.current", 3],
      ["bonus", 1.5],
      ["initiative.value", null],
      ["initiative.group", 2],
      ["location", { name: "灯塔", level: 0 }],
    ] as const) {
      assert.doesNotThrow(() => validateFrameworkValue(rel, value), rel);
    }
  });

  it("非法值带路径拒绝（非空文本 / 0-6 整数 / 非负整数 / 有限数 / 地点形状）", () => {
    assert.throws(() => validateFrameworkValue("name", ""), /name.*非空字符串/);
    assert.throws(() => validateFrameworkValue("personality", 1), /personality.*非空字符串/);
    assert.throws(() => validateFrameworkValue("omniscience", 7), /0-6 整数/);
    assert.throws(() => validateFrameworkValue("omniscience", 1.5), /0-6 整数/);
    assert.throws(() => validateFrameworkValue("timer", -1), /非负整数或 null/);
    assert.throws(() => validateFrameworkValue("channel", 1.5), /整数或 null/);
    assert.throws(() => validateFrameworkValue("reaction", Number.NaN), /有限数值/);
    assert.throws(() => validateFrameworkValue("location", { name: "", level: 1 }), /非空字符串/);
    assert.throws(() => validateFrameworkValue("location", { name: "x", level: -1 }), /非负有限数值/);
    assert.throws(() => validateFrameworkValue("initiative.value", "x"), /数值或 null/);
    // 非框架路径 = 空操作（作者变量语义由声明类型管）
    assert.doesNotThrow(() => validateFrameworkValue("stats.HP.current", "任意"));
  });

  it("整树校验：只校验存在的框架字段；非法值报路径", () => {
    const tree = charTree();
    assert.doesNotThrow(() => validateFrameworkTree(tree));
    tree["omniscience"] = { value: 9, tags: [] };
    assert.throws(() => validateFrameworkTree(tree), /omniscience.*0-6 整数/);
    const bare = charTree();
    delete bare["timer"];
    assert.doesNotThrow(() => validateFrameworkTree(bare), "缺失 = 存在性负责，不在此报错");
  });
});


describe("角色框架字段策略表（存在性 / 修改权；nullable 在声明上）", () => {
  it("机制不变量 = 必须有 + 仅程序；资料字段 = 必须有 + 自由；channel/timer/initiative 值可 null", () => {
    for (const key of ["cid", "isPlayer", "acted", "action_used", "group", "channel", "timer", "appearance"]) {
      assert.deepEqual(characterFieldPolicy(key), {
        presence: "required",
        write: "program",
      }, key);
    }
    for (const key of [
      "name",
      "gender",
      "age",
      "personality",
      "reaction",
      "level.current",
      "level.upgraded",
      "bonus",
      "omniscience",
      "location.name",
      "location.level",
      "relations",
      "long_term_memory",
    ]) {
      assert.deepEqual(characterFieldPolicy(key), { presence: "required", write: "free" }, key);
    }
    // nullable 单一出处 = 声明树（系统分支可空字段带标记；normalizeInstance 据此放行 null）
    for (const key of ["channel", "timer"]) {
      assert.equal((SYSTEM_CHAR_CHILDREN[key] as TerminalDecl).nullable, true, key);
    }
    const initiativeDecl = SYSTEM_CHAR_CHILDREN["initiative"] as { children: Record<string, TerminalDecl> };
    assert.equal(initiativeDecl.children["value"]!.nullable, true);
    assert.equal(initiativeDecl.children["group"]!.nullable, true);
    for (const key of ["cid", "name", "acted", "bonus"]) {
      assert.equal((SYSTEM_CHAR_CHILDREN[key] as TerminalDecl).nullable, undefined, key);
    }
    // 数组下标不参与查表（relations[0].name → relations.name 无独立策略行 → 作者/元素默认自由）
    assert.equal(characterFieldPolicy("relations[0].name"), undefined);
    // 表外 = 作者变量
    assert.equal(characterFieldPolicy("stats.HP.current"), undefined);
  });

  it("框架策略与合并后声明树的 required 标记一致（快照断言，防漂移）", () => {
    for (const [path, policy] of Object.entries(CHARACTER_FIELD_POLICY)) {
      const decl = TPL.resolve("character", path);
      assert.equal(decl.required === true, policy.presence === "required", path);
    }
    assert.equal(TPL.resolve("world", "time").required, true);
    assert.equal(TPL.resolve("world", "time.h").required, true);
    assert.equal(TPL.resolve("world", "time.periods").required, true);
  });
});
