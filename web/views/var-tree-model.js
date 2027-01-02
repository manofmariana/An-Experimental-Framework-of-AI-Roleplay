/**
 * 树状变量编辑器数据核心（纯逻辑，零 DOM 零网络，node:test 可直接 import）。
 *
 * 持有直编工作副本 {world, characters}（两域都是单树，角色树 = 该角色全部字段，
 * 末端 = {value, tags, formula?} 外壳）+ sys 根结构件（{varsTemplate, varsTags}）
 * + 服务端框架声明（GET /api/framework：{character, world, policies, systemTags, tagCategories}，
 * 原始声明 spec 与存在性/修改权策略表）。声明根 = 框架声明（框架字段，服务端唯一出处）
 * 与作者模板（sys.varsTemplate）合并；本模块不再持有任何手写声明镜像。
 *
 * 把实例树直接投影为单棵视图树（一棵树就是全部存储字段，末端外壳自带 tags）：
 * - 世界树与角色树都按框架声明 + 作者模板深合并后的同一棵树呈现；系统沿途容器/数组
 *   下的作者分叉（如 world.time.season）与系统节点同树可见、按策略表独立判定写权；
 * - 角色树 = 框架字段 + 作者变量同树，末端值从外壳直读（简写裸值容错为无外壳末端）；
 * - 结构化数组渲染为可折叠分支：元素可增删（增 = 按元素结构物化空元素追加；删 =
 *   按下标摘除），元素内字段按元素结构递归渲染；元素对象可携带隐藏 tags / detags 槽；
 * - 键值映射渲染为按键分支（封闭 keys 声明序优先，实例动态键随后；键名即分支键），
 *   条目内字段按元素结构递归渲染；条目对象可携带隐藏 tags / detags 槽；开放式映射
 *   （无封闭 keys 且非程序只读）开放动态键增删；
 * - 数组元素路径用 `键[下标]` 语法（如 items[0].name；通配 [*] 只出现在附加来源
 *   合并的查询变体中），映射条目路径用 `键.键名` 语法（如 stats.HP.current）；
 * - 修改权按服务端策略表（policies）判定：末端的 write = program 即「仅程序」——
 *   角色身份字段 {cid, isPlayer}、调度字段 {acted, action_used, group, channel, timer,
 *   appearance} 与 world.time.clock 一律只读，编辑器不渲染输入；写在程序维护的数组/
 *   映射内的末端同口径只读（整棵元素结构由程序持有）；其余路径（含 world.time 下作者
 *   新增的分叉与作者声明的 world.calendars）按声明自由可写。仅程序末端带「仅程序」
 *   徽记与只读提示；
 * - 全部实例节点（角色根、世界根、容器、数组元素、字典条目与末端）的内容侧 TAG 都是
 *   节点自身的隐藏槽 tags / detags（不占业务键名，渲染时跳过）：末端写外壳，其余写
 *   实例对象上的隐藏键；数组本体不挂载（JSON 数组无法持久化隐藏键），在元素上挂载；
 * - 从动末端 = 声明带 formula 或实例外壳带 formula：值只读，formula 出结构化只读标注；
 * - 实例缺声明的键（正常态不存在）以 unknown 只读节点呈现，不静默隐藏；
 * - 附加来源 tags（sys.varsTags 读取期合并结果）以只读 attachTags 呈现在每个末端
 *   节点上（「附加」徽记、不可删改）——解析逻辑是 src/vars/template.ts
 *   resolveAttachTags 的镜像（节点级扇出到全部后代末端/末端级单挂/数组整型挂载
 *   `[*]` 通配/元素子字段细粒度挂载/自顶向下叠加 tags 并扣除 detags/cid 类别按当前
 *   scope 角色 CID 分发，world 域无属主遇 cid 条目跳过）；
 *   **只作显示，绝不写进实例值**：工作副本、getPayload 保存载荷与 normalize 输入都不含
 *   附加来源条目。
 *
 * 本模型只做**实例状态编辑**（游玩页直编 modal）；声明树结构编辑（增删声明/类型区/
 * formula 声明）在世界页包级编辑，见 var-decl-model（共享原语亦由该模块出）。
 *
 * 编辑操作（全部先校验后落副本，非法即抛错，消息给编辑器错误行原样展示）：
 * - writeTerminalValue / writeTerminalTags / setNodeTags / setNodeDetags：末端写值（按
 *   声明 valueType 校验，nullable 末端收 null；从动拒写）与全类型实例节点隐藏槽编辑
 *   ——都直接落实例树（无侧车、无 typed 回写）；
 * - 容器整体写入（inactive 的 null 容器通道）：仅限声明子全为末端的容器（子字段齐全
 *   才落对象）；
 * - addRelationEntry / removeArrayElement：relations 条目增（按 cid 追加外壳元素）删
 *   （按下标摘除）；条目字段写值走 writeTerminalValue（`relations[i].字段`）；
 * - addArrayElement / removeArrayElement：结构化数组元素增删，只动实例不动模板。
 * - addMapEntry / removeMapEntry：开放式键值映射动态键增删，只动实例不动模板。
 */

import {
  HIDDEN_META_KEYS,
  VALUE_TYPES,
  classifyRawDecl,
  defaultValueFor,
  formulaViewOf,
  isDynamicKeyName,
  isIndexSegment,
  isPlainObject,
  mergeRawDeclChildren,
  splitVarPath,
  validateBaseName,
} from "./var-decl-model.js";

export { VALUE_TYPES, defaultValueFor };

export const WORLD_SCOPE = "world";

/** 仅程序字段的只读提示：身份字段给具体后果，其余给通用口径。 */
const HINT_READONLY_FIELD = {
  cid: "系统身份字段 cid：仅程序通道可写（改动会断事件/引用）",
  isPlayer: "角色身份字段 isPlayer：仅程序通道可写（玩家身份在建档期确定）",
};

/** 仅程序字段的只读提示（自由字段无提示；编辑器落 title）。 */
function systemHintOf(path) {
  return HINT_READONLY_FIELD[path] ?? `系统字段 "${path}"：仅程序通道可写，编辑界面只读`;
}

/** 实例节点隐藏元槽键（内容侧 tags / detags / extend_tags 与实例行为 ref / active_when，不占业务键名）。 */
const HIDDEN_TAG_KEYS = HIDDEN_META_KEYS;

// ---------------------------------------------------------------------------
// 形状判定与值校验
// ---------------------------------------------------------------------------

/**
 * 末端外壳判定：含 value 键且带 tags 数组的平面对象。
 * 必须连 tags 一起判——initiative 等容器的子键名就是 value，只凭 value 键会把容器误判为末端。
 */
function isShell(v) {
  return isPlainObject(v) && Object.hasOwn(v, "value") && Array.isArray(v.tags);
}

