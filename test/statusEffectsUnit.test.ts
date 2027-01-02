/**
 * 抽象持续效果原语纯逻辑单测（unit 套件，严格零 IO）：
 * - 参数化模板 ref 展开、active_when 休眠与 enabled: false 失效；
 * - 对称负向压制：致盲（removetags）剥离 has_tag、沉默（removeabilities）剥离 has_abilities、多状态叠加；
 * - 内容侧隐身（host_extend_tags）经 mergeAttachMounts 对宿主可见链扩链且不碰系统全知、撤除复原；
 * - 动态数值路由（routes intercept）：伤害先扣护盾再扣 HP，移除状态后伤害直扣 HP；
 * - modifiers 经 get_buffs 聚合（含减益与 -100% 独立乘区归零、enabled: false 跳过）；
 * - 含骰子公式求值与豁免检定、调度器 actionBlocked 跳过与 nextStatusDue 驱动 status_tick。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DicePort } from "../src/ports.js";
import { deriveNext, phaseOf, selectFront, type SchedulerCharacter, type SchedulerSnapshot } from "../src/scheduler/derive.js";
import { nextDue, nextStatusDue, type SimChar } from "../src/scheduler/simulator.js";
import { SYSTEM_OMNISCIENT_TAG } from "../src/tags/registry.js";
import { characterTreeOf } from "./builders/index.js";
import { parseSys } from "../src/truth/sysStore.js";
import { varWriteDepsOf, writeVars } from "../src/truth/varWrite.js";
import {
  buildRootDerivedPlan,
  evalAbilitiesPool,
  evalDerivedTarget,
  evalTagsPool,
} from "../src/vars/derived.js";
import { parseEffectsRegistry } from "../src/vars/effects.js";
import {
  collectStatusHostExtendTags,
  collectStatusRoutes,
  effectiveTickModeOf,
  effectiveWakeSchedulerOf,
  evalStatusFormula,
  evalStatusSaveCheck,
  isActorActionBlockedByStatus,
  nextStatusEventTimeOf,
  readCharacterStatuses,
} from "../src/vars/statusEffects.js";
import { parseVarsTemplate, type ContainerDecl } from "../src/vars/template.js";
import { mergeAttachMounts, inheritedMountsAt, normalizeInstance, type AttachMountLayer, type InstanceNode } from "../src/vars/tree.js";
import {
  TEST_VARS_TEMPLATE_RAW,
  buildCharacterState,
  buildSysStructsRaw,
  buildTruthStores,
  buildWorldTree,
} from "./builders/index.js";

function fixedDice(value: number): DicePort {
  return () => value;
}

function buildStatusTemplateRaw(withEffects = false) {
  const effects = withEffects
    ? parseEffectsRegistry({
        patterns: {
          stat_mod: {
            regex: "(?<stat>[A-Za-z]+)\\s*(?<op>[+\\-*/])\\s*(?<value>\\d+(?:\\.\\d+)?)(?<percent>%?)",
          },
        },
        groups: {
          buff: { stackable: true },
          debuff: { stackable: true },
          zero_mult: { stackable: true, independentMultiplier: true },
        },
      })
    : undefined;

  const tpl = parseVarsTemplate(
    {
      world: { ...TEST_VARS_TEMPLATE_RAW.world },
      character: {
        children: {
          hp: "number",
          shield: "number",
          base_atk: "number",
          atk: withEffects
            ? {
                valueType: "number",
                formula: {
                  op: "get_buffs",
                  base: "base_atk",
                  sources: ["statuses[*].modifiers"],
                  target: "ATK",
                  pattern: "stat_mod",
                },
              }
            : "number",
          attachtags: "tag_object_list",
          removetags: "tag_object_list",
          has_tag: {
            valueType: "tag_object_list",
            formula: {
              op: "union",
              terms: [{ attach: [] }],
            },
          },
          attachabilities: "ability_list",
          removeabilities: "ability_list",
          has_abilities: {
            valueType: "ability_list",
            formula: {
              op: "union",
              terms: [{ attach: [] }],
            },
          },
        },
      },
    },
    effects,
  );
  return { tpl, effects };
}

