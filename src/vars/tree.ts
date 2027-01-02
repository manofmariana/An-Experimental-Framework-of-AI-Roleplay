/**
 * 变量实例树（纯逻辑，禁 IO/LLM/server/truth/application，审计守护）。
 *
 * 实例树与模板声明树同构：容器 = 嵌套对象，结构化数组 = 元素对象数组，键值映射 =
 * 动态键 → 元素对象的普通对象（键名合法性见 template 的动态键口径；封闭 keys 时表外键拒收），
 * 末端 = 外壳 {value, tags, detags?, formula?}（tags/detags = {name, level 1-19}[] 内容侧
 * 挂载；原子值，元素不是树节点；formula 与模板侧同 schema，允许实例覆盖/补充，校验规则
 * 相同；树节点只保存 JSON 纯净的原始声明，编译在从动计划构建时进行，落盘/克隆/回溯经
 * JSON 往返无损）。原始值（number/string/boolean）或扁平数组（number_list/string_list/
 * 对象侧 TAG 纯名列表等）= 末端简写，展开为 {value, tags: []}。
 *
 * 内容侧挂载槽 tags / detags 不占业务键名：末端外壳可带，非末端节点（角色根、世界根、
 * 任意容器、结构化数组元素、字典条目）也可带——它们是隐藏挂载位，遍历业务子键时一律
 * 跳过，因此容器声明里永不需要声明这两个键，也不会与业务字段冲突。
 *
 * normalizeInstance 做简写展开 + 模板对拍：无声明有实例 = 抛错拒绝（消息带路径）；
 * 有声明无实例 = 合法（跳过）；值类型按声明 valueType 校验（number = 有限数、
 * number_list = 有限数数组、string_list / tag_object_list / ability_list = string[]、
 * tag_list / tag_content_list = {name, level 1-19}[]）；声明 nullable 的末端
 * 接受 null（null = 无值，不参与类型校验）；结构化数组实例必须是数组，逐元素按元素
 * 结构展开；数组声明 maxItems 时长度不得超容量；分类数组（声明 category）逐成员校验
 * 其 category 末端值等于数组名（整数组写入同样强制）；映射实例必须是普通对象，逐动态键
 * 按元素结构展开（缺键合法）。
 *
 * 路径解析：resolvePath 解析声明树（容器查子键、数组层按 `键[数字]`/`键[*]` 下标
 * 穿越到元素结构、映射层按 `键.键名`/`键[*]` 穿越到元素结构、不得穿越末端）；readTerminal 读末端实例——裸路径默认取 value，
 * .tags / .detags 后缀 = 字段选择子取挂载表，末端后还有段 = 抛错（该末端的选择子
 * 除外）；路径必须解析到末端，有声明无实例 = 返回 undefined。
 *
 * validateTagListWrite = 内容侧挂载表写值校验：{name, level 1-19}[] 形状合法 + 名称
 * 校验（见 TagWriteScope）。validateTagNamesWrite = 对象侧纯名集合（attachtags /
 * removetags 等 tag_object_list / string_list 保留名末端）写值校验：string[] 形状 +
 * 逐条名称校验。两者别混淆：外壳与隐藏槽的挂载表保持 {name, level}[] 不动，只有对象侧
 * 池是纯名数组（注册名集合与类别上下文由调用方注入，本模块不感知注册表）。
 *
 * mergeAttachMounts = 内容侧挂载的读取期合并：按节点路径自顶向下累计模板附加层与实例
 * 隐藏槽（正向 tags 叠加、负向 detags 剥离，20 级系统全知恒不可剥离），末端投影为
 * {value, tags: 有效挂载}；非末端节点把有效集合下发全部业务子节点，且不把容器层
 * tags/detags 留在投影树上（防遍历器误当普通子变量）。纯函数出新树，绝不写回实例。
 */
import {
  applyTagDelta,
  applyTagExtend,
  chainSignature,
  normalizeTagChains,
  normalizeTagExtend,
  type HostTagExtendRule,
  type TagChains,
  type TagExtendInput,
  type TagExtendRule,
} from "../tags/evaluate.js";
import {
  DetagsSchema,
  TagChainSchema,
  TagChainsSchema,
  TagExtendInputSchema,
  TagExtendRuleSchema,
} from "../types.js";
import { assertValidActiveWhen, isNodeActive } from "./activeWhen.js";
import { assertValidRefPath, resolveNodeOverlay } from "./refs.js";
import { collectStatusHostExtendTags } from "./statusEffects.js";
import {
  CHARACTER_FIELD_POLICY,
  SECONDARY_SYSTEM_CHAR_KEYS,
  type UnitTier,
} from "./systemChar.js";
import {
  assertDynamicKeyName,
  RawFormulaSchema,
  resolveDeclPath,
  splitVarPath,
  validateFormulaSpec,
  type DeclNode,
  type MapDecl,
  type RawFormula,
  type ResolvedAttachLayer,
  type TerminalDecl,
  type ValueType,
} from "./template.js";

// ---------------------------------------------------------------------------
// 实例树类型
// ---------------------------------------------------------------------------

