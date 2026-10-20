import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { GenerationRepository } from "../src/truth/generationRepository.js";
import { parseSys } from "../src/truth/sysStore.js";
import { evalTagsPool } from "../src/vars/derived.js";
import { projectCharacterTree, type CharacterProjectionInput } from "../src/vars/systemChar.js";
import type { InstanceNode } from "../src/vars/tree.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildAdjudication as gmPkg,
  buildEvent,
  buildWorldActionsTree,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 状态栏直接编辑（GameSession.applyDirectEdit）：整体替换 world/characters/events，
// 不经过裁决；world/characters 变量差异净额并入当前步 changes.effects（回溯随该步还原），
// events 域不进变更记录（回溯按 seq 截断事件）；LLM 在途拒绝；校验失败整体还原。
// 直编系统变量值（高级模式）：服务端按 characters schema 校验，替换后重算 tags 池，
// 拒绝改身份字段 cid/isPlayer，直编 level/bonus 不发点。
// 集成基建 = SessionHarness（临时世界设定集 + fake LLM + 确定性骰子）。
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-direct-edit-");

const WORLD_ID = `w-edit-${process.pid}`;
h.setupWorld(WORLD_ID, [
  { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
  { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
]);

/** narrativity=full 的 GM 包（触发正文步；durations 覆盖本轮行动者；可带 world deltas）。 */
function gmFull(deltas: Record<string, unknown>[] = []): Record<string, unknown> {
  return gmPkg({
    narrativity: "full",
    deltas,
    durations: [
      { cid: "C0", span: { min: 5 } },
      { cid: "C1001", span: { min: 5 } },
    ],
  });
}

const NO_PAUSE = { everyStep: false, beforeGm: false, afterGm: false, afterProse: false };

function makeSession(
  tag: string,
  options?: { pause?: typeof NO_PAUSE; gm?: Record<string, unknown>; gmIntervalCycles?: number; worldId?: string },
): { session: GameSession; dir: string } {
  const runId = `run-edit-${tag}-${process.pid}`;
  const session = h.makeSession(runId, options?.worldId ?? WORLD_ID, {
    // 先攻 2 枚（C0=5、C1001=20）+ GM 步 fortune（每步 4 枚，良恶/程度判定只进提示词，
    // 统一填 50）。GM 步最多的用例（watermark）走 3 次 GM = 12 枚，其余用例消费前缀、
    // 富余无害（队列不校验剩余）。GM 轮后的突发命中评估在本文件用例中均无休眠组
    // （gmFull 的 durations 覆盖全员），不消费骰子。
    dice: [5, 20, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50],
    gmIntervalCycles: options?.gmIntervalCycles ?? 1,
    gm: [options?.gm ?? gmFull()],
  });
  session.setPauseOptions(options?.pause ?? NO_PAUSE);
  return { session, dir: path.join(h.saveDir, runId) };
}

/** 深拷贝当前 {world, characters} 作为编辑底本（保持角色集合一致）。 */
function stateClone(session: GameSession): { world: Record<string, unknown>; characters: Record<string, Record<string, unknown>> } {
  return JSON.parse(JSON.stringify(session.getState())) as never;
}

describe("applyDirectEdit（状态栏直接编辑）", () => {
  it("整体替换 world/characters：立即生效且持久化（重开 store 读回）", () => {
    const { session, dir } = makeSession("vars");
    const { world, characters } = stateClone(session);
    world["hp"] = 42;
    (characters["C1001"] as { name: string; timer: number }).name = "新名字";
    (characters["C1001"] as { name: string; timer: number }).timer = 12345;

    session.applyDirectEdit({ world, characters });

    const after = session.getState() as {
      world: Record<string, unknown>;
      characters: Record<string, { name: string; timer: number }>;
    };
    // 直编世界变量经模板 normalize 落为末端外壳 {value, tags}
    assert.equal((after.world["hp"] as { value: unknown }).value, 42);
    assert.equal(after.characters["C1001"]!.name, "新名字");
    assert.equal(after.characters["C1001"]!.timer, 12345);

    // 持久化：从磁盘 loadCurrent 读回（存档 v6：唯一读盘口径）
    const loaded = new GenerationRepository(dir).loadCurrent();
    assert.equal((loaded.save.world["hp"] as { value: unknown }).value, 42);
    assert.equal(loaded.save.characters["C1001"]!.name, "新名字");
    assert.equal(loaded.save.characters["C1001"]!.timer, 12345);
  });

  it("整体替换 events：事件表生效，下一次激活注入即读新事件集（无状态 activation，无缓存可重建）", async () => {
    const { session, dir } = makeSession("events");
    const events = [
      buildEvent({ id: "evt_e1", seq: 1, content: "替换后的事件", tags: [{ name: "C1001", level: 1 }] }),
    ];

    session.applyDirectEdit({ events });

    assert.deepEqual(session.getEvents().map((e) => e.id.value), ["evt_e1"]);
    // agent 侧无事件缓存——直编后下一次角色激活的 prompt 直接读到新事件
    await session.continuePipeline(); // seq1 C1001 行动 → 停等玩家
    assert.ok(h.callsText("character:C1001", 1).includes("替换后的事件"));
    // 持久化：从磁盘 loadCurrent 读回
    const loaded = new GenerationRepository(dir).loadCurrent();
    assert.deepEqual(loaded.save.events.map((e) => e.content.value), ["替换后的事件"]);
  });

  it("直编删中段事件后：GM 步新事件 ID 按水位分配，不与现存冲突", async () => {
    const { session } = makeSession("watermark", { pause: { ...NO_PAUSE, afterGm: true } });
    // 三次 GM 步各需一个裁决包（makeSession 的 gm 选项是单包，追加经 fake 队列）
    h.llm.gmQueue.push(gmFull(), gmFull());
    // 两次 GM 步 → evt_0001 / evt_0002
    await session.continuePipeline(); // seq1 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq2 玩家 → seq3 GM（evt_0001）→ GM 后停
    await session.continuePipeline(); // seq4 正文 → seq5 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq6 玩家 → seq7 GM（evt_0002）→ GM 后停
    const e1 = session.getEvents().find((e) => e.id.value === "evt_0001");
    assert.ok(e1, "前置：evt_0001 已提交");

    // 直编：删中段语义——事件表变为 evt_0001 + evt_0003（evt_0002 缺口）。
    // 长度推导会分配 evt_0003（与现存冲突）；水位推导应分配 evt_0004。
    session.applyDirectEdit({
      events: [e1, buildEvent({ id: "evt_0003", t: e1.t.value, seq: e1.seq.value, content: "手工事件", tags: [...e1.content.tags] })],
    });

    await session.continuePipeline(); // seq8 正文 → seq9 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq10 玩家 → seq11 GM → GM 后停

    const ids = session.getEvents().map((e) => e.id.value);
    assert.ok(ids.includes("evt_0004"), `新事件应取水位后的 evt_0004，实为 ${ids.join(",")}`);
    assert.equal(new Set(ids).size, ids.length, `事件 ID 不得冲突：${ids.join(",")}`);
  });

  it("非法 schema 拒绝且不落盘（world 缺 time / characters 缺字段 / events 形状非法 / 增删角色）", () => {
    const { session, dir } = makeSession("invalid");
    const genDir = path.join(dir, "generations", fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim());
    const before = Object.fromEntries(
      ["world.json", "characters.json", "events.json"].map((f) => [f, fs.readFileSync(path.join(genDir, f), "utf8")]),
    );
    const { world, characters } = stateClone(session);

    assert.throws(() => session.applyDirectEdit({ world: { hp: 1 } }), /time/);
    const brokenChars = JSON.parse(JSON.stringify(characters)) as Record<string, Record<string, unknown>>;
    delete brokenChars["C1001"]!["name"];
    assert.throws(() => session.applyDirectEdit({ characters: brokenChars }));
    assert.throws(() => session.applyDirectEdit({ events: [{ bad: 1 }] }));
    const extraChars = JSON.parse(JSON.stringify(characters)) as Record<string, unknown>;
    extraChars["C9999"] = extraChars["C1001"];
    assert.throws(() => session.applyDirectEdit({ characters: extraChars }), /不增删角色/);

    // 未落盘：三个核心文件逐字节不变（无新 Generation）；运行态也不变
    assert.equal(fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(), path.basename(genDir));
    for (const [f, content] of Object.entries(before)) {
      assert.equal(fs.readFileSync(path.join(genDir, f), "utf8"), content, `${f} 不应被写入`);
    }
    assert.deepEqual(session.getState(), { world, characters });
  });

  it("LLM 在途（busy）拒绝，空闲后放行", () => {
    const { session } = makeSession("busy");
    const { world } = stateClone(session);
    session.setBusy(true);
    assert.throws(() => session.applyDirectEdit({ world }), /运行中/);
    session.setBusy(false);
    session.applyDirectEdit({ world }); // 不再抛错
  });

  it("直编写系统末端 tags 侧车：写后投影可读、注册名/分支校验、回溯还原", async () => {
    const { session } = makeSession("system-tags", { pause: { ...NO_PAUSE, afterGm: true } });
    await session.continuePipeline(); // seq1 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq2 玩家 → seq3 GM → GM 后停

    // 写侧车：name 挂 aud（harness 注册表 system 条目之一）
    const edit = stateClone(session);
    (edit.characters["C1001"] as { systemTags: Record<string, unknown> }).systemTags = {
      name: [{ name: "aud", level: 2 }],
    };
    session.applyDirectEdit({ characters: edit.characters });
    // 写后投影可读：系统末端外壳 tags 来自侧车
    const projected = projectCharacterTree(
      (session.getState() as unknown as { characters: Record<string, CharacterProjectionInput> }).characters["C1001"]!,
    ) as Record<string, { value: unknown; tags: unknown }>;
    assert.deepEqual(projected["name"]!.tags, [{ name: "aud", level: 2 }]);

    // 校验：未知 CID（CID 形态名按 cid 类别判定）/ 系统分支外路径 拒绝（不落盘）
    const badName = stateClone(session);
    (badName.characters["C1001"] as { systemTags: unknown }).systemTags = { name: [{ name: "C9999", level: 1 }] };
    assert.throws(() => session.applyDirectEdit({ characters: badName.characters }), /未注册 TAG 名 "C9999"/);
    const badPath = stateClone(session);
    (badPath.characters["C1001"] as { systemTags: unknown }).systemTags = { hp: [] };
    assert.throws(() => session.applyDirectEdit({ characters: badPath.characters }), /不在系统分支内/);

    // 回溯还原：侧车随 seq3 的 effects 段一并反转
    session.rollbackTo(2);
    const restored = (session.getState() as unknown as { characters: Record<string, CharacterProjectionInput> })
      .characters["C1001"]!;
    assert.deepEqual(restored.systemTags, {});
  });

  it("cid 类别判定同口径：直编写系统末端 tags 与 vars 外壳 tags 现存 CID 成功、未知 CID 拒绝", () => {
    const { session } = makeSession("cid-tags");
    // 系统末端侧车 + vars 末端外壳同挂现存角色 CID（cid 类别已声明 ∧ 实例存在）
    const edit = stateClone(session);
    const c1001 = edit.characters["C1001"] as {
      systemTags: Record<string, unknown>;
      vars: Record<string, unknown>;
    };
    c1001.systemTags = { name: [{ name: "C1001", level: 1 }] };
    c1001.vars = { attachtags: { value: [], tags: [{ name: "C0", level: 3 }] } };
    session.applyDirectEdit({ characters: edit.characters });
    const after = session.getState() as unknown as {
      characters: Record<string, { systemTags: unknown; vars: Record<string, { tags: unknown }> }>;
    };
    assert.deepEqual(after.characters["C1001"]!.systemTags, { name: [{ name: "C1001", level: 1 }] });
    assert.deepEqual(after.characters["C1001"]!.vars["attachtags"]!.tags, [{ name: "C0", level: 3 }]);

    // 未知 CID：侧车与 vars 外壳 tags 同口径拒绝（防手误，不落盘）
    const badSidecar = stateClone(session);
    (badSidecar.characters["C1001"] as { systemTags: unknown }).systemTags = { name: [{ name: "C9999", level: 1 }] };
    assert.throws(() => session.applyDirectEdit({ characters: badSidecar.characters }), /未注册 TAG 名 "C9999"/);
    const badShell = stateClone(session);
    (badShell.characters["C1001"] as { vars: Record<string, unknown> }).vars = {
      attachtags: { value: [], tags: [{ name: "C9999", level: 1 }] },
    };
    assert.throws(() => session.applyDirectEdit({ characters: badShell.characters }), /未注册 TAG 名 "C9999"/);
  });

  it("phase 由 deriveNext 重推落盘（timer 编辑直接影响调度派生）", () => {
    const { session } = makeSession("phase");
    const { characters } = stateClone(session);
    // 玩家 timer 最大 → 下一个行动者是 C1001
    (characters["C0"] as { timer: number }).timer = 99999;
    (characters["C1001"] as { timer: number }).timer = 0;
    session.applyDirectEdit({ characters });
    assert.equal(session.pipelineInfo.phase, "await_character");
    // 反之 C1001 更晚 → 停等玩家
    const again = stateClone(session);
    (again.characters["C0"] as { timer: number }).timer = 0;
    (again.characters["C1001"] as { timer: number }).timer = 99999;
    session.applyDirectEdit({ characters: again.characters });
    assert.equal(session.pipelineInfo.phase, "await_player");
  });
});

describe("直编调度变量：下一段派生立即使用新值（acted / initiative）", () => {
  it("用户场景：NPC 发言完停等玩家 → 直编 C0.acted=true → 下一步立即是 C1001（输入立即拒并指明在等谁）", async () => {
    const { session } = makeSession("acted-fwd", { gmIntervalCycles: 5 });
    await session.continuePipeline(); // seq1 C1001 发言 → 停等玩家
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.pipelineInfo.kind, "character:C1001");

    const edit = stateClone(session);
    (edit.characters["C0"] as { acted: boolean }).acted = true;
    session.applyDirectEdit({ characters: edit.characters });

    // 立即生效：全员已行动 → 周期完成 → 下一周期首棒 = C1001（先攻高）
    assert.equal(session.pipelineInfo.phase, "await_character");
    // 输入校验以最新派生为准：立即拒绝并指明当前在等 C1001
    await assert.rejects(() => session.handlePlayerInput("抢跑"), /不是玩家回合.*C1001/);
    // 继续：C1001 在新周期再次行动（X+1=1 < 5，无 GM），随后停等玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.pipelineInfo.kind, "character:C1001");
  });

  it("反向：开局 await_character → 直编 C1001.acted=true → 立即 await_player（输入立即可用）", async () => {
    const { session } = makeSession("acted-rev", { gmIntervalCycles: 5 });
    assert.equal(session.pipelineInfo.phase, "await_character"); // C1001 先攻 25 先行动

    const edit = stateClone(session);
    (edit.characters["C1001"] as { acted: boolean }).acted = true;
    session.applyDirectEdit({ characters: edit.characters });
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 输入立即被接受：玩家步 → 周期完成（X+1=1 < 5）→ C1001 新周期行动 → 停等玩家
    await session.handlePlayerInput("玩家行动");
    assert.equal(session.turnCount, 2);
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.equal(session.pipelineInfo.kind, "character:C1001");
  });

  it("直编 initiative.value 换序：行动顺序立即改变", () => {
    const { session } = makeSession("init-swap", { gmIntervalCycles: 5 });
    assert.equal(session.pipelineInfo.phase, "await_character"); // C0=10 / C1001=25 → C1001 先

    const edit = stateClone(session);
    const c0 = edit.characters["C0"] as { initiative: { value: number; group: number } };
    const c1 = edit.characters["C1001"] as { initiative: { value: number; group: number } };
    const v = c0.initiative.value;
    c0.initiative.value = c1.initiative.value;
    c1.initiative.value = v;
    session.applyDirectEdit({ characters: edit.characters });

    assert.equal(session.pipelineInfo.phase, "await_player"); // 换序后 C0=25 先行动
  });

  it("await_player 中直编把 NPC 先攻改到玩家之前 → 下一次玩家输入被拒 + 派生给出该 NPC", async () => {
    // dice [20, 5] → C0=25 / C1001=10：开局玩家先行，旧 await_player 成立
    const runId = `run-edit-init-perm-${process.pid}`;
    const session = h.makeSession(runId, WORLD_ID, { dice: [20, 5], gmIntervalCycles: 5, gm: [gmFull()] });
    session.setPauseOptions(NO_PAUSE);
    assert.equal(session.pipelineInfo.phase, "await_player");

    // 直编换序：C1001=25 排到玩家之前
    const edit = stateClone(session);
    const c0 = edit.characters["C0"] as { initiative: { value: number; group: number } };
    const c1 = edit.characters["C1001"] as { initiative: { value: number; group: number } };
    const v = c0.initiative.value;
    c0.initiative.value = c1.initiative.value;
    c1.initiative.value = v;
    session.applyDirectEdit({ characters: edit.characters });

    // 编辑提交完成后的下一次权限检查必须立即得到新顺序：旧 await_player 不得放行
    assert.equal(session.pipelineInfo.phase, "await_character");
    await assert.rejects(() => session.handlePlayerInput("抢跑"), /不是玩家回合.*C1001/);
    // 继续：C1001 先行动，随后才轮到玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.kind, "character:C1001");
    assert.equal(session.pipelineInfo.phase, "await_player");
  });

  it("直编对齐 timer 到同地角色 → 提交前重派生编组：立即同组（补投先攻）且组 id 保稳", () => {
    const worldId = `w-edit-regroup-${process.pid}`;
    h.setupWorld(worldId, [
      { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
      { id: "C1001", name: "甲", location: "loc_A", timer: 30 },
    ]);
    // 开局不同刻 → 各自单人（无组，开局零投掷）；并组补投两枚先攻骰（cid 升序：C0=10+5=15，C1001=20+5=25）
    const session = h.makeSession(`run-edit-regroup-${process.pid}`, worldId, { dice: [10, 20], gmIntervalCycles: 5 });
    const groupOf = (cid: string) =>
      (session.getState().characters as Record<string, { group: number }>)[cid]!.group;
    assert.equal(groupOf("C0"), 0);
    assert.equal(groupOf("C1001"), 0);

    const edit = stateClone(session);
    (edit.characters["C1001"] as { timer: number }).timer = 0;
    session.applyDirectEdit({ characters: edit.characters });

    const chars = session.getState().characters as Record<
      string,
      { group: number; initiative: { value: number; group: number } | null }
    >;
    const gid = chars["C0"]!.group;
    assert.notEqual(gid, 0);
    assert.equal(chars["C1001"]!.group, gid, "直编对齐 timer 后立即同组");
    assert.deepEqual(chars["C0"]!.initiative, { value: 15, group: gid }, "入组补投先攻");
    assert.deepEqual(chars["C1001"]!.initiative, { value: 25, group: gid });
    assert.equal(session.pipelineInfo.phase, "await_character", "并组后先攻高者先行动");

    // 组 id 保稳：无关直编（world 域）重派生后精确匹配继承，组编号不变
    const base = stateClone(session);
    base.world["hp"] = 1;
    session.applyDirectEdit({ world: base.world });
    assert.equal(groupOf("C0"), gid);
    assert.equal(groupOf("C1001"), gid);
  });
});

describe("直编差异并入当前步 changes.effects（净额合并，回溯随该步还原）", () => {
  /** 取 current 或归档条目 StepChanges（扁平 = 先 setup 后 effects，与旧扁平口径同序）中某路径的全部记录。 */
  function recordsOf(
    source: { changes?: { setup: readonly { path: string }[]; effects: readonly { path: string }[] } | undefined } | null,
    path: string,
  ) {
    return [...(source?.changes?.setup ?? []), ...(source?.changes?.effects ?? [])].filter((c) => c.path === path);
  }

  it("用户例子逐步复现：步内 0→100 后直编 50 → 归档净记录 0→50；回溯到该步 = 50、到上一步 = 0", async () => {
    const { session } = makeSession("net", {
      pause: { ...NO_PAUSE, afterGm: true },
      gm: gmFull([{ path: "world.A", op: "=", value: 100 }]),
    });
    // SEQ=0 基线：首步之前（current=null）直编 A=0 —— 不并入，编辑即初始基线
    const base = stateClone(session);
    base.world["A"] = 0;
    session.applyDirectEdit({ world: base.world });
    assert.equal(session.getPipelineCurrent(), null, "首步之前不建步");

    await session.continuePipeline(); // seq1 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq2 玩家 → seq3 GM（A: 0→100）→ GM 后停

    // SEQ=1 窗口内的手动编辑：A 调成 50（current = seq3 GM 步）
    const edit = stateClone(session);
    edit.world["A"] = 50;
    session.applyDirectEdit({ world: edit.world });

    // 净额合并：同路径改写末条 after，不产生追加流水（无 100→50 独立条目）
    const current = session.getPipelineCurrent();
    assert.equal(current?.seq, 3);
    const liveRecords = recordsOf(current, "world.A");
    assert.equal(liveRecords.length, 1, "world.A 只有一条净记录");
    assert.deepEqual(liveRecords[0], { path: "world.A", before: { value: 0, tags: [] }, after: { value: 50, tags: [] } });

    // 驱动下一步启动 → seq3 归档：归档条目同样是净记录 0→50
    await session.continuePipeline(); // seq4 正文（归档 seq3）→ seq5 C1001 → 停等玩家
    const archived = session.getArchive().find((e) => e.seq === 3);
    assert.ok(archived, "seq3 已归档");
    const archivedRecords = recordsOf(archived, "world.A");
    assert.equal(archivedRecords.length, 1, "归档 world.A 只有一条净记录");
    assert.deepEqual(archivedRecords[0], { path: "world.A", before: { value: 0, tags: [] }, after: { value: 50, tags: [] } });

    // 回溯到第 3 步结束 → A=50（含手动编辑）；回溯到第 2 步结束 → A=0
    session.rollbackTo(3);
    assert.equal(((session.getState().world as Record<string, unknown>)["A"] as { value: unknown }).value, 50);
    session.rollbackTo(2);
    assert.equal(((session.getState().world as Record<string, unknown>)["A"] as { value: unknown }).value, 0);
  });

  it("直编新增路径：并入条目 before_exists=false 且落在末尾；回滚后路径删除并 prune", async () => {
    const { session } = makeSession("add", { pause: { ...NO_PAUSE, beforeGm: true } });
    await session.continuePipeline(); // seq1 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq2 玩家步 → GM 前停（current=seq2）

    const edit = stateClone(session);
    edit.world["region"] = { harbor: { fog: true } };
    session.applyDirectEdit({ world: edit.world });

    const current = session.getPipelineCurrent();
    const changes = current?.changes?.effects ?? [];
    const rec = recordsOf(current, "world.region");
    assert.equal(rec.length, 1);
    assert.deepEqual(rec[0], {
      path: "world.region",
      before: null,
      after: { harbor: { fog: { value: true, tags: [] } } },
      before_exists: false,
    });
    assert.equal(changes[changes.length - 1], rec[0], "新增记录尾部追加（effects 段）");

    session.rollbackTo(1);
    const world = session.getState().world as Record<string, unknown>;
    assert.ok(!("region" in world), "回滚后新增子树删除并 prune 空父层");
  });

  it("直编删除既有路径：after_exists=false 尾部追加；回滚后恢复原值", async () => {
    const { session } = makeSession("del", { pause: { ...NO_PAUSE, beforeGm: true } });
    // 基线 A=0（current=null，不并入）
    const base = stateClone(session);
    base.world["A"] = 0;
    session.applyDirectEdit({ world: base.world });
    await session.continuePipeline(); // seq1
    await session.handlePlayerInput("玩家行动"); // seq2 → GM 前停

    const edit = stateClone(session);
    delete edit.world["A"];
    session.applyDirectEdit({ world: edit.world });

    const current = session.getPipelineCurrent();
    const changes = current?.changes?.effects ?? [];
    const rec = recordsOf(current, "world.A");
    assert.equal(rec.length, 1);
    assert.deepEqual(rec[0], { path: "world.A", before: { value: 0, tags: [] }, after: null, after_exists: false });
    assert.equal(changes[changes.length - 1], rec[0], "删除记录尾部追加（effects 段）");

    session.rollbackTo(1);
    assert.equal(((session.getState().world as Record<string, unknown>)["A"] as { value: unknown }).value, 0, "回滚后恢复原值");
  });

  it("分段安全：setup 段不受影响；effects 段已有条目不删不动，同路径只改写末条 after + 尾部追加", async () => {
    const { session } = makeSession("idx");
    await session.continuePipeline(); // seq1 C1001 → 停等玩家（current=seq1 角色步）
    const before = JSON.parse(JSON.stringify(session.getPipelineCurrent())) as {
      changes?: { setup: { path: string; before: unknown; after: unknown }[]; effects: { path: string; before: unknown; after: unknown }[] };
      result: Record<string, unknown>;
    };
    const beforeEffects = before.changes?.effects ?? [];
    assert.ok(
      beforeEffects.some((c) => c.path === "characters.C1001.acted"),
      "前置：该步 effects 段已有 C1001.acted 记录（false→true）",
    );

    const edit = stateClone(session);
    (edit.characters["C1001"] as { acted: boolean }).acted = false; // 同路径：改写末条 after
    edit.world["fresh"] = 1; // 无记录：尾部追加
    session.applyDirectEdit({ world: edit.world, characters: edit.characters });

    const after = session.getPipelineCurrent();
    assert.deepEqual(after?.changes?.setup ?? [], before.changes?.setup ?? [], "setup 段原样不动");
    const afterEffects = after?.changes?.effects ?? [];
    assert.equal(afterEffects.length, beforeEffects.length + 1, "只改写末条 + 尾部追加，条目不删不动");
    // 前 N 条原位：除被改写的 C1001.acted 外逐字节一致
    for (let i = 0; i < beforeEffects.length; i++) {
      if (beforeEffects[i]!.path === "characters.C1001.acted") continue;
      assert.deepEqual(afterEffects[i], beforeEffects[i], `第 ${i} 条不变`);
    }
    const acted = recordsOf(after, "characters.C1001.acted");
    assert.equal(acted.length, 1, "acted 净记录只有一条（链条 0→1 被改写为 0→0）");
    assert.deepEqual(acted[0], { path: "characters.C1001.acted", before: false, after: false });
    assert.deepEqual(afterEffects[afterEffects.length - 1], {
      path: "world.fresh",
      before: null,
      after: { value: 1, tags: [] },
      before_exists: false,
    });
    // v7：数组下标定位（effects_from/markers_from）已删除，分段安全由 setup/effects 结构本身保证
    const afterResult = after?.result as Record<string, unknown>;
    assert.ok(!("effects_from" in afterResult) && !("markers_from" in afterResult));
  });

  it("current=null（首步之前）：直编不崩溃、不并入，编辑即初始基线", () => {
    const { session } = makeSession("null");
    const { world } = stateClone(session);
    world["hp"] = 1;
    session.applyDirectEdit({ world });
    assert.equal(session.getPipelineCurrent(), null, "不建步不并入");
    assert.equal(((session.getState().world as Record<string, unknown>)["hp"] as { value: unknown }).value, 1);
  });
});

describe("档内结构编辑（sys 根 varsTemplate 替换 = 运行期扩充模板）", () => {
  it("sys 携带新模板：sys 根已替换、树按新模板 normalize、从动级联按新模板跑", () => {
    const { session } = makeSession("sys-swap");
    const sysStructs = JSON.parse(JSON.stringify(session.snapshot().sys)) as {
      varsTemplate: { world: { children: Record<string, unknown> } };
    };
    const tpl = sysStructs.varsTemplate;
    tpl.world.children["mana"] = "number"; // 运行期新增扁平末端
    tpl.world.children["hp2"] = { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } }; // 运行期新增从动末端
    const { world } = stateClone(session);
    world["hp"] = { value: 5, tags: [] }; // 顺带改实例值，验证级联取新值
    world["mana"] = 7; // 新声明的实例值随载荷上送（旧模板下 = 未声明键必拒）

    session.applyDirectEdit({ world, sys: { varsTemplate: tpl } });

    const after = h.worldVars(session);
    assert.deepEqual(h.worldSys(session)["varsTemplate"], tpl); // sys 根已替换为提交值
    // mana 按新模板 normalize 落末端外壳（若仍按旧模板对拍，未声明键早已抛错）
    assert.equal((after["mana"] as { value: unknown }).value, 7);
    assert.equal((after["hp2"] as { value: unknown }).value, 10); // 从动级联按新模板计算（hp=5 → hp2=10）
  });

  it("结构不合法：拒写且 live 零变化（sys 与变量树原样、revision 不动）", () => {
    const { session } = makeSession("sys-bad");
    const before = JSON.parse(JSON.stringify(session.getState())) as unknown;
    const sysBefore = JSON.stringify(session.snapshot().sys);
    const revBefore = session.revision;
    assert.throws(() => session.applyDirectEdit({ sys: { varsTemplate: { world: "垃圾" } } }));
    assert.equal(session.revision, revBefore);
    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), before); // draft 丢弃，live 原样
    assert.equal(JSON.stringify(session.snapshot().sys), sysBefore);
  });
});

