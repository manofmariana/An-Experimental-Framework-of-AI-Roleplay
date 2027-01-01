/**
 * 声明式渲染引擎（纯逻辑）：模板 × 占位符目录 × RenderHost（投影层实现）→ ChatMessage[]。
 *
 * 渲染规则：
 * - 静态段原样输出；渲染后 content 为空的模块整条丢弃；懒求值——未引用的占位符不取数
 *   （host.entries/host.vars 只在渲染到该占位符时调用）。
 * - 程序组装类条目段（source 在场）：遍历投影层供给的条目集，逐条目渲染
 *   （{<source>.content} = 条目扁平文本、{<source>.owner} = 属主 CID），条目间按
 *   separator（缺省 "\n"）拼接，空渲染条目整条丢弃。条目携带过滤结果
 *   （SourceEntry.filter）时按 status 走放行/不放行侧、按 matched/unmatched
 *   匹配分支（双约束优先于单约束，不放行侧 content 给空）；未携带 = 恒放行侧、matched/unmatched 均空集。
 *   identity 条目的注入值过 host.renderIdentity 身份替换后处理（统一后处理出口；
 *   模板静态文本不过；条目段 identity:false = 关闭本段身份过滤）。
 * - 落盘四根条目段（source 缺省）：条目内全部路径的路由链归并为一棵遍历树（公共前缀
 *   共享、[*] 差异点产生子循环，轴序 = 首次出现序）。逐实例：pass 模板全部路径调用逐
 *   末端过 evaluateTagFilter → 全部放行 = 放行侧、任一不放行 = 不放行侧；分支匹配 =
 *   pass+fail 两缺省模板全部路径的 matched 并集（排序去重）与 unmatched 并集（剔除 matched 后排序去重），
 *   双约束优先于单约束（声明序首条命中），未命中走该侧缺省模板；渲染选中模板时不放行路径给空串。map 遍历轴上的 `[*].key` 输出当前动态
 *   键名（与同段其余路径共用实例，不参与 TAG 过滤）。无外层预绑定时首位轴实例间按
 *   separator、更深轴按 merge（缺省 = separator）拼接；存在外层预绑定（sortBy 切片或
 *   per-placeholder 融合）时切片间按 separator、切片内部剩余未绑定轴间按 merge 拼接。
 *   events 根的 string 末端值过 host.renderIdentity 身份替换后处理（cid 模式；GM 该模式
 *   = @ID 原文；条目段 identity:false 同样关闭）——事件注入文本写入时定型，读取侧只有
 *   这一层后处理；其余根（lores/characters/world）的值不做身份替换。
 * - 遍历模式（traversal）：
 *   - per-entry（缺省）：按段序独立渲染，各落盘条目段可独立配置 sortBy 切片排序；
 *   - per-placeholder：将首个至末个条目段之间的主体按外层切片（组装源条目 / sortBy
 *     排序切片 / 无 sortBy 时的首位轴实例）融合渲染，切片内非空段以 "\n" 拼接、全空切片
 *     丢弃，切片间按首个条目段的 separator 拼接；首尾静态段作为整体前缀/后缀只输出一次。
 * - 自下而上切片排序（sortBy）：沿排序轴枚举实例元组，各排序键经 evaluateTagFilter
 *   过滤后按 number/string（缺省自动推断）稳定排序，缺失或未放行键在 asc/desc 下均排末尾。
 * - 有声明无实例的路径 = 放行侧空内容（无 TAG 恒通过），不产生 matched / unmatched；空渲染实例
 *   （无实例/不放行侧缺省空模板）在轴拼接处整条丢弃——与组装源空条目丢弃同口径。
 */
import type { ChatMessage } from "../llm/chatPort.js";
import {
  evaluateTagFilter,
  type FilterResult,
  type FilterStatus,
  type ReaderScope,
  type TagChains,
} from "../tags/evaluate.js";
import { isNodeActive } from "../vars/activeWhen.js";
import { interpolateDisplayText, resolveNodeOverlay, type RefResolveContext } from "../vars/refs.js";
import type { DeclNode, VarsTemplate } from "../vars/template.js";
import { INSTANCE_META_KEYS, isTerminalInstance } from "../vars/tree.js";
import {
  axesOfChain,
  extractPathCalls,
  inferSortKeyType,
  normalizeSortSpec,
  parseRoutingChain,
  type AssembledSource,
  type ChainAxis,
  type ContentRoot,
  type PlaceholderCatalog,
  type PlaceholderEntry,
  type PlaceholderEntrySegment,
  type PlaceholderSegment,
  type PlaceholderSide,
  type PlaceholderSortDir,
  type PlaceholderSortKey,
  type PlaceholderSortSpec,
  type PlaceholderSortType,
  type RoutingChain,
} from "./placeholders.js";
import type { PromptTemplate } from "./template.js";

// ---------------------------------------------------------------------------
// RenderHost（投影层供给接口；application 实现，agents 经本类型消费）
// ---------------------------------------------------------------------------

/** 读者（取数范围限定 + TAG 过滤对象侧的基准）。 */
export type ReaderRef = { kind: "character"; cid: string } | { kind: "gm" } | { kind: "prose" };

/** 身份替换模式：cid = 事件 @CID 体系；refs = 正文 [[称呼|@CID]] 指称体系。 */
export type IdentityMode = "cid" | "refs";

/** 程序组装类条目（投影层已组装的扁平文本）。 */
export interface SourceEntry {
  /** 条目扁平文本（{<source>.content}） */
  content: string;
  /** 属主 CID（{<source>.owner}；无属主 = 空串） */
  owner?: string | undefined;
  /** 身份替换标记：注入值过 renderIdentity 后处理（缺省 = 不过） */
  identity?: IdentityMode | undefined;
  /**
   * 逐条目 TAG 过滤结果（投影层在抓取后求值并随条目供给；缺省 = 恒放行、matched/unmatched 均空集）。
   * 携带时引擎按 status 走放行/不放行侧、按 matched/unmatched 匹配分支（与落盘根同口径：
   * 不放行侧 content 给空）。
   */
  filter?: { status: FilterStatus; matched: string[]; unmatched: string[] } | undefined;
}

