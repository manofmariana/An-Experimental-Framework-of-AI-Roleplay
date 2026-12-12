import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planActorDecision, resolveWakeTarget } from "../src/application/actorEffects.js";
import { resolveContact } from "../src/application/contactEffects.js";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import { reconcileDeadCharacters } from "../src/application/scheduleEffects.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { AdjudicationPackageSchema } from "../src/types.js";
import {
  buildAdjudication,
  buildCharacterState,
  buildDecision,
  buildTruthStores,
  buildWorldTree,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-death-");
const charState = h.charState.bind(h);

describe("死亡进入清理钩子与可逆性", () => {
  it("GM deltas 致死自动清调度/在场/频道（含 principal 解散）/待答邀请（含他人邀请），忽略同包 durations 并保留尸体变量", () => {
    const truth = buildTruthStores({
      world: buildWorldTree(10),
      sysStructs: {
        varsTemplate: {
          world: { children: { omen: "number" } },
          character: {
            children: {
              attachtags: "tag_object_list",
              has_tag: {
                valueType: "tag_object_list",
                formula: {
                  op: "union",
                  terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
                },
              },
              bag: "string_list",
            },
          },
        },
      },
      characters: {
        C0: buildCharacterState({
          cid: "C0",
          name: "玩家",
          isPlayer: true,
          alive: true,
          timer: 10,
          group: 1,
          location: { name: "loc_A", level: 1 },
          acted: true,
          action_used: true,
          appearance: true,
          channel: 7,
          channel_role: "guest",
          channel_methods: ["A"],
          pending_invitation: {
            kind: "contact",
            contact_seq: 1,
            inviter: "C1001",
            tool: "电话",
            mode: "private",
            public_cids: [],
            pre_wake_timer: null,
            armed: true,
          },
        }),
        C1001: buildCharacterState({
          cid: "C1001",
          name: "主谋",
          alive: true,
          timer: 10,
          group: 1,
          location: { name: "loc_B", level: 1 },
          acted: true,
          action_used: true,
          appearance: true,
          channel: 7,
          channel_role: "principal",
          channel_methods: ["A"],
          pending_invitation: {
            kind: "wake",
            contact_seq: 2,
            inviter: "C1002",
            tool: "",
            mode: null,
            public_cids: [],
            pre_wake_timer: 100,
            armed: true,
          },
          vars: { bag: { value: ["遗物钥匙"], tags: [] } },
        }),
        C1002: buildCharacterState({
          cid: "C1002",
          name: "旁观者",
          alive: true,
          timer: 50,
          group: 0,
          location: { name: "loc_B", level: 1 },
          channel: 7,
          channel_role: "guest",
          channel_methods: ["A"],
        }),
      },
    });
    truth.characters.appendWorkingSetItem(
      "C1001",
      buildWorkingSetItemNode({
        stepSeq: 3,
        actorCid: "C1001",
        visibility: "B",
        locationName: "loc_B",
        channel: 7,
        channelMethods: ["A"],
        dialogue: "遗言",
      }),
    );

    const pkg = AdjudicationPackageSchema.parse({
      events: [{ text: "@C1001 阵亡", tags: [] }],
      narrativity: "full",
      deltas: [{ path: "characters.C1001.alive", op: "=", value: false }],
      durations: [
        { cid: "C0", span: { min: 15 } },
        { cid: "C1001", span: { min: 15 } },
      ],
      location: [],
    });

    const { changes } = planGmAdjudication(truth, {
      seq: 4,
      pkg,
      roundCids: ["C0", "C1001"],
      allocateEventId: () => "evt_0001",
      rollDice: () => 10,
    });

    const dead = truth.characters.get("C1001");
    assert.equal(dead.alive, false);
    assert.equal(dead.timer, null, "忽略同包 durations，死者 timer 保持 null");
    assert.equal(dead.group, 0);
    assert.equal(dead.acted, false);
    assert.equal(dead.action_used, false);
    assert.equal(dead.appearance, false);
    assert.equal(dead.channel, null);
    assert.equal(dead.channel_role, null);
    assert.deepEqual(dead.channel_methods, []);
    assert.equal(dead.pending_invitation, null);
    assert.deepEqual((dead.vars["bag"] as { value: string[] }).value, ["遗物钥匙"], "保留死者物品/变量");
    assert.equal(dead.workingset.length, 1, "narrativity=full 时保留本轮既有 workingset");

    // principal 死亡解散同频道全部成员 + 清理死者发起的待答邀请
    const c0 = truth.characters.get("C0");
    assert.equal(c0.channel, null);
    assert.equal(c0.channel_role, null);
    assert.deepEqual(c0.channel_methods, []);
    assert.equal(c0.pending_invitation, null, "C1001 发起的邀请应被清空");
    assert.equal(c0.timer, 25);

    const c1002 = truth.characters.get("C1002");
    assert.equal(c1002.channel, null, "同频道其它 guest 也应随 principal 死亡解散");

    // 幂等：再跑一次不产生任何新变更
    assert.deepEqual(reconcileDeadCharacters(truth), []);

    // 倒序回滚 100% 还原
    for (const c of [...changes].reverse()) {
      if (c.path.startsWith("world.")) truth.world.revertChange(c);
      else if (c.path.startsWith("sys.")) truth.sys.revertChange(c);
      else if (c.path.startsWith("characters.")) truth.characters.revertChange(c);
    }
    const restored = truth.characters.get("C1001");
    assert.equal(restored.alive, true);
    assert.equal(restored.timer, 10);
    assert.equal(restored.group, 1);
    assert.equal(restored.channel, 7);
    assert.equal(restored.channel_role, "principal");
    assert.equal(truth.characters.get("C0").pending_invitation?.inviter, "C1001");
    assert.equal(truth.characters.get("C1002").channel, 7);
  });
});

describe("唤醒 / 联系 / 行动决策硬边界", () => {
  it("拒绝联系死者、拒绝唤醒死者、拒绝死者自身执行行动决策", () => {
    const truth: TruthStores = buildTruthStores({
      world: buildWorldTree(10),
      characters: {
        C0: buildCharacterState({
          cid: "C0",
          name: "玩家",
          isPlayer: true,
          alive: true,
          timer: 10,
          group: 0,
          location: { name: "loc_A", level: 1 },
          tools: [{ name: "电话", methods: ["A"], list: ["C1001"] }],
        }),
        C1001: buildCharacterState({
          cid: "C1001",
          name: "亡者",
          alive: false,
          timer: null,
          group: 0,
          location: { name: "loc_A", level: 1 },
          tools: [{ name: "电话", methods: ["A"], list: ["C0"] }],
        }),
      },
    });

    assert.throws(
      () => resolveContact(truth, "C0", { type: "contact", tool: "电话", targets: ["C1001"] }),
      /联系目标 @C1001 已死亡，无法建立远程通话/,
    );
    assert.throws(
      () => resolveWakeTarget(truth, "C0", "C1001"),
      /wake 目标 @C1001 已死亡，不能被唤醒/,
    );
    assert.throws(
      () =>
        planActorDecision(truth, {
          cid: "C1001",
          pkg: { inner: "试图行动", dialogue: "……" },
          rollDice: () => 10,
        }),
      /角色 @C1001 已死亡，不能执行行动决策/,
    );
  });
});

describe("GameSession 死亡生命周期 E2E", () => {
  it("主控阵亡停机进入 player_dead（playerAlive=false），拒绝玩家输入，回溯后恢复 await_player", async () => {
    const worldId = `w-player-dead-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "守卫", location: "loc_A", timer: 0 },
    ]);
    const session = h.makeSession(`run-player-dead-${process.pid}`, worldId, {
      dice: [20, 5],
      gmIntervalCycles: 1,
      options: { rollDice: () => 10 },
    });
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.pipelineInfo.playerAlive, true);

    h.llm.characterQueues["character:C1001"] = [buildDecision({ action: "刺杀玩家" })];
    h.llm.gmQueue.push(
      buildAdjudication({
        events: [{ text: "@C0 伤重身亡", tags: [] }],
        narrativity: "full",
        deltas: [
          { path: "characters.C0.alive", op: "=", value: false },
          { path: "characters.C1001.alive", op: "=", value: false },
        ],
        durations: [
          { cid: "C0", span: { min: 10 } },
          { cid: "C1001", span: { min: 10 } },
        ],
      }),
    );

    await session.handlePlayerInput("我迎上前去");

    assert.equal(session.pipelineInfo.phase, "player_dead");
    assert.equal(session.pipelineInfo.playerAlive, false);
    assert.equal(charState(session, "C0").alive, false);
    assert.equal(charState(session, "C0").timer, null);

    await assert.rejects(
      () => session.handlePlayerInput("诈尸说话"),
      /主控角色已阵亡，无法继续行动：请回溯或结束本局/,
    );

    // 回溯到 seq 1（玩家行动刚结束、尚未进入 GM 致死之前）
    session.rollbackTo(1);
    assert.equal(charState(session, "C0").alive, true);
    assert.equal(session.pipelineInfo.playerAlive, true);
    assert.equal(session.pipelineInfo.phase, "await_character");

    // 回溯后可以继续正常推进到下一轮玩家回合
    h.llm.characterQueues["character:C1001"] = [buildDecision({ action: "停手观察" })];
    h.llm.gmQueue.push(
      buildAdjudication({
        events: [{ text: "双方对峙", tags: [] }],
        narrativity: "skip",
        durations: [
          { cid: "C0", span: { min: 10 } },
          { cid: "C1001", span: { min: 10 } },
        ],
      }),
    );
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.pipelineInfo.playerAlive, true);
  });

  it("旁观模式：主控阵亡但仍有存活 NPC 持有 timer → continue 推进存活 NPC，直至全无 timer 进入 player_dead", async () => {
    const worldId = `w-spectator-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "存活者", location: "loc_A", timer: 0 },
    ]);
    const session = h.makeSession(`run-spectator-${process.pid}`, worldId, {
      dice: [20, 5],
      gmIntervalCycles: 1,
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions({ everyStep: false, beforeGm: false, afterGm: true, afterProse: false });

    h.llm.characterQueues["character:C1001"] = [buildDecision({ action: "击倒玩家" })];
    h.llm.gmQueue.push(
      buildAdjudication({
        events: [{ text: "@C0 阵亡，@C1001 幸存", tags: [] }],
        narrativity: "skip",
        deltas: [{ path: "characters.C0.alive", op: "=", value: false }],
        durations: [
          { cid: "C0", span: { min: 10 } },
          { cid: "C1001", span: { min: 10 } },
        ],
      }),
    );

    await session.handlePlayerInput("我倒下了");

    // GM 后暂停：C0 已死，C1001 仍有 timer=10
    assert.equal(session.pipelineInfo.playerAlive, false);
    assert.equal(session.pipelineInfo.phase, "await_character");
    assert.equal(charState(session, "C0").alive, false);
    assert.equal(charState(session, "C0").timer, null);
    assert.equal(charState(session, "C0").group, 0);
    assert.equal(charState(session, "C1001").timer, 10);
    assert.equal(charState(session, "C1001").group, 0);

    // 旁观模式下仍拒绝玩家输入
    await assert.rejects(
      () => session.handlePlayerInput("插话"),
      /主控角色已阵亡，无法继续行动：请回溯或结束本局/,
    );

    // 旁观继续推进存活 NPC；GM 将 C1001 也置死后全员无 timer → 进入 player_dead
    h.llm.characterQueues["character:C1001"] = [buildDecision({ action: "独自前行" })];
    h.llm.gmQueue.push(
      buildAdjudication({
        events: [{ text: "@C1001 随后遇难", tags: [] }],
        narrativity: "skip",
        deltas: [{ path: "characters.C1001.alive", op: "=", value: false }],
        durations: [{ cid: "C1001", span: { min: 10 } }],
      }),
    );
    await session.continuePipeline();

    assert.equal(session.pipelineInfo.playerAlive, false);
    assert.equal(session.pipelineInfo.phase, "player_dead");
  });

  it("状态直编致死（含频道中角色）自动触发频道/调度清理并重算 has_tag，支持复活与回溯还原", async () => {
    const worldId = `w-direct-death-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "连线者", location: "loc_B", timer: 100, channel: 3 },
    ]);
    const session = h.makeSession(`run-direct-death-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    await session.handlePlayerInput("等待一步"); // seq 1 (player)
    h.llm.gmQueue.push(
      buildAdjudication({
        events: [{ text: "风平浪静", tags: [] }],
        narrativity: "skip",
        durations: [{ cid: "C0", span: { min: 10 } }],
      }),
    );
    await session.continuePipeline(); // seq 2 (gm)

    const chars = structuredClone(session.getState().characters) as Record<string, Record<string, unknown>>;
    chars["C1001"]!["alive"] = { value: false, tags: [] };
    session.applyDirectEdit({ characters: chars });

    const dead = charState(session, "C1001");
    assert.equal(dead.alive, false);
    assert.equal(dead.timer, null);
    assert.equal(dead.channel, null);
    assert.equal(dead.group, 0);
    assert.deepEqual((dead.vars["has_tag"] as { value: string[] }).value, ["aud", "vis", "C1001", "loc_B"]);

    // 确认 rollbackTo(1) 可 100% 还原直编致死及其连带清理
    session.rollbackTo(1);
    const restored = charState(session, "C1001");
    assert.equal(restored.alive, true);
    assert.equal(restored.timer, 100);
    assert.equal(restored.channel, 3);
    assert.deepEqual((restored.vars["has_tag"] as { value: string[] }).value, ["aud", "vis", "C1001", "loc_B", "3"]);

    // 确认直编 revive（alive: true）也可直接恢复存活标志
    const chars2 = structuredClone(session.getState().characters) as Record<string, Record<string, unknown>>;
    chars2["C1001"]!["alive"] = { value: false, tags: [] };
    session.applyDirectEdit({ characters: chars2 });
    assert.equal(charState(session, "C1001").alive, false);

    const revivedChars = structuredClone(session.getState().characters) as Record<string, Record<string, unknown>>;
    revivedChars["C1001"]!["alive"] = { value: true, tags: [] };
    session.applyDirectEdit({ characters: revivedChars });
    assert.equal(charState(session, "C1001").alive, true);
  });
});
