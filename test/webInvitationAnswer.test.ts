/**
 * web/invitation-answer.js 单元测试（unit 层）：
 * 邀请应答决策包组装——接受写入唯一 confirm、拒绝不立标记；
 * 两类应答都清除 action/upgrade/confirm，普通标记原样保留，过滤后无标记时省略 markers 键；
 * 按钮可见性——上帝模式恒隐藏、无待答邀请/非玩家回合隐藏。
 * 零 IO：纯函数直接 import。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInvitationAnswerPayload, invitationAnswerVisible } from "../web/invitation-answer.js";

function parse(text: string): Record<string, unknown> & { markers?: Array<{ type: string }> } {
  return JSON.parse(text) as Record<string, unknown> & { markers?: Array<{ type: string }> };
}

describe("buildInvitationAnswerPayload：接受", () => {
  it("写入唯一 confirm，清掉 action/upgrade 与输入区已有 confirm，保留普通标记", () => {
    const text = JSON.stringify({
      inner: "去",
      action: "起身",
      markers: [
        { type: "gm_request" },
        { type: "action", action: "观察", targetIds: ["C1001"] },
        { type: "upgrade", allocations: [] },
        { type: "confirm", mode: "public" },
      ],
      relations: [{ target: "C1001", name: "甲" }],
    });
    const pkg = parse(buildInvitationAnswerPayload(text, true));

    assert.equal(pkg.inner, "去");
    assert.equal(pkg.action, "起身");
    assert.deepEqual(pkg.relations, [{ target: "C1001", name: "甲" }]);
    assert.deepEqual(pkg.markers, [{ type: "gm_request" }, { type: "confirm" }]);
    assert.equal((pkg.markers ?? []).filter((m) => m.type === "confirm").length, 1);
  });

  it("输入无标记：输出恰好一条 {type:\"confirm\"}", () => {
    const pkg = parse(buildInvitationAnswerPayload(JSON.stringify({ inner: "好" }), true));
    assert.deepEqual(pkg.markers, [{ type: "confirm" }]);
  });

  it("被问目标只有 action/upgrade/confirm：接受后仅剩 confirm", () => {
    const text = JSON.stringify({
      inner: "好",
      markers: [
        { type: "action", action: "观察", targetIds: ["C1001"] },
        { type: "upgrade", allocations: [] },
        { type: "confirm" },
      ],
    });
    const pkg = parse(buildInvitationAnswerPayload(text, true));
    assert.deepEqual(pkg.markers, [{ type: "confirm" }]);
  });
});

describe("buildInvitationAnswerPayload：拒绝", () => {
  it("移除 confirm/action/upgrade，普通标记原样保留", () => {
    const text = JSON.stringify({
      inner: "不想去",
      dialogue: "改天吧",
      markers: [
        { type: "confirm" },
        { type: "action", action: "观察", targetIds: ["C1001"] },
        { type: "upgrade", allocations: [] },
        { type: "gm_request" },
      ],
    });
    const pkg = parse(buildInvitationAnswerPayload(text, false));

    assert.equal(pkg.inner, "不想去");
    assert.equal(pkg.dialogue, "改天吧");
    assert.deepEqual(pkg.markers, [{ type: "gm_request" }]);
  });

  it("过滤后无标记：省略 markers 键（契约要求 markers 出现即非空）", () => {
    const text = JSON.stringify({ inner: "不去", markers: [{ type: "confirm" }, { type: "upgrade", allocations: [] }] });
    const pkg = parse(buildInvitationAnswerPayload(text, false));
    assert.equal(Object.hasOwn(pkg, "markers"), false);
  });

  it("输入无 markers 键：拒绝不改动其余字段", () => {
    const text = JSON.stringify({ inner: "不去", action: "摇头" });
    const pkg = parse(buildInvitationAnswerPayload(text, false));
    assert.deepEqual(pkg, { inner: "不去", action: "摇头" });
  });
});

describe("invitationAnswerVisible：按钮可见性", () => {
  const pending = { kind: "contact", inviter: "C1001", tool: "电话", target: "C0", mode: "private" };

  it("主控模式 + 待答邀请 + await_player → 显示", () => {
    assert.equal(invitationAnswerVisible({ pendingInvitation: pending, phase: "await_player" }, "main"), true);
  });

  it("上帝模式恒隐藏（主控面板与主发送钮都不可见，避免点击必报输入错误）", () => {
    assert.equal(invitationAnswerVisible({ pendingInvitation: pending, phase: "await_player" }, "god"), false);
  });

  it("无待答邀请 / 非玩家回合 / 无 pipeline → 隐藏", () => {
    assert.equal(invitationAnswerVisible({ pendingInvitation: null, phase: "await_player" }, "main"), false);
    assert.equal(invitationAnswerVisible({ pendingInvitation: pending, phase: "await_gm" }, "main"), false);
    assert.equal(invitationAnswerVisible(undefined, "main"), false);
  });
});
