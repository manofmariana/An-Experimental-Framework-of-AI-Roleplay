/**
 * 角色系统声明分支与框架字段语义（纯逻辑；对 template/tree 仅 type-import，保持零运行时
 * 出边——template.ts 解析期并入本模块常量，反向运行时会成环）。
 *
 * 角色顶层字段（cid/name/reaction/level/location/initiative/relations/
 * long_term_memory/tools + 调度字段 acted/action_used/group/channel/channel_role/
 * channel_methods/timer/isPlayer/appearance）与世界作者变量同住一棵实例树：
 * 本模块持有系统声明子树（代码常量，不进世界包模板文件），parseVarsTemplate 解析时并入
 * character 根（系统末端与作者同名 = 拒装；系统沿途容器/数组接受作者扩展字段）。
 * 资料字段 gender/age/personality 与 location.level 属作者可选扩展：需要它们的模板在
 * 作者声明里显式声明，系统分支不占用这些键。cid 与调度字段的声明节点带 system 元数据
 * （呈现层徽记；写权由 CHARACTER_FIELD_POLICY 判定）；relations/tools = 结构化数组
 * （元素 = 系统类型 relation {cid, name, impression} / tool {name, methods, list}，
 * 消费侧按元素的 cid 字段匹配、按 name 定位工具）。
 * location.coords = 有序多级坐标数组（根地图 → 当前地图；每项含地图 ID、坐标与该图
 * 区域名链），程序维护；location.name = 独立末端地点名（预设兴趣点名或叙事临时地点名）。
 * appearance = 在场位（组弹出前台/入组 = true、结算进后台/离组 = false），程序维护；
 * channel_role/channel_methods = 频道内的程序角色与可用方法（tools.methods 的 A/V 子集）。
 *
 * nullable 是声明上的单一出处：channel/channel_role/timer/initiative.value/initiative.group
 * 的声明带 nullable（值可为 null，null = 无值而不是末端缺失）；normalizeInstance 据此放行 null。
 *
 * characterEvalScope = 从动求值作用域：整棵角色实例树 + 只读 time 分支（time.{y,m,d,h,min}
 * 来自 world.time，不落盘、不可写）。从动公式与 TAG condition 共用这一份作用域，
 * 系统字段（level.current / bonus / location.name）与只读时间都可绑。
 *
 * validateFrameworkValue = 框架字段值语义校验（类型之外的不变量：非空文本、整数区间、
 * 非负数、先攻可空数）；容器路径只校验系统末端，作者扩展键原样放行。writeVars 对框架
 * 路径逐次调用，装配/续档/直编末尾用 validateFrameworkTree 对整树跑一次。
 */
import { isSafeImageAssetFilename } from "../shared/imageAsset.js";
import { projectReadonlyTime, VALUE_ROUTE_TYPE_DECL } from "./systemWorld.js";
import type { ArrayDecl, ContainerDecl, DeclNode, MapDecl, TerminalDecl, ValueType } from "./template.js";
import type { InstanceNode } from "./tree.js";

// ---------------------------------------------------------------------------
// 系统声明分支（编译形态常量）
// ---------------------------------------------------------------------------

function terminal(
  valueType: ValueType,
  options: { system?: boolean; nullable?: boolean; required?: boolean } = {},
): TerminalDecl {
  const decl: TerminalDecl = { kind: "terminal", valueType };
  if (options.system === true) decl.system = true;
  if (options.nullable === true) decl.nullable = true;
  if (options.required === true) decl.required = true;
  return decl;
}

