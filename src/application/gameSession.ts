/**
 * GameSession 会话内核（装配逻辑在 sessionFactory.ts，
 * 命令串行/会话切换在 sessionCoordinator.ts，历史展示在 historyProjection.ts）。
 *
 * 主循环（无判定轮与标记体系）。
 * 调度 = 扫描角色 timer 取最小（时钟只在弹出时跳转）；单活跃组不变量——同刻多组按
 * orderGroups 串行，组内行动顺序 = initiative 变量现排（行动顺序表，acted 角色变量）；
 * 周期完成 X+1（世界变量 cycles_since_gm），X 达 N 周期末 GM，任何 GM 激活后 X 清零；
 * 标记（gm_request/leave/contact/confirm）程序即时执行，全部走 StepChanges；
 * action 标记（world.actions 动作定义）在决策步内由 planActorDecision 结算（与该步同一批
 * changes、一次提交，不产生独立动作步）。
 * 轮游标不存快照——deriveNext 从角色变量 + archive seq 序列现推（回溯零特例）；
 * phase 不落盘（v7）——pipelineInfo 一律 phaseOf(deriveNext(...)) 现算。
 * 每步：seq++ → 归档上一步（world.json 流水线 current → archive.json）→
 * 执行本步（效果统一经效果规划器：planActorDecision/planGmAdjudication）→
 * 结果 + StepChanges（setup/effects 分段）写流水线 current → 步边界整代提交
 * （整代快照：七 Store 纯内存，提交经 CommitExecutor → GenerationRepository 一次写整
 * Generation，唯一写盘出口）。
 */
import { z } from "zod";
import { CharacterActivation } from "../agents/character.js";
import { GmActivation, validateAdjudicationRound } from "../agents/gm.js";
import { extractJson } from "../agents/json.js";
import { ProseActivation } from "../agents/prose.js";
import type { SkillActivation } from "../agents/skill.js";
import {
  AGENT_KINDS,
  DEFAULT_GM_INTERVAL_CYCLES,
  DEFAULT_PROSE_WINDOW_TURNS,
  DEFAULT_WORLD_SET,
  type AgentKind,
  type LLMConfig,
} from "../config.js";
import type { UserSettings } from "../contracts/config.js";
import type { Display, OverflowChoiceRequest } from "../display.js";
import type { OverflowResolution } from "../truth/varCategory.js";
import { readCacheStats } from "../llm/cacheStats.js";
import { LLMAbortedError, type ConfigurableChatPort } from "../llm/chatPort.js";
import { rollDice as rollDie, withRollContext, wrapDicePort, type DicePort, type RollRecord } from "../ports.js";
import {
  deriveNext,
  expectedGmDurationCids,
  phaseOf,
  selectFront,
  selectImmediateUiEvent,
  selectPendingInvitation,
  type DerivedPhase,
  type NextCommand,
  type PendingImmediateUiEvent,
  type PendingInvitationView,
  type SchedulerCharacter,
  type SchedulerSnapshot,
} from "../scheduler/derive.js";
import {
  evaluateIncident,
  mismatchD,
  renderFortune,
  rollFortune,
  type IncidentConfig,
  type IncidentHit,
  type SleepingGroup,
} from "../scheduler/incident.js";
import { groupLocationOf, leafCoordOf, nextStatusDue, sameLocation, type SimChar } from "../scheduler/simulator.js";
import type { ActionDefinition } from "../truth/actionsStore.js";
import { actionReaderScope, actorAbilitiesViewOf, readActionScope } from "../truth/actionCatalog.js";
import { SYSTEM_OMNISCIENT_TAG } from "../tags/registry.js";
import { ArchiveStore, buildArchiveEntry, type ArchiveEntry } from "../truth/archive.js";
import { CharactersStore, type CharacterState, type CharacterTree } from "../truth/charactersStore.js";
import { CommitExecutor, type CommitReason } from "../truth/commitExecutor.js";
import { EventsStore, scanEventWatermark } from "../truth/events.js";
import type { GenerationRepository, SaveSet } from "../truth/generationRepository.js";
import { normalizeCid } from "../truth/identity.js";
import { LoreStore } from "../truth/loreStore.js";
import { PROMPT_MATRIX, PromptsStore } from "../truth/promptsStore.js";
import { deepFreeze, type DeepReadonly } from "../truth/snapshot.js";
import { adoptTruth, cloneTruth, collectSave, type TruthStores } from "../truth/stores.js";
import { parseSys, SysStore, type ParsedSys, type Pipeline, type PipelineCurrent } from "../truth/sysStore.js";
import { getByPath, type VarChange } from "../truth/varChanges.js";
import { diffStateTrees } from "../truth/varDiff.js";
import { applyVarDeltas, bindCascade, cascadeAllRoots, varWriteDepsOf, writeVars } from "../truth/varWrite.js";
import { CHARACTER_FIELD_POLICY, unitTierOfTree, validateFrameworkTree } from "../vars/systemChar.js";
import { WORLD_FIELD_POLICY } from "../vars/systemWorld.js";
import { normalizeInstance, validateRequiredNodes } from "../vars/tree.js";
import type { PendingUiEvent, UiEventMode, UiEventScope } from "../vars/uiEvents.js";
import { validateDecisionAbilities, type ActorAbilitiesView } from "../vars/abilities.js";
import { DisposedSessionError } from "../truth/validation/errors.js";
import {
  emptyStepChanges,
  flatChanges,
  WorldStore,
  type StepChanges,
} from "../truth/worldStore.js";
import {
  AdjudicationPackageSchema,
  DecisionPackageSchema,
  IncidentPackageSchema,
  type ActionMarker,
  type AdjudicationPackage,
  type CacheStat,
  type CharOpRequest,
  type DecisionPackage,
  type DirectiveMode,
  type Event,
  type GenerateOpRequest,
  type UiEventGenerateRequest,
} from "../types.js";
import {
  applyControlledUiEventVarPatch,
  isPersistentUiEventVisibleTo,
  planActorDecision,
  validateActorUiEventResponses,
  type ActorInvitationContext,
} from "./actorEffects.js";
import { assertActionUsable, type ActionRuntime } from "./actionEffects.js";
import { applyCharCreateOp, validateCharCreateOp } from "./charCreateEffects.js";
import {
  applyGeneratedInstances,
  previewGeneratedItems,
  resolveGenerateTarget,
  summarizeTypeSchema,
  validateGeneratedInstances,
  type AppliedGeneratedItemMeta,
} from "./instanceGenerateEffects.js";
import { ProjectionBuilder } from "./activationContexts.js";
import { planGmAdjudication } from "./gmEffects.js";
import { type ArchivedProseResult } from "./historyProjection.js";
import type { CommitNotice, TruthRoots } from "./transitionProjection.js";
import {
  buildPlayerVisibleContext,
  buildStatusProjection,
  type PlayerVisibleContext,
  type StatusProjection,
} from "./statusbarProjection.js";
import { projectMapView, type MapViewProjection } from "./mapProjection.js";
import {
  advanceTravelsToClock,
  buildMapEvalRoots,
  buildTravelerContext,
  detectNextTravelEncounter,
  interruptCharacterTravel,
  syncCharacterMapPosition,
  validateGmTravels,
} from "./mapTravelEffects.js";
import { resolveCharacterMapPosition, type MapDistanceUnit, type MapSpeedUnit } from "../vars/maps.js";
import {
  planMapTravel,
  resolveEffectivePointAttributes,
  sampleTravelAtClock,
} from "../vars/mapTravel.js";
import {
  buildPlayerActorProjection,
  pendingInvitationViewOf,
  type ActorInjectionProjection,
} from "./actorProjection.js";
import {
  prepareNextCommand as runPrepareNextCommand,
  type DeterministicRulePort,
  type PrepareResult,
} from "./prepareNextCommand.js";
import {
  applyScheduleSetup,
  cycleCountOf,
  playableCharacters,
  playerCidOf,
  reconcileDeadCharacters,
  rederiveGroups,
  setAppearance,
  simCharsOf,
} from "./scheduleEffects.js";
import { settleTimeStatuses } from "./statusEffects.js";
import { evaluateTriggers, type UiEventItem } from "./triggerEffects.js";
import { executeNpcUiEventFlow } from "./uiEventNpcFlow.js";

/** NPC 独占界面事件进行态（供 GET /api/session/ui-event/context 返回）。 */
export interface UiEventBusyState {
  cid: string;
  name: string;
  event: string;
  title?: string;
  round: number;
  maxRounds: number;
  phase: "deciding" | "generating";
}

// ---------------------------------------------------------------------------
// 调度派生：时间轴与轮状态全派生，无独立存储
// 派生逻辑在 scheduler/derive.ts（纯逻辑）；本层只负责快照构建与 setup 落账。
// ---------------------------------------------------------------------------

/** 玩家命令分支（stepPlayer 的调度上下文）。 */
type PlayerCommand = Extract<NextCommand, { type: "player" }>;
/** 角色命令分支（stepCharacter 的调度上下文）。 */
type CharacterCommand = Extract<NextCommand, { type: "character" }>;
/** GM 命令分支（stepGm 的调度上下文）。 */
type GmCommand = Extract<NextCommand, { type: "gm" }>;
/** 定长状态事件命令分支（stepStatusTick 的调度上下文）。 */
type StatusTickCommand = Extract<NextCommand, { type: "status_tick" }>;
/** 旅途接近相遇命令分支（stepEncounterTick 的调度上下文）。 */
type EncounterTickCommand = Extract<NextCommand, { type: "encounter_tick" }>;

export interface MapRoutePreviewRequest {
  mapId?: string | undefined;
  fromCid?: string | undefined;
  targetLocationId?: string | undefined;
  targetX?: number | undefined;
  targetY?: number | undefined;
  mode?: "realistic" | "omniscient" | undefined;
}

export type MapRoutePreviewResult =
  | {
      ok: true;
      mapId: string;
      totalDistance: number;
      distanceUnit: MapDistanceUnit | null;
      speedUnit: MapSpeedUnit | null;
      rawPixelDistance: number;
      speed: number;
      travelMinutes: number;
      segments: ReturnType<typeof planMapTravel> extends infer R
        ? R extends { ok: true; segments: infer S }
          ? S
          : never
        : never;
      usedRoadIds: string[];
    }
  | {
      ok: false;
      reason: string;
      blockedBy?: {
        kind: "region" | "road" | "location" | "barrier" | "snap";
        id?: string;
        name?: string;
      };
    };

/**
 * 暂停选项：自动继续 = 全部 false。
 * 互斥（自动继续/每轮暂停各自排除其余）在前端保证；服务端按位生效、内存态不落盘。
 */
export interface PauseOptions {
  /** 每轮暂停：每步完成后停（冻结在下一步 phase，"继续"恢复） */
  everyStep: boolean;
  /** GM 前暂停：下一步该 GM 激活时停 */
  beforeGm: boolean;
  /** GM 后暂停：GM 步完成后停 */
  afterGm: boolean;
  /** 正文后暂停：正文步完成后停 */
  afterProse: boolean;
}

/** 自动继续（缺省）：不停任何步。 */
const AUTO_CONTINUE: PauseOptions = { everyStep: false, beforeGm: false, afterGm: false, afterProse: false };

/**
 * 七真相 Store 成组视图 TruthStores + cloneTruth/adoptTruth/collectSave 已公共化至
 * src/truth/stores.ts（session 内核与效果规划器共用）；本类只保留 liveTruth() 视图。
 */

/** GameSession 注入式构造的全部依赖（装配 = sessionFactory.createGameSession）。 */
export interface GameSessionDeps {
  runId: string;
  /** 世界包 ID（供底图资产访问 URL 组装；省略 = DEFAULT_WORLD_SET）。 */
  worldSetId?: string;
  /** 无状态角色 activation（单一实例服务全部 NPC，角色差异全在逐调用 Context）。 */
  character: CharacterActivation;
  /** 次级单位 activation（可选；缺省复用 character）。 */
  secondary?: CharacterActivation;
  gm: GmActivation;
  prose: ProseActivation;
  /** 无状态技能生成 activation（升级技能线的第四通道）。 */
  skill: SkillActivation;
  events: EventsStore;
  world: WorldStore;
  sysStore: SysStore;
  characters: CharactersStore;
  loreStore: LoreStore;
  archive: ArchiveStore;
  promptsStore: PromptsStore;
  proseWindowTurns: number;
  gmIntervalCycles: number;
  rollDice: DicePort;
  /** 突发公式配置（世界包 incident.json；装配层读取注入，会话级静态）。 */
  incidentConfig: IncidentConfig;
  repo: GenerationRepository;
  revision: number;
  /** 各 agent kind 的多协议 adapter（注入 fake 的 kind 无此项）：applyResolvedConfig 热更新目标。 */
  adapters: Partial<Record<AgentKind, ConfigurableChatPort>>;
  display?: Display;
}
export class GameSession {
  readonly runId: string;
  private readonly worldSetId: string;
  private readonly character: CharacterActivation;
  private readonly secondary: CharacterActivation;
  private readonly gm: GmActivation;
  private readonly prose: ProseActivation;
  private readonly skill: SkillActivation;
  private readonly events: EventsStore;
  private readonly world: WorldStore;
  private readonly characters: CharactersStore;
  private readonly loreStore: LoreStore;
  private readonly sys: SysStore;
  private readonly archive: ArchiveStore;
  private readonly promptsStore: PromptsStore;
  /** 内容源投影装配器（激活点逐调用现算 RenderHost，无 agent 侧缓存）。 */
  private readonly contexts: ProjectionBuilder;
  private proseWindowTurns: number;
  private gmIntervalCycles: number;
  private readonly rollDice: DicePort;
  private readonly incidentConfig: IncidentConfig;
  private readonly repo: GenerationRepository;
  private currentRevision: number;
  private readonly display: Display | undefined;
  /** 提交执行器（唯一提交入口；写盘路径全部经它，见 commitGeneration/commitTruth）。 */
  private readonly executor: CommitExecutor;
  /** 各 agent kind 的多协议 adapter（装配时建立，注入 fake 的 kind 无此项）：配置事务保存后经 applyResolvedConfig 热更新。 */
  private readonly adapters: Partial<Record<AgentKind, ConfigurableChatPort>>;

  /**
   * 注入式构造：依赖全部由 sessionFactory 组装。
   * 构造尾完成开局序列：新档开局组派生 + 首组先攻投掷（revision 0 判据；初始状态的一部分，
   * 不产生变更记录——它在 seq 1 之前，回溯永不越过）→ 断点恢复（邀请投影重建）→
   * 新档首次写盘（整代 Generation 1，唯一写盘出口；续档不写）→ 恒冻结
   * （续档无首次提交，这里统一冻结一次；新档由 commitGeneration 冻过，幂等）。
   */
  constructor(deps: GameSessionDeps) {
    this.runId = deps.runId;
    this.worldSetId = deps.worldSetId ?? DEFAULT_WORLD_SET;
    this.character = deps.character;
    this.secondary = deps.secondary ?? deps.character;
    this.gm = deps.gm;
    this.prose = deps.prose;
    this.skill = deps.skill;
    this.events = deps.events;
    this.world = deps.world;
    this.characters = deps.characters;
    this.loreStore = deps.loreStore;
    this.sys = deps.sysStore;
    this.archive = deps.archive;
    this.promptsStore = deps.promptsStore;
    this.contexts = new ProjectionBuilder();
    this.proseWindowTurns = deps.proseWindowTurns;
    this.gmIntervalCycles = deps.gmIntervalCycles;
    this.rollDice = deps.rollDice;
    this.incidentConfig = deps.incidentConfig;
    this.repo = deps.repo;
    this.currentRevision = deps.revision;
    this.display = deps.display;
    this.adapters = deps.adapters;
    this.executor = new CommitExecutor(deps.repo);
    this.committedRoots = this.currentRoots();
    const isNew = this.currentRevision === 0;
    if (isNew) {
      const truth = this.liveTruth();
      reconcileDeadCharacters(truth);
      this.rederiveGroups(truth, false);
      // 新档初始前台组在场位置位（init 初始状态的一部分，同开局组派生不产生变更记录）
      const sel = selectFront(this.schedulerChars(truth), truth.world.clock);
      if (sel !== null) for (const cid of sel.front) setAppearance(truth, cid, true);
    }
    this.restoreFromDisk();
    if (isNew) this.commitGeneration("init", []);
    this.freezeTruth();
  }

  private eventSeq = 0;
  private pauseOptions: PauseOptions = AUTO_CONTINUE;
  /** 当前 activation 的 AbortController（每次 LLM activation 新建；stop 经 abortCurrent 中止它）。 */
  private activationController: AbortController | null = null;
  /**
   * 提交通知钩子（消息身份/增量同步）：每次提交（commitGeneration/commitTruth）成功后
   * 同步回调一次，携带 prev/next 根引用（恒冻结 → 零拷贝）。由 SessionCoordinator 挂接
   * （装配发生在构造之后，构造期的 init 提交不触发广播——会话建立走 snapshot）。
   */
  onCommit: ((notice: CommitNotice) => void) | null = null;
  /** 最近一次提交后的三域根引用（下一次提交的 prev；引用差分基准）。 */
  private committedRoots: TruthRoots;
  /** 本次提交待携带的触发器前端事件（提交成功后随 CommitNotice 下发并清空）。 */
  private pendingUiEvents: UiEventItem[] = [];
  /** NPC 独占界面事件进行态（finally 恒清空）。 */
  private activeUiBusy: UiEventBusyState | null = null;
  /** 零副作用预览生成器调用计数（按 pendingId 跟踪，随提交并入 pending_ui_events，回溯清空）。 */
  private previewGenerateCalls = new Map<string, Record<string, number>>();
  /** activationId 会话内单调计数器（`${runId}:act:${n}`，确定性，不扩 IdPorts）。 */
  private activationSeq = 0;
  /** 当前在途 activation 的 ID（stop 的定向中止核对用；无在途为 null）。 */
  private activeActivationId: string | null = null;
  /** 已销毁旗标（强制切换兜底）：dispose 后任何提交/新步启动抛 DisposedSessionError。 */
  private disposedFlag = false;
  /**
   * 编辑 GM 步（narrativity=skip）或正文步挂起的突发命中评估（评估输入 = 该轮裁决 durations
   * 覆盖的 cid）：编辑 = 该步的一次新输出，结算轮重置——但 editResult 是同步路径（不含 LLM
   * 调用），评估推迟到下次续跑/玩家输入前结算；回溯/直编使真相偏离该轮，标记随之作废。
   */
  private pendingIncidentEval: string[] | null = null;

