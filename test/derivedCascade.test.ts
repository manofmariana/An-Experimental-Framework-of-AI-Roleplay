import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import type { VarChange } from "../src/truth/varChanges.js";
import { ACTION_TYPE_CHILDREN, buildAdjudication as gmPkg } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 从动变量级联（GameSession 级出口测试）：写路径整根级联（expr 公式 + union terms +
// 结构化数组 "*" 段元素枚举）、直编回归、回溯还原、成环拒装。
// 集成基建 = SessionHarness（临时世界设定集 + fake LLM + 确定性骰子）。
// ---------------------------------------------------------------------------

/** 级联测试模板：world 域 tension = omen*2；角色 hp = max_hp - wounds；
 *  tags 池 union terms = attach ["armor"] + cid/location/channel 常驻；item 类型内
 *  load = weight*2（类型内路径以类型根为基准）。 */
const CASCADE_TEMPLATE_RAW = {
  world: {
    children: {
      omen: "number",
      tension: { valueType: "number", formula: { expr: "omen * 2", binds: { omen: "omen" } } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: { op: "union", terms: [{ attach: ["armor"] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }] },
      },
      armor: { array: { type: "item" } },
      max_hp: "number",
      wounds: "number",
      hp: { valueType: "number", formula: { expr: "max_hp - wounds", binds: { max_hp: "max_hp", wounds: "wounds" } } },
      // 基线提示词引用 private_action_catalog：模板须声明角色 actions
      actions: { array: { type: "action" } },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    item: {
      children: {
        attachtags: "string_list",
        weight: "number",
        load: { valueType: "number", formula: { expr: "weight * 2", binds: { weight: "weight" } } },
      },
    },
  },
};

const SWORD = { attachtags: ["aud"], weight: 3 };
const SHIELD = { attachtags: ["vis"], weight: 5 };

const h = new SessionHarness("airp-derived-cascade-");

const WORLD_ID = `w-cascade-${process.pid}`;
h.setupWorld(
  WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    {
      id: "C1001",
      name: "甲",
      location: "loc_A",
      timer: 0,
      vars: { max_hp: 100, wounds: 0, armor: [SWORD, SHIELD] },
    },
  ],
  { varsTemplate: CASCADE_TEMPLATE_RAW },
);

const PAUSE_AFTER_GM = { everyStep: false, beforeGm: false, afterGm: true, afterProse: false };

/** narrativity=skip 的 GM 包（durations 覆盖本轮行动者——命中评估不消费骰子）。 */
function gmSkip(deltas: Record<string, unknown>[]): Record<string, unknown> {
  return gmPkg({
    narrativity: "skip",
    deltas,
    durations: [
      { cid: "C0", span: { min: 5 } },
      { cid: "C1001", span: { min: 5 } },
    ],
  });
}

function makeSession(tag: string, gm: Record<string, unknown>[]): { session: GameSession; runId: string } {
  const runId = `run-cascade-${tag}-${process.pid}`;
  const session = h.makeSession(runId, WORLD_ID, {
    // 先攻 2 枚 + 每 GM 步 fortune 4 枚（统一填 50，富余无害）
    dice: [5, 20, ...Array<number>(40).fill(50)],
    gmIntervalCycles: 1,
    gm,
  });
  session.setPauseOptions(PAUSE_AFTER_GM);
  return { session, runId };
}

/** 跑一轮到 GM 步停（C1001 行动 → 玩家输入 → GM 结算）。 */
async function runGmStep(session: GameSession): Promise<void> {
  await session.continuePipeline();
  await session.handlePlayerInput("玩家行动");
}

/** 当前步（= 刚停的 GM 步）effects 段变更记录（读档内 sys.json 的 pipeline 分支）。 */
function currentEffects(runId: string): VarChange[] {
  const raw = JSON.parse(h.runFile(runId, "sys.json")) as {
    pipeline: { current: { changes?: { effects?: VarChange[] } } | null };
  };
  return raw.pipeline.current?.changes?.effects ?? [];
}

function varsOf(session: GameSession, cid: string): Record<string, unknown> {
  return h.charState(session, cid).vars as Record<string, unknown>;
}

function valueOf(node: unknown): unknown {
  return (node as { value: unknown }).value;
}

