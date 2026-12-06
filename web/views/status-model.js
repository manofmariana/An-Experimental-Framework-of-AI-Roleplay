/**
 * 状态栏纯逻辑（零 DOM 零网络）：session store 的变量树 + 服务端人类状态投影
 * （{playerCid, denied[]}）→ 状态栏视图模型。
 *
 * 视角语义：拟真 = 只显示玩家角色可见的末端，被 denied 的末端在视图里带 denied 标志
 * （由 view 层模糊、点击揭示）；全知 = 一律不模糊。无玩家角色时拟真不可用，强制全知
 * （不回落任意角色，玩家身份只由服务端 isPlayer 定位）。
 *
 * 树投影规则：世界节点 + 逐角色节点（玩家优先、其余 CID 字典序）；容器 = 对象条目、
 * 数组 = 逐下标（绝对路径 `键[下标]`，与 denied 路径同语法）；末端 = {value, tags}
 * 外壳。数组元素若本身是对象则包一层 arrayElement，否则按末端处理（string_list 等）。
 * 非外壳原始值出现在非末端位置时按末端处理（防御，不丢字段）。
 *
 * 模板展开：statusbar.json 的 zones.side / zones.bottom 是有序部件（menu/card/
 * progress/text）；condition 绝对路径真值过滤 → repeat 数组逐元素 → bind 相对元素
 * 解析（无 repeat 时 bind 为绝对路径）。输出 PartView 供部件 DOM 工厂消费；缺路径
 * （实例未物化）显式标记 missing，不抛错。模板只是数据，本模块不做任何求值/脚本。
 *
 * 本模块不读 store、不写 store，纯函数；视图渲染在 status-parts / status-panel。
 */

import { classifyRawDecl, isPlainObject, splitVarPath } from "./var-decl-model.js";

/** 状态栏视角：拟真（玩家可见性求值）/ 全知。 */
export const STATUS_MODE = { REALISTIC: "realistic", OMNISCIENT: "omniscient" };

/** 缺路径占位文案（实例未物化：有声明无实例，或模板指向未出现的键）。 */
const MISSING_DISPLAY = "（无此变量）";

/** 模板部件类别封闭集（与 statusbar.json 契约一致）。 */
const TEMPLATE_PART_KINDS = new Set(["menu", "card", "progress", "text"]);

/** 末端外壳判定：plain object + hasOwn('value') + Array.isArray(tags)（与后端/树模型同判据）。 */
export function isTerminalShell(value) {
  return isPlainObject(value) && Object.hasOwn(value, "value") && Array.isArray(value.tags);
}

const pad2 = (n) => String(n).padStart(2, "0");

/** 绝对分钟 → 结构化世界时间（30 日/月、12 月/年、365 日/年历法；只读展示）。 */
export function formatWorldTime(totalMinutes) {
  let value = Math.max(0, Math.floor(Number.isFinite(totalMinutes) ? totalMinutes : 0));
  const min = value % 60;
  value = Math.floor(value / 60);
  const h = value % 24;
  value = Math.floor(value / 24);
  const y = Math.floor(value / 365);
  const dayOfYear = value % 365;
  const m = Math.min(12, Math.floor(dayOfYear / 30) + 1);
  const d = dayOfYear - (m - 1) * 30 + 1;
  return { y, m, d, h, min };
}

/** 角色 timer 显示：null 且单人组（group=0）→ 已离开待结算；其余 null → 无计时器；数值 → 世界时间。 */
export function formatTimer(timer, group) {
  if (timer === null || timer === undefined) return group === 0 ? "已离开待结算" : "无计时器";
  if (typeof timer !== "number") return formatStatusValue(timer);
  const t = formatWorldTime(timer);
  return `${t.y}年${t.m}月${t.d}日 ${pad2(t.h)}:${pad2(t.min)}`;
}

/** JSON 兜底：循环引用等不可序列化值退化为 String。 */
function safeJson(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** 末端值显示：null/undefined → —；boolean → 是/否；string[] → 、连接；{name,level}[] → 名称 LvN；对象 → JSON。 */
export function formatStatusValue(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    if (value.every((item) => typeof item === "string")) return value.join("、");
    if (
      value.every(
        (item) => isPlainObject(item) && typeof item.name === "string" && typeof item.level === "number",
      )
    ) {
      return value.map((item) => `${item.name} Lv${item.level}`).join("、");
    }
    return safeJson(value);
  }
  return safeJson(value);
}

/** 同角色 group 末端值（timer 显示依据）：外壳取 value，裸值原样，缺键 undefined。 */
function terminalValueOf(tree, key) {
  if (!isPlainObject(tree)) return undefined;
  const node = tree[key];
  if (isTerminalShell(node)) return node.value;
  return isPlainObject(node) || Array.isArray(node) ? undefined : node;
}

