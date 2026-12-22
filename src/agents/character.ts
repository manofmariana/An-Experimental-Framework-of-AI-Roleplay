import { z } from "zod";
import { renderPrompt, type RenderHost } from "../compile/render.js";
import { validateTemplate } from "../compile/template.js";
import type { Display } from "../display.js";
import type { ChatMessage, ChatPort } from "../llm/chatPort.js";
import { isSafeImageAssetFilename } from "../shared/imageAsset.js";
import { PROMPT_MATRIX, type PromptTemplateId, type PromptsStore } from "../truth/promptsStore.js";
import { DecisionPackageSchema, InitiativeSchema, LevelSchema, LocationSchema, type DecisionPackage, type PreviousSkillRound, type SkillOptionSummary } from "../types.js";
import { TOOL_METHODS, UNIT_TIERS } from "../vars/systemChar.js";
import { extractJson } from "./json.js";
import { runStructuredActivation } from "./structuredActivation.js";

/** 技能二次选择输出：候选名或 null（放弃）。框架侧另校验名字必须命中候选集。 */
export const UpgradeChoiceSchema = z.object({ choice: z.string().min(1).nullable() }).strict();
export type UpgradeChoice = z.infer<typeof UpgradeChoiceSchema>;

/** 联系方式工具（作者内容）：name 唯一、methods = A/V 非空子集、list = 可达 CID（可带 @）；
 *  额外键 = 作者在模板里声明的工具扩展字段。 */
export const CharacterToolSchema = z.object({
  name: z.string().min(1),
  methods: z.array(z.enum(TOOL_METHODS)).min(1),
  list: z.array(z.string().min(1)),
}).passthrough();
export type CharacterToolManifest = z.infer<typeof CharacterToolSchema>;

/** 角色 manifest：资料字段 gender/age/personality 是作者可选扩展（模板声明才落树）。 */
export const CharacterManifestSchema = z.object({
  id: z.string(), name: z.string().min(1),
  avatar: z
    .string()
    .refine((v) => isSafeImageAssetFilename(v), {
      message: "avatar 必须是合法图片文件名（禁止路径分隔符与 ..，仅支持 .png/.jpg/.jpeg/.webp）",
    })
    .optional(),
  gender: z.string().optional(), age: z.string().optional(), personality: z.string().optional(),
  reaction: z.number(), location: LocationSchema,
  timer: z.number().int().finite().nonnegative().nullable(),
  group: z.number().default(0), initiative: InitiativeSchema.nullable().default(null),
  channel: z.number().nullable().default(null), acted: z.boolean().default(false),
  unit_tier: z.enum(UNIT_TIERS).optional(),
  unit_count: z.number().int().nonnegative().optional(),
  level: LevelSchema.optional(),
  /** 叙事全知权重（0-19；恒定系统字段，不开放写通道） */
  omniscience: z.number().int().min(0).max(19).default(0),
  isPlayer: z.boolean(),
  alive: z.boolean().optional(),
  relations: z.array(z.object({
    cid: z.string().min(1),
    name: z.string().optional(),
    impression: z.string().optional(),
  }).passthrough()).optional(),
  initial_memories: z.array(z.string()).optional(),
  /** 联系方式工具表（角色根 tools；缺省空表，装配后为必须有字段） */
  tools: z.array(CharacterToolSchema).default([]),
  /** 持续状态数组（缺省空表，支持 ref/active_when 与标准状态字段） */
  statuses: z.array(z.unknown()).optional(),
  /** 角色私有数值路由字典（缺省空表，支持 ref/active_when 与 value_route 字段） */
  routes: z.record(z.string(), z.unknown()).optional(),
  /** 变量树初值（允许末端简写；形状校验在装配层按 character 模板 normalize 时做） */
  vars: z.record(z.string(), z.unknown()).default({}),
}).superRefine((m, ctx) => {
  if ((m.unit_tier ?? "primary") === "primary") {
    if (m.level === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["level"], message: "主角色必须提供 level" });
    }
    if (m.relations === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["relations"], message: "主角色必须提供 relations" });
    }
    if (m.initial_memories === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["initial_memories"], message: "主角色必须提供 initial_memories" });
    }
  }
});
export type CharacterManifest = z.infer<typeof CharacterManifestSchema>;

/**
 * 无状态角色 activation：构造只持 ChatPort +
 * 档内 PromptsStore（每轮激活读档内模板副本与占位符目录，编辑通道更新后下一轮即生效），
 * 注入内容由 application 投影层（src/application/activationContexts.ts）逐调用从最新真相
 * 现算为 RenderHost 传入——实例不缓存任何跨调用状态；一个实例服务全部 NPC，角色差异
 * 全在本次读者（host.reader）。
 */
