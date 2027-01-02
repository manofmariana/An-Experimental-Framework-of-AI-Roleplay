/**
 * 游玩页编排层：store ← transport → protocol 装配 + store 订阅重渲 +
 * 权限/按钮闸 + 会话 modal 统一生命周期；悬浮 Composer（三块输入/标记与关系浮层/
 * 暂停 Toggle/指令槽；模式「主控/上帝」：主控 = 三块 + 写作槽，上帝 = 上帝指令槽 + 写作槽；
 * 写作指令无独立发送——主控随主发送捆绑、上帝随上帝指令绑定，本层 doSend/onDirective 接线）归
 * views/play-input.js，流式卡片/panels/历史回显归 views/play-stream.js，动作面板归
 * views/actions-panel.js，直编 modal 归 views/state-editor.js，分类数组溢出
 * 选择归 views/overflow-panel.js。
 * 游玩页不自绘第二层工具栏：正在游玩的世界包品牌位（LOGO/标题/副标）与阅读密度经
 * setPlayTopbarSlot 注入全局单层顶栏；开局新建会话走页内弹窗，悬浮工作台在主舞台底部
 * 25% 区域内可拖动，正文流铺满到屏幕最底。
 *
 * 状态所有权：
 * ① 服务端权威状态 = web/session-store.js（runId/revision/连接态/world/characters/events/
 *    history/pipeline/streaming 槽/needsResync）——本页只读（S()），经 subscribe 重渲；
 * ② transient UI 态 = views/play-input.js（markers 草稿 / knownChars / 三块输入 / 指令槽 / 模式页签 / pauseState），
 *    本模块只留 canInputNow——reset 规则表：
 *      runId 变化（snapshot 信号）：inputView.resetTransient()、scrollPinned 钉底、
 *        会话 modal 统一关闭（closeSessionModals）；
 *      任意 snapshot/transition：canInputNow 由 updatePermission 按 store 重算；
 *      保留不 reset：pauseState（localStorage 跨会话持久化）；侧栏视图选择归 side-panel 视图；
 * ③ view 局部态 = views/play-stream.js（streamEl/panels/scrollPinned）+
 *    views/actions-panel.js（每个动作的已选目标/错误行）+ views/side-panel.js（只读侧栏）
 *    + 本模块 DOM 引用（按钮/状态横幅/抽屉与桌面右栏开合）——renderPlay 建立，不随会话 reset。
 *
 * busy 语义：
 * - 输入权限 = !selectBusy(store)（streaming 在途 || phase !== await_player || 突发评估挂起即禁用）；
 *   步间（agent_end → 下一 agent_start → transition）phase 仍非 await_player → 不再瞬闪；
 * - 按钮类闸按 streaming 槽单独判定（暂停点 busy=true 但必须可操作）：
 *   继续 = streaming===null && !interrupted && (phase!==await_player || 突发评估挂起)；
 *   停止 = streaming!==null；直接编辑 = streaming===null 且有会话；
 *   重 roll / 编辑模态可点 = streaming===null 且 seq 匹配 pipeline 当前步。
 *
 * WS 上行协议以 src/contracts/protocol.ts（ClientCommandSchema）为唯一权威；
 * 本页所有发送经 protocol.sendCommand（自动附加 requestId/runId/baseRevision 消息身份，
 * 从 store 读取；Promise 按 requestId 关联应答；未连接立即 reject 并显示错误行）。
 * 跳号恢复：store 置 needsResync → protocol 自动 query snapshot 整体替换。
 *
 * 竞态收口（守卫纯逻辑在 web/async-guards.js）：
 * - CID 请求（竞态 2）：play-input 的 refreshCids 捕获 {runId, worldSetId}，晚到核验后弃写；
 * - 读档导航（竞态 3）：导出走 async-guards.loadSessionThenNavigate（sendSessionCommand 注入），
 *   command_result 成功才 navigate；new_session 在页内不导航，失败经 sendCmd 错误行可见；
 * - 会话 modal（竞态 4）：trackModal 统一注册，runId 变化 closeSessionModals 全部关闭
 *   （挂 document.body 的也不例外）；modal 内部 await 后 isModalLive 核验兜底。
 */
import { api, el, navigate, setPlayTopbarSlot } from "../app.js";
import { createProtocol } from "../protocol.js";
import { CONNECTION, createSessionStore, selectBusy } from "../session-store.js";
import { createSessionTransport } from "../session-transport.js";
import { buildInvitationAnswerPayload, invitationAnswerVisible } from "../invitation-answer.js";
import { createBanner, createIcon, createModal, createPopover, createSegmented, createSplitter } from "../ui/index.js";
import { createActionsPanel } from "../views/actions-panel.js";
import { createPlayInput } from "../views/play-input.js";
import { createPlayStream } from "../views/play-stream.js";
import { createSidePanel } from "../views/side-panel.js";
import { openMapViewer } from "../views/map-viewer.js";
import { derivePlayBanner, derivePlayerDeathState, isPlayEmpty } from "../views/play-status-model.js";
import { createStatusMode, createStatusPanel } from "../views/status-panel.js";
import { createOverflowPanel } from "../views/overflow-panel.js";
import { openStateEditor } from "../views/state-editor.js";
import { createUiToastStack, dispatchUiEvents } from "../views/play-ui-events.js";
import { openingPreviewText } from "../views/openings-model.js";
import { createCreationHost, createUiEventModalHost } from "../views/ui-event-host.js";

/** 下拉框里「显式不使用开场白」的哨兵值（映射为 openingId: null）。 */
const NONE_OPENING_VALUE = "__none__";

// ---------------------------------------------------------------------------
// 装配：store ← transport → protocol；transport 独占 socket，protocol 路由下行。
// ---------------------------------------------------------------------------

/** 过程卡阅读密度（"1" = 精简）与桌面右栏收起态（"1" = 收起）的持久化键。 */
const STREAM_COMPACT_KEY = "ofair.streamCompact";
const STREAM_ENRICH_KEY = "ofair.stageEnrich";
const SIDE_COLLAPSED_KEY = "ofair.sideCollapsed";
const NARROW_VIEWPORT_QUERY = "(max-width: 899px)";
/** 悬浮工作台偏移的持久化键：x 为相对水平居中的像素，y 为相对主舞台底部的上移像素。 */
const DOCK_OFFSET_KEY = "ofair.dockOffset";
/** 默认悬浮位置：水平居中、距主舞台底部 18px。 */
const DEFAULT_DOCK_OFFSET = { x: 0, y: 18 };
/** 工作台上移下限与可拖动比例（始终落在主舞台底部 25% 区域内）。 */
const DOCK_MIN_LIFT = 12;
const DOCK_LIFT_RATIO = 0.25;
/** 存档名格式：不得出现路径分隔符、Windows 保留字符或连续两个点。 */
const SESSION_ALIAS_ILLEGAL = /[\\/:*?"<>|]|\.\./;

/** 读取布尔偏好（未设置或存储不可用 = defaultValue）。 */
function readFlag(key, defaultValue = false) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultValue;
    return raw === "1";
  } catch {
    return defaultValue;
  }
}

/** 写入布尔偏好（存储不可用只保留内存态）。 */
function writeFlag(key, value) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* 存储不可用 */
  }
}

/** 当前视口是否走窄屏抽屉布局。 */
function isNarrowViewport() {
  try {
    return window.matchMedia?.(NARROW_VIEWPORT_QUERY)?.matches === true;
  } catch {
    return false;
  }
}

/** 过程卡初始密度（首屏一次性读取，之后由顶栏分段控件维护）。 */
const initialCompact = readFlag(STREAM_COMPACT_KEY);
/** 主舞台实体悬浮卡与内联图标初始开关（缺省开启）。 */
const initialEnrich = readFlag(STREAM_ENRICH_KEY, true);
/** 桌面右栏收起态（模块内 UI 态，不随会话 reset）。 */
let sideCollapsed = readFlag(SIDE_COLLAPSED_KEY);
/** 右侧检视栏宽度（拖动柄维护；缺省 340）。 */
let sideWidth = 340;
/** 世界包列表缓存（GET /api/worlds；品牌位与开局弹窗共用）。 */
let availableWorldSets = [];
/** 正在游玩的世界包 ID（品牌位标题；首个世界包兜底，开局新建会话选定后更新）。 */
let activeWorldSetId = "";
/** 当前存档别名（品牌位副标；开局命名或读到当前 run 的 alias 时更新）。 */
let activeSessionAlias = "";
/** 已取过别名的 runId（避免每次快照重复取数）。 */
let aliasRunId = null;
/** 别名请求序号（开局重命名后作废在途应答）。 */
let aliasRequestSeq = 0;
/** 悬浮工作台位置（每次拖动、初始化与窗口 resize 都按主舞台尺寸钳制）。 */
let dockOffset = { ...DEFAULT_DOCK_OFFSET };
/** 拖动中标记（文档级 pointermove/pointerup 生命周期）。 */
let dockDragging = false;

