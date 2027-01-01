/**
 * 变量单一写入口（truth 层；纯内存变异）：`writeVars(stores, requests, channel, deps)`。
 *
 * 三通道：`generic` = GM deltas / 动作 effects / 加点；`program` = 调度 / 升级账本 /
 * 技能线 / 建角 / 迁移；`admin` = 状态直编。逐条 `parseAbsPath` + `resolveAbsPath`
 * （写路径拒 `[*]` 通配）→ 取策略（框架字段表 / 作者声明）→ 从动拒写 → 修改权
 * （`仅程序` 字段在 generic/admin 拒）→ 值校验（框架字段值语义 + normalizeInstance；
 * ability_list 写值按能力注册表校验：generic 静默清洗未注册野能力名、其余通道严格报错）→
 * 落账 → 该根整根从动级联（任何通道的写入都触发同一级联；级联求值作用域 = 该根整棵树）。
 *
 * 角色树是单根单树：框架字段与作者变量同住 `characters.<cid>` 下，写路径直接落到树
 * （`characters.C1001.level.current`），没有 `vars` 存储层、没有 typed/变量分流。
 * `events` / `lores` / `sys` 的结构由代码固定，不走本入口；角色根的只读 `time` 投影
 * （求值作用域）不落盘、写路径一律拒绝。
 *
 * 拒写：从动末端（带 formula）一律拒；`仅程序` 字段在 generic/admin 拒；路径不存在 /
 * 目录数组寻址不符 / 写路径含通配由解析层拒。`level.current` 的 generic 写保留事件式
 * 发点/降级结算；`location` 保留整体 `=` 与非空/非负校验；作者经验末端的 generic 写
 * 保留逐级溢出结算（系统不变量不走本入口）。
 */
import {
  appendTagChainsExact,
  chainSignature,
  normalizeTagChains,
  normalizeTagExtend,
  type TagChains,
  type TagExtendInput,
  type TagExtendRule,
} from "../tags/evaluate.js";
import {
  isSystemOmniscientTag,
  TAG_CATEGORIES,
} from "../tags/registry.js";
import { DEFAULT_TIME_UNITS, type StateDelta } from "../types.js";
import { assertValidActiveWhen } from "../vars/activeWhen.js";
import {
  buildRootDerivedPlan,
  evalDerivedTarget,
  targetsUseTimeDependencies,
} from "../vars/derived.js";
import { assertValidRefPath } from "../vars/refs.js";
import { collectStatusAbsRoutes } from "../vars/statusEffects.js";
import type { CompiledProgression } from "../vars/progression.js";
import { consumeExp, settleLevelChange } from "../vars/progression.js";
import type { AbilitiesRegistry } from "../vars/abilities.js";
import {
  characterEvalScope,
  characterFieldPolicy,
  declaredFieldPolicy,
  EMPTY_PENDING_INVITATION,
  SYSTEM_CHAR_CHILDREN,
  validateFrameworkValue,
  type FieldPolicy,
} from "../vars/systemChar.js";
import { SYSTEM_WORLD_CHILDREN, SYSTEM_WORLD_KEYS, worldFieldPolicy } from "../vars/systemWorld.js";
import {
  collectMapValueRoutes,
  collectSlotValueRoutes,
  expandValueRouteRule,
  isRoutePathActive,
  planRoutedNumericWrites,
  type ValueRouteRule,
} from "../vars/routing.js";
import {
  computeSwarmMultiplier,
  dotPathOf,
  parseAbsPath,
  resolveAbsPath,
  resolveAttachLayers,
  splitVarPath,
  type AbsPath,
  type AbsPathSegment,
  type ArrayDecl,
  type ContainerDecl,
  type DeclNode,
  type SwarmScaleConfig,
  type VarsTagsNode,
  type VarsTemplate,
} from "../vars/template.js";
import {
  inheritedMountsAt,
  isShellInstance,
  isTagNameLegal,
  isTerminalInstance,
  normalizeInstance,
  parseDetags,
  parseExtendTags,
  parseTagChains,
  validateDetagsWrite,
  validateExtendTagsWrite,
  validateTagListWrite,
  type InstanceNode,
  type TerminalInstance,
} from "../vars/tree.js";
import { getByPath, setByPath, type VarChange } from "./varChanges.js";
import type { CharacterState, CharactersStore } from "./charactersStore.js";
import type { ParsedSys } from "./sysStore.js";
import type { WorldStore } from "./worldStore.js";

/** 写入通道：generic（GM deltas/动作/加点）/ program（机制写）/ admin（状态直编）。 */
export type WriteChannel = "generic" | "program" | "admin";

/** 单条写入请求（字段同形于 StateDelta：path/op/value）。 */
export interface VarWriteRequest {
  path: string;
  op: "=" | "+=" | "-=";
  value: unknown;
}

/** deltas 应用所需依赖：档内模板 + 可选现存角色 CID 集（未知 CID 防手误校验）+ 能力注册表 + 进度配置。 */
export interface VarWriteDeps {
  template: VarsTemplate;
  /** 现存角色 CID 集合（省略则跳过 CID 存在性防手误校验；自由 TAG 名恒合法）。 */
  cidInstances?: ReadonlySet<string> | undefined;
  /** 能力注册表（ability_list 写值校验/清洗；缺省 = 不做能力名校验）。 */
  abilitiesRegistry?: AbilitiesRegistry | undefined;
  /** 档内进度配置（level.current 写入的事件式发点；无配置 = null）。 */
  progression: CompiledProgression | null;
  /**
   * 档内 TAG 附加文件（内容侧隐藏挂载槽写入的冗余判定基准：模板附加与上级容器已下发的
   * 有效挂载集合；缺省 = 不做模板冗余清洗，只按实例祖先判定）。
   */
  varsTags?:
    | { world: VarsTagsNode; character: VarsTagsNode }
    | undefined;
  /** 动态数值路由回调：按属主根与根内点分路径返回运行期注入的数值流路由规则（缺省 = 空）。 */
  dynamicRoutes?:
    | ((root: { kind: "world" } | { kind: "character"; cid: string }, relPath: string) => readonly ValueRouteRule[])
    | undefined;
}

/**
 * 从 sys 根解析产物构建写值依赖：透传现存角色 CID 集供未知 CID 防手误校验；
 * 开放类别固定为 TAG_CATEGORIES；progression = 档内进度配置。
 */
export function varWriteDepsOf(sys: ParsedSys, cidInstances?: ReadonlySet<string>): VarWriteDeps {
  return {
    template: sys.template,
    ...(cidInstances !== undefined ? { cidInstances } : {}),
    abilitiesRegistry: sys.abilitiesRegistry,
    progression: sys.progression,
    varsTags: sys.varsTags,
  };
}

/** 写入目标（TruthStores 视图的最小面；WorldStore/CharactersStore 直接满足）。 */
export interface VarWriteStores {
  /** world 根；仅角色框架写（未接线的裸 store 单测）可缺省。 */
  world?: WorldStore | undefined;
  /** 角色写必须提供；world.time 程序写（setClock）无需角色表。 */
  characters?: CharactersStore | undefined;
}

// ---------------------------------------------------------------------------
// 从动级联
// ---------------------------------------------------------------------------

/**
 * 单根从动级联核心：按该根依赖图拓扑序重算全部从动末端（expr 公式 + union 算子，
 * 含实例携带 formula 与结构化数组 "*" 段元素枚举），值变则写回并追加该末端的
 * VarChange（真相根路径）；值不变/依赖末端无实例（跳过重算）不产生记录。
 * scopeRoot 是实例作用域工厂：每次写回后重建，下游从动因此读到上游新值
 * （一次级联内按拓扑序一次算完）。写回只走低层 writeRaw——级联写回不再次触发级联。
 */
export function cascadeRoot(
  declRoot: DeclNode,
  scopeRoot: () => InstanceNode,
  writeBack: (path: string, shell: TerminalInstance) => VarChange,
  worldRoot?: unknown,
  swarmScale?: SwarmScaleConfig,
): VarChange[] {
  const changes: VarChange[] = [];
  if (declRoot.kind === "container" && Object.hasOwn(declRoot.children, "unit_tier")) {
    const initial = scopeRoot() as Record<string, unknown>;
    const tierNode = initial["unit_tier"];
    const tier = isTerminalInstance(tierNode) ? tierNode.value : undefined;
    const countNode = initial["unit_count"];
    const rawCount = isTerminalInstance(countNode) ? countNode.value : undefined;
    if (tier === "secondary" || (tier !== "primary" && typeof rawCount === "number")) {
      const count = typeof rawCount === "number" ? rawCount : 1;
      const mult = computeSwarmMultiplier(count, swarmScale);
      const existingMult = initial["swarm_multiplier"];
      const multShell = isTerminalInstance(existingMult) ? existingMult : undefined;
      if (multShell === undefined || multShell.value !== mult) {
        const nextShell: TerminalInstance = {
          value: mult,
          tags: multShell?.tags ?? [],
          ...(multShell?.detags !== undefined && multShell.detags.length > 0 ? { detags: multShell.detags } : {}),
          ...(multShell?.extend_tags !== undefined && multShell.extend_tags.length > 0
            ? { extend_tags: multShell.extend_tags }
            : {}),
          ...(multShell?.formula !== undefined ? { formula: multShell.formula } : {}),
        };
        changes.push(writeBack("swarm_multiplier", nextShell));
      }
    }
  }
  for (const target of buildRootDerivedPlan(declRoot, scopeRoot(), undefined, worldRoot)) {
    const instanceRoot = scopeRoot();
    const value = evalDerivedTarget(target, declRoot, instanceRoot, worldRoot);
    if (value === undefined) continue;
    const existing = getByPath(instanceRoot, target.path);
    const shell = isTerminalInstance(existing) ? existing : undefined;
    if (JSON.stringify(shell?.value) === JSON.stringify(value)) continue;
    const next: TerminalInstance = {
      value: value as TerminalInstance["value"],
      tags: shell?.tags ?? [],
      ...(shell?.detags !== undefined && shell.detags.length > 0 ? { detags: shell.detags } : {}),
      ...(shell?.extend_tags !== undefined && shell.extend_tags.length > 0
        ? { extend_tags: shell.extend_tags }
        : {}),
      ...(shell?.formula !== undefined ? { formula: shell.formula } : {}),
    };
    changes.push(writeBack(target.path, next));
  }
  return changes;
}

