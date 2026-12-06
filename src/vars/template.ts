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
 * 末端可带 formula：{expr, binds?} = 数值公式（compileFormula 编译 + 变量闭包校验，
 * binds 值 = 同根模板路径（须解析到 number 末端）或 scan 绑定（{scan: {source, pattern,
 * target, base, op?}}：source 逐项解析到 string 末端、base 解析到 number 末端，pattern
 * 指向世界包 effects.json 的数值规则注册表——含 scan 的模板必须有注册表才能解析）；
 * {op: "union", terms} =
 * 内置算子（terms = 非空项数组，按序并集、按名去重先取者胜；项 = {attach: paths}
 * ——自身 attachtags ∪ 各子树路径下全部 attachtags 末端值，paths = 同根模板路径、
 * 须解析到容器/数组声明，空数组 = 仅自身 attachtags——或 {sys: "cid"|"location"|"channel"}
 * ——读属主角色系统字段，只允许出现在 character 根，terms 内不得重复）；
 * {op: "get_buffs", base, sources, pattern?, target?} = 数值聚合算子（按 effects.json
 * 规则扫描 sources 词条，与 scan 绑定同一求值引擎：base 相对声明作用域、sources 始终
 * 相对属主根，target 省略 = 取最近外层 map 的键名）。expr 只允许挂在 number 末端，
 * union 只允许挂在 string_list 末端，get_buffs 只允许挂在 number 末端。数组/映射内联元素
 * 内的 formula 以元素结构根为基准声明（与 types 类型内 formula 同口径；types 为
 * 双根共享结构别名，sys 项一律拒）。
 *
 * character 根保留名：attachtags（普通 string_list 末端，无 formula；对象侧 TAG 纯名
 * 集合）与 tags（string_list 末端，formula 必须是 union）。world 根无要求。
 *
 * 系统声明分支（src/vars/systemChar.ts，代码持有常量）：解析时并入 character 根
 * （relations 的系统类型 relation 并入 types），与世界作者声明同名 = 拒装（冲突
 * 报错带名）。另并入只读 time 求值投影声明（time.{y,m,d,h,min}，值来自 world.time，
 * 不落盘、不可写），作者公式的 binds 因此可绑系统字段与 time.*。模板暴露两个
 * character 视图：character = 并入后的完整根（路径解析/公式绑定/附加文件对拍/投影用），
 * characterVars = 世界作者声明子树（实例 normalize 用，系统分支键与 time 不接受实例）。
 *
 * TAG 附加文件（vars-tags.json）与模板同构：节点 = {tags?, children?} 或
 * {tags?, array} / {tags?, map}（数组与映射整型挂载：元素类型名，内联元素为 "*"），TagEntry =
 * {name, level} | {category, level}（恰居其一，level ∈ 1-7 整数）。parseVarsTags 做
 * 同构校验（每条路径须在模板中存在且容器/数组/映射/末端位置对应）；resolveAttachTags 把条目
 * 解析为 末端路径 → {name, level}[]：节点级条目扇出到其下全部末端（数组与映射层路径以
 * `[*]` 占位），末端级条目只挂本末端。tags 只存在于末端——数组/映射节点与元素对象
 * 自身没有挂载位，指向它们的条目一律扇出到末端。{category} 条目：category 须在
 * 调用方注入的开放类别集合内；cid 类按属主分发（提供 ownerCid → {name: ownerCid}，
 * 未提供 = 报错，world 根解析不传 ownerCid），其余类别归一化为类别名记号。
 */
import { z } from "zod";
import { compileFormula, type CompiledFormula } from "../shared/formula.js";
import { SCAN_OPS, type EffectGroupPolicy, type EffectsRegistry, type ScanOp } from "./effects.js";
import { SYSTEM_CHAR_CHILDREN, SYSTEM_CHAR_DECL_KEYS, SYSTEM_CHAR_TYPES, CHARACTER_FIELD_POLICY } from "./systemChar.js";
import { READONLY_TIME_DECL, SYSTEM_WORLD_CHILDREN, SYSTEM_WORLD_KEYS, WORLD_FIELD_POLICY } from "./systemWorld.js";