/** CID 字典序（与后端排序同口径，不依赖 locale）。 */
function compareCids(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 服务端状态投影 + 请求视角 → 生效视角与 denied 集合（拟真不可用强制全知）。 */
function resolveAccess(status, mode) {
  const projection = isPlainObject(status) ? status : null;
  const playerCid = typeof projection?.playerCid === "string" ? projection.playerCid : null;
  const realisticAvailable = playerCid !== null;
  const requestedMode = mode === STATUS_MODE.OMNISCIENT ? STATUS_MODE.OMNISCIENT : STATUS_MODE.REALISTIC;
  const effectiveMode = realisticAvailable ? requestedMode : STATUS_MODE.OMNISCIENT;
  const denied =
    effectiveMode === STATUS_MODE.REALISTIC && Array.isArray(projection?.denied)
      ? new Set(projection.denied.filter((path) => typeof path === "string"))
      : new Set();
  return { playerCid, realisticAvailable, effectiveMode, denied };
}

/**
 * 树节点构造器：buildStatusView 的根树与模板 menu 的任意子树共用同一套节点形状。
 * denied 集合决定末端卡片是否模糊；timer 显示按所属角色 group 格式化。
 */
function createNodeBuilder({ world, characters, denied }) {
  /** 末端节点：display 由调用点决定（timer 走 formatTimer）。 */
  function terminalNode(key, path, label, value, display) {
    return {
      key,
      path,
      label,
      kind: "terminal",
      value,
      display: display !== undefined ? display : formatStatusValue(value),
      denied: denied.has(path),
    };
  }

  /** 对象逐条目 → 节点数组；path 为该对象的绝对路径前缀。 */
  function objectChildren(object, path, ctx) {
    return Object.entries(object).map(([key, value]) =>
      valueNode(key, `${path}.${key}`, key, value, ctx),
    );
  }

  /** 数组逐下标 → 节点数组（元素路径 = `前缀[下标]`）。 */
  function arrayChildren(array, path, ctx) {
    return array.map((item, index) => arrayElement(`${path}[${index}]`, index, item, ctx));
  }

  /** 数组元素：对象/嵌套数组包一层 arrayElement，外壳与原始值按末端处理。 */
  function arrayElement(path, index, value, ctx) {
    const key = `[${index}]`;
    if (isTerminalShell(value)) return terminalNode(key, path, key, value.value, ctx.displayOf(key, value.value));
    if (Array.isArray(value)) {
      return { key, path, label: key, kind: "arrayElement", children: arrayChildren(value, path, ctx) };
    }
    if (isPlainObject(value)) {
      return { key, path, label: key, kind: "arrayElement", children: objectChildren(value, path, ctx) };
    }
    return terminalNode(key, path, key, value, ctx.displayOf(key, value));
  }

  /** 任意值 → 节点：外壳末端 / 数组 / 容器 / 防御性末端。 */
  function valueNode(key, path, label, value, ctx) {
    if (isTerminalShell(value)) return terminalNode(key, path, label, value.value, ctx.displayOf(key, value.value));
    if (Array.isArray(value)) {
      return { key, path, label, kind: "array", children: arrayChildren(value, path, ctx) };
    }
    if (isPlainObject(value)) {
      return { key, path, label, kind: "container", children: objectChildren(value, path, ctx) };
    }
    return terminalNode(key, path, label, value, ctx.displayOf(key, value));
  }

  const worldCtx = { displayOf: (key, value) => formatStatusValue(value) };

  /** 角色子树上下文：timer 按同角色 group 格式化（与默认树同口径）。 */
  function characterCtx(cid) {
    const group = terminalValueOf(characters[cid], "group");
    return {
      displayOf: (key, value) =>
        key === "timer" ? formatTimer(value, group) : formatStatusValue(value),
    };
  }

  /** 绝对路径首段 → 显示上下文（世界 / 角色；其余按世界处理）。 */
  function contextForTokens(tokens) {
    if (Array.isArray(tokens) && tokens[0] === "characters" && typeof tokens[1] === "string") {
      return characterCtx(tokens[1]);
    }
    return worldCtx;
  }

  return { terminalNode, objectChildren, arrayChildren, arrayElement, valueNode, worldCtx, characterCtx, contextForTokens };
}

/**
 * store 实时树 → 视图模型。
 * @param {{world: unknown, characters: Record<string, unknown>,
 *          status: {playerCid: string|null, denied: string[]}|null, mode: string}} input
 * @returns {{playerCid: string|null, realisticAvailable: boolean, effectiveMode: string,
 *            roots: Array<object>}}
 */
export function buildStatusView(input) {
  const state = input ?? {};
  const access = resolveAccess(state.status, state.mode);
  const world = isPlainObject(state.world) ? state.world : {};
  const characters = isPlainObject(state.characters) ? state.characters : {};
  const builder = createNodeBuilder({ world, characters, denied: access.denied });

  const roots = [
    { key: "world", path: "world", label: "世界", kind: "container", children: builder.objectChildren(world, "world", builder.worldCtx) },
  ];

  const cids = Object.keys(characters).sort(compareCids);
  const order =
    access.playerCid !== null && cids.includes(access.playerCid)
      ? [access.playerCid, ...cids.filter((cid) => cid !== access.playerCid)]
      : cids;

  for (const cid of order) {
    const tree = characters[cid];
    const path = `characters.${cid}`;
    const ctx = builder.characterCtx(cid);
    const nameNode = isPlainObject(tree) ? tree.name : undefined;
    const nameHidden = access.denied.has(`${path}.name`);
    const name = isTerminalShell(nameNode) && !nameHidden ? formatStatusValue(nameNode.value) : null;
    roots.push({
      key: cid,
      path,
      label: name === null ? cid : `${cid} · ${name}`,
      kind: "container",
      children: isPlainObject(tree) ? builder.objectChildren(tree, path, ctx) : [],
    });
  }

  return {
    playerCid: access.playerCid,
    realisticAvailable: access.realisticAvailable,
    effectiveMode: access.effectiveMode,
    roots,
  };
}

// ---------------------------------------------------------------------------
// 路径解析（模板 bind / condition / repeat 共用）
// ---------------------------------------------------------------------------

/**
 * 路径文本 → 段数组（`键[下标]` 与 `键.下标` 都接受；非法/空路径 = null）。
 * splitVarPath 与服务端同口径（每段最多一个下标），多级下标 `a[0][0]` 在此补齐。
 */
const MULTI_INDEX_SEGMENT = /^([^[\]]+)((?:\[\d+\])*)$/;

function parseStatusPath(path) {
  if (typeof path !== "string" || path === "") return null;
  try {
    return splitVarPath(path);
  } catch {
    const tokens = [];
    for (const raw of path.split(".")) {
      if (raw === "") return null;
      const match = MULTI_INDEX_SEGMENT.exec(raw);
      if (match === null) return null;
      tokens.push(match[1]);
      for (const bracket of match[2].matchAll(/\[(\d+)\]/g)) tokens.push(bracket[1]);
    }
    return tokens;
  }
}

/**
 * 从任意根值下行走：对象查自有键、数组按数字段下表；末端外壳不穿越。
 * 返回规范路径（数组下标一律 `[n]`）与最后一个访问段，供 menu 造节点/denied 匹配。
 */
function walkStatusPath(root, tokens) {
  let current = root;
  let canonical = "";
  let lastToken;
  let lastWasIndex = false;
  for (const token of tokens) {
    if (isTerminalShell(current)) return { found: false };
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(token)) return { found: false };
      const index = Number(token);
      if (index >= current.length) return { found: false };
      current = current[index];
      canonical += `[${index}]`;
      lastToken = index;
      lastWasIndex = true;
    } else if (isPlainObject(current)) {
      if (!Object.hasOwn(current, token)) return { found: false };
      current = current[token];
      canonical += canonical === "" ? token : `.${token}`;
      lastToken = token;
      lastWasIndex = false;
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current, path: canonical, lastToken, lastWasIndex };
}

/** 绝对路径下行（world / characters 两棵根）；非法或缺失 = found:false。 */
function resolveTrail(state, path) {
  const tokens = parseStatusPath(path);
  if (tokens === null) return { found: false, tokens: null };
  const head = tokens[0];
  if (head !== "world" && head !== "characters") return { found: false, tokens };
  const root = head === "world" ? state.world : state.characters;
  if (tokens.length === 1) {
    return { found: true, value: root, path: head, tokens, lastToken: head, lastWasIndex: false };
  }
  const walked = walkStatusPath(root, tokens.slice(1));
  if (!walked.found) return { found: false, tokens };
  return { ...walked, path: `${head}.${walked.path}`, tokens };
}

/** 相对路径在 repeat 元素内下行（bind 相对元素结构）。 */
function resolveRelative(elementValue, bind) {
  const tokens = parseStatusPath(bind);
  if (tokens === null || tokens.length === 0) return { found: false, tokens: null };
  return { ...walkStatusPath(elementValue, tokens), tokens };
}

/** 元素路径 + 相对路径拼接（相对路径以 `[` 开头时不再加分隔点）。 */
function joinStatusPath(base, relative) {
  return relative.startsWith("[") ? `${base}${relative}` : `${base}.${relative}`;
}

/** 规范路径的最后一段（数组下标显示为 `[n]`）；缺省 label 用。 */
function lastSegmentOfPath(path) {
  if (typeof path !== "string" || path === "") return "";
  if (path.endsWith("]")) {
    const start = path.lastIndexOf("[");
    if (start !== -1) return path.slice(start);
  }
  const dot = path.lastIndexOf(".");
  return dot === -1 ? path : path.slice(dot + 1);
}

/** condition：绝对路径存在且解包后的值真 → 通过；缺失按假处理。 */
function conditionPasses(state, path) {
  const walked = resolveTrail(state, path);
  if (!walked.found) return false;
  const value = isTerminalShell(walked.value) ? walked.value.value : walked.value;
  return Boolean(value);
}

/**
 * 绝对/相对路径 → 原始节点（含外层 `{value, tags}` 外壳）；路径不存在返回 undefined。
 * 数组段支持 `0`（点号形式）与 `[0]` 两种写法。
 */
export function resolveStatusNode(input, path) {
  const state = input ?? {};
  const world = isPlainObject(state.world) ? state.world : {};
  const characters = isPlainObject(state.characters) ? state.characters : {};
  const walked = resolveTrail({ world, characters }, path);
  return walked.found ? walked.value : undefined;
}

// ---------------------------------------------------------------------------
// statusbar.json 模板展开
// ---------------------------------------------------------------------------

/** 无 repeat 的绝对 bind → 目标描述（值、规范路径、menu 造节点所需的末段信息）。 */
function absoluteTarget(state, builder, bind) {
  const tokens = parseStatusPath(bind);
  if (tokens === null) return { found: false, path: null };
  const walked = resolveTrail(state, bind);
  if (!walked.found) return { found: false, path: typeof bind === "string" && bind !== "" ? bind : null };
  return {
    found: true,
    value: walked.value,
    path: walked.path,
    lastToken: walked.lastToken,
    lastWasIndex: walked.lastWasIndex,
    context: builder.contextForTokens(tokens),
  };
}

