/**
 * web/views/status-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 status-model.js）。
 */

export type StatusModeId = "realistic" | "omniscient";

export const STATUS_MODE: { readonly REALISTIC: "realistic"; readonly OMNISCIENT: "omniscient" };

/** 状态投影（服务端下行 status 字段）。 */
export interface StatusProjectionView {
  playerCid: string | null;
  denied: string[];
}

export interface StatusNodeBase {
  key: string;
  /** 绝对路径（`键[下标]`；与 denied 路径同语法） */
  path: string;
  label: string;
}

/** 末端节点（外壳解包后的值）；denied = 拟真模式下不可见。 */
export interface StatusTerminalNode extends StatusNodeBase {
  kind: "terminal";
  value: unknown;
  display: string;
  denied: boolean;
}

/** 对象容器节点。 */
export interface StatusContainerNode extends StatusNodeBase {
  kind: "container";
  children: StatusNode[];
}

/** 数组节点：children = 逐下标元素。 */
export interface StatusArrayNode extends StatusNodeBase {
  kind: "array";
  children: StatusNode[];
}

/** 数组元素（元素本身是对象/嵌套数组时的包装层）。 */
export interface StatusArrayElementNode extends StatusNodeBase {
  kind: "arrayElement";
  children: StatusNode[];
}

export type StatusNode =
  | StatusTerminalNode
  | StatusContainerNode
  | StatusArrayNode
  | StatusArrayElementNode;

export interface StatusView {
  playerCid: string | null;
  realisticAvailable: boolean;
  effectiveMode: StatusModeId;
  roots: StatusNode[];
}

export interface StatusViewInput {
  world?: unknown;
  characters?: Record<string, unknown>;
  status?: StatusProjectionView | null;
  mode?: string;
}

export function isTerminalShell(value: unknown): boolean;

/** 时间单位表（分钟）：y 年 / m 月 / d 日 / h 时 / min 分。 */
export interface TimeUnits {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
}

/** 地球参考时间单位（分钟）：y 360 日 / m 30 日 / d 24 时 / h 60 分 / min 1 分。 */
export const EARTH_TIME_UNITS: Readonly<TimeUnits>;

/** 绝对分钟 → 结构化世界时间；timeUnits 可覆盖年/月长度（缺项回落地球参考）。 */
export function formatWorldTime(
  totalMinutes: number,
  timeUnits?: Partial<TimeUnits> | null,
): { y: number; m: number; d: number; h: number; min: number };

/** 绝对分钟 → 「第 D 天 HH:MM」（1 基天数；无历法世界的兜底展示）。 */
export function formatClockMinutes(totalMinutes: number): string;

export function formatTimer(
  timer: unknown,
  group: unknown,
  timeUnits?: Partial<TimeUnits> | null,
): string;

export function formatStatusValue(value: unknown): string;

export function buildStatusView(input: StatusViewInput): StatusView;

/** statusbar.json 的单个部件（服务端已严格校验；前端只做防御性读取）。 */
export interface StatusPartTemplate {
  part: "menu" | "card" | "progress" | "text";
  bind?: string;
  label?: string;
  condition?: string;
  repeat?: string;
  text?: string;
  min?: number;
  max?: number;
}

/** GET /api/statusbar 的 data 形状（mode 不参与渲染）。 */
export interface StatusTemplate {
  zones?: {
    side?: StatusPartTemplate[];
    bottom?: StatusPartTemplate[];
  } | null;
}

export type StatusTemplateZone = "side" | "bottom";

/** 单个部件的渲染视图（前端内部约定；status-parts 消费）。 */
export interface StatusPartView {
  kind: "part";
  part: StatusPartTemplate["part"];
  label: string;
  /** 绝对路径；text 字面量 = null */
  path: string | null;
  denied: boolean;
  missing?: boolean;
  /** menu：以 bind 为根的子树节点 */
  node?: StatusNode;
  /** card / text：显示文本 */
  display?: string;
  /** text 部件文本 */
  text?: string;
  /** progress：数值与范围（缺省 0/100） */
  value?: number;
  min?: number;
  max?: number;
}

export interface StatusTemplateZones {
  side: StatusPartView[];
  bottom: StatusPartView[];
}

/**
 * 绝对/相对路径 → 原始节点（含 `{value, tags}` 外壳）；路径不存在返回 undefined。
 * 数组段支持点号数字与 `[下标]` 两种写法。
 */
export function resolveStatusNode(
  state: { world?: unknown; characters?: Record<string, unknown> },
  path: string,
): unknown;

