/**
 * 世界变量树动作目录（world.actions）的读取与可见性求值。
 *
 * 目录 = world 变量树的约定子树：结构化数组，每个元素就是一份完整动作定义
 * （形状/语义见 truth/actionsStore.ts）。目录条目 = 元素读出的 id / name /
 * description / group 与 id 末端 TAG 挂载；定义与目录是同一份数据，不再做
 * "目录 id 集合 × 定义 id 集合" 的双源对拍。
 *
 * 可见性：元素 id 末端的 tags 是内容侧挂载；按读者（角色）有效 TAG 集求值，
 * 通过 = 该动作对该读者可见（可被选中、可被执行），不通过 = 看不到也不能用。
 * 读者上下文与投影层同口径：落盘 tags 池 ∪ 工具 AV 临时挂载 + 全知权重 + 开放类别
 * 实例集；condition 按该角色变量树求真（fail-closed）。
 *
 * 本模块只读真相（纯内存），不做 IO；执行期二次校验由动作结算层调用。
 */
import { evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import type { TagRegistry } from "../tags/registry.js";
import type { VarsTemplate } from "../vars/template.js";
import { readTerminal, type TagMount } from "../vars/tree.js";
import { compileWorldActions } from "./actionsStore.js";
import { parseSys } from "./sysStore.js";
import type { TruthStores } from "./stores.js";

/** 目录条目：动作定义的展示字段 + 群体标志 + id 末端 TAG 挂载（可见性输入）。 */
export interface ActionCatalogEntry {
  id: string;
  name: string;
  description: string;
  /** false = 单体，true = 群体（与同元素 target 一致，加载期由编译入口校验）。 */
  group: boolean;
  tags: TagMount[];
}

/** 目录读取产物：按 id 映射 + 世界树顺序列表 + 原始键是否存在。 */
export interface ActionCatalog {
  entries: ReadonlyMap<string, ActionCatalogEntry>;
  list: readonly ActionCatalogEntry[];
  /** world 实例是否携带 actions 键。 */
  present: boolean;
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
 * 有效 TAG 集 = 落盘 tags 池 ∪ 工具 AV 临时挂载（自身持频道或同地他者持频道）；
 * 全知权重 = omniscience 系统字段；开放类别实例集 = cid/channel/location；
 * condition 按该角色变量树求真（fail-closed）。
 */
export function actionReaderScope(truth: TruthStores, cid: string, parsed = parseSys(truth.sys.saveData())): ReaderScope {
  const state = truth.characters.get(cid);
  const all = Object.values(truth.characters.all());
  const tags = new Set(truth.characters.tagNames(cid));
  const holdsChannelToolAv =
    state.channel !== null ||
    all.some((other) => other.channel !== null && other.location.name === state.location.name);
  if (holdsChannelToolAv) {
    tags.add("A");
    tags.add("V");
  }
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
        return readTerminal(state.vars, parsed.template.character, path);
      } catch {
        return undefined;
      }
    },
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
