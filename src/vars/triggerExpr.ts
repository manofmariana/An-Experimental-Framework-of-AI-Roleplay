/**
 * Trigger 纯变量表达式与模板插值引擎（纯逻辑，零 IO；确定性、无骰子）。
 *
 * - 作用域根：`world` / `characters` / `sys`，外加外层绑定游标与内层量词游标；
 * - 运算符：`== != < <= > >= && || ! + - * / %`、括号、数字/布尔/字符串/`null` 字面量；
 * - 路径访问：点号、`[*]`、`[索引/键]`，逐节点解析 `ref` 覆盖并尊重 `active_when` 门控
 *   （不可见节点读取为缺省，通配遍历跳过不可见元素）；
 * - 集合量词与内建函数：`all` / `any` / `count_where` / `sum_where` / `len` /
 *   `has_tag` / `has_ability` / `floor` / `ceil` / `round` / `abs` / `min` / `max` /
 *   `if` / `contains` / `last`；量词可嵌套，最大嵌套深度 `MAX_QUANTIFIER_DEPTH = 3`，
 *   超限在编译期报错；
 * - 编译期做语法校验并拒绝骰子表达式（`roll(...)` / `NdM` / `dN` 记号）；
 * - 模板插值：`${expr}` 任意表达式求值结果；`%` 主值简写（提供默认主值或绑定主值时
 *   展开为该值的字符串形态，如 `"%：常识"` → `<value>：常识`；`%%` 表示字面 `%`）。
 */
import { hasAllAbilities } from "./abilities.js";
import { isNodeActive } from "./activeWhen.js";
import { resolveNodeOverlay } from "./refs.js";
import { isShellInstance, INSTANCE_META_KEYS } from "./tree.js";

/** 量词/内建函数最大嵌套深度。 */
export const MAX_QUANTIFIER_DEPTH = 3;

/** Trigger 表达式根作用域（各根可为空）。 */
export interface TriggerRoots {
  world?: unknown;
  characters?: unknown;
  sys?: unknown;
}

/** 求值作用域：根 + 外层绑定 + 可选绑定属主根（`ref` 相对路径解析基准）与主值。 */
export interface TriggerEvalScope extends TriggerRoots {
  bindings?: Readonly<Record<string, unknown>>;
  bindingOwners?: Readonly<Record<string, unknown>>;
  primary?: unknown;
}

/** 编译后的 Trigger 表达式（闭包；表达式原文可读）。 */
export interface CompiledTriggerExpr {
  readonly expr: string;
  evaluate(scope: TriggerEvalScope): unknown;
  evaluateBoolean(scope: TriggerEvalScope): boolean;
}

/** 编译后的模板插值闭包。 */
export interface CompiledTriggerTemplate {
  readonly raw: string;
  render(scope: TriggerEvalScope, primary?: unknown): string;
}

type LiteralValue = number | string | boolean | null;

interface KeySegment {
  kind: "key";
  key: string;
}

interface IndexSegment {
  kind: "index";
  expr: TriggerExprNode;
}

interface WildcardSegment {
  kind: "wildcard";
}

type PathSegment = KeySegment | IndexSegment | WildcardSegment;

type BinaryOp = "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%" | "&&" | "||";

type BuiltinName =
  | "all"
  | "any"
  | "count_where"
  | "sum_where"
  | "len"
  | "has_tag"
  | "has_ability"
  | "floor"
  | "ceil"
  | "round"
  | "abs"
  | "min"
  | "max"
  | "if"
  | "contains"
  | "last";

interface LiteralNode {
  kind: "literal";
  value: LiteralValue;
}

interface PathNode {
  kind: "path";
  head: string;
  segments: PathSegment[];
}

interface UnaryNode {
  kind: "unary";
  op: "!" | "-";
  operand: TriggerExprNode;
}

interface BinaryNode {
  kind: "binary";
  op: BinaryOp;
  left: TriggerExprNode;
  right: TriggerExprNode;
}

interface CallNode {
  kind: "call";
  name: BuiltinName;
  args: TriggerExprNode[];
  /** 量词游标名（all/any/count_where/sum_where）。 */
  cursor?: string;
  /** 量词条件/取值体。 */
  body?: TriggerExprNode;
  value?: TriggerExprNode;
}

interface PostfixNode {
  kind: "postfix";
  base: TriggerExprNode;
  segments: PathSegment[];
}

type TriggerExprNode = LiteralNode | PathNode | PostfixNode | UnaryNode | BinaryNode | CallNode;

/** 编译产物 → AST（供等值连接键提取；不对外暴露结构）。 */
const AST_OF = new WeakMap<CompiledTriggerExpr, TriggerExprNode>();

interface CompileOptions {
  label?: string;
  atPath?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string, expr: string, options?: CompileOptions): never {
  const label = options?.label ?? "Trigger 表达式";
  const loc = options?.atPath !== undefined && options.atPath !== "" ? `（位于 "${options.atPath}"）` : "";
  throw new Error(`${label}${loc}：${message}（表达式：${expr}）`);
}

// ---------------------------------------------------------------------------
// 词法
// ---------------------------------------------------------------------------

type TokenType = "number" | "string" | "ident" | "punct" | "eof";

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$\u4e00-\u9fff]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$\u4e00-\u9fff]/.test(ch);
}

