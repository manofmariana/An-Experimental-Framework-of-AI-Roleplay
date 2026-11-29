import { z } from "zod";
import { renderPrompt, type RenderHost } from "../compile/render.js";
import { validateTemplate } from "../compile/template.js";
import type { Display } from "../display.js";
import type { ChatMessage, ChatPort } from "../llm/chatPort.js";
import { ActionDefinitionSchema } from "../truth/actionsStore.js";
import { PROMPT_MATRIX, type PromptsStore } from "../truth/promptsStore.js";
import { SkillDefinitionSchema } from "../truth/skillsStore.js";
import type { PreviousSkillRound } from "../types.js";
import { extractJson } from "./json.js";
import { runStructuredActivation } from "./structuredActivation.js";

/**
 * 技能候选：一个选项 = 一份技能数据（四必需键 + 可选 category）+ 可选的对应主动技能动作定义（八键）。
 * 主动技能与动作按名字一一对应（action.name === skill.name），被动技能省略 action。
 */
export const SkillCandidateOptionSchema = z
  .object({
    skill: SkillDefinitionSchema,
    action: ActionDefinitionSchema.optional(),
  })
  .strict();
export type SkillCandidateOption = z.infer<typeof SkillCandidateOptionSchema>;

/** 技能生成输出：候选数组（至少 1 个；实际取用数量由进度配置的上限截断）。 */
export const SkillCandidatePackageSchema = z
  .object({ options: z.array(SkillCandidateOptionSchema).min(1) })
  .strict();
export type SkillCandidatePackage = z.infer<typeof SkillCandidatePackageSchema>;

/** 生成请求的逐调用参数（数量/既有技能名/可加点项 = 数据面，模板只管格式与上下文）。 */
export interface SkillGenerationRequest {
  /** 需要生成的候选数（进度配置 skillOptions） */
  count: number;
  /** 角色已有技能名（候选不得重名） */
  existingSkills: readonly string[];
  /** 当前可分配点数（加点结算后的 bonus 余额） */
  availablePoints: number;
  /** 可加点属性名（stats 下 origin 末端的相对路径） */
  allocatable: readonly string[];
  /** 同一升级事件内前几轮已完成的选择（显式注入后续轮次上下文） */
  previousRounds: readonly PreviousSkillRound[];
  /** 框架侧校验（技能/动作编译 + 作用域唯一性）；抛错即本次尝试失败（走统一重试） */
  validate: (pkg: SkillCandidatePackage) => SkillCandidatePackage;
}

/**
 * 无状态技能生成 activation（第四个 activation 对象）：输入 = 该角色的面板/等级/属性与
 * 动作目录（公共 ∪ 私有，作强度与设定参考），输出 = 结构化候选（技能四必需键 + 可选 category + 可选动作八键）。
 * 与角色 activation 同持档内 PromptsStore；注入内容由投影层按 character 读者现算。
 */
export class SkillActivation {
  constructor(private llm: ChatPort, private prompts: PromptsStore) {}

  async generate(
    host: RenderHost,
    request: SkillGenerationRequest,
    turn: number,
    signal: AbortSignal,
    display?: Display,
  ): Promise<{ raw: string; pkg: SkillCandidatePackage }> {
    if (host.reader.kind !== "character") throw new Error("技能 activation 需要 character 读者投影");
    const catalog = this.prompts.placeholders();
    const template = validateTemplate(
      this.prompts.template(PROMPT_MATRIX.skill.generate),
      Object.keys(catalog),
    );
    const messages: ChatMessage[] = [
      ...renderPrompt(template, catalog, host),
      { role: "user", content: renderGenerationRequest(request) },
    ];
    return runStructuredActivation<SkillCandidatePackage>({
      port: this.llm,
      agentName: `skill:${host.reader.cid}`,
      seq: turn,
      messages,
      signal,
      ...(display !== undefined ? { display } : {}),
      parse: (text) => request.validate(SkillCandidatePackageSchema.parse(extractJson(text))),
      failureLabel: `技能生成解析失败（${host.readerLabel}）`,
    });
  }
}

/** 逐调用生成要求（数量 + 既有技能名 + 可加点项 + 前几轮已选；数据原样注入，不做模板拼接）。 */
function renderGenerationRequest(request: SkillGenerationRequest): string {
  const existing =
    request.existingSkills.length === 0 ? "（无）" : request.existingSkills.join("、");
  const allocatable =
    request.allocatable.length === 0 ? "（无）" : request.allocatable.join("、");
  const lines = [
    "# 生成要求",
    `本次生成 ${request.count} 个技能选项。`,
    `角色已有技能（候选不得与之重名）：${existing}`,
    `加点结算后的可分配点数：${request.availablePoints}；可加点属性：${allocatable}`,
    ...renderPreviousRounds(request.previousRounds),
  ];
  return lines.join("\n");
}

/** 前几轮摘要（同一升级事件内）：候选名清单 + 该轮最终选择/放弃/失败原因。 */
function renderPreviousRounds(rounds: readonly PreviousSkillRound[]): string[] {
  if (rounds.length === 0) return [];
  const lines = ["# 前几轮（同一次升级事件内已完成；已选技能不得再作为候选）"];
  for (const round of rounds) {
    const candidates = round.candidates.length === 0 ? "（无候选）" : round.candidates.join("、");
    const outcome =
      round.chosen !== null
        ? `选择：${round.chosen}`
        : round.note !== undefined
          ? `未获得：${round.note}`
          : "放弃";
    lines.push(`第 ${round.round} 轮：候选 [${candidates}] → ${outcome}`);
  }
  return lines;
}
