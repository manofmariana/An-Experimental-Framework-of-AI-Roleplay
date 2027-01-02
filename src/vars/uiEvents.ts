/**
 * 世界包界面事件注册表与待处理事件契约（纯逻辑，零 IO）。
 *
 * 界面事件 = 世界包 ui/ 目录声明的前端页面（事件名 → 入口/标题/可选的 NPC 交互配置），
 * 以及触发器 ui_event 产生的待处理事件响应。本模块只负责形状校验、路径合法性校验与
 * 段级通配白名单匹配；不读文件、不访问变量树、不做 JSON Schema 引擎校验。
 */
import { z } from "zod";

/** 路径段中禁止出现的原型链敏感键。 */
const UNSAFE_PATH_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isNonEmptyTrimString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function assertIntInRange(value: unknown, field: string, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} 的 ${field} 必须是 ${min}..${max} 之间的整数`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// 界面事件模式、作用域与生成器配置契约
// ---------------------------------------------------------------------------

export const UI_EVENT_MODES = ["on_turn", "immediate", "persistent"] as const;
export type UiEventMode = (typeof UI_EVENT_MODES)[number];

export const UI_EVENT_SCOPES = ["actor", "location", "global"] as const;
export type UiEventScope = (typeof UI_EVENT_SCOPES)[number];

const UI_EVENT_MODE_SET: ReadonlySet<string> = new Set(UI_EVENT_MODES);
const UI_EVENT_SCOPE_SET: ReadonlySet<string> = new Set(UI_EVENT_SCOPES);

export interface UiEventGeneratorConfig {
  id: string;
  typeName: string;
  targetPath: string;
  mode?: "append" | "set";
  defaultCount?: number; // int 1..10, default 1
  maxCount?: number; // int 1..10, default 10
  withAction?: boolean; // default false
  allowedNestedTypes?: string[];
  needsGmOnComplete?: boolean;
  specHint?: string;
  autoRun?: boolean; // default false
  maxCalls?: number; // int 1..50, default 5
  npcMaxCalls?: number; // int 1..20, optional (defaults to min(maxCalls, 3) at runtime)
}

const GENERATOR_CONFIG_KEYS = [
  "id",
  "typeName",
  "targetPath",
  "mode",
  "defaultCount",
  "maxCount",
  "withAction",
  "allowedNestedTypes",
  "needsGmOnComplete",
  "specHint",
  "autoRun",
  "maxCalls",
  "npcMaxCalls",
] as const;

function validateGeneratorTargetPath(rawPath: unknown, label: string): string {
  const at = `${label} 的 targetPath`;
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new Error(`${at} 必须是非空字符串`);
  }
  if (rawPath !== rawPath.trim()) {
    throw new Error(`${at} 非法（"${rawPath}"）：路径不能含首尾空白`);
  }
  if (rawPath.includes("..")) {
    throw new Error(`${at} 非法（"${rawPath}"）：不允许 ".." 路径段`);
  }
  if (
    !(
      rawPath.startsWith("world.") ||
      rawPath.startsWith("self.") ||
      rawPath.startsWith("player.") ||
      rawPath.startsWith("characters.")
    )
  ) {
    throw new Error(`${at} 非法（"${rawPath}"）：必须以 "world."、"self."、"player." 或 "characters.{cid}." 开头`);
  }
  const segments = rawPath.split(".");
  if (rawPath.startsWith("characters.") && segments.length < 3) {
    throw new Error(`${at} 非法（"${rawPath}"）：characters 路径必须形如 "characters.{cid}.字段"`);
  }
  for (const segment of segments) {
    if (segment === "" || segment === ".") {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许空路径段`);
    }
    if (segment === "..") {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许 ".." 路径段`);
    }
    if (UNSAFE_PATH_KEYS.has(segment)) {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许原型链危险键 "${segment}"`);
    }
  }
  return rawPath;
}

