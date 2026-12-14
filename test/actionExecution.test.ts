import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { resolveWorldDir } from "../src/config.js";
import { buildActionElement, buildWorldActionsTree } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 动作 marker 结算（application 级，SessionHarness）：
// 动作不再有独立命令/独立步——玩家、NPC 与编辑重放都经 planActorDecision 在同一步内
// 结算（与台词/内心/relations/acted 同一批 StepChanges、一次提交）。覆盖：单/多目标、
// 一次性效果、action_used、workingset 动作通知（id 按 actor）、不可见/目标形态/输入缺失
// 拒绝且零副作用、编辑重投、回溯复原、baitan 真实世界包加载与执行。
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-action-");
const charState = h.charState.bind(h);

/** 动作测试变量模板：world.actions 目录声明 + 角色 stats 数值子树（HP/MP/ATKP/DEFP）。 */
const ACTION_TEMPLATE = {
  world: {
    children: {
      actions: { array: { type: "action" } },
      omen: "number",
      A: "number",
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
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
      // 角色私有动作数组声明（基线提示词注入 private_action_catalog 的模板前提）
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

function combatVars(opts: { hp?: number; mp?: number; atk?: number; def?: number } = {}): Record<string, unknown> {
  const hp = opts.hp ?? 20;
  const mp = opts.mp ?? 20;
  return {
    attachtags: ["aud", "vis"],
    stats: {
      HP: { current: hp, max: hp },
      MP: { current: mp, max: mp },
      ATKP: { current: opts.atk ?? 10 },
      DEFP: { current: opts.def ?? 2 },
    },
  };
}

/** 动作定义表（无骰公式，落账值确定；result2 = 一次性效果）。 */
const ACTIONS = {
  actions: {
    attack: {
      name: "攻击",
      description: "对单个目标造成伤害",
      group: false,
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
      ],
      notice: "{actor} 攻击了 {target}",
    },
    heavy: {
      name: "重击",
      description: "对单个目标造成双倍伤害",
      group: false,
      inputs: [
        { name: "atk", path: "characters.{actor}.stats.ATKP.current" },
        { name: "def", path: "characters.{target}.stats.DEFP.current" },
      ],
      stages: [
        {
          vars: [{ name: "dmg", expr: "atk * 2 - def" }],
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
      notice: "{actor} 重击了 {target}",
    },
    barrage: {
      name: "横扫",
      description: "对多个目标各造成一次伤害",
      group: true,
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
      ],
      notice: "{actor} 横扫了 {target}",
    },
    secret: {
      name: "秘技",
      description: "目录不可见的动作",
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "1" }],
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
      notice: "{actor} 使用了秘技",
    },
    missingInput: {
      name: "缺输入",
      description: "输入末端无实例",
      group: false,
      inputs: [{ name: "omen", path: "world.omen" }],
      stages: [{ vars: [{ name: "v", expr: "omen" }], ops: [] }],
      notice: "世界预兆变化",
    },
  },
};

const WORLD_TAGS = { secret: [{ name: "秘密", level: 1 }] };

function setupWorld(worldId: string, specs: Parameters<typeof h.setupWorld>[1]): void {
  h.setupWorld(worldId, specs, {
    varsTemplate: ACTION_TEMPLATE,
    actions: ACTIONS,
    world: buildWorldActionsTree(Object.keys(ACTIONS.actions), WORLD_TAGS, { barrage: true }),
  });
}

function statOf(session: GameSession, cid: string, key: string): number {
  const vars = charState(session, cid).vars as {
    stats?: Record<string, { current: { value: number } }>;
    resources?: Record<string, { current: { value: number } }>;
  };
  // 资源（HP/MP）已拆到 resources；夹具模板仍用 stats.HP/MP，按资源优先回退。
  const terminal = vars.resources?.[key] ?? vars.stats?.[key];
  assert.ok(terminal, `角色 ${cid} 缺少 ${key}.current`);
  return terminal.current.value;
}

function actionNotices(session: GameSession): { cid: string; text: string; tags: { name: string; level: number }[] }[] {
  const out: { cid: string; text: string; tags: { name: string; level: number }[] }[] = [];
  for (const [cid, tree] of Object.entries(session.snapshot().characters)) {
    const ws = (tree as Record<string, unknown>)["workingset"];
    if (!Array.isArray(ws)) continue;
    for (const item of ws) {
      if (typeof item !== "object" || item === null) continue;
      const notice = (item as Record<string, unknown>)["action_notice"] as
        | { value?: string; tags?: { name: string; level: number }[] }
        | undefined;
      if (notice !== undefined && typeof notice.value === "string") {
        out.push({ cid, text: notice.value, tags: notice.tags ?? [] });
      }
    }
  }
  return out;
}

function currentResult(session: GameSession): Record<string, unknown> {
  return (session.getPipelineCurrent()?.result ?? {}) as Record<string, unknown>;
}

const PLAY_PAUSE = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

function setupSingleWorld(worldId: string): void {
  setupWorld(worldId, [
    { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 20 }) },
    { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20, def: 2 }) },
  ]);
}

