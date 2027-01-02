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
import type { TagChains, TagExtendRule } from "../tags/evaluate.js";
import { PLAYER_CID, type RelationUpdate } from "../types.js";
import { readLocationCoordEntries, type LocationCoordEntry } from "../vars/maps.js";
import type { CharacterTravelState } from "../vars/mapTravel.js";
import { evalTagsPool } from "../vars/derived.js";
import {
  characterEvalScope,
  EMPTY_PENDING_INVITATION,
  isSystemTerminalPath,
  SYSTEM_CHAR_CHILDREN,
  unitTierOfTree,
  validateFrameworkTree,
  type ChannelRole,
  type CharacterPendingInvitation,
  type PendingInvitationKind,
  type PendingInvitationMode,
  type UnitTier,
} from "../vars/systemChar.js";
import {
  computeSwarmMultiplier,
  dotPathOf,
  parseAbsPath,
  splitVarPath,
  type AbsPath,
  type ContainerDecl,
  type DeclNode,
  type SwarmScaleConfig,
} from "../vars/template.js";
import {
  INSTANCE_META_KEYS,
  isShellInstance,
  isTerminalInstance,
  normalizeInstance,
  validateRequiredNodes,
  type InstanceNode,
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

/** 当轮工作集条目只读摘要视图。 */
export interface CharacterWorkingSetItem {
  readonly seq: number;
  readonly dialogue?: string;
  readonly action?: string;
  readonly inner?: string;
  readonly leave?: string;
  readonly contact?: string;
  readonly gm_request?: string;
  readonly action_notice?: string;
}

/** contact 通知挂载输入：已解析的目标 CID 列表与当前频道可用方法。 */
export interface WorkingSetContactNotice {
  readonly tool: string;
  readonly targets: readonly string[];
  readonly methods: readonly string[];
}

/** 构造一条 workingset_item 实例树节点的输入。 */
export interface WorkingSetItemInput {
  readonly stepSeq: number;
  readonly actorCid: string;
  readonly visibility: "A" | "B";
  readonly locationName: string;
  readonly channel: number | null;
  readonly channelMethods: readonly string[];
  readonly dialogue?: string;
  readonly action?: string;
  readonly inner?: string;
  readonly gmRequest?: boolean;
  readonly leave?: boolean;
  readonly contact?: WorkingSetContactNotice;
  readonly actionNotice?: string;
  /** 动作 notice 的幂等键（防重复写入工作集通知）。 */
  readonly actionNoticeKeys?: readonly string[];
  /** 界面事件标记列表（供触发器条件检测）。 */
  readonly uiMarkers?: readonly string[];
}

/** 构造单条 workingset_item 树节点：按内容侧 DNF 渠道链规则为各末端写入外壳与挂载（空/无值字段不写入）。 */
export function buildWorkingSetItemNode(input: WorkingSetItemInput): Record<string, InstanceNode> {
  const item: Record<string, InstanceNode> = {
    seq: {
      value: input.stepSeq,
      tags: [],
      detags: [input.actorCid],
    },
  };
  const domainChains: TagChains =
    input.visibility === "A" && input.channel !== null
      ? input.channelMethods.length > 0
        ? input.channelMethods.map((method) => [String(input.channel), method])
        : [[String(input.channel)]]
      : [[input.locationName]];

  if (input.dialogue !== undefined && input.dialogue !== "") {
    item["dialogue"] = {
      value: input.dialogue,
      tags: domainChains.flatMap((domain) => [
        ["aud", ...domain],
        ["vis", ...domain],
      ]),
    };
  }
  if (input.action !== undefined && input.action !== "") {
    item["action"] = {
      value: input.action,
      tags: domainChains.map((domain) => ["vis", ...domain]),
    };
  }
  if (input.inner !== undefined && input.inner !== "") {
    item["inner"] = {
      value: input.inner,
      tags: [],
    };
  }
  if (input.gmRequest === true) {
    item["gm_request"] = {
      value: `【系统通知】@${input.actorCid} 请求 GM 裁决`,
      tags: [["vis"]],
    };
  }
  if (input.leave === true) {
    item["leave"] = {
      value: `【系统通知】@${input.actorCid} 结束了远程通话`,
      tags: [["vis"]],
    };
  }
  if (input.contact !== undefined && input.contact.targets.length > 0) {
    const methods = input.contact.methods.length > 0 ? input.contact.methods : [null];
    const contactTags: TagChains = [];
    for (const target of input.contact.targets) {
      for (const method of methods) {
        if (method === null) {
          contactTags.push(["aud", target], ["vis", target]);
        } else {
          contactTags.push(["aud", target, method], ["vis", target, method]);
        }
      }
    }
    item["contact"] = {
      value: `【系统通知】@${input.actorCid} 通过「${input.contact.tool}」联系 ${input.contact.targets.map((t) => `@${t}`).join("、")}`,
      tags: contactTags,
    };
  }
  if (input.actionNotice !== undefined && input.actionNotice !== "") {
    item["action_notice"] = {
      value: `【行动】${input.actionNotice}`,
      tags: [["vis"]],
    };
  }
  if (input.actionNoticeKeys !== undefined && input.actionNoticeKeys.length > 0) {
    item["action_notice_keys"] = { value: [...input.actionNoticeKeys], tags: [] };
  }
  if (input.uiMarkers !== undefined && input.uiMarkers.length > 0) {
    item["ui_markers"] = { value: [...input.uiMarkers], tags: [] };
  }
  return item;
}

/**
 * 角色 typed 视图（读侧门面；application 层的调度/进度/动作消费方使用，不进 wire）。
 * vars = 作者变量子树视图；systemTags = 系统末端 tags 视图（数组层路径 `键[下标]`）。
 */
export interface CharacterState {
  cid: string;
  name: string;
  /** 角色头像文件名（位于受控 avatars/ 目录；缺失或 null 表示未设置）。 */
  avatar?: string | null;
  /** 作者可选扩展：模板声明且树里有值时才出现。 */
  gender?: string;
  /** 作者可选扩展：模板声明且树里有值时才出现。 */
  age?: string;
  /** 作者可选扩展：模板声明且树里有值时才出现。 */
  personality?: string;
  reaction: number;
  location: { name: string; level?: number; coords?: LocationCoordEntry[] };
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
  isPlayer: boolean;
  alive: boolean;
  travel: CharacterTravelState | null;
  unit_tier: UnitTier;
  unit_count: number;
  swarm_multiplier: number;
  relations: RelationEntry[];
  appearance: boolean;
  workingset: readonly CharacterWorkingSetItem[];
  pending_invitation: CharacterPendingInvitation | null;
  statuses: readonly Record<string, unknown>[];
  routes: Readonly<Record<string, Record<string, unknown>>>;
  long_term_memory: string[];
  tools: CharacterTool[];
  systemTags: Record<string, TagChains>;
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
  "alive",
  "travel",
  "unit_tier",
  "unit_count",
  "swarm_multiplier",
  "appearance",
  "pending_invitation",
] as const;
export type CharacterVarPatch = {
  timer?: number | null;
  group?: number;
  initiative?: CharacterInitiative | null;
  channel?: number | null;
  channel_role?: ChannelRole | null;
  channel_methods?: string[];
  acted?: boolean;
  action_used?: boolean;
  level?: { current: number; upgraded: number };
  bonus?: number;
  location?: { name: string; level?: number; coords?: LocationCoordEntry[] };
  alive?: boolean;
  travel?: CharacterTravelState | null;
  unit_tier?: UnitTier;
  unit_count?: number;
  swarm_multiplier?: number;
  appearance?: boolean;
  pending_invitation?: CharacterPendingInvitation | null;
};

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

/** 位置坐标项 → 结构化数组元素实例（兼容裸对象/外壳包裹与裸标量/外壳字段）。 */
function coordsTreeOf(raw: unknown): InstanceNode[] | null {
  const unwrapped = isTerminalInstance(raw) ? raw.value : raw;
  if (!Array.isArray(unwrapped)) return null;
  const scalar = (value: unknown): unknown => (isTerminalInstance(value) ? value.value : value);
  const out: InstanceNode[] = [];
  for (const rawEntry of unwrapped) {
    const entry = scalar(rawEntry);
    if (!isPlainObject(entry)) continue;
    const mapId = scalar(entry["map_id"]);
    const x = scalar(entry["x"]);
    const y = scalar(entry["y"]);
    if (typeof mapId !== "string" || mapId.trim() === "") continue;
    if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) continue;
    const rawRegions = scalar(entry["regions"]);
    const regions = Array.isArray(rawRegions)
      ? rawRegions.map(scalar).filter((name): name is string => typeof name === "string")
      : [];
    out.push({
      map_id: shell(mapId),
      x: shell(x),
      y: shell(y),
      regions: shell([...regions]),
    });
  }
  return out;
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
    node.tags = tags as TagChains;
  }
}

