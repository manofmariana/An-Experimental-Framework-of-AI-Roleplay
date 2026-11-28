/**
 * 角色系统声明分支与实例投影（纯逻辑；对 template/tree 仅 type-import，保持零运行时
 * 出边——template.ts 解析期并入本模块常量，反向运行时会成环）。
 *
 * 角色顶层字段（cid/name/gender/age/personality/reaction/level/omniscience/location/
 * initiative/relations/long_term_memory + 调度字段 acted/action_used/group/channel/timer/isPlayer/appearance）
 * 与 vars 树呈现为同一棵树的标准末端：本模块持有系统声明子树（代码常量，不进世界包
 * 模板文件），parseVarsTemplate 解析时并入 character 根（与世界作者声明同名 = 拒装），
 * 物理布局不变（调度器继续消费类型化字段）。cid 与调度字段的声明节点带 system 元数据
 * （呈现层徽记；写权由 CHARACTER_FIELD_POLICY 判定；cid = 自身 CID 字符串，建角时物化为
 * 类型化字段）；relations = 结构化数组（元素 = 系统类型 relation
 * {cid, name, impression}，消费侧按元素的 cid 字段匹配）。appearance = 在场位
 * （组弹出前台/入组 = true、结算进后台/离组 = false），程序维护、结构编辑只展示。
 *
 * projectCharacterTree = 投影：系统分支的值从类型化字段读出（timer/channel 可 null——
 * 系统分支特判，null 原样呈现不走 valueType 校验；initiative null = 容器无实例；
 * relations 数组按下标投影为元素对象），vars 树原样并入，合成一棵实例树。系统分支各
 * 末端 = {value, tags} 外壳，tags 来自 systemTags 侧车（系统分支末端路径 →
 * {name, level}[]，只经直编修改；数组层路径用 `键[下标]` 语法，如 relations[0].name；
 * 侧车校验 validateSystemTags 在 tree.ts）。
 *
 * characterEvalScope = 从动求值作用域：投影后的整棵树 + 只读 time 分支（time.{y,m,d,h,min}
 * 来自 world.time，不落盘、不可写）。从动公式与 TAG condition 共用这一份作用域，
 * 系统字段（level.current / bonus / location.name）与只读时间都可绑。
 */
import { projectReadonlyTime } from "./systemWorld.js";
import type { ArrayDecl, ContainerDecl, DeclNode, TerminalDecl, ValueType } from "./template.js";
import type { InstanceNode, TagMount, TerminalInstance } from "./tree.js";

// ---------------------------------------------------------------------------
// 系统声明分支（编译形态常量）
// ---------------------------------------------------------------------------

function terminal(valueType: ValueType, system = false): TerminalDecl {
  const decl: TerminalDecl = { kind: "terminal", valueType };
  if (system) decl.system = true;
  return decl;
}

