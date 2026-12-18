/**
 * 建角/晋升（charCreateEffects + gm.create_character）与次级单位运行期调度/回溯应用测试。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyCharCreateOp, buildPrimaryTree, buildPromotedTree, buildSecondaryTree } from "../src/application/charCreateEffects.js";
import { LLMAbortedError } from "../src/llm/chatPort.js";
import { parseSys } from "../src/truth/sysStore.js";
import { unitTierOfTree } from "../src/vars/systemChar.js";
import { TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";
import { ScriptedChatPort } from "./fakes/chatPort.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-charcreate-");

const SWARM_FLOW_TEMPLATE = {
  ...TEST_VARS_TEMPLATE_RAW,
  character: {
    ...TEST_VARS_TEMPLATE_RAW.character,
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      gender: { valueType: "string" },
      age: { valueType: "string" },
      personality: { valueType: "string" },
    },
  },
  swarm_scale: { kind: "table", values: [1, 1.5, 2, 2.5, 3], overflow: "linear" },
};

describe("charCreateEffects 纯确定性建角与晋升", () => {
  it("buildSecondaryTree / buildPrimaryTree / buildPromotedTree 产合规变量树且可逆", () => {
    h.setupWorld(
      "w-pure",
      [
        { id: "C0", name: "主角", isPlayer: true, timer: 0 },
        { id: "C1001", name: "路人甲", timer: null, location: "loc_B" },
      ],
      { varsTemplate: SWARM_FLOW_TEMPLATE },
    );
    const session = h.makeSession("r-pure", "w-pure", { dice: [10] });
    const snap = session.snapshot() as { sys: Record<string, unknown> };
    const parsedSys = parseSys(snap.sys as never);

    const secTree = buildSecondaryTree(
      "C2",
      { op: "create_secondary", name: "黑帮打手", location: "loc_A", unit_count: 3, timer: 0 },
      { name: "黑帮打手", unit_count: 3, reaction: 4 },
      parsedSys.template,
      0,
    );
    assert.equal((secTree["unit_tier"] as { value: unknown }).value, "secondary");
    assert.equal((secTree["unit_count"] as { value: unknown }).value, 3);
    assert.equal((secTree["swarm_multiplier"] as { value: unknown }).value, 2);
    assert.equal(secTree["level"], undefined);
    assert.equal(secTree["relations"], undefined);

    const priTree = buildPrimaryTree(
      "C3",
      { op: "create_primary", name: "调查员", location: "loc_A", timer: 0 },
      {
        name: "调查员",
        gender: "女",
        age: "26",
        personality: "冷静",
        level: { current: 2, upgraded: 2 },
        relations: [{ cid: "C0", name: "主角", impression: "可靠" }],
        initial_memories: ["曾调查旧码头"],
        tools: [{ name: "手机", methods: ["A"], list: ["C0"] }],
      },
      parsedSys.template,
      0,
    );
    assert.equal(unitTierOfTree(priTree), "primary");
    assert.equal((priTree["gender"] as { value: unknown }).value, "女");
    assert.equal(((priTree["level"] as Record<string, { value: unknown }>)["current"])?.value, 2);

    const promoted = buildPromotedTree(
      secTree,
      { op: "promote", cid: "C2", name: "打手头目" },
      {
        name: "打手头目",
        gender: "男",
        age: "34",
        personality: "狡猾",
        level: { current: 1, upgraded: 1 },
        relations: [{ cid: "C0", name: "主角", impression: "对手" }],
        initial_memories: ["被主角击退过"],
      },
      parsedSys.template,
    );
    assert.equal((promoted["unit_tier"] as { value: unknown }).value, "primary");
    assert.equal((promoted["unit_count"] as { value: unknown }).value, 1);
    assert.equal((promoted["swarm_multiplier"] as { value: unknown }).value, 1);
    assert.equal((promoted["name"] as { value: unknown }).value, "打手头目");

    assert.throws(
      () => buildPromotedTree(priTree, { op: "promote", cid: "C3" }, undefined, parsedSys.template),
      /只有次级单位可以晋升/,
    );
  });

  it("applyCharCreateOp 支持省略与显式 cid 归一化", () => {
    h.setupWorld("w-cid", [
      { id: "C0", name: "主角", isPlayer: true, timer: 0 },
      { id: "C1001", name: "路人甲", timer: null, location: "loc_B" },
    ]);
    const session = h.makeSession("r-cid", "w-cid", { dice: [10] });
    const truth = (session as unknown as { liveTruth: () => Parameters<typeof applyCharCreateOp>[0] }).liveTruth();
    const parsedSys = parseSys(truth.sys.saveData());

    const created = applyCharCreateOp(
      truth,
      { op: "create_secondary", name: "巡警", location: "loc_A", cid: "C9" },
      { name: "巡警", unit_count: 2 },
      parsedSys,
    );
    assert.equal(created.cid, "C9");
    assert.equal(truth.characters.get("C9").unit_count, 2);
  });
});

describe("GameSession 建角/晋升与次级单位步进/回溯集成", () => {
  it("GM char_ops 创建次级单位 → 次级单位走 secondary.decision → 晋升为主角色 → 回溯完整还原", async () => {
    h.setupWorld(
      "w-flow",
      [
        { id: "C0", name: "主角", isPlayer: true, timer: 0, location: "loc_A" },
        { id: "C1001", name: "路人甲", timer: null, location: "loc_B" },
      ],
      { varsTemplate: SWARM_FLOW_TEMPLATE },
    );

    const session = h.makeSession("r-flow", "w-flow", {
      options: { rollDice: () => 10 },
      gm: [
        // 1) 首轮 GM 裁决（创建次级单位 C1002，timer 偏移 +1）
        {
          events: [{ text: "两名巡卫现身街头。", tags: [] }],
          narrativity: "brief",
          deltas: [],
          char_ops: [
            {
              op: "create_secondary",
              name: "街头巡卫",
              location: "loc_A",
              unit_count: 2,
              timer: 1,
            },
          ],
          durations: [{ cid: "C0", span: { min: 2 } }],
        },
        // 2) gm.create_character 输出
        {
          name: "街头巡卫",
          unit_count: 2,
          reaction: 4,
          vars: { attachtags: ["aud", "vis"] },
        },
        // 3) 次轮 GM 裁决（仅 C1002 行动后触发，晋升 C1002）
        {
          events: [{ text: "巡卫队长站了出来。", tags: [] }],
          narrativity: "skip",
          deltas: [],
          char_ops: [
            {
              op: "promote",
              cid: "C1002",
              name: "巡卫队长",
            },
          ],
          durations: [{ cid: "C1002", span: { min: 2 } }],
        },
        // 4) gm.create_character 晋升补全输出
        {
          name: "巡卫队长",
          gender: "男",
          age: "30",
          personality: "果断",
          level: { current: 2, upgraded: 2 },
          relations: [{ cid: "C0", name: "主角", impression: "可疑人员" }],
          initial_memories: ["奉命盘查主角"],
          tools: [{ name: "哨子", methods: ["A"], list: ["C0"] }],
        },
      ],
    });

    // 玩家输入 → C0(seq1) → GM建角C1002(seq2) → 正文(seq3) → C1002次级决策(seq4) → GM晋升C1002(seq5)
    await session.handlePlayerInput("观察周围");
    assert.ok(
      h.calls.some(
        (c) => c.agent === "gm" && c.messages.some((m) => m.content.includes("# 建角请求")),
      ),
      "应调用 gm.create_character",
    );
    assert.ok(
      h.calls.some((c) => c.agent === "secondary:C1002"),
      "次级单位决策应使用 secondary:<cid> agent 身份",
    );
    const secCall = h.calls.find((c) => c.agent === "secondary:C1002")!;
    assert.ok(
      secCall.messages.some((m) => m.content.includes("次级单位决策协议")),
      "次级单位应渲染 secondary.decision 模板",
    );

    // 晋升后（seq=5）变为 primary
    const afterPromote = session.snapshot() as {
      characters: Record<string, Record<string, { value: unknown }>>;
    };
    assert.equal(afterPromote.characters["C1002"]!["unit_tier"]?.value, "primary");
    assert.equal(afterPromote.characters["C1002"]!["unit_count"]?.value, 1);
    assert.equal(afterPromote.characters["C1002"]!["swarm_multiplier"]?.value, 1);
    assert.equal(afterPromote.characters["C1002"]!["name"]?.value, "巡卫队长");

    // 回溯到 seq=2（建角后、晋升前）应看到 secondary 状态；回溯到 seq=1 应彻底移除 C1002
    session.rollbackTo(2);
    const atCreate = session.snapshot() as {
      characters: Record<string, Record<string, { value: unknown }>>;
    };
    assert.equal(atCreate.characters["C1002"]!["unit_tier"]?.value, "secondary");
    assert.equal(atCreate.characters["C1002"]!["unit_count"]?.value, 2);
    assert.equal(atCreate.characters["C1002"]!["swarm_multiplier"]?.value, 1.5);

    session.rollbackTo(1);
    const afterRollback = session.snapshot() as {
      characters: Record<string, Record<string, { value: unknown }>>;
    };
    assert.equal(afterRollback.characters["C1002"], undefined, "回溯到创建前应撤销建角与晋升");
  });

  it("executeCharOp 独立建角入口可提交新次级单位", async () => {
    h.setupWorld(
      "w-exec",
      [
        { id: "C0", name: "主角", isPlayer: true, timer: 0 },
        { id: "C1001", name: "路人甲", timer: null, location: "loc_B" },
      ],
      { varsTemplate: SWARM_FLOW_TEMPLATE },
    );
    const session = h.makeSession("r-exec", "w-exec", {
      options: { rollDice: () => 10 },
      gm: [
        {
          name: "无人机群",
          unit_count: 5,
          vars: { attachtags: ["aud", "vis"] },
        },
      ],
    });

    const result = await session.executeCharOp({
      op: "create_secondary",
      name: "无人机群",
      location: "loc_A",
      unit_count: 5,
      timer: 0,
    });
    assert.equal(result.cid, "C1002");
    const snap = session.snapshot() as {
      characters: Record<string, Record<string, { value: unknown }>>;
    };
    assert.equal(snap.characters["C1002"]!["swarm_multiplier"]?.value, 3);
  });

  it("stepGm 中 char_ops 中途失败/中止时，不把 planGmAdjudication 的半状态泄漏到 liveTruth", async () => {
    h.setupWorld("w-abort", [
      { id: "C0", name: "主角", isPlayer: true, timer: 0, location: "loc_A" },
      { id: "C1001", name: "路人甲", timer: null, location: "loc_B" },
    ]);
    const abortingGm = new ScriptedChatPort((req) => {
      if (req.messages.some((m) => m.content.includes("# 建角请求"))) {
        throw new LLMAbortedError("{", "");
      }
      return {
        text: JSON.stringify({
          events: [{ text: "半途而废的事件", tags: [] }],
          narrativity: "skip",
          deltas: [{ path: "characters.C0.reaction", op: "=", value: 99 }],
          char_ops: [{ op: "create_secondary", name: "卫兵", location: "loc_A", timer: 0 }],
          durations: [{ cid: "C0", span: { min: 1 } }],
        }),
        reasoning: "",
        usage: { hit: 0, miss: 0, output: 0 },
      };
    });
    const session = h.makeSession("r-abort", "w-abort", {
      options: {
        rollDice: () => 10,
        chatPorts: {
          ...h.llm.ports,
          gm: abortingGm,
        },
      },
    });

    await session.handlePlayerInput("试探");
    const snap = session.snapshot() as {
      characters: Record<string, Record<string, { value: unknown }>>;
      events: readonly unknown[];
    };
    assert.equal(snap.characters["C0"]!["reaction"]?.value, 5, "未提交的 delta 不得泄漏进 liveTruth");
    assert.equal(snap.events.length, 0, "未提交的 event 不得泄漏进 liveTruth");
    assert.equal(snap.characters["C1002"], undefined);
  });
});
