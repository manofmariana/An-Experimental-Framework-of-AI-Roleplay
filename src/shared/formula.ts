/**
 * 世界包公式求值器：小型多态表达式语言（数字/字符串/布尔字面量、标识符、
 * `+ − * / % ^`、括号、一元负号与逻辑非、函数
 * ln·exp·sqrt·abs·tanh·sigmoid·clamp·min·max·floor·ceil·round·mod、
 * 一等动态骰子函数 roll(face, dice?, times?, keep?)、roll_expr(expr, diceMult?) 与骰子语法糖 NdM/dM、
 * 比较 == != < <= > >=、逻辑 && ||、惰性短路 if/match/switch）编译为可复用闭包。
 * 解析期报语法/未知函数/参数个数错（消息带表达式原文），未知变量求值期报错；
 * 骰子经 `DiceLike` 端口注入并全部转交 shared/dice.ts 的 rollDice。纯函数零 IO。
 *
 * 优先级（高→低）：函数调用/括号/骰子项 → ^（右结合）→ 一元 − 与 ! → * / % →
 * + − → 比较（== != < <= > >=）→ && → ||。一元运算符低于 ^：-x^2 = -(x^2)；
 * ^ 右操作数允许一元运算：2^-2 = 1/4。一元 ! 高于比较：!a == b = (!a) == b，
 * 否定比较须写 !(a == b)。比较运算符不可连写（1 < 2 < 3 为语法错误）。
 *
 * 求值结果为标量 FormulaValue（number | string | boolean）：
 * - 真值：boolean 取自身；number 非 0 且非 NaN；string 非空；
 * - ==/!= 同类严格比较（不同类恒不相等），< <= > >= 要求两侧数值；
 * - + 两侧数值相加，任一侧为字符串则拼接，纯布尔参与（无字符串）报类型错；
 * - 其余算术/数学函数要求数值操作数；&& || ! 按真值短路，结果恒为 1/0；
 * - % 与 mod(a,b) 同一套欧几里得取模（b≠0，结果非负）；NdM 与 roll 均经 rollDice。
 * 骰子项与 roll 从左到右消费注入端口；短路（&& 与 ||、if/match/switch 未命中分支）
 * 时不求值也不消费骰子。hasDice 为静态判定：任何分支里出现骰子即为 true。
 */
import { rollDice, rollDiceExpr, type DiceKeep, type DicePort } from "./dice.js";

/** 骰子端口别名（与 ports 的 DicePort 同形，供调用方复用既有类型名）。 */
export type DiceLike = DicePort;

/** 公式标量值：数值 / 字符串 / 布尔。 */
export type FormulaValue = number | string | boolean;

/** 编译后的可复用公式。 */
export interface CompiledFormula {
  /** 表达式原文 */
  readonly expr: string;
  /** 表达式引用的标识符去重列表（按首次出现顺序；true/false 等字面量不入列） */
  readonly variables: readonly string[];
  /** 是否含骰子项或 roll 调用（静态判定：短路分支里的骰子也算，不按求值时的实际消费计） */
  readonly hasDice: boolean;
  /**
   * 数值入口（向后兼容）：数值原样返回、布尔转 1/0、字符串报类型错；
   * scope 缺变量抛错；含骰子时 roll 必填（从左到右逐骰消费，短路时右侧不消费）。
   */
  evaluate(scope: Record<string, FormulaValue>, roll?: DiceLike): number;
  /** 多态入口：返回实际标量值（number/string/boolean）。 */
  evaluateValue(scope: Record<string, FormulaValue>, roll?: DiceLike): FormulaValue;
}

// ---------------------------------------------------------------------------
// 词法
// ---------------------------------------------------------------------------

type Token =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "bool"; value: boolean }
  | { kind: "dice"; n: number; m: number }
  | { kind: "ident"; name: string }
  | { kind: "op"; op: string }
  | { kind: "eof" };

/** 字符串转义（支持 \" \' \\ \n \t \r）。 */
const STRING_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  "\\": "\\",
  n: "\n",
  t: "\t",
  r: "\r",
};