export type {
  TagChains,
  TagExtendRule,
  TagExtendInput,
  HostTagExtendRule,
  HostTagExtendInput,
} from "../tags/evaluate.js";
export {
  TagChainSchema,
  TagChainsSchema,
  DetagsSchema,
  TagExtendRuleSchema,
  TagExtendInputSchema,
};

/** 末端值（按声明 valueType 分派；声明 nullable 的末端值可为 null = 无值）。 */
export type TerminalValue = number | string | boolean | number[] | string[] | TagChains | null;

/** 末端外壳：value + tags + 可选 detags/extend_tags/formula 覆盖。 */
export interface TerminalInstance {
  value: TerminalValue;
  tags: TagChains;
  /** 内容侧链内摘除门槛列表（读取期从各条链内剥离同名 TAG，系统全知受保护）。 */
  detags?: string[] | undefined;
  /** 就地扩链规则（读取期向下传递并在末端应用）。 */
  extend_tags?: TagExtendRule[] | undefined;
  /** 实例级公式声明（JSON 纯净的原始形态；编译在从动计划构建时进行）。 */
  formula?: RawFormula | undefined;
}

/** 实例节点：末端外壳、嵌套容器对象或结构化数组（元素对象数组）。 */
export type InstanceNode = TerminalInstance | { [key: string]: InstanceNode } | InstanceNode[];

// ---------------------------------------------------------------------------
// 值形状校验
// ---------------------------------------------------------------------------

function dedupeStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function normalizeSystemTerminalTags(value: unknown, scope?: TagWriteScope): TagChains {
  return validateTagListWrite(value, scope);
}

/** 严格解析 DNF 渠道链形状（string[][]；不含 CID 存在性校验，判定见 TagWriteScope）。 */
export function parseTagChains(value: unknown, what: string): TagChains {
  const parsed = TagChainsSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${what}形状非法：期望 string[][]（非空 TAG 名二维数组）`);
  }
  return normalizeTagChains(parsed.data);
}

/** 严格解析链内摘除门槛列表（string[]，去重保序）。 */
export function parseDetags(value: unknown, what: string): string[] {
  const parsed = DetagsSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${what}形状非法：期望 string[]（非空 TAG 名数组）`);
  }
  return dedupeStrings(parsed.data);
}

/** 严格解析就地扩链规则（简写字典或规则数组；`when` 禁引系统全知记号）。 */
export function parseExtendTags(value: unknown, what: string): TagExtendRule[] {
  const parsed = TagExtendInputSchema.safeParse(value);
  if (!parsed.success) {
    const detail = parsed.error.issues[0]?.message;
    throw new Error(`${what}形状非法：${detail ?? "期望 Record<string, string[]> 或 {when, add}[]"}`);
  }
  return normalizeTagExtend(parsed.data);
}

/** 按声明 valueType 校验末端值（消息带路径与期望类型）。 */
function validateValue(value: unknown, valueType: ValueType, path: string): TerminalValue {
  const fail = (): never => {
    throw new Error(`实例值类型错配（路径 "${path}"，期望 ${valueType}）`);
  };
  switch (valueType) {
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) fail();
      return value as number;
    case "string":
      if (typeof value !== "string") fail();
      return value as string;
    case "boolean":
      if (typeof value !== "boolean") fail();
      return value as boolean;
    case "number_list": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "number" || !Number.isFinite(v))) fail();
      return value as number[];
    }
    case "string_list":
    case "tag_object_list":
    case "ability_list": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) fail();
      return value as string[];
    }
    case "tag_list":
    case "tag_content_list": {
      const parsed = TagChainsSchema.safeParse(value);
      if (!parsed.success) return fail();
      return normalizeTagChains(parsed.data);
    }
  }
}

/**
 * TAG 写值名称校验上下文（调用方注入）：
 * - 任何非空自由 TAG 名天然合法；
 * - cidInstances = 现存角色 CID 集合（省略则跳过 CID 存在性校验，只验形状）。
 * 唯一例外：CID 形态名（C 开头 + 数字）在提供 cidInstances 时必须命中该集合，
 * 防止把不存在的 C999 手误写成 TAG。
 */
export interface TagWriteScope {
  cidInstances?: ReadonlySet<string> | undefined;
}

/** CID 形态名（与 truth/identity 的 @CID 占位同形；vars 层禁依赖 truth，本地持有）。 */
const CID_SHAPE = /^C\d+$/;

/** 名称合法性判定：自由 TAG 名恒合法；CID 形态名在提供 cidInstances 时必须命中现存角色集。 */
export function isTagNameLegal(name: string, scope: TagWriteScope | undefined): boolean {
  if (name.length === 0) return false;
  if (CID_SHAPE.test(name) && scope?.cidInstances !== undefined) {
    return scope.cidInstances.has(name);
  }
  return true;
}

/** 名称校验：不合法即抛错（消息带调用点语义）。 */
export function assertTagNameLegal(name: string, scope: TagWriteScope | undefined, what: string): void {
  if (isTagNameLegal(name, scope)) return;
  if (name.length === 0) {
    throw new Error(`${what}含空 TAG 名`);
  }
  throw new Error(`${what}含未知角色 CID TAG "${name}"`);
}