function container(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

/** 工具方法（tools[].methods / channel_methods 的封闭枚举）。 */
export const TOOL_METHODS = ["A", "V"] as const;
export type ToolMethod = (typeof TOOL_METHODS)[number];

/** 频道内角色（program 字段 channel_role 的封闭枚举；null = 不在频道内）。 */
export const CHANNEL_ROLES = ["principal", "guest"] as const;
export type ChannelRole = (typeof CHANNEL_ROLES)[number];

/** 角色单位层级（primary = 主角色，secondary = 次级/集群单位）。 */
export const UNIT_TIERS = ["primary", "secondary"] as const;
export type UnitTier = (typeof UNIT_TIERS)[number];

/** 系统类型声明（数组元素结构，同时并入模板 types）。 */
export const SYSTEM_CHAR_TYPES: Readonly<Record<string, ContainerDecl>> = {
  relation: container({ cid: terminal("string"), name: terminal("string"), impression: terminal("string") }),
  /** 联系方式：name = 工具名，methods = A/V 子集，list = 可达 CID（可带 @）。 */
  tool: container({
    name: terminal("string", { required: true }),
    methods: terminal("string_list", { required: true }),
    list: terminal("string_list", { required: true }),
  }),
  /** 多级位置坐标项：当前地图 ID、坐标与该图所属区域名链（大 → 小）。 */
  location_coord: container({
    map_id: terminal("string"),
    x: terminal("number"),
    y: terminal("number"),
    regions: terminal("string_list"),
  }),
  /** 当轮工作集条目：按步骤 seq 升序拼装角色言行与系统通知。 */
  workingset_item: container({
    seq: terminal("number", { system: true, required: true }),
    dialogue: terminal("string", { system: true }),
    action: terminal("string", { system: true }),
    inner: terminal("string", { system: true }),
    leave: terminal("string", { system: true }),
    contact: terminal("string", { system: true }),
    gm_request: terminal("string", { system: true }),
    action_notice: terminal("string", { system: true }),
    /** 动作 notice 的幂等键（防重复写入工作集通知） */
    action_notice_keys: terminal("string_list", { system: true }),
    /** 界面事件摘要标记（由界面事件提交或放弃时写入） */
    ui_markers: terminal("string_list", { system: true }),
  }),
  /** 数值路由条目：源路径、模式、方向、目标路径、阈值与可选倍率/优先级/描述。 */
  value_route: VALUE_ROUTE_TYPE_DECL,
  /** 抽象持续效果条目（参数化模板、计时器、TAG/能力压制、内容侧隐身、动态数值路由、封锁与豁免）。 */
  status_effect: container({
    id: terminal("string", { required: true }),
    name: terminal("string", { required: true }),
    describe: terminal("string"),
    source_cid: terminal("string", { nullable: true }),
    stacks: terminal("number"),
    enabled: terminal("boolean"),
    duration_mode: terminal("string"),
    expires_at: terminal("number", { nullable: true }),
    remaining_turns: terminal("number", { nullable: true }),
    tick_interval: terminal("number", { nullable: true }),
    next_tick_at: terminal("number", { nullable: true }),
    tick_mode: terminal("string"),
    wake_scheduler: terminal("boolean"),
    turns_until_tick: terminal("number", { nullable: true }),
    on_expire: terminal("string"),
    block_action: terminal("boolean"),
    delay_timer: terminal("number", { nullable: true }),
    attachtags: terminal("tag_object_list"),
    removetags: terminal("tag_object_list"),
    attachabilities: terminal("ability_list"),
    removeabilities: terminal("ability_list"),
    host_extend_tags: {
      kind: "array",
      element: container({
        path: terminal("string", { required: true }),
        when: terminal("string_list", { required: true }),
        add: terminal("string_list", { required: true }),
      }),
    } satisfies ArrayDecl,
    immune_tags: terminal("tag_object_list"),
    modifiers: terminal("string_list"),
    periodic_effects: {
      kind: "array",
      element: container({
        path: terminal("string", { required: true }),
        op: terminal("string", { required: true }),
        expr: terminal("string", { required: true }),
      }),
    } satisfies ArrayDecl,
    routes: {
      kind: "array",
      element: VALUE_ROUTE_TYPE_DECL,
      typeName: "value_route",
    } satisfies ArrayDecl,
    apply_save: container({
      formula: terminal("string", { required: true }),
      dc: terminal("number", { required: true }),
      on_pass: terminal("string"),
    }),
    periodic_save: container({
      formula: terminal("string", { required: true }),
      dc: terminal("number", { required: true }),
      interval_mode: terminal("string"),
    }),
  }),
};

export type PendingInvitationKind = "contact" | "wake";
export type PendingInvitationMode = "private" | "public";

export interface CharacterPendingInvitation {
  readonly kind: PendingInvitationKind;
  readonly contact_seq: number;
  readonly inviter: string;
  readonly tool: string;
  readonly mode: PendingInvitationMode | null;
  readonly public_cids: readonly string[];
  readonly pre_wake_timer: number | null;
  readonly armed: boolean;
}

export interface EmptyPendingInvitation {
  readonly kind: null;
  readonly contact_seq: null;
  readonly inviter: null;
  readonly tool: null;
  readonly mode: null;
  readonly public_cids: readonly string[];
  readonly pre_wake_timer: null;
  readonly armed: boolean;
}

/** 待答邀请空态常量（pending_invitation 恒存在，kind 为 null 表示当前无待答邀请）。 */
export const EMPTY_PENDING_INVITATION: EmptyPendingInvitation = {
  kind: null,
  contact_seq: null,
  inviter: null,
  tool: null,
  mode: null,
  public_cids: [],
  pre_wake_timer: null,
  armed: false,
};

/** character 根系统声明子树（键序 = 呈现序；cid 与调度字段带 system 元数据）。 */
export const SYSTEM_CHAR_CHILDREN: Readonly<Record<string, DeclNode>> = {
  cid: terminal("string", { system: true }),
  name: terminal("string"),
  avatar: terminal("string", { system: true, nullable: true }),
  reaction: terminal("number"),
  level: container({ current: terminal("number"), upgraded: terminal("number") }),
  bonus: terminal("number"),
  /** 地点：系统声明 name 与可选坐标数组 coords；level 等语义由作者在模板里作可选扩展声明。 */
  location: container({
    name: terminal("string"),
    coords: {
      kind: "array",
      element: SYSTEM_CHAR_TYPES["location_coord"]!,
      typeName: "location_coord",
    } satisfies ArrayDecl,
  }),
  initiative: container({
    value: terminal("number", { nullable: true }),
    group: terminal("number", { nullable: true }),
  }),
  relations: {
    kind: "array",
    element: SYSTEM_CHAR_TYPES["relation"]!,
    typeName: "relation",
  } satisfies ArrayDecl,
  long_term_memory: terminal("string_list"),
  tools: {
    kind: "array",
    element: SYSTEM_CHAR_TYPES["tool"]!,
    typeName: "tool",
  } satisfies ArrayDecl,
  acted: terminal("boolean", { system: true }),
  /** 本回合已使用过自定义动作（每轮一次；与 acted 同点复位） */
  action_used: terminal("boolean", { system: true }),
  group: terminal("number", { system: true }),
  channel: terminal("number", { system: true, nullable: true }),
  /** 频道内角色（principal 持 channel/AV；guest 随 principal；null = 不在频道内） */
  channel_role: terminal("string", { system: true, nullable: true }),
  /** 频道当前可用方法（tools.methods 的全体交集；空 = 无挂载） */
  channel_methods: terminal("string_list", { system: true }),
  timer: terminal("number", { system: true, nullable: true }),
  isPlayer: terminal("boolean", { system: true }),
  alive: terminal("boolean", { system: true }),
  travel: terminal("string", { system: true, nullable: true }),
  unit_tier: terminal("string", { system: true }),
  unit_count: terminal("number", { system: true }),
  swarm_multiplier: terminal("number", { system: true }),
  appearance: terminal("boolean", { system: true }),
  workingset: {
    kind: "array",
    element: SYSTEM_CHAR_TYPES["workingset_item"]!,
    typeName: "workingset_item",
  } satisfies ArrayDecl,
  pending_invitation: container({
    kind: terminal("string", { system: true, nullable: true }),
    contact_seq: terminal("number", { system: true, nullable: true }),
    inviter: terminal("string", { system: true, nullable: true }),
    tool: terminal("string", { system: true, nullable: true }),
    mode: terminal("string", { system: true, nullable: true }),
    public_cids: terminal("string_list", { system: true }),
    pre_wake_timer: terminal("number", { system: true, nullable: true }),
    armed: terminal("boolean", { system: true }),
  }),
  statuses: {
    kind: "array",
    element: SYSTEM_CHAR_TYPES["status_effect"]!,
    typeName: "status_effect",
  } satisfies ArrayDecl,
  routes: {
    kind: "map",
    element: VALUE_ROUTE_TYPE_DECL,
    typeName: "value_route",
  } satisfies MapDecl,
};

/** 系统声明键集（character 根顶层系统键全集；并入/筛选与 UI 保留名判定用）。 */
export const SYSTEM_CHAR_DECL_KEYS: ReadonlySet<string> = new Set(Object.keys(SYSTEM_CHAR_CHILDREN));

/** 根内相对路径 → 声明树段序列（数组层 `[n]` 与裸数字段都不参与下钻）。 */
function declPathSegments(relPath: string): string[] {
  return relPath
    .split(".")
    .map((segment) => segment.replace(/\[\d+\]$/, ""))
    .filter((segment) => segment !== "" && !/^\d+$/.test(segment));
}

/**
 * 系统末端路径判定：从根子键起按段下钻（数组/映射层先落入元素结构），终点为末端
 * 即系统末端。作者扩展字段（挂在系统沿途容器/数组元素下的新增键）返回 false ——
 * 它们按作者声明派生策略处理。
 */
export function isSystemTerminalPath(
  rootDeclChildren: Readonly<Record<string, DeclNode>>,
  relPath: string,
): boolean {
  const segments = declPathSegments(relPath);
  const head = segments[0];
  if (head === undefined) return false;
  const descend = (node: DeclNode, segment: string): DeclNode | undefined => {
    if (node.kind === "terminal") return undefined;
    if (node.kind === "array" || node.kind === "map") return descend(node.element, segment);
    return node.children[segment];
  };
  let node: DeclNode | undefined = rootDeclChildren[head];
  for (const segment of segments.slice(1)) {
    if (node === undefined) return false;
    node = descend(node, segment);
  }
  return node?.kind === "terminal";
}

// ---------------------------------------------------------------------------
// 修改权 / 存在性策略表（框架字段）
// ---------------------------------------------------------------------------

/** 存在性：可缺 / 必须有（缺失 = 装配/续档/直编拒绝并报路径）。 */
export type FieldPresence = "optional" | "required";

/** 修改权：自由（generic/program/admin 均可写）/ 仅程序（只有 program 通道可写）。 */
export type FieldWrite = "free" | "program";

/** 单条字段策略（框架字段表与作者声明派生策略共用；nullable 由声明树持有）。 */
export interface FieldPolicy {
  presence: FieldPresence;
  write: FieldWrite;
}

/**
 * 角色框架字段策略表（路径 = 角色根内相对点分路径，数组下标不参与查表）。
 * 容器/数组行只承载存在性（保障系统分支可达）；修改权按末端/元素判定。
 * gender/age/personality/location.level 是作者可选扩展，不占本表行。
 */
export const CHARACTER_FIELD_POLICY: Readonly<Record<string, FieldPolicy>> = {
  cid: { presence: "required", write: "program" },
  isPlayer: { presence: "required", write: "program" },
  alive: { presence: "required", write: "free" },
  name: { presence: "required", write: "free" },
  avatar: { presence: "optional", write: "free" },
  reaction: { presence: "required", write: "free" },
  level: { presence: "required", write: "free" },
  "level.current": { presence: "required", write: "free" },
  "level.upgraded": { presence: "required", write: "free" },
  bonus: { presence: "required", write: "free" },
  location: { presence: "required", write: "free" },
  "location.name": { presence: "required", write: "free" },
  "location.coords": { presence: "optional", write: "program" },
  initiative: { presence: "required", write: "free" },
  "initiative.value": { presence: "required", write: "free" },
  "initiative.group": { presence: "required", write: "free" },
  relations: { presence: "required", write: "free" },
  long_term_memory: { presence: "required", write: "free" },
  tools: { presence: "required", write: "free" },
  acted: { presence: "required", write: "program" },
  action_used: { presence: "required", write: "program" },
  group: { presence: "required", write: "program" },
  channel: { presence: "required", write: "program" },
  channel_role: { presence: "required", write: "program" },
  channel_methods: { presence: "required", write: "program" },
  timer: { presence: "required", write: "program" },
  appearance: { presence: "required", write: "program" },
  workingset: { presence: "required", write: "program" },
  "workingset.seq": { presence: "required", write: "program" },
  "workingset.dialogue": { presence: "optional", write: "program" },
  "workingset.action": { presence: "optional", write: "program" },
  "workingset.inner": { presence: "optional", write: "program" },
  "workingset.leave": { presence: "optional", write: "program" },
  "workingset.contact": { presence: "optional", write: "program" },
  "workingset.gm_request": { presence: "optional", write: "program" },
  "workingset.action_notice": { presence: "optional", write: "program" },
  "workingset.action_notice_keys": { presence: "optional", write: "program" },
  "workingset.ui_markers": { presence: "optional", write: "program" },
  pending_invitation: { presence: "required", write: "program" },
  "pending_invitation.kind": { presence: "required", write: "program" },
  "pending_invitation.contact_seq": { presence: "required", write: "program" },
  "pending_invitation.inviter": { presence: "required", write: "program" },
  "pending_invitation.tool": { presence: "required", write: "program" },
  "pending_invitation.mode": { presence: "required", write: "program" },
  "pending_invitation.public_cids": { presence: "required", write: "program" },
  "pending_invitation.pre_wake_timer": { presence: "required", write: "program" },
  "pending_invitation.armed": { presence: "required", write: "program" },
  statuses: { presence: "required", write: "free" },
  routes: { presence: "required", write: "free" },
  travel: { presence: "optional", write: "program" },
  unit_tier: { presence: "optional", write: "program" },
  unit_count: { presence: "optional", write: "free" },
  swarm_multiplier: { presence: "optional", write: "program" },
};

/** 次级单位必需的核心系统字段（缺失 = 拒绝；重型主角色字段在次级单位中降级为可选）。 */
export const SECONDARY_SYSTEM_CHAR_KEYS: ReadonlySet<string> = new Set([
  "cid",
  "isPlayer",
  "alive",
  "name",
  "reaction",
  "location",
  "location.name",
  "initiative",
  "initiative.value",
  "initiative.group",
  "acted",
  "action_used",
  "group",
  "timer",
  "appearance",
  "workingset",
  "workingset.seq",
  "statuses",
  "routes",
]);

/**
 * 角色根内相对路径 → 策略查表键：去掉数组下标段（`relations.0.name` / `relations[0].name`
 * 都归一为 `relations.name`；下标不参与策略判定）。非框架路径返回归一形态本身。
 */
export function characterPolicyPath(relPath: string): string {
  return relPath
    .split(".")
    .map((segment) => segment.replace(/\[\d+\]$/, ""))
    .filter((segment) => segment !== "" && !/^\d+$/.test(segment))
    .join(".");
}

/** 查角色框架字段策略（不可查 = 作者变量或数组元素字段，按声明派生策略处理）。 */
export function characterFieldPolicy(relPath: string): FieldPolicy | undefined {
  return CHARACTER_FIELD_POLICY[characterPolicyPath(relPath)];
}

/** 作者声明派生策略：默认可缺 + 自由；required / formula 由声明自带。 */
export function declaredFieldPolicy(decl: DeclNode): FieldPolicy {
  const derived = decl.kind === "terminal" && decl.formula !== undefined;
  return {
    presence: decl.required === true ? "required" : "optional",
    write: derived ? "program" : "free",
  };
}

// ---------------------------------------------------------------------------
// 框架字段值语义
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function fail(rel: string, message: string): never {
  throw new Error(`框架字段值非法（${rel}）：${message}`);
}

function assertFiniteNumber(rel: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(rel, "必须是有限数值");
}

function assertNumberOrNull(rel: string, value: unknown): void {
  if (value !== null && (typeof value !== "number" || !Number.isFinite(value))) {
    fail(rel, "必须是数值或 null");
  }
}

/** CID 形态（允许存储层 @ 前缀；运行时由调用方归一化）。 */
const CID_REF_SHAPE = /^@?C\d+$/;

/** methods 值表：只允许 A/V、可要求非空、不得重复。 */
function assertMethodList(rel: string, value: unknown, allowEmpty: boolean): void {
  if (!Array.isArray(value)) fail(rel, `必须是 ${TOOL_METHODS.join("/")} 子集数组`);
  if (!allowEmpty && value.length === 0) fail(rel, "不能为空");
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !(TOOL_METHODS as readonly string[]).includes(item)) {
      fail(rel, `只允许 ${TOOL_METHODS.join("/")}（实为 ${JSON.stringify(item)}）`);
    }
    if (seen.has(item)) fail(rel, `不得重复（${item}）`);
    seen.add(item);
  }
}

