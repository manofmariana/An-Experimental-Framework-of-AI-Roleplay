/**
 * 线性 SVG 图标工厂：24×24 viewBox、1.75 描边、currentColor 取色。
 *
 * 形状表是模块内只读常量；节点一律经 createElementNS 构造，不写 innerHTML。
 * 无 createElementNS 的环境退化为带 data-icon 的占位 span，工厂仍返回可追加节点。
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/** 图标名 → 形状描述（tag 为 SVG 元素名，attrs 为属性表）。 */
const ICONS = Object.freeze({
  home: Object.freeze([
    { tag: "path", attrs: { d: "M3.5 11.5L12 4l8.5 7.5" } },
    { tag: "path", attrs: { d: "M5.5 10.5v9h13v-9" } },
    { tag: "path", attrs: { d: "M9.5 19.5v-5.5h5v5.5" } },
  ]),
  play: Object.freeze([{ tag: "path", attrs: { d: "M9 5.5L19 12L9 18.5Z" } }]),
  sessions: Object.freeze([
    { tag: "rect", attrs: { x: "3.5", y: "4.5", width: "17", height: "15", rx: "2.5" } },
    { tag: "line", attrs: { x1: "7.5", y1: "9.5", x2: "16.5", y2: "9.5" } },
    { tag: "line", attrs: { x1: "7.5", y1: "13.5", x2: "12.5", y2: "13.5" } },
  ]),
  characters: Object.freeze([
    { tag: "circle", attrs: { cx: "12", cy: "8", r: "3.5" } },
    { tag: "path", attrs: { d: "M5.5 19.5c0-3.3 2.9-6 6.5-6s6.5 2.7 6.5 6" } },
  ]),
  world: Object.freeze([
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "8.5" } },
    { tag: "line", attrs: { x1: "3.5", y1: "12", x2: "20.5", y2: "12" } },
    { tag: "path", attrs: { d: "M12 3.5c2.4 2.6 2.4 14.4 0 17" } },
    { tag: "path", attrs: { d: "M12 3.5c-2.4 2.6-2.4 14.4 0 17" } },
  ]),
  prompts: Object.freeze([
    { tag: "path", attrs: { d: "M6 3.5h8l5 5v12H6z" } },
    { tag: "path", attrs: { d: "M14 3.5v5h5" } },
    { tag: "line", attrs: { x1: "9", y1: "12.5", x2: "16", y2: "12.5" } },
    { tag: "line", attrs: { x1: "9", y1: "16", x2: "13.5", y2: "16" } },
  ]),
  config: Object.freeze([
    { tag: "line", attrs: { x1: "4", y1: "7.5", x2: "20", y2: "7.5" } },
    { tag: "circle", attrs: { cx: "9", cy: "7.5", r: "2" } },
    { tag: "line", attrs: { x1: "4", y1: "16.5", x2: "20", y2: "16.5" } },
    { tag: "circle", attrs: { cx: "15", cy: "16.5", r: "2" } },
  ]),
  "sidebar-left": Object.freeze([
    { tag: "rect", attrs: { x: "3", y: "4", width: "18", height: "16", rx: "2.5" } },
    { tag: "line", attrs: { x1: "9.5", y1: "4", x2: "9.5", y2: "20" } },
  ]),
  "sidebar-right": Object.freeze([
    { tag: "rect", attrs: { x: "3", y: "4", width: "18", height: "16", rx: "2.5" } },
    { tag: "line", attrs: { x1: "14.5", y1: "4", x2: "14.5", y2: "20" } },
  ]),
  menu: Object.freeze([
    { tag: "line", attrs: { x1: "4", y1: "7", x2: "20", y2: "7" } },
    { tag: "line", attrs: { x1: "4", y1: "12", x2: "20", y2: "12" } },
    { tag: "line", attrs: { x1: "4", y1: "17", x2: "20", y2: "17" } },
  ]),
  sun: Object.freeze([
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "4" } },
    { tag: "line", attrs: { x1: "12", y1: "2.5", x2: "12", y2: "4.8" } },
    { tag: "line", attrs: { x1: "12", y1: "19.2", x2: "12", y2: "21.5" } },
    { tag: "line", attrs: { x1: "2.5", y1: "12", x2: "4.8", y2: "12" } },
    { tag: "line", attrs: { x1: "19.2", y1: "12", x2: "21.5", y2: "12" } },
    { tag: "line", attrs: { x1: "5.2", y1: "5.2", x2: "6.8", y2: "6.8" } },
    { tag: "line", attrs: { x1: "18.8", y1: "5.2", x2: "17.2", y2: "6.8" } },
    { tag: "line", attrs: { x1: "5.2", y1: "18.8", x2: "6.8", y2: "17.2" } },
    { tag: "line", attrs: { x1: "18.8", y1: "18.8", x2: "17.2", y2: "17.2" } },
  ]),
  moon: Object.freeze([
    { tag: "path", attrs: { d: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" } },
  ]),
  zap: Object.freeze([
    { tag: "path", attrs: { d: "M13 2L4.5 13.5H11l-1 8.5 8.5-11.5H12z" } },
  ]),
  tag: Object.freeze([
    { tag: "path", attrs: { d: "M4 4.5h7l9 9-6.5 6.5-9-9z" } },
    { tag: "circle", attrs: { cx: "7.8", cy: "8.3", r: "1.2" } },
  ]),
  users: Object.freeze([
    { tag: "circle", attrs: { cx: "9", cy: "8", r: "3" } },
    { tag: "path", attrs: { d: "M3.5 19c0-3 2.5-5.5 5.5-5.5s5.5 2.5 5.5 5.5" } },
    { tag: "path", attrs: { d: "M16.2 5.4a3 3 0 0 1 0 5.9" } },
    { tag: "path", attrs: { d: "M17.4 13.8c2 .7 3.3 2.6 3.3 5.2" } },
  ]),
  edit: Object.freeze([
    { tag: "path", attrs: { d: "M4.5 19.5L5.5 15 16.5 4a2.1 2.1 0 0 1 3 3L8.5 18z" } },
    { tag: "line", attrs: { x1: "14.5", y1: "6", x2: "18", y2: "9.5" } },
  ]),
  sliders: Object.freeze([
    { tag: "line", attrs: { x1: "7", y1: "4", x2: "7", y2: "20" } },
    { tag: "circle", attrs: { cx: "7", cy: "9", r: "2" } },
    { tag: "line", attrs: { x1: "17", y1: "4", x2: "17", y2: "20" } },
    { tag: "circle", attrs: { cx: "17", cy: "15", r: "2" } },
  ]),
  send: Object.freeze([
    { tag: "path", attrs: { d: "M20.5 3.5L3.5 10.5l6.3 2.7 2.7 6.3z" } },
    { tag: "line", attrs: { x1: "9.8", y1: "13.2", x2: "20.5", y2: "3.5" } },
  ]),
  stop: Object.freeze([
    { tag: "rect", attrs: { x: "6.5", y: "6.5", width: "11", height: "11", rx: "2" } },
  ]),
  "play-circle": Object.freeze([
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "8.5" } },
    { tag: "path", attrs: { d: "M10 8.6L16 12L10 15.4Z" } },
  ]),
  "arrow-down": Object.freeze([
    { tag: "line", attrs: { x1: "12", y1: "4.5", x2: "12", y2: "19.5" } },
    { tag: "path", attrs: { d: "M6.5 14L12 19.5L17.5 14" } },
  ]),
  "chevron-down": Object.freeze([
    { tag: "path", attrs: { d: "M6 9.5L12 15.5L18 9.5" } },
  ]),
  "chevron-right": Object.freeze([
    { tag: "path", attrs: { d: "M9.5 6L15.5 12L9.5 18" } },
  ]),
  plus: Object.freeze([
    { tag: "line", attrs: { x1: "12", y1: "5", x2: "12", y2: "19" } },
    { tag: "line", attrs: { x1: "5", y1: "12", x2: "19", y2: "12" } },
  ]),
  sparkles: Object.freeze([
    {
      tag: "path",
      attrs: { d: "M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8-1.8 5.2-1.8-5.2L5 10.5l5.2-1.8z" },
    },
    { tag: "path", attrs: { d: "M18.5 15v5" } },
    { tag: "path", attrs: { d: "M16 17.5h5" } },
  ]),
  close: Object.freeze([
    { tag: "line", attrs: { x1: "6", y1: "6", x2: "18", y2: "18" } },
    { tag: "line", attrs: { x1: "18", y1: "6", x2: "6", y2: "18" } },
  ]),
  more: Object.freeze([
    { tag: "circle", attrs: { cx: "5.5", cy: "12", r: "1.2" } },
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "1.2" } },
    { tag: "circle", attrs: { cx: "18.5", cy: "12", r: "1.2" } },
  ]),
  eye: Object.freeze([
    { tag: "path", attrs: { d: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" } },
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "3" } },
  ]),
  code: Object.freeze([
    { tag: "path", attrs: { d: "M8.5 7.5L4 12l4.5 4.5" } },
    { tag: "path", attrs: { d: "M15.5 7.5L20 12l-4.5 4.5" } },
    { tag: "line", attrs: { x1: "13.5", y1: "5", x2: "10.5", y2: "19" } },
  ]),
  list: Object.freeze([
    { tag: "line", attrs: { x1: "8.5", y1: "7", x2: "20", y2: "7" } },
    { tag: "line", attrs: { x1: "8.5", y1: "12", x2: "20", y2: "12" } },
    { tag: "line", attrs: { x1: "8.5", y1: "17", x2: "20", y2: "17" } },
    { tag: "circle", attrs: { cx: "4.5", cy: "7", r: "1" } },
    { tag: "circle", attrs: { cx: "4.5", cy: "12", r: "1" } },
    { tag: "circle", attrs: { cx: "4.5", cy: "17", r: "1" } },
  ]),
});