/** tag_list / tag_content_list 写值校验：DNF 渠道链形状合法 + 提供名称上下文时每条 TAG 必须合法。 */
export function validateTagListWrite(value: unknown, scope?: TagWriteScope): TagChains {
  const parsed = TagChainsSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("tag_list 写值形状非法：期望 string[][]（非空 TAG 名二维数组）");
  }
  for (const chain of parsed.data) {
    for (const tag of chain) {
      assertTagNameLegal(tag, scope, "tag_list 写值");
    }
  }
  return normalizeTagChains(parsed.data);
}

/** detags 写值校验：非空字符串数组 + 逐条名称合法性校验 + 去重保序。 */
export function validateDetagsWrite(value: unknown, scope?: TagWriteScope): string[] {
  const parsed = DetagsSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("detags 写值形状非法：期望 string[]（非空 TAG 名数组）");
  }
  for (const tag of parsed.data) {
    assertTagNameLegal(tag, scope, "detags 写值");
  }
  return dedupeStrings(parsed.data);
}

/** extend_tags 写值校验：简写字典或规则数组 + 禁引系统全知于 when + 逐条名称合法性校验。 */
export function validateExtendTagsWrite(value: unknown, scope?: TagWriteScope): TagExtendRule[] {
  const rules = parseExtendTags(value, "extend_tags 写值");
  for (const rule of rules) {
    for (const tag of rule.when) {
      assertTagNameLegal(tag, scope, "extend_tags.when 写值");
    }
    for (const tag of rule.add) {
      assertTagNameLegal(tag, scope, "extend_tags.add 写值");
    }
  }
  return rules;
}

/** 对象侧纯名集合写值校验（attachtags / removetags 等保留名末端）：string[] + 逐条名称校验。 */
export function validateTagNamesWrite(value: unknown, scope?: TagWriteScope): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new Error("TAG 名集合写值形状非法：期望 string[]");
  }
  for (const name of value) {
    assertTagNameLegal(name, scope, "TAG 名集合写值");
  }
  return value as string[];
}

// ---------------------------------------------------------------------------
// 简写展开 + 模板对拍
// ---------------------------------------------------------------------------

const SHELL_KEYS = new Set(["value", "tags", "detags", "extend_tags", "formula"]);

/** 内容侧隐藏挂载槽键（tags / detags / extend_tags）。 */
export const TAG_META_KEYS: ReadonlySet<string> = new Set(["tags", "detags", "extend_tags"]);

/** 节点行为元键（ref / active_when）。 */
export const NODE_BEHAVIOR_META_KEYS: ReadonlySet<string> = new Set(["ref", "active_when"]);

