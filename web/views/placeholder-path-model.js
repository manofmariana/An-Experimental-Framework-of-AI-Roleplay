/**
 * 占位符引用寻路、chip 序列化与遍历/排序规范化纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 四部分：
 * ① buildRefMenu = 「引用」级联菜单数据：顶层两大类——「路径」= 落盘四根
 *    events/lores/characters/world 逐级树（容器逐级展开，数组层经 expandArray 按 [*]/下标
 *    展开，映射层经 expandMap 按 [*]/动态键名展开，characters 根下一段 = cid 字面量或 [*]
 *    轴；内容侧 TAG 渠道链列表末端（tag_list / tag_content_list）出 值/.tags 两个末端项，
 *    对象侧纯名列表（tag_object_list）只出值末端，末端止步）；「程序」= 组装源列表 →
 *    content/owner 两末端。characters/world 根并入服务端框架声明并与作者模板深合并
 *    （框架字段由 GET /api/framework 下发，无本地镜像；系统沿途容器/数组下的作者分叉
 *    同样逐级呈现），数组/映射元素内联元素结构直接展开（成环护断：循环类型展开为空）。
 * ② buildSortPathMenu = 排序键选路级联菜单数据：仅含落盘四根逐级树（不含「程序」分支），
 *    并过滤掉不可作排序键的 `.tags` 末端，保留 `.key` 与常规末端。
 * ③ deriveEntrySource = 占位符 source 推导（编辑器保存口径）：扫描条目全部路径调用，
 *    出现组装类路径（{<source>.content}/{<source>.owner}）→ 全部组装路径必须同属一个
 *    source 且不得与落盘根路径混用（违反 = 抛错不提交）；纯落盘根路径/无路径 → undefined
 *    （source 省略）。无法归类的路径不在此判非法，留给服务端机检。
 * ④ splitPathCalls / joinPathTokens = 模板文本 ↔ 文本/路径 token 序列（chip 序列化基准；
 *    PATH_CALL_RE 为 src/compile/placeholders.ts 同则镜像）；
 *    normalizeSortSpec / serializeSortSpec = 排序键（sortBy）读写规范化与最小化序列化。
 *
 * 镜像常量（原始声明形态，变更需与服务端两侧同步；变量根的框架/作者声明由调用方注入）：
 * - EVENTS_ELEMENT_RAW / LORES_ELEMENT_RAW 镜像 src/compile/placeholders.ts
 *   EVENTS_ROOT_DECL / LORES_ROOT_DECL 的数组元素结构（系统固定结构）。
 *
 * 菜单节点四态：
 * - {kind:"endpoint", label, path} 末端项，path = 不含花括号的路径文本；
 * - {kind:"branch", label, children} 容器项；
 * - {kind:"array", label, join, axis, prefix, elementChildren, types} 数组层项——join =
 *   "bracket"（键[下标]，events/lores 与链内数组）| "dot"（characters 根 cid 轴）；
 *   axis = "index"（数字下标）| "cid"；展开 = expandArray(node, seg)，seg = "*" 或合法
 *   下标/cid 字面量；
 * - {kind:"map", label, prefix, keys, elementChildren, types, children} 映射层项——
 *   keys = 封闭键表（声明序；开放动态 = null）；children = 预设键分支 + `[*]` 遍历分支
 *   （遍历分支与 expandMap 同源），手输动态键名走 expandMap(node, key)（路径 `前缀.键名`），
 *   [*] 走 `前缀[*]`；元素结构没有 `key` 字段时 `[*]` 列首给 `.key` 末端（取当前动态键名）。
 */
import { HIDDEN_META_KEYS, classifyRawDecl, isPlainObject, mergeRawDeclChildren } from "./var-decl-model.js";

/** 落盘四根（路径首段即根）。 */
export const DISK_ROOTS = ["events", "lores", "characters", "world"];

/** 占位符遍历模式枚举。 */
export const TRAVERSAL_MODES = ["per-entry", "per-placeholder"];

