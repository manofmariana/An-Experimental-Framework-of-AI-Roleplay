import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { readActionScope } from "../src/truth/actionCatalog.js";
import { compileActionScopes, type ActionDefinition } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import { compileCharacterSkills } from "../src/truth/skillsStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import {
  buildActionElement,
  buildManifest,
  buildPromptsStore,
  buildSkillElement,
  buildSysFile,
  buildWorldActionsTree,
  TEST_VARS_TEMPLATE_RAW,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 私有动作与按名称解析（adr/0020 的落地）：
// - 定义 = characters.{cid}.actions 的同元素数组，由角色模板声明；
// - 执行者作用域 = 公共可见 ∪ 自己的私有（私有恒可见），按名称索引、私有优先；
// - 名字在上层作用域内唯一：私有不得与公共重名，跨角色私有可同名；
// - marker 字段 = action（动作名），目录/面板仍按动作名显示。
// 单元层（变量树/目录/技能校验）零 IO；执行与回溯经 SessionHarness。
// ---------------------------------------------------------------------------

const ACTION_TYPE_CHILDREN = {
  id: "string",
  name: "string",
  description: "string",
  group: "boolean",
  inputs: { array: { children: { name: "string", path: "string" } } },
  notice: "string",
};

/** 私有动作/技能测试模板：world.actions + 角色 stats / 私有 actions / skills 声明。 */
const PRIVATE_TEMPLATE = {
  world: {
    children: {
      actions: { array: { type: "action" } },
      omen: "number",
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      stats: {
        children: {
          HP: { children: { current: "number", max: "number" } },
          ATKP: { children: { current: "number" } },
          DEFP: { children: { current: "number" } },
        },
      },
      actions: { array: { type: "action" } },
      skills: { array: { type: "skill" } },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: { children: { name: "string", describe: "string", effects: "string", attachtags: "string_list", category: "string" } },
  },
};

/** 公共动作：攻击（无 TAG，恒可见）。 */
const ATTACK: ActionDefinition = {
  id: "attack",
  name: "攻击",
  description: "对单个目标造成伤害",
  group: false,
  inputs: [
    { name: "atk", path: "characters.{actor}.stats.ATKP.current" },
    { name: "def", path: "characters.{target}.stats.DEFP.current" },
  ],
  stages: [
    {
      vars: [{ name: "dmg", expr: "atk - def" }],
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
  notice: "{actor} 攻击了 {target}",
};

/** 公共动作：秘技（id 末端挂 1 级 TAG，未持该 TAG 的读者不可见）。 */
const SECRET: ActionDefinition = {
  ...ATTACK,
  id: "secret",
  name: "秘技",
  notice: "{actor} 使用了秘技",
};

const PUBLIC_ACTIONS = { actions: { attack: ATTACK, secret: SECRET } };
const PUBLIC_IDS = ["attack", "secret"];
const PUBLIC_TAGS = { secret: [{ name: "秘密", level: 1 }] };

/** 玩家/角色的私有动作：潜袭（双输入、无骰、落 HP）。 */
const STRIKE: ActionDefinition = {
  id: "strike",
  name: "潜袭",
  description: "从暗处袭击单个目标",
  group: false,
  inputs: [
    { name: "atk", path: "characters.{actor}.stats.ATKP.current" },
    { name: "def", path: "characters.{target}.stats.DEFP.current" },
  ],
  stages: [
    {
      vars: [{ name: "dmg", expr: "atk + 5 - def" }],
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
  notice: "{actor} 潜袭了 {target}",
};

function combatVars(
  opts: { hp?: number; atk?: number; def?: number; actions?: unknown[]; skills?: unknown[] } = {},
): Record<string, unknown> {
  const hp = opts.hp ?? 20;
  return {
    attachtags: ["aud", "vis"],
    stats: {
      HP: { current: hp, max: hp },
      ATKP: { current: opts.atk ?? 10 },
      DEFP: { current: opts.def ?? 2 },
    },
    ...(opts.actions === undefined ? {} : { actions: opts.actions }),
    ...(opts.skills === undefined ? {} : { skills: opts.skills }),
  };
}

// ---------------------------------------------------------------------------
// 单元层：compileCharacterActions / compileActionScopes / readActionScope / skills
// ---------------------------------------------------------------------------

/** 最小内存真相：公共动作目录 + 角色（可带私有定义）。 */
function makeTruth(characters: Parameters<typeof buildManifest>[0][]): TruthStores {
  const template = parseVarsTemplate(PRIVATE_TEMPLATE);
  return {
    world: new WorldStore({ ...buildWorldActionsTree(PUBLIC_IDS, PUBLIC_TAGS), time: defaultWorldTimeInstance() }),
    sys: new SysStore(buildSysFile({ varsTemplate: PRIVATE_TEMPLATE })),
    characters: CharactersStore.fromManifests(characters.map(buildManifest), 0, template.characterVars),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom([]),
    promptsStore: buildPromptsStore(),
  };
}

/** 私有来源编译的薄封装（错误定位固定为 characters.C0.actions）。 */
function compileCharacterActionsForTest(
  vars: Record<string, unknown>,
  template: ReturnType<typeof parseVarsTemplate>,
) {
  return compileActionScopes({}, { C0: vars }, template).byCharacter.get("C0")!;
}

describe("私有动作定义（characters.{cid}.actions）", () => {
  it("按档内模板解码为完整定义；缺键 = 空集；带键但模板未声明 = 拒", () => {
    const template = parseVarsTemplate(PRIVATE_TEMPLATE);
    const privateSet = compileCharacterActionsForTest({ actions: [buildActionElement(STRIKE)] }, template);
    assert.equal(privateSet.present, true);
    assert.equal(privateSet.byName.get("潜袭")?.group, false);
    assert.deepEqual(privateSet.raw["strike"]?.name, "潜袭");

    assert.equal(compileCharacterActionsForTest({}, template).present, false);
    const noDeclaration = parseVarsTemplate({
      world: TEST_VARS_TEMPLATE_RAW.world,
      character: {
        children: {
          attachtags: "string_list",
          has_tag: {
            valueType: "tag_object_list",
            formula: { op: "union", terms: [{ attach: [] as string[] }, { sys: "cid" }] },
          },
        },
      },
    });
    assert.throws(
      () => compileCharacterActionsForTest({ actions: [buildActionElement(STRIKE)] }, noDeclaration),
      /characters\.C0\.actions 目录未在变量模板中声明/,
    );
  });

  it("私有来源内 name 重复 / 严格八键（多出 target 拒）与公共同口径", () => {
    const template = parseVarsTemplate(PRIVATE_TEMPLATE);
    assert.throws(
      () =>
        compileCharacterActionsForTest(
          { actions: [buildActionElement(STRIKE), buildActionElement({ ...STRIKE, id: "strike2" })] },
          template,
        ),
      /动作 name 重复: "潜袭"/,
    );
    const missingNotice = buildActionElement(STRIKE);
    delete missingNotice["notice"];
    assert.throws(
      () => compileCharacterActionsForTest({ actions: [missingNotice] }, template),
      /缺少 \[notice\]/,
    );
    const withTarget = buildActionElement(STRIKE);
    withTarget["target"] = "single";
    assert.throws(
      () => compileCharacterActionsForTest({ actions: [withTarget] }, template),
      /多出 \[target\]/,
    );
  });
});

describe("作用域名字唯一（私有 × 公共 / 跨角色）", () => {
  const template = parseVarsTemplate(PRIVATE_TEMPLATE);
  const world = { actions: [buildActionElement(ATTACK), buildActionElement(SECRET)] };

  it("私有名与公共名相同 → 拒（不同角色的私有同名 → 允许）", () => {
    const conflict = { ...STRIKE, id: "copy", name: "攻击" };
    assert.throws(
      () => compileActionScopes(world, { C1001: { actions: [buildActionElement(conflict)] } }, template),
      /characters\.C1001\.actions 的动作名 "攻击" 与公共动作重名/,
    );

    assert.doesNotThrow(() =>
      compileActionScopes(
        world,
        {
          C1001: { actions: [buildActionElement({ ...STRIKE, id: "a1" })] },
          C1002: { actions: [buildActionElement({ ...STRIKE, id: "a2" })] },
        },
        template,
      ),
    );
  });
});

describe("readActionScope（公共可见 ∪ 私有，按名称）", () => {
  it("公共条目按读者 TAG 过滤、私有恒可见；定义按名称索引", () => {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, vars: { attachtags: [], actions: [buildActionElement(STRIKE)] } },
      { id: "C1001", name: "甲", vars: { attachtags: [] } },
      { id: "C1002", name: "乙", vars: { attachtags: ["秘密"] } },
    ]);

    const player = readActionScope(truth, "C0");
    assert.deepEqual(player.list.map((entry) => entry.name), ["attack", "潜袭"], "秘技不可见、私有在公共之后");
    assert.deepEqual(
      [...player.definitions.keys()],
      ["attack", "secret", "潜袭"],
      "定义解析面含不可见公共动作（执行期据此报「不可见」）",
    );
    assert.deepEqual(player.privateNames, new Set(["潜袭"]));
    assert.deepEqual(player.raw.map((definition) => definition.name), ["attack", "潜袭"]);

    const other = readActionScope(truth, "C1001");
    assert.deepEqual(other.list.map((entry) => entry.name), ["attack"], "无私有定义 = 只有公共可见");
    assert.equal(other.privateNames.size, 0);

    const holder = readActionScope(truth, "C1002");
    assert.deepEqual(holder.list.map((entry) => entry.name), ["attack", "secret"], "持秘技 TAG 的读者可见该公共条目");
  });

  it("私有恒可见：id 末端挂 TAG 也不影响属主", () => {
    const truth = makeTruth([
      {
        id: "C0",
        name: "玩家",
        isPlayer: true,
        vars: {
          attachtags: [],
          actions: [
            { ...buildActionElement(STRIKE), id: { value: "strike", tags: [{ name: "秘密", level: 1 }] } },
          ],
        },
      },
      { id: "C1001", name: "甲", vars: { attachtags: [] } },
    ]);
    assert.deepEqual(readActionScope(truth, "C0").list.map((entry) => entry.name), ["attack", "潜袭"]);
  });

  it("同一 id 私有优先：目录按 id 取到私有条目，按名称两条定义都可解析", () => {
    const sameId: ActionDefinition = { ...STRIKE, id: "attack", name: "潜袭" };
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, vars: { attachtags: [], actions: [buildActionElement(sameId)] } },
    ]);
    const scope = readActionScope(truth, "C0");
    assert.deepEqual(scope.list.map((entry) => entry.name), ["attack", "潜袭"]);
    assert.equal(scope.entries.get("attack")?.name, "潜袭", "同 id 私有优先");
    assert.equal(scope.definitions.get("attack")?.name, "attack");
    assert.equal(scope.definitions.get("潜袭")?.name, "潜袭");
  });
});