/** statusbar.json 模板 → 两个 zone 的部件视图（空/异常形状回退空数组）。 */
export function buildTemplateZones(input: {
  template?: StatusTemplate | null;
  world?: unknown;
  characters?: Record<string, unknown>;
  status?: StatusProjectionView | null;
  mode?: string;
}): StatusTemplateZones;

// ---------------------------------------------------------------------------
// 基线状态栏（无模板时的固定系统卡 + 作者变量可增殖块）
// ---------------------------------------------------------------------------

export const SYSTEM_WORLD_KEYS: ReadonlySet<string>;

/** 世界头已渲染或系统内部持有的跳过键（time / calendars / directives / incident），不进作者变量块。 */
export const WORLD_HEADER_SKIP_KEYS: ReadonlySet<string>;

export const SYSTEM_CHAR_KEYS: ReadonlySet<string>;

/** 头部身份卡已渲染的普通作者字段（性别 / 年龄 / 性格），不进作者变量块以免重复。 */
export const HEADER_RENDERED_CHAR_KEYS: ReadonlySet<string>;

/** 标签类底层衍生键（进详卡「系统与标签」区，不进主属性区）。 */
export const SYSTEM_META_AUTHOR_KEYS: ReadonlySet<string>;

/** 单个系统/作者末端的统一字段视图。 */
export interface BaselineFieldView {
  /** 绝对路径（`键[下标]`；与 denied 路径同语法） */
  path: string;
  /** 外壳解包后的原始值；键缺失或非标量时为 null */
  value: unknown;
  display: string;
  denied: boolean;
  /** 键存在且是标量末端 */
  present: boolean;
}

/** KPI 指标项：普通末端或复合数值归一后的单条属性。 */
export interface KpiItem {
  key: string;
  label: string;
  display: string;
  /** 复合数值的上限/基础值简注；无 = null */
  subtext: string | null;
  /** 实例是否已初始化（模板声明但实例缺失 = false，显示占位） */
  initialized: boolean;
  path: string;
  denied: boolean;
}

/** 兼容旧命名。 */
export type AuthorKpiItem = KpiItem;

export interface AuthorKpiBlock {
  kind: "kpi";
  id: string;
  title: string;
  items: KpiItem[];
}

export interface AuthorCardField {
  label: string;
  display: string;
  path: string;
  denied: boolean;
  value: unknown;
}

export interface AuthorCardItem {
  title: string;
  badges: string[];
  fields: AuthorCardField[];
  path: string;
  denied: boolean;
  subtitle?: string;
  description?: string;
  /** 简介来源路径与 denied（用于点击揭示） */
  descriptionPath?: string;
  descriptionDenied?: boolean;
}

export interface AuthorCardsBlock {
  kind: "cards";
  id: string;
  title: string;
  count: number;
  items: AuthorCardItem[];
}

export interface AuthorGroupBlock {
  kind: "group";
  id: string;
  title: string;
  /** 通用树节点（无结构子块时） */
  node?: StatusNode;
  /** 结构化子块（容器按模板声明拆分的 KPI / 卡片 / 分组） */
  children?: AuthorBlock[];
}

export type AuthorBlock = AuthorKpiBlock | AuthorCardsBlock | AuthorGroupBlock;

/** 资源条：current/max 复合数值且命中可消耗资源语义。 */
export interface ResourceBarView {
  key: string;
  label: string;
  tone: "hp" | "mp" | "sp" | "default";
  current: number | null;
  max: number | null;
  origin: number | null;
  /** 0–100；未初始化 = 0 */
  percent: number;
  /** 生命条且已初始化且低于 30% */
  low: boolean;
  initialized: boolean;
  /** "100 / 100" 或 "— / —" */
  display: string;
  /** current 的绝对路径（denied 揭示基准） */
  path: string;
  denied: boolean;
}

export interface BaselineLevelView {
  current: BaselineFieldView;
  upgraded: BaselineFieldView;
  /** 未兑现等级数（current − upgraded，非负） */
  pendingLevels: number | null;
  bonus: BaselineFieldView;
}

export interface BaselineLocationView {
  name: BaselineFieldView;
  level: BaselineFieldView;
}

export interface BaselineScheduleView {
  timer: BaselineFieldView;
  group: BaselineFieldView;
  acted: BaselineFieldView;
  actionUsed: BaselineFieldView;
}

export interface BaselineChannelView {
  id: unknown;
  role: string;
  methods: string[];
  path: string;
  denied: boolean;
}

export interface BaselineRelationView {
  cid: string;
  name: string;
  impression: string;
  path: string;
  denied: boolean;
}

