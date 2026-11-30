/**
 * web/session-store.js 的类型声明（供 TS 测试 import；权威运行时行为见 session-store.js）。
 * state 形状终稿见 session-store.js 头注。
 */
export interface PendingInvitationState {
  kind: "contact" | "wake";
  inviter: string;
  tool: string;
  target: string;
  /** contact 扩员模式（缺省 private；wake 不带） */
  mode?: "private" | "public";
}

export interface PipelineViewState {
  seq: number;
  phase: string;
  interrupted: boolean;
  kind: string | null;
  /** 突发命中评估挂起中：phase 是盲的（await_player 可能是假相位），输入须屏蔽、引导继续结算。 */
  pending_incident: boolean;
  /** 待答邀请（仅玩家为应答目标时非空；contact 带 mode，wake 不带）。 */
  pendingInvitation: PendingInvitationState | null;
}

export interface StreamingSlot {
  activationId: string;
  agent: string;
  turn: number;
  title: string;
}

/** 人类用户状态投影（服务端 statusbarProjection 的投影结果）。 */
export interface StatusProjectionState {
  /** isPlayer 角色 CID；null = 无玩家角色（拟真不可用） */
  playerCid: string | null;
  /** 拟真模式下不可见的末端绝对路径（排序去重；全知恒空） */
  denied: string[];
}

export interface SessionState {
  runId: string | null;
  revision: number;
  connection: string;
  world: unknown;
  characters: Record<string, unknown>;
  events: Array<{ seq: number } & Record<string, unknown>>;
  history: unknown;
  pipeline: PipelineViewState;
  /** 人类用户状态投影；null = 尚未收到（transition 无变化时沿用上次） */
  status: StatusProjectionState | null;
  streaming: StreamingSlot | null;
  needsResync: boolean;
}

export interface DispatchMeta {
  type: string;
  /** 仅 snapshot 换 run 时 true（transient reset 信号） */
  runIdChanged?: boolean;
  /** transition 的 changed 域（订阅者按需重渲） */
  changed?: Record<string, unknown>;
}

export const CONNECTION: { CONNECTING: string; OPEN: string; CLOSED: string };

/** busy 推导：streaming 槽非空 || pipeline.phase !== "await_player" || pending_incident（输入权限唯一数据源）。 */
export function selectBusy(state: SessionState): boolean;

export function createSessionStore(): {
  getState(): SessionState;
  dispatch(msg: unknown): void;
  subscribe(fn: (state: SessionState, meta: DispatchMeta) => void): () => void;
};
