/**
 * 调度派生（纯逻辑）：从最小调度快照派生下一命令。
 *
 * 组合复用 simulator 基础算法（nextDue/orderGroups/initiativeBatches），不复制实现。
 * 不读 Store / archive / LLM，无任何 IO——表驱动单测只喂内存快照字面量。
 * 待答邀请从各角色的 pendingInvitation 持久化状态直接选出，无内存投影缓存。
 */
import { initiativeBatches, nextDue, nextStatusDue, orderGroups, sameLocation, type GroupableLocation } from "./simulator.js";
import type { InvitationMode } from "../types.js";

/** 无先攻值角色的触发批哨兵（任何真实投掷都取不到：批内无他人 → 批完成判定真空成立 → 立即 GM）。 */
export const NO_INITIATIVE_BATCH = -Number.MAX_SAFE_INTEGER;

/** 角色根落盘的待答邀请快照字段（纯数据接口）。 */
export interface StoredPendingInvitation {
  readonly kind: "contact" | "wake";
  readonly contact_seq: number;
  readonly inviter: string;
  readonly tool: string;
  readonly mode: InvitationMode | null;
  readonly public_cids: readonly string[];
  readonly pre_wake_timer: number | null;
  readonly armed: boolean;
}

/**
 * 调度视图中的角色（SimChar + acted 行动位 + 待答邀请）。
 * timer 即存储原值：null = 无计时器（含未结算离开者），调度永不弹出。
 */
export interface SchedulerCharacter {
  timer: number | null;
  group: number;
  location: GroupableLocation;
  isPlayer: boolean;
  initiative: { value: number | null; group: number | null } | null;
  channel: number | null;
  acted: boolean;
  pendingInvitation?: StoredPendingInvitation | null;
  /** 存活状态（缺省视为 true；仅 false 判定死亡） */
  alive?: boolean;
  /** 是否被持续状态封锁主动行动（缺省 false） */
  actionBlocked?: boolean;
  /** 下一次定长分钟状态事件时刻（null/undefined = 无） */
  nextStatusEventAt?: number | null;
}

/** 待答邀请视图（应答步激活上下文：incoming_contact/incoming_wake 注入 + 拒绝还原依据）。 */
export interface PendingInvitationView {
  /** contact = 联系邀请；wake = 同地唤醒 */
  kind: "contact" | "wake";
  /** 登记步 seq（contact/wake 步；应答落账/编辑重放的稳定锚） */
  contactSeq: number;
  inviter: string;
  /** 邀请者使用的工具名（非数字频道；wake 无工具 = 空串） */
  tool: string;
  /** 当前应应答的受邀者（contact 按先攻降序、同值 CID 升序选出；wake 单目标） */
  target: string;
  /** wake：唤醒前 timer（拒绝还原；contact 不用） */
  preWakeTimer?: number | null;
  /** contact：邀请者侧扩员模式（缺省 private；wake 不带） */
  mode?: InvitationMode;
  /** contact：邀请者侧 public 白名单（缺省 = 全部合格成员；private 时忽略） */
  publicCids?: string[];
}

/** 旅途接近相遇事件快照（纯数据接口，由 application 层探测后填入）。 */
export interface PendingEncounter {
  readonly time: number;
  readonly mapId: string;
  readonly cids: string[];
  readonly locationName: string;
}

/** 立即执行的界面事件快照（纯数据接口，由 application 层筛选后填入）。 */
export interface PendingImmediateUiEvent {
  readonly id: string;
  readonly event: string;
  readonly targetCid: string;
}

/**
 * 最小调度快照（deriveNext 的输入面，不多不少）：
 * 角色调度变量 + 时钟 + 周期计数/GM 触发变量 + 末步 kind/narrativity + 邀请 pending 视图。
 * 末步 adjudication 包缺失（interrupted 的 gm 步）时 lastGmNarrativity = null（≠ skip → 正文分支）。
 */
