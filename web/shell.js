/**
 * 全局应用壳：分组导航 + 单层顶栏 + 内容宿主的纯工厂。
 *
 * 一切依赖（el 构造、storage、doc、matchMedia）由调用方注入；import 期零副作用，
 * 不读全局、不注册监听。文本一律经 textContent 写入。
 * 折叠态（storage 键 NAV_COLLAPSED_KEY）、主题（storage 键 THEME_STORAGE_KEY）
 * 与窄屏抽屉是壳内部 UI 态，页面身份由 setActivePage 驱动。
 */
import { CONNECTION } from "./session-store.js";
import { createBadge, createIcon, createSplitter } from "./ui/index.js";

/** 侧栏折叠态的持久化键（"1" = 收起，"0" = 展开）。 */
export const NAV_COLLAPSED_KEY = "ofair.navCollapsed";

/** 侧栏宽度的持久化键（像素数）。 */
export const NAV_WIDTH_KEY = "ofair.navWidth";

/** 明暗主题的持久化键（"light" / "dark"）。 */
export const THEME_STORAGE_KEY = "ofair.theme";

/** 工作区六个页签的单一出处：id 与 app.js 的 renderers 键一致（主页 home 是包裹工作区之上的上一级主菜单）。 */
export const NAV_ITEMS = Object.freeze([
  Object.freeze({ id: "play", label: "游玩", shortLabel: "游", icon: "play" }),
  Object.freeze({ id: "sessions", label: "会话", shortLabel: "会", icon: "sessions" }),
  Object.freeze({ id: "characters", label: "角色", shortLabel: "角", icon: "characters" }),
  Object.freeze({ id: "world", label: "世界", shortLabel: "世", icon: "world" }),
  Object.freeze({ id: "prompts", label: "提示词", shortLabel: "提", icon: "prompts" }),
  Object.freeze({ id: "config", label: "配置", shortLabel: "配", icon: "config" }),
]);