/** 非末端节点上的全部实例元键（业务遍历一律跳过）。 */
export const INSTANCE_META_KEYS: ReadonlySet<string> = new Set([
  "tags",
  "detags",
  "extend_tags",
  "ref",
  "active_when",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 末端外壳判定：键集 ⊆ {value, tags, detags, extend_tags, formula} 且含 value（容器子键名可为 value，不能只凭该键判定）。 */
export function isShellInstance(v: unknown): v is TerminalInstance {
  return isPlainObject(v) && Object.hasOwn(v, "value") && Object.keys(v).every((key) => SHELL_KEYS.has(key));
}

/** 非末端节点上的隐藏挂载槽（缺省 = 空表）。 */
function metaOf(node: unknown): { tags: TagChains; detags: string[]; extend_tags: TagExtendRule[] } {
  if (!isPlainObject(node)) return { tags: [], detags: [], extend_tags: [] };
  const rawExtend = node["extend_tags"];
  let extendTags: TagExtendRule[] = [];
  if (rawExtend !== undefined) {
    try {
      extendTags = normalizeTagExtend(rawExtend as TagExtendInput);
    } catch {
      extendTags = [];
    }
  }
  return {
    tags: Array.isArray(node["tags"]) ? (node["tags"] as TagChains) : [],
    detags: Array.isArray(node["detags"]) ? (node["detags"] as string[]) : [],
    extend_tags: extendTags,
  };
}

interface NormalizedMetaSlots {
  tags?: TagChains;
  detags?: string[];
  extend_tags?: TagExtendRule[];
  ref?: string;
  active_when?: string;
}

/** 隐藏挂载槽与行为元键校验：tags/detags/extend_tags 按新契约校验，ref/active_when 校验语法与确定性。 */
function normalizeMetaSlots(
  raw: Record<string, unknown>,
  scope: TagWriteScope | undefined,
  path: string,
): NormalizedMetaSlots {
  const out: NormalizedMetaSlots = {};
  if (raw["tags"] !== undefined) {
    const tags = validateTagListWrite(raw["tags"], scope);
    if (tags.length > 0) out.tags = tags;
  }
  if (raw["detags"] !== undefined) {
    const detags = validateDetagsWrite(raw["detags"], scope);
    if (detags.length > 0) out.detags = detags;
  }
  if (raw["extend_tags"] !== undefined) {
    const extendTags = validateExtendTagsWrite(raw["extend_tags"], scope);
    if (extendTags.length > 0) out.extend_tags = extendTags;
  }
  if (raw["ref"] !== undefined) {
    if (typeof raw["ref"] !== "string") {
      throw new Error(`ref 必须是字符串（路径 "${path}"）`);
    }
    assertValidRefPath(raw["ref"], path);
    out.ref = raw["ref"];
  }
  if (raw["active_when"] !== undefined) {
    if (typeof raw["active_when"] !== "string") {
      throw new Error(`active_when 必须是字符串（路径 "${path}"）`);
    }
    out.active_when = assertValidActiveWhen(raw["active_when"], path);
  }
  return out;
}

/** 把隐藏挂载槽与行为元键写到归一化节点上（对象节点；末端外壳另有自定义键）。 */
function withMeta<T extends Record<string, InstanceNode>>(node: T, meta: NormalizedMetaSlots): T {
  const holder = node as unknown as Record<string, unknown>;
  if (meta.tags !== undefined) holder["tags"] = meta.tags;
  if (meta.detags !== undefined) holder["detags"] = meta.detags;
  if (meta.extend_tags !== undefined) holder["extend_tags"] = meta.extend_tags;
  if (meta.ref !== undefined) holder["ref"] = meta.ref;
  if (meta.active_when !== undefined) holder["active_when"] = meta.active_when;
  return node;
}

/**
 * 末端简写/外壳 → 外壳实例。nullable 末端（声明标记）接受 null 值（null = 无值，
 * 不参与 valueType 校验）；非 nullable 末端的 null 仍按类型错配拒绝。
 * tags/detags = 内容侧隐藏槽（等级 1-19；名称随 scope 校验）。
 */
function normalizeTerminal(
  raw: unknown,
  decl: TerminalDecl,
  path: string,
  rootDecl: DeclNode,
  scope?: TagWriteScope,
  allowSys = false,
): TerminalInstance {
  // 原始值/数组/null = 末端简写
  if (!isPlainObject(raw)) {
    if (raw === null && decl.nullable === true) return { value: null, tags: [] };
    return { value: validateValue(raw, decl.valueType, path), tags: [] };
  }
  // 对象 = 外壳形（仅 value/tags/detags/formula 键，strict）
  for (const key of Object.keys(raw)) {
    if (!SHELL_KEYS.has(key)) {
      throw new Error(`末端实例外壳含非法键 "${key}"（路径 "${path}"）`);
    }
  }
  if (!Object.hasOwn(raw, "value")) {
    throw new Error(`末端实例外壳缺 value（路径 "${path}"）`);
  }
  const value =
    raw["value"] === null && decl.nullable === true
      ? null
      : validateValue(raw["value"], decl.valueType, path);
  const tags =
    raw["tags"] === undefined
      ? []
      : decl.system === true
        ? normalizeSystemTerminalTags(raw["tags"], scope)
        : validateTagListWrite(raw["tags"], scope);
  const instance: TerminalInstance = { value, tags };
  if (raw["detags"] !== undefined) {
    const detags = validateDetagsWrite(raw["detags"], scope);
    if (detags.length > 0) instance.detags = detags;
  }
  if (raw["extend_tags"] !== undefined) {
    const extendTags = validateExtendTagsWrite(raw["extend_tags"], scope);
    if (extendTags.length > 0) instance.extend_tags = extendTags;
  }
  if (raw["formula"] !== undefined) {
    // 实例级 formula：先按共享 schema 校形，再按同根声明做完整编译与变量闭包校验
    // （非法当场拒装）；树节点只存 JSON 纯净的原始声明（不存编译产物/函数闭包），
    // 使落盘、克隆、直编与回溯经 JSON 往返 100% 无损。
    const rawFormula = RawFormulaSchema.parse(raw["formula"]);
    validateFormulaSpec(rawFormula, decl.valueType, rootDecl, path, allowSys);
    instance.formula = JSON.parse(JSON.stringify(rawFormula)) as RawFormula;
  }
  return instance;
}

function normalize(
  raw: unknown,
  decl: DeclNode,
  path: string,
  rootDecl: DeclNode,
  scope?: TagWriteScope,
  allowSys = false,
): InstanceNode {
  if (decl.kind === "terminal") {
    return normalizeTerminal(raw, decl, path, rootDecl, scope, allowSys);
  }
  if (decl.kind === "array") {
    if (!Array.isArray(raw)) {
      throw new Error(`结构化数组实例必须是数组（路径 "${path}"）`);
    }
    for (let i = 0; i < raw.length; i++) {
      if (!Object.hasOwn(raw, i)) throw new Error(`结构化数组不得含空洞（路径 "${path}[${i}]"）`);
    }
    if (decl.maxItems !== undefined && raw.length > decl.maxItems) {
      throw new Error(`数组长度 ${raw.length} 超出容量 ${decl.maxItems}（路径 "${path}"）`);
    }
    const normalized = raw.map((el, i) => normalize(el, decl.element, `${path}[${i}]`, rootDecl, scope, allowSys));
    if (decl.category !== undefined) {
      for (let i = 0; i < normalized.length; i++) {
        const shell = (normalized[i] as Record<string, unknown>)["category"];
        if (!isTerminalInstance(shell) || shell.value !== decl.category) {
          throw new Error(
            `分类数组成员 category 必须等于 "${decl.category}"（路径 "${path}[${i}]"）`,
          );
        }
      }
    }
    return normalized;
  }
  if (decl.kind === "map") {
    if (!isPlainObject(raw)) {
      throw new Error(`键值映射实例必须是对象（路径 "${path}"）`);
    }
    const out: Record<string, InstanceNode> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (INSTANCE_META_KEYS.has(key)) continue; // 映射节点自身的隐藏挂载槽
      const at = path === "" ? key : `${path}.${key}`;
      assertDynamicKeyName(key, `实例路径 "${path}"`);
      if (decl.keys !== undefined && !decl.keys.includes(key)) {
        throw new Error(`map 实例含未声明的键（路径 "${at}"；允许键：${decl.keys.join("、")}）`);
      }
      out[key] = normalize(value, decl.element, at, rootDecl, scope, allowSys);
    }
    return withMeta(out, normalizeMetaSlots(raw, scope, path));
  }
  if (!isPlainObject(raw)) {
    throw new Error(`容器实例必须是对象（路径 "${path}"）`);
  }
  const out: Record<string, InstanceNode> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (INSTANCE_META_KEYS.has(key)) continue; // 容器节点自身的隐藏挂载槽
    const childDecl = decl.children[key];
    if (childDecl === undefined) {
      throw new Error(`实例含未声明的键（路径 "${path === "" ? key : `${path}.${key}`}"）`);
    }
    out[key] = normalize(value, childDecl, path === "" ? key : `${path}.${key}`, rootDecl, scope, allowSys);
  }
  return withMeta(out, normalizeMetaSlots(raw, scope, path));
}

