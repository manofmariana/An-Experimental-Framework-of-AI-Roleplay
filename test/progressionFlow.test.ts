import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { ACTION_TYPE_CHILDREN, buildAdjudication as gmPkg } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 进度同步（GameSession 级出口）：GM 授予经验 → 下一行动者步开始按曲线物化
// level.current；无配置 = 不消费；非法配置 = 装配拒载。
// ---------------------------------------------------------------------------

const PROGRESS_TEMPLATE_RAW = {
  world: { children: { omen: "number" } },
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
      exp: "number",
      stats: {
        children: {
          HP: { children: { origin: "number", max: "number", current: "number" } },
          ATKP: { children: { origin: "number", max: "number", current: "number" } },
        },
      },
      // 基线提示词引用 private_action_catalog：模板须声明角色 actions
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

const PROGRESSION = {
  expPath: "characters.{cid}.exp",
  curve: [
    { untilLevel: 10, perLevel: 10 },
    { untilLevel: 30, perLevel: 100 },
    { untilLevel: null, perLevel: 1000 },
  ],
  pointsPerLevel: 3,
  downgrade: "keep",
  // 本文件只测"加点"闭环；技能线另有 skillFlow.test.ts（skillOptions:0 = 不做技能流程）
  skillOptions: 0,
  allocate: {
    targets: [
      { id: "HP", label: "生命", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 1 } },
      { id: "ATKP", label: "物攻", path: "characters.{cid}.stats.ATKP.origin", mode: { kind: "fixed", value: 1 } },
    ],
  },
};

/** 纯事件式等级（无 expPath/curve）：直编 level 不被曲线物化覆盖，用于提示词门控测试。 */
const EVENT_ONLY_PROGRESSION = { pointsPerLevel: 3, downgrade: "keep", skillOptions: 0 };

const PAUSE_AFTER_GM = { everyStep: false, beforeGm: false, afterGm: true, afterProse: false };

const h = new SessionHarness("airp-progression-flow-");

/** 角色读者的 cid 类属主挂载（与 baitan 基线同口径）：门控 TAG 必须与 cid 跨级取与，不能同级取或。 */
const CID_SCOPE_VARS_TAGS = {
  world: {},
  character: { tags: [{ category: "cid", level: 1 }] },
};

function setupWorld(tag: string, progression?: unknown, opts?: { cidScope?: boolean }): string {
  const worldId = `w-progress-${tag}-${process.pid}`;
  h.setupWorld(
    worldId,
    [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true, vars: { exp: 0, stats: { HP: { origin: 1, max: 1, current: 1 }, ATKP: { origin: 1, max: 1, current: 1 } } } },
      { id: "C1001", name: "甲", location: "loc_A", timer: 0, vars: { exp: 0, stats: { HP: { origin: 1, max: 1, current: 1 }, ATKP: { origin: 1, max: 1, current: 1 } } } },
    ],
    {
      varsTemplate: PROGRESS_TEMPLATE_RAW,
      ...(progression !== undefined ? { progression } : {}),
      ...(opts?.cidScope === true ? { varsTags: CID_SCOPE_VARS_TAGS } : {}),
    },
  );
  return worldId;
}

function grantExp(exp: number): Record<string, unknown> {
  return gmPkg({
    narrativity: "skip",
    deltas: [
      { path: "characters.C0.exp", op: "=", value: exp },
      { path: "characters.C1001.exp", op: "=", value: exp },
    ],
    durations: [
      { cid: "C0", span: { min: 5 } },
      { cid: "C1001", span: { min: 5 } },
    ],
  });
}

/** 树内末端写值（直编载荷 = 单树；外壳 value 原位改，缺壳即建）。 */
function writeLeaf(tree: Record<string, unknown>, rel: string, value: unknown): void {
  const segs = rel.split(".");
  let node: Record<string, unknown> = tree;
  for (const seg of segs.slice(0, -1)) {
    const next = node[seg];
    if (next === null || typeof next !== "object" || Array.isArray(next)) node[seg] = {};
    node = node[seg] as Record<string, unknown>;
  }
  const key = segs[segs.length - 1]!;
  const cur = node[key];
  if (cur !== null && typeof cur === "object" && Object.hasOwn(cur, "value")) {
    (cur as { value: unknown }).value = value;
    return;
  }
  node[key] = { value, tags: [] };
}

