/**
 * 坐标地图编辑器纯逻辑数据模型与几何辅助（零 DOM、零网络）。
 *
 * 管理多地图（含父子层级、寻路模式、相遇距离）、分级区域、道路折线、地点
 * （含通行规则、动态 level/移速规则与所需能力）、路径绑定与旅途全局配置的编辑草稿、
 * 脏态快照、防成环查询、客户端校验与严格序列化。
 */

import {
  findRegionOverlaps,
  isPointInRegion,
  polygonArea,
  regionArea,
  regionPolygonsOf,
} from "./map-geometry.js";
import { computeAutoBindCandidates, resolveRoadPoints } from "./map-topology.js";

export { findRegionOverlaps, isPointInRegion, polygonArea, regionArea, regionPolygonsOf };

export const DEFAULT_MAP_BINDINGS = Object.freeze({
  coordsPath: "location.coords",
  mapIdPath: "location.map_id",
  xPath: "location.x",
  yPath: "location.y",
  regionPath: "location.region",
  levelPath: "location.level",
});

export const DEFAULT_TRAVEL_CONFIG = Object.freeze({
  speedExpr: "",
  distanceUnit: null,
  speedUnit: "m/min",
  baseSpeed: 60,
  groupSpeedMode: "min",
  roadSnapMaxDistance: null,
  peacefulWake: Object.freeze({
    enabled: false,
    probability: 0,
    maxWakesPerTrip: 2,
  }),
});

const MAP_ASSET_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const VALID_MAP_KINDS = new Set(["world", "submap", "scene"]);
const VALID_ROUTING_MODES = new Set(["straight", "road"]);
const VALID_GROUP_SPEED_MODES = new Set(["min", "avg", "max"]);
export const VALID_DISTANCE_UNITS = new Set(["cm", "m", "km"]);
export const DISTANCE_UNIT_METERS = Object.freeze({ cm: 0.01, m: 1, km: 1000 });
export const VALID_SPEED_UNITS = new Set(["km/h", "m/min", "m/s", "km/min"]);
const GEOM_EPS = 1e-9;

function cloneJson(value) {
  return structuredClone(value);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

function cloneTravelConfig(cfg) {
  return {
    speedExpr: typeof cfg?.speedExpr === "string" ? cfg.speedExpr : "",
    distanceUnit: VALID_DISTANCE_UNITS.has(cfg?.distanceUnit) ? cfg.distanceUnit : null,
    speedUnit: VALID_SPEED_UNITS.has(cfg?.speedUnit) ? cfg.speedUnit : null,
    baseSpeed: typeof cfg?.baseSpeed === "number" ? cfg.baseSpeed : Number(cfg?.baseSpeed ?? DEFAULT_TRAVEL_CONFIG.baseSpeed),
    groupSpeedMode: VALID_GROUP_SPEED_MODES.has(cfg?.groupSpeedMode) ? cfg.groupSpeedMode : "min",
    roadSnapMaxDistance:
      cfg?.roadSnapMaxDistance !== undefined && cfg?.roadSnapMaxDistance !== null
        ? Number(cfg.roadSnapMaxDistance)
        : null,
    peacefulWake: {
      enabled: cfg?.peacefulWake?.enabled === true,
      probability:
        cfg?.peacefulWake?.probability !== undefined && cfg?.peacefulWake?.probability !== null
          ? Number(cfg.peacefulWake.probability)
          : 0,
      maxWakesPerTrip:
        cfg?.peacefulWake?.maxWakesPerTrip !== undefined && cfg?.peacefulWake?.maxWakesPerTrip !== null
          ? Number(cfg.peacefulWake.maxWakesPerTrip)
          : 2,
    },
  };
}

/** 校验底图文件名安全性（禁止路径分隔符、..、控制字符及非白名单扩展名）。 */
export function isSafeMapAssetFilename(filename) {
  if (typeof filename !== "string" || filename.length === 0) return false;
  if (filename === "." || filename === ".." || filename.includes("..")) return false;
  if (filename.includes("/") || filename.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(filename)) return false;
  if (filename.trim() !== filename) return false;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = filename.slice(dot).toLowerCase();
  return MAP_ASSET_EXTS.has(ext);
}

/** 根据起点与宽高生成 4 顶点矩形多边形（自动归一负宽高）。 */
export function makeRectPolygon(x, y, w, h) {
  const x0 = Math.min(x, x + w);
  const y0 = Math.min(y, y + h);
  const x1 = Math.max(x, x + w);
  const y1 = Math.max(y, y + h);
  return [
    { x: roundCoord(x0), y: roundCoord(y0) },
    { x: roundCoord(x1), y: roundCoord(y0) },
    { x: roundCoord(x1), y: roundCoord(y1) },
    { x: roundCoord(x0), y: roundCoord(y1) },
  ];
}

/** 多边形顶点数组 → SVG points 属性字符串。 */
export function polygonToSvgPoints(polygon) {
  if (!Array.isArray(polygon)) return "";
  return polygon
    .filter((pt) => isPlainObject(pt) && isFiniteNumber(pt.x) && isFiniteNumber(pt.y))
    .map((pt) => `${pt.x},${pt.y}`)
    .join(" ");
}

/** 折线顶点数组 → SVG points 属性字符串。 */
export function polylineToSvgPoints(points) {
  return polygonToSvgPoints(points);
}

/** 计算折线沿弧长的几何中点（用于道路标签定位）。 */
export function polylineMidpoint(points) {
  if (!Array.isArray(points) || points.length === 0) return { x: 0, y: 0 };
  const valid = points.filter((pt) => isPlainObject(pt) && isFiniteNumber(pt.x) && isFiniteNumber(pt.y));
  if (valid.length === 0) return { x: 0, y: 0 };
  if (valid.length === 1) return { x: valid[0].x, y: valid[0].y };
  let total = 0;
  const segLens = [];
  for (let i = 0; i < valid.length - 1; i += 1) {
    const len = Math.hypot(valid[i + 1].x - valid[i].x, valid[i + 1].y - valid[i].y);
    segLens.push(len);
    total += len;
  }
  if (total <= GEOM_EPS) return { x: valid[0].x, y: valid[0].y };
  const half = total * 0.5;
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const len = segLens[i];
    if (acc + len >= half) {
      const t = len <= GEOM_EPS ? 0 : (half - acc) / len;
      return {
        x: valid[i].x + (valid[i + 1].x - valid[i].x) * t,
        y: valid[i].y + (valid[i + 1].y - valid[i].y) * t,
      };
    }
    acc += len;
  }
  const last = valid[valid.length - 1];
  return { x: last.x, y: last.y };
}

/** 计算多边形质心（退化多边形回退顶点均值），用于区域标签居中定位。 */
export function polygonCentroid(polygon) {
  if (!Array.isArray(polygon) || polygon.length === 0) return { x: 0, y: 0 };
  if (polygon.length < 3) {
    let sx = 0;
    let sy = 0;
    for (const pt of polygon) {
      sx += pt.x;
      sy += pt.y;
    }
    return { x: sx / polygon.length, y: sy / polygon.length };
  }
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pj = polygon[j];
    const pi = polygon[i];
    const cross = pj.x * pi.y - pi.x * pj.y;
    twiceArea += cross;
    cx += (pj.x + pi.x) * cross;
    cy += (pj.y + pi.y) * cross;
  }
  if (Math.abs(twiceArea) <= GEOM_EPS) {
    let sx = 0;
    let sy = 0;
    for (const pt of polygon) {
      sx += pt.x;
      sy += pt.y;
    }
    return { x: sx / polygon.length, y: sy / polygon.length };
  }
  return { x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) };
}

function isPointOnSegment(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= GEOM_EPS * GEOM_EPS) {
    return Math.hypot(point.x - a.x, point.y - a.y) <= GEOM_EPS;
  }
  const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq;
  if (t < -GEOM_EPS || t > 1 + GEOM_EPS) return false;
  const clamped = Math.max(0, Math.min(1, t));
  const projX = a.x + clamped * dx;
  const projY = a.y + clamped * dy;
  return Math.hypot(point.x - projX, point.y - projY) <= GEOM_EPS;
}

/** 射线法 + 边界段判定：内部、边上、顶点均判为包含。 */
export function isPointInPolygon(point, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (isPointOnSegment(point, polygon[j], polygon[i])) return true;
  }
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 返回区域从根到自身的层级链（防成环）。 */
export function regionChain(map, regionId) {
  if (!map || !Array.isArray(map.regions) || !regionId) return [];
  const byId = new Map();
  for (const r of map.regions) byId.set(r.id, r);
  const chain = [];
  const seen = new Set();
  let curr = byId.get(regionId);
  while (curr !== undefined) {
    if (seen.has(curr.id)) break;
    seen.add(curr.id);
    chain.push(curr);
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/** 区域深度（顶层 = 0，子区域 = 1，不存在 = -1）。 */
export function regionDepth(map, regionId) {
  const chain = regionChain(map, regionId);
  return chain.length === 0 ? -1 : chain.length - 1;
}

/** 返回自身及全部后代区域 ID 集合（用于父区域下拉防成环排除）。 */
export function getDescendantRegionIds(map, regionId) {
  const result = new Set();
  if (!map || !Array.isArray(map.regions) || !regionId) return result;
  result.add(regionId);
  const childrenByParent = new Map();
  for (const r of map.regions) {
    if (!r.parentId) continue;
    let bucket = childrenByParent.get(r.parentId);
    if (!bucket) {
      bucket = [];
      childrenByParent.set(r.parentId, bucket);
    }
    bucket.push(r.id);
  }
  const queue = [regionId];
  while (queue.length > 0) {
    const curr = queue.shift();
    const kids = childrenByParent.get(curr);
    if (!kids) continue;
    for (const kid of kids) {
      if (result.has(kid)) continue;
      result.add(kid);
      queue.push(kid);
    }
  }
  return result;
}

/** 返回自身及全部后代地图 ID 集合（用于父地图下拉防成环排除）。 */
export function getDescendantMapIds(maps, mapId) {
  const result = new Set();
  if (!Array.isArray(maps) || !mapId) return result;
  result.add(mapId);
  const childrenByParent = new Map();
  for (const m of maps) {
    if (!m?.parentMapId) continue;
    let bucket = childrenByParent.get(m.parentMapId);
    if (!bucket) {
      bucket = [];
      childrenByParent.set(m.parentMapId, bucket);
    }
    bucket.push(m.id);
  }
  const queue = [mapId];
  while (queue.length > 0) {
    const curr = queue.shift();
    const kids = childrenByParent.get(curr);
    if (!kids) continue;
    for (const kid of kids) {
      if (result.has(kid)) continue;
      result.add(kid);
      queue.push(kid);
    }
  }
  return result;
}

/** 返回包含该点的全部区域（深度降序 → 面积升序 → ID 升序）。 */
export function findContainingRegions(map, point) {
  if (!map || !Array.isArray(map.regions)) return [];
  const matched = map.regions.filter((region) => isPointInRegion(point, region));
  const depthCache = new Map();
  const areaCache = new Map();
  for (const region of matched) {
    depthCache.set(region.id, regionDepth(map, region.id));
    areaCache.set(region.id, regionArea(region));
  }
  return matched.sort((a, b) => {
    const depthDiff = (depthCache.get(b.id) ?? 0) - (depthCache.get(a.id) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    const areaDiff = (areaCache.get(a.id) ?? 0) - (areaCache.get(b.id) ?? 0);
    if (areaDiff !== 0) return areaDiff;
    return String(a.id).localeCompare(String(b.id));
  });
}

/** 实时计算地点显示的有效 level 与父级区域链。 */
export function computeClientRegionLevelPreview(map, loc) {
  if (!map || !loc) {
    return { level: null, inherited: false, regionChain: [], chainText: "", source: "none" };
  }
  let chain = [];
  if (loc.regionId !== undefined && loc.regionId !== null && loc.regionId !== "") {
    chain = regionChain(map, loc.regionId);
  } else if (isFiniteNumber(loc.x) && isFiniteNumber(loc.y)) {
    const containing = findContainingRegions(map, { x: loc.x, y: loc.y });
    if (containing.length > 0) chain = regionChain(map, containing[0].id);
  }
  const innermostLevel =
    chain.length > 0 && isFiniteNumber(chain[chain.length - 1].level)
      ? chain[chain.length - 1].level
      : null;
  const hasExplicit = isFiniteNumber(loc.level);
  const level = hasExplicit ? loc.level : innermostLevel;
  const source = hasExplicit ? "explicit" : innermostLevel !== null ? "inherited" : "none";
  const chainText = chain.map((r) => r.name).join(" › ");
  return {
    level,
    inherited: source === "inherited",
    regionChain: chain,
    chainText,
    source,
  };
}

function normalizeTagList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => isPlainObject(t))
    .map((t) => ({
      name: typeof t.name === "string" ? t.name : "",
      level: typeof t.level === "number" ? t.level : Number(t.level),
    }));
}

function normalizeLevelRules(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => isPlainObject(r))
    .map((r) => ({
      when: typeof r.when === "string" ? r.when : "",
      level: typeof r.level === "number" ? r.level : Number(r.level),
    }));
}

function normalizeSpeedFactorRules(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => isPlainObject(r))
    .map((r) => ({
      when: typeof r.when === "string" ? r.when : "",
      speedFactor: typeof r.speedFactor === "number" ? r.speedFactor : Number(r.speedFactor),
    }));
}

function normalizeRequiredAbilities(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((name) => (typeof name === "string" ? name : String(name ?? "")));
}

function normalizeOptionalNumber(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  return typeof raw === "number" ? raw : Number(raw);
}

function normalizeLabelOffset(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (!isPlainObject(raw)) return undefined;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) return undefined;
  return { x: raw.x, y: raw.y };
}

function normalizeLabelHidden(raw) {
  return raw === true;
}

function applyLabelPatch(entity, patch) {
  if (Object.hasOwn(patch, "labelOffset")) {
    entity.labelOffset = patch.labelOffset === null ? undefined : normalizeLabelOffset(patch.labelOffset);
  }
  if (Object.hasOwn(patch, "labelHidden")) {
    entity.labelHidden = normalizeLabelHidden(patch.labelHidden);
  }
}

function validateLabelFields(entity, label, errors) {
  if (entity.labelOffset !== undefined) {
    if (
      !isPlainObject(entity.labelOffset) ||
      !isFiniteNumber(entity.labelOffset.x) ||
      !isFiniteNumber(entity.labelOffset.y)
    ) {
      errors.push(`${label} 的标签偏移 labelOffset 坐标必须为有限数`);
    }
  }
  if (entity.labelHidden !== undefined && typeof entity.labelHidden !== "boolean") {
    errors.push(`${label} 的 labelHidden 必须为布尔值`);
  }
}

function normalizeBindings(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    coordsPath: typeof src.coordsPath === "string" && src.coordsPath.trim() !== "" ? src.coordsPath : DEFAULT_MAP_BINDINGS.coordsPath,
    mapIdPath: typeof src.mapIdPath === "string" && src.mapIdPath.trim() !== "" ? src.mapIdPath : DEFAULT_MAP_BINDINGS.mapIdPath,
    xPath: typeof src.xPath === "string" && src.xPath.trim() !== "" ? src.xPath : DEFAULT_MAP_BINDINGS.xPath,
    yPath: typeof src.yPath === "string" && src.yPath.trim() !== "" ? src.yPath : DEFAULT_MAP_BINDINGS.yPath,
    regionPath: typeof src.regionPath === "string" && src.regionPath.trim() !== "" ? src.regionPath : DEFAULT_MAP_BINDINGS.regionPath,
    levelPath: typeof src.levelPath === "string" && src.levelPath.trim() !== "" ? src.levelPath : DEFAULT_MAP_BINDINGS.levelPath,
  };
}

