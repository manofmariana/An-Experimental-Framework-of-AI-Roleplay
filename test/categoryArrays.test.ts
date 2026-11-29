/**
 * 数组分类与有界数组单元测试（unit 层，纯内存零 IO；测试内自建模板与 Store）。
 * 覆盖：模板解析/注册（分类数组注册路径与容量字段、world/character 双根、元素必须有
 * string category、嵌套数组拒绝、同根重名歧义、跨根同名允许、maxItems/overflow 成对、
 * 容量取值闸、旧模板零变化、普通数组可带容量）；容量与成员不变量（normalize 超容量、
 * 普通数组恰好等于容量通过、分类成员不匹配/缺失拒绝、writeVars 整数组写入同口径）；
 * 按分类插入（缺数组/追加、reject 与 evict-oldest 两组策略、容量 1、无上限、未知分类、
 * item 形状、未知 cid、world 目标、跨根独立、非法元素不落账）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import { getByPath } from "../src/truth/varChanges.js";
import { insertByCategory } from "../src/truth/varCategory.js";
import { writeVars, type VarWriteDeps, type VarWriteStores } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { normalizeInstance } from "../src/vars/tree.js";
import { parseVarsTemplate, type VarsTemplate } from "../src/vars/template.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

/** 元素结构：name（普通 string）+ category（分类成员校验的 string 末端）。 */
const ITEM_TYPE = { children: { name: "string", category: "string" } };

/** character 根固定保留名（attachtags / tags union 池）；额外子键由调用方给。 */
function characterRoot(children: Record<string, unknown> = {}): unknown {
  return {
    children: {
      attachtags: "string_list",
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      ...children,
    },
  };
}

/** 解析一份测试模板（缺省 world = 空容器、character = 仅保留名）。 */
function parse(opts: {
  world?: unknown;
  character?: unknown;
  types?: unknown;
}): VarsTemplate {
  return parseVarsTemplate({
    world: opts.world ?? { children: {} },
    character: opts.character ?? characterRoot(),
    ...(opts.types === undefined ? {} : { types: opts.types }),
  });
}

/** 分类数组声明（元素引用 slotItem 类型）。 */
function categoryArray(extra: Record<string, unknown> = {}): unknown {
  return { array: { type: "slotItem" }, category: true, ...extra };
}

/** 普通结构化数组声明（可带容量，无 category）。 */
function plainArray(maxItems?: number, overflow?: string): unknown {
  return {
    array: { type: "slotItem" },
    ...(maxItems === undefined ? {} : { maxItems }),
    ...(overflow === undefined ? {} : { overflow }),
  };
}

/** 标准模板：world.slots（2/evict）+ character head（1/reject）、hands（2/evict）、loose（普通 2/evict）。 */
function standardTemplate(): VarsTemplate {
  return parse({
    world: { children: { slots: categoryArray({ maxItems: 2, overflow: "evict-oldest" }) } },
    character: characterRoot({
      equipments: {
        children: {
          head: categoryArray({ maxItems: 1, overflow: "reject" }),
          hands: categoryArray({ maxItems: 2, overflow: "evict-oldest" }),
          loose: plainArray(2, "evict-oldest"),
        },
      },
    }),
    types: { slotItem: ITEM_TYPE },
  });
}

function depsOf(template: VarsTemplate): VarWriteDeps {
  return { template, registeredNames: new Set<string>(), categories: {}, progression: null };
}

interface TestStores {
  world: WorldStore;
  characters: CharactersStore;
  stores: VarWriteStores;
}

/** 自建 world/character Store（C0 = 仅保留名实例；可预置数组树）。 */
function makeStores(opts: {
  world?: Record<string, unknown>;
  character?: Record<string, unknown>;
  cid?: string;
} = {}): TestStores {
  const cid = opts.cid ?? "C0";
  const world = new WorldStore(opts.world ?? {});
  const tree = {
    attachtags: { value: [], tags: [] },
    tags: { value: [], tags: [] },
    ...(opts.character ?? {}),
  } as unknown as CharacterTree;
  const characters = new CharactersStore({ [cid]: tree });
  return { world, characters, stores: { world, characters } };
}

