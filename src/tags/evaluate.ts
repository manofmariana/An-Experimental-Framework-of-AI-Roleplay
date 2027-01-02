/**
 * TAG DNF 渠道链求值器与纯代数变换（纯逻辑，禁 IO/LLM/server/truth）。
 *
 * 判定式为析取范式（DNF）：`string[][]` 中外层链之间取 ∨、内层链内 TAG 之间取 ∧。
 * 空外层数组 `[]` 与显式空链 `[[]]` 均表示无约束广播（恒通过）。
 *
 * 系统全知（`系统全知` / 兼容别名 `强制全知`）恒穿透所有链条，`unmatched` 恒为空；
 * 不可被 `applyTagDetags` 剥离，也不可作为 `TagExtendRule.when` 的触发条件。
 * 开放类别实例（`cid` / `channel` / `location`）在 `matched` 与 `unmatched` 中归一化为类别名记号。
 */
import {
  FORCE_OMNISCIENT_TAG,
  SYSTEM_OMNISCIENT_TAG,
  isSystemOmniscientTag,
  type TagCategory,
} from "./registry.js";

/** 单条合取链（链内 TAG 之间取 ∧）。 */
export type TagChain = string[];

/** DNF 渠道链集合（外层链之间取 ∨）。 */
export type TagChains = TagChain[];

/** 单条就地扩链规则：链同时包含 `when` 中全部 TAG 时，将 `add` 并入该链；`when: []` 表示锁定目标路径下全部渠道（豁免系统全知链）。 */
export interface TagExtendRule {
  when: string[];
  add: string[];
}

/** 扩链规则输入格式：简写字典（单触发 TAG 或空键 `""` → 追加列表）或显式规则数组。 */
export type TagExtendInput =
  | Readonly<Record<string, readonly string[]>>
  | readonly { when: string | readonly string[]; add: readonly string[] }[];

/** 带目标相对路径的宿主扩链规则。 */
export interface HostTagExtendRule extends TagExtendRule {
  path: string;
}

/** 宿主扩链规则输入格式：按相对路径分组的字典或带 `path` 的显式规则数组。 */
export type HostTagExtendInput =
  | Readonly<Record<string, TagExtendInput>>
  | readonly { path: string; when: string | readonly string[]; add: readonly string[] }[];

/** 读者侧求值 scope（全部由调用方注入）。 */
export interface ReaderScope {
  /** 对象有效 TAG 集（落盘 ∪ 程序派生，调用方合并后的纯名称集合） */
  tags: ReadonlySet<string>;
  /** 开放类别实例集（cid = 演员表 / channel = 活跃频道 / location = 当前地点名） */
  categoryInstances?: Partial<Record<TagCategory, ReadonlySet<string>>>;
}

export interface FilterInput {
  /** 抓取层取到的末端值，放行时原样返回 */
  content: unknown;
  /** DNF 渠道链集合（外层 ∨、内层 ∧） */
  tags: readonly (readonly string[])[];
}

export type FilterStatus = "pass" | "fail";

export interface FilterResult {
  status: FilterStatus;
  /** pass → 原 content；fail → null */
  content: unknown;
  /** 双侧共同持有记号集（含系统全知穿透记号；开放类别命中归一化为类别名），去重排序 */
  matched: string[];
  /** 内容侧出现但未命中的归一化记号集（系统全知恒为空），去重排序 */
  unmatched: string[];
}

