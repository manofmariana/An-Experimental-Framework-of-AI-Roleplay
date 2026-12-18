import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharacterActivation } from "../src/agents/character.js";
import { planActorDecision } from "../src/application/actorEffects.js";
import { buildActorInjectionProjection } from "../src/application/actorProjection.js";
import type { ActionRuntime } from "../src/application/actionEffects.js";
import { executeActionMarker } from "../src/application/actionEffects.js";
import type { DicePort } from "../src/ports.js";
import { parsePlaceholders } from "../src/compile/placeholders.js";
import { readActionScope, readActorAbilities } from "../src/truth/actionCatalog.js";
import {
  compileCharacterActions,
  compileWorldActions,
  type ActionDefinition,
} from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import { PromptsStore } from "../src/truth/promptsStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { applyVarDeltas, bindCascade, cascadeAllRoots, varWriteDepsOf, writeVars } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { DecisionPackageSchema, type DecisionPackage } from "../src/types.js";
import {
  EMPTY_ABILITIES_REGISTRY,
  evaluateChannelGates,
  hasAllAbilities,
  isAbilitiesRegistryEmpty,
  missingAbilitiesOf,
  OUTPUT_CHANNEL_IDS,
  parseAbilitiesRegistry,
  parseAbilitiesRegistryOrEmpty,
  validateDecisionAbilities,
  type AbilitiesRegistry,
} from "../src/vars/abilities.js";
import { evalAbilitiesPool } from "../src/vars/derived.js";
import { isAbilityListType, isUnionValueType, parseVarsTemplate } from "../src/vars/template.js";
import { readTerminal, normalizeInstance, type InstanceNode } from "../src/vars/tree.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildManifest,
  buildPromptsFile,
  buildPromptsStore,
  buildProjectionHost,
  buildSysFile,
  buildTagRegistryRaw,
} from "./builders/index.js";
import { ScriptedChatPort } from "./fakes/chatPort.js";

// ---------------------------------------------------------------------------
// 夹具：带能力体系保留名的测试模板（能力池 + 状态数组/字典/容器负向源）
// ---------------------------------------------------------------------------

/** 能力保留名与负向源树（wounds = 数组、curses = 字典、seal = 容器、banDirect = 直接列表）。 */
const ABILITY_CHARACTER_CHILDREN = {
  ...ACTION_VARS_TEMPLATE_RAW.character.children,
  attachabilities: "ability_list",
  removeabilities: "ability_list",
  has_abilities: {
    valueType: "ability_list",
    formula: {
      op: "union",
      terms: [
        { attach: [] as string[] },
        { attach: ["wounds"] as string[] },
        { attach: ["curses"] as string[] },
        { ban: ["seal"] as string[] },
        { ban: ["banDirect"] as string[] },
      ],
    },
  },
  wounds: {
    array: {
      children: { name: "string", attachabilities: "ability_list", removeabilities: "ability_list" },
    },
  },
  curses: { map: { children: { removeabilities: "ability_list" } } },
  seal: { children: { removeabilities: "ability_list" } },
  banDirect: "ability_list",
};

const ABILITY_TEMPLATE_RAW = {
  world: ACTION_VARS_TEMPLATE_RAW.world,
  character: { children: ABILITY_CHARACTER_CHILDREN },
  types: ACTION_VARS_TEMPLATE_RAW.types,
};

/** 能力注册表原始形状（voice/sight/magic 三个能力；通道门控按用例注入）。 */
const ABILITY_REGISTRY_RAW = {
  abilities: { voice: { description: "能开口" }, sight: {}, magic: {} },
  channels: {},
};

const dice: DicePort = () => 1;

function registryOf(raw: unknown): AbilitiesRegistry {
  return parseAbilitiesRegistry(raw);
}

interface AbilityTruthOptions {
  template?: unknown;
  registry?: unknown;
  manifests: ReturnType<typeof buildManifest>[];
  world?: Record<string, unknown>;
  progression?: unknown;
}

/** 装配一份能力测试真相：sys 结构件 → 严格解析 → 角色 normalize → 级联接线 + 初始全量级联。 */
function abilityTruth(options: AbilityTruthOptions): { truth: TruthStores; parsed: ReturnType<typeof parseSys> } {
  const templateRaw = options.template ?? ABILITY_TEMPLATE_RAW;
  const sys = new SysStore(
    buildSysFile({
      varsTemplate: templateRaw,
      abilitiesRegistry: options.registry ?? ABILITY_REGISTRY_RAW,
      ...(options.progression !== undefined ? { progression: options.progression } : {}),
    }),
  );
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore({
    ...(options.world ?? {}),
    time: defaultWorldTimeInstance(),
  });
  const characters = CharactersStore.fromManifests(
    options.manifests,
    world.clock,
    parsed.template.characterVars,
  );
  const truth: TruthStores = {
    world,
    sys,
    characters,
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
  };
  const deps = varWriteDepsOf(parsed, new Set(Object.keys(characters.all())));
  bindCascade({ world, characters }, deps);
  cascadeAllRoots({ world, characters }, deps);
  return { truth, parsed: parseSys(sys.saveData()) };
}

/** 能力池现值（has_abilities 末端值）。 */
function abilitiesPoolOf(truth: TruthStores, parsed: ReturnType<typeof parseSys>, cid: string): unknown {
  return readTerminal(truth.characters.tree(cid), parsed.template.character, "has_abilities");
}