describe("从动级联：union 装备穿脱 + 结构化数组元素枚举", () => {
  it("初始池 = 装备 attachtags ∪ cid/location/channel；GM delta 脱一件 → 池同步移除；穿回 → 恢复", async () => {
    const { session, runId } = makeSession("equip", [
      gmSkip([{ path: "characters.C1001.armor", op: "=", value: [SWORD] }]),
    ]);
    // 装配物化：池 = 自身 attachtags（空）∪ armor 子树（两件装备）∪ 常驻系统项
    assert.deepEqual(valueOf(varsOf(session, "C1001")["has_tag"]), ["aud", "vis", "C1001", "loc_A"]);

    // 脱掉一件：池同步移除 vis；armor[0].load 经 "*" 枚举重算（weight 3 → 6）
    await runGmStep(session);
    assert.deepEqual(valueOf(varsOf(session, "C1001")["has_tag"]), ["aud", "C1001", "loc_A"]);
    const armor = varsOf(session, "C1001")["armor"] as Record<string, unknown>[];
    assert.equal(valueOf(armor[0]?.["load"]), 6);
    const effects = currentEffects(runId);
    const pool = effects.find((c) => c.path === "characters.C1001.has_tag");
    assert.ok(pool, "池重算追加 VarChange");
    assert.deepEqual(pool.after, { value: ["aud", "C1001", "loc_A"], tags: [] });
    assert.deepEqual(pool.before, { value: ["aud", "vis", "C1001", "loc_A"], tags: [] });
    const load = effects.find((c) => c.path === "characters.C1001.armor.0.load");
    assert.ok(load, "数组内从动末端经元素枚举重算");
    assert.deepEqual(load.after, { value: 6, tags: [] });

    // 穿回：池恢复并集；armor[1].load 物化（weight 5 → 10）
    h.llm.gmQueue.push(
      gmSkip([{ path: "characters.C1001.armor", op: "=", value: [SWORD, SHIELD] }]),
    );
    await runGmStep(session);
    assert.deepEqual(valueOf(varsOf(session, "C1001")["has_tag"]), ["aud", "vis", "C1001", "loc_A"]);
    const armor2 = varsOf(session, "C1001")["armor"] as Record<string, unknown>[];
    assert.equal(valueOf(armor2[1]?.["load"]), 10);
  });

  it("GM delta 走 `键[数字]` 下标语法写数组元素末端", async () => {
    const { session } = makeSession("index-write", [
      gmSkip([{ path: "characters.C1001.armor[1].weight", op: "=", value: 9 }]),
    ]);
    await runGmStep(session);
    const armor = varsOf(session, "C1001")["armor"] as Record<string, unknown>[];
    assert.equal(valueOf(armor[1]?.["weight"]), 9);
    assert.equal(valueOf(armor[1]?.["load"]), 18, "元素内从动末端随下标写级联");
  });
});

describe("从动级联：expr 公式", () => {
  it("GM delta 写 wounds/omen → hp/tension 同 commit 重算，VarChange 齐", async () => {
    const { session, runId } = makeSession("expr", [
      gmSkip([
        { path: "characters.C1001.wounds", op: "+=", value: 10 },
        { path: "world.omen", op: "=", value: 5 },
      ]),
    ]);
    await runGmStep(session);
    assert.equal(valueOf(varsOf(session, "C1001")["hp"]), 90);
    assert.equal(valueOf(h.worldVars(session)["tension"]), 10);
    const effects = currentEffects(runId);
    const hp = effects.find((c) => c.path === "characters.C1001.hp");
    assert.ok(hp, "hp 级联追加 VarChange");
    assert.deepEqual(hp.before, { value: 100, tags: [] }, "装配初算已物化基线（max_hp 100 - wounds 0）");
    assert.equal(hp.before_exists, undefined, "before 存在（装配初算已物化）");
    assert.deepEqual(hp.after, { value: 90, tags: [] });
    const tension = effects.find((c) => c.path === "world.tension");
    assert.ok(tension, "world 域从动末端级联追加 VarChange");
    assert.deepEqual(tension.after, { value: 10, tags: [] });
  });

  it("直编把从动值改成任意值 → commit 后回归计算值", async () => {
    const { session } = makeSession("direct", [
      gmSkip([{ path: "characters.C1001.wounds", op: "+=", value: 10 }]),
    ]);
    await runGmStep(session);
    assert.equal(valueOf(varsOf(session, "C1001")["hp"]), 90, "前置：hp 已级联物化");

    // wire = 单树：作者/从动末端直接在树根上
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    characters["C1001"]!["hp"] = { value: 999, tags: [] };
    session.applyDirectEdit({ characters });
    assert.equal(valueOf(varsOf(session, "C1001")["hp"]), 90, "直编的从动值回归 max_hp - wounds");
  });

  it("触发过级联的步 rollback → 从动末端随 changes 反转还原", async () => {
    const { session } = makeSession("rollback", [
      gmSkip([
        { path: "characters.C1001.wounds", op: "+=", value: 10 },
        { path: "world.omen", op: "=", value: 5 },
      ]),
    ]);
    await runGmStep(session);
    assert.equal(session.pipelineInfo.seq, 3, "前置：seq1 C1001 / seq2 玩家 / seq3 GM");
    assert.equal(valueOf(varsOf(session, "C1001")["hp"]), 90);

    session.rollbackTo(2);
    assert.deepEqual(varsOf(session, "C1001")["hp"], { value: 100, tags: [] }, "级联物化的 hp 随回溯恢复到装配初算基线");
    assert.equal(valueOf(varsOf(session, "C1001")["wounds"]), 0);
    assert.equal(h.worldVars(session)["tension"], undefined, "world 域级联末端随回溯删除");
    assert.equal(h.worldVars(session)["omen"], undefined);
  });
});

