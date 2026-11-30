/**
 * 邀请应答决策包组装（纯逻辑，零 DOM 零网络；node:test 可直接 import）。
 *
 * 玩家作为待答邀请目标时的应答语义：
 * - 接受 = 视同 NPC 输出 confirm 标记（唯一），随玩家当前输入一起提交；
 * - 拒绝 = 不立任何标记，只提交玩家当前输入（作为理由）；
 * - 两类应答都不并入 action/upgrade 标记，输入区已有的 confirm 一并清理。
 * 其它普通标记（gm_request/leave/contact/wake 等）原样保留。
 */

/**
 * 把输入区 buildPayload() 的 JSON 串重组成邀请应答决策包。
 * 过滤后无标记时省略 markers 键（契约要求 markers 出现即至少一条）。
 * @param {string} text 输入区合法决策包 JSON（调用方保证 buildPayload() 非 null）
 * @param {boolean} accept true = 接受（写入唯一 confirm）；false = 拒绝（不写标记）
 * @returns {string} 重组后的决策包 JSON
 */
export function buildInvitationAnswerPayload(text, accept) {
  const pkg = JSON.parse(text);
  const kept = Array.isArray(pkg.markers)
    ? pkg.markers.filter((m) => m?.type !== "action" && m?.type !== "upgrade" && m?.type !== "confirm")
    : [];
  if (accept) kept.push({ type: "confirm" });
  if (kept.length > 0) pkg.markers = kept;
  else delete pkg.markers;
  return JSON.stringify(pkg);
}

/**
 * 邀请应答按钮可见性：仅主控输入区（上帝模式主发送钮与主控面板均隐藏，
 * 接受/拒绝一并隐藏，避免点击必然触发「输入不合法」）+ 待答邀请 + 玩家回合。
 * @param {{ pendingInvitation: object | null, phase: string } | null | undefined} pipeline
 * @param {"main" | "god"} mode 输入区模式
 * @returns {boolean}
 */
export function invitationAnswerVisible(pipeline, mode) {
  return mode !== "god" && pipeline?.pendingInvitation != null && pipeline.phase === "await_player";
}