/** 动作定义（八键 + 可选 required_abilities）。 */
function actionDefinition(
  id: string,
  extra?: Partial<ActionDefinition>,
): ActionDefinition {
  return {
    id,
    name: id,
    description: `${id} 动作`,
    group: false,
    inputs: [],
    stages: [{ ops: [] }],
    notice: `${id} 通知`,
    ...extra,
  };
}

/** 动作运行时（与 GameSession 同一构造口径）。 */
function actionRuntimeOf(
  truth: TruthStores,
  cid: string,
  parsed: ReturnType<typeof parseSys>,
): ActionRuntime {
  const scope = readActionScope(truth, cid, parsed);
  const abilities = readActorAbilities(truth, cid, parsed);
  return {
    definitions: scope.definitions,
    catalog: scope.publicCatalog,
    privateNames: scope.privateNames,
    registry: parsed.tagRegistry,
    deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
    abilities: { enabled: abilities.enabled, held: abilities.held },
  };
}

/** 一个被沉默（无 voice）的 NPC：能力池 ["body"]。 */
function silencedManifest(extra?: Record<string, unknown>) {
  return buildManifest({
    id: "C1001",
    name: "哑者",
    location: { name: "loc_A", level: 1 },
    timer: 100,
    vars: { attachtags: ["aud", "vis"], attachabilities: ["body"], ...extra },
  });
}

// ---------------------------------------------------------------------------
// abilities.json 注册表解析
// ---------------------------------------------------------------------------

describe("abilities 注册表解析", () => {
  it("合法注册表：能力名 = 键（带 id），通道所需能力去重保序", () => {
    const registry = parseAbilitiesRegistry({
      abilities: { voice: { description: "能开口" }, magic: {} },
      channels: {
        dialogue: { description: "说话", required_abilities: ["voice", "voice"] },
        action: { required_abilities: ["magic"] },
      },
    });
    assert.deepEqual(registry.abilities["voice"], { id: "voice", description: "能开口" });
    assert.deepEqual(registry.abilities["magic"], { id: "magic" });
    assert.deepEqual(registry.channels.dialogue, {
      id: "dialogue",
      description: "说话",
      required_abilities: ["voice"],
    });
    assert.deepEqual(registry.channels.action, { id: "action", required_abilities: ["magic"] });
    assert.equal(isAbilitiesRegistryEmpty(registry), false);
  });

  it("缺文件 / null / undefined = 空注册表；空表判定只认两表同时为空", () => {
    assert.equal(parseAbilitiesRegistryOrEmpty(null), EMPTY_ABILITIES_REGISTRY);
    assert.equal(parseAbilitiesRegistryOrEmpty(undefined), EMPTY_ABILITIES_REGISTRY);
    assert.equal(isAbilitiesRegistryEmpty(EMPTY_ABILITIES_REGISTRY), true);
    assert.equal(
      isAbilitiesRegistryEmpty({ abilities: { voice: { id: "voice" } }, channels: {} }),
      false,
    );
  });

  it("未知通道键 / 通道引用未注册能力 / 能力键含首尾空白 / 顶层多余键 = 拒装", () => {
    assert.throws(
      () => parseAbilitiesRegistry({ abilities: {}, channels: { shout: { required_abilities: [] } } }),
      /通道键 "shout" 非法/,
    );
    assert.throws(
      () => parseAbilitiesRegistry({ abilities: {}, channels: { dialogue: { required_abilities: ["voice"] } } }),
      /未注册的能力 "voice"/,
    );
    assert.throws(
      () => parseAbilitiesRegistry({ abilities: { " voice": {} }, channels: {} }),
      /能力名 " voice" 非法/,
    );
    assert.throws(() => parseAbilitiesRegistry({ abilities: {}, extra: true }), /形状非法/);
    assert.throws(
      () => parseAbilitiesRegistry({ abilities: {}, channels: { dialogue: {} } }),
      /形状非法/,
    );
  });
});

// ---------------------------------------------------------------------------
// 纯与过滤与门控
// ---------------------------------------------------------------------------

describe("能力纯与过滤与通道门控", () => {
  it("hasAllAbilities / missingAbilitiesOf：空要求恒真，缺失按 required 序去重", () => {
    const held = new Set(["voice", "sight"]);
    assert.equal(hasAllAbilities(held, []), true);
    assert.equal(hasAllAbilities(held, ["voice", "sight"]), true);
    assert.equal(hasAllAbilities(held, ["voice", "magic"]), false);
    assert.deepEqual(missingAbilitiesOf(held, ["magic", "voice", "magic"]), ["magic"]);
    assert.deepEqual(missingAbilitiesOf(held, []), []);
  });

  it("关闭能力体系：所有通道放行且 allowInnerOnly/allowEmpty 恒 false", () => {
    const view = evaluateChannelGates(EMPTY_ABILITIES_REGISTRY, new Set(["voice"]), false);
    assert.equal(view.enabled, false);
    assert.deepEqual(view.held, ["voice"]);
    for (const id of OUTPUT_CHANNEL_IDS) {
      assert.deepEqual(view.channels[id], { allowed: true, requiredAbilities: [], missingAbilities: [] });
    }
    assert.equal(view.allowInnerOnly, false);
    assert.equal(view.allowEmpty, false);
  });

  it("启用能力体系：逐通道 required/missing/allowed，纯内心与空决策标记", () => {
    const registry = registryOf({
      abilities: { voice: {}, body: {}, mind: {} },
      channels: {
        dialogue: { required_abilities: ["voice"] },
        action: { required_abilities: ["body"] },
        inner: { required_abilities: ["mind"] },
      },
    });
    const silenced = evaluateChannelGates(registry, new Set(["body", "mind"]), true);
    assert.equal(silenced.channels.dialogue.allowed, false);
    assert.deepEqual(silenced.channels.dialogue.missingAbilities, ["voice"]);
    assert.equal(silenced.channels.action.allowed, true);
    assert.equal(silenced.allowInnerOnly, false);
    assert.equal(silenced.allowEmpty, false);

    const pinned = evaluateChannelGates(registry, new Set(["mind"]), true);
    assert.equal(pinned.allowInnerOnly, true);
    assert.equal(pinned.allowEmpty, false);

    const sealed = evaluateChannelGates(registry, new Set(), true);
    assert.equal(sealed.allowEmpty, true);
    assert.equal(sealed.allowInnerOnly, false);
  });
});

