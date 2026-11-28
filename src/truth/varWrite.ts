/**
 * 双根 deltas 应用编排（truth 层；纯内存变异）。
 *
 * 路由：`world.…` → world 域；`characters.<cid>.…` → 角色域（cid 必须存在）。绝对路径经
 * parseAbsPath 拆根 + 段序列、resolveAbsPath 对档内模板解析（数组下标 `键[数字]` 在落账
 * 路径归一化为点分数字下标）；`[*]` 通配只用于从动/附加解析，写路径一律拒。拒写：
 * `world.time`（时间只能由调度器经 setClock 专用通道推进）；角色框架字段除
 * `level.current`（数值运算，同批结算事件式发点与降级语义）与 `location`（整体 `=`，
 * name 非空、level 非负）走专用口外，其余（timer/group/initiative/acted/channel/
 * level.upgraded/bonus/cid/isPlayer/appearance/name/…）当前一律拒写；作者变量写
 * `state.vars` 子树（存储适配层 splitCharacterSegments 落点，单树迁移后删除）。从动末端
 * （带 formula）拒写。sys 第五根不开放 GM deltas（程序分支各有专口）。
 *
 * 校验：路径必须在档内模板中可解析到声明（resolveAbsPath，无声明 = 抛错拒绝该条）；
 * 写末端 = 写 value（`=` 全量替换，值按 valueType 校验，外壳 tags 保留；`+=`/`-=` 仅
 * number 末端且当前值与增量均数值）；写容器/数组 = `=` 整体值（经 normalizeInstance
 * 校验）；attachtags（string_list 纯名集合）写值过 validateTagNamesWrite、tag_list
 * 末端写值过 validateTagListWrite（名称校验 = 档内注册名集合 + 开放类别声明，deps
 * 注入；cid 类别实例集 = 调用方注入的现存角色 CID 集合）。
 *
 * 落地：经 store 低层写入口（writeRaw）写入，产出规范路径 VarChange（`characters.<cid>.…`，
 * 无存储层）。每写落一条 delta 后对该根做整根从动级联：按依赖图拓扑序重算全部从动末端
 * （expr 公式 + union 算子，含实例携带 formula 与结构化数组 "*" 段元素枚举；character 根
 * union sys 项由级联现取该角色 cid/location/channel/upgradable/has_bonus 供值），值变则
 * 写回并追加该末端的 VarChange（级联写回是程序内部写，不走 GM 拒写闸）。
 *
 * sys 根严格解析（parseSys）在 sysStore.ts（与容器同文件维护）。
 */
import type { TagCategory } from "../tags/registry.js";
import type { StateDelta } from "../types.js";
import { buildRootDerivedPlan, evalDerivedTarget, type UnionSysValues } from "../vars/derived.js";
import type { CompiledProgression } from "../vars/progression.js";
import { consumeExp, settleLevelChange } from "../vars/progression.js";
import { SYSTEM_CHAR_KEYS } from "../vars/systemChar.js";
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
  characters: CharactersStore;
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
        : stores.characters.writeRaw(root.cid, target.path, next),
    );
  }
  return changes;
}