/** 关系元素 / 联系工具元素 / 三个系统容器上的系统末端键集（其余键 = 作者扩展字段）。 */
const RELATION_SYSTEM_KEYS: ReadonlySet<string> = new Set(["cid", "name", "impression"]);
const TOOL_SYSTEM_KEYS: ReadonlySet<string> = new Set(["name", "methods", "list"]);
const LEVEL_SYSTEM_KEYS: ReadonlySet<string> = new Set(["current", "upgraded"]);
const LOCATION_SYSTEM_KEYS: ReadonlySet<string> = new Set(["name", "coords"]);
const INITIATIVE_SYSTEM_KEYS: ReadonlySet<string> = new Set(["value", "group"]);
const PENDING_INVITATION_SYSTEM_KEYS: ReadonlySet<string> = new Set([
  "kind",
  "contact_seq",
  "inviter",
  "tool",
  "mode",
  "public_cids",
  "pre_wake_timer",
  "armed",
]);
const WORKINGSET_SYSTEM_KEYS: ReadonlySet<string> = new Set([
  "seq",
  "dialogue",
  "action",
  "inner",
  "leave",
  "contact",
  "gm_request",
  "action_notice",
]);

/** 作者扩展字段抽取：跳过系统末端键与 undefined 值（裸值原样保留，由 normalize 归一）。 */
function authorExtrasOf(
  record: Readonly<Record<string, unknown>>,
  systemKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (systemKeys.has(key) || value === undefined) continue;
    out[key] = value;
  }
  return out;
}

/** 作者扩展字段值 → 实例节点：裸值包末端外壳，已是外壳/容器对象原样保留。 */
function asInstanceValue(value: unknown): InstanceNode {
  if (isTerminalInstance(value)) return value as InstanceNode;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as InstanceNode;
  return shell(value);
}

/** 持续状态条目 → 实例树节点（递归保留 ref / active_when / tags / detags，叶值包末端外壳）。 */
function toStatusEntryNode(raw: unknown): Record<string, InstanceNode> {
  const rec = recordOf(raw);
  const out: Record<string, InstanceNode> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (value === undefined) continue;
    if (INSTANCE_META_KEYS.has(key)) {
      (out as Record<string, unknown>)[key] = value;
      continue;
    }
    if (key === "periodic_effects" || key === "routes") {
      out[key] = listOf(value).map((item) => toStatusEntryNode(item));
      continue;
    }
    if (key === "apply_save" || key === "periodic_save") {
      out[key] = toStatusEntryNode(value);
      continue;
    }
    out[key] = asInstanceValue(value);
  }
  return out;
}

/** 持续状态实例树节点 → 轻量只读视图（拆掉末端外壳，保留 ref / active_when / tags / detags）。 */
function materializeStatusEntry(raw: unknown): Record<string, unknown> {
  const rec = recordOf(raw);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (INSTANCE_META_KEYS.has(key)) {
      out[key] = value;
      continue;
    }
    if (isTerminalInstance(value)) {
      out[key] = value.value;
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        isPlainObject(item) && !isTerminalInstance(item) ? materializeStatusEntry(item) : isTerminalInstance(item) ? item.value : item,
      );
      continue;
    }
    if (isPlainObject(value)) {
      out[key] = materializeStatusEntry(value);
      continue;
    }
    out[key] = value;
  }
  return Object.freeze(out);
}

