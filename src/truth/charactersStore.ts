/**
 * 角色内容根（纯变量树容器；纯内存，无 IO）。
 *
 * characters.json = {characters: {cid: tree}}——一个角色 = 一棵实例树（框架字段与作者
 * 变量同树，末端 = {value, tags, formula?} 外壳）；不再有 typed 顶层 + vars 子树的
 * 分层，也没有 systemTags 侧车（系统末端的 tags 就是外壳 tags）。
 *
 * 存储读面 = 树本身（tree/trees/cids；wire 只下发树）。get(cid) / all() 是 application
 * 层消费的 typed 只读门面（按树引用 memo 的冻结物化视图：typed 访问器 + 系统末端 tags
 * 视图 `systemTags` + 作者变量视图 `vars`），不进 wire。写侧单一入口 =
 * varWrite.writeVars（本类是纯容器：writeRaw/revertChange/restoreSnapshot 直接按树路径
 * 操作，setVars/updateRelations/appendLongTerm 是 writeVars(program) 的 typed 包装）。
 *
 * toCharacterTree = typed 状态 → 单树：框架字段成外壳、systemTags 键按 splitVarPath
 * 落到对应末端 tags、initiative null → 两 null 末端、默认值补齐、作者 vars 并入根
 * （tools 数组按元素展开为三末端外壳）。用途限定为装配（buildManifestTree）与测试
 * builders；运行期直编/写入入参已是树，不经过本函数。
 *
 * 每次变异只改内存；落盘由 GenerationRepository 在步边界整代提交（唯一写盘出口）。
 */
import { z } from "zod";
import type { CharacterManifest } from "../agents/character.js";
import { PLAYER_CID, type RelationUpdate } from "../types.js";
import { evalTagsPool } from "../vars/derived.js";
import {
  characterEvalScope,
  SYSTEM_CHAR_CHILDREN,
  type ChannelRole,
} from "../vars/systemChar.js";
import {
  dotPathOf,
  parseAbsPath,
  splitVarPath,
  type AbsPath,
  type ContainerDecl,
  type DeclNode,
} from "../vars/template.js";
import {
  isTerminalInstance,
  normalizeInstance,
  validateRequiredNodes,
  type InstanceNode,
  type TagMount,
  type TerminalInstance,
} from "../vars/tree.js";
import { normalizeCid, type RelationEntry } from "./identity.js";
import { deleteByPath, getByPath, makeVarChange, setByPath, type VarChange } from "./varChanges.js";
import { cascadeRoot, writeVars, type VarWriteDeps, type VarWriteRequest } from "./varWrite.js";
import type { WorldStore } from "./worldStore.js";

// ---------------------------------------------------------------------------
// 单树存储类型
// ---------------------------------------------------------------------------

/** 角色实例树（根容器；框架字段与作者变量同树）。 */
export type CharacterTree = Record<string, InstanceNode>;

/** characters.json 单元素 codec（树形状的结构由 normalizeInstance 在装配/直编/续档收口）。 */
export const CharacterTreeSchema = z.record(z.string(), z.unknown());

/** characters.json 文件 codec（schema_version 单点化后本文件不再盖章）。 */
export const CharactersFileSchema = z.object({
  characters: z.record(z.string(), CharacterTreeSchema),
});
export type CharactersFile = z.infer<typeof CharactersFileSchema>;

/** 先攻容器（两个末端值独立可 null；null = 未投/未分配，不是末端缺失）。 */
export interface CharacterInitiative {
  value: number | null;
  group: number | null;
}

/** 联系方式工具（tools 数组元素）：name 唯一，methods = A/V 子集，list = 可达 CID。 */
export interface CharacterTool {
  name: string;
  methods: string[];
  list: string[];
}

/**
 * 角色 typed 视图（读侧门面；application 层的调度/进度/动作消费方使用，不进 wire）。
 * vars = 作者变量子树视图；systemTags = 系统末端 tags 视图（数组层路径 `键[下标]`）。
 */
