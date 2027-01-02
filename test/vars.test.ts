import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseAbsPath,
  parseVarsTags,
  parseVarsTemplate,
  resolveAbsPath,
  resolveAttachLayers,
  resolveAttachTags,
  resolveRootDecl,
  splitVarPath,
  type TerminalDecl,
  type VarsTemplate,
} from "../src/vars/template.js";
import {
  normalizeInstance,
  mergeAttachMounts,
  readTerminal,
  resolvePath,
  validateRequiredNodes,
  validateTagListWrite,
  validateTagNamesWrite,
  type InstanceNode,
} from "../src/vars/tree.js";
import { buildDerivedPlan, buildRootDerivedPlan, evalDerived, evalDerivedTarget, evalTagsPool, targetsUseTimeDependencies, unionTerms } from "../src/vars/derived.js";
import { evaluateTagFilter, type TagChains } from "../src/tags/evaluate.js";
import { HostTagExtendInputSchema, HostTagExtendRuleSchema } from "../src/types.js";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import { getByPath } from "../src/truth/varChanges.js";
import { writeVars, writeWorldClock, type VarWriteDeps, type VarWriteStores } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parseEffectsRegistry } from "../src/vars/effects.js";
import { defaultWorldTimeInstance, worldFieldPolicy } from "../src/vars/systemWorld.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

/** 合法模板原料：简写/完整形/结构化数组各一，character 根保留名齐。 */
const TEMPLATE_RAW = {
  world: {
    children: {
      location: "string",
      base: "number",
      danger: { valueType: "number", formula: { expr: "base * 2", binds: { base: "base" } } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["inventory"] }] } },
      hp: "number",
      inventory: {
        children: {
          weapon: { array: { type: "item" } },
          gold: "number",
        },
      },
    },
  },
  types: {
    item: {
      children: {
        name: "string",
        attachtags: "string_list",
      },
    },
  },
};

const TPL: VarsTemplate = parseVarsTemplate(TEMPLATE_RAW);

/** 合法 character 根（保留名齐；inv 容器供 union attach 项指）。 */
const VALID_CHARACTER = {
  children: {
    attachtags: "string_list",
    has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
    inv: { children: { x: "number" } },
  },
};

function rawTemplate(overrides: { world?: unknown; character?: unknown; types?: unknown }): unknown {
  return {
    world: overrides.world ?? { children: { location: "string" } },
    character: overrides.character ?? VALID_CHARACTER,
    ...(overrides.types !== undefined ? { types: overrides.types } : {}),
  };
}

function terminal(path: string, root: "world" | "character" = "world"): TerminalDecl {
  const decl = TPL.resolve(root, path);
  assert.equal(decl.kind, "terminal");
  return decl as TerminalDecl;
}

// ---------------------------------------------------------------------------
// 路径标记化
// ---------------------------------------------------------------------------

describe("splitVarPath", () => {
  it("`键[数字]` / `键[*]` 拆为键 + 下标两段", () => {
    assert.deepEqual(splitVarPath("characters.C1001.items[0].name"), ["characters", "C1001", "items", "0", "name"]);
    assert.deepEqual(splitVarPath("items[*].name"), ["items", "*", "name"]);
    assert.deepEqual(splitVarPath("plain.key"), ["plain", "key"]);
  });

  it("裸括号/空键/非法下标 = 抛错", () => {
    assert.throws(() => splitVarPath("items[x]"), /非法段/);
    assert.throws(() => splitVarPath("items[0"), /非法段/);
    assert.throws(() => splitVarPath("[0].name"), /非法段/);
  });
});

// ---------------------------------------------------------------------------
// 模板解析
// ---------------------------------------------------------------------------

describe("parseVarsTemplate", () => {
  it("接受简写/完整形/结构化数组", () => {
    assert.deepEqual(terminal("location").valueType, "string");
    assert.equal(terminal("danger").formula?.kind, "expr");
    // 数组层穿越：精确下标与 [*] 通配均可
    assert.equal(terminal("inventory.weapon[0].name", "character").valueType, "string");
    assert.equal(terminal("inventory.weapon[*].attachtags", "character").valueType, "string_list");
    assert.equal(TPL.types["item"]?.kind, "container");
    // 数组节点本体可解析（kind = array）
    assert.equal(TPL.resolve("character", "inventory.weapon").kind, "array");
  });

  it("数组层缺下标 = 抛错", () => {
    assert.throws(() => TPL.resolve("character", "inventory.weapon.name"), /需要 \[数字\] 或 \[\*\] 下标/);
  });

  it("world/character 根必须是容器", () => {
    assert.throws(() => parseVarsTemplate(rawTemplate({ world: "number" })), /world 根必须是容器/);
  });

  it("类型引用成环 = 拒绝（含自引用直接与间接递归）", () => {
    const cyc = {
      A: { children: { b: { array: { type: "B" } } } },
      B: { children: { a: { array: { type: "A" } } } },
    };
    assert.throws(() => parseVarsTemplate(rawTemplate({ types: cyc })), /类型引用成环/);
    const self = { L: { children: { next: { array: { type: "L" } } } } };
    assert.throws(() => parseVarsTemplate(rawTemplate({ types: self })), /类型引用成环/);
  });

  it("引用未声明类型 = 拒绝", () => {
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ types: { A: { children: { g: { array: { type: "ghost" } } } } } })),
      /未声明的类型 "ghost"/,
    );
  });

  it("types 只能是 {children} 结构别名（数组/末端形态 = 拒装）", () => {
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ types: { bad: { array: { children: { x: "number" } } } } })),
      /类型 "bad" 必须是 \{children\} 结构别名/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ types: { bad: "number" } })),
      /类型 "bad" 必须是 \{children\} 结构别名/,
    );
  });

  it("数组套数组 = 拒装（元素根不得又是数组）", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({ world: { children: { bad: { array: { array: { children: {} } } } } } }),
        ),
    );
  });

  it("旧 {type} 容器形态 = 拒装", () => {
    assert.throws(() =>
      parseVarsTemplate(rawTemplate({ world: { children: { bag: { type: "item" } } }, types: { item: { children: {} } } })),
    );
  });

  it("容器子键保留名/下标括号 = 拒绝", () => {
    for (const key of ["value", "tags", "formula"]) {
      assert.throws(
        () => parseVarsTemplate(rawTemplate({ world: { children: { [key]: "number" } } })),
        /保留名/,
      );
    }
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ world: { children: { "a[0]": "number" } } })),
      /不得含/,
    );
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ world: { children: { "a.b": "number" } } })),
      /不得含/,
    );
  });

  it("binds 闭包校验：未声明标识符/路径不可解析/列表末端", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({ world: { children: { a: { valueType: "number", formula: { expr: "x + 1" } } } } }),
        ),
      /未声明的标识符 "x"/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            world: {
              children: { a: { valueType: "number", formula: { expr: "x + 1", binds: { x: "nope" } } } },
            },
          }),
        ),
      /不可解析/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            world: {
              children: {
                sl: "string_list",
                a: { valueType: "number", formula: { expr: "x + 1", binds: { x: "sl" } } },
              },
            },
          }),
        ),
      /number \/ string \/ boolean 末端/,
    );
  });

  it("union attach 路径解析到末端 = 拒绝；指向数组 = 合法", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "string_list",
                hp: "number",
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["hp"] }] } },
              },
            },
          }),
        ),
      /必须解析到容器\/数组声明/,
    );
    // 数组是合法 union attach 子树
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          bag: { array: { children: { attachtags: "string_list" } } },
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["bag"] }] } },
        },
      },
    });
    assert.equal(tpl.character.children["bag"]?.kind, "array");
  });

  it("union sys 项：world 根拒装；terms 内重复 sys 拒装；空 terms 拒装", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            world: {
              children: {
                pool: { valueType: "string_list", formula: { op: "union", terms: [{ sys: "cid" }] } },
              },
            },
          }),
        ),
      /只允许出现在 character 根/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "tag_object_list",
                has_tag: {
                  valueType: "tag_object_list",
                  formula: { op: "union", terms: [{ sys: "cid" }, { sys: "location" }, { sys: "cid" }] },
                },
              },
            },
          }),
        ),
      /重复/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "string_list",
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [] } },
              },
            },
          }),
        ),
    );
  });

  it("union 挂在非对象侧池末端 = 拒绝", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "tag_object_list",
                hp: { valueType: "number", formula: { op: "union", terms: [{ attach: [] }] } },
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              },
            },
          }),
        ),
      /只能挂在 string_list \/ tag_object_list \/ ability_list 末端/,
    );
    // 内容侧带等级池（tag_content_list）不是对象侧纯名池：union 拒装
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "tag_object_list",
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
                content_pool: { valueType: "tag_content_list", formula: { op: "union", terms: [{ attach: [] }] } },
              },
            },
          }),
        ),
      /只能挂在 string_list \/ tag_object_list \/ ability_list 末端/,
    );
  });

  it("expr 可挂 number / string / boolean 末端；列表末端 = 拒绝", () => {
    const tpl = parseVarsTemplate(
      rawTemplate({
        world: {
          children: {
            s: { valueType: "string", formula: { expr: '"固定"' } },
            b: { valueType: "boolean", formula: { expr: "true" } },
          },
        },
      }),
    );
    assert.equal(tpl.resolve("world", "s").kind, "terminal");
    assert.equal(tpl.resolve("world", "b").kind, "terminal");
    for (const valueType of ["string_list", "number_list", "tag_list"]) {
      assert.throws(
        () =>
          parseVarsTemplate(
            rawTemplate({
              world: { children: { s: { valueType, formula: { expr: "1" } } } },
            }),
          ),
        /只能挂在 number \/ string \/ boolean 末端/,
      );
    }
  });

  it("从动 expr 含骰子 = 装配期拒绝（从动级联不提供骰子端口）", () => {
    for (const expr of ["1d6", "roll(6)", "if(1, 2d6, 0)"]) {
      assert.throws(
        () =>
          parseVarsTemplate(
            rawTemplate({
              world: { children: { s: { valueType: "number", formula: { expr } } } },
            }),
          ),
        /不得包含骰子表达式/,
      );
    }
  });

  it("character 根保留名缺/错 = 拒绝", () => {
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ character: { children: { hp: "number" } } })),
      /attachtags/,
    );
    // attachtags 不得带 formula（对象侧附加池是自由写字段）
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
                inv: { children: { x: "number" } },
              },
            },
          }),
        ),
      /attachtags 为无 formula/,
    );
    // has_tag 必须是 union 从动末端
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: { children: { attachtags: "tag_object_list", has_tag: "tag_object_list" } },
          }),
        ),
      /has_tag 为 union 公式/,
    );
    // removetags 可选，但若声明须为无 formula 的对象侧列表末端
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "tag_object_list",
                has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
                removetags: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              },
            },
          }),
        ),
      /removetags 必须是无 formula/,
    );
  });

  it("内容侧隐藏槽 tags / detags 不得声明为业务子键（character 根同样保留）", () => {
    for (const key of ["tags", "detags"]) {
      assert.throws(
        () =>
          parseVarsTemplate(
            rawTemplate({
              character: {
                children: {
                  attachtags: "tag_object_list",
                  has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
                  [key]: "string",
                },
              },
            }),
          ),
        /保留名/,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// TAG 附加文件
// ---------------------------------------------------------------------------

describe("parseVarsTags / resolveAttachTags", () => {
  it("同构校验：路径不存在/末端带 children/数组元素结构不符/数组缺 array 键 = 拒绝", () => {
    assert.throws(() => parseVarsTags({ children: { ghost: {} } }, TPL.world), /不存在/);
    assert.throws(
      () => parseVarsTags({ children: { location: { children: { x: {} } } } }, TPL.world),
      /在模板中为末端/,
    );
    assert.throws(
      () =>
        parseVarsTags(
          { children: { inventory: { children: { weapon: { array: "other" } } } } },
          TPL.character,
        ),
      /array "other" 与模板元素结构 "item" 不符/,
    );
    assert.throws(
      () =>
        parseVarsTags({ children: { inventory: { children: { weapon: { tags: [["x"]] } } } } }, TPL.character),
      /整型挂载须带 array 键/,
    );
  });

  it("节点级条目扇出到全部后代末端；末端级只挂本末端", () => {
    const tags = parseVarsTags(
      {
        tags: [["暗"]],
        children: { base: { tags: [["险"]] } },
      },
      TPL.world,
    );
    const resolved = resolveAttachTags(tags, TPL.world, { categories: new Set() });
    // 节点级：全部末端都有 ["暗"]
    for (const p of ["location", "base", "danger"]) {
      assert.ok(
        resolved.get(p)?.some((c) => c.length === 1 && c[0] === "暗"),
        `${p} 应包含 ["暗"]`,
      );
    }
    // 末端级：险 只挂 base
    assert.deepEqual(resolved.get("base"), [["暗"], ["险"]]);
    assert.equal(resolved.get("location")?.some((c) => c.includes("险")), false);
  });

  it("数组整型挂载扇出到元素结构全部末端（路径该层以 [*] 占位，元素自身无挂载位）", () => {
    const tags = parseVarsTags(
      { children: { inventory: { children: { weapon: { tags: [["利"]], array: "item" } } } } },
      TPL.character,
    );
    const resolved = resolveAttachTags(tags, TPL.character, { categories: new Set() });
    assert.deepEqual(resolved.get("inventory.weapon[*].name"), [["利"]]);
    assert.deepEqual(resolved.get("inventory.weapon[*].attachtags"), [["利"]]);
    // 数组节点与元素对象自身没有挂载位
    assert.equal(resolved.get("inventory.weapon"), undefined);
    assert.equal(resolved.get("inventory.weapon[*]"), undefined);
  });

  it("cid 类按属主分发；world 根遇 cid = 报错；未知类别 = 拒绝", () => {
    const charTags = parseVarsTags({ tags: [[{ category: "cid" }]] }, TPL.character);
    const resolved = resolveAttachTags(charTags, TPL.character, {
      categories: new Set(["cid"]),
      ownerCid: "c1",
    });
    assert.deepEqual(resolved.get("hp"), [["c1"]]);
    // 无 ownerCid = 报错
    assert.throws(
      () => resolveAttachTags(charTags, TPL.character, { categories: new Set(["cid"]) }),
      /属主 cid/,
    );
    // world 根：调用方不传 ownerCid，遇 cid 条目报错
    const worldTags = parseVarsTags({ tags: [[{ category: "cid" }]] }, TPL.world);
    assert.throws(
      () => resolveAttachTags(worldTags, TPL.world, { categories: new Set(["cid"]) }),
      /属主 cid/,
    );
    // 未知类别
    const bad = parseVarsTags({ tags: [[{ category: "nope" }]] }, TPL.world);
    assert.throws(
      () => resolveAttachTags(bad, TPL.world, { categories: new Set(["cid"]) }),
      /未知 TAG 类别 "nope"/,
    );
  });
});

// ---------------------------------------------------------------------------
// 实例树
// ---------------------------------------------------------------------------

describe("normalizeInstance", () => {
  it("原始值/扁平数组简写展开为外壳", () => {
    const inst = normalizeInstance({ hp: 5, attachtags: ["a"] }, TPL.characterVars, "character");
    assert.deepEqual(inst, {
      hp: { value: 5, tags: [] },
      attachtags: { value: ["a"], tags: [] },
    });
  });

  it("外壳形合法；非法键/缺 value = 拒绝", () => {
    const inst = normalizeInstance({ hp: { value: 3, tags: [["重伤"]] } }, TPL.characterVars, "c");
    assert.deepEqual(inst, { hp: { value: 3, tags: [["重伤"]] } });
    assert.throws(() => normalizeInstance({ hp: { value: 3, foo: 1 } }, TPL.characterVars, "c"), /非法键 "foo"/);
    assert.throws(() => normalizeInstance({ hp: { tags: [] } }, TPL.characterVars, "c"), /缺 value/);
  });

  it("无声明有实例 = 拒绝（消息带路径）；有声明无实例 = 合法", () => {
    assert.throws(
      () => normalizeInstance({ ghost: 1 }, TPL.characterVars, "character"),
      /未声明的键（路径 "character.ghost"）/,
    );
    assert.deepEqual(normalizeInstance({}, TPL.characterVars, "character"), {});
  });

  it("值类型错配 = 拒绝", () => {
    assert.throws(() => normalizeInstance({ hp: "x" }, TPL.characterVars, "c"), /类型错配/);
    assert.throws(() => normalizeInstance({ hp: Number.NaN }, TPL.characterVars, "c"), /类型错配/);
  });

  it("外壳 tags/detags（内容侧挂载）非法形状或空 TAG 名 = 拒绝；自由 TAG 链合法", () => {
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, tags: [[""]] } }, TPL.characterVars, "c"),
      /形状非法/,
    );
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, tags: ["a"] } }, TPL.characterVars, "c"),
      /形状非法/,
    );
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, detags: [""] } }, TPL.characterVars, "c"),
      /形状非法/,
    );
    assert.deepEqual(
      normalizeInstance({ hp: { value: 1, tags: [["a", "b"]], detags: ["c"] } }, TPL.characterVars, "c"),
      { hp: { value: 1, tags: [["a", "b"]], detags: ["c"] } },
    );
  });

  it("结构化数组逐元素按元素结构展开；实例必须是数组", () => {
    const inst = normalizeInstance(
      { inventory: { weapon: [{ name: "铁剑", attachtags: [] }] } },
      TPL.character,
      "c",
    );
    assert.deepEqual(inst, {
      inventory: {
        weapon: [
          {
            name: { value: "铁剑", tags: [] },
            attachtags: { value: [], tags: [] },
          },
        ],
      },
    });
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: { 铁剑: { name: "x" } } } }, TPL.character, "c"),
      /必须是数组/,
    );
  });

  it("数组元素结构校验：错型/未声明键 = 拒绝；元素可带隐藏 tags/detags 槽", () => {
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: [{ name: 1 }] } }, TPL.character, "c"),
      /类型错配（路径 "c.inventory.weapon\[0\].name"/,
    );
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: [{ ghost: 1 }] } }, TPL.character, "c"),
      /未声明的键（路径 "c.inventory.weapon\[0\].ghost"）/,
    );
    // 元素自身是隐藏挂载位：tags/detags 保留在节点上，不报未声明键
    const inst = normalizeInstance(
      { inventory: { weapon: [{ name: "x", tags: [["vis"]], detags: ["cid"] }] } },
      TPL.character,
      "c",
    ) as { inventory: { weapon: Array<Record<string, unknown>> } };
    assert.deepEqual(inst.inventory.weapon[0]?.["tags"], [["vis"]]);
    assert.deepEqual(inst.inventory.weapon[0]?.["detags"], ["cid"]);
    assert.deepEqual(inst.inventory.weapon[0]?.["name"], { value: "x", tags: [] });
    // 空表不落节点（等价缺省）
    const empty = normalizeInstance({ inventory: { weapon: [{ name: "x", tags: [] }] } }, TPL.character, "c") as {
      inventory: { weapon: Array<Record<string, unknown>> };
    };
    assert.ok(!Object.hasOwn(empty.inventory.weapon[0] ?? {}, "tags"));
  });

  it("实例外壳 formula 与模板侧同规则校验", () => {
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, formula: { expr: "z + 1" } } }, TPL.characterVars, "c"),
      /未声明的标识符 "z"/,
    );
  });
});

