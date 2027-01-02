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
}

const NPC_CONFIG_KEYS = ["prompt", "contextPaths", "allowedPaths", "returnSyntax"] as const;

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
  return config;
}

// ---------------------------------------------------------------------------
// 界面事件注册表契约
// ---------------------------------------------------------------------------

export interface UiEventRegistryEntry {
  event: string;
  entry: string;
  title?: string;
  npc?: UiEventNpcConfig;
}

export type UiEventsRegistry = Record<string, UiEventRegistryEntry>;

export const EMPTY_UI_EVENTS_REGISTRY: UiEventsRegistry = Object.freeze({});

const UI_EVENT_REGISTRY_ENTRY_KEYS = ["event", "entry", "title", "npc"] as const;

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
    const npc = value["npc"];
    if (npc !== undefined) {
      record.npc = parseUiEventNpcConfig(npc, event);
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
      .refine((value) => value.trim().length > 0, { message: "targetCid 必须是非空字符串" }),
    payload: z.record(z.string(), z.unknown()),
    triggerId: z.string(),
    bindingKey: z.string().optional(),
  })
  .strict();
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

/** 生成待处理界面事件的稳定唯一键（无 bindingKey 时末段为空串）。 */
export function makePendingUiEventId(
  targetCid: string,
  event: string,
  triggerId: string,
  bindingKey?: string,
): string {
  return `${targetCid}::${event}::${triggerId}::${bindingKey ?? ""}`;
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
