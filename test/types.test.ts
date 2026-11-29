import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AdjudicationPackageSchema, DecisionPackageSchema, MarkerSchema, spanToMinutes } from "../src/types.js";

describe("SpanSchema 仅供 GM durations", () => {
  it("按 y=365d、m=30d 换算并钳制负总量", () => {
    assert.equal(spanToMinutes({ y: 1, m: 1, d: 1, h: 1, min: 1 }), (365 + 30 + 1) * 1440 + 61);
    assert.equal(spanToMinutes({ h: -2 }), 0);
  });
  it("DecisionPackage 必填 inner，action 可选且与 dialogue 至少其一，可选非空 relations，拒绝 intent/span", () => {
    const pkg = DecisionPackageSchema.parse({ action: "下山", inner: "得快些", dialogue: "我去去就回。" });
    assert.equal(pkg.action, "下山");
    // action 可省略（纯台词轮）；dialogue 可省略（纯行动轮）
    assert.equal(DecisionPackageSchema.parse({ inner: "x", dialogue: "台词" }).action, undefined);
    assert.equal(DecisionPackageSchema.parse({ inner: "x", action: "行动" }).dialogue, undefined);
    // dialogue 与 action 皆无 → refine 拒绝（只有内心不构成一轮言行）
    assert.throws(() => DecisionPackageSchema.parse({ inner: "x" }), /dialogue 与 action 至少其一/);
    for (const bad of [
      { action: "", inner: "x" },
      { inner: "x", dialogue: "" },
      { inner: "" , action: "x" },
      { inner: "x", action: "x", relations: [] },
    ]) assert.throws(() => DecisionPackageSchema.parse(bad));
    // strict：intent 已删除（语义并入 inner），多余字段一律拒绝
    assert.throws(() => DecisionPackageSchema.parse({ action: "x", inner: "x", intent: "x" }));
    assert.throws(() => DecisionPackageSchema.parse({ action: "x", inner: "x", span: { h: 1 } }));
  });
});

describe("AdjudicationPackageSchema", () => {
  it("durations span 与 world delta 合法", () => {
    const pkg = AdjudicationPackageSchema.parse({ events: [{ text: "@C0 下山", tags: [{ name: "C0", level: 1 }] }], narrativity: "full", deltas: [{ path: "world.weather", op: "=", value: "fog" }], durations: [{ cid: "C0", span: { min: 5 } }] });
    assert.equal(pkg.durations[0]!.span.min, 5);
  });

  it("StateDelta：path 必须双根（world. / characters.{cid}.），value 形状不限", () => {
    for (const path of ["weather", "npcs.guard.hp", "world", "characters"]) {
      assert.throws(
        () => AdjudicationPackageSchema.parse({ events: [], narrativity: "skip", deltas: [{ path, op: "=", value: 1 }], durations: [] }),
        /双根语法/,
        path,
      );
    }
    // value 放开（数组/对象等语义校验在写入层按模板判定）
    const pkg = AdjudicationPackageSchema.parse({
      events: [], narrativity: "skip",
      deltas: [{ path: "characters.C1001.attachtags", op: "=", value: ["aud"] }],
      durations: [],
    });
    assert.equal(pkg.deltas.length, 1);
  });
});

describe("MarkerSchema（六种标记）", () => {
  const base = { action: "x", inner: "x" };

  it("六种标记各自合法；markers 可省略", () => {
    for (const marker of [
      { type: "gm_request" },
      { type: "leave" },
      { type: "contact", tool: "电话", targets: ["C1001", "@C1002"] },
      { type: "wake", target: "C1002" },
      { type: "confirm" },
      { type: "action", action: "攻击", targetIds: ["C1001", "@C1002"] },
    ]) {
      const pkg = DecisionPackageSchema.parse({ ...base, markers: [marker] });
      assert.equal(pkg.markers!.length, 1);
    }
    assert.equal(DecisionPackageSchema.parse(base).markers, undefined);
  });

  it("gm_request 与 leave 互斥；同类型重复不互斥", () => {
    assert.throws(
      () => DecisionPackageSchema.parse({ ...base, markers: [{ type: "gm_request" }, { type: "leave" }] }),
      /互斥/,
    );
    assert.throws(
      () => DecisionPackageSchema.parse({ ...base, markers: [{ type: "leave" }, { type: "gm_request" }] }),
      /互斥/,
    );
    const ok = DecisionPackageSchema.parse({
      ...base,
      markers: [
        { type: "contact", tool: "电话", targets: ["C1001"] },
        { type: "contact", tool: "电话", targets: ["C1002"] },
      ],
    });
    assert.equal(ok.markers!.length, 2);
  });

  it("target/targets 只接受可选 @ 前缀的严格 CID", () => {
    for (const target of ["C", "C-1", "C01", "player", "@C1x", "c1001"]) {
      assert.throws(() => MarkerSchema.parse({ type: "action", action: "攻击", targetIds: [target] }));
      assert.throws(() => MarkerSchema.parse({ type: "contact", tool: "电话", targets: [target] }));
      assert.throws(() => MarkerSchema.parse({ type: "wake", target }));
    }
  });

  it("wake：单目标严格 CID、至多一个、多余字段拒绝", () => {
    assert.deepEqual(MarkerSchema.parse({ type: "wake", target: "@C1002" }), { type: "wake", target: "@C1002" });
    assert.throws(() => MarkerSchema.parse({ type: "wake", target: ["C1001"] }));
    assert.throws(() => MarkerSchema.parse({ type: "wake", target: "C1001", tool: "电话" }));
    assert.throws(
      () =>
        DecisionPackageSchema.parse({
          ...base,
          markers: [{ type: "wake", target: "C1001" }, { type: "wake", target: "C1002" }],
        }),
      /wake 标记至多一个/,
    );
  });

  it("contact 必须含非空工具名与至少一个目标；空 markers 数组拒绝", () => {
    assert.throws(() => MarkerSchema.parse({ type: "contact", tool: "", targets: ["C1001"] }));
    assert.throws(() => MarkerSchema.parse({ type: "contact", tool: "电话", targets: [] }));
    assert.throws(() => MarkerSchema.parse({ type: "contact", channel: "电话", targets: ["C1001"] }));
    assert.throws(() => DecisionPackageSchema.parse({ ...base, markers: [] }));
  });

  it("未知标记类型与多余字段拒绝（strict）；recall 已移除", () => {
    assert.throws(() => MarkerSchema.parse({ type: "shout" }));
    assert.throws(() => MarkerSchema.parse({ type: "leave", reason: "累了" }));
    assert.throws(() => MarkerSchema.parse({ type: "recall", target: "C1001" }));
  });
});

