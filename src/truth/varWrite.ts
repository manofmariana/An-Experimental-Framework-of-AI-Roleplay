/**
 * 变量单一写入口（truth 层；纯内存变异）：`writeVars(stores, requests, channel, deps)`。
 *
 * 三通道：`generic` = GM deltas / 动作 effects / 加点；`program` = 调度 / 升级账本 /
 * 技能线 / 建角 / 迁移；`admin` = 状态直编。逐条 `parseAbsPath` + `resolveAbsPath`
 * （写路径拒 `[*]` 通配）→ 取策略（框架字段表 / 作者声明）→ 从动拒写 → 修改权
 * （`仅程序` 字段在 generic/admin 拒）→ 值校验（computeWriteValue / normalizeInstance；
 * 框架字段按合并根声明校验并落 typed 字段）→ 落账 → 该根整根从动级联（每写一次，保持
 * 既有触发点）。框架字段的 typed 落点与 schema 校验由 CharactersStore 承担（同一份
 * CharacterStateSchema），作者变量落 `vars` 存储子树。
 *
 * 路径：`world.…` / `characters.<cid>.…`；`events` / `lores` / `sys` 的结构由代码固定，
 * 不走本入口。角色框架字段（含 cid/isPlayer/调度字段/level/location/initiative/
 * relations/long_term_memory 等）按策略表判定，`world.time` 整棵子树 = 仅程序。
 *
 * 拒写：从动末端（带 formula）一律拒；`仅程序` 字段在 generic/admin 拒；路径不存在 /
 * 目录数组寻址不符 / 写路径含通配由解析层拒。`level.current` 的 generic 写保留事件式
 * 发点/降级结算；`location` 保留整体 `=` 与非空/非负校验；作者经验末端的 generic 写
 * 保留逐级溢出结算（系统不变量不走本入口）。
 */
import type { TagCategory } from "../tags/registry.js";
import type { StateDelta } from "../types.js";
import { buildRootDerivedPlan, evalDerivedTarget, type UnionSysValues } from "../vars/derived.js";
import type { CompiledProgression } from "../vars/progression.js";
import { consumeExp, settleLevelChange } from "../vars/progression.js";
import {
  characterFieldPolicy,
  declaredFieldPolicy,
  SYSTEM_CHAR_KEYS,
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
  type DeclNode,
  type VarsTemplate,
} from "../vars/template.js";
import {
  isTerminalInstance,
  normalizeInstance,
  validateTagListWrite,
  validateTagNamesWrite,
  type InstanceNode,
  type TerminalInstance,
} from "../vars/tree.js";
import { getByPath, type VarChange } from "./varChanges.js";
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
  world: WorldStore;
  /** 角色写必须提供；world.time 程序写（setClock）无需角色表。 */
  characters?: CharactersStore | undefined;
}

// ---------------------------------------------------------------------------
// 角色路径的存储适配（单树存储落地前临时；写/反向/差异路径共用）
// ---------------------------------------------------------------------------

/** 角色树内段（`characters.<cid>` 之后）的存储落点：框架字段 / 作者变量子树。 */
export type CharacterSegmentsSplit = { kind: "field"; rel: string } | { kind: "vars"; rel: string };

/**
 * 角色树内段 → 存储落点：首段命中框架字段 = CharacterState 的 typed 字段（原样落），
 * 否则 = 作者变量子树（存储层在 `vars` 键下）。rel = 点分路径（下标 = 数字串）；通配段
 * 与存储层保留名（`vars` / `systemTags` 侧车）一律拒绝（作者变量直接写
 * `characters.<cid>.<路径>`）。
 */
export function splitCharacterSegments(segments: readonly AbsPathSegment[]): CharacterSegmentsSplit {
  const head = segments[0];
  if (head === undefined) throw new Error("角色路径缺少角色树内的字段段");
  if (head.kind === "wildcard") {
    throw new Error("角色路径不接受 [*] 通配（写路径必须指向具体末端）");
  }
  const headKey = head.kind === "key" ? head.key : String(head.index);
  if (headKey === "vars" || headKey === "systemTags") {
    throw new Error(
      `角色路径不得以 "${headKey}" 开头（存储层保留名；作者变量直接写 characters.<cid>.<路径>）`,
    );
  }
  const rel = dotPathOf(segments);
  return SYSTEM_CHAR_KEYS.has(headKey) ? { kind: "field", rel } : { kind: "vars", rel };
}

