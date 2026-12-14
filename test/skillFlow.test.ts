/**
 * 技能线（5b-4b）集成测试：升级标记 → 加点 → 技能生成（skill.generate）→ 框架校验 →
 * 二次选择（character.upgrade）→ 选中技能/动作与加点一次提交。
 *
 * 覆盖：完整落库与 result.upgrade.skills、放弃、生成校验失败重试一次、两次失败 = 本步不做技能
 * （加点照常、result 记原因）、skillOptions=0 跳过技能流程、私有动作目录的 cid 作用域注入。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { skillOptionSummary } from "../src/application/skillValidation.js";
import { compileCharacterSkills, formatSkillEffects } from "../src/truth/skillsStore.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import {
  ACTION_TYPE_CHILDREN,
  SKILL_TYPE_CHILDREN,
  buildActionElement,
} from "./builders/index.js";
import { SessionHarness, type CharSpec } from "./harness/session.js";

const h = new SessionHarness("airp-skill-flow-");

/** 技能线测试模板：角色 actions/skills 结构化数组 + stats.HP（动作效果目标）。 */
const SKILL_TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
            { sys: "upgradable" },
            { sys: "has_bonus" },
          ],
        },
      },
      stats: { children: { HP: { children: { origin: "number", max: "number", current: "number" } } } },
      exp: "number",
      actions: { array: { type: "action" } },
      skills: { array: { type: "skill" } },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: { children: SKILL_TYPE_CHILDREN },
  },
};

const PAUSE_EVERY_STEP = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

/** 同一技能模板，但 effects 声明为键值映射：动态键 = 效果名，元素 = {effect, group?}。 */
const MAP_EFFECTS_TEMPLATE_RAW = {
  ...SKILL_TEMPLATE_RAW,
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: {
      children: {
        ...SKILL_TYPE_CHILDREN,
        effects: { map: { children: { effect: "string", group: "string" } } },
      },
    },
  },
};

function setupWorld(
  tag: string,
  progression?: unknown,
  exp = 10,
  template: unknown = SKILL_TEMPLATE_RAW,
): string {
  const worldId = `w-skill-${tag}-${process.pid}`;
  h.setupWorld(
    worldId,
    [
      {
        id: "C0",
        name: "玩家",
        location: "loc_A",
        timer: 0,
        isPlayer: true,
        level: 1,
        upgraded: 1,
        vars: { exp, stats: { HP: { origin: 10, max: 20, current: 10 } } },
      },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
    ],
    {
      varsTemplate: template,
      ...(progression !== undefined ? { progression } : {}),
    },
  );
  return worldId;
}

const PROGRESSION = {
  expPath: "characters.{cid}.exp",
  curve: [{ untilLevel: null, perLevel: 10 }],
  pointsPerLevel: 3,
  skillOptions: 2,
  allocate: {
    targets: [{ id: "HP", label: "生命", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 2 } }],
  },
};

/** 一个技能候选（默认带同名主动动作；passive=true 时省略 action）。 */
function option(name: string, opts?: { id?: string; actionName?: string; passive?: boolean }): Record<string, unknown> {
  const skill = { name, describe: `${name}的描述`, effects: `${name}效果`, attachtags: [] };
  if (opts?.passive === true) return { skill };
  return {
    skill,
    action: {
      id: opts?.id ?? `id_${name}`,
      name: opts?.actionName ?? name,
      description: `${name}的动作`,
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "1" }],
          ops: [
            {
              kind: "set",
              path: "characters.{target}.stats.HP.current",
              op: "-=",
              expr: "dmg",
            },
          ],
        },
      ],
      notice: `{actor} 对 {target} 使用${name}`,
    },
  };
}

function upgradeInput(points = 1): string {
  return JSON.stringify({
    inner: "该突破了",
    dialogue: "让我变强。",
    markers: [{ type: "upgrade", allocations: [{ target: "HP", points }] }],
  });
}

/** 建会话（玩家先攻最高 → 初始即玩家回合；每步暂停，只跑玩家步）。 */
function makeSession(tag: string, worldId: string): GameSession {
  const session = h.makeSession(`run-skill-${tag}-${process.pid}`, worldId, {
    dice: [20, 1],
    gmIntervalCycles: 3,
  });
  session.setPauseOptions(PAUSE_EVERY_STEP);
  return session;
}

function currentResult(session: GameSession): Record<string, any> {
  return (session.getPipelineCurrent()?.result ?? {}) as Record<string, any>;
}

