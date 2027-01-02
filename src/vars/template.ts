/**
 * 变量模板与 TAG 附加文件契约（纯逻辑，禁 IO/LLM/server/truth/application，审计守护）。
 *
 * 变量模板（vars-template.json）= {world, character, types?} 三棵声明树：容器/结构化
 * 数组/键值映射/末端四类节点，末端是唯一可携带 TAG、可被路径调用的单元。节点按字段判别：字符串
 * 简写 = valueType 末端；{valueType, formula?} = 末端完整形；{children} = 容器；
 * {array: 元素声明} = 结构化数组（元素 = {type} 引用 types 结构别名或 {children} 内联
 * 对象结构；元素根不得又是数组）；{map: 元素声明} = 键值映射（元素 = 同上；实例 =
 * 动态键 → 元素对象，键名非空、非保留名 value/tags/formula、不含 "." / "[" / "]"、
 * 非纯数字与 "*"）。映射与数组严格对偶：数组按下标 `键[i]` 访问、映射按键名 `键.名`
 * 访问；只读遍历层同形（`[*]` = 每个动态键）。数组可标 {category: true} 把数组名注册为分类
 * （元素结构根须直接声明 string 末端 category，成员值等于数组名；同根重名歧义与嵌套在
 * 数组元素内 = 拒装），可配 {maxItems, overflow}（必须成对）声明容量与溢出策略。
 * 编译产物带分类数组注册表（world / character 各自独立）。容器子键禁用
 * value/tags/formula（消除实例简写二义性）
 * 且不得含 "[" / "]"（与路径下标语法冲突）与 "."（与路径分段冲突）。types = 纯结构别名注册表（每个类型只能是
 * {children} 形态）：类型引用必须可解析且无环（成环 = 加载拒绝），解析期把被引用类型
 * 声明内联进数组元素，此后路径解析无需类型注册表。
 *
 * 路径语法：根内相对路径（模板 binds / 公式）= 段 = 键，数组层用 `键[数字]`（精确下标）
 * 或 `键[*]`（通配），映射层用 `键.键名`（动态键）或 `键[*]`（通配）——如
 * items[0].name / items[*].name / resources.HP.current；映射层不接受数字下标。解析期统一拆为段序列
 * （splitVarPath）。绝对路径（动作定义 / deltas / 占位符 / 直编）= `<根>.<…>`，根 ∈
 * characters / world / events / lores：目录段用键（characters 的键 = CID）、数组段
 * `键[n]`、映射段 `键.键名`、只读遍历 `键[*]`。parseAbsPath 拆根与段，resolveRootDecl 给根声明
 * （characters = 目录，元素 = 合并后的 character 声明；world = 容器），resolveAbsPath
 * 解析到声明节点并给路径级报错（路径不存在 / 穿越末端 / 目录与数组寻址不符 / 映射用了
 * 数字下标 / 写路径含通配）。角色树只写 `characters.<cid>.<路径>`，没有额外的作者变量层。
 *
 * 末端可带 formula：{expr, binds?} = 标量表达式（compileFormula 编译 + 变量闭包校验，
 * binds 值 = 同根模板路径（须解析到 number / string / boolean 末端）或 scan 绑定（{scan:
 * {source, pattern, target, base, op?}}：source 逐项解析到 string 末端、base 解析到
 * number 末端，pattern 指向世界包 effects.json 的数值规则注册表——含 scan 的模板必须有
 * 注册表才能解析）；含骰子表达式的从动公式装配期拒装（从动级联是确定性重算，不提供
 * 骰子端口）；
 * {op: "union", terms} =
 * 内置算子（terms = 非空项数组，按序并集、按名去重先取者胜；项 = {attach: paths}
 * ——自身正向池 ∪ 各子树路径下全部正向池末端值，paths = 同根模板路径、
 * 须解析到容器/数组声明，空数组 = 仅自身正向池——或 {sys: "cid"|"location"|"channel"}
 * ——读属主角色系统字段，只允许出现在 character 根，terms 内不得重复——或
 * {ban: paths}——负向源：列表末端直接取其值，容器/数组/映射子树递归取负向池末端值，
 * 与 attach 的负向通道一并从并集中扣除）；
 * {op: "get_buffs", base, sources, pattern?, target?} = 数值聚合算子（按 effects.json
 * 规则扫描 sources 词条，与 scan 绑定同一求值引擎：base 相对声明作用域、sources 始终
 * 相对属主根，target 省略 = 取最近外层 map 的键名）。expr 允许挂在 number / string /
 * boolean 末端，union 只允许挂在纯名池末端（string_list / tag_object_list /
 * ability_list；sys 项仅服务对象侧 TAG 池），
 * get_buffs 只允许挂在 number 末端。
 * 数组/映射内联元素
 * 内的 formula 以元素结构根为基准声明（与 types 类型内 formula 同口径；types 为
 * 双根共享结构别名，sys 项一律拒）。
 *
 * character 根保留名：attachtags（对象侧 TAG 纯名末端，无 formula；tag_object_list 或
 * string_list）与 has_tag（同类型末端，formula 必须是 union；最终有效持有池），
 * removetags（可选，无 formula 的对象侧纯名末端；负向移除）。能力体系同为可选保留名：
 * attachabilities / removeabilities（无 formula 的 ability_list 正向/负向池）与
 * has_abilities（ability_list 末端，可挂 union 从动公式；缺省 = 该世界包未启用能力体系）。
 * world 根无要求。
 * 内容侧隐藏挂载槽 tags / detags 不占业务键名：模板附加文件与实例节点都有，容器层
 * 统一保留（不得声明为业务子键）。
 *
 * 系统声明分支（src/vars/systemChar.ts / systemWorld.ts，代码持有常量）：解析时与作者
 * 声明递归深合并（系统子键在前，作者新增子键按原序附后）。系统末端不得被作者重复声明
 * 或改型（冲突报错带路径）；系统沿途容器/数组必须保持原形态，作者在其中追加的字段就是
 * 扩展位（如 location.level、level.realm、relations[*].favor、world.time.season）。
 * relations 的系统类型 relation / tools 的 tool 并入 types 注册表。character 根另并入
 * 只读 time 求值投影声明（world.time 的整棵声明：clock 与作者分叉，值来自 world.time，
 * 不落盘、不可写），作者公式的 binds 因此可绑系统字段与 time.*。模板暴露两个 character 视图：
 * character = 深合并后的完整根（路径解析/公式绑定/附加文件对拍/投影用），
 * characterVars = 作者实例子树（实例 normalize 用：系统容器/数组保留供作者扩展，
 * 系统末端与 time 不接受实例）。
 *
 * TAG 附加文件（vars-tags.json）与模板同构：节点 = {tags?, detags?, children?} 或
 * {tags?, detags?, array|map, element?}（数组与映射整型挂载：元素类型名，内联元素为 "*"；
 * element.children 按元素结构的子字段细粒度挂载），TagEntry = {name, level} | {category, level}
 *（恰居其一，level ∈ 1-19 整数；20 级系统全知独占）。parseVarsTags 做同构校验（每条
 * 路径须在模板中存在且容器/数组/映射/元素结构/末端位置对应）。resolveAttachLayers 按
 * 节点路径保留每层 {tags, detags}（根 `""`、容器 `a.b`、数组/映射节点 `a`、元素 `a[*]`、
 * 元素子字段 `a[*].name`），读取期自顶向下合并与剥离，中间层 detags 不丢扣减顺序；
 * resolveAttachTags 是打平到 末端路径 → 最终挂载表的兼容入口。{category} 条目：category
 * 须在调用方注入的开放类别集合内；cid 类按属主分发（提供 ownerCid → {name: ownerCid}，
 * 未提供 = 报错，world 根解析不传 ownerCid），其余类别归一化为类别名记号。
 */
import { z } from "zod";
import { compileFormula, type CompiledFormula } from "../shared/formula.js";
import type { AbilitiesRegistry } from "./abilities.js";
import { assertValidActiveWhen } from "./activeWhen.js";
import { SCAN_OPS, type EffectGroupPolicy, type EffectsRegistry, type ScanOp } from "./effects.js";
import {
  SYSTEM_CHAR_CHILDREN,
  SYSTEM_CHAR_TYPES,
  CHARACTER_FIELD_POLICY,
  isSystemTerminalPath,
} from "./systemChar.js";
import { SYSTEM_WORLD_CHILDREN, WORLD_FIELD_POLICY } from "./systemWorld.js";
import {
  RawValueRouteRuleSchema,
  validateRoutingGraph,
  validateValueRouteRule,
  type RawValueRouteRule,
  type ValueRouteRule,
} from "./routing.js";
import {
  applyTagDelta,
  applyTagExtend,
  mergeTagChainsSubset,
  normalizeTagChains,
  normalizeTagExtend,
  type HostTagExtendInput,
  type HostTagExtendRule,
  type TagChain,
  type TagChains,
  type TagExtendInput,
  type TagExtendRule,
} from "../tags/evaluate.js";
import {
  resolveTimeUnits,
  TagExtendInputSchema,
  TimeUnitsPatchSchema,
  type TimeUnitsConfig,
} from "../types.js";

// ---------------------------------------------------------------------------
// 声明树类型（编译产物）
// ---------------------------------------------------------------------------

/**
 * 末端值类型封闭集：number_list = 有限数数组；string_list = 字符串数组；
 * tag_object_list = 对象侧 TAG 纯名集合（string[]，带注册表名称校验）；
 * ability_list = 能力名集合（string[]，写值按能力注册表校验/清洗）；
 * tag_list / tag_content_list = 内容侧 DNF 渠道链（string[][]，两者等价）。
 */
export const VALUE_TYPES = [
  "number",
  "string",
  "boolean",
  "number_list",
  "string_list",
  "tag_object_list",
  "ability_list",
  "tag_list",
  "tag_content_list",
] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** 对象侧 TAG 纯名列表（string_list 为兼容既有声明的同义形态）。 */
export function isObjectTagListType(valueType: ValueType): boolean {
  return valueType === "tag_object_list" || valueType === "string_list";
}

/** 能力名列表（string[]，写值按能力注册表校验）。 */
export function isAbilityListType(valueType: ValueType): boolean {
  return valueType === "ability_list";
}

/** 内容侧 DNF 渠道链列表（tag_list 为兼容既有声明的同义形态）。 */
export function isContentTagListType(valueType: ValueType): boolean {
  return valueType === "tag_content_list" || valueType === "tag_list";
}

/** union 算子可挂的末端类型（纯名池：对象侧 TAG 池或能力池）。 */
export function isUnionValueType(valueType: ValueType): boolean {
  return isObjectTagListType(valueType) || isAbilityListType(valueType);
}

/** 可挂 expr 从动公式的标量末端类型（列表类型只走各自内置算子或不挂公式）。 */
export const SCALAR_FORMULA_VALUE_TYPES = ["number", "string", "boolean"] as const;
export type ScalarFormulaValueType = (typeof SCALAR_FORMULA_VALUE_TYPES)[number];

/** 判定末端类型是否可挂 expr 从动公式。 */
export function isScalarFormulaValueType(valueType: ValueType): valueType is ScalarFormulaValueType {
  return (SCALAR_FORMULA_VALUE_TYPES as readonly string[]).includes(valueType);
}

export type {
  TagChain,
  TagChains,
  TagExtendRule,
  TagExtendInput,
  HostTagExtendRule,
  HostTagExtendInput,
};

/**
 * union 算子项：attach = 自身正向池 ∪ 各子树路径下全部正向池末端值；sys = 属主角色
 * 系统字段（仅对象侧 TAG 池可用）；ban = 负向源路径（列表末端直接取其值，容器/数组/
 * 映射子树递归取负向池），按通道模式扣除。
 */
export type UnionTermDecl =
  | { kind: "attach"; paths: readonly string[] }
  | { kind: "sys"; sys: "cid" | "location" | "channel" | "upgradable" | "has_bonus" }
  | { kind: "ban"; paths: readonly string[] };

/** 编译后的扫描来源：path 已校验为同根相对路径；group 缺省 other，groupBy 相对 owner。 */
export interface ScanSource {
  path: string;
  group: string;
  groupBy?: string;
  groupPrefix?: string;
}

/** 编译后的扫描绑定：source/base 已校验，matcher 来自注册表（已带 g），groups 为分类策略。 */
export interface ScanBinding {
  sources: ScanSource[];
  pattern: string;
  target: string;
  base: string;
  op: ScanOp;
  matcher: RegExp;
  groupPolicies: Readonly<Record<string, EffectGroupPolicy>>;
}

/** 编译后的单个公式绑定：同根路径取值或数值规则扫描。 */
export type BindDecl = { kind: "path"; path: string } | { kind: "scan"; scan: ScanBinding };

/** get_buffs 内置算子的编译产物：按效果规则扫描词条，聚合到 base 上。 */
export interface GetBuffsDecl {
  base: string;
  /** 始终相对属主根（world/character），不加元素挂载前缀。 */
  sources: ScanSource[];
  pattern: string;
  /** 省略 = 动态取最近外层 map 的键名；提供 = 字面量目标属性名。 */
  target?: string | undefined;
  matcher: RegExp;
  groupPolicies: Readonly<Record<string, EffectGroupPolicy>>;
}

/** dice_sum 内置算子的编译产物：收集并归一化受限骰子表达式。 */
export interface DiceSumDecl {
  /** 始终相对属主根（world/character），不加元素挂载前缀。 */
  paths: readonly string[];
  /** 元素内指向 string 或 string_list 末端的相对路径；省略时 paths 直接指向 string / string_list 末端。 */
  diceField?: string | undefined;
  /** 元素内指向 ability_list 或 string_list 末端的相对路径。 */
  abilityField?: string | undefined;
  /** 固定能力过滤列表（已去空白、去重保序）。 */
  abilities?: readonly string[] | undefined;
  /** 元素内指向标量（string/number/boolean）末端的相对路径。 */
  filterField?: string | undefined;
  /** 过滤字面量；filterField 存在而 filterValue 省略时，动态取最近外层 map 的键名。 */
  filterValue?: string | number | boolean | undefined;
  /** 按能力过滤时，空/缺失 abilityField 的条目是否匹配（默认 true）。 */
  includeUnscoped: boolean;
}

/** 编译后的公式声明（判别联合）。 */
export type FormulaDecl =
  | { kind: "expr"; expr: string; binds: Record<string, BindDecl>; compiled: CompiledFormula }
  | { kind: "union"; terms: readonly UnionTermDecl[] }
  | { kind: "get_buffs"; buffs: GetBuffsDecl }
  | { kind: "dice_sum"; diceSum: DiceSumDecl };

