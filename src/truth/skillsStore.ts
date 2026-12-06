/**
 * 角色技能数据（characters.{cid}.skills）：形状契约与校验。
 *
 * 技能住在角色树的约定子树 `characters.{cid}.skills`——结构化数组，每个元素
 * = {name, describe, effects, attachtags, category?}：describe 是普通 string；effects 是
 * string 或键值映射（效果名 → {effect, group?}），两种形态都能经 formatSkillEffects 转成
 * 人读串；attachtags 是 string_list 纯名集合，category 是世界包预置分类（可选，
 * 缺省 other）；name 在角色内唯一。技能随角色变量树落账与回溯。
 *
 * 元素按档内变量模板解码（模板声明 = character 根 `skills` 结构化数组，元素类型 `skill`）：
 * 有实例无声明 = 拒装，声明但实例缺失 = 空技能表。本模块只做声明解码与形状/唯一性校验。
 */
import { z } from "zod";
import type { ContainerDecl, DeclNode, VarsTemplate } from "../vars/template.js";
import { normalizeInstance, readTerminal } from "../vars/tree.js";

/** 技能元素的必需键（多/少都拒）。 */
export const SKILL_DEFINITION_KEYS = ["name", "describe", "effects", "attachtags"] as const;
/** 技能元素的可选键。 */
export const SKILL_OPTIONAL_KEYS = ["category"] as const;
export type SkillDefinitionKey = (typeof SKILL_DEFINITION_KEYS)[number];

/** 单条结构化效果：effect 必填，group 为可选分组名。 */
export const SkillEffectEntrySchema = z
  .object({
    effect: z.string(),
    group: z.string().optional(),
  })
  .strict();
export type SkillEffectEntry = z.infer<typeof SkillEffectEntrySchema>;

/** 键值映射形态的效果表：动态键 = 效果名（非空），值 = 结构化条目。 */
export const SkillEffectsMapSchema = z.record(z.string().min(1), SkillEffectEntrySchema);
export type SkillEffectsMap = z.infer<typeof SkillEffectsMapSchema>;

/** 技能效果：自由文本 string 或键值映射。 */
export const SkillEffectsSchema = z.union([z.string(), SkillEffectsMapSchema]);
export type SkillEffects = z.infer<typeof SkillEffectsSchema>;

/** 单个技能定义（四必需键 + 可选 category，strict；name 非空）。 */
export const SkillDefinitionSchema = z
  .object({
    name: z.string().min(1),
    describe: z.string(),
    effects: SkillEffectsSchema,
    attachtags: z.array(z.string()),
    category: z.string().min(1).optional(),
  })
  .strict();
export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

/**
 * 效果的人读文本：string 原样返回；映射逐条格式化为
 * `效果名（分组）：效果`（分组缺省/空白时省略括号），以「；」拼接；空映射 = 空串。
 */