function playerActionPackage(markers: Record<string, unknown>[]): string {
  return JSON.stringify({
    action: "攻击",
    inner: "先下手为强",
    dialogue: "接招！",
    markers,
  });
}

describe("玩家一步内结算 action 标记（与台词同 commit）", () => {
  it("effects 落账、一次性效果单落、acted/action_used 同批置位、result.action 与通知 id 按 actor", async () => {
    const worldId = `w-action-player-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-player-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
      gm: [
        {
          events: [{ text: "GM事件", tags: [] }],
          narrativity: "skip",
          deltas: [],
          durations: [{ cid: "C0", span: { min: 10 } }],
          location: [],
        },
      ],
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_player");

    await session.handlePlayerInput(
      playerActionPackage([{ type: "action", action: "攻击", targetIds: ["C1001"] }]),
    );

    assert.equal(statOf(session, "C1001", "HP"), 12, "atk10 - def2 = 8；HP 20-8=12");
    assert.equal(statOf(session, "C0", "MP"), 17, "result2=3 一次性效果只落一次");
    assert.equal(charState(session, "C0").acted, true);
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(currentResult(session)["action"] instanceof Object, true);
    const result = currentResult(session);
    assert.deepEqual(result["action"], {
      actionId: "attack",
      actionName: "攻击",
      targets: ["C1001"],
      noticeText: "玩家 攻击了 甲",
    });
    assert.equal(session.getPipelineCurrent()?.kind, "player", "动作没有独立步骤");
    assert.equal(
      session.getArchive().every((entry) => entry.kind !== "action"),
      true,
      "档案中不存在 kind=action 步骤",
    );

    const notices = actionNotices(session);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.cid, "C0");
    assert.deepEqual(notices[0]!.tags, [{ name: "vis", level: 1 }]);
    assert.equal(notices[0]!.text, "【行动】玩家 攻击了 甲");

    // GM 步 setup 复位 acted 与 action_used（同一落账点）
    session.setPauseOptions({ everyStep: false, beforeGm: false, afterGm: false, afterProse: false });
    await session.continuePipeline();
    assert.equal(charState(session, "C0").action_used, false, "acted 清零同点复位");
    assert.equal(charState(session, "C0").acted, false);
    assert.equal(session.pipelineInfo.phase, "await_player");
  });

  it("action 与 gm_request 可同现（其它标记被 schema 拒绝已在 types 覆盖）", async () => {
    const worldId = `w-action-gmreq-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-gmreq-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    await session.handlePlayerInput(
      playerActionPackage([
        { type: "gm_request" },
        { type: "action", action: "攻击", targetIds: ["C1001"] },
      ]),
    );
    assert.equal(statOf(session, "C1001", "HP"), 12);
    assert.equal(session.snapshot().sys.gm_trigger, true);
  });
});

