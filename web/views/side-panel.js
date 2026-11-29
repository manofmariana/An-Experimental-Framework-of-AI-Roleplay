/**
 * 游玩页只读侧栏：状态 / 事件两个视图（session store 投影）。
 *
 * 与对话流解耦：本视图只读 getState() 的当前权威状态并渲染——不注入命令通道、
 * 不发快照查询、不触碰流式槽。页签切换只换显示区与文本；提交由 transition 触发页面
 * 调 render() 刷新。编辑入口（直接编辑真相层）归页面：独立按钮、LLM 在途禁用；
 * 本视图不承载编辑。
 *
 * 结构：`#sidepanel > head(页签) + .side-body`，body 内为状态面板（views/status-panel，
 * 自带视角工具条与模板区/兜底树）和事件 JSON `<pre>`；两个子区按页签切 display。
 * 状态栏模板与模板编辑入口归页面，本视图只把 getTemplate / onEditTemplate 透传给面板。
 *
 * el/getState/statusMode/getTemplate/onEditTemplate 注入，import 期零副作用。
 */

import { createStatusMode, createStatusPanel } from "./status-panel.js";

export const SIDE_VIEWS = [
  { id: "state", label: "状态" },
  { id: "events", label: "事件" },
];

const EMPTY_TEXT = "（数据未到——等待服务端推送）";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {() => object} deps.getState session store 只读快照（runId/world/characters/status/events）
 * @param {object} [deps.statusMode] 状态栏视角偏好（缺省新建 localStorage 持久化实例）
 * @param {() => object|null} [deps.getTemplate] 状态栏模板（透传给状态面板）
 * @param {() => void} [deps.onEditTemplate] 状态栏模板编辑入口（透传给状态面板）
 * @returns {{root: any, head: any, render: () => void, setView: (view: string) => void, view: () => string}}
 */
export function createSidePanel({ el, getState, statusMode = createStatusMode(), getTemplate, onEditTemplate }) {
  let view = "events";
  const root = el("div");
  root.id = "sidepanel";
  const head = el("div", "btns");
  for (const item of SIDE_VIEWS) {
    const b = el("button", "act", item.label);
    b.onclick = () => setView(item.id);
    head.appendChild(b);
  }

  const body = el("div", "side-body");
  const statusPanel = createStatusPanel({ el, getState, mode: statusMode, getTemplate, onEditTemplate });
  const out = el("pre", null, EMPTY_TEXT);
  body.append(statusPanel.root, out);
  root.append(head, body);

  function setView(next) {
    view = next;
    render();
  }

  function render() {
    const state = getState() ?? {};
    statusPanel.render(); // 状态面板自持占位/树，始终重渲
    if (state.runId === null || state.runId === undefined) {
      out.textContent = EMPTY_TEXT;
    } else {
      out.textContent = JSON.stringify(state.events, null, 2);
    }
    const showState = view === "state";
    statusPanel.root.style.display = showState ? "" : "none";
    out.style.display = showState ? "none" : "";
  }

  render();
  return { root, head, render, setView, view: () => view };
}
