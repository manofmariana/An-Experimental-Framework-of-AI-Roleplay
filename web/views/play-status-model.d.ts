/**
 * web/views/play-status-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 play-status-model.js）。
 */

/** 横幅种类（按派生优先级从高到低）。 */
export type PlayBannerKind =
  | "disconnected"
  | "connecting"
  | "streaming"
  | "ui_event_busy"
  | "interrupted"
  | "incident"
  | "player_dead"
  | "player_dead_spectate"
  | "await_status"
  | "await_ui_event_player"
  | "await_ui_event_npc"
  | "pending"
  | "invitation";

/** 横幅色调（与 of-banner 的 tone 取值一致）。 */
export type PlayBannerTone = "info" | "warning" | "error";

/** 顶部状态横幅模型。 */
export interface PlayBanner {
  kind: PlayBannerKind;
  tone: PlayBannerTone;
  message: string;
  /** 补充说明（缺省省略，由调用方按需展示） */
  detail?: string;
}

/** 主控死亡出口态模型。 */
export interface PlayerDeathState {
  dead: boolean;
  halted: boolean;
  canSpectate: boolean;
  rollbackSeq: number | null;
}

/** 待答邀请的最小形状（contact 带 inviter/tool，wake 只有固定提示）。 */
export interface PendingInvitationLike {
  kind?: "contact" | "wake" | string;
  inviter?: string;
  tool?: string;
  target?: string;
}

/** 待答邀请的提示文案。 */
export function buildInviteNotice(pending: PendingInvitationLike | null | undefined): string;

/** 顶部状态横幅：按严格优先级派生，就绪/空会话返回 null。 */
export function derivePlayBanner(state: any): PlayBanner | null;

/** 主控死亡出口状态：区分停机终态与旁观模式，并提供上一步回溯目标 seq。 */
export function derivePlayerDeathState(state: any): PlayerDeathState;

/** 流区空态判定：无会话、无历史或历史零轮（且无流式在途）即为空。 */
export function isPlayEmpty(state: any): boolean;
