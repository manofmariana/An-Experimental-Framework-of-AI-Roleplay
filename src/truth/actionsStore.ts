/**
 * 动作定义（世界树与角色树的约定子树）：形状契约 + 多阶段管线编译与语义校验。
 *
 * 动作定义住在变量树的两处约定子树——公共 = `world.actions`，私有 =
 * `characters.{cid}.actions`；两处都是结构化数组，每个元素就是一份完整定义，
 * 严格键 = id / name / description / group / inputs / stages / notice
 * （七键必填，另允许可选 required_abilities / target_alive / consumes_action_slot /
 * requires_target / selectors；多一个未声明键、少一个必填键都拒）。
 * required_abilities 是使用该动作所需的角色能力名（缺省 = 无要求）；给了能力注册表且
 * 注册表非空时，逐个校验能力名已登记（未注册 = 拒装）。`group` 是唯一的目标形态声明：
 * false = 单体、true = 群体。`id` 与 `name` 在各自来源内唯一；执行者可见作用域内
 * `name` 还不得与公共定义重名（私有不得覆盖公共，跨角色私有可同名，见
 * assertActionScopeNameUnique / compileActionScopes）。公共元素 `id` 末端的外壳 tags
 * 是该动作的可见性挂载（truth/actionCatalog）；私有元素恒对属主可见。
 *
 * 元素按档内变量模板解码：inputs / stages / selectors 是嵌套结构化数组，解码后过
 * ActionDefinitionSchema（strict）再编译。
 *
 * 路径 = 绝对真值路径，按档内变量模板解析：
 * - world.<相对路径> → 世界根（template.world）；
 * - characters.{actor}.<相对路径> / characters.{target}.<相对路径> → 角色根
 *   （template.character：框架字段与作者变量同树；占位段解析时以目录通配代替）；
 * 占位段必须独占一段且只能出现在 CID 位；不支持字面 CID；时间系统分支只能经调度时钟推进；
 * 通配下标 [*] 不接受（执行期一次性落账，必须指向具体末端）。
 *
 * 多阶段管线（stages）：每个阶段顺序声明 vars / gate / ops / on_fail / notice。vars 与
 * gate 表达式可引用 inputs、前序阶段 vars、作用域路径（actor.* / target.* / world.* /
 * selected.<name>.* / matched.<relPath>），gate 允许骰子；stage.scope 缺省按是否引用目标推断为 per_target，
 * 否则 once。selectors 声明可从行动者数组/字典中选取的数据条目来源，执行期用 TAG 过滤、
 * active_when 与 filter 表达式求出合法候选；marker.selections 给出每个选择器的 key。
 * requires_target = false 的动作不接受目标（marker.targetIds 必须为空），且拒绝任何
 * {target} / target.* 引用；consumes_action_slot = false 的动作不检查、不置位 action_used。
 *
 * 本模块不实现执行（无投骰/落账）；编译产物供执行链消费。执行者作用域目录（公共可见 ∪
 * 私有）与可见性求值在 truth/actionCatalog.ts（按当前树内元素现算，不做双源对拍）。
 */
import { z } from "zod";
import { compileScopedFormula, assertValidActiveWhen } from "../vars/activeWhen.js";
import type { CompiledFormula } from "../shared/formula.js";
import type { TagChains, TagExtendRule } from "../tags/evaluate.js";
import type { AbilitiesRegistry } from "../vars/abilities.js";
import { assertValidRefPath, resolveNodeOverlay, type RefResolveContext } from "../vars/refs.js";
import {
  parseAbsPath,
  resolveAbsPath,
  resolveDeclPath,
  splitVarPath,
  type ContainerDecl,
  type DeclNode,
  type VarsTemplate,
} from "../vars/template.js";
import {
  isShellInstance,
  normalizeInstance,
  readTerminal,
} from "../vars/tree.js";
import type { ActionCatalogEntry } from "./actionCatalog.js";

// ---------------------------------------------------------------------------
// 形状契约
// ---------------------------------------------------------------------------

/** set 落账算子：覆盖/加/减。 */
export const ACTION_EFFECT_OPS = ["=", "+=", "-="] as const;
export type ActionEffectOp = (typeof ACTION_EFFECT_OPS)[number];

/** 动作允许目标生命态：alive = 仅存活（缺省）/ dead = 仅已死亡 / any = 不限生死。 */
export const ACTION_TARGET_ALIVE_MODES = ["alive", "dead", "any"] as const;
export type ActionTargetAliveMode = (typeof ACTION_TARGET_ALIVE_MODES)[number];

/** 动作元素的严格键（七键必填；其余管线字段可选）。 */
export const ACTION_DEFINITION_KEYS = [
  "id",
  "name",
  "description",
  "group",
  "inputs",
  "stages",
  "notice",
] as const;
export type ActionDefinitionKey = (typeof ACTION_DEFINITION_KEYS)[number];

/** 可选的动作元素键（可缺省，出现了仍须通过 schema/types 声明）。 */
export const ACTION_DEFINITION_OPTIONAL_KEYS = [
  "required_abilities",
  "target_alive",
  "consumes_action_slot",
  "requires_target",
  "selectors",
] as const;

/** 输入声明：name 供表达式引用，path 指向档内变量标量末端。 */
export const ActionInputSchema = z
  .object({
    name: z.string(),
    path: z.string().min(1),
  })
  .strict();

/** 数据条目选择器声明：从行动者（或世界）数组/字典中选出合法候选项。 */
export const ActionSelectorSchema = z
  .object({
    name: z.string().min(1),
    source: z.string().min(1),
    filter: z.string().min(1).optional(),
    label_path: z.string().min(1).optional(),
    key_path: z.string().min(1).optional(),
    filter_by_tags: z.boolean().optional(),
    required: z.boolean().optional(),
  })
  .strict();

const ActionOpUnionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("set"),
      path: z.string().min(1),
      op: z.enum(ACTION_EFFECT_OPS),
      expr: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("copy"),
      from: z.string().min(1),
      to: z.string().min(1),
      preserve_tags: z.boolean().optional(),
      as_ref: z.boolean().optional(),
      overflow: z.enum(["force-oldest", "reject"]).optional(),
      target: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("remove"),
      target: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("apply_status"),
      target: z.enum(["{actor}", "{target}"]),
      status: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      kind: z.literal("remove_status"),
      target: z.enum(["{actor}", "{target}"]),
      status_id: z.string().min(1).optional(),
      status_name: z.string().min(1).optional(),
      tag: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("trigger_gm") }).strict(),
  z
    .object({
      kind: z.literal("notice"),
      text: z.string().min(1),
      idempotent_key: z.string().min(1).optional(),
    })
    .strict(),
]);

/** 动作操作（按 kind 判别的封闭联合；remove_status 至少提供三个匹配键之一）。 */
export const ActionOpSchema = ActionOpUnionSchema.superRefine((value, ctx) => {
  if (
    value.kind === "remove_status" &&
    value.status_id === undefined &&
    value.status_name === undefined &&
    value.tag === undefined
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "remove_status 至少需要提供 status_id / status_name / tag 之一",
    });
  }
});
export type ActionOp = z.infer<typeof ActionOpSchema>;

