/**
 * 变量模板声明树结构编辑数据核心（纯逻辑，零 DOM 零网络，node:test 可直接 import）。
 *
 * 持有世界包 vars-template 原始声明树工作副本 {world, character, types?}（调用方深拷贝
 * 后传入，全部编辑原地作用于副本），服务世界页「变量模板」子区：纯声明树结构编辑——
 * 无实例列、无值编辑（实例状态编辑在游玩页直编 modal，见 var-tree-model）。
 *
 * 同时是声明树共享原语的唯一出处（var-tree-model / vars-tags-model 复用）：
 * VALUE_TYPES / defaultValueFor / isPlainObject / classifyRawDecl / validateBaseName /
 * isDynamicKeyName / formulaViewOf / formulaHasScan / collectTypeRefs / splitVarPath /
 * isIndexSegment。
 *
 * 声明节点形态：末端（字符串简写 / {valueType, formula?}）/ 容器（{children}）/
 * 结构化数组（{array: {type} 引用类型 | {array: {children}} 内联元素结构；元素根不得
 * 又是数组）/ 键值映射（{map: {type|children, keys?}}：元素结构与数组同口径，可选
 * 封闭键表 keys = 声明序的动态键集合，省略 = 开放动态）。types = 纯结构别名注册表
 * （每类型只能 {children}）。
 *
 * 路径语法（splitVarPath 拆段）：`键[数字]` = 数组精确下标、`键[*]` = 数组/映射通配、
 * `键.键名` = 映射动态键；声明编辑导航对内联元素结构一律经 `[*]` 段
 * （如 items[*].name / stats[*].origin）。
 *
 * 视图模型（buildRootView 世界/角色根 + buildTypesView 类型区）：
 * - 末端 = declTerminal（valueType + 结构化 formula 视图）；容器 = declContainer
 *   （可递归新增）；结构化数组 = declArray、键值映射 = declMap（引用类型只显示徽记，
 *   字段到类型区编辑；内联元素结构可经 `[*]` 路径递归编辑；映射带 keys 封闭键表）；
 * - character 根必需声明 attachtags/tags 保护性拒删（服务端 parse 仍是最终闸）；
 * - **两个根视图都并入服务端框架声明显示**（注入自 GET /api/framework，框架节点
 *   system 标记 + 全部操作禁用，作者子树原序随后）。框架声明只是显示注入：一切写
 *   操作对框架路径抛错，保存载荷仍是原始作者模板。formula 校验的根内路径解析同样
 *   并入框架声明（作者公式可绑框架 number 末端，与服务端 parseVarsTemplate 并入后
 *   解析口径一致）。
 *
 * 编辑操作（先校验后落副本，非法即抛错，消息给编辑器错误行原样展示）：
 * - addDecl / deleteDecl：容器「+」——扁平末端（六 valueType 字符串简写声明）/
 *   结构体（{children:{}}）/ 结构化数组（引用类型或内联元素结构）/ 键值映射
 *   （引用类型或内联元素结构，可带封闭 keys）；删除 = 摘声明；
 * - renameDecl / renameType / renameTypeField：变量/类型/类型字段改名（键序原地
 *   保留；系统节点与 character 根必需声明保护；类型改名同步改写 array/map 引用）；
 * - changeDeclType / changeTypeFieldType：原地切换声明种类/值类型/目标类型/封闭键
 *   表（系统节点与 character 根必需声明保护；inspectDestructiveChange /
 *   inspectTypeFieldDestructiveChange 供界面提示将被清空的子节点与从动公式）；
 * - updateMapKeys / updateTypeMapKeys：封闭键表编辑（null / 空数组 = 转开放动态）；
 * - addType / deleteType / addTypeField / removeTypeField：类型区——新建类型 = 命名
 *   空结构体；删除类型前端预检引用（含数组元素 {type} 引用；服务端保存时严格解析
 *   仍是最终闸）；
 * - setDeclFormula：末端 formula 声明编辑/清空（expr + binds 仅 number 末端，
 *   binds 值 = 同根 number 末端路径；get_buffs 仅 number 末端，base = 同根 number
 *   末端路径、sources = 同根 string 末端路径或结构化来源对象；union 仅 string_list
 *   末端，terms = attach 子树路径项 + sys 系统字段项（仅 character 根、不重复）；
 *   character 根 attachtags 不得挂 formula、tags 必须保持 union；末端已有含 scan
 *   绑定的 formula = 只读，编辑/清空一律拒并提示到 JSON 直编）；
 * - setTypeDeclFormula：类型声明内末端 formula 编辑/清空（binds/base 以类型根为
 *   基准校验与展示，get_buffs 的 sources 指向属主根故不做类型内解析否决；引用类型
 *   数组元素内的末端不开放，到其类型上编辑；含 scan 绑定的 formula 同样只读拒写）；
 * - setDeclRequired / setTypeFieldRequired：存在性（required）开关（系统节点与根节点
 *   拒写；字符串简写升为完整形，取消时无 formula 可回简写）；
 * - setArrayOptions / setTypeFieldArrayOptions：结构化数组的分类（category）与容量
 *   （maxItems + overflow 成对）编辑（分类仅限根内非嵌套数组，元素结构根须直接声明
 *   string 末端 category 且同根同名分类数组唯一；类型内只开放容量）。
 */

export const VALUE_TYPES = ["number", "string", "boolean", "number_list", "string_list", "tag_list"];

/** 结构化数组容量溢出策略封闭集（与服务端模板契约一致，顺序即编辑器下拉顺序）。 */
export const ARRAY_OVERFLOW_POLICIES = [
  "evict-oldest",
  "reject",
  "confirm-evict-oldest",
  "choose-victim",
  "choose-replace",
];

/** 模板容器子键保留名（与服务端模板契约一致；character 根 tags 为契约豁免）。 */
const RESERVED_NAMES = new Set(["value", "tags", "formula"]);

/** character 根模板必需声明（删了服务端必拒，前端直接保护）。 */
const CHAR_ROOT_REQUIRED = new Set(["attachtags", "tags"]);

/** 公式标识符合法性（binds 键）。 */
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 含 scan 绑定的公式只读保护提示（编辑/清空一律拒，改到 JSON 直编）。 */
const SCAN_READONLY_MSG = "含数值规则扫描绑定的公式请在 JSON 中直接编辑";

// ---------------------------------------------------------------------------
// 共享原语（var-tree-model / vars-tags-model 复用）
// ---------------------------------------------------------------------------

export function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 映射动态键名合法性（与服务端 isDynamicKeyName 同口径）：非空、非保留名
 * （value/tags/formula）、不含 `.` / `[` / `]`（与路径分段/下标语法冲突）、
 * 非纯数字（与数组下标寻址冲突）、非 `*`（与通配冲突）。
 */
export function isDynamicKeyName(key) {
  if (typeof key !== "string" || key === "" || key === "*") return false;
  if (RESERVED_NAMES.has(key)) return false;
  if (key.includes(".") || key.includes("[") || key.includes("]")) return false;
  if (/^\d+$/.test(key)) return false;
  return true;
}

/**
 * 封闭键表校验（非空、逐键动态键名合法、不重复）；返回深拷贝。
 * 空数组不是「无 keys」：省略 keys = 开放动态键，给出即须非空封闭定键（与服务端同口径）。
 */