describe("resolvePath / readTerminal", () => {
  const WORLD_INST = normalizeInstance({ location: "白滩", base: 3 }, TPL.world, "world");
  const CHAR_INST = normalizeInstance(
    {
      attachtags: { value: ["自身"], tags: [["挂载"]] },
      inventory: { weapon: [{ name: "铁剑", attachtags: [] }] },
    },
    TPL.character,
    "character",
  );

  it("resolvePath 解析声明；不存在/穿越末端 = 抛错", () => {
    assert.equal(resolvePath(TPL.world, "location").kind, "terminal");
    assert.throws(() => resolvePath(TPL.world, "nope"), /不可解析/);
    assert.throws(() => resolvePath(TPL.world, "location.x"), /穿越末端/);
  });

  it("裸路径取 value；.tags 后缀与显式选择子取外壳 tags 字段", () => {
    assert.equal(readTerminal(WORLD_INST, TPL.world, "location"), "白滩");
    assert.deepEqual(readTerminal(WORLD_INST, TPL.world, "location.tags"), []);
    // string_list 末端：裸路径取 value（纯名集合本体），选择子取外壳 tags 字段
    assert.deepEqual(readTerminal(CHAR_INST, TPL.character, "attachtags"), ["自身"]);
    assert.deepEqual(readTerminal(CHAR_INST, TPL.character, "attachtags.tags"), [["挂载"]]);
    assert.deepEqual(readTerminal(CHAR_INST, TPL.character, "attachtags", "tags"), [["挂载"]]);
  });

  it(".detags 选择子镜像 .tags；未挂 detags = 空表（与末端外壳同口径）", () => {
    const inst = normalizeInstance(
      { hp: { value: 3, tags: [["vis"]], detags: ["vis"] } },
      TPL.characterVars,
      "c",
    );
    assert.deepEqual(readTerminal(inst, TPL.characterVars, "hp.detags"), ["vis"]);
    assert.deepEqual(readTerminal(inst, TPL.characterVars, "hp", "detags"), ["vis"]);
    assert.deepEqual(readTerminal(normalizeInstance({ hp: 1 }, TPL.characterVars, "c"), TPL.characterVars, "hp.detags"), []);
    assert.throws(() => readTerminal(inst, TPL.characterVars, "hp.tags", "detags"), /冲突/);
  });

  it("[数字] 精确下标读取数组元素末端", () => {
    assert.equal(readTerminal(CHAR_INST, TPL.character, "inventory.weapon[0].name"), "铁剑");
    // 点分数字下标同效（内部归一形态）
    assert.equal(readTerminal(CHAR_INST, TPL.character, "inventory.weapon.0.name"), "铁剑");
    // 下标越界 = 有声明无实例
    assert.equal(readTerminal(CHAR_INST, TPL.character, "inventory.weapon[5].name"), undefined);
  });

  it("穿越末端 = 抛错；解析到容器/数组 = 抛错", () => {
    assert.throws(() => readTerminal(WORLD_INST, TPL.world, "location.x"), /穿越末端/);
    assert.throws(() => readTerminal(CHAR_INST, TPL.character, "inventory"), /必须解析到末端/);
    assert.throws(() => readTerminal(CHAR_INST, TPL.character, "inventory.weapon"), /必须解析到末端/);
    assert.throws(() => readTerminal(CHAR_INST, TPL.character, "inventory.weapon[0]"), /必须解析到末端/);
  });

  it("有声明无实例 = 返回 undefined", () => {
    assert.equal(readTerminal(WORLD_INST, TPL.world, "danger"), undefined);
    assert.equal(readTerminal(normalizeInstance({}, TPL.world, "w"), TPL.world, "base"), undefined);
  });
});

describe("validateTagListWrite", () => {
  it("形状非法 = 拒绝", () => {
    assert.throws(() => validateTagListWrite([{ name: "a", level: 20 }]), /形状非法/);
    assert.throws(() => validateTagListWrite("x"), /形状非法/);
  });

  it("自由 TAG 名无需预登记；空串拒绝", () => {
    const value: TagChains = [["任意自定义TAG"]];
    assert.deepEqual(validateTagListWrite(value), value);
    assert.deepEqual(validateTagListWrite(value, { cidInstances: new Set(["C1001"]) }), value);
    assert.throws(() => validateTagListWrite([[""]]), /形状非法/);
  });
});

// ---------------------------------------------------------------------------
// TAG 写值名称校验（自由名恒合法；提供 cidInstances 时仅对未知 CID 形态防手误）
// ---------------------------------------------------------------------------

describe("TAG 写值校验（自由名与未知 CID 防手误）", () => {
  const scope = { cidInstances: new Set(["C1001"]) };

  it("现存角色 CID 放行；未知 CID 形态名拒绝", () => {
    const chains: TagChains = [["C1001"]];
    assert.deepEqual(validateTagListWrite(chains, scope), chains);
    assert.deepEqual(validateTagNamesWrite(["C1001"], scope), ["C1001"]);
    assert.throws(() => validateTagListWrite([["C9999"]], scope), /未知角色 CID TAG "C9999"/);
    assert.throws(() => validateTagNamesWrite(["C9999"], scope), /未知角色 CID TAG "C9999"/);
  });

  it("非 CID 形态的自由 TAG 名恒放行", () => {
    assert.deepEqual(validateTagNamesWrite(["任意频道", "任意地点", "自定义"], scope), ["任意频道", "任意地点", "自定义"]);
    assert.deepEqual(validateTagListWrite([["任意频道"]], scope), [["任意频道"]]);
  });

  it("省略 cidInstances 时跳过 CID 存在性校验，只验形状", () => {
    assert.deepEqual(validateTagNamesWrite(["C9999"]), ["C9999"]);
    assert.deepEqual(validateTagListWrite([["C9999"]]), [["C9999"]]);
  });
});

// ---------------------------------------------------------------------------
// 从动变量
// ---------------------------------------------------------------------------

/** 含 attachtags 子树的角色实例：自身 attachtags 与子树有同名条目（去重优先级用）。 */
const DERIVED_CHAR_INST: InstanceNode = normalizeInstance(
  {
    attachtags: ["自身", "共"],
    inventory: {
      weapon: [
        {
          name: "铁剑",
          attachtags: ["共", "剑"],
        },
      ],
    },
  },
  TPL.characterVars,
  "character",
);