describe("NPC 一步内结算 action 标记", () => {
  it("角色决策包携带 marker：同一步落账、通知 id 按该角色", async () => {
    const worldId = `w-action-npc-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 100, isPlayer: true, vars: combatVars({ hp: 100, def: 2 }) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ hp: 20, atk: 10 }) },
    ]);
    const session = h.makeSession(`run-action-npc-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_character");
    h.llm.characterQueues["character:C1001"] = [
      {
        action: "攻击玩家",
        inner: "敌意",
        markers: [{ type: "action", action: "攻击", targetIds: ["C0"] }],
      },
    ];

    await session.continuePipeline();

    assert.equal(statOf(session, "C0", "HP"), 92, "10-2=8；HP 100-8=92");
    assert.equal(statOf(session, "C1001", "MP"), 17);
    assert.equal(charState(session, "C1001").action_used, true);
    assert.equal(session.getPipelineCurrent()?.kind, "character:C1001");
    assert.deepEqual(currentResult(session)["action"], {
      actionId: "attack",
      actionName: "攻击",
      targets: ["C0"],
      noticeText: "甲 攻击了 玩家",
    });
    assert.equal(actionNotices(session)[0]!.cid, "C1001");
  });
});

describe("目标形态：group=false 恰好 1 / group=true 多目标", () => {
  it("group 逐目标落账、一次性效果只落一次", async () => {
    const worldId = `w-action-group-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 20 }) },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20, def: 2 }) },
      { id: "C1002", name: "乙", timer: 100, vars: combatVars({ hp: 30, def: 1 }) },
    ]);
    const session = h.makeSession(`run-action-group-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    await session.handlePlayerInput(
      playerActionPackage([
        { type: "action", action: "横扫", targetIds: ["C1001", "C1002", "C1001"] },
      ]),
    );
    assert.equal(statOf(session, "C1001", "HP"), 12, "10-2=8；HP 20-8=12");
    assert.equal(statOf(session, "C1002", "HP"), 21, "10-1=9；HP 30-9=21");
    assert.equal(statOf(session, "C0", "MP"), 17, "一次性效果只落一次");
    assert.deepEqual(currentResult(session)["action"], {
      actionId: "barrage",
      actionName: "横扫",
      targets: ["C1001", "C1002"],
      noticeText: "玩家 横扫了 甲、乙",
    });
  });

  it("group=false 收到多个目标 → 拒绝且零副作用", async () => {
    const worldId = `w-action-single-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-single-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    const revision = session.revision;
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          playerActionPackage([{ type: "action", action: "攻击", targetIds: ["C1001", "C0"] }]),
        ),
      /需要恰好 1 个目标（group = false）/,
    );
    assert.equal(session.revision, revision);
    assert.equal(session.turnCount, 0);
    assert.equal(session.getPipelineCurrent(), null);
    assert.equal(statOf(session, "C1001", "HP"), 20);
    assert.equal(charState(session, "C0").action_used, false);
    assert.equal(session.pipelineInfo.phase, "await_player");
  });
});

describe("执行期拒绝：不可见 / 不存在 / 输入缺失（零副作用、可重试）", () => {
  it("目录不可见 → 拒绝（同一步不留 mutation）", async () => {
    const worldId = `w-action-hidden-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-hidden-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    const revision = session.revision;
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          playerActionPackage([{ type: "action", action: "秘技", targetIds: ["C1001"] }]),
        ),
      /动作 "秘技" 对当前角色不可见/,
    );
    assert.equal(session.revision, revision);
    assert.equal(session.turnCount, 0);
    assert.equal(statOf(session, "C1001", "HP"), 20);
    assert.equal(charState(session, "C0").action_used, false);
  });

  it("动作不存在 / 输入取不到有限数 → 拒绝且可重试", async () => {
    const worldId = `w-action-invalid-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-invalid-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    const revision = session.revision;
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          playerActionPackage([{ type: "action", action: "不存在的动作", targetIds: ["C1001"] }]),
        ),
      /动作不存在: 不存在的动作/,
    );
    assert.equal(session.revision, revision);
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          playerActionPackage([{ type: "action", action: "缺输入", targetIds: ["C1001"] }]),
        ),
      /取不到有限数值/,
    );
    assert.equal(session.revision, revision);
    assert.equal(session.turnCount, 0);
    assert.equal(session.getPipelineCurrent(), null);
    assert.equal(charState(session, "C0").action_used, false);
  });
});

describe("编辑含 action 的步 = 重投", () => {
  it("旧 effects 反转后按编辑包重放（换动作 → 新结果），result.action 同步更新", async () => {
    const worldId = `w-action-edit-${process.pid}`;
    setupSingleWorld(worldId);
    const session = h.makeSession(`run-action-edit-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    await session.handlePlayerInput(
      playerActionPackage([{ type: "action", action: "攻击", targetIds: ["C1001"] }]),
    );
    assert.equal(statOf(session, "C1001", "HP"), 12);

    session.editResult(
      JSON.stringify({
        action: "重击",
        inner: "加重力道",
        dialogue: "再来！",
        markers: [{ type: "action", action: "重击", targetIds: ["C1001"] }],
      }),
    );
    assert.equal(statOf(session, "C1001", "HP"), 2, "旧 8 点反转后重击 10*2-2=18：20-18=2");
    assert.equal(statOf(session, "C0", "MP"), 20, "旧动作的一次性效果已随反转撤销");
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal((currentResult(session)["action"] as { actionId: string }).actionId, "heavy");
    assert.equal(actionNotices(session)[0]!.cid, "C0");
    assert.equal(actionNotices(session)[0]!.text, "【行动】玩家 重击了 甲");
  });
});

