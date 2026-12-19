/**
 * TAG 附加文件（vars-tags.json）编辑数据核心（纯逻辑，零 DOM 零网络，node:test 可直接 import）。
 *
 * 服务世界页「TAG 附加」子区：按 vars-template 声明树投影编辑视图（无实例列——结构化
 * 数组/键值映射节点以 {tags, array} / {tags, map} 形式整型挂载，扇出到元素结构全部
 * 末端（[*] 占位）；另可在数组/映射节点下以 element.children 对元素子字段细粒度挂载，
 * 路径形如 items[*].name / equipments.head[*].lore_note），每个节点成对携带正向附加
 * tags 与负向移除 detags（{name, level} | {category, level}，level 1-19 整数；名称下拉
 * 给出内置系统 TAG 与已有名称建议，自由输入不受限——与实例 tags 编辑同一口径）。根声明 = 服务端
 * 框架声明（GET /api/framework：代码持有的框架字段，含数组内联元素结构）与作者模板
 * （vars-template）深合并；框架节点同样可挂附加条目——与服务端 parseVarsTags 按并入后
 * 根校验的口径一致。系统沿途容器/数组下的作者分叉（如 location.region、
 * world.time.season）与系统节点同树可见、可直接挂 TAG。本模块不再持有手写声明镜像。
 *
 * 工作副本 = 调用方深拷贝的 {world, character} 两附加根；编辑原地作用于副本：
 * - setNodeTags / setNodeDetags(root, path, entries)：整条目表替换——路径先对拍模板
 *   （不存在即抛；数组/映射节点本身 = 整型挂载，`[*]` 段穿越到元素子字段），沿途物化
 *   稀疏节点，空条目 + 空子树回剪（保持文件稀疏）；path = "" = 根节点自身条目（根挂
 *   条目 = 级联到该根全部末端；character 根可挂 {category:"cid"} 按属主分发）；
 * - 数组/映射节点：array / map 值 = 元素类型名（内联元素结构为 "*"）；已存在 children
 *   旧形态时拒绝整型覆盖（不丢数据）；元素子字段挂载稀疏物化为
 *   {array|map: 类型名, element: {children: {子字段: 节点}}}；
 * - renameSubtree：变量节点改名时迁移同父下的附加子树（键序保留）；
 * - removeSubtree：变量节点删除时摘除附加子树并回剪空祖先；
 * - getPayload() 出保存载荷（PUT vars-tags 的请求体；服务端 parseVarsTags 对拍同包
 *   模板仍是最终闸）。
 */

import { classifyRawDecl, isPlainObject, mergeRawDeclChildren } from "./var-decl-model.js";

/** 内容侧 TAG 等级硬范围上界（20 级为系统全知强制独占层，禁止任何挂载）。 */
const MAX_TAG_LEVEL = 19;

const SEG_RE = /^([^[\]]+?)(?:\[(\d+|\*)\])?$/;

/**
 * 路径拆段：`键` = 普通子键，`键[数字]` / `键[*]` = 数组/映射元素层入口。
 * 每段 = {key, index}（index = 是否元素层入口）；非法段 = 抛错。
 */
function splitSegs(path) {
  if (path === "") return [];
  const out = [];
  for (const raw of path.split(".")) {
    const m = SEG_RE.exec(raw);
    if (m === null) throw new Error(`路径 "${path}" 含非法段 "${raw}"（下标语法：键[数字] / 键[*]）`);
    out.push({ key: m[1], index: m[2] !== undefined });
  }
  return out;
}