export class CharacterActivation {
  constructor(private llm: ChatPort, private prompts: PromptsStore) {}

  /**
   * 角色决策。validate = 语义校验（能力通道门控/动作可用性等），在 schema 解析通过后
   * 立即调用；抛错即视为本次尝试失败，由结构化激活把具体错误喂回 LLM 重试。
   */
  async decide(
    host: RenderHost,
    turn: number,
    signal: AbortSignal,
    display?: Display,
    validate?: (pkg: DecisionPackage) => void,
    templateId: PromptTemplateId = PROMPT_MATRIX.character.decision,
  ): Promise<{ raw: string; pkg: DecisionPackage }> {
    if (host.reader.kind !== "character") throw new Error("角色 activation 需要 character 读者投影");
    const catalog = this.prompts.placeholders();
    const template = validateTemplate(this.prompts.template(templateId), Object.keys(catalog));
    const messages = renderPrompt(template, catalog, host);
    const agentName =
      templateId === PROMPT_MATRIX.secondary.decision
        ? `secondary:${host.reader.cid}`
        : `character:${host.reader.cid}`;
    return runStructuredActivation<DecisionPackage>({
      port: this.llm, agentName, seq: turn, messages, signal,
      ...(display !== undefined ? { display } : {}),
      parse: (text) => {
        const pkg = DecisionPackageSchema.parse(extractJson(text));
        validate?.(pkg);
        return pkg;
      },
      failureLabel: `角色 ${host.readerLabel} 决策包解析失败`,
    });
  }

  /**
   * 技能二次选择（角色·升级功能组）：从技能生成给出的候选里选一个或放弃。
   * 同一 ChatPort/prompts，输出结构化 `{choice: 候选名 | null}`；候选列表与前几轮摘要
   * = 逐调用数据（渲染模板后追加一条 user 消息），提示词模板只管身份/面板/动作参考与输出格式。
   */
  async upgrade(
    host: RenderHost,
    options: readonly SkillOptionSummary[],
    turn: number,
    signal: AbortSignal,
    display?: Display,
    previousRounds: readonly PreviousSkillRound[] = [],
  ): Promise<{ raw: string; choice: string | null }> {
    if (host.reader.kind !== "character") throw new Error("角色 activation 需要 character 读者投影");
    const catalog = this.prompts.placeholders();
    const template = validateTemplate(this.prompts.template(PROMPT_MATRIX.character.upgrade), Object.keys(catalog));
    const messages: ChatMessage[] = [
      ...renderPrompt(template, catalog, host),
      { role: "user", content: renderUpgradeOptions(options, previousRounds) },
    ];
    const result = await runStructuredActivation<UpgradeChoice>({
      port: this.llm,
      agentName: `character:${host.reader.cid}:upgrade`,
      seq: turn,
      messages,
      signal,
      ...(display !== undefined ? { display } : {}),
      parse: (text) => {
        const pkg = UpgradeChoiceSchema.parse(extractJson(text));
        if (pkg.choice !== null && !options.some((option) => option.name === pkg.choice)) {
          throw new Error(`选择的技能不在候选列表内：${pkg.choice}`);
        }
        return pkg;
      },
      failureLabel: `角色 ${host.readerLabel} 技能选择解析失败`,
    });
    return { raw: result.raw, choice: result.pkg.choice };
  }
}

/** 候选列表与前几轮摘要的逐调用注入文本（名字/描述/效果/对应动作 + 历史轮次）。 */
function renderUpgradeOptions(
  options: readonly SkillOptionSummary[],
  previousRounds: readonly PreviousSkillRound[],
): string {
  const lines: string[] = [];
  if (previousRounds.length > 0) {
    lines.push("# 前几轮（同一次升级事件内已完成）");
    for (const round of previousRounds) {
      const candidates = round.candidates.length === 0 ? "（无候选）" : round.candidates.join("、");
      const outcome =
        round.chosen !== null
          ? `选择：${round.chosen}`
          : round.note !== undefined
            ? `未获得：${round.note}`
            : "放弃";
      lines.push(`第 ${round.round} 轮：候选 [${candidates}] → ${outcome}`);
    }
    lines.push("");
  }
  lines.push("# 升级候选（从中选择一个，或放弃）");
  options.forEach((option, index) => {
    lines.push(`${index + 1}. 名称：${option.name}`);
    lines.push(`   描述：${option.describe}`);
    lines.push(`   效果：${option.effects}`);
    lines.push(`   对应动作：${option.action ?? "（被动技能，无动作）"}`);
  });
  lines.push("");
  lines.push('只输出 JSON：{"choice":"<候选名称>"}，或 {"choice":null} 表示放弃本次技能。');
  return lines.join("\n");
}