const sessionStore = createSessionStore();
/** store 只读快捷方式（本页一切服务端权威状态的唯一读取口）。 */
const S = () => sessionStore.getState();
/** 分类数组溢出选择面板（模块初始化建 DOM；下行 overflow_choice_* 消息经此转交）。 */
let overflowPanelView = null;
/** 触发器 UI 事件的默认 Toast 堆叠容器（renderPlay 建立；事件未取消时推入）。 */
let toastStack = null;
/** 驻留 UI 事件列表（由 uiEventModalHost.syncPendingEvents 同步）。 */
let mountedEvents = [];
/** 驻留事件快捷入口条（renderPlay 建立）。 */
let mountedEventsBar = null;
/** NPC/远端独占界面事件忙碌观察者卡片（renderPlay 建立）。 */
let uiBusyCard = null;
let uiBusyTitleEl = null;
let uiBusyMetaEl = null;
let uiBusyStopBtn = null;
/** 游玩期自定义 UI 事件模态框宿主（命中世界包 ui/ 映射时弹窗，未命中退化 Toast）。 */
const uiEventModalHost = createUiEventModalHost({
  el,
  api,
  mountModal: (overlay) => document.body.appendChild(overlay),
  trackModal,
  getRunId: () => S().runId,
  onMountedChange: (events) => {
    mountedEvents = Array.isArray(events) ? events : [];
    renderMountedEventsBar();
  },
  onUiBusyChange: (busy) => {
    if (S().runId === null) return;
    if (busy !== null && busy !== undefined) {
      sessionStore.dispatch({ type: "ui_event_busy", active: true, ...busy });
    } else if (S().uiEventBusy !== null) {
      sessionStore.dispatch({ type: "ui_event_busy", active: false });
    }
  },
});
/** 状态栏视角（拟真/全知）持久化偏好：游玩页常驻，跨会话/切页保持。 */
const statusMode = createStatusMode();
/** 当前会话的 statusbar.json 模板（runId 变化清空；取数失败静默回退 null = 兜底树）。 */
let statusTemplate = null;
/** statusTemplate 对应的 runId（晚到应答核验，避免旧档模板闪现）。 */
let statusTemplateRunId = null;
/** 当前会话的变量模板（GET /api/session/state/sys；驱动基线状态栏格式骨架，runId 变化清空）。 */
let varsTemplate = null;
let varsTemplateRunId = null;
let varsTemplateSeq = 0;
/** 底部状态栏宿主（renderPlay 建立；模板保存后重渲）。 */
let bottomStatusView = null;
/** 只读侧栏（状态/事件）：只读 store 投影、无命令通道；编辑按钮由 renderPlay 挂到 head。
 *  默认展示状态页；窄屏抽屉模式注入关闭回调。 */
const sidePanelView = createSidePanel({
  el,
  getState: S,
  statusMode,
  getTemplate: () => statusTemplate,
  getVarsTemplate: () => varsTemplate,
  mountModal: (overlay) => document.body.appendChild(overlay),
  initialView: "state",
  onClose: () => closeSidePanel(),
});

const transport = createSessionTransport({
  WebSocketImpl: WebSocket,
  url: () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
  onMessage: (text) => {
    try {
      protocol.handleMessage(JSON.parse(text));
    } catch {
      /* 非法 JSON 帧：无落点，丢弃 */
    }
  },
  onStatus: (status) => {
    sessionStore.dispatch({ type: "connection", status });
    if (status === CONNECTION.OPEN) {
      // 重连/首连：已有会话身份时主动拉一致快照（不依赖服务端推送）；
      // 无身份时靠服务端 onConnect 单播（query 会触发服务端自动建会话，不能盲发）。
      if (S().runId !== null) protocol.sendCommand("query", { query: "snapshot" }).catch(() => {});
      sendPauseOptions(); // 重连后重发暂停选项（服务端为内存态）
    }
  },
});

const protocol = createProtocol({
  transport,
  store: sessionStore,
  onStreaming: (msg) => streamView.onStreaming(msg),
  onOverflowChoice: (msg) => overflowPanelView?.handleEvent(msg),
  onSessionUnloaded: (msg) => handleSessionUnloaded(msg),
  onUncorrelated: (msg) => {
    streamView.appendLine("line-error", `[错误] ${msg.message}`);
  },
});

// ---------------------------------------------------------------------------
// 会话绑定 modal 统一生命周期：trackModal 注册 → runId 变化统一关闭。
// ---------------------------------------------------------------------------

/** 存活 modal 的 close 函数集（close = remove + 注销，幂等）。 */
const modalClosers = new Set();

/** 注册会话绑定 modal，返回 close（remove + 注销）；挂 document.body 的也必须经此注册。 */
function trackModal(overlay) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    modalClosers.delete(close);
    overlay.remove();
  };
  modalClosers.add(close);
  return close;
}

/** runId 变化信号 → 关闭全部存活会话 modal（迟到响应因 isConnected=false 弃写）。 */
function closeSessionModals() {
  for (const close of [...modalClosers]) close();
}

/**
 * 活跃会话被删除：store 清回无会话态，并让页面回到干净的无会话欢迎态。
 * 游玩页尚未挂载时只清 store 与面板（首次挂载按空态渲染），避免操作未建 DOM。
 */
function handleSessionUnloaded(msg) {
  sessionStore.dispatch(msg);
  overflowPanelView?.reset();
  if (!streamView.isMounted()) return;
  streamView.clearStream();
  streamView.showEmpty();
  inputView.resetTransient();
  closeSessionModals();
  activeSessionAlias = "";
  refreshWorldBrand();
  updatePermission();
  refreshSend();
  refreshBanner();
  inputView.refreshChannelActions();
}

// ---------------------------------------------------------------------------
// 世界包品牌位与开局新建会话：世界包列表、当前存档别名、开局弹窗。
// ---------------------------------------------------------------------------

/** 世界包首字母徽标文案（空名称回退 ?）。 */
function worldInitial(setId) {
  const first = typeof setId === "string" && setId !== "" ? setId[0] : "";
  return first === "" ? "?" : first.toUpperCase();
}

/** 世界包列表：优先用缓存；缓存为空时取一次 GET /api/worlds（失败 = 空列表，不打扰玩家）。 */
async function ensureWorldSets() {
  if (availableWorldSets.length > 0) return availableWorldSets;
  try {
    const data = await api("/api/worlds");
    availableWorldSets = Array.isArray(data?.sets)
      ? data.sets.filter((item) => typeof item === "string" && item !== "")
      : [];
  } catch {
    availableWorldSets = [];
  }
  return availableWorldSets;
}

/** 刷新顶栏品牌位：标题显示世界包 ID（未定 = Ofair），副标显示存档名或预留副文案。 */
function refreshWorldBrand() {
  if (worldBrandEl === null) return;
  if (worldLogoEl !== null) worldLogoEl.textContent = worldInitial(activeWorldSetId || "Ofair");
  if (worldTitleEl !== null) worldTitleEl.textContent = activeWorldSetId || "Ofair";
  if (worldSloganEl !== null) worldSloganEl.textContent = activeSessionAlias || "开放叙事世界";
}

/** 当前 run 的存档别名：runId 变化才取数，晚到应答按序号 + runId 双重弃写，失败静默。 */
async function refreshSessionAlias() {
  const runId = S().runId;
  if (runId === null) {
    activeSessionAlias = "";
    aliasRunId = null;
    aliasRequestSeq += 1;
    refreshWorldBrand();
    return;
  }
  if (aliasRunId !== runId) {
    activeSessionAlias = ""; // 换档先清旧别名，避免上一档副标闪现
    refreshWorldBrand();
  }
  aliasRunId = runId;
  const seq = ++aliasRequestSeq;
  try {
    const data = await api("/api/sessions");
    if (seq !== aliasRequestSeq || S().runId !== runId) return; // 有更新的请求 / 会话已切换
    const runs = Array.isArray(data?.runs) ? data.runs : [];
    const run = runs.find((item) => item?.id === runId);
    activeSessionAlias = typeof run?.alias === "string" ? run.alias : "";
  } catch {
    return; // 取数失败：保留当前副标
  }
  refreshWorldBrand();
}

/** 存档名格式校验：返回错误文案（空串 = 合法；空名称合法，走服务端默认编号）。 */
function validateSessionAlias(alias) {
  if (alias === "") return "";
  if (SESSION_ALIAS_ILLEGAL.test(alias)) return '存档名称不能包含 / \\ < > : " | ? * 或连续的两个点';
  if (alias.length > 50) return "存档名称最多 50 个字符";
  return "";
}

/**
 * 开局新建会话弹窗：选世界包 → 存档命名 → 开局扩展预留位 → 开始冒险。
 * 确认后发 new_session；填了存档名再对新会话 run 执行一次重命名（失败只记错误行，不阻断新会话）。
 */
