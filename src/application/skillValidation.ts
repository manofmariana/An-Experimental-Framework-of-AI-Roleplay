/**
 * 技能候选框架校验（升级子对话与重开编辑共用）：
 * 取前 maxOptions 个；技能四必需键 + 可选 category schema + 角色内重名 + 动作八键/编译/路径口径 +
 * 动作名等于技能名 + 动作名在角色可见作用域内唯一（公共不得重名，候选间不得重名）。
 *
 * 只读传入 truth（不落账）；违规抛错 = 本次生成/应用尝试失败。
 */
import type { SkillCandidatePackage } from "../agents/skill.js";
import { ActionDefinitionSchema, assertActionScopeNameUnique, compileCharacterActions, compileWorldActions, type ActionDefinition } from "../truth/actionsStore.js";
import { compileCharacterSkills, formatSkillEffects, SkillDefinitionSchema, type SkillDefinition } from "../truth/skillsStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import type { SkillOptionSummary } from "../types.js";

/** 校验后的候选（技能/动作定义已过 schema 与编译闸）。 */
export interface ValidatedSkillOption {
  skill: SkillDefinition;
  action?: ActionDefinition | undefined;
}

/**
 * 框架侧候选校验（生成 parse 内 / 编辑应用前调用，违规抛错 → 统一重试通道）：
 * 取前 maxOptions 个；技能四必需键 + 可选 category schema + 角色内重名 + 动作八键/编译/路径口径 +
 * 动作名等于技能名 + 动作名在角色可见作用域内唯一（公共不得重名，候选间不得重名）。
 */
export function validateSkillCandidates(
  truth: TruthStores,
  cid: string,
  parsed: ParsedSys,
  pkg: SkillCandidatePackage,
  maxOptions: number,
): SkillCandidatePackage {
  const kept = pkg.options.slice(0, Math.max(1, maxOptions));
  if (kept.length === 0) throw new Error("技能生成未返回候选");
  const state = truth.characters.get(cid);
  const vars = state.vars;
  const template = parsed.template;
  const at = `characters.${cid}`;
  const existingSkills = Array.isArray(vars["skills"]) ? (vars["skills"] as unknown[]) : [];
  const existingActions = Array.isArray(vars["actions"]) ? (vars["actions"] as unknown[]) : [];

  const options: ValidatedSkillOption[] = kept.map((option) => {
    const skill = SkillDefinitionSchema.parse(option.skill);
    if (option.action === undefined) return { skill };
    const action = ActionDefinitionSchema.parse(option.action);
    if (action.name !== skill.name) {
      throw new Error(`动作名 "${action.name}" 必须等于技能名 "${skill.name}"（主动技能与动作按名字一一对应）`);
    }
    return { skill, action };
  });

  // 技能名角色内唯一（与既有 skills 一起整组编译）
  compileCharacterSkills(
    { ...vars, skills: [...existingSkills, ...options.map((option) => option.skill)] },
    template,
    `${at}.skills`,
  );

  const actions = options.flatMap((option) => (option.action === undefined ? [] : [option.action]));
  if (actions.length > 0) {
    // 动作定义八键/公式/路径口径（与既有私有定义一起整组编译；来源内 id/name 唯一）
    const privateSet = compileCharacterActions(
      { ...vars, actions: [...existingActions, ...actions] },
      template,
      `${at}.actions`,
    );
    // 执行者可见作用域内名字唯一：私有不得与公共重名（跨角色私有可同名）
    const publicSet = compileWorldActions(truth.world.world, template);
    assertActionScopeNameUnique(publicSet, privateSet, `${at}.actions`);
  }

  return { options };
}

/** 候选展示摘要（技能名/描述/效果人读文本/对应动作名；被动技能省略 action）。 */
export function skillOptionSummary(option: ValidatedSkillOption): SkillOptionSummary {
  return {
    name: option.skill.name,
    describe: option.skill.describe,
    effects: formatSkillEffects(option.skill.effects),
    ...(option.skill.category !== undefined ? { category: option.skill.category } : {}),
    ...(option.action !== undefined ? { action: option.action.name } : {}),
  };
}