// ---------------------------------------------------------------------------
// 返回侧硬校验矩阵
// ---------------------------------------------------------------------------

describe("validateDecisionAbilities（返回侧硬校验矩阵）", () => {
  const pkg = (raw: unknown): DecisionPackage => DecisionPackageSchema.parse(raw);

  it("沉默拒 dialogue（含缺失能力与台词通道名）", () => {
    const registry = registryOf({
      abilities: { voice: {}, body: {} },
      channels: { dialogue: { required_abilities: ["voice"] } },
    });
    const view = evaluateChannelGates(registry, new Set(["body"]), true);
    assert.throws(
      () => validateDecisionAbilities(pkg({ inner: "想开口", dialogue: "你好" }), view),
      /输出通道已禁用：台词（dialogue），缺少能力 \[voice\]/,
    );
    assert.doesNotThrow(() => validateDecisionAbilities(pkg({ inner: "默然", action: "点头" }), view));
  });

  it("禁魔拒 action；定身拒 action；全禁拒 inner", () => {
    const registry = registryOf({
      abilities: { magic: {}, move: {}, mind: {}, voice: {} },
      channels: {
        dialogue: { required_abilities: ["voice"] },
        action: { required_abilities: ["magic", "move"] },
        inner: { required_abilities: ["mind"] },
      },
    });
    const view = evaluateChannelGates(registry, new Set(["mind"]), true);
    assert.equal(view.allowInnerOnly, true);
    assert.throws(
      () => validateDecisionAbilities(pkg({ inner: "施法", action: "挥杖" }), view),
      /行动（action），缺少能力 \[magic、move\]/,
    );
    const noMind = evaluateChannelGates(registry, new Set(), true);
    assert.throws(
      () => validateDecisionAbilities(pkg({ inner: "想" }), noMind),
      /内心（inner），缺少能力 \[mind\]/,
    );
    assert.doesNotThrow(() => validateDecisionAbilities(pkg({}), noMind));
  });

  it("沉默+定身放行仅 inner；全禁放行 {}；未启用能力体系维持 inner 必填 + dialogue|action 至少其一", () => {
    const registry = registryOf({
      abilities: { voice: {}, move: {}, mind: {} },
      channels: {
        dialogue: { required_abilities: ["voice"] },
        action: { required_abilities: ["move"] },
        inner: { required_abilities: ["mind"] },
      },
    });
    const innerOnly = evaluateChannelGates(registry, new Set(["mind"]), true);
    assert.doesNotThrow(() => validateDecisionAbilities(pkg({ inner: "默然" }), innerOnly));
    assert.throws(
      () => validateDecisionAbilities(pkg({}), innerOnly),
      /inner 为必填字段/,
    );
    assert.throws(
      () => validateDecisionAbilities(pkg({ dialogue: "喂" }), innerOnly),
      /台词（dialogue）/,
    );
    const allDisabled = evaluateChannelGates(registry, new Set(), true);
    assert.doesNotThrow(() => validateDecisionAbilities(pkg({}), allDisabled));

    const legacy = evaluateChannelGates(EMPTY_ABILITIES_REGISTRY, new Set(), false);
    assert.throws(() => validateDecisionAbilities(pkg({ inner: "x" }), legacy), /dialogue 与 action 至少其一/);
    assert.throws(() => validateDecisionAbilities(pkg({ action: "x" }), legacy), /inner 为必填字段/);
    assert.doesNotThrow(() => validateDecisionAbilities(pkg({ inner: "x", action: "y" }), legacy));
  });

  it("action 标记由动作自身 required_abilities 门控，不因自由 action 通道禁用而误拦（定身仍可放精神类动作）", () => {
    const registry = registryOf({
      abilities: { voice: {}, body: {}, mind: {} },
      channels: {
        dialogue: { required_abilities: ["voice"] },
        action: { required_abilities: ["body"] },
        inner: { required_abilities: ["mind"] },
      },
    });
    const rootedSilenced = evaluateChannelGates(registry, new Set(["mind"]), true);
    assert.equal(rootedSilenced.channels.action.allowed, false);
    assert.doesNotThrow(() =>
      validateDecisionAbilities(
        pkg({
          inner: "凝神发动精神冲击",
          markers: [{ type: "action", action: "精神冲击", targetIds: ["C1001"] }],
        }),
        rootedSilenced,
      ),
    );
  });

  it("标记通道同样硬校验（contact / gm_request 等按通道门控拒绝）", () => {
    const registry = registryOf({
      abilities: { reach: {}, gm: {} },
      channels: { contact: { required_abilities: ["reach"] }, gm_request: { required_abilities: ["gm"] } },
    });
    const view = evaluateChannelGates(registry, new Set(["reach"]), true);
    assert.throws(
      () => validateDecisionAbilities(pkg({ inner: "x", action: "y", markers: [{ type: "gm_request" }] }), view),
      /GM 请求（gm_request），缺少能力 \[gm\]/,
    );
    assert.doesNotThrow(() =>
      validateDecisionAbilities(
        pkg({ inner: "x", action: "y", markers: [{ type: "contact", tool: "电话", targets: ["C0"] }] }),
        view,
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// 声明与求值：ability_list + union ban
// ---------------------------------------------------------------------------

describe("ability_list 声明与 has_abilities 求值", () => {
  it("ability_list 归入纯名池：union 可挂，末端归一化为 string[]", () => {
    assert.equal(isAbilityListType("ability_list"), true);
    assert.equal(isAbilityListType("string_list"), false);
    assert.equal(isUnionValueType("ability_list"), true);
    const template = parseVarsTemplate(ABILITY_TEMPLATE_RAW);
    const instance = normalizeInstance(
      { attachabilities: ["voice"], removeabilities: ["voice"] },
      template.character,
      "character",
    ) as InstanceNode;
    assert.deepEqual(readTerminal(instance, template.character, "attachabilities"), ["voice"]);
    assert.deepEqual(evalAbilitiesPool(instance, template.character), []);
  });

  it("普通 ability_list 末端（非 union）直接读值；未声明 has_abilities = null", () => {
    const plainRaw = {
      ...ABILITY_TEMPLATE_RAW,
      character: {
        children: { ...ABILITY_CHARACTER_CHILDREN, has_abilities: "ability_list" },
      },
    };
    const template = parseVarsTemplate(plainRaw);
    const instance = normalizeInstance(
      { attachabilities: ["voice"], has_abilities: ["voice", "magic"] },
      template.character,
      "character",
    ) as InstanceNode;
    assert.deepEqual(evalAbilitiesPool(instance, template.character), ["voice", "magic"]);
    const legacy = parseVarsTemplate(ACTION_VARS_TEMPLATE_RAW);
    assert.equal(evalAbilitiesPool({}, legacy.character), null);
  });

  it("union ban 只能指向列表类型末端或容器/数组/映射子树；ability_list 拒绝 sys 项", () => {
    const badBan = {
      ...ABILITY_TEMPLATE_RAW,
      character: {
        children: {
          ...ABILITY_CHARACTER_CHILDREN,
          has_abilities: {
            valueType: "ability_list",
            formula: { op: "union", terms: [{ ban: ["num"] as string[] }] },
          },
          num: "number",
        },
      },
    };
    assert.throws(() => parseVarsTemplate(badBan), /union ban 路径 "num".*列表类型末端/);
    const sysAbility = {
      ...ABILITY_TEMPLATE_RAW,
      character: {
        children: {
          ...ABILITY_CHARACTER_CHILDREN,
          has_abilities: {
            valueType: "ability_list",
            formula: { op: "union", terms: [{ sys: "cid" }] },
          },
        },
      },
    };
    assert.throws(() => parseVarsTemplate(sysAbility), /sys 项 "cid" 只服务对象侧 TAG 池/);
  });
});

describe("has_abilities 级联：正向池 − 负向池 − 显式 ban", () => {
  it("多重状态叠加剥夺，逐一解除直到全部解除才精确恢复", () => {
    const { truth, parsed } = abilityTruth({
      manifests: [
        buildManifest({
          id: "C0",
          name: "玩家",
          isPlayer: true,
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [] },
        }),
        buildManifest({
          id: "C1001",
          name: "受制者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: {
            attachtags: ["aud"],
            attachabilities: ["voice", "sight", "magic"],
            removeabilities: [],
            wounds: [
              { name: "w1", removeabilities: ["voice"] },
              { name: "w2", removeabilities: ["voice"] },
            ],
            curses: { c1: { removeabilities: ["sight"] } },
            seal: { removeabilities: ["magic"] },
            banDirect: ["sight"],
          },
        }),
      ],
    });
    const deps = varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all())));
    const pool = (): unknown => abilitiesPoolOf(truth, parsed, "C1001");
    assert.deepEqual(pool(), [], "voice（两处伤势）/ sight（诅咒+直接 ban）/ magic（封印）全部剥夺");

    applyVarDeltas(
      truth,
      [{ path: "characters.C1001.wounds[1].removeabilities", op: "=", value: [] }],
      deps,
    );
    assert.deepEqual(pool(), [], "还有另一处伤势在剥夺 voice");

    applyVarDeltas(
      truth,
      [{ path: "characters.C1001.wounds[0].removeabilities", op: "=", value: [] }],
      deps,
    );
    assert.deepEqual(pool(), ["voice"], "只解除全部伤势后 voice 恢复；magic/sight 仍被剥夺");

    applyVarDeltas(truth, [{ path: "characters.C1001.seal.removeabilities", op: "=", value: [] }], deps);
    assert.deepEqual(pool(), ["voice", "magic"]);
    applyVarDeltas(truth, [{ path: "characters.C1001.curses.c1.removeabilities", op: "=", value: [] }], deps);
    assert.deepEqual(pool(), ["voice", "magic"], "sight 仍由直接 ban 列表剥夺");
    applyVarDeltas(truth, [{ path: "characters.C1001.banDirect", op: "=", value: [] }], deps);
    assert.deepEqual(pool(), ["voice", "sight", "magic"], "全部解除后精确恢复");
  });

  it("attach 子树的正向能力池同样并入（数组元素级 attachabilities）", () => {
    const { truth, parsed } = abilityTruth({
      manifests: [
        buildManifest({
          id: "C1001",
          name: "学徒",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: {
            attachabilities: ["voice"],
            wounds: [{ name: "w1", attachabilities: ["magic"] }],
          },
        }),
      ],
    });
    assert.deepEqual(abilitiesPoolOf(truth, parsed, "C1001"), ["voice", "magic"]);
    const held = readActorAbilities(truth, "C1001", parsed);
    assert.equal(held.enabled, true);
    assert.deepEqual([...held.held].sort(), ["magic", "voice"]);
  });
});

// ---------------------------------------------------------------------------
// sys.json 形状与能力注册表落位
// ---------------------------------------------------------------------------

describe("sys.json 的 abilitiesRegistry", () => {
  it("SysStore.initial / parseSys 往返：注册表进档内结构件，缺省为空表", () => {
    const store = SysStore.initial({
      tagRegistry: buildTagRegistryRaw(),
      varsTemplate: ABILITY_TEMPLATE_RAW,
      varsTags: { world: {}, character: {} },
      effectsRegistry: { patterns: {} },
      abilitiesRegistry: ABILITY_REGISTRY_RAW,
      progression: null,
      triggers: [],
    });
    const parsed = parseSys(store.saveData());
    assert.deepEqual(Object.keys(parsed.abilitiesRegistry.abilities).sort(), ["magic", "sight", "voice"]);

    const legacy = parseSys(
      buildSysFile({
        varsTemplate: ACTION_VARS_TEMPLATE_RAW,
      }) as unknown as Record<string, unknown>,
    );
    assert.equal(isAbilitiesRegistryEmpty(legacy.abilitiesRegistry), true);
  });

  it("通道配置了 required_abilities 但模板未声明 has_abilities = 拒装（防门控静默失效）", () => {
    const sys = buildSysFile({
      varsTemplate: ACTION_VARS_TEMPLATE_RAW,
      abilitiesRegistry: {
        abilities: { voice: {} },
        channels: { dialogue: { required_abilities: ["voice"] } },
      },
    });
    assert.throws(
      () => parseSys(sys as unknown as Record<string, unknown>),
      /未声明 character\.has_abilities/,
    );
    // 模板声明了 has_abilities 即可装配
    assert.doesNotThrow(() =>
      parseSys(
        buildSysFile({
          varsTemplate: ABILITY_TEMPLATE_RAW,
          abilitiesRegistry: {
            abilities: { voice: {} },
            channels: { dialogue: { required_abilities: ["voice"] } },
          },
        }) as unknown as Record<string, unknown>,
      ),
    );
  });

  it("角色无 has_abilities 声明但注册表非空：能力体系启用且一能力不持", () => {
    const { truth, parsed } = abilityTruth({
      template: ACTION_VARS_TEMPLATE_RAW,
      registry: { abilities: { voice: {} }, channels: {} },
      manifests: [buildManifest({ id: "C1001", name: "甲", timer: 100 })],
    });
    const abilities = readActorAbilities(truth, "C1001", parsed);
    assert.equal(abilities.enabled, true);
    assert.deepEqual([...abilities.held], []);
    const legacy = abilityTruth({
      template: ACTION_VARS_TEMPLATE_RAW,
      registry: { abilities: {}, channels: {} },
      manifests: [buildManifest({ id: "C1001", name: "甲", timer: 100 })],
    });
    assert.equal(readActorAbilities(legacy.truth, "C1001", legacy.parsed).enabled, false);
  });
});

// ---------------------------------------------------------------------------
// varWrite：ability_list 写通道
// ---------------------------------------------------------------------------

describe("varWrite 的 ability_list 写通道", () => {
  it("admin 严格校验未注册能力名；generic 静默清洗野能力名", () => {
    const { truth, parsed } = abilityTruth({
      manifests: [
        buildManifest({
          id: "C1001",
          name: "甲",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachabilities: ["voice"] },
        }),
      ],
    });
    const deps = varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all())));
    const stored = (): unknown =>
      readTerminal(truth.characters.tree("C1001"), parsed.template.character, "attachabilities");
    assert.throws(
      () =>
        writeVars(
          { characters: truth.characters },
          [{ path: "characters.C1001.attachabilities", op: "=", value: ["voice", "wild"] }],
          "admin",
          deps,
        ),
      /未注册能力名 "wild"/,
    );
    assert.deepEqual(stored(), ["voice"], "admin 失败零落盘");

    writeVars(
      { characters: truth.characters },
      [{ path: "characters.C1001.attachabilities", op: "=", value: ["voice", "wild"] }],
      "generic",
      deps,
    );
    assert.deepEqual(stored(), ["voice"], "generic 静默清洗野能力名");
    assert.deepEqual(abilitiesPoolOf(truth, parsed, "C1001"), ["voice"]);

    writeVars(
      { characters: truth.characters },
      [{ path: "characters.C1001.attachabilities", op: "+=", value: ["magic", "wild"] }],
      "generic",
      deps,
    );
    assert.deepEqual(stored(), ["voice", "magic"]);
    assert.deepEqual(abilitiesPoolOf(truth, parsed, "C1001"), ["voice", "magic"]);

    writeVars(
      { characters: truth.characters },
      [{ path: "characters.C1001.attachabilities", op: "-=", value: ["voice"] }],
      "admin",
      deps,
    );
    assert.deepEqual(stored(), ["magic"]);
    assert.deepEqual(abilitiesPoolOf(truth, parsed, "C1001"), ["magic"]);
  });

  it("能力注册表为空时不校验能力名（只验形状）", () => {
    const { truth, parsed } = abilityTruth({
      registry: { abilities: {}, channels: {} },
      manifests: [
        buildManifest({
          id: "C1001",
          name: "甲",
          timer: 100,
          vars: { attachabilities: [] },
        }),
      ],
    });
    const deps = varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all())));
    writeVars(
      { characters: truth.characters },
      [{ path: "characters.C1001.attachabilities", op: "=", value: ["任意名"] }],
      "admin",
      deps,
    );
    assert.deepEqual(
      readTerminal(truth.characters.tree("C1001"), parsed.template.character, "attachabilities"),
      ["任意名"],
    );
  });
});

