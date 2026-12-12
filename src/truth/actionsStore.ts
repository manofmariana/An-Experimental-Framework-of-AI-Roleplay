/**
 * 动作定义（世界树与角色树的约定子树）：形状契约 + 编译与语义校验。
 *
 * 动作定义住在变量树的两处约定子树——公共 = `world.actions`，私有 =
 * `characters.{cid}.actions`；两处都是结构化数组，每个元素就是一份完整定义，
 * 严格键 = id / name / description / group / inputs / formulas / effects / notice
 * （八键必填，另允许可选第 9 键 required_abilities；多一个未声明键、少一个必填键都拒）。
 * required_abilities 是使用该动作所需的角色能力名（缺省 = 无要求）；给了能力注册表且
 * 注册表非空时，逐个校验能力名已登记（未注册 = 拒装）。`group` 是唯一的目标形态声明：false = 单体、true = 群体。
 * `id` 与 `name` 在各自来源内唯一；执行者可见作用域内 `name` 还不得与公共定义重名
 * （私有不得覆盖公共，跨角色私有可同名，见 assertActionScopeNameUnique /
 * compileActionScopes）。公共元素 `id` 末端的外壳 tags 是该动作的可见性挂载
 * （truth/actionCatalog）；私有元素恒对属主可见。
 *
 * 元素按档内变量模板解码：inputs / effects 是嵌套结构化数组（元素内 field 为末端外壳），
 * formulas 是 string_list 末端（数组元素内的嵌套数组由模板解析支持）。解码后过
 * ActionDefinitionSchema（strict）再编译。
 *
 * 路径 = 绝对真值路径，按档内变量模板解析：
 * - world.<相对路径> → 世界根（template.world）；
 * - characters.{actor}.<相对路径> / characters.{target}.<相对路径> → 角色根
 *   （template.character：框架字段与作者变量同树；占位段解析时以目录通配代替）；
 * 占位段必须独占一段且只能出现在 CID 位；{target} 恒可用；不支持字面 CID；
 * 路径终点必须是 number 末端；时间系统分支只能经调度时钟推进；通配下标 [*] 不接受
 * （执行期一次性落账，必须指向具体末端）。
 *
 * formulas = 非空公式数组（按序求值）：第 i 项结果标识符 = result{i}（1 起），
 * result 是 result1 的别名；inputs 的 name 不得占用 result / result<数字>。
 * 公式闭包：每个公式引用的标识符 ⊆ inputs 名集合。
 *
 * 静态分类（供执行链决定"逐目标"还是"一次性"）：onceFormula = 不含骰子项 **且**
 * 未引用任何 role 为 {target} 的 input——其结果对全部目标相同。effects.expr 缺省 "result"：
 * - role = {target} 的效果逐目标执行，expr 闭包 ⊆ 全部 input 名 ∪ 全部结果别名；
 * - role ≠ {target} 的效果一次性执行，expr 闭包 ⊆ 一次性 input 名 ∪ onceFormula 的结果
 *   别名（result 别名仅在 result1 为 onceFormula 时可用）。
 *
 * 本模块不实现执行（无投骰/落账）；编译产物供执行链消费。执行者作用域目录（公共可见 ∪
 * 私有）与可见性求值在 truth/actionCatalog.ts（按当前树内元素现算，不做双源对拍）。
 */
import { z } from "zod";
import { compileFormula, type CompiledFormula } from "../shared/formula.js";
import type { AbilitiesRegistry } from "../vars/abilities.js";
import { assertValidActiveWhen } from "../vars/activeWhen.js";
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
import { normalizeInstance, readTerminal, type TagMount } from "../vars/tree.js";
import type { ActionCatalogEntry } from "./actionCatalog.js";

// ---------------------------------------------------------------------------
// 形状契约
// ---------------------------------------------------------------------------

/** effect 落账算子：覆盖/加/减。 */
export const ACTION_EFFECT_OPS = ["=", "+=", "-="] as const;
export type ActionEffectOp = (typeof ACTION_EFFECT_OPS)[number];

/** 动作允许目标生命态：alive = 仅存活（缺省）/ dead = 仅已死亡 / any = 不限生死。 */
export const ACTION_TARGET_ALIVE_MODES = ["alive", "dead", "any"] as const;
export type ActionTargetAliveMode = (typeof ACTION_TARGET_ALIVE_MODES)[number];

