import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planGmAdjudication } from "../src/application/gmEffects.js";
import { applyVarDeltas, varWriteDepsOf, writeVars, type VarWriteRequest } from "../src/truth/varWrite.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { getByPath } from "../src/truth/varChanges.js";
import { buildWorkingSetItemNode } from "../src/truth/charactersStore.js";
import {
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildVarsTemplate,
  buildWorldTree,
  TEST_VARS_TEMPLATE_RAW,
} from "./builders/index.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { AdjudicationPackageSchema, type AdjudicationPackage } from "../src/types.js";

// ---------------------------------------------------------------------------
// planGmAdjudication（unit：draft stores 纯内存，零 IO）——
// deltas/timer/location/复位/acted/组派生/events 提交形状/工作集清算 + 重放等价。
// ---------------------------------------------------------------------------

const DECL = buildVarsTemplate().characterVars;

function makeTruth(): TruthStores {
  const truth: TruthStores = {
    world: new WorldStore(buildWorldTree(0)),
    // 周期计数与触发标记的既有值（GM 激活后须复位）
    sys: new SysStore(buildSysFile({ cycles_since_gm: 2, gm_trigger: true })),
    characters: CharactersStore.fromManifests(
      [
        { id: "C0", name: "玩家", isPlayer: true, timer: 0, acted: true, location: { name: "loc_A", level: 1 } },
        { id: "C1001", name: "甲", timer: 0, acted: true, location: { name: "loc_A", level: 1 } },
      ].map(buildManifest),
      0,
      DECL,
    ),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom([]),
    promptsStore: buildPromptsStore(),
  };
  for (const [idx, cid] of (["C0", "C1001"] as const).entries()) {
    truth.characters.appendWorkingSetItem(
      cid,
      buildWorkingSetItemNode({
        stepSeq: idx + 1,
        actorCid: cid,
        visibility: "B",
        locationName: "loc_A",
        channel: null,
        channelMethods: [],
        dialogue: "测试",
      }),
    );
  }
  return truth;
}

function adjudication(overrides?: Record<string, unknown>): AdjudicationPackage {
  return AdjudicationPackageSchema.parse({
    events: [],
    narrativity: "skip",
    deltas: [],
    durations: [],
    location: [],
    ...overrides,
  });
}

function diceQueue(values: number[]): () => number {
  return () => {
    const v = values.shift();
    if (v === undefined) throw new Error("骰子队列耗尽（出现预期外的先攻投掷）");
    return v;
  };
}

function idAllocator(): () => string {
  let n = 0;
  return () => `evt_${String((n += 1)).padStart(4, "0")}`;
}

const fullPkg = () =>
  adjudication({
    deltas: [
      { path: "world.region.fog", op: "=", value: true },
      { path: "characters.C1001.location", op: "=", value: { name: "loc_A", level: 2 } },
    ],
    durations: [
      { cid: "C0", span: { min: 5 } },
      { cid: "C1001", span: { min: 5 } },
    ],
    events: [
      { text: "事件一", tags: [] },
      { text: "事件二", tags: [{ name: "C0", level: 1 }], location: "灯塔" },
    ],
  });