// ---------------------------------------------------------------------------
// 动作 required_abilities：编译期登记 + 可见性纯与过滤 + 执行期硬拒
// ---------------------------------------------------------------------------

describe("动作 required_abilities", () => {
  const PUBLIC_ACTIONS = [
    buildActionElement(actionDefinition("instant")),
    buildActionElement(actionDefinition("chant", { required_abilities: ["voice"] })),
  ];
  const PRIVATE_SPELL = buildActionElement(actionDefinition("spell", { required_abilities: ["magic"] }));

  function actionTruth(): { truth: TruthStores; parsed: ReturnType<typeof parseSys> } {
    return abilityTruth({
      world: { actions: PUBLIC_ACTIONS },
      manifests: [
        buildManifest({
          id: "C0",
          name: "玩家",
          isPlayer: true,
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [] },
        }),
        buildManifest({
          id: "C1001",
          name: "咏者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: {
            attachtags: [],
            attachabilities: ["voice"],
            actions: [PRIVATE_SPELL],
          },
        }),
        buildManifest({
          id: "C1002",
          name: "哑者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [] },
        }),
      ],
    });
  }

  it("编译期：动作声明的能力名必须在非空注册表登记（空注册表只做结构校验）", () => {
    const template = parseVarsTemplate(ABILITY_TEMPLATE_RAW);
    const registry = registryOf(ABILITY_REGISTRY_RAW);
    assert.throws(
      () =>
        compileWorldActions(
          { actions: [buildActionElement(actionDefinition("wild", { required_abilities: ["wild"] }))] },
          template,
          registry,
        ),
      /required_abilities 引用了未注册的能力 "wild"/,
    );
    assert.doesNotThrow(() =>
      compileWorldActions(
        { actions: [buildActionElement(actionDefinition("wild", { required_abilities: ["wild"] }))] },
        template,
        EMPTY_ABILITIES_REGISTRY,
      ),
    );
    assert.throws(
      () =>
        compileCharacterActions(
          { actions: [buildActionElement(actionDefinition("wild", { required_abilities: ["wild"] }))] },
          template,
          "characters.C1001.actions",
          registry,
        ),
      /required_abilities 引用了未注册的能力 "wild"/,
    );
    // 未知第 10 键仍拒
    const templateWithExtra = { ...actionDefinition("x"), extra: true };
    assert.throws(
      () => compileWorldActions({ actions: [templateWithExtra] }, template, registry),
      /的键必须恰为/,
    );
  });

  it("公共动作 TAG + 能力二次纯与过滤；私有动作跳过 TAG 但受能力过滤", () => {
    const { truth, parsed } = actionTruth();
    const holder = readActionScope(truth, "C1001", parsed);
    assert.deepEqual(
      holder.list.map((entry) => entry.name).sort(),
      ["chant", "instant"],
      "持有 voice：公共默发/吟唱可见；私有 spell 缺 magic 被过滤",
    );
    assert.ok(holder.definitions.has("spell"), "解析面仍保留私有定义（执行期区分缺能力）");

    const muted = readActionScope(truth, "C1002", parsed);
    assert.deepEqual(muted.list.map((entry) => entry.name), ["instant"], "缺 voice：吟唱被过滤");
    assert.ok(muted.definitions.has("chant"), "定义仍在解析面");
  });

  it("执行期硬拒：吟唱缺 voice、私有法术缺 magic；默发法术无需 voice 可放", () => {
    const { truth, parsed } = actionTruth();
    const chantMarker = { type: "action" as const, action: "chant", targetIds: ["C0"] };
    assert.throws(
      () =>
        executeActionMarker(truth, {
          actor: "C1002",
          marker: chantMarker,
          runtime: actionRuntimeOf(truth, "C1002", parsed),
          rollDice: dice,
        }),
      /动作 "chant" 需要能力 \[voice\]，当前角色缺失/,
    );

    assert.throws(
      () =>
        executeActionMarker(truth, {
          actor: "C1001",
          marker: { type: "action", action: "spell", targetIds: ["C0"] },
          runtime: actionRuntimeOf(truth, "C1001", parsed),
          rollDice: dice,
        }),
      /动作 "spell" 需要能力 \[magic\]，当前角色缺失/,
      "私有动作同样执行期硬拒",
    );

    const result = executeActionMarker(truth, {
      actor: "C1002",
      marker: { type: "action", action: "instant", targetIds: ["C0"] },
      runtime: actionRuntimeOf(truth, "C1002", parsed),
      rollDice: dice,
    });
    assert.equal(result.action.actionName, "instant");
    assert.equal(result.action.noticeText, "instant 通知");
    assert.equal(truth.characters.get("C1002").action_used, true);
  });
});

