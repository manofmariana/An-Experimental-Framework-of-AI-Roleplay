import { z } from "zod";
import { isSystemOmniscientTag } from "./tags/registry.js";

// ---------------------------------------------------------------------------
// 真相层：事件日志的唯一事实单元（append-only）
// ---------------------------------------------------------------------------

/** 事件类型。random 为突发事件预留。 */
export const EventKindSchema = z.enum([
  "action", // 已裁决的行动落地
  "speech", // 台词/对话
  "world", // 世界反应/环境变化
  "random", // 预留：突发事件（引信制）
  "opening", // 开场白预设事件
]);
export type EventKind = z.infer<typeof EventKindSchema>;

/**
 * DNF 单条合取链（链内 TAG 之间取 ∧）：任意非空自由 TAG 名数组。
 */
export const TagChainSchema = z.array(z.string().min(1));

/**
 * DNF 渠道链集合（外层链之间取 ∨）：空数组 `[]` 与显式空链 `[[]]` 均表示无约束广播。
 */
export const TagChainsSchema = z.array(TagChainSchema);
export type TagChainRef = z.infer<typeof TagChainSchema>;
export type TagChainsRef = z.infer<typeof TagChainsSchema>;

/**
 * 链内摘除门槛列表（detags：纯 TAG 名数组，系统全知记号恒受保护不可剥离）。
 */
export const DetagsSchema = z.array(z.string().min(1));

/**
 * 单条就地扩链规则 schema：链同时包含 `when` 全部 TAG 时并入 `add`；`when` 为 `""` 或 `[]` 表示全渠道锁定；`when` 禁引系统全知记号。
 */
export const TagExtendRuleSchema = z
  .object({
    when: z.union([z.string(), z.array(z.string().min(1))]),
    add: z.array(z.string().min(1)).min(1),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const whenList =
      typeof rule.when === "string" ? (rule.when === "" ? [] : [rule.when]) : rule.when;
    for (const tag of whenList) {
      if (isSystemOmniscientTag(tag)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["when"],
          message: `extend_tags.when 禁止引用系统全知 TAG："${tag}"`,
        });
      }
    }
  });

/**
 * 扩链规则输入 schema：简写字典（单触发 TAG 或空键 `""` → 追加列表）或显式规则数组；`when` 禁引系统全知记号。
 */
export const TagExtendInputSchema = z.union([
  z.record(z.string(), z.array(z.string().min(1)).min(1)).superRefine((record, ctx) => {
    for (const key of Object.keys(record)) {
      if (isSystemOmniscientTag(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `extend_tags 键禁止引用系统全知 TAG："${key}"`,
        });
      }
    }
  }),
  z.array(TagExtendRuleSchema),
]);

/**
 * 单条带相对路径的宿主扩链规则 schema；拒绝非空纯空白 `path` 与 `when` 中的系统全知记号。
 */
export const HostTagExtendRuleSchema = z
  .object({
    path: z.string(),
    when: z.union([z.string(), z.array(z.string().min(1))]),
    add: z.array(z.string().min(1)).min(1),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.path.length > 0 && rule.path.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["path"],
        message: "host_extend_tags.path 不能为空白字符串",
      });
    }
    const whenList =
      typeof rule.when === "string" ? (rule.when === "" ? [] : [rule.when]) : rule.when;
    for (const tag of whenList) {
      if (isSystemOmniscientTag(tag)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["when"],
          message: `extend_tags.when 禁止引用系统全知 TAG："${tag}"`,
        });
      }
    }
  });

/**
 * 宿主扩链规则输入 schema：路径字典或带 `path` 的显式规则数组；拒绝非空纯空白路径键。
 */
export const HostTagExtendInputSchema = z.union([
  z.record(z.string(), TagExtendInputSchema).superRefine((record, ctx) => {
    for (const key of Object.keys(record)) {
      if (key.length > 0 && key.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "host_extend_tags 路径键不能为空白字符串",
        });
      }
    }
  }),
  z.array(HostTagExtendRuleSchema),
]);

/**
 * 末端外壳（四内容根同构的唯一叶子形态）：{value, tags, detags?, extend_tags?, formula?}——
 * 与变量树末端同一形状；formula 为占位（写入侧一律不产，结构预留）。
 */
export const FieldShellSchema = <T extends z.ZodTypeAny>(value: T) =>
  z
    .object({
      value,
      /** 内容侧 DNF 渠道链（string[][]）：引擎逐末端过滤的输入 */
      tags: TagChainsSchema,
      /** 可选：链内摘除门槛列表 */
      detags: DetagsSchema.optional(),
      /** 可选：就地扩链规则 */
      extend_tags: TagExtendInputSchema.optional(),
      formula: z.unknown().optional(),
    })
    .strict();