describe("planGmAdjudication（提交形状）", () => {
  it("deltas/timer/location/周期与触发复位/acted 清零/组派生/工作集清算", () => {
    const truth = makeTruth();
    const clock = truth.world.clock;
    const { changes } = planGmAdjudication(truth, {
      seq: 9,
      pkg: fullPkg(),
      roundCids: ["C0", "C1001"],
      allocateEventId: idAllocator(),
      rollDice: diceQueue([3, 4]), // 两人异地异刻 → 各自成组，各补投一次先攻
    });
    // deltas 落库（末端外壳：写 value，tags 保留）
    const fog = (truth.world.world["region"] as Record<string, unknown>)?.["fog"] as { value: unknown };
    assert.equal(fog.value, true);
    // timer：相对偏移 → 绝对到期时刻
    assert.equal(truth.characters.get("C0").timer, clock + 5);
    assert.equal(truth.characters.get("C1001").timer, clock + 5);
    // location：经 deltas 整体替换（GM 只设变量）
    assert.deepEqual(truth.characters.get("C1001").location, { name: "loc_A", level: 2 });
    // 周期计数 X 清零 + 触发复位（sys 根程序计数键）
    assert.equal(truth.sys.counters.cycles_since_gm, 0);
    assert.equal(truth.sys.counters.gm_trigger, false);
    // 结算成员 acted 清零
    assert.equal(truth.characters.get("C0").acted, false);
    assert.equal(truth.characters.get("C1001").acted, false);
    // 组派生：同地同刻 → 并入同组并各补投先攻（reaction 5：3+5=8 / 4+5=9）
    const g0 = truth.characters.get("C0");
    const g1 = truth.characters.get("C1001");
    assert.notEqual(g0.group, 0);
    assert.equal(g0.group, g1.group);
    assert.deepEqual(g0.initiative, { value: 8, group: g0.group });
    assert.deepEqual(g1.initiative, { value: 9, group: g0.group });
    // 工作集清算
    assert.deepEqual(truth.characters.get("C0").workingset, []);
    assert.deepEqual(truth.characters.get("C1001").workingset, []);
    // 变更记录覆盖关键路径
    const paths = changes.map((c) => c.path);
    for (const p of ["world.region.fog", "characters.C0.timer", "characters.C1001.timer", "sys.cycles_since_gm", "sys.gm_trigger", "characters.C0.acted", "characters.C1001.group"]) {
      assert.ok(paths.includes(p), `缺少变更路径 ${p}`);
    }
  });

  it("events 提交形状：ID 经注入分配器、tags 缺省 = 本轮行动者、location 透传、seq/t 落账", () => {
    const truth = makeTruth();
    const clock = truth.world.clock;
    const { committed } = planGmAdjudication(truth, {
      seq: 9,
      pkg: fullPkg(),
      roundCids: ["C0", "C1001"],
      allocateEventId: idAllocator(),
      rollDice: diceQueue([3, 4]),
    });
    assert.equal(committed.length, 2);
    assert.deepEqual(committed[0], {
      id: { value: "evt_0001", tags: [] },
      t: { value: clock, tags: [] },
      seq: { value: 9, tags: [] },
      kind: { value: "world", tags: [] },
      content: {
        value: "事件一",
        tags: [
          { name: "C0", level: 1 },
          { name: "C1001", level: 1 },
        ],
      },
    });
    assert.deepEqual(committed[1], {
      id: { value: "evt_0002", tags: [] },
      t: { value: clock, tags: [] },
      seq: { value: 9, tags: [] },
      kind: { value: "world", tags: [] },
      location: { value: "灯塔", tags: [] },
      content: { value: "事件二", tags: [{ name: "C0", level: 1 }] },
    });
    assert.deepEqual(truth.events.readAll(), committed, "事件已写入事件库");
  });

  it("未知角色的 timer 跳过（告警不抛错），已知角色不受影响", () => {
    const truth = makeTruth();
    planGmAdjudication(truth, {
      seq: 1,
      pkg: adjudication({
        durations: [
          { cid: "C9999", span: { min: 1 } },
          { cid: "C0", span: { min: 5 } },
        ],
      }),
      roundCids: ["C0"],
      allocateEventId: idAllocator(),
      rollDice: diceQueue([3]),
    });
    assert.equal(truth.characters.get("C0").timer, truth.world.clock + 5);
    assert.equal(truth.characters.all()["C9999"], undefined);
  });
});