/** 含系统字段末端的求值作用域夹具（union sys 项从投影实例取值）。 */
function withSysFields(
  base: InstanceNode,
  sys: { cid: string; locationName: string; channel: number | null; level?: { current: number; upgraded: number }; bonus?: number },
): InstanceNode {
  const shell = (value: unknown): { value: unknown; tags: never[] } => ({ value, tags: [] });
  return {
    ...(base as Record<string, InstanceNode>),
    cid: shell(sys.cid),
    location: { name: shell(sys.locationName) },
    channel: shell(sys.channel),
    level: {
      current: shell(sys.level?.current ?? 1),
      upgraded: shell(sys.level?.upgraded ?? 1),
    },
    bonus: shell(sys.bonus ?? 0),
  } as InstanceNode;
}

const SYS_INST = withSysFields(DERIVED_CHAR_INST, { cid: "C7", locationName: "白滩", channel: 3, level: { current: 3, upgraded: 1 }, bonus: 2 });

describe("unionTerms", () => {
  it("attach 项：自身 attachtags ∪ 子树 attachtags（含数组元素递归），按名去重（先取者胜）", () => {
    const out = unionTerms(DERIVED_CHAR_INST, TPL.character, [{ kind: "attach", paths: ["inventory"] }]);
    assert.deepEqual(out, ["自身", "共", "剑"]);
  });

  it("attach 子树路径解析到末端 = 抛错；实例子树缺失按空集", () => {
    assert.throws(
      () => unionTerms(DERIVED_CHAR_INST, TPL.character, [{ kind: "attach", paths: ["hp"] }]),
      /容器\/数组声明/,
    );
    assert.deepEqual(
      unionTerms(normalizeInstance({}, TPL.characterVars, "c"), TPL.character, [{ kind: "attach", paths: ["inventory"] }]),
      [],
    );
  });

  it("sys 项：cid/location/channel/upgradable/has_bonus 从投影实例取值（channel null = 空集）", () => {
    const terms = [
      { kind: "attach", paths: [] },
      { kind: "sys", sys: "cid" },
      { kind: "sys", sys: "location" },
      { kind: "sys", sys: "channel" },
      { kind: "sys", sys: "upgradable" },
      { kind: "sys", sys: "has_bonus" },
    ] as const;
    assert.deepEqual(unionTerms(SYS_INST, TPL.character, terms), ["自身", "共", "C7", "白滩", "3", "upgrade", "bonus"]);
    const nullChannel = withSysFields(DERIVED_CHAR_INST, { cid: "C7", locationName: "白滩", channel: null });
    assert.deepEqual(
      unionTerms(nullChannel, TPL.character, terms),
      ["自身", "共", "C7", "白滩"],
    );
  });

  it("terms 按序并集、先取者胜（sys 在前压过 attach 同名）", () => {
    const out = unionTerms(
      withSysFields(DERIVED_CHAR_INST, { cid: "C7", locationName: "自身", channel: null }),
      TPL.character,
      [{ kind: "sys", sys: "location" }, { kind: "attach", paths: [] }],
    );
    assert.deepEqual(out, ["自身", "共"]);
  });

  it("sys 项缺投影实例字段 = 抛错（作用域必须是投影后的整棵树）", () => {
    assert.throws(
      () => unionTerms(DERIVED_CHAR_INST, TPL.character, [{ kind: "sys", sys: "cid" }]),
      /投影实例字段/,
    );
  });
});

describe("buildDerivedPlan", () => {
  it("拓扑排序：被依赖从动末端在前", () => {
    const tpl = parseVarsTemplate(
      rawTemplate({
        world: {
          children: {
            a: { valueType: "number", formula: { expr: "1" } },
            b: { valueType: "number", formula: { expr: "a + 1", binds: { a: "a" } } },
            c: { valueType: "number", formula: { expr: "x + 1", binds: { x: "b" } } },
          },
        },
      }),
    );
    const plan = buildDerivedPlan(tpl.world);
    assert.deepEqual(plan.order, ["a", "b", "c"]);
    assert.deepEqual(plan.deps["b"], ["a"]);
  });

  it("union 粗粒度依赖：attach 子树下从动末端触发重算；sys 项不产生图边", () => {
    const tpl = parseVarsTemplate(
      rawTemplate({
        character: {
          children: {
            attachtags: "tag_object_list",
            inv: {
              children: {
                gold: { valueType: "number", formula: { expr: "1" } },
              },
            },
            has_tag: {
              valueType: "tag_object_list",
              formula: { op: "union", terms: [{ attach: ["inv"] }, { sys: "cid" }] },
            },
          },
        },
      }),
    );
    const plan = buildDerivedPlan(tpl.character);
    assert.ok(plan.order.indexOf("inv.gold") < plan.order.indexOf("has_tag"));
    assert.deepEqual(plan.deps["has_tag"], ["inv"]);
  });

  it("依赖成环 = 抛错（消息带环路径）", () => {
    const tpl = parseVarsTemplate(
      rawTemplate({
        world: {
          children: {
            a: { valueType: "number", formula: { expr: "x + 1", binds: { x: "b" } } },
            b: { valueType: "number", formula: { expr: "y + 1", binds: { y: "a" } } },
          },
        },
      }),
    );
    assert.throws(() => buildDerivedPlan(tpl.world), /从动变量依赖成环/);
  });

  it("依赖路径含 world./characters. 前缀 = 拒绝", () => {
    const tpl = parseVarsTemplate(
      rawTemplate({
        world: {
          children: {
            world: { children: { base: "number" } },
            a: { valueType: "number", formula: { expr: "x + 1", binds: { x: "world.base" } } },
          },
        },
      }),
    );
    assert.throws(() => buildDerivedPlan(tpl.world), /同根相对路径/);
  });
});

describe("evalDerived", () => {
  it("expr 公式：binds 逐键 resolve 取标量（number / string / boolean）", () => {
    const decl = terminal("danger");
    assert.equal(
      evalDerived(decl, {}, { resolve: (p) => (p === "base" ? 4 : undefined) }),
      8,
    );
    // 数值公式收到非数值 = 运算符类型错（不再是取不到有限数值）
    assert.throws(
      () => evalDerived(decl, {}, { resolve: () => "x" }),
      /需要数值/,
    );
  });

  it("union 公式：走算子（需 scope.declRoot）", () => {
    const decl = terminal("has_tag", "character");
    const out = evalDerived(decl, DERIVED_CHAR_INST, {
      resolve: () => undefined,
      declRoot: TPL.character,
    });
    assert.deepEqual(out, ["自身", "共", "剑"]);
    assert.throws(
      () => evalDerived(decl, DERIVED_CHAR_INST, { resolve: () => undefined }),
      /scope\.declRoot/,
    );
  });

  it("无 formula 的末端 = 抛错", () => {
    assert.throws(() => evalDerived(terminal("base"), {}, { resolve: () => 1 }), /带 formula/);
  });
});

describe("evalDerived：string / boolean 末端与多态表达式", () => {
  const T = parseVarsTemplate({
    world: {
      children: {
        prof: "number",
        realm: "string",
        hp: "number",
        is_ready: "boolean",
        level: "number",
        title: {
          valueType: "string",
          formula: {
            expr: 'match(prof >= 100 && realm == "金丹", "大成", prof >= 50, "熟练", "入门")',
            binds: { prof: "prof", realm: "realm" },
          },
        },
        label: {
          valueType: "string",
          formula: { expr: 'realm + "·" + title', binds: { realm: "realm", title: "title" } },
        },
        alive: { valueType: "boolean", formula: { expr: "hp > 0", binds: { hp: "hp" } } },
        ready: {
          valueType: "boolean",
          formula: { expr: "is_ready && level >= 5", binds: { is_ready: "is_ready", level: "level" } },
        },
        bad_string: { valueType: "string", formula: { expr: "1" } },
        bad_boolean: { valueType: "boolean", formula: { expr: '"是"' } },
      },
    },
    character: VALID_CHARACTER,
  });

  const evalAt = (path: string, values: Record<string, number | string | boolean>): unknown => {
    const decl = T.resolve("world", path);
    assert.equal(decl.kind, "terminal");
    return evalDerived(decl as TerminalDecl, {}, { resolve: (p) => values[p] });
  };

  it("字符串末端：match 分支 + 字符串 + 拼接", () => {
    assert.equal(evalAt("title", { prof: 120, realm: "金丹" }), "大成");
    assert.equal(evalAt("title", { prof: 60, realm: "金丹" }), "熟练");
    assert.equal(evalAt("title", { prof: 10, realm: "凡俗" }), "入门");
    assert.equal(evalAt("label", { realm: "金丹", title: "大成" }), "金丹·大成");
  });

  it("布尔末端：比较数值自动归真（hp <= 0 / is_ready && level >= 5）", () => {
    assert.equal(evalAt("alive", { hp: 10 }), true);
    assert.equal(evalAt("alive", { hp: 0 }), false);
    assert.equal(evalAt("ready", { is_ready: true, level: 5 }), true);
    assert.equal(evalAt("ready", { is_ready: true, level: 4 }), false);
    assert.equal(evalAt("ready", { is_ready: false, level: 9 }), false);
  });

  it("末端类型错配 = 明确类型错", () => {
    assert.throws(() => evalAt("bad_string", {}), /string 末端的公式结果必须是字符串/);
    assert.throws(() => evalAt("bad_boolean", {}), /boolean 末端的公式结果必须是布尔或数值/);
  });
});

describe("buildRootDerivedPlan / evalDerivedTarget", () => {
  const ROOT_TPL = parseVarsTemplate({
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        armor: { array: { type: "item" } },
      },
    },
    types: {
      item: {
        children: {
          weight: "number",
          load: { valueType: "number", formula: { expr: "weight * 2", binds: { weight: "weight" } } },
        },
      },
    },
  });

  it("结构化数组按下标枚举展开（元素结构内 binds 以元素结构根为基准）；实例 formula 覆盖同路径模板声明", () => {
    const inst = normalizeInstance(
      {
        armor: [
          { weight: 3 },
          // 实例 formula 的 binds 以 character 根为基准（normalize 校验口径）
          { weight: 5, load: { value: 0, formula: { expr: "weight * 3", binds: { weight: "armor[1].weight" } } } },
        ],
      },
      ROOT_TPL.character,
      "c",
    ) as InstanceNode;
    const plan = buildRootDerivedPlan(ROOT_TPL.character, inst);
    const loads = plan.filter((t) => t.path !== "has_tag");
    assert.deepEqual(
      loads.map((t) => t.path),
      ["armor.0.load", "armor.1.load"],
    );
    assert.equal(evalDerivedTarget(loads[0]!, ROOT_TPL.character, inst), 6, "模板声明 formula（weight*2）");
    assert.equal(evalDerivedTarget(loads[1]!, ROOT_TPL.character, inst), 15, "实例 formula 覆盖（weight*3）");
  });

  it("expr 依赖末端无实例 = 跳过重算（undefined，不报错）", () => {
    const plan = buildRootDerivedPlan(TPL.world, {});
    const danger = plan.find((t) => t.path === "danger");
    assert.ok(danger);
    assert.equal(evalDerivedTarget(danger, TPL.world, {}), undefined);
    // 依赖就位后正常求值
    const inst = normalizeInstance({ base: 4 }, TPL.world, "w") as InstanceNode;
    assert.equal(evalDerivedTarget(danger, TPL.world, inst), 8);
  });

  it("元素结构内从动链：拓扑序被依赖者在前（含下标枚举后顺序保持）", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          bag: { array: { type: "box" } },
        },
      },
      types: {
        box: {
          children: {
            a: { valueType: "number", formula: { expr: "1" } },
            b: { valueType: "number", formula: { expr: "a + 1", binds: { a: "a" } } },
          },
        },
      },
    });
    const inst = normalizeInstance({ bag: [{}] }, tpl.character, "c") as InstanceNode;
    const plan = buildRootDerivedPlan(tpl.character, inst);
    assert.ok(plan.findIndex((t) => t.path === "bag.0.a") < plan.findIndex((t) => t.path === "bag.0.b"));
    assert.equal(evalDerivedTarget(plan.find((t) => t.path === "bag.0.b")!, tpl.character, inst), undefined, "a 未物化 = b 跳过");
  });

  it("内联元素结构：formula 以元素结构根为基准，挂载路径补齐前缀", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          bag: {
            array: {
              children: {
                w: "number",
                d: { valueType: "number", formula: { expr: "w * 2", binds: { w: "w" } } },
              },
            },
          },
        },
      },
    });
    const inst = normalizeInstance({ bag: [{ w: 4 }] }, tpl.character, "c") as InstanceNode;
    const plan = buildRootDerivedPlan(tpl.character, inst);
    const d = plan.find((t) => t.path === "bag.0.d");
    assert.ok(d, "内联元素从动末端按下标枚举");
    assert.equal(evalDerivedTarget(d!, tpl.character, inst), 8);
  });

  it("元素结构内的 string / boolean 从动末端按真实 valueType 收口", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          bag: {
            array: {
              children: {
                score: "number",
                grade: {
                  valueType: "string",
                  formula: { expr: 'if(score >= 10, "上", "下")', binds: { score: "score" } },
                },
                pass: { valueType: "boolean", formula: { expr: "score >= 10", binds: { score: "score" } } },
              },
            },
          },
        },
      },
    });
    const inst = normalizeInstance({ bag: [{ score: 12 }, { score: 3 }] }, tpl.character, "c") as InstanceNode;
    const target = (path: string) => {
      const hit = buildRootDerivedPlan(tpl.character, inst).find((t) => t.path === path);
      assert.ok(hit, `应枚举从动目标 ${path}`);
      return hit!;
    };
    assert.equal(evalDerivedTarget(target("bag.0.grade"), tpl.character, inst), "上");
    assert.equal(evalDerivedTarget(target("bag.1.grade"), tpl.character, inst), "下");
    assert.equal(evalDerivedTarget(target("bag.0.pass"), tpl.character, inst), true);
    assert.equal(evalDerivedTarget(target("bag.1.pass"), tpl.character, inst), false);
  });

  it("映射元素结构内的 string / boolean 从动末端同样按真实 valueType 收口", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          resources: {
            map: {
              children: {
                base: "number",
                note: {
                  valueType: "string",
                  formula: { expr: 'if(base > 10, "高", "低")', binds: { base: "base" } },
                },
                hot: { valueType: "boolean", formula: { expr: "base > 10", binds: { base: "base" } } },
              },
            },
          },
        },
      },
    });
    const inst = normalizeInstance(
      { resources: { HP: { base: 20 }, MP: { base: 5 } } },
      tpl.character,
      "c",
    ) as InstanceNode;
    const plan = buildRootDerivedPlan(tpl.character, inst);
    const target = (path: string) => {
      const hit = plan.find((t) => t.path === path);
      assert.ok(hit, `应枚举从动目标 ${path}`);
      return hit!;
    };
    assert.equal(evalDerivedTarget(target("resources.HP.note"), tpl.character, inst), "高");
    assert.equal(evalDerivedTarget(target("resources.MP.note"), tpl.character, inst), "低");
    assert.equal(evalDerivedTarget(target("resources.HP.hot"), tpl.character, inst), true);
    assert.equal(evalDerivedTarget(target("resources.MP.hot"), tpl.character, inst), false);
  });
});

