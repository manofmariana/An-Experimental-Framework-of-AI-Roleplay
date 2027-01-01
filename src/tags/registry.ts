/**
 * TAG 协议常量与封闭开放类别枚举（纯逻辑，禁 IO/LLM/server/truth）。
 *
 * 任何非空自由 TAG 名天然可用，无需预登记。本模块只持有程序化内置 TAG 名常量、
 * 开放类别封闭枚举 {cid, channel, location} 与系统全知判定函数。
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

/** 系统全知 TAG：恒穿透任意 DNF 链条且不可被 detags/extend 干扰（GM / 正文渲染 / 状态栏全知模式）。 */
export const SYSTEM_OMNISCIENT_TAG = "系统全知";

/** 系统全知的历史名称（兼容别名：旧档与旧模板仍可能携带）。 */
export const FORCE_OMNISCIENT_TAG = "强制全知";

/** 后台角色附加 TAG（对象侧持纯名 = 感知后台角色）。 */
export const FAPPEAR_TAG = "fappear";

/** 判断 TAG 名是否为系统全知记号（含历史兼容别名强制全知）。 */
export function isSystemOmniscientTag(name: string): boolean {
  return name === SYSTEM_OMNISCIENT_TAG || name === FORCE_OMNISCIENT_TAG;
}
