/**
 * 游玩页侧栏分家契约（源码级守护）：play.js 模块加载即构造 WebSocket/location，
 * 无法在 node:test 里 import，这里改为断言源码里的侧栏路径保持只读——
 * - 状态/事件页签只切视图 + 按 store 渲染，不发任何命令（尤其 query snapshot：
 *   快照会整份替换 store 并清空流式槽，把在途升级轮的流式卡片清掉）；
 * - 侧栏渲染函数不触碰流区（streamView/clearStream）；
 * - 编辑入口独立，LLM 在途（streaming 槽非空）禁用。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync(new URL("../web/pages/play.js", import.meta.url), "utf8");

/** 源码切片（含 start 不含 end；两端标记必须存在，防止断言在无匹配时空转）。 */
function sliceBetween(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `未找到起始标记：${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `未找到结束标记：${endMarker}`);
  return source.slice(start, end);
}

describe("游玩页侧栏：只读、与对话流解耦", () => {
  it("状态/事件页签只切视图并从 store 渲染，不发命令/快照查询", () => {
    const block = sliceBetween(
      'for (const [cmd, label] of [["state", "状态"], ["events", "事件"]]) {',
      'editStateBtn = el("button", "act", "编辑");',
    );
    assert.match(block, /sideView = cmd;/);
    assert.match(block, /renderSidePanel\(\);/);
    assert.doesNotMatch(block, /sendCmd\(|sendCommand\(|query/);
  });

  it("侧栏渲染只读 store，不触碰流区（不清流、不重渲对话）", () => {
    const render = sliceBetween("function renderSidePanel() {", "// store 订阅 → 重渲");
    assert.match(render, /S\(\)\.world/);
    assert.doesNotMatch(render, /streamView|clearStream|sendCmd|sendCommand|protocol\./);
  });

  it("编辑入口独立，LLM 在途（streaming 槽）禁用", () => {
    assert.match(source, /editStateBtn\.disabled = streaming \|\| state\.runId === null;/);
    assert.match(source, /editStateBtn\.title = "直接编辑真相层（变量 \+ 事件）；LLM 运行中不可用";/);
  });
});