/** TAG 过滤上下文（读者唯一，全源共用）。 */
export interface VarsFilter {
  scope: ReaderScope;
}

/** 落盘四根视图（读者范围内的四根实例 + 声明 + 过滤上下文；四大内容根同构供给）。 */
export interface VarsView {
  /** 档内变量模板（world/characters 声明侧解析基准；机检已过） */
  template: VarsTemplate;
  /** 世界变量树实例根（含 time 系统分支） */
  world: unknown;
  /** 读者范围内的角色变量树（cid → vars 实例根；键序 = 渲染序，调用方排序） */
  characters: Readonly<Record<string, unknown>>;
  /** 事件根实例（元素 = {id, t, seq, kind, location?, content} 全末端外壳） */
  events: readonly unknown[];
  /** lore 根实例（多世界书映射：bookId → {id, content, order?, enabled?}[] 全末端外壳） */
  lores: Readonly<Record<string, readonly unknown[]>>;
  filter: VarsFilter;
}

/** 投影层供给接口（逐调用现算；引擎只感知本接口）。 */
export interface RenderHost {
  readonly reader: ReaderRef;
  /** 读者展示名（activation 错误标签用；character = 角色名） */
  readonly readerLabel: string;
  /** 程序组装类条目集（按 source 懒取） */
  entries(source: AssembledSource): SourceEntry[];
  /** 落盘四根视图（仅无 source 的落盘类占位符被引用时调用） */
  vars(): VarsView;
  /** 身份替换后处理（组装层统一出口；identity 条目与 events 根 string 末端经过） */
  renderIdentity(text: string, mode: IdentityMode): string;
}

// ---------------------------------------------------------------------------
// 入口：模板 × 目录 × host → ChatMessage[]
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{\{(\w+)\}\}/g;

/** 渲染模板为消息数组（每模块一条；空模块整条丢弃；未知占位符由 validateTemplate 拦截）。 */
export function renderPrompt(
  template: PromptTemplate,
  catalog: PlaceholderCatalog,
  host: RenderHost,
): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const mod of template.modules) {
    const content = mod.content.replace(PLACEHOLDER_RE, (match: string, name: string) => {
      const entry = catalog[name];
      if (entry === undefined) return match; // 模板加载/保存校验已拦截，防御保留原文
      return renderPlaceholder(entry, host);
    });
    if (content.trim().length === 0) continue; // 空模块整条丢弃
    messages.push({ role: mod.role, content });
  }
  return messages;
}

/** 渲染一个占位符：按 traversal 选择 per-entry 独立渲染或 per-placeholder 切片融合。 */
function renderPlaceholder(entry: PlaceholderEntry, host: RenderHost): string {
  const seenRefs = new Set<string>();
  const traversal = entry.traversal ?? "per-entry";
  if (traversal === "per-placeholder") {
    return renderPerPlaceholder(entry, host, seenRefs);
  }
  const parts: string[] = [];
  for (const segment of entry.segments) {
    if (segment.kind === "static") {
      parts.push(segment.text);
      continue;
    }
    parts.push(renderPerEntrySegment(entry, segment, host, seenRefs));
  }
  return parts.join("");
}

function renderPerEntrySegment(
  entry: PlaceholderEntry,
  segment: PlaceholderEntrySegment,
  host: RenderHost,
  seenRefs: Set<string>,
): string {
  if (entry.source !== undefined) return renderFlatSegment(entry.source, segment, host.entries(entry.source), host);
  const view = host.vars();
  if (segment.sortBy !== undefined) {
    const tuples = sortedTuplesForSpec(segment.sortBy, view, {
      activeOnly: segment.activeOnly !== false,
      expandRef: segment.expandRef !== false,
    });
    const separator = segment.separator ?? "\n";
    return tuples
      .map((tuple) => renderVarsSegment(segment, view, host, tuple, seenRefs))
      .filter((text) => text.trim().length > 0)
      .join(separator);
  }
  return renderVarsSegment(segment, view, host, undefined, seenRefs);
}

// ---------------------------------------------------------------------------
// 程序组装类（扁平条目集）
// ---------------------------------------------------------------------------

function renderFlatSegment(
  source: AssembledSource,
  segment: PlaceholderEntrySegment,
  entries: readonly SourceEntry[],
  host: RenderHost,
): string {
  // 空渲染条目（不放行侧缺省空模板等）整条丢弃，不留下悬空的拼接符
  return entries
    .map((entry) => renderFlatEntry(source, segment, entry, host))
    .filter((text) => text.trim().length > 0)
    .join(segment.separator ?? "\n");
}

function sameSet(expected: readonly string[], actual: readonly string[]): boolean {
  return expected.length === actual.length && expected.every((t, i) => t === actual[i]);
}

/** 汇总 matched（排序去重）与 unmatched（去重、剔除 matched 后排序）。 */
function normalizeBranchSets(
  rawMatched: readonly string[],
  rawUnmatched: readonly string[],
): { matched: string[]; unmatched: string[] } {
  const matched = [...new Set(rawMatched)].sort();
  const matchedSet = new Set(matched);
  const unmatched = [...new Set(rawUnmatched)].filter((t) => !matchedSet.has(t)).sort();
  return { matched, unmatched };
}

/**
 * 从一侧分支中按优先级挑选模板（传入 matched/unmatched 须已排序去重）：
 * 1. 双约束（tokens 与 unmatched 同时定义）且均精确相等的首条分支；
 * 2. 单约束（仅定义其一）且对应集合精确相等的声明序首条分支；
 * 3. 该侧缺省 template（缺省侧返回空串）。
 */