function tokenize(expr: string, options?: CompileOptions): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < expr.length) {
        const c = expr[j]!;
        if (c === "\\") {
          const next = expr[j + 1];
          if (next === undefined) fail("字符串字面量未闭合", expr, options);
          if (next === "n") out += "\n";
          else if (next === "t") out += "\t";
          else out += next;
          j += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          j += 1;
          break;
        }
        out += c;
        j += 1;
      }
      if (!closed) fail("字符串字面量未闭合", expr, options);
      tokens.push({ type: "string", value: out, pos: i });
      i = j;
      continue;
    }
    const numMatch = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(expr.slice(i));
    if (numMatch !== null) {
      const raw = numMatch[0];
      // 紧跟字母（如 2d6 的 d6）会被下一个 token 捕获为骰子标识符并报错；
      // 此处只拦截连写数字（1.2.3）。
      tokens.push({ type: "number", value: raw, pos: i });
      i += raw.length;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < expr.length && isIdentPart(expr[j]!)) j += 1;
      const word = expr.slice(i, j);
      if (/^(?:roll|d\d+)$/i.test(word)) {
        fail("必须是确定性无骰子表达式，禁止包含骰子（roll / NdM / dN）", expr, options);
      }
      tokens.push({ type: "ident", value: word, pos: i });
      i = j;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", "=>"].includes(two)) {
      tokens.push({ type: "punct", value: two, pos: i });
      i += 2;
      continue;
    }
    if ("+-*/%!()[],.<>=".includes(ch)) {
      tokens.push({ type: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }
    fail(`无法识别的字符 "${ch}"`, expr, options);
  }
  tokens.push({ type: "eof", value: "", pos: expr.length });
  return tokens;
}

// ---------------------------------------------------------------------------
// 语法分析（递归下降）
// ---------------------------------------------------------------------------

const BUILTIN_NAMES: ReadonlySet<string> = new Set([
  "all",
  "any",
  "count_where",
  "sum_where",
  "len",
  "has_tag",
  "has_ability",
  "floor",
  "ceil",
  "round",
  "abs",
  "min",
  "max",
  "if",
  "contains",
  "last",
]);

class ExprParser {
  private pos = 0;
  private depth = 0;

  constructor(
    private readonly expr: string,
    private readonly tokens: Token[],
    private readonly options?: CompileOptions,
  ) {}

