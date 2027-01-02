/**
 * 人类用户状态投影（纯逻辑零 IO）：
 * 以玩家角色为读者对 world/characters 两棵变量树逐末端求值，产出「拟真模式下不可见」
 * 的末端绝对路径；前端只消费 denied 标志位，不移植 TAG 求值器。
 *
 * playerCid 由 isPlayer 末端显式定位（多个取 CID 字典序最小），一个都没有 = null
 * （拟真不可用，不回落 C0）。读者上下文与注入侧同口径（has_tag 池 + 工具 AV + 叙事
 * cid/channel/location 实例），两棵树读之前先做 vars-tags 附加层的读取期合并
 * （cid 类按属主分发，自顶向下合并 tags、剥离 detags 并应用 extend_tags）；
 * appearance=false 且非玩家自身的角色子树逐末端对全部既有链并入 fappear（与注入侧
 * 同规则，玩家自己的变量自豁免）。
 *
 * 不套用升级/余额的进度门控——那是 GM/正文的可见性，玩家自己的点数必须可见。
 * 全知恒空 = 系统全知恒穿透任意 DNF 链条：同一套求值自然零 denied，不需要第二套计算。
 */
import { evaluateTagFilter, extendAllChains } from "../tags/evaluate.js";
import { FAPPEAR_TAG, TAG_CATEGORIES } from "../tags/registry.js";
import { actionReaderScope } from "../truth/actionCatalog.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import { resolveAttachLayers } from "../vars/template.js";
import {
  isShellInstance,
  mergeAttachMounts,
  type TerminalInstance,
} from "../vars/tree.js";

/** 人类用户状态投影：玩家 CID + 拟真模式下不可见的末端绝对路径。 */
export interface StatusProjection {
  /** isPlayer 角色 CID；null = 无玩家角色，拟真不可用 */
  playerCid: string | null;
  /** 拟真模式下不可见的末端绝对路径（排序去重）；全知模式恒空 */
  denied: string[];
}

/** 面向前端 UI 事件的玩家可见脱壳上下文（仅含 world 与玩家自身树，不含其他角色或 sys）。 */
export interface PlayerVisibleContext {
  playerCid: string | null;
  world: Record<string, unknown>;
  player: Record<string, unknown> | null;
}

/** 通用角色可见上下文（world 与角色自身树，已按该角色 TAG 读者视野过滤脱壳）。 */
export interface CharacterVisibleContext {
  cid: string;
  world: Record<string, unknown>;
  self: Record<string, unknown>;
}

const DENIED = Symbol("DENIED");

/** 平面对象判定（容器 = plain object）。 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 末端外壳判定：键集 ⊆ {value, tags, detags, extend_tags, formula} 且含 value——
 * initiative 等容器的子键名就是 value，只凭 value 键会把容器误判为末端。
 */
function isShell(node: unknown): node is TerminalInstance {
  return isShellInstance(node);
}

/** 人类用户状态投影：拟真模式逐末端求值；全知模式同一套求值自然恒空。 */
export function buildStatusProjection(truth: TruthStores, parsed: ParsedSys): StatusProjection {
  const states = truth.characters.all();
  const cids = Object.keys(states).sort();
  const playerCid = cids.find((cid) => states[cid]?.isPlayer === true) ?? null;
  if (playerCid === null) return { playerCid: null, denied: [] };

  const scope = actionReaderScope(truth, playerCid);
  // 开放类别集合 = 固定常量（与投影层 vars() 同口径）
  const categories = new Set<string>(TAG_CATEGORIES);
  const denied: string[] = [];

  /** 逐末端求值；background = 该子树整体处于后台（appearance=false 且非玩家自身）。 */
  const walk = (node: unknown, path: string, background: boolean): void => {
    if (isShell(node)) {
      const tags = background ? extendAllChains(node.tags, FAPPEAR_TAG) : node.tags;
      if (evaluateTagFilter({ content: node.value, tags }, scope).status === "fail") {
        denied.push(path);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`, background));
      return;
    }
    if (isPlainObject(node)) {
      for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`, background);
    }
  };

  const worldAttach = resolveAttachLayers(parsed.varsTags.world, parsed.template.world, { categories });
  walk(mergeAttachMounts(truth.world.world, worldAttach, "", parsed.template.world), "world", false);

  for (const cid of cids) {
    const attach = resolveAttachLayers(parsed.varsTags.character, parsed.template.character, {
      categories,
      ownerCid: cid,
    });
    const charTree = truth.characters.tree(cid);
    const tree = mergeAttachMounts(charTree, attach, "", parsed.template.character, [], {
      ownerRoot: charTree,
      worldRoot: truth.world.world,
    });
    walk(tree, `characters.${cid}`, states[cid]?.appearance === false && cid !== playerCid);
  }

  return { playerCid, denied: [...new Set(denied)].sort() };
}

