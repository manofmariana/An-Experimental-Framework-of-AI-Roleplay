/**
 * 统一效果规划器——角色决策。
 *
 * 玩家与 NPC 同一入口：两者只在取得 DecisionPackage 的方式上不同（玩家输入解析 /
 * NPC LLM + schema 校验），随后统一进入 planActorDecision；编辑重放 = 在 draft 上
 * 反转旧 effects 后用同一规划器生成新 effects（见 gameSession.ts editResult）。
 *
 * 规划器最开头是返回侧硬校验（先于任何工作集写入与变量变更）：能力通道门控 + 动态最低
 * 内容完整性（inner 必填 / dialogue|action 至少其一的开放通道口径），以及对 action 标记
 * 的可用性预检（存在/可见/所需能力/未 action_used）——玩家输入、NPC 决策、编辑重放
 * 三条入口因此 100% 过同一道闸。
 * 统一处理：acted/邀请应答、action 标记结算、其它标记（gm_request/leave/contact/wake，写入
 * pending_invitation 或立即生效）、relations 与角色根 workingset[] 条目追加。
 * 游离 confirm 忽略；leave 仅频道持有者可用，否则拒绝该步；wake 不生成通知、不触发 GM。
 * 处理顺序 = relations → acted/邀请应答 → action → 其它标记 → workingset 追加。
 *
 * 规划器只变异传入的 draft（或 live）视图并返回常规 VarChange[]（StepChanges.effects
 * 段）+ 可选动作/升级/唤醒摘要；永不持久化；提交由调用方负责。
 */
import {
  annotateRollsSince,
  markRollCollectorIndex,
  rollDice,
  withRollContext,
  type DicePort,
} from "../ports.js";
import { NO_INITIATIVE_BATCH } from "../scheduler/derive.js";
import { groupLocationOf, sameLocation } from "../scheduler/simulator.js";
import { actorAbilitiesViewOf } from "../truth/actionCatalog.js";
import {
  assertActionScopeNameUnique,
  compileCharacterActions,
  compileWorldActions,
} from "../truth/actionsStore.js";
import {
  buildWorkingSetItemNode,
  type CharacterTree,
  type WorkingSetContactNotice,
} from "../truth/charactersStore.js";
import { cloneTruth, type TruthStores } from "../truth/stores.js";
import { parseSys, type ParsedSys } from "../truth/sysStore.js";
import { getByPath, type VarChange } from "../truth/varChanges.js";
import { diffStateTrees } from "../truth/varDiff.js";
import { bindCascade, cascadeAllRoots, varWriteDepsOf, type VarWriteDeps } from "../truth/varWrite.js";
import { normalizeCid } from "../truth/identity.js";
import type {
  ActionMarker,
  ConfirmMarker,
  ContactMarker,
  DecisionPackage,
  InvitationMode,
  Marker,
  UiEventResponse,
  WakeMarker,
} from "../types.js";
import { validateDecisionAbilities, type ActorAbilitiesView } from "../vars/abilities.js";
import { isActorActionBlockedByStatus } from "../vars/statusEffects.js";
import {
  assertActionUsable,
  executeActionMarker,
  type ActionRuntime,
  type ActionSummary,
} from "./actionEffects.js";
import { resolveContact, type ResolvedContact } from "./contactEffects.js";
import {
  cleanupChannels,
  eligibleGuestCids,
  playableCharacters,
  reconcileDeadCharacters,
  rederiveGroups,
  setAppearance,
  simCharsOf,
} from "./scheduleEffects.js";
import { settleTurnStatuses, snapshotActiveTurnStatusCounts } from "./statusEffects.js";
import { evaluateTriggers, type UiEventItem } from "./triggerEffects.js";
import { applyUiEventVarPatchesToTrees } from "../vars/playerOverrides.js";
import { isShellInstance, normalizeInstance, validateRequiredNodes } from "../vars/tree.js";
import { CHARACTER_FIELD_POLICY, unitTierOfTree, validateFrameworkTree } from "../vars/systemChar.js";
import { WORLD_FIELD_POLICY } from "../vars/systemWorld.js";
import type { PendingUiEvent } from "../vars/uiEvents.js";

/** 邀请应答上下文（重放输入：正常步来自调度派生，编辑重放来自 result 里保留的 invitation 记录）。 */
export interface ActorInvitationContext {
  /** contact = 联系邀请；wake = 同地唤醒（缺省兼容旧档 = contact） */
  kind?: "contact" | "wake";
  contactSeq: number;
  inviter: string;
  /** 邀请者使用的工具名（频道与通知的途径字段；wake 无工具） */
  tool: string;
  /** 应答前 timer：contact = 邀请前值；wake = 唤醒前值（preWakeTimer） */
  preInviteTimer: number | null;
  /** contact：邀请者侧扩员模式（缺省 private） */
  mode?: InvitationMode;
  /** contact：邀请者侧 public 白名单（缺省 = 全部合格成员） */
  publicCids?: string[];
  /** contact：邀请者当前频道 id（缺失 = 拒绝接受；wake 不分配频道） */
  channel?: number | null;
  /** contact：邀请者当前频道方法（缺失 = 拒绝接受） */
  methods?: string[];
}

/** 唤醒效应摘要（step result.wake 的数据源；投影重建据此拿回 preWakeTimer）。 */
export interface WakeOutcome {
  target: string;
  /** 唤醒前 timer（拒绝时还原） */
  preWakeTimer: number | null;
}