/** repeat 元素内的相对 bind → 目标描述（绝对路径 = 元素规范路径 + 相对规范路径）。 */
function repeatTarget(repeat, bind) {
  const tokens = parseStatusPath(bind);
  if (tokens === null) return { found: false, path: typeof bind === "string" && bind !== "" ? bind : null };
  const walked = resolveRelative(repeat.element, bind);
  if (!walked.found) return { found: false, path: joinStatusPath(repeat.elementPath, bind) };
  return {
    found: true,
    value: walked.value,
    path: joinStatusPath(repeat.elementPath, walked.path),
    lastToken: walked.lastToken,
    lastWasIndex: walked.lastWasIndex,
    context: repeat.context,
  };
}

/** 单个模板部件 → PartView（condition 已在 zone 层过滤；repeat 由调用方逐元素进入）。 */
function buildPartView(part, { state, access, builder, repeat }) {
  const kind = part.part;

  // text 字面量：唯一无路径的部件形态，原样显示（无 denied 语义）
  if (kind === "text" && typeof part.text === "string") {
    const label = typeof part.label === "string" ? part.label : "";
    return {
      kind: "part",
      part: kind,
      label,
      path: null,
      denied: false,
      text: part.text,
      display: part.text,
    };
  }

  const bind = typeof part.bind === "string" ? part.bind : "";
  const target =
    repeat === null ? absoluteTarget(state, builder, bind) : repeatTarget(repeat, bind);
  const label = typeof part.label === "string" ? part.label : lastSegmentOfPath(target.path);
  const denied =
    access.effectiveMode === STATUS_MODE.REALISTIC &&
    typeof target.path === "string" &&
    access.denied.has(target.path);
  const base = { kind: "part", part: kind, label, path: target.path, denied };

  if (!target.found) {
    const missing = { ...base, missing: true, display: MISSING_DISPLAY };
    if (kind === "text") missing.text = MISSING_DISPLAY;
    return missing;
  }

  const raw = isTerminalShell(target.value) ? target.value.value : target.value;

  if (kind === "menu") {
    const node = target.lastWasIndex
      ? builder.arrayElement(target.path, target.lastToken, target.value, target.context)
      : builder.valueNode(
          String(target.lastToken),
          target.path,
          String(target.lastToken),
          target.value,
          target.context,
        );
    node.label = label; // label 覆盖 menu 根节点（子树末端 label 保持键名）
    return { ...base, node };
  }

  if (kind === "progress") {
    const numeric = Number(raw);
    return {
      ...base,
      value: Number.isFinite(numeric) ? numeric : 0,
      min: Number.isFinite(part.min) ? part.min : 0,
      max: Number.isFinite(part.max) ? part.max : 100,
    };
  }

  if (kind === "text") {
    const text = formatStatusValue(raw);
    return { ...base, text, display: text };
  }

  return { ...base, display: formatStatusValue(raw) };
}

/** 单个 zone 的原始部件列表 → PartView 列表（condition 过滤 + repeat 展开）。 */
function buildZoneViews(rawParts, context) {
  if (!Array.isArray(rawParts)) return [];
  const views = [];
  for (const part of rawParts) {
    if (!isPlainObject(part) || !TEMPLATE_PART_KINDS.has(part.part)) continue; // 形状异常防御：跳过
    if (typeof part.condition === "string" && !conditionPasses(context.state, part.condition)) continue;

    if (typeof part.repeat === "string") {
      const repeated = resolveTrail(context.state, part.repeat);
      if (!repeated.found || !Array.isArray(repeated.value)) continue; // repeat 必须是已物化数组
      const repeatContext = context.builder.contextForTokens(parseStatusPath(part.repeat));
      repeated.value.forEach((element, index) => {
        const elementPath = `${repeated.path}[${index}]`;
        views.push(buildPartView(part, { ...context, repeat: { element, elementPath, context: repeatContext } }));
      });
      continue;
    }

    views.push(buildPartView(part, { ...context, repeat: null }));
  }
  return views;
}

/**
 * statusbar.json 模板 → 两个 zone 的部件视图。
 * 空模板 / 无 zones / 区不是数组 → 对应 zone 为空数组（前端回退兜底树）。
 * @param {{template: object|null, world: unknown, characters: Record<string, unknown>,
 *          status: {playerCid: string|null, denied: string[]}|null, mode: string}} input
 * @returns {{side: Array<object>, bottom: Array<object>}}
 */
export function buildTemplateZones(input) {
  const state = input ?? {};
  const world = isPlainObject(state.world) ? state.world : {};
  const characters = isPlainObject(state.characters) ? state.characters : {};
  const access = resolveAccess(state.status, state.mode);
  const roots = { world, characters };
  const template = isPlainObject(state.template) ? state.template : null;
  const zones = isPlainObject(template?.zones) ? template.zones : null;
  const context = { state: roots, access, builder: createNodeBuilder({ world, characters, denied: access.denied }) };
  return {
    side: buildZoneViews(zones?.side, context),
    bottom: buildZoneViews(zones?.bottom, context),
  };
}

// ---------------------------------------------------------------------------
// 基线状态栏：系统变量固定分区 + 作者自定义变量可增殖块
// ---------------------------------------------------------------------------

/** 世界根系统键：time 由世界时钟头卡固定呈现，不再进作者变量区。 */
export const SYSTEM_WORLD_KEYS = new Set(["time"]);

/** 角色根系统键：固定字段由角色卡分区消费，其余键都视为作者自定义变量。 */
export const SYSTEM_CHAR_KEYS = new Set([
  "cid",
  "name",
  "gender",
  "age",
  "personality",
  "reaction",
  "level",
  "bonus",
  "omniscience",
  "location",
  "initiative",
  "relations",
  "long_term_memory",
  "tools",
  "acted",
  "action_used",
  "group",
  "channel",
  "channel_role",
  "channel_methods",
  "timer",
  "isPlayer",
  "appearance",
]);

/** 标签类底层衍生键：收进详卡默认折叠的「系统与标签」区，不占主属性区。 */
export const SYSTEM_META_AUTHOR_KEYS = new Set(["tags", "attachtags"]);

/** 角色作者变量区的排除键 = 固定系统字段 + 标签类衍生键。 */
const CHARACTER_AUTHOR_SKIP_KEYS = new Set([...SYSTEM_CHAR_KEYS, ...SYSTEM_META_AUTHOR_KEYS]);

/** 卡片标题候选键（按优先级取第一个可见者）。 */
const CARD_TITLE_KEYS = ["name", "title", "id"];

/** 卡片微徽章候选键。 */
const CARD_BADGE_KEYS = ["category", "type"];

/** 卡片简介候选键。 */
const CARD_DESCRIPTION_KEYS = ["describe", "description", "effects"];

/**
 * 底层系统区固定条目（键、标签、相对段；meta = 标签类衍生键，声明过即占位）。
 * 顺序即详卡「系统与标签」区的呈现顺序。
 */
const SYSTEM_DETAIL_KEYS = [
  { key: "cid", label: "CID", segments: ["cid"] },
  { key: "tags", label: "标签", segments: ["tags"], meta: true },
  { key: "attachtags", label: "附加标签", segments: ["attachtags"], meta: true },
  { key: "timer", label: "计时器", segments: ["timer"], format: "timer" },
  { key: "group", label: "组", segments: ["group"] },
  { key: "acted", label: "行动", segments: ["acted"], format: "acted" },
  { key: "action_used", label: "动作", segments: ["action_used"], format: "actionUsed" },
  { key: "reaction", label: "反应", segments: ["reaction"] },
  { key: "omniscience", label: "全知", segments: ["omniscience"] },
  { key: "initiative", label: "先攻", segments: ["initiative", "value"] },
];

/** 底层系统区条目专用显示格式。 */
const SYSTEM_DETAIL_FORMATTERS = {
  timer: (value, group) => formatTimer(value, group),
  acted: (value) => (value === true ? "已行动" : value === false ? "未行动" : "—"),
  actionUsed: (value) => (value === true ? "已用" : value === false ? "可用" : "—"),
};