/** 严格解析单个界面事件生成器配置：拒绝未知字段、非法 targetPath、越界计数与 id 不匹配。 */
export function parseUiEventGeneratorConfig(
  raw: unknown,
  expectedId?: string,
  eventName?: string,
): UiEventGeneratorConfig {
  const eventPrefix =
    eventName !== undefined && eventName.trim().length > 0 ? `事件 "${eventName}" 的 ` : "";
  const label =
    expectedId !== undefined && expectedId.trim().length > 0
      ? `${eventPrefix}生成器 "${expectedId}" 配置`
      : `${eventPrefix}生成器配置`;
  if (!isPlainObject(raw)) {
    throw new Error(`${label} 必须是普通对象`);
  }
  for (const key of Object.keys(raw)) {
    if (!(GENERATOR_CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new Error(`${label} 含未知字段 "${key}"（仅允许 ${GENERATOR_CONFIG_KEYS.join(" / ")}）`);
    }
  }
  let id: string;
  const rawId = raw["id"];
  if (expectedId !== undefined) {
    if (!isNonEmptyTrimString(expectedId) || UNSAFE_PATH_KEYS.has(expectedId)) {
      throw new Error(`${eventPrefix}生成器 id 非法: ${JSON.stringify(expectedId)}`);
    }
    if (rawId !== undefined) {
      if (!isNonEmptyTrimString(rawId)) {
        throw new Error(`${label} 的 id 必须是非空字符串`);
      }
      if (rawId !== expectedId) {
        throw new Error(`${label} 的 id "${rawId}" 与键名 "${expectedId}" 不一致`);
      }
    }
    id = expectedId;
  } else {
    if (!isNonEmptyTrimString(rawId) || UNSAFE_PATH_KEYS.has(rawId)) {
      throw new Error(`${label} 的 id 必须是非空字符串且不能为危险键`);
    }
    id = rawId;
  }

  const typeName = raw["typeName"];
  if (!isNonEmptyTrimString(typeName)) {
    throw new Error(`${label} 的 typeName 必须是非空字符串`);
  }
  const targetPath = validateGeneratorTargetPath(raw["targetPath"], label);
  const config: UiEventGeneratorConfig = { id, typeName, targetPath };

  const mode = raw["mode"];
  if (mode !== undefined) {
    if (mode !== "append" && mode !== "set") {
      throw new Error(`${label} 的 mode 必须是 "append" 或 "set"`);
    }
    config.mode = mode;
  }

  const defaultCountRaw = raw["defaultCount"];
  const maxCountRaw = raw["maxCount"];
  const defaultCount =
    defaultCountRaw !== undefined ? assertIntInRange(defaultCountRaw, "defaultCount", 1, 10, label) : undefined;
  const maxCount =
    maxCountRaw !== undefined ? assertIntInRange(maxCountRaw, "maxCount", 1, 10, label) : undefined;
  if ((defaultCount ?? 1) > (maxCount ?? 10)) {
    throw new Error(`${label} 的 defaultCount（${defaultCount ?? 1}）不能大于 maxCount（${maxCount ?? 10}）`);
  }
  if (defaultCount !== undefined) config.defaultCount = defaultCount;
  if (maxCount !== undefined) config.maxCount = maxCount;

  const withAction = raw["withAction"];
  if (withAction !== undefined) {
    if (typeof withAction !== "boolean") {
      throw new Error(`${label} 的 withAction 必须是布尔值`);
    }
    config.withAction = withAction;
  }

  const allowedNestedTypes = raw["allowedNestedTypes"];
  if (allowedNestedTypes !== undefined) {
    if (!Array.isArray(allowedNestedTypes)) {
      throw new Error(`${label} 的 allowedNestedTypes 必须是字符串数组`);
    }
    config.allowedNestedTypes = allowedNestedTypes.map((item, index) => {
      if (!isNonEmptyTrimString(item)) {
        throw new Error(`${label} 的 allowedNestedTypes[${index}] 必须是非空字符串`);
      }
      return item;
    });
  }

  const needsGmOnComplete = raw["needsGmOnComplete"];
  if (needsGmOnComplete !== undefined) {
    if (typeof needsGmOnComplete !== "boolean") {
      throw new Error(`${label} 的 needsGmOnComplete 必须是布尔值`);
    }
    config.needsGmOnComplete = needsGmOnComplete;
  }

  const specHint = raw["specHint"];
  if (specHint !== undefined) {
    if (!isNonEmptyTrimString(specHint)) {
      throw new Error(`${label} 的 specHint 必须是非空字符串`);
    }
    config.specHint = specHint;
  }

  const autoRun = raw["autoRun"];
  if (autoRun !== undefined) {
    if (typeof autoRun !== "boolean") {
      throw new Error(`${label} 的 autoRun 必须是布尔值`);
    }
    config.autoRun = autoRun;
  }

  const maxCalls = raw["maxCalls"];
  if (maxCalls !== undefined) {
    config.maxCalls = assertIntInRange(maxCalls, "maxCalls", 1, 50, label);
  }

  const npcMaxCalls = raw["npcMaxCalls"];
  if (npcMaxCalls !== undefined) {
    config.npcMaxCalls = assertIntInRange(npcMaxCalls, "npcMaxCalls", 1, 20, label);
  }

  return config;
}

/** 严格解析事件的 generators 映射表（键名作为 id）。 */
export function parseUiEventGenerators(
  raw: unknown,
  eventName?: string,
): Record<string, UiEventGeneratorConfig> {
  const label =
    eventName !== undefined && eventName.trim().length > 0
      ? `事件 "${eventName}" 的 generators`
      : "generators";
  if (!isPlainObject(raw)) {
    throw new Error(`${label} 必须是普通对象`);
  }
  const out: Record<string, UiEventGeneratorConfig> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isNonEmptyTrimString(key)) {
      throw new Error(`${label} 含空生成器 id: ${JSON.stringify(key)}`);
    }
    if (UNSAFE_PATH_KEYS.has(key)) {
      throw new Error(`${label} 含非法生成器 id: ${JSON.stringify(key)}`);
    }
    out[key] = parseUiEventGeneratorConfig(value, key, eventName);
  }
  return out;
}