/** list 值表：CID 字符串（可带 @）。 */
function assertCidList(rel: string, value: unknown): void {
  if (!Array.isArray(value)) fail(rel, "必须是 CID 字符串数组");
  for (const item of value) {
    if (typeof item !== "string" || !CID_REF_SHAPE.test(item)) {
      fail(rel, `元素必须是 CID 字符串（实为 ${JSON.stringify(item)}）`);
    }
  }
}

/** tools 数组：元素 = {name, methods, list}；名称非空且全数组唯一。 */
function assertTools(rel: string, value: unknown): void {
  if (!Array.isArray(value)) fail(rel, "必须是 {name, methods, list} 数组");
  const names = new Set<string>();
  value.forEach((entry, index) => {
    const at = `${rel}[${index}]`;
    if (!isPlainObject(entry)) fail(at, "必须是 {name, methods, list} 对象");
    const name = entry["name"];
    if (typeof name !== "string" || name.length === 0) fail(`${at}.name`, "必须是非空字符串");
    if (names.has(name)) fail(`${at}.name`, `工具名重复（${name}）`);
    names.add(name);
    assertMethodList(`${at}.methods`, entry["methods"], false);
    assertCidList(`${at}.list`, entry["list"]);
  });
}

/**
 * 框架字段值语义校验（值 = 该路径的类型化值；容器路径接受其对象形态）。
 * 声明树只管类型与 nullable；本函数补「类型之外」的机制不变量（ADR 附录 B 口径）。
 * rel 按策略表口径归一（数组下标不参与）；非框架路径 = 空操作。
 */