export interface TerminalDecl {
  kind: "terminal";
  valueType: ValueType;
  formula?: FormulaDecl | undefined;
  /** 数值流路由规则（仅非从动 number 末端可声明）。 */
  routing?: readonly ValueRouteRule[] | undefined;
  /** 必须有（缺失 = 装配/续档/直编拒绝）；缺省 = 可缺。 */
  required?: boolean | undefined;
  /** 次级单位启用（缺失与否及必须有语义面向次级单位生效）。 */
  secondary?: boolean | undefined;
  /** 值可为 null（null = 无值，不是末端缺失；声明只对系统分支的可空字段开放）。 */
  nullable?: true;
  /** 系统只读元数据（仅系统声明分支的调度字段为 true；值走专用通道，不开放变量写）。 */
  system?: boolean | undefined;
  /** 只读求值投影节点（不进存储、不进占位符/动作/直编的绝对路径空间；公式 binds 可读）。 */
  projectionOnly?: boolean | undefined;
}

export interface ContainerDecl {
  kind: "container";
  children: Record<string, DeclNode>;
  /** 条目级条件激活表达式（确定性无骰子公式）。 */
  activeWhen?: string | undefined;
  /** 必须有（空容器合法）。 */
  required?: boolean | undefined;
  /** 次级单位启用。 */
  secondary?: boolean | undefined;
  /** 只读求值投影节点（同 TerminalDecl.projectionOnly）。 */
  projectionOnly?: boolean | undefined;
}

/**
 * 数组容量溢出策略（只在按分类插入时消费），由两个正交决策轴派生：
 * 轴一「是否强制纳入或拒绝新元素」（强制 / 拒绝 / 交由玩家选择）× 轴二「淘汰对象是否
 * 可手动选择」（固定淘汰下标 0 / 玩家选定下标）。所有策略的落账语义统一为「淘汰后把
 * 新元素追加到末尾」，从不原地替换；数组顺序即时间序：
 * - `force-oldest`：强制纳入，淘汰下标 0；确定性，不交互；
 * - `reject`：拒绝新元素，数组不变；确定性，不交互；
 * - `ask-oldest`：玩家可选纳入，确认则淘汰下标 0 并追加，可跳过放弃；交互；
 * - `force-choose`：强制纳入，玩家必须选定淘汰下标并追加，不可跳过；交互；
 * - `ask-choose`：玩家可选纳入，玩家选定淘汰下标并追加，可跳过放弃；交互。
 * 交互策略无 UI（未提供决策）时确定性兜底为淘汰下标 0 并追加。
 */
export const ARRAY_OVERFLOW_POLICIES = [
  "force-oldest",
  "reject",
  "ask-oldest",
  "force-choose",
  "ask-choose",
] as const;
export type ArrayOverflowPolicy = (typeof ARRAY_OVERFLOW_POLICIES)[number];

/** 需要玩家决策的溢出策略（无 UI 时由确定性兜底淘汰下标 0）。 */
export type InteractiveOverflowPolicy = "ask-oldest" | "force-choose" | "ask-choose";

/** 判定溢出策略是否需要玩家决策。 */
export function isInteractiveOverflowPolicy(p: ArrayOverflowPolicy): p is InteractiveOverflowPolicy {
  return p === "ask-oldest" || p === "force-choose" || p === "ask-choose";
}

/** 判定溢出策略是否允许玩家跳过本次插入（放弃纳入）。 */
export function isSkippableOverflowPolicy(p: ArrayOverflowPolicy): boolean {
  return p === "ask-oldest" || p === "ask-choose";
}

/** 结构化数组：元素 = 对象结构（types 别名已内联，无环保证有限）；typeName = 元素类型引用名（内联元素无）。 */
export interface ArrayDecl {
  kind: "array";
  element: ContainerDecl;
  typeName?: string | undefined;
  /** 数组名注册为分类（值 = 数组键名）；元素必须含 string 末端 category 且值等于该名。 */
  category?: string | undefined;
  /** 容量上限；缺省 = 无上限。 */
  maxItems?: number | undefined;
  /** 容量溢出策略（只由按分类插入使用；maxItems 与 overflow 必须同时提供）。 */
  overflow?: ArrayOverflowPolicy | undefined;
  /** 条目级条件激活表达式（确定性无骰子公式）。 */
  activeWhen?: string | undefined;
  /** 必须有（空数组合法）。 */
  required?: boolean | undefined;
  /** 次级单位启用。 */
  secondary?: boolean | undefined;
  /** 只读求值投影节点（同 TerminalDecl.projectionOnly）。 */
  projectionOnly?: boolean | undefined;
}

/** 分类数组注册项：分类名 = 数组键名，path = 根内点分路径。 */
export interface CategoryArrayEntry {
  /** 分类名（= 数组键名）。 */
  name: string;
  /** 根内点分路径（无数组通配；分类数组不得嵌套在数组元素内）。 */
  path: string;
  decl: ArrayDecl;
}

/**
 * 键值映射（字典）同质容器：所有动态键共享同一个元素结构。与结构化数组严格对偶——
 * 数组按下标 `键[i]` 逐个访问、映射按键名 `键.键名` 访问；只读遍历 `键[*]` 两边同形
 * （映射 = 每个动态键）。动态键集合属实例侧事实（声明期未知），故 `element` 为唯一
 * 元素结构声明，`typeName` 记录引用的类型别名（内联元素无）。
 */
export interface MapDecl {
  kind: "map";
  element: ContainerDecl;
  typeName?: string | undefined;
  /**
   * 封闭键表（声明顺序）：给出时动态键集合封闭于此（未列出键的读写一律拒绝），
   * 省略 = 开放动态（任意合法键名，运行期写入自动物化）。
   */
  readonly keys?: readonly string[] | undefined;
  /** 条目级条件激活表达式（确定性无骰子公式）。 */
  activeWhen?: string | undefined;
  /** 必须有（空对象合法）。 */
  required?: boolean | undefined;
  /** 次级单位启用。 */
  secondary?: boolean | undefined;
  /** 只读求值投影节点（同 TerminalDecl.projectionOnly）。 */
  projectionOnly?: boolean | undefined;
}

export type DeclNode = TerminalDecl | ContainerDecl | ArrayDecl | MapDecl;

/** 集群衰减配置（次级单位按人数缩放战斗效能；缺省 = 恒返回 1）。 */
export type SwarmScaleConfig =
  | { kind: "table"; values: number[]; overflow?: "clamp" | "linear" | undefined }
  | { kind: "formula"; expr: string; compiled?: CompiledFormula | undefined };

/** 编译后的变量模板。 */
export interface VarsTemplate {
  readonly world: ContainerDecl;
  /**
   * 并入系统声明分支与只读 time 投影声明后的完整 character 根（路径解析/公式绑定/
   * 附加文件对拍/投影求值用）。time 分支只供求值作用域（不落盘、不可写）。
   */
  readonly character: ContainerDecl;
  /** 作者实例子树（实例 normalize 用；系统末端与只读 time 不接受实例）。 */
  readonly characterVars: ContainerDecl;
  readonly types: Readonly<Record<string, ContainerDecl>>;
  /** 时间单位换算表（span/时长文案口径；缺省 = 地球参考值）。 */
  readonly timeUnits: TimeUnitsConfig;
  /** 集群衰减配置（缺省 = undefined，即恒返回 1）。 */
  readonly swarmScale?: SwarmScaleConfig | undefined;
  /** 分类数组注册表：分类名（= 数组键名）→ 注册项；world 与 character 各自独立解析。 */
  readonly categories: {
    readonly world: ReadonlyMap<string, CategoryArrayEntry>;
    readonly character: ReadonlyMap<string, CategoryArrayEntry>;
  };
  /** 作者声明的 value_route 槽位路径索引（排除顶层系统 routes 与 statuses）。 */
  readonly routeSlots: {
    readonly world: readonly string[];
    readonly character: readonly string[];
  };
  /** 按根名 + 根内点分路径取声明节点（不可解析/穿越末端 = 抛错）。 */
  resolve(root: "world" | "character", dottedPath: string): DeclNode;
}

// ---------------------------------------------------------------------------
// 路径标记化（`键[数字]` / `键[*]` → 段序列；数字/`*` 段 = 数组层下标）
// ---------------------------------------------------------------------------

const SEG_RE = /^([^[\]]+?)((?:\[(?:\d+|\*)\])*)$/;
const BRACKET_RE = /\[(\d+|\*)\]/g;

/**
 * 路径拆段：`characters.C1001.items[0].name` → ["characters","C1001","items","0","name"]；
 * `items[*].name` → ["items","*","name"]；`lores[*][*].content` → ["lores","*","*","content"]。
 * 裸 `[…]` 段（无键）与非法括号 = 抛错。
 */
export function splitVarPath(path: string): string[] {
  const out: string[] = [];
  for (const raw of path.split(".")) {
    const m = SEG_RE.exec(raw);
    if (m === null) {
      throw new Error(`路径 "${path}" 含非法段 "${raw}"（下标语法：键[数字] / 键[*]）`);
    }
    out.push(m[1]!);
    const brackets = m[2];
    if (brackets !== undefined && brackets.length > 0) {
      for (const bm of brackets.matchAll(BRACKET_RE)) {
        out.push(bm[1]!);
      }
    }
  }
  return out;
}

/** 段 = 数组下标（精确数字或 `*` 通配）。 */
export function isIndexSegment(seg: string): boolean {
  return seg === "*" || /^\d+$/.test(seg);
}

// ---------------------------------------------------------------------------
// 原始形状 schema（zod）
// ---------------------------------------------------------------------------

/**
 * 缺省空模板：世界包缺 vars-template.json 时 GET 的缺省结构（PUT 创建同形文件）。
 * character 根 = 最小保留名声明（attachtags 对象侧纯名末端 + has_tag union 从动池，
 * terms = 自身/子树 attachtags ∪ cid/location/channel 系统字段常驻项；removetags 可选）。
 */
export const EMPTY_VARS_TEMPLATE: unknown = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
    },
  },
  types: {},
};

/** 缺省空 TAG 附加文件（世界包缺 vars-tags.json 时 GET 的缺省结构）。 */
export const EMPTY_VARS_TAGS: unknown = { world: {}, character: {} };

const ValueTypeSchema = z.enum(VALUE_TYPES);

/** union sys 项名封闭集（属主角色系统字段：cid / 当前地点名 / 当前频道号 / 有未处理等级 / 有可分配点数）。 */
export const SYS_TERM_NAMES = ["cid", "location", "channel", "upgradable", "has_bonus"] as const;
export type SysTermName = (typeof SYS_TERM_NAMES)[number];

/** union 算子原始项：{attach: 子树路径数组} | {sys: 系统字段名} | {ban: 负向源路径数组}。 */
export type RawUnionTerm = { attach: string[] } | { sys: SysTermName } | { ban: string[] };

/** 扫描来源原始形状：字符串 = 普通来源（other）；对象可挂分类策略。 */
export interface RawScanSource {
  path: string;
  group?: string | undefined;
  groupBy?: string | undefined;
  groupPrefix?: string | undefined;
}
export type RawScanSourceSpec = string | RawScanSource;

/** 扫描绑定原始形状：source 至少一项（同根相对路径），pattern 指向 effects 注册表。 */
export interface RawScanBind {
  scan: {
    source: RawScanSourceSpec[];
    pattern: string;
    target: string;
    base: string;
    op?: ScanOp | undefined;
  };
}

/** binds 值：字符串 = 同根路径绑定，对象 = 扫描绑定。 */
export type RawBind = string | RawScanBind;

/** 原始公式声明（模板与实例外壳共用 schema）。 */
export type RawFormula =
  | { expr: string; binds?: Record<string, RawBind> | undefined }
  | { op: "union"; terms: RawUnionTerm[] }
  | {
      op: "get_buffs";
      base: string;
      sources: RawScanSourceSpec[];
      pattern?: string | undefined;
      target?: string | undefined;
    }
  | {
      op: "dice_sum";
      paths: string[];
      dice_field?: string | undefined;
      ability_field?: string | undefined;
      abilities?: string[] | undefined;
      filter_field?: string | undefined;
      filter_value?: string | number | boolean | undefined;
      include_unscoped?: boolean | undefined;
    };

/** 数组/映射元素声明：{type} 引用 types 结构别名 / {children} 内联对象结构（元素根不得又是数组/映射——schema 无对应键保证）。 */
type RawElement = { type: string } | { children: Record<string, RawNode> };

/** 映射元素声明 = 元素结构 + 可选封闭键表（keys 与元素结构同层收口）。 */
type RawMapElement =
  | { type: string; keys?: string[] | undefined }
  | { children: Record<string, RawNode>; keys?: string[] | undefined };

type RawNode =
  | ValueType
  | {
      valueType: ValueType;
      formula?: RawFormula | undefined;
      routing?: RawValueRouteRule[] | undefined;
      required?: true | undefined;
      secondary?: true | undefined;
    }
  | {
      children: Record<string, RawNode>;
      required?: true | undefined;
      secondary?: true | undefined;
      active_when?: string | undefined;
    }
  | {
      array: RawElement;
      required?: true | undefined;
      secondary?: true | undefined;
      /** 字面量 true：数组名注册为分类（false/字符串一律拒绝）。 */
      category?: true | undefined;
      maxItems?: number | undefined;
      overflow?: ArrayOverflowPolicy | undefined;
      active_when?: string | undefined;
    }
  | {
      map: RawMapElement;
      required?: true | undefined;
      secondary?: true | undefined;
      active_when?: string | undefined;
    };

const UnionTermSchema: z.ZodType<RawUnionTerm> = z.union([
  z.object({ attach: z.array(z.string().min(1)) }).strict(),
  z.object({ sys: z.enum(SYS_TERM_NAMES) }).strict(),
  z.object({ ban: z.array(z.string().min(1)) }).strict(),
]);

/** 扫描来源：字符串 = {path, group: "other"}；对象只允许 path/group/groupBy/groupPrefix。 */
const RawScanSourceSchema = z
  .object({
    path: z.string().min(1),
    group: z.string().min(1).optional(),
    groupBy: z.string().min(1).optional(),
    groupPrefix: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.group !== undefined && value.groupBy !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "source 的 group 与 groupBy 不能同时提供",
      });
    }
    if (value.groupPrefix !== undefined && value.groupBy === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "source 的 groupPrefix 只能与 groupBy 一起使用",
      });
    }
  });

const RawScanSourceSpecSchema = z.union([z.string().min(1), RawScanSourceSchema]);

/** 扫描绑定：只允许 scan 一个键；scan 内只允许 source/pattern/target/base/op。 */
const ScanBindSchema: z.ZodType<RawScanBind> = z
  .object({
    scan: z
      .object({
        source: z.array(RawScanSourceSpecSchema).min(1),
        pattern: z.string().min(1),
        target: z.string().min(1),
        base: z.string().min(1),
        op: z.enum(SCAN_OPS).optional(),
      })
      .strict(),
  })
  .strict();

const BindSpecSchema: z.ZodType<RawBind> = z.union([z.string().min(1), ScanBindSchema]);