/** 角色树内点分路径 → 段序列（下标以数字串出现；store 低层入口的路径归一）。 */
export function parseCharacterRest(rest: string): AbsPathSegment[] {
  return rest.split(".").map((token) =>
    /^\d+$/.test(token) ? { kind: "index", index: Number(token) } : { kind: "key", key: token },
  );
}

/** 角色段 → 存储落点路径（作者变量加存储层前缀；框架字段原样）。 */
export function characterStorePath(split: CharacterSegmentsSplit): string {
  return split.kind === "vars" ? `vars.${split.rel}` : split.rel;
}

/**
 * 存储形态的角色完整路径（`characters.<cid>` 之后再带存储层 `vars` 段）→ 规范路径
 * （去存储层）；框架字段、侧车与非 characters 根路径原样返回（直编差异里 typed 字段
 * 与侧车不变）。
 */
export function canonicalCharacterPath(path: string): string {
  let abs: AbsPath;
  try {
    abs = parseAbsPath(path);
  } catch {
    return path;
  }
  if (abs.root !== "characters") return path;
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key") return path;
  const head = rest[0];
  if (head === undefined || head.kind !== "key" || head.key !== "vars") return path;
  const inner = rest.slice(1);
  // 整棵存储子树不可规范化为角色路径：原样返回（反转侧会明确拒绝）
  if (inner.length === 0) return path;
  return `characters.${cidSeg.key}.${dotPathOf(inner)}`;
}

// ---------------------------------------------------------------------------
// 从动级联
// ---------------------------------------------------------------------------

/**
 * 整根从动级联：按该根依赖图拓扑序重算全部从动末端（expr 公式 + union 算子，
 * 含实例携带 formula 与结构化数组 "*" 段元素枚举），值变则写回并追加该末端的
 * VarChange（真相根路径）；值不变/依赖末端无实例（跳过重算）不产生记录。
 * character 根 union sys 项由级联现取该角色 cid/location/channel 与 upgradable/has_bonus
 * 供值（系统字段变化自身不触发本级联——setVars 专用通道重算池）。
 * 从动集合小，不做细粒度失效分析——任一根写落后整根全量重算。
 */
export function cascadeDerived(
  stores: VarWriteStores,
  root: { kind: "world" } | { kind: "character"; cid: string },
  deps: VarWriteDeps,
): VarChange[] {
  const declRoot = root.kind === "world" ? deps.template.world : deps.template.characterVars;
  let instanceRoot: InstanceNode;
  let sysValues: UnionSysValues | undefined;
  if (root.kind === "world") {
    instanceRoot = stores.world.world as InstanceNode;
  } else {
    if (stores.characters === undefined) throw new Error("角色从动级联需要角色表");
    const state = stores.characters.all()[root.cid];
    if (state === undefined) throw new Error(`未知角色 CID: ${root.cid}`);
    instanceRoot = state.vars as InstanceNode;
    sysValues = {
      cid: state.cid,
      locationName: state.location.name,
      channel: state.channel,
      upgradable: state.level.current > state.level.upgraded,
      hasBonus: state.bonus > 0,
    };
  }
  const changes: VarChange[] = [];
  // 逐目标求值并立即写回：下游从动末端读到上游的新值（拓扑序保证）
  for (const target of buildRootDerivedPlan(declRoot, instanceRoot)) {
    const value = evalDerivedTarget(target, declRoot, instanceRoot, sysValues);
    if (value === undefined) continue;
    const existing = getByPath(instanceRoot, target.path);
    const shell = isTerminalInstance(existing) ? existing : undefined;
    if (JSON.stringify(shell?.value) === JSON.stringify(value)) continue;
    const next: TerminalInstance = {
      value: value as TerminalInstance["value"],
      tags: shell?.tags ?? [],
      ...(shell?.formula !== undefined ? { formula: shell.formula } : {}),
    };
    changes.push(
      root.kind === "world"
        ? stores.world.writeRaw(target.path, next)
        : stores.characters!.writeRaw(root.cid, target.path, next),
    );
  }
  return changes;
}

