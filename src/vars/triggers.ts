/**
 * Trigger 契约与注册表（纯逻辑，零 IO）：DNF 析取范式（多析取分支 ∨ × 分支内条件合取 ∧）、
 * 0..N 个外层绑定轴、共享激励效果链；4 条内置只读核心触发器与防篡改合并；多轴绑定元组的
 * 跨轴等值键哈希剪枝。
 *
 * 触发器解析唯一出口 = parseTriggersRegistry：
 * - 输入为触发器定义数组（缺省/空数组 = 仅内置触发器）；严格 schema 校验；
 * - 4 条内置触发器始终保留：输入未提供时补齐，提供时必须原样保留全部 `readonly: true`
 *   核心分支的 conditions、绑定轴与内置效果前缀（只允许追加非只读并行分支与额外效果）；
 * - 自定义触发器不得占用内置/系统保留 id，不得把分支标记为 `readonly: true`；
 * - 全部条件与效果内表达式/模板在解析期编译校验（语法、禁骰子、量词嵌套深度）。
 */
import { z } from "zod";
import { TagChainsSchema, TagExtendInputSchema } from "../types.js";
import {
  collectEqualityJoins,
  compileTriggerExpr,
  compileTriggerTemplate,
  equalityKeyOf,
  evaluateKeyPath,
  type CompiledTriggerExpr,
  type TriggerEqualityJoin,
  type TriggerRoots,
} from "./triggerExpr.js";
import { UI_EVENT_MODES, UI_EVENT_SCOPES } from "./uiEvents.js";

// ---------------------------------------------------------------------------
// 契约 schema
// ---------------------------------------------------------------------------

export const TRIGGER_LIFECYCLES = ["permanent", "while_true"] as const;
export type TriggerLifecycle = (typeof TRIGGER_LIFECYCLES)[number];

const TriggerLifecycleSchema = z.enum(TRIGGER_LIFECYCLES);
const TagOpSchema = z.enum(["add", "remove", "replace"]);
const ContentTagOpSchema = z.enum(["add", "remove", "replace"]);

export const ObjectTagEffectSchema = z
  .object({
    type: z.literal("object_tag"),
    op: TagOpSchema,
    target: z.string().min(1),
    tag: z.string().min(1),
    lifecycle: TriggerLifecycleSchema.optional(),
  })
  .strict();

const ContentTagEffectObjectSchema = z
  .object({
    type: z.literal("content_tag"),
    op: ContentTagOpSchema,
    path: z.string().min(1),
    channel: z.enum(["tags", "detags", "extend_tags"]).optional(),
    tag: z.string().min(1).optional(),
    chain: z.array(z.string().min(1)).optional(),
    chains: TagChainsSchema.optional(),
    tags: z.array(z.string().min(1)).optional(),
    extend_tags: TagExtendInputSchema.optional(),
    lifecycle: TriggerLifecycleSchema.optional(),
  })
  .strict();

function refineContentTagEffect(
  effect: z.infer<typeof ContentTagEffectObjectSchema>,
  ctx: z.RefinementCtx,
): void {
  const channel = effect.channel ?? "tags";
  if (channel === "tags") {
    if (effect.tag === undefined && effect.chain === undefined && effect.chains === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "content_tag（channel=tags）需要提供 tag、chain 或 chains 之一",
      });
    }
  } else if (channel === "detags") {
    if (effect.tag === undefined && effect.tags === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "content_tag（channel=detags）需要提供 tag 或 tags 之一",
      });
    }
  } else if (channel === "extend_tags") {
    if (effect.extend_tags === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["extend_tags"],
        message: "content_tag（channel=extend_tags）需要提供 extend_tags",
      });
    }
  }
}

export const ContentTagEffectSchema = ContentTagEffectObjectSchema.superRefine(refineContentTagEffect);

export const SetVarEffectSchema = z
  .object({
    type: z.literal("set_var"),
    path: z.string().min(1),
    value: z.unknown().optional(),
    expr: z.string().min(1).optional(),
    lifecycle: TriggerLifecycleSchema.optional(),
  })
  .strict();

const CategoryTargetSchema = z.union([
  z.literal("world"),
  z.object({ kind: z.literal("character"), cid: z.string().min(1) }).strict(),
]);