export interface ActorDecisionContext {
  cid: string;
  pkg: DecisionPackage;
  /** 本步 seq（写入 workingset_item.seq 与 pending_invitation.contact_seq；省略 = sys.pipeline.seq + 1）。 */
  stepSeq?: number;
  /** 预计算的能力视图（调用方已按当前真相解析时传入；缺省 = 本规划器现解析）。 */
  abilitiesView?: ActorAbilitiesView;
  /** 邀请应答步携带；普通行动步省略。 */
  invitation?: ActorInvitationContext;
  /** 动作结算依赖（pkg 含 action 标记时必填；由 GameSession 按当前真相现建）。 */
  actionRuntime?: ActionRuntime;
  rollDice: DicePort;
}

export interface StepEffects {
  /** StepChanges.effects 段（setup 段由调度落账产生，见 scheduleEffects.applyScheduleSetup）。 */
  changes: VarChange[];
  /** 动作摘要（step result.action 的数据源；无 action 标记时省略）。 */
  action?: ActionSummary;
  /** 唤醒摘要（step result.wake 的数据源；无 wake 标记时省略）。 */
  wake?: WakeOutcome[];
  /** 本轮提交产生的触发器前端事件（随提交挂到 Transition.changed.uiEvents）。 */
  uiEvents?: UiEventItem[];
  /** 本轮界面事件回应携带的简洁摘要（供事件流水记录）。 */
  uiEventSummaries?: string[];
}

/**
 * 唤醒目标校验（纯逻辑，仅读角色/时钟）：目标存在、非自己、与行动者同地、
 * 后台（timer === null 或 timer > clock）、不在行动者当前组、无频道。
 * 非法抛明确错误（整步拒绝）；返回唤醒前 timer 供拒绝还原。
 */
export function resolveWakeTarget(truth: TruthStores, actor: string, rawTarget: string): WakeOutcome {
  const target = normalizeCid(rawTarget);
  const all = truth.characters.all();
  const actorState = all[actor];
  if (actorState === undefined) throw new Error(`wake 行动者 @${actor} 不存在：拒绝该步`);
  if (target === actor) throw new Error("wake 不能以自己为目标：拒绝该步");
  const targetState = all[target];
  if (targetState === undefined) throw new Error(`wake 目标 @${target} 不存在：拒绝该步`);
  if (targetState.alive === false) {
    throw new Error(`wake 目标 @${target} 已死亡，不能被唤醒`);
  }
  if (!sameLocation(targetState.location, actorState.location)) {
    throw new Error(
      `wake 目标 @${target} 不在同一地点（你在「${actorState.location.name}」，目标在「${targetState.location.name}」）：拒绝该步`,
    );
  }
  const clock = truth.world.clock;
  if (!(targetState.timer === null || targetState.timer > clock)) {
    throw new Error(`wake 目标 @${target} 不在后台（timer=${String(targetState.timer)}）：拒绝该步`);
  }
  // group=0 是单人组：两个单人各是独立组，不算"在当前组"
  if (actorState.group !== 0 && targetState.group === actorState.group) {
    throw new Error(`wake 目标 @${target} 已在你的当前组（group=${actorState.group}）：拒绝该步`);
  }
  if (targetState.channel !== null) {
    throw new Error(`wake 目标 @${target} 正在远程通话（持有频道 ${targetState.channel}），不能被唤醒：拒绝该步`);
  }
  return { target, preWakeTimer: targetState.timer };
}

/** 立 GM 立即激活触发（gm_request/contact 共用）：记录触发批（角色先攻值；批完成判定见 deriveNext）。 */
function setGmTrigger(truth: TruthStores, cid: string): VarChange[] {
  const batch = truth.characters.get(cid).initiative?.value ?? NO_INITIATIVE_BATCH;
  return [
    truth.sys.writeRaw("gm_trigger", true),
    truth.sys.writeRaw("gm_trigger_batch", batch),
  ];
}

/**
 * 标记执行（程序即时作用，全部走 VarChange；标记本身即抛、不直入工作集——注入镜像 =
 * planActorDecision 里 noticesOfMarkers 生成的系统通知条目，与本函数的程序作用并行）。
 * confirm 不在此处理——它只在邀请应答步生效（applyInvitationAnswer），游离 confirm 忽略。
 * contact 的解析结果由调用方先算好传入（校验/解析先于通知生成）。
 */
