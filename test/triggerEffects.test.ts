import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { evaluateTriggers, MAX_TRIGGER_PASSES } from "../src/application/triggerEffects.js";
import type { TriggerEffectSpec } from "../src/vars/triggers.js";
import type { TruthStores } from "../src/truth/stores.js";
import {
  buildCharacterState,
  buildTagRegistryRaw,
  buildTruthStores,
  buildWorldTree,
  TEST_VARS_TEMPLATE_RAW,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const sh = (value: unknown) => ({ value, tags: [] as never[] });

const TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      left: { array: { children: { name: "string", count: "number" } } },
      right: { array: { children: { name: "string", count: "number" } } },
      items: { array: { children: { name: "string", count: "number" } } },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      hp: "number",
      inventory: { array: { children: { name: "string", count: "number" } } },
      has_abilities: "ability_list",
      attachabilities: "ability_list",
      removeabilities: "ability_list",
    },
  },
  types: TEST_VARS_TEMPLATE_RAW.types,
};

const TAG_REGISTRY_RAW = {
  ...buildTagRegistryRaw(),
  常识: { name: "常识", description: "测试用对象侧 TAG" },
  诅咒: { name: "诅咒", description: "测试用内容侧 TAG" },
  "林雾：常识": { name: "林雾：常识", description: "模板展开后的 TAG" },
};

interface TruthOptions {
  attachtags?: string[];
  hasTag?: string[];
  withC1?: boolean;
  c1Alive?: boolean;
}

function makeTruth(triggers: unknown[], options?: TruthOptions): TruthStores {
  const world = buildWorldTree();
  world["hp"] = sh(10);
  world["A"] = sh(0);
  world["left"] = [
    { name: sh("药草"), count: sh(2) },
    { name: sh("铁剑"), count: sh(1) },
  ];
  world["right"] = [{ name: sh("药草"), count: sh(5) }];
  world["items"] = [];
  world["region"] = { fog: sh(false), harbor: { fog: sh(false) } };

  const vars = (hp: number, attachtags: string[], hasTag: string[]) => ({
    attachtags: sh(attachtags),
    removetags: sh([]),
    has_tag: sh(hasTag),
    hp: sh(hp),
    inventory: [
      { name: sh("药草"), count: sh(3) },
      { name: sh("铁剑"), count: sh(1) },
    ],
    has_abilities: sh([]),
    attachabilities: sh([]),
    removeabilities: sh([]),
  });
  const characters: Record<string, ReturnType<typeof buildCharacterState>> = {
    C0: buildCharacterState({
      cid: "C0",
      name: "林雾",
      isPlayer: true,
      vars: vars(20, options?.attachtags ?? [], options?.hasTag ?? []),
    }),
  };
  if (options?.withC1 === true) {
    characters["C1"] = buildCharacterState({
      cid: "C1",
      name: "乙",
      isPlayer: false,
      alive: options.c1Alive === false ? false : true,
      vars: vars(20, [], []),
    });
  }
  return buildTruthStores({
    world,
    characters,
    sysStructs: {
      varsTemplate: TEMPLATE_RAW,
      tagRegistry: TAG_REGISTRY_RAW,
      triggers,
    },
  });
}

function trigger(
  id: string,
  branches: Array<{ id?: string; conditions: string[] }>,
  effects: TriggerEffectSpec[],
  bindings?: Array<{ var: string; source: string }>,
) {
  return {
    id,
    name: id,
    ...(bindings !== undefined ? { bindings } : {}),
    branches,
    effects,
  };
}

function worldValue(truth: TruthStores, key: string): unknown {
  const node = (truth.world.world as Record<string, unknown>)[key] as
    | { value?: unknown }
    | undefined;
  return node?.value;
}

function charField(truth: TruthStores, cid: string, field: string): unknown {
  const node = (truth.characters.tree(cid) as Record<string, unknown>)[field] as
    | { value?: unknown }
    | undefined;
  return node?.value;
}

function activeKeys(truth: TruthStores, prefix: string): string[] {
  return Object.keys(truth.sys.triggerActive)
    .filter((key) => key.startsWith(prefix))
    .sort();
}