function pickBranch(
  sideSpec: PlaceholderSide | undefined,
  matched: readonly string[],
  unmatched: readonly string[],
): string {
  const branches = sideSpec?.branches ?? [];
  const dualHit = branches.find(
    (b) =>
      b.tokens !== undefined &&
      b.unmatched !== undefined &&
      sameSet(b.tokens, matched) &&
      sameSet(b.unmatched, unmatched),
  );
  if (dualHit !== undefined) return dualHit.template;
  const singleHit = branches.find(
    (b) =>
      (b.tokens !== undefined && b.unmatched === undefined && sameSet(b.tokens, matched)) ||
      (b.unmatched !== undefined && b.tokens === undefined && sameSet(b.unmatched, unmatched)),
  );
  if (singleHit !== undefined) return singleHit.template;
  return sideSpec?.template ?? "";
}

function renderFlatEntry(
  source: AssembledSource,
  segment: PlaceholderEntrySegment,
  entry: SourceEntry,
  host: RenderHost,
): string {
  // 条目携带过滤结果时按 status 选侧、按 matched/unmatched 匹配分支（与落盘根同一判定形）；
  // 未携带 = 恒放行侧、matched/unmatched 均空集
  const side = entry.filter?.status === "fail" ? "fail" : "pass";
  const { matched, unmatched } =
    entry.filter !== undefined
      ? normalizeBranchSets(entry.filter.matched, entry.filter.unmatched)
      : { matched: [], unmatched: [] };
  const sideSpec = side === "pass" ? segment.pass : segment.fail;
  const text = pickBranch(sideSpec, matched, unmatched);
  const identityOff = segment.identity === false; // 条目段级「关闭身份过滤」
  return text.replace(new RegExp(`\\{${source}\\.(content|owner)\\}`, "g"), (_m, path: string) => {
    if (path === "owner") return entry.owner ?? "";
    // 不放行侧路径调用给空（与落盘根同口径）
    if (side === "fail") return "";
    return entry.identity !== undefined && !identityOff ? host.renderIdentity(entry.content, entry.identity) : entry.content;
  });
}

// ---------------------------------------------------------------------------
// per-placeholder 融合渲染 + 自下而上切片排序（sortBy）
// ---------------------------------------------------------------------------

/** 渲染单个切片主体（middle 内各段）：至少一个条目段非空时保留输出，否则整片丢弃。 */
function renderMiddleSlice(
  middle: readonly PlaceholderSegment[],
  renderEntrySeg: (segment: PlaceholderEntrySegment) => string,
): string {
  const parts: string[] = [];
  let hasNonEmptyEntry = false;
  for (const seg of middle) {
    if (seg.kind === "static") {
      parts.push(seg.text);
      continue;
    }
    const text = renderEntrySeg(seg);
    if (text.trim().length > 0) {
      hasNonEmptyEntry = true;
      parts.push(text);
    }
  }
  if (!hasNonEmptyEntry) return "";
  return parts.join("\n");
}

function renderPerPlaceholder(entry: PlaceholderEntry, host: RenderHost, seenRefs: Set<string>): string {
  const segments = entry.segments;
  const firstIdx = segments.findIndex((s) => s.kind === "entry");
  if (firstIdx === -1) {
    return segments.map((s) => (s as { kind: "static"; text: string }).text).join("");
  }
  let lastIdx = firstIdx;
  for (let i = segments.length - 1; i > firstIdx; i--) {
    if (segments[i]!.kind === "entry") {
      lastIdx = i;
      break;
    }
  }

  const leadingText = segments
    .slice(0, firstIdx)
    .map((s) => (s as { kind: "static"; text: string }).text)
    .join("");
  const trailingText = segments
    .slice(lastIdx + 1)
    .map((s) => (s as { kind: "static"; text: string }).text)
    .join("");
  const middle = segments.slice(firstIdx, lastIdx + 1);
  const firstEntrySeg = middle[0] as PlaceholderEntrySegment;
  const separator = firstEntrySeg.separator ?? "\n";

  let bodyText: string;
  if (entry.source !== undefined) {
    const source = entry.source;
    bodyText = host
      .entries(source)
      .map((e) => renderMiddleSlice(middle, (seg) => renderFlatEntry(source, seg, e, host)))
      .filter((text) => text.trim().length > 0)
      .join(separator);
  } else {
    const view = host.vars();
    const entrySegs = middle.filter((s): s is PlaceholderEntrySegment => s.kind === "entry");
    const outerWalkOpts: WalkOptions = {
      activeOnly: !entrySegs.some((s) => s.activeOnly === false),
      expandRef: entrySegs.some((s) => s.expandRef !== false),
    };
    const renderSlice = (tuple?: Readonly<Record<string, string>>): string => {
      const sliceBaseRefs = new Set(seenRefs);
      const sliceCollectedRefs = new Set<string>();
      const sliceText = renderMiddleSlice(middle, (seg) => {
        const segSeenRefs = new Set(sliceBaseRefs);
        const rendered = renderVarsSegment(seg, view, host, tuple, segSeenRefs);
        for (const refKey of segSeenRefs) {
          if (!sliceBaseRefs.has(refKey)) sliceCollectedRefs.add(refKey);
        }
        return rendered;
      });
      if (sliceText.trim().length > 0) {
        for (const refKey of sliceCollectedRefs) seenRefs.add(refKey);
      }
      return sliceText;
    };
    if (entry.sortBy !== undefined) {
      const tuples = sortedTuplesForSpec(entry.sortBy, view, outerWalkOpts);
      bodyText = tuples
        .map((tuple) => renderSlice(tuple))
        .filter((text) => text.trim().length > 0)
        .join(separator);
    } else {
      const firstAxis = firstAxisOfSegments(entrySegs);
      if (firstAxis === null) {
        bodyText = renderSlice();
      } else {
        bodyText = enumerateAxis(firstAxis, {}, view, outerWalkOpts)
          .map((value) => renderSlice({ [firstAxis.id]: value }))
          .filter((text) => text.trim().length > 0)
          .join(separator);
      }
    }
  }

  return `${leadingText}${bodyText}${trailingText}`;
}