// ---------------------------------------------------------------------------
// NPC 交互配置契约
// ---------------------------------------------------------------------------

/** NPC 交互的返回语法提示：description / example 至少提供其一，对象严格只允许这两个键。 */
export interface UiEventNpcReturnSyntax {
  description?: string;
  example?: unknown;
}

export const UiEventNpcReturnSyntaxSchema = z
  .object({
    description: z
      .string()
      .refine((value) => value.trim().length > 0, { message: "returnSyntax.description 必须是非空字符串" })
      .optional(),
    example: z.unknown().optional(),
  })
  .strict()
  .refine((value) => value.description !== undefined || value.example !== undefined, {
    message: "returnSyntax 至少需要提供 description 或 example 之一",
  });

/** 界面事件的 NPC 交互配置（prompt 必填；路径字段严格校验语法与安全段）。 */
export interface UiEventNpcConfig {
  prompt: string;
  contextPaths?: string[];
  allowedPaths?: string[];
  returnSyntax?: string | UiEventNpcReturnSyntax;
  maxRounds?: number;
}

const NPC_CONFIG_KEYS = ["prompt", "contextPaths", "allowedPaths", "returnSyntax", "maxRounds"] as const;

type NpcPathField = "contextPaths" | "allowedPaths";

function validateNpcPath(rawPath: unknown, field: NpcPathField, index: number, label: string): string {
  const at = `${label} 的 ${field}[${index}]`;
  if (typeof rawPath !== "string") {
    throw new Error(`${at} 必须是字符串`);
  }
  if (rawPath.trim().length === 0) {
    throw new Error(`${at} 不能为空`);
  }
  if (rawPath !== rawPath.trim()) {
    throw new Error(`${at} 非法（"${rawPath}"）：路径不能含首尾空白`);
  }
  if (rawPath.includes("..")) {
    throw new Error(`${at} 非法（"${rawPath}"）：不允许 ".." 路径段`);
  }
  const allowWildcard = field === "allowedPaths";
  if (allowWildcard) {
    if (!(rawPath.startsWith("world.") || rawPath.startsWith("self."))) {
      throw new Error(`${at} 非法（"${rawPath}"）：必须以 "world." 或 "self." 开头`);
    }
  } else if (!(rawPath === "world" || rawPath === "self" || rawPath.startsWith("world.") || rawPath.startsWith("self."))) {
    throw new Error(`${at} 非法（"${rawPath}"）：必须为 "world"、"self" 或以 "world."、"self." 开头`);
  }
  const segments = rawPath.split(".");
  for (const segment of segments) {
    if (segment === "" || segment === ".") {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许空路径段`);
    }
    if (segment === "..") {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许 ".." 路径段`);
    }
    if (UNSAFE_PATH_KEYS.has(segment)) {
      throw new Error(`${at} 非法（"${rawPath}"）：不允许原型链危险键 "${segment}"`);
    }
    if (segment.includes("*")) {
      if (!(allowWildcard && segment === "*")) {
        throw new Error(
          `${at} 非法（"${rawPath}"）：${allowWildcard ? '通配符只允许作为独立路径段 "*"' : "不允许通配符"}`,
        );
      }
    }
  }
  return rawPath;
}

