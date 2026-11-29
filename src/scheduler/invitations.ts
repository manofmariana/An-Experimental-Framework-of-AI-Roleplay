/**
 * 邀请历史解释（纯逻辑）：InvitationProjection。
 *
 * 邀请两类（kind）：
 * - contact：contact 步登记邀请及全部目标（armed=false）→ GM 步把未生效邀请标 armed →
 *   应答步按稳定 contactSeq 把对应目标标为已应答（accepted 由 application 适配层
 *   从 decision.markers 有无 confirm 显式给出）；登记时记下邀请者侧扩员
 *   mode/publicCids，随 pending 视图交给应答步。
 * - wake：角色步的 wake 标记登记单目标邀请，创建即 armed（不等 GM）；投影同时记下
 *   唤醒前 timer（拒绝还原依据）。应答步同样按 wake 步 seq 落账。
 *
 * 投影是派生缓存：不进 Generation、不进 CommitPlan。正常推进每个提交步增量
 * applyStep 一次；读档/回滚/编辑/直编/灾备恢复后从 archive + current 全量 rebuild。
 */
import type { InvitationMode } from "../types.js";
import type { PendingInvitationView, SchedulerCharacter } from "./derive.js";

/**
 * 提交步的邀请投影视图（适配层从刚提交步构造：kind/seq/decision.markers/invitation.accepted）。
 * kind 约定：actor 步必须是 "character:<cid>" 形——适配层把 player 步转写为
 * character:<playerCid>（投影无 player 概念，与原 actorOf 同语义）；gm/prose 无 actor。
 * wake 标记另带 preWakeTimer（适配层从该步 result.wake 取唤醒效应摘要）。
 */
export interface InvitationStepView {
  seq: number;
  kind: string;
  decisionMarkers?: readonly {
    type: string;
    tool?: string;
    targets?: string[];
    target?: string;
    preWakeTimer?: number | null;
    mode?: InvitationMode | undefined;
    publicCids?: readonly string[] | undefined;
  }[];
  invitation?: { contactSeq: number; accepted: boolean };
}

interface InvitationRecord {
  /** 登记步 seq（contact/wake 步；应答锚） */
  seq: number;
  kind: "contact" | "wake";
  inviter: string;
  /** contact 的工具名；wake 无工具 = 空串 */
  tool: string;
  /** 目标 CID（适配层已归一化，去 @ 前缀） */
  targets: string[];
  /** contact 触发 GM 立即结算 → 其后邀请生效待激活；wake 创建即 armed */
  armed: boolean;
  /** 已应答目标（应答步按登记 seq 落账；接受/拒绝均只应答一次） */
  answered: Set<string>;
  /** contact：邀请者侧扩员模式（缺省 private） */
  mode: InvitationMode;
  /** contact：邀请者侧 public 白名单（缺省 = 全部合格成员） */
  publicCids?: string[];
  /** wake：唤醒前 timer（拒绝还原）；contact 不用 */
  preWakeTimer?: number | null;
}

export class InvitationProjection {
  private invitations: InvitationRecord[] = [];

  /** 从 archive + current 全量重建（读档/回滚/编辑/直编后；成本低，不判断是否影响邀请语义）。 */
  static rebuild(steps: readonly InvitationStepView[]): InvitationProjection {
    const projection = new InvitationProjection();
    for (const step of steps) projection.applyStep(step);
    return projection;
  }

  /** 深拷贝（试投/预览用；正式增量在真相 commit 成功后落到原实例，见 GameSession.finishStep）。 */
  clone(): InvitationProjection {
    const projection = new InvitationProjection();
    projection.invitations = this.invitations.map((inv) => ({
      ...inv,
      targets: [...inv.targets],
      answered: new Set(inv.answered),
      ...(inv.publicCids !== undefined ? { publicCids: [...inv.publicCids] } : {}),
    }));
    return projection;
  }

