import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DicePort } from "../src/ports.js";
import {
  executeActionMarker,
  executeGmActionCall,
  type ActionRuntime,
} from "../src/application/actionEffects.js";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import { buildActorInjectionProjection } from "../src/application/actorProjection.js";
import { parseSys } from "../src/truth/sysStore.js";
import { readActionScope, resolveActionSelectorCandidates } from "../src/truth/actionCatalog.js";
import {
  compileActionElements,
  type ActionDefinition,
} from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import type { VarChange } from "../src/truth/varChanges.js";
import {
  bindCascade,
  varWriteDepsOf,
  type VarWriteDeps,
  type VarWriteStores,
} from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { DecisionPackageSchema } from "../src/types.js";
import {
  buildActionElement,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTagRegistryRaw,
  buildWorldTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// 动作多阶段管线（application 层，纯内存真相）：
// 严格键拒绝 / 多阶段独立检定 / 状态施加与移除 / copy 与 remove /
// TAG 过滤选择器 / 行动槽与目标开关 / trigger_gm 与 notice 幂等 / GM 动作调用。
// ---------------------------------------------------------------------------

const TEMPLATE_RAW = {
  world: {
    children: {
      actions: { array: { type: "action" } },
      global: "number",
      pool: { array: { children: { id: "string", name: "string", power: "number" } } },
    },
  },
  character: {
    children: {
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
          ],
        },
      },
      stats: {
        children: {
          HP: {
            children: {
              current: {
                valueType: "number",
                routing: [
                  {
                    mode: "intercept",
                    direction: "decrease",
                    target: "ward",
                    threshold: 0,
                  },
                ],
              },
              max: "number",
            },
          },
          MP: { children: { current: "number", max: "number" } },
          ATKP: { children: { current: "number" } },
          DEFP: { children: { current: "number" } },
        },
      },
      ward: "number",
      items: {
        array: {
          children: {
            id: "string",
            name: "string",
            power: "number",
            category: "string",
          },
        },
      },
      beliefs: { map: { children: { id: "string", name: "string", power: "number" } } },
      belt: {
        array: { children: { id: "string", name: "string", power: "number", category: "string" } },
        maxItems: 2,
        overflow: "force-oldest",
      },
      links: { array: { children: { id: "string", name: "string", power: "number", category: "string" } } },
      slots: {
        array: { children: { id: "string", name: "string", power: "number", category: "string" } },
        category: true,
      },
      actions: { array: { type: "action" } },
    },
  },
  types: {
    action: {
      children: {
        id: "string",
        name: "string",
        description: "string",
        group: "boolean",
        inputs: { array: { children: { name: "string", path: "string" } } },
        notice: "string",
      },
    },
  },
};

const TAG_REGISTRY = {
  ...buildTagRegistryRaw(),
  可见: { name: "可见", description: "选择器 TAG" },
  秘密: { name: "秘密", description: "选择器 TAG" },
  标记: { name: "标记", description: "状态 TAG" },
  火: { name: "火", description: "状态免疫 TAG" },
};

function action(id: string, overrides: Record<string, unknown> = {}): ActionDefinition {
  return {
    id,
    name: id,
    description: `${id} 动作`,
    group: false,
    inputs: [],
    stages: [{ ops: [] }],
    notice: `{actor} 使用了 ${id}`,
    ...overrides,
  } as unknown as ActionDefinition;
}

function diceOf(values: readonly number[]): DicePort {
  const queue = [...values];
  return () => {
    return queue.shift() ?? 10;
  };
}

const DEFAULT_DICE: DicePort = () => 10;

interface TruthOptions {
  actions: ActionDefinition[];
  characters: Array<{ id: string; name?: string; isPlayer?: boolean; vars?: Record<string, unknown> }>;
  global?: number;
  pool?: unknown[];
}