export function validateFrameworkValue(rel: string, value: unknown): void {
  const key = characterPolicyPath(rel);
  switch (key) {
    case "cid":
    case "name":
      if (typeof value !== "string" || value.length === 0) fail(key, "必须是非空字符串");
      return;
    case "avatar":
      if (value !== null && (typeof value !== "string" || !isSafeImageAssetFilename(value))) {
        fail(key, "必须是合法图片文件名或 null（禁止路径分隔符与 ..，仅支持 .png/.jpg/.jpeg/.webp）");
      }
      return;
    case "alive":
      if (typeof value !== "boolean") fail(key, "必须是布尔值");
      return;
    case "unit_tier":
      if (typeof value !== "string" || !(UNIT_TIERS as readonly string[]).includes(value)) {
        fail(key, `必须是 ${UNIT_TIERS.join("/")}`);
      }
      return;
    case "unit_count":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        fail(key, "必须是非负整数");
      }
      return;
    case "swarm_multiplier":
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        fail(key, "必须是非负有限数值");
      }
      return;
    case "timer":
      if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 0)) {
        fail(key, "必须是非负整数或 null");
      }
      return;
    case "channel":
      if (value !== null && (typeof value !== "number" || !Number.isInteger(value))) {
        fail(key, "必须是整数或 null");
      }
      return;
    case "channel_role":
      if (value !== null && (typeof value !== "string" || !(CHANNEL_ROLES as readonly string[]).includes(value))) {
        fail(key, `必须是 ${CHANNEL_ROLES.join("/")} 或 null`);
      }
      return;
    case "channel_methods":
      assertMethodList(key, value, true);
      return;
    case "tools":
      assertTools(key, value);
      return;
    case "initiative.value":
    case "initiative.group":
      assertNumberOrNull(key, value);
      return;
    case "location.name":
      if (typeof value !== "string" || value.length === 0) fail(key, "必须是非空字符串");
      return;
    case "location.coords": {
      if (!Array.isArray(value)) fail(key, "必须是多级坐标数组");
      value.forEach((entry, index) => {
        const at = `${key}[${index}]`;
        if (!isPlainObject(entry)) fail(at, "必须是含 map_id/x/y/regions 的对象");
        const mapId = entry["map_id"];
        if (typeof mapId !== "string" || mapId.trim() === "") fail(`${at}.map_id`, "必须是非空字符串");
        assertFiniteNumber(`${at}.x`, entry["x"]);
        assertFiniteNumber(`${at}.y`, entry["y"]);
        const regions = entry["regions"];
        if (!Array.isArray(regions) || regions.some((name) => typeof name !== "string")) {
          fail(`${at}.regions`, "必须是字符串数组");
        }
      });
      return;
    }
    case "reaction":
    case "bonus":
    case "level.current":
    case "level.upgraded":
      assertFiniteNumber(key, value);
      return;
    case "level":
      if (!isPlainObject(value)) fail(key, "必须是含 current/upgraded 的对象");
      if (value["current"] !== undefined) validateFrameworkValue("level.current", value["current"]);
      if (value["upgraded"] !== undefined) validateFrameworkValue("level.upgraded", value["upgraded"]);
      return;
    case "location":
      if (!isPlainObject(value)) fail(key, "必须是含 name 的对象");
      if (value["name"] !== undefined) validateFrameworkValue("location.name", value["name"]);
      if (value["coords"] !== undefined) validateFrameworkValue("location.coords", value["coords"]);
      return;
    case "initiative":
      if (!isPlainObject(value)) fail(key, "必须是含 value/group 的对象");
      if (value["value"] !== undefined) validateFrameworkValue("initiative.value", value["value"]);
      if (value["group"] !== undefined) validateFrameworkValue("initiative.group", value["group"]);
      return;
    default:
      return;
  }
}