describe("evaluateTriggers：边沿检测与 while_true 生命周期", () => {
  it("上升沿执行一次、持续为真不重复、下降沿自动撤回并清理激活键", () => {
    const truth = makeTruth([
      trigger(
        "t_rise",
        [{ id: "b1", conditions: ["world.hp == 10"] }],
        [
          { type: "set_var", path: "world.A", value: 5, lifecycle: "while_true" },
          { type: "ui_event", event: "rise", payload: { hp: "${world.hp}" } },
        ],
      ),
    ]);
    const first = evaluateTriggers(truth);
    assert.equal(worldValue(truth, "A"), 5);
    assert.ok(first.changes.some((change) => change.path === "world.A"));
    assert.deepEqual(activeKeys(truth, "t_rise::"), ["t_rise::"]);
    const riseEvents = first.uiEvents.filter((event) => event.triggerId === "t_rise");
    assert.equal(riseEvents.length, 1);
    assert.equal(riseEvents[0]?.event, "rise");
    assert.deepEqual(riseEvents[0]?.payload, { hp: "10" });
    const stored = truth.sys.triggerActive["t_rise::"] as {
      withdrawals: Array<{ kind: string; path?: string; before?: unknown }>;
    };
    assert.equal(stored.withdrawals.length, 1);
    assert.equal(stored.withdrawals[0]?.kind, "set_var");
    assert.equal(stored.withdrawals[0]?.path, "world.A");
    assert.equal(stored.withdrawals[0]?.before, 0);

    // 持续为真：不重复触发一次性副作用（不重复推送 ui_event）且无新 VarChange
    const second = evaluateTriggers(truth);
    assert.equal(second.changes.length, 0);
    assert.equal(second.uiEvents.filter((event) => event.triggerId === "t_rise").length, 0);
    assert.equal(worldValue(truth, "A"), 5);

    // 下降沿：撤回 while_true 标量并删除激活键
    truth.world.writeRaw("hp", sh(11));
    const third = evaluateTriggers(truth);
    assert.equal(worldValue(truth, "A"), 0);
    assert.deepEqual(activeKeys(truth, "t_rise::"), []);
    assert.ok(third.changes.some((change) => change.path === "world.A"));
  });

  it("set_var 同值赋值为幂等静默（无 VarChange）", () => {
    const truth = makeTruth([
      trigger(
        "t_same",
        [{ conditions: ["world.hp == 10"] }],
        [{ type: "set_var", path: "world.A", value: 0 }],
      ),
    ]);
    const result = evaluateTriggers(truth);
    assert.equal(result.changes.some((change) => change.path === "world.A"), false);
    assert.deepEqual(activeKeys(truth, "t_same::"), ["t_same::"]);
  });

  it("多分支 DNF：任一分支为真即匹配；自定义分支追加到内置只读 Trigger 同样生效", () => {
    const truth = makeTruth([
      trigger(
        "t_dnf",
        [
          { id: "b1", conditions: ["world.hp == 999"] },
          { id: "b2", conditions: ["world.hp == 10", "world.A == 0"] },
        ],
        [{ type: "ui_event", event: "dnf" }],
      ),
    ]);
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((event) => event.triggerId === "t_dnf").length, 1);
  });

  it("绑定 Trigger：按绑定元组独立边沿；动态路径 set_var 与 while_true 逐元组撤回", () => {
    const truth = makeTruth(
      [
        trigger(
          "t_bind",
          [{ conditions: ["c.alive == true"] }],
          [{ type: "set_var", path: "characters.${c.cid}.hp", value: 50, lifecycle: "while_true" }],
          [{ var: "c", source: "characters[*]" }],
        ),
      ],
      { withC1: true },
    );
    evaluateTriggers(truth);
    assert.equal(charField(truth, "C0", "hp"), 50);
    assert.equal(charField(truth, "C1", "hp"), 50);
    assert.deepEqual(activeKeys(truth, "t_bind::"), ["t_bind::c=C0", "t_bind::c=C1"]);

    truth.characters.setVars("C1", { alive: false });
    evaluateTriggers(truth);
    assert.equal(charField(truth, "C0", "hp"), 50);
    assert.equal(charField(truth, "C1", "hp"), 20);
    assert.deepEqual(activeKeys(truth, "t_bind::"), ["t_bind::c=C0"]);
  });
});

