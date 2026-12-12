/**
 * 动作结算（决策包 action 标记的唯一执行入口）。
 *
 * 动作不再是独立命令/独立步骤：玩家、NPC 与编辑重放都经 planActorDecision 在**该步内**
 * 结算，与该步台词/内心/relations/acted 同一批 StepChanges、一次提交。
 *
 * 标记按**名称**指向动作定义（私有优先于公共；私有名不得与公共名相同，冲突在编译期
 * 拒绝）。执行者作用域 = 公共可见定义 ∪ 自己的私有定义（truth/actionCatalog.readActionScope）。
 *
 * 结算顺序（与决策规划器一致）：执行期二次校验（动作存在 / action_used / 目录可见性 /
 * 所需能力满足 / 目标形态与存在性）→ 输入取值（{actor}/{target} 代入实际 CID，绝对真值路径）→ 公式求值
 * （一次性公式只算一次；逐目标公式用该目标的输入各投各的骰）→ effects 落账（逐目标段先于
 * 一次性段，统一经 applyVarDeltas）→ action_used 置位 → 返回渲染后的动作通知文案。
 *
 * 可见性 = 公共定义 id 末端 tags 按演员 TAG/condition 求值；私有定义对属主恒可见；
 * 不可见 = 决策解析失败（该步拒绝/重试）。动作通知文案在结算时渲染并随 result.action 返回。
 */
import type { DicePort } from "../ports.js";
import type { TagRegistry } from "../tags/registry.js";
import type { ActionCatalog } from "../truth/actionCatalog.js";
import { isActionActiveFor, isActionVisibleTo, readActorAbilities } from "../truth/actionCatalog.js";
import { renderActionNotice, type CompiledAction, type CompiledActionInput } from "../truth/actionsStore.js";
import { normalizeCid } from "../truth/identity.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys } from "../truth/sysStore.js";
import type { VarChange } from "../truth/varChanges.js";
import { applyVarDeltas, type VarWriteDeps } from "../truth/varWrite.js";
import { missingAbilitiesOf } from "../vars/abilities.js";
import { readTerminal } from "../vars/tree.js";
import type { ActionMarker } from "../types.js";
import { reconcileDeadCharacters, rederiveGroups } from "./scheduleEffects.js";

