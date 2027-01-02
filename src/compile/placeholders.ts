/**
 * 占位符目录契约与编辑期机检（纯逻辑；compile → vars/tags 为合法边，审计守护）。
 *
 * 占位符全声明式、定义读者无关：条目 = {description, source?, traversal?, sortBy?, segments[]}，
 * 取数范围由投影层按读者供给（同一占位符跨对象复用）。source 二分类：
 * - 程序组装类（source 在场，封闭枚举 ASSEMBLED_SOURCES）：投影层组装的扁平条目集，
 *   每个源暴露 content/owner 两个固定可调用末端，命名路径 = {<source>.content} /
 *   {<source>.owner}；
 * - 本地落盘四根（source 缺省）：路径首段即根（events/lores/characters/world），
 *   模板直接写全路由链路径（如 {events[*].content}）。
 *
 * 遍历模式（traversal）：
 * - per-entry（缺省）：按段顺序各自独立遍历渲染，sortBy 可配置在各条目段上；
 * - per-placeholder：将首个到末个条目段之间的主体按外层切片融合渲染，sortBy 仅可配置在
 *   占位符顶层（无 sortBy 时要求全部条目段首位轴一致）。
 *
 * 段两类：静态段 {kind:"static", text} 原样输出；条目段 {kind:"entry", pass, fail?,
 * sortBy?, identity?, separator?, merge?}——pass/fail 各 = {template, branches?}（该侧缺省注入 +
 * "匹配/未匹配记号集约束 → 模板"分支，至少提供 tokens / unmatched 其一，双约束优先于单约束，
 * 未命中走该侧缺省兜底；fail 缺省 = 空模板），
 * identity = false 关闭本段身份替换后处理（缺省 = 做；服务需要直接输出 @CID/cid 原文的条目）。
 *
 * 条目段模板的路径调用 = 单花括号 {路径}（字符集 = Unicode 字母/数字、下划线、点、
 * 括号、星号、连字符；JSON 示例含引号/冒号/空格，不会被误捕）。落盘四根路由链：
 * characters 根下一段 = cid 字面量或 [*] 轴，events/lores 根下一段 = 数组下标（[*] 轴
 * 或 [数字]）；链内数组层 `键[数字]` / `键[*]`；必须解析到末端（tag_list 原子即止，不得
 * 穿越末端；`.tags` 字段选择子取 tag_list；`.key` 选择子取 map 的 [*] 遍历轴动态键名）。
 * events/lores 的元素结构 = 系统固定结构（本文件登记的代码常量，
 * EVENTS_ROOT_DECL/LORES_ROOT_DECL），world/characters 解析基准 = 档内变量模板。
 *
 * 遍历结构 = 引擎沿路由链找差异点自动归并（无独立轴声明）：条目内全部路径的路由链
 * 合并为一棵遍历树，公共前缀共享、[*] 差异点产生子循环；多路径兼容性机检 = 最前差异点
 * 规则（任意两条链的首个不同段必须至少一侧是 [*] 轴，否则拒绝）。
 *
 * 分支匹配 = 条目匹配记号集 matched（pass+fail 两缺省模板全部路径的 matched 并集，排序去重）
 * 与未匹配记号集 unmatched（并集剔除 matched 后排序去重）；双约束（tokens + unmatched）优先于
 * 单约束（按声明序首条命中），未命中走该侧缺省 template；记号只要求非空字符串，自由 TAG 名
 * 无需预登记。加载时机检（装配/续档）与包基线校验同一函数双口径。
 */
import { z } from "zod";
import { isValidLorebookId } from "../types.js";
import {
  isIndexSegment,
  parseAbsPath,
  resolveAbsPath,
  resolveDeclPath,
  splitVarPath,
  type ContainerDecl,
  type DeclNode,
  type ValueType,
  type VarsTemplate,
} from "../vars/template.js";

// ---------------------------------------------------------------------------
// 程序组装类内容源封闭枚举（投影层清单）
// ---------------------------------------------------------------------------