/** 融合段集的首位轴（机检已保证无 sortBy 时一致；取首个含轴段的首位轴；全部无轴 = null）。 */
function firstAxisOfSegments(segments: readonly PlaceholderEntrySegment[]): ChainAxis | null {
  for (const segment of segments) {
    for (const chain of chainsOfSegment(segment)) {
      const axes = axesOfChain(chain);
      if (axes.length > 0) return axes[0]!;
    }
  }
  return null;
}

/** 按 sortBy 排序轴从左到右枚举实际存在的全部实例元组。 */
function enumerateSortTuples(
  sortAxes: readonly ChainAxis[],
  view: VarsView,
  walkOpts: WalkOptions,
): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  function walk(index: number, binding: Record<string, string>): void {
    if (index === sortAxes.length) {
      out.push(binding);
      return;
    }
    const axis = sortAxes[index]!;
    for (const value of enumerateAxis(axis, binding, view, walkOpts)) {
      walk(index + 1, { ...binding, [axis.id]: value });
    }
  }
  walk(0, {});
  return out;
}

type SortKeyValue =
  | { missing: true }
  | { missing: false; num: number }
  | { missing: false; str: string };

function extractSortKeyValue(
  chain: RoutingChain,
  type: PlaceholderSortType,
  tuple: Record<string, string>,
  view: VarsView,
  walkOpts: WalkOptions,
): SortKeyValue {
  const res = resolvePathResult(chain, tuple, view, walkOpts);
  if (res.status !== "pass" || res.terminal === undefined || res.terminal === null) {
    return { missing: true };
  }
  if (type === "number") {
    const n =
      typeof res.terminal === "number"
        ? res.terminal
        : typeof res.terminal === "string" && res.terminal.trim() === ""
          ? Number.NaN
          : Number(res.terminal);
    if (!Number.isFinite(n)) return { missing: true };
    return { missing: false, num: n };
  }
  return { missing: false, str: stringifyTerminal(res.terminal) };
}

/** 对实例元组执行经 TAG 过滤的稳定多键排序（缺失或不可见键恒排末尾）。 */
function sortTuples(
  tuples: readonly Record<string, string>[],
  sortKeys: readonly PlaceholderSortKey[],
  view: VarsView,
  walkOpts: WalkOptions,
): Record<string, string>[] {
  const prepared = sortKeys.map((key) => {
    const chain = parseRoutingChain(key.path);
    return {
      chain,
      type: key.type ?? inferSortKeyType(chain, view.template),
      dir: (key.dir ?? "asc") as PlaceholderSortDir,
    };
  });
  const indexed = tuples.map((tuple, origIndex) => ({
    tuple,
    origIndex,
    vals: prepared.map((pk) => extractSortKeyValue(pk.chain, pk.type, tuple, view, walkOpts)),
  }));
  indexed.sort((a, b) => {
    for (let i = 0; i < prepared.length; i++) {
      const va = a.vals[i]!;
      const vb = b.vals[i]!;
      if (va.missing && vb.missing) continue;
      if (va.missing) return 1;
      if (vb.missing) return -1;
      const pk = prepared[i]!;
      let cmp: number;
      if ("num" in va && "num" in vb) {
        cmp = va.num - vb.num;
      } else {
        cmp = (va as { missing: false; str: string }).str.localeCompare((vb as { missing: false; str: string }).str);
      }
      if (cmp !== 0) return pk.dir === "desc" ? -cmp : cmp;
    }
    return a.origIndex - b.origIndex;
  });
  return indexed.map((item) => item.tuple);
}

function sortedTuplesForSpec(
  spec: PlaceholderSortSpec,
  view: VarsView,
  walkOpts: WalkOptions,
): Record<string, string>[] {
  const sortKeys = normalizeSortSpec(spec);
  if (sortKeys.length === 0) return [];
  const sortAxes = axesOfChain(parseRoutingChain(sortKeys[0]!.path));
  return sortTuples(enumerateSortTuples(sortAxes, view, walkOpts), sortKeys, view, walkOpts);
}

// ---------------------------------------------------------------------------
// 落盘四根：遍历树归并 + 逐末端 TAG 过滤
// ---------------------------------------------------------------------------

interface WalkOptions {
  activeOnly: boolean;
  expandRef: boolean;
  dedupeRef?: boolean | undefined;
  seenRefs?: ReadonlySet<string> | undefined;
}

interface VarsRenderCtx {
  segment: PlaceholderEntrySegment;
  view: VarsView;
  host: RenderHost;
  separator: string;
  merge: string;
  hasPrebound: boolean;
  walkOpts: WalkOptions;
  seenRefs: Set<string>;
}

/** 收集条目段全部路由链（pass/fail 缺省模板 + 各侧分支模板；按出现序去重）。 */
function chainsOfSegment(segment: PlaceholderEntrySegment): RoutingChain[] {
  const texts = [segment.pass.template, segment.fail?.template ?? ""];
  for (const side of [segment.pass, segment.fail] as const) {
    for (const branch of side?.branches ?? []) texts.push(branch.template);
  }
  const paths = [...new Set(texts.flatMap(extractPathCalls))];
  return paths.map(parseRoutingChain);
}

