/**
 * WebDisplay 的交互口：overflowChoice 广播请求并等待 resolveOverflowChoice 收口，
 * abort 拒绝为 LLMAbortedError（流程据此走 interrupted），请求 ID 不符/无在途 = 抛错；
 * uiEventBusy 透传广播 ui_event_busy。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LLMAbortedError } from "../src/llm/chatPort.js";
import { WebDisplay } from "../src/server/display.js";

const REQUEST = {
  requestId: "run-1:ovf:1",
  policy: "ask-choose" as const,
  category: "head",
  arrayPath: "characters.C0.equipments.head",
  maxItems: 1,
  existing: [{ index: 0, summary: "铁盔" }],
  incoming: { summary: "皮帽" },
};

function makeDisplay(): { display: WebDisplay; messages: any[] } {
  const messages: any[] = [];
  return { display: new WebDisplay("run-1", (msg) => messages.push(msg)), messages };
}

describe("WebDisplay 交互与忙态广播", () => {
  it("广播 overflow_choice_request，resolveOverflowChoice 解析并广播 settled", async () => {
    const { display, messages } = makeDisplay();
    const pending = display.overflowChoice(REQUEST, new AbortController().signal);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].type, "overflow_choice_request");
    assert.equal(messages[0].runId, "run-1");
    assert.equal(messages[0].choiceId, "run-1:ovf:1");
    assert.equal(messages[0].category, "head");

    display.resolveOverflowChoice("run-1:ovf:1", { kind: "evict", index: 0 });
    assert.deepEqual(await pending, { kind: "evict", index: 0 });
    assert.equal(messages.at(-1).type, "overflow_choice_settled");
    assert.deepEqual(messages.at(-1).resolution, { kind: "evict", index: 0 });
    assert.equal(display.pendingOverflowChoice(), null);
  });

  it("abort 拒绝为 LLMAbortedError", async () => {
    const { display } = makeDisplay();
    const controller = new AbortController();
    const pending = display.overflowChoice(REQUEST, controller.signal);
    controller.abort();
    await assert.rejects(pending, (err: unknown) => err instanceof LLMAbortedError);
    assert.equal(display.pendingOverflowChoice(), null);
  });

  it("请求 ID 不符/无在途拒绝；重连重发同一条请求", async () => {
    const { display, messages } = makeDisplay();
    assert.throws(() => display.resolveOverflowChoice("run-1:ovf:1", { kind: "skip" }), /没有待处理的溢出选择/);
    const controller = new AbortController();
    const pending = display.overflowChoice(REQUEST, controller.signal);
    assert.throws(() => display.resolveOverflowChoice("run-1:ovf:2", { kind: "skip" }), /请求不符/);
    display.resendOverflowChoice();
    assert.equal(messages.filter((msg) => msg.type === "overflow_choice_request").length, 2);
    display.resolveOverflowChoice("run-1:ovf:1", { kind: "skip" });
    assert.deepEqual(await pending, { kind: "skip" });
  });

  it("uiEventBusy 广播 ui_event_busy", () => {
    const { display, messages } = makeDisplay();
    display.uiEventBusy({ active: true, cid: "C1001", event: "level_up", phase: "deciding" });
    assert.deepEqual(messages, [{ type: "ui_event_busy", active: true, cid: "C1001", event: "level_up", phase: "deciding" }]);
  });
});