/** 排序键显式比较类型枚举（缺省 = 自动推断）。 */
export const SORT_TYPES = ["number", "string"];

/** 排序方向枚举（缺省 = asc 升序）。 */
export const SORT_DIRS = ["asc", "desc"];

/** events 根数组元素结构镜像（系统固定结构；原始声明形态）。 */
export const EVENTS_ELEMENT_RAW = {
  id: "string",
  t: "number",
  seq: "number",
  kind: "string",
  location: "string",
  content: "string",
};

/** lores 根数组元素结构镜像（系统固定结构；原始声明形态）。 */
export const LORES_ELEMENT_RAW = {
  id: "string",
  content: "string",
  order: "number",
  enabled: "boolean",
};

// ---------------------------------------------------------------------------
// 级联菜单数据
// ---------------------------------------------------------------------------

/**
 * 容器子键 → 菜单项序列（prefix = 到该容器为止的路径文本，不含根外花括号）。
 * 结构化数组 = array 项；键值映射 = map 项（预设键直接出常规子级 + [*] 遍历项）。
 */
function childrenItems(children, prefix, types, typeStack, includeTags = true) {
  const items = [];
  for (const [key, raw] of Object.entries(children)) {
    if (HIDDEN_META_KEYS.has(key)) continue;
    const path = `${prefix}.${key}`;
    const cls = classifyRawDecl(raw);
    if (cls === null) continue;
    if (cls.kind === "terminal") {
      items.push({ kind: "endpoint", label: key, path });
      if (includeTags && (cls.valueType === "tag_list" || cls.valueType === "tag_content_list")) {
        items.push({ kind: "endpoint", label: `${key}.tags`, path: `${path}.tags` });
      }
      continue;
    }
    if (cls.kind === "container") {
      items.push({
        kind: "branch",
        label: key,
        children: childrenItems(cls.children, path, types, typeStack, includeTags),
      });
      continue;
    }
    // 结构化数组/键值映射：内联元素结构直接用；{type} 引用内联（成环护断 = 展开为空）
    let elementChildren = cls.elementChildren;
    if (cls.elementType !== undefined) {
      if (typeStack.includes(cls.elementType)) {
        elementChildren = {};
      } else {
        const typeRaw = types[cls.elementType];
        const typeCls = typeRaw !== undefined ? classifyRawDecl(typeRaw) : null;
        elementChildren = typeCls !== null && typeCls.kind === "container" ? typeCls.children : {};
      }
    }
    const nextStack = cls.elementType !== undefined ? [...typeStack, cls.elementType] : typeStack;
    if (cls.kind === "map") {
      const node = {
        kind: "map",
        label: `${key}{…}`,
        prefix: path,
        keys: Array.isArray(cls.keys) && cls.keys.length > 0 ? [...cls.keys] : null,
        elementChildren,
        types,
        typeStack: nextStack,
        ...(includeTags ? {} : { excludeTags: true }),
      };
      node.children = mapChildrenItems(node, includeTags);
      items.push(node);
      continue;
    }
    items.push({
      kind: "array",
      label: `${key}[…]`,
      join: "bracket",
      axis: "index",
      prefix: path,
      elementChildren,
      types,
      typeStack: nextStack,
      ...(includeTags ? {} : { excludeTags: true }),
    });
  }
  return items;
}

/** 映射项子级：预设键（有封闭 keys 时按声明序）直接列常规子级，随后是 `[*]` 遍历项。 */
function mapChildrenItems(node, includeTags = true) {
  const items = [];
  for (const key of node.keys ?? []) {
    items.push({
      kind: "branch",
      label: key,
      children: childrenItems(node.elementChildren, `${node.prefix}.${key}`, node.types, node.typeStack ?? [], includeTags),
    });
  }
  items.push({
    kind: "branch",
    label: "[*]",
    children: expandMap(node, "*"),
  });
  return items;
}

