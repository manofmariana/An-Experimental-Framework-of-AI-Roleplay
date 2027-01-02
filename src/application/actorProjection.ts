/**
 * 统一角色注入投影（玩家与 NPC 单源参考面，纯逻辑零 IO）。
 *
 * 任意角色（isPlayer 真假同规）以同一套判定产出一份结构化视图：能力门控、
 * 频道状态、联系方式工具与可达对象、待答邀请与扩员候选、唤醒候选、可见动作与目标候选、
 * 升级加点面板。能力视图（逐通道 allowed + 缺失能力）与频道/联系/唤醒/升级分区联动：
 * 门控关闭的通道对应分区直接收敛（不可挂断、不可发起联系、唤醒候选为空、不可加点）。
 * NPC 注入侧（角色读者投影的对应内容源）、玩家下行（一致快照 /
 * 增量 Transition 的 actorView）与 HTTP 只读视图（/api/session/state 等），
 * /api/actions 的玩家作用域）都从这里取数，判定口径只维护这一份。
 *
 * 只读真相（Store 只读门面 + 档内 sys 解析结果），不写任何状态、不做 IO。
 */
import type { PendingInvitationView } from "../scheduler/derive.js";
import { sameLocation } from "../scheduler/simulator.js";
import {
  actorAbilitiesViewOf,
  readActionScope,
  resolveActionSelectorCandidates,
} from "../truth/actionCatalog.js";
import type { ActionDefinition } from "../truth/actionsStore.js";
import type { CharacterState } from "../truth/charactersStore.js";
import { normalizeCid } from "../truth/identity.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type { InvitationMode } from "../types.js";
import type { ActorAbilitiesView } from "../vars/abilities.js";
import { TOOL_METHODS, type ChannelRole, type ToolMethod } from "../vars/systemChar.js";
import { isActorActionBlockedByStatus } from "../vars/statusEffects.js";
import { eligibleGuestCids } from "./scheduleEffects.js";

// ---------------------------------------------------------------------------
// 视图类型
// ---------------------------------------------------------------------------

/** 角色候选（CID + 展示名）。 */
export interface ActorCandidate {
  cid: string;
  name: string;
}

/** 一个联系方式工具的可选项：工具名、可用方法、可联系对象（归一化去重、仅现存角色、按 CID 排序）。 */
export interface ContactToolOption {
  name: string;
  methods: ToolMethod[];
  targets: ActorCandidate[];
}

/** 频道状态视图：active 与 canLeave 同判据（持有频道才可挂断）。 */
export interface ActorChannelView {
  active: boolean;
  channel: number | null;
  role: ChannelRole | null;
  methods: ToolMethod[];
  canLeave: boolean;
}

/** 联系视图：可用性（无频道且无待答邀请）、工具与候选面。 */
export interface ActorContactView {
  /** 自身持频道或已有待答邀请 = 不可发起联系（候选面随之清空） */
  available: boolean;
  tools: ContactToolOption[];
  /** 可联系对象：无频道且处于后台（timer 为 null 或尚未到期），排除自己 */
  reachableCids: ActorCandidate[];
  /** 本方 public 扩员候选：同组同地同时钟且无频道，排除自己（group=0 恒空） */
  publicCandidates: ActorCandidate[];
}

/**
 * 待答邀请视图（下行形状，不含 contactSeq/preWakeTimer/publicCids 等内部字段）：
 * contact 带扩员模式，wake 不带。
 */
export type ActorPendingInvitation =
  | { kind: "contact"; inviter: string; tool: string; target: string; mode: InvitationMode }
  | { kind: "wake"; inviter: string; tool: string; target: string };

/** 待答邀请的投影输入（结构上兼容调度派生的待答邀请视图）。 */
export interface PendingInvitation {
  /** contact = 联系邀请；wake = 同地唤醒（缺省 = contact） */
  kind?: "contact" | "wake";
  inviter: string;
  tool: string;
  /** 受邀者 CID（缺省 = 投影主体） */
  target?: string;
  /** contact：邀请者侧扩员模式（缺省 private） */
  mode?: InvitationMode;
}