/** 阶段变量声明。 */
export const ActionStageVarSchema = z
  .object({
    name: z.string().min(1),
    expr: z.string().min(1),
  })
  .strict();

/** 阶段失败分支。 */
export const ActionStageOnFailSchema = z
  .object({
    ops: z.array(ActionOpSchema).optional(),
    notice: z.string().min(1).optional(),
    stop: z.boolean().optional(),
  })
  .strict();

/** 动作阶段：vars → gate → ops（或 on_fail 分支）。 */
export const ActionStageSchema = z
  .object({
    id: z.string().min(1).optional(),
    scope: z.enum(["per_target", "once"]).optional(),
    vars: z.array(ActionStageVarSchema).optional(),
    gate: z.string().min(1).optional(),
    ops: z.array(ActionOpSchema),
    on_fail: ActionStageOnFailSchema.optional(),
    notice: z.string().min(1).optional(),
  })
  .strict();

/** 单个动作定义（七键必需 + 五个可选管线键，strict；stages 非空）。 */
export const ActionDefinitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().min(1),
    group: z.boolean(),
    inputs: z.array(ActionInputSchema),
    stages: z.array(ActionStageSchema).min(1),
    notice: z.string().min(1),
    required_abilities: z.array(z.string().min(1)).optional(),
    target_alive: z.enum(ACTION_TARGET_ALIVE_MODES).optional(),
    consumes_action_slot: z.boolean().optional(),
    requires_target: z.boolean().optional(),
    selectors: z.array(ActionSelectorSchema).optional(),
  })
  .strict();
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>;

// ---------------------------------------------------------------------------
// 编译产物
// ---------------------------------------------------------------------------

/** 表达式引用的合法标识符名形。 */
const INPUT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 结果标识符保留名形（result / result<数字>）：inputs / 选择器 / 阶段变量不得占用。 */
const RESULT_NAME_PATTERN = /^result(?:\d+)?$/;

/** 作用域根保留名。 */
const SCOPE_ROOT_NAMES: ReadonlySet<string> = new Set(["actor", "target", "world", "selected"]);

/** 路径绑定的解析口：root 决定执行期按世界根还是角色根取值。 */
export interface ActionPathBinding {
  /** 路径原文（占位段保留，执行期代入实际 CID） */
  path: string;
  /** 解析基准：world = 世界根；character = 角色根（框架字段与作者变量同一棵树） */
  root: "world" | "character";
  /** 基准根内的相对路径（占位段之后的部分） */
  relative: string;
  /** 角色占位段；world 路径为 null */
  role: "{actor}" | "{target}" | null;
}

/** 编译后的输入绑定。 */
export interface CompiledActionInput extends ActionPathBinding {
  name: string;
  /** 输入末端的标量类型。 */
  valueType: "number" | "string" | "boolean";
}

/** 编译后的数据条目选择器。 */
export interface CompiledActionSelector {
  name: string;
  sourceRoot: "world" | "character";
  /** 来源根内相对路径（数组/字典节点）。 */
  sourceRelative: string;
  /** 来源元素结构声明（selected.<name>.* 路径校验基准）。 */
  elementDecl: ContainerDecl;
  filter?: string | undefined;
  labelPath?: string | undefined;
  keyPath?: string | undefined;
  filterByTags: boolean;
  required: boolean;
}

/** 编译后阶段变量。 */
export interface CompiledStageVar {
  name: string;
  expr: CompiledFormula;
}

/** 编译后操作（按 kind 判别）。 */
export type CompiledActionOp =
  | { kind: "set"; path: ActionPathBinding; op: ActionEffectOp; expr: CompiledFormula; valueType: "number" | "string" | "boolean" }
  | {
      kind: "copy";
      from: string;
      to: string;
      preserveTags: boolean;
      asRef: boolean;
      overflow?: "force-oldest" | "reject";
      target?: string;
    }
  | { kind: "remove"; target: string }
  | { kind: "apply_status"; target: "{actor}" | "{target}"; status: Record<string, unknown> }
  | {
      kind: "remove_status";
      target: "{actor}" | "{target}";
      statusId?: string;
      statusName?: string;
      tag?: string;
    }
  | { kind: "trigger_gm" }
  | { kind: "notice"; text: string; idempotentKey?: string };

/** 编译后的阶段失败分支。 */
export interface CompiledStageOnFail {
  ops: readonly CompiledActionOp[];
  notice?: string | undefined;
  stop: boolean;
}

/** 编译后的动作阶段。 */
export interface CompiledActionStage {
  id?: string | undefined;
  scope: "per_target" | "once";
  vars: readonly CompiledStageVar[];
  gate?: CompiledFormula | undefined;
  ops: readonly CompiledActionOp[];
  onFail?: CompiledStageOnFail | undefined;
  notice?: string | undefined;
}

/** 编译后的动作定义（供执行链消费；raw 定义另由 CompiledActionSet 携带）。 */
export interface CompiledAction {
  id: string;
  name: string;
  description: string;
  /** false = 单体（目标集恰好 1）；true = 群体（目标集 ≥1） */
  group: boolean;
  inputs: readonly CompiledActionInput[];
  selectors: readonly CompiledActionSelector[];
  stages: readonly CompiledActionStage[];
  notice: string;
  /** 使用该动作所需的角色能力名（缺省 = 无要求）。 */
  requiredAbilities: readonly string[];
  /** 允许目标生命态（缺省 = "alive"：仅限存活目标）。 */
  targetAlive: ActionTargetAliveMode;
  /** 是否消耗本回合行动槽（缺省 = true）。 */
  consumesActionSlot: boolean;
  /** 是否需要目标（缺省 = true）。 */
  requiresTarget: boolean;
  /** 条目级条件激活表达式（缺省 = 恒激活）。 */
  activeWhen?: string | undefined;
}

/** 世界树/角色树动作编译产物：按 id 的编译定义 + 原始定义 + 目录条目（含 id 末端 TAG 挂载）。 */
export interface CompiledActionSet {
  /** 来源树是否携带 actions 键。 */
  present: boolean;
  /** 树内顺序的目录条目。 */
  entries: readonly ActionCatalogEntry[];
  /** 按 id 索引的目录条目（执行期二次校验用）。 */
  byId: ReadonlyMap<string, ActionCatalogEntry>;
  /** 按 id 的编译产物。 */
  definitions: Readonly<Record<string, CompiledAction>>;
  /** 按名称的编译产物（执行期解析；来源内名字唯一）。 */
  byName: ReadonlyMap<string, CompiledAction>;
  /** 按 id 的原始定义（GET /api/actions 的编辑器/面板数据源）。 */
  raw: Readonly<Record<string, ActionDefinition>>;
}