function openNewSessionModal() {
  let selectedSet = activeWorldSetId;
  let pending = false;
  let closed = false;

  const grid = el("div", "ns-world-grid");
  const gridLoading = el("div", "ns-world-loading", "正在读取世界包…");
  grid.appendChild(gridLoading);

  const nameInput = el("input", "of-input ns-field-input");
  nameInput.type = "text";
  nameInput.placeholder = "例如：白滩镇初探（留空使用默认编号）";
  nameInput.maxLength = 50;
  nameInput.value = "";

  const nameLabel = el("label", "ns-field-label", "存档名称（可选）");
  nameLabel.appendChild(nameInput);
  const fieldError = el("div", "ns-field-error");
  fieldError.hidden = true;
  const field = el("div", "ns-field");
  field.append(nameLabel, fieldError);

  let modal = null;
  const cancelBtn = el("button", "of-btn of-btn--ghost", "取消");
  cancelBtn.type = "button";
  const confirmBtn = el("button", "of-btn of-btn--primary", "开始冒险");
  confirmBtn.type = "button";

  function syncCreationState() {
    const wide = creationHost.hasCustomCreator();
    if (modal?.overlay?.classList) {
      modal.overlay.classList.toggle("is-wide-creation", wide);
    }
    if (modal?.box?.classList) {
      modal.box.classList.toggle("is-wide-creation", wide);
    }
    confirmBtn.disabled = pending || !selectedSet || !creationHost.isValid();
  }

  const creationHost = createCreationHost({
    el,
    api,
    trackModal,
    onChange: syncCreationState,
  });

  const openingSection = el("div", "ns-section ns-opening-section");
  openingSection.hidden = true;
  const openingSelect = el("select", "of-input ns-opening-select");
  openingSelect.setAttribute("aria-label", "选择开场白");
  const openingPreview = el("div", "ns-opening-preview");
  openingPreview.hidden = true;
  openingSection.append(el("div", "ns-section-head", "选择开场白"), openingSelect, openingPreview);

  let loadedOpenings = [];
  let openingLoadSeq = 0;

  function syncOpeningPreview() {
    const chosen = openingSelect.value;
    if (!chosen || chosen === NONE_OPENING_VALUE) {
      openingPreview.textContent = "将以空白开局创建新会话，不写入开场白正文与初始事件。";
      openingPreview.hidden = chosen !== NONE_OPENING_VALUE;
      return;
    }
    const match = loadedOpenings.find((item) => item?.id === chosen);
    const text = openingPreviewText(match);
    openingPreview.textContent = text;
    openingPreview.hidden = text === "";
  }

  async function loadOpeningsFor(setId) {
    const seq = ++openingLoadSeq;
    loadedOpenings = [];
    openingSection.hidden = true;
    openingPreview.hidden = true;
    openingSelect.textContent = "";
    if (!setId) return;
    try {
      const resp = await api(`/api/worlds/${encodeURIComponent(setId)}/openings`);
      if (closed || seq !== openingLoadSeq) return;
      const list = Array.isArray(resp?.openings) ? resp.openings : [];
      if (list.length === 0) return;
      loadedOpenings = list;
      for (const item of list) {
        const opt = el("option", null, item.title || item.id);
        opt.value = item.id;
        openingSelect.appendChild(opt);
      }
      const noneOpt = el("option", null, "不使用开场白");
      noneOpt.value = NONE_OPENING_VALUE;
      openingSelect.appendChild(noneOpt);
      openingSelect.value = list[0].id;
      openingSection.hidden = false;
      syncOpeningPreview();
    } catch {
      // 拉取失败不阻断建会（按无开场白静默收起选择区）
    }
  }
  openingSelect.onchange = () => syncOpeningPreview();

  const worldSection = el("div", "ns-section");
  worldSection.appendChild(el("div", "ns-section-head", "选择世界包"));
  worldSection.appendChild(grid);

  const cards = new Map();

  /** 选中一枚世界包卡片（默认 activeWorldSetId，缺失时取列表首个）。 */
  function selectWorld(setId) {
    selectedSet = setId;
    for (const [id, card] of cards) card.classList.toggle("is-selected", id === setId);
    syncCreationState();
    void loadOpeningsFor(setId);
    void creationHost.loadForWorld(setId);
  }

  /** 渲染世界包卡片网格；无可用包时禁用确认钮并引导前往世界页。 */
  function fillGrid(sets) {
    grid.textContent = "";
    cards.clear();
    if (sets.length === 0) {
      selectedSet = "";
      confirmBtn.disabled = true;
      grid.appendChild(el("div", "ns-world-empty", "暂无可用世界包，请先前往「世界」页新建世界包。"));
      return;
    }
    for (const setId of sets) {
      const card = el("button", "ns-world-card");
      card.type = "button";
      card.title = setId;
      card.appendChild(el("span", "ns-world-logo", worldInitial(setId)));
      card.appendChild(el("span", "ns-world-name", setId));
      card.onclick = () => selectWorld(setId);
      cards.set(setId, card);
      grid.appendChild(card);
    }
    const preferred = cards.has(selectedSet) ? selectedSet : sets[0];
    selectWorld(typeof preferred === "string" ? preferred : "");
  }

  modal = createModal({
    el,
    title: "开启新故事",
    size: "md",
    body: [worldSection, openingSection, creationHost.root, field],
    footer: [cancelBtn, confirmBtn],
    onClose: () => {
      creationHost.destroy();
      if (typeof tracked === "function") tracked();
    },
  });
  modal.box.classList.add("new-session-modal");
  syncCreationState();

  let tracked = null;

  /** 唯一关闭入口：摘遮罩（键盘监听与注册表由 modal.close 收口）。 */
  function close() {
    if (closed) return;
    closed = true;
    modal.close();
  }

  /** 确认开局：校验 → new_session → 品牌位与 CID 同步 → 可选重命名 → 关闭。 */
  async function confirmSession() {
    if (closed || pending) return;
    if (!selectedSet) {
      fieldError.hidden = false;
      fieldError.textContent = "暂无可用世界包，请先前往「世界」页新建。";
      return;
    }
    const alias = nameInput.value.trim();
    const message = validateSessionAlias(alias);
    if (message !== "") {
      fieldError.hidden = false;
      fieldError.textContent = message;
      nameInput.focus?.();
      return;
    }
    if (!creationHost.isValid()) {
      fieldError.hidden = false;
      fieldError.textContent = creationHost.getError() || "请先完成开局角色定制。";
      return;
    }
    fieldError.hidden = true;
    pending = true;
    confirmBtn.disabled = true; // 防连点
    let result = null;
    try {
      const payload = { worldSetId: selectedSet || undefined };
      if (loadedOpenings.length > 0) {
        payload.openingId = openingSelect.value === NONE_OPENING_VALUE ? null : openingSelect.value;
      }
      const playerOverrides = creationHost.getPlayerOverrides();
      if (playerOverrides !== undefined) {
        payload.playerOverrides = playerOverrides;
      }
      result = await sendCmd("new_session", payload);
    } catch (err) {
      // sendCmd 已写错误行：同时在弹窗内提示并保持可重试
      if (err?.message) {
        fieldError.hidden = false;
        fieldError.textContent = `新建失败：${err.message}`;
      }
      pending = false;
      syncCreationState();
      return;
    }
    activeWorldSetId = selectedSet;
    refreshWorldBrand();
    inputView.refreshCids();
    if (alias !== "") {
      const runId = result?.runId ?? S().runId;
      if (runId !== null && runId !== undefined && runId !== "") {
        try {
          await api(`/api/sessions/${runId}/rename`, "POST", { alias });
          aliasRequestSeq += 1; // 作废在途的别名拉取，避免旧应答覆盖新名字
          activeSessionAlias = alias;
          refreshWorldBrand();
        } catch (err) {
          streamView.appendLine("line-error", `[错误] 存档重命名失败：${err.message}`);
        }
      }
    }
    close();
  }

  cancelBtn.onclick = () => close();
  confirmBtn.onclick = () => void confirmSession();
  nameInput.onkeydown = (event) => {
    if (event?.isComposing || event?.keyCode === 229) return;
    if (event?.key === "Enter") {
      event.preventDefault?.();
      void confirmSession();
    }
  };
  nameInput.oninput = () => {
    if (fieldError.hidden) return;
    fieldError.textContent = "";
    fieldError.hidden = true;
  };

  // 任何先摘遮罩的路径（会话切换）也收敛到 close：键盘监听与注册表一并清理。
  const overlay = modal.overlay;
  const removeOverlay = typeof overlay.remove === "function" ? overlay.remove.bind(overlay) : () => {};
  overlay.remove = () => {
    removeOverlay();
    if (!closed) {
      closed = true;
      modal.close();
    }
  };
  tracked = trackModal(overlay);
  globalThis.document?.body?.appendChild(overlay);

  void (async () => {
    const sets = await ensureWorldSets();
    if (closed) return;
    fillGrid(sets);
  })();
}

// ---------------------------------------------------------------------------
// view 装配：play-stream（流区）/ play-input（输入区）；state-editor 按需 open。
// ---------------------------------------------------------------------------

/** WS 发送收口：默认失败处理 = 错误行 + 权限重算（未连接由 protocol 立即 reject "WS 未连接"——
 *  取代旧的静默不执行）。需要精确成败处理的调用方（edit_result）直接用 protocol.sendCommand。 */
function sendCmd(type, fields) {
  const p = protocol.sendCommand(type, fields);
  p.catch((err) => {
    streamView.appendLine("line-error", `[错误] ${err.message}`);
    updatePermission();
  });
  return p;
}

const streamView = createPlayStream({
  el,
  api,
  getState: S,
  sendCmd,
  sendCommand: (type, fields) => protocol.sendCommand(type, fields),
  trackModal,
  confirm: (msg) => window.confirm(msg),
  // 顶栏密度分段控件的初始值；欢迎舞台快捷入口（开局新建会话 / 历史会话）
  initialCompact,
  getStatusMode: () => statusMode.get(),
  initialEnrich,
  onNewSession: () => openNewSessionModal(),
  onOpenSessions: () => {
    void navigate("sessions");
  },
  // 钉底状态变化 → 滚动提示按钮显隐（贴底时隐藏，上滑后出现）
  onScrollPinChange: (pinned) => {
    if (scrollBottomBtn) scrollBottomBtn.hidden = pinned;
  },
});

// 拟真/全知视角切换：空闲且有历史时同步重渲主舞台实体词典（零剧透）
statusMode.subscribe(() => {
  streamView.refreshEnrichment();
});

