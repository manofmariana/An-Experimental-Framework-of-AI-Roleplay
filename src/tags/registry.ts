/**
 * TAG 协议常量与封闭开放类别枚举（纯逻辑，禁 IO/LLM/server/truth）。
 *
 * 任何非空自由 TAG 名天然可用，无需预登记。本模块只持有程序化内置 TAG 名常量、
 * 开放类别封闭枚举 {cid, channel, location} 与等级分段常量。
 *
 * 等级值域分四段（同级取 ∨、异级取 ∧）：感知层 1..P（P = 世界包 perceptionLevels，
 * 缺省 1）、普通认知层 P+1..15、叙事全知储备 16..19、系统全知独占 20。系统全知
 * TAG 恒不可被作者挂载在任何等级；强制全知是它的兼容别名。
 */

/** 开放类别封闭枚举：命中归一化为类别名记号。 */
export const TAG_CATEGORIES = ["cid", "channel", "location"] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

/** 程序化内置 TAG 名称常量（供 UI 补全提示与协议引用；末三条 = 开放类别同名记号）。 */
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