  parse(): TriggerExprNode {
    const node = this.parseOr();
    const tok = this.peek();
    if (tok.type !== "eof") {
      fail(`多余的语法片段 "${tok.value}"`, this.expr, this.options);
    }
    return node;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1]!;
  }

  private next(): Token {
    const tok = this.peek();
    if (tok.type !== "eof") this.pos += 1;
    return tok;
  }

  private expectPunct(value: string): void {
    const tok = this.peek();
    if (tok.type !== "punct" || tok.value !== value) {
      fail(`此处需要 "${value}"，实际为 "${tok.value || "表达式结束"}"`, this.expr, this.options);
    }
    this.next();
  }

  private parseOr(): TriggerExprNode {
    let left = this.parseAnd();
    while (this.matchPunct("||")) {
      const right = this.parseAnd();
      left = { kind: "binary", op: "||", left, right };
    }
    return left;
  }

  private parseAnd(): TriggerExprNode {
    let left = this.parseEquality();
    while (this.matchPunct("&&")) {
      const right = this.parseEquality();
      left = { kind: "binary", op: "&&", left, right };
    }
    return left;
  }

  private parseEquality(): TriggerExprNode {
    let left = this.parseComparison();
    for (;;) {
      const op = this.peekEqualityOp();
      if (op === undefined) break;
      this.next();
      const right = this.parseComparison();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private peekEqualityOp(): "==" | "!=" | undefined {
    const tok = this.peek();
    if (tok.type === "punct" && (tok.value === "==" || tok.value === "!=")) {
      return tok.value as "==" | "!=";
    }
    return undefined;
  }

  private parseComparison(): TriggerExprNode {
    let left = this.parseAdditive();
    for (;;) {
      const tok = this.peek();
      if (tok.type !== "punct" || !["<", "<=", ">", ">="].includes(tok.value)) break;
      const op = this.next().value as "<" | "<=" | ">" | ">=";
      const right = this.parseAdditive();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseAdditive(): TriggerExprNode {
    let left = this.parseMultiplicative();
    for (;;) {
      const tok = this.peek();
      if (tok.type !== "punct" || (tok.value !== "+" && tok.value !== "-")) break;
      const op = this.next().value as "+" | "-";
      const right = this.parseMultiplicative();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): TriggerExprNode {
    let left = this.parseUnary();
    for (;;) {
      const tok = this.peek();
      if (tok.type !== "punct" || (tok.value !== "*" && tok.value !== "/" && tok.value !== "%")) break;
      const op = this.next().value as "*" | "/" | "%";
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): TriggerExprNode {
    const tok = this.peek();
    if (tok.type === "punct" && (tok.value === "!" || tok.value === "-")) {
      this.next();
      const operand = this.parseUnary();
      return { kind: "unary", op: tok.value as "!" | "-", operand };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): TriggerExprNode {
    const node = this.parsePrimary();
    const segments: PathSegment[] = node.kind === "path" ? [...node.segments] : [];
    let changed = false;
    for (;;) {
      const tok = this.peek();
      if (tok.type === "punct" && tok.value === ".") {
        this.next();
        const keyTok = this.next();
        if (keyTok.type !== "ident") {
          fail("点号后需要字段名", this.expr, this.options);
        }
        segments.push({ kind: "key", key: keyTok.value });
        changed = true;
        continue;
      }
      if (tok.type === "punct" && tok.value === "[") {
        this.next();
        if (this.peek().type === "punct" && this.peek().value === "*") {
          this.next();
          this.expectPunct("]");
          segments.push({ kind: "wildcard" });
          changed = true;
          continue;
        }
        const idx = this.parseOr();
        this.expectPunct("]");
        segments.push({ kind: "index", expr: idx });
        changed = true;
        continue;
      }
      break;
    }
    if (!changed) return node;
    if (node.kind === "path") return { ...node, segments };
    return { kind: "postfix", base: node, segments };
  }

  private matchPunct(value: string): boolean {
    const tok = this.peek();
    if (tok.type === "punct" && tok.value === value) {
      this.next();
      return true;
    }
    return false;
  }

  private parsePrimary(): TriggerExprNode {
    const tok = this.peek();
    if (tok.type === "number") {
      this.next();
      return { kind: "literal", value: Number(tok.value) };
    }
    if (tok.type === "string") {
      this.next();
      return { kind: "literal", value: tok.value };
    }
    if (tok.type === "punct" && tok.value === "(") {
      this.next();
      const inner = this.parseOr();
      this.expectPunct(")");
      return inner;
    }
    if (tok.type === "ident") {
      const word = tok.value;
      if (word === "true") {
        this.next();
        return { kind: "literal", value: true };
      }
      if (word === "false") {
        this.next();
        return { kind: "literal", value: false };
      }
      if (word === "null") {
        this.next();
        return { kind: "literal", value: null };
      }
      const after = this.tokens[this.pos + 1];
      if (after !== undefined && after.type === "punct" && after.value === "(") {
        return this.parseCall();
      }
      this.next();
      return { kind: "path", head: word, segments: [] };
    }
    fail(`无法解析的记号 "${tok.value || "表达式结束"}"`, this.expr, this.options);
  }

  private parseArgList(): TriggerExprNode[] {
    const args: TriggerExprNode[] = [];
    if (this.matchPunct(")")) return args;
    for (;;) {
      args.push(this.parseOr());
      if (this.matchPunct(")")) return args;
      this.expectPunct(",");
    }
  }

  private parseCall(): CallNode {
    const nameTok = this.next();
    const name = nameTok.value;
    if (!BUILTIN_NAMES.has(name)) {
      fail(`未知函数 "${name}"`, this.expr, this.options);
    }
    const builtin = name as BuiltinName;
    this.depth += 1;
    if (this.depth > MAX_QUANTIFIER_DEPTH) {
      fail(
        `集合量词/内建函数嵌套深度超过上限 ${MAX_QUANTIFIER_DEPTH}`,
        this.expr,
        this.options,
      );
    }
    this.expectPunct("(");
    try {
      if (
        builtin === "len" ||
        builtin === "floor" ||
        builtin === "ceil" ||
        builtin === "round" ||
        builtin === "abs" ||
        builtin === "last"
      ) {
        const args = this.parseArgList();
        if (args.length !== 1) {
          fail(`${builtin} 需要恰好 1 个参数，实际提供了 ${args.length} 个`, this.expr, this.options);
        }
        return { kind: "call", name: builtin, args };
      }
      if (builtin === "has_tag" || builtin === "has_ability" || builtin === "contains") {
        const args = this.parseArgList();
        if (args.length !== 2) {
          fail(`${builtin} 需要恰好 2 个参数，实际提供了 ${args.length} 个`, this.expr, this.options);
        }
        return { kind: "call", name: builtin, args };
      }
      if (builtin === "if") {
        const args = this.parseArgList();
        if (args.length !== 3) {
          fail(`if 需要恰好 3 个参数，实际提供了 ${args.length} 个`, this.expr, this.options);
        }
        return { kind: "call", name: builtin, args };
      }
      if (builtin === "min" || builtin === "max") {
        const args = this.parseArgList();
        if (args.length < 2) {
          fail(`${builtin} 需要至少 2 个参数，实际提供了 ${args.length} 个`, this.expr, this.options);
        }
        return { kind: "call", name: builtin, args };
      }
      const collection = this.parseOr();
      this.expectPunct(",");
      const cursorTok = this.next();
      if (cursorTok.type !== "ident") {
        fail(`${builtin} 需要量词游标名（形如 x => 条件）`, this.expr, this.options);
      }
      this.expectPunct("=>");
      const body = this.parseOr();
      if (builtin === "sum_where") {
        this.expectPunct(",");
        const value = this.parseOr();
        this.expectPunct(")");
        return { kind: "call", name: builtin, args: [collection], cursor: cursorTok.value, body, value };
      }
      this.expectPunct(")");
      return { kind: "call", name: builtin, args: [collection], cursor: cursorTok.value, body };
    } finally {
      this.depth -= 1;
    }
  }
}

function parseTriggerExpr(expr: string, options?: CompileOptions): TriggerExprNode {
  if (typeof expr !== "string" || expr.trim() === "") {
    fail("必须是非空字符串", typeof expr === "string" ? expr : String(expr), options);
  }
  const tokens = tokenize(expr, options);
  return new ExprParser(expr, tokens, options).parse();
}

// ---------------------------------------------------------------------------
// 求值
// ---------------------------------------------------------------------------

interface EvalItem {
  value: unknown;
  ownerRoot: unknown;
}

interface EvalResult {
  stream: boolean;
  items: EvalItem[];
}

interface InternalScope {
  world: unknown;
  characters: unknown;
  sys: unknown;
  bindings: Map<string, EvalItem>;
  primary: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function looksLikeCharacterRoot(v: unknown): boolean {
  return isPlainObject(v) && (Object.hasOwn(v, "cid") || Object.hasOwn(v, "has_tag") || Object.hasOwn(v, "vars"));
}

function toInternalScope(scope: TriggerEvalScope): InternalScope {
  const bindings = new Map<string, EvalItem>();
  for (const [key, value] of Object.entries(scope.bindings ?? {})) {
    const owner = scope.bindingOwners?.[key];
    bindings.set(key, {
      value,
      ownerRoot: owner !== undefined ? owner : looksLikeCharacterRoot(value) ? value : scope.world,
    });
  }
  return {
    world: scope.world,
    characters: scope.characters,
    sys: scope.sys,
    bindings,
    primary: scope.primary,
  };
}

type PreparedValue = EvalItem;

function prepareValue(node: unknown, ownerRoot: unknown, scope: InternalScope): PreparedValue {
  let cur = node;
  if (isPlainObject(cur) && (typeof cur["ref"] === "string" || typeof cur["active_when"] === "string")) {
    let active = true;
    try {
      active = isNodeActive(cur, { ownerRoot, worldRoot: scope.world });
    } catch {
      active = false;
    }
    if (!active) return { value: undefined, ownerRoot };
    if (typeof cur["ref"] === "string") {
      try {
        cur = resolveNodeOverlay(cur, { ownerRoot, worldRoot: scope.world }).resolved;
      } catch {
        return { value: undefined, ownerRoot };
      }
    }
  }
  if (isShellInstance(cur)) cur = cur.value;
  const nextOwner = looksLikeCharacterRoot(cur) ? cur : ownerRoot;
  return { value: cur, ownerRoot: nextOwner };
}

function readChild(item: EvalItem, key: string, scope: InternalScope): PreparedValue | undefined {
  const prepared = prepareValue(item.value, item.ownerRoot, scope);
  if (prepared.value === undefined || prepared.value === null) return undefined;
  if (Array.isArray(prepared.value)) {
    if (key === "length") return { value: prepared.value.length, ownerRoot: prepared.ownerRoot };
    return undefined;
  }
  if (!isPlainObject(prepared.value)) return undefined;
  if (!Object.hasOwn(prepared.value, key)) return undefined;
  const child = prepared.value[key];
  if (child === undefined) return undefined;
  return prepareValue(child, prepared.ownerRoot, scope);
}

function wildcardChildren(item: EvalItem, scope: InternalScope): EvalItem[] {
  const prepared = prepareValue(item.value, item.ownerRoot, scope);
  let list: unknown[];
  if (Array.isArray(prepared.value)) {
    list = prepared.value;
  } else if (isPlainObject(prepared.value)) {
    list = Object.entries(prepared.value)
      .filter(([key]) => !INSTANCE_META_KEYS.has(key))
      .map(([, value]) => value);
  } else {
    return [];
  }
  const out: EvalItem[] = [];
  for (const element of list) {
    const child = prepareValue(element, prepared.ownerRoot, scope);
    if (child.value === undefined) continue;
    out.push(child);
  }
  return out;
}

function finalizeItem(item: EvalItem, scope: InternalScope): unknown {
  return prepareValue(item.value, item.ownerRoot, scope).value;
}

function finalizeScalar(result: EvalResult, scope: InternalScope): unknown {
  if (result.stream) {
    // 通配路径恒返回数组（空集合 = []）；单元素集合也保持数组形态，避免 `[*]` 结果随元素数变型
    return result.items.map((item) => finalizeItem(item, scope));
  }
  const item = result.items[0];
  return item === undefined ? undefined : finalizeItem(item, scope);
}

function truthy(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") return value !== "";
  return true;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Number.NaN;
}

function toJsString(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function eqValues(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b) ? false : a === b;
  return a === b;
}

function compareValues(op: "<" | "<=" | ">" | ">=", a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    if (op === ">") return a > b;
    return a >= b;
  }
  if (typeof a === "string" && typeof b === "string") {
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    if (op === ">") return a > b;
    return a >= b;
  }
  return false;
}

function collectionItems(result: EvalResult, scope: InternalScope): EvalItem[] {
  if (result.stream) return result.items;
  const item = result.items[0];
  if (item === undefined) return [];
  const prepared = prepareValue(item.value, item.ownerRoot, scope);
  if (Array.isArray(prepared.value) || isPlainObject(prepared.value)) {
    return wildcardChildren(prepared, scope);
  }
  if (prepared.value === undefined || prepared.value === null) return [];
  return [prepared];
}

function collectionLength(result: EvalResult, scope: InternalScope): number {
  if (result.stream) return result.items.length;
  const item = result.items[0];
  if (item === undefined) return 0;
  const value = prepareValue(item.value, item.ownerRoot, scope).value;
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.length;
  if (isPlainObject(value)) return Object.keys(value).length;
  return 0;
}

/** 对象侧 TAG 名集合（`has_tag` 池优先；回退内容侧 `tags` 与 `attachtags - removetags`）。 */
function tagNamesOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (!isPlainObject(value)) return [];
  const names = new Set<string>();
  const unwrap = (raw: unknown): unknown => (isShellInstance(raw) ? raw.value : raw);
  const addRaw = (raw: unknown): void => {
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string") names.add(item);
        else if (isPlainObject(item) && typeof item["name"] === "string") names.add(item["name"]);
      }
    }
  };
  addRaw(unwrap(value["has_tag"]));
  addRaw(value["tags"]);
  const attachRaw = unwrap(value["attachtags"]);
  const removeRaw = unwrap(value["removetags"]);
  const removals = new Set<string>();
  if (Array.isArray(removeRaw)) {
    for (const item of removeRaw) {
      if (typeof item === "string") removals.add(item);
      else if (isPlainObject(item) && typeof item["name"] === "string") removals.add(item["name"]);
    }
  }
  if (Array.isArray(attachRaw)) {
    for (const item of attachRaw) {
      if (typeof item === "string" && !removals.has(item)) names.add(item);
      else if (isPlainObject(item) && typeof item["name"] === "string" && !removals.has(item["name"])) {
        names.add(item["name"]);
      }
    }
  }
  return [...names];
}

/** 角色能力名集合（`has_abilities` 池优先；回退 `attachabilities - removeabilities`）。 */
function abilityNamesOf(value: unknown): string[] {
  if (!isPlainObject(value)) return [];
  const names = new Set<string>();
  const unwrap = (raw: unknown): unknown => (isShellInstance(raw) ? raw.value : raw);
  const addRaw = (raw: unknown): void => {
    if (Array.isArray(raw)) {
      for (const item of raw) if (typeof item === "string") names.add(item);
    }
  };
  addRaw(unwrap(value["has_abilities"]));
  const attach = unwrap(value["attachabilities"]);
  const remove = unwrap(value["removeabilities"]);
  const removals = new Set<string>(Array.isArray(remove) ? remove.filter((item): item is string => typeof item === "string") : []);
  if (Array.isArray(attach)) {
    for (const item of attach) {
      if (typeof item === "string" && !removals.has(item)) names.add(item);
    }
  }
  return [...names];
}

function targetItems(result: EvalResult, scope: InternalScope): unknown[] {
  if (result.stream) return result.items.map((item) => finalizeItem(item, scope));
  const item = result.items[0];
  if (item === undefined) return [];
  const value = finalizeItem(item, scope);
  if (Array.isArray(value)) return value;
  return value === undefined ? [] : [value];
}

function evalSegments(initial: EvalResult, segments: readonly PathSegment[], scope: InternalScope): EvalResult {
  let stream = initial.stream;
  let items = initial.items;
  for (const segment of segments) {
    if (segment.kind === "key") {
      if (!stream) {
        const one = items[0]!;
        const child = readChild(one, segment.key, scope);
        items = [child ?? { value: undefined, ownerRoot: one.ownerRoot }];
      } else {
        const next: EvalItem[] = [];
        for (const one of items) {
          if (one.value === undefined) continue;
          const child = readChild(one, segment.key, scope);
          if (child !== undefined && child.value !== undefined) next.push(child);
        }
        items = next;
      }
      continue;
    }
    if (segment.kind === "wildcard") {
      const next: EvalItem[] = [];
      for (const one of items) {
        if (one.value === undefined) continue;
        next.push(...wildcardChildren(one, scope));
      }
      items = next;
      stream = true;
      continue;
    }
    // index
    const indexValue = finalizeScalar(evalNode(segment.expr, scope), scope);
    const applyIndex = (one: EvalItem): EvalItem | undefined => {
      const prepared = prepareValue(one.value, one.ownerRoot, scope);
      const base = prepared.value;
      if (Array.isArray(base)) {
        const idx = typeof indexValue === "number" ? indexValue : typeof indexValue === "string" && /^\d+$/.test(indexValue) ? Number(indexValue) : Number.NaN;
        if (!Number.isInteger(idx) || idx < 0 || idx >= base.length) return undefined;
        return prepareValue(base[idx], prepared.ownerRoot, scope);
      }
      if (isPlainObject(base)) {
        if (typeof indexValue !== "string" && typeof indexValue !== "number") return undefined;
        const key = String(indexValue);
        if (!Object.hasOwn(base, key)) return undefined;
        return prepareValue(base[key], prepared.ownerRoot, scope);
      }
      return undefined;
    };
    if (!stream) {
      const one = items[0]!;
      const child = applyIndex(one);
      items = [child ?? { value: undefined, ownerRoot: one.ownerRoot }];
    } else {
      const next: EvalItem[] = [];
      for (const one of items) {
        if (one.value === undefined) continue;
        const child = applyIndex(one);
        if (child !== undefined && child.value !== undefined) next.push(child);
      }
      items = next;
    }
  }
  return { stream, items };
}

function evalPathNode(node: PathNode, scope: InternalScope): EvalResult {
  let item: EvalItem;
  const bound = scope.bindings.get(node.head);
  if (bound !== undefined) {
    item = bound;
  } else if (node.head === "world") {
    item = { value: scope.world, ownerRoot: scope.world };
  } else if (node.head === "characters") {
    item = { value: scope.characters, ownerRoot: scope.world };
  } else if (node.head === "sys") {
    item = { value: scope.sys, ownerRoot: scope.world };
  } else {
    item = { value: undefined, ownerRoot: scope.world };
  }
  return evalSegments({ stream: false, items: [item] }, node.segments, scope);
}

function evalNode(node: TriggerExprNode, scope: InternalScope): EvalResult {
  switch (node.kind) {
    case "literal":
      return { stream: false, items: [{ value: node.value, ownerRoot: scope.world }] };
    case "path":
      return evalPathNode(node, scope);
    case "postfix":
      return evalSegments(evalNode(node.base, scope), node.segments, scope);
    case "unary": {
      const value = finalizeScalar(evalNode(node.operand, scope), scope);
      if (node.op === "!") {
        return { stream: false, items: [{ value: !truthy(value), ownerRoot: scope.world }] };
      }
      return { stream: false, items: [{ value: -toNumber(value), ownerRoot: scope.world }] };
    }
    case "binary": {
      if (node.op === "&&") {
        const left = finalizeScalar(evalNode(node.left, scope), scope);
        if (!truthy(left)) {
          return { stream: false, items: [{ value: false, ownerRoot: scope.world }] };
        }
        const right = finalizeScalar(evalNode(node.right, scope), scope);
        return { stream: false, items: [{ value: truthy(right), ownerRoot: scope.world }] };
      }
      if (node.op === "||") {
        const left = finalizeScalar(evalNode(node.left, scope), scope);
        if (truthy(left)) {
          return { stream: false, items: [{ value: true, ownerRoot: scope.world }] };
        }
        const right = finalizeScalar(evalNode(node.right, scope), scope);
        return { stream: false, items: [{ value: truthy(right), ownerRoot: scope.world }] };
      }
      const left = finalizeScalar(evalNode(node.left, scope), scope);
      const right = finalizeScalar(evalNode(node.right, scope), scope);
      let out: unknown;
      switch (node.op) {
        case "==":
          out = eqValues(left, right);
          break;
        case "!=":
          out = !eqValues(left, right);
          break;
        case "<":
        case "<=":
        case ">":
        case ">=":
          out = compareValues(node.op, left, right);
          break;
        case "+":
          if (typeof left === "string" || typeof right === "string") {
            out = toJsString(left) + toJsString(right);
          } else {
            out = toNumber(left) + toNumber(right);
          }
          break;
        case "-":
          out = toNumber(left) - toNumber(right);
          break;
        case "*":
          out = toNumber(left) * toNumber(right);
          break;
        case "/":
          out = toNumber(left) / toNumber(right);
          break;
        case "%":
          out = toNumber(left) % toNumber(right);
          break;
        default:
          out = undefined;
      }
      return { stream: false, items: [{ value: out, ownerRoot: scope.world }] };
    }
    case "call":
      return evalCall(node, scope);
  }
}

function evalCall(node: CallNode, scope: InternalScope): EvalResult {
  const valueOut = (value: unknown): EvalResult => ({
    stream: false,
    items: [{ value, ownerRoot: scope.world }],
  });
  switch (node.name) {
    case "len": {
      const arg = node.args[0]!;
      const result = evalNode(arg, scope);
      return valueOut(collectionLength(result, scope));
    }
    case "floor":
    case "ceil":
    case "round":
    case "abs": {
      const num = toNumber(finalizeScalar(evalNode(node.args[0]!, scope), scope));
      if (!Number.isFinite(num)) return valueOut(Number.NaN);
      if (node.name === "floor") return valueOut(Math.floor(num));
      if (node.name === "ceil") return valueOut(Math.ceil(num));
      if (node.name === "round") return valueOut(Math.round(num));
      return valueOut(Math.abs(num));
    }
    case "min":
    case "max": {
      const nums: number[] = [];
      for (const arg of node.args) {
        const num = toNumber(finalizeScalar(evalNode(arg, scope), scope));
        if (!Number.isFinite(num)) return valueOut(Number.NaN);
        nums.push(num);
      }
      return valueOut(node.name === "min" ? Math.min(...nums) : Math.max(...nums));
    }
    case "if": {
      const cond = truthy(finalizeScalar(evalNode(node.args[0]!, scope), scope));
      return evalNode(cond ? node.args[1]! : node.args[2]!, scope);
    }
    case "contains": {
      const list = finalizeScalar(evalNode(node.args[0]!, scope), scope);
      if (!Array.isArray(list)) return valueOut(false);
      const target = finalizeScalar(evalNode(node.args[1]!, scope), scope);
      const matched = list.some((entry) => {
        const scalar = isShellInstance(entry) ? entry.value : entry;
        return scalar === target;
      });
      return valueOut(matched);
    }
    case "last": {
      const result = evalNode(node.args[0]!, scope);
      if (result.stream) {
        if (result.items.length === 0) return valueOut(null);
        return { stream: false, items: [result.items[result.items.length - 1]!] };
      }
      const item = result.items[0];
      if (item === undefined) return valueOut(null);
      const prepared = prepareValue(item.value, item.ownerRoot, scope);
      if (!Array.isArray(prepared.value) || prepared.value.length === 0) return valueOut(null);
      return {
        stream: false,
        items: [{ value: prepared.value[prepared.value.length - 1], ownerRoot: prepared.ownerRoot }],
      };
    }
    case "has_tag":
    case "has_ability": {
      const target = evalNode(node.args[0]!, scope);
      const wanted = toJsString(finalizeScalar(evalNode(node.args[1]!, scope), scope));
      const values = targetItems(target, scope);
      let matched = false;
      if (node.name === "has_tag") {
        matched = values.some((value) => tagNamesOf(value).includes(wanted));
      } else {
        matched = values.some((value) => {
          const held = abilityNamesOf(value);
          return hasAllAbilities(new Set(held), [wanted]);
        });
      }
      return valueOut(matched);
    }
    case "all":
    case "any":
    case "count_where":
    case "sum_where": {
      const collection = collectionItems(evalNode(node.args[0]!, scope), scope);
      const cursor = node.cursor!;
      const body = node.body!;
      const childScopeFor = (item: EvalItem): InternalScope => {
        const bindings = new Map(scope.bindings);
        bindings.set(cursor, { value: item.value, ownerRoot: item.ownerRoot });
        return { ...scope, bindings };
      };
      if (node.name === "sum_where") {
        let total = 0;
        for (const item of collection) {
          const child = childScopeFor(item);
          const cond = truthy(finalizeScalar(evalNode(body, child), child));
          if (!cond) continue;
          const amount = toNumber(finalizeScalar(evalNode(node.value!, child), child));
          if (Number.isFinite(amount)) total += amount;
        }
        return valueOut(total);
      }
      if (node.name === "count_where") {
        let count = 0;
        for (const item of collection) {
          const child = childScopeFor(item);
          if (truthy(finalizeScalar(evalNode(body, child), child))) count += 1;
        }
        return valueOut(count);
      }
      if (node.name === "all") {
        for (const item of collection) {
          const child = childScopeFor(item);
          if (!truthy(finalizeScalar(evalNode(body, child), child))) return valueOut(false);
        }
        return valueOut(true);
      }
      for (const item of collection) {
        const child = childScopeFor(item);
        if (truthy(finalizeScalar(evalNode(body, child), child))) return valueOut(true);
      }
      return valueOut(false);
    }
  }
}

// ---------------------------------------------------------------------------
// 编译出口
// ---------------------------------------------------------------------------

const EXPR_CACHE = new Map<string, CompiledTriggerExpr>();
const TEMPLATE_CACHE = new Map<string, CompiledTriggerTemplate>();
const CACHE_LIMIT = 1024;

function cacheSet<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

/**
 * 编译 Trigger 表达式：语法校验 + 禁止骰子 + 量词嵌套深度校验。
 * 失败抛带表达式原文的明确错误；成功返回可复用求值闭包（同文本缓存）。
 */
export function compileTriggerExpr(expr: string, options?: CompileOptions): CompiledTriggerExpr {
  if (typeof expr !== "string" || expr.trim() === "") {
    fail("必须是非空字符串", typeof expr === "string" ? expr : String(expr), options);
  }
  const cached = EXPR_CACHE.get(expr);
  if (cached !== undefined) return cached;
  const ast = parseTriggerExpr(expr, options);
  const compiled: CompiledTriggerExpr = {
    expr,
    evaluate(scope: TriggerEvalScope): unknown {
      const internal = toInternalScope(scope);
      return finalizeScalar(evalNode(ast, internal), internal);
    },
    evaluateBoolean(scope: TriggerEvalScope): boolean {
      const internal = toInternalScope(scope);
      return truthy(finalizeScalar(evalNode(ast, internal), internal));
    },
  };
  AST_OF.set(compiled, ast);
  return cacheSet(EXPR_CACHE, expr, compiled);
}

/** 校验并编译表达式（未提供缓存对象的场景使用；语义与 compileTriggerExpr 一致）。 */
export function assertValidTriggerExpr(expr: string, atPath?: string): CompiledTriggerExpr {
  return compileTriggerExpr(expr, atPath !== undefined ? { atPath } : undefined);
}

// ---------------------------------------------------------------------------
// 模板插值
// ---------------------------------------------------------------------------

/** 值的人读字符串形态（`%` 主值与 `${expr}` 插值共用）：数组以「、」连接，对象取 name/id/value。 */
export function formatTriggerValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined && item !== null)
      .map((item) => formatTriggerValue(item))
      .filter((text) => text !== "")
      .join("、");
  }
  if (isPlainObject(value)) {
    if (Object.hasOwn(value, "value")) {
      const raw = isShellInstance(value) ? value.value : value["value"];
      if (raw !== value) return formatTriggerValue(raw);
    }
    if (typeof value["name"] === "string") return value["name"];
    if (typeof value["cid"] === "string") return value["cid"];
    if (typeof value["id"] === "string") return value["id"];
    return "";
  }
  return "";
}

