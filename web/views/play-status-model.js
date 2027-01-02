/**
 * 游玩页状态派生纯逻辑：顶部状态横幅、主控死亡出口态与流区空态判定。
 *
 * 横幅按严格优先级从会话快照派生（连接态 → 流式在途 → 中断 / 突发事件 /
 * 主控阵亡（停机 / 旁观） / 非玩家回合 → 待答邀请），命中即返回，优先级最高的那条胜出；
 * 已连接且就绪（含空会话）返回 null，由编排层据此隐藏横幅。
 * 空态判定消费 runId / history.turns / 流式槽：流式在途一律不算空态。
 *
 * 零 DOM 零网络，node:test 可直接 import。
 */

/** 已断开的连接态。 */
const CONNECTION_CLOSED = "closed";
/** 连接建立中的连接态。 */
const CONNECTION_CONNECTING = "connecting";
/** 玩家输入位的流水线相位。 */
const PHASE_AWAIT_PLAYER = "await_player";
/** 持续状态计时器/周期结算过渡相位。 */
const PHASE_AWAIT_STATUS = "await_status";
/** 本地玩家独占界面事件相位。 */
const PHASE_AWAIT_UI_EVENT_PLAYER = "await_ui_event_player";
/** NPC/远端角色独占界面事件相位。 */
const PHASE_AWAIT_UI_EVENT_NPC = "await_ui_event_npc";
/** 全员无可用角色且主控已死亡的流水线终态相位。 */
const PHASE_PLAYER_DEAD = "player_dead";

/** 待答唤醒请求的提示文案。 */
const INVITATION_WAKE_TEXT = "有待应答的唤醒请求，请在下方面板选择接受或拒绝";
/** 待答联系邀请的基础提示文案。 */
const INVITATION_CONTACT_TEXT = "收到远程邀请，请在下方面板选择接受或拒绝";

/**
 * 待答邀请的提示文案：唤醒请求用统一提示；联系邀请在基础提示后补邀请人与工具。
 * @param {{kind?: string, inviter?: string, tool?: string}|null|undefined} pending 待答邀请
 * @returns {string} 提示文案
 */
export function buildInviteNotice(pending) {
  if (pending?.kind === "wake") return INVITATION_WAKE_TEXT;
  const parts = [];
  if (typeof pending?.inviter === "string" && pending.inviter !== "") parts.push(`邀请人 ${pending.inviter}`);
  if (typeof pending?.tool === "string" && pending.tool !== "") parts.push(`工具「${pending.tool}」`);
  if (parts.length === 0) return INVITATION_CONTACT_TEXT;
  return `${INVITATION_CONTACT_TEXT}（${parts.join(" · ")}）`;
}

/**
 * 顶部状态横幅：按严格优先级派生，就绪/空会话返回 null（横幅隐藏）。
 * @param {object|null|undefined} state 会话 store 快照
 * @returns {{kind: string, tone: string, message: string}|null} 横幅模型
 */
