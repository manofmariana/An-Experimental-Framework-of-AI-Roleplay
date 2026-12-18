/**
 * 次级单位 / 集群规模（unit_tier / unit_count / swarm_multiplier / swarm_scale）与
 * secondary agent 降级/配置回落单测（unit 层：严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planActorDecision } from "../src/application/actorEffects.js";
import { resolveEffectiveAgentConfigs } from "../src/configResolver.js";
import type { ApiPreset, UserSettings } from "../src/contracts/config.js";
import type { SecretsFile } from "../src/contracts/secrets.js";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import { writeVars, type VarWriteDeps } from "../src/truth/varWrite.js";
import { evalTagsPool } from "../src/vars/derived.js";
import {
  characterEvalScope,
  validateFrameworkTree,
  validateFrameworkValue,
} from "../src/vars/systemChar.js";
import { computeSwarmMultiplier, parseVarsTemplate } from "../src/vars/template.js";
import { validateRequiredNodes } from "../src/vars/tree.js";
import { buildCharacterState, buildDecision, buildTruthStores, buildWorldTree } from "./builders/index.js";

const SWARM_TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "tag_object_list",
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
      gender: { valueType: "string", required: true },
      notes: { valueType: "string", required: true },
      squad_tag: { valueType: "string", required: true, secondary: true },
      hp_per_unit: "number",
      total_hp: {
        valueType: "number",
        formula: {
          expr: "hp * m",
          binds: { hp: "hp_per_unit", m: "swarm_multiplier" },
        },
      },
    },
  },
  swarm_scale: { kind: "table" as const, values: [1, 1.5, 2, 2.5], overflow: "linear" as const },
};

const TPL = parseVarsTemplate(SWARM_TEMPLATE_RAW);

function shell(value: unknown): { value: unknown; tags: [] } {
  return { value, tags: [] };
}

function minimalSecondaryTree(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cid: shell("C2"),
    isPlayer: shell(false),
    alive: shell(true),
    name: shell("守卫小队"),
    reaction: shell(5),
    omniscience: shell(0),
    location: { name: shell("广场") },
    initiative: { value: shell(null), group: shell(null) },
    acted: shell(false),
    action_used: shell(false),
    group: shell(0),
    timer: shell(0),
    appearance: shell(true),
    workingset: [],
    statuses: [],
    routes: {},
    unit_tier: shell("secondary"),
    unit_count: shell(4),
    swarm_multiplier: shell(2.5),
    attachtags: shell([]),
    has_tag: shell([]),
    squad_tag: shell("patrol"),
    hp_per_unit: shell(10),
    total_hp: shell(25),
    ...overrides,
  };
}

describe("swarm_scale 与 computeSwarmMultiplier", () => {
  it("缺省返回 1，table 模式支持 clamp 与 linear 外推，count <= 0 返回 0", () => {
    assert.equal(computeSwarmMultiplier(5), 1);
    assert.equal(computeSwarmMultiplier(1, { kind: "table", values: [1, 1.5, 2] }), 1);
    assert.equal(computeSwarmMultiplier(3, { kind: "table", values: [1, 1.5, 2] }), 2);
    assert.equal(computeSwarmMultiplier(6, { kind: "table", values: [1, 1.5, 2], overflow: "clamp" }), 2);
    assert.equal(computeSwarmMultiplier(5, { kind: "table", values: [1, 1.5, 2], overflow: "linear" }), 3);
    assert.equal(computeSwarmMultiplier(0, { kind: "table", values: [1, 1.5, 2] }), 0);
  });

  it("自定义 formula 支持 count 并拒绝骰子或额外变量", () => {
    const baseChar = {
      attachtags: "tag_object_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
    };
    const customTpl = parseVarsTemplate({
      world: { children: {} },
      character: { children: baseChar },
      swarm_scale: { kind: "formula", expr: "sqrt(count)" },
    });
    assert.equal(computeSwarmMultiplier(4, customTpl.swarmScale), 2);

    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: { children: baseChar },
          swarm_scale: { kind: "formula", expr: "count + 1d6" },
        }),
      /骰子/,
    );
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: { children: baseChar },
          swarm_scale: { kind: "formula", expr: "count + bonus" },
        }),
      /count/,
    );
  });
});

describe("次级单位框架/作者字段豁免与 TAG 池降级", () => {
  it("次级单位跳过重型系统字段与未标 secondary:true 的作者必填字段，但仍要求 secondary:true 字段", () => {
    const tree = minimalSecondaryTree();
    validateRequiredNodes("characters.C2", TPL.character, tree, { tier: "secondary" });
    validateFrameworkTree(tree, { tier: "secondary" });

    // 缺少 secondary:true 的作者字段应拒
    const missingSquadTag = minimalSecondaryTree();
    delete missingSquadTag["squad_tag"];
    assert.throws(
      () => validateRequiredNodes("characters.C2", TPL.character, missingSquadTag, { tier: "secondary" }),
      /squad_tag/,
    );

    // 缺少次级核心系统字段应拒
    const missingLocation = minimalSecondaryTree();
    delete missingLocation["location"];
    assert.throws(
      () => validateFrameworkTree(missingLocation, { tier: "secondary" }),
      /location/,
    );
  });

  it("unit_tier / unit_count / swarm_multiplier 语义校验生效", () => {
    assert.throws(() => validateFrameworkValue("unit_tier", "elite"), /primary\/secondary/);
    assert.throws(() => validateFrameworkValue("unit_count", -1), /非负整数/);
    assert.throws(() => validateFrameworkValue("unit_count", 1.5), /非负整数/);
    assert.throws(() => validateFrameworkValue("swarm_multiplier", -0.2), /非负有限数值/);
  });

  it("evalTagsPool 对次级单位缺省的 channel / level / bonus 视为空集", () => {
    const tree = minimalSecondaryTree();
    const tags = evalTagsPool(characterEvalScope(tree), TPL.character);
    assert.ok(tags.includes("C2"));
    assert.ok(tags.includes("广场"));
  });
});

describe("unit_count 写后级联重算 swarm_multiplier 与派生数值", () => {
  it("generic 写 unit_count 自动重算 swarm_multiplier 并级联 total_hp；unit_tier/swarm_multiplier 仅程序可写", () => {
    const tree = minimalSecondaryTree();
    const characters = new CharactersStore({ C2: tree as CharacterTree }, TPL.character);
    const deps: VarWriteDeps = {
      template: TPL,
      registeredNames: new Set(["C2", "广场"]),
      categories: { cid: new Set(["C2"]), location: new Set(), channel: new Set() },
      progression: null,
    };

    assert.throws(
      () => writeVars({ characters }, [{ path: "characters.C2.unit_tier", op: "=", value: "primary" }], "generic", deps),
      /仅程序/,
    );
    assert.throws(
      () => writeVars({ characters }, [{ path: "characters.C2.swarm_multiplier", op: "=", value: 9 }], "admin", deps),
      /仅程序/,
    );

    // unit_count 4 -> 5 => table [1, 1.5, 2, 2.5] + linear => swarm_multiplier = 3 => total_hp = 10 * 3 = 30
    const changes = writeVars(
      { characters },
      [{ path: "characters.C2.unit_count", op: "=", value: 5 }],
      "generic",
      deps,
    );
    assert.ok(changes.some((c) => c.path === "characters.C2.swarm_multiplier"));
    assert.equal(characters.get("C2").unit_count, 5);
    assert.equal(characters.get("C2").swarm_multiplier, 3);
    assert.equal((characters.get("C2").vars["total_hp"] as { value: unknown }).value, 30);
  });
});

describe("次级单位决策硬校验与 secondary 配置回落", () => {
  it("次级单位在 planActorDecision 中拒绝 relations 与 contact/upgrade/leave/wake 标记，放行 gm_request", () => {
    const makeTruth = () =>
      buildTruthStores({
        world: buildWorldTree(10),
        characters: {
          C0: buildCharacterState({ cid: "C0", isPlayer: true, location: { name: "广场", level: 1 } }),
          C2: buildCharacterState({
            cid: "C2",
            name: "巡逻兵",
            unit_tier: "secondary",
            unit_count: 3,
            swarm_multiplier: 2,
            location: { name: "广场", level: 1 },
          }),
        },
      });

    assert.throws(
      () =>
        planActorDecision(makeTruth(), {
          cid: "C2",
          stepSeq: 1,
          rollDice: () => 10,
          pkg: buildDecision({ relations: [{ cid: "C0", impression: "警惕" }] }),
        }),
      /次级单位 @C2 不支持关系更新/,
    );

    for (const marker of [
      { type: "contact", tool: "电台", targets: ["C0"] },
      { type: "upgrade", allocations: [] },
      { type: "leave" },
      { type: "wake", target: "C0" },
    ] as const) {
      assert.throws(
        () =>
          planActorDecision(makeTruth(), {
            cid: "C2",
            stepSeq: 1,
            rollDice: () => 10,
            pkg: buildDecision({ markers: [marker] }),
          }),
        /不支持/,
      );
    }

    const t = makeTruth();
    const ok = planActorDecision(t, {
      cid: "C2",
      stepSeq: 1,
      rollDice: () => 10,
      pkg: buildDecision({ action: "持矛警戒", inner: "防备来者", markers: [{ type: "gm_request" }] }),
    });
    assert.ok(ok.changes.some((c) => c.path.startsWith("characters.C2.workingset")));
    assert.ok(t.characters.get("C2").workingset.some((w) => w.gm_request !== undefined));
  });

  it("resolveEffectiveAgentConfigs：secondary 缺省继承 character，显式绑定时使用独立 preset", () => {
    const secrets: SecretsFile = {
      deepseek: [{ id: "s1", value: "sk-test-0001", label: "主", active: true }],
    };
    const pMain: ApiPreset = {
      id: "p-main",
      name: "主",
      provider: "deepseek",
      baseUrl: "https://example.com/v1",
      model: "model-main",
      secretKind: "deepseek",
    };
    const pSec: ApiPreset = {
      id: "p-sec",
      name: "次",
      provider: "deepseek",
      baseUrl: "https://example.com/v1",
      model: "model-fast",
      secretKind: "deepseek",
    };
    const baseSettings: UserSettings = {
      configRevision: 0,
      agentPresets: { character: "p-main", gm: "p-main", prose: "p-main" },
    };
    const inherited = resolveEffectiveAgentConfigs({
      settings: baseSettings,
      presets: [pMain, pSec],
      secrets,
      env: {},
    });
    assert.ok(inherited);
    assert.equal(inherited.secondary.model, "model-main");

    const explicit = resolveEffectiveAgentConfigs({
      settings: {
        ...baseSettings,
        agentPresets: { ...baseSettings.agentPresets, secondary: "p-sec" },
      },
      presets: [pMain, pSec],
      secrets,
      env: {},
    });
    assert.ok(explicit);
    assert.equal(explicit.secondary.model, "model-fast");
  });
});