type TemplatePart =
  | { kind: "literal"; text: string }
  | { kind: "expr"; compiled: CompiledTriggerExpr }
  | { kind: "primary" };

function parseTemplateText(template: string, options?: CompileOptions): TemplatePart[] {
  if (typeof template !== "string") fail("模板必须是字符串", String(template), options);
  const parts: TemplatePart[] = [];
  let literal = "";
  const flushLiteral = (): void => {
    if (literal !== "") {
      parts.push({ kind: "literal", text: literal });
      literal = "";
    }
  };
  let i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    if (ch === "$" && template[i + 1] === "{") {
      flushLiteral();
      let j = i + 2;
      let depth = 0;
      let end = -1;
      while (j < template.length) {
        const c = template[j]!;
        if (c === "{") depth += 1;
        else if (c === "}") {
          if (depth === 0) {
            end = j;
            break;
          }
          depth -= 1;
        }
        j += 1;
      }
      if (end < 0) fail("模板插值 ${...} 未闭合", template, options);
      const exprText = template.slice(i + 2, end);
      const compiled = compileTriggerExpr(exprText, {
        ...(options?.label !== undefined ? { label: options.label } : {}),
        ...(options?.atPath !== undefined ? { atPath: options.atPath } : {}),
      });
      parts.push({ kind: "expr", compiled });
      i = end + 1;
      continue;
    }
    if (ch === "%") {
      if (template[i + 1] === "%") {
        literal += "%";
        i += 2;
        continue;
      }
      flushLiteral();
      parts.push({ kind: "primary" });
      i += 1;
      continue;
    }
    literal += ch;
    i += 1;
  }
  flushLiteral();
  return parts;
}