function parseReturnSyntax(raw: unknown, label: string): string | UiEventNpcReturnSyntax {
  if (typeof raw === "string") {
    if (raw.trim().length === 0) {
      throw new Error(`${label} 的 returnSyntax 不能为空字符串`);
    }
    return raw;
  }
  if (!isPlainObject(raw)) {
    throw new Error(`${label} 的 returnSyntax 必须是字符串或 { description?, example? } 对象`);
  }
  for (const key of Object.keys(raw)) {
    if (key !== "description" && key !== "example") {
      throw new Error(`${label} 的 returnSyntax 含未知字段 "${key}"（仅允许 description / example）`);
    }
  }
  const description = raw["description"];
  const example = raw["example"];
  const hasDescription = description !== undefined;
  const hasExample = example !== undefined;
  if (!hasDescription && !hasExample) {
    throw new Error(`${label} 的 returnSyntax 至少需要提供 description 或 example 之一`);
  }
  const result: UiEventNpcReturnSyntax = {};
  if (hasDescription) {
    if (!isNonEmptyTrimString(description)) {
      throw new Error(`${label} 的 returnSyntax.description 必须是非空字符串`);
    }
    result.description = description;
  }
  if (hasExample) result.example = example;
  return result;
}

/** 严格解析 NPC 交互配置：拒绝未知字段、空 prompt、非法路径与非法 returnSyntax。 */
export function parseUiEventNpcConfig(raw: unknown, eventName?: string): UiEventNpcConfig {
  const label =
    eventName !== undefined && eventName.trim().length > 0
      ? `事件 "${eventName}" 的 npc 配置`
      : "npc 配置";
  if (!isPlainObject(raw)) {
    throw new Error(`${label} 必须是普通对象`);
  }
  for (const key of Object.keys(raw)) {
    if (!(NPC_CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new Error(`${label} 含未知字段 "${key}"（仅允许 ${NPC_CONFIG_KEYS.join(" / ")}）`);
    }
  }
  const prompt = raw["prompt"];
  if (!isNonEmptyTrimString(prompt)) {
    throw new Error(`${label} 的 prompt 必须是非空字符串`);
  }
  const config: UiEventNpcConfig = { prompt };

  const contextPaths = raw["contextPaths"];
  if (contextPaths !== undefined) {
    if (!Array.isArray(contextPaths) || contextPaths.length === 0) {
      throw new Error(`${label} 的 contextPaths 必须是非空字符串数组`);
    }
    config.contextPaths = contextPaths.map((item, index) =>
      validateNpcPath(item, "contextPaths", index, label),
    );
  }

  const allowedPaths = raw["allowedPaths"];
  if (allowedPaths !== undefined) {
    if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
      throw new Error(`${label} 的 allowedPaths 必须是非空字符串数组`);
    }
    config.allowedPaths = allowedPaths.map((item, index) => validateNpcPath(item, "allowedPaths", index, label));
  }

  const returnSyntax = raw["returnSyntax"];
  if (returnSyntax !== undefined) {
    config.returnSyntax = parseReturnSyntax(returnSyntax, label);
  }

  const maxRounds = raw["maxRounds"];
  if (maxRounds !== undefined) {
    config.maxRounds = assertIntInRange(maxRounds, "maxRounds", 1, 20, label);
  }
  return config;
}