/** 动作元素的严格键（八键必填；可选第 9 键 required_abilities，多/少必填键都拒）。 */
export const ACTION_DEFINITION_KEYS = [
  "id",
  "name",
  "description",
  "group",
  "inputs",
  "formulas",
  "effects",
  "notice",
] as const;
export type ActionDefinitionKey = (typeof ACTION_DEFINITION_KEYS)[number];

/** 可选的动作元素键（可缺省，出现了仍须通过 schema/types 声明）。 */
export const ACTION_DEFINITION_OPTIONAL_KEYS = ["required_abilities", "target_alive"] as const;

/** 输入声明：name 供公式引用，path 指向档内变量末端。 */
export const ActionInputSchema = z
  .object({
    name: z.string(),
    path: z.string().min(1),
  })
  .strict();

/** 数值效果：expr 缺省 = "result"（第 1 条公式的求值结果）。 */
export const ActionEffectSchema = z
  .object({
    path: z.string().min(1),
    op: z.enum(ACTION_EFFECT_OPS),
    expr: z.string().min(1).optional(),
  })
  .strict();

/** 单个动作定义（八键必需 + 可选 required_abilities，strict；formulas 非空；group = 唯一目标形态声明）。 */
export const ActionDefinitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().min(1),
    group: z.boolean(),
    inputs: z.array(ActionInputSchema),
    formulas: z.array(z.string().min(1)).min(1),
    effects: z.array(ActionEffectSchema),
    notice: z.string().min(1),
    /** 使用该动作所需的角色能力名（缺省 = 无要求）。 */
    required_abilities: z.array(z.string().min(1)).optional(),
    /** 允许目标生命态（缺省 = "alive"：仅限存活目标）。 */
    target_alive: z.enum(ACTION_TARGET_ALIVE_MODES).optional(),
  })
  .strict();
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>;

// ---------------------------------------------------------------------------
// 编译产物
// ---------------------------------------------------------------------------

/** 公式引用的合法标识符名形。 */
const INPUT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 结果标识符保留名形（result / result<数字>）：inputs 不得占用。 */
const RESULT_NAME_PATTERN = /^result(?:\d+)?$/;

/** 第 index 项公式（0 起）的结果标识符。 */
export function actionResultName(index: number): string {
  return `result${index + 1}`;
}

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
}

/** 编译后的效果绑定（expr 缺省按 result 编译）。 */
export interface CompiledActionEffect extends ActionPathBinding {
  op: ActionEffectOp;
  expr: CompiledFormula;
}

/** 编译后的动作定义（供执行链消费；raw 定义另由 CompiledActionSet 携带）。 */
export interface CompiledAction {
  id: string;
  name: string;
  description: string;
  /** false = 单体（目标集恰好 1）；true = 群体（目标集 ≥1） */
  group: boolean;
  inputs: readonly CompiledActionInput[];
  /** 按序求值的公式（第 i 项结果标识符 = result{i}，1 起） */
  formulas: readonly CompiledFormula[];
  /** 与 formulas 同序：该公式是否为一次性（不含骰子且不引用目标输入） */
  onceFormulas: readonly boolean[];
  effects: readonly CompiledActionEffect[];
  notice: string;
  /** 使用该动作所需的角色能力名（缺省 = 无要求；按能力纯与过滤与执行期硬校验）。 */
  requiredAbilities: readonly string[];
  /** 允许目标生命态（缺省 = "alive"：仅限存活目标）。 */
  targetAlive: ActionTargetAliveMode;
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

/**
 * 校验一条绝对真值路径并解析到 number 末端；at 只用于报错定位。
 */
function resolveActionPath(path: string, template: VarsTemplate, at: string): ActionPathBinding {
  let segments: string[];
  try {
    segments = splitVarPath(path);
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
    assertNumberTerminal(template.world, relative, path, at);
    return { path, root: "world", relative, role: null };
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
    assertCharacterNumberTerminal(relative, template, path, at);
    return { path, root: "character", relative, role };
  }

  throw new Error(`${at} 路径 "${path}" 必须以 world. 或 characters. 开头`);
}

/** 同根相对路径必须解析到 number 末端（inputs/effects 都是数值读写）。 */
function assertNumberTerminal(root: DeclNode, relative: string, path: string, at: string): void {
  let decl: DeclNode;
  try {
    decl = resolveDeclPath(root, relative);
  } catch (error) {
    throw new Error(`${at} 路径 "${path}" 不可解析：${errorText(error)}`);
  }
  if (decl.kind !== "terminal" || decl.valueType !== "number") {
    throw new Error(`${at} 路径 "${path}" 必须解析到 number 末端`);
  }
}

/**
 * 角色路径（占位段以目录通配 [*] 代替）按合并后的 character 根声明解析到 number 末端：
 * 框架字段与作者变量同一棵树，`vars` 层不是合法的路径段。
 */
function assertCharacterNumberTerminal(
  relative: string,
  template: VarsTemplate,
  path: string,
  at: string,
): void {
  let decl: DeclNode;
  try {
    const abs = parseAbsPath(`characters[*].${relative}`);
    decl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: true });
  } catch (error) {
    throw new Error(`${at} 路径 "${path}" 不可解析：${errorText(error)}`);
  }
  if (decl.kind !== "terminal" || decl.valueType !== "number") {
    throw new Error(`${at} 路径 "${path}" 必须解析到 number 末端`);
  }
}