/** 原始公式声明 schema（模板末端与实例外壳 formula 共用同一形状闸）。 */
export const RawFormulaSchema: z.ZodType<RawFormula> = z.union([
  z
    .object({ expr: z.string().min(1), binds: z.record(z.string(), BindSpecSchema).optional() })
    .strict(),
  z.object({ op: z.literal("union"), terms: z.array(UnionTermSchema).min(1) }).strict(),
  z
    .object({
      op: z.literal("get_buffs"),
      base: z.string().min(1),
      sources: z.array(RawScanSourceSpecSchema).min(1),
      pattern: z.string().min(1).optional(),
      target: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("dice_sum"),
      paths: z.array(z.string().min(1)).min(1),
      dice_field: z.string().min(1).optional(),
      ability_field: z.string().min(1).optional(),
      abilities: z.array(z.string().min(1)).optional(),
      filter_field: z.string().min(1).optional(),
      filter_value: z.union([z.string(), z.number().finite(), z.boolean()]).optional(),
      include_unscoped: z.boolean().optional(),
    })
    .strict(),
]);

const RequiredFlagSchema = z.literal(true).optional();
const SecondaryFlagSchema = z.literal(true).optional();

export const RawSwarmScaleSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("table"),
      values: z.array(z.number().finite().nonnegative()).min(1),
      overflow: z.enum(["clamp", "linear"]).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("formula"),
      expr: z.string().min(1),
    })
    .strict(),
]);

/** 数组/映射元素声明 schema（引用类型别名或内联对象结构）。 */
const RawElementSchema = z.union([
  z.object({ type: z.string().min(1) }).strict(),
  z.object({ children: z.record(z.string(), z.lazy(() => NodeSchema)) }).strict(),
]);

/** 映射元素声明 schema：元素结构 + 可选封闭键表（keys 非空/不重复/键名合法由解析期校验）。 */
const RawMapElementSchema = z.union([
  z.object({ type: z.string().min(1), keys: z.array(z.string()).optional() }).strict(),
  z
    .object({ children: z.record(z.string(), z.lazy(() => NodeSchema)), keys: z.array(z.string()).optional() })
    .strict(),
]);

const NodeSchema: z.ZodType<RawNode> = z.lazy(() =>
  z.union([
    ValueTypeSchema,
    z
      .object({
        valueType: ValueTypeSchema,
        formula: RawFormulaSchema.optional(),
        routing: z.array(RawValueRouteRuleSchema).optional(),
        required: RequiredFlagSchema,
        secondary: SecondaryFlagSchema,
      })
      .strict(),
    z
      .object({
        children: z.record(z.string(), NodeSchema),
        required: RequiredFlagSchema,
        secondary: SecondaryFlagSchema,
        active_when: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        array: RawElementSchema,
        required: RequiredFlagSchema,
        secondary: SecondaryFlagSchema,
        category: z.literal(true).optional(),
        maxItems: z.number().int().positive().optional(),
        overflow: z.enum(ARRAY_OVERFLOW_POLICIES).optional(),
        active_when: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        map: RawMapElementSchema,
        required: RequiredFlagSchema,
        secondary: SecondaryFlagSchema,
        active_when: z.string().min(1).optional(),
      })
      .strict(),
  ]),
);

const TemplateRootSchema = z
  .object({
    world: NodeSchema,
    character: NodeSchema,
    types: z.record(z.string(), NodeSchema).optional(),
    timeUnits: TimeUnitsPatchSchema.optional(),
    swarm_scale: RawSwarmScaleSchema.optional(),
  })
  .strict();

export const RawVarsTemplateSchema = TemplateRootSchema;

/**
 * 容器子键保留名：value/formula 消除实例简写二义性；tags/detags/extend_tags 是内容侧隐藏挂载槽；
 * ref/active_when 是实例超链接与条件激活元键（全容器统一保留，不占业务键名）。
 */
const RESERVED_CHILD_KEYS = new Set([
  "value",
  "tags",
  "detags",
  "extend_tags",
  "formula",
  "ref",
  "active_when",
]);

/**
 * 映射动态键名合法性：非空、非保留名（value/tags/detags/extend_tags/formula/ref/active_when）、不含 `.` / `[` / `]`
 * （与路径分段/下标语法冲突）、非纯数字（与数组下标寻址冲突）、非 `*`（与通配冲突）。
 * 声明期（封闭键表）与实例期（动态键）同一口径。
 */
export function isDynamicKeyName(key: string): boolean {
  if (key === "" || key === "*") return false;
  if (RESERVED_CHILD_KEYS.has(key)) return false;
  if (key.includes(".") || key.includes("[") || key.includes("]")) return false;
  if (/^\d+$/.test(key)) return false;
  return true;
}

/** 动态键名校验（非法 = 抛错，消息带定位）。 */
export function assertDynamicKeyName(key: string, at: string): void {
  if (isDynamicKeyName(key)) return;
  throw new Error(
    `字典动态键名 "${key}" 非法（${at}）：不得为空 / 保留名 value、tags、detags、extend_tags、formula、ref、active_when / "*" / 纯数字 / 含 "." "[" "]"`,
  );
}

// ---------------------------------------------------------------------------
// 路径解析（声明树上；数组层按下标段（数字/`*`）穿越到元素结构）
// ---------------------------------------------------------------------------

/**
 * 解析根内点分路径到声明节点；不存在/穿越末端/数组层缺下标/映射层用数字下标 = 抛错
 * （消息带路径）。映射层按键名进入元素结构（封闭键表时须命中声明键），`[*]` 通配
 * 同样进入元素结构（只读遍历的声明侧）。
 */
export function resolveDeclPath(root: DeclNode, dottedPath: string): DeclNode {
  let node = root;
  for (const seg of splitVarPath(dottedPath)) {
    if (node.kind === "terminal") {
      throw new Error(`模板路径 "${dottedPath}" 穿越末端（段 "${seg}"）`);
    }
    if (node.kind === "container") {
      const child = node.children[seg];
      if (child === undefined) {
        throw new Error(`模板路径 "${dottedPath}" 不可解析：容器缺子键 "${seg}"`);
      }
      node = child;
    } else if (node.kind === "map") {
      node = descendMapDecl(node, seg, `模板路径 "${dottedPath}"`);
    } else {
      if (!isIndexSegment(seg)) {
        throw new Error(`模板路径 "${dottedPath}" 的数组层需要 [数字] 或 [*] 下标（段 "${seg}"）`);
      }
      node = node.element;
    }
  }
  return node;
}

/**
 * 映射段的声明侧下行：`*` = 只读遍历（进入元素结构）；纯数字 = 拒绝（映射按键名访问）；
 * 其余 = 动态键名（封闭键表时须命中）。返回元素结构声明。
 */
function descendMapDecl(decl: MapDecl, seg: string, at: string): ContainerDecl {
  if (seg === "*") return decl.element;
  if (/^\d+$/.test(seg)) {
    throw new Error(`${at} 的映射层不能用数字下标（段 "${seg}"；映射按键名访问：键.键名）`);
  }
  if (!isDynamicKeyName(seg)) {
    throw new Error(`${at} 的映射键名 "${seg}" 非法（不得为保留名 value、tags、formula）`);
  }
  if (decl.keys !== undefined && !decl.keys.includes(seg)) {
    throw new Error(`${at} 的 map 节点未声明键 "${seg}"（允许键：${decl.keys.join("、")}）`);
  }
  return decl.element;
}

// ---------------------------------------------------------------------------
// 绝对路径（`<根>.<…>`：目录用键 / 数组 [n] / 遍历 [*]）
// ---------------------------------------------------------------------------

/** 绝对路径的内容根（变量树两棵 + 内容数组两棵；sys 是程序路径空间，不在变量树内）。 */
export const ABS_PATH_ROOTS = ["characters", "world", "events", "lores"] as const;
export type AbsPathRoot = (typeof ABS_PATH_ROOTS)[number];

/** 绝对路径段：目录/容器键、数组下标、通配（目录 = 每个键，数组 = 每个下标）。 */
export type AbsPathSegment =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "wildcard" };

/** 解析后的绝对路径：根 + 根内段序列。 */
export interface AbsPath {
  root: AbsPathRoot;
  segments: AbsPathSegment[];
}

/** 单段文本：键原样、下标 `[n]`、通配 `[*]`。 */
export function absSegmentText(segment: AbsPathSegment): string {
  if (segment.kind === "key") return segment.key;
  if (segment.kind === "index") return `[${segment.index}]`;
  return "[*]";
}

/** 绝对路径文本（与 parseAbsPath 互逆；报错定位用）。 */
export function formatAbsPath(root: AbsPathRoot, segments: readonly AbsPathSegment[]): string {
  let text = root;
  for (const segment of segments) text += segment.kind === "key" ? `.${segment.key}` : absSegmentText(segment);
  return text;
}

/** 段序列 → 点分路径（键原样；下标 = 数字串；通配 = `*`），存储/落账路径的归一形态。 */
export function dotPathOf(segments: readonly AbsPathSegment[]): string {
  return segments
    .map((segment) =>
      segment.kind === "key" ? segment.key : segment.kind === "index" ? String(segment.index) : "*",
    )
    .join(".");
}

/**
 * 绝对路径文本 → {根, 段序列}：首段必须是内容根；`键[数字]` / `键[*]` 产生下标/通配段，
 * 裸数字段按下标段处理（容器解析时回退为键）；其余为键段。`{cid}` / `{actor}` /
 * `{target}` 是模板键名占位，替换完成后才进入路径解析。
 */
export function parseAbsPath(raw: string): AbsPath {
  const tokens = splitVarPath(raw);
  const head = tokens[0];
  if (head === undefined || !(ABS_PATH_ROOTS as readonly string[]).includes(head)) {
    throw new Error(
      `绝对路径 "${raw}" 的首段必须是 ${ABS_PATH_ROOTS.join(" / ")}（sys 是程序路径空间，不在变量树内）`,
    );
  }
  return {
    root: head as AbsPathRoot,
    segments: tokens.slice(1).map((token): AbsPathSegment => {
      if (token === "*") return { kind: "wildcard" };
      if (/^\d+$/.test(token)) return { kind: "index", index: Number(token) };
      return { kind: "key", key: token };
    }),
  };
}

/** 角色绝对路径（`characters.<cid>.<rel>`）→ 根内相对路径；非角色根/缺角色段 = undefined。 */
export function characterRelPathOf(path: string): string | undefined {
  let abs: AbsPath;
  try {
    abs = parseAbsPath(path);
  } catch {
    return undefined;
  }
  if (abs.root !== "characters") return undefined;
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key" || rest.length === 0) return undefined;
  return dotPathOf(rest);
}

/** 根声明形态：characters = 目录（键 = CID，元素 = 合并后的 character 声明）；world = 单实例容器。 */
export interface RootDeclInfo {
  kind: "directory" | "container";
  /** 目录 = 元素声明；容器 = 根本身。 */
  decl: ContainerDecl;
}

/** 变量根声明（events / lores 的固定结构由代码在占位符层登记，不经变量模板）。 */
export function resolveRootDecl(root: AbsPathRoot, template: VarsTemplate): RootDeclInfo {
  switch (root) {
    case "characters":
      return { kind: "directory", decl: template.character };
    case "world":
      return { kind: "container", decl: template.world };
    default:
      throw new Error(`内容根 "${root}" 的结构由代码固定，不由变量模板声明`);
  }
}

export interface ResolveAbsPathOptions {
  /** 通配段放行（读取/从动/附加/占位符解析 = true；写路径缺省拒绝）。 */
  allowWildcard?: boolean | undefined;
}

/**
 * 绝对路径段序列 → 声明节点：目录按键穿越到元素声明、数组按下标穿越到元素结构、
 * 容器查子键。任一不符 = 抛错，消息带完整路径与原因：路径不存在 / 穿越末端 /
 * 目录与数组寻址不符 / 写路径含通配。通配只用于读取（目录 = 每个键、数组 = 每个下标）。
 */
export function resolveAbsPath(
  root: AbsPathRoot,
  segments: readonly AbsPathSegment[],
  template: VarsTemplate,
  opts: ResolveAbsPathOptions = {},
): DeclNode {
  const pathText = formatAbsPath(root, segments);
  const allowWildcard = opts.allowWildcard === true;
  if (segments.length === 0) {
    throw new Error(`路径 "${pathText}" 缺少根内段（必须指向根内的节点）`);
  }
  const rootDecl = resolveRootDecl(root, template);
  let cursor: { kind: "directory"; element: ContainerDecl } | { kind: "node"; decl: DeclNode } =
    rootDecl.kind === "directory"
      ? { kind: "directory", element: rootDecl.decl }
      : { kind: "node", decl: rootDecl.decl };
  for (const [index, segment] of segments.entries()) {
    const at = index + 1;
    if (cursor.kind === "directory") {
      if (segment.kind === "index") {
        throw new Error(
          `路径 "${pathText}" 的目录段必须用键（第 ${at} 段是 [${segment.index}] 下标；目录的键 = CID）`,
        );
      }
      if (segment.kind === "wildcard" && !allowWildcard) {
        throw new Error(`路径 "${pathText}" 含 [*] 通配（写路径不接受通配；通配只用于读取遍历）`);
      }
      cursor = { kind: "node", decl: cursor.element };
      continue;
    }
    const decl = cursor.decl;
    if (decl.kind === "terminal") {
      throw new Error(`路径 "${pathText}" 穿越末端（第 ${at} 段 "${absSegmentText(segment)}" 落在末端之后）`);
    }
    if (decl.kind === "array") {
      if (segment.kind === "key") {
        throw new Error(`路径 "${pathText}" 的数组层需要 [数字] 或 [*] 下标（第 ${at} 段是键 "${segment.key}"）`);
      }
      if (segment.kind === "wildcard" && !allowWildcard) {
        throw new Error(`路径 "${pathText}" 含 [*] 通配（写路径不接受通配；通配只用于读取遍历）`);
      }
      cursor = { kind: "node", decl: decl.element };
      continue;
    }
    if (decl.kind === "map") {
      if (segment.kind === "index") {
        throw new Error(
          `路径 "${pathText}" 的映射层不能用数字下标（第 ${at} 段是 [${segment.index}]；映射按键名访问：键.键名）`,
        );
      }
      if (segment.kind === "wildcard") {
        if (!allowWildcard) {
          throw new Error(`路径 "${pathText}" 含 [*] 通配（写路径不接受通配；通配只用于读取遍历）`);
        }
        cursor = { kind: "node", decl: decl.element };
        continue;
      }
      if (!isDynamicKeyName(segment.key)) {
        throw new Error(
          `路径 "${pathText}" 的映射键名 "${segment.key}" 非法（第 ${at} 段；不得为保留名 value、tags、detags、extend_tags、formula）`,
        );
      }
      if (decl.keys !== undefined && !decl.keys.includes(segment.key)) {
        throw new Error(
          `路径 "${pathText}" 的 map 节点未声明键 "${segment.key}"（第 ${at} 段；允许键：${decl.keys.join("、")}）`,
        );
      }
      cursor = { kind: "node", decl: decl.element };
      continue;
    }
    if (segment.kind === "wildcard") {
      throw new Error(`路径 "${pathText}" 的容器层不支持 [*] 遍历（第 ${at} 段）`);
    }
    const key = segment.kind === "key" ? segment.key : String(segment.index);
    const child = decl.children[key];
    if (child === undefined) {
      throw new Error(`路径 "${pathText}" 不存在（不可解析：第 ${at} 段 "${key}" 不在容器内）`);
    }
    cursor = { kind: "node", decl: child };
  }
  if (cursor.kind === "directory") {
    throw new Error(`路径 "${pathText}" 缺少根内段（必须指向根内的节点）`);
  }
  // 只读求值投影（character.time）只对公式 binds / TAG condition 的根内相对路径开放；
  // 绝对路径（占位符 / 动作 / 加点 / 直编 / 写入口）不获得该分支，路径空间不变。
  if (cursor.decl.projectionOnly === true) {
    throw new Error(`路径 "${pathText}" 指向只读时间投影（不落盘、不可写、不进占位符路径空间）`);
  }
  return cursor.decl;
}