function makeTruth(options: TruthOptions): { truth: TruthStores; deps: VarWriteDeps } {
  const templateRaw = TEMPLATE_RAW;
  const parsed = parseVarsTemplate(templateRaw);
  const worldTree = buildWorldTree();
  worldTree["actions"] = options.actions.map((definition) => buildActionElement(definition));
  worldTree["global"] = { value: options.global ?? 0, tags: [] };
  if (options.pool !== undefined) worldTree["pool"] = options.pool;
  const world = new WorldStore(worldTree);
  const sys = new SysStore(
    buildSysFile({ varsTemplate: templateRaw, tagRegistry: TAG_REGISTRY }),
  );
  const manifests = options.characters.map((spec) =>
    buildManifest({
      id: spec.id,
      name: spec.name ?? spec.id,
      isPlayer: spec.isPlayer === true,
      timer: 0,
      vars: { attachtags: ["可见", "火"], ...(spec.vars ?? {}) },
    }),
  );
  const characters = CharactersStore.fromManifests(manifests, 0, parsed.characterVars);
  const truth: TruthStores = {
    world,
    sys,
    characters,
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
  };
  const deps = varWriteDepsOf(parseSys(sys.saveData()), new Set(Object.keys(characters.all())));
  bindCascade({ world, characters }, deps);
  return { truth, deps };
}

function runtimeOf(truth: TruthStores, actor: string, deps: VarWriteDeps): ActionRuntime {
  const parsed = parseSys(truth.sys.saveData());
  const scope = readActionScope(truth, actor, parsed);
  return {
    definitions: scope.definitions,
    catalog: scope.publicCatalog,
    privateNames: scope.privateNames,
    registry: parsed.tagRegistry,
    deps,
  };
}

function runAction(
  truth: TruthStores,
  deps: VarWriteDeps,
  actor: string,
  actionName: string,
  targetIds: string[] = [],
  rollDice: DicePort = DEFAULT_DICE,
  selections?: Record<string, string>,
) {
  return executeActionMarker(truth, {
    actor,
    marker: {
      type: "action",
      action: actionName,
      targetIds,
      ...(selections !== undefined ? { selections } : {}),
    },
    runtime: runtimeOf(truth, actor, deps),
    rollDice,
  });
}

function treeValue(tree: unknown, dotted: string): unknown {
  let node = tree;
  for (const segment of dotted.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node === "object" && node !== null && !Array.isArray(node)) {
    const record = node as Record<string, unknown>;
    if (Object.keys(record).every((key) => ["value", "tags", "detags", "formula"].includes(key)) && Object.hasOwn(record, "value")) {
      return record["value"];
    }
  }
  return node;
}

function hpOf(truth: TruthStores, cid: string): number {
  return treeValue(truth.characters.tree(cid), "stats.HP.current") as number;
}

function mpOf(truth: TruthStores, cid: string): number {
  return treeValue(truth.characters.tree(cid), "stats.MP.current") as number;
}

function statusesOf(truth: TruthStores, cid: string): unknown[] {
  const raw = truth.characters.tree(cid)["statuses"];
  return Array.isArray(raw) ? raw : [];
}

function revertAll(stores: VarWriteStores, changes: readonly VarChange[]): void {
  for (const change of [...changes].reverse()) {
    if (change.path.startsWith("world.")) stores.world!.revertChange(change);
    else if (change.path.startsWith("characters.")) stores.characters!.revertChange(change);
  }
}

const BASE_CHAR_VARS = (opts: { hp?: number; mp?: number; items?: unknown[]; beliefs?: unknown } = {}) => ({
  stats: {
    HP: { current: opts.hp ?? 20, max: opts.hp ?? 20 },
    MP: { current: opts.mp ?? 20, max: opts.mp ?? 20 },
    ATKP: { current: 10 },
    DEFP: { current: 2 },
  },
  ward: 0,
  items: opts.items ?? [],
  beliefs: opts.beliefs ?? {},
});

// ---------------------------------------------------------------------------
// 1. 严格拒绝旧动作键
// ---------------------------------------------------------------------------