/** 整档动作作用域编译产物：公共定义集 + 各角色私有定义集（名字冲突已校验）。 */
export interface CompiledActionScopes {
  /** 公共定义（world.actions）。 */
  publicSet: CompiledActionSet;
  /** 按 CID 的私有定义（characters.{cid}.actions；无私有 = 空集）。 */
  byCharacter: ReadonlyMap<string, CompiledActionSet>;
}

// ---------------------------------------------------------------------------
// 语义校验
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * 归一化实例树 → 纯语义值（末端外壳取 value）。preserveMeta = 保留嵌套对象上的
 * 隐藏挂载槽与行为元键（供内联状态定义携带 ref/active_when/tags/detags/extend_tags）。
 */
function plainInstanceValue(node: unknown, preserveMeta = false): unknown {
  if (Array.isArray(node)) return node.map((item) => plainInstanceValue(item, true));
  if (!isPlainObject(node)) return node;
  if (isShellInstance(node)) return clonePlain(node.value);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (
      !preserveMeta &&
      (key === "tags" || key === "detags" || key === "extend_tags" || key === "ref" || key === "active_when")
    ) {
      continue;
    }
    out[key] = plainInstanceValue(value, true);
  }
  return out;
}

/** 路径内 `[id=...]` 段替换为通配下标，用于模板声明解析（运行期按实例解析 id）。 */
function normalizeIdLookupsForTemplate(path: string): string {
  return path.replace(/\[id=[^\]]+\]/g, "[0]");
}

interface ResolvedActionDecl {
  binding: ActionPathBinding;
  decl: DeclNode;
}

/** 绝对动作路径 → 绑定 + 模板声明节点（通用：可为端子/容器/数组/映射）。 */
function resolveActionDecl(path: string, template: VarsTemplate, at: string): ResolvedActionDecl {
  let segments: string[];
  try {
    segments = splitVarPath(normalizeIdLookupsForTemplate(path));
  } catch (error) {
    throw new Error(`${at} 路径 "${path}" 非法：${errorText(error)}`);
  }
  if (segments.includes("*")) {
    throw new Error(`${at} 路径 "${path}" 不允许数组通配（必须指向具体末端）`);
  }
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    if (!segment.includes("{") && !segment.includes("}")) continue;
    const validPlaceholder = segment === "{actor}" || segment === "{target}";
    if (index !== 1 || segments[0] !== "characters" || !validPlaceholder) {
      throw new Error(
        `${at} 路径 "${path}" 的占位段 "${segment}" 非法：必须独占一段，且只能形如 characters.{actor}.<路径> 或 characters.{target}.<路径>`,
      );
    }
  }

  const head = segments[0];
  if (head === "world") {
    if (segments.length < 2) {
      throw new Error(`${at} 路径 "${path}" 缺少 world 根内的相对路径`);
    }
    if (segments[1] === "time") {
      throw new Error(`${at} 路径 "${path}" 不得指向时间系统分支（时间只能经调度时钟推进）`);
    }
    const relative = path.slice("world.".length);
    const normalizedRelative = normalizeIdLookupsForTemplate(relative);
    let decl: DeclNode;
    try {
      decl = resolveDeclPath(template.world, normalizedRelative);
    } catch (error) {
      throw new Error(`${at} 路径 "${path}" 不可解析：${errorText(error)}`);
    }
    return { binding: { path, root: "world", relative, role: null }, decl };
  }

  if (head === "characters") {
    const role = segments[1];
    if (role !== "{actor}" && role !== "{target}") {
      throw new Error(
        `${at} 路径 "${path}" 的角色段必须是 {actor} 或 {target} 占位段（不支持字面 CID，请用占位段）`,
      );
    }
    if (segments.length < 3) {
      throw new Error(`${at} 路径 "${path}" 缺少角色段之后的相对路径`);
    }
    const relative = path.slice(`characters.${role}.`.length);
    const normalizedRelative = normalizeIdLookupsForTemplate(relative);
    let decl: DeclNode;
    try {
      const abs = parseAbsPath(`characters[*].${normalizedRelative}`);
      decl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: true });
    } catch (error) {
      throw new Error(`${at} 路径 "${path}" 不可解析：${errorText(error)}`);
    }
    return { binding: { path, root: "character", relative, role }, decl };
  }

  throw new Error(`${at} 路径 "${path}" 必须以 world. 或 characters. 开头`);
}

function isScalarTerminal(decl: DeclNode): decl is Extract<DeclNode, { kind: "terminal" }> & {
  valueType: "number" | "string" | "boolean";
} {
  return (
    decl.kind === "terminal" &&
    (decl.valueType === "number" || decl.valueType === "string" || decl.valueType === "boolean")
  );
}

/** 输入路径必须解析到 number / string / boolean 末端。 */
function resolveScalarPath(
  path: string,
  template: VarsTemplate,
  at: string,
): ResolvedActionDecl & { valueType: "number" | "string" | "boolean" } {
  const resolved = resolveActionDecl(path, template, at);
  if (!isScalarTerminal(resolved.decl)) {
    throw new Error(`${at} 路径 "${path}" 必须解析到 number / string / boolean 末端`);
  }
  return { ...resolved, valueType: resolved.decl.valueType };
}

/** 严格键闸：七键必填 + 五个可选键；effects / formulas 不属于动作键，直接给出明确拒绝。 */
function assertDefinitionKeys(element: Record<string, unknown>, at: string): void {
  const legacy = ["effects", "formulas"].filter((key) => Object.hasOwn(element, key));
  if (legacy.length > 0) {
    throw new Error(
      `${at} 含不支持的动作键 [${legacy.join(", ")}]：动作效果与公式由 stages 描述`,
    );
  }
  const expected = new Set<string>([...ACTION_DEFINITION_KEYS, ...ACTION_DEFINITION_OPTIONAL_KEYS]);
  const extra = Object.keys(element).filter((key) => !expected.has(key));
  const missing = ACTION_DEFINITION_KEYS.filter((key) => !Object.hasOwn(element, key));
  if (extra.length > 0 || missing.length > 0) {
    throw new Error(
      `${at} 的键必须恰为 ${ACTION_DEFINITION_KEYS.join("/")}（另允许可选 ${ACTION_DEFINITION_OPTIONAL_KEYS.join("/")}；多出 [${extra.join(", ")}]，缺少 [${missing.join(", ")}]）`,
    );
  }
}

/** 元素解码产物：原始定义 + id 末端 TAG 挂载 + 可选激活条件。 */
interface DecodedActionElement {
  definition: ActionDefinition;
  tags: TagChains;
  detags?: string[] | undefined;
  extend_tags?: TagExtendRule[] | undefined;
  activeWhen?: string | undefined;
}

/**
 * 解码一个 actions 元素：若带 `ref` 则先按 Overlay 展开，提取可选 `active_when` 并校验，
 * 再按档内模板 normalize（接受外壳或简写），逐字段读值后过 strict 形状闸。
 */