// ---------------------------------------------------------------------------
// 声明树类型（编译产物）
// ---------------------------------------------------------------------------

/** 末端值类型封闭集（number_list = 有限数数组，与 string_list 同为扁平数组末端）。 */
export const VALUE_TYPES = ["number", "string", "boolean", "number_list", "string_list", "tag_list"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** 单条 TAG 挂载：{TAG 名, 等级 1-7}。 */
export interface TagMount {
  name: string;
  level: number;
}

/** union 算子项：attach = 自身 attachtags ∪ 各子树路径下全部 attachtags 末端值；sys = 属主角色系统字段。 */
export type UnionTermDecl =
  | { kind: "attach"; paths: readonly string[] }
  | { kind: "sys"; sys: "cid" | "location" | "channel" | "upgradable" | "has_bonus" };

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

/** 编译后的公式声明（判别联合）。 */
export type FormulaDecl =
  | { kind: "expr"; expr: string; binds: Record<string, BindDecl>; compiled: CompiledFormula }
  | { kind: "union"; terms: readonly UnionTermDecl[] }
  | { kind: "get_buffs"; buffs: GetBuffsDecl };

export interface TerminalDecl {
  kind: "terminal";
  valueType: ValueType;
  formula?: FormulaDecl | undefined;
  /** 必须有（缺失 = 装配/续档/直编拒绝）；缺省 = 可缺。 */
  required?: boolean | undefined;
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
  /** 必须有（空容器合法）。 */
  required?: boolean | undefined;
  /** 只读求值投影节点（同 TerminalDecl.projectionOnly）。 */
  projectionOnly?: boolean | undefined;
}

/**
 * 数组容量溢出策略（只在按分类插入时消费）：
 * - `evict-oldest`：确定性淘汰下标 0（数组顺序即时间序）后追加；
 * - `reject`：满容量即拒绝；
 * - `confirm-evict-oldest`：请玩家确认后淘汰下标 0 并追加；
 * - `choose-victim`：请玩家指定被淘汰下标，新元素追加到末尾；
 * - `choose-replace`：请玩家指定下标，新元素原地替换该位。
 * 后三种是交互策略，无 UI（未提供决策）时确定性兜底为淘汰下标 0 并追加。
 */
export const ARRAY_OVERFLOW_POLICIES = [
  "evict-oldest",
  "reject",
  "confirm-evict-oldest",
  "choose-victim",
  "choose-replace",
] as const;
export type ArrayOverflowPolicy = (typeof ARRAY_OVERFLOW_POLICIES)[number];

/** 需要玩家决策的溢出策略（无 UI 时由确定性兜底淘汰下标 0）。 */
export type InteractiveOverflowPolicy = "confirm-evict-oldest" | "choose-victim" | "choose-replace";

/** 判定溢出策略是否需要玩家决策。 */
export function isInteractiveOverflowPolicy(p: ArrayOverflowPolicy): p is InteractiveOverflowPolicy {
  return p === "confirm-evict-oldest" || p === "choose-victim" || p === "choose-replace";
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
  /** 必须有（空数组合法）。 */
  required?: boolean | undefined;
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
  /** 必须有（空对象合法）。 */
  required?: boolean | undefined;
  /** 只读求值投影节点（同 TerminalDecl.projectionOnly）。 */
  projectionOnly?: boolean | undefined;
}

export type DeclNode = TerminalDecl | ContainerDecl | ArrayDecl | MapDecl;

/** 编译后的变量模板。 */
export interface VarsTemplate {
  readonly world: ContainerDecl;
  /**
   * 并入系统声明分支与只读 time 投影声明后的完整 character 根（路径解析/公式绑定/
   * 附加文件对拍/投影求值用）。time 分支只供求值作用域（不落盘、不可写）。
   */
  readonly character: ContainerDecl;
  /** 世界作者声明的 character 子树（实例 normalize 用；系统分支与只读 time 不接受实例）。 */
  readonly characterVars: ContainerDecl;
  readonly types: Readonly<Record<string, ContainerDecl>>;
  /** 分类数组注册表：分类名（= 数组键名）→ 注册项；world 与 character 各自独立解析。 */
  readonly categories: {
    readonly world: ReadonlyMap<string, CategoryArrayEntry>;
    readonly character: ReadonlyMap<string, CategoryArrayEntry>;
  };
  /** 按根名 + 根内点分路径取声明节点（不可解析/穿越末端 = 抛错）。 */
  resolve(root: "world" | "character", dottedPath: string): DeclNode;
}

// ---------------------------------------------------------------------------
// 路径标记化（`键[数字]` / `键[*]` → 段序列；数字/`*` 段 = 数组层下标）
// ---------------------------------------------------------------------------

const SEG_RE = /^([^[\]]+?)(?:\[(\d+|\*)\])?$/;

/**
 * 路径拆段：`characters.C1001.items[0].name` → ["characters","C1001","items","0","name"]；
 * `items[*].name` → ["items","*","name"]。裸 `[…]` 段（无键）与非法括号 = 抛错。
 */
export function splitVarPath(path: string): string[] {
  const out: string[] = [];
  for (const raw of path.split(".")) {
    const m = SEG_RE.exec(raw);
    if (m === null) {
      throw new Error(`路径 "${path}" 含非法段 "${raw}"（下标语法：键[数字] / 键[*]）`);
    }
    out.push(m[1]!);
    if (m[2] !== undefined) out.push(m[2]);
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
 * character 根 = 最小保留名声明（attachtags 普通 string_list 末端 + tags union 从动池，
 * terms = 自身/子树 attachtags ∪ cid/location/channel 系统字段常驻项）。
 */
export const EMPTY_VARS_TEMPLATE: unknown = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      tags: {
        valueType: "string_list",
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

/** union 算子原始项：{attach: 子树路径数组} | {sys: 系统字段名}。 */
export type RawUnionTerm = { attach: string[] } | { sys: SysTermName };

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
    };

/** 数组/映射元素声明：{type} 引用 types 结构别名 / {children} 内联对象结构（元素根不得又是数组/映射——schema 无对应键保证）。 */
type RawElement = { type: string } | { children: Record<string, RawNode> };

/** 映射元素声明 = 元素结构 + 可选封闭键表（keys 与元素结构同层收口）。 */
type RawMapElement =
  | { type: string; keys?: string[] | undefined }
  | { children: Record<string, RawNode>; keys?: string[] | undefined };

type RawNode =
  | ValueType
  | { valueType: ValueType; formula?: RawFormula | undefined; required?: true | undefined }
  | { children: Record<string, RawNode>; required?: true | undefined }
  | {
      array: RawElement;
      required?: true | undefined;
      /** 字面量 true：数组名注册为分类（false/字符串一律拒绝）。 */
      category?: true | undefined;
      maxItems?: number | undefined;
      overflow?: ArrayOverflowPolicy | undefined;
    }
  | {
      map: RawMapElement;
      required?: true | undefined;
    };

const UnionTermSchema: z.ZodType<RawUnionTerm> = z.union([
  z.object({ attach: z.array(z.string().min(1)) }).strict(),
  z.object({ sys: z.enum(SYS_TERM_NAMES) }).strict(),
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

const FormulaSpecSchema: z.ZodType<RawFormula> = z.union([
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
]);

const RequiredFlagSchema = z.literal(true).optional();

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
        formula: FormulaSpecSchema.optional(),
        required: RequiredFlagSchema,
      })
      .strict(),
    z
      .object({
        children: z.record(z.string(), NodeSchema),
        required: RequiredFlagSchema,
      })
      .strict(),
    z
      .object({
        array: RawElementSchema,
        required: RequiredFlagSchema,
        category: z.literal(true).optional(),
        maxItems: z.number().int().positive().optional(),
        overflow: z.enum(ARRAY_OVERFLOW_POLICIES).optional(),
      })
      .strict(),
    z
      .object({
        map: RawMapElementSchema,
        required: RequiredFlagSchema,
      })
      .strict(),
  ]),
);

