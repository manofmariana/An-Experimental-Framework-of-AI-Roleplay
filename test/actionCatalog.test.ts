import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isActionVisibleTo, readActionCatalog } from "../src/truth/actionCatalog.js";
import { compileWorldActions, type ActionDefinition } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parseTagRegistry } from "../src/tags/registry.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildActionVarsTemplate,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTagRegistryRaw,
  buildVarsTemplate,
  buildWorldActionsTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// world.actions 动作定义目录（unit 零 IO）：结构化数组读取 / 严格九键 /
// id 与 name 唯一 / group ↔ target 同元素一致 / 按角色 TAG 与 condition 的可见性求值。
// ---------------------------------------------------------------------------

const TEMPLATE = buildActionVarsTemplate();
const REGISTRY = parseTagRegistry({
  ...buildTagRegistryRaw(),
  老练: { name: "老练", condition: { path: "attachtags", op: "contains", value: "vip" } },
});

interface EntrySpec {
  id: string;
  name?: string;
  description?: string;
  tags?: { name: string; level: number }[];
  group?: boolean;
}

/** 最小完整定义（可覆盖 name/description/group；target 由 group 推导保持同一元素一致）。 */
function definitionOf(entry: EntrySpec): ActionDefinition {
  const group = entry.group ?? false;
  return {
    id: entry.id,
    name: entry.name ?? entry.id,
    description: entry.description ?? `${entry.id} 动作`,
    group,
    target: group ? "group" : "single",
    inputs: [],
    formulas: ["1"],
    effects: [],
    notice: `${entry.id} 通知`,
  };
}

function worldOf(entries: EntrySpec[], extras: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actions: entries.map((entry) => buildActionElement(definitionOf(entry), entry.tags ?? [])),
    ...extras,
  };
}

function makeTruth(entries: EntrySpec[], chars: Parameters<typeof buildManifest>[0][]): TruthStores {
  const template = ACTION_VARS_TEMPLATE_RAW;
  const world = new WorldStore({ ...worldOf(entries), time: defaultWorldTimeInstance() });
  const sys = new SysStore(buildSysFile({ varsTemplate: template, tagRegistry: REGISTRY }));
  const characters = CharactersStore.fromManifests(chars.map(buildManifest), 0, buildActionVarsTemplate().characterVars);
  return {
    world,
    sys,
    characters,
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom([]),
    promptsStore: buildPromptsStore(),
  };
}

describe("readActionCatalog（元素读取与形状）", () => {
  it("读取 id/name/description/group 值 + id 末端 TAG 挂载（世界树顺序）", () => {
    const catalog = readActionCatalog(
      worldOf([
        { id: "attack", tags: [{ name: "vis", level: 1 }] },
        { id: "guard", name: "防御", description: "减伤", group: true },
      ]),
      TEMPLATE,
    );
    assert.equal(catalog.present, true);
    assert.deepEqual(
      catalog.list.map((entry) => [entry.id, entry.name, entry.description, entry.group, entry.tags]),
      [
        ["attack", "attack", "attack 动作", false, [{ name: "vis", level: 1 }]],
        ["guard", "防御", "减伤", true, []],
      ],
    );
    assert.equal(catalog.entries.get("guard")?.name, "防御");
  });

  it("目录键缺省 = present:false 空目录；模板未声明但实例带键 = 拒装", () => {
    const missing = readActionCatalog({}, TEMPLATE);
    assert.equal(missing.present, false);
    assert.deepEqual(missing.list, []);
    assert.throws(
      () => readActionCatalog({ actions: worldOf([{ id: "attack" }]).actions }, buildVarsTemplate()),
      /world\.actions 目录未在变量模板中声明/,
    );
  });

  it("非数组 / 非对象元素 / id 重复 / 字段非空字符串 → 拒装", () => {
    assert.throws(() => readActionCatalog({ actions: "x" }, TEMPLATE), /world\.actions 必须是数组/);
    assert.throws(
      () => readActionCatalog({ actions: ["x"] }, TEMPLATE),
      /world\.actions\[0\] 必须是对象/,
    );
    assert.throws(
      () => readActionCatalog(worldOf([{ id: "attack" }, { id: "attack" }]), TEMPLATE),
      /world\.actions 目录 id 重复: attack/,
    );
    assert.throws(
      () => readActionCatalog(worldOf([{ id: "attack", name: "" }]), TEMPLATE),
      /name.*too small|定义形状非法/,
    );
    assert.throws(
      () => readActionCatalog(worldOf([{ id: "attack", description: "  " }]), TEMPLATE),
      /description 必须是非空字符串/,
    );
  });

  it("严格九键：多一个键 / 少一个键都拒（错误带元素定位）", () => {
    const world = worldOf([{ id: "attack" }]);
    const element = (world["actions"] as Record<string, unknown>[])[0]!;
    element["extra"] = true;
    assert.throws(() => readActionCatalog(world, TEMPLATE), /world\.actions\[0\] 的键必须恰为/);

    const missing = worldOf([{ id: "attack" }]);
    delete (missing["actions"] as Record<string, unknown>[])[0]!["notice"];
    assert.throws(() => readActionCatalog(missing, TEMPLATE), /缺少 \[notice\]/);
  });
});

