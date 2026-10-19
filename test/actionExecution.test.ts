import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { resolveWorldDir } from "../src/config.js";
import {
  buildAdjudication,
  buildCharacterState,
  buildProjectionHost,
  buildTruthStores,
} from "./builders/index.js";
import { actionNoticeEntryOf, renderScene, WorkingSetEntrySchema } from "../src/truth/workingSet.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 自定义动作执行链（application 级，SessionHarness）：
// 受理闸（玩家回合/动作存在/目标形态/action_used 计次）→ 输入解析（绝对真值路径代入
// {actor}/{target}）→ 复数公式求值（once 只算一次、逐目标各投骰）→ effects 落账
// （逐目标段先于一次性段，统一经 applyVarDeltas）→ action_used 置位 → 工作集动作通知
// → 收步（kind="action"，不消耗回合、不动 acted/timer）。回溯/重建覆盖通知条目。
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-action-");
const charState = h.charState.bind(h);

/** 动作测试变量模板：测试模板 + 角色 stats 数值子树（HP/MP/ATKP/DEFP）。 */
const ACTION_TEMPLATE = {
  world: {
    children: {
      region: { children: { fog: "boolean", harbor: { children: { fog: "boolean" } } } },
      omen: "number",
      A: "number",
      hp: "number",
      fresh: "number",
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      tags: {
        valueType: "string_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      stats: {
        children: {
          HP: { children: { current: "number", max: "number" } },
          MP: { children: { current: "number", max: "number" } },
          ATKP: { children: { current: "number" } },
          DEFP: { children: { current: "number" } },
        },
      },
    },
  },
};

function combatVars(opts: { hp?: number; mp?: number; atk?: number; def?: number } = {}): Record<string, unknown> {
  const hp = opts.hp ?? 20;
  const mp = opts.mp ?? 20;
  return {
    attachtags: ["aud", "vis"],
    stats: {
      HP: { current: hp, max: hp },
      MP: { current: mp, max: mp },
      ATKP: { current: opts.atk ?? 0 },
      DEFP: { current: opts.def ?? 0 },
    },
  };
}

/** 单/多目标攻击定义（result1 逐目标、result2 一次性；{actor} 效果 = 一次性）。 */
function attackAction(target: "character" | "characters"): Record<string, unknown> {
  return {
    name: "攻击",
    description: "对目标造成伤害",
    target,
    inputs: [
      { name: "atk", path: "characters.{actor}.vars.stats.ATKP.current" },
      { name: "def", path: "characters.{target}.vars.stats.DEFP.current" },
    ],
    formulas: ["2d6 + atk - def", "3"],
    effects: [
      { path: "characters.{target}.vars.stats.HP.current", op: "-=", expr: "result1" },
      { path: "characters.{actor}.vars.stats.MP.current", op: "-=", expr: "result2" },
    ],
    notice: "{actor} 对 {target} 使用了攻击",
  };
}

const ACTIONS = {
  actions: {
    attack: attackAction("character"),
    barrage: attackAction("characters"),
    drain: {
      name: "推进",
      description: "世界时间之外的机械推进",
      target: "none",
      inputs: [],
      formulas: ["1"],
      effects: [{ path: "world.hp", op: "=", expr: "result" }],
      notice: "{actor} 推进了世界",
    },
    missingInput: {
      name: "缺输入",
      description: "输入末端无实例",
      target: "none",
      inputs: [{ name: "omen", path: "world.omen" }],
      formulas: ["omen"],
      effects: [{ path: "world.hp", op: "+=", expr: "result" }],
      notice: "世界预兆变化",
    },
    surge: {
      name: "涌动",
      description: "无目标但需要投骰",
      target: "none",
      inputs: [],
      formulas: ["1d6"],
      effects: [{ path: "world.A", op: "=", expr: "result1" }],
      notice: "世界涌动",
    },
  },
};

function statOf(session: GameSession, cid: string, key: string): number {
  const vars = charState(session, cid).vars as Record<string, { [key: string]: { current: { value: number } } }>;
  return vars["stats"]![key]!.current.value;
}

function worldNumber(session: GameSession, key: string): number | undefined {
  const world = session.getState().world as Record<string, { value?: unknown } | undefined>;
  const value = world[key]?.value;
  return typeof value === "number" ? value : undefined;
}

function workingSet(session: GameSession): readonly unknown[] {
  return session.snapshot().sys.pipeline.working_set as readonly unknown[];
}

