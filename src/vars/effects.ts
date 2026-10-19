/**
 * 数值规则扫描注册表（世界包 effects.json，纯逻辑，禁 IO/LLM/server/truth/application）。
 *
 * effects.json = {patterns: {patternId: {regex, flags?}}}：每个 pattern 是一条带命名
 * 捕获组的规则识别器——stat（目标名）、op（+ - * /）、value（数值），cond 可选（条件
 * 表达式，求值期按公式语言编译）。regex 必须能编译且含 stat/op/value 三个命名组；
 * flags 只允许空串或 "i"，匹配时始终附加 g（求值期逐文本匹配、每次匹配前重置
 * lastIndex）。解析产物 = {patterns: {id: {id, regex, matcher}}}，matcher 供从动求值
 * 复用。本模块只依赖 zod 与自身——模板解析与从动求值都消费本产物，不反向依赖。
 */
import { z } from "zod";

/** scan 绑定的聚合算子封闭集（sum = 加减轻重后乘除；count = 通过条件的贡献条数）。 */
export const SCAN_OPS = ["sum", "count"] as const;
export type ScanOp = (typeof SCAN_OPS)[number];

/** 单条规则：id = 注册表键，regex = 原文，matcher = 附加 g 的编译产物。 */
export interface EffectPattern {
  id: string;
  regex: string;
  matcher: RegExp;
}

/** 数值规则注册表（effects.json 的解析产物）。 */
export interface EffectsRegistry {
  patterns: Record<string, EffectPattern>;
}

/** 空注册表（世界包缺 effects.json 时使用）。 */
export const EMPTY_EFFECTS_REGISTRY: EffectsRegistry = { patterns: {} };

/** 规则必须携带的命名捕获组（stat = 目标名、op = 运算符、value = 数值）。 */
const REQUIRED_GROUPS = ["stat", "op", "value"] as const;

const PatternSpecSchema = z
  .object({ regex: z.string().min(1), flags: z.enum(["", "i"]).optional() })
  .strict();

const RegistrySchema = z
  .object({ patterns: z.record(z.string(), PatternSpecSchema).optional() })
  .strict();

/** 编译一条规则（始终附加 g；语法错误 = 抛错并指出 pattern id）。 */
function compileMatcher(id: string, regex: string, flags: string): RegExp {
  try {
    return new RegExp(regex, `${flags}g`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`数值规则 pattern "${id}" 的正则无法编译：${detail}`);
  }
}

/**
 * 严格解析 effects.json：顶层只允许 patterns，每个 pattern 只允许 regex / flags；
 * 正则必须能编译且含 stat/op/value 命名捕获组（按源码检测 `(?<name>`）。未知键、
 * 缺失命名组、编译失败一律抛错并指出 pattern id。
 */
export function parseEffectsRegistry(raw: unknown): EffectsRegistry {
  const parsed = RegistrySchema.parse(raw);
  const patterns: Record<string, EffectPattern> = {};
  for (const [id, spec] of Object.entries(parsed.patterns ?? {})) {
    for (const group of REQUIRED_GROUPS) {
      if (!spec.regex.includes(`(?<${group}>`)) {
        throw new Error(`数值规则 pattern "${id}" 缺少命名捕获组 "${group}"`);
      }
    }
    patterns[id] = { id, regex: spec.regex, matcher: compileMatcher(id, spec.regex, spec.flags ?? "") };
  }
  return { patterns };
}

/** 文件缺失（raw = null/undefined）= 空注册表；否则走严格解析。 */
export function parseEffectsRegistryOrEmpty(raw: unknown): EffectsRegistry {
  return raw === null || raw === undefined ? EMPTY_EFFECTS_REGISTRY : parseEffectsRegistry(raw);
}
