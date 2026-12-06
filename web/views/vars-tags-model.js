/**
 * TAG 附加文件（vars-tags.json）编辑数据核心（纯逻辑，零 DOM 零网络，node:test 可直接 import）。
 *
 * 服务世界页「TAG 附加」子区：按 vars-template 声明树投影编辑视图（无实例列——结构化
 * 数组/键值映射节点以 {tags, array} / {tags, map} 形式整型挂载，扇出到元素结构全部
 * 末端（[*] 占位），不展开元素），每个节点可挂附加条目（{name, level} | {category, level}，
 * level 1-7 整数；名称下拉自同包 tags.json 注册表，自由输入不受限——与实例 tags 编辑
 * 同一口径）。根声明 = 服务端框架声明（GET /api/framework：代码持有的框架字段，含数组
 * 内联元素结构）+ 作者模板（vars-template）合并；框架节点同样可挂附加条目——与服务端
 * parseVarsTags 按并入后根校验的口径一致。本模块不再持有手写声明镜像。
 *
 * 工作副本 = 调用方深拷贝的 {world, character} 两附加根；编辑原地作用于副本：
 * - setNodeTags(root, path, entries)：整条目表替换——路径先对拍模板（不存在即抛；
 *   数组/映射节点不穿越，指向它们 = 整型挂载），沿途物化稀疏节点，空条目 + 空子树回剪
 *   （保持文件稀疏）；path = "" = 根节点自身条目（根挂条目 = 级联到该根全部末端；
 *   character 根可挂 {category:"cid"} 按属主分发）；
 * - 数组/映射节点：array / map 值 = 元素类型名（内联元素结构为 "*"）；已存在 children
 *   旧形态时拒绝整型覆盖（不丢数据）；
 * - renameSubtree：变量节点改名时迁移同父下的附加子树（键序保留）；
 * - removeSubtree：变量节点删除时摘除附加子树并回剪空祖先；
 * - getPayload() 出保存载荷（PUT vars-tags 的请求体；服务端 parseVarsTags 对拍同包
 *   模板仍是最终闸）。
 */

import { classifyRawDecl, isPlainObject } from "./var-decl-model.js";

function splitPath(path) {
  return path === "" ? [] : path.split(".");
}

