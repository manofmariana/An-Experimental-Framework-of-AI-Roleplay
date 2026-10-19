/**
 * 自定义动作定义（actions.json 第八真相文件）：形状契约 + 加载期语义校验 + 纯内存容器。
 *
 * 文件形状 = {actions: {actionId: 定义}}，定义只允许 name/description/target/inputs/formulas/
 * effects/notice 七个键（strict）。本模块分两层：
 * - ActionsFileSchema 只做形状（未知键/类型/非空字符串/枚举）；
 * - parseActionsFile 编译公式并校验路径口径（形状通过后执行）。
 *
 * 路径 = 绝对真值路径，按档内变量模板解析：
 * - world.<相对路径> → 世界根（template.world）；
 * - characters.{actor}.vars.<相对路径> / characters.{target}.vars.<相对路径> →
 *   角色作者子树（template.characterVars，系统声明分支天然不可写）；
 * 占位段必须独占一段且只能出现在 CID 位；{target} 仅当 target ≠ "none" 时可用；
 * 不支持字面 CID；路径终点必须是 number 末端；时间系统分支只能经调度时钟推进；
 * 通配下标 [*] 不接受（执行期一次性落账，必须指向具体末端）。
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
 * 本模块不实现执行（无投骰/落账）；编译产物供执行链消费。
 */
import { z } from "zod";
import { compileFormula, type CompiledFormula } from "../shared/formula.js";
import {
  resolveDeclPath,
  splitVarPath,
  type DeclNode,
  type VarsTemplate,
} from "../vars/template.js";

// ---------------------------------------------------------------------------
// 形状契约
// ---------------------------------------------------------------------------

/** 目标形态：none = 无目标；character = 单个角色；characters = 一个或多个角色。 */
export const ACTION_TARGETS = ["none", "character", "characters"] as const;
export type ActionTarget = (typeof ACTION_TARGETS)[number];

/** effect 落账算子：覆盖/加/减。 */
export const ACTION_EFFECT_OPS = ["=", "+=", "-="] as const;
export type ActionEffectOp = (typeof ACTION_EFFECT_OPS)[number];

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

/** 单个动作定义（七键，strict；formulas 非空）。 */
export const ActionDefinitionSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    target: z.enum(ACTION_TARGETS),
    inputs: z.array(ActionInputSchema),
    formulas: z.array(z.string().min(1)).min(1),
    effects: z.array(ActionEffectSchema),
    notice: z.string().min(1),
  })
  .strict();
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>;

/** actions.json 文件 codec（顶层只允许 actions）。 */
export const ActionsFileSchema = z
  .object({
    actions: z.record(z.string(), ActionDefinitionSchema),
  })
  .strict();
export type ActionsFile = z.infer<typeof ActionsFileSchema>;

/** 空动作表（世界包缺 actions.json 时的缺省内容）。 */
export function emptyActionsFile(): ActionsFile {
  return { actions: {} };
}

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

