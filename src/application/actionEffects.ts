/**
 * 动作结算（决策包 action 标记与 GM 裁决包 actions 的唯一执行入口）。
 *
 * 动作不再是独立命令/独立步骤：玩家、NPC 与编辑重放都经 planActorDecision 在**该步内**
 * 结算，与该步台词/内心/relations/acted 同一批 StepChanges、一次提交；GM 裁决包
 * `actions` 也走同一执行管线（跳过行动槽校验与置位、不触发 trigger_gm 递归）。
 *
 * 标记按**名称**指向动作定义（私有优先于公共；私有名不得与公共名相同，冲突在编译期
 * 拒绝）。执行者作用域 = 公共可见定义 ∪ 自己的私有定义（truth/actionCatalog.readActionScope）。
 *
 * 结算顺序：执行期二次校验（动作存在 / action_used（consumes_action_slot）/ 激活条件 /
 * 可见性 / 所需能力 / 目标形态与生命态 / 选择器复核）→ 读取 inputs → 逐阶段执行
 * （vars → gate → ops，或 on_fail 分支；scope=per_target 时逐目标独立路径）→ action_used
 * 置位（consumes_action_slot）→ 死亡清理与组重派生 → 渲染动作通知与阶段通知。
 *
 * 可见性 = 公共定义 id 末端 tags 按演员 TAG 求值；私有定义对属主恒可见；
 * 不可见 = 决策解析失败（该步拒绝/重试）。
 */
import {
  annotateRollsSince,
  markRollCollectorIndex,
  withRollContext,
  type DicePort,
} from "../ports.js";
import type { ActionCatalog, ActionSelectorCandidate } from "../truth/actionCatalog.js";
import {
  isActionActiveFor,
  isActionVisibleTo,
  readActionScope,
  readActorAbilities,
  resolveActionSelectorCandidates,
} from "../truth/actionCatalog.js";
import {
  renderActionNotice,
  type ActionEffectOp,
  type CompiledAction,
  type CompiledActionInput,
  type CompiledActionOp,
  type CompiledActionStage,
  type CompiledStageOnFail,
} from "../truth/actionsStore.js";
import { normalizeCid } from "../truth/identity.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys, type ParsedSys } from "../truth/sysStore.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, type VarWriteDeps } from "../truth/varWrite.js";
import { copyVarElement, removeVarElement } from "../truth/varOps.js";
import { missingAbilitiesOf } from "../vars/abilities.js";
import { compileScopedFormula, readScopedVariable } from "../vars/activeWhen.js";
import type { FormulaValue } from "../shared/formula.js";
import { enclosingMapKeyOf, evalDiceSum } from "../vars/derived.js";
import { parseAbsPath, resolveDeclPath, type VarsTemplate } from "../vars/template.js";
import { readTerminal, type TagMount } from "../vars/tree.js";
import { characterEvalScope } from "../vars/systemChar.js";
import { resolveNodeOverlay } from "../vars/refs.js";
import type { ActionMarker, GmActionCall } from "../types.js";
import { reconcileDeadCharacters, rederiveGroups } from "./scheduleEffects.js";
import {
  applyStatusEffect,
  removeStatusEffect,
  type ApplyStatusInput,
} from "./statusEffects.js";

/** 动作结算依赖（GameSession 每步现建：执行者作用域定义 + 公共目录 + 注册表 + 写值依赖）。 */
export interface ActionRuntime {
  /** 按名称的行动定义（公共可见 ∪ 自己的私有，私有优先）。 */
  definitions: ReadonlyMap<string, CompiledAction>;
  /** 公共目录（按 id；执行期可见性二次校验——私有定义不在其中）。 */
  catalog: ActionCatalog;
  /** 私有定义名集（恒可见，跳过 TAG 求值）。 */
  privateNames: ReadonlySet<string>;
  deps: VarWriteDeps;
  /** 角色持有能力（动作 requiredAbilities 的执行期硬校验；缺省 = 由 truth + sys 现解析）。 */
  abilities?: { enabled: boolean; held: ReadonlySet<string> };
}

/** 动作摘要（随步骤 result.action 留存；历史卡与工作集投影重建共用）。 */
export interface ActionSummary {
  actionId: string;
  actionName: string;
  targets: string[];
  noticeText: string;
}

/** 动作结算产物：变更 + 摘要 + 触发标记 + 阶段通知（通知条目已由上层并入工作集）。 */
export interface ActionExecutionResult {
  changes: VarChange[];
  action: ActionSummary;
  triggeredGm: boolean;
  stageNotices: string[];
  /** 本次带 idempotent_key 的 notice 实际发出的键（供上层写入工作集防重）。 */
  noticeKeys?: string[];
}