export const ASSEMBLED_SOURCES = [
  "prose_window",
  "last_prose",
  "cast",
  "contacts",
  "channel_actions",
  "incoming_contact",
  "incoming_wake",
  "wake_candidates",
  "timers",
  "fortune",
  "gm_event",
  "incident_target",
  "group_members",
  "long_term_memory",
  "character_tools",
  "available_outputs",
  "action_options",
  "map_context",
  "pending_ui_events",
] as const;
export type AssembledSource = (typeof ASSEMBLED_SOURCES)[number];

// ---------------------------------------------------------------------------
// 落盘内容根（路由链首段；events/lores 元素结构 = 系统固定结构，代码内登记供机检）
// ---------------------------------------------------------------------------

export const CONTENT_ROOTS = ["events", "lores", "characters", "world"] as const;
export type ContentRoot = (typeof CONTENT_ROOTS)[number];

function terminal(valueType: "number" | "string" | "boolean"): DeclNode {
  return { kind: "terminal", valueType };
}

function elementDecl(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

/** events 根声明：事件元素 = {id, t, seq, kind, location?, content} 全末端外壳（系统固定结构）。 */
export const EVENTS_ROOT_DECL: DeclNode = {
  kind: "array",
  element: elementDecl({
    id: terminal("string"),
    t: terminal("number"),
    seq: terminal("number"),
    kind: terminal("string"),
    location: terminal("string"),
    content: terminal("string"),
  }),
};

/** lores 单条目声明：世界书条目 = {id, content, order?, enabled?} 全末端外壳（系统固定结构）。 */
export const LORE_ENTRY_DECL: ContainerDecl = elementDecl({
  id: terminal("string"),
  content: terminal("string"),
  order: terminal("number"),
  enabled: terminal("boolean"),
});

/** lores 根声明：多世界书映射（bookId → LoreEntry[]；按书本 ID 或 [*] 遍历）。 */
export const LORES_ROOT_DECL: {
  readonly kind: "map";
  readonly element: { readonly kind: "array"; readonly element: ContainerDecl };
} = {
  kind: "map",
  element: {
    kind: "array",
    element: LORE_ENTRY_DECL,
  },
};

// ---------------------------------------------------------------------------
// 目录 schema（placeholders.json = 占位符名 → 条目；单文件全对象共享）
// ---------------------------------------------------------------------------

/** 分支：matched / unmatched 记号集约束（至少提供其一，排序去重，空数组 = 精确空集）→ 模板。 */
const BranchSchema = z
  .object({
    tokens: z.array(z.string().min(1)).optional(),
    unmatched: z.array(z.string().min(1)).optional(),
    template: z.string(),
  })
  .strict()
  .refine((branch) => branch.tokens !== undefined || branch.unmatched !== undefined, {
    message: "分支至少需要提供 tokens 或 unmatched 之一",
  });
export type PlaceholderBranch = z.infer<typeof BranchSchema>;

/** 条目段一侧（放行/不放行）：缺省注入模板 + 匹配/未匹配记号集分支。 */
const SideSchema = z
  .object({
    template: z.string(),
    branches: z.array(BranchSchema).optional(),
  })
  .strict();
export type PlaceholderSide = z.infer<typeof SideSchema>;

export const TRAVERSAL_MODES = ["per-entry", "per-placeholder"] as const;
export type PlaceholderTraversal = (typeof TRAVERSAL_MODES)[number];

export const SORT_TYPES = ["number", "string"] as const;
export type PlaceholderSortType = (typeof SORT_TYPES)[number];

export const SORT_DIRS = ["asc", "desc"] as const;
export type PlaceholderSortDir = (typeof SORT_DIRS)[number];

export const SortKeySchema = z
  .object({
    path: z.string().min(1),
    type: z.enum(SORT_TYPES).optional(),
    dir: z.enum(SORT_DIRS).optional(),
  })
  .strict();
export type PlaceholderSortKey = z.infer<typeof SortKeySchema>;

export const SortSpecSchema = z.union([SortKeySchema, z.array(SortKeySchema).min(1)]);
export type PlaceholderSortSpec = z.infer<typeof SortSpecSchema>;

const StaticSegmentSchema = z.object({ kind: z.literal("static"), text: z.string() }).strict();
const EntrySegmentSchema = z
  .object({
    kind: z.literal("entry"),
    pass: SideSchema,
    /** 不放行侧（缺省 = 空模板） */
    fail: SideSchema.optional(),
    /** 条目段级排序规格（per-entry 模式下生效） */
    sortBy: SortSpecSchema.optional(),
    /** 关闭身份过滤（缺省 = 做身份替换后处理；直接输出 @CID/cid 原文的条目置 false） */
    identity: z.literal(false).optional(),
    /** pass 侧任一路径末端为空值（undefined / null / ""）时跳过本段输出（不留空壳静态前缀）；fail 侧不受影响 */
    skipIfEmpty: z.boolean().optional(),
    /** 仅渲染 active_when 激活的条目/节点（缺省 true；设为 false 可预览休眠条目） */
    activeOnly: z.boolean().optional(),
    /** 展开节点上的 ref 超链接 Overlay（缺省 true；设为 false 仅读实例自身字段） */
    expandRef: z.boolean().optional(),
    /** 同占位符内重复引用同一 ref 路径时折叠基底未覆盖字段（缺省 false） */
    dedupeRef: z.boolean().optional(),
    /** 最外层实例（首位轴/条目轴/排序切片）之间的拼接串（缺省 "\n"） */
    separator: z.string().optional(),
    /** 更深轴实例之间的拼接串（缺省 = separator） */
    merge: z.string().optional(),
  })
  .strict();

export const PlaceholderSegmentSchema = z.discriminatedUnion("kind", [StaticSegmentSchema, EntrySegmentSchema]);
export type PlaceholderSegment = z.infer<typeof PlaceholderSegmentSchema>;
export type PlaceholderEntrySegment = z.infer<typeof EntrySegmentSchema>;

const PlaceholderEntrySchema = z
  .object({
    description: z.string(),
    /** 程序组装类源（封闭枚举）；缺省 = 本地落盘四根（路径首段判定） */
    source: z.enum(ASSEMBLED_SOURCES).optional(),
    /** 遍历模式（缺省 "per-entry"） */
    traversal: z.enum(TRAVERSAL_MODES).optional(),
    /** 占位符级排序规格（per-placeholder 模式下生效） */
    sortBy: SortSpecSchema.optional(),
    segments: z.array(PlaceholderSegmentSchema).min(1),
  })
  .strict();
export type PlaceholderEntry = z.infer<typeof PlaceholderEntrySchema>;

/** 将排序规格统一规范为排序键数组。 */
export function normalizeSortSpec(spec: PlaceholderSortSpec | undefined): PlaceholderSortKey[] {
  if (spec === undefined) return [];
  return Array.isArray(spec) ? spec : [spec];
}

/** 占位符名（{{name}} 引用语法 \w+）。 */
const PlaceholderNameSchema = z.string().regex(/^\w+$/, "占位符名必须是 \\w+");

export const PlaceholderCatalogSchema = z.record(PlaceholderNameSchema, PlaceholderEntrySchema);
export type PlaceholderCatalog = z.infer<typeof PlaceholderCatalogSchema>;

/** 分支记号集规范化（tokens / unmatched 各自排序去重，原地；缺失双约束或重复分支键 = 抛错拒装）。 */
export function normalizeBranches(catalog: PlaceholderCatalog): PlaceholderCatalog {
  for (const [name, entry] of Object.entries(catalog)) {
    for (const segment of entry.segments) {
      if (segment.kind !== "entry") continue;
      for (const [sideLabel, side] of [
        ["pass", segment.pass],
        ["fail", segment.fail],
      ] as const) {
        if (side === undefined) continue;
        const seen = new Set<string>();
        for (const branch of side.branches ?? []) {
          if (branch.tokens === undefined && branch.unmatched === undefined) {
            throw new Error(`占位符 "${name}" ${sideLabel} 侧分支至少需要提供 tokens 或 unmatched 之一`);
          }
          if (branch.tokens !== undefined) {
            branch.tokens = [...new Set(branch.tokens)].sort();
          }
          if (branch.unmatched !== undefined) {
            branch.unmatched = [...new Set(branch.unmatched)].sort();
          }
          const key = JSON.stringify([branch.tokens ?? null, branch.unmatched ?? null]);
          if (seen.has(key)) {
            const parts: string[] = [];
            if (branch.tokens !== undefined) parts.push(`tokens=[${branch.tokens.join(", ")}]`);
            if (branch.unmatched !== undefined) parts.push(`unmatched=[${branch.unmatched.join(", ")}]`);
            throw new Error(`占位符 "${name}" ${sideLabel} 侧存在重复分支键：${parts.join(", ")}`);
          }
          seen.add(key);
        }
      }
    }
  }
  return catalog;
}

/** 解析占位符目录（zod 形状校验 + 分支记号集规范化）。 */
export function parsePlaceholders(data: unknown): PlaceholderCatalog {
  return normalizeBranches(PlaceholderCatalogSchema.parse(data));
}

// ---------------------------------------------------------------------------
// 路径调用（条目段模板内的单花括号调用）
// ---------------------------------------------------------------------------

/** 路径调用词法：{标识符/路由链}（字符集不含引号/冒号/空格——JSON 示例不会被误捕）。 */
const PATH_CALL_RE = /\{([\p{L}_][\p{L}\p{N}_.\[\]*-]*)\}/gu;

/** 提取模板文本内全部路径调用（去重，按出现顺序）。 */
export function extractPathCalls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PATH_CALL_RE)) {
    if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** 程序组装类命名路径：{<source>.content} / {<source>.owner}（每个组装源的两个固定可调用末端）。 */
export function isAssembledPath(path: string, source: AssembledSource): boolean {
  return path === `${source}.content` || path === `${source}.owner`;
}

// ---------------------------------------------------------------------------
// 路由链（落盘四根）
// ---------------------------------------------------------------------------

/** 解析后的路由链：根 + 段序列（characters 根的 cid/`*` 段含在 segs 内）+ .tags 选择子。 */
export interface RoutingChain {
  root: ContentRoot;
  segs: string[];
  /** .tags 字段选择子（取末端 tag_list；裸路径 = value） */
  tagsSelector: boolean;
  /** 原文（报错定位用） */
  raw: string;
}

/** 解析路由链文本（剥 .tags 后缀、拆段、根校验）；非法即抛错（消息带路径）。 */
export function parseRoutingChain(raw: string): RoutingChain {
  let path = raw;
  let tagsSelector = false;
  if (path.endsWith(".tags")) {
    tagsSelector = true;
    path = path.slice(0, -".tags".length);
  }
  const segs = splitVarPath(path);
  const root = segs[0];
  if (!(CONTENT_ROOTS as readonly string[]).includes(root ?? "")) {
    throw new Error(`路径 "${raw}" 的根必须是 ${CONTENT_ROOTS.join(" / ")}（落盘四根）`);
  }
  if (root === "characters") {
    const cidSeg = segs[1];
    if (cidSeg === undefined || (cidSeg !== "*" && !/^C\d+$/.test(cidSeg))) {
      throw new Error(`路径 "${raw}" 的 characters 根下一段必须是 cid 字面量或 [*] 轴`);
    }
  }
  return { root: root as ContentRoot, segs, tagsSelector, raw };
}

/** 链内全部 [*] 轴（按从左到右顺序；id = root:到该轴为止的段序列，段间用 "." 连接）。 */
export interface ChainAxis {
  id: string;
  root: ContentRoot;
  /** 到该轴为止的段序列（含轴段 "*"） */
  prefix: string[];
}

export function axesOfChain(chain: RoutingChain): ChainAxis[] {
  const out: ChainAxis[] = [];
  for (let i = 0; i < chain.segs.length; i++) {
    if (chain.segs[i] === "*") {
      const prefix = chain.segs.slice(0, i + 1);
      out.push({ id: `${chain.root}:${prefix.join(".")}`, root: chain.root, prefix });
    }
  }
  return out;
}

/** 条目段的首位轴 id（全部路径按收集序的首个 [*] 轴；无轴 = ""；组装源条目轴 = "E"）。 */
export function firstAxisId(chains: readonly RoutingChain[]): string {
  for (const chain of chains) {
    const axes = axesOfChain(chain);
    if (axes.length > 0) return axes[0]!.id;
  }
  return "";
}

/**
 * `.key` 选择子形态：characters/world/lores 根的路径以 `[*].key` 结尾（取 map 遍历轴的动态键名）。
 * `.tags` 选择子不参与该形态（`.key` 不是末端外壳，不能附加 `.tags`）。
 */
function isMapKeySelector(chain: RoutingChain): boolean {
  return (
    !chain.tagsSelector &&
    (chain.root === "characters" || chain.root === "world" || chain.root === "lores") &&
    chain.raw.endsWith("[*].key")
  );
}

/** 解析 lores 多书本路由链的末端类型（支持 lores.<bookId>[*].*、lores[*][*].*、lores[*].key）。 */
function resolveLoreChainValueType(chain: RoutingChain): ValueType | "map_key" {
  const pathText = chain.tagsSelector ? chain.raw.slice(0, -".tags".length) : chain.raw;
  const segs = chain.segs;
  if (segs.length <= 1) {
    throw new Error(`路径 "${chain.raw}" 必须解析到末端（当前为根容器）`);
  }
  if (/^lores\[\d+\]/.test(pathText)) {
    throw new Error(
      `路径 "${chain.raw}" 的世界书根为书本映射，不支持数字下标（请使用 lores.<bookId>[*] 或 lores[*][*]）`,
    );
  }
  const bookSeg = segs[1]!;
  if (bookSeg !== "*" && !isValidLorebookId(bookSeg)) {
    throw new Error(`路径 "${chain.raw}" 的世界书 ID "${bookSeg}" 非法（只允许字母/数字/下划线/连字符或 *）`);
  }
  if (segs.length === 2) {
    throw new Error(
      `路径 "${chain.raw}" 必须解析到末端（当前停在世界书容器层，请追加 [*].字段${bookSeg === "*" ? " 或 .key" : ""}）`,
    );
  }
  if (segs.length === 3 && segs[2] === "key") {
    if (bookSeg !== "*") {
      throw new Error(`路径 "${chain.raw}" 的 .key 选择子只能用于 [*] 遍历轴（lores[*].key）`);
    }
    if (chain.tagsSelector) {
      throw new Error(`路径 "${chain.raw}" 的 .key 选择子不是末端外壳，不能附加 .tags`);
    }
    return "map_key";
  }
  const entrySeg = segs[2]!;
  if (!isIndexSegment(entrySeg)) {
    throw new Error(
      `路径 "${chain.raw}" 缺少世界书书本层或条目下标：请使用 lores.<bookId>[*].<字段> 或 lores[*][*].<字段>`,
    );
  }
  if (segs.length === 3) {
    throw new Error(`路径 "${chain.raw}" 必须解析到末端（当前为世界书条目容器）`);
  }
  if (segs.length > 4) {
    throw new Error(`路径 "${chain.raw}" 穿越末端（段 "${segs[4]}"）`);
  }
  const fieldSeg = segs[3]!;
  const fieldDecl = LORE_ENTRY_DECL.children[fieldSeg];
  if (fieldDecl === undefined || fieldDecl.kind !== "terminal") {
    throw new Error(
      `路径 "${chain.raw}" 不可解析：世界书条目不存在字段 "${fieldSeg}"（可用：${Object.keys(LORE_ENTRY_DECL.children).join(" / ")}）`,
    );
  }
  return fieldDecl.valueType;
}

/** 解析路由链的声明末端类型（events/lores = 系统固定结构；world/characters = 档内变量模板；[*].key = "map_key"）。 */
export function resolveChainValueType(chain: RoutingChain, template: VarsTemplate): ValueType | "map_key" {
  if (chain.root === "lores") {
    return resolveLoreChainValueType(chain);
  }
  const pathText = chain.tagsSelector ? chain.raw.slice(0, -".tags".length) : chain.raw;
  let decl: DeclNode;
  if (chain.root === "events") {
    const rest = chain.segs.slice(1);
    if (rest.length === 0) {
      throw new Error(`路径 "${chain.raw}" 必须解析到末端（当前为根容器）`);
    }
    decl = resolveDeclPath(EVENTS_ROOT_DECL, rest.join("."));
  } else {
    // characters/world 根走与写路径同一套绝对路径解析：目录（键 = CID）/ 数组 / [*] 遍历同源
    try {
      const abs = parseAbsPath(pathText);
      decl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: true });
    } catch (err) {
      // 完整路径不存在时，`[*].key` 可作为 map 遍历轴的动态键名选择子（前缀剥掉 .key 与 [*]）
      if (isMapKeySelector(chain)) {
        assertMapKeySelectorPrefix(chain, pathText, template);
        return "map_key";
      }
      if (chain.tagsSelector && pathText.endsWith("[*].key")) {
        throw new Error(`路径 "${chain.raw}" 的 .key 选择子不是末端外壳，不能附加 .tags`);
      }
      throw err;
    }
  }
  if (decl.kind !== "terminal") {
    throw new Error(`路径 "${chain.raw}" 必须解析到末端（当前为容器/数组/键值映射）`);
  }
  return decl.valueType;
}

