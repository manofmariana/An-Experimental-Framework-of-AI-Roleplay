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

/** 掷骰来源分类（用于前端骰子角标与详情归因）。 */
export type RollSource =
  | "action"
  | "initiative"
  | "incident"
  | "status_save"
  | "status_periodic"
  | "upgrade"
  | "other";

/** 检定门槛判定结果。 */
export interface RollGateOutcome {
  passed: boolean;
  expr?: string;
  dc?: number;
}

/** 单次掷骰追踪记录（只读展示元数据）。 */
export interface RollRecord {
  source: RollSource;
  label: string;
  formula?: string;
  face: number;
  dice: number;
  times: number;
  keep: DiceKeep;
  rolls: number[][];
  kept: number;
  total?: number;
  gate?: RollGateOutcome;
  actorCid?: string;
  targetCid?: string;
}

/** 掷骰语义上下文补丁（嵌套作用域压栈合并）。 */
export interface RollContextPatch {
  source?: RollSource;
  label?: string;
  formula?: string;
  actorCid?: string;
  targetCid?: string;
}

interface RollTraceState {
  collector: RollRecord[];
  contextStack: RollContextPatch[];
  base: DicePort;
}

const ROLL_TRACE = Symbol("ofair.rollTrace");

type TracedDicePort = DicePort & { [ROLL_TRACE]?: RollTraceState };

/**
 * 包裹 DicePort 以只读采集掷骰记录，透传底层调用且不改变随机序列。
 * 若传入端口已被包裹，仍直连最底层端口并仅写入新的 collector，避免双层重复记录。
 */