/**
 * 简写展开 + 模板对拍：无声明有实例 = 抛错（消息带路径）；有声明无实例 = 合法
 * （跳过，不出现在产物中）。formulaRoot = 实例外壳 formula 的同根解析基准
 * （缺省 = declNode；装配/续档/直编传合并后的根，使实例 formula 也可绑定系统字段与
 * 只读 time）。scope 提供时末端外壳与隐藏挂载槽的 tags/detags 顺带做名称校验
 * （直编/容器整体写入通道；缺省 = 只验形状）。allowSys = 实例外壳 formula 的 union
 * sys 项放行闸（仅 character 根调用方传 true）。
 */
export function normalizeInstance(
  rawNode: unknown,
  declNode: DeclNode,
  path: string,
  scope?: TagWriteScope,
  allowSys = false,
  formulaRoot?: DeclNode,
): InstanceNode {
  return normalize(rawNode, declNode, path, formulaRoot ?? declNode, scope, allowSys);
}

// ---------------------------------------------------------------------------
// 存在性校验（required 节点缺失 = 拒绝，消息带路径）
// ---------------------------------------------------------------------------

/**
 * 遍历声明树校验「必须有」节点存在：required 容器/数组/末端在实例中缺失即抛错
 * （消息带完整路径）；容器/数组存在但为空合法。实例形状畸形不在此校验（normalize/
 * schema 负责）——只在能继续下行的结构上递归。
 * 非末端实例上的隐藏挂载槽不参与业务遍历（容器只按声明的子键下行）。
 * root = 路径前缀（如 `characters.C1001` / `world`），用于报错定位。
 */
export function validateRequiredNodes(
  root: string,
  template: DeclNode,
  instance: unknown,
  options?: { ownerRoot?: unknown; worldRoot?: unknown; tier?: UnitTier },
): void {
  const rawTier = isPlainObject(instance)
    ? isShellInstance(instance["unit_tier"])
      ? instance["unit_tier"].value
      : instance["unit_tier"]
    : undefined;
  const resolvedTier: UnitTier =
    options?.tier ?? (root.startsWith("characters.") && rawTier === "secondary" ? "secondary" : "primary");

  const walk = (
    decl: DeclNode,
    node: unknown,
    path: string,
    skipMissing = false,
    relPath = "",
    inActiveAuthorSubtree = false,
  ): void => {
    if (node === undefined) {
      if (skipMissing) return;
      if (resolvedTier === "secondary") {
        if (relPath !== "" && Object.hasOwn(CHARACTER_FIELD_POLICY, relPath)) {
          if (SECONDARY_SYSTEM_CHAR_KEYS.has(relPath) && decl.required === true) {
            throw new Error(`必须有字段缺失（路径 "${path}"）`);
          }
          return;
        }
        const mustExist = inActiveAuthorSubtree
          ? decl.required === true && decl.secondary !== false
          : decl.required === true && decl.secondary === true;
        if (mustExist) throw new Error(`必须有字段缺失（路径 "${path}"）`);
        return;
      }
      if (decl.required === true) throw new Error(`必须有字段缺失（路径 "${path}"）`);
      return;
    }
    if (decl.kind === "terminal") return;
    if (decl.kind === "array") {
      if (!Array.isArray(node)) return;
      const childInAuthor =
        inActiveAuthorSubtree || (relPath !== "" && !Object.hasOwn(CHARACTER_FIELD_POLICY, relPath));
      node.forEach((element, index) =>
        walk(decl.element, element, `${path}[${index}]`, skipMissing, relPath, childInAuthor),
      );
      return;
    }
    let effectiveNode: unknown = node;
    let nextSkipMissing = skipMissing;
    if (isPlainObject(node) && typeof node["ref"] === "string") {
      const refPath = node["ref"];
      const canExpand =
        options !== undefined && (options.worldRoot !== undefined || !refPath.startsWith("world."));
      if (canExpand) {
        effectiveNode = resolveNodeOverlay(node, {
          ownerRoot: options.ownerRoot ?? instance,
          worldRoot: options.worldRoot,
        }).resolved;
      } else {
        nextSkipMissing = true;
      }
    }
    const childInAuthor =
      inActiveAuthorSubtree || (relPath !== "" && !Object.hasOwn(CHARACTER_FIELD_POLICY, relPath));
    if (decl.kind === "map") {
      if (!isPlainObject(effectiveNode)) return;
      for (const [key, child] of Object.entries(effectiveNode)) {
        if (INSTANCE_META_KEYS.has(key)) continue;
        walk(
          decl.element,
          child,
          path === "" ? key : `${path}.${key}`,
          nextSkipMissing,
          relPath,
          childInAuthor,
        );
      }
      return;
    }
    if (!isPlainObject(effectiveNode)) return;
    for (const [key, child] of Object.entries(decl.children)) {
      const nextRelPath = relPath === "" ? key : `${relPath}.${key}`;
      walk(
        child,
        effectiveNode[key],
        path === "" ? key : `${path}.${key}`,
        nextSkipMissing,
        nextRelPath,
        childInAuthor,
      );
    }
  };
  walk(template, instance, root);
}

