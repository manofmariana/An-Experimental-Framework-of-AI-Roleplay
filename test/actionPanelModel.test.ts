import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  actionConflictMarkers,
  actionConflictReason,
  actionEntries,
  actionPanelAvailability,
  actionTargetChoices,
  buildActionMarker,
  phaseWaitReason,
  targetSelectionValid,
} from "../web/views/actions-panel-model.js";

// ---------------------------------------------------------------------------
// 游玩页动作面板纯逻辑（unit 零 IO）：目标候选（来自角色注入投影）/ 可用性闸
// （玩家回合 + 非 interrupted + 未 action_used + 无流式 + 无突发评估 + 无冲突标记）/
// 目标形态（single 恰好 1、group ≥1）/ action marker 构造（按动作名）/ 动作条目顺序。
// ---------------------------------------------------------------------------

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

/** 动作目标候选（投影 actions.targetCandidates；含玩家、按 CID 排序）。 */
const TARGET_CANDIDATES = [
  { cid: "C0", name: "林凡", isPlayer: true, alive: true },
  { cid: "C1001", name: "林雾", isPlayer: false, alive: true },
  { cid: "C1002", name: "周砚", isPlayer: false, alive: true },
];

/** 角色注入投影夹具（只保前端消费的分区）。 */
function actorViewFixture(
  options: { used?: boolean; alive?: boolean; targetCandidates?: unknown[] } = {},
) {
  return {
    cid: "C0",
    ...(options.alive !== undefined ? { alive: options.alive } : {}),
    channel: { active: false, channel: null, role: null, methods: [], canLeave: false },
    contact: { available: true, tools: [], reachableCids: [], publicCandidates: [] },
    confirm: { pending: null, publicCandidates: [] },
    wake: { candidates: [] },
    actions: {
      used: options.used === true,
      available: [],
      targetCandidates: options.targetCandidates ?? TARGET_CANDIDATES,
    },
    upgrade: {
      enabled: false,
      canUpgrade: false,
      pendingLevels: 0,
      bonus: 0,
      level: { current: 1, upgraded: 1 },
      attributes: [],
    },
  };
}

const BASE_STATE = {
  runId: "run-1",
  streaming: null,
  actorView: actorViewFixture(),
  pipeline: { phase: "await_player", interrupted: false },
};

describe("actionTargetChoices（目标候选只来自角色注入投影）", () => {
  it("读 actorView.actions.targetCandidates：含玩家、保持后端排序（单参向后兼容）", () => {
    assert.deepEqual(actionTargetChoices(BASE_STATE), TARGET_CANDIDATES);
  });

  it("投影缺失/非数组 = 空；条目归一化（name 回退 cid、isPlayer/alive 收窄布尔）", () => {
    assert.deepEqual(actionTargetChoices({}), []);
    assert.deepEqual(actionTargetChoices({ actorView: null }), []);
    assert.deepEqual(actionTargetChoices({ actorView: { actions: {} } }), []);
    assert.deepEqual(
      actionTargetChoices({
        actorView: {
          actions: {
            targetCandidates: [
              { cid: "C1001" },
              { cid: "" },
              null,
              { name: "无 CID" },
              { cid: "C1", name: "甲", isPlayer: 1, alive: false },
            ],
          },
        },
      }),
      [
        { cid: "C1001", name: "C1001", isPlayer: false, alive: true },
        { cid: "C1", name: "甲", isPlayer: false, alive: false },
      ],
    );
    // 不再回退扫描原始角色树
    assert.deepEqual(
      actionTargetChoices({ characters: { C0: { name: { value: "林凡" } } }, actorView: null }),
      [],
    );
  });

  it("target_alive 过滤：缺省 alive / 'alive' / 'dead' / 'any'", () => {
    const mixed = {
      ...BASE_STATE,
      actorView: actorViewFixture({
        targetCandidates: [
          { cid: "C0", name: "林凡", isPlayer: true, alive: true },
          { cid: "C1001", name: "林雾", isPlayer: false, alive: false },
          { cid: "C1002", name: "周砚", isPlayer: false },
        ],
      }),
    };
    assert.deepEqual(
      actionTargetChoices(mixed).map((c) => c.cid),
      ["C0", "C1001", "C1002"],
      "单参调用不按生死过滤",
    );
    assert.deepEqual(
      actionTargetChoices(mixed, {}).map((c) => c.cid),
      ["C0", "C1002"],
      "缺省 target_alive 只保留存活目标",
    );
    assert.deepEqual(
      actionTargetChoices(mixed, { target_alive: "alive" }).map((c) => c.cid),
      ["C0", "C1002"],
    );
    assert.deepEqual(
      actionTargetChoices(mixed, { target_alive: "dead" }).map((c) => c.cid),
      ["C1001"],
    );
    assert.deepEqual(
      actionTargetChoices(mixed, { target_alive: "any" }).map((c) => c.cid),
      ["C0", "C1001", "C1002"],
    );
  });
});