// ---------------------------------------------------------------------------
// 公式声明校验（模板解析与实例外壳共用）
// ---------------------------------------------------------------------------

/**
 * 校验并编译一份原始公式声明：expr = 编译 + 闭包校验（引用标识符 ⊆ binds 键集；
 * 含骰子表达式拒装）+ binds 逐项校验（字符串 = 同根路径且指向 number / string /
 * boolean 末端；scan = pattern 必须命中
 * effects 注册表、source 逐项指向 string 末端、base 指向 number 末端、source/base
 * 均须同根相对路径，target 只要求非空）；union = 逐 term 校验（attach 路径可解析且指向
 * 容器/数组声明；ban 路径可解析且指向列表类型末端或容器/数组/映射子树；sys 项须
 * allowSys（仅 character 根）且 terms 内不得重复，ability_list 末端一律拒绝 sys 项）；
 * get_buffs = 仅 number 末端，pattern 必须命中注册表、base 指向 number 末端，sources
 * 在根作用域立即校验、在元素作用域只做语法预检（挂载后按属主根校验）。
 * rootDecl = 同根声明树（binds/attach 路径的解析基准；数组/映射内联元素与 types 内公式
 * 以元素结构根为基准）；atPath 仅用于报错定位；effects = 数值规则注册表（scan 与
 * get_buffs 必需）；deferSourceCheck = get_buffs 的 sources 路径存在性延后到挂载根校验
 * （元素作用域编译时使用）。
 */
export function validateFormulaSpec(
  raw: RawFormula,
  valueType: ValueType,
  rootDecl: DeclNode,
  atPath: string,
  allowSys: boolean,
  effects?: EffectsRegistry,
  deferSourceCheck = false,
  abilities?: AbilitiesRegistry,
): FormulaDecl {
  if ("op" in raw) {
    if (raw.op === "get_buffs") {
      return validateGetBuffsSpec(raw, valueType, rootDecl, atPath, effects, deferSourceCheck);
    }
    if (raw.op === "dice_sum") {
      return validateDiceSumSpec(raw, valueType, rootDecl, atPath, deferSourceCheck, abilities);
    }
    if (!isUnionValueType(valueType)) {
      throw new Error(
        `公式 union 只能挂在 string_list / tag_object_list / ability_list 末端（${atPath} 为 ${valueType}）`,
      );
    }
    const seenSys = new Set<string>();
    const terms: UnionTermDecl[] = [];
    for (const term of raw.terms) {
      if ("attach" in term) {
        for (const p of term.attach) {
          const target = resolveDeclPath(rootDecl, p);
          if (target.kind === "terminal") {
            throw new Error(`union attach 子树路径 "${p}" 必须解析到容器/数组声明（${atPath}）`);
          }
        }
        terms.push({ kind: "attach", paths: [...term.attach] });
        continue;
      }
      if ("ban" in term) {
        for (const p of term.ban) {
          const target = resolveDeclPath(rootDecl, p);
          if (target.kind === "terminal" && !isUnionValueType(target.valueType)) {
            throw new Error(
              `union ban 路径 "${p}" 必须解析到列表类型末端或容器/数组/映射子树（${atPath}）`,
            );
          }
        }
        terms.push({ kind: "ban", paths: [...term.ban] });
        continue;
      }
      if (!allowSys) {
        throw new Error(`union sys 项 "${term.sys}" 只允许出现在 character 根（${atPath}）`);
      }
      if (isAbilityListType(valueType)) {
        throw new Error(
          `union sys 项 "${term.sys}" 只服务对象侧 TAG 池（${atPath} 为 ability_list）`,
        );
      }
      if (seenSys.has(term.sys)) {
        throw new Error(`union terms 内 sys 项 "${term.sys}" 重复（${atPath}）`);
      }
      seenSys.add(term.sys);
      terms.push({ kind: "sys", sys: term.sys });
    }
    return { kind: "union", terms };
  }
  if (!isScalarFormulaValueType(valueType)) {
    throw new Error(
      `expr 公式只能挂在 number / string / boolean 末端（${atPath} 为 ${valueType}）`,
    );
  }
  const compiled = compileFormula(raw.expr);
  if (compiled.hasDice) {
    throw new Error(`从动公式不得包含骰子表达式（${atPath}）`);
  }
  const rawBinds = raw.binds ?? {};
  for (const v of compiled.variables) {
    if (!Object.hasOwn(rawBinds, v)) {
      throw new Error(`公式引用了未声明的标识符 "${v}"（${atPath}，表达式：${raw.expr}）`);
    }
  }
  const binds: Record<string, BindDecl> = {};
  for (const [key, bind] of Object.entries(rawBinds)) {
    binds[key] =
      typeof bind === "string"
        ? validatePathBind(key, bind, rootDecl, atPath)
        : validateScanBind(key, bind.scan, rootDecl, atPath, effects);
  }
  return { kind: "expr", expr: compiled.expr, binds, compiled };
}

/**
 * get_buffs 内置算子：复用 scan 求值引擎，按效果规则把 sources 的词条聚合到 base 上。
 * base 相对声明作用域（根或元素结构根）；sources 始终相对属主根，元素作用域内只做
 * 语法预检；target 省略 = 取最近外层 map 的键名，挂载阶段再校验该形态。
 */
function validateGetBuffsSpec(
  raw: Extract<RawFormula, { op: "get_buffs" }>,
  valueType: ValueType,
  rootDecl: DeclNode,
  atPath: string,
  effects: EffectsRegistry | undefined,
  deferSourceCheck: boolean,
): FormulaDecl {
  if (valueType !== "number") {
    throw new Error(`公式 get_buffs 只能挂在 number 末端（${atPath} 为 ${valueType}）`);
  }
  if (effects === undefined) {
    throw new Error(`公式 get_buffs 需要 effects 注册表（${atPath}）`);
  }
  const pattern = raw.pattern ?? "buff";
  const registered = effects.patterns[pattern];
  if (registered === undefined) {
    throw new Error(`公式 get_buffs 引用了未注册的 pattern "${pattern}"（${atPath}）`);
  }
  assertScanRelativePath("get_buffs", raw.base, atPath);
  const baseDecl = resolveDeclPath(rootDecl, raw.base);
  if (baseDecl.kind !== "terminal" || baseDecl.valueType !== "number") {
    throw new Error(`公式 get_buffs 的 base "${raw.base}" 必须解析到 number 末端（${atPath}）`);
  }
  const sources = raw.sources.map((source) =>
    deferSourceCheck
      ? normalizeElementScanSource("get_buffs", source, atPath)
      : normalizeScanSource("get_buffs", source, rootDecl, atPath),
  );
  return {
    kind: "get_buffs",
    buffs: {
      base: raw.base,
      sources,
      pattern,
      ...(raw.target !== undefined ? { target: raw.target } : {}),
      matcher: registered.matcher,
      groupPolicies: effects.groups,
    },
  };
}

/**
 * dice_sum 内置算子：按路径收集并归一化受限骰子表达式。
 * paths 始终相对属主根（world/character），元素作用域内只做语法预检；
 * filter_field 存在而 filter_value 省略时，动态取最近外层 map 的键名，挂载阶段校验。
 */
function validateDiceSumSpec(
  raw: Extract<RawFormula, { op: "dice_sum" }>,
  valueType: ValueType,
  rootDecl: DeclNode,
  atPath: string,
  deferSourceCheck: boolean,
  abilities: AbilitiesRegistry | undefined,
): FormulaDecl {
  if (valueType !== "string") {
    throw new Error(`公式 dice_sum 只能挂在 string 末端（${atPath} 为 ${valueType}）`);
  }
  if (raw.filter_value !== undefined && raw.filter_field === undefined) {
    throw new Error(`公式 dice_sum 的 filter_value 必须与 filter_field 同时使用（${atPath}）`);
  }
  const paths = raw.paths.map((p) => {
    const segs = splitVarPath(p);
    if (segs.length === 0) {
      throw new Error(`公式 dice_sum 的 paths 含空路径（${atPath}）`);
    }
    if (segs[0] === "world" || segs[0] === "characters") {
      throw new Error(`公式 dice_sum 的路径 "${p}" 必须是同根相对路径（${atPath}）`);
    }
    return p;
  });
  const checkFieldPath = (field: string | undefined, label: string): string | undefined => {
    if (field === undefined) return undefined;
    const segs = splitVarPath(field);
    if (segs.length === 0) {
      throw new Error(`公式 dice_sum 的 ${label} 不得为空（${atPath}）`);
    }
    if (segs[0] === "world" || segs[0] === "characters") {
      throw new Error(`公式 dice_sum 的 ${label} "${field}" 必须是相对路径（${atPath}）`);
    }
    if (segs.includes("*")) {
      throw new Error(`公式 dice_sum 的 ${label} "${field}" 不得包含通配段 "*"（${atPath}）`);
    }
    return field;
  };
  const diceField = checkFieldPath(raw.dice_field, "dice_field");
  const abilityField = checkFieldPath(raw.ability_field, "ability_field");
  const filterField = checkFieldPath(raw.filter_field, "filter_field");

  let normalizedAbilities: string[] | undefined;
  if (raw.abilities !== undefined) {
    const seen = new Set<string>();
    normalizedAbilities = [];
    const hasRegistry = abilities !== undefined && Object.keys(abilities.abilities).length > 0;
    for (const item of raw.abilities) {
      const trimmed = item.trim();
      if (trimmed === "") {
        throw new Error(`公式 dice_sum 的 abilities 含空白能力名（${atPath}）`);
      }
      if (hasRegistry && !Object.hasOwn(abilities.abilities, trimmed)) {
        throw new Error(`公式 dice_sum 引用了未注册的能力 "${trimmed}"（${atPath}）`);
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        normalizedAbilities.push(trimmed);
      }
    }
  }

  const diceSum: DiceSumDecl = {
    paths,
    ...(diceField !== undefined ? { diceField } : {}),
    ...(abilityField !== undefined ? { abilityField } : {}),
    ...(normalizedAbilities !== undefined ? { abilities: normalizedAbilities } : {}),
    ...(filterField !== undefined ? { filterField } : {}),
    ...(raw.filter_value !== undefined ? { filterValue: raw.filter_value } : {}),
    includeUnscoped: raw.include_unscoped ?? true,
  };
  if (!deferSourceCheck) {
    assertMountedDiceSum(diceSum, rootDecl, atPath);
  }
  return { kind: "dice_sum", diceSum };
}

/** 已规范化 dice_sum 在属主根下的路径存在性与末端类型校验。 */
function assertMountedDiceSum(decl: DiceSumDecl, ownerRoot: DeclNode, atPath: string): void {
  for (const p of decl.paths) {
    const target = resolveDeclPath(ownerRoot, p);
    if (decl.diceField === undefined) {
      if (target.kind !== "terminal" || (target.valueType !== "string" && target.valueType !== "string_list")) {
        throw new Error(
          `公式 dice_sum 省略 dice_field 时，路径 "${p}" 必须解析到 string 或 string_list 末端（${atPath}）`,
        );
      }
      continue;
    }
    if (target.kind !== "container") {
      throw new Error(
        `公式 dice_sum 指定 dice_field 时，路径 "${p}" 必须解析到容器声明（数组/映射请使用 [*]）（${atPath}）`,
      );
    }
    const diceDecl = resolveDeclPath(target, decl.diceField);
    if (diceDecl.kind !== "terminal" || (diceDecl.valueType !== "string" && diceDecl.valueType !== "string_list")) {
      throw new Error(
        `公式 dice_sum 的 dice_field "${decl.diceField}" 在 "${p}" 下必须解析到 string 或 string_list 末端（${atPath}）`,
      );
    }
    if (decl.abilityField !== undefined) {
      const abilityDecl = resolveDeclPath(target, decl.abilityField);
      if (
        abilityDecl.kind !== "terminal" ||
        (abilityDecl.valueType !== "ability_list" && abilityDecl.valueType !== "string_list")
      ) {
        throw new Error(
          `公式 dice_sum 的 ability_field "${decl.abilityField}" 在 "${p}" 下必须解析到 ability_list 或 string_list 末端（${atPath}）`,
        );
      }
    }
    if (decl.filterField !== undefined) {
      const filterDecl = resolveDeclPath(target, decl.filterField);
      if (filterDecl.kind !== "terminal" || !isScalarFormulaValueType(filterDecl.valueType)) {
        throw new Error(
          `公式 dice_sum 的 filter_field "${decl.filterField}" 在 "${p}" 下必须解析到标量末端（${atPath}）`,
        );
      }
    }
  }
}

/** 同根限定：扫描绑定的 source/base 不得含 world./characters. 前缀。 */
function assertScanRelativePath(key: string, path: string, atPath: string): void {
  const head = splitVarPath(path)[0];
  if (head === "world" || head === "characters") {
    throw new Error(`公式绑定 "${key}" 的 scan 路径 "${path}" 必须是同根相对路径（${atPath}）`);
  }
}

/** 字符串绑定：路径必须解析到标量末端（number / string / boolean）。 */
function validatePathBind(key: string, path: string, rootDecl: DeclNode, atPath: string): BindDecl {
  const target = resolveDeclPath(rootDecl, path);
  if (target.kind !== "terminal" || !isScalarFormulaValueType(target.valueType)) {
    throw new Error(
      `公式绑定 "${key}" 的路径 "${path}" 必须解析到 number / string / boolean 末端（${atPath}）`,
    );
  }
  return { kind: "path", path };
}

/** 扫描来源的 owner 路径 = 源路径去掉最后一段（末端字段的宿主对象）。 */
function scanSourceOwnerPath(sourcePath: string): string {
  const segments = sourcePath.split(".");
  return segments.slice(0, -1).join(".");
}

