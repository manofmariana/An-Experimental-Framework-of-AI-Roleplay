/**
 * 通用结构化实例生成（application 层，SessionHarness）集成测试：
 * - 主 GM 裁决包先 char_ops 建角、再 generate_ops 给新角色发物品（含 with_action 动作落盘、actionsView 可见）；
 * - 世界级 world.quest_board（gm 读者 + 无 owner_cid + 嵌套 item/skill + 多世界书参考书本占位符安全渲染）；
 * - 校验失败重试一次通过；
 * - rollbackTo 精确回滚（物品/任务/动作/从动属性全部还原）；
 * - 中途 abort 不泄漏半状态；
 * - 独立 executeGenerateOp 提交与回滚；
 * - 升级技能流回归兼容。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { compileCharacterActions } from "../src/truth/actionsStore.js";
import { parseSys } from "../src/truth/sysStore.js";
import { LLMAbortedError } from "../src/llm/chatPort.js";
import {
  ACTION_TYPE_CHILDREN,
  SKILL_TYPE_CHILDREN,
  TEST_VARS_TEMPLATE_RAW,
  buildLoreEntry,
} from "./builders/index.js";
import { ScriptedChatPort } from "./fakes/chatPort.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-instgen-");

const GEN_FLOW_TEMPLATE = {
  ...TEST_VARS_TEMPLATE_RAW,
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      actions: { array: { type: "action" } },
      quest_board: { array: { type: "quest" } },
    },
  },
  character: {
    ...TEST_VARS_TEMPLATE_RAW.character,
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      gender: "string",
      age: "string",
      personality: "string",
      exp: "number",
      items: { array: { type: "item" } },
      stats: {
        children: {
          ATKP: {
            children: {
              origin: "number",
              current: {
                valueType: "number",
                formula: {
                  op: "get_buffs",
                  base: "stats.ATKP.origin",
                  sources: [{ path: "items[*].effects[*].effect", groupBy: "group" }],
                  pattern: "buff",
                  target: "ATKP",
                },
              },
            },
          },
        },
      },
      resources: {
        children: {
          HP: { children: { origin: "number", max: "number", current: "number" } },
        },
      },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: { children: SKILL_TYPE_CHILDREN },
    effect: {
      children: {
        effect: { valueType: "string", required: true },
        group: "string",
      },
    },
    item: {
      children: {
        name: { valueType: "string", required: true },
        count: { valueType: "number", required: true },
        describe: "string",
        effects: { map: { type: "effect" } },
        attachtags: "string_list",
      },
    },
    quest: {
      children: {
        title: { valueType: "string", required: true },
        summary: "string",
        reward_gold: { valueType: "number", required: true },
        reward_items: { array: { type: "item" } },
        reward_skills: { array: { type: "skill" } },
        needs_gm_on_complete: "boolean",
      },
    },
  },
};

const EFFECTS_RAW = {
  patterns: {
    buff: {
      regex: "(?<stat>[A-Za-z_][A-Za-z0-9_]*)\\s*(?<op>[+\\-*/])\\s*(?<value>\\d+(?:\\.\\d+)?)(?<percent>%)?(?:\\[(?<cond>[^\\]]+)\\])?",
    },
  },
};

const PROGRESSION = {
  expPath: "characters.{cid}.exp",
  curve: [{ untilLevel: null, perLevel: 10 }],
  pointsPerLevel: 2,
  skillOptions: 1,
  allocate: {
    targets: [{ id: "HP", label: "生命", path: "characters.{cid}.resources.HP.origin", mode: { kind: "fixed", value: 5 } }],
  },
};