  /**
   * 热应用已解析配置（配置事务的唯一热更新入口；由 configService 事务在保存成功后
   * 经 SessionCoordinator.applyResolvedConfig 转发——**同一份 resolved 对象**，会话不再
   * 自读配置文件）：各 agent adapter 原地换配置（在途调用不受影响；注入 fake 的 kind
   * 无 adapter，跳过），滑窗/GM 间隔立即生效（settings 缺省字段回落默认值）。
   */
  applyResolvedConfig(
    configs:
      | Record<AgentKind, LLMConfig>
      | (Omit<Record<AgentKind, LLMConfig>, "secondary"> & { secondary?: LLMConfig }),
    settings: UserSettings,
  ): void {
    for (const kind of AGENT_KINDS) {
      const cfg = configs[kind] ?? (kind === "secondary" ? configs.character : undefined);
      if (cfg !== undefined) this.adapters[kind]?.updateConfig(cfg);
    }
    this.proseWindowTurns = settings.proseWindowTurns ?? DEFAULT_PROSE_WINDOW_TURNS;
    this.gmIntervalCycles = settings.gmIntervalCycles ?? DEFAULT_GM_INTERVAL_CYCLES;
  }

  /** 设置暂停选项（内存态；SessionCoordinator 经 WS 下发，续档/新会话由协调器重新套用）。 */
  setPauseOptions(options: PauseOptions): void {
    this.pauseOptions = { ...options };
  }


  /** live 各 Store 的 TruthStores 视图（正常步路径的显式 truth 实参）。 */
  private liveTruth(): TruthStores {
    return {
      world: this.world,
      sys: this.sys,
      characters: this.characters,
      events: this.events,
      archive: this.archive,
      loreStore: this.loreStore,
      promptsStore: this.promptsStore,
    };
  }

  /** live 真相数据递归冻结（恒冻结策略：越界写入在测试中立刻抛 TypeError）。幂等。 */
  private freezeTruth(): void {
    deepFreeze(this.world.saveData());
    deepFreeze(this.characters.saveData());
    deepFreeze(this.events.saveData());
    deepFreeze(this.archive.saveData());
    deepFreeze(this.loreStore.saveData());
    deepFreeze(this.sys.saveData());
    deepFreeze(this.promptsStore.saveData());
  }

  /** 当前三域根引用（提交差分的 next；恒冻结后引用即不可变快照）。 */
  private currentRoots(): TruthRoots {
    return {
      world: this.world.world,
      characters: this.characters.trees(),
      events: this.events.saveData(),
    };
  }

  /** 提交成功后通知（引用差分基准前移 + onCommit 回调；回调异常不破坏已完成的提交）。 */
  private notifyCommit(reason: CommitReason, fromRevision: number): void {
    const prev = this.committedRoots;
    const next = this.currentRoots();
    this.committedRoots = next;
    const immediateEvents = this.consumePendingUiEvents();
    const live = this.liveTruth();
    const playerCid = this.playerCidOrNull(live);
    if (this.isPlayerRegularTurn(live) && playerCid !== null) {
      const seen = new Set(
        immediateEvents
          .map((item) => item.pendingId)
          .filter((id): id is string => id !== undefined),
      );
      for (const item of this.pendingUiEventItems(live, playerCid)) {
        if (item.pendingId !== undefined && seen.has(item.pendingId)) continue;
        immediateEvents.push(item);
      }
    }
    const uiEvents = immediateEvents;
    if (this.onCommit === null) return;
    try {
      this.onCommit({
        reason,
        fromRevision,
        revision: this.currentRevision,
        prev,
        next,
        ...(uiEvents.length > 0 ? { uiEvents } : {}),
      });
    } catch (err) {
      console.warn(`[GameSession] onCommit 回调异常（提交已完成，不受影响）：${(err as Error).message}`);
    }
  }

  /** 登记本轮提交产生的触发器前端事件（提交成功后随 CommitNotice 下发）。 */
  private recordUiEvents(events: readonly UiEventItem[] | undefined): void {
    if (events === undefined || events.length === 0) return;
    this.pendingUiEvents.push(...events);
  }

  /** 取出并清空待下发事件（提交失败时由失败路径丢弃）。 */
  private consumePendingUiEvents(): UiEventItem[] {
    const events = this.pendingUiEvents;
    this.pendingUiEvents = [];
    return events;
  }

  /** 销毁闸（强制切换）：dispose 后旧任务的任何提交一律拒绝（晚到结果不得落真相/触发广播）。 */
  private assertAlive(): void {
    if (this.disposedFlag) throw new DisposedSessionError(this.runId);
  }

  /**
   * 步边界整代提交（唯一写盘出口，live 路径）：七 Store 内存态 →
   * CommitPlan → CommitExecutor → 新 Generation + CURRENT 前移 → live 数据冻结。
   * 调用点：finishStep 尾 / handleStepError interrupted 分支 / create 新档首次（init）。
   * 编辑/回溯/直编不走这里——它们在 draft 上操作后经 commitTruth 提交（失败零副作用）。
   */
  private commitGeneration(reason: CommitReason, changes: VarChange[]): void {
    this.assertAlive();
    const fromRevision = this.currentRevision;
    try {
      this.currentRevision = this.executor.commit(
        { transactionId: `tx-${this.currentRevision + 1}`, baseRevision: this.currentRevision, reason, changes },
        collectSave(this.liveTruth()),
      );
    } catch (error) {
      this.pendingUiEvents = [];
      throw error;
    }
    this.freezeTruth();
    this.notifyCommit(reason, fromRevision);
  }

  /**
   * draft 提交总出口（editResult/rollbackTo/applyDirectEdit）：
   * 收集 draft → executor.commit（含 baseRevision 校验 + validateSaveSet，失败即抛）→
   * adoptTruth → 冻结。**commit 成功前 live 内存/CURRENT/磁盘 Generation 三不变**；
   * 失败后 draft 直接丢弃，连内存都不动（比旧 try/catch 快照还原更强）。
   */
  private commitTruth(draft: TruthStores, reason: CommitReason, changes: VarChange[]): void {
    this.assertAlive();
    const fromRevision = this.currentRevision;
    try {
      this.currentRevision = this.executor.commit(
        { transactionId: `tx-${this.currentRevision + 1}`, baseRevision: this.currentRevision, reason, changes },
        collectSave(draft),
      );
    } catch (error) {
      this.pendingUiEvents = [];
      throw error;
    }
    adoptTruth(this.liveTruth(), draft);
    // 直编/回溯可能更换档内模板（sys 结构件随变更记录回滚）：接线按当前 sys 根重建，
    // 避免后续 setVars/setClock 用旧模板级联
    this.rebindCascade();
    this.freezeTruth();
    this.notifyCommit(reason, fromRevision);
  }

  /**
   * 级联接线刷新（store 实例不变，只换档内模板依赖）：直编可能换模板、回溯可能把模板
   * 回滚到旧版，二者都要让 setVars/setClock 的写后级联按当前声明跑。
   */
  private rebindCascade(): void {
    const parsed = parseSys(this.sys.saveData());
    bindCascade(
      { world: this.world, characters: this.characters },
      varWriteDepsOf(parsed, new Set(this.characters.cids())),
    );
  }

  /**
   * 错误再同步（步内非 abort 失败 → 内存可能已偏离磁盘）：
   * 从 CURRENT Generation 重建七 Store 数据（**对象身份保持**——GameSession 持有
   * Store 引用，用数据替换而非换新实例）。activation 无状态，无缓存需重建。
   */
  private rehydrate(): void {
    const loaded = this.repo.loadCurrent();
    this.currentRevision = loaded.revision;
    const save = loaded.save;
    this.world.restoreData(save.world);
    this.sys.restoreData(save.sys);
    this.characters.restoreSnapshot(save.characters);
    this.events.restoreData(save.events);
    this.archive.restoreData(save.archive);
    this.loreStore.restoreData(save.lores);
    this.promptsStore.restoreData(save.prompts);
    this.eventSeq = scanEventWatermark(this.events.readAll());
    // 磁盘态可能来自另一版模板：接线按重建后的 sys 根刷新
    this.rebindCascade();
    this.freezeTruth();
  }

  private restoreFromDisk(): void {
    const events = this.events.readAll();
    this.eventSeq = scanEventWatermark(events);

    // 流水线断点（工作集未清/有未归档步骤）：提示，按现算 phase 继续
    const p = this.sys.pipeline;
    const pending = Object.values(this.characters.all()).reduce((sum, s) => sum + s.workingset.length, 0);
    if (pending > 0 || p.current !== null) {
      this.display?.summary(
        "session",
        `流水线断点恢复：seq=${p.seq} phase=${phaseOf(this.deriveCommand(this.liveTruth()))}（未裁决言行 ${pending} 条将并入后续裁决）`,
      );
    }
  }

  // eventSeq 是 ID 水位（scanEventWatermark 扫 evt_(\d+) 最大后缀），不是事件数：
  // 删中段/直编事件表后新 ID 仍不与现存冲突（续档/回溯/直编五处重推点均走水位）。
  /**
   * 事件 ID 分配器（闭包）：draft 安全——只在局部计数器上推进，
   * this.eventSeq 由调用方在 commit 成功后一次性推进（commit 失败水位不动）。
   */
  private eventIdAllocator(startFrom: number): { allocate: () => string; watermark: () => number } {
    let current = startFrom;
    return {
      allocate: () => {
        current += 1;
        return `evt_${String(current).padStart(4, "0")}`;
      },
      watermark: () => current,
    };
  }

  /** 全部角色同构条目（characters.json 不再存 GM 伪角色）。 */
  private playable(truth: TruthStores): Record<string, CharacterState> {
    return playableCharacters(truth);
  }

  /** 玩家操控角色 cid（await_player 一律按 isPlayer 判定，不硬编码 C0；缺省回落 C0）。 */
  private playerCid(truth: TruthStores): string {
    return playerCidOf(truth);
  }

  /** 玩家操控角色 cid；无玩家角色时返回 null（界面事件待办/上下文用）。 */
  private playerCidOrNull(truth: TruthStores): string | null {
    for (const [cid, state] of Object.entries(truth.characters.all())) {
      if (state.isPlayer === true) return cid;
    }
    return null;
  }

  /** 指定角色的待处理界面事件（仅 on_turn，按写入顺序）。 */
  private pendingUiEventsFor(truth: TruthStores, cid: string): PendingUiEvent[] {
    return truth.sys.pendingUiEvents.filter(
      (item) => item.targetCid === cid && (item.mode ?? "on_turn") === "on_turn",
    );
  }

  /** 将界面事件摘要写入 events 日志（seq ≥ 1，满足 saveSet 约束）；返回新水位供 commit 后提交。 */
  private appendUiEventSummaries(
    truth: TruthStores,
    actorCid: string,
    event: string,
    summaries: readonly string[],
  ): number {
    if (summaries.length === 0) return this.eventSeq;
    const allocator = this.eventIdAllocator(this.eventSeq);
    const locName = truth.characters.all()[actorCid]?.location.name.trim() ?? "";
    const seq = Math.max(1, truth.sys.pipeline.seq);
    const clock = truth.world.clock;
    for (const summary of summaries) {
      const trimmed = summary.trim();
      if (trimmed === "") continue;
      truth.events.append({
        id: { value: allocator.allocate(), tags: [] },
        t: { value: clock, tags: [] },
        seq: { value: seq, tags: [] },
        kind: { value: "world", tags: [] },
        ...(locName !== "" ? { location: { value: locName, tags: [] } } : {}),
        content: { value: `[界面事件·${event}] ${trimmed}`, tags: [] },
      });
    }
    return allocator.watermark();
  }

  /** 合并某个待处理事件的持久化与内存预览生成调用计数。 */
  private effectiveGenerateCallCount(pending: PendingUiEvent | undefined, generatorId: string): number {
    const persisted = pending?.generateCalls?.[generatorId] ?? 0;
    const inMemory =
      pending !== undefined ? (this.previewGenerateCalls.get(pending.id)?.[generatorId] ?? 0) : 0;
    return Math.max(persisted, inMemory);
  }

  /** 当前是否玩家常规行动轮次（非突发评估挂起、派生命令为 await_player 且无待答邀请）。 */
  private isPlayerRegularTurn(truth: TruthStores): boolean {
    if (this.pendingIncidentEval !== null) return false;
    const cmd = this.deriveCommand(truth);
    return cmd.type === "player" && cmd.invitation === undefined;
  }

  /** 待处理界面事件 → 前端下发条目（携带 targetCid 与 pendingId）。 */
  private pendingUiEventItems(truth: TruthStores, cid: string): UiEventItem[] {
    return this.pendingUiEventsFor(truth, cid).map((item) => ({
      event: item.event,
      payload: item.payload,
      triggerId: item.triggerId,
      ...(item.targetCid !== undefined ? { targetCid: item.targetCid } : {}),
      pendingId: item.id,
      ...(item.bindingKey !== undefined ? { bindingKey: item.bindingKey } : {}),
    }));
  }

  /** 是否存在至少一名存活的玩家角色（全灭为 false）。 */
  private isPlayerAlive(truth: TruthStores): boolean {
    return Object.values(this.playable(truth)).some((s) => s.isPlayer && s.alive !== false);
  }

  /** 调度视图（SimChar；委托 scheduleEffects.simCharsOf，timer 直传存储原值）。 */
  private simChars(truth: TruthStores): Record<string, SimChar> {
    return simCharsOf(truth);
  }

  /** 周期计数 X（世界变量 cycles_since_gm；缺省 0）。 */
  private cycleCount(truth: TruthStores): number {
    return cycleCountOf(truth);
  }

  /** 调度视图（SchedulerCharacter = SimChar + acted + pendingInvitation）：timer 直传存储原值。 */
  private schedulerChars(truth: TruthStores): Record<string, SchedulerCharacter> {
    const sim = this.simChars(truth);
    return Object.fromEntries(
      Object.entries(this.playable(truth)).map(([cid, s]) => [
        cid,
        { ...sim[cid]!, acted: s.acted, pendingInvitation: s.pending_invitation },
      ]),
    );
  }

  /**
   * 最小调度快照（scheduler/derive.ts deriveNext 的输入面）：
   * 角色调度变量 + 时钟 + 周期/触发变量 + 末步 kind/narrativity + 邀请 pending 视图。
   * pendingInvitation 两阶段得出（front 是派生量：先 selectFront，再由 selectPendingInvitation 现选）。
   */
  private buildSnapshot(truth: TruthStores): SchedulerSnapshot {
    const chars = this.schedulerChars(truth);
    const clock = truth.world.clock;
    const current = truth.sys.pipeline.current;
    const archive = truth.archive.readAll();
    const last = current ?? archive[archive.length - 1];
    const sel = selectFront(chars, clock);
    const counters = truth.sys.counters;
    const lastGmPkg =
      last?.kind === "gm"
        ? (last.result as { adjudication?: AdjudicationPackage } | undefined)?.adjudication
        : undefined;
    const parsedSys = parseSys(truth.sys.saveData());
    let nextEncounter = null;
    if (parsedSys.mapsRegistry.maps.length > 0) {
      const anyMoving = Object.values(truth.characters.all()).some(
        (c) => c.alive !== false && c.travel !== null,
      );
      if (anyMoving) {
        const statusDue = nextStatusDue(chars);
        const candidates: number[] = [];
        if (statusDue !== null) candidates.push(statusDue);
        if (sel !== null) candidates.push(sel.due);
        const windowEnd = candidates.length > 0 ? Math.min(...candidates) : clock;
        if (windowEnd > clock) {
          nextEncounter = detectNextTravelEncounter(truth, parsedSys, clock, windowEnd);
        }
      }
    }
    const immediateCandidates: PendingImmediateUiEvent[] = truth.sys.pendingUiEvents
      .filter((item): item is PendingUiEvent & { targetCid: string } =>
        item.mode === "immediate" && item.targetCid !== undefined,
      )
      .map((item) => ({
        id: item.id,
        event: item.event,
        targetCid: item.targetCid,
      }));
    return {
      chars,
      clock,
      cycleCount: this.cycleCount(truth),
      gmIntervalCycles: this.gmIntervalCycles,
      gmTrigger: counters.gm_trigger,
      gmTriggerBatch: counters.gm_trigger_batch,
      lastStepKind: last?.kind ?? null,
      lastGmNarrativity: lastGmPkg?.narrativity ?? null,
      pendingInvitation: sel === null ? null : selectPendingInvitation(sel.front, chars, clock),
      nextEncounter,
      pendingImmediateUiEvent: selectImmediateUiEvent(immediateCandidates, chars),
    };
  }

  /**
   * 下一步派生（scheduler/derive.ts 纯函数出口；只读查询（pipelineInfo.phase 现算、
   * 断点恢复提示）用本适配器；执行入口一律走 prepareNextCommand（统一收口）。
   */
  private deriveCommand(truth: TruthStores): NextCommand {
    return deriveNext(this.buildSnapshot(truth));
  }

  /**
   * 确定性规则端口集（确定性计算层）：
   * 当前为空——固定规则/从动变量规则经此接入；投骰不属于本层
   * （先攻补投在效果规划器内，属该步骤的 effects）。
   */
  private readonly deterministicRules: readonly DeterministicRulePort[] = [];

  /**
   * 执行入口统一收口：玩家输入权限检查 /
   * 手动与自动继续（runPipeline 每步）/ 编辑·直编·回滚后的派生态刷新共用。
   * 当前 rules 为空 → 恒走短路（不建 draft，直接 deriveNext）。
   */
  private prepareNextCommand(): PrepareResult {
    return runPrepareNextCommand({
      liveTruth: this.liveTruth(),
      cloneTruth,
      commit: (draft, changes) => this.commitTruth(draft, "step", changes),
      rebuildProjections: () => {},
      buildSnapshot: (truth) => this.buildSnapshot(truth),
      rules: this.deterministicRules,
    });
  }

  /**
   * 开步（归档写入时机）：seq++，把上一步（流水线 current，含其 StepChanges）
   * 写入 archive.json，然后进入本步。
   */
  private startStep(): number {
    const seq = this.sys.pipeline.seq + 1;
    const entry = buildArchiveEntry(this.sys.pipeline.current);
    if (entry !== null) this.archive.append(entry);
    this.sys.setPipeline({ seq, current: null });
    return seq;
  }

  /** 收步：本步结果 + StepChanges（setup/effects 分段）暂存流水线 current（下一步启动时归档），随后整代提交。 */
  private finishStep(seq: number, kind: string, result: unknown, changes: StepChanges): void {
    this.sys.setPipeline({ current: { seq, kind, result, changes } });
    this.commitGeneration(kind === "gm" ? "gm" : "step", flatChanges(changes));
  }

  /** 组派生 + 先攻补投（application/scheduleEffects 的薄委托：开局（record=false）与规划器外部调用点用）。 */
  private rederiveGroups(truth: TruthStores, record = true): VarChange[] {
    return rederiveGroups(truth, this.rollDice, record);
  }