describe("actionPanelAvailability（禁用原因）", () => {
  it("玩家回合 / 非 interrupted / 未用过动作 / 无冲突标记 → 可附加", () => {
    assert.deepEqual(actionPanelAvailability(BASE_STATE, { markers: [] }), {
      enabled: true,
      reason: "",
    });
  });

  it("非玩家回合：给出等待对象文案", () => {
    for (const [phase, pattern] of [
      ["await_character", /角色/],
      ["await_gm", /GM/],
      ["await_prose", /正文/],
      ["await_status", /持续状态结算中/],
    ] as const) {
      const state = { ...BASE_STATE, pipeline: { ...BASE_STATE.pipeline, phase } };
      const availability = actionPanelAvailability(state);
      assert.equal(availability.enabled, false);
      assert.match(availability.reason, pattern);
    }
    assert.equal(phaseWaitReason("await_status"), "持续状态结算中");
    assert.equal(phaseWaitReason("await_player"), "世界进行中");
  });

  it("interrupted / 已用过 / 流式在途 / 突发评估挂起 / 尚无会话 → 禁用且原因可读", () => {
    const interrupted = actionPanelAvailability({
      ...BASE_STATE,
      pipeline: { ...BASE_STATE.pipeline, interrupted: true },
    });
    assert.equal(interrupted.enabled, false);
    assert.match(interrupted.reason, /停止/);

    const pending = actionPanelAvailability({
      ...BASE_STATE,
      pipeline: { ...BASE_STATE.pipeline, pending_incident: true },
    });
    assert.equal(pending.enabled, false);
    assert.match(pending.reason, /突发/);

    // action_used 由投影判定（不再扫角色树末端）
    const used = actionPanelAvailability({ ...BASE_STATE, actorView: actorViewFixture({ used: true }) });
    assert.equal(used.enabled, false);
    assert.match(used.reason, /已使用过动作/);

    // 原始角色树里的 action_used 不再参与判定
    const ignoredTree = actionPanelAvailability({
      ...BASE_STATE,
      characters: { C0: { action_used: { value: true, tags: [] } } },
    });
    assert.equal(ignoredTree.enabled, true);

    const streaming = actionPanelAvailability({
      ...BASE_STATE,
      streaming: { activationId: "a" },
    });
    assert.equal(streaming.enabled, false);

    const noSession = actionPanelAvailability({ ...BASE_STATE, runId: null });
    assert.equal(noSession.enabled, false);
    assert.match(noSession.reason, /会话/);

    assert.equal(phaseWaitReason("player_dead"), "主控已阵亡");
    const phaseDead = actionPanelAvailability({
      ...BASE_STATE,
      pipeline: { ...BASE_STATE.pipeline, phase: "player_dead" },
    });
    assert.deepEqual(phaseDead, { enabled: false, reason: "主控已阵亡" });

    const actorDead = actionPanelAvailability({
      ...BASE_STATE,
      actorView: actorViewFixture({ alive: false }),
    });
    assert.deepEqual(actorDead, { enabled: false, reason: "主控已阵亡" });
  });

  it("投影缺失（无玩家角色）不崩溃：action_used 视为未使用", () => {
    const availability = actionPanelAvailability({ ...BASE_STATE, actorView: null });
    assert.equal(availability.enabled, true);
  });
});

