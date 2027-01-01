/**
 * 坐标地图纯几何、多边形几何校验与通用点吸附算法（零 DOM、零网络）。
 *
 * 供区域多边形顶点编辑的实时校验、顶点/边线磁吸，以及后续道路拓扑吸附复用。
 */

const GEOM_EPS = 1e-9;
const DEFAULT_SNAP_THRESHOLD = 12;
const DEFAULT_MIN_AREA = 1;

function isFinitePoint(pt) {
  return (
    typeof pt === "object" &&
    pt !== null &&
    typeof pt.x === "number" &&
    typeof pt.y === "number" &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y)
  );
}

function orient(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** 点是否落在闭线段上（含端点，按距离容差判断）。 */
function pointOnSegment(point, a, b, eps = 1e-6) {
  if (!isFinitePoint(point) || !isFinitePoint(a) || !isFinitePoint(b)) return false;
  const tolerance = Math.max(eps, GEOM_EPS);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= tolerance * tolerance) {
    return Math.hypot(point.x - a.x, point.y - a.y) <= tolerance;
  }
  const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq;
  if (t < -1e-9 || t > 1 + 1e-9) return false;
  const clamped = Math.max(0, Math.min(1, t));
  const projX = a.x + clamped * dx;
  const projY = a.y + clamped * dy;
  return Math.hypot(point.x - projX, point.y - projY) <= tolerance;
}

/** 两线段是否存在任意接触（含端点落在另一线段上、共线重叠）。 */
function segmentsTouchOrIntersect(a1, a2, b1, b2, eps = 1e-6) {
  if (segmentsProperlyIntersect(a1, a2, b1, b2, eps)) return true;
  return (
    pointOnSegment(a1, b1, b2, eps) ||
    pointOnSegment(a2, b1, b2, eps) ||
    pointOnSegment(b1, a1, a2, eps) ||
    pointOnSegment(b2, a1, a2, eps)
  );
}

/**
 * 计算多边形有向面积（鞋带公式）。
 * 逆时针顶点顺序为正、顺时针为负；少于 3 个有效顶点返回 0。
 */
export function polygonSignedArea(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (!isFinitePoint(a) || !isFinitePoint(b)) return 0;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/** 多边形绝对面积；少于 3 个顶点返回 0。 */
export function polygonArea(polygon) {
  return Math.abs(polygonSignedArea(polygon));
}

/**
 * 判定两线段是否存在真正交叉（交点落在两条线段内部）或共线重叠（重叠长度 > eps）。
 * 仅共享端点或端点落在另一线段上不算真正交叉。
 */
export function segmentsProperlyIntersect(a1, a2, b1, b2, eps = 1e-6) {
  if (!isFinitePoint(a1) || !isFinitePoint(a2) || !isFinitePoint(b1) || !isFinitePoint(b2)) return false;
  const tolerance = typeof eps === "number" && Number.isFinite(eps) && eps > 0 ? eps : 1e-6;
  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);
  const s1 = Math.abs(o1) <= tolerance ? 0 : Math.sign(o1);
  const s2 = Math.abs(o2) <= tolerance ? 0 : Math.sign(o2);
  const s3 = Math.abs(o3) <= tolerance ? 0 : Math.sign(o3);
  const s4 = Math.abs(o4) <= tolerance ? 0 : Math.sign(o4);

  if (s1 !== 0 && s2 !== 0 && s3 !== 0 && s4 !== 0) {
    return s1 !== s2 && s3 !== s4;
  }
  if (s1 === 0 && s2 === 0 && s3 === 0 && s4 === 0) {
    const useX = Math.abs(a2.x - a1.x) >= Math.abs(a2.y - a1.y);
    const aMin = Math.min(useX ? a1.x : a1.y, useX ? a2.x : a2.y);
    const aMax = Math.max(useX ? a1.x : a1.y, useX ? a2.x : a2.y);
    const bMin = Math.min(useX ? b1.x : b1.y, useX ? b2.x : b2.y);
    const bMax = Math.max(useX ? b1.x : b1.y, useX ? b2.x : b2.y);
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    return overlap > tolerance;
  }
  return false;
}

/**
 * 判断多边形是否自交：
 * - 非相邻边相交、接触或共线重叠；
 * - 相邻边共线重叠（180° 折返折叠）。
 */