function validateMapKeys(keys, at) {
  if (!Array.isArray(keys) || keys.length === 0) throw new Error(`map 的 keys 须为非空字符串数组（${at}）`);
  const seen = new Set();
  const out = [];
  for (const key of keys) {
    if (!isDynamicKeyName(key)) {
      throw new Error(
        `字典动态键名 "${key}" 非法（${at}）：不得为空 / 保留名 value、tags、formula / "*" / 纯数字 / 含 "." "[" "]"`,
      );
    }
    if (seen.has(key)) throw new Error(`map 的 keys 含重复键 "${key}"（${at}）`);
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** 写入封闭键表：null / 空数组 = 摘 keys（开放动态），非空 = 校验后按声明序落盘。 */
function writeMapKeys(rawDecl, keys, at) {
  if (!isPlainObject(rawDecl) || !isPlainObject(rawDecl.map)) throw new Error(`路径 "${at}" 不是键值映射声明`);
  if (keys === null || keys === undefined || (Array.isArray(keys) && keys.length === 0)) {
    delete rawDecl.map.keys;
    return;
  }
  rawDecl.map.keys = validateMapKeys(keys, at);
}

/** 映射声明是否为封闭键表（keys 非空数组；开放动态 = null）。 */
function mapKeysOf(info) {
  return Array.isArray(info.keys) && info.keys.length > 0 ? [...info.keys] : null;
}

/** 映射段导航判定：`*` 通配，或合法动态键名（封闭键表时须命中声明键）。 */
function isMapNavSegment(seg, info) {
  if (seg === "*") return true;
  if (!isDynamicKeyName(seg)) return false;
  const keys = mapKeysOf(info);
  return keys === null || keys.includes(seg);
}

/**
 * 原始声明节点判别：末端（简写/完整形）/ 容器 / 结构化数组 / 键值映射；不可判别 = null。
 * 数组/映射元素 = {type} 引用类型（elementType）或 {children} 内联结构（elementChildren）；
 * 映射另带封闭键表 keys（声明序；开放动态 = null）；结构化数组另带分类与容量
 * （category / maxItems / overflow，未声明为 false / null）。
 * 所有对象声明同步读出存在性 required（字符串简写恒为 false）。
 */
export function classifyRawDecl(raw) {
  if (typeof raw === "string") {
    return VALUE_TYPES.includes(raw)
      ? { kind: "terminal", valueType: raw, formula: undefined, required: false }
      : null;
  }
  if (!isPlainObject(raw)) return null;
  const required = raw.required === true;
  if (isPlainObject(raw.array)) {
    const options = {
      category: raw.category === true,
      maxItems: typeof raw.maxItems === "number" ? raw.maxItems : null,
      overflow: typeof raw.overflow === "string" ? raw.overflow : null,
    };
    if (typeof raw.array.type === "string") {
      return {
        kind: "array",
        elementType: raw.array.type,
        elementChildren: undefined,
        required,
        ...options,
      };
    }
    if (isPlainObject(raw.array.children)) {
      return {
        kind: "array",
        elementType: undefined,
        elementChildren: raw.array.children,
        required,
        ...options,
      };
    }
    return null;
  }
  if (isPlainObject(raw.map)) {
    const keys = Array.isArray(raw.map.keys) ? [...raw.map.keys] : null;
    if (typeof raw.map.type === "string") {
      return { kind: "map", elementType: raw.map.type, elementChildren: undefined, keys, required };
    }
    if (isPlainObject(raw.map.children)) {
      return { kind: "map", elementType: undefined, elementChildren: raw.map.children, keys, required };
    }
    return null;
  }
  if (isPlainObject(raw.children)) return { kind: "container", children: raw.children, required };
  if (typeof raw.valueType === "string" && VALUE_TYPES.includes(raw.valueType)) {
    return { kind: "terminal", valueType: raw.valueType, formula: raw.formula, required };
  }
  return null;
}

/** 各 valueType 的默认初始值。 */
export function defaultValueFor(valueType) {
  switch (valueType) {
    case "number":
      return 0;
    case "string":
      return "";
    case "boolean":
      return false;
    case "number_list":
      return [];
    case "string_list":
      return [];
    case "tag_list":
      return [];
    default:
      throw new Error(`未知 valueType "${valueType}"`);
  }
}

/** 变量名基础合法性：非空、无路径分隔符/下标括号、非保留名。 */
export function validateBaseName(name) {
  if (typeof name !== "string" || name.trim() === "") throw new Error("变量名不能为空");
  if (name.includes(".")) throw new Error(`变量名 "${name}" 不得包含 "."`);
  if (name.includes("[") || name.includes("]")) throw new Error(`变量名 "${name}" 不得包含 "[" / "]"`);
  if (RESERVED_NAMES.has(name)) throw new Error(`变量名 "${name}" 为保留名`);
}

/** union sys 项名封闭集（与服务端模板契约一致）。 */
const SYS_TERM_NAMES = ["cid", "location", "channel"];

/**
 * 单个 bind 值是否为数值规则扫描绑定（对象且带 scan 键；内部形状不在此校验——
 * 那是服务端模板解析的职责，前端只做只读判别）。
 */
function isScanBind(bind) {
  return isPlainObject(bind) && Object.hasOwn(bind, "scan");
}

/**
 * 原始 formula 是否含数值规则扫描绑定（binds 任一值为 scan 绑定）。
 * 供视图标记与写入只读保护复用；不可判别 = false。
 */
export function formulaHasScan(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.binds)) return false;
  return Object.values(raw.binds).some(isScanBind);
}

/**
 * formula 原始声明 → 结构化视图（expr / get_buffs / union；不可判别 = null）。
 * union 视图扁平化：paths = 全部 attach 项路径序接，sys = 三个系统字段项勾选态，
 * hasAttach = 含至少一个 attach 项（编辑器按「一个 attach 块 + 三个 sys 勾选」重写 terms）。
 * get_buffs 视图固定四个参数默认：pattern 缺省 = "buff"、target 缺省 = null（map 元素内
 * 动态取当前字典键），sources 逐项拷贝（结构化来源对象保留 group/groupBy/groupPrefix）。
 * expr 视图的 binds 保持原始浅拷贝（scan 绑定不转换，仅以 hasScan 标记只读）。
 */
export function formulaViewOf(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.op === "get_buffs") {
    const sources = Array.isArray(raw.sources)
      ? raw.sources.map((source) => (typeof source === "string" ? source : { ...source }))
      : [];
    return {
      kind: "get_buffs",
      base: typeof raw.base === "string" ? raw.base : "",
      sources,
      pattern: typeof raw.pattern === "string" && raw.pattern.trim() !== "" ? raw.pattern : "buff",
      target: typeof raw.target === "string" && raw.target.trim() !== "" ? raw.target : null,
      hasStructuredSources: sources.some((source) => typeof source !== "string"),
    };
  }
  if (raw.op === "union") {
    const paths = [];
    const sys = { cid: false, location: false, channel: false };
    let hasAttach = false;
    for (const term of Array.isArray(raw.terms) ? raw.terms : []) {
      if (isPlainObject(term) && Array.isArray(term.attach)) {
        hasAttach = true;
        paths.push(...term.attach);
      } else if (isPlainObject(term) && Object.hasOwn(sys, term.sys)) {
        sys[term.sys] = true;
      }
    }
    return { kind: "union", paths, sys, hasAttach };
  }
  if (typeof raw.expr === "string") {
    return {
      kind: "expr",
      expr: raw.expr,
      binds: isPlainObject(raw.binds) ? { ...raw.binds } : {},
      hasScan: formulaHasScan(raw),
    };
  }
  return null;
}

/**
 * union terms 校验（与服务端 parse 同口径）：terms 非空；attach 路径经 resolveTarget
 * 对拍（须解析到容器/数组声明）；sys 项须 allowSys 且不重复。
 * resolveTarget(p) 返回 {kind} 或 null（不可解析）。
 */
function checkUnionTerms(terms, allowSys, resolveTarget, scopeLabel) {
  if (!Array.isArray(terms) || terms.length === 0) throw new Error("union 须带非空 terms 数组");
  const seenSys = new Set();
  for (const term of terms) {
    if (isPlainObject(term) && Array.isArray(term.attach)) {
      for (const p of term.attach) {
        if (typeof p !== "string" || p.trim() === "") throw new Error("union attach 含空路径");
        const target = resolveTarget(p);
        if (target === null) throw new Error(`union attach 路径 "${p}" 在${scopeLabel}内不可解析`);
        if (target.kind === "terminal") throw new Error(`union attach 路径 "${p}" 必须解析到容器/数组声明`);
      }
      continue;
    }
    if (isPlainObject(term) && typeof term.sys === "string") {
      if (!SYS_TERM_NAMES.includes(term.sys)) throw new Error(`未知 union sys 项 "${term.sys}"`);
      if (!allowSys) throw new Error(`union sys 项 "${term.sys}" 只允许出现在 character 根`);
      if (seenSys.has(term.sys)) throw new Error(`union terms 内 sys 项 "${term.sys}" 重复`);
      seenSys.add(term.sys);
      continue;
    }
    throw new Error('union term 须为 {attach: [...]} 或 {sys: "cid|location|channel"}');
  }
}

/** 收集原始声明子树内全部类型引用名（含数组/映射元素 {type} 引用）。 */
export function collectTypeRefs(raw, out) {
  if (typeof raw === "string" || !isPlainObject(raw)) return;
  if (isPlainObject(raw.array)) {
    if (typeof raw.array.type === "string") {
      out.push(raw.array.type);
      return;
    }
    if (isPlainObject(raw.array.children)) {
      for (const child of Object.values(raw.array.children)) collectTypeRefs(child, out);
    }
  }
  if (isPlainObject(raw.map)) {
    if (typeof raw.map.type === "string") {
      out.push(raw.map.type);
      return;
    }
    if (isPlainObject(raw.map.children)) {
      for (const child of Object.values(raw.map.children)) collectTypeRefs(child, out);
    }
  }
  if (isPlainObject(raw.children)) {
    for (const child of Object.values(raw.children)) collectTypeRefs(child, out);
  }
}

const SEG_RE = /^([^[\]]+?)(?:\[(\d+|\*)\])?$/;

