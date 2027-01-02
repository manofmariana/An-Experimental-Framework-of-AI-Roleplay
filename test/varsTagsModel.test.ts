/**
 * web/views/vars-tags-model.js 单元测试（unit 层）：
 * TAG 附加文件（vars-tags.json）编辑（世界页包级编辑；按声明树投影，无实例列）。覆盖：
 * - 视图模型：tagsTerminal/tagsContainer/tagsArray 投影、已有条目读出、
 *   数组 children 旧形态 hasLegacyChildren 标记；
 * - setNodeTags / setNodeDetags / setNodeExtendTags：沿途物化稀疏节点、嵌套路径、
 *   DNF 渠道链二维数组校验（元素为非空自由 TAG 名字符串或 {category} 开放类别引用）、
 *   detags string[] 校验、extend_tags 简写字典/规则数组规范化、模板外路径拒绝、
 *   数组/映射整型挂载（{tags, array|map} 形式，值为元素类型名/内联为 "*"）、
 *   children 旧形态拒绝整型覆盖（不丢数据）；
 * - 稀疏回剪：清空条目摘掉空节点链，有内容祖先保留；
 * - getPayload 返回编辑后的工作副本本体；
 * - 框架声明并入：character 根投影 = 框架声明与作者模板深合并（框架节点可挂附加
 *   条目，含框架容器子路径与 relations 整型挂载；系统沿途节点下的作者分叉同样可挂），
 *   world 根 = 框架 time + 作者子树。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectTagNameCandidates,
  createVarsTagsModel,
  type TagsArrayNode,
  type TagsContainerNode,
  type TagsMapNode,
  type TagsTerminalNode,
  type VarsTagsModel,
  type VarsTagsNodeView,
} from "../web/views/vars-tags-model.js";

/** 框架声明键序（= character 根投影呈现序前缀；与服务端 GET /api/framework 同形）。 */
const SYSTEM_KEYS = [
  "cid", "name", "reaction", "level", "bonus",
  "location", "initiative", "relations", "long_term_memory",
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
// 夹具：模板 + 附加文件工作副本
// ---------------------------------------------------------------------------

function makeTemplate() {
  return {
    world: {
      children: {
        hp: "number",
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
      },
    },
    types: {
      item: { children: { count: "number", note: "string" } },
    },
  };
}

function makeVarsTags() {
  return {
    world: {
      children: {
        loc: { tags: [["场景"]] },
      },
    },
    character: {},
  };
}

function modelOf(template: unknown, varsTags: unknown): VarsTagsModel {
  return createVarsTagsModel({ template, varsTags, framework: FRAMEWORK });
}

function childAt(view: { children: VarsTagsNodeView[] }, key: string): VarsTagsNodeView {
  const hit = view.children.find((n) => n.key === key);
  assert.ok(hit, `缺节点 ${key}`);
  return hit;
}

// ---------------------------------------------------------------------------
// 视图模型
// ---------------------------------------------------------------------------

describe("vars-tags-model：视图模型", () => {
  it("声明树投影：末端/容器/结构化数组；已有条目读出", () => {
    const m = modelOf(makeTemplate(), makeVarsTags());
    const view = m.buildRootView("world");
    // world 根 = 框架 time（只读注入）+ 作者子树
    assert.deepEqual(view.children.map((n) => n.key), ["time", "hp", "pool", "loc", "bag"]);

    const hp = childAt(view, "hp") as TagsTerminalNode;
    assert.equal(hp.kind, "tagsTerminal");
    assert.equal(hp.valueType, "number");
    assert.deepEqual(hp.entries, []);

    const loc = childAt(view, "loc") as TagsContainerNode;
    assert.equal(loc.kind, "tagsContainer");
    assert.deepEqual(loc.entries, [["场景"]]);
    assert.deepEqual(loc.children.map((n) => n.key), ["name", "items"]);

    const bag = childAt(view, "bag") as TagsArrayNode;
    assert.equal(bag.kind, "tagsArray");
    assert.equal(bag.elementType, "item");
    assert.equal(bag.hasLegacyChildren, false);
  });

  it("数组整型条目读出；children 旧形态标记 hasLegacyChildren 且不出条目表", () => {
    const varsTags = {
      world: {
        children: {
          bag: { tags: [["装备"]], array: "item" },
        },
      },
      character: {
        children: {
          attachtags: { tags: [[{ category: "cid" }]] },
        },
      },
    };
    const m = modelOf(makeTemplate(), varsTags);
    const bag = childAt(m.buildRootView("world"), "bag") as TagsArrayNode;
    assert.deepEqual(bag.entries, [["装备"]]);
    assert.equal(bag.hasLegacyChildren, false);

    const attachtags = childAt(m.buildRootView("character"), "attachtags") as TagsTerminalNode;
    assert.deepEqual(attachtags.entries, [[{ category: "cid" }]]);

    // children 旧形态：不展开、不出条目表、保留不丢
    const legacyVarsTags = {
      world: { children: { bag: { children: { "0": { tags: [["名剑"]] } } } } },
      character: {},
    };
    const m2 = modelOf(makeTemplate(), legacyVarsTags);
    const bag2 = childAt(m2.buildRootView("world"), "bag") as TagsArrayNode;
    assert.equal(bag2.hasLegacyChildren, true);
    assert.deepEqual(bag2.entries, []);
  });
});

// ---------------------------------------------------------------------------
// setNodeTags：物化 / 校验 / 回剪
// ---------------------------------------------------------------------------

describe("vars-tags-model：setNodeTags", () => {
  it("沿途物化稀疏节点（含嵌套路径）；视图立刻反映", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("world", "hp", [["核心"]]);
    assert.deepEqual((v.world.children as any).hp, { tags: [["核心"]] });
    m.setNodeTags("world", "loc.name", [["地名"]]);
    assert.deepEqual((v.world.children as any).loc.children.name, { tags: [["地名"]] });
    // 既有条目不被波及
    assert.deepEqual((v.world.children as any).loc.tags, [["场景"]]);

    m.setNodeTags("character", "mood", [[{ category: "cid" }]]);
    assert.deepEqual((v.character as any).children.mood, { tags: [[{ category: "cid" }]] });

    const hp = childAt(m.buildRootView("world"), "hp") as TagsTerminalNode;
    assert.deepEqual(hp.entries, [["核心"]]);
  });

  it("条目形状校验：二维渠道链数组、非空字符串或 {category} 开放类别引用", () => {
    const m = modelOf(makeTemplate(), makeVarsTags());
    assert.throws(() => m.setNodeTags("world", "hp", "x" as never), /二维渠道链数组/);
    assert.throws(() => m.setNodeTags("world", "hp", ["x"] as never), /内层链须为数组/);
    assert.throws(() => m.setNodeTags("world", "hp", [[""]]), /不能为空字符串/);
    assert.throws(() => m.setNodeTags("world", "hp", [[{ name: "x" } as never]]), /category/);
    assert.throws(() => m.setNodeTags("world", "hp", [[{ category: "bogus" } as never]]), /category/);
    assert.throws(() => m.setNodeTags("world", "hp", [[{ category: "cid", extra: 1 } as never]]), /category/);
    assert.throws(() => m.setNodeTags("world", "hp", [[123 as never]]), /形状非法/);
    // 空链（无门槛）与合取多元素链均合法
    m.setNodeTags("world", "hp", [[]]);
    assert.deepEqual(m.entriesAt("world", "hp"), [[]]);
    m.setNodeTags("world", "hp", [["aud", "vis"], ["location", { category: "cid" }]]);
    assert.deepEqual(m.entriesAt("world", "hp"), [["aud", "vis"], ["location", { category: "cid" }]]);
  });

  it("模板外路径拒绝（含穿越末端与数组）", () => {
    const m = modelOf(makeTemplate(), makeVarsTags());
    assert.throws(() => m.setNodeTags("world", "nosuch", [["x"]]), /不可解析/);
    assert.throws(() => m.setNodeTags("world", "hp.sub", [["x"]]), /不可解析/);
    assert.throws(() => m.setNodeTags("world", "bag.count", [["x"]]), /不可解析/, "数组不穿越");
  });

  it("数组整型挂载（{tags, array} 形式）；children 旧形态拒绝整型覆盖且不丢数据", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("world", "bag", [["装备"]]);
    assert.deepEqual((v.world.children as any).bag, { tags: [["装备"]], array: "item" });

    const legacyVarsTags = {
      world: { children: { bag: { children: { "0": { tags: [["名剑"]] } } } } },
      character: {},
    };
    const m2 = modelOf(makeTemplate(), legacyVarsTags);
    assert.throws(() => m2.setNodeTags("world", "bag", [["装备"]]), /旧形态/);
    // 旧形态子树原样保留
    assert.deepEqual((legacyVarsTags.world.children.bag.children as any)["0"], { tags: [["名剑"]] });
  });

  it("内联元素结构数组整型挂载 array = \"*\"", () => {
    const t = makeTemplate();
    (t.world.children as any).pack = { array: { children: { n: "number" } } };
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("world", "pack", [["随行"]]);
    assert.deepEqual((v.world.children as any).pack, { tags: [["随行"]], array: "*" });
    const pack = childAt(m.buildRootView("world"), "pack") as TagsArrayNode;
    assert.equal(pack.elementType, null);
    assert.deepEqual(pack.entries, [["随行"]]);
  });

  it("清空条目稀疏回剪：空节点链摘掉，有内容祖先保留；整型节点清空整体摘除", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("world", "loc.name", [["地名"]]);
    m.setNodeTags("world", "loc.name", []); // 清空 → name 节点摘除，loc 有 tags 保留
    assert.deepEqual(v.world.children.loc, { tags: [["场景"]] });

    m.setNodeTags("world", "loc", []); // loc 也空 → 整链回剪（空壳 children 键一并摘）
    assert.deepEqual(v.world, {});

    m.setNodeTags("world", "bag", [["装备"]]);
    m.setNodeTags("world", "bag", []); // 整型节点清空 → 节点整体摘除
    assert.deepEqual(v.world, {});
  });

  it("根节点自身条目：rootEntries 读出、setNodeTags 根路径写/清（级联到全根末端）", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    assert.deepEqual(m.buildRootView("world").rootEntries, []);

    // character 根挂 cid 类别条目（按属主分发到全角色全部末端）
    m.setNodeTags("character", "", [[{ category: "cid" }]]);
    assert.deepEqual((v.character as any).tags, [[{ category: "cid" }]]);
    assert.deepEqual(m.buildRootView("character").rootEntries, [[{ category: "cid" }]]);

    m.setNodeTags("world", "", [["全域"]]);
    assert.deepEqual((v.world as any).tags, [["全域"]]);
    assert.deepEqual(m.buildRootView("world").rootEntries, [["全域"]]);

    m.setNodeTags("world", "", []); // 清空根条目（既有子树不动）
    assert.equal(Object.hasOwn(v.world, "tags"), false);
    assert.deepEqual((v.world.children as any).loc, { tags: [["场景"]] });
  });

  it("缺根键自动补空对象；getPayload 返回工作副本本体", () => {
    const t = makeTemplate();
    const v = {};
    const m = modelOf(t, v);
    m.setNodeTags("character", "mood", [["心境"]]);
    const payload = m.getPayload();
    assert.equal(payload, v);
    assert.deepEqual((v as any).character.children.mood, { tags: [["心境"]] });
    assert.deepEqual((v as any).world, {});
  });
});