/** 编译表达式，错误消息带动作与字段定位。 */
function compileAt(text: string, at: string): CompiledFormula {
  try {
    return compileFormula(text);
  } catch (error) {
    throw new Error(`${at} 公式编译失败：${errorText(error)}`);
  }
}

/** 标识符闭包闸：引用集合必须 ⊆ 允许集合。 */
function assertClosure(compiled: CompiledFormula, allowed: ReadonlySet<string>, at: string): void {
  for (const variable of compiled.variables) {
    if (!allowed.has(variable)) {
      throw new Error(`${at} 引用了未声明的标识符 "${variable}"（表达式：${compiled.expr}）`);
    }
  }
}

/**
 * 一次性效果闭包闸：引用集合必须 ⊆ 一次性 input 名 ∪ onceFormula 结果别名。
 * 越界一律报"不能引用目标输入/目标相关结果"（含普通输入越界：该输入只属于逐目标执行）。
 */
function assertOnceEffectClosure(
  compiled: CompiledFormula,
  allowed: ReadonlySet<string>,
  at: string,
): void {
  for (const variable of compiled.variables) {
    if (allowed.has(variable)) continue;
    throw new Error(
      `${at} 的 expr 一次性效果不能引用目标输入/目标相关结果（"${variable}"；表达式：${compiled.expr}）`,
    );
  }
}

/** 严格键闸：八键必填 + 可选 required_abilities；其余键一律拒（消息带元素定位）。 */
function assertDefinitionKeys(element: Record<string, unknown>, at: string): void {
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
  tags: TagMount[];
  activeWhen?: string | undefined;
}