interface ExecutionOptions {
  /** 跳过行动槽校验与置位（GM 直接调用）。 */
  skipActionSlot?: boolean;
  /** 跳过公共动作可见性校验（GM 直接调用公共动作）。 */
  skipVisibility?: boolean;
  /** 不记录 trigger_gm 触发（GM 调用不递归唤醒）。 */
  suppressGmTrigger?: boolean;
}

interface SelectedCandidate {
  candidate: ActionSelectorCandidate;
  element: unknown;
}

interface PreparedExecution {
  action: CompiledAction;
  targets: string[];
  selected: Map<string, SelectedCandidate>;
}

/** 动作路径代入实际 CID：world → 世界根；characters → 角色根（框架字段与作者变量同树）。 */
function actionPathAt(
  binding: {
    root: "world" | "character";
    relative: string;
    path: string;
    role: "{actor}" | "{target}" | null;
  },
  actor: string,
  targetCid: string | null,
): string {
  if (binding.root === "world") return `world.${binding.relative}`;
  const cid = binding.role === "{target}" ? targetCid : actor;
  if (cid === null) throw new Error(`动作路径 "${binding.path}" 需要目标`);
  return `characters.${cid}.${binding.relative}`;
}

/** 按绝对路径读取真相树节点（数组按下标、字典按键）。 */
function readNodeAtAbsPath(truth: TruthStores, absPath: string): unknown {
  const abs = parseAbsPath(absPath);
  let node: unknown;
  let segments = abs.segments;
  if (abs.root === "world") {
    node = truth.world.world;
  } else if (abs.root === "characters") {
    const cidSeg = segments[0];
    if (cidSeg === undefined || cidSeg.kind !== "key") return undefined;
    node = truth.characters.trees()[cidSeg.key];
    segments = segments.slice(1);
  } else {
    return undefined;
  }
  for (const segment of segments) {
    if (typeof node !== "object" || node === null) return undefined;
    if (Array.isArray(node)) {
      if (segment.kind !== "index") return undefined;
      node = node[segment.index];
    } else if (segment.kind === "key") {
      node = (node as Record<string, unknown>)[segment.key];
    } else if (segment.kind === "index") {
      node = (node as Record<string, unknown>)[String(segment.index)];
    } else {
      return undefined;
    }
  }
  return node;
}

function effectiveElementAt(truth: TruthStores, actor: string, node: unknown): unknown {
  if (
    typeof node === "object" &&
    node !== null &&
    !Array.isArray(node) &&
    typeof (node as Record<string, unknown>)["ref"] === "string"
  ) {
    return resolveNodeOverlay(node, {
      ownerRoot: characterEvalScope(truth.characters.tree(actor), truth.world.world),
      worldRoot: truth.world.world,
    }).resolved;
  }
  return node;
}

/** 读取行动者当前 workingset 已有通知键（action_notice_keys）。 */
function existingNoticeKeysOf(truth: TruthStores, actor: string): Set<string> {
  const keys = new Set<string>();
  const tree = truth.characters.tree(actor) as unknown as Record<string, unknown>;
  const raw = tree["workingset"];
  if (!Array.isArray(raw)) return keys;
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const field = (item as Record<string, unknown>)["action_notice_keys"];
    let value: unknown = field;
    if (
      typeof field === "object" &&
      field !== null &&
      !Array.isArray(field) &&
      Object.hasOwn(field as Record<string, unknown>, "value")
    ) {
      value = (field as Record<string, unknown>)["value"];
    }
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (typeof entry === "string") keys.add(entry);
    }
  }
  return keys;
}

/**
 * 读角色输入：框架字段与作者变量同在一棵实例树，按合并后的角色根声明解析路径
 * （数组下标按点分数字段）。
 */
function readCharacterInput(
  truth: TruthStores,
  cid: string,
  relative: string,
  template: VarsTemplate,
): unknown {
  return readTerminal(truth.characters.tree(cid), template.character, relative);
}

function readInputValue(
  truth: TruthStores,
  action: CompiledAction,
  input: CompiledActionInput,
  actor: string,
  targetCid: string | null,
  template: VarsTemplate,
): FormulaValue {
  const cid = input.role === "{target}" ? targetCid : actor;
  if (cid === null) throw new Error(`动作 "${action.name}" 的输入 "${input.name}" 需要目标`);
  const path = actionPathAt(input, actor, cid);
  const value =
    input.root === "world"
      ? readTerminal(truth.world.world, template.world, input.relative)
      : readCharacterInput(truth, cid, input.relative, template);
  if (input.valueType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`动作 "${action.name}" 的输入 "${input.name}"（${path}）取不到有限数值`);
    }
    return value;
  }
  if (input.valueType === "string") {
    if (typeof value !== "string") {
      throw new Error(`动作 "${action.name}" 的输入 "${input.name}"（${path}）取不到字符串值`);
    }
    return value;
  }
  if (typeof value !== "boolean") {
    throw new Error(`动作 "${action.name}" 的输入 "${input.name}"（${path}）取不到布尔值`);
  }
  return value;
}

