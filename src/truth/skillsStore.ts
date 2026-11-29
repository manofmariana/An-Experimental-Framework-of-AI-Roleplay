/**
 * 角色技能数据（characters.{cid}.skills）：形状契约与校验。
 *
 * 技能住在角色树的约定子树 `characters.{cid}.skills`——结构化数组，每个元素
 * = {name, describe, effects, attachtags, category?}：describe / effects 是供注入与人读的
 * 普通 string，attachtags 是 string_list 纯名集合，category 是世界包预置分类（可选，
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

/** 单个技能定义（四必需键 + 可选 category，strict；name 非空）。 */
export const SkillDefinitionSchema = z
  .object({
    name: z.string().min(1),
    describe: z.string(),
    effects: z.string(),
    attachtags: z.array(z.string()),
    category: z.string().min(1).optional(),
  })
  .strict();
export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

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
    const candidate = {
      name: readTerminal(normalized, elementDecl, "name"),
      describe: readTerminal(normalized, elementDecl, "describe"),
      effects: readTerminal(normalized, elementDecl, "effects"),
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