/** 外壳解包：末端外壳取 value，其余原样。 */
function unwrapValue(value) {
  return isTerminalShell(value) ? value.value : value;
}

/** 按相对段下行原始树；非对象/缺键 = 未命中。 */
function rawAt(tree, segments) {
  let current = tree;
  for (const segment of segments) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) return { found: false, node: undefined };
    current = current[segment];
  }
  return { found: true, node: current };
}

/** 标量末端判定：外壳或非对象/非数组的裸值。 */
function isScalarLeaf(value) {
  if (isTerminalShell(value)) return true;
  return !isPlainObject(value) && !Array.isArray(value);
}

/** 空字段视图（键缺失或不是标量时用）。 */
function emptyFieldView(path) {
  return { path, value: null, display: "—", denied: false, present: false };
}

/**
 * 相对段 → 字段视图：path 为绝对路径，present = 键存在且是标量末端。
 * denied 只按该末端自己的路径判定。
 */
function fieldView(tree, segments, basePath, denied, format = formatStatusValue) {
  const path = `${basePath}.${segments.join(".")}`;
  const walked = rawAt(tree, segments);
  if (!walked.found || !isScalarLeaf(walked.node)) return emptyFieldView(path);
  const value = unwrapValue(walked.node);
  return {
    path,
    value,
    display: format(value),
    denied: denied.has(path),
    present: true,
  };
}

/** 文本化：缺失/空占位返回空串，便于调用点做候选回退。 */
function textOf(value) {
  if (value === undefined) return "";
  const text = formatStatusValue(unwrapValue(value));
  return text === "—" ? "" : text;
}