describe("从动依赖成环", () => {
  it("模板 A↔B 互相依赖 → 装配拒装（消息带环路径）", () => {
    const cyclicId = `w-cascade-cyclic-${process.pid}`;
    h.setupWorld(
      cyclicId,
      [
        { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
        { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
      ],
      {
        varsTemplate: {
          world: { children: {} },
          character: {
            children: {
              attachtags: "string_list",
              has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              a: { valueType: "number", formula: { expr: "b + 1", binds: { b: "b" } } },
              b: { valueType: "number", formula: { expr: "a + 1", binds: { a: "a" } } },
            },
          },
        },
      },
    );
    assert.throws(
      () => h.makeSession(`run-cascade-cyclic-${process.pid}`, cyclicId, { dice: [5, 20], gm: [] }),
      /从动变量依赖成环/,
    );
  });
});

// ---------------------------------------------------------------------------
// 数值规则扫描（scan 绑定）：世界包 effects.json 提供规则，items[*].effects 文本按
// stat 目标/运算符/条件过滤后聚合到 stats.HP.max（base = stats.HP.origin）。
// ---------------------------------------------------------------------------

/** 规则：`HP+10` / `HP*1.5` / `HP+10[tier>5]`（可选条件组）。 */
const SCAN_PATTERN = String.raw`(?<stat>[A-Za-z]+)\s*(?<op>[+\-*/])\s*(?<value>\d+(?:\.\d+)?)(?:\[(?<cond>[^\]]+)\])?`;

const SCAN_WORLD_ID = `w-scan-${process.pid}`;

const SCAN_TEMPLATE_RAW = {
  world: { children: {} },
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
      tier: "number",
      stats: {
        children: {
          HP: {
            children: {
              origin: "number",
              max: {
                valueType: "number",
                formula: {
                  expr: "hp",
                  binds: {
                    hp: {
                      scan: {
                        source: ["items[*].effects"],
                        pattern: "stat_mod",
                        target: "HP",
                        base: "stats.HP.origin",
                      },
                    },
                    tier: "tier",
                  },
                },
              },
            },
          },
        },
      },
      items: { array: { children: { label: "string", effects: "string" } } },
      // 基线提示词引用 private_action_catalog：模板须声明角色 actions
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

h.setupWorld(
  SCAN_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    {
      id: "C1001",
      name: "甲",
      location: "loc_A",
      timer: 0,
      vars: { attachtags: [], tier: 7, stats: { HP: { origin: 100 } } },
    },
  ],
  { varsTemplate: SCAN_TEMPLATE_RAW, effects: { patterns: { stat_mod: { regex: SCAN_PATTERN } } } },
);

function makeScanSession(tag: string, gm: Record<string, unknown>[]): { session: GameSession; runId: string } {
  const runId = `run-scan-${tag}-${process.pid}`;
  const session = h.makeSession(runId, SCAN_WORLD_ID, {
    dice: [5, 20, ...Array<number>(40).fill(50)],
    gmIntervalCycles: 1,
    gm,
  });
  session.setPauseOptions(PAUSE_AFTER_GM);
  return { session, runId };
}

/** stats.HP.max 的当前值（尚未物化 = undefined）。 */
function hpMax(session: GameSession): unknown {
  const stats = varsOf(session, "C1001")["stats"] as Record<string, Record<string, unknown>> | undefined;
  const max = stats?.["HP"]?.["max"];
  return max === undefined ? undefined : valueOf(max);
}

/** items 整体写入 delta（元素 = {label, effects}）。 */
function itemsDelta(value: Record<string, unknown>[]): Record<string, unknown> {
  return { path: "characters.C1001.items", op: "=", value };
}

describe("数值规则扫描级联：scan 绑定经 items[*].effects 重算", () => {
  it("sum：写入 / 追加乘法 / 删除触发同 commit 重算；回溯与历史一致", async () => {
    const { session, runId } = makeScanSession("sum", [
      gmSkip([itemsDelta([{ label: "剑", effects: "HP+10" }])]),
    ]);
    await runGmStep(session);
    assert.equal(hpMax(session), 110, "(100+10)");
    const firstSeq = session.pipelineInfo.seq;
    const maxChange = currentEffects(runId).find(
      (c) => c.path === "characters.C1001.stats.HP.max",
    );
    assert.ok(maxChange, "scan 从动末端在同一 commit 物化");
    assert.deepEqual(maxChange.after, { value: 110, tags: [] });

    // 追加乘法碎片：先按序作用加减、再作用乘除 → (100+10)*1.5
    h.llm.gmQueue.push(
      gmSkip([
        itemsDelta([
          { label: "剑", effects: "HP+10" },
          { label: "护符", effects: "HP*1.5" },
        ]),
      ]),
    );
    await runGmStep(session);
    assert.equal(hpMax(session), 165);

    // 删光条目：空贡献 = base
    h.llm.gmQueue.push(gmSkip([itemsDelta([])]));
    await runGmStep(session);
    assert.equal(hpMax(session), 100);

    // 回溯到第一个 GM 步：字段值与当时一致
    session.rollbackTo(firstSeq);
    assert.equal(hpMax(session), 110);
    const items = varsOf(session, "C1001")["items"] as Record<string, unknown>[];
    assert.equal(valueOf(items[0]?.["effects"]), "HP+10");
  });

  it("条件表达式：为真则贡献，为假不生效", async () => {
    const { session } = makeScanSession("cond", [
      gmSkip([itemsDelta([{ label: "剑", effects: "HP+10[tier>5]" }])]),
    ]);
    await runGmStep(session);
    assert.equal(hpMax(session), 110, "tier=7 > 5 → 条件为真");

    h.llm.gmQueue.push(gmSkip([{ path: "characters.C1001.tier", op: "=", value: 3 }]));
    await runGmStep(session);
    assert.equal(hpMax(session), 100, "tier=3 → 条件为假，该碎片不贡献");
  });

  it("条件引用未定义变量 = 整步拒绝、存档不变", async () => {
    const { session, runId } = makeScanSession("cond-err", [
      gmSkip([itemsDelta([{ label: "剑", effects: "HP+10[missing>5]" }])]),
    ]);
    await assert.rejects(runGmStep(session), /变量 "missing" 未提供/);
    assert.equal(hpMax(session), 100, "拒绝后从动末端保持装配初算基线（origin 100）");
    assert.equal(varsOf(session, "C1001")["items"], undefined, "写入未落账");
    const saved = JSON.parse(h.runFile(runId, "characters.json")) as {
      characters: Record<string, Record<string, unknown>>;
    };
    const savedTree = saved.characters["C1001"]!;
    assert.equal(savedTree["items"], undefined, "存档内无本次写入");
    const savedHp = (savedTree["stats"] as Record<string, Record<string, unknown>>)["HP"]!;
    assert.deepEqual(savedHp["max"], { value: 100, tags: [] }, "存档保持装配初算基线，无本次写入影响");
  });
});

// ---------------------------------------------------------------------------
// 从动求值作用域：系统字段与只读 time（公式 binds 走合并后的声明根）
// max = origin + level.current；clock2 = time.clock * 2 与 season_copy = time.season 后缀
// （time 依赖模板公式：角色根读 world 级联后的 world.time 分叉）。
// tags 池 union terms 含 upgradable/has_bonus sys 项（池由级联维护，无专用刷新通道）。
// ---------------------------------------------------------------------------

const SCOPE_WORLD_ID = `w-cascade-scope-${process.pid}`;

const SCOPE_TEMPLATE_RAW = {
  world: {
    children: {
      // 作者挂在 world.time 下的派生分叉（从 world.time.clock 换算；角色公式可绑）
      time: {
        children: {
          season: {
            valueType: "string",
            formula: {
              expr: 'match(clock < 100, "冬", clock < 200, "春", "夏")',
              binds: { clock: "time.clock" },
            },
          },
        },
      },
    },
  },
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
      origin: "number",
      max: { valueType: "number", formula: { expr: "origin + lv", binds: { origin: "origin", lv: "level.current" } } },
      clock2: { valueType: "number", formula: { expr: "clock * 2", binds: { clock: "time.clock" } } },
      season_copy: { valueType: "string", formula: { expr: 'season + "!"', binds: { season: "time.season" } } },
      plain: { valueType: "number", formula: { expr: "origin + 1", binds: { origin: "origin" } } },
      // 基线提示词引用 private_action_catalog：模板须声明角色 actions
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

h.setupWorld(
  SCOPE_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, vars: { attachtags: [], origin: 10 } },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0, level: 2, vars: { attachtags: [], origin: 10 } },
  ],
  { varsTemplate: SCOPE_TEMPLATE_RAW },
);

