/**
 * 能力体系纯逻辑（禁 IO/LLM/server/truth/application，审计守护）。
 *
 * 能力注册表 = {abilities, channels}：
 * - abilities = 能力名 → {description?}（键即能力名，非空且与去空白形态一致）；
 * - channels = 输出通道 → {description?, required_abilities}；通道键封闭于
 *   OUTPUT_CHANNEL_IDS，所需能力按声明序去重且必须已在 abilities 登记。
 * 注册表严格解析唯一出口 = parseAbilitiesRegistry；整份文件可缺省（缺省 = 空注册表，
 * 旧世界包不声明能力体系即不受影响）。
 *
 * 门控是纯判定：角色持有能力集（由档内 has_abilities 池读出）+ 注册表 → 每通道的
 * requiredAbilities / missingAbilities / allowed；写侧（决策返回）按该视图做硬校验，
 * 注入侧按同一视图生成开放/禁用提示。关闭能力体系（模板未声明 has_abilities 且注册表
 * 为空）时全部通道放行，决策包回到「inner 必填 + dialogue/action 至少其一」的通用下限。
 */
import { z } from "zod";
import type { DecisionPackage } from "../types.js";

/** 输出通道封闭集：决策包可产出的全部输出面（对话/行动/内心/联系/唤醒/挂断/确认/GM 请求/升级）。 */
export const OUTPUT_CHANNEL_IDS = [
  "dialogue",
  "action",
  "inner",
  "contact",
  "wake",
  "leave",
  "confirm",
  "gm_request",
  "upgrade",
] as const;
export type OutputChannelId = (typeof OUTPUT_CHANNEL_IDS)[number];

/** 通道人读名（错误文案与注入提示共用）。 */
export const OUTPUT_CHANNEL_LABELS: Readonly<Record<OutputChannelId, string>> = {
  dialogue: "台词",
  action: "行动",
  inner: "内心",
  contact: "联系",
  wake: "唤醒",
  leave: "挂断",
  confirm: "确认",
  gm_request: "GM 请求",
  upgrade: "升级",
};

/** 单条能力声明（id = abilities 记录的键）。 */
export interface AbilityEntry {
  id: string;
  description?: string;
}

/** 单条通道声明（required_abilities 已去重保序，且每项都在 abilities 注册表内）。 */
export interface OutputChannelSpec {
  id: OutputChannelId;
  description?: string;
  required_abilities: readonly string[];
}

/** 能力注册表：能力名表 + 可选的输出通道门控（未声明的通道 = 无要求）。 */
export interface AbilitiesRegistry {
  abilities: Record<string, AbilityEntry>;
  channels: Partial<Record<OutputChannelId, OutputChannelSpec>>;
}

/** 空注册表（关闭能力体系；每次消费只读，不共享可变状态）。 */
export const EMPTY_ABILITIES_REGISTRY: AbilitiesRegistry = { abilities: {}, channels: {} };

// ---------------------------------------------------------------------------
// 严格解析
// ---------------------------------------------------------------------------

const AbilityEntrySchema = z
  .object({ description: z.string().min(1).optional() })
  .strict();

const OutputChannelSpecSchema = z
  .object({
    description: z.string().min(1).optional(),
    required_abilities: z.array(z.string().min(1)),
  })
  .strict();

const AbilitiesFileSchema = z
  .object({
    abilities: z.record(z.string(), AbilityEntrySchema),
    channels: z.record(z.string(), OutputChannelSpecSchema).optional(),
  })
  .strict();

/** 名称必须非空且与去空白形态一致（避免“看起来同名”的不可见差异）。 */
function isCanonicalName(name: string): boolean {
  return name !== "" && name.trim() === name;
}

function issueText(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(根)"}: ${issue.message}`)
    .join("；");
}

/**
 * 严格解析能力注册表：顶层只允许 abilities / channels；能力键非空去空白一致；通道键
 * 必须属于 OUTPUT_CHANNEL_IDS；required_abilities 每项非空、去重保序且必须已在
 * abilities 登记。任何违规 = 抛错（消息带违规定位）。
 */