function applyMarkers(
  truth: TruthStores,
  cid: string,
  markers: Marker[],
  dicePort: DicePort,
  contacts: ReadonlyMap<ContactMarker, ResolvedContact>,
  wakes: ReadonlyMap<WakeMarker, WakeOutcome>,
  stepSeq: number,
): VarChange[] {
  const changes: VarChange[] = [];
  for (const marker of markers) {
    switch (marker.type) {
      case "gm_request":
        changes.push(...setGmTrigger(truth, cid));
        break;
      case "leave": {
        // 挂断：只对频道持有者有效；非持有者输出 = 拒绝该步（不静默忽略）。
        // principal 先快照同频道全部 holder，再清所有人的频道字段（其他 holder 不动
        // group/timer/appearance）；自己按本地/异地分支处理。
        const state = truth.characters.get(cid);
        if (state.channel === null) {
          throw new Error("leave 标记只对频道持有者有效（离开场景请用 gm_request 请求 GM 结算）：拒绝该步");
        }
        const channelId = state.channel;
        const isPrincipal = state.channel_role === "principal";
        const group = state.group;
        const location = state.location;
        const holders = isPrincipal
          ? Object.keys(truth.characters.all())
              .filter((other) => truth.characters.all()[other]!.channel === channelId)
              .sort()
          : [cid];
        for (const holder of holders) {
          changes.push(...truth.characters.setVars(holder, { channel: null, channel_role: null, channel_methods: [] }));
        }
        const groupLocationValue = groupLocationOf(simCharsOf(truth), group);
        // group=0 是单人本地：不按异地冻结；timer/appearance 不动，group 仍 0，再跑一次重派生
        const local = group === 0 || (groupLocationValue !== null && sameLocation(location, groupLocationValue));
        if (local) {
          // 本地：组归 0 后立即重派生（同地同 timer 回到原组；单人仍为 0），timer/appearance/acted 不变
          changes.push(...truth.characters.setVars(cid, { group: 0 }));
          changes.push(...rederiveGroups(truth, dicePort));
        } else {
          // 异地：组归 0 + timer 置 null + 在场位复位（待下一次 GM 统一结算），acted 不变
          changes.push(...truth.characters.setVars(cid, { group: 0, timer: null }));
          changes.push(...setAppearance(truth, cid, false));
        }
        break;
      }
      case "contact": {
        const resolved = contacts.get(marker);
        if (resolved === undefined) {
          throw new Error(`联系标记「${marker.tool}」缺少解析结果：拒绝该步`);
        }
        // 频道 id = 现有最大 channel + 1（无则 1）；邀请者与全部目标同 id、
        // role = principal、methods = 已解析的全局交集；触发 GM 立即激活
        const id = Math.max(0, ...Object.values(truth.characters.all()).map((s) => s.channel ?? 0)) + 1;
        changes.push(
          ...truth.characters.setVars(cid, {
            channel: id,
            channel_role: "principal",
            channel_methods: [...resolved.methods],
          }),
        );
        const mode = marker.mode ?? "private";
        const publicCids = marker.publicCids ? [...marker.publicCids] : [];
        for (const target of resolved.targets) {
          changes.push(
            ...truth.characters.setVars(target, {
              channel: id,
              channel_role: "principal",
              channel_methods: [...resolved.methods],
              pending_invitation: {
                kind: "contact",
                contact_seq: stepSeq,
                inviter: cid,
                tool: marker.tool,
                mode,
                public_cids: publicCids,
                pre_wake_timer: null,
                armed: false,
              },
            }),
          );
        }
        changes.push(...setGmTrigger(truth, cid));
        break;
      }
      case "confirm":
        break; // 仅在邀请应答步生效（applyInvitationAnswer）
      case "wake": {
        // 唤醒：目标 timer 归当前时钟并写 armed=true 的 pending_invitation（group/频道/acted 不动；不触发 GM）
        const resolved = wakes.get(marker);
        if (resolved === undefined) {
          throw new Error(`wake 标记缺少解析结果（@${marker.target}）：拒绝该步`);
        }
        changes.push(
          ...truth.characters.setVars(resolved.target, {
            timer: truth.world.clock,
            pending_invitation: {
              kind: "wake",
              contact_seq: stepSeq,
              inviter: cid,
              tool: "",
              mode: null,
              public_cids: [],
              pre_wake_timer: resolved.preWakeTimer,
              armed: true,
            },
          }),
        );
        break;
      }
      case "action":
        break; // 动作在 applyActionMarker 中结算（本函数只处理其它标记）
    }
  }
  return changes;
}

/** 邀请应答分派：有 confirm 标记 → 接受入组；否则拒绝（contact 还原 timer + 清频道；wake 只还原 timer），并清空应答者 pending_invitation。 */
function applyInvitationAnswer(
  truth: TruthStores,
  cid: string,
  pkg: DecisionPackage,
  invitation: ActorInvitationContext,
  dicePort: DicePort,
): VarChange[] {
  const confirm = (pkg.markers ?? []).find((m): m is ConfirmMarker => m.type === "confirm");
  const changes =
    confirm === undefined
      ? applyReject(truth, cid, invitation)
      : applyConfirm(truth, cid, invitation, confirm, dicePort);
  changes.push(...truth.characters.setVars(cid, { pending_invitation: null }));
  return changes;
}

/**
 * 拒绝。
 * contact：timer 自动还原为邀请前值（应答步 setup 的 before）+ 清频道（含角色/方法）；
 * 全体持有者因此同地 → 频道自动清除。
 * wake：只还原 preWake timer，group 不变；wake 从不碰频道，因此不做频道清理。
 * 目标从后台被叫醒，拒绝后回到后台（应答步若曾因到期被置为前台，在此复位）。
 */
function applyReject(truth: TruthStores, cid: string, invitation: ActorInvitationContext): VarChange[] {
  if (invitation.kind === "wake") {
    const changes = truth.characters.setVars(cid, { timer: invitation.preInviteTimer });
    changes.push(...setAppearance(truth, cid, false));
    return changes;
  }
  const changes = truth.characters.setVars(cid, {
    timer: invitation.preInviteTimer,
    channel: null,
    channel_role: null,
    channel_methods: [],
  });
  changes.push(...cleanupChannels(truth));
  return changes;
}

/**
 * public 扩员选人：private → 无 guest；publicCids 缺省 → 该侧全部合格成员；
 * 显式给出 → 先归一化去重，每个 CID 必须在该侧合格集内（否则拒绝该步），只取该子集。
 */
function selectGuestCids(
  mode: InvitationMode,
  publicCids: readonly string[] | undefined,
  eligible: readonly string[],
  side: string,
): string[] {
  if (mode !== "public") return [];
  if (publicCids === undefined) return [...eligible];
  const allowed = new Set(eligible);
  const picked = new Set<string>();
  for (const raw of publicCids) {
    const cid = normalizeCid(raw);
    if (!allowed.has(cid)) {
      throw new Error(`publicCids 中的 @${cid} 不在${side}可扩员集合内：拒绝该步`);
    }
    picked.add(cid);
  }
  return eligible.filter((cid) => picked.has(cid));
}