function tokenize(expr: string): Token[] {
  const fail = (msg: string): never => {
    throw new Error(`公式语法错误：${msg}（表达式：${expr}）`);
  };
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    const rest = expr.slice(i);
    // 字符串字面量（单/双引号均可，支持转义；未闭合 = 语法错）
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = "";
      let closed = false;
      i++;
      while (i < expr.length) {
        const c = expr[i]!;
        if (c === "\\") {
          const escaped = expr[i + 1];
          if (escaped === undefined) return fail("字符串未闭合（缺少结束引号）");
          const decoded = STRING_ESCAPES[escaped];
          if (decoded === undefined) fail(`字符串含非法转义 "\\${escaped}"`);
          value += decoded;
          i += 2;
          continue;
        }
        if (c === quote) { closed = true; i++; break; }
        value += c;
        i++;
      }
      if (!closed) fail("字符串未闭合（缺少结束引号）");
      tokens.push({ kind: "str", value });
      continue;
    }
    // 数字，或紧跟 dM 的 NdM 骰子项（N 须为整数字面量）
    const num = /^\d+(?:\.\d+)?|^\.\d+/.exec(rest)?.[0];
    if (num !== undefined) {
      const dice = !num.includes(".") && /^d\d+/.exec(rest.slice(num.length))?.[0];
      if (dice) {
        const n = Number(num);
        const m = Number(dice.slice(1));
        if (n <= 0 || m <= 0) fail(`骰子项 ${num}${dice} 的 N/M 须为正整数`);
        tokens.push({ kind: "dice", n, m });
        i += num.length + dice.length;
      } else {
        tokens.push({ kind: "num", value: Number(num) });
        i += num.length;
      }
      continue;
    }
    // dM 骰子项（N 省略 = 1）；d 后非数字则按标识符处理
    const loneDice = /^d(\d+)/.exec(rest)?.[0];
    if (loneDice !== undefined) {
      tokens.push({ kind: "dice", n: 1, m: Number(loneDice.slice(1)) });
      i += loneDice.length;
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)?.[0];
    if (ident !== undefined) {
      if (ident === "true" || ident === "false") tokens.push({ kind: "bool", value: ident === "true" });
      else tokens.push({ kind: "ident", name: ident });
      i += ident.length;
      continue;
    }
    // 双字符运算符先匹配，避免 != 被拆成 ! 与 =
    const two = rest.slice(0, 2);
    if (two === "&&" || two === "||" || two === "==" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "op", op: two });
      i += 2;
      continue;
    }
    if (ch === "=") fail(`无法识别的字符 "="（相等比较请用 "=="）`);
    if ("+-*/%^(),<>!".includes(ch)) {
      tokens.push({ kind: "op", op: ch });
      i++;
      continue;
    }
    fail(`无法识别的字符 "${ch}"`);
  }
  tokens.push({ kind: "eof" });
  return tokens;
}

// ---------------------------------------------------------------------------
// 语法（递归下降；优先级见文件头）
// ---------------------------------------------------------------------------

type CmpOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
type LogicOp = "&&" | "||";
type BinaryOp = "+" | "-" | "*" | "/" | "%" | "^";
/** 惰性/特参内置函数（解析期校验参数个数，求值期不走全参急切求值）。 */
type SpecialFn = "roll" | "roll_expr" | "if" | "match" | "switch";

type Node =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "bool"; value: boolean }
  | { kind: "var"; name: string }
  | { kind: "dice"; n: number; m: number }
  | { kind: "neg"; arg: Node }
  | { kind: "not"; arg: Node }
  | { kind: "bin"; op: BinaryOp; l: Node; r: Node }
  | { kind: "cmp"; op: CmpOp; l: Node; r: Node }
  | { kind: "logic"; op: LogicOp; l: Node; r: Node }
  | { kind: "call"; fn: string; args: Node[] }
  | { kind: "special"; fn: SpecialFn; args: Node[] };

/** 比较运算符集合（用于连写检测与类型收窄）。 */
const CMP_OPS: readonly CmpOp[] = ["==", "!=", "<", "<=", ">", ">="];

const isCmpOp = (op: string): op is CmpOp => (CMP_OPS as readonly string[]).includes(op);