describe("planGmAdjudication（重放等价：正常裁决与编辑重放同一规划器）", () => {
  it("同一裁决包两次独立规划 → changes 与 committed 逐字节一致", () => {
    const a = makeTruth();
    const b = makeTruth();
    const ea = planGmAdjudication(a, { seq: 9, pkg: fullPkg(), roundCids: ["C0", "C1001"], allocateEventId: idAllocator(), rollDice: diceQueue([3, 4]) });
    const eb = planGmAdjudication(b, { seq: 9, pkg: fullPkg(), roundCids: ["C0", "C1001"], allocateEventId: idAllocator(), rollDice: diceQueue([3, 4]) });
    assert.deepEqual(ea.changes, eb.changes);
    assert.deepEqual(ea.committed, eb.committed);
  });
});

describe("GM deltas 写入通道（applyVarDeltas：双根路由 + 模板校验）", () => {
  function planWith(deltas: Record<string, unknown>[]) {
    const truth = makeTruth();
    return {
      truth,
      plan: () =>
        planGmAdjudication(truth, {
          seq: 9,
          pkg: adjudication({ deltas, durations: [{ cid: "C0", span: { min: 5 } }] }),
          roundCids: ["C0"],
          allocateEventId: idAllocator(),
          rollDice: diceQueue([3, 4]),
        }),
    };
  }

  it("拒写 world.time / sys 程序分支 / 无声明路径（抛错拒绝该条；之前的 delta 已落账，原子性归 draft 丢弃）", () => {
    const a = planWith([{ path: "world.omen", op: "=", value: 1 }, { path: "world.time.clock", op: "=", value: 2 }]);
    assert.throws(a.plan, /world\.time/);
    assert.equal(((a.truth.world.world["omen"] as { value: unknown }).value), 1, "前序 delta 已落账（draft 级原子性由调用方保证）");
    // sys 第五根不开放 GM deltas：程序分支键不在 world 变量树内，模板解析即拒
    assert.throws(planWith([{ path: "world._sys.cycles_since_gm", op: "=", value: 9 }]).plan, /不可解析/);
    assert.throws(planWith([{ path: "world.undeclared.deep", op: "=", value: 1 }]).plan, /不可解析/);
  });

  it("+=/-= 仅 number 末端且当前值与增量均数值；写容器 = 整体对象经 normalize", () => {
    const { truth, plan } = planWith([
      { path: "world.omen", op: "=", value: 10 },
      { path: "world.omen", op: "+=", value: 5 },
      { path: "world.region", op: "=", value: { fog: true } },
    ]);
    const { changes } = plan();
    assert.equal((truth.world.world["omen"] as { value: unknown }).value, 15);
    const region = truth.world.world["region"] as Record<string, unknown>;
    assert.deepEqual(region["fog"], { value: true, tags: [] });
    const omenChanges = changes.filter((c) => c.path === "world.omen");
    assert.deepEqual(omenChanges.map((c) => [c.before, c.after]), [
      [null, { value: 10, tags: [] }],
      [{ value: 10, tags: [] }, { value: 15, tags: [] }],
    ]);
    assert.throws(planWith([{ path: "world.omen", op: "+=", value: 1 }]).plan, /当前值与增量均为数值/);
    assert.throws(planWith([{ path: "world.region.fog", op: "+=", value: 1 }]).plan, /仅支持 number 末端/);
  });

  it("角色域：只可写 vars 子树；写 attachtags 后 has_tag 池重算并追加 VarChange；不合法 TAG 名拒绝", () => {
    const { truth, plan } = planWith([
      { path: "characters.C1001.attachtags", op: "=", value: ["aud"] },
    ]);
    const { changes } = plan();
    // 池 = attachtags ∪ cid/location/channel 常驻项（C1001 在 loc_A、无频道）
    assert.deepEqual(truth.characters.tagNames("C1001"), ["aud", "C1001", "loc_A"]);
    const pool = changes.find((c) => c.path === "characters.C1001.has_tag");
    assert.ok(pool, "has_tag 池重算追加 VarChange");
    assert.deepEqual(pool.after, { value: ["aud", "C1001", "loc_A"], tags: [] });
    assert.throws(planWith([{ path: "characters.C1001.timer", op: "=", value: 1 }]).plan, /仅程序字段/);
    assert.throws(planWith([{ path: "characters.C1001.has_tag", op: "=", value: [] }]).plan, /从动末端拒写/);
    // CID 形态名按 cid 类别判定：未知 CID = 手误；generic 静默清洗（不污染实例），
    // admin 直编严格报错（channel/location 放行不兜底 CID 形态名）
    const unknownCid = planWith([{ path: "characters.C1001.attachtags", op: "=", value: ["C9999"] }]);
    unknownCid.plan();
    assert.deepEqual(getByPath(unknownCid.truth.characters.tree("C1001"), "attachtags.value"), []);
    assert.throws(
      () =>
        writeVars(
          unknownCid.truth,
          [{ path: "characters.C1001.attachtags", op: "=", value: ["C9999"] }],
          "admin",
          varWriteDepsOf(parseSys(unknownCid.truth.sys.saveData()), new Set(unknownCid.truth.characters.cids())),
        ),
      /未注册 TAG 名 "C9999"/,
    );
    assert.throws(planWith([{ path: "characters.C9999.attachtags", op: "=", value: [] }]).plan, /未知角色/);
  });

  it("事实类系统字段：level.current 可写并重算 upgrade TAG；location 整体替换；level.upgraded 自由可写；非法值拒写", () => {
    const lv = planWith([{ path: "characters.C1001.level.current", op: "=", value: 3 }]);
    lv.plan();
    assert.equal(lv.truth.characters.get("C1001").level.current, 3);
    assert.ok(lv.truth.characters.tagNames("C1001").includes("upgrade"), "有未处理等级 → upgrade TAG 入池");

    const loc = planWith([{ path: "characters.C1001.location", op: "=", value: { name: "集市", level: 2 } }]);
    loc.plan();
    assert.deepEqual(loc.truth.characters.get("C1001").location, { name: "集市", level: 2 });
    assert.ok(loc.truth.characters.tagNames("C1001").includes("集市"), "地点变化 → 池重算");

    // level.upgraded 是自由字段（仅程序名单已收窄到机制不变量），generic 可直接写
    const upgraded = planWith([{ path: "characters.C1001.level.upgraded", op: "=", value: 2 }]);
    upgraded.plan();
    assert.equal(upgraded.truth.characters.get("C1001").level.upgraded, 2);

    assert.throws(planWith([{ path: "characters.C1001.location", op: "+=", value: 1 }]).plan, /只支持整体 = 替换/);
    assert.throws(
      planWith([{ path: "characters.C1001.location", op: "=", value: { name: "", level: 1 } }]).plan,
      /非空字符串/,
    );
    // location.level 是作者扩展（模板声明即作者末端）；未在模板声明的脏键仍严格拒绝
    assert.throws(
      planWith([{ path: "characters.C1001.location", op: "=", value: { name: "x", region: "北境" } }]).plan,
      /未声明的键/,
    );
  });

  it("cid 类别写值判定：attachtags 写现存角色 CID 放行（类别已声明 ∧ 实例存在）", () => {
    const { truth, plan } = planWith([
      { path: "characters.C1001.attachtags", op: "=", value: ["C1001", "C0"] },
    ]);
    plan();
    assert.deepEqual(truth.characters.tagNames("C1001"), ["C1001", "C0", "loc_A"]);
    // 未声明类别（空 categories）= 实例名不放行：generic 通道静默清洗（不报错、不污染实例），
    // admin 直编仍严格报清晰错
    const truth2 = makeTruth();
    const dropped = applyVarDeltas(
      truth2,
      [{ path: "characters.C1001.attachtags", op: "=", value: ["C1001"] }],
      { template: buildVarsTemplate(), registeredNames: new Set(["aud"]), categories: {}, progression: null },
    );
    assert.ok(dropped.length > 0);
    assert.deepEqual(getByPath(truth2.characters.tree("C1001"), "attachtags.value"), []);
    assert.throws(
      () =>
        writeVars(
          truth2,
          [{ path: "characters.C1001.attachtags", op: "=", value: ["C1001"] }],
          "admin",
          { template: buildVarsTemplate(), registeredNames: new Set(["aud"]), categories: {}, progression: null },
        ),
      /未注册 TAG 名 "C1001"/,
    );
  });

  it("tag_list 末端写值同口径：内容侧挂载表写现存角色 CID 放行、未知 CID 拒绝", () => {
    const tpl = parseVarsTemplate({
      world: { children: { pool: "tag_list" } },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        },
      },
    });
    const deps = {
      template: tpl,
      registeredNames: new Set(["aud"]),
      categories: { cid: new Set(["C1001"]), channel: new Set<string>(), location: new Set<string>() },
      progression: null,
    };
    const truth = makeTruth();
    applyVarDeltas(truth, [{ path: "world.pool", op: "=", value: [{ name: "C1001", level: 2 }] }], deps);
    assert.deepEqual(truth.world.world["pool"], { value: [{ name: "C1001", level: 2 }], tags: [] });
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "world.pool", op: "=", value: [{ name: "C9999", level: 1 }] }], deps),
      /未注册 TAG 名 "C9999"/,
    );
  });

  it("修改权矩阵：generic 写自由字段成功（name/age/reaction/level.upgraded/bonus/relations/long_term_memory），仅程序字段拒绝", () => {
    const { truth, plan } = planWith([
      { path: "characters.C1001.name", op: "=", value: "新名" },
      { path: "characters.C1001.age", op: "=", value: "30" },
      { path: "characters.C1001.reaction", op: "+=", value: 2 },
      { path: "characters.C1001.level.upgraded", op: "=", value: 2 },
      { path: "characters.C1001.bonus", op: "+=", value: 3 },
      { path: "characters.C1001.relations", op: "=", value: [{ cid: "C0", name: "玩家" }] },
      { path: "characters.C1001.long_term_memory", op: "=", value: ["第一段记忆"] },
    ]);
    plan();
    const state = truth.characters.get("C1001");
    assert.equal(state.name, "新名");
    assert.equal(state.age, "30");
    assert.equal(state.reaction, 7);
    assert.equal(state.level.upgraded, 2);
    assert.equal(state.bonus, 3);
    assert.deepEqual(state.relations, [{ cid: "C0", name: "玩家" }]);
    assert.deepEqual(state.long_term_memory, ["第一段记忆"]);

    // 仅程序字段（机制不变量）：generic 通道一律拒绝
    for (const path of [
      "characters.C1001.timer",
      "characters.C1001.group",
      "characters.C1001.acted",
      "characters.C1001.action_used",
      "characters.C1001.channel",
      "characters.C1001.appearance",
    ]) {
      assert.throws(planWith([{ path, op: "=", value: 1 }]).plan, /仅程序字段/, path);
    }
    // world.time.clock = 仅程序
    assert.throws(planWith([{ path: "world.time.clock", op: "=", value: 3 }]).plan, /仅程序字段/, "world.time.clock");
  });

  it("program 通道：仅程序字段与自由字段都可写（含 null 值与 world.time 末端）；admin 仍拒绝仅程序字段", () => {
    const deps = {
      template: buildVarsTemplate(),
      registeredNames: new Set<string>(),
      categories: {},
      progression: null,
    };
    const truth = makeTruth();
    const programRequests: VarWriteRequest[] = [
      { path: "characters.C1001.timer", op: "=", value: 120 },
      { path: "characters.C1001.group", op: "=", value: 2 },
      { path: "characters.C1001.acted", op: "=", value: true },
      { path: "characters.C1001.action_used", op: "=", value: true },
      { path: "characters.C1001.channel", op: "=", value: null },
      { path: "characters.C1001.appearance", op: "=", value: true },
      { path: "characters.C1001.initiative.value", op: "=", value: 5 },
      { path: "characters.C1001.initiative.group", op: "=", value: 2 },
      { path: "characters.C1001.level.current", op: "=", value: 4 },
      { path: "characters.C1001.name", op: "=", value: "程序改名" },
      { path: "world.time.clock", op: "=", value: 5 },
    ];
    writeVars(truth, programRequests, "program", deps);
    const state = truth.characters.get("C1001");
    assert.equal(state.timer, 120);
    assert.equal(state.group, 2);
    assert.equal(state.acted, true);
    assert.equal(state.action_used, true);
    assert.equal(state.channel, null);
    assert.equal(state.appearance, true);
    assert.deepEqual(state.initiative, { value: 5, group: 2 });
    assert.equal(state.level.current, 4);
    assert.equal(state.name, "程序改名");
    assert.equal((truth.world.world["time"] as Record<string, { value: unknown }>)["clock"]!.value, 5);

    // admin（直编通道）与 generic 同权：仅程序字段拒绝、自由字段可写
    const adminTruth = makeTruth();
    assert.throws(
      () => writeVars(adminTruth, [{ path: "characters.C1001.timer", op: "=", value: 1 }], "admin", deps),
      /仅程序字段/,
    );
    assert.throws(
      () => writeVars(adminTruth, [{ path: "world.time.clock", op: "=", value: 1 }], "admin", deps),
      /仅程序字段/,
    );
    writeVars(adminTruth, [{ path: "characters.C1001.name", op: "=", value: "直编改名" }], "admin", deps);
    assert.equal(adminTruth.characters.get("C1001").name, "直编改名");
  });

  it("角色根的只读 time 投影不可写（generic/program/admin 三通道一律拒绝）", () => {
    const deps = {
      template: buildVarsTemplate(),
      registeredNames: new Set<string>(),
      categories: {},
      progression: null,
    };
    for (const channel of ["generic", "program", "admin"] as const) {
      const truth = makeTruth();
      assert.throws(
        () => writeVars(truth, [{ path: "characters.C1001.time.clock", op: "=", value: 3 }], channel, deps),
        /只读时间投影/,
        channel,
      );
    }
  });

  it("角色域：路径没有 vars 层（旧形态不可解析，无兼容别名）", () => {
    assert.throws(
      planWith([{ path: "characters.C1001.vars.attachtags", op: "=", value: [] }]).plan,
      /vars/,
    );
    assert.throws(
      planWith([{ path: "characters.C1001.vars.timer", op: "=", value: 1 }]).plan,
      /vars/,
    );
  });
});

