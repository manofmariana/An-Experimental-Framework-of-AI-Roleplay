import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionReaderScope,
  isActionVisibleTo,
  readActionCatalog,
  readActionScope,
} from "../src/truth/actionCatalog.js";
import { compileWorldActions, type ActionDefinition } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildActionVarsTemplate,
  buildLocationTagTruth,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildVarsTemplate,
  buildWorldTree,
  buildWorldActionsTree,
  writeMapLocation,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// world.actions 动作定义目录（unit 零 IO）：结构化数组读取 / 严格八键 /
// id 与 name 唯一 / group ↔ target 同元素一致 / 按角色 TAG 的可见性求值。
// ---------------------------------------------------------------------------

const TEMPLATE = buildActionVarsTemplate();

interface EntrySpec {
  id: string;
  name?: string;
  description?: string;
  tags?: { name: string; level: number }[];
  group?: boolean;
}

/** 最小完整定义（可覆盖 name/description/group；group = 唯一目标形态声明）。 */
function definitionOf(entry: EntrySpec): ActionDefinition {
  return {
    id: entry.id,
    name: entry.name ?? entry.id,
    description: entry.description ?? `${entry.id} 动作`,
    group: entry.group ?? false,
    inputs: [],
    stages: [{ ops: [] }],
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
  const sys = new SysStore(buildSysFile({ varsTemplate: template }));
  const characters = CharactersStore.fromManifests(chars.map(buildManifest), 0, buildActionVarsTemplate().characterVars);
  return {
    world,
    sys,
    characters,
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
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

  it("严格八键：多一个键 / 少一个键都拒（错误带元素定位）", () => {
    const world = worldOf([{ id: "attack" }]);
    const element = (world["actions"] as Record<string, unknown>[])[0]!;
    element["extra"] = true;
    assert.throws(() => readActionCatalog(world, TEMPLATE), /world\.actions\[0\] 的键必须恰为/);

    const missing = worldOf([{ id: "attack" }]);
    delete (missing["actions"] as Record<string, unknown>[])[0]!["notice"];
    assert.throws(() => readActionCatalog(missing, TEMPLATE), /缺少 \[notice\]/);
  });
});

describe("compileWorldActions（定义形状）", () => {
  it("group 是唯一目标形态声明：多出 target 键 → 拒装（严格八键）", () => {
    const world = worldOf([{ id: "attack" }]);
    const element = (world["actions"] as Record<string, unknown>[])[0]!;
    element["target"] = "single";
    assert.throws(() => compileWorldActions(world, TEMPLATE), /多出 \[target\]/);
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
    assert.equal(compiled.definitions["attack"]?.stages[0]?.ops.length, 0);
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
    assert.equal(isActionVisibleTo(truth, "C0", entry), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry), true);
  });

  it("id 末端挂自由 TAG：读者 tags 池持有才可见（无需预登记）", () => {
    const truth = makeTruth([{ id: "vipAction", tags: [{ name: "vip", level: 1 }] }], chars);
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("vipAction")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry), false);
  });

  it("叙事全知权重覆盖对应等级组（权重 6 读者可见六级挂载）", () => {
    const truth = makeTruth(
      [{ id: "hidden", tags: [{ name: "秘密", level: 6 }] }],
      [
        { id: "C0", name: "玩家", isPlayer: true, omniscience: 6 },
        { id: "C1001", name: "甲" },
      ],
    );
    const entry = readActionCatalog(truth.world.world, TEMPLATE).entries.get("hidden")!;
    assert.equal(isActionVisibleTo(truth, "C0", entry), true);
    assert.equal(isActionVisibleTo(truth, "C1001", entry), false);
  });
});