/** 全部可用图标名（声明顺序即常量顺序）。 */
export const ICON_NAMES = Object.freeze(Object.keys(ICONS));

/** 尺寸兜底：非有限正数按 16。 */
function resolveSize(size) {
  return Number.isFinite(size) && size > 0 ? size : 16;
}

/** 取文档作用域：优先注入的 doc，其次全局 document（访问即抛时降级 null）。 */
function resolveScope(doc) {
  if (doc !== undefined && doc !== null) return doc;
  try {
    return globalThis.document ?? null;
  } catch {
    return null;
  }
}

/**
 * 创建线性图标。
 *
 * 支持 SVG 命名空间时返回 24×24 描边图标；否则退化为带 data-icon 与
 * aria-hidden 的 span 占位，调用方无需分支处理。
 *
 * @param {{el?: Function, name?: string, size?: number, doc?: any}} [options]
 * @returns {any} svg 或 span 节点
 */
export function createIcon({ el, name, size = 16, doc } = {}) {
  const scope = resolveScope(doc);
  const iconName = typeof name === "string" ? name : "";
  const pixelSize = String(resolveSize(size));
  const shapes = ICONS[iconName] ?? [];

  const canUseSvg = Boolean(scope) && typeof scope.createElementNS === "function";

  if (!canUseSvg) {
    // 替身 DOM 无命名空间构造：退化为只带标识的占位节点，调用方照常追加。
    if (typeof el !== "function") return null;
    const fallback = el("span", "of-icon");
    fallback.setAttribute?.("data-icon", iconName);
    fallback.setAttribute?.("aria-hidden", "true");
    return fallback;
  }

  const svg = scope.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "of-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", pixelSize);
  svg.setAttribute("height", pixelSize);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (iconName) svg.setAttribute("data-icon", iconName);

  for (const shape of shapes) {
    const node = scope.createElementNS(SVG_NS, shape.tag);
    for (const [attribute, value] of Object.entries(shape.attrs)) {
      node.setAttribute(attribute, value);
    }
    svg.appendChild(node);
  }
  return svg;
}