/** 事件元素 = 系统固定结构（引擎机检登记同形声明）：全字段末端外壳；时间/地点同为可挂 tags 的调取对象。 */
export const EventSchema = z.object({
  /** 稳定 ID（排序、引用用，如 evt_0001） */
  id: FieldShellSchema(z.string()),
  /** 世界时间 T（连续时间，真相层才有绝对时间，提示词永不出现） */
  t: FieldShellSchema(z.number()),
  /** 产生本事件的 GM 步骤 seq（回溯截断锚） */
  seq: FieldShellSchema(z.number()),
  kind: FieldShellSchema(EventKindSchema),
  /** 事件发生地点名（叙事记录用；感知过滤不含地点成分） */
  location: FieldShellSchema(z.string()).optional(),
  /** 事件内容（@ID 占位的第三人称真相描述，写入时定型，读取侧只过身份替换后处理） */
  content: FieldShellSchema(z.string()),
});
export type Event = z.infer<typeof EventSchema>;

/** 玩家固定 CID；角色为 C+编号（C1001 起，由工具 Agent 顺序分配）。 */
export const PLAYER_CID = "C0";

/** CID 字面量（@ 前缀可选，落库时归一化为去 @ 形式）。 */
export const CID_PATTERN = /^@?C(?:0|[1-9]\d*)$/;

// ---------------------------------------------------------------------------
// 调度层：模拟调度器与运行时编排器的唯一接口
// ---------------------------------------------------------------------------

/** 感知包：唤醒角色时喂给它的事件窗口（编译器负责转写为第一人称）。 */
export const PerceptionBriefSchema = z.object({
  /** 该角色可见的事件（已按 time ≤ 唤醒时刻 ∧ TAG 过滤、按 id 排序） */
  events: z.array(EventSchema),
  /** 唤醒原因（叙事性说明，如 "player_spoke_to_you"） */
  reason: z.string(),
});
export type PerceptionBrief = z.infer<typeof PerceptionBriefSchema>;

export const ActivationModeSchema = z.enum(["normal", "timeskip"]);
export type ActivationMode = z.infer<typeof ActivationModeSchema>;

export const ActivationSchema = z.object({
  /** 被唤醒对象：角色 ID / "player" / "gm" */
  target: z.string(),
  brief: PerceptionBriefSchema,
  /** 域内先攻排序键（并行激活预留，当前恒为空） */
  orderKey: z.number().optional(),
  mode: ActivationModeSchema,
});
export type Activation = z.infer<typeof ActivationSchema>;

// ---------------------------------------------------------------------------
// 地点与计时器
// ---------------------------------------------------------------------------

/** 角色地点（结构化）：name 是 GM 自由文本（同地判定按 name），level 可选、供突发鉴定用；
 *  额外键 = 作者在模板里声明的地点扩展字段（结构由模板与声明树约束）。 */
export const LocationSchema = z.object({
  name: z.string(),
  level: z.number().optional(),
}).passthrough();
export type Location = z.infer<typeof LocationSchema>;

/** 角色等级容器：current = 当前等级（事实，可 delta 写）；upgraded = 已兑现奖励的等级（机制账本）；
 *  额外键 = 作者声明的等级扩展字段（如 realm）。 */
export const LevelSchema = z.object({
  current: z.number(),
  upgraded: z.number(),
}).passthrough();
export type CharacterLevel = z.infer<typeof LevelSchema>;

/**
 * 时间单位换算表（分钟数）：y/m/d/h/min = 各单位的分钟长度（一年/一月/一天/一小时/一分钟）。
 * 世界包经模板 timeUnits 覆盖（异世界历法）；缺省 = 地球参考值（360 天年、30 天月）。
 */
export const TimeUnitsSchema = z
  .object({
    y: z.number().int().positive(),
    m: z.number().int().positive(),
    d: z.number().int().positive(),
    h: z.number().int().positive(),
    min: z.number().int().positive(),
  })
  .strict();
/** 时间单位补丁（只覆盖声明到的键，其余回落缺省）。 */
export const TimeUnitsPatchSchema = TimeUnitsSchema.partial().strict();
export type TimeUnitsConfig = z.infer<typeof TimeUnitsSchema>;

/** 地球参考时间单位：1 年 = 360 天 = 12 月、1 月 = 30 天、1 天 = 24 小时、1 小时 = 60 分钟。 */
export const DEFAULT_TIME_UNITS: Readonly<TimeUnitsConfig> = Object.freeze({
  y: 518400,
  m: 43200,
  d: 1440,
  h: 60,
  min: 1,
});

