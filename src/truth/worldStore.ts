/**
 * world 内容根：纯变量树容器（纯内存，无 IO）。
 *
 * world.json = 变量树——含系统声明分支 time（唯一系统时间末端 clock，见
 * vars/systemWorld）；程序分支（结构三件套/计数键/pipeline）在 sys 根（sysStore），
 * 本根不持。时钟 = world.time.clock 绝对分钟标量（readWorldClock）；setClock 是时间
 * 推进的唯一写口（调度专用，保留 clock 外壳 tags），接线后写后整根级联（world 根 +
 * 声明了 time.* 依赖的角色根）。
 *
 * 每次变异只改内存；落盘由 GenerationRepository 在步边界整代提交（唯一写盘出口）。
 */
import { z } from "zod";
import type { DirectiveMode } from "../types.js";
import { readWorldClock, worldDirectiveTags } from "../vars/systemWorld.js";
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
   * 时钟级联接线：setClock 写 world.time.clock 后先级联 world 根，再对声明了 time.* 依赖的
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

  /** 世界时钟（绝对分钟标量）= world.time.clock 末端值。 */
  get clock(): number {
    return readWorldClock(this.data);
  }

  /** 临时指令视图：从 world.directives.{god,writing} 末端读取。 */
  get directives(): { god: string; writing: string } {
    const node = this.data["directives"];
    const rec = typeof node === "object" && node !== null && !Array.isArray(node)
      ? (node as Record<string, unknown>)
      : {};
    const readStr = (key: DirectiveMode): string => {
      const shell = rec[key];
      if (typeof shell === "object" && shell !== null && !Array.isArray(shell)) {
        const val = (shell as Record<string, unknown>)["value"];
        if (typeof val === "string") return val;
      }
      return "";
    };
    return { god: readStr("god"), writing: readStr("writing") };
  }

  /** 写入临时指令：外壳携带系统全知@最高级 TAG，产出标准 VarChange。 */
  setDirective(mode: DirectiveMode, text: string): VarChange {
    return this.writeRaw(`directives.${mode}`, {
      value: text,
      tags: [...worldDirectiveTags()],
    });
  }

  /** 清空指定模式的临时指令（置空字符串并保留系统全知 TAG；值未变不产出多余 VarChange）。 */
  clearDirectives(modes: readonly DirectiveMode[]): VarChange[] {
    const out: VarChange[] = [];
    const current = this.directives;
    for (const mode of modes) {
      if (current[mode] === "") continue;
      out.push(this.setDirective(mode, ""));
    }
    return out;
  }

  /** 未裁决突发视图：从 world.incident.{text,target_cids} 末端读取。 */
  get incident(): { text: string; target_cids: string[] } {
    const node = this.data["incident"];
    const rec = typeof node === "object" && node !== null && !Array.isArray(node)
      ? (node as Record<string, unknown>)
      : {};
    const textShell = rec["text"];
    const text =
      typeof textShell === "object" && textShell !== null && !Array.isArray(textShell)
        && typeof (textShell as Record<string, unknown>)["value"] === "string"
        ? ((textShell as Record<string, unknown>)["value"] as string)
        : "";
    const cidsShell = rec["target_cids"];
    const rawCids =
      typeof cidsShell === "object" && cidsShell !== null && !Array.isArray(cidsShell)
        ? (cidsShell as Record<string, unknown>)["value"]
        : undefined;
    const target_cids = Array.isArray(rawCids)
      ? rawCids.filter((item): item is string => typeof item === "string")
      : [];
    return { text, target_cids };
  }

  /** 写入未裁决突发：incident.text 挂载各目标 cid@1，incident.target_cids 记录目标列表。 */
  setIncident(text: string, targetCids: readonly string[]): VarChange[] {
    return [
      this.writeRaw("incident.text", {
        value: text,
        tags: targetCids.map((cid) => ({ name: cid, level: 1 })),
      }),
      this.writeRaw("incident.target_cids", {
        value: [...targetCids],
        tags: [],
      }),
    ];
  }

  /** 清空未裁决突发（已为空则不产生多余 VarChange）。 */
  clearIncident(): VarChange[] {
    const cur = this.incident;
    const node = this.data["incident"];
    const rec = typeof node === "object" && node !== null && !Array.isArray(node)
      ? (node as Record<string, unknown>)
      : {};
    const textShell = rec["text"];
    const textTags =
      typeof textShell === "object" && textShell !== null && !Array.isArray(textShell)
        && Array.isArray((textShell as Record<string, unknown>)["tags"])
        ? ((textShell as Record<string, unknown>)["tags"] as unknown[])
        : [];
    const out: VarChange[] = [];
    if (cur.text !== "" || textTags.length > 0) {
      out.push(this.writeRaw("incident.text", { value: "", tags: [] }));
    }
    if (cur.target_cids.length > 0) {
      out.push(this.writeRaw("incident.target_cids", { value: [], tags: [] }));
    }
    return out;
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
   * 时钟推进（调度专用写口）：经单一写入口的 program 通道写 `world.time.clock`
   * （保留外壳 tags；策略表 world.time.clock = 仅程序），产出该末端 VarChange；
   * 接线后同批追加 world 根级联与声明了 time.* 依赖的角色根级联。
   * generic/admin 通道由写入口策略拒绝。
   */
  setClock(to: number): VarChange[] {
    return writeWorldClock(this, to, this.clockCascade);
  }

  revertChange(change: VarChange): void {
    if (!change.path.startsWith("world.")) throw new Error(`worldStore 无法反向的路径: ${change.path}`);
    const world = JSON.parse(JSON.stringify(this.data)) as StateTree;
    const dotted = change.path.slice("world.".length);
    if (change.before_exists === false) {
      deleteByPath(world, dotted, dotted.startsWith("routes.") ? 1 : 0);
    } else {
      setByPath(world, dotted, change.before);
    }
    this.data = world;
  }

  /** 整体替换世界变量树（状态直编用）：先校验（记录形状 + world.time.clock 可回读），失败抛错不变更；级联由直编调用方随后触发。 */
  replaceWorld(world: unknown): void {
    const parsed = z.record(z.string(), z.unknown()).parse(world);
    readWorldClock(parsed); // world.time.clock 必备（缺失/畸形 = 拒写）
    this.data = parsed;
  }
}
