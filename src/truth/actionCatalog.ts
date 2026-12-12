/**
 * 变量树动作目录的读取与可见性求值。
 *
 * 公共目录 = 世界变量树的约定子树 `world.actions`；私有目录 = 角色树的
 * `characters.{cid}.actions`（同元素完整定义）。目录条目 = 元素读出的 id / name /
 * description / group 与 id 末端 TAG 挂载；定义与目录是同一份数据，不再做
 * "目录 id 集合 × 定义 id 集合" 的双源对拍。
 *
 * 可见性：公共元素 id 末端的 tags 是内容侧挂载；按读者（角色）有效 TAG 集求值，
 * 通过 = 该动作对该读者可见（可被选中、可被执行），不通过 = 看不到也不能用。
 * 公共与私有条目都要再过所需能力（required_abilities）纯与过滤：能力体系启用或动作
 * 声明了非空所需能力时，缺能力 = 不可见（但定义仍留在解析面，执行期据此区分
 * "不可见"与"缺少能力"）。私有条目跳过 TAG 求值。读者上下文与投影层同口径：对象侧
 * 有效池
 *（has_tag）∪ 工具 AV 临时挂载 + 叙事全知权重 + 开放类别实例集；condition 按该角色
 * 变量树求真（fail-closed）。执行者可见作用域 = 公共可见条目 ∪ 自己的私有条目，按名称索引，
 * 私有优先（同名冲突在编译期一律拒绝）。
 *
 * 本模块只读真相（纯内存），不做 IO；执行期二次校验由动作结算层调用。
 */
import { evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import type { TagRegistry } from "../tags/registry.js";
import {
  evaluateChannelGates,
  hasAllAbilities,
  isAbilitiesRegistryEmpty,
  type ActorAbilitiesView,
} from "../vars/abilities.js";
import { evalActiveWhen } from "../vars/activeWhen.js";
import { characterEvalScope } from "../vars/systemChar.js";
import type { VarsTemplate } from "../vars/template.js";
import { readTerminal, type TagMount } from "../vars/tree.js";
import {
  assertActionScopeNameUnique,
  compileCharacterActions,
  compileWorldActions,
  type ActionDefinition,
  type CompiledAction,
} from "./actionsStore.js";
import { parseSys, type ParsedSys } from "./sysStore.js";
import type { TruthStores } from "./stores.js";

/** 目录条目：动作定义的展示字段 + 群体标志 + id 末端 TAG 挂载（可见性输入）+ 所需能力。 */
export interface ActionCatalogEntry {
  id: string;
  name: string;
  description: string;
  /** false = 单体，true = 群体（定义内唯一目标形态声明，执行链据此校验目标数）。 */
  group: boolean;
  tags: TagMount[];
  /** 使用该动作所需的角色能力名（缺省 = 无要求）。 */
  requiredAbilities: readonly string[];
  /** 条目级条件激活表达式（缺省 = 恒激活）。 */
  activeWhen?: string | undefined;
}

/** 目录读取产物：按 id 映射 + 世界树顺序列表 + 原始键是否存在。 */
export interface ActionCatalog {
  entries: ReadonlyMap<string, ActionCatalogEntry>;
  list: readonly ActionCatalogEntry[];
  /** world 实例是否携带 actions 键。 */
  present: boolean;
}

/** 执行者可见作用域：公共可见目录 ∪ 自己的私有目录（私有恒可见）。 */
export interface ActionScope {
  /** 可见目录条目：公共可见（世界树顺序）在前、私有（角色树顺序）在后。 */
  list: readonly ActionCatalogEntry[];
  /** 按 id 的目录条目（同一 id 私有优先；展示/面板用）。 */
  entries: ReadonlyMap<string, ActionCatalogEntry>;
  /**
   * 按名称的编译定义（私有优先）：全部公共定义 ∪ 私有定义——不可见的公共定义也在内，
   * 执行期据此给出"不可见"而非"不存在"；可见性由 publicCatalog 二次校验。
   */
  definitions: ReadonlyMap<string, CompiledAction>;
  /** 可见原始定义（与 list 同序；GET /api/actions 面板数据源）。 */
  raw: readonly ActionDefinition[];
  /** 公共目录原样（执行期可见性二次校验用）。 */
  publicCatalog: ActionCatalog;
  /** 私有定义名集（恒可见，跳过 TAG 求值；按名称而非 id 判定，避免公私同 id 时误放行）。 */
  privateNames: ReadonlySet<string>;
}

/**
 * 读取 world.actions 目录（元素按档内模板解码并编译；实例少字段/类型不符/键不完整即抛错）。
 * 目录键缺省 = 空目录（present=false）；模板未声明该子树但实例带了键 = 拒装。
 */
export function readActionCatalog(world: Record<string, unknown>, template: VarsTemplate): ActionCatalog {
  const compiled = compileWorldActions(world, template);
  return {
    entries: compiled.byId,
    list: compiled.entries,
    present: compiled.present,
  };
}

/**
 * 角色读者 TAG 求值上下文（与投影层同口径）：
 * 有效 TAG 集 = 对象侧 has_tag 池 ∪ 持频道者的 channel_methods 临时挂载（A/V 纯名；
 * 无频道 = 无）；叙事全知权重 = omniscience 系统字段；开放类别实例集 = cid/channel/location；
 * condition 按投影实例求真（与从动公式同源：系统字段 + 只读 time；fail-closed）。
 */
export function actionReaderScope(truth: TruthStores, cid: string, parsed = parseSys(truth.sys.saveData())): ReaderScope {
  const state = truth.characters.get(cid);
  const all = Object.values(truth.characters.all());
  const tags = new Set(truth.characters.tagNames(cid));
  if (state.channel !== null) {
    for (const method of state.channel_methods) tags.add(method);
  }
  const evalScope = characterEvalScope(truth.characters.tree(cid), truth.world.world);
  return {
    tags,
    omniscienceWeight: state.omniscience,
    categoryInstances: {
      cid: new Set(Object.keys(truth.characters.all())),
      channel: new Set(all.flatMap((item) => (item.channel === null ? [] : [String(item.channel)]))),
      location: new Set(all.map((item) => item.location.name)),
    },
    varReader: (path: string): unknown => {
      try {
        return readTerminal(evalScope, parsed.template.character, path);
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * 角色持有能力读取：模板声明 character.has_abilities = 取该角色有效持有池并启用能力
 * 体系（实例缺末端 = 空集）；未声明但能力注册表非空 = 启用但一能力不持（动作的
 * requiredAbilities 仍会拦截）；两者皆无 = 能力体系关闭（旧世界包零影响）。
 */
export function readActorAbilities(
  truth: TruthStores,
  cid: string,
  parsed: ParsedSys,
): { enabled: boolean; held: Set<string> } {
  if (parsed.template.character.children["has_abilities"] !== undefined) {
    const tree = truth.characters.tree(cid) as unknown as Record<string, unknown>;
    const value = readTerminal(tree, parsed.template.character, "has_abilities");
    const held = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
    return { enabled: true, held: new Set(held) };
  }
  if (!isAbilitiesRegistryEmpty(parsed.abilitiesRegistry)) {
    return { enabled: true, held: new Set() };
  }
  return { enabled: false, held: new Set() };
}

/** 角色能力视图（持有能力 + 逐通道门控；写侧硬校验与注入侧提示共用同一份判定）。 */
export function actorAbilitiesViewOf(
  truth: TruthStores,
  cid: string,
  parsed: ParsedSys,
): ActorAbilitiesView {
  const { enabled, held } = readActorAbilities(truth, cid, parsed);
  return evaluateChannelGates(parsed.abilitiesRegistry, held, enabled);
}

/** 动作对某执行者是否满足 active_when 条件（无条件 = true；fail-closed）。 */
export function isActionActiveFor(
  truth: TruthStores,
  cid: string,
  activeWhen: string | undefined,
  selfNode?: unknown,
): boolean {
  if (activeWhen === undefined) return true;
  const ownerRoot = characterEvalScope(truth.characters.tree(cid), truth.world.world);
  return evalActiveWhen(activeWhen, {
    selfNode: selfNode ?? ownerRoot,
    ownerRoot,
    worldRoot: truth.world.world,
  });
}

/**
 * 执行者作用域（公共可见 ∪ 自己的私有；私有恒可见、按名称私有优先）：
 * - 编译公共 world.actions 与该角色的私有 characters.{cid}.actions，名字冲突即抛错；
 * - 公共条目先过 active_when、TAG/condition、再过所需能力纯与过滤；私有条目跳过 TAG 过滤
 *   但同样过 active_when 与所需能力过滤——能力体系启用或动作声明了非空 requiredAbilities 时，缺能力不可见；
 * - definitions 另含不可见/未激活的公共与私有定义（执行期解析后给出"不可见/未激活/缺少能力"而非"不存在"）。
 */
export function readActionScope(
  truth: TruthStores,
  cid: string,
  parsed: ParsedSys = parseSys(truth.sys.saveData()),
): ActionScope {
  const publicSet = compileWorldActions(truth.world.world, parsed.template, parsed.abilitiesRegistry);
  const privateSet = compileCharacterActions(
    truth.characters.tree(cid) as Record<string, unknown>,
    parsed.template,
    `characters.${cid}.actions`,
    parsed.abilitiesRegistry,
    truth.world.world,
  );
  assertActionScopeNameUnique(publicSet, privateSet, `角色 ${cid} 的私有动作`);

  const { enabled, held } = readActorAbilities(truth, cid, parsed);
  const abilityAllows = (entry: ActionCatalogEntry): boolean =>
    !(enabled || entry.requiredAbilities.length > 0) || hasAllAbilities(held, entry.requiredAbilities);

  const readerScope = actionReaderScope(truth, cid, parsed);
  const registry = parsed.tagRegistry;
  const visiblePublic = publicSet.entries.filter(
    (entry) =>
      isActionActiveFor(truth, cid, entry.activeWhen, publicSet.raw[entry.id]) &&
      abilityAllows(entry) &&
      evaluateTagFilter({ content: null, tags: entry.tags }, readerScope, registry).status === "pass",
  );
  const visiblePrivate = privateSet.entries.filter(
    (entry) =>
      isActionActiveFor(truth, cid, entry.activeWhen, privateSet.raw[entry.id]) &&
      abilityAllows(entry),
  );
  const privateNames = new Set(privateSet.byName.keys());

  const entries = new Map<string, ActionCatalogEntry>();
  for (const entry of visiblePublic) entries.set(entry.id, entry);
  // 同一 id 私有优先（id 只在各自来源内唯一；名字冲突已在编译期拒绝）
  for (const entry of visiblePrivate) entries.set(entry.id, entry);

  const definitions = new Map<string, CompiledAction>();
  // 解析面 = 全部公共定义 ∪ 私有定义（可见性在执行期按 id 末端 TAG 二次校验）
  for (const [name, definition] of publicSet.byName) definitions.set(name, definition);
  for (const [name, definition] of privateSet.byName) definitions.set(name, definition);

  return {
    list: [...visiblePublic, ...visiblePrivate],
    entries,
    definitions,
    raw: [
      ...visiblePublic.map((entry) => publicSet.raw[entry.id]!),
      ...visiblePrivate.map((entry) => privateSet.raw[entry.id]!),
    ],
    publicCatalog: { entries: publicSet.byId, list: publicSet.entries, present: publicSet.present },
    privateNames,
  };
}

/** 动作对某读者（角色）是否可见：id 末端 tags 过 TAG 求值器（无 tags = 恒通过）。 */
export function isActionVisibleTo(
  truth: TruthStores,
  cid: string,
  entry: ActionCatalogEntry,
  registry: TagRegistry,
): boolean {
  const scope = actionReaderScope(truth, cid);
  return evaluateTagFilter({ content: null, tags: entry.tags }, scope, registry).status === "pass";
}
