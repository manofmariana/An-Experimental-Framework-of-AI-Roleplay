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

/** 通用结构化实例生成单条输出：模板类型实例 + 可选动作定义 + 可选映射键名。 */
export const GeneratedInstanceEntrySchema = z
  .object({
    instance: z.record(z.string(), z.unknown()),
    action: ActionDefinitionSchema.optional(),
    key: z.string().min(1).optional(),
  })
  .strict();
export type GeneratedInstanceEntry = z.infer<typeof GeneratedInstanceEntrySchema>;

/** 通用结构化实例生成输出包（至少 1 条）。 */
export const InstanceGenerationPackageSchema = z
  .object({
    items: z.array(GeneratedInstanceEntrySchema).min(1),
  })
  .strict();
export type InstanceGenerationPackage = z.infer<typeof InstanceGenerationPackageSchema>;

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

/** 通用结构化实例生成请求（三源注入：目标与 Schema + 当前情境投影 + 定向规格）。 */
export interface InstanceGenerationRequest<T = InstanceGenerationPackage> {
  typeName: string;
  targetPath: string;
  mode: "append" | "set";
  count: number;
  /** 第 3 源：定向规格 */
  spec: string;
  /** 目标自定义类型（及允许嵌套类型）的模板 Schema 摘要文本 */
  schemaSummary: string;
  /** 允许嵌套类型白名单（可选） */
  allowedNestedTypes?: readonly string[] | undefined;
  /** 是否允许附带主动动作 */
  withAction: boolean;
  /** 是否标注含叙事性完成回调 */
  needsGmOnComplete?: boolean | undefined;
  /** 目标容器已有条目名称/键防重列表 */
  existingNames: readonly string[];
  /** 框架侧严格校验（normalizeInstance + validateRequiredNodes + 动作编译/唯一性）；抛错触发重试 */
  validate: (pkg: InstanceGenerationPackage) => T;
}

/**
 * 无状态通用生成 activation（第四个 activation 对象）：复用 PROMPT_MATRIX.skill.generate，
 * 既支持升级流程的技能候选生成（generate，character 读者），也支持按模板自定义类型驱动的
 * 通用结构化实例生成（generateInstances，兼容 character 与 gm 读者投影）。
 * 与角色 activation 同持档内 PromptsStore；注入内容由投影层逐调用现算。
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

  async generateInstances<T = InstanceGenerationPackage>(
    host: RenderHost,
    request: InstanceGenerationRequest<T>,
    turn: number,
    signal: AbortSignal,
    display?: Display,
  ): Promise<{ raw: string; pkg: T }> {
    if (host.reader.kind !== "character" && host.reader.kind !== "gm") {
      throw new Error("通用实例生成 activation 需要 character 或 gm 读者投影");
    }
    const agentName = host.reader.kind === "character" ? `skill:${host.reader.cid}` : "skill:world";
    const catalog = this.prompts.placeholders();
    const template = validateTemplate(
      this.prompts.template(PROMPT_MATRIX.skill.generate),
      Object.keys(catalog),
    );
    const messages: ChatMessage[] = [
      ...renderPrompt(template, catalog, host),
      { role: "user", content: renderInstanceGenerationRequest(request) },
    ];
    return runStructuredActivation<T>({
      port: this.llm,
      agentName,
      seq: turn,
      messages,
      signal,
      ...(display !== undefined ? { display } : {}),
      parse: (text) => request.validate(InstanceGenerationPackageSchema.parse(extractJson(text))),
      failureLabel: `通用实例生成解析失败（${host.readerLabel}）`,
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

/** 通用结构化实例生成逐调用 user 消息（三源注入：目标与 Schema + 情境投影 + 定向规格与防重/输出契约）。 */
function renderInstanceGenerationRequest<T>(request: InstanceGenerationRequest<T>): string {
  const existing = request.existingNames.length === 0 ? "（无）" : request.existingNames.join("、");
  const nestedNote =
    request.allowedNestedTypes !== undefined && request.allowedNestedTypes.length > 0
      ? `允许嵌套的自定义类型白名单：${request.allowedNestedTypes.join("、")}（白名单之外的嵌套自定义类型字段必须留空 [] 或 {}）`
      : request.allowedNestedTypes !== undefined
        ? "允许嵌套的自定义类型白名单：无（嵌套自定义类型字段按默认规范填写）"
        : "允许嵌套的自定义类型白名单：未额外限定（按 Schema 嵌套类型规范填写）";
  const actionNote = request.withAction
    ? "允许附带主动机械动作定义（`action` 可选，若提供须符合 ActionDefinition 契约且名称在作用域内唯一）"
    : "禁止附带 `action` 字段（`with_action=false`，不得输出 action）";
  const lines = [
    "# 通用结构化实例生成",
    `目标类型（type_name）：${request.typeName}`,
    `目标路径（target_path）：${request.targetPath}（写入模式：${request.mode}）`,
    `生成数量（count）：${request.count} 条`,
    "",
    "## 目标类型 Schema 摘要",
    request.schemaSummary,
    "",
    "## 定向规格与约束",
    `定向规格（spec）：${request.spec}`,
    nestedNote,
    `主动动作约束：${actionNote}`,
    ...(request.needsGmOnComplete !== undefined
      ? [
          `叙事性完成回调（needs_gm_on_complete）：${
            request.needsGmOnComplete
              ? "是（含叙事性结果或完成条件，应在描述/结构中体现需由 GM 结算完成）"
              : "否"
          }`,
        ]
      : []),
    `目标已有条目名/键（不得重名/重键）：${existing}`,
    "",
    "## 输出格式",
    '请只输出一个 JSON 对象，不要包含额外解释文本，格式为：{"items":[{"instance":{...},"action":{...}(可选),"key":"..."(仅映射目标需要时)}]}',
    `- items 数组至少包含 ${request.count} 项。`,
    "- instance 必须严格符合上方目标类型 Schema 摘要中的字段、值类型与必填约束；标注 derived 的只读派生字段请勿手动填写。",
  ];
  return lines.join("\n");
}