export function formatSkillEffects(effects: SkillEffects): string {
  if (typeof effects === "string") return effects;
  return Object.entries(effects)
    .map(([name, entry]) =>
      entry.group !== undefined && entry.group.trim() !== ""
        ? `${name}（${entry.group.trim()}）：${entry.effect}`
        : `${name}：${entry.effect}`,
    )
    .join("；");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 严格键闸：必需四键齐全，额外键只允许 category（消息带元素定位）。 */
function assertDefinitionKeys(element: Record<string, unknown>, at: string): void {
  const allowed = new Set<string>([...SKILL_DEFINITION_KEYS, ...SKILL_OPTIONAL_KEYS]);
  const extra = Object.keys(element).filter((key) => !allowed.has(key));
  const missing = SKILL_DEFINITION_KEYS.filter((key) => !Object.hasOwn(element, key));
  if (extra.length > 0 || missing.length > 0) {
    throw new Error(
      `${at} 的键必须为 ${SKILL_DEFINITION_KEYS.join("/")}（category 可选；多出 [${extra.join(", ")}]，缺少 [${missing.join(", ")}]）`,
    );
  }
}

/** 模板中的技能元素声明（character 根 `skills` 必须是结构化数组）；未声明 = null。 */
function declaredSkillElementDecl(template: VarsTemplate, at: string): ContainerDecl | null {
  let decl: DeclNode;
  try {
    decl = template.resolve("character", "skills");
  } catch {
    return null;
  }
  if (decl.kind !== "array") throw new Error(`${at} 在变量模板中必须是结构化数组`);
  return decl.element;
}

/**
 * 从角色变量树读取并校验技能数组（装配/续档/整代提交同一口径）。
 * 缺键 = 空技能表；带键但模板未声明 / 不是结构化数组 / 元素形状非法 / 角色内重名 = 拒装。
 */
export function compileCharacterSkills(
  vars: Record<string, unknown>,
  template: VarsTemplate,
  at: string,
): readonly SkillDefinition[] {
  const rawElements = vars["skills"];
  if (rawElements === undefined) return [];
  if (!Array.isArray(rawElements)) throw new Error(`${at} 必须是数组`);
  const elementDecl = declaredSkillElementDecl(template, at);
  if (elementDecl === null) throw new Error(`${at} 目录未在变量模板中声明`);

  const out: SkillDefinition[] = [];
  const seen = new Set<string>();
  for (const [index, element] of rawElements.entries()) {
    const elementAt = `${at}[${index}]`;
    if (!isPlainObject(element)) throw new Error(`${elementAt} 必须是对象`);
    assertDefinitionKeys(element, elementAt);
    let normalized: Record<string, unknown>;
    try {
      normalized = normalizeInstance(element, elementDecl, elementAt) as Record<string, unknown>;
    } catch (error) {
      throw new Error(`${elementAt} 元素结构非法：${errorText(error)}`);
    }
    const rawCategory =
      elementDecl.children["category"] === undefined
        ? undefined
        : readTerminal(normalized, elementDecl, "category");
    if (rawCategory !== undefined && typeof rawCategory !== "string") {
      throw new Error(`${elementAt} 的 category 必须是字符串`);
    }
    const effectsDecl = elementDecl.children["effects"];
    let effects: unknown;
    if (effectsDecl?.kind === "map") {
      // 映射形态：实例已按键名与末端类型校验，逐键解包为普通对象交给 schema。
      const rawEffects = normalized["effects"];
      const entries: Record<string, { effect: unknown; group?: unknown }> = {};
      for (const [name, rawEntry] of Object.entries(isPlainObject(rawEffects) ? rawEffects : {})) {
        const entry = isPlainObject(rawEntry) ? rawEntry : {};
        const effect = readTerminal(entry, effectsDecl.element, "effect");
        const group =
          effectsDecl.element.children["group"] === undefined
            ? undefined
            : readTerminal(entry, effectsDecl.element, "group");
        entries[name] = { effect, ...(group !== undefined ? { group } : {}) };
      }
      effects = entries;
    } else {
      effects = readTerminal(normalized, elementDecl, "effects");
    }
    const candidate = {
      name: readTerminal(normalized, elementDecl, "name"),
      describe: readTerminal(normalized, elementDecl, "describe"),
      effects,
      attachtags: readTerminal(normalized, elementDecl, "attachtags"),
      ...(rawCategory !== undefined ? { category: rawCategory } : {}),
    };
    let skill: SkillDefinition;
    try {
      skill = SkillDefinitionSchema.parse(candidate);
    } catch (error) {
      const detail =
        error instanceof z.ZodError
          ? error.issues.map((issue) => `${issue.path.join(".") || "(根)"}: ${issue.message}`).join("；")
          : errorText(error);
      throw new Error(`${elementAt} 定义形状非法：${detail}`);
    }
    if (skill.name.trim() === "") throw new Error(`${elementAt} 的 name 必须是非空字符串`);
    if (seen.has(skill.name)) throw new Error(`${at} 技能名重复: "${skill.name}"（角色内必须唯一）`);
    seen.add(skill.name);
    out.push(skill);
  }
  return out;
}

/**
 * 全体角色技能声明校验（装配/续档/整代提交同一口径）。
 */
export function compileAllCharacterSkills(
  characters: Readonly<Record<string, Record<string, unknown>>>,
  template: VarsTemplate,
): void {
  for (const [cid, state] of Object.entries(characters)) {
    compileCharacterSkills(state, template, `characters.${cid}.skills`);
  }
}
