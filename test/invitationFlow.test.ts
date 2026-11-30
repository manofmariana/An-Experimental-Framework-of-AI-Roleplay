import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { buildAdjudication as gmPkg, buildDecision as decision } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 多人邀请集成（application）：
// InvitationProjection 增量/重建在 GameSession 各提交路径上的行为。
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-invite-flow-");
const llm = h.llm;
const calls = llm.port.calls;
const setupWorld = h.setupWorld.bind(h);
const charState = h.charState.bind(h);

function makeSession(
  runId: string,
  worldId: string,
  dice: number[],
  gm: Record<string, unknown>[],
): GameSession {
  return h.makeSession(runId, worldId, { dice, gm, gmIntervalCycles: 1 });
}

/** 全部步（archive + current）中携带邀请上下文的应答步。 */
function invitationSteps(session: GameSession): { seq: number; kind: string }[] {
  return [...session.getArchive(), ...(session.getPipelineCurrent() !== null ? [session.getPipelineCurrent()!] : [])]
    .filter((e) => (e.result as { invitation?: unknown } | null)?.invitation !== undefined)
    .map((e) => ({ seq: e.seq, kind: e.kind }));
}

function stepKinds(session: GameSession): string[] {
  return [...session.getArchive(), session.getPipelineCurrent()!].map((e) => `${e.seq}:${e.kind}`);
}