export function isPolygonSelfIntersecting(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  const points = polygon;
  const n = points.length;
  for (let i = 0; i < n; i += 1) {
    if (!isFinitePoint(points[i])) return false;
  }
  for (let i = 0; i < n; i += 1) {
    const a1 = points[i];
    const a2 = points[(i + 1) % n];
    for (let j = i + 1; j < n; j += 1) {
      const b1 = points[j];
      const b2 = points[(j + 1) % n];
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        // 相邻边仅在共线重叠（折返折叠）时判为自交；正常共享端点或直线延续不算。
        if (segmentsProperlyIntersect(a1, a2, b1, b2, 1e-6)) return true;
        continue;
      }
      if (segmentsTouchOrIntersect(a1, a2, b1, b2, 1e-6)) return true;
    }
  }
  return false;
}

/**
 * 校验区域多边形几何：顶点数、面积下限与自交，返回非阻塞告警。
 */
export function validateRegionPolygonGeometry(polygon, options = {}) {
  const requestedMinArea = options && typeof options === "object" ? options.minArea : undefined;
  const minArea =
    typeof requestedMinArea === "number" && Number.isFinite(requestedMinArea) && requestedMinArea >= 0
      ? requestedMinArea
      : DEFAULT_MIN_AREA;
  const points = Array.isArray(polygon) ? polygon : [];
  const area = polygonArea(points);
  const selfIntersecting = points.length >= 3 ? isPolygonSelfIntersecting(points) : false;
  const warnings = [];
  let degenerateArea = false;

  if (points.length < 3) {
    degenerateArea = true;
    warnings.push("多边形至少需要 3 个顶点");
  } else if (area < minArea) {
    degenerateArea = true;
    warnings.push(`多边形面积过小（低于最小面积 ${minArea}），请扩大区域或调整顶点`);
  }
  if (selfIntersecting) {
    warnings.push("多边形边线存在自交，请调整顶点以消除交叉");
  }
  const ok = points.length >= 3 && !selfIntersecting && !degenerateArea;
  return { ok, selfIntersecting, degenerateArea, area, warnings };
}

/**
 * 将点投影到线段 [a, b] 上，t 钳制在 [0, 1]，distance 为点到投影点的欧氏距离。
 */
export function projectPointOntoSegment(pt, a, b) {
  const ax = Number.isFinite(a?.x) ? a.x : 0;
  const ay = Number.isFinite(a?.y) ? a.y : 0;
  const bx = Number.isFinite(b?.x) ? b.x : ax;
  const by = Number.isFinite(b?.y) ? b.y : ay;
  const px = Number.isFinite(pt?.x) ? pt.x : ax;
  const py = Number.isFinite(pt?.y) ? pt.y : ay;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > GEOM_EPS * GEOM_EPS) {
    t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  }
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  const distance = Math.hypot(px - x, py - y);
  return { x, y, t, distance };
}

/**
 * 在阈值范围内把点吸附到最近的地图目标。
 *
 * - 顶点优先于边线：只要存在距离不超过 threshold 的候选顶点，就吸附到最近的顶点；
 *   否则才在候选边线中选取最近投影点。
 * - vertexBias 为顶点候选的排名偏置（有效距离 = 距离 - vertexBias），默认 0。
 */
export function snapPointToMapTargets(pt, targets, options = {}) {
  const requestedThreshold = options && typeof options === "object" ? options.threshold : undefined;
  const threshold =
    typeof requestedThreshold === "number" && Number.isFinite(requestedThreshold) && requestedThreshold >= 0
      ? requestedThreshold
      : DEFAULT_SNAP_THRESHOLD;
  const requestedBias = options && typeof options === "object" ? options.vertexBias : undefined;
  const vertexBias = typeof requestedBias === "number" && Number.isFinite(requestedBias) ? requestedBias : 0;
  const px = Number.isFinite(pt?.x) ? pt.x : 0;
  const py = Number.isFinite(pt?.y) ? pt.y : 0;
  const origin = { x: px, y: py };

  const points = Array.isArray(targets?.points) ? targets.points : [];
  let bestPoint = null;
  for (const candidate of points) {
    if (!isFinitePoint(candidate)) continue;
    const distance = Math.hypot(candidate.x - px, candidate.y - py);
    if (distance > threshold) continue;
    const score = distance - vertexBias;
    if (
      bestPoint === null ||
      score < bestPoint.score ||
      (score === bestPoint.score && distance < bestPoint.distance)
    ) {
      bestPoint = { candidate, distance, score };
    }
  }
  if (bestPoint !== null) {
    const target = {
      kind: String(bestPoint.candidate.kind ?? ""),
      entityId: String(bestPoint.candidate.entityId ?? ""),
    };
    if (typeof bestPoint.candidate.index === "number" && Number.isFinite(bestPoint.candidate.index)) {
      target.index = bestPoint.candidate.index;
    }
    if (typeof bestPoint.candidate.label === "string" && bestPoint.candidate.label !== "") {
      target.label = bestPoint.candidate.label;
    }
    return {
      snapped: true,
      x: bestPoint.candidate.x,
      y: bestPoint.candidate.y,
      target,
      distance: bestPoint.distance,
    };
  }

  const segments = Array.isArray(targets?.segments) ? targets.segments : [];
  let bestSegment = null;
  for (const segment of segments) {
    if (!segment || !isFinitePoint(segment.a) || !isFinitePoint(segment.b)) continue;
    const projection = projectPointOntoSegment(origin, segment.a, segment.b);
    if (projection.distance > threshold) continue;
    if (bestSegment === null || projection.distance < bestSegment.projection.distance) {
      bestSegment = { segment, projection };
    }
  }
  if (bestSegment !== null) {
    const { segment, projection } = bestSegment;
    const target = {
      kind: String(segment.kind ?? ""),
      entityId: String(segment.entityId ?? ""),
      onSegment: true,
      t: projection.t,
    };
    if (typeof segment.edgeIndex === "number" && Number.isFinite(segment.edgeIndex)) {
      target.edgeIndex = segment.edgeIndex;
    }
    if (typeof segment.label === "string" && segment.label !== "") {
      target.label = segment.label;
    }
    return {
      snapped: true,
      x: projection.x,
      y: projection.y,
      target,
      distance: projection.distance,
    };
  }

  return { snapped: false, x: px, y: py, target: null, distance: Infinity };
}