export interface SchedulerSnapshot {
  chars: Record<string, SchedulerCharacter>;
  clock: number;
  cycleCount: number;
  gmIntervalCycles: number;
  gmTrigger: boolean;
  gmTriggerBatch: number | null;
  lastStepKind: string | null;
  lastGmNarrativity: string | null;
  pendingInvitation: PendingInvitationView | null;
  /** 当前时间窗内最早的同图旅途接近相遇事件（null/undefined = 无） */
  nextEncounter?: PendingEncounter | null;
  /** 当前待立即执行的界面事件（null/undefined = 无） */
  pendingImmediateUiEvent?: PendingImmediateUiEvent | null;
}

/**
 * 轮首步的调度落账语义数据（不生成 VarChange、不知持久化路径——
 * application/CommitPlan 层负责把 setup 转成常规变更记录）：
 * due = 时钟跳转目标（连续轮/无跳转 = undefined）；actedClears = 维护性清零 CID；
 * cycleIncrement = 周期完成 X+1；foreground = 本步弹出前台的组成员（轮首在场位置位）。
 */
export interface ScheduleSetup {
  due?: number;
  actedClears: string[];
  cycleIncrement: boolean;
  /** 弹出前台的组成员（本步无弹出 = 空表；正文/死锁分支恒空） */
  foreground: string[];
}

/** 下一命令（判别联合：每个分支携带执行所需的全部字段，调用方无非空断言）。 */
export type NextCommand =
  | { type: "player"; reason: "turn" | "deadlock"; setup: ScheduleSetup; invitation?: PendingInvitationView }
  | { type: "player_dead"; setup: ScheduleSetup }
  | { type: "character"; cid: string; setup: ScheduleSetup; invitation?: PendingInvitationView }
  | { type: "gm"; setup: ScheduleSetup }
  | { type: "prose"; setup: ScheduleSetup }
  | { type: "status_tick"; due: number; setup: ScheduleSetup }
  | {
      type: "encounter_tick";
      due: number;
      mapId: string;
      cids: string[];
      locationName: string;
      setup: ScheduleSetup;
    }
  | {
      type: "ui_event";
      cid: string;
      pendingId: string;
      event: string;
      isPlayer: boolean;
      setup: ScheduleSetup;
    };

export type DerivedPhase =
  | "await_player"
  | "await_character"
  | "await_gm"
  | "await_prose"
  | "await_status"
  | "await_ui_event_player"
  | "await_ui_event_npc"
  | "player_dead";

/** 命令 → 流水线 phase（pipeline.phase 落盘值的唯一来源；phase 是派生缓存非权威）。 */
export function phaseOf(cmd: NextCommand): DerivedPhase {
  switch (cmd.type) {
    case "player":
      return "await_player";
    case "player_dead":
      return "player_dead";
    case "character":
      return "await_character";
    case "gm":
      return "await_gm";
    case "prose":
      return "await_prose";
    case "status_tick":
      return "await_status";
    case "encounter_tick":
      return "await_status";
    case "ui_event":
      return cmd.isPlayer ? "await_ui_event_player" : "await_ui_event_npc";
  }
}

/**
 * 从立即界面事件候选中确定性选取首条（目标存在且存活）：
 * 玩家优先 → 先攻降序（null 视 -Infinity）→ targetCid 升序 → id 升序。
 */
export function selectImmediateUiEvent(
  events: readonly PendingImmediateUiEvent[],
  chars: Record<string, SchedulerCharacter>,
): PendingImmediateUiEvent | null {
  const candidates = events.filter((ev) => {
    const ch = chars[ev.targetCid];
    return ch !== undefined && ch.alive !== false;
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const ca = chars[a.targetCid]!;
    const cb = chars[b.targetCid]!;
    const pa = ca.isPlayer === true ? 0 : 1;
    const pb = cb.isPlayer === true ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ia = ca.initiative?.value ?? Number.NEGATIVE_INFINITY;
    const ib = cb.initiative?.value ?? Number.NEGATIVE_INFINITY;
    if (ia !== ib) return ib - ia;
    const byCid = a.targetCid.localeCompare(b.targetCid);
    if (byCid !== 0) return byCid;
    return a.id.localeCompare(b.id);
  });
  return candidates[0]!;
}