export function parseAbilitiesRegistry(raw: unknown): AbilitiesRegistry {
  const parsed = AbilitiesFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`能力注册表形状非法：${issueText(parsed.error)}`);
  }
  const data = parsed.data;
  for (const name of Object.keys(data.abilities)) {
    if (!isCanonicalName(name)) {
      throw new Error(`能力注册表的能力名 "${name}" 非法：不得为空或含首尾空白`);
    }
  }
  const channels: Partial<Record<OutputChannelId, OutputChannelSpec>> = {};
  if (data.channels !== undefined) {
    for (const [id, spec] of Object.entries(data.channels)) {
      if (!(OUTPUT_CHANNEL_IDS as readonly string[]).includes(id)) {
        throw new Error(
          `能力注册表的通道键 "${id}" 非法：只允许 ${OUTPUT_CHANNEL_IDS.join(" / ")}`,
        );
      }
      const required: string[] = [];
      const seen = new Set<string>();
      for (const name of spec.required_abilities) {
        if (!isCanonicalName(name)) {
          throw new Error(`能力注册表通道 "${id}" 的所需能力名 "${name}" 非法：不得为空或含首尾空白`);
        }
        if (seen.has(name)) continue;
        if (!Object.hasOwn(data.abilities, name)) {
          throw new Error(
            `能力注册表通道 "${id}" 引用了未注册的能力 "${name}"（须先在 abilities 登记）`,
          );
        }
        seen.add(name);
        required.push(name);
      }
      channels[id as OutputChannelId] = {
        id: id as OutputChannelId,
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        required_abilities: required,
      };
    }
  }
  const abilities: Record<string, AbilityEntry> = {};
  for (const [id, entry] of Object.entries(data.abilities)) {
    abilities[id] = { id, ...(entry.description !== undefined ? { description: entry.description } : {}) };
  }
  return { abilities, channels };
}

/** 缺省解析：null / undefined = 空注册表（世界包缺 abilities.json），其余走严格解析。 */
export function parseAbilitiesRegistryOrEmpty(raw: unknown): AbilitiesRegistry {
  if (raw === null || raw === undefined) return EMPTY_ABILITIES_REGISTRY;
  return parseAbilitiesRegistry(raw);
}

/** 空注册表判定（能力表与通道表都为空 = 能力体系未启用）。 */
export function isAbilitiesRegistryEmpty(reg: AbilitiesRegistry): boolean {
  return Object.keys(reg.abilities).length === 0 && Object.keys(reg.channels).length === 0;
}

// ---------------------------------------------------------------------------
// 纯与过滤与门控
// ---------------------------------------------------------------------------

/** 全员命中判定：required 为空恒真。 */
export function hasAllAbilities(held: ReadonlySet<string>, required: readonly string[]): boolean {
  for (const name of required) {
    if (!held.has(name)) return false;
  }
  return true;
}