// ---------------------------------------------------------------------------
// 界面事件注册表契约
// ---------------------------------------------------------------------------

export interface UiEventRegistryEntry {
  event: string;
  entry: string;
  title?: string;
  mode?: UiEventMode;
  scope?: UiEventScope;
  npc?: UiEventNpcConfig;
  generators?: Record<string, UiEventGeneratorConfig>;
}

export type UiEventsRegistry = Record<string, UiEventRegistryEntry>;

export const EMPTY_UI_EVENTS_REGISTRY: UiEventsRegistry = Object.freeze({});

const UI_EVENT_REGISTRY_ENTRY_KEYS = [
  "event",
  "entry",
  "title",
  "mode",
  "scope",
  "npc",
  "generators",
] as const;

/**
 * 严格解析界面事件注册表：
 * - undefined / null 视为空注册表；
 * - 非普通对象、非法条目字段或非法 npc 配置均抛错；
 * - 条目 key 不得为空或原型链危险键。
 */
export function parseUiEventsRegistry(raw: unknown): UiEventsRegistry {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new Error("界面事件注册表必须是普通对象");
  }
  const events: UiEventsRegistry = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isNonEmptyTrimString(key)) {
      throw new Error(`界面事件注册表含空事件名: ${JSON.stringify(key)}`);
    }
    if (UNSAFE_PATH_KEYS.has(key)) {
      throw new Error(`界面事件注册表含非法事件名: ${JSON.stringify(key)}`);
    }
    const label = `界面事件注册表条目 ${JSON.stringify(key)}`;
    if (!isPlainObject(value)) {
      throw new Error(`${label} 必须是普通对象`);
    }
    for (const field of Object.keys(value)) {
      if (!(UI_EVENT_REGISTRY_ENTRY_KEYS as readonly string[]).includes(field)) {
        throw new Error(`${label} 含未知字段 "${field}"（仅允许 ${UI_EVENT_REGISTRY_ENTRY_KEYS.join(" / ")}）`);
      }
    }
    const event = value["event"];
    if (!isNonEmptyTrimString(event)) {
      throw new Error(`${label} 的 event 必须是非空字符串`);
    }
    const entry = value["entry"];
    if (!isNonEmptyTrimString(entry)) {
      throw new Error(`${label} 的 entry 必须是非空字符串`);
    }
    const record: UiEventRegistryEntry = { event, entry };
    const title = value["title"];
    if (title !== undefined) {
      if (!isNonEmptyTrimString(title)) {
        throw new Error(`${label} 的 title 必须是非空字符串`);
      }
      record.title = title;
    }
    const mode = value["mode"];
    if (mode !== undefined) {
      if (typeof mode !== "string" || !UI_EVENT_MODE_SET.has(mode)) {
        throw new Error(`${label} 的 mode 必须是 ${UI_EVENT_MODES.join(" / ")} 之一`);
      }
      record.mode = mode as UiEventMode;
    }
    const scope = value["scope"];
    if (scope !== undefined) {
      if (typeof scope !== "string" || !UI_EVENT_SCOPE_SET.has(scope)) {
        throw new Error(`${label} 的 scope 必须是 ${UI_EVENT_SCOPES.join(" / ")} 之一`);
      }
      record.scope = scope as UiEventScope;
    }
    const npc = value["npc"];
    if (npc !== undefined) {
      record.npc = parseUiEventNpcConfig(npc, event);
    }
    const generators = value["generators"];
    if (generators !== undefined) {
      record.generators = parseUiEventGenerators(generators, event);
    }
    events[key] = record;
  }
  return events;
}

// ---------------------------------------------------------------------------
// 待处理界面事件
// ---------------------------------------------------------------------------