/** 无 time 依赖的对照世界：模板不含 time.* 绑定（setClock 不应级联任何角色根）。 */
const NO_TIME_WORLD_ID = `w-cascade-no-time-${process.pid}`;

const NO_TIME_TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }, { sys: "cid" }] },
      },
      origin: "number",
      plain: { valueType: "number", formula: { expr: "origin + 1", binds: { origin: "origin" } } },
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

h.setupWorld(
  NO_TIME_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, vars: { attachtags: [], origin: 10 } },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0, vars: { attachtags: [], origin: 10 } },
  ],
  { varsTemplate: NO_TIME_TEMPLATE_RAW },
);

/** 会话私有 Store 访问面（程序写/时钟推进的直达通道，与生产调用同入口）。 */
interface ScopeInternals {
  characters: {
    setVars(cid: string, patch: Record<string, unknown>): VarChange[];
    writeRaw(cid: string, rest: string, value: unknown): VarChange;
  };
  world: { clock: number; setClock(to: number): VarChange[] };
}

function scopeInternals(session: GameSession): ScopeInternals {
  return session as unknown as ScopeInternals;
}

function makeScopeSession(tag: string, gm: Record<string, unknown>[] = []): { session: GameSession; runId: string } {
  const runId = `run-scope-${tag}-${process.pid}`;
  const session = h.makeSession(runId, SCOPE_WORLD_ID, {
    dice: [5, 20, ...Array<number>(40).fill(50)],
    gmIntervalCycles: 1,
    gm,
  });
  session.setPauseOptions(PAUSE_AFTER_GM);
  return { session, runId };
}