function decodeActionElement(
  element: unknown,
  elementDecl: ContainerDecl,
  template: VarsTemplate,
  at: string,
  refCtx?: RefResolveContext,
): DecodedActionElement {
  if (!isPlainObject(element)) throw new Error(`${at} 必须是对象`);

  let effectiveElement: Record<string, unknown> = element;
  if (Object.hasOwn(element, "ref") && element["ref"] !== undefined) {
    if (typeof element["ref"] !== "string") {
      throw new Error(`${at} 的 ref 必须是字符串`);
    }
    assertValidRefPath(element["ref"], at);
    if (refCtx !== undefined) {
      const { resolved } = resolveNodeOverlay(element, refCtx);
      if (!isPlainObject(resolved)) {
        throw new Error(`${at} 的 ref 展开结果必须是对象`);
      }
      effectiveElement = resolved;
    }
  }

  let activeWhen: string | undefined;
  if (Object.hasOwn(effectiveElement, "active_when") && effectiveElement["active_when"] !== undefined) {
    activeWhen = assertValidActiveWhen(effectiveElement["active_when"], at);
  }

  const stripped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(effectiveElement)) {
    if (key === "ref" || key === "active_when") continue;
    stripped[key] = value;
  }

  assertDefinitionKeys(stripped, at);
  let normalized: Record<string, unknown>;
  try {
    normalized = normalizeInstance(stripped, elementDecl, at) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${at} 元素结构非法：${errorText(error)}`);
  }

  const decoded = plainInstanceValue(normalized) as Record<string, unknown>;
  const candidate: Record<string, unknown> = {
    id: decoded["id"],
    name: decoded["name"],
    description: decoded["description"],
    group: decoded["group"],
    inputs: decoded["inputs"],
    stages: decoded["stages"],
    notice: decoded["notice"],
  };
  for (const key of ACTION_DEFINITION_OPTIONAL_KEYS) {
    if (Object.hasOwn(decoded, key)) candidate[key] = decoded[key];
  }

  let definition: ActionDefinition;
  try {
    definition = ActionDefinitionSchema.parse(candidate);
  } catch (error) {
    const detail =
      error instanceof z.ZodError
        ? error.issues.map((issue) => `${issue.path.join(".") || "(根)"}: ${issue.message}`).join("；")
        : errorText(error);
    throw new Error(`${at} 定义形状非法：${detail}`);
  }
  for (const key of ["id", "name", "description"] as const) {
    if (definition[key].trim() === "") {
      throw new Error(`${at} 的 ${key} 必须是非空字符串`);
    }
  }
  const rawTags = readTerminal(normalized, elementDecl, "id.tags");
  const rawDetags = readTerminal(normalized, elementDecl, "id.detags");
  const rawExtendTags = readTerminal(normalized, elementDecl, "id.extend_tags");
  const tags: TagChains = Array.isArray(rawTags) ? (rawTags as TagChains).map((chain) => [...chain]) : [];
  const detags: string[] = Array.isArray(rawDetags) ? [...(rawDetags as string[])] : [];
  const extendTags: TagExtendRule[] = Array.isArray(rawExtendTags)
    ? (rawExtendTags as TagExtendRule[]).map((rule) => ({ when: [...rule.when], add: [...rule.add] }))
    : [];
  return {
    definition,
    tags,
    ...(detags.length > 0 ? { detags } : {}),
    ...(extendTags.length > 0 ? { extend_tags: extendTags } : {}),
    ...(activeWhen !== undefined ? { activeWhen } : {}),
  };
}

// ---------------------------------------------------------------------------
// 阶段表达式与路径作用域校验
// ---------------------------------------------------------------------------

interface StageCompileContext {
  template: VarsTemplate;
  inputRoles: ReadonlyMap<string, "{actor}" | "{target}" | null>;
  selectorMap: ReadonlyMap<string, CompiledActionSelector>;
  /** 动作内已声明的阶段变量名（含当前阶段已编译的前序变量）。 */
  stageVarNames: Set<string>;
  /** 前序阶段与当前阶段的全部已声明变量名（供闭包校验）。 */
  visibleVars: Set<string>;
  requiresTarget: boolean;
  at: string;
}

interface TokenClassification {
  referencesTarget: boolean;
}

/** 模板路径存在性校验（读取用相对路径；世界/角色根各自独立）。 */
function assertTemplateRelativePath(
  root: "world" | "character",
  relative: string,
  template: VarsTemplate,
  at: string,
): void {
  const normalized = normalizeIdLookupsForTemplate(relative);
  try {
    if (root === "world") {
      resolveDeclPath(template.world, normalized);
    } else {
      const abs = parseAbsPath(`characters[*].${normalized}`);
      resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: true });
    }
  } catch (error) {
    throw new Error(`${at} 路径 "${relative}" 不可解析：${errorText(error)}`);
  }
}

/** 校验 matched.<relPath> 是否指向 character 下带 dice_sum 公式的 string 末端。 */
function assertMatchedDiceSumPath(relPath: string, template: VarsTemplate, at: string): void {
  if (relPath === "") {
    throw new Error(`${at} 的 matched. 路径不能为空`);
  }
  let decl: DeclNode;
  try {
    decl = resolveDeclPath(template.character, relPath);
  } catch (error) {
    throw new Error(`${at} 的 matched.${relPath} 不可解析：${errorText(error)}`);
  }
  if (decl.kind !== "terminal" || decl.valueType !== "string" || decl.formula?.kind !== "dice_sum") {
    throw new Error(
      `${at} 的 "matched.${relPath}" 必须指向 character 下带 dice_sum 公式的 string 末端`,
    );
  }
}

/** 校验并分类一个表达式引用标识符（inputs/阶段变量/作用域路径/选择器/matched）。 */
function classifyExpressionToken(token: string, ctx: StageCompileContext, at: string): TokenClassification {
  if (token.startsWith("matched.")) {
    assertMatchedDiceSumPath(token.slice("matched.".length), ctx.template, at);
    return { referencesTarget: false };
  }
  if (token.startsWith("selected.")) {
    const rest = token.slice("selected.".length);
    const dot = rest.indexOf(".");
    const name = dot < 0 ? rest : rest.slice(0, dot);
    const selector = ctx.selectorMap.get(name);
    if (selector === undefined) {
      throw new Error(`${at} 引用了未声明的选择器 "${name}"（${token}）`);
    }
    if (dot >= 0) {
      const relative = rest.slice(dot + 1);
      try {
        resolveDeclPath(selector.elementDecl, normalizeIdLookupsForTemplate(relative));
      } catch (error) {
        throw new Error(`${at} 的选择器路径 "${token}" 不可解析：${errorText(error)}`);
      }
    }
    return { referencesTarget: false };
  }
  if (token.startsWith("actor.")) {
    assertTemplateRelativePath("character", token.slice("actor.".length), ctx.template, at);
    return { referencesTarget: false };
  }
  if (token.startsWith("world.")) {
    assertTemplateRelativePath("world", token.slice("world.".length), ctx.template, at);
    return { referencesTarget: false };
  }
  if (token.startsWith("target.")) {
    if (!ctx.requiresTarget) {
      throw new Error(`${at} 的动作未启用目标（requires_target = false），不得引用 "${token}"`);
    }
    assertTemplateRelativePath("character", token.slice("target.".length), ctx.template, at);
    return { referencesTarget: true };
  }
  if (token.includes(".")) {
    throw new Error(
      `${at} 的表达式路径 "${token}" 不支持：可用作用域为 actor.* / target.* / world.* / selected.<name>.* / matched.<relPath>`,
    );
  }
  if (testBareToken(token, ctx)) {
    const role = ctx.inputRoles.get(token);
    return { referencesTarget: role === "{target}" };
  }
  throw new Error(`${at} 引用了未声明的标识符 "${token}"`);
}

function testBareToken(token: string, ctx: StageCompileContext): boolean {
  return ctx.inputRoles.has(token) || ctx.visibleVars.has(token);
}

/** 编译并校验阶段表达式（允许骰子）。 */
function compileStageExpression(
  text: string,
  ctx: StageCompileContext,
  at: string,
  label: string,
): { formula: CompiledFormula; referencesTarget: boolean } {
  let formula: CompiledFormula;
  try {
    formula = compileScopedFormula(text, { allowDice: true, atPath: at, label });
  } catch (error) {
    throw new Error(`${at} 的 ${label} 编译失败：${errorText(error)}`);
  }
  let referencesTarget = false;
  for (const token of formula.variables) {
    const classified = classifyExpressionToken(token, ctx, `${at} 的 ${label}`);
    if (classified.referencesTarget) referencesTarget = true;
  }
  return { formula, referencesTarget };
}

/** 选择器路径校验（支持 selected.<name> 前缀与 {selected.<name>} 占位形态）。 */
function validateSelectorElementPath(
  path: string,
  ctx: StageCompileContext,
  at: string,
  label: string,
): { referencesTarget: boolean; selectedName?: string } {
  const braceMatch = /^\{selected\.([A-Za-z_][A-Za-z0-9_]*)\}(.*)$/.exec(path);
  let selectedName: string | undefined;
  let rest: string;
  if (braceMatch !== null) {
    selectedName = braceMatch[1]!;
    rest = braceMatch[2]!;
  } else {
    const plainMatch = /^selected\.([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(path);
    if (plainMatch !== null) {
      selectedName = plainMatch[1]!;
      rest = plainMatch[2]!;
    } else {
      rest = path;
    }
  }
  if (selectedName !== undefined) {
    const selector = ctx.selectorMap.get(selectedName);
    if (selector === undefined) {
      throw new Error(`${at} 的 ${label} 引用了未声明的选择器 "${selectedName}"`);
    }
    if (rest !== "" && !rest.startsWith(".") && !rest.startsWith("[")) {
      throw new Error(`${at} 的 ${label} 路径 "${path}" 在选择器之后语法非法`);
    }
    const relative = rest.startsWith(".") ? rest.slice(1) : rest.startsWith("[") ? rest : "";
    if (relative !== "") {
      try {
        resolveDeclPath(selector.elementDecl, normalizeIdLookupsForTemplate(relative));
      } catch (error) {
        throw new Error(`${at} 的 ${label} 路径 "${path}" 不可解析：${errorText(error)}`);
      }
    }
    return { referencesTarget: false, selectedName };
  }
  const resolved = resolveActionDecl(path, ctx.template, `${at} 的 ${label}`);
  const referencesTarget = resolved.binding.role === "{target}";
  if (referencesTarget && !ctx.requiresTarget) {
    throw new Error(`${at} 的动作未启用目标（requires_target = false），不得引用目标路径 "${path}"`);
  }
  return { referencesTarget };
}

/** 选择器复制的目标根选择子校验。 */
function validateCopyTargetRoot(
  target: string,
  ctx: StageCompileContext,
  at: string,
): { referencesTarget: boolean } {
  if (target === "world" || target === "{actor}") return { referencesTarget: false };
  if (target === "{target}") {
    if (!ctx.requiresTarget) {
      throw new Error(`${at} 的动作未启用目标（requires_target = false），不得引用 {target}`);
    }
    return { referencesTarget: true };
  }
  const match = /^(?:\{selected\.([A-Za-z_][A-Za-z0-9_]*)\}|selected\.([A-Za-z_][A-Za-z0-9_]*))$/.exec(target);
  if (match !== null) {
    const name = match[1] ?? match[2]!;
    if (!ctx.selectorMap.has(name)) {
      throw new Error(`${at} 的 copy.target 引用了未声明的选择器 "${name}"`);
    }
    return { referencesTarget: false };
  }
  throw new Error(
    `${at} 的 copy.target "${target}" 非法：可用 world / {actor} / {target} / selected.<name>`,
  );
}

/** 校验通知文案中的 `{matched.<relPath>}` 与 `${...matched...}` 引用。 */
function validateMatchedInNotice(text: string, template: VarsTemplate, at: string): void {
  for (const match of text.matchAll(/(?<!\$)\{matched\.([^}\s]+)\}/g)) {
    assertMatchedDiceSumPath(match[1] ?? "", template, at);
  }
  for (const match of text.matchAll(/\$\{([^}]+)\}/g)) {
    const expr = (match[1] ?? "").trim();
    if (!expr.includes("matched.")) continue;
    try {
      const formula = compileScopedFormula(expr, { allowDice: false, atPath: at, label: "notice" });
      for (const token of formula.variables) {
        if (token.startsWith("matched.")) {
          assertMatchedDiceSumPath(token.slice("matched.".length), template, at);
        }
      }
    } catch (error) {
      if (expr.startsWith("matched.")) {
        assertMatchedDiceSumPath(expr.slice("matched.".length), template, at);
      } else {
        throw error;
      }
    }
  }
}

/** 通知文案是否引用目标占位/目标作用域。 */
function noticeReferencesTarget(text: string): boolean {
  if (text.includes("{target}")) return true;
  const placeholders = text.match(/\$\{[^}]+\}/g) ?? [];
  for (const placeholder of placeholders) {
    const expr = placeholder.slice(2, -1).trim();
    if (expr.startsWith("target.") || expr === "target") return true;
  }
  return false;
}

interface CompileOpResult {
  op: CompiledActionOp;
  referencesTarget: boolean;
}

function compileOp(
  op: ActionOp,
  ctx: StageCompileContext,
  at: string,
): CompileOpResult {
  switch (op.kind) {
    case "set": {
      if (op.path.includes("[id=")) {
        throw new Error(`${at} 的 set 路径不支持 [id=...] 寻址`);
      }
      const resolved = resolveActionDecl(op.path, ctx.template, `${at} 的 set`);
      if (resolved.decl.kind !== "terminal" || !isScalarTerminal(resolved.decl)) {
        throw new Error(`${at} 的 set 路径 "${op.path}" 必须解析到 number / string / boolean 末端`);
      }
      const valueType = resolved.decl.valueType;
      if ((op.op === "+=" || op.op === "-=") && valueType !== "number") {
        throw new Error(`${at} 的 set ${op.op} 只能用于 number 末端（${op.path}）`);
      }
      if (resolved.binding.role === "{target}" && !ctx.requiresTarget) {
        throw new Error(`${at} 的动作未启用目标（requires_target = false），不得写目标路径 "${op.path}"`);
      }
      const compiledExpr = compileStageExpression(op.expr, ctx, `${at} 的 set`, "expr");
      return {
        op: { kind: "set", path: resolved.binding, op: op.op, expr: compiledExpr.formula, valueType },
        referencesTarget: compiledExpr.referencesTarget || resolved.binding.role === "{target}",
      };
    }
    case "copy": {
      const fromCheck = validateSelectorElementPath(op.from, ctx, at, "copy.from");
      const toIsCategory = op.to === "category";
      const toCheck = toIsCategory
        ? { referencesTarget: false }
        : validateSelectorElementPath(op.to, ctx, at, "copy.to");
      let targetCheck = { referencesTarget: false };
      if (op.target !== undefined) {
        targetCheck = validateCopyTargetRoot(op.target, ctx, at);
      }
      const result: CompiledActionOp = {
        kind: "copy",
        from: op.from,
        to: op.to,
        preserveTags: op.preserve_tags === true,
        asRef: op.as_ref === true,
      };
      if (op.overflow !== undefined) result.overflow = op.overflow;
      if (op.target !== undefined) result.target = op.target;
      return {
        op: result,
        referencesTarget:
          fromCheck.referencesTarget || toCheck.referencesTarget || targetCheck.referencesTarget,
      };
    }
    case "remove": {
      const check = validateSelectorElementPath(op.target, ctx, at, "remove.target");
      return {
        op: { kind: "remove", target: op.target },
        referencesTarget: check.referencesTarget,
      };
    }
    case "apply_status": {
      if (op.target === "{target}" && !ctx.requiresTarget) {
        throw new Error(`${at} 的动作未启用目标（requires_target = false），不得向 {target} 施加状态`);
      }
      return {
        op: { kind: "apply_status", target: op.target, status: clonePlain(op.status) },
        referencesTarget: op.target === "{target}",
      };
    }
    case "remove_status": {
      if (op.target === "{target}" && !ctx.requiresTarget) {
        throw new Error(`${at} 的动作未启用目标（requires_target = false），不得移除 {target} 的状态`);
      }
      const compiled: CompiledActionOp = { kind: "remove_status", target: op.target };
      if (op.status_id !== undefined) compiled.statusId = op.status_id;
      if (op.status_name !== undefined) compiled.statusName = op.status_name;
      if (op.tag !== undefined) compiled.tag = op.tag;
      return { op: compiled, referencesTarget: op.target === "{target}" };
    }
    case "trigger_gm":
      return { op: { kind: "trigger_gm" }, referencesTarget: false };
    case "notice": {
      const compiled: CompiledActionOp = { kind: "notice", text: op.text };
      if (op.idempotent_key !== undefined) compiled.idempotentKey = op.idempotent_key;
      validateMatchedInNotice(op.text, ctx.template, `${at} 的通知`);
      const refs = noticeReferencesTarget(op.text);
      if (refs && !ctx.requiresTarget) {
        throw new Error(`${at} 的动作未启用目标（requires_target = false），通知不得引用 {target}`);
      }
      return { op: compiled, referencesTarget: refs };
    }
  }
  const unexpected: never = op;
  throw new Error(`${at} 的未知操作：${JSON.stringify(unexpected)}`);
}

function compileOps(
  ops: readonly ActionOp[],
  ctx: StageCompileContext,
  at: string,
): { ops: CompiledActionOp[]; referencesTarget: boolean } {
  const compiled: CompiledActionOp[] = [];
  let referencesTarget = false;
  for (const [index, op] of ops.entries()) {
    const result = compileOp(op, ctx, `${at} 的 ops[${index}]`);
    compiled.push(result.op);
    if (result.referencesTarget) referencesTarget = true;
  }
  return { ops: compiled, referencesTarget };
}

interface CompileStageResult {
  stage: CompiledActionStage;
  referencesTarget: boolean;
}

/** 编译单个阶段（vars → gate → ops → on_fail，推断作用域与目标引用）。 */
function compileStage(
  stage: ActionDefinition["stages"][number],
  index: number,
  ctx: StageCompileContext,
  at: string,
): CompileStageResult {
  const stageAt = `${at} 的 stages[${index}]`;
  let referencesTarget = false;
  const stageVars: CompiledStageVar[] = [];
  for (const [varIndex, variable] of (stage.vars ?? []).entries()) {
    const varAt = `${stageAt} 的 vars[${varIndex}]`;
    if (!INPUT_NAME_PATTERN.test(variable.name)) {
      throw new Error(`${varAt} 的 name "${variable.name}" 不是合法标识符`);
    }
    if (RESULT_NAME_PATTERN.test(variable.name) || SCOPE_ROOT_NAMES.has(variable.name)) {
      throw new Error(`${varAt} 的 name "${variable.name}" 是保留名`);
    }
    if (ctx.inputRoles.has(variable.name) || ctx.selectorMap.has(variable.name)) {
      throw new Error(`${varAt} 的 name "${variable.name}" 与输入或选择器重名`);
    }
    if (ctx.stageVarNames.has(variable.name)) {
      throw new Error(`${varAt} 的 name "${variable.name}" 在动作内重复`);
    }
    const compiled = compileStageExpression(variable.expr, ctx, varAt, "vars.expr");
    if (compiled.referencesTarget) referencesTarget = true;
    stageVars.push({ name: variable.name, expr: compiled.formula });
    ctx.stageVarNames.add(variable.name);
    ctx.visibleVars.add(variable.name);
  }

  let gate: CompiledFormula | undefined;
  if (stage.gate !== undefined) {
    const compiledGate = compileStageExpression(stage.gate, ctx, stageAt, "gate");
    gate = compiledGate.formula;
    if (compiledGate.referencesTarget) referencesTarget = true;
  }

  const opsResult = compileOps(stage.ops, ctx, stageAt);
  if (opsResult.referencesTarget) referencesTarget = true;

  let onFail: CompiledStageOnFail | undefined;
  if (stage.on_fail !== undefined) {
    const failAt = `${stageAt} 的 on_fail`;
    const failOps = compileOps(stage.on_fail.ops ?? [], ctx, failAt);
    if (failOps.referencesTarget) referencesTarget = true;
    if (stage.on_fail.notice !== undefined) {
      validateMatchedInNotice(stage.on_fail.notice, ctx.template, `${failAt} 的通知`);
      const refs = noticeReferencesTarget(stage.on_fail.notice);
      if (refs && !ctx.requiresTarget) {
        throw new Error(`${failAt} 的通知不得引用 {target}（requires_target = false）`);
      }
      if (refs) referencesTarget = true;
    }
    onFail = { ops: failOps.ops, stop: stage.on_fail.stop !== false };
    if (stage.on_fail.notice !== undefined) onFail.notice = stage.on_fail.notice;
  }

  if (stage.notice !== undefined) {
    validateMatchedInNotice(stage.notice, ctx.template, `${stageAt} 的通知`);
    const refs = noticeReferencesTarget(stage.notice);
    if (refs && !ctx.requiresTarget) {
      throw new Error(`${stageAt} 的通知不得引用 {target}（requires_target = false）`);
    }
    if (refs) referencesTarget = true;
  }

  if (referencesTarget && !ctx.requiresTarget) {
    throw new Error(`${stageAt} 引用了目标，但动作 requires_target = false`);
  }

  const scope = stage.scope ?? (referencesTarget ? "per_target" : "once");
  const compiledStage: CompiledActionStage = {
    scope,
    vars: stageVars,
    ops: opsResult.ops,
  };
  if (stage.id !== undefined) compiledStage.id = stage.id;
  if (gate !== undefined) compiledStage.gate = gate;
  if (onFail !== undefined) compiledStage.onFail = onFail;
  if (stage.notice !== undefined) compiledStage.notice = stage.notice;
  return { stage: compiledStage, referencesTarget };
}

/** 编译单个定义（路径/表达式/选择器/阶段；错误消息带 id）。 */
function compileDefinition(
  definition: ActionDefinition,
  template: VarsTemplate,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
  activeWhen?: string | undefined,
): CompiledAction {
  const at = `动作 "${definition.id}"`;
  const requiredAbilities = [...(definition.required_abilities ?? [])];
  if (abilitiesRegistry !== undefined && Object.keys(abilitiesRegistry.abilities).length > 0) {
    for (const name of requiredAbilities) {
      if (!Object.hasOwn(abilitiesRegistry.abilities, name)) {
        throw new Error(`${at} 的 required_abilities 引用了未注册的能力 "${name}"`);
      }
    }
  }
  const requiresTarget = definition.requires_target !== false;
  const consumesActionSlot = definition.consumes_action_slot !== false;

  const inputNames = new Set<string>();
  const inputRoles = new Map<string, "{actor}" | "{target}" | null>();
  const inputs: CompiledActionInput[] = [];
  for (const [index, input] of definition.inputs.entries()) {
    const inputAt = `${at} 的 inputs[${index}]`;
    if (!INPUT_NAME_PATTERN.test(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 不是合法标识符`);
    }
    if (RESULT_NAME_PATTERN.test(input.name) || SCOPE_ROOT_NAMES.has(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 是保留名（result / result<数字> / 作用域根）`);
    }
    if (inputNames.has(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 在定义内重复`);
    }
    const resolved = resolveScalarPath(input.path, template, inputAt);
    if (resolved.binding.role === "{target}" && !requiresTarget) {
      throw new Error(`${inputAt} 引用了目标路径，但动作 requires_target = false`);
    }
    inputNames.add(input.name);
    inputRoles.set(input.name, resolved.binding.role);
    inputs.push({
      name: input.name,
      valueType: resolved.valueType,
      ...resolved.binding,
    });
  }

  const selectorNames = new Set<string>();
  const selectorMap = new Map<string, CompiledActionSelector>();
  const selectors: CompiledActionSelector[] = [];
  for (const [index, selector] of (definition.selectors ?? []).entries()) {
    const selectorAt = `${at} 的 selectors[${index}]`;
    if (!INPUT_NAME_PATTERN.test(selector.name)) {
      throw new Error(`${selectorAt} 的 name "${selector.name}" 不是合法标识符`);
    }
    if (
      RESULT_NAME_PATTERN.test(selector.name) ||
      SCOPE_ROOT_NAMES.has(selector.name) ||
      inputNames.has(selector.name)
    ) {
      throw new Error(`${selectorAt} 的 name "${selector.name}" 与保留名、输入重名`);
    }
    if (selectorNames.has(selector.name)) {
      throw new Error(`${selectorAt} 的 name "${selector.name}" 在定义内重复`);
    }
    if (selector.source.includes("[id=")) {
      throw new Error(`${selectorAt} 的 source 不支持 [id=...] 寻址`);
    }
    const sourcePath =
      selector.source.startsWith("world.") || selector.source.startsWith("characters.")
        ? selector.source
        : `characters.{actor}.${selector.source}`;
    const resolved = resolveActionDecl(sourcePath, template, `${selectorAt} 的 source`);
    if (resolved.binding.role === "{target}") {
      throw new Error(`${selectorAt} 的 source 只能指向行动者或世界（不支持 {target}）`);
    }
    if (resolved.binding.root === "character" && resolved.binding.role !== "{actor}") {
      throw new Error(`${selectorAt} 的 source 只能指向行动者或世界（不支持字面 CID）`);
    }
    if (resolved.decl.kind !== "array" && resolved.decl.kind !== "map") {
      throw new Error(`${selectorAt} 的 source "${selector.source}" 必须解析到数组或字典声明`);
    }
    let filter: string | undefined;
    if (selector.filter !== undefined) {
      filter = assertValidActiveWhen(selector.filter, selectorAt);
    }
    const compiledSelector: CompiledActionSelector = {
      name: selector.name,
      sourceRoot: resolved.binding.root,
      sourceRelative: resolved.binding.relative,
      elementDecl: resolved.decl.element,
      filterByTags: selector.filter_by_tags !== false,
      required: selector.required !== false,
    };
    if (filter !== undefined) compiledSelector.filter = filter;
    if (selector.label_path !== undefined) compiledSelector.labelPath = selector.label_path;
    if (selector.key_path !== undefined) compiledSelector.keyPath = selector.key_path;
    selectorNames.add(selector.name);
    selectorMap.set(selector.name, compiledSelector);
    selectors.push(compiledSelector);
  }

  const ctx: StageCompileContext = {
    template,
    inputRoles,
    selectorMap,
    stageVarNames: new Set<string>(),
    visibleVars: new Set<string>(),
    requiresTarget,
    at,
  };
  const stages: CompiledActionStage[] = [];
  for (const [index, stage] of definition.stages.entries()) {
    stages.push(compileStage(stage, index, ctx, at).stage);
  }
  validateMatchedInNotice(definition.notice, template, `${at} 的 notice`);

  const compiled: CompiledAction = {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    group: definition.group,
    inputs,
    selectors,
    stages,
    notice: definition.notice,
    requiredAbilities,
    targetAlive: definition.target_alive ?? "alive",
    consumesActionSlot,
    requiresTarget,
  };
  if (activeWhen !== undefined) compiled.activeWhen = activeWhen;
  return compiled;
}