  /**
   * 玩家输入尝试解析为结构化决策包（三块输入的 JSON 路径）。
   * 纯文本回退保留：无法解析时由 stepPlayer 映射为 { inner, dialogue }（纯文本视为台词）。
   */
  private parsePlayerInput(input: string): DecisionPackage | null {
    const trimmed = input.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return DecisionPackageSchema.parse(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }

  /**
   * 动作结算运行时（按当前真相现建）：执行者作用域定义（公共可见 ∪ 自己的私有，按名称）+
   * 公共目录 + 注册表 + 写值依赖 + 角色持有能力。parsed 传入 = 复用调用方已解析的档内
   * 结构（避免同一校验内重复解析）。
   */
  private actionRuntime(
    truth: TruthStores,
    actor: string,
    parsed: ParsedSys = parseSys(truth.sys.saveData()),
  ): ActionRuntime {
    const scope = readActionScope(truth, actor, parsed);
    const abilities = actorAbilitiesViewOf(truth, actor, parsed);
    return {
      definitions: scope.definitions,
      catalog: scope.publicCatalog,
      privateNames: scope.privateNames,
      deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
      abilities: { enabled: abilities.enabled, held: new Set(abilities.held) },
    };
  }

  /**
   * 统一决策规划入口（玩家/NPC/编辑重放共用）：只有存在 action 标记时才装配动作运行时，
   * 其余决策不付目录读取成本；技能线结果（升级流程异步产物）随升级标记一并交给规划器。
   * 返回侧硬校验在规划器最开头执行（本方法不重复校验）。
   */
  private planDecision(
    truth: TruthStores,
    cid: string,
    pkg: DecisionPackage,
    stepSeq: number,
    invitation: ActorInvitationContext | undefined,
    dicePort: DicePort = this.rollDice,
  ): ReturnType<typeof planActorDecision> {
    const markers = pkg.markers ?? [];
    const hasAction = markers.some((marker) => marker.type === "action");
    const parsed = parseSys(truth.sys.saveData());
    const abilitiesView = actorAbilitiesViewOf(truth, cid, parsed);
    return planActorDecision(truth, {
      cid,
      pkg,
      stepSeq,
      abilitiesView,
      ...(invitation !== undefined ? { invitation } : {}),
      ...(hasAction ? { actionRuntime: this.actionRuntime(truth, cid, parsed) } : {}),
      rollDice: dicePort,
    });
  }

  /** 邀请上下文（应答步激活）：planner 输入与 result 留存（编辑重放输入）共用同一份。 */
  private invitationCtx(
    truth: TruthStores,
    cid: string,
    invitation: PendingInvitationView | undefined,
  ): ActorInvitationContext | undefined {
    if (invitation === undefined) return undefined;
    const kind = invitation.kind;
    const ctx: ActorInvitationContext = {
      kind,
      contactSeq: invitation.contactSeq,
      inviter: invitation.inviter,
      tool: invitation.tool,
      // wake 的 timer 已被唤醒步改成当前时钟，还原值来自邀请投影记下的 preWakeTimer
      preInviteTimer:
        kind === "wake"
          ? invitation.preWakeTimer !== undefined
            ? invitation.preWakeTimer
            : truth.characters.get(cid).timer
          : truth.characters.get(cid).timer,
    };
    if (kind === "contact") {
      // 邀请者侧扩员参数 + 频道快照（接受时据此扩 guest；wake 不分配频道，不需要）
      ctx.mode = invitation.mode ?? "private";
      if (invitation.publicCids !== undefined) ctx.publicCids = [...invitation.publicCids];
      const inviter = truth.characters.all()[invitation.inviter];
      if (inviter !== undefined) {
        ctx.channel = inviter.channel;
        ctx.methods = [...inviter.channel_methods];
      }
    }
    return ctx;
  }

  /** 玩家轮：输入进工作集（玩家输入即其本轮行动；纯文本回退映射为台词，与 NPC 同一 planActorDecision）。 */
  private async stepPlayer(input: string, cmd: PlayerCommand): Promise<void> {
    const truth = this.liveTruth();
    const cid = this.playerCid(truth);
    const invitation = this.invitationCtx(truth, cid, cmd.invitation);
    if (invitation === undefined) {
      const pending = this.pendingUiEventsFor(truth, cid);
      if (pending.length > 0) {
        const names = [...new Set(pending.map((item) => item.event))].join("、");
        throw new Error(`当前有未处理的待办界面事件（${names}），请先提交或放弃后再继续行动`);
      }
    }
    const seq = this.startStep();
    const stepRolls: RollRecord[] = [];
    const tracedDice = wrapDicePort(this.rollDice, stepRolls);
    try {
      const setup = applyScheduleSetup(truth, cmd.setup, tracedDice);
      // 邀请应答激活：timer 置当前时钟弹出（立即到期；setup 段 before = 邀请前值，拒绝时据此还原）
      if (invitation !== undefined) setup.push(...truth.characters.setVars(cid, { timer: truth.world.clock }));
      const pkg = this.parsePlayerInput(input) ?? { inner: input, dialogue: input };
      const effects = this.planDecision(truth, cid, pkg, seq, invitation, tracedDice);
      const nextEventSeq =
        effects.uiEventSummaries !== undefined && effects.uiEventSummaries.length > 0
          ? this.appendUiEventSummaries(truth, cid, "ui_event", effects.uiEventSummaries)
          : this.eventSeq;
      this.recordUiEvents(effects.uiEvents);
      // 邀请应答步记邀请上下文（与角色步同形）：邀请投影增量/重建的应答判据（显式 contactSeq + accepted）
      this.finishStep(
        seq,
        "player",
        {
          input,
          decision: pkg,
          ...(invitation !== undefined ? { invitation } : {}),
          ...(effects.action !== undefined ? { action: effects.action } : {}),
          ...(effects.wake !== undefined ? { wake: effects.wake } : {}),
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        },
        { setup, effects: effects.changes },
      );
      this.eventSeq = nextEventSeq;
    } catch (err) {
      // 决策解析/动作结算失败：回磁盘态（撤销 startStep 的归档位移与 setup 落账），该步拒绝/可重试
      this.handleStepError(seq, "player", err, { changes: { setup: [], effects: [] } });
    }
  }

  /** 停止处理：LLMAbortedError → 冻结当前步并整代提交；其他错误先 rehydrate 回磁盘态再抛。 */
  private handleStepError(
    seq: number,
    kind: string,
    err: unknown,
    options?: { changes?: StepChanges; result?: Record<string, unknown> },
  ): void {
    if (err instanceof LLMAbortedError) {
      const current: PipelineCurrent = {
        seq,
        kind,
        result: { ...(options?.result ?? {}), raw: err.partialText },
        interrupted: true,
      };
      if (options?.changes !== undefined) current.changes = options.changes;
      this.sys.setPipeline({ current });
      this.commitGeneration(kind === "gm" ? "gm" : "step", flatChanges(options?.changes));
      this.display?.summary(kind, "（已停止：可编辑补全或回溯）");
      return;
    }
    // 写盘屏障后步内变异只改了内存：先回到磁盘上的上一 Generation，防内存/磁盘分叉
    try {
      this.rehydrate();
    } catch (syncError) {
      console.warn(`[GameSession] 错误再同步失败（内存可能已偏离磁盘）：${(syncError as Error).message}`);
    }
    throw err;
  }

  /**
   * 本轮 #当前场景（角色视角）与远程成员集：纯派生逻辑已迁至 activationContexts.ts
   * （batchIsolatedWorkingSet/remoteCidsOf，truth 显式入参），角色/GM 上下文逐调用现算。
   */

  /** 角色轮。 */
  private async stepCharacter(cid: string, cmd: CharacterCommand): Promise<void> {
    const truth = this.liveTruth();
    const seq = this.startStep();
    const invitation = this.invitationCtx(truth, cid, cmd.invitation);
    const stepRolls: RollRecord[] = [];
    const tracedDice = wrapDicePort(this.rollDice, stepRolls);
    const setup = applyScheduleSetup(truth, cmd.setup, tracedDice);
    // 邀请应答激活：timer 置当前时钟弹出（立即到期；setup 段 before = 邀请前值，拒绝时据此还原）
    if (invitation !== undefined) setup.push(...truth.characters.setVars(cid, { timer: truth.world.clock }));
    const kind = `character:${cid}`;
    // 无状态 activation：注入内容逐调用现算（含被联系通知——仅邀请应答步注入）
    const host = this.contexts.for(
      { kind: "character", cid },
      {
        truth,
        proseWindowTurns: this.proseWindowTurns,
        ...(invitation !== undefined
          ? {
              invitation: {
                kind: invitation.kind ?? "contact",
                inviter: invitation.inviter,
                tool: invitation.tool,
                ...(invitation.mode !== undefined ? { mode: invitation.mode } : {}),
              },
            }
          : {}),
      },
    );
    const actorState = truth.characters.get(cid);
    const isSecondary = actorState.unit_tier === "secondary";
    const name = actorState.name;
    const activationId = `${this.runId}:act:${++this.activationSeq}`;
    this.activeActivationId = activationId;
    this.display?.agentStart(kind, `── ${isSecondary ? "次级单位" : "角色"}·${name} 决策 ──`, seq, activationId);
    const controller = new AbortController();
    this.activationController = controller;
    try {
      // 返回侧硬校验在 activation 层执行：通道门控 + 动作可用性预检；违规直接抛错，
      // 结构化激活把精确原因（如缺少的能力名）喂回 LLM 重试，不进入任何写路径
      const gateParsed = parseSys(truth.sys.saveData());
      const gateView = actorAbilitiesViewOf(truth, cid, gateParsed);
      const validateDecision = (pkg: DecisionPackage): void => {
        if (isSecondary) {
          if (pkg.relations?.length) {
            throw new Error(`次级单位 @${cid} 不支持关系更新（relations）`);
          }
          for (const item of pkg.markers ?? []) {
            if (
              item.type === "contact" ||
              item.type === "leave" ||
              item.type === "wake"
            ) {
              throw new Error(`次级单位 @${cid} 不支持 ${item.type} 标记`);
            }
          }
        }
        validateDecisionAbilities(pkg, gateView);
        validateActorUiEventResponses(truth, cid, pkg.ui_event_responses, gateParsed, {
          isInvitation: invitation !== undefined,
        });
        const marker = (pkg.markers ?? []).find(
          (item): item is ActionMarker => item.type === "action",
        );
        if (marker === undefined) return;
        assertActionUsable(truth, cid, this.actionRuntime(truth, cid, gateParsed), marker);
      };
      const actorActivation = isSecondary ? this.secondary : this.character;
      const templateId = isSecondary ? PROMPT_MATRIX.secondary.decision : PROMPT_MATRIX.character.decision;
      const { raw, pkg } = await actorActivation.decide(
        host,
        seq,
        controller.signal,
        this.display,
        validateDecision,
        templateId,
      );
      // 统一效果规划器（与玩家步/编辑重放同一入口）：relations + 工作集 + acted/邀请应答 + action + 标记
      const effects = this.planDecision(truth, cid, pkg, seq, invitation, tracedDice);
      const nextEventSeq =
        effects.uiEventSummaries !== undefined && effects.uiEventSummaries.length > 0
          ? this.appendUiEventSummaries(truth, cid, "ui_event", effects.uiEventSummaries)
          : this.eventSeq;
      this.recordUiEvents(effects.uiEvents);
      // 邀请应答步另记邀请上下文（contactSeq/inviter/tool/preInviteTimer）——编辑重放的应答输入
      this.finishStep(
        seq,
        kind,
        {
          raw,
          decision: pkg,
          ...(invitation !== undefined ? { invitation } : {}),
          ...(effects.action !== undefined ? { action: effects.action } : {}),
          ...(effects.wake !== undefined ? { wake: effects.wake } : {}),
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        },
        { setup, effects: effects.changes },
      );
      this.eventSeq = nextEventSeq;
      this.display?.decision?.(kind, pkg, seq);
      this.display?.summary(
        kind,
        `${pkg.action !== undefined ? `行动：${pkg.action}` : "（无行动）"}${pkg.dialogue ? `；台词：${pkg.dialogue}` : ""}${pkg.relations?.length ? `（人际关系更新 ${pkg.relations.length} 条）` : ""}`,
      );
    } catch (err) {
      // 邀请应答步被停止：邀请上下文随 interrupted 结果留存；
      // 中止未应用业务输出：effects 空段（setup 保留）
      this.handleStepError(seq, kind, err, {
        changes: { setup, effects: [] },
        ...(invitation !== undefined ? { result: { invitation } } : {}),
      });
    } finally {
      this.activationController = null;
      this.activeActivationId = null;
      if (!this.disposedFlag) this.display?.agentEnd(kind); // 已销毁会话的晚到收尾不广播（旧 runId 隔离）
    }
  }

  /** 本轮工作集非空的角色 CID 集合（按 CID 升序，用于 GM 裁决与正文参与者派生）。 */
  private roundCidsOf(truth: TruthStores): string[] {
    return Object.entries(truth.characters.all())
      .filter(([, state]) => state.workingset.length > 0)
      .map(([cid]) => cid)
      .sort((a, b) => a.localeCompare(b));
  }

  /** GM 激活闸：工作集非空且本轮行动者都有计时器；未结算离开者（group=0 + timer=null）豁免，其 durations 覆盖由 GM 契约 validateAdjudicationRound 强校验。 */
  private validateWorkingSetRound(roundCids: string[]): void {
    if (roundCids.length === 0) throw new Error("GM 激活前工作集为空");
    for (const cid of roundCids) {
      const state = this.characters.get(cid);
      if (state.timer === null && state.group !== 0) {
        throw new Error(`GM 激活前校验失败：${cid} 无计时器`);
      }
    }
  }

  /**
   * GM 裁决包 durations 必须精确覆盖的 cid 集（去重排序）。
   * 逻辑在 scheduler/derive.ts（纯函数）；本方法仅为薄委托——gmDurationCoverage 行为保护网直测本方法。
   * 语义：全体同步组成员（行动者所在非零组的全体成员，以组成员身份为准、无论其 timer 值）
   * ∪ 刚从同步组离开的成员（已由 roundCids 覆盖）。
   */
  private expectedGmDurationCids(truth: TruthStores, roundCids: string[]): string[] {
    return expectedGmDurationCids(this.schedulerChars(truth), roundCids);
  }

  /** GM 轮。 */
  private async stepGm(cmd: GmCommand): Promise<void> {
    const truth = this.liveTruth();
    const roundCids = this.roundCidsOf(truth);
    this.validateWorkingSetRound(roundCids);
    // roundCids（工作集行动者）语义不变；durations 契约基准另算（中途 GM 含同步组全体未行动成员）
    const durationCids = this.expectedGmDurationCids(truth, roundCids);
    const seq = this.startStep();
    const stepRolls: RollRecord[] = [];
    const tracedDice = wrapDicePort(this.rollDice, stepRolls);
    const setup = applyScheduleSetup(truth, cmd.setup, tracedDice);
    const roundScenes = Object.fromEntries(
      roundCids.map((cid) => [cid, truth.characters.get(cid).group]),
    );
    // 良恶/程度：所有 GM 激活前的固定判定（常规 GM 用前台组的 D；现投现注入，重跑自然重投）
    const fortune = rollFortune(this.incidentConfig, this.adjudicatedD(truth, roundCids), tracedDice);
    // 无状态 activation：GM 注入内容逐调用现算（lore 档内副本逐调用渲染）
    const host = this.contexts.for(
      { kind: "gm" },
      {
        truth,
        proseWindowTurns: this.proseWindowTurns,
        roundScenes,
        fortune: renderFortune(fortune),
      },
    );
    const gmActivationId = `${this.runId}:act:${++this.activationSeq}`;
    this.activeActivationId = gmActivationId;
    this.display?.agentStart(this.gm.agentName, `── GM 裁决 ──`, seq, gmActivationId);
    const controller = new AbortController();
    this.activationController = controller;
    // GM 步正常完成（提交成功）才突发评估：中断/失败时不得在半状态上投骰
    let settledDurations: string[] | null = null;
    try {
      const parsedSys = parseSys(truth.sys.saveData());
      const { raw, pkg } = await this.gm.adjudicate(
        host,
        seq,
        durationCids,
        varWriteDepsOf(parsedSys, new Set(Object.keys(this.playable(truth)))),
        controller.signal,
        this.display,
        parsedSys.template.timeUnits,
        (adjudicated) => {
          if (adjudicated.travels !== undefined && adjudicated.travels.length > 0) {
            validateGmTravels(truth, parsedSys, adjudicated.travels);
          }
        },
      );
      // 真相段：统一规划器（含事件 ID 闭包分配）→ finishStep 提交 → 成功后才推进水位
      const allocator = this.eventIdAllocator(this.eventSeq);
      const hasCharOps = pkg.char_ops !== undefined && pkg.char_ops.length > 0;
      const hasGenerateOps = pkg.generate_ops !== undefined && pkg.generate_ops.length > 0;
      const targetTruth = hasCharOps || hasGenerateOps ? cloneTruth(truth) : truth;
      const effects = planGmAdjudication(targetTruth, {
        seq,
        pkg,
        roundCids,
        allocateEventId: allocator.allocate,
        rollDice: tracedDice,
      });
      if (hasCharOps) {
        for (const op of pkg.char_ops!) {
          const opResult = await this.runCharOp(targetTruth, op, seq, controller.signal, parsedSys);
          effects.changes.push(...opResult.changes);
        }
      }
      if (hasGenerateOps) {
        for (const op of pkg.generate_ops!) {
          const genResult = await this.runGenerateOp(targetTruth, op, seq, controller.signal, parsedSys);
          effects.changes.push(...genResult.changes);
        }
      }
      if (hasCharOps || hasGenerateOps) {
        bindCascade(
          { world: targetTruth.world, characters: targetTruth.characters },
          varWriteDepsOf(parsedSys, new Set(Object.keys(targetTruth.characters.all()))),
        );
        effects.changes.push(...reconcileDeadCharacters(targetTruth));
        effects.changes.push(...rederiveGroups(targetTruth, tracedDice));
        const postTriggers = evaluateTriggers(targetTruth, { rollDice: tracedDice });
        effects.changes.push(...postTriggers.changes);
        adoptTruth(truth, targetTruth);
        this.rebindCascade();
        this.recordUiEvents(effects.uiEvents);
        this.recordUiEvents(postTriggers.uiEvents);
      } else {
        this.recordUiEvents(effects.uiEvents);
      }
      this.finishStep(
        seq,
        "gm",
        {
          raw,
          adjudication: pkg,
          round_scenes: roundScenes,
          ...(effects.effectiveDurations !== undefined
            ? { effectiveDurations: effects.effectiveDurations }
            : {}),
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        },
        { setup, effects: effects.changes },
      );
      this.eventSeq = allocator.watermark();
      this.display?.adjudication?.(this.gm.agentName, pkg, seq);
      this.display?.summary(
        this.gm.agentName,
        `narrativity ${pkg.narrativity} · 事件 ${pkg.events.length} 条 · delta ${pkg.deltas.length} 条`,
      );
      // narrativity=skip（无正文步）→ 本步结束即突发命中评估；有正文则等正文步结束后评估
      if (pkg.narrativity === "skip") settledDurations = pkg.durations.map((d) => d.cid);
    } catch (err) {
      this.handleStepError(seq, "gm", err, { result: { round_scenes: roundScenes } });
    } finally {
      this.activationController = null;
      this.activeActivationId = null;
      if (!this.disposedFlag) this.display?.agentEnd(this.gm.agentName);
    }
    if (settledDurations !== null) await this.maybeTriggerIncident(settledDurations);
  }

  /** 正文轮。 */
  private async stepProse(): Promise<string> {
    const truth = this.liveTruth();
    const seq = this.startStep();
    const roundCids = this.roundCidsOf(truth);
    const gmStep = [...this.archive.readAll()].reverse().find((e) => e.kind === "gm");
    if (gmStep === undefined) throw new Error("正文轮找不到本轮 GM 场景元数据");
    const scenes = (gmStep.result as { round_scenes: Record<string, number> }).round_scenes;
    const adjudication = this.currentAdjudication();
    // 无状态 activation：正文注入内容（近期事件/触发 lore/上轮正文/演员表/当轮言行）逐调用现算
    const host = this.contexts.for(
      { kind: "prose" },
      {
        truth,
        proseWindowTurns: this.proseWindowTurns,
        adjudication,
        participantCids: roundCids,
      },
    );
    const proseActivationId = `${this.runId}:act:${++this.activationSeq}`;
    this.activeActivationId = proseActivationId;
    this.display?.agentStart(this.prose.agentName, `── 正文 ──`, seq, proseActivationId);
    const controller = new AbortController();
    this.activationController = controller;
    let proseText = "";
    // 正文步正常完成（提交成功）才突发评估：中断/失败时不得在半状态上投骰
    let settledDurations: string[] | null = null;
    try {
      proseText = await this.prose.render(host, seq, controller.signal, this.display);
      const result: ArchivedProseResult = {
        raw: proseText,
        prose: proseText,
        participants: roundCids,
        scenes,
      };
      // 正文步提交：清空 writing 指令与全体角色 workingset（全部记入 effects，回溯可完整还原）
      const effects: VarChange[] = [...truth.world.clearDirectives(["writing"])];
      for (const cid of Object.keys(truth.characters.all())) {
        effects.push(...truth.characters.clearWorkingSet(cid));
      }
      this.finishStep(seq, "prose", result, { setup: [], effects });
      // 前序 GM 轮召唤了正文 → 突发等到正文结束后才激活（评估输入 = 该轮 durations）
      settledDurations = adjudication.durations.map((d) => d.cid);
    } catch (err) {
      this.handleStepError(seq, "prose", err, {
        changes: emptyStepChanges(),
        result: { participants: roundCids, scenes },
      });
    } finally {
      this.activationController = null;
      this.activeActivationId = null;
      if (!this.disposedFlag) this.display?.agentEnd(this.prose.agentName);
    }
    if (settledDurations !== null) await this.maybeTriggerIncident(settledDurations);
    return proseText;
  }

  /** 本轮 GM 裁决包（正文轮输入；从工作集所在轮的 gm 步取——通常即 current）。 */
  private currentAdjudication(): AdjudicationPackage {
    const current = this.sys.pipeline.current;
    if (current?.kind === "gm") {
      return (current.result as { adjudication: AdjudicationPackage }).adjudication;
    }
    // 续跑场景：gm 步已归档（防御）
    const last = [...this.archive.readAll()].reverse().find((e) => e.kind === "gm");
    if (!last) throw new Error("正文轮找不到本轮 GM 裁决包");
    return (last.result as { adjudication: AdjudicationPackage }).adjudication;
  }

  // -------------------------------------------------------------------------
  // 突发事件（Incident）：命中评估编排 + 突发步
  // 评估 = 常规 GM 步（narrativity=skip）及其正文步结束后的标准动作，incident 步后不评估。
  // -------------------------------------------------------------------------

  /**
   * 被裁决组的错位度 D（良恶/程度判定自变量；常规 GM = 前台组）：
   * roundCids 所在首个非零组取组位置 level（成员 = 全组，无论本轮是否行动）；无非零组 = 单人自身。
   */
  private adjudicatedD(truth: TruthStores, roundCids: readonly string[]): number {
    const chars = this.playable(truth);
    const gids = [...new Set(roundCids.map((cid) => chars[cid]?.group ?? 0).filter((g) => g !== 0))].sort((a, b) => a - b);
    if (gids.length === 0) {
      const state = chars[roundCids[0]!]!;
      return mismatchD(this.incidentConfig, state.location.level, [state.level.current]);
    }
    const gid = gids[0]!;
    const members = Object.keys(chars).filter((cid) => chars[cid]!.group === gid).sort();
    const gl = groupLocationOf(this.simChars(truth), gid);
    const located = members.find((cid) => sameLocation(chars[cid]!.location, gl ?? chars[members[0]!]!.location)) ?? members[0]!;
    return mismatchD(this.incidentConfig, chars[located]!.location.level, members.map((cid) => chars[cid]!.level.current));
  }

  /**
   * 休眠组现组（命中评估输入）：timer 在未来的角色按组归并（非零组 = 整组，零组 = 单人），
   * 跳过本次裁决 durations 覆盖的组（组内任一成员被覆盖即整组跳过——刚结算的组不评估）。
   */
  private sleepingGroups(truth: TruthStores, settledCids: readonly string[]): SleepingGroup[] {
    const chars = this.playable(truth);
    const clock = truth.world.clock;
    const settled = new Set(settledCids);
    const buckets = new Map<string, string[]>();
    for (const [cid, s] of Object.entries(chars)) {
      if (s.timer === null || s.timer <= clock) continue;
      const key = s.group !== 0 ? `g${s.group}` : `s${cid}`;
      const bucket = buckets.get(key);
      if (bucket === undefined) buckets.set(key, [cid]);
      else bucket.push(cid);
    }
    const sim = this.simChars(truth);
    const parsedSys = parseSys(truth.sys.saveData());
    const mapsRegistry = parsedSys.mapsRegistry;
    const evalRoots = mapsRegistry.maps.length > 0 ? buildMapEvalRoots(truth) : null;
    const groups: SleepingGroup[] = [];
    for (const [key, cids] of buckets) {
      const members = [...cids].sort();
      if (members.some((cid) => settled.has(cid))) continue;
      const first = chars[members[0]!]!;
      const groupLocationValue = first.group !== 0 ? (groupLocationOf(sim, first.group) ?? first.location) : first.location;
      const located = members.find((cid) => sameLocation(chars[cid]!.location, groupLocationValue)) ?? members[0]!;
      let locationLevel = chars[located]!.location.level;
      const travelingMember = members.map((cid) => chars[cid]!).find((c) => c.travel !== null);
      if (travelingMember?.travel !== null && travelingMember !== undefined && evalRoots !== null) {
        const map = mapsRegistry.maps.find((m) => m.id === travelingMember.travel!.mapId);
        if (map !== undefined) {
          const actorTree = truth.characters.tree(travelingMember.cid) as Record<string, unknown>;
          const sampled = sampleTravelAtClock(travelingMember.travel!, clock, map, evalRoots, actorTree);
          const road =
            sampled.roadId !== null
              ? map.roads.find((r) => r.id === sampled.roadId)
              : undefined;
          const attrs = resolveEffectivePointAttributes(
            map,
            { x: sampled.x, y: sampled.y },
            evalRoots,
            {
              actorTree,
              ...(road !== undefined ? { road } : {}),
            },
          );
          if (attrs.level !== null) locationLevel = attrs.level;
        }
      }
      groups.push({
        key,
        cids: members,
        locationName: groupLocationValue.name,
        locationLevel,
        memberLevels: members.map((cid) => chars[cid]!.level.current),
        remainingMinutes: Math.min(...members.map((cid) => chars[cid]!.timer!)) - clock,
      });
    }
    return groups;
  }

  /**
   * 突发命中评估（编排归本层——投骰不进 prepareNextCommand 确定性层）：
   * 休眠组现组 → evaluateIncident（判定落 incident 步 result = 重跑不重投的凭据；
   * 回溯过该步则沉睡组原样复活、续跑重评估重投骰）→ 命中即突发步。
   */
  private async maybeTriggerIncident(settledCids: readonly string[]): Promise<void> {
    const truth = this.liveTruth();
    const hitRolls: RollRecord[] = [];
    const tracedDice = wrapDicePort(this.rollDice, hitRolls);
    const sleeping = this.sleepingGroups(truth, settledCids);
    const hit = evaluateIncident(sleeping, this.incidentConfig, tracedDice);
    if (hit !== null) {
      await this.stepIncident(hit, hitRolls);
      return;
    }
    const parsedSys = parseSys(truth.sys.saveData());
    const peacefulWake = parsedSys.mapsRegistry.travel?.peacefulWake;
    if (!peacefulWake?.enabled || peacefulWake.probability <= 0 || peacefulWake.maxWakesPerTrip <= 0) {
      return;
    }
    const eligible = sleeping
      .filter(
        (group) =>
          group.remainingMinutes > 0 &&
          group.cids.every((cid) => truth.characters.get(cid).alive !== false) &&
          group.cids.some((cid) => {
            const tr = truth.characters.get(cid).travel;
            return tr !== null && tr.peacefulWakeCount < peacefulWake.maxWakesPerTrip;
          }),
      )
      .sort((a, b) => a.key.localeCompare(b.key));
    const threshold = Math.round(peacefulWake.probability * 10000);
    for (const group of eligible) {
      const roll = withRollContext(
        tracedDice,
        { source: "incident", label: "旅途平和唤醒", formula: "1d10000" },
        () => rollDie(tracedDice, 10000),
      );
      if (roll <= threshold) {
        await this.stepIncident(
          { group, D: 0, p: peacefulWake.probability },
          hitRolls,
          { peaceful: true },
        );
        break;
      }
    }
  }

  /** 结算编辑 GM 步挂起的突发评估（一次性；公共入口在任何派生检查前调用）。 */
  private async drainPendingIncidentEval(): Promise<void> {
    const settled = this.pendingIncidentEval;
    if (settled === null) return;
    this.pendingIncidentEval = null;
    await this.maybeTriggerIncident(settled);
  }

  /**
   * 按当前步重挂突发命中评估（变量消费重算纪律的突发实例）：
   * 命中评估自变量（地点 level / 角色 level / timer）被步外修改后——回溯落点、直编、编辑——
   * 结算轮终点（skip GM 步 / 正文步）成为 current 时必须重挂，续跑/玩家输入前基于新变量重投；
   * 执行钩子只随步运行触发，已完成的落点步不会重跑，不挂则评估永远丢失。
   * 召唤正文的 GM 步不挂：正文步会重跑或已成为 current，由正文钩子/正文分支负责。
   */
  private armPendingIncidentEval(): void {
    const current = this.sys.pipeline.current;
    const adjudication =
      current?.kind === "gm"
        ? (current.result as { adjudication?: AdjudicationPackage } | null)?.adjudication
        : undefined;
    if (adjudication !== undefined) {
      this.pendingIncidentEval =
        adjudication.narrativity === "skip" ? adjudication.durations.map((d) => d.cid) : null;
    } else if (current?.kind === "prose") {
      this.pendingIncidentEval = this.currentAdjudication().durations.map((d) => d.cid);
    } else {
      this.pendingIncidentEval = null;
    }
  }

  /**
   * 突发步（kind=incident，调度透明步）：突发 GM（slim 突发包）→ deltas 落库 +
   * 目标组全员 timer 对齐世界时钟立即到期（可逆 VarChange）。
   * 突发内容不落 Event——作为未裁决素材存于本步 result，经派生注入目标组角色与
   * 后续常规 GM 的当前场景开头；GM 结算覆盖该组时转写为真正 Event，注入自动消解。
   */
  private async stepIncident(
    hit: IncidentHit,
    hitRolls: readonly RollRecord[] = [],
    options?: { peaceful?: boolean },
  ): Promise<void> {
    const truth = this.liveTruth();
    const seq = this.startStep();
    const stepRolls: RollRecord[] = [...hitRolls];
    const tracedDice = wrapDicePort(this.rollDice, stepRolls);
    const isPeaceful = options?.peaceful === true;
    // 良恶/程度：平和旅途唤醒跳过恶性判定，其余走标准 rollFortune
    const fortune = isPeaceful
      ? { D: 0, malignant: false, severity: 0 }
      : rollFortune(this.incidentConfig, hit.D, tracedDice);
    const fortuneText = isPeaceful
      ? "【旅途平和唤醒】无恶性威胁；请结合当前沿途环境、路途见闻或同行互动，生成一段平和的旅途情景事件，交由角色决定应对或继续赶路。"
      : renderFortune(fortune);
    const host = this.contexts.for(
      { kind: "gm" },
      { truth, proseWindowTurns: this.proseWindowTurns, hit, fortune: fortuneText },
    );
    const activationId = `${this.runId}:act:${++this.activationSeq}`;
    this.activeActivationId = activationId;
    this.display?.agentStart(this.gm.agentName, `── 突发 GM ──`, seq, activationId);
    const controller = new AbortController();
    this.activationController = controller;
    try {
      const { raw, pkg } = await this.gm.adjudicateIncident(host, seq, controller.signal, this.display);
      const parsedSys = parseSys(truth.sys.saveData());
      const effects = applyVarDeltas(
        truth,
        pkg.deltas,
        varWriteDepsOf(parsedSys, new Set(Object.keys(truth.characters.all()))),
      );
      const deathChanges = reconcileDeadCharacters(truth);
      effects.push(...deathChanges);
      let interruptedAny = false;
      for (const cid of hit.group.cids) {
        if (truth.characters.get(cid).alive === false) continue;
        const state = truth.characters.get(cid);
        if (state.travel !== null) {
          if (isPeaceful) {
            effects.push(
              ...truth.characters.setVars(cid, {
                travel: { ...state.travel, peacefulWakeCount: state.travel.peacefulWakeCount + 1 },
              }),
            );
          }
          effects.push(...interruptCharacterTravel(truth, parsedSys, cid, truth.world.clock));
          interruptedAny = true;
        }
        effects.push(...truth.characters.setVars(cid, { timer: truth.world.clock }));
      }
      if (deathChanges.length > 0 || interruptedAny) {
        effects.push(...rederiveGroups(truth, tracedDice));
      }
      effects.push(...truth.world.setIncident(`【突发事件】${pkg.text}`, hit.group.cids));
      this.finishStep(
        seq,
        "incident",
        {
          raw,
          incident: pkg,
          target: { cids: hit.group.cids, location: hit.group.locationName },
          roll: {
            D: hit.D,
            T: hit.group.remainingMinutes,
            p: hit.p,
            malignant: fortune.malignant,
            severity: fortune.severity,
          },
          ...(isPeaceful ? { peaceful: true } : {}),
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        },
        { setup: [], effects },
      );
      this.display?.summary(this.gm.agentName, `突发事件：${pkg.text}`);
    } catch (err) {
      this.handleStepError(seq, "incident", err);
    } finally {
      this.activationController = null;
      this.activeActivationId = null;
      if (!this.disposedFlag) this.display?.agentEnd(this.gm.agentName);
    }
  }

  /** 定长状态事件步：在 draft 上推进时钟 + 结算到期/周期持续效果，作为可回溯系统步提交。 */
  private stepStatusTick(cmd: StatusTickCommand): void {
    const draft = cloneTruth(this.liveTruth());
    const seq = draft.sys.pipeline.seq + 1;
    const entry = buildArchiveEntry(draft.sys.pipeline.current);
    if (entry !== null) draft.archive.append(entry);
    draft.sys.setPipeline({ seq, current: null });

    const setup: VarChange[] = [];
    if (cmd.setup.due !== undefined && cmd.setup.due > draft.world.clock) {
      setup.push(...draft.world.setClock(cmd.setup.due));
    }
    const parsedSys = parseSys(draft.sys.saveData());
    const travelRes = advanceTravelsToClock(draft, parsedSys, draft.world.clock, this.rollDice);
    const settled = settleTimeStatuses(draft, draft.world.clock, this.rollDice);
    // 状态事件步是独立提交路径：定长状态结算后求值通用触发器（边沿副作用并入本步 effects）
    const triggered = evaluateTriggers(draft, { rollDice: this.rollDice });
    const mergedUiEvents = new Map<string, UiEventItem>();
    for (const ev of [...settled.uiEvents, ...triggered.uiEvents]) {
      mergedUiEvents.set(`${ev.event}\0${ev.triggerId}\0${ev.bindingKey ?? ""}`, ev);
    }
    this.recordUiEvents([...mergedUiEvents.values()]);
    const current: PipelineCurrent = {
      seq,
      kind: "status_tick",
      result: { clock: draft.world.clock, triggeredGm: settled.triggeredGm || triggered.triggerGm },
      changes: { setup, effects: [...travelRes.changes, ...settled.changes, ...triggered.changes] },
    };
    draft.sys.setPipeline({ seq, current });
    this.commitTruth(draft, "step", flatChanges(current.changes));
  }

  /** 旅途接近相遇步：推进时钟并插值、结算到期状态、中断相遇双方旅途并合组唤醒。 */
  private stepEncounterTick(cmd: EncounterTickCommand): void {
    const draft = cloneTruth(this.liveTruth());
    const seq = draft.sys.pipeline.seq + 1;
    const entry = buildArchiveEntry(draft.sys.pipeline.current);
    if (entry !== null) draft.archive.append(entry);
    draft.sys.setPipeline({ seq, current: null });

    const setup: VarChange[] = [];
    if (cmd.setup.due !== undefined && cmd.setup.due > draft.world.clock) {
      setup.push(...draft.world.setClock(cmd.setup.due));
    }
    const parsedSys = parseSys(draft.sys.saveData());
    const effects: VarChange[] = [];
    effects.push(...advanceTravelsToClock(draft, parsedSys, draft.world.clock, this.rollDice).changes);
    const settled = settleTimeStatuses(draft, draft.world.clock, this.rollDice);
    effects.push(...settled.changes);
    for (const cid of cmd.cids) {
      const state = draft.characters.all()[cid];
      if (state === undefined || state.alive === false) continue;
      if (state.travel !== null) {
        effects.push(
          ...interruptCharacterTravel(draft, parsedSys, cid, draft.world.clock, cmd.locationName),
        );
      } else {
        const deps = varWriteDepsOf(parsedSys, new Set(Object.keys(draft.characters.all())));
        effects.push(
          ...writeVars(
            { world: draft.world, characters: draft.characters },
            [{ path: `characters.${cid}.location.name`, op: "=", value: cmd.locationName }],
            "program",
            deps,
          ),
        );
      }
      effects.push(...draft.characters.setVars(cid, { timer: draft.world.clock }));
    }
    // 相遇即合组：把相遇双方/多方的末级坐标统一到同一相遇点（名字已统一为 cmd.locationName）
    let meetingLeaf: { map_id: string; x: number; y: number } | null = null;
    for (const cid of cmd.cids) {
      const state = draft.characters.all()[cid];
      if (state === undefined || state.alive === false) continue;
      meetingLeaf = leafCoordOf(state.location);
      if (meetingLeaf !== null) break;
    }
    if (meetingLeaf !== null) {
      for (const cid of cmd.cids) {
        const state = draft.characters.all()[cid];
        if (state === undefined || state.alive === false) continue;
        const leaf = leafCoordOf(state.location);
        if (
          leaf === null ||
          leaf.map_id !== meetingLeaf.map_id ||
          leaf.x !== meetingLeaf.x ||
          leaf.y !== meetingLeaf.y ||
          state.location.name !== cmd.locationName
        ) {
          effects.push(
            ...syncCharacterMapPosition(
              draft,
              parsedSys,
              cid,
              meetingLeaf.map_id,
              meetingLeaf.x,
              meetingLeaf.y,
              { locationName: cmd.locationName },
            ),
          );
        }
      }
    }
    effects.push(...rederiveGroups(draft, this.rollDice));
    const triggered = evaluateTriggers(draft, { rollDice: this.rollDice });
    effects.push(...triggered.changes);
    const mergedUiEvents = new Map<string, UiEventItem>();
    for (const ev of [...settled.uiEvents, ...triggered.uiEvents]) {
      mergedUiEvents.set(`${ev.event}\0${ev.triggerId}\0${ev.bindingKey ?? ""}`, ev);
    }
    this.recordUiEvents([...mergedUiEvents.values()]);
    const current: PipelineCurrent = {
      seq,
      kind: "encounter_tick",
      result: {
        clock: draft.world.clock,
        mapId: cmd.mapId,
        cids: [...cmd.cids],
        locationName: cmd.locationName,
      },
      changes: { setup, effects },
    };
    draft.sys.setPipeline({ seq, current });
    this.commitTruth(draft, "step", flatChanges(current.changes));
  }

  /** 执行单个 NPC 独占界面事件（immediate）：同构驱动多轮预览/提交/放弃，finally 清理 busy。 */
  private async stepNpcUiEvent(cmd: Extract<NextCommand, { type: "ui_event" }>): Promise<void> {
    const initialTruth = this.liveTruth();
    const pending = initialTruth.sys.pendingUiEvents.find((item) => item.id === cmd.pendingId);
    if (pending === undefined) return;
    const actorState = initialTruth.characters.all()[cmd.cid];
    if (actorState === undefined || actorState.alive === false) return;
    const name = actorState.name;
    const seq = Math.max(1, initialTruth.sys.pipeline.seq);
    const controller = new AbortController();
    const prevController = this.activationController;
    this.activationController = controller;
    try {
      const parsedSys = parseSys(initialTruth.sys.saveData());
      const allowedPaths = parsedSys.uiEventsRegistry[pending.event]?.npc?.allowedPaths;
      await executeNpcUiEventFlow({
        pending,
        cid: cmd.cid,
        name,
        seq,
        character: this.character,
        getTruth: () => this.liveTruth(),
        buildHost: (truth) =>
          this.contexts.for({ kind: "character", cid: cmd.cid }, { truth, proseWindowTurns: this.proseWindowTurns }),
        previewGenerate: async (generatorId, options) => {
          const genRes = await this.previewUiEventGenerate(
            {
              event: pending.event,
              generator: generatorId,
              pendingId: pending.id,
              ...(options?.spec !== undefined ? { spec: options.spec } : {}),
              ...(options?.count !== undefined ? { count: options.count } : {}),
              ...(options?.excludeNames !== undefined ? { excludeNames: options.excludeNames } : {}),
            },
            controller.signal,
            { forNpcCid: cmd.cid, skipBusyCheck: true },
          );
          return genRes;
        },
        commitSubmit: (vars, options) => {
          this.submitUiEventVars(pending.event, vars, {
            pendingId: pending.id,
            done: options.done,
            ...(options.summary !== undefined ? { summary: options.summary } : {}),
            actorCid: cmd.cid,
            actorPrefix: "self",
            ...(allowedPaths !== undefined ? { allowedPaths } : {}),
            skipBusyCheck: true,
          });
        },
        commitDismiss: (options) => {
          this.submitUiEventVars(pending.event, undefined, {
            dismiss: true,
            pendingId: pending.id,
            ...(options.summary !== undefined ? { summary: options.summary } : {}),
            actorCid: cmd.cid,
            skipBusyCheck: true,
          });
        },
        onProgress: (notice) => {
          if (notice.active) {
            this.activeUiBusy = {
              cid: notice.cid,
              name: notice.name ?? name,
              event: notice.event,
              ...(notice.title !== undefined ? { title: notice.title } : {}),
              round: notice.round ?? 1,
              maxRounds: notice.maxRounds ?? 1,
              phase: notice.phase ?? "deciding",
            };
          } else {
            this.activeUiBusy = null;
          }
          if (!this.disposedFlag) this.display?.uiEventBusy?.(notice);
        },
        signal: controller.signal,
        ...(this.display !== undefined ? { display: this.display } : {}),
      });
    } finally {
      this.activeUiBusy = null;
      this.activationController = prevController;
    }
  }

  /**
   * 按派生状态续跑直到 await_player、撞上 interrupted 步或命中暂停选项（内部；
   * 入口校验见 continuePipeline）。暂停 = 一次性闸门：只在本次续跑已执行过步后生效
   * （lastKind 记录本次已完成的步 kind；玩家输入步由 handlePlayerInput 预置 "player"），
   * 停 = 冻结在当前派生 phase，点"继续"走 continuePipeline 原路恢复。
   */
  private async runPipeline(lastKind: string | null = null): Promise<string> {
    let prose = "";
    for (;;) {
      this.assertAlive(); // 强制切换兜底：已销毁会话不得再开新步（在途 LLM 由 abort 中止）
      if (this.sys.pipeline.current?.interrupted === true) return prose; // 冻结在暂停态
      const cmd = this.prepareNextCommand().command;
      if (cmd.type === "player_dead") return prose;
      if (cmd.type === "ui_event") {
        if (cmd.isPlayer) return prose;
        await this.stepNpcUiEvent(cmd);
        lastKind = "ui_event";
        continue;
      }
      if (cmd.type === "player") {
        if (cmd.reason === "deadlock") {
          console.warn("调度死锁防御：全员无计时器，停等玩家输入（请检查 GM 是否漏设 timer）");
        }
        return prose;
      }
      if (lastKind !== null) {
        const pause = this.pauseOptions;
        if (pause.everyStep) return prose; // 每轮暂停：每步完成后停
        if (cmd.type === "gm" && pause.beforeGm) return prose; // GM 前暂停
        if (lastKind === "gm" && pause.afterGm) return prose; // GM 后暂停
        if (lastKind === "prose" && pause.afterProse) return prose; // 正文后暂停
      }
      if (cmd.type === "character") await this.stepCharacter(cmd.cid, cmd);
      else if (cmd.type === "gm") await this.stepGm(cmd);
      else if (cmd.type === "status_tick") this.stepStatusTick(cmd);
      else if (cmd.type === "encounter_tick") this.stepEncounterTick(cmd);
      else prose = await this.stepProse();
      lastKind = this.sys.pipeline.current?.kind ?? null;
    }
  }

  /**
   * 继续：按派生状态自动接着跑。
   * 当前步标记 interrupted 时拒绝——必须先回溯或编辑（B 步暂停态权限框架）。
   */
  async continuePipeline(): Promise<void> {
    if (this.sys.pipeline.current?.interrupted === true) {
      throw new Error("当前步已被停止：请先回溯或编辑补全");
    }
    await this.drainPendingIncidentEval();
    await this.runPipeline();
  }

  /** 玩家输入：仅在派生命令 = player 时接受（暂停态权限框架）；输入即其本轮行动。 */
  async handlePlayerInput(input: string): Promise<string> {
    if (this.sys.pipeline.current?.interrupted === true) {
      throw new Error("当前步已被停止：请先回溯或编辑补全");
    }
    await this.drainPendingIncidentEval();
    const cmd = this.prepareNextCommand().command; // 权限检查走统一入口
    if (cmd.type === "player_dead" || !this.isPlayerAlive(this.liveTruth())) {
      throw new Error("主控角色已阵亡，无法继续行动：请回溯或结束本局");
    }
    if (cmd.type === "ui_event" && cmd.isPlayer) {
      throw new Error("当前有独占界面事件待完成，请先在弹窗中处理");
    }
    if (cmd.type !== "player") {
      // 指明当前在等谁（直编调度变量后 phase 可能刚变，模糊措辞会误导玩家反复输入）
      const waiting =
        cmd.type === "character"
          ? `角色 ${this.characters.get(cmd.cid).name}（${cmd.cid}）行动`
          : cmd.type === "gm"
            ? "GM 裁决"
            : cmd.type === "status_tick"
              ? "状态计时结算"
              : cmd.type === "encounter_tick"
                ? "旅途相遇结算"
                : cmd.type === "ui_event"
                  ? `界面事件 ${cmd.event}（${cmd.cid}）处理`
                  : "正文渲染";
      throw new Error(`现在不是玩家回合：正在等待${waiting}。请先继续、回溯或编辑`);
    }
    await this.stepPlayer(input, cmd);
    // 玩家步已完成：预置 lastKind 让暂停选项对本次续跑生效（如 GM 前暂停拦在玩家步之后的 GM）
    return this.runPipeline("player");
  }

  /**
   * 指令提交（上帝/写作指令，WS directive 命令）：写入 world.directives.{god,writing}
   *（后来者居上）。一次 commitTruth 提交（revision 前移 + transition 广播），不产生 archive 步。
   * 受理窗口 = 有活跃会话且 LLM 不在途（与直接编辑同闸）；不校验 phase/interrupted，
   * 随下一次 GM/正文激活生效（当轮一次性，由对应步骤清空并记入 VarChange）。
   */
  submitDirective(mode: DirectiveMode, text: string): void {
    if (this.llmBusy) throw new Error("LLM 运行中：请等待当前生成结束后再提交指令");
    const draft = cloneTruth(this.liveTruth());
    const change = draft.world.setDirective(mode, text);
    this.commitTruth(draft, "admin_edit", [change]);
  }

  /**
   * 回溯到 targetSeq（= 回到第 targetSeq 步刚完成的位置）：
   * **倒序反向执行变量变更**——先反向当前步（若 current.seq > targetSeq），
   * 再逐条弹出 archive 中 seq > targetSeq 的条目并反向其 StepChanges
   * （倒序 effects 再倒序 setup ≡ 扁平倒序；只消费记录的 before，
   * 不重新解析旧输出、不调规划器、不重投骰），直到 current = 第 targetSeq 条、
   * archive ≤ targetSeq-1（不变量：归档只到上一步、current = 最新步）。
   * 回滚后变量（含角色 workingset / pending_invitation 与世界 directives / incident）
   * 与第 targetSeq 步结束时逐字节一致。
   * events 截到 seq ≤ targetSeq；lore 按 changelog 反向回滚（均不留底）；
   * phase 不落盘（pipelineInfo 现算）；llm-recent 不动。
   * 全程在 draft 上执行，一次 commitTruth（reason="rollback"）后 adopt——
   * revision 递增、seq 回退；commit 失败则 live 零变化。
   */
  rollbackTo(targetSeq: number): void {
    if (!Number.isInteger(targetSeq) || targetSeq < 1) {
      throw new Error(`无效的目标轮次: ${targetSeq}`);
    }
    const p = this.sys.pipeline;
    if (targetSeq === p.seq && p.current !== null) return; // 已在该步之后

    // 1. 目标校验（先于任何反向执行，避免无效目标破坏状态）
    const archive = this.archive.readAll();
    const popped = archive.find((e) => e.seq === targetSeq);
    if (!popped) {
      throw new Error(`目标轮次 ${targetSeq} 不存在（归档范围外或已是当前步）`);
    }
    const toRevert = archive
      .filter((e) => e.seq > targetSeq)
      .sort((a, b) => b.seq - a.seq);
    for (const e of toRevert) {
      if (e.changes === undefined) {
        throw new Error(`归档第 ${e.seq} 步无变更记录，无法回滚变量`);
      }
    }

    // 2. draft：反向当前步（它就是要被回滚掉的最新步）+ 逐条弹出反向（倒序）
    const draft = cloneTruth(this.liveTruth());
    const dp = draft.sys.pipeline;
    if (dp.current !== null && dp.current.seq > targetSeq) {
      this.revertVarChanges(draft, flatChanges(dp.current.changes));
    }
    for (const e of toRevert) {
      this.revertVarChanges(draft, flatChanges(e.changes));
    }

    // 3. 截断/回滚各文件
    draft.archive.truncateToSeq(targetSeq - 1);
    draft.events.truncateToSeq(targetSeq);
    draft.loreStore.rollbackToSeq(targetSeq);

    // 4. 流水线：current = 弹出步（丢弃原 current——那正是被回溯掉的内容）
    const current: PipelineCurrent = {
      seq: popped.seq,
      kind: popped.kind,
      result: popped.result,
      ...(popped.changes !== undefined ? { changes: popped.changes } : {}),
      ...(popped.edited === true ? { edited: true } : {}),
    };
    draft.sys.setPipeline({
      seq: targetSeq,
      current,
    });

    // 5. 一次提交（回滚结果 = 新 Generation）→ adopt；commit 成功后才推进水位
    this.commitTruth(draft, "rollback", []);
    this.previewGenerateCalls.clear();
    this.eventSeq = scanEventWatermark(this.events.readAll());
    // 回溯落点是结算轮终点（skip GM 步/正文步）时重挂命中评估：执行钩子只随步运行触发，
    // 已完成的落点步不会重跑——续跑/玩家输入前必须按回溯后的变量重投（变量消费重算纪律）
    this.armPendingIncidentEval();
    // commit 后立即经统一入口刷新派生态（下一次权限检查必须立即得到新顺序；短路路径成本可忽略）
    this.prepareNextCommand();
  }

  /** 执行单条建角/晋升请求（调用 gm.create_character 并确定性落盘）。 */
  private async runCharOp(
    truth: TruthStores,
    op: CharOpRequest,
    seq: number,
    signal: AbortSignal,
    parsedSys: ParsedSys,
  ): Promise<{ cid: string; changes: VarChange[] }> {
    const host = this.contexts.for(
      { kind: "gm" },
      { truth, proseWindowTurns: this.proseWindowTurns },
    );
    let existingSummary: string | undefined;
    if (op.op === "promote") {
      const targetCid = normalizeCid(op.cid);
      const state = truth.characters.get(targetCid);
      existingSummary = JSON.stringify(
        {
          cid: targetCid,
          name: state.name,
          unit_tier: state.unit_tier,
          unit_count: state.unit_count,
          location: state.location,
          reaction: state.reaction,
          vars: state.vars,
        },
        null,
        2,
      );
    }
    const { pkg } = await this.gm.createCharacter(
      host,
      op,
      seq,
      signal,
      this.display,
      existingSummary,
      (candidate) => validateCharCreateOp(truth, op, candidate, parsedSys),
    );
    return applyCharCreateOp(truth, op, pkg, parsedSys);
  }

  /** 独立建角/晋升入口（在 draft 上执行 gm.create_character + 落盘 + 重派生，整步提交）。 */
  async executeCharOp(op: CharOpRequest): Promise<{ cid: string; changes: VarChange[] }> {
    this.assertAlive();
    const draft = cloneTruth(this.liveTruth());
    const parsedSys = parseSys(draft.sys.saveData());
    const seq = this.sys.pipeline.seq;
    const controller = new AbortController();
    const prevController = this.activationController;
    this.activationController = controller;
    try {
      const created = await this.runCharOp(draft, op, seq, controller.signal, parsedSys);
      const allChanges: VarChange[] = [...created.changes];
      bindCascade(
        { world: draft.world, characters: draft.characters },
        varWriteDepsOf(parsedSys, new Set(Object.keys(draft.characters.all()))),
      );
      allChanges.push(...reconcileDeadCharacters(draft));
      allChanges.push(...rederiveGroups(draft, this.rollDice));
      const postTriggers = evaluateTriggers(draft, { rollDice: this.rollDice });
      allChanges.push(...postTriggers.changes);
      this.recordUiEvents(postTriggers.uiEvents);
      this.mergeDirectEditChanges(draft, allChanges);
      this.commitTruth(draft, "admin_edit", allChanges);
      this.armPendingIncidentEval();
      this.prepareNextCommand();
      return { cid: created.cid, changes: allChanges };
    } finally {
      this.activationController = prevController;
    }
  }

  /** 执行单条通用结构化实例生成请求（调用 skill.generateInstances 并确定性落盘）。 */
  private async runGenerateOp(
    truth: TruthStores,
    op: GenerateOpRequest,
    seq: number,
    signal: AbortSignal,
    parsedSys: ParsedSys,
  ): Promise<{ targetPath: string; items: AppliedGeneratedItemMeta[]; changes: VarChange[] }> {
    const resolved = resolveGenerateTarget(truth, op, parsedSys);
    const schemaSummary = summarizeTypeSchema(op.type_name, parsedSys.template, op.allowed_nested_types);
    const host =
      resolved.ownerCid !== undefined
        ? this.contexts.for(
            { kind: "character", cid: resolved.ownerCid },
            { truth, proseWindowTurns: this.proseWindowTurns },
          )
        : this.contexts.for({ kind: "gm" }, { truth, proseWindowTurns: this.proseWindowTurns });
    const { pkg: validated } = await this.skill.generateInstances(
      host,
      {
        typeName: op.type_name,
        targetPath: resolved.targetPath,
        mode: resolved.mode,
        count: resolved.expectedCount,
        spec: op.spec,
        schemaSummary,
        ...(op.allowed_nested_types !== undefined ? { allowedNestedTypes: op.allowed_nested_types } : {}),
        withAction: op.with_action === true,
        ...(op.needs_gm_on_complete !== undefined ? { needsGmOnComplete: op.needs_gm_on_complete } : {}),
        existingNames: resolved.existingNames,
        validate: (candidate) => validateGeneratedInstances(truth, op, candidate, parsedSys),
      },
      seq,
      signal,
      this.display,
    );
    const applied = applyGeneratedInstances(truth, op, validated, parsedSys);
    return { targetPath: resolved.targetPath, items: applied.items, changes: applied.changes };
  }

  /** 独立通用结构化实例生成入口（在 draft 上执行 skill.generate + 落盘 + 重派生，整步提交）。 */
  async executeGenerateOp(
    op: GenerateOpRequest,
  ): Promise<{ targetPath: string; items: AppliedGeneratedItemMeta[]; changes: VarChange[] }> {
    this.assertAlive();
    const draft = cloneTruth(this.liveTruth());
    const parsedSys = parseSys(draft.sys.saveData());
    const seq = this.sys.pipeline.seq;
    const controller = new AbortController();
    const prevController = this.activationController;
    this.activationController = controller;
    try {
      const generated = await this.runGenerateOp(draft, op, seq, controller.signal, parsedSys);
      const allChanges: VarChange[] = [...generated.changes];
      bindCascade(
        { world: draft.world, characters: draft.characters },
        varWriteDepsOf(parsedSys, new Set(Object.keys(draft.characters.all()))),
      );
      allChanges.push(...reconcileDeadCharacters(draft));
      allChanges.push(...rederiveGroups(draft, this.rollDice));
      const postTriggers = evaluateTriggers(draft, { rollDice: this.rollDice });
      allChanges.push(...postTriggers.changes);
      this.recordUiEvents(postTriggers.uiEvents);
      this.mergeDirectEditChanges(draft, allChanges);
      this.commitTruth(draft, "admin_edit", allChanges);
      this.armPendingIncidentEval();
      this.prepareNextCommand();
      return { targetPath: generated.targetPath, items: generated.items, changes: allChanges };
    } finally {
      this.activationController = prevController;
    }
  }

  /** 倒序反向执行一组变量变更（world.* → world；characters.C*(.*) → characters；sys.* → sys）。 */
  private revertVarChanges(truth: TruthStores, changes: readonly VarChange[]): void {
    for (const c of [...changes].reverse()) {
      if (c.path.startsWith("world.")) truth.world.revertChange(c);
      else if (/^characters\.C(?:0|[1-9]\d*)(?:\.|$)/.test(c.path)) truth.characters.revertChange(c);
      else if (c.path.startsWith("sys.")) truth.sys.revertChange(c);
      else throw new Error(`无法分发反向变量路径: ${c.path}`);
    }
  }

  /**
   * 手动编辑当前步原始返回（编辑-继续合并）：
   * zod 校验（决策包/GM 裁决包必须合法 JSON；正文纯文本直接过）→
   * 写回 pipeline.current.result 并置 edited、清 interrupted。
   * 编辑 = 该步的一次新输出：setup 段原样保留，draft 上倒序反转旧 effects 段后，
   * 用**与正常路径同一效果规划器**（planActorDecision/planGmAdjudication）生成新
   * effects 段（relations/工作集/acted/邀请应答/标记/GM 效应全部同规则，无手工复制）；
   * invitation 上下文保留在 result（重放输入，非下标）。
   * 已完成 GM 步（含回滚到 GM 步）可编辑：旧 effects 先整体反向（变量倒序+事件截断），
   * 再按编辑包重新裁决——事件替换提交（activation 无状态，无缓存需重建）。
   * 突发步同语义可编辑：反转旧 effects（deltas + timer 对齐）后按编辑包重放，
   * target/roll 命中快照是投骰凭据不随编辑改变。
   * **draft 机制**：解析在任何变异之前（失败抛错，draft 直接丢弃，内存零变化）；
   * 全部变异以 draft 为靶（GM 分支同样在 draft 上先反转旧效应、后 validateAdjudicationRound——
   * 校验失败 draft 丢弃，不再留下"已反转状态"），一次 commitTruth 提交后 adopt。
   * 玩家步与角色步同一路径可编辑：cid 取玩家操控角色，编辑文本必须是合法决策包 JSON。
   */
  editResult(text: string): void {
    const current = this.sys.pipeline.current;
    if (current === null) throw new Error("没有可编辑的当前步");
    const edited: PipelineCurrent = { seq: current.seq, kind: current.kind, result: null, edited: true };

    if (current.kind === "player" || current.kind.startsWith("character:")) {
      // 解析失败在任何变异前抛（此时 draft 尚未建立，live 内存零变化）
      const pkg = this.parseJsonField<DecisionPackage>(text, DecisionPackageSchema, "决策包");
      const draft = cloneTruth(this.liveTruth());
      const cid = current.kind === "player" ? this.playerCid(draft) : current.kind.slice("character:".length);
      const prior = current.result as {
        invitation?: ActorInvitationContext;
      } | null;
      // setup 段原样保留；旧 effects 段整段倒序反向（revertVarChanges 内部倒序，传正序；
      // interrupted 步 effects 为空段，反向为无操作）
      const setup = [...(current.changes?.setup ?? [])];
      this.revertVarChanges(draft, current.changes?.effects ?? []);
      const stepRolls: RollRecord[] = [];
      const tracedDice = wrapDicePort(this.rollDice, stepRolls);
      const effects = this.planDecision(draft, cid, pkg, current.seq, prior?.invitation, tracedDice);
      this.recordUiEvents(effects.uiEvents);
      edited.result = {
        raw: text,
        decision: pkg,
        // 玩家步保留 input：历史投影与正文工作集渲染按该字段取玩家言行
        ...(current.kind === "player" ? { input: text } : {}),
        // 邀请上下文原样保留（再次编辑的重放输入；投影重建按已应答处理）
        ...(prior?.invitation !== undefined ? { invitation: prior.invitation } : {}),
        // 动作标记（若有）随重投重新结算，摘要同样留存（历史/工作集重建）
        ...(effects.action !== undefined ? { action: effects.action } : {}),
        // 唤醒标记（若有）随重投重新结算；preWakeTimer 随新 effects 一并留存
        ...(effects.wake !== undefined ? { wake: effects.wake } : {}),
        ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
      };
      edited.changes = { setup, effects: effects.changes };
      draft.sys.setPipeline({ current: edited });
      this.commitTruth(draft, "admin_edit", flatChanges(edited.changes));
    } else if (current.kind === "gm") {
      // 解析失败在任何变异前抛（draft 尚未建立，live 内存零变化）
      const pkg = this.parseJsonField<AdjudicationPackage>(text, AdjudicationPackageSchema, "裁决包");
      const draft = cloneTruth(this.liveTruth());
      const previous = current.result as { round_scenes?: Record<string, number> } | null;
      const setup = [...(current.changes?.setup ?? [])];
      const stepRolls: RollRecord[] = [];
      const tracedDice = wrapDicePort(this.rollDice, stepRolls);
      if (current.interrupted === true) {
        // 暂停态：效应从未应用（effects 空段）——直接按编辑包补做（工作集仍是 GM 前的完整轮）
        const roundCids = this.roundCidsOf(draft);
        validateAdjudicationRound(
          pkg,
          this.expectedGmDurationCids(draft, roundCids),
          parseSys(draft.sys.saveData()).template.timeUnits,
        );
        const roundScenes = previous?.round_scenes ?? Object.fromEntries(roundCids.map((cid) => [cid, draft.characters.get(cid).group]));
        const allocator = this.eventIdAllocator(scanEventWatermark(draft.events.readAll()));
        const effects = planGmAdjudication(draft, {
          seq: current.seq,
          pkg,
          roundCids,
          allocateEventId: allocator.allocate,
          rollDice: tracedDice,
        });
        this.recordUiEvents(effects.uiEvents);
        edited.result = {
          raw: text,
          adjudication: pkg,
          round_scenes: roundScenes,
          ...(effects.effectiveDurations !== undefined
            ? { effectiveDurations: effects.effectiveDurations }
            : {}),
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        };
        edited.changes = { setup, effects: effects.changes };
      } else {
        // 已完成 GM 步（含回滚到 GM 步）：旧 effects 已应用——
        // draft 上先整体反向（变量倒序还原 workingset / pending_invitation / directives / incident + 事件按 seq 截断）、后校验编辑包：
        // 校验失败 → draft 整体丢弃，live 内存/CURRENT/磁盘三不变。
        this.revertVarChanges(draft, current.changes?.effects ?? []);
        const roundCids = this.roundCidsOf(draft);
        validateAdjudicationRound(
          pkg,
          this.expectedGmDurationCids(draft, roundCids),
          parseSys(draft.sys.saveData()).template.timeUnits,
        );
        draft.events.truncateToSeq(current.seq - 1);
        const roundScenes = previous?.round_scenes ?? Object.fromEntries(roundCids.map((cid) => [cid, draft.characters.get(cid).group]));
        const allocator = this.eventIdAllocator(scanEventWatermark(draft.events.readAll()));
        const effects = planGmAdjudication(draft, {
          seq: current.seq,
          pkg,
          roundCids,
          allocateEventId: allocator.allocate,
          rollDice: tracedDice,
        });
        this.recordUiEvents(effects.uiEvents);
        edited.result = {
          raw: text,
          adjudication: pkg,
          round_scenes: roundScenes,
          ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
        };
        edited.changes = { setup, effects: effects.changes };
      }
      draft.sys.setPipeline({ current: edited });
      this.commitTruth(draft, "admin_edit", flatChanges(edited.changes));
      this.eventSeq = scanEventWatermark(this.events.readAll());
      // 编辑 = 该步的一次新输出：结算轮重置——按当前步重挂突发命中评估，续跑/玩家输入前重投
      this.armPendingIncidentEval();
    } else if (current.kind === "incident") {
      // 突发步编辑（同 GM 步语义 = 该步的一次新输出）：draft 上反转旧 effects
      // （deltas + timer 对齐 + world.incident）后用编辑包重放——deltas 重落库 + 目标组全员 timer 重新对齐
      // 时钟 + world.incident 重写；target/roll 快照是命中投骰凭据，不随编辑改变。评估已发生，重挂助手归 null。
      const pkg = this.parseJsonField(text, IncidentPackageSchema, "突发包");
      const previous = current.result as {
        target?: { cids: string[]; location: string };
        roll?: { D: number; T: number; p: number; malignant: boolean; severity: number };
        rolls?: RollRecord[];
      } | null;
      if (previous?.target === undefined || previous.roll === undefined) {
        throw new Error("突发步缺少 target/roll 快照（该步可能已被停止）：请回溯到该步之前重跑");
      }
      const target = previous.target;
      const roll = previous.roll;
      const stepRolls: RollRecord[] = Array.isArray(previous.rolls) ? [...previous.rolls] : [];
      const tracedDice = wrapDicePort(this.rollDice, stepRolls);
      const draft = cloneTruth(this.liveTruth());
      this.revertVarChanges(draft, current.changes?.effects ?? []);
      const effects = applyVarDeltas(
        draft,
        pkg.deltas,
        varWriteDepsOf(parseSys(draft.sys.saveData()), new Set(Object.keys(draft.characters.all()))),
      );
      const deathChanges = reconcileDeadCharacters(draft);
      effects.push(...deathChanges);
      for (const cid of target.cids) {
        if (draft.characters.get(cid).alive === false) continue;
        effects.push(...draft.characters.setVars(cid, { timer: draft.world.clock }));
      }
      if (deathChanges.length > 0) {
        effects.push(...rederiveGroups(draft, tracedDice));
      }
      effects.push(...draft.world.setIncident(`【突发事件】${pkg.text}`, target.cids));
      edited.result = {
        raw: text,
        incident: pkg,
        target,
        roll,
        ...(stepRolls.length > 0 ? { rolls: stepRolls } : {}),
      };
      edited.changes = { setup: [], effects };
      draft.sys.setPipeline({ current: edited });
      this.commitTruth(draft, "admin_edit", flatChanges(edited.changes));
      this.armPendingIncidentEval();
    } else {
      // prose 编辑替换正文文本，参与者与行动时场景原样保留；若正文前曾中断或尚存残留 writing/workingset 一并清空并记入 effects。
      const previous = current.result as Partial<ArchivedProseResult> | null;
      if (!previous?.participants || !previous.scenes) throw new Error("正文归档缺少 participants/scenes，请新建会话/重启服务");
      edited.result = { raw: text, prose: text, participants: previous.participants, scenes: previous.scenes };
      const draft = cloneTruth(this.liveTruth());
      const extraEffects: VarChange[] = [...draft.world.clearDirectives(["writing"])];
      for (const cid of Object.keys(draft.characters.all())) {
        extraEffects.push(...draft.characters.clearWorkingSet(cid));
      }
      edited.changes = {
        setup: [...(current.changes?.setup ?? [])],
        effects: [...(current.changes?.effects ?? []), ...extraEffects],
      };
      draft.sys.setPipeline({ current: edited });
      this.commitTruth(draft, "admin_edit", flatChanges(edited.changes));
      // 正文编辑 = 该步的一次新输出：结算轮重置——按当前步重挂突发命中评估，续跑/玩家输入前重投
      this.armPendingIncidentEval();
    }

    // commit 后立即经统一入口刷新派生态（下一次权限检查必须立即得到新顺序；短路路径成本可忽略）
    this.prepareNextCommand();
  }

  private parseJsonField<T>(text: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, label: string): T {
    try {
      return schema.parse(extractJson(text));
    } catch (err) {
      throw new Error(`${label}解析失败：${(err as Error).message.slice(0, 300)}`, { cause: err });
    }
  }

  /** 中止当前在途 LLM 调用（停止按钮；步内捕获 LLMAbortedError 后冻结）。 */
  abortCurrent(): void {
    this.activationController?.abort();
  }

  /**
   * 销毁会话（会话切换与强制结束）：置旗标 + 中止在途 activation。
   * 其后 commit 闸（commitGeneration/commitTruth）与 runPipeline 开步一律抛
   * DisposedSessionError——旧 run 晚到结果不得提交真相、不得触发 onCommit 广播。
   * 已知简化：中止超时强制失效计时器不实现，本旗标即兜底。
   */
  dispose(): void {
    this.disposedFlag = true;
    this.abortCurrent();
  }

  /** 是否已销毁（Coordinator 切换会话后旧会话晚到提交防御）。 */
  get disposed(): boolean {
    return this.disposedFlag;
  }

  /** 当前在途 activation 的 ID（`${runId}:act:${n}`；无在途为 null；stop 定向中止核对用）。 */
  get currentActivationId(): string | null {
    return this.activeActivationId;
  }

  /** 当前会话所属世界包 ID。 */
  get currentWorldSetId(): string {
    return this.worldSetId;
  }

  /** 玩家溢出选择应答（controller 队列外调用；交给 Display 的在途请求收口）。 */
  resolveOverflowChoice(choiceId: string, resolution: OverflowResolution): void {
    if (this.display?.resolveOverflowChoice === undefined) {
      throw new Error("当前界面不支持溢出选择应答");
    }
    this.display.resolveOverflowChoice(choiceId, resolution);
  }

  /** 重连重发用：当前在途玩家溢出选择（无 = null）。 */
  pendingOverflowChoice(): { requestId: string; request: OverflowChoiceRequest } | null {
    if (this.display === undefined || !("pendingOverflowChoice" in this.display)) return null;
    return (
      this.display as unknown as {
        pendingOverflowChoice(): { requestId: string; request: OverflowChoiceRequest } | null;
      }
    ).pendingOverflowChoice();
  }

  /** 重连重发：把在途玩家溢出选择请求再广播一次（无在途 = no-op）。 */
  resendOverflowChoice(): void {
    if (this.display === undefined || !("resendOverflowChoice" in this.display)) return;
    (this.display as unknown as { resendOverflowChoice(): void }).resendOverflowChoice();
  }

  /** 当前存档 revision（SessionCoordinator 的 baseRevision 乐观并发校验基准）。 */
  get revision(): number {
    return this.currentRevision;
  }

  /** 当前总轮次 seq（缓存埋点标记/测试观测用）。 */
  get turnCount(): number {
    return this.sys.pipeline.seq;
  }

  /** 当前世界时钟（分钟标量，测试观测用）。 */
  get worldTime(): number {
    return this.world.clock;
  }

  /**
   * 当前真相只读快照：七 Store 数据视图，commit 后恒冻结。
   * 查询/注入/广播共享同一 revision 根；写入会在运行期抛 TypeError（编译期由 DeepReadonly 挡）。
   */
  snapshot(): DeepReadonly<SaveSet> {
    return collectSave(this.liveTruth());
  }

  /**
   * 人类用户状态投影（拟真模式 denied 路径；全知恒空）。
   * 每次调用现算、不缓存（与注入侧同口径的读者 scope，见 statusbarProjection）。
   */
  humanStatus(): StatusProjection {
    return buildStatusProjection(this.liveTruth(), parseSys(this.sys.saveData()));
  }

  /**
   * 面向前端界面事件的玩家可见脱壳上下文（仅含 world 与玩家自身树，严格按玩家 TAG 过滤），
   * 同时返回 pendingEvents / activeImmediate / mountedEvents / uiBusy（并保留旧字段 pendingUiEvents / runId / worldSetId / playerCid）。
   */
  getUiEventContext(): {
    runId: string;
    revision: number;
    worldSetId: string;
    pendingUiEvents: UiEventItem[];
    pendingEvents: Array<{
      id: string;
      event: string;
      payload: Record<string, unknown>;
      triggerId: string;
      mode: UiEventMode;
      scope: UiEventScope;
      bindingKey?: string;
    }>;
    activeImmediate: {
      id: string;
      event: string;
      payload: Record<string, unknown>;
      triggerId: string;
      mode: "immediate";
      scope: UiEventScope;
      bindingKey?: string;
    } | null;
    mountedEvents: Array<{
      id: string;
      event: string;
      payload: Record<string, unknown>;
      triggerId: string;
      mode: "persistent";
      scope: UiEventScope;
      locationName?: string;
      title?: string;
      bindingKey?: string;
    }>;
    uiBusy: UiEventBusyState | null;
  } & PlayerVisibleContext {
    const truth = this.liveTruth();
    const parsedSys = parseSys(truth.sys.saveData());
    const visible = buildPlayerVisibleContext(truth, parsedSys);
    const playerCid = this.playerCidOrNull(truth);
    const onTurnItems =
      this.isPlayerRegularTurn(truth) && playerCid !== null
        ? this.pendingUiEventsFor(truth, playerCid)
        : [];
    const pendingUiEvents: UiEventItem[] = onTurnItems.map((item) => ({
      event: item.event,
      payload: item.payload,
      triggerId: item.triggerId,
      ...(item.targetCid !== undefined ? { targetCid: item.targetCid } : {}),
      pendingId: item.id,
      ...(item.bindingKey !== undefined ? { bindingKey: item.bindingKey } : {}),
    }));
    const pendingEvents = onTurnItems.map((item) => ({
      id: item.id,
      event: item.event,
      payload: item.payload,
      triggerId: item.triggerId,
      mode: (item.mode ?? "on_turn") as UiEventMode,
      scope: (item.scope ?? "actor") as UiEventScope,
      ...(item.bindingKey !== undefined ? { bindingKey: item.bindingKey } : {}),
    }));
    const cmd = this.deriveCommand(truth);
    const activeImmediateItem =
      cmd.type === "ui_event" && cmd.isPlayer
        ? truth.sys.pendingUiEvents.find((item) => item.id === cmd.pendingId && item.mode === "immediate")
        : undefined;
    const activeImmediate =
      activeImmediateItem !== undefined
        ? {
            id: activeImmediateItem.id,
            event: activeImmediateItem.event,
            payload: activeImmediateItem.payload,
            triggerId: activeImmediateItem.triggerId,
            mode: "immediate" as const,
            scope: (activeImmediateItem.scope ?? "actor") as UiEventScope,
            ...(activeImmediateItem.bindingKey !== undefined
              ? { bindingKey: activeImmediateItem.bindingKey }
              : {}),
          }
        : null;
    const mountedEvents =
      playerCid !== null
        ? truth.sys.pendingUiEvents
            .filter((item) => isPersistentUiEventVisibleTo(truth, item, playerCid))
            .map((item) => {
              const title = parsedSys.uiEventsRegistry[item.event]?.title;
              return {
                id: item.id,
                event: item.event,
                payload: item.payload,
                triggerId: item.triggerId,
                mode: "persistent" as const,
                scope: (item.scope ?? "actor") as UiEventScope,
                ...(item.locationName !== undefined ? { locationName: item.locationName } : {}),
                ...(title !== undefined ? { title } : {}),
                ...(item.bindingKey !== undefined ? { bindingKey: item.bindingKey } : {}),
              };
            })
        : [];
    return {
      runId: this.runId,
      revision: this.revision,
      worldSetId: this.worldSetId,
      ...visible,
      pendingUiEvents,
      pendingEvents,
      activeImmediate,
      mountedEvents,
      uiBusy: this.activeUiBusy,
    };
  }

  /**
   * 游玩侧坐标地图投影（默认拟真模式：按主控角色 scope 过滤区域、地点与角色位置；
   * 全知模式：系统全知 scope 全量可见）。每次调用现算、不缓存。
   */
  mapView(mode: "realistic" | "omniscient" = "realistic"): MapViewProjection {
    const truth = this.liveTruth();
    const parsedSys = parseSys(truth.sys.saveData());
    if (mode === "omniscient") {
      return projectMapView(
        truth,
        parsedSys,
        { tags: new Set([SYSTEM_OMNISCIENT_TAG]) },
        this.worldSetId,
        { omniscient: true },
      );
    }
    const states = truth.characters.all();
    const cids = Object.keys(states).sort((a, b) => a.localeCompare(b));
    const playerCid =
      cids.find((cid) => states[cid]?.isPlayer === true) ??
      (states["C0"] !== undefined ? "C0" : null);
    const scope =
      playerCid !== null
        ? actionReaderScope(truth, playerCid)
        : { tags: new Set<string>() };
    return projectMapView(truth, parsedSys, scope, this.worldSetId, {
      selfCid: playerCid,
      omniscient: false,
    });
  }

  /**
   * 路线预览（只读，不改动真相）：拟真模式严格使用出发组真实能力与 TAG 作用域，
   * 不泄露无 TAG 秘密道路；全知模式使用系统全知作用域。
   */
  previewMapRoute(req: MapRoutePreviewRequest): MapRoutePreviewResult {
    const mode = req.mode ?? "realistic";
    const truth = this.liveTruth();
    const parsedSys = parseSys(truth.sys.saveData());
    const registry = parsedSys.mapsRegistry;
    if (registry.maps.length === 0) {
      return { ok: false, reason: "当前世界未配置坐标地图" };
    }
    const allChars = truth.characters.all();
    const fromCid = req.fromCid ?? playerCidOf(truth);
    const leadState = allChars[fromCid];
    if (leadState === undefined) {
      return { ok: false, reason: `未找到出发角色: ${fromCid}` };
    }

    const roots = buildMapEvalRoots(truth);
    const clock = truth.world.clock;
    let fromMap = null;
    let fromPt = null;
    if (leadState.travel !== null) {
      const travelMap = registry.maps.find((m) => m.id === leadState.travel!.mapId) ?? null;
      if (travelMap !== null) {
        const sampled = sampleTravelAtClock(
          leadState.travel,
          clock,
          travelMap,
          roots,
          truth.characters.tree(fromCid) as Record<string, unknown>,
        );
        fromMap = travelMap;
        fromPt = { x: sampled.x, y: sampled.y };
      }
    }
    if (fromMap === null || fromPt === null) {
      const pos = resolveCharacterMapPosition(truth.characters.tree(fromCid), registry);
      fromMap = pos.map;
      if (pos.x !== null && pos.y !== null) {
        fromPt = { x: pos.x, y: pos.y };
      } else if (pos.map !== null) {
        fromPt = { x: pos.map.width * 0.5, y: pos.map.height * 0.5 };
      }
    }

    const map =
      req.mapId !== undefined
        ? (registry.maps.find((m) => m.id === req.mapId) ?? null)
        : (fromMap ?? registry.maps[0] ?? null);
    if (map === null) {
      return { ok: false, reason: `不存在目标地图 ID: ${req.mapId}` };
    }
    const from = fromPt ?? { x: map.width * 0.5, y: map.height * 0.5 };

    let targetLocation = undefined;
    let to = null;
    if (req.targetLocationId !== undefined) {
      targetLocation = map.locations.find((loc) => loc.id === req.targetLocationId);
      if (targetLocation === undefined) {
        return { ok: false, reason: `地图 "${map.name}" 中不存在目标地点 ID: ${req.targetLocationId}` };
      }
      to = { x: targetLocation.x, y: targetLocation.y };
    } else if (
      typeof req.targetX === "number" &&
      Number.isFinite(req.targetX) &&
      typeof req.targetY === "number" &&
      Number.isFinite(req.targetY)
    ) {
      to = { x: req.targetX, y: req.targetY };
    } else {
      return { ok: false, reason: "缺少目标地点 ID 或有效坐标 (targetX, targetY)" };
    }

    const groupCids =
      leadState.group !== 0
        ? Object.keys(allChars)
            .filter((cid) => allChars[cid]!.alive !== false && allChars[cid]!.group === leadState.group)
            .sort((a, b) => a.localeCompare(b))
        : [fromCid];
    const omniscientScope = {
      tags: new Set([SYSTEM_OMNISCIENT_TAG]),
    };
    const travelers = groupCids.map((cid) => {
      const ctx = buildTravelerContext(truth, parsedSys, cid);
      return mode === "omniscient" ? { ...ctx, readerScope: omniscientScope } : ctx;
    });

    const plan = planMapTravel({
      map,
      from,
      to,
      travelers,
      roots,
      ...(registry.travel !== undefined ? { config: registry.travel } : {}),
      ...(targetLocation !== undefined ? { destinationLocation: targetLocation } : {}),
    });
    if (!plan.ok) {
      return {
        ok: false,
        reason: plan.reason,
        ...(plan.blockedBy !== undefined ? { blockedBy: plan.blockedBy } : {}),
      };
    }
    return {
      ok: true,
      mapId: map.id,
      totalDistance: plan.totalDistance,
      distanceUnit: plan.distanceUnit,
      speedUnit: plan.speedUnit,
      rawPixelDistance: plan.rawPixelDistance,
      speed: plan.speed,
      travelMinutes: plan.travelMinutes,
      segments: plan.segments,
      usedRoadIds: plan.usedRoadIds,
    };
  }

  /**
   * 玩家角色的统一注入投影（无玩家角色 = null）。
   * 每次调用现算、不缓存；待答邀请与 pipelineInfo 同一派生口径。
   */
  humanActorView(): ActorInjectionProjection | null {
    const truth = this.liveTruth();
    const cmd = this.deriveCommand(truth);
    return buildPlayerActorProjection(
      truth,
      parseSys(truth.sys.saveData()),
      cmd.type === "player" ? (cmd.invitation ?? null) : null,
    );
  }

  getState(): DeepReadonly<{
    world: Record<string, unknown>;
    characters: Readonly<Record<string, CharacterTree>>;
  }> {
    return { world: this.world.world, characters: this.characters.trees() };
  }

  getEvents(): DeepReadonly<Event[]> {
    return this.events.readAll();
  }

  getArchive(): DeepReadonly<ArchiveEntry[]> {
    return this.archive.readAll();
  }

  getPipelineCurrent(): DeepReadonly<PipelineCurrent> | null {
    return this.sys.pipeline.current;
  }

  /** 流水线状态（WS 广播：输入权限/继续按钮/暂停态/当前步 kind）。
   * phase 不落盘（v7）：协议字段名不变，值由 phaseOf(deriveCommand(...)) 现算（收窄为派生枚举）。
   * pending_incident：突发命中评估挂起中——派生是盲的（投骰不进派生层），
   * await_player 可能是假相位，前端据此屏蔽输入并引导「继续」结算。
   * pendingInvitation：仅派生命令是玩家且带邀请时下发（wake 无 mode；preWakeTimer 不下发），
   * 前端据此给玩家显示「接受/拒绝」。 */
  get pipelineInfo(): {
    seq: number;
    phase: DerivedPhase;
    interrupted: boolean;
    kind: string | null;
    playerAlive: boolean;
    pending_incident: boolean;
    pendingInvitation: {
      kind: "contact" | "wake";
      inviter: string;
      tool: string;
      target: string;
      mode?: "private" | "public";
    } | null;
  } {
    const truth = this.liveTruth();
    const p: Pipeline = this.sys.pipeline;
    const cmd = this.deriveCommand(truth);
    const invitation = cmd.type === "player" ? cmd.invitation : undefined;
    return {
      seq: p.seq,
      phase: phaseOf(cmd),
      interrupted: p.current?.interrupted === true,
      kind: p.current?.kind ?? null,
      playerAlive: this.isPlayerAlive(truth),
      pending_incident: this.pendingIncidentEval !== null,
      pendingInvitation:
        invitation === undefined ? null : pendingInvitationViewOf(invitation, invitation.target),
    };
  }

  getStats(): CacheStat[] {
    return readCacheStats(this.runId);
  }

  /**
   * 动作面板的只读视图（玩家作用域）：
   * - actions = 玩家可见目录（公共按玩家 TAG/condition 过滤 ∪ 自己的私有条目，私有恒可见）
   *   的完整定义，按目录顺序；面板按 name 显示、发 marker 时用 name。
   */
  actionsView(): {
    actions: ActionDefinition[];
  } {
    const truth = this.liveTruth();
    const parsed = parseSys(truth.sys.saveData());
    const player = this.playerCid(truth);
    return { actions: [...readActionScope(truth, player, parsed).raw] };
  }

  // -------------------------------------------------------------------------
  // 状态栏直接编辑（不经过裁决；world/characters 变量差异净额并入当前步 StepChanges.effects，
  // 回溯随该步一并还原；events 域不走变更记录——回溯本来按 seq 截断事件）
  // -------------------------------------------------------------------------

  /** LLM 在途标记（SessionCoordinator 在串行任务首尾维护；含步间循环在途）。 */
  private llmBusy = false;

  /** 标记 LLM 在途/空闲（由 SessionCoordinator 的串行队列包装调用；直接编辑空闲闸的判据）。 */
  setBusy(busy: boolean): void {
    this.llmBusy = busy;
  }

  /** LLM 是否在途（含步间循环；直接编辑在途即拒）。 */
  get isBusy(): boolean {
    return this.llmBusy;
  }

  /**
   * 直接编辑真相层（状态栏编辑）：整体替换 world 变量树 / characters 全表 / events 全表 /
   * prompts 单份模板 / placeholders 占位符目录 / sys 结构三件套
   * （payload.sys = {varsTemplate?, varsTags?}，结构编辑档内通道）。
   * 动作定义住在 world 变量树（world.actions），经 world 域整体替换即随变量树落账。
   * 纪律：不经过 GM 裁决。变量域（world/characters/sys）的编辑差异经 diffStateTrees
   * 净额并入当前步 StepChanges.effects 段（手动编辑不是独立变更，而是该步窗口内的又一次改写：
   * 同路径改写末条 after，新路径尾部追加），回溯随该步一并还原——语义见前端警告；
   * events 域维持 replaceAll、不进变更记录（回溯本来按 seq 截断事件，两域口径不同）；
   * prompts 域同样不进变更记录（模板不是变量路径，回溯不反向）；
   * placeholders 域同口径。
   * 闸与原子性：LLM 在途拒绝；**draft 机制**——任一域校验失败 draft 直接丢弃，
   * live 内存/CURRENT/磁盘 Generation 三不变（连内存都不动）。
   * 角色集合必须与当前一致（只改内容，不增删角色——cast 由 builder 逐调用现建，无需同步）；
   * 身份字段直编拒绝：cid（与角色表键不一致会断引用）与 isPlayer（玩家身份建档期确定）。
   * 替换后对 draft 做双根全量从动级联（world 根 + 全部角色根：求值作用域 = 投影树 +
   * 只读 time；被直编的从动值与 has_tag 池回归计算值，不靠存档安全网兜底），级联结果随
   * diff 净额并入本次直编 changes。
   * 提交前对 draft 重派生编组（rederiveGroups：直编对齐 timer 后立即并组，组未变则零变更），
   * 派生变更与直编差异并入同一次 commit（回溯随该步一并还原）。直编 level/bonus 不发点
   * （事件式发点只走机制写通道）。
   * commit 成功后重建派生态：邀请投影全量重建 + prepareNextCommand 刷新；
   * phase 不落盘（pipelineInfo 现算，直编改调度变量后下一次查询即反映）。
   */
  applyDirectEdit(payload: {
    world?: unknown;
    characters?: unknown;
    events?: unknown;
    prompts?: unknown;
    placeholders?: unknown;
    sys?: { varsTemplate?: unknown; varsTags?: unknown };
  }): void {
    if (this.llmBusy) throw new Error("LLM 运行中：请等待当前生成结束后再直接编辑");
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new Error("直接编辑载荷必须是对象");
    }

    // 角色集合一致性预检（直接编辑不增删角色）
    if (payload.characters !== undefined) {
      if (typeof payload.characters !== "object" || payload.characters === null || Array.isArray(payload.characters)) {
        throw new Error("characters 必须是 {cid: 角色状态} 对象");
      }
      const currentKeys = this.characters.cids().sort();
      const nextKeys = Object.keys(payload.characters as Record<string, unknown>).sort();
      if (JSON.stringify(currentKeys) !== JSON.stringify(nextKeys)) {
        throw new Error("角色集合必须与当前一致（直接编辑只改内容，不增删角色）");
      }
    }

    // draft 上整体替换（各 store 先校验后落地；任一失败 draft 丢弃，live 零变化）
    const draft = cloneTruth(this.liveTruth());
    // sys 域：结构编辑档内通道（payload.sys = {varsTemplate?, varsTags?} 部分键）——
    // 先并入 draft sys 根再严格解析；解析产物（新模板/注册表）是两份 normalize 的统一基准
    if (payload.sys !== undefined) {
      if (typeof payload.sys !== "object" || payload.sys === null || Array.isArray(payload.sys)) {
        throw new Error("sys 必须是对象（{varsTemplate?, varsTags?}）");
      }
      draft.sys.replaceStructs(
        payload.sys as { varsTemplate?: unknown; varsTags?: unknown },
      );
    }
    const parsedSys = parseSys(draft.sys.saveData());
    // TAG 名称校验上下文（与 GM deltas 同口径：现存角色 CID 集防手误；
    // 角色集合一致性预检保证载荷不增删角色）
    const editDeps = varWriteDepsOf(parsedSys, new Set(this.characters.cids()));
    if (payload.world !== undefined) {
      const parsedWorld = z.record(z.string(), z.unknown()).parse(payload.world);
      // world 变量树按（新）模板 normalize（外壳 tags 同口径名称校验；world.time.clock 必备由 replaceWorld 校验）
      const normalized = normalizeInstance(parsedWorld, parsedSys.template.world, "world", editDeps) as Record<string, unknown>;
      validateRequiredNodes("world", parsedSys.template.world, normalized);
      // world.time.clock = 仅程序：直编（admin）拒绝写入；time 下的作者分叉
      // （如 time.season）与 world.calendars 不属于时钟末端，允许直编
      for (const [path, policy] of Object.entries(WORLD_FIELD_POLICY)) {
        if (policy.write !== "program" || !path.startsWith("time.")) continue;
        if (canonicalJson(getByPath(this.world.world, path)) !== canonicalJson(getByPath(normalized, path))) {
          throw new Error(`仅程序字段（world.${path}）直接编辑拒绝写入（时钟只由调度推进）`);
        }
      }
      draft.world.replaceWorld(normalized);
    }
    if (payload.characters !== undefined) {
      // 直编输入 = 单树（末端外壳 {value, tags}；无 typed 顶层、无作者变量层、无系统 TAG 侧车键）：
      // 按（新）模板 normalize + 必须有 + 框架语义收口；身份/仅程序闸按树末端值比对。
      const parsed = z.record(z.string(), z.unknown()).parse(payload.characters);
      const currentTrees = this.characters.trees();
      const normalized: Record<string, CharacterTree> = {};
      for (const [cid, raw] of Object.entries(parsed)) {
        const previousTree = currentTrees[cid];
        if (previousTree === undefined) {
          throw new Error(`角色集合必须与当前一致（直接编辑只改内容，不增删角色）`);
        }
        const at = `characters.${cid}`;
        const tree = normalizeInstance(
          raw,
          parsedSys.template.character,
          at,
          editDeps,
          true,
          parsedSys.template.character,
        ) as CharacterTree;
        // 必须有节点（框架字段 + 作者声明）存在性：直编可补齐、不得删除
        const tier = unitTierOfTree(tree as Record<string, unknown>);
        validateRequiredNodes(at, parsedSys.template.character, tree, { tier });
        validateFrameworkTree(tree as Record<string, unknown>, { tier });
        // 身份字段直编拒绝（按树末端值）：cid 与角色表键不一致会断事件/引用；isPlayer 是角色身份
        //（建档期确定，C0 唯一为 true），改了会破坏玩家/邀请投影
        if (terminalValueOf(tree, "cid") !== cid) {
          throw new Error(`直接编辑不可修改角色 "${cid}" 的 cid（身份标识：与角色表键不一致会断引用）`);
        }
        if (terminalValueOf(tree, "isPlayer") !== terminalValueOf(previousTree as Record<string, unknown>, "isPlayer")) {
          throw new Error(`直接编辑不可修改角色 "${cid}" 的 isPlayer（角色身份：玩家身份在建档期确定）`);
        }
        // 仅程序字段：直编拒绝（值不变才放行；tags 等外壳其余字段由 normalize + 级联管）
        for (const [path, policy] of Object.entries(CHARACTER_FIELD_POLICY)) {
          if (policy.write !== "program") continue;
          const beforeValue = terminalValueOf(previousTree as Record<string, unknown>, path);
          const afterValue = terminalValueOf(tree as Record<string, unknown>, path);
          if (canonicalJson(beforeValue) !== canonicalJson(afterValue)) {
            throw new Error(`仅程序字段（characters.${cid}.${path}）直接编辑拒绝写入`);
          }
        }
        normalized[cid] = tree;
      }
      draft.characters.restoreSnapshot(normalized);
    }
    if (payload.events !== undefined) draft.events.replaceAll(payload.events);
    // prompts 域：整体替换某一份模板（结构与 id 校验在 store 内；占位符合法性由调用方路由层校验），
    // 不进变更记录（与 events 域同口径——模板不是变量路径，回溯不反向）
    if (payload.prompts !== undefined) draft.promptsStore.replaceTemplate(payload.prompts);
    // placeholders 域：整体替换占位符目录（形状 + 分支规范化在 store 内；语义机检由调用方路由层
    // 按模式供给上下文），同样不进变更记录
    if (payload.placeholders !== undefined) draft.promptsStore.replacePlaceholders(payload.placeholders);
    // 替换后两域全量从动级联（world 根 + 全角色；被直编的从动值回归计算值，
    // 级联结果随下方 diff 净额并入当前步 changes）
    cascadeAllRoots(draft, editDeps);

    // 变量域差异（live vs draft）并入当前步 effects 段（以替换后的落盘状态为 newTree——
    // 被 schema 剥离的键不产生幻觉差异；world.time.clock 必备由 replaceWorld 校验）
    const editChanges: VarChange[] = [];
    if (payload.world !== undefined) {
      editChanges.push(...diffStateTrees(this.world.world, draft.world.world, "world"));
    }
    if (payload.sys !== undefined) {
      // sys 结构三件套差异（pipeline/计数键两视图一致，diff 天然为空；schema_version 恒定）
      editChanges.push(...diffStateTrees(this.sys.saveData(), draft.sys.saveData(), "sys"));
    }
    if (payload.characters !== undefined) {
      editChanges.push(...diffStateTrees(this.characters.trees(), draft.characters.trees(), "characters"));
    }
    // 绑定级联使直编后的死亡清理/重派生按最新模板更新派生末端（如清频道后同步重算 has_tag）
    bindCascade({ world: draft.world, characters: draft.characters }, editDeps);
    editChanges.push(...reconcileDeadCharacters(draft));
    // 直编只改变量不跑组派生：提交前对 draft 重派生编组（与 GM 步/开局同一通道，
    // 保稳幂等——组未变则零变更零补投），直编对齐 timer 后立即并组；派生变更并入同一次 commit
    editChanges.push(...rederiveGroups(draft, this.rollDice));
    // 直编直接改变量后的提交点：求值通用触发器（边沿副作用与前端事件并入同一次提交）
    const triggered = evaluateTriggers(draft, { rollDice: this.rollDice });
    editChanges.push(...triggered.changes);
    this.recordUiEvents(triggered.uiEvents);
    this.mergeDirectEditChanges(draft, editChanges);
    this.commitTruth(draft, "admin_edit", editChanges);

    // commit 成功后才推进水位（cast 现建、activation 无状态，无其他重建动作）
    this.eventSeq = scanEventWatermark(this.events.readAll());
    // 直编可改动命中评估自变量（地点 level/角色 level/timer）：变量消费重算纪律——
    // 按当前步重挂命中评估，续跑/玩家输入前基于新变量重投
    this.armPendingIncidentEval();
    // commit 后立即经统一入口刷新派生态（直编改 initiative/timer 后旧 await_player 不得放行）
    this.prepareNextCommand();
  }