function makeSession(tag: string, worldId: string, gm: Record<string, unknown>[]): GameSession {
  const session = h.makeSession(`run-progress-${tag}-${process.pid}`, worldId, {
    dice: [5, 20, ...Array<number>(40).fill(50)],
    gmIntervalCycles: 1,
    gm,
  });
  session.setPauseOptions(PAUSE_AFTER_GM);
  return session;
}

/** 跑一轮到 GM 步停（角色行动 → 玩家输入 → GM 结算）。 */
async function runGmStep(session: GameSession): Promise<void> {
  await session.continuePipeline();
  await session.handlePlayerInput("玩家行动");
}

describe("进度：等级内相对经验 → 溢出升级", () => {
  it("GM 授予经验时同一步结算溢出：升级、余数结转、发点；upgraded 不动", async () => {
    const worldId = setupWorld("xp", PROGRESSION);
    const session = makeSession("xp", worldId, [grantExp(90)]);
    await runGmStep(session);
    // 曲线 1→10 每级 10：90 经验正好升到 10 级、余 0
    assert.deepEqual(h.charState(session, "C1001").level, { current: 10, upgraded: 1 });
    assert.deepEqual(h.charState(session, "C0").level, { current: 10, upgraded: 1 });
    assert.equal((h.charState(session, "C1001").vars["exp"] as { value: number }).value, 0, "余数结转下一级");
    assert.equal(h.charState(session, "C1001").bonus, 27, "升 9 级 × 3 点");
    await session.continuePipeline();
    assert.deepEqual(h.charState(session, "C1001").level, { current: 10, upgraded: 1 }, "不再物化/不重复结算");
    const pool = (h.charState(session, "C1001").vars["has_tag"] as { value: string[] }).value;
    assert.ok(pool.includes("upgrade"), "有未处理等级 → upgrade TAG 入池");
    assert.ok(pool.includes("bonus"), "有余额 → bonus TAG 入池（两条独立）");
    const prompt = h.calls
      .filter((call) => call.agent.startsWith("character:"))
      .map((call) => call.messages.map((message) => message.content).join("\n"))
      .join("\n");
    assert.ok(prompt.includes("你有未使用的 27 点属性点数"), "余额播报随 bonus 注入角色提示词");
    assert.ok(prompt.includes("一次处理全部待处理等级"), "有未处理等级 → 升级语法段注入");
  });

  it("无 progression.json = 无升级机制：经验照存，等级不变", async () => {
    const worldId = setupWorld("off");
    const session = makeSession("off", worldId, [grantExp(90)]);
    await runGmStep(session);
    await session.continuePipeline();
    assert.deepEqual(h.charState(session, "C1001").level, { current: 1, upgraded: 1 });
    assert.equal((h.charState(session, "C1001").vars["exp"] as { value: number }).value, 90);
  });

  it("升级标记：先加点后动作，账本置位（bonus 余额、upgraded=current、余额保留但不构成升级入口）", async () => {
    const worldId = setupWorld("marker", {
      ...PROGRESSION,
      allocate: {
        targets: [{ id: "HP", label: "生命", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 2 } }],
      },
    });
    const session = makeSession("marker", worldId, [grantExp(90), grantExp(90)]);
    await runGmStep(session);
    // 同步到 10 级后进入玩家回合
    await session.continuePipeline();
    const input = JSON.stringify({
      inner: "该突破了",
      dialogue: "给我加点。",
      markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 2 }] }],
    });
    await session.handlePlayerInput(input);
    const state = h.charState(session, "C0");
    const hp = (state.vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value;
    assert.equal(hp, 5, "1 点 = +2（allocate mode fixed），投 2 点 → origin +4");
    assert.deepEqual(state.level, { current: 10, upgraded: 10 });
    assert.equal(state.bonus, 25, "9 级 × 3 点 − 2 点");
    assert.ok((state.vars["has_tag"] as { value: string[] }).value.includes("bonus"), "仍有可分配点数 → bonus TAG 保留");
    assert.ok(!(state.vars["has_tag"] as { value: string[] }).value.includes("upgrade"), "等级已处理完 → upgrade TAG 移出");
    const playerStep = session.getArchive().filter((entry) => entry.kind === "player").at(-1);
    assert.deepEqual((playerStep?.result as { upgrade?: unknown }).upgrade, {
      level: 10,
      spent: 2,
      remaining: 25,
      allocations: [{ target: "HP", points: 2, delta: 4 }],
    });
  });

  it("显式 dice 目标：逐点掷骰，rolls/delta 进入摘要且只掷一次", async () => {
    const worldId = setupWorld("dice", {
      ...PROGRESSION,
      allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", mode: { kind: "dice", expr: "1d6" } }] },
    });
    const upgradeRolls: number[] = [];
    const session = h.makeSession(`run-progress-dice-${process.pid}`, worldId, {
      gmIntervalCycles: 1,
      gm: [grantExp(90), grantExp(90)],
      // 先攻/其它公式用 d20 等面：一律 1；升级 1d6 才依序给 3、4（重复掷骰会让队列变长）
      options: {
        rollDice: (face) => {
          if (face !== 6) return 1;
          const value = upgradeRolls.length === 0 ? 3 : 4;
          upgradeRolls.push(value);
          return value;
        },
      },
    });
    session.setPauseOptions(PAUSE_AFTER_GM);
    await runGmStep(session);
    await session.continuePipeline();
    await session.handlePlayerInput(
      JSON.stringify({
        inner: "骰子加点",
        dialogue: "加点。",
        markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 2 }] }],
      }),
    );
    const state = h.charState(session, "C0");
    const hp = (state.vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value;
    assert.equal(hp, 8, "origin 1 + 1d6(3,4) = 8");
    assert.deepEqual(upgradeRolls, [3, 4], "一次升级步只消费两点骰子");
    const playerStep = session.getArchive().filter((entry) => entry.kind === "player").at(-1);
    const upgrade = (playerStep?.result as { upgrade?: { allocations: unknown[] } }).upgrade;
    assert.deepEqual(upgrade?.allocations, [{ target: "HP", points: 2, delta: 7, rolls: [3, 4] }]);
  });

  it("编辑重放：加点请求未变时复用原投掷（不重掷）", async () => {
    const worldId = setupWorld("edit-dice", {
      ...EVENT_ONLY_PROGRESSION,
      allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", mode: { kind: "dice", expr: "1d6" } }] },
    });
    const upgradeRolls: number[] = [];
    let initiativeRolls = 0;
    const session = h.makeSession(`run-progress-edit-dice-${process.pid}`, worldId, {
      gmIntervalCycles: 3,
      options: {
        // 先攻 d20 第 1 颗 20 = 玩家先手；升级 1d6 才依序给 3、4（重掷会让队列变长）
        rollDice: (face) => {
          if (face === 6) {
            const value = upgradeRolls.length === 0 ? 3 : 4;
            upgradeRolls.push(value);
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
    session.setPauseOptions({ everyStep: true, beforeGm: false, afterGm: false, afterProse: false });
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    writeLeaf(characters["C0"]!, "level.current", 5);
    writeLeaf(characters["C0"]!, "level.upgraded", 3);
    writeLeaf(characters["C0"]!, "bonus", 12);
    session.applyDirectEdit({ characters });
    const decision = JSON.stringify({
      inner: "骰子加点",
      dialogue: "加点。",
      markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 2 }] }],
    });
    const hpOrigin = (): number =>
      (h.charState(session, "C0").vars["stats"] as { HP: { origin: { value: number } } }).HP.origin.value;
    const allocations = (): unknown[] | undefined =>
      (
        session.getPipelineCurrent()?.result as
          | { upgrade?: { allocations?: unknown[] } }
          | null
          | undefined
      )?.upgrade?.allocations;

    await session.handlePlayerInput(decision);
    assert.equal(hpOrigin(), 8, "origin 1 + 1d6(3,4)");
    assert.deepEqual(allocations(), [{ target: "HP", points: 2, delta: 7, rolls: [3, 4] }]);

    session.editResult(decision);
    assert.equal(hpOrigin(), 8, "编辑同一加点请求复用原投掷");
    assert.deepEqual(allocations(), [{ target: "HP", points: 2, delta: 7, rolls: [3, 4] }]);
    assert.deepEqual(upgradeRolls, [3, 4], "原步与编辑重放合计只消费两点骰子");
  });

  it("gate 未满足：整步拒绝且错误说明未启用", async () => {
    const worldId = setupWorld("gate", {
      ...EVENT_ONLY_PROGRESSION,
      allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", gate: { minLevel: 10 } }] },
    });
    const session = makeSession("gate", worldId, []);
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    writeLeaf(characters["C0"]!, "level.current", 5);
    writeLeaf(characters["C0"]!, "level.upgraded", 1);
    writeLeaf(characters["C0"]!, "bonus", 12);
    session.applyDirectEdit({ characters });
    await session.continuePipeline();
    const before = JSON.stringify(session.getState());
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          JSON.stringify({
            inner: "未解锁",
            dialogue: "加点。",
            markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 1 }] }],
          }),
        ),
      /未启用/,
    );
    assert.equal(JSON.stringify(session.getState()), before, "失败步零副作用");
  });

  it("GM deltas 写 level.current = 第二条发点路径（等级增加才发、同级重写不重复）", async () => {
    const worldId = setupWorld("delta", { pointsPerLevel: 3, downgrade: "keep", skillOptions: 0 });
    const levelGm = (level: number): Record<string, unknown> =>
      gmPkg({
        narrativity: "skip",
        deltas: [{ path: "characters.C1001.level.current", op: "=", value: level }],
        durations: [
          { cid: "C0", span: { min: 5 } },
          { cid: "C1001", span: { min: 5 } },
        ],
      });
    const session = makeSession("delta", worldId, [levelGm(4), levelGm(4)]);
    await runGmStep(session);
    assert.deepEqual(h.charState(session, "C1001").level, { current: 4, upgraded: 1 });
    assert.equal(h.charState(session, "C1001").bonus, 9, "3 级 × 3 点（GM delta 路径同口径发点）");
    const pool = (h.charState(session, "C1001").vars["has_tag"] as { value: string[] }).value;
    assert.ok(pool.includes("upgrade"), "等级增加 → upgrade TAG 入池");
    assert.ok(pool.includes("bonus"), "等级增加发点 → bonus TAG 入池");
    await runGmStep(session);
    assert.equal(h.charState(session, "C1001").bonus, 9, "同级重写不重复发点");
  });

  it("非法加点（超池）整步拒绝且零副作用", async () => {
    const worldId = setupWorld("overdraft", PROGRESSION);
    const session = makeSession("overdraft", worldId, [grantExp(90)]);
    await runGmStep(session);
    await session.continuePipeline();
    const before = JSON.stringify(h.charState(session, "C0"));
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          JSON.stringify({
            inner: "超额",
            dialogue: "全加。",
            markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 999 }] }],
          }),
        ),
      /可分配点数不足/,
    );
    assert.equal(JSON.stringify(h.charState(session, "C0")), before, "失败步零副作用");
  });

  it("直编等级不会被经验物化覆盖（经验是等级内相对值，直编只改等级）", () => {
    const worldId = setupWorld("direct", PROGRESSION);
    const session = h.makeSession(`run-progress-direct-${process.pid}`, worldId, { dice: [5, 20], gm: [] });
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    writeLeaf(characters["C0"]!, "level.current", 2);
    writeLeaf(characters["C0"]!, "level.upgraded", 1);
    session.applyDirectEdit({ characters });
    assert.deepEqual(h.charState(session, "C0").level, { current: 2, upgraded: 1 });
    assert.equal((h.charState(session, "C0").vars["exp"] as { value: number }).value, 0, "直编等级不动经验");
  });

  it("非法配置（expPath 未声明）在装配期拒载", () => {
    const worldId = setupWorld("bad", { ...PROGRESSION, expPath: "characters.{cid}.nosuch" });
    assert.throws(
      () => h.makeSession(`run-progress-bad-${process.pid}`, worldId, { dice: [], gm: [] }),
      /未在变量模板中声明/,
    );
  });
});