describe("GM deltas 结构化数组写入（`键[数字]` 下标语法）", () => {
  /** 含 items 数组的角色模板与 deps（元素结构 = {count, name}）。 */
  function arrayDeps() {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
          items: { array: { children: { count: "number", name: "string" } } },
        },
      },
    });
    return { template: tpl, registeredNames: new Set<string>(), categories: {}, progression: null };
  }

  it("[数字] 精确下标写元素末端；元素结构错型 = 拒写", () => {
    const truth = makeTruth();
    const deps = arrayDeps();
    applyVarDeltas(
      truth,
      [{ path: "characters.C1001.items", op: "=", value: [{ count: 1, name: "剑" }, { count: 2, name: "盾" }] }],
      deps,
    );
    applyVarDeltas(truth, [{ path: "characters.C1001.items[1].count", op: "=", value: 5 }], deps);
    const items = (truth.characters.get("C1001").vars as Record<string, unknown>)["items"] as Record<string, unknown>[];
    assert.equal((items[1]!["count"] as { value: unknown }).value, 5);
    assert.equal((items[0]!["count"] as { value: unknown }).value, 1, "兄弟元素不受影响");
    // 元素结构错型拒写
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C1001.items[0].count", op: "=", value: "x" }], deps),
      /类型错配/,
    );
    // 元素未声明字段拒写
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C1001.items[0].ghost", op: "=", value: 1 }], deps),
      /不可解析/,
    );
  });

  it("[*] 通配 / 非数组对象整体 / 缺下标 = 拒写", () => {
    const truth = makeTruth();
    const deps = arrayDeps();
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C1001.items[*].count", op: "=", value: 1 }], deps),
      /\[\*\] 通配/,
    );
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C1001.items", op: "=", value: { "0": { count: 1 } } }], deps),
      /必须是数组/,
    );
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C1001.items.count", op: "=", value: 1 }], deps),
      /需要 \[数字\] 或 \[\*\] 下标/,
    );
  });
});