/**
 * 解码一个 actions 元素：若带 `ref` 则先按 Overlay 展开，提取可选 `active_when` 并校验，
 * 再按档内模板 normalize（接受外壳或简写），逐字段读值后过八键必需 + 可选键的 strict 形状闸。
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
  for (const [k, v] of Object.entries(effectiveElement)) {
    if (k === "ref" || k === "active_when") continue;
    stripped[k] = v;
  }

  assertDefinitionKeys(stripped, at);
  let normalized: Record<string, unknown>;
  try {
    normalized = normalizeInstance(stripped, elementDecl, at) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${at} 元素结构非法：${errorText(error)}`);
  }

  const read = (path: string): unknown => readTerminal(normalized, elementDecl, path);

  const inputsRaw = normalized["inputs"];
  if (!Array.isArray(inputsRaw)) throw new Error(`${at} 的 inputs 必须是数组`);
  const inputs = inputsRaw.map((_item, index) => ({
    name: read(`inputs[${index}].name`),
    path: read(`inputs[${index}].path`),
  }));

  const effectsRaw = normalized["effects"];
  if (!Array.isArray(effectsRaw)) throw new Error(`${at} 的 effects 必须是数组`);
  const effects = effectsRaw.map((_item, index) => {
    const effect: Record<string, unknown> = {
      path: read(`effects[${index}].path`),
      op: read(`effects[${index}].op`),
    };
    // 可选 expr：无实例则交给 ActionEffectSchema 的缺省语义（编译时回落 result）
    const rawEffect = effectsRaw[index] as Record<string, unknown>;
    if (isPlainObject(rawEffect) && Object.hasOwn(rawEffect, "expr")) {
      effect["expr"] = read(`effects[${index}].expr`);
    }
    return effect;
  });

  const candidate = {
    id: read("id"),
    name: read("name"),
    description: read("description"),
    group: read("group"),
    inputs,
    formulas: read("formulas"),
    effects,
    notice: read("notice"),
    ...(Object.hasOwn(stripped, "required_abilities")
      ? { required_abilities: read("required_abilities") }
      : {}),
    ...(Object.hasOwn(stripped, "target_alive")
      ? { target_alive: read("target_alive") }
      : {}),
  };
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
  const tags = read("id.tags");
  return {
    definition,
    tags: Array.isArray(tags) ? [...(tags as TagMount[])] : [],
    ...(activeWhen !== undefined ? { activeWhen } : {}),
  };
}

/** 编译单个定义（路径/公式/闭包/一次性分类/能力声明；错误消息带 id）。 */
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
  const inputNames = new Set<string>();
  const inputs: CompiledActionInput[] = [];
  for (const [index, input] of definition.inputs.entries()) {
    const inputAt = `${at} 的 inputs[${index}]`;
    if (!INPUT_NAME_PATTERN.test(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 不是合法标识符`);
    }
    if (RESULT_NAME_PATTERN.test(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 是结果保留名（result / result<数字>）`);
    }
    if (inputNames.has(input.name)) {
      throw new Error(`${inputAt} 的 name "${input.name}" 在定义内重复`);
    }
    inputNames.add(input.name);
    inputs.push({
      name: input.name,
      ...resolveActionPath(input.path, template, inputAt),
    });
  }

  const formulas = definition.formulas.map((text, index) =>
    compileAt(text, `${at} 的 formulas[${index}]`),
  );
  for (const [index, formula] of formulas.entries()) {
    assertClosure(formula, inputNames, `${at} 的 formulas[${index}]`);
  }

  // 一次性分类：无骰子且不引用任何目标输入 → 结果对全部目标相同
  const targetInputNames = new Set(
    inputs.filter((input) => input.role === "{target}").map((input) => input.name),
  );
  const onceFormulas = formulas.map(
    (formula) => !formula.hasDice && !formula.variables.some((name) => targetInputNames.has(name)),
  );
  const onceInputNames = new Set(
    inputs.filter((input) => input.role !== "{target}").map((input) => input.name),
  );
  const allResultNames = new Set<string>(formulas.map((_formula, index) => actionResultName(index)));
  allResultNames.add("result");
  const onceResultNames = new Set<string>();
  for (const [index, once] of onceFormulas.entries()) {
    if (once) onceResultNames.add(actionResultName(index));
  }
  if (onceFormulas[0] === true) onceResultNames.add("result");

  const targetEffectAllowed = new Set([...inputNames, ...allResultNames]);
  const onceEffectAllowed = new Set([...onceInputNames, ...onceResultNames]);
  const effects: CompiledActionEffect[] = definition.effects.map((effect, index) => {
    const effectAt = `${at} 的 effects[${index}]`;
    const binding = resolveActionPath(effect.path, template, effectAt);
    const expr = compileAt(effect.expr ?? "result", `${effectAt} 的 expr`);
    if (binding.role === "{target}") {
      assertClosure(expr, targetEffectAllowed, `${effectAt} 的 expr`);
    } else {
      assertOnceEffectClosure(expr, onceEffectAllowed, `${effectAt} 的 expr`);
    }
    return { op: effect.op, expr, ...binding };
  });

  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    group: definition.group,
    inputs,
    formulas,
    onceFormulas,
    effects,
    notice: definition.notice,
    requiredAbilities,
    targetAlive: definition.target_alive ?? "alive",
    ...(activeWhen !== undefined ? { activeWhen } : {}),
  };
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
 * 按元素数组编译动作定义：每个元素必须是完整八键定义（接受外壳形或简写，按档内模板
 * normalize）；校验来源内 id/name 唯一、公式/路径口径；返回编译
 * 产物 + 目录条目。at = 错误定位前缀（"world.actions" / "characters.C1001.actions"）。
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
    const { definition, tags, activeWhen } = decoded;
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
 * 元素可接受外壳形或简写（按档内模板 normalize）；每个元素必须是完整定义。
 * 校验 id/name 唯一、公式/路径口径、能力声明登记；返回编译产物 + 目录条目。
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
 * 缺键 = 空动作集（present=false）；空数组只校验声明形态（声明存在但类型不是
 * 结构化数组 = 拒装）。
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
 * 缺键 = 空动作集（present=false）；带键但模板未声明 / 不是结构化数组 = 拒装
 * （"有实例无声明 = 拒绝"的既有纪律）。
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
 * 执行者可见作用域的名字唯一闸：私有定义名不得与公共定义名相同（同名时私有本可覆盖
 * 公共，但正常情况一律拒绝；不同角色的私有之间可同名）。at = 私有来源定位。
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
 * 整档动作作用域编译（装配/续档/整代提交同一口径）：公共 world.actions + 每个角色的
 * 私有 actions，逐角色校验私有与公共的名字冲突；任何形状/语义违规即抛错。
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