/**
 * 动作目标校验：requires_target = false 时要求目标集为空；否则按定义的 group 形态
 * （false = 恰好 1；true = ≥1），CID 去重（@ 前缀归一化）且必须存在；actor 不参与目标集校验。
 */
function resolveTargets(
  truth: TruthStores,
  action: CompiledAction,
  targetIds: readonly string[],
): string[] {
  if (!action.requiresTarget) {
    if (targetIds.length > 0) {
      throw new Error(`动作 "${action.name}" 不接受目标（requires_target = false）`);
    }
    return [];
  }
  const ids = [...new Set(targetIds.map((raw) => normalizeCid(raw)))];
  if (!action.group && ids.length !== 1) {
    throw new Error(`动作 "${action.name}" 需要恰好 1 个目标（group = false）`);
  }
  if (action.group && ids.length < 1) {
    throw new Error(`动作 "${action.name}" 至少需要 1 个目标（group = true）`);
  }
  const mode = action.targetAlive;
  for (const cid of ids) {
    const state = truth.characters.all()[cid];
    if (state === undefined) throw new Error(`动作目标不存在: ${cid}`);
    if (mode === "alive" && state.alive === false) {
      throw new Error(`动作「${action.name}」只能以存活角色为目标（@${cid} 已死亡）`);
    }
    if (mode === "dead" && state.alive !== false) {
      throw new Error(`动作「${action.name}」只能以已死亡角色为目标（@${cid} 仍存活）`);
    }
  }
  return ids;
}

/** 校验 marker.selections 对选择器候选的命中（必填缺选、未知键、不可见/休眠项都硬拒）。 */
function resolveSelectedCandidates(
  truth: TruthStores,
  actor: string,
  action: CompiledAction,
  selections: Readonly<Record<string, string>> | undefined,
  parsed: ParsedSys,
): Map<string, SelectedCandidate> {
  const selected = new Map<string, SelectedCandidate>();
  if (action.selectors.length === 0) {
    if (selections !== undefined && Object.keys(selections).length > 0) {
      throw new Error(`动作 "${action.name}" 没有声明任何选择器`);
    }
    return selected;
  }
  const all = resolveActionSelectorCandidates(truth, parsed, actor, action);
  const selectorNames = new Set(action.selectors.map((selector) => selector.name));
  if (selections !== undefined) {
    for (const name of Object.keys(selections)) {
      if (!selectorNames.has(name)) {
        throw new Error(`动作 "${action.name}" 没有名为 "${name}" 的选择器`);
      }
    }
  }
  for (const selector of action.selectors) {
    const key = selections?.[selector.name];
    const candidates = all[selector.name] ?? [];
    if (key === undefined) {
      if (selector.required) {
        throw new Error(`动作 "${action.name}" 的选择器 "${selector.name}" 必须选择一项`);
      }
      continue;
    }
    const hit = candidates.find((candidate) => candidate.key === key);
    if (hit === undefined) {
      throw new Error(
        `动作 "${action.name}" 的选择器 "${selector.name}" 选择项 "${key}" 不在当前可见候选中`,
      );
    }
    selected.set(selector.name, {
      candidate: hit,
      element: effectiveElementAt(truth, actor, readNodeAtAbsPath(truth, hit.absPath)),
    });
  }
  return selected;
}

/** 执行期动作可用性校验 + 目标/选择器解析（结算与激活层预检共用同一道）。 */
function prepareActionExecution(
  truth: TruthStores,
  actor: string,
  runtime: ActionRuntime,
  marker: ActionMarker,
  options: ExecutionOptions,
): PreparedExecution {
  if (truth.characters.get(actor).alive === false) {
    throw new Error(`角色 @${actor} 已死亡，不能执行动作`);
  }
  const action = runtime.definitions.get(marker.action);
  if (action === undefined) throw new Error(`动作不存在: ${marker.action}`);
  if (action.consumesActionSlot && options.skipActionSlot !== true && truth.characters.get(actor).action_used) {
    throw new Error("本回合已使用过动作");
  }
  if (
    !isActionActiveFor(truth, actor, action.activeWhen, {
      id: action.id,
      name: action.name,
      description: action.description,
      group: action.group,
    })
  ) {
    throw new Error(`动作当前未激活: ${action.name}`);
  }
  // 私有定义对属主恒可见；公共定义执行期二次求值 id 末端 TAG
  if (options.skipVisibility !== true && !runtime.privateNames.has(action.name)) {
    const entry = runtime.catalog.entries.get(action.id);
    if (entry === undefined) throw new Error(`动作目录缺少条目: ${action.id}`);
    if (!isActionVisibleTo(truth, actor, entry)) {
      throw new Error(`动作 "${action.name}" 对当前角色不可见`);
    }
  }
  if (action.requiredAbilities.length > 0) {
    const abilities =
      runtime.abilities ?? readActorAbilities(truth, actor, parseSys(truth.sys.saveData()));
    const missing = missingAbilitiesOf(abilities.held, action.requiredAbilities);
    if (missing.length > 0) {
      throw new Error(`动作 "${action.name}" 需要能力 [${missing.join("、")}]，当前角色缺失`);
    }
  }
  const targets = resolveTargets(truth, action, marker.targetIds ?? []);
  const sysParsed = parseSys(truth.sys.saveData());
  const selectorParsed: ParsedSys = {
    ...sysParsed,
    template: runtime.deps.template,
    ...(runtime.deps.varsTags !== undefined ? { varsTags: runtime.deps.varsTags } : {}),
  };
  const selected = resolveSelectedCandidates(truth, actor, action, marker.selections, selectorParsed);
  return { action, targets, selected };
}