  /**
   * 界面事件受控零副作用预览生成入口（POST /api/session/ui-event/generate 及 NPC call_generator）：
   * 仅在克隆草稿上应用可选 previewVars 并调用 skill.generateInstances + validateGeneratedInstances，
   * 不修改 live truth、不递增 revision；严格校验生成器白名单与 maxCalls/npcMaxCalls 配额。
   */
  async previewUiEventGenerate(
    request: UiEventGenerateRequest,
    signal?: AbortSignal,
    options?: { forNpcCid?: string; skipBusyCheck?: boolean },
  ): Promise<{
    event: string;
    generator: string;
    items: Array<{ instance: Record<string, unknown>; action?: ActionDefinition; key?: string }>;
    remainingCalls: number;
  }> {
    this.assertAlive();
    if (options?.skipBusyCheck !== true && this.llmBusy) {
      throw new Error("LLM 运行中：请等待当前生成结束后再调用界面事件生成器");
    }
    const truth = this.liveTruth();
    const parsedSys = parseSys(truth.sys.saveData());
    const entry = parsedSys.uiEventsRegistry[request.event];
    if (entry === undefined) {
      throw new Error(`界面事件 "${request.event}" 未在当前会话注册`);
    }
    const gen = entry.generators?.[request.generator];
    if (gen === undefined) {
      const available =
        entry.generators !== undefined ? Object.keys(entry.generators).join("、") || "（无）" : "（无）";
      throw new Error(
        `界面事件 "${request.event}" 未配置生成器 "${request.generator}"（可用：${available}）`,
      );
    }
    const actorCid = options?.forNpcCid ?? this.playerCidOrNull(truth);
    if (actorCid === null) {
      throw new Error("当前会话缺少目标角色，无法执行界面事件预览生成");
    }
    if (truth.characters.all()[actorCid] === undefined) {
      throw new Error(`目标角色 "${actorCid}" 不存在`);
    }

    const pendingItem =
      request.pendingId !== undefined
        ? truth.sys.pendingUiEvents.find(
            (item) => item.id === request.pendingId && item.event === request.event,
          )
        : truth.sys.pendingUiEvents.find(
            (item) =>
              item.event === request.event &&
              (item.targetCid === actorCid || isPersistentUiEventVisibleTo(truth, item, actorCid)),
          );
    if (request.pendingId !== undefined) {
      if (pendingItem === undefined) {
        throw new Error(`待处理的界面事件不存在或已处理（pendingId: ${request.pendingId}）`);
      }
      const allowed =
        pendingItem.mode === "persistent"
          ? isPersistentUiEventVisibleTo(truth, pendingItem, actorCid)
          : pendingItem.targetCid === actorCid;
      if (!allowed) {
        throw new Error(`角色 "${actorCid}" 无权访问待处理界面事件 "${request.pendingId}"`);
      }
    }

    const maxCalls =
      options?.forNpcCid !== undefined
        ? (gen.npcMaxCalls ?? Math.min(gen.maxCalls ?? 5, 3))
        : (gen.maxCalls ?? 5);
    const usedCalls = this.effectiveGenerateCallCount(pendingItem, gen.id);
    if (usedCalls >= maxCalls) {
      throw new Error(`生成器 "${gen.id}" 调用次数已达上限（${maxCalls}）`);
    }
    const maxCount = gen.maxCount ?? 10;
    const count = request.count ?? gen.defaultCount ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > maxCount) {
      throw new Error(`生成器 "${gen.id}" 请求数量 ${count} 越界（允许 1..${maxCount}）`);
    }

