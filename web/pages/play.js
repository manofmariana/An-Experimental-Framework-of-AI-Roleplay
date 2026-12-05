/**
 * 游玩页编排层：store ← transport → protocol 装配 + store 订阅重渲 +
 * 权限/按钮闸 + 会话 modal 统一生命周期；悬浮 Composer（三块输入/标记与关系浮层/
 * 暂停 Toggle/指令槽；模式「主控/上帝」：主控 = 三块 + 写作槽，上帝 = 上帝指令槽 + 写作槽；
 * 写作指令无独立发送——主控随主发送捆绑、上帝随上帝指令绑定，本层 doSend/onDirective 接线）归
 * views/play-input.js，流式卡片/panels/历史回显归 views/play-stream.js，动作面板归
 * views/actions-panel.js，直编 modal 归 views/state-editor.js。
 * 游玩页不自绘第二层工具栏：世界包/新会话/阅读密度与右栏开关经 setPlayTopbarSlot 注入全局单层顶栏。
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
import { createBanner, createIcon, createPopover, createSegmented } from "../ui/index.js";
import { createActionsPanel } from "../views/actions-panel.js";
import { createPlayInput } from "../views/play-input.js";
import { createPlayStream } from "../views/play-stream.js";
import { createSidePanel } from "../views/side-panel.js";
import { derivePlayBanner, isPlayEmpty } from "../views/play-status-model.js";
import { createStatusMode, createStatusPanel, openStatusTemplateEditor } from "../views/status-panel.js";
import { createSkillDialogue } from "../views/skill-dialogue.js";
import { openStateEditor } from "../views/state-editor.js";
import { openUpgradePanel } from "../views/upgrade-panel.js";

// ---------------------------------------------------------------------------
// 装配：store ← transport → protocol；transport 独占 socket，protocol 路由下行。
// ---------------------------------------------------------------------------

/** 过程卡阅读密度（"1" = 精简）与桌面右栏收起态（"1" = 收起）的持久化键。 */
const STREAM_COMPACT_KEY = "ofair.streamCompact";
const SIDE_COLLAPSED_KEY = "ofair.sideCollapsed";
const NARROW_VIEWPORT_QUERY = "(max-width: 899px)";

