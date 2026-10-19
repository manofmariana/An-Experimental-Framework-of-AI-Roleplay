/**
 * 世界变量树动作目录（world.actions）：结构化数组的读取、加载期校验与可见性求值。
 *
 * 目录 = world 变量树的约定子树：结构化数组，元素字段 id / name / description 都是
 * string 末端。目录条目与 actions.json 定义按 id 关联：
 * - 加载期（新档/续档/整代校验）：定义非空时目录必须存在、顺序读取 id/name/description
 *   非空字符串、id 唯一，且目录 id 集合与定义 id 集合完全一致（多/少都拒装）；
 *   定义为空时目录可缺省/为空。
 * - 可见性：元素 id 末端的 tags 是内容侧挂载；按读者（角色）有效 TAG 集求值，
 *   通过 = 该动作对该读者可见（可被选中、可被执行），不通过 = 看不到也不能用。
 *   读者上下文与投影层同口径：落盘 tags 池 ∪ 工具 AV 临时挂载 + 全知权重 + 开放类别
 *   实例集；condition 按该角色变量树求真（fail-closed）。
 *
 * 本模块只读真相（纯内存），不做 IO；执行期二次校验由动作结算层调用。
 */
import { evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import type { TagRegistry } from "../tags/registry.js";
import type { DeclNode, VarsTemplate } from "../vars/template.js";
import { readTerminal, type TagMount } from "../vars/tree.js";
import { parseSys } from "./sysStore.js";
import type { TruthStores } from "./stores.js";

/** 目录条目：动作定义 id 的关联键 + 展示字段 + 群体标志 + id 末端 TAG 挂载（可见性输入）。 */
export interface ActionCatalogEntry {
  id: string;
  name: string;
  description: string;
  /** false = 单体，true = 群体（与 actions.json 的 target 交叉校验）。 */
  group: boolean;
  tags: TagMount[];
}

/** 目录读取产物：按 id 映射 + 世界树顺序列表 + 原始键是否存在（交叉校验区分"缺省"与"空数组"）。 */
export interface ActionCatalog {
  entries: ReadonlyMap<string, ActionCatalogEntry>;
  list: readonly ActionCatalogEntry[];
  /** world 实例是否携带 actions 键。 */
  present: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyCatalog(present: boolean): ActionCatalog {
  return { entries: new Map(), list: [], present };
}

/**
 * 读取 world.actions 目录（按变量模板解析元素声明；实例少字段/类型不符即抛错）。
 * 目录键缺省 = 空目录（present=false）；模板未声明该子树但实例带了键 = 拒装。
 */
export function readActionCatalog(world: Record<string, unknown>, template: VarsTemplate): ActionCatalog {
  const raw = world["actions"];
  let decl: DeclNode;
  try {
    decl = template.resolve("world", "actions");
  } catch {
    if (raw === undefined) return emptyCatalog(false);
    throw new Error("world.actions 目录未在变量模板中声明");
  }
  if (raw === undefined) return emptyCatalog(false);
  if (decl.kind !== "array") {
    throw new Error("变量模板中的 world.actions 必须是结构化数组");
  }
  if (!Array.isArray(raw)) {
    throw new Error("world.actions 必须是数组");
  }

  const elementDecl = decl.element;
  const list: ActionCatalogEntry[] = [];
  const entries = new Map<string, ActionCatalogEntry>();
  for (const [index, element] of raw.entries()) {
    const at = `world.actions[${index}]`;
    if (!isPlainObject(element)) throw new Error(`${at} 必须是对象`);
    const id = readTerminal(element, elementDecl, "id");
    const name = readTerminal(element, elementDecl, "name");
    const description = readTerminal(element, elementDecl, "description");
    const group = readTerminal(element, elementDecl, "group");
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error(`${at} 的 id 必须是非空字符串`);
    }
    if (typeof name !== "string" || name.trim() === "") {
      throw new Error(`${at} 的 name 必须是非空字符串`);
    }
    if (typeof description !== "string" || description.trim() === "") {
      throw new Error(`${at} 的 description 必须是非空字符串`);
    }
    if (typeof group !== "boolean") {
      throw new Error(`${at} 的 group 必须是布尔（false = 单体，true = 群体）`);
    }
    if (entries.has(id)) throw new Error(`world.actions 目录 id 重复: ${id}`);
    const rawTags = readTerminal(element, elementDecl, "id.tags");
    const tags = Array.isArray(rawTags) ? (rawTags as TagMount[]) : [];
    const entry: ActionCatalogEntry = { id, name, description, group, tags: [...tags] };
    entries.set(id, entry);
    list.push(entry);
  }
  return { entries, list, present: true };
}

/**
 * 目录 × 定义加载期交叉校验：定义非空时目录必须存在且 id 集合完全一致；
 * 定义为空时目录可缺省/为空（有残留条目 = 不一致，拒装）。
 */
export function assertActionCatalogConsistency(
  definitions: Readonly<Record<string, { target: "single" | "group" }>>,
  catalog: ActionCatalog,
): void {
  const definitionIds = Object.keys(definitions);
  if (!catalog.present) {
    if (definitionIds.length > 0) {
      throw new Error("动作目录缺失：actions.json 非空时 world.actions 必须存在");
    }
    return;
  }
  if (definitionIds.length === 0 && catalog.list.length > 0) {
    throw new Error("动作目录与定义不一致：actions.json 为空但 world.actions 仍有条目");
  }
  const extra = catalog.list.map((entry) => entry.id).filter((id) => !Object.hasOwn(definitions, id));
  const missing = definitionIds.filter((id) => !catalog.entries.has(id));
  if (extra.length > 0 || missing.length > 0) {
    throw new Error(
      `动作目录与定义不一致：目录多出 [${extra.join(", ")}]，缺少 [${missing.join(", ")}]`,
    );
  }
  for (const [id, definition] of Object.entries(definitions)) {
    const entry = catalog.entries.get(id);
    if (entry === undefined) continue;
    const expectGroup = definition.target === "group";
    if (entry.group !== expectGroup) {
      throw new Error(
        `动作目录与定义不一致：${id} 的目录 group=${entry.group}，定义 target=${definition.target}`,
      );
    }
  }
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

/**
 * 按角色读者过滤 world.actions 目录，返回新的 world 视图（浅拷贝，不改入参）。
 * 供角色 activation 的 world_snapshot 使用：不可见条目整体从目录中移除，
 * 不进入提示词；其余 world 变量原样保留。无 actions 键 = 原样返回。
 */
export function filterActionCatalogForReader(
  world: Record<string, unknown>,
  template: VarsTemplate,
  truth: TruthStores,
  cid: string,
  registry: TagRegistry,
): Record<string, unknown> {
  const raw = world["actions"];
  if (!Array.isArray(raw)) return world;
  const catalog = readActionCatalog(world, template);
  const visible = new Set(
    catalog.list.filter((entry) => isActionVisibleTo(truth, cid, entry, registry)).map((entry) => entry.id),
  );
  return {
    ...world,
    actions: raw.filter((_element, index) => visible.has(catalog.list[index]!.id)),
  };
}