/** 规范化来源对象：groupBy 存在时 group 恒为 other，缺省 group = other。 */
function scanSourceOf(spec: RawScanSource): ScanSource {
  return {
    path: spec.path,
    group: spec.groupBy === undefined ? (spec.group ?? "other") : "other",
    ...(spec.groupBy !== undefined ? { groupBy: spec.groupBy } : {}),
    ...(spec.groupPrefix !== undefined ? { groupPrefix: spec.groupPrefix } : {}),
  };
}

/** groupBy 语法预检：相对宿主对象的字段路径，不允许通配/下标。 */
function assertScanGroupBySyntax(key: string, groupBy: string | undefined, atPath: string): void {
  if (groupBy === undefined) return;
  if (groupBy.includes("*") || groupBy.includes("[")) {
    throw new Error(`公式绑定 "${key}" 的 scan groupBy "${groupBy}" 不允许通配/下标（${atPath}）`);
  }
}

/** 一条扫描来源在根上的存在性校验：源路径 → string 末端；groupBy → 宿主对象的 string 末端。 */
function assertScanSourceResolvable(
  key: string,
  sourcePath: string,
  groupBy: string | undefined,
  rootDecl: DeclNode,
  atPath: string,
): void {
  assertScanRelativePath(key, sourcePath, atPath);
  const target = resolveDeclPath(rootDecl, sourcePath);
  if (target.kind !== "terminal" || (target.valueType !== "string" && target.valueType !== "string_list")) {
    throw new Error(`公式绑定 "${key}" 的 scan source "${sourcePath}" 必须解析到 string 末端（或 string_list 末端）（${atPath}）`);
  }
  assertScanGroupBySyntax(key, groupBy, atPath);
  if (groupBy === undefined) return;
  const ownerPath = scanSourceOwnerPath(sourcePath);
  let ownerDecl: DeclNode;
  try {
    ownerDecl = ownerPath === "" ? rootDecl : resolveDeclPath(rootDecl, ownerPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `公式绑定 "${key}" 的 scan groupBy 宿主 "${ownerPath}" 不可解析（${atPath}）：${detail}`,
    );
  }
  if (ownerDecl.kind === "terminal") {
    throw new Error(`公式绑定 "${key}" 的 scan groupBy 宿主 "${ownerPath}" 不能是末端（${atPath}）`);
  }
  let groupDecl: DeclNode;
  try {
    groupDecl = resolveDeclPath(ownerDecl, groupBy);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `公式绑定 "${key}" 的 scan groupBy "${groupBy}" 必须解析到宿主对象的 string 末端（${atPath}）：${detail}`,
    );
  }
  if (groupDecl.kind !== "terminal" || groupDecl.valueType !== "string") {
    throw new Error(
      `公式绑定 "${key}" 的 scan groupBy "${groupBy}" 必须解析到宿主对象的 string 末端（${atPath}）`,
    );
  }
}

/** 规范化并校验一条扫描来源（路径存在性在给定根上校验）。 */
function normalizeScanSource(
  key: string,
  raw: RawScanSourceSpec,
  rootDecl: DeclNode,
  atPath: string,
): ScanSource {
  const spec: RawScanSource = typeof raw === "string" ? { path: raw } : raw;
  assertScanSourceResolvable(key, spec.path, spec.groupBy, rootDecl, atPath);
  return scanSourceOf(spec);
}

/** 元素作用域内的扫描来源：只做语法预检并规范化，路径存在性留到挂载根校验。 */
function normalizeElementScanSource(
  key: string,
  raw: RawScanSourceSpec,
  atPath: string,
): ScanSource {
  const spec: RawScanSource = typeof raw === "string" ? { path: raw } : raw;
  assertScanRelativePath(key, spec.path, atPath);
  assertScanGroupBySyntax(key, spec.groupBy, atPath);
  return scanSourceOf(spec);
}

/** 已规范化来源在属主根下的存在性校验（get_buffs 的 sources 固定按属主根解析）。 */
function assertMountedScanSource(
  key: string,
  source: ScanSource,
  ownerRoot: DeclNode,
  atPath: string,
): void {
  assertScanSourceResolvable(key, source.path, source.groupBy, ownerRoot, atPath);
}

/**
 * 扫描绑定：pattern 必须在注册表内；source 逐项解析到 string 末端、base 解析到 number
 * 末端，两者都须同根相对路径；groupBy 相对 owner 且解析到 string 末端；target 只校验
 * 非空（不做模板存在性校验——目标名由规则文本与规则注册表决定）。op 缺省 sum。
 */
function validateScanBind(
  key: string,
  scan: RawScanBind["scan"],
  rootDecl: DeclNode,
  atPath: string,
  effects: EffectsRegistry | undefined,
): BindDecl {
  if (effects === undefined) {
    throw new Error(`公式绑定 "${key}" 的 scan 需要 effects 注册表（${atPath}）`);
  }
  const pattern = effects.patterns[scan.pattern];
  if (pattern === undefined) {
    throw new Error(`公式绑定 "${key}" 的 scan 引用了未注册的 pattern "${scan.pattern}"（${atPath}）`);
  }
  const sources = scan.source.map((source) => normalizeScanSource(key, source, rootDecl, atPath));
  assertScanRelativePath(key, scan.base, atPath);
  const baseDecl = resolveDeclPath(rootDecl, scan.base);
  if (baseDecl.kind !== "terminal" || baseDecl.valueType !== "number") {
    throw new Error(`公式绑定 "${key}" 的 scan base "${scan.base}" 必须解析到 number 末端（${atPath}）`);
  }
  return {
    kind: "scan",
    scan: {
      sources,
      pattern: scan.pattern,
      target: scan.target,
      base: scan.base,
      op: scan.op ?? "sum",
      matcher: pattern.matcher,
      groupPolicies: effects.groups,
    },
  };
}

// ---------------------------------------------------------------------------
// 模板解析
// ---------------------------------------------------------------------------

/** 收集原始子树内全部类型引用名（类型引用图建边用；数组/映射元素 {type} 引用同样建边）。 */
function collectTypeRefs(raw: RawNode, out: string[]): void {
  if (typeof raw === "string") return;
  if ("array" in raw) {
    if ("type" in raw.array) out.push(raw.array.type);
    else for (const child of Object.values(raw.array.children)) collectTypeRefs(child, out);
    return;
  }
  if ("map" in raw) {
    if ("type" in raw.map) out.push(raw.map.type);
    else for (const child of Object.values(raw.map.children)) collectTypeRefs(child, out);
    return;
  }
  if ("children" in raw) {
    for (const child of Object.values(raw.children)) collectTypeRefs(child, out);
  }
}

/** 映射封闭键表校验：非空数组、键名合法、不得重复（声明顺序即语义顺序）；省略 = 开放动态。 */
function validateMapKeys(raw: readonly string[], path: string): string[] {
  if (raw.length === 0) {
    throw new Error(`map 的 keys 不得为空数组（${path}）：省略 keys = 开放动态键，给出则须封闭定键`);
  }
  const seen = new Set<string>();
  for (const key of raw) {
    if (seen.has(key)) throw new Error(`map 的 keys 含重复键 "${key}"（${path}）`);
    seen.add(key);
    assertDynamicKeyName(key, `${path} 的 map keys`);
  }
  return [...raw];
}