    const dryDraft = cloneTruth(truth);
    const editDeps = varWriteDepsOf(parsedSys, new Set(dryDraft.characters.cids()));
    if (request.previewVars !== undefined && Object.keys(request.previewVars).length > 0) {
      applyControlledUiEventVarPatch(dryDraft, actorCid, request.previewVars, {
        parsedSys,
        editDeps,
        actorPrefix: options?.forNpcCid !== undefined ? "self" : "both",
        ...(options?.forNpcCid !== undefined && entry.npc?.allowedPaths !== undefined
          ? { allowedPaths: entry.npc.allowedPaths }
          : {}),
      });
    }

    let targetPath = gen.targetPath.replaceAll("{cid}", actorCid);
    if (targetPath.startsWith("self.")) {
      targetPath = `characters.${actorCid}.${targetPath.slice("self.".length)}`;
    } else if (targetPath.startsWith("player.")) {
      targetPath = `characters.${actorCid}.${targetPath.slice("player.".length)}`;
    }

    const op: GenerateOpRequest = {
      type_name: gen.typeName,
      target_path: targetPath,
      spec: request.spec ?? gen.specHint ?? `为界面事件 ${request.event} 生成 ${gen.typeName}`,
      mode: gen.mode ?? "append",
      count,
      with_action: gen.withAction === true,
      ...(gen.allowedNestedTypes !== undefined ? { allowed_nested_types: gen.allowedNestedTypes } : {}),
      ...(gen.needsGmOnComplete !== undefined ? { needs_gm_on_complete: gen.needsGmOnComplete } : {}),
    };