/** 归并轴序（全部链的 [*] 轴按首次出现序去重——公共前缀共享、差异点产子循环）。 */
function mergedAxes(chains: readonly RoutingChain[]): ChainAxis[] {
  const out: ChainAxis[] = [];
  const seen = new Set<string>();
  for (const chain of chains) {
    for (const axis of axesOfChain(chain)) {
      if (seen.has(axis.id)) continue;
      seen.add(axis.id);
      out.push(axis);
    }
  }
  return out;
}

/**
 * 渲染落盘根条目段：prebound 给出时外层轴已绑定（sortBy 切片或 per-placeholder 融合），
 * 剩余未绑定轴在切片内部按原次序递归展开，并以 merge（缺省 = separator）拼接。
 */
function renderVarsSegment(
  segment: PlaceholderEntrySegment,
  view: VarsView,
  host: RenderHost,
  prebound?: Readonly<Record<string, string>>,
  seenRefs: Set<string> = new Set<string>(),
): string {
  const chains = chainsOfSegment(segment);
  let axes = mergedAxes(chains);
  const binding: Record<string, string> = prebound !== undefined ? { ...prebound } : {};
  if (prebound !== undefined) {
    axes = axes.filter((a) => !(a.id in binding));
  }
  const separator = segment.separator ?? "\n";
  const walkOpts: WalkOptions = {
    activeOnly: segment.activeOnly !== false,
    expandRef: segment.expandRef !== false,
    dedupeRef: segment.dedupeRef === true,
    seenRefs,
  };
  const ctx: VarsRenderCtx = {
    segment,
    view,
    host,
    separator,
    merge: segment.merge ?? separator,
    hasPrebound: prebound !== undefined,
    walkOpts,
    seenRefs,
  };
  return renderLevel(0, axes, binding, ctx);
}

function renderLevel(
  index: number,
  axes: readonly ChainAxis[],
  binding: Record<string, string>,
  ctx: VarsRenderCtx,
): string {
  if (index === axes.length) return renderInstance(binding, ctx);
  const axis = axes[index]!;
  const parts = enumerateAxis(axis, binding, ctx.view, {
    activeOnly: ctx.walkOpts.activeOnly,
    expandRef: ctx.walkOpts.expandRef,
  })
    .map((value) => renderLevel(index + 1, axes, { ...binding, [axis.id]: value }, ctx))
    // 空渲染实例（不放行侧缺省空模板等）整条丢弃，不留下悬空的拼接符——与组装源同口径
    .filter((text) => text.trim().length > 0);
  const joiner = ctx.hasPrebound || index > 0 ? ctx.merge : ctx.separator;
  return parts.join(joiner);
}

/** 链段具体化：把已绑定轴位的 "*" 替换为实例值。 */
function concreteSegs(segs: readonly string[], root: ContentRoot, binding: Record<string, string>): string[] {
  return segs.map((seg, i) => (seg === "*" ? binding[`${root}:${segs.slice(0, i + 1).join(".")}`]! : seg));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stripRefKey(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "ref") continue;
    out[k] = v;
  }
  return out;
}

function makeDedupeKey(refRaw: string, ownerKey: string): string {
  return refRaw.startsWith("world.") ? refRaw : `${ownerKey}:${refRaw}`;
}

/** 重复引用去重折叠：仅保留实例自身字段、基底 name/id 标识与有效元槽，其余仅来自基底的长文本字段不重复展开。 */
function foldOverlayForDedupe(fullResolved: unknown, instObj: Record<string, unknown>): Record<string, unknown> {
  const baseObj = isPlainObject(fullResolved) ? fullResolved : {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(instObj)) {
    if (INSTANCE_META_KEYS.has(key)) continue;
    out[key] = val;
  }
  for (const idKey of ["id", "name"] as const) {
    if (!Object.hasOwn(instObj, idKey) && Object.hasOwn(baseObj, idKey)) {
      out[idKey] = baseObj[idKey];
    }
  }
  if (typeof baseObj["active_when"] === "string") {
    out["active_when"] = baseObj["active_when"];
  }
  if (Array.isArray(baseObj["tags"])) {
    out["tags"] = baseObj["tags"];
  }
  if (Array.isArray(baseObj["detags"])) {
    out["detags"] = baseObj["detags"];
  }
  if (Array.isArray(baseObj["extend_tags"]) || isPlainObject(baseObj["extend_tags"])) {
    out["extend_tags"] = baseObj["extend_tags"];
  }
  return out;
}

function safeResolveOverlay(
  node: Record<string, unknown>,
  ctx: RefResolveContext,
): { resolved: unknown; refChain: string[] } {
  try {
    return resolveNodeOverlay(node, ctx);
  } catch {
    return { resolved: stripRefKey(node), refChain: [] };
  }
}

function safeIsNodeActive(
  node: unknown,
  ownerRoot: unknown,
  worldRoot: unknown,
  declActiveWhen?: string,
): boolean {
  if (isTerminalInstance(node) && declActiveWhen === undefined) return true;
  try {
    return isNodeActive(node, { ownerRoot, worldRoot }, declActiveWhen);
  } catch {
    return false;
  }
}

function stepDecl(decl: DeclNode | undefined, seg: string): DeclNode | undefined {
  if (decl === undefined || decl.kind === "terminal") return undefined;
  if (decl.kind === "container") return decl.children[seg];
  return decl.element;
}

