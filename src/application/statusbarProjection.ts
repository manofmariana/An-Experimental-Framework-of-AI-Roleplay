/**
 * 人类用户状态投影（纯逻辑零 IO）：
 * 以玩家角色为读者对 world/characters 两棵变量树逐末端求值，产出「拟真模式下不可见」
 * 的末端绝对路径；前端只消费 denied 标志位，不移植 TAG 求值器。
 *
 * playerCid 由 isPlayer 末端显式定位（多个取 CID 字典序最小），一个都没有 = null
 * （拟真不可用，不回落 C0）。读者上下文与注入侧同口径（has_tag 池 + 工具 AV + 叙事
 * 全知权重 + cid/channel/location 实例 + condition varReader），两棵树读之前先做
 * vars-tags 附加层的读取期合并（cid 类按属主分发，自顶向下合并 tags 并剥离 detags）；
 * appearance=false 且非玩家自身的角色子树逐末端虚拟挂载 {fappear, 19 级}（与注入侧
 * 同规则，玩家自己的变量自豁免）。
 *
 * 不套用升级/余额的进度门控——那是 GM/正文的可见性，玩家自己的点数必须可见。
 * 全知恒空 = 权重 19 + 系统全知已覆盖全部非空组（含 20 级独占）：同一套求值自然零
 * denied，不需要第二套计算。
 */
import { evaluateTagFilter } from "../tags/evaluate.js";
import { FAPPEAR_LEVEL, FAPPEAR_TAG } from "../tags/registry.js";
import { actionReaderScope } from "../truth/actionCatalog.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import { resolveAttachLayers } from "../vars/template.js";
import {
  isShellInstance,
  mergeAttachMounts,
  type TagMount,
  type TerminalInstance,
} from "../vars/tree.js";

/** 人类用户状态投影：玩家 CID + 拟真模式下不可见的末端绝对路径。 */
export interface StatusProjection {
  /** isPlayer 角色 CID；null = 无玩家角色，拟真不可用 */
  playerCid: string | null;
  /** 拟真模式下不可见的末端绝对路径（排序去重）；全知模式恒空 */
  denied: string[];
}

/** 平面对象判定（容器 = plain object）。 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 末端外壳判定：键集 ⊆ {value, tags, detags, formula} 且含 value——initiative 等容器的
 * 子键名就是 value，只凭 value 键会把容器误判为末端（与注入侧挂载变换同判据）。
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

  const scope = actionReaderScope(truth, playerCid, parsed);
  const registry = parsed.tagRegistry;
  // 开放类别集合 = 注册表声明（与投影层 vars() 同口径）
  const categories = new Set(
    Object.values(registry).flatMap((entry) => (entry.category === undefined ? [] : [entry.category])),
  );
  const denied: string[] = [];

  /** 逐末端求值；background = 该子树整体处于后台（appearance=false 且非玩家自身）。 */
  const walk = (node: unknown, path: string, background: boolean): void => {
    if (isShell(node)) {
      const tags: readonly TagMount[] = background
        ? [...node.tags, { name: FAPPEAR_TAG, level: FAPPEAR_LEVEL }]
        : node.tags;
      if (evaluateTagFilter({ content: node.value, tags }, scope, registry).status === "fail") {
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