function tagNamesOf(session: GameSession, cid: string): string[] {
  const pool = varsOf(session, cid)["has_tag"] as { value: string[] };
  return pool.value;
}

describe("从动级联：求值作用域 = 投影树 + 只读 time（系统字段可绑）", () => {
  it("装配初算：max 绑 level.current、clock2 绑 time.clock；tags 池由级联合成", () => {
    const { session } = makeScopeSession("assemble");
    assert.equal(valueOf(varsOf(session, "C1001")["max"]), 12, "origin 10 + level.current 2");
    assert.equal(valueOf(varsOf(session, "C0")["max"]), 11, "origin 10 + level.current 1");
    assert.equal(valueOf(varsOf(session, "C1001")["clock2"]), 0, "time.clock = 0");
    assert.equal(valueOf(varsOf(session, "C1001")["plain"]), 11);
    assert.deepEqual(tagNamesOf(session, "C1001"), ["C1001", "loc_A"], "level 已兑现、bonus 0 = 无派生项");
  });

  it("GM delta 写 level.current / location / bonus → max 与 tags 池同 commit 重算", async () => {
    const { session, runId } = makeScopeSession("gm-delta", [
      gmSkip([
        { path: "characters.C1001.level.current", op: "=", value: 4 },
        { path: "characters.C1001.location", op: "=", value: { name: "loc_C" } },
        { path: "characters.C1001.bonus", op: "=", value: 3 },
      ]),
    ]);
    await runGmStep(session);
    assert.equal(valueOf(varsOf(session, "C1001")["max"]), 14, "程序/通用写后按新 level.current 重算");
    assert.deepEqual(
      tagNamesOf(session, "C1001"),
      ["C1001", "loc_C", "upgrade", "bonus"],
      "地点更名入池；level.current > upgraded 与 bonus > 0 派生项由级联维护（无 refreshTagsPool）",
    );
    assert.ok(!tagNamesOf(session, "C1001").includes("loc_A"), "旧地点名出池");
    const effects = currentEffects(runId);
    const maxChange = effects.find((c) => c.path === "characters.C1001.max");
    assert.ok(maxChange, "级联结果在同一 commit 的 effects 段");
    assert.deepEqual(maxChange.before, { value: 12, tags: [] });
    assert.deepEqual(maxChange.after, { value: 14, tags: [] });
  });

  it("程序写（setVars：升级账本/发点）→ max 重算；级联写回不产生二次级联", () => {
    const { session } = makeScopeSession("program");
    const internals = scopeInternals(session);
    const changes = internals.characters.setVars("C1001", { level: { current: 5, upgraded: 1 }, bonus: 2 });
    assert.equal(valueOf(varsOf(session, "C1001")["max"]), 15, "level.current 5 → 10 + 5");
    assert.deepEqual(tagNamesOf(session, "C1001"), ["C1001", "loc_A", "upgrade", "bonus"]);
    assert.equal(changes.filter((c) => c.path === "characters.C1001.max").length, 1, "派生值写回只出现一次");
    assert.equal(changes.filter((c) => c.path === "characters.C1001.has_tag").length, 1, "池写回只出现一次（无递归级联）");

    // 处理完等级、花光点数 → 两个派生项都出池（同一级联维护进/出）
    const cleared = internals.characters.setVars("C1001", { level: { current: 5, upgraded: 5 }, bonus: 0 });
    assert.deepEqual(tagNamesOf(session, "C1001"), ["C1001", "loc_A"], "upgrade / bonus TAG 出池");
    assert.ok(cleared.some((c) => c.path === "characters.C1001.has_tag"), "出池同样追加池 VarChange");
  });

  it("直编改 level.current（含把从动 max 改成脏值）→ 级联回归计算值", () => {
    const { session } = makeScopeSession("direct");
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    const c1001 = characters["C1001"]!;
    (c1001["level"] as { current: { value: number } }).current.value = 7;
    c1001["max"] = { value: 999, tags: [] };
    session.applyDirectEdit({ characters });
    assert.equal(valueOf(varsOf(session, "C1001")["max"]), 17, "direct edit 后 max 回归 origin + level.current");
  });

  it("setClock 推进时钟：先级联 world（time.* 扩展分叉）再级联角色根；时钟未变不重算", () => {
    const { session } = makeScopeSession("clock");
    const internals = scopeInternals(session);
    assert.equal(valueOf(varsOf(session, "C1001")["clock2"]), 0, "time.clock = 0");
    assert.equal(valueOf(varsOf(session, "C1001")["season_copy"]), "冬!", "起始时钟落在冬（world.time.season）");

    const changes = internals.world.setClock(180);
    assert.equal(valueOf(varsOf(session, "C1001")["clock2"]), 360, "time.clock = 180 → clock2 = 360");
    assert.equal(valueOf(varsOf(session, "C1001")["season_copy"]), "春!", "角色根看到 world 级联后的 time.season");
    assert.equal(valueOf(varsOf(session, "C0")["clock2"]), 360, "同一模板的角色根都声明了 time 依赖");
    assert.ok(changes.some((c) => c.path === "characters.C1001.clock2"), "时间依赖角色根产出 VarChange");
    assert.ok(changes.some((c) => c.path === "world.time.season"), "world 根先因子时钟重算派生分叉");

    // 时钟未变（写入同一分钟）= 角色根不重算：低层制造的脏值保持
    internals.characters.writeRaw("C1001", "clock2", { value: 99, tags: [] });
    internals.world.setClock(180);
    assert.equal(valueOf(varsOf(session, "C1001")["clock2"]), 99, "时钟未变 → 角色根不重算");
  });

  it("没有 time 依赖的角色根不重算（模板无 time.* 绑定：changes 对比）", () => {
    const runId = `run-scope-notime-${process.pid}`;
    const session = h.makeSession(runId, NO_TIME_WORLD_ID, { dice: [5, 20], gmIntervalCycles: 3 });
    const internals = scopeInternals(session);
    // 低层写回不触发级联：制造一个「只有重算才能修正」的脏值
    internals.characters.writeRaw("C1001", "plain", { value: 99, tags: [] });
    const changes = internals.world.setClock(180);
    assert.equal(valueOf(varsOf(session, "C1001")["plain"]), 99, "无 time 依赖的角色根不重算");
    assert.ok(!changes.some((c) => c.path.startsWith("characters.")), "changes 不含任何角色路径");
  });
});