describe("动作契约：旧键 effects / 顶层 formulas 严格拒绝", () => {
  it("compileActionElements 对旧键给出明确拒绝（元素数组入口）", () => {
    const template = parseVarsTemplate(TEMPLATE_RAW);
    const base = {
      id: "legacy",
      name: "旧动作",
      description: "带旧键",
      group: false,
      inputs: [],
      stages: [{ ops: [] }],
      notice: "通知",
    };
    assert.throws(
      () => compileActionElements([{ ...base, effects: [] }], template),
      /不支持的动作键 \[effects\]/,
    );
    assert.throws(
      () => compileActionElements([{ ...base, formulas: ["1"] }], template),
      /不支持的动作键 \[formulas\]/,
    );
    assert.throws(
      () => compileActionElements([{ ...base, effects: [], formulas: ["1"] }], template),
      /不支持的动作键 \[effects, formulas\]/,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. 多阶段独立检定
// ---------------------------------------------------------------------------

describe("多阶段独立检定管线", () => {
  const PIPELINE = action("pipeline_attack", {
    name: "连段打击",
    inputs: [
      { name: "atk", path: "characters.{actor}.stats.ATKP.current" },
      { name: "def", path: "characters.{target}.stats.DEFP.current" },
    ],
    stages: [
      {
        id: "cost",
        scope: "once",
        vars: [{ name: "cost", expr: "3" }],
        ops: [
          {
            kind: "set",
            path: "characters.{actor}.stats.MP.current",
            op: "-=",
            expr: "cost",
          },
        ],
      },
      {
        id: "hit",
        scope: "per_target",
        gate: "atk + 1d6 >= def + 10",
        ops: [],
        on_fail: { stop: true },
      },
      {
        id: "damage",
        scope: "per_target",
        vars: [{ name: "dmg", expr: "atk - def" }],
        ops: [
          {
            kind: "set",
            path: "characters.{target}.stats.HP.current",
            op: "-=",
            expr: "dmg",
          },
        ],
      },
      {
        id: "status",
        scope: "per_target",
        gate: "1d20 >= 15",
        ops: [
          {
            kind: "apply_status",
            target: "{target}",
            status: { id: "stun", name: "眩晕" },
          },
        ],
        on_fail: { stop: false, notice: "{target} 抵抗了眩晕" },
      },
    ],
  });

  function setup(): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [PIPELINE],
      characters: [
        { id: "C0", name: "玩家", isPlayer: true, vars: { ...BASE_CHAR_VARS({ mp: 20 }) } },
        {
          id: "C1001",
          name: "甲",
          vars: {
            ...BASE_CHAR_VARS({ hp: 20 }),
            stats: {
              HP: { current: 20, max: 20 },
              MP: { current: 20, max: 20 },
              ATKP: { current: 10 },
              DEFP: { current: 2 },
            },
            ward: 10,
          },
        },
      ],
      global: 0,
    });
  }

  it("命中通过：扣耗 → 伤害经数值路由 → 未命中状态检定只跳过状态且不回滚伤害", () => {
    const { truth, deps } = setup();
    const result = runAction(truth, deps, "C0", "连段打击", ["C1001"], diceOf([6, 1]));
    assert.equal(mpOf(truth, "C0"), 17, "阶段 1 once 扣耗只落一次");
    assert.equal(hpOf(truth, "C1001"), 20, "伤害经 HP.current 的 intercept 路由");
    assert.equal(treeValue(truth.characters.tree("C1001"), "ward"), 2, "ward 10 - (10-2)=2");
    assert.equal(statusesOf(truth, "C1001").length, 0, "阶段 4 独立检定失败跳过状态");
    assert.deepEqual(result.stageNotices, ["甲 抵抗了眩晕"]);
    assert.equal(truth.characters.get("C0").action_used, true);
  });

  it("命中检定失败（stop: true）→ 后续阶段全部中止，已扣耗保留", () => {
    const { truth, deps } = setup();
    const result = runAction(truth, deps, "C0", "连段打击", ["C1001"], diceOf([1]));
    assert.equal(mpOf(truth, "C0"), 17, "阶段 1 已落账");
    assert.equal(hpOf(truth, "C1001"), 20, "阶段 2 失败中止阶段 3 伤害");
    assert.equal(treeValue(truth.characters.tree("C1001"), "ward"), 10);
    assert.equal(statusesOf(truth, "C1001").length, 0);
    assert.deepEqual(result.stageNotices, []);
  });

  it("命中检定通过 + 附加检定通过 → 状态施加", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "连段打击", ["C1001"], diceOf([6, 20]));
    assert.equal(statusesOf(truth, "C1001").length, 1);
    assert.equal(treeValue(truth.characters.tree("C1001"), "ward"), 2);
  });
});