/** 末端外壳取值（断言实例值用）。 */
function shellValue(element: unknown, key: string): unknown {
  const shell = (element as Record<string, unknown>)[key];
  return (shell as { value?: unknown } | undefined)?.value;
}

function arrayAt(root: unknown, dotted: string): unknown[] {
  const value = getByPath(root, dotted);
  assert.ok(Array.isArray(value), `路径 ${dotted} 应为数组`);
  return value;
}

function item(name: string, category: string): Record<string, unknown> {
  return { name, category };
}

/** 已落盘实例的元素外壳（预置 Store 树用；写入口 normalize 后同形）。 */
function shellItem(name: string, category: string): Record<string, unknown> {
  return {
    name: { value: name, tags: [] },
    category: { value: category, tags: [] },
  };
}

// ---------------------------------------------------------------------------
// 模板解析/注册
// ---------------------------------------------------------------------------

describe("分类数组模板解析与注册", () => {
  it("world/character 分别注册：path/decl.category/maxItems/overflow", () => {
    const template = standardTemplate();
    const head = template.categories.character.get("head");
    assert.ok(head);
    assert.equal(head.path, "equipments.head");
    assert.equal(head.decl.category, "head");
    assert.equal(head.decl.maxItems, 1);
    assert.equal(head.decl.overflow, "reject");
    const hands = template.categories.character.get("hands");
    assert.ok(hands);
    assert.equal(hands.path, "equipments.hands");
    assert.equal(hands.decl.maxItems, 2);
    assert.equal(hands.decl.overflow, "evict-oldest");
    const slots = template.categories.world.get("slots");
    assert.ok(slots);
    assert.equal(slots.path, "slots");
    assert.equal(slots.decl.category, "slots");
    assert.equal(slots.decl.maxItems, 2);
    assert.equal(slots.decl.overflow, "evict-oldest");
    assert.equal(template.categories.world.has("head"), false);
    assert.equal(template.categories.character.has("slots"), false);
  });

  it("category: true 但元素缺 category 末端（内联/类型引用）→ 拒装", () => {
    assert.throws(
      () =>
        parse({
          character: characterRoot({ bag: { array: { children: { name: "string" } }, category: true } }),
        }),
      /string 末端 "category"/,
    );
    assert.throws(
      () =>
        parse({
          character: characterRoot({ bag: categoryArray() }),
          types: { slotItem: { children: { name: "string" } } },
        }),
      /string 末端 "category"/,
    );
  });

  it("category: true 但元素 category 不是 string 末端 → 拒装", () => {
    assert.throws(
      () =>
        parse({
          character: characterRoot({ bag: { array: { children: { category: "number" } }, category: true } }),
        }),
      /string 末端 "category"/,
    );
  });

  it("分类数组嵌套在另一个数组元素内 → 拒装（路径说明）", () => {
    assert.throws(
      () =>
        parse({
          character: characterRoot({
            groups: {
              array: {
                children: { slots: { array: { type: "slotItem" }, category: true } },
              },
            },
          }),
          types: { slotItem: ITEM_TYPE },
        }),
      /分类数组不得嵌套在数组元素结构内/,
    );
    // types 内联后落在数组元素内：收集期同样拒绝
    assert.throws(
      () =>
        parse({
          character: characterRoot({ groups: { array: { type: "containerType" } } }),
          types: {
            containerType: { children: { slots: categoryArray() } },
            slotItem: ITEM_TYPE,
          },
        }),
      /分类数组不得嵌套在数组元素结构内/,
    );
  });

  it("同一根两个同名分类数组 → 拒装，消息含两个路径", () => {
    assert.throws(
      () =>
        parse({
          character: characterRoot({
            bag1: { children: { head: categoryArray() } },
            bag2: { children: { head: categoryArray() } },
          }),
          types: { slotItem: ITEM_TYPE },
        }),
      /同名歧义.*bag1\.head.*bag2\.head/,
    );
  });

  it("world 与 character 同名分类数组 → 允许，两个 map 各自命中", () => {
    const template = parse({
      world: { children: { slots: categoryArray() } },
      character: characterRoot({ slots: categoryArray() }),
      types: { slotItem: ITEM_TYPE },
    });
    assert.equal(template.categories.world.get("slots")?.path, "slots");
    assert.equal(template.categories.character.get("slots")?.path, "slots");
  });

  it("maxItems 缺 overflow / overflow 缺 maxItems → 各自拒装（消息带数组路径）", () => {
    assert.throws(
      () =>
        parse({
          character: characterRoot({
            bag: { array: { type: "slotItem" }, maxItems: 2 },
          }),
          types: { slotItem: ITEM_TYPE },
        }),
      /maxItems 与 overflow 必须同时提供.*bag/,
    );
    assert.throws(
      () =>
        parse({
          character: characterRoot({
            bag: { array: { type: "slotItem" }, overflow: "reject" },
          }),
          types: { slotItem: ITEM_TYPE },
        }),
      /maxItems 与 overflow 必须同时提供.*bag/,
    );
  });

  it("maxItems 为 0 / 负数 / 非整数 → 拒装", () => {
    for (const maxItems of [0, -1, 1.5]) {
      assert.throws(
        () =>
          parse({
            character: characterRoot({
              bag: { array: { type: "slotItem" }, maxItems, overflow: "reject" },
            }),
            types: { slotItem: ITEM_TYPE },
          }),
        `maxItems=${maxItems} 应拒装`,
      );
    }
  });

  it("无新字段的旧模板 → categories 两 map 为空，既有解析不变", () => {
    const template = parse({});
    assert.equal(template.categories.world.size, 0);
    assert.equal(template.categories.character.size, 0);
    assert.equal(template.resolve("character", "tags").kind, "terminal");
  });

  it("普通数组可带 maxItems + overflow（无 category）", () => {
    const template = parse({
      character: characterRoot({ loose: plainArray(2, "reject") }),
      types: { slotItem: ITEM_TYPE },
    });
    assert.equal(template.categories.character.size, 0);
    const loose = template.characterVars.children["loose"];
    assert.equal(loose?.kind, "array");
    if (loose?.kind !== "array") return;
    assert.equal(loose.category, undefined);
    assert.equal(loose.maxItems, 2);
    assert.equal(loose.overflow, "reject");
  });

  it("未被引用的 types 内含分类数组 → 拒装（类型只能作数组元素）", () => {
    assert.throws(
      () =>
        parse({
          types: {
            bag: { children: { slots: categoryArray() } },
            slotItem: ITEM_TYPE,
          },
        }),
      /分类数组不得嵌套在数组元素结构内/,
    );
  });
});