/** 动作结算依赖（GameSession 每步现建：执行者作用域定义 + 公共目录 + 注册表 + 写值依赖）。 */
export interface ActionRuntime {
  /** 按名称的行动定义（公共可见 ∪ 自己的私有，私有优先）。 */
  definitions: ReadonlyMap<string, CompiledAction>;
  /** 公共目录（按 id；执行期可见性二次校验——私有定义不在其中）。 */
  catalog: ActionCatalog;
  /** 私有定义名集（恒可见，跳过 TAG 求值）。 */
  privateNames: ReadonlySet<string>;
  registry: TagRegistry;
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

/** 动作结算产物：effects 段 + 摘要（通知条目已并入 draft 工作集）。 */
export interface ActionExecutionResult {
  changes: VarChange[];
  action: ActionSummary;
}

/** 动作路径代入实际 CID：world → 世界根；characters → 角色根（框架字段与作者变量同树）。 */
function actionPathAt(
  binding: { root: "world" | "character"; relative: string; path: string; role: "{actor}" | "{target}" | null },
  actor: string,
  targetCid: string,
): string {
  if (binding.root === "world") return `world.${binding.relative}`;
  const cid = binding.role === "{target}" ? targetCid : actor;
  return `characters.${cid}.${binding.relative}`;
}

/**
 * 读角色输入：框架字段与作者变量同在一棵实例树，按合并后的角色根声明解析路径
 * （数组下标按点分数字段）。
 */
function readCharacterInput(
  truth: TruthStores,
  cid: string,
  relative: string,
  template: VarWriteDeps["template"],
): unknown {
  return readTerminal(truth.characters.tree(cid), template.character, relative);
}

/**
 * 动作目标校验：按定义的 group 形态（false = 恰好 1；true = ≥1），CID 去重（@ 前缀归一化）
 * 且必须存在；actor 不参与目标集校验（允许以自身为目标）。
 */
function resolveTargets(
  truth: TruthStores,
  action: CompiledAction,
  targetIds: readonly string[],
): string[] {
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

/**
 * 执行期动作可用性校验（结算与激活层预检共用同一道）：
 * 行动者存活 → 动作存在 → 本回合未用过动作 → 公共定义执行期二次求值可见性 → 所需能力满足 → 目标合法性。
 * 能力体系启用或动作声明了非空 requiredAbilities 时，缺能力即拒（公共/私有动作同规）。
 */
export function assertActionUsable(
  truth: TruthStores,
  actor: string,
  runtime: ActionRuntime,
  marker: ActionMarker,
): CompiledAction {
  if (truth.characters.get(actor).alive === false) {
    throw new Error(`角色 @${actor} 已死亡，不能执行动作`);
  }
  const action = runtime.definitions.get(marker.action);
  if (action === undefined) throw new Error(`动作不存在: ${marker.action}`);
  if (truth.characters.get(actor).action_used) throw new Error("本回合已使用过动作");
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
  // 私有定义对属主恒可见；公共定义执行期二次求值 id 末端 TAG/condition
  if (!runtime.privateNames.has(action.name)) {
    const entry = runtime.catalog.entries.get(action.id);
    if (entry === undefined) throw new Error(`动作目录缺少条目: ${action.id}`);
    if (!isActionVisibleTo(truth, actor, entry, runtime.registry)) {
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
  resolveTargets(truth, action, marker.targetIds);
  return action;
}

/**
 * 结算一个 action 标记：校验 → 输入 → 公式/骰 → effects → action_used → 工作集通知。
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
  const action = assertActionUsable(truth, actor, runtime, marker);
  const actorState = truth.characters.get(actor);
  const targets = resolveTargets(truth, action, marker.targetIds);

  const template = runtime.deps.template;
  // 1) 输入：一次性输入（role ≠ {target}）与逐目标输入分治；取不到有限数即整次失败
  const readInput = (input: CompiledActionInput, targetCid: string | null): number => {
    const cid = input.role === "{target}" ? targetCid : actor;
    if (cid === null) throw new Error(`动作 "${action.name}" 的输入 "${input.name}" 需要目标`);
    const path = actionPathAt(input, actor, cid);
    const value =
      input.root === "world"
        ? readTerminal(truth.world.world, template.world, input.relative)
        : readCharacterInput(truth, cid, input.relative, template);
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`动作 "${action.name}" 的输入 "${input.name}"（${path}）取不到有限数值`);
    }
    return value;
  };
  const onceScope: Record<string, number> = {};
  for (const input of action.inputs) {
    if (input.role === "{target}") continue;
    onceScope[input.name] = readInput(input, null);
  }

  // 2) 求值：onceFormula 只算一次（复用），其余公式逐目标各投骰
  const onceValues = action.formulas.map((formula, index) =>
    action.onceFormulas[index] === true ? formula.evaluate(onceScope, rollDice) : 0,
  );
  const onceResultScope: Record<string, number> = { ...onceScope };
  for (const index of action.formulas.keys()) {
    if (action.onceFormulas[index] !== true) continue;
    onceResultScope[`result${index + 1}`] = onceValues[index]!;
    if (index === 0) onceResultScope["result"] = onceValues[index]!;
  }

  const executions = targets.map((targetCid) => {
    const scope: Record<string, number> = { ...onceScope };
    for (const input of action.inputs) {
      if (input.role !== "{target}") continue;
      scope[input.name] = readInput(input, targetCid);
    }
    const values = action.formulas.map((formula, index) =>
      action.onceFormulas[index] === true ? onceValues[index]! : formula.evaluate(scope, rollDice),
    );
    const resultScope: Record<string, number> = { ...scope };
    for (const [index, value] of values.entries()) resultScope[`result${index + 1}`] = value;
    resultScope["result"] = values[0]!;
    return { targetCid, scope: resultScope };
  });

  // 3) effects：逐目标段（按目标、按定义顺序）先落账，一次性段随后落一次
  const changes: VarChange[] = [];
  const applyEffect = (
    effect: CompiledAction["effects"][number],
    scope: Record<string, number>,
    targetCid: string,
  ): void => {
    const value = effect.expr.evaluate(scope, rollDice);
    if (!Number.isFinite(value)) {
      throw new Error(`动作 "${action.name}" 的效果求值结果不是有限数（表达式：${effect.expr.expr}）`);
    }
    const path = actionPathAt(effect, actor, targetCid);
    changes.push(...applyVarDeltas(truth, [{ path, op: effect.op, value }], runtime.deps));
  };
  for (const execution of executions) {
    for (const effect of action.effects) {
      if (effect.role === "{target}") applyEffect(effect, execution.scope, execution.targetCid);
    }
  }
  for (const effect of action.effects) {
    if (effect.role !== "{target}") applyEffect(effect, onceResultScope, targets[0]!);
  }

  // 4) 动作计次（本回合一次；随 effects 段落账，回溯可逆）
  if (!truth.characters.get(actor).action_used) {
    changes.push(...truth.characters.setVars(actor, { action_used: true }));
  }

  // 5) 死亡清理兜底：若后续 effects 路径产生角色死亡，立即清理并重派生分组
  const deathChanges = reconcileDeadCharacters(truth);
  if (deathChanges.length > 0) {
    changes.push(...deathChanges);
    changes.push(...rederiveGroups(truth, rollDice));
  }

  // 6) 渲染动作通知文案（文案已替换演员名/目标名，由上层决策规划器写入角色工作集通知末端）
  const noticeText = renderActionNotice(
    action.notice,
    actorState.name,
    targets.map((cid) => truth.characters.get(cid).name),
  );

  return {
    changes,
    action: { actionId: action.id, actionName: action.name, targets, noticeText },
  };
}
