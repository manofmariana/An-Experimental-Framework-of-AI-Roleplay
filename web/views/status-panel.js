/**
 * 状态栏宿主 view：侧栏「状态」页（替换旧的 JSON `<pre>`），未来底部区共用同一宿主
 * （zone 只影响根 class 与是否渲染视角工具条）。
 *
 * 纯展示 + 一处本地偏好：拟真/全知视角经 localStorage 持久化（key 见 MODE_KEY），
 * 无玩家角色时拟真不可用、强制全知。不注入命令通道、不发快照查询、不触碰流式槽。
 *
 * 树渲染：容器/数组/数组元素 = `<details>` 多级菜单（根默认展开、嵌套默认收起，用户
 * 折叠状态按 path 记忆）；末端 = key/value 卡片；denied 卡片模糊 + 点击揭示（按 path
 * 记内存 Set，换 runId 清空）。树节点保持同一实例，重渲保存/还原 scrollTop。
 *
 * el / getState / mode 全注入，import 期零副作用。
 */

import { buildStatusView, STATUS_MODE } from "./status-model.js";

/** 视角偏好的 localStorage 键。 */
const MODE_KEY = "ofair.statusMode";

/** 无会话时的占位文案（与侧栏事件页同口径）。 */
const EMPTY_TEXT = "（数据未到——等待服务端推送）";

/** 提示文案：无玩家角色时拟真不可用。 */
const REALISTIC_UNAVAILABLE_TEXT = "无玩家角色，拟真不可用";

/**
 * localStorage 持久化的视角状态（注入 storage 便于 unit 测试；缺省 realistic）。
 * storage 不可用（隐私模式/Node 无 localStorage）时退化为纯内存。
 * @param {{ storage?: { getItem(key: string): string | null, setItem(key: string, value: string): void } | null }} [deps]
 * @returns {{ get: () => string, set: (mode: string) => void, subscribe: (fn: () => void) => () => void }}
 */
export function createStatusMode({ storage } = {}) {
  let store = null;
  try {
    store = storage ?? globalThis.localStorage ?? null;
  } catch {
    store = null; // 访问被禁（沙箱 iframe 等）：仅内存
  }
  let current = STATUS_MODE.REALISTIC;
  try {
    if (store?.getItem(MODE_KEY) === STATUS_MODE.OMNISCIENT) current = STATUS_MODE.OMNISCIENT;
  } catch {
    current = STATUS_MODE.REALISTIC;
  }
  const listeners = new Set();

  function persist(next) {
    try {
      store?.setItem(MODE_KEY, next);
    } catch {
      /* 存储不可写：偏好仅本次页内有效 */
    }
  }

  return {
    get: () => current,
    set(mode) {
      const next =
        mode === STATUS_MODE.OMNISCIENT
          ? STATUS_MODE.OMNISCIENT
          : mode === STATUS_MODE.REALISTIC
            ? STATUS_MODE.REALISTIC
            : null;
      if (next === null) return; // 非法值忽略，不污染已持久化偏好
      current = next;
      persist(next);
      for (const fn of [...listeners]) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * 状态栏 DOM view。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {() => object} deps.getState session store 只读快照
 * @param {{ get: () => string, set: (mode: string) => void, subscribe: (fn: () => void) => () => void }} deps.mode 视角偏好
 * @param {string} [deps.zone] "side"（侧栏，渲染工具条）| "bottom"（预留底部区）
 * @returns {{root: any, render: () => void}}
 */
export function createStatusPanel({ el, getState, mode, zone = "side" }) {
  const root = el("div", `status-zone status-zone-${zone}`);
  const tree = el("div", "status-tree");

  let toolbar = null;
  let realisticBtn = null;
  let omniscientBtn = null;
  let hint = null;
  if (zone === "side") {
    toolbar = el("div", "status-toolbar");
    realisticBtn = el("button", "act", "拟真");
    omniscientBtn = el("button", "act", "全知");
    realisticBtn.onclick = () => mode.set(STATUS_MODE.REALISTIC);
    omniscientBtn.onclick = () => mode.set(STATUS_MODE.OMNISCIENT);
    hint = el("span", "status-hint", REALISTIC_UNAVAILABLE_TEXT);
    toolbar.append(realisticBtn, omniscientBtn, hint);
    root.append(toolbar, tree);
  } else {
    root.append(tree);
  }

  /** 已揭示的 denied 路径（换 runId 清空）。 */
  const revealed = new Set();
  /** 用户折叠的根路径（根默认展开）。 */
  const collapsed = new Set();
  /** 用户展开的嵌套路径（嵌套默认收起）。 */
  const expanded = new Set();
  /** 上次渲染的 runId（undefined = 尚未渲染；null = 无会话）。 */
  let lastRunId;

  function renderToolbar(view) {
    if (toolbar === null) return;
    const realistic = view.effectiveMode === STATUS_MODE.REALISTIC;
    realisticBtn.classList.toggle("active", realistic);
    omniscientBtn.classList.toggle("active", !realistic);
    realisticBtn.disabled = !view.realisticAvailable;
    hint.hidden = view.realisticAvailable;
  }

  function menuOpen(path, depth) {
    return depth === 0 ? !collapsed.has(path) : expanded.has(path);
  }

  function renderCard(node) {
    const card = el("div", "status-card");
    const key = el("span", "status-key", node.label);
    const value = el("span", "status-value", node.display);
    card.append(key, value);
    if (!node.denied) return card;
    card.classList.add("status-denied");
    card.title = "点击揭示";
    if (revealed.has(node.path)) card.classList.add("status-revealed");
    card.onclick = () => {
      const next = !revealed.has(node.path);
      if (next) {
        revealed.add(node.path);
        card.classList.add("status-revealed");
      } else {
        revealed.delete(node.path);
        card.classList.remove("status-revealed");
      }
    };
    return card;
  }

  function renderNode(node, depth) {
    if (node.kind === "terminal") return renderCard(node);
    const details = el("details", "status-menu");
    details.open = menuOpen(node.path, depth);
    const summary = el("summary", "status-menu-head", node.label);
    summary.onclick = (event) => {
      event?.preventDefault?.(); // 由本层记账并显式切换，避免与原生默认切换叠加
      const next = !details.open;
      details.open = next;
      if (depth === 0) {
        if (next) collapsed.delete(node.path);
        else collapsed.add(node.path);
      } else if (next) {
        expanded.add(node.path);
      } else {
        expanded.delete(node.path);
      }
    };
    const kids = el("div", "status-menu-kids");
    for (const child of node.children) kids.appendChild(renderNode(child, depth + 1));
    details.append(summary, kids);
    return details;
  }

  function render() {
    const state = getState() ?? {};
    const runId = state.runId ?? null;
    const view = buildStatusView({
      world: state.world,
      characters: state.characters,
      status: state.status,
      mode: mode.get(),
    });
    renderToolbar(view);

    const runChanged = runId !== lastRunId;
    if (runChanged) {
      lastRunId = runId;
      revealed.clear();
      collapsed.clear();
      expanded.clear();
    }
    const scrollTop = runChanged ? 0 : tree.scrollTop;
    tree.textContent = "";
    if (runId === null) {
      tree.appendChild(el("div", "status-empty", EMPTY_TEXT));
    } else {
      for (const node of view.roots) tree.appendChild(renderNode(node, 0));
    }
    tree.scrollTop = scrollTop;
  }

  // 视角切换由订阅统一重渲（点击只改偏好，不重复手调 render）
  mode.subscribe(render);
  render();
  return { root, render };
}