/** 真值判定：boolean 取自身；number 非 0 且非 NaN；string 非空。 */
function isTruthy(value: FormulaValue): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  return value.length > 0;
}

/** 欧几里得取模：结果符号跟随除数（b > 0 时非负），-0 归一为 0。 */
function euclideanMod(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new Error(`取模要求有限数值，收到 ${String(a)} 与 ${String(b)}`);
  }
  if (b === 0) throw new Error("取模除数不能为 0");
  const remainder = a - b * Math.floor(a / b);
  return Object.is(remainder, -0) ? 0 : remainder;
}

/** 函数库：arity = 定参个数；"variadic" = 可变参（至少 1 个）。 */
const FUNCTIONS: Record<string, { arity: number | "variadic"; fn: (...args: number[]) => number }> = {
  ln: { arity: 1, fn: Math.log },
  exp: { arity: 1, fn: Math.exp },
  sqrt: { arity: 1, fn: Math.sqrt },
  abs: { arity: 1, fn: Math.abs },
  tanh: { arity: 1, fn: Math.tanh },
  sigmoid: { arity: 1, fn: (x) => 1 / (1 + Math.exp(-x)) },
  clamp: { arity: 3, fn: (x, lo, hi) => Math.min(hi, Math.max(lo, x)) },
  min: { arity: "variadic", fn: (...args) => Math.min(...args) },
  max: { arity: "variadic", fn: (...args) => Math.max(...args) },
  floor: { arity: 1, fn: Math.floor },
  ceil: { arity: 1, fn: Math.ceil },
  round: { arity: 1, fn: Math.round },
  mod: { arity: 2, fn: euclideanMod },
};