describe("角色绝对路径（无 vars 层）与存储适配", () => {
  /** 角色根声明：作者 stats 子树 + 框架字段由系统声明分支并入。 */
  const TEMPLATE = parseVarsTemplate({
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        stats: {
          children: {
            HP: { children: { current: "number", max: "number" } },
            items: { array: { children: { count: "number" } } },
          },
        },
      },
    },
  });
  const DEPS = {
    template: TEMPLATE,
    registeredNames: new Set<string>(),
    categories: {},
    progression: null,
  };

  function truthWithStats(): TruthStores {
    return {
      world: new WorldStore(buildWorldTree(0)),
      sys: new SysStore(buildSysFile({})),
      characters: CharactersStore.fromManifests(
        [
          buildManifest({
            id: "C0",
            name: "玩家",
            isPlayer: true,
            timer: 0,
            vars: { stats: { HP: { current: 3, max: 10 } } },
          }),
        ],
        0,
        TEMPLATE.characterVars,
      ),
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom([]),
      promptsStore: buildPromptsStore(),
    };
  }

  it("作者变量：characters.C0.stats.HP.current 落到 vars.stats.HP.current（读回验证 + 规范路径可逆）", () => {
    const truth = truthWithStats();
    const changes = applyVarDeltas(
      truth,
      [{ path: "characters.C0.stats.HP.current", op: "+=", value: 4 }],
      DEPS,
    );
    const vars = truth.characters.get("C0").vars as Record<string, any>;
    assert.equal(vars["stats"].HP.current.value, 7);
    assert.deepEqual(changes.map((c) => c.path), ["characters.C0.stats.HP.current"]);
    truth.characters.revertChange(changes[0]!);
    assert.equal((truth.characters.get("C0").vars as Record<string, any>)["stats"].HP.current.value, 3);
  });

  it("框架字段：typed 字段经写入口落 CharacterState，作者变量落 vars 子树", () => {
    const truth = truthWithStats();
    truth.characters.writeRaw("C0", "timer", { value: 120, tags: [] });
    assert.equal(truth.characters.get("C0").timer, 120);
    assert.equal((truth.characters.get("C0").vars as Record<string, any>)["timer"], undefined, "typed 字段不进 vars 子树");
    truth.characters.writeRaw("C0", "stats.HP.current", { value: 9, tags: [] });
    assert.equal((truth.characters.get("C0").vars as Record<string, any>)["stats"].HP.current.value, 9);
  });

  it("写路径拒绝通配与旧 vars 层；world.time 拒写", () => {
    const truth = truthWithStats();
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C0.stats.items[*].count", op: "=", value: 1 }], DEPS),
      /\[\*\] 通配/,
    );
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "characters.C0.vars.stats.HP.current", op: "=", value: 1 }], DEPS),
      /vars/,
    );
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "world.time.clock", op: "=", value: 1 }], DEPS),
      /world\.time/,
    );
  });
});

