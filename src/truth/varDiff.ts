import { makeVarChange, type VarChange } from "./varChanges.js";

/**
 * 状态树叶级 diff（状态直编并入当前步 StepChanges.effects 用）：对比替换前后的两棵变量树，
 * 产出与 StepChanges 相同路径约定的变更记录（world 域 `world.region.harbor.fog`、
 * characters 域树内相对路径 `characters.C1001.timer` / `characters.C1001.stats.HP.current`，
 * 其它域按传入前缀原样，数组按索引，如 `long_term_memory.3`）。
 * 入参 = 单树（characters 域传 cid → 实例树表）；单树存储下不存在存储层前缀。
 * 末端外壳（{value, tags?, detags?, formula?}）= 原子叶——与 varWrite 的末端级 VarChange
 * 同粒度，直编差异才能与 GM deltas 记录按同路径净额合并。非末端容器/数组元素/字典条目
 * 上的隐藏内容侧挂载槽（tags / detags）按整表比较，产出 `<路径>.tags` / `<路径>.detags`
 * 一条记录。
 *
 * 三类差异：
 * - 值变化：{path, before, after}；
 * - 路径新增：before=null + before_exists=false（反转 = 删除该路径并 prune 空父层）；
 * - 路径删除：before 保留原值 + after=null + after_exists=false
 *   （after_exists 是信息性标记——反转只依赖 before/before_exists，
 *   worldStore/charactersStore.revertChange 据此写回原值，不需要 after 侧）。
 *
 * 删除/新增以"差异子树的根"为粒度（整条子树一条记录，反转整体写回/删除）；
 * 数组长度差在尾部逐索引产出新增/删除记录。遍历顺序确定性
 * （先旧树键序、后新树新增键；数组按下标升序），保证可测。
 * 纯函数：无 IO、不改入参。
 */
export function diffStateTrees(oldTree: unknown, newTree: unknown, prefix: string): VarChange[] {
  const changes: VarChange[] = [];
  walk(oldTree, newTree, prefix, changes);
  return changes;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const SHELL_KEYS = new Set(["value", "tags", "detags", "formula"]);

/** 非末端节点的隐藏挂载槽键（整表比较，不逐条下钻成 `.tags.0.name` 之类假业务路径）。 */
const META_KEYS = new Set(["tags", "detags"]);

/** 末端外壳判定：键集 ⊆ {value, tags, formula} 且含 value（树模型容器子键禁用这三个保留名，无二义）。 */
function isShell(v: unknown): boolean {
  return isRecord(v) && "value" in v && Object.keys(v).every((k) => SHELL_KEYS.has(k));
}

/** 叶值相等（JSON 树只含可序列化值；undefined 防御性归一到 null）。 */
function leafEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function joinPath(prefix: string, key: string): string {
  return prefix === "" ? key : `${prefix}.${key}`;
}

function addChange(path: string, value: unknown): VarChange {
  return makeVarChange(path, undefined, value); // before=null + before_exists=false
}

function deleteChange(path: string, value: unknown): VarChange {
  const change = makeVarChange(path, value, null);
  change.after_exists = false; // 信息性标记：after 侧不存在（反转不依赖它）
  return change;
}

function walk(oldNode: unknown, newNode: unknown, path: string, out: VarChange[]): void {
  // 末端外壳 = 原子叶（任一侧是外壳即整体比较，不下钻 value/tags 字段）
  if (isShell(oldNode) || isShell(newNode)) {
    if (!leafEqual(oldNode, newNode)) out.push(makeVarChange(path, oldNode, newNode));
    return;
  }
  if (isRecord(oldNode) && isRecord(newNode)) {
    for (const key of Object.keys(oldNode)) {
      const childPath = joinPath(path, key);
      if (!(key in newNode)) out.push(deleteChange(childPath, oldNode[key]));
      else if (META_KEYS.has(key) && (Array.isArray(oldNode[key]) || Array.isArray(newNode[key]))) {
        if (!leafEqual(oldNode[key], newNode[key])) out.push(makeVarChange(childPath, oldNode[key], newNode[key]));
      } else walk(oldNode[key], newNode[key], childPath, out);
    }
    for (const key of Object.keys(newNode)) {
      if (!(key in oldNode)) out.push(addChange(joinPath(path, key), newNode[key]));
    }
    return;
  }
  if (Array.isArray(oldNode) && Array.isArray(newNode)) {
    const common = Math.min(oldNode.length, newNode.length);
    for (let i = 0; i < common; i++) walk(oldNode[i], newNode[i], joinPath(path, String(i)), out);
    for (let i = common; i < oldNode.length; i++) out.push(deleteChange(joinPath(path, String(i)), oldNode[i]));
    for (let i = common; i < newNode.length; i++) out.push(addChange(joinPath(path, String(i)), newNode[i]));
    return;
  }
  // 叶值变化（含记录/数组 ↔ 标量的类型替换：整体一条记录，反转整体写回）
  if (!leafEqual(oldNode, newNode)) out.push(makeVarChange(path, oldNode, newNode));
}
