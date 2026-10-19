import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { buildAdjudication as gmPkg } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 进度同步（GameSession 级出口）：GM 授予经验 → 下一行动者步开始按曲线物化
// level.current；无配置 = 不消费；非法配置 = 装配拒载。
// ---------------------------------------------------------------------------

const PROGRESS_TEMPLATE_RAW = {
  world: { children: { omen: "number" } },
  character: {
    children: {
      attachtags: "string_list",
      tags: {
        valueType: "string_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }, { sys: "upgradable" }],
        },
      },
      exp: "number",
    },
  },
};

const PROGRESSION = {
  expPath: "characters.{cid}.vars.exp",
  curve: [
    { untilLevel: 10, perLevel: 10 },
    { untilLevel: 30, perLevel: 100 },
    { untilLevel: null, perLevel: 1000 },
  ],
  pointsPerLevel: 3,
  perPoint: 1,
  downgrade: "keep",
};

const PAUSE_AFTER_GM = { everyStep: false, beforeGm: false, afterGm: true, afterProse: false };

const h = new SessionHarness("airp-progression-flow-");

function setupWorld(tag: string, progression?: unknown): string {
  const worldId = `w-progress-${tag}-${process.pid}`;
  h.setupWorld(
    worldId,
    [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, vars: { exp: 0 } },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0, vars: { exp: 0 } },
    ],
    { varsTemplate: PROGRESS_TEMPLATE_RAW, ...(progression !== undefined ? { progression } : {}) },
  );
  return worldId;
}

function grantExp(exp: number): Record<string, unknown> {
  return gmPkg({
    narrativity: "skip",
    deltas: [
      { path: "characters.C0.vars.exp", op: "=", value: exp },
      { path: "characters.C1001.vars.exp", op: "=", value: exp },
    ],
    durations: [
      { cid: "C0", span: { min: 5 } },
      { cid: "C1001", span: { min: 5 } },
    ],
  });
}

function makeSession(tag: string, worldId: string, gm: Record<string, unknown>[]): GameSession {
  const session = h.makeSession(`run-progress-${tag}-${process.pid}`, worldId, {
    dice: [5, 20, ...Array<number>(40).fill(50)],
    gmIntervalCycles: 1,
    gm,
  });
  session.setPauseOptions(PAUSE_AFTER_GM);
  return session;
}

/** 跑一轮到 GM 步停（角色行动 → 玩家输入 → GM 结算）。 */
async function runGmStep(session: GameSession): Promise<void> {
  await session.continuePipeline();
  await session.handlePlayerInput("玩家行动");
}

describe("进度同步：经验 → 等级", () => {
  it("GM 授予经验后，下一行动者步开始按曲线物化 level.current；upgraded 不动", async () => {
    const worldId = setupWorld("xp", PROGRESSION);
    const session = makeSession("xp", worldId, [grantExp(90)]);
    await runGmStep(session);
    assert.equal(h.charState(session, "C1001").level.current, 1, "GM 步内不物化");
    assert.equal((h.charState(session, "C1001").vars["exp"] as { value: number }).value, 90);
    await session.continuePipeline();
    assert.deepEqual(h.charState(session, "C1001").level, { current: 10, upgraded: 1 });
    assert.deepEqual(h.charState(session, "C0").level, { current: 10, upgraded: 1 });
    const pool = (h.charState(session, "C1001").vars["tags"] as { value: string[] }).value;
    assert.ok(pool.includes("升级"), "有未兑现等级 → 升级 TAG 入池");
  });

  it("无 progression.json = 无升级机制：经验照存，等级不变", async () => {
    const worldId = setupWorld("off");
    const session = makeSession("off", worldId, [grantExp(90)]);
    await runGmStep(session);
    await session.continuePipeline();
    assert.deepEqual(h.charState(session, "C1001").level, { current: 1, upgraded: 1 });
    assert.equal((h.charState(session, "C1001").vars["exp"] as { value: number }).value, 90);
  });

  it("非法配置（expPath 未声明）在装配期拒载", () => {
    const worldId = setupWorld("bad", { ...PROGRESSION, expPath: "characters.{cid}.vars.nosuch" });
    assert.throws(
      () => h.makeSession(`run-progress-bad-${process.pid}`, worldId, { dice: [], gm: [] }),
      /未在变量模板中声明/,
    );
  });
});