/**
 * 整根从动级联：world 根作用域 = world 树自身（time 在树内）；character 根作用域 =
 * 角色整棵树 + 只读 time 分支（系统字段与作者变量同在一棵树，sys 项/公式从实例取值）。
 * 从动集合小，不做细粒度失效分析——任一根写落后整根全量重算。
 */
export function cascadeDerived(
  stores: VarWriteStores,
  root: { kind: "world" } | { kind: "character"; cid: string },
  deps: VarWriteDeps,
): VarChange[] {
  if (root.kind === "world") {
    const world = stores.world;
    if (world === undefined) throw new Error("world 从动级联需要世界根");
    return cascadeRoot(
      deps.template.world,
      () => world.world as InstanceNode,
      (path, shell) => world.writeRaw(path, shell),
      world.world,
    );
  }
  const characters = stores.characters;
  if (characters === undefined) throw new Error("角色从动级联需要角色表");
  if (characters.trees()[root.cid] === undefined) throw new Error(`未知角色 CID: ${root.cid}`);
  return cascadeRoot(
    deps.template.character,
    () => characterEvalScope(characters.tree(root.cid), stores.world?.world),
    (path, shell) => characters.writeRaw(root.cid, path, shell),
    stores.world?.world,
    deps.template.swarmScale,
  );
}

/**
 * 时钟推进后的角色根级联：只对声明了 `time.*` 依赖的角色根重算（按根级派生计划的
 * 依赖路径检测；time 绑定不进入普通跨根依赖图，由 setClock 统一触发）。
 */
function cascadeTimeDependentCharacters(stores: VarWriteStores, deps: VarWriteDeps): VarChange[] {
  const characters = stores.characters;
  if (characters === undefined) return [];
  const changes: VarChange[] = [];
  for (const cid of characters.cids()) {
    const plan = buildRootDerivedPlan(
      deps.template.character,
      characterEvalScope(characters.tree(cid), stores.world?.world),
      undefined,
      stores.world?.world,
    );
    if (!targetsUseTimeDependencies(plan)) continue;
    changes.push(...cascadeDerived(stores, { kind: "character", cid }, deps));
  }
  return changes;
}

/**
 * 全量级联（装配初始化/续档/直编后）：world 根 + 全部角色根，返回按序 VarChange。
 * 值不变不产生记录（重复调用幂等）。
 */
export function cascadeAllRoots(stores: VarWriteStores, deps: VarWriteDeps): VarChange[] {
  const changes = stores.world === undefined ? [] : cascadeDerived(stores, { kind: "world" }, deps);
  for (const cid of stores.characters?.cids() ?? []) {
    changes.push(...cascadeDerived(stores, { kind: "character", cid }, deps));
  }
  return changes;
}

/**
 * 级联接线（新档/续档装配与 draft 克隆后各调用一次）：把两条程序写入口
 * （characters.setVars / world.setClock）接到同一份档内模板与对端 store，写后自动
 * 整根级联；不存在不经级联的程序写路径。
 */
export function bindCascade(
  stores: { world: WorldStore; characters: CharactersStore },
  deps: VarWriteDeps,
): void {
  stores.characters.bindCascade(stores.world, deps);
  stores.world.bindClockCascade(stores.characters, deps);
}

// ---------------------------------------------------------------------------
// 策略 / 值校验 / 落点
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 末端的既有外壳 tags（写值只改 value，tags 原地保留）。 */
function existingTags(before: unknown): TagChains {
  return isTerminalInstance(before) ? before.tags : [];
}

/** 末端的既有实例公式（写值只改 value/tags，实例级 formula 原地保留）。 */
function existingFormula(before: unknown): TerminalInstance["formula"] {
  return isTerminalInstance(before) ? before.formula : undefined;
}

/** 末端的既有内容侧负向挂载（写值只改 value/tags，detags 原地保留）。 */
function existingDetags(before: unknown): string[] | undefined {
  const detags = isTerminalInstance(before) ? before.detags : undefined;
  return detags === undefined || detags.length === 0 ? undefined : detags;
}

/** 末端的既有内容侧扩链规则（写值只改 value/tags，extend_tags 原地保留）。 */
function existingExtendTags(before: unknown): TagExtendRule[] | undefined {
  const extendTags = isTerminalInstance(before) ? before.extend_tags : undefined;
  return extendTags === undefined || extendTags.length === 0 ? undefined : extendTags;
}

/** 容器写入值的语义形态（末端外壳取 value，其余原样），供框架值校验使用。 */
function containerSemanticOf(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = isTerminalInstance(child) ? child.value : child;
  }
  return out;
}

/**
 * 程序整体写系统沿途容器时保留作者扩展字段：before 中存在、本次写入未覆盖的兄弟键
 * 原样带回（作者分叉不因系统末端更新被抹掉）。
 */
function withAuthorSiblings(before: unknown, written: unknown): unknown {
  if (!isPlainObject(before) || !isPlainObject(written)) return written;
  const merged: Record<string, unknown> = { ...written };
  for (const [key, value] of Object.entries(before)) {
    if (Object.hasOwn(merged, key)) continue;
    merged[key] = value;
  }
  return merged;
}

/** 对象侧 TAG 池的保留名（纯名集合：正向附加 / 负向移除）。 */
const OBJECT_TAG_POOL_NAMES: ReadonlySet<string> = new Set(["attachtags", "removetags"]);

/** 对象侧 TAG 池判定：声明类型是对象侧列表且末段是保留名（或直接声明为 tag_object_list）。 */
function isObjectTagPoolWrite(decl: DeclNode, atPath: string): boolean {
  if (decl.kind !== "terminal") return false;
  if (decl.valueType === "tag_object_list") return true;
  return decl.valueType === "string_list" && OBJECT_TAG_POOL_NAMES.has(splitVarPath(atPath).at(-1) ?? "");
}

/**
 * 对象侧 TAG 纯名集合清洗：任何通道拒绝系统全知（含兼容别名）；generic 通道静默吞掉
 * 非法 TAG 名（空串或未知角色 CID 形态），其余通道严格报错。
 */
function sanitizeObjectTagNames(
  value: unknown,
  deps: VarWriteDeps | undefined,
  channel: WriteChannel,
  atPath: string,
): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`TAG 名集合写值形状非法：期望 string[]（${atPath}）`);
  }
  const names = value as string[];
  for (const name of names) {
    if (isSystemOmniscientTag(name)) {
      throw new Error(`对象侧 TAG 池拒绝写入系统全知 TAG "${name}"（${atPath}；系统全知是程序独占级）`);
    }
  }
  if (deps === undefined) return names;
  if (channel !== "generic") {
    for (const name of names) {
      if (!isTagNameLegal(name, deps)) {
        throw new Error(
          name.length === 0
            ? `TAG 名集合写值含空 TAG 名（${atPath}）`
            : `TAG 名集合写值含未知角色 CID TAG "${name}"（${atPath}）`,
        );
      }
    }
    return names;
  }
  return names.filter((name) => isTagNameLegal(name, deps));
}

/**
 * 能力名集合清洗：形状闸 + 能力注册表校验。generic 通道静默吞掉未注册野能力名
 *（不报错、不污染实例），其余通道严格报错；注册表为空 = 只验形状。
 */
function sanitizeAbilityNames(
  value: unknown,
  deps: VarWriteDeps | undefined,
  channel: WriteChannel,
  atPath: string,
): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`能力名集合写值形状非法：期望 string[]（${atPath}）`);
  }
  const names = value as string[];
  const registry = deps?.abilitiesRegistry;
  if (registry === undefined || Object.keys(registry.abilities).length === 0) return names;
  if (channel === "generic") {
    return names.filter((name) => Object.hasOwn(registry.abilities, name));
  }
  for (const name of names) {
    if (!Object.hasOwn(registry.abilities, name)) {
      throw new Error(`能力名集合写值含未注册能力名 "${name}"（${atPath}）`);
    }
  }
  return names;
}

