/**
 * 全局应用壳：侧栏导航 + 顶栏状态 + 内容宿主的纯工厂。
 *
 * 一切依赖（el 构造、storage、doc）由调用方注入；import 期零副作用，
 * 不读全局、不注册监听。文本一律经 textContent 写入。
 * 折叠态（storage 键 NAV_COLLAPSED_KEY）与窄屏抽屉是壳内部 UI 态，
 * 页面身份由 setActivePage 驱动。
 */
import { CONNECTION } from "./session-store.js";
import { createBadge } from "./ui/index.js";

/** 侧栏折叠态的持久化键（"1" = 收起，"0" = 展开）。 */
export const NAV_COLLAPSED_KEY = "ofair.navCollapsed";

/** 六个页签的单一出处：id 与 app.js 的 renderers 键一致。 */
export const NAV_ITEMS = Object.freeze([
  Object.freeze({ id: "play", label: "游玩", shortLabel: "游" }),
  Object.freeze({ id: "sessions", label: "会话", shortLabel: "会" }),
  Object.freeze({ id: "characters", label: "角色", shortLabel: "角" }),
  Object.freeze({ id: "world", label: "世界", shortLabel: "世" }),
  Object.freeze({ id: "prompts", label: "提示词", shortLabel: "提" }),
  Object.freeze({ id: "config", label: "配置", shortLabel: "配" }),
]);

/**
 * 会话状态 → 顶栏展示投影（纯函数，不读全局）。
 *
 * 顶栏只回答三件事：会话身份、连接态、运行态；输入权限等闸门仍归页面。
 *
 * @param {object | null | undefined} state session-store 状态快照（缺字段按缺省兜底）
 * @returns {{runText: string, hasSession: boolean, connectionTone: "success"|"warning"|"danger",
 *            connectionText: string, runStateTone: "neutral"|"accent"|"warning"|"danger",
 *            runStateText: string}}
 */
export function deriveShellStatus(state) {
  const runId = state?.runId ?? null;
  const hasSession = Boolean(runId);

  const connection = state?.connection;
  const connectionTone =
    connection === CONNECTION.OPEN ? "success" : connection === CONNECTION.CONNECTING ? "warning" : "danger";
  const connectionText =
    connection === CONNECTION.OPEN ? "已连接" : connection === CONNECTION.CONNECTING ? "连接中" : "未连接";

  const pipeline = state?.pipeline ?? {};
  const phase = pipeline.phase ?? "await_player";

  let runStateTone = "neutral";
  let runStateText = "待命";
  if (hasSession) {
    if (state?.streaming != null) {
      runStateTone = "accent";
      runStateText = "生成中";
    } else if (pipeline.interrupted === true) {
      runStateTone = "danger";
      runStateText = "已中止";
    } else if (pipeline.pending_incident === true) {
      runStateTone = "warning";
      runStateText = "待突发评估";
    } else if (phase !== "await_player") {
      runStateTone = "warning";
      runStateText = "待继续";
    } else {
      runStateText = "就绪";
    }
  }

  return {
    runText: hasSession ? `会话 ${runId}` : "未开始会话",
    hasSession,
    connectionTone,
    connectionText,
    runStateTone,
    runStateText,
  };
}