/** 附加条目校验：{name 非空, level 1-7 整数} | {category 非空, level 1-7 整数}（恰居其一）。 */
function validateEntries(entries, at) {
  if (!Array.isArray(entries)) throw new Error(`附加条目须为数组（${at}）`);
  for (const e of entries) {
    if (!isPlainObject(e)) throw new Error(`附加条目形状非法（${at}）`);
    const hasName = typeof e.name === "string" && e.name !== "";
    const hasCategory = typeof e.category === "string" && e.category !== "";
    if (hasName === hasCategory) throw new Error(`附加条目须恰居 name/category 其一（${at}）`);
    if (!Number.isInteger(e.level) || e.level < 1 || e.level > 7) {
      throw new Error(`附加条目 level 须为 1-7 整数（${at}）`);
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
    // 根声明 = 框架声明（框架字段键序在前）+ 作者子树（同名冲突服务端已拒装）
    return { ...FRAMEWORK[root === "world" ? "world" : "character"], ...author };
  }

  function typeChildren(typeName) {
    const types = isPlainObject(template.types) ? template.types : {};
    const info = classifyRawDecl(types[typeName]);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /** 根内点分路径 → 声明信息（数组/映射不穿越——附加树按声明层呈现，整型挂载点；不可解析 = null）。 */
  function resolveDecl(root, path) {
    const segs = splitPath(path);
    let children = templateRootChildren(root);
    if (children === null) return null;
    if (segs.length === 0) return { kind: "container", children };
    let info = null;
    for (let i = 0; i < segs.length; i++) {
      const raw = children[segs[i]];
      info = raw === undefined ? null : classifyRawDecl(raw);
      if (info === null) return null;
      if (i === segs.length - 1) return info;
      if (info.kind === "container") {
        children = info.children;
      } else {
        return null; // 穿越末端/数组
      }
    }
    return info;
  }

  /** 附加根上按声明路径取已有节点（数组层 = {array} 整型节点本身；无 = null）。 */
  function tagsNodeAt(root, path) {
    let node = varsTags[root];
    for (const seg of splitPath(path)) {
      if (!isPlainObject(node) || !isPlainObject(node.children)) return null;
      const next = node.children[seg];
      if (!isPlainObject(next)) return null;
      node = next;
    }
    return node;
  }

  /** 节点已挂条目（无节点/无 tags = 空表；副本防外部 mutate 视图）。 */
  function entriesAt(root, path) {
    const node = tagsNodeAt(root, path);
    return node !== null && Array.isArray(node.tags) ? node.tags.map((e) => ({ ...e })) : [];
  }

  /** 稀疏回剪：沿路径自底向上摘掉 无 tags 且无 children 的空节点（空壳 children 键顺手摘）。 */
  function prune(root, path) {
    const segs = splitPath(path);
    const chain = [varsTags[root]];
    for (const seg of segs) {
      const next = chain[chain.length - 1].children?.[seg];
      if (!isPlainObject(next)) return;
      chain.push(next);
    }
    for (let i = segs.length; i >= 1; i--) {
      const node = chain[i];
      const hasTags = Array.isArray(node.tags) && node.tags.length > 0;
      const hasChildren = isPlainObject(node.children) && Object.keys(node.children).length > 0;
      // 整型节点（{tags, array} / {tags, map} 形式）有条目即活；普通节点有条目或有子树即活
      const alive = node.array !== undefined || node.map !== undefined ? hasTags : hasTags || hasChildren;
      if (alive) {
        if (!hasChildren) delete node.children;
        return;
      }
      delete chain[i - 1].children[segs[i - 1]];
      if (Object.keys(chain[i - 1].children).length === 0) delete chain[i - 1].children;
    }
  }

  // ---- 视图模型构建 ---------------------------------------------------------

  /**
   * 声明子树 → 附加编辑视图节点（tagsTerminal / tagsContainer / tagsArray / tagsMap）。
   * 数组与映射不展开：entries = 整型（{array} / {map} 形式）条目；存在 children 旧形态时
   * hasLegacyChildren 标记（整型挂载被拒，旧子树原样保留不丢数据）。
   */
  function buildNode(root, key, path, raw) {
    const info = classifyRawDecl(raw);
    if (info === null) {
      return { key, path, kind: "unknown", display: JSON.stringify(raw) ?? "undefined" };
    }
    if (info.kind === "terminal") {
      return { key, path, kind: "tagsTerminal", valueType: info.valueType, entries: entriesAt(root, path) };
    }
    if (info.kind === "array" || info.kind === "map") {
      const node = tagsNodeAt(root, path);
      const hasLegacyChildren = node !== null && node[info.kind] === undefined && isPlainObject(node.children);
      const view = {
        key, path,
        kind: info.kind === "map" ? "tagsMap" : "tagsArray",
        elementType: info.elementType ?? null,
        entries: hasLegacyChildren ? [] : entriesAt(root, path),
        hasLegacyChildren,
      };
      if (info.kind === "map") view.keys = info.keys ?? null;
      return view;
    }
    return {
      key, path, kind: "tagsContainer",
      entries: entriesAt(root, path),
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

    /** 构建根附加编辑视图：{root, rootEntries, children}（rootEntries = 根节点自身条目）。 */
    buildRootView(root) {
      const children = templateRootChildren(root);
      return {
        root,
        rootEntries: entriesAt(root, ""),
        children:
          children === null
            ? []
            : Object.entries(children).map(([key, raw]) => buildNode(root, key, key, raw)),
      };
    },

    /**
     * 节点附加条目整条目表替换（空表 = 摘条目并稀疏回剪）。
     * 数组/映射节点 = 整型挂载（{tags, array} / {tags, map}，值为元素类型名/内联为 "*"）；
     * 已存在 children 旧形态即拒（不丢数据）。
     */
    setNodeTags(root, path, entries) {
      const list = validateEntries(entries, path === "" ? "<根>" : path).map((e) => ({ ...e }));
      const info = resolveDecl(root, path);
      if (info === null) throw new Error(`路径 "${path}" 在模板中不可解析`);
      const integral = info.kind === "array" || info.kind === "map" ? info.kind : null;
      if (integral !== null) {
        const existing = tagsNodeAt(root, path);
        if (existing !== null && existing[integral] === undefined && isPlainObject(existing.children)) {
          throw new Error(`路径 "${path}" 存在 children 旧形态附加（本编辑器不管理），拒绝整型覆盖`);
        }
      }
      if (list.length === 0) {
        const node = tagsNodeAt(root, path);
        if (node !== null) {
          delete node.tags;
          // 声明不再是数组/映射时，残留的整型键一并摘除
          for (const key of ["array", "map"]) {
            if (node[key] !== undefined && key !== integral) delete node[key];
          }
        }
        prune(root, path);
        return;
      }
      // 沿途物化稀疏节点
      let node = varsTags[root];
      for (const seg of splitPath(path)) {
        if (!isPlainObject(node.children)) node.children = {};
        if (!isPlainObject(node.children[seg])) node.children[seg] = {};
        node = node.children[seg];
      }
      if (integral !== null) {
        delete node.children; // 整型形态与 children 互斥（上面已拒旧形态，此为防御）
        node[integral] = info.elementType ?? "*";
      }
      node.tags = list;
    },

    /**
     * 摘除指定路径及其全部附加子树并稀疏回剪空祖先（变量节点被删时同步清理残留附加）。
     * path 为空串仅清空根自身 tags；路径不存在静默无副作用。
     */
    removeSubtree(root, path) {
      if (root !== "world" && root !== "character") return;
      const segs = splitPath(typeof path === "string" ? path : "");
      if (segs.length === 0) {
        delete varsTags[root].tags;
        return;
      }
      let parent = varsTags[root];
      for (let i = 0; i < segs.length - 1; i++) {
        if (!isPlainObject(parent?.children)) return;
        parent = parent.children[segs[i]];
        if (!isPlainObject(parent)) return;
      }
      const leafKey = segs[segs.length - 1];
      if (!isPlainObject(parent?.children) || !Object.hasOwn(parent.children, leafKey)) return;
      delete parent.children[leafKey];
      if (Object.keys(parent.children).length === 0) delete parent.children;
      prune(root, segs.slice(0, -1).join("."));
    },

    /**
     * 变量节点改名同步迁移附加子树：把 oldPath 对应节点在同父 children 下改键为 newKey
     * （键序原地保留，不丢任何已挂载 TAG 附加）。路径不存在 / 目标键已存在 = 静默跳过。
     */
    renameSubtree(root, oldPath, newKey) {
      if (root !== "world" && root !== "character") return;
      if (typeof newKey !== "string" || newKey === "") return;
      const segs = splitPath(typeof oldPath === "string" ? oldPath : "");
      if (segs.length === 0) return; // 根节点无键可改
      let parent = varsTags[root];
      for (let i = 0; i < segs.length - 1; i++) {
        if (!isPlainObject(parent?.children)) return;
        parent = parent.children[segs[i]];
        if (!isPlainObject(parent)) return;
      }
      const oldKey = segs[segs.length - 1];
      if (!isPlainObject(parent?.children) || !Object.hasOwn(parent.children, oldKey)) return;
      if (oldKey === newKey || Object.hasOwn(parent.children, newKey)) return;
      const entries = Object.entries(parent.children).map(([key, value]) =>
        key === oldKey ? [newKey, value] : [key, value],
      );
      for (const key of Object.keys(parent.children)) delete parent.children[key];
      for (const [key, value] of entries) parent.children[key] = value;
    },

    /** 保存载荷：编辑后的附加文件工作副本本体（{world, character}）。 */
    getPayload() {
      return varsTags;
    },
  };
}