/** 推断排序键比较类型（number 末端推断为 "number"，其余末端及 map_key 推断为 "string"）。 */
export function inferSortKeyType(chain: RoutingChain, template: VarsTemplate): PlaceholderSortType {
  return resolveChainValueType(chain, template) === "number" ? "number" : "string";
}

/** `.key` 选择子的前缀（剥末尾 .key 与 [*]）必须解析到键值映射。 */
function assertMapKeySelectorPrefix(chain: RoutingChain, pathText: string, template: VarsTemplate): void {
  const prefixText = pathText.slice(0, -".key".length).slice(0, -"[*]".length);
  let prefixDecl: DeclNode;
  try {
    const abs = parseAbsPath(prefixText);
    prefixDecl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: true });
  } catch {
    throw new Error(`路径 "${chain.raw}" 的 .key 选择子前缀路径 "${prefixText}" 不可解析`);
  }
  if (prefixDecl.kind !== "map") {
    throw new Error(`路径 "${chain.raw}" 的 .key 选择子只能用于键值映射（map）的 [*] 遍历轴`);
  }
}

/**
 * 多路径路由链兼容性（最前差异点规则）：任意两条链的首个不同段（root 视为第 0 段）
 * 必须满足二者之一——① 至少一侧是 [*] 轴（差异点本身是轴）；② 差异点之前的公共前缀
 * 已含 [*] 轴（分叉发生在共享轴的子树内，归并后只是兄弟叶）。静态前缀上的分叉
 * （尚未进入任何轴即分道扬镳，如 world.* 混 characters.*）无法归并为单一遍历树 = 拒绝。
 * 一链是另一链前缀 = 允许（到末端机检另管）。
 */
