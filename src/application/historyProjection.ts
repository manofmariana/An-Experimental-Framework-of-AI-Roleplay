/**
 * 历史回显与正文素材投影（纯展示函数群，零 IO，可单测）。
 * 数据源 = archive.json + world.json 流水线 current（进行中的最后一步），由调用方传入。
 */
import type { RollRecord } from "../shared/dice.js";
import type { ArchiveEntry } from "../truth/archive.js";
import type { DeepReadonly } from "../truth/snapshot.js";
import type { PipelineCurrent } from "../truth/sysStore.js";
import type { AdjudicationPackage, DecisionPackage, Event } from "../types.js";
import type { ActionSummary } from "./actionEffects.js";
import type { UpgradeSummary } from "./upgradeEffects.js";

// ---------------------------------------------------------------------------
// 历史回显（载入存档后广播给前端；纯函数，可单测）
// ---------------------------------------------------------------------------

/** 一轮的一张角色卡（一轮可有多张，NPC 独立轮没有玩家步）。 */
export interface HistoryCharacterCard {
  cid: string;
  /** 该角色步的 seq（卡片级回滚/重 roll/llm-recent 查询用） */
  seq: number;
  /** interrupted 步尚无合法决策包，仅保留 raw 供安全展示与编辑。 */
  decision?: DecisionPackage;
  /** 该步结算的动作摘要（决策包 action 标记；无动作省略）——入卡显示，不另立动作卡。 */
  action?: ActionSummary;
  /** 该步的升级摘要（加点耗费 + 选中技能；无升级标记省略）——入卡显示。 */
  upgrade?: UpgradeSummary;
  interrupted?: boolean;
  /** 原始返回（历史卡"原始返回"视图数据源） */
  raw?: string;
  /** 本步只读掷骰记录（无投掷时省略） */
  rolls?: RollRecord[];
}

/** 一轮内命中的突发事件（incident 步产出；raw 供历史卡原始返回/编辑入口）。 */
export interface HistoryIncident {
  seq: number;
  text: string;
  location: string;
  malignant: boolean;
  severity: number;
  /** 是否为旅途平和唤醒事件 */
  peaceful?: boolean;
  /** 原始返回（历史卡"原始返回"视图与编辑种子数据源） */
  raw?: string;
  /** 本步只读掷骰记录（无投掷时省略） */
  rolls?: RollRecord[];
}

export interface HistoryOpening {
  id: string;
  title: string;
  summary?: string;
  prose: string;
}

export interface HistoryTurn {
  /** 本轮首步 seq */
  turn: number;
  /** 开场白（独立 seq=0 turn，不与第 1 轮玩家/NPC 步合并） */
  opening?: HistoryOpening;
  /** 本轮玩家输入（NPC 独立轮无此字段） */
  playerInput?: string;
  /** 玩家步结算的动作摘要（决策包 action 标记；玩家卡显示，无动作省略） */
  playerAction?: ActionSummary;
  /** 玩家步的升级摘要（加点耗费 + 选中技能；无升级省略） */
  playerUpgrade?: UpgradeSummary;
  /** 本轮各角色卡（按行动序） */
  characters: HistoryCharacterCard[];
  /** 各步 seq（卡片级回滚/重 roll 用） */
  seqs: { player?: number; gm?: number; prose?: number };
  /** gm/prose 步原始返回 */
  raws?: { gm?: string; prose?: string };
  adjudication?: AdjudicationPackage;
  /** 经 travels 覆盖 timer 后的实际分钟偏移 */
  effectiveDurations?: { cid: string; minutes: number }[];
  prose?: string;
  /** 本轮突发事件（incident 步，一轮可多条） */
  incidents?: HistoryIncident[];
  /** 玩家步只读掷骰记录（无投掷时省略） */
  playerRolls?: RollRecord[];
  /** GM 步只读掷骰记录（无投掷时省略） */
  gmRolls?: RollRecord[];
}

export interface HistorySimpleEvent {
  kind: string;
  payload: string;
}

export type HistoryPayload =
  | { mode: "full"; turns: HistoryTurn[] }
  | { mode: "simple"; events: HistorySimpleEvent[] };

/** 步骤条目的最小形状（archive 条目与流水线 current 共用；gameSession 各切片也用）。 */
export interface StepLike {
  seq: number;
  kind: string;
  result?: unknown;
}

