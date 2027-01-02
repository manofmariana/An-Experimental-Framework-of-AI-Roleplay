import { z } from "zod";
import { renderPrompt, type RenderHost } from "../compile/render.js";
import { validateTemplate } from "../compile/template.js";
import type { Display } from "../display.js";
import type { ChatMessage, ChatPort } from "../llm/chatPort.js";
import { isSafeImageAssetFilename } from "../shared/imageAsset.js";
import { PROMPT_MATRIX, type PromptTemplateId, type PromptsStore } from "../truth/promptsStore.js";
import {
  DecisionPackageSchema,
  InitiativeSchema,
  LevelSchema,
  LocationSchema,
  NpcUiEventActionSchema,
  type DecisionPackage,
  type NpcUiEventAction,
} from "../types.js";
import { TOOL_METHODS, UNIT_TIERS } from "../vars/systemChar.js";
import { extractJson } from "./json.js";
import { runStructuredActivation } from "./structuredActivation.js";

/** NPC 独占界面事件可用生成器摘要。 */
export interface NpcUiEventGeneratorSummary {
  id: string;
  typeName: string;
  specHint?: string;
  defaultCount: number;
  maxCount: number;
  withAction: boolean;
  remainingCalls: number;
}

/** NPC 独占界面事件单轮决策请求。 */
export interface NpcUiEventRequest {
  event: string;
  title?: string;
  prompt: string;
  payload: Record<string, unknown>;
  contextSlices?: Record<string, unknown>;
  allowedPaths?: readonly string[];
  returnSyntax?: string | { description?: string; example?: unknown };
  generators?: ReadonlyArray<NpcUiEventGeneratorSummary>;
  round: number;
  maxRounds: number;
  history: ReadonlyArray<string>;
  validate?: (action: NpcUiEventAction) => void;
}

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
   * 独占界面事件单轮决策（NPC 同构多轮 UI 事件子对话）：
   * 输出严格收敛为 NpcUiEventActionSchema（call_generator / submit / dismiss），
   * 传入 validate 时校验失败会喂回 LLM 重试。
   */
  async handleUiEvent(
    host: RenderHost,
    request: NpcUiEventRequest,
    turn: number,
    signal: AbortSignal,
    display?: Display,
  ): Promise<{ raw: string; action: NpcUiEventAction }> {
    if (host.reader.kind !== "character") throw new Error("角色 activation 需要 character 读者投影");
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: [
          `你正在扮演角色「${host.readerLabel}」（${host.reader.cid}），当前需要完成界面事件「${request.title ?? request.event}」（${request.event}）。`,
          "请严格根据事件说明、可见上下文切片、可用生成器与历史记录，仅输出一个合法的 JSON 对象，不要包含 Markdown 代码块外的多余解释。",
          "严禁输出普通回合的 DecisionPackage 字段（如 dialogue / markers / ui_event_responses）。",
        ].join("\n"),
      },
      { role: "user", content: renderNpcUiEventPrompt(request) },
    ];
    const result = await runStructuredActivation<NpcUiEventAction>({
      port: this.llm,
      agentName: `character:${host.reader.cid}:ui_event:${request.event}`,
      seq: turn,
      messages,
      signal,
      ...(display !== undefined ? { display } : {}),
      parse: (text) => {
        const act = NpcUiEventActionSchema.parse(extractJson(text));
        request.validate?.(act);
        return act;
      },
      failureLabel: `角色 ${host.readerLabel} 界面事件（${request.event}）动作解析失败`,
    });
    return { raw: result.raw, action: result.pkg };
  }
}

/** 渲染 NPC 独占界面事件单轮 user 提示词（含载荷、切片、白名单、生成器、历史与 JSON 契约）。 */
function renderNpcUiEventPrompt(request: NpcUiEventRequest): string {
  const lines: string[] = [
    `# 界面事件：${request.event}${request.title !== undefined ? `（${request.title}）` : ""}`,
    `当前轮次：第 ${request.round} / ${request.maxRounds} 轮`,
    "",
    request.prompt,
    "",
    `触发载荷：${JSON.stringify(request.payload)}`,
  ];
  if (request.contextSlices !== undefined && Object.keys(request.contextSlices).length > 0) {
    lines.push("", `可见上下文切片：${JSON.stringify(request.contextSlices)}`);
  }
  if (request.allowedPaths !== undefined && request.allowedPaths.length > 0) {
    lines.push("", `允许写入路径白名单：${request.allowedPaths.join("、")}`);
  }
  if (request.returnSyntax !== undefined) {
    if (typeof request.returnSyntax === "string") {
      lines.push("", `返回语法提示：${request.returnSyntax}`);
    } else {
      if (request.returnSyntax.description !== undefined) {
        lines.push("", `返回语法提示：${request.returnSyntax.description}`);
      }
      if (request.returnSyntax.example !== undefined) {
        lines.push(`返回示例：${JSON.stringify(request.returnSyntax.example)}`);
      }
    }
  }
  if (request.generators !== undefined && request.generators.length > 0) {
    lines.push("", "# 可用预览生成器");
    for (const gen of request.generators) {
      const hint = gen.specHint !== undefined ? `，说明：${gen.specHint}` : "";
      lines.push(
        `- id: "${gen.id}"，类型: ${gen.typeName}，默认数量: ${gen.defaultCount}（上限 ${gen.maxCount}），附带动作: ${gen.withAction ? "是" : "否"}，剩余次数: ${gen.remainingCalls}${hint}`,
      );
    }
  }
  if (request.history.length > 0) {
    lines.push("", "# 本事件历史记录");
    for (const entry of request.history) {
      lines.push(`- ${entry}`);
    }
  }
  lines.push(
    "",
    "# 输出 JSON 契约（三选一）",
    '1. 调用生成器预览（不落盘）：{"action":"call_generator","generator":"<id>","spec":"<可选要求>","count":1,"excludeNames":["<可选排除名>"]}',
    '2. 提交变量变更：{"action":"submit","vars":{"self.xxx":...},"done":true,"summary":"<可选简洁摘要>"}（设 "done":false 可保留当前事件并进入下一轮继续操作）',
    '3. 放弃并结束事件：{"action":"dismiss","summary":"<可选简洁摘要>"}',
  );
  return lines.join("\n");
}
