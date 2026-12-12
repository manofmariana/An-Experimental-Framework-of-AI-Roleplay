import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planActorDecision } from "../src/application/actorEffects.js";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import type { PlaceholderCatalog } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import type { PromptTemplate } from "../src/compile/template.js";
import type { TruthStores } from "../src/truth/stores.js";
import { DecisionPackageSchema, type DecisionPackage } from "../src/types.js";
import { buildCharacterState, buildDecision, buildProjectionHost, buildTagsPool, buildTruthStores } from "./builders/index.js";

// ---------------------------------------------------------------------------
// 标记通知末端（characters[*].workingset[*].{leave,contact,gm_request}）：
// 消费点写入角色根 workingset[] 的通知末端；confirm 不生成通知；
// 按内容侧 tags 过滤注入（leave/gm_request = {vis@1}；contact = {aud@1, vis@1, target@2, methods@3}）；
// GM 裁决（skip）或正文步清空；支持 VarChange 倒序回溯。
// ---------------------------------------------------------------------------

function decision(overrides?: Record<string, unknown>): DecisionPackage {
  return DecisionPackageSchema.parse(buildDecision(overrides));
}

function makeTruth(c0Attach: string[] = ["aud", "vis"]): TruthStores {
  return buildTruthStores({
    characters: {
      C0: buildCharacterState({
        cid: "C0",
        isPlayer: true,
        appearance: true,
        vars: {
          attachtags: { value: c0Attach, tags: [] },
          has_tag: buildTagsPool(c0Attach, { cid: "C0", locationName: "loc", channel: null }),
        },
      }),
      C1001: buildCharacterState({
        cid: "C1001",
        appearance: true,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["C0", "C1002"] }],
        vars: {
          attachtags: { value: ["aud", "vis"], tags: [] },
          has_tag: buildTagsPool(["aud", "vis"], { cid: "C1001", locationName: "loc", channel: null }),
        },
      }),
      C1002: buildCharacterState({
        cid: "C1002",
        appearance: true,
        location: { name: "loc_B", level: 1 },
        tools: [{ name: "接听", methods: ["A", "V"], list: [] }],
        vars: {
          attachtags: { value: ["aud", "vis"], tags: [] },
          has_tag: buildTagsPool(["aud", "vis"], { cid: "C1002", locationName: "loc_B", channel: null }),
        },
      }),
    },
  });
}