const inputView = createPlayInput({
  el,
  api,
  // CID 数据源身份：store runId + 正在游玩的世界包（开局新建会话时更新）
  getCharsIdentity: () => ({ runId: S().runId, worldSetId: activeWorldSetId }),
  // 联系表单的工具来源：当前 store 的玩家角色树 tools
  getState: S,
  onInputChange: () => {
    refreshSend();
    // 模式页签切换（主控 ↔ 上帝）只走 onInputChange：邀请按钮可见性随模式重算
    refreshInvitationButtons();
  },
  onMarkersChange: () => actionsView.refresh(),
  onEnter: () => doSend(),
  onDirective: (mode, text, key) => {
    // 发送成功才清空对应槽位；失败由 sendCmd 错误行可见
    sendCmd("directive", { mode, text }).then(() => inputView.clearDirective(key));
  },
  onPauseChanged: () => sendPauseOptions(),
});

// 动作面板（内嵌进 Composer 的动作浮层：动作定义附加到本次行动；互斥与可用性从 store 现算）
const actionsView = createActionsPanel({
  el,
  getState: S,
  getMarkers: () => inputView.getMarkers(),
  embedded: true,
  onSelectionChange: (selected) => {
    inputView.setActionSelected(selected);
    actionsTrigger?.classList.toggle("is-active", selected);
    refreshComposerChips();
    refreshSend();
  },
});

// 分类数组溢出选择面板：同一固定区，busy 期间同样可点；reset 由会话切换/卸载驱动
overflowPanelView = createOverflowPanel({
  el,
  sendCommand: (type, fields) => protocol.sendCommand(type, fields),
  appendLine: (className, text) => streamView.appendLine(className, text),
});

// ---------------------------------------------------------------------------
// 编排层模块态（view 局部态 DOM 引用 + 两个保留的 transient 位）
// ---------------------------------------------------------------------------

let sendBtn = null;
let continueBtn = null;
let stopBtn = null;
let worldBrandEl = null;
let worldLogoEl = null;
let worldTitleEl = null;
let worldSloganEl = null;
let dockEl = null;
/** 工作台高度变化观察者（状态区/弹窗显隐后回底按钮跟随上移）。 */
let dockObserver = null;
/** 窗口 resize 监听是否已注册（游玩页常驻，只注册一次）。 */
let dockResizeBound = false;
let compactSeg = null;
let enrichToggleBtn = null;
let mapViewerBtn = null;
let sideToggleBtn = null;
/** 游玩页根元素（窄屏侧栏抽屉与桌面收起态的类挂点）。 */
let playRoot = null;
/** 主舞台顶部状态横幅槽与横幅实例（renderPlay 建立）。 */
let bannerSlot = null;
let playBanner = null;
/** 流区滚动提示按钮（钉底时隐藏）。 */
let scrollBottomBtn = null;
/** 窄屏侧栏抽屉遮罩。 */
let sideBackdrop = null;
/** 窄屏侧栏抽屉是否展开（模块内轻量 UI 态，不随会话 reset）。 */
let sideDrawerOpen = false;
/** Escape 关闭抽屉的文档监听是否已注册（游玩页常驻，只注册一次）。 */
let escapeListenerBound = false;
/** 输入权限快照（selectBusy/pipeline 驱动，updatePermission 维护） */
let canInputNow = true;
/** 状态栏"编辑"按钮（updatePermission 维护禁用态） */
let editStateBtn = null;
/** 动作定义已同步的 runId（snapshot 换档时清空动作选中；同 run 快照保留选择） */
let actionsRunId = null;
/** 动作浮层触发钮（选中动作时高亮）。 */
let actionsTrigger = null;
/** 邀请应答条与文案（待答邀请且玩家回合时显示；updatePermission 维护可见/禁用） */
let inviteBar = null;
let inviteMessageEl = null;
let acceptInviteBtn = null;
let rejectInviteBtn = null;
/** 主控阵亡出口条与操作钮（dead === true && streaming === null 时显示） */
let deadBar = null;
let deadMessageEl = null;
let deadRollbackBtn = null;
let deadSpectateBtn = null;
let deadSessionsBtn = null;

/** 窄屏侧栏抽屉开合：切换根类、遮罩显隐与按钮 aria 展开态。 */
function setSideDrawerOpen(open) {
  sideDrawerOpen = open === true;
  playRoot?.classList.toggle("is-side-open", sideDrawerOpen);
  if (sideBackdrop) sideBackdrop.hidden = !sideDrawerOpen;
  sideToggleBtn?.setAttribute("aria-expanded", sideDrawerOpen ? "true" : "false");
}

/** 桌面右栏收起/展开：类名、按钮语义与持久化。 */
function setSideCollapsed(next) {
  sideCollapsed = next === true;
  playRoot?.classList.toggle("is-side-collapsed", sideCollapsed);
  sideToggleBtn?.setAttribute("aria-expanded", sideCollapsed ? "false" : "true");
  writeFlag(SIDE_COLLAPSED_KEY, sideCollapsed);
}

/** 右栏关闭按形态分流：窄屏关抽屉，桌面收起右栏。 */
function closeSidePanel() {
  if (isNarrowViewport()) setSideDrawerOpen(false);
  else setSideCollapsed(true);
}

/** 顶部状态横幅：按当前会话快照派生；无横幅模型时整槽隐藏。 */
function refreshBanner() {
  if (bannerSlot === null || playBanner === null) return;
  const banner = derivePlayBanner(S());
  if (banner === null) {
    bannerSlot.hidden = true;
    return;
  }
  bannerSlot.hidden = false;
  playBanner.setTone(banner.tone);
  playBanner.setMessage(banner.message);
}

/** 驻留界面事件快捷入口条（零 innerHTML；无事件或无会话时隐藏）。 */
function renderMountedEventsBar() {
  if (mountedEventsBar === null) return;
  mountedEventsBar.textContent = "";
  if (S().runId === null || mountedEvents.length === 0) {
    mountedEventsBar.hidden = true;
    return;
  }
  mountedEventsBar.hidden = false;
  for (const item of mountedEvents) {
    const labelText =
      (typeof item?.title === "string" && item.title.trim() !== "" ? item.title.trim() : "") ||
      (typeof item?.payload?.title === "string" && item.payload.title.trim() !== ""
        ? item.payload.title.trim()
        : "") ||
      (typeof item?.event === "string" && item.event.trim() !== "" ? item.event.trim() : "界面事件");
    const chip = el("button", "play-mounted-event-chip");
    chip.type = "button";
    chip.title = item?.locationName ? `${labelText}（${item.locationName}）` : labelText;
    chip.appendChild(el("span", "play-mounted-event-title", labelText));
    if (typeof item?.locationName === "string" && item.locationName.trim() !== "") {
      chip.appendChild(el("span", "play-mounted-event-loc", item.locationName.trim()));
    }
    chip.onclick = () => {
      void uiEventModalHost.openMountedEvent(item, {
        onFallbackToast: (it) => ensureToastStack().pushUiEvent(it),
      });
    };
    mountedEventsBar.appendChild(chip);
  }
}

/** NPC/远端独占界面事件忙碌观察者卡片（展示角色/事件/轮次/阶段与停止按钮）。 */
function refreshUiBusyCard() {
  if (uiBusyCard === null || uiBusyTitleEl === null || uiBusyMetaEl === null) return;
  const state = S();
  const busy = state.uiEventBusy;
  if (busy === null || busy === undefined || state.runId === null) {
    uiBusyCard.hidden = true;
    return;
  }
  const actorName =
    (typeof busy.name === "string" && busy.name.trim() !== "" ? busy.name.trim() : "") ||
    (typeof busy.cid === "string" && busy.cid.trim() !== "" ? busy.cid.trim() : "角色");
  const eventTitle =
    (typeof busy.title === "string" && busy.title.trim() !== "" ? busy.title.trim() : "") ||
    (typeof busy.event === "string" && busy.event.trim() !== "" ? busy.event.trim() : "界面事件");
  uiBusyTitleEl.textContent = `${actorName} 正在处理 ${eventTitle}…`;
  const parts = [];
  if (typeof busy.round === "number" && Number.isFinite(busy.round) && busy.round > 0) {
    const maxPart =
      typeof busy.maxRounds === "number" && Number.isFinite(busy.maxRounds) && busy.maxRounds > 0
        ? `/${busy.maxRounds}`
        : "";
    parts.push(`第 ${busy.round}${maxPart} 轮`);
  }
  if (busy.phase === "generating") parts.push("生成候选中");
  else if (busy.phase === "deciding") parts.push("决策中");
  uiBusyMetaEl.textContent = parts.join(" · ");
  uiBusyMetaEl.hidden = parts.length === 0;
  uiBusyCard.hidden = false;
}

/** 动作面板数据同步：可见动作与目标候选都来自 store 的角色注入投影（无异步取数竞态）。 */
function syncActionsFromStore(state) {
  actionsView.setActions(state?.actorView?.actions?.available ?? []);
}

/** Composer 摘要 chips：动作选中摘要；为空时整行自动隐藏。 */
function refreshComposerChips() {
  if (!inputView.extraChipsSlot) return;
  const host = inputView.extraChipsSlot;
  host.textContent = "";
  const summary = actionsView.getSelectedSummary();
  if (summary !== null) {
    const chip = el("span", "composer-chip composer-chip--action", summary.text);
    const x = el("button", "composer-chip-x", "×");
    x.type = "button";
    x.title = "移除动作选择";
    x.onclick = () => actionsView.clearSelection();
    chip.appendChild(x);
    host.appendChild(chip);
  }
  inputView.syncChipsVisibility();
}

