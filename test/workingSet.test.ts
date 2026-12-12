import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlaceholderCatalog } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import type { PromptTemplate } from "../src/compile/template.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import { buildCharacterState, buildProjectionHost, buildTagsPool, buildTruthStores } from "./builders/index.js";

describe("workingset_item 构造、TAG 规则与占位符渲染", () => {
  it("buildWorkingSetItemNode：seq 剥离 cid@1；仅写非空可选末端；dialogue/action 按 A/B 挂 TAG", () => {
    const localItem = buildWorkingSetItemNode({
      stepSeq: 3,
      actorCid: "C1001",
      visibility: "B",
      locationName: "旧灯塔",
      channel: null,
      channelMethods: [],
      inner: "警觉",
      dialogue: "谁？",
    });
    assert.deepEqual(localItem["seq"], { value: 3, tags: [], detags: [{ name: "C1001", level: 1 }] });
    assert.deepEqual(localItem["dialogue"], {
      value: "谁？",
      tags: [
        { name: "aud", level: 1 },
        { name: "vis", level: 1 },
        { name: "旧灯塔", level: 2 },
      ],
    });
    assert.deepEqual(localItem["inner"], { value: "警觉", tags: [] });
    assert.equal(Object.hasOwn(localItem, "action"), false, "无值可选末端不写入键");

    const channelItem = buildWorkingSetItemNode({
      stepSeq: 4,
      actorCid: "C1001",
      visibility: "A",
      locationName: "旧灯塔",
      channel: 5,
      channelMethods: ["A"],
      action: "比划",
      dialogue: "通话中",
    });
    assert.deepEqual(channelItem["action"], {
      value: "比划",
      tags: [
        { name: "vis", level: 1 },
        { name: "5", level: 2 },
        { name: "A", level: 3 },
      ],
    });
    assert.deepEqual(channelItem["dialogue"], {
      value: "通话中",
      tags: [
        { name: "aud", level: 1 },
        { name: "vis", level: 1 },
        { name: "5", level: 2 },
        { name: "A", level: 3 },
      ],
    });
  });

  it("contact / gm_request / leave / action_notice 通知末端构造正确 TAG 与文案", () => {
    const item = buildWorkingSetItemNode({
      stepSeq: 5,
      actorCid: "C1001",
      visibility: "B",
      locationName: "loc",
      channel: null,
      channelMethods: [],
      gmRequest: true,
      leave: true,
      contact: { tool: "视频", targets: ["C1002"], methods: ["A", "V"] },
      actionNotice: "甲 对 乙 使用了攻击",
    });
    assert.deepEqual(item["gm_request"], { value: "【系统通知】@C1001 请求 GM 裁决", tags: [{ name: "vis", level: 1 }] });
    assert.deepEqual(item["leave"], { value: "【系统通知】@C1001 结束了远程通话", tags: [{ name: "vis", level: 1 }] });
    assert.deepEqual(item["action_notice"], { value: "【行动】甲 对 乙 使用了攻击", tags: [{ name: "vis", level: 1 }] });
    assert.deepEqual(item["contact"], {
      value: "【系统通知】@C1001 通过「视频」联系 @C1002",
      tags: [
        { name: "aud", level: 1 },
        { name: "vis", level: 1 },
        { name: "C1002", level: 2 },
        { name: "A", level: 3 },
        { name: "V", level: 3 },
      ],
    });
  });

  it("current_scene vs current_speech（skipIfEmpty）：跨角色按 seq 升序拼装且正文跳过通知/action", () => {
    const truth = buildTruthStores({
      sysStructs: {
        varsTags: {
          world: {},
          character: {
            tags: [{ category: "cid", level: 1 }],
            children: { cid: { detags: [{ category: "cid", level: 1 }] } },
          },
        },
      },
      characters: {
        C0: buildCharacterState({
          cid: "C0",
          isPlayer: true,
          appearance: true,
          vars: { has_tag: buildTagsPool(["aud", "vis"], { cid: "C0", locationName: "loc", channel: null }) },
        }),
        C1001: buildCharacterState({
          cid: "C1001",
          appearance: true,
          vars: { has_tag: buildTagsPool(["aud", "vis"], { cid: "C1001", locationName: "loc", channel: null }) },
        }),
      },
    });
    truth.characters.appendWorkingSetItem(
      "C1001",
      buildWorkingSetItemNode({
        stepSeq: 2,
        actorCid: "C1001",
        visibility: "B",
        locationName: "loc",
        channel: null,
        channelMethods: [],
        action: "点头",
        inner: "先观察",
        dialogue: "雾大。",
        actionNotice: "甲 看了 玩家",
      }),
    );
    truth.characters.appendWorkingSetItem(
      "C0",
      buildWorkingSetItemNode({
        stepSeq: 1,
        actorCid: "C0",
        visibility: "B",
        locationName: "loc",
        channel: null,
        channelMethods: [],
        dialogue: "你好",
      }),
    );

    const catalog: PlaceholderCatalog = {
      scene: {
        description: "场景",
        traversal: "per-placeholder",
        sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
        segments: [
          { kind: "entry", skipIfEmpty: true, pass: { template: "##@{characters[*].cid} 行动：{characters[*].workingset[*].action}" } },
          { kind: "entry", skipIfEmpty: true, pass: { template: "##@{characters[*].cid} 内心：{characters[*].workingset[*].inner}" } },
          { kind: "entry", skipIfEmpty: true, pass: { template: "##@{characters[*].cid} 发言：{characters[*].workingset[*].dialogue}" } },
          { kind: "entry", skipIfEmpty: true, pass: { template: "{characters[*].workingset[*].action_notice}" } },
        ],
      },
      speech: {
        description: "正文",
        traversal: "per-placeholder",
        sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
        segments: [
          { kind: "entry", skipIfEmpty: true, pass: { template: "##@{characters[*].cid} 发言：{characters[*].workingset[*].dialogue}" } },
          { kind: "entry", skipIfEmpty: true, pass: { template: "##@{characters[*].cid} 内心：{characters[*].workingset[*].inner}" } },
        ],
      },
    };
    const tpl: PromptTemplate = {
      id: "t",
      modules: [
        { key: "s", role: "user", content: "{{scene}}" },
        { key: "p", role: "user", content: "{{speech}}" },
      ],
    };

    const gmText = renderPrompt(tpl, catalog, buildProjectionHost({ kind: "gm" }, truth))[0]!.content;
    assert.ok(gmText.indexOf("你好") < gmText.indexOf("雾大。"), "按 workingset[*].seq 升序交错排列");
    assert.ok(gmText.includes("行动：点头") && gmText.includes("内心：先观察") && gmText.includes("【行动】甲 看了 玩家"));

    const charText = renderPrompt(tpl, catalog, buildProjectionHost({ kind: "character", cid: "C0" }, truth))[0]!.content;
    assert.ok(charText.includes("行动：点头") && charText.includes("发言：雾大。"));
    assert.ok(!charText.includes("先观察"), "他人 inner 受角色根 cid@1 继承隔离");

    const proseText = renderPrompt(tpl, catalog, buildProjectionHost({ kind: "prose" }, truth))[1]!.content;
    assert.ok(proseText.includes("发言：雾大。") && proseText.includes("内心：先观察"));
    assert.ok(!proseText.includes("行动：点头") && !proseText.includes("【行动】"), "current_speech 只含对话与内心");
  });

  it("CharactersStore.appendWorkingSetItem / clearWorkingSet 产出标准 VarChange 并支持倒序回滚", () => {
    const truth = buildTruthStores({
      characters: { C0: buildCharacterState({ cid: "C0", isPlayer: true }) },
    });
    const node = buildWorkingSetItemNode({
      stepSeq: 1,
      actorCid: "C0",
      visibility: "B",
      locationName: "loc",
      channel: null,
      channelMethods: [],
      dialogue: "第一句",
    });
    const addChange = truth.characters.appendWorkingSetItem("C0", node);
    assert.equal(addChange.path, "characters.C0.workingset");
    assert.equal(truth.characters.get("C0").workingset.length, 1);

    const clearChanges = truth.characters.clearWorkingSet("C0");
    assert.equal(clearChanges.length, 1);
    assert.deepEqual(truth.characters.get("C0").workingset, []);
    assert.deepEqual(truth.characters.clearWorkingSet("C0"), [], "已空不再产出多余 VarChange");

    // 倒序回滚：清空还原为 1 条 → 追加还原为 0 条
    truth.characters.revertChange(clearChanges[0]!);
    assert.equal(truth.characters.get("C0").workingset[0]?.dialogue, "第一句");
    truth.characters.revertChange(addChange);
    assert.deepEqual(truth.characters.get("C0").workingset, []);
  });
});
