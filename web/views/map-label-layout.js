/**
 * 坐标地图标签布局、图层显隐与画布视口纯逻辑（零 DOM、零网络）。
 *
 * 负责：
 * - 图层显隐配置的默认值与合并；
 * - 缩放/平移视口的钳制、锚点缩放与客户端坐标换算；
 * - 文字尺寸估算、截断与边界钳制；
 * - 按视觉层级（选中/悬停 > 角色 > 地点 > 叶区域 > 道路 > 父区域水印）进行
 *   2D 碰撞避让并输出统一的标签布局结果。
 */
import { polygonArea, regionPolygonsOf } from "./map-geometry.js";

export const DEFAULT_MAP_LAYER_VISIBILITY = Object.freeze({
  regionBounds: true,
  regionLabels: true,
  parentRegionLabels: true,
  roads: true,
  roadLabels: false,
  barriers: true,
  barrierLabels: true,
  locationLabels: true,
  levelBadges: true,
});

const LAYER_KEYS = Object.keys(DEFAULT_MAP_LAYER_VISIBILITY);
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const EPS = 1e-9;

/** 合并图层显隐配置：缺省跟随默认值，非布尔值忽略。 */
export function normalizeMapLayerVisibility(partial) {
  const out = { ...DEFAULT_MAP_LAYER_VISIBILITY };
  if (partial && typeof partial === "object") {
    for (const key of LAYER_KEYS) {
      if (typeof partial[key] === "boolean") out[key] = partial[key];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 视口模型
// ---------------------------------------------------------------------------

function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function positiveOr(value, fallback = 1) {
  const n = finiteOr(value, fallback);
  return n > 0 ? n : fallback;
}

function roundTo(value, digits = 6) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function formatNum(value) {
  return String(roundTo(value, 6));
}

/** 创建默认视口（可带初始缩放/平移，最终经钳制）。 */
export function createMapViewport(width, height, initial = {}) {
  const w = positiveOr(width, 1);
  const h = positiveOr(height, 1);
  return clampMapViewport({
    width: w,
    height: h,
    zoom: initial && typeof initial === "object" ? initial.zoom : 1,
    panX: initial && typeof initial === "object" ? initial.panX : 0,
    panY: initial && typeof initial === "object" ? initial.panY : 0,
  });
}

/** 钳制视口：zoom ∈ [1, 8]，可见矩形始终落在地图范围内。 */
export function clampMapViewport(vp) {
  const width = positiveOr(vp?.width, 1);
  const height = positiveOr(vp?.height, 1);
  const zoom = clamp(finiteOr(vp?.zoom, 1), MIN_ZOOM, MAX_ZOOM);
  const visibleW = width / zoom;
  const visibleH = height / zoom;
  const maxPanX = Math.max(0, width - visibleW);
  const maxPanY = Math.max(0, height - visibleH);
  return {
    width,
    height,
    zoom,
    panX: clamp(finiteOr(vp?.panX, 0), 0, maxPanX),
    panY: clamp(finiteOr(vp?.panY, 0), 0, maxPanY),
  };
}

/** 以地图坐标点为锚点缩放；锚点在鼠标下方保持不动（边界处受视口钳制）。 */
export function zoomMapViewportAt(vp, nextZoom, anchorMapX, anchorMapY) {
  const base = clampMapViewport(vp);
  const zoom = clamp(finiteOr(nextZoom, base.zoom), MIN_ZOOM, MAX_ZOOM);
  const ax = finiteOr(anchorMapX, base.panX + base.width / (2 * base.zoom));
  const ay = finiteOr(anchorMapY, base.panY + base.height / (2 * base.zoom));
  const ratio = base.zoom / zoom;
  return clampMapViewport({
    ...base,
    zoom,
    panX: ax - (ax - base.panX) * ratio,
    panY: ay - (ay - base.panY) * ratio,
  });
}

/** 按地图坐标增量平移视口并钳制。 */
export function panMapViewportBy(vp, deltaMapX, deltaMapY) {
  const base = clampMapViewport(vp);
  return clampMapViewport({
    ...base,
    panX: base.panX + finiteOr(deltaMapX, 0),
    panY: base.panY + finiteOr(deltaMapY, 0),
  });
}

/** 视口 → SVG viewBox 数值与属性串。 */
export function viewportToViewBox(vp) {
  const base = clampMapViewport(vp);
  const x = roundTo(base.panX, 6);
  const y = roundTo(base.panY, 6);
  const width = roundTo(base.width / base.zoom, 6);
  const height = roundTo(base.height / base.zoom, 6);
  return {
    x,
    y,
    width,
    height,
    attr: `${formatNum(x)} ${formatNum(y)} ${formatNum(width)} ${formatNum(height)}`,
  };
}

function rectMetrics(svgRect, vp) {
  const base = clampMapViewport(vp);
  const vbW = base.width / base.zoom;
  const vbH = base.height / base.zoom;
  const left = finiteOr(svgRect?.left, finiteOr(svgRect?.x, 0));
  const top = finiteOr(svgRect?.top, finiteOr(svgRect?.y, 0));
  const rawW = finiteOr(svgRect?.width, 0);
  const rawH = finiteOr(svgRect?.height, 0);
  const screenW = rawW > 0 ? rawW : vbW;
  const screenH = rawH > 0 ? rawH : vbH;
  const scale = Math.min(screenW / vbW, screenH / vbH) || 1;
  const renderedW = vbW * scale;
  const renderedH = vbH * scale;
  return {
    base,
    vbW,
    vbH,
    left,
    top,
    rawW,
    rawH,
    scale,
    offsetX: left + (screenW - renderedW) / 2,
    offsetY: top + (screenH - renderedH) / 2,
  };
}

/**
 * 客户端屏幕坐标 → 地图坐标。
 * 同时处理 SVG 的 xMidYMid meet 留白、当前 viewBox 平移与缩放。
 */
export function clientPointToMapPoint(svgRect, vp, clientX, clientY) {
  const m = rectMetrics(svgRect, vp);
  return {
    x: m.base.panX + (finiteOr(clientX, 0) - m.offsetX) / m.scale,
    y: m.base.panY + (finiteOr(clientY, 0) - m.offsetY) / m.scale,
  };
}

/** 当前每 1 个地图坐标单位对应的屏幕像素数图（含视口缩放与留白适配）。 */
export function viewportDisplayScale(svgRect, vp) {
  const base = clampMapViewport(vp);
  const rawW = finiteOr(svgRect?.width, 0);
  const rawH = finiteOr(svgRect?.height, 0);
  let fit = 1;
  if (rawW > 0 && rawH > 0) {
    fit = Math.min(rawW / base.width, rawH / base.height);
  } else if (rawW > 0) {
    fit = rawW / base.width;
  } else if (rawH > 0) {
    fit = rawH / base.height;
  }
  if (!Number.isFinite(fit) || fit <= 0) fit = 1;
  return fit * base.zoom;
}

// ---------------------------------------------------------------------------
// 文字估算与边界工具
// ---------------------------------------------------------------------------

function isWideChar(codePoint) {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

function charUnits(ch) {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0x20) return 0.32;
  if (isWideChar(cp)) return 1;
  if (cp >= 0x30 && cp <= 0x39) return 0.56;
  if (cp >= 0x41 && cp <= 0x5a) return 0.64;
  if (cp >= 0x61 && cp <= 0x7a) return 0.54;
  if (cp < 0x20) return 0;
  return 0.45;
}

function visualUnitsOf(text) {
  let units = 0;
  for (const ch of String(text ?? "")) units += charUnits(ch);
  return units;
}

/** 估算标签文字宽高：CJK/全角按 1em，ASCII 按窄字符宽度；高度含行距。 */
export function estimateLabelMetrics(text, fontSize) {
  const fs = positiveOr(fontSize, 1);
  const str = String(text ?? "");
  let units = 0;
  for (const ch of str) units += charUnits(ch);
  return {
    width: units * fs,
    height: fs * 1.24,
  };
}

/** 按视觉宽度截断超长标签并追加省略号。 */
export function truncateMapLabel(text, maxUnits) {
  const str = String(text ?? "");
  const limit = finiteOr(maxUnits, 0);
  if (limit <= 0) return { text: str === "" ? "" : "", truncated: str !== "" };
  const total = visualUnitsOf(str);
  if (total <= limit + EPS) return { text: str, truncated: false };
  const ellipsisUnits = 0.9;
  if (limit <= ellipsisUnits + EPS) return { text: "…", truncated: true };
  const budget = limit - ellipsisUnits;
  let used = 0;
  let out = "";
  for (const ch of str) {
    const u = charUnits(ch);
    if (used + u > budget + EPS) break;
    out += ch;
    used += u;
  }
  return { text: `${out}…`, truncated: true };
}

/**
 * 将标签包围盒向内钳制到 [margin, mapWidth - margin] × [margin, mapHeight - margin]，
 * 并在贴左/贴右时把自动锚点调整为 start / end。
 */
export function clampLabelBoxToBounds(box, mapWidth, mapHeight, margin = 0) {
  const mapW = positiveOr(mapWidth, 1);
  const mapH = positiveOr(mapHeight, 1);
  let m = Math.max(0, finiteOr(margin, 0));
  m = Math.min(m, mapW / 2, mapH / 2);
  const minX = m;
  const maxX = mapW - m;
  const minY = m;
  const maxY = mapH - m;
  const width = Math.min(Math.max(0, finiteOr(box?.width, 0)), Math.max(0, maxX - minX));
  const height = Math.min(Math.max(0, finiteOr(box?.height, 0)), Math.max(0, maxY - minY));
  const maxBoxX = Math.max(minX, maxX - width);
  const maxBoxY = Math.max(minY, maxY - height);
  const rawX = finiteOr(box?.x, finiteOr(box?.left, minX));
  const rawY = finiteOr(box?.y, finiteOr(box?.top, minY));
  const x = clamp(rawX, minX, maxBoxX);
  const y = clamp(rawY, minY, maxBoxY);
  let textAnchor =
    box?.textAnchor === "start" || box?.textAnchor === "end" || box?.textAnchor === "middle"
      ? box.textAnchor
      : "middle";
  if (textAnchor === "middle") {
    if (x <= minX + 1e-6) textAnchor = "start";
    else if (x + width >= maxX - 1e-6) textAnchor = "end";
  }
  return { x, y, width, height, textAnchor };
}

// ---------------------------------------------------------------------------
// 几何辅助
// ---------------------------------------------------------------------------

function validPoint(point) {
  return (
    point &&
    typeof point.x === "number" &&
    Number.isFinite(point.x) &&
    typeof point.y === "number" &&
    Number.isFinite(point.y)
  );
}

function cleanPoints(points) {
  return Array.isArray(points) ? points.filter(validPoint).map((p) => ({ x: p.x, y: p.y })) : [];
}

function polygonBounds(polygon) {
  const pts = cleanPoints(polygon);
  if (pts.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

function polygonCentroid(polygon) {
  const pts = cleanPoints(polygon);
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length < 3) {
    return {
      x: pts.reduce((sum, p) => sum + p.x, 0) / pts.length,
      y: pts.reduce((sum, p) => sum + p.y, 0) / pts.length,
    };
  }
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a.x * b.y - b.x * a.y;
    twiceArea += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(twiceArea) < 1e-9) {
    return {
      x: pts.reduce((sum, p) => sum + p.x, 0) / pts.length,
      y: pts.reduce((sum, p) => sum + p.y, 0) / pts.length,
    };
  }
  return { x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) };
}

function regionBoundsAndCentroid(region) {
  const polys = regionPolygonsOf(region);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hasAny = false;
  let bestPoly = null;
  let bestArea = -1;
  for (const poly of polys) {
    const b = polygonBounds(poly);
    if (!b) continue;
    hasAny = true;
    if (b.minX < minX) minX = b.minX;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxY > maxY) maxY = b.maxY;
    const area = polygonArea(poly);
    if (bestPoly === null || area > bestArea) {
      bestPoly = poly;
      bestArea = area;
    }
  }
  const bounds = hasAny
    ? { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY }
    : null;
  const centroid = bestPoly ? polygonCentroid(bestPoly) : { x: 0, y: 0 };
  return { bounds, centroid };
}

function normalizeAngleDeg(angle) {
  let a = angle;
  while (a > 90) a -= 180;
  while (a <= -90) a += 180;
  return clamp(a, -85, 85);
}

function arcMidpoint(points) {
  const pts = cleanPoints(points);
  if (pts.length === 0) return { x: 0, y: 0, angleDeg: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, angleDeg: 0 };
  const lengths = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    lengths.push(len);
    total += len;
  }
  if (total <= EPS) return { x: pts[0].x, y: pts[0].y, angleDeg: 0 };
  const target = total / 2;
  let acc = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i];
    if (acc + len >= target - EPS || i === lengths.length - 1) {
      const t = len <= EPS ? 0 : clamp((target - acc) / len, 0, 1);
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      return {
        x: a.x + dx * t,
        y: a.y + dy * t,
        angleDeg: normalizeAngleDeg(angle),
      };
    }
    acc += len;
  }
  return { x: pts[0].x, y: pts[0].y, angleDeg: 0 };
}

