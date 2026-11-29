/**
 * 工作集投影：
 * rebuildWorkingSet 与 preGmWorkingSet 的合并纯函数——从给定步骤序列中找到最后一个
 * gm/prose 边界，收集其后的 player/character 步（player 步转写为 {cid: playerCid}，
 * 与落账同形；标记派生的系统通知条目经同一纯函数再生——重建与落账逐字节一致；
 * 动作通知条目从该步 result.action 的动作身份与已渲染文案重建，不重新读动作定义）。
 * 投影函数不知道调用场景：调用方负责传入正确的步骤切片——
 * 回滚传「archive 到目标前 + 目标 current」，GM 编辑传「不含当前 GM 的 archive」。
 * （切片末步本身是 gm/prose 时边界即末位，结果自然为空，无需额外模式参数。）
 */
import type { ActionSummary } from "./actionEffects.js";
import {
  actionNoticeEntryOf,
  appendNotices,
  noticesOfMarkers,
  type ContactNoticeData,
  type WorkingSetEntry,
  type WorkingSetNoticeEntry,
} from "../truth/workingSet.js";
import type { ContactMarker, DecisionPackage, Marker } from "../types.js";

/** 投影输入的最小步形状（archive 条目与流水线 current 均满足）。 */
export interface ProjectionStep {
  kind: string;
  result?: unknown;
}

/** 步骤 result.action 的动作摘要读取（残缺/旧档 = null，跳过而非抛错）。 */
function actionSummaryOf(result: unknown): ActionSummary | null {
  const action = (result as { action?: unknown } | null)?.action;
  if (typeof action !== "object" || action === null || Array.isArray(action)) return null;
  const candidate = action as Record<string, unknown>;
  if (
    typeof candidate["actionId"] !== "string" ||
    typeof candidate["actionName"] !== "string" ||
    typeof candidate["noticeText"] !== "string" ||
    !Array.isArray(candidate["targets"]) ||
    candidate["targets"].some((target) => typeof target !== "string")
  ) {
    return null;
  }
  return {
    actionId: candidate["actionId"],
    actionName: candidate["actionName"],
    targets: [...(candidate["targets"] as string[])],
    noticeText: candidate["noticeText"],
  };
}

/** contact 通知重建所需的已解析数据（调用方按当前角色 tools 解析）。 */
export type ContactDataResolver = (actor: string, marker: ContactMarker) => ContactNoticeData;

export function projectWorkingSet(
  steps: readonly ProjectionStep[],
  playerCid: string,
  resolveContact?: ContactDataResolver,
): WorkingSetEntry[] {
  let boundary = -1;
  steps.forEach((s, i) => {
    if (s.kind === "gm" || s.kind === "prose") boundary = i;
  });
  const out: WorkingSetEntry[] = [];
  for (const s of steps.slice(boundary + 1)) {
    if (s.kind === "player") {
      // 与 stepPlayer 落账同形（{cid, decision}）：投影逐字节还原原工作集
      pushActorEntry(
        out,
        playerCid,
        (s.result as { decision: DecisionPackage }).decision,
        actionSummaryOf(s.result),
        resolveContact,
      );
    } else if (s.kind.startsWith("character:")) {
      pushActorEntry(
        out,
        s.kind.slice("character:".length),
        (s.result as { decision: DecisionPackage }).decision,
        actionSummaryOf(s.result),
        resolveContact,
      );
    }
  }
  return out;
}

/** 言行条目 + 其标记派生的通知条目 + 动作通知（与 planActorDecision 落账同一纯函数 → 重建逐字节一致）。 */
function pushActorEntry(
  out: WorkingSetEntry[],
  cid: string,
  decision: DecisionPackage,
  action: ActionSummary | null,
  resolveContact: ContactDataResolver | undefined,
): void {
  out.push({ cid, decision });
  const markers = decision.markers ?? [];
  const contactData = new Map<Marker, ContactNoticeData>();
  for (const marker of markers) {
    if (marker.type !== "contact") continue;
    const resolved = resolveContact?.(cid, marker);
    if (resolved === undefined) {
      throw new Error(`contact 通知重建缺少已解析数据（工具「${marker.tool}」）：调用方必须提供解析器`);
    }
    contactData.set(marker, resolved);
  }
  const notices = noticesOfMarkers(cid, markers, contactData);
  if (action !== null) {
    notices.push(
      actionNoticeEntryOf({
        actor: cid,
        targets: action.targets,
        actionId: action.actionId,
        actionName: action.actionName,
        text: action.noticeText,
      }),
    );
  }
  if (notices.length > 0) {
    const merged = appendNotices(out, notices);
    out.length = 0;
    out.push(...merged);
  }
}

/** 通知条目并入（同 ID 后来者居上；与落账 appendNotices 同一算子）。 */
export function pushNotices(out: WorkingSetEntry[], entry: WorkingSetNoticeEntry): void {
  const merged = appendNotices(out, [entry]);
  out.length = 0;
  out.push(...merged);
}