/**
 * 编译模板插值：支持 `${expr}` 任意表达式与 `%` 主值简写（`%%` 为字面 `%`）。
 * 渲染时主值优先取显式 `primary` 参数，其次取作用域 `primary`。
 */
export function compileTriggerTemplate(template: string, options?: CompileOptions): CompiledTriggerTemplate {
  if (typeof template !== "string") fail("模板必须是字符串", String(template), options);
  const cached = TEMPLATE_CACHE.get(template);
  if (cached !== undefined) return cached;
  const parts = parseTemplateText(template, options);
  const compiled: CompiledTriggerTemplate = {
    raw: template,
    render(scope: TriggerEvalScope, primary?: unknown): string {
      let out = "";
      const primaryValue = primary !== undefined ? primary : scope.primary;
      for (const part of parts) {
        if (part.kind === "literal") {
          out += part.text;
        } else if (part.kind === "primary") {
          out += formatTriggerValue(primaryValue);
        } else {
          out += formatTriggerValue(part.compiled.evaluate(scope));
        }
      }
      return out;
    },
  };
  return cacheSet(TEMPLATE_CACHE, template, compiled);
}

/** 渲染模板（便捷出口；同模板命中编译缓存）。 */
export function renderTriggerTemplate(
  template: string,
  scope: TriggerEvalScope,
  primary?: unknown,
): string {
  return compileTriggerTemplate(template).render(scope, primary);
}