export function derivePlayBanner(state) {
  if (state?.connection === CONNECTION_CLOSED) {
    return { kind: "disconnected", tone: "error", message: "连接已断开，正在尝试自动重连…" };
  }
  if (state?.connection === CONNECTION_CONNECTING) {
    return { kind: "connecting", tone: "warning", message: "正在连接服务端…" };
  }
  if (state?.runId === null || state?.runId === undefined) return null;

  const streaming = state.streaming;
  if (streaming !== null && streaming !== undefined) {
    const title = typeof streaming.title === "string" ? streaming.title : "";
    return {
      kind: "streaming",
      tone: "info",
      message: title !== "" ? `正在生成：${title}` : "正在生成回复…",
    };
  }

  const uiBusy = state.uiEventBusy;
  if (uiBusy !== null && uiBusy !== undefined && typeof uiBusy === "object" && uiBusy.active !== false) {
    const actorName =
      typeof uiBusy.name === "string" && uiBusy.name.trim() !== ""
        ? uiBusy.name.trim()
        : typeof uiBusy.cid === "string" && uiBusy.cid.trim() !== ""
          ? uiBusy.cid.trim()
          : "角色";
    const eventTitle =
      typeof uiBusy.title === "string" && uiBusy.title.trim() !== ""
        ? uiBusy.title.trim()
        : typeof uiBusy.event === "string" && uiBusy.event.trim() !== ""
          ? uiBusy.event.trim()
          : "界面事件";
    const details = [];
    if (typeof uiBusy.round === "number" && Number.isFinite(uiBusy.round) && uiBusy.round > 0) {
      const maxPart =
        typeof uiBusy.maxRounds === "number" && Number.isFinite(uiBusy.maxRounds) && uiBusy.maxRounds > 0
          ? `/${uiBusy.maxRounds}`
          : "";
      details.push(`第 ${uiBusy.round}${maxPart} 轮`);
    }
    if (uiBusy.phase === "generating") details.push("生成候选中");
    else if (uiBusy.phase === "deciding") details.push("决策中");
    const suffix = details.length > 0 ? `（${details.join(" · ")}）` : "";
    return {
      kind: "ui_event_busy",
      tone: "info",
      message: `${actorName} 正在处理 ${eventTitle}${suffix}…`,
    };
  }

  const pipeline = state.pipeline ?? {};
  if (pipeline.interrupted === true) {
    return { kind: "interrupted", tone: "warning", message: "当前步已停止：可编辑补全或回滚后继续" };
  }
  if (pipeline.pending_incident === true) {
    return { kind: "incident", tone: "warning", message: "突发事件判定中，请点击「继续」结算" };
  }
  if (pipeline.phase === PHASE_PLAYER_DEAD) {
    return {
      kind: "player_dead",
      tone: "error",
      message: "主控角色已阵亡，世界推进已停止：可回溯到死亡前，或返回会话列表结束本局",
    };
  }
  if (pipeline.playerAlive === false) {
    return {
      kind: "player_dead_spectate",
      tone: "warning",
      message: "主控角色已阵亡（旁观模式）：可点击「继续」旁观世界推进、回溯到死亡前或结束本局",
    };
  }
  if (pipeline.phase === PHASE_AWAIT_STATUS) {
    return { kind: "await_status", tone: "info", message: "正在结算持续状态…" };
  }
  if (pipeline.phase === PHASE_AWAIT_UI_EVENT_PLAYER) {
    return { kind: "await_ui_event_player", tone: "warning", message: "请先完成当前独占界面事件" };
  }
  if (pipeline.phase === PHASE_AWAIT_UI_EVENT_NPC) {
    return { kind: "await_ui_event_npc", tone: "info", message: "等待角色处理界面事件…" };
  }
  if (typeof pipeline.phase === "string" && pipeline.phase !== PHASE_AWAIT_PLAYER) {
    return { kind: "pending", tone: "info", message: "世界推进暂停中，可点击「继续」或回滚" };
  }
  if (pipeline.pendingInvitation !== null && pipeline.pendingInvitation !== undefined) {
    return {
      kind: "invitation",
      tone: "info",
      message: buildInviteNotice(pipeline.pendingInvitation),
    };
  }
  return null;
}

/**
 * 主控死亡出口状态：供游玩页与单测统一消费，区分停机终态与旁观模式。
 * @param {object|null|undefined} state 会话 store 快照
 * @returns {{dead: boolean, halted: boolean, canSpectate: boolean, rollbackSeq: number|null}}
 */
export function derivePlayerDeathState(state) {
  const pipeline = state?.pipeline ?? null;
  const dead =
    state?.runId !== null &&
    state?.runId !== undefined &&
    (pipeline?.phase === PHASE_PLAYER_DEAD || pipeline?.playerAlive === false);
  const halted = pipeline?.phase === PHASE_PLAYER_DEAD;
  const canSpectate = dead && !halted;
  const seq = pipeline?.seq;
  const rollbackSeq = typeof seq === "number" && Number.isFinite(seq) && seq > 1 ? seq - 1 : null;
  return { dead, halted, canSpectate, rollbackSeq };
}

/**
 * 流区空态判定：无会话、无历史或历史零轮（且无流式在途）即为空。
 * @param {object|null|undefined} state 会话 store 快照
 * @returns {boolean} 是否展示空态
 */
export function isPlayEmpty(state) {
  if (state?.streaming !== null && state?.streaming !== undefined) return false;
  if (state?.runId === null || state?.runId === undefined) return true;
  const history = state?.history;
  if (history === null || history === undefined || typeof history !== "object") return true;
  const turns = history.turns;
  return !Array.isArray(turns) || turns.length === 0;
}