/** 状态栏模板取数：runId 变化先清空旧模板；晚到应答 / 失败都静默回退（不打扰玩家）。 */
async function refreshStatusTemplate() {
  const runId = S().runId;
  if (runId === null) {
    statusTemplate = null;
    statusTemplateRunId = null;
    return;
  }
  if (statusTemplateRunId !== runId) {
    statusTemplate = null; // 避免旧档模板在新档渲染前闪现
    statusTemplateRunId = runId;
  }
  let data = null;
  try {
    data = await api("/api/statusbar");
  } catch {
    if (S().runId !== runId) return; // 失败也只回退当前会话
    statusTemplate = null;
    sidePanelView.render();
    bottomStatusView?.render();
    return;
  }
  if (S().runId !== runId) return; // 晚到弃写（会话已切换）
  // 只保留模板本体（GET 的 mode 是取数模式标记，不属于 statusbar.json）
  statusTemplate =
    data !== null && typeof data === "object" && data.zones !== undefined ? { zones: data.zones } : null;
  sidePanelView.render();
  bottomStatusView?.render();
}

/** 变量模板取数：驱动基线状态栏的格式骨架（属性/装备/技能结构）。
 *  runId 变化先清空旧模板避免闪现；请求序号 + runId 双重核验晚到应答；失败静默保留。 */
async function refreshVarsTemplate() {
  const runId = S().runId;
  if (runId === null) {
    varsTemplate = null;
    varsTemplateRunId = null;
    return;
  }
  if (varsTemplateRunId !== runId) {
    varsTemplate = null; // 避免旧档模板在新档渲染前闪现
    varsTemplateRunId = runId;
  }
  const seq = ++varsTemplateSeq;
  let data = null;
  try {
    data = await api("/api/session/state/sys");
  } catch {
    if (varsTemplateRunId !== runId) varsTemplate = null; // 失败只清空已切换的会话
    return;
  }
  if (seq !== varsTemplateSeq || S().runId !== runId) return; // 有更新的请求 / 会话已切换
  varsTemplate = data?.varsTemplate ?? null;
  sidePanelView.render();
}

/** 建立/复用页面 Toast 堆叠容器（挂在 document.body）；事件未取消时作为默认提示通道。 */
function ensureToastStack() {
  if (toastStack !== null) return toastStack;
  const doc = typeof globalThis.document !== "undefined" ? globalThis.document : null;
  toastStack = createUiToastStack({ el, document: doc });
  doc?.body?.appendChild?.(toastStack.root);
  return toastStack;
}

// 回到游玩页时重新对齐变量模板与状态栏模板：配置页保存动作、世界页改档内变量模板后
// 无需切换会话即可看到新结果；动作面板数据由 store 权威持有，不在此重取。
window.addEventListener("ofair:page", (event) => {
  if (event.detail?.name !== "play") return;
  if (S().runId !== null) {
    void refreshVarsTemplate();
    void refreshStatusTemplate();
  }
});

// ---------------------------------------------------------------------------
// store 订阅 → 重渲：snapshot/transition 进 store，
// command_result/error 由 protocol pending 消化，流式经 protocol.onStreaming 直通。
// ---------------------------------------------------------------------------

/** store 变化 → 侧栏/权限/runId 行重渲；snapshot 整段重渲历史 + transient reset（规则表见头注）。 */
function onStoreChange(state, meta) {
  if (!streamView.isMounted()) return; // 模块加载早于 renderPlay 的极端时序：DOM 未建，等下次变化
  const syncPendingUiEvents = () => {
    const pipeline = state.pipeline;
    if (!pipeline) return;
    if (state.streaming !== null) return;
    if (state.runId === null) return;
    const isImmediatePlayer = pipeline.phase === "await_ui_event_player";
    const isPlayerReady =
      pipeline.phase === "await_player" &&
      pipeline.pending_incident !== true &&
      pipeline.pendingInvitation == null &&
      state.actorView?.confirm?.pending == null;
    void uiEventModalHost.syncPendingEvents({
      autoOpen: isImmediatePlayer || isPlayerReady,
      onFallbackToast: (item) => ensureToastStack().pushUiEvent(item),
    });
  };
  if (meta.type === "snapshot") {
    if (meta.runIdChanged) {
      // runId 变化信号 → transient 统一 reset + 会话 modal 统一关闭（保留 pauseState）
      inputView.resetTransient();
      uiEventModalHost.reset();
      mountedEvents = [];
      renderMountedEventsBar();
      refreshUiBusyCard();
      closeSessionModals();
      overflowPanelView?.reset();
      toastStack?.clear();
    }
    streamView.clearStream(); // 全量替换：清流区后按历史重渲
    if (meta.runIdChanged) streamView.appendLine("line-info", `已载入会话（${state.runId}）`);
    if (state.history) streamView.renderHistory(state.history);
    if (isPlayEmpty(state)) streamView.showEmpty(); // 无会话/零轮历史：居中空态引导
    sidePanelView.render();
    bottomStatusView?.render(); // 底部状态区随快照同步（模板与兜底树共用一个宿主）
    void refreshStatusTemplate();
    void refreshVarsTemplate(); // 变量模板骨架随会话快照重新对齐
    updatePermission();
    refreshSend(); // reset 清空输入不触发 oninput，手动重算发送按钮
    inputView.refreshCids();
    inputView.refreshChannelActions(); // 持频道 → 挂断按钮可见/可用；无频道 → 隐藏
    sendPauseOptions(); // 会话开始/恢复：重发本地持久化的暂停选项
    // 动作面板：换档清空选中；动作目录与目标候选同源来自 actorView，同步喂入
    if (state.runId !== actionsRunId) {
      actionsRunId = state.runId;
      actionsView.reset();
    }
    syncActionsFromStore(state);
    refreshBanner();
    void refreshSessionAlias(); // 顶栏品牌副标：当前 run 的存档别名
    syncPendingUiEvents();
    return;
  }
  if (meta.type === "transition") {
    sidePanelView.render();
    void refreshVarsTemplate(); // 直接编辑可能改写档内 sys.varsTemplate
    const changed = meta.changed ?? {};
    if (changed.historyPatch) {
      // historyPatch v1 恒 replace：整段重渲（流式卡随步提交归位为历史卡）
      streamView.clearStream();
      streamView.renderHistory(changed.historyPatch.history);
    }
    if (changed.editedResult) streamView.onEditedResult(changed.editedResult);
    updatePermission();
    inputView.refreshChannelActions(); // 提交通话状态变化后刷新挂断按钮可见性
    // 动作目录 / action_used 全部随 actorView 同步（无异步取数）
    syncActionsFromStore(state);
    refreshBanner();
    if (Array.isArray(changed.uiEvents) && changed.uiEvents.length > 0) {
      const results = dispatchUiEvents(changed.uiEvents);
      const unhandled = results.filter((entry) => !entry.cancelled).map((entry) => entry.item);
      if (unhandled.length > 0) {
        void uiEventModalHost.handleUiEvents(unhandled, {
          onFallbackToast: (item) => ensureToastStack().pushUiEvent(item),
        });
      }
    }
    syncPendingUiEvents();
    return;
  }
  if (meta.type === "streaming") {
    updatePermission(); // 流式槽置位/清空 → 输入闸与按钮闸跟随
    actionsView.refresh();
    refreshBanner(); // 生成中提示随流式槽显隐
    return;
  }
  if (meta.type === "ui_event_busy") {
    updatePermission();
    refreshBanner();
    refreshUiBusyCard();
    return;
  }
  if (meta.type === "connection") {
    // 断线重连态由顶部横幅承载，不再写入流区（避免污染阅读流）
    updatePermission();
    refreshBanner();
  }
}

// ---------------------------------------------------------------------------
// 权限/发送/暂停选项（编排层）
// ---------------------------------------------------------------------------

/** 邀请应答条：待答邀请（玩家为应答目标）且 phase=await_player 时显示在 Composer 顶部；
 *  上帝模式主发送钮与主控面板都隐藏，这里一并隐藏（否则点击必然报输入不合法）。
 *  标题由 kind/inviter/tool 现算；可用性只受输入权限/流式/中断约束（与输入是否填好无关）。 */
function refreshInvitationButtons() {
  if (acceptInviteBtn === null || rejectInviteBtn === null || inviteBar === null) return;
  const pipeline = S().pipeline;
  const visible = invitationAnswerVisible(pipeline, inputView.getMode());
  inputView.topSlot.hidden = !visible;
  inviteBar.hidden = !visible;
  if (!visible) return;
  // 邀请投影优先（与 NPC 注入同一判定）；旧快照缺投影时回落到流水线视图
  const pending = S().actorView?.confirm?.pending ?? pipeline.pendingInvitation;
  if (pending === null || pending === undefined) return;
  const disabled = !canInputNow || S().streaming !== null || pipeline.interrupted === true;
  const inviterTree = S().characters?.[pending.inviter] ?? null;
  const inviterName = inviterTree?.name?.value;
  const inviter =
    typeof inviterName === "string" && inviterName !== "" ? `${inviterName}（${pending.inviter}）` : pending.inviter;
  const kindLabel = pending.kind === "wake" ? "唤醒" : "联系邀请";
  const tool = typeof pending.tool === "string" && pending.tool !== "" ? `，工具「${pending.tool}」` : "";
  if (inviteMessageEl !== null) {
    inviteMessageEl.textContent = `${inviter} 发来${kindLabel}${tool}，请给出你的回应。`;
  }
  acceptInviteBtn.title = `接受 ${inviter} 的${kindLabel}${tool}：视同确认，随本次输入一起提交`;
  rejectInviteBtn.title = `拒绝 ${inviter} 的${kindLabel}${tool}：不确认，随本次输入一起提交（理由写在台词/行动/内心中）`;
  acceptInviteBtn.disabled = disabled;
  rejectInviteBtn.disabled = disabled;
}