// ---------------------------------------------------------------------------
// 路径解析与末端读取
// ---------------------------------------------------------------------------

/** 解析声明树路径（容器查子键、数组层按下标段穿越到元素结构、不得穿越末端）。 */
export function resolvePath(declNode: DeclNode, dottedPath: string): DeclNode {
  return resolveDeclPath(declNode, dottedPath);
}

/** 末端外壳判定：含 value 键的平面对象（容器子键名可为 value，深判用 isShellInstance）。 */
export function isTerminalInstance(v: unknown): v is TerminalInstance {
  return isPlainObject(v) && Object.hasOwn(v, "value");
}

/** 末端挂载选择子：value（裸路径）/ tags / detags / extend_tags。 */
export type TerminalSelector = "value" | "tags" | "detags" | "extend_tags";

/**
 * 读取末端实例：裸路径默认取 value；.tags / .detags / .extend_tags 后缀 = 字段选择子；路径
 * 不得穿越末端（末端后还有段 = 抛错，该末端的选择子除外）。路径必须解析到末端声明；
 * 有声明无实例 = 返回 undefined。
 */
export function readTerminal(
  instanceRoot: unknown,
  declRoot: DeclNode,
  dottedPath: string,
  selector?: TerminalSelector,
): unknown {
  let path = dottedPath;
  let sel: TerminalSelector = selector ?? "value";
  for (const metaKey of ["tags", "detags", "extend_tags"] as const) {
    const suffix = `.${metaKey}`;
    if (!dottedPath.endsWith(suffix)) continue;
    if (selector !== undefined && selector !== metaKey) {
      throw new Error(`路径 "${dottedPath}" 的 ${suffix} 后缀与选择子 "${selector}" 冲突`);
    }
    path = dottedPath.slice(0, -suffix.length);
    sel = metaKey;
    break;
  }

  // 声明侧全量解析：穿越末端/不可解析/非末端 = 抛错（与实例是否存在无关）
  const decl = resolveDeclPath(declRoot, path);
  if (decl.kind !== "terminal") {
    throw new Error(`路径 "${dottedPath}" 必须解析到末端（当前为容器/数组/键值映射）`);
  }
  // 实例侧下行：有声明无实例 = undefined（数组层按数字字符串下标穿越）
  let inst: unknown = instanceRoot;
  for (const seg of splitVarPath(path)) {
    if ((!isPlainObject(inst) && !Array.isArray(inst)) || isTerminalInstance(inst)) {
      return undefined;
    }
    inst = (inst as Record<string, unknown>)[seg];
    if (inst === undefined) return undefined;
  }
  if (!isTerminalInstance(inst)) {
    throw new Error(`路径 "${dottedPath}" 的实例不是末端外壳`);
  }
  if (sel === "tags") return inst.tags;
  if (sel === "detags") return inst.detags ?? [];
  if (sel === "extend_tags") return inst.extend_tags ?? [];
  return inst.value;
}

// ---------------------------------------------------------------------------
// TAG 附加合并（读取期）
// ---------------------------------------------------------------------------

/** 附加层输入：标准层 `{tags, detags, extend_tags}` 或纯渠道链列表（只加不减）。 */
export type AttachMountLayer = ResolvedAttachLayer | TagChains;

const EMPTY_LAYER: ResolvedAttachLayer = { tags: [], detags: [], extend_tags: [] };

/** 取路径上的附加层（纯渠道链列表按只加不减归一）。 */
function layerAt(
  attach: ReadonlyMap<string, AttachMountLayer>,
  path: string,
): ResolvedAttachLayer {
  const layer = attach.get(path);
  if (layer === undefined) return EMPTY_LAYER;
  return Array.isArray(layer)
    ? { tags: layer, detags: [], extend_tags: [] }
    : (layer as ResolvedAttachLayer);
}

