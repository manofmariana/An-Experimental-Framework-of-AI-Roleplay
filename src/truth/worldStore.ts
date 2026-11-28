/**
 * world 内容根：纯变量树容器（纯内存，无 IO）。
 *
 * world.json = {world: 变量树}——变量树含系统声明分支 time（时间锚五末端 + periods
 * 时段表，见 vars/systemWorld）；程序分支（结构三件套/计数键/pipeline）在 sys 根
 * （sysStore），本根不持。时钟 = world.time 锚派生（worldTimeToMinutes）；setClock
 * 是时间推进的唯一写口（调度专用，保留各末端外壳 tags）；接线后写后整根级联
 * （world 根 + 声明了 time.* 依赖的角色根）。
 *
 * 每次变异只改内存；落盘由 GenerationRepository 在步边界整代提交（唯一写盘出口）。
 */
import { z } from "zod";
import { readWorldTime, worldTimeToMinutes } from "../vars/systemWorld.js";
import { VarChangeSchema, deleteByPath, getByPath, makeVarChange, setByPath, type VarChange } from "./varChanges.js";
import { writeWorldClock, type ClockCascadeBinding } from "./varWrite.js";
import type { CharactersStore } from "./charactersStore.js";

export type StateTree = Record<string, unknown>;

/**
 * 步骤变化分段：
 * setup = 调度在该步执行前产生的变化（时钟跳转/周期计数/维护性 acted 清零/邀请激活 timer 弹出）；
 * effects = 本步 DecisionPackage/AdjudicationPackage 经效果规划器产生的变化。
 * 回滚倒序反转 effects 再倒序反转 setup。
 */
export const StepChangesSchema = z.object({
  setup: z.array(VarChangeSchema),
  effects: z.array(VarChangeSchema),
});
export type StepChanges = z.infer<typeof StepChangesSchema>;

/** 空分段（每次调用新建，防共享数组被改写）。 */
export function emptyStepChanges(): StepChanges {
  return { setup: [], effects: [] };
}

/**
 * 扁平化（先 setup 后 effects）：
 * 倒序反转该序列 ≡ 先倒序 effects 再倒序 setup——回滚/CommitPlan/测试断言共用一个出口。
 */
export function flatChanges(changes: StepChanges | undefined): VarChange[] {
  return [...(changes?.setup ?? []), ...(changes?.effects ?? [])];
}

/** world.json 文件 codec（schema_version 单点化后本文件不再盖章；树结构校验在装配/直编的 normalize）。 */
export const WorldFileSchema = z.object({ world: z.record(z.string(), z.unknown()) });
export type WorldFile = z.infer<typeof WorldFileSchema>;

export class WorldStore {
  private data: StateTree;
  /** 时钟级联接线（对端角色表 + 档内模板依赖）；未接线 = 仅写 time（裸 store 单测）。 */
  private clockCascade?: { characters: CharactersStore; deps: ClockCascadeBinding["deps"] };

  constructor(tree: StateTree) {
    this.data = JSON.parse(JSON.stringify(tree)) as StateTree;
  }

  /**
   * 时钟级联接线：setClock 写 world.time 后先级联 world 根，再对声明了 time.* 依赖的
   * 角色根级联（时钟未变 = 角色根不重算）。
   */
  bindClockCascade(characters: CharactersStore, deps: ClockCascadeBinding["deps"]): void {
    this.clockCascade = { characters, deps };
  }

  /** clone 后重绑：档内模板依赖随接线复制，对端换成 draft 的 characters 实例。 */
  rebindClockCascade(characters: CharactersStore): void {
    if (this.clockCascade !== undefined) {
      this.clockCascade = { characters, deps: this.clockCascade.deps };
    }
  }

  /** 整代提交的写盘数据源（world.json 的 world 载荷）。 */
  saveData(): StateTree {
    return this.data;
  }

  /** 数据整体替换（错误再同步用：对象身份保持，内容回到指定 Generation）。 */
  restoreData(tree: StateTree): void {
    this.data = JSON.parse(JSON.stringify(tree)) as StateTree;
  }

  get world(): StateTree {
    return this.data;
  }

  /** 世界时钟（分钟标量）= world.time 锚派生。 */
  get clock(): number {
    return worldTimeToMinutes(readWorldTime(this.data).anchor);
  }

  /**
   * 低层写入口（varWrite / 从动级联写回专用：调用方负责校验与级联触发；path = world
   * 树内点路径，值 = 该路径的整体新值）。产出真相根路径 VarChange（`world.…`）。
   * 本入口不触发级联（级联自身写回经此）；其余程序写走单一写入口。
   */
  writeRaw(path: string, value: unknown): VarChange {
    const world = JSON.parse(JSON.stringify(this.data)) as StateTree;
    const before = getByPath(world, path);
    setByPath(world, path, value);
    this.data = world;
    return makeVarChange(`world.${path}`, before, value);
  }

  /**
   * 时钟推进（调度专用写口）：经单一写入口的 program 通道写 `world.time`（整棵容器
   * `=`，保留各末端外壳 tags；策略表 world.time = 仅程序），产出 `world.time`
   * VarChange；接线后同批追加该根级联与世界根级联，以及声明了 time.* 依赖的角色根
   * 级联。generic/admin 通道由写入口策略拒绝。
   */
  setClock(to: number): VarChange[] {
    return writeWorldClock(this, to, this.clockCascade);
  }

  revertChange(change: VarChange): void {
    if (!change.path.startsWith("world.")) throw new Error(`worldStore 无法反向的路径: ${change.path}`);
    const world = JSON.parse(JSON.stringify(this.data)) as StateTree;
    const dotted = change.path.slice("world.".length);
    if (change.before_exists === false) deleteByPath(world, dotted);
    else setByPath(world, dotted, change.before);
    this.data = world;
  }

  /** 整体替换世界变量树（状态直编用）：先校验（记录形状 + time 锚可回读），失败抛错不变更；级联由直编调用方随后触发。 */
  replaceWorld(world: unknown): void {
    const parsed = z.record(z.string(), z.unknown()).parse(world);
    readWorldTime(parsed); // time 系统分支必备（缺失/畸形 = 拒写）
    this.data = parsed;
  }
}
