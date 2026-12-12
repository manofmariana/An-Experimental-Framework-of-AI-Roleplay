/**
 * TAG 注册表契约与校验（纯逻辑，禁 IO/LLM/server/truth）。
 *
 * 注册表 = 世界变量 `_sys.tagRegistry` 的 schema 唯一出处：名称即键，条目
 * {name, description?, condition?, category?, system?}。category = 封闭枚举
 * {cid, channel, location}——带 category 的条目 = 该类别的声明（实例合法性由
 * 程序判定、实例值不重复登记），无类别按名称登记。system 条目 = 程序化 TAG 的
 * 只读参考，与下方代码常量双向一致（任何层不得占用同名）；三个开放类别各有一条
 * 同名 system 类别条目（system + category 同现），加载时要求三条齐备。
 *
 * 等级值域分四段（同级取 ∨、异级取 ∧）：感知层 1..P（P = 世界包 perceptionLevels，
 * 缺省 1）、普通认知层 P+1..15、叙事全知储备 16..19、系统全知独占 20。系统全知
 * TAG 恒不可被作者挂载在任何等级；强制全知是它的兼容别名。
 */
import { z } from "zod";

/** 开放类别封闭枚举：命中归一化为类别名记号。 */
export const TAG_CATEGORIES = ["cid", "channel", "location"] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

/** 程序化 TAG 代码常量（注册表 system 条目的校验基准；末三条 = 开放类别同名条目）。 */
export const SYSTEM_TAG_NAMES = [
  "aud",
  "vis",
  "A",
  "V",
  "fappear",
  "全知",
  "系统全知",
  "强制全知",
  "upgrade",
  "bonus",
  ...TAG_CATEGORIES,
] as const;

/** 升级入口 TAG：角色有未处理等级时由对象侧池 union 的 upgradable 项并入（只门控升级入口/升级语法段）。 */
export const UPGRADE_TAG = "upgrade";

/** 余额播报 TAG：角色有可分配点数时由对象侧池 union 的 has_bonus 项并入（只门控余额播报）。 */
export const BONUS_TAG = "bonus";

/** 感知层层数：世界包可配 1..5，缺省 1（第一级 = 本能感知层）。 */
export const DEFAULT_PERCEPTION_LEVELS = 1;
export const MIN_PERCEPTION_LEVELS = 1;
export const MAX_PERCEPTION_LEVELS = 5;

/**
 * 进度门控挂载的等级：普通认知层最低级 = 感知层层数 + 1。
 * 与感知层同级（或同级取或的 cid 类属主挂载）无法单独门控；独立等级组才能让
 * 「池内无该 TAG」判 fail。
 */
export const PROGRESS_GATE_LEVEL = 2;

/** 进度门控挂载等级：感知层层数 P → 普通认知层最低级 P+1（缺省 2）。 */
export function progressGateLevel(perceptionLevels: number = DEFAULT_PERCEPTION_LEVELS): number {
  return perceptionLevels + 1;
}

/** 叙事全知储备段的下界：16..19 供世界包自定义多档穿透阶梯（永不触及 20）。 */
export const NARRATIVE_OMNISCIENCE_MIN_LEVEL = 16;

/** 叙事全知虚拟挂载记号（求值时按非空等级组追加，不落盘）。 */
export const OMNISCIENT_TAG = "全知";

/** 系统全知 TAG：独占 20 级、穿透 1–20 级全部非空组（GM / 正文渲染 / 状态栏全知模式）。 */
export const SYSTEM_OMNISCIENT_TAG = "系统全知";

/** 系统全知的历史名称（兼容别名：旧档与旧模板仍可能携带）。 */
export const FORCE_OMNISCIENT_TAG = "强制全知";

/** 后台角色末端的虚拟挂载 TAG（不落盘；对象侧持纯名 = 感知后台 escape hatch）。 */
export const FAPPEAR_TAG = "fappear";

/**
 * fappear 虚拟挂载的等级：19 级（叙事全知储备段上界）。系统全知（20 级独占 +
 * 权重 19）与最高叙事全知（权重 19）覆盖；权重 0–18 的读者不可见，除非持 fappear 纯名。
 */
export const FAPPEAR_LEVEL = 19;

const ConditionOpSchema = z.enum(["eq", "ne", "lt", "le", "gt", "ge", "between", "contains"]);

const ConditionSchema = z
  .object({
    /** 读者变量树模板路径 */
    path: z.string().min(1),
    op: ConditionOpSchema,
    /** between = [下限, 上限]（闭区间）；其余 = 原始值 */
    value: z.union([z.string(), z.number(), z.boolean(), z.tuple([z.number(), z.number()])]),
  })
  .superRefine((c, ctx) => {
    const isTuple = Array.isArray(c.value);
    if (c.op === "between" && !isTuple) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "between 的 value 必须是 [下限, 上限]" });
    }
    if (c.op !== "between" && isTuple) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "仅 between 允许数组 value" });
    }
  });

const TagEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  condition: ConditionSchema.optional(),
  category: z.enum(TAG_CATEGORIES).optional(),
  system: z.literal(true).optional(),
});

const TagRegistrySchema = z.record(z.string(), TagEntrySchema);

export type ConditionOp = z.infer<typeof ConditionOpSchema>;
export type TagCondition = z.infer<typeof ConditionSchema>;
export type TagRegistryEntry = z.infer<typeof TagEntrySchema>;
export type TagRegistry = Record<string, TagRegistryEntry>;

/**
 * 解析并校验注册表：键名 = 条目名、system 条目与代码常量双向一致
 * （system: true 必须在常量内；常量名不得被非 system 条目占用）、类别声明唯一、
 * 三个开放类别的同名 system 类别条目齐备（cid/channel/location 各一，缺一则拒装）。
 */
export function parseTagRegistry(data: unknown): TagRegistry {
  const raw = TagRegistrySchema.parse(data);
  const systemNames = new Set<string>(SYSTEM_TAG_NAMES);
  const seenCategories = new Set<string>();
  for (const [key, entry] of Object.entries(raw)) {
    if (key !== entry.name) {
      throw new Error(`TAG 注册表键名不一致：键 "${key}" ≠ 名称 "${entry.name}"`);
    }
    const isSystemName = systemNames.has(entry.name);
    if (entry.system === true && !isSystemName) {
      throw new Error(`未知 system TAG："${entry.name}" 不在代码常量内`);
    }
    if (entry.system !== true && isSystemName) {
      throw new Error(`程序化 TAG 名称被非 system 条目占用："${entry.name}"`);
    }
    if (entry.category !== undefined) {
      if (seenCategories.has(entry.category)) {
        throw new Error(`TAG 类别重复声明："${entry.category}"`);
      }
      seenCategories.add(entry.category);
    }
  }
  for (const category of TAG_CATEGORIES) {
    const entry = raw[category];
    if (entry === undefined || entry.system !== true || entry.category !== category) {
      throw new Error(`TAG 注册表缺 system 类别条目："${category}"`);
    }
  }
  return raw;
}