// ---------------------------------------------------------------------------
// actorProjection 全通道门控与分区联动
// ---------------------------------------------------------------------------

describe("actorProjection.abilities 与分区联动", () => {
  const REGISTRY = {
    abilities: { voice: {}, mind: {}, reach: {}, wake: {}, leave: {}, upgrade: {} },
    channels: {
      dialogue: { required_abilities: ["voice"] },
      inner: { required_abilities: ["mind"] },
      contact: { required_abilities: ["reach"] },
      wake: { required_abilities: ["wake"] },
      leave: { required_abilities: ["leave"] },
      upgrade: { required_abilities: ["upgrade"] },
    },
  };

  it("全通道门控：contact/leave/wake/upgrade 分区随门控收敛", () => {
    const { truth, parsed } = abilityTruth({
      registry: REGISTRY,
      progression: { pointsPerLevel: 1 },
      manifests: [
        buildManifest({
          id: "C0",
          name: "玩家",
          isPlayer: true,
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [] },
        }),
        buildManifest({
          id: "C1001",
          name: "受缚者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          channel: 7,
          level: { current: 3, upgraded: 1 },
          vars: { attachtags: [], attachabilities: ["voice", "mind"] },
        }),
        buildManifest({
          id: "C1002",
          name: "可联系者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [], attachabilities: ["reach"] },
        }),
        buildManifest({
          id: "C1003",
          name: "能挂断者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          channel: 8,
          vars: { attachtags: [], attachabilities: ["leave"] },
        }),
        buildManifest({
          id: "C1004",
          name: "能唤醒者",
          location: { name: "loc_A", level: 1 },
          timer: 100,
          vars: { attachtags: [], attachabilities: ["reach", "wake"] },
        }),
      ],
    });
    const bound = buildActorInjectionProjection(truth, parsed, "C1001");
    assert.deepEqual(bound.abilities.held, ["mind", "voice"]);
    assert.equal(bound.abilities.channels.dialogue.allowed, true);
    assert.equal(bound.abilities.channels.leave.allowed, false);
    assert.equal(bound.channel.active, true);
    assert.equal(bound.channel.canLeave, false, "缺 leave 能力不能挂断");
    assert.equal(bound.contact.available, false, "持频道本就不可联系");
    assert.equal(bound.upgrade.canUpgrade, false, "缺 upgrade 能力不能加点");
    assert.equal(bound.upgrade.pendingLevels, 2);
    assert.deepEqual(bound.wake.candidates, []);

    const reachable = buildActorInjectionProjection(truth, parsed, "C1002");
    assert.equal(reachable.contact.available, true);
    assert.ok(reachable.contact.reachableCids.length > 0, "联系通道开放时候选面非空");
    assert.deepEqual(reachable.wake.candidates, [], "缺 wake 能力：唤醒候选为空");

    const leaver = buildActorInjectionProjection(truth, parsed, "C1003");
    assert.equal(leaver.channel.canLeave, true);

    const waker = buildActorInjectionProjection(truth, parsed, "C1004");
    assert.ok(waker.wake.candidates.length > 0);
    assert.equal(waker.contact.available, true);
  });

  it("能力体系未启用：全通道放行，分区行为与旧口径一致", () => {
    const { truth, parsed } = abilityTruth({
      template: ACTION_VARS_TEMPLATE_RAW,
      registry: { abilities: {}, channels: {} },
      manifests: [
        buildManifest({
          id: "C0",
          name: "玩家",
          isPlayer: true,
          location: { name: "loc_A", level: 1 },
          timer: 100,
          channel: 9,
          vars: { attachtags: [] },
        }),
      ],
    });
    const view = buildActorInjectionProjection(truth, parsed, "C0");
    assert.equal(view.abilities.enabled, false);
    assert.equal(view.channel.canLeave, true);
    assert.equal(view.contact.available, false);
  });

  it("available_outputs 注入源：启用时输出持有能力与逐通道开放/禁用；未启用返回空", () => {
    const catalog = parsePlaceholders({
      available_outputs: {
        description: "能力与输出通道",
        source: "available_outputs",
        segments: [{ kind: "entry", pass: { template: "{available_outputs.content}" } }],
      },
    });
    const prompts = new PromptsStore({
      templates: {
        ...buildPromptsFile().templates,
        "character.decision": {
          id: "character.decision",
          modules: [{ key: "outputs", role: "system", content: "# 输出面\n{{available_outputs}}" }],
        },
      },
      placeholders: catalog,
    });
    const { truth } = abilityTruth({
      registry: {
        abilities: { voice: {}, body: {} },
        channels: { dialogue: { required_abilities: ["voice"] } },
      },
      manifests: [silencedManifest()],
    });
    const host = buildProjectionHost({ kind: "character", cid: "C1001" }, truth);
    const text = host
      .entries("available_outputs")
      .map((entry) => entry.content)
      .join("\n");
    assert.ok(text.includes("当前持有能力：body"));
    assert.ok(text.includes("已禁用：台词 dialogue（缺少 voice）"), text);
    assert.ok(text.includes("可用：行动 action"), text);

    const legacy = abilityTruth({
      template: ACTION_VARS_TEMPLATE_RAW,
      registry: { abilities: {}, channels: {} },
      manifests: [buildManifest({ id: "C1001", name: "甲", timer: 100 })],
    });
    const legacyHost = buildProjectionHost({ kind: "character", cid: "C1001" }, legacy.truth);
    assert.deepEqual(legacyHost.entries("available_outputs"), []);
    // prompts 变量仅为避免未使用告警：模板可在装配期正常构造
    assert.equal(prompts.placeholders()["available_outputs"] !== undefined, true);
  });
});