/** 附加条目校验：{name 非空, level 1-19 整数} | {category 非空, level 1-19 整数}（恰居其一）。 */
function validateEntries(entries, at) {
  if (!Array.isArray(entries)) throw new Error(`附加条目须为数组（${at}）`);
  for (const e of entries) {
    if (!isPlainObject(e)) throw new Error(`附加条目形状非法（${at}）`);
    const hasName = typeof e.name === "string" && e.name !== "";
    const hasCategory = typeof e.category === "string" && e.category !== "";
    if (hasName === hasCategory) throw new Error(`附加条目须恰居 name/category 其一（${at}）`);
    if (!Number.isInteger(e.level) || e.level < 1 || e.level > MAX_TAG_LEVEL) {
      throw new Error(`附加条目 level 须为 1-19 整数（${at}）`);
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 模型工厂
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {object} deps.template vars-template 原始声明树（只读对拍，不编辑）
 * @param {object} deps.varsTags vars-tags 工作副本（{world, character}；编辑直接改它）
 * @param {object} [deps.framework] GET /api/framework 载荷（框架字段原始声明；缺省 = 只按作者模板）
 */
export function createVarsTagsModel({ template, varsTags, framework }) {
  if (!isPlainObject(template)) throw new Error("变量模板须为对象");
  if (!isPlainObject(varsTags)) throw new Error("TAG 附加文件须为对象");
  const fw = isPlainObject(framework) ? framework : {};
  const FRAMEWORK = {
    world: isPlainObject(fw.world) ? fw.world : {},
    character: isPlainObject(fw.character) ? fw.character : {},
  };
  for (const root of ["world", "character"]) {
    if (varsTags[root] === undefined) varsTags[root] = {};
    if (!isPlainObject(varsTags[root])) throw new Error(`TAG 附加根 "${root}" 须为对象`);
  }

  function templateRootChildren(root) {
    const info = classifyRawDecl(template[root]);
    const author = info !== null && info.kind === "container" ? info.children : {};
    // 根声明 = 框架声明与作者子树深合并（系统键序在前，作者扩展子节点随后）
    return mergeRawDeclChildren(FRAMEWORK[root === "world" ? "world" : "character"], author);
  }

  function typeChildren(typeName) {
    const types = isPlainObject(template.types) ? template.types : {};
    const info = classifyRawDecl(types[typeName]);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /** 数组/映射节点元素结构子键表（引用类型经类型区，内联直接取；不可解析 = null）。 */
  function elementChildrenOf(info) {
    return info.elementType !== undefined ? typeChildren(info.elementType) : info.elementChildren;
  }

  /**
   * 根内点分路径 → 声明信息；`键[数字]` / `键[*]` 段在按键解析后穿越数组/映射元素结构到
   * element.children（不可解析 = null）。路径止于元素层本身 = null（元素层不单独挂载）。
   */
  function resolveDecl(root, path, allowTrailingElement = false) {
    const segs = splitSegs(path);
    let children = templateRootChildren(root);
    if (children === null) return null;
    if (segs.length === 0) return { kind: "container", children };
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const raw = children[seg.key];
      if (raw === undefined) return null;
      const info = classifyRawDecl(raw);
      if (info === null) return null;
      if (!seg.index) {
        if (i === segs.length - 1) return info;
        if (info.kind === "container") {
          children = info.children;
          continue;
        }
        return null; // 数组/映射必须带元素层段，末端不可穿越
      }
      if (info.kind !== "array" && info.kind !== "map") return null;
      const element = elementChildrenOf(info);
      if (element === null) return null;
      if (i === segs.length - 1) return allowTrailingElement ? info : null; // 元素层本身不挂载
      children = element;
    }
    return null;
  }

  /**
   * 附加根上按声明路径取已有节点（数组/映射层 = 整型节点或 element 容器；无 = null）。
   * 路径止于元素层本身 = null。
   */
  function tagsNodeAt(root, path) {
    let node = varsTags[root];
    let container = null;
    for (const seg of splitSegs(path)) {
      if (node === null) {
        if (!isPlainObject(container) || !isPlainObject(container[seg.key])) return null;
        node = container[seg.key];
        container = null;
      } else {
        const next = isPlainObject(node.children) ? node.children[seg.key] : undefined;
        if (!isPlainObject(next)) return null;
        node = next;
      }
      if (seg.index) {
        if (!isPlainObject(node.element) || !isPlainObject(node.element.children)) return null;
        container = node.element.children;
        node = null;
      }
    }
    return node;
  }

  /** 节点已挂正向条目（无节点/无 tags = 空表；副本防外部 mutate 视图）。 */
  function entriesAt(root, path) {
    const node = tagsNodeAt(root, path);
    return node !== null && Array.isArray(node.tags) ? node.tags.map((e) => ({ ...e })) : [];
  }

  /** 节点已挂负向条目（无节点/无 detags = 空表；副本防外部 mutate 视图）。 */
  function detagsAt(root, path) {
    const node = tagsNodeAt(root, path);
    return node !== null && Array.isArray(node.detags) ? node.detags.map((e) => ({ ...e })) : [];
  }

  /** 节点是否仍有存活内容（条目 / 普通子树 / 元素子字段任一非空）。 */
  function nodeAlive(node) {
    const hasTags = Array.isArray(node.tags) && node.tags.length > 0;
    const hasDetags = Array.isArray(node.detags) && node.detags.length > 0;
    const hasChildren = isPlainObject(node.children) && Object.keys(node.children).length > 0;
    const hasElement = isPlainObject(node.element) && isPlainObject(node.element.children) && Object.keys(node.element.children).length > 0;
    return hasTags || hasDetags || hasChildren || hasElement;
  }

  /** 递归回剪：自底向上摘掉空节点、空 children / element 壳（整型标记随空条目一起摘）。 */
  function pruneNode(node) {
    if (!isPlainObject(node)) return false;
    if (isPlainObject(node.children)) {
      for (const [key, child] of Object.entries(node.children)) {
        if (!pruneNode(child)) delete node.children[key];
      }
      if (Object.keys(node.children).length === 0) delete node.children;
    }
    if (isPlainObject(node.element)) {
      if (isPlainObject(node.element.children)) {
        for (const [key, child] of Object.entries(node.element.children)) {
          if (!pruneNode(child)) delete node.element.children[key];
        }
        if (Object.keys(node.element.children).length === 0) delete node.element.children;
      }
      if (!isPlainObject(node.element.children)) delete node.element;
    }
    return nodeAlive(node);
  }

  /** 回剪整个附加根（保持文件稀疏）。 */
  function prune(root) {
    pruneNode(varsTags[root]);
  }

  /**
   * 定位路径末段的父容器（普通 children 或元素 element.children）；不存在 = null。
   * @returns {{container: object, key: string} | null}
   */
  function locateParent(root, segs) {
    let node = varsTags[root];
    let container = null;
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i];
      if (node === null) {
        if (!isPlainObject(container) || !isPlainObject(container[seg.key])) return null;
        node = container[seg.key];
        container = null;
      } else {
        const next = isPlainObject(node.children) ? node.children[seg.key] : undefined;
        if (!isPlainObject(next)) return null;
        node = next;
      }
      if (seg.index) {
        if (!isPlainObject(node.element) || !isPlainObject(node.element.children)) return null;
        container = node.element.children;
        node = null;
      }
    }
    const last = segs[segs.length - 1];
    if (last === undefined || last.index) return null;
    if (node === null) return isPlainObject(container) ? { container, key: last.key } : null;
    return isPlainObject(node.children) ? { container: node.children, key: last.key } : null;
  }

  /** 路径沿途稀疏物化节点（元素层建 element.children 容器）；返回叶子节点。 */
  function materializeNode(root, segs) {
    let node = varsTags[root];
    let container = null;
    for (const seg of segs) {
      if (node === null) {
        if (!isPlainObject(container[seg.key])) container[seg.key] = {};
        node = container[seg.key];
        container = null;
      } else {
        if (!isPlainObject(node.children)) node.children = {};
        if (!isPlainObject(node.children[seg.key])) node.children[seg.key] = {};
        node = node.children[seg.key];
      }
      if (seg.index) {
        if (!isPlainObject(node.element)) node.element = {};
        if (!isPlainObject(node.element.children)) node.element.children = {};
        container = node.element.children;
        node = null;
      }
    }
    return node;
  }

  // ---- 视图模型构建 ---------------------------------------------------------

  /**
   * 声明子树 → 附加编辑视图节点（tagsTerminal / tagsContainer / tagsArray / tagsMap）。
   * 每个节点同时出 entries（正向 tags）与 detags（负向移除）；数组与映射节点的内联
   * 元素结构以 children 投影（路径 `键[*].字段`，细粒度挂载）。
   */
  function buildNode(root, key, path, raw) {
    const info = classifyRawDecl(raw);
    if (info === null) {
      return { key, path, kind: "unknown", display: JSON.stringify(raw) ?? "undefined" };
    }
    if (info.kind === "terminal") {
      return {
        key, path,
        kind: "tagsTerminal",
        valueType: info.valueType,
        entries: entriesAt(root, path),
        detags: detagsAt(root, path),
      };
    }
    if (info.kind === "array" || info.kind === "map") {
      const node = tagsNodeAt(root, path);
      const hasLegacyChildren = node !== null && node[info.kind] === undefined && isPlainObject(node.children);
      const view = {
        key, path,
        kind: info.kind === "map" ? "tagsMap" : "tagsArray",
        elementType: info.elementType ?? null,
        entries: hasLegacyChildren ? [] : entriesAt(root, path),
        detags: hasLegacyChildren ? [] : detagsAt(root, path),
        hasLegacyChildren,
        children: [],
      };
      if (info.kind === "map") view.keys = info.keys ?? null;
      if (isPlainObject(info.elementChildren)) {
        view.children = Object.entries(info.elementChildren).map(([childKey, childRaw]) =>
          buildNode(root, childKey, `${path}[*].${childKey}`, childRaw),
        );
      }
      return view;
    }
    return {
      key, path, kind: "tagsContainer",
      entries: entriesAt(root, path),
      detags: detagsAt(root, path),
      children: Object.entries(info.children).map(([childKey, childRaw]) =>
        buildNode(root, childKey, path === "" ? childKey : `${path}.${childKey}`, childRaw),
      ),
    };
  }

  // ---- 对外接口 -------------------------------------------------------------

  return {
    /** 根列表（世界 / 角色共享模板；切换分页用）。 */
    listRoots() {
      return [
        { id: "world", label: "世界" },
        { id: "character", label: "角色（共享模板）" },
      ];
    },

    /** 构建根附加编辑视图：{root, rootEntries, rootDetags, children}（根节点自身条目单列）。 */
    buildRootView(root) {
      const children = templateRootChildren(root);
      return {
        root,
        rootEntries: entriesAt(root, ""),
        rootDetags: detagsAt(root, ""),
        children:
          children === null
            ? []
            : Object.entries(children).map(([key, raw]) => buildNode(root, key, key, raw)),
      };
    },

    /** 节点已挂正向条目（副本；无 = 空表）。 */
    entriesAt(root, path) {
      return entriesAt(root, path);
    },

    /** 节点已挂负向条目（副本；无 = 空表）。 */
    detagsAt(root, path) {
      return detagsAt(root, path);
    },

    /**
     * 节点正向条目整条目表替换（空表 = 摘条目并稀疏回剪）。
     * 数组/映射节点 = 整型挂载（{tags, array} / {tags, map}，值为元素类型名/内联为 "*"）；
     * 已存在 children 旧形态即拒（不丢数据）。
     */
    setNodeTags(root, path, entries) {
      writeEntries(root, path, "tags", entries);
    },

    /** 节点负向条目整条目表替换（与 setNodeTags 对称；空表 = 摘 detags 并稀疏回剪）。 */
    setNodeDetags(root, path, entries) {
      writeEntries(root, path, "detags", entries);
    },

    /**
     * 摘除指定路径及其全部附加子树并稀疏回剪空祖先（变量节点被删时同步清理残留附加）。
     * path 为空串仅清空根自身条目；路径不存在静默无副作用。
     */
    removeSubtree(root, path) {
      if (root !== "world" && root !== "character") return;
      const segs = splitSegs(typeof path === "string" ? path : "");
      if (segs.length === 0) {
        delete varsTags[root].tags;
        delete varsTags[root].detags;
        return;
      }
      const parent = locateParent(root, segs);
      if (parent === null || !Object.hasOwn(parent.container, parent.key)) return;
      delete parent.container[parent.key];
      prune(root);
    },

    /**
     * 变量节点改名同步迁移附加子树：把 oldPath 对应节点在同父下改键为 newKey
     * （键序原地保留，不丢任何已挂载 TAG 附加）。路径不存在 / 目标键已存在 = 静默跳过。
     */
    renameSubtree(root, oldPath, newKey) {
      if (root !== "world" && root !== "character") return;
      if (typeof newKey !== "string" || newKey === "") return;
      const segs = splitSegs(typeof oldPath === "string" ? oldPath : "");
      if (segs.length === 0) return; // 根节点无键可改
      const parent = locateParent(root, segs);
      if (parent === null) return;
      const oldKey = segs[segs.length - 1].key;
      if (!Object.hasOwn(parent.container, oldKey)) return;
      if (oldKey === newKey || Object.hasOwn(parent.container, newKey)) return;
      const entries = Object.entries(parent.container).map(([key, value]) =>
        key === oldKey ? [newKey, value] : [key, value],
      );
      for (const key of Object.keys(parent.container)) delete parent.container[key];
      for (const [key, value] of entries) parent.container[key] = value;
    },

    /** 保存载荷：编辑后的附加文件工作副本本体（{world, character}）。 */
    getPayload() {
      return varsTags;
    },
  };

  /**
   * 条目表写入（正向 / 负向对称）：先对拍模板，再整表替换并稀疏回剪。
   * 正向写入数组/映射节点时同时落整型标记；空表摘条目与整型标记。
   */
  function writeEntries(root, path, prop, entries) {
    const at = path === "" ? "<根>" : path;
    const list = validateEntries(entries, at).map((e) => ({ ...e }));
    const info = resolveDecl(root, path);
    if (info === null) throw new Error(`路径 "${path}" 在模板中不可解析`);
    // 数组/映射节点恒带整型标记（无论正向 / 负向 / 元素子字段挂载），与服务端同构校验一致
    const integral = info.kind === "array" || info.kind === "map" ? info.kind : null;
    if (integral !== null) {
      const existing = tagsNodeAt(root, path);
      if (existing !== null && existing[integral] === undefined && isPlainObject(existing.children)) {
        throw new Error(`路径 "${path}" 存在 children 旧形态附加（本编辑器不管理），拒绝整型覆盖`);
      }
    }
    if (list.length === 0) {
      const node = tagsNodeAt(root, path);
      if (node !== null) delete node[prop];
      prune(root);
      return;
    }
    const segs = splitSegs(path);
    const node = materializeNode(root, segs);
    // 沿途数组/映射节点补整型标记（元素子字段挂载时同样要求父数组节点带 array/map 键）
    let declPath = "";
    for (const seg of segs) {
      declPath = declPath === "" ? seg.key : `${declPath}.${seg.key}`;
      if (!seg.index) continue;
      // 本段 = 数组/映射节点（尾随元素层入口不算穿越）
      const ancestorInfo = resolveDecl(root, declPath, true);
      if (ancestorInfo === null || (ancestorInfo.kind !== "array" && ancestorInfo.kind !== "map")) continue;
      const ancestorNode = tagsNodeAt(root, declPath);
      if (ancestorNode === null) continue;
      if (ancestorNode[ancestorInfo.kind] === undefined && isPlainObject(ancestorNode.children)) {
        throw new Error(`路径 "${declPath}" 存在 children 旧形态附加（本编辑器不管理），拒绝整型覆盖`);
      }
      ancestorNode[ancestorInfo.kind] = ancestorInfo.elementType ?? "*";
      // 后续段在元素作用域内：声明路径补 [*]
      declPath = `${declPath}[*]`;
    }
    if (integral !== null) {
      delete node.children; // 整型形态与 children 互斥（上面已拒旧形态，此为防御）
      node[integral] = info.elementType ?? "*";
    }
    node[prop] = list;
  }
}

/**
 * 收集编辑器 TAG 名称 datalist 建议候选（纯 UI 提示，自由输入不受限）：
 * framework.systemTags 内置系统 TAG + varsTags 中已出现过的条目名（去重保序）。
 */
export function collectTagNameCandidates(framework, varsTags) {
  const out = [];
  const seen = new Set();
  const add = (name) => {
    if (typeof name !== "string" || name.length === 0 || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  if (framework !== null && typeof framework === "object" && Array.isArray(framework.systemTags)) {
    for (const name of framework.systemTags) add(name);
  }
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const listKey of ["tags", "detags"]) {
      const list = node[listKey];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (entry !== null && typeof entry === "object" && typeof entry.name === "string") {
          add(entry.name);
        }
      }
    }
    if (node.children !== null && typeof node.children === "object") walk(node.children);
    if (node.element !== null && typeof node.element === "object") walk(node.element);
  };
  if (varsTags !== null && typeof varsTags === "object") {
    walk(varsTags.world);
    walk(varsTags.character);
  }
  return out;
}