describe("多人邀请：多目标按序应答（先攻降序 + CID 升序），接受/拒绝混合每人只应答一次", () => {
  it("两目标异地同组：先攻高者先应答（contact 目标列表顺序无关）；接受入组 / 拒绝还原", async () => {
    const worldId = `w-if1-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      {
        id: "C1001",
        name: "甲",
        location: "loc_A",
        timer: 0,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["C0", "C1002", "C1003"] }],
      },
      { id: "C1002", name: "乙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1003", name: "丙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
    ]);
    const runId = `run-if1-${process.pid}`;
    // 开局先攻：C0=10，C1001=25（组 1）；C1002=13，C1003=20（组 2）；
    // seq2 GM 前良恶/程度 4 骰（50×4，仅进提示词）+ GM 后休眠组 g2（C1002/C1003，timer 60）评估 1 骰（100 恒不命中）；
    // C1003 入组补投 10+5-1=14；seq7 GM 前良恶/程度 4 骰 + 合组后 C1002 补投 12+5-1=16
    // （seq7 评估：durations 全覆盖，无休眠组，不投）
    const session = makeSession(runId, worldId, [5, 20, 8, 15, 50, 50, 50, 50, 100, 10, 50, 50, 50, 50, 12], [
      gmPkg({ durations: [{ cid: "C1001", span: { min: 5 } }, { cid: "C0", span: { min: 5 } }] }), // seq2：contact 触发 GM
      gmPkg({ // seq7：周期末（邀请双方 + 拒绝者都在工作集，契约全覆盖）
        durations: [
          { cid: "C1001", span: { min: 10 } },
          { cid: "C1002", span: { min: 10 } },
          { cid: "C1003", span: { min: 10 } },
          { cid: "C0", span: { min: 10 } },
        ],
      }),
    ]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "contact", tool: "电话", targets: ["C1002", "C1003"] }] }),
    ];
    llm.characterQueues["character:C1002"] = [decision({ dialogue: "抱歉，走不开。" })]; // 拒绝
    llm.characterQueues["character:C1003"] = [decision({ dialogue: "马上到。", markers: [{ type: "confirm" }] })]; // 接受

    // seq1 C1001 contact（targets 列表 C1002 在前）→ seq2 GM → t=5 弹出：
    // 应答顺序按先攻降序——C1003（20）先于 C1002（13），与 contact 目标列表顺序无关；
    // 应答完毕 → C1001 补完（seq5：GM 结算清 acted 后的周期补完）→ 停等玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(stepKinds(session), [
      "1:character:C1001", "2:gm", "3:character:C1003", "4:character:C1002", "5:character:C1001",
    ]);
    // 接受/拒绝混合：C1003 入邀请者组（confirm），C1002 timer 还原为邀请前值且不计入已行动
    assert.equal(charState(session, "C1003").group, charState(session, "C1001").group);
    assert.equal(charState(session, "C1002").timer, 60);
    assert.equal(charState(session, "C1002").acted, false);
    // 每人只应答一次：应答步恰好 seq3/seq4 各一
    assert.deepEqual(invitationSteps(session), [
      { seq: 3, kind: "character:C1003" },
      { seq: 4, kind: "character:C1002" },
    ]);

    // seq6 玩家 → seq7 周期末 GM（t=15，合组）→ 正常周期行动：受邀者不再被重复激活应答
    await session.handlePlayerInput("玩家等待");
    assert.equal(session.turnCount, 10);
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(
      stepKinds(session).slice(5),
      ["6:player", "7:gm", "8:character:C1001", "9:character:C1002", "10:character:C1003"],
    );
    assert.deepEqual(
      invitationSteps(session),
      [
        { seq: 3, kind: "character:C1003" },
        { seq: 4, kind: "character:C1002" },
      ],
      "GM 重设 timer 后不再出现重复应答",
    );
    // 频道生命周期：接受者与邀请者保持频道（仍异地），拒绝者失去频道
    assert.equal(charState(session, "C1001").channel, 1);
    assert.equal(charState(session, "C1003").channel, 1);
    assert.equal(charState(session, "C1002").channel, null);
    for (const cid of ["C1001", "C1003"]) {
      assert.equal(charState(session, cid).channel_role, "principal", `${cid} 频道角色`);
      assert.deepEqual(charState(session, cid).channel_methods, ["A", "V"], `${cid} 频道方法`);
    }
  });
});

describe("多人邀请：目标含玩家", () => {
  it("停在 await_player（邀请应答），玩家 confirm 输入后入组继续", async () => {
    const worldId = `w-if2-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 10, isPlayer: true, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      {
        id: "C1001",
        name: "甲",
        location: "loc_B",
        timer: 0,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["C0"] }],
      },
    ]);
    const runId = `run-if2-${process.pid}`;
    // 全员单人组（开局无投掷）；seq2 GM 前良恶/程度 4 骰（50×4）+ GM 后休眠组 sC0（timer 10 在未来、未被 durations 覆盖）评估 1 骰（100 恒不命中）；
    // confirm 配对补投：C1001=25，C0=10-1=9（异地 -1）；seq5 GM 前良恶/程度 4 骰（seq5 评估：durations 全覆盖，不投）
    const session = makeSession(runId, worldId, [50, 50, 50, 50, 100, 20, 5, 50, 50, 50, 50], [
      gmPkg({ durations: [{ cid: "C1001", span: { min: 5 } }] }), // seq2：contact 触发 GM（工作集仅 C1001）
      gmPkg({ // seq5：周期末（配对组全体成员）
        durations: [{ cid: "C1001", span: { min: 10 } }, { cid: "C0", span: { min: 10 } }],
      }),
    ]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "contact", tool: "电话", targets: ["C0"] }] }),
      decision({ action: "碰头后的行动" }),
    ];

    // seq1 C1001 contact → seq2 GM → t=5 弹出：邀请目标是玩家 → 停 await_player（不自动前进）
    await session.continuePipeline();
    assert.equal(session.turnCount, 2);
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 玩家 confirm 应答（seq3）：入组（配对成新组）、timer 置当前时钟（立即到期）、计入已行动 → C1001 补完（seq4）
    // → 周期末 GM（seq5）→ t=15 弹出：C1001（先攻 25，seq6）→ 再停等玩家
    await session.handlePlayerInput(
      JSON.stringify({ action: "赴约", inner: "去看看", markers: [{ type: "confirm" }] }),
    );
    assert.equal(session.turnCount, 6);
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(charState(session, "C0").group, charState(session, "C1001").group);
    assert.notEqual(charState(session, "C0").group, 0);
    assert.deepEqual(charState(session, "C0").initiative, { value: 9, group: charState(session, "C0").group });
    // 玩家应答步显式记录邀请上下文（contactSeq=1）：投影重建/增量共用的应答判据
    assert.deepEqual(invitationSteps(session), [{ seq: 3, kind: "player" }]);
    const answerStep = session.getArchive()[2]!;
    assert.equal(
      (answerStep.result as { invitation: { contactSeq: number } }).invitation.contactSeq,
      1,
    );
  });
});