describe("公式 binds 按合并后的声明根解析（系统字段 + 只读 time）", () => {
  const SCOPED_RAW = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        origin: "number",
        location: { children: { level: "number" } },
        max: {
          valueType: "number",
          formula: {
            expr: "o + lv + b + loc + t",
            binds: { o: "origin", lv: "level.current", b: "bonus", loc: "location.level", t: "time.clock" },
          },
        },
      },
    },
  };

  it("系统字段（level.current/bonus）与作者扩展 location.level、只读 time.clock 均可绑；依赖进入计划", () => {
    const tpl = parseVarsTemplate(SCOPED_RAW);
    const decl = tpl.resolve("character", "max") as TerminalDecl;
    assert.equal(decl.formula?.kind, "expr");
    if (decl.formula?.kind !== "expr") return;
    assert.deepEqual(decl.formula.binds, {
      o: { kind: "path", path: "origin" },
      lv: { kind: "path", path: "level.current" },
      b: { kind: "path", path: "bonus" },
      loc: { kind: "path", path: "location.level" },
      t: { kind: "path", path: "time.clock" },
    });
    const plan = buildDerivedPlan(tpl.character);
    assert.ok(plan.deps["max"]?.includes("level.current"), "系统字段依赖不产生图边但记录在 deps");
    assert.ok(plan.deps["max"]?.includes("time.clock"));
  });

  it("character 根声明与只读 time 投影同名 = 拒装", () => {
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: {
            children: {
              attachtags: "string_list",
              has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              time: "number",
            },
          },
        }),
      /"time" 与只读时间投影同名冲突/,
    );
  });

  it("targetsUseTimeDependencies：只有 time.* 依赖的根计划为真", () => {
    const tpl = parseVarsTemplate(SCOPED_RAW);
    const instance = normalizeInstance({ origin: 1 }, tpl.characterVars, "c") as InstanceNode;
    assert.equal(targetsUseTimeDependencies(buildRootDerivedPlan(tpl.character, instance)), true);
    const noTime = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
          origin: "number",
          plain: { valueType: "number", formula: { expr: "o + 1", binds: { o: "origin" } } },
        },
      },
    });
    const plainInstance = normalizeInstance({ origin: 1 }, noTime.characterVars, "c") as InstanceNode;
    assert.equal(targetsUseTimeDependencies(buildRootDerivedPlan(noTime.character, plainInstance)), false);
  });
});

describe("world.time 递归深合并：作者分叉保留、系统锚仍仅程序", () => {
  const TIME_RAW = {
    world: {
      children: {
        time: {
          children: {
            season: "string",
            phase: { valueType: "number", formula: { expr: "clock + 1", binds: { clock: "time.clock" } } },
          },
        },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      },
    },
  };

  it("time 下作者分叉与系统 clock 共存；从动公式可绑 time.clock；策略按路径收窄", () => {
    const tpl = parseVarsTemplate(TIME_RAW);
    assert.equal(tpl.resolve("world", "time.season").kind, "terminal");
    assert.equal((tpl.resolve("world", "time.clock") as TerminalDecl).valueType, "number");
    const phase = tpl.resolve("world", "time.phase") as TerminalDecl;
    assert.equal(phase.formula?.kind, "expr");
    const plan = buildDerivedPlan(tpl.world);
    assert.ok(plan.deps["time.phase"]?.includes("time.clock"), "作者分叉公式绑定系统时钟");
    // time 容器与 clock = 必须有 + 仅程序；作者分叉交回作者声明策略
    assert.deepEqual(worldFieldPolicy("time"), { presence: "required", write: "program" });
    assert.deepEqual(worldFieldPolicy("time.clock"), { presence: "required", write: "program" });
    assert.equal(worldFieldPolicy("time.season"), undefined);
    assert.equal(worldFieldPolicy("time.phase"), undefined);
  });

  it("writeWorldClock 推进时钟：作者分叉原样保留、从动分叉按新时钟重算", () => {
    const tpl = parseVarsTemplate(TIME_RAW);
    const time = defaultWorldTimeInstance() as Record<string, unknown>;
    time["season"] = { value: "春", tags: [] };
    const world = new WorldStore({ time });
    const tree = {
      attachtags: { value: [], tags: [] },
      has_tag: { value: [], tags: [] },
    } as unknown as CharacterTree;
    const characters = new CharactersStore({ C0: tree }, tpl.characterVars);
    const deps: VarWriteDeps = { template: tpl, progression: null };
    writeWorldClock(world, 90, { characters, deps });
    const after = world.world["time"] as Record<string, Record<string, unknown>>;
    assert.equal(after["clock"]!["value"], 90);
    assert.deepEqual(after["season"], { value: "春", tags: [] }, "写时钟不抹作者兄弟分叉");
    assert.equal(after["phase"]!["value"], 91, "作者分叉的从动公式随新时钟级联");
  });
});

describe("绝对路径（parseAbsPath / resolveRootDecl / resolveAbsPath）", () => {
  it("parseAbsPath 拆根与段：目录键 / 数组 [n] / 遍历 [*] / 非内容根拒绝", () => {
    assert.deepEqual(parseAbsPath("characters.C1001.stats.HP.current"), {
      root: "characters",
      segments: [
        { kind: "key", key: "C1001" },
        { kind: "key", key: "stats" },
        { kind: "key", key: "HP" },
        { kind: "key", key: "current" },
      ],
    });
    assert.deepEqual(parseAbsPath("characters.C1001.inventory.weapon[0].name").segments, [
      { kind: "key", key: "C1001" },
      { kind: "key", key: "inventory" },
      { kind: "key", key: "weapon" },
      { kind: "index", index: 0 },
      { kind: "key", key: "name" },
    ]);
    assert.deepEqual(parseAbsPath("characters[*].level.current").segments, [
      { kind: "wildcard" },
      { kind: "key", key: "level" },
      { kind: "key", key: "current" },
    ]);
    assert.equal(parseAbsPath("world.location").root, "world");
    assert.throws(() => parseAbsPath("sys.cycles_since_gm"), /首段/);
    assert.throws(() => parseAbsPath("vars.hp"), /首段/);
  });

  it("resolveRootDecl：characters = 目录（元素 = 合并 character 根），world = 容器；内容根不由模板声明", () => {
    const chars = resolveRootDecl("characters", TPL);
    assert.equal(chars.kind, "directory");
    assert.ok(chars.decl.children["hp"] !== undefined, "作者变量在目录元素里");
    assert.ok(chars.decl.children["timer"] !== undefined, "框架字段并入同一棵合并根");
    const world = resolveRootDecl("world", TPL);
    assert.equal(world.kind, "container");
    assert.ok(world.decl.children["location"] !== undefined);
    assert.throws(() => resolveRootDecl("events", TPL), /代码固定/);
    assert.throws(() => resolveRootDecl("lores", TPL), /代码固定/);
  });

  it("resolveAbsPath：框架字段与作者变量同一棵树、数组下标与目录通配都能解析", () => {
    const resolve = (path: string, allowWildcard = true): ReturnType<typeof resolveAbsPath> => {
      const abs = parseAbsPath(path);
      return resolveAbsPath(abs.root, abs.segments, TPL, { allowWildcard });
    };
    // 框架字段（level = 容器，current = number 末端；框架末端标必须有）
    assert.equal(resolve("characters.C1001.level").kind, "container");
    assert.deepEqual(resolve("characters[*].level.current"), {
      kind: "terminal",
      valueType: "number",
      required: true,
    });
    assert.deepEqual(resolve("characters.C1001.level.current"), {
      kind: "terminal",
      valueType: "number",
      required: true,
    });
    // 作者变量
    assert.deepEqual(resolve("characters.C1001.hp"), { kind: "terminal", valueType: "number" });
    // 目录键 / 数组下标 / 通配（目录 = 每个键、数组 = 每个下标）
    assert.equal(resolve("characters.C1001").kind, "container");
    assert.deepEqual(resolve("characters.C1001.inventory.weapon[0].name"), {
      kind: "terminal",
      valueType: "string",
    });
    assert.deepEqual(resolve("characters[*].inventory.weapon[*].name"), {
      kind: "terminal",
      valueType: "string",
    });
  });

  it("resolveAbsPath 报错带路径 + 原因：不存在 / 穿越末端 / 目录数组混用 / 通配写拒绝", () => {
    const resolve = (path: string, allowWildcard = true): ReturnType<typeof resolveAbsPath> => {
      const abs = parseAbsPath(path);
      return resolveAbsPath(abs.root, abs.segments, TPL, { allowWildcard });
    };
    assert.throws(() => resolve("characters.C1.nosuch"), /characters\.C1\.nosuch.*不存在/);
    assert.throws(() => resolve("characters.C1.hp.deep"), /穿越末端/);
    // 目录用键：characters[0] 不接受下标
    assert.throws(() => resolve("characters[0]"), /目录段必须用键/);
    // 数组用下标：weapon 是结构化数组，不接受键段
    assert.throws(() => resolve("characters.C1.inventory.weapon.C2"), /数组层需要 \[数字\]/);
    // 容器不遍历：[*] 只用于目录键与数组下标
    assert.throws(() => resolve("characters.C1.inventory[*]"), /容器层不支持 \[\*\]/);
    // 通配写拒绝
    assert.throws(() => resolve("characters[*].hp", false), /\[\*\] 通配/);
    assert.throws(() => resolve("characters.C1.inventory.weapon[*].name", false), /\[\*\] 通配/);
  });

  it("只读 time 求值投影不进绝对路径空间（占位符 / 动作 / 直编路径拒绝）", () => {
    const resolve = (path: string): ReturnType<typeof resolveAbsPath> => {
      const abs = parseAbsPath(path);
      return resolveAbsPath(abs.root, abs.segments, TPL, { allowWildcard: true });
    };
    // 模板声明可解析（公式 binds / TAG condition 用），但绝对路径解析一律拒绝
    assert.equal(TPL.resolve("character", "time.clock").kind, "terminal");
    assert.throws(() => resolve("characters.C1001.time.clock"), /只读时间投影/);
    assert.throws(() => resolve("characters.C1001.time"), /只读时间投影/);
    assert.throws(() => resolve("characters[*].time.clock"), /只读时间投影/);
  });
});

// ---------------------------------------------------------------------------
// 末端值类型 number_list（数值数组）
// ---------------------------------------------------------------------------