/** 数值路由条目 → 实例树节点（递归保留 ref / active_when / tags / detags，叶值包末端外壳）。 */
function toRouteEntryNode(raw: unknown): Record<string, InstanceNode> {
  const rec = recordOf(raw);
  const out: Record<string, InstanceNode> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (value === undefined) continue;
    if (INSTANCE_META_KEYS.has(key)) {
      (out as Record<string, unknown>)[key] = value;
      continue;
    }
    if (isTerminalInstance(value)) {
      out[key] = value as InstanceNode;
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        isPlainObject(item) && !isTerminalInstance(item) ? toRouteEntryNode(item) : asInstanceValue(item),
      );
      continue;
    }
    if (isPlainObject(value)) {
      out[key] = toRouteEntryNode(value);
      continue;
    }
    out[key] = asInstanceValue(value);
  }
  return out;
}

/** 数值路由字典 → 实例树字典节点（保留字典自身与条目的 ref / active_when / tags / detags）。 */
function toRouteMapNode(raw: unknown): Record<string, InstanceNode> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, InstanceNode> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (INSTANCE_META_KEYS.has(key)) {
      (out as Record<string, unknown>)[key] = value;
      continue;
    }
    out[key] = toRouteEntryNode(value);
  }
  return out;
}

/** 数值路由实例树字典 → 轻量只读视图（拆掉末端外壳，保留 ref / active_when / tags / detags）。 */
function materializeRouteMap(raw: unknown): Readonly<Record<string, Record<string, unknown>>> {
  if (!isPlainObject(raw)) return Object.freeze({});
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (INSTANCE_META_KEYS.has(key)) continue;
    if (!isPlainObject(value)) continue;
    out[key] = materializeStatusEntry(value);
  }
  return Object.freeze(out);
}

/**
 * typed 状态 → 单树。
 * 只做结构转换（系统末端成外壳、systemTags 落位、initiative null → 两 null 末端、
 * 缺省值补齐、作者 vars 与嵌套对象上的作者扩展字段深合并进根）。
 * 用途限定：装配（manifest → tree，见 buildManifestTree）与测试 builders；运行期直编/
 * 写入入参已是树，不经过本函数。类型/存在性/框架语义由调用方随后用档内模板
 * normalizeInstance + validateRequiredNodes + validateFrameworkTree 收口。
 */