/** 计算写入值（末端 = 外壳整体，容器/数组 = normalize 后的子树）。 */
function computeWriteValue(
  decl: DeclNode,
  before: unknown,
  request: VarWriteRequest,
  atPath: string,
  deps: VarWriteDeps | undefined,
  allowSys: boolean,
  channel: WriteChannel,
): unknown {
  if (decl.kind !== "terminal") {
    if (request.op !== "=") throw new Error(`${request.op} 只能用于 number 末端（${atPath} 为容器/数组）`);
    return normalizeInstance(request.value, decl, atPath, deps, allowSys);
  }
  if (decl.formula !== undefined) {
    throw new Error(`从动末端拒写（${atPath} 由程序按 formula 维护）`);
  }
  const tags = existingTags(before);
  const detags = existingDetags(before);
  const detagsField = detags === undefined ? {} : { detags };
  const extendTags = existingExtendTags(before);
  const extendTagsField = extendTags === undefined ? {} : { extend_tags: extendTags };
  // 实例级 formula 不因值写入丢失（写值只改 value/tags；级联随后按公式重算）
  const beforeFormula = existingFormula(before);
  const formulaField = beforeFormula === undefined ? {} : { formula: beforeFormula };
  if (request.op === "=") {
    // nullable 末端：null = 无值（不走 valueType 校验）
    if (request.value === null && decl.nullable === true) {
      return { value: null, tags, ...detagsField, ...extendTagsField, ...formulaField };
    }
    if (decl.valueType === "tag_list" || decl.valueType === "tag_content_list") {
      return {
        value: validateTagListWrite(request.value, deps),
        tags,
        ...detagsField,
        ...extendTagsField,
        ...formulaField,
      };
    }
    // attachtags / removetags = 对象侧纯名集合（名称校验 + 系统全知拒收；generic 清洗野 TAG）
    if (isObjectTagPoolWrite(decl, atPath)) {
      return {
        value: sanitizeObjectTagNames(request.value, deps, channel, atPath),
        tags,
        ...detagsField,
        ...extendTagsField,
        ...formulaField,
      };
    }
    // ability_list = 能力名集合（注册名校验；generic 清洗未注册野能力）
    if (decl.valueType === "ability_list") {
      return {
        value: sanitizeAbilityNames(request.value, deps, channel, atPath),
        tags,
        ...detagsField,
        ...extendTagsField,
        ...formulaField,
      };
    }
    if (isPlainObject(request.value)) {
      throw new Error(`末端写值必须是原始值而非外壳对象（${atPath}，声明类型 ${decl.valueType}）`);
    }
    const shell = normalizeInstance(request.value, decl, atPath, deps, allowSys) as TerminalInstance;
    return { value: shell.value, tags, ...detagsField, ...extendTagsField, ...formulaField };
  }
  if (decl.valueType === "ability_list") {
    const current = isTerminalInstance(before) && Array.isArray(before.value) ? (before.value as string[]) : [];
    const requested = sanitizeAbilityNames(request.value, deps, channel, atPath);
    if (request.op === "+=") {
      const value = [...current];
      for (const name of requested) {
        if (!value.includes(name)) value.push(name);
      }
      return { value, tags, ...detagsField, ...extendTagsField, ...formulaField };
    }
    const drop = new Set(requested);
    return {
      value: current.filter((name) => !drop.has(name)),
      tags,
      ...detagsField,
      ...extendTagsField,
      ...formulaField,
    };
  }
  if (decl.valueType !== "number") {
    throw new Error(`${request.op} 仅支持 number 末端（${atPath} 为 ${decl.valueType}）`);
  }
  const current = isTerminalInstance(before) ? before.value : undefined;
  if (typeof current !== "number" || typeof request.value !== "number") {
    throw new Error(
      `${request.op} 需要当前值与增量均为数值（${atPath}，当前 ${JSON.stringify(current ?? null)}）`,
    );
  }
  return {
    value: request.op === "+=" ? current + request.value : current - request.value,
    tags,
    ...detagsField,
    ...extendTagsField,
    ...formulaField,
  };
}

/** 策略判定：显式框架表优先，作者声明按 required/formula 派生。 */
function policyFor(decl: DeclNode, explicit: FieldPolicy | undefined): FieldPolicy {
  return explicit ?? declaredFieldPolicy(decl);
}

/** 修改权闸：仅程序字段在 generic/admin 通道拒绝（消息带路径与通道）。 */
function assertWriteAuthority(policy: FieldPolicy, channel: WriteChannel, path: string): void {
  if (policy.write === "program" && channel !== "program") {
    throw new Error(`仅程序字段（${path}）当前通道 ${channel} 拒绝写入`);
  }
}

/** 从动拒写（任何通道，含 program）：值由级联按 formula 维护。 */
function assertNotDerived(decl: DeclNode, path: string): void {
  if (decl.kind === "terminal" && decl.formula !== undefined) {
    throw new Error(`从动末端拒写（${path} 由程序按 formula 维护）`);
  }
}

// ---------------------------------------------------------------------------
// 数组级不变量（整数组、元素级、末端级写入前按祖先数组定向校验）
// ---------------------------------------------------------------------------

/** 写入路径穿越到的祖先数组：rel = 根内点分路径（数组本身），decl = 数组声明。 */
interface ArrayAncestor {
  rel: string;
  decl: ArrayDecl;
}

/**
 * 沿声明树走写入段序列，收集路径穿越到的、带数组级不变量（category / maxItems）的
 * 数组声明。容器按键下钻（数字段回退为键，与绝对路径解析同口径）；遇到数组一律下到
 * 元素结构（其后段属于元素），但只记录有不变量的数组；末端提前结束。
 */
function invariantArrayAncestors(
  rootDecl: ContainerDecl,
  segments: readonly AbsPathSegment[],
): ArrayAncestor[] {
  const ancestors: ArrayAncestor[] = [];
  let cursor: DeclNode = rootDecl;
  for (const [index, segment] of segments.entries()) {
    if (cursor.kind === "terminal") break;
    if (cursor.kind === "array") {
      if (cursor.category !== undefined || cursor.maxItems !== undefined) {
        ancestors.push({ rel: dotPathOf(segments.slice(0, index)), decl: cursor });
      }
      cursor = cursor.element;
      continue;
    }
    if (cursor.kind === "map") {
      // 映射层按键名下行到元素结构（数字下标已由路径解析拒绝；数组不变量只看数组）
      if (segment.kind === "wildcard") break;
      cursor = cursor.element;
      continue;
    }
    if (segment.kind === "wildcard") break;
    const key = segment.kind === "key" ? segment.key : String(segment.index);
    const child: DeclNode | undefined = cursor.children[key];
    if (child === undefined) break;
    cursor = child;
  }
  return ancestors;
}

/** 定向数组级检查：数组形状、索引连续（无空洞）、容量、分类成员；不重算元素公式。 */
function assertArrayInvariants(value: unknown, decl: ArrayDecl, at: string): void {
  if (!Array.isArray(value)) throw new Error(`数组值必须是数组（路径 "${at}"）`);
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error(`结构化数组不得含空洞（路径 "${at}[${i}]"）`);
  }
  if (decl.maxItems !== undefined && value.length > decl.maxItems) {
    throw new Error(`数组长度 ${value.length} 超出容量 ${decl.maxItems}（路径 "${at}"）`);
  }
  if (decl.category !== undefined) {
    for (let i = 0; i < value.length; i++) {
      const element = value[i];
      const field =
        typeof element === "object" && element !== null
          ? (element as Record<string, unknown>)["category"]
          : undefined;
      const current = isTerminalInstance(field) ? field.value : field;
      if (current !== decl.category) {
        throw new Error(`分类数组成员 category 必须等于 "${decl.category}"（路径 "${at}[${i}]"）`);
      }
    }
  }
}

/**
 * 祖先数组预校验：把本次写入应用到根的克隆，再对每个穿越到的数组做定向不变量检查
 * （元素类型已由 computeWriteValue 校验，不在此重算/重编译元素公式）。失败 = 抛错，
 * 发生在 writeRaw 之前，单条失败时数组不变。
 */
