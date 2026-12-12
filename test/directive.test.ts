import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import type { PlaceholderCatalog } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import type { PromptTemplate } from "../src/compile/template.js";
import { MAX_TAG_LEVEL } from "../src/tags/evaluate.js";
import { SYSTEM_OMNISCIENT_TAG } from "../src/tags/registry.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { buildAdjudication, buildCharacterState, buildProjectionHost, buildTruthStores } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 临时指令（world.directives.{god,writing}）单测与全链验证：
// - 外壳携带 系统全知@20 TAG；同 mode 覆盖写入，空值不产生多余 VarChange；
// - 第四面墙按模板与 TAG 隔离：god_directive → {world.directives.god}（仅 GM），
//   writing_directive → {world.directives.writing}（仅正文），角色不可见；
// - 生命周期：GM 步清空 god，narrativity=skip 时同步清空 writing 与 workingset，
//   非 skip 时保留 writing/workingset 至正文步提交时清空；回溯自动还原。
// ---------------------------------------------------------------------------

function makeTruth(): TruthStores {
  return buildTruthStores({
    characters: {
      C0: buildCharacterState({ isPlayer: true, appearance: true, vars: { has_tag: { value: ["aud", "vis"], tags: [] } } }),
      C1001: buildCharacterState({ appearance: true, vars: { has_tag: { value: ["aud", "vis"], tags: [] } } }),
    },
  });
}

function seedDirectivesAndWorkingset(truth: TruthStores): void {
  truth.characters.appendWorkingSetItem(
    "C1001",
    buildWorkingSetItemNode({
      stepSeq: 1,
      actorCid: "C1001",
      visibility: "B",
      locationName: "loc",
      channel: null,
      channelMethods: [],
      dialogue: "言行素材",
    }),
  );
  truth.world.setDirective("god", "上帝指令α");
  truth.world.setDirective("writing", "写作指令β");
}

function planGm(truth: TruthStores, narrativity: "full" | "brief" | "skip"): void {
  let n = 0;
  planGmAdjudication(truth, {
    seq: 1,
    pkg: {
      events: [],
      narrativity,
      deltas: [],
      durations: [{ cid: "C1001", span: { min: 5 } }],
    },
    roundCids: ["C1001"],
    allocateEventId: () => `evt_${String((n += 1)).padStart(4, "0")}`,
    rollDice: () => 1,
  });
}

describe("world.directives 外壳、读写与清空语义", () => {
  it("setDirective 写入 系统全知@20 外壳；同 mode 覆盖、clearDirectives 幂等", () => {
    const truth = makeTruth();
    const c1 = truth.world.setDirective("god", "起雾");
    assert.equal(c1.path, "world.directives.god");
    const rawGod = (truth.world.world["directives"] as Record<string, unknown>)["god"];
    assert.deepEqual(rawGod, {
      value: "起雾",
      tags: [{ name: SYSTEM_OMNISCIENT_TAG, level: MAX_TAG_LEVEL }],
    });
    truth.world.setDirective("writing", "慢节奏");
    truth.world.setDirective("god", "暴雨");
    assert.deepEqual(truth.world.directives, { god: "暴雨", writing: "慢节奏" });

    const cleared = truth.world.clearDirectives(["god"]);
    assert.equal(cleared.length, 1);
    assert.deepEqual(truth.world.directives, { god: "", writing: "慢节奏" });
    assert.deepEqual(truth.world.clearDirectives(["god"]), [], "已为空不再产生多余 VarChange");
  });
});

describe("落盘变量根与 TAG 隔离（第四面墙 + 读者视角）", () => {
  const CATALOG: PlaceholderCatalog = {
    god: {
      description: "上帝指令",
      segments: [{ kind: "entry", identity: false, skipIfEmpty: true, pass: { template: "{world.directives.god}" } }],
    },
    writing: {
      description: "写作指令",
      segments: [{ kind: "entry", identity: false, skipIfEmpty: true, pass: { template: "{world.directives.writing}" } }],
    },
  };
  const GM_TPL: PromptTemplate = { id: "g", modules: [{ key: "g", role: "user", content: "G:{{god}}" }] };
  const PROSE_TPL: PromptTemplate = { id: "p", modules: [{ key: "w", role: "user", content: "W:{{writing}}" }] };
  const CHAR_TPL: PromptTemplate = {
    id: "c",
    modules: [
      { key: "g", role: "user", content: "G:{{god}}" },
      { key: "w", role: "user", content: "W:{{writing}}" },
    ],
  };

  function renderWith(tpl: PromptTemplate, reader: Parameters<typeof buildProjectionHost>[0], truth: TruthStores): string {
    return renderPrompt(tpl, CATALOG, buildProjectionHost(reader, truth))
      .map((m) => m.content)
      .join("\n");
  }

  it("GM 见上帝指令、正文见写作指令；普通角色受 系统全知@20 隔离两者皆不见", () => {
    const truth = makeTruth();
    seedDirectivesAndWorkingset(truth);
    const gm = renderWith(GM_TPL, { kind: "gm" }, truth);
    assert.ok(gm.includes("上帝指令α"));
    assert.ok(!gm.includes("写作指令β"));

    const prose = renderWith(PROSE_TPL, { kind: "prose" }, truth);
    assert.ok(prose.includes("写作指令β"));
    assert.ok(!prose.includes("上帝指令α"));

    const character = renderWith(CHAR_TPL, { kind: "character", cid: "C1001" }, truth);
    assert.ok(!character.includes("指令"), "角色读者恒不放行指令");
  });
});

