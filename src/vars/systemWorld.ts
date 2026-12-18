/**
 * world 根系统声明分支与时钟读取纯函数（镜像 systemChar 先例；对 template/tree 仅
 * type-import，保持零运行时出边——template.ts 解析期并入本模块常量，反向会成环）。
 *
 * world.time.clock = 世界时间的唯一末端（绝对分钟标量；调度器经 WorldStore.setClock
 * 专用通道推进，GM deltas 与直编拒写）。历法展示形态（年月日/时段等）不再由系统结构
 * 持有：作者在 world.time 下挂派生分叉（如 time.h、time.season）或在 world.calendars[]
 * 结构化数组里用实例级 formula 绑定 time.clock 自行换算；clock 带 system 元数据
 * （呈现层徽记）。
 *
 * 只读 time 投影：角色根求值作用域另带 time 分支（整棵 world.time 实例子树，含作者
 * 分叉；不落盘、不可写、不进实例与占位符路径空间）。声明分支由 template.ts 解析期以
 * 投影声明并入合并 character 根（公式 binds / TAG condition 的根内相对路径可解析），
 * 实例分支由 projectReadonlyTime 从 world.time 递归投影注入求值作用域。
 *
 * 时间口径：clock = 自原点起的绝对分钟数（非负安全整数）。
 */
import { MAX_TAG_LEVEL } from "../tags/evaluate.js";
import { SYSTEM_OMNISCIENT_TAG } from "../tags/registry.js";
import type { FieldPolicy } from "./systemChar.js";
import type { ContainerDecl, DeclNode, MapDecl, TerminalDecl, ValueType } from "./template.js";
import type { InstanceNode, TerminalInstance } from "./tree.js";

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

function sysTerminal(valueType: ValueType): TerminalDecl {
  return terminal(valueType, { system: true });
}