/** 从 varsTemplate 原始声明取容器子键（缺失/不可判别 = 空）。 */
function containerChildrenOf(raw) {
  const cls = isPlainObject(raw) ? classifyRawDecl(raw) : null;
  return cls !== null && cls.kind === "container" ? cls.children : {};
}

/** 构造 lores 多世界书映射节点（书本 ID → LoreEntry[] 数组）。 */
function buildLoreRootNode(types, includeTags, loreBooks) {
  const tagFlag = includeTags ? {} : { excludeTags: true };
  const normalizedBooks = Array.isArray(loreBooks)
    ? [...new Set(loreBooks.filter((b) => typeof b === "string" && b.trim() !== ""))].sort((a, b) =>
        a.localeCompare(b),
      )
    : [];
  const node = {
    kind: "map",
    label: "lores 世界书",
    prefix: "lores",
    keys: null,
    elementKind: "array",
    elementChildren: LORES_ELEMENT_RAW,
    types,
    typeStack: [],
    ...tagFlag,
  };
  const children = normalizedBooks.map((bookId) => ({
    kind: "array",
    label: bookId,
    join: "bracket",
    axis: "index",
    prefix: `lores.${bookId}`,
    elementChildren: LORES_ELEMENT_RAW,
    types,
    typeStack: [],
    ...tagFlag,
  }));
  children.push({
    kind: "branch",
    label: "[*]",
    children: expandMap(node, "*"),
  });
  node.children = children;
  return node;
}

/** 落盘四根逐级树（includeTags=false 时过滤 `.tags` 外壳末端，供 sortBy 选路使用）。 */
function buildDiskRoots(varsTemplate, framework, includeTags = true, loreBooks = null) {
  const template = isPlainObject(varsTemplate) ? varsTemplate : {};
  const fw = isPlainObject(framework) ? framework : {};
  const types = isPlainObject(template.types) ? template.types : {};
  const fwWorld = isPlainObject(fw.world) ? fw.world : {};
  const fwCharacter = isPlainObject(fw.character) ? fw.character : {};
  const worldChildren = mergeRawDeclChildren(fwWorld, containerChildrenOf(template.world));
  const charChildren = mergeRawDeclChildren(fwCharacter, containerChildrenOf(template.character));
  const tagFlag = includeTags ? {} : { excludeTags: true };
  return [
    {
      kind: "array", label: "events 事件", join: "bracket", axis: "index",
      prefix: "events", elementChildren: EVENTS_ELEMENT_RAW, types, typeStack: [],
      ...tagFlag,
    },
    buildLoreRootNode(types, includeTags, loreBooks),
    {
      kind: "array", label: "characters 角色", join: "dot", axis: "cid",
      prefix: "characters", elementChildren: charChildren, types, typeStack: [],
      ...tagFlag,
    },
    { kind: "branch", label: "world 世界", children: childrenItems(worldChildren, "world", types, [], includeTags) },
  ];
}

/**
 * 引用寻路菜单根级项：顶层两大类——「路径」（落盘四根逐级树，varsTemplate 为
 * characters/world 两根的作者声明基准，framework 为框架声明基准）与「程序」（组装源
 * 列表 → content/owner 两末端）。
 * @param {object|null|undefined} varsTemplate 当前模式 vars-template 原始声明树
 * @param {readonly string[]} sources 程序组装类 source 封闭枚举（服务端供给）
 * @param {object|null|undefined} framework GET /api/framework 载荷（{character, world, policies}）
 * @param {readonly string[]|null|undefined} [loreBooks] 可用世界书 ID 列表（供 lores 快捷分支）
 * @returns {Array<object>} 菜单节点（四态见文件头注释）
 */
export function buildRefMenu(varsTemplate, sources, framework, loreBooks = null) {
  const diskItems = buildDiskRoots(varsTemplate, framework, true, loreBooks);
  const programItems = (Array.isArray(sources) ? sources : []).map((s) => ({
    kind: "branch",
    label: s,
    children: [
      { kind: "endpoint", label: "content", path: `${s}.content` },
      { kind: "endpoint", label: "owner", path: `${s}.owner` },
    ],
  }));
  return [
    { kind: "branch", label: "路径", children: diskItems },
    { kind: "branch", label: "程序", children: programItems },
  ];
}

