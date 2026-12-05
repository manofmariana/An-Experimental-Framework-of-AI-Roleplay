/**
 * 游玩页只读侧栏：状态 / 事件两个视图（session store 投影）。
 *
 * 与对话流解耦：本视图只读 getState() 的当前权威状态并渲染——不注入命令通道、
 * 不发快照查询、不触碰流式槽。页签切换只换显示区与文本；提交由 transition 触发页面
 * 调 render() 刷新。编辑入口（直接编辑真相层）归页面：独立按钮、LLM 在途禁用；
 * 本视图不承载编辑。
 *
 * 结构：`#sidepanel > head(分段页签) + .side-body`，body 内为状态面板（views/status-panel，
 * 自带视角工具条与模板区/兜底树）和事件面板（`.side-events-panel`）。两个子区按页签切 display。
 * 状态栏模板与模板编辑入口归页面，本视图只把 getTemplate / onEditTemplate 透传给面板。
 *
 * 页签是 tablist/tab 语义（选中态同步 active / is-active / aria-selected）；head 兼作分段控件
 * 宿主（页签按钮为其直接子节点），窄屏抽屉模式可注入 onClose 在 head 尾端追加关闭钮。
 * 外部（页面）把「编辑」按钮插在本视图中页签与关闭钮之间，故 head 的直接子节点次序稳定可依赖。
 *
 * 事件视图双形态：默认「时间线」逐条可读事件卡（序号/id/时间/标签/内容/已知者），
 * 可切「原始 JSON」查看事件数组全文（调试口径，永不丢失）。
 *
 * el/getState/statusMode/getTemplate/onEditTemplate/initialView/onClose 注入，import 期零副作用。
 */

import { createStatusMode, createStatusPanel } from "./status-panel.js";

export const SIDE_VIEWS = [
  { id: "state", label: "状态" },
  { id: "events", label: "事件" },
];

/** 无会话时的占位文案（与状态面板同口径）。 */
const EMPTY_TEXT = "（数据未到——等待服务端推送）";
/** 有会话但零事件时的占位文案。 */
const EMPTY_EVENTS_TEXT = "（本会话还没有事件）";

/** 事件视图形态。 */
const EVENTS_MODE = { LIST: "list", RAW: "raw" };

/** 页签 id → 合法视图（未知值回退事件页）。 */
function normalizeView(value) {
  return value === "state" ? "state" : "events";
}

/** 事件视图形态 → 合法值（未知值回退时间线）。 */
function normalizeEventsMode(value) {
  return value === EVENTS_MODE.RAW ? EVENTS_MODE.RAW : EVENTS_MODE.LIST;
}

/** 末端外壳 {value, tags} → 裸值；非外壳原样返回。 */
function shellValue(value) {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "value" in value) {
    return value.value;
  }
  return value;
}