describe("动作定义随 world 变量树直编（world.actions）", () => {
  /** 合法动作（group=false；world.hp 为测试模板的 number 末端）。 */
  const DRAIN = {
    id: "drain",
    name: "推进",
    description: "机械推进一格",
    group: false,
    inputs: [],
    formulas: ["1"],
    effects: [{ path: "world.hp", op: "=", expr: "result" }],
    notice: "{actor} 推进了世界",
  } as const;
  const ACTION_WORLD_ID = `w-edit-actions-${process.pid}`;
  h.setupWorld(ACTION_WORLD_ID, [
    { id: "C0", name: "玩家", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", timer: 0 },
  ], {
    actions: { actions: { drain: DRAIN } },
    varsTemplate: ACTION_VARS_TEMPLATE_RAW,
    world: buildWorldActionsTree(["drain"]),
  });

  function worldWith(
    base: Record<string, unknown>,
    definition: Record<string, unknown>,
  ): Record<string, unknown> {
    const world = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    world["actions"] = [buildActionElement(definition as never)];
    return world;
  }

  it("经 world 域整体替换随整代提交落盘；非法定义拒写且 live/磁盘零变化", () => {
    const { session, dir } = makeSession("actions", { worldId: ACTION_WORLD_ID });
    const baseWorld = session.getState().world as unknown as Record<string, unknown>;
    session.applyDirectEdit({ world: worldWith(baseWorld, DRAIN) });
    const after = session.snapshot() as unknown as {
      world: { actions: { name: { value: string } }[] };
    };
    assert.equal(after.world.actions[0]?.name.value, "推进");
    const loaded = new GenerationRepository(dir).loadCurrent();
    assert.equal(
      (loaded.save.world["actions"] as { name: { value: string } }[])[0]?.name.value,
      "推进",
    );

    // 公式引用未声明标识符 → 整代 actions 编译拒绝，live/磁盘不变
    const revBefore = session.revision;
    assert.throws(
      () => session.applyDirectEdit({ world: worldWith(baseWorld, { ...DRAIN, formulas: ["1 + missing"] }) }),
      /actions 语义校验失败.*未声明的标识符 "missing"/,
    );
    assert.equal(session.revision, revBefore);

    // 非法路径（world.time 系统分支）→ draft 丢弃，revision/live/磁盘均不变
    assert.throws(
      () =>
        session.applyDirectEdit({
          world: worldWith(baseWorld, { ...DRAIN, effects: [{ path: "world.time.y", op: "=", expr: "result" }] }),
        }),
      /时间系统分支/,
    );
    assert.equal(session.revision, revBefore);
    const afterFail = session.snapshot() as unknown as {
      world: { actions: { effects: { path: { value: string } }[] }[] };
    };
    assert.equal(afterFail.world.actions[0]?.effects[0]?.path.value, "world.hp");
    const loadedAfterFail = new GenerationRepository(dir).loadCurrent();
    assert.equal(loadedAfterFail.revision, revBefore);
    assert.equal(
      (loadedAfterFail.save.world["actions"] as { effects: { path: { value: string } }[] }[])[0]?.effects[0]?.path.value,
      "world.hp",
    );
  });
});

// ---------------------------------------------------------------------------
// 高级模式（直编系统变量值）：服务端保证提交后存档自洽——chars schema 校验、
// tags 池按档内模板重算（level/bonus/location/channel 经 union sys 项影响池）、
// 组派生沿用 rederiveGroups；cid/isPlayer 身份字段直编拒绝且零副作用。
// ---------------------------------------------------------------------------

/** 全部角色 tags 池 = 按档内模板重算值（存档安全网同一口径）。 */
function assertPoolsMatchTemplate(save: { characters: Record<string, any>; sys: unknown }): void {
  const parsed = parseSys(save.sys);
  for (const [cid, state] of Object.entries(save.characters)) {
    const expected = evalTagsPool(state.vars as InstanceNode, parsed.template.characterVars, {
      cid: state.cid,
      locationName: state.location.name,
      channel: state.channel,
      upgradable: state.level.current > state.level.upgraded,
      hasBonus: state.bonus > 0,
    });
    const shell = state.vars["tags"] as { value: string[] };
    assert.deepEqual(shell.value, expected, `角色 ${cid} 的 tags 池应与模板重算一致`);
  }
}

describe("直编系统变量值（高级模式）：池重算与身份字段闸", () => {
  it("直编 bonus/level/omniscience/location/timer/channel 提交成功，tags 池随模板重算并落盘", () => {
    const { session, dir } = makeSession("advanced-pool");
    const { characters } = stateClone(session);
    const c1001 = characters["C1001"] as Record<string, any>;
    c1001["bonus"] = 3;
    c1001["level"] = { current: 3, upgraded: 1 };
    c1001["omniscience"] = 4;
    c1001["location"] = { name: "loc_B", level: 2 };
    c1001["timer"] = 321;
    c1001["channel"] = 7;

    session.applyDirectEdit({ characters });

    const after = session.getState() as unknown as {
      characters: Record<string, { bonus: number; level: unknown; omniscience: number; timer: number; channel: number }>;
    };
    const got = after.characters["C1001"]!;
    assert.equal(got.bonus, 3);
    assert.deepEqual(got.level, { current: 3, upgraded: 1 });
    assert.equal(got.omniscience, 4);
    assert.equal(got.timer, 321);
    assert.equal(got.channel, 7);
    // 池 = attachtags ∪ cid ∪ 新地点 ∪ 频道号 ∪ upgrade（等级差）∪ bonus（余额）
    const pool = (after.characters as unknown as Record<string, { vars: { tags: { value: string[] } } }>)["C1001"]!.vars
      .tags.value;
    for (const name of ["loc_B", "C1001", "7", "upgrade", "bonus"]) assert.ok(pool.includes(name), `池缺 ${name}：${pool.join(",")}`);
    assert.ok(!pool.includes("loc_A"), "旧地点应离开池");

    // 落盘后全角色池与档内模板重算逐名一致（提交边界安全网同口径）
    const loaded = new GenerationRepository(dir).loadCurrent();
    assertPoolsMatchTemplate(loaded.save);
  });

  it("改 cid / isPlayer 被拒（清晰错误）且零副作用：live、revision、CURRENT 与三真相文件不变", () => {
    const { session, dir } = makeSession("identity");
    const genDir = path.join(dir, "generations", fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim());
    const snapshot = JSON.parse(JSON.stringify(session.getState())) as unknown;
    const sysBefore = JSON.stringify(session.snapshot().sys);
    const revBefore = session.revision;
    const filesBefore = Object.fromEntries(
      ["world.json", "characters.json", "events.json"].map((f) => [f, fs.readFileSync(path.join(genDir, f), "utf8")]),
    );

    const cidEdit = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Record<string, unknown>> };
    cidEdit.characters["C1001"]!["cid"] = "C9999";
    assert.throws(() => session.applyDirectEdit({ characters: cidEdit.characters }), /不可修改角色 "C1001" 的 cid/);

    const npcPlayer = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Record<string, unknown>> };
    npcPlayer.characters["C1001"]!["isPlayer"] = true;
    assert.throws(() => session.applyDirectEdit({ characters: npcPlayer.characters }), /不可修改角色 "C1001" 的 isPlayer/);

    const playerOff = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Record<string, unknown>> };
    playerOff.characters["C0"]!["isPlayer"] = false;
    assert.throws(() => session.applyDirectEdit({ characters: playerOff.characters }), /不可修改角色 "C0" 的 isPlayer/);

    // 零副作用：draft 丢弃，live/revision/磁盘 Generation 三不变
    assert.equal(session.revision, revBefore);
    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), snapshot);
    assert.equal(JSON.stringify(session.snapshot().sys), sysBefore);
    assert.equal(fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim(), path.basename(genDir));
    for (const [f, content] of Object.entries(filesBefore)) {
      assert.equal(fs.readFileSync(path.join(genDir, f), "utf8"), content, `${f} 不应被写入`);
    }
  });

  it("location 形状闸：name 空 / level 负 → 拒绝且零副作用（characters schema 之外的直编口径）", () => {
    const { session } = makeSession("loc-shape");
    const snapshot = JSON.parse(JSON.stringify(session.getState())) as unknown;
    const revBefore = session.revision;

    const emptyName = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Record<string, unknown>> };
    emptyName.characters["C1001"]!["location"] = { name: "", level: 1 };
    assert.throws(() => session.applyDirectEdit({ characters: emptyName.characters }), /location\.name 不能为空/);

    const negLevel = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Record<string, unknown>> };
    negLevel.characters["C1001"]!["location"] = { name: "loc_A", level: -1 };
    assert.throws(() => session.applyDirectEdit({ characters: negLevel.characters }), /location\.level 必须是非负/);

    assert.equal(session.revision, revBefore);
    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), snapshot);
  });

  it("有进度配置时直编 level/bonus 不发点（事件式发点只走机制写通道）", () => {
    const worldId = `w-edit-no-points-${process.pid}`;
    h.setupWorld(
      worldId,
      [
        { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
        { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
      ],
      { progression: { pointsPerLevel: 3 } },
    );
    const { session } = makeSession("no-points", { worldId });
    const { characters } = stateClone(session);
    const c0 = characters["C0"] as Record<string, any>;
    c0["level"] = { current: 4, upgraded: 1 };
    c0["bonus"] = 2;

    session.applyDirectEdit({ characters });

    const after = session.getState() as unknown as { characters: Record<string, { level: unknown; bonus: number }> };
    assert.deepEqual(after.characters["C0"]!.level, { current: 4, upgraded: 1 });
    assert.equal(after.characters["C0"]!.bonus, 2, "直编升级不按曲线发点（只写账本原值）");
    const pool = (session.getState().characters as unknown as Record<string, { vars: { tags: { value: string[] } } }>)["C0"]!
      .vars.tags.value;
    assert.ok(pool.includes("upgrade"), `level.current > upgraded 应并入 upgrade TAG：${pool.join(",")}`);
  });
});