// ---------------------------------------------------------------------------
// 元素数组 → 编译产物
// ---------------------------------------------------------------------------

function emptyActionSet(present: boolean): CompiledActionSet {
  return { present, entries: [], byId: new Map(), definitions: {}, byName: new Map(), raw: {} };
}

/**
 * 模板中的动作元素声明（`<根>.actions` 必须是结构化数组）；未声明 = null。
 * at 只用于报错定位（world.actions / characters.{cid}.actions）。
 */
function declaredActionElementDecl(
  template: VarsTemplate,
  root: "world" | "character",
  at: string,
): ContainerDecl | null {
  let decl: DeclNode;
  try {
    decl = template.resolve(root, "actions");
  } catch {
    return null;
  }
  if (decl.kind !== "array") throw new Error(`${at} 在变量模板中必须是结构化数组`);
  return decl.element;
}

/**
 * 按元素数组编译动作定义：每个元素必须是完整定义（接受外壳形或简写，按档内模板
 * normalize）；校验来源内 id/name 唯一、表达式/路径口径；返回编译产物 + 目录条目。
 */
function compileElements(
  elements: readonly unknown[],
  template: VarsTemplate,
  at: string,
  elementDecl: ContainerDecl,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
  refCtx?: RefResolveContext | undefined,
): CompiledActionSet {
  const entries: ActionCatalogEntry[] = [];
  const byId = new Map<string, ActionCatalogEntry>();
  const definitions: Record<string, CompiledAction> = {};
  const byName = new Map<string, CompiledAction>();
  const raw: Record<string, ActionDefinition> = {};
  const nameOwner = new Map<string, string>();

  for (const [index, element] of elements.entries()) {
    const elementAt = `${at}[${index}]`;
    const decoded = decodeActionElement(element, elementDecl, template, elementAt, refCtx);
    const { definition, tags, detags, extend_tags, activeWhen } = decoded;
    if (byId.has(definition.id)) {
      throw new Error(`${at} 目录 id 重复: ${definition.id}`);
    }
    const holder = nameOwner.get(definition.name);
    if (holder !== undefined) {
      throw new Error(
        `${at} 动作 name 重复: "${definition.name}"（${holder} 与 ${definition.id}；同一来源内必须唯一）`,
      );
    }
    nameOwner.set(definition.name, definition.id);
    const compiled = compileDefinition(definition, template, abilitiesRegistry, activeWhen);
    byId.set(definition.id, {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      group: definition.group,
      tags,
      ...(detags !== undefined && detags.length > 0 ? { detags } : {}),
      ...(extend_tags !== undefined && extend_tags.length > 0 ? { extend_tags } : {}),
      requiredAbilities: compiled.requiredAbilities,
      ...(activeWhen !== undefined ? { activeWhen } : {}),
    });
    entries.push(byId.get(definition.id)!);
    definitions[definition.id] = compiled;
    byName.set(definition.name, compiled);
    raw[definition.id] = definition;
  }

  return { present: true, entries, byId, definitions, byName, raw };
}