describe("evaluateTriggers：各类效果", () => {
  it("object_tag：% 主值模板展开 + while_true 下降沿撤回对象侧 TAG", () => {
    const truth = makeTruth([
      trigger(
        "t_tag",
        [{ conditions: ["world.hp == 10"] }],
        [
          {
            type: "object_tag",
            op: "add",
            target: "characters.C0",
            tag: "%：常识",
            lifecycle: "while_true",
          },
        ],
      ),
    ]);
    evaluateTriggers(truth);
    assert.ok((charField(truth, "C0", "attachtags") as string[]).includes("林雾：常识"));
    assert.ok((charField(truth, "C0", "has_tag") as string[]).includes("林雾：常识"));

    truth.world.writeRaw("hp", sh(11));
    evaluateTriggers(truth);
    assert.equal((charField(truth, "C0", "attachtags") as string[]).includes("林雾：常识"), false);
    assert.equal((charField(truth, "C0", "has_tag") as string[]).includes("林雾：常识"), false);
  });

  it("object_tag remove / replace 操作对象侧池", () => {
    const removed = makeTruth(
      [
        trigger(
          "t_remove_tag",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "object_tag", op: "remove", target: "characters.C0", tag: "诅咒" }],
        ),
      ],
      { attachtags: ["诅咒", "常识"], hasTag: ["诅咒", "常识"] },
    );
    evaluateTriggers(removed);
    assert.deepEqual(charField(removed, "C0", "attachtags"), ["常识"]);
    assert.deepEqual(charField(removed, "C0", "removetags"), ["诅咒"]);
    const pool = charField(removed, "C0", "has_tag") as string[];
    assert.ok(pool.includes("常识"));
    assert.ok(!pool.includes("诅咒"));

    const replaced = makeTruth(
      [
        trigger(
          "t_replace_tag",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "object_tag", op: "replace", target: "characters.C0", tag: "常识" }],
        ),
      ],
      { attachtags: ["诅咒"], hasTag: ["诅咒"] },
    );
    evaluateTriggers(replaced);
    assert.deepEqual(charField(replaced, "C0", "attachtags"), ["常识"]);
  });

  it("content_tag：tags/detags 增删替换与 while_true 撤回（复用 varOps.mutateContentTags）", () => {
    const truth = makeTruth([
      trigger(
        "t_content",
        [{ conditions: ["world.hp == 10"] }],
        [
          {
            type: "content_tag",
            op: "add",
            path: "world.region",
            channel: "tags",
            tag: "诅咒",
            level: 2,
            lifecycle: "while_true",
          },
        ],
      ),
    ]);
    evaluateTriggers(truth);
    const region = (truth.world.world as Record<string, unknown>)["region"] as {
      tags?: Array<{ name: string; level: number }>;
    };
    assert.deepEqual(region.tags, [{ name: "诅咒", level: 2 }]);

    truth.world.writeRaw("hp", sh(11));
    evaluateTriggers(truth);
    assert.deepEqual(
      ((truth.world.world as Record<string, unknown>)["region"] as { tags?: unknown }).tags ?? [],
      [],
    );
  });

  it("copy_item / remove_item：结构化元素复制与移除（复用 varOps）", () => {
    const truth = makeTruth([
      trigger(
        "t_struct",
        [{ conditions: ["world.hp == 10"] }],
        [
          { type: "copy_item", from: "characters.C0.inventory[0]", to: "world.items" },
          { type: "remove_item", path: "characters.C0.inventory[1]" },
        ],
      ),
    ]);
    evaluateTriggers(truth);
    const items = (truth.world.world as Record<string, unknown>)["items"] as Array<{
      name: { value: string };
      count: { value: number };
    }>;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.name.value, "药草");
    assert.equal(items[0]?.count.value, 3);
    const inventory = (truth.characters.tree("C0") as Record<string, unknown>)["inventory"] as Array<{
      name: { value: string };
    }>;
    assert.equal(inventory.length, 1);
    assert.equal(inventory[0]?.name.value, "药草");
  });

  it("apply_status / remove_status：持续状态施加与移除（复用 statusEffects）", () => {
    const truth = makeTruth([
      trigger(
        "t_apply",
        [{ conditions: ["world.hp == 10"] }],
        [
          {
            type: "apply_status",
            target: "characters.C0",
            status: { id: "st_mark", name: "标记", duration_mode: "indefinite" },
          },
        ],
      ),
      trigger(
        "t_remove",
        [{ conditions: ["world.A == 2"] }],
        [{ type: "remove_status", target: "characters.C0", status_id: "st_mark" }],
      ),
    ]);
    evaluateTriggers(truth);
    const statuses = (truth.characters.tree("C0") as Record<string, unknown>)["statuses"] as Array<{
      id: { value: string };
    }>;
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0]?.id.value, "st_mark");

    truth.world.writeRaw("A", sh(2));
    evaluateTriggers(truth);
    assert.equal(
      ((truth.characters.tree("C0") as Record<string, unknown>)["statuses"] as unknown[]).length,
      0,
    );
  });

  it("set_dead / trigger_gm / ui_event：死亡态、GM 唤醒、具名事件与其他效果同一提交", () => {
    const truth = makeTruth([
      trigger(
        "t_dead_gm",
        [{ conditions: ['c.alive == true && world.hp == 10 && c.cid == "C0"'] }],
        [
          { type: "set_dead", target: "c" },
          { type: "trigger_gm" },
          { type: "ui_event", event: "boom", payload: { who: "${c.name}", n: 1 } },
        ],
        [{ var: "c", source: "characters[*]" }],
      ),
    ]);
    const result = evaluateTriggers(truth);
    assert.equal(truth.characters.get("C0").alive, false);
    assert.equal(truth.sys.counters.gm_trigger, true);
    assert.equal(result.triggerGm, true);
    assert.ok(result.changes.some((change) => change.path === "sys.gm_trigger"));
    const boom = result.uiEvents.find(
      (event) => event.triggerId === "t_dead_gm" && event.event === "boom",
    );
    assert.ok(boom);
    assert.deepEqual(boom.payload, { who: "林雾", n: 1 });
    assert.equal(boom.bindingKey, "c=C0");
  });

  it("级联环路保护：最多 MAX_TRIGGER_PASSES = 8 轮后安全中止", () => {
    assert.equal(MAX_TRIGGER_PASSES, 8);
    const truth = makeTruth([
      trigger(
        "t_flip_a",
        [{ conditions: ["world.hp == 10"] }],
        [{ type: "set_var", path: "world.hp", value: 20, lifecycle: "while_true" }],
      ),
      trigger(
        "t_flip_b",
        [{ conditions: ["world.hp == 20"] }],
        [{ type: "set_var", path: "world.hp", value: 10, lifecycle: "while_true" }],
      ),
    ]);
    const result = evaluateTriggers(truth);
    const hpChanges = result.changes.filter((change) => change.path === "world.hp");
    // 振荡在单轮内不会收敛：8 轮上限内每轮仍有变更产生，被安全截断
    assert.ok(hpChanges.length >= MAX_TRIGGER_PASSES, `实际 hp 变更 ${hpChanges.length} 次`);
    assert.ok(hpChanges.length <= MAX_TRIGGER_PASSES * 2);
  });
});

