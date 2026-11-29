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

import { isPlainObject, splitVarPath } from "./var-decl-model.js";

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