export function toCharacterTree(
  state: Readonly<Record<string, unknown>> | CharacterState,
  at = "",
): CharacterTree {
  const source = state as Record<string, unknown>;
  const tier: UnitTier = source["unit_tier"] === "secondary" ? "secondary" : "primary";
  const isSecondary = tier === "secondary";
  const relationEntries = listOf(source["relations"]).map((entry): Record<string, InstanceNode> => {
    const rel = recordOf(entry);
    const out: Record<string, InstanceNode> = { cid: shell(rel["cid"]) };
    if (rel["name"] !== undefined) out["name"] = shell(rel["name"]);
    if (rel["impression"] !== undefined) out["impression"] = shell(rel["impression"]);
    for (const [key, value] of Object.entries(authorExtrasOf(rel, RELATION_SYSTEM_KEYS))) {
      out[key] = asInstanceValue(value);
    }
    return out;
  });
  const toolEntries = listOf(source["tools"]).map((entry): Record<string, InstanceNode> => {
    const tool = recordOf(entry);
    const out: Record<string, InstanceNode> = {
      name: shell(tool["name"]),
      methods: shell([...listOf(tool["methods"])]),
      list: shell([...listOf(tool["list"])]),
    };
    for (const [key, value] of Object.entries(authorExtrasOf(tool, TOOL_SYSTEM_KEYS))) {
      out[key] = asInstanceValue(value);
    }
    return out;
  });
  const level = recordOf(source["level"]);
  const levelTree: Record<string, InstanceNode> = {
    current: shell(level["current"]),
    upgraded: shell(level["upgraded"]),
  };
  for (const [key, value] of Object.entries(authorExtrasOf(level, LEVEL_SYSTEM_KEYS))) {
    levelTree[key] = asInstanceValue(value);
  }
  const location = recordOf(source["location"]);
  const locationTree: Record<string, InstanceNode> = { name: shell(location["name"]) };
  const coordsTree = coordsTreeOf(location["coords"]);
  if (coordsTree !== null && coordsTree.length > 0) {
    locationTree["coords"] = coordsTree as unknown as InstanceNode;
  }
  for (const [key, value] of Object.entries(authorExtrasOf(location, LOCATION_SYSTEM_KEYS))) {
    locationTree[key] = asInstanceValue(value);
  }
  const initiativeRaw = source["initiative"];
  const initiativeRecord = recordOf(initiativeRaw);
  const initiative: Record<string, InstanceNode> =
    initiativeRaw === undefined || initiativeRaw === null
      ? { value: shell(null), group: shell(null) }
      : { value: shell(initiativeRecord["value"]), group: shell(initiativeRecord["group"]) };
  if (initiativeRaw !== undefined && initiativeRaw !== null) {
    for (const [key, value] of Object.entries(authorExtrasOf(initiativeRecord, INITIATIVE_SYSTEM_KEYS))) {
      initiative[key] = asInstanceValue(value);
    }
  }
  const cidStr = typeof source["cid"] === "string" ? source["cid"] : "";
  const workingsetEntries = listOf(source["workingset"]).map((entry): Record<string, InstanceNode> => {
    const rec = recordOf(entry);
    const seqRaw = rec["seq"];
    const out: Record<string, InstanceNode> = {
      seq: isTerminalInstance(seqRaw)
        ? (seqRaw as InstanceNode)
        : { value: (seqRaw ?? 0) as TerminalInstance["value"], tags: [], detags: cidStr !== "" ? [cidStr] : [] },
    };
    for (const field of ["dialogue", "action", "inner", "leave", "contact", "gm_request", "action_notice"] as const) {
      const val = rec[field];
      if (val !== undefined) out[field] = asInstanceValue(val);
    }
    for (const [key, value] of Object.entries(authorExtrasOf(rec, WORKINGSET_SYSTEM_KEYS))) {
      out[key] = asInstanceValue(value);
    }
    return out;
  });
  const pendingRaw = source["pending_invitation"];
  const pendingRec = recordOf(pendingRaw);
  const pendingShell = <K extends keyof typeof EMPTY_PENDING_INVITATION>(
    key: K,
    fallback: unknown = EMPTY_PENDING_INVITATION[key],
  ): InstanceNode => {
    if (pendingRaw === undefined || pendingRaw === null) {
      return shell(Array.isArray(fallback) ? [...fallback] : fallback);
    }
    const v = pendingRec[key];
    return v === undefined ? shell(Array.isArray(fallback) ? [...fallback] : fallback) : asInstanceValue(v);
  };
  const pending_invitation: Record<string, InstanceNode> = {
    kind: pendingShell("kind"),
    contact_seq: pendingShell("contact_seq"),
    inviter: pendingShell("inviter"),
    tool: pendingShell("tool"),
    mode: pendingShell("mode"),
    public_cids: pendingShell("public_cids", []),
    pre_wake_timer: pendingShell("pre_wake_timer"),
    armed: pendingShell("armed"),
  };
  if (pendingRaw !== undefined && pendingRaw !== null) {
    for (const [key, value] of Object.entries(authorExtrasOf(pendingRec, PENDING_INVITATION_SYSTEM_KEYS))) {
      pending_invitation[key] = asInstanceValue(value);
    }
  }
  const tree: CharacterTree = {
    cid: shell(source["cid"]),
    name: shell(source["name"]),
    ...(source["avatar"] !== undefined ? { avatar: shell(source["avatar"]) } : {}),
    reaction: shell(source["reaction"]),
    ...(!isSecondary || source["level"] !== undefined ? { level: levelTree } : {}),
    ...(!isSecondary || source["bonus"] !== undefined ? { bonus: shell(source["bonus"] ?? 0) } : {}),
    location: locationTree,
    initiative,
    ...(!isSecondary || source["relations"] !== undefined ? { relations: relationEntries } : {}),
    ...(!isSecondary || source["long_term_memory"] !== undefined
      ? { long_term_memory: shell([...listOf(source["long_term_memory"])]) }
      : {}),
    ...(!isSecondary || source["tools"] !== undefined ? { tools: toolEntries } : {}),
    acted: shell(source["acted"] ?? false),
    action_used: shell(source["action_used"] ?? false),
    group: shell(source["group"] ?? 0),
    ...(!isSecondary || source["channel"] !== undefined ? { channel: shell(source["channel"] ?? null) } : {}),
    ...(!isSecondary || source["channel_role"] !== undefined
      ? { channel_role: shell(source["channel_role"] ?? null) }
      : {}),
    ...(!isSecondary || source["channel_methods"] !== undefined
      ? { channel_methods: shell([...listOf(source["channel_methods"])]) }
      : {}),
    timer: shell(source["timer"] === undefined ? null : source["timer"]),
    isPlayer: shell(source["isPlayer"] ?? false),
    alive: shell(source["alive"] ?? true),
    ...(source["travel"] !== undefined
      ? {
          travel: shell(
            source["travel"] === null
              ? null
              : typeof source["travel"] === "string"
                ? source["travel"]
                : JSON.stringify(source["travel"]),
          ),
        }
      : {}),
    ...(isSecondary
      ? {
          unit_tier: shell("secondary"),
          unit_count: shell(source["unit_count"] ?? 1),
          swarm_multiplier: shell(source["swarm_multiplier"] ?? 1),
        }
      : {
          ...(source["unit_tier"] !== undefined ? { unit_tier: shell(source["unit_tier"]) } : {}),
          ...(source["unit_count"] !== undefined ? { unit_count: shell(source["unit_count"]) } : {}),
          ...(source["swarm_multiplier"] !== undefined ? { swarm_multiplier: shell(source["swarm_multiplier"]) } : {}),
        }),
    appearance: shell(source["appearance"] ?? false),
    workingset: workingsetEntries,
    ...(!isSecondary || pendingRaw !== undefined ? { pending_invitation } : {}),
    statuses: listOf(source["statuses"]).map((entry) => toStatusEntryNode(entry)),
    routes: toRouteMapNode(source["routes"]),
  };
  // 资料字段已降级为作者可选扩展：有值才挂外壳（未在模板声明时由装配层丢弃）
  for (const key of ["gender", "age", "personality"] as const) {
    const value = source[key];
    if (value !== undefined) tree[key] = shell(value);
  }
  const vars = recordOf(source["vars"]);
  for (const [key, value] of Object.entries(vars)) {
    mergeAuthorVar(tree, key, value, at);
  }
  applySystemTags(tree, source["systemTags"], at);
  // 角色根隐藏内容侧挂载槽（如持续状态向宿主根注入 detags 造成整体隐身）：typed 源可带
  const rootMeta = instanceMetaSlotsOf(source);
  if (rootMeta.tags !== undefined) (tree as Record<string, unknown>)["tags"] = rootMeta.tags;
  if (rootMeta.detags !== undefined) (tree as Record<string, unknown>)["detags"] = rootMeta.detags;
  if (rootMeta.extend_tags !== undefined) (tree as Record<string, unknown>)["extend_tags"] = rootMeta.extend_tags;
  return tree;
}

/** 角色根隐藏挂载槽的 typed 源抽取（数组形状非法 = 抛错；空表不收）。 */
function instanceMetaSlotsOf(source: Readonly<Record<string, unknown>>): {
  tags?: TagChains;
  detags?: string[];
  extend_tags?: TagExtendRule[];
} {
  const out: { tags?: TagChains; detags?: string[]; extend_tags?: TagExtendRule[] } = {};
  if (source["tags"] !== undefined) {
    if (!Array.isArray(source["tags"])) throw new Error(`角色根隐藏挂载槽 "tags" 必须是数组`);
    if (source["tags"].length > 0) out.tags = source["tags"] as TagChains;
  }
  if (source["detags"] !== undefined) {
    if (!Array.isArray(source["detags"])) throw new Error(`角色根隐藏挂载槽 "detags" 必须是数组`);
    if (source["detags"].length > 0) out.detags = source["detags"] as string[];
  }
  if (source["extend_tags"] !== undefined) {
    const raw = source["extend_tags"];
    if (!Array.isArray(raw) && !isPlainObject(raw)) {
      throw new Error(`角色根隐藏挂载槽 "extend_tags" 必须是数组或映射对象`);
    }
    if (Array.isArray(raw) ? raw.length > 0 : Object.keys(raw).length > 0) {
      out.extend_tags = raw as TagExtendRule[];
    }
  }
  return out;
}