function roundRect(bbox) {
  return {
    x: roundTo(bbox.x, 2),
    y: roundTo(bbox.y, 2),
    width: roundTo(Math.max(0, bbox.width), 2),
    height: roundTo(Math.max(0, bbox.height), 2),
  };
}

function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function boxesOverlap(a, b, gap = 0) {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

function insideBox(inner, outer, tolerance = 0) {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

// ---------------------------------------------------------------------------
// 标签布局
// ---------------------------------------------------------------------------

const TIER_STYLE = Object.freeze({
  "parent-region": {
    baseFont: 24,
    maxUnits: 18,
    padXK: 0.08,
    padYK: 0.08,
    pill: false,
    opacity: 0.36,
    highlightOpacity: 0.9,
    rotation: false,
  },
  "leaf-region": {
    baseFont: 12,
    maxUnits: 13,
    padXK: 0.1,
    padYK: 0.08,
    pill: false,
    opacity: 1,
    highlightOpacity: 1,
    rotation: false,
  },
  location: {
    baseFont: 13,
    maxUnits: 12,
    padXK: 0.34,
    padYK: 0.18,
    pill: true,
    opacity: 1,
    highlightOpacity: 1,
    rotation: false,
  },
  road: {
    baseFont: 10.5,
    maxUnits: 9,
    padXK: 0.14,
    padYK: 0.08,
    pill: false,
    opacity: 0.9,
    highlightOpacity: 1,
    rotation: true,
  },
  barrier: {
    baseFont: 10.5,
    maxUnits: 9,
    padXK: 0.14,
    padYK: 0.08,
    pill: false,
    opacity: 0.95,
    highlightOpacity: 1,
    rotation: true,
  },
  character: {
    baseFont: 11.5,
    maxUnits: 10,
    padXK: 0.38,
    padYK: 0.2,
    pill: true,
    opacity: 1,
    highlightOpacity: 1,
    rotation: false,
  },
});

function normalizeReservedBoxes(boxes) {
  if (!Array.isArray(boxes)) return [];
  const out = [];
  for (const raw of boxes) {
    if (!raw || typeof raw !== "object") continue;
    const x = finiteOr(raw.x, finiteOr(raw.left, NaN));
    const y = finiteOr(raw.y, finiteOr(raw.top, NaN));
    const width = finiteOr(raw.width, finiteOr(raw.w, NaN));
    const height = finiteOr(raw.height, finiteOr(raw.h, NaN));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
      continue;
    }
    if (width <= 0 || height <= 0) continue;
    out.push({ x, y, width, height });
  }
  return out;
}

function buildTextSpec(entity, tierName, opts) {
  const style = TIER_STYLE[tierName];
  const { baseScale, highlighted, layers, margin, mapWidth } = opts;
  const emphasis = highlighted ? (tierName === "parent-region" ? 1.05 : 1.08) : 1;
  let fontSize = style.baseFont * baseScale * emphasis;
  const rawName = String(entity?.name ?? entity?.id ?? "").trim() || String(entity?.id ?? "").trim() || "?";
  const badgeRaw =
    layers.levelBadges && typeof entity?.badge === "string" ? entity.badge.trim() : "";
  const badge = badgeRaw !== "" ? badgeRaw : "";
  const fullText = badge !== "" ? `${rawName} ${badge}` : rawName;
  let text = fullText;
  if (!highlighted && style.maxUnits > 0) {
    if (visualUnitsOf(fullText) > style.maxUnits + EPS) {
      const badgeUnits = badge !== "" ? visualUnitsOf(` ${badge}`) : 0;
      const baseBudget = Math.max(1, style.maxUnits - badgeUnits);
      const cut = truncateMapLabel(rawName, baseBudget);
      text = badge !== "" ? `${cut.text} ${badge}` : cut.text;
    }
  }
  const availableW = Math.max(24, mapWidth - margin * 2);
  let metrics = estimateLabelMetrics(text, fontSize);
  let width = metrics.width * (tierName === "parent-region" ? 1.08 : 1);
  let padX = fontSize * style.padXK;
  let padY = fontSize * style.padYK;
  let bboxW = width + padX * 2;
  let bboxH = metrics.height + padY * 2;
  let scaleDown = 1;
  if (bboxW > availableW) {
    scaleDown = Math.max(0.25, availableW / bboxW);
    fontSize *= scaleDown;
    metrics = estimateLabelMetrics(text, fontSize);
    width = metrics.width * (tierName === "parent-region" ? 1.08 : 1);
    padX = fontSize * style.padXK;
    padY = fontSize * style.padYK;
    bboxW = width + padX * 2;
    bboxH = metrics.height + padY * 2;
  }
  return {
    text,
    fullText,
    fontSize,
    width,
    padX,
    padY,
    bboxW,
    bboxH,
    hasPill: style.pill,
    rawWidth: metrics.width,
    rawHeight: metrics.height,
  };
}

function resolveAnchorX(anchorX, width, align, mapWidth, margin) {
  const minX = margin;
  const maxX = mapWidth - margin;
  const maxStart = Math.max(minX, maxX - width);
  if (align === "start") {
    return { textAnchor: "start", anchorX: clamp(anchorX, minX, maxStart) };
  }
  if (align === "end") {
    const minEnd = Math.min(maxX, minX + width);
    return { textAnchor: "end", anchorX: clamp(anchorX, minEnd, maxX) };
  }
  if (anchorX - width / 2 < minX - EPS) {
    return { textAnchor: "start", anchorX: clamp(anchorX, minX, maxStart) };
  }
  if (anchorX + width / 2 > maxX + EPS) {
    const minEnd = Math.min(maxX, minX + width);
    return { textAnchor: "end", anchorX: clamp(anchorX, minEnd, maxX) };
  }
  return { textAnchor: "middle", anchorX: clamp(anchorX, minX, maxX) };
}

function positionCandidate(anchor, align, width, height, mapWidth, mapHeight, margin) {
  const resolved = resolveAnchorX(anchor.x, width, align, mapWidth, margin);
  const ta = resolved.textAnchor;
  const leftBox = resolved.anchorX - (ta === "start" ? 0 : ta === "end" ? width : width / 2);
  const topBox = anchor.y - height / 2;
  const box = clampLabelBoxToBounds(
    { x: leftBox, y: topBox, width, height, textAnchor: ta },
    mapWidth,
    mapHeight,
    margin,
  );
  const textAnchor = box.textAnchor;
  const anchorX =
    textAnchor === "start"
      ? box.x
      : textAnchor === "end"
        ? box.x + box.width
        : box.x + box.width / 2;
  return {
    x: anchorX,
    y: box.y + box.height / 2,
    textAnchor,
    bbox: { x: box.x, y: box.y, width: box.width, height: box.height },
  };
}

function positionRotatedCandidate(center, width, height, mapWidth, mapHeight, margin) {
  const minX = margin;
  const maxX = mapWidth - margin;
  const minY = margin;
  const maxY = mapHeight - margin;
  const maxCenterX = Math.max(minX, maxX - width) + width / 2;
  const maxCenterY = Math.max(minY, maxY - height) + height / 2;
  const cx = clamp(center.x, Math.min(maxX, minX + width / 2), Math.max(minX, maxCenterX));
  const cy = clamp(center.y, Math.min(maxY, minY + height / 2), Math.max(minY, maxCenterY));
  const x = clamp(cx - width / 2, minX, Math.max(minX, maxX - width));
  const y = clamp(cy - height / 2, minY, Math.max(minY, maxY - height));
  return {
    x: x + width / 2,
    y: y + height / 2,
    textAnchor: "middle",
    bbox: { x, y, width, height },
  };
}

function makeEvaluator(config) {
  const {
    placed,
    reserved,
    reservedPad,
    regionBox,
    basePoint,
    ownMarker,
    gap,
  } = config;
  return (position, order) => {
    let placedHits = 0;
    let placedArea = 0;
    for (const item of placed) {
      if (boxesOverlap(position.bbox, item.bbox, gap)) {
        placedHits += 1;
        placedArea += overlapArea(position.bbox, item.bbox);
      }
    }
    let reservedHits = 0;
    let reservedArea = 0;
    for (const box of reserved) {
      if (boxesOverlap(position.bbox, box, reservedPad)) {
        reservedHits += 1;
        reservedArea += overlapArea(position.bbox, box);
      }
    }
    const markerHits = ownMarker && boxesOverlap(position.bbox, ownMarker, 0) ? 1 : 0;
    let regionOutside = 0;
    let regionPenalty = 0;
    if (regionBox) {
      const inside = insideBox(position.bbox, regionBox, 3);
      if (!inside) {
        const covered = overlapArea(position.bbox, regionBox);
        regionOutside = Math.max(0, position.bbox.width * position.bbox.height - covered);
        regionPenalty = 1800;
      }
    }
    const distance = Math.hypot(position.x - basePoint.x, position.y - basePoint.y);
    const score =
      reservedHits * 1e9 +
      reservedArea * 200 +
      placedHits * 1e6 +
      placedArea * 40 +
      markerHits * 3500 +
      regionOutside * 0.7 +
      regionPenalty +
      distance * 0.16 +
      order * 0.9;
    return {
      position,
      score,
      order,
      placedHits,
      reservedHits,
      markerHits,
      hardCollisions: placedHits + reservedHits,
    };
  };
}

function pickBest(candidates, evaluator) {
  let best = null;
  let bestCollisionFree = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const scored = evaluator(candidates[i], i);
    if (best === null || scored.score < best.score) best = scored;
    if (
      scored.hardCollisions === 0 &&
      scored.markerHits === 0 &&
      (bestCollisionFree === null || scored.score < bestCollisionFree.score)
    ) {
      bestCollisionFree = scored;
    }
  }
  return { best, bestCollisionFree };
}