// ---------------------------------------------------------------------------
// 等值连接键提取（跨轴剪枝依据）
// ---------------------------------------------------------------------------

/** 跨轴等值连接键：`a.x == b.y`（两侧均为绑定游标上的简单键路径）。 */
export interface TriggerEqualityJoin {
  leftVar: string;
  leftPath: string[];
  rightVar: string;
  rightPath: string[];
}

function simpleBindingPath(
  node: TriggerExprNode,
  bindingVars: ReadonlySet<string>,
): { var: string; path: string[] } | null {
  if (node.kind !== "path") return null;
  if (!bindingVars.has(node.head)) return null;
  const path: string[] = [];
  for (const segment of node.segments) {
    if (segment.kind !== "key") return null;
    path.push(segment.key);
  }
  return { var: node.head, path };
}

function collectFromConjuncts(
  node: TriggerExprNode,
  bindingVars: ReadonlySet<string>,
  out: TriggerEqualityJoin[],
): void {
  if (node.kind === "binary" && node.op === "&&") {
    collectFromConjuncts(node.left, bindingVars, out);
    collectFromConjuncts(node.right, bindingVars, out);
    return;
  }
  if (node.kind === "binary" && node.op === "==") {
    const left = simpleBindingPath(node.left, bindingVars);
    const right = simpleBindingPath(node.right, bindingVars);
    if (left === null || right === null) return;
    if (left.var === right.var) return;
    out.push({ leftVar: left.var, leftPath: left.path, rightVar: right.var, rightPath: right.path });
  }
}