describe("contact/confirm 扩员字段（mode/publicCids）", () => {
  const base = { action: "x", inner: "x" };

  it("缺省不带 mode/publicCids（= private / 全员）", () => {
    assert.deepEqual(MarkerSchema.parse({ type: "contact", tool: "电话", targets: ["C1001"] }), {
      type: "contact",
      tool: "电话",
      targets: ["C1001"],
    });
    assert.deepEqual(MarkerSchema.parse({ type: "confirm" }), { type: "confirm" });
  });

  it("contact 接受 mode 与 publicCids：CID 形态校验、去重", () => {
    const marker = MarkerSchema.parse({
      type: "contact",
      tool: "电话",
      targets: ["C1001"],
      mode: "public",
      publicCids: ["C1002", "C1002", "@C1003"],
    });
    assert.deepEqual(marker, {
      type: "contact",
      tool: "电话",
      targets: ["C1001"],
      mode: "public",
      publicCids: ["C1002", "@C1003"],
    });
    assert.throws(
      () =>
        MarkerSchema.parse({
          type: "contact",
          tool: "电话",
          targets: ["C1001"],
          mode: "open",
        }),
    );
    for (const bad of [["player"], ["C-1"], [""]]) {
      assert.throws(
        () => MarkerSchema.parse({ type: "contact", tool: "电话", targets: ["C1001"], publicCids: bad }),
      );
    }
  });

  it("confirm 接受 mode 与 publicCids（缺省 private）", () => {
    assert.deepEqual(
      MarkerSchema.parse({ type: "confirm", mode: "public", publicCids: ["C1002", "C1002"] }),
      { type: "confirm", mode: "public", publicCids: ["C1002"] },
    );
    assert.throws(() => MarkerSchema.parse({ type: "confirm", mode: "open" }));
    assert.throws(() => MarkerSchema.parse({ type: "confirm", publicCids: ["player"] }));
    const pkg = DecisionPackageSchema.parse({
      ...base,
      markers: [{ type: "confirm", mode: "public", publicCids: ["@C1002"] }],
    });
    assert.deepEqual(pkg.markers, [{ type: "confirm", mode: "public", publicCids: ["@C1002"] }]);
  });
});

describe("ActionMarker（动作标记）", () => {
  const base = { action: "x", inner: "x" };
  const actionMarker = { type: "action", action: "攻击", targetIds: ["C1001"] };

  it("形状：action（动作名）非空、targetIds 至少 1 且为严格 CID 或 @CID", () => {
    for (const marker of [actionMarker, { ...actionMarker, targetIds: ["@C0", "C1001"] }]) {
      assert.deepEqual(MarkerSchema.parse(marker), marker);
    }
    for (const marker of [
      { ...actionMarker, action: "" },
      { ...actionMarker, targetIds: [] },
      { ...actionMarker, targetIds: ["player"] },
      { ...actionMarker, targetIds: ["c1001"] },
      { ...actionMarker, extra: true },
    ]) {
      assert.throws(() => MarkerSchema.parse(marker));
    }
  });

  it("每个决策包至多一个 action 标记", () => {
    assert.doesNotThrow(() => DecisionPackageSchema.parse({ ...base, markers: [actionMarker] }));
    assert.throws(
      () => DecisionPackageSchema.parse({ ...base, markers: [actionMarker, actionMarker] }),
      /action 标记至多一个/,
    );
  });

  it("action 只能与 gm_request 共存（与 leave/contact/wake/confirm 同现即拒）", () => {
    assert.doesNotThrow(() =>
      DecisionPackageSchema.parse({
        ...base,
        markers: [{ type: "gm_request" }, actionMarker],
      }),
    );
    for (const conflicting of [
      { type: "leave" },
      { type: "confirm" },
      { type: "contact", tool: "电话", targets: ["C1001"] },
      { type: "wake", target: "C1001" },
    ]) {
      assert.throws(
        () => DecisionPackageSchema.parse({ ...base, markers: [actionMarker, conflicting] }),
        /action 标记只能与 gm_request 共存/,
      );
    }
  });
});
