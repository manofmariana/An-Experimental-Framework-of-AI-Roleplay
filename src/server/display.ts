import type { Display, OverflowChoiceRequest, UiEventBusyNotice } from "../display.js";
import { LLMAbortedError } from "../llm/chatPort.js";
import type { OverflowResolution } from "../truth/varCategory.js";
import type { AdjudicationPackage, DecisionPackage } from "../types.js";
import type { ServerMessage } from "./ws-protocol.js";

/** 在途分类数组溢出选择（同一时刻至多一个）。 */
interface PendingOverflowChoice {
  /** 本次选择请求 ID（= 下行 choiceId，客户端应答原样回带）。 */
  choiceId: string;
  request: OverflowChoiceRequest;
  resolve: (resolution: OverflowResolution) => void;
}

/**
 * WebDisplay：Display 接口的 WebSocket 实现。
 * 构造绑定 runId；agentStart 记录当前 activationId（GameSession 经可选第 4 参传入），
 * 每条流式消息盖 {runId, activationId}——前端只接受当前 run/activation 的增量，
 * 旧 run/旧 activation 的晚到消息直接被丢弃。agentEnd 清空当前 activationId。
 * summary 不再产生下行消息（前端已不渲染；CLI display 不受影响）。
 */
export class WebDisplay implements Display {
  /** 当前在途 activation 的 ID（agentStart 记录，agentEnd 清空；无在途为 null）。 */
  private activationId: string | null = null;
  /** 在途分类数组溢出选择（resolveOverflowChoice 收口；abort 时清空并拒绝）。 */
  private pendingOverflow: PendingOverflowChoice | null = null;

  constructor(
    private runId: string,
    private broadcast: (msg: ServerMessage) => void,
  ) {}

  /** 流式消息公共身份（activationId 缺失 = 空串，GameSession 路径恒有值）。 */
  private identity(): { runId: string; activationId: string } {
    return { runId: this.runId, activationId: this.activationId ?? "" };
  }

  agentStart(agent: string, title: string, turn?: number, activationId?: string): void {
    this.activationId = activationId ?? null;
    this.broadcast({ ...this.identity(), type: "agent_start", agent, title, turn: turn ?? 0 });
  }

  delta(agent: string, text: string): void {
    this.broadcast({ ...this.identity(), type: "delta", agent, text });
  }

  reasoningDelta(agent: string, text: string): void {
    this.broadcast({ ...this.identity(), type: "reasoning", agent, text });
  }

  agentEnd(agent: string): void {
    this.broadcast({ ...this.identity(), type: "agent_end", agent });
    this.activationId = null;
  }

  /** 摘要无下行消息（协议无 summary 类型，前端不渲染）。 */
  summary(_agent: string, _text: string): void {}

  /** 分类数组溢出选择：广播请求并等待 overflow_choice 命令应答（abort = 交给流程走 interrupted）。 */
  overflowChoice(request: OverflowChoiceRequest, signal: AbortSignal): Promise<OverflowResolution> {
    if (this.pendingOverflow !== null) throw new Error("已有待处理的溢出选择");
    if (signal.aborted) return Promise.reject(new LLMAbortedError("", ""));
    const choiceId = request.requestId;
    return new Promise<OverflowResolution>((resolve, reject) => {
      const onAbort = (): void => {
        this.pendingOverflow = null;
        reject(new LLMAbortedError("", ""));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingOverflow = {
        choiceId,
        request,
        resolve: (resolution) => {
          signal.removeEventListener("abort", onAbort);
          this.pendingOverflow = null;
          resolve(resolution);
        },
      };
      this.broadcast(this.overflowChoiceRequestMessage(choiceId, request));
    });
  }

  /** controller 收口：校验 choiceId 后交给在途 Promise；无在途/ID 不符 = 抛错。 */
  resolveOverflowChoice(choiceId: string, resolution: OverflowResolution): void {
    const pending = this.pendingOverflow;
    if (pending === null) throw new Error("没有待处理的溢出选择（可能已被停止或会话已切换）");
    if (pending.choiceId !== choiceId) {
      throw new Error(`溢出选择请求不符：待处理 ${pending.choiceId}，收到 ${choiceId}`);
    }
    pending.resolve(resolution);
    this.broadcast({
      ...this.identity(),
      type: "overflow_choice_settled",
      agent: `overflow:${pending.request.category}`,
      choiceId,
      resolution,
    });
  }

  /** 重连重发用：当前在途溢出选择（无 = null）。 */
  pendingOverflowChoice(): { choiceId: string; request: OverflowChoiceRequest } | null {
    return this.pendingOverflow === null
      ? null
      : { choiceId: this.pendingOverflow.choiceId, request: this.pendingOverflow.request };
  }

  /** 重连重发：把在途溢出选择请求再广播一次（无在途 = no-op）。 */
  resendOverflowChoice(): void {
    const pending = this.pendingOverflow;
    if (pending === null) return;
    this.broadcast(this.overflowChoiceRequestMessage(pending.choiceId, pending.request));
  }

  /** 溢出选择请求下行消息（首发与重连重发同形）。 */
  private overflowChoiceRequestMessage(choiceId: string, request: OverflowChoiceRequest): ServerMessage {
    return {
      ...this.identity(),
      type: "overflow_choice_request",
      agent: `overflow:${request.category}`,
      choiceId,
      policy: request.policy,
      category: request.category,
      arrayPath: request.arrayPath,
      maxItems: request.maxItems,
      existing: [...request.existing],
      incoming: request.incoming,
    };
  }

  retry(agent: string, attempt: number, reason: string): void {
    this.broadcast({ ...this.identity(), type: "retry", agent, attempt, reason });
  }

  decision(agent: string, pkg: DecisionPackage, turn?: number): void {
    this.broadcast({ ...this.identity(), type: "decision", agent, pkg, turn: turn ?? 0 });
  }

  adjudication(agent: string, pkg: AdjudicationPackage, turn?: number): void {
    this.broadcast({ ...this.identity(), type: "adjudication", agent, pkg, turn: turn ?? 0 });
  }

  uiEventBusy(notice: UiEventBusyNotice): void {
    this.broadcast({ type: "ui_event_busy", ...notice });
  }
}
