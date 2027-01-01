/**
 * 变量结构思维导图画布纯逻辑模型（零 DOM 零网络，node:test 可直接 import）。
 *
 * 声明树（var-decl-model）与 TAG 附加（vars-tags-model）共享同一份 template 工作副本：
 * 新增变量后无需刷新即可对新路径挂 TAG；删除变量节点时同步修剪 vars-tags 残留子树。
 * 入参在构造时深拷贝一次，调用方对象不被编辑波及。
 *
 * 编辑历史：每次数据变更前拍完整快照（模板 / TAG 附加 / 视图 / 选中 / 偏移 / 折叠），
 * 失败操作原子回滚且不入栈；撤销 / 重做在整次编辑内可用，保存只移动干净点而不清栈。
 *
 * 三视图图谱（buildGraph）：
 * - world / character：根 = 声明树根（作者节点 + 框架系统节点），TAG 附加直挂同名节点；
 * - types：虚拟根「自定义类型库」→ 各类型根 → 类型字段（该视图不挂 TAG）。
 *
 * 节点边框色分类（nodeTone，七类封闭集）：根 / 结构体 / 数组 / 键值字典 / 数值 /
 * 字符串 / 布尔。数组一律归「数组」一类（扁平列表 number_list / string_list /
 * tag_list / tag_content_list / tag_object_list / ability_list 与结构化数组同色，
 * 元素类型由 arrayElementKind 区分）；字典归「键值字典」
 * （元素类型由 mapElementKind 区分，封闭键表由 mapKeys 承载）；不可判别声明回退
 * 结构体色。每个节点带直观可读的 typeLabel（如 数组<数值> / 字典<resources>）。
 *
 * 排版 = 全层级递归分区多列网格：顶层按「自定义变量 / 系统变量 / 自定义类型」分区，
 * 任意展开的容器 / 数组 / 映射节点生成嵌套分区底板并递归排布子级——叶子与已折叠节点
 * 按数量自动多列排列（<= 2 ? 数量 : <= 9 ? 3 : 4 列），展开分支作为独立嵌套分区紧随
 * 其后。连线仅保留根节点到顶层分区的简洁主干。折叠节点隐藏其后代并携带隐藏计数；
 * 自由拖动叠加以视图分组的偏移量（storage 可注入并持久化，读写全程容错，自动整理
 * 一键清零）。
 *
 * 搜索按节点名 / 路径 / 类型标签 / 引用类型 / 字典键名 / TAG 名称不区分大小写匹配；
 * 视口变换 zoom 钳在 [0.35, 1.8]；未拿到舞台尺寸时回落到 panX/panY = 48、zoom = 1
 * 的默认视口。
 *
 * 节点编辑（只对作者节点开放，根 / 系统核心末端 / 系统沿途路径 / character 根保留
 * 声明除外）：系统核心末端与系统沿途节点始终完整呈现、只读不隐藏；系统沿途容器/数组
 * 自身不可删/改名/改型，但开放新增作者子节点（作者模板稀疏物化沿途壳）。
 * - renameNode：world / character 改名联动声明树与 vars-tags 同父子树迁移，types 视图
 *   改类型名（同步改写全部引用）或改类型字段名；偏移量与折叠态随节点 id 前缀迁移；
 * - inspectTypeChange / changeNodeType：改型前给出「子节点 / 从动公式 / TAG 附加」的
 *   清空预警；改型时先摘掉会被新声明形态作废的 TAG 附加，再按新形态回挂本节点条目；
 * - updateMapKeys：字典封闭键表编辑（空 = 开放动态任意键）；
 * - setArrayOptions：结构化数组的分类（category）与容量（maxItems + overflow 成对）编辑
 *   （分类仅限世界 / 角色根内非嵌套数组，类型内只开放容量）；
 * - addChild / changeNodeType 共用统一规格（数组 + 元素类别、字典 + 元素类别 + keys），
 *   同时直接兼容底层 AddSpec（number_list / string_list / tag_list / array / arrayInline /
 *   map / mapInline）。
 */

import { createVarDeclModel, isPlainObject } from "./var-decl-model.js";
import { createVarsTagsModel } from "./vars-tags-model.js";

/** 画布三视图（顺序即顶栏分段控件顺序）。 */
export const CANVAS_VIEWS = [
  { id: "world", label: "世界变量" },
  { id: "character", label: "角色模板" },
  { id: "types", label: "自定义类型" },
];

/** 节点类型边框色封闭集（对应 tokens 的七条 --of-vc-node-* 令牌）。 */
export const NODE_TONES = ["root", "container", "array", "map", "number", "string", "boolean"];

/** 节点类型中文名（画布左下角图例与节点旁浮层徽章共用）。 */
export const NODE_TONE_LABELS = {
  root: "根",
  container: "结构体",
  array: "数组",
  map: "键值字典",
  number: "数值",
  string: "字符串",
  boolean: "布尔",
};

/** 视图 → 根节点呈现名。 */
const VIEW_ROOT_LABELS = { world: "世界变量", character: "角色模板", types: "自定义类型库" };

/** character 根保留声明名（服务端模板契约必需，前端一律禁止改名/改型）。 */
const CHARACTER_RESERVED_NAMES = new Set(["attachtags", "has_tag"]);

/** 扁平列表 valueType → 数组元素类别（画布上与其他数组统一归「数组」色）。 */
const LIST_ELEMENT_KINDS = {
  number_list: "number",
  string_list: "string",
  tag_list: "tag",
  tag_content_list: "tag_content",
  tag_object_list: "tag_object",
  ability_list: "ability",
};

/** 数组元素类别 → 可读短名（type 用引用类型名，inline 单独成词）。 */
const ARRAY_ELEMENT_LABELS = {
  number: "数值",
  string: "字符串",
  tag: "TAG",
  tag_content: "TAG(内容)",
  tag_object: "TAG(对象)",
  ability: "行动能力",
};

/** 元素类别（统一 UI 规格）→ 扁平列表 valueType。 */
const LIST_VALUE_TYPES = {
  number: "number_list",
  string: "string_list",
  tag: "tag_list",
  tag_content: "tag_content_list",
  tag_object: "tag_object_list",
  ability: "ability_list",
};

// ---- 排版与视口常量 ---------------------------------------------------------

/** 节点卡片宽度（固定列宽，思维导图左→右推进）。 */
const NODE_WIDTH = 236;
/** 卡片基础高（名称行 + 内边距）。 */
const NODE_HEIGHT_BASE = 68;
/** 公式简览行附加高。 */
const NODE_HEIGHT_FORMULA = 20;
/** TAG 胶囊行附加高。 */
const NODE_HEIGHT_TAGS = 26;
/** 字典预设键胶囊预览行附加高（有封闭键表时多一行）。 */
const NODE_HEIGHT_MAP_KEYS = 22;
/** 水平层间距。 */
const H_GAP = 72;
/** 分区矩阵布局常量：分组容器内边距、标题栏高、多列网格间距与分组间距。 */
const GROUP_PAD_X = 18;
const GROUP_PAD_BOTTOM = 16;
const GROUP_HEADER_H = 42;
const GROUP_GAP = 22;
const GROUP_SECTION_GAP = 18;
const NESTED_PAD_X = 14;
const NESTED_PAD_TOP = 12;
const NESTED_PAD_BOTTOM = 14;
const NESTED_HEAD_GAP = 14;
const NESTED_GAP = 16;
const NESTED_META_RESERVE = 56;
const GRID_COL_GAP = 16;
const GRID_ROW_GAP = 14;
const GROUP_MIN_W = NODE_WIDTH + GROUP_PAD_X * 2;
const NESTED_GROUP_MARKER = ":group:node:";
/** 自适应视图的内容内边距。 */
const FIT_PAD = 48;
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 1.8;
const DEFAULT_VIEWPORT = { panX: 48, panY: 48, zoom: 1 };

// ---- 小工具 -----------------------------------------------------------------

