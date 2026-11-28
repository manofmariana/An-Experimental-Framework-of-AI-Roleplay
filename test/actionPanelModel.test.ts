import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionConflictMarkers,
  actionConflictReason,
  actionEntries,
  actionPanelAvailability,
  buildActionMarker,
  characterChoices,
  phaseWaitReason,
  playerCidOf,
  targetSelectionValid,
} from "../web/views/actions-panel-model.js";

// ---------------------------------------------------------------------------
// 游玩页动作面板纯逻辑（unit 零 IO）：玩家 CID / 目标候选（含玩家）/ 可用性闸
// （玩家回合 + 非 interrupted + 未 action_used + 无流式 + 无突发评估 + 无冲突标记）/
// 目标形态（single 恰好 1、group ≥1）/ action marker 构造（按动作名）/ 动作条目顺序。
// ---------------------------------------------------------------------------

/** 角色树末端外壳（wire = 单树，末端 {value, tags}）。 */
const shell = (value: unknown) => ({ value, tags: [] });

const CHARACTERS = {
  C1002: { name: shell("周砚"), isPlayer: shell(false) },
  C0: { name: shell("林凡"), isPlayer: shell(true) },
  C1001: { name: shell("林雾"), isPlayer: shell(false) },
};

const BASE_STATE = {
  runId: "run-1",
  streaming: null,
  characters: CHARACTERS,
  pipeline: { phase: "await_player", interrupted: false },
};

describe("playerCidOf / characterChoices", () => {
  it("玩家 = isPlayer 标记；缺省回落 C0", () => {
    assert.equal(playerCidOf(CHARACTERS), "C0");
    assert.equal(playerCidOf({ C1001: { name: shell("甲") } }), "C0");
    assert.equal(playerCidOf(null), "C0");
  });

  it("目标候选 = 当前角色表全部角色（含玩家），按 CID 排序", () => {
    assert.deepEqual(characterChoices(CHARACTERS), [
      { cid: "C0", name: "林凡", isPlayer: true },
      { cid: "C1001", name: "林雾", isPlayer: false },
      { cid: "C1002", name: "周砚", isPlayer: false },
    ]);
  });
});

describe("actionPanelAvailability（禁用原因）", () => {
  it("玩家回合 / 非 interrupted / 未用过动作 / 无冲突标记 → 可附加", () => {
    assert.deepEqual(actionPanelAvailability(BASE_STATE, "C0", { markers: [] }), {
      enabled: true,
      reason: "",
    });
  });

  it("非玩家回合：给出等待对象文案", () => {
    for (const [phase, pattern] of [
      ["await_character", /角色/],
      ["await_gm", /GM/],
      ["await_prose", /正文/],
    ] as const) {
      const state = { ...BASE_STATE, pipeline: { ...BASE_STATE.pipeline, phase } };
      const availability = actionPanelAvailability(state, "C0");
      assert.equal(availability.enabled, false);
      assert.match(availability.reason, pattern);
    }
    assert.equal(phaseWaitReason("await_player"), "世界进行中");
  });

  it("interrupted / 已用过 / 流式在途 / 突发评估挂起 / 尚无会话 → 禁用且原因可读", () => {
    const interrupted = actionPanelAvailability(
      { ...BASE_STATE, pipeline: { ...BASE_STATE.pipeline, interrupted: true } },
      "C0",
    );
    assert.equal(interrupted.enabled, false);
    assert.match(interrupted.reason, /停止/);

    const pending = actionPanelAvailability(
      { ...BASE_STATE, pipeline: { ...BASE_STATE.pipeline, pending_incident: true } },
      "C0",
    );
    assert.equal(pending.enabled, false);
    assert.match(pending.reason, /突发/);

    const used = actionPanelAvailability(
      { ...BASE_STATE, characters: { ...CHARACTERS, C0: { ...CHARACTERS.C0, action_used: shell(true) } } },
      "C0",
    );
    assert.equal(used.enabled, false);
    assert.match(used.reason, /已使用过动作/);

    const streaming = actionPanelAvailability(
      { ...BASE_STATE, streaming: { activationId: "a" } },
      "C0",
    );
    assert.equal(streaming.enabled, false);

    const noSession = actionPanelAvailability({ ...BASE_STATE, runId: null }, "C0");
    assert.equal(noSession.enabled, false);
    assert.match(noSession.reason, /会话/);
  });
});

describe("标记互斥（action 只能与 gm_request 共存）", () => {
  it("冲突识别：leave/contact/recall/confirm；gm_request 不冲突", () => {
    assert.deepEqual(actionConflictMarkers([{ type: "gm_request" }]), []);
    assert.deepEqual(actionConflictMarkers([]), []);
    assert.deepEqual(
      actionConflictMarkers([{ type: "leave" }, { type: "contact" }, { type: "recall" }, { type: "confirm" }]),
      ["leave", "contact", "recall", "confirm"],
    );
  });

  it("已选冲突标记 → 面板禁用并给出可读提示", () => {
    const availability = actionPanelAvailability(BASE_STATE, "C0", {
      markers: [{ type: "leave" }],
    });
    assert.equal(availability.enabled, false);
    assert.match(availability.reason, /离开/);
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