// ---------------------------------------------------------------------------
// 策略 / 值校验 / 落点
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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
  const existingTags = isTerminalInstance(before) ? before.tags : [];
  if (request.op === "=") {
    if (decl.valueType === "tag_list") {
      return { value: validateTagListWrite(request.value, deps), tags: existingTags };
    }
    // attachtags = 对象侧纯名集合（string_list 保留名末端）：名称校验
    if (decl.valueType === "string_list" && splitVarPath(atPath).at(-1) === "attachtags") {
      return { value: validateTagNamesWrite(request.value, deps), tags: existingTags };
    }
    if (isPlainObject(request.value)) {
      throw new Error(`末端写值必须是原始值而非外壳对象（${atPath}，声明类型 ${decl.valueType}）`);
    }
    const shell = normalizeInstance(request.value, decl, atPath, deps, allowSys) as TerminalInstance;
    return { value: shell.value, tags: existingTags };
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
  return { value: request.op === "+=" ? current + request.value : current - request.value, tags: existingTags };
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

/** 末端的实例外壳写入前值（框架 typed 值包一层外壳，保持 +=/-= 读取口径）。 */
function frameworkWriteBefore(state: CharacterState, rel: string, decl: DeclNode): unknown {
  const current = getByPath(state, rel);
  if (decl.kind !== "terminal") return current;
  return { value: current as TerminalInstance["value"], tags: [] } satisfies TerminalInstance;
}

/**
 * normalize 后的实例树 → typed 字段值：末端取 value、容器/数组递归去掉外壳。
 * （框架字段仍落 CharacterState 的 typed 字段；存储单树化在后续阶段统一。）
 */
function toTypedValue(node: unknown, decl: DeclNode): unknown {
  if (decl.kind === "terminal") {
    return isTerminalInstance(node) ? node.value : node;
  }
  if (decl.kind === "array") {
    if (!Array.isArray(node)) return node;
    return node.map((element) => toTypedValue(element, decl.element));
  }
  if (!isPlainObject(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const child = decl.children[key];
    if (child === undefined) throw new Error(`容器声明缺少子键 "${key}"`);
    out[key] = toTypedValue(value, child);
  }
  return out;
}

/** location 形状语义校验（整体与末端写同口径）：name 非空、level 非负有限数。 */
function assertLocationShape(rel: string, typed: unknown, path: string): void {
  if (rel === "location") {
    if (!isPlainObject(typed)) throw new Error(`location 写入需要 {name, level} 对象：${path}`);
    assertLocationShape("location.name", typed["name"], path);
    assertLocationShape("location.level", typed["level"], path);
    return;
  }
  if (rel === "location.name") {
    if (typeof typed !== "string" || typed.length === 0) {
      throw new Error(`location.name 必须是非空字符串：${path}`);
    }
    return;
  }
  if (rel === "location.level") {
    if (typeof typed !== "number" || !Number.isFinite(typed) || typed < 0) {
      throw new Error(`location.level 必须是非负有限数值：${path}`);
    }
  }
}

/** initiative 整棵容器写入：两值同为数或同为 null；null 两值 = typed 存储的 null（未投先攻）。 */
function typedInitiativeWhole(value: unknown, path: string): { value: number; group: number } | null {
  if (!isPlainObject(value)) throw new Error(`initiative 写入需要 {value, group} 对象：${path}`);
  for (const key of Object.keys(value)) {
    if (key !== "value" && key !== "group") {
      throw new Error(`initiative 写入含未声明键 "${key}"（只接受 value/group）：${path}`);
    }
  }
  const rawValue = value["value"];
  const rawGroup = value["group"];
  const leaf = (v: unknown, key: string): number | null => {
    if (v === null) return null;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`initiative.${key} 必须是数值或 null：${path}`);
    }
    return v;
  };
  const v = leaf(rawValue, "value");
  const g = leaf(rawGroup, "group");
  if (v === null && g === null) return null;
  if (v === null || g === null) {
    throw new Error(
      `initiative 的 value/group 只能同为数或同为 null（typed 存储阶段不支持单值 null）：${path}`,
    );
  }
  return { value: v, group: g };
}

// ---------------------------------------------------------------------------
// 路径解析（写路径：无通配；无档内模板时只解析框架 world.time）
// ---------------------------------------------------------------------------

/** 仅框架声明模板（world.time 程序写不需要档内模板/作者声明；setClock 语义用）。 */
const FRAMEWORK_ONLY_TEMPLATE: VarsTemplate = {
  world: { kind: "container", children: SYSTEM_WORLD_CHILDREN },
  character: { kind: "container", children: {} },
  characterVars: { kind: "container", children: {} },
  types: {},
  resolve: () => {
    throw new Error("框架声明模板不提供点分路径解析");
  },
};

