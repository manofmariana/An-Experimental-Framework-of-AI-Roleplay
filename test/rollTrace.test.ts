import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeActionMarker } from "../src/application/actionEffects.js";
import { buildHistory } from "../src/application/historyProjection.js";
import { applyStatusEffect, settleTimeStatuses } from "../src/application/statusEffects.js";
import { executeUpgradeMarker } from "../src/application/upgradeEffects.js";
import {
  annotateRollsSince,
  markRollCollectorIndex,
  rollDice,
  withRollContext,
  wrapDicePort,
  type DicePort,
  type RollRecord,
} from "../src/ports.js";
import { compileIncidentConfig, evaluateIncident, rollFortune, type SleepingGroup } from "../src/scheduler/incident.js";
import { rerollInitiative, rollInitiative } from "../src/scheduler/simulator.js";
import { readActionScope } from "../src/truth/actionCatalog.js";
import { ArchiveStore, type ArchiveEntry } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { bindCascade, varWriteDepsOf } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { compileProgression } from "../src/vars/progression.js";
import {
  buildActionElement,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildSysStructsRaw,
  buildWorldTree,
} from "./builders/index.js";

function queueDice(values: number[]): { port: DicePort; calls: number[] } {
  const queue = [...values];
  const calls: number[] = [];
  const port: DicePort = (face: number) => {
    calls.push(face);
    const next = queue.shift();
    if (next === undefined) throw new Error("骰子队列耗尽");
    return next;
  };
  return { port, calls };
}

const TRACE_TEMPLATE_RAW = {
  world: {
    children: {
      actions: { array: { type: "action" } },
    },
  },
  character: {
    children: {
      hp: "number",
      mp: "number",
      atk: "number",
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
      actions: { array: { type: "action" } },
    },
  },
  types: {
    action: {
      children: {
        id: "string",
        name: "string",
        description: "string",
        group: "boolean",
        inputs: { array: { children: { name: "string", path: "string" } } },
        notice: "string",
      },
    },
  },
};

