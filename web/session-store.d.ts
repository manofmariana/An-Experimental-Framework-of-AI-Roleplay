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

/** 角色候选（CID + 展示名）。 */
export interface ActorCandidateState {
  cid: string;
  name: string;
}

/** 联系工具（工具名 + 后端归一化后的可联系对象）。 */
export interface ActorContactToolState {
  name: string;
  methods: string[];
  targets: ActorCandidateState[];
}

/** 玩家频道视图：canLeave 与 active 同判据（持有频道才可挂断）。 */
export interface ActorChannelViewState {
  active: boolean;
  channel: number | null;
  role: string | null;
  methods: string[];
  canLeave: boolean;
}

/** 联系视图：可用性 + 工具面 + 本方 public 扩员候选。 */
export interface ActorContactViewState {
  available: boolean;
  tools: ActorContactToolState[];
  reachableCids: ActorCandidateState[];
  publicCandidates: ActorCandidateState[];
}

/** 确认视图：待答邀请 + 本方 public 扩员候选（不比时钟）。 */
export interface ActorConfirmViewState {
  pending: PendingInvitationState | null;
  publicCandidates: ActorCandidateState[];
}

/** 唤醒视图：合法唤醒目标。 */
export interface ActorWakeViewState {
  candidates: ActorCandidateState[];
}

/** 动作视图：本步是否已用动作 + 可见动作定义 + 目标候选（全部角色）。 */
export interface ActorActionsViewState {
  used: boolean;
  available: unknown[];
  targetCandidates: Array<ActorCandidateState & { isPlayer: boolean }>;
  selectorCandidates?: Record<string, Record<string, Array<{ key: string; label: string }>>>;
}

/** 加点面板的一行（按配置目标逐项求值）。 */
export interface ActorAttributeViewState {
  target: string;
  label: string;
  path: string;
  value: number | null;
  detail: string | null;
  mode: unknown;
  modeText: string;
  enabled: boolean;
  lockedReason?: string;
}

/** 升级视图：加点面板的数据面。 */
export interface ActorUpgradeViewState {
  enabled: boolean;
  canUpgrade: boolean;
  pendingLevels: number;
  bonus: number;
  level: { current: number; upgraded: number };
  attributes: ActorAttributeViewState[];
}

/** 玩家角色的统一注入投影（频道/联系/确认/唤醒/动作/升级）。 */
export interface ActorViewState {
  cid: string;
  channel: ActorChannelViewState;
  contact: ActorContactViewState;
  confirm: ActorConfirmViewState;
  wake: ActorWakeViewState;
  actions: ActorActionsViewState;
  upgrade: ActorUpgradeViewState;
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
  /** 玩家角色注入投影；null = 无玩家角色/尚未收到（transition 无变化时沿用上次） */
  actorView: ActorViewState | null;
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