// ---------------------------------------------------------------------------
// 3. apply_status / remove_status
// ---------------------------------------------------------------------------

describe("apply_status（免疫 TAG + 豁免检定）与 remove_status 可逆", () => {
  const IMMUNE_SAVE_ACTION = action("burn_target", {
    name: "点燃",
    group: false,
    consumes_action_slot: false,
    stages: [
      {
        scope: "per_target",
        ops: [
          {
            kind: "apply_status",
            target: "{target}",
            status: {
              id: "burn",
              name: "灼烧",
              immune_tags: ["火"],
              apply_save: { formula: "1", dc: 10, on_pass: "negate" },
              tags: [{ name: "标记", level: 1 }],
            },
          },
        ],
      },
    ],
  });
  const SAVED_ACTION = action("save_target", {
    name: "必定豁免",
    consumes_action_slot: false,
    stages: [
      {
        scope: "per_target",
        ops: [
          {
            kind: "apply_status",
            target: "{target}",
            status: {
              id: "burn2",
              name: "灼烧二",
              apply_save: { formula: "10", dc: 10, on_pass: "negate" },
            },
          },
        ],
      },
    ],
  });
  const REMOVE_BY_ID = action("cure_burn", {
    name: "解除灼烧",
    consumes_action_slot: false,
    stages: [
      {
        scope: "per_target",
        ops: [{ kind: "remove_status", target: "{target}", status_id: "burn" }],
      },
    ],
  });
  const REMOVE_BY_TAG = action("cleanse_tag", {
    name: "净化标记",
    consumes_action_slot: false,
    stages: [
      {
        scope: "per_target",
        ops: [{ kind: "remove_status", target: "{target}", tag: "标记" }],
      },
    ],
  });

  function setup(): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [IMMUNE_SAVE_ACTION, SAVED_ACTION, REMOVE_BY_ID, REMOVE_BY_TAG],
      characters: [
        { id: "C0", name: "玩家", isPlayer: true, vars: BASE_CHAR_VARS() },
        {
          id: "C1001",
          name: "甲",
          vars: { ...BASE_CHAR_VARS({ hp: 20 }), attachtags: ["火"], removetags: [] },
        },
        {
          id: "C1002",
          name: "乙",
          vars: { ...BASE_CHAR_VARS({ hp: 20 }), attachtags: [], removetags: [] },
        },
      ],
    });
  }

  it("免疫 TAG 命中 → 不施加；豁免失败 → 施加；豁免通过 → 不施加", () => {
    const { truth, deps } = setup();
    // C1001 持火 TAG：免疫
    runAction(truth, deps, "C0", "点燃", ["C1001"]);
    assert.equal(statusesOf(truth, "C1001").length, 0, "immune_tags 命中");
    // C1002 无火 TAG：豁免失败（1 < 10）→ 施加
    const result = runAction(truth, deps, "C0", "点燃", ["C1002"]);
    assert.equal(statusesOf(truth, "C1002").length, 1, "豁免失败施加状态");
    assert.ok(result.changes.some((change) => change.path === "characters.C1002.statuses"));
    // 另一角色上必定豁免（10 >= 10 negate）→ 不施加
    const fresh = setup();
    runAction(fresh.truth, fresh.deps, "C0", "必定豁免", ["C1002"]);
    assert.equal(statusesOf(fresh.truth, "C1002").length, 0, "豁免通过 negate");
  });

  it("remove_status 按 id / tag 移除，回溯精确可逆", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "点燃", ["C1002"]);
    assert.equal(statusesOf(truth, "C1002").length, 1);
    const beforeTree = JSON.stringify(truth.characters.tree("C1002"));
    const result = runAction(truth, deps, "C0", "解除灼烧", ["C1002"]);
    assert.equal(statusesOf(truth, "C1002").length, 0);
    revertAll(truth, result.changes);
    assert.equal(JSON.stringify(truth.characters.tree("C1002")), beforeTree, "移除回溯恢复到逐字节一致");

    // 再次施加后按 tag 移除
    const { truth: t2, deps: d2 } = setup();
    runAction(t2, d2, "C0", "点燃", ["C1002"]);
    assert.equal(statusesOf(t2, "C1002").length, 1);
    runAction(t2, d2, "C0", "净化标记", ["C1002"]);
    assert.equal(statusesOf(t2, "C1002").length, 0, "按状态条目携带的 TAG 移除");
  });
});