function checkChainCompat(chains: readonly RoutingChain[], at: string): void {
  for (let a = 0; a < chains.length; a++) {
    for (let b = a + 1; b < chains.length; b++) {
      const sa = chains[a]!.segs;
      const sb = chains[b]!.segs;
      const len = Math.min(sa.length, sb.length);
      let i = 0;
      while (i < len && sa[i] === sb[i]) i++;
      if (i === len) continue; // 前缀关系
      const prefixHasAxis = sa.slice(0, i).includes("*");
      if (sa[i] !== "*" && sb[i] !== "*" && !prefixHasAxis) {
        throw new Error(
          `${at}路由链不兼容："${chains[a]!.raw}" 与 "${chains[b]!.raw}" 的最前差异点（段 "${sa[i]}" ≠ "${sb[i]}"）不在 [*] 轴上或共享轴子树内`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 编辑期机检（加载与包基线校验双口径，同一函数）
// ---------------------------------------------------------------------------

export interface ValidatePlaceholdersDeps {
  /** 档内变量模板（world/characters 根路径解析基准） */
  template: VarsTemplate;
}

/** 校验 sortBy 规格：路径到末端、非 .tags、至少含一个 [*] 轴、多键共享轴序列、与目标路由链兼容。 */
function validateSortSpec(
  spec: PlaceholderSortSpec,
  targetChains: readonly RoutingChain[],
  template: VarsTemplate,
  at: string,
): void {
  const keys = normalizeSortSpec(spec);
  const sortChains: RoutingChain[] = [];
  let refAxes: ChainAxis[] | undefined;

  for (const key of keys) {
    let chain: RoutingChain;
    try {
      chain = parseRoutingChain(key.path);
      resolveChainValueType(chain, template);
    } catch (err) {
      throw new Error(`${at}sortBy 路径无效：${(err as Error).message}`);
    }
    if (chain.tagsSelector) {
      throw new Error(`${at}sortBy 路径 "${key.path}" 使用了 .tags 选择子，标签列表不能作为排序键`);
    }
    const axes = axesOfChain(chain);
    if (axes.length === 0) {
      throw new Error(`${at}sortBy 路径 "${key.path}" 必须包含至少一个 [*] 遍历轴`);
    }
    if (refAxes === undefined) {
      refAxes = axes;
    } else if (axes.length !== refAxes.length || axes.some((ax, i) => ax.id !== refAxes![i]!.id)) {
      throw new Error(
        `${at}复合 sortBy 的多键必须共享相同的 [*] 遍历轴序列（"${keys[0]!.path}" 与 "${key.path}" 轴序列不一致）`,
      );
    }
    sortChains.push(chain);
  }

  checkChainCompat([...targetChains, ...sortChains], at);
}

/**
 * 占位符目录语义机检（任何违规 = 抛错拒装，消息带占位符名）：
 * ① 组装源条目段只允许 {<source>.content}/{<source>.owner} 命名路径；落盘四根条目段
 *   只允许路由链路径且至少一条；
 * ② 落盘路径必须解析到末端（tag_list 原子即止，不得穿越末端）；
 * ③ 条目内多路径路由链兼容性（最前差异点规则）；
 * ④ traversal × sortBy 归属与组装源限制；
 * ⑤ sortBy 排序键路由链校验与兼容性（per-placeholder 无 sortBy 时要求全部条目段首位轴一致）；
 * ⑥ branches 约束合法性（至少提供 tokens 或 unmatched 其一，记号均为非空字符串，自由 TAG 名无需预登记）。
 */
export function validatePlaceholders(catalog: PlaceholderCatalog, deps: ValidatePlaceholdersDeps): void {
  for (const [name, entry] of Object.entries(catalog)) {
    const at = `占位符 "${name}"：`;
    const traversal = entry.traversal ?? "per-entry";

    if (entry.source !== undefined) {
      if (
        entry.sortBy !== undefined ||
        entry.segments.some((s) => s.kind === "entry" && s.sortBy !== undefined)
      ) {
        throw new Error(`${at}程序组装源（${entry.source}）不支持 sortBy`);
      }
      if (
        entry.segments.some(
          (s) =>
            s.kind === "entry" &&
            (s.activeOnly !== undefined || s.expandRef !== undefined || s.dedupeRef !== undefined),
        )
      ) {
        throw new Error(`${at}程序组装源（${entry.source}）不支持 activeOnly / expandRef / dedupeRef`);
      }
    }

    if (traversal === "per-entry" && entry.sortBy !== undefined) {
      throw new Error(`${at}按条目遍历（per-entry）模式下不得在占位符顶层设置 sortBy（应配置在条目段上）`);
    }
    if (traversal === "per-placeholder" && entry.segments.some((s) => s.kind === "entry" && s.sortBy !== undefined)) {
      throw new Error(`${at}按占位符遍历（per-placeholder）模式下 sortBy 只能配置在占位符顶层`);
    }

    const firstAxes: string[] = [];
    const allEntryChains: RoutingChain[] = [];
    let entrySegCount = 0;

    for (const segment of entry.segments) {
      if (segment.kind !== "entry") continue;
      entrySegCount++;
      const texts = [segment.pass.template, segment.fail?.template ?? ""];
      for (const side of [segment.pass, segment.fail] as const) {
        for (const branch of side?.branches ?? []) texts.push(branch.template);
      }
      const paths = [...new Set(texts.flatMap(extractPathCalls))];

      if (entry.source !== undefined) {
        const source = entry.source;
        const bad = paths.filter((p) => !isAssembledPath(p, source));
        if (bad.length > 0) {
          throw new Error(
            `${at}组装源（${source}）条目段只允许 {${source}.content}/{${source}.owner} 命名路径，收到 {${bad.join("}、{")}}`,
          );
        }
      } else {
        const named = paths.filter((p) => !(CONTENT_ROOTS as readonly string[]).includes(splitVarPath(p)[0] ?? ""));
        if (named.length > 0) {
          throw new Error(`${at}落盘四根条目段只允许路由链路径（首段 = ${CONTENT_ROOTS.join("/")}），收到 {${named.join("}、{")}}`);
        }
        if (paths.length === 0) {
          throw new Error(`${at}落盘四根条目段必须至少有一条路由链路径`);
        }
        const parsed = paths.map(parseRoutingChain);
        for (const chain of parsed) {
          try {
            resolveChainValueType(chain, deps.template);
          } catch (err) {
            throw new Error(`${at}${(err as Error).message}`);
          }
        }
        checkChainCompat(parsed, at);
        if (traversal === "per-entry" && segment.sortBy !== undefined) {
          validateSortSpec(segment.sortBy, parsed, deps.template, at);
        }
        allEntryChains.push(...parsed);
        firstAxes.push(firstAxisId(parsed));
      }

      // branches 约束合法性（两侧；至少提供 tokens 或 unmatched 其一，加载期已规范化排序，记号须为非空字符串）
      for (const side of [segment.pass, segment.fail] as const) {
        for (const branch of side?.branches ?? []) {
          if (branch.tokens === undefined && branch.unmatched === undefined) {
            throw new Error(`${at}分支至少需要提供 tokens 或 unmatched 之一`);
          }
          for (const token of branch.tokens ?? []) {
            if (token.length === 0) {
              throw new Error(`${at}分支 tokens 含空记号`);
            }
          }
          for (const token of branch.unmatched ?? []) {
            if (token.length === 0) {
              throw new Error(`${at}分支 unmatched 含空记号`);
            }
          }
        }
      }
    }

    if (entry.source === undefined && traversal === "per-placeholder") {
      if (entry.sortBy !== undefined) {
        if (entrySegCount === 0) {
          throw new Error(`${at}per-placeholder 模式配置 sortBy 时至少需要一个条目段`);
        }
        validateSortSpec(entry.sortBy, allEntryChains, deps.template, at);
      } else if (firstAxes.length > 0 && !firstAxes.every((axis) => axis === firstAxes[0])) {
        throw new Error(
          `${at}per-placeholder 模式下无 sortBy 时全部条目段的首位轴必须一致（收到 ${firstAxes.map((a) => (a === "" ? "无轴" : a)).join("、")}）`,
        );
      }
    }
  }
}