/** 主控阵亡出口条：仅 dead === true 且非流式在途时显示，提供回溯 / 继续旁观 / 返回会话列表。 */
function refreshDeadBar(state, death, streaming) {
  if (deadBar === null) return;
  const show = death.dead === true && !streaming;
  deadBar.hidden = !show;
  if (!show) return;
  deadBar.classList.toggle("is-halted", death.halted === true);
  if (deadMessageEl !== null) {
    deadMessageEl.textContent = death.halted
      ? "主控角色已阵亡，世界推进已停止"
      : "主控角色已阵亡（旁观模式）";
  }
  if (deadRollbackBtn !== null) {
    deadRollbackBtn.disabled = death.rollbackSeq === null;
  }
  if (deadSpectateBtn !== null) {
    deadSpectateBtn.hidden = !(death.canSpectate === true && state?.pipeline?.interrupted !== true);
  }
}

function refreshSend() {
  if (!sendBtn) return;
  // 上帝模式 = 指令通道（各槽自带发送钮），无主决策包可发——主发送钮收起
  sendBtn.style.display = inputView.getMode() === "god" ? "none" : "";
  // 动作选择未选全目标时不可发送（面板保留选择，等目标补齐）
  const actionIncomplete = actionsView.hasSelection() && actionsView.getMarker() === null;
  const death = derivePlayerDeathState(S());
  sendBtn.disabled = !canInputNow || death.dead || inputView.buildPayload() === null || actionIncomplete;
}

function updatePermission() {
  if (!streamView.isMounted()) return;
  const state = S();
  const busy = selectBusy(state); // 输入权限闸（头注「busy 语义终稿」：流式在途 || 非玩家位）
  const streaming = state.streaming !== null; // 按钮类闸（暂停点 busy=true 但须可继续/可编辑）
  const death = derivePlayerDeathState(state);
  canInputNow = !busy && !death.dead;
  inputView.setEnabled(canInputNow);
  refreshComposerChips();
  refreshInvitationButtons(); // 邀请应答条：仅待答邀请 + 玩家回合时显示
  refreshDeadBar(state, death, streaming);
  refreshUiBusyCard();
  refreshSend();
  if (continueBtn) {
    // 突发评估挂起时 phase 是盲的（await_player 为假相位）：同样显示「继续」先结算；
    // 本地玩家独占界面事件期间隐藏「继续」；NPC 界面事件期间非流式允许继续；主控阵亡停机态隐藏
    const phase = state.pipeline.phase;
    continueBtn.style.display =
      !streaming &&
      !death.halted &&
      !state.pipeline.interrupted &&
      phase !== "await_ui_event_player" &&
      (phase !== "await_player" || phase === "await_ui_event_npc" || state.pipeline.pending_incident === true)
        ? ""
        : "none";
  }
  if (editStateBtn) {
    // 直接编辑空闲闸：LLM 在途（流式槽）或无会话禁用；暂停点可用
    editStateBtn.disabled = streaming || state.runId === null;
  }
  if (mapViewerBtn) {
    mapViewerBtn.disabled = state.runId === null;
  }
  if (stopBtn) {
    stopBtn.style.display =
      streaming || state.uiEventBusy != null ? "" : "none";
  }
}

/** 下发当前暂停选项（auto 勾选 = 全 false = 自动继续；camelCase 直发，协议权威 = contracts/protocol.ts）。 */
function sendPauseOptions() {
  sendCmd("pause_options", { options: inputView.pauseOptionsPayload() });
}

function send(text) {
  return sendCmd("player_input", { text });
}

const doSend = (options = {}) => {
  if (derivePlayerDeathState(S()).dead) return;
  const invitation =
    options?.invitation === "accept" || options?.invitation === "reject" ? options.invitation : null;
  const text = inputView.buildPayload();
  if (text === null) {
    if (invitation !== null) {
      streamView.appendLine("line-error", "接受/拒绝前请填写内心与台词或行动");
    }
    return;
  }
  // 邀请应答不并入动作选择：应答只提交当前输入（接受 = confirm / 拒绝 = 无标记）
  if (invitation === null && actionsView.hasSelection() && actionsView.getMarker() === null) return;
  const marker = actionsView.getMarker();
  let payloadText = text;
  if (invitation !== null) {
    // 重组决策包：清 action/confirm；接受写入唯一 confirm，拒绝不立标记（其它标记保留）
    payloadText = buildInvitationAnswerPayload(text, invitation === "accept");
  } else if (marker !== null) {
    // 并入决策包 markers（action 至多一个；输入区互斥保证无 leave/contact/confirm）
    const pkg = JSON.parse(text);
    const kept = Array.isArray(pkg.markers)
      ? pkg.markers.filter((m) => m?.type !== "action")
      : [];
    pkg.markers = [
      ...kept,
      marker,
    ];
    payloadText = JSON.stringify(pkg);
  }
  // 写作指令捆绑主提交：先行入队（单 socket 保序，先于本轮 GM/正文生效）；清空归 clearAfterSend
  const writing = inputView.slotValue("writing");
  if (writing !== "") sendCmd("directive", { mode: "writing", text: writing });
  streamView.appendSelfCard(payloadText);
  const sent = send(payloadText);
  inputView.clearAfterSend();
  refreshSend();
  // 发送成功才清动作选择；失败保留选择（错误行由 sendCmd catch 显示）
  sent
    .then(() => {
      actionsView.resetAfterSend();
      refreshComposerChips();
      refreshSend();
    })
    .catch(() => {});
};

/** 供会话页调用的原始命令通道：load_session 应答 promise 按 requestId 精确关联，
 *  成功才导航；未连接立即 reject。 */
export function sendSessionCommand(type, fields) {
  return protocol.sendCommand(type, fields);
}

/** 订阅会话权威状态（全局顶栏等只读消费，注册时立即回调当前快照）。 */
export function subscribeSessionState(fn) {
  fn(sessionStore.getState());
  return sessionStore.subscribe((state) => fn(state));
}

/** 会话权威状态的只读快照（主页/会话页在挂载时读取连接态与活跃会话，不建立订阅）。 */
export function getPlaySessionState() {
  return sessionStore.getState();
}

// 装配收尾：store 订阅 → 重渲；transport 建立首个连接（自动重连由 transport 内部退避负责）。
sessionStore.subscribe(onStoreChange);
transport.connect();

// ---------------------------------------------------------------------------
// 悬浮工作台：主舞台底部 25% 区域内自由拖动，双击复位，位置持久化。
// ---------------------------------------------------------------------------

/** 读取持久化的悬浮位置（解析失败/字段非法回退默认值）。 */
function readDockOffset() {
  try {
    const raw = localStorage.getItem(DOCK_OFFSET_KEY);
    if (raw === null) return { ...DEFAULT_DOCK_OFFSET };
    const parsed = JSON.parse(raw);
    return {
      x: Number.isFinite(parsed?.x) ? parsed.x : DEFAULT_DOCK_OFFSET.x,
      y: Number.isFinite(parsed?.y) ? parsed.y : DEFAULT_DOCK_OFFSET.y,
    };
  } catch {
    return { ...DEFAULT_DOCK_OFFSET };
  }
}

/** 写入悬浮位置（存储不可用只保留内存态）。 */
function persistDockOffset() {
  try {
    localStorage.setItem(DOCK_OFFSET_KEY, JSON.stringify(dockOffset));
  } catch {
    /* 存储不可用 */
  }
}

/** 清除持久化位置（双击复位）。 */
function clearDockOffset() {
  try {
    localStorage.removeItem(DOCK_OFFSET_KEY);
  } catch {
    /* 存储不可用 */
  }
}

/** 工作台可移动范围：垂直限制在主舞台底部 25% 内，水平限制在左右安全边距内。 */
function dockBounds() {
  const stage = dockEl?.parentElement ?? null;
  const stageRect = stage?.getBoundingClientRect?.() ?? null;
  const dockRect = dockEl?.getBoundingClientRect?.() ?? null;
  const stageWidth = Number(stageRect?.width) || 0;
  const stageHeight = Number(stageRect?.height) || 0;
  const dockWidth = Number(dockRect?.width) || 0;
  const maxY = stageHeight > 0 ? Math.max(DOCK_MIN_LIFT, Math.floor(stageHeight * DOCK_LIFT_RATIO)) : Infinity;
  const maxX =
    stageWidth > 0 && dockWidth > 0 ? Math.max(0, Math.floor((stageWidth - dockWidth) / 2) - 12) : Infinity;
  return { minY: DOCK_MIN_LIFT, maxY, maxX };
}

/** 把偏移钳制进当前主舞台的可移动范围。 */
function clampDockOffset(offset) {
  const bounds = dockBounds();
  const x = Number.isFinite(offset?.x) ? offset.x : DEFAULT_DOCK_OFFSET.x;
  const y = Number.isFinite(offset?.y) ? offset.y : DEFAULT_DOCK_OFFSET.y;
  return {
    x: Math.min(bounds.maxX, Math.max(-bounds.maxX, Math.round(x))),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, Math.round(y))),
  };
}

/** 应用偏移：水平走 CSS 变量叠加在居中 transform 上，垂直走 bottom。 */
function applyDockOffset() {
  if (dockEl === null) return;
  dockEl.style.setProperty?.("--dock-x", `${dockOffset.x}px`);
  dockEl.style.bottom = `${dockOffset.y}px`;
  syncScrollBottomOffset();
}

/** 回底按钮始终悬在工作台上方，不与悬浮层重叠。 */
function syncScrollBottomOffset() {
  if (scrollBottomBtn === null || dockEl === null) return;
  const height = Number(dockEl.getBoundingClientRect?.()?.height) || 0;
  scrollBottomBtn.style.bottom = `${dockOffset.y + height + 12}px`;
}

