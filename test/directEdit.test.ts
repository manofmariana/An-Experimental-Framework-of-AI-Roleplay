import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { GenerationRepository } from "../src/truth/generationRepository.js";
import { parseSys } from "../src/truth/sysStore.js";
import { evalTagsPool } from "../src/vars/derived.js";
import { characterEvalScope } from "../src/vars/systemChar.js";
import type { InstanceNode } from "../src/vars/tree.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  TEST_VARS_TEMPLATE_RAW,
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
// 直编系统变量值：服务端按 characters schema 校验，替换后重算 tags 池，
// 拒绝改身份字段 cid/isPlayer，拒绝仅程序字段，直编 level/bonus 不发点。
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

/** 深拷贝当前 {world, characters} 作为编辑底本（保持角色集合一致；characters = 单树）。 */
function stateClone(session: GameSession): { world: Record<string, unknown>; characters: Record<string, Record<string, unknown>> } {
  return JSON.parse(JSON.stringify(session.getState())) as never;
}

type Tree = Record<string, unknown>;

/** 树内末端外壳（缺失即建；外壳 = {value, tags}）。 */
function leafAt(tree: Tree, rel: string): { value: unknown; tags: unknown[] } {
  const segs = rel.split(".");
  let node: Tree = tree;
  for (const seg of segs.slice(0, -1)) {
    const next = node[seg];
    if (next === null || typeof next !== "object" || Array.isArray(next)) {
      node[seg] = {};
    }
    node = node[seg] as Tree;
  }
  const key = segs[segs.length - 1]!;
  const cur = node[key];
  if (cur !== null && typeof cur === "object" && Object.hasOwn(cur, "value")) {
    return cur as { value: unknown; tags: unknown[] };
  }
  const shell = { value: cur, tags: [] as unknown[] };
  node[key] = shell;
  return shell;
}

/** 树内末端写值（直编载荷 = 单树；外壳 value 原位改）。 */
function writeLeaf(tree: Tree, rel: string, value: unknown): void {
  leafAt(tree, rel).value = value;
}

/** 树内末端值读取。 */
function readLeaf(tree: Tree, rel: string): unknown {
  return leafAt(tree, rel).value;
}

/** 树内末端外壳 tags 写入（TAG 挂载位 = 外壳 tags，唯一存储）。 */
function writeTags(tree: Tree, rel: string, tags: unknown[]): void {
  leafAt(tree, rel).tags = tags;
}