function actionNotices(session: GameSession): Record<string, unknown>[] {
  return workingSet(session).filter(
    (entry) => typeof entry === "object" && entry !== null && "notice" in entry
      && (entry as { notice: { type?: string } }).notice.type === "action",
  ) as Record<string, unknown>[];
}

function currentResult(session: GameSession): Record<string, unknown> {
  return (session.getPipelineCurrent()?.result ?? {}) as Record<string, unknown>;
}

/** 单目标攻击世界：C0（玩家，醒）+ C1001（甲，睡着）；构造零投骰。 */
function setupSingleWorld(worldId: string): void {
  h.setupWorld(worldId, [
    { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 20, atk: 10 }) },
    { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20, def: 2 }) },
  ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
}

describe("performAction：单目标攻击（输入/骰/落账/计次）", () => {
  it("2d6 + atk - def 扣 HP、result2 扣 MP、action_used 置位、再执行拒、acted 不动", async () => {
    const worldId = `w-action-one-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-one-${process.pid}`, worldId, {
      dice: [4, 5, 99, 10, 10, 10, 100, 3, 3],
      gmIntervalCycles: 3,
      gm: [buildAdjudication({ narrativity: "skip", durations: [{ cid: "C0", span: { min: 10 } }] })],
    });
    assert.equal(session.pipelineInfo.phase, "await_player");

    await session.performAction("attack", ["C1001"]);
    assert.equal(statOf(session, "C1001", "HP"), 3, "2d6=9 + atk 10 - def 2 → 17；HP 20-17=3");
    assert.equal(statOf(session, "C0", "MP"), 17, "result2=3 一次性效果只落一次");
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(charState(session, "C0").acted, false, "动作步不写 acted");
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.getPipelineCurrent()?.kind, "action");
    assert.equal(session.getPipelineCurrent()?.seq, 1);

    const result = currentResult(session);
    assert.equal(result["actionId"], "attack");
    assert.equal(result["actionName"], "攻击");
    assert.equal(result["actor"], "C0");
    assert.deepEqual(result["targets"], ["C1001"]);
    assert.deepEqual(result["results"], [[17, 3]]);
    assert.equal(result["noticeText"], "玩家 对 甲 使用了攻击");
    assert.deepEqual(result["effects"], [
      { path: "characters.C1001.vars.stats.HP.current", op: "-=", value: 17 },
      { path: "characters.C0.vars.stats.MP.current", op: "-=", value: 3 },
    ]);

    // 工作集：固定 ID notice:action，载荷带动作身份与已渲染文案，TAG = vis@1
    const notices = actionNotices(session);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!["id"], "notice:action");
    assert.deepEqual(notices[0]!["tags"], [{ name: "vis", level: 1 }]);
    assert.deepEqual(WorkingSetEntrySchema.parse(notices[0]), notices[0]);

    // 本回合已使用：再执行直接拒（不产生任何步骤/变更）
    await assert.rejects(() => session.performAction("attack", ["C1001"]), /本回合已使用过动作/);
    assert.equal(session.getPipelineCurrent()?.seq, 1);

    // 玩家行动 → 单前台周期完成 → GM 步 setup 清 acted 同时复位 action_used
    await session.handlePlayerInput("继续观察");
    assert.equal(charState(session, "C0").action_used, false, "acted 清零同点复位");
    assert.equal(session.pipelineInfo.phase, "await_player");
    await session.performAction("attack", ["C1001"]);
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(statOf(session, "C0", "MP"), 14, "一次性效果每轮各落一次");
  });

  it("动作步不可编辑（请回溯）", async () => {
    const worldId = `w-action-edit-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-edit-${process.pid}`, worldId, { dice: [1, 1] });
    await session.performAction("attack", ["C1001"]);
    assert.throws(() => session.editResult("{}"), /动作步不可编辑，请回溯/);
  });
});