/**
 * 排序键选路菜单根级项：仅含落盘四根逐级树（不含「程序」分支），并过滤掉不可作排序键的
 * `.tags` 末端，保留 `.key` 与常规末端。
 * @param {object|null|undefined} varsTemplate 当前模式 vars-template 原始声明树
 * @param {object|null|undefined} framework GET /api/framework 载荷（{character, world, policies}）
 * @param {readonly string[]|null|undefined} [loreBooks] 可用世界书 ID 列表
 * @returns {Array<object>} 落盘四根菜单节点列表
 */
export function buildSortPathMenu(varsTemplate, framework, loreBooks = null) {
  return buildDiskRoots(varsTemplate, framework, false, loreBooks);
}

/**
 * 展开数组层节点：按轴段（"*" / 数字下标 / cid 字面量）出元素结构子级。
 * 路径形态按 node.join：bracket = `前缀[seg]`（events[*].content）；dot = `前缀.seg`
 * （characters.C1001.name / characters.*.name）。
 */
export function expandArray(node, seg) {
  const prefix = node.join === "dot" ? `${node.prefix}.${seg}` : `${node.prefix}[${seg}]`;
  return childrenItems(node.elementChildren, prefix, node.types, node.typeStack ?? [], !node.excludeTags);
}

/**
 * 展开键值映射层节点：seg = "*"（只读遍历，路径 `前缀[*]`）或动态键名（路径
 * `前缀.键名`）；封闭 keys 的预设键在 node.children 里已直接列出，手输轴走本函数。
 * 若元素类型为数组（如 lores 多世界书映射），展开出条目数组节点与 `.key` 末端；
 * 否则展开元素容器子级并在无 `key` 字段时列首给 `.key` 末端。
 */
export function expandMap(node, seg) {
  const prefix = seg === "*" ? `${node.prefix}[*]` : `${node.prefix}.${seg}`;
  if (node.elementKind === "array") {
    const tagFlag = node.excludeTags ? { excludeTags: true } : {};
    const items = [
      {
        kind: "array",
        label: "条目[…]",
        join: "bracket",
        axis: "index",
        prefix,
        elementChildren: node.elementChildren,
        types: node.types,
        typeStack: node.typeStack ?? [],
        ...tagFlag,
      },
    ];
    if (seg === "*") {
      items.unshift({ kind: "endpoint", label: ".key（键名）", path: `${prefix}.key` });
    }
    return items;
  }
  const items = childrenItems(node.elementChildren, prefix, node.types, node.typeStack ?? [], !node.excludeTags);
  if (seg === "*" && !Object.hasOwn(node.elementChildren ?? {}, "key")) {
    items.unshift({ kind: "endpoint", label: ".key（键名）", path: `${prefix}.key` });
  }
  return items;
}

// ---------------------------------------------------------------------------
// source 推导（编辑器保存口径：source 不再手选，由路径调用推得）
// ---------------------------------------------------------------------------

/** 组装类命名路径形态（{<source>.content} / {<source>.owner}）。 */
const ASSEMBLED_PATH_RE = /^([A-Za-z_]\w*)\.(content|owner)$/;

/**
 * 从条目段列推导占位符 source：扫描全部路径调用（pass/fail 缺省模板 + 各侧分支模板）——
 * 组装类路径全部同属一个 source 且不与落盘根路径混用（违反 = 抛错不提交）；
 * 纯落盘根路径/无路径 = undefined（source 省略）。无法归类的路径（首段既非组装源
 * 也非落盘四根）不在此判非法，留给服务端机检。
 *
 * @param {Array<object>} segments 占位符段列（编辑器读出器产物）
 * @param {readonly string[]} sources 程序组装类 source 封闭枚举
 * @returns {string|undefined}
 */