describe("number_list 末端", () => {
  it("声明解析与简写/外壳展开（有限数数组；非数值元素拒收）", () => {
    assert.equal(TPL.resolve("world", "location").kind, "terminal");
    const tpl = parseVarsTemplate({
      world: { children: { nums: "number_list" } },
      character: VALID_CHARACTER,
    });
    assert.deepEqual(tpl.resolve("world", "nums"), { kind: "terminal", valueType: "number_list" });
    assert.deepEqual(normalizeInstance({ nums: [1, 2.5] }, tpl.world, "w"), {
      nums: { value: [1, 2.5], tags: [] },
    });
    assert.deepEqual(normalizeInstance({ nums: { value: [3] } }, tpl.world, "w"), {
      nums: { value: [3], tags: [] },
    });
    // 空数组合法（与 string_list 同口径）
    assert.deepEqual(normalizeInstance({ nums: [] }, tpl.world, "w"), { nums: { value: [], tags: [] } });
    // 非法元素：字符串 / NaN / Infinity / 非数组
    for (const bad of [[1, "2"], [Number.NaN], [Number.POSITIVE_INFINITY], 3, "1,2"]) {
      assert.throws(() => normalizeInstance({ nums: bad }, tpl.world, "w"), /类型错配（路径 "w\.nums"，期望 number_list/);
    }
  });

  it("number_list 整数组写入放行；+=/-= 仍只支持 number 末端", () => {
    const tpl = parseVarsTemplate({
      world: { children: { nums: "number_list" } },
      character: VALID_CHARACTER,
    });
    const world = new WorldStore({});
    const deps: VarWriteDeps = { template: tpl, progression: null };
    const stores: VarWriteStores = { world };
    writeVars(stores, [{ path: "world.nums", op: "=", value: [4, 5] }], "generic", deps);
    assert.deepEqual(normalizeInstance(world.world, tpl.world, "w"), {
      nums: { value: [4, 5], tags: [] },
    });
    assert.throws(
      () => writeVars(stores, [{ path: "world.nums", op: "+=", value: [1] }], "generic", deps),
      /仅支持 number 末端/,
    );
    // 非法元素整数组 = 拒写（值校验先于落账）
    assert.throws(
      () => writeVars(stores, [{ path: "world.nums", op: "=", value: [1, "2"] }], "generic", deps),
      /类型错配/,
    );
  });
});

// ---------------------------------------------------------------------------
// 键值映射（map）：声明 / 路径 / 实例 / 从动 / 附加 / 写入级联
// ---------------------------------------------------------------------------

/** 资源元素结构：origin 普通、max 从动（= origin）、attachtags 附加扇出目标。 */
const RESOURCE_TYPE = {
  children: {
    origin: "number",
    max: { valueType: "number", formula: { expr: "origin", binds: { origin: "origin" } } },
    attachtags: "string_list",
  },
};

/** 映射模板：resources = 开放动态键（引用类型），traits = 封闭定键（HP/MP），flags = 内联元素结构。 */
const MAP_TEMPLATE_RAW = {
  world: {
    children: {
      nums: "number_list",
      flags: { map: { children: { on: "boolean", note: "string" } } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["resources"] }] } },
      resources: { map: { type: "resource" } },
      traits: { map: { type: "resource", keys: ["HP", "MP"] } },
      total: {
        valueType: "number",
        formula: { expr: "a + b", binds: { a: "traits.HP.max", b: "traits.MP.max" } },
      },
    },
  },
  types: { resource: RESOURCE_TYPE },
};

const MAP_TPL: VarsTemplate = parseVarsTemplate(MAP_TEMPLATE_RAW);

/** 最小角色树（保留名齐；写入测试自建 Store）。 */
function mapStores(template: VarsTemplate = MAP_TPL): { stores: VarWriteStores; characters: CharactersStore; deps: VarWriteDeps } {
  const world = new WorldStore({});
  const tree = {
    attachtags: { value: [], tags: [] },
    has_tag: { value: [], tags: [] },
  } as unknown as CharacterTree;
  const characters = new CharactersStore({ C0: tree }, template.characterVars);
  const deps: VarWriteDeps = { template, progression: null };
  return { stores: { world, characters }, characters, deps };
}

describe("map 声明与路径解析", () => {
  it("引用类型别名与内联元素结构都可声明；kind = map、typeName 与封闭键表按声明保留", () => {
    const resources = MAP_TPL.resolve("character", "resources");
    assert.equal(resources.kind, "map");
    assert.equal((resources as { typeName?: string }).typeName, "resource");
    assert.equal((resources as { keys?: readonly string[] }).keys, undefined, "省略 keys = 开放动态");
    const traits = MAP_TPL.resolve("character", "traits") as { kind: string; keys?: readonly string[] };
    assert.deepEqual(traits.keys, ["HP", "MP"], "keys 保持声明顺序");
    const flags = MAP_TPL.resolve("world", "flags");
    assert.equal(flags.kind, "map");
    // 内联元素结构：根为容器，末端按声明
    assert.deepEqual(MAP_TPL.resolve("world", "flags.anyKey.on"), { kind: "terminal", valueType: "boolean" });
    // 引用类型内 formula 以元素结构根为基准（max = origin 合法）
    const max = MAP_TPL.resolve("character", "resources.HP.max") as TerminalDecl;
    assert.equal(max.kind, "terminal");
    assert.equal(max.valueType, "number");
    assert.equal(max.formula?.kind, "expr");
    assert.deepEqual(max.formula?.kind === "expr" ? max.formula.binds : undefined, {
      origin: { kind: "path", path: "origin" },
    });
  });

  it("精确键名与 [*] 通配都进入元素结构；数字下标与保留键名拒绝", () => {
    // 精确键：进入元素结构（键不存在于封闭表时另行拒绝）
    assert.equal(MAP_TPL.resolve("character", "resources.HP").kind, "container");
    assert.equal(MAP_TPL.resolve("character", "resources[*].max").kind, "terminal");
    assert.equal(MAP_TPL.resolve("character", "resources.SP.origin").kind, "terminal");
    // 数字下标 = 拒绝（映射按键名访问）
    assert.throws(() => MAP_TPL.resolve("character", "resources[0].origin"), /不能用数字下标/);
    // 保留键 = 拒绝
    assert.throws(() => MAP_TPL.resolve("character", "resources.value.origin"), /键名 "value" 非法/);
    // 封闭键表：未声明的键拒绝、声明键与通配放行
    assert.equal(MAP_TPL.resolve("character", "traits.HP.origin").kind, "terminal");
    assert.throws(() => MAP_TPL.resolve("character", "traits.LUCK.origin"), /map 节点未声明键 "LUCK".*允许键：HP、MP/);
    assert.equal(MAP_TPL.resolve("character", "traits[*].origin").kind, "terminal");
  });

  it("绝对路径：精确动态键与 [*] 遍历可解析，写路径拒绝通配/数字下标/未声明键", () => {
    const resolve = (path: string, allowWildcard = true) => {
      const abs = parseAbsPath(path);
      return resolveAbsPath(abs.root, abs.segments, MAP_TPL, { allowWildcard });
    };
    assert.deepEqual(resolve("characters.C1.resources.HP.origin"), { kind: "terminal", valueType: "number" });
    assert.deepEqual(resolve("characters[*].resources[*].origin"), { kind: "terminal", valueType: "number" });
    assert.equal(resolve("characters[*].traits.HP.max").kind, "terminal");
    assert.equal(resolve("characters.C1.resources").kind, "map");
    assert.throws(() => resolve("characters.C1.resources[*].max", false), /通配/);
    assert.throws(() => resolve("characters.C1.resources[0].origin"), /不能用数字下标/);
    assert.throws(() => resolve("characters.C1.resources.value.origin"), /键名 "value" 非法/);
    assert.throws(() => resolve("characters.C1.traits.LUCK.origin"), /map 节点未声明键 "LUCK"/);
  });

  it("声明形状：map 不得与 children/array/valueType/category/maxItems 混用", () => {
    const bad = (node: unknown): unknown =>
      parseVarsTemplate({
        world: { children: { m: node } },
        character: VALID_CHARACTER,
        types: { resource: RESOURCE_TYPE },
      });
    assert.throws(() => bad({ map: { type: "resource" }, children: { x: "number" } }));
    assert.throws(() => bad({ map: { type: "resource" }, valueType: "number" }));
    assert.throws(() => bad({ map: { type: "resource" }, array: { type: "resource" } }));
    assert.throws(() => bad({ map: { type: "resource" }, category: true }));
    assert.throws(() => bad({ map: { type: "resource" }, maxItems: 2 }));
    assert.throws(() => bad({ map: { type: "resource" }, formula: { expr: "1" } }));
    // 元素根不得是数组/映射：schema 只接受 {type} / {children}
    assert.throws(() => bad({ map: { array: { type: "resource" } } }));
    assert.throws(() => bad({ map: "resource" }));
  });

  it("类型引用：未声明类型 / 经 map 的循环引用 = 拒装", () => {
    const withTypes = (types: unknown, character?: unknown): unknown =>
      parseVarsTemplate({ world: { children: {} }, character: character ?? VALID_CHARACTER, types });
    assert.throws(
      () => withTypes({ a: { children: { m: { map: { type: "ghost" } } } } }),
      /引用了未声明的类型 "ghost"/,
    );
    assert.throws(
      () =>
        withTypes({
          A: { children: { m: { map: { type: "A" } } } },
        }),
      /类型引用成环/,
    );
    assert.throws(
      () =>
        withTypes({
          A: { children: { m: { map: { type: "B" } } } },
          B: { children: { a: { array: { type: "A" } } } },
        }),
      /类型引用成环/,
    );
    // 类型别名本身不得是 map（types 只能是 {children} 结构别名）
    assert.throws(() => withTypes({ bad: { map: { children: { x: "number" } } } }), /必须是 \{children\} 结构别名/);
  });

  it("keys 封闭键表：空数组 / 重复键 / 非法键名 = 拒装", () => {
    const bad = (map: unknown): unknown =>
      parseVarsTemplate({
        world: { children: {} },
        character: {
          children: {
            attachtags: "string_list",
            has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
            m: map,
          },
        },
      });
    assert.throws(() => bad({ map: { children: { x: "number" }, keys: [] } }), /keys 不得为空数组/);
    assert.throws(() => bad({ map: { children: { x: "number" }, keys: ["a", "a"] } }), /重复键 "a"/);
    for (const key of ["value", "tags", "formula", "a.b", "a[0]", "0", "*", ""]) {
      assert.throws(() => bad({ map: { children: { x: "number" }, keys: [key] } }), /字典动态键名|重复键/);
    }
  });
});

describe("map 实例 normalize / 读取", () => {
  it("动态键逐个按元素结构展开；空对象合法；有声明无实例合法", () => {
    const inst = normalizeInstance(
      { resources: { HP: { origin: 100 }, SP: { origin: 5 } } },
      MAP_TPL.character,
      "c",
    );
    assert.deepEqual(inst, {
      resources: {
        HP: { origin: { value: 100, tags: [] } },
        SP: { origin: { value: 5, tags: [] } },
      },
    });
    assert.deepEqual(normalizeInstance({ resources: {} }, MAP_TPL.character, "c"), { resources: {} });
    assert.deepEqual(normalizeInstance({}, MAP_TPL.character, "c"), {});
    // 元素内末端类型错配（路径带动态键）
    assert.throws(
      () => normalizeInstance({ resources: { HP: { origin: "x" } } }, MAP_TPL.character, "c"),
      /类型错配（路径 "c\.resources\.HP\.origin"/,
    );
  });

  it("映射实例必须是对象；非法动态键与封闭表外的键拒绝", () => {
    assert.throws(() => normalizeInstance({ resources: [] }, MAP_TPL.character, "c"), /必须是对象/);
    assert.throws(() => normalizeInstance({ resources: 3 }, MAP_TPL.character, "c"), /必须是对象/);
    assert.throws(
      () => normalizeInstance({ resources: { value: { origin: 1 } } }, MAP_TPL.character, "c"),
      /动态键名 "value" 非法/,
    );
    assert.throws(
      () => normalizeInstance({ resources: { "a.b": { origin: 1 } } }, MAP_TPL.character, "c"),
      /动态键名 "a\.b" 非法/,
    );
    assert.throws(
      () => normalizeInstance({ traits: { LUCK: { origin: 1 } } }, MAP_TPL.character, "c"),
      /map 实例含未声明的键（路径 "c\.traits\.LUCK"；允许键：HP、MP）/,
    );
    // 封闭表只约束键集合，不强迫每个键都初始化
    assert.doesNotThrow(() => normalizeInstance({ traits: { HP: { origin: 1 } } }, MAP_TPL.character, "c"));
  });

  it("readTerminal 精确键读取；键不存在 = undefined", () => {
    const inst = normalizeInstance(
      { resources: { HP: { origin: 100 } }, traits: { HP: { origin: 7 }, MP: { origin: 8 } } },
      MAP_TPL.character,
      "c",
    );
    assert.equal(readTerminal(inst, MAP_TPL.character, "resources.HP.origin"), 100);
    assert.equal(readTerminal(inst, MAP_TPL.character, "traits.MP.origin"), 8);
    assert.equal(readTerminal(inst, MAP_TPL.character, "resources.MP.origin"), undefined);
    assert.throws(() => readTerminal(inst, MAP_TPL.character, "traits.LUCK.origin"), /未声明键/);
    assert.throws(() => readTerminal(inst, MAP_TPL.character, "resources.value.origin"), /非法/);
  });

  it("validateRequiredNodes：required 的映射缺失 = 拒绝，空对象合法", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
          vitals: { map: { type: "resource" }, required: true },
        },
      },
      types: { resource: RESOURCE_TYPE },
    });
    assert.throws(
      () => validateRequiredNodes("characters.C0", tpl.characterVars, {}),
      /必须有字段缺失（路径 "characters\.C0\.vitals"）/,
    );
    assert.doesNotThrow(() => validateRequiredNodes("characters.C0", tpl.characterVars, { vitals: {} }));
  });
});