/**
 * 接受（confirm + 首轮回复）：并入邀请者组（邀请者单人则配对成新组并补投），
 * 先攻 = 已存值组编号对上则复用、否则单独补投；位置 ≠ 组位置 → 先攻 -1；
 * timer 归当前时钟（立即到期）待 GM 重设；首轮回复计入已行动（acted=true）；
 * 入组（含远程，按组籍）在场位置位。
 *
 * contact 另有 public 扩员（两侧模式/白名单各自独立）：
 * - 邀请者侧（contact.mode/publicCids）：入组后把邀请者当前组、同地、同时钟、无频道的
 *   成员扩为 guest——只写频道字段，group/timer/appearance/acted 不动。
 * - 被邀请者侧（confirm.mode/publicCids）：入组前捕获的原组同地同时钟成员随被邀请者
 *   并入邀请者组（group/timer/appearance/acted/initiative 按入组规则）。
 * 频道 id/methods 取邀请者当前频道，缺失即拒绝该步；wake 不接受扩员，保持原入组行为。
 */
function rollInitiativeFor(dicePort: DicePort, cid: string, reaction: number): number {
  const mark = markRollCollectorIndex(dicePort);
  const rolled = withRollContext(
    dicePort,
    { source: "initiative", label: `先攻 · ${cid}`, formula: `1d20 + ${reaction}`, actorCid: cid },
    () => rollDice(dicePort, 20),
  );
  const total = rolled + reaction;
  annotateRollsSince(dicePort, mark, { total });
  return total;
}