function resolveNodeStep(
  node: unknown,
  decl: DeclNode | undefined,
  ownerRoot: unknown,
  ownerKey: string,
  view: VarsView,
  opts: WalkOptions,
  expandedRefKeys: string[],
): { node: unknown; inactive: boolean } {
  if (node === undefined || node === null) {
    return { node, inactive: false };
  }
  const declActiveWhen = decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
  if (!isPlainObject(node) || isTerminalInstance(node)) {
    if (opts.activeOnly && declActiveWhen !== undefined && !isTerminalInstance(node)) {
      if (!safeIsNodeActive(node, ownerRoot, view.world, declActiveWhen)) {
        return { node: undefined, inactive: true };
      }
    }
    return { node, inactive: false };
  }

  let effectiveForCheck: unknown = node;
  let effectiveForRead: unknown = node;
  if (typeof node["ref"] === "string") {
    if (!opts.expandRef) {
      effectiveForCheck = stripRefKey(node);
      effectiveForRead = effectiveForCheck;
    } else {
      const overlay = safeResolveOverlay(node, { ownerRoot, worldRoot: view.world });
      effectiveForCheck = overlay.resolved;
      const dedupeKey = overlay.refChain.length > 0 ? makeDedupeKey(overlay.refChain[0]!, ownerKey) : undefined;
      if (opts.dedupeRef === true && dedupeKey !== undefined && opts.seenRefs?.has(dedupeKey)) {
        effectiveForRead = foldOverlayForDedupe(overlay.resolved, node);
      } else {
        effectiveForRead = overlay.resolved;
        if (opts.dedupeRef === true && dedupeKey !== undefined) {
          expandedRefKeys.push(dedupeKey);
        }
      }
    }
  }

  if (opts.activeOnly && !safeIsNodeActive(effectiveForCheck, ownerRoot, view.world, declActiveWhen)) {
    return { node: undefined, inactive: true };
  }
  return { node: effectiveForRead, inactive: false };
}

interface WalkOutcome {
  inst: unknown;
  ownerRoot: unknown;
  ownerKey: string;
  selfNode: unknown;
  decl: DeclNode | undefined;
  expandedRefKeys: string[];
  inactive: boolean;
}

/** 实例侧下行（支持沿途 ref 展开、dedupeRef 折叠、active_when 激活判定与 selfNode 维护）。 */
function walkInstanceDetail(
  view: VarsView,
  root: ContentRoot,
  concrete: readonly string[],
  opts: WalkOptions,
): WalkOutcome {
  let inst: unknown;
  let rest: readonly string[];
  let ownerRoot: unknown;
  let ownerKey: string;
  let decl: DeclNode | undefined;
  let isDirectory = false;

  switch (root) {
    case "events":
      inst = view.events;
      rest = concrete.slice(1);
      ownerKey = "events";
      break;
    case "lores":
      inst = view.lores;
      rest = concrete.slice(1);
      ownerKey = "lores";
      break;
    case "characters":
      if (concrete.length === 1) {
        inst = view.characters; // 根记录本身（cid 轴枚举用）
        rest = [];
        ownerKey = "characters";
        isDirectory = true;
      } else {
        const cid = concrete[1]!;
        inst = view.characters[cid];
        rest = concrete.slice(2);
        ownerRoot = inst;
        ownerKey = `characters.${cid}`;
        decl = view.template.character;
      }
      break;
    default:
      inst = view.world;
      rest = concrete.slice(1);
      ownerRoot = view.world;
      ownerKey = "world";
      decl = view.template.world;
  }

  const expandedRefKeys: string[] = [];
  let selfNode: unknown;

  if (!isDirectory && (root === "characters" || root === "world")) {
    const step0 = resolveNodeStep(inst, decl, ownerRoot, ownerKey, view, opts, expandedRefKeys);
    if (step0.inactive) {
      return { inst: undefined, ownerRoot, ownerKey, selfNode: undefined, decl, expandedRefKeys, inactive: true };
    }
    inst = step0.node;
    if (root === "characters") ownerRoot = inst;
    if (isPlainObject(inst) && !isTerminalInstance(inst)) {
      selfNode = inst;
    }
  }

  for (const seg of rest) {
    if (typeof inst !== "object" || inst === null || isTerminalInstance(inst)) {
      return { inst: undefined, ownerRoot, ownerKey, selfNode, decl, expandedRefKeys, inactive: false };
    }
    if (!Array.isArray(inst) && INSTANCE_META_KEYS.has(seg)) {
      return { inst: undefined, ownerRoot, ownerKey, selfNode, decl, expandedRefKeys, inactive: false };
    }
    decl = stepDecl(decl, seg);
    inst = (inst as Record<string, unknown>)[seg];
    if (inst === undefined) {
      return { inst: undefined, ownerRoot, ownerKey, selfNode, decl, expandedRefKeys, inactive: false };
    }
    if (root === "characters" || root === "world") {
      const step = resolveNodeStep(inst, decl, ownerRoot, ownerKey, view, opts, expandedRefKeys);
      if (step.inactive) {
        return { inst: undefined, ownerRoot, ownerKey, selfNode, decl, expandedRefKeys, inactive: true };
      }
      inst = step.node;
      if (isPlainObject(inst) && !isTerminalInstance(inst)) {
        selfNode = inst;
      }
    }
  }

  return { inst, ownerRoot, ownerKey, selfNode, decl, expandedRefKeys, inactive: false };
}