describe("多人邀请：public 扩员（邀请者侧 / 被邀请者侧）", () => {
  it("contact public + confirm public：邀请者同组同地同时钟成员与被邀请者原组本地成员各自变 guest", async () => {
    const worldId = `w-ifpub-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 100, isPlayer: true, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0, tools: [{ name: "电话", methods: ["A", "V"], list: ["C1002", "C1003"] }] },
      { id: "C1005", name: "伴", location: "loc_A", timer: 0, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1002", name: "乙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1003", name: "丙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1004", name: "丁", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
    ]);
    const runId = `run-ifpub-${process.pid}`;
    // 开局先攻（组 1 = C1001/C1005 → 20/10；组 2 = C1002/C1003/C1004 → 8/15/12）；
    // seq2 GM 前良恶/程度 4 骰 + GM 后两个休眠组（组 2、C0 单人组）各 1 骰 = 100 恒不命中；
    // seq3 C1003 接受（15+5-1=19）与随其并入的 C1004 补投（8+5-1=12）
    const session = makeSession(runId, worldId, [20, 10, 8, 15, 12, 50, 50, 50, 50, 100, 100, 10, 8], [
      gmPkg({
        durations: [
          { cid: "C1001", span: { min: 5 } },
          { cid: "C1005", span: { min: 5 } },
        ],
      }),
    ]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "contact", tool: "电话", targets: ["C1002", "C1003"], mode: "public" }] }),
    ];
    llm.characterQueues["character:C1003"] = [
      decision({ dialogue: "我来。", markers: [{ type: "confirm", mode: "public" }] }),
    ];
    llm.characterQueues["character:C1002"] = [decision({ dialogue: "走不开。" })];
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });

    // 每步暂停：seq1 contact → seq2 GM → seq3 C1003 接受 → seq4 C1002 拒绝
    for (let i = 0; i < 4; i += 1) await session.continuePipeline();
    assert.deepEqual(stepKinds(session), [
      "1:character:C1001",
      "2:gm",
      "3:character:C1003",
      "4:character:C1002",
    ]);

    // 邀请者侧 mode=public 随待答邀请进入应答激活提示词（incoming_contact 文案）
    const inviteeCall = calls.find((c) => c.agent === "character:C1003" && c.seq === 3);
    assert.ok(
      inviteeCall?.messages.some((m) => m.content.includes("对方以 public 模式发起")),
      "contact public 的 mode 透传到 incoming_contact",
    );

    // 邀请者侧 public：C1005 变 guest，频道/方法一致，group/timer/appearance/acted 不动（timer 由 GM 设为 5）
    const inviterGuest = charState(session, "C1005");
    assert.equal(inviterGuest.channel, 1);
    assert.equal(inviterGuest.channel_role, "guest");
    assert.deepEqual(inviterGuest.channel_methods, ["A", "V"]);
    assert.equal(inviterGuest.group, charState(session, "C1001").group);
    assert.equal(inviterGuest.timer, 5);
    // appearance 由轮首前台落账置位，不是扩员效应；扩员只写频道字段
    assert.equal(inviterGuest.acted, false);

    // 被邀请者侧 public：C1004 随 C1003 并入邀请者组，timer=clock、appearance=true、acted=false、initiative 有值
    const inviteeGuest = charState(session, "C1004");
    assert.equal(inviteeGuest.channel, 1);
    assert.equal(inviteeGuest.channel_role, "guest");
    assert.deepEqual(inviteeGuest.channel_methods, ["A", "V"]);
    assert.equal(inviteeGuest.group, charState(session, "C1001").group);
    assert.equal(inviteeGuest.timer, 5);
    assert.equal(inviteeGuest.appearance, true);
    assert.equal(inviteeGuest.acted, false);
    assert.deepEqual(inviteeGuest.initiative, { value: 12, group: inviteeGuest.group });

    // 接受者本人仍为 principal；拒绝者还原 timer 并失去频道
    assert.equal(charState(session, "C1003").channel_role, "principal");
    assert.equal(charState(session, "C1002").channel, null);
    assert.equal(charState(session, "C1002").timer, 60);
  });
});

describe("pipelineInfo.pendingInvitation：只暴露玩家命令上的待答邀请", () => {
  it("contact 目标为玩家：字段完整（mode 缺省 private），拒绝应答后清空", async () => {
    const worldId = `w-if-pi-contact-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 10, isPlayer: true, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      {
        id: "C1001",
        name: "甲",
        location: "loc_B",
        timer: 0,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["C0"] }],
      },
    ]);
    const runId = `run-if-pi-contact-${process.pid}`;
    // 与「目标含玩家」同形：开局 C1001 单人前台组（无投掷）；seq2 GM 前 4 骰 + GM 后休眠组 sC0 评估 1 骰（100 恒不命中）
    const session = makeSession(runId, worldId, [50, 50, 50, 50, 100], [
      gmPkg({ durations: [{ cid: "C1001", span: { min: 5 } }] }),
    ]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "contact", tool: "电话", targets: ["C0"] }] }),
    ];

    // seq1 contact → seq2 GM → 邀请目标为玩家：停 await_player
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(session.pipelineInfo.pendingInvitation, {
      kind: "contact",
      inviter: "C1001",
      tool: "电话",
      target: "C0",
      mode: "private",
    });

    // 玩家拒绝（无 confirm）：应答步完成后邀请不再是待答
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    await session.handlePlayerInput(JSON.stringify({ action: "拒绝赴约", inner: "不想去" }));
    assert.equal(session.pipelineInfo.pendingInvitation, null);
  });

  it("wake 目标为玩家：kind=wake、tool 空串、不带 mode / preWakeTimer；接受后清空", async () => {
    const worldId = `w-if-pi-wake-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 10, isPlayer: true },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
    ]);
    const runId = `run-if-pi-wake-${process.pid}`;
    // 玩家在后台（timer 10），C1001 单人前台组 → 开局与 wake 步均不投骰；接受配对时双方各补 1 骰
    const session = makeSession(runId, worldId, [10, 15], []);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "wake", target: "C0" }] }),
    ];

    // seq1 wake → 邀请目标是玩家 → 停 await_player
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    const pending = session.pipelineInfo.pendingInvitation;
    assert.ok(pending !== null);
    assert.deepEqual(pending, { kind: "wake", inviter: "C1001", tool: "", target: "C0" });
    assert.equal(Object.hasOwn(pending, "mode"), false, "wake 不带 mode");
    assert.equal(Object.hasOwn(pending, "preWakeTimer"), false, "唤醒前 timer 不下发前端");

    // 玩家接受：该步完成后邀请清空
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    await session.handlePlayerInput(
      JSON.stringify({ action: "起身", inner: "去看看", markers: [{ type: "confirm" }] }),
    );
    assert.equal(session.pipelineInfo.pendingInvitation, null);
  });

  it("NPC 为待答目标（命令带邀请但非玩家）与无邀请时均为 null", async () => {
    const worldId = `w-if-pi-null-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
      { id: "C1002", name: "乙", location: "loc_A", timer: null },
    ]);
    const runId = `run-if-pi-null-${process.pid}`;
    // 开局 C0/C1001 并组投 2 骰（与 wake 拒绝用例同形）；C1002 后台
    const session = makeSession(runId, worldId, [5, 20], []);
    assert.equal(session.pipelineInfo.pendingInvitation, null, "无邀请：null");

    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "wake", target: "C1002" }] }),
    ];
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.kind, "character:C1001");
    assert.equal(session.pipelineInfo.phase, "await_character", "派生命令为 NPC 应答步（带邀请）");
    assert.equal(session.pipelineInfo.pendingInvitation, null, "NPC 的待答邀请不暴露给玩家");
  });
});

