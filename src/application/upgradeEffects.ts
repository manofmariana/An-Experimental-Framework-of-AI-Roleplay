/**
 * 升级 marker 结算（planner 内调用；先于动作与其它标记）。
 *
 * 语义：可用点数 = `bonus + max(0, current − upgraded) × pointsPerLevel`；
 * 每个 `target` 解析到 `vars.stats.<target>.origin`（number 末端），
 * 按 `points × perPoint` 累加；随后账本 `bonus = 可用 − 花费`、`upgraded = current`
 * 经 setVars 落账（tags 池随等级重算）。非法（无配置/超池/目标未声明）= 抛错整步拒绝。
 *
 * 只变异传入的 draft/live 视图并返回 VarChange[]；永不持久化。
 */
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, type VarWriteDeps } from "../truth/varWrite.js";
import type { UpgradeAllocation, UpgradeMarker } from "../types.js";
import type { CompiledProgression } from "../vars/progression.js";
import { readTerminal } from "../vars/tree.js";
import type { ContainerDecl, TerminalDecl } from "../vars/template.js";

export interface UpgradeRuntime {
  progression: CompiledProgression;
  /** varWrite 依赖（模板 + 名称/类别上下文）。 */
  writeDeps: VarWriteDeps;
}

/** 升级摘要（step result.upgrade 的数据源）。 */
export interface UpgradeSummary {
  level: number;
  spent: number;
  remaining: number;
  allocations: UpgradeAllocation[];
}

export interface UpgradeResult {
  changes: VarChange[];
  upgrade: UpgradeSummary;
}

/** 可用点数（bonus 余额 + 未兑现等级的发放额度；降级不产生负额度）。 */
export function availablePoints(
  progression: Pick<CompiledProgression, "pointsPerLevel">,
  bonus: number,
  level: { current: number; upgraded: number },
): number {
  return bonus + Math.max(0, level.current - level.upgraded) * progression.pointsPerLevel;
}

export function executeUpgradeMarker(
  draft: TruthStores,
  ctx: { cid: string; marker: UpgradeMarker; runtime: UpgradeRuntime },
): UpgradeResult {
  const { cid, marker, runtime } = ctx;
  const { progression, writeDeps } = runtime;
  const state = draft.characters.get(cid);
  const available = availablePoints(progression, state.bonus, state.level);
  const spent = marker.allocations.reduce((sum, item) => sum + item.points, 0);
  if (spent > available) {
    throw new Error(`可分配点数不足：可用 ${available}，本次请求 ${spent}`);
  }
  const deltas = marker.allocations.map((item) => allocDelta(cid, item, progression, writeDeps));
  const changes = applyVarDeltas(draft, deltas, writeDeps);
  // 账本：已发未花与已兑现等级同批置位（等级变化触发 tags 池重算 → 升级 TAG 消失）
  changes.push(
    ...draft.characters.setVars(cid, {
      level: { current: state.level.current, upgraded: state.level.current },
      bonus: available - spent,
      pending: available - spent,
    }),
  );
  return {
    changes,
    upgrade: {
      level: state.level.current,
      spent,
      remaining: available - spent,
      allocations: marker.allocations,
    },
  };
}

/** 单条加点 → `characters.{cid}.vars.stats.<target>.origin` 的 += delta（先按声明校验）。 */
function allocDelta(
  cid: string,
  item: UpgradeAllocation,
  progression: CompiledProgression,
  deps: VarWriteDeps,
): { path: string; op: "+="; value: number } {
  resolveOriginDecl(deps.template.characterVars, item.target);
  return {
    path: `characters.${cid}.vars.stats.${item.target}.origin`,
    op: "+=",
    value: item.points * progression.perPoint,
  };
}

/** 声明侧解析 `stats.<target>.origin`：必须是 number 末端。 */
function resolveOriginDecl(root: ContainerDecl, target: string): TerminalDecl {
  let node: unknown = root;
  for (const key of ["stats", ...target.split("."), "origin"]) {
    if (typeof node !== "object" || node === null || (node as { kind?: string }).kind !== "container") {
      throw new Error(`升级目标 "${target}" 不可用：路径不可解析`);
    }
    const child = (node as ContainerDecl).children[key];
    if (child === undefined) throw new Error(`升级目标 "${target}" 未在变量模板中声明（缺 "${key}"）`);
    node = child;
  }
  const decl = node as { kind: string; valueType?: string };
  if (decl.kind !== "terminal" || decl.valueType !== "number") {
    throw new Error(`升级目标 "${target}" 的 origin 不是 number 末端`);
  }
  return decl as TerminalDecl;
}

/** 只读校验（面板/测试共用）：目标是否可加点（声明 + 实例值均为 number）。 */
export function isAllocatable(stores: TruthStores, cid: string, target: string, deps: VarWriteDeps): boolean {
  try {
    resolveOriginDecl(deps.template.characterVars, target);
    const value = readTerminal(stores.characters.get(cid).vars, deps.template.characterVars, `stats.${target}.origin`);
    return typeof value === "number";
  } catch {
    return false;
  }
}

/** 可加点属性（面板枚举）：target = stats 下相对路径，origin/max/current 为实例当前值。 */
export interface AllocatableAttribute {
  target: string;
  origin: number;
  max?: number;
  current?: number;
}

/** 枚举 `stats` 子树下所有名为 origin 的 number 末端（有实例才列出；数组分支跳过）。 */
export function collectAllocatable(template: ContainerDecl, instance: unknown): AllocatableAttribute[] {
  const stats = template.children["stats"];
  if (stats === undefined || stats.kind !== "container") return [];
  const root = isPlainRecord(instance) ? instance["stats"] : undefined;
  const out: AllocatableAttribute[] = [];
  walk(stats, root, [], out);
  return out;
}

function walk(
  node: ContainerDecl,
  instance: unknown,
  trail: readonly string[],
  out: AllocatableAttribute[],
): void {
  const record = isPlainRecord(instance) ? instance : {};
  for (const [key, child] of Object.entries(node.children)) {
    const childInst = record[key];
    if (child.kind === "container") {
      walk(child, childInst, [...trail, key], out);
      continue;
    }
    if (key !== "origin" || child.kind !== "terminal" || child.valueType !== "number") continue;
    if (trail.length === 0) continue;
    const origin = terminalNumber(childInst);
    if (origin === undefined) continue;
    const max = terminalNumber(record["max"]);
    const current = terminalNumber(record["current"]);
    out.push({
      target: trail.join("."),
      origin,
      ...(max === undefined ? {} : { max }),
      ...(current === undefined ? {} : { current }),
    });
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function terminalNumber(value: unknown): number | undefined {
  if (!isPlainRecord(value)) return undefined;
  const raw = value["value"];
  return typeof raw === "number" ? raw : undefined;
}