const TemplateRootSchema = z
  .object({
    world: NodeSchema,
    character: NodeSchema,
    types: z.record(z.string(), NodeSchema).optional(),
  })
  .strict();

/** 容器子键保留名（消除实例简写二义性；character 根的保留名 tags 是唯一豁免）。 */
const RESERVED_CHILD_KEYS = new Set(["value", "tags", "formula"]);

/**
 * 映射动态键名合法性：非空、非保留名（value/tags/formula）、不含 `.` / `[` / `]`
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
    `字典动态键名 "${key}" 非法（${at}）：不得为空 / 保留名 value、tags、formula / "*" / 纯数字 / 含 "." "[" "]"`,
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
          `路径 "${pathText}" 的映射键名 "${segment.key}" 非法（第 ${at} 段；不得为保留名 value、tags、formula）`,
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
 * 校验并编译一份原始公式声明：expr = 编译 + 闭包校验（引用标识符 ⊆ binds 键集）
 * + binds 逐项校验（字符串 = 同根路径且指向 number 末端；scan = pattern 必须命中
 * effects 注册表、source 逐项指向 string 末端、base 指向 number 末端、source/base
 * 均须同根相对路径，target 只要求非空）；union = 逐 term 校验（attach 路径可解析且指向
 * 容器/数组声明；sys 项须 allowSys（仅 character 根）且 terms 内不得重复）；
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
): FormulaDecl {
  if ("op" in raw) {
    if (raw.op === "get_buffs") {
      return validateGetBuffsSpec(raw, valueType, rootDecl, atPath, effects, deferSourceCheck);
    }
    if (valueType !== "string_list") {
      throw new Error(`公式 union 只能挂在 string_list 末端（${atPath} 为 ${valueType}）`);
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
      if (!allowSys) {
        throw new Error(`union sys 项 "${term.sys}" 只允许出现在 character 根（${atPath}）`);
      }
      if (seenSys.has(term.sys)) {
        throw new Error(`union terms 内 sys 项 "${term.sys}" 重复（${atPath}）`);
      }
      seenSys.add(term.sys);
      terms.push({ kind: "sys", sys: term.sys });
    }
    return { kind: "union", terms };
  }
  if (valueType !== "number") {
    throw new Error(`数值公式只能挂在 number 末端（${atPath} 为 ${valueType}）`);
  }
  const compiled = compileFormula(raw.expr);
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

/** 同根限定：扫描绑定的 source/base 不得含 world./characters. 前缀。 */
function assertScanRelativePath(key: string, path: string, atPath: string): void {
  const head = splitVarPath(path)[0];
  if (head === "world" || head === "characters") {
    throw new Error(`公式绑定 "${key}" 的 scan 路径 "${path}" 必须是同根相对路径（${atPath}）`);
  }
}