describe("compileWorldActions（同元素一致性）", () => {
  it("group 与 target 不一致 → 拒装（false 单体 / true 群体）", () => {
    const world = worldOf([{ id: "attack" }]);
    const element = (world["actions"] as Record<string, unknown>[])[0]!;
    element["group"] = true; // target 仍为 single
    assert.throws(() => compileWorldActions(world, TEMPLATE), /group=true 与 target=single 不一致/);
  });

  it("name 在公共作用域内唯一 → 重名拒装（错误带两个 id）", () => {
    assert.throws(
      () => compileWorldActions(worldOf([{ id: "attack", name: "击打" }, { id: "guard", name: "击打" }]), TEMPLATE),
      /动作 name 重复: "击打".*attack.*guard/,
    );
  });

  it("编译产物按 id 给 raw 定义与编译定义；空目录 = present:true 空集", () => {
    const compiled = compileWorldActions(worldOf([{ id: "attack" }]), TEMPLATE);
    assert.equal(compiled.present, true);
    assert.deepEqual(Object.keys(compiled.definitions), ["attack"]);
    assert.equal(compiled.definitions["attack"]?.formulas[0]?.expr, "1");
    assert.deepEqual(compiled.raw["attack"], definitionOf({ id: "attack" }));

    const empty = compileWorldActions({ actions: [] }, TEMPLATE);
    assert.equal(empty.present, true);
    assert.deepEqual(empty.entries, []);
  });

  it("数组目录（buildWorldActionsTree）每项都是完整可编译定义", () => {
    const world = { ...buildWorldActionsTree(["attack", "barrage"], {}, { barrage: true }), time: defaultWorldTimeInstance() };
    const compiled = compileWorldActions(world, TEMPLATE);
    assert.deepEqual(
      compiled.entries.map((entry) => [entry.id, entry.group]),
      [
        ["attack", false],
        ["barrage", true],
      ],
    );
  });
});

describe("isActionVisibleTo（id 末端 TAG × 角色读者）", () => {
  const chars = [
    { id: "C0", name: "玩家", isPlayer: true, vars: { attachtags: ["vip"] } },
    { id: "C1001", name: "甲", vars: { attachtags: [] } },
  ];

  it("无 TAG 恒可见", () => {
    const truth = makeTruth([{ id: "attack" }], chars);
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("attack")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry, REGISTRY), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry, REGISTRY), true);
  });

  it("id 末端挂普通 TAG：读者 tags 池持有才可见", () => {
    const truth = makeTruth([{ id: "vipAction", tags: [{ name: "vip", level: 1 }] }], chars);
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("vipAction")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry, REGISTRY), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry, REGISTRY), false);
  });

  it("id 末端挂 condition TAG：按该角色变量树求真（true 可见 / false 不可见）", () => {
    const truth = makeTruth([{ id: "special", tags: [{ name: "老练", level: 1 }] }], chars);
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("special")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry, REGISTRY), true, "attachtags 含 vip → condition 成立");
    assert.equal(isActionVisibleTo(truth, "C1001", entry, REGISTRY), false, "condition 不成立 → 不可见");
  });

  it("全知权重覆盖对应等级组（权重 6 读者可见六级挂载）", () => {
    const truth = makeTruth(
      [{ id: "hidden", tags: [{ name: "秘密", level: 6 }] }],
      [
        { id: "C0", name: "玩家", isPlayer: true, omniscience: 6 },
        { id: "C1001", name: "甲" },
      ],
    );
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("hidden")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry, REGISTRY), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry, REGISTRY), false);
  });
});