describe("回溯：动作效应与通知随步骤一并复原", () => {
  it("回溯到动作步之前 → HP/MP/action_used 复原、动作通知消失", async () => {
    const worldId = `w-action-rollback-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 20 }) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ hp: 20, def: 2 }) },
    ]);
    const session = h.makeSession(`run-action-rollback-${process.pid}`, worldId, {
      // 先攻：C0=15、C1001=25 → C1001 先手（普通决策），随后玩家动作步
      dice: [10, 20],
      gm: [
        {
          events: [{ text: "GM事件", tags: [] }],
          narrativity: "skip",
          deltas: [],
          durations: [
            { cid: "C0", span: { min: 10 } },
            { cid: "C1001", span: { min: 10 } },
          ],
          location: [],
        },
      ],
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_character");
    h.llm.characterQueues["character:C1001"] = [{ action: "观望", inner: "先看看" }];
    await session.continuePipeline();
    const npcSeq = session.getPipelineCurrent()!.seq;

    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    await session.handlePlayerInput(
      playerActionPackage([{ type: "action", action: "攻击", targetIds: ["C1001"] }]),
    );
    assert.equal(statOf(session, "C1001", "HP"), 12);
    assert.equal(charState(session, "C0").action_used, true);
    assert.equal(actionNotices(session).length, 1);

    session.rollbackTo(npcSeq);
    assert.equal(statOf(session, "C1001", "HP"), 20, "变量按 StepChanges 反向复原");
    assert.equal(statOf(session, "C0", "MP"), 20);
    assert.equal(charState(session, "C0").action_used, false);
    assert.equal(actionNotices(session).length, 0, "回溯后不残留动作通知");
    assert.equal(session.pipelineInfo.phase, "await_player");
  });
});

describe("baitan 示例动作（真实世界包）", () => {
  it("world.json 目录加载、attack 可见、玩家决策包 marker 执行后 HP 下降", async () => {
    const worldDir = resolveWorldDir("baitan");
    const assetsDir = path.dirname(worldDir);
    const runId = `run-baitan-action-${process.pid}`;
    // 先攻骰：C0=10 → 15、C1001=5 → 10（玩家先手）；attack 1d6 = 4。
    const dice = [10, 5, 4];
    const session = h.makeSession(runId, "baitan", {
      options: { assetsDir, rollDice: () => dice.shift() ?? 0 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_player");
    const view = session.actionsView();
    assert.ok(view.actions.some((definition) => definition.name === "攻击"), "玩家面板可见 attack");
    assert.equal(session.snapshot().world["actions"] instanceof Array, true, "world.json 初始世界树已加载");

    await session.handlePlayerInput(
      JSON.stringify({
        action: "攻击林雾",
        inner: "必须问清楚灯塔的事",
        dialogue: "得罪了。",
        markers: [{ type: "action", action: "攻击", targetIds: ["C1001"] }],
      }),
    );

    // max(1, 1d6=4 + ATKP 10 - DEFP 4) = 10；HP 80 - 10 = 70
    assert.equal(statOf(session, "C1001", "HP"), 70);
    assert.equal(charState(session, "C0").action_used, true);
    assert.deepEqual(currentResult(session)["action"], {
      actionId: "attack",
      actionName: "攻击",
      targets: ["C1001"],
      noticeText: "林凡 攻击了 林雾",
    });
  });

  it("NPC 决策包带 marker 同样可执行（真实世界包）", async () => {
    const worldDir = resolveWorldDir("baitan");
    const assetsDir = path.dirname(worldDir);
    const runId = `run-baitan-npc-action-${process.pid}`;
    // 先攻骰：C0=5 → 10、C1001=20 → 25（林雾先手）；attack 1d6 = 4。
    const dice = [5, 20, 4];
    const session = h.makeSession(runId, "baitan", {
      options: { assetsDir, rollDice: () => dice.shift() ?? 0 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_character");
    h.llm.characterQueues["character:C1001"] = [
      {
        action: "攻击林凡",
        inner: "警惕外来者",
        markers: [{ type: "action", action: "攻击", targetIds: ["C0"] }],
      },
    ];

    await session.continuePipeline();

    // max(1, 1d6=4 + ATKP 9 - DEFP 5) = 8；HP 100 - 8 = 92
    assert.equal(statOf(session, "C0", "HP"), 92);
    assert.equal(charState(session, "C1001").action_used, true);
    assert.equal(session.getPipelineCurrent()?.kind, "character:C1001");
    assert.deepEqual(currentResult(session)["action"], {
      actionId: "attack",
      actionName: "攻击",
      targets: ["C0"],
      noticeText: "林雾 攻击了 林凡",
    });
  });
});

describe("动作路径指向框架字段（合并 character 根）", () => {
  const FRAMEWORK_ACTION = {
    id: "level_boost",
    name: "等级压制",
    description: "按施术者等级改写目标等级（框架字段读写示例）",
    group: false,
    inputs: [{ name: "lv", path: "characters.{actor}.level.current" }],
    stages: [
      {
        vars: [{ name: "targetLevel", expr: "lv" }],
        ops: [
          {
            kind: "set" as const,
            path: "characters.{target}.level.current",
            op: "=" as const,
            expr: "targetLevel",
          },
        ],
      },
    ],
    notice: "{actor} 对 {target} 施加等级压制",
  };

  it("inputs 读 typed 字段、effects 经 level.current 专用口落账", async () => {
    const worldId = `w-action-framework-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        { id: "C0", name: "玩家", timer: 0, isPlayer: true, level: 2, upgraded: 2, vars: combatVars() },
        { id: "C1001", name: "甲", timer: 100, level: 1, upgraded: 1, vars: combatVars() },
      ],
      {
        varsTemplate: ACTION_TEMPLATE,
        actions: { actions: { level_boost: FRAMEWORK_ACTION } },
        world: { actions: [buildActionElement(FRAMEWORK_ACTION)] },
      },
    );
    const session = h.makeSession(`run-action-framework-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
      gm: [
        {
          events: [{ text: "GM事件", tags: [] }],
          narrativity: "skip",
          deltas: [],
          durations: [{ cid: "C0", span: { min: 10 } }],
          location: [],
        },
      ],
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_player");
    await session.handlePlayerInput(
      JSON.stringify({
        action: "施压",
        inner: "以等级威慑",
        dialogue: "退下。",
        markers: [{ type: "action", action: "等级压制", targetIds: ["C1001"] }],
      }),
    );
    assert.equal(charState(session, "C1001").level.current, 2, "effects 写框架字段经 level.current 专用口");
  });
});

// ---------------------------------------------------------------------------
// 能力体系：NPC 违规输出在 activation 层结构化重试（GameSession 端到端）
// ---------------------------------------------------------------------------

/** 带能力保留名的动作测试模板：has_abilities = 自身 attachabilities（无负向源）。 */
const ABILITY_ACTION_TEMPLATE = {
  world: { children: { ...ACTION_TEMPLATE.world.children } },
  character: {
    children: {
      ...ACTION_TEMPLATE.character.children,
      attachabilities: "ability_list",
      has_abilities: {
        valueType: "ability_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }] },
      },
    },
  },
  types: {
    action: {
      children: {
        ...ACTION_TEMPLATE.types.action.children,
        required_abilities: "ability_list",
      },
    },
  },
};

/** 能力动作：chant 需要 voice，instant 无要求。 */
const ABILITY_ACTIONS = {
  actions: {
    chant: {
      name: "吟唱",
      description: "需要声音的法术",
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "3" }],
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
      notice: "{actor} 吟唱了法术",
      required_abilities: ["voice"],
    },
    instant: {
      name: "默发",
      description: "无需声音的法术",
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "2" }],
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
      notice: "{actor} 默发了法术",
    },
  },
};

/** 能力注册表：dialogue 需要 voice（NPC 无 voice = 沉默）。 */
const ABILITY_REGISTRY = {
  abilities: { voice: { description: "能开口" } },
  channels: { dialogue: { required_abilities: ["voice"] } },
};

function setupAbilityWorld(worldId: string): void {
  h.setupWorld(
    worldId,
    [
      { id: "C0", name: "玩家", timer: 100, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "哑者", timer: 0, vars: { ...combatVars({ hp: 20 }), attachabilities: [] } },
    ],
    {
      varsTemplate: ABILITY_ACTION_TEMPLATE,
      abilities: ABILITY_REGISTRY,
      actions: ABILITY_ACTIONS,
      world: buildWorldActionsTree(Object.keys(ABILITY_ACTIONS.actions)),
    },
  );
}

describe("NPC 能力违规输出在 activation 层结构化重试", () => {
  it("被沉默的 NPC 首次吐台词 → 重试携带缺失能力 → 第二次仅行动成功提交", async () => {
    const worldId = `w-ability-silence-${process.pid}`;
    setupAbilityWorld(worldId);
    const session = h.makeSession(`run-ability-silence-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_character");
    h.llm.characterQueues["character:C1001"] = [
      { inner: "我想开口", dialogue: "你好" },
      { inner: "默然", action: "点头" },
    ];

    await session.continuePipeline();

    const calls = h.calls.filter((call) => call.agent === "character:C1001" && call.seq === 1);
    assert.equal(calls.length, 2, "首次违规触发一次结构化重试");
    const retry = calls[1]!.messages.at(-1)!.content;
    assert.ok(retry.includes("台词（dialogue）"), retry);
    assert.ok(retry.includes("voice"), retry);
    const decision = currentResult(session)["decision"] as Record<string, unknown>;
    assert.equal(decision["dialogue"], undefined);
    assert.equal(decision["action"], "点头");
    assert.equal(session.getPipelineCurrent()?.kind, "character:C1001");
  });

  it("缺 voice 的 NPC 首次选中吟唱动作 → 重试携带所需能力 → 第二次改默发成功", async () => {
    const worldId = `w-ability-action-${process.pid}`;
    setupAbilityWorld(worldId);
    const session = h.makeSession(`run-ability-action-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    h.llm.characterQueues["character:C1001"] = [
      { inner: "想吟唱", action: "尝试吟唱", markers: [{ type: "action", action: "吟唱", targetIds: ["C0"] }] },
      { inner: "改默发", action: "默发法术", markers: [{ type: "action", action: "默发", targetIds: ["C0"] }] },
    ];

    await session.continuePipeline();

    const calls = h.calls.filter((call) => call.agent === "character:C1001" && call.seq === 1);
    assert.equal(calls.length, 2, "动作能力预检失败触发结构化重试");
    assert.ok(calls[1]!.messages.at(-1)!.content.includes("需要能力 [voice]"));
    assert.deepEqual(currentResult(session)["action"], {
      actionId: "instant",
      actionName: "默发",
      targets: ["C0"],
      noticeText: "哑者 默发了法术",
    });
    assert.equal(statOf(session, "C0", "HP"), 98, "默发落账 2 点伤害");
    assert.equal(charState(session, "C1001").action_used, true);
  });
});

describe("动作 target_alive 三态硬校验", () => {
  const TARGET_ALIVE_TEMPLATE = {
    ...ACTION_TEMPLATE,
    types: {
      action: {
        children: {
          ...ACTION_TEMPLATE.types.action.children,
          target_alive: "string",
        },
      },
    },
  };
  const TARGET_ALIVE_ACTIONS = {
    actions: {
      alive_only: {
        name: "活体打击",
        description: "默认只打活人",
        group: false,
        inputs: [],
        stages: [
          {
            vars: [{ name: "dmg", expr: "5" }],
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
      },
      dead_only: {
        name: "搜尸",
        description: "只能以死者为目标",
        group: false,
        target_alive: "dead",
        inputs: [],
        stages: [
          {
            vars: [{ name: "gain", expr: "1" }],
            ops: [
              {
                kind: "set",
                path: "characters.{actor}.stats.MP.current",
                op: "+=",
                expr: "gain",
              },
            ],
          },
        ],
        notice: "{actor} 搜索了 {target}",
      },
      any_target: {
        name: "探查",
        description: "不限生死",
        group: false,
        target_alive: "any",
        inputs: [],
        stages: [
          {
            vars: [{ name: "gain", expr: "1" }],
            ops: [
              {
                kind: "set",
                path: "characters.{actor}.stats.MP.current",
                op: "+=",
                expr: "gain",
              },
            ],
          },
        ],
        notice: "{actor} 探查了 {target}",
      },
    },
  };

  function setupTargetAliveSession(tag: string) {
    const worldId = `w-target-alive-${tag}-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100, mp: 10 }) },
        { id: "C1001", name: "活靶", timer: 100, vars: combatVars({ hp: 50 }) },
        { id: "C1002", name: "死靶", timer: null, vars: combatVars({ hp: 0 }) },
      ],
      {
        varsTemplate: TARGET_ALIVE_TEMPLATE,
        actions: TARGET_ALIVE_ACTIONS,
        world: buildWorldActionsTree(Object.keys(TARGET_ALIVE_ACTIONS.actions)),
      },
    );
    const session = h.makeSession(`run-target-alive-${tag}-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    // 通过状态直编将 C1002 置死
    const chars = structuredClone(session.getState().characters) as Record<string, Record<string, unknown>>;
    chars["C1002"]!["alive"] = { value: false, tags: [] };
    session.applyDirectEdit({ characters: chars });
    return session;
  }

  it("缺省 target_alive='alive' 拒绝死者；'dead' 拒绝活人且允许死者；'any' 生死皆可", async () => {
    {
      const session = setupTargetAliveSession("alive-rejects-dead");
      await assert.rejects(
        () => session.handlePlayerInput(JSON.stringify({
          inner: "打死者",
          action: "打",
          markers: [{ type: "action", action: "活体打击", targetIds: ["C1002"] }],
        })),
        /动作「活体打击」只能以存活角色为目标（@C1002 已死亡）/,
      );
    }
    {
      const session = setupTargetAliveSession("dead-rejects-alive");
      await assert.rejects(
        () => session.handlePlayerInput(JSON.stringify({
          inner: "搜活人",
          action: "搜",
          markers: [{ type: "action", action: "搜尸", targetIds: ["C1001"] }],
        })),
        /动作「搜尸」只能以已死亡角色为目标（@C1001 仍存活）/,
      );
    }
    {
      const session = setupTargetAliveSession("dead-accepts-dead");
      await session.handlePlayerInput(JSON.stringify({
        inner: "搜尸体",
        action: "搜",
        markers: [{ type: "action", action: "搜尸", targetIds: ["C1002"] }],
      }));
      assert.equal(statOf(session, "C0", "MP"), 11);
    }
    {
      const session = setupTargetAliveSession("any-accepts-both");
      await session.handlePlayerInput(JSON.stringify({
        inner: "探死者",
        action: "探",
        markers: [{ type: "action", action: "探查", targetIds: ["C1002"] }],
      }));
      assert.equal(statOf(session, "C0", "MP"), 11);
    }
    {
      const session = setupTargetAliveSession("any-accepts-alive");
      await session.handlePlayerInput(JSON.stringify({
        inner: "探活人",
        action: "探",
        markers: [{ type: "action", action: "探查", targetIds: ["C1001"] }],
      }));
      assert.equal(statOf(session, "C0", "MP"), 11);
    }
  });
});