describe("applyDirectEdit（状态栏直接编辑）", () => {
  it("整体替换 world/characters：立即生效且持久化（重开 store 读回）", () => {
    const { session, dir } = makeSession("vars");
    const { world, characters } = stateClone(session);
    world["hp"] = 42;
    writeLeaf(characters["C1001"]!, "name", "新名字");
    writeLeaf(characters["C1001"]!, "level.current", 3);

    session.applyDirectEdit({ world, characters });

    const after = session.getState() as {
      world: Record<string, unknown>;
      characters: Record<string, Tree>;
    };
    // 直编世界变量经模板 normalize 落为末端外壳 {value, tags}
    assert.equal((after.world["hp"] as { value: unknown }).value, 42);
    assert.equal(readLeaf(after.characters["C1001"]!, "name"), "新名字");
    assert.equal(readLeaf(after.characters["C1001"]!, "level.current"), 3);
    assert.deepEqual(after.characters["C1001"]!["name"], { value: "新名字", tags: [] }, "载荷本身就是树");

    // 持久化：从磁盘 loadCurrent 读回（存档 v6：唯一读盘口径）
    const loaded = new GenerationRepository(dir).loadCurrent();
    assert.equal((loaded.save.world["hp"] as { value: unknown }).value, 42);
    const loadedChar = loaded.save.characters["C1001"]! as unknown as {
      name: { value: string };
      level: { current: { value: number } };
    };
    assert.equal(loadedChar.name.value, "新名字");
    assert.equal(loadedChar.level.current.value, 3);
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
    // 载荷必须是单树：旧 typed 顶层 / vars 层 / systemTags 键一律拒（不再有兼容转换）
    const legacyLayer = JSON.parse(JSON.stringify(characters)) as Record<string, Tree>;
    (legacyLayer["C1001"] as Tree)["vars"] = {};
    assert.throws(() => session.applyDirectEdit({ characters: legacyLayer }), /vars/);
    const legacySidecar = JSON.parse(JSON.stringify(characters)) as Record<string, Tree>;
    (legacySidecar["C1001"] as Tree)["systemTags"] = {};
    assert.throws(() => session.applyDirectEdit({ characters: legacySidecar }), /systemTags/);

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

  it("直编写末端外壳 tags（唯一 TAG 存储）：写后可读、名称校验、未声明键拒绝、回溯还原", async () => {
    const { session } = makeSession("shell-tags", { pause: { ...NO_PAUSE, afterGm: true } });
    await session.continuePipeline(); // seq1 C1001 → 停等玩家
    await session.handlePlayerInput("玩家行动"); // seq2 玩家 → seq3 GM → GM 后停

    // 写外壳 tags：name 挂 aud（harness 注册表 system 条目之一）
    const edit = stateClone(session);
    writeTags(edit.characters["C1001"]!, "name", [{ name: "aud", level: 2 }]);
    session.applyDirectEdit({ characters: edit.characters });
    const written = (session.getState() as unknown as { characters: Record<string, Tree> }).characters["C1001"]!;
    assert.deepEqual(written["name"], { value: "甲", tags: [{ name: "aud", level: 2 }] }, "tags 落在外壳上");

    // 校验：未知 CID（CID 形态名按 cid 类别判定）拒绝；未声明键整体拒绝（树对拍）
    const badName = stateClone(session);
    writeTags(badName.characters["C1001"]!, "name", [{ name: "C9999", level: 1 }]);
    assert.throws(() => session.applyDirectEdit({ characters: badName.characters }), /未知角色 CID TAG "C9999"/);
    const badPath = stateClone(session);
    (badPath.characters["C1001"] as Tree)["not_declared"] = { value: 1, tags: [] };
    assert.throws(() => session.applyDirectEdit({ characters: badPath.characters }), /未声明的键/);

    // 回溯还原：外壳 tags 随 seq3 的 effects 段一并反转
    session.rollbackTo(2);
    const restored = (session.getState() as unknown as { characters: Record<string, Tree> }).characters["C1001"]!;
    assert.deepEqual(leafAt(restored, "name").tags, []);
  });

  it("cid 类别判定同口径：框架末端与作者末端的外壳 tags 挂现存 CID 成功、未知 CID 拒绝", () => {
    const { session } = makeSession("cid-tags");
    // 框架末端（name）+ 作者末端（attachtags）外壳同挂现存角色 CID（cid 类别已声明 ∧ 实例存在）
    const edit = stateClone(session);
    const c1001 = edit.characters["C1001"]!;
    writeTags(c1001, "name", [{ name: "C1001", level: 1 }]);
    writeTags(c1001, "attachtags", [{ name: "C0", level: 3 }]);
    session.applyDirectEdit({ characters: edit.characters });
    const after = (session.getState() as unknown as { characters: Record<string, Tree> }).characters["C1001"]!;
    assert.deepEqual(leafAt(after, "name").tags, [{ name: "C1001", level: 1 }]);
    assert.deepEqual(leafAt(after, "attachtags").tags, [{ name: "C0", level: 3 }]);

    // 未知 CID：框架末端与作者末端外壳 tags 同口径拒绝（防手误，不落盘）
    const badFramework = stateClone(session);
    writeTags(badFramework.characters["C1001"]!, "name", [{ name: "C9999", level: 1 }]);
    assert.throws(() => session.applyDirectEdit({ characters: badFramework.characters }), /未知角色 CID TAG "C9999"/);
    const badShell = stateClone(session);
    writeTags(badShell.characters["C1001"]!, "attachtags", [{ name: "C9999", level: 1 }]);
    assert.throws(() => session.applyDirectEdit({ characters: badShell.characters }), /未知角色 CID TAG "C9999"/);
  });

  it("直编仅程序调度字段（acted/timer/group/channel/appearance）拒绝且零副作用：live、phase 均不变", async () => {
    const { session } = makeSession("program-fields", { gmIntervalCycles: 5 });
    await session.continuePipeline(); // seq1 C1001 发言 → 停等玩家
    const before = JSON.parse(JSON.stringify(session.getState())) as unknown;
    const phase = session.pipelineInfo.phase;

    for (const field of ["acted", "timer", "group", "channel", "action_used", "appearance"] as const) {
      const edit = stateClone(session);
      const c1001 = edit.characters["C1001"]!;
      const current = readLeaf(c1001, field);
      writeLeaf(
        c1001,
        field,
        typeof current === "boolean" ? !current : typeof current === "number" ? current + 7 : current === null ? 7 : 1,
      );
      assert.throws(() => session.applyDirectEdit({ characters: edit.characters }), /仅程序字段/, field);
    }
    // world.time.clock = 仅程序：直编同样拒绝
    const timeEdit = stateClone(session);
    const time = timeEdit.world["time"] as Record<string, { value: number }>;
    time["clock"]!.value += 1;
    assert.throws(() => session.applyDirectEdit({ world: timeEdit.world }), /仅程序字段.*world\.time\.clock/);
    assert.equal(session.pipelineInfo.phase, phase);
    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), before);
  });

  it("直编 initiative.value 换序：行动顺序立即改变", () => {
    const { session } = makeSession("init-swap", { gmIntervalCycles: 5 });
    assert.equal(session.pipelineInfo.phase, "await_character"); // C0=10 / C1001=25 → C1001 先

    const edit = stateClone(session);
    const c0 = edit.characters["C0"]!;
    const c1 = edit.characters["C1001"]!;
    const v = readLeaf(c0, "initiative.value");
    writeLeaf(c0, "initiative.value", readLeaf(c1, "initiative.value"));
    writeLeaf(c1, "initiative.value", v);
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
    const c0 = edit.characters["C0"]!;
    const c1 = edit.characters["C1001"]!;
    const v = readLeaf(c0, "initiative.value");
    writeLeaf(c0, "initiative.value", readLeaf(c1, "initiative.value"));
    writeLeaf(c1, "initiative.value", v);
    session.applyDirectEdit({ characters: edit.characters });

    // 编辑提交完成后的下一次权限检查必须立即得到新顺序：旧 await_player 不得放行
    assert.equal(session.pipelineInfo.phase, "await_character");
    await assert.rejects(() => session.handlePlayerInput("抢跑"), /不是玩家回合.*C1001/);
    // 继续：C1001 先行动，随后才轮到玩家
    await session.continuePipeline();
    assert.equal(session.pipelineInfo.kind, "character:C1001");
    assert.equal(session.pipelineInfo.phase, "await_player");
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

    // 第一次直编：world.fresh 无既有记录 → 尾部追加
    const first = stateClone(session);
    first.world["fresh"] = 1;
    session.applyDirectEdit({ world: first.world });
    const mid = JSON.parse(JSON.stringify(session.getPipelineCurrent())) as {
      changes?: { setup: { path: string }[]; effects: { path: string; before: unknown; after: unknown }[] };
    };
    assert.deepEqual(mid.changes?.setup ?? [], before.changes?.setup ?? [], "setup 段原样不动");
    const midEffects = mid.changes?.effects ?? [];
    assert.equal(midEffects.length, beforeEffects.length + 1, "既有条目不动 + 尾部追加一条");
    assert.deepEqual(midEffects.slice(0, beforeEffects.length), beforeEffects, "既有 effects 逐字节一致");

    // 第二次直编同路径：改写末条 after，不新增条目（净额链条 before → 新值）
    const second = stateClone(session);
    second.world["fresh"] = 2;
    session.applyDirectEdit({ world: second.world });
    const after = session.getPipelineCurrent();
    assert.deepEqual(after?.changes?.setup ?? [], before.changes?.setup ?? [], "setup 段仍原样不动");
    const afterEffects = after?.changes?.effects ?? [];
    assert.equal(afterEffects.length, beforeEffects.length + 1, "同路径只改写末条 after，条目不增");
    assert.deepEqual(afterEffects.slice(0, beforeEffects.length), beforeEffects, "既有 effects 逐字节一致");
    const fresh = recordsOf(after, "world.fresh");
    assert.equal(fresh.length, 1, "同路径净记录只有一条");
    assert.deepEqual(fresh[0], {
      path: "world.fresh",
      before: null,
      after: { value: 2, tags: [] },
      before_exists: false,
    });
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
    stages: [
      {
        vars: [{ name: "v", expr: "1" }],
        ops: [{ kind: "set", path: "world.hp", op: "=", expr: "v" }],
      },
    ],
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

    // 阶段表达式引用未声明标识符 → 整代 actions 编译拒绝，live/磁盘不变
    const revBefore = session.revision;
    assert.throws(
      () =>
        session.applyDirectEdit({
          world: worldWith(baseWorld, {
            ...DRAIN,
            stages: [{ vars: [{ name: "v", expr: "1 + missing" }], ops: [] }],
          }),
        }),
      /actions 语义校验失败.*未声明的标识符 "missing"/,
    );
    assert.equal(session.revision, revBefore);

    // 非法路径（world.time 系统分支）→ draft 丢弃，revision/live/磁盘均不变
    assert.throws(
      () =>
        session.applyDirectEdit({
          world: worldWith(baseWorld, {
            ...DRAIN,
            stages: [
              { ops: [{ kind: "set", path: "world.time.clock", op: "=", expr: "1" }] },
            ],
          }),
        }),
      /时间系统分支/,
    );
    assert.equal(session.revision, revBefore);
    const afterFail = session.snapshot() as unknown as {
      world: { actions: { stages: { ops: { path: { value: string } }[] }[] }[] };
    };
    assert.equal(afterFail.world.actions[0]?.stages[0]?.ops[0]?.path.value, "world.hp");
    const loadedAfterFail = new GenerationRepository(dir).loadCurrent();
    assert.equal(loadedAfterFail.revision, revBefore);
    assert.equal(
      (
        loadedAfterFail.save.world["actions"] as {
          stages: { ops: { path: { value: string } }[] }[];
        }[]
      )[0]?.stages[0]?.ops[0]?.path.value,
      "world.hp",
    );
  });
});