const SHELL_KEYS = new Set(["value", "tags", "detags", "extend_tags", "formula"]);

/** 末端外壳判定：键集 ⊆ {value, tags, detags, extend_tags, formula} 且含 value（容器子键名可为 value，不能只凭该键判定）。 */
function isShellNode(node: Record<string, unknown>): boolean {
  return Object.hasOwn(node, "value") && Object.keys(node).every((key) => SHELL_KEYS.has(key));
}

/** 外壳 → 类型化值（框架路径只落在容器/末端；数组行不参与语义校验）。 */
function semanticValueOf(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(semanticValueOf);
  if (!isPlainObject(node)) return node;
  if (isShellNode(node)) return node["value"];
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) out[key] = semanticValueOf(child);
  return out;
}

/** 读取角色实例树的单位层级（缺省或非 "secondary" 均视为 "primary"）。 */
export function unitTierOfTree(tree: Readonly<Record<string, unknown>>): UnitTier {
  const raw = semanticValueOf(tree["unit_tier"]);
  return raw === "secondary" ? "secondary" : "primary";
}

/**
 * 整树框架字段语义校验（装配 / 续档 / 直编末尾各跑一次）：
 * - primary：缺失路径跳过（存在性由 validateRequiredNodes 负责），只校验存在的框架字段；
 * - secondary：校验次级核心系统字段必存在（workingset.seq 由元素级校验），重型主角色字段可选、存在时仍校验其值。
 */