describe("map 从动公式（元素内按各动态键独立级联）", () => {
  it("模板计划：元素内从动以 * 通配段展开一次（依赖为元素结构根基准，根级计划才补齐前缀）", () => {
    const plan = buildDerivedPlan(MAP_TPL.character);
    assert.deepEqual(plan.deps["resources.*.max"], ["origin"]);
    assert.deepEqual(plan.deps["traits.*.max"], ["origin"]);
    assert.deepEqual(plan.deps["total"], ["traits.HP.max", "traits.MP.max"]);
    // 元素内从动在前（total 依赖它们）
    assert.ok(plan.order.indexOf("traits.*.max") < plan.order.indexOf("total"));
  });

  it("实例侧目标按动态键枚举并各自求值（互不串扰）；根级公式绑具体键可解析", () => {
    const inst = normalizeInstance(
      {
        resources: { HP: { origin: 100 }, MP: { origin: 30 } },
        traits: { HP: { origin: 10, max: 10 }, MP: { origin: 5, max: 5 } },
      },
      MAP_TPL.character,
      "c",
    ) as InstanceNode;
    const plan = buildRootDerivedPlan(MAP_TPL.character, inst);
    const target = (path: string) => {
      const hit = plan.find((t) => t.path === path);
      assert.ok(hit !== undefined, `缺少目标 ${path}`);
      return hit;
    };
    assert.equal(evalDerivedTarget(target("resources.HP.max"), MAP_TPL.character, inst), 100);
    assert.equal(evalDerivedTarget(target("resources.MP.max"), MAP_TPL.character, inst), 30);
    assert.equal(evalDerivedTarget(target("traits.HP.max"), MAP_TPL.character, inst), 10);
    // 根级公式绑 map 内具体键：元素从动（traits.*.max）在 total 之前求值
    assert.equal(
      plan.findIndex((t) => t.path === "traits.*.max") < plan.findIndex((t) => t.path === "total"),
      true,
    );
    assert.equal(evalDerivedTarget(target("total"), MAP_TPL.character, inst), 15);
  });

  it("未物化的动态键不产生目标；依赖缺失 = 跳过重算", () => {
    const inst = normalizeInstance({ resources: {} }, MAP_TPL.character, "c") as InstanceNode;
    const plan = buildRootDerivedPlan(MAP_TPL.character, inst);
    assert.equal(plan.some((t) => t.path.startsWith("resources.")), false);
    const partial = normalizeInstance({ resources: { HP: {} } }, MAP_TPL.character, "c") as InstanceNode;
    const target = buildRootDerivedPlan(MAP_TPL.character, partial).find((t) => t.path === "resources.HP.max");
    assert.ok(target !== undefined);
    assert.equal(evalDerivedTarget(target, MAP_TPL.character, partial), undefined);
  });
});

describe("map TAG 附加（整型挂载扇出到所有动态键末端）", () => {
  it("parseVarsTags：{tags, map} 与模板元素结构对拍（引用名 / 内联 *）", () => {
    const ok = parseVarsTags(
      { children: { resources: { tags: [["资源"]], map: "resource" } } },
      MAP_TPL.character,
    );
    assert.ok(ok);
    const inlineOk = parseVarsTags(
      { children: { flags: { tags: [["旗"]], map: "*" } } },
      MAP_TPL.world,
    );
    assert.ok(inlineOk);
    assert.throws(
      () => parseVarsTags({ children: { resources: { map: "other" } } }, MAP_TPL.character),
      /map "other" 与模板元素结构 "resource" 不符/,
    );
    assert.throws(
      () => parseVarsTags({ children: { resources: { tags: [["x"]] } } }, MAP_TPL.character),
      /整型挂载须带 map 键/,
    );
    assert.throws(
      () =>
        parseVarsTags(
          { children: { resources: { children: { HP: { tags: [["x"]] } } } } },
          MAP_TPL.character,
        ),
      /键值映射/,
    );
    assert.throws(
      () => parseVarsTags({ children: { resources: { array: "resource" } } }, MAP_TPL.character),
      /整型挂载须带 map 键/,
    );
  });

  it("resolveAttachTags：映射节点条目扇出到元素结构全部末端（路径以 [*] 占位）", () => {
    const tags = parseVarsTags(
      { children: { resources: { tags: [["资源"]], map: "resource" } } },
      MAP_TPL.character,
    );
    const resolved = resolveAttachTags(tags, MAP_TPL.character, { categories: new Set() });
    assert.deepEqual(resolved.get("resources[*].origin"), [["资源"]]);
    assert.deepEqual(resolved.get("resources[*].max"), [["资源"]]);
    assert.deepEqual(resolved.get("resources[*].attachtags"), [["资源"]]);
    // 映射节点与元素对象自身没有挂载位
    assert.equal(resolved.get("resources"), undefined);
    assert.equal(resolved.get("resources[*]"), undefined);
    // 其它节点的末端不受影响
    assert.equal(resolved.get("traits[*].origin"), undefined);
  });

  it("mergeAttachMounts：带上声明根时把 [*] 条目扇入每个动态键（不动入参）", () => {
    const tags = parseVarsTags(
      { children: { resources: { tags: [["资源"]], map: "resource" } } },
      MAP_TPL.character,
    );
    const attach = resolveAttachTags(tags, MAP_TPL.character, { categories: new Set() });
    const inst = normalizeInstance(
      { resources: { HP: { origin: 1 }, MP: { origin: 2 } }, traits: { HP: { origin: 3 } } },
      MAP_TPL.character,
      "c",
    ) as Record<string, unknown>;
    const merged = mergeAttachMounts(inst, attach, "", MAP_TPL.character) as Record<string, unknown>;
    const hpOrigin = getByPath(merged, "resources.HP.origin") as { tags: TagChains };
    const mpOrigin = getByPath(merged, "resources.MP.origin") as { tags: TagChains };
    assert.deepEqual(hpOrigin.tags, [["资源"]]);
    assert.deepEqual(mpOrigin.tags, [["资源"]]);
    // 封闭映射（未挂载）不被扇入
    assert.deepEqual((getByPath(merged, "traits.HP.origin") as { tags: TagChains }).tags, []);
    // 不物化：入参未被改写
    assert.deepEqual((getByPath(inst, "resources.HP.origin") as { tags: TagChains }).tags, []);
  });

  it("内联映射（*）扇出：世界根每个动态键的元素末端都拿到条目", () => {
    const tags = parseVarsTags(
      { children: { flags: { tags: [["旗"]], map: "*" } } },
      MAP_TPL.world,
    );
    const resolved = resolveAttachTags(tags, MAP_TPL.world, { categories: new Set() });
    assert.deepEqual(resolved.get("flags[*].on"), [["旗"]]);
    assert.deepEqual(resolved.get("flags[*].note"), [["旗"]]);
  });
});

describe("map 写入、自动物化与级联回滚（单一写入口）", () => {
  it("未存在的动态键写入自动物化，元素内从动公式按该键独立级联", () => {
    const { stores, characters, deps } = mapStores();
    const changes = writeVars(
      stores,
      [{ path: "characters.C0.resources.SP.origin", op: "=", value: 100 }],
      "generic",
      deps,
    );
    const tree = characters.tree("C0");
    assert.equal(readTerminal(tree, MAP_TPL.character, "resources.SP.origin"), 100);
    assert.equal(readTerminal(tree, MAP_TPL.character, "resources.SP.max"), 100, "级联自动算出 max");
    assert.deepEqual(
      changes.map((c) => c.path).sort(),
      ["characters.C0.resources.SP.max", "characters.C0.resources.SP.origin"],
    );
    // 另一个动态键独立：写 MP 不影响 HP
    writeVars(stores, [{ path: "characters.C0.resources.MP.origin", op: "=", value: 30 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "resources.SP.max"), 100);
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "resources.MP.max"), 30);
  });

  it("封闭键表：写入未声明键 = 拒绝且不落账；声明键放行", () => {
    const { stores, characters, deps } = mapStores();
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C0.traits.LUCK.origin", op: "=", value: 1 }], "generic", deps),
      /map 节点未声明键 "LUCK"/,
    );
    assert.equal(getByPath(characters.tree("C0"), "traits.LUCK"), undefined, "拒绝写入不留脏键");
    writeVars(stores, [{ path: "characters.C0.traits.HP.origin", op: "=", value: 9 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "traits.HP.max"), 9);
  });

  it("整键写入（元素结构容器）= 物化该动态键并按元素结构 normalize", () => {
    const { stores, characters, deps } = mapStores();
    writeVars(
      stores,
      [{ path: "characters.C0.resources.SP", op: "=", value: { origin: 40, attachtags: ["x"] } }],
      "generic",
      deps,
    );
    const tree = characters.tree("C0");
    assert.equal(readTerminal(tree, MAP_TPL.character, "resources.SP.origin"), 40);
    assert.equal(readTerminal(tree, MAP_TPL.character, "resources.SP.max"), 40);
    assert.deepEqual(readTerminal(tree, MAP_TPL.character, "resources.SP.attachtags"), ["x"]);
    // union attach 指向映射：动态键下的 attachtags 经级联并入 has_tag 池
    assert.deepEqual(readTerminal(tree, MAP_TPL.character, "has_tag"), ["x"]);
  });

  it("非法动态键写入 = 拒绝（保留名/含分隔符/数字下标）", () => {
    const { stores, deps } = mapStores();
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C0.resources.value.origin", op: "=", value: 1 }], "generic", deps),
      /键名 "value" 非法/,
    );
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C0.resources[0].origin", op: "=", value: 1 }], "generic", deps),
      /不能用数字下标/,
    );
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C0.resources.a.b.origin", op: "=", value: 1 }], "generic", deps),
      /不可解析|不存在/,
    );
  });

  it("回滚：按 VarChange 逆序还原动态键末端与元素从动值（含删除新键的 prune）", () => {
    const { stores, characters, deps } = mapStores();
    writeVars(stores, [{ path: "characters.C0.resources.SP.origin", op: "=", value: 100 }], "generic", deps);
    const second = writeVars(
      stores,
      [{ path: "characters.C0.resources.SP.origin", op: "=", value: 200 }],
      "generic",
      deps,
    );
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "resources.SP.max"), 200);
    // 逆序回滚第二条写入：max 先还原为 100，再还原 origin
    for (const change of [...second].reverse()) characters.revertChange(change);
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "resources.SP.origin"), 100);
    assert.equal(readTerminal(characters.tree("C0"), MAP_TPL.character, "resources.SP.max"), 100);
    // 删除动态键：首条写入的逆 = 删除该键（空父层 prune，resources 保留）
    const first = writeVars(
      stores,
      [{ path: "characters.C0.resources.NEW.origin", op: "=", value: 5 }],
      "generic",
      deps,
    );
    for (const change of [...first].reverse()) characters.revertChange(change);
    assert.equal(getByPath(characters.tree("C0"), "resources.NEW"), undefined);
    assert.notEqual(getByPath(characters.tree("C0"), "resources"), undefined, "映射容器本身保留");
  });
});

describe("map 参与 scan 与 union（源/子树路径穿过映射）", () => {
  const REGISTRY = parseEffectsRegistry({
    patterns: { stat_mod: { regex: String.raw`(?<stat>[A-Za-z]+)\s*(?<op>[+\-])\s*(?<value>\d+)` } },
  });

  const tpl = parseVarsTemplate(
    {
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: ["resources"] }] } },
          base: "number",
          resources: { map: { type: "entry" } },
          score: {
            valueType: "number",
            formula: {
              expr: "hit",
              binds: {
                hit: { scan: { source: ["resources[*].text"], pattern: "stat_mod", target: "HP", base: "base" } },
              },
            },
          },
          single: {
            valueType: "number",
            formula: {
              expr: "hit",
              binds: {
                hit: { scan: { source: ["resources.HP.text"], pattern: "stat_mod", target: "HP", base: "base" } },
              },
            },
          },
        },
      },
      types: { entry: { children: { text: "string", attachtags: "string_list" } } },
    },
    REGISTRY,
  );

  const inst = normalizeInstance(
    {
      base: 0,
      resources: {
        HP: { text: "HP+10", attachtags: ["锋利"] },
        MP: { text: "HP+5" },
      },
    },
    tpl.character,
    "c",
  ) as InstanceNode;

  const target = (path: string) => {
    const hit = buildRootDerivedPlan(tpl.character, inst).find((t) => t.path === path);
    assert.ok(hit !== undefined, `缺少目标 ${path}`);
    return hit;
  };

  it("scan 源路径 [*] 遍历所有动态键、精确键只扫该键", () => {
    assert.equal(evalDerivedTarget(target("score"), tpl.character, inst), 15);
    assert.equal(evalDerivedTarget(target("single"), tpl.character, inst), 10);
  });

  it("union attach 指向映射节点 = 枚举全部动态键下元素的 attachtags 末端", () => {
    assert.deepEqual(evalDerivedTarget(target("has_tag"), tpl.character, inst), ["锋利"]);
  });
});