// ---------------------------------------------------------------------------
// 直编系统变量值：服务端保证提交后存档自洽——chars schema 校验、
// tags 池按档内模板重算（level/bonus/location/channel 经 union sys 项影响池）、
// 组派生沿用 rederiveGroups；cid/isPlayer 身份字段与调度字段直编拒绝且零副作用。
// ---------------------------------------------------------------------------

/** 全部角色 tags 池 = 按档内模板重算值（存档安全网同一口径：投影作用域 + 只读 time）。 */
function assertPoolsMatchTemplate(save: {
  characters: Record<string, any>;
  sys: unknown;
  world: Record<string, unknown>;
}): void {
  const parsed = parseSys(save.sys);
  for (const [cid, tree] of Object.entries(save.characters)) {
    const expected = evalTagsPool(characterEvalScope(tree, save.world), parsed.template.character);
    const shell = tree["has_tag"] as { value: string[] };
    assert.deepEqual(shell.value, expected, `角色 ${cid} 的 has_tag 池应与模板重算一致`);
  }
}

describe("直编系统变量值：池重算与身份字段闸", () => {
  it("直编自由字段 bonus/level/omniscience/location 提交成功，tags 池随模板重算并落盘；timer/channel 拒绝", () => {
    const { session, dir } = makeSession("field-policy-pool");
    const { characters } = stateClone(session);
    const c1001 = characters["C1001"]!;
    writeLeaf(c1001, "bonus", 3);
    writeLeaf(c1001, "level.current", 3);
    writeLeaf(c1001, "level.upgraded", 1);
    writeLeaf(c1001, "omniscience", 4);
    writeLeaf(c1001, "location.name", "loc_B");
    writeLeaf(c1001, "location.level", 2);

    session.applyDirectEdit({ characters });

    const after = session.getState() as unknown as { characters: Record<string, Tree> };
    const got = after.characters["C1001"]!;
    assert.equal(readLeaf(got, "bonus"), 3);
    assert.deepEqual(got["level"], { current: { value: 3, tags: [] }, upgraded: { value: 1, tags: [] } });
    assert.equal(readLeaf(got, "omniscience"), 4);
    assert.deepEqual(got["location"], { name: { value: "loc_B", tags: [] }, level: { value: 2, tags: [] } });
    // 池 = attachtags ∪ cid ∪ 新地点 ∪ upgrade（等级差）∪ bonus（余额）
    const pool = readLeaf(got, "has_tag") as string[];
    for (const name of ["loc_B", "C1001", "upgrade", "bonus"]) assert.ok(pool.includes(name), `池缺 ${name}：${pool.join(",")}`);
    assert.ok(!pool.includes("loc_A"), "旧地点应离开池");

    // 仅程序字段：直编拒绝（树末端值通道）
    const timerEdit = stateClone(session);
    writeLeaf(timerEdit.characters["C1001"]!, "timer", 321);
    assert.throws(() => session.applyDirectEdit({ characters: timerEdit.characters }), /仅程序字段.*timer/);
    const channelEdit = stateClone(session);
    writeLeaf(channelEdit.characters["C1001"]!, "channel", 7);
    assert.throws(() => session.applyDirectEdit({ characters: channelEdit.characters }), /仅程序字段.*channel/);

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

    const cidEdit = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Tree> };
    writeLeaf(cidEdit.characters["C1001"]!, "cid", "C9999");
    assert.throws(() => session.applyDirectEdit({ characters: cidEdit.characters }), /不可修改角色 "C1001" 的 cid/);

    const npcPlayer = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Tree> };
    writeLeaf(npcPlayer.characters["C1001"]!, "isPlayer", true);
    assert.throws(() => session.applyDirectEdit({ characters: npcPlayer.characters }), /不可修改角色 "C1001" 的 isPlayer/);

    const playerOff = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Tree> };
    writeLeaf(playerOff.characters["C0"]!, "isPlayer", false);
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

  it("location 形状闸：name 空 → 拒绝且零副作用；level 是作者扩展，直编按模板声明写值", () => {
    const { session } = makeSession("loc-shape");
    const snapshot = JSON.parse(JSON.stringify(session.getState())) as unknown;
    const revBefore = session.revision;

    const emptyName = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Tree> };
    writeLeaf(emptyName.characters["C1001"]!, "location.name", "");
    assert.throws(() => session.applyDirectEdit({ characters: emptyName.characters }), /location\.name.*非空字符串/);

    assert.equal(session.revision, revBefore);
    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), snapshot);

    // location.level 不再是框架字段（模板声明即作者数值末端），直编可写
    const levelEdit = JSON.parse(JSON.stringify(snapshot)) as { characters: Record<string, Tree> };
    writeLeaf(levelEdit.characters["C1001"]!, "location.level", 2);
    session.applyDirectEdit({ characters: levelEdit.characters });
    const after = session.getState() as unknown as { characters: Record<string, Tree> };
    assert.equal(readLeaf(after.characters["C1001"]!, "location.level"), 2);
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
    const c0 = characters["C0"]!;
    writeLeaf(c0, "level.current", 4);
    writeLeaf(c0, "level.upgraded", 1);
    writeLeaf(c0, "bonus", 2);

    session.applyDirectEdit({ characters });

    const after = session.getState() as unknown as { characters: Record<string, Tree> };
    assert.deepEqual(after.characters["C0"]!["level"], {
      current: { value: 4, tags: [] },
      upgraded: { value: 1, tags: [] },
    });
    assert.equal(readLeaf(after.characters["C0"]!, "bonus"), 2, "直编升级不按曲线发点（只写账本原值）");
    const pool = readLeaf(after.characters["C0"]!, "has_tag") as string[];
    assert.ok(pool.includes("upgrade"), `level.current > upgraded 应并入 upgrade TAG：${pool.join(",")}`);
  });
});