function container(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

/** 系统类型 relation 的声明（relations 数组元素结构，同时并入模板 types）。 */
export const SYSTEM_CHAR_TYPES: Readonly<Record<string, ContainerDecl>> = {
  relation: container({ cid: terminal("string"), name: terminal("string"), impression: terminal("string") }),
};

/** character 根系统声明子树（键序 = 投影呈现序；cid 与调度字段带 system 元数据）。 */
export const SYSTEM_CHAR_CHILDREN: Readonly<Record<string, DeclNode>> = {
  cid: terminal("string", true),
  name: terminal("string"),
  gender: terminal("string"),
  age: terminal("string"),
  personality: terminal("string"),
  reaction: terminal("number"),
  level: container({ current: terminal("number"), upgraded: terminal("number") }),
  bonus: terminal("number"),
  omniscience: terminal("number"),
  location: container({ name: terminal("string"), level: terminal("number") }),
  initiative: container({ value: terminal("number"), group: terminal("number") }),
  relations: {
    kind: "array",
    element: SYSTEM_CHAR_TYPES["relation"]!,
    typeName: "relation",
  } satisfies ArrayDecl,
  long_term_memory: terminal("string_list"),
  acted: terminal("boolean", true),
  /** 本回合已使用过自定义动作（每轮一次；与 acted 同点复位） */
  action_used: terminal("boolean", true),
  group: terminal("number", true),
  channel: terminal("number", true),
  timer: terminal("number", true),
  isPlayer: terminal("boolean", true),
  appearance: terminal("boolean", true),
};

/** 系统分支键集（实例 normalize 拒收、typed/变量存储落点判定、侧车路径判定用）。 */
export const SYSTEM_CHAR_KEYS: ReadonlySet<string> = new Set(Object.keys(SYSTEM_CHAR_CHILDREN));

// ---------------------------------------------------------------------------
// 修改权 / 存在性策略表（框架字段）
// ---------------------------------------------------------------------------

/** 存在性：可缺 / 必须有（缺失 = 装配/续档/直编拒绝并报路径）。 */
export type FieldPresence = "optional" | "required";

/** 修改权：自由（generic/program/admin 均可写）/ 仅程序（只有 program 通道可写）。 */
export type FieldWrite = "free" | "program";

/** 单条字段策略（框架字段表与作者声明派生策略共用）。 */
export interface FieldPolicy {
  presence: FieldPresence;
  write: FieldWrite;
  /** 值可为 null（声明仍是 number/容器必有；null = 无值，不走 valueType 校验）。 */
  nullable: boolean;
}

/**
 * 角色框架字段策略表（路径 = 角色根内相对点分路径，数组下标不参与查表）。
 * 容器行只承载存在性；修改权按末端/元素判定（与 ADR 口径一致）。
 */
export const CHARACTER_FIELD_POLICY: Readonly<Record<string, FieldPolicy>> = {
  cid: { presence: "required", write: "program", nullable: false },
  isPlayer: { presence: "required", write: "program", nullable: false },
  name: { presence: "required", write: "free", nullable: false },
  gender: { presence: "required", write: "free", nullable: false },
  age: { presence: "required", write: "free", nullable: false },
  personality: { presence: "required", write: "free", nullable: false },
  reaction: { presence: "required", write: "free", nullable: false },
  level: { presence: "required", write: "free", nullable: false },
  "level.current": { presence: "required", write: "free", nullable: false },
  "level.upgraded": { presence: "required", write: "free", nullable: false },
  bonus: { presence: "required", write: "free", nullable: false },
  omniscience: { presence: "required", write: "free", nullable: false },
  location: { presence: "required", write: "free", nullable: false },
  "location.name": { presence: "required", write: "free", nullable: false },
  "location.level": { presence: "required", write: "free", nullable: false },
  initiative: { presence: "required", write: "free", nullable: false },
  "initiative.value": { presence: "required", write: "free", nullable: true },
  "initiative.group": { presence: "required", write: "free", nullable: true },
  relations: { presence: "required", write: "free", nullable: false },
  long_term_memory: { presence: "required", write: "free", nullable: false },
  acted: { presence: "required", write: "program", nullable: false },
  action_used: { presence: "required", write: "program", nullable: false },
  group: { presence: "required", write: "program", nullable: false },
  channel: { presence: "required", write: "program", nullable: true },
  timer: { presence: "required", write: "program", nullable: true },
  appearance: { presence: "required", write: "program", nullable: false },
};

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
    nullable: false,
  };
}

// ---------------------------------------------------------------------------
// 投影
// ---------------------------------------------------------------------------

/** 投影输入（CharacterState 的结构化最小面；vars 层自定义以避免反向依赖；兼容深只读查询出口）。 */
export interface CharacterProjectionInput {
  /** 自身 CID（建角时物化的类型化字段；系统只读） */
  cid: string;
  name: string;
  gender: string;
  age: string;
  personality: string;
  reaction: number;
  level: { current: number; upgraded: number };
  /** 可分配点数账本（已发未花；升级事件发点、加点扣除，机制维护） */
  bonus: number;
  omniscience: number;
  location: { name: string; level: number };
  initiative: { value: number; group: number } | null;
  relations: ReadonlyArray<{ cid: string; name?: string | undefined; impression?: string | undefined }>;
  long_term_memory: readonly string[];
  acted: boolean;
  /** 本回合已使用过自定义动作（每轮一次；与 acted 同点复位） */
  action_used: boolean;
  group: number;
  channel: number | null;
  timer: number | null;
  isPlayer: boolean;
  /** 在场位（程序维护：组弹出前台/入组 = true，结算进后台/离组 = false；默认 false） */
  appearance: boolean;
  vars: Readonly<Record<string, unknown>>;
  /** 系统末端内容侧 TAG 侧车（系统分支末端路径 → 挂载表） */
  systemTags?: Readonly<Record<string, readonly TagMount[]>> | undefined;
}

