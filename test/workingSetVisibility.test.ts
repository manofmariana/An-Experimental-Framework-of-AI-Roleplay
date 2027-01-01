import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlaceholderCatalog } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import type { PromptTemplate } from "../src/compile/template.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { buildCharacterState, buildProjectionHost, buildTagsPool, buildTruthStores } from "./builders/index.js";

// ---------------------------------------------------------------------------
// 角色根 workingset[] 可见域测试：
// 言行末端通过落盘四根 + per-placeholder + sortBy(seq) + skipIfEmpty 拼装：
// - A = 频道@2 + channel_methods@3；B/缺省 = 地点@2；
// - inner = 空 tags（自然继承角色根 cid@1，自身与系统全知可见，vars-tags 可扩展 ide 读心）；
// - 退场后台角色顶层 workingset 跳过 {fappear, 19}，仍由自身内容 TAG 控制；
// - 同非零组同先攻他人 workingset 剥离 dialogue/action/inner，保留通知末端。
// ---------------------------------------------------------------------------

const DEFAULT_SPEECH = "同地都能听到的话。";
const CHANNEL_SPEECH = "只对频道说的话。";
const LOCAL_ACTION = "只对同地做的动作。";
const SECRET_INNER = "不能被旁人听见的心声。";

const CATALOG: PlaceholderCatalog = {
  scene: {
    description: "当前场景（可见域 + 失聪降级）",
    traversal: "per-placeholder",
    sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
    segments: [
      {
        kind: "entry",
        skipIfEmpty: true,
        pass: { template: "##@{characters[*].cid} 行动：{characters[*].workingset[*].action}" },
      },
      {
        kind: "entry",
        skipIfEmpty: true,
        pass: { template: "##@{characters[*].cid} 内心：{characters[*].workingset[*].inner}" },
      },
      {
        kind: "entry",
        skipIfEmpty: true,
        pass: {
          template: "##@{characters[*].cid} 发言：{characters[*].workingset[*].dialogue}",
          branches: [{ tokens: ["location", "vis"], template: "【失聪】只看见 @{characters[*].cid} 嘴唇在动，听不清内容。" }],
        },
      },
    ],
  },
  scene_fallback: {
    description: "当前场景（不放行侧保底渲染）",
    traversal: "per-placeholder",
    sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
    segments: [
      {
        kind: "entry",
        skipIfEmpty: true,
        pass: { template: "##@{characters[*].cid} 发言：{characters[*].workingset[*].dialogue}" },
        fail: { template: "【感知到一阵动静，但无从得知内容】" },
      },
    ],
  },
};

const TEMPLATE: PromptTemplate = {
  id: "t",
  modules: [
    { key: "m1", role: "user", content: "{{scene}}" },
    { key: "m2", role: "user", content: "{{scene_fallback}}" },
  ],
};