/**
 * 按元素数组编译公共动作定义（world.actions 的现算入口）。
 */
export function compileActionElements(
  elements: readonly unknown[],
  template: VarsTemplate,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
  refCtx?: RefResolveContext | undefined,
): CompiledActionSet {
  if (!Array.isArray(elements)) throw new Error("world.actions 必须是数组");
  if (elements.length === 0) return emptyActionSet(true);
  const elementDecl = declaredActionElementDecl(template, "world", "world.actions");
  if (elementDecl === null) throw new Error("world.actions 目录未在变量模板中声明");
  return compileElements(elements, template, "world.actions", elementDecl, abilitiesRegistry, refCtx);
}

/**
 * 从世界实例树读取并编译 world.actions（装配/续档/整代校验/动作执行共用）。
 */
export function compileWorldActions(
  world: Record<string, unknown>,
  template: VarsTemplate,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
): CompiledActionSet {
  const rawElements = world["actions"];
  if (rawElements === undefined) return emptyActionSet(false);
  if (!Array.isArray(rawElements)) throw new Error("world.actions 必须是数组");
  if (rawElements.length === 0) {
    declaredActionElementDecl(template, "world", "world.actions");
    return emptyActionSet(true);
  }
  return compileActionElements(rawElements, template, abilitiesRegistry, {
    ownerRoot: world,
    worldRoot: world,
  });
}