describe("标记 → workingset 通知末端与内容侧 TAG", () => {
  it("leave：频道持有者生成 workingset_item.leave（{vis@1}）；confirm 不生成通知", () => {
    const truth = makeTruth();
    truth.characters.setVars("C1001", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    planActorDecision(truth, { cid: "C1001", stepSeq: 1, pkg: decision({ markers: [{ type: "leave" }] }), rollDice: () => 1 });
    const item = truth.characters.get("C1001").workingset[0]!;
    assert.equal(item.leave, "【系统通知】@C1001 结束了远程通话");
    assert.equal(item.contact, undefined);
    const treeWs = (truth.characters.tree("C1001")["workingset"] as Record<string, unknown>[])[0]!;
    assert.deepEqual((treeWs["leave"] as { tags: unknown[] }).tags, [{ name: "vis", level: 1 }]);

    planActorDecision(truth, { cid: "C1002", stepSeq: 2, pkg: decision({ markers: [{ type: "confirm" }] }), rollDice: () => 1 });
    const c2Item = truth.characters.get("C1002").workingset[0]!;
    assert.equal(c2Item.leave, undefined);
    assert.equal(c2Item.contact, undefined);
    assert.equal(c2Item.gm_request, undefined);
  });

  it("contact：写入 workingset_item.contact 并挂 感知@1 + 目标 cid@2 + methods@3", () => {
    const truth = makeTruth();
    planActorDecision(truth, {
      cid: "C1001",
      stepSeq: 1,
      pkg: decision({ markers: [{ type: "contact", tool: "电话", targets: ["@C1002"] }] }),
      rollDice: () => 1,
    });
    const item = truth.characters.get("C1001").workingset[0]!;
    assert.equal(item.contact, "【系统通知】@C1001 通过「电话」联系 @C1002");
    const treeWs = (truth.characters.tree("C1001")["workingset"] as Record<string, unknown>[])[0]!;
    assert.deepEqual((treeWs["contact"] as { tags: unknown[] }).tags, [
      { name: "aud", level: 1 },
      { name: "vis", level: 1 },
      { name: "C1002", level: 2 },
      { name: "A", level: 3 },
      { name: "V", level: 3 },
    ]);
  });
});

describe("通知末端占位符渲染与生命周期", () => {
  const CATALOG: PlaceholderCatalog = {
    scene: {
      description: "当前场景（通知末端）",
      traversal: "per-placeholder",
      sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
      segments: [
        { kind: "entry", skipIfEmpty: true, pass: { template: "{characters[*].workingset[*].leave}" } },
        { kind: "entry", skipIfEmpty: true, pass: { template: "{characters[*].workingset[*].contact}" } },
        { kind: "entry", skipIfEmpty: true, pass: { template: "{characters[*].workingset[*].gm_request}" } },
      ],
    },
  };
  const TEMPLATE: PromptTemplate = { id: "t", modules: [{ key: "m", role: "user", content: "{{scene}}" }] };

  function renderFor(reader: Parameters<typeof buildProjectionHost>[0], truth: TruthStores): string {
    return renderPrompt(TEMPLATE, CATALOG, buildProjectionHost(reader, truth))
      .map((message) => message.content)
      .join("\n");
  }

  it("leave 通知按 tags 过滤注入：持 vis 者见、不持者不见；GM 恒见", () => {
    const truth = makeTruth();
    truth.characters.setVars("C1001", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    planActorDecision(truth, { cid: "C1001", stepSeq: 1, pkg: decision({ markers: [{ type: "leave" }] }), rollDice: () => 1 });
    assert.ok(renderFor({ kind: "character", cid: "C0" }, truth).includes("【系统通知】@C1001 结束了远程通话"));
    assert.ok(renderFor({ kind: "gm" }, truth).includes("【系统通知】@C1001 结束了远程通话"));

    const blind = makeTruth([]);
    blind.characters.setVars("C1001", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    planActorDecision(blind, { cid: "C1001", stepSeq: 1, pkg: decision({ markers: [{ type: "leave" }] }), rollDice: () => 1 });
    assert.ok(!renderFor({ kind: "character", cid: "C0" }, blind).includes("系统通知"));
  });

  it("contact 通知：目标（持频道 + 工具 AV + 自身 cid 归属）见，非目标不见", () => {
    const truth = makeTruth();
    planActorDecision(truth, {
      cid: "C1001",
      stepSeq: 1,
      pkg: decision({ markers: [{ type: "contact", tool: "电话", targets: ["C1002"] }] }),
      rollDice: () => 1,
    });
    const text = "【系统通知】@C1001 通过「电话」联系 @C1002";
    assert.ok(renderFor({ kind: "character", cid: "C1002" }, truth).includes(text), "目标持有频道 → 可见");
    assert.ok(!renderFor({ kind: "character", cid: "C0" }, truth).includes(text), "非目标归属级不满足 → 不放行");
  });

  it("GM（skip）清算后工作集清空", () => {
    const truth = makeTruth();
    truth.characters.setVars("C1001", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    planActorDecision(truth, { cid: "C1001", stepSeq: 1, pkg: decision({ markers: [{ type: "leave" }] }), rollDice: () => 1 });
    assert.equal(truth.characters.get("C1001").workingset.length, 1);
    let n = 0;
    planGmAdjudication(truth, {
      seq: 2,
      pkg: {
        events: [],
        narrativity: "skip",
        deltas: [],
        durations: [{ cid: "C1001", span: { min: 5 } }],
      },
      roundCids: ["C1001"],
      allocateEventId: () => `evt_${String((n += 1)).padStart(4, "0")}`,
      rollDice: () => 1,
    });
    assert.deepEqual(truth.characters.get("C1001").workingset, []);
  });
});