function makeTruth(
  varsTagsChar: Record<string, unknown> = {
    tags: [{ category: "cid", level: 1 }],
    children: { cid: { detags: [{ category: "cid", level: 1 }] } },
  },
): TruthStores {
  const channeled = { channel: 5, channel_role: "principal" as const, channel_methods: ["A", "V"] };
  const truth = buildTruthStores({
    sysStructs: {
      varsTags: { world: {}, character: varsTagsChar },
    },
    characters: {
      C0: buildCharacterState({
        cid: "C0",
        isPlayer: true,
        appearance: true,
        location: { name: "loc_A", level: 1 },
        vars: { has_tag: buildTagsPool(["aud", "vis"], { cid: "C0", locationName: "loc_A", channel: null }) },
      }),
      C1001: buildCharacterState({
        cid: "C1001",
        appearance: true,
        location: { name: "loc_A", level: 1 },
        ...channeled,
        vars: {
          has_tag: buildTagsPool(["aud", "vis"], {
            cid: "C1001",
            locationName: "loc_A",
            channel: 5,
            channelMethods: ["A", "V"],
          }),
        },
      }),
      C1002: buildCharacterState({
        cid: "C1002",
        appearance: true,
        location: { name: "loc_B", level: 1 },
        ...channeled,
        vars: {
          has_tag: buildTagsPool(["aud", "vis"], {
            cid: "C1002",
            locationName: "loc_B",
            channel: 5,
            channelMethods: ["A", "V"],
          }),
        },
      }),
      C1003: buildCharacterState({
        cid: "C1003",
        appearance: true,
        location: { name: "loc_A", level: 1 },
        vars: { has_tag: buildTagsPool(["aud", "vis"], { cid: "C1003", locationName: "loc_A", channel: null }) },
      }),
      // 失聪读者：只持 vis（同地、不在频道）
      C1004: buildCharacterState({
        cid: "C1004",
        appearance: true,
        location: { name: "loc_A", level: 1 },
        vars: { has_tag: buildTagsPool(["vis"], { cid: "C1004", locationName: "loc_A", channel: null }) },
      }),
      // 读心读者：持 ide，通过 vars-tags 对 workingset[*].inner 追加 ide@2 可读他人内心
      C1005: buildCharacterState({
        cid: "C1005",
        appearance: true,
        location: { name: "loc_A", level: 1 },
        vars: { has_tag: buildTagsPool(["aud", "vis", "ide"], { cid: "C1005", locationName: "loc_A", channel: null }) },
      }),
    },
  });
  truth.characters.appendWorkingSetItem(
    "C1001",
    buildWorkingSetItemNode({
      stepSeq: 1,
      actorCid: "C1001",
      visibility: "B",
      locationName: "loc_A",
      channel: 5,
      channelMethods: ["A", "V"],
      inner: SECRET_INNER,
      dialogue: DEFAULT_SPEECH,
    }),
  );
  truth.characters.appendWorkingSetItem(
    "C1001",
    buildWorkingSetItemNode({
      stepSeq: 2,
      actorCid: "C1001",
      visibility: "A",
      locationName: "loc_A",
      channel: 5,
      channelMethods: ["A", "V"],
      dialogue: CHANNEL_SPEECH,
    }),
  );
  truth.characters.appendWorkingSetItem(
    "C1001",
    buildWorkingSetItemNode({
      stepSeq: 3,
      actorCid: "C1001",
      visibility: "B",
      locationName: "loc_A",
      channel: 5,
      channelMethods: ["A", "V"],
      action: LOCAL_ACTION,
    }),
  );
  return truth;
}