/** 校验并归一化单条链：拒绝空字符串 TAG，去重保序。 */
export function normalizeTagChain(chain: readonly string[]): TagChain {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of chain) {
    if (tag.length === 0) {
      throw new RangeError("TAG 名称不能为空字符串");
    }
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** 计算单条链的规范集合键（排序去重后以 `\0` 连接）。 */
export function chainSignature(chain: readonly string[]): string {
  return normalizeTagChain(chain).sort().join("\0");
}

/** 归一化 DNF 渠道链集合：逐链校验去重，并按集合签名对外层链去重保序。 */
export function normalizeTagChains(chains: readonly (readonly string[])[]): TagChains {
  const out: TagChains = [];
  const seen = new Set<string>();
  for (const chain of chains) {
    const normalized = normalizeTagChain(chain);
    const sig = [...normalized].sort().join("\0");
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(normalized);
  }
  return out;
}

/**
 * 判断 `sub` 是否为 `sup` 的非空真子集链。
 * 空链 `[]` 永不被视作真子集，以免广播语义被吞并。
 */
export function isProperSubsetChain(sub: readonly string[], sup: readonly string[]): boolean {
  const subSet = new Set(sub);
  const supSet = new Set(sup);
  if (subSet.size === 0 || subSet.size >= supSet.size) return false;
  for (const tag of subSet) {
    if (!supSet.has(tag)) return false;
  }
  return true;
}

/**
 * 子集吞并合并（父 → 子继承语义）：并集归一化后剔除任意作为其他链非空真子集的链。
 * 显式空链 `[]` 不会被吞并；两侧均空时返回 `[]`。
 */
export function mergeTagChainsSubset(
  parentChains: readonly (readonly string[])[],
  childChains: readonly (readonly string[])[],
): TagChains {
  const union = normalizeTagChains([...parentChains, ...childChains]);
  return union.filter(
    (candidate, i) =>
      candidate.length === 0 ||
      !union.some((other, j) => i !== j && isProperSubsetChain(candidate, other)),
  );
}

/** 精确并集追加：仅按完整集合签名去重，不做子集吞并。 */
export function appendTagChainsExact(
  base: readonly (readonly string[])[],
  added: readonly (readonly string[])[],
): TagChains {
  return normalizeTagChains([...base, ...added]);
}

/**
 * 归一化扩链规则表。`when: []`（或空字符串 `""` / 字典空键 `""`）表示全渠道锁定。
 * 拒绝空 `add`、非空 `when` 数组中的空 TAG 名，以及在 `when` 中引用系统全知。
 * 每条规则内的 `when` 与 `add` 均去重并按字典序排序。
 */
export function normalizeTagExtend(input: TagExtendInput): TagExtendRule[] {
  const rawRules: Array<{ when: readonly string[]; add: readonly string[] }> = Array.isArray(input)
    ? input.map((item) => ({
        when:
          typeof item.when === "string"
            ? item.when === ""
              ? []
              : [item.when]
            : item.when,
        add: item.add,
      }))
    : Object.entries(input as Readonly<Record<string, readonly string[]>>).map(([key, value]) => ({
        when: key === "" ? [] : [key],
        add: value,
      }));

  const out: TagExtendRule[] = [];
  for (const rule of rawRules) {
    if (rule.add.length === 0) {
      throw new RangeError("TagExtendRule.add 不能为空数组");
    }
    const when = rule.when.length === 0 ? [] : normalizeTagChain(rule.when).sort();
    for (const tag of when) {
      if (isSystemOmniscientTag(tag)) {
        throw new Error(`TagExtendRule.when 禁止引用系统全知 TAG："${tag}"`);
      }
    }
    const add = normalizeTagChain(rule.add).sort();
    out.push({ when, add });
  }
  return out;
}

/** 校验宿主扩链规则目标路径：允许空串 `""` 表示宿主根，拒绝非空纯空白路径。 */
function assertHostExtendPath(path: unknown): asserts path is string {
  if (typeof path !== "string") {
    throw new TypeError("HostTagExtendRule.path 必须是字符串");
  }
  if (path.length > 0 && path.trim().length === 0) {
    throw new RangeError("HostTagExtendRule.path 不能为空白字符串");
  }
}

/**
 * 归一化带目标相对路径的宿主扩链规则表（支持路径字典或显式规则数组）。
 */
export function normalizeHostTagExtend(input: HostTagExtendInput): HostTagExtendRule[] {
  const out: HostTagExtendRule[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      assertHostExtendPath(item.path);
      const normalized = normalizeTagExtend([{ when: item.when, add: item.add }]);
      for (const rule of normalized) {
        out.push({ path: item.path, when: rule.when, add: rule.add });
      }
    }
    return out;
  }
  for (const [path, subInput] of Object.entries(input as Readonly<Record<string, TagExtendInput>>)) {
    assertHostExtendPath(path);
    const normalized = normalizeTagExtend(subInput);
    for (const rule of normalized) {
      out.push({ path, when: rule.when, add: rule.add });
    }
  }
  return out;
}

/**
 * 对每条既有链就地应用扩链规则（单遍收集、绝不新建额外渠道链）。
 * 跳过 `when` 含系统全知的规则，且系统全知链豁免扩链锁定。
 * 存在 `when: []` 全渠道锁规则时，无约束广播 `[]` 收紧为 `[[...universalAdds]]`；
 * 显式空链 `[[]]` 与其他非全知链均会并入 `add`。结果对外层链去重保序。
 */
export function applyTagExtend(
  chains: readonly (readonly string[])[],
  rules: readonly TagExtendRule[],
): TagChains {
  const normalized = normalizeTagChains(chains);
  if (rules.length === 0) return normalized;

  const activeRules = rules.filter((rule) => !rule.when.some(isSystemOmniscientTag));
  if (activeRules.length === 0) return normalized;

  const universalAdds = activeRules
    .filter((rule) => rule.when.length === 0)
    .flatMap((rule) => rule.add);
  if (normalized.length === 0) {
    return universalAdds.length > 0 ? [normalizeTagChain(universalAdds)] : [];
  }

  const extended = normalized.map((chain) => {
    if (chain.some(isSystemOmniscientTag)) return chain;
    const chainSet = new Set(chain);
    const additions: string[] = [];
    for (const rule of activeRules) {
      if (rule.when.length === 0 || rule.when.every((tag) => chainSet.has(tag))) {
        additions.push(...rule.add);
      }
    }
    return additions.length === 0 ? chain : normalizeTagChain([...chain, ...additions]);
  });

  return normalizeTagChains(extended);
}