// ---------------------------------------------------------------------------
// 键值映射（map）：会话级写入 / 动态键自动物化 / 元素内从动级联 / 回溯
// ---------------------------------------------------------------------------

const MAP_WORLD_ID = `w-map-${process.pid}`;

/** 会话级映射模板：resources 开放动态键（元素 = origin / max 从动）。 */
const MAP_SESSION_TEMPLATE_RAW = {
  world: { children: {} },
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
      resources: { map: { type: "resource" } },
      actions: { array: { type: "action" } },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    resource: {
      children: {
        origin: "number",
        max: { valueType: "number", formula: { expr: "origin", binds: { origin: "origin" } } },
      },
    },
  },
};

h.setupWorld(
  MAP_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    {
      id: "C1001",
      name: "甲",
      location: "loc_A",
      timer: 0,
      vars: { resources: { HP: { origin: 100 } } },
    },
  ],
  { varsTemplate: MAP_SESSION_TEMPLATE_RAW },
);

describe("键值映射：动态键自动物化、元素内从动级联与回溯", () => {
  it("装配期物化已有动态键的从动末端；GM delta 写新动态键自动建容器并按元素结构级联", async () => {
    const runId = `run-map-${process.pid}`;
    const session = h.makeSession(runId, MAP_WORLD_ID, {
      dice: [5, 20, ...Array<number>(40).fill(50)],
      gmIntervalCycles: 1,
      gm: [gmSkip([{ path: "characters.C1001.resources.MP.origin", op: "=", value: 50 }])],
    });
    session.setPauseOptions(PAUSE_AFTER_GM);
    const resourcesOf = (): Record<string, Record<string, unknown>> =>
      varsOf(session, "C1001")["resources"] as Record<string, Record<string, unknown>>;

    // 装配初算：HP 元素内的从动末端 max 已物化为 100
    assert.equal(valueOf(resourcesOf()["HP"]?.["max"]), 100);

    await runGmStep(session);
    assert.equal(valueOf(resourcesOf()["MP"]?.["origin"]), 50, "未存在的动态键自动物化");
    assert.equal(valueOf(resourcesOf()["MP"]?.["max"]), 50, "该键下的元素从动独立级联");
    assert.equal(valueOf(resourcesOf()["HP"]?.["max"]), 100, "别的动态键不受影响");
    const effects = currentEffects(runId);
    assert.ok(
      effects.find((c) => c.path === "characters.C1001.resources.MP.origin"),
      "写入产生 VarChange",
    );
    assert.ok(
      effects.find((c) => c.path === "characters.C1001.resources.MP.max"),
      "元素从动级联产生 VarChange",
    );

    // 回溯该 GM 步：整个动态键随 before_exists=false 的变更删除
    session.rollbackTo(2);
    assert.equal(resourcesOf()["MP"], undefined, "回溯删除新增动态键");
    assert.equal(valueOf(resourcesOf()["HP"]?.["origin"]), 100, "既有动态键保留");
  });
});

