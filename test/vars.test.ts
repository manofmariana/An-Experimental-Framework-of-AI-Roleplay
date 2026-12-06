import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseAbsPath,
  parseVarsTags,
  parseVarsTemplate,
  resolveAbsPath,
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
  type TagMount,
} from "../src/vars/tree.js";
import { buildDerivedPlan, buildRootDerivedPlan, evalDerived, evalDerivedTarget, targetsUseTimeDependencies, unionTerms } from "../src/vars/derived.js";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import { getByPath } from "../src/truth/varChanges.js";
import { writeVars, type VarWriteDeps, type VarWriteStores } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parseEffectsRegistry } from "../src/vars/effects.js";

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
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["inventory"] }] } },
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
    tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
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

  it("binds 闭包校验：未声明标识符/路径不可解析/非 number 末端", () => {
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
                s: "string",
                a: { valueType: "number", formula: { expr: "x + 1", binds: { x: "s" } } },
              },
            },
          }),
        ),
      /number 末端/,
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
                tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["hp"] }] } },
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["bag"] }] } },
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
                attachtags: "string_list",
                tags: {
                  valueType: "string_list",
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
                tags: { valueType: "string_list", formula: { op: "union", terms: [] } },
              },
            },
          }),
        ),
    );
  });

  it("union 挂在非 string_list 末端 = 拒绝", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: "string_list",
                hp: { valueType: "number", formula: { op: "union", terms: [{ attach: [] }] } },
                tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
              },
            },
          }),
        ),
      /只能挂在 string_list 末端/,
    );
  });

  it("expr 挂在非 number 末端 = 拒绝", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            world: { children: { s: { valueType: "string", formula: { expr: "1" } } } },
          }),
        ),
      /只能挂在 number 末端/,
    );
  });

  it("character 根保留名缺/错 = 拒绝", () => {
    assert.throws(
      () => parseVarsTemplate(rawTemplate({ character: { children: { hp: "number" } } })),
      /attachtags/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({
            character: {
              children: {
                attachtags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
                tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["inv"] }] } },
                inv: { children: { x: "number" } },
              },
            },
          }),
        ),
      /attachtags 为无 formula 的 string_list 末端/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          rawTemplate({ character: { children: { attachtags: "string_list", tags: "string_list" } } }),
        ),
      /tags 为 union 公式的 string_list 末端/,
    );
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
        parseVarsTags({ children: { inventory: { children: { weapon: { tags: [{ name: "x", level: 1 }] } } } } }, TPL.character),
      /整型挂载须带 array 键/,
    );
  });

  it("节点级条目扇出到全部后代末端；末端级只挂本末端", () => {
    const tags = parseVarsTags(
      {
        tags: [{ name: "暗", level: 2 }],
        children: { base: { tags: [{ name: "险", level: 3 }] } },
      },
      TPL.world,
    );
    const resolved = resolveAttachTags(tags, TPL.world, { categories: new Set() });
    // 节点级：全部末端都有 暗
    for (const p of ["location", "base", "danger"]) {
      assert.deepEqual(
        resolved.get(p)?.find((m) => m.name === "暗"),
        { name: "暗", level: 2 },
      );
    }
    // 末端级：险 只挂 base
    assert.deepEqual(resolved.get("base"), [
      { name: "暗", level: 2 },
      { name: "险", level: 3 },
    ]);
    assert.equal(resolved.get("location")?.some((m) => m.name === "险"), false);
  });

  it("数组整型挂载扇出到元素结构全部末端（路径该层以 [*] 占位，元素自身无挂载位）", () => {
    const tags = parseVarsTags(
      { children: { inventory: { children: { weapon: { tags: [{ name: "利", level: 4 }], array: "item" } } } } },
      TPL.character,
    );
    const resolved = resolveAttachTags(tags, TPL.character, { categories: new Set() });
    assert.deepEqual(resolved.get("inventory.weapon[*].name"), [{ name: "利", level: 4 }]);
    assert.deepEqual(resolved.get("inventory.weapon[*].attachtags"), [{ name: "利", level: 4 }]);
    // 数组节点与元素对象自身没有挂载位
    assert.equal(resolved.get("inventory.weapon"), undefined);
    assert.equal(resolved.get("inventory.weapon[*]"), undefined);
  });

  it("cid 类按属主分发；world 根遇 cid = 报错；未知类别 = 拒绝", () => {
    const charTags = parseVarsTags({ tags: [{ category: "cid", level: 1 }] }, TPL.character);
    const resolved = resolveAttachTags(charTags, TPL.character, {
      categories: new Set(["cid"]),
      ownerCid: "c1",
    });
    assert.deepEqual(resolved.get("hp"), [{ name: "c1", level: 1 }]);
    // 无 ownerCid = 报错
    assert.throws(
      () => resolveAttachTags(charTags, TPL.character, { categories: new Set(["cid"]) }),
      /属主 cid/,
    );
    // world 根：调用方不传 ownerCid，遇 cid 条目报错
    const worldTags = parseVarsTags({ tags: [{ category: "cid", level: 1 }] }, TPL.world);
    assert.throws(
      () => resolveAttachTags(worldTags, TPL.world, { categories: new Set(["cid"]) }),
      /属主 cid/,
    );
    // 未知类别
    const bad = parseVarsTags({ tags: [{ category: "nope", level: 1 }] }, TPL.world);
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
    const inst = normalizeInstance({ hp: { value: 3, tags: [{ name: "重伤", level: 2 }] } }, TPL.characterVars, "c");
    assert.deepEqual(inst, { hp: { value: 3, tags: [{ name: "重伤", level: 2 }] } });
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

  it("外壳 tags（内容侧挂载）level 越界 = 拒绝", () => {
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, tags: [{ name: "a", level: 0 }] } }, TPL.characterVars, "c"),
      /形状非法/,
    );
    assert.throws(
      () => normalizeInstance({ hp: { value: 1, tags: [{ name: "a", level: 8 }] } }, TPL.characterVars, "c"),
      /形状非法/,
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

  it("数组元素结构校验：错型/未声明键/元素自身挂 tags = 拒绝", () => {
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: [{ name: 1 }] } }, TPL.character, "c"),
      /类型错配（路径 "c.inventory.weapon\[0\].name"/,
    );
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: [{ ghost: 1 }] } }, TPL.character, "c"),
      /未声明的键（路径 "c.inventory.weapon\[0\].ghost"）/,
    );
    // 元素对象自身没有 tags 挂载位：stray tags 键 = 未声明
    assert.throws(
      () => normalizeInstance({ inventory: { weapon: [{ name: "x", tags: [] }] } }, TPL.character, "c"),
      /未声明的键（路径 "c.inventory.weapon\[0\].tags"）/,
    );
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
      attachtags: { value: ["自身"], tags: [{ name: "挂载", level: 2 }] },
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
    assert.deepEqual(readTerminal(CHAR_INST, TPL.character, "attachtags.tags"), [{ name: "挂载", level: 2 }]);
    assert.deepEqual(readTerminal(CHAR_INST, TPL.character, "attachtags", "tags"), [
      { name: "挂载", level: 2 },
    ]);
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
    assert.throws(() => validateTagListWrite([{ name: "a", level: 9 }]), /形状非法/);
    assert.throws(() => validateTagListWrite("x"), /形状非法/);
  });

  it("提供注册名集合时逐条命中校验", () => {
    const value: TagMount[] = [{ name: "a", level: 1 }];
    assert.deepEqual(validateTagListWrite(value, { registeredNames: new Set(["a"]) }), value);
    assert.throws(() => validateTagListWrite(value, { registeredNames: new Set(["b"]) }), /未注册 TAG 名 "a"/);
  });
});