/**
 * 角色状态 → 单棵实例树投影：系统分支值从类型化字段读出（timer/channel null 原样
 * 呈现，不走 valueType 校验；initiative null = 容器无实例；relations 数组按下标
 * 投影），vars 树原样并入。系统分支各末端 = {value, tags} 外壳，tags 取自 systemTags
 * 侧车（缺省空表）。
 */
export function projectCharacterTree(state: CharacterProjectionInput): InstanceNode {
  const tagsOf = (path: string): TagMount[] => [...(state.systemTags?.[path] ?? [])];
  const shell = (value: TerminalInstance["value"] | null, path: string): TerminalInstance => ({
    value: value as TerminalInstance["value"],
    tags: tagsOf(path),
  });
  const out: Record<string, InstanceNode> = {
    cid: shell(state.cid, "cid"),
    name: shell(state.name, "name"),
    gender: shell(state.gender, "gender"),
    age: shell(state.age, "age"),
    personality: shell(state.personality, "personality"),
    reaction: shell(state.reaction, "reaction"),
    level: {
      current: shell(state.level.current, "level.current"),
      upgraded: shell(state.level.upgraded, "level.upgraded"),
    },
    bonus: shell(state.bonus, "bonus"),
    omniscience: shell(state.omniscience, "omniscience"),
    location: {
      name: shell(state.location.name, "location.name"),
      level: shell(state.location.level, "location.level"),
    },
    relations: state.relations.map((entry, i) => ({
      cid: shell(entry.cid, `relations[${i}].cid`),
      name: shell(entry.name ?? "", `relations[${i}].name`),
      impression: shell(entry.impression ?? "", `relations[${i}].impression`),
    })),
    long_term_memory: shell([...state.long_term_memory], "long_term_memory"),
    acted: shell(state.acted, "acted"),
    action_used: shell(state.action_used, "action_used"),
    group: shell(state.group, "group"),
    channel: shell(state.channel, "channel"),
    timer: shell(state.timer, "timer"),
    isPlayer: shell(state.isPlayer, "isPlayer"),
    appearance: shell(state.appearance, "appearance"),
  };
  if (state.initiative !== null) {
    out["initiative"] = {
      value: shell(state.initiative.value, "initiative.value"),
      group: shell(state.initiative.group, "initiative.group"),
    };
  }
  return { ...out, ...(state.vars as Record<string, InstanceNode>) };
}

/**
 * 角色根求值作用域 = 投影后的整棵树 + 只读 time 分支（值来自 world.time，不落盘、
 * 不可写）。从动公式与 TAG condition 共用本作用域：系统字段与作者变量同在一棵树，
 * `level.current` / `bonus` / `location.name` / `time.h` 都可作根内相对路径绑定。
 * world 省略 = 无 time 分支（time 绑定取不到值 → 该从动跳过重算）。
 */
export function characterEvalScope(
  state: CharacterProjectionInput,
  world?: Readonly<Record<string, unknown>> | undefined,
): InstanceNode {
  const tree = projectCharacterTree(state) as Record<string, InstanceNode>;
  const time = projectReadonlyTime(world);
  return time === undefined ? (tree as InstanceNode) : ({ ...tree, time } as InstanceNode);
}

/**
 * 存在性校验视图：投影树 + initiative 容器补齐。类型化存储用 null 表示「未投先攻」，
 * 存在性只要求容器/末端存在，因此校验视图把 null 展开为两末端 null 值（不落盘）。
 */
export function characterPresenceTree(state: CharacterProjectionInput): InstanceNode {
  const tree = projectCharacterTree(state) as Record<string, InstanceNode>;
  if (tree["initiative"] === undefined) {
    const nullShell = (): TerminalInstance => ({ value: null as unknown as TerminalInstance["value"], tags: [] });
    tree["initiative"] = { value: nullShell(), group: nullShell() };
  }
  return tree as InstanceNode;
}
