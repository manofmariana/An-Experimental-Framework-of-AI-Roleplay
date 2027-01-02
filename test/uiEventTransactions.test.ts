/**
 * GAP-025 事务型界面事件与同构多轮 NPC 流程测试（application 套件，fake ChatPort）：
 * 1. workingset.ui_markers → Trigger contains(last(c.workingset).ui_markers, "open_shop")
 *    → 激活 persistent(location) 挂载事件，同地玩家与 NPC 可见；离地下降沿 while_true 撤回；
 * 2. immediate 独占打断事件：EXP 达标触发 immediate level_up，deriveNext 在时钟推进前立刻产出
 *    await_ui_event_player / await_ui_event_npc；普通玩家输入在玩家独占事件期间被拒绝；
 * 3. 多角色同时触发 immediate：生成两条独立 pending_ui_events，按“玩家优先 → NPC”顺序独立处理并提交；
 * 4. previewUiEventGenerate 零副作用预览（含附带 action）：不改 truth/revision、校验白名单与 maxCalls 配额、
 *    submitUiEventVars 校验 self.actions 合法性并支持 done:false 多轮与 summary 事件记录；
 * 5. executeNpcUiEventFlow 同构多轮：autoRun + call_generator → submit(done:false) → submit(done:true)，
 *    验证 uiEventBusy 进度广播（含 finally active:false）以及 maxRounds 安全上限。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { isPersistentUiEventVisibleTo } from "../src/application/actorEffects.js";
import { executeNpcUiEventFlow } from "../src/application/uiEventNpcFlow.js";
import type { UiEventBusyNotice } from "../src/display.js";
import { parseSys } from "../src/truth/sysStore.js";
import { ACTION_TYPE_CHILDREN, buildDecision, TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const TX_TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      shop_open: "boolean",
      actions: { array: { type: "action" } },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      exp: "number",
      coins: "number",
      atk: "number",
      skills: { array: { type: "skill" } },
      actions: { array: { type: "action" } },
    },
  },
  types: {
    ...TEST_VARS_TEMPLATE_RAW.types,
    action: { children: ACTION_TYPE_CHILDREN },
    skill: {
      children: {
        name: { valueType: "string", required: true },
        describe: "string",
        effects: "string",
        attachtags: "tag_object_list",
      },
    },
  },
};

function readVal(container: unknown, key: string): unknown {
  if (typeof container !== "object" || container === null) return undefined;
  const node = (container as Record<string, unknown>)[key];
  return typeof node === "object" && node !== null && "value" in node
    ? (node as { value: unknown }).value
    : node;
}

function writeWorldJson(h: SessionHarness, worldId: string, relPath: string, data: unknown): void {
  const full = path.join(h.assetsDir, worldId, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

function writeWorldHtml(h: SessionHarness, worldId: string, event: string): void {
  const full = path.join(h.assetsDir, worldId, "ui", `${event}.html`);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `<h1>${event}</h1>\n`, "utf-8");
}

describe("GAP-025 界面事件事务与同构 NPC 流程", () => {
  const h = new SessionHarness("airp-ui-event-tx-");

  it("workingset.ui_markers 触发 persistent(location) 挂载事件，同地共享且离地 while_true 撤回", async () => {
    const worldId = `tx-persistent-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          location: "集市",
          timer: 0,
          vars: { coins: 10, exp: 0, atk: 5, skills: [], actions: [] },
        },
        {
          id: "C1001",
          name: "商人",
          location: "集市",
          timer: 10,
          vars: { coins: 50, exp: 0, atk: 3, skills: [], actions: [] },
        },
      ],
      { varsTemplate: TX_TEMPLATE_RAW, world: { time: { clock: 0 }, shop_open: true, actions: [] } },
    );
    writeWorldHtml(h, worldId, "shop");
    writeWorldJson(h, worldId, "ui/events.json", {
      shop: {
        entry: "shop.html",
        title: "集市摊位",
        mode: "persistent",
        scope: "location",
        npc: {
          prompt: "你可以在摊位购买商品",
          allowedPaths: ["self.coins"],
        },
      },
    });
    writeWorldJson(h, worldId, "triggers.json", [
      {
        id: "t_open_shop",
        name: "打开摊位",
        bindings: [{ var: "c", source: "characters[*]" }],
        branches: [
          {
            conditions: [
              'contains(last(c.workingset).ui_markers, "open_shop")',
              'c.location.name == "集市"',
            ],
          },
        ],
        effects: [
          {
            type: "ui_event",
            event: "shop",
            mode: "persistent",
            scope: "location",
            lifecycle: "while_true",
            payload: { vendor: "${c.name}" },
          },
        ],
      },
    ]);

    const session = h.makeSession(`run-tx-persistent-${process.pid}`, worldId, {
      dice: [5, 20, 1, 1, 1, 1, 1, 1],
      gmIntervalCycles: 99,
    });
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    assert.equal(session.getUiEventContext().mountedEvents.length, 0);

    // 玩家轮次：提交含 ui_markers 的 JSON 决策
    await session.handlePlayerInput(
      JSON.stringify(
        buildDecision({
          action: "打开摊位",
          inner: "开始营业",
          ui_markers: ["open_shop"],
        }),
      ),
    );
    const pendingList = parseSys(h.worldSys(session)).pendingUiEvents;
    assert.equal(pendingList.length, 1);
    const mounted = pendingList[0]!;
    assert.equal(mounted.event, "shop");
    assert.equal(mounted.mode, "persistent");
    assert.equal(mounted.scope, "location");
    assert.equal(mounted.locationName, "集市");
    assert.equal(mounted.targetCid, undefined);

    // 同地玩家与 NPC 均可见
    const ctx = session.getUiEventContext();
    assert.equal(ctx.mountedEvents.length, 1);
    assert.equal(ctx.mountedEvents[0]?.title, "集市摊位");
    assert.equal(isPersistentUiEventVisibleTo(session["liveTruth"](), mounted, "C0"), true);
    assert.equal(isPersistentUiEventVisibleTo(session["liveTruth"](), mounted, "C1001"), true);

    // 玩家离开集市（直编 location）→ 触发器下降沿 while_true 自动撤回挂载
    const charsAfterMove = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    (charsAfterMove["C0"]!["location"] as Record<string, unknown>)["name"] = {
      value: "荒野",
      tags: [],
    };
    session.applyDirectEdit({ characters: charsAfterMove });
    assert.equal(session.getUiEventContext().mountedEvents.length, 0);
    assert.equal(parseSys(h.worldSys(session)).pendingUiEvents.length, 0);
  });

  it("immediate 独占打断与多角色并发：玩家优先 → NPC 自动多轮独立提交", async () => {
    const worldId = `tx-immediate-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          location: "擂台",
          timer: 10,
          vars: { coins: 10, exp: 0, atk: 5, skills: [], actions: [] },
        },
        {
          id: "C1001",
          name: "对手",
          location: "擂台",
          timer: 10,
          vars: { coins: 10, exp: 0, atk: 5, skills: [], actions: [] },
        },
      ],
      { varsTemplate: TX_TEMPLATE_RAW, world: { time: { clock: 0 }, shop_open: false, actions: [] } },
    );
    writeWorldHtml(h, worldId, "level_up");
    writeWorldJson(h, worldId, "ui/events.json", {
      level_up: {
        entry: "level_up.html",
        title: "升级加点",
        mode: "immediate",
        scope: "actor",
        npc: {
          prompt: "你的经验值已满，请分配属性点。",
          allowedPaths: ["self.atk"],
          maxRounds: 4,
        },
      },
    });
    writeWorldJson(h, worldId, "triggers.json", [
      {
        id: "t_level_up",
        name: "经验达标升级",
        bindings: [{ var: "c", source: "characters[*]" }],
        branches: [{ conditions: ["c.exp >= 100"] }],
        effects: [
          {
            type: "ui_event",
            event: "level_up",
            target: "c",
            mode: "immediate",
            scope: "actor",
          },
        ],
      },
    ]);

    const busyNotices: UiEventBusyNotice[] = [];
    const session = h.makeSession(`run-tx-immediate-${process.pid}`, worldId, {
      dice: [5, 20],
      gmIntervalCycles: 99,
      display: {
        agentStart() {},
        delta() {},
        reasoningDelta() {},
        agentEnd() {},
        summary() {},
        retry() {},
        uiEventBusy(notice: UiEventBusyNotice) {
          busyNotices.push(notice);
        },
      },
    });

    // 同时让 C0 和 C1001 经验达标（时钟仍为 0，两人 timer 均为 10）
    const chars = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    chars["C0"]!["exp"] = { value: 120, tags: [] };
    chars["C1001"]!["exp"] = { value: 150, tags: [] };
    session.applyDirectEdit({ characters: chars });

    // 时钟未推进，立刻进入 await_ui_event_player（玩家优先）
    assert.equal(session.pipelineInfo.phase, "await_ui_event_player");
    assert.equal(readVal(session.getState().world["time"], "clock"), 0);
    const playerImm = session.getUiEventContext().activeImmediate;
    assert.ok(playerImm !== null);
    assert.equal(playerImm.event, "level_up");
    assert.equal(playerImm.mode, "immediate");

    // 独占事件期间拒绝普通玩家对话输入
    await assert.rejects(
      () => session.handlePlayerInput("我想先走开"),
      /当前有独占界面事件待完成，请先在弹窗中处理/,
    );

    // 提交玩家升级 → 立刻切换到 await_ui_event_npc
    const playerSubmit = session.submitUiEventVars(
      "level_up",
      { "player.atk": 9 },
      { pendingId: playerImm.id, done: true, summary: "主角提升了攻击力" },
    );
    assert.equal(playerSubmit.done, true);
    assert.equal(session.pipelineInfo.phase, "await_ui_event_npc");
    assert.equal(
      session.getEvents().some((ev) => ev.content.value.includes("主角提升了攻击力")),
      true,
    );

    // continuePipeline 自动运行 NPC 独占多轮流程，并在完成后回归常规调度
    h.llm.characterQueues["character:C1001:ui_event:level_up"] = [
      {
        action: "submit",
        vars: { "self.atk": 12 },
        done: true,
        summary: "对手强化了攻击",
      },
    ];
    await session.continuePipeline();
    assert.equal(parseSys(h.worldSys(session)).pendingUiEvents.length, 0);
    assert.equal(readVal(session.getState().characters["C1001"], "atk"), 12);
    assert.equal(busyNotices.some((n) => n.active === true && n.cid === "C1001"), true);
    assert.equal(busyNotices[busyNotices.length - 1]?.active, false);
    assert.notEqual(session.pipelineInfo.phase, "await_ui_event_player");
    assert.notEqual(session.pipelineInfo.phase, "await_ui_event_npc");
  });

  it("previewUiEventGenerate 零副作用预览（含 action）+ 配额/白名单 + self.actions 校验与 done:false", async () => {
    const worldId = `tx-preview-gen-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          vars: { coins: 100, exp: 0, atk: 5, skills: [], actions: [] },
        },
      ],
      { varsTemplate: TX_TEMPLATE_RAW, world: { time: { clock: 0 }, shop_open: true, actions: [] } },
    );
    writeWorldHtml(h, worldId, "learn_skill");
    writeWorldJson(h, worldId, "ui/events.json", {
      learn_skill: {
        entry: "learn_skill.html",
        title: "领悟新技能",
        mode: "immediate",
        scope: "actor",
        generators: {
          skill_draft: {
            id: "skill_draft",
            typeName: "skill",
            targetPath: "self.skills",
            defaultCount: 1,
            maxCount: 2,
            withAction: true,
            maxCalls: 2,
          },
        },
      },
    });
    writeWorldJson(h, worldId, "triggers.json", [
      {
        id: "t_learn",
        name: "领悟",
        branches: [{ conditions: ["world.time.clock >= 0"] }],
        effects: [
          { type: "ui_event", event: "learn_skill", target: "characters.C0", mode: "immediate" },
        ],
      },
    ]);

    const session = h.makeSession(`run-tx-preview-${process.pid}`, worldId, {
      dice: [5, 20],
      gmIntervalCycles: 99,
    });
    session.applyDirectEdit({
      world: { ...session.getState().world, shop_open: { value: true, tags: [] } },
    });
    const revBefore = session.revision;
    const pendingId = session.getUiEventContext().activeImmediate!.id;

    // 未知生成器拒调用
    await assert.rejects(
      () => session.previewUiEventGenerate({ event: "learn_skill", generator: "unknown_gen", pendingId }),
      /未配置生成器/,
    );

    const validAction = {
      id: "fire_slash",
      name: "烈焰斩",
      description: "挥出火焰斩击",
      group: false,
      inputs: [],
      stages: [{ id: "hit", scope: "once", vars: [], ops: [], notice: "{actor} 释放烈焰斩" }],
      notice: "释放烈焰斩",
    };
    const skillPayload = {
      items: [
        {
          instance: { name: "烈焰斩", describe: "炽热刀法", effects: "造成灼烧", attachtags: [] },
          action: validAction,
        },
      ],
    };
    h.llm.skillQueues["skill:C0"] = [skillPayload, skillPayload];

    // 第一次预览生成（含 action）
    const gen1 = await session.previewUiEventGenerate({
      event: "learn_skill",
      generator: "skill_draft",
      pendingId,
      spec: "火焰剑法",
      previewVars: { "player.atk": 20 },
    });
    assert.equal(gen1.remainingCalls, 1);
    assert.equal(gen1.items.length, 1);
    assert.deepEqual(gen1.items[0]?.instance["name"], { value: "烈焰斩", tags: [] });
    assert.equal(gen1.items[0]?.action?.id, "fire_slash");
    // 零副作用：live truth 与 revision 完全未变
    assert.equal(session.revision, revBefore);
    assert.equal(readVal(session.getState().characters["C0"], "atk"), 5);
    assert.deepEqual(readVal(session.getState().characters["C0"], "skills"), []);

    // 第二次调用耗尽配额
    const gen2 = await session.previewUiEventGenerate({
      event: "learn_skill",
      generator: "skill_draft",
      pendingId,
    });
    assert.equal(gen2.remainingCalls, 0);
    await assert.rejects(
      () => session.previewUiEventGenerate({ event: "learn_skill", generator: "skill_draft", pendingId }),
      /调用次数已达上限/,
    );

    // 提交非法 self.actions 必须被拒绝
    assert.throws(() =>
      session.submitUiEventVars(
        "learn_skill",
        { "self.actions": [{ id: "bad", name: "" }] },
        { pendingId },
      ),
    );
    assert.equal(session.revision, revBefore);

    // done: false 提交阶段变更保留事件，再 done: true 提交合法技能与动作
    const stage1 = session.submitUiEventVars(
      "learn_skill",
      { "player.coins": 80 },
      { pendingId, done: false, summary: "消耗学费" },
    );
    assert.equal(stage1.done, false);
    assert.ok(session.getUiEventContext().activeImmediate !== null);

    const stage2 = session.submitUiEventVars(
      "learn_skill",
      {
        "self.skills": [{ name: "烈焰斩", describe: "炽热刀法", effects: "造成灼烧", attachtags: [] }],
        "self.actions": [validAction],
      },
      { pendingId, done: true, summary: "学会烈焰斩" },
    );
    assert.equal(stage2.done, true);
    assert.equal(session.getUiEventContext().activeImmediate, null);
  });

  it("executeNpcUiEventFlow：autoRun + call_generator → submit(done:false) → submit(done:true) 及 maxRounds 兜底", async () => {
    const worldId = `tx-npc-flow-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 10,
          vars: { coins: 10, exp: 0, atk: 5, skills: [], actions: [] },
        },
        {
          id: "C1001",
          name: "剑客",
          timer: 10,
          vars: { coins: 20, exp: 0, atk: 5, skills: [], actions: [] },
        },
      ],
      { varsTemplate: TX_TEMPLATE_RAW, world: { time: { clock: 0 }, shop_open: true, actions: [] } },
    );
    writeWorldHtml(h, worldId, "npc_forge");
    writeWorldJson(h, worldId, "ui/events.json", {
      npc_forge: {
        entry: "npc_forge.html",
        title: "闭关悟道",
        mode: "immediate",
        scope: "actor",
        npc: {
          prompt: "先参考候选，再分两阶段提交结果。",
          allowedPaths: ["self.atk", "self.coins"],
          maxRounds: 4,
        },
        generators: {
          idea: {
            id: "idea",
            typeName: "skill",
            targetPath: "self.skills",
            autoRun: true,
            maxCalls: 3,
            npcMaxCalls: 2,
          },
        },
      },
    });
    writeWorldJson(h, worldId, "triggers.json", [
      {
        id: "t_npc_forge",
        name: "闭关",
        branches: [{ conditions: ["world.time.clock >= 0"] }],
        effects: [
          { type: "ui_event", event: "npc_forge", target: "characters.C1001", mode: "immediate" },
        ],
      },
    ]);

    const session = h.makeSession(`run-tx-npc-flow-${process.pid}`, worldId, {
      dice: [5, 20],
      gmIntervalCycles: 99,
    });
    session.applyDirectEdit({
      world: { ...session.getState().world, shop_open: { value: true, tags: [] } },
    });
    const pending = parseSys(h.worldSys(session)).pendingUiEvents[0]!;
    const progress: UiEventBusyNotice[] = [];
    const previewCalls: string[] = [];

    // 模拟 LLM 序列：第 1 轮 call_generator → 第 2 轮 submit(done:false) → 第 3 轮 submit(done:true)
    h.llm.characterQueues["character:C1001:ui_event:npc_forge"] = [
      { action: "call_generator", generator: "idea", spec: "更快" },
      { action: "submit", vars: { "self.coins": 5 }, done: false, summary: "投入灵石" },
      { action: "submit", vars: { "self.atk": 15 }, done: true, summary: "悟道完成" },
    ];

    const res = await executeNpcUiEventFlow({
      pending,
      cid: "C1001",
      name: "剑客",
      seq: 1,
      character: session["character"],
      getTruth: () => session["liveTruth"](),
      buildHost: (truth) =>
        session["contexts"].for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 }),
      previewGenerate: async (genId) => {
        previewCalls.push(genId);
        return {
          event: "npc_forge",
          generator: genId,
          items: [{ instance: { name: `候选_${previewCalls.length}` } }],
          remainingCalls: Math.max(0, 2 - previewCalls.length),
        };
      },
      commitSubmit: (vars, opts) => {
        session.submitUiEventVars("npc_forge", vars, {
          pendingId: pending.id,
          done: opts.done,
          ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
          actorCid: "C1001",
          actorPrefix: "self",
          allowedPaths: ["self.atk", "self.coins"],
          skipBusyCheck: true,
        });
      },
      commitDismiss: (opts) => {
        session.submitUiEventVars("npc_forge", undefined, {
          dismiss: true,
          pendingId: pending.id,
          ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
          actorCid: "C1001",
          skipBusyCheck: true,
        });
      },
      onProgress: (notice) => progress.push(notice),
      signal: new AbortController().signal,
    });

    assert.equal(res.outcome, "submitted");
    assert.equal(res.roundsUsed, 3);
    // autoRun + 第 1 轮显式 call_generator = 2 次预览调用
    assert.deepEqual(previewCalls, ["idea", "idea"]);
    assert.equal(readVal(session.getState().characters["C1001"], "coins"), 5);
    assert.equal(readVal(session.getState().characters["C1001"], "atk"), 15);
    assert.equal(progress[0]?.phase, "generating");
    assert.equal(progress[progress.length - 1]?.active, false);

    // 验证 maxRounds 安全上限：持续 submit(done:false) 自动 dismiss
    const capPending = { ...pending, id: "C1001::npc_forge::cap::", generateCalls: { idea: 2 } };
    let dismissedSummary: string | undefined;
    h.llm.characterQueues["character:C1001:ui_event:npc_forge"] = [
      { action: "submit", vars: { "self.atk": 16 }, done: false },
      { action: "submit", vars: { "self.atk": 17 }, done: false },
      { action: "submit", vars: { "self.atk": 18 }, done: false },
      { action: "submit", vars: { "self.atk": 19 }, done: false },
    ];
    const capRes = await executeNpcUiEventFlow({
      pending: capPending,
      cid: "C1001",
      name: "剑客",
      seq: 2,
      character: session["character"],
      getTruth: () => session["liveTruth"](),
      buildHost: (truth) =>
        session["contexts"].for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 }),
      previewGenerate: async () => ({ event: "npc_forge", generator: "idea", items: [], remainingCalls: 0 }),
      commitSubmit: () => {},
      commitDismiss: (opts) => {
        dismissedSummary = opts.summary;
      },
      signal: new AbortController().signal,
    });
    assert.equal(capRes.outcome, "max_rounds");
    assert.equal(capRes.roundsUsed, 4);
    assert.equal(dismissedSummary, "达到最大轮次自动结束");
  });
});