/** 类型引用图成环检测（DFS，消息带环路径）；引用未声明类型 = 抛错。直接与间接递归都拒。 */
function checkTypeRefs(types: Record<string, RawNode>): void {
  const refs = new Map<string, string[]>();
  for (const [name, raw] of Object.entries(types)) {
    const list: string[] = [];
    collectTypeRefs(raw, list);
    refs.set(name, list);
  }
  for (const [name, list] of refs) {
    for (const ref of list) {
      if (!Object.hasOwn(types, ref)) {
        throw new Error(`类型 "${name}" 引用了未声明的类型 "${ref}"`);
      }
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (name: string, chain: string[]): void => {
    const s = state.get(name);
    if (s === "done") return;
    if (s === "visiting") {
      const cycle = [...chain.slice(chain.indexOf(name)), name];
      throw new Error(`类型引用成环：${cycle.join(" -> ")}`);
    }
    state.set(name, "visiting");
    for (const ref of refs.get(name) ?? []) visit(ref, [...chain, ref]);
    state.set(name, "done");
  };
  for (const name of refs.keys()) visit(name, [name]);
}

interface ConvertCtx {
  /** 按名取内联后的类型结构（成环已预先拒绝，递归安全）。 */
  resolveType: (name: string) => ContainerDecl;
  /** 待校验公式的末端（解析期暂存原始声明，根建成后再编译）。 */
  pendingFormulas: Array<{ decl: TerminalDecl; spec: RawFormula; path: string }>;
  /** 待校验数值路由的末端（解析期暂存原始规则，根/元素树建成后再校验与成环检测）。 */
  pendingRoutings: Array<{
    decl: TerminalDecl;
    rules: readonly RawValueRouteRule[];
    scopePath: string;
    atPath: string;
  }>;
  /** union sys 项是否放行（仅 character 根；world 根与 types 结构别名一律拒）。 */
  allowSys: boolean;
  /** 数值规则注册表（scan 绑定编译用；无 scan 的模板可缺省）。 */
  effects?: EffectsRegistry | undefined;
  /** 能力注册表（dice_sum.abilities 校验用；可缺省）。 */
  abilities?: AbilitiesRegistry | undefined;
}

function convertNode(raw: RawNode, ctx: ConvertCtx, path: string, scopePath = ""): DeclNode {
  if (typeof raw === "string") {
    return { kind: "terminal", valueType: raw };
  }
  if ("map" in raw) {
    // 键值映射：元素结构与数组同口径（{type} 引用内联 / {children} 内联子根），
    // 内联元素的 formula 以元素结构根为基准校验；可选封闭键表 keys。
    let element: ContainerDecl;
    if ("type" in raw.map) {
      element = ctx.resolveType(raw.map.type);
    } else {
      const pending: ConvertCtx["pendingFormulas"] = [];
      const pendingRoutings: ConvertCtx["pendingRoutings"] = [];
      const converted = convertNode(
        { children: raw.map.children },
        { ...ctx, pendingFormulas: pending, pendingRoutings },
        `${path}[*]`,
        "",
      );
      if (converted.kind !== "container") {
        throw new Error(`map 元素必须是对象结构（${path}）`);
      }
      element = converted;
      // 元素作用域：get_buffs/dice_sum 的源路径固定按属主根解析，路径存在性留到挂载后校验
      compilePendingFormulas(element, pending, ctx.allowSys, ctx.effects, true, ctx.abilities);
      compilePendingRoutings(element, pendingRoutings, `${path}[*]`);
    }
    const node: MapDecl = {
      kind: "map",
      element,
      ...("type" in raw.map ? { typeName: raw.map.type } : {}),
      ...(raw.map.keys !== undefined ? { keys: validateMapKeys(raw.map.keys, path) } : {}),
    };
    if (raw.required === true) node.required = true;
    if (raw.secondary === true) node.secondary = true;
    if (raw.active_when !== undefined) {
      node.activeWhen = assertValidActiveWhen(raw.active_when, path || "<根>");
    }
    return node;
  }
  if ("array" in raw) {
    if ((raw.maxItems === undefined) !== (raw.overflow === undefined)) {
      throw new Error(`数组容量 maxItems 与 overflow 必须同时提供（${path}）`);
    }
    let node: ArrayDecl;
    if ("type" in raw.array) {
      node = { kind: "array", element: ctx.resolveType(raw.array.type), typeName: raw.array.type };
    } else {
      // 内联元素结构：作为独立子根转换（内部 formula 以元素结构根为基准校验）
      const pending: ConvertCtx["pendingFormulas"] = [];
      const pendingRoutings: ConvertCtx["pendingRoutings"] = [];
      const element = convertNode(
        { children: raw.array.children },
        { ...ctx, pendingFormulas: pending, pendingRoutings },
        `${path}[*]`,
        "",
      );
      if (element.kind !== "container") {
        throw new Error(`数组元素必须是对象结构（${path}）`);
      }
      compilePendingFormulas(element, pending, ctx.allowSys, ctx.effects, true, ctx.abilities);
      compilePendingRoutings(element, pendingRoutings, `${path}[*]`);
      node = { kind: "array", element };
    }
    if (raw.required === true) node.required = true;
    if (raw.secondary === true) node.secondary = true;
    if (raw.maxItems !== undefined) node.maxItems = raw.maxItems;
    if (raw.overflow !== undefined) node.overflow = raw.overflow;
    if (raw.active_when !== undefined) {
      node.activeWhen = assertValidActiveWhen(raw.active_when, path || "<根>");
    }
    if (raw.category === true) {
      if (path.includes("[*]")) {
        throw new Error(`分类数组不得嵌套在数组元素结构内（${path}）`);
      }
      const categoryDecl = node.element.children["category"];
      if (
        categoryDecl === undefined ||
        categoryDecl.kind !== "terminal" ||
        categoryDecl.valueType !== "string"
      ) {
        throw new Error(`分类数组的元素结构根必须直接声明 string 末端 "category"（${path}）`);
      }
      node.category = path.split(".").at(-1) ?? "";
    }
    return node;
  }
  if ("children" in raw) {
    const children: Record<string, DeclNode> = {};
    for (const [key, child] of Object.entries(raw.children)) {
      if (RESERVED_CHILD_KEYS.has(key)) {
        throw new Error(`容器子键名 "${key}" 为保留名（${path}）`);
      }
      if (key.includes("[") || key.includes("]")) {
        throw new Error(`容器子键名 "${key}" 不得含 "[" / "]"（与下标语法冲突）（${path}）`);
      }
      if (key.includes(".")) {
        throw new Error(`容器子键名 "${key}" 不得含 "."（与路径分段冲突）（${path}）`);
      }
      children[key] = convertNode(
        child,
        ctx,
        path === "" ? key : `${path}.${key}`,
        scopePath === "" ? key : `${scopePath}.${key}`,
      );
    }
    const node: ContainerDecl = { kind: "container", children };
    if (raw.required === true) node.required = true;
    if (raw.secondary === true) node.secondary = true;
    if (raw.active_when !== undefined) {
      node.activeWhen = assertValidActiveWhen(raw.active_when, path || "<根>");
    }
    return node;
  }
  const decl: TerminalDecl = { kind: "terminal", valueType: raw.valueType };
  if (raw.required === true) decl.required = true;
  if (raw.secondary === true) decl.secondary = true;
  if (raw.formula !== undefined) {
    ctx.pendingFormulas.push({ decl, spec: raw.formula, path });
  }
  if (raw.routing !== undefined) {
    ctx.pendingRoutings.push({ decl, rules: raw.routing, scopePath, atPath: path });
  }
  return decl;
}

/**
 * 编译根下全部待校验公式并回填末端声明；deferSourceCheck = 元素作用域（内联元素结构 /
 * types），get_buffs 的 sources 路径存在性延后到挂载根校验。
 */
function compilePendingFormulas(
  root: DeclNode,
  pending: ConvertCtx["pendingFormulas"],
  allowSys: boolean,
  effects: EffectsRegistry | undefined,
  deferSourceCheck = false,
  abilities?: AbilitiesRegistry,
): void {
  for (const { decl, spec, path } of pending) {
    decl.formula = validateFormulaSpec(
      spec,
      decl.valueType,
      root,
      path || "<根>",
      allowSys,
      effects,
      deferSourceCheck,
      abilities,
    );
  }
}

/** 校验并编译作用域内全部待校验数值路由，并做静态成环检测。 */
function compilePendingRoutings(
  root: DeclNode,
  pending: ConvertCtx["pendingRoutings"],
  scopeLabel: string,
): void {
  if (pending.length === 0) return;
  const entries: Array<{ sourcePath: string; rules: readonly ValueRouteRule[] }> = [];
  for (const item of pending) {
    if (item.rules.length === 0) {
      if (item.decl.valueType !== "number" || item.decl.formula !== undefined) {
        throw new Error(`数值路由只能挂在非从动的 number 末端声明上（${item.atPath}）`);
      }
      continue;
    }
    const compiled = item.rules.map((raw) =>
      validateValueRouteRule(raw, item.decl, item.scopePath, root, item.atPath),
    );
    item.decl.routing = compiled;
    entries.push({ sourcePath: item.scopePath, rules: compiled });
  }
  if (entries.length > 0) {
    validateRoutingGraph(entries, scopeLabel);
  }
}

// ---------------------------------------------------------------------------
// 系统声明分支并入：深拷贝防共享变异 + 框架策略表标记存在性
// ---------------------------------------------------------------------------

/** 声明节点深拷贝（系统分支常量并入模板前复制，required 标记不得回写模块常量）。 */
function cloneDeclNode(decl: DeclNode): DeclNode {
  if (decl.kind === "terminal") {
    return decl.routing === undefined
      ? { ...decl }
      : { ...decl, routing: decl.routing.map((rule) => ({ ...rule })) };
  }
  if (decl.kind === "array" || decl.kind === "map") {
    return { ...decl, element: cloneDeclNode(decl.element) as ContainerDecl };
  }
  const children: Record<string, DeclNode> = {};
  for (const [key, child] of Object.entries(decl.children)) children[key] = cloneDeclNode(child);
  return { ...decl, children };
}

/**
 * 深拷贝一棵声明树并逐层打上只读投影标记：容器/数组/映射/末端全部 projectionOnly，
 * 并清除 required（投影节点不参与实例存在性校验——它们不落盘）。数组与映射递归进入
 * 元素结构。用于把 world.time 的整棵声明（clock 与作者分叉）挂进 character 根，使角色
 * 公式与 TAG condition 能按根内相对路径绑定 time.*，同时绝对路径解析拒绝该分支。
 */
function cloneAsProjectionOnly(decl: DeclNode): DeclNode {
  let projection: DeclNode;
  if (decl.kind === "terminal") {
    projection = { ...decl, projectionOnly: true };
    delete projection.routing;
  } else if (decl.kind === "array" || decl.kind === "map") {
    projection = { ...decl, element: cloneAsProjectionOnly(decl.element) as ContainerDecl, projectionOnly: true };
  } else {
    const children: Record<string, DeclNode> = {};
    for (const [key, child] of Object.entries(decl.children)) children[key] = cloneAsProjectionOnly(child);
    projection = { ...decl, children, projectionOnly: true };
  }
  delete projection.required;
  return projection;
}

// ---------------------------------------------------------------------------
// 动作管线声明补充：动作数组元素类型缺少的管线字段按默认声明补齐
// ---------------------------------------------------------------------------

function actionTerminal(valueType: ValueType): TerminalDecl {
  return { kind: "terminal", valueType };
}

function actionContainer(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

function actionArray(element: ContainerDecl): ArrayDecl {
  return { kind: "array", element };
}

/** 单个动作操作声明（覆盖全部操作变体；status = 系统持续效果条目结构 + 施加期 stackMode 参数）。 */
function actionOpDeclNode(): ContainerDecl {
  const applyStatusDecl = cloneDeclNode(SYSTEM_CHAR_TYPES["status_effect"]!) as ContainerDecl;
  applyStatusDecl.children["stackMode"] = actionTerminal("string");
  return actionContainer({
    kind: actionTerminal("string"),
    path: actionTerminal("string"),
    op: actionTerminal("string"),
    expr: actionTerminal("string"),
    from: actionTerminal("string"),
    to: actionTerminal("string"),
    preserve_tags: actionTerminal("boolean"),
    as_ref: actionTerminal("boolean"),
    overflow: actionTerminal("string"),
    target: actionTerminal("string"),
    status: applyStatusDecl,
    status_id: actionTerminal("string"),
    status_name: actionTerminal("string"),
    tag: actionTerminal("string"),
    text: actionTerminal("string"),
    idempotent_key: actionTerminal("string"),
  });
}

/** 单个动作阶段的声明结构。 */
function actionStageElementNode(): ContainerDecl {
  return actionContainer({
    id: actionTerminal("string"),
    scope: actionTerminal("string"),
    vars: actionArray(actionContainer({ name: actionTerminal("string"), expr: actionTerminal("string") })),
    gate: actionTerminal("string"),
    ops: actionArray(actionOpDeclNode()),
    on_fail: actionContainer({
      ops: actionArray(actionOpDeclNode()),
      notice: actionTerminal("string"),
      stop: actionTerminal("boolean"),
    }),
    notice: actionTerminal("string"),
  });
}

/** 动作定义的可选管线字段默认声明（只补作者未显式声明的键）。 */
function actionPipelineFieldNodes(): Record<string, DeclNode> {
  return {
    required_abilities: actionTerminal("ability_list"),
    target_alive: actionTerminal("string"),
    consumes_action_slot: actionTerminal("boolean"),
    requires_target: actionTerminal("boolean"),
    selectors: actionArray(
      actionContainer({
        name: actionTerminal("string"),
        source: actionTerminal("string"),
        filter: actionTerminal("string"),
        label_path: actionTerminal("string"),
        key_path: actionTerminal("string"),
        filter_by_tags: actionTerminal("boolean"),
        required: actionTerminal("boolean"),
      }),
    ),
    stages: actionArray(actionStageElementNode()),
  };
}

/** 补齐单个操作声明容器缺少的字段（status 使用系统持续效果结构）。 */
function ensureActionOpDeclComplete(decl: ContainerDecl): void {
  const defaults = actionOpDeclNode().children;
  for (const [key, node] of Object.entries(defaults)) {
    if (Object.hasOwn(decl.children, key)) continue;
    decl.children[key] = node;
  }
}

/** 补齐动作阶段元素结构缺少的字段（并递归补齐 ops / on_fail.ops 的操作声明）。 */
function ensureActionStageDeclComplete(stageDecl: ContainerDecl): void {
  const defaults = actionStageElementNode().children;
  for (const [key, node] of Object.entries(defaults)) {
    if (Object.hasOwn(stageDecl.children, key)) continue;
    stageDecl.children[key] = node;
  }
  const ops = stageDecl.children["ops"];
  if (ops !== undefined && ops.kind === "array") ensureActionOpDeclComplete(ops.element);
  const onFail = stageDecl.children["on_fail"];
  if (onFail !== undefined && onFail.kind === "container") {
    const failDefaults = actionStageElementNode().children["on_fail"]!;
    if (failDefaults.kind === "container") {
      for (const [key, node] of Object.entries(failDefaults.children)) {
        if (Object.hasOwn(onFail.children, key)) continue;
        onFail.children[key] = node;
      }
    }
    const failOps = onFail.children["ops"];
    if (failOps !== undefined && failOps.kind === "array") ensureActionOpDeclComplete(failOps.element);
  }
}

/**
 * 为 world.actions / character.actions 的元素结构补入默认动作管线字段：只补作者未
 * 显式声明的键，不覆盖既有声明，也不改动系统保留类型；已声明的 stages 元素结构同样
 * 按需补齐缺失的 stage / op 字段。
 */
function augmentActionPipelineDeclarations(root: DeclNode): void {
  if (root.kind !== "container") return;
  const actions = root.children["actions"];
  if (actions === undefined || actions.kind !== "array") return;
  const element = actions.element;
  const defaults = actionPipelineFieldNodes();
  for (const [key, node] of Object.entries(defaults)) {
    if (Object.hasOwn(element.children, key)) continue;
    element.children[key] = node;
  }
  const stages = element.children["stages"];
  if (stages !== undefined && stages.kind === "array") {
    ensureActionStageDeclComplete(stages.element);
  }
}

/**
 * 系统声明与作者声明的递归深合并：系统子键顺序在前，作者新增子键按原序附后。
 * 系统末端不得被作者重复声明或改型（系统字段走专用通道）；系统沿途容器/数组必须
 * 保持原形态，只在元素结构内继续合并，作者的新增字段就是这棵树的扩展位。
 */
function mergeSystemChildren(
  systemChildren: Readonly<Record<string, DeclNode>>,
  authorChildren: Readonly<Record<string, DeclNode>>,
  rootLabel: string,
  pathPrefix: string,
): Record<string, DeclNode> {
  const merged: Record<string, DeclNode> = {};
  for (const [key, sysNode] of Object.entries(systemChildren)) {
    const path = pathPrefix === "" ? key : `${pathPrefix}.${key}`;
    merged[key] = mergeSystemNode(sysNode, authorChildren[key], rootLabel, path);
  }
  for (const [key, authorNode] of Object.entries(authorChildren)) {
    if (Object.hasOwn(systemChildren, key)) continue;
    merged[key] = authorNode;
  }
  return merged;
}

function mergeSystemNode(
  sysNode: DeclNode,
  authorNode: DeclNode | undefined,
  rootLabel: string,
  fullPath: string,
): DeclNode {
  if (authorNode === undefined) return cloneDeclNode(sysNode);
  if (sysNode.kind === "terminal") {
    throw new Error(
      `${rootLabel} 根声明 "${fullPath}" 与系统声明分支同名冲突（系统末端不得重复声明或改型）`,
    );
  }
  if (sysNode.kind === "container") {
    if (authorNode.kind !== "container") {
      throw new Error(
        `${rootLabel} 根的系统沿途容器 "${fullPath}" 必须保持容器形态（不得改型为末端/数组/映射）`,
      );
    }
    const merged: ContainerDecl = {
      kind: "container",
      children: mergeSystemChildren(sysNode.children, authorNode.children, rootLabel, fullPath),
    };
    if (sysNode.projectionOnly === true || authorNode.projectionOnly === true) merged.projectionOnly = true;
    if (sysNode.required === true || authorNode.required === true) merged.required = true;
    if (sysNode.secondary === true || authorNode.secondary === true) merged.secondary = true;
    const activeWhen = authorNode.activeWhen ?? sysNode.activeWhen;
    if (activeWhen !== undefined) merged.activeWhen = activeWhen;
    return merged;
  }
  if (sysNode.kind === "array") {
    if (authorNode.kind !== "array") {
      throw new Error(
        `${rootLabel} 根的系统沿途数组 "${fullPath}" 必须保持结构化数组形态（不得改型为末端/容器/映射）`,
      );
    }
    const element: ContainerDecl = {
      kind: "container",
      children: mergeSystemChildren(
        sysNode.element.children,
        authorNode.element.children,
        rootLabel,
        `${fullPath}[*]`,
      ),
    };
    if (sysNode.element.projectionOnly === true || authorNode.element.projectionOnly === true) {
      element.projectionOnly = true;
    }
    const elementActiveWhen = authorNode.element.activeWhen ?? sysNode.element.activeWhen;
    if (elementActiveWhen !== undefined) element.activeWhen = elementActiveWhen;
    const merged: ArrayDecl = { kind: "array", element };
    const typeName = authorNode.typeName ?? sysNode.typeName;
    if (typeName !== undefined) merged.typeName = typeName;
    const category = authorNode.category ?? sysNode.category;
    if (category !== undefined) merged.category = category;
    const maxItems = authorNode.maxItems ?? sysNode.maxItems;
    if (maxItems !== undefined) merged.maxItems = maxItems;
    const overflow = authorNode.overflow ?? sysNode.overflow;
    if (overflow !== undefined) merged.overflow = overflow;
    const activeWhen = authorNode.activeWhen ?? sysNode.activeWhen;
    if (activeWhen !== undefined) merged.activeWhen = activeWhen;
    if (sysNode.projectionOnly === true || authorNode.projectionOnly === true) merged.projectionOnly = true;
    if (sysNode.required === true || authorNode.required === true) merged.required = true;
    if (sysNode.secondary === true || authorNode.secondary === true) merged.secondary = true;
    return merged;
  }
  if (sysNode.kind === "map") {
    if (authorNode.kind !== "map") {
      throw new Error(
        `${rootLabel} 根的系统沿途映射 "${fullPath}" 必须保持键值映射形态（不得改型为末端/容器/数组）`,
      );
    }
    const element: ContainerDecl = {
      kind: "container",
      children: mergeSystemChildren(
        sysNode.element.children,
        authorNode.element.children,
        rootLabel,
        `${fullPath}[*]`,
      ),
    };
    if (sysNode.element.projectionOnly === true || authorNode.element.projectionOnly === true) {
      element.projectionOnly = true;
    }
    const elementActiveWhen = authorNode.element.activeWhen ?? sysNode.element.activeWhen;
    if (elementActiveWhen !== undefined) element.activeWhen = elementActiveWhen;
    const typeName = authorNode.typeName ?? sysNode.typeName;
    const keys = authorNode.keys ?? sysNode.keys;
    const activeWhen = authorNode.activeWhen ?? sysNode.activeWhen;
    const merged: MapDecl = {
      kind: "map",
      element,
      ...(typeName !== undefined ? { typeName } : {}),
      ...(keys !== undefined ? { keys } : {}),
      ...(activeWhen !== undefined ? { activeWhen } : {}),
      ...(sysNode.projectionOnly === true || authorNode.projectionOnly === true ? { projectionOnly: true } : {}),
      ...(sysNode.required === true || authorNode.required === true ? { required: true } : {}),
      ...(sysNode.secondary === true || authorNode.secondary === true ? { secondary: true } : {}),
    };
    return merged;
  }
  // 防御性兜底：未知节点形态
  throw new Error(`${rootLabel} 根的系统分支 "${fullPath}" 形态不匹配`);
}

/** 递归收集所有作者声明的 value_route 槽位路径（排除顶层系统 routes 与 statuses）。 */
function collectRouteSlots(root: ContainerDecl, isCharacterRoot: boolean): readonly string[] {
  const slots: string[] = [];
  const walk = (decl: DeclNode, path: string): void => {
    if (decl.projectionOnly === true) return;
    if (decl.kind === "terminal") return;
    if (decl.kind === "array" || decl.kind === "map") {
      if (decl.typeName === "value_route") {
        slots.push(path);
        return;
      }
      walk(decl.element, `${path}[*]`);
      return;
    }
    for (const [key, child] of Object.entries(decl.children)) {
      if (path === "") {
        if (key === "routes" || (isCharacterRoot && key === "statuses")) continue;
      }
      walk(child, path === "" ? key : `${path}.${key}`);
    }
  };
  walk(root, "");
  return slots;
}

/** 框架策略表里声明为「必须有」的路径 → 编译后声明树标记 required。 */
function markRequiredPaths(root: ContainerDecl, table: Readonly<Record<string, { presence: string }>>): void {
  for (const [path, policy] of Object.entries(table)) {
    if (policy.presence !== "required") continue;
    let cur: DeclNode = root;
    for (const seg of path.split(".")) {
      if (cur.kind === "array" || cur.kind === "map") {
        cur = cur.element;
      }
      if (cur.kind !== "container") {
        throw new Error(`策略路径穿过非容器节点：${path}（段 "${seg}"）`);
      }
      const next: DeclNode | undefined = cur.children[seg];
      if (next === undefined) {
        throw new Error(`未知策略路径：${path}（缺 "${seg}"）`);
      }
      cur = next;
    }
    cur.required = true;
  }
}

/**
 * 递归收集一个根内全部分类数组：分类名 = 数组键名，path = 根内点分路径。
 * 分类数组出现在数组元素结构内（路径含 `[*]`，含经 types 内联的情形）= 拒装；
 * 同一根内同名分类数组 = 歧义拒装（消息给出两个路径）。
 */
function collectCategoryArrays(
  node: DeclNode,
  path: string,
  out: Map<string, CategoryArrayEntry>,
  rootLabel: string,
): void {
  if (node.kind === "terminal") return;
  if (node.kind === "array" || node.kind === "map") {
    if (node.kind === "array" && node.category !== undefined) {
      if (path.includes("[*]")) {
        throw new Error(`分类数组不得嵌套在数组元素结构内（${rootLabel}.${path}）`);
      }
      const prior = out.get(node.category);
      if (prior !== undefined) {
        throw new Error(
          `分类数组同名歧义："${node.category}" 同时声明于 ${rootLabel}.${prior.path} 与 ${rootLabel}.${path}`,
        );
      }
      out.set(node.category, { name: node.category, path, decl: node });
    }
    collectCategoryArrays(node.element, `${path}[*]`, out, rootLabel);
    return;
  }
  for (const [key, child] of Object.entries(node.children)) {
    collectCategoryArrays(child, path === "" ? key : `${path}.${key}`, out, rootLabel);
  }
}

/**
 * 挂载后校验 get_buffs：遍历整棵属主根，省略 target 只允许出现在 map 元素结构内（当前
 * 键名在求值时动态解析）；sources 一律按属主根解析——元素作用域编译时只做了语法预检，
 * 路径存在性在这里统一收口。
 */
function validateMountedGetBuffs(
  ownerRoot: DeclNode,
  node: DeclNode,
  path: string,
  hasEnclosingMap: boolean,
  rootLabel: string,
): void {
  if (node.kind === "terminal") {
    const formula = node.formula;
    if (formula?.kind !== "get_buffs") return;
    const at = path === "" ? rootLabel : `${rootLabel}.${path}`;
    if (formula.buffs.target === undefined && !hasEnclosingMap) {
      throw new Error(`公式 get_buffs 省略 target 时只能声明在 map 元素结构内（${at}）`);
    }
    for (const source of formula.buffs.sources) {
      assertMountedScanSource("get_buffs", source, ownerRoot, at);
    }
    return;
  }
  if (node.kind === "array" || node.kind === "map") {
    validateMountedGetBuffs(
      ownerRoot,
      node.element,
      `${path}[*]`,
      node.kind === "map" ? true : hasEnclosingMap,
      rootLabel,
    );
    return;
  }
  for (const [key, child] of Object.entries(node.children)) {
    validateMountedGetBuffs(ownerRoot, child, path === "" ? key : `${path}.${key}`, hasEnclosingMap, rootLabel);
  }
}

/**
 * 挂载后校验 dice_sum：遍历整棵属主根，filter_field 存在而 filter_value 省略只允许出现在
 * map 元素结构内（当前键名在求值时动态解析）；paths 一律按属主根解析并校验字段类型。
 */
function validateMountedDiceSums(
  ownerRoot: DeclNode,
  node: DeclNode,
  path: string,
  hasEnclosingMap: boolean,
  rootLabel: string,
): void {
  if (node.kind === "terminal") {
    const formula = node.formula;
    if (formula?.kind !== "dice_sum") return;
    const at = path === "" ? rootLabel : `${rootLabel}.${path}`;
    if (
      formula.diceSum.filterField !== undefined &&
      formula.diceSum.filterValue === undefined &&
      !hasEnclosingMap
    ) {
      throw new Error(
        `公式 dice_sum 指定 filter_field 且省略 filter_value 时只能声明在 map 元素结构内（${at}）`,
      );
    }
    assertMountedDiceSum(formula.diceSum, ownerRoot, at);
    return;
  }
  if (node.kind === "array" || node.kind === "map") {
    validateMountedDiceSums(
      ownerRoot,
      node.element,
      `${path}[*]`,
      node.kind === "map" ? true : hasEnclosingMap,
      rootLabel,
    );
    return;
  }
  for (const [key, child] of Object.entries(node.children)) {
    validateMountedDiceSums(ownerRoot, child, path === "" ? key : `${path}.${key}`, hasEnclosingMap, rootLabel);
  }
}

/**
 * 解析并校验变量模板：zod 形状校验 + 语义校验（类型引用可解析且无环、类型只能是
 * {children} 结构别名、容器子键保留名、公式闭包/路径校验、character 根保留名规则）。
 * effects = 数值规则注册表（含 scan 绑定的模板必需；不含 scan 时缺省即可）；
 * abilities = 能力注册表（含 dice_sum.abilities 且注册表非空时校验能力已登记）。任何违规 =
 * 抛错拒装。
 */
export function parseVarsTemplate(
  raw: unknown,
  effects?: EffectsRegistry,
  abilities?: AbilitiesRegistry,
): VarsTemplate {
  const parsed = TemplateRootSchema.parse(raw);
  const rawTypes = parsed.types ?? {};
  checkTypeRefs(rawTypes);

  // 类型别名按需转换并内联（memo；无环保证递归终止）
  const typeDecls = new Map<string, ContainerDecl>();
  const resolveType = (name: string): ContainerDecl => {
    const hit = typeDecls.get(name);
    if (hit !== undefined) return hit;
    const rawType = rawTypes[name];
    if (rawType === undefined) {
      const sysType = SYSTEM_CHAR_TYPES[name];
      if (sysType !== undefined) {
        const cloned = cloneDeclNode(sysType) as ContainerDecl;
        typeDecls.set(name, cloned);
        return cloned;
      }
      throw new Error(`引用了未声明的类型 "${name}"`);
    }
    const pending: ConvertCtx["pendingFormulas"] = [];
    const pendingRoutings: ConvertCtx["pendingRoutings"] = [];
    const decl = convertNode(
      rawType,
      { resolveType, pendingFormulas: pending, pendingRoutings, allowSys: false, effects, abilities },
      name,
      "",
    );
    if (decl.kind !== "container") {
      throw new Error(`类型 "${name}" 必须是 {children} 结构别名`);
    }
    typeDecls.set(name, decl);
    // 类型 = 元素结构根作用域：get_buffs/dice_sum 的源路径在挂载后按属主根校验
    compilePendingFormulas(decl, pending, false, effects, true, abilities);
    compilePendingRoutings(decl, pendingRoutings, `types.${name}`);
    return decl;
  };

  const worldPending: ConvertCtx["pendingFormulas"] = [];
  const worldPendingRoutings: ConvertCtx["pendingRoutings"] = [];
  const worldAuthor = convertNode(
    parsed.world,
    { resolveType, pendingFormulas: worldPending, pendingRoutings: worldPendingRoutings, allowSys: false, effects, abilities },
    "world",
    "",
  );
  if (worldAuthor.kind !== "container") {
    throw new Error("world 根必须是容器节点");
  }
  // world 根系统声明分支深合并（time 容器：唯一系统时间末端 clock；系统末端不得重声明，
  // 作者可在 time 容器下追加扩展分叉）
  const world: ContainerDecl = {
    kind: "container",
    children: mergeSystemChildren(SYSTEM_WORLD_CHILDREN, worldAuthor.children, "world", ""),
  };
  // 作者公式在深合并之后按合并根编译（可绑系统时钟末端与作者分叉）
  compilePendingFormulas(world, worldPending, false, effects, false, abilities);
  compilePendingRoutings(world, worldPendingRoutings, "world");
  const worldRouteSlots = collectRouteSlots(world, false);
  augmentActionPipelineDeclarations(world);
  markRequiredPaths(world, WORLD_FIELD_POLICY);
  validateMountedGetBuffs(world, world, "", false, "world");
  validateMountedDiceSums(world, world, "", false, "world");

  const charPending: ConvertCtx["pendingFormulas"] = [];
  const charPendingRoutings: ConvertCtx["pendingRoutings"] = [];
  const characterAuthor = convertNode(
    parsed.character,
    { resolveType, pendingFormulas: charPending, pendingRoutings: charPendingRoutings, allowSys: true, effects, abilities },
    "character",
    "",
  );
  if (characterAuthor.kind !== "container") {
    throw new Error("character 根必须是容器节点");
  }

  // 系统声明分支深合并（系统末端不得重声明；沿途容器/数组接受作者扩展字段）；world.time
  // 的整棵声明（clock 与作者分叉）以只读投影分支并入（不进作者实例子树：实例/存储不含它）
  if (Object.hasOwn(characterAuthor.children, "time")) {
    throw new Error(`character 根声明 "time" 与只读时间投影同名冲突`);
  }
  const mergedCharacterChildren = mergeSystemChildren(
    SYSTEM_CHAR_CHILDREN,
    characterAuthor.children,
    "character",
    "",
  );
  const characterChildren: Record<string, DeclNode> = {};
  for (const key of Object.keys(SYSTEM_CHAR_CHILDREN)) {
    const decl = mergedCharacterChildren[key];
    if (decl !== undefined) characterChildren[key] = decl;
  }
  const worldTimeDecl = world.children["time"];
  characterChildren["time"] = worldTimeDecl === undefined ? { kind: "container", projectionOnly: true, children: {} } : cloneAsProjectionOnly(worldTimeDecl);
  for (const [key, decl] of Object.entries(mergedCharacterChildren)) {
    if (Object.hasOwn(SYSTEM_CHAR_CHILDREN, key)) continue;
    characterChildren[key] = decl;
  }
  const character: ContainerDecl = { kind: "container", children: characterChildren };
  const characterRouteSlots = collectRouteSlots(character, true);
  augmentActionPipelineDeclarations(character);
  // 作者公式按合并后的声明根编译（可绑系统字段与只读 time.*；同根相对、不跨根）
  compilePendingFormulas(character, charPending, true, effects, false, abilities);
  compilePendingRoutings(character, charPendingRoutings, "character");

  // character 根保留名：attachtags/has_tag 必备（对象侧纯名池：正向附加 / 从动有效池），
  // removetags 可选（负向移除）；内容侧 tags/detags 不占业务键名（全容器统一保留的隐藏槽）
  const attachtags = characterAuthor.children["attachtags"];
  if (
    attachtags === undefined ||
    attachtags.kind !== "terminal" ||
    !isObjectTagListType(attachtags.valueType) ||
    attachtags.formula !== undefined
  ) {
    throw new Error(`character 根必须声明 attachtags 为无 formula 的 tag_object_list（或 string_list）末端`);
  }
  const hasTag = characterAuthor.children["has_tag"];
  if (
    hasTag === undefined ||
    hasTag.kind !== "terminal" ||
    !isObjectTagListType(hasTag.valueType) ||
    hasTag.formula?.kind !== "union"
  ) {
    throw new Error(`character 根必须声明 has_tag 为 union 公式的 tag_object_list（或 string_list）末端`);
  }
  const removetags = characterAuthor.children["removetags"];
  if (
    removetags !== undefined &&
    (removetags.kind !== "terminal" ||
      !isObjectTagListType(removetags.valueType) ||
      removetags.formula !== undefined)
  ) {
    throw new Error(`character 根的 removetags 必须是无 formula 的 tag_object_list（或 string_list）末端`);
  }
  // 能力体系保留名（均可选）：attachabilities / removeabilities = 无 formula 的能力名
  // 正向/负向池；has_abilities = 有效持有池（普通 ability_list 末端，或 union 从动池）
  for (const key of ["attachabilities", "removeabilities"] as const) {
    const decl = characterAuthor.children[key];
    if (
      decl !== undefined &&
      (decl.kind !== "terminal" ||
        !isAbilityListType(decl.valueType) ||
        decl.formula !== undefined)
    ) {
      throw new Error(`character 根的 ${key} 必须是无 formula 的 ability_list 末端`);
    }
  }
  const hasAbilities = characterAuthor.children["has_abilities"];
  if (
    hasAbilities !== undefined &&
    (hasAbilities.kind !== "terminal" ||
      !isAbilityListType(hasAbilities.valueType) ||
      (hasAbilities.formula !== undefined && hasAbilities.formula.kind !== "union"))
  ) {
    throw new Error(`character 根的 has_abilities 必须是 ability_list 末端（可挂 union 从动公式）`);
  }
  // 作者实例子树（实例 normalize 的声明基准）：系统容器/数组保留（作者扩展字段与元素
  // 结构在其中），系统末端与只读 time 不接受实例。在框架策略标记存在性之前复制：系统
  // 存在性只属于合并根，作者实例子树只带作者声明的 required
  const characterVarsChildren: Record<string, DeclNode> = {};
  for (const [key, decl] of Object.entries(character.children)) {
    if (key === "time") continue;
    if (isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, key)) continue;
    characterVarsChildren[key] = cloneDeclNode(decl);
  }
  const characterVars: ContainerDecl = { kind: "container", children: characterVarsChildren };

  markRequiredPaths(character, CHARACTER_FIELD_POLICY);
  validateMountedGetBuffs(character, character, "", false, "character");
  validateMountedDiceSums(character, character, "", false, "character");

  const types: Record<string, ContainerDecl> = {};
  for (const sysType of Object.keys(SYSTEM_CHAR_TYPES)) {
    if (Object.hasOwn(rawTypes, sysType)) {
      throw new Error(`类型 "${sysType}" 与系统声明分支类型同名冲突`);
    }
  }
  for (const name of Object.keys(rawTypes)) types[name] = resolveType(name);

  // 类型只能作为数组元素结构使用：其中任何分类数组都等价于嵌套在数组元素内，拒装
  for (const [name, decl] of Object.entries(types)) {
    collectCategoryArrays(decl, `${name}[*]`, new Map(), "types");
  }

  const worldCategories = new Map<string, CategoryArrayEntry>();
  collectCategoryArrays(world, "", worldCategories, "world");
  const characterCategories = new Map<string, CategoryArrayEntry>();
  collectCategoryArrays(character, "", characterCategories, "character");

  let swarmScale: SwarmScaleConfig | undefined;
  if (parsed.swarm_scale !== undefined) {
    if (parsed.swarm_scale.kind === "formula") {
      const compiled = compileFormula(parsed.swarm_scale.expr);
      if (compiled.hasDice) {
        throw new Error(`swarm_scale 公式不得含骰子表达式（${parsed.swarm_scale.expr}）`);
      }
      const extraVars = compiled.variables.filter((v) => v !== "count");
      if (extraVars.length > 0) {
        throw new Error(`swarm_scale 公式仅允许引用变量 count（实为 ${extraVars.join(", ")}）`);
      }
      swarmScale = { kind: "formula", expr: parsed.swarm_scale.expr, compiled };
    } else {
      swarmScale = {
        kind: "table",
        values: [...parsed.swarm_scale.values],
        ...(parsed.swarm_scale.overflow !== undefined ? { overflow: parsed.swarm_scale.overflow } : {}),
      };
    }
  }

  return {
    world,
    character,
    characterVars,
    types: { ...SYSTEM_CHAR_TYPES, ...types },
    categories: { world: worldCategories, character: characterCategories },
    routeSlots: { world: worldRouteSlots, character: characterRouteSlots },
    timeUnits: resolveTimeUnits(parsed.timeUnits as Partial<TimeUnitsConfig> | undefined),
    ...(swarmScale !== undefined ? { swarmScale } : {}),
    resolve: (root, dottedPath) => resolveDeclPath(root === "world" ? world : character, dottedPath),
  };
}

/** 计算集群效能倍率（缺省配置恒为 1；count <= 0 返回 0；线性外推下限 0）。 */
export function computeSwarmMultiplier(count: number, scale?: SwarmScaleConfig): number {
  if (scale === undefined) return 1;
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (scale.kind === "table") {
    const idx = Math.floor(count);
    if (idx <= 0) return 0;
    if (idx <= scale.values.length) return scale.values[idx - 1]!;
    const overflow = scale.overflow ?? "clamp";
    const last = scale.values[scale.values.length - 1]!;
    if (overflow === "clamp") return last;
    const step = scale.values.length >= 2 ? last - scale.values[scale.values.length - 2]! : 0;
    return Math.max(0, last + (idx - scale.values.length) * step);
  }
  const compiled = scale.compiled ?? compileFormula(scale.expr);
  if (compiled.hasDice) {
    throw new Error(`swarm_scale 公式不得含骰子表达式（${scale.expr}）`);
  }
  const extraVars = compiled.variables.filter((v) => v !== "count");
  if (extraVars.length > 0) {
    throw new Error(`swarm_scale 公式仅允许引用变量 count（实为 ${extraVars.join(", ")}）`);
  }
  const raw = compiled.evaluate({ count });
  return Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

// ---------------------------------------------------------------------------
// TAG 附加文件（vars-tags.json）
// ---------------------------------------------------------------------------

/** 附加条目原始形状：非空自由 TAG 名字符串，或 `{ category }` 开放类别引用（strict 保证）。 */
export type AttachTagEntry = string | { category: string };

const AttachTagEntrySchema: z.ZodType<AttachTagEntry> = z.union([
  z.string().min(1),
  z.object({ category: z.string().min(1) }).strict(),
]);

/** 数组/映射元素结构的细粒度附加：子键对应模板元素结构的子键。 */
export interface VarsTagsElement {
  children?: Record<string, VarsTagsNode> | undefined;
}

/**
 * 附加文件节点：{tags?, detags?, extend_tags?, children?} 或 {tags?, detags?, extend_tags?, array|map, element?}。
 * tags = DNF 渠道链二维数组（元素为自由 TAG 名或 `{ category }`），detags = 链内摘除门槛列表，
 * extend_tags = 就地扩链规则（简写字典或规则数组，when 禁引系统全知）；
 * array/map = 元素类型名（内联元素为 "*"），element.children
 * 可按元素结构的子字段细粒度挂载。容器节点无 array/map；数组与映射节点不带 children
 * （动态键/实例键不可在声明期枚举，整型级联由读取期继承完成）。
 */
export interface VarsTagsNode {
  tags?: AttachTagEntry[][] | undefined;
  detags?: string[] | undefined;
  extend_tags?: TagExtendInput | undefined;
  children?: Record<string, VarsTagsNode> | undefined;
  array?: string | undefined;
  map?: string | undefined;
  element?: VarsTagsElement | undefined;
}

const VarsTagsNodeSchema: z.ZodType<VarsTagsNode> = z.lazy(() => {
  const elementSchema = z
    .object({ children: z.record(z.string(), VarsTagsNodeSchema).optional() })
    .strict();
  const tagsField = z.array(z.array(AttachTagEntrySchema)).optional();
  const detagsField = z.array(z.string().min(1)).optional();
  const extendField = TagExtendInputSchema.optional();
  return z.union([
    z
      .object({
        tags: tagsField,
        detags: detagsField,
        extend_tags: extendField,
        array: z.string().min(1),
        element: elementSchema.optional(),
      })
      .strict(),
    z
      .object({
        tags: tagsField,
        detags: detagsField,
        extend_tags: extendField,
        map: z.string().min(1),
        element: elementSchema.optional(),
      })
      .strict(),
    z
      .object({
        tags: tagsField,
        detags: detagsField,
        extend_tags: extendField,
        children: z.record(z.string(), VarsTagsNodeSchema).optional(),
      })
      .strict(),
  ]);
});

/** 元素子字段路径拼接（`a[*]` / `a[*].name`；根层无前缀）。 */
function attachChildPath(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

/** 数组/映射节点的 element.children 对拍（每个子键须命中元素结构的子键）。 */
function checkElementIsomorphic(element: VarsTagsElement, decl: ContainerDecl, at: string): void {
  for (const [key, child] of Object.entries(element.children ?? {})) {
    const childDecl = decl.children[key];
    const path = `${at}.${key}`;
    if (childDecl === undefined) {
      throw new Error(`TAG 附加文件路径 "${path}" 在模板元素结构中不存在`);
    }
    checkIsomorphic(child, childDecl, path);
  }
}

/** 同构校验：附加文件每条路径必须在模板中存在且容器/数组/映射/末端位置对应。 */
function checkIsomorphic(node: VarsTagsNode, decl: DeclNode, path: string): void {
  const at = path === "" ? "<根>" : path;
  if (decl.kind === "terminal") {
    if (
      node.children !== undefined ||
      node.array !== undefined ||
      node.map !== undefined ||
      node.element !== undefined
    ) {
      throw new Error(`TAG 附加文件路径 "${at}" 在模板中为末端，不得带 children/array/map/element`);
    }
    return;
  }
  if (decl.kind === "array") {
    if (node.array === undefined) {
      throw new Error(`TAG 附加文件路径 "${at}" 在模板中为结构化数组，整型挂载须带 array 键`);
    }
    const expected = decl.typeName ?? "*";
    if (node.array !== expected) {
      throw new Error(`TAG 附加文件路径 "${at}" 的 array "${node.array}" 与模板元素结构 "${expected}" 不符`);
    }
    if (node.children !== undefined) {
      throw new Error(`TAG 附加文件路径 "${at}" 是结构化数组，不得带 children（细粒度挂载走 element.children）`);
    }
    if (node.element !== undefined) checkElementIsomorphic(node.element, decl.element, `${at}[*]`);
    return;
  }
  if (decl.kind === "map") {
    if (node.map === undefined) {
      throw new Error(`TAG 附加文件路径 "${at}" 在模板中为键值映射，整型挂载须带 map 键`);
    }
    const expected = decl.typeName ?? "*";
    if (node.map !== expected) {
      throw new Error(`TAG 附加文件路径 "${at}" 的 map "${node.map}" 与模板元素结构 "${expected}" 不符`);
    }
    if (node.children !== undefined) {
      throw new Error(`TAG 附加文件路径 "${at}" 是键值映射，不得带 children（细粒度挂载走 element.children）`);
    }
    if (node.element !== undefined) checkElementIsomorphic(node.element, decl.element, `${at}[*]`);
    return;
  }
  if (node.array !== undefined || node.map !== undefined || node.element !== undefined) {
    throw new Error(`TAG 附加文件路径 "${at}" 在模板中为普通容器，不得带 array/map/element`);
  }
  for (const [key, child] of Object.entries(node.children ?? {})) {
    const childDecl = decl.children[key];
    const childPath = attachChildPath(path, key);
    if (childDecl === undefined) {
      throw new Error(`TAG 附加文件路径 "${childPath}" 在模板中不存在`);
    }
    checkIsomorphic(child, childDecl, childPath);
  }
}

/** 解析 TAG 附加文件（对拍单个模板根；world/character 根分别调用）。 */
export function parseVarsTags(raw: unknown, template: DeclNode): VarsTagsNode {
  const node = VarsTagsNodeSchema.parse(raw);
  checkIsomorphic(node, template, "");
  return node;
}

export interface ResolveAttachTagsOptions {
  /** 开放类别集合（调用方注入；category 条目必须命中） */
  categories: ReadonlySet<string>;
  /** cid 类别分发目标（character 根解析时传入；world 根不传，遇 cid 条目报错） */
  ownerCid?: string | undefined;
}

/** 单层附加解析结果：DNF 渠道链、链内摘除门槛与就地扩链规则分槽保留。 */
export interface ResolvedAttachLayer {
  tags: TagChains;
  detags: string[];
  extend_tags: TagExtendRule[];
}

/**
 * 按节点路径解析附加层（根 `""`、容器 `a.b`、数组/映射节点 `a`、元素 `a[*]`、
 * 元素子字段 `a[*].name`）：每层保留自己的 {tags, detags, extend_tags}，不提前打平——读取期
 * 才能自顶向下按层子集合并、剥离并收集扩链规则。
 * 路径与读取期投影遍历同形：数组/映射整型挂载记在数组/映射节点自身路径上，
 * 元素级细粒度挂载记在 `a[*].子键`。
 */
export function resolveAttachLayers(
  varsTags: VarsTagsNode,
  template: DeclNode,
  opts: ResolveAttachTagsOptions,
): Map<string, ResolvedAttachLayer> {
  const result = new Map<string, ResolvedAttachLayer>();

  const entryToTag = (entry: AttachTagEntry, path: string): string => {
    if (typeof entry === "string") return entry;
    if (!opts.categories.has(entry.category)) {
      throw new Error(`未知 TAG 类别 "${entry.category}"（路径 "${path === "" ? "<根>" : path}"）`);
    }
    if (entry.category === "cid") {
      if (opts.ownerCid === undefined) {
        throw new Error(`cid 类附加条目需要属主 cid（路径 "${path === "" ? "<根>" : path}"）`);
      }
      return opts.ownerCid;
    }
    return entry.category;
  };

  const put = (path: string, node: VarsTagsNode): void => {
    const tags =
      node.tags !== undefined
        ? normalizeTagChains(node.tags.map((chain) => chain.map((entry) => entryToTag(entry, path))))
        : [];
    const detags = mergeUniqueStrings([], node.detags ?? []);
    const extendTags = node.extend_tags !== undefined ? normalizeTagExtend(node.extend_tags) : [];
    if (tags.length === 0 && detags.length === 0 && extendTags.length === 0) return;
    const layer = result.get(path) ?? { tags: [], detags: [], extend_tags: [] };
    if (tags.length > 0) {
      layer.tags = mergeTagChainsSubset(layer.tags, tags);
    }
    if (detags.length > 0) {
      layer.detags = mergeUniqueStrings(layer.detags, detags);
    }
    if (extendTags.length > 0) {
      layer.extend_tags = [...layer.extend_tags, ...extendTags];
    }
    result.set(path, layer);
  };

  const walk = (node: VarsTagsNode, decl: DeclNode, path: string): void => {
    put(path, node);
    if (decl.kind === "terminal") return;
    if (decl.kind === "array" || decl.kind === "map") {
      for (const [key, childNode] of Object.entries(node.element?.children ?? {})) {
        const childDecl = decl.element.children[key];
        if (childDecl === undefined) continue; // 同构校验已拒绝，防御性跳过
        walk(childNode, childDecl, `${path}[*].${key}`);
      }
      return;
    }
    for (const [key, childNode] of Object.entries(node.children ?? {})) {
      const childDecl = decl.children[key];
      if (childDecl === undefined) continue; // 同构校验已拒绝，防御性跳过
      walk(childNode, childDecl, attachChildPath(path, key));
    }
  };

  walk(varsTags, template, "");
  return result;
}

/** 字符串列表去重保序合并（拒绝空串）。 */
function mergeUniqueStrings(base: readonly string[], extra: readonly string[]): string[] {
  if (extra.length === 0) return [...base];
  const seen = new Set(base);
  const out = [...base];
  for (const item of extra) {
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 把附加条目解析为 末端路径 → 最终有效 DNF 渠道链（读取期一次性打平的兼容入口）：
 * 自顶向下按层启用子集吞并合并 `tags` 并扣除 `detags`（系统全知记号恒不可被剥离），
 * 沿路径收集 `extend_tags` 并在末端统一应用；数组/映射层路径以 `[*]` 占位。
 */
export function resolveAttachTags(
  varsTags: VarsTagsNode,
  template: DeclNode,
  opts: ResolveAttachTagsOptions,
): Map<string, TagChains> {
  const layers = resolveAttachLayers(varsTags, template, opts);
  const result = new Map<string, TagChains>();
  const walk = (
    decl: DeclNode,
    path: string,
    inheritedChains: TagChains,
    inheritedExtend: readonly TagExtendRule[],
  ): void => {
    const layer = layers.get(path);
    const nextChains = applyTagDelta(inheritedChains, layer?.tags, layer?.detags, undefined, {
      subsetMerge: true,
    });
    const nextExtend =
      layer?.extend_tags?.length ? [...inheritedExtend, ...layer.extend_tags] : inheritedExtend;
    if (decl.kind === "terminal") {
      const effective = nextExtend.length > 0 ? applyTagExtend(nextChains, nextExtend) : nextChains;
      if (effective.length > 0) result.set(path, effective);
      return;
    }
    if (decl.kind === "array" || decl.kind === "map") {
      walk(decl.element, `${path}[*]`, nextChains, nextExtend);
      return;
    }
    for (const [key, childDecl] of Object.entries(decl.children)) {
      walk(childDecl, attachChildPath(path, key), nextChains, nextExtend);
    }
  };
  walk(template, "", [], []);
  return result;
}