export const CopyItemEffectSchema = z
  .object({
    type: z.literal("copy_item"),
    from: z.string().min(1),
    to: z.string().min(1),
    preserve_tags: z.boolean().optional(),
    as_ref: z.boolean().optional(),
    overflow: z.enum(["force-oldest", "reject"]).optional(),
    category_target: CategoryTargetSchema.optional(),
  })
  .strict();

export const RemoveItemEffectSchema = z
  .object({
    type: z.literal("remove_item"),
    path: z.string().min(1),
  })
  .strict();

export const ApplyStatusEffectSchema = z
  .object({
    type: z.literal("apply_status"),
    target: z.string().min(1),
    status: z.record(z.string(), z.unknown()),
  })
  .strict();

export const RemoveStatusEffectSchema = z
  .object({
    type: z.literal("remove_status"),
    target: z.string().min(1),
    status_id: z.string().min(1).optional(),
    status_name: z.string().min(1).optional(),
    tag: z.string().min(1).optional(),
  })
  .strict();

export const SetDeadEffectSchema = z
  .object({
    type: z.literal("set_dead"),
    target: z.string().min(1),
  })
  .strict();

export const TriggerGmEffectSchema = z
  .object({ type: z.literal("trigger_gm") })
  .strict();

export const UiEventEffectSchema = z
  .object({
    type: z.literal("ui_event"),
    event: z.string().min(1),
    target: z.string().min(1).optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    mode: z.enum(UI_EVENT_MODES).optional(),
    scope: z.enum(UI_EVENT_SCOPES).optional(),
    lifecycle: TriggerLifecycleSchema.optional(),
  })
  .strict();

export const TriggerEffectSchema = z
  .discriminatedUnion("type", [
    ObjectTagEffectSchema,
    ContentTagEffectObjectSchema,
    SetVarEffectSchema,
    CopyItemEffectSchema,
    RemoveItemEffectSchema,
    ApplyStatusEffectSchema,
    RemoveStatusEffectSchema,
    SetDeadEffectSchema,
    TriggerGmEffectSchema,
    UiEventEffectSchema,
  ])
  .superRefine((effect, ctx) => {
    if (effect.type === "content_tag") {
      refineContentTagEffect(effect, ctx);
    }
  });
export type TriggerEffectSpec = z.infer<typeof TriggerEffectSchema>;

export const TriggerBindingSchema = z
  .object({
    var: z.string().min(1),
    source: z.string().min(1),
  })
  .strict();

export const TriggerBranchSchema = z
  .object({
    id: z.string().min(1).optional(),
    readonly: z.boolean().optional(),
    conditions: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const TriggerDefinitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    enabled: z.boolean().optional(),
    bindings: z.array(TriggerBindingSchema).optional(),
    branches: z.array(TriggerBranchSchema).min(1),
    effects: z.array(TriggerEffectSchema).default([]),
  })
  .strict();
export type TriggerDefinition = z.infer<typeof TriggerDefinitionSchema>;

// ---------------------------------------------------------------------------
// 规范化 / 编译类型
// ---------------------------------------------------------------------------

export interface NormalizedTriggerBranch {
  id?: string;
  readonly: boolean;
  conditions: string[];
}

export interface NormalizedTriggerBinding {
  var: string;
  source: string;
}

export interface NormalizedTrigger {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  bindings: NormalizedTriggerBinding[];
  branches: NormalizedTriggerBranch[];
  effects: TriggerEffectSpec[];
}

export interface CompiledTriggerBinding {
  var: string;
  source: string;
  compiled: CompiledTriggerExpr;
}

export interface CompiledTriggerBranch {
  id?: string;
  readonly: boolean;
  conditions: string[];
  compiled: CompiledTriggerExpr[];
}

export interface CompiledTrigger {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  bindings: CompiledTriggerBinding[];
  branches: CompiledTriggerBranch[];
  effects: TriggerEffectSpec[];
  /** 所有分支共同必需的跨轴等值连接键（剪枝依据）。 */
  equalityJoins: TriggerEqualityJoin[];
  spec: NormalizedTrigger;
}