/**
 * 执行期动作可用性校验（结算与激活层预检共用同一道）：
 * 行动者存活 → 动作存在 → 本回合未用过动作（consumes_action_slot）→ 激活条件 →
 * 公共定义执行期二次求值可见性 → 所需能力满足 → 目标合法性 → 选择器复核。
 */
export function assertActionUsable(
  truth: TruthStores,
  actor: string,
  runtime: ActionRuntime,
  marker: ActionMarker,
): CompiledAction {
  return prepareActionExecution(truth, actor, runtime, marker, {}).action;
}

interface StageEvalEnv {
  truth: TruthStores;
  template: VarsTemplate;
  actor: string;
  action: CompiledAction;
  targetCid: string | null;
  targetRoot: unknown | null;
  actorRoot: unknown;
  worldRoot: unknown;
  selectedElements: ReadonlyMap<string, unknown>;
  onceVars: Record<string, FormulaValue>;
  targetVars: Record<string, FormulaValue> | null;
  onceInputs: Record<string, FormulaValue>;
  targetInputs: Record<string, FormulaValue> | null;
  renderTargetNames: readonly string[];
}

function readVariableFromNode(node: unknown, rest: string, env: StageEvalEnv): FormulaValue | undefined {
  return readScopedVariable(`self.${rest}`, {
    selfNode: node,
    ownerRoot: env.actorRoot,
    worldRoot: env.worldRoot,
  });
}

/** 动态计算 `matched.<relPath>`（按当前动作 requiredAbilities 实时过滤 dice_sum）。 */
function resolveMatchedDiceSum(relPath: string, env: StageEvalEnv): string | undefined {
  if (relPath === "") return undefined;
  let decl;
  try {
    decl = resolveDeclPath(env.template.character, relPath);
  } catch {
    return undefined;
  }
  if (decl.kind !== "terminal" || decl.valueType !== "string" || decl.formula?.kind !== "dice_sum") {
    return undefined;
  }
  const needsMapKey =
    decl.formula.diceSum.filterField !== undefined &&
    decl.formula.diceSum.filterValue === undefined;
  const mapKey = needsMapKey ? enclosingMapKeyOf(env.template.character, relPath) : undefined;
  return evalDiceSum(
    decl.formula.diceSum,
    env.actorRoot,
    env.template.character,
    { ownerRoot: env.actorRoot, worldRoot: env.worldRoot },
    { mapKey, actionAbilities: env.action.requiredAbilities },
  );
}

/** 解析表达式/插值中的单个变量路径为标量值。 */
function resolveTokenValue(token: string, env: StageEvalEnv): FormulaValue | undefined {
  if (env.targetVars !== null && Object.hasOwn(env.targetVars, token)) return env.targetVars[token];
  if (Object.hasOwn(env.onceVars, token)) return env.onceVars[token];
  if (env.targetInputs !== null && Object.hasOwn(env.targetInputs, token)) return env.targetInputs[token];
  if (Object.hasOwn(env.onceInputs, token)) return env.onceInputs[token];
  if (token.startsWith("matched.")) {
    return resolveMatchedDiceSum(token.slice("matched.".length), env);
  }
  if (token.startsWith("selected.")) {
    const rest = token.slice("selected.".length);
    const dot = rest.indexOf(".");
    if (dot < 0) return undefined;
    const name = rest.slice(0, dot);
    const path = rest.slice(dot + 1);
    const element = env.selectedElements.get(name);
    if (element === undefined || path === "") return undefined;
    return readVariableFromNode(element, path, env);
  }
  if (token.startsWith("actor.")) {
    return readScopedVariable(`owner.${token.slice("actor.".length)}`, {
      ownerRoot: env.actorRoot,
      worldRoot: env.worldRoot,
    });
  }
  if (token.startsWith("world.")) {
    return readScopedVariable(token, {
      ownerRoot: env.actorRoot,
      worldRoot: env.worldRoot,
    });
  }
  if (token.startsWith("target.")) {
    if (env.targetRoot === null || env.targetRoot === undefined) return undefined;
    return readScopedVariable(`owner.${token.slice("target.".length)}`, {
      ownerRoot: env.targetRoot,
      worldRoot: env.worldRoot,
    });
  }
  return undefined;
}

