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
import { z } from "zod";
import { applyTagDelta, MAX_AUTHOR_TAG_LEVEL, MAX_TAG_LEVEL } from "../tags/evaluate.js";
import { SYSTEM_OMNISCIENT_TAG, type TagCategory } from "../tags/registry.js";
import { assertValidActiveWhen, isNodeActive } from "./activeWhen.js";
import { assertValidRefPath, resolveNodeOverlay } from "./refs.js";
import { collectStatusHostDetags } from "./statusEffects.js";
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
  type TagMount,
  type TerminalDecl,
  type ValueType,
} from "./template.js";

// ---------------------------------------------------------------------------
// 实例树类型
// ---------------------------------------------------------------------------

export type { TagMount } from "./template.js";

/** 末端值（按声明 valueType 分派；声明 nullable 的末端值可为 null = 无值）。 */
export type TerminalValue = number | string | boolean | number[] | string[] | TagMount[] | null;

/** 末端外壳：value + tags + 可选 detags/formula 覆盖。 */
export interface TerminalInstance {
  value: TerminalValue;
  tags: TagMount[];
  /** 内容侧负向挂载（读取期从 inherited + tags 中剥离同名同级项）。 */
  detags?: TagMount[] | undefined;
  /** 实例级公式声明（JSON 纯净的原始形态；编译在从动计划构建时进行）。 */
  formula?: RawFormula | undefined;
}

/** 实例节点：末端外壳、嵌套容器对象或结构化数组（元素对象数组）。 */
export type InstanceNode = TerminalInstance | { [key: string]: InstanceNode } | InstanceNode[];

// ---------------------------------------------------------------------------
// 值形状校验
// ---------------------------------------------------------------------------

/** 内容侧挂载等级：作者侧 1-19（20 级系统全知独占，严禁写入实例）。 */
const TagLevelSchema = z.number().int().min(1).max(MAX_AUTHOR_TAG_LEVEL);

/** 单条内容侧 TAG 挂载 schema（{name, level 1-19}；truth 层 zod 契约复用）。 */
export const TagMountSchema = z.object({ name: z.string().min(1), level: TagLevelSchema }).strict();

const TagListSchema = z.array(TagMountSchema);

const SystemOmniscientMountSchema = z
  .object({ name: z.literal(SYSTEM_OMNISCIENT_TAG), level: z.literal(MAX_TAG_LEVEL) })
  .strict();

function normalizeSystemTerminalTags(value: unknown, scope?: TagWriteScope): TagMount[] {
  if (!Array.isArray(value)) return validateTagListWrite(value, scope);
  const out: TagMount[] = [];
  for (const item of value) {
    if (SystemOmniscientMountSchema.safeParse(item).success) {
      out.push({ name: SYSTEM_OMNISCIENT_TAG, level: MAX_TAG_LEVEL });
      continue;
    }
    const [valid] = validateTagListWrite([item], scope);
    out.push(valid!);
  }
  return out;
}