/** 外壳 tags（或裸字符串数组）→ 字符串标签列表。 */
function shellTags(value) {
  const raw = value !== null && typeof value === "object" && !Array.isArray(value) ? value.tags : value;
  if (!Array.isArray(raw)) return [];
  return raw.filter((tag) => typeof tag === "string" && tag !== "");
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {() => object} deps.getState session store 只读快照（runId/world/characters/status/events）
 * @param {object} [deps.statusMode] 状态栏视角偏好（缺省新建 localStorage 持久化实例）
 * @param {() => object|null} [deps.getTemplate] 状态栏模板（透传给状态面板）
 * @param {() => void} [deps.onEditTemplate] 状态栏模板编辑入口（透传给状态面板）
 * @param {string} [deps.initialView] 初始页签（"state" | "events"，缺省事件页）
 * @param {() => void} [deps.onClose] 窄屏抽屉关闭回调（提供时 head 尾端渲染关闭钮）
 * @returns {{root: any, head: any, render: () => void, setView: (view: string) => void,
 *   view: () => string, setEventsMode: (mode: string) => void, eventsMode: () => string}}
 */
export function createSidePanel({
  el,
  getState,
  statusMode = createStatusMode(),
  getTemplate,
  onEditTemplate,
  initialView = "events",
  onClose,
}) {
  let view = normalizeView(initialView);
  let eventMode = EVENTS_MODE.LIST;
  const root = el("div");
  root.id = "sidepanel";
  // head 即分段控件宿主：页签为直接子节点，外部编辑钮/关闭钮同挂于此
  const head = el("div", "btns of-segmented of-segmented--sm side-tabs");
  head.setAttribute?.("role", "tablist");
  head.setAttribute?.("aria-label", "侧栏视图");
  /** 页签按钮（id + 节点），重渲时同步选中态与 aria。 */
  const tabs = [];
  for (const item of SIDE_VIEWS) {
    const b = el("button", "act of-segmented__item side-tab", item.label);
    b.type = "button";
    b.onclick = () => setView(item.id);
    head.appendChild(b);
    tabs.push({ id: item.id, node: b });
  }
  if (typeof onClose === "function") {
    const closeBtn = el("button", "side-close-btn", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute?.("aria-label", "关闭侧栏");
    closeBtn.onclick = () => onClose();
    head.appendChild(closeBtn);
  }

  const body = el("div", "side-body");
  const statusPanel = createStatusPanel({ el, getState, mode: statusMode, getTemplate, onEditTemplate });

  // ---- 事件面板：工具条（计数 + 形态切换）+ 时间线 + 原始 JSON ----
  const eventsPanel = el("div", "side-events-panel");
  const eventsToolbar = el("div", "side-events-toolbar");
  const eventsCount = el("span", "side-events-count", "共 0 条事件");
  const eventsSeg = el("div", "of-segmented of-segmented--sm side-events-seg");
  eventsSeg.setAttribute?.("role", "group");
  eventsSeg.setAttribute?.("aria-label", "事件视图形态");
  const listBtn = el("button", "act of-segmented__item", "时间线");
  const rawBtn = el("button", "act of-segmented__item", "JSON");
  listBtn.type = "button";
  rawBtn.type = "button";
  listBtn.onclick = () => setEventsMode(EVENTS_MODE.LIST);
  rawBtn.onclick = () => setEventsMode(EVENTS_MODE.RAW);
  eventsSeg.append(listBtn, rawBtn);
  eventsToolbar.append(eventsCount, eventsSeg);

  const eventsList = el("div", "side-events-list");
  const eventsRaw = el("pre", "side-events-raw", EMPTY_TEXT);
  eventsPanel.append(eventsToolbar, eventsList, eventsRaw);

  body.append(statusPanel.root, eventsPanel);
  root.append(head, body);

  function setView(next) {
    view = normalizeView(next);
    render();
  }

  function setEventsMode(next) {
    eventMode = normalizeEventsMode(next);
    render();
  }

  function renderTabs() {
    for (const tab of tabs) {
      const isActive = tab.id === view;
      tab.node.classList.toggle("active", isActive);
      tab.node.classList.toggle("is-active", isActive);
      tab.node.setAttribute?.("aria-selected", isActive ? "true" : "false");
      tab.node.setAttribute?.("role", "tab");
    }
  }

  function renderModeButtons() {
    const listMode = eventMode === EVENTS_MODE.LIST;
    for (const [node, active] of [
      [listBtn, listMode],
      [rawBtn, !listMode],
    ]) {
      node.classList.toggle("active", active);
      node.classList.toggle("is-active", active);
      node.setAttribute?.("aria-pressed", active ? "true" : "false");
    }
  }

  /** 事件正文：content → summary → 兜底结构化简摘（末端外壳逐层解包）。 */
  function eventBodyText(event) {
    for (const key of ["content", "summary"]) {
      const value = shellValue(event?.[key]);
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    let json = "";
    try {
      json = JSON.stringify(shellValue(event) ?? event) ?? "";
    } catch {
      json = "";
    }
    return json.length > 120 ? `${json.slice(0, 120)}…` : json;
  }

  /** 已知者简标（known_by / knownBy；支持外壳数组与字符串数组）。 */
  function eventKnownBy(event) {
    const raw = shellValue(event?.known_by ?? event?.knownBy);
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    const labels = [];
    for (const item of list) {
      const value = shellValue(item);
      if (typeof value === "string" && value !== "" && !labels.includes(value)) labels.push(value);
    }
    return labels.length > 0 ? `已知者：${labels.join("、")}` : "";
  }

  function renderEventCard(event, index) {
    const card = el("div", "event-card");
    const headRow = el("div", "event-card-head");
    headRow.appendChild(el("span", "event-seq", `#${index + 1}`));
    const id = shellValue(event?.id);
    if (typeof id === "string" && id !== "") headRow.appendChild(el("span", "event-id", id));
    const time = shellValue(event?.t);
    if (typeof time === "number") headRow.appendChild(el("span", "event-time", `T${time}`));

    const tags = [];
    for (const tag of [...shellTags(event?.tags), ...shellTags(event?.kind)]) {
      if (!tags.includes(tag)) tags.push(tag);
    }
    if (tags.length > 0) {
      const tagRow = el("div", "event-tags");
      for (const tag of tags) tagRow.appendChild(el("span", "event-tag", tag));
      headRow.appendChild(tagRow);
    }
    card.appendChild(headRow);

    card.appendChild(el("div", "event-card-body", eventBodyText(event)));
    const known = eventKnownBy(event);
    if (known !== "") card.appendChild(el("div", "event-card-known", known));
    return card;
  }

  function renderEvents(state) {
    const events = Array.isArray(state.events) ? state.events : [];
    eventsCount.textContent = `共 ${events.length} 条事件`;
    eventsList.textContent = "";
    if (state.runId === null || state.runId === undefined) {
      eventsList.appendChild(el("div", "side-events-empty", EMPTY_TEXT));
    } else if (events.length === 0) {
      eventsList.appendChild(el("div", "side-events-empty", EMPTY_EVENTS_TEXT));
    } else {
      events.forEach((event, index) => eventsList.appendChild(renderEventCard(event, index)));
    }
    eventsRaw.textContent =
      state.runId === null || state.runId === undefined ? EMPTY_TEXT : JSON.stringify(state.events, null, 2);
    const listMode = eventMode === EVENTS_MODE.LIST;
    eventsList.style.display = listMode ? "" : "none";
    eventsRaw.style.display = listMode ? "none" : "";
    renderModeButtons();
  }

  function render() {
    const state = getState() ?? {};
    renderTabs();
    statusPanel.render(); // 状态面板自持占位/树，始终重渲
    renderEvents(state);
    const showState = view === "state";
    statusPanel.root.style.display = showState ? "" : "none";
    eventsPanel.style.display = showState ? "none" : "";
  }

  render();
  return {
    root,
    head,
    render,
    setView,
    view: () => view,
    setEventsMode,
    eventsMode: () => eventMode,
  };
}