/** 递归脱壳过滤：末端外壳通过 TAG 过滤才返回值深拷贝，否则返回哨兵剔除。 */
function filterVisibleNode(node: unknown, scope: ReturnType<typeof actionReaderScope>): unknown {
  if (isShell(node)) {
    return evaluateTagFilter({ content: node.value, tags: node.tags }, scope).status === "pass"
      ? structuredClone(node.value)
      : DENIED;
  }
  if (Array.isArray(node)) {
    const out: unknown[] = [];
    for (const item of node) {
      const filtered = filterVisibleNode(item, scope);
      if (filtered !== DENIED) out.push(filtered);
    }
    return out;
  }
  if (isPlainObject(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const filtered = filterVisibleNode(value, scope);
      if (filtered !== DENIED) out[key] = filtered;
    }
    return out;
  }
  return node;
}

/**
 * 构建通用角色可见脱壳上下文：
 * 仅合并并过滤 world 与该角色自身树，绝不暴露其他角色私有树或 sys。
 */
export function buildCharacterVisibleContext(
  truth: TruthStores,
  parsed: ParsedSys,
  cid: string,
): CharacterVisibleContext | null {
  if (truth.characters.all()[cid] === undefined) return null;

  const scope = actionReaderScope(truth, cid);
  const categories = new Set<string>(TAG_CATEGORIES);

  const worldAttach = resolveAttachLayers(parsed.varsTags.world, parsed.template.world, { categories });
  const mergedWorld = mergeAttachMounts(truth.world.world, worldAttach, "", parsed.template.world);
  const filteredWorld = filterVisibleNode(mergedWorld, scope);

  const selfAttach = resolveAttachLayers(parsed.varsTags.character, parsed.template.character, {
    categories,
    ownerCid: cid,
  });
  const charTree = truth.characters.tree(cid);
  const mergedSelf = mergeAttachMounts(charTree, selfAttach, "", parsed.template.character, [], {
    ownerRoot: charTree,
    worldRoot: truth.world.world,
  });
  const filteredSelf = filterVisibleNode(mergedSelf, scope);

  return {
    cid,
    world: isPlainObject(filteredWorld) ? filteredWorld : {},
    self: isPlainObject(filteredSelf) ? filteredSelf : {},
  };
}

/**
 * 按 contextPaths（"world" / "self" / "world.tasks" / "self.items" 等）从可见上下文中
 * 精确提取深拷贝切片，按原路径键返回对象；路径不存在或已被 TAG 过滤剔除则省略该键。
 */
export function sliceVisibleContext(
  ctx: CharacterVisibleContext,
  contextPaths: readonly string[],
): Record<string, unknown> {
  const slices: Record<string, unknown> = {};
  for (const rawPath of contextPaths) {
    if (typeof rawPath !== "string" || rawPath === "") continue;
    const segments = rawPath.split(".");
    const root = segments[0];
    if (root !== "world" && root !== "self") continue;
    let cursor: unknown = root === "world" ? ctx.world : ctx.self;
    let found = true;
    for (let index = 1; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (
        segment === "" ||
        typeof cursor !== "object" ||
        cursor === null ||
        !Object.prototype.hasOwnProperty.call(cursor, segment)
      ) {
        found = false;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    if (!found || cursor === undefined) continue;
    slices[rawPath] = structuredClone(cursor);
  }
  return slices;
}

/**
 * 构建面向前端界面事件的玩家可见脱壳上下文：
 * 委托通用角色可见上下文，仅合并并过滤 world 与玩家自身角色树，绝不暴露其他角色私有树或 sys。
 */
export function buildPlayerVisibleContext(truth: TruthStores, parsed: ParsedSys): PlayerVisibleContext {
  const states = truth.characters.all();
  const cids = Object.keys(states).sort();
  const playerCid = cids.find((cid) => states[cid]?.isPlayer === true) ?? null;
  if (playerCid === null) return { playerCid: null, world: {}, player: null };
  const visible = buildCharacterVisibleContext(truth, parsed, playerCid);
  return {
    playerCid,
    world: visible?.world ?? {},
    player: visible?.self ?? null,
  };
}