/** 工作区导航分组单一出处：组内 items 引用 NAV_ITEMS 的 id，顺序即渲染顺序。 */
export const NAV_GROUPS = Object.freeze([
  Object.freeze({
    id: "play-group",
    label: "游玩",
    items: Object.freeze(["play", "sessions"]),
  }),
  Object.freeze({
    id: "author-group",
    label: "创作",
    items: Object.freeze(["world", "characters", "prompts"]),
  }),
  Object.freeze({ id: "system-group", label: "系统", items: Object.freeze(["config"]) }),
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

/** 取注入的 matchMedia；未注入时尝试全局（访问即抛时降级 null）。 */
function resolveMatchMedia(matchMedia) {
  if (matchMedia !== undefined && matchMedia !== null) return matchMedia;
  try {
    return globalThis.matchMedia ?? null;
  } catch {
    return null;
  }
}

/**
 * 解析初始主题：已持久化的合法值优先，否则跟随系统深色偏好，最终兜底浅色。
 *
 * @param {{storage?: object | null, matchMedia?: Function | null}} [options]
 * @returns {"light" | "dark"}
 */
export function resolveInitialTheme({ storage, matchMedia } = {}) {
  try {
    const stored = resolveStorage(storage)?.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* 存储不可用 → 跟随系统 */
  }
  try {
    const query = resolveMatchMedia(matchMedia)?.("(prefers-color-scheme: dark)");
    return query?.matches === true ? "dark" : "light";
  } catch {
    return "light";
  }
}

/**
 * 创建应用壳。
 *
 * @param {{el: Function, storage?: object | null, doc?: object | null,
 *          matchMedia?: Function | null,
 *          items?: ReadonlyArray<{id: string, label: string, shortLabel: string, icon?: string}>,
 *          groups?: ReadonlyArray<{id: string, label: string, items: ReadonlyArray<string>}>,
 *          initialPage?: string, onNavigate?: (page: string) => void}} options
 * @returns {{root: any, nav: any, topbar: any, content: any,
 *            setActivePage: (page: string) => void, setCollapsed: (next: boolean) => void,
 *            setDrawerOpen: (open: boolean) => void,
 *            setTheme: (next: "light" | "dark") => void,
 *            setTopbarSlot: (slots?: {left?: any, right?: any} | null) => void,
 *            updateSessionStatus: (state?: object | null) => void,
 *            getState: () => {activePage: string, collapsed: boolean, drawerOpen: boolean,
 *                             theme: "light" | "dark"},
 *            dispose: () => void}}
 */
export function createAppShell({
  el,
  storage,
  doc,
  matchMedia,
  items = NAV_ITEMS,
  groups,
  initialPage = "home",
  onNavigate,
} = {}) {
  const ownerDoc = doc ?? globalThis.document ?? null;
  const store = resolveStorage(storage);
  const navItems = Array.isArray(items) ? items : NAV_ITEMS;
  const navGroups = groups === undefined ? NAV_GROUPS : Array.isArray(groups) ? groups : [];

  const ui = {
    activePage: initialPage,
    collapsed: false,
    drawerOpen: false,
    theme: resolveInitialTheme({ storage: store, matchMedia }),
  };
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

  // ---- 主题持久化（只有用户显式切换才写） ----
  function readStoredTheme() {
    try {
      const stored = store?.getItem(THEME_STORAGE_KEY);
      return stored === "light" || stored === "dark" ? stored : null;
    } catch {
      return null;
    }
  }
  function writeTheme(value) {
    try {
      store?.setItem(THEME_STORAGE_KEY, value);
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
  collapseBtn.setAttribute("aria-label", "收起侧栏");
  collapseBtn.setAttribute("aria-expanded", "true");
  collapseBtn.appendChild(createIcon({ el, name: "sidebar-left", doc: ownerDoc }));
  collapseBtn.onclick = () => setCollapsed(!ui.collapsed);
  navHead.append(brand, collapseBtn);

  // 返回上一级主菜单（独立于工作区平级页签，点此退出工作区回到主界面）。
  const backHomeBtn = el("button", "shell-back-home");
  backHomeBtn.type = "button";
  backHomeBtn.title = "返回主菜单";
  backHomeBtn.setAttribute("aria-label", "返回主菜单");
  backHomeBtn.setAttribute("data-action", "back-home");
  const backHomeIcon = createIcon({ el, name: "home", doc: ownerDoc });
  if (backHomeIcon && backHomeIcon.classList && typeof backHomeIcon.classList.add === "function") {
    backHomeIcon.classList.add("shell-nav-icon");
  }
  backHomeBtn.append(backHomeIcon, el("span", "shell-nav-label", "返回主菜单"));
  backHomeBtn.onclick = () => {
    setActivePage("home");
    setDrawerOpen(false);
    if (typeof onNavigate === "function") onNavigate("home");
  };

  // 分组导航：组标题 + 线性图标 + 文本；未归组条目落在末尾无标题组。
  const navList = el("div", "shell-nav-list");
  const navButtons = new Map();
  const itemById = new Map(navItems.map((item) => [item.id, item]));
  const groupedEntries = [];
  const placedIds = new Set();
  for (const group of navGroups) {
    const members = [];
    for (const id of group.items ?? []) {
      const item = itemById.get(id);
      if (!item || placedIds.has(item.id)) continue;
      placedIds.add(item.id);
      members.push(item);
    }
    if (members.length > 0) groupedEntries.push({ group, members });
  }
  const ungroupedItems = navItems.filter((item) => !placedIds.has(item.id));
  if (ungroupedItems.length > 0) groupedEntries.push({ group: null, members: ungroupedItems });

  for (const entry of groupedEntries) {
    const groupEl = el("div", "shell-nav-group");
    if (entry.group) groupEl.setAttribute("data-group", entry.group.id);
    if (entry.group && entry.group.label) {
      groupEl.appendChild(el("span", "shell-nav-group-label", entry.group.label));
    }
    for (const item of entry.members) {
      const button = el("button", "shell-nav-item");
      button.type = "button";
      button.title = item.label;
      button.setAttribute("data-page", item.id);
      const icon = createIcon({ el, name: item.icon ?? item.id, doc: ownerDoc });
      if (icon && icon.classList && typeof icon.classList.add === "function") {
        icon.classList.add("shell-nav-icon");
      }
      button.append(
        icon,
        el("span", "shell-nav-label", item.label),
        el("span", "shell-nav-short", item.shortLabel),
      );
      button.onclick = () => {
        setActivePage(item.id);
        setDrawerOpen(false);
        if (typeof onNavigate === "function") onNavigate(item.id);
      };
      navButtons.set(item.id, button);
      groupEl.appendChild(button);
    }
    navList.appendChild(groupEl);
  }

  // 侧栏底部：一键切换明暗主题（图标与文案随当前主题互换）。
  const navFoot = el("div", "shell-nav-foot");
  const themeBtn = el("button", "shell-theme-btn of-btn of-btn--ghost of-btn--sm");
  themeBtn.type = "button";
  const themeIcon = el("span", "shell-theme-icon");
  const themeLabel = el("span", "shell-nav-label", "深色模式");
  themeBtn.append(themeIcon, themeLabel);
  themeBtn.onclick = () => setTheme(ui.theme === "dark" ? "light" : "dark");
  navFoot.appendChild(themeBtn);

  nav.append(navHead, backHomeBtn, navList, navFoot);

  const main = el("div", "shell-main");
  main.id = "shell-main";

  const topbar = el("header", "shell-topbar");
  topbar.id = "topbar";

  // 单层顶栏：左侧页面身份与上下文（主菜单态显示品牌名），右侧状态、页面动作与主界面主题钮。
  const topbarLeft = el("div", "shell-topbar-left");
  const menuBtn = el("button", "shell-menu-btn");
  menuBtn.type = "button";
  menuBtn.setAttribute("aria-label", "打开导航");
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.appendChild(createIcon({ el, name: "menu", doc: ownerDoc }));
  menuBtn.onclick = () => setDrawerOpen(!ui.drawerOpen);

  const homeBrand = el("span", "shell-home-brand", "Ofair");
  const pageTitle = el("h1", "shell-page-title");
  const topbarSlot = el("div", "shell-topbar-slot");
  topbarSlot.hidden = true;
  topbarLeft.append(menuBtn, homeBrand, pageTitle, topbarSlot);

  const topbarRight = el("div", "shell-topbar-right");
  const topbarStatus = el("div", "shell-topbar-status");
  const connDot = el("span", "shell-conn-dot is-closed");
  connDot.setAttribute("role", "img");
  connDot.setAttribute("aria-label", "未连接");
  connDot.title = "未连接";
  const runText = el("span", "shell-run-text", "未开始会话");
  const runStateBadge = createBadge({ el, text: "待命", tone: "neutral" });
  topbarStatus.append(connDot, runText, runStateBadge.root);

  const topbarActions = el("div", "shell-topbar-actions");
  topbarActions.hidden = true;

  const topbarThemeBtn = el("button", "shell-topbar-theme-btn of-btn of-btn--ghost of-btn--sm");
  topbarThemeBtn.type = "button";
  const topbarThemeIcon = el("span", "shell-topbar-theme-icon");
  topbarThemeBtn.appendChild(topbarThemeIcon);
  topbarThemeBtn.onclick = () => setTheme(ui.theme === "dark" ? "light" : "dark");

  topbarRight.append(topbarStatus, topbarActions, topbarThemeBtn);
  topbar.append(topbarLeft, topbarRight);

  const content = el("main", "shell-content");
  content.id = "content";

  main.append(topbar, content);

  // 左导航右缘拖动柄：拖动改壳根上的 --of-nav-width，宽度偏好经注入存储持久化。
  let navWidth = 210;
  const navSplitter = createSplitter({
    el,
    axis: "horizontal",
    direction: 1,
    min: 160,
    max: 340,
    defaultSize: 210,
    storageKey: NAV_WIDTH_KEY,
    ariaLabel: "调整左侧导航宽度",
    doc: ownerDoc,
    storage: store,
    getSize: () => navWidth,
    setSize: (size) => {
      navWidth = size ?? 210;
      root.style?.setProperty?.("--of-nav-width", `${navWidth}px`);
    },
  });
  navSplitter.root.classList.add("shell-nav-splitter");

  root.append(backdrop, nav, navSplitter.root, main);

  // ---- 状态应用 ----
  /** 按 activePage 同步主菜单态（is-home）、工作区导航高亮、当前页标题与游玩页滚动锁。 */
  function setActivePage(page) {
    ui.activePage = page;
    const isHome = page === "home";
    root.classList.toggle("is-home", isHome);
    if (isHome) setDrawerOpen(false);
    for (const [id, button] of navButtons) {
      const active = id === page;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    const item = navItems.find((entry) => entry.id === page);
    pageTitle.textContent = isHome ? "主菜单" : item ? item.label : String(page);
    content.classList.toggle("content-play", page === "play");
  }

  /** 折叠态落到类名与切换钮语义（不写 storage）。 */
  function applyCollapsed(next) {
    ui.collapsed = next === true;
    root.classList.toggle("is-nav-collapsed", ui.collapsed);
    collapseBtn.setAttribute("aria-expanded", String(!ui.collapsed));
    collapseBtn.setAttribute("aria-label", ui.collapsed ? "展开侧栏" : "收起侧栏");
  }

  /** 折叠/展开侧栏：应用状态并持久化。 */
  function setCollapsed(next) {
    applyCollapsed(next);
    writeCollapsed(ui.collapsed);
  }

  /** 主题图标随明暗互换（无 SVG 命名空间的替身环境退化为 data-icon 占位）。 */
  function paintThemeIcon(dark) {
    const iconName = dark ? "sun" : "moon";
    themeIcon.textContent = "";
    themeIcon.appendChild(createIcon({ el, name: iconName, doc: ownerDoc }));
    topbarThemeIcon.textContent = "";
    topbarThemeIcon.appendChild(createIcon({ el, name: iconName, doc: ownerDoc }));
  }

  /** 同步 <meta name="color-scheme">（兼容真实 DOM 与最小替身 doc）。 */
  function syncColorSchemeMeta(value) {
    const meta = ownerDoc?.querySelector?.('meta[name="color-scheme"]');
    if (!meta) return;
    if (typeof meta.setAttribute === "function") meta.setAttribute("content", value);
    if (typeof meta.content === "string") meta.content = value;
  }

  /** 主题落到文档根与切换钮语义（不写 storage）。 */
  function applyTheme(next, metaValue = next) {
    ui.theme = next;
    const theme = next === "dark" ? "dark" : "light";
    const rootEl = ownerDoc?.documentElement;
    if (rootEl && typeof rootEl.setAttribute === "function") {
      rootEl.setAttribute("data-theme", theme);
    }
    syncColorSchemeMeta(metaValue);
    const dark = theme === "dark";
    paintThemeIcon(dark);
    themeLabel.textContent = dark ? "浅色模式" : "深色模式";
    const label = dark ? "切换至浅色模式" : "切换至深色模式";
    themeBtn.setAttribute("aria-label", label);
    themeBtn.title = label;
    topbarThemeBtn.setAttribute("aria-label", label);
    topbarThemeBtn.title = label;
  }

  /** 切换明暗主题并持久化；非 "light" / "dark" 的值忽略。 */
  function setTheme(next) {
    if (next !== "light" && next !== "dark") return;
    applyTheme(next, next);
    writeTheme(next);
  }

  /** 窄屏抽屉开关：同步类名、遮罩与按钮语义。 */
  function setDrawerOpen(open) {
    ui.drawerOpen = open === true;
    root.classList.toggle("is-drawer-open", ui.drawerOpen);
    backdrop.hidden = !ui.drawerOpen;
    menuBtn.setAttribute("aria-expanded", String(ui.drawerOpen));
  }

  /** 清空插槽后追加节点 / 节点数组；无内容时整块隐藏，保持单层顶栏紧凑。 */
  function fillTopbarSlot(container, content) {
    container.textContent = "";
    const nodes = content === undefined || content === null ? [] : Array.isArray(content) ? content : [content];
    let appended = 0;
    for (const node of nodes) {
      if (node === undefined || node === null) continue;
      container.appendChild(node);
      appended += 1;
    }
    container.hidden = appended === 0;
  }

  /** 页面上下文与页面动作插槽：每次调用先清空对应插槽，缺省即置空。 */
  function setTopbarSlot(slots) {
    const source = slots !== null && typeof slots === "object" ? slots : {};
    fillTopbarSlot(topbarSlot, source.left);
    fillTopbarSlot(topbarActions, source.right);
  }

  /** 会话状态 → 顶栏连接圆点、会话文本与运行态徽章。 */
  function updateSessionStatus(state) {
    const derived = deriveShellStatus(state);
    runText.textContent = derived.runText;

    connDot.classList.remove("is-open", "is-connecting", "is-closed");
    connDot.classList.add(
      derived.connectionTone === "success"
        ? "is-open"
        : derived.connectionTone === "warning"
          ? "is-connecting"
          : "is-closed",
    );
    connDot.setAttribute("aria-label", derived.connectionText);
    connDot.title = derived.connectionText;

    runStateBadge.set({ text: derived.runStateText, tone: derived.runStateTone });
  }

  function getState() {
    return {
      activePage: ui.activePage,
      collapsed: ui.collapsed,
      drawerOpen: ui.drawerOpen,
      theme: ui.theme,
    };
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
    navSplitter.dispose();
    if (ownerDoc && typeof ownerDoc.removeEventListener === "function") {
      ownerDoc.removeEventListener("keydown", onKeydown);
    }
  }

  // ---- 初始态 ----
  setActivePage(initialPage);
  applyCollapsed(readCollapsed());
  applyTheme(ui.theme, readStoredTheme() ?? "light dark");

  return {
    root,
    nav,
    topbar,
    content,
    setActivePage,
    setCollapsed,
    setDrawerOpen,
    setTheme,
    setTopbarSlot,
    updateSessionStatus,
    getState,
    dispose,
  };
}