function buildPointCandidates(baseX, baseY, width, height, markerRadius, gap, opts = {}) {
  const alignOverride = opts.align;
  const radii = opts.factors ?? [1, 1.55, 2.25, 3.2];
  const out = [];
  for (let r = 0; r < radii.length; r += 1) {
    const f = radii[r];
    const d = f * (markerRadius + gap);
    const diag = d * 0.72;
    const list = [
      { x: baseX, y: baseY - d - height / 2, align: "middle" },
      { x: baseX, y: baseY + d + height / 2, align: "middle" },
      { x: baseX + d, y: baseY, align: "start" },
      { x: baseX - d, y: baseY, align: "end" },
      { x: baseX + diag, y: baseY - diag - height / 2, align: "start" },
      { x: baseX - diag, y: baseY - diag - height / 2, align: "end" },
      { x: baseX + diag, y: baseY + diag + height / 2, align: "start" },
      { x: baseX - diag, y: baseY + diag + height / 2, align: "end" },
    ];
    for (const c of list) out.push(alignOverride ? { ...c, align: alignOverride } : c);
  }
  return out;
}

function buildSpiralPositions(cx, cy, startRadius, angles = 16, rings = 6) {
  const out = [];
  for (let ring = 1; ring <= rings; ring += 1) {
    const radius = startRadius * ring;
    for (let i = 0; i < angles; i += 1) {
      const a = (Math.PI * 2 * i) / angles + ring * 0.17;
      out.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
    }
  }
  return out;
}