function container(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

/** 共享系统类型 value_route（world.routes / character.routes / statuses[].routes / 作者槽位共用）。 */
export const VALUE_ROUTE_TYPE_DECL: ContainerDecl = container({
  source: terminal("string", { required: true }),
  mode: terminal("string", { required: true }),
  direction: terminal("string", { required: true }),
  target: terminal("string", { required: true }),
  threshold: terminal("string", { required: true }),
  ratio: terminal("number", { nullable: true }),
  priority: terminal("number", { nullable: true }),
  describe: terminal("string"),
});

/** world 根系统声明子树（time / directives / incident / routes）。 */
export const SYSTEM_WORLD_CHILDREN: Readonly<Record<string, DeclNode>> = {
  time: container({
    clock: sysTerminal("number"),
  }),
  directives: container({
    god: sysTerminal("string"),
    writing: sysTerminal("string"),
  }),
  incident: container({
    text: sysTerminal("string"),
    target_cids: sysTerminal("string_list"),
  }),
  routes: {
    kind: "map",
    element: VALUE_ROUTE_TYPE_DECL,
    typeName: "value_route",
  } satisfies MapDecl,
};

/** 系统分支键集（同名冲突拒装与 UI 保留名判定用）。 */
export const SYSTEM_WORLD_KEYS: ReadonlySet<string> = new Set(Object.keys(SYSTEM_WORLD_CHILDREN));

// ---------------------------------------------------------------------------
// 修改权 / 存在性策略（world.time / directives / incident = 必须有 + 仅程序；routes = 必须有 + 自由）
// ---------------------------------------------------------------------------

/**
 * world 框架字段策略表：time / directives / incident 容器及其系统末端 = 必须有 + 仅程序；
 * routes 通用路由字典 = 必须有 + 自由可写。作者挂在其下的扩展分叉不在本表，按作者声明派生策略处理。
 */
export const WORLD_FIELD_POLICY: Readonly<Record<string, FieldPolicy>> = {
  time: { presence: "required", write: "program" },
  "time.clock": { presence: "required", write: "program" },
  directives: { presence: "required", write: "program" },
  "directives.god": { presence: "required", write: "program" },
  "directives.writing": { presence: "required", write: "program" },
  incident: { presence: "required", write: "program" },
  "incident.text": { presence: "required", write: "program" },
  "incident.target_cids": { presence: "required", write: "program" },
  routes: { presence: "required", write: "free" },
};

/**
 * 查 world 根字段策略：仅 `time` / `directives` / `incident` 容器及其系统末端
 * （数组下标段归一后）返回必须有 + 仅程序；作者挂在其下的任意分叉返回 undefined，
 * 交给作者声明的派生策略。
 */
export function worldFieldPolicy(relPath: string): FieldPolicy | undefined {
  const canonical = relPath
    .split(".")
    .map((segment) => segment.replace(/\[\d+\]$/, ""))
    .filter((segment) => segment !== "" && !/^\d+$/.test(segment))
    .join(".");
  return WORLD_FIELD_POLICY[canonical];
}

// ---------------------------------------------------------------------------
// 时钟（绝对分钟标量）实例与读取
// ---------------------------------------------------------------------------

/** 世界时钟起点（原点 = 绝对分钟 0）。 */
export const DEFAULT_WORLD_CLOCK = 0;

/** 新档 world.time 初始实例（clock 末端外壳，tags 空）。 */
export function defaultWorldTimeInstance(): Record<string, unknown> {
  return { clock: { value: DEFAULT_WORLD_CLOCK, tags: [] } };
}

/** world.directives 末端外壳默认 TAG（系统全知@最高级，仅系统与全知读者可见）。 */
export function worldDirectiveTags(): readonly { readonly name: string; readonly level: number }[] {
  return [{ name: SYSTEM_OMNISCIENT_TAG, level: MAX_TAG_LEVEL }];
}

/** 新档 world 根系统分支完整初始实例（time / directives / incident / routes）。 */
export function defaultWorldSystemInstance(): Record<string, unknown> {
  return {
    time: defaultWorldTimeInstance(),
    directives: {
      god: { value: "", tags: [{ name: SYSTEM_OMNISCIENT_TAG, level: MAX_TAG_LEVEL }] },
      writing: { value: "", tags: [{ name: SYSTEM_OMNISCIENT_TAG, level: MAX_TAG_LEVEL }] },
    },
    incident: {
      text: { value: "", tags: [] },
      target_cids: { value: [], tags: [] },
    },
    routes: {},
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 从 world 变量树读取绝对分钟时钟（world.time.clock 末端外壳的 value）。
 * time 分支 / clock 末端缺失或畸形（非数值、非安全整数、负数）= 抛错——clock 是
 * 必备系统末端，装配/续档/直编以本函数收口。
 */
export function readWorldClock(world: Readonly<Record<string, unknown>>): number {
  const time = world["time"];
  if (!isPlainObject(time)) {
    throw new Error("world.time 系统分支缺失（时钟是必备结构）");
  }
  const shell = time["clock"];
  const value = isPlainObject(shell) ? shell["value"] : undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `world.time.clock 缺失或必须是 0 到 Number.MAX_SAFE_INTEGER 之间的整数分钟（实为 ${JSON.stringify(value ?? null)}）`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// 只读 time 投影（求值作用域注入用）
// ---------------------------------------------------------------------------

/** 实例节点深投影：末端外壳只留 value/tags（丢 formula），容器/数组递归复制。 */
function projectReadonlyNode(node: unknown): InstanceNode {
  if (Array.isArray(node)) return node.map((element) => projectReadonlyNode(element));
  if (!isPlainObject(node)) return { value: (node ?? null) as TerminalInstance["value"], tags: [] };
  if (Object.hasOwn(node, "value")) {
    const tags = Array.isArray(node["tags"]) ? (node["tags"] as TerminalInstance["tags"]) : [];
    return { value: node["value"] as TerminalInstance["value"], tags };
  }
  const out: Record<string, InstanceNode> = {};
  for (const [key, child] of Object.entries(node)) {
    // 非末端节点的隐藏内容侧挂载槽不是业务变量（只读投影不复制）
    if (key === "tags" || key === "detags") continue;
    out[key] = projectReadonlyNode(child);
  }
  return out;
}

/**
 * 只读 time 投影：把 world.time 整棵实例子树浅复制为求值作用域分支——clock 与作者挂在
 * time 下的全部末端外壳/子容器/数组原样保留 value/tags，不复制 formula、不落盘、不可写。
 * world.time 缺失或不是平面对象 = 无投影（time 绑定取不到值 → 该从动跳过重算）。
 */
export function projectReadonlyTime(
  world: Readonly<Record<string, unknown>> | undefined,
): Record<string, InstanceNode> | undefined {
  const time = world?.["time"];
  if (!isPlainObject(time)) return undefined;
  if (Object.hasOwn(time, "value")) return undefined;
  const projected = projectReadonlyNode(time);
  if (Array.isArray(projected) || Object.hasOwn(projected as Record<string, unknown>, "value")) return undefined;
  return projected as Record<string, InstanceNode>;
}