/** 枚举轴实例值：跳过 INSTANCE_META_KEYS 与休眠节点（activeOnly !== false 时）。 */
function enumerateAxis(
  axis: ChainAxis,
  binding: Record<string, string>,
  view: VarsView,
  opts: WalkOptions = { activeOnly: true, expandRef: true },
): string[] {
  if (axis.root === "characters" && axis.prefix.length === 2) {
    const keys: string[] = [];
    for (const cid of Object.keys(view.characters)) {
      if (INSTANCE_META_KEYS.has(cid)) continue;
      const charNode = view.characters[cid];
      if (opts.activeOnly) {
        const check = resolveNodeStep(charNode, view.template.character, charNode, `characters.${cid}`, view, opts, []);
        if (check.inactive) continue;
      }
      keys.push(cid);
    }
    return keys;
  }

  const parent = concreteSegs(axis.prefix.slice(0, -1), axis.root, binding);
  const outcome = walkInstanceDetail(view, axis.root, parent, opts);
  if (outcome.inactive || outcome.inst === undefined) return [];
  const inst = outcome.inst;
  const checkChild = (child: unknown, childDecl: DeclNode | undefined): boolean => {
    if (!opts.activeOnly) return true;
    return !resolveNodeStep(child, childDecl, outcome.ownerRoot, outcome.ownerKey, view, opts, []).inactive;
  };

  if (Array.isArray(inst)) {
    const childDecl =
      outcome.decl !== undefined && (outcome.decl.kind === "array" || outcome.decl.kind === "map")
        ? outcome.decl.element
        : undefined;
    const out: string[] = [];
    for (let i = 0; i < inst.length; i++) {
      if (checkChild(inst[i], childDecl)) out.push(String(i));
    }
    return out;
  }
  if (isPlainObject(inst) && !isTerminalInstance(inst)) {
    const out: string[] = [];
    for (const key of Object.keys(inst)) {
      if (INSTANCE_META_KEYS.has(key)) continue;
      if (checkChild(inst[key], stepDecl(outcome.decl, key))) out.push(key);
    }
    return out;
  }
  return [];
}

const DISPLAY_ID_SEG_RE = /^([^\[\]]+)\[id=([^\]]+)\]$/;
const DISPLAY_INDEX_SEG_RE = /^([^\[\]]+)\[(\d+)\]$/;

function matchElementId(element: unknown, targetId: string): boolean {
  if (!isPlainObject(element)) return false;
  const idField = element["id"];
  if (idField === targetId) return true;
  if (isPlainObject(idField) && idField["value"] === targetId) return true;
  return false;
}

/** 解析 `${self.*}` / `${owner.*}` / `${world.*}` 展示插值路径并按同一读者 TAG 严格过滤。 */
function resolveDisplayExprPath(
  exprPath: string,
  selfNode: unknown,
  ownerRoot: unknown,
  view: VarsView,
  opts: WalkOptions,
): { visible: boolean; value: unknown } {
  let cur: unknown;
  let restPath: string;
  let exprOwnerRoot: unknown;
  let curDecl: DeclNode | undefined;

  if (exprPath.startsWith("self.")) {
    cur = selfNode;
    restPath = exprPath.slice("self.".length);
    exprOwnerRoot = ownerRoot;
  } else if (exprPath.startsWith("owner.")) {
    cur = ownerRoot;
    restPath = exprPath.slice("owner.".length);
    exprOwnerRoot = ownerRoot;
    curDecl = ownerRoot === view.world ? view.template.world : view.template.character;
  } else if (exprPath.startsWith("world.")) {
    cur = view.world;
    restPath = exprPath.slice("world.".length);
    exprOwnerRoot = view.world;
    curDecl = view.template.world;
  } else {
    return { visible: false, value: undefined };
  }

  if (restPath === "") return { visible: false, value: undefined };
  const segs = restPath.split(".");
  for (const rawSeg of segs) {
    if (rawSeg === "" || cur === undefined || cur === null) {
      return { visible: false, value: undefined };
    }
    if (isPlainObject(cur) && !isTerminalInstance(cur) && typeof cur["ref"] === "string") {
      cur = opts.expandRef
        ? safeResolveOverlay(cur, { ownerRoot: exprOwnerRoot, worldRoot: view.world }).resolved
        : stripRefKey(cur);
    }
    if (opts.activeOnly && !isTerminalInstance(cur)) {
      const declActiveWhen = curDecl !== undefined && curDecl.kind !== "terminal" ? curDecl.activeWhen : undefined;
      if (!safeIsNodeActive(cur, exprOwnerRoot, view.world, declActiveWhen)) {
        return { visible: false, value: undefined };
      }
    }
    if (!isPlainObject(cur) || isTerminalInstance(cur)) {
      return { visible: false, value: undefined };
    }

    const idMatch = DISPLAY_ID_SEG_RE.exec(rawSeg);
    if (idMatch !== null) {
      const key = idMatch[1]!;
      const targetId = idMatch[2]!;
      if (INSTANCE_META_KEYS.has(key)) return { visible: false, value: undefined };
      const arr = cur[key];
      if (!Array.isArray(arr)) return { visible: false, value: undefined };
      const arrDecl = stepDecl(curDecl, key);
      curDecl = arrDecl?.kind === "array" ? arrDecl.element : undefined;
      cur = arr.find((el) => matchElementId(el, targetId));
      continue;
    }

    const idxMatch = DISPLAY_INDEX_SEG_RE.exec(rawSeg);
    if (idxMatch !== null) {
      const key = idxMatch[1]!;
      const idx = Number(idxMatch[2]!);
      if (INSTANCE_META_KEYS.has(key)) return { visible: false, value: undefined };
      const arr = cur[key];
      if (!Array.isArray(arr)) return { visible: false, value: undefined };
      const arrDecl = stepDecl(curDecl, key);
      curDecl = arrDecl?.kind === "array" ? arrDecl.element : undefined;
      cur = arr[idx];
      continue;
    }

    if (INSTANCE_META_KEYS.has(rawSeg)) return { visible: false, value: undefined };
    curDecl = stepDecl(curDecl, rawSeg);
    cur = cur[rawSeg];
  }

  if (isTerminalInstance(cur)) {
    const tags = (Array.isArray(cur.tags) ? cur.tags : []) as unknown as TagChains;
    const filtered = evaluateTagFilter({ content: cur.value, tags }, view.filter.scope);
    if (filtered.status === "pass") {
      return { visible: true, value: filtered.content };
    }
  }
  return { visible: false, value: undefined };
}