/** 严格解析挂载表形状（等级 1-19 整数；不含名称校验，名称判定见 TagWriteScope）。 */
export function parseTagMountList(value: unknown, what: string): TagMount[] {
  const parsed = TagListSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${what}形状非法：期望 {name, level 1-${MAX_AUTHOR_TAG_LEVEL} 整数}[]`);
  }
  return parsed.data.map((mount) => ({ name: mount.name, level: mount.level }));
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
      const parsed = TagListSchema.safeParse(value);
      if (!parsed.success) fail();
      return parsed.data as TagMount[];
    }
  }
}

/**
 * TAG 写值名称校验上下文（调用方注入，本模块不感知注册表）：
 * - registeredNames = 注册表条目名集合（省略 = 不做名称校验，只验形状）；
 * - categories = 开放类别声明：键存在 = 该类别已声明；cid 的值 = 现存角色 CID 集合
 *   （实例合法性程序判定）。
 * 名称合法 = ∈ registeredNames ∪（cid 已声明 ∧ ∈ 其 CID 集合）∪（channel/location
 * 已声明——实例集运行期派生（活跃频道号/当前地点名），不做写时校验，声明即放行）。
 * 例外：CID 形态名（C 开头 + 数字）是 cid 类别候选，未知 CID = 手误，始终拒绝
 * （防手误优先于 channel/location 放行）。
 */
export interface TagWriteScope {
  registeredNames?: ReadonlySet<string>;
  categories?: Partial<Record<TagCategory, ReadonlySet<string>>>;
}

/** CID 形态名（与 truth/identity 的 @CID 占位同形；vars 层禁依赖 truth，本地持有）。 */
const CID_SHAPE = /^C\d+$/;

/** 名称合法性判定（scope 缺省/无注册名集合 = 恒合法，只验形状）。 */
export function isTagNameLegal(name: string, scope: TagWriteScope | undefined): boolean {
  if (scope?.registeredNames === undefined) return true;
  if (scope.registeredNames.has(name)) return true;
  const cats = scope.categories;
  if (cats === undefined) return false;
  if (cats.cid !== undefined && cats.cid.has(name)) return true;
  // channel/location 类别实例集运行期派生，不做写时校验：类别已声明即放行
  // （CID 形态名除外——它是 cid 类别候选，未知 CID = 手误，拒绝）
  if (!CID_SHAPE.test(name) && ("channel" in cats || "location" in cats)) return true;
  return false;
}

/** 名称校验：不合法即抛错（消息带调用点语义）。 */
export function assertTagNameLegal(name: string, scope: TagWriteScope | undefined, what: string): void {
  if (isTagNameLegal(name, scope)) return;
  throw new Error(`${what}含未注册 TAG 名 "${name}"`);
}

/** tag_list / tag_content_list 写值校验：形状合法 + 提供名称上下文时每条 name 必须命中。 */
export function validateTagListWrite(value: unknown, scope?: TagWriteScope): TagMount[] {
  const parsed = TagListSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `tag_list 写值形状非法：期望 {name, level 1-${MAX_AUTHOR_TAG_LEVEL} 整数}[]`,
    );
  }
  for (const item of parsed.data) {
    assertTagNameLegal(item.name, scope, "tag_list 写值");
  }
  return parsed.data.map((mount) => ({ name: mount.name, level: mount.level }));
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

const SHELL_KEYS = new Set(["value", "tags", "detags", "formula"]);

/** 内容侧隐藏挂载槽键（tags / detags）。 */
export const TAG_META_KEYS: ReadonlySet<string> = new Set(["tags", "detags"]);

/** 节点行为元键（ref / active_when）。 */
export const NODE_BEHAVIOR_META_KEYS: ReadonlySet<string> = new Set(["ref", "active_when"]);

/** 非末端节点上的全部实例元键（业务遍历一律跳过）。 */
export const INSTANCE_META_KEYS: ReadonlySet<string> = new Set(["tags", "detags", "ref", "active_when"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 末端外壳判定：键集 ⊆ {value, tags, detags, formula} 且含 value（容器子键名可为 value，不能只凭该键判定）。 */
export function isShellInstance(v: unknown): v is TerminalInstance {
  return isPlainObject(v) && Object.hasOwn(v, "value") && Object.keys(v).every((key) => SHELL_KEYS.has(key));
}

/** 非末端节点上的隐藏挂载槽（缺省 = 空表）。 */
function metaOf(node: unknown): { tags: TagMount[]; detags: TagMount[] } {
  if (!isPlainObject(node)) return { tags: [], detags: [] };
  return {
    tags: Array.isArray(node["tags"]) ? (node["tags"] as TagMount[]) : [],
    detags: Array.isArray(node["detags"]) ? (node["detags"] as TagMount[]) : [],
  };
}

interface NormalizedMetaSlots {
  tags?: TagMount[];
  detags?: TagMount[];
  ref?: string;
  active_when?: string;
}

/** 隐藏挂载槽与行为元键校验：tags/detags 按挂载表校验，ref/active_when 校验语法与确定性。 */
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
    const detags = validateTagListWrite(raw["detags"], scope);
    if (detags.length > 0) out.detags = detags;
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
    const detags = validateTagListWrite(raw["detags"], scope);
    if (detags.length > 0) instance.detags = detags;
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

/** 末端挂载选择子：value（裸路径）/ tags / detags。 */
export type TerminalSelector = "value" | "tags" | "detags";

/**
 * 读取末端实例：裸路径默认取 value；.tags / .detags 后缀 = 字段选择子取挂载表；路径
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
  for (const metaKey of ["tags", "detags"] as const) {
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
  return inst.value;
}

// ---------------------------------------------------------------------------
// TAG 附加合并（读取期）
// ---------------------------------------------------------------------------

/** 附加层输入：新形态 {tags, detags} 或旧的纯挂载表（只加不减）。 */
export type AttachMountLayer = ResolvedAttachLayer | readonly TagMount[];

const EMPTY_LAYER: ResolvedAttachLayer = { tags: [], detags: [] };

/** 取路径上的附加层（旧纯挂载表按只加不减归一）。 */
function layerAt(
  attach: ReadonlyMap<string, AttachMountLayer>,
  path: string,
): ResolvedAttachLayer {
  const layer = attach.get(path);
  if (layer === undefined) return EMPTY_LAYER;
  return Array.isArray(layer) ? { tags: layer, detags: [] } : (layer as ResolvedAttachLayer);
}

/** 挂载表等价判定（名称 + 等级，顺序无关的集合比较；重复项按集合语义对齐）。 */
function sameMounts(a: readonly TagMount[], b: readonly TagMount[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const keys = new Set(a.map((mount) => `${mount.name}\u0000${mount.level}`));
  return b.every((mount) => keys.has(`${mount.name}\u0000${mount.level}`));
}

/**
 * 实例路径上的「模板附加 + 上级容器下发」有效挂载集合（不含目标自身隐藏槽）：
 * 写通道用它判定冗余挂载（同 name + level 已覆盖即吞掉）。relPath 为树内点分路径
 *（数组下标 = 数字串，映射键 = 动态键名）；目标为根时只计根层附加。
 */
export function inheritedMountsAt(
  instanceRoot: unknown,
  declRoot: DeclNode,
  attach: ReadonlyMap<string, AttachMountLayer>,
  relPath: string,
): TagMount[] {
  const rootLayer = layerAt(attach, "");
  let inherited = applyTagDelta([], rootLayer.tags, rootLayer.detags);
  const segments = relPath === "" ? [] : splitVarPath(relPath);
  if (segments.length === 0) return inherited;
  const rootMeta = metaOf(instanceRoot);
  inherited = applyTagDelta(inherited, rootMeta.tags, rootMeta.detags);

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
    inherited = applyTagDelta(inherited, layer.tags, layer.detags);
    if (index !== segments.length - 1) {
      const meta = metaOf(node);
      inherited = applyTagDelta(inherited, meta.tags, meta.detags);
    }
  }
  return inherited;
}

/**
 * 把附加层并入实例树（读取期合并，不物化）：纯函数，返回新树、不动入参（真相恒冻结）。
 * 自顶向下维护 inherited：每层先按模板附加层叠加/剥离，再按实例自身隐藏槽叠加/剥离
 * （20 级系统全知恒不可剥离）；末端返回 {value, tags: 有效集合}（detags 只在投影树
 * 生效、不保留），非末端把有效集合下发给全部业务子节点且不在投影树保留容器层挂载槽。
 * 附加表路径的数组层与映射层都以 `[*]` 占位（decl 给出声明根时按声明判别；缺省按实例
 * 形状：数组 `[*]`、对象逐键）。
 */
export function mergeAttachMounts(
  node: unknown,
  attach: ReadonlyMap<string, AttachMountLayer>,
  path = "",
  decl?: DeclNode,
  inherited: readonly TagMount[] = [],
  options?: { ownerRoot?: unknown; worldRoot?: unknown },
): unknown {
  const layer = layerAt(attach, path);
  const afterTpl = applyTagDelta(inherited, layer.tags, layer.detags);
  if (isShellInstance(node)) {
    const ownTags = node.tags;
    const ownDetags = node.detags ?? [];
    const effective = applyTagDelta(afterTpl, ownTags, ownDetags);
    if (node.detags === undefined && sameMounts(effective, ownTags)) return node;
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
  const statusHostDetags =
    path === "" && isPlainObject(node) && Array.isArray(node["statuses"])
      ? collectStatusHostDetags(node, options?.worldRoot)
      : [];
  const mergedOwnDetags =
    statusHostDetags.length === 0 ? ownDetags : [...ownDetags, ...statusHostDetags];
  const effective =
    ownMeta.tags.length === 0 && mergedOwnDetags.length === 0
      ? afterTpl
      : applyTagDelta(afterTpl, ownMeta.tags, mergedOwnDetags);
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
      );
      if (next !== el) changed = true;
      return next;
    });
    return changed ? out : node;
  }
  if (isPlainObject(node)) {
    let changed = ownMeta.tags.length > 0 || ownMeta.detags.length > 0;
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
      const next = mergeAttachMounts(value, attach, nextPath, nextDecl, effective, options);
      if (next !== value) changed = true;
      out[key] = next;
    }
    return changed ? out : node;
  }
  return node;
}