function applyConfirm(
  truth: TruthStores,
  cid: string,
  invitation: ActorInvitationContext,
  confirm: ConfirmMarker,
  dicePort: DicePort,
): VarChange[] {
  const inviter = invitation.inviter;
  if (truth.characters.all()[inviter] === undefined) {
    console.warn(`confirm 找不到对应邀请者（@${inviter}），已忽略`);
    return [];
  }
  // 捕获被邀请者原始 group/location/timer（改 target group 之前）与两侧合格集；
  // 应答步 setup 已把 timer 置当前时钟，邀请前值取 invitation.preInviteTimer。
  // 非法白名单/缺失频道在任何变异前抛错，整步拒绝。
  const before = truth.characters.get(cid);
  const originalGroup = before.group;
  const originalLocation = before.location;
  const originalTimer = invitation.preInviteTimer;
  const changes: VarChange[] = [];
  let expansion: {
    channel: number;
    methods: string[];
    inviterSide: string[];
    inviteeSide: string[];
  } | null = null;
  if (invitation.kind !== "wake") {
    const inviterState = truth.characters.get(inviter);
    const channel = invitation.channel !== undefined ? invitation.channel : inviterState.channel;
    const methods = invitation.methods !== undefined ? invitation.methods : inviterState.channel_methods;
    if (channel === null || methods.length === 0) {
      throw new Error(
        `confirm 接受：邀请者 @${inviter} 当前没有可用频道（channel/channel_methods 缺失）——拒绝该步`,
      );
    }
    expansion = {
      channel,
      methods: [...methods],
      inviterSide: selectGuestCids(
        invitation.mode ?? "private",
        invitation.publicCids,
        eligibleGuestCids(truth, inviterState.group, inviterState.location, inviterState.timer, [
          inviter,
          cid,
        ]),
        "邀请者侧",
      ),
      inviteeSide: selectGuestCids(
        confirm.mode ?? "private",
        confirm.publicCids,
        eligibleGuestCids(truth, originalGroup, originalLocation, originalTimer, [cid]),
        "被邀请者侧",
      ),
    };
  }
  let g = truth.characters.get(inviter).group;
  if (g === 0) {
    // 邀请者单人：配对成新组（全新组合 → 未用过的新 id；邀请者补投先攻）
    g = Math.max(0, ...Object.values(playableCharacters(truth)).map((s) => s.group)) + 1;
    changes.push(...truth.characters.setVars(inviter, { group: g }));
    const inviterInit = truth.characters.get(inviter).initiative;
    if (inviterInit === null || inviterInit.group !== g) {
      changes.push(
        ...truth.characters.setVars(inviter, {
          initiative: { value: rollInitiativeFor(dicePort, inviter, truth.characters.get(inviter).reaction), group: g },
        }),
      );
    }
  }
  changes.push(...truth.characters.setVars(cid, { group: g }));
  const existing = truth.characters.get(cid).initiative;
  let value =
    existing !== null && existing.group === g && existing.value !== null
      ? existing.value
      : rollInitiativeFor(dicePort, cid, truth.characters.get(cid).reaction);
  // 入组位置 ≠ 组位置 → 先攻 -1（远程参与的劣后）
  const gl = groupLocationOf(simCharsOf(truth), g);
  if (gl !== null && !sameLocation(truth.characters.get(cid).location, gl)) value -= 1;
  changes.push(...truth.characters.setVars(cid, { initiative: { value, group: g }, timer: truth.world.clock, acted: true }));
  changes.push(...setAppearance(truth, cid, true));
  if (expansion !== null) {
    // 邀请者侧：入组后同组同地同时钟成员变 guest（频道字段之外一律不动）
    for (const guest of expansion.inviterSide) {
      changes.push(
        ...truth.characters.setVars(guest, {
          channel: expansion.channel,
          channel_role: "guest",
          channel_methods: [...expansion.methods],
        }),
      );
    }
    // 被邀请者侧：原组同地同时钟成员随被邀请者并入邀请者组（入组规则同 confirm 本体）
    for (const guest of expansion.inviteeSide) {
      changes.push(
        ...truth.characters.setVars(guest, {
          channel: expansion.channel,
          channel_role: "guest",
          channel_methods: [...expansion.methods],
          group: g,
          timer: truth.world.clock,
        }),
      );
      changes.push(...setAppearance(truth, guest, true));
      const guestInit = truth.characters.get(guest).initiative;
      const guestValue =
        guestInit !== null && guestInit.group === g && guestInit.value !== null
          ? guestInit.value
          : rollInitiativeFor(dicePort, guest, truth.characters.get(guest).reaction);
      const remotePenalty = gl !== null && !sameLocation(truth.characters.get(guest).location, gl) ? 1 : 0;
      changes.push(
        ...truth.characters.setVars(guest, {
          initiative: { value: guestValue - remotePenalty, group: g },
          acted: false,
        }),
      );
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// 界面事件受控变量落账与响应校验
// ---------------------------------------------------------------------------

function terminalValueOf(tree: Record<string, unknown>, rel: string): unknown {
  let node: unknown = tree;
  for (const segment of rel.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return isShellInstance(node) ? node.value : node;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * 判定某个持续挂载界面事件（mode === "persistent"）对指定角色是否可见：
 * - global：全员可见；
 * - location：与角色同地可见（优先比对 item.locationName，缺省回落 item.targetCid 当前地点）；
 * - actor（缺省）：仅 targetCid 本人可见。
 */
export function isPersistentUiEventVisibleTo(
  truth: TruthStores,
  item: PendingUiEvent,
  cid: string,
): boolean {
  if (item.mode !== "persistent") return false;
  const scope = item.scope ?? "actor";
  if (scope === "global") return true;
  if (scope === "location") {
    const actor = truth.characters.all()[cid];
    if (actor === undefined) return false;
    const actorLoc = actor.location.name.trim();
    if (actorLoc === "") return false;
    const expectedLoc =
      item.locationName !== undefined && item.locationName.trim() !== ""
        ? item.locationName.trim()
        : item.targetCid !== undefined
          ? truth.characters.all()[item.targetCid]?.location.name.trim() ?? ""
          : "";
    return expectedLoc !== "" && actorLoc === expectedLoc;
  }
  return item.targetCid === cid;
}

/** 界面事件受控变量写入选项（共享内核：NPC 响应落账与玩家提交共用）。 */
export interface ControlledUiEventVarPatchOptions {
  parsedSys: ParsedSys;
  editDeps: VarWriteDeps;
  actorPrefix: "player" | "self" | "both";
  allowedPaths?: readonly string[];
}

/**
 * 共享界面事件受控变量落账内核：在传入 truth（live/draft）上校验并合并 world 与 actor 树补丁，
 * 执行 normalize / required / program 复核 / 整根级联，并 diff 出精确 VarChange[] 与 changedPaths。
 * 校验失败在任何 Store 替换前抛错，零副作用。
 */
export function applyControlledUiEventVarPatch(
  truth: TruthStores,
  actorCid: string,
  vars: Record<string, unknown>,
  options: ControlledUiEventVarPatchOptions,
): { changes: VarChange[]; changedPaths: string[] } {
  const { parsedSys, editDeps, actorPrefix, allowedPaths } = options;
  const previousWorld = truth.world.world;
  const previousCharTree = truth.characters.tree(actorCid);
  const previousTrees = truth.characters.trees();
  const patched = applyUiEventVarPatchesToTrees(
    { world: previousWorld, player: previousCharTree },
    { world: parsedSys.template.world, character: parsedSys.template.character },
    vars,
    { actorPrefix, ...(allowedPaths !== undefined ? { allowedPaths } : {}) },
  );

  let nextWorld: Record<string, unknown> = previousWorld;
  if (patched.worldTouched) {
    const normalizedWorld = normalizeInstance(
      patched.world,
      parsedSys.template.world,
      "world",
      editDeps,
    ) as Record<string, unknown>;
    validateRequiredNodes("world", parsedSys.template.world, normalizedWorld);
    for (const [fieldPath, policy] of Object.entries(WORLD_FIELD_POLICY)) {
      if (policy.write !== "program" || !fieldPath.includes(".")) continue;
      if (
        canonicalJson(getByPath(previousWorld, fieldPath)) !==
        canonicalJson(getByPath(normalizedWorld, fieldPath))
      ) {
        throw new Error(`仅程序字段（world.${fieldPath}）界面事件拒绝写入`);
      }
    }
    nextWorld = normalizedWorld;
  }

  let nextCharTree: CharacterTree = previousCharTree;
  if (patched.playerTouched) {
    const at = `characters.${actorCid}`;
    const tree = normalizeInstance(
      patched.player,
      parsedSys.template.character,
      at,
      editDeps,
      true,
      parsedSys.template.character,
    ) as CharacterTree;
    const tier = unitTierOfTree(tree as Record<string, unknown>);
    validateRequiredNodes(at, parsedSys.template.character, tree, { tier });
    validateFrameworkTree(tree as Record<string, unknown>, { tier });
    if (terminalValueOf(tree as Record<string, unknown>, "cid") !== actorCid) {
      throw new Error(`界面事件不可修改角色 "${actorCid}" 的 cid`);
    }
    if (
      terminalValueOf(tree as Record<string, unknown>, "isPlayer") !==
      terminalValueOf(previousCharTree as Record<string, unknown>, "isPlayer")
    ) {
      throw new Error(`界面事件不可修改角色 "${actorCid}" 的 isPlayer`);
    }
    for (const [fieldPath, policy] of Object.entries(CHARACTER_FIELD_POLICY)) {
      if (policy.write !== "program") continue;
      const beforeValue = terminalValueOf(previousCharTree as Record<string, unknown>, fieldPath);
      const afterValue = terminalValueOf(tree as Record<string, unknown>, fieldPath);
      if (canonicalJson(beforeValue) !== canonicalJson(afterValue)) {
        throw new Error(`仅程序字段（characters.${actorCid}.${fieldPath}）界面事件拒绝写入`);
      }
    }
    nextCharTree = tree;
  }

  const touchesActions = (prefix: string): boolean =>
    patched.changedPaths.some(
      (p) => p === prefix || p.startsWith(`${prefix}.`) || p.startsWith(`${prefix}[`),
    );
  const worldActionsTouched = touchesActions("world.actions");
  const actorActionsTouched =
    touchesActions("self.actions") ||
    touchesActions("player.actions") ||
    touchesActions(`characters.${actorCid}.actions`);
  if (worldActionsTouched || actorActionsTouched) {
    const publicSet = compileWorldActions(nextWorld, parsedSys.template, parsedSys.abilitiesRegistry);
    if (worldActionsTouched) {
      for (const [cid, state] of Object.entries(truth.characters.all())) {
        const charTree = cid === actorCid ? nextCharTree : state.vars;
        const privateSet = compileCharacterActions(
          charTree,
          parsedSys.template,
          `characters.${cid}.actions`,
          parsedSys.abilitiesRegistry,
          nextWorld,
        );
        assertActionScopeNameUnique(publicSet, privateSet, `characters.${cid}.actions`);
      }
    }
    if (actorActionsTouched) {
      const privateSet = compileCharacterActions(
        nextCharTree,
        parsedSys.template,
        `characters.${actorCid}.actions`,
        parsedSys.abilitiesRegistry,
        nextWorld,
      );
      assertActionScopeNameUnique(publicSet, privateSet, `characters.${actorCid}.actions`);
    }
  }

  if (patched.worldTouched) {
    truth.world.replaceWorld(nextWorld);
  }
  if (patched.playerTouched) {
    const nextTrees: Record<string, CharacterTree> = { ...truth.characters.trees() };
    nextTrees[actorCid] = nextCharTree;
    truth.characters.restoreSnapshot(nextTrees);
  }

  cascadeAllRoots(truth, editDeps);
  const changes: VarChange[] = [
    ...diffStateTrees(previousWorld, truth.world.world, "world"),
    ...diffStateTrees(previousTrees, truth.characters.trees(), "characters"),
  ];
  return { changes, changedPaths: patched.changedPaths };
}

/** 已配对的界面事件响应。 */
export interface MatchedUiEventResponse {
  pending: PendingUiEvent;
  response: UiEventResponse;
  allowedPaths?: readonly string[];
}

/**
 * 校验角色（玩家/NPC）的 ui_event_responses：邀请应答轮与无待办轮拒绝多余响应；
 * 有待办时必须逐一回应、按 pendingId 优先或 event 首条未消费项配对，禁止未知/重复/漏答；
 * 带 vars 的响应在临时草稿上顺次试跑受控写入，提前拦截路径/类型/白名单/程序字段错误。
 */
export function validateActorUiEventResponses(
  truth: TruthStores,
  actorCid: string,
  responses: readonly UiEventResponse[] | undefined,
  parsedSys: ParsedSys,
  options?: { isInvitation?: boolean },
): MatchedUiEventResponse[] {
  if (options?.isInvitation === true) {
    if (responses !== undefined && responses.length > 0) {
      throw new Error("邀请应答轮不处理界面事件，不得输出 ui_event_responses");
    }
    return [];
  }
  const mandatory = truth.sys.pendingUiEvents.filter(
    (item) => item.targetCid === actorCid && (item.mode ?? "on_turn") === "on_turn",
  );
  const optionalPersistent = truth.sys.pendingUiEvents.filter((item) =>
    isPersistentUiEventVisibleTo(truth, item, actorCid),
  );
  const eligible = [...mandatory, ...optionalPersistent];
  if (eligible.length === 0) {
    if (responses !== undefined && responses.length > 0) {
      throw new Error("当前没有待处理的界面事件，不得输出 ui_event_responses");
    }
    return [];
  }
  if (responses === undefined || responses.length === 0) {
    if (mandatory.length > 0) {
      const names = [...new Set(mandatory.map((item) => item.event))].join("、");
      throw new Error(
        `存在未处理的待办界面事件（${names}）：必须在 ui_event_responses 中逐一提交 vars 或使用 dismiss: true 放弃，不允许漏答`,
      );
    }
    return [];
  }

  const consumed = new Set<number>();
  const matched: MatchedUiEventResponse[] = [];
  const draft = cloneTruth(truth);
  const editDeps = varWriteDepsOf(parsedSys, new Set(draft.characters.cids()));

  for (const response of responses) {
    let matchIndex: number;
    if (response.pendingId !== undefined) {
      matchIndex = eligible.findIndex(
        (item, index) => !consumed.has(index) && item.id === response.pendingId,
      );
      if (matchIndex !== -1 && eligible[matchIndex]!.event !== response.event) {
        throw new Error(
          `ui_event_responses 中的 pendingId "${response.pendingId}" 与事件名 "${response.event}" 不一致`,
        );
      }
    } else {
      matchIndex = eligible.findIndex(
        (item, index) => !consumed.has(index) && item.event === response.event,
      );
    }
    if (matchIndex === -1) {
      const label =
        response.pendingId !== undefined
          ? `pendingId "${response.pendingId}"`
          : `事件 "${response.event}"`;
      throw new Error(
        `ui_event_responses 中的回复无法匹配待处理界面事件（${label}）：未知事件、事件不匹配或重复回复`,
      );
    }
    const pending = eligible[matchIndex]!;
    consumed.add(matchIndex);
    const npc = parsedSys.uiEventsRegistry[pending.event]?.npc;
    if (response.vars !== undefined) {
      if (npc === undefined) {
        throw new Error(`待处理界面事件 "${pending.event}" 未配置 npc 交互定义，无法提交 vars`);
      }
      applyControlledUiEventVarPatch(draft, actorCid, response.vars, {
        parsedSys,
        editDeps,
        actorPrefix: "self",
        ...(npc.allowedPaths !== undefined ? { allowedPaths: npc.allowedPaths } : {}),
      });
    }
    matched.push({
      pending,
      response,
      ...(npc?.allowedPaths !== undefined ? { allowedPaths: npc.allowedPaths } : {}),
    });
  }
  const missingMandatory = mandatory.filter((_, index) => !consumed.has(index));
  if (missingMandatory.length > 0) {
    const missing = missingMandatory.map((item) => item.event);
    throw new Error(
      `存在未回应的待办界面事件（${missing.join("、")}）：ui_event_responses 必须逐一回应每个待处理事件，不允许漏答`,
    );
  }
  return matched;
}

/**
 * 角色决策完成效应（玩家/NPC/编辑重放统一入口）：relations 落账 → 决策入工作集 →
 * acted 置位（行动顺序表；邀请应答步不置位——接受由 confirm 效应置位、拒绝不计入已行动）
 * 或邀请应答效应 → action 标记结算 → 其它标记执行。返回 StepChanges.effects 段 + 动作摘要。
 */
export function planActorDecision(draft: TruthStores, ctx: ActorDecisionContext): StepEffects {
  const actorState = draft.characters.get(ctx.cid);
  if (actorState.alive === false) {
    throw new Error(`角色 @${ctx.cid} 已死亡，不能执行行动决策`);
  }
  if (isActorActionBlockedByStatus(draft.characters.tree(ctx.cid), draft.world.world)) {
    throw new Error(`角色当前处于行动封锁状态，无法主动行动（@${ctx.cid}）`);
  }
  if (actorState.unit_tier === "secondary") {
    if (ctx.pkg.relations?.length) {
      throw new Error(`次级单位 @${ctx.cid} 不支持关系更新（relations）`);
    }
    for (const marker of ctx.pkg.markers ?? []) {
      if (
        marker.type === "contact" ||
        marker.type === "leave" ||
        marker.type === "wake"
      ) {
        throw new Error(`次级单位 @${ctx.cid} 不支持 ${marker.type} 标记`);
      }
    }
  }
  // 返回侧硬校验先于任何工作集写入与变量变更：玩家输入/NPC 决策/编辑重放同一道闸。
  // 能力通道门控 + 动态最低内容由同一份视图判定；动作标记另做可用性预检
  //（存在/可见/所需能力/未 action_used），拦截能力违规执行。
  const abilitiesView =
    ctx.abilitiesView ?? actorAbilitiesViewOf(draft, ctx.cid, parseSys(draft.sys.saveData()));
  validateDecisionAbilities(ctx.pkg, abilitiesView);
  const markers = ctx.pkg.markers ?? [];
  const actionMarker = markers.find((marker): marker is ActionMarker => marker.type === "action");
  if (actionMarker !== undefined) {
    if (ctx.actionRuntime === undefined) {
      throw new Error("动作标记缺少结算依赖（actionRuntime）：拒绝该步");
    }
    assertActionUsable(draft, ctx.cid, ctx.actionRuntime, actionMarker);
  }
  const parsedSys = parseSys(draft.sys.saveData());
  const editDeps = varWriteDepsOf(parsedSys, new Set(draft.characters.cids()));
  const hasUiEventOpportunity = draft.sys.pendingUiEvents.some(
    (item) =>
      (item.targetCid === ctx.cid && (item.mode ?? "on_turn") === "on_turn") ||
      isPersistentUiEventVisibleTo(draft, item, ctx.cid),
  );
  const matchedUiResponses =
    ctx.invitation === undefined && (ctx.pkg.ui_event_responses !== undefined || hasUiEventOpportunity)
      ? validateActorUiEventResponses(draft, ctx.cid, ctx.pkg.ui_event_responses, parsedSys)
      : [];
  const stepSeq = ctx.stepSeq ?? draft.sys.pipeline.seq + 1;
  const preTurnStatusCounts =
    ctx.invitation === undefined
      ? snapshotActiveTurnStatusCounts(draft.characters.tree(ctx.cid), draft.world.world)
      : undefined;
  const changes: VarChange[] = [];
  const uiEventSummaries: string[] = [];
  let appliedUiVars = false;
  if (matchedUiResponses.length > 0) {
    const removeIds = new Set<string>();
    for (const matched of matchedUiResponses) {
      if (matched.response.vars !== undefined) {
        const result = applyControlledUiEventVarPatch(draft, ctx.cid, matched.response.vars, {
          parsedSys,
          editDeps,
          actorPrefix: "self",
          ...(matched.allowedPaths !== undefined ? { allowedPaths: matched.allowedPaths } : {}),
        });
        changes.push(...result.changes);
        appliedUiVars = true;
      }
      if (matched.response.summary !== undefined && matched.response.summary.trim() !== "") {
        uiEventSummaries.push(matched.response.summary.trim());
      }
      if (matched.response.dismiss === true || matched.response.done !== false) {
        removeIds.add(matched.pending.id);
      }
    }
    if (removeIds.size > 0) {
      const remaining = draft.sys.pendingUiEvents
        .filter((item) => !removeIds.has(item.id))
        .map((item) => ({ ...item }));
      changes.push(draft.sys.writeRaw("pending_ui_events", remaining));
    }
  }
  if (ctx.pkg.relations?.length) changes.push(...draft.characters.updateRelations(ctx.cid, ctx.pkg.relations));
  const otherMarkers = markers.filter((marker) => marker.type !== "action");
  // contact/wake 校验/解析必须先于任何状态写入：非法联系/唤醒在此抛错，整步拒绝
  const resolvedContacts = new Map<ContactMarker, ResolvedContact>();
  let contactNotice: WorkingSetContactNotice | undefined;
  const resolvedWakes = new Map<WakeMarker, WakeOutcome>();
  for (const marker of otherMarkers) {
    if (marker.type === "contact") {
      const resolved = resolveContact(draft, ctx.cid, marker);
      resolvedContacts.set(marker, resolved);
      contactNotice = { tool: marker.tool, targets: resolved.targets, methods: resolved.methods };
    } else if (marker.type === "wake") {
      resolvedWakes.set(marker, resolveWakeTarget(draft, ctx.cid, marker.target));
    }
  }
  if (ctx.invitation === undefined) changes.push(...draft.characters.setVars(ctx.cid, { acted: true }));
  else changes.push(...applyInvitationAnswer(draft, ctx.cid, ctx.pkg, ctx.invitation, ctx.rollDice));
  let action: ActionSummary | undefined;
  let actionNoticeKeys: readonly string[] | undefined;
  if (actionMarker !== undefined) {
    if (ctx.actionRuntime === undefined) {
      throw new Error("动作标记缺少结算依赖（actionRuntime）：拒绝该步");
    }
    const result = executeActionMarker(draft, {
      actor: ctx.cid,
      marker: actionMarker,
      runtime: ctx.actionRuntime,
      rollDice: ctx.rollDice,
    });
    changes.push(...result.changes);
    if (result.triggeredGm) {
      changes.push(...setGmTrigger(draft, ctx.cid));
    }
    action =
      result.stageNotices.length > 0
        ? {
            ...result.action,
            noticeText: [result.action.noticeText, ...result.stageNotices]
              .filter((text) => text !== "")
              .join("\n"),
          }
        : result.action;
    if (result.noticeKeys !== undefined && result.noticeKeys.length > 0) {
      actionNoticeKeys = result.noticeKeys;
    }
  }
  // 捕获言行发布时的频道快照（confirm 已入频道；leave 尚未挂断）
  const wsActorState = draft.characters.get(ctx.cid);
  changes.push(...applyMarkers(draft, ctx.cid, otherMarkers, ctx.rollDice, resolvedContacts, resolvedWakes, stepSeq));
  const itemNode = buildWorkingSetItemNode({
    stepSeq,
    actorCid: ctx.cid,
    visibility: ctx.pkg.visibility ?? "B",
    locationName: wsActorState.location.name,
    channel: wsActorState.channel,
    channelMethods: wsActorState.channel_methods,
    ...(ctx.pkg.dialogue !== undefined ? { dialogue: ctx.pkg.dialogue } : {}),
    ...(ctx.pkg.action !== undefined ? { action: ctx.pkg.action } : {}),
    ...(ctx.pkg.inner !== undefined ? { inner: ctx.pkg.inner } : {}),
    gmRequest: otherMarkers.some((m) => m.type === "gm_request"),
    leave: otherMarkers.some((m) => m.type === "leave"),
    ...(contactNotice !== undefined ? { contact: contactNotice } : {}),
    ...(action?.noticeText !== undefined ? { actionNotice: action.noticeText } : {}),
    ...(actionNoticeKeys !== undefined ? { actionNoticeKeys } : {}),
    ...(ctx.pkg.ui_markers !== undefined && ctx.pkg.ui_markers.length > 0
      ? { uiMarkers: ctx.pkg.ui_markers }
      : {}),
  });
  changes.push(draft.characters.appendWorkingSetItem(ctx.cid, itemNode));
  // 正常行动结束时结算本步开始前已存在的定长回合状态（新挂状态从下一次行动起计；on_expire=trigger_gm 已由 handleExpireAction 写入 gm_trigger 与 gm_trigger_batch）
  if (
    ctx.invitation === undefined &&
    draft.characters.get(ctx.cid).alive !== false &&
    preTurnStatusCounts !== undefined &&
    preTurnStatusCounts.size > 0
  ) {
    const turnSettled = settleTurnStatuses(draft, [ctx.cid], ctx.rollDice, {
      allowedCountsByCid: new Map([[ctx.cid, preTurnStatusCounts]]),
    });
    changes.push(...turnSettled.changes);
  }
  if (appliedUiVars) {
    bindCascade({ world: draft.world, characters: draft.characters }, editDeps);
    changes.push(...reconcileDeadCharacters(draft));
    changes.push(...rederiveGroups(draft, ctx.rollDice));
  }
  // 通用触发器：在决策步全部效应落定后求值（边沿检测 + while_true 生命周期 + 级联收敛）
  const triggered = evaluateTriggers(draft, { rollDice: ctx.rollDice });
  changes.push(...triggered.changes);
  const wake = [...resolvedWakes.values()];
  return {
    changes,
    ...(action === undefined ? {} : { action }),
    ...(wake.length === 0 ? {} : { wake }),
    ...(triggered.uiEvents.length === 0 ? {} : { uiEvents: triggered.uiEvents }),
    ...(uiEventSummaries.length === 0 ? {} : { uiEventSummaries }),
  };
}