function parse(expr: string, tokens: Token[]): Node {
  let pos = 0;
  const peek = (): Token => tokens[pos]!;
  const fail = (msg: string): never => {
    throw new Error(`公式语法错误：${msg}（表达式：${expr}）`);
  };
  const expectOp = (op: string): void => {
    const t = peek();
    if (t.kind !== "op" || t.op !== op) fail(`期望 "${op}"`);
    pos++;
  };
  /** 解析逗号分隔的实参表（调用方已消费左括号）。 */
  const parseArgs = (): Node[] => {
    const args: Node[] = [];
    if (!(peek().kind === "op" && (peek() as { op: string }).op === ")")) {
      for (;;) {
        args.push(parseExpr());
        const sep = peek();
        if (sep.kind === "op" && sep.op === ",") { pos++; continue; }
        break;
      }
    }
    return args;
  };
  /** 内置函数调用：解析期校验函数名与参数个数，惰性函数单独建节点。 */
  const finishCall = (name: string, args: Node[]): Node => {
    switch (name) {
      case "roll":
        if (args.length < 1 || args.length > 4) {
          fail(`函数 roll 需要 1 到 4 个参数，收到 ${args.length}`);
        }
        return { kind: "special", fn: "roll", args };
      case "roll_expr":
        if (args.length < 1 || args.length > 2) {
          fail(`函数 roll_expr 需要 1 到 2 个参数，收到 ${args.length}`);
        }
        return { kind: "special", fn: "roll_expr", args };
      case "if":
        if (args.length !== 3) fail(`函数 if 需要 3 个参数，收到 ${args.length}`);
        return { kind: "special", fn: "if", args };
      case "match":
        if (args.length < 3 || args.length % 2 === 0) {
          fail("函数 match 需要至少 3 个且为奇数个参数（cond1, val1, ..., default）");
        }
        return { kind: "special", fn: "match", args };
      case "switch":
        if (args.length < 4 || args.length % 2 !== 0) {
          fail("函数 switch 需要至少 4 个且为偶数个参数（target, case1, val1, ..., default）");
        }
        return { kind: "special", fn: "switch", args };
      default: {
        const spec = FUNCTIONS[name];
        if (spec === undefined) return fail(`未知函数 "${name}"`);
        if (spec.arity === "variadic") {
          if (args.length === 0) fail(`函数 ${name} 至少需要 1 个参数`);
        } else if (args.length !== spec.arity) {
          fail(`函数 ${name} 需要 ${spec.arity} 个参数，收到 ${args.length}`);
        }
        return { kind: "call", fn: name, args };
      }
    }
  };

  const parsePrimary = (): Node => {
    const t = peek();
    if (t.kind === "num") { pos++; return { kind: "num", value: t.value }; }
    if (t.kind === "str") { pos++; return { kind: "str", value: t.value }; }
    if (t.kind === "bool") { pos++; return { kind: "bool", value: t.value }; }
    if (t.kind === "dice") { pos++; return { kind: "dice", n: t.n, m: t.m }; }
    if (t.kind === "ident") {
      pos++;
      if (peek().kind === "op" && (peek() as { op: string }).op === "(") {
        pos++;
        const args = parseArgs();
        expectOp(")");
        return finishCall(t.name, args);
      }
      return { kind: "var", name: t.name };
    }
    if (t.kind === "op" && t.op === "(") {
      pos++;
      const inner = parseExpr();
      expectOp(")");
      return inner;
    }
    return fail(t.kind === "eof" ? "表达式意外结束" : `此处不允许 "${t.kind === "op" ? t.op : ""}"`);
  };

  // ^ 右结合；右操作数走 unary 以允许 2^-2
  const parsePower = (): Node => {
    const base = parsePrimary();
    const t = peek();
    if (t.kind === "op" && t.op === "^") {
      pos++;
      return { kind: "bin", op: "^", l: base, r: parseUnary() };
    }
    return base;
  };

  const parseUnary = (): Node => {
    const t = peek();
    if (t.kind === "op" && t.op === "-") {
      pos++;
      return { kind: "neg", arg: parseUnary() };
    }
    if (t.kind === "op" && t.op === "!") {
      pos++;
      return { kind: "not", arg: parseUnary() };
    }
    return parsePower();
  };

  const parseMulDiv = (): Node => {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t.kind === "op" && (t.op === "*" || t.op === "/" || t.op === "%")) {
        pos++;
        left = { kind: "bin", op: t.op, l: left, r: parseUnary() };
      } else return left;
    }
  };

  const parseAddSub = (): Node => {
    let left = parseMulDiv();
    for (;;) {
      const t = peek();
      if (t.kind === "op" && (t.op === "+" || t.op === "-")) {
        pos++;
        left = { kind: "bin", op: t.op, l: left, r: parseMulDiv() };
      } else return left;
    }
  };

  // 比较非结合：只允许一个比较运算符，连写视为语法错误
  const parseCompare = (): Node => {
    const left = parseAddSub();
    const t = peek();
    if (t.kind === "op" && isCmpOp(t.op)) {
      pos++;
      const right = parseAddSub();
      const next = peek();
      if (next.kind === "op" && isCmpOp(next.op)) fail("比较运算符不可连写，请用括号");
      return { kind: "cmp", op: t.op, l: left, r: right };
    }
    return left;
  };

  const parseAnd = (): Node => {
    let left = parseCompare();
    for (;;) {
      const t = peek();
      if (t.kind === "op" && t.op === "&&") {
        pos++;
        left = { kind: "logic", op: "&&", l: left, r: parseCompare() };
      } else return left;
    }
  };

  const parseOr = (): Node => {
    let left = parseAnd();
    for (;;) {
      const t = peek();
      if (t.kind === "op" && t.op === "||") {
        pos++;
        left = { kind: "logic", op: "||", l: left, r: parseAnd() };
      } else return left;
    }
  };

  const parseExpr = (): Node => parseOr();

  const root = parseExpr();
  if (peek().kind !== "eof") fail("表达式末尾有多余内容");
  return root;
}

// ---------------------------------------------------------------------------
// 编译与求值
// ---------------------------------------------------------------------------

/**
 * 编译表达式为可复用公式。语法错误/未知函数/参数个数错误解析期抛出（消息带表达式原文）；
 * variables 为表达式引用的标识符去重列表（按首次出现顺序，供调用方做变量闭包校验）。
 */
