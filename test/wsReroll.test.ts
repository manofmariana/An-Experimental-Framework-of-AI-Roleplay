import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SessionCoordinator } from "../src/application/sessionCoordinator.js";
import { serverHarness } from "./harness/server.js";

/**
 * 原子重 roll 的边角守护：
 * - targetSeq ≤ 1 的协调器护栏（协议层 parse 拒绝由 protocolContract fixture 覆盖）；
 * - 重连同步 = 单条一致 snapshot 单播。
 * 串行/不插队/合并 transition 的领域行为见 test/sessionCoordinator.test.ts。
 */

/** 最小 fake 会话（护栏用例在触达业务方法前即拒绝；方法仅为满足类型/构造）。 */
class FakeSession {
  readonly runId = "temp-run";
  readonly calls: string[] = [];
  readonly revision = 1;
  setBusy(): void {} // runOnSession 包装的 busy 位（直接编辑空闲闸），本测试不观测
  rollbackTo(seq: number): void {
    this.calls.push(`rollback:${seq}`);
  }
  async continuePipeline(): Promise<void> {
    this.calls.push("continue:start");
    await Promise.resolve();
    this.calls.push("continue:end");
  }
  getEvents(): unknown[] { return []; }
  getArchive(): unknown[] { return []; }
  getPipelineCurrent(): null { return null; }
}

function coordinatorWith(session: FakeSession): SessionCoordinator {
  const coordinator = new SessionCoordinator(() => ({}) as never);
  (coordinator as unknown as { session: unknown }).session = session;
  return coordinator;
}

describe("原子重 roll 边角", () => {
  it("rollback_and_continue 拒绝 targetSeq ≤ 1（与旧 reroll 同口径）", async () => {
    const fake = new FakeSession();
    const coordinator = coordinatorWith(fake);
    await assert.rejects(
      coordinator.execute({ type: "rollback_and_continue", targetSeq: 1 }),
      /无效的重 roll 轮次/,
    );
    assert.deepEqual(fake.calls, []);
  });

  it("WS 重连同步 = 单条一致 snapshot 单播（真实连接；D3 取代源码切片断言）", async (t) => {
    const h = await serverHarness(t);
    const a = await h.connect();
    a.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    const snap = await a.waitFor((m) => m.type === "snapshot");

    // 重连：会话活跃时新客户端接入 → 恰收一条 snapshot（旧散装五条已删）
    const b = await h.connect();
    await b.waitFor((m) => m.type === "snapshot");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const snapshots = b.messages.filter((m) => m.type === "snapshot");
    assert.equal(snapshots.length, 1, "重连应恰收一条 snapshot");
    assert.equal(snapshots[0]!.runId, snap.runId);
    assert.deepEqual(
      b.messages.filter((m) => m.type !== "snapshot"),
      [],
      "重连不应收到 snapshot 以外的消息",
    );
    a.close();
    b.close();
  });
});