// ---------------------------------------------------------------------------
// 4. copy / remove
// ---------------------------------------------------------------------------

describe("结构化元素 copy（TAG 剥离/保留、as_ref、force-oldest、分类数组）与 remove", () => {
  const COPY_ACTION = action("copy_items", {
    name: "搬运物品",
    consumes_action_slot: false,
    requires_target: false,
    stages: [
      {
        ops: [
          {
            kind: "copy",
            from: "characters.{actor}.items[id=sword]",
            to: "characters.{actor}.belt",
          },
          {
            kind: "copy",
            from: "characters.{actor}.items[id=sword]",
            to: "characters.{actor}.belt",
            preserve_tags: true,
          },
          {
            kind: "copy",
            from: "characters.{actor}.items[id=sword]",
            to: "characters.{actor}.belt",
            overflow: "force-oldest",
          },
          {
            kind: "copy",
            from: "characters.{actor}.items[id=sword]",
            to: "characters.{actor}.links",
            as_ref: true,
          },
          {
            kind: "copy",
            from: "characters.{actor}.items[id=sword]",
            to: "category",
            target: "{actor}",
          },
        ],
      },
    ],
  });
  const REMOVE_ACTION = action("drop_item", {
    name: "丢弃物品",
    consumes_action_slot: false,
    requires_target: false,
    stages: [
      {
        ops: [
          { kind: "remove", target: "characters.{actor}.items[id=sword]" },
          { kind: "remove", target: "characters.{actor}.beliefs.sun" },
        ],
      },
    ],
  });

  function setup(): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [COPY_ACTION, REMOVE_ACTION],
      characters: [
        {
          id: "C0",
          name: "玩家",
          isPlayer: true,
          vars: {
            ...BASE_CHAR_VARS(),
            items: [
              {
                id: { value: "sword", tags: [{ name: "秘密", level: 1 }] },
                name: "铁剑",
                power: 5,
                category: "slots",
                tags: [{ name: "秘密", level: 1 }],
                detags: [{ name: "可见", level: 1 }],
              },
            ],
            beliefs: {
              sun: { id: "sun", name: "太阳", power: 3 },
            },
          },
        },
        { id: "C1001", name: "甲", vars: BASE_CHAR_VARS() },
      ],
    });
  }

  it("默认剥离源实例级 TAG；preserve_tags 保留；force-oldest 滑动数组；as_ref 构造稳定引用；分类数组委托插入", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "搬运物品");
    const tree = truth.characters.tree("C0") as Record<string, unknown>;
    const belt = tree["belt"] as unknown[];
    assert.equal(belt.length, 2, "belt 容量 2，第三次追加淘汰最旧");
    const first = belt[0] as Record<string, unknown>;
    assert.equal(treeValue(first, "id"), "sword");
    assert.ok(Array.isArray(first["tags"]) && (first["tags"] as unknown[]).length > 0, "保留源实例 TAG 的条目留在首位");
    assert.deepEqual(first["tags"], [{ name: "秘密", level: 1 }]);
    const second = belt[1] as Record<string, unknown>;
    assert.equal(treeValue(second, "id"), "sword");
    assert.equal(second["tags"], undefined, "默认剥离容器实例 TAG");
    assert.equal(second["detags"], undefined, "默认剥离 detags");

    const links = tree["links"] as unknown[];
    assert.equal(links.length, 1);
    assert.equal((links[0] as Record<string, unknown>)["ref"], "items[id=sword]", "as_ref 写入稳定引用路径");
    assert.equal(Object.hasOwn(links[0] as Record<string, unknown>, "id"), false);

    const slots = tree["slots"] as unknown[];
    assert.equal(slots.length, 1, "分类数组按 item.category 插入 slots");
    const slot = slots[0] as Record<string, unknown>;
    assert.equal(treeValue(slot, "id"), "sword");
    assert.equal(treeValue(slot, "category"), "slots");
    assert.equal(slot["tags"], undefined, "分类插入同样默认剥离源 TAG");
  });

  it("remove 移除数组元素（[id=...]）与字典键", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "丢弃物品");
    const tree = truth.characters.tree("C0") as Record<string, unknown>;
    assert.deepEqual(tree["items"], [], "数组元素已移除");
    assert.equal(Object.hasOwn(tree["beliefs"] as Record<string, unknown>, "sun"), false, "字典键已移除");
  });
});

