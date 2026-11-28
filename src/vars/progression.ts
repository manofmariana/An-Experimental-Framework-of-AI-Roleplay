import { z } from "zod";
import { compileFormula, type CompiledFormula, type DiceLike } from "../shared/formula.js";
import {
  parseAbsPath,
  resolveAbsPath,
  type ContainerDecl,
  type DeclNode,
  type VarsTemplate,
} from "./template.js";
import { isTerminalInstance } from "./tree.js";

/**
 * 进度配置（世界包 progression.json → 档内 sys.progression）：经验曲线、加点目标表与技能流程参数。
 *
 * - expPath：经验所在路径，形如 `characters.{cid}.<相对路径>`；装配期按档内模板的
 *   角色根（框架字段与作者变量同树）解析到 number 末端，拒绝从动末端、数组与容器；
 * - curve：分段线性累计表——每段声明「到 untilLevel 为止，每级多少经验」，
 *   起始 1 级（0 经验）；一级一阈值 = 每段只覆盖一级；末段 null = 无上限；
 * - allocate：配置驱动的加点目标表——每个目标 = id + 绝对路径（与 expPath 同形） + 每点增量模式
 *   （fixed 固定值 / dice 掷骰公式）与可选启用门槛（等级 / tags 池）；缺省按
 *   stats 子树下所有名为 origin 的 number 末端展开，此时 perPoint 决定每点增量；
 * - skillOptions（缺省 3）：升级时生成几个技能候选，0 = 不做技能流程；
 *   skillChoices（缺省 1，当前只支持 1）：从候选里选几个；
 * - 缺文件 = 无升级机制（expPath/curve 都缺 = 纯事件式等级，仅点数按级发放）。
 *
 * 纯逻辑零 IO；等级反查/正查、加点目标启用判定与增量计算、等级变化结算与校验都在本模块。
 */

export const ProgressionSegmentSchema = z
  .object({
    /** 本段覆盖到的目标等级（含）；null = 无上限（必须是末段） */
    untilLevel: z.number().int().positive().nullable(),
    /** 该区间内每级所需经验 */
    perLevel: z.number().finite().positive(),
  })
  .strict();

/** 加点模式：fixed = 每点固定增量（可负可小数）；dice = 逐点按公式掷骰（表达式不得引用变量）。 */
export const AllocModeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fixed"), value: z.number().finite() }).strict(),
  z.object({ kind: z.literal("dice"), expr: z.string().min(1) }).strict(),
]);
export type AllocMode = z.infer<typeof AllocModeSchema>;

/** 加点目标的启用门槛（tags 与 minLevel 同时给出 = AND；缺省 = 恒启用）。 */
export const AllocGateSchema = z
  .object({
    /** 角色 tags 池（模板 union 的从动结果）须包含这些 TAG */
    tags: z.array(z.string().min(1)).optional(),
    /** 等级下限：level.current >= minLevel */
    minLevel: z.number().int().positive().optional(),
  })
  .strict();
export type AllocGateConfig = z.infer<typeof AllocGateSchema>;