/** 下一帧执行（布局就绪后再钳制与测量；无 rAF 环境退回定时器）。 */
function scheduleDockFrame(fn) {
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(() => fn());
    return;
  }
  globalThis.setTimeout(fn, 0);
}

/** 双击复位：回默认居中位置并清除持久化。 */
function resetDockOffset() {
  dockOffset = clampDockOffset({ ...DEFAULT_DOCK_OFFSET });
  applyDockOffset();
  clearDockOffset();
}

/** 指针拖动：只挂在手柄上，按下后由文档级 pointermove/pointerup/pointercancel 收口。 */
function beginDockDrag(event) {
  if (dockEl === null) return;
  if (event?.button !== undefined && event.button !== 0) return;
  const startX = Number(event?.clientX) || 0;
  const startY = Number(event?.clientY) || 0;
  const base = { ...dockOffset };
  dockDragging = true;
  dockEl.classList.add("is-dragging");
  globalThis.document?.body?.classList?.add?.("of-resizing");

  const onMove = (moveEvent) => {
    if (!dockDragging) return;
    const dx = (Number(moveEvent?.clientX) || 0) - startX;
    const dy = (Number(moveEvent?.clientY) || 0) - startY;
    dockOffset = clampDockOffset({ x: base.x + dx, y: base.y - dy });
    applyDockOffset();
  };
  const finish = () => {
    if (!dockDragging) return;
    dockDragging = false;
    globalThis.document?.removeEventListener?.("pointermove", onMove);
    globalThis.document?.removeEventListener?.("pointerup", finish);
    globalThis.document?.removeEventListener?.("pointercancel", finish);
    dockEl?.classList?.remove?.("is-dragging");
    globalThis.document?.body?.classList?.remove?.("of-resizing");
    persistDockOffset();
  };

  globalThis.document?.addEventListener?.("pointermove", onMove);
  globalThis.document?.addEventListener?.("pointerup", finish);
  globalThis.document?.addEventListener?.("pointercancel", finish);
}