/** 缺失能力：按 required 序去重（同一能力只报一次）。 */
export function missingAbilitiesOf(held: ReadonlySet<string>, required: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of required) {
    if (held.has(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** 单通道门控结果：allowed 仅由 requiredAbilities ⊆ held 决定。 */
export interface ActorChannelGate {
  allowed: boolean;
  requiredAbilities: string[];
  missingAbilities: string[];
  description?: string;
}

/** 一个角色的能力视图（全通道门控 + 空决策/纯内心决策的放行标记）。 */
export interface ActorAbilitiesView {
  enabled: boolean;
  held: string[];
  channels: Record<OutputChannelId, ActorChannelGate>;
  allowInnerOnly: boolean;
  allowEmpty: boolean;
}

/**
 * 逐通道门控：enabled=false 时全部放行（旧世界包零影响）；enabled=true 时按注册表
 * 逐通道计算 requiredAbilities / missingAbilities。allowEmpty = 内心与言行通道全禁
 * （空决策合法）；allowInnerOnly = 只余内心通道（沉默+定身）。
 */
export function evaluateChannelGates(
  registry: AbilitiesRegistry,
  held: ReadonlySet<string>,
  enabled: boolean,
): ActorAbilitiesView {
  const channels = {} as Record<OutputChannelId, ActorChannelGate>;
  for (const id of OUTPUT_CHANNEL_IDS) {
    if (!enabled) {
      channels[id] = { allowed: true, requiredAbilities: [], missingAbilities: [] };
      continue;
    }
    const spec = registry.channels[id];
    const requiredAbilities = spec === undefined ? [] : [...spec.required_abilities];
    const missingAbilities = missingAbilitiesOf(held, requiredAbilities);
    channels[id] = {
      allowed: missingAbilities.length === 0,
      requiredAbilities,
      missingAbilities,
      ...(spec?.description !== undefined ? { description: spec.description } : {}),
    };
  }
  const sortedHeld = [...held].sort();
  if (!enabled) {
    return {
      enabled: false,
      held: sortedHeld,
      channels,
      allowInnerOnly: false,
      allowEmpty: false,
    };
  }
  const allowEmpty =
    !channels.dialogue.allowed && !channels.action.allowed && !channels.inner.allowed;
  const allowInnerOnly =
    !allowEmpty && !channels.dialogue.allowed && !channels.action.allowed && channels.inner.allowed;
  return { enabled: true, held: sortedHeld, channels, allowInnerOnly, allowEmpty };
}

// ---------------------------------------------------------------------------
// 返回侧硬校验
// ---------------------------------------------------------------------------

/** 判定一个字符串是否为输出通道 id。 */
export function isOutputChannelId(value: string): value is OutputChannelId {
  return (OUTPUT_CHANNEL_IDS as readonly string[]).includes(value);
}

/** 通道禁用错误（文案含人读名、通道 id 与缺失能力列表）。 */
function channelDisabled(label: string, id: string, gate: ActorChannelGate): Error {
  const missing = gate.missingAbilities.length === 0 ? "（无）" : gate.missingAbilities.join("、");
  return new Error(`输出通道已禁用：${label}（${id}），缺少能力 [${missing}]`);
}

/**
 * 决策包返回侧硬校验（玩家输入/NPC 决策/编辑重放同一道）：
 * 1) 能力体系启用时，逐个已产出的输出通道硬校验（台词/行动/内心与各标记通道）；
 * 2) 动态最低内容完整性（决策包 schema 只做纯结构约束）：内心通道开放则 inner 必填；
 *    台词或行动通道开放则 dialogue/action 至少其一；纯内心/空决策按视图放行。
 */
export function validateDecisionAbilities(pkg: DecisionPackage, view: ActorAbilitiesView): void {
  if (view.enabled) {
    if (pkg.dialogue !== undefined && !view.channels.dialogue.allowed) {
      throw channelDisabled(OUTPUT_CHANNEL_LABELS.dialogue, "dialogue", view.channels.dialogue);
    }
    if (pkg.action !== undefined && !view.channels.action.allowed) {
      throw channelDisabled(OUTPUT_CHANNEL_LABELS.action, "action", view.channels.action);
    }
    if (pkg.inner !== undefined && !view.channels.inner.allowed) {
      throw channelDisabled(OUTPUT_CHANNEL_LABELS.inner, "inner", view.channels.inner);
    }
    for (const marker of pkg.markers ?? []) {
      // action 标记由动作定义自身的 required_abilities 门控，不与自由行动文案通道混用
      if (marker.type === "action" || !isOutputChannelId(marker.type)) continue;
      const gate = view.channels[marker.type];
      if (!gate.allowed) {
        throw channelDisabled(OUTPUT_CHANNEL_LABELS[marker.type], marker.type, gate);
      }
    }
  }
  if (view.channels.inner.allowed && pkg.inner === undefined) {
    throw new Error("inner 为必填字段");
  }
  if (
    (view.channels.dialogue.allowed || view.channels.action.allowed) &&
    pkg.dialogue === undefined &&
    pkg.action === undefined
  ) {
    throw new Error("dialogue 与 action 至少其一");
  }
}
