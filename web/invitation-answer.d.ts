/**
 * web/invitation-answer.js 的类型声明（供 TS 测试 import；权威运行时行为见 invitation-answer.js）。
 */
/** 邀请应答决策包组装：接受追加唯一 confirm；拒绝不写标记；两者都清理 action/upgrade/confirm。 */
export function buildInvitationAnswerPayload(text: string, accept: boolean): string;

/** 邀请应答按钮可见性：主控模式 + 待答邀请非空 + phase=await_player（上帝模式恒 false）。 */
export function invitationAnswerVisible(
  pipeline: { pendingInvitation: unknown; phase: string } | null | undefined,
  mode: "main" | "god",
): boolean;
