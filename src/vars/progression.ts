import { z } from "zod";
import type { ContainerDecl, DeclNode, VarsTemplate } from "./template.js";

/**
 * 进度配置（世界包 progression.json → 档内 sys.progression）：经验曲线、加点参数与技能流程参数。
 *
 * - expPath：经验所在路径，形如 `characters.{cid}.vars.<相对路径>`；装配期按档内
 *   作者变量声明（characterVars）解析到 number 末端，拒绝系统分支与数组；
 * - curve：分段线性累计表——每段声明「到 untilLevel 为止，每级多少经验」，
 *   起始 1 级（0 经验）；一级一阈值 = 每段只覆盖一级；末段 null = 无上限；
 * - skillOptions（缺省 3）：升级时生成几个技能候选，0 = 不做技能流程；
 *   skillChoices（缺省 1，当前只支持 1）：从候选里选几个；
 * - 缺文件 = 无升级机制（expPath/curve 都缺 = 纯事件式等级，仅点数按级发放）。
 *
 * 纯逻辑零 IO；等级反查/正查、等级变化结算与校验都在本模块。
 */

export const ProgressionSegmentSchema = z
  .object({
    /** 本段覆盖到的目标等级（含）；null = 无上限（必须是末段） */
    untilLevel: z.number().int().positive().nullable(),
    /** 该区间内每级所需经验 */
    perLevel: z.number().finite().positive(),
  })
  .strict();

export const ProgressionConfigSchema = z
  .object({
    expPath: z.string().min(1).optional(),
    curve: z.array(ProgressionSegmentSchema).min(1).optional(),
    /** 每升一级发放的可分配点数 */
    pointsPerLevel: z.number().finite().nonnegative().default(3),
    /** 1 点可分配点数换算的属性增量 */
    perPoint: z.number().finite().positive().default(1),
    /** 降级语义：keep = upgraded 不随 current 下降（不重发）；regrant = 跟随下降（重修可重发） */
    downgrade: z.enum(["keep", "regrant"]).default("keep"),
    /** 技能生成候选数（0 = 不做技能流程；缺省 3） */
    skillOptions: z.number().int().nonnegative().default(3),
    /** 二次选择的候选数（当前实现只支持 1；缺省 1） */
    skillChoices: z.number().int().positive().default(1),
  })
  .strict();
export type ProgressionConfig = z.infer<typeof ProgressionConfigSchema>;

/** 解析后的配置：expPath 已按档内模板校验并保存 vars 相对路径。 */
export interface CompiledProgression extends ProgressionConfig {
  /** 经验末端的 vars 相对路径（character 根 = vars 树）；无经验模式缺省 */
  expVarsPath?: string;
}

/** 编译校验（形状 + expPath 解析到作者 number 末端 + 曲线单调）；违规 = 抛错（装配拒装）。 */
export function compileProgression(raw: unknown, template: VarsTemplate): CompiledProgression {
  const cfg = ProgressionConfigSchema.parse(raw);
  if (cfg.skillChoices !== 1) {
    throw new Error(`progression.json：skillChoices 当前只支持 1（多选未实现），收到 ${cfg.skillChoices}`);
  }
  if ((cfg.expPath === undefined) !== (cfg.curve === undefined)) {
    throw new Error("progression.json：expPath 与 curve 必须同时给出（无经验模式 = 两者都省略）");
  }
  const out: CompiledProgression = { ...cfg };
  if (cfg.expPath === undefined) {
    if (cfg.curve !== undefined) validateCurve(cfg.curve);
    return out;
  }
  const match = /^characters\.\{cid\}\.vars\.(.+)$/.exec(cfg.expPath);
  if (match === null) {
    throw new Error(`progression.json：expPath 必须形如 "characters.{cid}.vars.<路径>"，收到 "${cfg.expPath}"`);
  }
  const rel = match[1]!;
  assertNumberTerminal(template.characterVars, rel, cfg.expPath);
  validateCurve(cfg.curve!);
  out.expVarsPath = rel;
  return out;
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

/** expPath 逐段解析到作者子树的 number 末端（数组/容器/系统分支都拒）。 */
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
}

/** 累计经验 → 等级（起点 1 级 0 经验；末段用整除、超出有限曲线 = 封顶末级）。 */
export function levelForExp(curve: readonly z.infer<typeof ProgressionSegmentSchema>[], exp: number): number {
  if (!Number.isFinite(exp)) throw new Error("经验必须是有限数值");
  let remaining = Math.max(0, Math.floor(exp));
  let level = 1;
  for (const seg of curve) {
    if (remaining <= 0) break;
    if (seg.untilLevel === null) {
      level += Math.floor(remaining / seg.perLevel);
      remaining = 0;
      break;
    }
    const span = seg.untilLevel - level;
    if (span <= 0) continue;
    const cost = span * seg.perLevel;
    if (remaining + 1e-9 >= cost) {
      level = seg.untilLevel;
      remaining = Math.max(0, remaining - cost);
    } else {
      level += Math.floor(remaining / seg.perLevel + 1e-9);
      remaining = 0;
      break;
    }
  }
  return level;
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

/** 等级 → 达到该等级所需累计经验（与 levelForExp 互逆；曲线未覆盖 = 抛错）。 */
export function expForLevel(curve: readonly z.infer<typeof ProgressionSegmentSchema>[], level: number): number {
  if (!Number.isInteger(level) || level < 1) throw new Error(`等级必须是 ≥1 的整数：${level}`);
  let total = 0;
  let current = 1;
  for (const seg of curve) {
    if (current >= level) break;
    const target = seg.untilLevel === null ? level : Math.min(level, seg.untilLevel);
    if (target > current) {
      total += (target - current) * seg.perLevel;
      current = target;
    }
  }
  if (current < level) throw new Error(`progression.json：曲线未覆盖等级 ${level}`);
  return total;
}