// ---------------------------------------------------------------------------
// 5. TAG 过滤选择器
// ---------------------------------------------------------------------------

describe("TAG 过滤数据条目选择器", () => {
  const PICK = action("pick_item", {
    name: "选取物品",
    requires_target: false,
    consumes_action_slot: false,
    selectors: [
      {
        name: "item",
        source: "characters.{actor}.items",
        filter: "self.power >= 3",
        required: true,
        label_path: "name",
      },
    ],
    stages: [
      {
        ops: [
          {
            kind: "set",
            path: "world.global",
            op: "=",
            expr: "selected.item.power",
          },
        ],
      },
    ],
  });

  function setup(): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [PICK],
      global: 0,
      characters: [
        {
          id: "C0",
          name: "玩家",
          isPlayer: true,
          vars: {
            ...BASE_CHAR_VARS(),
            attachtags: ["可见"],
            items: [
              {
                id: { value: "sword", tags: [{ name: "可见", level: 1 }] },
                name: "铁剑",
                power: 5,
                category: "slots",
              },
              {
                id: { value: "secret", tags: [{ name: "秘密", level: 1 }] },
                name: "密器",
                power: 5,
                category: "slots",
              },
              {
                id: { value: "dormant", tags: [{ name: "可见", level: 1 }] },
                name: "休眠器",
                power: 5,
                category: "slots",
                active_when: "owner.stats.ATKP.current >= 99",
              },
              {
                id: { value: "weak", tags: [{ name: "可见", level: 1 }] },
                name: "轻物",
                power: 1,
                category: "slots",
              },
            ],
          },
        },
        { id: "C1001", name: "甲", vars: BASE_CHAR_VARS() },
      ],
    });
  }

  it("候选只含 TAG/active_when/filter 全通过的条目；actionProjection 与执行期同源", () => {
    const { truth } = setup();
    const parsed = parseSys(truth.sys.saveData());
    const scope = readActionScope(truth, "C0", parsed);
    const compiled = scope.definitions.get("选取物品")!;
    const candidates = resolveActionSelectorCandidates(truth, parsed, "C0", compiled)["item"] ?? [];
    assert.deepEqual(
      candidates.map((candidate) => [candidate.key, candidate.label]),
      [["sword", "铁剑"]],
    );
    const projection = buildActorInjectionProjection(truth, parsed, "C0");
    assert.deepEqual(projection.actions.selectorCandidates["选取物品"]?.["item"], [
      { key: "sword", label: "铁剑" },
    ]);
  });

  it("选择合法候选成功；选不可见 / 休眠 / 被 filter 拒绝 / 缺失 required → 侧硬拒", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "选取物品", [], DEFAULT_DICE, { item: "sword" });
    assert.equal(treeValue(truth.world.world, "global"), 5);

    for (const key of ["secret", "dormant", "weak"]) {
      const fresh = setup();
      assert.throws(
        () => runAction(fresh.truth, fresh.deps, "C0", "选取物品", [], DEFAULT_DICE, { item: key }),
        /不在当前可见候选中/,
        `选择 ${key} 应被拒绝`,
      );
      assert.equal(treeValue(fresh.truth.world.world, "global"), 0, "拒绝零副作用");
    }
    const fresh = setup();
    assert.throws(
      () => runAction(fresh.truth, fresh.deps, "C0", "选取物品", [], DEFAULT_DICE),
      /必须选择一项/,
    );
  });
});