describe("频道/地点可见域 + inner 读心扩展：characters[*].workingset[*]", () => {
  it("频道内读者（持频道 + channel_methods）：只有字段 A 可见；缺省 B 与字段 B 不可见；他人 inner 不可见", () => {
    const truth = makeTruth();
    const out = renderPrompt(TEMPLATE, CATALOG, buildProjectionHost({ kind: "character", cid: "C1002" }, truth))
      .map((m) => m.content)
      .join("\n");
    assert.ok(out.includes(CHANNEL_SPEECH), "字段 A = 只对同频道可见");
    assert.ok(!out.includes(DEFAULT_SPEECH), "缺省 = B（只对同地），异地频道成员不可见");
    assert.ok(!out.includes(LOCAL_ACTION), "字段 B = 只对同地，异地频道成员不可见");
    assert.ok(!out.includes(SECRET_INNER), "他人 inner 受角色根 cid@1 不可见");
  });

  it("同地不在频道读者：缺省 B 与字段 B 可见；字段 A 不放行且 fail 保底渲染生效", () => {
    const truth = makeTruth();
    const [scene, fallback] = renderPrompt(TEMPLATE, CATALOG, buildProjectionHost({ kind: "character", cid: "C1003" }, truth))
      .map((m) => m.content);
    assert.ok(scene!.includes(DEFAULT_SPEECH), "缺省 = B，同地可见");
    assert.ok(scene!.includes(LOCAL_ACTION), "字段 B = 同地可见");
    assert.ok(!scene!.includes(CHANNEL_SPEECH), "无频道者对字段 A 不放行");
    assert.ok(!scene!.includes(SECRET_INNER));
    assert.ok(fallback!.includes("【感知到一阵动静，但无从得知内容】"), "不放行侧保底渲染生效");
    assert.ok(!fallback!.includes(CHANNEL_SPEECH));
  });

  it("失聪读者（只持 vis）：pass.branches 命中 [location,vis] 降级分支且不泄露原台词", () => {
    const truth = makeTruth();
    const [scene] = renderPrompt(TEMPLATE, CATALOG, buildProjectionHost({ kind: "character", cid: "C1004" }, truth))
      .map((m) => m.content);
    assert.ok(scene!.includes("【失聪】只看见 @C1001 嘴唇在动，听不清内容。"));
    assert.ok(!scene!.includes(DEFAULT_SPEECH));
    assert.ok(!scene!.includes(CHANNEL_SPEECH));
  });

  it("属主自身恒见 inner；vars-tags 对 workingset.inner 追加 ide@1 后读心读者可见他人 inner", () => {
    const ownTruth = makeTruth();
    const ownScene = renderPrompt(TEMPLATE, CATALOG, buildProjectionHost({ kind: "character", cid: "C1001" }, ownTruth))[0]!.content;
    assert.ok(ownScene.includes(SECRET_INNER), "属主自己恒见 inner");

    const telepathTruth = makeTruth({
      tags: [{ category: "cid", level: 1 }],
      children: {
        cid: { detags: [{ category: "cid", level: 1 }] },
        workingset: {
          array: "workingset_item",
          element: {
            children: {
              inner: { tags: [{ name: "ide", level: 1 }] },
            },
          },
        },
      },
    });
    const telepathScene = renderPrompt(
      TEMPLATE,
      CATALOG,
      buildProjectionHost({ kind: "character", cid: "C1005" }, telepathTruth),
    )[0]!.content;
    assert.ok(telepathScene.includes(SECRET_INNER), "持 ide 读者通过 vars-tags 附加 TAG 读取他人 inner");
  });

  it("离场退后台角色顶层 workingset 跳过 {fappear, 19}：同地在前台成员仍可见其通知", () => {
    const truth = makeTruth();
    truth.characters.setVars("C1001", { appearance: false, group: 0, timer: null });
    truth.characters.appendWorkingSetItem(
      "C1001",
      buildWorkingSetItemNode({
        stepSeq: 4,
        actorCid: "C1001",
        visibility: "B",
        locationName: "loc_A",
        channel: null,
        channelMethods: [],
        leave: true,
      }),
    );
    const catalog: PlaceholderCatalog = {
      leaveOnly: {
        description: "离场通知",
        traversal: "per-placeholder",
        sortBy: { path: "characters[*].workingset[*].seq", type: "number", dir: "asc" },
        segments: [{ kind: "entry", skipIfEmpty: true, pass: { template: "{characters[*].workingset[*].leave}" } }],
      },
    };
    const tpl: PromptTemplate = { id: "t", modules: [{ key: "m", role: "user", content: "{{leaveOnly}}" }] };
    const text = renderPrompt(tpl, catalog, buildProjectionHost({ kind: "character", cid: "C1003" }, truth))[0]!.content;
    assert.ok(text.includes("【系统通知】@C1001 结束了远程通话"));
  });

  it("同非零组同先攻读视图隔离：剥离言行末端，保留通知末端", () => {
    const truth = makeTruth();
    truth.characters.setVars("C1001", { group: 2, initiative: { value: 15, group: 2 }, appearance: true });
    truth.characters.setVars("C1003", { group: 2, initiative: { value: 15, group: 2 }, appearance: true });
    truth.characters.appendWorkingSetItem(
      "C1001",
      buildWorkingSetItemNode({
        stepSeq: 4,
        actorCid: "C1001",
        visibility: "B",
        locationName: "loc_A",
        channel: null,
        channelMethods: [],
        dialogue: "同批隐藏台词",
        gmRequest: true,
      }),
    );
    const view = buildProjectionHost({ kind: "character", cid: "C1003" }, truth).vars();
    const c1001Ws = (view.characters["C1001"] as Record<string, unknown>)["workingset"] as Record<string, unknown>[];
    // seq 1-3 纯言行条目已被过滤掉；仅保留含 gm_request 的第 4 条（且剥离 dialogue）
    assert.equal(c1001Ws.length, 1);
    assert.equal(Object.hasOwn(c1001Ws[0]!, "dialogue"), false);
    assert.equal(Object.hasOwn(c1001Ws[0]!, "gm_request"), true);
    // 落盘真相本身丝毫未动
    assert.equal(truth.characters.get("C1001").workingset.length, 4);
  });
});