/** 取注入的 storage；未注入时尝试全局 localStorage（访问即抛时降级 null）。 */
function resolveStorage(storage) {
  if (storage !== undefined && storage !== null) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 创建应用壳。
 *
 * @param {{el: Function, storage?: object | null, doc?: object | null,
 *          items?: ReadonlyArray<{id: string, label: string, shortLabel: string}>,
 *          initialPage?: string, onNavigate?: (page: string) => void}} options
 * @returns {{root: any, nav: any, topbar: any, content: any,
 *            setActivePage: (page: string) => void, setCollapsed: (next: boolean) => void,
 *            setDrawerOpen: (open: boolean) => void,
 *            updateSessionStatus: (state?: object | null) => void,
 *            getState: () => {activePage: string, collapsed: boolean, drawerOpen: boolean},
 *            dispose: () => void}}
 */
export function createAppShell({
  el,
  storage,
  doc,
  items = NAV_ITEMS,
  initialPage = "play",
  onNavigate,
} = {}) {
  const ownerDoc = doc ?? globalThis.document ?? null;
  const store = resolveStorage(storage);
  const navItems = Array.isArray(items) ? items : NAV_ITEMS;

  const ui = { activePage: initialPage, collapsed: false, drawerOpen: false };
  let disposed = false;

  // ---- 折叠态持久化（读写都容错：不可用时纯内存） ----
  function readCollapsed() {
    try {
      return store?.getItem(NAV_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  }
  function writeCollapsed(value) {
    try {
      store?.setItem(NAV_COLLAPSED_KEY, value ? "1" : "0");
    } catch {
      /* 存储不可用 → 只保留内存态 */
    }
  }

  // ---- 结构 ----
  const root = el("div", "app-shell");

  const backdrop = el("div", "shell-backdrop");
  backdrop.hidden = true;
  backdrop.onclick = () => setDrawerOpen(false);

  const nav = el("nav", "shell-nav");
  nav.id = "side";
  nav.setAttribute("aria-label", "主导航");

  const navHead = el("div", "shell-nav-head");
  const brand = el("span", "brand");
  brand.appendChild(el("span", "shell-brand-full", "Ofair"));
  brand.appendChild(el("span", "shell-brand-short", "Of"));

  const collapseBtn = el("button", "shell-collapse-btn");
  collapseBtn.type = "button";
  collapseBtn.textContent = "«";
  collapseBtn.setAttribute("aria-label", "收起侧栏");
  collapseBtn.setAttribute("aria-expanded", "true");
  collapseBtn.onclick = () => setCollapsed(!ui.collapsed);
  navHead.append(brand, collapseBtn);

  const navList = el("div", "shell-nav-list");
  const navButtons = new Map();
  for (const item of navItems) {
    const button = el("button", "shell-nav-item");
    button.type = "button";
    button.title = item.label;
    button.setAttribute("data-page", item.id);
    button.append(el("span", "shell-nav-short", item.shortLabel), el("span", "shell-nav-label", item.label));
    button.onclick = () => {
      setActivePage(item.id);
      setDrawerOpen(false);
      if (typeof onNavigate === "function") onNavigate(item.id);
    };
    navButtons.set(item.id, button);
    navList.appendChild(button);
  }
  nav.append(navHead, navList);

  const main = el("div", "shell-main");
  main.id = "shell-main";

  const topbar = el("header", "shell-topbar");
  topbar.id = "topbar";

  const topbarLeft = el("div", "shell-topbar-left");
  const menuBtn = el("button", "shell-menu-btn");
  menuBtn.type = "button";
  menuBtn.textContent = "☰";
  menuBtn.setAttribute("aria-label", "打开导航");
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.onclick = () => setDrawerOpen(!ui.drawerOpen);

  const pageTitle = el("h1", "shell-page-title");
  topbarLeft.append(menuBtn, pageTitle);

  const topbarStatus = el("div", "shell-topbar-status");
  const runText = el("span", "shell-run-text", "未开始会话");
  const connectionBadge = createBadge({ el, text: "未连接", tone: "danger" });
  const runStateBadge = createBadge({ el, text: "待命", tone: "neutral" });
  topbarStatus.append(runText, connectionBadge.root, runStateBadge.root);

  topbar.append(topbarLeft, topbarStatus);

  const content = el("main", "shell-content");
  content.id = "content";

  main.append(topbar, content);
  root.append(backdrop, nav, main);

  // ---- 状态应用 ----
  /** 按 activePage 同步导航高亮、当前页标题与游玩页滚动锁。 */
  function setActivePage(page) {
    ui.activePage = page;
    for (const [id, button] of navButtons) {
      const active = id === page;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    const item = navItems.find((entry) => entry.id === page);
    pageTitle.textContent = item ? item.label : String(page);
    content.classList.toggle("content-play", page === "play");
  }

  /** 折叠态落到类名与切换钮语义（不写 storage）。 */
  function applyCollapsed(next) {
    ui.collapsed = next === true;
    root.classList.toggle("is-nav-collapsed", ui.collapsed);
    collapseBtn.setAttribute("aria-expanded", String(!ui.collapsed));
    collapseBtn.setAttribute("aria-label", ui.collapsed ? "展开侧栏" : "收起侧栏");
    collapseBtn.textContent = ui.collapsed ? "»" : "«";
  }

  /** 折叠/展开侧栏：应用状态并持久化。 */
  function setCollapsed(next) {
    applyCollapsed(next);
    writeCollapsed(ui.collapsed);
  }

  /** 窄屏抽屉开关：同步类名、遮罩与按钮语义。 */
  function setDrawerOpen(open) {
    ui.drawerOpen = open === true;
    root.classList.toggle("is-drawer-open", ui.drawerOpen);
    backdrop.hidden = !ui.drawerOpen;
    menuBtn.setAttribute("aria-expanded", String(ui.drawerOpen));
  }

  /** 会话状态 → 顶栏文本与徽章（连接态、运行态）。 */
  function updateSessionStatus(state) {
    const derived = deriveShellStatus(state);
    runText.textContent = derived.runText;
    connectionBadge.set({ text: derived.connectionText, tone: derived.connectionTone });
    runStateBadge.set({ text: derived.runStateText, tone: derived.runStateTone });
  }

  function getState() {
    return { activePage: ui.activePage, collapsed: ui.collapsed, drawerOpen: ui.drawerOpen };
  }

  // ---- 键盘与生命周期 ----
  function onKeydown(event) {
    if (!ui.drawerOpen) return;
    if (event?.key === "Escape") setDrawerOpen(false);
  }
  if (ownerDoc && typeof ownerDoc.addEventListener === "function") {
    ownerDoc.addEventListener("keydown", onKeydown);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ownerDoc && typeof ownerDoc.removeEventListener === "function") {
      ownerDoc.removeEventListener("keydown", onKeydown);
    }
  }

  // ---- 初始态 ----
  setActivePage(initialPage);
  applyCollapsed(readCollapsed());

  return {
    root,
    nav,
    topbar,
    content,
    setActivePage,
    setCollapsed,
    setDrawerOpen,
    updateSessionStatus,
    getState,
    dispose,
  };
}