describe("statusEffectsUnit：抽象持续效果纯逻辑（零 IO）", () => {
  it("readCharacterStatuses 支持 ref 展开世界定义、外壳解包、active_when 休眠与 enabled 开关", () => {
    const worldRoot = {
      ...buildWorldTree(10),
      status_defs: {
        burn: {
          id: "burn",
          name: "灼烧",
          describe: "每 5 分钟造成伤害",
          duration_mode: "fixed_time",
          tick_interval: 5,
          on_expire: "clear",
          periodic_effects: [{ path: "hp", op: "add", expr: "-self.stacks * 3" }],
        },
      },
    };
    const charTree: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      hp: 40,
      statuses: [
        {
          ref: "world.status_defs.burn",
          stacks: { value: 2, tags: [["vis"]] },
          expires_at: 30,
          next_tick_at: 15,
          active_when: "owner.hp <= 50",
        },
        {
          id: "dormant_berserk",
          name: "濒死狂暴",
          active_when: "owner.hp <= 20",
          block_action: true,
        },
        {
          id: "disabled_sleep",
          name: "沉睡（关闭）",
          enabled: false,
          block_action: true,
          expires_at: 12,
          duration_mode: "fixed_time",
        },
      ],
    };

    const resolved = readCharacterStatuses(charTree, worldRoot);
    assert.equal(resolved.length, 3);
    assert.equal(resolved[0]!.active, true);
    assert.equal(resolved[0]!.id, "burn");
    assert.equal(resolved[0]!.name, "灼烧");
    assert.equal(resolved[0]!.stacks, 2);
    assert.equal(resolved[0]!.expires_at, 30);
    assert.equal(resolved[0]!.next_tick_at, 15);
    assert.equal(resolved[0]!.periodic_effects.length, 1);

    // active_when 为假时休眠
    assert.equal(resolved[1]!.id, "dormant_berserk");
    assert.equal(resolved[1]!.active, false);

    // enabled: false 失效
    assert.equal(resolved[2]!.id, "disabled_sleep");
    assert.equal(resolved[2]!.active, false);

    assert.equal(isActorActionBlockedByStatus(charTree, worldRoot), false);
    assert.equal(nextStatusEventTimeOf(charTree, worldRoot), 15);
  });

  it("对称负向压制：致盲剥离 has_tag、沉默剥离 has_abilities、多状态叠加仅在全部移除后恢复", () => {
    const { tpl } = buildStatusTemplateRaw(false);
    const charDecl = tpl.character as ContainerDecl;

    const baseChar = {
      ...(normalizeInstance(
        {
          hp: 100,
          shield: 0,
          base_atk: 20,
          atk: 20,
          attachtags: ["vis", "hear"],
          removetags: [],
          has_tag: [],
          attachabilities: ["voice", "move"],
          removeabilities: [],
          has_abilities: [],
        },
        charDecl,
        "",
      ) as Record<string, unknown>),
      statuses: [
        {
          id: "blind_1",
          name: "致盲药粉",
          enabled: true,
          removetags: ["vis"],
        },
        {
          id: "blind_2",
          name: "墨镜遮蔽",
          enabled: true,
          removetags: ["vis"],
        },
        {
          id: "silence_1",
          name: "禁言术",
          enabled: true,
          removeabilities: ["voice"],
        },
        {
          id: "mute_disabled",
          name: "已失效沉默",
          enabled: false,
          removeabilities: ["move"],
        },
        {
          id: "night_vision",
          name: "夜视增益",
          enabled: true,
          attachtags: ["infrared"],
          attachabilities: ["fly"],
        },
      ],
    };

    const tags1 = evalTagsPool(baseChar as unknown as InstanceNode, charDecl);
    assert.ok(!tags1.includes("vis"), "致盲应剥离 vis");
    assert.ok(tags1.includes("hear"));
    assert.ok(tags1.includes("infrared"), "生效状态应挂载 attachtags");

    const abilities1 = evalAbilitiesPool(baseChar as unknown as InstanceNode, charDecl);
    assert.ok(abilities1 !== null);
    assert.ok(!abilities1.includes("voice"), "沉默应剥离 voice");
    assert.ok(abilities1.includes("move"), "enabled: false 不应压制 move");
    assert.ok(abilities1.includes("fly"), "生效状态应挂载 attachabilities");

    // 仅移除其中一个致盲（blind_1）时，vis 仍被 blind_2 压制
    const onlyOneRemoved: Record<string, unknown> = {
      ...baseChar,
      statuses: (baseChar["statuses"] as Array<Record<string, unknown>>).slice(1),
    };
    assert.ok(!evalTagsPool(onlyOneRemoved as unknown as InstanceNode, charDecl).includes("vis"));

    // 全部致盲/沉默移出后，vis 与 voice 全部恢复
    const allCleared: Record<string, unknown> = {
      ...baseChar,
      statuses: [
        {
          id: "night_vision",
          name: "夜视增益",
          enabled: true,
          attachtags: ["infrared"],
          attachabilities: ["fly"],
        },
      ],
    };
    assert.ok(evalTagsPool(allCleared as unknown as InstanceNode, charDecl).includes("vis"));
    assert.ok(evalAbilitiesPool(allCleared as unknown as InstanceNode, charDecl)!.includes("voice"));
  });

  it("内容侧隐身：host_extend_tags 经 mergeAttachMounts 对宿主可见链扩链且不碰系统全知，撤除即复原", () => {
    const emptyAttach = new Map<string, AttachMountLayer>();
    const charTree: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      tags: [["vis"], [SYSTEM_OMNISCIENT_TAG]],
      hp: { value: 100, tags: [] },
      statuses: [
        {
          id: "stealth",
          name: "潜行隐身",
          enabled: true,
          host_extend_tags: [{ path: "", when: ["vis"], add: ["真视"] }],
        },
      ],
    };

    assert.deepEqual(collectStatusHostExtendTags(charTree), [{ path: "", when: ["vis"], add: ["真视"] }]);
    const projectedInvisible = mergeAttachMounts(
      charTree,
      emptyAttach,
      "",
      undefined,
      [],
      { ownerRoot: charTree },
    ) as Record<string, unknown>;
    const hpInvisibleTags = (projectedInvisible["hp"] as { tags: string[][] }).tags;
    assert.ok(
      hpInvisibleTags.some((chain) => chain.length === 2 && chain.includes("vis") && chain.includes("真视")),
      "隐身应对宿主 vis 链扩并真视门控",
    );
    assert.ok(
      !hpInvisibleTags.some((chain) => chain.length === 1 && chain[0] === "vis"),
      "原裸 vis 链应已被扩链收紧",
    );
    assert.ok(
      hpInvisibleTags.some((chain) => chain.length === 1 && chain[0] === SYSTEM_OMNISCIENT_TAG),
      "不可改写系统全知链",
    );

    // 撤除隐身状态 → 自动恢复裸 ["vis"]
    const unstealthed = { ...charTree, statuses: [] };
    const projectedVisible = mergeAttachMounts(
      unstealthed,
      emptyAttach,
      "",
      undefined,
      [],
      { ownerRoot: unstealthed },
    ) as Record<string, unknown>;
    const hpVisibleTags = (projectedVisible["hp"] as { tags: string[][] }).tags;
    assert.ok(hpVisibleTags.some((chain) => chain.length === 1 && chain[0] === "vis"));
  });

  it("路径级 host_extend_tags：仅锁定目标路径及子孙（含通配 [*] 与全渠道锁），不波及兄弟路径", () => {
    const emptyAttach = new Map<string, AttachMountLayer>();
    const charTree: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      name: { value: "旅人", tags: [["vis"]] },
      items: [{ name: { value: "秘籍", tags: [["vis"]] } }],
      long_term_memory: [
        { value: "尘封往事", tags: [] },
        { value: "绝密", tags: [["C0"], [SYSTEM_OMNISCIENT_TAG]] },
      ],
      notes: [
        {
          outer: { value: "外层", tags: [["vis"]] },
          inner: { value: "内层", tags: [] },
        },
      ],
      statuses: [
        {
          id: "seal_subpaths",
          name: "局部封印",
          enabled: true,
          host_extend_tags: [
            { path: "items", when: ["vis"], add: ["透视"] },
            { path: "items", when: ["vis"], add: ["透视"] },
            { path: { value: "long_term_memory", tags: [] }, when: { value: [], tags: [] }, add: { value: ["解封"], tags: [] } },
            { path: "notes[*].inner", when: [], add: ["锁链"] },
            { when: [], add: ["缺失path应被跳过"] },
          ],
        },
        {
          id: "record_shorthand",
          name: "字典简写",
          enabled: true,
          host_extend_tags: {
            items: { "": ["鉴定"] },
          },
        },
      ],
    };

    assert.deepEqual(collectStatusHostExtendTags(charTree), [
      { path: "items", when: ["vis"], add: ["透视"] },
      { path: "long_term_memory", when: [], add: ["解封"] },
      { path: "notes[*].inner", when: [], add: ["锁链"] },
      { path: "items", when: [], add: ["鉴定"] },
    ]);

    const projected = mergeAttachMounts(
      charTree,
      emptyAttach,
      "",
      undefined,
      [],
      { ownerRoot: charTree },
    ) as Record<string, unknown>;

    // 兄弟字段 name 不受影响
    assert.deepEqual((projected["name"] as { tags: string[][] }).tags, [["vis"]]);

    // items 命中两条规则：["vis"] → ["vis", "透视", "鉴定"]
    const itemNameTags = ((projected["items"] as Array<{ name: { tags: string[][] } }>)[0]?.name.tags) ?? [];
    assert.deepEqual(itemNameTags, [["vis", "透视", "鉴定"]]);

    // long_term_memory 全渠道锁定：广播 [] → [["解封"]]；普通链追加，系统全知豁免
    const ltm = projected["long_term_memory"] as Array<{ tags: string[][] }>;
    assert.deepEqual(ltm[0]?.tags, [["解封"]]);
    assert.deepEqual(ltm[1]?.tags, [["C0", "解封"], [SYSTEM_OMNISCIENT_TAG]]);

    // notes[*].inner 被锁定，同级 outer 不受影响
    const notes = projected["notes"] as Array<{ outer: { tags: string[][] }; inner: { tags: string[][] } }>;
    assert.deepEqual(notes[0]?.outer.tags, [["vis"]]);
    assert.deepEqual(notes[0]?.inner.tags, [["锁链"]]);

    // inheritedMountsAt 同样按路径收集 host_extend_tags（含命中终点路径自身）
    const decl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "tag_object_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
          items: { array: { children: { name: "string" } } },
          notes: { array: { children: { outer: "string", inner: "string" } } },
        },
      },
    }).character;
    assert.deepEqual(inheritedMountsAt(charTree, decl, emptyAttach, "long_term_memory", { ownerRoot: charTree }), [
      ["解封"],
    ]);
    assert.deepEqual(inheritedMountsAt(charTree, decl, emptyAttach, "notes.0.inner", { ownerRoot: charTree }), [
      ["锁链"],
    ]);
    assert.deepEqual(inheritedMountsAt(charTree, decl, emptyAttach, "notes.0.outer", { ownerRoot: charTree }), []);
  });

  it("动态数值路由：护盾状态拦截 HP 扣减并支持溢出穿透，撤除状态后直接扣 HP", () => {
    const varsTemplate = {
      ...TEST_VARS_TEMPLATE_RAW,
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          hp: "number",
          shield: "number",
        },
      },
    };
    const charState = buildCharacterState({
      statuses: [
        {
          id: "arcane_shield",
          name: "奥术护盾",
          enabled: true,
          routes: [
            {
              source: "hp",
              mode: "intercept",
              direction: "decrease",
              target: "shield",
              threshold: "0",
              ratio: 1,
              priority: 1,
            },
          ],
        },
      ],
    });

    const stores = buildTruthStores({
      sysStructs: buildSysStructsRaw({ varsTemplate }),
      characters: { C0: charState },
    });
    const parsedSys = parseSys(stores.sys.saveData());
    const deps = varWriteDepsOf(parsedSys, new Set(["C0"]));
    writeVars(
      stores,
      [
        { path: "characters.C0.hp", op: "=", value: 100 },
        { path: "characters.C0.shield", op: "=", value: 50 },
      ],
      "generic",
      deps,
    );

    // 验证 collectStatusRoutes 产出标准 ValueRouteRule
    const routes = collectStatusRoutes(stores.characters.tree("C0"), "hp");
    assert.equal(routes.length, 1);
    assert.equal(routes[0]!.target, "shield");
    assert.equal(routes[0]!.threshold, 0);

    // 写入 HP -30：全额被 shield 吸收（50 -> 20），hp 保持 100
    writeVars(stores, [{ path: "characters.C0.hp", op: "-=", value: 30 }], "generic", deps);
    assert.equal((stores.characters.tree("C0")["shield"] as { value: unknown }).value, 20);
    assert.equal((stores.characters.tree("C0")["hp"] as { value: unknown }).value, 100);

    // 再写 HP -40：shield 扣完（20 -> 0），溢出 20 扣到 hp（100 -> 80）
    writeVars(stores, [{ path: "characters.C0.hp", op: "-=", value: 40 }], "generic", deps);
    assert.equal((stores.characters.tree("C0")["shield"] as { value: unknown }).value, 0);
    assert.equal((stores.characters.tree("C0")["hp"] as { value: unknown }).value, 80);

    // 移除护盾状态后，写入 HP -30 直接扣到 hp（80 -> 50）
    writeVars(stores, [{ path: "characters.C0.statuses", op: "=", value: [] }], "generic", deps);
    writeVars(stores, [{ path: "characters.C0.hp", op: "-=", value: 30 }], "generic", deps);
    assert.equal((stores.characters.tree("C0")["hp"] as { value: unknown }).value, 50);
  });

  it("modifiers 经 get_buffs 聚合：含减益、独立乘区 -100% 归零及 enabled: false 跳过", () => {
    const { tpl } = buildStatusTemplateRaw(true);
    const charDecl = tpl.character as ContainerDecl;
    const baseTree: Record<string, unknown> = {
      ...(normalizeInstance(
        {
          hp: 100,
          shield: 0,
          base_atk: 20,
          atk: 20,
          attachtags: [],
          removetags: [],
          has_tag: [],
          attachabilities: [],
          removeabilities: [],
          has_abilities: [],
        },
        charDecl,
        "",
      ) as Record<string, unknown>),
      statuses: [
        { id: "power", name: "力量强化", enabled: true, modifiers: ["ATK + 10"] },
        { id: "weakness", name: "虚弱", enabled: true, modifiers: ["ATK - 5"] },
        { id: "off", name: "关闭增益", enabled: false, modifiers: ["ATK + 100"] },
      ],
    };

    const plan = buildRootDerivedPlan(charDecl, baseTree as InstanceNode);
    const atkTarget = plan.find((t) => t.path === "atk")!;
    assert.ok(atkTarget !== undefined);

    // 20 + 10 - 5 = 25（enabled: false 跳过）
    assert.equal(evalDerivedTarget(atkTarget, charDecl, baseTree as InstanceNode), 25);

    // 叠加独立乘区归零（ATK - 100%）→ 结果 0
    const withZeroGroup: Record<string, unknown> = {
      ...baseTree,
      statuses: [
        ...(baseTree["statuses"] as Array<Record<string, unknown>>),
        { id: "disarm", name: "缴械归零", enabled: true, modifiers: ["ATK - 100% [zero_mult]"] },
      ],
    };
    assert.equal(evalDerivedTarget(atkTarget, charDecl, withZeroGroup as InstanceNode), 0);
  });

  it("evalStatusFormula 与 evalStatusSaveCheck 支持多根作用域与掷骰检定", () => {
    const scope = {
      selfNode: { stacks: 3 },
      ownerRoot: { con_mod: 2, hp: 50 },
      sourceRoot: { spell_dc: 15 },
      worldRoot: { time: { y: 1, m: 1, d: 1, h: 0, min: 20 }, hazard: 1 },
    };

    const dmg = evalStatusFormula("-(self.stacks * 2 + source.spell_dc / 5)", scope, fixedDice(4));
    assert.equal(dmg, -9);

    const rollFormula = evalStatusFormula("roll(20, 1) + owner.con_mod + world.hazard", scope, fixedDice(12));
    assert.equal(rollFormula, 15);

    const passed = evalStatusSaveCheck(
      { formula: "roll(20, 1) + owner.con_mod", dc: 14 },
      scope,
      fixedDice(12),
    );
    assert.deepEqual(passed, { passed: true, total: 14, dc: 14 });

    const failed = evalStatusSaveCheck(
      { formula: "roll(20) + owner.con_mod", dc: 15 },
      scope,
      fixedDice(12),
    );
    assert.deepEqual(failed, { passed: false, total: 14, dc: 15 });
  });

  it("调度纯派生：actionBlocked 跳过主动行动与前景选举，nextStatusDue 驱动 status_tick", () => {
    const simChars: Record<string, SimChar> = {
      C0: { timer: 10, group: 0, initiative: { value: 20, group: 0 }, location: { name: "loc_A" }, isPlayer: false, channel: null, actionBlocked: true, nextStatusEventAt: 8 },
      C1: { timer: 15, group: 0, initiative: { value: 10, group: 0 }, location: { name: "loc_A" }, isPlayer: false, channel: null, actionBlocked: false, nextStatusEventAt: 20 },
    };
    assert.deepEqual(nextDue(simChars), { due: 15, cids: ["C1"] });
    assert.equal(nextStatusDue(simChars), 8);

    const snapChars: Record<string, SchedulerCharacter> = {
      C0: {
        alive: true,
        location: { name: "loc_A" },
        isPlayer: false,
        channel: null,
        timer: 10,
        group: 0,
        initiative: { value: 20, group: 0 },
        acted: false,
        actionBlocked: true,
        nextStatusEventAt: 8,
      },
      C1: {
        alive: true,
        location: { name: "loc_A" },
        isPlayer: false,
        channel: null,
        timer: 15,
        group: 0,
        initiative: { value: 10, group: 0 },
        acted: false,
        actionBlocked: false,
        nextStatusEventAt: 20,
      },
    };
    const sel = selectFront(snapChars, 5);
    assert.equal(sel?.due, 15);
    assert.deepEqual(sel?.front, ["C1"]);

    const baseSnap: SchedulerSnapshot = {
      clock: 5,
      gmTrigger: false,
      gmTriggerBatch: null,
      lastStepKind: null,
      lastGmNarrativity: null,
      cycleCount: 0,
      gmIntervalCycles: 1,
      chars: snapChars,
      pendingInvitation: null,
    };

    const cmd = deriveNext(baseSnap);
    assert.equal(cmd.type, "status_tick");
    assert.equal(phaseOf(cmd), "await_status");
    if (cmd.type === "status_tick") {
      assert.equal(cmd.due, 8);
      assert.equal(cmd.setup.due, 8);
    }

    // 全部存活角色均被 actionBlocked，但存在 nextStatusEventAt → 仍走 status_tick
    const allBlockedSnap: SchedulerSnapshot = {
      ...baseSnap,
      chars: {
        C0: { ...snapChars["C0"]!, actionBlocked: true, nextStatusEventAt: 8 },
      },
    };
    assert.equal(deriveNext(allBlockedSnap).type, "status_tick");
  });

  it("effectiveTickModeOf / effectiveWakeSchedulerOf / nextStatusEventTimeOf：batch 模式与唤醒策略", () => {
    assert.equal(effectiveTickModeOf({ tick_mode: "auto", periodic_save: null }), "auto");
    assert.equal(effectiveTickModeOf({ tick_mode: "step", periodic_save: null }), "step");
    assert.equal(effectiveTickModeOf({ tick_mode: "batch", periodic_save: null }), "batch");
    assert.equal(
      effectiveTickModeOf({
        tick_mode: "auto",
        periodic_save: { formula: "roll(20)", dc: 10, interval_mode: "tick" },
      }),
      "step",
    );
    assert.equal(
      effectiveTickModeOf({
        tick_mode: "auto",
        periodic_save: { formula: "roll(20)", dc: 10, interval_mode: "turn" },
      }),
      "auto",
    );
    assert.equal(
      effectiveTickModeOf({
        tick_mode: "batch",
        periodic_save: { formula: "roll(20)", dc: 10, interval_mode: "tick" },
      }),
      "step",
    );
    assert.equal(
      effectiveTickModeOf({
        tick_mode: "batch",
        periodic_save: { formula: "roll(20)", dc: 10, interval_mode: "turn" },
      }),
      "batch",
    );

    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "auto", periodic_save: null, wake_scheduler: null }),
      true,
    );
    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "auto", periodic_save: null, wake_scheduler: false }),
      false,
    );
    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "step", periodic_save: null, wake_scheduler: null }),
      true,
    );
    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "step", periodic_save: null, wake_scheduler: false }),
      false,
    );
    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "batch", periodic_save: null, wake_scheduler: null }),
      false,
    );
    assert.equal(
      effectiveWakeSchedulerOf({ tick_mode: "batch", periodic_save: null, wake_scheduler: true }),
      true,
    );
    assert.equal(
      effectiveWakeSchedulerOf({
        tick_mode: "batch",
        periodic_save: { formula: "roll(20)", dc: 10, interval_mode: "tick" },
        wake_scheduler: null,
      }),
      true,
    );

    const worldRoot = buildWorldTree(0);
    // 缺省 tick_mode 为 auto，默认唤醒 next_tick_at
    const autoDefaultChar: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      statuses: [
        {
          id: "auto_default",
          name: "自动默认",
          duration_mode: "fixed_time",
          next_tick_at: 5,
          expires_at: 120,
        },
      ],
    };
    assert.equal(readCharacterStatuses(autoDefaultChar, worldRoot)[0]!.tick_mode, "auto");
    assert.equal(nextStatusEventTimeOf(autoDefaultChar, worldRoot), 5);

    // batch 默认忽略 next_tick_at，仅返回 expires_at
    const batchDefaultChar: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      statuses: [
        {
          id: "batch_default",
          name: "批量默认",
          duration_mode: "fixed_time",
          tick_mode: "batch",
          next_tick_at: 5,
          expires_at: 120,
        },
      ],
    };
    assert.equal(nextStatusEventTimeOf(batchDefaultChar, worldRoot), 120);

    // batch 显式 wake_scheduler: true 返回较早的 next_tick_at
    const batchWakeChar: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      statuses: [
        {
          id: "batch_wake",
          name: "批量唤醒",
          duration_mode: "fixed_time",
          tick_mode: "batch",
          wake_scheduler: true,
          next_tick_at: 5,
          expires_at: 120,
        },
      ],
    };
    assert.equal(nextStatusEventTimeOf(batchWakeChar, worldRoot), 5);

    // step 显式 wake_scheduler: false 忽略 next_tick_at，但仍返回 expires_at
    const stepSilentChar: Record<string, unknown> = {
      ...characterTreeOf(buildCharacterState()),
      statuses: [
        {
          id: "step_silent",
          name: "静默逐跳",
          duration_mode: "fixed_time",
          tick_mode: "step",
          wake_scheduler: false,
          next_tick_at: 5,
          expires_at: 90,
        },
      ],
    };
    assert.equal(nextStatusEventTimeOf(stepSilentChar, worldRoot), 90);
  });

  it("evalStatusFormula 支持 locals 局部绑定且不干扰常规作用域路径", () => {
    const scope = {
      selfNode: { stacks: 2 },
      ownerRoot: { con_mod: 3 },
      worldRoot: { time: { y: 1, m: 1, d: 1, h: 0, min: 0 } },
    };
    const total = evalStatusFormula(
      "ticks * self.stacks + elapsed + owner.con_mod",
      scope,
      fixedDice(1),
      { ticks: 480, elapsed: 480 },
    );
    // 480 * 2 + 480 + 3 = 1443
    assert.equal(total, 1443);
  });
});
