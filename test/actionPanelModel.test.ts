import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionPanelAvailability,
  characterChoices,
  phaseWaitReason,
  playerCidOf,
  targetSelectionValid,
} from "../web/views/actions-panel-model.js";

// ---------------------------------------------------------------------------
// 游玩页动作面板纯逻辑（unit 零 IO）：玩家 CID / 目标候选（含玩家）/ 可用性闸
// （玩家回合 + 非 interrupted + 未 action_used + 无流式）/ 目标形态校验。
// ---------------------------------------------------------------------------

const CHARACTERS = {
  C1002: { name: "周砚", isPlayer: false },
  C0: { name: "林凡", isPlayer: true },
  C1001: { name: "林雾", isPlayer: false },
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
    assert.equal(playerCidOf({ C1001: { name: "甲" } }), "C0");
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
  it("玩家回合 / 非 interrupted / 未用过动作 → 可执行", () => {
    assert.deepEqual(actionPanelAvailability(BASE_STATE, "C0"), { enabled: true, reason: "" });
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

  it("interrupted / 本回合已用过 / 流式在途 / 尚无会话 → 禁用且原因可读", () => {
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
      { ...BASE_STATE, characters: { ...CHARACTERS, C0: { ...CHARACTERS.C0, action_used: true } } },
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

describe("targetSelectionValid（目标形态）", () => {
  it("none 无目标；character 恰好 1；characters ≥1", () => {
    assert.equal(targetSelectionValid("none", []), true);
    assert.equal(targetSelectionValid("none", ["C0"]), false);
    assert.equal(targetSelectionValid("character", []), false);
    assert.equal(targetSelectionValid("character", ["C0"]), true);
    assert.equal(targetSelectionValid("character", ["C0", "C1001"]), false);
    assert.equal(targetSelectionValid("characters", []), false);
    assert.equal(targetSelectionValid("characters", ["C0", "C1001"]), true);
    assert.equal(targetSelectionValid("unknown", ["C0"]), false);
  });
});