/** 单条路径的逐末端过滤结果（有声明无实例 = 放行侧空内容）。 */
interface PathResult extends FilterResult {
  /** 未匹配归一化记号集 */
  unmatched: string[];
  /** 放行侧的末端值（stringify 前；无实例 = undefined） */
  terminal: unknown;
  /** 本次路径解析中实际完整展开过的 ref 去重键 */
  expandedRefKeys: readonly string[];
  /** 沿途是否因休眠而被跳过 */
  inactive: boolean;
}

function resolvePathResult(
  chain: RoutingChain,
  binding: Record<string, string>,
  view: VarsView,
  opts: WalkOptions = { activeOnly: true, expandRef: true },
): PathResult {
  const concrete = concreteSegs(chain.segs, chain.root, binding);
  const outcome = walkInstanceDetail(view, chain.root, concrete, opts);
  if (outcome.inactive) {
    return {
      status: "pass",
      content: null,
      matched: [],
      unmatched: [],
      terminal: undefined,
      expandedRefKeys: [],
      inactive: true,
    };
  }
  const inst = outcome.inst;
  if (isTerminalInstance(inst)) {
    const tags = (Array.isArray(inst.tags) ? inst.tags : []) as unknown as TagChains;
    const result = evaluateTagFilter(
      { content: chain.tagsSelector ? tags : inst.value, tags },
      view.filter.scope,
    );
    let content = result.content;
    if (
      result.status === "pass" &&
      !chain.tagsSelector &&
      (chain.root === "characters" || chain.root === "world") &&
      typeof content === "string" &&
      content.includes("${")
    ) {
      content = interpolateDisplayText(content, {
        resolvePath: (exprPath) =>
          resolveDisplayExprPath(exprPath, outcome.selfNode, outcome.ownerRoot, view, opts),
      });
    }
    return {
      ...result,
      content,
      unmatched: result.unmatched,
      terminal: result.status === "pass" ? content : undefined,
      expandedRefKeys: outcome.expandedRefKeys,
      inactive: false,
    };
  }
  // `[*].key` = map 遍历轴的动态键名：父实例（该键的元素）存在即输出键名，不参与 TAG 过滤
  if (!chain.tagsSelector && chain.raw.endsWith("[*].key") && concrete.length >= 2) {
    const parentOutcome = walkInstanceDetail(view, chain.root, concrete.slice(0, -1), opts);
    if (parentOutcome.inactive) {
      return {
        status: "pass",
        content: null,
        matched: [],
        unmatched: [],
        terminal: undefined,
        expandedRefKeys: [],
        inactive: true,
      };
    }
    if (parentOutcome.inst !== undefined) {
      const mapKey = concrete[concrete.length - 2]!;
      return {
        status: "pass",
        content: mapKey,
        matched: [],
        unmatched: [],
        terminal: mapKey,
        expandedRefKeys: parentOutcome.expandedRefKeys,
        inactive: false,
      };
    }
  }
  return {
    status: "pass",
    content: null,
    matched: [],
    unmatched: [],
    terminal: undefined,
    expandedRefKeys: outcome.expandedRefKeys,
    inactive: false,
  };
}

/** 末端值 → 注入文本（string 原样；number/boolean String()；列表以顿号连接，渠道链内以 ∧ 连接）。 */
function stringifyTerminal(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => (Array.isArray(item) ? item.map(String).join("∧") : String(item)))
      .join("、");
  }
  return "";
}

/** 逐实例渲染：pass 判定 → 侧选择 → matched/unmatched 并集分支匹配 → 缺省兜底 → 路径值替换。 */
function renderInstance(binding: Record<string, string>, ctx: VarsRenderCtx): string {
  const { segment, view } = ctx;
  const cache = new Map<string, PathResult>();
  const resolve = (raw: string): PathResult => {
    const hit = cache.get(raw);
    if (hit !== undefined) return hit;
    const result = resolvePathResult(parseRoutingChain(raw), binding, view, ctx.walkOpts);
    cache.set(raw, result);
    return result;
  };

  const passPaths = extractPathCalls(segment.pass.template);
  const failPaths = extractPathCalls(segment.fail?.template ?? "");
  const passResults = passPaths.map(resolve);
  if (passResults.length > 0 && passResults.every((r) => r.inactive)) {
    return "";
  }
  const side = passResults.every((r) => r.status === "pass") ? "pass" : "fail";
  if (
    side === "pass" &&
    segment.skipIfEmpty === true &&
    passResults.some((r) => r.terminal === undefined || r.terminal === null || r.terminal === "")
  ) {
    return "";
  }
  // 分支匹配 = pass+fail 两缺省模板全部路径的 matched 并集与 unmatched 并集（剔除 matched）
  const allResults = [...passResults, ...failPaths.map(resolve)];
  const { matched, unmatched } = normalizeBranchSets(
    allResults.flatMap((r) => r.matched),
    allResults.flatMap((r) => r.unmatched),
  );

  const sideSpec = side === "pass" ? segment.pass : segment.fail;
  const text = pickBranch(sideSpec, matched, unmatched);
  const usedPaths = extractPathCalls(text);

  let out = text;
  for (const path of usedPaths) {
    const chain = parseRoutingChain(path);
    const result = resolve(path);
    let value = result.status === "pass" ? stringifyTerminal(result.terminal) : "";
    // events 根的 string 末端 = @CID 载体：过身份替换后处理（GM 的 cid 模式 = 原文不动）；
    // 条目段 identity:false = 关闭身份过滤（直接输出原文）
    if (value !== "" && chain.root === "events" && typeof result.terminal === "string" && segment.identity !== false) {
      value = ctx.host.renderIdentity(value, "cid");
    }
    out = out.split(`{${path}}`).join(value);
  }
  if (side === "pass" && out.trim().length > 0 && ctx.walkOpts.dedupeRef === true) {
    for (const path of [...passPaths, ...usedPaths]) {
      for (const refKey of resolve(path).expandedRefKeys) {
        ctx.seenRefs.add(refKey);
      }
    }
  }
  return out;
}
