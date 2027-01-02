/**
 * NPC 独占界面事件多轮执行器（application 层）：
 * 同构驱动 NPC 在 immediate 独占界面事件子阶段内循环决策：
 * - call_generator：零副作用预览生成候选，并受 npcMaxCalls / maxCalls 配额限制；
 * - submit({ vars, done, summary })：校验并独立提交变更（done: false 保留事件继续下一轮）；
 * - dismiss({ summary })：放弃并结束事件。
 * 入口自动执行配置了 autoRun === true 且尚未调用过的生成器；到达 maxRounds 硬上限时安全 dismiss；
 * finally 恒广播 active: false。
 */
import type { CharacterActivation, NpcUiEventGeneratorSummary } from "../agents/character.js";
import type { RenderHost } from "../compile/render.js";
import type { Display, UiEventBusyNotice } from "../display.js";
import { LLMAbortedError } from "../llm/chatPort.js";
import { cloneTruth, type TruthStores } from "../truth/stores.js";
import { parseSys } from "../truth/sysStore.js";
import { varWriteDepsOf } from "../truth/varWrite.js";
import type { NpcUiEventAction } from "../types.js";
import type { PendingUiEvent, UiEventGeneratorConfig } from "../vars/uiEvents.js";
import { applyControlledUiEventVarPatch } from "./actorEffects.js";
import { buildCharacterVisibleContext, sliceVisibleContext } from "./statusbarProjection.js";

export interface NpcUiEventPreviewGenerateOptions {
  spec?: string;
  count?: number;
  excludeNames?: string[];
}

export interface NpcUiEventPreviewGenerateItem {
  instance: Record<string, unknown>;
  action?: unknown;
  key?: string;
}

export interface NpcUiEventPreviewGenerateResult {
  event: string;
  generator: string;
  items: NpcUiEventPreviewGenerateItem[];
  remainingCalls: number;
}

export interface NpcUiEventFlowDeps {
  pending: PendingUiEvent;
  cid: string;
  name: string;
  seq: number;
  character: CharacterActivation;
  getTruth: () => TruthStores;
  buildHost: (truth: TruthStores) => RenderHost;
  previewGenerate: (
    generatorId: string,
    options?: NpcUiEventPreviewGenerateOptions,
  ) => Promise<NpcUiEventPreviewGenerateResult>;
  commitSubmit: (
    vars: Record<string, unknown>,
    options: { done: boolean; summary?: string },
  ) => Promise<void> | void;
  commitDismiss: (options: { summary?: string }) => Promise<void> | void;
  onProgress?: (notice: UiEventBusyNotice) => void;
  signal: AbortSignal;
  display?: Display;
}

export interface NpcUiEventFlowResult {
  outcome: "submitted" | "dismissed" | "max_rounds" | "missing_config";
  roundsUsed: number;
  summary?: string;
}

function npcMaxCallsOf(gen: UiEventGeneratorConfig): number {
  return gen.npcMaxCalls ?? Math.min(gen.maxCalls ?? 5, 3);
}

function summarizeGenerators(
  generators: Record<string, UiEventGeneratorConfig> | undefined,
  callCounts: Record<string, number>,
): NpcUiEventGeneratorSummary[] {
  if (generators === undefined) return [];
  return Object.values(generators).map((gen) => ({
    id: gen.id,
    typeName: gen.typeName,
    ...(gen.specHint !== undefined ? { specHint: gen.specHint } : {}),
    defaultCount: gen.defaultCount ?? 1,
    maxCount: gen.maxCount ?? 10,
    withAction: gen.withAction === true,
    remainingCalls: Math.max(0, npcMaxCallsOf(gen) - (callCounts[gen.id] ?? 0)),
  }));
}

function formatGeneratedHistory(
  generatorId: string,
  items: readonly NpcUiEventPreviewGenerateItem[],
  remainingCalls: number,
  autoRun: boolean,
): string {
  const prefix = autoRun ? `初始自动生成[${generatorId}]` : `生成器[${generatorId}]`;
  return `${prefix}（剩余次数 ${remainingCalls}）：${JSON.stringify(items)}`;
}

/**
 * 执行 NPC 独占界面事件多轮流程。
 * 每次 submit / dismiss 均通过回调产生独立提交，finally 恒清理 busy 状态。
 */