export function compileFormula(expr: string): CompiledFormula {
  const root = parse(expr, tokenize(expr));
  const variables: string[] = [];
  const seen = new Set<string>();
  let hasDice = false;
  const collect = (node: Node): void => {
    switch (node.kind) {
      case "var":
        if (!seen.has(node.name)) { seen.add(node.name); variables.push(node.name); }
        break;
      case "dice":
        hasDice = true;
        break;
      case "neg":
      case "not":
        collect(node.arg);
        break;
      case "bin":
      case "cmp":
      case "logic":
        collect(node.l);
        collect(node.r);
        break;
      case "call":
        for (const arg of node.args) collect(arg);
        break;
      case "special":
        if (node.fn === "roll" || node.fn === "roll_expr") hasDice = true;
        for (const arg of node.args) collect(arg);
        break;
      default:
        break;
    }
  };
  collect(root);

  const describe = (value: FormulaValue): string => typeof value;
  const requireNumber = (value: FormulaValue, what: string): number => {
    if (typeof value !== "number") {
      throw new Error(`公式求值失败：${what} 需要数值，实为 ${describe(value)}（表达式：${expr}）`);
    }
    return value;
  };
  const evalNode = (node: Node, scope: Record<string, FormulaValue>, dice?: DiceLike): FormulaValue => {
    const activeRoll = dice;
    switch (node.kind) {
      case "num":
        return node.value;
      case "str":
        return node.value;
      case "bool":
        return node.value;
      case "var": {
        if (!Object.hasOwn(scope, node.name)) {
          throw new Error(`公式求值失败：变量 "${node.name}" 未提供（表达式：${expr}）`);
        }
        const value = scope[node.name]!;
        if (typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") {
          throw new Error(`公式求值失败：变量 "${node.name}" 不是标量值（表达式：${expr}）`);
        }
        return value;
      }
      case "dice": {
        if (activeRoll === undefined) {
          throw new Error(`公式求值失败：骰子项 ${node.n}d${node.m} 需要骰子端口（表达式：${expr}）`);
        }
        return rollDice(activeRoll, node.m, node.n);
      }
      case "neg":
        return -requireNumber(evalNode(node.arg, scope, activeRoll), "一元负号的操作数");
      case "not":
        return isTruthy(evalNode(node.arg, scope, activeRoll)) ? 0 : 1;
      case "cmp": {
        // ==/!= 同类严格比较；< <= > >= 要求两侧数值。结果恒为 1/0
        const l = evalNode(node.l, scope, activeRoll);
        const r = evalNode(node.r, scope, activeRoll);
        switch (node.op) {
          case "==": return l === r ? 1 : 0;
          case "!=": return l !== r ? 1 : 0;
          default: {
            const ln = requireNumber(l, `比较运算符 ${node.op} 的左操作数`);
            const rn = requireNumber(r, `比较运算符 ${node.op} 的右操作数`);
            switch (node.op) {
              case "<": return ln < rn ? 1 : 0;
              case "<=": return ln <= rn ? 1 : 0;
              case ">": return ln > rn ? 1 : 0;
              case ">=": return ln >= rn ? 1 : 0;
            }
            throw new Error(`公式求值失败：未实现的比较运算符 ${node.op}（表达式：${expr}）`);
          }
        }
      }
      case "logic": {
        // 短路：假 && 与真 || 不消费右项的骰子
        const l = evalNode(node.l, scope, activeRoll);
        if (node.op === "&&") {
          if (!isTruthy(l)) return 0;
          return isTruthy(evalNode(node.r, scope, activeRoll)) ? 1 : 0;
        }
        if (isTruthy(l)) return 1;
        return isTruthy(evalNode(node.r, scope, activeRoll)) ? 1 : 0;
      }
      case "bin": {
        // 左先右后：骰子项按表达式从左到右消费骰子端口
        const l = evalNode(node.l, scope, activeRoll);
        const r = evalNode(node.r, scope, activeRoll);
        if (node.op === "+") {
          if (typeof l === "string" || typeof r === "string") return String(l) + String(r);
          if (typeof l === "number" && typeof r === "number") return l + r;
          throw new Error(`公式求值失败：运算符 + 不支持 boolean 操作数（表达式：${expr}）`);
        }
        const ln = requireNumber(l, `运算符 ${node.op} 的左操作数`);
        const rn = requireNumber(r, `运算符 ${node.op} 的右操作数`);
        switch (node.op) {
          case "-": return ln - rn;
          case "*": return ln * rn;
          case "/": return ln / rn;
          case "%": return euclideanMod(ln, rn);
          case "^": return ln ** rn;
        }
        throw new Error(`公式求值失败：未实现的运算符 ${node.op}（表达式：${expr}）`);
      }
      case "call": {
        const spec = FUNCTIONS[node.fn]!;
        const args = node.args.map((arg) =>
          requireNumber(evalNode(arg, scope, activeRoll), `函数 ${node.fn} 的参数`),
        );
        return spec.fn(...args);
      }
      case "special": {
        switch (node.fn) {
          case "roll": {
            // 惰性参数序：face（必需）、dice、times、keep；端口缺失立即报错
            if (activeRoll === undefined) {
              throw new Error(`公式求值失败：函数 roll 需要骰子端口（表达式：${expr}）`);
            }
            const face = requireNumber(evalNode(node.args[0]!, scope, activeRoll), "函数 roll 的 face 参数");
            const dice =
              node.args.length >= 2
                ? requireNumber(evalNode(node.args[1]!, scope, activeRoll), "函数 roll 的 dice 参数")
                : 1;
            const times =
              node.args.length >= 3
                ? requireNumber(evalNode(node.args[2]!, scope, activeRoll), "函数 roll 的 times 参数")
                : 1;
            let keep: DiceKeep = "high";
            if (node.args.length >= 4) {
              const rawKeep = evalNode(node.args[3]!, scope, activeRoll);
              if (rawKeep !== "high" && rawKeep !== "low") {
                throw new Error(
                  `公式求值失败：函数 roll 的 keep 参数必须是 "high" 或 "low"（表达式：${expr}）`,
                );
              }
              keep = rawKeep;
            }
            return rollDice(activeRoll, face, dice, times, keep);
          }
          case "roll_expr": {
            if (activeRoll === undefined) {
              throw new Error(`公式求值失败：函数 roll_expr 需要骰子端口（表达式：${expr}）`);
            }
            const rawExpr = evalNode(node.args[0]!, scope, activeRoll);
            if (typeof rawExpr !== "string") {
              throw new Error(
                `公式求值失败：函数 roll_expr 的 expr 参数需要 string，实为 ${describe(rawExpr)}（表达式：${expr}）`,
              );
            }
            const mult =
              node.args.length >= 2
                ? requireNumber(evalNode(node.args[1]!, scope, activeRoll), "函数 roll_expr 的 diceMult 参数")
                : 1;
            return rollDiceExpr(activeRoll, rawExpr, mult);
          }
          case "if": {
            const cond = evalNode(node.args[0]!, scope, activeRoll);
            return isTruthy(cond)
              ? evalNode(node.args[1]!, scope, activeRoll)
              : evalNode(node.args[2]!, scope, activeRoll);
          }
          case "match": {
            const last = node.args.length - 1;
            for (let i = 0; i < last; i += 2) {
              if (isTruthy(evalNode(node.args[i]!, scope, activeRoll))) {
                return evalNode(node.args[i + 1]!, scope, activeRoll);
              }
            }
            return evalNode(node.args[last]!, scope, activeRoll);
          }
          case "switch": {
            const target = evalNode(node.args[0]!, scope, activeRoll);
            const last = node.args.length - 1;
            for (let i = 1; i < last; i += 2) {
              if (evalNode(node.args[i]!, scope, activeRoll) === target) {
                return evalNode(node.args[i + 1]!, scope, activeRoll);
              }
            }
            return evalNode(node.args[last]!, scope, activeRoll);
          }
        }
        throw new Error(`公式求值失败：未知内置函数（表达式：${expr}）`);
      }
    }
  };

  return {
    expr,
    variables,
    hasDice,
    evaluate: (scope, dice) => {
      const value = evalNode(root, scope, dice);
      if (typeof value === "number") return value;
      if (typeof value === "boolean") return value ? 1 : 0;
      throw new Error(`公式求值失败：公式期望数值结果，实为 string（表达式：${expr}）`);
    },
    evaluateValue: (scope, dice) => evalNode(root, scope, dice),
  };
}