function evaluateFormulaValue(
  formula: { expr: string; variables: readonly string[]; evaluateValue: (scope: Record<string, FormulaValue>, roll?: DicePort) => FormulaValue },
  env: StageEvalEnv,
  rollDice: DicePort,
  label: string,
): FormulaValue {
  const scope: Record<string, FormulaValue> = {};
  for (const token of formula.variables) {
    const value = resolveTokenValue(token, env);
    if (value === undefined) {
      throw new Error(`动作 "${env.action.name}" 的 ${label} 取不到变量 "${token}"`);
    }
    scope[token] = value;
  }
  return formula.evaluateValue(scope, rollDice);
}

function formulaTruthy(value: FormulaValue): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") return value !== "";
  return false;
}

function formatInterpolated(value: FormulaValue | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : String(value);
}

/** 通知文案插值：${...} 表达式与 {matched.<relPath>} 实时求值 → {actor}/{target} 名称替换。 */
function renderNotice(
  template: string,
  env: StageEvalEnv,
  actorName: string,
): string {
  const withExpressions = template.replace(/\$\{([^}]+)\}/g, (_match, rawExpr: string) => {
    const expr = rawExpr.trim();
    if (expr === "") return "";
    try {
      const formula = compileScopedFormula(expr, { allowDice: false, label: "notice" });
      const scope: Record<string, FormulaValue> = {};
      for (const token of formula.variables) {
        const value = resolveTokenValue(token, env);
        if (value === undefined) return "";
        scope[token] = value;
      }
      return formatInterpolated(formula.evaluateValue(scope));
    } catch {
      return formatInterpolated(resolveTokenValue(expr, env));
    }
  });
  const withMatched = withExpressions.replace(/\{matched\.([^}\s]+)\}/g, (_match, relPath: string) =>
    formatInterpolated(resolveMatchedDiceSum(relPath, env)),
  );
  return renderActionNotice(withMatched, actorName, env.renderTargetNames);
}

interface OpExecutionState {
  changes: VarChange[];
  notices: string[];
  noticeKeys: string[];
  emittedKeys: Set<string>;
  existingKeys: ReadonlySet<string>;
  triggeredGm: boolean;
  suppressGmTrigger: boolean;
  deps: VarWriteDeps;
}