export const PendingUiEventSchema = z
  .object({
    id: z.string().refine((value) => value.trim().length > 0, { message: "id 必须是非空字符串" }),
    event: z.string().refine((value) => value.trim().length > 0, { message: "event 必须是非空字符串" }),
    targetCid: z
      .string()
      .refine((value) => value.trim().length > 0, { message: "targetCid 必须是非空字符串" })
      .optional(),
    payload: z.record(z.string(), z.unknown()),
    triggerId: z.string(),
    bindingKey: z.string().optional(),
    mode: z.enum(UI_EVENT_MODES).optional(),
    scope: z.enum(UI_EVENT_SCOPES).optional(),
    locationName: z
      .string()
      .refine((value) => value.trim().length > 0, { message: "locationName 必须是非空字符串" })
      .optional(),
    generateCalls: z.record(z.string().min(1), z.number().int().nonnegative()).optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    const mode = item.mode ?? "on_turn";
    const scope = item.scope ?? "actor";
    if ((mode !== "persistent" || scope === "actor") && item.targetCid === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetCid"],
        message: `mode="${mode}" 且 scope="${scope}" 时 targetCid 必填`,
      });
    }
  });
export type PendingUiEvent = z.infer<typeof PendingUiEventSchema>;

/** 校验待处理界面事件数组：每项严格过 PendingUiEventSchema，且 id 全局唯一。 */
export function parsePendingUiEvents(raw: unknown): PendingUiEvent[] {
  if (!Array.isArray(raw)) {
    throw new Error("pending_ui_events 必须是数组");
  }
  const seen = new Set<string>();
  const result: PendingUiEvent[] = [];
  raw.forEach((item, index) => {
    const parsed = PendingUiEventSchema.safeParse(item);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(根)"} ${issue.message}`)
        .join("；");
      throw new Error(`pending_ui_events[${index}] 非法：${detail}`);
    }
    const pending = parsed.data;
    if (seen.has(pending.id)) {
      throw new Error(`pending_ui_events[${index}] 的 id 重复: ${JSON.stringify(pending.id)}`);
    }
    seen.add(pending.id);
    result.push(pending);
  });
  return result;
}

/** 生成待处理界面事件的稳定唯一键（无 targetCid 时前缀为 "*"；无 bindingKey 时末段为空串）。 */
export function makePendingUiEventId(
  targetCid: string | undefined,
  event: string,
  triggerId: string,
  bindingKey?: string,
): string {
  return `${targetCid ?? "*"}::${event}::${triggerId}::${bindingKey ?? ""}`;
}

// ---------------------------------------------------------------------------
// 允许路径匹配
// ---------------------------------------------------------------------------

/**
 * 判定路径是否命中 allowedPaths 白名单：
 * - rawPath 的 "player." 前缀归一为 "self."；"self." / "world." 保持不变，其他前缀返回 false；
 * - 规则末段为 "*"：匹配该模式节点及其任意后代（如 world.tasks.* 匹配 world.tasks.q1 与
 *   world.tasks.q1.status）；
 * - 规则末段非 "*"：匹配该模式节点本身及其子字段（如 self.items 匹配 self.items 与
 *   self.items.0.count；world.tasks.*.status 只匹配 status 节点及其子字段）。
 */
export function matchesUiEventAllowedPath(rawPath: string, allowedPaths: readonly string[]): boolean {
  if (typeof rawPath !== "string") return false;
  let normalized: string;
  if (rawPath.startsWith("player.")) {
    normalized = `self.${rawPath.slice("player.".length)}`;
  } else if (rawPath.startsWith("self.") || rawPath.startsWith("world.")) {
    normalized = rawPath;
  } else {
    return false;
  }
  const targetSegments = normalized.split(".");
  for (const pattern of allowedPaths) {
    if (typeof pattern !== "string") continue;
    const patternSegments = pattern.split(".");
    if (patternSegments.length === 0) continue;
    if (targetSegments.length < patternSegments.length) continue;
    const last = patternSegments[patternSegments.length - 1];
    const compareCount = last === "*" ? patternSegments.length - 1 : patternSegments.length;
    let matched = true;
    for (let index = 0; index < compareCount; index += 1) {
      const patternSegment = patternSegments[index]!;
      const targetSegment = targetSegments[index]!;
      if (patternSegment !== "*" && patternSegment !== targetSegment) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}
