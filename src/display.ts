import type { OverflowResolution } from "./truth/varCategory.js";
import type { AdjudicationPackage, DecisionPackage } from "./types.js";

/** 分类数组满容量的溢出选择请求（交互策略 ask-oldest / force-choose / ask-choose）。 */
export interface OverflowChoiceRequest {
  /** 本次选择请求 ID（客户端应答原样回带）。 */
  requestId: string;
  policy: "ask-oldest" | "force-choose" | "ask-choose";
  category: string;
  /** 绝对真值路径，如 characters.C0.equipments.head。 */
  arrayPath: string;
  maxItems: number;
  /** 当前数组元素（只读副本）。 */
  existing: readonly unknown[];
  /** 待插入元素。 */
  incoming: unknown;
}

/** NPC 独占界面事件进行态通知（驱动主界面“角色正在处理 XX”等待态）。 */
export interface UiEventBusyNotice {
  active: boolean;
  cid: string;
  name?: string;
  event: string;
  title?: string;
  round?: number;
  maxRounds?: number;
  phase?: "deciding" | "generating";
}

/**
 * 显示层接口（UI 协议层）：让"所有活动可见"（每个 agent 的调用、流式输出、重试、摘要），
 * 并提供人机交互请求唯一入口——分类数组溢出选择（overflowChoice/resolveOverflowChoice），
 * 由 WebUI 实现；CLI/headless 不实现 = 回落确定性行为（溢出淘汰最旧）。
 */
export interface Display {
  /** agent 开始一次 LLM 调用（打印分段小标题；turn 为真实轮次；
   *  activationId = 消息身份（D2，`${runId}:act:${n}`），CLI 等不感知身份的实现可忽略） */
  agentStart(agent: string, title: string, turn?: number, activationId?: string): void;
  /** 流式增量（逐 token） */
  delta(agent: string, text: string): void;
  /** 思维链流式增量（推理模型；非推理模型不触发） */
  reasoningDelta(agent: string, text: string): void;
  /** 一次调用的流式输出结束（收尾换行等） */
  agentEnd(agent: string): void;
  /** 解析成功后的结构化摘要 */
  summary(agent: string, text: string): void;
  /** 结构化解析失败、即将重试 */
  retry(agent: string, attempt: number, reason: string): void;
  /** 角色决策包解析成功（结构化展示用；CLI 可不实现） */
  decision?(agent: string, pkg: DecisionPackage, turn?: number): void;
  /** GM 裁决包解析成功（结构化展示用；CLI 可不实现） */
  adjudication?(agent: string, pkg: AdjudicationPackage, turn?: number): void;
  /** 分类数组满容量的溢出选择（WebUI 实现；缺省 = 确定性淘汰最旧） */
  overflowChoice?(request: OverflowChoiceRequest, signal: AbortSignal): Promise<OverflowResolution>;
  /** 溢出选择收口（controller 调用；无在途请求或请求 ID 不符即抛错） */
  resolveOverflowChoice?(requestId: string, resolution: OverflowResolution): void;
  /** NPC 独占界面事件进行态通知（WebUI 实现；CLI/headless 可省略） */
  uiEventBusy?(notice: UiEventBusyNotice): void;
}