// ---------------------------------------------------------------------------
// 内容侧隐藏挂载槽：vars-tags tags/detags 分层 + 自顶向下合并 / 剥离
// ---------------------------------------------------------------------------

/** 隐藏槽夹具模板：数组 / 映射 / 容器 / 末端齐备，character 根保留名齐。 */
const LAYER_TPL_RAW = {
  world: { children: { fog: "boolean", region: { children: { fog: "boolean" } } } },
  character: {
    children: {
      attachtags: "tag_object_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      hp: "number",
      bag: { children: { label: "string" } },
      inventory: { array: { children: { name: "string" } } },
      skills: { map: { children: { note: "string" } } },
      background: { array: { children: { text: "string" } } },
    },
  },
};
const LAYER_TPL: VarsTemplate = parseVarsTemplate(LAYER_TPL_RAW);
const LAYER_CATEGORIES = new Set(["cid", "channel", "location"]);

/** 附加层 + 实例树合并 → 投影树（读取期视图，不写回）。 */
function mergedOf(attachRaw: unknown, instance: Record<string, unknown>, ownerCid = "C1001"): Record<string, unknown> {
  const tags = parseVarsTags(attachRaw, LAYER_TPL.character);
  const layers = resolveAttachLayers(tags, LAYER_TPL.character, {
    categories: LAYER_CATEGORIES,
    ownerCid,
  });
  const inst = normalizeInstance(instance, LAYER_TPL.character, `characters.${ownerCid}`) as InstanceNode;
  return mergeAttachMounts(inst, layers, "", LAYER_TPL.character) as Record<string, unknown>;
}

/** 投影树内末端外壳的有效挂载表（容器层级路径按数字下标 / 动态键下行）。 */
function mountsAt(tree: Record<string, unknown>, dotted: string): TagChains {
  let node: unknown = tree;
  for (const seg of splitVarPath(dotted)) {
    node = (node as Record<string, unknown>)[seg];
  }
  return (node as { tags: TagChains }).tags;
}

describe("vars-tags：tags / detags / extend_tags 分层与 element.children 细粒度附加", () => {
  it("解析保留每层 tags 与 detags（不提前打平）；array/map 的 element.children 逐子字段挂载", () => {
    const node = parseVarsTags(
      {
        tags: [[{ category: "cid" }]],
        children: {
          inventory: {
            array: "*",
            tags: [["辨识"]],
            detags: ["辨识"],
            element: { children: { name: { tags: [["感光"]] } } },
          },
        },
      },
      LAYER_TPL.character,
    );
    const layers = resolveAttachLayers(node, LAYER_TPL.character, {
      categories: LAYER_CATEGORIES,
      ownerCid: "C1001",
    });
    assert.deepEqual(layers.get("")?.tags, [["C1001"]]);
    assert.deepEqual(layers.get("inventory")?.tags, [["辨识"]]);
    assert.deepEqual(layers.get("inventory")?.detags, ["辨识"]);
    assert.deepEqual(layers.get("inventory[*].name")?.tags, [["感光"]]);
    // 打平入口：单元素链 ["辨识"] 被 detags 摘空后保留空链 []（ADR 0029 #5 广播语义）
    const flat = resolveAttachTags(node, LAYER_TPL.character, { categories: LAYER_CATEGORIES, ownerCid: "C1001" });
    assert.deepEqual(flat.get("inventory[*].name"), [["C1001"], [], ["感光"]]);
  });

  it("element.children 的子键必须在模板元素结构内（拼错 = 拒装）；extend_tags.when 禁引系统全知", () => {
    assert.throws(
      () =>
        parseVarsTags(
          { children: { inventory: { array: "*", element: { children: { ghost: { tags: [] } } } } } },
          LAYER_TPL.character,
        ),
      /不存在/,
    );
    assert.throws(
      () => parseVarsTags({ extend_tags: { "系统全知": ["x"] } }, LAYER_TPL.character),
      /系统全知/,
    );
    assert.throws(
      () => parseVarsTags({ extend_tags: [{ when: ["强制全知"], add: ["x"] }] }, LAYER_TPL.character),
      /系统全知/,
    );
    assert.throws(
      () =>
        parseVarsTags(
          { children: { inventory: { array: "*", children: { name: { tags: [] } } } } },
          LAYER_TPL.character,
        ),
      /unrecognized_keys|不得带 children/,
    );
  });

  it("典范用例 1（detags 链内摘除门槛）：单元素链摘空保留 [] 广播；自身 detags 摘除合取链指定门槛", () => {
    const attach = {
      tags: [[{ category: "cid" }]],
      children: {
        inventory: {
          array: "*",
          tags: [["辨识"]],
          detags: ["辨识"],
        },
      },
    };
    const tree = mergedOf(attach, {
      inventory: [
        { name: "短袍" },
        { name: "魔晶", tags: [["感光"], ["loc_A", "辨识"]], detags: ["辨识"] },
        { name: "封缄信", tags: [["loc_A", "辨识"]] },
      ],
    });
    // 容器层 detags 摘空容器自身单元素链 ["辨识"] → 保留空链 []（ADR 0029 #5 广播语义）
    assert.deepEqual(mountsAt(tree, "inventory.0.name"), [["C1001"], []]);
    // 魔晶自身 detags 摘除合取链 ["loc_A", "辨识"] 中的 "辨识" → 放松为 ["loc_A"]
    assert.deepEqual(mountsAt(tree, "inventory.1.name"), [["C1001"], [], ["感光"], ["loc_A"]]);
    // 容器层 detags 不剥离兄弟子级后加的 ["loc_A", "辨识"]（区别于向下传播并在末端统一应用的 extend_tags）
    assert.deepEqual(mountsAt(tree, "inventory.2.name"), [["C1001"], [], ["loc_A", "辨识"]]);
    const other = { tags: new Set(["loc_A"]) };
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "inventory.0.name") }, other).status,
      "pass",
    );
    const crystal = evaluateTagFilter(
      { content: null, tags: mountsAt(tree, "inventory.1.name") },
      other,
    );
    assert.equal(crystal.status, "pass");
    assert.deepEqual(crystal.matched, ["loc_A"]);
    assert.deepEqual(crystal.unmatched, ["C1001", "感光"]);
  });

  it("extend_tags 容器继承在子级自身 tags 合并之后应用（不透明背包拦截子级自带辨识链）", () => {
    const attach = {
      children: {
        inventory: {
          array: "*",
          extend_tags: { "辨识": ["xvis"] },
        },
      },
    };
    const tree = mergedOf(attach, {
      inventory: [
        {
          name: "暗格信物",
          tags: [["C1001"], ["loc_A", "辨识"]],
        },
      ],
    });
    // 容器 extend_tags 在子级 tags 合并后统一执行：["loc_A", "辨识"] 就地扩为 ["loc_A", "辨识", "xvis"]
    assert.deepEqual(mountsAt(tree, "inventory.0.name"), [
      ["C1001"],
      ["loc_A", "辨识", "xvis"],
    ]);
    // 仅持 location+辨识 不足以看到暗格信物；需同时持 xvis 才通过
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "inventory.0.name") }, { tags: new Set(["loc_A", "辨识"]) }).status,
      "fail",
    );
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "inventory.0.name") }, { tags: new Set(["loc_A", "辨识", "xvis"]) }).status,
      "pass",
    );
  });

  it("容器 extend_tags 全渠道锁（{\"\": [\"透视\"]} / { when: [], add: [\"透视\"] }）锁定容器内广播与有标签子级，豁免系统全知且不影响兄弟", () => {
    const attach = {
      children: {
        bag: {
          extend_tags: { "": ["透视"] },
        },
        inventory: {
          array: "*",
          extend_tags: [{ when: [], add: ["解封"] }],
        },
      },
    };
    const tree = mergedOf(attach, {
      hp: 10,
      bag: { label: { value: "暗袋", tags: [] } },
      inventory: [
        { name: { value: "广播物", tags: [] } },
        { name: { value: "标记物", tags: [["loc_A", "辨识"]] } },
        { name: { value: "全知物", tags: [["系统全知"]] } },
      ],
    });
    assert.deepEqual(mountsAt(tree, "hp"), [], "容器外兄弟 hp 不受影响");
    assert.deepEqual(mountsAt(tree, "bag.label"), [["透视"]]);
    assert.deepEqual(mountsAt(tree, "inventory.0.name"), [["解封"]]);
    assert.deepEqual(mountsAt(tree, "inventory.1.name"), [["loc_A", "辨识", "解封"]]);
    assert.deepEqual(mountsAt(tree, "inventory.2.name"), [["系统全知"]]);
  });

  it("HostTagExtendRuleSchema / HostTagExtendInputSchema 校验空串路径与非空纯空白路径", () => {
    assert.equal(HostTagExtendRuleSchema.safeParse({ path: "", when: [], add: ["真视"] }).success, true);
    assert.equal(HostTagExtendRuleSchema.safeParse({ path: "items", when: "", add: ["真视"] }).success, true);
    assert.equal(HostTagExtendRuleSchema.safeParse({ path: "   ", when: [], add: ["真视"] }).success, false);
    assert.equal(HostTagExtendRuleSchema.safeParse({ path: "items", when: ["", "vis"], add: ["真视"] }).success, false);
    assert.equal(HostTagExtendRuleSchema.safeParse({ path: "items", when: [], add: [] }).success, false);
    assert.equal(
      HostTagExtendInputSchema.safeParse({ "": { "": ["真视"] }, items: [{ when: [], add: ["解封"] }] }).success,
      true,
    );
    assert.equal(HostTagExtendInputSchema.safeParse({ "  ": { vis: ["真视"] } }).success, false);
  });

  it("mergeAttachMounts 启用子集吞并合并（subsetMerge）", () => {
    const attach = {
      tags: [["vis"]],
      children: {
        bag: { tags: [["vis", "辨识"]] },
      },
    };
    const tree = mergedOf(attach, {
      bag: { label: "加密囊" },
    });
    // 父链 ["vis"] 是子链 ["vis", "辨识"] 的真子集 → 合并期被吞并，仅留更严的 ["vis", "辨识"]
    assert.deepEqual(mountsAt(tree, "bag.label"), [["vis", "辨识"]]);
  });

  it("典范用例 2（角色公开经历）：条目自带 detags[cid] 摘空 [[cid]] 为广播 []，并保留自身 [[公开常识]] 链", () => {
    const attach = { tags: [[{ category: "cid" }]] };
    const tree = mergedOf(attach, {
      background: [
        { text: "少年时救过一只白鹿", detags: ["C1001"], tags: [["公开常识"]] },
        { text: "他其实是魔王的转世" },
      ],
    });
    assert.deepEqual(mountsAt(tree, "background.0.text"), [[], ["公开常识"]], "单元素 cid 链摘空保留 [] 广播");
    assert.deepEqual(mountsAt(tree, "background.1.text"), [["C1001"]], "未公开条目仍只见自身");
    const insider = { tags: new Set(["公开常识"]) };
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "background.0.text") }, insider).status,
      "pass",
    );
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "background.1.text") }, insider).status,
      "fail",
    );
    // 自身（持 cid）读未公开条目
    const self = { tags: new Set(["C1001"]) };
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(tree, "background.1.text") }, self).status,
      "pass",
    );
  });

  it("典范用例 3（隐身与整树剥离）：detags 摘空单元素 vis 链保留 [] 广播；收紧隐身走 extend_tags", () => {
    const attach = { tags: [[{ category: "cid" }], ["vis"]] };
    const stripped = mergedOf(attach, {
      name: "解密者",
      detags: ["vis"],
      hp: 3,
      inventory: [{ name: "斗篷" }],
    });
    assert.deepEqual(mountsAt(stripped, "name"), [["C1001"], []]);
    assert.deepEqual(mountsAt(stripped, "hp"), [["C1001"], []]);
    assert.deepEqual(mountsAt(stripped, "inventory.0.name"), [["C1001"], []], "整棵树都摘除 vis 留空链");

    const hidden = mergedOf(attach, {
      name: "隐者",
      extend_tags: { vis: ["真视"] },
      hp: 3,
      inventory: [{ name: "斗篷" }],
    });
    assert.deepEqual(mountsAt(hidden, "name"), [["C1001"], ["vis", "真视"]]);
    assert.deepEqual(mountsAt(hidden, "inventory.0.name"), [["C1001"], ["vis", "真视"]]);
    const observer = { tags: new Set(["vis"]) };
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(hidden, "name") }, observer).status,
      "fail",
    );
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(hidden, "name") }, { tags: new Set(["vis", "真视"]) }).status,
      "pass",
    );
    const self = { tags: new Set(["C1001"]) };
    assert.equal(
      evaluateTagFilter({ content: null, tags: mountsAt(hidden, "name") }, self).status,
      "pass",
    );
  });

  it("容器 / 数组元素 / 字典条目 / 末端各自的隐藏槽都参与合并（系统全知不可被 detags 剥离）", () => {
    const attach = { tags: [["vis"]] };
    const tree = mergedOf(attach, {
      bag: { label: "袋", tags: [["辨识"]], detags: ["vis"] },
      skills: { fire: { note: "火焰", tags: [["魔法工艺"]] } },
      hp: { value: 1, tags: [["系统全知"]], detags: ["系统全知"] },
    });
    assert.deepEqual(mountsAt(tree, "bag.label"), [[], ["辨识"]], "容器 detags 摘空 vis 保留 [] + 自身 tags");
    assert.deepEqual(mountsAt(tree, "skills.fire.note"), [["vis"], ["魔法工艺"]]);
    assert.deepEqual(mountsAt(tree, "hp"), [["vis"], ["系统全知"]], "系统全知记号受保护不可剥离");
  });

  it("隐藏槽经 normalize 幂等保留（角色根 / 容器 / 数组元素 / 字典条目）", () => {
    const raw = {
      tags: [["公开"]],
      detags: ["vis"],
      bag: { label: "袋", tags: [["辨识"]] },
      inventory: [{ name: "剑", detags: ["cid"] }],
      skills: { fire: { note: "火焰", tags: [["魔法工艺"]] } },
    };
    const once = normalizeInstance(raw, LAYER_TPL.character, "c");
    const twice = normalizeInstance(JSON.parse(JSON.stringify(once)), LAYER_TPL.character, "c");
    assert.deepEqual(twice, once);
    assert.deepEqual((once as Record<string, unknown>)["detags"], ["vis"]);
  });

  it("投影树不保留非末端节点的隐藏槽（防遍历器把容器 tags 当业务子变量）", () => {
    const attach = { tags: [["vis"]] };
    const tree = mergedOf(attach, { bag: { label: "袋", tags: [["辨识"]] } });
    assert.equal(Object.hasOwn(tree, "tags"), false);
    const bag = tree["bag"] as Record<string, unknown>;
    assert.equal(Object.hasOwn(bag, "tags"), false);
    assert.equal(Object.hasOwn(bag, "detags"), false);
  });
});