export interface CharacterState {
  cid: string;
  name: string;
  gender: string;
  age: string;
  personality: string;
  reaction: number;
  location: { name: string; level: number };
  timer: number | null;
  group: number;
  initiative: CharacterInitiative | null;
  channel: number | null;
  channel_role: ChannelRole | null;
  channel_methods: string[];
  acted: boolean;
  action_used: boolean;
  level: { current: number; upgraded: number };
  bonus: number;
  omniscience: number;
  isPlayer: boolean;
  relations: RelationEntry[];
  appearance: boolean;
  long_term_memory: string[];
  tools: CharacterTool[];
  systemTags: Record<string, TagMount[]>;
  vars: Record<string, unknown>;
}

/** 程序字段写补丁（setVars 的 typed 面；tools 不开放本通道，随 admin 直编整树写）。 */
const CHARACTER_VAR_KEYS = [
  "timer",
  "group",
  "initiative",
  "channel",
  "channel_role",
  "channel_methods",
  "acted",
  "action_used",
  "level",
  "bonus",
  "location",
  "appearance",
] as const;
export type CharacterVarPatch = Partial<Pick<CharacterState, (typeof CHARACTER_VAR_KEYS)[number]>>;

// ---------------------------------------------------------------------------
// typed 状态 → 单树
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function recordOf(v: unknown): Record<string, unknown> {
  return isPlainObject(v) ? v : {};
}

function listOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function shell(value: unknown): TerminalInstance {
  return { value: value as TerminalInstance["value"], tags: [] };
}

/**
 * 系统末端 tags 视图落位：路径语法 = `键[下标]`（`relations[0].name` 等），逐段下行到
 * 末端外壳后整体替换 tags。路径必须在系统分支内且在实例树上存在（旧侧车口径）。
 */
function applySystemTags(tree: CharacterTree, raw: unknown, at: string): void {
  if (raw === undefined || raw === null) return;
  if (!isPlainObject(raw)) throw new Error(`角色 systemTags 必须是对象（${at}）`);
  for (const [path, tags] of Object.entries(raw)) {
    const segments = (() => {
      try {
        return splitVarPath(path);
      } catch {
        throw new Error(`systemTags 路径 "${path}" 在系统分支中不可解析（${at}）`);
      }
    })();
    const head = segments[0];
    if (head === undefined || !Object.hasOwn(SYSTEM_CHAR_CHILDREN, head)) {
      throw new Error(`systemTags 路径 "${path}" 不在框架字段内（${at}）`);
    }
    let node: unknown = tree;
    for (const segment of segments) {
      if (Array.isArray(node)) {
        if (!/^\d+$/.test(segment)) {
          throw new Error(`systemTags 路径 "${path}" 在角色实例中不存在（${at}）`);
        }
        node = node[Number(segment)];
      } else if (isPlainObject(node)) {
        node = node[segment];
      } else {
        throw new Error(`systemTags 路径 "${path}" 在角色实例中不存在（${at}）`);
      }
      if (node === undefined) {
        throw new Error(`systemTags 路径 "${path}" 在角色实例中不存在（${at}）`);
      }
    }
    if (!isTerminalInstance(node)) {
      throw new Error(`systemTags 路径 "${path}" 必须解析到末端（${at}）`);
    }
    if (!Array.isArray(tags)) {
      throw new Error(`systemTags 路径 "${path}" 的挂载表必须是数组（${at}）`);
    }
    node.tags = tags as TagMount[];
  }
}

/**
 * typed 状态 → 单树。
 * 只做结构转换（框架字段成外壳、systemTags 落位、initiative null → 两 null 末端、
 * 缺省值补齐、作者 vars 原样并入根）。
 * 用途限定：装配（manifest → tree，见 buildManifestTree）与测试 builders；运行期直编/
 * 写入入参已是树，不经过本函数。类型/存在性/框架语义由调用方随后用档内模板
 * normalizeInstance + validateRequiredNodes + validateFrameworkTree 收口。
 */