describe("GameSession 提交点接入与回溯", () => {
  const h = new SessionHarness("airp-trigger-effects-");

  it("玩家步触发：uiEvents 随提交留档、回溯完美还原 trigger_active 与 Trigger 副作用", async () => {
    const worldId = `w-trigger-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        { id: "C0", name: "玩家", isPlayer: true, timer: 0, location: "loc_A" },
        { id: "C1001", name: "甲", timer: 0, location: "loc_A" },
      ],
      { world: { hp: sh(10) } },
    );
    fs.writeFileSync(
      path.join(h.assetsDir, worldId, "triggers.json"),
      JSON.stringify(
        [
          trigger(
            "t_gm_cycle",
            [{ conditions: ["sys.gm_trigger == true"] }],
            [
              { type: "set_var", path: "world.hp", value: 42, lifecycle: "while_true" },
              { type: "ui_event", event: "gm_cycle", payload: { hp: "${world.hp}" } },
            ],
          ),
        ],
        null,
        2,
      ) + "\n",
    );
    const runId = `run-trigger-rollback-${process.pid}`;
    const session = h.makeSession(runId, worldId, { dice: [5, 20, 50, 50, 50, 50, 100] });
    // 开局：C1001 先攻高先行动（seq1）→ 停等玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    session.setPauseOptions({
      everyStep: true,
      beforeGm: false,
      afterGm: false,
      afterProse: false,
    });
    await session.handlePlayerInput(
      JSON.stringify({ inner: "祈愿", dialogue: "请召来 GM", markers: [{ type: "gm_request" }] }),
    );
    assert.equal(session.pipelineInfo.seq, 2);

    const world = session.getState().world as unknown as Record<string, { value?: unknown }>;
    assert.equal(world["hp"]?.value, 42);
    const sysBefore = h.worldSys(session) as {
      gm_trigger: boolean;
      trigger_active: Record<string, unknown>;
    };
    assert.equal(sysBefore.gm_trigger, true);
    assert.ok(Object.hasOwn(sysBefore.trigger_active, "t_gm_cycle::"));

    // 回溯到 seq1：撤销 seq2 的 gm_request、trigger_active 与 while_true 副作用
    session.rollbackTo(1);
    const worldAfter = session.getState().world as unknown as Record<string, { value?: unknown }>;
    assert.equal(worldAfter["hp"]?.value, 10);
    const sysAfter = h.worldSys(session) as {
      gm_trigger: boolean;
      trigger_active: Record<string, unknown>;
    };
    assert.equal(sysAfter.gm_trigger, false);
    assert.equal(Object.hasOwn(sysAfter.trigger_active, "t_gm_cycle::"), false);
  });
});