function terminalValue(node: unknown): unknown {
  return typeof node === "object" && node !== null ? (node as { value?: unknown }).value : undefined;
}

function skillsOf(session: GameSession, cid = "C0"): Record<string, any>[] {
  const vars = h.charState(session, cid).vars as Record<string, any>;
  return Array.isArray(vars["skills"]) ? vars["skills"] : [];
}

function actionsOf(session: GameSession, cid = "C0"): Record<string, any>[] {
  const vars = h.charState(session, cid).vars as Record<string, any>;
  return Array.isArray(vars["actions"]) ? vars["actions"] : [];
}

describe("技能线：生成 → 校验 → 二次选择 → 一次提交", () => {
  it("选中技能：技能与同名动作落库、加点同批生效、result.upgrade.skills 完整", async () => {
    const worldId = setupWorld("ok", PROGRESSION);
    const session = makeSession("ok", worldId);
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "lingguang" }), option("铁壁", { id: "tiebi", passive: true })] },
    ];
    h.llm.upgradeQueue = [{ choice: "灵光" }];

    await session.handlePlayerInput(upgradeInput());

    // 加点在升级步落账；技能/动作的选择只在 result 里，等下一段开始才写
    const state = h.charState(session, "C0");
    assert.deepEqual(state.level, { current: 2, upgraded: 2 });
    assert.equal(state.bonus, 2, "等级 2−1 的 3 点 − 1 点");
    assert.equal(
      (state.vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value,
      12,
      "1 点 × allocate mode 2 → origin 10 → 12",
    );
    const upgrade = currentResult(session).upgrade;
    assert.deepEqual(upgrade.allocations, [{ target: "HP", points: 1, delta: 2 }]);
    assert.equal(upgrade.spent, 1);
    assert.equal(upgrade.remaining, 2);
    assert.deepEqual(upgrade.skills, {
      rounds: [
        {
          options: [
            { name: "灵光", describe: "灵光的描述", effects: "灵光效果", action: "灵光" },
            { name: "铁壁", describe: "铁壁的描述", effects: "铁壁效果" },
          ],
          chosen: "灵光",
        },
      ],
    });
    // 完整子对话同时留存（面板重开/编辑的底稿）
    assert.equal(upgrade.dialogue.rounds[0].chosen, "灵光");
    assert.equal(upgrade.dialogue.rounds[0].options[0].skill.name, "灵光");
    assert.equal(upgrade.dialogue.rounds[0].options[0].action.id, "lingguang");

    // 技能/动作与该步加点同一次提交（步边界落账）
    const skills = skillsOf(session);
    assert.equal(skills.length, 1);
    assert.equal(terminalValue(skills[0]!["name"]), "灵光");
    assert.equal(terminalValue(skills[0]!["describe"]), "灵光的描述");
    // 被动技能不写动作；这里选中的是主动技能 → actions 追加一条同名动作
    const actions = actionsOf(session);
    assert.equal(actions.length, 1);
    assert.equal(terminalValue(actions[0]!["name"]), "灵光");
    assert.equal(terminalValue(actions[0]!["id"]), "lingguang");
    // 动作面板取数口径 = 玩家作用域实时读取：技能落库后立即可见（不依赖快照/重连）
    assert.ok(
      session.actionsView().actions.some((definition) => definition.name === "灵光"),
      "actionsView 在技能落库后的同一步即可见新动作",
    );

    // 技能生成/二次选择各一次，流式身份按 agent 分派
    assert.equal(h.calls.filter((call) => call.agent === "skill:C0").length, 1);
    assert.equal(h.calls.filter((call) => call.agent === "character:C0:upgrade").length, 1);
  });

  it("dice 目标：只在预览掷一次，live 复用 rolls/delta", async () => {
    const worldId = setupWorld("dice", {
      ...PROGRESSION,
      allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", mode: { kind: "dice", expr: "1d6" } }] },
    });
    const rolls: number[] = [];
    let initiativeRolls = 0;
    const session = h.makeSession(`run-skill-dice-${process.pid}`, worldId, {
      gmIntervalCycles: 3,
      options: {
        // 先攻 d20 由本端口给出（第 1 颗 20 = 玩家先手）；升级 1d6 才依序给 3、4
        rollDice: (face) => {
          if (face === 6) {
            const value = rolls.length % 2 === 0 ? 3 : 4;
            rolls.push(value);
            return value;
          }
          if (face === 20) {
            initiativeRolls += 1;
            return initiativeRolls === 1 ? 20 : 1;
          }
          return 1;
        },
      },
    });
    session.setPauseOptions(PAUSE_EVERY_STEP);
    h.llm.skillQueues["skill:C0"] = [{ options: [option("灵光", { id: "lingguang" })] }];
    h.llm.upgradeQueue = [{ choice: "灵光" }];

    await session.handlePlayerInput(upgradeInput(2));

    assert.deepEqual(rolls, [3, 4], "预览掷一次，live 不重掷");
    assert.equal(
      (h.charState(session, "C0").vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value,
      17,
      "origin 10 + 1d6(3,4)",
    );
    assert.deepEqual(currentResult(session).upgrade.allocations, [
      { target: "HP", points: 2, delta: 7, rolls: [3, 4] },
    ]);
  });

  it("多轮子对话：一次升级事件内连续 n 轮，后续轮次显式携带前几轮摘要，全部轮结束后一次写入", async () => {
    const worldId = setupWorld("rounds", PROGRESSION, 30); // 30 经验 = 4 级；4 − 1 = 3 轮
    const session = makeSession("rounds", worldId);
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "lingguang" }), option("铁壁", { id: "tiebi", passive: true })] },
      { options: [option("疾风", { id: "jifeng", passive: true })] },
      { options: [option("烈焰", { id: "lieyan" })] },
    ];
    h.llm.upgradeQueue = [{ choice: "灵光" }, { choice: null }, { choice: "烈焰" }];

    await session.handlePlayerInput(upgradeInput());

    const state = h.charState(session, "C0");
    assert.deepEqual(state.level, { current: 4, upgraded: 4 }, "全部轮结束后 upgraded 才推进到 current");
    assert.equal(state.bonus, 8, "9 点发放 − 1 点花费");
    const rounds = currentResult(session).upgrade.skills.rounds;
    assert.equal(rounds.length, 3);
    assert.deepEqual(rounds.map((round: { chosen: string | null }) => round.chosen), [
      "灵光",
      null,
      "烈焰",
    ]);
    assert.equal(rounds[1].note, undefined, "放弃不记 note");

    assert.deepEqual(
      skillsOf(session).map((skill) => terminalValue(skill["name"])),
      ["灵光", "烈焰"],
      "每轮选中项都落库（放弃的一轮不写）",
    );
    assert.deepEqual(
      actionsOf(session).map((action) => terminalValue(action["name"])),
      ["灵光", "烈焰"],
    );

    // 每轮一次生成/一次选择
    assert.equal(h.calls.filter((call) => call.agent === "skill:C0").length, 3);
    assert.equal(h.calls.filter((call) => call.agent === "character:C0:upgrade").length, 3);
    const messagesOf = (agent: string, index: number): string =>
      h.calls.filter((call) => call.agent === agent)[index]!.messages.map((message) => message.content).join("\n");
    // 第 2 轮生成与选择都带第 1 轮候选与最终选择
    for (const agent of ["skill:C0", "character:C0:upgrade"]) {
      const second = messagesOf(agent, 1);
      assert.match(second, /前几轮/, `${agent} 第 2 轮缺少前几轮摘要`);
      assert.match(second, /第 1 轮：候选 \[灵光、铁壁\] → 选择：灵光/);
    }
    // 第 3 轮带前两轮：第 1 轮选中、第 2 轮放弃
    for (const agent of ["skill:C0", "character:C0:upgrade"]) {
      const third = messagesOf(agent, 2);
      assert.match(third, /第 1 轮：候选 \[灵光、铁壁\] → 选择：灵光/);
      assert.match(third, /第 2 轮：候选 \[疾风\] → 放弃/);
    }
  });

  it("放弃：不写技能/动作，加点照常，chosen = null 且无 note", async () => {
    const worldId = setupWorld("decline", PROGRESSION);
    const session = makeSession("decline", worldId);
    h.llm.skillQueues["skill:C0"] = [{ options: [option("灵光", { id: "lingguang" })] }];
    h.llm.upgradeQueue = [{ choice: null }];

    await session.handlePlayerInput(upgradeInput());

    assert.equal(skillsOf(session).length, 0);
    assert.equal(actionsOf(session).length, 0);
    assert.equal(
      (h.charState(session, "C0").vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value,
      12,
      "加点不受放弃影响",
    );
    assert.deepEqual(currentResult(session).upgrade.skills, {
      rounds: [
        {
          options: [{ name: "灵光", describe: "灵光的描述", effects: "灵光效果", action: "灵光" }],
          chosen: null,
        },
      ],
    });
  });

  it("校验失败重试一次：首次动作名与技能名不一致 → 第二次合法候选生效", async () => {
    const worldId = setupWorld("retry", PROGRESSION);
    const session = makeSession("retry", worldId);
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "bad", actionName: "别的名字" })] },
      { options: [option("灵光", { id: "lingguang" })] },
    ];
    h.llm.upgradeQueue = [{ choice: "灵光" }];

    await session.handlePlayerInput(upgradeInput());

    assert.equal(h.calls.filter((call) => call.agent === "skill:C0").length, 2, "解析/校验失败重试一次");
    assert.equal(currentResult(session).upgrade.skills.rounds[0].chosen, "灵光");
    assert.equal(terminalValue(skillsOf(session)[0]!["name"]), "灵光");
  });

  it("生成两次都校验失败：本步不做技能，加点照常，result 记原因", async () => {
    const worldId = setupWorld("fail", PROGRESSION);
    const session = makeSession("fail", worldId);
    const invalid = { options: [option("灵光", { id: "bad", actionName: "别的名字" })] };
    h.llm.skillQueues["skill:C0"] = [invalid, invalid];

    await session.handlePlayerInput(upgradeInput());

    assert.equal(h.calls.filter((call) => call.agent === "skill:C0").length, 2);
    assert.equal(h.calls.filter((call) => call.agent === "character:C0:upgrade").length, 0, "生成失败不进入选择");
    assert.equal(
      (h.charState(session, "C0").vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value,
      12,
    );
    assert.equal(skillsOf(session).length, 0);
    const skills = currentResult(session).upgrade.skills;
    assert.equal(skills.rounds[0].chosen, null);
    assert.deepEqual(skills.rounds[0].options, []);
    assert.match(skills.rounds[0].note, /技能生成失败/);
    assert.match(skills.rounds[0].note, /重试后仍失败/);
  });

  it("skillOptions=0：跳过技能流程（无 skill 调用、result.upgrade 无 skills 字段）", async () => {
    const worldId = setupWorld("off", { ...PROGRESSION, skillOptions: 0 });
    const session = makeSession("off", worldId);

    await session.handlePlayerInput(upgradeInput());

    assert.equal(h.calls.filter((call) => call.agent.startsWith("skill:")).length, 0);
    assert.equal(h.calls.filter((call) => call.agent.endsWith(":upgrade")).length, 0);
    const upgrade = currentResult(session).upgrade;
    assert.equal(upgrade.spent, 1);
    assert.equal("skills" in upgrade, false);
  });
});