/** 加点目标表（每个 target 的 id 与 path 均表内唯一；path = 绝对路径 `characters.{cid}.<路径>`）。 */
export const AllocateConfigSchema = z
  .object({
    targets: z.array(
      z
        .object({
          id: z.string().min(1),
          path: z.string().min(1),
          label: z.string().optional(),
          mode: AllocModeSchema.optional(),
          gate: AllocGateSchema.optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type AllocateConfig = z.infer<typeof AllocateConfigSchema>;

export const ProgressionConfigSchema = z
  .object({
    expPath: z.string().min(1).optional(),
    curve: z.array(ProgressionSegmentSchema).min(1).optional(),
    /** 每升一级发放的可分配点数 */
    pointsPerLevel: z.number().finite().nonnegative().default(3),
    /** 旧版每点增量（仅 allocate 缺省的 legacy 展开使用；显式目标表不看它） */
    perPoint: z.number().finite().positive().default(1),
    /** 加点目标表（缺省 = 按 stats 子树的 origin 末端展开） */
    allocate: AllocateConfigSchema.optional(),
    /** 降级语义：keep = upgraded 不随 current 下降（不重发）；regrant = 跟随下降（重修可重发） */
    downgrade: z.enum(["keep", "regrant"]).default("keep"),
    /** 技能生成候选数（0 = 不做技能流程；缺省 3） */
    skillOptions: z.number().int().nonnegative().default(3),
    /** 二次选择的候选数（当前实现只支持 1；缺省 1） */
    skillChoices: z.number().int().positive().default(1),
  })
  .strict();
export type ProgressionConfig = z.infer<typeof ProgressionConfigSchema>;

/** 加点目标的启用条件：tags = 角色 tags 池须包含全部项；minLevel = 等级下限；两者 AND。 */
export interface AllocGate {
  readonly tags: readonly string[];
  readonly minLevel?: number;
}

/** 编译后的加点目标（dice 模式带已编译公式；label 缺省已填为 id）。 */
export interface CompiledAllocTarget {
  id: string;
  path: string;
  label: string;
  mode: AllocMode;
  expr?: CompiledFormula;
  gate?: AllocGate;
}

/** 解析后的配置：expPath 已按档内模板校验并保存角色根内相对路径。 */
export interface CompiledProgression extends Omit<ProgressionConfig, "allocate"> {
  /** 经验末端的角色根内相对路径；无经验模式缺省 */
  expVarsPath?: string;
  /** 加点目标表（永远存在；allocate 缺省时按 legacy 口径展开） */
  allocate: CompiledAllocTarget[];
}

/** 编译校验（形状 + expPath 解析到作者 number 末端 + 加点目标表 + 曲线单调）；违规 = 抛错（装配拒装）。 */
export function compileProgression(raw: unknown, template: VarsTemplate): CompiledProgression {
  const cfg = ProgressionConfigSchema.parse(raw);
  if (cfg.skillChoices !== 1) {
    throw new Error(`progression.json：skillChoices 当前只支持 1（多选未实现），收到 ${cfg.skillChoices}`);
  }
  if ((cfg.expPath === undefined) !== (cfg.curve === undefined)) {
    throw new Error("progression.json：expPath 与 curve 必须同时给出（无经验模式 = 两者都省略）");
  }
  const { allocate: allocateConfig, ...rest } = cfg;
  const out: CompiledProgression = {
    ...rest,
    allocate:
      allocateConfig === undefined
        ? legacyAllocTargets(template, cfg.perPoint)
        : compileAllocTargets(allocateConfig, template),
  };
  if (cfg.expPath === undefined) {
    if (cfg.curve !== undefined) validateCurve(cfg.curve);
    return out;
  }
  const match = /^characters\.\{cid\}\.(.+)$/.exec(cfg.expPath);
  if (match === null) {
    throw new Error(`progression.json：expPath 必须形如 "characters.{cid}.<路径>"，收到 "${cfg.expPath}"`);
  }
  const rel = match[1]!;
  assertNumberTerminal(template.character, rel, cfg.expPath);
  validateCurve(cfg.curve!);
  out.expVarsPath = rel;
  return out;
}

/** 显式目标表编译：id 唯一、path 解析到可写 number 末端、dice 公式无变量标识符。 */
function compileAllocTargets(config: AllocateConfig, template: VarsTemplate): CompiledAllocTarget[] {
  const seen = new Set<string>();
  const seenPaths = new Set<string>();
  return config.targets.map((raw) => {
    if (seen.has(raw.id)) {
      throw new Error(`progression.json：allocate.targets 的 id 重复："${raw.id}"`);
    }
    seen.add(raw.id);
    if (seenPaths.has(raw.path)) {
      throw new Error(`progression.json：allocate.targets 的 path 重复："${raw.path}"`);
    }
    seenPaths.add(raw.path);
    if (!/^characters\.\{cid\}\./.test(raw.path)) {
      throw new Error(
        `progression.json：加点目标 "${raw.id}" 的 path 必须形如 "characters.{cid}.<路径>"，收到 "${raw.path}"`,
      );
    }
    let decl: DeclNode;
    try {
      const abs = parseAbsPath(raw.path);
      decl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: false });
    } catch {
      throw new Error(`progression.json：加点目标 "${raw.id}" 的 path "${raw.path}" 未在变量模板中声明`);
    }
    if (decl.kind !== "terminal" || decl.valueType !== "number") {
      throw new Error(`progression.json：加点目标 "${raw.id}" 的 path "${raw.path}" 必须解析到 number 末端`);
    }
    if (decl.formula !== undefined) {
      throw new Error(
        `progression.json：加点目标 "${raw.id}" 的 path "${raw.path}" 是从动变量，从动变量不可作为加点目标`,
      );
    }
    if ((raw.gate?.tags?.length ?? 0) > 0) {
      const tagsPool = template.characterVars.children["tags"];
      if (tagsPool === undefined || tagsPool.kind !== "terminal" || tagsPool.valueType !== "string_list") {
        throw new Error(`progression.json：加点目标 "${raw.id}" 使用 gate.tags 需要变量模板声明 tags 池`);
      }
    }
    const mode = raw.mode ?? ({ kind: "fixed", value: 1 } as const);
    const target: CompiledAllocTarget = {
      id: raw.id,
      path: raw.path,
      label: raw.label ?? raw.id,
      mode,
      ...(raw.gate !== undefined ? { gate: normalizeGate(raw.gate) } : {}),
    };
    if (mode.kind === "dice") {
      let expr: CompiledFormula;
      try {
        expr = compileFormula(mode.expr);
      } catch (err) {
        throw new Error(
          `progression.json：加点目标 "${raw.id}" 的 dice 表达式无法编译：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (expr.variables.length > 0) {
        throw new Error(
          `progression.json：加点目标 "${raw.id}" 的 dice 表达式含变量标识符（${expr.variables.join("、")}），只能使用数字/骰子项/函数`,
        );
      }
      target.expr = expr;
    }
    return target;
  });
}

/** 门槛规范化：tags 缺省为空表（仍保留 gate 本身，语义恒启用）。 */
function normalizeGate(gate: AllocGateConfig): AllocGate {
  return {
    tags: gate.tags ?? [],
    ...(gate.minLevel !== undefined ? { minLevel: gate.minLevel } : {}),
  };
}

/** legacy 展开：stats 子树下所有名为 origin 的 number 末端（递归容器，跳过数组），id = stats 相对路径。 */
function legacyAllocTargets(template: VarsTemplate, perPoint: number): CompiledAllocTarget[] {
  const stats = template.characterVars.children["stats"];
  if (stats === undefined || stats.kind !== "container") return [];
  const out: CompiledAllocTarget[] = [];
  collectLegacyTargets(stats, [], perPoint, out);
  return out;
}

function collectLegacyTargets(
  node: ContainerDecl,
  trail: readonly string[],
  perPoint: number,
  out: CompiledAllocTarget[],
): void {
  for (const [key, child] of Object.entries(node.children)) {
    if (child.kind === "container") {
      collectLegacyTargets(child, [...trail, key], perPoint, out);
      continue;
    }
    if (
      key !== "origin" ||
      child.kind !== "terminal" ||
      child.valueType !== "number" ||
      child.formula !== undefined ||
      trail.length === 0
    ) {
      continue;
    }
    const id = trail.join(".");
    out.push({
      id,
      path: `characters.{cid}.stats.${id}.origin`,
      label: id,
      mode: { kind: "fixed", value: perPoint },
    });
  }
}

function validateCurve(curve: readonly z.infer<typeof ProgressionSegmentSchema>[]): void {
  let previous = 1;
  for (let i = 0; i < curve.length; i += 1) {
    const seg = curve[i]!;
    if (seg.untilLevel === null) {
      if (i !== curve.length - 1) throw new Error("progression.json：无上限段（untilLevel=null）只能是最后一段");
      continue;
    }
    if (seg.untilLevel <= previous) {
      throw new Error(`progression.json：curve 的 untilLevel 必须严格递增（${seg.untilLevel} 未大于 ${previous}）`);
    }
    previous = seg.untilLevel;
  }
}

/** expPath 逐段解析到角色根的 number 末端（数组/容器/未声明/从动都拒）。 */
function assertNumberTerminal(root: ContainerDecl, dotted: string, raw: string): void {
  let node: DeclNode = root;
  for (const key of dotted.split(".")) {
    if (node.kind !== "container") throw new Error(`progression.json：expPath "${raw}" 不是普通对象路径`);
    const child: DeclNode | undefined = node.children[key];
    if (child === undefined) throw new Error(`progression.json：expPath "${raw}" 未在变量模板中声明（缺 "${key}"）`);
    node = child;
  }
  if (node.kind !== "terminal" || node.valueType !== "number") {
    throw new Error(`progression.json：expPath "${raw}" 必须解析到 number 末端`);
  }
  if (node.formula !== undefined) {
    throw new Error(`progression.json：expPath "${raw}" 是从动末端（值由公式维护，不能作为经验写入点）`);
  }
}

/**
 * 加点目标的绝对路径按实际角色代入（`{cid}` 是模板键名占位，不是遍历语法）。
 * 值读取/写入侧用它把配置路径展开成具体角色的路径。
 */
export function allocTargetPath(target: CompiledAllocTarget, cid: string): string {
  return target.path.split("{cid}").join(cid);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 读角色 vars 的 tags 池实例（{value: string[], tags: []} 外壳或裸数组；缺省/非 string[] = 空集）。 */
function readTagPool(vars: unknown): Set<string> {
  if (!isPlainRecord(vars)) return new Set();
  const raw = vars["tags"];
  const value = isTerminalInstance(raw) ? raw.value : raw;
  if (!Array.isArray(value)) return new Set();
  const out = new Set<string>();
  for (const item of value) {
    if (typeof item === "string") out.add(item);
  }
  return out;
}

/**
 * 加点目标启用判定：minLevel 未达 / tags 池缺 TAG 各自成段，两段同时不满足用「；」连接。
 * gate 缺省 = 恒启用；tags 判定读角色 vars.tags 池（模板 union 的从动结果）。
 */
export function gateState(
  gate: AllocGate | undefined,
  vars: unknown,
  level: { current: number },
): { open: boolean; reason?: string } {
  if (gate === undefined) return { open: true };
  const reasons: string[] = [];
  if (gate.minLevel !== undefined && level.current < gate.minLevel) {
    reasons.push(`需要等级 ${gate.minLevel}`);
  }
  const required = gate.tags ?? [];
  if (required.length > 0) {
    const owned = readTagPool(vars);
    const missing = required.filter((tag) => !owned.has(tag));
    if (missing.length > 0) reasons.push(`需要 TAG：${missing.join("、")}`);
  }
  return reasons.length === 0 ? { open: true } : { open: false, reason: reasons.join("；") };
}

/**
 * 单次加点的增量：fixed = points × value；dice = 逐点求值后求和，并返回逐点结果（rolls）。
 * dice 表达式在编译期已保证无变量标识符，求值作用域恒为空。
 */
export function allocDeltaOf(
  target: CompiledAllocTarget,
  points: number,
  roll: DiceLike,
): { delta: number; rolls?: number[] } {
  if (target.mode.kind === "fixed") return { delta: points * target.mode.value };
  const compiled = target.expr ?? compileFormula(target.mode.expr);
  const rolls: number[] = [];
  let delta = 0;
  for (let i = 0; i < points; i += 1) {
    const value = compiled.evaluate({}, roll);
    rolls.push(value);
    delta += value;
  }
  return { delta, rolls };
}

/** 当前角色可用的加点目标（门槛全过；label 供提示词/面板展示）。 */
export function openAllocTargets(
  allocate: readonly CompiledAllocTarget[],
  vars: unknown,
  level: { current: number },
): CompiledAllocTarget[] {
  return allocate.filter((target) => gateState(target.gate, vars, level).open);
}

/**
 * 从当前级升到下一级所需经验：目标等级（level+1）落在哪个 untilLevel 段，就用该段 perLevel。
 * 有限曲线覆盖不到 = 抛错（配置须以 null 段收尾或覆盖所有可达等级）。
 */
export function expToNext(curve: readonly z.infer<typeof ProgressionSegmentSchema>[], level: number): number {
  if (!Number.isInteger(level) || level < 1) throw new Error(`等级必须是 ≥1 的整数：${level}`);
  const target = level + 1;
  for (const seg of curve) {
    if (seg.untilLevel === null || target <= seg.untilLevel) return seg.perLevel;
  }
  throw new Error(`progression.json：曲线未覆盖等级 ${target}`);
}

/** 经验结算结果：升级后等级、结转余数、本次提升级数。 */
export interface ExpConsumption {
  level: number;
  exp: number;
  gained: number;
}

/**
 * 等级内相对经验结算：`exp` 是当前等级内已积累经验，溢出则升级并把余数结转下一级。
 * 升级不校验 `level` 与 `exp` 的一致性（调用方只在写 exp 时结算）。
 */
export function consumeExp(
  curve: readonly z.infer<typeof ProgressionSegmentSchema>[],
  level: number,
  exp: number,
): ExpConsumption {
  if (!Number.isFinite(exp)) throw new Error("经验必须是有限数值");
  let current = Math.max(1, Math.floor(level));
  let remaining = Math.max(0, exp);
  let gained = 0;
  for (;;) {
    const need = expToNext(curve, current);
    if (remaining + 1e-9 < need) break;
    remaining -= need;
    current += 1;
    gained += 1;
    if (gained > 10000) throw new Error("经验溢出过大：一次结算超过 10000 级，请检查曲线或数值");
  }
  return { level: current, exp: Math.max(0, remaining), gained };
}

/** 等级变化前的角色账本切片（事件式发点与降级语义的输入）。 */
export interface LevelLedgerSlice {
  level: { current: number; upgraded: number };
  bonus: number;
}

/** 等级变化结算结果：新账本 + 本次发放点数（0 = 未发放）。 */
export interface LevelChangeSettlement extends LevelLedgerSlice {
  credit: number;
}

/**
 * 事件式发点：只在 `level.current` 被程序写入时结算（两条写路径共用）。
 *
 * - 降级语义：`downgrade=regrant` 且新等级 < upgraded → 把 upgraded 下调到新等级（不产生负额度）；
 *   `keep` 不动；
 * - 发放额度 = `floor(newLevel − max(oldLevel, upgraded)) × pointsPerLevel`，只在 > 0 时加进 bonus
 *   （等级不增加绝不发点，故无需额外水位字段）。
 */
export function settleLevelChange(
  progression: Pick<CompiledProgression, "pointsPerLevel" | "downgrade">,
  before: LevelLedgerSlice,
  nextLevel: number,
): LevelChangeSettlement {
  let upgraded = before.level.upgraded;
  if (progression.downgrade === "regrant" && nextLevel < upgraded) upgraded = nextLevel;
  const baseline = Math.max(before.level.current, upgraded);
  // 只有增加才发（差额可为负：keep 降级不产生负额度）
  const credit = Math.max(0, Math.floor(nextLevel - baseline) * progression.pointsPerLevel);
  return {
    level: { current: nextLevel, upgraded },
    bonus: credit > 0 ? before.bonus + credit : before.bonus,
    credit,
  };
}