/** 前台组选择结果（两阶段快照构建用：先 selectFront 取 front，再交邀请投影求 pending）。 */
export interface FrontSelection {
  /** 弹出时刻（nextDue 最小非空 timer） */
  due: number;
  /** 有效时钟（max(clock, due)；timer=0 的应答/新入组成员 ≤ 当前时钟，时钟不倒退） */
  effClock: number;
  /** 前台组成员（同刻多组按 orderGroups 串行取首组；非零组扩到同组全部已成熟成员，CID 升序） */
  front: string[];
}

/**
 * 前台组选择：nextDue 弹出最近到期者 → 同刻多组按 orderGroups 串行（首组先跑，其余等待）
 * → 非零组前台 = 同组编号且 timer 已成熟（≤ effClock）的全体成员。全员无计时器 → null（死锁）。
 */
export function selectFront(chars: Record<string, SchedulerCharacter>, clock: number): FrontSelection | null {
  const nd = nextDue(chars);
  if (nd === null) return null;
  const effClock = Math.max(clock, nd.due);
  const firstUnit = orderGroups(chars, nd.cids)[0]!;
  const frontGroup = chars[firstUnit[0]!]!.group;
  const front =
    frontGroup !== 0
      ? Object.keys(chars)
          .filter((c) => {
            const ch = chars[c]!;
            const t = ch.timer;
            return (
              ch.alive !== false &&
              ch.actionBlocked !== true &&
              ch.group === frontGroup &&
              t !== null &&
              t <= effClock
            );
          })
          .sort()
      : firstUnit;
  return { due: nd.due, effClock, front };
}

/**
 * 从各角色落盘 pending_invitation 选出当前应应答的一条邀请视图（纯函数）：
 * 仅考虑 armed=true 的候选：
 * - contact：邀请者存在且在前台组、目标不是邀请者自身、邀请者独处（group=0）或目标不在邀请者当前组；
 * - wake：邀请者存在、目标不是邀请者自身、与邀请者同地、邀请者独处（group=0）或不在邀请者当前组、
 *   目标无频道，且唤醒前处于后台（pre_wake_timer === null 或 > clock）。
 * 排序：contact_seq 升序 → 目标先攻 value 降序（null 视 -Infinity）→ 目标 cid 升序，取首条。
 */
export function selectPendingInvitation(
  front: readonly string[],
  chars: Record<string, SchedulerCharacter>,
  clock: number = Number.POSITIVE_INFINITY,
): PendingInvitationView | null {
  interface Candidate {
    cid: string;
    inv: StoredPendingInvitation;
  }
  const candidates: Candidate[] = [];
  for (const [cid, state] of Object.entries(chars)) {
    if (state.alive === false) continue;
    const inv = state.pendingInvitation;
    if (inv === undefined || inv === null || !inv.armed) continue;
    if (cid === inv.inviter) continue;
    const inviter = chars[inv.inviter];
    if (inviter === undefined || inviter.alive === false) continue;
    if (inviter.group !== 0 && state.group === inviter.group) continue;
    if (inv.kind === "contact") {
      if (!front.includes(inv.inviter)) continue;
      candidates.push({ cid, inv });
      continue;
    }
    if (!sameLocation(state.location, inviter.location)) continue;
    if (state.channel !== null) continue;
    if (!(inv.pre_wake_timer === null || inv.pre_wake_timer > clock)) continue;
    candidates.push({ cid, inv });
  }
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      a.inv.contact_seq - b.inv.contact_seq ||
      (chars[b.cid]!.initiative?.value ?? Number.NEGATIVE_INFINITY) -
        (chars[a.cid]!.initiative?.value ?? Number.NEGATIVE_INFINITY) ||
      a.cid.localeCompare(b.cid),
  );
  const picked = candidates[0]!;
  if (picked.inv.kind === "wake") {
    return {
      kind: "wake",
      contactSeq: picked.inv.contact_seq,
      inviter: picked.inv.inviter,
      tool: "",
      target: picked.cid,
      preWakeTimer: picked.inv.pre_wake_timer,
    };
  }
  return {
    kind: "contact",
    contactSeq: picked.inv.contact_seq,
    inviter: picked.inv.inviter,
    tool: picked.inv.tool,
    target: picked.cid,
    mode: picked.inv.mode ?? "private",
    ...(picked.inv.public_cids.length > 0 ? { publicCids: [...picked.inv.public_cids] } : {}),
  };
}