// ---------------------------------------------------------------------------
// 6. consumes_action_slot / requires_target
// ---------------------------------------------------------------------------

describe("consumes_action_slot: false 与 requires_target: false", () => {
  const FREE = action("free_step", {
    name: "自由行动",
    consumes_action_slot: false,
    requires_target: false,
    stages: [
      {
        ops: [{ kind: "set", path: "world.global", op: "+=", expr: "1" }],
      },
    ],
  });
  const SLOT = action("slot_action", {
    name: "耗槽行动",
    requires_target: false,
    stages: [{ ops: [{ kind: "set", path: "world.global", op: "+=", expr: "1" }] }],
  });

  function setup(): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [FREE, SLOT],
      global: 0,
      characters: [
        { id: "C0", name: "玩家", isPlayer: true, vars: BASE_CHAR_VARS() },
        { id: "C1001", name: "甲", vars: BASE_CHAR_VARS() },
      ],
    });
  }

  it("action_used = true 后不耗槽动作仍可执行；targetIds [] 合法；带目标被拒", () => {
    const { truth, deps } = setup();
    truth.characters.setVars("C0", { action_used: true });
    runAction(truth, deps, "C0", "自由行动");
    runAction(truth, deps, "C0", "自由行动");
    assert.equal(treeValue(truth.world.world, "global"), 2);
    assert.equal(truth.characters.get("C0").action_used, true, "不置位 action_used");

    assert.throws(
      () => runAction(truth, deps, "C0", "自由行动", ["C1001"]),
      /不接受目标/,
    );
  });

  it("缺省 consumes_action_slot = true：使用后再次使用被拒并置位 action_used", () => {
    const { truth, deps } = setup();
    runAction(truth, deps, "C0", "耗槽行动");
    assert.equal(truth.characters.get("C0").action_used, true);
    assert.throws(() => runAction(truth, deps, "C0", "耗槽行动"), /本回合已使用过动作/);
    const marker = DecisionPackageSchema.parse({
      markers: [{ type: "action", action: "自由行动" }],
    });
    const actionMarker = marker.markers?.[0];
    assert.equal(actionMarker?.type, "action");
    if (actionMarker?.type === "action") assert.deepEqual(actionMarker.targetIds, [], "标记缺省 targetIds = []");
  });
});

// ---------------------------------------------------------------------------
// 7. trigger_gm + notice 幂等
// ---------------------------------------------------------------------------

