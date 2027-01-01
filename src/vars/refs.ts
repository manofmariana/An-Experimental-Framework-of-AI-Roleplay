/**
 * 结构化实体超链接（ref）纯逻辑（禁 IO/LLM/server/truth/application/agents/scheduler，审计守护）。
 *
 * - 稳定路径语法校验：仅允许 `world.*` 或同根相对路径，禁止 `characters.*` 跨角色引用，
 *   严格禁止裸数字下标（如 `skills[0]` / `.0.`）与通配 `[*]`，仅允许 map 键路径或 `[id=...]` 寻址。
 * - 最大引用深度（MAX_REF_DEPTH = 4）与环检测。
 * - Overlay 深合并：非末端普通容器递归合并，末端外壳（含 `value`）或数组直接以实例覆盖，
 *   `active_when` 实例覆盖基底否则继承，`tags`/`detags`/`extend_tags` 合并溯源且不丢失基底规则。
 * - 纯展示文案 `${path}` 只读插值：不可见或空值替换为空串，数组以顿号连接。
 */
import {
  appendTagChainsExact,
  normalizeTagExtend,
  type TagChains,
  type TagExtendInput,
  type TagExtendRule,
} from "../tags/evaluate.js";

export const MAX_REF_DEPTH = 4;

export type RefPathSegment =
  | { kind: "key"; key: string }
  | { kind: "idLookup"; key: string; id: string };

export interface ParsedRefPath {
  root: "world" | "self_root";
  segments: readonly RefPathSegment[];
  raw: string;
}

export interface RefResolveContext {
  ownerRoot: unknown;
  worldRoot?: unknown;
}

export interface DisplayInterpolateOptions {
  resolvePath: (exprPath: string) => { visible: boolean; value: unknown };
}

const ID_LOOKUP_RE = /^([^[\]]+)\[id=([^\]]+)\]$/;
const DISPLAY_PLACEHOLDER_RE = /\$\{([A-Za-z0-9_.\u4e00-\u9fff[\]-]+)\}/g;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isTerminalShell(v: unknown): v is Record<string, unknown> {
  return isPlainObject(v) && Object.hasOwn(v, "value");
}

/**
 * 解析并校验稳定 ref 路径：
 * - `world.` 开头 → `root = "world"`；
 * - 禁止 `characters.` 跨角色引用；其余为 `root = "self_root"`；
 * - 禁止裸数字下标（`[0]` / `.0.`）与通配 `[*]`；允许 `key` 或 `arrayKey[id=someId]`；
 * - 至少包含 1 个段。
 */
export function parseRefPath(raw: string): ParsedRefPath {
  if (typeof raw !== "string") {
    throw new Error("ref 路径必须是字符串");
  }
  if (raw.trim() === "" || raw !== raw.trim()) {
    throw new Error(`ref 路径 "${raw}" 不能为空或包含首尾空白`);
  }
  if (raw === "characters" || raw.startsWith("characters.")) {
    throw new Error(`ref 路径 "${raw}" 禁止跨角色引用（characters.*），仅允许 world.* 或同根相对路径`);
  }
  if (raw === "events" || raw.startsWith("events.") || raw === "lores" || raw.startsWith("lores.")) {
    throw new Error(`ref 路径 "${raw}" 不能指向内容根 "${raw.split(".")[0]}"`);
  }

  let root: "world" | "self_root";
  let rest: string;
  if (raw === "world") {
    throw new Error(`ref 路径 "${raw}" 缺少根内段，至少需要 1 个路径段`);
  } else if (raw.startsWith("world.")) {
    root = "world";
    rest = raw.slice("world.".length);
  } else {
    root = "self_root";
    rest = raw;
  }

  const parts = rest.split(".");
  if (parts.length === 0 || parts.some((p) => p === "")) {
    throw new Error(`ref 路径 "${raw}" 含空路径段`);
  }

  const segments: RefPathSegment[] = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      throw new Error(`ref 路径 "${raw}" 禁止使用裸数字下标 "${part}"，请改用 map 键或 [id=...] 寻址`);
    }
    if (part === "*") {
      throw new Error(`ref 路径 "${raw}" 禁止使用通配符 "*"`);
    }
    if (part.includes("[") || part.includes("]")) {
      const m = ID_LOOKUP_RE.exec(part);
      if (m === null) {
        throw new Error(
          `ref 路径 "${raw}" 含非法下标段 "${part}"（禁止数字下标或通配，仅允许 arrayKey[id=someId]）`,
        );
      }
      const key = m[1]!;
      const id = m[2]!;
      if (/^\d+$/.test(key) || key === "*") {
        throw new Error(`ref 路径 "${raw}" 含非法数组键 "${key}"`);
      }
      if (id.trim() === "") {
        throw new Error(`ref 路径 "${raw}" 的 [id=...] 不能为空`);
      }
      segments.push({ kind: "idLookup", key, id });
    } else {
      segments.push({ kind: "key", key: part });
    }
  }

  if (segments.length === 0) {
    throw new Error(`ref 路径 "${raw}" 至少需要包含 1 个段`);
  }
  return { root, segments, raw };
}