/** 合并时间单位补丁与缺省：未提供的键回落地球参考值。 */
export function resolveTimeUnits(patch?: Partial<TimeUnitsConfig>): TimeUnitsConfig {
  return {
    y: patch?.y ?? DEFAULT_TIME_UNITS.y,
    m: patch?.m ?? DEFAULT_TIME_UNITS.m,
    d: patch?.d ?? DEFAULT_TIME_UNITS.d,
    h: patch?.h ?? DEFAULT_TIME_UNITS.h,
    min: patch?.min ?? DEFAULT_TIME_UNITS.min,
  };
}

/** 相对时间偏移（仅 GM 裁决包 durations；程序 到期时刻 = 世界时钟 + spanToMinutes(span)）。 */
export const SpanSchema = z.object({
  y: z.number().int().finite().optional(),
  m: z.number().int().finite().optional(),
  d: z.number().int().finite().optional(),
  h: z.number().int().finite().optional(),
  min: z.number().int().finite().optional(),
});
export type Span = z.infer<typeof SpanSchema>;

/** span → 分钟（按时间单位表折算；全部缺省 0；负值钳制为 0）。 */
export function spanToMinutes(span: Span, units?: Partial<TimeUnitsConfig>): number {
  const u = resolveTimeUnits(units);
  const minutes =
    (span.y ?? 0) * u.y + (span.m ?? 0) * u.m + (span.d ?? 0) * u.d + (span.h ?? 0) * u.h + (span.min ?? 0) * u.min;
  return Math.max(0, minutes);
}

/** 分钟数 → 中文时长文本（如 "3天2小时5分钟"；≤0 → "0分钟"）。
 *  快照注入用（各角色 timer 剩余时间）——程序机械渲染，LLM 不自由算时间。
 *  units 缺省 = 地球参考值；传入异世界时间单位表时按同一口径折算。 */