// ---------------------------------------------------------------------------
// 框架声明并入（character 根投影 = 框架声明 + 作者子树；world 根 = 框架 time + 作者子树）
// ---------------------------------------------------------------------------

describe("vars-tags-model：框架声明并入", () => {
  it("character 根投影并入框架声明（键序在前，作者子树原序随后）；world 根 = 框架 time + 作者子树", () => {
    const m = modelOf(makeTemplate(), makeVarsTags());
    const view = m.buildRootView("character");
    assert.deepEqual(view.children.map((n) => n.key), [...SYSTEM_KEYS, "attachtags", "has_tag", "mood"]);

    const name = childAt(view, "name") as TagsTerminalNode;
    assert.equal(name.kind, "tagsTerminal");
    assert.equal(name.valueType, "string");

    const location = childAt(view, "location") as TagsContainerNode;
    assert.equal(location.kind, "tagsContainer");
    assert.deepEqual(location.children.map((n) => n.key), ["name"]);

    // relations = 框架结构化数组（元素结构内联：无类型引用 → elementType null）
    const relations = childAt(view, "relations") as TagsArrayNode;
    assert.equal(relations.kind, "tagsArray");
    assert.equal(relations.elementType, null);
    assert.equal(relations.hasLegacyChildren, false);

    assert.deepEqual(m.buildRootView("world").children.map((n) => n.key), ["time", "hp", "pool", "loc", "bag"]);
  });

  it("框架节点可挂附加条目：框架末端 / 框架容器子路径 / relations 整型挂载", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("character", "name", [["核心"]]);
    assert.deepEqual((v.character as any).children.name, { tags: [["核心"]] });
    m.setNodeTags("character", "location.name", [["地名"]]);
    assert.deepEqual((v.character as any).children.location.children.name, { tags: [["地名"]] });
    m.setNodeTags("character", "relations", [[{ category: "cid" }]]);
    assert.deepEqual((v.character as any).children.relations, { tags: [[{ category: "cid" }]], array: "*" });

    // 视图读出既有条目；清空稀疏回剪不受影响
    const name = childAt(m.buildRootView("character"), "name") as TagsTerminalNode;
    assert.deepEqual(name.entries, [["核心"]]);
    m.setNodeTags("character", "location.name", []);
    assert.equal(Object.hasOwn((v.character as any).children, "location"), false);
  });

  it("系统沿途节点下的作者分叉可挂 TAG（location.region / world.time.season）", () => {
    const t = makeTemplate();
    (t.character.children as any).location = { children: { region: "string" } };
    (t.world.children as any).time = { children: { season: "string" } };
    const v: Record<string, any> = { world: {}, character: {} };
    const m = modelOf(t, v);

    m.setNodeTags("character", "location.region", [["区域"]]);
    assert.deepEqual(v.character.children.location.children.region, { tags: [["区域"]] });
    const location = childAt(m.buildRootView("character"), "location") as TagsContainerNode;
    assert.deepEqual(location.children.map((n) => n.key), ["name", "region"]);
    assert.deepEqual((location.children[1] as TagsTerminalNode).entries, [["区域"]]);

    m.setNodeTags("world", "time.season", [["夏"]]);
    assert.deepEqual(v.world.children.time.children.season, { tags: [["夏"]] });
    const time = childAt(m.buildRootView("world"), "time") as TagsContainerNode;
    assert.deepEqual(time.children.map((n) => n.key), ["y", "m", "d", "h", "min", "periods", "season"]);
    assert.deepEqual((time.children[6] as TagsTerminalNode).entries, [["夏"]]);
  });

  it("框架声明外的路径仍按模板对拍拒绝", () => {
    const m = modelOf(makeTemplate(), makeVarsTags());
    assert.throws(() => m.setNodeTags("character", "nosuch", [["x"]]), /不可解析/);
    assert.throws(() => m.setNodeTags("character", "name.sub", [["x"]]), /不可解析/);
  });

  it("removeSubtree：整棵摘除已删变量子树并回剪空祖先，无对应节点静默跳过", () => {
    const t = makeTemplate();
    const v = makeVarsTags();
    const m = modelOf(t, v);
    m.setNodeTags("character", "level.current", [["核心"]]);
    m.setNodeTags("character", "level.upgraded", [["核心2"]]);
    m.removeSubtree("character", "level");
    assert.equal(Object.hasOwn((v.character as any).children ?? {}, "level"), false);
    // 路径不存在静默无副作用
    assert.doesNotThrow(() => m.removeSubtree("character", "nonexistent.path"));
  });
});