export interface TriggersRegistry {
  /** 规范化后的完整触发器定义（含内置合并结果；可序列化）。 */
  triggers: NormalizedTrigger[];
  /** 编译后的求值结构（与 triggers 同序）。 */
  compiled: CompiledTrigger[];
  builtinIds: readonly string[];
}

export interface BindingTuple {
  /** 绑定元组稳定身份键（无绑定 = 空串）。 */
  bindingKey: string;
  bindings: Record<string, unknown>;
  bindingOwners: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 内置只读核心触发器
// ---------------------------------------------------------------------------

export const BUILTIN_TRIGGER_IDS = [
  "sys_gm_interval",
  "sys_upgrade_ready",
  "sys_death_cleanup",
  "sys_contact_channel",
] as const;
export type BuiltinTriggerId = (typeof BUILTIN_TRIGGER_IDS)[number];

const BUILTIN_ID_SET: ReadonlySet<string> = new Set(BUILTIN_TRIGGER_IDS);

/** 自定义触发器保留 id 前缀（避免伪造系统核心触发器）。 */
const RESERVED_TRIGGER_PREFIX = "sys_";

/** 内置只读 R 触发器规范定义（常量导出；调用方只读消费）。 */
export const BUILTIN_TRIGGERS: readonly NormalizedTrigger[] = [
  {
    id: "sys_gm_interval",
    name: "GM 周期到达",
    description:
      "GM 触发到达时的核心联动（核心分支只读；作者可追加平行条件分支以在自定义周期条件成立时触发 GM）",
    enabled: true,
    bindings: [],
    branches: [{ id: "core", readonly: true, conditions: ["sys.gm_trigger == true"] }],
    effects: [{ type: "trigger_gm" }],
  },
  {
    id: "sys_upgrade_ready",
    name: "角色升级条件提醒",
    description: "角色存在未兑现等级（满足升级条件）时推送升级提醒",
    enabled: true,
    bindings: [{ var: "c", source: "characters[*]" }],
    branches: [
      {
        id: "core",
        readonly: true,
        conditions: ["c.alive == true && c.level.current > c.level.upgraded"],
      },
    ],
    effects: [
      {
        type: "ui_event",
        event: "upgrade_ready",
        payload: { cid: "${c.cid}", name: "${c.name}" },
      },
    ],
  },
  {
    id: "sys_death_cleanup",
    name: "角色死亡清理联动",
    description: "角色进入死亡态时推送清理联动事件",
    enabled: true,
    bindings: [{ var: "c", source: "characters[*]" }],
    branches: [{ id: "core", readonly: true, conditions: ["c.alive == false"] }],
    effects: [
      {
        type: "ui_event",
        event: "character_dead",
        payload: { cid: "${c.cid}", name: "${c.name}" },
      },
    ],
  },
  {
    id: "sys_contact_channel",
    name: "远程联系频道联动",
    description: "角色持有远程联系频道时推送频道联动事件",
    enabled: true,
    bindings: [{ var: "c", source: "characters[*]" }],
    branches: [{ id: "core", readonly: true, conditions: ["c.channel != null"] }],
    effects: [
      {
        type: "ui_event",
        event: "contact_channel",
        payload: { cid: "${c.cid}", channel: "${c.channel}" },
      },
    ],
  },
];

/** 空触发器配置（经 parseTriggersRegistry 自动补齐内置只读触发器）。 */
export const EMPTY_TRIGGERS_RAW: readonly unknown[] = Object.freeze([]);

// ---------------------------------------------------------------------------
// 深拷贝与规范化
// ---------------------------------------------------------------------------

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function issueText(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(根)"}: ${issue.message}`)
    .join("；");
}

function normalizeRawTrigger(def: TriggerDefinition): NormalizedTrigger {
  return {
    id: def.id,
    name: def.name,
    ...(def.description !== undefined ? { description: def.description } : {}),
    enabled: def.enabled ?? true,
    bindings: (def.bindings ?? []).map((binding) => ({ var: binding.var, source: binding.source })),
    branches: def.branches.map((branch) => ({
      ...(branch.id !== undefined ? { id: branch.id } : {}),
      readonly: branch.readonly ?? false,
      conditions: [...branch.conditions],
    })),
    effects: cloneJson(def.effects ?? []),
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameConditions(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((condition, index) => condition === b[index]);
}

// ---------------------------------------------------------------------------
// 表达式/模板编译校验
// ---------------------------------------------------------------------------

const RESERVED_BINDING_NAMES: ReadonlySet<string> = new Set([
  "world",
  "characters",
  "sys",
  "true",
  "false",
  "null",
  "all",
  "any",
  "count_where",
  "sum_where",
  "len",
  "has_tag",
  "has_ability",
  "floor",
  "ceil",
  "round",
  "abs",
  "min",
  "max",
  "if",
  "contains",
  "last",
]);

const IDENTIFIER_PATTERN = /^[A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*$/;

function validateTemplateField(value: string, label: string, atPath: string): void {
  compileTriggerTemplate(value, { label: `${label} 模板`, atPath });
}

function validateTargetField(value: string, label: string, atPath: string): void {
  if (value.includes("${") || value.includes("%")) {
    validateTemplateField(value, label, atPath);
  } else {
    compileTriggerExpr(value, { label, atPath });
  }
}

function validatePayloadTemplates(payload: unknown, atPath: string): void {
  if (typeof payload === "string") {
    validateTemplateField(payload, "ui_event payload", atPath);
    return;
  }
  if (Array.isArray(payload)) {
    payload.forEach((item, index) => validatePayloadTemplates(item, `${atPath}[${index}]`));
    return;
  }
  if (typeof payload === "object" && payload !== null) {
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      validatePayloadTemplates(value, `${atPath}.${key}`);
    }
  }
}

function validateEffectExpressions(effect: TriggerEffectSpec, atPath: string): void {
  switch (effect.type) {
    case "object_tag":
      validateTargetField(effect.target, "object_tag.target", atPath);
      validateTemplateField(effect.tag, "object_tag.tag", atPath);
      return;
    case "content_tag":
      validateTemplateField(effect.path, "content_tag.path", atPath);
      if (effect.tag !== undefined) {
        validateTemplateField(effect.tag, "content_tag.tag", atPath);
      }
      if (effect.chain !== undefined) {
        for (const item of effect.chain) {
          validateTemplateField(item, "content_tag.chain[]", atPath);
        }
      }
      if (effect.chains !== undefined) {
        for (const chain of effect.chains) {
          for (const item of chain) {
            validateTemplateField(item, "content_tag.chains[][]", atPath);
          }
        }
      }
      if (effect.tags !== undefined) {
        for (const item of effect.tags) {
          validateTemplateField(item, "content_tag.tags[]", atPath);
        }
      }
      return;
    case "set_var":
      if (effect.value === undefined && effect.expr === undefined) {
        throw new Error(`${atPath}：set_var 需要 value 或 expr 之一`);
      }
      validateTemplateField(effect.path, "set_var.path", atPath);
      if (effect.expr !== undefined) {
        compileTriggerExpr(effect.expr, { label: "set_var.expr", atPath });
      }
      return;
    case "copy_item":
      validateTemplateField(effect.from, "copy_item.from", atPath);
      validateTemplateField(effect.to, "copy_item.to", atPath);
      return;
    case "remove_item":
      validateTemplateField(effect.path, "remove_item.path", atPath);
      return;
    case "apply_status":
      validateTargetField(effect.target, "apply_status.target", atPath);
      return;
    case "remove_status":
      if (
        effect.status_id === undefined &&
        effect.status_name === undefined &&
        effect.tag === undefined
      ) {
        throw new Error(`${atPath}：remove_status 至少需要 status_id / status_name / tag 之一`);
      }
      validateTargetField(effect.target, "remove_status.target", atPath);
      if (effect.status_id !== undefined) {
        validateTemplateField(effect.status_id, "remove_status.status_id", atPath);
      }
      if (effect.status_name !== undefined) {
        validateTemplateField(effect.status_name, "remove_status.status_name", atPath);
      }
      if (effect.tag !== undefined) {
        validateTemplateField(effect.tag, "remove_status.tag", atPath);
      }
      return;
    case "set_dead":
      validateTargetField(effect.target, "set_dead.target", atPath);
      return;
    case "trigger_gm":
      return;
    case "ui_event":
      validateTemplateField(effect.event, "ui_event.event", atPath);
      if (effect.target !== undefined) validateTargetField(effect.target, "ui_event.target", atPath);
      if (effect.payload !== undefined) validatePayloadTemplates(effect.payload, `${atPath}.payload`);
      return;
  }
}

function compileTriggerDefinition(spec: NormalizedTrigger): CompiledTrigger {
  if (spec.id === "") throw new Error("触发器 id 不能为空");
  if (spec.branches.length === 0) throw new Error(`触发器 "${spec.id}" 至少需要一个分支`);
  const bindingVars = new Set<string>();
  const bindings: CompiledTriggerBinding[] = [];
  for (const binding of spec.bindings) {
    if (!IDENTIFIER_PATTERN.test(binding.var)) {
      throw new Error(`触发器 "${spec.id}" 的绑定变量名 "${binding.var}" 非法`);
    }
    if (RESERVED_BINDING_NAMES.has(binding.var)) {
      throw new Error(`触发器 "${spec.id}" 的绑定变量名 "${binding.var}" 占用保留标识符`);
    }
    if (bindingVars.has(binding.var)) {
      throw new Error(`触发器 "${spec.id}" 的绑定变量名重复: ${binding.var}`);
    }
    bindingVars.add(binding.var);
    const compiled = compileTriggerExpr(binding.source, {
      label: `触发器 "${spec.id}" 绑定源（${binding.var}）`,
    });
    bindings.push({ var: binding.var, source: binding.source, compiled });
  }
  const branchIds = new Set<string>();
  const branches: CompiledTriggerBranch[] = spec.branches.map((branch, branchIndex) => {
    if (branch.id !== undefined) {
      if (branchIds.has(branch.id)) {
        throw new Error(`触发器 "${spec.id}" 的分支 id 重复: ${branch.id}`);
      }
      branchIds.add(branch.id);
    }
    if (branch.conditions.length === 0) {
      throw new Error(`触发器 "${spec.id}" 第 ${branchIndex + 1} 条分支至少需要一个条件`);
    }
    const compiled = branch.conditions.map((condition) =>
      compileTriggerExpr(condition, {
        label: `触发器 "${spec.id}" 条件`,
        atPath: branch.id ?? `branches[${branchIndex}]`,
      }),
    );
    return {
      ...(branch.id !== undefined ? { id: branch.id } : {}),
      readonly: branch.readonly,
      conditions: [...branch.conditions],
      compiled,
    };
  });
  // 跨轴等值键：每分支内合取条件提取并取并集，各分支取交集（仅全分支共同必需才可剪枝）
  let commonJoins: Map<string, TriggerEqualityJoin> | null = null;
  for (const branch of branches) {
    const perBranch = new Map<string, TriggerEqualityJoin>();
    for (const compiled of branch.compiled) {
      for (const join of collectEqualityJoins(compiled, bindingVars)) {
        const ordered = join.leftVar < join.rightVar ? join : swapJoin(join);
        const key = `${ordered.leftVar}.${ordered.leftPath.join(".")}==${ordered.rightVar}.${ordered.rightPath.join(".")}`;
        perBranch.set(key, ordered);
      }
    }
    if (commonJoins === null) {
      commonJoins = perBranch;
    } else {
      const next = new Map<string, TriggerEqualityJoin>();
      for (const [key, join] of commonJoins) {
        if (perBranch.has(key)) next.set(key, join);
      }
      commonJoins = next;
    }
  }
  const equalityJoins = [...(commonJoins?.values() ?? [])];
  spec.effects.forEach((effect, index) => {
    validateEffectExpressions(effect, `触发器 "${spec.id}" effects[${index}]`);
  });
  return {
    id: spec.id,
    name: spec.name,
    ...(spec.description !== undefined ? { description: spec.description } : {}),
    enabled: spec.enabled,
    bindings,
    branches,
    effects: spec.effects,
    equalityJoins,
    spec,
  };
}

function swapJoin(join: TriggerEqualityJoin): TriggerEqualityJoin {
  return {
    leftVar: join.rightVar,
    leftPath: join.rightPath,
    rightVar: join.leftVar,
    rightPath: join.leftPath,
  };
}

// ---------------------------------------------------------------------------
// 防篡改合并
// ---------------------------------------------------------------------------

function validateCustomBranches(id: string, branches: NormalizedTriggerBranch[]): void {
  for (const branch of branches) {
    if (branch.readonly) {
      throw new Error(`自定义触发器 "${id}" 不得将分支标记为 readonly: true`);
    }
  }
}

function mergeBuiltin(
  builtin: NormalizedTrigger,
  user: NormalizedTrigger,
): NormalizedTrigger {
  if (user.enabled === false) {
    throw new Error(`内置只读触发器 "${builtin.id}" 不可禁用`);
  }
  if (user.name !== builtin.name) {
    throw new Error(`内置只读触发器 "${builtin.id}" 不可改名（只读核心触发器）`);
  }
  if (!sameJson(user.bindings, builtin.bindings)) {
    throw new Error(`内置只读触发器 "${builtin.id}" 不可修改绑定轴`);
  }
  // 全部内置只读分支必须原样保留（按 id 对齐；条件逐项一致）
  for (const core of builtin.branches) {
    if (!core.readonly) continue;
    const match = user.branches.find(
      (branch) => (core.id === undefined ? branch.id === undefined : branch.id === core.id),
    );
    if (match === undefined) {
      throw new Error(
        `内置只读触发器 "${builtin.id}" 缺少只读核心分支${core.id !== undefined ? ` "${core.id}"` : ""}（禁止删除只读分支）`,
      );
    }
    if (!match.readonly) {
      throw new Error(`内置只读触发器 "${builtin.id}" 的只读核心分支不可改为非只读`);
    }
    if (!sameConditions(match.conditions, core.conditions)) {
      throw new Error(`内置只读触发器 "${builtin.id}" 的只读核心分支条件不可修改`);
    }
  }
  const extraBranches = user.branches.filter(
    (branch) => !builtin.branches.some((core) => core.readonly && core.id === branch.id),
  );
  validateCustomBranches(builtin.id, extraBranches);
  // 内置效果必须保留为前缀，仅允许追加额外效果
  if (user.effects.length < builtin.effects.length) {
    throw new Error(`内置只读触发器 "${builtin.id}" 不可删除内置效果`);
  }
  for (let i = 0; i < builtin.effects.length; i += 1) {
    if (!sameJson(user.effects[i], builtin.effects[i])) {
      throw new Error(`内置只读触发器 "${builtin.id}" 的内置效果不可修改（只允许追加额外效果）`);
    }
  }
  return {
    id: builtin.id,
    name: builtin.name,
    ...(user.description !== undefined
      ? { description: user.description }
      : builtin.description !== undefined
        ? { description: builtin.description }
        : {}),
    enabled: true,
    bindings: cloneJson(builtin.bindings),
    branches: [
      ...builtin.branches
        .filter((branch) => branch.readonly)
        .map((branch) => cloneJson(branch)),
      ...extraBranches.map((branch) => ({
        ...(branch.id !== undefined ? { id: branch.id } : {}),
        readonly: false,
        conditions: [...branch.conditions],
      })),
    ],
    effects: cloneJson(user.effects),
  };
}

// ---------------------------------------------------------------------------
// 解析唯一出口
// ---------------------------------------------------------------------------

/**
 * 严格解析触发器配置数组（缺省/null = 空数组）→ 合并内置只读触发器后的注册表。
 * 任何形状/语义/防篡改违规即抛明确错误。
 */
export function parseTriggersRegistry(raw: unknown): TriggersRegistry {
  let listRaw: unknown;
  if (raw === undefined || raw === null) {
    listRaw = [];
  } else if (Array.isArray(raw)) {
    listRaw = raw;
  } else {
    throw new Error("triggers 必须是触发器定义数组");
  }
  const parsed = z.array(TriggerDefinitionSchema).safeParse(listRaw);
  if (!parsed.success) {
    throw new Error(`触发器配置形状非法：${issueText(parsed.error)}`);
  }
  const input = parsed.data;
  const byId = new Map<string, TriggerDefinition>();
  for (const def of input) {
    if (byId.has(def.id)) throw new Error(`触发器 id 重复: ${def.id}`);
    byId.set(def.id, def);
  }
  for (const def of input) {
    if (!BUILTIN_ID_SET.has(def.id) && def.id.startsWith(RESERVED_TRIGGER_PREFIX)) {
      throw new Error(`触发器 id "${def.id}" 使用了系统保留前缀 "${RESERVED_TRIGGER_PREFIX}"`);
    }
  }
  const normalized: NormalizedTrigger[] = [];
  for (const builtin of BUILTIN_TRIGGERS) {
    const userRaw = byId.get(builtin.id);
    if (userRaw === undefined) {
      normalized.push(cloneJson(builtin));
    } else {
      normalized.push(mergeBuiltin(builtin, normalizeRawTrigger(userRaw)));
    }
  }
  for (const def of input) {
    if (BUILTIN_ID_SET.has(def.id)) continue;
    const trigger = normalizeRawTrigger(def);
    validateCustomBranches(trigger.id, trigger.branches);
    normalized.push(trigger);
  }
  const compiled = normalized.map((trigger) => compileTriggerDefinition(trigger));
  return {
    triggers: normalized,
    compiled,
    builtinIds: BUILTIN_TRIGGER_IDS,
  };
}

/** 触发器激活表键：`triggerId::bindingKey`。 */
export function triggerActiveKeyOf(triggerId: string, bindingKey: string): string {
  return `${triggerId}::${bindingKey}`;
}

// ---------------------------------------------------------------------------
// 绑定元组枚举（跨轴等值键哈希剪枝）
// ---------------------------------------------------------------------------

interface AxisItem {
  value: unknown;
  ownerRoot: unknown;
  identity: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function looksLikeCharacterRoot(v: unknown): boolean {
  return isPlainObject(v) && (Object.hasOwn(v, "cid") || Object.hasOwn(v, "has_tag") || Object.hasOwn(v, "vars"));
}

function scalarField(obj: unknown, key: string): string | undefined {
  if (!isPlainObject(obj)) return undefined;
  if (!Object.hasOwn(obj, key)) return undefined;
  const raw = obj[key];
  const value = isPlainObject(raw) && Object.hasOwn(raw, "value") ? raw["value"] : raw;
  if (typeof value === "string" || typeof value === "number") return String(value);
  return undefined;
}

function collectionOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isPlainObject(value)) {
    return Object.entries(value)
      .filter(([key]) => !["tags", "detags", "extend_tags", "ref", "active_when"].includes(key))
      .map(([, item]) => item);
  }
  if (value === undefined || value === null) return [];
  return [value];
}

function axisItemsOf(values: unknown[], worldRoot: unknown): AxisItem[] {
  const base = values.map((value, index) => {
    const identity =
      scalarField(value, "cid") ?? scalarField(value, "id") ?? (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : `#${index}`);
    return {
      value,
      ownerRoot: looksLikeCharacterRoot(value) ? value : worldRoot,
      identity,
    };
  });
  // 同身份去重：重复身份追加下标区分，保证 bindingKey 稳定且唯一
  const seen = new Map<string, number>();
  for (const item of base) {
    const count = seen.get(item.identity) ?? 0;
    if (count > 0) item.identity = `${item.identity}#${count}`;
    seen.set(item.identity, count + 1);
  }
  return base;
}

/**
 * 枚举触发器绑定元组：按绑定轴声明顺序求值集合源并做跨轴等值连接键哈希索引剪枝
 * （等值键来自解析期提取的全分支必需连接键，不破坏普通 `||` 分支语义）。
 * 无绑定的触发器恒返回单个空绑定元组。
 */
export function evaluateBindingTuples(
  trigger: CompiledTrigger,
  roots: TriggerRoots,
): BindingTuple[] {
  if (trigger.bindings.length === 0) {
    return [{ bindingKey: "", bindings: {}, bindingOwners: {} }];
  }
  const axes: AxisItem[][] = trigger.bindings.map((binding) => {
    const raw = binding.compiled.evaluate({
      world: roots.world,
      characters: roots.characters,
      sys: roots.sys,
    });
    return axisItemsOf(collectionOf(raw), roots.world);
  });
  const axisByVar = new Map<string, number>();
  trigger.bindings.forEach((binding, index) => axisByVar.set(binding.var, index));

  // 每个绑定轴按等值键路径建索引：pathKey -> (equalityKey -> 轴元素下标列表)
  const neededPaths = new Map<number, Map<string, string[]>>();
  const addNeededPath = (axis: number, path: readonly string[]): void => {
    if (path.length === 0) return;
    let paths = neededPaths.get(axis);
    if (paths === undefined) {
      paths = new Map();
      neededPaths.set(axis, paths);
    }
    paths.set(path.join("."), [...path]);
  };
  for (const join of trigger.equalityJoins) {
    const leftAxis = axisByVar.get(join.leftVar);
    const rightAxis = axisByVar.get(join.rightVar);
    if (leftAxis === undefined || rightAxis === undefined) continue;
    addNeededPath(leftAxis, join.leftPath);
    addNeededPath(rightAxis, join.rightPath);
  }
  const indexes = new Map<number, Map<string, Map<string, number[]>>>();
  for (const [axis, paths] of neededPaths) {
    const axisIndexes = new Map<string, Map<string, number[]>>();
    for (const [pathKey, path] of paths) {
      const byKey = new Map<string, number[]>();
      axes[axis]!.forEach((item, itemIndex) => {
        const value = evaluateKeyPath(item.value, path, roots, item.ownerRoot);
        const key = equalityKeyOf(value);
        const bucket = byKey.get(key);
        if (bucket === undefined) byKey.set(key, [itemIndex]);
        else bucket.push(itemIndex);
      });
      axisIndexes.set(pathKey, byKey);
    }
    indexes.set(axis, axisIndexes);
  }
  // 约束：轴 i（后绑定）与已绑定轴 k 的连接关系
  interface Constraint {
    axis: number;
    path: string[];
    otherAxis: number;
    otherPath: string[];
  }
  const constraints: Constraint[] = [];
  for (const join of trigger.equalityJoins) {
    const leftAxis = axisByVar.get(join.leftVar);
    const rightAxis = axisByVar.get(join.rightVar);
    if (leftAxis === undefined || rightAxis === undefined) continue;
    const [earlier, later] =
      leftAxis < rightAxis ? [leftAxis, rightAxis] : [rightAxis, leftAxis];
    const laterPath = leftAxis < rightAxis ? join.leftPath : join.rightPath;
    const earlierPath = leftAxis < rightAxis ? join.rightPath : join.leftPath;
    constraints.push({
      axis: later,
      path: laterPath,
      otherAxis: earlier,
      otherPath: earlierPath,
    });
  }

  const out: BindingTuple[] = [];
  const chosen: Array<AxisItem | undefined> = new Array(trigger.bindings.length).fill(undefined);
  const walk = (axis: number): void => {
    if (axis === trigger.bindings.length) {
      const bindings: Record<string, unknown> = {};
      const bindingOwners: Record<string, unknown> = {};
      const keyParts: string[] = [];
      trigger.bindings.forEach((binding, index) => {
        const item = chosen[index]!;
        bindings[binding.var] = item.value;
        bindingOwners[binding.var] = item.ownerRoot;
        keyParts.push(`${binding.var}=${encodeURIComponent(item.identity)}`);
      });
      out.push({ bindingKey: keyParts.join("&"), bindings, bindingOwners });
      return;
    }
    const allAxisItems = axes[axis]!;
    let candidates: number[] | null = null;
    for (const constraint of constraints) {
      if (constraint.axis !== axis) continue;
      const otherItem = chosen[constraint.otherAxis];
      if (otherItem === undefined) continue;
      const otherValue = evaluateKeyPath(
        otherItem.value,
        constraint.otherPath,
        roots,
        otherItem.ownerRoot,
      );
      const wanted = equalityKeyOf(otherValue);
      const byKey = indexes.get(axis)?.get(constraint.path.join("."));
      const bucket = byKey?.get(wanted) ?? [];
      if (candidates === null) {
        candidates = [...bucket];
      } else {
        const allow = new Set(bucket);
        candidates = candidates.filter((index) => allow.has(index));
      }
      if (candidates.length === 0) return;
    }
    const indices = candidates ?? allAxisItems.map((_, index) => index);
    for (const index of indices) {
      chosen[axis] = allAxisItems[index];
      walk(axis + 1);
    }
    chosen[axis] = undefined;
  };
  walk(0);
  return out;
}