function normalizeTravelConfig(raw) {
  if (!isPlainObject(raw)) {
    return cloneTravelConfig(DEFAULT_TRAVEL_CONFIG);
  }
  const hasSnap = raw.roadSnapMaxDistance !== undefined && raw.roadSnapMaxDistance !== null && raw.roadSnapMaxDistance !== "";
  const pw = isPlainObject(raw.peacefulWake) ? raw.peacefulWake : {};
  return {
    speedExpr: typeof raw.speedExpr === "string" ? raw.speedExpr : "",
    distanceUnit: VALID_DISTANCE_UNITS.has(raw.distanceUnit) ? raw.distanceUnit : null,
    speedUnit: VALID_SPEED_UNITS.has(raw.speedUnit) ? raw.speedUnit : null,
    baseSpeed: raw.baseSpeed !== undefined && raw.baseSpeed !== null && raw.baseSpeed !== ""
      ? (typeof raw.baseSpeed === "number" ? raw.baseSpeed : Number(raw.baseSpeed))
      : DEFAULT_TRAVEL_CONFIG.baseSpeed,
    groupSpeedMode: VALID_GROUP_SPEED_MODES.has(raw.groupSpeedMode) ? raw.groupSpeedMode : "min",
    roadSnapMaxDistance: hasSnap
      ? (typeof raw.roadSnapMaxDistance === "number" ? raw.roadSnapMaxDistance : Number(raw.roadSnapMaxDistance))
      : null,
    peacefulWake: {
      enabled: pw.enabled === true,
      probability: pw.probability !== undefined && pw.probability !== null && pw.probability !== ""
        ? (typeof pw.probability === "number" ? pw.probability : Number(pw.probability))
        : 0,
      maxWakesPerTrip: pw.maxWakesPerTrip !== undefined && pw.maxWakesPerTrip !== null && pw.maxWakesPerTrip !== ""
        ? (typeof pw.maxWakesPerTrip === "number" ? pw.maxWakesPerTrip : Number(pw.maxWakesPerTrip))
        : 2,
    },
  };
}

function normalizePolygon(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((pt) => isPlainObject(pt))
    .map((pt) => ({
      x: typeof pt.x === "number" ? pt.x : Number(pt.x),
      y: typeof pt.y === "number" ? pt.y : Number(pt.y),
    }));
}

function normalizeExtraPolygons(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((poly) => Array.isArray(poly))
    .map((poly) => normalizePolygon(poly));
}

function normalizeSegmentFactors(raw) {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((v) => (typeof v === "number" ? v : Number(v)));
}

function normalizeScale(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (!isPlainObject(raw)) {
    return { unitsPerPixel: Number.NaN, unit: undefined };
  }
  return {
    unitsPerPixel:
      typeof raw.unitsPerPixel === "number" ? raw.unitsPerPixel : Number(raw.unitsPerPixel),
    unit: raw.unit,
  };
}

