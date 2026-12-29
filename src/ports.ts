/**
 * 运行时端口（无 DI 容器，构造参数注入）：
 * 墙钟 / ID 生成 / 骰子。Clock.now() 仅现实时间（run ID、日志用），与 Truth 的 world.time 无关。
 */

/** 现实时钟（仅 run ID 等运维用途；游戏内时间走 world.time，勿混用）。 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** ID 生成端口（run ID 空间；事件 ID 另有计数器，见 loop.ts nextEventId）。 */
export interface IdPorts {
  newRunId(): string;
}

/** 默认 run ID 生成器：run-{ISO 时间戳}（冒号/点转连字符）。 */
export function createRunIdGenerator(clock: Clock = systemClock): IdPorts {
  return { newRunId: () => `run-${clock.now().toISOString().replace(/[:.]/g, "-")}` };
}

export const systemIds: IdPorts = createRunIdGenerator();

/** 骰子端口与统一投掷出口由 shared/dice.ts 提供，此处原样 re-export（调用方零改动）。 */
export {
  annotateRollsSince,
  defaultDice,
  formatDiceExpr,
  markRollCollectorIndex,
  normalizeDiceExpr,
  parseDiceExpr,
  rollDice,
  rollDiceExpr,
  withRollContext,
  wrapDicePort,
  type DiceKeep,
  type DicePort,
  type ParsedDiceExpr,
  type RollContextPatch,
  type RollGateOutcome,
  type RollRecord,
  type RollSource,
} from "./shared/dice.js";
