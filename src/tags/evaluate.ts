/**
 * TAG 等级表达式求值器（纯逻辑，禁 IO/LLM/server/truth）。
 *
 * 判定式纯内容侧：T =（一级组 ∨）∧（二级组 ∨）∧ … ∧（二十级组 ∨）；空等级组
 * 无约束；无 TAG = 恒通过。等级是内容侧挂载处的属性，与 TAG 身份解绑；对象侧 =
 * 纯名称集合。等级分四段：感知层 1..P（世界包可配，缺省 1）、普通认知层 P+1..15、
 * 叙事全知储备 16..19、系统全知独占 20。
 *
 * 两类全知均为虚拟挂载（不落盘）：
 * - 叙事全知 = 全知权重（0..19，唯一语义来源）：权重 N 覆盖每一级 ≤ N 的非空组；
 *   永不触及 20 级。
 * - 系统全知 = 持系统全知 TAG（兼容别名强制全知）：独占 20 级；调用方以
 *   「系统全知 TAG + 权重 19」注入，因此同时覆盖 1..19 全部非空组。
 * 匹配扁平：等级只参与判定式，matched 从对象侧持有出发取交集。
 * 对象有效 TAG 集（落盘 ∪ 派生）与开放类别实例集由调用方注入，合并不在本层。
 */
import {
  FORCE_OMNISCIENT_TAG,
  OMNISCIENT_TAG,
  SYSTEM_OMNISCIENT_TAG,
  type TagCategory,
} from "./registry.js";

export const MIN_TAG_LEVEL = 1;
/** 等级上界：20 级 = 系统全知独占（任何作者/模板/GM 挂载一律拒绝）。 */
export const MAX_TAG_LEVEL = 20;
/** 内容侧作者/GM 可写的最高等级（叙事全知储备段上界）。 */
export const MAX_AUTHOR_TAG_LEVEL = 19;
/** 叙事全知权重值域 0..19：覆盖 ≤权重 的等级组，永不触及 20 级。 */
export const MAX_OMNISCIENCE_WEIGHT = 19;

/** 内容侧单条挂载：{TAG 名, 等级}。 */
export interface MountedTag {
  name: string;
  /** 等级 1-20：同级取 ∨、跨级取 ∧ */
  level: number;
}

/** 读者侧求值 scope（全部由调用方注入）。 */
export interface ReaderScope {
  /** 对象有效 TAG 集（落盘 ∪ 程序派生，调用方合并后的纯名称集合） */
  tags: ReadonlySet<string>;
  /** 叙事全知权重 0..19（默认 0 = 常规角色）；覆盖面的唯一语义来源，tags 集无需挂字面"全知" */
  omniscienceWeight?: number;
  /** 开放类别实例集（cid = 演员表 / channel = 活跃频道 / location = 当前地点名） */
  categoryInstances?: Partial<Record<TagCategory, ReadonlySet<string>>>;
}

export interface FilterInput {
  /** 抓取层取到的末端值，放行时原样返回 */
  content: unknown;
  /** 末端 tags 属性（内容侧挂载集合） */
  tags: readonly MountedTag[];
}

export type FilterStatus = "pass" | "fail";

export interface FilterResult {
  status: FilterStatus;
  /** pass → 原 content；fail → null */
  content: unknown;
  /** 双侧共同持有记号集（含虚拟挂载；开放类别命中归一化为类别名），去重排序 */
  matched: string[];
}

/** 记号归一化：开放类别实例命中报类别名，其余报 TAG 名本身。 */
function tokenOf(name: string, instances: Partial<Record<TagCategory, ReadonlySet<string>>>): string {
  for (const [category, set] of Object.entries(instances)) {
    if (set?.has(name)) return category;
  }
  return name;
}

/** 挂载身份键：名称 + 等级（等级是挂载身份的一部分，同名异级是两条独立挂载）。 */
function mountKey(mount: MountedTag): string {
  return `${mount.name}\u0000${mount.level}`;
}

/**
 * 挂载表增量变换（纯函数）：先拷贝 base，再叠加 addTags（按「名称 + 等级」去重保序），
 * 最后扣除命中 removeDetags（精确匹配名称与等级）的项。
 *
 * 硬保护：20 级（系统全知独占级）挂载绝不可被 removeDetags 剥离——系统全知只能由
 * 程序挂载与读取，任何内容侧 detags 都动不了它。
 */
export function applyTagDelta(
  base: readonly MountedTag[],
  addTags?: readonly MountedTag[],
  removeDetags?: readonly MountedTag[],
): MountedTag[] {
  const out: MountedTag[] = [];
  const seen = new Set<string>();
  for (const mount of base) {
    const key = mountKey(mount);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: mount.name, level: mount.level });
  }
  for (const mount of addTags ?? []) {
    const key = mountKey(mount);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: mount.name, level: mount.level });
  }
  if (removeDetags === undefined || removeDetags.length === 0) return out;
  const removed = new Set(removeDetags.map(mountKey));
  return out.filter((mount) => mount.level === MAX_TAG_LEVEL || !removed.has(mountKey(mount)));
}

/**
 * 逐末端过滤求值。matched 必须完整（分支键 = 记号集精确匹配），直接持有与虚拟挂载
 * 恒记录（开放类别命中归一化为类别名），去重排序。
 */
export function evaluateTagFilter(
  input: FilterInput,
  reader: ReaderScope,
): FilterResult {
  const weight = reader.omniscienceWeight ?? 0;
  if (!Number.isInteger(weight) || weight < 0 || weight > MAX_OMNISCIENCE_WEIGHT) {
    throw new RangeError(`全知权重必须是 0-${MAX_OMNISCIENCE_WEIGHT} 的整数，收到 ${weight}`);
  }

  // 按等级分组（同级取 ∨、跨级取 ∧）
  const byLevel = new Map<number, string[]>();
  for (const t of input.tags) {
    if (!Number.isInteger(t.level) || t.level < MIN_TAG_LEVEL || t.level > MAX_TAG_LEVEL) {
      throw new RangeError(`TAG 等级必须是 ${MIN_TAG_LEVEL}-${MAX_TAG_LEVEL} 的整数："${t.name}" 收到 ${t.level}`);
    }
    const list = byLevel.get(t.level);
    if (list) list.push(t.name);
    else byLevel.set(t.level, [t.name]);
  }

  const instances = reader.categoryInstances ?? {};
  const systemOmniscient =
    reader.tags.has(SYSTEM_OMNISCIENT_TAG) || reader.tags.has(FORCE_OMNISCIENT_TAG);
  const sysTagToken = reader.tags.has(SYSTEM_OMNISCIENT_TAG) ? SYSTEM_OMNISCIENT_TAG : FORCE_OMNISCIENT_TAG;
  const matched = new Set<string>();
  let pass = true;

  for (const [level, members] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    let satisfied = false;
    // 虚拟挂载：叙事全知权重覆盖 ≤N 级组（1..19）；系统全知独占 20 级
    const byWeight = level <= weight;
    const bySystem = level === MAX_TAG_LEVEL && systemOmniscient;
    if (byWeight) {
      matched.add(OMNISCIENT_TAG);
      satisfied = true;
    } else if (bySystem) {
      matched.add(sysTagToken);
      satisfied = true;
    }
    for (const name of members) {
      if (reader.tags.has(name)) {
        matched.add(tokenOf(name, instances));
        satisfied = true;
      }
    }
    if (!satisfied) pass = false;
  }

  return {
    status: pass ? "pass" : "fail",
    content: pass ? input.content : null,
    matched: [...matched].sort(),
  };
}