/**
 * 作者 vars 与系统分支的递归深合并：非系统顶层键原样挂到根；系统沿途容器/数组保留
 * 系统形状，只把作者新增子键/元素字段并入（写系统末端 = 抛错——系统末端走 typed 顶层）。
 */
function mergeAuthorVar(tree: CharacterTree, key: string, value: unknown, at: string): void {
  if (!Object.hasOwn(SYSTEM_CHAR_CHILDREN, key)) {
    tree[key] = value as InstanceNode;
    return;
  }
  if (isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, key)) {
    throw new Error(`角色 vars 不得含系统末端 "${key}"（系统末端走 typed 顶层；${at}）`);
  }
  const sysDecl = SYSTEM_CHAR_CHILDREN[key];
  if (sysDecl === undefined) {
    tree[key] = value as InstanceNode;
    return;
  }
  if (sysDecl.kind === "container") {
    if (!isPlainObject(value)) {
      throw new Error(`角色 vars 的 "${key}" 必须是对象（系统沿途容器只接受作者扩展字段；${at}）`);
    }
    const target = tree[key];
    if (!isPlainObject(target)) {
      throw new Error(`角色实例缺少系统沿途容器 "${key}"（${at}）`);
    }
    for (const [child, childValue] of Object.entries(value)) {
      if (isSystemTerminalPath(SYSTEM_CHAR_CHILDREN, `${key}.${child}`)) {
        throw new Error(`角色 vars 不得含系统末端 "${key}.${child}"（${at}）`);
      }
      target[child] = asInstanceValue(childValue);
    }
    return;
  }
  if (sysDecl.kind === "array") {
    if (!Array.isArray(value)) {
      throw new Error(`角色 vars 的 "${key}" 必须是数组（系统沿途数组只接受按元素扩展字段；${at}）`);
    }
    const target = tree[key];
    if (!Array.isArray(target)) {
      throw new Error(`角色实例缺少系统沿途数组 "${key}"（${at}）`);
    }
    value.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        throw new Error(`角色 vars 的 "${key}[${index}]" 必须是对象（${at}）`);
      }
      const slot = target[index];
      if (!isPlainObject(slot)) {
        throw new Error(`角色 vars 的 "${key}[${index}]" 没有对应的系统元素（${at}）`);
      }
      const elementChildren = sysDecl.element.children;
      for (const [child, childValue] of Object.entries(entry)) {
        if (Object.hasOwn(elementChildren, child)) {
          throw new Error(`角色 vars 不得含系统末端 "${key}[${index}].${child}"（${at}）`);
        }
        slot[child] = asInstanceValue(childValue);
      }
    });
    return;
  }
  if (sysDecl.kind === "map") {
    if (!isPlainObject(value)) {
      throw new Error(`角色 vars 的 "${key}" 必须是对象（系统沿途映射只接受动态键条目；${at}）`);
    }
    const target = tree[key];
    if (!isPlainObject(target)) {
      throw new Error(`角色实例缺少系统沿途映射 "${key}"（${at}）`);
    }
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (entryValue === undefined) continue;
      if (INSTANCE_META_KEYS.has(entryKey)) {
        (target as Record<string, unknown>)[entryKey] = entryValue;
        continue;
      }
      target[entryKey] = toRouteEntryNode(entryValue);
    }
    return;
  }
  tree[key] = value as InstanceNode;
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

/** 可选作者扩展文本：树里没有字符串值 = undefined（不挂视图键）。 */
function optionalStringOf(tree: Record<string, unknown>, key: string): string | undefined {
  const value = shellValue(tree[key]);
  return typeof value === "string" ? value : undefined;
}

function numberOf(tree: Record<string, unknown>, key: string): number {
  return shellValue(tree[key]) as number;
}

function boolOf(tree: Record<string, unknown>, key: string): boolean {
  return shellValue(tree[key]) as boolean;
}

/** 系统末端 tags 视图重建（数组层路径 = `键[下标]`；只收非空挂载表）。 */
function collectSystemTags(node: unknown, decl: DeclNode, path: string, out: Record<string, TagChains>): void {
  // 外壳判定需同时看键集：initiative 等容器的子键名就是 value，不能只凭 value 键判定
  if (isShellInstance(node)) {
    if (node.tags.length > 0) out[path] = node.tags.map((chain) => [...chain]);
    return;
  }
  if (decl.kind === "array") {
    if (!Array.isArray(node)) return;
    node.forEach((element, index) => collectSystemTags(element, decl.element, `${path}[${index}]`, out));
    return;
  }
  if (decl.kind === "map") {
    if (!isPlainObject(node)) return;
    for (const [key, element] of Object.entries(node)) {
      if (INSTANCE_META_KEYS.has(key)) continue;
      collectSystemTags(element, decl.element, `${path}.${key}`, out);
    }
    return;
  }
  if (decl.kind !== "container" || !isPlainObject(node)) return;
  for (const [key, child] of Object.entries(decl.children)) {
    const value = node[key];
    if (value === undefined) continue;
    collectSystemTags(value, child, path === "" ? key : `${path}.${key}`, out);
  }
}