// ---------------------------------------------------------------------------
// map（键值映射）整型挂载与变量节点改名迁移
// ---------------------------------------------------------------------------

/** 映射模板：traits = 封闭 keys 引用类型 / flags = 开放动态内联元素结构。 */
function makeMapTemplate() {
  return {
    world: {
      children: {
        hp: "number",
        loc: { children: { name: "string" } },
        traits: { map: { type: "item", keys: ["HP", "MP"] } },
        flags: { map: { children: { on: "boolean", note: "string" } } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        vitals: { map: { type: "item" } },
      },
    },
    types: { item: { children: { count: "number", note: "string" } } },
  };
}

describe("vars-tags-model：map 整型挂载", () => {
  it("map 投影：elementType / keys / 整型条目读出 / children 旧形态标记", () => {
    const varsTags = {
      world: {
        children: {
          traits: { tags: [["核心"]], map: "item" },
          flags: { tags: [["旗标"]], map: "*" },
        },
      },
      character: {},
    };
    const m = modelOf(makeMapTemplate(), varsTags);
    const view = m.buildRootView("world");
    const traits = childAt(view, "traits") as TagsMapNode;
    assert.equal(traits.kind, "tagsMap");
    assert.equal(traits.elementType, "item");
    assert.deepEqual(traits.keys, ["HP", "MP"]);
    assert.deepEqual(traits.entries, [["核心"]]);
    assert.equal(traits.hasLegacyChildren, false);

    const flags = childAt(view, "flags") as TagsMapNode;
    assert.equal(flags.elementType, null);
    assert.equal(flags.keys, null);
    assert.deepEqual(flags.entries, [["旗标"]]);

    // children 旧形态：不展开、不出条目表、保留不丢
    const legacy = {
      world: { children: { flags: { children: { HP: { tags: [["旧"]] } } } } },
      character: {},
    };
    const m2 = modelOf(makeMapTemplate(), legacy);
    const flags2 = childAt(m2.buildRootView("world"), "flags") as TagsMapNode;
    assert.equal(flags2.hasLegacyChildren, true);
    assert.deepEqual(flags2.entries, []);
  });

  it("setNodeTags：map 整型挂载 {tags, map}（内联元素为 \"*\"）；清空整体摘除并回剪", () => {
    const t = makeMapTemplate();
    const v: Record<string, any> = { world: {}, character: {} };
    const m = modelOf(t, v);
    m.setNodeTags("world", "traits", [["核心"]]);
    assert.deepEqual((v.world.children as any).traits, {
      tags: [["核心"]],
      map: "item",
    });
    m.setNodeTags("world", "flags", [["旗标"]]);
    assert.deepEqual((v.world.children as any).flags, {
      tags: [["旗标"]],
      map: "*",
    });
    m.setNodeTags("character", "vitals", [[{ category: "cid" }]]);
    assert.deepEqual((v.character as any).children.vitals, {
      tags: [[{ category: "cid" }]],
      map: "item",
    });

    // 清空：整型节点无论有无条目都整体摘除（保持文件稀疏）
    m.setNodeTags("world", "traits", []);
    m.setNodeTags("world", "flags", []);
    assert.deepEqual(v.world, {});
    assert.deepEqual(m.buildRootView("world").children.map((n) => n.key), ["time", "hp", "loc", "traits", "flags"]);
  });

  it("children 旧形态拒绝整型覆盖且不丢数据", () => {
    const legacy = {
      world: { children: { flags: { children: { HP: { tags: [["旧"]] } } } } },
      character: {},
    };
    const m = modelOf(makeMapTemplate(), legacy);
    assert.throws(
      () => m.setNodeTags("world", "flags", [["旗标"]]),
      /旧形态/,
    );
    assert.deepEqual((legacy.world.children as any).flags.children.HP, { tags: [["旧"]] });
  });

  it("map 路径不可穿越（整型挂载点，模板外子路径拒绝）", () => {
    const m = modelOf(makeMapTemplate(), makeVarsTags());
    assert.throws(() => m.setNodeTags("world", "traits.HP", [["x"]]), /不可解析/);
    assert.throws(() => m.setNodeTags("world", "flags.on", [["x"]]), /不可解析/);
  });

  it("renameSubtree：同父改键（键序保留）迁移整型节点与嵌套子树；不存在/冲突静默", () => {
    const t = makeMapTemplate();
    const v: Record<string, any> = { world: {}, character: {} };
    const m = modelOf(t, v);
    m.setNodeTags("world", "hp", [["血量"]]);
    m.setNodeTags("world", "traits", [["核心"]]);
    m.renameSubtree("world", "traits", "attrs");
    assert.deepEqual(Object.keys(v.world.children), ["hp", "attrs"], "键序原地保留");
    assert.deepEqual((v.world.children as any).attrs, { tags: [["核心"]], map: "item" });
    // 模板声明同步改名后，视图按新名读出迁移后的条目（附加文件本身只按路径存）
    (t.world.children as any).attrs = (t.world.children as any).traits;
    delete (t.world.children as any).traits;
    assert.deepEqual((childAt(m.buildRootView("world"), "attrs") as TagsMapNode).entries, [
      ["核心"],
    ]);

    // 嵌套子树改名
    m.setNodeTags("world", "loc.name", [["地名"]]);
    m.renameSubtree("world", "loc.name", "label");
    assert.deepEqual((v.world.children as any).loc.children.label, { tags: [["地名"]] });

    // 目标键已存在 = 静默跳过（不覆盖、不丢原条目）
    m.renameSubtree("world", "hp", "attrs");
    assert.deepEqual((v.world.children as any).hp, { tags: [["血量"]] });
    // 路径不存在 / 根路径 = 静默无副作用
    assert.doesNotThrow(() => m.renameSubtree("world", "nosuch", "x"));
    assert.doesNotThrow(() => m.renameSubtree("world", "", "x"));
    assert.doesNotThrow(() => m.renameSubtree("bogus", "hp", "x"));
    assert.doesNotThrow(() => m.renameSubtree("world", "hp", ""));
  });
});

// ---------------------------------------------------------------------------
// 负向移除（detags）与数组/映射元素子字段细粒度挂载（element.children）
// ---------------------------------------------------------------------------

/** 细粒度夹具：内联数组元素子字段 + 映射元素子字段 + 内联数组变量。 */
function makeElementTemplate() {
  return {
    world: {
      children: {
        skills: { array: { children: { effects: "string", note: "string", bonuses: { array: { children: { tag: "string" } } } } } },
        equipments: { children: { head: { array: { children: { name: "string", lore_note: "string" } } } } },
        stats: { map: { children: { value: "number", label: "string" } } },
      },
    },
    character: { children: { attachtags: "string_list" } },
  };
}

describe("vars-tags-model：负向移除与元素子字段", () => {
  it("setNodeDetags 与 setNodeTags 对称：物化 / 视图投影 / 稀疏回剪", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeTemplate(), v);
    m.setNodeDetags("world", "loc.name", ["vis"]);
    assert.deepEqual((v.world.children as any).loc.children.name, { detags: ["vis"] });
    const loc = childAt(m.buildRootView("world"), "loc") as TagsContainerNode;
    assert.deepEqual(loc.detags, []);
    assert.deepEqual((loc.children.find((n) => n.key === "name") as TagsTerminalNode).detags, ["vis"]);

    // 同一节点同时持有 tags 与 detags；清空 detags 后 tags 保留
    m.setNodeTags("world", "loc.name", [["地名"]]);
    m.setNodeDetags("world", "loc.name", []);
    assert.deepEqual((v.world.children as any).loc.children.name, { tags: [["地名"]] });
    assert.deepEqual(m.detagsAt("world", "loc.name"), []);

    // 清空 tags 后 detags 仍存在则不回剪；detags 也清空才整链摘除
    m.setNodeTags("world", "loc.name", []);
    m.setNodeDetags("world", "loc.name", ["aud"]);
    assert.deepEqual((v.world.children as any).loc.children.name, { detags: ["aud"] });
    m.setNodeDetags("world", "loc.name", []);
    assert.deepEqual(v.world, {});

    // 非法 detags 拒收
    assert.throws(() => m.setNodeDetags("world", "hp", "vis" as never), /字符串数组/);
    assert.throws(() => m.setNodeDetags("world", "hp", [""]), /非空字符串/);
    assert.throws(() => m.setNodeDetags("world", "hp", [{ name: "x" } as never]), /非空字符串/);
  });

  it("根节点负向条目：rootDetags 读出 / 写 / 清", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeTemplate(), v);
    assert.deepEqual(m.buildRootView("character").rootDetags, []);
    m.setNodeDetags("character", "", ["vis"]);
    assert.deepEqual((v.character as any).detags, ["vis"]);
    assert.deepEqual(m.buildRootView("character").rootDetags, ["vis"]);
    m.setNodeDetags("character", "", []);
    assert.equal(Object.hasOwn(v.character, "detags"), false);
  });

  it("setNodeExtendTags：简写字典/规则数组规范化、系统全知拒收、稀疏回剪", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeTemplate(), v);
    assert.deepEqual(m.buildRootView("character").rootExtendTags, []);
    m.setNodeExtendTags("character", "", { vis: ["b", "a", "a"] });
    assert.deepEqual((v.character as any).extend_tags, [{ when: ["vis"], add: ["a", "b"] }]);
    assert.deepEqual(m.buildRootView("character").rootExtendTags, [{ when: ["vis"], add: ["a", "b"] }]);

    m.setNodeExtendTags("world", "loc.name", [{ when: ["z", "a"], add: ["m"] }]);
    assert.deepEqual(m.extendTagsAt("world", "loc.name"), [{ when: ["a", "z"], add: ["m"] }]);

    assert.throws(() => m.setNodeExtendTags("world", "hp", { 系统全知: ["a"] }), /系统全知/);
    assert.throws(() => m.setNodeExtendTags("world", "hp", [{ when: ["强制全知"], add: ["a"] }]), /系统全知/);
    assert.throws(() => m.setNodeExtendTags("world", "hp", "bad" as never), /简写字典或规则数组/);

    // 全局锁定语法：空键字典 / when: "" / when: [] 均规范化为 { when: [], add }
    m.setNodeExtendTags("world", "hp", { "": ["真视"] });
    assert.deepEqual((v.world.children as any).hp.extend_tags, [{ when: [], add: ["真视"] }]);
    assert.deepEqual(m.extendTagsAt("world", "hp"), [{ when: [], add: ["真视"] }]);
    m.setNodeExtendTags("world", "hp", [{ when: "", add: ["真视"] }]);
    assert.deepEqual((v.world.children as any).hp.extend_tags, [{ when: [], add: ["真视"] }]);
    m.setNodeExtendTags("world", "hp", [{ when: [], add: ["真视"] }]);
    assert.deepEqual((v.world.children as any).hp.extend_tags, [{ when: [], add: ["真视"] }]);

    // 仍拒绝非空 when 数组含空串或空 add
    assert.throws(() => m.setNodeExtendTags("world", "hp", [{ when: ["", "vis"], add: ["真视"] }]), /非空字符串/);
    assert.throws(() => m.setNodeExtendTags("world", "hp", [{ when: [""], add: ["真视"] }]), /非空字符串/);
    assert.throws(() => m.setNodeExtendTags("world", "hp", { "": [] }), /非空字符串数组/);
    assert.throws(() => m.setNodeExtendTags("world", "hp", [{ when: [], add: [] }]), /非空字符串数组/);

    // 原始字典/规则对象读取时 "" 归一为 []，候选收集跳过空串 ""
    const rawLock = {
      world: {
        children: {
          hp: { extend_tags: { "": ["真视"] } },
          pool: { extend_tags: [{ when: "", add: ["透视"] }] },
        },
      },
      character: {},
    };
    const mRaw = modelOf(makeTemplate(), rawLock);
    assert.deepEqual(mRaw.extendTagsAt("world", "hp"), [{ when: [], add: ["真视"] }]);
    assert.deepEqual(mRaw.extendTagsAt("world", "pool"), [{ when: [], add: ["透视"] }]);
    const candidates = collectTagNameCandidates({ systemTags: ["aud", ""] }, rawLock);
    assert.equal(candidates.includes(""), false);
    assert.deepEqual(candidates, ["aud", "真视", "透视"]);

    m.setNodeExtendTags("world", "hp", []);
    m.setNodeExtendTags("world", "loc.name", []);
    assert.deepEqual(v.world, {}, "清空 extend_tags 后整链回剪");
    m.setNodeExtendTags("character", "", []);
    assert.equal(Object.hasOwn(v.character, "extend_tags"), false);
  });

  it("内联数组元素子字段挂载：稀疏物化 element.children，删空自动回剪", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeElementTemplate(), v);
    m.setNodeTags("world", "skills[*].effects", [["aud"]]);
    assert.deepEqual((v.world.children as any).skills, {
      array: "*",
      element: { children: { effects: { tags: [["aud"]] } } },
    });

    const skills = childAt(m.buildRootView("world"), "skills") as TagsArrayNode;
    assert.equal(skills.kind, "tagsArray");
    assert.deepEqual(skills.children.map((n) => [n.key, n.path]), [
      ["effects", "skills[*].effects"],
      ["note", "skills[*].note"],
      ["bonuses", "skills[*].bonuses"],
    ]);
    assert.deepEqual((skills.children[0] as TagsTerminalNode).entries, [["aud"]]);

    // 元素子字段 detags 与 tags 可并存；仅清空一侧不删节点
    m.setNodeDetags("world", "skills[*].effects", ["vis"]);
    assert.deepEqual((v.world.children as any).skills.element.children.effects, {
      tags: [["aud"]],
      detags: ["vis"],
    });
    m.setNodeTags("world", "skills[*].effects", []);
    assert.deepEqual((v.world.children as any).skills.element.children.effects, {
      detags: ["vis"],
    });
    m.setNodeDetags("world", "skills[*].effects", []);
    assert.deepEqual(v.world, {}, "元素子字段清空后整链回剪");
  });

  it("整型挂载与 element.children 并存互不覆盖", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeElementTemplate(), v);
    m.setNodeTags("world", "skills", [["随行"]]);
    m.setNodeTags("world", "skills[*].note", [["nam"]]);
    assert.deepEqual((v.world.children as any).skills, {
      tags: [["随行"]],
      array: "*",
      element: { children: { note: { tags: [["nam"]] } } },
    });
    // 清空整型条目：array 标记与 element 子树都保留（数组节点恒带整型标记）
    m.setNodeTags("world", "skills", []);
    assert.deepEqual((v.world.children as any).skills, {
      array: "*",
      element: { children: { note: { tags: [["nam"]] } } },
    });
  });

  it("容器内数组与映射的元素子字段路径均可挂载", () => {
    const v: any = { world: {}, character: {} };
    const m = modelOf(makeElementTemplate(), v);
    // 容器 equipments → 数组 head → 元素字段 lore_note
    m.setNodeDetags("world", "equipments.head[*].lore_note", ["vis"]);
    assert.deepEqual((v.world.children as any).equipments, {
      children: { head: { array: "*", element: { children: { lore_note: { detags: ["vis"] } } } } },
    });
    m.setNodeTags("world", "equipments.head[*].name", [["魔法工艺"]]);
    const equipments = childAt(m.buildRootView("world"), "equipments") as TagsContainerNode;
    const head = equipments.children.find((n) => n.key === "head") as TagsArrayNode;
    assert.deepEqual(head.children.map((n) => n.key), ["name", "lore_note"]);
    // 映射 stats → `[*]` 条目字段
    m.setNodeTags("world", "stats[*].label", [["标识"]]);
    assert.deepEqual((v.world.children as any).stats, {
      map: "*",
      element: { children: { label: { tags: [["标识"]] } } },
    });
    // 嵌套数组：元素内数组同样物化整型标记
    m.setNodeTags("world", "skills[*].bonuses[*].tag", [["嵌套"]]);
    assert.deepEqual((v.world.children as any).skills.element.children.bonuses, {
      array: "*",
      element: { children: { tag: { tags: [["嵌套"]] } } },
    });

    // 元素层本身不挂载
    assert.throws(() => m.setNodeTags("world", "equipments.head[*]", [["x"]]), /不可解析/);
    assert.throws(() => m.setNodeTags("world", "stats[*]", [["x"]]), /不可解析/);
  });
});
