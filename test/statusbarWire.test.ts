/**
 * 人类用户状态投影的服务端接线（application 套件；真实 GameSession + 临时世界包，fake LLM）：
 * - snapshot 必带 status（playerCid 由 isPlayer 末端定位；玩家自身不因 fappear 被 denied）；
 * - 提交后 status 变化 → Transition 携带 changed.status，无变化 → 不携带；
 * - 新会话重建后投影基准重置（相同投影也重新携带一次）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GameSession } from "../src/application/gameSession.js";
import { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import type { SessionFactory } from "../src/application/sessionFactory.js";
import type { SessionTransition } from "../src/application/transitionProjection.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-statusbar-wire-");
const WORLD_ID = `w-status-${process.pid}`;

// 世界包必须至少一个 characters/*.json manifest；C1001 的 timer 与玩家错开（不同组），
// 开局保持后台（appearance=false）——其末端对权重 0 的玩家整体不可见，正好覆盖真实装配
// 路径上的 fappear 规则。
h.setupWorld(WORLD_ID, [
  { id: "C0", name: "玩家", location: "loc_A", timer: 0, isPlayer: true },
  { id: "C1001", name: "甲", location: "loc_A", timer: 100 },
]);

/** 新会话（同一世界包；C1001 后台 → 拟真投影含其整棵子树）。 */
function makeSession(tag: string): GameSession {
  // 同地同刻的玩家 + 甲成组 → 建会话时的先攻重投各一枚骰子
  return h.makeSession(`run-status-${tag}-${process.pid}`, WORLD_ID, { dice: [5, 20] });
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
  const coordinator = new SessionCoordinator(() => ({}) as never, { newRunId: () => "run-status" }, factory);
  coordinator.onTransition = (transition) => transitions.push(transition);
  return { coordinator, transitions };
}

/** 直编 world 树（在现有树上追加测试模板声明的 fresh 末端；不改 time）。 */
function worldPlusFresh(session: GameSession): Record<string, unknown> {
  return { ...(session.getState().world as Record<string, unknown>), fresh: { value: 1, tags: [] } };
}

describe("人类用户状态投影下行接线", () => {
  it("snapshot 必带 status（playerCid 正确；玩家自身不被 denied，后台角色全末端不可见）", async () => {
    const session = makeSession("snapshot");
    const { coordinator } = coordinatorWith(() => session);
    await coordinator.execute({ type: "new_session" });
    const { status } = coordinator.query("snapshot");
    assert.equal(status.playerCid, "C0");
    assert.ok(status.denied.includes("characters.C1001.name"), "后台角色末端不可见");
    assert.deepEqual(
      status.denied.filter((path) => path.startsWith("characters.C0.")),
      [],
      "玩家自己的变量自豁免",
    );
  });

  it("提交改变 tags → changed.status 携带；紧接着无变化的提交不携带", async () => {
    const session = makeSession("transitions");
    const { coordinator, transitions } = coordinatorWith(() => session);
    await coordinator.execute({ type: "new_session" });

    // 1) 首次提交：lastStatus 无基准 → 必带；vars-tags 给玩家 name 挂 secret@3 → 拟真不可见
    await coordinator.execute({
      type: "direct_edit",
      payload: {
        sys: {
          varsTags: {
            world: {},
            character: { children: { name: { tags: [{ name: "角色感知", level: 3 }] } } },
          },
        },
      },
    });
    // 2) 同一投影下的无关提交（world 加末端）→ 不携带 status
    await coordinator.execute({
      type: "direct_edit",
      payload: { world: worldPlusFresh(session) },
    });

    assert.equal(transitions.length, 2);
    const carried = transitions[0]!.changed.status;
    assert.ok(carried !== undefined);
    assert.equal(carried.playerCid, "C0");
    assert.ok(carried.denied.includes("characters.C0.name"), "vars-tags 挂载使玩家末端不可见");
    assert.ok(carried.denied.includes("characters.C1001.name"));
    assert.equal(transitions[1]!.changed.status, undefined);
  });

  it("新会话重建后投影基准重置：相同投影也重新携带一次", async () => {
    const queue = [makeSession("switch-a"), makeSession("switch-b")];
    const { coordinator, transitions } = coordinatorWith(() => {
      const next = queue.shift();
      if (next === undefined) throw new Error("会话队列耗尽");
      return next;
    });

    await coordinator.execute({ type: "new_session" });
    await coordinator.execute({ type: "direct_edit", payload: { world: worldPlusFresh(coordinator.ensure()) } });
    await coordinator.execute({ type: "new_session" });
    await coordinator.execute({ type: "direct_edit", payload: { world: worldPlusFresh(coordinator.ensure()) } });

    assert.equal(transitions.length, 2);
    // 两代会话的投影相同：若基准未重置，第二代不会携带 status
    assert.ok(transitions[0]!.changed.status !== undefined);
    assert.deepEqual(transitions[1]!.changed.status, transitions[0]!.changed.status);
  });
});