describe("标记互斥（action 只能与 gm_request 共存）", () => {
  it("冲突识别：leave/contact/wake/confirm；gm_request 不冲突", () => {
    assert.deepEqual(actionConflictMarkers([{ type: "gm_request" }]), []);
    assert.deepEqual(actionConflictMarkers([]), []);
    assert.deepEqual(
      actionConflictMarkers([{ type: "leave" }, { type: "contact" }, { type: "wake" }, { type: "confirm" }]),
      ["leave", "contact", "wake", "confirm"],
    );
  });

  it("已选冲突标记 → 面板禁用并给出可读提示", () => {
    const availability = actionPanelAvailability(BASE_STATE, {
      markers: [{ type: "leave" }],
    });
    assert.equal(availability.enabled, false);
    assert.match(availability.reason, /挂断/);
    assert.match(actionConflictReason([{ type: "leave" }]), /互斥|只能与 GM 请求共存/);
    assert.equal(actionConflictReason([{ type: "gm_request" }]), "");
  });
});

describe("targetSelectionValid / buildActionMarker", () => {
  it("group=false 恰好 1；group=true ≥1；非布尔 false", () => {
    assert.equal(targetSelectionValid(false, []), false);
    assert.equal(targetSelectionValid(false, ["C0"]), true);
    assert.equal(targetSelectionValid(false, ["C0", "C1001"]), false);
    assert.equal(targetSelectionValid(true, []), false);
    assert.equal(targetSelectionValid(true, ["C0", "C1001"]), true);
    assert.equal(targetSelectionValid("single" as unknown as boolean, ["C0"]), false);
  });

  it("marker 构造：目标合法才产出唯一 action 标记，字段为动作名（不是 id）", () => {
    assert.deepEqual(buildActionMarker("攻击", false, ["C1001"]), {
      type: "action",
      action: "攻击",
      targetIds: ["C1001"],
    });
    assert.equal(buildActionMarker("攻击", false, []), null);
    assert.equal(buildActionMarker("攻击", false, ["C0", "C1001"]), null);
    assert.equal(buildActionMarker("", false, ["C0"]), null);
    assert.deepEqual(buildActionMarker("横扫", true, ["C0", "C1001"]), {
      type: "action",
      action: "横扫",
      targetIds: ["C0", "C1001"],
    });
  });
});

describe("actionEntries（动作定义数组顺序）", () => {
  const actions = [
    { id: "attack", name: "攻击" },
    { id: "guard", name: "防御" },
    null,
    { id: "unused", name: "未列" },
  ];

  it("按后端目录顺序出条目；非对象条目跳过；非数组 = 空", () => {
    assert.deepEqual(actionEntries(actions), [
      { id: "attack", name: "攻击" },
      { id: "guard", name: "防御" },
      { id: "unused", name: "未列" },
    ]);
    assert.deepEqual(actionEntries([]), []);
    assert.deepEqual(actionEntries(null), []);
    assert.deepEqual(actionEntries({ attack: { name: "攻击" } }), []);
  });
});

describe("静态契约：动作面板不再本地重算业务判定", () => {
  const source = fs
    .readFileSync(path.join(WEB_DIR, "views/actions-panel-model.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  it("不扫描原始角色树（无 players/characterChoices/terminalValue）", () => {
    assert.doesNotMatch(source, /\bcharacters\b/);
    assert.doesNotMatch(source, /characterChoices|playerCidOf|terminalValue/);
  });

  it("动作计次与目标候选都读 actorView", () => {
    assert.match(source, /actorView\?\.actions\?\.used/);
    assert.match(source, /actorView\?\.actions\?\.targetCandidates/);
  });
});