/** 字符串绑定：路径必须解析到 number 末端。 */
function validatePathBind(key: string, path: string, rootDecl: DeclNode, atPath: string): BindDecl {
  const target = resolveDeclPath(rootDecl, path);
  if (target.kind !== "terminal" || target.valueType !== "number") {
    throw new Error(`公式绑定 "${key}" 的路径 "${path}" 必须解析到 number 末端（${atPath}）`);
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
  if (target.kind !== "terminal" || target.valueType !== "string") {
    throw new Error(`公式绑定 "${key}" 的 scan source "${sourcePath}" 必须解析到 string 末端（${atPath}）`);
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
  /** union sys 项是否放行（仅 character 根；world 根与 types 结构别名一律拒）。 */
  allowSys: boolean;
  /** 数值规则注册表（scan 绑定编译用；无 scan 的模板可缺省）。 */
  effects?: EffectsRegistry | undefined;
}

function convertNode(raw: RawNode, ctx: ConvertCtx, path: string, allowTagsChild = false): DeclNode {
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
      const converted = convertNode(
        { children: raw.map.children },
        { ...ctx, pendingFormulas: pending },
        `${path}[*]`,
      );
      if (converted.kind !== "container") {
        throw new Error(`map 元素必须是对象结构（${path}）`);
      }
      element = converted;
      // 元素作用域：get_buffs 的 sources 固定按属主根解析，路径存在性留到挂载后校验
      compilePendingFormulas(element, pending, ctx.allowSys, ctx.effects, true);
    }
    const node: MapDecl = {
      kind: "map",
      element,
      ...("type" in raw.map ? { typeName: raw.map.type } : {}),
      ...(raw.map.keys !== undefined ? { keys: validateMapKeys(raw.map.keys, path) } : {}),
    };
    if (raw.required === true) node.required = true;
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
      const element = convertNode({ children: raw.array.children }, { ...ctx, pendingFormulas: pending }, `${path}[*]`);
      if (element.kind !== "container") {
        throw new Error(`数组元素必须是对象结构（${path}）`);
      }
      compilePendingFormulas(element, pending, ctx.allowSys, ctx.effects, true);
      node = { kind: "array", element };
    }
    if (raw.required === true) node.required = true;
    if (raw.maxItems !== undefined) node.maxItems = raw.maxItems;
    if (raw.overflow !== undefined) node.overflow = raw.overflow;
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
      if (RESERVED_CHILD_KEYS.has(key) && !(allowTagsChild && key === "tags")) {
        throw new Error(`容器子键名 "${key}" 为保留名（${path}）`);
      }
      if (key.includes("[") || key.includes("]")) {
        throw new Error(`容器子键名 "${key}" 不得含 "[" / "]"（与下标语法冲突）（${path}）`);
      }
      if (key.includes(".")) {
        throw new Error(`容器子键名 "${key}" 不得含 "."（与路径分段冲突）（${path}）`);
      }
      children[key] = convertNode(child, ctx, path === "" ? key : `${path}.${key}`);
    }
    const node: ContainerDecl = { kind: "container", children };
    if (raw.required === true) node.required = true;
    return node;
  }
  const decl: TerminalDecl = { kind: "terminal", valueType: raw.valueType };
  if (raw.required === true) decl.required = true;
  if (raw.formula !== undefined) {
    ctx.pendingFormulas.push({ decl, spec: raw.formula, path });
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
    );
  }
}