export function wrapDicePort(base: DicePort, collector: RollRecord[]): DicePort {
  const existing = (base as TracedDicePort)[ROLL_TRACE];
  const rawBase = existing !== undefined ? existing.base : base;
  const wrapped: TracedDicePort = (face: number) => rawBase(face);
  Object.defineProperty(wrapped, ROLL_TRACE, {
    value: {
      collector,
      contextStack: [],
      base: rawBase,
    } satisfies RollTraceState,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return wrapped;
}

/**
 * 在指定语义上下文内执行同步回调；未包裹的 DicePort 直接执行（零开销）。
 */
export function withRollContext<T>(port: DicePort, patch: RollContextPatch, fn: () => T): T {
  const trace = (port as TracedDicePort)[ROLL_TRACE];
  if (trace === undefined) return fn();
  const prev = trace.contextStack[trace.contextStack.length - 1];
  trace.contextStack.push({ ...prev, ...patch });
  try {
    return fn();
  } finally {
    trace.contextStack.pop();
  }
}

/** 返回当前追踪采集器长度游标（未包裹时返回 0）。 */
export function markRollCollectorIndex(port: DicePort): number {
  const trace = (port as TracedDicePort)[ROLL_TRACE];
  return trace !== undefined ? trace.collector.length : 0;
}

/**
 * 若 startIndex 之后实际产生了至少一次掷骰，则将 total/gate/label/formula 补写到最新一条记录；
 * 表达式未掷骰时不产生任何记录。
 */
export function annotateRollsSince(
  port: DicePort,
  startIndex: number,
  patch: { total?: number; gate?: RollGateOutcome; label?: string; formula?: string },
): void {
  const trace = (port as TracedDicePort)[ROLL_TRACE];
  if (trace === undefined || trace.collector.length <= startIndex) return;
  const target = trace.collector[trace.collector.length - 1]!;
  if (patch.total !== undefined) target.total = patch.total;
  if (patch.gate !== undefined) target.gate = patch.gate;
  if (patch.label !== undefined) target.label = patch.label;
  if (patch.formula !== undefined) target.formula = patch.formula;
}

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
  const trace = (port as TracedDicePort)[ROLL_TRACE];
  let best: number | undefined;
  const allRolls: number[][] | undefined = trace !== undefined ? [] : undefined;
  for (let t = 0; t < times; t++) {
    let sum = 0;
    const batch: number[] | undefined = allRolls !== undefined ? [] : undefined;
    for (let d = 0; d < dice; d++) {
      const rolled = port(face);
      sum += rolled;
      if (batch !== undefined) batch.push(rolled);
    }
    if (allRolls !== undefined && batch !== undefined) allRolls.push(batch);
    if (best === undefined || (keep === "high" ? sum > best : sum < best)) best = sum;
  }
  if (trace !== undefined && allRolls !== undefined) {
    const ctx = trace.contextStack[trace.contextStack.length - 1];
    const defaultLabel = dice === 1 ? `d${face}` : `${dice}d${face}`;
    const record: RollRecord = {
      source: ctx?.source ?? "other",
      label: ctx?.label ?? defaultLabel,
      face,
      dice,
      times,
      keep,
      rolls: allRolls,
      kept: best!,
    };
    if (ctx?.formula !== undefined) record.formula = ctx.formula;
    if (ctx?.actorCid !== undefined) record.actorCid = ctx.actorCid;
    if (ctx?.targetCid !== undefined) record.targetCid = ctx.targetCid;
    trace.collector.push(record);
  }
  return best!;
}

// ---------------------------------------------------------------------------
// 受限骰子表达式（纯函数，零依赖）
// ---------------------------------------------------------------------------

/** 归一化后的受限骰子表达式：dice 按面数升序合并（负 count 表示扣除），不含 0 项。 */
export interface ParsedDiceExpr {
  readonly dice: readonly { face: number; count: number }[];
  readonly constant: number;
}

const MAX_DICE_TERM_COUNT = 1000;
const MAX_DICE_FACE = 10000;
const MAX_DICE_CONSTANT = 1_000_000;
const MAX_ROLLED_DICE = 10000;

function mergeDiceParts(
  faces: Map<number, number>,
  dice: readonly { face: number; count: number }[],
): void {
  for (const term of dice) {
    if (term.count === 0) continue;
    const next = (faces.get(term.face) ?? 0) + term.count;
    if (next === 0) faces.delete(term.face);
    else faces.set(term.face, next);
  }
}

function finalizeParsedDice(faces: Map<number, number>, constant: number): ParsedDiceExpr {
  const dice = [...faces.entries()]
    .filter(([, count]) => count !== 0)
    .sort(([a], [b]) => a - b)
    .map(([face, count]) => ({ face, count }));
  return { dice, constant: constant === 0 ? 0 : constant };
}

/**
 * 解析受限骰子表达式（仅支持 `NdM` / `dM` / 非负整数常数以 `+` / `-` 连接）。
 * 空串或纯空白返回空表达式 `{ dice: [], constant: 0 }`；非法语法或越界数值抛错并携带原文。
 */
export function parseDiceExpr(expr: string): ParsedDiceExpr {
  if (typeof expr !== "string") {
    throw new Error(`非法骰子表达式：期望字符串，收到 ${typeof expr}`);
  }
  const fail: (reason: string) => never = (reason) => {
    throw new Error(`非法骰子表达式 "${expr}"：${reason}`);
  };
  const trimmed = expr.trim();
  if (trimmed === "") {
    return { dice: [], constant: 0 };
  }
  const faces = new Map<number, number>();
  let constant = 0;
  let pos = 0;
  let isFirst = true;

  while (pos < trimmed.length) {
    while (pos < trimmed.length && /\s/.test(trimmed[pos]!)) pos++;
    let sign = 1;
    const ch = trimmed[pos];
    if (ch === "+" || ch === "-") {
      sign = ch === "-" ? -1 : 1;
      pos++;
      while (pos < trimmed.length && /\s/.test(trimmed[pos]!)) pos++;
      if (pos >= trimmed.length) fail("运算符后缺少项");
    } else if (!isFirst) {
      fail("项之间缺少 '+' 或 '-' 运算符");
    }

    const rest = trimmed.slice(pos);
    const diceMatch = /^(\d*)[dD](\d+)(?=$|[\s+-])/.exec(rest);
    if (diceMatch !== null) {
      const rawCount = diceMatch[1]!;
      const rawFace = diceMatch[2]!;
      const count = rawCount === "" ? 1 : Number(rawCount);
      const face = Number(rawFace);
      if (!Number.isInteger(count) || count < 1 || count > MAX_DICE_TERM_COUNT) {
        fail(`骰子数量 "${diceMatch[0]}" 必须是 1..${MAX_DICE_TERM_COUNT} 的整数`);
      }
      if (!Number.isInteger(face) || face < 1 || face > MAX_DICE_FACE) {
        fail(`骰子面数 "${diceMatch[0]}" 必须是 1..${MAX_DICE_FACE} 的整数`);
      }
      const nextCount = (faces.get(face) ?? 0) + sign * count;
      if (nextCount === 0) faces.delete(face);
      else faces.set(face, nextCount);
      pos += diceMatch[0].length;
    } else {
      const constMatch = /^(\d+)(?=$|[\s+-])/.exec(rest);
      if (constMatch === null) {
        fail(`无法解析的项 "${rest}"`);
      }
      const value = Number(constMatch[1]!);
      if (!Number.isInteger(value) || value < 0 || value > MAX_DICE_CONSTANT) {
        fail(`常数 "${constMatch[1]!}" 必须是 0..${MAX_DICE_CONSTANT} 的整数`);
      }
      constant += sign * value;
      pos += constMatch[0].length;
    }

    while (pos < trimmed.length && /\s/.test(trimmed[pos]!)) pos++;
    isFirst = false;
  }

  return finalizeParsedDice(faces, constant);
}

/**
 * 将已解析骰子表达式确定性格式化：骰子项按面数升序排列（`${count}d${face}`），非零常数置尾。
 * 空表达式返回 `""`。
 */
export function formatDiceExpr(parsed: ParsedDiceExpr): string {
  const faces = new Map<number, number>();
  mergeDiceParts(faces, parsed.dice);
  const normalized = finalizeParsedDice(faces, parsed.constant);
  const parts: string[] = [];
  for (const { face, count } of normalized.dice) {
    const absText = `${Math.abs(count)}d${face}`;
    if (parts.length === 0) parts.push(count < 0 ? `-${absText}` : absText);
    else parts.push(count < 0 ? `-${absText}` : `+${absText}`);
  }
  if (normalized.constant !== 0) {
    const c = normalized.constant;
    if (parts.length === 0) parts.push(String(c));
    else parts.push(c < 0 ? String(c) : `+${c}`);
  }
  return parts.join("");
}

/** 解析单个或多个受限骰子表达式，合并同类面数与常数并返回归一化字符串。 */
export function normalizeDiceExpr(exprs: string | readonly string[]): string {
  const list = typeof exprs === "string" ? [exprs] : exprs;
  const faces = new Map<number, number>();
  let constant = 0;
  for (const expr of list) {
    const parsed = parseDiceExpr(expr);
    mergeDiceParts(faces, parsed.dice);
    constant += parsed.constant;
  }
  return formatDiceExpr(finalizeParsedDice(faces, constant));
}

/**
 * 投掷受限骰子表达式：`diceMultiplier` 仅放大骰子数量，不影响常数项。
 * 空表达式或 `diceMultiplier === 0` 时不调用 `rollDice`，不产生任何掷骰记录。
 */
export function rollDiceExpr(port: DicePort, expr: string, diceMultiplier = 1): number {
  if (!Number.isInteger(diceMultiplier) || diceMultiplier < 0) {
    throw new Error(`rollDiceExpr: diceMultiplier 须为有限非负整数，收到 ${String(diceMultiplier)}`);
  }
  const parsed = parseDiceExpr(expr);
  let total = parsed.constant;
  if (diceMultiplier === 0) return total;
  for (const { face, count } of parsed.dice) {
    const scaled = Math.abs(count) * diceMultiplier;
    if (scaled > MAX_ROLLED_DICE) {
      throw new Error(
        `rollDiceExpr: 骰子总数 ${scaled} 超过上限 ${MAX_ROLLED_DICE}（表达式：${expr}，倍率：${diceMultiplier}）`,
      );
    }
    const rolled = rollDice(port, face, scaled, 1, "high");
    total += count > 0 ? rolled : -rolled;
  }
  return total;
}