// ---------------------------------------------------------------------------
// 必须有（required）作者节点：装配缺失拒装、直编删除拒绝（消息带路径），可补齐修复。
// ---------------------------------------------------------------------------

const REQUIRED_TEMPLATE_RAW = {
  ...TEST_VARS_TEMPLATE_RAW,
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      quest: {
        required: true as const,
        children: { title: { valueType: "string" as const, required: true as const } },
      },
    },
  },
};
const REQUIRED_VARS = { attachtags: ["aud", "vis"], quest: { title: "任务" } };

describe("直编必须有节点（required）：删除拒绝、装配缺失拒装", () => {
  const worldId = `w-edit-required-${process.pid}`;
  h.setupWorld(
    worldId,
    [
      { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: REQUIRED_VARS },
      { id: "C1001", name: "甲", timer: 0, vars: REQUIRED_VARS },
    ],
    { varsTemplate: REQUIRED_TEMPLATE_RAW },
  );

  it("直编删除 required 容器 / 末端 → 拒绝且 live 零变化（消息带路径）", () => {
    const { session } = makeSession("required-delete", { worldId });
    const before = JSON.parse(JSON.stringify(session.getState())) as unknown;

    const deleteContainer = stateClone(session);
    delete deleteContainer.characters["C1001"]!["quest"];
    assert.throws(
      () => session.applyDirectEdit({ characters: deleteContainer.characters }),
      /必须有字段缺失.*characters\.C1001\.quest/,
    );

    const deleteTerminal = stateClone(session);
    delete (deleteTerminal.characters["C1001"]!["quest"] as Tree)["title"];
    assert.throws(
      () => session.applyDirectEdit({ characters: deleteTerminal.characters }),
      /必须有字段缺失.*characters\.C1001\.quest\.title/,
    );

    assert.deepEqual(JSON.parse(JSON.stringify(session.getState())), before, "draft 丢弃，live 原样");
  });

  it("装配期缺失 required 节点 → 拒装并报路径", () => {
    const rawWorldId = `w-edit-required-missing-${process.pid}`;
    h.setupWorld(
      rawWorldId,
      [
        { id: "C0", name: "玩家", timer: 0, isPlayer: true, vars: REQUIRED_VARS },
        { id: "C1001", name: "甲", timer: 0, vars: { attachtags: ["aud", "vis"] } },
      ],
      { varsTemplate: REQUIRED_TEMPLATE_RAW },
    );
    assert.throws(
      () => h.makeSession(`run-edit-required-missing-${process.pid}`, rawWorldId),
      /必须有字段缺失.*characters\.C1001\.quest/,
    );
  });
});