// ---------------------------------------------------------------------------
// planActorDecision / CharacterActivation：返回侧硬校验与结构化重试
// ---------------------------------------------------------------------------

describe("planActorDecision 返回侧硬校验", () => {
  const REGISTRY = {
    abilities: { voice: {} },
    channels: { dialogue: { required_abilities: ["voice"] } },
  };

  function silencedTruth(): { truth: TruthStores; parsed: ReturnType<typeof parseSys> } {
    return abilityTruth({
      registry: REGISTRY,
      manifests: [silencedManifest()],
    });
  }

  it("沉默吐台词 = 整步拒绝且不留工作集条目；修正为行动后成功提交", () => {
    const { truth, parsed } = silencedTruth();
    const view = evaluateChannelGates(
      parsed.abilitiesRegistry,
      readActorAbilities(truth, "C1001", parsed).held,
      true,
    );
    const before = truth.characters.get("C1001").workingset.length;
    assert.throws(
      () =>
        planActorDecision(truth, {
          cid: "C1001",
          pkg: DecisionPackageSchema.parse({ inner: "我想开口", dialogue: "你好" }),
          abilitiesView: view,
          rollDice: dice,
        }),
      /台词（dialogue），缺少能力 \[voice\]/,
    );
    assert.equal(truth.characters.get("C1001").workingset.length, before, "校验先于工作集写入");
    assert.equal(truth.characters.get("C1001").acted, false, "校验先于 acted 写入");

    const effects = planActorDecision(truth, {
      cid: "C1001",
      pkg: DecisionPackageSchema.parse({ inner: "默然", action: "点头" }),
      abilitiesView: view,
      rollDice: dice,
    });
    assert.equal(truth.characters.get("C1001").acted, true);
    assert.ok(effects.changes.length > 0);
    const entry = truth.characters.get("C1001").workingset.at(-1)!;
    assert.equal(entry.inner, "默然");
  });
});