/**
 * 从一条条件表达式的顶层合取（`&&` 链）中提取跨绑定轴等值连接键
 * （只取必然成立的正向合取项：`||`/`!`/函数体内不提取，避免误剪枝）。
 */
export function collectEqualityJoins(
  compiled: CompiledTriggerExpr,
  bindingVars: ReadonlySet<string>,
): TriggerEqualityJoin[] {
  const ast = AST_OF.get(compiled);
  if (ast === undefined) return [];
  const out: TriggerEqualityJoin[] = [];
  collectFromConjuncts(ast, bindingVars, out);
  return out;
}

/** 等值键归一化（`undefined`/`null` 同键；其余按 JSON 形态）。 */
export function equalityKeyOf(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "number" && Number.isNaN(value)) return "number:NaN";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    return `${typeof value}:${String(value)}`;
  }
  try {
    return `json:${JSON.stringify(value)}`;
  } catch {
    return `raw:${String(value)}`;
  }
}

/**
 * 在单个绑定值上按键路径取值（供绑定元组等值键剪枝；与表达式路径同一套
 * `ref`/`active_when`/末端外壳语义）。
 */
export function evaluateKeyPath(
  value: unknown,
  path: readonly string[],
  roots: TriggerRoots,
  ownerRoot?: unknown,
): unknown {
  const scope: InternalScope = {
    world: roots.world,
    characters: roots.characters,
    sys: roots.sys,
    bindings: new Map(),
    primary: undefined,
  };
  const owner = ownerRoot !== undefined ? ownerRoot : looksLikeCharacterRoot(value) ? value : roots.world;
  let item: EvalItem = { value, ownerRoot: owner };
  for (const key of path) {
    const child = readChild(item, key, scope);
    if (child === undefined) return undefined;
    item = child;
  }
  return finalizeItem(item, scope);
}
