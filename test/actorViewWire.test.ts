/**
 * 玩家角色注入投影的服务端接线（application 套件；真实 GameSession + 临时世界包，fake LLM）：
 * - snapshot 必带 actorView（玩家 CID 定位、可联系对象、动作可见集）；
 * - 提交改变玩家投影 → Transition 携带 changed.actorView；无变化的提交不携带；
 * - 新会话重建后投影基准重置（相同投影也重新携带一次）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import type { SessionFactory } from "../src/application/sessionFactory.js";
import type { SessionTransition } from "../src/application/transitionProjection.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-actor-view-wire-");
const WORLD_ID = `w-view-${process.pid}`;

// 两名后台 NPC（timer 未到期 → 可联系对象），玩家在 loc_A。
h.setupWorld(WORLD_ID, [
  { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
  { id: "C1001", name: "甲", location: "loc_A", timer: 1000 },
  { id: "C1002", name: "乙", location: "loc_B", timer: 2000 },
]);

/** 新会话（同地同刻的玩家 + 甲成组 → 建会话时的先攻重投各一枚骰子）。 */
function makeSession(tag: string): GameSession {
  return h.makeSession(`run-view-${tag}-${process.pid}`, WORLD_ID, { dice: [5, 20] });
}

/** 协调器 + 假 factory（真实会话由入参供给）+ 广播收集。 */
function coordinatorWith(next: () => GameSession): {
  coordinator: SessionCoordinator;
  transitions: SessionTransition[];
} {
  const transitions: SessionTransition[] = [];
  const factory: SessionFactory = {
    create: () => next() as never,
    resume: () => next() as never,
  };
  const coordinator = new SessionCoordinator(() => ({}) as never, { newRunId: () => "run-view" }, factory);
  coordinator.onTransition = (transition) => transitions.push(transition);
  return { coordinator, transitions };
}

/** 直编角色表：只改可联系 NPC 甲的名字（free 写权），其余原样回写。 */
function charactersWithContactName(session: GameSession, name: string): Record<string, unknown> {
  const characters = structuredClone(session.getState().characters) as Record<string, Record<string, unknown>>;
  const npc = characters["C1001"];
  if (npc === undefined) throw new Error("缺少角色 C1001");
  npc["name"] = { value: name, tags: [] };
  return characters;
}

describe("玩家角色注入投影下行接线", () => {
  it("snapshot 必带 actorView：玩家定位、可联系对象、动作可见集", async () => {
    const session = makeSession("snapshot");
    const { coordinator } = coordinatorWith(() => session);
    await coordinator.execute({ type: "new_session" });

    const { actorView } = coordinator.query("snapshot");
    assert.ok(actorView !== null, "有玩家角色 → 必带投影");
    assert.equal(actorView.cid, "C0");
    assert.deepEqual(
      actorView.contact.reachableCids.map((candidate) => candidate.cid),
      ["C1001", "C1002"],
    );
    assert.deepEqual(actorView.actions.available, [], "测试世界包无动作定义 = 空可见集");
  });

  it("提交改变玩家投影 → 携带 changed.actorView；无变化的提交不携带", async () => {
    const session = makeSession("transitions");
    const { coordinator, transitions } = coordinatorWith(() => session);
    await coordinator.execute({ type: "new_session" });

    // 1) 首次提交：无基准 → 必带
    await coordinator.execute({
      type: "direct_edit",
      payload: { characters: charactersWithContactName(session, "甲改名") },
    });
    // 2) 无关提交（world 加末端）→ 投影未变 → 不携带
    await coordinator.execute({
      type: "direct_edit",
      payload: { world: { ...(session.getState().world as Record<string, unknown>), fresh: { value: 1, tags: [] } } },
    });

    assert.equal(transitions.length, 2);
    const carried = transitions[0]!.changed.actorView;
    assert.ok(carried !== undefined && carried !== null);
    assert.equal(carried.cid, "C0");
    assert.equal(carried.contact.reachableCids.find((candidate) => candidate.cid === "C1001")?.name, "甲改名");
    assert.equal(transitions[1]!.changed.actorView, undefined);
  });

  it("新会话重建后投影基准重置：相同投影也重新携带一次", async () => {
    const queue = [makeSession("switch-a"), makeSession("switch-b")];
    const { coordinator, transitions } = coordinatorWith(() => {
      const next = queue.shift();
      if (next === undefined) throw new Error("会话队列耗尽");
      return next;
    });

    await coordinator.execute({ type: "new_session" });
    await coordinator.execute({ type: "direct_edit", payload: { characters: charactersWithContactName(coordinator.ensure(), "甲乙") } });
    await coordinator.execute({ type: "new_session" });
    await coordinator.execute({ type: "direct_edit", payload: { characters: charactersWithContactName(coordinator.ensure(), "甲乙") } });

    assert.equal(transitions.length, 2);
    // 两代会话的投影相同：若基准未重置，第二代不会携带 actorView
    assert.ok(transitions[0]!.changed.actorView !== undefined);
    assert.deepEqual(transitions[1]!.changed.actorView, transitions[0]!.changed.actorView);
  });
});