export interface BaselineMemoryView {
  text: string;
  path: string;
  denied: boolean;
}

export interface BaselineToolView {
  name: string;
  methods: string[];
  list: string[];
  path: string;
  denied: boolean;
}

export interface StatusBadgeView {
  id: string;
  name: string;
  describe: string;
  stacks: number;
  durationText: string;
  blocked: boolean;
}

export interface ExtractCharacterStatusesOptions {
  clock?: number | null;
  world?: unknown;
  deniedPaths?: ReadonlySet<string> | readonly string[] | null;
  basePath?: string;
}

/** 提取角色激活且可见的持续状态徽章列表（严格尊重拟真 denied 遮蔽）。 */
export function extractCharacterStatuses(
  charNode: unknown,
  options?: ExtractCharacterStatusesOptions,
): StatusBadgeView[];

export interface BaselineSystemDetail {
  key: string;
  label: string;
  display: string;
  path: string;
  denied: boolean;
}

export interface BaselineCharacterView {
  cid: string;
  isPlayer: boolean;
  alive: boolean;
  unitTier: "primary" | "secondary";
  unitCount: number | null;
  swarmMultiplier: number | null;
  title: string;
  avatarChar: string;
  avatarFilename: string | null;
  gender: BaselineFieldView;
  age: BaselineFieldView;
  personality: BaselineFieldView;
  /** 在场位：display = 在场 / 后台 */
  appearance: BaselineFieldView;
  /** 经验（作者变量；存在时角色档案头展示） */
  exp: BaselineFieldView;
  level: BaselineLevelView;
  location: BaselineLocationView;
  schedule: BaselineScheduleView;
  /** 不在频道时为 null */
  channel: BaselineChannelView | null;
  relations: BaselineRelationView[];
  memories: BaselineMemoryView[];
  tools: BaselineToolView[];
  statuses: StatusBadgeView[];
  /** 基础资源条（HP → MP → SP → 其余，未初始化给占位） */
  resources: ResourceBarView[];
  /** 无资源条时的简卡兜底摘要（前 3 个已初始化作者 KPI） */
  quickStats: KpiItem[];
  systemDetails: BaselineSystemDetail[];
  customBlocks: AuthorBlock[];
}

/** 单套历法的分量明细（world.calendars[i].T[] 的逐项呈现）。 */
export interface BaselineCalendarFieldView {
  name: string;
  value: string;
  /** 绝对路径（`键[下标]` 语法，与 denied 路径同口径） */
  path: string;
  denied: boolean;
}

/** 作者声明的单套历法（world.calendars[i]）。 */
export interface BaselineCalendarView {
  index: number;
  /** 历法名（缺省「历法 #i」） */
  name: string;
  namePath: string;
  /** 优先 format 文本；否则由 T[] 分量拼装（如「1年2月3日」） */
  text: string;
  period: string | null;
  fields: BaselineCalendarFieldView[];
  /** 代表路径（denied 揭示基准；优先 denied 路径，否则 format/name） */
  path: string;
  /** 该套历法整体对读者不可见（name 被 denied，或 format/全部 T 字段被 denied） */
  denied: boolean;
}

export interface BaselineClockView {
  /** world.time.clock 的绝对分钟（缺失 = null） */
  clockMinutes: number | null;
  clockPath: "world.time.clock";
  /** world.time.clock 或 world.time 在 denied 中 */
  clockDenied: boolean;
  /** 作者声明的历法（world.calendars[]）；无声明 = 空数组 */
  calendars: BaselineCalendarView[];
  text: string;
  period: string | null;
  /** 时段表（世界详情弹窗展示） */
  periods: Array<{ key: string; from: number; to: number }>;
  path: string;
  denied: boolean;
}

export interface BaselineWorldView {
  clock: BaselineClockView;
  customBlocks: AuthorBlock[];
}

export interface BaselineStatusView {
  empty: boolean;
  effectiveMode: StatusModeId;
  realisticAvailable: boolean;
  world: BaselineWorldView;
  characters: BaselineCharacterView[];
}

export interface BaselineStatusInput {
  runId?: string | null;
  world?: unknown;
  characters?: Record<string, unknown>;
  status?: StatusProjectionView | null;
  /** 变量模板原始声明树（与第三参数等价，第三参数优先） */
  varsTemplate?: unknown;
}

/** 基线状态栏视图（模板驱动 + 无模板数据形态回退）。 */
export function buildBaselineStatusView(
  input: BaselineStatusInput,
  mode?: string,
  varsTemplate?: unknown,
): BaselineStatusView;