describe("trigger_gm 条件门控与 notice idempotent_key 幂等", () => {
  const ALERT = action("alert", {
    name: "警报",
    consumes_action_slot: false,
    requires_target: false,
    stages: [
      {
        gate: "world.global >= 1",
        ops: [
          { kind: "trigger_gm" },
          { kind: "notice", text: "警报 {actor}：${world.global}", idempotent_key: "alert" },
          { kind: "notice", text: "重复警报", idempotent_key: "alert" },
        ],
      },
    ],
  });

  function setup(global: number): { truth: TruthStores; deps: VarWriteDeps } {
    return makeTruth({
      actions: [ALERT],
      global,
      characters: [{ id: "C0", name: "玩家", isPlayer: true, vars: BASE_CHAR_VARS() }],
    });
  }

  it("条件门控：gate 未通过不触发 GM，通过则置 triggeredGm", () => {
    const off = setup(0);
    const resultOff = runAction(off.truth, off.deps, "C0", "警报");
    assert.equal(resultOff.triggeredGm, false);
    assert.deepEqual(resultOff.stageNotices, []);

    const on = setup(2);
    const resultOn = runAction(on.truth, on.deps, "C0", "警报");
    assert.equal(resultOn.triggeredGm, true);
    assert.deepEqual(resultOn.stageNotices, ["警报 玩家：2"], "同次执行同键只发一次且完成插值");
    assert.deepEqual(resultOn.noticeKeys, ["alert"]);
  });

  it("行动者 workingset 已有通知键时不再重复写入", () => {
    const { truth, deps } = setup(1);
    const first = runAction(truth, deps, "C0", "警报");
    assert.deepEqual(first.stageNotices, ["警报 玩家：1"]);
    assert.deepEqual(first.noticeKeys, ["alert"]);
    truth.characters.appendWorkingSetItem(
      "C0",
      buildWorkingSetItemNode({
        stepSeq: 1,
        actorCid: "C0",
        visibility: "B",
        locationName: "loc",
        channel: null,
        channelMethods: [],
        actionNotice: first.stageNotices.join("\n"),
        actionNoticeKeys: first.noticeKeys ?? [],
      }),
    );
    const second = runAction(truth, deps, "C0", "警报");
    assert.equal(second.triggeredGm, true, "trigger_gm 每次触发不受通知幂等影响");
    assert.deepEqual(second.stageNotices, [], "已有通知键 → 跳过重复通知");
    assert.equal(second.noticeKeys, undefined);
  });
});

// ---------------------------------------------------------------------------
// 8. GM 裁决包 actions 直接调用确定性动作
// ---------------------------------------------------------------------------

describe("GM 裁决包 actions 直接调用确定性动作", () => {
  const HIT = action("gm_strike", {
    name: "裁决打击",
    inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP.current" }],
    stages: [
      {
        scope: "per_target",
        vars: [{ name: "dmg", expr: "atk" }],
        ops: [
          {
            kind: "set",
            path: "characters.{target}.stats.HP.current",
            op: "-=",
            expr: "dmg",
          },
        ],
      },
    ],
    notice: "{actor} 打击了 {target}",
  });

  function setup(actorActionUsed: boolean): { truth: TruthStores; deps: VarWriteDeps } {
    const made = makeTruth({
      actions: [HIT],
      characters: [
        { id: "C0", name: "玩家", isPlayer: true, vars: BASE_CHAR_VARS({ hp: 100 }) },
        { id: "C1001", name: "甲", vars: BASE_CHAR_VARS({ hp: 20 }) },
      ],
    });
    if (actorActionUsed) made.truth.characters.setVars("C0", { action_used: true });
    return made;
  }

  it("planGmAdjudication 在 deltas 之后结算 pkg.actions：可执行且不检查/不置位 action_used", () => {
    for (const actionUsed of [false, true]) {
      const { truth } = setup(actionUsed);
      const pkg = {
        events: [],
        narrativity: "skip" as const,
        deltas: [],
        actions: [{ actor: "C0", action: "裁决打击", targetIds: ["C1001"] }],
        durations: [],
      };
      const effects = planGmAdjudication(truth, {
        seq: 1,
        pkg,
        roundCids: ["C0"],
        allocateEventId: () => "E1",
        rollDice: DEFAULT_DICE,
      });
      assert.equal(hpOf(truth, "C1001"), 10, "动作伤害落账（20 - atk10）");
      assert.equal(
        truth.characters.get("C0").action_used,
        actionUsed,
        "GM 动作调用不检查也不置位 action_used",
      );
      assert.ok(effects.changes.some((change) => change.path === "characters.C1001.stats.HP.current"));
    }
  });

  it("executeGmActionCall 跳过行动槽、归一化 @CID 并屏蔽 trigger_gm 递归（阶段操作其余照常）", () => {
    const { truth, deps } = setup(true);
    const result = executeGmActionCall(
      truth,
      { actor: "@C0", action: "裁决打击", targetIds: ["@C1001"] },
      deps,
      DEFAULT_DICE,
    );
    assert.equal(hpOf(truth, "C1001"), 10);
    assert.equal(result.triggeredGm, false);
    assert.equal(truth.characters.get("C0").action_used, true, "existing action_used 保留");
  });
});