describe("指令与工作集生命周期", () => {
  it("narrativity ≠ skip：GM 步清空 god 指令，保留 writing 指令与角色 workingset", () => {
    const truth = makeTruth();
    seedDirectivesAndWorkingset(truth);
    planGm(truth, "brief");
    assert.equal(truth.world.directives.god, "");
    assert.equal(truth.world.directives.writing, "写作指令β");
    assert.equal(truth.characters.get("C1001").workingset.length, 1);
  });

  it("narrativity = skip：GM 步全清 god / writing 指令与全部角色 workingset", () => {
    const truth = makeTruth();
    seedDirectivesAndWorkingset(truth);
    planGm(truth, "skip");
    assert.deepEqual(truth.world.directives, { god: "", writing: "" });
    assert.deepEqual(truth.characters.get("C1001").workingset, []);
  });
});

// ---------------------------------------------------------------------------
// 全链（SessionHarness + fake ChatPort）：一轮内三指令注入位置 + 正文后清空 + 回溯还原
// ---------------------------------------------------------------------------

function worldDirectives(session: GameSession): { god: string; writing: string } {
  const dir = session.snapshot().world["directives"] as { god: { value: string }; writing: { value: string } };
  return { god: dir.god.value, writing: dir.writing.value };
}

describe("三指令注入位置与回溯全链（fake ChatPort 逐 agent 捕获 messages）", () => {
  it("GM 见 god、正文见 writing、角色皆无；正文后清空且回溯到 GM 步自动还原", async () => {
    const h = new SessionHarness();
    const worldId = `w-directive-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
    ]);
    const runId = `run-directive-${process.pid}`;
    const session = h.makeSession(runId, worldId, {
      dice: [5, 20, 50, 50, 50, 50, 100, 100],
      gmIntervalCycles: 2,
      gm: [
        buildAdjudication({
          narrativity: "full",
          durations: [
            { cid: "C0", span: { min: 5 } },
            { cid: "C1001", span: { min: 5 } },
          ],
        }),
      ],
    });

    // 周期 1：C1001 行动（seq1）→ 停等玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 指令提交（等玩家位受理）：上帝 + 写作
    session.submitDirective("god", "上帝指令α");
    session.submitDirective("writing", "写作指令β");
    assert.deepEqual(worldDirectives(session), { god: "上帝指令α", writing: "写作指令β" });

    // 玩家行动（seq2）→ C1001 第二周期（seq3）→ 停等
    await session.handlePlayerInput("玩家发言一");
    const charCall = h.callsText("character:C1001", 3);
    assert.ok(!charCall.includes("上帝指令α") && !charCall.includes("写作指令β"), "角色 activation 两者皆无");

    // 玩家行动（seq4）→ GM（seq5）→ 正文（seq6）
    await session.handlePlayerInput("玩家发言二");
    const gmCall = h.callsText("gm", 5);
    assert.ok(gmCall.includes("玩家发言"), "GM 见玩家言行");
    assert.ok(gmCall.includes("上帝指令α"), "GM 见上帝指令");
    assert.ok(!gmCall.includes("写作指令β"), "GM 不见写作指令");
    const proseCall = h.callsText("prose", 6);
    assert.ok(proseCall.includes("玩家发言"), "正文见玩家言行");
    assert.ok(proseCall.includes("写作指令β"), "正文见写作指令");
    assert.ok(!proseCall.includes("上帝指令α"), "正文不见上帝指令");

    // 正文步提交后：world.directives 与上轮角色 workingset 已清空（下一周期 C1001 seq 7 已进入新工作集）
    assert.deepEqual(worldDirectives(session), { god: "", writing: "" });
    assert.deepEqual(h.charState(session, "C0").workingset, []);
    assert.deepEqual(
      h.charState(session, "C1001").workingset.map((w) => w.seq),
      [7],
    );

    // 回溯到 GM 步（seq5）：prose 步 VarChange 倒序还原 writing 指令与全部角色 workingset
    session.rollbackTo(5);
    assert.equal(worldDirectives(session).writing, "写作指令β", "回溯到 GM 步自动还原 writing 指令");
    assert.ok(h.charState(session, "C0").workingset.length > 0, "回溯到 GM 步自动还原角色 workingset");
    assert.ok(
      h.charState(session, "C1001").workingset.every((w) => w.seq < 5),
      "回溯到 GM 步自动还原上一轮 C1001 workingset",
    );
  });
});
