/**
 * NPC / 玩家界面事件完整活动轮次闭环（application 套件，fake ChatPort）：
 * - NPC 非自己行动轮不触发；进入自己行动轮时通过 {{pending_ui_events}} 注入 prompt/payload/上下文切片/白名单/返回语法；
 * - 漏答被 validateDecision 拒绝并携带错误重试，重试提交 vars 后保留 tags 外壳、同步改 self.* + world.* 并级联重算、清空待办；
 * - 越权/程序字段/公式字段响应整包拒绝且零脏写（含 LLM 重试耗尽后的步回滚）；
 * - 显式 dismiss: true 放弃成功且变量不变；
 * - rollbackTo 回溯到 NPC 步之前，待办与被改写变量 100% 还原；
 * - 玩家绑定事件在非 await_player 步不推 uiEvents，进入玩家常规轮后随 uiEvents 与上下文下发，
 *   未处理前 stepPlayer 拒行，提交 vars 或 dismiss 后放行。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import type { CommitNotice } from "../src/application/transitionProjection.js";
import { buildDecision as decision, TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const sh = (value: unknown) => ({ value, tags: [] as never[] });

const FLOW_TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      hp: "number",
      score: { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } },
      tasks: {
        map: {
          children: { id: "string", status: "string", reward: "number" },
        },
      },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      items: { array: { children: { name: "string", count: "number" } } },
      grade: "string",
    },
  },
  types: TEST_VARS_TEMPLATE_RAW.types,
};

const NPC_PROMPT = "你收到一个任务界面事件，请根据可见上下文提交结果或放弃。";
const NPC_RETURN_SYNTAX = {
  description: "请在 ui_event_responses 中按说明回应。",
  example: { event: "npc_task", vars: { "self.grade": "A" } },
};
const DEFAULT_ALLOWED_PATHS = ["self.items", "self.grade", "world.tasks.q1.status", "world.hp"];

function setupNpcWorld(
  h: SessionHarness,
  worldId: string,
  options?: { allowedPaths?: string[]; returnSyntax?: unknown; prompt?: string },
): void {
  h.setupWorld(
    worldId,
    [
      {
        id: "C0",
        name: "玩家",
        location: "loc_A",
        timer: 0,
        isPlayer: true,
        vars: { attachtags: ["vis"], grade: "C" },
      },
      {
        id: "C1001",
        name: "甲",
        location: "loc_A",
        timer: 0,
        vars: {
          attachtags: ["vis"],
          grade: "F",
          items: [
            { name: "木剑", count: 1 },
            { name: "药草", count: 2 },
          ],
        },
      },
    ],
    {
      varsTemplate: FLOW_TEMPLATE_RAW,
      world: {
        hp: sh(10),
        score: sh(20),
        tasks: { q1: { id: sh("q1"), status: { value: "open", tags: [["vis"]] }, reward: sh(0) } },
      },
    },
  );
  const dir = h.assetsDir;
  const worldDir = path.join(dir, worldId);
  const uiDir = path.join(worldDir, "ui");
  fs.mkdirSync(uiDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, "npc_task.html"), "<!doctype html><html></html>\n");
  fs.writeFileSync(
    path.join(uiDir, "events.json"),
    JSON.stringify(
      {
        npc_task: {
          entry: "npc_task.html",
          title: "任务提交",
          npc: {
            prompt: options?.prompt ?? NPC_PROMPT,
            contextPaths: ["world.tasks", "world.hp", "self.items", "self.grade"],
            allowedPaths: options?.allowedPaths ?? DEFAULT_ALLOWED_PATHS,
            returnSyntax: options?.returnSyntax ?? NPC_RETURN_SYNTAX,
          },
        },
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(worldDir, "triggers.json"),
    JSON.stringify(
      [
        {
          id: "t_npc",
          name: "t_npc",
          branches: [{ conditions: ["world.hp == 10"] }],
          effects: [
            {
              type: "ui_event",
              event: "npc_task",
              target: "characters.C1001",
              payload: { taskId: "q1", hp: "${world.hp}", note: "请处理" },
            },
          ],
        },
      ],
      null,
      2,
    ) + "\n",
  );
}

function setupPlayerWorld(h: SessionHarness, worldId: string): void {
  h.setupWorld(
    worldId,
    [
      {
        id: "C0",
        name: "玩家",
        location: "loc_A",
        timer: 0,
        isPlayer: true,
        vars: { attachtags: ["vis"], grade: "C" },
      },
      {
        id: "C1001",
        name: "甲",
        location: "loc_A",
        timer: 0,
        vars: { attachtags: ["vis"], grade: "F", items: [{ name: "木剑", count: 1 }] },
      },
    ],
    {
      varsTemplate: FLOW_TEMPLATE_RAW,
      world: {
        hp: sh(10),
        score: sh(20),
        tasks: { q1: { id: sh("q1"), status: sh("open"), reward: sh(0) } },
      },
    },
  );
  const worldDir = path.join(h.assetsDir, worldId);
  const uiDir = path.join(worldDir, "ui");
  fs.mkdirSync(uiDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, "player_evt.html"), "<!doctype html><html></html>\n");
  fs.writeFileSync(
    path.join(uiDir, "events.json"),
    JSON.stringify({ player_evt: { entry: "player_evt.html", title: "玩家事件" } }, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(worldDir, "triggers.json"),
    JSON.stringify(
      [
        {
          id: "t_player",
          name: "t_player",
          branches: [{ conditions: ["characters.C0.acted == true"] }],
          effects: [
            {
              type: "ui_event",
              event: "player_evt",
              target: "characters.C0",
              payload: { note: "玩家可处理" },
            },
          ],
        },
      ],
      null,
      2,
    ) + "\n",
  );
}

function worldTree(session: GameSession): Record<string, unknown> {
  return session.getState().world as unknown as Record<string, unknown>;
}

function charTree(session: GameSession, cid: string): Record<string, unknown> {
  return (session.getState().characters as Record<string, Record<string, unknown>>)[cid]!;
}

function val(node: unknown): unknown {
  return typeof node === "object" && node !== null && "value" in node
    ? (node as { value: unknown }).value
    : node;
}

function unwrap(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => unwrap(item));
  if (typeof node === "object" && node !== null) {
    if ("value" in node && "tags" in node) return unwrap((node as { value: unknown }).value);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
      out[key] = unwrap(entry);
    }
    return out;
  }
  return node;
}

const pendingOf = (h: SessionHarness, session: GameSession): unknown[] =>
  h.worldSys(session)["pending_ui_events"] as unknown[];

describe("NPC 绑定界面事件：注入、漏答重试落账、级联与回溯", () => {
  const h = new SessionHarness("airp-npc-ui-flow-");
  const llm = h.llm;

  it("非自己行动轮不注入；进入自己行动轮注入完整待办；漏答触发重试并成功落账清空待办；回溯完整还原", async () => {
    const worldId = `w-npc-ui-1-${process.pid}`;
    setupNpcWorld(h, worldId, {
      allowedPaths: ["self.items", "self.grade", "world.tasks.*", "world.hp"],
    });
    const runId = `run-npc-ui-1-${process.pid}`;
    const session = h.makeSession(runId, worldId, { dice: [5, 20], gmIntervalCycles: 99 });
    llm.characterQueues["character:C1001"] = [
      decision({ action: "整理行囊", inner: "先观察", dialogue: "稍等。" }), // seq1
      decision({ action: "忘了回应", inner: "……" }), // seq3 首次尝试：漏答
      decision({
        action: "提交任务结果",
        inner: "交付回执",
        ui_event_responses: [
          {
            event: "npc_task",
            vars: {
              "self.items": [{ name: "回执", count: 1 }],
              "self.grade": "A",
              "world.tasks.q1.status": "done",
              "world.hp": 20,
            },
          },
        ],
      }),
    ];

    assert.equal(session.pipelineInfo.phase, "await_character");
    await session.continuePipeline(); // seq1：C1001（此时无待办注入）
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(h.callsText("character:C1001", 1).includes("界面事件：npc_task"), false);
    const pendingAfterSeq1 = pendingOf(h, session) as Array<Record<string, unknown>>;
    assert.equal(pendingAfterSeq1.length, 1);
    assert.equal(pendingAfterSeq1[0]?.["id"], "C1001::npc_task::t_npc::");
    assert.equal(pendingAfterSeq1[0]?.["targetCid"], "C1001");

    // seq2 玩家行动 → seq3 C1001 进入自己的行动轮：首次漏答 → 重试 → 提交成功
    await session.handlePlayerInput(JSON.stringify({ inner: "等待", dialogue: "继续" }));
    assert.equal(session.pipelineInfo.phase, "await_player");

    const seq3Calls = h.calls.filter(
      (call) => call.agent === "character:C1001" && call.seq === 3,
    );
    assert.equal(seq3Calls.length, 2, "漏答后必须由结构化激活重试一次");
    const promptText = h.callsText("character:C1001", 3);
    assert.ok(promptText.includes("### 界面事件：npc_task（任务提交）"));
    assert.ok(promptText.includes(NPC_PROMPT));
    assert.ok(promptText.includes('"taskId":"q1"'));
    assert.ok(promptText.includes('"note":"请处理"'));
    assert.ok(promptText.includes('"self.grade":"F"'));
    assert.ok(promptText.includes('"name":"木剑"'));
    assert.ok(promptText.includes('"status":"open"'));
    assert.equal(promptText.includes('"self.grade":"C"'), false, "不得泄露其他角色树");
    assert.ok(promptText.includes("允许写入路径白名单：self.items、self.grade、world.tasks.*、world.hp"));
    assert.ok(promptText.includes(`返回语法提示：${NPC_RETURN_SYNTAX.description}`));
    assert.ok(promptText.includes(`返回示例：${JSON.stringify(NPC_RETURN_SYNTAX.example)}`));
    assert.ok(promptText.includes("ui_event_responses"));
    const retryTail = seq3Calls[1]!.messages.at(-1)?.content ?? "";
    assert.ok(retryTail.includes("你上一次的输出未通过校验："));
    assert.ok(retryTail.includes("存在未处理的待办界面事件（npc_task）"));
    assert.ok(retryTail.includes("不允许漏答"));

    // 提交成功：待办清空，self.* + world.* 同时落账，tags 外壳保留，派生公式级联重算
    assert.deepEqual(pendingOf(h, session), []);
    const world = worldTree(session);
    assert.equal(val(world["hp"]), 20);
    assert.equal(val(world["score"]), 40, "score = hp * 2 级联重算");
    const tasks = world["tasks"] as Record<string, Record<string, unknown>>;
    assert.equal(val(tasks["q1"]?.["status"]), "done");
    assert.deepEqual((tasks["q1"]?.["status"] as { tags?: unknown }).tags, [["vis"]], "末端 tags 外壳保留");
    assert.equal(val(tasks["q1"]?.["reward"]), 0);
    const c1001 = charTree(session, "C1001");
    assert.equal(val(c1001["grade"]), "A");
    assert.deepEqual(unwrap(c1001["items"]), [{ name: "回执", count: 1 }]);
    assert.equal(val(charTree(session, "C0")["grade"]), "C", "他人角色树未被改动");

    const step3 = [...session.getArchive(), session.getPipelineCurrent()].find(
      (entry) => entry?.seq === 3,
    );
    assert.ok(step3 != null);
    const effectPaths = (step3.changes?.effects ?? []).map((change) => change.path);
    assert.ok(effectPaths.includes("sys.pending_ui_events"));
    assert.ok(effectPaths.includes("world.hp"));
    assert.ok(effectPaths.includes("world.score"));
    assert.ok(effectPaths.includes("world.tasks.q1.status"));
    assert.ok(effectPaths.includes("characters.C1001.grade"));
    assert.ok(effectPaths.some((p) => p.startsWith("characters.C1001.items.")));

    // 回溯到该 NPC 步之前（seq2 完成处）：待办与被改写变量 100% 还原
    session.rollbackTo(2);
    const restoredPending = pendingOf(h, session) as Array<Record<string, unknown>>;
    assert.equal(restoredPending.length, 1);
    assert.equal(restoredPending[0]?.["id"], "C1001::npc_task::t_npc::");
    assert.deepEqual(restoredPending[0]?.["payload"], { taskId: "q1", hp: "10", note: "请处理" });
    const rolledWorld = worldTree(session);
    assert.equal(val(rolledWorld["hp"]), 10);
    assert.equal(val(rolledWorld["score"]), 20);
    const rolledTasks = rolledWorld["tasks"] as Record<string, Record<string, unknown>>;
    assert.equal(val(rolledTasks["q1"]?.["status"]), "open");
    assert.deepEqual((rolledTasks["q1"]?.["status"] as { tags?: unknown }).tags, [["vis"]]);
    const rolledC1001 = charTree(session, "C1001");
    assert.equal(val(rolledC1001["grade"]), "F");
    assert.deepEqual(unwrap(rolledC1001["items"]), [
      { name: "木剑", count: 1 },
      { name: "药草", count: 2 },
    ]);
    assert.equal(session.pipelineInfo.phase, "await_character");
  });

  it("NPC 显式 dismiss: true 放弃成功：消费待办且变量不变", async () => {
    const worldId = `w-npc-ui-2-${process.pid}`;
    setupNpcWorld(h, worldId);
    const runId = `run-npc-ui-2-${process.pid}`;
    const session = h.makeSession(runId, worldId, { dice: [5, 20], gmIntervalCycles: 99 });
    llm.characterQueues["character:C1001"] = [
      decision({ action: "整理行囊", inner: "先观察" }),
      decision({
        action: "放弃任务",
        inner: "暂不提交",
        ui_event_responses: [{ event: "npc_task", dismiss: true }],
      }),
    ];
    await session.continuePipeline();
    await session.handlePlayerInput(JSON.stringify({ inner: "等待", dialogue: "继续" }));

    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(pendingOf(h, session), []);
    const world = worldTree(session);
    assert.equal(val(world["hp"]), 10);
    assert.equal(val(world["score"]), 20);
    assert.equal(val((world["tasks"] as Record<string, Record<string, unknown>>)["q1"]?.["status"]), "open");
    const c1001 = charTree(session, "C1001");
    assert.equal(val(c1001["grade"]), "F");
    assert.deepEqual(unwrap(c1001["items"]), [
      { name: "木剑", count: 1 },
      { name: "药草", count: 2 },
    ]);
    const step3 = [...session.getArchive(), session.getPipelineCurrent()].find(
      (entry) => entry?.seq === 3,
    );
    assert.ok(step3 != null);
    const effectPaths = (step3?.changes?.effects ?? []).map((change) => change.path);
    assert.ok(effectPaths.includes("sys.pending_ui_events"));
    assert.equal(effectPaths.includes("world.hp"), false);
    assert.equal(effectPaths.includes("characters.C1001.grade"), false);
  });

  it("NPC 越权写入 allowedPaths 之外路径：整包拒绝并重试耗尽，零脏写", async () => {
    const worldId = `w-npc-ui-3-${process.pid}`;
    setupNpcWorld(h, worldId);
    const runId = `run-npc-ui-3-${process.pid}`;
    const session = h.makeSession(runId, worldId, { dice: [5, 20], gmIntervalCycles: 99 });
    const invalid = decision({
      action: "越权提交",
      inner: "篡改奖励",
      ui_event_responses: [
        {
          event: "npc_task",
          vars: { "world.tasks.q1.reward": 99 },
        },
      ],
    });
    llm.characterQueues["character:C1001"] = [
      decision({ action: "整理行囊", inner: "先观察" }),
      invalid,
      invalid,
    ];
    await session.continuePipeline();
    await assert.rejects(
      () => session.handlePlayerInput(JSON.stringify({ inner: "等待", dialogue: "继续" })),
      /allowedPaths|重试后仍失败/,
    );
    const seq3Calls = h.calls.filter(
      (call) => call.agent === "character:C1001" && call.seq === 3,
    );
    assert.equal(seq3Calls.length, 2);
    const retryTail = seq3Calls[1]!.messages.at(-1)?.content ?? "";
    assert.ok(retryTail.includes("allowedPaths"));

    // 失败步回滚到 seq2 完成态：待办仍在，所有变量零脏写
    const pending = pendingOf(h, session) as Array<Record<string, unknown>>;
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.["id"], "C1001::npc_task::t_npc::");
    const world = worldTree(session);
    assert.equal(val(world["hp"]), 10);
    assert.equal(val(world["score"]), 20);
    assert.equal(val((world["tasks"] as Record<string, Record<string, unknown>>)["q1"]?.["reward"]), 0);
    const c1001 = charTree(session, "C1001");
    assert.equal(val(c1001["grade"]), "F");
    assert.deepEqual(unwrap(c1001["items"]), [
      { name: "木剑", count: 1 },
      { name: "药草", count: 2 },
    ]);
  });
});

describe("玩家绑定界面事件：下发时机、未处理拒行与提交/放弃放行", () => {
  const h = new SessionHarness("airp-player-ui-flow-");
  const llm = h.llm;

  function playerSession(worldId: string, runId: string) {
    setupPlayerWorld(h, worldId);
    const session = h.makeSession(runId, worldId, { dice: [5, 20], gmIntervalCycles: 99 });
    llm.characterQueues["character:C1001"] = [
      decision({ action: "甲先行动", inner: "先手" }),
      decision({ action: "甲继续行动", inner: "跟进" }),
    ];
    const notices: CommitNotice[] = [];
    session.onCommit = (notice) => notices.push(notice);
    return { session, notices };
  }

  async function driveToPending(session: GameSession): Promise<void> {
    await session.continuePipeline(); // seq1 C1001：非玩家轮，触发条件不成立
    await session.handlePlayerInput(JSON.stringify({ inner: "行动", dialogue: "我行动" }));
    assert.equal(session.pipelineInfo.phase, "await_player");
  }

  it("非 await_player 步触发不推 uiEvents；推进到玩家常规轮后随 uiEvents 与上下文下发；未处理拒行；提交 vars 放行", async () => {
    const worldId = `w-player-ui-1-${process.pid}`;
    const runId = `run-player-ui-1-${process.pid}`;
    const { session, notices } = playerSession(worldId, runId);
    await driveToPending(session);

    assert.equal(notices.length, 3, "seq1、seq2（玩家步触发待办）、seq3（推进到玩家轮）各一次提交");
    const seq2Notice = notices[1]!;
    assert.equal(
      seq2Notice.uiEvents?.some((item) => item.event === "player_evt") ?? false,
      false,
      "非 await_player 提交点不得下发玩家绑定事件",
    );
    const delivered = notices[2]!.uiEvents?.find((item) => item.event === "player_evt");
    assert.ok(delivered !== undefined, "推进到玩家常规轮后随 uiEvents 下发");
    assert.equal(delivered.pendingId, "C0::player_evt::t_player::");
    assert.equal(delivered.targetCid, "C0");
    assert.deepEqual(delivered.payload, { note: "玩家可处理" });
    assert.equal(delivered.triggerId, "t_player");

    const context = session.getUiEventContext();
    assert.equal(context.pendingUiEvents.length, 1);
    assert.equal(context.pendingUiEvents[0]?.event, "player_evt");
    assert.equal(context.pendingUiEvents[0]?.pendingId, "C0::player_evt::t_player::");
    assert.equal(context.pendingUiEvents[0]?.targetCid, "C0");

    // 未处理前玩家行动被拒绝
    const before = session.revision;
    await assert.rejects(
      () => session.handlePlayerInput(JSON.stringify({ inner: "尝试继续", dialogue: "再行动" })),
      /当前有未处理的待办界面事件（player_evt），请先提交或放弃后再继续行动/,
    );
    assert.equal(session.revision, before);
    assert.equal(pendingOf(h, session).length, 1);

    // 错误 pendingId 拒绝且零改动
    assert.throws(
      () =>
        session.submitUiEventVars(
          "player_evt",
          { "player.grade": "B" },
          { pendingId: "C0::player_evt::other::" },
        ),
      /待处理的界面事件不存在或已处理/,
    );
    assert.equal(session.revision, before);

    // 不传 pendingId：按 event 移除首条待处理项并落账 player.* / world.*
    const res = session.submitUiEventVars("player_evt", {
      "player.grade": "A",
      "world.hp": 15,
    });
    assert.deepEqual(res, {
      event: "player_evt",
      changedPaths: ["player.grade", "world.hp"],
      dismissed: false,
      done: true,
    });
    assert.ok(session.revision > before);
    assert.deepEqual(pendingOf(h, session), []);
    assert.deepEqual(session.getUiEventContext().pendingUiEvents, []);
    assert.equal(val(charTree(session, "C0")["grade"]), "A");
    assert.equal(val(worldTree(session)["hp"]), 15);
    assert.equal(val(worldTree(session)["score"]), 30);

    // 处理后正常放行
    await session.handlePlayerInput(JSON.stringify({ inner: "继续", dialogue: "处理完毕" }));
  });

  it("显式 dismiss: true（携带 pendingId）放弃成功、变量不变且放行；无匹配待办时放弃报错", async () => {
    const worldId = `w-player-ui-2-${process.pid}`;
    const runId = `run-player-ui-2-${process.pid}`;
    const { session } = playerSession(worldId, runId);
    await driveToPending(session);

    const pending = pendingOf(h, session) as Array<Record<string, unknown>>;
    assert.equal(pending.length, 1);
    const pendingId = pending[0]!["id"] as string;
    assert.equal(pendingId, "C0::player_evt::t_player::");
    const before = session.revision;

    assert.throws(
      () =>
        session.submitUiEventVars("player_evt", undefined, {
          dismiss: true,
          pendingId: "wrong-pending-id",
        }),
      /待处理的界面事件不存在或已处理/,
    );
    assert.equal(session.revision, before);

    const res = session.submitUiEventVars("player_evt", undefined, {
      dismiss: true,
      pendingId,
    });
    assert.deepEqual(res, { event: "player_evt", changedPaths: [], dismissed: true, done: true });
    assert.ok(session.revision > before);
    assert.deepEqual(pendingOf(h, session), []);
    assert.equal(val(charTree(session, "C0")["grade"]), "C");
    assert.equal(val(worldTree(session)["hp"]), 10);
    assert.equal(val(worldTree(session)["score"]), 20);

    assert.throws(
      () => session.submitUiEventVars("player_evt", undefined, { dismiss: true }),
      /未找到可放弃的待处理界面事件/,
    );

    // 处理后正常放行
    await session.handlePlayerInput(JSON.stringify({ inner: "继续", dialogue: "已放弃" }));
  });
});