// ---------------------------------------------------------------------------
// 容量/成员不变量（normalize 与单一写入口）
// ---------------------------------------------------------------------------

describe("容量与分类成员不变量", () => {
  it("normalizeInstance 超过 maxItems → 抛错", () => {
    const template = standardTemplate();
    assert.throws(
      () =>
        normalizeInstance(
          { equipments: { head: [item("a", "head"), item("b", "head")] } },
          template.characterVars,
          "character",
        ),
      /超出容量 1.*character\.equipments\.head/,
    );
  });

  it("普通数组超容量 → 抛错；恰好等于容量 → 通过", () => {
    const template = standardTemplate();
    const two = { equipments: { loose: [item("a", "head"), item("b", "head")] } };
    assert.doesNotThrow(() => normalizeInstance(two, template.characterVars, "character"));
    assert.throws(
      () =>
        normalizeInstance(
          { equipments: { loose: [item("a", "head"), item("b", "head"), item("c", "head")] } },
          template.characterVars,
          "character",
        ),
      /超出容量 2/,
    );
  });

  it("分类数组成员 category 不匹配 / 缺失 → 抛错；全部匹配 → 通过", () => {
    const template = standardTemplate();
    assert.throws(
      () =>
        normalizeInstance(
          { equipments: { head: [item("a", "hands")] } },
          template.characterVars,
          "character",
        ),
      /必须等于 "head".*head\[0\]/,
    );
    assert.throws(
      () =>
        normalizeInstance(
          { equipments: { head: [{ name: "a" }] } },
          template.characterVars,
          "character",
        ),
      /必须等于 "head".*head\[0\]/,
    );
    assert.doesNotThrow(() =>
      normalizeInstance(
        { equipments: { head: [item("a", "head")] } },
        template.characterVars,
        "character",
      ),
    );
  });

  it("writeVars 整数组 = 写入超容量 / 分类不匹配 → 拒绝（经 normalize）", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { head: [shellItem("kept", "head")] } },
    });
    const deps = depsOf(template);
    assert.throws(
      () =>
        writeVars(
          stores,
          [
            {
              path: "characters.C0.equipments.head",
              op: "=",
              value: [item("a", "head"), item("b", "head")],
            },
          ],
          "program",
          deps,
        ),
      /超出容量 1/,
    );
    assert.equal(arrayAt(characters.tree("C0"), "equipments.head").length, 1);
    assert.throws(
      () =>
        writeVars(
          stores,
          [{ path: "characters.C0.equipments.head", op: "=", value: [item("a", "hands")] }],
          "program",
          deps,
        ),
      /必须等于 "head"/,
    );
    assert.deepEqual(
      arrayAt(characters.tree("C0"), "equipments.head").map((el) => shellValue(el, "name")),
      ["kept"],
    );
  });
});