/**
 * 组装历史（存档 v2）：archive.json + world.json 流水线 current（进行中的最后一步）。
 * 按"轮"分组：一轮 = 若干 player/character 步 + 一个 gm 步（+ 可选 prose 步），
 * 可无 player 步（NPC 独立轮）；gm 步闭合一轮；一轮内多个玩家步（无判定轮跨周期）
 * 各自成组——玩家卡按 seq 归位，不被同组后者覆盖。无归档（空档）→ 从事件集构建简化历史。
 * incident（突发，调度透明步）总发生在某轮 gm/prose 之后：归属同 actor 步规则
 * （前一轮 gm 已闭合 → 开启新一轮）；interrupted 突发步无 incident 产出，跳过不渲染。
 * 动作不是独立步骤：玩家/角色步 result.action 的摘要挂到对应卡片（playerAction / card.action），
 * 不另立动作卡。
 */
function nonEmptyRolls(raw: unknown): RollRecord[] | undefined {
  return Array.isArray(raw) && raw.length > 0 ? (raw as RollRecord[]) : undefined;
}

export function buildHistory(
  events: readonly DeepReadonly<Event>[],
  archive: readonly DeepReadonly<ArchiveEntry>[],
  current: DeepReadonly<PipelineCurrent> | null,
): HistoryPayload {
  const steps: StepLike[] = [...archive, ...(current !== null ? [current] : [])];
  if (steps.length === 0) {
    return {
      mode: "simple",
      events: events.map((e) => ({ kind: e.kind.value, payload: e.content.value })),
    };
  }
  const turns: HistoryTurn[] = [];
  const openTurn = (seq: number): HistoryTurn => {
    const t: HistoryTurn = { turn: seq, characters: [], seqs: {} };
    turns.push(t);
    return t;
  };
  let cur: HistoryTurn | null = null;
  for (const step of steps) {
    if (step.kind === "opening") {
      const opening = step.result as HistoryOpening;
      const t = openTurn(step.seq);
      t.opening = {
        id: opening.id,
        title: opening.title,
        ...(opening.summary !== undefined ? { summary: opening.summary } : {}),
        prose: opening.prose,
      };
      t.prose = opening.prose;
      cur = null; // 后续正式业务步必须开启第 1 轮，不得并入 opening turn
    } else if (step.kind === "player") {
      // gm 步闭合一轮：其后的 actor 步开启新一轮；
      // 一轮内多个玩家步（无判定轮跨周期）各自成组——玩家输入不被覆盖吞并
      if (cur === null || cur.seqs.gm !== undefined || cur.playerInput !== undefined) cur = openTurn(step.seq);
      const t: HistoryTurn = cur;
      t.seqs.player = step.seq;
      const playerResult = step.result as { input: string; action?: ActionSummary; upgrade?: UpgradeSummary; rolls?: unknown };
      t.playerInput = playerResult.input;
      if (playerResult.action !== undefined) t.playerAction = playerResult.action;
      if (playerResult.upgrade !== undefined) t.playerUpgrade = playerResult.upgrade;
      const playerRolls = nonEmptyRolls(playerResult.rolls);
      if (playerRolls !== undefined) t.playerRolls = playerRolls;
    } else if (step.kind.startsWith("character:")) {
      if (cur === null || cur.seqs.gm !== undefined) cur = openTurn(step.seq);
      const t: HistoryTurn = cur;
      const result = step.result as { raw?: string; decision?: DecisionPackage; action?: ActionSummary; upgrade?: UpgradeSummary; rolls?: unknown };
      const card: HistoryCharacterCard = {
        cid: step.kind.slice("character:".length),
        seq: step.seq,
      };
      if (result.decision !== undefined) card.decision = result.decision;
      if (result.action !== undefined) card.action = result.action;
      if (result.upgrade !== undefined) card.upgrade = result.upgrade;
      if ((step as PipelineCurrent).interrupted === true) card.interrupted = true;
      if (result.raw !== undefined) card.raw = result.raw;
      const cardRolls = nonEmptyRolls(result.rolls);
      if (cardRolls !== undefined) card.rolls = cardRolls;
      t.characters.push(card);
    } else if (step.kind === "gm") {
      if (cur === null || cur.seqs.gm !== undefined) cur = openTurn(step.seq);
      const t: HistoryTurn = cur;
      t.seqs.gm = step.seq;
      const result = step.result as {
        raw?: string;
        adjudication: AdjudicationPackage;
        effectiveDurations?: { cid: string; minutes: number }[];
        rolls?: unknown;
      };
      t.adjudication = result.adjudication;
      if (Array.isArray(result.effectiveDurations) && result.effectiveDurations.length > 0) {
        t.effectiveDurations = result.effectiveDurations;
      }
      if (result.raw !== undefined) (t.raws ??= {}).gm = result.raw;
      const gmRolls = nonEmptyRolls(result.rolls);
      if (gmRolls !== undefined) t.gmRolls = gmRolls;
    } else if (step.kind === "prose") {
      // prose 归属前一个 gm 闭合的那一轮（skip 无 prose；防御：无 gm 的 prose 自成一轮）
      if (cur === null || cur.seqs.gm === undefined || cur.seqs.prose !== undefined) {
        cur = openTurn(step.seq);
      }
      const t: HistoryTurn = cur;
      t.seqs.prose = step.seq;
      const result = step.result as { raw?: string; prose: string };
      t.prose = result.prose;
      if (result.raw !== undefined) (t.raws ??= {}).prose = result.raw;
    } else if (step.kind === "incident") {
      // 突发步（调度透明）：incident 总在某轮 gm/prose 之后，前一轮 gm 已闭合 → 开启新一轮
      const result = step.result as {
        raw?: string;
        incident?: { text: string; deltas: unknown[] };
        target: { cids: string[]; location: string };
        roll: { D: number; T: number; p: number; malignant: boolean; severity: number };
        peaceful?: boolean;
        rolls?: unknown;
      };
      if (result.incident !== undefined) {
        if (cur === null || cur.seqs.gm !== undefined) cur = openTurn(step.seq);
        const t: HistoryTurn = cur;
        const inc: HistoryIncident = {
          seq: step.seq,
          text: result.incident.text,
          location: result.target.location,
          malignant: result.roll.malignant,
          severity: result.roll.severity,
          ...(result.peaceful === true ? { peaceful: true } : {}),
        };
        if (result.raw !== undefined) inc.raw = result.raw;
        const incRolls = nonEmptyRolls(result.rolls);
        if (incRolls !== undefined) inc.rolls = incRolls;
        (t.incidents ??= []).push(inc);
      }
    }
  }
  return { mode: "full", turns };
}