export function toCharacterTree(
  state: Readonly<Record<string, unknown>> | CharacterState,
  at = "",
): CharacterTree {
  const source = state as Record<string, unknown>;
  const relationEntries = listOf(source["relations"]).map((entry): Record<string, InstanceNode> => {
    const rel = recordOf(entry);
    const out: Record<string, InstanceNode> = { cid: shell(rel["cid"]) };
    if (rel["name"] !== undefined) out["name"] = shell(rel["name"]);
    if (rel["impression"] !== undefined) out["impression"] = shell(rel["impression"]);
    return out;
  });
  const toolEntries = listOf(source["tools"]).map((entry): Record<string, InstanceNode> => {
    const tool = recordOf(entry);
    return {
      name: shell(tool["name"]),
      methods: shell([...listOf(tool["methods"])]),
      list: shell([...listOf(tool["list"])]),
    };
  });
  const level = recordOf(source["level"]);
  const location = recordOf(source["location"]);
  const initiativeRaw = source["initiative"];
  const initiative =
    initiativeRaw === undefined || initiativeRaw === null
      ? { value: shell(null), group: shell(null) }
      : { value: shell(recordOf(initiativeRaw)["value"]), group: shell(recordOf(initiativeRaw)["group"]) };
  const tree: CharacterTree = {
    cid: shell(source["cid"]),
    name: shell(source["name"]),
    gender: shell(source["gender"]),
    age: shell(source["age"]),
    personality: shell(source["personality"]),
    reaction: shell(source["reaction"]),
    level: { current: shell(level["current"]), upgraded: shell(level["upgraded"]) },
    bonus: shell(source["bonus"] ?? 0),
    omniscience: shell(source["omniscience"] ?? 0),
    location: { name: shell(location["name"]), level: shell(location["level"]) },
    initiative,
    relations: relationEntries,
    long_term_memory: shell([...listOf(source["long_term_memory"])]),
    tools: toolEntries,
    acted: shell(source["acted"]),
    action_used: shell(source["action_used"] ?? false),
    group: shell(source["group"]),
    channel: shell(source["channel"] ?? null),
    channel_role: shell(source["channel_role"] ?? null),
    channel_methods: shell([...listOf(source["channel_methods"])]),
    timer: shell(source["timer"] === undefined ? null : source["timer"]),
    isPlayer: shell(source["isPlayer"]),
    appearance: shell(source["appearance"] ?? false),
  };
  const vars = recordOf(source["vars"]);
  for (const [key, value] of Object.entries(vars)) {
    if (Object.hasOwn(SYSTEM_CHAR_CHILDREN, key)) {
      throw new Error(`角色 vars 不得含系统字段 "${key}"（系统字段走 typed 顶层；${at}）`);
    }
    tree[key] = value as InstanceNode;
  }
  applySystemTags(tree, source["systemTags"], at);
  return tree;
}

// ---------------------------------------------------------------------------
// 单树 → typed 视图（读侧门面）
// ---------------------------------------------------------------------------

function shellValue(node: unknown): unknown {
  return isTerminalInstance(node) ? node.value : undefined;
}

function stringOf(tree: Record<string, unknown>, key: string): string {
  return shellValue(tree[key]) as string;
}

function numberOf(tree: Record<string, unknown>, key: string): number {
  return shellValue(tree[key]) as number;
}

function boolOf(tree: Record<string, unknown>, key: string): boolean {
  return shellValue(tree[key]) as boolean;
}

/** 系统末端 tags 视图重建（数组层路径 = `键[下标]`；只收非空挂载表）。 */
function collectSystemTags(node: unknown, decl: DeclNode, path: string, out: Record<string, TagMount[]>): void {
  // 外壳判定需带 tags 数组：initiative 等容器的子键名就是 value，不能只凭 value 键判定
  if (isTerminalInstance(node) && Array.isArray(node.tags)) {
    if (node.tags.length > 0) out[path] = node.tags.map((mount) => ({ ...mount }));
    return;
  }
  if (decl.kind === "array") {
    if (!Array.isArray(node)) return;
    node.forEach((element, index) => collectSystemTags(element, decl.element, `${path}[${index}]`, out));
    return;
  }
  if (decl.kind !== "container" || !isPlainObject(node)) return;
  for (const [key, child] of Object.entries(decl.children)) {
    const value = node[key];
    if (value === undefined) continue;
    collectSystemTags(value, child, path === "" ? key : `${path}.${key}`, out);
  }
}