/** 校验 ref 路径合法性（带路径定位上下文）。 */
export function assertValidRefPath(raw: string, atPath?: string): ParsedRefPath {
  try {
    return parseRefPath(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (atPath !== undefined && atPath !== "") {
      throw new Error(`${detail}（位于 "${atPath}"）`);
    }
    throw error;
  }
}

function canonicalRefKey(parsed: ParsedRefPath): string {
  const segText = parsed.segments
    .map((s) => (s.kind === "key" ? s.key : `${s.key}[id=${s.id}]`))
    .join(".");
  return `${parsed.root}:${segText}`;
}

function matchElementId(element: unknown, targetId: string): boolean {
  if (!isPlainObject(element)) return false;
  const idField = element["id"];
  if (idField === targetId) return true;
  if (isPlainObject(idField) && idField["value"] === targetId) return true;
  return false;
}

/** 按已解析 ref 路径读取目标实体；找不到返回 undefined。 */
export function resolveRefTarget(parsed: ParsedRefPath, ctx: RefResolveContext): unknown {
  let cur: unknown = parsed.root === "world" ? ctx.worldRoot : ctx.ownerRoot;
  for (const seg of parsed.segments) {
    if (!isPlainObject(cur)) return undefined;
    if (seg.kind === "key") {
      cur = cur[seg.key];
    } else {
      const arr = cur[seg.key];
      if (!Array.isArray(arr)) return undefined;
      cur = arr.find((el) => matchElementId(el, seg.id));
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** 严格版 ref 目标读取：找不到立即抛错。 */
export function resolveRefTargetStrict(parsed: ParsedRefPath, ctx: RefResolveContext): unknown {
  const target = resolveRefTarget(parsed, ctx);
  if (target === undefined) {
    throw new Error(`ref 目标不存在："${parsed.raw}"`);
  }
  return target;
}

function parseTagChainsSafe(raw: unknown): TagChains {
  if (!Array.isArray(raw)) return [];
  const out: TagChains = [];
  for (const item of raw) {
    if (!Array.isArray(item)) continue;
    if (item.every((tag): tag is string => typeof tag === "string" && tag.length > 0)) {
      out.push([...item]);
    }
  }
  return out;
}

function mergeTagChainsOverlay(baseRaw: unknown, instRaw: unknown): TagChains {
  const base = parseTagChainsSafe(baseRaw);
  const inst = parseTagChainsSafe(instRaw);
  return appendTagChainsExact(base, inst);
}

function parseDetagsSafe(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function mergeDetagsOverlay(baseRaw: unknown, instRaw: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of [...parseDetagsSafe(baseRaw), ...parseDetagsSafe(instRaw)]) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function parseExtendTagsSafe(raw: unknown): TagExtendRule[] {
  if (raw === undefined || raw === null) return [];
  try {
    return normalizeTagExtend(raw as TagExtendInput);
  } catch {
    return [];
  }
}

function mergeExtendTagsOverlay(baseRaw: unknown, instRaw: unknown): TagExtendRule[] {
  const out: TagExtendRule[] = [];
  const seen = new Set<string>();
  for (const rule of [...parseExtendTagsSafe(baseRaw), ...parseExtendTagsSafe(instRaw)]) {
    const key = JSON.stringify([rule.when, rule.add]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ when: [...rule.when], add: [...rule.add] });
  }
  return out;
}

function stripRefKey(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "ref") continue;
    out[k] = v;
  }
  return out;
}

const OVERLAY_META_KEYS = new Set(["tags", "detags", "extend_tags", "ref", "active_when"]);

function mergeOverlayObjects(
  baseObj: Record<string, unknown>,
  instObj: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, baseVal] of Object.entries(baseObj)) {
    if (OVERLAY_META_KEYS.has(key)) continue;
    if (Object.hasOwn(instObj, key)) {
      const instVal = instObj[key];
      if (
        isPlainObject(baseVal) &&
        isPlainObject(instVal) &&
        !isTerminalShell(baseVal) &&
        !isTerminalShell(instVal)
      ) {
        out[key] = mergeOverlayObjects(baseVal, instVal);
      } else {
        out[key] = instVal;
      }
    } else {
      out[key] = baseVal;
    }
  }

  for (const [key, instVal] of Object.entries(instObj)) {
    if (OVERLAY_META_KEYS.has(key)) continue;
    if (!Object.hasOwn(baseObj, key)) {
      out[key] = instVal;
    }
  }

  if (typeof instObj["active_when"] === "string") {
    out["active_when"] = instObj["active_when"];
  } else if (typeof baseObj["active_when"] === "string") {
    out["active_when"] = baseObj["active_when"];
  }

  const mergedTags = mergeTagChainsOverlay(baseObj["tags"], instObj["tags"]);
  if (mergedTags.length > 0 || (isTerminalShell(out) && Array.isArray(baseObj["tags"]))) {
    out["tags"] = mergedTags;
  }

  const mergedDetags = mergeDetagsOverlay(baseObj["detags"], instObj["detags"]);
  if (mergedDetags.length > 0) {
    out["detags"] = mergedDetags;
  }

  const mergedExtend = mergeExtendTagsOverlay(baseObj["extend_tags"], instObj["extend_tags"]);
  if (mergedExtend.length > 0) {
    out["extend_tags"] = mergedExtend;
  }

  return out;
}