function resolveRequestDecl(abs: AbsPath, deps: VarWriteDeps | undefined, path: string): DeclNode {
  if (deps !== undefined) {
    return resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  }
  if (abs.root !== "world") throw new Error(`角色变量写入需要档内模板：${path}`);
  const head = abs.segments[0];
  if (head === undefined || head.kind !== "key" || head.key !== "time") {
    throw new Error(`作者变量写入需要档内模板：${path}`);
  }
  return resolveAbsPath("world", abs.segments, FRAMEWORK_ONLY_TEMPLATE, { allowWildcard: false });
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
  const rel = dotPathOf(abs.segments);
  const decl = resolveRequestDecl(abs, deps, request.path);
  const policy = policyFor(decl, worldFieldPolicy(rel));
  assertNotDerived(decl, request.path);
  assertWriteAuthority(policy, channel, request.path);
  const before = getByPath(stores.world.world, rel);
  const written = computeWriteValue(decl, before, request, request.path, deps, false);
  const change = stores.world.writeRaw(rel, written);
  const cascaded = deps === undefined ? [] : cascadeDerived(stores, { kind: "world" }, deps);
  return [change, ...cascaded];
}

/** 角色域：cid 必须存在；框架字段落 typed 字段（schema 校验），作者变量落 vars 子树。 */
function writeCharacterRequest(
  stores: VarWriteStores,
  abs: AbsPath,
  request: VarWriteRequest,
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const characters = stores.characters;
  if (deps === undefined || characters === undefined) {
    throw new Error(`角色变量写入需要档内模板：${request.path}`);
  }
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key") {
    throw new Error(`角色路径 "${request.path}" 的 CID 段必须是具体角色键`);
  }
  const cid = cidSeg.key;
  const state = characters.all()[cid];
  if (state === undefined) throw new Error(`deltas 指向未知角色 ${cid}：${request.path}`);
  const split = splitCharacterSegments(rest);
  const decl = resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  const rel = split.rel;
  const explicit = split.kind === "field" ? characterFieldPolicy(rel) : undefined;
  const policy = policyFor(decl, explicit);
  assertNotDerived(decl, request.path);
  assertWriteAuthority(policy, channel, request.path);

  // 事实类系统字段：等级（generic 同批结算事件式发点/降级）
  if (split.kind === "field" && rel === "level.current" && channel === "generic") {
    return applyLevelCurrentDelta(stores, cid, state, request, deps);
  }

  if (split.kind === "field") {
    if (rel === "location" && request.op !== "=") {
      throw new Error(`location 只支持整体 = 替换：${request.path}`);
    }
    let written: unknown;
    let targetRel = rel;
    if (rel === "initiative") {
      if (request.op !== "=") throw new Error(`initiative 只支持整体 = 写入：${request.path}`);
      written = typedInitiativeWhole(request.value, request.path);
    } else if (rel === "initiative.value" || rel === "initiative.group") {
      // typed 存储阶段（initiative 容器可 null、两末端为 number）：容器缺失时补零值容器再写
      // 当写末端；单末端 null = 整体清回 null（两末端同 null 的 typed 近似）。
      if (request.op !== "=") throw new Error(`initiative 末端只支持 = 写入：${request.path}`);
      const leaf = rel === "initiative.value" ? "value" : "group";
      if (request.value === null) {
        written = null;
        targetRel = "initiative";
      } else {
        if (typeof request.value !== "number" || !Number.isFinite(request.value)) {
          throw new Error(`initiative.${leaf} 必须是数值或 null：${request.path}`);
        }
        if (state.initiative === null) {
          written = { value: 0, group: 0, [leaf]: request.value };
          targetRel = "initiative";
        } else {
          written = request.value;
        }
      }
    } else if (policy.nullable && request.op === "=" && request.value === null) {
      written = null;
    } else {
      const before = frameworkWriteBefore(state, rel, decl);
      const normalized = computeWriteValue(decl, before, request, request.path, deps, true);
      written = toTypedValue(normalized, decl);
    }
    assertLocationShape(rel, written, request.path);
    const validated = characters.validateFieldValue(cid, targetRel, written);
    const change = characters.writeRaw(cid, targetRel, validated);
    return [change, ...cascadeDerived(stores, { kind: "character", cid }, deps)];
  }

  const before = getByPath(state.vars, rel);
  const written = computeWriteValue(decl, before, request, request.path, deps, true);
  // 经验末端：等级内相对经验，写入时结算溢出（升级 + 余数结转 + 事件式发点）
  const progression = deps.progression;
  if (progression !== null && progression.expVarsPath === rel && progression.curve !== undefined) {
    return applyExpDelta(stores, cid, state, written, rel, deps, progression);
  }
  const change = characters.writeRaw(cid, rel, written);
  return [change, ...cascadeDerived(stores, { kind: "character", cid }, deps)];
}

