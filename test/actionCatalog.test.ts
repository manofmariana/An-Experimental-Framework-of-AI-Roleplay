import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertActionCatalogConsistency,
  filterActionCatalogForReader,
  isActionVisibleTo,
  readActionCatalog,
} from "../src/truth/actionCatalog.js";
import { ActionsStore } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parseTagRegistry } from "../src/tags/registry.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionVarsTemplate,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTagRegistryRaw,
  buildVarsTemplate,
  buildWorldActionsTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// world.actions 动作目录（unit 零 IO）：结构化数组读取 / id/name/description 校验 /
// 目录 × 定义 id 集合交叉校验 / 按角色 TAG 与 condition 的可见性求值。
// ---------------------------------------------------------------------------

const TEMPLATE = buildActionVarsTemplate();
const REGISTRY = parseTagRegistry({
  ...buildTagRegistryRaw(),
  老练: { name: "老练", condition: { path: "attachtags", op: "contains", value: "vip" } },
});

function worldOf(
  entries: { id: string; tags?: { name: string; level: number }[]; group?: boolean; name?: unknown; description?: unknown }[],
  extras: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    actions: entries.map((entry) => ({
      id: { value: entry.id, tags: entry.tags ?? [] },
      name: { value: entry.name ?? entry.id, tags: [] },
      description: { value: entry.description ?? `${entry.id} 动作`, tags: [] },
      group: { value: entry.group ?? false, tags: [] },
    })),
    ...extras,
  };
}

function makeTruth(
  entries: { id: string; tags?: { name: string; level: number }[] }[],
  chars: Parameters<typeof buildManifest>[0][],
): TruthStores {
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
    actionsStore: new ActionsStore({ actions: {} }, buildActionVarsTemplate()),
  };
}

describe("readActionCatalog（目录读取与形状）", () => {
  it("读取 id/name/description 值 + id 末端 TAG 挂载（世界树顺序）", () => {
    const catalog = readActionCatalog(
      worldOf([
        { id: "attack", tags: [{ name: "vis", level: 1 }] },
        { id: "guard", name: "防御", description: "减伤" },
      ]),
      TEMPLATE,
    );
    assert.equal(catalog.present, true);
    assert.deepEqual(
      catalog.list.map((entry) => [entry.id, entry.name, entry.description, entry.tags]),
      [
        ["attack", "attack", "attack 动作", [{ name: "vis", level: 1 }]],
        ["guard", "防御", "减伤", []],
      ],
    );
    assert.equal(catalog.entries.get("guard")?.name, "防御");
  });

  it("目录键缺省 = present:false 空目录；模板未声明但实例带键 = 拒装", () => {
    const missing = readActionCatalog({}, TEMPLATE);
    assert.equal(missing.present, false);
    assert.deepEqual(missing.list, []);
    assert.throws(
      () => readActionCatalog(worldOf([{ id: "attack" }]), buildVarsTemplate()),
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
      /name 必须是非空字符串/,
    );
    assert.throws(
      () => readActionCatalog(worldOf([{ id: "attack", description: "  " }]), TEMPLATE),
      /description 必须是非空字符串/,
    );
  });
});

describe("assertActionCatalogConsistency（目录 × 定义）", () => {
  const catalogOf = (ids: string[], groupById: Record<string, boolean> = {}) =>
    readActionCatalog(worldOf(ids.map((id) => ({ id, group: groupById[id] ?? false }))), TEMPLATE);

  it("定义与目录 id 集合完全一致 → 通过；两边都空 → 通过", () => {
    assert.doesNotThrow(() =>
      assertActionCatalogConsistency(
        { attack: { target: "single" }, guard: { target: "single" } },
        catalogOf(["attack", "guard"]),
      ),
    );
    assert.doesNotThrow(() => assertActionCatalogConsistency({}, catalogOf([])));
    assert.doesNotThrow(() => assertActionCatalogConsistency({}, readActionCatalog({}, TEMPLATE)));
  });

  it("定义非空但目录缺省 → 拒装", () => {
    assert.throws(
      () => assertActionCatalogConsistency({ attack: { target: "single" } }, readActionCatalog({}, TEMPLATE)),
      /动作目录缺失/,
    );
  });

  it("目录多出 / 缺少定义 id → 拒装（多/少都拒）", () => {
    assert.throws(
      () => assertActionCatalogConsistency({ attack: { target: "single" } }, catalogOf(["attack", "guard"])),
      /目录多出 \[guard\]，缺少 \[\]/,
    );
    assert.throws(
      () =>
        assertActionCatalogConsistency(
          { attack: { target: "single" }, guard: { target: "single" } },
          catalogOf(["attack"]),
        ),
      /目录多出 \[\]，缺少 \[guard\]/,
    );
    assert.throws(
      () => assertActionCatalogConsistency({}, catalogOf(["attack"])),
      /actions\.json 为空但 world\.actions 仍有条目/,
    );
  });

  it("目录 group 与定义 target 不一致 → 拒装", () => {
    assert.throws(
      () =>
        assertActionCatalogConsistency(
          { attack: { target: "group" } },
          catalogOf(["attack"], { attack: false }),
        ),
      /attack 的目录 group=false，定义 target=group/,
    );
  });
});

describe("filterActionCatalogForReader（角色读者的 world_snapshot 目录过滤）", () => {
  it("移除不可见条目、保留其余 world 变量；无 actions 键原样返回", () => {
    const truth = makeTruth(
      [{ id: "vipAction", tags: [{ name: "vip", level: 1 }] }, { id: "open" }],
      [
        { id: "C0", name: "玩家", isPlayer: true, vars: { attachtags: ["vip"] } },
        { id: "C1001", name: "甲", vars: { attachtags: [] } },
      ],
    );
    const filtered = filterActionCatalogForReader(
      truth.world.world,
      TEMPLATE,
      truth,
      "C1001",
      REGISTRY,
    ) as { actions: { id: { value: string } }[]; time: unknown };
    assert.deepEqual(filtered.actions.map((entry) => entry.id.value), ["open"]);
    assert.ok("time" in filtered, "其余 world 变量原样保留");

    const passthrough = filterActionCatalogForReader({ time: {} }, TEMPLATE, truth, "C1001", REGISTRY);
    assert.deepEqual(passthrough, { time: {} });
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