/** DNF 渠道链集合等价判定（顺序无关，按单链签名比较）。 */
function sameChains(a: readonly (readonly string[])[], b: readonly (readonly string[])[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const keys = new Set(a.map((chain) => chainSignature(chain)));
  return b.every((chain) => keys.has(chainSignature(chain)));
}

/** 路径上继承的渠道链与扩链规则状态。 */
export interface InheritedTagState {
  chains: TagChains;
  extend_tags: TagExtendRule[];
}

/** 按目标相对路径分组宿主状态扩链规则。 */
function groupHostExtendByPath(
  rules: readonly HostTagExtendRule[],
): Map<string, TagExtendRule[]> {
  const map = new Map<string, TagExtendRule[]>();
  for (const rule of rules) {
    let bucket = map.get(rule.path);
    if (bucket === undefined) {
      bucket = [];
      map.set(rule.path, bucket);
    }
    bucket.push({ when: rule.when, add: rule.add });
  }
  return map;
}

/**
 * 实例路径上的「模板附加 + 上级容器下发」累计状态（不含目标自身隐藏槽）：
 * `tags`/`detags` 启用子集吞并合并；`extend_tags` 沿路径与生效容器/宿主状态按路径收集。
 */
export function inheritedTagStateAt(
  instanceRoot: unknown,
  declRoot: DeclNode,
  attach: ReadonlyMap<string, AttachMountLayer>,
  relPath: string,
  options?: { ownerRoot?: unknown; worldRoot?: unknown },
): InheritedTagState {
  const rootLayer = layerAt(attach, "");
  let chains = applyTagDelta([], rootLayer.tags, rootLayer.detags, undefined, { subsetMerge: true });
  const extendTags: TagExtendRule[] = [...rootLayer.extend_tags];
  const segments = relPath === "" ? [] : splitVarPath(relPath);
  if (segments.length === 0) return { chains, extend_tags: extendTags };
  const rootMeta = metaOf(instanceRoot);
  const hostExtendByPath =
    isPlainObject(instanceRoot) && Array.isArray(instanceRoot["statuses"])
      ? groupHostExtendByPath(collectStatusHostExtendTags(instanceRoot, options?.worldRoot))
      : undefined;
  const rootStatusExtend = hostExtendByPath?.get("") ?? [];
  chains = applyTagDelta(chains, rootMeta.tags, rootMeta.detags, undefined, { subsetMerge: true });
  if (rootMeta.extend_tags.length > 0) extendTags.push(...rootMeta.extend_tags);
  if (rootStatusExtend.length > 0) extendTags.push(...rootStatusExtend);

  let node: unknown = instanceRoot;
  let decl: DeclNode = declRoot;
  let path = "";
  for (const [index, segment] of segments.entries()) {
    if (decl.kind === "terminal") break;
    if (decl.kind === "array" || decl.kind === "map") {
      decl = decl.element;
      path = `${path}[*]`;
    } else {
      const child = decl.children[segment];
      if (child === undefined) break;
      decl = child;
      path = path === "" ? segment : `${path}.${segment}`;
    }
    node = isPlainObject(node) || Array.isArray(node) ? (node as Record<string, unknown>)[segment] : undefined;
    const layer = layerAt(attach, path);
    chains = applyTagDelta(chains, layer.tags, layer.detags, undefined, { subsetMerge: true });
    if (layer.extend_tags.length > 0) extendTags.push(...layer.extend_tags);
    const pathHostExtend = hostExtendByPath?.get(path) ?? [];
    if (pathHostExtend.length > 0) extendTags.push(...pathHostExtend);
    if (index !== segments.length - 1) {
      const declActiveWhen =
        decl.kind === "container" || decl.kind === "array" || decl.kind === "map"
          ? decl.activeWhen
          : undefined;
      const isActive =
        options?.ownerRoot !== undefined
          ? isNodeActive(node, { ownerRoot: options.ownerRoot, worldRoot: options.worldRoot }, declActiveWhen)
          : true;
      const meta = metaOf(node);
      const nodeDetags = isActive ? meta.detags : [];
      chains = applyTagDelta(chains, meta.tags, nodeDetags, undefined, { subsetMerge: true });
      if (isActive && meta.extend_tags.length > 0) extendTags.push(...meta.extend_tags);
    }
  }
  return { chains, extend_tags: extendTags };
}

/**
 * 实例路径上的「模板附加 + 上级容器下发」有效 DNF 渠道链（不含目标自身隐藏槽；
 * 在累计渠道链上应用全部已收集的扩链规则）。
 */
export function inheritedMountsAt(
  instanceRoot: unknown,
  declRoot: DeclNode,
  attach: ReadonlyMap<string, AttachMountLayer>,
  relPath: string,
  options?: { ownerRoot?: unknown; worldRoot?: unknown },
): TagChains {
  const state = inheritedTagStateAt(instanceRoot, declRoot, attach, relPath, options);
  return state.extend_tags.length > 0 ? applyTagExtend(state.chains, state.extend_tags) : state.chains;
}

/**
 * 把附加层并入实例树（读取期合并，不物化）：纯函数，返回新树、不动入参（真相恒冻结）。
 * 自顶向下维护 `(inherited, inheritedExtend)`：每层对 `tags`/`detags` 启用子集吞并合并
 * （系统全知记号恒不可剥离），并将 `extend_tags`（含按相对路径命中的生效状态 `host_extend_tags`）
 * 向下累积至末端，在末端自身 `tags`/`detags` 合并后统一应用，确保父层与状态规则能覆盖子级新链。
 * 投影树剥离非末端隐藏元槽与末端 `detags`/`extend_tags`。
 */
export function mergeAttachMounts(
  node: unknown,
  attach: ReadonlyMap<string, AttachMountLayer>,
  path = "",
  decl?: DeclNode,
  inherited: TagChains = [],
  options?: { ownerRoot?: unknown; worldRoot?: unknown },
  inheritedExtend: readonly TagExtendRule[] = [],
  hostExtendByPath?: ReadonlyMap<string, TagExtendRule[]>,
): unknown {
  const activeHostExtendMap =
    path === "" && hostExtendByPath === undefined && isPlainObject(node) && Array.isArray(node["statuses"])
      ? groupHostExtendByPath(collectStatusHostExtendTags(node, options?.worldRoot))
      : hostExtendByPath;
  const layer = layerAt(attach, path);
  const pathHostExtend = activeHostExtendMap?.get(path) ?? [];
  const afterTpl = applyTagDelta(inherited, layer.tags, layer.detags, undefined, { subsetMerge: true });
  const afterTplExtend =
    layer.extend_tags.length === 0 && pathHostExtend.length === 0
      ? inheritedExtend
      : [...inheritedExtend, ...layer.extend_tags, ...pathHostExtend];
  if (isShellInstance(node)) {
    const ownTags = node.tags;
    const ownDetags = node.detags ?? [];
    const ownExtend = node.extend_tags ?? [];
    const afterOwn = applyTagDelta(afterTpl, ownTags, ownDetags, undefined, { subsetMerge: true });
    const allExtend = ownExtend.length === 0 ? afterTplExtend : [...afterTplExtend, ...ownExtend];
    const effective = allExtend.length > 0 ? applyTagExtend(afterOwn, allExtend) : afterOwn;
    if (node.detags === undefined && node.extend_tags === undefined && sameChains(effective, ownTags)) {
      return node;
    }
    const projected: Record<string, unknown> = { value: node.value, tags: effective };
    if (node.formula !== undefined) projected["formula"] = node.formula;
    return projected;
  }
  const declActiveWhen =
    decl?.kind === "container" || decl?.kind === "array" || decl?.kind === "map"
      ? decl.activeWhen
      : undefined;
  const isActive =
    options?.ownerRoot !== undefined
      ? isNodeActive(node, { ownerRoot: options.ownerRoot, worldRoot: options.worldRoot }, declActiveWhen)
      : true;
  const ownMeta = metaOf(node);
  const ownDetags = isActive ? ownMeta.detags : [];
  const ownExtend = isActive ? ownMeta.extend_tags : [];
  const effectiveExtend =
    ownExtend.length === 0 ? afterTplExtend : [...afterTplExtend, ...ownExtend];
  const effective =
    ownMeta.tags.length === 0 && ownDetags.length === 0
      ? afterTpl
      : applyTagDelta(afterTpl, ownMeta.tags, ownDetags, undefined, { subsetMerge: true });
  const isMapDecl = decl?.kind === "map";
  if (Array.isArray(node)) {
    let changed = false;
    const out = node.map((el) => {
      const next = mergeAttachMounts(
        el,
        attach,
        `${path}[*]`,
        decl?.kind === "array" ? decl.element : undefined,
        effective,
        options,
        effectiveExtend,
        activeHostExtendMap,
      );
      if (next !== el) changed = true;
      return next;
    });
    return changed ? out : node;
  }
  if (isPlainObject(node)) {
    let changed =
      Object.hasOwn(node, "tags") ||
      Object.hasOwn(node, "detags") ||
      Object.hasOwn(node, "extend_tags");
    const out: Record<string, unknown> = {};
    if (typeof node["ref"] === "string") out["ref"] = node["ref"];
    if (typeof node["active_when"] === "string") out["active_when"] = node["active_when"];
    for (const [key, value] of Object.entries(node)) {
      if (INSTANCE_META_KEYS.has(key)) continue;
      // 映射动态键共享元素结构：路径以 `[*]` 占位（与附加层解析的扇出路径同形）
      const nextPath = isMapDecl ? `${path}[*]` : path === "" ? key : `${path}.${key}`;
      const nextDecl = isMapDecl
        ? (decl as MapDecl).element
        : decl?.kind === "container"
          ? decl.children[key]
          : undefined;
      const next = mergeAttachMounts(
        value,
        attach,
        nextPath,
        nextDecl,
        effective,
        options,
        effectiveExtend,
        activeHostExtendMap,
      );
      if (next !== value) changed = true;
      out[key] = next;
    }
    return changed ? out : node;
  }
  return node;
}
