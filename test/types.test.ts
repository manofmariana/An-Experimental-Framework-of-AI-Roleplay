import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdjudicationPackageSchema,
  DecisionPackageSchema,
  MarkerSchema,
  NpcUiEventActionSchema,
  UiEventGenerateRequestSchema,
  UiEventResponseSchema,
  spanToMinutes,
} from "../src/types.js";
import {
  EMPTY_ABILITIES_REGISTRY,
  evaluateChannelGates,
  parseAbilitiesRegistry,
  validateDecisionAbilities,
} from "../src/vars/abilities.js";

describe("SpanSchema 仅供 GM durations", () => {
  it("按缺省时间单位（360 天年 / 30 天月）换算并钳制负总量", () => {
    assert.equal(spanToMinutes({ y: 1, m: 1, d: 1, h: 1, min: 1 }), 518400 + 43200 + 1440 + 61);
    assert.equal(spanToMinutes({ h: -2 }), 0);
    // 自定义时间单位（异世界历法）同口径折算
    assert.equal(spanToMinutes({ d: 1 }, { d: 1200, h: 100 }), 1200);
  });

  it("DecisionPackage 纯结构：inner/action/dialogue 均可省略，非空约束保留，可选非空 relations，拒绝 intent/span", () => {
    const pkg = DecisionPackageSchema.parse({ action: "下山", inner: "得快些", dialogue: "我去去就回。" });
    assert.equal(pkg.action, "下山");
    assert.equal(DecisionPackageSchema.parse({ inner: "x" }).action, undefined);
    // 静态 schema 不再要求最低内容：纯内心/空包都可解析（完整性由能力视图动态判定）
    assert.deepEqual(DecisionPackageSchema.parse({}), {});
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

  it("能力体系未启用（默认视图）：inner 必填 + dialogue|action 至少其一", () => {
    const view = evaluateChannelGates(EMPTY_ABILITIES_REGISTRY, new Set(), false);
    assert.throws(
      () => validateDecisionAbilities(DecisionPackageSchema.parse({ inner: "x" }), view),
      /dialogue 与 action 至少其一/,
    );
    assert.throws(
      () => validateDecisionAbilities(DecisionPackageSchema.parse({ action: "x" }), view),
      /inner 为必填字段/,
    );
    assert.doesNotThrow(() =>
      validateDecisionAbilities(DecisionPackageSchema.parse({ inner: "x", action: "下山" }), view),
    );
  });

  it("沉默+定身只余内心通道：放行仅 inner；全禁：放行空决策", () => {
    const registry = parseAbilitiesRegistry({
      abilities: { voice: {}, body: {}, mind: {} },
      channels: {
        dialogue: { required_abilities: ["voice"] },
        action: { required_abilities: ["body"] },
        inner: { required_abilities: ["mind"] },
      },
    });
    const innerOnly = evaluateChannelGates(registry, new Set(["mind"]), true);
    assert.equal(innerOnly.allowInnerOnly, true);
    assert.doesNotThrow(() => validateDecisionAbilities(DecisionPackageSchema.parse({ inner: "默然" }), innerOnly));
    assert.throws(
      () => validateDecisionAbilities(DecisionPackageSchema.parse({ inner: "默然", dialogue: "喂" }), innerOnly),
      /台词（dialogue）.*缺少能力 \[voice\]/,
    );
    const allDisabled = evaluateChannelGates(registry, new Set(), true);
    assert.equal(allDisabled.allowEmpty, true);
    assert.doesNotThrow(() => validateDecisionAbilities(DecisionPackageSchema.parse({}), allDisabled));
    assert.throws(
      () => validateDecisionAbilities(DecisionPackageSchema.parse({ inner: "想" }), allDisabled),
      /内心（inner）.*缺少能力 \[mind\]/,
    );
  });
});

describe("AdjudicationPackageSchema", () => {
  it("durations span 与 world delta 合法", () => {
    const pkg = AdjudicationPackageSchema.parse({ events: [{ text: "@C0 下山", tags: [["C0"]] }], narrativity: "full", deltas: [{ path: "world.weather", op: "=", value: "fog" }], durations: [{ cid: "C0", span: { min: 5 } }] });
    assert.equal(pkg.durations[0]!.span.min, 5);
  });

  it("事件 tags 为 DNF 渠道链 string[][]（接收合法链/广播空链，拒绝旧对象与空 TAG 名）", () => {
    const pkgWith = (tags: unknown) => ({
      events: [{ text: "x", tags }],
      narrativity: "skip",
      deltas: [],
      durations: [],
    });
    assert.doesNotThrow(() => AdjudicationPackageSchema.parse(pkgWith([])));
    assert.doesNotThrow(() => AdjudicationPackageSchema.parse(pkgWith([[]])));
    assert.doesNotThrow(() => AdjudicationPackageSchema.parse(pkgWith([["C0"]])));
    assert.doesNotThrow(() => AdjudicationPackageSchema.parse(pkgWith([["aud", "C0"], ["vis", "C0"]])));
    assert.throws(() => AdjudicationPackageSchema.parse(pkgWith([{ name: "C0", level: 19 }])));
    assert.throws(() => AdjudicationPackageSchema.parse(pkgWith([[""]])));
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

  it("形状：action（动作名）非空、targetIds 允许空数组且元素为严格 CID 或 @CID", () => {
    for (const marker of [actionMarker, { ...actionMarker, targetIds: ["@C0", "C1001"] }]) {
      assert.deepEqual(MarkerSchema.parse(marker), marker);
    }
    assert.deepEqual(
      MarkerSchema.parse({ type: "action", action: "攻击", targetIds: [] }),
      { type: "action", action: "攻击", targetIds: [] },
    );
    assert.deepEqual(
      MarkerSchema.parse({ type: "action", action: "攻击" }),
      { type: "action", action: "攻击", targetIds: [] },
      "targetIds 缺省 = []",
    );
    assert.deepEqual(
      MarkerSchema.parse({ type: "action", action: "攻击", selections: { item: "sword" } }),
      { type: "action", action: "攻击", targetIds: [], selections: { item: "sword" } },
    );
    for (const marker of [
      { ...actionMarker, action: "" },
      { ...actionMarker, targetIds: ["player"] },
      { ...actionMarker, targetIds: ["c1001"] },
      { ...actionMarker, extra: true },
      { ...actionMarker, selections: { "": "x" } },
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

  it("DecisionPackage.ui_markers 与 UI-Event 新协议 schema 严格校验", () => {
    assert.deepEqual(DecisionPackageSchema.parse({ ui_markers: ["shop:bought"] }).ui_markers, ["shop:bought"]);
    assert.throws(() => DecisionPackageSchema.parse({ ui_markers: [""] }));

    assert.equal(
      UiEventResponseSchema.safeParse({ event: "shop", vars: { "world.gold": 1 }, done: true, summary: "买了剑" }).success,
      true,
    );
    assert.equal(
      UiEventResponseSchema.safeParse({ event: "shop", dismiss: true, summary: "离开" }).success,
      true,
    );
    assert.equal(
      UiEventResponseSchema.safeParse({ event: "shop", dismiss: true, done: false }).success,
      false,
    );

    assert.equal(
      NpcUiEventActionSchema.safeParse({ action: "call_generator", generator: "stock", count: 2 }).success,
      true,
    );
    assert.equal(
      NpcUiEventActionSchema.safeParse({ action: "submit", vars: { "self.hp": 10 }, done: false, summary: "继续" }).success,
      true,
    );
    assert.equal(
      NpcUiEventActionSchema.safeParse({ action: "dismiss", summary: "取消" }).success,
      true,
    );
    assert.equal(
      NpcUiEventActionSchema.safeParse({ action: "call_generator", generator: "stock", count: 11 }).success,
      false,
    );

    assert.equal(
      UiEventGenerateRequestSchema.safeParse({
        event: "shop",
        generator: "stock",
        pendingId: "p1",
        count: 3,
        excludeNames: ["旧剑"],
        previewVars: { "world.gold": 5 },
      }).success,
      true,
    );
    assert.equal(
      UiEventGenerateRequestSchema.safeParse({ event: "shop", generator: "stock", extra: 1 }).success,
      false,
    );
  });
});
