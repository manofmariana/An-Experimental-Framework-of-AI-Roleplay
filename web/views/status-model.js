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
 * 本模块不读 store、不写 store，纯函数；视图渲染在 status-panel。
 */

import { isPlainObject } from "./var-decl-model.js";

/** 状态栏视角：拟真（玩家可见性求值）/ 全知。 */
export const STATUS_MODE = { REALISTIC: "realistic", OMNISCIENT: "omniscient" };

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

/**
 * store 实时树 → 视图模型。
 * @param {{world: unknown, characters: Record<string, unknown>,
 *          status: {playerCid: string|null, denied: string[]}|null, mode: string}} input
 * @returns {{playerCid: string|null, realisticAvailable: boolean, effectiveMode: string,
 *            roots: Array<object>}}
 */
export function buildStatusView(input) {
  const state = input ?? {};
  const projection = isPlainObject(state.status) ? state.status : null;
  const playerCid = typeof projection?.playerCid === "string" ? projection.playerCid : null;
  const realisticAvailable = playerCid !== null;
  const requestedMode = state.mode === STATUS_MODE.OMNISCIENT ? STATUS_MODE.OMNISCIENT : STATUS_MODE.REALISTIC;
  const effectiveMode = realisticAvailable ? requestedMode : STATUS_MODE.OMNISCIENT;
  const denied =
    effectiveMode === STATUS_MODE.REALISTIC && Array.isArray(projection?.denied)
      ? new Set(projection.denied.filter((path) => typeof path === "string"))
      : new Set();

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
  const world = isPlainObject(state.world) ? state.world : {};
  const roots = [
    { key: "world", path: "world", label: "世界", kind: "container", children: objectChildren(world, "world", worldCtx) },
  ];

  const characters = isPlainObject(state.characters) ? state.characters : {};
  const cids = Object.keys(characters).sort(compareCids);
  const order =
    playerCid !== null && cids.includes(playerCid)
      ? [playerCid, ...cids.filter((cid) => cid !== playerCid)]
      : cids;

  for (const cid of order) {
    const tree = characters[cid];
    const path = `characters.${cid}`;
    const group = terminalValueOf(tree, "group");
    const ctx = {
      displayOf: (key, value) =>
        key === "timer" ? formatTimer(value, group) : formatStatusValue(value),
    };
    const nameNode = isPlainObject(tree) ? tree.name : undefined;
    const nameHidden = denied.has(`${path}.name`);
    const name = isTerminalShell(nameNode) && !nameHidden ? formatStatusValue(nameNode.value) : null;
    roots.push({
      key: cid,
      path,
      label: name === null ? cid : `${cid} · ${name}`,
      kind: "container",
      children: isPlainObject(tree) ? objectChildren(tree, path, ctx) : [],
    });
  }

  return { playerCid, realisticAvailable, effectiveMode, roots };
}