// ---------------------------------------------------------------------------
// 按分类插入
// ---------------------------------------------------------------------------

describe("按分类插入", () => {
  it("空/缺数组追加：index 0、change 路径 = 绝对数组路径、数组落为新元素", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores();
    const result = insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("a", "head") }, depsOf(template));
    assert.equal(result.category, "head");
    assert.equal(result.arrayPath, "characters.C0.equipments.head");
    assert.equal(result.index, 0);
    assert.equal(result.evicted, undefined);
    assert.equal(result.changes[0]?.path, "characters.C0.equipments.head");
    const list = arrayAt(characters.tree("C0"), "equipments.head");
    assert.equal(list.length, 1);
    assert.equal(shellValue(list[0], "name"), "a");
    assert.equal(shellValue(list[0], "category"), "head");
  });

  it("已有元素追加：index = 原长度", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { hands: [shellItem("a", "hands")] } },
    });
    const result = insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("b", "hands") }, depsOf(template));
    assert.equal(result.index, 1);
    const list = arrayAt(characters.tree("C0"), "equipments.hands");
    assert.deepEqual(list.map((el) => shellValue(el, "name")), ["a", "b"]);
  });

  it("reject 满容量 → 抛错且数组不变", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { head: [shellItem("kept", "head")] } },
    });
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("new", "head") }, depsOf(template)),
      /已达容量 1.*reject/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
  });

  it("evict-oldest 满容量：淘汰原第 1 个，结果 = [原第 2..n, 新元素]", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { hands: [shellItem("a", "hands"), shellItem("b", "hands")] } },
    });
    const previous = structuredClone(arrayAt(characters.tree("C0"), "equipments.hands"));
    const result = insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("c", "hands") }, depsOf(template));
    assert.deepEqual(result.evicted, previous[0]);
    const list = arrayAt(characters.tree("C0"), "equipments.hands");
    assert.equal(list.length, 2);
    assert.deepEqual(list.map((el) => shellValue(el, "name")), ["b", "c"]);
  });

  it("maxItems: 1 + evict-oldest → 只保留新元素", () => {
    const template = parse({
      character: characterRoot({
        bag: categoryArray({ maxItems: 1, overflow: "evict-oldest" }),
      }),
      types: { slotItem: ITEM_TYPE },
    });
    const { characters, stores } = makeStores({
      character: { bag: [shellItem("old", "bag")] },
    });
    const result = insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("new", "bag") }, depsOf(template));
    assert.equal(shellValue(result.evicted, "name"), "old");
    const list = arrayAt(characters.tree("C0"), "bag");
    assert.equal(list.length, 1);
    assert.equal(shellValue(list[0], "name"), "new");
  });

  it("无 maxItems → 可无限追加（插 3 个）", () => {
    const template = parse({
      character: characterRoot({ bag: categoryArray() }),
      types: { slotItem: ITEM_TYPE },
    });
    const { characters, stores } = makeStores();
    const deps = depsOf(template);
    for (const name of ["a", "b", "c"]) {
      insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item(name, "bag") }, deps);
    }
    assert.deepEqual(
      arrayAt(characters.tree("C0"), "bag").map((el) => shellValue(el, "name")),
      ["a", "b", "c"],
    );
  });

  it("未知分类 → 抛错，消息含现有分类名", () => {
    const template = standardTemplate();
    const { stores } = makeStores();
    assert.throws(
      () => insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("a", "belt") }, depsOf(template)),
      /未知分类 "belt".*现有分类：hands, head/,
    );
  });

  it("item 缺 category / category 非 string / item 非对象 → 各自抛错", () => {
    const template = standardTemplate();
    const { stores } = makeStores();
    const deps = depsOf(template);
    assert.throws(
      () => insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: { name: "a" } }, deps),
      /非空 string category/,
    );
    assert.throws(
      () => insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: { name: "a", category: 3 } }, deps),
      /非空 string category/,
    );
    assert.throws(
      () => insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: ["a"] }, deps),
      /必须是普通对象/,
    );
  });

  it("character 目标未知 cid → 抛错", () => {
    const template = standardTemplate();
    const { stores } = makeStores();
    assert.throws(
      () => insertByCategory(stores, { target: { kind: "character", cid: "C9" }, item: item("a", "head") }, depsOf(template)),
      /未知角色 CID: C9/,
    );
  });

  it("world 目标：分类数组在 world 根，落 world.slots", () => {
    const template = standardTemplate();
    const { world, stores } = makeStores({ world: { slots: [] } });
    const result = insertByCategory(stores, { target: { kind: "world" }, item: item("a", "slots") }, depsOf(template));
    assert.equal(result.arrayPath, "world.slots");
    assert.equal(result.index, 0);
    assert.equal(result.changes[0]?.path, "world.slots");
    assert.equal(arrayAt(world.world, "slots").length, 1);
  });

  it("world 与 character 同名分类各自独立：互不影响", () => {
    const template = parse({
      world: { children: { slots: categoryArray() } },
      character: characterRoot({ slots: categoryArray() }),
      types: { slotItem: ITEM_TYPE },
    });
    const { world, characters, stores } = makeStores({ world: { slots: [] } });
    const deps = depsOf(template);
    insertByCategory(stores, { target: { kind: "character", cid: "C0" }, item: item("char", "slots") }, deps);
    assert.equal(arrayAt(world.world, "slots").length, 0);
    assert.deepEqual(
      arrayAt(characters.tree("C0"), "slots").map((el) => shellValue(el, "name")),
      ["char"],
    );
    insertByCategory(stores, { target: { kind: "world" }, item: item("world", "slots") }, deps);
    assert.deepEqual(
      arrayAt(world.world, "slots").map((el) => shellValue(el, "name")),
      ["world"],
    );
    assert.deepEqual(
      arrayAt(characters.tree("C0"), "slots").map((el) => shellValue(el, "name")),
      ["char"],
    );
  });

  it("元素结构非法（字段类型不符）→ 抛错，不落账", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { hands: [shellItem("kept", "hands")] } },
    });
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        insertByCategory(
          stores,
          { target: { kind: "character", cid: "C0" }, item: { name: 42, category: "hands" } },
          depsOf(template),
        ),
      /实例值类型错配.*期望 string/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
  });

  it("required 字段缺失 → 抛错且零落账；补齐后成功", () => {
    const template = parse({
      character: characterRoot({ bag: categoryArray() }),
      types: {
        slotItem: { children: { name: { valueType: "string", required: true }, category: "string" } },
      },
    });
    const { characters, stores } = makeStores();
    const deps = depsOf(template);
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        insertByCategory(
          stores,
          { target: { kind: "character", cid: "C0" }, item: { category: "bag" } },
          deps,
        ),
      /必须有字段缺失/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
    const result = insertByCategory(
      stores,
      { target: { kind: "character", cid: "C0" }, item: item("ok", "bag") },
      deps,
    );
    assert.equal(result.index, 0);
    assert.equal(shellValue(arrayAt(characters.tree("C0"), "bag")[0], "name"), "ok");
  });

  it("脏数据超容量 → 直接抛错（不静默淘汰多个）", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: {
        equipments: {
          hands: [shellItem("a", "hands"), shellItem("b", "hands"), shellItem("c", "hands")],
        },
      },
    });
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        insertByCategory(
          stores,
          { target: { kind: "character", cid: "C0" }, item: item("d", "hands") },
          depsOf(template),
        ),
      /当前长度 3 超出容量 2/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
  });

  it("空注册表未知分类 → 提示当前根没有注册任何分类数组", () => {
    const template = parse({});
    const { stores } = makeStores();
    assert.throws(
      () =>
        insertByCategory(
          stores,
          { target: { kind: "character", cid: "C0" }, item: item("a", "head") },
          depsOf(template),
        ),
      /当前根没有注册任何分类数组/,
    );
  });
});