// ---------------------------------------------------------------------------
// TAG 写值名称校验类别化（三函数同口径：注册名 ∪ 开放类别）
// ---------------------------------------------------------------------------

describe("TAG 写值校验类别化", () => {
  /** 三类别全声明（cid 实例集 = {C1001}）+ 注册名 a。 */
  const scope = {
    registeredNames: new Set(["a"]),
    categories: { cid: new Set(["C1001"]), channel: new Set<string>(), location: new Set<string>() },
  };
  /** 只声明 cid 类别（channel/location 未声明 → 任意名不放行，未知 CID 可拒）。 */
  const cidOnly = { registeredNames: new Set(["a"]), categories: { cid: new Set(["C1001"]) } };

  it("cid 类别已声明：现存角色 CID 实例名放行；未知 CID（CID 形态名）拒绝", () => {
    const mounts: TagMount[] = [{ name: "C1001", level: 2 }];
    assert.deepEqual(validateTagListWrite(mounts, scope), mounts);
    assert.deepEqual(validateTagNamesWrite(["C1001"], scope), ["C1001"]);
    // CID 形态名按 cid 类别判定：未知 CID = 手误，channel/location 放行不兜底
    assert.throws(() => validateTagListWrite([{ name: "C9999", level: 1 }], scope), /未注册 TAG 名 "C9999"/);
    assert.throws(() => validateTagNamesWrite(["C9999"], scope), /未注册 TAG 名 "C9999"/);
  });

  it("channel/location 类别已声明即放行（实例集运行期派生，不做写时校验）", () => {
    assert.deepEqual(validateTagNamesWrite(["任意频道", "任意地点"], scope), ["任意频道", "任意地点"]);
    assert.deepEqual(validateTagListWrite([{ name: "任意频道", level: 1 }], scope), [{ name: "任意频道", level: 1 }]);
  });

  it("类别未声明 = 实例名不放行（仅注册名合法）", () => {
    const noCats = { registeredNames: new Set(["a"]), categories: {} };
    assert.throws(() => validateTagNamesWrite(["C1001"], noCats), /未注册 TAG 名/);
    assert.throws(() => validateTagNamesWrite(["任意频道"], cidOnly), /未注册 TAG 名/);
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
            attachtags: "string_list",
            inv: {
              children: {
                gold: { valueType: "number", formula: { expr: "1" } },
              },
            },
            tags: {
              valueType: "string_list",
              formula: { op: "union", terms: [{ attach: ["inv"] }, { sys: "cid" }] },
            },
          },
        },
      }),
    );
    const plan = buildDerivedPlan(tpl.character);
    assert.ok(plan.order.indexOf("inv.gold") < plan.order.indexOf("tags"));
    assert.deepEqual(plan.deps["tags"], ["inv"]);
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
  it("expr 公式：binds 逐键 resolve 取 number", () => {
    const decl = terminal("danger");
    assert.equal(
      evalDerived(decl, {}, { resolve: (p) => (p === "base" ? 4 : undefined) }),
      8,
    );
    assert.throws(
      () => evalDerived(decl, {}, { resolve: () => "x" }),
      /取不到有限数值/,
    );
  });

  it("union 公式：走算子（需 scope.declRoot）", () => {
    const decl = terminal("tags", "character");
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

describe("buildRootDerivedPlan / evalDerivedTarget", () => {
  const ROOT_TPL = parseVarsTemplate({
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
    const loads = plan.filter((t) => t.path !== "tags");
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
});

describe("公式 binds 按合并后的声明根解析（系统字段 + 只读 time）", () => {
  const SCOPED_RAW = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
        origin: "number",
        max: {
          valueType: "number",
          formula: {
            expr: "o + lv + b + loc + t",
            binds: { o: "origin", lv: "level.current", b: "bonus", loc: "location.level", t: "time.h" },
          },
        },
      },
    },
  };

  it("系统字段（level.current/bonus/location.level）与 time.h 均可绑；依赖进入计划", () => {
    const tpl = parseVarsTemplate(SCOPED_RAW);
    const decl = tpl.resolve("character", "max") as TerminalDecl;
    assert.equal(decl.formula?.kind, "expr");
    if (decl.formula?.kind !== "expr") return;
    assert.deepEqual(decl.formula.binds, {
      o: { kind: "path", path: "origin" },
      lv: { kind: "path", path: "level.current" },
      b: { kind: "path", path: "bonus" },
      loc: { kind: "path", path: "location.level" },
      t: { kind: "path", path: "time.h" },
    });
    const plan = buildDerivedPlan(tpl.character);
    assert.ok(plan.deps["max"]?.includes("level.current"), "系统字段依赖不产生图边但记录在 deps");
    assert.ok(plan.deps["max"]?.includes("time.h"));
  });

  it("character 根声明与只读 time 投影同名 = 拒装", () => {
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: {
            children: {
              attachtags: "string_list",
              tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
          origin: "number",
          plain: { valueType: "number", formula: { expr: "o + 1", binds: { o: "origin" } } },
        },
      },
    });
    const plainInstance = normalizeInstance({ origin: 1 }, noTime.characterVars, "c") as InstanceNode;
    assert.equal(targetsUseTimeDependencies(buildRootDerivedPlan(noTime.character, plainInstance)), false);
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
    assert.equal(TPL.resolve("character", "time.h").kind, "terminal");
    assert.throws(() => resolve("characters.C1001.time.h"), /只读时间投影/);
    assert.throws(() => resolve("characters.C1001.time"), /只读时间投影/);
    assert.throws(() => resolve("characters[*].time.min"), /只读时间投影/);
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
    const deps: VarWriteDeps = { template: tpl, registeredNames: new Set(), categories: {}, progression: null };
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
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["resources"] }] } },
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
    tags: { value: [], tags: [] },
  } as unknown as CharacterTree;
  const characters = new CharactersStore({ C0: tree }, template.characterVars);
  const deps: VarWriteDeps = { template, registeredNames: new Set(), categories: {}, progression: null };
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
            tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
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
      { children: { resources: { tags: [{ name: "资源", level: 2 }], map: "resource" } } },
      MAP_TPL.character,
    );
    assert.ok(ok);
    const inlineOk = parseVarsTags(
      { children: { flags: { tags: [{ name: "旗", level: 1 }], map: "*" } } },
      MAP_TPL.world,
    );
    assert.ok(inlineOk);
    assert.throws(
      () => parseVarsTags({ children: { resources: { map: "other" } } }, MAP_TPL.character),
      /map "other" 与模板元素结构 "resource" 不符/,
    );
    assert.throws(
      () => parseVarsTags({ children: { resources: { tags: [{ name: "x", level: 1 }] } } }, MAP_TPL.character),
      /整型挂载须带 map 键/,
    );
    assert.throws(
      () =>
        parseVarsTags(
          { children: { resources: { children: { HP: { tags: [{ name: "x", level: 1 }] } } } } },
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
      { children: { resources: { tags: [{ name: "资源", level: 2 }], map: "resource" } } },
      MAP_TPL.character,
    );
    const resolved = resolveAttachTags(tags, MAP_TPL.character, { categories: new Set() });
    assert.deepEqual(resolved.get("resources[*].origin"), [{ name: "资源", level: 2 }]);
    assert.deepEqual(resolved.get("resources[*].max"), [{ name: "资源", level: 2 }]);
    assert.deepEqual(resolved.get("resources[*].attachtags"), [{ name: "资源", level: 2 }]);
    // 映射节点与元素对象自身没有挂载位
    assert.equal(resolved.get("resources"), undefined);
    assert.equal(resolved.get("resources[*]"), undefined);
    // 其它节点的末端不受影响
    assert.equal(resolved.get("traits[*].origin"), undefined);
  });

  it("mergeAttachMounts：带上声明根时把 [*] 条目扇入每个动态键（不动入参）", () => {
    const tags = parseVarsTags(
      { children: { resources: { tags: [{ name: "资源", level: 2 }], map: "resource" } } },
      MAP_TPL.character,
    );
    const attach = resolveAttachTags(tags, MAP_TPL.character, { categories: new Set() });
    const inst = normalizeInstance(
      { resources: { HP: { origin: 1 }, MP: { origin: 2 } }, traits: { HP: { origin: 3 } } },
      MAP_TPL.character,
      "c",
    ) as Record<string, unknown>;
    const merged = mergeAttachMounts(inst, attach, "", MAP_TPL.character) as Record<string, unknown>;
    const hpOrigin = getByPath(merged, "resources.HP.origin") as { tags: TagMount[] };
    const mpOrigin = getByPath(merged, "resources.MP.origin") as { tags: TagMount[] };
    assert.deepEqual(hpOrigin.tags, [{ name: "资源", level: 2 }]);
    assert.deepEqual(mpOrigin.tags, [{ name: "资源", level: 2 }]);
    // 封闭映射（未挂载）不被扇入
    assert.deepEqual((getByPath(merged, "traits.HP.origin") as { tags: TagMount[] }).tags, []);
    // 不物化：入参未被改写
    assert.deepEqual((getByPath(inst, "resources.HP.origin") as { tags: TagMount[] }).tags, []);
  });

  it("内联映射（*）扇出：世界根每个动态键的元素末端都拿到条目", () => {
    const tags = parseVarsTags(
      { children: { flags: { tags: [{ name: "旗", level: 1 }], map: "*" } } },
      MAP_TPL.world,
    );
    const resolved = resolveAttachTags(tags, MAP_TPL.world, { categories: new Set() });
    assert.deepEqual(resolved.get("flags[*].on"), [{ name: "旗", level: 1 }]);
    assert.deepEqual(resolved.get("flags[*].note"), [{ name: "旗", level: 1 }]);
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
    // union attach 指向映射：动态键下的 attachtags 经级联并入 tags 池
    assert.deepEqual(readTerminal(tree, MAP_TPL.character, "tags"), ["x"]);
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
          tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: ["resources"] }] } },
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
    assert.deepEqual(evalDerivedTarget(target("tags"), tpl.character, inst), ["锋利"]);
  });
});
