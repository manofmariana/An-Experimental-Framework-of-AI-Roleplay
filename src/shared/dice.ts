/**
 * 统一骰子投掷出口（零外部依赖、纯函数）：所有随机投掷都经 `rollDice`，
 * 调度先攻、动作/效果公式、突发结算、升级加点共用同一语义。
 *
 * 单骰端口 `DicePort` = 投一个 face 面骰返回 1..face（测试注入确定性序列）。
 * `rollDice` = 每次投掷把 dice 个 face 面骰全部投出求和，共投 times 次，
 * 从 times 个总和中取最高（keep="high"）或最低（keep="low"）的一次；
 * face/dice/times 须为正整数、keep 须为 "high"/"low"，否则抛明确错误。
 */

/** 单骰端口：投一个 face 面骰，返回 1..face（测试注入确定性序列，回滚不重投）。 */
export type DicePort = (face: number) => number;

/** 默认随机源：1..face 均匀分布。 */
export const defaultDice: DicePort = (face) => 1 + Math.floor(Math.random() * face);

/** 多次投掷的取优方向。 */
export type DiceKeep = "high" | "low";

/**
 * 统一投掷：每次投掷 = dice 个 face 面骰全部投出求和；共投 times 次，
 * 从 times 个总和中取最高（keep="high"）或最低（keep="low"）的一次。
 * face/dice/times 须为正整数、keep 须为 "high"/"low"，否则抛错。
 */
export function rollDice(port: DicePort, face: number, dice = 1, times = 1, keep: DiceKeep = "high"): number {
  for (const [name, v] of [["face", face], ["dice", dice], ["times", times]] as const) {
    if (!Number.isInteger(v) || v <= 0) throw new Error(`rollDice: ${name} 须为正整数，收到 ${v}`);
  }
  if (keep !== "high" && keep !== "low") {
    throw new Error(`rollDice: keep 须为 "high" 或 "low"，收到 ${String(keep)}`);
  }
  let best: number | undefined;
  for (let t = 0; t < times; t++) {
    let sum = 0;
    for (let d = 0; d < dice; d++) sum += port(face);
    if (best === undefined || (keep === "high" ? sum > best : sum < best)) best = sum;
  }
  return best!;
}
