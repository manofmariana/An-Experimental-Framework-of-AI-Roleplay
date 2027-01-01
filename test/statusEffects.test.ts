/**
 * 抽象持续效果应用层集成测试（application 套件）：
 * - applyStatusEffect：immune_tags 免疫、apply_save（negate / half）、同 ID 叠层与刷新、delay_timer 延后；
 * - settleTimeStatuses（fixed_time）：周期点燃扣血（走护盾路由、致死触发死亡收口）、tick 期豁免提前解除、
 *   到期 resume_actor 唤醒恢复行动、到期 trigger_gm 触发 GM 裁决；
 * - settleTurnStatuses（fixed_turns）与 planActorDecision：角色自己行动结算、跳过本步新挂状态、
 *   add_separate 同 id 配额、邀请应答不结算、到期 trigger_gm 及 GM 裁决不再结算；
 * - indefinite 封锁与 actorProjection / planActorDecision 禁行拦截及解除恢复；
 * - statuses 内容侧 tags 可见性隔离（视觉者可见、致盲者不可见）；
 * - GameSession 全链路 status_tick、致死收口、resume_actor、trigger_gm 与 rollbackTo 精确回溯。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActionRuntime } from "../src/application/actionEffects.js";
import { planActorDecision } from "../src/application/actorEffects.js";
import { buildActorInjectionProjection } from "../src/application/actorProjection.js";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import {
  applyStatusEffect,
  settleTimeStatuses,
} from "../src/application/statusEffects.js";
import { evaluateTriggers } from "../src/application/triggerEffects.js";
import { parsePlaceholders } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import type { DicePort } from "../src/ports.js";
import { readActionScope, readActorAbilities } from "../src/truth/actionCatalog.js";
import type { ActionDefinition } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { bindCascade, cascadeAllRoots, varWriteDepsOf, writeVars } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { readCharacterStatuses } from "../src/vars/statusEffects.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import {
  TEST_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildAdjudication,
  buildDecision,
  buildLocationTagTruth,
  buildManifest,
  buildProjectionHost,
  buildPromptsStore,
  buildSysFile,
  buildSysStructsRaw,
  buildWorldTree,
  writeMapLocation,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-status-effects-");

const STATUS_TEMPLATE_RAW = {
  ...TEST_VARS_TEMPLATE_RAW,
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      hp: "number",
      shield: "number",
      con_mod: "number",
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
          ],
        },
      },
      attachabilities: "ability_list",
      removeabilities: "ability_list",
      has_abilities: {
        valueType: "ability_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }],
        },
      },
    },
  },
};

const PAUSE_EVERY_STEP = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

function fixedDice(value: number): DicePort {
  return () => value;
}

function makeActionRuntime(truth: TruthStores, cid: string): ActionRuntime {
  const parsed = parseSys(truth.sys.saveData());
  const scope = readActionScope(truth, cid, parsed);
  const abilities = readActorAbilities(truth, cid, parsed);
  return {
    definitions: scope.definitions,
    catalog: scope.publicCatalog,
    privateNames: scope.privateNames,
    deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
    abilities: { enabled: abilities.enabled, held: abilities.held },
  };
}

function makeSelfApplyStatusAction(id: string, status: Record<string, unknown>): ActionDefinition {
  return {
    id,
    name: id,
    description: `${id} 动作`,
    group: false,
    requires_target: false,
    consumes_action_slot: false,
    inputs: [],
    stages: [{ ops: [{ kind: "apply_status", target: "{actor}", status }] }],
    notice: `{actor} 触发了 ${id}`,
  } as unknown as ActionDefinition;
}

function makeStatusTruth(clock = 0): TruthStores {
  const sysFile = buildSysFile(
    buildSysStructsRaw({
      varsTemplate: STATUS_TEMPLATE_RAW,
    }),
  );
  const sys = new SysStore(sysFile);
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore({
    ...buildWorldTree(clock),
    status_defs: {
      ignite: {
        id: "ignite",
        name: "点燃",
        duration_mode: "fixed_time",
        tick_interval: 5,
        on_expire: "clear",
        periodic_effects: [{ path: "hp", op: "-=", expr: "15 * self.stacks" }],
      },
    },
  });

  const c0 = buildManifest({
    id: "C0",
    name: "主角",
    isPlayer: true,
    timer: 10,
    location: { name: "loc_A", level: 1 },
    vars: { hp: 100, shield: 0, con_mod: 2, attachtags: ["vis", "aud"] },
  });
  const c1 = buildManifest({
    id: "C1",
    name: "火灵",
    isPlayer: false,
    timer: 20,
    location: { name: "loc_A", level: 1 },
    vars: { hp: 100, shield: 0, con_mod: 3, attachtags: ["vis", "aud", "fire_immune"] },
  });

  const characters = CharactersStore.fromManifests(
    [c0, c1],
    world.clock,
    parsed.template.characterVars,
    parsed.template.character,
  );
  const truth: TruthStores = {
    sys,
    world,
    characters,
    loreStore: LoreStore.initFrom({}),
    events: new EventsStore([]),
    promptsStore: buildPromptsStore(),
    archive: new ArchiveStore([]),
  };
  characters.setVars("C0", { appearance: true });
  characters.setVars("C1", { appearance: true });
  const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
  bindCascade({ world, characters }, deps);
  cascadeAllRoots({ world, characters }, deps);
  return truth;
}

describe("statusEffects：应用层生命周期与会话内核集成", () => {
  it("applyStatusEffect：免疫拦截、apply_save(negate/half)、同 ID 叠层与刷新、delay_timer 延后", () => {
    const truth = makeStatusTruth(10);

    // 1. 免疫拦截：C1 持有 fire_immune
    const immuneRes = applyStatusEffect(
      truth,
      "C1",
      {
        id: "burn_1",
        name: "烈焰灼烧",
        immune_tags: ["fire_immune"],
        duration_mode: "fixed_time",
        durationMinutes: 20,
      },
      { rollDice: fixedDice(1), sourceCid: "C0" },
    );
    assert.deepEqual(immuneRes, { applied: false, reason: "immune", changes: [] });
    assert.equal((truth.characters.tree("C1")["statuses"] as unknown[]).length, 0);

    // 2. 施加豁免 negate：掷骰 15 + con_mod(2) = 17 >= DC 15 → 免疫施加
    const negateRes = applyStatusEffect(
      truth,
      "C0",
      {
        id: "charm",
        name: "魅惑",
        duration_mode: "fixed_turns",
        remaining_turns: 4,
        apply_save: { formula: "roll(20) + owner.con_mod", dc: 15, on_pass: "negate" },
      },
      { rollDice: fixedDice(15) },
    );
    assert.deepEqual(negateRes, { applied: false, reason: "saved", changes: [] });

    // 3. 施加豁免 half：掷骰 15 + 2 = 17 >= DC 15 → 时长与层数减半并生效
    const halfRes = applyStatusEffect(
      truth,
      "C0",
      {
        id: "chill",
        name: "寒霜迟滞",
        stacks: 4,
        duration_mode: "fixed_time",
        durationMinutes: 20,
        tick_interval: 5,
        apply_save: { formula: "roll(20) + owner.con_mod", dc: 15, on_pass: "half" },
      },
      { rollDice: fixedDice(15) },
    );
    assert.equal(halfRes.applied, true);
    assert.equal(halfRes.halfEffect, true);
    const chillEntry = readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!;
    assert.equal(chillEntry.stacks, 2);
    assert.equal(chillEntry.expires_at, 20); // 10 + floor(20/2)
    assert.equal(chillEntry.next_tick_at, 15);

    // 4. stackMode: stack 叠加层数，ignore 跳过，add_separate 独立附加
    const stackRes = applyStatusEffect(
      truth,
      "C0",
      {
        id: "chill",
        name: "寒霜迟滞",
        stacks: 2,
        duration_mode: "fixed_time",
        durationMinutes: 30,
        stackMode: "stack",
      },
      { rollDice: fixedDice(1) },
    );
    assert.equal(stackRes.applied, true);
    assert.equal(readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.stacks, 4);

    const ignoreRes = applyStatusEffect(
      truth,
      "C0",
      { id: "chill", name: "寒霜迟滞", stackMode: "ignore" },
      { rollDice: fixedDice(1) },
    );
    assert.equal(ignoreRes.applied, false);

    // 5. delay_timer 延后目标 timer（clock=10 + manifest.timer=10 → 初始 timer=20）
    assert.equal(truth.characters.get("C0").timer, 20);
    const delayRes = applyStatusEffect(
      truth,
      "C0",
      {
        id: "stagger",
        name: "趔趄失衡",
        duration_mode: "indefinite",
        delay_timer: 15,
      },
      { rollDice: fixedDice(5) },
    );
    assert.equal(delayRes.applied, true);
    assert.equal(truth.characters.get("C0").timer, 35);
  });

  it("settleTimeStatuses：点燃走护盾路由、致死触发死亡收口、周期豁免与到期 resume_actor / trigger_gm", () => {
    const truth = makeStatusTruth(0);
    const deps = varWriteDepsOf(parseSys(truth.sys.saveData()), new Set(truth.characters.cids()));

    // 给 C0 挂护盾与点燃（ref 模板）+ 晕厥（resume_actor）
    writeVars(truth, [{ path: "characters.C0.shield", op: "=", value: 20 }], "generic", deps);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "shield_buff",
        name: "火抗护盾",
        duration_mode: "fixed_time",
        durationMinutes: 30,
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
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        ref: "world.status_defs.ignite",
        stacks: 2, // 每次 tick 扣 30
        duration_mode: "fixed_time",
        durationMinutes: 15,
        tick_interval: 5,
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "stun",
        name: "震荡晕厥",
        block_action: true,
        duration_mode: "fixed_time",
        durationMinutes: 10,
        on_expire: "resume_actor",
      },
      { rollDice: fixedDice(1) },
    );

    // 给 C1 挂高伤倒计时炸弹，到期 trigger_gm
    applyStatusEffect(
      truth,
      "C1",
      {
        id: "bomb",
        name: "蓄力爆裂",
        duration_mode: "fixed_time",
        durationMinutes: 10,
        on_expire: "trigger_gm",
        periodic_effects: [
          { path: "hp", op: "-=", expr: "120" },
          { path: "alive", op: "=", expr: "owner.hp > 0" },
        ],
        tick_interval: 10,
      },
      { rollDice: fixedDice(1) },
    );

    // 时钟跳到 5：C0 点燃第一次 tick (-30)：护盾吸收 20 -> 0，HP 扣 10 -> 90
    truth.world.setClock(5);
    const s5 = settleTimeStatuses(truth, 5, fixedDice(1));
    assert.equal(s5.triggeredGm, false);
    assert.equal((truth.characters.tree("C0")["shield"] as { value: unknown }).value, 0);
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 90);

    // 时钟跳到 10：
    // - C0 点燃第二次 tick (-30) -> HP 60
    // - C0 stun 到期（resume_actor）-> stun 移除且 C0.timer 复位为 10（因为原本也是 10，设成比如 40 测试唤醒）
    // - C1 bomb 到期同时触发 tick (-120) -> C1.hp = -20 -> alive = false，triggeredGm = true
    truth.world.setClock(10);
    const s10 = settleTimeStatuses(truth, 10, fixedDice(1));
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 60);
    assert.equal(truth.characters.get("C0").timer, 10);
    assert.equal(s10.triggeredGm, true);
    assert.equal(truth.sys.saveData().gm_trigger, true);
    assert.equal(truth.characters.get("C1").alive, false);

    // 再测试周期豁免（interval_mode: "tick"）：掷骰通过即提前移除状态
    const t2 = makeStatusTruth(0);
    applyStatusEffect(
      t2,
      "C0",
      {
        id: "acid",
        name: "强酸腐蚀",
        duration_mode: "fixed_time",
        durationMinutes: 25,
        tick_interval: 5,
        periodic_effects: [{ path: "hp", op: "-=", expr: "10" }],
        periodic_save: { formula: "roll(20) + owner.con_mod", dc: 14, interval_mode: "tick" },
      },
      { rollDice: fixedDice(1) },
    );
    t2.world.setClock(5);
    settleTimeStatuses(t2, 5, fixedDice(12)); // 本次 tick 扣 10（100->90）后豁免 12+2=14>=14 通过移除
    assert.equal((t2.characters.tree("C0")["hp"] as { value: unknown }).value, 90);
    assert.equal((t2.characters.tree("C0")["statuses"] as unknown[]).length, 0);
    t2.world.setClock(10);
    settleTimeStatuses(t2, 10, fixedDice(1));
    assert.equal((t2.characters.tree("C0")["hp"] as { value: unknown }).value, 90);
  });

  it("settleTimeStatuses(batch)：长跨度单次合并、零欠账、expires_at 截断、periodic_save(tick) 回退 step 与 tick_interval: null", () => {
    // 1. 长跨度单次合并（clock 0 -> 480，超越 MAX_TICKS_PER_STATUS = 64）
    const truth = makeStatusTruth(0);
    const deps = varWriteDepsOf(parseSys(truth.sys.saveData()), new Set(truth.characters.cids()));
    writeVars(truth, [{ path: "characters.C0.hp", op: "=", value: 1000 }], "generic", deps);

    const applied = applyStatusEffect(
      truth,
      "C0",
      {
        id: "fatigue",
        name: "长途疲劳",
        duration_mode: "fixed_time",
        tick_interval: 1,
        tick_mode: "batch",
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "-=", expr: "ticks * 1 + elapsed * 0.5" }],
      },
      { rollDice: fixedDice(1) },
    );
    assert.equal(applied.applied, true);

    truth.world.setClock(480);
    const res480 = settleTimeStatuses(truth, 480, fixedDice(1));
    const hpWrites480 = res480.changes.filter((c) => c.path === "characters.C0.hp");
    assert.equal(hpWrites480.length, 1);
    // 1000 - (480 * 1 + 480 * 0.5) = 1000 - 720 = 280
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 280);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.next_tick_at,
      481,
    );

    // 零欠账：再推进 1 分钟仅结算 1 次（ticks = 1, elapsed = 1 -> 1.5）
    truth.world.setClock(481);
    const res481 = settleTimeStatuses(truth, 481, fixedDice(1));
    const hpWrites481 = res481.changes.filter((c) => c.path === "characters.C0.hp");
    assert.equal(hpWrites481.length, 1);
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 278.5);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.next_tick_at,
      482,
    );

    // 2. 受 expires_at 截断并触发 on_expire
    const tExpire = makeStatusTruth(0);
    const depsExpire = varWriteDepsOf(parseSys(tExpire.sys.saveData()), new Set(tExpire.characters.cids()));
    writeVars(tExpire, [{ path: "characters.C0.hp", op: "=", value: 500 }], "generic", depsExpire);
    applyStatusEffect(
      tExpire,
      "C0",
      {
        id: "timed_drain",
        name: "限时流失",
        duration_mode: "fixed_time",
        tick_interval: 1,
        tick_mode: "batch",
        next_tick_at: 1,
        expires_at: 120,
        on_expire: "trigger_gm",
        periodic_effects: [{ path: "hp", op: "-=", expr: "ticks" }],
      },
      { rollDice: fixedDice(1) },
    );
    tExpire.world.setClock(480);
    const expRes = settleTimeStatuses(tExpire, 480, fixedDice(1));
    assert.equal(expRes.triggeredGm, true);
    assert.equal(tExpire.sys.saveData().gm_trigger, true);
    assert.equal((tExpire.characters.tree("C0")["hp"] as { value: unknown }).value, 380);
    assert.equal((tExpire.characters.tree("C0")["statuses"] as unknown[]).length, 0);

    // 3. 含 periodic_save(interval_mode: "tick") 自动回退 step 逐 tick 执行豁免检定
    const tSave = makeStatusTruth(0);
    applyStatusEffect(
      tSave,
      "C0",
      {
        id: "batch_acid",
        name: "腐蚀",
        duration_mode: "fixed_time",
        tick_interval: 5,
        tick_mode: "batch",
        next_tick_at: 5,
        expires_at: 50,
        periodic_effects: [{ path: "hp", op: "-=", expr: "ticks * 10" }],
        periodic_save: { formula: "roll(20) + owner.con_mod", dc: 14, interval_mode: "tick" },
      },
      { rollDice: fixedDice(1) },
    );
    const rolls: number[] = [1, 1, 12]; // 第 3 次豁免 12+2=14>=14 通过并移除
    let rollIdx = 0;
    const seqDice: DicePort = () => rolls[rollIdx++] ?? 1;
    tSave.world.setClock(25);
    const saveRes = settleTimeStatuses(tSave, 25, seqDice);
    assert.equal(rollIdx, 3);
    // 草稿层合并净变更：逐 tick 执行 3 次豁免后，hp 仅产 1 条净 VarChange（100 -> 70）
    assert.equal(saveRes.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal((tSave.characters.tree("C0")["hp"] as { value: unknown }).value, 70);
    assert.equal((tSave.characters.tree("C0")["statuses"] as unknown[]).length, 0);

    // 4. batch + tick_interval: null 仅结算 1 次（ticks=1, elapsed=0）并置 next_tick_at = null
    const tNull = makeStatusTruth(0);
    applyStatusEffect(
      tNull,
      "C0",
      {
        id: "once_batch",
        name: "单次结算",
        duration_mode: "fixed_time",
        tick_interval: null,
        tick_mode: "batch",
        next_tick_at: 5,
        expires_at: 100,
        periodic_effects: [{ path: "hp", op: "-=", expr: "ticks * 7 + elapsed * 100" }],
      },
      { rollDice: fixedDice(1) },
    );
    tNull.world.setClock(20);
    const nullRes = settleTimeStatuses(tNull, 20, fixedDice(1));
    assert.equal(nullRes.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal((tNull.characters.tree("C0")["hp"] as { value: unknown }).value, 93);
    assert.equal(
      readCharacterStatuses(tNull.characters.tree("C0"), tNull.world.world)[0]!.next_tick_at,
      null,
    );
    // 后续推进不再重复触发
    tNull.world.setClock(50);
    const nullRes2 = settleTimeStatuses(tNull, 50, fixedDice(1));
    assert.equal(nullRes2.changes.filter((c) => c.path === "characters.C0.hp").length, 0);
    assert.equal((tNull.characters.tree("C0")["hp"] as { value: unknown }).value, 93);
  });

  it("settleTurnStatuses 与 planActorDecision：GM 裁决不再结算 fixed_turns，角色自己行动每次结算并到期清除", () => {
    const truth = makeStatusTruth(0);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "poison",
        name: "剧毒",
        duration_mode: "fixed_turns",
        remaining_turns: 2,
        on_expire: "clear",
        periodic_effects: [{ path: "hp", op: "-=", expr: "12" }],
      },
      { rollDice: fixedDice(1) },
    );

    // GM 裁决不再结算 fixed_turns（HP 与 remaining_turns 保持不变）
    let seq = 1;
    planGmAdjudication(truth, {
      seq: 1,
      pkg: buildAdjudication({ roundCids: ["C0"], durations: [{ cid: "C0", span: { min: 10 } }] }) as unknown as Parameters<typeof planGmAdjudication>[1]["pkg"],
      roundCids: ["C0"],
      allocateEventId: () => `e${++seq}`,
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 100);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.remaining_turns,
      2,
    );

    // 第一次自己行动（invitation === undefined）：扣血至 88，remaining_turns 减为 1
    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 88);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.remaining_turns,
      1,
    );

    // 第二次自己行动：扣血至 76，remaining_turns 归零到期清除
    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 76);
    assert.equal((truth.characters.tree("C0")["statuses"] as unknown[]).length, 0);
  });

  it("planActorDecision：他人行动不影响自己的 fixed_turns 状态", () => {
    const truth = makeStatusTruth(0);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "bleed",
        name: "流血",
        duration_mode: "fixed_turns",
        remaining_turns: 2,
        on_expire: "clear",
        periodic_effects: [{ path: "hp", op: "-=", expr: "10" }],
      },
      { rollDice: fixedDice(1) },
    );

    planActorDecision(truth, {
      cid: "C1",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 100);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.remaining_turns,
      2,
    );
  });

  it("planActorDecision：行动中新挂的 fixed_turns 状态不当步结算，下次自己行动才倒数并移除", () => {
    const truth = makeStatusTruth(0);
    const parsed = parseSys(truth.sys.saveData());
    const deps = varWriteDepsOf(parsed, new Set(truth.characters.cids()));
    writeVars(
      { world: truth.world, characters: truth.characters },
      [
        {
          path: "characters.C0.actions",
          op: "=",
          value: [
            buildActionElement(
              makeSelfApplyStatusAction("self_hex", {
                id: "new_hex",
                name: "新挂厄运",
                duration_mode: "fixed_turns",
                remaining_turns: 1,
                on_expire: "clear",
                periodic_effects: [{ path: "hp", op: "-=", expr: "15" }],
              }),
            ),
          ],
        },
      ],
      "program",
      deps,
    );

    // 本步行动中给自己挂上 remaining_turns=1 的新状态：本步结束后不扣血不倒数
    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision({
        markers: [{ type: "action", action: "self_hex", targetIds: [] }],
      }) as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      actionRuntime: makeActionRuntime(truth, "C0"),
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 100);
    const afterFirst = readCharacterStatuses(truth.characters.tree("C0"), truth.world.world);
    assert.equal(afterFirst.length, 1);
    assert.equal(afterFirst[0]!.id, "new_hex");
    assert.equal(afterFirst[0]!.remaining_turns, 1);

    // 下一次自己行动结束：扣血至 85 并到期清除
    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 85);
    assert.equal((truth.characters.tree("C0")["statuses"] as unknown[]).length, 0);
  });

  it("planActorDecision：add_separate 同 id 边界只结算行动前已有条目", () => {
    const truth = makeStatusTruth(0);
    const parsed = parseSys(truth.sys.saveData());
    const deps = varWriteDepsOf(parsed, new Set(truth.characters.cids()));
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "stack_x",
        name: "叠层诅咒",
        duration_mode: "fixed_turns",
        remaining_turns: 2,
        on_expire: "clear",
        periodic_effects: [{ path: "hp", op: "-=", expr: "7" }],
        stackMode: "add_separate",
      },
      { rollDice: fixedDice(1) },
    );
    writeVars(
      { world: truth.world, characters: truth.characters },
      [
        {
          path: "characters.C0.actions",
          op: "=",
          value: [
            buildActionElement(
              makeSelfApplyStatusAction("dup_stack", {
                id: "stack_x",
                name: "叠层诅咒",
                duration_mode: "fixed_turns",
                remaining_turns: 2,
                on_expire: "clear",
                periodic_effects: [{ path: "hp", op: "-=", expr: "7" }],
                stackMode: "add_separate",
              }),
            ),
          ],
        },
      ],
      "program",
      deps,
    );
    const runtime = makeActionRuntime(truth, "C0");

    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision({
        markers: [{ type: "action", action: "dup_stack", targetIds: [] }],
      }) as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      actionRuntime: runtime,
      rollDice: fixedDice(1),
    });
    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 93);
    const list = readCharacterStatuses(truth.characters.tree("C0"), truth.world.world);
    assert.equal(list.length, 2);
    assert.deepEqual(
      list.map((s) => s.remaining_turns),
      [1, 2],
    );
  });

  it("planActorDecision：应答邀请（contact / wake）时不结算 fixed_turns 状态", () => {
    const truth = makeStatusTruth(0);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "burn_turn",
        name: "回合灼烧",
        duration_mode: "fixed_turns",
        remaining_turns: 2,
        on_expire: "clear",
        periodic_effects: [{ path: "hp", op: "-=", expr: "10" }],
      },
      { rollDice: fixedDice(1) },
    );

    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      invitation: { kind: "contact", contactSeq: 1, inviter: "C1", tool: "通讯器", preInviteTimer: 10 },
      rollDice: fixedDice(1),
    });
    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      invitation: { kind: "wake", contactSeq: 2, inviter: "C1", tool: "", preInviteTimer: 10 },
      rollDice: fixedDice(1),
    });

    assert.equal((truth.characters.tree("C0")["hp"] as { value: unknown }).value, 100);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.remaining_turns,
      2,
    );
  });

  it("planActorDecision：fixed_turns 到期 on_expire=trigger_gm 置位 gm_trigger 与立即触发批", () => {
    const truth = makeStatusTruth(0);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "doom_mark",
        name: "裁决印记",
        duration_mode: "fixed_turns",
        remaining_turns: 1,
        on_expire: "trigger_gm",
      },
      { rollDice: fixedDice(1) },
    );

    planActorDecision(truth, {
      cid: "C0",
      pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
      rollDice: fixedDice(1),
    });

    assert.equal((truth.characters.tree("C0")["statuses"] as unknown[]).length, 0);
    assert.equal(truth.sys.counters.gm_trigger, true);
    assert.equal(truth.sys.counters.gm_trigger_batch, Number.MIN_SAFE_INTEGER);
    assert.equal(truth.characters.get("C0").workingset.length, 1);
  });

  it("indefinite 封锁与内容侧可见性：禁行抛错、actorProjection 标记封锁，vis TAG 隔离状态条目", () => {
    const truth = makeStatusTruth(0);
    const parsed = parseSys(truth.sys.saveData());

    // 挂永久冰封 + 带视觉可见标签的显形燃烧状态
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "frozen",
        name: "永久冰封",
        duration_mode: "indefinite",
        block_action: true,
        tags: [{ name: "vis", level: 1 }],
      },
      { rollDice: fixedDice(1) },
    );

    const viewBlocked = buildActorInjectionProjection(truth, parsed, "C0");
    assert.equal(viewBlocked.actionBlocked, true);
    assert.equal(viewBlocked.contact.available, false);
    assert.equal(viewBlocked.channel.canLeave, false);

    assert.throws(
      () =>
        planActorDecision(truth, {
          cid: "C0",
          pkg: buildDecision() as unknown as Parameters<typeof planActorDecision>[1]["pkg"],
          rollDice: fixedDice(1),
          abilitiesView: viewBlocked.abilities,
        }),
      /行动封锁/,
    );

    // 验证内容侧 tags：持 vis 的 C1 可经占位符渲染看见 C0 的 frozen 状态名称，被致盲后不可见
    const catalog = parsePlaceholders({
      c0_statuses: {
        description: "状态名称列表",
        segments: [
          {
            kind: "entry",
            pass: { template: "{characters[*].statuses[*].name}" },
          },
        ],
      },
    });
    const promptTpl = {
      id: "character" as const,
      modules: [{ key: "status", role: "user" as const, content: "{{c0_statuses}}" }],
    };

    const renderedByC1 = renderPrompt(promptTpl, catalog, buildProjectionHost({ kind: "character", cid: "C1" }, truth));
    assert.match(renderedByC1.map((m) => m.content).join("\n"), /永久冰封/);

    // 致盲 C1（移除 vis）
    applyStatusEffect(
      truth,
      "C1",
      {
        id: "blind",
        name: "致盲",
        duration_mode: "indefinite",
        removetags: ["vis"],
      },
      { rollDice: fixedDice(1) },
    );
    assert.equal(truth.characters.tagNames("C1").includes("vis"), false);
    const renderedByBlindC1 = renderPrompt(
      promptTpl,
      catalog,
      buildProjectionHost({ kind: "character", cid: "C1" }, truth),
    );
    assert.doesNotMatch(renderedByBlindC1.map((m) => m.content).join("\n"), /永久冰封/);

    // 外部解除 C0 冰封 → actionBlocked 恢复 false，可正常决策
    const deps = varWriteDepsOf(parsed, new Set(truth.characters.cids()));
    writeVars(truth, [{ path: "characters.C0.statuses", op: "=", value: [] }], "generic", deps);
    const viewUnblocked = buildActorInjectionProjection(truth, parsed, "C0");
    assert.equal(viewUnblocked.actionBlocked, false);
    assert.equal(viewUnblocked.contact.available, true);
  });

  it("GameSession 全链路：status_tick 周期扣血致死、resume_actor 唤醒与 rollbackTo 100% 可逆", async () => {
    const worldId = `w-status-sess-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          isPlayer: true,
          timer: 40,
          vars: { hp: 100, shield: 0, con_mod: 0, attachtags: ["vis", "aud"] },
          statuses: [
            {
              id: "stun_init",
              name: "开局晕眩",
              block_action: true,
              duration_mode: "fixed_time",
              expires_at: 10,
              on_expire: "resume_actor",
            },
          ],
        },
        {
          id: "C1",
          name: "燃烧魔像",
          isPlayer: false,
          timer: 20,
          vars: { hp: 100, shield: 0, con_mod: 0, attachtags: ["vis", "aud"] },
          statuses: [
            {
              id: "burn_fatal",
              name: "致命烈焰",
              duration_mode: "fixed_time",
              tick_interval: 5,
              next_tick_at: 5,
              expires_at: 10,
              on_expire: "trigger_gm",
              periodic_effects: [
                { path: "hp", op: "-=", expr: "60" },
                { path: "alive", op: "=", expr: "owner.hp > 0" },
              ],
            },
          ],
        },
      ],
      { varsTemplate: STATUS_TEMPLATE_RAW },
    );

    const gmReply = buildAdjudication({
      durations: [{ cid: "C0", span: { min: 15 } }],
      narrativity: "skip",
    });
    const session = h.makeSession(`run-status-1-${process.pid}`, worldId, {
      dice: [12, 8, 10, 10, 10],
      gm: [gmReply],
    });
    session.setPauseOptions(PAUSE_EVERY_STEP);

    // seq=0 时派生应先调度 status_tick（due=5 < C1.timer=20），暂停在 await_status
    assert.equal(session.pipelineInfo.phase, "await_status");
    assert.equal(h.charState(session, "C0").timer, 40);

    // 步进 1：t=5 灼烧扣血 100 -> 40（PAUSE_EVERY_STEP 停在下一步）
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.seq, 1);
    assert.equal(h.worldVars(session)["time"] && (session.snapshot().world["time"] as Record<string, { value: number }>)["clock"]!.value, 5);
    assert.equal((session.getState().characters["C1"]!["hp"] as { value: unknown }).value, 40);

    // 步进 2：t=10 C0 晕厥到期唤醒（C0.timer -> 10）且 C1 灼烧致死（40 - 60 = -20 -> alive: false）并 trigger_gm
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.seq, 2);
    assert.equal(h.charState(session, "C0").timer, 10);
    assert.equal(h.charState(session, "C0").statuses.length, 0);
    assert.equal(h.charState(session, "C1").alive, false);
    assert.equal(session.snapshot().sys.gm_trigger, true);
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 步进 3：已被唤醒的玩家输入行动（恢复主动调度）
    await session.handlePlayerInput("查看四周状况");
    assert.equal(session.pipelineInfo.seq, 3);
    assert.equal(session.pipelineInfo.phase, "await_gm");

    // 步进 4：GM 裁决执行并复位 gm_trigger
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.seq, 4);
    assert.equal(session.snapshot().sys.gm_trigger, false);

    // 验证 rollbackTo(1) 精确还原第 2~4 步（clock=5, C1 存活 40 血, C0 恢复 stun_init 且 timer=40, gm_trigger=false）
    session.rollbackTo(1);
    assert.equal(session.pipelineInfo.seq, 1);
    assert.equal(session.pipelineInfo.phase, "await_status");
    assert.equal((session.snapshot().world["time"] as Record<string, { value: number }>)["clock"]!.value, 5);
    assert.equal(h.charState(session, "C1").alive, true);
    assert.equal((session.getState().characters["C1"]!["hp"] as { value: unknown }).value, 40);
    assert.equal(h.charState(session, "C0").timer, 40);
    assert.equal(h.charState(session, "C0").statuses.length, 1);
    assert.equal(session.snapshot().sys.gm_trigger, false);
  });
});

describe("statusEffects：多级位置 TAG 参与 immune_tags 免疫校验", () => {
  it("immune_tags 命中当前多级位置名：校内免疫，离开对应层级后同一状态可正常施加", () => {
    const dice: DicePort = () => 1;
    const truth = buildLocationTagTruth();
    const campusSpec = {
      id: "campus_curse",
      name: "校园诅咒",
      duration_mode: "fixed_time" as const,
      durationMinutes: 10,
      immune_tags: ["王立高等学校"],
    };
    // 大图书馆：持王立高等学校 → 免疫
    assert.deepEqual(applyStatusEffect(truth, "C0", campusSpec, { rollDice: dice }), {
      applied: false,
      reason: "immune",
      changes: [],
    });
    assert.equal((truth.characters.tree("C0")["statuses"] as unknown[]).length, 0);
    // 奥术高地：仍在校园内 → 仍免疫
    writeMapLocation(truth, "C0", { mapId: "royal_academy", x: 450, y: 150, name: "奥术学院楼" });
    assert.equal(applyStatusEffect(truth, "C0", campusSpec, { rollDice: dice }).reason, "immune");
    // 回到市政区：不再持王立高等学校 → 施加成功
    writeMapLocation(truth, "C0", { mapId: "anduria_city", x: 600, y: 250, name: "市政厅" });
    const applied = applyStatusEffect(truth, "C0", campusSpec, { rollDice: dice });
    assert.equal(applied.applied, true);
    assert.equal(applied.reason, undefined);
    assert.equal((truth.characters.tree("C0")["statuses"] as unknown[]).length, 1);

    // 子区域免疫：离开学府核心区后失效（仍在校内也不再生效）
    const coreTruth = buildLocationTagTruth();
    const coreSpec = { ...campusSpec, id: "core_curse", immune_tags: ["学府核心区"] };
    assert.equal(applyStatusEffect(coreTruth, "C0", coreSpec, { rollDice: dice }).reason, "immune");
    writeMapLocation(coreTruth, "C0", { mapId: "royal_academy", x: 450, y: 150, name: "奥术学院楼" });
    assert.equal(applyStatusEffect(coreTruth, "C0", coreSpec, { rollDice: dice }).applied, true);
  });
});

function makeStarfallTruth(clock = 0, extraTriggers: unknown[] = []): TruthStores {
  const starfallTemplateRaw = {
    ...TEST_VARS_TEMPLATE_RAW,
    character: {
      children: {
        ...TEST_VARS_TEMPLATE_RAW.character.children,
        life: {
          children: {
            current: "number",
            max: "number",
          },
        },
        shield: {
          children: {
            current: "number",
          },
        },
        magic: {
          children: {
            load: "number",
            max_load: "number",
          },
        },
        load_ratio: {
          valueType: "number",
          formula: {
            binds: {
              load: "magic.load",
              max_load: "magic.max_load",
            },
            expr: "load / max_load",
          },
        },
        hp: "number",
        alive_note: "string",
        attachtags: "tag_object_list",
        removetags: "tag_object_list",
        has_tag: {
          valueType: "tag_object_list",
          formula: {
            op: "union",
            terms: [{ attach: [] as string[] }],
          },
        },
      },
    },
  };

  const sysFile = buildSysFile(
    buildSysStructsRaw({
      varsTemplate: starfallTemplateRaw,
      triggers: [
        {
          id: "sf_overload_clear",
          name: "超负荷解除",
          enabled: true,
          bindings: [{ var: "c", source: "characters[*]" }],
          branches: [{ conditions: ["c.load_ratio <= 1.0"] }],
          effects: [
            { type: "remove_status", target: "c", status_id: "starfall_load_overload" },
          ],
        },
        {
          id: "sf_decay_clear",
          name: "负荷归零解除衰减",
          enabled: true,
          bindings: [{ var: "c", source: "characters[*]" }],
          branches: [{ conditions: ["c.magic.load <= 0"] }],
          effects: [
            { type: "remove_status", target: "c", status_id: "starfall_load_decay" },
          ],
        },
        ...extraTriggers,
      ],
    }),
  );
  const sys = new SysStore(sysFile);
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore(buildWorldTree(clock));
  const c0 = buildManifest({
    id: "C0",
    name: "星坠术士",
    isPlayer: true,
    timer: 0,
    location: { name: "loc_A", level: 1 },
    vars: {
      life: { current: 100, max: 100 },
      shield: { current: 20 },
      magic: { load: 106, max_load: 100 },
      load_ratio: 1.06,
      hp: 1000,
      alive_note: "ok",
      attachtags: [],
    },
  });
  const characters = CharactersStore.fromManifests(
    [c0],
    world.clock,
    parsed.template.characterVars,
    parsed.template.character,
  );
  const truth: TruthStores = {
    sys,
    world,
    characters,
    loreStore: LoreStore.initFrom({}),
    events: new EventsStore([]),
    promptsStore: buildPromptsStore(),
    archive: new ArchiveStore([]),
  };
  characters.setVars("C0", { appearance: true });
  const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
  bindCascade({ world, characters }, deps);
  cascadeAllRoots({ world, characters }, deps);
  return truth;
}

function revertNetChanges(truth: TruthStores, changes: readonly import("../src/truth/varChanges.js").VarChange[]): void {
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    const change = changes[i]!;
    if (change.path.startsWith("world.")) truth.world.revertChange(change);
    else if (change.path.startsWith("sys.")) truth.sys.revertChange(change);
    else if (change.path.startsWith("characters.")) truth.characters.revertChange(change);
    else throw new Error(`未知回溯路径: ${change.path}`);
  }
}

describe("statusEffects：草稿时间轴、自动耦合判定与净 VarChange 合并", () => {
  it("Starfall 强耦合场景（默认 auto）：负荷衰减 + 超负荷反噬 + 护盾拦截 + 触发器联动 + 净 diff 可逆", () => {
    const truth = makeStarfallTruth(0);
    const initialWorld = structuredClone(truth.world.saveData());
    const initialSys = structuredClone(truth.sys.saveData());
    const initialChars = structuredClone(truth.characters.saveData().characters);

    // 先挂载负荷衰减（index 0），再挂载超负荷反噬（index 1），均省略 tick_mode（默认 auto）
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "starfall_load_decay",
        name: "负荷衰减",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "magic.load", op: "-=", expr: "min(3.6, owner.magic.load)" }],
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "starfall_load_overload",
        name: "超负荷反噬",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        active_when: "owner.load_ratio > 1",
        periodic_effects: [{ path: "life.current", op: "-=", expr: "5" }],
        routes: [
          {
            source: "life.current",
            mode: "intercept",
            direction: "decrease",
            target: "shield.current",
            threshold: "0",
            ratio: 1,
            priority: 1,
          },
        ],
      },
      { rollDice: fixedDice(1) },
    );

    // 触发器已注册，初始 T=0 时负荷 106（ratio=1.06）不触发解除
    evaluateTriggers(truth, { rollDice: fixedDice(1) });
    const preWorld = structuredClone(truth.world.saveData());
    const preSys = structuredClone(truth.sys.saveData());
    const preChars = structuredClone(truth.characters.saveData().characters);

    // 一次推进 T=0 -> T=480：
    // T=1: load 106->102.4 (ratio=1.024>1)，overload 扣 5 走护盾 20->15
    // T=2: load 102.4->98.8 (ratio=0.988<=1)，overload 失效并在时刻末被触发器移除
    // T=30: load 衰减归零，decay 被触发器移除并提前退出循环
    const res = settleTimeStatuses(truth, 480, fixedDice(1));
    assert.equal(res.triggeredGm, false);
    const c0 = truth.characters.tree("C0");
    const life = c0["life"] as unknown as { current: { value: number } };
    const shield = c0["shield"] as unknown as { current: { value: number } };
    const magic = c0["magic"] as unknown as { load: { value: number } };
    const loadRatio = c0["load_ratio"] as unknown as { value: number };
    assert.equal(truth.characters.get("C0").alive, true);
    assert.equal(life.current.value, 100);
    assert.equal(shield.current.value, 15);
    assert.equal(magic.load.value, 0);
    assert.equal(loadRatio.value, 0);
    assert.equal((c0["statuses"] as unknown[]).length, 0);

    // 每个变化路径仅 1 条净 VarChange
    const counts = new Map<string, number>();
    for (const ch of res.changes) {
      counts.set(ch.path, (counts.get(ch.path) ?? 0) + 1);
    }
    assert.equal(counts.get("characters.C0.shield.current"), 1);
    assert.equal(counts.get("characters.C0.magic.load"), 1);
    assert.equal(counts.get("characters.C0.load_ratio"), 1);
    assert.equal(counts.get("characters.C0.statuses"), 1);
    assert.equal(counts.get("world.time.clock"), undefined);

    // 逆序回溯可精确恢复到 settleTimeStatuses 之前的快照
    revertNetChanges(truth, res.changes);
    assert.deepEqual(truth.world.saveData(), preWorld);
    assert.deepEqual(truth.sys.saveData(), preSys);
    assert.deepEqual(truth.characters.saveData().characters, preChars);
    // 确认初始基线对象未被篡改
    assert.equal(
      (initialChars["C0"]!["shield"] as unknown as { current: { value: number } }).current.value,
      20,
    );
    assert.equal(initialWorld["time"] !== undefined, true);
    assert.equal(initialSys.gm_trigger, false);
  });

  it("无耦合纯单调状态（默认 auto）自动走 O(1) batch 快进、单次净 VarChange 且零欠账", () => {
    const truth = makeStatusTruth(0);
    const deps = varWriteDepsOf(parseSys(truth.sys.saveData()), new Set(truth.characters.cids()));
    writeVars(truth, [{ path: "characters.C0.hp", op: "=", value: 1000 }], "generic", deps);
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "auto_bleed",
        name: "稳定流血",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        // 省略 tick_mode（默认 auto），无耦合纯常数 -=
        periodic_effects: [{ path: "hp", op: "-=", expr: "1.5" }],
      },
      { rollDice: fixedDice(1) },
    );

    const res480 = settleTimeStatuses(truth, 480, fixedDice(1), {
      evaluateTriggers: () => ({ changes: [], uiEvents: [], triggerGm: false }),
    });
    assert.equal(res480.triggeredGm, false);
    assert.equal(res480.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal((truth.characters.tree("C0")["hp"] as { value: number }).value, 280);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.next_tick_at,
      481,
    );

    // 零欠账：再推进 1 分钟仅扣 1 次
    const res481 = settleTimeStatuses(truth, 481, fixedDice(1), {
      evaluateTriggers: () => ({ changes: [], uiEvents: [], triggerGm: false }),
    });
    assert.equal(res481.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal((truth.characters.tree("C0")["hp"] as { value: number }).value, 278.5);
  });

  it("含骰子 / op='=' 无 ticks/elapsed / 复合递推的 auto 状态自动切入 step 草稿时间轴", () => {
    // 1. 含骰子：每次掷骰依次为 2, 4, 6 -> 总扣 12（而不是单次骰子 * 3）
    const tDice = makeStatusTruth(0);
    const diceSeq = [2, 4, 6];
    let dIdx = 0;
    applyStatusEffect(
      tDice,
      "C0",
      {
        id: "auto_dice_dot",
        name: "波动灼烧",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "-=", expr: "roll(6)" }],
      },
      { rollDice: fixedDice(1) },
    );
    const rDice = settleTimeStatuses(tDice, 3, () => diceSeq[dIdx++] ?? 1);
    assert.equal(dIdx, 3);
    assert.equal((tDice.characters.tree("C0")["hp"] as { value: number }).value, 88);
    assert.equal(rDice.changes.filter((c) => c.path === "characters.C0.hp").length, 1);

    // 2. 复合递推：hp += hp * 0.1（100 -> 110 -> 121）
    const tRec = makeStatusTruth(0);
    applyStatusEffect(
      tRec,
      "C0",
      {
        id: "auto_compound",
        name: "复利再生",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "+=", expr: "owner.hp * 0.1" }],
      },
      { rollDice: fixedDice(1) },
    );
    const rRec = settleTimeStatuses(tRec, 2, fixedDice(1));
    assert.equal((tRec.characters.tree("C0")["hp"] as { value: number }).value, 121);
    assert.equal(rRec.changes.filter((c) => c.path === "characters.C0.hp").length, 1);

    // 3. op='=' 无 ticks/elapsed：owner.hp - 10（3 次：100 -> 90 -> 80 -> 70）
    const tAssign = makeStatusTruth(0);
    applyStatusEffect(
      tAssign,
      "C0",
      {
        id: "auto_assign",
        name: "定额赋值",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "=", expr: "owner.hp - 10" }],
      },
      { rollDice: fixedDice(1) },
    );
    const rAssign = settleTimeStatuses(tAssign, 3, fixedDice(1));
    assert.equal((tAssign.characters.tree("C0")["hp"] as { value: number }).value, 70);
    assert.equal(rAssign.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
  });

  it("中途 trigger_gm 立即停顿且不吞掉后续 tick，并对同键 ui_event 去重保留最后一条", () => {
    // A. on_expire: "trigger_gm" 在 T=5 停止，同角色另一 step 状态保留 next_tick_at = 6
    const tExpireGm = makeStatusTruth(0);
    applyStatusEffect(
      tExpireGm,
      "C0",
      {
        id: "gm_alarm",
        name: "五分钟警报",
        duration_mode: "fixed_time",
        expires_at: 5,
        on_expire: "trigger_gm",
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      tExpireGm,
      "C0",
      {
        id: "step_bleed",
        name: "逐跳失血",
        duration_mode: "fixed_time",
        tick_mode: "step",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "-=", expr: "2" }],
      },
      { rollDice: fixedDice(1) },
    );
    const resGm = settleTimeStatuses(tExpireGm, 480, fixedDice(1));
    assert.equal(resGm.triggeredGm, true);
    assert.equal(tExpireGm.sys.saveData().gm_trigger, true);
    // 只执行了 T=1..5 共 5 次（100 -> 90）
    assert.equal((tExpireGm.characters.tree("C0")["hp"] as { value: number }).value, 90);
    const remaining = readCharacterStatuses(tExpireGm.characters.tree("C0"), tExpireGm.world.world);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.id, "step_bleed");
    assert.equal(remaining[0]!.next_tick_at, 6);

    // B. 触发器回调在中途返回 triggerGm 与重复 ui_event（去重保留最后一条）
    const tTrigGm = makeStatusTruth(0);
    applyStatusEffect(
      tTrigGm,
      "C0",
      {
        id: "step_dot",
        name: "持续扣血",
        duration_mode: "fixed_time",
        tick_mode: "step",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "-=", expr: "1" }],
      },
      { rollDice: fixedDice(1) },
    );
    let callCount = 0;
    const resTrig = settleTimeStatuses(tTrigGm, 480, fixedDice(1), {
      evaluateTriggers: () => {
        callCount += 1;
        return {
          changes: [],
          triggerGm: callCount === 4,
          uiEvents: [
            {
              event: "tick_pulse",
              payload: { step: callCount },
              triggerId: "custom_trig",
              bindingKey: "C0",
            },
          ],
        };
      },
    });
    assert.equal(callCount, 4);
    assert.equal(resTrig.triggeredGm, true);
    assert.equal((tTrigGm.characters.tree("C0")["hp"] as { value: number }).value, 96);
    assert.equal(
      readCharacterStatuses(tTrigGm.characters.tree("C0"), tTrigGm.world.world)[0]!.next_tick_at,
      5,
    );
    assert.equal(resTrig.uiEvents.length, 1);
    assert.deepEqual(resTrig.uiEvents[0], {
      event: "tick_pulse",
      payload: { step: 4 },
      triggerId: "custom_trig",
      bindingKey: "C0",
    });
  });

  it("非周期触发器写被读变量不误判：默认 auto 仍走 O(1) batch（evaluator 零调用）", () => {
    const templateRaw = {
      ...TEST_VARS_TEMPLATE_RAW,
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          regen_rate: "number",
          life: { children: { current: "number", max: "number" } },
        },
      },
    };
    const sysFile = buildSysFile(
      buildSysStructsRaw({
        varsTemplate: templateRaw,
        triggers: [
          {
            id: "non_periodic_regen_boost",
            name: "非周期提升恢复率",
            enabled: true,
            bindings: [{ var: "c", source: "characters[*]" }],
            branches: [{ conditions: ["c.level.current > 5"] }],
            effects: [{ type: "set_var", path: "characters.C0.regen_rate", value: 2 }],
          },
        ],
      }),
    );
    const sys = new SysStore(sysFile);
    const parsed = parseSys(sys.saveData());
    const world = new WorldStore(buildWorldTree(0));
    const c0 = buildManifest({
      id: "C0",
      name: "主角",
      isPlayer: true,
      timer: 0,
      location: { name: "loc_A", level: 1 },
      vars: {
        regen_rate: 1,
        life: { current: 100, max: 1000 },
      },
    });
    const characters = CharactersStore.fromManifests(
      [c0],
      world.clock,
      parsed.template.characterVars,
      parsed.template.character,
    );
    const truth: TruthStores = {
      sys,
      world,
      characters,
      loreStore: LoreStore.initFrom({}),
      events: new EventsStore([]),
      promptsStore: buildPromptsStore(),
      archive: new ArchiveStore([]),
    };
    const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
    bindCascade({ world, characters }, deps);
    cascadeAllRoots({ world, characters }, deps);

    applyStatusEffect(
      truth,
      "C0",
      {
        id: "life_regen",
        name: "生命恢复",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "life.current", op: "+=", expr: "owner.regen_rate" }],
      },
      { rollDice: fixedDice(1) },
    );

    let evalCalls = 0;
    const res = settleTimeStatuses(truth, 480, fixedDice(1), {
      evaluateTriggers: () => {
        evalCalls += 1;
        return { changes: [], uiEvents: [], triggerGm: false };
      },
    });
    assert.equal(evalCalls, 0);
    assert.equal(
      (truth.characters.tree("C0")["life"] as unknown as { current: { value: number } }).current.value,
      580,
    );
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.life.current").length, 1);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.next_tick_at,
      481,
    );
  });

  it("非周期触发器管理状态、通配 remove_status 与模板 set_var 不污染全局", () => {
    const templateRaw = {
      ...TEST_VARS_TEMPLATE_RAW,
      world: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.world.children,
          event: "string",
          purify_id: "string",
        },
      },
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          mana: "number",
          flag: "number",
        },
      },
    };
    const sysFile = buildSysFile(
      buildSysStructsRaw({
        varsTemplate: templateRaw,
        triggers: [
          {
            id: "non_periodic_purify",
            name: "非周期净化通配移除",
            enabled: true,
            bindings: [],
            branches: [{ conditions: ['world.event == "purify"'] }],
            effects: [{ type: "remove_status", target: "characters.C0", status_id: "${world.purify_id}" }],
          },
          {
            id: "non_periodic_remove_mana",
            name: "非周期移除回蓝",
            enabled: true,
            bindings: [{ var: "c", source: "characters[*]" }],
            branches: [{ conditions: ["c.level.current >= 10"] }],
            effects: [{ type: "remove_status", target: "c", status_id: "passive_mana_regen" }],
          },
          {
            id: "non_periodic_template_write",
            name: "非周期模板写入",
            enabled: true,
            bindings: [{ var: "c", source: "characters[*]" }],
            branches: [{ conditions: ["c.level.current >= 10"] }],
            effects: [{ type: "set_var", path: "characters.${c.id}.flag", value: 1 }],
          },
        ],
      }),
    );
    const sys = new SysStore(sysFile);
    const parsed = parseSys(sys.saveData());
    const world = new WorldStore({ ...buildWorldTree(0), event: "calm", purify_id: "" });
    const c0 = buildManifest({
      id: "C0",
      name: "主角",
      isPlayer: true,
      timer: 0,
      location: { name: "loc_A", level: 1 },
      vars: {
        mana: 50,
        flag: 0,
      },
    });
    const characters = CharactersStore.fromManifests(
      [c0],
      world.clock,
      parsed.template.characterVars,
      parsed.template.character,
    );
    const truth: TruthStores = {
      sys,
      world,
      characters,
      loreStore: LoreStore.initFrom({}),
      events: new EventsStore([]),
      promptsStore: buildPromptsStore(),
      archive: new ArchiveStore([]),
    };
    const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
    bindCascade({ world, characters }, deps);
    cascadeAllRoots({ world, characters }, deps);

    applyStatusEffect(
      truth,
      "C0",
      {
        id: "passive_mana_regen",
        name: "被动回蓝",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "mana", op: "+=", expr: "1" }],
      },
      { rollDice: fixedDice(1) },
    );

    let evalCalls = 0;
    const res = settleTimeStatuses(truth, 480, fixedDice(1), {
      evaluateTriggers: () => {
        evalCalls += 1;
        return { changes: [], uiEvents: [], triggerGm: false };
      },
    });
    assert.equal(evalCalls, 0);
    assert.equal((truth.characters.tree("C0")["mana"] as { value: number }).value, 530);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.mana").length, 1);
    assert.equal(
      readCharacterStatuses(truth.characters.tree("C0"), truth.world.world)[0]!.next_tick_at,
      481,
    );
  });

  it("间接周期上游链（默认 auto）：exp(周期) → tier_level(从动) → regen_rate(从动) → life_regen(读 regen_rate)", () => {
    const templateRaw = {
      ...TEST_VARS_TEMPLATE_RAW,
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          exp: "number",
          tier_level: {
            valueType: "number",
            formula: {
              binds: { exp: "exp" },
              expr: "1 + floor(exp / 50)",
            },
          },
          regen_rate: {
            valueType: "number",
            formula: {
              binds: { lvl: "tier_level" },
              expr: "lvl",
            },
          },
          hp: "number",
        },
      },
    };
    const sysFile = buildSysFile(buildSysStructsRaw({ varsTemplate: templateRaw }));
    const sys = new SysStore(sysFile);
    const parsed = parseSys(sys.saveData());
    const world = new WorldStore(buildWorldTree(0));
    const c0 = buildManifest({
      id: "C0",
      name: "主角",
      isPlayer: true,
      timer: 0,
      location: { name: "loc_A", level: 1 },
      vars: {
        exp: 0,
        hp: 0,
      },
    });
    const characters = CharactersStore.fromManifests(
      [c0],
      world.clock,
      parsed.template.characterVars,
      parsed.template.character,
    );
    const truth: TruthStores = {
      sys,
      world,
      characters,
      loreStore: LoreStore.initFrom({}),
      events: new EventsStore([]),
      promptsStore: buildPromptsStore(),
      archive: new ArchiveStore([]),
    };
    const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
    bindCascade({ world, characters }, deps);
    cascadeAllRoots({ world, characters }, deps);

    // 先挂 exp_drip（index 0），再挂 life_regen（index 1），同分钟内先涨经验触发从动重算再按新 regen_rate 回血
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "exp_drip",
        name: "经验滴灌",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "exp", op: "+=", expr: "1" }],
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "life_regen",
        name: "生命恢复",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "+=", expr: "owner.regen_rate" }],
      },
      { rollDice: fixedDice(1) },
    );

    const preWorld = structuredClone(truth.world.saveData());
    const preSys = structuredClone(truth.sys.saveData());
    const preChars = structuredClone(truth.characters.saveData().characters);

    // 推进 T=0 -> T=100：
    // T=1..49: exp 1..49 -> level=1 -> regen_rate=1 -> hp += 49
    // T=50..99: exp 50..99 -> level=2 -> regen_rate=2 -> hp += 100
    // T=100: exp=100 -> level=3 -> regen_rate=3 -> hp += 3
    // 理论总计 hp = 152（远大于错误 batch 算出的 100）
    let evalCalls = 0;
    const res = settleTimeStatuses(truth, 100, fixedDice(1), {
      evaluateTriggers: () => {
        evalCalls += 1;
        return { changes: [], uiEvents: [], triggerGm: false };
      },
    });
    assert.equal(evalCalls, 100);
    const c0Tree = truth.characters.tree("C0");
    assert.equal((c0Tree["exp"] as { value: number }).value, 100);
    assert.equal((c0Tree["tier_level"] as { value: number }).value, 3);
    assert.equal((c0Tree["regen_rate"] as { value: number }).value, 3);
    assert.equal((c0Tree["hp"] as { value: number }).value, 152);

    assert.equal(res.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.exp").length, 1);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.tier_level").length, 1);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.regen_rate").length, 1);

    revertNetChanges(truth, res.changes);
    assert.deepEqual(truth.world.saveData(), preWorld);
    assert.deepEqual(truth.sys.saveData(), preSys);
    assert.deepEqual(truth.characters.saveData().characters, preChars);
  });

  it("动态回归 batch（默认 auto）：耦合阻塞状态到期移除后，剩余状态在 [now, clock] 当场 O(1) 快进", () => {
    const templateRaw = {
      ...TEST_VARS_TEMPLATE_RAW,
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          x: "number",
          hp: "number",
        },
      },
    };
    const sysFile = buildSysFile(buildSysStructsRaw({ varsTemplate: templateRaw }));
    const sys = new SysStore(sysFile);
    const parsed = parseSys(sys.saveData());
    const world = new WorldStore(buildWorldTree(0));
    const c0 = buildManifest({
      id: "C0",
      name: "主角",
      isPlayer: true,
      timer: 0,
      location: { name: "loc_A", level: 1 },
      vars: {
        x: 0,
        hp: 100,
      },
    });
    const characters = CharactersStore.fromManifests(
      [c0],
      world.clock,
      parsed.template.characterVars,
      parsed.template.character,
    );
    const truth: TruthStores = {
      sys,
      world,
      characters,
      loreStore: LoreStore.initFrom({}),
      events: new EventsStore([]),
      promptsStore: buildPromptsStore(),
      archive: new ArchiveStore([]),
    };
    const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
    bindCascade({ world, characters }, deps);
    cascadeAllRoots({ world, characters }, deps);

    applyStatusEffect(
      truth,
      "C0",
      {
        id: "blocker",
        name: "耦合阻塞",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        expires_at: 2,
        periodic_effects: [{ path: "x", op: "+=", expr: "1" }],
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "regen",
        name: "生命恢复",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "+=", expr: "1 + owner.x * 0" }],
      },
      { rollDice: fixedDice(1) },
    );

    const preWorld = structuredClone(truth.world.saveData());
    const preSys = structuredClone(truth.sys.saveData());
    const preChars = structuredClone(truth.characters.saveData().characters);

    let evalCalls = 0;
    const res = settleTimeStatuses(truth, 500, fixedDice(1), {
      evaluateTriggers: (simTruth, opts) => {
        evalCalls += 1;
        return evaluateTriggers(simTruth, opts);
      },
    });

    // 仅 T=1、T=2 走 step；T=2 移除 blocker 后拓扑重评，regen 当场 O(1) 快进 T=3..500
    assert.equal(evalCalls, 2);
    const c0Tree = truth.characters.tree("C0");
    assert.equal((c0Tree["x"] as { value: number }).value, 2);
    assert.equal((c0Tree["hp"] as { value: number }).value, 600);

    const remainingStatuses = readCharacterStatuses(c0Tree, truth.world.world);
    assert.equal(remainingStatuses.length, 1);
    assert.equal(remainingStatuses[0]!.id, "regen");
    assert.equal(remainingStatuses[0]!.next_tick_at, 501);

    assert.equal(res.changes.filter((c) => c.path === "characters.C0.x").length, 1);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.hp").length, 1);
    assert.equal(res.changes.filter((c) => c.path === "characters.C0.statuses").length, 1);

    revertNetChanges(truth, res.changes);
    assert.deepEqual(truth.world.saveData(), preWorld);
    assert.deepEqual(truth.sys.saveData(), preSys);
    assert.deepEqual(truth.characters.saveData().characters, preChars);
  });

  it("热循环缓存复用：逐 tick 调用 evaluator 传入同一 parsedSys 与 deps 对象引用", () => {
    const templateRaw = {
      ...TEST_VARS_TEMPLATE_RAW,
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          x: "number",
          hp: "number",
        },
      },
    };
    const sysFile = buildSysFile(buildSysStructsRaw({ varsTemplate: templateRaw }));
    const sys = new SysStore(sysFile);
    const parsed = parseSys(sys.saveData());
    const world = new WorldStore(buildWorldTree(0));
    const c0 = buildManifest({
      id: "C0",
      name: "主角",
      isPlayer: true,
      timer: 0,
      location: { name: "loc_A", level: 1 },
      vars: {
        x: 0,
        hp: 0,
      },
    });
    const characters = CharactersStore.fromManifests(
      [c0],
      world.clock,
      parsed.template.characterVars,
      parsed.template.character,
    );
    const truth: TruthStores = {
      sys,
      world,
      characters,
      loreStore: LoreStore.initFrom({}),
      events: new EventsStore([]),
      promptsStore: buildPromptsStore(),
      archive: new ArchiveStore([]),
    };
    const deps = varWriteDepsOf(parsed, new Set(characters.cids()));
    bindCascade({ world, characters }, deps);
    cascadeAllRoots({ world, characters }, deps);

    applyStatusEffect(
      truth,
      "C0",
      {
        id: "writer",
        name: "持续写入",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "x", op: "+=", expr: "1" }],
      },
      { rollDice: fixedDice(1) },
    );
    applyStatusEffect(
      truth,
      "C0",
      {
        id: "reader",
        name: "持续读取",
        duration_mode: "fixed_time",
        tick_interval: 1,
        next_tick_at: 1,
        periodic_effects: [{ path: "hp", op: "+=", expr: "1 + owner.x * 0" }],
      },
      { rollDice: fixedDice(1) },
    );

    let evalCalls = 0;
    const parsedSysSet = new Set<unknown>();
    const depsSet = new Set<unknown>();
    settleTimeStatuses(truth, 100, fixedDice(1), {
      evaluateTriggers: (simTruth, opts) => {
        evalCalls += 1;
        parsedSysSet.add(opts?.parsedSys);
        depsSet.add(opts?.deps);
        return evaluateTriggers(simTruth, opts);
      },
    });

    assert.equal(evalCalls, 100);
    assert.equal(parsedSysSet.size, 1);
    assert.notEqual([...parsedSysSet][0], undefined);
    assert.equal(depsSet.size, 1);
    assert.notEqual([...depsSet][0], undefined);
    const c0Tree = truth.characters.tree("C0");
    assert.equal((c0Tree["x"] as { value: number }).value, 100);
    assert.equal((c0Tree["hp"] as { value: number }).value, 100);
  });
});