function systemTagsOf(tree: Record<string, unknown>): Record<string, TagChains> {
  const out: Record<string, TagChains> = {};
  for (const [key, decl] of Object.entries(SYSTEM_CHAR_CHILDREN)) {
    const value = tree[key];
    if (value === undefined) continue;
    collectSystemTags(value, decl, key, out);
  }
  for (const path of Object.keys(out)) Object.freeze(out[path]!);
  return Object.freeze(out) as Record<string, TagChains>;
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
    for (const [key, value] of Object.entries(rel)) {
      if (key === "cid" || key === "name" || key === "impression") continue;
      const extra = shellValue(value);
      if (extra !== undefined) out[key] = extra;
    }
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
    if (INSTANCE_META_KEYS.has(key)) continue; // 角色根隐藏挂载槽不是业务变量
    vars[key] = node;
  }
  const gender = optionalStringOf(source, "gender");
  const age = optionalStringOf(source, "age");
  const personality = optionalStringOf(source, "personality");
  const workingset: CharacterWorkingSetItem[] = listOf(source["workingset"]).map((entry) => {
    const rec = recordOf(entry);
    const seqVal = shellValue(rec["seq"]);
    const item: {
      seq: number;
      dialogue?: string;
      action?: string;
      inner?: string;
      leave?: string;
      contact?: string;
      gm_request?: string;
      action_notice?: string;
    } = {
      seq: typeof seqVal === "number" ? seqVal : 0,
    };
    for (const field of ["dialogue", "action", "inner", "leave", "contact", "gm_request", "action_notice"] as const) {
      const val = shellValue(rec[field]);
      if (typeof val === "string") item[field] = val;
    }
    return Object.freeze(item);
  });
  const pendingNode = recordOf(source["pending_invitation"]);
  const pendingKind = shellValue(pendingNode["kind"]);
  const pending_invitation: CharacterPendingInvitation | null =
    pendingKind === "contact" || pendingKind === "wake"
      ? Object.freeze({
          kind: pendingKind as PendingInvitationKind,
          contact_seq: (shellValue(pendingNode["contact_seq"]) ?? 0) as number,
          inviter: (shellValue(pendingNode["inviter"]) ?? "") as string,
          tool: (shellValue(pendingNode["tool"]) ?? "") as string,
          mode: (shellValue(pendingNode["mode"]) ?? null) as PendingInvitationMode | null,
          public_cids: Object.freeze(stringListOf(pendingNode["public_cids"])) as string[],
          pre_wake_timer: (shellValue(pendingNode["pre_wake_timer"]) ?? null) as number | null,
          armed: Boolean(shellValue(pendingNode["armed"])),
        })
      : null;
  const levelVal = source["level"];
  const rawBonus = shellValue(source["bonus"]);
  const rawLtm = shellValue(source["long_term_memory"]);
  const rawUnitCount = shellValue(source["unit_count"]);
  const rawSwarmMult = shellValue(source["swarm_multiplier"]);
  const rawAvatar = shellValue(source["avatar"]);
  const rawTravel = shellValue(source["travel"]);
  let travel: CharacterTravelState | null = null;
  if (typeof rawTravel === "string" && rawTravel.length > 0) {
    try {
      const parsed = JSON.parse(rawTravel) as unknown;
      if (isPlainObject(parsed)) travel = parsed as unknown as CharacterTravelState;
    } catch {
      travel = null;
    }
  }
  const view: CharacterState = {
    cid,
    name: stringOf(source, "name"),
    avatar: typeof rawAvatar === "string" ? rawAvatar : null,
    ...(gender !== undefined ? { gender } : {}),
    ...(age !== undefined ? { age } : {}),
    ...(personality !== undefined ? { personality } : {}),
    reaction: numberOf(source, "reaction"),
    location: (() => {
      const base: { name: string; level?: number; coords?: LocationCoordEntry[] } = {
        name: shellValue(location["name"]) as string,
      };
      if (typeof shellValue(location["level"]) === "number") base.level = shellValue(location["level"]) as number;
      const coords = readLocationCoordEntries(source, "location.coords");
      if (coords.length > 0) base.coords = coords;
      return Object.freeze(base);
    })(),
    timer: (shellValue(source["timer"]) ?? null) as number | null,
    group: numberOf(source, "group"),
    initiative,
    channel: (shellValue(source["channel"]) ?? null) as number | null,
    channel_role: (shellValue(source["channel_role"]) ?? null) as ChannelRole | null,
    channel_methods: Object.freeze(stringListOf(source["channel_methods"])) as string[],
    acted: boolOf(source, "acted"),
    action_used: boolOf(source, "action_used"),
    level: Object.freeze({
      current: levelVal === undefined ? 1 : ((shellValue(level["current"]) as number | undefined) ?? 1),
      upgraded: levelVal === undefined ? 0 : ((shellValue(level["upgraded"]) as number | undefined) ?? 0),
    }),
    bonus: typeof rawBonus === "number" ? rawBonus : 0,
    isPlayer: boolOf(source, "isPlayer"),
    alive: source["alive"] === undefined ? true : boolOf(source, "alive"),
    travel,
    unit_tier: unitTierOfTree(source),
    unit_count: typeof rawUnitCount === "number" ? rawUnitCount : 1,
    swarm_multiplier: typeof rawSwarmMult === "number" ? rawSwarmMult : 1,
    relations: Object.freeze(relations) as RelationEntry[],
    appearance: boolOf(source, "appearance"),
    workingset: Object.freeze(workingset) as readonly CharacterWorkingSetItem[],
    pending_invitation,
    statuses: Object.freeze(listOf(source["statuses"]).map(materializeStatusEntry)) as readonly Record<string, unknown>[],
    routes: materializeRouteMap(source["routes"]),
    long_term_memory: Object.freeze(Array.isArray(rawLtm) ? [...(rawLtm as string[])] : []) as string[],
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
      this.cascade?.world.world,
      this.cascade?.deps.template.swarmScale,
    );
  }

  /** 纯工厂：manifests → 初始角色表（建档校验：CID 不重复、C0 与 isPlayer 双向一致）。 */
  static fromManifests(
    manifests: CharacterManifest[],
    startMinutes: number,
    characterDecl: ContainerDecl,
    formulaRoot?: ContainerDecl,
    swarmScale?: SwarmScaleConfig,
  ): CharactersStore {
    const characters: Record<string, CharacterTree> = {};
    for (const manifest of manifests) {
      if (characters[manifest.id] !== undefined) throw new Error(`重复角色 CID: ${manifest.id}`);
      if (manifest.id === PLAYER_CID && !manifest.isPlayer) throw new Error(`${PLAYER_CID} 必须标记为玩家`);
      if (manifest.id !== PLAYER_CID && manifest.isPlayer) throw new Error(`只有 ${PLAYER_CID} 可以标记为玩家: ${manifest.id}`);
      characters[manifest.id] = buildManifestTree(manifest, startMinutes, characterDecl, formulaRoot, swarmScale);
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

  /** 分配下一个可用角色 CID（最小从 C1001 起步，跳过已占用的数字后缀）。 */
  nextAvailableCid(): string {
    let maxNum = 1000;
    for (const cid of Object.keys(this.data)) {
      const m = /^C(\d+)$/.exec(cid);
      if (m !== null) {
        const n = Number(m[1]);
        if (Number.isSafeInteger(n) && n > maxNum) maxNum = n;
      }
    }
    return `C${maxNum + 1}`;
  }

  /** 新建整棵角色树（建角通道；产出可回溯实体级 VarChange）。 */
  createCharacter(cid: string, tree: CharacterTree): VarChange {
    if (!/^C(?:0|[1-9]\d*)$/.test(cid)) {
      throw new Error(`非法角色 CID: ${cid}`);
    }
    if (this.data[cid] !== undefined) {
      throw new Error(`角色 CID 已存在: ${cid}`);
    }
    const copy = JSON.parse(JSON.stringify(tree)) as CharacterTree;
    if (this.characterDecl !== undefined) {
      validateRequiredNodes(`characters.${cid}`, this.characterDecl, copy);
    }
    validateFrameworkTree(copy as Record<string, unknown>);
    this.data = { ...this.data, [cid]: copy };
    this.viewCache.delete(cid);
    this.allCache = null;
    return makeVarChange(`characters.${cid}`, undefined, copy);
  }

  /** 整树替换已有角色（晋升通道；产出可回溯实体级 VarChange）。 */
  replaceCharacter(cid: string, nextTree: CharacterTree): VarChange {
    const before = this.tree(cid);
    const copy = JSON.parse(JSON.stringify(nextTree)) as CharacterTree;
    if (this.characterDecl !== undefined) {
      validateRequiredNodes(`characters.${cid}`, this.characterDecl, copy);
    }
    validateFrameworkTree(copy as Record<string, unknown>);
    this.data = { ...this.data, [cid]: copy };
    this.viewCache.delete(cid);
    this.allCache = null;
    return makeVarChange(`characters.${cid}`, before, copy);
  }

  /** 删除整棵角色树（产出可回溯实体级 VarChange）。 */
  deleteCharacter(cid: string): VarChange {
    const before = this.tree(cid);
    const nextData = { ...this.data };
    delete nextData[cid];
    this.data = nextData;
    this.viewCache.delete(cid);
    this.allCache = null;
    return { ...makeVarChange(`characters.${cid}`, before, undefined), after_exists: false };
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

  /** 角色有效 TAG 名集（对象侧 has_tag 池末端 value = string[] 纯名集合；池缺失/形状异常返回 []）。 */
  tagNames(cid: string): string[] {
    const pool: unknown = this.tree(cid)["has_tag"];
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

  /** 向角色工作集追加一条带内容侧 TAG/detags 外壳的条目（产出标准 VarChange，支持回溯）。 */
  appendWorkingSetItem(cid: string, itemNode: Record<string, InstanceNode>): VarChange {
    const raw = this.tree(cid)["workingset"];
    const current = Array.isArray(raw) ? raw : [];
    const next = [...current, itemNode];
    return this.writeRaw(cid, "workingset", next);
  }

  /** 清空角色当轮工作集（已空则不产生多余 VarChange；非空走 writeRaw 产出标准 VarChange）。 */
  clearWorkingSet(cid: string): VarChange[] {
    const raw = this.tree(cid)["workingset"];
    if (!Array.isArray(raw) || raw.length === 0) return [];
    return [this.writeRaw(cid, "workingset", [])];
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
      const serialized =
        key === "travel" ? (value === null ? null : JSON.stringify(value)) : value;
      requests.push({ path: `characters.${cid}.${key}`, op: "=", value: serialized });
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
    // 建角 = 程序写：初始从动末端按整根级联物化（has_tag 池已在 buildManifestTree 物化）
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
   * 回溯一条角色域变更：
   * - 实体级路径（`characters.<cid>`）：before_exists=false 删除该角色，否则整树恢复；
   * - 树内路径（`characters.<cid>.<rest>`）：before_exists=false 删除该路径（prune 空父层，根级键保留）。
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
    if (cidSeg === undefined || cidSeg.kind !== "key") {
      throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    }
    const cid = cidSeg.key;
    if (rest.length === 0) {
      if (change.before_exists === false) {
        if (this.data[cid] === undefined) {
          throw new Error(`charactersStore 反向删除时找不到角色: ${cid}`);
        }
        const nextData = { ...this.data };
        delete nextData[cid];
        this.data = nextData;
      } else {
        if (change.before === null || typeof change.before !== "object") {
          throw new Error(`charactersStore 反向恢复实体失败（before 非法）: ${cid}`);
        }
        const restored = JSON.parse(JSON.stringify(change.before)) as CharacterTree;
        this.data = { ...this.data, [cid]: restored };
      }
      this.viewCache.delete(cid);
      this.allCache = null;
      return;
    }
    const tree = this.data[cid];
    if (!tree) throw new Error(`charactersStore 反向时找不到角色: ${cid}`);
    const rel = dotPathOf(rest);
    const copy = JSON.parse(JSON.stringify(tree)) as Record<string, unknown>;
    if (change.before_exists === false) deleteByPath(copy, rel, 1);
    else setByPath(copy, rel, this.replayBefore(cid, rel, change.before));
    this.data = { ...this.data, [cid]: copy as CharacterTree };
    this.viewCache.delete(cid);
    this.allCache = null;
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

/** 树内相对路径是否在声明树内可解析（数组元素路径用下标段）。 */
function declaresPath(decl: ContainerDecl | undefined, relPath: string): boolean {
  if (decl === undefined) return false;
  try {
    resolveRel(decl, relPath);
    return true;
  } catch {
    return false;
  }
}

/** 低优先级 base 与高优先级 overlay 的递归合并（不修改入参；overlay 决定同名标量）。 */
function deepMerge(
  base: Readonly<Record<string, unknown>>,
  overlay: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    const prior = out[key];
    out[key] = isPlainObject(prior) && isPlainObject(value) ? deepMerge(prior, value) : value;
  }
  return out;
}

/** manifest 嵌套对象上的作者扩展字段（不含系统末端键）；四个遗留资料键只在模板声明时纳入。 */
function manifestAuthorExtras(
  manifest: CharacterManifest,
  declRoot: ContainerDecl | undefined,
): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  for (const key of ["gender", "age", "personality"] as const) {
    if (!declaresPath(declRoot, key)) continue;
    const value = manifest[key];
    if (value !== undefined) extras[key] = value;
  }
  const locationExtras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(
    authorExtrasOf(manifest.location as Record<string, unknown>, LOCATION_SYSTEM_KEYS),
  )) {
    if (key === "level" && !declaresPath(declRoot, "location.level")) continue;
    locationExtras[key] = value;
  }
  if (Object.keys(locationExtras).length > 0) extras["location"] = locationExtras;
  if (manifest.level !== undefined) {
    const levelExtras = authorExtrasOf(manifest.level as Record<string, unknown>, LEVEL_SYSTEM_KEYS);
    if (Object.keys(levelExtras).length > 0) extras["level"] = levelExtras;
  }
  if (manifest.initiative !== null) {
    const initiativeExtras = authorExtrasOf(manifest.initiative, INITIATIVE_SYSTEM_KEYS);
    if (Object.keys(initiativeExtras).length > 0) extras["initiative"] = initiativeExtras;
  }
  if (manifest.relations !== undefined) {
    const relationExtras = manifest.relations.map((entry) => authorExtrasOf(entry, RELATION_SYSTEM_KEYS));
    if (relationExtras.some((entry) => Object.keys(entry).length > 0)) extras["relations"] = relationExtras;
  }
  const toolExtras = manifest.tools.map((entry) => authorExtrasOf(entry, TOOL_SYSTEM_KEYS));
  if (toolExtras.some((entry) => Object.keys(entry).length > 0)) extras["tools"] = toolExtras;
  return extras;
}

/** manifest → 单树（作者 vars 按作者声明 normalize；has_tag 池末端物化初值）。 */
function buildManifestTree(
  manifest: CharacterManifest,
  startMinutes: number,
  characterDecl: ContainerDecl,
  formulaRoot?: ContainerDecl,
  swarmScale?: SwarmScaleConfig,
): CharacterTree {
  const at = `characters.${manifest.id}`;
  const declRoot = formulaRoot ?? characterDecl;
  const authorVars = deepMerge(manifestAuthorExtras(manifest, declRoot), recordOf(manifest.vars));
  const vars = normalizeInstance(
    authorVars,
    characterDecl,
    at,
    undefined,
    true,
    formulaRoot,
  ) as Record<string, unknown>;
  const tier: UnitTier = manifest.unit_tier ?? "primary";
  const isSecondary = tier === "secondary";
  const unitCount = manifest.unit_count ?? 1;
  const swarmMultiplier = computeSwarmMultiplier(unitCount, swarmScale);
  const manifestCoords = readLocationCoordEntries(
    { coords: (manifest.location as Record<string, unknown>)["coords"] },
    "coords",
  );
  const tree = toCharacterTree(
    {
      cid: manifest.id,
      name: manifest.name,
      ...(manifest.avatar !== undefined ? { avatar: manifest.avatar } : {}),
      reaction: manifest.reaction,
      location: { name: manifest.location.name, ...(manifestCoords.length > 0 ? { coords: manifestCoords } : {}) },
      timer: manifest.timer === null ? null : startMinutes + manifest.timer,
      group: manifest.group,
      initiative: manifest.initiative,
      ...(manifest.channel !== null || !isSecondary ? { channel: manifest.channel } : {}),
      acted: manifest.acted,
      action_used: false,
      ...(manifest.level !== undefined
        ? { level: manifest.level }
        : !isSecondary
          ? { level: { current: 1, upgraded: 1 } }
          : {}),
      ...(!isSecondary ? { bonus: 0 } : {}),
      isPlayer: manifest.isPlayer,
      alive: manifest.alive ?? true,
      ...(isSecondary
        ? { unit_tier: "secondary", unit_count: unitCount, swarm_multiplier: swarmMultiplier }
        : manifest.unit_tier !== undefined || manifest.unit_count !== undefined
          ? {
              unit_tier: tier,
              unit_count: unitCount,
              swarm_multiplier: swarmMultiplier,
            }
          : {}),
      ...(manifest.relations !== undefined
        ? { relations: manifest.relations }
        : !isSecondary
          ? { relations: [] }
          : {}),
      appearance: false,
      ...(manifest.initial_memories !== undefined
        ? { long_term_memory: [...manifest.initial_memories] }
        : !isSecondary
          ? { long_term_memory: [] }
          : {}),
      ...(manifest.tools.length > 0 || !isSecondary ? { tools: manifest.tools } : {}),
      statuses: manifest.statuses ?? [],
      routes: manifest.routes ?? {},
      ...(!isSecondary ? { channel_role: null, channel_methods: [] } : {}),
      vars,
    },
    at,
  );
  // 合并后的 character 根 = 完整声明基准：系统沿途容器/数组元素里的作者扩展字段在此
  // 统一过类型/公式/分类数组/容量校验（未声明的脏键仍严格拒绝）
  const normalized =
    formulaRoot === undefined
      ? tree
      : (normalizeInstance(tree, formulaRoot, at, undefined, true, formulaRoot) as CharacterTree);
  normalized["has_tag"] = {
    value: evalTagsPool(characterEvalScope(normalized), formulaRoot ?? characterDecl),
    tags: [],
  } satisfies TerminalInstance;
  return normalized;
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