/**
 * 展开节点的 ref 引用链并按 Overlay 语义深合并基底与实例：
 * - 非普通对象或无字符串 `ref`：原样返回 `{ resolved: node, refChain: [] }`；
 * - 环检测与最大深度（默认 MAX_REF_DEPTH = 4）检测：违规立即抛明确错误；
 * - 目标缺失时安全回退（去掉无法解析的 `ref`、保留实例自身字段）。
 */
export function resolveNodeOverlay(
  node: unknown,
  ctx: RefResolveContext,
  options?: { maxDepth?: number; visited?: ReadonlySet<string> },
): { resolved: unknown; refChain: string[] } {
  const maxDepth = options?.maxDepth ?? MAX_REF_DEPTH;
  const initialVisited = new Set<string>(options?.visited);

  const step = (
    cur: unknown,
    depth: number,
    visited: Set<string>,
    trail: string[],
  ): { resolved: unknown; refChain: string[] } => {
    if (!isPlainObject(cur) || typeof cur["ref"] !== "string") {
      return { resolved: cur, refChain: [] };
    }
    const refRaw = cur["ref"];
    const parsed = parseRefPath(refRaw);
    const cycleKey = canonicalRefKey(parsed);
    if (visited.has(cycleKey)) {
      throw new Error(`ref 引用成环：${[...trail, refRaw].join(" -> ")}`);
    }
    const nextDepth = depth + 1;
    if (nextDepth > maxDepth) {
      throw new Error(`ref 引用深度超过上限 ${maxDepth}：${[...trail, refRaw].join(" -> ")}`);
    }

    const nextVisited = new Set(visited);
    nextVisited.add(cycleKey);

    const target = resolveRefTarget(parsed, ctx);
    if (!isPlainObject(target)) {
      return { resolved: stripRefKey(cur), refChain: [] };
    }

    const baseRes = step(target, nextDepth, nextVisited, [...trail, refRaw]);
    const baseObj = isPlainObject(baseRes.resolved) ? baseRes.resolved : {};
    const merged = mergeOverlayObjects(baseObj, cur);
    return {
      resolved: merged,
      refChain: [refRaw, ...baseRes.refChain],
    };
  };

  return step(node, 0, initialVisited, []);
}

function formatInterpolatedValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined && item !== null)
      .map((item) => {
        if (isPlainObject(item) && typeof item["name"] === "string") {
          return item["name"];
        }
        return String(item);
      })
      .join("、");
  }
  return "";
}

/**
 * 纯展示文案只读插值：
 * 识别 `${path}`，调用 `options.resolvePath(path)`；
 * 仅当 `visible === true` 且值非 `null`/`undefined` 时输出字符串（数组以「、」连接），否则替换为空串。
 */
export function interpolateDisplayText(text: string, options: DisplayInterpolateOptions): string {
  if (!text.includes("${")) return text;
  return text.replace(DISPLAY_PLACEHOLDER_RE, (_full, exprPath: string) => {
    const res = options.resolvePath(exprPath);
    if (!res.visible || res.value === undefined || res.value === null) {
      return "";
    }
    return formatInterpolatedValue(res.value);
  });
}
