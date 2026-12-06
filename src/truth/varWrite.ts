/**
 * 变量单一写入口（truth 层；纯内存变异）：`writeVars(stores, requests, channel, deps)`。
 *
 * 三通道：`generic` = GM deltas / 动作 effects / 加点；`program` = 调度 / 升级账本 /
 * 技能线 / 建角 / 迁移；`admin` = 状态直编。逐条 `parseAbsPath` + `resolveAbsPath`
 * （写路径拒 `[*]` 通配）→ 取策略（框架字段表 / 作者声明）→ 从动拒写 → 修改权
 * （`仅程序` 字段在 generic/admin 拒）→ 值校验（框架字段值语义 + normalizeInstance）→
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
import type { TagCategory } from "../tags/registry.js";
import type { StateDelta } from "../types.js";
import {
  buildRootDerivedPlan,
  evalDerivedTarget,
  targetsUseTimeDependencies,
} from "../vars/derived.js";
import type { CompiledProgression } from "../vars/progression.js";
import { consumeExp, settleLevelChange } from "../vars/progression.js";
import {
  characterEvalScope,
  characterFieldPolicy,
  declaredFieldPolicy,
  SYSTEM_CHAR_CHILDREN,
  validateFrameworkValue,
  type FieldPolicy,
} from "../vars/systemChar.js";
import { minutesToWorldTime, SYSTEM_WORLD_CHILDREN, worldFieldPolicy } from "../vars/systemWorld.js";
import {
  dotPathOf,
  parseAbsPath,
  resolveAbsPath,
  splitVarPath,
  type AbsPath,
  type AbsPathSegment,
  type ArrayDecl,
  type ContainerDecl,
  type DeclNode,
  type VarsTemplate,
} from "../vars/template.js";
import {
  isTerminalInstance,
  normalizeInstance,
  validateTagListWrite,
  validateTagNamesWrite,
  type InstanceNode,
  type TagMount,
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

/** deltas 应用所需依赖：档内模板 + TAG 写值名称校验上下文（注册名集合 + 开放类别声明）+ 进度配置。 */
export interface VarWriteDeps {
  template: VarsTemplate;
  /** 档内注册表条目名集合。 */
  registeredNames: ReadonlySet<string>;
  /** 开放类别声明：键 = 注册表已声明该类别；cid 的值 = 现存角色 CID 集合（channel/location 已声明即放行）。 */
  categories: Partial<Record<TagCategory, ReadonlySet<string>>>;
  /** 档内进度配置（level.current 写入的事件式发点；无配置 = null）。 */
  progression: CompiledProgression | null;
}

/**
 * 从 sys 根解析产物构建写值依赖：registeredNames = 注册表条目名；categories = 注册表
 * 声明的开放类别（cid 类别的实例集 = cidInstances，调用方注入当前角色表键集；缺省 =
 * 空集，即 cid 实例名一律不放行）；progression = 档内进度配置。
 */
