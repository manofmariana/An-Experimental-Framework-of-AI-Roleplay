/**
 * 游玩页编排层：store ← transport → protocol 装配 + store 订阅重渲 +
 * 权限/按钮闸 + 会话 modal 统一生命周期；三块输入/标记/暂停选项与指令槽（输入区模式
 * 页签「主控/上帝」：主控 = 三块 + 写作指令槽，上帝 = 上帝指令槽 + 写作指令槽；写作
 * 指令无独立发送——主控随主发送捆绑、上帝随上帝指令捆绑，本层 doSend/onDirective 接线）归
 * views/play-input.js，
 * 流式卡片/panels/历史回显归 views/play-stream.js，动作面板归 views/actions-panel.js，
 * 直编 modal 归 views/state-editor.js。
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
 *    + 本模块 DOM 引用（runIdEl/按钮等）——renderPlay 建立，不随会话 reset。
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
import { api, el } from "../app.js";
import { createProtocol } from "../protocol.js";
import { CONNECTION, createSessionStore, selectBusy } from "../session-store.js";
import { createSessionTransport } from "../session-transport.js";
import { buildInvitationAnswerPayload, invitationAnswerVisible } from "../invitation-answer.js";
import { createActionsPanel } from "../views/actions-panel.js";
import { createPlayInput } from "../views/play-input.js";
import { createPlayStream } from "../views/play-stream.js";
import { createSidePanel } from "../views/side-panel.js";
import { createStatusMode, createStatusPanel, openStatusTemplateEditor } from "../views/status-panel.js";
import { createSkillDialogue } from "../views/skill-dialogue.js";
import { openStateEditor } from "../views/state-editor.js";
import { openUpgradePanel } from "../views/upgrade-panel.js";

// ---------------------------------------------------------------------------
// 装配：store ← transport → protocol；transport 独占 socket，protocol 路由下行。
// ---------------------------------------------------------------------------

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
/** 只读侧栏（状态/事件）：只读 store 投影、无命令通道；编辑按钮由 renderPlay 挂到 head。 */
const sidePanelView = createSidePanel({
  el,
  getState: S,
  statusMode,
  getTemplate: () => statusTemplate,
  onEditTemplate: () => openTemplateEditor(),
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

// 动作面板（动作定义附加到本次行动：可见集合经 GET /api/actions 取数；互斥与可用性从 store 现算）
const actionsView = createActionsPanel({
  el,
  getState: S,
  getMarkers: () => inputView.getMarkers(),
  onSelectionChange: (selected) => {
    inputView.setActionSelected(selected);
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
let runIdEl = null;
let continueBtn = null;
let stopBtn = null;
let phaseHint = null;
let worldSel = null;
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
/** 邀请应答按钮（待答邀请且玩家回合时显示；updatePermission 维护可见/禁用） */
let acceptInviteBtn = null;
let rejectInviteBtn = null;

/** 进度视图取数：run 变化 / 每次提交后刷新（bonus 随等级与结算变化）。 */
async function refreshProgression() {
  const runId = S().runId;
  if (runId === null) {
    progressionInfo = null;
    queuedUpgrade = null;
    refreshUpgradeButton();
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
  upgradeBtn.textContent = queuedUpgrade === null ? `升级（${available} 点）` : `待发送升级：${planned} 点（修改）`;
}

/** 打开加点 modal；确认后把 marker 挂到下一次发送。 */
function openUpgradeDialog() {
  const player = progressionInfo?.player ?? null;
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
    runIdEl.textContent = `会话：${state.runId}`;
    streamView.clearStream(); // 全量替换：清流区后按历史重渲
    if (meta.runIdChanged) streamView.appendLine("line-info", `已载入会话（${state.runId}）`);
    if (state.history) streamView.renderHistory(state.history);
    sidePanelView.render();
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
    return;
  }
  if (meta.type === "streaming") {
    updatePermission(); // 流式槽置位/清空 → 输入闸与按钮闸跟随
    actionsView.refresh();
    return;
  }
  if (meta.type === "connection") {
    if (state.connection === CONNECTION.CLOSED) streamView.appendLine("line-error", "[连接断开] 自动重连中…");
    updatePermission();
  }
}

// ---------------------------------------------------------------------------
// 权限/发送/暂停选项（编排层）
// ---------------------------------------------------------------------------

/** 邀请应答按钮：待答邀请（玩家为应答目标）且 phase=await_player 时在主控输入区显示；
 *  上帝模式主发送钮与主控面板都隐藏，这里一并隐藏（否则点击必然报输入不合法）。
 *  标题由 kind/inviter/tool 现算；可用性只受输入权限/流式/中断约束（与输入是否填好无关）。 */
function refreshInvitationButtons() {
  if (acceptInviteBtn === null || rejectInviteBtn === null) return;
  const pipeline = S().pipeline;
  const visible = invitationAnswerVisible(pipeline, inputView.getMode());
  if (!visible) {
    acceptInviteBtn.style.display = "none";
    rejectInviteBtn.style.display = "none";
    return;
  }
  const pending = pipeline.pendingInvitation;
  const disabled = !canInputNow || S().streaming !== null || pipeline.interrupted === true;
  const inviterTree = S().characters?.[pending.inviter] ?? null;
  const inviterName = inviterTree?.name?.value;
  const inviter =
    typeof inviterName === "string" && inviterName !== "" ? `${inviterName}（${pending.inviter}）` : pending.inviter;
  const kindLabel = pending.kind === "wake" ? "唤醒" : "联系邀请";
  const tool = typeof pending.tool === "string" && pending.tool !== "" ? `，工具「${pending.tool}」` : "";
  acceptInviteBtn.title = `接受 ${inviter} 的${kindLabel}${tool}：视同确认，随本次输入一起提交`;
  rejectInviteBtn.title = `拒绝 ${inviter} 的${kindLabel}${tool}：不确认，随本次输入一起提交（理由写在台词/行动/内心中）`;
  acceptInviteBtn.style.display = "";
  rejectInviteBtn.style.display = "";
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
  refreshInvitationButtons(); // 邀请应答按钮：仅待答邀请 + 玩家回合时显示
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
  if (phaseHint) {
    phaseHint.textContent = streaming
      ? ""
      : state.pipeline.interrupted
        ? "当前步已被停止：编辑补全或回滚后继续"
        : state.pipeline.pending_incident === true
          ? "突发事件判定中：请继续"
          : state.pipeline.phase !== "await_player"
            ? "世界进行中，可继续或回滚"
            : "";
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

  // 顶栏
  const topbar = el("div", "topbar");
  const newBtn = el("button", "act", "新会话");
  // 世界设定集选择（data/assets/*；只有一套时默认选中）
  worldSel = el("select");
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
  newBtn.onclick = () => {
    // 未连接/失败由 sendCmd 错误行可见（取代旧的静默不执行）；状态重置等 snapshot 广播回流
    sendCmd("new_session", { worldSetId: worldSel.value || undefined });
  };
  runIdEl = el("span", "muted", "会话：（未开始，首次输入自动创建）");
  topbar.append(worldSel, newBtn, runIdEl);

  // 主区：流（view）+ 右侧面板
  const main = el("div", "main");
  const stream = streamView.mount();

  editStateBtn = el("button", "act", "编辑");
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
  sidePanelView.head.appendChild(editStateBtn);
  main.append(stream, sidePanelView.root);

  // 输入区（view：三块输入 + 标记 + 暂停选项）+ 输入行（停止 / 继续 / 邀请接受·拒绝 / 发送 / 升级，编排层）
  const inputArea = inputView.mount();
  const bar = el("div");
  bar.id = "inputbar";
  stopBtn = el("button", "act danger", "停止");
  stopBtn.style.display = "none";
  stopBtn.title = "中止当前生成，冻结为可编辑状态";
  stopBtn.onclick = () =>
    sendCmd("stop", S().streaming !== null ? { activationId: S().streaming.activationId } : {});
  continueBtn = el("button", "act", "继续");
  continueBtn.style.display = "none";
  continueBtn.title = "按当前进度继续（角色 → GM → 正文）";
  continueBtn.onclick = () => {
    continueBtn.style.display = "none"; // 乐观收起：失败由 sendCmd catch → updatePermission 恢复
    sendCmd("continue");
  };
  acceptInviteBtn = el("button", "act", "接受");
  acceptInviteBtn.style.display = "none";
  acceptInviteBtn.title = "接受待答邀请（视同确认，随本次输入一起提交）";
  acceptInviteBtn.onclick = () => doSend({ invitation: "accept" });
  rejectInviteBtn = el("button", "act", "拒绝");
  rejectInviteBtn.style.display = "none";
  rejectInviteBtn.title = "拒绝待答邀请（不确认，随本次输入一起提交理由）";
  rejectInviteBtn.onclick = () => doSend({ invitation: "reject" });
  sendBtn = el("button", "act", "发送");
  sendBtn.onclick = () => doSend();
  upgradeBtn = el("button", "act", "升级");
  upgradeBtn.style.display = "none";
  upgradeBtn.title = "有待处理等级时可用：加点会并入下一次发送";
  upgradeBtn.onclick = openUpgradeDialog;
  bar.append(stopBtn, continueBtn, acceptInviteBtn, rejectInviteBtn, sendBtn, upgradeBtn);
  inputArea.appendChild(bar);
  phaseHint = el("div", "muted");

  // 动作面板（折叠）：挂在主区与输入区之间，不改变既有布局
  const actionsDom = actionsView.mount();

  // 底部状态栏（statusbar.json 的 bottom 部件；模板为空时整区隐藏）
  bottomStatusView = createStatusPanel({
    el,
    getState: S,
    mode: statusMode,
    zone: "bottom",
    getTemplate: () => statusTemplate,
  });
  bottomStatusView.render();

  root.append(
    topbar,
    main,
    actionsDom,
    skillDialogueView.mount(),
    bottomStatusView.root,
    inputArea,
    phaseHint,
  );
  return root;
}