// ---------------------------------------------------------------------------
// 升级入口与余额播报分离：两个系统 TAG（upgrade / bonus）、两段提示词、
// 入口只看等级差。cid 类属主挂载与 baitan 基线同口径（门控 TAG 与之跨级取与）。
// ---------------------------------------------------------------------------

describe("升级入口与余额播报（双 TAG / 两段提示词）", () => {
  /** 建会话 → 直编目标角色状态 → 跑到玩家输入前（角色步已发生，提示词可从 h.calls 取）。 */
  async function promptAfterEdit(
    tag: string,
    edit: (characters: Record<string, Record<string, unknown>>) => void,
  ): Promise<void> {
    const worldId = setupWorld(tag, EVENT_ONLY_PROGRESSION, { cidScope: true });
    const session = makeSession(tag, worldId, []);
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    edit(characters);
    session.applyDirectEdit({ characters });
    await session.continuePipeline();
  }

  function lastCharacterPrompt(): string {
    const call = h.calls.filter((item) => item.agent === "character:C1001").at(-1);
    assert.ok(call, "缺 C1001 角色调用");
    return call.messages.map((message) => message.content).join("\n");
  }

  it("bonus = 0 且无待处理等级：渲染「你没有多余的属性点」，无升级语法段", async () => {
    await promptAfterEdit("no-bonus", () => {});
    const prompt = lastCharacterPrompt();
    assert.ok(prompt.includes("你没有多余的属性点"), "无余额文案每回合注入");
    assert.ok(!prompt.includes("你有未使用的"), "无余额时不出现有余额文案");
    assert.ok(!prompt.includes("一次处理全部待处理等级"), "无待处理等级 → 无升级语法段");
  });

  it("bonus > 0 但等级已处理完：只有余额播报，不出现升级语法段", async () => {
    await promptAfterEdit("bonus-only", (characters) => {
      writeLeaf(characters["C1001"]!, "level.current", 2);
      writeLeaf(characters["C1001"]!, "level.upgraded", 2);
      writeLeaf(characters["C1001"]!, "bonus", 5);
    });
    const prompt = lastCharacterPrompt();
    assert.ok(prompt.includes("你有未使用的 5 点属性点数，可以在下次升级时使用"), "有余额文案");
    assert.ok(!prompt.includes("你没有多余的属性点"), "有余额时不出现无余额文案");
    assert.ok(!prompt.includes("一次处理全部待处理等级"), "等级已处理完 → 即使有余额也不出现升级语法段");
  });

  it("有未处理等级且有余额：升级语法段与余额播报同时出现（互不引用对方路径）", async () => {
    await promptAfterEdit("both", (characters) => {
      writeLeaf(characters["C1001"]!, "level.current", 3);
      writeLeaf(characters["C1001"]!, "level.upgraded", 1);
      writeLeaf(characters["C1001"]!, "bonus", 5);
    });
    const prompt = lastCharacterPrompt();
    assert.ok(prompt.includes("一次处理全部待处理等级"), "有未处理等级 → 升级语法段");
    assert.ok(prompt.includes("你有未使用的 5 点属性点数"), "有余额 → 余额播报");
    assert.ok(prompt.includes("# 升级（你有待处理的等级）"), "升级语法段标题");
    const start = prompt.indexOf("# 升级（你有待处理的等级）");
    const upgradeSection = prompt.slice(start, start + 400);
    assert.ok(!upgradeSection.includes("bonus"), "升级语法段不引用余额路径");
  });

  it("有未处理等级但余额为 0：升级语法段出现，余额播报说没有多余点数", async () => {
    await promptAfterEdit("pending-no-bonus", (characters) => {
      writeLeaf(characters["C1001"]!, "level.current", 2);
      writeLeaf(characters["C1001"]!, "level.upgraded", 1);
    });
    const prompt = lastCharacterPrompt();
    assert.ok(prompt.includes("一次处理全部待处理等级"), "入口只看等级差（余额为 0 也可升级）");
    assert.ok(prompt.includes("你没有多余的属性点"), "余额为 0 的余额播报");
  });

  it("current == upgraded 时发 upgrade 标记 → 整步拒绝且零副作用（错误写明没有待处理的等级）", async () => {
    const worldId = setupWorld("no-pending-marker", EVENT_ONLY_PROGRESSION);
    const session = makeSession("no-pending-marker", worldId, []);
    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, unknown>
    >;
    writeLeaf(characters["C0"]!, "bonus", 4); // 有余额也不构成升级入口
    session.applyDirectEdit({ characters });
    await session.continuePipeline();
    const before = JSON.stringify(session.getState());
    await assert.rejects(
      () =>
        session.handlePlayerInput(
          JSON.stringify({
            inner: "想升级",
            dialogue: "加点。",
            markers: [{ type: "upgrade", allocations: [{ target: "HP", points: 1 }] }],
          }),
        ),
      /没有待处理的等级/,
    );
    assert.equal(JSON.stringify(session.getState()), before, "失败步零副作用");
  });
});