// ---------------------------------------------------------------------------
// 单条 delta 应用
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 计算写入值（末端 = 外壳整体，容器/数组 = normalize 后的子树）。 */
function computeWriteValue(
  decl: DeclNode,
  before: unknown,
  delta: StateDelta,
  atPath: string,
  deps: VarWriteDeps,
  allowSys: boolean,
): unknown {
  if (decl.kind !== "terminal") {
    if (delta.op !== "=") throw new Error(`${delta.op} 只能用于 number 末端（${atPath} 为容器/数组）`);
    return normalizeInstance(delta.value, decl, atPath, deps, allowSys);
  }
  if (decl.formula !== undefined) {
    throw new Error(`从动末端拒写（${atPath} 由程序按 formula 维护）`);
  }
  const existingTags = isTerminalInstance(before) ? before.tags : [];
  if (delta.op === "=") {
    if (decl.valueType === "tag_list") {
      return { value: validateTagListWrite(delta.value, deps), tags: existingTags };
    }
    // attachtags = 对象侧纯名集合（string_list 保留名末端）：名称校验
    if (decl.valueType === "string_list" && splitVarPath(atPath).at(-1) === "attachtags") {
      return { value: validateTagNamesWrite(delta.value, deps), tags: existingTags };
    }
    if (isPlainObject(delta.value)) {
      throw new Error(`末端写值必须是原始值而非外壳对象（${atPath}，声明类型 ${decl.valueType}）`);
    }
    const shell = normalizeInstance(delta.value, decl, atPath, deps, allowSys) as TerminalInstance;
    return { value: shell.value, tags: existingTags };
  }
  if (decl.valueType !== "number") {
    throw new Error(`${delta.op} 仅支持 number 末端（${atPath} 为 ${decl.valueType}）`);
  }
  const current = isTerminalInstance(before) ? before.value : undefined;
  if (typeof current !== "number" || typeof delta.value !== "number") {
    throw new Error(`${delta.op} 需要当前值与增量均为数值（${atPath}，当前 ${JSON.stringify(current ?? null)}）`);
  }
  return { value: delta.op === "+=" ? current + delta.value : current - delta.value, tags: existingTags };
}

/** world 域：拒写 time 系统分支，其余按 world 模板解析落账；写后整根级联。 */
function applyWorldDelta(stores: VarWriteStores, delta: StateDelta, deps: VarWriteDeps): VarChange[] {
  const abs = parseAbsPath(delta.path);
  const head = abs.segments[0];
  if (head !== undefined && head.kind === "key" && head.key === "time") {
    throw new Error(`GM deltas 不得修改 world.time；时间只能由调度器推进：${delta.path}`);
  }
  const rel = dotPathOf(abs.segments);
  const decl = resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  const before = getByPath(stores.world.world, rel);
  const change = stores.world.writeRaw(rel, computeWriteValue(decl, before, delta, delta.path, deps, false));
  return [change, ...cascadeDerived(stores, { kind: "world" }, deps)];
}

/**
 * 角色域：cid 必须存在；框架字段走专用口（level.current 同批结算事件式发点/降级，
 * location 整体替换，其余拒写），作者变量经存储适配写入 `state.vars` 子树；写后整根级联。
 */
function applyCharacterDelta(stores: VarWriteStores, delta: StateDelta, deps: VarWriteDeps): VarChange[] {
  const abs = parseAbsPath(delta.path);
  const [cidSeg, ...rest] = abs.segments;
  if (cidSeg === undefined || cidSeg.kind !== "key") {
    throw new Error(`角色路径 "${delta.path}" 的 CID 段必须是具体角色键`);
  }
  const cid = cidSeg.key;
  const state = stores.characters.all()[cid];
  if (state === undefined) throw new Error(`deltas 指向未知角色 ${cid}：${delta.path}`);
  const split = splitCharacterSegments(rest);
  // 事实类系统字段：等级（当前值，同批结算事件式发点/降级）与地点（容器整体替换）
  if (split.kind === "field") {
    if (split.rel === "level.current") return applyLevelCurrentDelta(stores, cid, state, delta, deps);
    if (split.rel === "location") {
      const location = applyLocationDelta(stores, cid, delta);
      const pool = stores.characters.refreshTags(cid);
      return [location, ...(pool === undefined ? [] : [pool])];
    }
    throw new Error(
      `系统不变量走程序专用通道（level.current / location 有专用口）；GM deltas 只可写作者变量：${delta.path}`,
    );
  }
  const rel = split.rel;
  const decl = resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  const before = getByPath(state.vars, rel);
  const written = computeWriteValue(decl, before, delta, delta.path, deps, true);
  // 经验末端：等级内相对经验，写入时结算溢出（升级 + 余数结转 + 事件式发点）
  const progression = deps.progression;
  if (progression !== null && progression.expVarsPath === rel && progression.curve !== undefined) {
    return applyExpDelta(stores, cid, state, written, rel, deps, progression);
  }
  const change = stores.characters.writeRaw(cid, rel, written);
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
  const shell = written as TerminalInstance;
  if (typeof shell.value !== "number" || !Number.isFinite(shell.value)) {
    throw new Error(`经验末端必须是有限数值：characters.${cid}.${rel}`);
  }
  const consumed = consumeExp(progression.curve!, state.level.current, shell.value);
  const changes: VarChange[] = [
    stores.characters.writeRaw(cid, rel, { ...shell, value: consumed.exp }),
  ];
  if (consumed.gained > 0) {
    const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, consumed.level);
    changes.push(
      ...stores.characters.setVars(cid, {
        level: settlement.level,
        ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
      }),
    );
  }
  changes.push(...cascadeDerived(stores, { kind: "character", cid }, deps));
  return changes;
}

