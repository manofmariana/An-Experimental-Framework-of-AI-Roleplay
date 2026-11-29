/**
 * 数值规则扫描注册表（世界包 effects.json，纯逻辑，禁 IO/LLM/server/truth/application）。
 *
 * effects.json = {
 *   patterns: {patternId: {regex, flags?}},
 *   groups?: {groupName: {stackable?, independentMultiplier?}}
 * }
 * patterns 是带命名捕获组的规则识别器——stat（目标名）、op（+ - * /）、value（数值），
 * 可选 percent（"%" 记号）与 cond（条件表达式，求值期按公式语言编译）。groups 只列
 * 例外：stackable 缺省 true（可叠加），independentMultiplier 缺省 false（普通乘区）；
 * "other" 是保留兜底，永远可叠加、普通乘区，不允许在 groups 中改写。缺 groups = 全部
 * 分类按缺省策略。
 *
 * regex 必须能编译且含 stat/op/value 三个命名组；flags 只允许空串或 "i"，匹配时始终
 * 附加 g（求值期逐文本匹配、每次匹配前重置 lastIndex）。解析产物 =
 * {patterns: {id: {id, regex, matcher}}, groups: {name: {stackable, independentMultiplier}}}，
 * matcher 供从动求值复用。本模块只依赖 zod 与自身——模板解析与从动求值都消费本产物，
 * 不反向依赖。
 */
import { z } from "zod";

/** scan 绑定的聚合算子封闭集（sum = 按组叠加；count = 有效词条数）。 */
export const SCAN_OPS = ["sum", "count"] as const;
export type ScanOp = (typeof SCAN_OPS)[number];

/** 单条规则：id = 注册表键，regex = 原文，matcher = 附加 g 的编译产物。 */
export interface EffectPattern {
  id: string;
  regex: string;
  matcher: RegExp;
}

/** 效果分类策略：两个开关互不影响。 */
export interface EffectGroupPolicy {
  /** true = 同类词条可叠加；false = 同类按桶取绝对值最大。 */
  stackable: boolean;
  /** true = 该分类的 percent 形成独立乘区；false = 普通乘区。 */
  independentMultiplier: boolean;
}

/** 数值规则注册表（effects.json 的解析产物）。 */
export interface EffectsRegistry {
  patterns: Record<string, EffectPattern>;
  groups: Record<string, EffectGroupPolicy>;
}

/** 缺省策略：可叠加、普通乘区。 */
export const DEFAULT_GROUP_POLICY: EffectGroupPolicy = {
  stackable: true,
  independentMultiplier: false,
};

/** 空注册表（世界包缺 effects.json 时使用）。 */
export const EMPTY_EFFECTS_REGISTRY: EffectsRegistry = { patterns: {}, groups: {} };

/** 规则必须携带的命名捕获组（stat = 目标名、op = 运算符、value = 数值）。 */
const REQUIRED_GROUPS = ["stat", "op", "value"] as const;

const PatternSpecSchema = z
  .object({ regex: z.string().min(1), flags: z.enum(["", "i"]).optional() })
  .strict();

const GroupPolicySchema = z
  .object({
    stackable: z.boolean().optional(),
    independentMultiplier: z.boolean().optional(),
  })
  .strict();

const RegistrySchema = z
  .object({
    patterns: z.record(z.string(), PatternSpecSchema).optional(),
    groups: z.record(z.string().min(1), GroupPolicySchema).optional(),
  })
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
 * 严格解析 effects.json：顶层只允许 patterns / groups，每个 pattern 只允许 regex / flags，
 * 每个 group 只允许 stackable / independentMultiplier；正则必须能编译且含 stat/op/value
 * 命名捕获组（按源码检测 `(?<name>`）。未知键、缺失命名组、编译失败、改写 other 一律抛错
 * 并指出 pattern/group id；groups 缺省 = 空表（全部分类按缺省策略）。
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
  const groups: Record<string, EffectGroupPolicy> = {};
  for (const [name, spec] of Object.entries(parsed.groups ?? {})) {
    if (name === "other") {
      throw new Error('效果分类 "other" 是保留兜底，不允许在 groups 中改写');
    }
    groups[name] = {
      stackable: spec.stackable ?? DEFAULT_GROUP_POLICY.stackable,
      independentMultiplier:
        spec.independentMultiplier ?? DEFAULT_GROUP_POLICY.independentMultiplier,
    };
  }
  return { patterns, groups };
}

/** 文件缺失（raw = null/undefined）= 空注册表；否则走严格解析。 */
export function parseEffectsRegistryOrEmpty(raw: unknown): EffectsRegistry {
  return raw === null || raw === undefined ? EMPTY_EFFECTS_REGISTRY : parseEffectsRegistry(raw);
}