/** 内容侧 DNF 渠道链校验：string[][]（每条内层链元素为非空字符串）。 */
function validateTagList(value, at, label = "tags") {
  const ok =
    Array.isArray(value) &&
    value.every(
      (chain) =>
        Array.isArray(chain) &&
        chain.every((item) => typeof item === "string" && item.length > 0),
    );
  if (!ok) throw new Error(`${label} 形状非法（${at}）：期望 string[][] DNF 渠道链`);
  return value;
}

/** 负向移除表形状校验：string[]（每项为非空字符串）。 */
function validateDetagList(value, at, label = "detags") {
  const ok = Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
  if (!ok) throw new Error(`${label} 形状非法（${at}）：期望 string[]`);
  return value;
}

function isSystemOmniscientTag(name) {
  return name === "系统全知" || name === "强制全知";
}

function normalizeChainMirror(chain) {
  const out = [];
  const seen = new Set();
  for (const tag of chain) {
    if (typeof tag !== "string" || tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function chainSignatureMirror(chain) {
  return [...normalizeChainMirror(chain)].sort().join("\0");
}

function normalizeChainsMirror(chains) {
  const out = [];
  const seen = new Set();
  for (const chain of chains) {
    if (!Array.isArray(chain)) continue;
    const norm = normalizeChainMirror(chain);
    const sig = [...norm].sort().join("\0");
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(norm);
  }
  return out;
}

function isProperSubsetChainMirror(sub, sup) {
  const subSet = new Set(sub);
  const supSet = new Set(sup);
  if (subSet.size === 0 || subSet.size >= supSet.size) return false;
  for (const tag of subSet) {
    if (!supSet.has(tag)) return false;
  }
  return true;
}

function mergeTagChainsSubsetMirror(parentChains, childChains) {
  const union = normalizeChainsMirror([...parentChains, ...childChains]);
  return union.filter(
    (candidate, i) =>
      candidate.length === 0 ||
      !union.some((other, j) => i !== j && isProperSubsetChainMirror(candidate, other)),
  );
}

function applyTagDetagsMirror(chains, detags) {
  const normalized = normalizeChainsMirror(chains);
  const blocked = new Set((Array.isArray(detags) ? detags : []).filter((t) => typeof t === "string" && t.length > 0 && !isSystemOmniscientTag(t)));
  if (blocked.size === 0) return normalized;
  return normalizeChainsMirror(normalized.map((chain) => chain.filter((t) => !blocked.has(t))));
}

function normalizeExtendRulesMirror(raw) {
  if (raw === undefined || raw === null) return [];
  const rawRules = Array.isArray(raw)
    ? raw
        .filter((item) => isPlainObject(item) && (typeof item.when === "string" || Array.isArray(item.when)))
        .map((item) => ({
          when: typeof item.when === "string" ? (item.when === "" ? [] : [item.when]) : item.when,
          add: Array.isArray(item.add) ? item.add : [],
        }))
    : isPlainObject(raw)
      ? Object.entries(raw).map(([k, v]) => ({
          when: k === "" ? [] : [k],
          add: Array.isArray(v) ? v : [],
        }))
      : [];
  return rawRules
    .filter((r) => !(r.when.length > 0 && r.when.some((t) => typeof t !== "string" || t.length === 0)))
    .map((r) => ({
      when: normalizeChainMirror(r.when).sort(),
      add: normalizeChainMirror(r.add).sort(),
    }))
    .filter((r) => r.add.length > 0 && !r.when.some(isSystemOmniscientTag));
}

function applyTagExtendMirror(chains, rules) {
  const normalized = normalizeChainsMirror(chains);
  if (rules.length === 0) return normalized;
  const activeRules = rules.filter((r) => !r.when.some(isSystemOmniscientTag));
  if (activeRules.length === 0) return normalized;
  const universalAdds = [];
  for (const rule of activeRules) {
    if (rule.when.length === 0) universalAdds.push(...rule.add);
  }
  if (normalized.length === 0) {
    return universalAdds.length > 0 ? [normalizeChainMirror(universalAdds)] : normalized;
  }
  return normalizeChainsMirror(
    normalized.map((chain) => {
      const set = new Set(chain);
      const isOmni = chain.some(isSystemOmniscientTag);
      const add = [];
      for (const rule of activeRules) {
        if (rule.when.length === 0) {
          if (!isOmni) add.push(...rule.add);
        } else if (rule.when.every((t) => set.has(t))) {
          add.push(...rule.add);
        }
      }
      return add.length === 0 ? chain : normalizeChainMirror([...chain, ...add]);
    }),
  );
}

/** 按 valueType 校验末端值，通过即返回原值。 */
function validateValueFor(valueType, value, at) {
  switch (valueType) {
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) break;
      return value;
    case "string":
      if (typeof value === "string") return value;
      break;
    case "boolean":
      if (typeof value === "boolean") return value;
      break;
    case "number_list":
      if (Array.isArray(value) && value.every((v) => typeof v === "number" && Number.isFinite(v))) return value;
      break;
    case "string_list":
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
      break;
    case "tag_list":
      return validateTagList(value, at);
    case "tag_content_list":
      return validateTagList(value, at);
    case "tag_object_list":
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
      break;
    case "ability_list":
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
      break;
  }
  throw new Error(`值类型错配（${at}，期望 ${valueType}）`);
}

function splitPath(path) {
  return path === "" ? [] : path.split(".");
}

/** 路径首段（带下标语法的段先拆出键）。 */
function headKey(path) {
  try {
    return splitVarPath(path)[0] ?? "";
  } catch {
    return "";
  }
}

/** 映射条目段判定：`*` 通配或合法动态键名（封闭键表时须命中声明键）。 */
function isMapKeySegment(seg, info) {
  if (seg === "*") return true;
  if (!isDynamicKeyName(seg)) return false;
  const keys = Array.isArray(info.keys) && info.keys.length > 0 ? info.keys : null;
  return keys === null || keys.includes(seg);
}

// ---------------------------------------------------------------------------
// TAG 附加合并显示（只读；附加来源绝不写进实例值——零泄漏由测试钉死）
// ---------------------------------------------------------------------------

/**
 * src/vars/template.ts resolveAttachTags 的镜像（变更需同步）：把 TAG 附加节点解析为
 * 末端路径 → DNF 渠道链 string[][]（Map）——自顶向下按层启用子集吞并合并 tags 并剥离
 * detags（硬保护系统全知记号），沿路径收集 extend_tags 并在末端统一应用；数组/映射层
 * 以 `[*]` 占位（显示时按下标通配匹配）。{category} 按开放类别集合解析，cid 按属主分发。
 *
 * @param {object} node 附加文件节点（{tags?, detags?, extend_tags?, children?, element?} | {tags?, detags?, extend_tags?, array|map}）
 * @param {object} rootChildren 根声明子键表（character 域 = 框架声明 + 作者模板合并后）
 * @param {(typeName: string) => (object|null)} typeChildrenOf 类型名 → 类型声明子键表
 * @param {{categories: Set<string>, ownerCid?: string}} opts
 * @returns {Map<string, string[][]>}
 */
function resolveAttachTagsMirror(node, rootChildren, typeChildrenOf, opts) {
  const result = new Map();

  const entryToToken = (entry) => {
    if (typeof entry === "string") return entry.length > 0 ? entry : null;
    if (!isPlainObject(entry) || typeof entry.category !== "string") return null;
    if (!opts.categories.has(entry.category)) return null;
    if (entry.category === "cid") {
      return opts.ownerCid === undefined ? null : opts.ownerCid;
    }
    return entry.category;
  };

  const resolveChains = (rawChains) => {
    if (!Array.isArray(rawChains)) return [];
    const out = [];
    for (const rawChain of rawChains) {
      if (!Array.isArray(rawChain)) continue;
      if (rawChain.length === 0) {
        out.push([]);
        continue;
      }
      const chain = [];
      let keep = true;
      for (const entry of rawChain) {
        const tok = entryToToken(entry);
        if (tok === null) {
          keep = false;
          break;
        }
        chain.push(tok);
      }
      if (keep) out.push(chain);
    }
    return normalizeChainsMirror(out);
  };

  /** 数组/映射元素结构子键表（引用类型经 typeChildrenOf，内联直接取）。 */
  const elementChildrenOf = (info) =>
    info.elementType !== undefined ? typeChildrenOf(info.elementType) : info.elementChildren;

  const setEffective = (path, chains, extendRules) => {
    const effective = extendRules.length > 0 ? applyTagExtendMirror(chains, extendRules) : chains;
    if (effective.length > 0) result.set(path, effective);
  };

  /** 把级联条目挂到原始声明子树的全部后代末端（path = 子树根路径；数组/映射层以 `[*]` 占位）。 */
  const cascadeDecl = (raw, path, inheritedChains, inheritedExtend) => {
    const info = classifyRawDecl(raw);
    if (info === null) return;
    if (info.kind === "terminal") {
      setEffective(path, inheritedChains, inheritedExtend);
      return;
    }
    if (info.kind === "array" || info.kind === "map") {
      const children = elementChildrenOf(info);
      if (children == null) return;
      for (const [key, child] of Object.entries(children)) {
        cascadeDecl(child, `${path}[*].${key}`, inheritedChains, inheritedExtend);
      }
      return;
    }
    for (const [key, child] of Object.entries(info.children)) {
      cascadeDecl(child, path === "" ? key : `${path}.${key}`, inheritedChains, inheritedExtend);
    }
  };

  const walk = (tagNode, info, path, inheritedChains, inheritedExtend) => {
    const added = resolveChains(tagNode.tags);
    const merged = added.length > 0 ? mergeTagChainsSubsetMirror(inheritedChains, added) : inheritedChains;
    const nextChains = applyTagDetagsMirror(merged, tagNode.detags);
    const ownExtend = normalizeExtendRulesMirror(tagNode.extend_tags);
    const nextExtend = ownExtend.length > 0 ? [...inheritedExtend, ...ownExtend] : inheritedExtend;
    if (info.kind === "terminal") {
      setEffective(path, nextChains, nextExtend);
      return;
    }
    if (info.kind === "array" || info.kind === "map") {
      const children = elementChildrenOf(info);
      if (children == null) return;
      const elementChildren =
        isPlainObject(tagNode.element) && isPlainObject(tagNode.element.children) ? tagNode.element.children : null;
      for (const [key, childRaw] of Object.entries(children)) {
        const childPath = `${path}[*].${key}`;
        const childInfo = classifyRawDecl(childRaw);
        if (childInfo === null) continue;
        const childNode = elementChildren !== null ? elementChildren[key] : undefined;
        if (childNode !== undefined) {
          walk(childNode, childInfo, childPath, nextChains, nextExtend);
        } else {
          // 本节点与继承挂载扇出到未显式挂载的元素子字段（[*] 占位）
          cascadeDecl(childRaw, childPath, nextChains, nextExtend);
        }
      }
      return;
    }
    // 普通容器：本节点条目级联到未显式出现的后代末端，显式子键继承后继续下行
    const nodeChildren = isPlainObject(tagNode.children) ? tagNode.children : {};
    for (const [key, childRaw] of Object.entries(info.children)) {
      const childPath = path === "" ? key : `${path}.${key}`;
      const childNode = nodeChildren[key];
      const childInfo = classifyRawDecl(childRaw);
      if (childInfo === null) continue;
      if (childNode !== undefined) {
        walk(childNode, childInfo, childPath, nextChains, nextExtend);
      } else {
        cascadeDecl(childRaw, childPath, nextChains, nextExtend);
      }
    }
  };

  walk(node, { kind: "container", children: rootChildren }, "", [], []);
  return result;
}

// ---------------------------------------------------------------------------
// 模型工厂
// ---------------------------------------------------------------------------

/**
 * @param {object} working 工作副本（调用方深拷贝）+ sys 根结构件 + 服务端框架声明
 * @param {object} working.world 世界变量树（单树；编辑直接改它）
 * @param {object} working.characters CID → 角色实例树（单树：框架字段与作者变量同树，
 *   末端 = {value, tags} 外壳）
 * @param {object} working.sys sys 根结构件（{varsTemplate, varsTags}，只读对拍基准）
 * @param {object} [working.framework] GET /api/framework 载荷（{character, world, policies, systemTags?, tagCategories?}：
 *   框架字段原始声明与逐路径存在性/修改权；缺省 = 只按作者模板声明呈现）
 */
export function createVarTreeModel({ world, characters, sys, framework }) {
  sys = isPlainObject(sys) ? sys : null;
  const template = sys !== null && isPlainObject(sys.varsTemplate) ? sys.varsTemplate : null;
  const varsTags = sys !== null && isPlainObject(sys.varsTags) ? sys.varsTags : null;
  const fwRoot = isPlainObject(framework) ? framework : {};
  const fwDecl = {
    [WORLD_SCOPE]: isPlainObject(fwRoot.world) ? fwRoot.world : {},
    character: isPlainObject(fwRoot.character) ? fwRoot.character : {},
  };
  const fwPolicies = isPlainObject(fwRoot.policies) ? fwRoot.policies : {};
  // 开放类别集合固定为 ["cid", "channel", "location"]（附加 {category} 条目的合法性判据）
  const declaredCategories = new Set(
    Array.isArray(fwRoot.tagCategories) && fwRoot.tagCategories.length > 0
      ? fwRoot.tagCategories.filter((c) => typeof c === "string")
      : ["cid", "channel", "location"],
  );
  const systemTags = Array.isArray(fwRoot.systemTags)
    ? fwRoot.systemTags.filter((name) => typeof name === "string" && name.length > 0)
    : [];

  // ---- 模板侧导航（只读对拍；根 = 框架声明 + 作者声明） ----------------------

  /** 作者模板（sys.varsTemplate）该根的声明子键表；无模板/非容器 = null。 */
  function authorRootChildren(scope) {
    if (template === null) return null;
    const info = classifyRawDecl(scope === WORLD_SCOPE ? template.world : template.character);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /** 根声明子键表：框架字段在前（服务端键序），作者声明与其在系统沿途节点下的扩展随后。 */
  function declarationRootChildren(scope) {
    return mergeRawDeclChildren(fwDecl[scope === WORLD_SCOPE ? WORLD_SCOPE : "character"], authorRootChildren(scope) ?? {});
  }

  function typeChildren(typeName) {
    const types = template !== null && isPlainObject(template.types) ? template.types : {};
    const info = classifyRawDecl(types[typeName]);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /** 数组声明的元素结构子键表（引用类型经 typeChildren，内联直接取；不可解析 = null）。 */
  function elementChildrenOf(info) {
    return info.elementType !== undefined ? typeChildren(info.elementType) : info.elementChildren;
  }

  /** 框架声明子键判定（角色根/世界根的框架字段；作者声明之外的键）。 */
  function isFrameworkKey(scope, key) {
    return Object.hasOwn(fwDecl[scope === WORLD_SCOPE ? WORLD_SCOPE : "character"], key);
  }

  /** 服务端策略：该根内相对路径的存在性/修改权（不可查 = 作者变量，按声明派生）。 */
  function policyAt(scope, path) {
    const table = scope === WORLD_SCOPE ? fwPolicies.world : fwPolicies.character;
    if (!isPlainObject(table)) return null;
    const policy = table[path];
    return isPlainObject(policy) ? policy : null;
  }

  /**
   * 仅程序字段判定（服务端策略表）：write = program = 任何编辑通道都拒写。
   * 另按声明形态继承——程序维护的数组/映射，其元素结构内全部末端同口径只读，
   * 作者在普通容器下新增的分叉不受牵连。
   */
  function isProgramField(scope, path) {
    const policy = policyAt(scope, path);
    if (policy !== null && policy.write === "program") return true;
    let segs;
    try {
      segs = splitVarPath(path);
    } catch {
      return false;
    }
    for (let end = segs.length - 1; end >= 1; end--) {
      const prefixSegs = segs.slice(0, end);
      while (prefixSegs.length > 0 && isIndexSegment(prefixSegs[prefixSegs.length - 1])) prefixSegs.pop();
      if (prefixSegs.length === 0) continue;
      const ancestorPolicy = policyAt(scope, prefixSegs.join("."));
      if (ancestorPolicy === null || ancestorPolicy.write !== "program") continue;
      const resolved = resolveTemplatePath(scope, prefixSegs.join("."));
      if (resolved !== null && (resolved.info.kind === "array" || resolved.info.kind === "map")) return true;
    }
    return false;
  }

  // ---- TAG 附加解析（每 scope 一次缓存；状态编辑不动 sys.varsTags/模板） ---------------

  const attachMaps = new Map();

  /** scope 的附加解析结果（末端路径 → 只读附加挂载；world 域不传属主，cid 条目跳过）。 */
  function attachMapFor(scope) {
    let map = attachMaps.get(scope);
    if (map !== undefined) return map;
    const node =
      varsTags !== null && isPlainObject(varsTags[scope === WORLD_SCOPE ? "world" : "character"])
        ? varsTags[scope === WORLD_SCOPE ? "world" : "character"]
        : null;
    const rootChildren = declarationRootChildren(scope);
    map =
      node !== null
        ? resolveAttachTagsMirror(node, rootChildren, typeChildren, {
            categories: declaredCategories,
            ...(scope === WORLD_SCOPE ? {} : { ownerCid: scope }),
          })
        : new Map();
    attachMaps.set(scope, map);
    return map;
  }

  const SEG_RE = /^([^[\]]+?)(?:\[(\d+|\*)\])?$/;

  /**
   * 末端附加来源 tags（只读展示；与实例外壳 tags 按名去重，实例优先）：
   * 精确路径 + 数组元素层 `[*]` 通配变体合并（沿模板判定哪些段是数组元素段，
   * 非数组段不做盲通配）；产物绝不写回工作副本/保存载荷（附加来源零泄漏）。
   */
  function attachedTagsFor(scope, path, instanceTags) {
    const map = attachMapFor(scope);
    if (map.size === 0) return [];
    const held = new Set(
      (Array.isArray(instanceTags) ? instanceTags : [])
        .filter((c) => Array.isArray(c))
        .map((c) => chainSignatureMirror(c)),
    );
    const out = [];
    const seen = new Set();
    const collect = (key) => {
      const list = map.get(key);
      if (list === undefined) return;
      for (const chain of list) {
        const sig = chainSignatureMirror(chain);
        if (seen.has(sig) || held.has(sig)) continue;
        seen.add(sig);
        out.push([...chain]);
      }
    };
    collect(path);
    // 通配变体：数组元素段（items[0]）同时生成 items[*] 变体；映射条目段（stats.HP）
    // 同时生成 stats[*] 变体
    let variants = [[]];
    let layerMap = declarationRootChildren(scope);
    let pendingMap = null; // 上一段是映射节点：当前段 = 动态键（派生 [*] 变体）
    let pendingMapKey = ""; // 映射节点所在路径段（[*] 挂在映射节点键上，如 stats[*].HP 的 stats[*]）
    let ok = true;
    for (const rawSeg of splitPath(path)) {
      const m = SEG_RE.exec(rawSeg);
      if (m === null) {
        ok = false;
        break;
      }
      const key = m[1];
      const index = m[2];
      if (pendingMap !== null) {
        if (index !== undefined) {
          ok = false; // 映射条目键不带下标语法
          break;
        }
        const next = elementChildrenOf(pendingMap);
        if (next == null) {
          ok = false;
          break;
        }
        variants = [
          ...variants.map((v) => [...v, key]),
          ...variants.map((v) => [...v.slice(0, -1), `${pendingMapKey}[*]`]),
        ];
        layerMap = next;
        pendingMap = null;
        pendingMapKey = "";
        continue;
      }
      const raw = layerMap[key];
      const info = raw !== undefined ? classifyRawDecl(raw) : null;
      if (info === null) {
        ok = false; // 声明外路径（unknown 节点）：仅精确查
        break;
      }
      if (info.kind === "array") {
        if (index === undefined) {
          ok = false;
          break;
        }
        variants = [
          ...variants.map((v) => [...v, `${key}[${index}]`]),
          ...variants.map((v) => [...v, `${key}[*]`]),
        ];
        const next = elementChildrenOf(info);
        if (next == null) {
          ok = false;
          break;
        }
        layerMap = next;
        continue;
      }
      variants = variants.map((v) => [...v, key]);
      if (info.kind === "container") layerMap = info.children;
      else if (info.kind === "map") {
        pendingMap = info;
        pendingMapKey = key;
      }
    }
    if (ok) {
      for (const v of variants) {
        const key = v.join(".");
        if (key !== path) collect(key);
      }
    }
    return out;
  }

  /**
   * 解析根内路径到原始声明节点（`键[数字]`/`键[*]` 下标段穿越数组元素结构）。
   * @returns {{raw: any, info: object, parent: {children: object, key: string}|null} | null}
   *   不可解析 = null
   */
  function resolveTemplatePath(scope, path) {
    let segs;
    try {
      segs = splitVarPath(path);
    } catch {
      return null;
    }
    const rootChildren = declarationRootChildren(scope);
    if (segs.length === 0) {
      return { raw: null, info: { kind: "container", children: rootChildren }, parent: null };
    }
    let map = rootChildren;
    for (let i = 0; i < segs.length; i++) {
      const key = segs[i];
      const raw = map[key];
      if (raw === undefined) return null;
      const info = classifyRawDecl(raw);
      if (info === null) return null;
      if (i === segs.length - 1) return { raw, info, parent: { children: map, key } };
      if (info.kind === "container") {
        map = info.children;
        continue;
      }
      if (info.kind === "array") {
        const idx = segs[i + 1];
        if (idx === undefined || !isIndexSegment(idx)) return null;
        i += 1; // 消费下标段
        const next = elementChildrenOf(info);
        if (next == null) return null;
        if (i === segs.length - 1) return { raw: null, info: { kind: "container", children: next }, parent: null };
        map = next;
        continue;
      }
      if (info.kind === "map") {
        const seg = segs[i + 1];
        if (seg === undefined || !isMapKeySegment(seg, info)) return null;
        i += 1; // 消费动态键/通配段
        const next = elementChildrenOf(info);
        if (next == null) return null;
        if (i === segs.length - 1) return { raw: null, info: { kind: "container", children: next }, parent: null };
        map = next;
        continue;
      }
      return null; // 穿越末端
    }
    return null;
  }

  // ---- 角色树与实例导航 -------------------------------------------------------

  function charRecord(scope) {
    const c = isPlainObject(characters) ? characters[scope] : undefined;
    if (!isPlainObject(c)) throw new Error(`未知角色 "${scope}"`);
    return c;
  }

  /** 实例树根 = 工作副本本体（世界树 / 角色树；无投影、无 typed 视图）。 */
  function instanceRoot(scope) {
    if (scope === WORLD_SCOPE) return isPlainObject(world) ? world : {};
    return charRecord(scope);
  }

  function instanceAt(scope, path) {
    let node = instanceRoot(scope);
    for (const seg of splitVarPath(path)) {
      if ((!isPlainObject(node) && !Array.isArray(node)) || isShell(node)) return undefined;
      node = node[seg];
      if (node === undefined) return undefined;
    }
    return node;
  }

  /**
   * 确保实例树内 path 的父容器存在（沿途按声明补建：容器 → 对象、数组 → 数组、
   * 数组元素 → 对象），返回 {parent, key}（parent 可能是数组——key 为数字字符串下标）。
   */
  function ensureInstanceParent(scope, path) {
    const segs = splitVarPath(path);
    const key = segs[segs.length - 1];
    let node = instanceRoot(scope);
    let childrenMap = declarationRootChildren(scope);
    for (const seg of segs.slice(0, -1)) {
      if (Array.isArray(node)) {
        // 数组层：seg = 下标；元素恒为对象结构，缺失补建空对象
        const idx = Number(seg);
        if (!isPlainObject(node[idx]) || isShell(node[idx])) node[idx] = {};
        node = node[idx];
        continue;
      }
      const info = childrenMap != null ? classifyRawDecl(childrenMap[seg]) : null;
      if ((!isPlainObject(node[seg]) && !Array.isArray(node[seg])) || isShell(node[seg])) {
        node[seg] = info !== null && info.kind === "array" ? [] : {};
      }
      node = node[seg];
      childrenMap =
        info === null
          ? null
          : info.kind === "container"
            ? info.children
            : info.kind === "array" || info.kind === "map"
              ? elementChildrenOf(info)
              : null;
    }
    return { parent: node, key };
  }

  /** 取实例数组本体（不存在/非数组 = null；只读下行不补建）。 */
  function arrayInstanceAt(scope, path) {
    let node = instanceRoot(scope);
    for (const seg of splitVarPath(path)) {
      if ((!isPlainObject(node) && !Array.isArray(node)) || isShell(node)) return null;
      node = node[seg];
      if (node === undefined) return null;
    }
    return Array.isArray(node) ? node : null;
  }

  // ---- 视图模型构建 -----------------------------------------------------------

  /** 实例对象上的隐藏内容侧条目（tags / detags；非数组 = 空表）。 */
  function hiddenEntriesOf(obj, key) {
    return isPlainObject(obj) && Array.isArray(obj[key]) ? obj[key] : [];
  }

  /** 构建一棵声明子树的视图节点。 */
  function buildNode(scope, key, path, raw, instValue) {
    const info = classifyRawDecl(raw);
    if (info === null) {
      return { key, path, kind: "unknown", display: JSON.stringify(instValue) ?? "undefined" };
    }
    if (info.kind === "terminal") {
      const shell = isShell(instValue) ? instValue : null;
      const hasInstance = instValue !== undefined;
      const value = shell !== null ? shell.value : hasInstance ? instValue : undefined; // 简写容错
      const tags = shell !== null && Array.isArray(shell.tags) ? shell.tags : [];
      const detags = shell !== null && Array.isArray(shell.detags) ? shell.detags : [];
      const formula = shell !== null && shell.formula !== undefined ? shell.formula : info.formula;
      const derived = formula !== undefined;
      // 仅程序字段（服务端策略表）：身份/调度字段与 world.time.clock 一律只读
      const system = isProgramField(scope, path);
      return {
        key, path, kind: "terminal",
        valueType: info.valueType,
        nullable: isPlainObject(raw) && raw.nullable === true,
        hasInstance,
        value,
        tags,
        detags,
        tagsMountable: true,
        attachTags: attachedTagsFor(scope, path, tags),
        derived,
        system,
        systemHint: system ? systemHintOf(path) : null,
        formula: derived ? formulaViewOf(formula) : null,
        formulaText: derived ? JSON.stringify(formula) : null,
      };
    }
    if (info.kind === "array") {
      const arr = Array.isArray(instValue) ? instValue : [];
      const elemChildren = elementChildrenOf(info);
      const children = arr.map((el, i) =>
        buildArrayElement(scope, String(i), `${path}[${i}]`, elemChildren, el),
      );
      return {
        key, path, kind: "array", elementType: info.elementType ?? null, children,
        // 数组本体不是可挂载对象（隐藏键无法在 JSON 数组上持久化；在元素上挂载）
        tags: [],
        detags: [],
        tagsMountable: false,
        // 程序维护的数组（write = program）不开放元素增删
        canAddElement: !isProgramField(scope, path),
      };
    }
    if (info.kind === "map") {
      // 映射：动态键 = 元素结构子树（按声明键序优先，实例多出的键随后；隐藏 TAG 槽跳过）
      const instObj = isPlainObject(instValue) && !isShell(instValue) ? instValue : {};
      const elemChildren = elementChildrenOf(info);
      const isClosedMap = Array.isArray(info.keys) && info.keys.length > 0;
      const writableMap = !isProgramField(scope, path) && !isClosedMap;
      const keys = [];
      const seen = new Set();
      for (const declared of Array.isArray(info.keys) ? info.keys : []) {
        keys.push(declared);
        seen.add(declared);
      }
      for (const instKey of Object.keys(instObj)) {
        if (HIDDEN_TAG_KEYS.has(instKey)) continue;
        if (!seen.has(instKey)) keys.push(instKey);
      }
      return {
        key, path, kind: "container",
        isMap: true,
        canAddMapEntry: writableMap,
        tags: hiddenEntriesOf(instObj, "tags"),
        detags: hiddenEntriesOf(instObj, "detags"),
        tagsMountable: true,
        children: keys.map((entryKey) =>
          buildMapEntryNode(
            scope,
            entryKey,
            `${path}.${entryKey}`,
            elemChildren,
            instObj[entryKey],
            { canRemoveMapEntry: writableMap },
          ),
        ),
      };
    }
    // 普通容器：声明子键 + 实例侧未声明键（unknown 只读呈现；隐藏 TAG 槽跳过）
    const instObj = isPlainObject(instValue) && !isShell(instValue) ? instValue : {};
    const children = Object.entries(info.children).map(([childKey, childRaw]) =>
      buildNode(scope, childKey, path === "" ? childKey : `${path}.${childKey}`, childRaw, instObj[childKey]),
    );
    for (const instKey of Object.keys(instObj)) {
      if (HIDDEN_TAG_KEYS.has(instKey)) continue;
      if (Object.hasOwn(info.children, instKey)) continue;
      children.push({
        key: instKey,
        path: path === "" ? instKey : `${path}.${instKey}`,
        kind: "unknown",
        display: JSON.stringify(instObj[instKey]) ?? "undefined",
      });
    }
    return {
      key, path, kind: "container", children,
      tags: hiddenEntriesOf(instObj, "tags"),
      detags: hiddenEntriesOf(instObj, "detags"),
      tagsMountable: true,
    };
  }

  /** 数组元素节点：按元素结构构建子树（元素对象可携带隐藏 tags / detags）。 */
  function buildArrayElement(scope, key, path, elemChildren, instValue) {
    const instObj = isPlainObject(instValue) && !isShell(instValue) ? instValue : {};
    const children =
      elemChildren == null
        ? []
        : Object.entries(elemChildren).map(([childKey, childRaw]) =>
            buildNode(scope, childKey, `${path}.${childKey}`, childRaw, instObj[childKey]),
          );
    for (const instKey of Object.keys(instObj)) {
      if (HIDDEN_TAG_KEYS.has(instKey)) continue;
      if (elemChildren != null && Object.hasOwn(elemChildren, instKey)) continue;
      children.push({ key: instKey, path: `${path}.${instKey}`, kind: "unknown", display: JSON.stringify(instObj[instKey]) ?? "undefined" });
    }
    return {
      key, path, kind: "arrayElement", children,
      tags: hiddenEntriesOf(instObj, "tags"),
      detags: hiddenEntriesOf(instObj, "detags"),
      tagsMountable: true,
      canRemoveElement: !isProgramField(scope, path),
    };
  }

  /** 映射条目节点：按元素结构构建子树（动态键 = 键名，条目对象可携带隐藏 tags / detags）。 */
  function buildMapEntryNode(scope, key, path, elemChildren, instValue, opts = {}) {
    const instObj = isPlainObject(instValue) && !isShell(instValue) ? instValue : {};
    const children =
      elemChildren == null
        ? []
        : Object.entries(elemChildren).map(([childKey, childRaw]) =>
            buildNode(scope, childKey, `${path}.${childKey}`, childRaw, instObj[childKey]),
          );
    for (const instKey of Object.keys(instObj)) {
      if (HIDDEN_TAG_KEYS.has(instKey)) continue;
      if (elemChildren != null && Object.hasOwn(elemChildren, instKey)) continue;
      children.push({ key: instKey, path: `${path}.${instKey}`, kind: "unknown", display: JSON.stringify(instObj[instKey]) ?? "undefined" });
    }
    return {
      key, path, kind: "container", children,
      tags: hiddenEntriesOf(instObj, "tags"),
      detags: hiddenEntriesOf(instObj, "detags"),
      tagsMountable: true,
      ...(opts.canRemoveMapEntry === true ? { canRemoveMapEntry: true } : {}),
    };
  }

  // ---- 写入（工作副本 = 实例树本体） ------------------------------------------

  /** 写权闸（服务端策略表）：仅程序字段即抛错（模型层闸，不只靠编辑器不渲染输入）。 */
  function assertWritable(scope, path) {
    if (isProgramField(scope, path)) {
      throw new Error(`系统字段 "${headKey(path)}" 只读（仅程序通道可写）`);
    }
  }

  /** 把末端值落进实例树外壳（缺失/简写时物化；不碰 tags）。 */
  function writeShellValue(scope, path, value) {
    const { parent, key } = ensureInstanceParent(scope, path);
    const cur = parent[key];
    if (isShell(cur)) {
      cur.value = value;
      return;
    }
    parent[key] = { value, tags: [] };
  }

  /** 容器整体写入：仅声明子全为末端的容器（子字段齐全才落对象；不做清空）。 */
  function writeContainerValue(scope, path, info, value) {
    if (!isPlainObject(value)) throw new Error(`字段 "${path}" 整体写入须为对象`);
    const out = {};
    for (const [childKey, childRaw] of Object.entries(info.children)) {
      const childInfo = classifyRawDecl(childRaw);
      if (childInfo === null || childInfo.kind !== "terminal") {
        throw new Error(`容器 "${path}" 不开放整体写入（逐末端编辑）`);
      }
      if (value[childKey] === undefined) throw new Error(`字段 "${path}" 缺子字段 "${childKey}"（须齐全）`);
      out[childKey] = { value: validateValueFor(childInfo.valueType, value[childKey], `${path}.${childKey}`), tags: [] };
    }
    const { parent, key } = ensureInstanceParent(scope, path);
    const prev = parent[key];
    if (isPlainObject(prev)) {
      // 隐藏元槽随容器整体写入保留（不当作业务子字段）
      for (const hiddenKey of HIDDEN_TAG_KEYS) {
        if (hiddenKey === "tags" || hiddenKey === "detags") {
          if (Array.isArray(prev[hiddenKey])) out[hiddenKey] = prev[hiddenKey];
        } else if (prev[hiddenKey] !== undefined) {
          out[hiddenKey] = prev[hiddenKey];
        }
      }
    }
    parent[key] = out;
  }

  /**
   * 全类型实例节点隐藏 TAG 槽写入（prop = "tags" | "detags"）：根节点直接落根对象；
   * 末端写外壳（缺失/简写时物化并保留原值）；容器 / 数组元素 / 字典条目写实例对象上的
   * 隐藏键。空表删除该键（保持稀疏），数组本体拒写（JSON 数组无法持久化隐藏键）。
   */
  function writeNodeTags(scope, path, prop, entries) {
    const label = prop === "detags" ? "detags" : "tags";
    const at = path === "" ? "<根>" : path;
    const list =
      prop === "detags"
        ? [...validateDetagList(entries, at, label)]
        : validateTagList(entries, at, label).map((chain) => [...chain]);
    if (path === "") {
      const rootInst = instanceRoot(scope);
      if (list.length === 0) delete rootInst[prop];
      else rootInst[prop] = list;
      return;
    }
    const r = resolveTemplatePath(scope, path);
    if (r === null) throw new Error(`路径 "${path}" 不可解析`);
    if (r.info.kind === "array") {
      throw new Error(`数组 "${path}" 本体不挂载 TAG（请在该数组的元素上挂载）`);
    }
    const { parent, key } = ensureInstanceParent(scope, path);
    const cur = parent[key];
    if (r.info.kind === "terminal") {
      if (isShell(cur)) {
        // 末端外壳恒带 tags 数组（空表即清空）；detags 空表删除该键保持稀疏
        if (list.length === 0 && prop !== "tags") delete cur[prop];
        else cur[prop] = list;
        return;
      }
      if (cur === undefined && list.length === 0 && prop !== "tags") return;
      const shell = { value: cur === undefined ? defaultValueFor(r.info.valueType) : cur, tags: [] };
      if (list.length > 0 || prop === "tags") shell[prop] = list;
      parent[key] = shell;
      return;
    }
    if (cur === undefined && list.length === 0) return;
    if (!isPlainObject(cur) || isShell(cur)) parent[key] = {};
    const target = parent[key];
    if (list.length === 0) delete target[prop];
    else target[prop] = list;
  }

  // ---- 对外接口 -------------------------------------------------------------

  return {
    /** 作用域列表：世界 + 各 CID（切换分页用）。 */
    listScopes() {
      const cids = isPlainObject(characters) ? Object.keys(characters) : [];
      return [{ id: WORLD_SCOPE, label: "世界" }, ...cids.map((cid) => ({ id: cid, label: cid }))];
    },

    /** 内置系统 TAG 名候选（tags 编辑器 datalist 建议；自由输入不受此限）。 */
    getTagNames() {
      return [...systemTags];
    },

    /**
     * 构建作用域视图树：{scope, children}。世界树与角色树同口径——框架声明 + 作者声明
     * 深合并后的单树（系统沿途节点下的作者分叉同树可见），末端值直接读外壳 tags/value
     * （无投影、无侧车）；实例侧未声明键以 unknown 只读节点呈现。无声明时实例侧键全部
     * 以 unknown 节点呈现。
     */
    buildTree(scope) {
      const children = [];
      const rootChildren = declarationRootChildren(scope);
      const rootInst = instanceRoot(scope);
      for (const [key, raw] of Object.entries(rootChildren)) {
        children.push(buildNode(scope, key, key, raw, rootInst[key]));
      }
      for (const instKey of Object.keys(rootInst)) {
        if (HIDDEN_TAG_KEYS.has(instKey)) continue;
        if (Object.hasOwn(rootChildren, instKey)) continue;
        children.push({ key: instKey, path: instKey, kind: "unknown", display: JSON.stringify(rootInst[instKey]) ?? "undefined" });
      }
      return {
        scope,
        tags: hiddenEntriesOf(rootInst, "tags"),
        detags: hiddenEntriesOf(rootInst, "detags"),
        children,
      };
    },

    /**
     * 末端写值：按声明 valueType 校验（nullable 末端接受 null）；从动末端（声明/实例带
     * formula）拒写；仅程序字段按策略表拒写（身份/调度字段与 world.time.clock 一律只读）。
     * 实例缺失/简写时物化外壳（沿途按声明补建容器/数组）。
     * 容器路径 = 整容器写入（仅声明子全为末端的容器；子字段齐全才落对象）。
     */
    writeTerminalValue(scope, path, value) {
      const r = resolveTemplatePath(scope, path);
      if (r === null) throw new Error(`路径 "${path}" 不是已声明的末端`);
      assertWritable(scope, path);
      if (r.info.kind === "container") {
        writeContainerValue(scope, path, r.info, value);
        return;
      }
      if (r.info.kind !== "terminal") throw new Error(`路径 "${path}" 不是已声明的末端`);
      const inst = instanceAt(scope, path);
      const shell = isShell(inst) ? inst : null;
      if (r.info.formula !== undefined || (shell !== null && shell.formula !== undefined)) {
        throw new Error(`末端 "${path}" 为从动变量（formula 计算），只读`);
      }
      const nullable = isPlainObject(r.raw) && r.raw.nullable === true;
      let v;
      if (value === null && nullable) {
        v = null;
      } else {
        v = validateValueFor(r.info.valueType, value, path);
      }
      writeShellValue(scope, path, v);
    },

    /**
     * 末端外壳 tags 编辑（兼容入口；内部转调全类型实例写通道）。
     * 从动末端的外壳 tags 同样可编。
     */
    writeTerminalTags(scope, path, tagList) {
      const r = resolveTemplatePath(scope, path);
      if (r === null || r.info.kind !== "terminal") throw new Error(`路径 "${path}" 不是已声明的末端`);
      writeNodeTags(scope, path, "tags", tagList);
    },

    /**
     * 全类型实例节点正向 tags 编辑（角色根 / 世界根 path = "" 写根级隐藏槽；容器、数组
     * 元素、字典条目与末端写各自隐藏槽；空表删除该键保持稀疏）。数组本体不挂载。
     */
    setNodeTags(scope, path, tags) {
      writeNodeTags(scope, path, "tags", tags);
    },

    /** 全类型实例节点负向 detags 编辑（与 setNodeTags 对称；空表删除该键保持稀疏）。 */
    setNodeDetags(scope, path, detags) {
      writeNodeTags(scope, path, "detags", detags);
    },

    /**
     * relations 新增条目（框架数组元素）：按 cid 追加外壳元素（cid 非空且不重复；
     * 前导 @ 容忍剥除——与落库归一化同口径），其余字段按元素结构物化空值。
     */
    addRelationEntry(scope, cid) {
      if (scope === WORLD_SCOPE) throw new Error("世界作用域没有角色字段");
      assertWritable(scope, "relations");
      const norm = typeof cid === "string" && cid.startsWith("@") ? cid.slice(1) : cid;
      validateBaseName(norm);
      const r = resolveTemplatePath(scope, "relations");
      if (r === null || r.info.kind !== "array") throw new Error(`角色根未声明 relations 数组`);
      const elemChildren = elementChildrenOf(r.info);
      const { parent, key } = ensureInstanceParent(scope, "relations");
      if (!Array.isArray(parent[key])) parent[key] = [];
      const list = parent[key];
      const duplicated = list.some((entry) => {
        if (!isPlainObject(entry)) return false;
        const cidLeaf = entry["cid"];
        return (isShell(cidLeaf) ? cidLeaf.value : cidLeaf) === norm;
      });
      if (duplicated) throw new Error(`条目 "${norm}" 已存在`);
      const entry = elemChildren != null ? materializeBlank(elemChildren) : {};
      entry["cid"] = { value: norm, tags: [] };
      list.push(entry);
    },

    /**
     * 结构化数组新增元素：按元素结构物化空白元素追加（只动实例，不动模板）。
     * 框架数组里元素以 cid 为身份键的（relations）走 addRelationEntry；其余框架数组
     * （如 tools）与作者数组同口径开放元素新增。
     */
    addArrayElement(scope, arrayPath) {
      assertWritable(scope, arrayPath);
      const r = resolveTemplatePath(scope, arrayPath);
      if (r === null || r.info.kind !== "array") throw new Error(`路径 "${arrayPath}" 不是结构化数组`);
      const elemChildren = elementChildrenOf(r.info);
      if (elemChildren == null) throw new Error(`数组 "${arrayPath}" 的元素结构不可解析`);
      if (scope !== WORLD_SCOPE && isFrameworkKey(scope, headKey(arrayPath)) && Object.hasOwn(elemChildren, "cid")) {
        throw new Error(`框架数组 "${arrayPath}" 的元素新增走 addRelationEntry（cid 必填）`);
      }
      const { parent, key } = ensureInstanceParent(scope, arrayPath);
      if (!Array.isArray(parent[key])) parent[key] = [];
      parent[key].push(materializeBlank(elemChildren));
    },

    /**
     * 结构化数组删除元素：按下标摘除（只动实例，不动模板；元素外壳随元素一起摘除，
     * 无侧车需要重映射）。
     */
    removeArrayElement(scope, arrayPath, index) {
      assertWritable(scope, arrayPath);
      if (!Number.isInteger(index) || index < 0) throw new Error(`下标 ${index} 非法`);
      const r = resolveTemplatePath(scope, arrayPath);
      if (r === null || r.info.kind !== "array") throw new Error(`路径 "${arrayPath}" 不是结构化数组`);
      const arr = arrayInstanceAt(scope, arrayPath);
      if (arr === null || index >= arr.length) throw new Error(`元素 [${index}] 不存在`);
      arr.splice(index, 1);
    },

    /**
     * 开放式键值映射新增条目：校验目标为已声明开放式 map（无封闭 keys）且非程序只读，
     * 动态键名合法且不重复，按元素结构物化初始外壳条目落入实例字典。
     */
    addMapEntry(scope, mapPath, entryKey) {
      assertWritable(scope, mapPath);
      const r = resolveTemplatePath(scope, mapPath);
      if (r === null || r.info.kind !== "map") throw new Error(`路径 "${mapPath}" 不是键值映射`);
      if (Array.isArray(r.info.keys) && r.info.keys.length > 0) {
        throw new Error(`键值映射 "${mapPath}" 使用封闭键表，不支持新增动态键`);
      }
      if (typeof entryKey !== "string" || entryKey.trim() === "" || entryKey !== entryKey.trim()) {
        throw new Error("映射键名不能为空且不可含首尾空白");
      }
      if (!isDynamicKeyName(entryKey)) {
        throw new Error(`映射键名 "${entryKey}" 非法（不可含 . / [ / ]、非纯数字、非 * 且不可用保留名）`);
      }
      const elemChildren = elementChildrenOf(r.info);
      if (elemChildren == null) throw new Error(`键值映射 "${mapPath}" 的元素结构不可解析`);
      const { parent, key } = ensureInstanceParent(scope, mapPath);
      if (!isPlainObject(parent[key]) || isShell(parent[key])) parent[key] = {};
      const dict = parent[key];
      if (Object.hasOwn(dict, entryKey)) throw new Error(`映射条目 "${entryKey}" 已存在`);
      dict[entryKey] = materializeMapEntry(elemChildren);
    },

    /**
     * 开放式键值映射删除条目：校验目标为已声明开放式 map（无封闭 keys）且非程序只读，
     * 从实例字典删除指定动态键。
     */
    removeMapEntry(scope, mapPath, entryKey) {
      assertWritable(scope, mapPath);
      const r = resolveTemplatePath(scope, mapPath);
      if (r === null || r.info.kind !== "map") throw new Error(`路径 "${mapPath}" 不是键值映射`);
      if (Array.isArray(r.info.keys) && r.info.keys.length > 0) {
        throw new Error(`键值映射 "${mapPath}" 使用封闭键表，不支持删除键`);
      }
      const dict = instanceAt(scope, mapPath);
      if (!isPlainObject(dict) || isShell(dict) || !Object.hasOwn(dict, entryKey) || HIDDEN_TAG_KEYS.has(entryKey)) {
        throw new Error(`映射条目 "${entryKey}" 不存在`);
      }
      delete dict[entryKey];
    },

    /** 保存载荷：编辑后的工作副本（两域都是单树；结构编辑在世界页，不在此）。 */
    getPayload() {
      return { world, characters };
    },
  };
}

const ROUTE_ENTRY_REQUIRED_KEYS = ["source", "mode", "direction", "target", "threshold"];

/** 开放式映射条目物化：数值路由条目赋予合法默认外壳（nullable 数值字段置 null），其余按空白物化。 */
function materializeMapEntry(elemChildren) {
  const entry = materializeBlank(elemChildren);
  const isRouteShape = ROUTE_ENTRY_REQUIRED_KEYS.every((k) => {
    const info = Object.hasOwn(elemChildren, k) ? classifyRawDecl(elemChildren[k]) : null;
    return info !== null && info.kind === "terminal" && info.valueType === "string";
  });
  if (isRouteShape) {
    entry["mode"] = { value: "intercept", tags: [] };
    entry["direction"] = { value: "decrease", tags: [] };
    entry["threshold"] = { value: "0", tags: [] };
    if (Object.hasOwn(entry, "ratio")) entry["ratio"] = { value: null, tags: [] };
    if (Object.hasOwn(entry, "priority")) entry["priority"] = { value: null, tags: [] };
  }
  return entry;
}

/** 按元素结构物化空白元素：末端取默认值、容器递归、嵌套数组/映射留空容器。 */
function materializeBlank(childrenRaw) {
  const out = {};
  for (const [key, raw] of Object.entries(childrenRaw)) {
    const info = classifyRawDecl(raw);
    if (info === null) continue;
    if (info.kind === "terminal") out[key] = { value: defaultValueFor(info.valueType), tags: [] };
    else if (info.kind === "container") out[key] = materializeBlank(info.children);
    else if (info.kind === "array") out[key] = [];
    else out[key] = {}; // 嵌套映射：空对象起步
  }
  return out;
}
