/**
 * web/invitation-answer.js 的类型声明（供 TS 测试 import；权威运行时行为见 invitation-answer.js）。
 */
/** 邀请应答决策包组装：接受追加唯一 confirm；拒绝不写标记；两者都清理 action/upgrade/confirm。 */
export function buildInvitationAnswerPayload(text: string, accept: boolean): string;