describe("多人邀请：回滚 / 读档 / 编辑后只继续未应答目标", () => {
  it("编辑已应答步（重放 confirm）→ 续跑只应答剩余目标；回滚到应答中途 + 读档同口径", async () => {
    const worldId = `w-if3-${process.pid}`;
    setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      {
        id: "C1001",
        name: "甲",
        location: "loc_A",
        timer: 0,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["C0", "C1002", "C1003"] }],
      },
      { id: "C1002", name: "乙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1003", name: "丙", location: "loc_B", timer: 60, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
    ]);
    const runId = `run-if3-${process.pid}`;
    // 开局 4 投 + seq2 GM 前良恶/程度 4 骰（50×4）+ GM 后休眠组 g2（C1002/C1003，timer 60）评估 1 骰（100 恒不命中）
    // + C1003 入组补投（10）+ 编辑重放 confirm 再补投（11，反向后 initiative 组编号不符）；
    // 编辑重放不跑 stepGm 不重投 fortune；回滚/读档后续跑只重放角色步，无 GM 步不投
    const session = makeSession(runId, worldId, [5, 20, 8, 15, 50, 50, 50, 50, 100, 10, 11], [
      gmPkg({ durations: [{ cid: "C1001", span: { min: 5 } }, { cid: "C0", span: { min: 5 } }] }), // seq2
    ]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "contact", tool: "电话", targets: ["C1002", "C1003"] }] }),
    ];
    llm.characterQueues["character:C1002"] = [
      decision({ dialogue: "拒绝一。" }), // 首跑 seq4
      decision({ dialogue: "拒绝二。" }), // 编辑后续跑 seq4
      decision({ dialogue: "拒绝三。" }), // 回滚 + 读档后续跑 seq4
    ];
    llm.characterQueues["character:C1003"] = [
      decision({ dialogue: "来了。", markers: [{ type: "confirm" }] }), // seq3（仅首跑调 LLM）
    ];

    // 首跑：seq3 C1003 接受、seq4 C1002 拒绝、seq5 C1001 补完 → 停等玩家
    await session.continuePipeline();
    assert.equal(session.turnCount, 5);
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 回滚到 seq3（C1003 应答步）并编辑（仍 confirm、换台词）：效应整段反向 + 应答重放
    session.rollbackTo(3);
    session.editResult(JSON.stringify(decision({ dialogue: "改口：我也来。", markers: [{ type: "confirm" }] })));
    assert.equal(charState(session, "C1003").group, charState(session, "C1001").group, "编辑重放 confirm：C1003 仍在邀请者组");
    assert.equal(charState(session, "C1002").timer, 60, "seq4 已回滚：C1002 还原为邀请前值");

    // 续跑：投影重建后只剩 C1002 未应答 → seq4 C1002 重跑 + seq5 C1001 补完（C1003 不被重复激活）
    const callsBefore = calls.length;
    await session.continuePipeline();
    assert.equal(session.turnCount, 5);
    assert.equal(session.pipelineInfo.phase, "await_player");
    const newCalls = calls.slice(callsBefore);
    assert.deepEqual(newCalls.map((c) => c.agent), ["character:C1002", "character:C1001"], "只继续未应答目标 C1002");
    assert.ok(!newCalls.some((c) => c.agent === "character:C1003"), "已应答的 C1003 不被重复激活");
    assert.deepEqual(invitationSteps(session), [
      { seq: 3, kind: "character:C1003" },
      { seq: 4, kind: "character:C1002" },
    ]);

    // 回滚到应答中途（seq3 之后、seq4 之前）→ 读档：投影从 archive + current 全量重建，
    // 只继续未应答目标（C1002），不重复激活已应答的 C1003
    session.rollbackTo(3);
    const resumed = h.resumeSession(runId, { gmIntervalCycles: 1 });
    assert.equal(resumed.pipelineInfo.phase, "await_character", "读档派生：C1002 应答步");
    const resumedCallsBefore = calls.length;
    await resumed.continuePipeline();
    assert.equal(resumed.turnCount, 5);
    assert.equal(resumed.pipelineInfo.phase, "await_player");
    const resumedCalls = calls.slice(resumedCallsBefore);
    assert.deepEqual(resumedCalls.map((c) => c.agent), ["character:C1002", "character:C1001"]);
    assert.ok(!resumedCalls.some((c) => c.agent === "character:C1003"));
    assert.deepEqual(invitationSteps(resumed), [
      { seq: 3, kind: "character:C1003" },
      { seq: 4, kind: "character:C1002" },
    ]);
  });
});