/** 返回区域全部地块（主地块在前，附加地块在后）。 */
export function regionPolygonsOf(region) {
  const main = Array.isArray(region?.polygon) ? region.polygon : [];
  const extras = Array.isArray(region?.extraPolygons) ? region.extraPolygons : [];
  if (extras.length === 0) return [main];
  return [main, ...extras.filter((poly) => Array.isArray(poly))];
}

/** 区域全部地块的绝对面积之和。 */
export function regionArea(region) {
  let total = 0;
  for (const poly of regionPolygonsOf(region)) {
    total += polygonArea(poly);
  }
  return total;
}

function isPointOnPolygonBoundary(point, polygon, eps = GEOM_EPS) {
  if (!Array.isArray(polygon) || polygon.length < 3 || !isFinitePoint(point)) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j];
    const b = polygon[i];
    if (!isFinitePoint(a) || !isFinitePoint(b)) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= eps * eps) {
      if (Math.hypot(point.x - a.x, point.y - a.y) <= eps) return true;
      continue;
    }
    const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq;
    if (t < -eps || t > 1 + eps) continue;
    const clamped = Math.max(0, Math.min(1, t));
    const projX = a.x + clamped * dx;
    const projY = a.y + clamped * dy;
    if (Math.hypot(point.x - projX, point.y - projY) <= eps) return true;
  }
  return false;
}

function isPointStrictlyInPolygon(point, polygon, eps = GEOM_EPS) {
  if (!Array.isArray(polygon) || polygon.length < 3 || !isFinitePoint(point)) return false;
  if (isPointOnPolygonBoundary(point, polygon, eps)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!isFinitePoint(pi) || !isFinitePoint(pj)) return false;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 射线法 + 边界段判定：点落在多边形内部、边上或顶点上均判为包含。 */
export function isPointInPolygonGeom(point, polygon, eps = GEOM_EPS) {
  if (!Array.isArray(polygon) || polygon.length < 3 || !isFinitePoint(point)) return false;
  if (isPointOnPolygonBoundary(point, polygon, eps)) return true;
  return isPointStrictlyInPolygon(point, polygon, eps);
}

/** 点是否落在区域任一地块内（含边与顶点）。 */
export function isPointInRegion(point, region) {
  for (const poly of regionPolygonsOf(region)) {
    if (isPointInPolygonGeom(point, poly, GEOM_EPS)) return true;
  }
  return false;
}

function segmentsStrictlyCross(a1, a2, b1, b2, eps = GEOM_EPS) {
  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);
  const opp12 = (o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps);
  const opp34 = (o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps);
  return opp12 && opp34;
}

function polygonBbox(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of polygon) {
    if (!isFinitePoint(pt)) return null;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, maxX, minY, maxY };
}

function bboxesOverlap(a, b, eps = GEOM_EPS) {
  return !(
    a.maxX < b.minX - eps ||
    b.maxX < a.minX - eps ||
    a.maxY < b.minY - eps ||
    b.maxY < a.minY - eps
  );
}