/**
 * 调度派生（游标与 phase ← 角色变量 + 末步状态推断）：
 * 分支序 = 正文衔接 > 死锁防御 > 邀请应答 > GM 标记触发（批完成判定）> 行动顺序表 > 周期完成。
 */
export function deriveNext(snapshot: SchedulerSnapshot): NextCommand {
  const chars = snapshot.chars;

  // 1. GM 步刚闭合：narrativity≠skip → 正文（lastGmNarrativity=null 视为包缺失，此分支只作展示态）
  if (snapshot.lastStepKind === "gm" && snapshot.lastGmNarrativity !== "skip") {
    return { type: "prose", setup: { actedClears: [], cycleIncrement: false, foreground: [] } };
  }

  // 1.5 立即界面事件：目标存在且存活时优先打断常规调度（不推进时钟/周期）
  const imm = snapshot.pendingImmediateUiEvent ?? null;
  if (imm !== null) {
    const ch = chars[imm.targetCid];
    if (ch !== undefined && ch.alive !== false) {
      return {
        type: "ui_event",
        cid: imm.targetCid,
        pendingId: imm.id,
        event: imm.event,
        isPlayer: ch.isPlayer === true,
        setup: { actedClears: [], cycleIncrement: false, foreground: [] },
      };
    }
  }

  // 2. 状态时钟与行动调度：定长状态事件先于/等于当前时钟或早于最近行动者时触发 status_tick；
  //    否则由 selectFront 弹出最近到期者；全员无计时器且无待触发状态事件 → 全部玩家死亡停机 / 死锁防御
  const statusDue = nextStatusDue(chars);
  const sel = selectFront(chars, snapshot.clock);
  const enc = snapshot.nextEncounter ?? null;
  if (
    enc !== null &&
    (statusDue === null || enc.time <= statusDue) &&
    (sel === null || enc.time <= sel.due)
  ) {
    return {
      type: "encounter_tick",
      due: Math.max(snapshot.clock, enc.time),
      mapId: enc.mapId,
      cids: enc.cids,
      locationName: enc.locationName,
      setup: {
        ...(enc.time > snapshot.clock ? { due: enc.time } : {}),
        actedClears: [],
        cycleIncrement: false,
        foreground: [],
      },
    };
  }
  if (
    statusDue !== null &&
    (sel === null || statusDue < sel.due || statusDue <= snapshot.clock)
  ) {
    return {
      type: "status_tick",
      due: Math.max(snapshot.clock, statusDue),
      setup: {
        ...(statusDue > snapshot.clock ? { due: statusDue } : {}),
        actedClears: [],
        cycleIncrement: false,
        foreground: [],
      },
    };
  }
  if (sel === null) {
    const players = Object.values(chars).filter((c) => c.isPlayer);
    if (players.length > 0 && players.every((c) => c.alive === false)) {
      return { type: "player_dead", setup: { actedClears: [], cycleIncrement: false, foreground: [] } };
    }
    if (snapshot.gmTrigger) {
      return { type: "gm", setup: { actedClears: [], cycleIncrement: false, foreground: [] } };
    }
    return { type: "player", reason: "deadlock", setup: { actedClears: [], cycleIncrement: false, foreground: [] } };
  }
  const front = sel.front;
  const due = sel.due > snapshot.clock ? sel.due : undefined;

  // 维护：组进后台 ⇒ 成员 acted 清零（前台组成员不在清除列，已行动状态随周期补完保留）
  const actedClears = Object.keys(chars)
    .filter((c) => chars[c]!.acted && !front.includes(c))
    .sort();
  const withSetup = (extra?: { actedClears?: string[]; cycleIncrement?: boolean }): ScheduleSetup => {
    const clears = [...actedClears, ...(extra?.actedClears ?? []).filter((c) => !actedClears.includes(c))];
    return {
      ...(due !== undefined ? { due } : {}),
      actedClears: clears,
      cycleIncrement: extra?.cycleIncrement ?? false,
      foreground: front,
    };
  };
  const actorCmd = (
    cid: string,
    setup: ScheduleSetup,
    invitation?: PendingInvitationView,
  ): NextCommand =>
    chars[cid]?.isPlayer === true
      ? { type: "player", reason: "turn", setup, ...(invitation !== undefined ? { invitation } : {}) }
      : { type: "character", cid, setup, ...(invitation !== undefined ? { invitation } : {}) };

  // 3. 邀请应答：contact 经 GM 立即结算或 wake 立即生效后，受邀者逐个应答
  const invitation = snapshot.pendingInvitation ?? selectPendingInvitation(front, chars, snapshot.clock);
  if (invitation !== null) return actorCmd(invitation.target, withSetup(), invitation);

  // 4. 标记触发：gm_request/contact 立标 → 同先攻批全员行动完 → GM 立即激活
  if (snapshot.gmTrigger) {
    const batch = snapshot.gmTriggerBatch ?? NO_INITIATIVE_BATCH;
    const batchMembers = front.filter((c) => (chars[c]!.initiative?.value ?? NO_INITIATIVE_BATCH) === batch);
    if (batchMembers.every((c) => chars[c]!.acted)) return { type: "gm", setup: withSetup() };
  }

  // 5. 行动顺序表：顺序 = initiative 变量现排，下一个行动者 = 第一个 acted=false 的成员
  const order = initiativeBatches(
    front.map((c) => ({ cid: c, initiative: chars[c]!.initiative })),
  ).flatMap((b) => b.cids);
  const next = order.find((c) => !chars[c]!.acted);
  if (next !== undefined) return actorCmd(next, withSetup());

  // 6. 周期完成：X+1 达有效阈值 → 周期末 GM（X 由 GM 激活清零）；否则 X+1 + 清全员 acted 进下一周期。
  // 前台仅 1 人时阈值恒为 1（单人连续行动不成立，每行动一次周期末即 GM 结算；多人组残余单人同算）。
  const gmThreshold = front.length === 1 ? 1 : snapshot.gmIntervalCycles;
  if (snapshot.cycleCount + 1 >= gmThreshold) return { type: "gm", setup: withSetup() };
  return actorCmd(order[0]!, withSetup({ cycleIncrement: true, actedClears: front }));
}

/**
 * GM 裁决包 durations 必须精确覆盖的 cid 集（去重排序）：
 * 全体同步组成员（行动者所在非零组的全体成员，以组成员身份为准、无论其 timer 值——
 * 组成员 timer 本就同步；timer 为 null 者同样包含，GM 给其设时长无害）
 * ∪ 刚从同步组离开的成员（已由 roundCids 覆盖）。
 */
export function expectedGmDurationCids(
  chars: Record<string, SchedulerCharacter>,
  roundCids: readonly string[],
): string[] {
  const aliveRoundCids = roundCids.filter((cid) => chars[cid]?.alive !== false);
  const groups = new Set(aliveRoundCids.map((cid) => chars[cid]?.group ?? 0).filter((group) => group !== 0));
  const expected = new Set(aliveRoundCids);
  for (const [cid, state] of Object.entries(chars)) {
    if (state.alive !== false && state.group !== 0 && groups.has(state.group)) {
      expected.add(cid);
    }
  }
  return [...expected].sort((a, b) => a.localeCompare(b));
}