/**
 * 从角色树读取并编译私有动作定义（characters.{cid}.actions）。
 */
export function compileCharacterActions(
  state: Record<string, unknown>,
  template: VarsTemplate,
  at: string,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
  worldRoot?: unknown,
): CompiledActionSet {
  const rawElements = state["actions"];
  if (rawElements === undefined) return emptyActionSet(false);
  if (!Array.isArray(rawElements)) throw new Error(`${at} 必须是数组`);
  const elementDecl = declaredActionElementDecl(template, "character", at);
  if (elementDecl === null) throw new Error(`${at} 目录未在变量模板中声明`);
  if (rawElements.length === 0) return emptyActionSet(true);
  return compileElements(rawElements, template, at, elementDecl, abilitiesRegistry, {
    ownerRoot: state,
    worldRoot,
  });
}

/**
 * 执行者可见作用域的名字唯一闸：私有定义名不得与公共定义名相同。
 */
export function assertActionScopeNameUnique(
  publicSet: CompiledActionSet,
  privateSet: CompiledActionSet,
  at: string,
): void {
  for (const name of privateSet.byName.keys()) {
    if (publicSet.byName.has(name)) {
      throw new Error(`${at} 的动作名 "${name}" 与公共动作重名（执行者可见作用域内名字必须唯一）`);
    }
  }
}