// ---------------------------------------------------------------------------
// GM delta 写作者分叉：系统沿途容器/数组/时间容器下的作者字段走作者声明策略
// ---------------------------------------------------------------------------

describe("GM delta 写作者分叉", () => {
  it("location.region / level.realm / relations[0].favor 与 world.time.season 可写；时间锚不动", () => {
    const raw = {
      world: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.world.children,
          time: { children: { season: "string" } },
        },
      },
      character: {
        children: {
          ...TEST_VARS_TEMPLATE_RAW.character.children,
          location: { children: { level: "number", region: "string" } },
          level: { children: { realm: "string" } },
          relations: { array: { children: { favor: "number" } } },
        },
      },
      types: TEST_VARS_TEMPLATE_RAW.types,
    };
    const template = parseVarsTemplate(raw);
    const characters = CharactersStore.fromManifests(
      [
        {
          id: "C0", name: "玩家", isPlayer: true, timer: 0,
          location: { name: "loc_A", level: 1 }, relations: [{ cid: "C1001" }], vars: { attachtags: [] },
        },
        { id: "C1001", name: "甲", timer: 0, location: { name: "loc_A", level: 1 }, vars: { attachtags: [] } },
      ].map(buildManifest),
      0,
      template.characterVars,
      template.character,
    );
    const truth: TruthStores = {
      world: new WorldStore(buildWorldTree()),
      sys: new SysStore(buildSysFile({ varsTemplate: raw })),
      characters,
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom([]),
      promptsStore: buildPromptsStore(),
    };
    const deps = varWriteDepsOf(parseSys(truth.sys.saveData()), new Set(Object.keys(truth.characters.all())));
    applyVarDeltas(
      truth,
      [
        { path: "characters.C0.location.region", op: "=", value: "北境" },
        { path: "characters.C0.level.realm", op: "=", value: "筑基" },
        { path: "characters.C0.relations.0.favor", op: "=", value: 5 },
        { path: "world.time.season", op: "=", value: "春" },
      ],
      deps,
    );
    const tree = truth.characters.tree("C0") as Record<string, any>;
    assert.equal(tree["location"]["region"].value, "北境");
    assert.equal(tree["level"]["realm"].value, "筑基");
    assert.equal(tree["relations"][0]["favor"].value, 5);
    assert.equal(((truth.world.world["time"] as Record<string, any>)["season"] as { value: unknown }).value, "春");
    assert.equal(((truth.world.world["time"] as Record<string, any>)["clock"] as { value: unknown }).value, 0);
    // 时钟仍仅程序：generic 写 world.time.clock 拒绝
    assert.throws(
      () => applyVarDeltas(truth, [{ path: "world.time.clock", op: "=", value: 3 }], deps),
      /仅程序字段.*world\.time\.clock/,
    );
  });
});