/**
 * 从每条链内部剥离 `detags` 中列出的 TAG（硬保护系统全知与其兼容别名）。
 * 若单 TAG 链被剥离为空，保留空链 `[]`（保持广播语义）；结果对外层链去重保序。
 */
export function applyTagDetags(
  chains: readonly (readonly string[])[],
  detags: readonly string[],
): TagChains {
  const normalized = normalizeTagChains(chains);
  if (detags.length === 0) return normalized;

  const removed = new Set(detags);
  const stripped = normalized.map((chain) =>
    chain.filter((tag) => isSystemOmniscientTag(tag) || !removed.has(tag)),
  );
  return normalizeTagChains(stripped);
}

/**
 * 为所有既有链追加同一个 TAG；若输入为空集合 `[]`，返回 `[[tag]]`。
 */
export function extendAllChains(
  chains: readonly (readonly string[])[],
  tag: string,
): TagChains {
  if (tag.length === 0) {
    throw new RangeError("TAG 名称不能为空字符串");
  }
  const normalized = normalizeTagChains(chains);
  if (normalized.length === 0) return [[tag]];
  return normalizeTagChains(normalized.map((chain) => [...chain, tag]));
}

/**
 * 渠道链增量变换（纯函数）：顺序固定为 add → detag → extend。
 * `options.subsetMerge` 为 true 时使用子集吞并合并，否则使用精确并集追加。
 */
export function applyTagDelta(
  base: readonly (readonly string[])[],
  addTags?: readonly (readonly string[])[],
  removeDetags?: readonly string[],
  extendRules?: readonly TagExtendRule[],
  options?: { subsetMerge?: boolean },
): TagChains {
  let cur = normalizeTagChains(base);
  if (addTags && addTags.length > 0) {
    cur = options?.subsetMerge
      ? mergeTagChainsSubset(cur, addTags)
      : appendTagChainsExact(cur, addTags);
  }
  if (removeDetags && removeDetags.length > 0) {
    cur = applyTagDetags(cur, removeDetags);
  }
  if (extendRules && extendRules.length > 0) {
    cur = applyTagExtend(cur, extendRules);
  }
  return cur;
}

/** 记号归一化：开放类别实例命中报类别名，其余报 TAG 名本身。 */
function tokenOf(
  name: string,
  instances: Partial<Record<TagCategory, ReadonlySet<string>>>,
): string {
  for (const [category, set] of Object.entries(instances)) {
    if (set?.has(name)) return category;
  }
  return name;
}

/**
 * 逐末端 DNF 渠道链求值。
 *
 * `matched` 与 `unmatched` 均经开放类别归一化并去重排序；普通读者满足
 * `matched ∪ unmatched = universe` 且二者互斥。系统全知恒放行且 `unmatched` 恒为空。
 */
export function evaluateTagFilter(
  input: FilterInput,
  reader: ReaderScope,
): FilterResult {
  const chains = normalizeTagChains(input.tags);
  const instances = reader.categoryInstances ?? {};
  const systemOmniscient =
    reader.tags.has(SYSTEM_OMNISCIENT_TAG) || reader.tags.has(FORCE_OMNISCIENT_TAG);
  const sysTagToken = reader.tags.has(SYSTEM_OMNISCIENT_TAG)
    ? SYSTEM_OMNISCIENT_TAG
    : FORCE_OMNISCIENT_TAG;

  const universe = new Set<string>();
  const matched = new Set<string>();

  for (const chain of chains) {
    for (const tag of chain) {
      const tok = tokenOf(tag, instances);
      universe.add(tok);
      if (reader.tags.has(tag) || (systemOmniscient && isSystemOmniscientTag(tag))) {
        matched.add(tok);
      }
    }
  }

  const satisfiedByTags =
    chains.length === 0 ||
    chains.some((chain) =>
      chain.every((tag) => reader.tags.has(tag) || (systemOmniscient && isSystemOmniscientTag(tag))),
    );

  if (systemOmniscient) {
    if (!satisfiedByTags) {
      matched.add(sysTagToken);
    }
    return {
      status: "pass",
      content: input.content,
      matched: [...matched].sort(),
      unmatched: [],
    };
  }

  const unmatched = [...universe].filter((tok) => !matched.has(tok)).sort();
  return {
    status: satisfiedByTags ? "pass" : "fail",
    content: satisfiedByTags ? input.content : null,
    matched: [...matched].sort(),
    unmatched,
  };
}
