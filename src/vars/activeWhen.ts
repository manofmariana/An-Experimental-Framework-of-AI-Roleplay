/**
 * 条目级条件激活（active_when）纯逻辑（禁 IO/LLM/server/truth/application/agents/scheduler，审计守护）。
 *
 * - 编译与校验确定性无骰子布尔表达式（复用 shared/formula.ts，含骰子立即拒装，轻量缓存）。
 * - 支持点分路径与 `[id=...]` 寻址变量：`self.*`（相对本条目）、`owner.*`（属主根）、
 *   `world.*`（世界根）、无前缀相对路径（先查 `selfNode` 再查 `ownerRoot`）。
 * - 严格 fail-closed 语义：依赖变量未取到标量（undefined/null/非有限数/非标量）或求值异常
 *   一律返回 `false`。
 * - `isNodeActive`：若节点带 `ref`，先经 `resolveNodeOverlay` 展开基底，再与声明侧 `declActiveWhen`
 *   取逻辑与求值。
 */
import { compileFormula, type CompiledFormula, type FormulaValue } from "../shared/formula.js";
import { resolveNodeOverlay, type RefResolveContext } from "./refs.js";

export interface ActiveWhenScope {
  selfNode?: unknown;
  ownerRoot: unknown;
  sourceRoot?: unknown;
  worldRoot?: unknown;
}

const CACHE_LIMIT = 512;
const COMPILE_CACHE = new Map<string, CompiledFormula>();
const SCOPED_CACHE = new Map<string, CompiledFormula>();

const ID_SEG_RE = /^([^[\]]+)\[id=([^\]]+)\]$/;
const NEXT_SEG_RE = /^\.([A-Za-z0-9_\u4e00-\u9fff-]+(?:\[id=[^\]]+\])?)/;
const HEAD_SEG_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[id=[^\]]+\])?/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function chooseAliasPrefix(expr: string): string {
  let prefix = "__aw_";
  while (expr.includes(prefix)) {
    prefix += "_";
  }
  return prefix;
}

function rewriteActiveWhenExpr(expr: string): {
  rewritten: string;
  variables: string[];
  pathToAlias: Map<string, string>;
} {
  const prefix = chooseAliasPrefix(expr);
  const pathToAlias = new Map<string, string>();
  const variables: string[] = [];
  let out = "";
  let i = 0;

  const aliasFor = (path: string): string => {
    let alias = pathToAlias.get(path);
    if (alias === undefined) {
      alias = `${prefix}${variables.length}`;
      pathToAlias.set(path, alias);
      variables.push(path);
    }
    return alias;
  };

  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }

    // 字符串字面量：原样透传（保留内部转义）
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < expr.length) {
        const c = expr[j]!;
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === quote) {
          j++;
          break;
        }
        j++;
      }
      out += expr.slice(i, j);
      i = j;
      continue;
    }

    const rest = expr.slice(i);

    // 数字或 NdM 骰子字面量：原样透传交给 formula.ts 处理
    const numMatch = /^(?:\d+(?:\.\d+)?(?:d\d+)?|\.\d+)/.exec(rest);
    if (numMatch !== undefined && numMatch !== null) {
      out += numMatch[0];
      i += numMatch[0].length;
      continue;
    }

    // 标识符 / 点分路径
    const headMatch = HEAD_SEG_RE.exec(rest);
    if (headMatch !== null) {
      let consumed = headMatch[0].length;
      let hasDotOrBracket = headMatch[0].includes("[");

      for (;;) {
        const tail = expr.slice(i + consumed);
        const segMatch = NEXT_SEG_RE.exec(tail);
        if (segMatch === null) break;
        const segText = segMatch[1]!;
        // 禁止裸数字段（如 a.0），交给 formula.ts 报语法错
        if (/^\d+$/.test(segText)) break;
        consumed += segMatch[0].length;
        hasDotOrBracket = true;
      }

      const fullToken = expr.slice(i, i + consumed);
      let afterWs = i + consumed;
      while (afterWs < expr.length && /\s/.test(expr[afterWs]!)) afterWs++;
      const followedByParen = expr[afterWs] === "(";

      if (!hasDotOrBracket) {
        if (
          fullToken === "true" ||
          fullToken === "false" ||
          /^d\d+$/.test(fullToken) ||
          followedByParen
        ) {
          out += fullToken;
        } else {
          out += aliasFor(fullToken);
        }
      } else if (followedByParen) {
        // 点分函数调用非法，原样保留让 formula.ts 报语法错
        out += fullToken;
      } else {
        out += aliasFor(fullToken);
      }
      i += consumed;
      continue;
    }

    out += ch;
    i++;
  }

  return { rewritten: out, variables, pathToAlias };
}