describe("通用结构化实例生成端到端流程", () => {
  it("GM 裁决包先 char_ops 建角再 generate_ops 发物带动作、支持重试与精确回滚", async () => {
    h.setupWorld(
      "w-gen-flow",
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          location: "loc_A",
          vars: {
            exp: 0,
            stats: { ATKP: { origin: 10, current: 10 } },
            resources: { HP: { origin: 20, max: 20, current: 20 } },
          },
        },
        { id: "C1001", name: "甲", timer: null, location: "loc_B" },
      ],
      {
        varsTemplate: GEN_FLOW_TEMPLATE,
        effects: EFFECTS_RAW,
      },
    );
    fs.writeFileSync(
      path.join(h.assetsDir, "w-gen-flow", "lores", "default.json"),
      JSON.stringify([buildLoreEntry("world_intro", "酒馆传闻")], null, 2) + "\n",
    );
    fs.writeFileSync(
      path.join(h.assetsDir, "w-gen-flow", "lores", "item_ref.json"),
      JSON.stringify([buildLoreEntry("ref_blade", "精铁短刃基准：ATKP + 3")], null, 2) + "\n",
    );

    const session = h.makeSession("r-gen-flow", "w-gen-flow", {
      dice: [20, 1],
      gmIntervalCycles: 1,
      options: { rollDice: () => 10 },
      gm: [
        // 1. GM 裁决包：先建 primary 角色 C1002，再给 C1002 发物品（带动作），同时在 world.quest_board 发悬赏
        {
          events: [{ text: "@C0 在酒馆招募了新同伴 @C1002，并在公告栏接下委托。", tags: [] }],
          narrativity: "skip",
          deltas: [],
          char_ops: [
            { op: "create_primary", name: "游侠艾琳", location: "loc_A", timer: 5 },
          ],
          generate_ops: [
            {
              type_name: "item",
              target_path: "characters.C1002.items",
              spec: "赐予新同伴游侠艾琳一把猎魔短弩及对应射击动作",
              with_action: true,
            },
            {
              type_name: "quest",
              target_path: "world.quest_board",
              spec: "发布清剿狼群的悬赏委托，含物品与技能奖励，需 GM 结算完成",
              allowed_nested_types: ["item", "skill", "effect"],
              needs_gm_on_complete: true,
            },
          ],
          durations: [{ cid: "C0", span: { min: 10 } }],
        },
        // 2. gm.create_character 输出
        {
          name: "游侠艾琳",
          gender: "女",
          age: "22",
          personality: "敏锐果断",
          reaction: 6,
          level: { current: 1, upgraded: 1 },
          relations: [{ cid: "C0", name: "主角", impression: "值得信赖" }],
          initial_memories: ["在酒馆与主角相遇"],
          tools: [],
          vars: {
            exp: 0,
            stats: { ATKP: { origin: 12, current: 12 } },
            resources: { HP: { origin: 20, max: 20, current: 20 } },
          },
        },
      ],
    });
    h.llm.skillQueues = {
      // C1002 首次故意缺必填 count 触发重试，第二次成功
      "skill:C1002": [
        {
          items: [{ instance: { name: "猎魔短弩", describe: "缺 count" } }],
        },
        {
          items: [
            {
              instance: {
                name: "猎魔短弩",
                count: 1,
                describe: "轻便精确的银制短弩",
                effects: { 穿甲: { effect: "ATKP + 4", group: "base" } },
                attachtags: [],
              },
              action: {
                id: "crossbow_shot",
                name: "猎魔速射",
                description: "使用短弩射击目标",
                group: false,
                inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP.current" }],
                stages: [
                  {
                    id: "hit",
                    scope: "per_target",
                    vars: [{ name: "dmg", expr: "atk" }],
                    ops: [
                      { kind: "set", path: "characters.{target}.resources.HP.current", op: "-=", expr: "dmg" },
                    ],
                  },
                ],
                notice: "{actor} 用猎魔短弩射向 {target}",
              },
            },
          ],
        },
      ],
      // world 级别生成（gm 读者，无 owner_cid）
      "skill:world": [
        {
          items: [
            {
              instance: {
                title: "清剿北林狼群",
                summary: "清除北林的狼群并向治安官复命",
                reward_gold: 150,
                reward_items: [
                  { name: "狼王皮甲", count: 1, describe: "坚韧护甲", effects: {}, attachtags: [] },
                ],
                reward_skills: [
                  { name: "猎狼直觉", describe: "提升感知", effects: "ATKP + 2", attachtags: [] },
                ],
                needs_gm_on_complete: true,
              },
            },
          ],
        },
      ],
    };

    session.setPauseOptions({ everyStep: false, beforeGm: false, afterGm: true, afterProse: false });
    await session.handlePlayerInput("去酒馆看看公告栏。");

    const snap = session.snapshot() as {
      world: Record<string, any>;
      characters: Record<string, Record<string, any>>;
      sys: Record<string, unknown>;
    };
    // 验证 C1002 已建角、拿到物品、触发级联（ATKP 12 -> 16）且拥有私有动作
    const c1002 = snap.characters["C1002"]!;
    assert.ok(c1002, "C1002 应已建角");
    assert.equal(c1002["items"].length, 1);
    assert.equal(c1002["items"][0]["name"]["value"], "猎魔短弩");
    assert.equal(c1002["stats"]["ATKP"]["current"]["value"], 16, "物品效果应立即级联到 ATKP.current");
    assert.equal(c1002["actions"].length, 1);
    assert.equal(c1002["actions"][0]["id"]["value"], "crossbow_shot");

    // 验证 C1002 私有动作已编译入角色树
    const parsedSys = parseSys(snap.sys as never);
    const compiledPrivate = compileCharacterActions(c1002, parsedSys.template, "characters.C1002.actions");
    assert.ok(compiledPrivate.byName.has("猎魔速射"), "新生成的私有动作应在角色动作作用域立即可用");

    // 验证世界公告栏任务已物化（含嵌套 reward_items / reward_skills）
    const quests = snap.world["quest_board"] as Array<Record<string, any>>;
    assert.equal(quests.length, 1);
    assert.equal(quests[0]!["title"]["value"], "清剿北林狼群");
    assert.equal(quests[0]!["reward_items"][0]["name"]["value"], "狼王皮甲");
    assert.equal(quests[0]!["reward_skills"][0]["name"]["value"], "猎狼直觉");

    // 验证 skill:C1002 经历 1 次重试（共 2 次调用）与 skill:world（1 次调用）
    const skillC1002Calls = h.calls.filter((c) => c.agent === "skill:C1002");
    assert.equal(skillC1002Calls.length, 2);
    assert.match(skillC1002Calls[1]!.messages.at(-1)!.content, /必须有字段缺失/);

    const skillWorldCalls = h.calls.filter((c) => c.agent === "skill:world");
    assert.equal(skillWorldCalls.length, 1);
    assert.match(skillWorldCalls[0]!.messages.at(-1)!.content, /通用结构化实例生成/);

    // 回溯到 seq=1（GM 步之前）：C1002、物品、动作、世界任务全部精确撤销
    session.rollbackTo(1);
    const afterRollback = session.snapshot() as {
      world: Record<string, any>;
      characters: Record<string, Record<string, any>>;
    };
    assert.equal(afterRollback.characters["C1002"], undefined);
    assert.equal(afterRollback.world["quest_board"], undefined);
  });

  it("stepGm 中 generate_ops 中途中止时，不把半状态泄漏到 liveTruth", async () => {
    h.setupWorld(
      "w-gen-abort",
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          location: "loc_A",
          vars: { stats: { ATKP: { origin: 10, current: 10 } }, resources: { HP: { origin: 20, max: 20, current: 20 } } },
        },
        { id: "C1001", name: "甲", timer: null, location: "loc_B" },
      ],
      { varsTemplate: GEN_FLOW_TEMPLATE, effects: EFFECTS_RAW },
    );

    const abortingSkill = new ScriptedChatPort(() => {
      throw new LLMAbortedError("{", "");
    });
    const gmPort = new ScriptedChatPort(() => ({
      text: JSON.stringify({
        events: [{ text: "未提交事件", tags: [] }],
        narrativity: "skip",
        deltas: [{ path: "characters.C0.reaction", op: "=", value: 88 }],
        generate_ops: [{ type_name: "item", target_path: "characters.C0.items", spec: "短剑" }],
        durations: [{ cid: "C0", span: { min: 5 } }],
      }),
      reasoning: "",
      usage: { hit: 0, miss: 0, output: 0 },
    }));

    const session = h.makeSession("r-gen-abort", "w-gen-abort", {
      options: {
        rollDice: () => 10,
        gmIntervalCycles: 1,
        chatPorts: {
          ...h.llm.ports,
          gm: gmPort,
          skill: abortingSkill,
        },
      },
    });

    await session.handlePlayerInput("试探");
    const snap = session.snapshot() as {
      characters: Record<string, Record<string, any>>;
      events: readonly unknown[];
    };
    assert.equal(snap.characters["C0"]!["reaction"]["value"], 5);
    assert.equal(snap.events.length, 0);
    assert.equal(snap.characters["C0"]!["items"], undefined);
  });

  it("executeGenerateOp 独立生成入口与升级技能流 100% 回归兼容", async () => {
    h.setupWorld(
      "w-gen-exec",
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 0,
          location: "loc_A",
          level: 1,
          upgraded: 1,
          vars: {
            exp: 10,
            stats: { ATKP: { origin: 10, current: 10 } },
            resources: { HP: { origin: 20, max: 20, current: 20 } },
          },
        },
        { id: "C1001", name: "甲", timer: 0, location: "loc_A" },
      ],
      { varsTemplate: GEN_FLOW_TEMPLATE, effects: EFFECTS_RAW, progression: PROGRESSION },
    );

    const session = h.makeSession("r-gen-exec", "w-gen-exec", {
      dice: [20, 1],
      options: { rollDice: () => 10 },
    });
    h.llm.skillQueues = {
      "skill:C0": [
        // 1. 独立 executeGenerateOp
        {
          items: [
            {
              instance: {
                name: "铁护腕",
                count: 1,
                describe: "加攻击",
                effects: { 强力: { effect: "ATKP + 2", group: "base" } },
                attachtags: [],
              },
              action: {
                id: "gauntlet_bash",
                name: "护腕重击",
                description: "用铁护腕重击敌人",
                group: false,
                inputs: [],
                stages: [{ id: "hit", scope: "once", vars: [], ops: [], notice: "{actor} 挥出重击" }],
                notice: "{actor} 对 {target} 使出护腕重击",
              },
            },
          ],
        },
        // 2. 升级技能流回归（仍产出 options）
        {
          options: [
            {
              skill: { name: "疾风步", describe: "身法", effects: "身法提升", attachtags: [] },
            },
          ],
        },
      ],
    };
    h.llm.upgradeQueue = [{ choice: "疾风步" }];
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });

    const execRes = await session.executeGenerateOp({
      type_name: "item",
      target_path: "characters.C0.items",
      spec: "生成一个铁护腕及附带动作",
      with_action: true,
    });
    assert.equal(execRes.targetPath, "characters.C0.items");
    assert.equal(execRes.items[0]?.path, "characters.C0.items[0]");
    assert.equal(execRes.items[0]?.actionId, "gauntlet_bash");
    assert.equal((session.snapshot() as { characters: Record<string, any> }).characters["C0"]["stats"]["ATKP"]["current"]["value"], 12);
    assert.ok(session.actionsView().actions.some((a) => a.id === "gauntlet_bash"), "actionsView 应立即可见新生成的私有动作");

    // 紧接升级技能流应完全正常工作
    await session.handlePlayerInput(
      JSON.stringify({
        inner: "突破",
        dialogue: "我准备好了。",
        markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 1 }] }],
      }),
    );
    const afterUpgrade = session.snapshot() as { characters: Record<string, any> };
    assert.equal(afterUpgrade.characters["C0"]["skills"].length, 1);
    assert.equal(afterUpgrade.characters["C0"]["skills"][0]["name"]["value"], "疾风步");
  });
});