// ---------------------------------------------------------------------------
// 系统声明分支并入：深拷贝防共享变异 + 框架策略表标记存在性
// ---------------------------------------------------------------------------

/** 声明节点深拷贝（系统分支常量并入模板前复制，required 标记不得回写模块常量）。 */
function cloneDeclNode(decl: DeclNode): DeclNode {
  if (decl.kind === "terminal") return { ...decl };
  if (decl.kind === "array" || decl.kind === "map") {
    return { ...decl, element: cloneDeclNode(decl.element) as ContainerDecl };
  }
  const children: Record<string, DeclNode> = {};
  for (const [key, child] of Object.entries(decl.children)) children[key] = cloneDeclNode(child);
  return { ...decl, children };
}

/** 框架策略表里声明为「必须有」的路径 → 编译后声明树标记 required。 */
function markRequiredPaths(root: ContainerDecl, table: Readonly<Record<string, { presence: string }>>): void {
  for (const [path, policy] of Object.entries(table)) {
    if (policy.presence !== "required") continue;
    resolveDeclPath(root, path).required = true;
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
 * 解析并校验变量模板：zod 形状校验 + 语义校验（类型引用可解析且无环、类型只能是
 * {children} 结构别名、容器子键保留名、公式闭包/路径校验、character 根保留名规则）。
 * effects = 数值规则注册表（含 scan 绑定的模板必需；不含 scan 时缺省即可）。任何违规 =
 * 抛错拒装。
 */
export function parseVarsTemplate(raw: unknown, effects?: EffectsRegistry): VarsTemplate {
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
      throw new Error(`引用了未声明的类型 "${name}"`);
    }
    const pending: ConvertCtx["pendingFormulas"] = [];
    const decl = convertNode(rawType, { resolveType, pendingFormulas: pending, allowSys: false, effects }, name);
    if (decl.kind !== "container") {
      throw new Error(`类型 "${name}" 必须是 {children} 结构别名`);
    }
    typeDecls.set(name, decl);
    // 类型 = 元素结构根作用域：get_buffs 的 sources 在挂载后按属主根校验
    compilePendingFormulas(decl, pending, false, effects, true);
    return decl;
  };

  const worldPending: ConvertCtx["pendingFormulas"] = [];
  const worldAuthor = convertNode(parsed.world, { resolveType, pendingFormulas: worldPending, allowSys: false, effects }, "world");
  if (worldAuthor.kind !== "container") {
    throw new Error("world 根必须是容器节点");
  }
  compilePendingFormulas(worldAuthor, worldPending, false, effects);
  // world 根系统声明分支并入（time 容器：时间锚 + 时段表；同名 = 拒装，冲突报错带名）
  for (const key of SYSTEM_WORLD_KEYS) {
    if (Object.hasOwn(worldAuthor.children, key)) {
      throw new Error(`world 根声明 "${key}" 与系统声明分支同名冲突`);
    }
  }
  const systemWorldChildren: Record<string, DeclNode> = {};
  for (const [key, decl] of Object.entries(SYSTEM_WORLD_CHILDREN)) systemWorldChildren[key] = cloneDeclNode(decl);
  const world: ContainerDecl = {
    kind: "container",
    children: { ...systemWorldChildren, ...worldAuthor.children },
  };
  markRequiredPaths(world, WORLD_FIELD_POLICY);
  validateMountedGetBuffs(world, world, "", false, "world");

  const charPending: ConvertCtx["pendingFormulas"] = [];
  const characterVars = convertNode(parsed.character, { resolveType, pendingFormulas: charPending, allowSys: true, effects }, "character", true);
  if (characterVars.kind !== "container") {
    throw new Error("character 根必须是容器节点");
  }

  // 系统声明分支并入（与世界作者声明同名 = 拒装，冲突报错带名）；只读 time 投影分支
  // 同表并入（不进 characterVars：实例/存储不含它）
  for (const key of SYSTEM_CHAR_DECL_KEYS) {
    if (Object.hasOwn(characterVars.children, key)) {
      throw new Error(`character 根声明 "${key}" 与系统声明分支同名冲突`);
    }
  }
  if (Object.hasOwn(characterVars.children, "time")) {
    throw new Error(`character 根声明 "time" 与只读时间投影同名冲突`);
  }
  const systemCharacterChildren: Record<string, DeclNode> = {};
  for (const [key, decl] of Object.entries(SYSTEM_CHAR_CHILDREN)) systemCharacterChildren[key] = cloneDeclNode(decl);
  const character: ContainerDecl = {
    kind: "container",
    children: {
      ...systemCharacterChildren,
      time: cloneDeclNode(READONLY_TIME_DECL),
      ...characterVars.children,
    },
  };
  // 作者公式按合并后的声明根编译（可绑系统字段与只读 time.*；同根相对、不跨根）
  compilePendingFormulas(character, charPending, true, effects);

  // character 根保留名：attachtags = 普通 string_list 末端；tags = union 从动末端
  const attachtags = characterVars.children["attachtags"];
  if (
    attachtags === undefined ||
    attachtags.kind !== "terminal" ||
    attachtags.valueType !== "string_list" ||
    attachtags.formula !== undefined
  ) {
    throw new Error(`character 根必须声明 attachtags 为无 formula 的 string_list 末端`);
  }
  const tags = characterVars.children["tags"];
  if (
    tags === undefined ||
    tags.kind !== "terminal" ||
    tags.valueType !== "string_list" ||
    tags.formula?.kind !== "union"
  ) {
    throw new Error(`character 根必须声明 tags 为 union 公式的 string_list 末端`);
  }
  markRequiredPaths(character, CHARACTER_FIELD_POLICY);
  validateMountedGetBuffs(character, character, "", false, "character");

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
  collectCategoryArrays(characterVars, "", characterCategories, "character");

  return {
    world,
    character,
    characterVars,
    types: { ...SYSTEM_CHAR_TYPES, ...types },
    categories: { world: worldCategories, character: characterCategories },
    resolve: (root, dottedPath) => resolveDeclPath(root === "world" ? world : character, dottedPath),
  };
}