// ---------------------------------------------------------------------------
// 元素/末端级写入的祖先数组预校验
// ---------------------------------------------------------------------------

describe("元素/末端写入的祖先数组预校验", () => {
  function seededHead(): Record<string, unknown> {
    return { equipments: { head: [shellItem("a", "head")] } };
  }

  it("末端级写入：分类成员改错 → 抛错且数组不变；普通字段写入成功", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({ character: seededHead() });
    const deps = depsOf(template);
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        writeVars(
          stores,
          [{ path: "characters.C0.equipments.head.0.category", op: "=", value: "hands" }],
          "generic",
          deps,
        ),
      /数组写入违反声明约束.*必须等于 "head"/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
    writeVars(
      stores,
      [{ path: "characters.C0.equipments.head.0.name", op: "=", value: "renamed" }],
      "generic",
      deps,
    );
    const list = arrayAt(characters.tree("C0"), "equipments.head");
    assert.equal(shellValue(list[0], "name"), "renamed");
    assert.equal(shellValue(list[0], "category"), "head");
  });

  it("元素级写入：换成分栏错误对象 → 抛错且不变；合法元素 → 成功", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({ character: seededHead() });
    const deps = depsOf(template);
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        writeVars(
          stores,
          [
            {
              path: "characters.C0.equipments.head.0",
              op: "=",
              value: { name: "b", category: "hands" },
            },
          ],
          "generic",
          deps,
        ),
      /数组写入违反声明约束.*必须等于 "head"/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
    writeVars(
      stores,
      [{ path: "characters.C0.equipments.head.0", op: "=", value: { name: "b", category: "head" } }],
      "generic",
      deps,
    );
    const list = arrayAt(characters.tree("C0"), "equipments.head");
    assert.equal(list.length, 1);
    assert.equal(shellValue(list[0], "name"), "b");
    assert.equal(shellValue(list[0], "category"), "head");
  });

  it("越界/稀疏写入：空洞与超容量都被拒绝且数组不变", () => {
    const template = standardTemplate();
    const { characters, stores } = makeStores({
      character: { equipments: { hands: [], head: [shellItem("a", "head")] } },
    });
    const deps = depsOf(template);
    const before = JSON.stringify(characters.tree("C0"));
    assert.throws(
      () =>
        writeVars(
          stores,
          [
            {
              path: "characters.C0.equipments.hands.1",
              op: "=",
              value: { name: "x", category: "hands" },
            },
          ],
          "generic",
          deps,
        ),
      /数组写入违反声明约束.*空洞/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
    assert.throws(
      () =>
        writeVars(
          stores,
          [
            {
              path: "characters.C0.equipments.head.1",
              op: "=",
              value: { name: "x", category: "head" },
            },
          ],
          "generic",
          deps,
        ),
      /数组写入违反声明约束.*超出容量 1/,
    );
    assert.equal(JSON.stringify(characters.tree("C0")), before);
  });
});