function makeTruth(opts?: {
  worldExtra?: Record<string, unknown>;
  progression?: unknown;
  c0Vars?: Record<string, unknown>;
  c1Vars?: Record<string, unknown>;
}): TruthStores {
  const sysFile = buildSysFile(
    buildSysStructsRaw({
      varsTemplate: TRACE_TEMPLATE_RAW,
      ...(opts?.progression !== undefined ? { progression: opts.progression } : {}),
    }),
  );
  const sys = new SysStore(sysFile);
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore({
    ...buildWorldTree(0),
    ...(opts?.worldExtra ?? {}),
  });
  const c0 = buildManifest({
    id: "C0",
    name: "主角",
    isPlayer: true,
    timer: 0,
    location: { name: "loc_A", level: 1 },
    vars: { hp: 30, mp: 10, atk: 4, con_mod: 2, attachtags: ["vis", "aud"], ...(opts?.c0Vars ?? {}) },
  });
  const c1 = buildManifest({
    id: "C1",
    name: "对手",
    isPlayer: false,
    timer: 10,
    location: { name: "loc_A", level: 1 },
    vars: { hp: 30, mp: 10, atk: 3, con_mod: 1, attachtags: ["vis", "aud"], ...(opts?.c1Vars ?? {}) },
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
    promptsStore: buildPromptsStore(),
    events: new EventsStore([]),
    archive: new ArchiveStore([]),
  };
  bindCascade(
    { world: truth.world, characters: truth.characters },
    varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
  );
  return truth;
}

const INCIDENT_CONFIG = compileIncidentConfig({
  d: {
    method: "log_ratio",
    log_ratio: { expr: "kappa * ln((L_loc + c) / (L_geo + c))", consts: { kappa: 33, c: 10 } },
    absolute_diff: { expr: "L_loc - L_avg" },
  },
  f: {
    expr: "(base + amp * tanh((D - shift) / densityScale) ^ 2) * (floor + (1 - floor) * sigmoid((D - shift) / compressScale))",
    consts: { base: 0.3, amp: 0.7, shift: 3, densityScale: 24, floor: 0.4, compressScale: 8 },
  },
  g: { expr: "sigmoid(a * ln(T) - b)", consts: { a: 0.4205, b: 4.1531 } },
  p_hit: { expr: "f * g" },
  p_malign: { expr: "clamp(D + offset, 0, 100)", consts: { offset: 50 } },
  severity: { expr: "f * scale + offset + (2d20 - 2) - (d20 - 1)", consts: { scale: 50, offset: 10 } },
});

describe("rollTrace 核心机制", () => {
  it("wrapDicePort 与 rollDice 在单骰/多骰/多次取高取低上与未包裹端口 100% 消费等价", () => {
    const seq = [12, 3, 5, 2, 6, 4, 1, 6, 2, 5];
    const raw = queueDice(seq);
    const wrappedSrc = queueDice(seq);
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(wrappedSrc.port, collector);

    const rawResults = [
      rollDice(raw.port, 20),
      rollDice(raw.port, 6, 3, 2, "high"),
      rollDice(raw.port, 6, 3, 1, "low"),
    ];
    const tracedResults = [
      rollDice(traced, 20),
      rollDice(traced, 6, 3, 2, "high"),
      rollDice(traced, 6, 3, 1, "low"),
    ];

    assert.deepEqual(tracedResults, rawResults);
    assert.deepEqual(wrappedSrc.calls, raw.calls);
    assert.equal(collector.length, 3);
    assert.deepEqual(collector[0], {
      source: "other",
      label: "d20",
      face: 20,
      dice: 1,
      times: 1,
      keep: "high",
      rolls: [[12]],
      kept: 12,
    });
    assert.deepEqual(collector[1], {
      source: "other",
      label: "3d6",
      face: 6,
      dice: 3,
      times: 2,
      keep: "high",
      rolls: [
        [3, 5, 2],
        [6, 4, 1],
      ],
      kept: 11,
    });
    assert.deepEqual(collector[2], {
      source: "other",
      label: "3d6",
      face: 6,
      dice: 3,
      times: 1,
      keep: "low",
      rolls: [[6, 2, 5]],
      kept: 13,
    });
  });

  it("双重 wrapDicePort 只写入最新 collector，不重复写入也不泄漏到旧 collector", () => {
    const outerCollector: RollRecord[] = [];
    const innerCollector: RollRecord[] = [];
    const src = queueDice([7, 15]);
    const outer = wrapDicePort(src.port, outerCollector);
    const inner = wrapDicePort(outer, innerCollector);

    assert.equal(rollDice(outer, 20), 7);
    assert.equal(rollDice(inner, 20), 15);
    assert.equal(outerCollector.length, 1);
    assert.equal(innerCollector.length, 1);
    assert.equal(outerCollector[0]!.kept, 7);
    assert.equal(innerCollector[0]!.kept, 15);
    assert.deepEqual(src.calls, [20, 20]);
  });

  it("withRollContext 支持嵌套合并与异常安全出栈，annotateRollsSince 仅在实际掷骰时补写", () => {
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(queueDice([8, 14, 19]).port, collector);

    withRollContext(traced, { source: "action", actorCid: "C0", label: "外层" }, () => {
      assert.throws(() => {
        withRollContext(traced, { source: "status_save", targetCid: "C1", label: "内层" }, () => {
          rollDice(traced, 20);
          throw new Error("boom");
        });
      }, /boom/);
      // 异常后应恢复外层上下文（targetCid 不残留）
      const markNoRoll = markRollCollectorIndex(traced);
      annotateRollsSince(traced, markNoRoll, { total: 999, gate: { passed: true, dc: 1 } });
      rollDice(traced, 20);
    });
    // 退出所有上下文后回到默认 other
    rollDice(traced, 20);

    assert.equal(collector.length, 3);
    assert.equal(collector[0]!.source, "status_save");
    assert.equal(collector[0]!.actorCid, "C0");
    assert.equal(collector[0]!.targetCid, "C1");
    assert.equal(collector[0]!.total, undefined);
    assert.equal(collector[0]!.gate, undefined);

    assert.equal(collector[1]!.source, "action");
    assert.equal(collector[1]!.label, "外层");
    assert.equal(collector[1]!.actorCid, "C0");
    assert.equal(collector[1]!.targetCid, undefined);

    assert.equal(collector[2]!.source, "other");
    assert.equal(collector[2]!.label, "d20");
  });

  it("未包裹的 DicePort 上所有追踪辅助函数均保持零副作用", () => {
    const raw = queueDice([11]).port;
    const mark = markRollCollectorIndex(raw);
    assert.equal(mark, 0);
    const value = withRollContext(raw, { source: "action", label: "ignored" }, () => rollDice(raw, 20));
    annotateRollsSince(raw, mark, { total: value, gate: { passed: true, dc: 10 } });
    assert.equal(value, 11);
  });
});

describe("rollTrace 各调用点语义采集", () => {
  it("动作阶段：vars、gate 通过与失败、ops 均产出准确记录且无骰表达式不造假", () => {
    const actionDef = buildActionElement({
      id: "strike",
      name: "重击",
      description: "测试动作",
      group: false,
      inputs: [{ name: "atk", path: "characters.{actor}.atk" }],
      stages: [
        {
          id: "hit",
          scope: "per_target",
          vars: [
            { name: "flat", expr: "atk" },
            { name: "chk", expr: "1d20 + atk" },
          ],
          gate: "1d20 >= 15",
          ops: [
            { kind: "set", path: "characters.{target}.hp", op: "-=", expr: "1d8 + 2" },
          ],
        },
      ],
      notice: "{actor} 攻击 {target}",
    });

    // 通过分支：chk=10+4=14, gate=18>=15(pass), dmg=5+2=7
    {
      const truth = makeTruth({ worldExtra: { actions: [actionDef] } });
      const parsed = parseSys(truth.sys.saveData());
      const scope = readActionScope(truth, "C0", parsed);
      const collector: RollRecord[] = [];
      const traced = wrapDicePort(queueDice([10, 18, 5]).port, collector);

      executeActionMarker(truth, {
        actor: "C0",
        marker: { type: "action", action: "重击", targetIds: ["C1"] },
        runtime: {
          definitions: scope.definitions,
          catalog: scope.publicCatalog,
          privateNames: scope.privateNames,
          deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
        },
        rollDice: traced,
      });

      assert.equal(collector.length, 3);
      assert.equal(collector[0]!.source, "action");
      assert.equal(collector[0]!.label, "重击 · chk");
      assert.equal(collector[0]!.formula, "1d20 + atk");
      assert.equal(collector[0]!.total, 14);
      assert.equal(collector[0]!.actorCid, "C0");
      assert.equal(collector[0]!.targetCid, "C1");

      assert.equal(collector[1]!.source, "action");
      assert.equal(collector[1]!.label, "重击 · hit 检定");
      assert.equal(collector[1]!.formula, "1d20 >= 15");
      assert.deepEqual(collector[1]!.gate, { passed: true, expr: "1d20 >= 15" });

      assert.equal(collector[2]!.source, "action");
      assert.equal(collector[2]!.label, "重击 · characters.{target}.hp");
      assert.equal(collector[2]!.formula, "1d8 + 2");
      assert.equal(collector[2]!.total, 7);
    }

    // 失败分支：chk=10+4=14, gate=4>=15(fail)，不执行 ops
    {
      const truth = makeTruth({ worldExtra: { actions: [actionDef] } });
      const parsed = parseSys(truth.sys.saveData());
      const scope = readActionScope(truth, "C0", parsed);
      const collector: RollRecord[] = [];
      const traced = wrapDicePort(queueDice([10, 4]).port, collector);

      executeActionMarker(truth, {
        actor: "C0",
        marker: { type: "action", action: "重击", targetIds: ["C1"] },
        runtime: {
          definitions: scope.definitions,
          catalog: scope.publicCatalog,
          privateNames: scope.privateNames,
          deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
        },
        rollDice: traced,
      });

      assert.equal(collector.length, 2);
      assert.deepEqual(collector[1]!.gate, { passed: false, expr: "1d20 >= 15" });
    }
  });

  it("状态豁免（apply_save / periodic_save）与持续效果（status_periodic）产出准确记录", () => {
    const truth = makeTruth();
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(queueDice([15, 3, 2]).port, collector);

    const applied = applyStatusEffect(
      truth,
      "C0",
      {
        id: "burn",
        name: "灼烧",
        duration_mode: "fixed_time",
        durationMinutes: 10,
        tick_interval: 5,
        on_expire: "clear",
        apply_save: { formula: "1d20 + owner.con_mod", dc: 15, on_pass: "half" },
        periodic_effects: [{ path: "hp", op: "-=", expr: "1d6 + 1" }],
        periodic_save: { formula: "1d20 + owner.con_mod", dc: 12, interval_mode: "tick" },
      },
      { rollDice: traced },
    );
    assert.equal(applied.applied, true);
    assert.equal(applied.halfEffect, true);

    settleTimeStatuses(truth, 5, traced);

    assert.equal(collector.length, 3);
    assert.equal(collector[0]!.source, "status_save");
    assert.equal(collector[0]!.label, "状态豁免 · 灼烧");
    assert.equal(collector[0]!.formula, "1d20 + owner.con_mod");
    assert.equal(collector[0]!.total, 17);
    assert.deepEqual(collector[0]!.gate, { passed: true, dc: 15 });
    assert.equal(collector[0]!.actorCid, "C0");

    assert.equal(collector[1]!.source, "status_periodic");
    assert.equal(collector[1]!.label, "持续效果 · 灼烧");
    assert.equal(collector[1]!.formula, "1d6 + 1");
    assert.equal(collector[1]!.total, 4);
    assert.equal(collector[1]!.actorCid, "C0");

    assert.equal(collector[2]!.source, "status_save");
    assert.equal(collector[2]!.label, "状态豁免 · 灼烧");
    assert.equal(collector[2]!.total, 4);
    assert.deepEqual(collector[2]!.gate, { passed: false, dc: 12 });
  });

  it("突发命中与良恶/严重度判定产出 source=incident 记录", () => {
    const groups: SleepingGroup[] = [
      { key: "g1", cids: ["C1"], locationName: "禁地", locationLevel: 100, memberLevels: [1], remainingMinutes: 50000 },
    ];
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(queueDice([1, 20, 10, 8, 5]).port, collector);

    const hit = evaluateIncident(groups, INCIDENT_CONFIG, traced);
    assert.ok(hit !== null);
    const fortune = rollFortune(INCIDENT_CONFIG, hit.D, traced);
    assert.equal(fortune.malignant, true);

    assert.ok(collector.length >= 3);
    assert.equal(collector[0]!.source, "incident");
    assert.equal(collector[0]!.label, "突发命中 · 禁地");
    assert.equal(collector[0]!.formula, "1d100");
    assert.equal(collector[0]!.total, 1);
    assert.equal(collector[0]!.gate?.passed, true);
    assert.equal(typeof collector[0]!.gate?.dc, "number");

    assert.equal(collector[1]!.source, "incident");
    assert.equal(collector[1]!.label, "突发恶性判定");
    assert.equal(collector[1]!.formula, "1d100");
    assert.equal(collector[1]!.total, 20);
    assert.equal(collector[1]!.gate?.passed, true);

    const lastSev = collector[collector.length - 1]!;
    assert.equal(lastSev.source, "incident");
    assert.equal(lastSev.label, "突发严重度");
    assert.equal(lastSev.total, fortune.severity);
  });

  it("先攻（rollInitiative / rerollInitiative）产出 source=initiative 与含加值 total", () => {
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(queueDice([12, 8, 15]).port, collector);

    rollInitiative(
      [
        { cid: "C0", reaction: 3 },
        { cid: "C1", reaction: 1 },
      ],
      traced,
    );
    rerollInitiative([{ cid: "C2", reaction: 2, initiative: null }], 1, traced);

    assert.equal(collector.length, 3);
    assert.equal(collector[0]!.source, "initiative");
    assert.equal(collector[0]!.label, "先攻 · C0");
    assert.equal(collector[0]!.formula, "1d20 + 3");
    assert.equal(collector[0]!.kept, 12);
    assert.equal(collector[0]!.total, 15);
    assert.equal(collector[0]!.actorCid, "C0");

    assert.equal(collector[1]!.total, 9);
    assert.equal(collector[2]!.label, "先攻 · C2");
    assert.equal(collector[2]!.total, 17);
  });

  it("升级加点：dice 模式产出 source=upgrade 与 total=delta，fixed 模式不产生记录", () => {
    const truth = makeTruth({
      progression: {
        expPath: "characters.{cid}.mp",
        curve: [{ untilLevel: null, perLevel: 100 }],
        allocate: {
          targets: [
            { id: "hp_roll", path: "characters.{cid}.hp", label: "生命骰", mode: { kind: "dice", expr: "1d6 + 1" } },
            { id: "atk_fix", path: "characters.{cid}.atk", label: "攻击", mode: { kind: "fixed", value: 2 } },
          ],
        },
      },
    });
    truth.characters.setVars("C0", { level: { current: 2, upgraded: 1 }, bonus: 3 });
    const parsed = parseSys(truth.sys.saveData());
    const progression = parsed.progression ?? compileProgression({}, parsed.template);
    const collector: RollRecord[] = [];
    const traced = wrapDicePort(queueDice([4, 6]).port, collector);

    const res = executeUpgradeMarker(truth, {
      cid: "C0",
      marker: {
        type: "upgrade",
        allocations: [
          { target: "hp_roll", points: 2 },
          { target: "atk_fix", points: 1 },
        ],
      },
      runtime: {
        progression,
        writeDeps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
        rollDice: traced,
      },
    });

    assert.equal(res.upgrade.allocations[0]!.delta, 12);
    assert.equal(collector.length, 2);
    assert.equal(collector[0]!.source, "upgrade");
    assert.equal(collector[0]!.label, "升级加点 · 生命骰");
    assert.equal(collector[0]!.formula, "1d6 + 1");
    assert.equal(collector[0]!.actorCid, "C0");
    assert.equal(collector[1]!.total, 12);
  });
});

describe("buildHistory 透传 rolls", () => {
  const sampleRoll: RollRecord = {
    source: "action",
    label: "重击 · 检定",
    formula: "1d20 >= 12",
    face: 20,
    dice: 1,
    times: 1,
    keep: "high",
    rolls: [[15]],
    kept: 15,
    total: 15,
    gate: { passed: true, expr: "1d20 >= 12" },
    actorCid: "C0",
  };
  const gmRoll: RollRecord = {
    source: "incident",
    label: "突发恶性判定",
    formula: "1d100",
    face: 100,
    dice: 1,
    times: 1,
    keep: "high",
    rolls: [[22]],
    kept: 22,
    total: 22,
    gate: { passed: true, dc: 50 },
  };
  const decision = { action: "挥剑", inner: "出手", dialogue: "接招" };
  const adjudication = {
    events: [],
    narrativity: "skip" as const,
    deltas: [],
    durations: [{ cid: "C0", span: { min: 1 } }],
    location: [],
  };

  function entry(seq: number, kind: string, result: unknown): ArchiveEntry {
    return { seq, kind, result, changes: { setup: [], effects: [] } };
  }

  it("有 rolls 时挂载到 playerRolls / card.rolls / gmRolls / incident.rolls，无或空时省略键", () => {
    const history = buildHistory(
      [],
      [
        entry(1, "player", { input: "攻击", rolls: [sampleRoll] }),
        entry(2, "character:C1", { raw: "r1", decision, rolls: [sampleRoll] }),
        entry(3, "gm", { raw: "r2", adjudication, rolls: [gmRoll] }),
        entry(4, "incident", {
          raw: "r3",
          incident: { text: "地震", deltas: [] },
          target: { cids: ["C1"], location: "广场" },
          roll: { D: 10, T: 60, p: 0.5, malignant: true, severity: 40 },
          rolls: [gmRoll],
        }),
        entry(5, "player", { input: "观察", rolls: [] }),
        entry(6, "character:C1", { raw: "r4", decision }),
        entry(7, "gm", { raw: "r5", adjudication }),
      ],
      null,
    );

    assert.equal(history.mode, "full");
    assert.equal(history.turns.length, 2);

    assert.deepEqual(history.turns[0]!.playerRolls, [sampleRoll]);
    assert.deepEqual(history.turns[0]!.characters[0]!.rolls, [sampleRoll]);
    assert.deepEqual(history.turns[0]!.gmRolls, [gmRoll]);

    assert.deepEqual(history.turns[1]!.incidents![0]!.rolls, [gmRoll]);
    assert.equal("playerRolls" in history.turns[1]!, false);
    assert.equal("rolls" in history.turns[1]!.characters[0]!, false);
    assert.equal("gmRolls" in history.turns[1]!, false);
  });
});