/** 确认视图：待答邀请 + 本方 public 扩员候选。 */
export interface ActorConfirmView {
  pending: ActorPendingInvitation | null;
  /** 本方 public 扩员候选：同组同地且无频道，排除自己，不比 timer（group=0 恒空） */
  publicCandidates: ActorCandidate[];
}

/** 唤醒视图：合法唤醒目标（同地、后台、无频道、不在自己当前组）。 */
export interface ActorWakeView {
  candidates: ActorCandidate[];
}

/** 动作目标候选（CID + 展示名 + 玩家/存活标志 + 可选次级/群体元数据）。 */
export interface ActorActionTargetCandidate extends ActorCandidate {
  isPlayer: boolean;
  alive: boolean;
  unitTier?: "primary" | "secondary";
  unitCount?: number;
  swarmMultiplier?: number;
}

/** 动作视图：本步是否已用动作 + 可见动作定义 + 目标候选（全部角色）。 */
export interface ActorActionsView {
  used: boolean;
  available: ActionDefinition[];
  targetCandidates: ActorActionTargetCandidate[];
  /** 数据条目选择器候选：动作名 → 选择器名 → [{ key, label }]（玩家与 NPC 同源）。 */
  selectorCandidates: Record<string, Record<string, Array<{ key: string; label: string }>>>;
}

/** 统一角色注入投影（一个角色的一份完整参考面）。 */
export interface ActorInjectionProjection {
  cid: string;
  alive: boolean;
  actionBlocked: boolean;
  /** 能力视图（全通道门控；与写侧硬校验/注入侧提示同一份判定）。 */
  abilities: ActorAbilitiesView;
  channel: ActorChannelView;
  contact: ActorContactView;
  confirm: ActorConfirmView;
  wake: ActorWakeView;
  actions: ActorActionsView;
}

// ---------------------------------------------------------------------------
// 角色候选
// ---------------------------------------------------------------------------

/** 候选归一化：去不存在或已死亡 CID、去重、按 CID 字典序，附展示名。 */
function actorCandidates(truth: TruthStores, cids: Iterable<string>): ActorCandidate[] {
  const all = truth.characters.all();
  const picked = new Set<string>();
  for (const cid of cids) {
    const state = all[cid];
    if (state !== undefined && state.alive !== false) picked.add(cid);
  }
  return [...picked].sort().map((cid) => ({ cid, name: all[cid]!.name }));
}

/** 工具方法收敛为封闭枚举（非法值丢弃，A/V 固定顺序）。 */
function toolMethodsOf(methods: readonly string[]): ToolMethod[] {
  return TOOL_METHODS.filter((method) => methods.includes(method));
}

/** 工具可联系对象：归一化 CID、去自己、去重、仅现存角色、按 CID 排序。 */
function toolTargetsOf(truth: TruthStores, selfCid: string, list: readonly string[]): ActorCandidate[] {
  return actorCandidates(
    truth,
    list.map((raw) => normalizeCid(raw)).filter((cid) => cid !== selfCid),
  );
}

// ---------------------------------------------------------------------------
// 各分区
// ---------------------------------------------------------------------------

/** 频道视图：active = 持频道；canLeave = 存活且未被封锁且持频道且挂断通道开放。 */
function channelViewOf(
  state: CharacterState,
  abilities: ActorAbilitiesView,
  actionBlocked: boolean,
): ActorChannelView {
  return {
    active: state.channel !== null,
    channel: state.channel,
    role: state.channel_role,
    methods: toolMethodsOf(state.channel_methods),
    canLeave:
      state.alive !== false &&
      !actionBlocked &&
      state.channel !== null &&
      abilities.channels.leave.allowed,
  };
}