describe("performAction：多目标（逐目标投骰 + 一次性效果单落）", () => {
  it("characters：两目标各自投骰、{target} 效果分别落账、{actor} 一次性效果只落一次", async () => {
    const worldId = `w-action-many-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 20, atk: 10 }) },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20, def: 2 }) },
      { id: "C1002", name: "乙", timer: 100, vars: combatVars({ hp: 30, def: 1 }) },
    ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
    const session = h.makeSession(`run-action-many-${process.pid}`, worldId, { dice: [5, 20, 3, 4, 5, 6] });

    // 重复目标去重（保序）
    await session.performAction("barrage", ["C1001", "C1001", "C1002"]);
    assert.equal(statOf(session, "C1001", "HP"), 5, "3+4+10-2=15；HP 20-15=5");
    assert.equal(statOf(session, "C1002", "HP"), 10, "5+6+10-1=20；HP 30-20=10");
    assert.equal(statOf(session, "C0", "MP"), 17, "{actor} 一次性效果只落一次（result2=3）");
    assert.equal(h.diceQueue.length, 0, "骰序 = 逐目标各 2 枚 2d6");
    assert.deepEqual(currentResult(session)["results"], [[15, 3], [20, 3]]);
    assert.deepEqual(currentResult(session)["targets"], ["C1001", "C1002"]);
    assert.equal(currentResult(session)["noticeText"], "玩家 对 甲、乙 使用了攻击");
  });
});

describe("performAction：target=none 与失败原子性", () => {
  it("target=none：world 效果落账一次，目标集为空", async () => {
    const worldId = `w-action-none-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20 }) },
    ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
    const session = h.makeSession(`run-action-none-${process.pid}`, worldId, { dice: [] });
    await assert.rejects(() => session.performAction("drain", ["C0"]), /不接受目标/);
    await session.performAction("drain");
    assert.equal(worldNumber(session, "hp"), 1);
    assert.deepEqual(currentResult(session)["targets"], []);
    assert.deepEqual(currentResult(session)["results"], [[1]]);
    assert.equal(currentResult(session)["noticeText"], "玩家 推进了世界");
  });

  it("target=none：含骰公式只投一次，结果可喂给一次性效果", async () => {
    const worldId = `w-action-none-dice-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20 }) },
    ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
    const session = h.makeSession(`run-action-none-dice-${process.pid}`, worldId, { dice: [4] });
    await session.performAction("surge");
    assert.equal(worldNumber(session, "A"), 4);
    assert.deepEqual(currentResult(session)["results"], [[4]]);
  });

  it("输入路径取不到有限数 → 动作失败、无任何变更、action_used 仍 false", async () => {
    const worldId = `w-action-missing-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20 }) },
    ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
    const session = h.makeSession(`run-action-missing-${process.pid}`, worldId, { dice: [] });
    await assert.rejects(() => session.performAction("missingInput"), /取不到有限数值/);
    assert.equal(worldNumber(session, "hp"), undefined, "效果未落账");
    assert.equal(charState(session, "C0").action_used, false);
    assert.equal(session.turnCount, 0, "失败回滚 startStep 的序号位移");
    assert.equal(session.getPipelineCurrent(), null);
    assert.equal(actionNotices(session).length, 0);
    // 失败后同一动作仍可重试（回磁盘态已复原）
    await assert.rejects(() => session.performAction("missingInput"), /取不到有限数值/);
    assert.equal(charState(session, "C0").action_used, false);
  });
});