// ---------------------------------------------------------------------------
// 标量从动：string / boolean 末端（match / if / 比较归真）与元素结构内类型收口
// ---------------------------------------------------------------------------

const SCALAR_TEMPLATE_RAW = {
  world: {
    children: {
      prof: "number",
      realm: "string",
      hp: "number",
      is_ready: "boolean",
      level: "number",
      title: {
        valueType: "string",
        formula: {
          expr: 'match(prof >= 100 && realm == "金丹", "大成", prof >= 50, "熟练", "入门")',
          binds: { prof: "prof", realm: "realm" },
        },
      },
      label: {
        valueType: "string",
        formula: { expr: 'realm + "·" + title', binds: { realm: "realm", title: "title" } },
      },
      alive: { valueType: "boolean", formula: { expr: "hp > 0", binds: { hp: "hp" } } },
      ready: {
        valueType: "boolean",
        formula: { expr: "is_ready && level >= 5", binds: { is_ready: "is_ready", level: "level" } },
      },
      slots: {
        array: {
          children: {
            score: "number",
            grade: {
              valueType: "string",
              formula: { expr: 'if(score >= 10, "上", "下")', binds: { score: "score" } },
            },
            pass: { valueType: "boolean", formula: { expr: "score >= 10", binds: { score: "score" } } },
          },
        },
      },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: { op: "union", terms: [{ attach: [] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }] },
      },
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

const SCALAR_WORLD_ID = `w-scalar-${process.pid}`;
h.setupWorld(
  SCALAR_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
  ],
  {
    varsTemplate: SCALAR_TEMPLATE_RAW,
    world: {
      prof: 120,
      realm: "金丹",
      hp: 10,
      is_ready: true,
      level: 5,
      slots: [{ score: 12 }, { score: 3 }],
    },
  },
);

describe("从动级联：string / boolean 末端（多态表达式 + 元素枚举）", () => {
  it("装配期物化 string / boolean 从动末端；GM delta 写依赖 → 同 commit 级联重算", async () => {
    const runId = `run-scalar-${process.pid}`;
    const gm = [
      gmSkip([
        { path: "world.prof", op: "=", value: 60 },
        { path: "world.hp", op: "=", value: 0 },
        { path: "world.is_ready", op: "=", value: false },
        { path: "world.slots[1].score", op: "=", value: 20 },
      ]),
    ];
    const session = h.makeSession(runId, SCALAR_WORLD_ID, {
      dice: [5, 20, ...Array<number>(40).fill(50)],
      gmIntervalCycles: 1,
      gm,
    });
    session.setPauseOptions(PAUSE_AFTER_GM);
    const worldVars = (): Record<string, unknown> => h.worldVars(session);

    // 装配初算：match 命中最长分支；label 依赖 title（拓扑序在前）
    assert.equal(valueOf(worldVars()["title"]), "大成");
    assert.equal(valueOf(worldVars()["label"]), "金丹·大成");
    assert.equal(valueOf(worldVars()["alive"]), true, "hp > 0 数值结果归真为 boolean");
    assert.equal(valueOf(worldVars()["ready"]), true);
    const slots = (): Record<string, unknown>[] => worldVars()["slots"] as Record<string, unknown>[];
    assert.equal(valueOf(slots()[0]?.["grade"]), "上");
    assert.equal(valueOf(slots()[0]?.["pass"]), true);
    assert.equal(valueOf(slots()[1]?.["grade"]), "下");
    assert.equal(valueOf(slots()[1]?.["pass"]), false);

    await runGmStep(session);
    assert.equal(valueOf(worldVars()["title"]), "熟练", "match 条件变化 → 命中下一分支");
    assert.equal(valueOf(worldVars()["label"]), "金丹·熟练");
    assert.equal(valueOf(worldVars()["alive"]), false);
    assert.equal(valueOf(worldVars()["ready"]), false);
    assert.equal(valueOf(slots()[1]?.["score"]), 20);
    assert.equal(valueOf(slots()[1]?.["grade"]), "上", "元素内 string 从动末端随下标写重算");
    assert.equal(valueOf(slots()[1]?.["pass"]), true);

    const effects = currentEffects(runId);
    const title = effects.find((c) => c.path === "world.title");
    assert.ok(title, "string 从动末端级联追加 VarChange");
    assert.deepEqual(title.after, { value: "熟练", tags: [] });
    const pass = effects.find((c) => c.path === "world.slots.1.pass");
    assert.ok(pass, "元素内 boolean 从动末端级联追加 VarChange");
    assert.deepEqual(pass.after, { value: true, tags: [] });
  });
});

// ---------------------------------------------------------------------------
// 实例级 formula：JSON 纯净保存、存盘/续档往返、续档后继续级联
// ---------------------------------------------------------------------------

const ROUNDTRIP_WORLD_ID = `w-roundtrip-${process.pid}`;
const ROUNDTRIP_TEMPLATE_RAW = {
  world: { children: { base: "number", derived: "number" } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }, { sys: "cid" }] },
      },
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};
h.setupWorld(
  ROUNDTRIP_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
  ],
  {
    varsTemplate: ROUNDTRIP_TEMPLATE_RAW,
    world: {
      base: 2,
      derived: { value: 0, tags: [], formula: { expr: "base + 1", binds: { base: "base" } } },
    },
  },
);