/**
 * 经验写入：`exp` 为当前等级内经验，溢出部分逐级结转（consumeExp），
 * 升级级数与 exp 余数、事件式发点同批落账；写后整根级联。
 */
function applyExpDelta(
  stores: VarWriteStores,
  cid: string,
  state: CharacterState,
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
  const consumed = consumeExp(progression.curve!, state.level.current, shell.value);
  const changes: VarChange[] = [
    characters.writeRaw(cid, rel, { ...shell, value: consumed.exp }),
  ];
  if (consumed.gained > 0) {
    const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, consumed.level);
    changes.push(
      ...characters.setVars(cid, {
        level: settlement.level,
        ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
      }),
    );
  }
  changes.push(...cascadeDerived(stores, { kind: "character", cid }, deps));
  return changes;
}

/**
 * level.current 写入（generic）：数值 =/+=/-= 校验后与账本一次落账。
 * 有进度配置时同批结算事件式发点（`credit = floor(new − max(old, upgraded)) × pointsPerLevel`，
 * 仅在等级增加时加进 bonus）与降级语义（`downgrade=regrant` 且降级 → upgraded 下调）；
 * 无配置 = 只写等级。level 容器整体写（回溯按 before 容器还原），tags 池随 setVars 重算。
 */
function applyLevelCurrentDelta(
  stores: VarWriteStores,
  cid: string,
  state: CharacterState,
  request: VarWriteRequest,
  deps: VarWriteDeps,
): VarChange[] {
  const characters = stores.characters!;
  const next = computeLevelCurrent(state.level.current, request);
  const progression = deps.progression;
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

function writeRequests(
  stores: VarWriteStores,
  requests: readonly VarWriteRequest[],
  channel: WriteChannel,
  deps: VarWriteDeps | undefined,
): VarChange[] {
  const changes: VarChange[] = [];
  for (const request of requests) {
    const abs = parseAbsPath(request.path);
    if (abs.root === "events" || abs.root === "lores") {
      throw new Error(`内容根 "${abs.root}" 的结构由代码固定，不走变量写入口：${request.path}`);
    }
    changes.push(
      ...(abs.root === "world"
        ? writeWorldRequest(stores, abs, request, channel, deps)
        : writeCharacterRequest(stores, abs, request, channel, deps)),
    );
  }
  return changes;
}

/**
 * 变量单一写入口：逐条解析 → 策略（存在性/修改权/从动）→ 值校验 → typed/vars 落账 →
 * 该根整根从动级联。任一请求非法即抛错（调用方丢弃整个 draft/步）；返回按序产出的
 * VarChange 列表。deps 省略 = 仅框架 world.time 程序写（时钟写口无需档内模板/作者声明）。
 */
export function writeVars(
  stores: VarWriteStores,
  requests: readonly VarWriteRequest[],
  channel: WriteChannel,
  deps?: VarWriteDeps,
): VarChange[] {
  return writeRequests(stores, requests, channel, deps);
}

/**
 * 时钟写口（调度专用）：把分钟标量折算为 world.time 整棵容器 `=` 请求，经同一
 * `writeVars` 的 program 通道落账（world.time 策略 + normalize + writeRaw），产出一条
 * `world.time` VarChange。本路径不持有档内模板（time 声明为代码常量），不做级联
 * （时钟级联触发归后续阶段统一）。
 */
export function writeWorldClock(world: WorldStore, to: number): VarChange {
  if (!Number.isFinite(to) || !Number.isInteger(to)) throw new Error(`clock 必须是有限整数分钟: ${to}`);
  const time = world.world["time"];
  if (!isPlainObject(time)) throw new Error("world.time 系统分支缺失（时间锚是必备结构）");
  const anchor = minutesToWorldTime(to);
  const next: Record<string, unknown> = { ...time };
  for (const key of ["y", "m", "d", "h", "min"] as const) {
    const shell = time[key] as { tags?: unknown } | undefined;
    next[key] = { value: anchor[key], tags: shell?.tags ?? [] };
  }
  const changes = writeVars({ world }, [{ path: "world.time", op: "=", value: next }], "program");
  const change = changes[0];
  if (change === undefined) throw new Error("world.time 写入未产出变更记录");
  return change;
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