// ---------------------------------------------------------------------------
// 自定义时间单位：durations 的 span 折算到期时刻与提示词时长文案同口径
// ---------------------------------------------------------------------------

describe("自定义时间单位（timeUnits）", () => {
  it("异世界 1 天 = 1200 分钟 / 1 小时 = 100 分钟：durations 按档内 timeUnits 折算 timer", () => {
    const raw = {
      ...TEST_VARS_TEMPLATE_RAW,
      timeUnits: { y: 480000, m: 40000, d: 1200, h: 100, min: 1 },
    };
    const template = parseVarsTemplate(raw);
    const characters = CharactersStore.fromManifests(
      [
        { id: "C0", name: "玩家", isPlayer: true, timer: 0, location: { name: "loc_A", level: 1 } },
        { id: "C1001", name: "甲", timer: 0, location: { name: "loc_A", level: 1 } },
      ].map(buildManifest),
      30,
      template.characterVars,
      template.character,
    );
    const truth: TruthStores = {
      world: new WorldStore(buildWorldTree(30)),
      sys: new SysStore(buildSysFile({ varsTemplate: raw })),
      characters,
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom([]),
      promptsStore: buildPromptsStore(),
    };
    planGmAdjudication(truth, {
      seq: 1,
      pkg: adjudication({
        durations: [
          { cid: "C0", span: { h: 1 } },
          { cid: "C1001", span: { d: 1 } },
        ],
      }),
      roundCids: ["C0", "C1001"],
      allocateEventId: idAllocator(),
      rollDice: diceQueue([3, 4]),
    });
    assert.equal(truth.characters.get("C0").timer, 30 + 100, "1 小时 = 100 分钟");
    assert.equal(truth.characters.get("C1001").timer, 30 + 1200, "1 天 = 1200 分钟");
  });
});