/** 读取布尔偏好（存储不可用 = false）。 */
function readFlag(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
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
/** 桌面右栏收起态（模块内 UI 态，不随会话 reset）。 */
let sideCollapsed = readFlag(SIDE_COLLAPSED_KEY);

const sessionStore = createSessionStore();
/** store 只读快捷方式（本页一切服务端权威状态的唯一读取口）。 */
const S = () => sessionStore.getState();
/** 升级子对话窗口（renderPlay 建立；下行 skill_choice_* 消息经此转交）。 */
let skillDialogueView = null;
/** 状态栏视角（拟真/全知）持久化偏好：游玩页常驻，跨会话/切页保持。 */
const statusMode = createStatusMode();
/** 当前会话的 statusbar.json 模板（runId 变化清空；取数失败静默回退 null = 兜底树）。 */
let statusTemplate = null;
/** statusTemplate 对应的 runId（晚到应答核验，避免旧档模板闪现）。 */
let statusTemplateRunId = null;
/** 底部状态栏宿主（renderPlay 建立；模板保存后重渲）。 */
let bottomStatusView = null;
/** 只读侧栏（状态/事件）：只读 store 投影、无命令通道；编辑按钮由 renderPlay 挂到 head。
 *  默认展示状态页；窄屏抽屉模式注入关闭回调。 */
const sidePanelView = createSidePanel({
  el,
  getState: S,
  statusMode,
  getTemplate: () => statusTemplate,
  onEditTemplate: () => openTemplateEditor(),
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
  onSkillChoice: (msg) => skillDialogueView?.onMessage(msg),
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

/** 打开状态栏模板编辑器；保存成功后更新本地模板并重渲侧栏/底部两区。 */
function openTemplateEditor() {
  if (S().runId === null) return; // 状态面板已禁用按钮；此处再兜底，避免无会话写包基线
  openStatusTemplateEditor({
    el,
    api,
    getTemplate: () => statusTemplate,
    mountModal: (overlay) => document.body.appendChild(overlay),
    trackModal,
    onSaved: (zones) => {
      statusTemplate = { zones };
      sidePanelView.render();
      bottomStatusView?.render();
    },
  });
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
  // 顶栏密度分段控件的初始值；欢迎舞台快捷入口（新会话 / 历史会话）
  initialCompact,
  onNewSession: () => sendCmd("new_session", { worldSetId: worldSel?.value || undefined }),
  onOpenSessions: () => {
    void navigate("sessions");
  },
  // 钉底状态变化 → 滚动提示按钮显隐（贴底时隐藏，上滑后出现）
  onScrollPinChange: (pinned) => {
    if (scrollBottomBtn) scrollBottomBtn.hidden = pinned;
  },
});

const inputView = createPlayInput({
  el,
  api,
  // CID 数据源身份：store runId + 世界包选择器当前值（worldSel 在 renderPlay 建立）
  getCharsIdentity: () => ({ runId: S().runId, worldSetId: worldSel?.value ?? "" }),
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

// 升级子对话窗口（在途选择面板）：<details> 固定区，busy 期间可点（不随输入闸禁用）
skillDialogueView = createSkillDialogue({
  el,
  sendCommand: (type, fields) => protocol.sendCommand(type, fields),
  onChange: () => updatePermission(),
});

// ---------------------------------------------------------------------------
// 编排层模块态（view 局部态 DOM 引用 + 两个保留的 transient 位）
// ---------------------------------------------------------------------------

let sendBtn = null;
let continueBtn = null;
let stopBtn = null;
let worldSel = null;
let compactSeg = null;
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
/** 动作定义已取数的 runId（snapshot / 每次提交 / 回到游玩页都会重新 GET /api/actions） */
let actionsRunId = null;
/** 动作列表请求序号（晚到应答弃写；每次提交都可能新增技能/动作，重取必须有竞态闸） */
let actionsRequestSeq = 0;
/** 进度视图（GET /api/progression；无配置 = null）与待发送的 upgrade marker */
let progressionInfo = null;
let queuedUpgrade = null;
let upgradeBtn = null;
let upgradeLabel = null;
/** 动作浮层触发钮（选中动作时高亮）。 */
let actionsTrigger = null;
/** 邀请应答条与文案（待答邀请且玩家回合时显示；updatePermission 维护可见/禁用） */
let inviteBar = null;
let inviteMessageEl = null;
let acceptInviteBtn = null;
let rejectInviteBtn = null;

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

/** 进度视图取数：run 变化 / 每次提交后刷新（bonus 随等级与结算变化）。 */
async function refreshProgression() {
  const runId = S().runId;
  if (runId === null) {
    progressionInfo = null;
    queuedUpgrade = null;
    refreshUpgradeButton();
    refreshComposerChips();
    return;
  }
  try {
    const data = await api("/api/progression");
    if (S().runId !== runId) return; // 晚到弃写（会话已切换）
    progressionInfo = data?.enabled === true ? data : null;
    if (progressionInfo === null || progressionInfo.player === null) queuedUpgrade = null;
  } catch {
    if (S().runId !== runId) return;
    progressionInfo = null;
  }
  refreshUpgradeButton();
  refreshComposerChips();
}

/** 升级按钮：只在玩家回合（输入权限内）且有未处理等级时显示；余额只作预算显示。 */
function refreshUpgradeButton() {
  if (upgradeBtn === null) return;
  const player = progressionInfo?.player ?? null;
  const available = player?.bonus ?? 0;
  const planned = queuedUpgrade === null ? 0 : queuedUpgrade.allocations.reduce((sum, item) => sum + item.points, 0);
  if (queuedUpgrade !== null && available < planned) queuedUpgrade = null; // 余额已变：待发加点作废
  const canUpgrade = progressionInfo?.enabled === true && player?.canUpgrade === true;
  if (!canUpgrade) queuedUpgrade = null; // 没有待处理等级：入口关闭，待发加点作废
  // 非玩家回合 / 流式在途 / interrupted：入口不可用（避免把升级标记塞进别人的轮次）
  const ready = canInputNow && S().pipeline.interrupted !== true;
  if (!canUpgrade || !ready) {
    upgradeBtn.style.display = "none";
    return;
  }
  upgradeBtn.style.display = "";
  upgradeLabel.textContent = queuedUpgrade === null ? `升级（${available} 点）` : `待发送升级：${planned} 点（修改）`;
}

/** Composer 摘要 chips：动作选中摘要 + 待发升级；两者都空时整行自动隐藏。 */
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
  if (queuedUpgrade !== null) {
    const planned = queuedUpgrade.allocations.reduce((sum, item) => sum + item.points, 0);
    const chip = el("span", "composer-chip composer-chip--upgrade", `升级：${planned} 点`);
    const x = el("button", "composer-chip-x", "×");
    x.type = "button";
    x.title = "取消待发送升级";
    x.onclick = () => {
      queuedUpgrade = null;
      refreshUpgradeButton();
      refreshComposerChips();
    };
    chip.appendChild(x);
    host.appendChild(chip);
  }
  inputView.syncChipsVisibility();
}

/** 打开加点 modal；确认后把 marker 挂到下一次发送。 */
function openUpgradeDialog() {  const player = progressionInfo?.player ?? null;
  if (!canInputNow) return;
  if (progressionInfo?.enabled !== true || player === null || player.canUpgrade !== true) return;
  openUpgradePanel({
    el,
    data: player,
    mountModal: (overlay) => document.body.appendChild(overlay),
    trackModal,
    onConfirm: (allocations) => {
      queuedUpgrade = { type: "upgrade", allocations };
      refreshUpgradeButton();
      refreshComposerChips();
    },
  });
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

/** 动作定义取数：runId 变化/每次提交后重取（技能与直编都可能新增动作）；
 *  晚到应答按请求序号 + runId 双重弃写，避免旧列表覆盖新列表。 */
async function refreshActions() {
  const runId = S().runId;
  const seq = ++actionsRequestSeq;
  try {
    const data = await api("/api/actions");
    if (seq !== actionsRequestSeq || S().runId !== runId) return; // 有更新的请求 / 会话已切换
    actionsView.setActions(data?.actions ?? []);
  } catch (err) {
    if (seq !== actionsRequestSeq || S().runId !== runId) return;
    actionsView.setError(`动作列表加载失败：${err.message}`);
  }
}

// 回到游玩页时重取动作定义：配置页保存动作后无需切换会话即可看到新列表
window.addEventListener("ofair:page", (event) => {
  if (event.detail?.name === "play" && S().runId) void refreshActions();
});

// ---------------------------------------------------------------------------
// store 订阅 → 重渲：snapshot/transition 进 store，
// command_result/error 由 protocol pending 消化，流式经 protocol.onStreaming 直通。
// ---------------------------------------------------------------------------

/** store 变化 → 侧栏/权限/runId 行重渲；snapshot 整段重渲历史 + transient reset（规则表见头注）。 */
function onStoreChange(state, meta) {
  if (!streamView.isMounted()) return; // 模块加载早于 renderPlay 的极端时序：DOM 未建，等下次变化
  if (meta.type === "snapshot") {
    if (meta.runIdChanged) {
      // runId 变化信号 → transient 统一 reset + 会话 modal 统一关闭（保留 pauseState）
      inputView.resetTransient();
      closeSessionModals();
      queuedUpgrade = null;
      skillDialogueView?.reset();
    }
    streamView.clearStream(); // 全量替换：清流区后按历史重渲
    if (meta.runIdChanged) streamView.appendLine("line-info", `已载入会话（${state.runId}）`);
    if (state.history) streamView.renderHistory(state.history);
    if (isPlayEmpty(state)) streamView.showEmpty(); // 无会话/零轮历史：居中空态引导
    sidePanelView.render();
    bottomStatusView?.render(); // 底部状态区随快照同步（模板与兜底树共用一个宿主）
    void refreshStatusTemplate();
    updatePermission();
    refreshSend(); // reset 清空输入不触发 oninput，手动重算发送按钮
    inputView.refreshCids();
    inputView.refreshChannelActions(); // 持频道 → 挂断按钮可见/可用；无频道 → 隐藏
    sendPauseOptions(); // 会话开始/恢复：重发本地持久化的暂停选项
    // 动作面板：run 变化（含首次 snapshot）清空选中并重新取数；其余刷新可用性
    if (state.runId !== actionsRunId) {
      actionsRunId = state.runId;
      actionsView.reset();
    }
    void refreshActions(); // 快照同 run 也重取：重连/跳号恢复可能错过动作目录变化
    void refreshProgression();
    refreshBanner();
    return;
  }
  if (meta.type === "transition") {
    sidePanelView.render();
    const changed = meta.changed ?? {};
    if (changed.historyPatch) {
      // historyPatch v1 恒 replace：整段重渲（流式卡随步提交归位为历史卡）
      streamView.clearStream();
      streamView.renderHistory(changed.historyPatch.history);
    }
    if (changed.editedResult) streamView.onEditedResult(changed.editedResult);
    // 步已提交：升级子对话窗口收口（若无下一轮请求，面板随之隐藏）
    skillDialogueView?.reset();
    updatePermission();
    inputView.refreshChannelActions(); // 提交通话状态变化后刷新挂断按钮可见性
    actionsView.refresh(); // 动作计次（action_used）/phase 随提交变化
    void refreshActions(); // 技能升级/直编可能新增或移除动作定义：提交后重取目录
    void refreshProgression(); // 等级/可分配点数随提交变化
    refreshBanner();
    return;
  }
  if (meta.type === "streaming") {
    updatePermission(); // 流式槽置位/清空 → 输入闸与按钮闸跟随
    actionsView.refresh();
    refreshBanner(); // 生成中提示随流式槽显隐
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
  const pending = pipeline.pendingInvitation;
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

function refreshSend() {
  if (!sendBtn) return;
  // 上帝模式 = 指令通道（各槽自带发送钮），无主决策包可发——主发送钮收起
  sendBtn.style.display = inputView.getMode() === "god" ? "none" : "";
  // 动作选择未选全目标时不可发送（面板保留选择，等目标补齐）
  const actionIncomplete = actionsView.hasSelection() && actionsView.getMarker() === null;
  sendBtn.disabled = !canInputNow || inputView.buildPayload() === null || actionIncomplete;
}

function updatePermission() {
  if (!streamView.isMounted()) return;
  const state = S();
  const busy = selectBusy(state); // 输入权限闸（头注「busy 语义终稿」：流式在途 || 非玩家位）
  const streaming = state.streaming !== null; // 按钮类闸（暂停点 busy=true 但须可继续/可编辑）
  canInputNow = !busy;
  inputView.setEnabled(canInputNow);
  refreshUpgradeButton(); // 玩家回合闸：非玩家轮次不显示升级入口
  refreshComposerChips();
  refreshInvitationButtons(); // 邀请应答条：仅待答邀请 + 玩家回合时显示
  refreshSend();
  if (continueBtn) {
    // 突发评估挂起时 phase 是盲的（await_player 为假相位）：同样显示「继续」先结算
    continueBtn.style.display =
      !streaming &&
      !state.pipeline.interrupted &&
      (state.pipeline.phase !== "await_player" || state.pipeline.pending_incident === true)
        ? ""
        : "none";
  }
  if (editStateBtn) {
    // 直接编辑空闲闸：LLM 在途（流式槽）或无会话禁用；暂停点可用
    editStateBtn.disabled = streaming || state.runId === null;
  }
  if (stopBtn) stopBtn.style.display = streaming || skillDialogueView?.isOpen() === true ? "" : "none";
}

/** 下发当前暂停选项（auto 勾选 = 全 false = 自动继续；camelCase 直发，协议权威 = contracts/protocol.ts）。 */
function sendPauseOptions() {
  sendCmd("pause_options", { options: inputView.pauseOptionsPayload() });
}

function send(text) {
  return sendCmd("player_input", { text });
}

const doSend = (options = {}) => {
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
    // 重组决策包：清 action/upgrade/confirm；接受写入唯一 confirm，拒绝不立标记（其它标记保留）
    payloadText = buildInvitationAnswerPayload(text, invitation === "accept");
  } else if (marker !== null || queuedUpgrade !== null) {
    // 并入决策包 markers（action/upgrade 各至多一个；输入区互斥保证无 leave/contact/confirm）
    const pkg = JSON.parse(text);
    const kept = Array.isArray(pkg.markers)
      ? pkg.markers.filter((m) => m?.type !== "action" && m?.type !== "upgrade")
      : [];
    pkg.markers = [
      ...kept,
      ...(marker !== null ? [marker] : []),
      ...(queuedUpgrade !== null ? [queuedUpgrade] : []),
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
      queuedUpgrade = null;
      refreshUpgradeButton();
      refreshComposerChips();
      void refreshProgression();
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

// 装配收尾：store 订阅 → 重渲；transport 建立首个连接（自动重连由 transport 内部退避负责）。
sessionStore.subscribe(onStoreChange);
transport.connect();

export function renderPlay() {
  const root = el("div");
  root.id = "play";
  playRoot = root;

  // ---- 单层顶栏：页面控件注入全局 #topbar，不再自绘第二层工具栏 ----
  // 左 = 世界包选择 + 新会话 + 展开/精简；右 = 右侧检视栏开关
  worldSel = el("select", "of-select play-world-select");
  worldSel.title = "世界设定集（新会话生效）";
  worldSel.onchange = () => inputView.refreshCids();
  api("/api/worlds")
    .then(({ sets }) => {
      for (const s of sets) {
        const opt = el("option", null, s);
        opt.value = s;
        worldSel.appendChild(opt);
      }
      inputView.refreshCids();
    })
    .catch(() => {});

  const newBtn = el("button", "of-btn of-btn--secondary of-btn--sm play-new-session");
  newBtn.type = "button";
  newBtn.appendChild(createIcon({ el, name: "plus" }));
  newBtn.appendChild(el("span", "of-btn__label", "新会话"));
  newBtn.onclick = () => {
    // 未连接/失败由 sendCmd 错误行可见；状态重置等 snapshot 广播回流
    sendCmd("new_session", { worldSetId: worldSel.value || undefined });
  };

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

  setPlayTopbarSlot({ left: [worldSel, newBtn, compactSeg.root], right: sideToggleBtn });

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

  main.append(stage, sideBackdrop, sidePanelView.root);

  // ---- 底部复合区：升级子对话 → 底部状态区 → 悬浮 Composer（严格此顺序） ----
  const dock = el("div", "play-dock");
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

  // 升级胶囊：有待处理等级时才显示
  upgradeBtn = el("button", "composer-tool-btn composer-upgrade-pill");
  upgradeBtn.type = "button";
  upgradeBtn.title = "有待处理等级时可用：加点会并入下一次发送";
  upgradeBtn.appendChild(createIcon({ el, name: "sparkles" }));
  upgradeLabel = el("span", "composer-tool-label", "升级");
  upgradeBtn.appendChild(upgradeLabel);
  upgradeBtn.style.display = "none";
  upgradeBtn.onclick = openUpgradeDialog;
  inputView.extraToolsSlot.appendChild(upgradeBtn);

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

  dockInner.append(skillDialogueView.mount(), bottomStatusView.root, inputArea);
  dock.appendChild(dockInner);

  root.append(main, dock);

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
  updatePermission();
  refreshSend();
  refreshComposerChips();
  return root;
}