describe("实例级 formula：JSON 往返与续档后仍驱动级联", () => {
  it("formula 以原始声明随树落盘；JSON 克隆/续档后继续按同一公式重算", () => {
    const runId = `run-roundtrip-${process.pid}`;
    const session = h.makeSession(runId, ROUNDTRIP_WORLD_ID, { dice: [5, 20], gmIntervalCycles: 3 });
    const world = h.worldVars(session) as Record<string, any>;
    assert.equal(valueOf(world["derived"]), 3, "装配级联：base 2 + 1");
    const originalFormula = { expr: "base + 1", binds: { base: "base" } };
    assert.deepEqual(world["derived"].formula, originalFormula, "树节点只存 JSON 纯净原始声明");

    // JSON 往返（落盘/克隆/回溯同口径）：formula 原样保留
    const clone = JSON.parse(JSON.stringify(world)) as Record<string, any>;
    assert.deepEqual(clone["derived"].formula, originalFormula);
    const persisted = JSON.parse(h.runFile(runId, "world.json")) as { world: Record<string, any> };
    assert.deepEqual(persisted.world["derived"].formula, originalFormula, "存盘副本携带原始 formula");

    // 续档（重新 normalize + 全量级联）：原始 formula 重新编译成功
    const resumed = h.resumeSession(runId);
    assert.equal(valueOf((h.worldVars(resumed) as Record<string, any>)["derived"]), 3);

    // 直编改依赖值：续档后的实例 formula 仍参与级联
    const edit = JSON.parse(JSON.stringify(h.worldVars(resumed))) as Record<string, any>;
    edit["base"] = { value: 10, tags: [] };
    resumed.applyDirectEdit({ world: edit });
    const after = h.worldVars(resumed) as Record<string, any>;
    assert.equal(valueOf(after["derived"]), 11, "base 10 + 1");
    assert.deepEqual(after["derived"].formula, originalFormula, "级联写回保留实例 formula");
  });
});

// ---------------------------------------------------------------------------
// 多历法：world.calendars[] 实例公式（含负年份）随时钟级联
// ---------------------------------------------------------------------------

const CALENDARS_WORLD_ID = `w-calendars-${process.pid}`;
const calendarElement = (name: string, expr: string): Record<string, unknown> => ({
  name: { value: name, tags: [] },
  T: [],
  format: { value: "", tags: [], formula: { expr, binds: { clock: "time.clock" } } },
});
h.setupWorld(
  CALENDARS_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
  ],
  {
    world: {
      calendars: [
        calendarElement(
          "标准历",
          'floor(clock / 518400) + "年" + (floor(mod(clock, 518400) / 43200) + 1) + "月" + (floor(mod(clock, 43200) / 1440) + 1) + "日"',
        ),
        calendarElement("星落历", '(floor(clock / 518400) - 100) + "年"'),
      ],
    },
  },
);

describe("多历法：world.calendars[] 实例公式含负年份，随时钟级联重算", () => {
  it("两套历法各自按 time.clock 换算；推进时钟后 world 级联更新", () => {
    const runId = `run-calendars-${process.pid}`;
    const session = h.makeSession(runId, CALENDARS_WORLD_ID, { dice: [5, 20], gmIntervalCycles: 3 });
    const calendars = (): Record<string, any>[] => h.worldVars(session)["calendars"] as Record<string, any>[];
    assert.equal(valueOf(calendars()[0]!["format"]), "0年1月1日", "标准历原点");
    assert.equal(valueOf(calendars()[1]!["format"]), "-100年", "星落历负年份");

    const internals = scopeInternals(session);
    const clock = 518400 * 2 + 43200 * 3 + 1440 * 5;
    const changes = internals.world.setClock(clock);
    assert.equal(valueOf(calendars()[0]!["format"]), "2年4月6日", "标准历随时钟重算");
    assert.equal(valueOf(calendars()[1]!["format"]), "-98年", "负年份按 floor 继续换算");
    assert.ok(
      changes.some((change) => change.path === "world.calendars.0.format"),
      "world 根级联产出历法 VarChange",
    );
    assert.ok(changes.some((change) => change.path === "world.calendars.1.format"));
  });
});