// ---------------------------------------------------------------------------
// TAG 附加文件（vars-tags.json）
// ---------------------------------------------------------------------------

const TagLevelSchema = z.number().int().min(1).max(7);

/** 附加条目原始形状：{name, level} | {category, level}（恰居其一，strict 保证）。 */
export type AttachTagEntry = { name: string; level: number } | { category: string; level: number };

const AttachTagEntrySchema: z.ZodType<AttachTagEntry> = z.union([
  z.object({ name: z.string().min(1), level: TagLevelSchema }).strict(),
  z.object({ category: z.string().min(1), level: TagLevelSchema }).strict(),
]);

/**
 * 附加文件节点：{tags?, children?} 或 {tags?, array} / {tags?, map}（数组与映射整型
 * 挂载：array/map = 元素类型名，内联元素为 "*"）。数组与映射都不支持 children 形态
 * （动态键/实例键不可在声明期枚举，按元素结构整型扇出）。
 */
export interface VarsTagsNode {
  tags?: AttachTagEntry[] | undefined;
  children?: Record<string, VarsTagsNode> | undefined;
  array?: string | undefined;
  map?: string | undefined;
}

const VarsTagsNodeSchema: z.ZodType<VarsTagsNode> = z.lazy(() =>
  z.union([
    z.object({ tags: z.array(AttachTagEntrySchema).optional(), array: z.string().min(1) }).strict(),
    z.object({ tags: z.array(AttachTagEntrySchema).optional(), map: z.string().min(1) }).strict(),
    z
      .object({
        tags: z.array(AttachTagEntrySchema).optional(),
        children: z.record(z.string(), VarsTagsNodeSchema).optional(),
      })
      .strict(),
  ]),
);