function normalizeRegion(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    parentId: typeof raw?.parentId === "string" && raw.parentId !== "" ? raw.parentId : null,
    polygon: normalizePolygon(raw?.polygon),
    extraPolygons: normalizeExtraPolygons(raw?.extraPolygons),
    level: typeof raw?.level === "number" ? raw.level : Number(raw?.level ?? 1),
    levelRules: normalizeLevelRules(raw?.levelRules),
    passable: typeof raw?.passable === "boolean" ? raw.passable : undefined,
    passableWhen: typeof raw?.passableWhen === "string" ? raw.passableWhen : "",
    requiredAbilities: normalizeRequiredAbilities(raw?.requiredAbilities),
    speedFactor: normalizeOptionalNumber(raw?.speedFactor),
    speedFactorRules: normalizeSpeedFactorRules(raw?.speedFactorRules),
    labelOffset: normalizeLabelOffset(raw?.labelOffset),
    labelHidden: normalizeLabelHidden(raw?.labelHidden),
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeLocation(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    x: typeof raw?.x === "number" ? raw.x : Number(raw?.x ?? 0),
    y: typeof raw?.y === "number" ? raw.y : Number(raw?.y ?? 0),
    regionId: typeof raw?.regionId === "string" && raw.regionId !== "" ? raw.regionId : null,
    level: normalizeOptionalNumber(raw?.level),
    levelRules: normalizeLevelRules(raw?.levelRules),
    passable: typeof raw?.passable === "boolean" ? raw.passable : undefined,
    passableWhen: typeof raw?.passableWhen === "string" ? raw.passableWhen : "",
    requiredAbilities: normalizeRequiredAbilities(raw?.requiredAbilities),
    speedFactor: normalizeOptionalNumber(raw?.speedFactor),
    speedFactorRules: normalizeSpeedFactorRules(raw?.speedFactorRules),
    labelOffset: normalizeLabelOffset(raw?.labelOffset),
    labelHidden: normalizeLabelHidden(raw?.labelHidden),
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeJunction(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    x:
      typeof raw?.x === "number"
        ? raw.x
        : raw?.x === undefined || raw?.x === null
          ? 0
          : Number(raw.x),
    y:
      typeof raw?.y === "number"
        ? raw.y
        : raw?.y === undefined || raw?.y === null
          ? 0
          : Number(raw.y),
  };
}

function normalizePointRefs(raw) {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((ref) => {
    if (ref === null || ref === undefined) return null;
    if (!isPlainObject(ref)) return null;
    return {
      kind: typeof ref.kind === "string" ? ref.kind : "",
      id: typeof ref.id === "string" ? ref.id : "",
    };
  });
}

function normalizeRoad(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    points: normalizePolygon(raw?.points),
    pointRefs: normalizePointRefs(raw?.pointRefs),
    bidirectional: raw?.bidirectional === false ? false : true,
    level: normalizeOptionalNumber(raw?.level),
    levelRules: normalizeLevelRules(raw?.levelRules),
    speedFactor: normalizeOptionalNumber(raw?.speedFactor),
    segmentFactors: normalizeSegmentFactors(raw?.segmentFactors),
    speedFactorRules: normalizeSpeedFactorRules(raw?.speedFactorRules),
    labelOffset: normalizeLabelOffset(raw?.labelOffset),
    labelHidden: normalizeLabelHidden(raw?.labelHidden),
    passable: typeof raw?.passable === "boolean" ? raw.passable : undefined,
    passableWhen: typeof raw?.passableWhen === "string" ? raw.passableWhen : "",
    requiredAbilities: normalizeRequiredAbilities(raw?.requiredAbilities),
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeBarrier(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    points: normalizePolygon(raw?.points),
    passable: raw?.passable === true,
    passableWhen: typeof raw?.passableWhen === "string" ? raw.passableWhen : "",
    requiredAbilities: normalizeRequiredAbilities(raw?.requiredAbilities),
    labelOffset: normalizeLabelOffset(raw?.labelOffset),
    labelHidden: normalizeLabelHidden(raw?.labelHidden),
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeMap(raw) {
  const kind = VALID_MAP_KINDS.has(raw?.kind) ? raw.kind : undefined;
  const routingMode = VALID_ROUTING_MODES.has(raw?.routingMode) ? raw.routingMode : "straight";
  const hasEncounter =
    raw?.encounterDistance !== undefined && raw?.encounterDistance !== null && raw?.encounterDistance !== "";
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    width: typeof raw?.width === "number" ? raw.width : Number(raw?.width ?? 1000),
    height: typeof raw?.height === "number" ? raw.height : Number(raw?.height ?? 800),
    background: typeof raw?.background === "string" && raw.background !== "" ? raw.background : null,
    kind,
    parentMapId: typeof raw?.parentMapId === "string" && raw.parentMapId !== "" ? raw.parentMapId : null,
    parentLocationId:
      typeof raw?.parentLocationId === "string" && raw.parentLocationId !== "" ? raw.parentLocationId : null,
    routingMode,
    encounterDistance: hasEncounter
      ? (typeof raw.encounterDistance === "number" ? raw.encounterDistance : Number(raw.encounterDistance))
      : null,
    scale: normalizeScale(raw?.scale),
    roads: Array.isArray(raw?.roads) ? raw.roads.map(normalizeRoad) : [],
    barriers: Array.isArray(raw?.barriers) ? raw.barriers.map(normalizeBarrier) : [],
    junctions: Array.isArray(raw?.junctions) ? raw.junctions.map(normalizeJunction) : [],
    regions: Array.isArray(raw?.regions) ? raw.regions.map(normalizeRegion) : [],
    locations: Array.isArray(raw?.locations) ? raw.locations.map(normalizeLocation) : [],
  };
}

function nextUniqueId(existingSet, prefix) {
  let index = 1;
  while (existingSet.has(`${prefix}_${index}`)) index += 1;
  return `${prefix}_${index}`;
}

function applyDynamicEntityPatch(entity, patch) {
  if (Object.hasOwn(patch, "passable")) {
    entity.passable = typeof patch.passable === "boolean" ? patch.passable : undefined;
  }
  if (Object.hasOwn(patch, "passableWhen")) {
    entity.passableWhen = typeof patch.passableWhen === "string" ? patch.passableWhen : "";
  }
  if (Object.hasOwn(patch, "requiredAbilities")) {
    entity.requiredAbilities = normalizeRequiredAbilities(patch.requiredAbilities);
  }
  if (Object.hasOwn(patch, "speedFactor")) {
    entity.speedFactor = normalizeOptionalNumber(patch.speedFactor);
  }
  if (Object.hasOwn(patch, "levelRules")) {
    entity.levelRules = normalizeLevelRules(patch.levelRules);
  }
  if (Object.hasOwn(patch, "speedFactorRules")) {
    entity.speedFactorRules = normalizeSpeedFactorRules(patch.speedFactorRules);
  }
}

function serializeDynamicEntityFields(out, entity) {
  if (Array.isArray(entity.levelRules) && entity.levelRules.length > 0) {
    out.levelRules = entity.levelRules.map((r) => ({
      when: String(r.when ?? "").trim(),
      level: r.level,
    }));
  }
  if (typeof entity.passable === "boolean") {
    out.passable = entity.passable;
  }
  if (typeof entity.passableWhen === "string" && entity.passableWhen.trim() !== "") {
    out.passableWhen = entity.passableWhen.trim();
  }
  if (Array.isArray(entity.requiredAbilities) && entity.requiredAbilities.length > 0) {
    out.requiredAbilities = entity.requiredAbilities
      .map((s) => String(s ?? "").trim())
      .filter((s) => s !== "");
    if (out.requiredAbilities.length === 0) delete out.requiredAbilities;
  }
  if (entity.speedFactor !== undefined && entity.speedFactor !== null) {
    out.speedFactor = entity.speedFactor;
  }
  if (Array.isArray(entity.speedFactorRules) && entity.speedFactorRules.length > 0) {
    out.speedFactorRules = entity.speedFactorRules.map((r) => ({
      when: String(r.when ?? "").trim(),
      speedFactor: r.speedFactor,
    }));
  }
}

function serializeLabelFields(out, entity) {
  const offset = normalizeLabelOffset(entity?.labelOffset);
  if (offset !== undefined) out.labelOffset = { x: offset.x, y: offset.y };
  if (entity?.labelHidden === true) out.labelHidden = true;
}

function serializeTravelConfig(travel) {
  const out = {
    baseSpeed: travel.baseSpeed,
    groupSpeedMode: VALID_GROUP_SPEED_MODES.has(travel.groupSpeedMode) ? travel.groupSpeedMode : "min",
  };
  if (typeof travel.speedExpr === "string" && travel.speedExpr.trim() !== "") {
    out.speedExpr = travel.speedExpr.trim();
  }
  if (VALID_DISTANCE_UNITS.has(travel.distanceUnit)) {
    out.distanceUnit = travel.distanceUnit;
  }
  if (VALID_SPEED_UNITS.has(travel.speedUnit)) {
    out.speedUnit = travel.speedUnit;
  }
  if (travel.roadSnapMaxDistance !== null && travel.roadSnapMaxDistance !== undefined) {
    out.roadSnapMaxDistance = travel.roadSnapMaxDistance;
  }
  if (isPlainObject(travel.peacefulWake)) {
    out.peacefulWake = {
      enabled: travel.peacefulWake.enabled === true,
      probability: travel.peacefulWake.probability,
      maxWakesPerTrip: travel.peacefulWake.maxWakesPerTrip,
    };
  }
  return out;
}

function serializeRegistry(bindings, maps, travel, travelConfigured) {
  const out = {
    bindings: {
      coordsPath: String(bindings.coordsPath ?? "").trim(),
      mapIdPath: String(bindings.mapIdPath ?? "").trim(),
      xPath: String(bindings.xPath ?? "").trim(),
      yPath: String(bindings.yPath ?? "").trim(),
      regionPath: String(bindings.regionPath ?? "").trim(),
      levelPath: String(bindings.levelPath ?? "").trim(),
    },
  };
  if (travelConfigured) {
    out.travel = serializeTravelConfig(travel);
  }
  out.maps = maps.map((map) => {
    const outMap = {
      id: String(map.id ?? "").trim(),
      name: String(map.name ?? "").trim(),
      width: map.width,
      height: map.height,
      regions: map.regions.map((region) => {
        const outRegion = {
          id: String(region.id ?? "").trim(),
          name: String(region.name ?? "").trim(),
          polygon: region.polygon.map((pt) => ({ x: pt.x, y: pt.y })),
          level: region.level,
        };
        if (Array.isArray(region.extraPolygons) && region.extraPolygons.length > 0) {
          outRegion.extraPolygons = region.extraPolygons.map((poly) =>
            poly.map((pt) => ({ x: pt.x, y: pt.y })),
          );
        }
        if (region.parentId !== null && region.parentId !== undefined && region.parentId !== "") {
          outRegion.parentId = region.parentId;
        }
        serializeLabelFields(outRegion, region);
        serializeDynamicEntityFields(outRegion, region);
        if (typeof region.description === "string" && region.description !== "") {
          outRegion.description = region.description;
        }
        if (Array.isArray(region.tags) && region.tags.length > 0) {
          outRegion.tags = region.tags.map((t) => ({ name: String(t.name ?? "").trim(), level: t.level }));
        }
        return outRegion;
      }),
      locations: map.locations.map((loc) => {
        const outLoc = {
          id: String(loc.id ?? "").trim(),
          name: String(loc.name ?? "").trim(),
          x: loc.x,
          y: loc.y,
        };
        if (loc.regionId !== null && loc.regionId !== undefined && loc.regionId !== "") {
          outLoc.regionId = loc.regionId;
        }
        if (loc.level !== undefined && loc.level !== null) {
          outLoc.level = loc.level;
        }
        serializeLabelFields(outLoc, loc);
        serializeDynamicEntityFields(outLoc, loc);
        if (typeof loc.description === "string" && loc.description !== "") {
          outLoc.description = loc.description;
        }
        if (Array.isArray(loc.tags) && loc.tags.length > 0) {
          outLoc.tags = loc.tags.map((t) => ({ name: String(t.name ?? "").trim(), level: t.level }));
        }
        return outLoc;
      }),
    };
    if (Array.isArray(map.junctions) && map.junctions.length > 0) {
      outMap.junctions = map.junctions.map((junction) => {
        const outJunction = {
          id: String(junction.id ?? "").trim(),
          x: junction.x,
          y: junction.y,
        };
        if (typeof junction.name === "string" && junction.name.trim() !== "") {
          outJunction.name = junction.name;
        }
        return outJunction;
      });
    }
    if (typeof map.background === "string" && map.background !== "") {
      outMap.background = map.background;
    }
    if (VALID_MAP_KINDS.has(map.kind)) {
      outMap.kind = map.kind;
    }
    if (typeof map.parentMapId === "string" && map.parentMapId !== "") {
      outMap.parentMapId = map.parentMapId;
    }
    if (typeof map.parentLocationId === "string" && map.parentLocationId !== "") {
      outMap.parentLocationId = map.parentLocationId;
    }
    if (map.routingMode === "road") {
      outMap.routingMode = "road";
    }
    if (map.encounterDistance !== null && map.encounterDistance !== undefined) {
      outMap.encounterDistance = map.encounterDistance;
    }
    if (map.scale !== null && map.scale !== undefined) {
      outMap.scale = {
        unitsPerPixel: map.scale.unitsPerPixel,
        unit: map.scale.unit,
      };
    }
    if (Array.isArray(map.roads) && map.roads.length > 0) {
      outMap.roads = map.roads.map((road) => {
        const outRoad = {
          id: String(road.id ?? "").trim(),
          name: String(road.name ?? "").trim(),
          points: road.points.map((pt) => ({ x: pt.x, y: pt.y })),
        };
        if (Array.isArray(road.pointRefs) && road.pointRefs.some((ref) => ref !== null && ref !== undefined)) {
          outRoad.pointRefs = road.points.map((_, index) => {
            const ref = road.pointRefs[index];
            if (ref === null || ref === undefined || typeof ref !== "object") return null;
            return { kind: ref.kind, id: String(ref.id ?? "").trim() };
          });
        }
        if (road.bidirectional === false) {
          outRoad.bidirectional = false;
        }
        if (road.level !== undefined && road.level !== null) {
          outRoad.level = road.level;
        }
        if (Array.isArray(road.segmentFactors) && road.segmentFactors.length > 0) {
          outRoad.segmentFactors = road.segmentFactors.map((v) => v);
        }
        serializeLabelFields(outRoad, road);
        serializeDynamicEntityFields(outRoad, road);
        if (typeof road.description === "string" && road.description !== "") {
          outRoad.description = road.description;
        }
        if (Array.isArray(road.tags) && road.tags.length > 0) {
          outRoad.tags = road.tags.map((t) => ({ name: String(t.name ?? "").trim(), level: t.level }));
        }
        return outRoad;
      });
    }
    if (Array.isArray(map.barriers) && map.barriers.length > 0) {
      outMap.barriers = map.barriers.map((barrier) => {
        const outBarrier = {
          id: String(barrier.id ?? "").trim(),
          name: String(barrier.name ?? "").trim(),
          points: barrier.points.map((pt) => ({ x: pt.x, y: pt.y })),
        };
        if (barrier.passable === true) {
          outBarrier.passable = true;
        }
        if (typeof barrier.passableWhen === "string" && barrier.passableWhen.trim() !== "") {
          outBarrier.passableWhen = barrier.passableWhen.trim();
        }
        if (Array.isArray(barrier.requiredAbilities) && barrier.requiredAbilities.length > 0) {
          outBarrier.requiredAbilities = barrier.requiredAbilities
            .map((s) => String(s ?? "").trim())
            .filter((s) => s !== "");
          if (outBarrier.requiredAbilities.length === 0) delete outBarrier.requiredAbilities;
        }
        serializeLabelFields(outBarrier, barrier);
        if (typeof barrier.description === "string" && barrier.description !== "") {
          outBarrier.description = barrier.description;
        }
        if (Array.isArray(barrier.tags) && barrier.tags.length > 0) {
          outBarrier.tags = barrier.tags.map((t) => ({ name: String(t.name ?? "").trim(), level: t.level }));
        }
        return outBarrier;
      });
    }
    return outMap;
  });
  return out;
}

// ---------------------------------------------------------------------------
// 比例尺标尺、两点标定与带单位格式化（纯逻辑，零 DOM）
// ---------------------------------------------------------------------------

function formatPlainDistanceValue(value) {
  if (!isFiniteNumber(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function formatSpeedPlainValue(value) {
  if (!isFiniteNumber(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

function formatMetersDistanceValue(meters, preferCm = false) {
  if (!isFiniteNumber(meters)) return "—";
  if (meters >= 1000) {
    const km = Math.round((meters / 1000) * 100) / 100;
    return `${km} km`;
  }
  if (preferCm && meters < 1) {
    const cm = meters * 100;
    const rounded = Math.round(cm * 100) / 100;
    return `${rounded === 0 ? Number(cm.toPrecision(2)) : rounded} cm`;
  }
  const rounded = Math.round(meters * 10) / 10;
  return `${rounded} m`;
}

/** 格式化距离：给定单位时按现实距离人性化输出（cm 小于 1 m 用厘米、≥1000 m 自动换算 km），无单位时返回纯数字。 */
export function formatMapDistanceValue(distance, unit) {
  if (!isFiniteNumber(distance)) return "—";
  if (!VALID_DISTANCE_UNITS.has(unit)) return formatPlainDistanceValue(distance);
  return formatMetersDistanceValue(distance * DISTANCE_UNIT_METERS[unit], unit === "cm");
}

/**
 * 格式化速度：
 * - 速度单位（km/h、m/s、m/min、km/min）直接输出数值 + 单位；
 * - 距离单位按「距离/分钟」输出（支持 cm、m、km）；
 * - 无单位时返回纯数字。
 */
export function formatMapSpeedValue(speed, unit) {
  if (!isFiniteNumber(speed)) return "—";
  if (VALID_SPEED_UNITS.has(unit)) {
    return `${formatSpeedPlainValue(speed)} ${unit}`;
  }
  if (!VALID_DISTANCE_UNITS.has(unit)) return formatPlainDistanceValue(speed);
  return `${formatMetersDistanceValue(speed * DISTANCE_UNIT_METERS[unit], unit === "cm")}/min`;
}

/**
 * 由全图宽度像素与对应的现实距离反算比例尺。
 * 像素跨度、现实距离非正或单位非法时返回 null。
 */
export function computeScaleFromTotalSpan(spanPixels, realSpan, unit) {
  if (!isFiniteNumber(spanPixels) || spanPixels <= 0) return null;
  if (!isFiniteNumber(realSpan) || realSpan <= 0) return null;
  if (!VALID_DISTANCE_UNITS.has(unit)) return null;
  const unitsPerPixel = realSpan / spanPixels;
  if (!isFiniteNumber(unitsPerPixel) || unitsPerPixel <= 0) return null;
  return { unitsPerPixel, unit };
}

/**
 * 由画布上两点的像素距离与现实距离反算比例尺。
 * 两点重合、坐标非法、距离非正或单位非法时返回 null。
 */
export function calibrateScaleFromTwoPoints(p1, p2, realDistance, unit) {
  if (!isPlainObject(p1) || !isPlainObject(p2)) return null;
  if (!isFiniteNumber(p1.x) || !isFiniteNumber(p1.y) || !isFiniteNumber(p2.x) || !isFiniteNumber(p2.y)) {
    return null;
  }
  if (!isFiniteNumber(realDistance) || realDistance <= 0) return null;
  if (!VALID_DISTANCE_UNITS.has(unit)) return null;
  const pixelDistance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (!isFiniteNumber(pixelDistance) || pixelDistance <= 0) return null;
  const unitsPerPixel = realDistance / pixelDistance;
  if (!isFiniteNumber(unitsPerPixel) || unitsPerPixel <= 0) return null;
  return { unitsPerPixel, unit };
}

/**
 * 计算动态比例尺标尺规格：在目标屏幕像素范围内选取 1 / 2 / 5 × 10^n 的整刻度现实距离。
 * viewZoom 为地图坐标到屏幕像素的缩放比（默认 1）。
 */
export function computeScaleBarSpec(scale, options = {}) {
  if (!isPlainObject(scale)) return null;
  const unitsPerPixel =
    typeof scale.unitsPerPixel === "number" ? scale.unitsPerPixel : Number(scale.unitsPerPixel);
  const unit = scale.unit;
  if (!isFiniteNumber(unitsPerPixel) || unitsPerPixel <= 0) return null;
  if (!VALID_DISTANCE_UNITS.has(unit)) return null;

  let minPx = isFiniteNumber(options?.minPx) && options.minPx > 0 ? options.minPx : 70;
  let maxPx = isFiniteNumber(options?.maxPx) && options.maxPx > 0 ? options.maxPx : 150;
  if (maxPx < minPx) {
    const swapped = minPx;
    minPx = maxPx;
    maxPx = swapped;
  }
  const viewZoom = isFiniteNumber(options?.viewZoom) && options.viewZoom > 0 ? options.viewZoom : 1;
  const metersPerPixel = unitsPerPixel * DISTANCE_UNIT_METERS[unit];
  const minMeters = (minPx * metersPerPixel) / viewZoom;
  const maxMeters = (maxPx * metersPerPixel) / viewZoom;

  const candidates = [];
  const startExp = Math.floor(Math.log10(minMeters)) - 1;
  const endExp = Math.ceil(Math.log10(maxMeters)) + 1;
  for (let exp = startExp; exp <= endExp; exp += 1) {
    for (const base of [1, 2, 5]) {
      const meters = base * 10 ** exp;
      const barPx = (meters / metersPerPixel) * viewZoom;
      if (isFiniteNumber(meters) && meters > 0 && isFiniteNumber(barPx) && barPx > 0) {
        candidates.push({ meters, barPx });
      }
    }
  }
  if (candidates.length === 0) return null;

  const inRange = candidates.filter(
    (candidate) => candidate.barPx >= minPx - 1e-9 && candidate.barPx <= maxPx + 1e-9,
  );
  let chosen;
  if (inRange.length > 0) {
    chosen = inRange.reduce((best, candidate) =>
      candidate.barPx > best.barPx + 1e-9 ? candidate : best,
    );
  } else {
    const targetPx = (minPx + maxPx) * 0.5;
    chosen = candidates.reduce((best, candidate) =>
      Math.abs(candidate.barPx - targetPx) < Math.abs(best.barPx - targetPx) ? candidate : best,
    );
  }
  return {
    barPx: chosen.barPx,
    label: formatMetersDistanceValue(chosen.meters, true),
    meters: chosen.meters,
  };
}

/** 创建坐标地图编辑器状态模型。 */
export function createMapsModel(initialRegistry = null) {
  let bindings = normalizeBindings(initialRegistry?.bindings);
  let travelConfigured = isPlainObject(initialRegistry?.travel);
  let travel = normalizeTravelConfig(initialRegistry?.travel);
  let maps = Array.isArray(initialRegistry?.maps) ? initialRegistry.maps.map(normalizeMap) : [];
  let selectedMapId = maps[0]?.id ?? null;
  let selectedEntity = null;
  let baselineSnapshot = JSON.stringify(serializeRegistry(bindings, maps, travel, travelConfigured));
  const listeners = new Set();
  const HISTORY_LIMIT = 50;
  let undoStack = [];
  let redoStack = [];

  function findMap(mapId) {
    return maps.find((m) => m.id === mapId) ?? null;
  }

  function snapshotNow() {
    return JSON.stringify(serializeRegistry(bindings, maps, travel, travelConfigured));
  }

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 监听器异常不影响模型状态
      }
    }
  }

  function captureState() {
    return {
      bindings: { ...bindings },
      travelConfigured,
      travel: cloneTravelConfig(travel),
      maps: cloneJson(maps),
      selectedMapId,
      selectedEntity: selectedEntity ? { ...selectedEntity } : null,
    };
  }

  function applyState(state) {
    bindings = normalizeBindings(state?.bindings);
    travelConfigured = state?.travelConfigured === true;
    travel = normalizeTravelConfig(state?.travel);
    maps = Array.isArray(state?.maps) ? state.maps.map(normalizeMap) : [];
    const wantedMapId = state?.selectedMapId;
    selectedMapId =
      typeof wantedMapId === "string" && maps.some((m) => m.id === wantedMapId)
        ? wantedMapId
        : (maps[0]?.id ?? null);
    selectedEntity = null;
    const wantedEntity = state?.selectedEntity;
    if (wantedEntity && typeof wantedEntity === "object" && typeof wantedEntity.id === "string") {
      const map = selectedMapId !== null ? findMap(selectedMapId) : null;
      if (map) {
        if (wantedEntity.kind === "region" && map.regions.some((r) => r.id === wantedEntity.id)) {
          selectedEntity = { kind: "region", id: wantedEntity.id };
        } else if (wantedEntity.kind === "location" && map.locations.some((l) => l.id === wantedEntity.id)) {
          selectedEntity = { kind: "location", id: wantedEntity.id };
        } else if (wantedEntity.kind === "road" && map.roads.some((rd) => rd.id === wantedEntity.id)) {
          selectedEntity = { kind: "road", id: wantedEntity.id };
        } else if (wantedEntity.kind === "barrier" && (map.barriers ?? []).some((br) => br.id === wantedEntity.id)) {
          selectedEntity = { kind: "barrier", id: wantedEntity.id };
        } else if (wantedEntity.kind === "junction" && (map.junctions ?? []).some((j) => j.id === wantedEntity.id)) {
          selectedEntity = { kind: "junction", id: wantedEntity.id };
        }
      }
    }
  }

  function restoreHistory(targetStack, sourceStack) {
    const entry = targetStack.pop();
    if (!entry) return false;
    const current = captureState();
    sourceStack.push({ label: "", state: current, key: JSON.stringify(current) });
    if (sourceStack.length > HISTORY_LIMIT) {
      sourceStack.splice(0, sourceStack.length - HISTORY_LIMIT);
    }
    applyState(entry.state);
    notify();
    return true;
  }

  function resolveRoadCallArgs(first, second) {
    if (typeof first === "string") {
      return { map: findMap(first), init: isPlainObject(second) ? second : {} };
    }
    return {
      map: selectedMapId !== null ? findMap(selectedMapId) : null,
      init: isPlainObject(first) ? first : {},
    };
  }

  function clampMapCoord(map, value) {
    if (!isFiniteNumber(value)) return 0;
    return roundCoord(Math.max(0, Math.min(map.width, value)));
  }

  function ensureJunctions(map) {
    if (!Array.isArray(map.junctions)) map.junctions = [];
    return map.junctions;
  }

  function ensurePointRefsAligned(road) {
    if (!Array.isArray(road.pointRefs)) return;
    road.pointRefs = road.points.map((_, index) => road.pointRefs[index] ?? null);
  }

  function syncBoundRoadVerticesForRef(map, kind, refId, x, y) {
    for (const road of map.roads ?? []) {
      if (!Array.isArray(road.pointRefs)) continue;
      for (let i = 0; i < road.pointRefs.length; i += 1) {
        const ref = road.pointRefs[i];
        if (ref && ref.kind === kind && ref.id === refId && road.points[i]) {
          road.points[i] = { x, y };
        }
      }
    }
  }

  function clearRoadPointRefsForTarget(map, kind, refId) {
    for (const road of map.roads ?? []) {
      if (!Array.isArray(road.pointRefs)) continue;
      for (let i = 0; i < road.pointRefs.length; i += 1) {
        const ref = road.pointRefs[i];
        if (ref && ref.kind === kind && ref.id === refId) {
          road.pointRefs[i] = null;
        }
      }
    }
  }

  function renameRoadPointRefs(map, kind, oldId, newId) {
    for (const road of map.roads ?? []) {
      if (!Array.isArray(road.pointRefs)) continue;
      for (let i = 0; i < road.pointRefs.length; i += 1) {
        const ref = road.pointRefs[i];
        if (ref && ref.kind === kind && ref.id === oldId) {
          road.pointRefs[i] = { kind, id: newId };
        }
      }
    }
  }

  function resolveBindingTarget(map, kind, id) {
    if (kind === "location") {
      const loc = map.locations.find((item) => item.id === id);
      return loc ? { x: loc.x, y: loc.y } : null;
    }
    if (kind === "junction") {
      const junction = ensureJunctions(map).find((item) => item.id === id);
      return junction ? { x: junction.x, y: junction.y } : null;
    }
    return null;
  }

  function bindRoadVertexInternal(map, road, index, ref) {
    if (!road || !Number.isInteger(index) || index < 0 || index >= road.points.length) return false;
    if (ref === null || ref === undefined) {
      if (Array.isArray(road.pointRefs)) road.pointRefs[index] = null;
      return true;
    }
    if (!isPlainObject(ref) || (ref.kind !== "location" && ref.kind !== "junction")) return false;
    const id = typeof ref.id === "string" ? ref.id.trim() : "";
    if (id === "") return false;
    const target = resolveBindingTarget(map, ref.kind, id);
    if (target === null) return false;
    if (!Array.isArray(road.pointRefs)) {
      road.pointRefs = road.points.map(() => null);
    }
    if (road.pointRefs.length !== road.points.length) {
      road.pointRefs = road.points.map((_, i) => road.pointRefs[i] ?? null);
    }
    road.pointRefs[index] = { kind: ref.kind, id };
    road.points[index] = { x: target.x, y: target.y };
    return true;
  }

  function validateTags(tags, label, errors) {
    if (!Array.isArray(tags)) return;
    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i];
      const name = typeof tag?.name === "string" ? tag.name.trim() : "";
      if (name === "") errors.push(`${label} 的第 ${i + 1} 条 TAG 名称不能为空`);
      if (!Number.isInteger(tag?.level) || tag.level < 1 || tag.level > 19) {
        errors.push(`${label} 的 TAG「${name || `#${i + 1}`}」等级必须为 1–19 的整数`);
      }
    }
  }

  function validateEntityDynamicFields(entity, label, errors) {
    if (entity.speedFactor !== undefined && entity.speedFactor !== null) {
      if (!isFiniteNumber(entity.speedFactor) || entity.speedFactor <= 0) {
        errors.push(`${label} 的移速系数 speedFactor 必须为正有限数`);
      }
    }
    if (Array.isArray(entity.levelRules)) {
      for (let i = 0; i < entity.levelRules.length; i += 1) {
        const rule = entity.levelRules[i];
        if (typeof rule?.when !== "string" || rule.when.trim() === "") {
          errors.push(`${label} 的第 ${i + 1} 条 levelRules 条件不能为空`);
        }
        if (!isFiniteNumber(rule?.level)) {
          errors.push(`${label} 的第 ${i + 1} 条 levelRules 的 level 必须为有限数`);
        }
      }
    }
    if (Array.isArray(entity.speedFactorRules)) {
      for (let i = 0; i < entity.speedFactorRules.length; i += 1) {
        const rule = entity.speedFactorRules[i];
        if (typeof rule?.when !== "string" || rule.when.trim() === "") {
          errors.push(`${label} 的第 ${i + 1} 条 speedFactorRules 条件不能为空`);
        }
        if (!isFiniteNumber(rule?.speedFactor) || rule.speedFactor <= 0) {
          errors.push(`${label} 的第 ${i + 1} 条 speedFactorRules 的 speedFactor 必须为正有限数`);
        }
      }
    }
    if (Array.isArray(entity.requiredAbilities)) {
      for (let i = 0; i < entity.requiredAbilities.length; i += 1) {
        if (typeof entity.requiredAbilities[i] !== "string" || entity.requiredAbilities[i].trim() === "") {
          errors.push(`${label} 的第 ${i + 1} 条 requiredAbilities 不能为空`);
        }
      }
    }
  }

  const model = {
    getBindings() {
      return { ...bindings };
    },
    setBindings(patch) {
      if (!isPlainObject(patch)) return;
      for (const key of ["coordsPath", "mapIdPath", "xPath", "yPath", "regionPath", "levelPath"]) {
        if (Object.hasOwn(patch, key) && typeof patch[key] === "string") {
          bindings[key] = patch[key];
        }
      }
    },
    getTravelConfig() {
      return cloneTravelConfig(travel);
    },
    updateTravelConfig(patch) {
      if (!isPlainObject(patch)) return;
      travelConfigured = true;
      if (Object.hasOwn(patch, "speedExpr")) {
        travel.speedExpr = typeof patch.speedExpr === "string" ? patch.speedExpr : "";
      }
      if (Object.hasOwn(patch, "distanceUnit")) {
        const nextUnit = patch.distanceUnit;
        if (nextUnit === null || nextUnit === undefined || nextUnit === "") {
          travel.distanceUnit = null;
        } else {
          travel.distanceUnit = nextUnit;
        }
      }
      if (Object.hasOwn(patch, "speedUnit")) {
        const nextUnit = patch.speedUnit;
        if (nextUnit === null || nextUnit === undefined || nextUnit === "") {
          travel.speedUnit = null;
        } else {
          travel.speedUnit = nextUnit;
        }
      }
      if (Object.hasOwn(patch, "baseSpeed")) {
        travel.baseSpeed = typeof patch.baseSpeed === "number" ? patch.baseSpeed : Number(patch.baseSpeed);
      }
      if (Object.hasOwn(patch, "groupSpeedMode")) {
        travel.groupSpeedMode = VALID_GROUP_SPEED_MODES.has(patch.groupSpeedMode)
          ? patch.groupSpeedMode
          : patch.groupSpeedMode;
      }
      if (Object.hasOwn(patch, "roadSnapMaxDistance")) {
        if (patch.roadSnapMaxDistance === null || patch.roadSnapMaxDistance === undefined || patch.roadSnapMaxDistance === "") {
          travel.roadSnapMaxDistance = null;
        } else {
          travel.roadSnapMaxDistance =
            typeof patch.roadSnapMaxDistance === "number"
              ? patch.roadSnapMaxDistance
              : Number(patch.roadSnapMaxDistance);
        }
      }
      if (Object.hasOwn(patch, "peacefulWake") && isPlainObject(patch.peacefulWake)) {
        const pw = patch.peacefulWake;
        if (Object.hasOwn(pw, "enabled")) travel.peacefulWake.enabled = pw.enabled === true;
        if (Object.hasOwn(pw, "probability")) {
          travel.peacefulWake.probability =
            typeof pw.probability === "number" ? pw.probability : Number(pw.probability);
        }
        if (Object.hasOwn(pw, "maxWakesPerTrip")) {
          travel.peacefulWake.maxWakesPerTrip =
            typeof pw.maxWakesPerTrip === "number" ? pw.maxWakesPerTrip : Number(pw.maxWakesPerTrip);
        }
      }
    },
    getMaps() {
      return maps;
    },
    getMap(mapId) {
      return findMap(mapId);
    },
    getSelectedMapId() {
      return selectedMapId;
    },
    getSelectedMap() {
      return selectedMapId === null ? null : findMap(selectedMapId);
    },
    selectMap(mapId) {
      if (mapId === null || mapId === undefined || mapId === "") {
        selectedMapId = null;
        selectedEntity = null;
        return;
      }
      if (findMap(mapId) === null) return;
      if (selectedMapId !== mapId) {
        selectedMapId = mapId;
        selectedEntity = null;
      }
    },
    getSelectedEntity() {
      return selectedEntity ? { ...selectedEntity } : null;
    },
    selectEntity(entity) {
      if (entity === null || entity === undefined) {
        selectedEntity = null;
        return;
      }
      const map = model.getSelectedMap();
      if (!map) {
        selectedEntity = null;
        return;
      }
      if (entity.kind === "region" && map.regions.some((r) => r.id === entity.id)) {
        selectedEntity = { kind: "region", id: entity.id };
      } else if (entity.kind === "location" && map.locations.some((l) => l.id === entity.id)) {
        selectedEntity = { kind: "location", id: entity.id };
      } else if (entity.kind === "road" && map.roads.some((rd) => rd.id === entity.id)) {
        selectedEntity = { kind: "road", id: entity.id };
      } else if (entity.kind === "barrier" && (map.barriers ?? []).some((br) => br.id === entity.id)) {
        selectedEntity = { kind: "barrier", id: entity.id };
      } else if (entity.kind === "junction" && (map.junctions ?? []).some((j) => j.id === entity.id)) {
        selectedEntity = { kind: "junction", id: entity.id };
      } else {
        selectedEntity = null;
      }
    },
    selectRoad(roadId) {
      if (roadId === null || roadId === undefined || roadId === "") {
        selectedEntity = null;
        return;
      }
      model.selectEntity({ kind: "road", id: roadId });
    },
    getSelectedRoad() {
      const map = model.getSelectedMap();
      if (!map || selectedEntity?.kind !== "road") return null;
      return map.roads.find((r) => r.id === selectedEntity.id) ?? null;
    },
    selectBarrier(barrierId) {
      if (barrierId === null || barrierId === undefined || barrierId === "") {
        selectedEntity = null;
        return;
      }
      model.selectEntity({ kind: "barrier", id: barrierId });
    },
    getSelectedBarrier() {
      const map = model.getSelectedMap();
      if (!map || selectedEntity?.kind !== "barrier") return null;
      return (map.barriers ?? []).find((b) => b.id === selectedEntity.id) ?? null;
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pushHistorySnapshot(label = "") {
      const state = captureState();
      const key = JSON.stringify(state);
      if (undoStack.length > 0 && undoStack[undoStack.length - 1].key === key) {
        redoStack = [];
        notify();
        return;
      }
      undoStack.push({ label: typeof label === "string" ? label : "", state, key });
      if (undoStack.length > HISTORY_LIMIT) {
        undoStack.splice(0, undoStack.length - HISTORY_LIMIT);
      }
      redoStack = [];
      notify();
    },
    undo() {
      return restoreHistory(undoStack, redoStack);
    },
    redo() {
      return restoreHistory(redoStack, undoStack);
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    clearHistory() {
      undoStack = [];
      redoStack = [];
      notify();
    },
    isDirty() {
      return snapshotNow() !== baselineSnapshot;
    },
    markSaved() {
      baselineSnapshot = snapshotNow();
    },
    load(registry) {
      bindings = normalizeBindings(registry?.bindings);
      travelConfigured = isPlainObject(registry?.travel);
      travel = normalizeTravelConfig(registry?.travel);
      maps = Array.isArray(registry?.maps) ? registry.maps.map(normalizeMap) : [];
      selectedMapId = maps[0]?.id ?? null;
      selectedEntity = null;
      baselineSnapshot = snapshotNow();
      undoStack = [];
      redoStack = [];
      notify();
    },
    reset() {
      const saved = cloneJson(JSON.parse(baselineSnapshot));
      bindings = normalizeBindings(saved.bindings);
      travelConfigured = isPlainObject(saved.travel);
      travel = normalizeTravelConfig(saved.travel);
      maps = Array.isArray(saved.maps) ? saved.maps.map(normalizeMap) : [];
      if (selectedMapId === null || findMap(selectedMapId) === null) {
        selectedMapId = maps[0]?.id ?? null;
      }
      if (selectedEntity !== null) {
        model.selectEntity(selectedEntity);
      }
      undoStack = [];
      redoStack = [];
      notify();
    },

    // ---- 地图 CRUD ----
    addMap({
      id,
      name,
      width = 1000,
      height = 800,
      background = null,
      kind,
      parentMapId = null,
      parentLocationId = null,
      routingMode = "straight",
      encounterDistance = null,
      scale = null,
    } = {}) {
      const existingIds = new Set(maps.map((m) => m.id));
      const nextId =
        typeof id === "string" && id.trim() !== "" && !existingIds.has(id.trim())
          ? id.trim()
          : nextUniqueId(existingIds, "map");
      const map = {
        id: nextId,
        name: typeof name === "string" && name.trim() !== "" ? name.trim() : `新地图 ${maps.length + 1}`,
        width: isFiniteNumber(width) && width > 0 ? width : 1000,
        height: isFiniteNumber(height) && height > 0 ? height : 800,
        background: typeof background === "string" && background !== "" ? background : null,
        kind: VALID_MAP_KINDS.has(kind) ? kind : undefined,
        parentMapId: typeof parentMapId === "string" && parentMapId !== "" ? parentMapId : null,
        parentLocationId:
          typeof parentLocationId === "string" && parentLocationId !== "" ? parentLocationId : null,
        routingMode: VALID_ROUTING_MODES.has(routingMode) ? routingMode : "straight",
        encounterDistance:
          encounterDistance !== null && encounterDistance !== undefined && encounterDistance !== ""
            ? Number(encounterDistance)
            : null,
        scale: normalizeScale(scale),
        roads: [],
        barriers: [],
        junctions: [],
        regions: [],
        locations: [],
      };
      maps.push(map);
      selectedMapId = map.id;
      selectedEntity = null;
      return map;
    },
    updateMap(mapId, patch) {
      const map = findMap(mapId);
      if (!map || !isPlainObject(patch)) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string") {
        const nextId = patch.id;
        map.id = nextId;
        if (nextId !== mapId) {
          for (const other of maps) {
            if (other.parentMapId === mapId) other.parentMapId = nextId;
          }
        }
        if (selectedMapId === mapId) selectedMapId = nextId;
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        map.name = patch.name;
      }
      if (Object.hasOwn(patch, "width")) {
        map.width = typeof patch.width === "number" ? patch.width : Number(patch.width);
      }
      if (Object.hasOwn(patch, "height")) {
        map.height = typeof patch.height === "number" ? patch.height : Number(patch.height);
      }
      if (Object.hasOwn(patch, "background")) {
        map.background = typeof patch.background === "string" && patch.background !== "" ? patch.background : null;
      }
      if (Object.hasOwn(patch, "kind")) {
        map.kind = VALID_MAP_KINDS.has(patch.kind) ? patch.kind : undefined;
      }
      if (Object.hasOwn(patch, "parentMapId")) {
        map.parentMapId =
          typeof patch.parentMapId === "string" && patch.parentMapId !== "" ? patch.parentMapId : null;
      }
      if (Object.hasOwn(patch, "parentLocationId")) {
        map.parentLocationId =
          typeof patch.parentLocationId === "string" && patch.parentLocationId !== ""
            ? patch.parentLocationId
            : null;
      }
      if (Object.hasOwn(patch, "routingMode")) {
        map.routingMode = VALID_ROUTING_MODES.has(patch.routingMode) ? patch.routingMode : "straight";
      }
      if (Object.hasOwn(patch, "encounterDistance")) {
        if (patch.encounterDistance === null || patch.encounterDistance === undefined || patch.encounterDistance === "") {
          map.encounterDistance = null;
        } else {
          map.encounterDistance =
            typeof patch.encounterDistance === "number"
              ? patch.encounterDistance
              : Number(patch.encounterDistance);
        }
      }
      if (Object.hasOwn(patch, "scale")) {
        if (patch.scale === null || patch.scale === undefined || patch.scale === "") {
          map.scale = null;
        } else {
          map.scale = normalizeScale(patch.scale);
        }
      }
      return true;
    },
    deleteMap(mapId) {
      const index = maps.findIndex((m) => m.id === mapId);
      if (index === -1) return false;
      maps.splice(index, 1);
      for (const other of maps) {
        if (other.parentMapId === mapId) {
          other.parentMapId = null;
          other.parentLocationId = null;
        }
      }
      if (selectedMapId === mapId) {
        selectedMapId = maps[Math.min(index, maps.length - 1)]?.id ?? null;
        selectedEntity = null;
      }
      return true;
    },

    // ---- 区域 CRUD ----
    addRegion(
      mapId,
      {
        id,
        name,
        parentId = null,
        polygon,
        extraPolygons = [],
        level = 1,
        levelRules = [],
        passable,
        passableWhen = "",
        requiredAbilities = [],
        speedFactor,
        speedFactorRules = [],
        labelOffset,
        labelHidden,
        description = "",
        tags = [],
      } = {},
    ) {
      const map = findMap(mapId);
      if (!map) return null;
      const existingIds = new Set(map.regions.map((r) => r.id));
      const nextId =
        typeof id === "string" && id.trim() !== "" && !existingIds.has(id.trim())
          ? id.trim()
          : nextUniqueId(existingIds, "region");
      const region = {
        id: nextId,
        name: typeof name === "string" && name.trim() !== "" ? name.trim() : `区域 ${map.regions.length + 1}`,
        parentId: typeof parentId === "string" && parentId !== "" ? parentId : null,
        polygon: normalizePolygon(polygon),
        extraPolygons: normalizeExtraPolygons(extraPolygons),
        level: typeof level === "number" ? level : Number(level),
        levelRules: normalizeLevelRules(levelRules),
        passable: typeof passable === "boolean" ? passable : undefined,
        passableWhen: typeof passableWhen === "string" ? passableWhen : "",
        requiredAbilities: normalizeRequiredAbilities(requiredAbilities),
        speedFactor: normalizeOptionalNumber(speedFactor),
        speedFactorRules: normalizeSpeedFactorRules(speedFactorRules),
        labelOffset: normalizeLabelOffset(labelOffset),
        labelHidden: normalizeLabelHidden(labelHidden),
        description: typeof description === "string" ? description : "",
        tags: normalizeTagList(tags),
      };
      map.regions.push(region);
      return region;
    },
    updateRegion(mapId, regionId, patch) {
      const map = findMap(mapId);
      if (!map || !isPlainObject(patch)) return false;
      const region = map.regions.find((r) => r.id === regionId);
      if (!region) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string") {
        const nextId = patch.id;
        region.id = nextId;
        if (nextId !== regionId) {
          for (const other of map.regions) {
            if (other.parentId === regionId) other.parentId = nextId;
          }
          for (const loc of map.locations) {
            if (loc.regionId === regionId) loc.regionId = nextId;
          }
          if (selectedMapId === map.id && selectedEntity?.kind === "region" && selectedEntity.id === regionId) {
            selectedEntity = { kind: "region", id: nextId };
          }
        }
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        region.name = patch.name;
      }
      if (Object.hasOwn(patch, "parentId")) {
        region.parentId = typeof patch.parentId === "string" && patch.parentId !== "" ? patch.parentId : null;
      }
      if (Object.hasOwn(patch, "polygon")) {
        region.polygon = normalizePolygon(patch.polygon);
      }
      if (Object.hasOwn(patch, "extraPolygons")) {
        region.extraPolygons = normalizeExtraPolygons(patch.extraPolygons);
      }
      if (Object.hasOwn(patch, "level")) {
        region.level = typeof patch.level === "number" ? patch.level : Number(patch.level);
      }
      applyLabelPatch(region, patch);
      applyDynamicEntityPatch(region, patch);
      if (Object.hasOwn(patch, "description") && typeof patch.description === "string") {
        region.description = patch.description;
      }
      if (Object.hasOwn(patch, "tags")) {
        region.tags = normalizeTagList(patch.tags);
      }
      return true;
    },
    deleteRegion(mapId, regionId) {
      const map = findMap(mapId);
      if (!map) return false;
      const index = map.regions.findIndex((r) => r.id === regionId);
      if (index === -1) return false;
      map.regions.splice(index, 1);
      for (const other of map.regions) {
        if (other.parentId === regionId) other.parentId = null;
      }
      for (const loc of map.locations) {
        if (loc.regionId === regionId) loc.regionId = null;
      }
      if (selectedMapId === map.id && selectedEntity?.kind === "region" && selectedEntity.id === regionId) {
        selectedEntity = null;
      }
      return true;
    },
    moveRegionVertex(mapId, regionId, index, x, y, polygonIndex = 0) {
      const map = findMap(mapId);
      if (!map) return false;
      const region = map.regions.find((r) => r.id === regionId);
      if (!region) return false;
      const targetPoly =
        polygonIndex === 0
          ? region.polygon
          : Array.isArray(region.extraPolygons)
            ? region.extraPolygons[polygonIndex - 1]
            : undefined;
      if (!Array.isArray(targetPoly) || !Number.isInteger(index) || index < 0 || index >= targetPoly.length) return false;
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return false;
      targetPoly[index] = {
        x: roundCoord(Math.max(0, Math.min(map.width, x))),
        y: roundCoord(Math.max(0, Math.min(map.height, y))),
      };
      notify();
      return true;
    },
    insertRegionVertex(mapId, regionId, index, x, y, polygonIndex = 0) {
      const map = findMap(mapId);
      if (!map) return -1;
      const region = map.regions.find((r) => r.id === regionId);
      if (!region || !isFiniteNumber(x) || !isFiniteNumber(y)) return -1;
      const targetPoly =
        polygonIndex === 0
          ? region.polygon
          : Array.isArray(region.extraPolygons)
            ? region.extraPolygons[polygonIndex - 1]
            : undefined;
      if (!Array.isArray(targetPoly)) return -1;
      const rawIndex = isFiniteNumber(index) ? Math.trunc(index) : targetPoly.length;
      const insertIndex = Math.max(0, Math.min(targetPoly.length, rawIndex));
      const point = {
        x: roundCoord(Math.max(0, Math.min(map.width, x))),
        y: roundCoord(Math.max(0, Math.min(map.height, y))),
      };
      targetPoly.splice(insertIndex, 0, point);
      notify();
      return insertIndex;
    },
    deleteRegionVertex(mapId, regionId, index, polygonIndex = 0) {
      const map = findMap(mapId);
      if (!map) return false;
      const region = map.regions.find((r) => r.id === regionId);
      if (!region) return false;
      const targetPoly =
        polygonIndex === 0
          ? region.polygon
          : Array.isArray(region.extraPolygons)
            ? region.extraPolygons[polygonIndex - 1]
            : undefined;
      if (!Array.isArray(targetPoly) || !Number.isInteger(index) || index < 0 || index >= targetPoly.length) return false;
      if (targetPoly.length - 1 < 3) return false;
      targetPoly.splice(index, 1);
      notify();
      return true;
    },
    translateRegionPolygon(mapId, regionId, dx, dy) {
      const map = findMap(mapId);
      if (!map) return false;
      const region = map.regions.find((r) => r.id === regionId);
      if (!region || region.polygon.length === 0) return false;
      if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) return false;
      const allPolys = regionPolygonsOf(region);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const poly of allPolys) {
        for (const pt of poly) {
          if (!isFiniteNumber(pt?.x) || !isFiniteNumber(pt?.y)) return false;
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
      }
      const minDx = -minX;
      const maxDx = map.width - maxX;
      let clampedDx;
      if (minDx <= maxDx) {
        clampedDx = Math.min(maxDx, Math.max(minDx, dx));
      } else {
        clampedDx = minX < 0 ? -minX : maxX > map.width ? map.width - maxX : 0;
      }
      const minDy = -minY;
      const maxDy = map.height - maxY;
      let clampedDy;
      if (minDy <= maxDy) {
        clampedDy = Math.min(maxDy, Math.max(minDy, dy));
      } else {
        clampedDy = minY < 0 ? -minY : maxY > map.height ? map.height - maxY : 0;
      }
      const shift = (pt) => ({
        x: Math.max(0, Math.min(map.width, roundCoord(pt.x + clampedDx))),
        y: Math.max(0, Math.min(map.height, roundCoord(pt.y + clampedDy))),
      });
      region.polygon = region.polygon.map(shift);
      if (Array.isArray(region.extraPolygons) && region.extraPolygons.length > 0) {
        region.extraPolygons = region.extraPolygons.map((poly) => poly.map(shift));
      }
      notify();
      return true;
    },
    mergeRegions(mapId, regionIds, primaryRegionId) {
      const map = findMap(mapId);
      if (!map) return { ok: false, error: "目标地图不存在" };
      const regionById = new Map(map.regions.map((r) => [r.id, r]));
      const uniqueIds = [];
      const seenInput = new Set();
      for (const rawId of Array.isArray(regionIds) ? regionIds : []) {
        if (typeof rawId !== "string" || !regionById.has(rawId) || seenInput.has(rawId)) continue;
        seenInput.add(rawId);
        uniqueIds.push(rawId);
      }
      if (uniqueIds.length < 2) {
        return { ok: false, error: "至少需要选择 2 个有效区域才能合并" };
      }
      const primaryId =
        typeof primaryRegionId === "string" && seenInput.has(primaryRegionId)
          ? primaryRegionId
          : uniqueIds[0];
      const primaryRegion = regionById.get(primaryId);
      if (!primaryRegion) return { ok: false, error: "主区域不存在" };
      const mergedIds = new Set(uniqueIds.filter((id) => id !== primaryId));

      model.pushHistorySnapshot("合并区域");

      const findSurvivingAncestor = (startParentId) => {
        const visited = new Set([primaryId]);
        let currId = typeof startParentId === "string" && startParentId !== "" ? startParentId : null;
        while (currId !== null && mergedIds.has(currId)) {
          if (visited.has(currId)) return null;
          visited.add(currId);
          const anc = regionById.get(currId);
          currId = typeof anc?.parentId === "string" && anc.parentId !== "" ? anc.parentId : null;
        }
        if (currId === primaryId || (currId !== null && !regionById.has(currId))) return null;
        return currId;
      };

      // 防止主区域父级指向被合并祖先形成自环
      primaryRegion.parentId = findSurvivingAncestor(primaryRegion.parentId);

      // 计算主区域当前的存活祖先集合，避免将主区域的存活祖先误挂回主区域下造成成环
      const primaryAncestors = new Set([primaryId]);
      let ancCursor = primaryRegion.parentId;
      while (ancCursor !== null && !primaryAncestors.has(ancCursor)) {
        primaryAncestors.add(ancCursor);
        const anc = regionById.get(ancCursor);
        ancCursor =
          anc && !mergedIds.has(anc.id) && typeof anc.parentId === "string" && anc.parentId !== ""
            ? anc.parentId
            : null;
      }

      // 将被合并区域的全部地块追加进主区域的 extraPolygons
      const nextExtras = Array.isArray(primaryRegion.extraPolygons)
        ? primaryRegion.extraPolygons.map((poly) => poly.map((pt) => ({ x: pt.x, y: pt.y })))
        : [];
      for (const id of uniqueIds) {
        if (id === primaryId) continue;
        const source = regionById.get(id);
        if (!source) continue;
        for (const poly of regionPolygonsOf(source)) {
          nextExtras.push(poly.map((pt) => ({ x: pt.x, y: pt.y })));
        }
      }
      primaryRegion.extraPolygons = nextExtras;

      // 重定向子区域 parentId（主区域祖先改为绕过被合并节点的存活祖先）
      for (const other of map.regions) {
        if (mergedIds.has(other.id) || other.id === primaryId) continue;
        if (other.parentId !== null && mergedIds.has(other.parentId)) {
          other.parentId = primaryAncestors.has(other.id)
            ? findSurvivingAncestor(other.parentId)
            : primaryId;
        }
      }

      // 重定向地点显式归属区域
      for (const loc of map.locations) {
        if (loc.regionId !== null && mergedIds.has(loc.regionId)) {
          loc.regionId = primaryId;
        }
      }

      // 删除被合并区域并切回主区域选中态
      map.regions = map.regions.filter((r) => !mergedIds.has(r.id));
      if (selectedMapId === map.id) {
        selectedEntity = { kind: "region", id: primaryId };
      }
      notify();
      return {
        ok: true,
        primaryRegionId: primaryId,
        mergedCount: mergedIds.size,
        polygonCount: regionPolygonsOf(primaryRegion).length,
      };
    },

    // ---- 道路 CRUD ----
    addRoad(mapIdOrInit, maybeInit) {
      const { map, init } = resolveRoadCallArgs(mapIdOrInit, maybeInit);
      if (!map) return null;
      const existingIds = new Set(map.roads.map((r) => r.id));
      const nextId =
        typeof init.id === "string" && init.id.trim() !== "" && !existingIds.has(init.id.trim())
          ? init.id.trim()
          : nextUniqueId(existingIds, "road");
      const road = {
        id: nextId,
        name: typeof init.name === "string" && init.name.trim() !== "" ? init.name.trim() : `道路 ${map.roads.length + 1}`,
        points: normalizePolygon(init.points),
        pointRefs: normalizePointRefs(init.pointRefs),
        bidirectional: init.bidirectional === false ? false : true,
        level: normalizeOptionalNumber(init.level),
        levelRules: normalizeLevelRules(init.levelRules),
        speedFactor: normalizeOptionalNumber(init.speedFactor),
        segmentFactors: normalizeSegmentFactors(init.segmentFactors),
        speedFactorRules: normalizeSpeedFactorRules(init.speedFactorRules),
        passable: typeof init.passable === "boolean" ? init.passable : undefined,
        passableWhen: typeof init.passableWhen === "string" ? init.passableWhen : "",
        requiredAbilities: normalizeRequiredAbilities(init.requiredAbilities),
        labelOffset: normalizeLabelOffset(init.labelOffset),
        labelHidden: normalizeLabelHidden(init.labelHidden),
        description: typeof init.description === "string" ? init.description : "",
        tags: normalizeTagList(init.tags),
      };
      map.roads.push(road);
      return road;
    },
    updateRoad(a, b, c) {
      let map;
      let roadId;
      let patch;
      if (c === undefined && isPlainObject(b)) {
        map = selectedMapId !== null ? findMap(selectedMapId) : null;
        roadId = a;
        patch = b;
      } else {
        map = findMap(a);
        roadId = b;
        patch = c;
      }
      if (!map || !isPlainObject(patch)) return false;
      const road = map.roads.find((r) => r.id === roadId);
      if (!road) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string") {
        const nextId = patch.id;
        road.id = nextId;
        if (selectedMapId === map.id && selectedEntity?.kind === "road" && selectedEntity.id === roadId) {
          selectedEntity = { kind: "road", id: nextId };
        }
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        road.name = patch.name;
      }
      if (Object.hasOwn(patch, "pointRefs")) {
        road.pointRefs = normalizePointRefs(patch.pointRefs);
      }
      if (Object.hasOwn(patch, "points")) {
        road.points = normalizePolygon(patch.points);
        if (Array.isArray(road.pointRefs)) {
          if (Object.hasOwn(patch, "pointRefs")) {
            ensurePointRefsAligned(road);
          } else {
            ensurePointRefsAligned(road);
          }
        }
      }
      if (Object.hasOwn(patch, "bidirectional")) {
        road.bidirectional = patch.bidirectional === false ? false : true;
      }
      if (Object.hasOwn(patch, "level")) {
        road.level = normalizeOptionalNumber(patch.level);
      }
      if (Object.hasOwn(patch, "segmentFactors")) {
        road.segmentFactors = normalizeSegmentFactors(patch.segmentFactors);
      }
      applyLabelPatch(road, patch);
      applyDynamicEntityPatch(road, patch);
      if (Object.hasOwn(patch, "description") && typeof patch.description === "string") {
        road.description = patch.description;
      }
      if (Object.hasOwn(patch, "tags")) {
        road.tags = normalizeTagList(patch.tags);
      }
      notify();
      return true;
    },
    moveRoadVertex(mapId, roadId, index, x, y) {
      const map = findMap(mapId);
      if (!map) return false;
      const road = map.roads.find((r) => r.id === roadId);
      if (!road || !Number.isInteger(index) || index < 0 || index >= road.points.length) return false;
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return false;
      road.points[index] = { x: roundCoord(x), y: roundCoord(y) };
      notify();
      return true;
    },
    insertRoadVertex(mapId, roadId, index, x, y) {
      const map = findMap(mapId);
      if (!map) return -1;
      const road = map.roads.find((r) => r.id === roadId);
      if (!road || !isFiniteNumber(x) || !isFiniteNumber(y)) return -1;
      const rawIndex = isFiniteNumber(index) ? Math.trunc(index) : road.points.length;
      const insertIndex = Math.max(0, Math.min(road.points.length, rawIndex));
      const point = { x: clampMapCoord(map, x), y: clampMapCoord(map, y) };
      road.points.splice(insertIndex, 0, point);
      if (Array.isArray(road.pointRefs)) {
        ensurePointRefsAligned(road);
        road.pointRefs.splice(insertIndex, 0, null);
        ensurePointRefsAligned(road);
      }
      if (Array.isArray(road.segmentFactors) && road.segmentFactors.length > 0) {
        let factor = 1;
        if (insertIndex === 0) {
          factor = road.segmentFactors[0] ?? 1;
          road.segmentFactors.splice(0, 0, factor);
        } else if (insertIndex >= road.segmentFactors.length + 1) {
          factor = road.segmentFactors[road.segmentFactors.length - 1] ?? 1;
          road.segmentFactors.push(factor);
        } else {
          factor = road.segmentFactors[insertIndex - 1] ?? 1;
          road.segmentFactors.splice(insertIndex, 0, factor);
        }
      }
      notify();
      return insertIndex;
    },
    deleteRoadVertex(mapId, roadId, index) {
      const map = findMap(mapId);
      if (!map) return false;
      const road = map.roads.find((r) => r.id === roadId);
      if (!road || !Number.isInteger(index) || index < 0 || index >= road.points.length) return false;
      if (road.points.length <= 2) return false;
      road.points.splice(index, 1);
      if (Array.isArray(road.pointRefs)) {
        road.pointRefs.splice(index, 1);
        ensurePointRefsAligned(road);
      }
      if (Array.isArray(road.segmentFactors) && road.segmentFactors.length > 0) {
        const factorIndex = Math.max(
          0,
          Math.min(road.segmentFactors.length - 1, index === 0 ? 0 : index - 1),
        );
        road.segmentFactors.splice(factorIndex, 1);
        if (road.segmentFactors.length === 0) road.segmentFactors = undefined;
      }
      notify();
      return true;
    },
    deleteRoad(a, b) {
      let map;
      let roadId;
      if (b === undefined) {
        map = selectedMapId !== null ? findMap(selectedMapId) : null;
        roadId = a;
      } else {
        map = findMap(a);
        roadId = b;
      }
      if (!map) return false;
      const index = map.roads.findIndex((r) => r.id === roadId);
      if (index === -1) return false;
      map.roads.splice(index, 1);
      if (selectedMapId === map.id && selectedEntity?.kind === "road" && selectedEntity.id === roadId) {
        selectedEntity = null;
      }
      notify();
      return true;
    },

    // ---- 不可通行线 CRUD ----
    getBarrier(a, b) {
      let map;
      let barrierId;
      if (b === undefined) {
        map = selectedMapId !== null ? findMap(selectedMapId) : null;
        barrierId = a;
      } else {
        map = findMap(a);
        barrierId = b;
      }
      if (!map) return null;
      return (map.barriers ?? []).find((barrier) => barrier.id === barrierId) ?? null;
    },
    addBarrier(mapIdOrInit, maybeInit) {
      const { map, init } = resolveRoadCallArgs(mapIdOrInit, maybeInit);
      if (!map) return null;
      if (!Array.isArray(map.barriers)) map.barriers = [];
      const existingIds = new Set(map.barriers.map((r) => r.id));
      const nextId =
        typeof init.id === "string" && init.id.trim() !== "" && !existingIds.has(init.id.trim())
          ? init.id.trim()
          : nextUniqueId(existingIds, "barrier");
      const barrier = {
        id: nextId,
        name:
          typeof init.name === "string" && init.name.trim() !== ""
            ? init.name.trim()
            : `不可通行线 ${map.barriers.length + 1}`,
        points: normalizePolygon(init.points),
        passable: init.passable === true,
        passableWhen: typeof init.passableWhen === "string" ? init.passableWhen : "",
        requiredAbilities: normalizeRequiredAbilities(init.requiredAbilities),
        labelOffset: normalizeLabelOffset(init.labelOffset),
        labelHidden: normalizeLabelHidden(init.labelHidden),
        description: typeof init.description === "string" ? init.description : "",
        tags: normalizeTagList(init.tags),
      };
      map.barriers.push(barrier);
      return barrier;
    },
    updateBarrier(a, b, c) {
      let map;
      let barrierId;
      let patch;
      if (c === undefined && isPlainObject(b)) {
        map = selectedMapId !== null ? findMap(selectedMapId) : null;
        barrierId = a;
        patch = b;
      } else {
        map = findMap(a);
        barrierId = b;
        patch = c;
      }
      if (!map || !isPlainObject(patch)) return false;
      const barrier = (map.barriers ?? []).find((item) => item.id === barrierId);
      if (!barrier) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string") {
        const nextId = patch.id;
        barrier.id = nextId;
        if (selectedMapId === map.id && selectedEntity?.kind === "barrier" && selectedEntity.id === barrierId) {
          selectedEntity = { kind: "barrier", id: nextId };
        }
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        barrier.name = patch.name;
      }
      if (Object.hasOwn(patch, "points")) {
        barrier.points = normalizePolygon(patch.points);
      }
      if (Object.hasOwn(patch, "passable")) {
        barrier.passable = patch.passable === true;
      }
      if (Object.hasOwn(patch, "passableWhen")) {
        barrier.passableWhen = typeof patch.passableWhen === "string" ? patch.passableWhen : "";
      }
      if (Object.hasOwn(patch, "requiredAbilities")) {
        barrier.requiredAbilities = normalizeRequiredAbilities(patch.requiredAbilities);
      }
      applyLabelPatch(barrier, patch);
      if (Object.hasOwn(patch, "description") && typeof patch.description === "string") {
        barrier.description = patch.description;
      }
      if (Object.hasOwn(patch, "tags")) {
        barrier.tags = normalizeTagList(patch.tags);
      }
      notify();
      return true;
    },
    moveBarrierVertex(mapId, barrierId, index, x, y) {
      const map = findMap(mapId);
      if (!map) return false;
      const barrier = (map.barriers ?? []).find((item) => item.id === barrierId);
      if (!barrier || !Number.isInteger(index) || index < 0 || index >= barrier.points.length) return false;
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return false;
      barrier.points[index] = { x: clampMapCoord(map, x), y: clampMapCoord(map, y) };
      notify();
      return true;
    },
    insertBarrierVertex(mapId, barrierId, index, x, y) {
      const map = findMap(mapId);
      if (!map) return -1;
      const barrier = (map.barriers ?? []).find((item) => item.id === barrierId);
      if (!barrier || !isFiniteNumber(x) || !isFiniteNumber(y)) return -1;
      const rawIndex = isFiniteNumber(index) ? Math.trunc(index) : barrier.points.length;
      const insertIndex = Math.max(0, Math.min(barrier.points.length, rawIndex));
      barrier.points.splice(insertIndex, 0, { x: clampMapCoord(map, x), y: clampMapCoord(map, y) });
      notify();
      return insertIndex;
    },
    deleteBarrierVertex(mapId, barrierId, index) {
      const map = findMap(mapId);
      if (!map) return false;
      const barrier = (map.barriers ?? []).find((item) => item.id === barrierId);
      if (!barrier || !Number.isInteger(index) || index < 0 || index >= barrier.points.length) return false;
      if (barrier.points.length <= 2) return false;
      barrier.points.splice(index, 1);
      notify();
      return true;
    },
    deleteBarrier(a, b) {
      let map;
      let barrierId;
      if (b === undefined) {
        map = selectedMapId !== null ? findMap(selectedMapId) : null;
        barrierId = a;
      } else {
        map = findMap(a);
        barrierId = b;
      }
      if (!map) return false;
      const index = (map.barriers ?? []).findIndex((item) => item.id === barrierId);
      if (index === -1) return false;
      map.barriers.splice(index, 1);
      if (selectedMapId === map.id && selectedEntity?.kind === "barrier" && selectedEntity.id === barrierId) {
        selectedEntity = null;
      }
      notify();
      return true;
    },

    // ---- 地点 CRUD ----
    addLocation(
      mapId,
      {
        id,
        name,
        x = 0,
        y = 0,
        regionId = null,
        level,
        levelRules = [],
        passable,
        passableWhen = "",
        requiredAbilities = [],
        speedFactor,
        speedFactorRules = [],
        labelOffset,
        labelHidden,
        description = "",
        tags = [],
      } = {},
    ) {
      const map = findMap(mapId);
      if (!map) return null;
      const existingIds = new Set(map.locations.map((l) => l.id));
      const nextId =
        typeof id === "string" && id.trim() !== "" && !existingIds.has(id.trim())
          ? id.trim()
          : nextUniqueId(existingIds, "loc");
      const loc = {
        id: nextId,
        name: typeof name === "string" && name.trim() !== "" ? name.trim() : `地点 ${map.locations.length + 1}`,
        x: roundCoord(typeof x === "number" ? x : Number(x)),
        y: roundCoord(typeof y === "number" ? y : Number(y)),
        regionId: typeof regionId === "string" && regionId !== "" ? regionId : null,
        level: normalizeOptionalNumber(level),
        levelRules: normalizeLevelRules(levelRules),
        passable: typeof passable === "boolean" ? passable : undefined,
        passableWhen: typeof passableWhen === "string" ? passableWhen : "",
        requiredAbilities: normalizeRequiredAbilities(requiredAbilities),
        speedFactor: normalizeOptionalNumber(speedFactor),
        speedFactorRules: normalizeSpeedFactorRules(speedFactorRules),
        labelOffset: normalizeLabelOffset(labelOffset),
        labelHidden: normalizeLabelHidden(labelHidden),
        description: typeof description === "string" ? description : "",
        tags: normalizeTagList(tags),
      };
      map.locations.push(loc);
      return loc;
    },
    updateLocation(mapId, locId, patch) {
      const map = findMap(mapId);
      if (!map || !isPlainObject(patch)) return false;
      const loc = map.locations.find((l) => l.id === locId);
      if (!loc) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string") {
        const nextId = patch.id;
        loc.id = nextId;
        if (nextId !== locId) {
          renameRoadPointRefs(map, "location", locId, nextId);
          for (const other of maps) {
            if (other.parentMapId === map.id && other.parentLocationId === locId) {
              other.parentLocationId = nextId;
            }
          }
        }
        if (selectedMapId === map.id && selectedEntity?.kind === "location" && selectedEntity.id === locId) {
          selectedEntity = { kind: "location", id: nextId };
        }
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        loc.name = patch.name;
      }
      if (Object.hasOwn(patch, "x")) {
        loc.x = typeof patch.x === "number" ? patch.x : Number(patch.x);
      }
      if (Object.hasOwn(patch, "y")) {
        loc.y = typeof patch.y === "number" ? patch.y : Number(patch.y);
      }
      if (Object.hasOwn(patch, "x") || Object.hasOwn(patch, "y")) {
        syncBoundRoadVerticesForRef(map, "location", loc.id, loc.x, loc.y);
      }
      if (Object.hasOwn(patch, "regionId")) {
        loc.regionId = typeof patch.regionId === "string" && patch.regionId !== "" ? patch.regionId : null;
      }
      if (Object.hasOwn(patch, "level")) {
        loc.level = normalizeOptionalNumber(patch.level);
      }
      applyLabelPatch(loc, patch);
      applyDynamicEntityPatch(loc, patch);
      if (Object.hasOwn(patch, "description") && typeof patch.description === "string") {
        loc.description = patch.description;
      }
      if (Object.hasOwn(patch, "tags")) {
        loc.tags = normalizeTagList(patch.tags);
      }
      notify();
      return true;
    },
    moveLocation(mapId, locId, x, y) {
      const map = findMap(mapId);
      if (!map) return false;
      const loc = map.locations.find((l) => l.id === locId);
      if (!loc) return false;
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return false;
      loc.x = roundCoord(x);
      loc.y = roundCoord(y);
      syncBoundRoadVerticesForRef(map, "location", loc.id, loc.x, loc.y);
      notify();
      return true;
    },
    deleteLocation(mapId, locId) {
      const map = findMap(mapId);
      if (!map) return false;
      const index = map.locations.findIndex((l) => l.id === locId);
      if (index === -1) return false;
      map.locations.splice(index, 1);
      clearRoadPointRefsForTarget(map, "location", locId);
      for (const other of maps) {
        if (other.parentMapId === map.id && other.parentLocationId === locId) {
          other.parentMapId = null;
          other.parentLocationId = null;
        }
      }
      if (selectedMapId === map.id && selectedEntity?.kind === "location" && selectedEntity.id === locId) {
        selectedEntity = null;
      }
      notify();
      return true;
    },

    // ---- 连接点与道路拓扑绑定 ----
    getSelectedJunction() {
      const map = model.getSelectedMap();
      if (!map || selectedEntity?.kind !== "junction") return null;
      return ensureJunctions(map).find((junction) => junction.id === selectedEntity.id) ?? null;
    },
    addJunction(mapId, spec = {}) {
      const map = findMap(mapId);
      if (!map) return null;
      const junctions = ensureJunctions(map);
      const existingIds = new Set(junctions.map((junction) => junction.id));
      const requestedId = typeof spec?.id === "string" ? spec.id.trim() : "";
      const id =
        requestedId !== "" && !existingIds.has(requestedId)
          ? requestedId
          : nextUniqueId(existingIds, "jnc");
      const junction = {
        id,
        name: typeof spec?.name === "string" ? spec.name : "",
        x: clampMapCoord(map, spec?.x),
        y: clampMapCoord(map, spec?.y),
      };
      junctions.push(junction);
      notify();
      return junction;
    },
    updateJunction(mapId, junctionId, patch) {
      const map = findMap(mapId);
      if (!map || !isPlainObject(patch)) return false;
      const junctions = ensureJunctions(map);
      const junction = junctions.find((item) => item.id === junctionId);
      if (!junction) return false;
      if (Object.hasOwn(patch, "id") && typeof patch.id === "string" && patch.id.trim() !== "") {
        const nextId = patch.id.trim();
        if (nextId !== junctionId) {
          const exists = junctions.some((item) => item.id === nextId && item !== junction);
          if (!exists) {
            junction.id = nextId;
            renameRoadPointRefs(map, "junction", junctionId, nextId);
            if (selectedMapId === map.id && selectedEntity?.kind === "junction" && selectedEntity.id === junctionId) {
              selectedEntity = { kind: "junction", id: nextId };
            }
          }
        }
      }
      if (Object.hasOwn(patch, "name") && typeof patch.name === "string") {
        junction.name = patch.name;
      }
      let coordsChanged = false;
      if (Object.hasOwn(patch, "x")) {
        junction.x = typeof patch.x === "number" ? patch.x : Number(patch.x);
        coordsChanged = true;
      }
      if (Object.hasOwn(patch, "y")) {
        junction.y = typeof patch.y === "number" ? patch.y : Number(patch.y);
        coordsChanged = true;
      }
      if (coordsChanged) {
        syncBoundRoadVerticesForRef(map, "junction", junction.id, junction.x, junction.y);
      }
      notify();
      return true;
    },
    moveJunction(mapId, junctionId, x, y) {
      const map = findMap(mapId);
      if (!map) return false;
      const junctions = ensureJunctions(map);
      const junction = junctions.find((item) => item.id === junctionId);
      if (!junction || !isFiniteNumber(x) || !isFiniteNumber(y)) return false;
      junction.x = clampMapCoord(map, x);
      junction.y = clampMapCoord(map, y);
      syncBoundRoadVerticesForRef(map, "junction", junction.id, junction.x, junction.y);
      notify();
      return true;
    },
    deleteJunction(mapId, junctionId) {
      const map = findMap(mapId);
      if (!map) return false;
      const junctions = ensureJunctions(map);
      const index = junctions.findIndex((item) => item.id === junctionId);
      if (index === -1) return false;
      junctions.splice(index, 1);
      clearRoadPointRefsForTarget(map, "junction", junctionId);
      if (selectedMapId === map.id && selectedEntity?.kind === "junction" && selectedEntity.id === junctionId) {
        selectedEntity = null;
      }
      notify();
      return true;
    },
    splitJunction(mapId, junctionId) {
      const map = findMap(mapId);
      if (!map) return false;
      const junctions = ensureJunctions(map);
      const index = junctions.findIndex((item) => item.id === junctionId);
      if (index === -1) return false;
      junctions.splice(index, 1);
      clearRoadPointRefsForTarget(map, "junction", junctionId);
      if (selectedMapId === map.id && selectedEntity?.kind === "junction" && selectedEntity.id === junctionId) {
        selectedEntity = null;
      }
      notify();
      return true;
    },
    bindRoadVertex(mapId, roadId, index, ref) {
      const map = findMap(mapId);
      if (!map) return false;
      const road = (map.roads ?? []).find((item) => item.id === roadId);
      if (!road) return false;
      if (!bindRoadVertexInternal(map, road, index, ref)) return false;
      notify();
      return true;
    },
    unbindRoadVertex(mapId, roadId, index) {
      return model.bindRoadVertex(mapId, roadId, index, null);
    },
    splitRoadSegmentAndBindJunction(
      mapId,
      targetRoadId,
      edgeIndex,
      x,
      y,
      sourceRoadId,
      sourceVertexIndex,
    ) {
      const map = findMap(mapId);
      if (!map) return null;
      const targetRoad = (map.roads ?? []).find((item) => item.id === targetRoadId);
      if (!targetRoad || !Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= targetRoad.points.length - 1) {
        return null;
      }
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
      let sourceRoad = null;
      let sourceIndex = null;
      const hasSourceRoad = sourceRoadId !== undefined && sourceRoadId !== null;
      const hasSourceIndex = sourceVertexIndex !== undefined && sourceVertexIndex !== null;
      if (hasSourceRoad || hasSourceIndex) {
        if (!hasSourceRoad || !hasSourceIndex) return null;
        sourceRoad = (map.roads ?? []).find((item) => item.id === sourceRoadId) ?? null;
        if (!sourceRoad || !Number.isInteger(sourceVertexIndex) || sourceVertexIndex < 0 || sourceVertexIndex >= sourceRoad.points.length) {
          return null;
        }
        sourceIndex = sourceVertexIndex;
      }
      const junction = model.addJunction(map.id, { x, y });
      if (!junction) return null;
      const insertIndex = edgeIndex + 1;
      const hadRefs = Array.isArray(targetRoad.pointRefs);
      if (hadRefs) ensurePointRefsAligned(targetRoad);
      targetRoad.points.splice(insertIndex, 0, { x: junction.x, y: junction.y });
      if (hadRefs) {
        targetRoad.pointRefs.splice(insertIndex, 0, null);
        ensurePointRefsAligned(targetRoad);
      }
      if (Array.isArray(targetRoad.segmentFactors) && targetRoad.segmentFactors.length > 0) {
        const factorIndex = Math.max(0, Math.min(targetRoad.segmentFactors.length - 1, edgeIndex));
        const factor = targetRoad.segmentFactors[factorIndex] ?? 1;
        targetRoad.segmentFactors.splice(factorIndex, 0, factor);
      }
      bindRoadVertexInternal(map, targetRoad, insertIndex, { kind: "junction", id: junction.id });
      if (sourceRoad !== null && sourceIndex !== null) {
        let adjustedSourceIndex = sourceIndex;
        if (sourceRoad === targetRoad && insertIndex <= adjustedSourceIndex) {
          adjustedSourceIndex += 1;
        }
        bindRoadVertexInternal(map, sourceRoad, adjustedSourceIndex, { kind: "junction", id: junction.id });
      }
      notify();
      return junction;
    },
    autoBindMapTopology(mapId, options = {}) {
      const map = findMap(mapId);
      const stats = {
        boundToLocations: 0,
        boundToJunctions: 0,
        createdJunctions: 0,
        tJunctions: 0,
        totalBound: 0,
      };
      if (!map) return stats;
      const candidates = computeAutoBindCandidates(map, options ?? {});
      const processed = new Set();
      const locateTargetVertexIndex = (targetRoad, candidate) => {
        const liveTargetRoad =
          (map.roads ?? []).find((item) => item.id === targetRoad.id) ?? targetRoad;
        const points = resolveRoadPoints(map, liveTargetRoad);
        let bestIndex = -1;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < points.length; i += 1) {
          const distance = Math.hypot(points[i].x - candidate.snapX, points[i].y - candidate.snapY);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = i;
          }
        }
        if (bestIndex !== -1 && bestDistance <= 1e-3) return bestIndex;
        if (
          Number.isInteger(candidate.targetPointIndex) &&
          candidate.targetPointIndex >= 0 &&
          candidate.targetPointIndex < points.length
        ) {
          return candidate.targetPointIndex;
        }
        return -1;
      };
      const locateTargetEdgeIndex = (targetRoad, candidate) => {
        const points = resolveRoadPoints(map, targetRoad);
        let bestIndex = -1;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < points.length - 1; i += 1) {
          const ax = points[i].x;
          const ay = points[i].y;
          const bx = points[i + 1].x;
          const by = points[i + 1].y;
          const dx = bx - ax;
          const dy = by - ay;
          const lenSq = dx * dx + dy * dy;
          let t = 0;
          if (lenSq > GEOM_EPS * GEOM_EPS) {
            t = ((candidate.snapX - ax) * dx + (candidate.snapY - ay) * dy) / lenSq;
          }
          t = Math.max(0, Math.min(1, t));
          const distance = Math.hypot(candidate.snapX - (ax + t * dx), candidate.snapY - (ay + t * dy));
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = i;
          }
        }
        return bestIndex;
      };
      for (const candidate of candidates) {
        const endpointKey = `${candidate.roadId}:${candidate.pointIndex}`;
        if (processed.has(endpointKey)) continue;
        processed.add(endpointKey);
        const sourceRoad = (map.roads ?? []).find((item) => item.id === candidate.roadId);
        if (!sourceRoad || !sourceRoad.points[candidate.pointIndex]) continue;
        if (sourceRoad.pointRefs?.[candidate.pointIndex] !== null && sourceRoad.pointRefs?.[candidate.pointIndex] !== undefined) {
          continue;
        }
        if (candidate.kind === "location") {
          if (bindRoadVertexInternal(map, sourceRoad, candidate.pointIndex, { kind: "location", id: candidate.targetId })) {
            stats.boundToLocations += 1;
            stats.totalBound += 1;
          }
          continue;
        }
        if (candidate.kind === "junction") {
          if (bindRoadVertexInternal(map, sourceRoad, candidate.pointIndex, { kind: "junction", id: candidate.targetId })) {
            stats.boundToJunctions += 1;
            stats.totalBound += 1;
          }
          continue;
        }
        if (candidate.kind === "road-vertex") {
          const targetRoad = (map.roads ?? []).find((item) => item.id === candidate.targetRoadId);
          if (!targetRoad || targetRoad.id === sourceRoad.id) continue;
          const targetIndex = locateTargetVertexIndex(targetRoad, candidate);
          if (targetIndex === -1) continue;
          const targetRef = targetRoad.pointRefs?.[targetIndex];
          const validTargetRef =
            targetRef && (targetRef.kind === "location" || targetRef.kind === "junction")
              ? resolveBindingTarget(map, targetRef.kind, targetRef.id)
              : null;
          if (targetRef && validTargetRef !== null && (targetRef.kind === "location" || targetRef.kind === "junction")) {
            if (bindRoadVertexInternal(map, sourceRoad, candidate.pointIndex, targetRef)) {
              if (targetRef.kind === "location") stats.boundToLocations += 1;
              else stats.boundToJunctions += 1;
              stats.totalBound += 1;
            }
            continue;
          }
          const targetWasUnbound = targetRef === null || targetRef === undefined || validTargetRef === null;
          const targetPoint = targetRoad.points[targetIndex];
          const junction = model.addJunction(map.id, { x: targetPoint.x, y: targetPoint.y });
          if (!junction) continue;
          stats.createdJunctions += 1;
          bindRoadVertexInternal(map, sourceRoad, candidate.pointIndex, { kind: "junction", id: junction.id });
          bindRoadVertexInternal(map, targetRoad, targetIndex, { kind: "junction", id: junction.id });
          const targetEndpoint =
            targetWasUnbound && (targetIndex === 0 || targetIndex === targetRoad.points.length - 1);
          if (targetEndpoint) {
            processed.add(`${targetRoad.id}:${targetIndex}`);
            stats.boundToJunctions += 2;
            stats.totalBound += 2;
          } else {
            stats.boundToJunctions += 1;
            stats.totalBound += 1;
          }
          continue;
        }
        if (candidate.kind === "road-segment") {
          const targetRoad = (map.roads ?? []).find((item) => item.id === candidate.targetRoadId);
          if (!targetRoad || targetRoad.id === sourceRoad.id) continue;
          const targetEdgeIndex = locateTargetEdgeIndex(targetRoad, candidate);
          if (targetEdgeIndex === -1) continue;
          const junction = model.splitRoadSegmentAndBindJunction(
            map.id,
            targetRoad.id,
            targetEdgeIndex,
            candidate.snapX,
            candidate.snapY,
            sourceRoad.id,
            candidate.pointIndex,
          );
          if (junction !== null) {
            stats.createdJunctions += 1;
            stats.tJunctions += 1;
            stats.boundToJunctions += 1;
            stats.totalBound += 1;
          }
        }
      }
      return stats;
    },

    // ---- 校验与序列化 ----
    validate() {
      const errors = [];
      for (const [key, label] of [
        ["coordsPath", "多级坐标数组路径"],
        ["mapIdPath", "地图 ID 路径"],
        ["xPath", "X 坐标路径"],
        ["yPath", "Y 坐标路径"],
        ["regionPath", "区域路径"],
        ["levelPath", "层级 level 路径"],
      ]) {
        if (typeof bindings[key] !== "string" || bindings[key].trim() === "") {
          errors.push(`路径绑定「${label}」不能为空`);
        }
      }

      if (travelConfigured) {
        if (!isFiniteNumber(travel.baseSpeed) || travel.baseSpeed <= 0) {
          errors.push("旅途基础速度 baseSpeed 必须为正有限数");
        }
        if (!VALID_GROUP_SPEED_MODES.has(travel.groupSpeedMode)) {
          errors.push("旅途组速度模式 groupSpeedMode 必须为 min / avg / max");
        }
        if (travel.roadSnapMaxDistance !== null && travel.roadSnapMaxDistance !== undefined) {
          if (!isFiniteNumber(travel.roadSnapMaxDistance) || travel.roadSnapMaxDistance < 0) {
            errors.push("道路吸附距离 roadSnapMaxDistance 必须为非负有限数");
          }
        }
        if (
          travel.distanceUnit !== null &&
          travel.distanceUnit !== undefined &&
          !VALID_DISTANCE_UNITS.has(travel.distanceUnit)
        ) {
          errors.push("旅途距离单位 distanceUnit 必须为 cm、m 或 km");
        }
        if (
          travel.speedUnit !== null &&
          travel.speedUnit !== undefined &&
          !VALID_SPEED_UNITS.has(travel.speedUnit)
        ) {
          errors.push("旅途速度单位 speedUnit 必须为 km/h、m/s、m/min 或 km/min");
        }
        if (isPlainObject(travel.peacefulWake)) {
          const p = travel.peacefulWake.probability;
          if (!isFiniteNumber(p) || p < 0 || p > 1) {
            errors.push("平和唤醒概率 peacefulWake.probability 必须在 [0, 1] 范围内");
          }
          const m = travel.peacefulWake.maxWakesPerTrip;
          if (!Number.isInteger(m) || m < 0) {
            errors.push("单次旅途最大平和唤醒次数 peacefulWake.maxWakesPerTrip 必须为非负整数");
          }
        }
      }

      const mapById = new Map();
      const locIdsByMap = new Map();
      for (const map of maps) {
        const mapId = String(map.id ?? "").trim();
        const mapLabel = `地图「${map.name || mapId || "未命名"}」`;
        if (mapId === "") {
          errors.push(`${mapLabel} 的 ID 不能为空`);
        } else if (mapById.has(mapId)) {
          errors.push(`地图 ID 重复：${mapId}`);
        } else {
          mapById.set(mapId, map);
        }
        if (String(map.name ?? "").trim() === "") {
          errors.push(`${mapLabel} 的名称不能为空`);
        }
        if (!isFiniteNumber(map.width) || map.width <= 0) {
          errors.push(`${mapLabel} 的宽度必须为正有限数`);
        }
        if (!isFiniteNumber(map.height) || map.height <= 0) {
          errors.push(`${mapLabel} 的高度必须为正有限数`);
        }
        if (map.background !== null && map.background !== undefined && map.background !== "") {
          if (!isSafeMapAssetFilename(map.background)) {
            errors.push(`${mapLabel} 的底图文件名非法：${map.background}`);
          }
        }
        if (map.kind !== undefined && !VALID_MAP_KINDS.has(map.kind)) {
          errors.push(`${mapLabel} 的类型 kind 非法：${map.kind}`);
        }
        if (map.routingMode !== undefined && !VALID_ROUTING_MODES.has(map.routingMode)) {
          errors.push(`${mapLabel} 的寻路模式 routingMode 非法：${map.routingMode}`);
        }
        if (map.encounterDistance !== null && map.encounterDistance !== undefined) {
          if (!isFiniteNumber(map.encounterDistance) || map.encounterDistance <= 0) {
            errors.push(`${mapLabel} 的遭遇距离 encounterDistance 必须为正有限数`);
          }
        }
        if (map.scale !== null && map.scale !== undefined) {
          if (!isPlainObject(map.scale) || !isFiniteNumber(map.scale.unitsPerPixel) || map.scale.unitsPerPixel <= 0) {
            errors.push(`${mapLabel} 的比例尺每像素距离 unitsPerPixel 必须为正有限数`);
          }
          if (!isPlainObject(map.scale) || !VALID_DISTANCE_UNITS.has(map.scale.unit)) {
            errors.push(`${mapLabel} 的比例尺单位 unit 必须为 cm、m 或 km`);
          }
        }

        const regionById = new Map();
        for (const region of map.regions) {
          const rId = String(region.id ?? "").trim();
          const rLabel = `${mapLabel} 区域「${region.name || rId || "未命名"}」`;
          if (rId === "") {
            errors.push(`${rLabel} 的 ID 不能为空`);
          } else if (regionById.has(rId)) {
            errors.push(`${mapLabel} 的区域 ID 重复：${rId}`);
          } else {
            regionById.set(rId, region);
          }
          if (String(region.name ?? "").trim() === "") {
            errors.push(`${rLabel} 的名称不能为空`);
          }
          if (!Array.isArray(region.polygon) || region.polygon.length < 3) {
            errors.push(`${rLabel} 的多边形至少需要 3 个顶点`);
          } else {
            for (let i = 0; i < region.polygon.length; i += 1) {
              const pt = region.polygon[i];
              if (!isFiniteNumber(pt?.x) || !isFiniteNumber(pt?.y)) {
                errors.push(`${rLabel} 的第 ${i + 1} 个顶点坐标必须为有限数`);
              }
            }
          }
          if (Array.isArray(region.extraPolygons)) {
            for (let pIdx = 0; pIdx < region.extraPolygons.length; pIdx += 1) {
              const extra = region.extraPolygons[pIdx];
              if (!Array.isArray(extra) || extra.length < 3) {
                errors.push(`${rLabel} 的附加地块 #${pIdx + 1} 至少需要 3 个顶点`);
              } else {
                for (let i = 0; i < extra.length; i += 1) {
                  const pt = extra[i];
                  if (!isFiniteNumber(pt?.x) || !isFiniteNumber(pt?.y)) {
                    errors.push(`${rLabel} 的附加地块 #${pIdx + 1} 第 ${i + 1} 个顶点坐标必须为有限数`);
                  }
                }
              }
            }
          }
          if (!isFiniteNumber(region.level)) {
            errors.push(`${rLabel} 的 level 必须为有限数`);
          }
          validateEntityDynamicFields(region, rLabel, errors);
          validateLabelFields(region, rLabel, errors);
          validateTags(region.tags, rLabel, errors);
        }

        for (const region of map.regions) {
          if (region.parentId !== null && region.parentId !== undefined && region.parentId !== "") {
            if (!regionById.has(region.parentId)) {
              errors.push(`${mapLabel} 区域「${region.id}」引用了不存在的父区域：${region.parentId}`);
            }
          }
        }
        const visited = new Set();
        for (const region of map.regions) {
          if (visited.has(region.id)) continue;
          const visiting = new Set();
          let curr = region;
          while (curr !== undefined) {
            if (visiting.has(curr.id)) {
              errors.push(`${mapLabel} 的区域存在父子循环引用：${curr.id}`);
              break;
            }
            if (visited.has(curr.id)) break;
            visiting.add(curr.id);
            curr = curr.parentId ? regionById.get(curr.parentId) : undefined;
          }
          for (const id of visiting) visited.add(id);
        }

        const overlaps = findRegionOverlaps(map);
        if (overlaps.length > 0) {
          const seenPairs = new Set();
          for (const ov of overlaps) {
            const pairKey = `${ov.regionAId}\u0000${ov.regionBId}`;
            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);
            errors.push(
              `非父子区域不得交叉：${mapLabel} 中「${ov.regionAName || ov.regionAId}」与「${ov.regionBName || ov.regionBId}」存在重叠/交叉`,
            );
          }
        }

        const junctionIds = new Set();
        for (const junction of map.junctions ?? []) {
          const jId = String(junction.id ?? "").trim();
          const jLabel = `${mapLabel} 连接点「${junction.name || jId || "未命名"}」`;
          if (jId === "") {
            errors.push(`${jLabel} 的 ID 不能为空`);
          } else if (junctionIds.has(jId)) {
            errors.push(`${mapLabel} 的连接点 ID 重复：${jId}`);
          } else {
            junctionIds.add(jId);
          }
          if (junction.name !== undefined && typeof junction.name !== "string") {
            errors.push(`${jLabel} 的名称必须为字符串`);
          }
          if (!isFiniteNumber(junction.x) || !isFiniteNumber(junction.y)) {
            errors.push(`${jLabel} 的坐标 (x, y) 必须为有限数`);
          } else if (
            isFiniteNumber(map.width) &&
            isFiniteNumber(map.height) &&
            (junction.x < 0 || junction.x > map.width || junction.y < 0 || junction.y > map.height)
          ) {
            errors.push(`${jLabel} 的坐标超出地图范围 [0, ${map.width}] × [0, ${map.height}]`);
          }
        }

        const roadIds = new Set();
        for (const road of map.roads) {
          const rdId = String(road.id ?? "").trim();
          const rdLabel = `${mapLabel} 道路「${road.name || rdId || "未命名"}」`;
          if (rdId === "") {
            errors.push(`${rdLabel} 的 ID 不能为空`);
          } else if (roadIds.has(rdId)) {
            errors.push(`${mapLabel} 的道路 ID 重复：${rdId}`);
          } else {
            roadIds.add(rdId);
          }
          if (String(road.name ?? "").trim() === "") {
            errors.push(`${rdLabel} 的名称不能为空`);
          }
          if (!Array.isArray(road.points) || road.points.length < 2) {
            errors.push(`${rdLabel} 至少需要 2 个顶点`);
          } else {
            for (let i = 0; i < road.points.length; i += 1) {
              const pt = road.points[i];
              if (!isFiniteNumber(pt?.x) || !isFiniteNumber(pt?.y)) {
                errors.push(`${rdLabel} 的第 ${i + 1} 个顶点坐标必须为有限数`);
              }
            }
            if (Array.isArray(road.segmentFactors) && road.segmentFactors.length > 0) {
              if (road.segmentFactors.length !== road.points.length - 1) {
                errors.push(
                  `${rdLabel} 的 segmentFactors 长度（${road.segmentFactors.length}）必须等于顶点数 - 1（${road.points.length - 1}）`,
                );
              }
              for (let i = 0; i < road.segmentFactors.length; i += 1) {
                if (!isFiniteNumber(road.segmentFactors[i]) || road.segmentFactors[i] <= 0) {
                  errors.push(`${rdLabel} 的第 ${i + 1} 段系数 segmentFactors 必须为正有限数`);
                }
              }
            }
          }
          if (road.level !== undefined && road.level !== null && !isFiniteNumber(road.level)) {
            errors.push(`${rdLabel} 的 level 必须为有限数`);
          }
          validateEntityDynamicFields(road, rdLabel, errors);
          validateLabelFields(road, rdLabel, errors);
          validateTags(road.tags, rdLabel, errors);
        }

        const barrierIds = new Set();
        for (const barrier of map.barriers ?? []) {
          const brId = String(barrier.id ?? "").trim();
          const brLabel = `${mapLabel} 不可通行线「${barrier.name || brId || "未命名"}」`;
          if (brId === "") {
            errors.push(`${brLabel} 的 ID 不能为空`);
          } else if (barrierIds.has(brId)) {
            errors.push(`${mapLabel} 的不可通行线 ID 重复：${brId}`);
          } else {
            barrierIds.add(brId);
          }
          if (String(barrier.name ?? "").trim() === "") {
            errors.push(`${brLabel} 的名称不能为空`);
          }
          if (!Array.isArray(barrier.points) || barrier.points.length < 2) {
            errors.push(`${brLabel} 至少需要 2 个顶点`);
          } else {
            for (let i = 0; i < barrier.points.length; i += 1) {
              const pt = barrier.points[i];
              if (!isFiniteNumber(pt?.x) || !isFiniteNumber(pt?.y)) {
                errors.push(`${brLabel} 的第 ${i + 1} 个顶点坐标必须为有限数`);
              } else if (
                isFiniteNumber(map.width) &&
                isFiniteNumber(map.height) &&
                (pt.x < 0 || pt.x > map.width || pt.y < 0 || pt.y > map.height)
              ) {
                errors.push(`${brLabel} 的第 ${i + 1} 个顶点坐标超出地图范围 [0, ${map.width}] × [0, ${map.height}]`);
              }
            }
          }
          if (barrier.passable !== undefined && typeof barrier.passable !== "boolean") {
            errors.push(`${brLabel} 的 passable 必须为布尔值`);
          }
          if (barrier.passableWhen !== undefined && typeof barrier.passableWhen !== "string") {
            errors.push(`${brLabel} 的 passableWhen 必须为字符串`);
          }
          validateEntityDynamicFields(barrier, brLabel, errors);
          validateLabelFields(barrier, brLabel, errors);
          validateTags(barrier.tags, brLabel, errors);
        }

        const locIds = new Set();
        for (const loc of map.locations) {
          const lId = String(loc.id ?? "").trim();
          const lLabel = `${mapLabel} 地点「${loc.name || lId || "未命名"}」`;
          if (lId === "") {
            errors.push(`${lLabel} 的 ID 不能为空`);
          } else if (locIds.has(lId)) {
            errors.push(`${mapLabel} 的地点 ID 重复：${lId}`);
          } else {
            locIds.add(lId);
          }
          if (String(loc.name ?? "").trim() === "") {
            errors.push(`${lLabel} 的名称不能为空`);
          }
          if (!isFiniteNumber(loc.x) || !isFiniteNumber(loc.y)) {
            errors.push(`${lLabel} 的坐标 (x, y) 必须为有限数`);
          } else if (
            isFiniteNumber(map.width) &&
            isFiniteNumber(map.height) &&
            (loc.x < 0 || loc.x > map.width || loc.y < 0 || loc.y > map.height)
          ) {
            errors.push(`${lLabel} 的坐标超出地图范围 [0, ${map.width}] × [0, ${map.height}]`);
          }
          if (loc.regionId !== null && loc.regionId !== undefined && loc.regionId !== "") {
            if (!regionById.has(loc.regionId)) {
              errors.push(`${lLabel} 引用了不存在的区域：${loc.regionId}`);
            }
          }
          if (loc.level !== undefined && loc.level !== null && !isFiniteNumber(loc.level)) {
            errors.push(`${lLabel} 的 level 必须为有限数`);
          }
          validateEntityDynamicFields(loc, lLabel, errors);
          validateLabelFields(loc, lLabel, errors);
          validateTags(loc.tags, lLabel, errors);
        }
        for (const road of map.roads) {
          if (!Array.isArray(road.pointRefs)) continue;
          const rdLabel = `${mapLabel} 道路「${road.name || road.id || "未命名"}」`;
          if (road.pointRefs.length !== (road.points?.length ?? 0)) {
            errors.push(
              `${rdLabel} 的 pointRefs 长度（${road.pointRefs.length}）必须等于顶点数（${road.points?.length ?? 0}）`,
            );
          }
          for (let i = 0; i < road.pointRefs.length; i += 1) {
            const ref = road.pointRefs[i];
            if (ref === null || ref === undefined) continue;
            if (!isPlainObject(ref) || (ref.kind !== "location" && ref.kind !== "junction")) {
              errors.push(`${rdLabel} 的第 ${i + 1} 个顶点绑定了非法引用`);
              continue;
            }
            if (ref.kind === "location" && !locIds.has(ref.id)) {
              errors.push(`${rdLabel} 的第 ${i + 1} 个顶点引用了不存在的地点：${ref.id}`);
            }
            if (ref.kind === "junction" && !junctionIds.has(ref.id)) {
              errors.push(`${rdLabel} 的第 ${i + 1} 个顶点引用了不存在的连接点：${ref.id}`);
            }
          }
        }
        locIdsByMap.set(mapId, locIds);
      }

      // 跨地图层级关系校验：成对出现、目标存在、唯一认领、无循环引用
      const claimedSlots = new Map();
      for (const map of maps) {
        const mapId = String(map.id ?? "").trim();
        const mapLabel = `地图「${map.name || mapId || "未命名"}」`;
        const hasParentMap = map.parentMapId !== null && map.parentMapId !== undefined && map.parentMapId !== "";
        const hasParentLoc =
          map.parentLocationId !== null && map.parentLocationId !== undefined && map.parentLocationId !== "";
        if (hasParentMap !== hasParentLoc) {
          errors.push(`${mapLabel} 的 parentMapId 与 parentLocationId 必须同时设置或同时为空`);
          continue;
        }
        if (!hasParentMap || !hasParentLoc) continue;
        if (!mapById.has(map.parentMapId)) {
          errors.push(`${mapLabel} 引用了不存在的父地图：${map.parentMapId}`);
          continue;
        }
        const parentLocIds = locIdsByMap.get(map.parentMapId);
        if (!parentLocIds || !parentLocIds.has(map.parentLocationId)) {
          errors.push(`${mapLabel} 的父地点「${map.parentLocationId}」在父地图「${map.parentMapId}」中不存在`);
          continue;
        }
        const slotKey = `${map.parentMapId}\u0000${map.parentLocationId}`;
        const existingChild = claimedSlots.get(slotKey);
        if (existingChild !== undefined) {
          errors.push(
            `父地图「${map.parentMapId}」的地点「${map.parentLocationId}」已被子地图「${existingChild}」绑定，不能重复绑定到「${mapId}」`,
          );
        } else {
          claimedSlots.set(slotKey, mapId);
        }
      }

      const visitedMaps = new Set();
      for (const map of maps) {
        const id0 = String(map.id ?? "").trim();
        if (!id0 || visitedMaps.has(id0)) continue;
        const visitingMaps = new Set();
        let curr = map;
        while (curr !== undefined) {
          const cid = String(curr.id ?? "").trim();
          if (visitingMaps.has(cid)) {
            errors.push(`地图层级存在父子循环引用：${cid}`);
            break;
          }
          if (visitedMaps.has(cid)) break;
          visitingMaps.add(cid);
          curr = curr.parentMapId ? mapById.get(curr.parentMapId) : undefined;
        }
        for (const id of visitingMaps) visitedMaps.add(id);
      }

      return { ok: errors.length === 0, errors };
    },
    serialize() {
      return serializeRegistry(bindings, maps, travel, travelConfigured);
    },
    toPayload() {
      return serializeRegistry(bindings, maps, travel, travelConfigured);
    },
  };

  return model;
}