/** 解析 copy/remove 路径中的 {actor}/{target}/selected.<name> 占位。 */
function resolveElementPath(
  rawPath: string,
  actor: string,
  targetCid: string | null,
  selected: ReadonlyMap<string, SelectedCandidate>,
): string {
  let path = rawPath;
  path = path.replace(/\{actor\}/g, actor);
  path = path.replace(/\{target\}/g, () => {
    if (targetCid === null) throw new Error("路径引用了 {target}，但当前没有目标");
    return targetCid;
  });
  path = path.replace(/\{selected\.([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const hit = selected.get(name);
    if (hit === undefined) throw new Error(`路径引用了未选中的选择器 "${name}"`);
    return hit.candidate.absPath;
  });
  path = path.replace(/^selected\.([A-Za-z_][A-Za-z0-9_]*)(?=$|\.)/, (_match, name: string) => {
    const hit = selected.get(name);
    if (hit === undefined) throw new Error(`路径引用了未选中的选择器 "${name}"`);
    return hit.candidate.absPath;
  });
  return path;
}

function resolveCategoryTarget(
  targetSpec: string | undefined,
  env: StageEvalEnv,
  selected: ReadonlyMap<string, SelectedCandidate>,
): { kind: "world" } | { kind: "character"; cid: string } | undefined {
  if (targetSpec === undefined) return undefined;
  if (targetSpec === "world") return { kind: "world" };
  if (targetSpec === "{actor}") return { kind: "character", cid: env.actor };
  if (targetSpec === "{target}") {
    if (env.targetCid === null) throw new Error("copy.target 引用了 {target}，但当前没有目标");
    return { kind: "character", cid: env.targetCid };
  }
  const nameMatch = /^(?:\{selected\.([A-Za-z_][A-Za-z0-9_]*)\}|selected\.([A-Za-z_][A-Za-z0-9_]*))$/.exec(
    targetSpec,
  );
  if (nameMatch !== null) {
    const name = nameMatch[1] ?? nameMatch[2]!;
    const hit = selected.get(name);
    if (hit === undefined) throw new Error(`copy.target 引用了未选中的选择器 "${name}"`);
    const absPath = hit.candidate.absPath;
    if (absPath === "world" || absPath.startsWith("world.")) return { kind: "world" };
    if (absPath.startsWith("characters.")) {
      const cid = absPath.slice("characters.".length).split(".")[0]!;
      return { kind: "character", cid };
    }
    throw new Error(`选择器候选路径 "${absPath}" 不能作为分类插入目标根`);
  }
  throw new Error(`copy.target "${targetSpec}" 非法`);
}

function executeOps(
  ops: readonly CompiledActionOp[],
  env: StageEvalEnv,
  rollDice: DicePort,
  state: OpExecutionState,
  selected: ReadonlyMap<string, SelectedCandidate>,
): void {
  const { truth, actor, action } = env;
  const deps = state.deps;
  for (const op of ops) {
    switch (op.kind) {
      case "set": {
        const mark = markRollCollectorIndex(rollDice);
        const value = withRollContext(
          rollDice,
          {
            source: "action",
            label: `${action.name} · ${op.path.path}`,
            formula: op.expr.expr,
            actorCid: actor,
            ...(env.targetCid !== null ? { targetCid: env.targetCid } : {}),
          },
          () => evaluateFormulaValue(op.expr, env, rollDice, "set.expr"),
        );
        if (typeof value === "number" && Number.isFinite(value)) {
          annotateRollsSince(rollDice, mark, { total: value });
        }
        const path = actionPathAt(op.path, actor, env.targetCid);
        let deltaValue: unknown = value;
        if (op.op === "+=" || op.op === "-=") {
          if (typeof value !== "number" || !Number.isFinite(value)) {
            throw new Error(`动作 "${action.name}" 的 set 增量求值结果不是有限数（表达式：${op.expr.expr}）`);
          }
          deltaValue = value;
        }
        state.changes.push(...applyVarDeltas(truth, [{ path, op: op.op as ActionEffectOp, value: deltaValue }], deps));
        break;
      }
      case "copy": {
        const fromPath = resolveElementPath(op.from, actor, env.targetCid, selected);
        const toPath = op.to === "category" ? "category" : resolveElementPath(op.to, actor, env.targetCid, selected);
        const categoryTarget = resolveCategoryTarget(op.target, env, selected);
        state.changes.push(
          ...copyVarElement(
            truth,
            {
              fromPath,
              toPath,
              preserveTags: op.preserveTags,
              asRef: op.asRef,
              ...(op.overflow !== undefined ? { overflow: op.overflow } : {}),
              ...(categoryTarget !== undefined ? { categoryTarget } : {}),
              channel: "generic",
            },
            deps,
          ),
        );
        break;
      }
      case "remove": {
        const targetPath = resolveElementPath(op.target, actor, env.targetCid, selected);
        state.changes.push(...removeVarElement(truth, targetPath, deps, "generic"));
        break;
      }
      case "apply_status": {
        const cid = op.target === "{target}" ? env.targetCid : actor;
        if (cid === null) throw new Error(`动作 "${action.name}" 的 apply_status 需要目标`);
        const result = applyStatusEffect(truth, cid, op.status as ApplyStatusInput, {
          rollDice,
          sourceCid: actor,
        });
        state.changes.push(...result.changes);
        break;
      }
      case "remove_status": {
        const cid = op.target === "{target}" ? env.targetCid : actor;
        if (cid === null) throw new Error(`动作 "${action.name}" 的 remove_status 需要目标`);
        const matcher: { statusId?: string; statusName?: string; tag?: string } = {};
        if (op.statusId !== undefined) matcher.statusId = op.statusId;
        if (op.statusName !== undefined) matcher.statusName = op.statusName;
        if (op.tag !== undefined) matcher.tag = op.tag;
        state.changes.push(...removeStatusEffect(truth, cid, matcher).changes);
        break;
      }
      case "trigger_gm":
        if (!state.suppressGmTrigger) state.triggeredGm = true;
        break;
      case "notice": {
        if (op.idempotentKey !== undefined) {
          if (state.emittedKeys.has(op.idempotentKey) || state.existingKeys.has(op.idempotentKey)) {
            break;
          }
        }
        const text = renderNotice(op.text, env, truth.characters.get(actor).name);
        state.notices.push(text);
        if (op.idempotentKey !== undefined) {
          state.emittedKeys.add(op.idempotentKey);
          state.noticeKeys.push(op.idempotentKey);
        }
        break;
      }
    }
  }
}

function runStage(
  stage: CompiledActionStage,
  env: StageEvalEnv,
  varsMap: Record<string, FormulaValue>,
  rollDice: DicePort,
  state: OpExecutionState,
  selected: ReadonlyMap<string, SelectedCandidate>,
  stageAt: string,
): { passed: boolean; stop: boolean } {
  // stage.vars 顺序求值并写入当前路径作用域
  for (const [index, variable] of stage.vars.entries()) {
    const mark = markRollCollectorIndex(rollDice);
    const value = withRollContext(
      rollDice,
      {
        source: "action",
        label: `${env.action.name} · ${variable.name}`,
        formula: variable.expr.expr,
        actorCid: env.actor,
        ...(env.targetCid !== null ? { targetCid: env.targetCid } : {}),
      },
      () => evaluateFormulaValue(variable.expr, env, rollDice, `${stageAt}.vars[${index}]`),
    );
    if (typeof value === "number" && Number.isFinite(value)) {
      annotateRollsSince(rollDice, mark, { total: value });
    }
    varsMap[variable.name] = value;
  }
  let passed = true;
  if (stage.gate !== undefined) {
    const gateExpr = stage.gate;
    const mark = markRollCollectorIndex(rollDice);
    const value = withRollContext(
      rollDice,
      {
        source: "action",
        label: `${env.action.name}${stage.id !== undefined ? ` · ${stage.id}` : ""} 检定`,
        formula: gateExpr.expr,
        actorCid: env.actor,
        ...(env.targetCid !== null ? { targetCid: env.targetCid } : {}),
      },
      () => evaluateFormulaValue(gateExpr, env, rollDice, `${stageAt}.gate`),
    );
    passed = formulaTruthy(value);
    annotateRollsSince(rollDice, mark, {
      ...(typeof value === "number" && Number.isFinite(value) ? { total: value } : {}),
      gate: { passed, expr: gateExpr.expr },
    });
  }
  if (passed) {
    executeOps(stage.ops, env, rollDice, state, selected);
    if (stage.notice !== undefined) {
      state.notices.push(renderNotice(stage.notice, env, env.truth.characters.get(env.actor).name));
    }
    return { passed: true, stop: false };
  }
  const onFail: CompiledStageOnFail | undefined = stage.onFail;
  if (onFail !== undefined) {
    executeOps(onFail.ops, env, rollDice, state, selected);
    if (onFail.notice !== undefined) {
      state.notices.push(renderNotice(onFail.notice, env, env.truth.characters.get(env.actor).name));
    }
    return { passed: false, stop: onFail.stop };
  }
  return { passed: false, stop: true };
}

function makeBaseEnv(
  truth: TruthStores,
  template: VarsTemplate,
  actor: string,
  action: CompiledAction,
  targetCid: string | null,
  selected: ReadonlyMap<string, SelectedCandidate>,
  onceVars: Record<string, FormulaValue>,
  targetVars: Record<string, FormulaValue> | null,
  onceInputs: Record<string, FormulaValue>,
  targetInputs: Record<string, FormulaValue> | null,
  renderTargetNames: readonly string[],
): StageEvalEnv {
  const worldRoot = truth.world.world;
  const actorRoot = characterEvalScope(truth.characters.tree(actor), worldRoot);
  const targetRoot =
    targetCid !== null
      ? characterEvalScope(truth.characters.tree(targetCid), worldRoot)
      : null;
  const selectedElements = new Map<string, unknown>();
  for (const [name, value] of selected) selectedElements.set(name, value.element);
  return {
    truth,
    template,
    actor,
    action,
    targetCid,
    targetRoot,
    actorRoot,
    worldRoot,
    selectedElements,
    onceVars,
    targetVars,
    onceInputs,
    targetInputs,
    renderTargetNames,
  };
}

function executePrepared(
  truth: TruthStores,
  actor: string,
  prepared: PreparedExecution,
  deps: VarWriteDeps,
  rollDice: DicePort,
  options: ExecutionOptions,
): ActionExecutionResult {
  const { action, targets, selected } = prepared;
  const template = deps.template;
  const actorName = truth.characters.get(actor).name;
  const targetNames = targets.map((cid) => truth.characters.get(cid).name);

  // 读取 inputs：一次性输入先取，逐目标输入逐目标预取（缺失即整次失败，零副作用）。
  const onceInputs: Record<string, FormulaValue> = {};
  const inputsByTarget = new Map<string, Record<string, FormulaValue>>();
  for (const cid of targets) inputsByTarget.set(cid, {});
  for (const input of action.inputs) {
    if (input.role === "{target}") continue;
    onceInputs[input.name] = readInputValue(truth, action, input, actor, null, template);
  }
  for (const input of action.inputs) {
    if (input.role !== "{target}") continue;
    for (const cid of targets) {
      inputsByTarget.get(cid)![input.name] = readInputValue(
        truth,
        action,
        input,
        actor,
        cid,
        template,
      );
    }
  }

  const onceVars: Record<string, FormulaValue> = {};
  const targetStates = new Map<string, { stopped: boolean; vars: Record<string, FormulaValue> }>();
  for (const cid of targets) targetStates.set(cid, { stopped: false, vars: {} });
  const state: OpExecutionState = {
    changes: [],
    notices: [],
    noticeKeys: [],
    emittedKeys: new Set<string>(),
    existingKeys: existingNoticeKeysOf(truth, actor),
    triggeredGm: false,
    suppressGmTrigger: options.suppressGmTrigger === true,
    deps,
  };

  let aborted = false;
  for (const [stageIndex, stage] of action.stages.entries()) {
    if (aborted) break;
    if (stage.scope === "once") {
      const firstTarget = targets[0] ?? null;
      const env = makeBaseEnv(
        truth,
        template,
        actor,
        action,
        firstTarget,
        selected,
        onceVars,
        null,
        onceInputs,
        firstTarget === null ? null : (inputsByTarget.get(firstTarget) ?? null),
        targetNames,
      );
      const outcome = runStage(
        stage,
        env,
        onceVars,
        rollDice,
        state,
        selected,
        `动作 "${action.name}" 的 stages[${stageIndex}]`,
      );
      if (!outcome.passed && outcome.stop) aborted = true;
      continue;
    }
    for (const cid of targets) {
      const targetState = targetStates.get(cid)!;
      if (targetState.stopped) continue;
      const env = makeBaseEnv(
        truth,
        template,
        actor,
        action,
        cid,
        selected,
        onceVars,
        targetState.vars,
        onceInputs,
        inputsByTarget.get(cid) ?? {},
        [truth.characters.get(cid).name],
      );
      const outcome = runStage(
        stage,
        env,
        targetState.vars,
        rollDice,
        state,
        selected,
        `动作 "${action.name}" 的 stages[${stageIndex}]`,
      );
      if (!outcome.passed && outcome.stop) targetState.stopped = true;
    }
  }

  const changes = state.changes;
  // 动作计次（consumes_action_slot 缺省 true；GM 调用跳过）
  if (action.consumesActionSlot && options.skipActionSlot !== true && !truth.characters.get(actor).action_used) {
    changes.push(...truth.characters.setVars(actor, { action_used: true }));
  }
  // 死亡清理与组重派生
  changes.push(...reconcileDeadCharacters(truth));
  changes.push(...rederiveGroups(truth, rollDice));

  const noticeText =
    action.notice.includes("{matched.") || action.notice.includes("${matched.")
      ? renderNotice(
          action.notice,
          makeBaseEnv(
            truth,
            template,
            actor,
            action,
            targets[0] ?? null,
            selected,
            onceVars,
            null,
            onceInputs,
            null,
            targetNames,
          ),
          actorName,
        )
      : renderActionNotice(action.notice, actorName, targetNames);
  const result: ActionExecutionResult = {
    changes,
    action: { actionId: action.id, actionName: action.name, targets, noticeText },
    triggeredGm: state.triggeredGm,
    stageNotices: state.notices,
  };
  if (state.noticeKeys.length > 0) result.noticeKeys = state.noticeKeys;
  return result;
}

/**
 * 结算一个 action 标记：校验 → 输入 → 多阶段管线 → action_used → 工作集通知（由上层写入）。
 * 只变异传入的 draft（或 live）视图，永不持久化；提交由调用方负责。
 */
export function executeActionMarker(
  truth: TruthStores,
  params: {
    actor: string;
    marker: ActionMarker;
    runtime: ActionRuntime;
    rollDice: DicePort;
  },
): ActionExecutionResult {
  const { actor, marker, runtime, rollDice } = params;
  const prepared = prepareActionExecution(truth, actor, runtime, marker, {});
  return executePrepared(truth, actor, prepared, runtime.deps, rollDice, {});
}

/**
 * GM 裁决包直接调用确定性动作：解析 actor 的可见作用域（含公共动作），跳过 action_used
 * 校验与置位、不触发 trigger_gm 递归，其余管线与选择器校验照常执行。
 */
export function executeGmActionCall(
  truth: TruthStores,
  call: GmActionCall,
  deps: VarWriteDeps,
  rollDice: DicePort,
): ActionExecutionResult {
  const actor = normalizeCid(call.actor);
  const parsed = parseSys(truth.sys.saveData());
  const scope = readActionScope(truth, actor, parsed);
  const abilities = readActorAbilities(truth, actor, parsed);
  const runtime: ActionRuntime = {
    definitions: scope.definitions,
    catalog: scope.publicCatalog,
    privateNames: scope.privateNames,
    deps,
    abilities: { enabled: abilities.enabled, held: abilities.held },
  };
  const marker: ActionMarker = {
    type: "action",
    action: call.action,
    targetIds: call.targetIds ?? [],
    ...(call.selections !== undefined ? { selections: call.selections } : {}),
  };
  const options: ExecutionOptions = {
    skipActionSlot: true,
    skipVisibility: true,
    suppressGmTrigger: true,
  };
  const prepared = prepareActionExecution(truth, actor, runtime, marker, options);
  return executePrepared(truth, actor, prepared, deps, rollDice, options);
}

// 供角色工作集写入方使用：动作通知里用于幂等防重的 keys 在 ActionExecutionResult 上。
export type ActionNoticeKeys = readonly string[];