// ---------------------------------------------------------------------------
// 对象侧正负对称：has_tag = (⋃ attachtags ∪ sys) \ (⋃ removetags)
// ---------------------------------------------------------------------------

const REMOVE_TPL_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { attach: ["skills"] }, { sys: "cid" }],
        },
      },
      skills: {
        array: {
          children: { name: "string", attachtags: "tag_object_list", removetags: "tag_object_list" },
        },
      },
    },
  },
};
const REMOVE_TPL: VarsTemplate = parseVarsTemplate(REMOVE_TPL_RAW);

function poolOf(raw: Record<string, unknown>): string[] {
  const inst = normalizeInstance(raw, REMOVE_TPL.character, "character") as InstanceNode;
  return evalTagsPool(inst, REMOVE_TPL.character);
}

describe("对象侧 TAG 池正负对称（removetags 扣除）", () => {
  const base = {
    cid: "C1001",
    attachtags: ["vis", "aud"],
    removetags: ["vis"],
    skills: [
      { name: "潜行", attachtags: ["感光"], removetags: ["感光"] },
      { name: "学识", attachtags: ["辨识"], removetags: [] },
    ],
  };

  it("根级与装备/技能子树级 removetags 同时扣除（可逆）", () => {
    assert.deepEqual(poolOf(base), ["aud", "辨识", "C1001"]);
    // 撤回根级禁用 → vis 回到池（技能级禁感光仍生效）
    const rootLifted = { ...base, removetags: [] };
    assert.deepEqual(poolOf(rootLifted), ["vis", "aud", "辨识", "C1001"]);
    const skillLifted = {
      ...base,
      skills: [
        { name: "潜行", attachtags: ["感光"], removetags: [] },
        { name: "学识", attachtags: ["辨识"], removetags: [] },
      ],
    };
    assert.deepEqual(poolOf(skillLifted), ["aud", "感光", "辨识", "C1001"]);
  });

  it("移除项不影响未命中的 TAG；sys 项照常并入且可被移除", () => {
    const removed = { ...base, removetags: ["vis", "C1001", "不存在"] };
    assert.deepEqual(poolOf(removed), ["aud", "辨识"]);
  });
});

// ---------------------------------------------------------------------------
// 内容侧隐藏挂载槽写通道（<任意路径>.tags / .detags）
// ---------------------------------------------------------------------------

const META_TPL: VarsTemplate = parseVarsTemplate({
  world: { children: { fog: "boolean", region: { children: { fog: "boolean" } } } },
  character: {
    children: {
      attachtags: "tag_object_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      hp: "number",
      bag: { children: { label: "string" } },
      inventory: { array: { children: { name: "string" } } },
      skills: { map: { children: { note: "string" } } },
    },
  },
});

function metaStores(): { stores: VarWriteStores; characters: CharactersStore; world: WorldStore } {
  const world = new WorldStore({ ...defaultWorldTimeInstance(), fog: { value: false, tags: [] }, region: { fog: { value: true, tags: [] } } });
  const tree = {
    cid: { value: "C1001", tags: [] },
    attachtags: { value: ["vis"], tags: [] },
    has_tag: { value: ["vis"], tags: [] },
    location: { name: { value: "loc", tags: [] } },
    channel: { value: null, tags: [] },
    level: { current: { value: 1, tags: [] }, upgraded: { value: 1, tags: [] } },
    bonus: { value: 0, tags: [] },
    hp: { value: 5, tags: [] },
    bag: { label: { value: "袋", tags: [] } },
    inventory: [{ name: { value: "剑", tags: [] } }],
    skills: { fire: { note: { value: "火焰", tags: [] } } },
  } as unknown as CharacterTree;
  const characters = new CharactersStore({ C1001: tree });
  return { stores: { world, characters }, characters, world };
}

function metaDeps(overrides?: Partial<VarWriteDeps>): VarWriteDeps {
  return {
    template: META_TPL,
    cidInstances: new Set(["C1001"]),
    progression: null,
    varsTags: {
      world: {},
      character: { tags: [["辨识"]] },
    },
    ...overrides,
  };
}

describe("内容侧隐藏槽写通道（.tags / .detags / .extend_tags）", () => {
  it("角色根 / 容器 / 数组元素 / 字典条目 / 末端 / world 根都支持 = / += / -=", () => {
    const { stores, characters, world } = metaStores();
    const deps = metaDeps({ varsTags: undefined });
    writeVars(stores, [{ path: "characters.C1001.tags", op: "=", value: [["感光"]] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.tags", op: "+=", value: [["辨识"]] }], "generic", deps);
    assert.deepEqual(getByPath(characters.tree("C1001"), "tags"), [["感光"], ["辨识"]]);
    // 运行期 += 不做子集吞并：追加 ["感光", "xvis"] 后原 ["感光"] 链保留
    writeVars(stores, [{ path: "characters.C1001.tags", op: "+=", value: [["感光", "xvis"]] }], "generic", deps);
    assert.deepEqual(getByPath(characters.tree("C1001"), "tags"), [["感光"], ["辨识"], ["感光", "xvis"]]);
    writeVars(stores, [{ path: "characters.C1001.tags", op: "-=", value: [["感光"], ["感光", "xvis"]] }], "generic", deps);
    assert.deepEqual(getByPath(characters.tree("C1001"), "tags"), [["辨识"]]);

    writeVars(stores, [{ path: "characters.C1001.bag.tags", op: "=", value: [["辨识"]] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.inventory.0.tags", op: "+=", value: [["感光"]] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.skills.fire.tags", op: "=", value: [["感光"]] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.hp.tags", op: "=", value: [["辨识"]] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.hp.detags", op: "=", value: ["vis"] }], "generic", deps);
    writeVars(stores, [{ path: "world.tags", op: "=", value: [["辨识"]] }], "generic", deps);
    writeVars(stores, [{ path: "world.region.tags", op: "=", value: [["感光"]] }], "generic", deps);

    const tree = characters.tree("C1001");
    assert.deepEqual(getByPath(tree, "bag.tags"), [["辨识"]]);
    assert.deepEqual(getByPath(tree, "inventory.0.tags"), [["感光"]]);
    assert.deepEqual(getByPath(tree, "skills.fire.tags"), [["感光"]]);
    assert.deepEqual(getByPath(tree, "hp.tags"), [["辨识"]]);
    assert.deepEqual(getByPath(tree, "hp.detags"), ["vis"]);
    assert.deepEqual(world.world["tags"], [["辨识"]]);
    assert.deepEqual(getByPath(world.world, "region.tags"), [["感光"]]);
  });

  it("写通道产出可回溯 VarChange（= / += / -= 逐条反向恢复）", () => {
    const { stores, characters } = metaStores();
    const deps = metaDeps();
    const first = writeVars(stores, [{ path: "characters.C1001.tags", op: "=", value: [["感光"]] }], "generic", deps);
    assert.equal(first[0]?.path, "characters.C1001.tags");
    for (const change of [...first].reverse()) characters.revertChange(change);
    assert.equal(getByPath(characters.tree("C1001"), "tags"), undefined, "新增路径的反向 = 删除");

    const second = writeVars(stores, [{ path: "characters.C1001.hp.tags", op: "=", value: [["辨识"]] }], "admin", deps);
    assert.equal(second[0]?.path, "characters.C1001.hp.tags");
    for (const change of [...second].reverse()) characters.revertChange(change);
    assert.deepEqual(getByPath(characters.tree("C1001"), "hp"), { value: 5, tags: [] }, "末端外壳恢复原表");
  });

  it("非法形状与空 TAG 名一律硬拒（所有通道）；admin 未知 CID 报错，generic 静默清洗，自由 TAG 放行", () => {
    const { stores, characters } = metaStores();
    const deps = metaDeps({ cidInstances: new Set(["C1001"]) });
    for (const channel of ["generic", "admin", "program"] as const) {
      assert.throws(
        () => writeVars(stores, [{ path: "characters.C1001.tags", op: "=", value: [[""]] }], channel, deps),
        /形状非法/,
      );
      assert.throws(
        () => writeVars(stores, [{ path: "characters.C1001.hp.detags", op: "=", value: [""] }], channel, deps),
        /形状非法/,
      );
    }
    // admin：未知 CID 严格报错
    assert.throws(
      () =>
        writeVars(
          stores,
          [{ path: "characters.C1001.tags", op: "=", value: [["C9999"]] }],
          "admin",
          deps,
        ),
      /未知角色 CID TAG "C9999"/,
    );
    // generic：静默吞掉未知 CID，保留自由 TAG 与合法项
    writeVars(
      stores,
      [{ path: "characters.C1001.bag.tags", op: "=", value: [["C9999"], ["自由TAG"], ["感光"]] }],
      "generic",
      deps,
    );
    assert.deepEqual(getByPath(characters.tree("C1001"), "bag.tags"), [["自由TAG"], ["感光"]]);

    // .extend_tags 写通道接受全渠道锁 {"": ["真视"]} 与 { when: [], add: ["解封"] }，拒绝 ["", "vis"] / add: []
    writeVars(stores, [{ path: "characters.C1001.bag.extend_tags", op: "=", value: { "": ["真视"] } }], "generic", deps);
    writeVars(stores, [{ path: "characters.C1001.bag.extend_tags", op: "+=", value: [{ when: [], add: ["解封"] }] }], "generic", deps);
    assert.deepEqual(getByPath(characters.tree("C1001"), "bag.extend_tags"), [
      { when: [], add: ["真视"] },
      { when: [], add: ["解封"] },
    ]);
    writeVars(stores, [{ path: "characters.C1001.bag.extend_tags", op: "-=", value: [{ when: [], add: ["真视"] }] }], "generic", deps);
    assert.deepEqual(getByPath(characters.tree("C1001"), "bag.extend_tags"), [{ when: [], add: ["解封"] }]);
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C1001.bag.extend_tags", op: "=", value: [{ when: ["", "vis"], add: ["真视"] }] }], "generic", deps),
      /形状非法/,
    );
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C1001.bag.extend_tags", op: "=", value: [{ when: [], add: [] }] }], "generic", deps),
      /形状非法/,
    );
  });
});