describe("actionReaderScope / readActionScope：has_tag 多级坐标区域链直接参与可见性", () => {
  const entries: EntrySpec[] = [
    { id: "academy_notice", tags: [{ name: "王立高等学校", level: 1 }] },
    { id: "core_secret", tags: [{ name: "学府核心区", level: 1 }] },
    { id: "municipal_action", tags: [{ name: "市政区", level: 1 }] },
  ];

  it("动作挂高层区域名按当前位置对读者可见：校内移动保持、离开校园后隐藏；categoryInstances.location 只收坐标区域链与地点名", () => {
    const world = { ...buildWorldTree(0), ...worldOf(entries) };
    const truth = buildLocationTagTruth({ world });
    const visibleIds = (): string[] => readActionScope(truth, "C0").list.map((entry) => entry.id);
    const scope = actionReaderScope(truth, "C0");
    for (const name of ["西北郊区与学府大道", "王立高等学校", "学府核心区", "大图书馆"]) {
      assert.ok(scope.tags.has(name), `角色有效 TAG 应含 ${name}`);
      assert.ok(scope.categoryInstances?.location?.has(name), `location 类别实例集应含 ${name}`);
    }
    for (const forbidden of ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇"]) {
      assert.equal(scope.tags.has(forbidden), false, `有效 TAG 不应含地图名/兴趣点名 ${forbidden}`);
      assert.equal(scope.categoryInstances?.location?.has(forbidden), false);
    }
    assert.deepEqual(visibleIds(), ["academy_notice", "core_secret"]);

    // 同一子图内移到奥术高地：王立高等学校动作仍可见，学府核心区动作隐藏
    writeMapLocation(truth, "C0", { mapId: "royal_academy", x: 450, y: 150, name: "奥术学院楼" });
    assert.deepEqual(visibleIds(), ["academy_notice"]);

    // 跨子图回到父图市政区：全部校内动作隐藏，市政区动作可见
    writeMapLocation(truth, "C0", { mapId: "anduria_city", x: 600, y: 250, name: "市政厅" });
    const scoped = readActionScope(truth, "C0");
    assert.deepEqual(scoped.list.map((entry) => entry.id), ["municipal_action"]);
    assert.ok(scoped.definitions.has("academy_notice"), "不可见公共定义仍在解析面（执行期可区分不可见）");
    assert.equal(
      isActionVisibleTo(truth, "C0", scoped.publicCatalog.entries.get("academy_notice")!),
      false,
    );
    assert.equal(
      isActionVisibleTo(truth, "C0", scoped.publicCatalog.entries.get("municipal_action")!),
      true,
    );
    const municipalScope = actionReaderScope(truth, "C0");
    assert.ok(municipalScope.tags.has("市政区"));
    for (const stale of [
      "王立高等学校",
      "学府核心区",
      "大图书馆",
      "王立高等学校与学府镇",
      "通往王立高等学校",
      "西北郊区与学府大道",
    ]) {
      assert.equal(municipalScope.tags.has(stale), false);
      assert.equal(municipalScope.categoryInstances?.location?.has(stale), false);
    }
    assert.ok(municipalScope.categoryInstances?.location?.has("市政区"));
    assert.ok(municipalScope.tags.has("安都瑞尔内城"));
  });

  it("缺 maps 字段 / 非完整 sys 的假真值安全回退：不抛错，按未启用地图处理", () => {
    const fake = {
      characters: {
        get: () => ({ channel: null, channel_methods: [], omniscience: 0, location: { name: "灯塔" } }),
        all: () => ({
          C0: {
            cid: "C0",
            channel: null,
            channel_methods: [],
            omniscience: 0,
            location: { name: "灯塔" },
          },
        }),
        tagNames: () => ["C0", "灯塔"],
      },
      sys: { saveData: () => ({}) },
    } as unknown as TruthStores;
    const scope = actionReaderScope(fake, "C0");
    assert.deepEqual([...scope.tags].sort(), ["C0", "灯塔"]);
    assert.deepEqual(scope.categoryInstances?.location, new Set(["灯塔"]));
    const noSys = { ...fake, sys: undefined } as unknown as TruthStores;
    assert.deepEqual([...actionReaderScope(noSys, "C0").tags].sort(), ["C0", "灯塔"]);
  });
});