describe("技能数据（characters.{cid}.skills）", () => {
  it("按档内模板解码四必需键 + 可选 category；缺键 = 空；角色内重名 = 拒", () => {
    const parsed = parseVarsTemplate(PRIVATE_TEMPLATE);
    const skills = compileCharacterSkills(
      {
        skills: [
          buildSkillElement({
            name: "火球",
            describe: "掷出火球",
            effects: "造成 1d6 伤害",
            attachtags: ["aud"],
            category: "fire",
          }),
        ],
      },
      parsed,
      "characters.C0.skills",
    );
    assert.deepEqual(skills.map((skill) => skill.name), ["火球"]);
    assert.equal(skills[0]?.category, "fire");
    const legacy = compileCharacterSkills(
      { skills: [buildSkillElement({ name: "旧技能" })] },
      parsed,
      "characters.C0.skills",
    );
    assert.equal(legacy[0]?.name, "旧技能");
    assert.equal(legacy[0]?.category, undefined);

    assert.deepEqual(compileCharacterSkills({}, parsed, "characters.C0.skills"), []);
    assert.throws(
      () =>
        compileCharacterSkills(
          { skills: [buildSkillElement({ name: "火球" }), buildSkillElement({ name: "火球" })] },
          parsed,
          "characters.C0.skills",
        ),
      /技能名重复: "火球"/,
    );
    assert.throws(
      () =>
        compileCharacterSkills(
          { skills: [{ ...buildSkillElement({ name: "火球" }), extra: 1 }] },
          parsed,
          "characters.C0.skills",
        ),
      /的键必须为 .*category 可选/,
    );
  });
});