export function deriveEntrySource(segments, sources) {
  const sourceSet = new Set(Array.isArray(sources) ? sources : []);
  const found = new Set();
  let hasDisk = false;
  for (const seg of Array.isArray(segments) ? segments : []) {
    if (!isPlainObject(seg) || seg.kind !== "entry") continue;
    const texts = [];
    for (const side of [seg.pass, seg.fail]) {
      if (!isPlainObject(side)) continue;
      texts.push(typeof side.template === "string" ? side.template : "");
      for (const branch of Array.isArray(side.branches) ? side.branches : []) {
        texts.push(isPlainObject(branch) && typeof branch.template === "string" ? branch.template : "");
      }
    }
    for (const text of texts) {
      for (const token of splitPathCalls(text)) {
        if (token.type !== "path") continue;
        const m = ASSEMBLED_PATH_RE.exec(token.value);
        if (m !== null && sourceSet.has(m[1])) {
          found.add(m[1]);
          continue;
        }
        if (DISK_ROOTS.includes(token.value.split(/[.[]/, 1)[0])) hasDisk = true;
      }
    }
  }
  if (found.size > 1) {
    throw new Error(`占位符混用多个组装源（${[...found].join("、")}）：全部组装路径必须同属一个 source`);
  }
  if (found.size === 1 && hasDisk) {
    throw new Error(`占位符混用组装源（${[...found][0]}）与落盘四根路径：一个占位符只能取一类`);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

// ---------------------------------------------------------------------------
// chip 序列化（模板文本 ↔ 文本/路径 token 序列）
// ---------------------------------------------------------------------------

/** 路径调用词法镜像（与 src/compile/placeholders.ts PATH_CALL_RE 同则，变更需两侧同步）。 */
const PATH_CALL_RE = /\{([\p{L}_][\p{L}\p{N}_.\[\]*-]*)\}/gu;

/**
 * 模板文本 → token 序列（{type:"text"|"path", value}；path 值不含花括号，按出现顺序）。
 * 非路径调用形态的花括号（空格/冒号/双花括号等）原样留在 text token。
 */
export function splitPathCalls(text) {
  const tokens = [];
  let last = 0;
  for (const m of text.matchAll(PATH_CALL_RE)) {
    if (m.index > last) tokens.push({ type: "text", value: text.slice(last, m.index) });
    tokens.push({ type: "path", value: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) tokens.push({ type: "text", value: text.slice(last) });
  return tokens;
}

/** token 序列 → 模板文本（path token 回填 {…}；splitPathCalls 的逆，往返恒等）。 */
export function joinPathTokens(tokens) {
  return tokens.map((t) => (t.type === "path" ? `{${t.value}}` : t.value)).join("");
}

// ---------------------------------------------------------------------------
// 排序键（sortBy）读写规范化与最小化序列化
// ---------------------------------------------------------------------------

/**
 * 将 `undefined | SortKey | SortKey[]` 规范化为编辑器行列表 `{ path, type, dir }[]`。
 * 过滤无效项（非纯对象或空路径）；`type` 规范为 `"" | "number" | "string"`（缺省为 `""` 自动推断），
 * `dir` 规范为 `"asc" | "desc"`（缺省为 `"asc"` 升序）。
 *
 * @param {object|Array<object>|null|undefined} spec 原始 sortBy 配置
 * @returns {Array<{path: string, type: ""|"number"|"string", dir: "asc"|"desc"}>}
 */
export function normalizeSortSpec(spec) {
  if (spec === undefined || spec === null) return [];
  const rawList = Array.isArray(spec) ? spec : isPlainObject(spec) ? [spec] : [];
  const out = [];
  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const path = typeof item.path === "string" ? item.path.trim() : "";
    if (path === "") continue;
    const type = item.type === "number" || item.type === "string" ? item.type : "";
    const dir = item.dir === "desc" ? "desc" : "asc";
    out.push({ path, type, dir });
  }
  return out;
}

/**
 * 将编辑器读取的行列表序列化为 wire `sortBy`：
 * - 跳过 `path.trim() === ""` 的空行；自动剥除不小心带上的首尾 `{` / `}`；
 * - 0 条有效排序键 → `undefined`（省略）；
 * - 1 条有效排序键 → 单个 `SortKey` 对象（省略默认的 `type` 与 `"asc"` 方向）；
 * - 2 条及以上有效排序键 → `SortKey[]` 数组。
 *
 * @param {Array<{path?: string|null, type?: string|null, dir?: string|null}>|null|undefined} rows
 * @returns {object|Array<object>|undefined}
 */
export function serializeSortSpec(rows) {
  if (!Array.isArray(rows)) return undefined;
  const out = [];
  for (const row of rows) {
    if (!isPlainObject(row)) continue;
    const rawPath = typeof row.path === "string" ? row.path.trim() : "";
    const path = rawPath.replace(/^\{+|\}+$/g, "").trim();
    if (path === "") continue;
    const key = { path };
    if (row.type === "number" || row.type === "string") key.type = row.type;
    if (row.dir === "desc") key.dir = "desc";
    out.push(key);
  }
  if (out.length === 0) return undefined;
  if (out.length === 1) return out[0];
  return out;
}

/**
 * 工作副本条目列表 → placeholders.json 保存载荷：
 * - 前端预检空名 / 重名 / 零段 / source 混用；
 * - 仅落盘条目段（kind === "entry" 且无 source）保留非默认的 activeOnly（false）、
 *   expandRef（false）、dedupeRef（true）；默认值与组装类占位符一律省略以保持旧文件零差异。
 *
 * @param {Array<object>} entries
 * @param {readonly string[]} sources
 * @returns {Record<string, object>}
 */
export function buildPlaceholderCatalog(entries, sources) {
  const catalog = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = typeof entry?.key === "string" ? entry.key.trim() : "";
    if (key === "") throw new Error("存在空占位符名");
    if (key in catalog) throw new Error(`占位符名重复: ${key}`);
    if (!Array.isArray(entry.segments) || entry.segments.length === 0) {
      throw new Error(`占位符 "${key}" 至少需要一段（条目或静态文本）`);
    }
    // source 由全部路径调用推导（组装类全同一 source 且不混落盘根，否则本地报错不提交）
    let source;
    try {
      source = deriveEntrySource(entry.segments, sources);
    } catch (err) {
      throw new Error(`占位符 "${key}"：${err.message}`, { cause: err });
    }
    const isPerPlaceholder = entry.traversal === "per-placeholder";
    const allowDiskOpts = source === undefined;
    const segments = entry.segments.map((seg) => {
      if (!seg || seg.kind !== "entry") return seg;
      const {
        order: _dropOrder,
        sortBy: rawSegSort,
        skipIfEmpty,
        activeOnly,
        expandRef,
        dedupeRef,
        ...rest
      } = seg;
      const base = { ...rest };
      if (skipIfEmpty === true) base.skipIfEmpty = true;
      if (allowDiskOpts) {
        if (activeOnly === false) base.activeOnly = false;
        if (expandRef === false) base.expandRef = false;
        if (dedupeRef === true) base.dedupeRef = true;
        if (!isPerPlaceholder) {
          const segSort = serializeSortSpec(normalizeSortSpec(rawSegSort));
          if (segSort !== undefined) base.sortBy = segSort;
        }
      }
      return base;
    });
    const topSort = isPerPlaceholder && allowDiskOpts
      ? serializeSortSpec(normalizeSortSpec(entry.sortBy))
      : undefined;
    catalog[key] = {
      description: entry.description ?? "",
      ...(source !== undefined ? { source } : {}),
      ...(isPerPlaceholder ? { traversal: "per-placeholder" } : {}),
      ...(topSort !== undefined ? { sortBy: topSort } : {}),
      segments,
    };
  }
  return catalog;
}