export function minutesToText(minutes: number, units?: Partial<TimeUnitsConfig>): string {
  const u = resolveTimeUnits(units);
  const m = Math.max(0, Math.round(minutes));
  const d = Math.floor(m / u.d);
  const remD = m % u.d;
  const h = Math.floor(remD / u.h);
  const remH = remD % u.h;
  const r = Math.floor(remH / u.min);
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}天`);
  if (h > 0) parts.push(`${h}小时`);
  if (r > 0 || parts.length === 0) parts.push(`${r}分钟`);
  return parts.join("");
}

// ---------------------------------------------------------------------------
// 标记（Marker）与结构化先攻
// ---------------------------------------------------------------------------

/** 最近先攻结果（角色变量）：{先攻值, 组编号}；组编号变化即重置（归 0 除外，留待重新入组复用）；
 *  额外键 = 作者声明的先攻扩展字段（如 note）。 */
export const InitiativeSchema = z.object({
  value: z.number(),
  group: z.number(),
}).passthrough();
export type Initiative = z.infer<typeof InitiativeSchema>;

/**
 * 动作标记：把执行者作用域内（公共可见 ∪ 自己的私有）的一条动作定义附加到本轮决策。
 * 动作在决策规划器内与台词/内心/relations 同批结算（效果落账、action_used 置位、
 * 工作集动作通知），不产生独立步骤；按名称解析（私有优先），执行期按演员 TAG
 * 二次校验公共定义的可见性（私有定义恒可见）。
 * 至多一个，且只能与 gm_request 共存（决策包级约束）。
 */
export const ActionMarkerSchema = z
  .object({
    type: z.literal("action"),
    /** 动作名（执行者可见作用域内唯一；公共与私有同名在编译期被拒绝） */
    action: z.string().min(1),
    /** 目标 CID 集（空数组合法；requires_target = false 必须为空，其余按 group 形态在执行期校验） */
    targetIds: z.array(z.string().regex(CID_PATTERN)).default([]),
    /** 数据条目选择器的选中 key（选择器名 → 候选 key） */
    selections: z.record(z.string().min(1), z.string().min(1)).optional(),
  })
  .strict();
export type ActionMarker = z.infer<typeof ActionMarkerSchema>;

/**
 * GM 裁决包内直接调用的确定性动作：不消耗角色行动槽（action_used 不检查、不置位），
 * 不触发 trigger_gm 递归，其余动作管线（可见性之外的校验、选择器、阶段与操作）照常执行。
 */
export const GmActionCallSchema = z
  .object({
    actor: z.string().regex(CID_PATTERN),
    action: z.string().min(1),
    targetIds: z.array(z.string().regex(CID_PATTERN)).default([]),
    selections: z.record(z.string().min(1), z.string().min(1)).optional(),
  })
  .strict();
export type GmActionCall = z.infer<typeof GmActionCallSchema>;

/**
 * 升级标记：把已兑现等级对应的可分配点数花到档内配置的加点目标上。
 * 结算在决策规划器内（与台词/动作同批、先于动作），不产生独立步骤；
 * 目标名 = progression 加点目标表的 id（解析到该目标配置的 vars 相对路径与每点增量模式）。
 * 至多一个；可与任何其它标记共存。
 */
export const UpgradeAllocationSchema = z
  .object({
    target: z.string().min(1),
    points: z.number().int().positive(),
  })
  .strict();
export type UpgradeAllocation = z.infer<typeof UpgradeAllocationSchema>;
export const UpgradeMarkerSchema = z
  .object({
    type: z.literal("upgrade"),
    allocations: z.array(UpgradeAllocationSchema).min(1),
  })
  .strict();
export type UpgradeMarker = z.infer<typeof UpgradeMarkerSchema>;

/**
 * 技能候选摘要（升级流程 result/历史卡/前端展示面）：name 唯一标识一个候选，
 * describe/effects 为注入与人读文本，action = 对应主动技能的动作名（被动技能省略）。
 */
export interface SkillOptionSummary {
  name: string;
  describe: string;
  effects: string;
  /** 世界包预置分类（可选；缺省 = other） */
  category?: string;
  action?: string;
}

/** 升级技能子对话的单轮记录（一次升级事件可连续多轮；每轮单选或放弃）。 */
export interface SkillRoundSummary {
  /** 本轮候选面（生成失败 = 空数组） */
  options: SkillOptionSummary[];
  /** 本轮选中技能名；null = 放弃、生成/选择失败（note 记原因） */
  chosen: string | null;
  /** 本轮未获得技能的原因（放弃不记） */
  note?: string;
}

/**
 * 前几轮摘要（同一升级事件内，作为后续轮次 skill.generate / character.upgrade 的显式输入）：
 * 候选名清单 + 该轮最终选择/放弃/失败原因。
 */
export interface PreviousSkillRound {
  round: number;
  candidates: readonly string[];
  chosen: string | null;
  note?: string;
}

/** 邀请扩员模式（contact 管邀请者侧、confirm 管被邀请者侧，各自独立；缺省 private）。 */
export const InvitationModeSchema = z.enum(["private", "public"]);
export type InvitationMode = z.infer<typeof InvitationModeSchema>;

/** public 扩员白名单：严格 CID 形态，解析时去重；省略 = 该侧全部合格成员。 */
const PublicCidsSchema = z
  .array(z.string().regex(CID_PATTERN))
  .transform((cids) => [...new Set(cids)]);

/**
 * 联系标记：tool = 邀请者 tools 中的工具名（非空），targets = 对象 CID 列表。
 * mode/publicCids 管邀请者侧扩员（public = 同组同地同时钟成员扩为频道 guest）。
 */
export const ContactMarkerSchema = z
  .object({
    type: z.literal("contact"),
    tool: z.string().min(1),
    targets: z.array(z.string().regex(CID_PATTERN)).min(1),
    mode: InvitationModeSchema.optional(),
    publicCids: PublicCidsSchema.optional(),
  })
  .strict();
export type ContactMarker = z.infer<typeof ContactMarkerSchema>;

/**
 * 确认标记：被邀请者接受邀请（+ 首轮回复）；拒绝则不立此标记。
 * mode/publicCids 管被邀请者侧扩员（public = 原组同地同时钟成员随其并入邀请者组）。
 */
export const ConfirmMarkerSchema = z
  .object({
    type: z.literal("confirm"),
    mode: InvitationModeSchema.optional(),
    publicCids: PublicCidsSchema.optional(),
  })
  .strict();
export type ConfirmMarker = z.infer<typeof ConfirmMarkerSchema>;

/**
 * 唤醒标记：把同地点、后台、无频道、不在你当前组的角色叫醒进入接受/拒绝。
 * 程序在标记生效时把目标 timer 归当前时钟（立即到期），不改变 group、不触发 GM、
 * 不分配频道；目标随后按邀请应答流程确认（并入你的组）或拒绝（恢复原 group/timer）。
 * 每步至多一个。
 */
export const WakeMarkerSchema = z
  .object({
    type: z.literal("wake"),
    target: z.string().regex(CID_PATTERN),
  })
  .strict();
export type WakeMarker = z.infer<typeof WakeMarkerSchema>;

/**
 * 标记：角色/玩家输出中的结构化指令位（DecisionPackage 可选 markers 数组）。
 * 标记本身即抛、不直入工作集；程序在消费点为 gm_request/leave/contact/action
 * 生成系统通知条目入工作集（注入镜像，confirm 是应答本身、wake 不生成）。
 */
export const MarkerSchema = z.discriminatedUnion("type", [
  /** GM 请求：同先攻批全员行动完后 GM 立即激活（与 leave 互斥） */
  z.object({ type: z.literal("gm_request") }).strict(),
  /** 挂断：仅频道持有者可用；清除频道并按本地/异地处理组与计时器（不触发 GM） */
  z.object({ type: z.literal("leave") }).strict(),
  ContactMarkerSchema,
  WakeMarkerSchema,
  ConfirmMarkerSchema,
  ActionMarkerSchema,
  UpgradeMarkerSchema,
]);
export type Marker = z.infer<typeof MarkerSchema>;

/** 人际关系库更新条目（角色全权维护，GM 不参与）。 */
export const RelationUpdateSchema = z.object({
  /** 对方 CID（@C0 / C0 均可，落库时归一化为去 @ 形式） */
  target: z.string().regex(CID_PATTERN),
  /** 得知对方真名时登记 */
  name: z.string().min(1).optional(),
  /** 印象称谓（"鞋上有青苔的男人"） */
  impression: z.string().min(1).optional(),
}).refine((relation) => relation.name !== undefined || relation.impression !== undefined, {
  message: "relation 至少需要 name 或 impression",
});
export type RelationUpdate = z.infer<typeof RelationUpdateSchema>;

/**
 * 界面事件响应条目：对某个待处理界面事件提交 vars（非空对象）或 dismiss: true（放弃）二选一。
 */
export const UiEventResponseSchema = z
  .object({
    event: z.string().min(1),
    pendingId: z.string().min(1).optional(),
    vars: z.record(z.string(), z.unknown()).optional(),
    dismiss: z.literal(true).optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    const hasVars = item.vars !== undefined;
    const hasDismiss = item.dismiss === true;
    if (hasVars === hasDismiss) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ui_event_responses 每条必须且只能提供 vars（提交）或 dismiss: true（放弃）之一",
      });
    } else if (hasVars && Object.keys(item.vars!).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ui_event_responses 的 vars 不能为空对象；若放弃请使用 dismiss: true",
      });
    }
  });
export type UiEventResponse = z.infer<typeof UiEventResponseSchema>;

/**
 * 角色决策包 = 纯结构（action/dialogue/inner 均可省略，字段非空；标记互斥等结构 refine）。
 * 最低内容完整性不在此静态约束：由能力通道视图动态判定（内心通道开放则 inner 必填；
 * 台词或行动通道开放则 dialogue/action 至少其一；沉默+定身放行纯内心，全禁放行空包）。
 * 当前扩展仅落实 relations/markers；未来装备、消耗品等角色自写变量将新增明确的
 * 可选字段，并经确定性的 CharactersStore/var_changes 通道落账，不引入 generic changes。
 */
export const DecisionPackageSchema = z.object({
  /** 行动（角色明确做什么；交给 GM 裁决，不直接成为真相；纯台词轮可省略） */
  action: z.string().min(1).optional(),
  /** 内心活动与意图（角色为何这样想/做）：给角色连续性与正文情绪参考，不作为旁人可知事实 */
  inner: z.string().min(1).optional(),
  /** 台词原文（正文 agent 无权改写）；没有说话时必须省略 */
  dialogue: z.string().min(1).optional(),
  /** 人际关系库更新：本轮真实得知名字或印象实际变化时登记 */
  relations: z.array(RelationUpdateSchema).min(1).optional(),
  /** 标记：结构化指令位；解析后只有即时程序作用（通知条目镜像由程序生成，见工作集） */
  markers: z.array(MarkerSchema).min(1).optional(),
  /**
   * 可见域（缺省 = B）：A = 只对同频道（经频道工具；无频道时按 B）；B = 只对同地。
   * 条目级 TAG 挂载由程序按焊死映射安插（渲染时派生），本字段只是 LLM 的域声明。
   */
  visibility: z.enum(["A", "B"]).optional(),
  /** 界面事件响应：提交受控变量写入或放弃待处理界面事件 */
  ui_event_responses: z.array(UiEventResponseSchema).min(1).optional(),
}).strict().refine((pkg) => {
  const types = new Set((pkg.markers ?? []).map((m) => m.type));
  return !(types.has("gm_request") && types.has("leave"));
}, { message: "gm_request 与 leave 标记互斥（二选一）" }).refine((pkg) => {
  return (pkg.markers ?? []).filter((m) => m.type === "action").length <= 1;
}, { message: "action 标记至多一个" }).refine((pkg) => {
  return (pkg.markers ?? []).filter((m) => m.type === "wake").length <= 1;
}, { message: "wake 标记至多一个" }).refine((pkg) => {
  const upgrades = (pkg.markers ?? []).filter((m) => m.type === "upgrade");
  if (upgrades.length > 1) return false;
  const targets = upgrades.flatMap((m) => m.allocations.map((a) => a.target));
  return new Set(targets).size === targets.length;
}, { message: "upgrade 标记至多一个且同一属性不得重复加点" }).refine((pkg) => {
  const markers = pkg.markers ?? [];
  if (!markers.some((m) => m.type === "action")) return true;
  return markers.every((m) => m.type === "action" || m.type === "gm_request");
}, { message: "action 标记只能与 gm_request 共存" });
export type DecisionPackage = z.infer<typeof DecisionPackageSchema>;

// ---------------------------------------------------------------------------
// GM 输出：裁决包——真相层的唯一写入形式
// ---------------------------------------------------------------------------

export const StateDeltaSchema = z.object({
  /** 变量路径（双根语法：`world.…` 或 `characters.{cid}.…`；语义校验在写入层按模板判定） */
  path: z.string().refine((p) => p.startsWith("world.") || p.startsWith("characters."), {
    message:
      '变量路径必须使用双根语法：以 "world." 开头（如 world.region.fog）或 "characters.{cid}." 开头（如 characters.C1001.attachtags）',
  }),
  /** 赋值/加法/减法 */
  op: z.enum(["=", "+=", "-="]),
  /** 写入值（形状不限；写入层按模板 valueType 校验） */
  value: z.custom<unknown>((v) => v !== undefined, "value 为必填字段"),
});
export type StateDelta = z.infer<typeof StateDeltaSchema>;

/** 叙事权重：full = 全文渲染，brief = 一笔带过，skip = 不进正文 */
export const NarrativityLevelSchema = z.enum(["full", "brief", "skip"]);
export type NarrativityLevel = z.infer<typeof NarrativityLevelSchema>;

/** 裁决包内单条事件（事件数 = GM 计划的新组划分；@ID 占位的中性事实陈述）。 */
export const AdjudicationEventSchema = z.object({
  /** 事件正文（@ID 占位，台词逐字引用原文） */
  text: z.string(),
  /**
   * 内容侧 DNF 渠道链（string[][]；感知过滤按读者有效 TAG 集求值）；
   * 空数组 = 程序补全本轮全部行动者的 cid 类 TAG 链。
   */
  tags: TagChainsSchema,
  /** 叙事记录用地点名（跨场景对话事件置空；不参与感知过滤） */
  location: z.string().optional(),
});
export type AdjudicationEvent = z.infer<typeof AdjudicationEventSchema>;

/**
 * GM 裁决包内嵌建角/晋升指令（create_secondary / create_primary / promote）。
 * 由 GM 裁决包输出，经 gm.create_character 与 charCreateEffects 确定性落盘。
 */
export const CharOpRequestSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("create_secondary"),
      name: z.string().min(1),
      location: z.string().min(1),
      unit_count: z.number().int().nonnegative().optional(),
      brief: z.string().optional(),
      group: z.number().optional(),
      reaction: z.number().optional(),
      timer: z.number().int().nonnegative().nullable().optional(),
      vars: z.record(z.string(), z.unknown()).optional(),
      cid: z.string().regex(/^C(?:0|[1-9]\d*)$/).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("create_primary"),
      name: z.string().min(1),
      location: z.string().min(1),
      brief: z.string().optional(),
      group: z.number().optional(),
      reaction: z.number().optional(),
      timer: z.number().int().nonnegative().nullable().optional(),
      level: LevelSchema.optional(),
      vars: z.record(z.string(), z.unknown()).optional(),
      cid: z.string().regex(/^C(?:0|[1-9]\d*)$/).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("promote"),
      cid: z.string().regex(CID_PATTERN),
      name: z.string().min(1).optional(),
      brief: z.string().optional(),
      vars: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
]);
export type CharOpRequest = z.infer<typeof CharOpRequestSchema>;

/** 建角 GM（gm.create_character）结构化输出包：补全角色资料/数值/关系/工具/变量。 */
export const CharCreatePackageSchema = z
  .object({
    name: z.string().min(1),
    gender: z.string().optional(),
    age: z.string().optional(),
    personality: z.string().optional(),
    reaction: z.number().optional(),
    location: z.union([z.string().min(1), LocationSchema]).optional(),
    unit_count: z.number().int().nonnegative().optional(),
    level: LevelSchema.optional(),
    relations: z
      .array(
        z
          .object({
            cid: z.string().min(1),
            name: z.string().optional(),
            impression: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
    initial_memories: z.array(z.string()).optional(),
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1),
            methods: z.array(z.enum(["A", "V"])).min(1),
            list: z.array(z.string().min(1)),
          })
          .passthrough(),
      )
      .optional(),
    vars: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type CharCreatePackage = z.infer<typeof CharCreatePackageSchema>;

/**
 * 通用结构化实例生成请求（由主 GM 裁决包或独立受控端点发起，经 skill.generate 与模板类型校验后落盘）。
 */
export const GenerateOpRequestSchema = z
  .object({
    /** 目标自定义类型名（必须存在于当前 vars-template.json 的 types 定义中） */
    type_name: z.string().min(1),
    /** 目标写入路径（如 "characters.C1001.inventory"、"world.quest_board"、"characters.C1001.skills" 或映射键路径） */
    target_path: z.string().min(1),
    /** 写入模式："append"（追加到数组，默认）| "set"（写入指定容器/映射键/数组元素槽位） */
    mode: z.enum(["append", "set"]).optional(),
    /** 关联情境角色 CID（可选，供注入上下文与角色私有动作作用域；缺省从 target_path 的 characters.<cid> 推断） */
    owner_cid: z.string().min(1).optional(),
    /** 生成实例数量（默认 1，范围 1..10） */
    count: z.number().int().min(1).max(10).optional(),
    /** 第 3 源：主 GM 或调用方定向规格（主题、强度、风格、奖励或功能约束） */
    spec: z.string().min(1),
    /** 允许嵌套的自定义类型名白名单（如生成 quest 时允许 ["item", "skill"]；可选，供 Schema 摘要与约束指引） */
    allowed_nested_types: z.array(z.string().min(1)).optional(),
    /** 是否允许附带主动机械动作定义 ActionDefinition（默认 false；为 true 时产出 action 经编译校验并同步落盘） */
    with_action: z.boolean().optional(),
    /** 是否标注含叙事性内容（如任务完成时需唤 GM；供提示词定向注入） */
    needs_gm_on_complete: z.boolean().optional(),
  })
  .strict();
export type GenerateOpRequest = z.infer<typeof GenerateOpRequestSchema>;

/**
 * 裁决包内的地图移动指令：按坐标地图寻路并设置角色 travel 状态与到达 timer。
 */
export const AdjudicationTravelSchema = z
  .object({
    cids: z.array(z.string().min(1)).min(1),
    target_map_id: z.string().min(1).optional(),
    target_location_id: z.string().min(1).optional(),
    target_location_name: z.string().min(1).optional(),
    target_x: z.number().finite().optional(),
    target_y: z.number().finite().optional(),
    extra_minutes: z.number().nonnegative().finite().optional(),
  })
  .strict();
export type AdjudicationTravel = z.infer<typeof AdjudicationTravelSchema>;

/**
 * 裁决包：先写事件、后定 durations（地点经普通 deltas 写，不再有专用字段）。
 */
export const AdjudicationPackageSchema = z.object({
  /** 本轮落地事件集（事件数跟随 GM 的新组划分；每事件逐条 commit） */
  events: z.array(AdjudicationEventSchema),
  /** 本轮事件的叙事权重（包级单值） */
  narrativity: NarrativityLevelSchema,
  /** 变量变更，由确定性应用器落库 */
  deltas: z.array(StateDeltaSchema),
  /** 直接调用的确定性动作（在 deltas 之后结算，不消耗角色行动槽） */
  actions: z.array(GmActionCallSchema).optional(),
  /** 建角 / 晋升请求列表（在动作结算后经 gm.create_character 与确定性落盘执行） */
  char_ops: z.array(CharOpRequestSchema).optional(),
  /** 通用结构化实例生成请求列表（在 char_ops 之后经 skill.generate 与确定性落盘执行） */
  generate_ops: z.array(GenerateOpRequestSchema).optional(),
  /** 坐标地图移动指令列表（覆盖目标成员到达 timer 与移动途中位置） */
  travels: z.array(AdjudicationTravelSchema).optional(),
  /** 各角色时长（相对偏移；程序 到期时刻 = 世界时钟 + spanToMinutes(span)；须覆盖本轮全部行动者） */
  durations: z.array(z.object({ cid: z.string(), span: SpanSchema })),
});
export type AdjudicationPackage = z.infer<typeof AdjudicationPackageSchema>;

// ---------------------------------------------------------------------------
// 突发 GM 输出：突发包（slim 契约，独立轻校验，不复用裁决包的 durations 覆盖校验）
// ---------------------------------------------------------------------------

/** 突发包：突发 GM 的唯一输出——事件文本 + 可选世界变量变更。 */
export const IncidentPackageSchema = z.object({
  /** 突发事件正文（@ID 占位的中性事实陈述；未裁决素材，由后续常规 GM 结算转写为真正 Event） */
  text: z.string().min(1),
  /** 世界变量变更（口径同裁决包 deltas；无变更输出 []） */
  deltas: z.array(StateDeltaSchema),
});
export type IncidentPackage = z.infer<typeof IncidentPackageSchema>;

// ---------------------------------------------------------------------------
// 缓存埋点
// ---------------------------------------------------------------------------

export const CacheStatSchema = z.object({
  /** agent 名：character:<id> / gm / prose */
  agent: z.string(),
  /** 主循环轮次 */
  turn: z.number(),
  /** usage.prompt_cache_hit_tokens */
  hit: z.number(),
  /** usage.prompt_cache_miss_tokens */
  miss: z.number(),
  /** usage.completion_tokens */
  output: z.number(),
});
export type CacheStat = z.infer<typeof CacheStatSchema>;

// ---------------------------------------------------------------------------
// Lorebook（静态 JSON 条目库）
// ---------------------------------------------------------------------------

/** 世界书书本 ID 合法性正则（非空字母/数字/下划线/连字符）。 */
export const LOREBOOK_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidLorebookId(bookId: string): boolean {
  return LOREBOOK_ID_PATTERN.test(bookId);
}

export function assertLorebookId(bookId: string): string {
  if (!isValidLorebookId(bookId)) {
    throw new Error(`非法世界书 ID: ${JSON.stringify(bookId)}（只允许非空字母、数字、下划线或连字符）`);
  }
  return bookId;
}

export const LoreEntrySchema = z.object({
  id: FieldShellSchema(z.string()),
  /** 条目正文（TAG 挂载全部落在本末端：激活与可见性按读者有效 TAG 集逐末端求值） */
  content: FieldShellSchema(z.string()),
  /** 同书本内确定性排序权重（升序；缺省视作 0；同权重按 id 字典序升序） */
  order: FieldShellSchema(z.number()).optional(),
  /** 管理界面用开关（元数据，不参与过滤/激活逻辑——投影全量供给，引擎只按 content.tags 过滤） */
  enabled: FieldShellSchema(z.boolean()).optional(),
});
export type LoreEntry = z.infer<typeof LoreEntrySchema>;

/** 世界书条目比较器：按 (order ?? 0) 升序，同 order 按 id 字典序升序。 */
export function compareLoreEntries(a: LoreEntry, b: LoreEntry): number {
  const orderA = a.order?.value ?? 0;
  const orderB = b.order?.value ?? 0;
  if (orderA !== orderB) return orderA - orderB;
  return a.id.value.localeCompare(b.id.value);
}

/** 返回按确定性序（order 升序 + 同 order 按 id 字典序升序）排列的条目新数组。 */
export function sortLoreEntries(entries: readonly LoreEntry[]): LoreEntry[] {
  return [...entries].sort(compareLoreEntries);
}

// ---------------------------------------------------------------------------
// 临时导演 / 文本指令模式（随会话存档 world.directives 持久化）
// ---------------------------------------------------------------------------

export const DIRECTIVE_MODES = ["god", "writing"] as const;
export type DirectiveMode = (typeof DIRECTIVE_MODES)[number];

// ---------------------------------------------------------------------------
// 开场白（世界包可选 openings.json：多套开局叙事与配套初始事件）
// ---------------------------------------------------------------------------

export const OpeningEventSchema = z
  .object({
    content: z.string().min(1),
    /** 内容侧 DNF 渠道链（省略默认空数组即广播全员可见） */
    tags: TagChainsSchema.optional(),
  })
  .strict();

export const OpeningGreetingSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    summary: z.string().optional(),
    prose: z.string().min(1),
    events: z.array(OpeningEventSchema).optional(),
  })
  .strict();

export const OpeningsFileSchema = z.array(OpeningGreetingSchema);
export type OpeningEvent = z.infer<typeof OpeningEventSchema>;
export type OpeningGreeting = z.infer<typeof OpeningGreetingSchema>;

/**
 * 校验开场白数组（写盘与读盘共用）：
 * - 严格符合 OpeningsFileSchema（未知字段/越界 TAG 等级直接拒绝）；
 * - 每条 id trim 后非空且互不重复；
 * - title、prose 与事件 content trim 后非空。
 */
export function validateOpeningsPayload(raw: unknown): OpeningGreeting[] {
  const items = OpeningsFileSchema.parse(raw);
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const id = item.id.trim();
    if (id === "") {
      throw new Error(`开场白 #${i + 1} 的 id 不能为空白`);
    }
    if (seen.has(id)) {
      throw new Error(`开场白 id 重复: ${id}`);
    }
    seen.add(id);
    if (item.title.trim() === "") {
      throw new Error(`开场白 ${id} 的标题不能为空白`);
    }
    if (item.prose.trim() === "") {
      throw new Error(`开场白 ${id} 的正文不能为空白`);
    }
    for (let j = 0; j < (item.events?.length ?? 0); j += 1) {
      const ev = item.events![j]!;
      if (ev.content.trim() === "") {
        throw new Error(`开场白 ${id} 的初始事件 #${j + 1} 内容不能为空白`);
      }
      for (const chain of ev.tags ?? []) {
        for (const tag of chain) {
          if (tag.trim() === "") {
            throw new Error(`开场白 ${id} 的初始事件 #${j + 1} 存在空白 TAG 名称`);
          }
        }
      }
    }
  }
  return items;
}