/** 路径绑定的解析口：root 决定执行期按世界根还是角色作者子树取值。 */
export interface ActionPathBinding {
  /** 路径原文（占位段保留，执行期代入实际 CID） */
  path: string;
  /** 解析基准：world = 世界根；character = 角色作者子树（不含系统声明分支） */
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

/** 编译后的动作定义（raw 用于落盘，本结构供执行链消费）。 */
export interface CompiledAction {
  id: string;
  name: string;
  description: string;
  target: ActionTarget;
  inputs: readonly CompiledActionInput[];
  /** 按序求值的公式（第 i 项结果标识符 = result{i}，1 起） */
  formulas: readonly CompiledFormula[];
  /** 与 formulas 同序：该公式是否为一次性（不含骰子且不引用目标输入） */
  onceFormulas: readonly boolean[];
  effects: readonly CompiledActionEffect[];
  notice: string;
}

/** parseActionsFile 的返回：raw = 通过形状闸的文件内容，compiled = 按 id 的编译产物。 */
export interface ParsedActionsFile {
  raw: ActionsFile;
  compiled: Record<string, CompiledAction>;
}

// ---------------------------------------------------------------------------
// 语义校验
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 校验一条绝对真值路径并解析到 number 末端。
 * target 参与 {target} 可用性判定；at 只用于报错定位。
 */
function resolveActionPath(
  path: string,
  template: VarsTemplate,
  target: ActionTarget,
  at: string,
): ActionPathBinding {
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
        `${at} 路径 "${path}" 的占位段 "${segment}" 非法：必须独占一段，且只能形如 characters.{actor}.vars.… 或 characters.{target}.vars.…`,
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
    if (role === "{target}" && target === "none") {
      throw new Error(`${at} 路径 "${path}" 引用了 {target}，但动作 target = "none"`);
    }
    if (segments[2] !== "vars") {
      throw new Error(`${at} 路径 "${path}" 必须形如 characters.${role}.vars.<相对路径>`);
    }
    if (segments.length < 4) {
      throw new Error(`${at} 路径 "${path}" 缺少 .vars. 之后的相对路径`);
    }
    const relative = path.slice(`characters.${role}.vars.`.length);
    assertNumberTerminal(template.characterVars, relative, path, at);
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

/**
 * 解析并校验 actions.json：先过形状闸，再逐定义编译公式、校验输入名与路径口径、
 * 分类一次性公式、按效果角色分派闭包。任何违规 = 抛错（装配/续档/提交前拒装或拒绝提交）。
 */
export function parseActionsFile(raw: unknown, template: VarsTemplate): ParsedActionsFile {
  const parsed = ActionsFileSchema.parse(raw);
  const compiled: Record<string, CompiledAction> = {};

  for (const [id, definition] of Object.entries(parsed.actions)) {
    const at = `动作 "${id}"`;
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
        ...resolveActionPath(input.path, template, definition.target, inputAt),
      });
    }

    const formulas = definition.formulas.map((text, index) =>
      compileAt(text, `${at} 的 formulas[${index}]`),
    );
    for (const [index, formula] of formulas.entries()) {
      assertClosure(formula, inputNames, `${at} 的 formulas[${index}]`);
    }

    // 一次性分类：无骰子且不引用任何目标输入 → 结果对全部目标相同；
    // target = none 时只有一次执行，全部公式天然一次性（骰子也只投一次）
    const targetInputNames = new Set(
      inputs.filter((input) => input.role === "{target}").map((input) => input.name),
    );
    const onceFormulas =
      definition.target === "none"
        ? formulas.map(() => true)
        : formulas.map(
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
      const binding = resolveActionPath(effect.path, template, definition.target, effectAt);
      const expr = compileAt(effect.expr ?? "result", `${effectAt} 的 expr`);
      if (binding.role === "{target}") {
        assertClosure(expr, targetEffectAllowed, `${effectAt} 的 expr`);
      } else {
        assertOnceEffectClosure(expr, onceEffectAllowed, `${effectAt} 的 expr`);
      }
      return { op: effect.op, expr, ...binding };
    });

    compiled[id] = {
      id,
      name: definition.name,
      description: definition.description,
      target: definition.target,
      inputs,
      formulas,
      onceFormulas,
      effects,
      notice: definition.notice,
    };
  }

  return { raw: parsed, compiled };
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

// ---------------------------------------------------------------------------
// 容器
// ---------------------------------------------------------------------------

/**
 * 档内动作表容器（纯内存）：构造时按档内模板解析校验；saveData 供整代提交，
 * restoreData 供错误再同步/回溯。对象身份保持，模板在构造时固化。
 */
export class ActionsStore {
  private data: ActionsFile;
  private parsed: ParsedActionsFile;

  constructor(data: unknown, readonly template: VarsTemplate) {
    this.data = structuredClone(ActionsFileSchema.parse(data));
    this.parsed = parseActionsFile(this.data, template);
  }

  /** 整代提交的写盘数据源（actions.json 信封）。 */
  saveData(): ActionsFile {
    return this.data;
  }

  /** 数据整体替换（重新过形状 + 语义闸；违规抛错且不改动既有数据）。 */
  restoreData(data: ActionsFile): void {
    const next = structuredClone(ActionsFileSchema.parse(data));
    const parsed = parseActionsFile(next, this.template);
    this.data = next;
    this.parsed = parsed;
  }

  /** 编译产物（按 actionId；供执行链消费）。 */
  get compiled(): Readonly<Record<string, CompiledAction>> {
    return this.parsed.compiled;
  }
}