describe("CharacterActivation 能力违规结构化重试", () => {
  it("首次误输出 dialogue → 重试提示携带精确缺失能力 → 第二次仅 action/inner 成功", async () => {
    const { truth, parsed } = abilityTruth({
      registry: {
        abilities: { voice: {} },
        channels: { dialogue: { required_abilities: ["voice"] } },
      },
      manifests: [silencedManifest()],
    });
    const view = evaluateChannelGates(
      parsed.abilitiesRegistry,
      readActorAbilities(truth, "C1001", parsed).held,
      true,
    );
    const port = new ScriptedChatPort((request) => {
      const attempt = port.calls.length;
      if (attempt === 1) {
        return {
          text: JSON.stringify({ inner: "我想开口", dialogue: "你好" }),
          reasoning: "",
          usage: { hit: 0, miss: 0, output: 0 },
        };
      }
      return {
        text: JSON.stringify({ inner: "我抬手示意", action: "抬手" }),
        reasoning: "",
        usage: { hit: 0, miss: 0, output: 0 },
      };
    });
    const activation = new CharacterActivation(port, buildPromptsStore());
    const host = buildProjectionHost({ kind: "character", cid: "C1001" }, truth);
    const { pkg } = await activation.decide(
      host,
      1,
      new AbortController().signal,
      undefined,
      (first) => validateDecisionAbilities(first, view),
    );

    assert.equal(port.calls.length, 2, "首次违规触发一次结构化重试");
    const retryMessage = port.calls[1]!.messages.at(-1)!.content;
    assert.ok(retryMessage.includes("台词（dialogue）"), retryMessage);
    assert.ok(retryMessage.includes("voice"), retryMessage);
    assert.equal(pkg.dialogue, undefined);
    assert.equal(pkg.inner, "我抬手示意");
    assert.equal(pkg.action, "抬手");

    // 修正后的决策进入统一规划器并通过返回侧硬校验
    assert.doesNotThrow(() =>
      planActorDecision(truth, { cid: "C1001", pkg, abilitiesView: view, rollDice: dice }),
    );
    assert.equal(truth.characters.get("C1001").acted, true);
  });
});