/**
 * 计算完整地图标签布局。
 *
 * 输入：{ mapWidth, mapHeight, viewZoom, layers, selected, hovered, reservedBoxes,
 *        characters, locations, regions, roads, barriers }
 * 输出：{ items, byKey, counts }；隐藏项也保留在 items/byKey 中并带 hidden: true。
 */
export function computeMapLabelLayout(input = {}) {
  const mapWidth = positiveOr(input?.mapWidth, 1000);
  const mapHeight = positiveOr(input?.mapHeight, 800);
  const viewZoom = clamp(finiteOr(input?.viewZoom, 1), 1, 8);
  const layers = normalizeMapLayerVisibility(input?.layers);
  const selected = input?.selected && typeof input.selected === "object" ? input.selected : null;
  const hovered = input?.hovered && typeof input.hovered === "object" ? input.hovered : null;
  const selectedKey =
    selected && selected.kind && selected.id !== undefined && selected.id !== null
      ? `${selected.kind}:${selected.id}`
      : null;
  const hoveredKey =
    hovered && hovered.kind && hovered.id !== undefined && hovered.id !== null
      ? `${hovered.kind}:${hovered.id}`
      : null;
  const isHighlighted = (kind, id) => {
    const key = `${kind}:${id}`;
    return key === selectedKey || key === hoveredKey;
  };

  const baseScale = Math.max(mapWidth, mapHeight) / 900 / Math.pow(Math.max(1, viewZoom), 0.72);
  const margin = Math.min(16, Math.max(8, Math.min(mapWidth, mapHeight) * 0.012));
  const reserved = normalizeReservedBoxes(input?.reservedBoxes);
  const reservedPad = Math.max(4, 5 * baseScale);
  const gap = Math.max(1.5, 2 * baseScale);
  const markerRadius = Math.max(6, 8 * baseScale);
  const characterRadius = Math.max(7, 9 * baseScale);

  const chars = Array.isArray(input?.characters) ? input.characters.filter((c) => c && typeof c === "object") : [];
  const locs = Array.isArray(input?.locations) ? input.locations.filter((l) => l && typeof l === "object") : [];
  const regs = Array.isArray(input?.regions) ? input.regions.filter((r) => r && typeof r === "object") : [];
  const roads = Array.isArray(input?.roads) ? input.roads.filter((r) => r && typeof r === "object") : [];
  const barriers = Array.isArray(input?.barriers) ? input.barriers.filter((b) => b && typeof b === "object") : [];

  const parentIds = new Set();
  for (const region of regs) {
    if (region.parentId !== undefined && region.parentId !== null && region.parentId !== "") {
      parentIds.add(String(region.parentId));
    }
  }
  const hasChildrenOf = (region) => parentIds.has(String(region.id));

  const tasks = [];
  for (const ch of chars) {
    const id = String(ch.cid ?? ch.id ?? "");
    const key = `character:${id}`;
    tasks.push({
      key,
      kind: "character",
      id,
      tierName: "character",
      entity: ch,
      highlighted: isHighlighted("character", id),
      priority: isHighlighted("character", id) ? 0 : 1,
      seq: tasks.length,
    });
  }
  for (const loc of locs) {
    const id = String(loc.id ?? "");
    const key = `location:${id}`;
    const highlighted = isHighlighted("location", id);
    tasks.push({
      key,
      kind: "location",
      id,
      tierName: "location",
      entity: loc,
      highlighted,
      priority: highlighted ? 0 : 2,
      seq: tasks.length,
    });
  }
  for (const region of regs) {
    const id = String(region.id ?? "");
    const key = `region:${id}`;
    const highlighted = isHighlighted("region", id);
    const parent = hasChildrenOf(region);
    tasks.push({
      key,
      kind: "region",
      id,
      tierName: parent ? "parent-region" : "leaf-region",
      entity: region,
      highlighted,
      isParent: parent,
      priority: highlighted ? 0 : parent ? 5 : 3,
      seq: tasks.length,
    });
  }
  for (const road of roads) {
    const id = String(road.id ?? "");
    const key = `road:${id}`;
    const highlighted = isHighlighted("road", id);
    tasks.push({
      key,
      kind: "road",
      id,
      tierName: "road",
      entity: road,
      highlighted,
      priority: highlighted ? 0 : 4,
      seq: tasks.length,
    });
  }
  for (const barrier of barriers) {
    const id = String(barrier.id ?? "");
    const key = `barrier:${id}`;
    const highlighted = isHighlighted("barrier", id);
    tasks.push({
      key,
      kind: "barrier",
      id,
      tierName: "barrier",
      entity: barrier,
      highlighted,
      priority: highlighted ? 0 : 4,
      seq: tasks.length,
    });
  }
  tasks.sort((a, b) => a.priority - b.priority || a.seq - b.seq);

  const placed = [];
  const results = new Map();

  function hiddenForTask(task) {
    if (task.highlighted) return false;
    if (task.entity.labelHidden === true) return true;
    if (task.kind === "location") return layers.locationLabels !== true;
    if (task.kind === "road") return layers.roadLabels !== true;
    if (task.kind === "barrier") return !(layers.barriers && layers.barrierLabels);
    if (task.kind === "region") {
      if (task.isParent) return !(layers.regionLabels && layers.parentRegionLabels);
      return layers.regionLabels !== true;
    }
    return false;
  }

  function baseFields(task, spec) {
    const style = TIER_STYLE[task.tierName];
    const opacity = task.highlighted ? style.highlightOpacity : style.opacity;
    return {
      key: task.key,
      kind: task.kind,
      id: task.id,
      textAnchor: "middle",
      text: spec.text,
      fullText: spec.fullText,
      fontSize: roundTo(spec.fontSize, 2),
      tier: task.tierName,
      opacity,
      angleDeg: 0,
      isWatermark: task.tierName === "parent-region",
      highlighted: task.highlighted,
      muted: !task.highlighted && task.kind === "road",
      hasPill: spec.hasPill,
      hidden: false,
      bbox: { x: 0, y: 0, width: 0, height: 0 },
      x: 0,
      y: 0,
    };
  }

  function hiddenPreview(task, spec, fallback) {
    const base = baseFields(task, spec);
    return {
      ...base,
      hidden: true,
      x: roundTo(fallback.x, 2),
      y: roundTo(fallback.y, 2),
      textAnchor: fallback.textAnchor ?? "middle",
      bbox: roundRect(fallback.bbox ?? { x: 0, y: 0, width: spec.bboxW, height: spec.bboxH }),
    };
  }

  function record(task, item) {
    results.set(task.key, item);
  }

  // 1) 角色标签
  for (const task of tasks.filter((t) => t.kind === "character")) {
    const ch = task.entity;
    const px = finiteOr(ch.x, mapWidth / 2);
    const py = finiteOr(ch.y, mapHeight / 2);
    const spec = buildTextSpec(ch, "character", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const basePoint = { x: px, y: py };
    const ownMarker = {
      x: px - characterRadius,
      y: py - characterRadius,
      width: characterRadius * 2,
      height: characterRadius * 2,
    };
    const candidateAnchors = [
      { x: px, y: py + characterRadius + gap + spec.bboxH / 2, align: "middle" },
      { x: px, y: py - characterRadius - gap - spec.bboxH / 2, align: "middle" },
      { x: px + characterRadius + gap, y: py, align: "start" },
      { x: px - characterRadius - gap, y: py, align: "end" },
      { x: px + (characterRadius + gap) * 0.8, y: py + (characterRadius + gap) * 0.8 + spec.bboxH / 2, align: "start" },
      { x: px - (characterRadius + gap) * 0.8, y: py + (characterRadius + gap) * 0.8 + spec.bboxH / 2, align: "end" },
      { x: px + (characterRadius + gap) * 0.8, y: py - (characterRadius + gap) * 0.8 - spec.bboxH / 2, align: "start" },
      { x: px - (characterRadius + gap) * 0.8, y: py - (characterRadius + gap) * 0.8 - spec.bboxH / 2, align: "end" },
    ];
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: null,
      basePoint,
      ownMarker: hidden ? null : ownMarker,
      gap,
    });
    const candidates = candidateAnchors.map((a) =>
      positionCandidate(a, a.align, spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin),
    );
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    if (!hidden && best && (best.hardCollisions > 0 || best.markerHits > 0)) {
      const step = Math.max(spec.bboxW * 0.55, spec.bboxH * 1.5, 18 * baseScale);
      const spiral = buildSpiralPositions(px, py, step).map((p) =>
        positionCandidate(p, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin),
      );
      const more = pickBest(spiral, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    if (hidden) {
      record(task, hiddenPreview(task, spec, chosen));
      continue;
    }
    const base = baseFields(task, spec);
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  // 2) 地点标签
  for (const task of tasks.filter((t) => t.kind === "location")) {
    const loc = task.entity;
    const px = finiteOr(loc.x, mapWidth / 2);
    const py = finiteOr(loc.y, mapHeight / 2);
    const spec = buildTextSpec(loc, "location", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const basePoint = { x: px, y: py };
    const ownMarker = {
      x: px - markerRadius,
      y: py - markerRadius,
      width: markerRadius * 2,
      height: markerRadius * 2,
    };
    const hasOffset =
      loc.labelOffset !== null &&
      loc.labelOffset !== undefined &&
      Number.isFinite(loc.labelOffset.x) &&
      Number.isFinite(loc.labelOffset.y);
    const explicitX = px + (hasOffset ? loc.labelOffset.x : 0);
    const explicitY = py + (hasOffset ? loc.labelOffset.y : 0);
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: null,
      basePoint,
      ownMarker: hidden || hasOffset ? null : ownMarker,
      gap,
    });
    const candidates = [];
    if (hasOffset) {
      const anchor = { x: explicitX, y: explicitY };
      candidates.push(positionCandidate(anchor, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
    } else {
      for (const c of buildPointCandidates(px, py, spec.bboxW, spec.bboxH, markerRadius, gap)) {
        candidates.push(positionCandidate(c, c.align, spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
      }
    }
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    if (!hidden && best && (best.hardCollisions > 0 || best.markerHits > 0)) {
      const step = Math.max(spec.bboxW * 0.55, spec.bboxH * 1.5, 18 * baseScale);
      const baseXToUse = hasOffset ? explicitX : px;
      const baseYToUse = hasOffset ? explicitY : py;
      const localNudge = hasOffset
        ? [
            { x: baseXToUse, y: baseYToUse - spec.bboxH * 1.15 },
            { x: baseXToUse, y: baseYToUse + spec.bboxH * 1.15 },
            { x: baseXToUse + spec.bboxW * 0.75, y: baseYToUse },
            { x: baseXToUse - spec.bboxW * 0.75, y: baseYToUse },
            { x: baseXToUse + spec.bboxW * 0.65, y: baseYToUse - spec.bboxH * 1.15 },
            { x: baseXToUse - spec.bboxW * 0.65, y: baseYToUse - spec.bboxH * 1.15 },
            { x: baseXToUse + spec.bboxW * 0.65, y: baseYToUse + spec.bboxH * 1.15 },
            { x: baseXToUse - spec.bboxW * 0.65, y: baseYToUse + spec.bboxH * 1.15 },
          ].map((p) => positionCandidate(p, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin))
        : [];
      const extended = [
        ...localNudge,
        ...buildSpiralPositions(baseXToUse, baseYToUse, step).map((p) =>
          positionCandidate(p, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin),
        ),
        ...buildSpiralPositions(baseXToUse, baseYToUse, step * 1.6, 16, 4).map((p) =>
          positionCandidate(p, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin),
        ),
      ];
      const more = pickBest(extended, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    if (hidden) {
      record(task, hiddenPreview(task, spec, chosen));
      continue;
    }
    const base = baseFields(task, spec);
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  // 3) 叶级区域标签
  for (const task of tasks.filter((t) => t.kind === "region" && !t.isParent)) {
    const region = task.entity;
    const { bounds, centroid } = regionBoundsAndCentroid(region);
    const fallbackPoint = bounds ? centroid : { x: finiteOr(region.x, mapWidth / 2), y: finiteOr(region.y, mapHeight / 2) };
    const regionBox = bounds
      ? { x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height }
      : null;
    const spec = buildTextSpec(region, "leaf-region", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const hasOffset =
      region.labelOffset !== null &&
      region.labelOffset !== undefined &&
      Number.isFinite(region.labelOffset.x) &&
      Number.isFinite(region.labelOffset.y);
    const explicitPoint = {
      x: fallbackPoint.x + (hasOffset ? region.labelOffset.x : 0),
      y: fallbackPoint.y + (hasOffset ? region.labelOffset.y : 0),
    };
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: hasOffset ? null : regionBox,
      basePoint: fallbackPoint,
      ownMarker: null,
      gap,
    });
    const candidates = [];
    if (hasOffset) {
      candidates.push(positionCandidate(explicitPoint, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
    } else {
      const b = bounds ?? {
        minX: fallbackPoint.x - 80,
        maxX: fallbackPoint.x + 80,
        minY: fallbackPoint.y - 80,
        maxY: fallbackPoint.y + 80,
        width: 160,
        height: 160,
      };
      const bcx = (b.minX + b.maxX) / 2;
      const bcy = (b.minY + b.maxY) / 2;
      const bw = Math.max(1, b.width);
      const bh = Math.max(1, b.height);
      const centers = [
        centroid,
        { x: bcx, y: bcy },
        { x: centroid.x, y: centroid.y - bh * 0.2 },
        { x: centroid.x, y: centroid.y + bh * 0.2 },
        { x: centroid.x - bw * 0.24, y: centroid.y },
        { x: centroid.x + bw * 0.24, y: centroid.y },
        { x: centroid.x - bw * 0.2, y: centroid.y - bh * 0.2 },
        { x: centroid.x + bw * 0.2, y: centroid.y - bh * 0.2 },
        { x: centroid.x - bw * 0.2, y: centroid.y + bh * 0.2 },
        { x: centroid.x + bw * 0.2, y: centroid.y + bh * 0.2 },
        { x: bcx, y: b.minY + bh * 0.24 },
        { x: bcx, y: b.maxY - bh * 0.24 },
        { x: b.minX + bw * 0.26, y: bcy },
        { x: b.maxX - bw * 0.26, y: bcy },
        { x: bcx, y: b.minY + bh * 0.38 },
        { x: bcx, y: b.maxY - bh * 0.38 },
      ];
      for (const c of centers) {
        candidates.push(positionCandidate(c, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
      }
    }
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    const hardIssue = () =>
      best && (best.hardCollisions > 0 || (regionBox && !insideBox(best.position.bbox, regionBox, 3)));
    if (!hidden && hardIssue()) {
      const b = bounds ?? {
        minX: fallbackPoint.x - 160,
        maxX: fallbackPoint.x + 160,
        minY: fallbackPoint.y - 160,
        maxY: fallbackPoint.y + 160,
        width: 320,
        height: 320,
      };
      const bcx = (b.minX + b.maxX) / 2;
      const bcy = (b.minY + b.maxY) / 2;
      const stepX = Math.max(b.width / 5, spec.bboxW * 0.82, 20 * baseScale);
      const stepY = Math.max(b.height / 4, spec.bboxH * 1.05, 16 * baseScale);
      const grid = [];
      for (let iy = -4; iy <= 4; iy += 1) {
        for (let ix = -4; ix <= 4; ix += 1) {
          if (ix === 0 && iy === 0) continue;
          grid.push({ x: bcx + ix * stepX, y: bcy + iy * stepY });
        }
      }
      const spiral = [
        ...buildSpiralPositions(fallbackPoint.x, fallbackPoint.y, Math.max(stepX, stepY), 16, 6),
        ...buildSpiralPositions(bcx, bcy, Math.max(stepX, stepY) * 1.5, 16, 5),
      ];
      const extended = [...grid, ...spiral].map((p) =>
        positionCandidate(p, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin),
      );
      const more = pickBest(extended, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    if (hidden) {
      record(task, hiddenPreview(task, spec, chosen));
      continue;
    }
    const base = baseFields(task, spec);
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  // 4) 道路标签
  for (const task of tasks.filter((t) => t.kind === "road")) {
    const road = task.entity;
    const points = cleanPoints(road.points);
    const mid = arcMidpoint(points);
    const spec = buildTextSpec(road, "road", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const angleDeg = mid.angleDeg;
    const rad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const rotW = Math.abs(cosA) * spec.bboxW + Math.abs(sinA) * spec.bboxH;
    const rotH = Math.abs(sinA) * spec.bboxW + Math.abs(cosA) * spec.bboxH;
    // 旋转后内容过宽时等比缩小字号
    let finalSpec = spec;
    const availW = Math.max(24, mapWidth - margin * 2);
    const availH = Math.max(24, mapHeight - margin * 2);
    if (rotW > availW || rotH > availH) {
      const factor = Math.min(availW / rotW, availH / rotH, 1) * 0.98;
      finalSpec = {
        ...spec,
        fontSize: spec.fontSize * factor,
        bboxW: spec.bboxW * factor,
        bboxH: spec.bboxH * factor,
        width: spec.width * factor,
      };
    }
    const finalRotW = Math.abs(cosA) * finalSpec.bboxW + Math.abs(sinA) * finalSpec.bboxH;
    const finalRotH = Math.abs(sinA) * finalSpec.bboxW + Math.abs(cosA) * finalSpec.bboxH;
    let normalX = -sinA;
    let normalY = cosA;
    if (!Number.isFinite(normalX) || !Number.isFinite(normalY) || (normalX === 0 && normalY === 0)) {
      normalX = 0;
      normalY = 1;
    }
    const normalOffset = finalSpec.fontSize * 0.95;
    const basePoint = { x: mid.x, y: mid.y };
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: null,
      basePoint,
      ownMarker: null,
      gap,
    });
    const makeRotated = (center, _order) =>
      positionRotatedCandidate(center, finalRotW, finalRotH, mapWidth, mapHeight, margin);
    const candidates = [];
    for (const side of [-1, 1]) {
      for (const factor of [1, 1.9]) {
        candidates.push(
          makeRotated({
            x: mid.x + normalX * side * normalOffset * factor,
            y: mid.y + normalY * side * normalOffset * factor,
          }),
        );
      }
    }
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    if (!hidden && best && best.hardCollisions > 0) {
      const step = Math.max(finalSpec.bboxW * 0.5, finalSpec.fontSize * 2.2, 18 * baseScale);
      const spiral = buildSpiralPositions(mid.x, mid.y, step, 16, 5).map((p) => makeRotated(p));
      const more = pickBest(spiral, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    const base = baseFields(task, finalSpec);
    base.angleDeg = roundTo(angleDeg, 2);
    if (hidden) {
      record(task, {
        ...hiddenPreview(task, finalSpec, chosen),
        angleDeg: base.angleDeg,
      });
      continue;
    }
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  // 4.5) 不可通行线标签（沿折线中点摆放，优先级略低于地点与叶区域）
  for (const task of tasks.filter((t) => t.kind === "barrier")) {
    const barrier = task.entity;
    const points = cleanPoints(barrier.points);
    const mid = arcMidpoint(points);
    const spec = buildTextSpec(barrier, "barrier", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const angleDeg = mid.angleDeg;
    const rad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const rotW = Math.abs(cosA) * spec.bboxW + Math.abs(sinA) * spec.bboxH;
    const rotH = Math.abs(sinA) * spec.bboxW + Math.abs(cosA) * spec.bboxH;
    let finalSpec = spec;
    const availW = Math.max(24, mapWidth - margin * 2);
    const availH = Math.max(24, mapHeight - margin * 2);
    if (rotW > availW || rotH > availH) {
      const factor = Math.min(availW / rotW, availH / rotH, 1) * 0.98;
      finalSpec = {
        ...spec,
        fontSize: spec.fontSize * factor,
        bboxW: spec.bboxW * factor,
        bboxH: spec.bboxH * factor,
        width: spec.width * factor,
      };
    }
    const finalRotW = Math.abs(cosA) * finalSpec.bboxW + Math.abs(sinA) * finalSpec.bboxH;
    const finalRotH = Math.abs(sinA) * finalSpec.bboxW + Math.abs(cosA) * finalSpec.bboxH;
    let normalX = -sinA;
    let normalY = cosA;
    if (!Number.isFinite(normalX) || !Number.isFinite(normalY) || (normalX === 0 && normalY === 0)) {
      normalX = 0;
      normalY = 1;
    }
    const hasOffset =
      barrier.labelOffset !== null &&
      barrier.labelOffset !== undefined &&
      Number.isFinite(barrier.labelOffset.x) &&
      Number.isFinite(barrier.labelOffset.y);
    const anchorCenter = {
      x: mid.x + (hasOffset ? barrier.labelOffset.x : 0),
      y: mid.y + (hasOffset ? barrier.labelOffset.y : 0),
    };
    const normalOffset = finalSpec.fontSize * 0.95;
    const basePoint = { x: anchorCenter.x, y: anchorCenter.y };
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: null,
      basePoint,
      ownMarker: null,
      gap,
    });
    const makeRotated = (center) =>
      positionRotatedCandidate(center, finalRotW, finalRotH, mapWidth, mapHeight, margin);
    const candidates = [];
    if (hasOffset) {
      candidates.push(makeRotated(anchorCenter));
    } else {
      for (const side of [-1, 1]) {
        for (const factor of [1, 1.9]) {
          candidates.push(
            makeRotated({
              x: mid.x + normalX * side * normalOffset * factor,
              y: mid.y + normalY * side * normalOffset * factor,
            }),
          );
        }
      }
    }
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    if (!hidden && !hasOffset && best && best.hardCollisions > 0) {
      const step = Math.max(finalSpec.bboxW * 0.5, finalSpec.fontSize * 2.2, 18 * baseScale);
      const spiral = buildSpiralPositions(mid.x, mid.y, step, 16, 5).map((p) => makeRotated(p));
      const more = pickBest(spiral, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    const base = baseFields(task, finalSpec);
    base.angleDeg = roundTo(angleDeg, 2);
    if (hidden) {
      record(task, {
        ...hiddenPreview(task, finalSpec, chosen),
        angleDeg: base.angleDeg,
      });
      continue;
    }
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  // 5) 父级大区域水印
  for (const task of tasks.filter((t) => t.kind === "region" && t.isParent)) {
    const region = task.entity;
    const { bounds, centroid } = regionBoundsAndCentroid(region);
    const fallbackPoint = bounds ? centroid : { x: finiteOr(region.x, mapWidth / 2), y: finiteOr(region.y, mapHeight / 2) };
    const regionBox = bounds
      ? { x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height }
      : null;
    const spec = buildTextSpec(region, "parent-region", {
      baseScale,
      highlighted: task.highlighted,
      layers,
      margin,
      mapWidth,
    });
    const hidden = hiddenForTask(task);
    const hasOffset =
      region.labelOffset !== null &&
      region.labelOffset !== undefined &&
      Number.isFinite(region.labelOffset.x) &&
      Number.isFinite(region.labelOffset.y);
    const explicitPoint = {
      x: fallbackPoint.x + (hasOffset ? region.labelOffset.x : 0),
      y: fallbackPoint.y + (hasOffset ? region.labelOffset.y : 0),
    };
    const evaluator = makeEvaluator({
      placed: hidden ? [] : placed,
      reserved,
      reservedPad,
      regionBox: hasOffset ? null : regionBox,
      basePoint: fallbackPoint,
      ownMarker: null,
      gap,
    });
    const candidates = [];
    const b = bounds ?? {
      minX: fallbackPoint.x - 200,
      maxX: fallbackPoint.x + 200,
      minY: fallbackPoint.y - 150,
      maxY: fallbackPoint.y + 150,
      width: 400,
      height: 300,
    };
    if (hasOffset) {
      candidates.push(positionCandidate(explicitPoint, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
    }
    candidates.push(positionCandidate(fallbackPoint, "middle", spec.bboxW, spec.bboxH, mapWidth, mapHeight, margin));
    const fractions = [
      [0.5, 0.5],
      [0.5, 0.24],
      [0.5, 0.76],
      [0.24, 0.5],
      [0.76, 0.5],
      [0.26, 0.26],
      [0.74, 0.26],
      [0.26, 0.74],
      [0.74, 0.74],
      [0.5, 0.36],
      [0.5, 0.64],
      [0.36, 0.5],
      [0.64, 0.5],
    ];
    for (const [fx, fy] of fractions) {
      if (hasOffset && fx === 0.5 && fy === 0.5) continue;
      candidates.push(
        positionCandidate(
          { x: b.minX + b.width * fx, y: b.minY + b.height * fy },
          "middle",
          spec.bboxW,
          spec.bboxH,
          mapWidth,
          mapHeight,
          margin,
        ),
      );
    }
    // 中心点与质心可能不同，额外覆盖中心点
    candidates.push(
      positionCandidate(
        { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 },
        "middle",
        spec.bboxW,
        spec.bboxH,
        mapWidth,
        mapHeight,
        margin,
      ),
    );
    let { best, bestCollisionFree } = pickBest(candidates, evaluator);
    if (!hidden && best && best.hardCollisions > 0) {
      const step = Math.max(b.width / 7, b.height / 5, spec.bboxW * 0.65, 24 * baseScale);
      const extended = [];
      for (let iy = -4; iy <= 4; iy += 1) {
        for (let ix = -4; ix <= 4; ix += 1) {
          if (ix === 0 && iy === 0) continue;
          extended.push(
            positionCandidate(
              {
                x: (b.minX + b.maxX) / 2 + ix * step,
                y: (b.minY + b.maxY) / 2 + iy * step,
              },
              "middle",
              spec.bboxW,
              spec.bboxH,
              mapWidth,
              mapHeight,
              margin,
            ),
          );
        }
      }
      const more = pickBest(extended, evaluator);
      if (more.bestCollisionFree) bestCollisionFree = more.bestCollisionFree;
      if (more.best && (!best || more.best.score < best.score)) best = more.best;
      if (bestCollisionFree && bestCollisionFree.score < best.score) best = bestCollisionFree;
    }
    const chosen = (bestCollisionFree ?? best).position;
    if (hidden) {
      record(task, hiddenPreview(task, spec, chosen));
      continue;
    }
    const base = baseFields(task, spec);
    const item = {
      ...base,
      x: roundTo(chosen.x, 2),
      y: roundTo(chosen.y, 2),
      textAnchor: chosen.textAnchor,
      bbox: roundRect(chosen.bbox),
    };
    record(task, item);
    placed.push({ bbox: chosen.bbox, key: task.key });
  }

  const items = tasks.map((task) => results.get(task.key)).filter(Boolean);
  const byKey = {};
  for (const item of items) byKey[item.key] = item;
  Object.defineProperty(byKey, "get", {
    value: (key) => byKey[key],
    enumerable: false,
  });
  Object.defineProperty(byKey, "has", {
    value: (key) => Object.hasOwn(byKey, key),
    enumerable: false,
  });

  const visibleItems = items.filter((item) => !item.hidden);
  const counts = {
    total: items.length,
    visible: visibleItems.length,
    hidden: items.length - visibleItems.length,
    highlighted: items.filter((item) => item.highlighted).length,
    parentRegion: visibleItems.filter((item) => item.tier === "parent-region").length,
    leafRegion: visibleItems.filter((item) => item.tier === "leaf-region").length,
    location: visibleItems.filter((item) => item.kind === "location").length,
    road: visibleItems.filter((item) => item.kind === "road").length,
    barrier: visibleItems.filter((item) => item.kind === "barrier").length,
    character: visibleItems.filter((item) => item.kind === "character").length,
  };

  return { items, byKey, counts };
}