function wrapCompiledFormula(
  expr: string,
  inner: CompiledFormula,
  variables: readonly string[],
  pathToAlias: ReadonlyMap<string, string>,
): CompiledFormula {
  const translateScope = (scope: Record<string, FormulaValue>): Record<string, FormulaValue> => {
    const mapped: Record<string, FormulaValue> = {};
    for (const path of variables) {
      if (Object.hasOwn(scope, path)) {
        mapped[pathToAlias.get(path)!] = scope[path]!;
      }
    }
    return mapped;
  };
  return {
    expr,
    variables: [...variables],
    hasDice: inner.hasDice,
    evaluate: (scope, roll) => inner.evaluate(translateScope(scope), roll),
    evaluateValue: (scope, roll) => inner.evaluateValue(translateScope(scope), roll),
  };
}

/**
 * 编译带作用域路径（`self.*` / `owner.*` / `source.*` / `world.*` 及无前缀相对路径）的公式。
 * allowDice = false（默认）时拒绝含骰子表达式；allowDice = true 允许 roll/NdM 骰子表达式。
 */
export function compileScopedFormula(
  expr: string,
  options?: { allowDice?: boolean; atPath?: string; label?: string },
): CompiledFormula {
  const allowDice = options?.allowDice === true;
  const label = options?.label ?? (allowDice ? "状态公式" : "active_when");
  const loc = options?.atPath !== undefined && options.atPath !== "" ? `（位于 "${options.atPath}"）` : "";
  if (typeof expr !== "string" || expr.trim() === "") {
    throw new Error(`${label} 表达式必须是非空字符串${loc}`);
  }
  const cache = allowDice ? SCOPED_CACHE : COMPILE_CACHE;
  const cached = cache.get(expr);
  if (cached !== undefined) return cached;

  const { rewritten, variables, pathToAlias } = rewriteActiveWhenExpr(expr);
  let inner: CompiledFormula;
  try {
    inner = compileFormula(rewritten);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} 编译失败${loc}：${detail}（原表达式：${expr}）`);
  }
  if (!allowDice && inner.hasDice) {
    throw new Error(`${label} 必须是确定性无骰子公式，禁止包含骰子${loc}（表达式：${expr}）`);
  }

  const compiled = wrapCompiledFormula(expr, inner, variables, pathToAlias);
  if (cache.size >= CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(expr, compiled);
  return compiled;
}

/**
 * 编译 `active_when` 条件表达式（支持 `self.*` / `owner.*` / `world.*` 及无前缀点分路径）。
 * 含骰子表达式或语法错误立即抛出明确错误。
 */
export function compileActiveWhen(expr: string, atPath?: string): CompiledFormula {
  return compileScopedFormula(expr, {
    allowDice: false,
    ...(atPath !== undefined ? { atPath } : {}),
    label: "active_when",
  });
}

/** 校验 `active_when` 字段必须是合法非空无骰子条件表达式。 */
export function assertValidActiveWhen(expr: unknown, atPath?: string): string {
  const loc = atPath !== undefined && atPath !== "" ? `（位于 "${atPath}"）` : "";
  if (typeof expr !== "string") {
    throw new Error(`active_when 必须是字符串${loc}`);
  }
  compileActiveWhen(expr, atPath);
  return expr;
}

function matchElementId(element: unknown, targetId: string): boolean {
  if (!isPlainObject(element)) return false;
  const idField = element["id"];
  if (idField === targetId) return true;
  if (isPlainObject(idField) && idField["value"] === targetId) return true;
  return false;
}

function readFromRoot(root: unknown, segments: readonly string[], ctx: RefResolveContext): FormulaValue | undefined {
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === undefined || cur === null) return undefined;
    if (isPlainObject(cur) && typeof cur["ref"] === "string") {
      cur = resolveNodeOverlay(cur, ctx).resolved;
    }
    if (!isPlainObject(cur)) return undefined;
    const idMatch = ID_SEG_RE.exec(seg);
    if (idMatch !== null) {
      const arr = cur[idMatch[1]!];
      if (!Array.isArray(arr)) return undefined;
      cur = arr.find((el) => matchElementId(el, idMatch[2]!));
    } else {
      cur = cur[seg];
    }
  }
  if (isPlainObject(cur) && Object.hasOwn(cur, "value")) {
    cur = cur["value"];
  }
  if (typeof cur === "number") return Number.isFinite(cur) ? cur : undefined;
  if (typeof cur === "string" || typeof cur === "boolean") return cur;
  return undefined;
}

export function readScopedVariable(varPath: string, scope: ActiveWhenScope): FormulaValue | undefined {
  const ctx: RefResolveContext = { ownerRoot: scope.ownerRoot, worldRoot: scope.worldRoot };
  if (varPath.startsWith("self.")) {
    const segs = varPath.slice("self.".length).split(".");
    return readFromRoot(scope.selfNode, segs, ctx);
  }
  if (varPath.startsWith("owner.")) {
    const segs = varPath.slice("owner.".length).split(".");
    return readFromRoot(scope.ownerRoot, segs, ctx);
  }
  if (varPath.startsWith("source.")) {
    const segs = varPath.slice("source.".length).split(".");
    return readFromRoot(scope.sourceRoot, segs, ctx);
  }
  if (varPath.startsWith("world.")) {
    const segs = varPath.slice("world.".length).split(".");
    return readFromRoot(scope.worldRoot, segs, ctx);
  }
  const segs = varPath.split(".");
  if (scope.selfNode !== undefined && scope.selfNode !== scope.ownerRoot) {
    const fromSelf = readFromRoot(scope.selfNode, segs, ctx);
    if (fromSelf !== undefined) return fromSelf;
  }
  return readFromRoot(scope.ownerRoot, segs, ctx);
}

/**
 * 求值 `active_when` 条件表达式（严格 fail-closed）：
 * 任意依赖变量未取到标量或求值抛错均返回 `false`。
 */
export function evalActiveWhen(expr: string, scope: ActiveWhenScope): boolean {
  try {
    const compiled = compileActiveWhen(expr);
    const evalScope: Record<string, FormulaValue> = {};
    for (const varPath of compiled.variables) {
      const val = readScopedVariable(varPath, scope);
      if (val === undefined) return false;
      evalScope[varPath] = val;
    }
    const raw = compiled.evaluateValue(evalScope);
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw !== 0;
    return false;
  } catch {
    return false;
  }
}

/**
 * 判定节点是否激活：
 * - 若节点带 `ref`，先通过 `resolveNodeOverlay` 展开继承基底的字段与 `active_when`；
 * - 实例侧 `active_when` 与声明侧 `declActiveWhen` 同时存在时取逻辑与；
 * - 均无条件时返回 `true`。
 */
export function isNodeActive(
  node: unknown,
  scope: Omit<ActiveWhenScope, "selfNode">,
  declActiveWhen?: string,
): boolean {
  let effectiveNode = node;
  if (isPlainObject(node) && typeof node["ref"] === "string") {
    effectiveNode = resolveNodeOverlay(node, {
      ownerRoot: scope.ownerRoot,
      worldRoot: scope.worldRoot,
    }).resolved;
  }

  const instActiveWhen =
    isPlainObject(effectiveNode) && typeof effectiveNode["active_when"] === "string"
      ? effectiveNode["active_when"]
      : undefined;

  const conditions: string[] = [];
  if (instActiveWhen !== undefined) conditions.push(instActiveWhen);
  if (declActiveWhen !== undefined && declActiveWhen !== instActiveWhen) {
    conditions.push(declActiveWhen);
  }
  if (conditions.length === 0) return true;

  const fullScope: ActiveWhenScope = {
    selfNode: effectiveNode,
    ownerRoot: scope.ownerRoot,
    worldRoot: scope.worldRoot,
  };
  return conditions.every((cond) => evalActiveWhen(cond, fullScope));
}