describe("私有动作目录的提示词注入（cid 类 TAG 作用域）", () => {
  it("角色决策提示词含自己的私有动作、不含他人的私有动作", async () => {
    const worldId = `w-skill-private-${process.pid}`;
    const privateAction = (id: string, name: string) =>
      buildActionElement(
        {
          id,
          name,
          description: `${name}描述`,
          group: false,
          inputs: [],
          stages: [{ ops: [] }],
          notice: `${name}通知`,
        },
        [],
      );
    const spec = (id: string, name: string, actionName: string): CharSpec => ({
      id,
      name,
      location: "loc_A",
      timer: 0,
      vars: {
        stats: { HP: { origin: 1, max: 1, current: 1 } },
        actions: [privateAction(`${id}_own`, actionName)],
      },
    });
    h.setupWorld(
      worldId,
      [
        { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
        spec("C1001", "甲", "独门剑法"),
        spec("C1002", "乙", "他人秘技"),
      ],
      {
        varsTemplate: SKILL_TEMPLATE_RAW,
        // cid 类附加：角色子树只对属主可见（私有动作按角色隔离的 TAG 基础）
        varsTags: { world: {}, character: { tags: [{ category: "cid", level: 1 }] } },
      },
    );
    // 先攻：C1001 最高 → 第一步即 C1001 决策；每步暂停只跑这一步
    const session = h.makeSession(`run-skill-private-${process.pid}`, worldId, {
      dice: [1, 20, 1],
      gmIntervalCycles: 3,
    });
    session.setPauseOptions(PAUSE_EVERY_STEP);
    await session.continuePipeline();

    const prompt = h.calls
      .filter((call) => call.agent === "character:C1001")
      .map((call) => call.messages.map((message) => message.content).join("\n"))
      .join("\n");
    assert.ok(prompt.includes("独门剑法"), "自己的私有动作出现在决策提示词里");
    assert.ok(!prompt.includes("他人秘技"), "他人的私有动作不可见");
  });
});

describe("技能效果：string 与键值映射（map）", () => {
  /** 用 map 模板解码一份技能的效果字段。 */
  function compileEffects(effects: unknown) {
    return compileCharacterSkills(
      { skills: [{ name: "淬毒", describe: "给武器上毒", effects, attachtags: [] }] },
      parseVarsTemplate(MAP_EFFECTS_TEMPLATE_RAW),
      "characters.C0.skills",
    );
  }

  it("compileCharacterSkills 解码 map：空映射 / 单条无分组 / 多条分组均通过", () => {
    assert.deepEqual(compileEffects({})[0]?.effects, {});
    assert.deepEqual(compileEffects({ 灼烧: { effect: "每回合 1 点" } })[0]?.effects, {
      灼烧: { effect: "每回合 1 点" },
    });
    assert.deepEqual(
      compileEffects({
        中毒: { effect: "每回合 2 点", group: "负面" },
        迅捷: { effect: "速度 +1", group: "增益" },
      })[0]?.effects,
      {
        中毒: { effect: "每回合 2 点", group: "负面" },
        迅捷: { effect: "速度 +1", group: "增益" },
      },
    );
  });

  it("compileCharacterSkills 拒装非法键名与缺 effect 的映射条目", () => {
    assert.throws(() => compileEffects({ "bad.key": { effect: "x" } }), /元素结构非法：字典动态键名 "bad\.key" 非法/);
    assert.throws(() => compileEffects({ 中毒: { group: "负面" } }), /定义形状非法：.*effect/);
  });

  it("formatSkillEffects：string / 空映射 / 无分组 / 有分组多条", () => {
    assert.equal(formatSkillEffects("造成 1d6 伤害"), "造成 1d6 伤害");
    assert.equal(formatSkillEffects({}), "");
    assert.equal(formatSkillEffects({ 灼烧: { effect: "每回合 1 点" } }), "灼烧：每回合 1 点");
    assert.equal(
      formatSkillEffects({
        中毒: { effect: "每回合 2 点", group: "负面" },
        迅捷: { effect: "速度 +1", group: "  " },
      }),
      "中毒（负面）：每回合 2 点；迅捷：速度 +1",
    );
    assert.equal(
      formatSkillEffects({ 中毒: { effect: "每回合 2 点", group: " 负面 " } }),
      "中毒（负面）：每回合 2 点",
    );
  });

  it("skillOptionSummary 以人读串输出 Map 效果", () => {
    const summary = skillOptionSummary({
      skill: {
        name: "淬毒",
        describe: "给武器上毒",
        effects: { 中毒: { effect: "每回合 2 点", group: "负面" } },
        attachtags: [],
      },
    });
    assert.equal(summary.effects, "中毒（负面）：每回合 2 点");
    assert.equal(typeof summary.effects, "string");
  });

  it("validateSkillCandidates 兼容 Map：摘要为人读串、子对话保留 Map、落库为映射实例", async () => {
    const worldId = setupWorld("map", PROGRESSION, 10, MAP_EFFECTS_TEMPLATE_RAW);
    const session = makeSession("map", worldId);
    const effects = {
      中毒: { effect: "每回合 2 点", group: "负面" },
      淬毒: { effect: "武器附毒" },
    };
    h.llm.skillQueues["skill:C0"] = [
      { options: [{ skill: { name: "淬毒", describe: "给武器上毒", effects, attachtags: [] } }] },
    ];
    h.llm.upgradeQueue = [{ choice: "淬毒" }];

    await session.handlePlayerInput(upgradeInput());

    const upgrade = currentResult(session).upgrade;
    assert.equal(
      upgrade.skills.rounds[0].options[0].effects,
      "中毒（负面）：每回合 2 点；淬毒：武器附毒",
      "result 摘要按人读串输出",
    );
    assert.deepEqual(
      upgrade.dialogue.rounds[0].options[0].skill.effects,
      effects,
      "子对话保留原始 Map（重开编辑/提交写盘底稿）",
    );
    assert.deepEqual(
      skillsOf(session)[0]!["effects"],
      {
        中毒: { effect: { value: "每回合 2 点", tags: [] }, group: { value: "负面", tags: [] } },
        淬毒: { effect: { value: "武器附毒", tags: [] } },
      },
      "落库为映射实例（末端外壳）",
    );
  });
});