function checkPolygonPairOverlap(pa, pb, eps = GEOM_EPS) {
  for (let i = 0; i < pa.length; i += 1) {
    const a1 = pa[i];
    const a2 = pa[(i + 1) % pa.length];
    for (let j = 0; j < pb.length; j += 1) {
      const b1 = pb[j];
      const b2 = pb[(j + 1) % pb.length];
      if (segmentsStrictlyCross(a1, a2, b1, b2, eps)) {
        return "edge_cross";
      }
    }
  }
  for (const pt of pa) {
    if (isPointStrictlyInPolygon(pt, pb, eps)) return "interior_overlap";
  }
  for (const pt of pb) {
    if (isPointStrictlyInPolygon(pt, pa, eps)) return "interior_overlap";
  }
  for (let i = 0; i < pa.length; i += 1) {
    const a1 = pa[i];
    const a2 = pa[(i + 1) % pa.length];
    const mid = { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
    if (isPointStrictlyInPolygon(mid, pb, eps)) return "interior_overlap";
  }
  for (let j = 0; j < pb.length; j += 1) {
    const b1 = pb[j];
    const b2 = pb[(j + 1) % pb.length];
    const mid = { x: (b1.x + b2.x) * 0.5, y: (b1.y + b2.y) * 0.5 };
    if (isPointStrictlyInPolygon(mid, pa, eps)) return "interior_overlap";
  }
  // 两地块所有顶点与边中点互相落在对方边界上且面积均大于 eps → 判定重合重叠
  if (polygonArea(pa) > eps && polygonArea(pb) > eps) {
    let allOn = true;
    for (let i = 0; i < pa.length && allOn; i += 1) {
      const a1 = pa[i];
      const a2 = pa[(i + 1) % pa.length];
      const mid = { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
      if (!isPointOnPolygonBoundary(a1, pb, eps) || !isPointOnPolygonBoundary(mid, pb, eps)) {
        allOn = false;
      }
    }
    for (let j = 0; j < pb.length && allOn; j += 1) {
      const b1 = pb[j];
      const b2 = pb[(j + 1) % pb.length];
      const mid = { x: (b1.x + b2.x) * 0.5, y: (b1.y + b2.y) * 0.5 };
      if (!isPointOnPolygonBoundary(b1, pa, eps) || !isPointOnPolygonBoundary(mid, pa, eps)) {
        allOn = false;
      }
    }
    if (allOn) return "interior_overlap";
  }
  return null;
}

/**
 * 检测地图内所有非父子/非祖孙区域之间的交叉或内部重叠。
 * 同一区域的多个地块之间不检查；仅共享顶点或共线贴边允许放行。
 */
export function findRegionOverlaps(map) {
  const regions = Array.isArray(map?.regions) ? map.regions : [];
  if (regions.length < 2) return [];
  const byId = new Map();
  for (const r of regions) {
    if (r && typeof r.id === "string") byId.set(r.id, r);
  }

  const isAncestor = (ancestorId, descId) => {
    const seen = new Set();
    let curr = byId.get(descId);
    while (curr !== undefined) {
      if (seen.has(curr.id)) break;
      seen.add(curr.id);
      const pid = curr.parentId;
      if (pid === undefined || pid === null || pid === "") return false;
      if (pid === ancestorId) return true;
      curr = byId.get(pid);
    }
    return false;
  };

  const polysByIdx = regions.map((r) =>
    regionPolygonsOf(r).map((poly) => ({ poly, bbox: polygonBbox(poly) })),
  );

  const overlaps = [];
  for (let i = 0; i < regions.length; i += 1) {
    const a = regions[i];
    if (!a) continue;
    const polysA = polysByIdx[i];
    for (let j = i + 1; j < regions.length; j += 1) {
      const b = regions[j];
      if (!b) continue;
      if (a.id === b.id || isAncestor(a.id, b.id) || isAncestor(b.id, a.id)) continue;
      const polysB = polysByIdx[j];
      for (let paIdx = 0; paIdx < polysA.length; paIdx += 1) {
        const entryA = polysA[paIdx];
        if (!entryA.bbox) continue;
        for (let pbIdx = 0; pbIdx < polysB.length; pbIdx += 1) {
          const entryB = polysB[pbIdx];
          if (!entryB.bbox) continue;
          if (!bboxesOverlap(entryA.bbox, entryB.bbox)) continue;
          const reason = checkPolygonPairOverlap(entryA.poly, entryB.poly);
          if (reason !== null) {
            overlaps.push({
              regionAId: a.id,
              regionAName: a.name ?? "",
              regionBId: b.id,
              regionBName: b.name ?? "",
              polyIndexA: paIdx,
              polyIndexB: pbIdx,
              reason,
            });
          }
        }
      }
    }
  }
  return overlaps;
}