/** 同构校验：附加文件每条路径必须在模板中存在且容器/数组/映射/末端位置对应。 */
function checkIsomorphic(node: VarsTagsNode, decl: DeclNode, path: string): void {
  if (decl.kind === "terminal") {
    if (node.children !== undefined || node.array !== undefined || node.map !== undefined) {
      throw new Error(`TAG 附加文件路径 "${path}" 在模板中为末端，不得带 children/array/map`);
    }
    return;
  }
  if (decl.kind === "array") {
    if (node.array === undefined) {
      throw new Error(`TAG 附加文件路径 "${path}" 在模板中为结构化数组，整型挂载须带 array 键`);
    }
    const expected = decl.typeName ?? "*";
    if (node.array !== expected) {
      throw new Error(`TAG 附加文件路径 "${path}" 的 array "${node.array}" 与模板元素结构 "${expected}" 不符`);
    }
    return;
  }
  if (decl.kind === "map") {
    if (node.map === undefined) {
      throw new Error(`TAG 附加文件路径 "${path}" 在模板中为键值映射，整型挂载须带 map 键`);
    }
    const expected = decl.typeName ?? "*";
    if (node.map !== expected) {
      throw new Error(`TAG 附加文件路径 "${path}" 的 map "${node.map}" 与模板元素结构 "${expected}" 不符`);
    }
    return;
  }
  if (node.array !== undefined || node.map !== undefined) {
    throw new Error(`TAG 附加文件路径 "${path}" 在模板中为普通容器，不得带 array/map`);
  }
  for (const [key, child] of Object.entries(node.children ?? {})) {
    const childDecl = decl.children[key];
    if (childDecl === undefined) {
      throw new Error(`TAG 附加文件路径 "${path === "" ? key : `${path}.${key}`}" 在模板中不存在`);
    }
    checkIsomorphic(child, childDecl, path === "" ? key : `${path}.${key}`);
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

/**
 * 把附加条目解析为 末端路径 → {name, level}[]：节点级条目扇出到其下全部末端，
 * 末端级条目只挂本末端；同名去重（先取者胜）。数组层无实例可枚举，路径以 `[*]`
 * 占位（运行期按下标通配匹配）。tags 只落在末端路径上——数组节点与元素对象自身
 * 没有挂载位。
 */
export function resolveAttachTags(
  varsTags: VarsTagsNode,
  template: DeclNode,
  opts: ResolveAttachTagsOptions,
): Map<string, TagMount[]> {
  const result = new Map<string, TagMount[]>();
  const seen = new Map<string, Set<string>>();

  const entryToMounts = (entry: AttachTagEntry, path: string): TagMount[] => {
    if ("name" in entry) return [{ name: entry.name, level: entry.level }];
    if (!opts.categories.has(entry.category)) {
      throw new Error(`未知 TAG 类别 "${entry.category}"（路径 "${path}"）`);
    }
    if (entry.category === "cid") {
      if (opts.ownerCid === undefined) {
        throw new Error(`cid 类附加条目需要属主 cid（路径 "${path}"）`);
      }
      return [{ name: opts.ownerCid, level: entry.level }];
    }
    return [{ name: entry.category, level: entry.level }];
  };

  const attach = (path: string, mounts: readonly TagMount[]): void => {
    if (mounts.length === 0) return;
    let names = seen.get(path);
    if (names === undefined) {
      names = new Set();
      seen.set(path, names);
    }
    const list = result.get(path) ?? [];
    for (const m of mounts) {
      if (names.has(m.name)) continue;
      names.add(m.name);
      list.push(m);
    }
    result.set(path, list);
  };

  /** 把级联条目挂到声明子树的全部后代末端（path = 子树根路径；数组/映射层以 `[*]` 占位）。 */
  const cascadeDecl = (decl: DeclNode, path: string, inherited: readonly TagMount[]): void => {
    if (decl.kind === "terminal") {
      attach(path, inherited);
      return;
    }
    if (decl.kind === "array" || decl.kind === "map") {
      cascadeDecl(decl.element, `${path}[*]`, inherited);
      return;
    }
    for (const [key, child] of Object.entries(decl.children)) {
      cascadeDecl(child, path === "" ? key : `${path}.${key}`, inherited);
    }
  };

  const walk = (node: VarsTagsNode, decl: DeclNode, path: string, inherited: readonly TagMount[]): void => {
    const own = (node.tags ?? []).flatMap((e) => entryToMounts(e, path));
    const mounts = [...inherited, ...own];
    if (decl.kind === "terminal") {
      attach(path, mounts);
      return;
    }
    if (decl.kind === "array" || decl.kind === "map") {
      // 整数型挂载：扇出到元素结构全部末端（同构校验已保证 node.array / node.map 形态）
      cascadeDecl(decl.element, `${path}[*]`, mounts);
      return;
    }
    // 普通容器：本节点条目级联到未显式出现的后代末端，显式子键继承后继续下行
    const explicit = new Set(Object.keys(node.children ?? {}));
    for (const [key, childDecl] of Object.entries(decl.children)) {
      const childPath = path === "" ? key : `${path}.${key}`;
      const childNode = node.children?.[key];
      if (explicit.has(key) && childNode !== undefined) {
        walk(childNode, childDecl, childPath, mounts);
      } else {
        cascadeDecl(childDecl, childPath, mounts);
      }
    }
  };

  walk(varsTags, template, "", []);
  return result;
}