// ---------------------------------------------------------------------------
// 正文素材（从 archive.json 现取）
// ---------------------------------------------------------------------------

/** 正文归档结果：正文块携带该轮参与者及其行动时的连续场景 id。 */
export interface ArchivedProseResult {
  raw: string;
  prose: string;
  participants: string[];
  scenes: Record<string, number>;
}

function proseTextOfEntry(entry: ArchiveEntry): string {
  if (entry.kind === "opening") return (entry.result as HistoryOpening).prose;
  return (entry.result as ArchivedProseResult).prose;
}

/** 最近 n 轮已发布正文（原文块，无包装；仅供正文 agent 的全量连续文风输入）。 */
export function proseWindow(archive: ArchiveEntry[], n: number): string[] {
  if (n <= 0) return [];
  return archive
    .filter((e) => e.kind === "prose" || e.kind === "opening")
    .slice(-n)
    .map(proseTextOfEntry);
}

/**
 * 角色正文滑窗：只取该 cid 亲身参与、且其当时所在组（连续场景 = 同一组编号存续期间）
 * 与当前值一致的最近 n 块。存档不做旧格式兼容；participants/scenes 是连续场景过滤的必要归档契约。
 * opening 开场白对全员可见，作为开局场景与文风锚点纳入滑窗。
 */
export function proseWindowFor(
  archive: ArchiveEntry[],
  cid: string,
  currentGroup: number,
  n: number,
): string[] {
  if (n <= 0) return [];
  return archive
    .filter((e) => {
      if (e.kind === "opening") return true;
      if (e.kind !== "prose") return false;
      const result = e.result as ArchivedProseResult;
      return result.participants.includes(cid) && result.scenes[cid] === currentGroup;
    })
    .slice(-n)
    .map(proseTextOfEntry);
}

/** GM 正文滑窗：仅取本轮行动者仍处于同一连续场景的正文，禁止跨组注入。 */
export function proseWindowForRound(
  archive: ArchiveEntry[],
  scenes: Readonly<Record<string, number>>,
  n: number,
): string[] {
  if (n <= 0) return [];
  const cids = Object.keys(scenes);
  return archive
    .filter((e) => {
      if (e.kind === "opening") return true;
      if (e.kind !== "prose") return false;
      const result = e.result as ArchivedProseResult;
      return cids.some(
        (cid) => result.participants.includes(cid) && result.scenes[cid] === scenes[cid],
      );
    })
    .slice(-n)
    .map(proseTextOfEntry);
}

/** 上一轮已发布正文（无则空串 → prose 模板模块丢弃）。 */
export function lastProse(archive: ArchiveEntry[]): string {
  return proseWindow(archive, 1)[0] ?? "";
}

/** 参与角色的有效 TAG 名并集（去重；正文 lore 触发制的输入）。 */
export function participantTags(lists: ReadonlyArray<readonly string[]>): string[] {
  return [...new Set(lists.flatMap((names) => names))];
}