    const resolved = resolveGenerateTarget(dryDraft, op, parsedSys);
    const existingNames = [...new Set([...resolved.existingNames, ...(request.excludeNames ?? [])])];
    const schemaSummary = summarizeTypeSchema(op.type_name, parsedSys.template, op.allowed_nested_types);
    const host =
      resolved.ownerCid !== undefined
        ? this.contexts.for(
            { kind: "character", cid: resolved.ownerCid },
            { truth: dryDraft, proseWindowTurns: this.proseWindowTurns },
          )
        : this.contexts.for({ kind: "gm" }, { truth: dryDraft, proseWindowTurns: this.proseWindowTurns });
    const seq = Math.max(1, dryDraft.sys.pipeline.seq);

    const ownController = signal === undefined ? new AbortController() : null;
    const prevController = this.activationController;
    if (ownController !== null) this.activationController = ownController;
    const effectiveSignal = signal ?? ownController!.signal;
    try {
      const { pkg: validated } = await this.skill.generateInstances(
        host,
        {
          typeName: op.type_name,
          targetPath: resolved.targetPath,
          mode: resolved.mode,
          count: resolved.expectedCount,
          spec: op.spec,
          schemaSummary,
          ...(op.allowed_nested_types !== undefined ? { allowedNestedTypes: op.allowed_nested_types } : {}),
          withAction: op.with_action === true,
          ...(op.needs_gm_on_complete !== undefined ? { needsGmOnComplete: op.needs_gm_on_complete } : {}),
          existingNames,
          validate: (candidate) => validateGeneratedInstances(dryDraft, op, candidate, parsedSys),
        },
        seq,
        effectiveSignal,
        this.display,
      );
      const nextUsed = usedCalls + 1;
      if (pendingItem !== undefined) {
        const currentMap = this.previewGenerateCalls.get(pendingItem.id) ?? {};
        this.previewGenerateCalls.set(pendingItem.id, { ...currentMap, [gen.id]: nextUsed });
      }
      return {
        event: request.event,
        generator: gen.id,
        items: previewGeneratedItems(validated),
        remainingCalls: Math.max(0, maxCalls - nextUsed),
      };
    } finally {
      if (ownController !== null) this.activationController = prevController;
    }
  }

  /**
   * 界面事件受控变量写入 / 放弃入口：
   * 在 draft 上校验并合入 player.* / self.* / world.* 补丁（保留已有末端 tags 外壳），或仅放弃待处理事件；
   * 支持 done: false 保留挂载继续操作、persistent 共享作用域匹配与 summary 事件日志记录；
   * 走与直编相同的 normalize / required / program 复核 / 级联 / 死活与组重派生 / 触发器 / commit 收尾。
   */
  submitUiEventVars(
    event: string,
    vars?: Record<string, unknown>,
    options?: {
      dismiss?: boolean;
      pendingId?: string;
      done?: boolean;
      summary?: string;
      actorCid?: string;
      actorPrefix?: "player" | "self" | "both";
      allowedPaths?: readonly string[];
      skipBusyCheck?: boolean;
    },
  ): { event: string; changedPaths: string[]; dismissed: boolean; done: boolean } {
    this.assertAlive();
    if (options?.skipBusyCheck !== true && this.llmBusy) {
      throw new Error("LLM 运行中：请等待当前生成结束后再提交界面事件");
    }
    const trimmedEvent = typeof event === "string" ? event.trim() : "";
    if (trimmedEvent === "") {
      throw new Error("界面事件名不能为空");
    }
    const dismiss = options?.dismiss === true;
    const done = dismiss ? true : (options?.done ?? true);
    const hasVars = vars !== undefined;
    if (dismiss === hasVars) {
      throw new Error("必须且只能提供 vars（提交）或 dismiss: true（放弃）之一");
    }
    if (!dismiss) {
      if (
        typeof vars !== "object" ||
        vars === null ||
        Array.isArray(vars) ||
        Object.keys(vars).length === 0
      ) {
        throw new Error("界面事件 vars 必须是非空对象");
      }
    }
    const pendingId =
      options?.pendingId !== undefined ? options.pendingId.trim() : undefined;
    if (options?.pendingId !== undefined && (pendingId === undefined || pendingId === "")) {
      throw new Error("界面事件 pendingId 不能为空");
    }
    const actorCid = options?.actorCid ?? this.playerCidOrNull(this.liveTruth());
    if (actorCid === null) {
      throw new Error("当前会话缺少玩家角色，无法提交界面事件变量");
    }

    const draft = cloneTruth(this.liveTruth());
    const parsedSys = parseSys(draft.sys.saveData());
    const editDeps = varWriteDepsOf(parsedSys, new Set(this.characters.cids()));
    const pendingList = draft.sys.pendingUiEvents;
    const matchesActor = (item: PendingUiEvent): boolean =>
      item.targetCid === actorCid || isPersistentUiEventVisibleTo(draft, item, actorCid);
    let matchIndex = -1;
    if (pendingId !== undefined) {
      matchIndex = pendingList.findIndex(
        (item) => matchesActor(item) && item.id === pendingId && item.event === trimmedEvent,
      );
      if (matchIndex === -1) {
        throw new Error(`待处理的界面事件不存在或已处理（pendingId: ${pendingId}）`);
      }
    } else {
      matchIndex = pendingList.findIndex(
        (item) => matchesActor(item) && item.event === trimmedEvent,
      );
      if (dismiss && matchIndex === -1) {
        throw new Error("未找到可放弃的待处理界面事件");
      }
    }

    const editChanges: VarChange[] = [];
    let changedPaths: string[] = [];
    if (!dismiss) {
      const patched = applyControlledUiEventVarPatch(draft, actorCid, vars as Record<string, unknown>, {
        parsedSys,
        editDeps,
        actorPrefix: options?.actorPrefix ?? "both",
        ...(options?.allowedPaths !== undefined ? { allowedPaths: options.allowedPaths } : {}),
      });
      editChanges.push(...patched.changes);
      changedPaths = patched.changedPaths;
    }
    let clearedPendingId: string | undefined;
    if (matchIndex >= 0) {
      const matchedItem = pendingList[matchIndex]!;
      if (dismiss || done) {
        const remaining = pendingList
          .filter((_, index) => index !== matchIndex)
          .map((item) => ({ ...item }));
        editChanges.push(draft.sys.writeRaw("pending_ui_events", remaining));
        clearedPendingId = matchedItem.id;
      } else {
        const inMemoryCalls = this.previewGenerateCalls.get(matchedItem.id);
        if (inMemoryCalls !== undefined) {
          const mergedCalls: Record<string, number> = { ...(matchedItem.generateCalls ?? {}) };
          for (const [genId, count] of Object.entries(inMemoryCalls)) {
            mergedCalls[genId] = Math.max(mergedCalls[genId] ?? 0, count);
          }
          const updated = pendingList.map((item, index) =>
            index === matchIndex ? { ...item, generateCalls: mergedCalls } : { ...item },
          );
          editChanges.push(draft.sys.writeRaw("pending_ui_events", updated));
        }
      }
    }

    let nextEventSeq = this.eventSeq;
    if (options?.summary !== undefined && options.summary.trim() !== "") {
      nextEventSeq = this.appendUiEventSummaries(draft, actorCid, trimmedEvent, [options.summary]);
    }

    bindCascade({ world: draft.world, characters: draft.characters }, editDeps);
    editChanges.push(...reconcileDeadCharacters(draft));
    editChanges.push(...rederiveGroups(draft, this.rollDice));
    const triggered = evaluateTriggers(draft, { rollDice: this.rollDice });
    editChanges.push(...triggered.changes);
    this.recordUiEvents(triggered.uiEvents);
    this.mergeDirectEditChanges(draft, editChanges);
    this.commitTruth(draft, "admin_edit", editChanges);
    if (clearedPendingId !== undefined) this.previewGenerateCalls.delete(clearedPendingId);
    this.eventSeq = nextEventSeq;
    // 不调用 armPendingIncidentEval：游玩期界面事件提交/放弃发生在玩家活动轮次内，不应误复活上一轮已评估完的突发事件
    this.prepareNextCommand();
    return { event: trimmedEvent, changedPaths, dismissed: dismiss, done };
  }

  /**
   * 直编差异净额并入 pipeline.current.changes.effects 段：
   * - 同路径已有记录 → 改写**最后一条**的 after（及 after_exists），不新增条目——
   *   链条净效果 = first.before → 新值（如 0→100 被直编改写为 0→50），
   *   倒序反转后回到 first.before，语义正确；
   * - 无记录 → 末尾追加；
   * - current === null（首步之前）→ 不并入：编辑即初始基线（回溯本来就越不过 seq 1）。
   * 分段安全：只做末条 after 改写与尾部追加，绝不删除/重排已有条目——setup 段不受影响；
   * 追加项落在 effects 尾部，后续 editResult 反转该步 effects 段会连带反掉这些追加项，可接受。
   */
  private mergeDirectEditChanges(truth: TruthStores, changes: VarChange[]): void {
    if (changes.length === 0) return;
    const current = truth.sys.pipeline.current;
    if (current === null) return;
    const merged = [...(current.changes?.effects ?? [])];
    for (const change of changes) {
      let lastIdx = -1;
      for (let i = merged.length - 1; i >= 0; i--) {
        if (merged[i]!.path === change.path) lastIdx = i;
        if (lastIdx >= 0) break;
      }
      if (lastIdx >= 0) {
        const next: VarChange = { ...merged[lastIdx]!, after: change.after };
        if (change.after_exists === false) next.after_exists = false;
        else delete next.after_exists;
        merged[lastIdx] = next;
      } else {
        merged.push(change);
      }
    }
    truth.sys.setPipeline({
      current: { ...current, changes: { setup: [...(current.changes?.setup ?? [])], effects: merged } },
    });
  }
}

/**
 * 角色树内相对路径的末端值（非末端/缺路径 = undefined；程序字段比对用）。
 */
function terminalValueOf(tree: Record<string, unknown>, rel: string): unknown {
  let node: unknown = tree;
  for (const segment of rel.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === "object" && node !== null && "value" in node
    ? (node as { value: unknown }).value
    : node;
}

/**
 * 结构化值的键序无关序列化（直编 program 字段比较：仅内容变化触发拒绝，键序重排不算写）。
 * 变量树是 JSON 数据，只含 JSON 值。
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