/** 可联系对象：排除自己、存活、无频道、处于后台（无计时器或尚未到期）。 */
function reachableCandidatesOf(truth: TruthStores, cid: string, available: boolean): ActorCandidate[] {
  if (!available) return [];
  const all = truth.characters.all();
  const clock = truth.world.clock;
  return actorCandidates(
    truth,
    Object.keys(all).filter((other) => {
      if (other === cid) return false;
      const state = all[other]!;
      return state.alive !== false && state.channel === null && (state.timer === null || state.timer > clock);
    }),
  );
}

/** 联系视图：自身死亡、持频道、已有待答邀请或联系通道禁用 = 整体不可用。 */
function contactViewOf(
  truth: TruthStores,
  cid: string,
  state: CharacterState,
  pending: ActorPendingInvitation | null,
  abilities: ActorAbilitiesView,
  actionBlocked: boolean,
): ActorContactView {
  const alive = state.alive !== false;
  const available =
    alive &&
    !actionBlocked &&
    state.channel === null &&
    pending === null &&
    abilities.channels.contact.allowed;
  return {
    available,
    tools: state.tools
      .filter((tool) => tool.name.trim() !== "")
      .map((tool) => ({
        name: tool.name,
        methods: toolMethodsOf(tool.methods),
        targets: alive ? toolTargetsOf(truth, cid, tool.list) : [],
      })),
    reachableCids: reachableCandidatesOf(truth, cid, available),
    publicCandidates: alive
      ? actorCandidates(
          truth,
          eligibleGuestCids(truth, state.group, state.location, state.timer, [cid]),
        )
      : [],
  };
}

/** 待答邀请视图：只保留下行需要的字段（内部字段不下发）。 */
function pendingOf(invitation: PendingInvitation | null, cid: string): ActorPendingInvitation | null {
  if (invitation === null) return null;
  const target = invitation.target ?? cid;
  if ((invitation.kind ?? "contact") === "wake") {
    return { kind: "wake", inviter: invitation.inviter, tool: invitation.tool, target };
  }
  return {
    kind: "contact",
    inviter: invitation.inviter,
    tool: invitation.tool,
    target,
    mode: invitation.mode ?? "private",
  };
}

/** 确认视图：待答邀请 + 本方扩员候选（扩员候选不比时钟，实际选取在结算时另行校验）。 */
function confirmViewOf(
  truth: TruthStores,
  cid: string,
  state: CharacterState,
  pending: ActorPendingInvitation | null,
): ActorConfirmView {
  return {
    pending,
    publicCandidates:
      state.alive !== false
        ? actorCandidates(
            truth,
            eligibleGuestCids(truth, state.group, state.location, null, [cid], false),
          )
        : [],
  };
}

/** 唤醒候选：存活、同地、后台、无频道、不在自己当前组（group=0 单人组与他人各成独立组）。 */
function wakeCandidatesOf(truth: TruthStores, cid: string, self: CharacterState): ActorCandidate[] {
  const all = truth.characters.all();
  const clock = truth.world.clock;
  return actorCandidates(
    truth,
    Object.keys(all).filter((other) => {
      if (other === cid) return false;
      const state = all[other]!;
      return (
        state.alive !== false &&
        sameLocation(state.location, self.location) &&
        state.channel === null &&
        (state.timer === null || state.timer > clock) &&
        (self.group === 0 || state.group !== self.group)
      );
    }),
  );
}