export function validateFrameworkTree(
  tree: Readonly<Record<string, unknown>>,
  options?: { tier?: UnitTier },
): void {
  const tier = options?.tier ?? unitTierOfTree(tree);
  for (const rel of Object.keys(CHARACTER_FIELD_POLICY)) {
    let node: unknown = tree;
    for (const segment of rel.split(".")) {
      if (!isPlainObject(node)) {
        node = undefined;
        break;
      }
      node = node[segment];
    }
    if (node === undefined) {
      if (tier === "secondary" && SECONDARY_SYSTEM_CHAR_KEYS.has(rel) && rel !== "workingset.seq") {
        fail(rel, "次级单位缺少核心框架字段");
      }
      continue;
    }
    validateFrameworkValue(rel, semanticValueOf(node));
  }
}

// ---------------------------------------------------------------------------
// 从动求值作用域
// ---------------------------------------------------------------------------

/**
 * 角色根求值作用域 = 整棵角色实例树 + 只读 time 分支（值来自 world.time，不落盘、
 * 不可写）。从动公式与 TAG condition 共用本作用域：系统字段与作者变量同在一棵树，
 * `level.current` / `bonus` / `location.name` / `time.h` 都可作根内相对路径绑定。
 * world 省略 = 无 time 分支（time 绑定取不到值 → 该从动跳过重算）。
 */
export function characterEvalScope(
  tree: Readonly<Record<string, unknown>>,
  world?: Readonly<Record<string, unknown>> | undefined,
): InstanceNode {
  const time = projectReadonlyTime(world);
  return (time === undefined ? tree : { ...tree, time }) as InstanceNode;
}