/** 有限数兜底。 */
function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** zoom 钳制（非法值按默认视口）。 */
function clampZoom(zoom) {
  const value = typeof zoom === "number" && Number.isFinite(zoom) ? zoom : DEFAULT_VIEWPORT.zoom;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

/** JSON 深拷贝（非 JSON 值按原样返回）。 */
function cloneJson(value) {
  if (value === undefined || value === null) return value ?? null;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/** bind 值是否为数值规则扫描绑定（只读判别，不校验内部形状）。 */
function isScanBindValue(value) {
  return isPlainObject(value) && Object.hasOwn(value, "scan");
}

/** formula 结构化视图 → 可读文本（卡片公式简览）。 */
function formulaLabel(formula) {
  if (formula === null || formula === undefined) return "";
  if (formula.kind === "expr") {
    const binds = Object.entries(formula.binds ?? {})
      .map(([ident, path]) => `${ident}=${isScanBindValue(path) ? `scan(${path.scan.pattern})` : path}`)
      .join("，");
    return `ƒ ${formula.expr}${binds === "" ? "" : `（${binds}）`}`;
  }
  if (formula.kind === "get_buffs") {
    return `ƒ get_buffs(${formula.base}${formula.target === null || formula.target === undefined ? "" : `, ${formula.target}`})`;
  }
  if (formula.kind === "dice_sum") {
    const paths = Array.isArray(formula.paths) ? formula.paths.join(", ") : "";
    const filter = formula.filterField ? `, ${formula.filterField}=${formula.filterValue ?? "*"}` : "";
    return `ƒ dice_sum(${paths}${filter})`;
  }
  const parts = [];
  if (formula.hasAttach === true) parts.push(`union_attach(${formula.paths.join(", ")})`);
  if (formula.sys?.cid === true) parts.push("get_cid()");
  if (formula.sys?.location === true) parts.push("get_location()");
  if (formula.sys?.channel === true) parts.push("get_channel()");
  const base = parts.join(" + ");
  const bans = Array.isArray(formula.bans) ? formula.bans : [];
  if (bans.length === 0) return `ƒ ${base}`;
  return `ƒ ${base === "" ? "" : `${base} \\ `}ban(${bans.join(", ")})`;
}

/** 数值路由规则数组 → 卡片简览文本（无规则 = ""）。 */
function routingLabel(routing) {
  if (!Array.isArray(routing) || routing.length === 0) return "";
  const targets = routing.map((rule) => `→${rule.target}`).join("，");
  return `路由(${routing.length}): ${targets}`;
}

/** 标量 valueType → nodeTone（未知回退结构体色）。 */
function toneOfValueType(valueType) {
  return valueType === "number" || valueType === "string" || valueType === "boolean" ? valueType : "container";
}

/** 扁平列表 valueType → 数组元素类别（非扁平列表 = null）。 */
function listElementKindOf(valueType) {
  return typeof valueType === "string" && Object.hasOwn(LIST_ELEMENT_KINDS, valueType)
    ? LIST_ELEMENT_KINDS[valueType]
    : null;
}

/** 数组节点可读类型标签（数组<数值> / 数组<item> / 数组<内联>）。 */
function arrayTypeLabel(elementKind, elementType) {
  if (elementKind === "type") return `数组<${elementType ?? "?"}>`;
  if (elementKind === "inline") return "数组<内联>";
  return `数组<${ARRAY_ELEMENT_LABELS[elementKind] ?? "?"}>`;
}

/** 字典节点可读类型标签（字典<resources> / 字典<内联>）。 */
function mapTypeLabel(elementKind, elementType) {
  return elementKind === "inline" ? "字典<内联>" : `字典<${elementType ?? "?"}>`;
}

/** 节点内联数组元素内部的路径（TAG 附加不覆盖，禁止挂载）。 */
function isElementPath(path) {
  return typeof path === "string" && path.includes("[*]");
}

/** 单个可见节点是否命中搜索词（名称 / 路径 / 类型标签 / 引用类型 / 预设键 / 路由目标 / TAG 名）。 */
function matchesQuery(node, query) {
  const fields = [node.key, node.label, node.path, node.valueType, node.elementType, node.typeLabel, node.routingText];
  if (Array.isArray(node.mapKeys)) for (const key of node.mapKeys) fields.push(key);
  if (Array.isArray(node.routing)) {
    for (const rule of node.routing) {
      if (typeof rule?.target === "string") fields.push(rule.target);
      if (typeof rule?.threshold === "string") fields.push(rule.threshold);
    }
  }
  for (const chain of node.tags) {
    if (!Array.isArray(chain)) continue;
    for (const entry of chain) {
      if (typeof entry === "string") fields.push(entry);
      else if (entry !== null && typeof entry === "object" && typeof entry.category === "string") {
        fields.push(entry.category);
      }
    }
  }
  for (const entry of node.detags) {
    if (typeof entry === "string") fields.push(entry);
  }
  for (const field of fields) {
    if (typeof field === "string" && field.toLowerCase().includes(query)) return true;
  }
  return false;
}

/**
 * 返回画布节点在运行时路径体系中的完整路径（供一键复制与提示展示）：
 * - world：根返回 "world"，其余返回 "world.<node.path>"；
 * - character：根返回 "characters[*]"，其余返回 "characters[*].<node.path>"；
 * - types：类型库虚拟根返回 ""（不可复制），类型定义节点返回类型名，
 *   类型内部字段返回类型内相对路径（buildTypesView 下 node.path 本身已不含首段类型名，
 *   可直接用于类型内公式或数值路由）。
 */
export function fullPathOfCanvasNode(view, node) {
  if (node === null || node === undefined || typeof node !== "object") return "";
  const activeView = typeof view === "string" && view !== "" ? view : typeof node.view === "string" ? node.view : "";
  const rawPath = typeof node.path === "string" ? node.path.trim() : "";

  if (activeView === "world") {
    if (node.kind === "root" || rawPath === "") return "world";
    return `world.${rawPath}`;
  }
  if (activeView === "character") {
    if (node.kind === "root" || rawPath === "") return "characters[*]";
    return `characters[*].${rawPath}`;
  }
  if (activeView === "types") {
    if (node.kind === "root" || rawPath === "") return "";
    if (node.kind === "typeRoot") {
      if (rawPath !== "") return rawPath;
      if (typeof node.typeName === "string" && node.typeName !== "") return node.typeName;
      return typeof node.key === "string" ? node.key : "";
    }
    return rawPath;
  }
  return rawPath;
}

/**
 * 返回画布节点的可复制路径集合：
 * - path：主路径（types 视图内部字段为类型内相对路径，isTypeRelative = true）；
 * - keyPaths：字典节点带非空预设键表时，附加各具体键的完整路径列表。
 */
export function copyablePathsOfCanvasNode(view, node) {
  if (node === null || node === undefined || typeof node !== "object") {
    return { path: "", isTypeRelative: false, keyPaths: [] };
  }
  const activeView = typeof view === "string" && view !== "" ? view : typeof node.view === "string" ? node.view : "";
  const path = fullPathOfCanvasNode(activeView, node);
  if (path === "") return { path: "", isTypeRelative: false, keyPaths: [] };

  const isTypeRelative = activeView === "types" && node.kind !== "typeRoot";
  const isMapNode =
    node.kind === "declMap" ||
    node.kind === "typeDeclMap" ||
    node.kind === "map" ||
    node.nodeTone === "map" ||
    (node.mapElementKind !== null && node.mapElementKind !== undefined);
  const rawKeys = Array.isArray(node.mapKeys) ? node.mapKeys : Array.isArray(node.keys) ? node.keys : [];
  const keys = rawKeys.filter((k) => typeof k === "string" && k !== "");
  const keyPaths = isMapNode && keys.length > 0 ? keys.map((key) => ({ key, path: `${path}.${key}` })) : [];

  return { path, isTypeRelative, keyPaths };
}

// ---------------------------------------------------------------------------
// 模型工厂
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {object} deps.template vars-template 原始声明树（构造时深拷贝，编辑只落内部副本）
 * @param {object} [deps.varsTags] vars-tags 原始附加文件（同样深拷贝）
 * @param {object} [deps.framework] GET /api/framework 载荷（框架声明显示注入，只读）
 * @param {object|null} [deps.storage] 偏移量持久化桩（缺省 globalThis.localStorage）
 * @param {string} [deps.storageKey] 偏移量持久化键（缺省不持久化）
 */
export function createVarCanvasModel({
  template,
  varsTags,
  framework,
  storage,
  storageKey,
  defaultCollapseSecondLevel = false,
}) {
  if (!isPlainObject(template)) throw new Error("变量模板须为对象");
  let templateWork = cloneJson(template);
  let varsTagsWork = isPlainObject(varsTags) ? cloneJson(varsTags) : {};
  /** 框架声明只读注入：深拷贝一次供每次快照重建子模型复用（空 = 不注入）。 */
  const frameworkWork = isPlainObject(framework) && Object.keys(framework).length > 0 ? cloneJson(framework) : undefined;

  // 两个子模型共享同一份模板工作副本：结构编辑立刻对 TAG 附加可见
  let declModel = createVarDeclModel({ template: templateWork, framework: frameworkWork });
  let tagsModel = createVarsTagsModel({ template: templateWork, varsTags: varsTagsWork, framework: frameworkWork });

  let store = null;
  try {
    store = storage ?? globalThis.localStorage ?? null;
  } catch {
    store = null; // 存储不可用：偏移量仅本次页内有效
  }
  const persistKey = typeof storageKey === "string" && storageKey !== "" ? storageKey : "";

  // ---- 页内状态 -------------------------------------------------------------

  let view = "world";
  let selectedId = `${view}:`;
  let searchQuery = "";
  let dirty = false;
  let lastGraph = null;
  /** view → 折叠的一级分组 id 集合（默认全展开，系统节点完整可见）。 */
  const collapsedGroupsByView = new Map();
  /** 历史快照上限（含初始快照）。 */
  const HISTORY_LIMIT = 100;
  /** 数据快照栈（下标 0 = 初始状态），用于整次编辑内的撤销 / 重做。 */
  let history = [];
  let historyIndex = 0;
  /** 最近一次保存对应的快照下标（-1 = 保存点已不在栈中）。 */
  let savedIndex = 0;
  let historyRev = 0;
  /** view → 折叠节点 id 集合。 */
  const collapsedByView = new Map();
  /** view → (nodeId → {dx, dy}) 自由拖动偏移。 */
  const offsetsByView = new Map();
  /** view → 视口变换。 */
  const viewportsByView = new Map();
  const listeners = new Set();

  let storedCache = null;

  /** storage 里的偏移表（首读缓存；读写全程容错）。 */
  function storedOffsets() {
    if (storedCache !== null) return storedCache;
    let parsed = {};
    if (persistKey !== "") {
      try {
        const raw = store?.getItem?.(persistKey);
        if (typeof raw === "string" && raw !== "") {
          const value = JSON.parse(raw);
          if (isPlainObject(value)) parsed = value;
        }
      } catch {
        parsed = {};
      }
    }
    storedCache = parsed;
    return parsed;
  }

  function writeStoredOffsets() {
    if (persistKey === "") return;
    try {
      // 以已存表为底：尚未加载过的视图偏移原样保留
      const payload = { ...storedOffsets() };
      delete payload.__layoutMode;
      for (const [viewId, map] of offsetsByView) {
        const rows = {};
        for (const [id, off] of map) rows[id] = { dx: off.dx, dy: off.dy };
        payload[viewId] = rows;
      }
      store?.setItem?.(persistKey, JSON.stringify(payload));
      storedCache = payload;
    } catch {
      /* 存储不可写：偏移量仅本次页内有效 */
    }
  }

  function collapsedGroupsSet(viewId) {
    let set = collapsedGroupsByView.get(viewId);
    if (set === undefined) {
      set = new Set();
      collapsedGroupsByView.set(viewId, set);
    }
    return set;
  }

  function offsetsOf(viewId) {
    let map = offsetsByView.get(viewId);
    if (map !== undefined) return map;
    map = new Map();
    const stored = storedOffsets();
    const rows = isPlainObject(stored[viewId]) ? stored[viewId] : {};
    for (const [id, off] of Object.entries(rows)) {
      if (!isPlainObject(off)) continue;
      const dx = finiteOr(off.dx, 0);
      const dy = finiteOr(off.dy, 0);
      if (dx !== 0 || dy !== 0) map.set(id, { dx, dy });
    }
    offsetsByView.set(viewId, map);
    return map;
  }

  function collapsedSet(viewId) {
    let set = collapsedByView.get(viewId);
    if (set === undefined) {
      set = new Set();
      collapsedByView.set(viewId, set);
    }
    return set;
  }

  function viewportOf(viewId) {
    let vp = viewportsByView.get(viewId);
    if (vp === undefined) {
      vp = { ...DEFAULT_VIEWPORT };
      viewportsByView.set(viewId, vp);
    }
    return vp;
  }

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* 订阅者异常不影响模型状态 */
      }
    }
  }

  // ---- 历史快照（整次编辑内撤销 / 重做） -------------------------------------

  /** 偏移量快照：view → nodeId → {dx, dy}（普通对象，便于深拷贝与恢复）。 */
  function snapshotOffsets() {
    const out = {};
    for (const [viewId, map] of offsetsByView) {
      const rows = {};
      for (const [id, off] of map) rows[id] = { dx: off.dx, dy: off.dy };
      out[viewId] = rows;
    }
    return out;
  }

  /** 折叠态快照：view → 折叠节点 id 数组。 */
  function snapshotCollapsed() {
    const out = {};
    for (const [viewId, set] of collapsedByView) out[viewId] = [...set];
    return out;
  }

  /** 拍当前完整快照：模板 / TAG 附加深拷贝，视图、选中、偏移与折叠态一并记录。 */
  function takeSnapshot() {
    return {
      template: cloneJson(templateWork),
      varsTags: cloneJson(varsTagsWork),
      view,
      selectedId,
      offsets: snapshotOffsets(),
      collapsed: snapshotCollapsed(),
    };
  }

  /** 原地恢复到某份快照：重建两个子模型与工作副本，恢复视图 / 选中 / 偏移 / 折叠。 */
  function restoreSnapshot(snap) {
    templateWork = cloneJson(snap.template) ?? {};
    varsTagsWork = cloneJson(snap.varsTags) ?? {};
    declModel = createVarDeclModel({ template: templateWork, framework: frameworkWork });
    tagsModel = createVarsTagsModel({ template: templateWork, varsTags: varsTagsWork, framework: frameworkWork });
    view = snap.view;
    selectedId = snap.selectedId;
    offsetsByView.clear();
    for (const [viewId, rows] of Object.entries(snap.offsets ?? {})) {
      const map = new Map();
      if (isPlainObject(rows)) {
        for (const [id, off] of Object.entries(rows)) {
          if (!isPlainObject(off)) continue;
          map.set(id, { dx: finiteOr(off.dx, 0), dy: finiteOr(off.dy, 0) });
        }
      }
      offsetsByView.set(viewId, map);
    }
    collapsedByView.clear();
    for (const [viewId, ids] of Object.entries(snap.collapsed ?? {})) {
      const set = new Set();
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") set.add(id);
      collapsedByView.set(viewId, set);
    }
    writeStoredOffsets();
    lastGraph = null;
  }

  /** 变更后入栈：截断重做分支、维护保存点下标与上限，并重算脏态。 */
  function commitSnapshot(snap) {
    history.length = historyIndex + 1;
    if (savedIndex > historyIndex) savedIndex = -1;
    history.push(snap);
    while (history.length > HISTORY_LIMIT) {
      history.shift();
      savedIndex = savedIndex - 1;
      if (savedIndex < 0) savedIndex = -1;
    }
    historyIndex = history.length - 1;
    historyRev += 1;
    dirty = historyIndex !== savedIndex;
  }

  /**
   * 统一事务助手：执行前拍快照；失败原子回滚到执行前状态且不入栈；成功且数据确
   * 有变化才入栈（如改名同名直接返回不产生历史步），随后通知订阅者重绘。
   */
  function transact(action) {
    const before = takeSnapshot();
    let result;
    try {
      result = action();
    } catch (err) {
      restoreSnapshot(before);
      dirty = historyIndex !== savedIndex;
      throw err;
    }
    const after = takeSnapshot();
    const changed =
      JSON.stringify(after.template) !== JSON.stringify(before.template) ||
      JSON.stringify(after.varsTags) !== JSON.stringify(before.varsTags);
    if (!changed) return result;
    commitSnapshot(after);
    lastGraph = null;
    notify();
    return result;
  }

  // 初始快照：撤销回到这里即回到进入页面时的结构，脏态随之归零
  history = [takeSnapshot()];

  // ---- 节点构造 -------------------------------------------------------------

  /** 节点骨架：字段全量填默认值，构造处只覆盖差异（字段形状对编辑器稳定）。 */
  function makeNode(fields) {
    return {
      id: "",
      view,
      key: "",
      label: "",
      path: "",
      depth: 0,
      kind: "unknown",
      nodeTone: "container",
      typeLabel: "结构体",
      parentId: null,
      system: false,
      /** 系统核心末端（框架树上的末端；只读锁）。 */
      systemTerminal: false,
      /** 系统沿途容器/数组（自身不可删/改名/改型，可新增作者子节点）。 */
      systemPath: false,
      root: null,
      typeName: null,
      valueType: null,
      elementType: null,
      /** 数组元素类别：number / string / tag / type / inline（非数组 = null）。 */
      arrayElementKind: null,
      /** 字典元素类别：type / inline（非字典 = null）。 */
      mapElementKind: null,
      /** 字典封闭键表（声明序；开放动态键 = null）。 */
      mapKeys: null,
      /** 必须有（required 声明；仅底层声明信息，画布不提供切换入口）。 */
      required: false,
      /** 次级单位子集标记（仅 character 根作者节点可切换）。 */
      secondary: false,
      /** 可切换 secondary 标记（character 视图非系统节点）。 */
      canToggleSecondary: false,
      /** 结构化数组注册为分类（category）。 */
      arrayCategory: false,
      /** 结构化数组容量上限（null = 不限）。 */
      arrayMaxItems: null,
      /** 结构化数组容量溢出策略（null = 未声明容量）。 */
      arrayOverflow: null,
      /** 可编辑数组分类与容量（结构化数组节点且非系统）。 */
      canEditArrayOptions: false,
      /** 可切换分类（根内非嵌套结构化数组）。 */
      canToggleArrayCategory: false,
      jumpType: null,
      derived: false,
      formula: null,
      formulaText: "",
      routing: [],
      routingText: "",
      tags: [],
      detags: [],
      hasLegacyChildren: false,
      canDelete: false,
      canAddChild: false,
      canAddType: false,
      canAttachTags: false,
      canRename: false,
      canChangeType: false,
      addPath: null,
      children: [],
      visibleChildren: [],
      totalChildrenCount: 0,
      descendantCount: 0,
      hiddenDescendantCount: 0,
      collapsed: false,
      visible: true,
      width: NODE_WIDTH,
      height: NODE_HEIGHT_BASE,
      baseX: 0,
      baseY: 0,
      dx: 0,
      dy: 0,
      x: 0,
      y: 0,
      subtreeHeight: NODE_HEIGHT_BASE,
      ...fields,
    };
  }

  /** 节点可读类型标签（浮层徽章与卡片徽章共用）。 */
  function labelOfNode(node) {
    if (node.kind === "root") return "根";
    if (node.kind === "typeRoot") return "类型";
    if (node.arrayElementKind !== null) return arrayTypeLabel(node.arrayElementKind, node.elementType);
    if (node.mapElementKind !== null) return mapTypeLabel(node.mapElementKind, node.elementType);
    if (node.nodeTone === "number") return "数值";
    if (node.nodeTone === "string") return "字符串";
    if (node.nodeTone === "boolean") return "布尔";
    if (node.nodeTone === "container") return "结构体";
    return "未识别";
  }

  /** 收尾：类型标签与高度估算（公式简览 / 路由简览 / 分类与容量行 / TAG 胶囊行 / 字典预设键预览行各占一行高）。 */
  function finishNode(node) {
    node.formulaText = node.formula !== null ? formulaLabel(node.formula) : "";
    node.routingText = Array.isArray(node.routing) && node.routing.length > 0 ? routingLabel(node.routing) : "";
    node.typeLabel = labelOfNode(node);
    node.height =
      NODE_HEIGHT_BASE +
      (node.formulaText !== "" ? NODE_HEIGHT_FORMULA : 0) +
      (node.routingText !== "" ? NODE_HEIGHT_FORMULA : 0) +
      (node.tags.length > 0 ? NODE_HEIGHT_TAGS : 0) +
      (node.detags.length > 0 ? NODE_HEIGHT_TAGS : 0) +
      (Array.isArray(node.mapKeys) && node.mapKeys.length > 0 ? NODE_HEIGHT_MAP_KEYS : 0) +
      (node.arrayCategory === true || node.arrayMaxItems !== null ? NODE_HEIGHT_FORMULA : 0);
    node.width = NODE_WIDTH;
    node.subtreeHeight = node.height;
    return node;
  }

  /** TAG 附加视图 → path → 附加节点索引（含根节点自身条目单列）。 */
  function tagsIndexOf(viewId) {
    if (viewId !== "world" && viewId !== "character") return { index: new Map(), rootEntries: [], rootDetags: [] };
    const tagsView = tagsModel.buildRootView(viewId);
    const index = new Map();
    const visit = (node) => {
      if (node !== null && typeof node === "object" && typeof node.path === "string") index.set(node.path, node);
      if (Array.isArray(node?.children)) for (const child of node.children) visit(child);
    };
    for (const child of tagsView.children) visit(child);
    return {
      index,
      rootEntries: Array.isArray(tagsView.rootEntries) ? tagsView.rootEntries : [],
      rootDetags: Array.isArray(tagsView.rootDetags) ? tagsView.rootDetags : [],
    };
  }

  /** 声明树视图节点 → 画布节点（world / character；TAG 附加直挂同名节点）。 */
  function cloneAttachChains(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((chain) => Array.isArray(chain))
      .map((chain) => chain.map((entry) => (typeof entry === "string" ? entry : { ...entry })));
  }
  function declCanvasNode(viewId, declNode, parentId, depth, tagsIndex) {
    const path = typeof declNode.path === "string" ? declNode.path : "";
    const tagNode = tagsIndex.get(path) ?? null;
    const tags = tagNode !== null ? cloneAttachChains(tagNode.entries) : [];
    const detags = tagNode !== null && Array.isArray(tagNode.detags) ? [...tagNode.detags] : [];
    const hasLegacyChildren = tagNode !== null && tagNode.hasLegacyChildren === true;
    // systemTerminal = 系统核心末端（只读锁）；systemPath = 系统沿途容器/数组（可扩展）
    const systemTerminal = declNode.systemTerminal === true;
    const systemPath = declNode.systemPath === true;
    const system = systemTerminal;
    const locked = systemTerminal || systemPath;
    const key = typeof declNode.key === "string" ? declNode.key : path;
    // 系统末端、系统沿途路径、character 根保留声明一律禁改名/改型（作者节点与内联元素字段开放）
    const editable = !locked && !(viewId === "character" && depth === 1 && CHARACTER_RESERVED_NAMES.has(key));
    const common = {
      id: `${viewId}:${path}`,
      view: viewId,
      key,
      label: key,
      path,
      depth,
      parentId,
      system,
      systemTerminal,
      systemPath,
      root: viewId,
      tags,
      detags,
      hasLegacyChildren,
      required: declNode.required === true,
      secondary: declNode.secondary === true,
      canToggleSecondary: viewId === "character" && !locked,
      canAttachTags: true,
      canRename: editable,
      canChangeType: editable,
    };

    switch (declNode.kind) {
      case "declTerminal": {
        const valueType = typeof declNode.valueType === "string" ? declNode.valueType : null;
        const listKind = listElementKindOf(valueType);
        return finishNode(
          makeNode({
            ...common,
            kind: "declTerminal",
            nodeTone: listKind === null ? toneOfValueType(valueType) : "array",
            valueType,
            arrayElementKind: listKind,
            derived: declNode.derived === true,
            formula: declNode.formula ?? null,
            routing: Array.isArray(declNode.routing) ? declNode.routing.map((rule) => ({ ...rule })) : [],
            canDelete: declNode.canDelete === true && !locked,
          }),
        );
      }
      case "declArray": {
        const elementType = typeof declNode.elementType === "string" ? declNode.elementType : null;
        const inline = elementType === null;
        return finishNode(
          makeNode({
            ...common,
            kind: "declArray",
            nodeTone: "array",
            elementType,
            arrayElementKind: inline ? "inline" : "type",
            arrayCategory: declNode.category === true,
            arrayMaxItems: typeof declNode.maxItems === "number" ? declNode.maxItems : null,
            arrayOverflow: typeof declNode.overflow === "string" ? declNode.overflow : null,
            canEditArrayOptions: !locked,
            canToggleArrayCategory: !locked && !isElementPath(path),
            jumpType: elementType,
            canDelete: declNode.canDelete === true && !locked,
            canAddChild: inline && !systemTerminal,
            addPath: inline ? `${path}[*]` : null,
          }),
        );
      }
      case "declMap": {
        const elementType = typeof declNode.elementType === "string" ? declNode.elementType : null;
        const inline = elementType === null;
        return finishNode(
          makeNode({
            ...common,
            kind: "declMap",
            nodeTone: "map",
            elementType,
            mapElementKind: inline ? "inline" : "type",
            mapKeys: Array.isArray(declNode.keys) && declNode.keys.length > 0 ? [...declNode.keys] : null,
            jumpType: elementType,
            canDelete: declNode.canDelete === true && !locked,
            canAddChild: inline && !systemTerminal,
            addPath: inline ? `${path}[*]` : null,
          }),
        );
      }
      case "declContainer":
        return finishNode(
          makeNode({
            ...common,
            kind: "declContainer",
            nodeTone: "container",
            canDelete: declNode.canDelete === true && !locked,
            canAddChild: !systemTerminal,
            addPath: path,
          }),
        );
      default:
        return finishNode(
          makeNode({
            ...common,
            kind: "unknown",
            label: typeof declNode.display === "string" ? declNode.display : path,
            canRename: false,
            canChangeType: false,
          }),
        );
    }
  }

  /** world / character 视图：根节点 + 作者/框架声明子树。 */
  function buildRootTree(viewId) {
    const { index, rootEntries, rootDetags } = tagsIndexOf(viewId);
    const root = finishNode(
      makeNode({
        id: `${viewId}:`,
        view: viewId,
        key: viewId,
        label: VIEW_ROOT_LABELS[viewId],
        path: "",
        depth: 0,
        kind: "root",
        nodeTone: "root",
        root: viewId,
        tags: cloneAttachChains(rootEntries),
        detags: [...rootDetags],
        canAddChild: true,
        canAttachTags: true,
        addPath: "",
      }),
    );
    const convert = (declNode, parentId, depth) => {
      const node = declCanvasNode(viewId, declNode, parentId, depth, index);
      const kids = Array.isArray(declNode.children) ? declNode.children : [];
      node.children = kids.map((child) => convert(child, node.id, depth + 1));
      return node;
    };
    const declView = declModel.buildRootView(viewId);
    const kids = Array.isArray(declView.children) ? declView.children : [];
    root.children = kids.map((child) => convert(child, root.id, 1));
    return root;
  }

  /** types 视图内的类型字段节点（路径以类型根为基准）。 */
  function typeFieldNode(typeName, declNode, parentId, depth) {
    const path = typeof declNode.path === "string" ? declNode.path : "";
    const common = {
      id: `types:${typeName}:${path}`,
      view: "types",
      key: typeof declNode.key === "string" ? declNode.key : path,
      label: typeof declNode.key === "string" ? declNode.key : path,
      path,
      depth,
      parentId,
      typeName,
      required: declNode.required === true,
      canAttachTags: false,
      canDelete: true,
      canRename: true,
      canChangeType: true,
    };

    if (declNode.kind === "typeDeclTerminal") {
      const valueType = typeof declNode.valueType === "string" ? declNode.valueType : null;
      const listKind = listElementKindOf(valueType);
      return finishNode(
        makeNode({
          ...common,
          kind: "typeDeclTerminal",
          nodeTone: listKind === null ? toneOfValueType(valueType) : "array",
          valueType,
          arrayElementKind: listKind,
          derived: declNode.derived === true,
          formula: declNode.formula ?? null,
          routing: Array.isArray(declNode.routing) ? declNode.routing.map((rule) => ({ ...rule })) : [],
        }),
      );
    }
    if (declNode.kind === "typeDeclArray") {
      const elementType = typeof declNode.elementType === "string" ? declNode.elementType : null;
      const inline = elementType === null;
      return finishNode(
        makeNode({
          ...common,
          kind: "typeDeclArray",
          nodeTone: "array",
          elementType,
          arrayElementKind: inline ? "inline" : "type",
          arrayCategory: declNode.category === true,
          arrayMaxItems: typeof declNode.maxItems === "number" ? declNode.maxItems : null,
          arrayOverflow: typeof declNode.overflow === "string" ? declNode.overflow : null,
          canEditArrayOptions: true,
          canToggleArrayCategory: false,
          jumpType: elementType,
          canAddChild: inline,
          addPath: inline ? `${path}[*]` : null,
        }),
      );
    }
    if (declNode.kind === "typeDeclMap") {
      const elementType = typeof declNode.elementType === "string" ? declNode.elementType : null;
      const inline = elementType === null;
      return finishNode(
        makeNode({
          ...common,
          kind: "typeDeclMap",
          nodeTone: "map",
          elementType,
          mapElementKind: inline ? "inline" : "type",
          mapKeys: Array.isArray(declNode.keys) && declNode.keys.length > 0 ? [...declNode.keys] : null,
          jumpType: elementType,
          canAddChild: inline,
          addPath: inline ? `${path}[*]` : null,
        }),
      );
    }
    if (declNode.kind === "typeDeclContainer") {
      return finishNode(
        makeNode({
          ...common,
          kind: "typeDeclContainer",
          nodeTone: "container",
          canAddChild: true,
          addPath: path,
        }),
      );
    }
    return finishNode(
      makeNode({
        ...common,
        kind: "unknown",
        label: typeof declNode.display === "string" ? declNode.display : path,
        canRename: false,
        canChangeType: false,
      }),
    );
  }

  /** types 视图：虚拟根「自定义类型库」+ 各类型根与其字段子树。 */
  function buildTypesTree() {
    const root = finishNode(
      makeNode({
        id: "types:",
        view: "types",
        key: "types",
        label: VIEW_ROOT_LABELS.types,
        path: "",
        depth: 0,
        kind: "root",
        nodeTone: "root",
        canAddType: true,
      }),
    );
    const typeFieldTree = (typeName, declNode, parentId, depth) => {
      const node = typeFieldNode(typeName, declNode, parentId, depth);
      const kids = Array.isArray(declNode.children) ? declNode.children : [];
      node.children = kids.map((child) => typeFieldTree(typeName, child, node.id, depth + 1));
      return node;
    };
    const typesView = declModel.buildTypesView();
    const typeRoots = Array.isArray(typesView.children) ? typesView.children : [];
    root.children = typeRoots.map((typeRoot) => {
      const name = typeof typeRoot.key === "string" ? typeRoot.key : "";
      const node = finishNode(
        makeNode({
          id: `types:${name}`,
          view: "types",
          key: name,
          label: name,
          path: name,
          depth: 1,
          parentId: root.id,
          kind: "typeRoot",
          nodeTone: "container",
          typeName: name,
          canDelete: true,
          canAddChild: true,
          canRename: true,
          canChangeType: false,
          addPath: "",
        }),
      );
      const kids = Array.isArray(typeRoot.children) ? typeRoot.children : [];
      node.children = kids.map((child) => typeFieldTree(name, child, node.id, 2));
      return node;
    });
    return root;
  }

  // ---- 可见性 / 排版 ---------------------------------------------------------

  /** 全树登记：父子关系、深度、后代计数（供折叠隐藏计数与子树偏移）。 */
  function indexTree(root) {
    const nodeMap = new Map();
    const visit = (node, parentId, depth) => {
      node.parentId = parentId;
      node.depth = depth;
      node.totalChildrenCount = node.children.length;
      nodeMap.set(node.id, node);
      for (const child of node.children) visit(child, node.id, depth + 1);
      let count = 0;
      for (const child of node.children) count += 1 + child.descendantCount;
      node.descendantCount = count;
    };
    visit(root, null, 0);
    return nodeMap;
  }

  /** 可见性：折叠隐藏后代；系统末端与系统沿途节点始终显示（不提供隐藏开关）。 */
  function markVisible(node, ancestorHidden, collapsed) {
    node.collapsed = collapsed.has(node.id);
    node.visible = !ancestorHidden;
    node.hiddenDescendantCount = node.collapsed && node.visible ? node.descendantCount : 0;
    const childHidden = ancestorHidden || node.collapsed;
    for (const child of node.children) markVisible(child, childHidden, collapsed);
  }

  function linkVisibleChildren(node) {
    node.visibleChildren = node.visible && !node.collapsed ? node.children.filter((child) => child.visible) : [];
    for (const child of node.children) linkVisibleChildren(child);
  }

  function collectVisible(node, out) {
    if (!node.visible) return out;
    out.push(node);
    for (const child of node.visibleChildren) collectVisible(child, out);
    return out;
  }

  /** 递归把节点及其后代标为不可见（用于分区折叠）。 */
  function hideSubtree(node) {
    node.visible = false;
    node.visibleChildren = [];
    for (const child of node.children) hideSubtree(child);
  }

  /** 一级子节点归属的分区标识（与 layoutGrid 保持同源，供 expandTo 展开分组）。 */
  function groupIdOfTopNode(activeView, node) {
    if (activeView === "types") return "types:group:types";
    const isSys = node.systemTerminal === true || node.systemPath === true;
    return `${activeView}:group:${isSys ? "system" : "author"}`;
  }

  /** 递归排布某一分区内部的子节点集合：叶子/折叠项多列网格排布，展开分支生成嵌套分区底板并递归延续。 */
  function layoutSectionItems(items, originX, originY, parentGroupId, depth, activeView, groupsOut) {
    const leafKids = items.filter((kid) => kid.visibleChildren.length === 0);
    const branchKids = items.filter((kid) => kid.visibleChildren.length > 0);
    let cursorY = originY;
    let maxRight = originX + NODE_WIDTH;

    if (leafKids.length > 0) {
      const cols = leafKids.length <= 2 ? leafKids.length : leafKids.length <= 9 ? 3 : 4;
      for (let index = 0; index < leafKids.length; index += cols) {
        const rowItems = leafKids.slice(index, index + cols);
        let rowH = 0;
        for (let col = 0; col < rowItems.length; col++) {
          const item = rowItems[col];
          item.baseX = originX + col * (NODE_WIDTH + GRID_COL_GAP);
          item.baseY = cursorY;
          item.subtreeHeight = item.height;
          maxRight = Math.max(maxRight, item.baseX + item.width);
          rowH = Math.max(rowH, item.height);
        }
        cursorY += rowH + GRID_ROW_GAP;
      }
      cursorY -= GRID_ROW_GAP;
      if (branchKids.length > 0) cursorY += GROUP_SECTION_GAP;
    }

    if (branchKids.length > 0) {
      const minNestedW = NODE_WIDTH + NESTED_PAD_X * 2 + NESTED_META_RESERVE;
      for (const branch of branchKids) {
        const nestedX = originX;
        const nestedY = cursorY;
        const nestedGroupId = `${activeView}${NESTED_GROUP_MARKER}${branch.id}`;
        branch.baseX = nestedX + NESTED_PAD_X;
        branch.baseY = nestedY + NESTED_PAD_TOP;

        const childOriginX = nestedX + NESTED_PAD_X;
        const childOriginY = branch.baseY + branch.height + NESTED_HEAD_GAP;
        const childBox = layoutSectionItems(
          branch.visibleChildren,
          childOriginX,
          childOriginY,
          nestedGroupId,
          depth + 1,
          activeView,
          groupsOut,
        );

        const nestedW = Math.max(minNestedW, childBox.maxRight - nestedX + NESTED_PAD_X);
        const nestedH = childBox.bottomY - nestedY + NESTED_PAD_BOTTOM;
        branch.subtreeHeight = nestedH;

        groupsOut.push({
          id: nestedGroupId,
          depth,
          parentId: parentGroupId,
          nodeId: branch.id,
          kind: branch.systemTerminal === true || branch.systemPath === true ? "system" : "author",
          label: branch.label === "" ? branch.key : branch.label,
          count: branch.visibleChildren.length,
          collapsed: false,
          itemIds: branch.visibleChildren.map((kid) => kid.id),
          x: nestedX,
          y: nestedY,
          width: nestedW,
          height: nestedH,
        });

        maxRight = Math.max(maxRight, nestedX + nestedW);
        cursorY += nestedH + NESTED_GAP;
      }
      cursorY -= NESTED_GAP;
    }

    return { maxRight, bottomY: cursorY };
  }

  /** 全层级递归分区多列网格布局：一级节点按自定义/系统分区，所有展开分支递归嵌套为多列子分区。 */
  function layoutGrid(root, activeView) {
    const kids = root.visibleChildren;
    if (kids.length === 0) {
      root.baseX = 0;
      root.baseY = 0;
      return [];
    }
    const specs = [];
    if (activeView === "types") {
      specs.push({ id: "types:group:types", kind: "author", label: "自定义类型", kids });
    } else {
      const authorKids = kids.filter((kid) => !kid.systemTerminal && !kid.systemPath);
      const systemKids = kids.filter((kid) => kid.systemTerminal || kid.systemPath);
      if (authorKids.length > 0) {
        specs.push({ id: `${activeView}:group:author`, kind: "author", label: "自定义变量", kids: authorKids });
      }
      if (systemKids.length > 0) {
        specs.push({ id: `${activeView}:group:system`, kind: "system", label: "系统变量", kids: systemKids });
      }
    }
    const collapsedGroups = collapsedGroupsSet(activeView);
    const groupX = root.width + H_GAP;
    let groupY = 0;
    const groups = [];
    const topGroups = [];

    for (const spec of specs) {
      const isCollapsed = collapsedGroups.has(spec.id);
      const itemIds = spec.kids.map((kid) => kid.id);
      if (isCollapsed) {
        for (const kid of spec.kids) hideSubtree(kid);
        const width = Math.max(GROUP_MIN_W, NODE_WIDTH * 2 + GRID_COL_GAP + GROUP_PAD_X * 2);
        const height = GROUP_HEADER_H + 8;
        const group = {
          id: spec.id,
          depth: 0,
          parentId: null,
          nodeId: null,
          kind: spec.kind,
          label: spec.label,
          count: spec.kids.length,
          collapsed: true,
          itemIds,
          x: groupX,
          y: groupY,
          width,
          height,
        };
        groups.push(group);
        topGroups.push(group);
        groupY += height + GROUP_GAP;
        continue;
      }

      const innerX = groupX + GROUP_PAD_X;
      const innerY = groupY + GROUP_HEADER_H;
      const contentBox = layoutSectionItems(spec.kids, innerX, innerY, spec.id, 1, activeView, groups);

      const width = Math.max(GROUP_MIN_W, contentBox.maxRight - groupX + GROUP_PAD_X);
      const height = Math.max(GROUP_HEADER_H + 16, contentBox.bottomY - groupY + GROUP_PAD_BOTTOM);
      const group = {
        id: spec.id,
        depth: 0,
        parentId: null,
        nodeId: null,
        kind: spec.kind,
        label: spec.label,
        count: spec.kids.length,
        collapsed: false,
        itemIds,
        x: groupX,
        y: groupY,
        width,
        height,
      };
      groups.push(group);
      topGroups.push(group);
      groupY += height + GROUP_GAP;
    }

    if (topGroups.length > 1) {
      const uniformWidth = Math.max(...topGroups.map((group) => group.width));
      for (const group of topGroups) group.width = uniformWidth;
    }
    // 按 depth 升序排列，确保渲染时外层底板在下、内层嵌套底板在上
    groups.sort((a, b) => a.depth - b.depth);
    const first = topGroups[0];
    const last = topGroups[topGroups.length - 1];
    root.baseX = 0;
    root.baseY = (first.y + first.height / 2 + last.y + last.height / 2) / 2 - root.height / 2;
    return groups;
  }

  // ---- 图谱构建 -------------------------------------------------------------

  /**
   * 构建当前视图完整图谱（节点、连线、包围盒、视口、搜索命中、脏态）。
   * 纯读：不改折叠/偏移状态，可安全反复调用。
   */
  function buildGraph() {
    const activeView = view;
    const root = activeView === "types" ? buildTypesTree() : buildRootTree(activeView);
    const nodeMap = indexTree(root);
    const collapsed = collapsedSet(activeView);
    markVisible(root, false, collapsed);
    linkVisibleChildren(root);

    const groups = layoutGrid(root, activeView);
    const visible = collectVisible(root, []);

    const offsets = offsetsOf(activeView);
    for (const node of visible) {
      const offset = offsets.get(node.id) ?? null;
      node.dx = offset === null ? 0 : offset.dx;
      node.dy = offset === null ? 0 : offset.dy;
      node.x = node.baseX + node.dx;
      node.y = node.baseY + node.dy;
    }

    // 选中节点祖先链路（连线高亮用）
    const chain = new Set();
    let cursor = selectedId === null ? undefined : nodeMap.get(selectedId);
    while (cursor !== undefined && cursor !== null) {
      chain.add(cursor.id);
      cursor = cursor.parentId === null ? undefined : nodeMap.get(cursor.parentId);
    }

    const edges = [];
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const group of groups) {
      minX = Math.min(minX, group.x);
      minY = Math.min(minY, group.y);
      maxX = Math.max(maxX, group.x + group.width);
      maxY = Math.max(maxY, group.y + group.height);
      if (group.depth !== 0) continue;
      edges.push({
        id: `${root.id}->${group.id}`,
        fromId: root.id,
        toId: group.id,
        kind: "group",
        x1: root.x + root.width,
        y1: root.y + root.height / 2,
        x2: group.x,
        y2: group.y + group.height / 2,
        active: group.itemIds.some((id) => chain.has(id)),
        system: group.kind === "system",
        tone: group.kind === "system" ? "container" : "root",
      });
    }
    for (const node of visible) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.width);
      maxY = Math.max(maxY, node.y + node.height);
    }
    if (visible.length === 0) {
      minX = 0;
      minY = 0;
      maxX = 0;
      maxY = 0;
    }

    const query = searchQuery;
    const matchIds = query === "" ? [] : visible.filter((node) => matchesQuery(node, query)).map((node) => node.id);

    const graph = {
      view: activeView,
      showSystem: true,
      nodes: visible,
      nodeMap,
      edges,
      groups,
      bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
      viewport: { ...viewportOf(activeView) },
      matchIds,
      selectedId,
      dirty,
      canUndo: historyIndex > 0,
      canRedo: historyIndex < history.length - 1,
      historyRev,
    };
    lastGraph = graph;
    return graph;
  }

  /** 取当前图谱（优先复用最近一次构建结果）。 */
  function currentGraph() {
    return lastGraph ?? buildGraph();
  }

  if (defaultCollapseSecondLevel === true) {
    for (const viewDef of CANVAS_VIEWS) {
      const viewRoot = viewDef.id === "types" ? buildTypesTree() : buildRootTree(viewDef.id);
      const set = collapsedSet(viewDef.id);
      set.clear();
      for (const child of viewRoot.children) {
        if (child.children.length > 0) set.add(child.id);
      }
    }
    history = [takeSnapshot()];
  }

  // ---- 节点路由 -------------------------------------------------------------

  function requireNode(graph, nodeId) {
    const node = graph.nodeMap.get(nodeId);
    if (node === undefined) throw new Error(`节点 "${nodeId}" 不存在`);
    return node;
  }

  /**
   * 统一新增/改型规格 → 声明模型 AddSpec。
   * 统一 UI 规格：{kind:"terminal", valueType} / {kind:"struct"} /
   * {kind:"array", elementKind:"number"|"string"|"tag"|"tag_content"|"tag_object"|"type"|"inline", typeName?} /
   * {kind:"map", elementKind:"type"|"inline", typeName?, keys?}；
   * 同时直接兼容底层 AddSpec（number_list / string_list / tag_list / tag_content_list /
   * tag_object_list / array / arrayInline / map / mapInline）。数组元素类别落到对应扁平
   * 列表 valueType（tag_content = 内容侧带等级列表，tag_object = 对象侧纯名列表）。
   */
  function toAddSpec(spec) {
    if (!isPlainObject(spec)) throw new Error("新增规格须为对象");
    const name = typeof spec.name === "string" ? spec.name : "";
    const kind = typeof spec.kind === "string" && spec.kind !== "" ? spec.kind : "terminal";
    const keys = spec.keys;
    if (kind === "terminal") return { name, kind: "terminal", valueType: spec.valueType };
    if (kind === "struct") return { name, kind: "struct" };
    if (kind === "array") {
      const elementKind = typeof spec.elementKind === "string" ? spec.elementKind : "";
      if (elementKind === "") return { name, kind: "array", typeName: spec.typeName };
      if (Object.hasOwn(LIST_VALUE_TYPES, elementKind)) {
        return { name, kind: "terminal", valueType: LIST_VALUE_TYPES[elementKind] };
      }
      if (elementKind === "type") return { name, kind: "array", typeName: spec.typeName };
      if (elementKind === "inline") return { name, kind: "arrayInline" };
      throw new Error(`未知数组元素类型 "${elementKind}"`);
    }
    if (kind === "arrayInline") return { name, kind: "arrayInline" };
    if (kind === "map") {
      const elementKind = typeof spec.elementKind === "string" ? spec.elementKind : "";
      if (elementKind === "") return { name, kind: "map", typeName: spec.typeName, keys };
      if (elementKind === "type") return { name, kind: "map", typeName: spec.typeName, keys };
      if (elementKind === "inline") return { name, kind: "mapInline", keys };
      throw new Error(`未知字典元素类型 "${elementKind}"`);
    }
    if (kind === "mapInline") return { name, kind: "mapInline", keys };
    throw new Error(`未知种类 "${kind}"`);
  }

  // ---- 节点键迁移 / TAG 子树统计 ---------------------------------------------

  /** id 前缀替换：恰为 oldId，或以 oldId + `.` / `[` / `:` 开头时替换前缀；不命中 = null。 */
  function remapIdPrefix(id, oldId, newId) {
    if (id === oldId) return newId;
    for (const sep of [".", "[", ":"]) {
      if (id.startsWith(oldId + sep)) return newId + id.slice(oldId.length);
    }
    return null;
  }

  /** 按映射函数迁移该视图的偏移量与折叠态，并同步选中节点（未命中的 id 原样保留）。 */
  function migrateNodeIds(viewId, mapper) {
    const offsets = offsetsOf(viewId);
    const nextOffsets = new Map();
    for (const [id, off] of offsets) nextOffsets.set(mapper(id) ?? id, off);
    offsets.clear();
    for (const [id, off] of nextOffsets) offsets.set(id, off);
    const collapsed = collapsedSet(viewId);
    const nextCollapsed = new Set();
    for (const id of collapsed) nextCollapsed.add(mapper(id) ?? id);
    collapsed.clear();
    for (const id of nextCollapsed) collapsed.add(id);
    if (selectedId !== null) selectedId = mapper(selectedId) ?? selectedId;
    writeStoredOffsets();
  }

  /** 该路径自身与全部子路径上已挂载的 TAG 条目数（正向与负向合并计数；仅 world / character 视图有附加）。 */
  function tagEntryCountUnder(viewId, path) {
    const counts = { self: 0, subtree: 0 };
    if (viewId !== "world" && viewId !== "character") return counts;
    const { index } = tagsIndexOf(viewId);
    for (const [p, tagNode] of index) {
      const total =
        (Array.isArray(tagNode.entries) ? tagNode.entries.length : 0) +
        (Array.isArray(tagNode.detags) ? tagNode.detags.length : 0);
      if (total === 0) continue;
      if (p === path) counts.self += total;
      else if (path === "" || p.startsWith(`${path}.`) || p.startsWith(`${path}[`)) counts.subtree += total;
    }
    return counts;
  }

  /** 声明节点类别是否属于数组 / 键值字典（改型时需重置 TAG 附加形态）。 */
  function isArrayOrMapKind(kind) {
    return kind === "declArray" || kind === "declMap" || kind === "typeDeclArray" || kind === "typeDeclMap";
  }

  function setViewport(next) {
    const vp = viewportOf(view);
    if (isPlainObject(next)) {
      if (next.zoom !== undefined) vp.zoom = clampZoom(next.zoom);
      if (next.panX !== undefined) vp.panX = finiteOr(next.panX, vp.panX);
      if (next.panY !== undefined) vp.panY = finiteOr(next.panY, vp.panY);
    }
    return { ...vp };
  }

  // ---- 对外接口 -------------------------------------------------------------

  return {
    /** 视图列表（顶栏分段控件用）。 */
    listViews() {
      return CANVAS_VIEWS.map((item) => ({ ...item }));
    },

    /** 当前视图 id。 */
    getView() {
      return view;
    },

    /**
     * 切换视图：折叠态与偏移量按视图各自保留，选中回到新视图根节点。
     * 只改视图状态，不通知订阅者（编辑器切换后自行重排与自适应）。
     */
    setView(viewId) {
      if (!CANVAS_VIEWS.some((item) => item.id === viewId)) throw new Error(`未知画布视图 "${viewId}"`);
      if (view === viewId) return view;
      view = viewId;
      selectedId = `${viewId}:`;
      lastGraph = null;
      notify();
      return view;
    },

    /** 当前选中节点 id（可能为 null）。 */
    getSelection() {
      return selectedId;
    },

    /** 选中节点（不存在也允许：编辑器只为下一次渲染记位）。 */
    setSelection(nodeId) {
      selectedId = typeof nodeId === "string" && nodeId !== "" ? nodeId : null;
      notify();
    },

    /** 按 id 取节点（不存在 = null）。 */
    getNode(nodeId) {
      return currentGraph().nodeMap.get(nodeId) ?? null;
    },

    /** 最近一次图谱（无则现算）。 */
    getGraph() {
      return currentGraph();
    },

    /** 构建当前视图图谱。 */
    buildGraph,

    /** 已声明类型名（节点旁浮层的引用类型下拉用）。 */
    listTypeNames() {
      return declModel.listTypeNames();
    },

    isDirty() {
      return dirty;
    },

    /** 保存成功后标记干净点：保留历史栈，撤销离开保存点会自动重新标脏。 */
    markClean() {
      savedIndex = historyIndex;
      dirty = false;
      if (lastGraph !== null) lastGraph.dirty = false;
    },

    /** 撤销一步（无历史可退返回 false，且不触发重绘）。 */
    undo() {
      if (historyIndex <= 0) return false;
      historyIndex -= 1;
      restoreSnapshot(history[historyIndex]);
      historyRev += 1;
      dirty = historyIndex !== savedIndex;
      notify();
      return true;
    },

    /** 重做一步（无重做分支返回 false，且不触发重绘）。 */
    redo() {
      if (historyIndex >= history.length - 1) return false;
      historyIndex += 1;
      restoreSnapshot(history[historyIndex]);
      historyRev += 1;
      dirty = historyIndex !== savedIndex;
      notify();
      return true;
    },

    canUndo() {
      return historyIndex > 0;
    },

    canRedo() {
      return historyIndex < history.length - 1;
    },

    /** 保存载荷：声明模板工作副本本体。 */
    getTemplate() {
      return declModel.getTemplate();
    },

    /** 保存载荷：TAG 附加工作副本本体。 */
    getVarsTagsPayload() {
      return tagsModel.getPayload();
    },

    /** 订阅模型变化（返回退订函数）。 */
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    // ---- 结构编辑 -----------------------------------------------------------

    /**
     * 新增子节点：按视图/节点类别路由到声明树新增或类型字段新增；成功后展开父节点、
     * 选中新节点并标脏。返回新节点 id。
     */
    addChild(parentNodeId, spec) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, parentNodeId);
        if (!node.canAddChild || node.addPath === null) {
          throw new Error(`节点 "${node.label || node.key}" 不支持新增子节点`);
        }
        const normalized = toAddSpec(spec);
        const viewId = node.view;
        if (viewId === "types") {
          declModel.addTypeField(node.typeName, node.addPath, normalized);
        } else {
          declModel.addDecl(viewId, node.addPath, normalized);
        }
        const newPath = node.addPath === "" ? normalized.name : `${node.addPath}.${normalized.name}`;
        const newId = viewId === "types" ? `types:${node.typeName}:${newPath}` : `${viewId}:${newPath}`;
        collapsedSet(viewId).delete(parentNodeId); // 展开父节点露出新子节点
        selectedId = newId;
        return newId;
      });
    },

    /**
     * 删除节点：世界/角色视图先摘声明、再联动修剪 vars-tags 残留子树；类型视图摘类型
     * 或类型字段。成功后选中父节点并标脏。
     */
    deleteNode(nodeId) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canDelete) throw new Error(`节点 "${node.label || node.key}" 不可删除`);
        const parentId = node.parentId;
        if (node.view === "types") {
          if (node.kind === "typeRoot") declModel.deleteType(node.typeName ?? node.key);
          else declModel.removeTypeField(node.typeName, node.path);
        } else {
          declModel.deleteDecl(node.view, node.path);
          // 声明删掉后附加树里同路径的条目已无对拍对象：一并修剪，避免残留
          tagsModel.removeSubtree(node.view, node.path);
        }
        selectedId = parentId ?? `${node.view}:`;
      });
    },

    /**
     * 重命名已有节点（返回新节点 id）。world / character 视图联动迁移 vars-tags 子树、
     * 自由拖动偏移量与折叠态；types 视图改类型名（同步改写全部引用）或改类型字段名。
     * 根节点、系统字段、character 根保留声明一律拒绝。
     */
    renameNode(nodeId, newKey) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canRename) throw new Error(`节点 "${node.label || node.key}" 不可重命名`);
        const key = typeof newKey === "string" ? newKey.trim() : "";
        if (key === "") throw new Error("节点名称不能为空");
        if (key === node.key) return nodeId; // 同名 = 无改动
        const viewId = node.view;
        let nextId;
        if (viewId === "types") {
          if (node.kind === "typeRoot") {
            const oldName = node.typeName ?? node.key;
            const nextName = declModel.renameType(oldName, key);
            nextId = `types:${nextName}`;
            migrateNodeIds(viewId, (id) => remapIdPrefix(id, `types:${oldName}`, nextId));
          } else {
            const nextPath = declModel.renameTypeField(node.typeName, node.path, key);
            const oldId = `types:${node.typeName}:${node.path}`;
            nextId = `types:${node.typeName}:${nextPath}`;
            migrateNodeIds(viewId, (id) => remapIdPrefix(id, oldId, nextId));
          }
        } else {
          const oldId = `${viewId}:${node.path}`;
          const nextPath = declModel.renameDecl(viewId, node.path, key);
          tagsModel.renameSubtree(viewId, node.path, key);
          nextId = `${viewId}:${nextPath}`;
          migrateNodeIds(viewId, (id) => remapIdPrefix(id, oldId, nextId));
        }
        selectedId = nextId;
        return nextId;
      });
    },

    /**
     * 改型前破坏性预检：综合声明层（子节点 / 内联元素字段 / 从动公式）与 TAG 附加层
     * （本节点及子路径上已挂载的条目）给出是否清空与中文提示。
     */
    inspectTypeChange(nodeId) {
      const graph = currentGraph();
      const node = requireNode(graph, nodeId);
      let report = { hasChildren: false, hasFormula: false, hasRouting: false, childCount: 0 };
      try {
        report =
          node.view === "types"
            ? declModel.inspectTypeFieldDestructiveChange(node.typeName, node.path)
            : declModel.inspectDestructiveChange(node.view, node.path);
      } catch {
        report = { hasChildren: false, hasFormula: false, hasRouting: false, childCount: 0 };
      }
      const childCount = Number.isInteger(report.childCount) && report.childCount > 0 ? report.childCount : 0;
      const hasChildren = report.hasChildren === true || childCount > 0;
      const hasFormula = report.hasFormula === true;
      const hasRouting = report.hasRouting === true;
      const tagCounts = tagEntryCountUnder(node.view, node.path);
      const hasSubtreeTags = tagCounts.self + tagCounts.subtree > 0;
      const parts = [];
      if (childCount > 0) parts.push(`${childCount} 个子节点`);
      if (hasFormula) parts.push("从动公式");
      if (hasRouting) parts.push("数值路由");
      if (tagCounts.subtree > 0) parts.push("下级 TAG 附加");
      else if (tagCounts.self > 0) parts.push("本节点 TAG 附加");
      const destructive = hasChildren || hasFormula || hasRouting || hasSubtreeTags;
      return {
        destructive,
        hasChildren,
        hasFormula,
        hasRouting,
        hasSubtreeTags,
        childCount,
        summary: destructive ? `修改类型将清空：${parts.join("、")}` : "修改类型不会清空现有内容",
      };
    },

    /**
     * 修改已有节点类型（统一 UI 规格与底层 AddSpec 同通道）。world / character 视图先行
     * 摘除该路径下会被新声明形态作废的 TAG 附加（旧 children 子树 / 整型 array|map 标记），
     * 改型后把节点自身的条目按新形态回挂——避免保存时服务端对拍 400。
     */
    changeNodeType(nodeId, spec) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canChangeType) throw new Error(`节点 "${node.label || node.key}" 不可修改类型`);
        const addSpec = toAddSpec(spec);
        delete addSpec.name;
        if (node.view === "types") {
          declModel.changeTypeFieldType(node.typeName, node.path, addSpec);
        } else {
          const selfEntries = cloneAttachChains(node.tags);
          const selfDetags = [...node.detags];
          const counts = tagEntryCountUnder(node.view, node.path);
          const mustReset =
            selfEntries.length + selfDetags.length + counts.subtree > 0 ||
            node.hasLegacyChildren === true ||
            isArrayOrMapKind(node.kind);
          if (mustReset) tagsModel.removeSubtree(node.view, node.path);
          declModel.changeDeclType(node.view, node.path, addSpec);
          if (mustReset && selfEntries.length > 0) tagsModel.setNodeTags(node.view, node.path, selfEntries);
          if (mustReset && selfDetags.length > 0) tagsModel.setNodeDetags(node.view, node.path, selfDetags);
        }
      });
    },

    /** 编辑字典封闭键表（null / 空数组 = 转开放动态任意键）。 */
    updateMapKeys(nodeId, keys) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (node.mapElementKind === null) throw new Error(`节点 "${node.label || node.key}" 不是键值字典`);
        if (node.view === "types") declModel.updateTypeMapKeys(node.typeName, node.path, keys);
        else declModel.updateMapKeys(node.view, node.path, keys);
      });
    },

    /**
     * 结构化数组的分类与容量编辑（options 同 var-decl-model 的 ArrayOptions：
     * category / maxItems / overflow；maxItems 与 overflow 成对）。类型内只开放容量。
     */
    setArrayOptions(nodeId, opts) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canEditArrayOptions) {
          throw new Error(`节点 "${node.label || node.key}" 不是可配置分类与容量的结构化数组`);
        }
        if (node.view === "types") declModel.setTypeFieldArrayOptions(node.typeName, node.path, opts);
        else declModel.setArrayOptions(node.root ?? node.view, node.path, opts);
      });
    },

    /** 新建类型（命名 + 空结构体）。 */
    addType(name) {
      return transact(() => {
        declModel.addType(name);
      });
    },

    /** 删除类型（被引用时声明模型拒删）。 */
    deleteType(typeName) {
      return transact(() => {
        declModel.deleteType(typeName);
      });
    },

    /** 末端公式编辑/清空（formula = null 清空）；只接受作者末端与类型末端字段。 */
    setFormula(nodeId, formula) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (node.kind === "declTerminal") {
          declModel.setDeclFormula(node.root ?? node.view, node.path, formula);
        } else if (node.kind === "typeDeclTerminal") {
          declModel.setTypeDeclFormula(node.typeName, node.path, formula);
        } else {
          throw new Error(`节点 "${node.label || node.key}" 不是可挂公式的末端`);
        }
      });
    },

    /** 可写 number 末端数值路由编辑/清空（rules = [] 清空）；只接受非系统、无 formula 的 number 末端。 */
    setRouting(nodeId, rules) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (node.kind === "declTerminal") {
          declModel.setDeclRouting(node.root ?? node.view, node.path, rules);
        } else if (node.kind === "typeDeclTerminal") {
          declModel.setTypeFieldRouting(node.typeName, node.path, rules);
        } else {
          throw new Error(`节点 "${node.label || node.key}" 不是可配置数值路由的末端`);
        }
      });
    },

    /** 切换 character 根非系统节点的 secondary（次级单位子集）标记。 */
    setNodeSecondary(nodeId, secondary) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canToggleSecondary) {
          throw new Error(`节点 "${node.label || node.key}" 不支持设置次级单位子集`);
        }
        declModel.setDeclSecondary(node.root ?? node.view, node.path, secondary === true);
      });
    },

    /** 读取顶层群体衰减配置（swarm_scale；缺省返回 null）。 */
    getSwarmScale() {
      return declModel.getSwarmScale();
    },

    /** 设置或清除顶层群体衰减配置（swarm_scale；null = 删除键，走事务支持撤销/脏态）。 */
    setSwarmScale(scale) {
      return transact(() => {
        declModel.setSwarmScale(scale);
      });
    },

    /** TAG 附加条目整条目表替换（融合核心：与声明树同一份实时模板）。 */
    setNodeTags(nodeId, entries) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canAttachTags) {
          throw new Error(node.view === "types" ? "类型库视图不支持 TAG 附加" : "该节点不支持 TAG 附加");
        }
        tagsModel.setNodeTags(node.view, node.path, entries);
      });
    },

    /** TAG 负向移除条目整条目表替换（与 setNodeTags 同构）。 */
    setNodeDetags(nodeId, entries) {
      return transact(() => {
        const graph = currentGraph();
        const node = requireNode(graph, nodeId);
        if (!node.canAttachTags) {
          throw new Error(node.view === "types" ? "类型库视图不支持 TAG 附加" : "该节点不支持 TAG 附加");
        }
        tagsModel.setNodeDetags(node.view, node.path, entries);
      });
    },

    // ---- 折叠 / 系统字段 / 搜索 ---------------------------------------------

    toggleGroupCollapse(groupId) {
      if (typeof groupId !== "string" || groupId === "") return;
      const markerIdx = groupId.indexOf(NESTED_GROUP_MARKER);
      if (markerIdx !== -1) {
        const nodeId = groupId.slice(markerIdx + NESTED_GROUP_MARKER.length);
        if (nodeId !== "") {
          const graph = currentGraph();
          const node = requireNode(graph, nodeId);
          const set = collapsedSet(node.view);
          if (set.has(nodeId)) set.delete(nodeId);
          else set.add(nodeId);
          lastGraph = null;
          notify();
        }
        return;
      }
      const set = collapsedGroupsSet(view);
      if (set.has(groupId)) set.delete(groupId);
      else set.add(groupId);
      lastGraph = null;
      notify();
    },

    toggleCollapse(nodeId) {
      const graph = currentGraph();
      const node = requireNode(graph, nodeId);
      const set = collapsedSet(node.view);
      if (set.has(nodeId)) set.delete(nodeId);
      else set.add(nodeId);
      lastGraph = null;
      notify();
    },

    /** 展开当前视图全部节点。 */
    expandAll() {
      collapsedSet(view).clear();
      collapsedGroupsSet(view).clear();
      lastGraph = null;
      notify();
    },

    /** 折叠二级：收起深度 1 的全部容器，只留根与一级节点。 */
    collapseSecondLevel() {
      const graph = currentGraph();
      const set = collapsedSet(view);
      set.clear();
      collapsedGroupsSet(view).clear();
      for (const node of graph.nodeMap.values()) {
        if (node.depth === 1 && node.totalChildrenCount > 0) set.add(node.id);
      }
      lastGraph = null;
      notify();
    },

    /** 展开指定节点的全部祖先（搜索跳转 / 类型跳转前保证可见）。 */
    expandTo(nodeId) {
      const graph = currentGraph();
      const target = graph.nodeMap.get(nodeId);
      if (target === undefined) return;
      const collapsed = collapsedSet(target.view);
      const collapsedGroups = collapsedGroupsSet(target.view);
      let cur = target;
      let topChild = null;
      let changed = false;
      while (cur !== undefined && cur !== null) {
        if (cur.depth === 1) topChild = cur;
        if (collapsed.delete(cur.id)) changed = true;
        cur = cur.parentId === null ? undefined : graph.nodeMap.get(cur.parentId);
      }
      if (topChild !== null && collapsedGroups.delete(groupIdOfTopNode(target.view, topChild))) {
        changed = true;
      }
      if (changed) {
        lastGraph = null;
        notify();
      }
    },

    /**
     * 系统节点显隐开关已废弃：系统核心末端与系统沿途节点始终完整显示（只读呈现）。
     * 保留方法仅为 API 兼容——任何入参都不改变节点可见性，也不触发重绘。
     */
    setShowSystem(next) {
      void next; // 恒为显示态
    },

    isShowSystem() {
      return true;
    },

    /** 搜索：空串 = 清空命中；返回命中节点 id 列表（顺序 = 图谱呈现序）。 */
    setSearch(query) {
      searchQuery = typeof query === "string" ? query.trim().toLowerCase() : "";
      lastGraph = null;
      notify();
      return currentGraph().matchIds;
    },

    getSearch() {
      return searchQuery;
    },

    /** 当前搜索命中节点 id 列表。 */
    matchIds() {
      return currentGraph().matchIds;
    },

    // ---- 自由拖动 / 自动整理 -------------------------------------------------

    /**
     * 节点自由拖动：增量叠加到该节点（默认连带全部后代，含折叠隐藏的），并持久化。
     * includeSubtree: false = 只拖当前节点（Alt 单拖）。
     */
    moveNode(nodeId, dx, dy, options) {
      const deltaX = finiteOr(dx, 0);
      const deltaY = finiteOr(dy, 0);
      if (deltaX === 0 && deltaY === 0) return;
      const graph = currentGraph();
      const node = requireNode(graph, nodeId);
      const map = offsetsOf(node.view);
      const apply = (target) => {
        const current = map.get(target.id) ?? { dx: 0, dy: 0 };
        map.set(target.id, { dx: current.dx + deltaX, dy: current.dy + deltaY });
      };
      apply(node);
      const includeSubtree = options === undefined || options === null || options.includeSubtree !== false;
      if (includeSubtree) {
        const walk = (target) => {
          for (const child of target.children) {
            apply(child);
            walk(child);
          }
        };
        walk(node);
      }
      writeStoredOffsets();
      lastGraph = null;
      notify();
    },

    /** 自动整理：清空当前视图全部偏移，恢复整齐思维导图排版。 */
    resetLayout() {
      offsetsOf(view).clear();
      writeStoredOffsets();
      lastGraph = null;
      notify();
    },

    // ---- 视口变换 -----------------------------------------------------------

    getViewport() {
      return { ...viewportOf(view) };
    },

    /** 设置视口（zoom 钳在 [0.35, 1.8]）；不通知订阅者，调用方自行重绘。 */
    setViewport,

    /** 以舞台坐标锚点缩放（锚点下的内容保持不动）。 */
    zoomBy(factor, anchorX, anchorY) {
      const vp = viewportOf(view);
      const ratio = finiteOr(factor, 1);
      if (ratio <= 0) return { ...vp };
      const next = clampZoom(vp.zoom * ratio);
      const ax = finiteOr(anchorX, 0);
      const ay = finiteOr(anchorY, 0);
      const applied = next / vp.zoom;
      vp.panX = ax - (ax - vp.panX) * applied;
      vp.panY = ay - (ay - vp.panY) * applied;
      vp.zoom = next;
      return { ...vp };
    },

    /** 自适应视图：整棵可见树居中铺满舞台；无舞台尺寸时回落默认视口。 */
    fitToView(stageW, stageH) {
      const width = finiteOr(stageW, 0);
      const height = finiteOr(stageH, 0);
      const vp = viewportOf(view);
      if (width <= 0 || height <= 0) {
        vp.panX = DEFAULT_VIEWPORT.panX;
        vp.panY = DEFAULT_VIEWPORT.panY;
        vp.zoom = DEFAULT_VIEWPORT.zoom;
        return { ...vp };
      }
      const graph = buildGraph();
      const box = graph.bounds;
      const boxW = Math.max(1, box.width);
      const boxH = Math.max(1, box.height);
      const zoom = clampZoom(Math.min(1, (width - FIT_PAD * 2) / boxW, (height - FIT_PAD * 2) / boxH));
      vp.zoom = zoom;
      vp.panX = (width - boxW * zoom) / 2 - box.minX * zoom;
      vp.panY = (height - boxH * zoom) / 2 - box.minY * zoom;
      return { ...vp };
    },

    /** 把节点居中到舞台（缩放不变）。 */
    centerNode(nodeId, stageW, stageH) {
      const graph = currentGraph();
      const node = graph.nodeMap.get(nodeId);
      const vp = viewportOf(view);
      if (node === undefined) return { ...vp };
      const width = finiteOr(stageW, 0);
      const height = finiteOr(stageH, 0);
      if (width <= 0 || height <= 0) {
        vp.panX = DEFAULT_VIEWPORT.panX;
        vp.panY = DEFAULT_VIEWPORT.panY;
        return { ...vp };
      }
      vp.panX = width / 2 - (node.x + node.width / 2) * vp.zoom;
      vp.panY = height / 2 - (node.y + node.height / 2) * vp.zoom;
      return { ...vp };
    },
  };
}
