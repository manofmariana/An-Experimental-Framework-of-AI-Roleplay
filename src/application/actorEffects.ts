/**
 * 统一效果规划器——角色决策。
 *
 * 玩家与 NPC 同一入口：两者只在取得 DecisionPackage 的方式上不同（玩家输入解析 /
 * NPC LLM + schema 校验），随后统一进入 planActorDecision；编辑重放 = 在 draft 上
 * 反转旧 effects 后用同一规划器生成新 effects（见 gameSession.ts editResult）。
 *
 * 统一处理：working set 追加（言行条目 + 标记派生的系统通知条目）、relations、普通行动
 * acted、动作标记（world.actions 动作定义在该步内结算：目标/可见性/输入/公式/effects/
 * action_used/动作通知，见 actionEffects.ts）、邀请接受/拒绝（confirm/还原 timer + 清频道）、
 * markers（gm_request/leave/recall/contact；游离 confirm 忽略）。处理顺序 =
 * relations → acted/邀请应答 → action → 其它标记。
 *
 * 规划器只变异传入的 draft（或 live）视图并返回常规 VarChange[]（StepChanges.effects
 * 段）+ 可选动作摘要；永不持久化；提交由调用方负责。
 */
import type { DicePort } from "../ports.js";
import { NO_INITIATIVE_BATCH } from "../scheduler/derive.js";
import { groupLocation } from "../scheduler/simulator.js";
import { normalizeCid } from "../truth/identity.js";
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { appendNotices, noticesOfMarkers, type ContactNoticeData } from "../truth/workingSet.js";
import type { ActionMarker, ContactMarker, DecisionPackage, Marker } from "../types.js";
import { executeActionMarker, type ActionRuntime, type ActionSummary } from "./actionEffects.js";
import { resolveContact, type ResolvedContact } from "./contactEffects.js";
import {
  appendSkillVars,
  executeUpgradeMarker,
  skillWritesOfDialogue,
  type UpgradeAllocationResult,
  type UpgradeRuntime,
  type UpgradeSummary,
} from "./upgradeEffects.js";
import type { UpgradeSkillFlowResult } from "./upgradeFlow.js";
import {
  cleanupChannels,
  cycleCountOf,
  playableCharacters,
  playerCidOf,
  rederiveGroups,
  setAppearance,
  simCharsOf,
} from "./scheduleEffects.js";

/** 邀请应答上下文（重放输入：正常步来自调度派生，编辑重放来自 result 里保留的 invitation 记录）。 */
export interface ActorInvitationContext {
  contactSeq: number;
  inviter: string;
  /** 邀请者使用的工具名（频道与通知的途径字段；非数字频道） */
  tool: string;
  preInviteTimer: number | null;
}

export interface ActorDecisionContext {
  cid: string;
  pkg: DecisionPackage;
  /** 邀请应答步携带；普通行动步省略。 */
  invitation?: ActorInvitationContext;
  /** 动作结算依赖（pkg 含 action 标记时必填；由 GameSession 按当前真相现建）。 */
  actionRuntime?: ActionRuntime;
  /** 升级结算依赖（pkg 含 upgrade 标记时必填）。 */
  upgradeRuntime?: UpgradeRuntime;
  /** 技能线结果（升级流程编排产物：候选摘要 + 选中的待写入技能；无技能流程时省略）。 */
  skillFlow?: UpgradeSkillFlowResult;
  /** 编辑重放沿用的原加点结果（加点请求未变；技能线结果优先）。 */
  upgradeResolved?: UpgradeAllocationResult[];
  rollDice: DicePort;
}

