/**
 * WebDisplay 的升级子对话交互口：skillChoice 广播请求并等待 resolveSkillChoice 收口，
 * abort 拒绝为 LLMAbortedError（流程据此走 interrupted），轮次不符/无在途 = 抛错。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LLMAbortedError } from "../src/llm/chatPort.js";
import { WebDisplay } from "../src/server/display.js";

const REQUEST = {
  cid: "C0",
  name: "玩家",
  round: 1,
  totalRounds: 1,
  options: [
    { name: "灵光", describe: "灵光的描述", effects: "灵光效果", action: "灵光" },
  ],
  previous: [],
};

function makeDisplay(): { display: WebDisplay; messages: any[] } {
  const messages: any[] = [];
  return { display: new WebDisplay("run-1", (msg) => messages.push(msg)), messages };
}

describe("WebDisplay 技能选择交互", () => {
  it("广播 skill_choice_request，resolveSkillChoice 解析并广播 settled", async () => {
    const { display, messages } = makeDisplay();
    const pending = display.skillChoice(REQUEST, new AbortController().signal);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].type, "skill_choice_request");
    assert.equal(messages[0].runId, "run-1");
    assert.equal(messages[0].agent, "skill:C0");
    assert.equal(messages[0].round, 1);
    assert.equal(messages[0].options[0].name, "灵光");

    display.resolveSkillChoice(1, "灵光");
    assert.equal(await pending, "灵光");
    assert.equal(messages.at(-1).type, "skill_choice_settled");
    assert.equal(messages.at(-1).choice, "灵光");
    assert.equal(display.pendingSkillChoice(), null);
  });

  it("abort 拒绝为 LLMAbortedError（交给流程走 interrupted）", async () => {
    const { display } = makeDisplay();
    const controller = new AbortController();
    const pending = display.skillChoice(REQUEST, controller.signal);
    controller.abort();
    await assert.rejects(pending, (err: unknown) => err instanceof LLMAbortedError);
    assert.equal(display.pendingSkillChoice(), null);
  });

  it("轮次不符/无在途拒绝；重连重发同一条请求", async () => {
    const { display, messages } = makeDisplay();
    assert.throws(() => display.resolveSkillChoice(1, null), /没有待处理的技能选择/);
    const controller = new AbortController();
    const pending = display.skillChoice(REQUEST, controller.signal);
    assert.throws(() => display.resolveSkillChoice(2, "灵光"), /轮次不符/);
    display.resendSkillChoice();
    assert.equal(messages.filter((msg) => msg.type === "skill_choice_request").length, 2);
    display.resolveSkillChoice(1, null);
    assert.equal(await pending, null);
  });
});