export function renderPlay() {
  const root = el("div");
  root.id = "play";
  playRoot = root;

  // ---- 单层顶栏：页面控件注入全局 #topbar，不再自绘第二层工具栏 ----
  // 左 = 正在游玩的世界包品牌预留位（LOGO / 艺术字标题 / 副标）+ 展开/精简；右 = 右侧检视栏开关
  worldBrandEl = el("div", "play-world-brand");
  worldLogoEl = el("span", "play-world-logo");
  worldLogoEl.setAttribute("data-slot", "world-logo");
  worldTitleEl = el("span", "play-world-title");
  worldTitleEl.setAttribute("data-slot", "world-title");
  worldSloganEl = el("span", "play-world-slogan");
  worldSloganEl.setAttribute("data-slot", "world-slogan");
  const worldMeta = el("div", "play-world-meta");
  worldMeta.append(worldTitleEl, worldSloganEl);
  worldBrandEl.append(worldLogoEl, worldMeta);
  refreshWorldBrand();

  // 世界包列表：首个世界包作默认游玩包；取数失败保留占位标题，不打扰玩家
  void (async () => {
    const sets = await ensureWorldSets();
    if (activeWorldSetId === "") activeWorldSetId = sets[0] ?? "";
    refreshWorldBrand();
    inputView.refreshCids();
  })();

  compactSeg = createSegmented({
    el,
    items: [
      { value: "expanded", label: "展开" },
      { value: "compact", label: "精简" },
    ],
    value: streamView.getCompactMode() ? "compact" : "expanded",
    size: "sm",
    ariaLabel: "过程卡阅读密度",
    onChange: (value) => {
      const compact = value === "compact";
      streamView.setCompactMode(compact);
      writeFlag(STREAM_COMPACT_KEY, compact);
    },
  });
  compactSeg.root.classList.add("play-compact-toggle");

  enrichToggleBtn = el("button", "of-btn of-btn--ghost of-btn--sm play-enrich-toggle", "词条");
  enrichToggleBtn.type = "button";
  enrichToggleBtn.title = "主舞台实体悬浮卡与内联图标";
  enrichToggleBtn.setAttribute("aria-label", "切换主舞台实体悬浮卡与内联图标");
  const syncEnrichToggle = () => {
    const enabled = streamView.getEnrichEnabled();
    enrichToggleBtn?.setAttribute("aria-pressed", enabled ? "true" : "false");
    enrichToggleBtn?.classList?.toggle?.("is-active", enabled);
  };
  syncEnrichToggle();
  enrichToggleBtn.onclick = () => {
    const next = !streamView.getEnrichEnabled();
    streamView.setEnrichEnabled(next);
    writeFlag(STREAM_ENRICH_KEY, next);
    syncEnrichToggle();
    streamView.refreshEnrichment();
  };

  mapViewerBtn = el("button", "of-btn of-btn--ghost of-btn--sm play-map-btn", "地图");
  mapViewerBtn.type = "button";
  mapViewerBtn.disabled = S().runId === null;
  mapViewerBtn.title = "打开世界坐标地图（跟随当前拟真 / 全知视角）";
  mapViewerBtn.setAttribute("aria-label", "打开世界地图");
  mapViewerBtn.onclick = () => {
    if (S().runId === null) return;
    openMapViewer({
      el,
      api,
      mode: statusMode.get(),
      trackModal,
      triggerEl: mapViewerBtn,
    });
  };

  sideToggleBtn = el("button", "of-btn of-btn--ghost of-btn--sm play-side-toggle");
  sideToggleBtn.type = "button";
  sideToggleBtn.setAttribute("aria-label", "切换右侧检视栏");
  sideToggleBtn.setAttribute("aria-controls", "sidepanel");
  sideToggleBtn.title = "切换右侧检视栏";
  sideToggleBtn.appendChild(createIcon({ el, name: "sidebar-right" }));
  sideToggleBtn.onclick = () => {
    if (isNarrowViewport()) setSideDrawerOpen(!sideDrawerOpen);
    else setSideCollapsed(!sideCollapsed);
  };

  setPlayTopbarSlot({ left: [worldBrandEl, compactSeg.root, enrichToggleBtn], right: [mapViewerBtn, sideToggleBtn] });

  // ---- 中区：主舞台（横幅 + 流 + 回底按钮）+ 侧栏抽屉遮罩 + 只读侧栏 ----
  const main = el("div", "play-main");
  const stage = el("div", "play-stage");

  bannerSlot = el("div", "play-banner-slot");
  bannerSlot.hidden = true;
  playBanner = createBanner({ el, tone: "info", message: "" });
  bannerSlot.appendChild(playBanner.root);
  stage.appendChild(bannerSlot);

  const stream = streamView.mount();
  stage.appendChild(stream);

  scrollBottomBtn = el("button", "play-scroll-bottom of-btn of-btn--secondary of-btn--sm", "↓ 回到底部");
  scrollBottomBtn.type = "button";
  scrollBottomBtn.hidden = true;
  scrollBottomBtn.onclick = () => streamView.scrollToBottom(true);
  stage.appendChild(scrollBottomBtn);

  sideBackdrop = el("div", "play-side-backdrop");
  sideBackdrop.hidden = true;
  sideBackdrop.onclick = () => setSideDrawerOpen(false);

  editStateBtn = el("button", "act of-btn of-btn--ghost of-btn--sm side-edit-btn", "编辑");
  editStateBtn.type = "button";
  editStateBtn.disabled = true;
  editStateBtn.title = "直接编辑真相层（变量 + 事件）；LLM 运行中不可用";
  editStateBtn.onclick = () =>
    void openStateEditor({
      el,
      api,
      getState: S,
      trackModal,
      mountModal: (overlay) => document.body.appendChild(overlay),
      notifyError: (text) => streamView.appendLine("line-error", text),
      confirm: (msg) => window.confirm(msg),
    }).catch((err) => streamView.appendLine("line-error", `[错误] ${err.message}`));
  // 编辑按钮紧贴页签右侧、位于关闭钮之前：重渲时先摘旧钮，避免 head 累积重复按钮
  for (const node of [...(sidePanelView.head.children ?? [])]) {
    if (node?.classList?.contains?.("side-edit-btn")) node.remove();
  }
  const closeBtn = [...(sidePanelView.head.children ?? [])].find((node) =>
    node?.classList?.contains?.("side-close-btn"),
  );
  if (closeBtn) sidePanelView.head.insertBefore(editStateBtn, closeBtn);
  else sidePanelView.head.appendChild(editStateBtn);

  // 右侧栏左缘拖动柄：拖动改 --of-side-width（宽度偏好持久化）
  playRoot?.style?.setProperty?.("--of-side-width", `${sideWidth}px`);
  const sideSplitter = createSplitter({
    el,
    axis: "horizontal",
    direction: -1,
    min: 260,
    max: 640,
    defaultSize: 340,
    storageKey: "ofair.sideWidth",
    ariaLabel: "调整右侧检视栏宽度",
    getSize: () => sideWidth,
    setSize: (size) => {
      sideWidth = size ?? 340;
      playRoot?.style?.setProperty?.("--of-side-width", `${sideWidth}px`);
    },
  });
  sideSplitter.root.classList.add("play-side-splitter");

  main.append(stage, sideSplitter.root, sideBackdrop, sidePanelView.root);

  // ---- 悬浮工作台：拖动把手 → 升级子对话 → 底部状态区 → 悬浮 Composer（严格此顺序） ----
  const dock = el("div", "play-dock");
  dockEl = dock;
  const dockInner = el("div", "play-dock-inner");

  // 底部状态栏（statusbar.json 的 bottom 部件；模板为空时整区隐藏）
  bottomStatusView = createStatusPanel({
    el,
    getState: S,
    mode: statusMode,
    zone: "bottom",
    getTemplate: () => statusTemplate,
  });
  bottomStatusView.render();

  // 悬浮 Composer（三块输入 + 摘要 chips + 底行工具 + 右侧主操作插槽）
  const inputArea = inputView.mount();

  // 动作浮层：动作面板内嵌，触发钮随选中高亮
  actionsTrigger = el("button", "composer-tool-btn composer-action-trigger");
  actionsTrigger.type = "button";
  actionsTrigger.title = "选择一条动作附加到本次行动";
  actionsTrigger.appendChild(createIcon({ el, name: "zap" }));
  actionsTrigger.appendChild(el("span", "composer-tool-label", "动作"));
  const actionsPopover = createPopover({
    el,
    trigger: actionsTrigger,
    content: actionsView.mount(),
    placement: "top-start",
  });
  actionsPopover.root.classList.add("composer-popover");
  inputView.extraToolsSlot.appendChild(actionsPopover.root);
  inputView.popoverGroup.add(actionsPopover);

  // 待答邀请应答条：Composer 顶部浅强调条（接受 / 拒绝）
  inviteBar = el("div", "composer-invite-bar");
  inviteBar.hidden = true;
  inviteMessageEl = el("span", "composer-invite-message", "");
  const inviteActions = el("div", "composer-invite-actions");
  acceptInviteBtn = el("button", "act of-btn of-btn--primary of-btn--sm", "接受");
  acceptInviteBtn.type = "button";
  acceptInviteBtn.title = "接受待答邀请（视同确认，随本次输入一起提交）";
  acceptInviteBtn.onclick = () => doSend({ invitation: "accept" });
  rejectInviteBtn = el("button", "act danger of-btn of-btn--danger of-btn--sm", "拒绝");
  rejectInviteBtn.type = "button";
  rejectInviteBtn.title = "拒绝待答邀请（不确认，随本次输入一起提交理由）";
  rejectInviteBtn.onclick = () => doSend({ invitation: "reject" });
  inviteActions.append(acceptInviteBtn, rejectInviteBtn);
  inviteBar.append(inviteMessageEl, inviteActions);
  inputView.topSlot.appendChild(inviteBar);

  // 右侧主操作：停止 / 继续 / 发送
  const bar = el("div");
  bar.id = "inputbar";
  stopBtn = el("button", "act of-btn of-btn--danger of-btn--sm composer-stop-btn");
  stopBtn.type = "button";
  stopBtn.style.display = "none";
  stopBtn.title = "中止当前生成，冻结为可编辑状态";
  stopBtn.appendChild(createIcon({ el, name: "stop" }));
  stopBtn.appendChild(el("span", "of-btn__label", "停止"));
  stopBtn.onclick = () =>
    sendCmd("stop", S().streaming !== null ? { activationId: S().streaming.activationId } : {});
  continueBtn = el("button", "act of-btn of-btn--primary of-btn--sm composer-continue-btn");
  continueBtn.type = "button";
  continueBtn.style.display = "none";
  continueBtn.title = "按当前进度继续（角色 → GM → 正文）";
  continueBtn.appendChild(createIcon({ el, name: "play-circle" }));
  continueBtn.appendChild(el("span", "of-btn__label", "继续"));
  continueBtn.onclick = () => {
    continueBtn.style.display = "none"; // 乐观收起：失败由 sendCmd catch → updatePermission 恢复
    sendCmd("continue");
  };
  sendBtn = el("button", "act of-btn of-btn--primary composer-send-btn");
  sendBtn.type = "button";
  sendBtn.appendChild(createIcon({ el, name: "send" }));
  sendBtn.appendChild(el("span", "of-btn__label", "发送"));
  sendBtn.onclick = () => doSend();
  bar.append(stopBtn, continueBtn, sendBtn);
  inputView.actionsSlot.appendChild(bar);

  // 主控阵亡出口条：悬浮在输入区上方（默认隐藏，仅 dead === true && streaming === null 时显示）
  deadBar = el("div", "play-dead-bar");
  deadBar.hidden = true;
  deadMessageEl = el("span", "play-dead-message", "");
  const deadActions = el("div", "play-dead-actions");
  deadRollbackBtn = el("button", "act of-btn of-btn--secondary of-btn--sm", "回溯到上一步");
  deadRollbackBtn.type = "button";
  deadRollbackBtn.onclick = () => {
    const { rollbackSeq } = derivePlayerDeathState(S());
    if (rollbackSeq !== null) sendCmd("rollback", { targetSeq: rollbackSeq });
  };
  deadSpectateBtn = el("button", "act of-btn of-btn--primary of-btn--sm", "继续旁观");
  deadSpectateBtn.type = "button";
  deadSpectateBtn.hidden = true;
  deadSpectateBtn.onclick = () => {
    sendCmd("continue");
  };
  deadSessionsBtn = el("button", "act of-btn of-btn--ghost of-btn--sm", "返回会话列表");
  deadSessionsBtn.type = "button";
  deadSessionsBtn.onclick = () => {
    void navigate("sessions");
  };
  deadActions.append(deadRollbackBtn, deadSpectateBtn, deadSessionsBtn);
  deadBar.append(deadMessageEl, deadActions);

  // 拖动把手：悬浮在工作台上缘中央，只此一处可拖，不干扰输入框点击、文字选中与按钮点击
  const dockGrip = el("div", "play-dock-grip");
  dockGrip.setAttribute("role", "presentation");
  dockGrip.title = "拖动调整工作台位置（双击复位）";
  dockGrip.appendChild(el("span", "play-dock-grip-bar"));
  dockGrip.addEventListener("pointerdown", beginDockDrag);
  dockGrip.addEventListener("dblclick", () => resetDockOffset());

  // 驻留事件快捷入口条（如商店/任务板；无驻留事件时隐藏）
  mountedEventsBar = el("div", "play-mounted-events-bar");
  mountedEventsBar.setAttribute("role", "toolbar");
  mountedEventsBar.setAttribute("aria-label", "常驻界面事件");
  mountedEventsBar.hidden = true;

  // NPC/远端独占界面事件忙碌观察者卡片（默认隐藏，uiEventBusy 激活时显示）
  uiBusyCard = el("div", "play-ui-busy-card");
  uiBusyCard.setAttribute("role", "status");
  uiBusyCard.setAttribute("aria-live", "polite");
  uiBusyCard.hidden = true;
  const uiBusySpinner = el("span", "play-ui-busy-spinner");
  uiBusySpinner.setAttribute("aria-hidden", "true");
  const uiBusyContent = el("div", "play-ui-busy-content");
  uiBusyTitleEl = el("div", "play-ui-busy-title", "");
  uiBusyMetaEl = el("div", "play-ui-busy-meta", "");
  uiBusyMetaEl.hidden = true;
  uiBusyContent.append(uiBusyTitleEl, uiBusyMetaEl);
  uiBusyStopBtn = el("button", "act of-btn of-btn--danger of-btn--sm play-ui-busy-stop", "停止");
  uiBusyStopBtn.type = "button";
  uiBusyStopBtn.onclick = () =>
    sendCmd("stop", S().streaming !== null ? { activationId: S().streaming.activationId } : {});
  uiBusyCard.append(uiBusySpinner, uiBusyContent, uiBusyStopBtn);

  dockInner.append(
    dockGrip,
    overflowPanelView.root,
    bottomStatusView.root,
    uiBusyCard,
    mountedEventsBar,
    deadBar,
    inputArea,
  );
  dock.appendChild(dockInner);
  // 工作台是主舞台内的悬浮层：正文流与主舞台一起向下铺满到屏幕最底
  stage.appendChild(dock);

  // 工作台高度随状态区/面板显隐变化：回底按钮始终跟随到工作台上方
  dockObserver?.disconnect?.();
  if (typeof globalThis.ResizeObserver === "function") {
    dockObserver = new globalThis.ResizeObserver(() => syncScrollBottomOffset());
    dockObserver.observe(dock);
  } else {
    dockObserver = null;
  }

  // 悬浮层初始位置：读持久化 → 钳制进主舞台底部 25% → 应用；布局就绪后再测一遍
  dockOffset = clampDockOffset(readDockOffset());
  applyDockOffset();
  scheduleDockFrame(() => {
    dockOffset = clampDockOffset(dockOffset);
    applyDockOffset();
  });
  if (!dockResizeBound) {
    dockResizeBound = true;
    globalThis.window?.addEventListener?.("resize", () => {
      dockOffset = clampDockOffset(dockOffset);
      applyDockOffset();
    });
  }

  root.append(main);

  // 桌面收起态与窄屏抽屉初始收起；Escape 关闭抽屉只注册一次（游玩页常驻不销毁）
  playRoot.classList.toggle("is-side-collapsed", sideCollapsed);
  sideToggleBtn.setAttribute("aria-expanded", sideCollapsed ? "false" : "true");
  setSideDrawerOpen(false);
  if (!escapeListenerBound) {
    escapeListenerBound = true;
    document.addEventListener("keydown", (event) => {
      if (event?.key === "Escape" && sideDrawerOpen === true) setSideDrawerOpen(false);
    });
  }
  refreshBanner();
  renderMountedEventsBar();
  refreshUiBusyCard();
  updatePermission();
  refreshSend();
  refreshComposerChips();
  ensureToastStack();
  return root;
}