/** string_list 末端值 → 字符串数组（异常形状按空）。 */
function stringListOf(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** 时段匹配：`[from, to)`，from > to 时跨午夜；无命中返回 null。 */
function matchPeriod(periods, hour) {
  for (const raw of periods) {
    if (!isPlainObject(raw) || isTerminalShell(raw)) continue;
    const key = terminalValueOf(raw, "key");
    const from = terminalValueOf(raw, "from");
    const to = terminalValueOf(raw, "to");
    if (typeof key !== "string" || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    const inside = from <= to ? hour >= from && hour < to : hour >= from || hour < to;
    if (inside) return key;
  }
  return null;
}

/** 世界时钟：时间锚五末端 → 等宽文本；时段按当前小时查 periods。 */
function buildWorldClock(world, denied) {
  const deniedPaths = [...denied].filter(
    (path) => path === "world.time" || path.startsWith("world.time."),
  );
  const clockDenied = deniedPaths.length > 0;
  const fallbackPath = deniedPaths[0] ?? "world.time.h";
  const time = isPlainObject(world) ? world.time : undefined;
  if (!isPlainObject(time) || isTerminalShell(time)) {
    return { text: "—", period: null, periods: [], path: fallbackPath, denied: clockDenied };
  }
  const y = terminalValueOf(time, "y");
  const m = terminalValueOf(time, "m");
  const d = terminalValueOf(time, "d");
  const h = terminalValueOf(time, "h");
  const min = terminalValueOf(time, "min");
  const known = [y, m, d, h, min].every((part) => Number.isFinite(part));
  const text = known ? `${y}年${m}月${d}日 ${pad2(h)}:${pad2(min)}` : "—";
  const periods = Array.isArray(time.periods) ? time.periods : [];
  const periodRows = [];
  for (const raw of periods) {
    if (!isPlainObject(raw) || isTerminalShell(raw)) continue;
    const key = terminalValueOf(raw, "key");
    const from = terminalValueOf(raw, "from");
    const to = terminalValueOf(raw, "to");
    if (typeof key !== "string" || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    periodRows.push({ key, from, to });
  }
  const period = known ? matchPeriod(periods, h) : null;
  return { text, period, periods: periodRows, path: fallbackPath, denied: clockDenied };
}

/** KPI 指标项：作者末端（外壳解包后格式化）。 */
function kpiItem(key, path, value, denied) {
  return {
    key,
    label: key,
    display: formatStatusValue(unwrapValue(value)),
    subtext: null,
    initialized: true,
    path,
    denied: denied.has(path),
  };
}

/** 一级对象容器是否整层都是标量末端或复合数值（无嵌套容器/数组）。 */
function flatAuthorItems(value, path, denied, skipPaths) {
  if (!isPlainObject(value) || isTerminalShell(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0) return null;
  const items = [];
  for (const [childKey, child] of entries) {
    const childPath = `${path}.${childKey}`;
    if (skipPaths.has(childPath)) continue;
    if (isScalarLeaf(child)) {
      items.push(kpiItem(childKey, childPath, child, denied));
      continue;
    }
    if (instanceIsComposite(child)) {
      items.push(buildCompositeKpiItem(childKey, childPath, child, denied));
      continue;
    }
    return null;
  }
  return items.length > 0 ? items : null;
}

/** 徽章候选：字符串/字符串数组/数字/布尔 → 文本列表；denied 源不出现。 */
function badgeValues(element, key, path, denied) {
  if (!Object.hasOwn(element, key)) return [];
  if (denied.has(`${path}.${key}`)) return [];
  const value = unwrapValue(element[key]);
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string" && item !== "");
  if (typeof value === "string" && value !== "") return [value];
  if (typeof value === "number" || typeof value === "boolean") return [formatStatusValue(value)];
  return [];
}

/** 是否适合直接文本化（标量末端、标量数组；容器留给 fields 递归，避免丢变量）。 */
function isTextCandidate(value) {
  if (isTerminalShell(value)) return true;
  if (Array.isArray(value)) {
    return value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    );
  }
  return !isPlainObject(value);
}

/** 递归收集对象/数组中所有标量末端（label 用相对路径，path 用绝对路径）。 */
function flattenLeaves(node, relativePath, absolutePath, denied, out) {
  if (isTerminalShell(node)) {
    out.push({
      label: relativePath,
      display: formatStatusValue(node.value),
      path: absolutePath,
      denied: denied.has(absolutePath),
      value: node.value,
    });
    return;
  }
  if (Array.isArray(node)) {
    if (node.length === 0) {
      out.push({ label: relativePath, display: "—", path: absolutePath, denied: denied.has(absolutePath), value: [] });
      return;
    }
    node.forEach((item, index) => {
      flattenLeaves(item, `${relativePath}[${index}]`, `${absolutePath}[${index}]`, denied, out);
    });
    return;
  }
  if (isPlainObject(node)) {
    const entries = Object.entries(node);
    if (entries.length === 0) {
      out.push({ label: relativePath, display: "—", path: absolutePath, denied: denied.has(absolutePath), value: {} });
      return;
    }
    for (const [key, child] of entries) {
      const nextRelative = relativePath === "" ? key : `${relativePath}.${key}`;
      flattenLeaves(child, nextRelative, `${absolutePath}.${key}`, denied, out);
    }
    return;
  }
  out.push({
    label: relativePath,
    display: formatStatusValue(node),
    path: absolutePath,
    denied: denied.has(absolutePath),
    value: node,
  });
}

/** 结构化数组元素 → 对象卡片：标题、徽章、简介与其余末端字段。 */
function buildItemCard(element, path, index, denied) {
  if (!isPlainObject(element) || isTerminalShell(element)) {
    const text = formatStatusValue(unwrapValue(element));
    return {
      title: text === "" || text === "—" ? `#${index + 1}` : text,
      badges: [],
      fields: [],
      path,
      denied: denied.has(path),
    };
  }

  const consumed = new Set();
  let title = "";
  for (const key of CARD_TITLE_KEYS) {
    if (!Object.hasOwn(element, key) || !isTextCandidate(element[key])) continue;
    consumed.add(key);
    if (title !== "" || denied.has(`${path}.${key}`)) continue;
    title = textOf(element[key]);
  }
  if (title === "") title = `#${index + 1}`;

  const badges = [];
  for (const key of CARD_BADGE_KEYS) {
    if (!Object.hasOwn(element, key) || !isTextCandidate(element[key])) continue;
    consumed.add(key);
    for (const badge of badgeValues(element, key, path, denied)) {
      if (!badges.includes(badge)) badges.push(badge);
    }
  }

  let description;
  let descriptionPath;
  let descriptionDenied = false;
  for (const key of CARD_DESCRIPTION_KEYS) {
    if (!Object.hasOwn(element, key) || !isTextCandidate(element[key])) continue;
    consumed.add(key);
    if (description !== undefined || descriptionDenied) continue;
    const fieldPath = `${path}.${key}`;
    if (denied.has(fieldPath)) {
      descriptionDenied = true;
      descriptionPath = fieldPath;
      continue;
    }
    const text = textOf(element[key]);
    if (text !== "") {
      description = text;
      descriptionPath = fieldPath;
    }
  }

  const fields = [];
  for (const [key, child] of Object.entries(element)) {
    if (consumed.has(key)) continue;
    flattenLeaves(child, key, `${path}.${key}`, denied, fields);
  }

  const card = {
    title,
    badges,
    fields,
    path,
    denied: denied.has(path),
  };
  if (description !== undefined) card.description = description;
  if (descriptionPath !== undefined) {
    card.descriptionPath = descriptionPath;
    card.descriptionDenied = descriptionDenied;
  }
  return card;
}

/** 数组块：结构化对象数组 → 对象卡片列表；其余（空/普通值数组）→ 分组树。 */
function arrayAuthorBlock(key, path, value, denied, builder, ctx) {
  const structural = value.length > 0 && value.some((item) => isPlainObject(item) && !isTerminalShell(item));
  if (!structural) {
    return { kind: "group", id: path, title: key, node: builder.valueNode(key, path, key, value, ctx) };
  }
  const items = value.map((element, index) => buildItemCard(element, `${path}[${index}]`, index, denied));
  return { kind: "cards", id: path, title: key, count: value.length, items };
}

/**
 * 作者自定义变量 → 可增殖块（顺序 = 作者键序，任何形态都不丢）：
 * - 根下散落标量聚合为一个「基础属性」KPI 网格；
 * - 整层标量的对象容器 = 以容器名为标题的 KPI 网格；
 * - 含对象元素的结构化数组 = 带计数的对象卡片列表；
 * - 其余嵌套容器/普通值数组 = 可折叠分组树。
 */
function buildAuthorBlocks(tree, basePath, systemKeys, denied, builder, ctx, skipPaths = new Set()) {
  const blocks = [];
  if (!isPlainObject(tree) || isTerminalShell(tree)) return blocks;
  let basics = null;
  for (const [key, value] of Object.entries(tree)) {
    if (systemKeys.has(key)) continue;
    const path = `${basePath}.${key}`;
    if (skipPaths.has(path)) continue;
    if (isScalarLeaf(value)) {
      if (basics === null) {
        basics = { kind: "kpi", id: `${basePath}:basics`, title: "基础属性", items: [] };
        blocks.push(basics);
      }
      basics.items.push(kpiItem(key, path, value, denied));
      continue;
    }
    if (Array.isArray(value)) {
      blocks.push(arrayAuthorBlock(key, path, value, denied, builder, ctx));
      continue;
    }
    if (instanceIsComposite(value)) {
      if (basics === null) {
        basics = { kind: "kpi", id: `${basePath}:basics`, title: "基础属性", items: [] };
        blocks.push(basics);
      }
      basics.items.push(buildCompositeKpiItem(key, path, value, denied));
      continue;
    }
    const items = flatAuthorItems(value, path, denied, skipPaths);
    if (items !== null) {
      blocks.push({ kind: "kpi", id: path, title: key, items });
      continue;
    }
    blocks.push({ kind: "group", id: path, title: key, node: builder.valueNode(key, path, key, value, ctx) });
  }
  return blocks;
}

/** 角色关系列表（relations 数组元素 → 行视图）。 */
function buildRelations(tree, basePath, denied) {
  if (!isPlainObject(tree)) return [];
  const node = tree.relations;
  if (!Array.isArray(node)) return [];
  return node.map((element, index) => {
    const path = `${basePath}.relations[${index}]`;
    const raw = isPlainObject(element) && !isTerminalShell(element) ? element : {};
    const cid = textOf(raw.cid);
    const name = textOf(raw.name);
    return {
      cid,
      name: name !== "" ? name : cid !== "" ? cid : `#${index + 1}`,
      impression: textOf(raw.impression),
      path,
      denied:
        denied.has(path) ||
        denied.has(`${path}.cid`) ||
        denied.has(`${path}.name`) ||
        denied.has(`${path}.impression`),
    };
  });
}

/** 长期记忆（long_term_memory string_list → 逐条文本）。 */
function buildMemories(tree, basePath, denied) {
  if (!isPlainObject(tree)) return [];
  const path = `${basePath}.long_term_memory`;
  const values = stringListOf(unwrapValue(tree.long_term_memory));
  return values.map((text) => ({ text, path, denied: denied.has(path) }));
}

/** 联络工具（tools 数组元素 → 名称/方法/可达列表）。 */
function buildTools(tree, basePath, denied) {
  if (!isPlainObject(tree)) return [];
  const node = tree.tools;
  if (!Array.isArray(node)) return [];
  return node.map((element, index) => {
    const path = `${basePath}.tools[${index}]`;
    const raw = isPlainObject(element) && !isTerminalShell(element) ? element : {};
    return {
      name: textOf(raw.name),
      methods: stringListOf(unwrapValue(raw.methods)),
      list: stringListOf(unwrapValue(raw.list)),
      path,
      denied:
        denied.has(path) ||
        denied.has(`${path}.name`) ||
        denied.has(`${path}.methods`) ||
        denied.has(`${path}.list`),
    };
  });
}

// ---------------------------------------------------------------------------
// 模板驱动展开：复合数值 → 资源条 / KPI，结构化数组 → 卡片块，嵌套容器 → 分组
// ---------------------------------------------------------------------------

/** 可消耗资源键名（前缀匹配，大小写不敏感）。 */
const RESOURCE_KEY_RE =
  /^(hp|mp|sp|ap|san|mana|health|life|stamina|energy|shield|血|生命|法力|魔力|蓝|体力|精力|理智|护盾)/i;

/** 资源条色调：HP / MP / SP 三系，其余默认。 */
function resourceTone(key) {
  const name = String(key);
  if (/^(hp|health|life|血|生命)/i.test(name)) return "hp";
  if (/^(mp|mana|法力|魔力|蓝)/i.test(name)) return "mp";
  if (/^(sp|stamina|energy|体力|精力)/i.test(name)) return "sp";
  return "default";
}

/** 资源条排序权重。 */
const RESOURCE_TONE_ORDER = { hp: 0, mp: 1, sp: 2, default: 3 };

/** 资源条排序：hp → mp → sp → 其余（同色调保持声明/模板顺序）。 */
function sortResources(resources) {
  return resources
    .map((resource, index) => ({ resource, index }))
    .sort((a, b) => {
      const toneDiff = RESOURCE_TONE_ORDER[a.resource.tone] - RESOURCE_TONE_ORDER[b.resource.tone];
      return toneDiff !== 0 ? toneDiff : a.index - b.index;
    })
    .map((entry) => entry.resource);
}

/** 模板归一：接受原始 vars-template.json 形状，或 { varsTemplate } 外壳。 */
function normalizeVarsTemplate(raw) {
  if (!isPlainObject(raw)) return null;
  if (isPlainObject(raw.varsTemplate)) return raw.varsTemplate;
  if (isPlainObject(raw.world) || isPlainObject(raw.character) || isPlainObject(raw.types)) return raw;
  return null;
}

/** 模板根（world / character）的声明子键表；缺失/非容器 = null。 */
function templateRootChildren(template, rootName) {
  if (!isPlainObject(template)) return null;
  const info = classifyRawDecl(template[rootName]);
  return info !== null && info.kind === "container" ? info.children : null;
}

/** 声明是否为 current/max 复合数值（可选 origin）。 */
function declIsComposite(decl) {
  const info = classifyRawDecl(decl);
  if (info === null || info.kind !== "container" || !isPlainObject(info.children)) return false;
  const current = classifyRawDecl(info.children.current);
  const max = classifyRawDecl(info.children.max);
  return current !== null && current.kind === "terminal" && max !== null && max.kind === "terminal";
}

/** 声明是否为结构化数组。 */
function declIsArray(decl) {
  const info = classifyRawDecl(decl);
  return info !== null && info.kind === "array";
}

/** 声明是否为键值映射。 */
function declIsMap(decl) {
  const info = classifyRawDecl(decl);
  return info !== null && info.kind === "map";
}

/** 映射声明的元素结构声明（引用类型经 varsTemplate.types 解析别名；内联元素直接用）；不可解析 = undefined。 */
function mapElementDeclOf(decl, types) {
  const info = classifyRawDecl(decl);
  if (info === null || info.kind !== "map") return undefined;
  if (info.elementType !== undefined) {
    return isPlainObject(types) && Object.hasOwn(types, info.elementType) ? types[info.elementType] : undefined;
  }
  return info.elementChildren !== undefined ? { children: info.elementChildren } : undefined;
}

/**
 * 映射节点的展示键序：封闭 keys 按声明序，随后追加实例实际存在的动态键（去重）。
 * 开放动态 Map 的实例为空 = 空表（呈现层给空容器占位）。
 */
function mapDeclaredKeys(info, instance) {
  const keys = [];
  const seen = new Set();
  if (Array.isArray(info.keys)) {
    for (const key of info.keys) {
      keys.push(key);
      seen.add(key);
    }
  }
  if (isPlainObject(instance) && !isTerminalShell(instance)) {
    for (const key of Object.keys(instance)) {
      if (seen.has(key)) continue;
      keys.push(key);
      seen.add(key);
    }
  }
  return keys;
}

/** 声明是否为普通容器。 */
function declIsContainer(decl) {
  const info = classifyRawDecl(decl);
  return info !== null && info.kind === "container";
}

/** 声明容器子键表；非容器 = null。 */
function declChildrenOf(decl) {
  const info = classifyRawDecl(decl);
  return info !== null && info.kind === "container" ? info.children : null;
}

/** 数值末端（外壳解包）；非有限数 = null。 */
function numericLeaf(node) {
  const raw = unwrapValue(node);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

/** 实例是否为 current/max 复合数值。 */
function instanceIsComposite(node) {
  if (!isPlainObject(node) || isTerminalShell(node)) return false;
  if (!Object.hasOwn(node, "current") || !Object.hasOwn(node, "max")) return false;
  return numericLeaf(node.current) !== null || numericLeaf(node.max) !== null;
}

/** 声明子键顺序：模板声明优先列出全部键，再追加实例多出的运行时键（去重）。 */
function orderedDeclaredKeys(instanceNode, declChildren) {
  const keys = [];
  const seen = new Set();
  if (isPlainObject(declChildren)) {
    for (const key of Object.keys(declChildren)) {
      keys.push(key);
      seen.add(key);
    }
  }
  if (isPlainObject(instanceNode) && !isTerminalShell(instanceNode)) {
    for (const key of Object.keys(instanceNode)) {
      if (seen.has(key)) continue;
      keys.push(key);
      seen.add(key);
    }
  }
  return keys;
}

/** 复合数值 → 资源条视图（未初始化按 0 百分比、— / — 占位）。 */
function buildResourceBar(key, path, node, denied) {
  const tree = isPlainObject(node) && !isTerminalShell(node) ? node : {};
  const currentField = fieldView(tree, ["current"], path, denied);
  const maxField = fieldView(tree, ["max"], path, denied);
  const currentValue = numericLeaf(tree.current);
  const maxValue = numericLeaf(tree.max);
  const initialized = currentValue !== null && maxValue !== null;
  const percent =
    initialized && maxValue > 0
      ? Math.round(Math.min(1, Math.max(0, currentValue / maxValue)) * 100)
      : 0;
  const tone = resourceTone(key);
  return {
    key,
    label: key,
    tone,
    current: initialized ? currentValue : null,
    max: initialized ? maxValue : null,
    origin: numericLeaf(tree.origin),
    percent,
    low: tone === "hp" && initialized && percent < 30,
    initialized,
    display: initialized ? `${currentValue} / ${maxValue}` : "— / —",
    path: currentField.path,
    denied: currentField.denied || maxField.denied,
  };
}

/** 复合数值 → 单条 KPI 属性（上限/基础值与当前值不同时给简注）。 */
function buildCompositeKpiItem(key, path, node, denied) {
  const tree = isPlainObject(node) && !isTerminalShell(node) ? node : {};
  const currentField = fieldView(tree, ["current"], path, denied);
  const maxField = fieldView(tree, ["max"], path, denied);
  const originField = fieldView(tree, ["origin"], path, denied);
  const currentValue = numericLeaf(tree.current);
  const maxValue = numericLeaf(tree.max);
  const originValue = numericLeaf(tree.origin);
  const initialized = currentValue !== null && maxValue !== null;
  const notes = [];
  if (initialized && originValue !== null && originValue !== currentValue) {
    notes.push(`基础 ${originField.display}`);
  }
  if (initialized && maxValue !== null && maxValue !== currentValue) {
    notes.push(`上限 ${maxField.display}`);
  }
  return {
    key,
    label: key,
    display: initialized ? currentField.display : "—",
    subtext: notes.length > 0 ? notes.join(" · ") : null,
    initialized,
    path: currentField.path,
    denied: currentField.denied,
  };
}

/** 普通末端 → KPI 项（实例缺失时按未初始化占位）。 */
function buildLeafKpiItem(key, path, node, denied, hasInstance) {
  if (!hasInstance || !isScalarLeaf(node)) {
    return {
      key,
      label: key,
      display: "—",
      subtext: null,
      initialized: false,
      path,
      denied: denied.has(path),
    };
  }
  return kpiItem(key, path, node, denied);
}

/** 结构化数组 → 卡片块（模板声明但实例缺失/为空也给 count:0 空块）。 */
function buildDeclaredCardsBlock(key, path, value, denied) {
  const items = [];
  if (Array.isArray(value)) {
    value.forEach((element, index) => {
      items.push(buildItemCard(element, `${path}[${index}]`, index, denied));
    });
  }
  return {
    kind: "cards",
    id: path,
    title: key,
    count: Array.isArray(value) ? value.length : 0,
    items,
  };
}

/** 容器内条目收集：叶子/复合数值进 KPI，数组进卡片块，嵌套容器递归成分组。 */
function buildContainerBundle(key, path, node, decl, ctx) {
  const declChildren = declChildrenOf(decl);
  const tree = isPlainObject(node) && !isTerminalShell(node) ? node : {};
  const keys = orderedDeclaredKeys(tree, declChildren);
  const kpiItems = [];
  const nested = [];

  for (const childKey of keys) {
    const childDecl = isPlainObject(declChildren) ? declChildren[childKey] : undefined;
    const child = tree[childKey];
    const childPath = `${path}.${childKey}`;
    if (declIsArray(childDecl) || Array.isArray(child)) {
      nested.push(buildDeclaredCardsBlock(childKey, childPath, child, ctx.denied));
      continue;
    }
    if (declIsMap(childDecl)) {
      const block = buildMapBundle(childKey, childPath, child, childDecl, ctx);
      if (block !== null) nested.push(block);
      continue;
    }
    if (declIsComposite(childDecl) || instanceIsComposite(child)) {
      if (key === "resources" || RESOURCE_KEY_RE.test(childKey)) {
        ctx.resources.push(buildResourceBar(childKey, childPath, child, ctx.denied));
      } else {
        kpiItems.push(buildCompositeKpiItem(childKey, childPath, child, ctx.denied));
      }
      continue;
    }
    if (declIsContainer(childDecl) || (isPlainObject(child) && !isTerminalShell(child))) {
      const block = buildContainerBundle(childKey, childPath, child, childDecl, ctx);
      if (block !== null) nested.push(block);
      continue;
    }
    if (childDecl !== undefined || Object.hasOwn(tree, childKey)) {
      kpiItems.push(
        buildLeafKpiItem(childKey, childPath, child, ctx.denied, Object.hasOwn(tree, childKey)),
      );
    }
  }

  if (nested.length === 0) {
    if (kpiItems.length === 0) return null;
    return { kind: "kpi", id: path, title: key, items: kpiItems };
  }
  const children = [];
  if (kpiItems.length > 0) {
    children.push({ kind: "kpi", id: `${path}:kpi`, title: key, items: kpiItems });
  }
  children.push(...nested);
  return { kind: "group", id: path, title: key, children };
}

/**
 * 键值映射节点 → 作者变量块：封闭 keys 按声明序逐个应用元素结构（实例缺失按元素模板
 * 占位），开放动态 Map 按实例实际键序；每个动态键按元素结构递归归类——复合数值 →
 * 资源条（父键 resources / 资源类键名）或 KPI 项，其余 → 分组/叶子。空映射给空容器
 * 占位块（全部键都归入资源条时与普通容器同口径 = 不另出块）。
 */
function buildMapBundle(key, path, node, decl, ctx) {
  const info = classifyRawDecl(decl);
  if (info === null || info.kind !== "map") return null;
  const elementDecl = mapElementDeclOf(decl, ctx.types);
  const tree = isPlainObject(node) && !isTerminalShell(node) ? node : {};
  const displayKeys = mapDeclaredKeys(info, node);
  const kpiItems = [];
  const nested = [];
  for (const childKey of displayKeys) {
    const child = tree[childKey];
    const childPath = `${path}.${childKey}`;
    if (declIsComposite(elementDecl) || instanceIsComposite(child)) {
      if (key === "resources" || RESOURCE_KEY_RE.test(childKey)) {
        ctx.resources.push(buildResourceBar(childKey, childPath, child, ctx.denied));
      } else {
        kpiItems.push(buildCompositeKpiItem(childKey, childPath, child, ctx.denied));
      }
      continue;
    }
    if (declIsContainer(elementDecl) || (isPlainObject(child) && !isTerminalShell(child))) {
      const block = buildContainerBundle(childKey, childPath, child, elementDecl, ctx);
      if (block !== null) nested.push(block);
      continue;
    }
    kpiItems.push(buildLeafKpiItem(childKey, childPath, child, ctx.denied, Object.hasOwn(tree, childKey)));
  }
  if (nested.length === 0) {
    if (kpiItems.length === 0) {
      // 空映射（开放动态且实例为空）= 空容器占位分组（不静默隐藏）
      return displayKeys.length === 0 ? { kind: "group", id: path, title: key, children: [] } : null;
    }
    return { kind: "kpi", id: path, title: key, items: kpiItems };
  }
  const children = [];
  if (kpiItems.length > 0) children.push({ kind: "kpi", id: `${path}:kpi`, title: key, items: kpiItems });
  children.push(...nested);
  return { kind: "group", id: path, title: key, children };
}

/** 模板驱动的作者变量块：根级散落末端聚合基础属性，容器/数组/映射按声明结构展开。 */
function buildTemplateAuthorBlocks(tree, basePath, declChildren, denied, systemKeys, types) {
  const blocks = [];
  const resources = [];
  const ctx = { denied, resources, types };
  const node = isPlainObject(tree) && !isTerminalShell(tree) ? tree : {};
  const keys = orderedDeclaredKeys(node, declChildren);
  let basics = null;
  const pushBasics = (item) => {
    if (basics === null) {
      basics = { kind: "kpi", id: `${basePath}:basics`, title: "基础属性", items: [] };
      blocks.push(basics);
    }
    basics.items.push(item);
  };

  for (const key of keys) {
    if (systemKeys.has(key)) continue;
    const childDecl = isPlainObject(declChildren) ? declChildren[key] : undefined;
    const child = node[key];
    const path = `${basePath}.${key}`;
    if (declIsArray(childDecl) || Array.isArray(child)) {
      blocks.push(buildDeclaredCardsBlock(key, path, child, denied));
      continue;
    }
    if (declIsMap(childDecl)) {
      const block = buildMapBundle(key, path, child, childDecl, ctx);
      if (block !== null) blocks.push(block);
      continue;
    }
    if (declIsComposite(childDecl) || instanceIsComposite(child)) {
      if (RESOURCE_KEY_RE.test(key)) resources.push(buildResourceBar(key, path, child, denied));
      else pushBasics(buildCompositeKpiItem(key, path, child, denied));
      continue;
    }
    if (declIsContainer(childDecl) || (isPlainObject(child) && !isTerminalShell(child))) {
      const block = buildContainerBundle(key, path, child, childDecl, ctx);
      if (block !== null) blocks.push(block);
      continue;
    }
    if (childDecl !== undefined || Object.hasOwn(node, key)) {
      pushBasics(buildLeafKpiItem(key, path, child, denied, Object.hasOwn(node, key)));
    }
  }
  return { blocks, resources };
}

/** 扫描实例里的 current/max 资源条（无模板回退用）。 */
function collectResourceBars(tree, basePath, denied) {
  const resources = [];
  if (!isPlainObject(tree) || isTerminalShell(tree)) return resources;
  const visit = (node, path, parentKey) => {
    for (const [key, child] of Object.entries(node)) {
      if (!isPlainObject(child) || isTerminalShell(child)) continue;
      const childPath = `${path}.${key}`;
      if (instanceIsComposite(child)) {
        if (parentKey === "resources" || RESOURCE_KEY_RE.test(key)) {
          resources.push(buildResourceBar(key, childPath, child, denied));
        }
        continue;
      }
      visit(child, childPath, key);
    }
  };
  visit(tree, basePath, null);
  return sortResources(resources);
}

/** 无模板回退：原形态归类 + 实例级资源条剥离。 */
function buildFallbackAuthorView(tree, basePath, denied, builder, ctx) {
  const resources = collectResourceBars(tree, basePath, denied);
  const resourcePaths = new Set(resources.map((resource) => resource.path.replace(/\.current$/, "")));
  return {
    blocks: buildAuthorBlocks(tree, basePath, CHARACTER_AUTHOR_SKIP_KEYS, denied, builder, ctx, resourcePaths),
    resources,
  };
}

/** 收集作者 KPI 项的扁平列表（用于简卡兜底摘要）。 */
function collectKpiItems(blocks, out = []) {
  for (const block of blocks) {
    if (block.kind === "kpi") out.push(...block.items);
    else if (block.kind === "group" && Array.isArray(block.children)) collectKpiItems(block.children, out);
  }
  return out;
}

/** 简卡兜底摘要：无资源条时取前 3 个已初始化作者 KPI。 */
function buildQuickStats(blocks, resources) {
  if (resources.length > 0) return [];
  return collectKpiItems(blocks)
    .filter((item) => item.initialized === true)
    .slice(0, 3);
}

/** 底层系统区条目（标签类声明过即占位，其余实例存在才出现）。 */
function buildSystemDetails(tree, basePath, denied, groupValue, declaredMeta) {
  const details = [];
  for (const detail of SYSTEM_DETAIL_KEYS) {
    const declared = detail.meta === true && declaredMeta.has(detail.key);
    if (detail.meta === true && !declared && !Object.hasOwn(tree, detail.key)) continue;
    const formatter = detail.format === undefined ? undefined : SYSTEM_DETAIL_FORMATTERS[detail.format];
    const format = formatter === undefined ? formatStatusValue : (value) => formatter(value, groupValue);
    const field = fieldView(tree, detail.segments, basePath, denied, format);
    if (!field.present && !declared) continue;
    details.push({
      key: detail.key,
      label: detail.label,
      display: field.display,
      path: field.path,
      denied: field.denied,
    });
  }
  return details;
}

/** 单个角色 → 基线角色卡视图（系统字段精确抽取，作者变量智能归类）。 */
function buildCharacterView(cid, tree, access, builder, templateContext) {
  const base = `characters.${cid}`;
  const denied = access.denied;
  const safeTree = isPlainObject(tree) && !isTerminalShell(tree) ? tree : {};

  const name = fieldView(safeTree, ["name"], base, denied);
  const isPlayer = fieldView(safeTree, ["isPlayer"], base, denied);
  const title =
    name.present && !name.denied && name.display !== "—" && name.display !== "" ? name.display : cid;
  const avatarChar = [...title][0] ?? "?";

  const gender = fieldView(safeTree, ["gender"], base, denied);
  const age = fieldView(safeTree, ["age"], base, denied);
  const personality = fieldView(safeTree, ["personality"], base, denied);
  const appearance = fieldView(safeTree, ["appearance"], base, denied, (value) =>
    value === true ? "在场" : value === false ? "后台" : "—",
  );

  const bonus = fieldView(safeTree, ["bonus"], base, denied);
  const levelCurrent = fieldView(safeTree, ["level", "current"], base, denied);
  const levelUpgraded = fieldView(safeTree, ["level", "upgraded"], base, denied);
  const currentNumber = typeof levelCurrent.value === "number" ? levelCurrent.value : null;
  const upgradedNumber = typeof levelUpgraded.value === "number" ? levelUpgraded.value : null;
  // 账本任一侧被遮蔽时不推算差值，避免从「待兑现」徽章反推隐藏数值
  const pendingLevels =
    currentNumber !== null && upgradedNumber !== null && !levelCurrent.denied && !levelUpgraded.denied
      ? Math.max(0, currentNumber - upgradedNumber)
      : null;

  const group = fieldView(safeTree, ["group"], base, denied);
  const groupValue = group.present ? group.value : undefined;
  const timer = fieldView(safeTree, ["timer"], base, denied, (value) => formatTimer(value, groupValue));
  const acted = fieldView(safeTree, ["acted"], base, denied, (value) =>
    value === true ? "已行动" : value === false ? "未行动" : "—",
  );
  const actionUsed = fieldView(safeTree, ["action_used"], base, denied, (value) =>
    value === true ? "已用" : value === false ? "可用" : "—",
  );

  const channelField = fieldView(safeTree, ["channel"], base, denied);
  const channelRole = fieldView(safeTree, ["channel_role"], base, denied);
  const channelMethods = fieldView(safeTree, ["channel_methods"], base, denied);
  let channel = null;
  if (channelField.present && channelField.value !== null && channelField.value !== undefined) {
    const roleValue = channelRole.present ? channelRole.value : null;
    const role =
      roleValue === "principal"
        ? "主控方"
        : roleValue === "guest"
          ? "受邀方"
          : typeof roleValue === "string" && roleValue !== ""
            ? roleValue
            : "—";
    channel = {
      id: channelField.value,
      role,
      methods: stringListOf(channelMethods.value),
      path: channelField.path,
      denied: channelField.denied || channelRole.denied || channelMethods.denied,
    };
  }

  const declaredMeta = new Set();
  if (templateContext !== null && isPlainObject(templateContext.charChildren)) {
    for (const key of SYSTEM_META_AUTHOR_KEYS) {
      if (Object.hasOwn(templateContext.charChildren, key)) declaredMeta.add(key);
    }
  }

  const authorView =
    templateContext === null
      ? buildFallbackAuthorView(safeTree, base, denied, builder, builder.characterCtx(cid))
      : buildTemplateAuthorBlocks(
          safeTree,
          base,
          templateContext.charChildren,
          denied,
          CHARACTER_AUTHOR_SKIP_KEYS,
          templateContext.types,
        );

  const resources = sortResources(authorView.resources);

  return {
    cid,
    isPlayer: isPlayer.present ? isPlayer.value === true : false,
    title,
    avatarChar,
    gender,
    age,
    personality,
    appearance,
    exp: fieldView(safeTree, ["exp"], base, denied),
    level: { current: levelCurrent, upgraded: levelUpgraded, pendingLevels, bonus },
    location: {
      name: fieldView(safeTree, ["location", "name"], base, denied),
      level: fieldView(safeTree, ["location", "level"], base, denied),
    },
    schedule: { timer, group, acted, actionUsed },
    channel,
    relations: buildRelations(safeTree, base, denied),
    memories: buildMemories(safeTree, base, denied),
    tools: buildTools(safeTree, base, denied),
    resources,
    quickStats: buildQuickStats(authorView.blocks, resources),
    systemDetails: buildSystemDetails(safeTree, base, denied, groupValue, declaredMeta),
    customBlocks: authorView.blocks,
  };
}

/**
 * 基线状态栏视图：世界时钟头卡 + 结构化角色卡 + 作者变量可增殖块。
 *
 * 系统字段按固定语义抽取并格式化；作者自定义变量在提供变量模板时严格按模板声明
 * 的结构与顺序展开（声明但实例未初始化的键保留占位），无模板时按实例数据形态归类。
 * 所有末端都携带绝对路径与 denied 标记，供视图层模糊与点击揭示；玩家角色置顶、
 * 其余保持原序；换视角时同一份投影重新求值。
 *
 * @param {{runId?: string|null, world?: unknown, characters?: Record<string, unknown>,
 *          status?: {playerCid: string|null, denied: string[]}|null,
 *          varsTemplate?: unknown}} input
 * @param {string} [mode] 请求视角（拟真/全知）
 * @param {object|null} [varsTemplate] 变量模板原始声明树（亦可经 input.varsTemplate 传入）
 * @returns {{empty: boolean, effectiveMode: string, realisticAvailable: boolean,
 *            world: {clock: object, customBlocks: Array<object>},
 *            characters: Array<object>}}
 */
export function buildBaselineStatusView(input, mode, varsTemplate = null) {
  const state = isPlainObject(input) ? input : {};
  const access = resolveAccess(state.status, mode);
  const runId = state.runId ?? null;
  const world = isPlainObject(state.world) ? state.world : null;
  const characters = isPlainObject(state.characters) ? state.characters : {};
  const empty = runId === null || world === null;
  const template = normalizeVarsTemplate(varsTemplate) ?? normalizeVarsTemplate(state.varsTemplate);
  const templateContext =
    template === null
      ? null
      : {
          template,
          charChildren: templateRootChildren(template, "character"),
          types: isPlainObject(template.types) ? template.types : {},
        };

  if (empty) {
    return {
      empty: true,
      effectiveMode: access.effectiveMode,
      realisticAvailable: access.realisticAvailable,
      world: {
        clock: { text: "—", period: null, periods: [], path: "world.time", denied: false },
        customBlocks: [],
      },
      characters: [],
    };
  }

  const builder = createNodeBuilder({ world, characters, denied: access.denied });
  const views = Object.entries(characters).map(([cid, tree]) =>
    buildCharacterView(cid, tree, access, builder, templateContext),
  );
  const playerIndex = views.findIndex((view) => view.isPlayer);
  const ordered =
    playerIndex > 0 ? [views[playerIndex], ...views.filter((_, index) => index !== playerIndex)] : views;

  const worldBlocks =
    template === null
      ? buildAuthorBlocks(world, "world", SYSTEM_WORLD_KEYS, access.denied, builder, builder.worldCtx)
      : buildTemplateAuthorBlocks(
          world,
          "world",
          templateRootChildren(template, "world"),
          access.denied,
          SYSTEM_WORLD_KEYS,
          templateContext.types,
        ).blocks;

  return {
    empty: false,
    effectiveMode: access.effectiveMode,
    realisticAvailable: access.realisticAvailable,
    world: {
      clock: buildWorldClock(world, access.denied),
      customBlocks: worldBlocks,
    },
    characters: ordered,
  };
}