export async function executeNpcUiEventFlow(deps: NpcUiEventFlowDeps): Promise<NpcUiEventFlowResult> {
  const { pending, cid, name, signal } = deps;
  const initialTruth = deps.getTruth();
  const initialSys = parseSys(initialTruth.sys.saveData());
  const entry = initialSys.uiEventsRegistry[pending.event];
  const title = entry?.title;
  const emit = (notice: UiEventBusyNotice): void => {
    deps.onProgress?.(notice);
  };

  try {
    if (entry === undefined || entry.npc === undefined) {
      const reason = `事件 "${pending.event}" 缺少 NPC 交互配置，已自动结束`;
      await deps.commitDismiss({ summary: reason });
      return { outcome: "missing_config", roundsUsed: 0, summary: reason };
    }

    const npcConfig = entry.npc;
    const maxRounds = npcConfig.maxRounds ?? 6;
    const callCounts: Record<string, number> = { ...(pending.generateCalls ?? {}) };
    const history: string[] = [];
    const generators = entry.generators;

    if (generators !== undefined) {
      for (const gen of Object.values(generators)) {
        if (gen.autoRun !== true) continue;
        if ((callCounts[gen.id] ?? 0) > 0) continue;
        if (signal.aborted) throw new LLMAbortedError("", "");
        emit({
          active: true,
          cid,
          name,
          event: pending.event,
          ...(title !== undefined ? { title } : {}),
          round: 1,
          maxRounds,
          phase: "generating",
        });
        const generated = await deps.previewGenerate(gen.id, { count: gen.defaultCount ?? 1 });
        callCounts[gen.id] = (callCounts[gen.id] ?? 0) + 1;
        history.push(formatGeneratedHistory(gen.id, generated.items, generated.remainingCalls, true));
      }
    }

    for (let round = 1; round <= maxRounds; round += 1) {
      if (signal.aborted) throw new LLMAbortedError("", "");
      emit({
        active: true,
        cid,
        name,
        event: pending.event,
        ...(title !== undefined ? { title } : {}),
        round,
        maxRounds,
        phase: "deciding",
      });

      const truth = deps.getTruth();
      const parsedSys = parseSys(truth.sys.saveData());
      const visible =
        npcConfig.contextPaths !== undefined && npcConfig.contextPaths.length > 0
          ? buildCharacterVisibleContext(truth, parsedSys, cid)
          : null;
      const contextSlices =
        npcConfig.contextPaths !== undefined && npcConfig.contextPaths.length > 0 && visible !== null
          ? sliceVisibleContext(visible, npcConfig.contextPaths)
          : undefined;
      const genSummaries = summarizeGenerators(generators, callCounts);

      const validate = (act: NpcUiEventAction): void => {
        if (act.action === "call_generator") {
          const gen = generators?.[act.generator];
          if (gen === undefined) {
            const available = generators !== undefined ? Object.keys(generators).join("、") : "（无）";
            throw new Error(`未知生成器 "${act.generator}"（可用：${available}）`);
          }
          const used = callCounts[gen.id] ?? 0;
          const maxCalls = npcMaxCallsOf(gen);
          if (used >= maxCalls) {
            throw new Error(`生成器 "${gen.id}" 调用次数已达上限（${maxCalls}）`);
          }
          if (act.count !== undefined && act.count > (gen.maxCount ?? 10)) {
            throw new Error(`生成器 "${gen.id}" 单次数量 ${act.count} 超过上限 ${gen.maxCount ?? 10}`);
          }
          return;
        }
        if (act.action === "submit") {
          if (Object.keys(act.vars).length === 0) {
            throw new Error("submit 的 vars 不能为空对象；若放弃请使用 dismiss");
          }
          const dryDraft = cloneTruth(truth);
          const editDeps = varWriteDepsOf(parsedSys, new Set(dryDraft.characters.cids()));
          applyControlledUiEventVarPatch(dryDraft, cid, act.vars, {
            parsedSys,
            editDeps,
            actorPrefix: "self",
            ...(npcConfig.allowedPaths !== undefined ? { allowedPaths: npcConfig.allowedPaths } : {}),
          });
        }
      };

      const { action: chosen } = await deps.character.handleUiEvent(
        deps.buildHost(truth),
        {
          event: pending.event,
          ...(title !== undefined ? { title } : {}),
          prompt: npcConfig.prompt,
          payload: pending.payload,
          ...(contextSlices !== undefined ? { contextSlices } : {}),
          ...(npcConfig.allowedPaths !== undefined ? { allowedPaths: npcConfig.allowedPaths } : {}),
          ...(npcConfig.returnSyntax !== undefined ? { returnSyntax: npcConfig.returnSyntax } : {}),
          ...(genSummaries.length > 0 ? { generators: genSummaries } : {}),
          round,
          maxRounds,
          history,
          validate,
        },
        deps.seq,
        signal,
        deps.display,
      );

      if (chosen.action === "call_generator") {
        emit({
          active: true,
          cid,
          name,
          event: pending.event,
          ...(title !== undefined ? { title } : {}),
          round,
          maxRounds,
          phase: "generating",
        });
        const generated = await deps.previewGenerate(chosen.generator, {
          ...(chosen.spec !== undefined ? { spec: chosen.spec } : {}),
          ...(chosen.count !== undefined ? { count: chosen.count } : {}),
          ...(chosen.excludeNames !== undefined ? { excludeNames: chosen.excludeNames } : {}),
        });
        callCounts[chosen.generator] = (callCounts[chosen.generator] ?? 0) + 1;
        history.push(
          formatGeneratedHistory(chosen.generator, generated.items, generated.remainingCalls, false),
        );
        continue;
      }

      if (chosen.action === "submit") {
        const done = chosen.done ?? true;
        await deps.commitSubmit(chosen.vars, {
          done,
          ...(chosen.summary !== undefined ? { summary: chosen.summary } : {}),
        });
        if (done) {
          return {
            outcome: "submitted",
            roundsUsed: round,
            ...(chosen.summary !== undefined ? { summary: chosen.summary } : {}),
          };
        }
        history.push(
          `第 ${round} 轮已提交阶段变更（继续本事件）${chosen.summary !== undefined ? `：${chosen.summary}` : ""}`,
        );
        continue;
      }

      await deps.commitDismiss({
        ...(chosen.summary !== undefined ? { summary: chosen.summary } : {}),
      });
      return {
        outcome: "dismissed",
        roundsUsed: round,
        ...(chosen.summary !== undefined ? { summary: chosen.summary } : {}),
      };
    }

    const capSummary = "达到最大轮次自动结束";
    await deps.commitDismiss({ summary: capSummary });
    return { outcome: "max_rounds", roundsUsed: maxRounds, summary: capSummary };
  } finally {
    emit({
      active: false,
      cid,
      name,
      event: pending.event,
      ...(title !== undefined ? { title } : {}),
    });
  }
}