export function varWriteDepsOf(sys: ParsedSys, cidInstances?: ReadonlySet<string>): VarWriteDeps {
  const categories: Partial<Record<TagCategory, ReadonlySet<string>>> = {};
  for (const entry of Object.values(sys.tagRegistry)) {
    if (entry.category === undefined) continue;
    categories[entry.category] = entry.category === "cid" ? (cidInstances ?? new Set<string>()) : new Set<string>();
  }
  return {
    template: sys.template,
    registeredNames: new Set(Object.keys(sys.tagRegistry)),
    categories,
    progression: sys.progression,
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
): VarChange[] {
  const changes: VarChange[] = [];
  for (const target of buildRootDerivedPlan(declRoot, scopeRoot())) {
    const instanceRoot = scopeRoot();
    const value = evalDerivedTarget(target, declRoot, instanceRoot);
    if (value === undefined) continue;
    const existing = getByPath(instanceRoot, target.path);
    const shell = isTerminalInstance(existing) ? existing : undefined;
    if (JSON.stringify(shell?.value) === JSON.stringify(value)) continue;
    const next: TerminalInstance = {
      value: value as TerminalInstance["value"],
      tags: shell?.tags ?? [],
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
    );
  }
  const characters = stores.characters;
  if (characters === undefined) throw new Error("角色从动级联需要角色表");
  if (characters.trees()[root.cid] === undefined) throw new Error(`未知角色 CID: ${root.cid}`);
  return cascadeRoot(
    deps.template.character,
    () => characterEvalScope(characters.tree(root.cid), stores.world?.world),
    (path, shell) => characters.writeRaw(root.cid, path, shell),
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
function existingTags(before: unknown): TagMount[] {
  return isTerminalInstance(before) ? before.tags : [];
}

/** 计算写入值（末端 = 外壳整体，容器/数组 = normalize 后的子树）。 */
function computeWriteValue(
  decl: DeclNode,
  before: unknown,
  request: VarWriteRequest,
  atPath: string,
  deps: VarWriteDeps | undefined,
  allowSys: boolean,
): unknown {
  if (decl.kind !== "terminal") {
    if (request.op !== "=") throw new Error(`${request.op} 只能用于 number 末端（${atPath} 为容器/数组）`);
    return normalizeInstance(request.value, decl, atPath, deps, allowSys);
  }
  if (decl.formula !== undefined) {
    throw new Error(`从动末端拒写（${atPath} 由程序按 formula 维护）`);
  }
  const tags = existingTags(before);
  if (request.op === "=") {
    // nullable 末端：null = 无值（不走 valueType 校验）
    if (request.value === null && decl.nullable === true) return { value: null, tags };
    if (decl.valueType === "tag_list") {
      return { value: validateTagListWrite(request.value, deps), tags };
    }
    // attachtags = 对象侧纯名集合（string_list 保留名末端）：名称校验
    if (decl.valueType === "string_list" && splitVarPath(atPath).at(-1) === "attachtags") {
      return { value: validateTagNamesWrite(request.value, deps), tags };
    }
    if (isPlainObject(request.value)) {
      throw new Error(`末端写值必须是原始值而非外壳对象（${atPath}，声明类型 ${decl.valueType}）`);
    }
    const shell = normalizeInstance(request.value, decl, atPath, deps, allowSys) as TerminalInstance;
    return { value: shell.value, tags };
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
  return { value: request.op === "+=" ? current + request.value : current - request.value, tags };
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
    if (headKey !== "time") throw new Error(`作者变量写入需要档内模板：${path}`);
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
// 单条写入（world / characters）
// ---------------------------------------------------------------------------

/** world 域：策略 → 从动 → 值校验 → writeRaw → 整根级联。 */
function writeWorldRequest(
  stores: VarWriteStores,
  abs: AbsPath,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const world = stores.world;
  if (world === undefined) throw new Error(`world 写入需要世界根：${request.path}`);
  const rel = dotPathOf(abs.segments);
  const decl = resolveRequestDecl(abs, deps, request.path);
  const policy = policyFor(decl, worldFieldPolicy(rel));
  assertNotDerived(decl, request.path);
  assertWriteAuthority(policy, channel, request.path);
  const before = getByPath(world.world, rel);
  const written = computeWriteValue(decl, before, request, request.path, deps, false);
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

  const tree = characters.tree(cid);
  const before = getByPath(tree, rel);
  let written: unknown;
  if (rel === "initiative" && request.value === null) {
    // initiative 容器恒存在：整体 null = 两个末端清回 null（不是容器缺失）
    const held = isPlainObject(before) ? before : {};
    const leaf = (key: string): TerminalInstance => ({ value: null, tags: existingTags(held[key]) });
    written = { value: leaf("value"), group: leaf("group") };
  } else {
    written = computeWriteValue(decl, before, request, request.path, deps, true);
  }
  if (explicit !== undefined) {
    const semantic = request.op === "=" ? request.value : isTerminalInstance(written) ? written.value : undefined;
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
  const progression = deps?.progression ?? null;
  if (progression !== null && progression.expVarsPath === rel && progression.curve !== undefined) {
    return applyExpDelta(stores, cid, written, rel, deps!, progression);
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
 * 无配置 = 只写等级。level 容器整体写（回溯按 before 容器还原），tags 池随级联重算。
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
    const abs = parseAbsPath(request.path);
    if (abs.root === "events" || abs.root === "lores") {
      throw new Error(`内容根 "${abs.root}" 的结构由代码固定，不走变量写入口：${request.path}`);
    }
    if (abs.root === "world") {
      touch({ kind: "world" });
      changes.push(...writeWorldRequest(stores, abs, request, channel, deps));
      continue;
    }
    const [cidSeg] = abs.segments;
    if (cidSeg === undefined || cidSeg.kind !== "key") {
      throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
    }
    touch({ kind: "character", cid: cidSeg.key });
    changes.push(...writeCharacterRequest(stores, abs, request, channel, deps));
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
 * 时钟写口（调度专用）：把分钟标量折算为 world.time 整棵容器 `=` 请求，经同一
 * `writeVars` 的 program 通道落账（world.time 策略 + normalize + writeRaw），产出一条
 * `world.time` VarChange；接线后同批追加 world 根级联与声明了 `time.*` 依赖的角色根
 * 级联（时钟未变 = 角色根不重算）。未接线 = 仅框架写（装配前/裸 store 单元测试）。
 */
export function writeWorldClock(
  world: WorldStore,
  to: number,
  binding?: ClockCascadeBinding,
): VarChange[] {
  if (!Number.isFinite(to) || !Number.isInteger(to)) throw new Error(`clock 必须是有限整数分钟: ${to}`);
  const beforeClock = world.clock;
  const time = world.world["time"];
  if (!isPlainObject(time)) throw new Error("world.time 系统分支缺失（时间锚是必备结构）");
  const anchor = minutesToWorldTime(to);
  const next: Record<string, unknown> = { ...time };
  for (const key of ["y", "m", "d", "h", "min"] as const) {
    const shell = time[key] as { tags?: unknown } | undefined;
    next[key] = { value: anchor[key], tags: shell?.tags ?? [] };
  }
  const stores: VarWriteStores = binding === undefined ? { world } : { world, characters: binding.characters };
  const changes = writeVars(stores, [{ path: "world.time", op: "=", value: next }], "program", binding?.deps);
  if (changes.length === 0) throw new Error("world.time 写入未产出变更记录");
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