describe("performAction：受理闸", () => {
  it("非 await_player 相位 → 拒（不落任何状态）", async () => {
    const worldId = `w-action-phase-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, atk: 10 }) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ hp: 20, def: 2 }) },
    ], { varsTemplate: ACTION_TEMPLATE, actions: ACTIONS });
    // 同地同刻 → 组 1；骰序 C0=10、C1001=25 → NPC 先手
    const session = h.makeSession(`run-action-phase-${process.pid}`, worldId, { dice: [5, 20] });
    assert.equal(session.pipelineInfo.phase, "await_character");
    await assert.rejects(() => session.performAction("attack", ["C1001"]), /现在不是玩家回合/);
    assert.equal(charState(session, "C0").action_used, false);
    assert.equal(statOf(session, "C1001", "HP"), 20);
  });

  it("动作不存在 / 目标形态与存在性校验", async () => {
    const worldId = `w-action-targets-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-targets-${process.pid}`, worldId, { dice: [] });
    await assert.rejects(() => session.performAction("nope"), /动作不存在/);
    await assert.rejects(() => session.performAction("attack"), /恰好 1 个目标/);
    await assert.rejects(() => session.performAction("attack", ["C1001", "C9999"]), /恰好 1 个目标/);
    await assert.rejects(() => session.performAction("attack", ["C9999"]), /动作目标不存在/);
    assert.equal(charState(session, "C0").action_used, false);
  });
});

describe("performAction：回溯与工作集重建", () => {
  it("回溯到动作前 → 变量与 action_used 复原、action 通知消失；重建后再执行可用", async () => {
    const worldId = `w-action-rollback-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-rollback-${process.pid}`, worldId, {
      // 玩家步 → GM（fortune 4 骰 + 事件评估 1 骰，100 恒不命中）→ 动作（2 骰）
      // → 回溯重挂突发评估（1 骰）→ 再执行（2 骰）
      dice: [99, 10, 10, 10, 100, 4, 5, 100, 4, 5],
      gm: [buildAdjudication({ narrativity: "skip", durations: [{ cid: "C0", span: { min: 10 } }] })],
    });
    await session.handlePlayerInput("先观察");
    const gmSeq = session.getPipelineCurrent()!.seq;
    assert.equal(session.pipelineInfo.phase, "await_player");

    await session.performAction("attack", ["C1001"]);
    const actionSeq = session.getPipelineCurrent()!.seq;
    assert.equal(actionSeq, gmSeq + 1);
    assert.equal(statOf(session, "C1001", "HP"), 3);
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(actionNotices(session).length, 1);

    session.rollbackTo(gmSeq);
    assert.equal(statOf(session, "C1001", "HP"), 20, "变量按 StepChanges 反向复原");
    assert.equal(charState(session, "C0").action_used, false);
    assert.equal(actionNotices(session).length, 0, "回溯后不残留 action 通知");
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 重建后（action_used 已复位）再执行可用
    await session.performAction("attack", ["C1001"]);
    assert.equal(statOf(session, "C1001", "HP"), 3);
    assert.equal(actionNotices(session).length, 1);
  });
});

describe("工作集动作通知（投影可见性）", () => {  it("renderScene 含动作文本；持 vis 的角色读者投影 pass，无 vis 的被过滤", () => {
    const notice = actionNoticeEntryOf({
      actor: "C0",
      targets: ["C1001"],
      actionId: "attack",
      actionName: "攻击",
      text: "玩家 对 甲 使用了攻击",
    });
    const withVis = buildCharacterState({ vars: { tags: { value: ["vis"], tags: [] } } });
    const withVisSecond = buildCharacterState({ cid: "C1001", vars: { tags: { value: ["vis"], tags: [] } } });
    const withoutVis = buildCharacterState({ cid: "C1002", vars: { tags: { value: ["aud"], tags: [] } } });
    const truth = buildTruthStores({ characters: { C0: withVis, C1001: withVisSecond, C1002: withoutVis } });
    truth.sys.setPipeline({ working_set: [notice] });

    assert.ok(renderScene(truth.sys.pipeline.working_set).includes("【行动】玩家 对 甲 使用了攻击"));

    const seen = buildProjectionHost({ kind: "character", cid: "C1001" }, truth).entries("working_set");
    const passed = seen.filter((entry) => entry.filter?.status === "pass");
    assert.equal(passed.length, 1);
    assert.ok(passed[0]!.content.includes("玩家 对 甲 使用了攻击"));

    const hidden = buildProjectionHost({ kind: "character", cid: "C1002" }, truth).entries("working_set");
    assert.notEqual(hidden[0]!.filter?.status, "pass", "无 vis 1 级的角色读者不可见");
  });
});

describe("baitan 示例动作（真实世界包文件）", () => {
  it("真实 vars-template + actions.json：attack 可执行、目标 HP 按 max(1, 1d6+ATKP-DEFP) 下降", async () => {
    const dir = resolveWorldDir("baitan");
    const varsTemplate = JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8")) as unknown;
    const actions = JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8")) as unknown;
    const worldId = `w-baitan-action-${process.pid}`;
    h.setupWorld(worldId, [
      {
        id: "C0", name: "林凡", timer: 0, isPlayer: true,
        vars: combatVars({ hp: 100, mp: 50, atk: 10, def: 5 }),
      },
      {
        id: "C1001", name: "林雾", timer: 100,
        vars: combatVars({ hp: 80, mp: 40, atk: 9, def: 4 }),
      },
    ], { varsTemplate, actions });
    const session = h.makeSession(`run-baitan-action-${process.pid}`, worldId, { dice: [4] });

    await session.performAction("attack", ["C1001"]);
    // 1d6=4 + atk 10 - def 4 = 10；HP 80 - 10 = 70
    assert.equal(statOf(session, "C1001", "HP"), 70);
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(currentResult(session)["noticeText"], "林凡 攻击了 林雾");
  });
});
