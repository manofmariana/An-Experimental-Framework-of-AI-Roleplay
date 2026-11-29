import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import type { WorkingSetEntry } from "../src/truth/workingSet.js";
import { buildDecision as decision } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

// ---------------------------------------------------------------------------
// wake 集成（application）：同地后台角色被唤醒 → 邀请投影立即应答 → 接受进组 / 拒绝还原；
// 全程不触发 GM、不生成通知条目。
// ---------------------------------------------------------------------------

const h = new SessionHarness("airp-wake-flow-");
const llm = h.llm;
const calls = llm.port.calls;
const charState = h.charState.bind(h);

function stepKinds(session: GameSession): string[] {
  return [...session.getArchive(), session.getPipelineCurrent()!].map((e) => `${e.seq}:${e.kind}`);
}

interface ReadonlyChange {
  readonly path: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

function flat(changes:
  | {
      readonly setup?: readonly ReadonlyChange[];
      readonly effects?: readonly ReadonlyChange[];
    }
  | undefined): readonly ReadonlyChange[] {
  return [...(changes?.setup ?? []), ...(changes?.effects ?? [])];
}

function changeValue(value: unknown): unknown {
  return value !== null && typeof value === "object" && Object.hasOwn(value, "value")
    ? (value as { value: unknown }).value
    : value;
}

function callsText(agent: string): string {
  return calls
    .filter((call) => call.agent === agent)
    .map((call) => call.messages.map((m) => m.content).join("\n"))
    .join("\n");
}

function makeSession(runId: string, worldId: string, dice: number[]): GameSession {
  // 组 1 = C0/C1001（开局先攻 C0=10、C1001=25）；C1002 后台单人组（timer=null）
  return h.makeSession(runId, worldId, { dice, gm: [], gmIntervalCycles: 10 });
}

function setupWorld(worldId: string): void {
  h.setupWorld(worldId, [
    { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
    { id: "C1001", name: "甲", location: "loc_A", timer: 0 },
    { id: "C1002", name: "乙", location: "loc_A", timer: null },
  ]);
}

describe("wake：同地后台角色进入邀请应答，不触发 GM、不生成通知", () => {
  it("接受：目标 timer=clock、并入邀请者组、appearance/acted 置位、无频道", async () => {
    const worldId = `w-wake-accept-${process.pid}`;
    setupWorld(worldId);
    const session = makeSession(`run-wake-accept-${process.pid}`, worldId, [5, 20, 8]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "wake", target: "C1002" }] }),
    ];
    llm.characterQueues["character:C1002"] = [
      decision({ dialogue: "我醒了。", markers: [{ type: "confirm" }] }),
    ];

    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(stepKinds(session), ["1:character:C1001", "2:character:C1002"], "无 GM 步");
    // 唤醒步：目标 timer 从 null 置当前时钟；无 gm_trigger 变更
    const wakeStep = session.getArchive()[0]!;
    assert.ok(
      flat(wakeStep.changes).some(
        (c) => c.path === "characters.C1002.timer" && changeValue(c.before) === null && changeValue(c.after) === 0,
      ),
      "唤醒把目标 timer 置当前时钟（before=null 留痕）",
    );
    assert.ok(!flat(wakeStep.changes).some((c) => c.path === "sys.gm_trigger"), "wake 不立 GM 触发");
    assert.deepEqual((wakeStep.result as { wake?: unknown }).wake, [{ target: "C1002", preWakeTimer: null }]);
    // 目标应答步注入 incoming_wake
    assert.ok(callsText("character:C1002").includes("@C1001 想唤醒你"), "应答步 prompt 注入唤醒通知");
    assert.ok(callsText("character:C1001").includes("@C1002"), "唤醒者 prompt 里有可唤醒对象候选");

    const invitee = charState(session, "C1002");
    const inviter = charState(session, "C1001");
    assert.equal(invitee.timer, 0, "接受后 timer=clock");
    assert.equal(invitee.group, inviter.group, "并入邀请者组");
    assert.equal(invitee.appearance, true, "入组在场位置位");
    assert.equal(invitee.acted, true, "接受算已行动");
    assert.equal(invitee.channel, null, "wake 不分配频道");
    // 工作集只有两条言行、无通知条目
    const workingSet = JSON.parse(
      JSON.stringify(session.snapshot().sys.pipeline.working_set),
    ) as WorkingSetEntry[];
    assert.deepEqual(
      workingSet.map((entry) =>
        "notice" in entry ? entry.notice.type : "cid" in entry ? entry.cid : "directive",
      ),
      ["C1001", "C1002"],
      "wake 不生成通知条目",
    );
  });

  it("拒绝：恢复 preWakeTimer、group 不变、无频道/不计已行动", async () => {
    const worldId = `w-wake-reject-${process.pid}`;
    setupWorld(worldId);
    const session = makeSession(`run-wake-reject-${process.pid}`, worldId, [5, 20]);
    llm.characterQueues["character:C1001"] = [
      decision({ markers: [{ type: "wake", target: "C1002" }] }),
    ];
    llm.characterQueues["character:C1002"] = [decision({ dialogue: "我还不想动。" })];

    await session.continuePipeline();
    assert.equal(session.pipelineInfo.phase, "await_player");
    assert.deepEqual(stepKinds(session), ["1:character:C1001", "2:character:C1002"], "无 GM 步");
    const rejectStep = session.getPipelineCurrent()!;
    assert.equal(
      (rejectStep.result as { invitation?: { kind?: string } }).invitation?.kind,
      "wake",
      "应答步保留 wake 邀请上下文（编辑重放输入）",
    );
    assert.ok(
      flat(rejectStep.changes).some(
        (c) => c.path === "characters.C1002.timer" && changeValue(c.after) === null,
      ),
      "拒绝恢复 preWakeTimer（null）",
    );
    const target = charState(session, "C1002");
    assert.equal(target.timer, null);
    assert.equal(target.group, 0, "group 不变");
    assert.equal(target.appearance, false, "拒绝后回到后台");
    assert.equal(target.acted, false, "拒绝不计入已行动");
    assert.equal(target.channel, null, "wake 不涉及频道");
    assert.equal(charState(session, "C1001").channel, null, "不清理也不分配频道");
  });
});