function systemTagsOf(tree: Record<string, unknown>): Record<string, TagMount[]> {
  const out: Record<string, TagMount[]> = {};
  for (const [key, decl] of Object.entries(SYSTEM_CHAR_CHILDREN)) {
    const value = tree[key];
    if (value === undefined) continue;
    collectSystemTags(value, decl, key, out);
  }
  for (const path of Object.keys(out)) Object.freeze(out[path]!);
  return Object.freeze(out) as Record<string, TagMount[]>;
}

/** 末端外壳 → 字符串数组（非外壳/非数组 = []）。 */
function stringListOf(node: unknown): string[] {
  const value = shellValue(node);
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/**
 * 单树 → typed 只读视图（浅冻结：视图自身与由它构造的 typed 小对象；树节点不深冻，
 * 冻结策略仍由数据层统一负责）。按树引用 memo，写后树引用变化即重建。
 */
function materialize(cid: string, tree: CharacterTree): CharacterState {
  const source = tree as unknown as Record<string, unknown>;
  const level = recordOf(source["level"]);
  const location = recordOf(source["location"]);
  const initiativeNode = recordOf(source["initiative"]);
  const value = shellValue(initiativeNode["value"]);
  const group = shellValue(initiativeNode["group"]);
  const initiative: CharacterInitiative | null =
    (value ?? null) === null && (group ?? null) === null
      ? null
      : Object.freeze({ value: (value ?? null) as number | null, group: (group ?? null) as number | null });
  const relations = listOf(source["relations"]).map((entry) => {
    const rel = recordOf(entry);
    const out: RelationEntry = { cid: shellValue(rel["cid"]) as string };
    const name = shellValue(rel["name"]);
    if (name !== undefined) out.name = name as string;
    const impression = shellValue(rel["impression"]);
    if (impression !== undefined) out.impression = impression as string;
    return Object.freeze(out);
  });
  const tools = listOf(source["tools"]).map((entry) => {
    const tool = recordOf(entry);
    return Object.freeze({
      name: (shellValue(tool["name"]) ?? "") as string,
      methods: Object.freeze(stringListOf(tool["methods"])) as string[],
      list: Object.freeze(stringListOf(tool["list"])) as string[],
    });
  });
  const vars: Record<string, unknown> = {};
  for (const [key, node] of Object.entries(source)) {
    if (Object.hasOwn(SYSTEM_CHAR_CHILDREN, key)) continue;
    vars[key] = node;
  }
  const view: CharacterState = {
    cid,
    name: stringOf(source, "name"),
    gender: stringOf(source, "gender"),
    age: stringOf(source, "age"),
    personality: stringOf(source, "personality"),
    reaction: numberOf(source, "reaction"),
    location: Object.freeze({
      name: shellValue(location["name"]) as string,
      level: shellValue(location["level"]) as number,
    }),
    timer: (shellValue(source["timer"]) ?? null) as number | null,
    group: numberOf(source, "group"),
    initiative,
    channel: (shellValue(source["channel"]) ?? null) as number | null,
    channel_role: (shellValue(source["channel_role"]) ?? null) as ChannelRole | null,
    channel_methods: Object.freeze(stringListOf(source["channel_methods"])) as string[],
    acted: boolOf(source, "acted"),
    action_used: boolOf(source, "action_used"),
    level: Object.freeze({
      current: shellValue(level["current"]) as number,
      upgraded: shellValue(level["upgraded"]) as number,
    }),
    bonus: numberOf(source, "bonus"),
    omniscience: numberOf(source, "omniscience"),
    isPlayer: boolOf(source, "isPlayer"),
    relations: Object.freeze(relations) as RelationEntry[],
    appearance: boolOf(source, "appearance"),
    long_term_memory: Object.freeze([...(shellValue(source["long_term_memory"]) as string[])]) as string[],
    tools: Object.freeze(tools) as CharacterTool[],
    systemTags: systemTagsOf(source),
    vars: Object.freeze(vars) as Record<string, unknown>,
  };
  return Object.freeze(view);
}

// ---------------------------------------------------------------------------
// 容器
// ---------------------------------------------------------------------------

export class CharactersStore {
  private data: Record<string, CharacterTree>;
  /** 从动级联接线（world 时间源 + 档内模板依赖）；未接线 = 按 characterDecl 降级（裸 store 单测）。 */
  private cascade?: { world: WorldStore; deps: VarWriteDeps };
  /** 视图 memo：按树引用（写后树引用变化即失效）。 */
  private readonly viewCache = new Map<string, { tree: CharacterTree; view: CharacterState }>();
  private allCache: { data: Record<string, CharacterTree>; views: Readonly<Record<string, CharacterState>> } | null =
    null;

  /**
   * @param characters cid → 单树（装配/续档已 normalize 的树；构造时深拷贝）
   * @param characterDecl 必须有节点存在性校验与历史裸值回放的声明根（生产 = 合并后的
   *   character 根；裸 store 单测可只给作者声明）
   */
  constructor(characters: Record<string, CharacterTree>, readonly characterDecl?: ContainerDecl | undefined) {
    this.data = JSON.parse(JSON.stringify(characters)) as Record<string, CharacterTree>;
    this.assertRequiredPresence();
  }

  /**
   * 级联接线：setVars（及关系/记忆/建角写入）后按合并 character 根整根级联，
   * 求值作用域 = 整棵树 + 只读 time 分支（来自 world.time）。
   */
  bindCascade(world: WorldStore, deps: VarWriteDeps): void {
    this.cascade = { world, deps };
  }

  /** clone 后重绑：档内模板依赖随接线复制，时间源换到 draft 的 world 实例。 */
  rebindCascade(world: WorldStore): void {
    if (this.cascade !== undefined) this.cascade = { world, deps: this.cascade.deps };
  }

  /**
   * 该角色根整根从动级联：接线后按合并 character 根 + 整树作用域（含只读 time）求值，
   * 写回经低层 writeRaw（不再次触发级联）；未接线退回作者声明根（裸 store 单测，
   * 不注入 time → time 绑定取不到值即跳过）。从动集合小，不做细粒度失效分析。
   */
  private cascadeCharacter(cid: string): VarChange[] {
    const declRoot = this.cascade?.deps.template.character ?? this.characterDecl;
    if (declRoot === undefined) return [];
    return cascadeRoot(
      declRoot,
      () => characterEvalScope(this.tree(cid), this.cascade?.world.world),
      (path, terminal) => this.writeRaw(cid, path, terminal),
    );
  }

  /** 纯工厂：manifests → 初始角色表（建档校验：CID 不重复、C0 与 isPlayer 双向一致）。 */
  static fromManifests(
    manifests: CharacterManifest[],
    startMinutes: number,
    characterDecl: ContainerDecl,
    formulaRoot?: ContainerDecl,
  ): CharactersStore {
    const characters: Record<string, CharacterTree> = {};
    for (const manifest of manifests) {
      if (characters[manifest.id] !== undefined) throw new Error(`重复角色 CID: ${manifest.id}`);
      if (manifest.id === PLAYER_CID && !manifest.isPlayer) throw new Error(`${PLAYER_CID} 必须标记为玩家`);
      if (manifest.id !== PLAYER_CID && manifest.isPlayer) throw new Error(`只有 ${PLAYER_CID} 可以标记为玩家: ${manifest.id}`);
      characters[manifest.id] = buildManifestTree(manifest, startMinutes, characterDecl, formulaRoot);
    }
    return new CharactersStore(characters, formulaRoot ?? characterDecl);
  }

  /** 整代提交的写盘数据源（characters.json 信封）。 */
  saveData(): { characters: Record<string, CharacterTree> } {
    return { characters: this.data };
  }

  /** typed 只读视图（按树引用 memo；application 层调度/进度/动作消费方的读面）。 */
  get(cid: string): CharacterState {
    const tree = this.data[cid];
    if (tree === undefined) throw new Error(`未知角色 CID: ${cid}`);
    const cached = this.viewCache.get(cid);
    if (cached !== undefined && cached.tree === tree) return cached.view;
    const view = materialize(cid, tree);
    this.viewCache.set(cid, { tree, view });
    return view;
  }

  /** 全体 typed 只读视图（整表 memo：树表引用不变时返回同一冻结对象）。 */
  all(): Readonly<Record<string, CharacterState>> {
    if (this.allCache === null || this.allCache.data !== this.data) {
      const views: Record<string, CharacterState> = {};
      for (const cid of Object.keys(this.data)) views[cid] = this.get(cid);
      this.allCache = { data: this.data, views: Object.freeze(views) };
    }
    return this.allCache.views;
  }

  /** 单角色实例树（只读引用；写入经 writeRaw / writeVars）。 */
  tree(cid: string): CharacterTree {
    const tree = this.data[cid];
    if (tree === undefined) throw new Error(`未知角色 CID: ${cid}`);
    return tree;
  }

  /** 全部角色实例树（cid → tree；只读引用）。 */
  trees(): Readonly<Record<string, CharacterTree>> {
    return this.data;
  }

  /** 角色表键集（目录遍历入口）。 */
  cids(): string[] {
    return Object.keys(this.data);
  }

  /** 必须有节点存在性（声明根；树级 normalize 在装配/续档/直编各入口完成）。 */
  private assertRequiredPresence(): void {
    if (this.characterDecl === undefined) return;
    for (const [cid, tree] of Object.entries(this.data)) {
      validateRequiredNodes(`characters.${cid}`, this.characterDecl, tree);
    }
  }

  renderLongTerm(cid: string): string {
    return this.get(cid).long_term_memory.join("\n");
  }

  /** 角色有效 TAG 名集（tags 池末端 value = string[] 纯名集合；池缺失/形状异常返回 []）。 */
  tagNames(cid: string): string[] {
    const pool: unknown = this.tree(cid)["tags"];
    if (!isTerminalInstance(pool) || !Array.isArray(pool.value)) return [];
    return pool.value.filter((item): item is string => typeof item === "string");
  }

  /**
   * 低层写入口（varWrite / 从动级联写回专用：调用方负责校验与级联触发）。rest =
   * `characters.<cid>` 之后的树内点分路径（数组下标 = 数字串）；值 = 该路径的整体新值；
   * 产出规范路径 VarChange。本入口不触发级联（级联自身写回经此，避免递归）。
   */
  writeRaw(cid: string, rest: string, value: unknown): VarChange {
    if (rest === "") throw new Error(`角色路径缺少角色树内的字段段: ${cid}`);
    const tree = this.tree(cid);
    const copy = JSON.parse(JSON.stringify(tree)) as Record<string, unknown>;
    const before = getByPath(copy, rest);
    setByPath(copy, rest, value);
    this.data = { ...this.data, [cid]: copy as CharacterTree };
    return makeVarChange(`characters.${cid}.${rest}`, before, value);
  }

  /**
   * 关系数组程序写（自由字段）：按元素路径逐条落账（`characters.<cid>.relations.<n>`），
   * 写后整根级联（relations 可为从动公式/附加 TAG 的依赖）。
   */
  updateRelations(cid: string, updates: RelationUpdate[]): VarChange[] {
    if (updates.length === 0) return [];
    const current = this.get(cid).relations;
    const next = current.map((entry) => ({ ...entry }));
    const requests: VarWriteRequest[] = [];
    for (const update of updates) {
      const target = normalizeCid(update.target);
      const index = next.findIndex((entry) => entry.cid === target);
      const entry: RelationEntry = { ...(next[index] ?? { cid: target }) };
      if (update.name !== undefined) entry.name = update.name;
      if (update.impression !== undefined) entry.impression = update.impression;
      const at = index >= 0 ? index : next.length;
      if (index >= 0) next[index] = entry;
      else next.push(entry);
      requests.push({ path: `characters.${cid}.relations.${at}`, op: "=", value: entry });
    }
    return this.programWrite(requests);
  }

  /** 长期记忆程序写（自由字段）：整末端落账后整根级联（记忆末端可为从动公式的依赖）。 */
  appendLongTerm(cid: string, text: string): VarChange[] {
    const before = [...this.get(cid).long_term_memory];
    return this.programWrite([
      { path: `characters.${cid}.long_term_memory`, op: "=", value: [...before, text] },
    ]);
  }

  /**
   * 程序字段写通道（program）：timer/group/initiative/channel/channel_role/
   * channel_methods/acted/action_used/level/bonus/location/appearance。逐键转成
   * writeVars(program) 的 typed 包装——策略、从动、修改权、存在性与值校验都在单一入口，
   * store 不做第二套写入实现。tools 不走本通道（作者内容，随直编整树写）。
   * 未接线级联（裸 store 单测）时按 author 声明根补一次整根级联。
   */
  setVars(cid: string, patch: CharacterVarPatch): VarChange[] {
    const requests: VarWriteRequest[] = [];
    for (const key of CHARACTER_VAR_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      requests.push({ path: `characters.${cid}.${key}`, op: "=", value });
    }
    if (requests.length === 0) return [];
    return this.programWrite(requests);
  }

  /** typed 程序写包装：单一写入口 + （未接线时）本 store 的整根级联。 */
  private programWrite(requests: readonly VarWriteRequest[]): VarChange[] {
    const cid = characterCidOf(requests[0]!.path);
    const stores = this.cascade === undefined ? { characters: this } : { world: this.cascade.world, characters: this };
    const changes = writeVars(stores, requests, "program", this.cascade?.deps);
    if (this.cascade === undefined) changes.push(...this.cascadeCharacter(cid));
    return changes;
  }

  ensurePlayer(
    manifest: CharacterManifest,
    startMinutes: number,
    characterDecl: ContainerDecl,
    formulaRoot?: ContainerDecl,
  ): void {
    const existing = this.data[PLAYER_CID];
    if (existing !== undefined) {
      if (!this.get(PLAYER_CID).isPlayer) this.writeRaw(PLAYER_CID, "isPlayer", shell(true));
      return;
    }
    const player = buildManifestTree(
      { ...manifest, id: PLAYER_CID, isPlayer: true },
      startMinutes,
      characterDecl,
      formulaRoot,
    );
    validateRequiredNodes(`characters.${PLAYER_CID}`, formulaRoot ?? characterDecl, player);
    this.data = { ...this.data, [PLAYER_CID]: player };
    // 建角 = 程序写：初始从动末端按整根级联物化（tags 池已在 buildManifestTree 物化）
    this.cascadeCharacter(PLAYER_CID);
  }

  /**
   * 历史裸值安全回放：声明树可解析的路径先按单树 normalize 幂等（旧档 before/after
   * 是 typed 裸值——number/对象/数组——normalize 会展开为外壳并保留结构）；不可解析的
   * 路径（裸 store 只持作者声明、系统字段路径）原样回放。已是外壳的值幂等不变。
   */
  private replayBefore(cid: string, rel: string, value: unknown): unknown {
    const decl = this.characterDecl;
    if (decl === undefined || value === null || value === undefined) return value;
    let target: DeclNode;
    try {
      target = resolveRel(decl, rel);
    } catch {
      return value;
    }
    if (target.kind === "terminal" && isTerminalInstance(value)) return value;
    return normalizeInstance(value, target, `characters.${cid}.${rel}`, undefined, true, decl);
  }

  /**
   * 回溯一条角色域变更（规范路径 `characters.<cid>.<rest>`，树内相对路径）。
   * before_exists=false = 删除该路径（prune 空父层，根级键保留）。
   */
  revertChange(change: VarChange): void {
    let abs: AbsPath;
    try {
      abs = parseAbsPath(change.path);
    } catch {
      throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    }
    if (abs.root !== "characters") throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    const [cidSeg, ...rest] = abs.segments;
    if (cidSeg === undefined || cidSeg.kind !== "key" || rest.length === 0) {
      throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    }
    const cid = cidSeg.key;
    const tree = this.data[cid];
    if (!tree) throw new Error(`charactersStore 反向时找不到角色: ${cid}`);
    const rel = dotPathOf(rest);
    const copy = JSON.parse(JSON.stringify(tree)) as Record<string, unknown>;
    if (change.before_exists === false) deleteByPath(copy, rel, 1);
    else setByPath(copy, rel, this.replayBefore(cid, rel, change.before));
    this.data = { ...this.data, [cid]: copy as CharacterTree };
  }

  /**
   * 数据整体替换（错误再同步/直编用：先按树 codec 校验 + 必须有存在性，对象身份保持）。
   * 本入口是数据装载而非变量写：直编调用方在替换后显式跑整根级联。
   */
  restoreSnapshot(characters: Record<string, CharacterTree>): void {
    const parsed = z
      .record(z.string(), CharacterTreeSchema)
      .parse(JSON.parse(JSON.stringify(characters))) as Record<string, CharacterTree>;
    if (this.characterDecl !== undefined) {
      for (const [cid, tree] of Object.entries(parsed)) {
        validateRequiredNodes(`characters.${cid}`, this.characterDecl, tree);
      }
    }
    this.data = parsed;
  }
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/** 树内相对路径 → 声明节点（数字段按数组下标穿越，其余段按映射键/容器子键穿越）。 */
function resolveRel(decl: DeclNode, rel: string): DeclNode {
  let node = decl;
  for (const segment of splitVarPath(rel)) {
    if (node.kind === "terminal") throw new Error(`路径 "${rel}" 穿越末端`);
    if (node.kind === "container") {
      const child = node.children[segment];
      if (child === undefined) throw new Error(`路径 "${rel}" 不可解析`);
      node = child;
      continue;
    }
    if (node.kind === "map") {
      if (/^\d+$/.test(segment) || segment === "*") throw new Error(`路径 "${rel}" 的映射层需要键名`);
      node = node.element;
      continue;
    }
    if (!/^\d+$/.test(segment)) throw new Error(`路径 "${rel}" 的数组层需要下标`);
    node = node.element;
  }
  return node;
}

/** manifest → 单树（作者 vars 按作者声明 normalize；tags 池末端物化初值）。 */
function buildManifestTree(
  manifest: CharacterManifest,
  startMinutes: number,
  characterDecl: ContainerDecl,
  formulaRoot?: ContainerDecl,
): CharacterTree {
  const at = `characters.${manifest.id}`;
  const vars = normalizeInstance(
    manifest.vars,
    characterDecl,
    at,
    undefined,
    true,
    formulaRoot,
  ) as Record<string, unknown>;
  const tree = toCharacterTree(
    {
      cid: manifest.id,
      name: manifest.name,
      gender: manifest.gender,
      age: manifest.age,
      personality: manifest.personality,
      reaction: manifest.reaction,
      location: manifest.location,
      timer: manifest.timer === null ? null : startMinutes + manifest.timer,
      group: manifest.group,
      initiative: manifest.initiative,
      channel: manifest.channel,
      acted: manifest.acted,
      action_used: false,
      level: manifest.level,
      bonus: 0,
      omniscience: manifest.omniscience,
      isPlayer: manifest.isPlayer,
      relations: manifest.relations,
      appearance: false,
      long_term_memory: [...manifest.initial_memories],
      tools: manifest.tools,
      channel_role: null,
      channel_methods: [],
      vars,
    },
    at,
  );
  tree["tags"] = {
    value: evalTagsPool(characterEvalScope(tree), characterDecl),
    tags: [],
  } satisfies TerminalInstance;
  return tree;
}

/** `characters.<cid>.<rest>` → cid。 */
function characterCidOf(path: string): string {
  const abs = parseAbsPath(path);
  const [cidSeg] = abs.segments;
  if (abs.root !== "characters" || cidSeg === undefined || cidSeg.kind !== "key") {
    throw new Error(`非角色域路径: ${path}`);
  }
  return cidSeg.key;
}