/** 动作视图：本步动作计次 + 玩家作用域可见定义（死亡时为空）+ 目标候选（全部角色，含 alive 标记）。 */
function actionsViewOf(
  truth: TruthStores,
  parsed: ParsedSys,
  cid: string,
  state: CharacterState,
  actionBlocked: boolean,
): ActorActionsView {
  const all = truth.characters.all();
  const visible = state.alive !== false && !actionBlocked ? readActionScope(truth, cid, parsed) : null;
  const selectorCandidates: Record<string, Record<string, Array<{ key: string; label: string }>>> = {};
  if (visible !== null) {
    for (const definition of visible.raw) {
      if ((definition.selectors ?? []).length === 0) continue;
      const compiled = visible.definitions.get(definition.name);
      if (compiled === undefined) continue;
      const resolved = resolveActionSelectorCandidates(truth, parsed, cid, compiled);
      const perSelector: Record<string, Array<{ key: string; label: string }>> = {};
      for (const selector of definition.selectors ?? []) {
        perSelector[selector.name] = (resolved[selector.name] ?? []).map((candidate) => ({
          key: candidate.key,
          label: candidate.label,
        }));
      }
      selectorCandidates[definition.name] = perSelector;
    }
  }
  return {
    used: state.action_used === true,
    available:
      visible !== null ? [...visible.raw] : [],
    targetCandidates: Object.keys(all)
      .sort()
      .map((other): ActorActionTargetCandidate => {
        const target = all[other]!;
        const isSecondary = target.unit_tier === "secondary";
        return {
          cid: other,
          name: target.name,
          isPlayer: target.isPlayer === true,
          alive: target.alive !== false,
          ...(isSecondary ? { unitTier: "secondary" as const } : {}),
          ...(isSecondary && typeof target.unit_count === "number" && Number.isFinite(target.unit_count)
            ? { unitCount: target.unit_count }
            : {}),
          ...(isSecondary &&
          typeof target.swarm_multiplier === "number" &&
          Number.isFinite(target.swarm_multiplier)
            ? { swarmMultiplier: target.swarm_multiplier }
            : {}),
        };
      }),
    selectorCandidates,
  };
}

// ---------------------------------------------------------------------------
// 出口
// ---------------------------------------------------------------------------

/**
 * 任意角色的统一注入投影（零 IO）。
 * invitation = 该读者的待答邀请（应答步激活/玩家下行）；缺省 = 无待答邀请。
 */
export function buildActorInjectionProjection(
  truth: TruthStores,
  parsed: ParsedSys,
  cid: string,
  invitation: PendingInvitation | null = null,
): ActorInjectionProjection {
  const state = truth.characters.get(cid);
  const alive = state.alive !== false;
  const actionBlocked = isActorActionBlockedByStatus(truth.characters.tree(cid), truth.world.world);
  const isSecondary = state.unit_tier === "secondary";
  const pending = pendingOf(invitation, cid);
  const abilities = actorAbilitiesViewOf(truth, cid, parsed);
  return {
    cid,
    alive,
    actionBlocked,
    abilities,
    channel: isSecondary
      ? { active: false, channel: null, role: null, methods: [], canLeave: false }
      : channelViewOf(state, abilities, actionBlocked),
    contact: isSecondary
      ? { available: false, tools: [], reachableCids: [], publicCandidates: [] }
      : contactViewOf(truth, cid, state, pending, abilities, actionBlocked),
    confirm: confirmViewOf(truth, cid, state, pending),
    wake: {
      candidates:
        !isSecondary && alive && !actionBlocked && abilities.channels.wake.allowed
          ? wakeCandidatesOf(truth, cid, state)
          : [],
    },
    actions: actionsViewOf(truth, parsed, cid, state, actionBlocked),
  };
}

/**
 * 玩家角色的统一注入投影：isPlayer 末端定位（优先存活玩家，全死仍按 CID 字典序最小返回其投影），
 * 无玩家角色 = null（不回落缺省 CID）。
 */
export function buildPlayerActorProjection(
  truth: TruthStores,
  parsed: ParsedSys,
  invitation: PendingInvitation | null = null,
): ActorInjectionProjection | null {
  const all = truth.characters.all();
  const playerCids = Object.keys(all)
    .sort()
    .filter((other) => all[other]?.isPlayer === true);
  const cid = playerCids.find((other) => all[other]?.alive !== false) ?? playerCids[0];
  if (cid === undefined) return null;
  return buildActorInjectionProjection(truth, parsed, cid, invitation);
}

/** 待答邀请 → 下行视图（供不建完整投影的调用方直接复用形状）。 */
export function pendingInvitationViewOf(
  invitation: PendingInvitationView | null,
  cid: string,
): ActorPendingInvitation | null {
  return pendingOf(invitation, cid);
}
