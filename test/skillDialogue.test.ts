/**
 * 升级子对话（重开编辑/玩家交互）应用层测试：
 * - 玩家选择走 Display.skillChoice（Web），不再调用 character.upgrade；技能仍等下一段开始才落账；
 * - 回滚到升级步后可改选择并应用，下一段开始写入新技能；
 * - 重新生成在预览副本上跑（不写 live）；应用校验轮数/候选命中。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Display, SkillChoiceRequest } from "../src/display.js";
import type { GameSession } from "../src/application/gameSession.js";
import {
  ACTION_TYPE_CHILDREN,
  SKILL_TYPE_CHILDREN,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-skill-dialogue-");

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

const PROGRESSION = {
  expPath: "characters.{cid}.exp",
  curve: [{ untilLevel: null, perLevel: 10 }],
  pointsPerLevel: 3,
  skillOptions: 2,
  allocate: {
    targets: [{ id: "HP", label: "生命", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 2 } }],
  },
};

const PAUSE_EVERY_STEP = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

function setupWorld(tag: string, exp = 10): string {
  const worldId = `w-dialogue-${tag}-${process.pid}`;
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
    { varsTemplate: SKILL_TEMPLATE_RAW, progression: PROGRESSION },
  );
  return worldId;
}

function option(name: string, opts?: { id?: string; passive?: boolean }): Record<string, unknown> {
  const skill = { name, describe: `${name}的描述`, effects: `${name}效果`, attachtags: [] };
  if (opts?.passive === true) return { skill };
  return {
    skill,
    action: {
      id: opts?.id ?? `id_${name}`,
      name,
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

function makeSession(tag: string, display?: Display): GameSession {
  const session = h.makeSession(`run-dialogue-${tag}-${process.pid}`, setupWorld(tag), {
    dice: [20, 1, ...Array<number>(40).fill(10)],
    gmIntervalCycles: 3,
    ...(display !== undefined ? { display } : {}),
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

function skillsOf(session: GameSession): Record<string, any>[] {
  const vars = h.charState(session, "C0").vars as Record<string, any>;
  return Array.isArray(vars["skills"]) ? vars["skills"] : [];
}

async function advance(session: GameSession): Promise<void> {
  h.llm.characterQueues["character:C1001"] = [{ action: "观望", inner: "先看看" }];
  await session.continuePipeline();
}

/** 只实现测试所需的 Display：技能选择由队列给出。 */
function choiceDisplay(choices: Array<string | null>): { display: Display; requests: SkillChoiceRequest[] } {
  const requests: SkillChoiceRequest[] = [];
  const display: Display = {
    agentStart() {},
    delta() {},
    reasoningDelta() {},
    agentEnd() {},
    summary() {},
    retry() {},
    skillChoice(request) {
      requests.push(request);
      return Promise.resolve(choices.shift() ?? null);
    },
  };
  return { display, requests };
}

describe("升级子对话：玩家交互选择", () => {
  it("玩家选择走界面：不调用 character.upgrade，技能随该步一次落账", async () => {
    const { display, requests } = choiceDisplay(["灵光"]);
    const session = makeSession("player", display);
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "lingguang" }), option("铁壁", { passive: true })] },
    ];

    await session.handlePlayerInput(upgradeInput());

    assert.equal(requests.length, 1, "第 1 轮向界面发出选择请求");
    assert.equal(requests[0]!.round, 1);
    assert.equal(requests[0]!.totalRounds, 1);
    assert.equal(h.calls.filter((call) => call.agent === "character:C0:upgrade").length, 0, "玩家不调角色选择契约");
    assert.equal(currentResult(session).upgrade.skills.rounds[0].chosen, "灵光");
    assert.deepEqual(currentResult(session).upgrade.allocations, [{ target: "HP", points: 1, delta: 2 }]);
    assert.equal(terminalValue(skillsOf(session)[0]!["name"]), "灵光", "技能与加点同一步提交");
  });
});