/**
 * level.current 写入：数值 =/+=/-= 校验后与账本一次落账。
 * 有进度配置时同批结算事件式发点（`credit = floor(new − max(old, upgraded)) × pointsPerLevel`，
 * 仅在等级增加时加进 bonus）与降级语义（`downgrade=regrant` 且降级 → upgraded 下调）；
 * 无配置 = 只写等级。level 容器整体写（回溯按 before 容器还原），tags 池随 setVars 重算。
 */
function applyLevelCurrentDelta(
  stores: VarWriteStores,
  cid: string,
  state: CharacterState,
  delta: StateDelta,
  deps: VarWriteDeps,
): VarChange[] {
  const next = computeLevelCurrent(state.level.current, delta);
  const progression = deps.progression;
  if (progression === null) {
    return stores.characters.setVars(cid, {
      level: { current: next, upgraded: state.level.upgraded },
    });
  }
  const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, next);
  return stores.characters.setVars(cid, {
    level: settlement.level,
    ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
  });
}

/** level.current 数值运算（upgraded 是机制账本，deltas 拒写）。 */
function computeLevelCurrent(current: number, delta: StateDelta): number {
  if (typeof delta.value !== "number" || !Number.isFinite(delta.value)) {
    throw new Error(`level.current 写入需要有限数值：${delta.path}`);
  }
  if (delta.op === "=") return delta.value;
  const next = delta.op === "+=" ? current + delta.value : current - delta.value;
  if (!Number.isFinite(next)) throw new Error(`level.current 写入结果非有限数值：${delta.path}`);
  return next;
}

/** location：只支持整体 `=` 替换，name 非空字符串、level 非负有限数。 */
function applyLocationDelta(stores: VarWriteStores, cid: string, delta: StateDelta): VarChange {
  if (delta.op !== "=") throw new Error(`location 只支持整体 = 替换：${delta.path}`);
  const value = delta.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`location 写入需要 {name, level} 对象：${delta.path}`);
  }
  const record = value as Record<string, unknown>;
  const name = record["name"];
  const level = record["level"];
  if (typeof name !== "string" || name.length === 0) throw new Error(`location.name 必须是非空字符串：${delta.path}`);
  if (typeof level !== "number" || !Number.isFinite(level) || level < 0) {
    throw new Error(`location.level 必须是非负有限数值：${delta.path}`);
  }
  return stores.characters.writeRaw(cid, "location", { name, level });
}

/**
 * 双根 deltas 应用（GM 裁决包/突发包统一写入通道）：路由 → 模板校验 → 落账 → 该根
 * 从动级联，任一 delta 非法即抛错（调用方丢弃整个 draft/步）。返回按序产出的
 * VarChange 列表。
 */
export function applyVarDeltas(
  stores: VarWriteStores,
  deltas: readonly StateDelta[],
  deps: VarWriteDeps,
): VarChange[] {
  const changes: VarChange[] = [];
  for (const delta of deltas) {
    if (delta.path.startsWith("world.")) {
      changes.push(...applyWorldDelta(stores, delta, deps));
    } else if (delta.path.startsWith("characters.")) {
      changes.push(...applyCharacterDelta(stores, delta, deps));
    } else {
      throw new Error(
        `变量路径必须使用双根语法：以 "world." 或 "characters.{cid}." 开头（${delta.path}）`,
      );
    }
  }
  return changes;
}
