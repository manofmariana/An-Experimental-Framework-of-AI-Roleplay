/**
 * 状态栏宿主 view：侧栏「状态」页与底部状态区两个挂载点（zone 只影响根 class、
 * 视角工具条与空模板兜底策略）。
 *
 * 两个渲染来源：
 * - statusbar.json 模板（由页面经 getTemplate 注入）：zones[zone] 有部件 → 经
 *   status-model 展开后交给 status-parts 渲染；side 保留视角工具条与「模板」入口，
 *   bottom 只显示部件；
 * - 兜底树（无模板）：容器/数组/数组元素 = `<details>` 多级菜单，末端 = key/value
 *   卡片（旧行为不变）。side 空模板回退兜底树；bottom 空模板整区隐藏。
 * 模板部件全部被 condition 过滤时：side 显示空提示，bottom 隐藏。
 *
 * 纯展示 + 一处本地偏好：拟真/全知视角经 localStorage 持久化（key 见 MODE_KEY），
 * 无玩家角色时拟真不可用、强制全知。不注入命令通道、不发快照查询、不触碰流式槽；
 * 模板保存走页面注入的 openStatusTemplateEditor（raw JSON PUT /api/statusbar）。
 *
 * 树渲染：根默认展开、嵌套默认收起，用户折叠状态按 path 记忆；末端被 denied 时模糊 +
 * 点击揭示（按 path 记内存 Set，换 runId 清空）。树节点保持同一实例，重渲保存/还原
 * scrollTop；模板部件与兜底树共用同一揭示 Set。
 *
 * el / getState / mode / getTemplate / onEditTemplate 全注入，import 期零副作用。
 */

import { buildStatusView, buildTemplateZones, STATUS_MODE } from "./status-model.js";
import { renderPart } from "./status-parts.js";

/** 视角偏好的 localStorage 键。 */
const MODE_KEY = "ofair.statusMode";

/** 无会话时的占位文案（与侧栏事件页同口径）。 */
const EMPTY_TEXT = "（数据未到——等待服务端推送）";

/** 提示文案：无玩家角色时拟真不可用。 */
const REALISTIC_UNAVAILABLE_TEXT = "无玩家角色，拟真不可用";

/** 模板存在但所有部件都被 condition 过滤时的侧栏提示。 */
const EMPTY_TEMPLATE_TEXT = "（模板未产生可见部件）";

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
 * @param {string} [deps.zone] "side"（侧栏，渲染工具条）| "bottom"（底部区，空模板隐藏）
 * @param {() => object|null} [deps.getTemplate] 当前 statusbar.json 模板（GET /api/statusbar 的 data）
 * @param {() => void} [deps.onEditTemplate] 侧栏「模板」按钮的编辑入口（缺省不渲染按钮）
 * @returns {{root: any, render: () => void}}
 */
