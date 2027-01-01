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
import { applyTagDelta, evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import { TAG_CATEGORIES } from "../tags/registry.js";
import {
  evaluateChannelGates,
  hasAllAbilities,
  isAbilitiesRegistryEmpty,
  type ActorAbilitiesView,
} from "../vars/abilities.js";
import { evalActiveWhen, isNodeActive } from "../vars/activeWhen.js";
import { assertValidRefPath, resolveNodeOverlay } from "../vars/refs.js";
import { characterEvalScope } from "../vars/systemChar.js";
import { resolveAttachLayers, splitVarPath, type VarsTemplate } from "../vars/template.js";
import { inheritedMountsAt, isShellInstance, readTerminal, type TagMount } from "../vars/tree.js";
import { EMPTY_MAPS_REGISTRY, type MapsRegistry } from "../vars/maps.js";
import { resolveCharacterLocationTagNames, type MapEvalRoots } from "../vars/mapTravel.js";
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

/** TAG 过滤数据条目选择器候选（供玩家面板与 NPC 注入共用）。 */
export interface ActionSelectorCandidate {
  key: string;
  label: string;
  absPath: string;
  refPath?: string;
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

/** 安全读取地图注册表：sys 无法解析（缺结构件的假真值）按未启用地图处理。 */
function readMapsRegistrySafe(truth: TruthStores): MapsRegistry {
  try {
    const sys = truth.sys as { saveData?: () => unknown } | undefined;
    const raw = sys?.saveData?.();
    if (raw === undefined) return EMPTY_MAPS_REGISTRY;
    return parseSys(raw).mapsRegistry;
  } catch {
    return EMPTY_MAPS_REGISTRY;
  }
}

/**
 * 角色读者 TAG 求值上下文（与投影层同口径）：
 * 有效 TAG 集 = 对象侧 has_tag 池 ∪ 当前多级位置 TAG 名 ∪ 持频道者的 channel_methods
 * 临时挂载（A/V 纯名；无频道 = 无）；叙事全知权重 = omniscience 系统字段；开放类别实例集 =
 * cid/channel/location（启用地图时 location 含所有角色展开后的多级位置名）。
 */
export function actionReaderScope(
  truth: TruthStores,
  cid: string,
  mapsRegistry?: MapsRegistry,
): ReaderScope {
  const state = truth.characters.get(cid);
  const all = Object.values(truth.characters.all());
  const registry = mapsRegistry ?? readMapsRegistrySafe(truth);
  const mapsEnabled = registry.maps.length > 0;
  const roots: MapEvalRoots | null = mapsEnabled
    ? {
        world: truth.world.world as Record<string, unknown>,
        characters: truth.characters.trees() as Record<string, unknown>,
      }
    : null;
  const clock = mapsEnabled ? truth.world.clock : 0;
  const locationTagCache = new Map<string, readonly string[]>();
  const locationTagNamesOf = (targetCid: string): readonly string[] => {
    const cached = locationTagCache.get(targetCid);
    if (cached !== undefined) return cached;
    let names: readonly string[];
    if (roots === null) {
      names = [truth.characters.get(targetCid).location.name];
    } else {
      names = resolveCharacterLocationTagNames(
        truth.characters.tree(targetCid),
        registry,
        roots,
        clock,
      );
    }
    locationTagCache.set(targetCid, names);
    return names;
  };
  const tags = new Set(truth.characters.tagNames(cid));
  for (const name of locationTagNamesOf(cid)) tags.add(name);
  if (state.channel !== null) {
    for (const method of state.channel_methods) tags.add(method);
  }
  const locationInstances = mapsEnabled
    ? new Set(all.flatMap((item) => [...locationTagNamesOf(item.cid)]))
    : new Set(all.map((item) => item.location.name));
  return {
    tags,
    omniscienceWeight: state.omniscience,
    categoryInstances: {
      cid: new Set(Object.keys(truth.characters.all())),
      channel: new Set(all.flatMap((item) => (item.channel === null ? [] : [String(item.channel)]))),
      location: locationInstances,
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

  const readerScope = actionReaderScope(truth, cid, parsed.mapsRegistry);
  const visiblePublic = publicSet.entries.filter(
    (entry) =>
      isActionActiveFor(truth, cid, entry.activeWhen, publicSet.raw[entry.id]) &&
      abilityAllows(entry) &&
      evaluateTagFilter({ content: null, tags: entry.tags }, readerScope).status === "pass",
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
): boolean {
  const scope = actionReaderScope(truth, cid);
  return evaluateTagFilter({ content: null, tags: entry.tags }, scope).status === "pass";
}

// ---------------------------------------------------------------------------
// 数据条目选择器候选
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function candidateScalarOf(value: unknown): string | undefined {
  const raw = isShellInstance(value) ? value.value : value;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw === "boolean") return String(raw);
  return undefined;
}

function readElementField(element: unknown, fieldPath: string): string | undefined {
  let node: unknown = element;
  for (const segment of fieldPath.split(".")) {
    if (!isPlainRecord(node)) return undefined;
    node = node[segment];
  }
  return candidateScalarOf(node);
}

function collectMountList(value: unknown): TagMount[] {
  if (!Array.isArray(value)) return [];
  const out: TagMount[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) continue;
    const name = item["name"];
    const level = item["level"];
    if (typeof name === "string" && typeof level === "number") out.push({ name, level });
  }
  return out;
}

function readRelativeNode(root: unknown, relative: string): unknown {
  let node: unknown = root;
  for (const segment of splitVarPath(relative)) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

function candidateElementTags(element: unknown): TagMount[] {
  if (!isPlainRecord(element)) return [];
  const own = collectMountList(element["tags"]);
  const detags = collectMountList(element["detags"]);
  let mounts = applyTagDelta([], own, detags);
  const idNode = element["id"];
  if (isPlainRecord(idNode)) {
    mounts = applyTagDelta(
      mounts,
      collectMountList((idNode as Record<string, unknown>)["tags"]),
      collectMountList((idNode as Record<string, unknown>)["detags"]),
    );
  }
  return mounts;
}

/**
 * 解析一个动作的全部选择器候选（按声明序返回 选择器名 → 候选数组）：
 * - 按 source 读取行动者（或世界）的数组/字典条目；
 * - 先经 isNodeActive（ref 展开 + active_when）剔除休眠项；
 * - 默认按 TAG 过滤（模板附加层 + 元素自身及 id 末端的 tags/detags，按行动者读取上下文
 *   过 evaluateTagFilter，仅放行 pass）；
 * - 声明 filter 时再经 evalActiveWhen 求真（selfNode = 展开后的候选元素）；
 * - 候选稳定 key / label / absPath / 可选 refPath，数组保持源顺序、字典按键字典序。
 */
export function resolveActionSelectorCandidates(
  truth: TruthStores,
  parsed: ParsedSys,
  cid: string,
  action: Pick<CompiledAction, "selectors">,
): Record<string, ActionSelectorCandidate[]> {
  const result: Record<string, ActionSelectorCandidate[]> = {};
  if (action.selectors.length === 0) return result;
  const actorRoot = characterEvalScope(truth.characters.tree(cid), truth.world.world);
  const worldRoot = truth.world.world;
  const readerScope = actionReaderScope(truth, cid, parsed.mapsRegistry);
  const categories = new Set<string>(TAG_CATEGORIES);
  const worldLayers =
    action.selectors.some((selector) => selector.sourceRoot === "world")
      ? resolveAttachLayers(parsed.varsTags.world, parsed.template.world, { categories })
      : undefined;
  const characterLayers =
    action.selectors.some((selector) => selector.sourceRoot === "character")
      ? resolveAttachLayers(parsed.varsTags.character, parsed.template.character, {
          categories,
          ownerCid: cid,
        })
      : undefined;

  for (const selector of action.selectors) {
    const isWorld = selector.sourceRoot === "world";
    const rootTree: Record<string, unknown> = isWorld
      ? truth.world.world
      : (truth.characters.tree(cid) as unknown as Record<string, unknown>);
    const rootDecl = isWorld ? parsed.template.world : parsed.template.character;
    const rootPrefix = isWorld ? "world" : `characters.${cid}`;
    const layers = isWorld ? worldLayers! : characterLayers!;
    const sourceNode = readRelativeNode(rootTree, selector.sourceRelative);
    const candidates: ActionSelectorCandidate[] = [];
    const refBase = isWorld ? `world.${selector.sourceRelative}` : selector.sourceRelative;
    const baseAbsPath = `${rootPrefix}.${selector.sourceRelative}`;

    const consider = (rawElement: unknown, dynamicKey: string | undefined, index: number | undefined, elementRelPath: string): void => {
      let effectiveElement = rawElement;
      if (
        isPlainRecord(rawElement) &&
        typeof rawElement["ref"] === "string"
      ) {
        effectiveElement = resolveNodeOverlay(rawElement, {
          ownerRoot: actorRoot,
          worldRoot,
        }).resolved;
      }
      if (!isNodeActive(rawElement, { ownerRoot: actorRoot, worldRoot }, selector.elementDecl.activeWhen)) {
        return;
      }
      if (selector.filterByTags) {
        const hasIdField = Object.hasOwn(selector.elementDecl.children, "id");
        const inherited = inheritedMountsAt(
          rootTree,
          rootDecl,
          layers,
          hasIdField ? `${elementRelPath}.id` : elementRelPath,
        );
        const own = candidateElementTags(effectiveElement);
        const effectiveElementRecord = isPlainRecord(effectiveElement) ? effectiveElement : {};
        const ownDetags = collectMountList(effectiveElementRecord["detags"]);
        let mounts = applyTagDelta(inherited, own, ownDetags);
        const idNode = effectiveElementRecord["id"];
        if (isPlainRecord(idNode)) {
          mounts = applyTagDelta(mounts, [], collectMountList((idNode as Record<string, unknown>)["detags"]));
          mounts = applyTagDelta(
            mounts,
            collectMountList((idNode as Record<string, unknown>)["tags"]),
            collectMountList((idNode as Record<string, unknown>)["detags"]),
          );
        }
        if (evaluateTagFilter({ content: null, tags: mounts }, readerScope).status !== "pass") {
          return;
        }
      }
      if (selector.filter !== undefined) {
        if (
          !evalActiveWhen(selector.filter, {
            selfNode: effectiveElement,
            ownerRoot: actorRoot,
            worldRoot,
          })
        ) {
          return;
        }
      }
      let key: string | undefined;
      if (selector.keyPath !== undefined) {
        key = readElementField(effectiveElement, selector.keyPath);
      }
      if (key === undefined) {
        if (dynamicKey !== undefined) key = dynamicKey;
      }
      if (key === undefined) {
        key = readElementField(effectiveElement, "id");
      }
      if (key === undefined && index !== undefined) key = String(index);
      if (key === undefined || key === "") return;
      let label: string | undefined;
      if (selector.labelPath !== undefined) {
        label = readElementField(effectiveElement, selector.labelPath);
      }
      if (label === undefined) {
        for (const field of ["name", "label", "title", "id"]) {
          label = readElementField(effectiveElement, field);
          if (label !== undefined) break;
        }
      }
      if (label === undefined) label = key;
      const absPath =
        index !== undefined ? `${baseAbsPath}[${index}]` : `${baseAbsPath}.${dynamicKey ?? ""}`;
      let refPath: string | undefined;
      if (isPlainRecord(effectiveElement)) {
        if (index !== undefined) {
          const idValue = readElementField(effectiveElement, "id");
          if (idValue !== undefined) {
            const candidateRef = `${refBase}[id=${idValue}]`;
            try {
              assertValidRefPath(candidateRef);
              refPath = candidateRef;
            } catch {
              refPath = undefined;
            }
          }
        } else if (dynamicKey !== undefined) {
          const candidateRef = `${refBase}.${dynamicKey}`;
          try {
            assertValidRefPath(candidateRef);
            refPath = candidateRef;
          } catch {
            refPath = undefined;
          }
        }
      }
      const candidate: ActionSelectorCandidate = { key, label, absPath };
      if (refPath !== undefined) candidate.refPath = refPath;
      candidates.push(candidate);
    };

    if (selector.sourceRelative === "" || sourceNode === undefined) {
      result[selector.name] = candidates;
      continue;
    }
    if (Array.isArray(sourceNode)) {
      for (const [index, rawElement] of sourceNode.entries()) {
        consider(rawElement, undefined, index, `${selector.sourceRelative}[${index}]`);
      }
    } else if (isPlainRecord(sourceNode)) {
      for (const key of Object.keys(sourceNode).sort()) {
        if (key === "tags" || key === "detags") continue;
        consider(sourceNode[key], key, undefined, `${selector.sourceRelative}.${key}`);
      }
    }
    result[selector.name] = candidates;
  }
  return result;
}