/**
 * 整档动作作用域编译（装配/续档/整代提交同一口径）。
 */
export function compileActionScopes(
  world: Record<string, unknown>,
  characters: Readonly<Record<string, Record<string, unknown>>>,
  template: VarsTemplate,
  abilitiesRegistry?: AbilitiesRegistry | undefined,
): CompiledActionScopes {
  const publicSet = compileWorldActions(world, template, abilitiesRegistry);
  const byCharacter = new Map<string, CompiledActionSet>();
  for (const [cid, state] of Object.entries(characters)) {
    const at = `characters.${cid}.actions`;
    const privateSet = compileCharacterActions(state, template, at, abilitiesRegistry, world);
    assertActionScopeNameUnique(publicSet, privateSet, at);
    byCharacter.set(cid, privateSet);
  }
  return { publicSet, byCharacter };
}

/**
 * 动作通知文案：notice 模板里的 {actor} → 演员名、{target} → 「、」连接的目标名
 * （无目标 = "无目标"）；模板不含占位符时原样返回。纯函数供执行与投影重建共用。
 */
export function renderActionNotice(
  template: string,
  actorName: string,
  targetNames: readonly string[],
): string {
  const targetText = targetNames.length === 0 ? "无目标" : targetNames.join("、");
  return template.split("{actor}").join(actorName).split("{target}").join(targetText);
}