export function createStatusPanel({ el, getState, mode, zone = "side", getTemplate, onEditTemplate }) {
  const root = el("div", `status-zone status-zone-${zone}`);
  const tree = el("div", "status-tree");

  let toolbar = null;
  let realisticBtn = null;
  let omniscientBtn = null;
  let templateBtn = null;
  let hint = null;
  /** 只读来源标记（模板 / 兜底）：仅侧栏工具条渲染，无会话时隐藏。 */
  let sourceBadge = null;
  if (zone === "side") {
    toolbar = el("div", "status-toolbar");
    // 视角切换 = 一枚分组按钮：拟真/全知同为组内项，只改偏好、不碰树
    const modeSeg = el("div", "of-segmented of-segmented--sm status-mode-seg");
    modeSeg.setAttribute?.("role", "group");
    modeSeg.setAttribute?.("aria-label", "状态视角");
    realisticBtn = el("button", "act of-segmented__item", "拟真");
    omniscientBtn = el("button", "act of-segmented__item", "全知");
    realisticBtn.type = "button";
    omniscientBtn.type = "button";
    realisticBtn.onclick = () => mode.set(STATUS_MODE.REALISTIC);
    omniscientBtn.onclick = () => mode.set(STATUS_MODE.OMNISCIENT);
    hint = el("span", "status-hint", REALISTIC_UNAVAILABLE_TEXT);
    modeSeg.append(realisticBtn, omniscientBtn);
    toolbar.append(modeSeg);
    if (typeof onEditTemplate === "function") {
      templateBtn = el("button", "act", "模板");
      templateBtn.title = "编辑 statusbar.json 模板（需活跃会话）";
      templateBtn.onclick = () => onEditTemplate();
      toolbar.append(templateBtn);
    }
    sourceBadge = el("span", "status-source-badge", "");
    sourceBadge.hidden = true;
    toolbar.append(sourceBadge, hint);
    root.append(toolbar, tree);
  } else {
    root.append(tree);
  }

  /** 模板部件容器（惰性创建：无模板时保持既有根结构，只有兜底树）。 */
  let parts = null;

  /** 已揭示的 denied 路径（换 runId 清空；兜底树与模板部件共用）。 */
  const revealed = new Set();
  /** 用户折叠的根路径（根默认展开）。 */
  const collapsed = new Set();
  /** 用户展开的嵌套路径（嵌套默认收起）。 */
  const expanded = new Set();
  /** 上次渲染的 runId（undefined = 尚未渲染；null = 无会话）。 */
  let lastRunId;

  function ensureParts() {
    if (parts === null) {
      parts = el("div", "status-parts");
      root.appendChild(parts);
    }
    return parts;
  }

  function renderToolbar(view) {
    if (toolbar === null) return;
    const realistic = view.effectiveMode === STATUS_MODE.REALISTIC;
    realisticBtn.classList.toggle("active", realistic);
    realisticBtn.classList.toggle("is-active", realistic);
    omniscientBtn.classList.toggle("active", !realistic);
    omniscientBtn.classList.toggle("is-active", !realistic);
    realisticBtn.disabled = !view.realisticAvailable;
    realisticBtn.setAttribute?.("aria-pressed", realistic ? "true" : "false");
    omniscientBtn.setAttribute?.("aria-pressed", realistic ? "false" : "true");
    hint.hidden = view.realisticAvailable;
  }

  /** 只读来源标记：无会话隐藏；模板部件生效时「模板」，回退兜底树时「兜底」。 */
  function renderSourceBadge(runId, usingTemplate) {
    if (sourceBadge === null) return;
    if (runId === null) {
      sourceBadge.textContent = "";
      sourceBadge.hidden = true;
      return;
    }
    sourceBadge.hidden = false;
    sourceBadge.textContent = usingTemplate ? "模板" : "兜底";
    sourceBadge.classList.toggle("is-template", usingTemplate);
  }

  function menuOpen(path, depth) {
    return depth === 0 ? !collapsed.has(path) : expanded.has(path);
  }

  /** 切换 denied 揭示状态（模板部件与兜底树卡片共用同一 Set）。 */
  function onToggleReveal(path) {
    const next = !revealed.has(path);
    if (next) revealed.add(path);
    else revealed.delete(path);
    return next;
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
      card.classList.toggle("status-revealed", onToggleReveal(node.path));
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

  /** 渲染兜底树（无模板时的旧行为）。 */
  function renderFallback(runId, view) {
    tree.style.display = "";
    if (runId === null) {
      tree.appendChild(el("div", "status-empty", EMPTY_TEXT));
    } else {
      for (const node of view.roots) tree.appendChild(renderNode(node, 0));
    }
    if (zone === "bottom") {
      root.style.display = "none";
    } else {
      root.style.display = "";
    }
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
    if (templateBtn !== null) templateBtn.disabled = runId === null; // 无会话不开放包基线编辑（避免误写默认包）

    const runChanged = runId !== lastRunId;
    if (runChanged) {
      lastRunId = runId;
      revealed.clear();
      collapsed.clear();
      expanded.clear();
    }
    const scrollTop = runChanged ? 0 : tree.scrollTop;

    // 模板区：有原始部件才展开（全是 condition 过滤 = 来自模板的空态，不回退兜底树）
    const template = typeof getTemplate === "function" ? (getTemplate() ?? null) : null;
    const rawParts = template?.zones?.[zone];
    const zoneParts = Array.isArray(rawParts) ? rawParts : [];
    let templateViews = null;
    if (zoneParts.length > 0) {
      const built = buildTemplateZones({
        template,
        world: state.world,
        characters: state.characters,
        status: state.status,
        mode: mode.get(),
      });
      templateViews = built[zone] ?? [];
    }

    tree.textContent = "";
    if (templateViews !== null) {
      const partsEl = ensureParts();
      partsEl.textContent = "";
      partsEl.style.display = "";
      for (const part of templateViews) {
        partsEl.appendChild(
          renderPart(part, { el, renderNode, revealed, onToggleReveal }),
        );
      }
      tree.style.display = "none";
      if (zone === "bottom") {
        if (templateViews.length === 0) root.style.display = "none";
        else root.style.display = "";
      } else {
        root.style.display = "";
        if (templateViews.length === 0) {
          partsEl.appendChild(el("div", "status-empty", EMPTY_TEMPLATE_TEXT));
        }
      }
    } else {
      if (parts !== null) {
        parts.textContent = "";
        parts.style.display = "none";
      }
      renderFallback(runId, view);
    }
    renderSourceBadge(runId, templateViews !== null);
    tree.scrollTop = scrollTop;
  }

  // 视角切换由订阅统一重渲（点击只改偏好，不重复手调 render）
  mode.subscribe(render);
  render();
  return { root, render };
}

/**
 * 极简 statusbar.json 模板编辑器（modal）：raw JSON 文本 → PUT /api/statusbar。
 *
 * 本地 JSON 解析错误显示在错误行、不发请求；保存失败显示服务端消息（400 校验 / 500
 * 文件损坏）。模板是无脚本 JSON：不做 eval、不把模板文本写入 innerHTML。
 * 打开时从 getTemplate 取当前模板预填；保存成功经 onSaved(data.zones) 交回页面刷新。
 *
 * 所有 DOM 构造与挂载经注入（mountModal / trackModal 可选）；import 期零副作用。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {(path: string, method?: string, body?: unknown) => Promise<any>} deps.api HTTP 助手
 * @param {() => object|null} [deps.getTemplate] 当前模板（预填 textarea）
 * @param {(overlay: any) => void} [deps.mountModal] 挂载入口（缺省 document.body）
 * @param {(overlay: any) => (() => void)|void} [deps.trackModal] 会话 modal 注册（返回 close）
 * @param {(zones: unknown) => void} [deps.onSaved] 保存成功回调
 * @returns {any} overlay（便于测试/调用方持有）
 */
export function openStatusTemplateEditor({ el, api, getTemplate, mountModal, trackModal, onSaved }) {
  const overlay = el("div", "modal-overlay");
  const box = el("div", "modal-box status-template-editor");
  box.appendChild(el("h3", null, "状态栏模板（statusbar.json）"));
  box.appendChild(
    el(
      "div",
      "muted",
      "zones.side / zones.bottom 为有序部件列表（menu / card / progress / text）；保存后立即重渲。模板是无脚本 JSON。",
    ),
  );

  const textarea = el("textarea", "state-editor-textarea");
  textarea.style.minHeight = "40vh"; // 模态框高度自适应时给编辑区一个可用下限
  const current = typeof getTemplate === "function" ? (getTemplate() ?? null) : null;
  textarea.value = JSON.stringify(current ?? { zones: { side: [], bottom: [] } }, null, 2);

  const errorLine = el("div", "line-error");
  const actions = el("div", "modal-actions");
  const saveBtn = el("button", "act", "保存");
  const cancelBtn = el("button", "act", "取消");
  actions.append(saveBtn, cancelBtn);
  box.append(textarea, errorLine, actions);
  overlay.appendChild(box);

  // 注册到会话 modal 生命周期（runId 变化统一关闭）；无 trackModal 时自己摘除
  const tracked = typeof trackModal === "function" ? trackModal(overlay) : null;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (typeof tracked === "function") tracked();
    else overlay.remove();
  }

  cancelBtn.onclick = close;
  overlay.onclick = (event) => {
    if (event?.target === overlay) close();
  };

  let saving = false;
  saveBtn.onclick = async () => {
    if (saving) return;
    errorLine.textContent = "";
    let parsed;
    try {
      parsed = JSON.parse(textarea.value);
    } catch (err) {
      errorLine.textContent = `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`;
      return;
    }
    const zones = parsed?.zones ?? parsed;
    saving = true;
    saveBtn.disabled = true;
    try {
      const data = await api("/api/statusbar", "PUT", { zones });
      const savedZones =
        data !== null && typeof data === "object" && data.zones !== undefined ? data.zones : zones;
      if (typeof onSaved === "function") onSaved(savedZones);
      close();
    } catch (err) {
      errorLine.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  };

  if (typeof mountModal === "function") mountModal(overlay);
  else globalThis.document?.body?.appendChild(overlay);
  return overlay;
}