function assertArrayAncestors(
  rootDecl: ContainerDecl,
  rootValue: unknown,
  segments: readonly AbsPathSegment[],
  rootPrefix: string,
  written: unknown,
  deps: VarWriteDeps | undefined,
  atPath: string,
): void {
  if (deps === undefined) return;
  const ancestors = invariantArrayAncestors(rootDecl, segments);
  if (ancestors.length === 0) return;
  const clone = JSON.parse(JSON.stringify(rootValue)) as Record<string, unknown>;
  setByPath(clone, dotPathOf(segments), written);
  for (const { rel, decl } of ancestors) {
    const at = `${rootPrefix}.${rel}`;
    try {
      assertArrayInvariants(getByPath(clone, rel), decl, at);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`数组写入违反声明约束（${atPath}）：${detail}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 路径解析（写路径：无通配；无档内模板时只解析框架字段）
// ---------------------------------------------------------------------------

function container(children: Record<string, DeclNode>): ContainerDecl {
  return { kind: "container", children };
}

/** 仅框架声明模板（框架字段程序写不需要档内模板/作者声明；setClock 语义用）。 */
const FRAMEWORK_ONLY_TEMPLATE: VarsTemplate = {
  world: container({ ...SYSTEM_WORLD_CHILDREN }),
  character: container({ ...SYSTEM_CHAR_CHILDREN }),
  characterVars: container({}),
  types: {},
  categories: { world: new Map(), character: new Map() },
  routeSlots: { world: [], character: [] },
  timeUnits: DEFAULT_TIME_UNITS,
  resolve: () => {
    throw new Error("框架声明模板不提供点分路径解析");
  },
};

function resolveRequestDecl(abs: AbsPath, deps: VarWriteDeps | undefined, path: string): DeclNode {
  if (deps !== undefined) {
    return resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  }
  const head = abs.segments[0];
  if (abs.root === "world") {
    const headKey = head?.kind === "key" ? head.key : undefined;
    if (headKey === undefined || !SYSTEM_WORLD_KEYS.has(headKey)) {
      throw new Error(`作者变量写入需要档内模板：${path}`);
    }
  } else if (abs.root === "characters") {
    // 角色路径首段 = CID（目录键），框架字段判定看第 2 段
    const relHead = abs.segments[1];
    const relKey = relHead?.kind === "key" ? relHead.key : undefined;
    if (relKey === undefined || !Object.hasOwn(SYSTEM_CHAR_CHILDREN, relKey)) {
      throw new Error(`作者变量写入需要档内模板：${path}`);
    }
  }
  return resolveAbsPath(abs.root, abs.segments, FRAMEWORK_ONLY_TEMPLATE, { allowWildcard: false });
}

// ---------------------------------------------------------------------------
// 内容侧隐藏挂载槽写通道（<任意合法路径>.tags / .detags / .extend_tags）
// ---------------------------------------------------------------------------

/** 内容侧挂载与节点行为元键选择子：tags / detags / extend_tags / ref / active_when。 */
type MetaSelector = "tags" | "detags" | "extend_tags" | "ref" | "active_when";

interface MetaWriteTarget {
  selector: MetaSelector;
  /** 选择子去掉后的前缀绝对路径（可为 `world` / `characters.<cid>`） */
  prefix: string;
}

/** 路径尾部选择子识别：`.tags` / `.detags` / `.extend_tags` / `.ref` / `.active_when`（前缀缺失 = 交给路径解析报错）。 */
function metaSelectorOf(path: string): MetaWriteTarget | undefined {
  for (const selector of ["tags", "detags", "extend_tags", "ref", "active_when"] as const) {
    const suffix = `.${selector}`;
    if (path.endsWith(suffix)) return { selector, prefix: path.slice(0, -suffix.length) };
  }
  return undefined;
}

/** 开放类别名集合（vars-tags 的 category 条目合法性基准，固定为 TAG_CATEGORIES）。 */
const FIXED_TAG_CATEGORIES: ReadonlySet<string> = new Set<string>(TAG_CATEGORIES);

function extendRuleKey(rule: TagExtendRule): string {
  return JSON.stringify([rule.when, rule.add]);
}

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

/** 目标节点上的现有渠道链集合。 */
function currentMetaTagChains(target: unknown): TagChains {
  const raw = isShellInstance(target) ? target.tags : isPlainObject(target) ? target["tags"] : undefined;
  return Array.isArray(raw) ? normalizeTagChains(raw as TagChains) : [];
}

/** 目标节点上的现有摘除门槛列表。 */
function currentMetaDetags(target: unknown): string[] {
  const raw = isShellInstance(target) ? target.detags : isPlainObject(target) ? target["detags"] : undefined;
  return Array.isArray(raw) ? dedupeStrings(raw as string[]) : [];
}

/** 目标节点上的现有扩链规则列表。 */
function currentMetaExtendTags(target: unknown): TagExtendRule[] {
  const raw = isShellInstance(target)
    ? target.extend_tags
    : isPlainObject(target)
      ? target["extend_tags"]
      : undefined;
  if (raw === undefined || raw === null) return [];
  try {
    return normalizeTagExtend(raw as TagExtendInput);
  } catch {
    return [];
  }
}

/** 计算 `.tags` 新值：`=` 替换、`+=` 精确并集追加（不做子集吞并）、`-=` 按链签名移除。 */
function computeMetaTags(
  target: unknown,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
  inherited: TagChains,
): TagChains {
  const atPath = request.path;
  const current = currentMetaTagChains(target);
  let operand: TagChains;
  if (channel === "generic") {
    operand = parseTagChains(request.value, `${atPath} 写值`);
    if (deps !== undefined) {
      operand = operand.filter((chain) => chain.every((tag) => isTagNameLegal(tag, deps)));
    }
    if (request.op !== "-=") {
      const covered = new Set(inherited.map(chainSignature));
      operand = operand.filter((chain) => !covered.has(chainSignature(chain)));
    }
  } else {
    operand = normalizeTagChains(validateTagListWrite(request.value, deps));
  }
  if (request.op === "=") return normalizeTagChains(operand);
  if (request.op === "+=") return appendTagChainsExact(current, operand);
  const drop = new Set(operand.map(chainSignature));
  return current.filter((chain) => !drop.has(chainSignature(chain)));
}

/** 计算 `.detags` 新值：`=` 替换、`+=` 去重并集保序、`-=` 移除匹配项。 */
function computeMetaDetags(
  target: unknown,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): string[] {
  const atPath = request.path;
  const current = currentMetaDetags(target);
  let operand: string[];
  if (channel === "generic") {
    operand = parseDetags(request.value, `${atPath} 写值`);
    if (deps !== undefined) {
      operand = operand.filter((tag) => isTagNameLegal(tag, deps));
    }
  } else {
    operand = validateDetagsWrite(request.value, deps);
  }
  if (request.op === "=") return operand;
  if (request.op === "+=") return dedupeStrings([...current, ...operand]);
  const drop = new Set(operand);
  return current.filter((tag) => !drop.has(tag));
}

/** 计算 `.extend_tags` 新值：`=` 替换、`+=` 按规则签名去重追加、`-=` 按规则签名移除。 */
function computeMetaExtendTags(
  target: unknown,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): TagExtendRule[] {
  const atPath = request.path;
  const current = currentMetaExtendTags(target);
  let operand: TagExtendRule[];
  if (channel === "generic") {
    operand = parseExtendTags(request.value, `${atPath} 写值`);
    if (deps !== undefined) {
      operand = operand.filter(
        (rule) =>
          rule.when.every((tag) => isTagNameLegal(tag, deps)) &&
          rule.add.every((tag) => isTagNameLegal(tag, deps)),
      );
    }
  } else {
    operand = validateExtendTagsWrite(request.value, deps);
  }
  if (request.op === "=") return operand;
  if (request.op === "+=") {
    const out: TagExtendRule[] = [];
    const seen = new Set<string>();
    for (const rule of [...current, ...operand]) {
      const key = extendRuleKey(rule);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rule);
    }
    return out;
  }
  const drop = new Set(operand.map(extendRuleKey));
  return current.filter((rule) => !drop.has(extendRuleKey(rule)));
}

/** 计算内容侧挂载槽新值（按 tags / detags / extend_tags 分派）。 */
function computeMetaValue(
  selector: "tags" | "detags" | "extend_tags",
  target: unknown,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
  inherited: TagChains,
): TagChains | string[] | TagExtendRule[] {
  if (selector === "tags") return computeMetaTags(target, request, channel, deps, inherited);
  if (selector === "detags") return computeMetaDetags(target, request, channel, deps);
  return computeMetaExtendTags(target, request, channel, deps);
}

/** 计算节点行为元键写入值（ref / active_when 仅允许对非末端对象节点用 = 写入）。 */
function computeBehaviorMetaValue(
  selector: "ref" | "active_when",
  decl: DeclNode,
  target: unknown,
  request: VarWriteRequest,
): string {
  if (decl.kind === "terminal") {
    throw new Error(`末端节点不支持写入 .${selector}（${request.path}）`);
  }
  if (decl.kind === "array" || Array.isArray(target)) {
    throw new Error(`数组节点不支持写入 .${selector}，请定位到具体元素（${request.path}）`);
  }
  if (request.op !== "=") {
    throw new Error(`.${selector} 只支持 = 写入（${request.path}）`);
  }
  if (typeof request.value !== "string") {
    throw new Error(`${selector} 必须是字符串（${request.path}）`);
  }
  if (selector === "ref") {
    assertValidRefPath(request.value, request.path);
    return request.value;
  }
  return assertValidActiveWhen(request.value, request.path);
}

/** world 根内容侧挂载与行为元键写：host 可为根自身或任意容器/数组元素/字典条目/末端。 */
function writeWorldMeta(
  stores: VarWriteStores,
  abs: AbsPath,
  selector: MetaSelector,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const world = stores.world;
  if (world === undefined) throw new Error(`world 写入需要世界根：${request.path}`);
  const rel = dotPathOf(abs.segments);
  const decl = abs.segments.length === 0 ? (deps?.template.world ?? FRAMEWORK_ONLY_TEMPLATE.world) : resolveRequestDecl(abs, deps, request.path);
  const policy = policyFor(decl, worldFieldPolicy(rel));
  assertWriteAuthority(policy, channel, request.path);
  const target = rel === "" ? world.world : getByPath(world.world, rel);
  const writePath = rel === "" ? selector : `${rel}.${selector}`;
  if (selector === "ref" || selector === "active_when") {
    const next = computeBehaviorMetaValue(selector, decl, target, request);
    return [world.writeRaw(writePath, next)];
  }
  if (decl.kind === "terminal" && !isTerminalInstance(target)) {
    throw new Error(`末端实例不存在，不能写入其内容侧挂载（${request.path}）`);
  }
  const layers =
    selector !== "tags" || deps?.varsTags === undefined
      ? undefined
      : resolveAttachLayers(deps.varsTags.world, deps.template.world, { categories: FIXED_TAG_CATEGORIES });
  const inherited =
    layers === undefined || deps === undefined
      ? []
      : inheritedMountsAt(world.world, deps.template.world, layers, rel);
  const next = computeMetaValue(selector, target, request, channel, deps, inherited);
  return [world.writeRaw(writePath, next)];
}

/** 角色根内容侧挂载与行为元键写：host 可为角色根自身或任意容器/数组元素/字典条目/末端。 */
function writeCharacterMeta(
  stores: VarWriteStores,
  abs: AbsPath,
  selector: MetaSelector,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const characters = stores.characters;
  if (characters === undefined) throw new Error(`角色变量写入需要角色表：${request.path}`);
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key") {
    throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
  }
  const cid = cidSeg.key;
  if (characters.trees()[cid] === undefined) throw new Error(`deltas 指向未知角色 ${cid}：${request.path}`);
  const rel = dotPathOf(rest);
  const decl =
    rest.length === 0
      ? (deps?.template.character ?? FRAMEWORK_ONLY_TEMPLATE.character)
      : resolveRequestDecl(abs, deps, request.path);
  const policy = policyFor(decl, characterFieldPolicy(rel));
  assertWriteAuthority(policy, channel, request.path);
  const tree = characters.tree(cid);
  const target = rel === "" ? (tree as unknown) : getByPath(tree, rel);
  const writePath = rel === "" ? selector : `${rel}.${selector}`;
  if (selector === "ref" || selector === "active_when") {
    const next = computeBehaviorMetaValue(selector, decl, target, request);
    return [characters.writeRaw(cid, writePath, next)];
  }
  if (decl.kind === "terminal" && !isTerminalInstance(target)) {
    throw new Error(`末端实例不存在，不能写入其内容侧挂载（${request.path}）`);
  }
  const layers =
    selector !== "tags" || deps?.varsTags === undefined
      ? undefined
      : resolveAttachLayers(deps.varsTags.character, deps.template.character, {
          categories: FIXED_TAG_CATEGORIES,
          ownerCid: cid,
        });
  const inherited =
    layers === undefined || deps === undefined
      ? []
      : inheritedMountsAt(tree, deps.template.character, layers, rel);
  const next = computeMetaValue(selector, target, request, channel, deps, inherited);
  return [characters.writeRaw(cid, writePath, next)];
}

// ---------------------------------------------------------------------------
// 单条写入（world / characters）
// ---------------------------------------------------------------------------

/** 解析根内段序列对应的声明节点与最近外层数组/映射元素上下文前缀（用于静态路由相对路径补齐）。 */
function resolveDeclAndElementPrefix(
  rootDecl: ContainerDecl,
  segments: readonly AbsPathSegment[],
): { decl: DeclNode; elementPrefix: string } | undefined {
  let cursor: DeclNode = rootDecl;
  let elementPrefix = "";
  for (const [index, segment] of segments.entries()) {
    if (cursor.kind === "terminal") return undefined;
    if (cursor.kind === "array") {
      if (segment.kind !== "index") return undefined;
      elementPrefix = dotPathOf(segments.slice(0, index + 1));
      cursor = cursor.element;
      continue;
    }
    if (cursor.kind === "map") {
      if (segment.kind !== "key") return undefined;
      if (cursor.keys !== undefined && !cursor.keys.includes(segment.key)) return undefined;
      elementPrefix = dotPathOf(segments.slice(0, index + 1));
      cursor = cursor.element;
      continue;
    }
    if (segment.kind === "wildcard") return undefined;
    const key = segment.kind === "key" ? segment.key : String(segment.index);
    const child: DeclNode | undefined = cursor.children[key];
    if (child === undefined) return undefined;
    cursor = child;
  }
  return { decl: cursor, elementPrefix };
}

function prefixRouteRelPath(elementPrefix: string, relPath: string): string {
  const normalized = splitVarPath(relPath).join(".");
  return elementPrefix === "" ? normalized : `${elementPrefix}.${normalized}`;
}

function rebaseStaticRule(rule: ValueRouteRule, elementPrefix: string): ValueRouteRule {
  return {
    ...rule,
    target: prefixRouteRelPath(elementPrefix, rule.target),
    threshold:
      typeof rule.threshold === "string"
        ? prefixRouteRelPath(elementPrefix, rule.threshold)
        : rule.threshold,
  };
}

function rebaseStaticRuleAbs(
  rule: ValueRouteRule,
  rootPrefix: string,
  elementPrefix: string,
): ValueRouteRule {
  const rebased = rebaseStaticRule(rule, elementPrefix);
  return {
    ...rebased,
    target: `${rootPrefix}.${rebased.target}`,
    threshold:
      typeof rebased.threshold === "string"
        ? `${rootPrefix}.${rebased.threshold}`
        : rebased.threshold,
    origin: "static",
  };
}

function statusEntryIdOf(entry: unknown): string {
  if (!isPlainObject(entry)) return "";
  const idNode = entry["id"];
  if (isTerminalInstance(idNode)) return typeof idNode.value === "string" ? idNode.value : "";
  return typeof idNode === "string" ? idNode : "";
}

/**
 * 开放字典单键删除（value: null）：
 * 仅当父节点声明为开放 map（keys === undefined）、op === "="、value === null 时触发；
 * 存在则通过父字典浅拷贝经 writeRaw(parentRel, nextMap) 落账，缺失则幂等返回 []。
 */
function tryDeleteOpenMapKey(input: {
  root: WrittenRoot;
  segments: readonly AbsPathSegment[];
  request: VarWriteRequest;
  channel: WriteChannel;
  deps: VarWriteDeps | undefined;
  tree: Readonly<Record<string, unknown>>;
  writeRaw: (relPath: string, written: unknown) => VarChange;
}): VarChange[] | undefined {
  const { root, segments, request, channel, deps, tree, writeRaw } = input;
  if (request.op !== "=" || request.value !== null || segments.length < 2) return undefined;
  const leafSeg = segments[segments.length - 1]!;
  if (leafSeg.kind !== "key") return undefined;
  const parentSegs = segments.slice(0, -1);
  const parentAbs: AbsPath =
    root.kind === "world"
      ? { root: "world", segments: parentSegs }
      : { root: "characters", segments: [{ kind: "key", key: root.cid }, ...parentSegs] };
  const parentPrefix = root.kind === "world" ? "world" : `characters.${root.cid}`;
  const parentRel = dotPathOf(parentSegs);
  const parentPath = `${parentPrefix}.${parentRel}`;
  const parentDecl = resolveRequestDecl(parentAbs, deps, parentPath);
  if (parentDecl.kind !== "map" || parentDecl.keys !== undefined) return undefined;
  const parentExplicit =
    root.kind === "world" ? worldFieldPolicy(parentRel) : characterFieldPolicy(parentRel);
  assertWriteAuthority(policyFor(parentDecl, parentExplicit), channel, parentPath);
  const currentParent = getByPath(tree, parentRel);
  if (!isPlainObject(currentParent) || !Object.hasOwn(currentParent, leafSeg.key)) {
    return [];
  }
  const nextMap: Record<string, unknown> = { ...currentParent };
  delete nextMap[leafSeg.key];
  return [writeRaw(parentRel, nextMap)];
}

/**
 * 持续效果 statuses 增量追加（+=）与按 id 移除（-=）：
 * 仅对 `characters.<cid>.statuses` 生效，经整数组 writeRaw 落账以保证标准可回溯。
 */
function writeStatusesPatch(input: {
  cid: string;
  decl: DeclNode;
  before: unknown;
  request: VarWriteRequest;
  deps: VarWriteDeps | undefined;
  tree: Readonly<Record<string, unknown>>;
  rest: readonly AbsPathSegment[];
  characters: CharactersStore;
}): VarChange[] {
  const { cid, decl, before, request, deps, tree, rest, characters } = input;
  if (decl.kind !== "array") {
    throw new Error(`statuses 声明必须是数组（${request.path}）`);
  }
  const currentRaw = Array.isArray(before) ? before : [];
  const formulaRoot = deps?.template.character ?? FRAMEWORK_ONLY_TEMPLATE.character;
  if (request.op === "+=") {
    const items = Array.isArray(request.value)
      ? request.value
      : isPlainObject(request.value)
        ? [request.value]
        : null;
    if (items === null) {
      throw new Error(`statuses += 需要持续效果对象或对象数组（${request.path}）`);
    }
    if (items.length === 0) return [];
    const nextList = [...currentRaw];
    for (const [idx, item] of items.entries()) {
      const normalized = normalizeInstance(
        item,
        decl.element,
        `${request.path}[${idx}]`,
        deps,
        true,
        formulaRoot,
      );
      const id = statusEntryIdOf(normalized);
      if (id !== "") {
        const existingIdx = nextList.findIndex((existing) => statusEntryIdOf(existing) === id);
        if (existingIdx >= 0) {
          nextList[existingIdx] = normalized;
          continue;
        }
      }
      nextList.push(normalized);
    }
    if (deps !== undefined) {
      assertArrayAncestors(
        deps.template.character,
        tree,
        rest,
        `characters.${cid}`,
        nextList,
        deps,
        request.path,
      );
    }
    return [characters.writeRaw(cid, "statuses", nextList)];
  }
  const rawIds =
    typeof request.value === "string"
      ? [request.value]
      : Array.isArray(request.value) && request.value.every((v) => typeof v === "string")
        ? (request.value as string[])
        : null;
  if (rawIds === null) {
    throw new Error(`statuses -= 需要 id 字符串或 id 字符串数组（${request.path}）`);
  }
  const dropIds = new Set(rawIds.filter((id) => id !== ""));
  if (dropIds.size === 0) return [];
  const nextList = currentRaw.filter((entry) => !dropIds.has(statusEntryIdOf(entry)));
  if (nextList.length === currentRaw.length) return [];
  return [characters.writeRaw(cid, "statuses", nextList)];
}

/**
 * 尝试对 generic 通道的 number 末端写入执行全系统绝对路径数值流路由（intercept / overflow）：
 * 汇总末端静态路由、dynamicRoutes、world.routes、各角色私有 routes/statuses/routeSlots 及跨角色规则；
 * 返回 undefined 表示无匹配路由、交回常规直写，触发则原子校验并写回全部受影响根且逐根标记 cascadeDerived。
 */
function tryRoutedNumericWrite(input: {
  root: WrittenRoot;
  rel: string;
  decl: DeclNode;
  before: unknown;
  request: VarWriteRequest;
  channel: WriteChannel;
  deps: VarWriteDeps | undefined;
  stores: VarWriteStores;
  touch: (root: WrittenRoot) => void;
}): VarChange[] | undefined {
  const { root, rel, decl, before, request, channel, deps, stores, touch } = input;
  if (channel !== "generic" || deps === undefined) return undefined;
  if (decl.kind !== "terminal" || decl.valueType !== "number") return undefined;
  if (typeof request.value !== "number" || !Number.isFinite(request.value)) return undefined;
  const beforeVal = isTerminalInstance(before) ? before.value : undefined;
  if (typeof beforeVal !== "number" || !Number.isFinite(beforeVal)) return undefined;

  const delta =
    request.op === "+="
      ? request.value
      : request.op === "-="
        ? -request.value
        : request.value - beforeVal;
  if (delta === 0) return undefined;

  const worldRoot = stores.world?.world;
  const charScopeCache = new Map<string, Readonly<Record<string, unknown>>>();
  const charScopeOf = (cid: string): Readonly<Record<string, unknown>> | undefined => {
    const cached = charScopeCache.get(cid);
    if (cached !== undefined) return cached;
    const tree = stores.characters?.trees()[cid];
    if (tree === undefined) return undefined;
    const scope = characterEvalScope(tree, worldRoot) as Readonly<Record<string, unknown>>;
    charScopeCache.set(cid, scope);
    return scope;
  };

  const rulesFor = (absPath: string): readonly ValueRouteRule[] => {
    let abs: AbsPath;
    try {
      abs = parseAbsPath(absPath);
    } catch {
      return [];
    }
    if (abs.root !== "world" && abs.root !== "characters") return [];
    const writtenCid =
      abs.root === "characters" && abs.segments[0]?.kind === "key" ? abs.segments[0].key : undefined;
    if (abs.root === "characters" && writtenCid === undefined) return [];
    const relSegs = abs.root === "world" ? abs.segments : abs.segments.slice(1);
    if (relSegs.length === 0) return [];
    const relPath = dotPathOf(relSegs);
    const rootPrefix = abs.root === "world" ? "world" : `characters.${writtenCid!}`;
    const targetRootDecl = abs.root === "world" ? deps.template.world : deps.template.character;

    // 1. 末端静态路由
    const resolved = resolveDeclAndElementPrefix(targetRootDecl, relSegs);
    const staticRules =
      resolved !== undefined && resolved.decl.kind === "terminal" && resolved.decl.routing !== undefined
        ? resolved.decl.routing.map((rule) =>
            rebaseStaticRuleAbs(rule, rootPrefix, resolved.elementPrefix),
          )
        : [];

    // 2. dynamicRoutes（兼容注入）
    const dynRoot: WrittenRoot =
      abs.root === "world" ? { kind: "world" } : { kind: "character", cid: writtenCid! };
    const dynCtx =
      abs.root === "world"
        ? ({ kind: "world_slot" } as const)
        : ({ kind: "character_private", ownerCid: writtenCid! } as const);
    const dynamicRules: ValueRouteRule[] = [];
    if (deps.dynamicRoutes !== undefined) {
      for (const rule of deps.dynamicRoutes(dynRoot, relPath)) {
        const expanded = expandValueRouteRule(
          {
            source: absPath,
            mode: rule.mode,
            direction: rule.direction,
            target: rule.target,
            threshold: rule.threshold,
            ratio: rule.ratio,
            priority: rule.priority,
          },
          dynCtx,
          `${absPath}:dynamicRoutes`,
          rule.origin ?? "private",
        );
        if (expanded !== undefined) dynamicRules.push(expanded.rule);
      }
    }

    // 3. world.routes 通用路由
    const writtenCharScope = writtenCid !== undefined ? charScopeOf(writtenCid) : undefined;
    const universalRules =
      worldRoot === undefined
        ? []
        : collectMapValueRoutes({
            mapNode: worldRoot["routes"],
            mapDecl: deps.template.world.children["routes"],
            ownerRoot: worldRoot,
            evalOwnerRoot: writtenCharScope ?? worldRoot,
            worldRoot,
            scopeCtx: { kind: "world_universal", writtenCid },
            absSourcePath: absPath,
            origin: "universal",
            pathLabel: "world.routes",
          });

    // 4. world.routeSlots
    const worldSlotRules =
      abs.root === "world" && worldRoot !== undefined
        ? collectSlotValueRoutes({
            slotPaths: deps.template.routeSlots.world,
            ownerRoot: worldRoot,
            worldRoot,
            declRoot: deps.template.world,
            scopeCtx: { kind: "world_slot" },
            absSourcePath: absPath,
            origin: "private",
          })
        : [];

    // 5. 全角色扫描（宿主私有 routes / statuses[].routes / routeSlots + 显式跨角色 / source.* 规则）
    const charRules: ValueRouteRule[] = [];
    if (stores.characters !== undefined) {
      for (const ownerCid of Object.keys(stores.characters.trees())) {
        const ownerScope = charScopeOf(ownerCid);
        if (ownerScope === undefined) continue;
        charRules.push(
          ...collectStatusAbsRoutes(ownerScope, ownerCid, absPath, worldRoot),
          ...collectMapValueRoutes({
            mapNode: ownerScope["routes"],
            mapDecl: deps.template.character.children["routes"],
            ownerRoot: ownerScope,
            worldRoot,
            scopeCtx: { kind: "character_private", ownerCid },
            absSourcePath: absPath,
            origin: "private",
            pathLabel: `characters.${ownerCid}.routes`,
          }),
          ...collectSlotValueRoutes({
            slotPaths: deps.template.routeSlots.character,
            ownerRoot: ownerScope,
            worldRoot,
            declRoot: deps.template.character,
            scopeCtx: { kind: "character_private", ownerCid },
            absSourcePath: absPath,
            origin: "private",
          }),
        );
      }
    }

    return [...staticRules, ...dynamicRules, ...universalRules, ...worldSlotRules, ...charRules];
  };

  const readNumber = (absPath: string): number | undefined => {
    let abs: AbsPath;
    try {
      abs = parseAbsPath(absPath);
    } catch {
      return undefined;
    }
    if (abs.root === "world") {
      if (worldRoot === undefined) return undefined;
      const node = getByPath(worldRoot, dotPathOf(abs.segments));
      if (!isTerminalInstance(node)) return undefined;
      return typeof node.value === "number" && Number.isFinite(node.value) ? node.value : undefined;
    }
    if (abs.root === "characters") {
      const [cidSeg, ...rest] = abs.segments;
      if (cidSeg?.kind !== "key" || rest.length === 0) return undefined;
      const scope = charScopeOf(cidSeg.key);
      if (scope === undefined) return undefined;
      const node = getByPath(scope, dotPathOf(rest));
      if (!isTerminalInstance(node)) return undefined;
      return typeof node.value === "number" && Number.isFinite(node.value) ? node.value : undefined;
    }
    return undefined;
  };

  const isPathActive = (absPath: string): boolean => {
    let abs: AbsPath;
    try {
      abs = parseAbsPath(absPath);
    } catch {
      return false;
    }
    if (abs.root === "world") {
      if (worldRoot === undefined) return false;
      return isRoutePathActive(dotPathOf(abs.segments), {
        ownerRoot: worldRoot,
        worldRoot,
        declRoot: deps.template.world,
      });
    }
    if (abs.root === "characters") {
      const [cidSeg, ...rest] = abs.segments;
      if (cidSeg?.kind !== "key" || rest.length === 0) return false;
      const scope = charScopeOf(cidSeg.key);
      if (scope === undefined) return false;
      return isRoutePathActive(dotPathOf(rest), {
        ownerRoot: scope,
        worldRoot,
        declRoot: deps.template.character,
      });
    }
    return false;
  };

  const initialAbsPath = root.kind === "world" ? `world.${rel}` : `characters.${root.cid}.${rel}`;
  if (rulesFor(initialAbsPath).length === 0) return undefined;

  const writes = planRoutedNumericWrites({
    sourcePath: initialAbsPath,
    delta,
    readNumber,
    rulesFor,
    isPathActive,
  });

  const prepared: Array<{ targetRoot: WrittenRoot; relPath: string; written: unknown }> = [];
  for (const write of writes) {
    const targetAbs = parseAbsPath(write.path);
    if (targetAbs.root === "world") {
      if (stores.world === undefined) {
        throw new Error(`world 写入需要世界根：${write.path}`);
      }
      const targetRel = dotPathOf(targetAbs.segments);
      const targetDecl = resolveRequestDecl(targetAbs, deps, write.path);
      const targetPolicy = policyFor(targetDecl, worldFieldPolicy(targetRel));
      assertNotDerived(targetDecl, write.path);
      assertWriteAuthority(targetPolicy, channel, write.path);

      const targetBefore = getByPath(stores.world.world, targetRel);
      const targetWritten = computeWriteValue(
        targetDecl,
        targetBefore,
        { path: write.path, op: "=", value: write.after },
        write.path,
        deps,
        false,
        channel,
      );
      assertArrayAncestors(
        deps.template.world,
        stores.world.world,
        targetAbs.segments,
        "world",
        targetWritten,
        deps,
        write.path,
      );
      prepared.push({ targetRoot: { kind: "world" }, relPath: targetRel, written: targetWritten });
      continue;
    }
    if (targetAbs.root === "characters") {
      if (stores.characters === undefined) {
        throw new Error(`角色变量写入需要角色表：${write.path}`);
      }
      const [cidSeg, ...rest] = targetAbs.segments;
      if (cidSeg === undefined || cidSeg.kind !== "key") {
        throw new Error(`角色路径 "${write.path}" 的 CID 段必须是具体角色键`);
      }
      const targetCid = cidSeg.key;
      const targetRawTree = stores.characters.trees()[targetCid];
      if (targetRawTree === undefined) {
        throw new Error(`deltas 指向未知角色 ${targetCid}：${write.path}`);
      }
      const targetRel = dotPathOf(rest);
      const targetDecl = resolveRequestDecl(targetAbs, deps, write.path);
      const targetExplicit = characterFieldPolicy(targetRel);
      const targetPolicy = policyFor(targetDecl, targetExplicit);
      assertNotDerived(targetDecl, write.path);
      assertWriteAuthority(targetPolicy, channel, write.path);

      const targetBefore = getByPath(targetRawTree, targetRel);
      const targetWritten = computeWriteValue(
        targetDecl,
        targetBefore,
        { path: write.path, op: "=", value: write.after },
        write.path,
        deps,
        true,
        channel,
      );
      if (targetExplicit !== undefined) {
        const semantic = isTerminalInstance(targetWritten) ? targetWritten.value : write.after;
        validateFrameworkValue(targetRel, semantic);
      }
      assertArrayAncestors(
        deps.template.character,
        targetRawTree,
        rest,
        `characters.${targetCid}`,
        targetWritten,
        deps,
        write.path,
      );
      prepared.push({
        targetRoot: { kind: "character", cid: targetCid },
        relPath: targetRel,
        written: targetWritten,
      });
      continue;
    }
    throw new Error(`内容根 "${targetAbs.root}" 不支持数值路由写回：${write.path}`);
  }

  const out: VarChange[] = [];
  for (const item of prepared) {
    touch(item.targetRoot);
    if (item.targetRoot.kind === "world") {
      out.push(stores.world!.writeRaw(item.relPath, item.written));
    } else {
      out.push(stores.characters!.writeRaw(item.targetRoot.cid, item.relPath, item.written));
    }
  }
  return out;
}

/** world 域：策略 → 从动 → 值校验 → writeRaw → 整根级联。 */
function writeWorldRequest(
  stores: VarWriteStores,
  abs: AbsPath,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
  touch: (root: WrittenRoot) => void,
): VarChange[] {
  const world = stores.world;
  if (world === undefined) throw new Error(`world 写入需要世界根：${request.path}`);
  const rel = dotPathOf(abs.segments);
  const decl = resolveRequestDecl(abs, deps, request.path);
  const policy = policyFor(decl, worldFieldPolicy(rel));
  assertNotDerived(decl, request.path);
  assertWriteAuthority(policy, channel, request.path);
  const deleted = tryDeleteOpenMapKey({
    root: { kind: "world" },
    segments: abs.segments,
    request,
    channel,
    deps,
    tree: world.world,
    writeRaw: (relPath, written) => world.writeRaw(relPath, written),
  });
  if (deleted !== undefined) return deleted;
  const before = getByPath(world.world, rel);
  if (deps !== undefined) {
    const routed = tryRoutedNumericWrite({
      root: { kind: "world" },
      rel,
      decl,
      before,
      request,
      channel,
      deps,
      stores,
      touch,
    });
    if (routed !== undefined) return routed;
  }
  const written = computeWriteValue(decl, before, request, request.path, deps, false, channel);
  if (deps !== undefined) {
    assertArrayAncestors(deps.template.world, world.world, abs.segments, "world", written, deps, request.path);
  }
  return [world.writeRaw(rel, written)];
}

/** 角色域：cid 必须存在；一切写路径直接落到该角色的单树。 */
function writeCharacterRequest(
  stores: VarWriteStores,
  abs: AbsPath,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
  touch: (root: WrittenRoot) => void,
): VarChange[] {
  const characters = stores.characters;
  if (characters === undefined) throw new Error(`角色变量写入需要角色表：${request.path}`);
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key") {
    throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
  }
  const cid = cidSeg.key;
  if (characters.trees()[cid] === undefined) throw new Error(`deltas 指向未知角色 ${cid}：${request.path}`);
  const decl = resolveRequestDecl(abs, deps, request.path);
  const rel = dotPathOf(rest);
  const explicit = characterFieldPolicy(rel);
  const policy = policyFor(decl, explicit);
  assertNotDerived(decl, request.path);
  assertWriteAuthority(policy, channel, request.path);

  // 事实类系统字段：等级（generic 同批结算事件式发点/降级）
  if (rel === "level.current" && channel === "generic") {
    return applyLevelCurrentDelta(stores, cid, request, deps);
  }
  if (rel === "location" && request.op !== "=") {
    throw new Error(`location 只支持整体 = 替换：${request.path}`);
  }
  if (rel === "initiative" && request.op !== "=") {
    throw new Error(`initiative 只支持整体 = 写入：${request.path}`);
  }
  if (rel === "pending_invitation" && request.op !== "=") {
    throw new Error(`pending_invitation 只支持整体 = 写入：${request.path}`);
  }

  const tree = characters.tree(cid);
  const deleted = tryDeleteOpenMapKey({
    root: { kind: "character", cid },
    segments: rest,
    request,
    channel,
    deps,
    tree,
    writeRaw: (relPath, written) => characters.writeRaw(cid, relPath, written),
  });
  if (deleted !== undefined) return deleted;
  const before = getByPath(tree, rel);
  if (rel === "statuses" && (request.op === "+=" || request.op === "-=")) {
    return writeStatusesPatch({ cid, decl, before, request, deps, tree, rest, characters });
  }
  const progression = deps?.progression ?? null;
  const isExpOverflowTerminal =
    progression !== null && progression.expVarsPath === rel && progression.curve !== undefined;
  if (deps !== undefined && !isExpOverflowTerminal) {
    const routed = tryRoutedNumericWrite({
      root: { kind: "character", cid },
      rel,
      decl,
      before,
      request,
      channel,
      deps,
      stores,
      touch,
    });
    if (routed !== undefined) return routed;
  }
  let written: unknown;
  if (rel === "initiative" && request.value === null) {
    // initiative 容器恒存在：整体 null = 两个末端清回 null（不是容器缺失）
    const held = isPlainObject(before) ? before : {};
    const leaf = (key: string): TerminalInstance => ({ value: null, tags: existingTags(held[key]) });
    written = { value: leaf("value"), group: leaf("group") };
  } else if (rel === "pending_invitation" && request.value === null) {
    // pending_invitation 容器恒存在：整体 null = 清回空态容器
    const held = isPlainObject(before) ? before : {};
    const leaf = <K extends keyof typeof EMPTY_PENDING_INVITATION>(
      key: K,
    ): TerminalInstance => ({
      value: EMPTY_PENDING_INVITATION[key] as TerminalInstance["value"],
      tags: existingTags(held[key]),
    });
    written = {
      kind: leaf("kind"),
      contact_seq: leaf("contact_seq"),
      inviter: leaf("inviter"),
      tool: leaf("tool"),
      mode: leaf("mode"),
      public_cids: { value: [...EMPTY_PENDING_INVITATION.public_cids], tags: existingTags(held["public_cids"]) },
      pre_wake_timer: leaf("pre_wake_timer"),
      armed: leaf("armed"),
    };
  } else {
    written = computeWriteValue(decl, before, request, request.path, deps, true, channel);
  }
  // 程序写系统沿途容器 = 整体替换该容器：作者挂在其下的扩展字段（level.realm /
  // location.region / initiative.note 等）原样保留，不因系统末端更新而丢失；
  // location 整体写（含 GM generic）未给出 coords 时保留既有坐标数组，避免地点名更新清掉坐标
  if ((channel === "program" || rel === "location") && decl.kind === "container") {
    written = withAuthorSiblings(before, written);
  }
  if (explicit !== undefined) {
    const semantic =
      request.op === "=" && request.value !== null
        ? request.value
        : isTerminalInstance(written)
          ? written.value
          : containerSemanticOf(written);
    validateFrameworkValue(rel, semantic);
  }
  if (deps !== undefined) {
    assertArrayAncestors(
      deps.template.character,
      tree,
      rest,
      `characters.${cid}`,
      written,
      deps,
      request.path,
    );
  }
  // 经验末端：等级内相对经验，写入时结算溢出（升级 + 余数结转 + 事件式发点）
  if (isExpOverflowTerminal) {
    return applyExpDelta(stores, cid, written, rel, deps!, progression!);
  }
  return [characters.writeRaw(cid, rel, written)];
}

/**
 * 经验写入：`exp` 为当前等级内经验，溢出部分逐级结转（consumeExp），
 * 升级级数与 exp 余数、事件式发点同批落账；写后整根级联。
 */
function applyExpDelta(
  stores: VarWriteStores,
  cid: string,
  written: unknown,
  rel: string,
  deps: VarWriteDeps,
  progression: CompiledProgression,
): VarChange[] {
  const characters = stores.characters!;
  const shell = written as TerminalInstance;
  if (typeof shell.value !== "number" || !Number.isFinite(shell.value)) {
    throw new Error(`经验末端必须是有限数值：characters.${cid}.${rel}`);
  }
  const state = characters.get(cid);
  const consumed = consumeExp(progression.curve!, state.level.current, shell.value);
  const changes: VarChange[] = [characters.writeRaw(cid, rel, { ...shell, value: consumed.exp })];
  if (consumed.gained > 0) {
    const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, consumed.level);
    changes.push(
      ...characters.setVars(cid, {
        level: settlement.level,
        ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
      }),
    );
  }
  return changes;
}

/**
 * level.current 写入（generic）：数值 =/+=/-= 校验后与账本一次落账。
 * 有进度配置时同批结算事件式发点（`credit = floor(new − max(old, upgraded)) × pointsPerLevel`，
 * 仅在等级增加时加进 bonus）与降级语义（`downgrade=regrant` 且降级 → upgraded 下调）；
 * 无配置 = 只写等级。level 容器整体写（回溯按 before 容器还原），has_tag 池随级联重算。
 */
function applyLevelCurrentDelta(
  stores: VarWriteStores,
  cid: string,
  request: VarWriteRequest,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const characters = stores.characters!;
  const state: CharacterState = characters.get(cid);
  const next = computeLevelCurrent(state.level.current, request);
  const progression = deps?.progression ?? null;
  if (progression === null) {
    return characters.setVars(cid, {
      level: { current: next, upgraded: state.level.upgraded },
    });
  }
  const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, next);
  return characters.setVars(cid, {
    level: settlement.level,
    ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
  });
}

/** level.current 数值运算。 */
function computeLevelCurrent(current: number, request: VarWriteRequest): number {
  if (typeof request.value !== "number" || !Number.isFinite(request.value)) {
    throw new Error(`level.current 写入需要有限数值：${request.path}`);
  }
  if (request.op === "=") return request.value;
  const next = request.op === "+=" ? current + request.value : current - request.value;
  if (!Number.isFinite(next)) throw new Error(`level.current 写入结果非有限数值：${request.path}`);
  return next;
}

// ---------------------------------------------------------------------------
// 单一写入口
// ---------------------------------------------------------------------------

/** 写入目标根（批内去重：同根只级联一次）。 */
type WrittenRoot = { kind: "world" } | { kind: "character"; cid: string };

function writeRequests(
  stores: VarWriteStores,
  requests: readonly VarWriteRequest[],
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const changes: VarChange[] = [];
  const roots: WrittenRoot[] = [];
  const touched = new Set<string>();
  const touch = (root: WrittenRoot): void => {
    const key = root.kind === "world" ? "world" : `character:${root.cid}`;
    if (touched.has(key)) return;
    touched.add(key);
    roots.push(root);
  };
  for (const request of requests) {
    const meta = metaSelectorOf(request.path);
    if (meta !== undefined) {
      const metaAbs = parseAbsPath(meta.prefix);
      if (metaAbs.root === "events" || metaAbs.root === "lores") {
        throw new Error(`内容根 "${metaAbs.root}" 的结构由代码固定，不走变量写入口：${request.path}`);
      }
      if (metaAbs.root === "world") {
        touch({ kind: "world" });
        changes.push(...writeWorldMeta(stores, metaAbs, meta.selector, request, channel, deps));
        continue;
      }
      const metaCid = metaAbs.segments[0];
      if (metaCid === undefined || metaCid.kind !== "key") {
        throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
      }
      touch({ kind: "character", cid: metaCid.key });
      changes.push(...writeCharacterMeta(stores, metaAbs, meta.selector, request, channel, deps));
      continue;
    }
    const abs = parseAbsPath(request.path);
    if (abs.root === "events" || abs.root === "lores") {
      throw new Error(`内容根 "${abs.root}" 的结构由代码固定，不走变量写入口：${request.path}`);
    }
    if (abs.root === "world") {
      touch({ kind: "world" });
      changes.push(...writeWorldRequest(stores, abs, request, channel, deps, touch));
      continue;
    }
    const [cidSeg] = abs.segments;
    if (cidSeg === undefined || cidSeg.kind !== "key") {
      throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
    }
    touch({ kind: "character", cid: cidSeg.key });
    changes.push(...writeCharacterRequest(stores, abs, request, channel, deps, touch));
  }
  // 批量写入：同一根只级联一次（直编/批量程序写不产生中间态级联记录）
  if (deps !== undefined) {
    for (const root of roots) changes.push(...cascadeDerived(stores, root, deps));
  }
  return changes;
}

/**
 * 变量单一写入口：逐条解析 → 策略（存在性/修改权/从动）→ 值校验 → 落账 →
 * 该根整根从动级联。任一请求非法即抛错（调用方丢弃整个 draft/步）；返回按序产出的
 * VarChange 列表。deps 省略 = 仅框架字段程序写（时钟写口与未接线的裸 store 写入，
 * 不校验 TAG 名称、不触发级联）。
 */
export function writeVars(
  stores: VarWriteStores,
  requests: readonly VarWriteRequest[],
  channel: WriteChannel,
  deps?: VarWriteDeps,
): VarChange[] {
  return writeRequests(stores, requests, channel, deps);
}

/** 时钟级联接线（worldStore.setClock 用）：world 根写落后追加时间依赖的角色根级联。 */
export interface ClockCascadeBinding {
  characters: CharactersStore;
  deps: VarWriteDeps;
}

/**
 * 时钟写口（调度专用）：把绝对分钟标量经同一 `writeVars` 的 program 通道写到
 * `world.time.clock`（末端 `=`，保留外壳 tags；策略表 world.time.clock = 仅程序），
 * 产出该末端 VarChange；写入先触发 world 根级联（重算 world.time.* 派生分叉与
 * world.calendars[]），随后时钟有变时再级联声明了 `time.*` 依赖的角色根——角色根因此
 * 看到刚重算完的完整 world.time。未接线 = 仅框架写（装配前/裸 store 单元测试）。
 */
export function writeWorldClock(
  world: WorldStore,
  to: number,
  binding?: ClockCascadeBinding,
): VarChange[] {
  if (!Number.isSafeInteger(to) || to < 0) {
    throw new Error(`world.time.clock 必须是非负安全整数分钟: ${to}`);
  }
  const beforeClock = world.clock;
  const time = world.world["time"];
  if (!isPlainObject(time)) throw new Error("world.time 系统分支缺失（时钟是必备结构）");
  const stores: VarWriteStores = binding === undefined ? { world } : { world, characters: binding.characters };
  const changes = writeVars(stores, [{ path: "world.time.clock", op: "=", value: to }], "program", binding?.deps);
  if (changes.length === 0) throw new Error("world.time.clock 写入未产出变更记录");
  if (binding !== undefined && world.clock !== beforeClock) {
    changes.push(...cascadeTimeDependentCharacters(stores, binding.deps));
  }
  return changes;
}

/**
 * 双根 deltas 应用（GM 裁决包/突发包统一写入通道）= generic 通道的 writeVars 包装：
 * 路由 → 策略/模板校验 → 落账 → 该根从动级联，任一 delta 非法即抛错（调用方丢弃整个
 * draft/步）。返回按序产出的 VarChange 列表。
 */
export function applyVarDeltas(
  stores: VarWriteStores,
  deltas: readonly StateDelta[],
  deps: VarWriteDeps,
): VarChange[] {
  return writeVars(
    stores,
    deltas.map((delta) => ({ path: delta.path, op: delta.op, value: delta.value })),
    "generic",
    deps,
  );
}