  /** 增量处理一个新提交步（只在真相事务成功后调用；无关步不改变投影）。 */
  applyStep(step: InvitationStepView): void {
    if (step.kind === "gm") {
      // contact 等待 GM 才生效；wake 创建即 armed，GM 不改变其状态
      for (const inv of this.invitations) {
        if (inv.kind === "contact") inv.armed = true;
      }
      return;
    }
    if (!step.kind.startsWith("character:")) return;
    const actor = step.kind.slice("character:".length);
    for (const marker of step.decisionMarkers ?? []) {
      if (marker.type === "contact" && marker.tool !== undefined && marker.targets !== undefined) {
        const record: InvitationRecord = {
          seq: step.seq,
          kind: "contact",
          inviter: actor,
          tool: marker.tool,
          targets: [...marker.targets],
          armed: false,
          answered: new Set(),
          mode: marker.mode ?? "private",
        };
        if (marker.publicCids !== undefined) record.publicCids = [...marker.publicCids];
        this.invitations.push(record);
      } else if (marker.type === "wake" && marker.target !== undefined) {
        const record: InvitationRecord = {
          seq: step.seq,
          kind: "wake",
          inviter: actor,
          tool: "",
          targets: [marker.target],
          armed: true,
          answered: new Set(),
          mode: "private",
        };
        if (marker.preWakeTimer !== undefined) record.preWakeTimer = marker.preWakeTimer;
        this.invitations.push(record);
      }
    }
    if (step.invitation !== undefined) {
      const inv = this.invitations.find((i) => i.seq === step.invitation!.contactSeq);
      inv?.answered.add(actor);
    }
  }

  /**
   * 当前应应答的受邀者。
   * contact（原规则）：邀请已生效（armed）、邀请者在前台组、目标未删除且未与邀请者同组、未应答；
   * 多目标按先攻降序、同值 CID 升序取下一 pending 目标。
   * wake（创建即 armed）：不要求邀请者在前台（唤醒可把目标从其组弹出并立即应答）；
   * 额外过滤目标仍存在、未应答、与邀请者同地、无频道、不在邀请者当前组，且唤醒前
   * 处于后台（preWakeTimer === null 或 > clock；当前 timer 已被唤醒改为 clock，不能按现看）。
   */
  nextPending(
    front: readonly string[],
    chars: Record<string, SchedulerCharacter>,
    clock: number = Number.POSITIVE_INFINITY,
  ): PendingInvitationView | null {
    for (const inv of this.invitations) {
      if (inv.kind === "contact") {
        if (!inv.armed) continue;
        const inviter = chars[inv.inviter];
        if (inviter === undefined || !front.includes(inv.inviter)) continue;
        const pending = inv.targets
          .filter((t) => t !== inv.inviter && chars[t] !== undefined && !inv.answered.has(t))
          .filter((t) => inviter.group === 0 || chars[t]!.group !== inviter.group);
        if (pending.length === 0) continue;
        pending.sort(
          (a, b) =>
            (chars[b]!.initiative?.value ?? Number.NEGATIVE_INFINITY) -
              (chars[a]!.initiative?.value ?? Number.NEGATIVE_INFINITY) || a.localeCompare(b),
        );
        return {
          kind: "contact",
          contactSeq: inv.seq,
          inviter: inv.inviter,
          tool: inv.tool,
          target: pending[0]!,
          mode: inv.mode,
          ...(inv.publicCids !== undefined ? { publicCids: [...inv.publicCids] } : {}),
        };
      }
      if (!inv.armed) continue;
      const inviter = chars[inv.inviter];
      if (inviter === undefined) continue;
      const target = inv.targets[0];
      if (target === undefined || target === inv.inviter) continue;
      const state = chars[target];
      if (state === undefined || inv.answered.has(target)) continue;
      if (state.location.name !== inviter.location.name) continue;
      if (inviter.group !== 0 && state.group === inviter.group) continue;
      if (state.channel !== null) continue;
      const timer = inv.preWakeTimer === undefined ? state.timer : inv.preWakeTimer;
      if (!(timer === null || (timer !== null && timer > clock))) continue;
      return {
        kind: "wake",
        contactSeq: inv.seq,
        inviter: inv.inviter,
        tool: "",
        target,
        preWakeTimer: timer,
      };
    }
    return null;
  }
}