// ---------------------------------------------------------------------------
// 系统末端路径契约：直编作者分叉（系统沿途容器/数组/时间容器）
// world.json 只写 time.season 时，装配以代码缺省补齐 world.time.clock。
// ---------------------------------------------------------------------------

const FORK_WORLD_ID = `w-edit-forks-${process.pid}`;
const FORK_TEMPLATE_RAW = {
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
      tools: { array: { children: { memo: "string" } } },
    },
  },
  types: TEST_VARS_TEMPLATE_RAW.types,
};
h.setupWorld(
  FORK_WORLD_ID,
  [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
  ],
  { varsTemplate: FORK_TEMPLATE_RAW, world: { time: { season: "春" } } },
);

describe("直编作者分叉（系统沿途容器/数组/时间容器）", () => {
  it("world.json 只写 time.season → 代码缺省补齐 clock；直编分叉可写、时钟仍拒写", () => {
    const { session } = makeSession("forks", { worldId: FORK_WORLD_ID });
    const world = session.getState().world as Record<string, any>;
    assert.equal(world["time"]["season"].value, "春");
    assert.equal(world["time"]["clock"].value, 0, "world.time.clock 由代码缺省补齐");

    const edit = stateClone(session);
    const c = edit.characters["C1001"]!;
    (c["location"] as Tree)["region"] = { value: "北境", tags: [] };
    ((c["level"] as Tree))["realm"] = { value: "筑基", tags: [] };
    c["relations"] = [{ cid: { value: "C0", tags: [] }, favor: { value: 5, tags: [] } }];
    c["tools"] = [
      {
        name: { value: "电话", tags: [] },
        methods: { value: ["A"], tags: [] },
        list: { value: ["C0"], tags: [] },
        memo: { value: "备用", tags: [] },
      },
    ];
    (edit.world["time"] as Tree)["season"] = { value: "夏", tags: [] };
    session.applyDirectEdit({ world: edit.world, characters: edit.characters });

    const after = session.getState() as unknown as {
      world: Record<string, any>;
      characters: Record<string, Record<string, any>>;
    };
    const c1 = after.characters["C1001"]!;
    assert.equal(c1["location"]["region"].value, "北境");
    assert.equal(c1["level"]["realm"].value, "筑基");
    assert.equal(c1["relations"][0]["favor"].value, 5);
    assert.equal(c1["tools"][0]["memo"].value, "备用");
    assert.equal(after.world["time"]["season"].value, "夏", "time 下的作者分叉可直编");
    assert.equal(after.world["time"]["clock"].value, 0, "直编未动时钟");

    const bad = stateClone(session);
    (bad.world["time"] as Tree)["clock"] = { value: 5, tags: [] };
    assert.throws(
      () => session.applyDirectEdit({ world: bad.world }),
      /仅程序字段（world\.time\.clock）直接编辑拒绝写入/,
    );
  });
});