/**
 * 路径拆段（与服务端 splitVarPath 同口径）：`a.b[0].c[*]` → ["a","b","0","c","*"]；
 * 非法段（裸括号/空键）= 抛错。
 */
export function splitVarPath(path) {
  const out = [];
  for (const raw of path.split(".")) {
    const m = SEG_RE.exec(raw);
    if (m === null) throw new Error(`路径 "${path}" 含非法段 "${raw}"（下标语法：键[数字] / 键[*]）`);
    out.push(m[1]);
    if (m[2] !== undefined) out.push(m[2]);
  }
  return out;
}

/** 段 = 数组下标（精确数字或 `*` 通配）。 */
export function isIndexSegment(seg) {
  return seg === "*" || /^\d+$/.test(seg);
}

// ---------------------------------------------------------------------------
// 模型工厂
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {object} deps.template vars-template 原始声明树工作副本（{world, character, types?}；
 *   编辑直接改它；缺 types 键视为空类型区）
 * @param {object} [deps.framework] GET /api/framework 载荷（{character, world, policies}）：
 *   框架字段原始声明（显示注入，只读）+ 策略表；缺省 = 只呈现作者声明
 */
export function createVarDeclModel({ template, framework }) {
  if (!isPlainObject(template)) throw new Error("变量模板须为对象");
  const fw = isPlainObject(framework) ? framework : {};
  /** 框架声明子键表（显示注入，代码持有，不进模板文件）。 */
  const FRAMEWORK = {
    world: isPlainObject(fw.world) ? fw.world : {},
    character: isPlainObject(fw.character) ? fw.character : {},
  };
  const frameworkKeysOf = (root) => new Set(Object.keys(FRAMEWORK[root === "world" ? "world" : "character"]));

  /** 根列表：世界 / 角色（共享模板）。 */
  const ROOTS = [
    { id: "world", label: "世界" },
    { id: "character", label: "角色（共享模板）" },
  ];

  // ---- 声明树导航 -----------------------------------------------------------

  function rootChildren(root) {
    const info = classifyRawDecl(template[root]);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /**
   * 框架声明写护栏：根首段（先拆 `键[下标]` 取键）命中框架声明键即拒——框架字段由
   * 服务端声明树持有（显示注入，不进模板文件），任何写操作不得落工作副本。
   */
  function assertNotFrameworkDecl(root, path) {
    let head = "";
    try {
      head = splitVarPath(path)[0] ?? "";
    } catch {
      head = "";
    }
    if (frameworkKeysOf(root).has(head)) {
      throw new Error(`"${head}" 属框架声明（代码持有），只读不写回`);
    }
  }

  function rawTypes() {
    return isPlainObject(template.types) ? template.types : {};
  }

  function typeChildren(typeName) {
    const info = classifyRawDecl(rawTypes()[typeName]);
    return info !== null && info.kind === "container" ? info.children : null;
  }

  /**
   * 解析根内路径到原始声明节点（`键[数字]`/`键[*]` 下标段穿越数组元素结构，映射层
   * 按键名或 `[*]` 段穿越元素结构——引用类型的元素解析为类型声明且 crossedElement
   * 置位，其下节点不开放增删；内联元素结构可编辑）。根首层带服务端框架声明 overlay：
   * 查找并入框架字段（formula 校验可解析系统末端），parent 仍指作者子树表——系统节点
   * 的写操作由各写操作的系统护栏先拒，不会落到这里。
   * @returns {{raw: any, info: object, parent: {children: object, key: string}|null,
   *            crossedElement: boolean} | null} 不可解析 = null
   */
  function resolveDeclPath(root, path) {
    const children = rootChildren(root);
    if (children === null) return null;
    if (path === "") {
      return { raw: null, info: { kind: "container", children }, parent: null, crossedElement: false };
    }
    let segs;
    try {
      segs = splitVarPath(path);
    } catch {
      return null;
    }
    // layer：map = 当前可按键查找的子键表（sys = 根首层的框架声明 overlay）；
    // locked = 引用类型数组/映射的元素结构（只读导航，不开放增删）
    let layer = { map: children, sys: FRAMEWORK[root === "world" ? "world" : "character"], locked: false };
    let crossedElement = false;
    for (let i = 0; i < segs.length; i++) {
      const key = segs[i];
      let raw = layer.map[key];
      if (raw === undefined) {
        if (layer.sys === null || !Object.hasOwn(layer.sys, key)) return null;
        raw = layer.sys[key];
      }
      const info = classifyRawDecl(raw);
      if (info === null) return null;
      const parent = { children: layer.map, key };
      if (i === segs.length - 1) return { raw, info, parent, crossedElement };
      if (info.kind === "container") {
        layer = { map: info.children, sys: null, locked: layer.locked };
        continue;
      }
      if (info.kind === "array") {
        const idx = segs[i + 1];
        if (idx === undefined || !isIndexSegment(idx)) return null;
        i += 1; // 消费下标段
        if (i === segs.length - 1) {
          // 路径止于元素本身（如 items[*]）：呈现为元素结构容器（引用类型 = 只读导航）
          const map = info.elementType !== undefined ? typeChildren(info.elementType) : info.elementChildren;
          if (map == null) return null;
          return {
            raw: null,
            info: { kind: "container", children: map },
            parent: null,
            crossedElement: info.elementType !== undefined,
          };
        }
        if (info.elementType !== undefined) {
          const map = typeChildren(info.elementType);
          if (map === null) return null;
          layer = { map, sys: null, locked: true };
          crossedElement = true;
        } else {
          layer = { map: info.elementChildren, sys: null, locked: layer.locked };
        }
        continue;
      }
      if (info.kind === "map") {
        const seg = segs[i + 1];
        if (seg === undefined || !isMapNavSegment(seg, info)) return null;
        i += 1; // 消费动态键/通配段
        const map = info.elementType !== undefined ? typeChildren(info.elementType) : info.elementChildren;
        if (map == null) return null;
        if (i === segs.length - 1) {
          // 路径止于映射条目（如 stats.HP / stats[*]）：呈现为元素结构容器
          return {
            raw: null,
            info: { kind: "container", children: map },
            parent: null,
            crossedElement: info.elementType !== undefined,
          };
        }
        if (info.elementType !== undefined) {
          layer = { map, sys: null, locked: true };
          crossedElement = true;
        } else {
          layer = { map, sys: null, locked: layer.locked };
        }
        continue;
      }
      return null; // 穿越末端
    }
    return null;
  }

  /**
   * 类型声明内导航：沿 {children} 普通容器与内联数组/映射元素结构（`[*]` 段）下行到
   * 目标容器子键表；穿越引用类型元素或末端 = 抛错（其字段请到对应类型上编辑）。
   */
  function typeDeclContainerAt(typeName, containerPath) {
    let children = typeChildren(typeName);
    if (children === null) {
      throw new Error(`类型 "${typeName}" 未声明`);
    }
    let segs;
    try {
      segs = containerPath === "" ? [] : splitVarPath(containerPath);
    } catch {
      throw new Error(`类型 "${typeName}" 路径 "${containerPath || "<根>"}" 不可解析`);
    }
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const raw = children[seg];
      const info = raw === undefined ? null : classifyRawDecl(raw);
      if (info === null) throw new Error(`类型 "${typeName}" 路径 "${containerPath || "<根>"}" 不可解析`);
      if (info.kind === "array" || info.kind === "map") {
        const idx = segs[i + 1];
        const ok = info.kind === "array" ? idx !== undefined && isIndexSegment(idx) : idx !== undefined && isMapNavSegment(idx, info);
        if (!ok) {
          throw new Error(
            info.kind === "array"
              ? `类型 "${typeName}" 路径 "${containerPath}" 的数组层需要 [*] 段`
              : `类型 "${typeName}" 路径 "${containerPath}" 的映射层需要键名或 [*] 段`,
          );
        }
        i += 1;
        if (info.elementType !== undefined) {
          throw new Error(
            `引用类型${info.kind === "array" ? "数组" : "映射"} "${seg}" 的元素字段请到类型 "${info.elementType}" 上编辑`,
          );
        }
        children = info.elementChildren;
        continue;
      }
      if (info.kind !== "container") throw new Error(`类型 "${typeName}" 路径 "${containerPath}" 穿越末端`);
      children = info.children;
    }
    return children;
  }

  /**
   * 类型内路径解析（formula binds/paths 校验基准 = 类型根；数组层按下标段、映射层
   * 按键名/`[*]` 段穿越——引用类型元素按模板语义穿越到类型声明，与服务端类型内联后
   * 的解析口径一致）。不可解析 = null。
   */
  function resolveInType(typeName, path) {
    let children = typeChildren(typeName);
    if (children === null) return null;
    let segs;
    try {
      segs = path === "" ? [] : splitVarPath(path);
    } catch {
      return null;
    }
    if (segs.length === 0) return { kind: "container", children };
    let info = null;
    for (let i = 0; i < segs.length; i++) {
      const raw = children[segs[i]];
      info = raw === undefined ? null : classifyRawDecl(raw);
      if (info === null) return null;
      if (i === segs.length - 1) return info;
      if (info.kind === "container") {
        children = info.children;
      } else if (info.kind === "array" || info.kind === "map") {
        const idx = segs[i + 1];
        const ok = info.kind === "array" ? idx !== undefined && isIndexSegment(idx) : idx !== undefined && isMapNavSegment(idx, info);
        if (!ok) return null;
        i += 1; // 消费下标/动态键段
        const next = info.elementType !== undefined ? typeChildren(info.elementType) : info.elementChildren;
        if (next == null) return null;
        if (i === segs.length - 1) return { kind: "container", children: next };
        children = next;
      } else {
        return null; // 穿越末端
      }
    }
    return info;
  }

  /** 类型内声明节点定位（父容器子键表 + 原始节点 + 类别；不可解析 = 抛错）。 */
  function typeDeclNodeAt(typeName, path) {
    const segs = splitVarPath(path);
    if (segs.length === 0) throw new Error("字段路径为空");
    const dot = path.lastIndexOf(".");
    // 父容器路径保留 `[*]` / `[数字]` 下标语法（末段拼接会把下标拆成裸 `*` 段）
    const children = typeDeclContainerAt(typeName, dot < 0 ? "" : path.slice(0, dot));
    const key = dot < 0 ? path : path.slice(dot + 1);
    const raw = children[key];
    const info = raw === undefined ? null : classifyRawDecl(raw);
    if (info === null) throw new Error(`类型 "${typeName}" 路径 "${path}" 不可解析`);
    return { children, key, raw, info };
  }

  /** 类型内末端定位（写 formula 用；穿越引用类型元素 = 抛错，到其类型上编辑）。 */
  function typeDeclTerminalAt(typeName, path) {
    const r = typeDeclNodeAt(typeName, path);
    if (r.info.kind !== "terminal") throw new Error(`类型 "${typeName}" 路径 "${path}" 不是末端`);
    return r;
  }

  /** 类型内 formula 校验（binds/base 以类型根或最近内联元素结构根为基准；types 双根共享，sys 项一律拒；formula = null 直接放行）。 */
  function validateTypeFormula(typeName, valueType, formula, elementPath = null) {
    if (formula === null) return;
    if (isPlainObject(formula) && formula.op === "get_buffs") {
      if (valueType !== "number") throw new Error("get_buffs 公式只能挂在 number 末端");
      const basePath = elementPath === null ? formula.base : `${elementPath}.${formula.base}`;
      const base = resolveInType(typeName, basePath);
      if (base === null || base.kind !== "terminal" || base.valueType !== "number") {
        throw new Error(`get_buffs base "${formula.base}" 必须解析到当前作用域内的 number 末端`);
      }
      // sources 指向属主根：类型内不做路径解析否决（结构校验已由 normalizeGetBuffsSpec 完成）
      return;
    }
    if (isPlainObject(formula) && formula.op === "union") {
      if (valueType !== "string_list") throw new Error("union 只能挂在 string_list 末端");
      checkUnionTerms(formula.terms, false, (p) => resolveInType(typeName, p), `类型 "${typeName}"`);
      return;
    }
    if (isPlainObject(formula) && typeof formula.expr === "string") {
      if (valueType !== "number") throw new Error("expr 公式只能挂在 number 末端");
      if (formula.expr.trim() === "") throw new Error("表达式不能为空");
      const binds = isPlainObject(formula.binds) ? formula.binds : {};
      for (const [ident, p] of Object.entries(binds)) {
        if (!IDENT_RE.test(ident)) throw new Error(`binds 键 "${ident}" 不是合法标识符`);
        if (isScanBind(p)) throw new Error(SCAN_READONLY_MSG);
        if (typeof p !== "string" || p.trim() === "") throw new Error(`binds "${ident}" 的路径为空`);
        const target = resolveInType(typeName, p);
        if (target === null || target.kind !== "terminal" || target.valueType !== "number") {
          throw new Error(`binds "${ident}" 的路径 "${p}" 必须解析到类型内 number 末端`);
        }
      }
      return;
    }
    throw new Error('formula 须为 {expr, binds?}、{op: "get_buffs", base, sources, ...}、{op: "union", terms} 或 null');
  }

  // ---- 视图模型构建 ---------------------------------------------------------

  /**
   * 声明子树 → 视图节点（引用类型数组不展开——元素字段到类型区编辑）。
   * system = 框架声明节点：system 标记（呈现层徽记）+ canDelete 强制 false，
   * 容器/内联数组子节点递归继承（系统容器内全禁）。
   */
  function buildNode(key, path, raw, canDelete, system = false) {
    const info = classifyRawDecl(raw);
    if (info === null) {
      return { key, path, kind: "unknown", display: JSON.stringify(raw) ?? "undefined" };
    }
    if (info.kind === "terminal") {
      const derived = info.formula !== undefined;
      return {
        key, path, kind: "declTerminal",
        valueType: info.valueType,
        derived,
        formula: derived ? formulaViewOf(info.formula) : null,
        required: info.required === true,
        canDelete: canDelete && !system,
        system,
      };
    }
    if (info.kind === "array") {
      const node = {
        key, path, kind: "declArray",
        elementType: info.elementType ?? null,
        required: info.required === true,
        category: info.category === true,
        maxItems: info.maxItems ?? null,
        overflow: info.overflow ?? null,
        canDelete: canDelete && !system,
        system,
      };
      if (info.elementChildren !== undefined) {
        node.children = Object.entries(info.elementChildren).map(([childKey, childRaw]) =>
          buildNode(childKey, `${path}[*].${childKey}`, childRaw, true, system),
        );
      }
      return node;
    }
    if (info.kind === "map") {
      const node = {
        key, path, kind: "declMap",
        elementType: info.elementType ?? null,
        keys: mapKeysOf(info),
        required: info.required === true,
        canDelete: canDelete && !system,
        system,
      };
      if (info.elementChildren !== undefined) {
        node.children = Object.entries(info.elementChildren).map(([childKey, childRaw]) =>
          buildNode(childKey, `${path}[*].${childKey}`, childRaw, true, system),
        );
      }
      return node;
    }
    return {
      key, path, kind: "declContainer",
      children: Object.entries(info.children).map(([childKey, childRaw]) =>
        buildNode(childKey, path === "" ? childKey : `${path}.${childKey}`, childRaw, true, system),
      ),
      required: info.required === true,
      canDelete: canDelete && !system,
      system,
    };
  }

  /**
   * 结构新增/改型规格 → 模板声明（kind 缺省 = terminal，字符串简写；无实例联动）。
   * map / mapInline 的 keys 为封闭键表（非空才写入；空数组/省略 = 开放动态键）。
   */
  function buildDeclForSpec(spec, at) {
    const kind = spec.kind ?? "terminal";
    if (kind === "terminal") {
      if (!VALUE_TYPES.includes(spec.valueType)) throw new Error(`未知 valueType "${spec.valueType}"`);
      return spec.valueType; // 字符串简写
    }
    if (kind === "struct") return { children: {} };
    if (kind === "array") {
      if (typeof spec.typeName !== "string" || typeChildren(spec.typeName) === null) {
        throw new Error(`类型 "${spec.typeName}" 未声明（可先在类型区新建）`);
      }
      return { array: { type: spec.typeName } };
    }
    if (kind === "arrayInline") return { array: { children: {} } };
    if (kind === "map") {
      if (typeof spec.typeName !== "string" || typeChildren(spec.typeName) === null) {
        throw new Error(`类型 "${spec.typeName}" 未声明（可先在类型区新建）`);
      }
      const decl = { map: { type: spec.typeName } };
      if (spec.keys !== undefined && spec.keys !== null && !(Array.isArray(spec.keys) && spec.keys.length === 0)) {
        decl.map.keys = validateMapKeys(spec.keys, at);
      }
      return decl;
    }
    if (kind === "mapInline") {
      const decl = { map: { children: {} } };
      if (spec.keys !== undefined && spec.keys !== null && !(Array.isArray(spec.keys) && spec.keys.length === 0)) {
        decl.map.keys = validateMapKeys(spec.keys, at);
      }
      return decl;
    }
    throw new Error(`未知种类 "${kind}"`);
  }

  /** 同名子键改键（重建 children 对象，新键留在原位置）。 */
  function renameKeyInPlace(children, oldKey, newKey) {
    const entries = [];
    for (const [key, value] of Object.entries(children)) entries.push([key === oldKey ? newKey : key, value]);
    for (const key of Object.keys(children)) delete children[key];
    for (const [key, value] of entries) children[key] = value;
  }

  /** 改型保留原声明的 required 标记（简写末端升级为完整形；非必需 = 原样）。 */
  function withRequiredFlag(rawDecl, original) {
    if (!isPlainObject(original) || original.required !== true) return rawDecl;
    if (typeof rawDecl === "string") return { valueType: rawDecl, required: true };
    return { ...rawDecl, required: true };
  }

  /**
   * 存在性写回：true 落 required: true（字符串简写升为 {valueType, required}）；
   * false 摘键——完整形仅剩 valueType 时回字符串简写，保持模板清晰。
   */
  function writeRequiredFlag(rawDecl, required) {
    if (required === true) {
      if (typeof rawDecl === "string") return { valueType: rawDecl, required: true };
      if (isPlainObject(rawDecl)) {
        rawDecl.required = true;
        return rawDecl;
      }
      throw new Error("声明节点形态不可判别");
    }
    if (!isPlainObject(rawDecl)) return rawDecl;
    delete rawDecl.required;
    const keys = Object.keys(rawDecl);
    if (keys.length === 1 && keys[0] === "valueType" && VALUE_TYPES.includes(rawDecl.valueType)) {
      return rawDecl.valueType;
    }
    return rawDecl;
  }

  /** 结构化数组的元素结构根子键表（引用类型查类型区，内联元素结构查自身；不可解析 = null）。 */
  function arrayElementChildrenOf(info) {
    if (info.elementType !== undefined) return typeChildren(info.elementType);
    return isPlainObject(info.elementChildren) ? info.elementChildren : null;
  }

  /**
   * 数组容量选项校验：maxItems 与 overflow 必须同时给出或同时清空
   * （两者皆 null/undefined = 清空容量限制）；返回 null = 清空，否则 = 待写入的一对值。
   */
  function validateArrayOptions(opts) {
    if (!isPlainObject(opts)) throw new Error("数组分类与容量选项须为对象");
    const hasMax = opts.maxItems !== null && opts.maxItems !== undefined;
    const hasOverflow = opts.overflow !== null && opts.overflow !== undefined;
    if (hasMax !== hasOverflow) {
      throw new Error("数组容量 maxItems 与 overflow 必须同时提供或同时清空");
    }
    if (!hasMax) return null;
    if (typeof opts.maxItems !== "number" || !Number.isInteger(opts.maxItems) || opts.maxItems <= 0) {
      throw new Error(`容量上限 maxItems 须为正整数（收到 ${String(opts.maxItems)}）`);
    }
    if (typeof opts.overflow !== "string" || !ARRAY_OVERFLOW_POLICIES.includes(opts.overflow)) {
      throw new Error(`溢出策略 overflow 须为 ${ARRAY_OVERFLOW_POLICIES.join(" / ")} 之一`);
    }
    return { maxItems: opts.maxItems, overflow: opts.overflow };
  }

  /** 容量写回：null = maxItems / overflow 两键都摘，否则成对落声明。 */
  function writeArrayCapacity(rawDecl, capacity) {
    if (capacity === null) {
      delete rawDecl.maxItems;
      delete rawDecl.overflow;
      return;
    }
    rawDecl.maxItems = capacity.maxItems;
    rawDecl.overflow = capacity.overflow;
  }

  /** 分类数组的元素结构根必须直接声明 string 末端 category（引用类型查类型声明，内联查自身）。 */
  function assertCategoryElementRoot(info, at) {
    const children = arrayElementChildrenOf(info);
    const categoryRaw = children === null ? undefined : children["category"];
    const categoryInfo = categoryRaw === undefined ? null : classifyRawDecl(categoryRaw);
    if (categoryInfo === null || categoryInfo.kind !== "terminal" || categoryInfo.valueType !== "string") {
      throw new Error(`分类数组的元素结构根必须直接声明 string 末端 category（${at}）`);
    }
  }

  /**
   * 根内全部已登记分类数组（分类名 = 声明路径末段；引用类型与内联元素结构内的数组一并
   * 收集，元素结构内的分类数组在服务端拒装，同名歧义判定仍然覆盖）。
   */
  function collectCategoryArrayPaths(root) {
    const types = rawTypes();
    const out = [];
    const walk = (raw, path, seenTypes) => {
      const info = classifyRawDecl(raw);
      if (info === null || info.kind === "terminal") return;
      if (info.kind === "array" || info.kind === "map") {
        if (info.kind === "array" && info.category === true) {
          const segs = path.split(".");
          out.push({ path, name: segs[segs.length - 1] ?? "" });
        }
        if (info.elementChildren !== undefined) {
          for (const [key, child] of Object.entries(info.elementChildren)) walk(child, `${path}[*].${key}`, seenTypes);
          return;
        }
        if (info.elementType !== undefined && !seenTypes.has(info.elementType)) {
          const typeRaw = types[info.elementType];
          if (typeRaw !== undefined) {
            const nextSeen = new Set(seenTypes);
            nextSeen.add(info.elementType);
            walk(typeRaw, `${path}[*]`, nextSeen);
          }
        }
        return;
      }
      for (const [key, child] of Object.entries(info.children)) {
        walk(child, path === "" ? key : `${path}.${key}`, seenTypes);
      }
    };
    walk(template[root], "", new Set());
    return out;
  }

  /** 同根内同名分类数组歧义拒绝（分类名 = 路径末段，自身路径除外）。 */
  function assertCategoryNameAvailable(root, path) {
    const segs = path.split(".");
    const name = segs[segs.length - 1] ?? "";
    for (const entry of collectCategoryArrayPaths(root)) {
      if (entry.path !== path && entry.name === name) {
        throw new Error(`分类数组同名歧义："${name}" 同时声明于 ${entry.path} 与 ${path}`);
      }
    }
  }

  /** 路径末段（声明节点键）替换为新键；末段之前原样保留。 */
  function replaceLastDeclSegment(path, newKey) {
    const segs = splitVarPath(path);
    const last = segs[segs.length - 1] ?? "";
    return last === "" || path === last ? newKey : `${path.slice(0, path.length - last.length)}${newKey}`;
  }

  /** 声明子树内是否含 formula（含自身与内联元素结构；引用类型的元素字段不在本节点内）。 */
  function hasFormulaDeep(raw) {
    const info = classifyRawDecl(raw);
    if (info === null) return false;
    if (info.kind === "terminal") return isPlainObject(raw) && raw.formula !== undefined;
    if (info.kind === "container") return Object.values(info.children).some(hasFormulaDeep);
    if (info.elementType !== undefined) return false;
    return Object.values(info.elementChildren).some(hasFormulaDeep);
  }

  /** 修改声明类型前的破坏性提示数据（子节点数 / 内联元素字段是否清空 / 从动公式是否丢失）。 */
  function destructiveReportOf(raw, info) {
    if (info.kind === "terminal") {
      return { hasChildren: false, hasFormula: hasFormulaDeep(raw), childCount: 0 };
    }
    if (info.kind === "container") {
      const childCount = Object.keys(info.children).length;
      return { hasChildren: childCount > 0, hasFormula: hasFormulaDeep(raw), childCount };
    }
    // 数组/映射：引用类型的元素字段在类型区（不随本节点改型丢失），仅内联元素结构计入
    const elementChildren = info.elementType !== undefined ? null : info.elementChildren;
    const childCount = isPlainObject(elementChildren) ? Object.keys(elementChildren).length : 0;
    return { hasChildren: childCount > 0, hasFormula: hasFormulaDeep(raw), childCount };
  }

  /** get_buffs 路径的同根相对限定（base/sources 不得带 world / characters 前缀）。 */
  function assertBuffRelativePath(path) {
    let segs;
    try {
      segs = splitVarPath(path);
    } catch {
      throw new Error(`get_buffs 路径 "${path}" 非法`);
    }
    const head = segs[0] ?? "";
    if (head === "world" || head === "characters") {
      throw new Error(`get_buffs 路径 "${path}" 须相对属主根（不得以 world / characters 开头）`);
    }
  }

  /** 单条 get_buffs 扫描来源规范化：非空路径字符串，或带非空 path 的结构化对象（其余字段原样拷贝）。 */
  function normalizeBuffSource(source) {
    if (typeof source === "string") {
      const path = source.trim();
      if (path === "") throw new Error("get_buffs sources 含空路径");
      assertBuffRelativePath(path);
      return path;
    }
    if (isPlainObject(source) && typeof source.path === "string" && source.path.trim() !== "") {
      assertBuffRelativePath(source.path.trim());
      return { ...source };
    }
    throw new Error("get_buffs sources 每项须为非空路径字符串或带非空 path 的对象");
  }

  /**
   * get_buffs 规格校验 + 规范化：只保留契约字段（op/base/sources 与可选的 pattern/target），
   * 丢弃 undefined 与空串；sources 结构化对象逐项拷贝保留 group/groupBy/groupPrefix。
   * base 的路径解析由调用方按作用域（根 / 类型根 / 内联元素结构根）追加校验。
   */
  function normalizeGetBuffsSpec(formula) {
    if (typeof formula.base !== "string" || formula.base.trim() === "") {
      throw new Error("get_buffs base 须为非空路径字符串");
    }
    const base = formula.base.trim();
    assertBuffRelativePath(base);
    if (!Array.isArray(formula.sources) || formula.sources.length === 0) {
      throw new Error("get_buffs sources 须为非空数组");
    }
    const spec = {
      op: "get_buffs",
      base,
      sources: formula.sources.map(normalizeBuffSource),
    };
    if (formula.pattern !== undefined) {
      if (typeof formula.pattern !== "string" || formula.pattern.trim() === "") {
        throw new Error("get_buffs pattern 须为非空字符串");
      }
      spec.pattern = formula.pattern.trim();
    }
    if (formula.target !== undefined) {
      if (typeof formula.target !== "string" || formula.target.trim() === "") {
        throw new Error("get_buffs target 须为非空字符串");
      }
      spec.target = formula.target.trim();
    }
    return spec;
  }

  /** 声明路径所在的内联元素结构根路径（最近的 `[*]` 段；不在内联元素内 = null）。 */
  function inlineElementPathOf(path) {
    const idx = path.lastIndexOf("[*]");
    return idx < 0 ? null : path.slice(0, idx + 3);
  }

  /** formula 声明校验（expr / get_buffs / union，对拍同根模板；sys 项仅 character 根放行；formula = null 直接放行）。 */
  function validateFormula(root, valueType, formula, elementPath = null) {
    if (formula === null) return;
    if (isPlainObject(formula) && formula.op === "get_buffs") {
      if (valueType !== "number") throw new Error("get_buffs 公式只能挂在 number 末端");
      const basePath = elementPath === null ? formula.base : `${elementPath}.${formula.base}`;
      const base = resolveDeclPath(root, basePath);
      if (base === null || base.info.kind !== "terminal" || base.info.valueType !== "number") {
        throw new Error(`get_buffs base "${formula.base}" 必须解析到当前作用域内的 number 末端`);
      }
      // sources 始终相对属主根：内联元素作用域内不做路径存在性否决（交由服务端挂载校验）
      if (elementPath !== null) return;
      for (const source of formula.sources) {
        const path = typeof source === "string" ? source : source.path;
        const hit = resolveDeclPath(root, path);
        if (hit === null || hit.info.kind !== "terminal" || hit.info.valueType !== "string") {
          throw new Error(`get_buffs sources 路径 "${path}" 必须解析到同根 string 末端`);
        }
      }
      return;
    }
    if (isPlainObject(formula) && formula.op === "union") {
      if (valueType !== "string_list") throw new Error("union 只能挂在 string_list 末端");
      checkUnionTerms(
        formula.terms,
        root === "character",
        (p) => {
          const r = resolveDeclPath(root, p);
          return r === null ? null : r.info;
        },
        "同根模板",
      );
      return;
    }
    if (isPlainObject(formula) && typeof formula.expr === "string") {
      if (valueType !== "number") throw new Error("expr 公式只能挂在 number 末端");
      if (formula.expr.trim() === "") throw new Error("表达式不能为空");
      const binds = isPlainObject(formula.binds) ? formula.binds : {};
      for (const [ident, p] of Object.entries(binds)) {
        if (!IDENT_RE.test(ident)) throw new Error(`binds 键 "${ident}" 不是合法标识符`);
        if (isScanBind(p)) throw new Error(SCAN_READONLY_MSG);
        if (typeof p !== "string" || p.trim() === "") throw new Error(`binds "${ident}" 的路径为空`);
        const target = resolveDeclPath(root, p);
        if (target === null || target.info.kind !== "terminal" || target.info.valueType !== "number") {
          throw new Error(`binds "${ident}" 的路径 "${p}" 必须解析到同根 number 末端`);
        }
      }
      return;
    }
    throw new Error('formula 须为 {expr, binds?}、{op: "get_buffs", base, sources, ...}、{op: "union", terms} 或 null');
  }

  /**
   * 末端现有 formula 的只读保护：含 scan 绑定即拒写（formula = null 同样拒，
   * 防止编辑器把 scan 绑定整段清空丢失）；扫描绑定请在 JSON 中直接编辑。
   */
  function assertFormulaWritable(rawDecl) {
    const existing = isPlainObject(rawDecl) ? rawDecl.formula : undefined;
    if (formulaHasScan(existing)) throw new Error(SCAN_READONLY_MSG);
  }

  // ---- 对外接口 -------------------------------------------------------------

  return {
    /** 根列表（世界 / 角色共享模板；切换分页用）。 */
    listRoots() {
      return ROOTS.map((r) => ({ ...r }));
    },

    /** 已声明类型名列表（结构化数组引用与类型区用）。 */
    listTypeNames() {
      return Object.keys(rawTypes());
    },

    /**
     * 构建根声明树视图：{root, children}（declTerminal/declContainer/declArray）。
     * 每根 = 框架声明（服务端下发，显示注入，system 标记 + 全操作禁，键序 = 呈现序）
     * + 作者子树（原序随后）；作者声明与框架键同名（服务端拒装的非法模板）同样按
     * 框架节点只读呈现，与写护栏口径一致。
     */
    buildRootView(root) {
      const children = rootChildren(root);
      if (children === null) return { root, children: [] };
      const frameworkKeys = frameworkKeysOf(root);
      const out = [];
      for (const [key, raw] of Object.entries(FRAMEWORK[root === "world" ? "world" : "character"])) {
        out.push(buildNode(key, key, raw, false, true));
      }
      for (const [key, raw] of Object.entries(children)) {
        const system = frameworkKeys.has(key);
        out.push(buildNode(key, key, raw, !(root === "character" && CHAR_ROOT_REQUIRED.has(key)), system));
      }
      return { root, children: out };
    },

    /**
     * 构建类型区视图：{children} = 各类型根（kind: "typeRoot"），子节点为声明字段
     * （typeDeclTerminal / typeDeclContainer / typeDeclArray；path 为类型内路径，
     * 内联数组元素字段经 `[*]` 段）。
     */
    buildTypesView() {
      const buildDeclNode = (typeName, key, path, raw) => {
        const info = classifyRawDecl(raw);
        if (info === null) return { key, path, kind: "unknown", display: JSON.stringify(raw) ?? "undefined" };
        if (info.kind === "terminal") {
          const derived = info.formula !== undefined;
          return {
            key, path, kind: "typeDeclTerminal", typeName, valueType: info.valueType,
            derived,
            formula: derived ? formulaViewOf(info.formula) : null,
            required: info.required === true,
          };
        }
        if (info.kind === "array") {
          const node = {
            key, path, kind: "typeDeclArray", typeName,
            elementType: info.elementType ?? null,
            required: info.required === true,
            category: info.category === true,
            maxItems: info.maxItems ?? null,
            overflow: info.overflow ?? null,
          };
          if (info.elementChildren !== undefined) {
            node.children = Object.entries(info.elementChildren).map(([childKey, childRaw]) =>
              buildDeclNode(typeName, childKey, `${path}[*].${childKey}`, childRaw),
            );
          }
          return node;
        }
        if (info.kind === "map") {
          const node = {
            key, path, kind: "typeDeclMap", typeName,
            elementType: info.elementType ?? null,
            keys: mapKeysOf(info),
            required: info.required === true,
          };
          if (info.elementChildren !== undefined) {
            node.children = Object.entries(info.elementChildren).map(([childKey, childRaw]) =>
              buildDeclNode(typeName, childKey, `${path}[*].${childKey}`, childRaw),
            );
          }
          return node;
        }
        return {
          key, path, kind: "typeDeclContainer", typeName,
          children: Object.entries(info.children).map(([childKey, childRaw]) =>
            buildDeclNode(typeName, childKey, `${path}.${childKey}`, childRaw),
          ),
          required: info.required === true,
        };
      };
      return {
        children: Object.entries(rawTypes()).map(([name, raw]) => {
          const info = classifyRawDecl(raw);
          const kids =
            info !== null && info.kind === "container"
              ? Object.entries(info.children).map(([childKey, childRaw]) => buildDeclNode(name, childKey, childKey, childRaw))
              : [];
          return { key: name, path: name, kind: "typeRoot", children: kids };
        }),
      };
    },

    /**
     * 普通容器/内联数组/映射元素结构下结构新增（只动声明，无实例联动；数组/映射目标
     * 路径以 `[*]` 段结尾，如 items[*] / stats[*]）。系统分支路径护栏拒写；character
     * 根与系统声明分支键同名 = 冲突拒绝。
     * spec = {name, kind: "terminal"(缺省)|"struct"|"array"|"arrayInline"|"map"|"mapInline",
     *         valueType?, typeName?, keys?}
     */
    addDecl(root, containerPath, spec) {
      assertNotFrameworkDecl(root, containerPath);
      if (root === "character" && containerPath === "" && CHAR_ROOT_REQUIRED.has(spec.name)) {
        // 必需声明补齐：保留名豁免，只过空名/分隔符基础校验
        if (spec.name.trim() === "") throw new Error("变量名不能为空");
        if (spec.name.includes(".")) throw new Error(`变量名 "${spec.name}" 不得包含 "."`);
      } else {
        validateBaseName(spec.name);
      }
      if (containerPath === "" && frameworkKeysOf(root).has(spec.name)) {
        throw new Error(`变量名 "${spec.name}" 与框架声明同名冲突`);
      }
      const r = resolveDeclPath(root, containerPath);
      if (r === null) throw new Error(`路径 "${containerPath || "<根>"}" 不是普通容器/内联元素结构`);
      if (r.crossedElement) throw new Error("引用类型数组/映射的元素结构不开放新增（请到类型区编辑该类型）");
      let map = null;
      if (r.info.kind === "container") map = r.info.children;
      else if ((r.info.kind === "array" || r.info.kind === "map") && r.info.elementChildren !== undefined) {
        map = r.info.elementChildren;
      }
      if (map === null) throw new Error(`路径 "${containerPath || "<根>"}" 不是普通容器/内联元素结构`);
      if (Object.hasOwn(map, spec.name)) throw new Error(`变量 "${spec.name}" 已存在`);
      map[spec.name] = buildDeclForSpec(spec, `变量 "${spec.name}"`);
    },

    /** 删除声明节点（character 根必需声明保护；框架声明路径拒删；引用类型元素内的节点不可删）。 */
    deleteDecl(root, path) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null) throw new Error(`路径 "${path}" 不可解析`);
      if (r.crossedElement) throw new Error("引用类型数组/映射元素内的节点不可删（请到类型区编辑该类型）");
      if (r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      if (root === "character" && path === r.parent.key && CHAR_ROOT_REQUIRED.has(r.parent.key)) {
        throw new Error(`character 根必需声明 "${r.parent.key}" 不可删`);
      }
      delete r.parent.children[r.parent.key];
    },

    /** 新建类型：命名 + 空结构体（随后用 addTypeField 逐字段定义）。 */
    addType(name) {
      validateBaseName(name);
      if (!isPlainObject(template.types)) template.types = {};
      if (Object.hasOwn(template.types, name)) throw new Error(`类型 "${name}" 已存在`);
      template.types[name] = { children: {} };
    },

    /**
     * 删除类型：前端预检引用（world/character 根与其它类型声明内的 {type} 引用，
     * 含数组元素引用）；引用存在即拒删——服务端保存时严格解析仍是最终闸，错误原样展示。
     */
    deleteType(name) {
      const types = rawTypes();
      if (!Object.hasOwn(types, name)) throw new Error(`类型 "${name}" 未声明`);
      const checkRefs = (raw, where) => {
        const found = [];
        collectTypeRefs(raw, found);
        if (found.includes(name)) throw new Error(`类型 "${name}" 正被 ${where} 引用，不可删`);
      };
      checkRefs(template.world, "world 模板");
      checkRefs(template.character, "character 模板");
      for (const [otherName, raw] of Object.entries(types)) {
        if (otherName !== name) checkRefs(raw, `类型 "${otherName}"`);
      }
      delete types[name];
    },

    /** 类型字段新增：同 addDecl 的种类规格，只动类型声明。 */
    addTypeField(typeName, containerPath, spec) {
      validateBaseName(spec.name);
      const children = typeDeclContainerAt(typeName, containerPath);
      if (Object.hasOwn(children, spec.name)) throw new Error(`字段 "${spec.name}" 已存在`);
      children[spec.name] = buildDeclForSpec(spec, `字段 "${spec.name}"`);
    },

    /** 类型字段删除：只摘声明（世界包编辑无实例可波及；存量存档由读档严格解析兜底）。 */
    removeTypeField(typeName, path) {
      const segs = splitVarPath(path);
      if (segs.length === 0) throw new Error("字段路径为空");
      const dot = path.lastIndexOf(".");
      const children = typeDeclContainerAt(typeName, dot < 0 ? "" : path.slice(0, dot));
      const key = dot < 0 ? path : path.slice(dot + 1);
      if (!Object.hasOwn(children, key)) throw new Error(`类型 "${typeName}" 路径 "${path}" 不可解析`);
      delete children[key];
    },

    /**
     * 映射封闭键表编辑（null / 空数组 = 摘 keys 转开放动态键；非空 = 校验动态键名合法
     * 且不重复后按声明序写入）。系统分支路径拒写；引用类型元素内的映射请到类型区编辑。
     */
    updateMapKeys(root, path, keys) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null || r.info.kind !== "map") throw new Error(`路径 "${path}" 不是已声明的键值映射`);
      if (r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      if (r.crossedElement) throw new Error("引用类型元素内的映射请在类型区编辑封闭键表");
      writeMapKeys(r.parent.children[r.parent.key], keys, path);
    },

    /** 类型内映射封闭键表编辑（口径同 updateMapKeys）。 */
    updateTypeMapKeys(typeName, path, keys) {
      const r = typeDeclNodeAt(typeName, path);
      if (r.info.kind !== "map") throw new Error(`类型 "${typeName}" 路径 "${path}" 不是键值映射`);
      writeMapKeys(r.children[r.key], keys, `类型 "${typeName}" 路径 "${path}"`);
    },

    /**
     * 变量声明改名（键序原地保留；返回改后的根内路径）。校验与新增键名同口径：非空、
     * 不含 "." / "[" / "]"、非保留名、不与同父现有键冲突；系统节点、character 根必需
     * 声明 attachtags/tags 与改名目标命中这些保留名均拒绝；引用类型元素内的声明请到
     * 类型区改名。
     */
    renameDecl(root, path, newKey) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null || r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      if (r.crossedElement) throw new Error("引用类型元素内的声明请在类型区改名");
      const segs = splitVarPath(path);
      const rootLevel = segs.length === 1;
      if (root === "character" && rootLevel && CHAR_ROOT_REQUIRED.has(r.parent.key)) {
        throw new Error(`character 根必需声明 "${r.parent.key}" 不可改名`);
      }
      if (root === "character" && rootLevel && CHAR_ROOT_REQUIRED.has(newKey)) {
        throw new Error(`变量名 "${newKey}" 与 character 根必需声明冲突`);
      }
      validateBaseName(newKey);
      if (r.parent.key === newKey) return path;
      if (rootLevel && frameworkKeysOf(root).has(newKey)) {
        throw new Error(`变量名 "${newKey}" 与框架声明同名冲突`);
      }
      if (Object.hasOwn(r.parent.children, newKey)) throw new Error(`变量 "${newKey}" 已存在`);
      renameKeyInPlace(r.parent.children, r.parent.key, newKey);
      return replaceLastDeclSegment(path, newKey);
    },

    /**
     * 类型改名（键序原地保留；返回新类型名）。同步改写 world / character / types 内
     * 全部 {array: {type}} 与 {map: {type}} 引用，保证声明树不留悬空引用。
     */
    renameType(oldName, newName) {
      const types = rawTypes();
      if (!Object.hasOwn(types, oldName)) throw new Error(`类型 "${oldName}" 未声明`);
      validateBaseName(newName);
      if (newName === oldName) return newName;
      if (Object.hasOwn(types, newName)) throw new Error(`类型 "${newName}" 已存在`);
      renameKeyInPlace(types, oldName, newName);
      const rewrite = (raw) => {
        if (typeof raw === "string" || !isPlainObject(raw)) return;
        if (isPlainObject(raw.array)) {
          if (raw.array.type === oldName) raw.array.type = newName;
          if (isPlainObject(raw.array.children)) for (const child of Object.values(raw.array.children)) rewrite(child);
          return;
        }
        if (isPlainObject(raw.map)) {
          if (raw.map.type === oldName) raw.map.type = newName;
          if (isPlainObject(raw.map.children)) for (const child of Object.values(raw.map.children)) rewrite(child);
          return;
        }
        if (isPlainObject(raw.children)) for (const child of Object.values(raw.children)) rewrite(child);
      };
      rewrite(template.world);
      rewrite(template.character);
      for (const raw of Object.values(types)) rewrite(raw);
      return newName;
    },

    /** 类型字段改名（键序原地保留；返回改后的类型内路径）。 */
    renameTypeField(typeName, path, newKey) {
      const r = typeDeclNodeAt(typeName, path);
      validateBaseName(newKey);
      if (r.key === newKey) return path;
      if (Object.hasOwn(r.children, newKey)) throw new Error(`字段 "${newKey}" 已存在`);
      renameKeyInPlace(r.children, r.key, newKey);
      return replaceLastDeclSegment(path, newKey);
    },

    /**
     * 声明改型/改值类型/改目标类型/改封闭键表（spec 与 AddSpec 同形，不必带 name；
     * 原声明 required 标记保留）。原地替换保持父容器键序；系统节点与 character 根必需
     * 声明保护；引用类型元素内的声明请到类型区改型。
     */
    changeDeclType(root, path, spec) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null || r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      if (r.crossedElement) throw new Error("引用类型元素内的声明请在类型区改型");
      const segs = splitVarPath(path);
      if (root === "character" && segs.length === 1 && CHAR_ROOT_REQUIRED.has(r.parent.key)) {
        throw new Error(`character 根必需声明 "${r.parent.key}" 不可修改类型`);
      }
      r.parent.children[r.parent.key] = withRequiredFlag(buildDeclForSpec(spec, `路径 "${path}"`), r.raw);
    },

    /** 类型字段改型（口径同 changeDeclType，作用域 = 类型声明）。 */
    changeTypeFieldType(typeName, path, spec) {
      const r = typeDeclNodeAt(typeName, path);
      r.children[r.key] = withRequiredFlag(buildDeclForSpec(spec, `类型 "${typeName}" 路径 "${path}"`), r.raw);
    },

    /**
     * 改型前破坏性预检：返回 {hasChildren, hasFormula, childCount}——将清空的直接子节点
     * 数与子树内存量 formula（内联元素字段计入；引用类型的元素字段在类型区、不计入）。
     */
    inspectDestructiveChange(root, path) {
      const r = resolveDeclPath(root, path);
      if (r === null || r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      return destructiveReportOf(r.raw, r.info);
    },

    /** 类型字段改型前破坏性预检（口径同 inspectDestructiveChange）。 */
    inspectTypeFieldDestructiveChange(typeName, path) {
      const r = typeDeclNodeAt(typeName, path);
      return destructiveReportOf(r.raw, r.info);
    },

    /**
     * 末端 formula 声明编辑/清空（formula = null 清空；只动声明层，简写声明升级为
     * {valueType, formula} 完整形）。校验：expr 仅 number 末端（binds 键 = 标识符、
     * 值 = 同根 number 末端路径），get_buffs 仅 number 末端（base = 同根 number 末端
     * 路径，sources = 同根 string 末端路径或带 path 的结构化来源对象），union 仅
     * string_list 末端（terms = attach 同根容器/数组路径项 + sys 系统字段项，sys 仅
     * character 根且不重复）；character 根 attachtags 不得挂 formula、tags 必须保持
     * union（模板契约保护）；系统分支路径拒写（显示注入，不落模板）；末端现有 formula
     * 含 scan 绑定 = 只读拒写（请在 JSON 中直接编辑）。
     */
    setDeclFormula(root, path, formula) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null || r.info.kind !== "terminal") throw new Error(`路径 "${path}" 不是已声明的末端`);
      assertFormulaWritable(r.raw);
      if (root === "character" && path === "attachtags" && formula !== null) {
        throw new Error("character 根 attachtags 不得携带 formula（模板契约）");
      }
      if (root === "character" && path === "tags") {
        if (formula === null || formula.op !== "union") {
          throw new Error("character 根 tags 必须保持 union formula（模板契约）");
        }
      }
      const spec = isPlainObject(formula) && formula.op === "get_buffs" ? normalizeGetBuffsSpec(formula) : formula;
      validateFormula(root, r.info.valueType, spec, inlineElementPathOf(path));
      if (r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      const raw = r.parent.children[r.parent.key];
      if (spec === null) {
        if (isPlainObject(raw)) delete raw.formula;
        return;
      }
      if (typeof raw === "string") r.parent.children[r.parent.key] = { valueType: raw, formula: spec };
      else raw.formula = spec;
    },

    /**
     * 类型声明内末端 formula 编辑/清空（formula = null 清空；binds/base 路径以类型根为
     * 基准校验——界面提示「类型内公式路径以类型为根」；get_buffs 的 sources 指向属主根，
     * 类型内只校验结构不做路径否决；服务端 rebase 已有，无需改）。
     * 引用类型数组元素内的末端不开放（到其类型上编辑）；现有 formula 含 scan 绑定 = 只读拒写。
     */
    setTypeDeclFormula(typeName, path, formula) {
      const r = typeDeclTerminalAt(typeName, path);
      assertFormulaWritable(r.raw);
      const spec = isPlainObject(formula) && formula.op === "get_buffs" ? normalizeGetBuffsSpec(formula) : formula;
      validateTypeFormula(typeName, r.info.valueType, spec, inlineElementPathOf(path));
      if (spec === null) {
        if (isPlainObject(r.raw)) delete r.raw.formula;
        return;
      }
      if (typeof r.raw === "string") r.children[r.key] = { valueType: r.raw, formula: spec };
      else r.raw.formula = spec;
    },

    /**
     * 存在性（required）开关：系统节点 / 根节点 / 引用类型元素内的声明拒写。
     * required = true 时字符串简写升为 {valueType, required: true}；false 时摘 required
     * 键（完整形仅剩 valueType 时回字符串简写）。
     */
    setDeclRequired(root, path, required) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null) throw new Error(`路径 "${path}" 不可解析`);
      if (r.crossedElement) throw new Error("引用类型数组/映射元素内的声明请在类型区设置存在性");
      if (r.parent === null) throw new Error(`根节点不携带存在性标记（${root}）`);
      r.parent.children[r.parent.key] = writeRequiredFlag(r.parent.children[r.parent.key], required === true);
    },

    /** 类型声明内字段的存在性开关（口径同 setDeclRequired，作用域 = 类型声明）。 */
    setTypeFieldRequired(typeName, path, required) {
      const r = typeDeclNodeAt(typeName, path);
      r.children[r.key] = writeRequiredFlag(r.children[r.key], required === true);
    },

    /**
     * 结构化数组的分类与容量编辑（仅限 array 节点；系统节点 / 引用类型元素内的数组拒写）。
     * 分类（category = true）只允许根内非嵌套数组：路径不得含 `[*]`，元素结构根须直接
     * 声明 string 末端 category（引用类型查类型区），同根不得另有同名分类数组。
     * 容量：maxItems 与 overflow 必须成对给出或同时清空（皆 null/undefined = 解除容量
     * 限制）；maxItems 须为正整数，overflow ∈ ARRAY_OVERFLOW_POLICIES。
     */
    setArrayOptions(root, path, opts) {
      assertNotFrameworkDecl(root, path);
      const r = resolveDeclPath(root, path);
      if (r === null || r.info.kind !== "array") throw new Error(`路径 "${path}" 不是已声明的结构化数组`);
      if (r.crossedElement) throw new Error("引用类型数组/映射元素内的数组请在类型区设置容量");
      if (r.parent === null) throw new Error(`路径 "${path}" 不可解析`);
      const raw = r.parent.children[r.parent.key];
      if (!isPlainObject(raw) || !isPlainObject(raw.array)) throw new Error(`路径 "${path}" 不是已声明的结构化数组`);
      const capacity = validateArrayOptions(opts);
      if (opts.category === true) {
        if (path.includes("[*]")) throw new Error(`分类数组不得嵌套在数组/映射元素结构内（${path}）`);
        assertCategoryElementRoot(r.info, `路径 "${path}"`);
        assertCategoryNameAvailable(root, path);
        raw.category = true;
      } else if (opts.category === false) {
        delete raw.category;
      }
      writeArrayCapacity(raw, capacity);
    },

    /**
     * 类型声明内结构化数组的容量编辑：types 只允许 maxItems / overflow
     * （分类数组不得声明在类型或嵌套数组元素结构内）。
     */
    setTypeFieldArrayOptions(typeName, path, opts) {
      const r = typeDeclNodeAt(typeName, path);
      if (r.info.kind !== "array") throw new Error(`类型 "${typeName}" 路径 "${path}" 不是已声明的结构化数组`);
      const capacity = validateArrayOptions(opts);
      if (opts.category === true) throw new Error("分类数组不得声明在类型或嵌套数组元素结构内");
      writeArrayCapacity(r.children[r.key], capacity);
    },

    /** 保存载荷：编辑后的模板工作副本本体（PUT vars-template 的请求体）。 */
    getTemplate() {
      return template;
    },
  };
}
