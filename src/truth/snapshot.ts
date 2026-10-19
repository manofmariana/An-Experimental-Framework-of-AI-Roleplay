// ---------------------------------------------------------------------------
// 只读快照与恒冻结
// ---------------------------------------------------------------------------

/** 递归 readonly 映射：查询出口（getState/getEvents/snapshot 等）的返回类型，编译期挡写入。 */
export type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

/**
 * 递归 Object.freeze（恒冻结策略：本地私有应用，无生产模式分叉）。
 * 接线点：GenerationRepository.loadGeneration 返回前 + GameSession 每次 commit/adopt 后——
 * 让绕过 VarChange/校验的越界写入在测试中立刻抛 TypeError，而不是静默污染真相。
 * 幂等（重复冻结同一对象安全）；Store 内部变异全部是容器级替换式，不受冻结影响。
 */
export function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