export interface StepEffects {
  /** StepChanges.effects 段（setup 段由调度落账产生，见 scheduleEffects.applyScheduleSetup）。 */
  changes: VarChange[];
  /** 动作摘要（step result.action 的数据源；无 action 标记时省略）。 */
  action?: ActionSummary;
  /** 升级摘要（step result.upgrade 的数据源；无 upgrade 标记时省略）。 */
  upgrade?: UpgradeSummary;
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
  rollDice: DicePort,
  contacts: ReadonlyMap<ContactMarker, ResolvedContact>,
): VarChange[] {
  const changes: VarChange[] = [];
  for (const marker of markers) {
    switch (marker.type) {
      case "gm_request":
        changes.push(...setGmTrigger(truth, cid));
        break;
      case "leave": {
        // 离开标记对所有角色（含玩家）统一程序化：组归 0 + timer 置 null（无计时器，待 GM 结算）+ 清频道 + 在场位复位，绝不触发 GM
        const oldGroup = truth.characters.get(cid).group;
        changes.push(
          ...truth.characters.setVars(cid, {
            group: 0,
            timer: null,
            channel: null,
            channel_role: null,
            channel_methods: [],
          }),
        );
        changes.push(...setAppearance(truth, cid, false));
        // 减员至单人 = 新的独奏节奏起点：幸存者 acted 重置（本周期已行动也重来）+ 周期计数 X 归 0，
        // 独奏周期（前台仅 1 人阈值恒为 1）从下一次单人行动起计
        if (oldGroup !== 0) {
          const survivors = Object.keys(truth.characters.all()).filter(
            (c) => truth.characters.get(c).group === oldGroup,
          );
          if (survivors.length === 1) {
            const survivor = survivors[0]!;
            if (truth.characters.get(survivor).acted) {
              changes.push(...truth.characters.setVars(survivor, { acted: false }));
            }
            if (cycleCountOf(truth) !== 0) {
              changes.push(truth.sys.writeRaw("cycles_since_gm", 0));
            }
          }
        }
        break;
      }
      case "recall": {
        const target = normalizeCid(marker.target);
        const state = truth.characters.all()[target];
        if (state === undefined) {
          console.warn(`召回标记指向未知角色 ${target}，已忽略`);
          break;
        }
        // 未结算离开集合：group=0 且 timer=null；timer 归当前 clock（组原到期时刻）、按进组规则归组 + 在场位置位
        if (state.group === 0 && state.timer === null) {
          changes.push(...truth.characters.setVars(target, { timer: truth.world.clock }));
          changes.push(...rederiveGroups(truth, rollDice));
          changes.push(...setAppearance(truth, target, true));
        } else {
          console.warn(`召回标记目标 ${target} 不在未结算离开集合，已忽略`);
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
        for (const target of resolved.targets) {
          changes.push(
            ...truth.characters.setVars(target, {
              channel: id,
              channel_role: "principal",
              channel_methods: [...resolved.methods],
            }),
          );
        }
        changes.push(...setGmTrigger(truth, cid));
        break;
      }
      case "confirm":
        break; // 仅在邀请应答步生效（applyInvitationAnswer）
      case "action":
        break; // 动作在 applyActionMarker 中结算（本函数只处理其它标记）
    }
  }
  return changes;
}

/** 邀请应答分派：有 confirm 标记 → 接受入组；否则拒绝（timer 还原 + 清频道）。 */
function applyInvitationAnswer(
  truth: TruthStores,
  cid: string,
  pkg: DecisionPackage,
  invitation: ActorInvitationContext,
  rollDice: DicePort,
): VarChange[] {
  const accepted = (pkg.markers ?? []).some((m) => m.type === "confirm");
  return accepted
    ? applyConfirm(truth, cid, invitation.contactSeq, rollDice)
    : applyReject(truth, cid, invitation.preInviteTimer);
}

/** 拒绝：timer 自动还原为邀请前值（应答步 setup 的 before）+ 清频道（含角色/方法）；全体持有者因此同地 → 频道自动清除。 */
function applyReject(truth: TruthStores, cid: string, preTimer: number | null): VarChange[] {
  const changes = truth.characters.setVars(cid, {
    timer: preTimer,
    channel: null,
    channel_role: null,
    channel_methods: [],
  });
  changes.push(...cleanupChannels(truth));
  return changes;
}

/**
 * 接受（confirm + 首轮回复）：并入邀请者组（邀请者单人则配对成新组并补投），
 * 先攻 = 已存值组编号对上则复用、否则单独补投；位置 ≠ 组位置 → 先攻 -1；
 * timer 归当前时钟（立即到期）待 GM 重设；首轮回复计入已行动（acted=true）；
 * 入组（含远程，按组籍）在场位置位。
 */
function applyConfirm(truth: TruthStores, cid: string, contactSeq: number, rollDice: DicePort): VarChange[] {
  const current = truth.sys.pipeline.current;
  const steps = [...truth.archive.readAll(), ...(current !== null ? [current] : [])];
  const contactStep = steps.find((s) => s.seq === contactSeq);
  if (contactStep === undefined) {
    console.warn(`confirm 找不到对应 contact 步（seq ${contactSeq}），已忽略`);
    return [];
  }
  const inviter =
    contactStep.kind === "player" ? playerCidOf(truth) : contactStep.kind.slice("character:".length);
  const changes: VarChange[] = [];
  let g = truth.characters.get(inviter).group;
  if (g === 0) {
    // 邀请者单人：配对成新组（全新组合 → 未用过的新 id；邀请者补投先攻）
    g = Math.max(0, ...Object.values(playableCharacters(truth)).map((s) => s.group)) + 1;
    changes.push(...truth.characters.setVars(inviter, { group: g }));
    const inviterInit = truth.characters.get(inviter).initiative;
    if (inviterInit === null || inviterInit.group !== g) {
      changes.push(
        ...truth.characters.setVars(inviter, {
          initiative: { value: rollDice(20) + truth.characters.get(inviter).reaction, group: g },
        }),
      );
    }
  }
  changes.push(...truth.characters.setVars(cid, { group: g }));
  const existing = truth.characters.get(cid).initiative;
  let value =
    existing !== null && existing.group === g && existing.value !== null
      ? existing.value
      : rollDice(20) + truth.characters.get(cid).reaction;
  // 入组位置 ≠ 组位置 → 先攻 -1（远程参与的劣后）
  const gl = groupLocation(simCharsOf(truth), g);
  if (gl !== null && truth.characters.get(cid).location.name !== gl) value -= 1;
  changes.push(...truth.characters.setVars(cid, { initiative: { value, group: g }, timer: truth.world.clock, acted: true }));
  changes.push(...setAppearance(truth, cid, true));
  return changes;
}

/**
 * 角色决策完成效应（玩家/NPC/编辑重放统一入口）：relations 落账 → 决策入工作集 →
 * acted 置位（行动顺序表；邀请应答步不置位——接受由 confirm 效应置位、拒绝不计入已行动）
 * 或邀请应答效应 → action 标记结算 → 其它标记执行。返回 StepChanges.effects 段 + 动作摘要。
 */
export function planActorDecision(draft: TruthStores, ctx: ActorDecisionContext): StepEffects {
  const changes: VarChange[] = [];
  if (ctx.pkg.relations?.length) changes.push(...draft.characters.updateRelations(ctx.cid, ctx.pkg.relations));
  const markers = ctx.pkg.markers ?? [];
  const actionMarker = markers.find((marker): marker is ActionMarker => marker.type === "action");
  const upgradeMarker = markers.find((marker) => marker.type === "upgrade");
  const otherMarkers = markers.filter((marker) => marker.type !== "action" && marker.type !== "upgrade");
  // contact 校验/解析必须先于通知生成：非法联系在此抛错，整步拒绝且不留工作集通知
  const resolvedContacts = new Map<ContactMarker, ResolvedContact>();
  const noticeContacts = new Map<Marker, ContactNoticeData>();
  for (const marker of otherMarkers) {
    if (marker.type !== "contact") continue;
    const resolved = resolveContact(draft, ctx.cid, marker);
    resolvedContacts.set(marker, resolved);
    noticeContacts.set(marker, { targets: resolved.targets, methods: resolved.methods });
  }
  // 决策入工作集 + 非动作标记派生的系统通知条目（纯函数镜像；同 type 固定 ID 复用，
  // 后来者居上）。动作通知由 action 结算追加（id 按 actor 区分）。
  draft.sys.setPipeline({
    working_set: appendNotices(
      [...draft.sys.pipeline.working_set, { cid: ctx.cid, decision: ctx.pkg }],
      noticesOfMarkers(ctx.cid, otherMarkers, noticeContacts),
    ),
  });
  if (ctx.invitation === undefined) changes.push(...draft.characters.setVars(ctx.cid, { acted: true }));
  else changes.push(...applyInvitationAnswer(draft, ctx.cid, ctx.pkg, ctx.invitation, ctx.rollDice));
  // 先加点后动作：升级结算在动作与其它标记之前
  let upgrade: UpgradeSummary | undefined;
  if (upgradeMarker !== undefined) {
    if (ctx.upgradeRuntime === undefined) throw new Error("升级标记缺少结算依赖（upgradeRuntime）：拒绝该步");
    const resolved = ctx.skillFlow?.allocations ?? ctx.upgradeResolved;
    const result = executeUpgradeMarker(draft, {
      cid: ctx.cid,
      marker: upgradeMarker,
      runtime: ctx.upgradeRuntime,
      ...(resolved !== undefined ? { resolved } : {}),
    });
    changes.push(...result.changes);
    upgrade = result.upgrade;
    // 技能线（加点之后）：选中技能/动作整组追加，与该步其它 changes 一次提交；
    // 完整子对话同时留存 result（重开编辑的底稿）
    if (ctx.skillFlow !== undefined) {
      if (ctx.skillFlow.dialogue !== undefined) {
        for (const write of skillWritesOfDialogue(ctx.skillFlow.dialogue)) {
          changes.push(...appendSkillVars(draft, ctx.cid, write, ctx.upgradeRuntime.writeDeps));
        }
      }
      upgrade = {
        ...upgrade,
        skills: ctx.skillFlow.summary,
        ...(ctx.skillFlow.dialogue !== undefined ? { dialogue: ctx.skillFlow.dialogue } : {}),
      };
    }
    // 升级事件处理完成：推进已兑现水位（此前 upgraded 不动，供技能轮数计算）
    const level = draft.characters.get(ctx.cid).level;
    changes.push(...draft.characters.setVars(ctx.cid, { level: { current: level.current, upgraded: level.current } }));
  }
  let action: ActionSummary | undefined;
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
    action = result.action;
  }
  changes.push(...applyMarkers(draft, ctx.cid, otherMarkers, ctx.rollDice, resolvedContacts));
  return {
    changes,
    ...(action === undefined ? {} : { action }),
    ...(upgrade === undefined ? {} : { upgrade }),
  };
}