// ---------------------------------------------------------------------------
// 应用层：私有动作执行 / 面板作用域 / 冲突拒装 / 回溯
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-private-actions-");
const PLAY_PAUSE = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

function setupPrivateWorld(worldId: string, specs: Parameters<typeof h.setupWorld>[1]): void {
  h.setupWorld(worldId, specs, {
    varsTemplate: PRIVATE_TEMPLATE,
    actions: PUBLIC_ACTIONS,
    world: buildWorldActionsTree(PUBLIC_IDS, PUBLIC_TAGS),
  });
}

function statOf(session: GameSession, cid: string, key: string): number {
  const characters = session.getState().characters as unknown as Record<string, Record<string, unknown>>;
  return (characters[cid]!["stats"] as Record<string, { current: { value: number } }>)[key]!.current.value;
}

function markerPackage(action: string, targetId: string): string {
  return JSON.stringify({
    action: `对${targetId}动手`,
    inner: "先下手为强",
    dialogue: "接招！",
    markers: [{ type: "action", action, targetIds: [targetId] }],
  });
}

describe("私有动作执行（按动作名）", () => {
  it("玩家私有动作：面板作用域含私有条目、marker 按名称结算落账", async () => {
    const worldId = `w-private-player-${process.pid}`;
    setupPrivateWorld(worldId, [
      {
        id: "C0",
        name: "玩家",
        timer: 0,
        isPlayer: true,
        vars: combatVars({ hp: 100, actions: [buildActionElement(STRIKE)] }),
      },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({ hp: 20 }) },
    ]);
    const session = h.makeSession(`run-private-player-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);

    const view = session.actionsView();
    assert.deepEqual(view.actions.map((definition) => definition.name), ["攻击", "潜袭"]);

    await session.handlePlayerInput(markerPackage("潜袭", "C1001"));

    assert.equal(statOf(session, "C1001", "HP"), 7, "10 + 5 - 2 = 13；HP 20 - 13 = 7");
    assert.equal(
      (session.getState().characters["C0"]!["action_used"] as { value: boolean }).value,
      true,
    );
    const result = session.getPipelineCurrent()!.result as { action: { actionId: string; actionName: string } };
    assert.equal(result.action.actionName, "潜袭");
    assert.equal(result.action.actionId, "strike", "摘要仍带定义 id（历史卡展示用）");
  });

  it("NPC 私有动作：按该角色作用域解析，执行与私有定义同批落账", async () => {
    const worldId = `w-private-npc-${process.pid}`;
    setupPrivateWorld(worldId, [
      { id: "C0", name: "玩家", timer: 100, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ hp: 20, actions: [buildActionElement(STRIKE)] }) },
    ]);
    const session = h.makeSession(`run-private-npc-${process.pid}`, worldId, {
      options: { rollDice: () => 10 },
    });
    session.setPauseOptions(PLAY_PAUSE);
    h.llm.characterQueues["character:C1001"] = [
      { action: "攻击玩家", inner: "敌意", markers: [{ type: "action", action: "潜袭", targetIds: ["C0"] }] },
    ];

    await session.continuePipeline();

    assert.equal(statOf(session, "C0", "HP"), 87, "10 + 5 - 2 = 13；HP 100 - 13 = 87");
    assert.equal(session.getPipelineCurrent()?.kind, "character:C1001");
  });
});

describe("启动期拒装：作用域名字冲突 / 技能重名", () => {
  it("私有动作名与公共动作同名 → 新档拒装", () => {
    const worldId = `w-private-conflict-${process.pid}`;
    setupPrivateWorld(worldId, [
      {
        id: "C0",
        name: "玩家",
        timer: 0,
        isPlayer: true,
        vars: combatVars({ actions: [buildActionElement({ ...STRIKE, name: "攻击" })] }),
      },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({}) },
    ]);
    assert.throws(
      () => h.makeSession(`run-private-conflict-${process.pid}`, worldId, { options: { rollDice: () => 10 } }),
      /与公共动作重名/,
    );
  });

  it("角色技能重名 → 新档拒装", () => {
    const worldId = `w-private-skill-conflict-${process.pid}`;
    setupPrivateWorld(worldId, [
      {
        id: "C0",
        name: "玩家",
        timer: 0,
        isPlayer: true,
        vars: combatVars({
          skills: [buildSkillElement({ name: "火球" }), buildSkillElement({ name: "火球" })],
        }),
      },
      { id: "C1001", name: "甲", timer: 100, vars: combatVars({}) },
    ]);
    assert.throws(
      () =>
        h.makeSession(`run-private-skill-conflict-${process.pid}`, worldId, {
          options: { rollDice: () => 10 },
        }),
      /技能名重复/,
    );
  });

  it("跨角色私有动作同名 → 允许（各自作用域独立）", () => {
    const worldId = `w-private-same-name-${process.pid}`;
    setupPrivateWorld(worldId, [
      { id: "C0", name: "玩家", timer: 100, isPlayer: true, vars: combatVars({}) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ actions: [buildActionElement({ ...STRIKE, id: "a1" })] }) },
      { id: "C1002", name: "乙", timer: 100, vars: combatVars({ actions: [buildActionElement({ ...STRIKE, id: "a2" })] }) },
    ]);
    assert.ok(
      h.makeSession(`run-private-same-name-${process.pid}`, worldId, { options: { rollDice: () => 10 } }),
    );
  });
});

describe("回溯覆盖私有定义（定义是变量路径）", () => {
  it("直编加入的私有动作并入当前步 changes；回溯到该步之前即消失", async () => {
    const worldId = `w-private-rollback-${process.pid}`;
    // 先攻：C0=10+5、C1001=20+5 → C1001 先手，随后玩家步成为 current
    setupPrivateWorld(worldId, [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: combatVars({ hp: 100 }) },
      { id: "C1001", name: "甲", timer: 0, vars: combatVars({ hp: 20 }) },
    ]);
    const session = h.makeSession(`run-private-rollback-${process.pid}`, worldId, {
      dice: [10, 20],
    });
    session.setPauseOptions(PLAY_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_character");
    h.llm.characterQueues["character:C1001"] = [{ action: "观望", inner: "先看看" }];
    await session.continuePipeline();
    const npcSeq = session.getPipelineCurrent()!.seq;

    await session.handlePlayerInput(markerPackage("攻击", "C1001"));
    assert.equal(statOf(session, "C1001", "HP"), 12);
    assert.equal(session.actionsView().actions.some((definition) => definition.name === "潜袭"), false);

    // 直编：给玩家加一条私有动作（差异并入当前玩家步的 changes）
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    characters["C0"]!["actions"] = [buildActionElement(STRIKE)];
    session.applyDirectEdit({ characters });
    assert.equal(session.actionsView().actions.some((definition) => definition.name === "潜袭"), true);

    session.rollbackTo(npcSeq);
    assert.equal(statOf(session, "C1001", "HP"), 20, "动作 effects 随该步反转");
    assert.equal(
      session.actionsView().actions.some((definition) => definition.name === "潜袭"),
      false,
      "直编加入的私有定义随该步反转而消失",
    );
  });
});