describe("升级子对话：回滚后重开编辑", () => {
  it("回滚到升级步 → 改选择并应用 → 该步 effects 一次提交（不新增 seq）", async () => {
    const session = makeSession("edit");
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "lingguang" }), option("铁壁", { passive: true })] },
    ];
    h.llm.upgradeQueue = [{ choice: "灵光" }];
    await session.handlePlayerInput(upgradeInput());
    await advance(session); // 进入 seq 2（C1001）
    assert.deepEqual(skillsOf(session).map((skill) => terminalValue(skill["name"])), ["灵光"]);

    session.rollbackTo(1);
    assert.equal(session.getPipelineCurrent()?.seq, 1);
    assert.deepEqual(
      skillsOf(session).map((skill) => terminalValue(skill["name"])),
      ["灵光"],
      "技能属于 seq 1 的提交，回滚到 1 不撤销",
    );

    const dialogue = structuredClone(currentResult(session).upgrade.dialogue);
    dialogue.rounds[0].chosen = "铁壁";
    const revisionBefore = session.revision;
    const applied = await session.applyUpgradeDialogue(1, dialogue);
    assert.deepEqual(
      (applied.summary as { rounds: { chosen: string | null }[] }).rounds.map((round) => round.chosen),
      ["铁壁"],
    );
    assert.equal(session.revision, revisionBefore + 1, "step-edit 一次提交（revision+1）");
    assert.deepEqual(skillsOf(session).map((skill) => terminalValue(skill["name"])), ["铁壁"]);
    assert.equal(session.getPipelineCurrent()?.seq, 1, "应用是 step-edit，不产生新 seq");
    assert.equal(currentResult(session).upgrade.dialogue.rounds[0].chosen, "铁壁");
    // 该步 effects 里的技能段被替换，不是追加第二份
    const skillChanges = (session.getPipelineCurrent()?.changes?.effects ?? []).filter(
      (change) => change.path === "characters.C0.skills",
    );
    assert.equal(skillChanges.length, 1);
    assert.equal((skillChanges[0] as { after: unknown[] }).after.length, 1);

    // 续跑不重复追加（effects 已替换，不是再写一次）
    await advance(session);
    assert.deepEqual(skillsOf(session).map((skill) => terminalValue(skill["name"])), ["铁壁"]);
  });

  it("重新生成在预览副本上跑，不写 live；应用校验轮数/候选命中", async () => {
    const session = makeSession("regen");
    h.llm.skillQueues["skill:C0"] = [
      { options: [option("灵光", { id: "lingguang" }), option("铁壁", { passive: true })] },
    ];
    h.llm.upgradeQueue = [{ choice: "灵光" }];
    await session.handlePlayerInput(upgradeInput());

    // 重新生成：新候选从 LLM 来，live 不变
    h.llm.skillQueues["skill:C0"] = [{ options: [option("疾风", { passive: true })] }];
    const generated = await session.generateUpgradeRound(1, 1, []);
    assert.equal(generated.options.length, 1);
    assert.equal((generated.options[0] as { skill: { name: string } }).skill.name, "疾风");
    assert.deepEqual(skillsOf(session).map((skill) => terminalValue(skill["name"])), ["灵光"]);

    // 轮数不符 / 选择不在候选内 = 拒绝
    const dialogue = structuredClone(currentResult(session).upgrade.dialogue);
    await assert.rejects(
      session.applyUpgradeDialogue(1, { ...dialogue, rounds: [] }),
      /轮数必须保持/,
    );
    dialogue.rounds[0].chosen = "不存在";
    await assert.rejects(session.applyUpgradeDialogue(1, dialogue), /不在候选内/);

    // 玩家角色不由角色契约代选
    await assert.rejects(
      session.chooseUpgradeRound(1, 1, [structuredClone(currentResult(session).upgrade.dialogue.rounds[0])]),
      /玩家角色/,
    );
  });
});
