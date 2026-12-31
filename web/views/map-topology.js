/**
 * 地图道路拓扑纯逻辑：显式顶点绑定解析、连通性诊断与自动吸附候选（零 DOM、零网络）。
 *
 * - resolveRoadPoints：按 pointRefs 取地点/连接点实时坐标，失效引用回退裸坐标；
 * - analyzeMapTopology：与运行期同口径识别显式节点、几何交点、连通分量、孤立地点与悬空端点；
 * - computeAutoBindCandidates：按「地点 > 已有连接点 > 其他道路顶点 > 其他道路线段」为未绑定端点挑选最近候选。
 */

const VERTEX_EPS = 1e-4;
const GEOM_EPS = 1e-9;
const DEFAULT_DANGLING_THRESHOLD = 20;
const DEFAULT_AUTO_BIND_THRESHOLD = 20;
const DISTANCE_UNIT_METERS = Object.freeze({ m: 1, km: 1000 });

function isFinitePoint(point) {
  return (
    typeof point === "object" &&
    point !== null &&
    typeof point.x === "number" &&
    Number.isFinite(point.x) &&
    typeof point.y === "number" &&
    Number.isFinite(point.y)
  );
}

function distanceBetween(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function lerpPoint(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function projectPointOntoSegment(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= GEOM_EPS * GEOM_EPS) {
    return { x: a.x, y: a.y, t: 0, distance: distanceBetween(point, a) };
  }
  const rawT = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const x = a.x + t * dx;
  const y = a.y + t * dy;
  return { x, y, t, distance: Math.hypot(point.x - x, point.y - y) };
}

function segmentIntersection(a, b, c, d) {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= 1e-12) return null;
  const cax = c.x - a.x;
  const cay = c.y - a.y;
  const t = (cax * sy - cay * sx) / denom;
  const u = (cax * ry - cay * rx) / denom;
  if (t < -GEOM_EPS || t > 1 + GEOM_EPS || u < -GEOM_EPS || u > 1 + GEOM_EPS) return null;
  const tc = Math.max(0, Math.min(1, t));
  const uc = Math.max(0, Math.min(1, u));
  return { t: tc, u: uc, point: lerpPoint(a, b, tc) };
}

function sortAndDedupeParams(params, tol = GEOM_EPS) {
  const sorted = params
    .filter((t) => Number.isFinite(t) && t >= -tol && t <= 1 + tol)
    .map((t) => (t < 0 ? 0 : t > 1 ? 1 : t))
    .sort((a, b) => a - b);
  const out = [];
  for (const t of sorted) {
    if (out.length === 0 || t - out[out.length - 1] > tol) out.push(t);
  }
  return out;
}

/**
 * 解析道路顶点当前坐标：有效绑定取目标当前坐标，否则取道路裸坐标。
 */
export function resolveRoadPoints(map, road) {
  const locations = new Map();
  for (const location of Array.isArray(map?.locations) ? map.locations : []) {
    if (location && typeof location.id === "string") locations.set(location.id, location);
  }
  const junctions = new Map();
  for (const junction of Array.isArray(map?.junctions) ? map.junctions : []) {
    if (junction && typeof junction.id === "string") junctions.set(junction.id, junction);
  }
  const points = Array.isArray(road?.points) ? road.points : [];
  const refs = Array.isArray(road?.pointRefs) ? road.pointRefs : [];
  return points.map((point, index) => {
    const ref = refs[index];
    if (ref && typeof ref === "object") {
      if (ref.kind === "location") {
        const target = locations.get(ref.id);
        if (target && isFinitePoint(target)) return { x: target.x, y: target.y };
      } else if (ref.kind === "junction") {
        const target = junctions.get(ref.id);
        if (target && isFinitePoint(target)) return { x: target.x, y: target.y };
      }
    }
    if (isFinitePoint(point)) return { x: point.x, y: point.y };
    return { x: 0, y: 0 };
  });
}

function resolveVertexRef(map, ref) {
  if (!ref || typeof ref !== "object") return null;
  if (ref.kind === "location") {
    const locations = Array.isArray(map?.locations) ? map.locations : [];
    if (!locations.some((location) => location?.id === ref.id)) return null;
    return { key: `location:${ref.id}`, kind: "location", id: ref.id };
  }
  if (ref.kind === "junction") {
    const junctions = Array.isArray(map?.junctions) ? map.junctions : [];
    if (!junctions.some((junction) => junction?.id === ref.id)) return null;
    return { key: `junction:${ref.id}`, kind: "junction", id: ref.id };
  }
  return null;
}

class VertexTable {
  constructor(eps = VERTEX_EPS) {
    this.eps = eps;
    this.points = [];
    this.buckets = new Map();
    this.keyed = new Map();
    this.keyInfo = new Map();
    this.keyRoadIds = new Map();
  }

  cellKey(cx, cy) {
    return `${cx},${cy}`;
  }

  insert(point) {
    const id = this.points.length;
    const cx = Math.floor(point.x / this.eps);
    const cy = Math.floor(point.y / this.eps);
    this.points.push({ x: point.x, y: point.y });
    const key = this.cellKey(cx, cy);
    const bucket = this.buckets.get(key);
    if (bucket) bucket.push(id);
    else this.buckets.set(key, [id]);
    return id;
  }

  intern(point) {
    const cx = Math.floor(point.x / this.eps);
    const cy = Math.floor(point.y / this.eps);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const list = this.buckets.get(this.cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (const id of list) {
          if (distanceBetween(point, this.points[id]) <= this.eps) return id;
        }
      }
    }
    return this.insert(point);
  }

  internExplicit(ref, point) {
    const existing = this.keyed.get(ref.key);
    if (existing !== undefined) return existing;
    const id = this.insert(point);
    this.keyed.set(ref.key, id);
    this.keyInfo.set(id, { ...ref });
    this.keyRoadIds.set(id, new Set());
    return id;
  }

  getKeyed(key) {
    return this.keyed.get(key);
  }
}

function collectRawRoadSegs(map, roads) {
  const table = new VertexTable(VERTEX_EPS);
  const rawSegs = [];
  for (const road of roads) {
    const resolvedPoints = resolveRoadPoints(map, road);
    const refs = resolvedPoints.map((_, index) => resolveVertexRef(map, road.pointRefs?.[index]));
    for (let i = 0; i < resolvedPoints.length; i += 1) {
      const ref = refs[i] ?? null;
      if (ref === null) continue;
      const uid = table.internExplicit(ref, resolvedPoints[i]);
      table.keyRoadIds.get(uid)?.add(road.id);
    }
    const bidirectional = road.bidirectional !== false;
    for (let i = 0; i < resolvedPoints.length - 1; i += 1) {
      const a = resolvedPoints[i];
      const b = resolvedPoints[i + 1];
      if (distanceBetween(a, b) <= GEOM_EPS) continue;
      rawSegs.push({
        road,
        segIndex: i,
        a,
        b,
        aRef: refs[i] ?? null,
        bRef: refs[i + 1] ?? null,
        bidirectional,
        splits: [0, 1],
      });
    }
  }
  return { table, rawSegs };
}

function splitRawRoadSegsAtIntersections(rawSegs) {
  for (let i = 0; i < rawSegs.length; i += 1) {
    const si = rawSegs[i];
    for (let j = i + 1; j < rawSegs.length; j += 1) {
      const sj = rawSegs[j];
      const hit = segmentIntersection(si.a, si.b, sj.a, sj.b);
      if (hit !== null) {
        si.splits.push(hit.t);
        sj.splits.push(hit.u);
      }
      const pja = projectPointOntoSegment(sj.a, si.a, si.b);
      if (pja.distance <= VERTEX_EPS) si.splits.push(pja.t);
      const pjb = projectPointOntoSegment(sj.b, si.a, si.b);
      if (pjb.distance <= VERTEX_EPS) si.splits.push(pjb.t);
      const pia = projectPointOntoSegment(si.a, sj.a, sj.b);
      if (pia.distance <= VERTEX_EPS) sj.splits.push(pia.t);
      const pib = projectPointOntoSegment(si.b, sj.a, sj.b);
      if (pib.distance <= VERTEX_EPS) sj.splits.push(pib.t);
    }
  }
}

function resolveGraphVertexUid(table, seg, point) {
  if (seg.aRef !== null && distanceBetween(point, seg.a) <= VERTEX_EPS) {
    return table.internExplicit(seg.aRef, seg.a);
  }
  if (seg.bRef !== null && distanceBetween(point, seg.b) <= VERTEX_EPS) {
    return table.internExplicit(seg.bRef, seg.b);
  }
  return table.intern(point);
}

function buildRoadGraph(table, rawSegs) {
  splitRawRoadSegsAtIntersections(rawSegs);
  const vertices = table.points.map((point, uid) => {
    const info = table.keyInfo.get(uid) ?? null;
    return {
      uid,
      key: info?.key ?? null,
      kind: info?.kind ?? null,
      refId: info?.id ?? null,
      point: { x: point.x, y: point.y },
      roadIds: new Set(table.keyRoadIds.get(uid) ?? []),
    };
  });
  const ensureRoad = (uid, roadId) => {
    vertices[uid]?.roadIds.add(roadId);
  };
  for (const seg of rawSegs) {
    if (seg.aRef !== null) {
      const uid = table.getKeyed(seg.aRef.key);
      if (uid !== undefined) ensureRoad(uid, seg.road.id);
    }
    if (seg.bRef !== null) {
      const uid = table.getKeyed(seg.bRef.key);
      if (uid !== undefined) ensureRoad(uid, seg.road.id);
    }
  }
  const edges = [];
  for (const seg of rawSegs) {
    const params = sortAndDedupeParams(seg.splits, GEOM_EPS);
    for (let i = 0; i < params.length - 1; i += 1) {
      const fromT = params[i];
      const toT = params[i + 1];
      const p0 = lerpPoint(seg.a, seg.b, fromT);
      const p1 = lerpPoint(seg.a, seg.b, toT);
      if (distanceBetween(p0, p1) <= GEOM_EPS) continue;
      const u = resolveGraphVertexUid(table, seg, p0);
      const v = resolveGraphVertexUid(table, seg, p1);
      if (u === v) continue;
      while (vertices.length <= Math.max(u, v)) {
        const uid = vertices.length;
        vertices.push({
          uid,
          key: null,
          kind: null,
          refId: null,
          point: { x: table.points[uid].x, y: table.points[uid].y },
          roadIds: new Set(),
        });
      }
      ensureRoad(u, seg.road.id);
      ensureRoad(v, seg.road.id);
      edges.push({ u, v, seg, fromT, toT });
    }
  }
  return { table, vertices, edges };
}

function orderedRoadIds(roadIds, roadOrder) {
  return [...roadIds].sort((a, b) => {
    const ia = roadOrder.get(a) ?? Number.MAX_SAFE_INTEGER;
    const ib = roadOrder.get(b) ?? Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    return String(a).localeCompare(String(b));
  });
}

function resolveMapScale(map, travelConfig) {
  const scale = map?.scale && typeof map.scale === "object" ? map.scale : null;
  const hasScale =
    scale !== null &&
    typeof scale.unitsPerPixel === "number" &&
    Number.isFinite(scale.unitsPerPixel) &&
    scale.unitsPerPixel > 0 &&
    (scale.unit === "m" || scale.unit === "km");
  if (!hasScale) {
    return {
      hasScale: false,
      travelUnit: null,
      unitsPerPixelInTravelUnit: 1,
    };
  }
  const requestedUnit = travelConfig?.distanceUnit;
  const travelUnit = requestedUnit === "m" || requestedUnit === "km" ? requestedUnit : scale.unit;
  const metersPerPixel = scale.unitsPerPixel * DISTANCE_UNIT_METERS[scale.unit];
  return {
    hasScale: true,
    travelUnit,
    unitsPerPixelInTravelUnit: metersPerPixel / DISTANCE_UNIT_METERS[travelUnit],
  };
}

function pointToRoadSegmentsDistance(point, segments) {
  if (segments.length === 0) return null;
  let best = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    const distance = projectPointOntoSegment(point, segment.a, segment.b).distance;
    if (distance < best) best = distance;
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * 分析地图道路拓扑：显式绑定节点、几何交点、连通分量、孤立地点与悬空端点。
 */
export function analyzeMapTopology(map, travelConfig, options = {}) {
  const roads = Array.isArray(map?.roads) ? map.roads : [];
  const roadOrder = new Map();
  for (let i = 0; i < roads.length; i += 1) roadOrder.set(roads[i].id, i);
  const requestedThreshold = options && typeof options === "object" ? options.danglingThresholdPx : undefined;
  const danglingThresholdPx =
    typeof requestedThreshold === "number" && Number.isFinite(requestedThreshold) && requestedThreshold >= 0
      ? requestedThreshold
      : DEFAULT_DANGLING_THRESHOLD;
  const { table, rawSegs } = collectRawRoadSegs(map ?? {}, roads);
  const graph = buildRoadGraph(table, rawSegs);
  const nodeCount = graph.vertices.length;
  const adjacency = Array.from({ length: nodeCount }, () => []);
  const degree = new Array(nodeCount).fill(0);
  for (const edge of graph.edges) {
    adjacency[edge.u].push(edge.v);
    adjacency[edge.v].push(edge.u);
    degree[edge.u] += 1;
    degree[edge.v] += 1;
  }

  let geometricIndex = 0;
  const nodeIdByUid = [];
  for (const vertex of graph.vertices) {
    if (vertex.key !== null) {
      nodeIdByUid[vertex.uid] = vertex.key;
    } else {
      geometricIndex += 1;
      nodeIdByUid[vertex.uid] = `node:${geometricIndex}`;
    }
  }

  const nodes = graph.vertices.map((vertex) => {
    const d = degree[vertex.uid] ?? 0;
    const roadIds = orderedRoadIds(vertex.roadIds, roadOrder);
    if (vertex.kind !== null) {
      return {
        id: nodeIdByUid[vertex.uid],
        x: vertex.point.x,
        y: vertex.point.y,
        degree: d,
        kind: vertex.kind,
        ...(vertex.refId !== null ? { refId: vertex.refId } : {}),
        roadIds,
      };
    }
    let kind = "vertex";
    if (d <= 1) kind = "endpoint";
    else if (d >= 3 || vertex.roadIds.size >= 2) kind = "intersection";
    return {
      id: nodeIdByUid[vertex.uid],
      x: vertex.point.x,
      y: vertex.point.y,
      degree: d,
      kind,
      roadIds,
    };
  });

  const visited = new Array(nodeCount).fill(false);
  const components = [];
  for (let start = 0; start < nodeCount; start += 1) {
    if (visited[start]) continue;
    visited[start] = true;
    const queue = [start];
    const componentRoadIds = new Set();
    let count = 0;
    while (queue.length > 0) {
      const uid = queue.shift();
      count += 1;
      const vertex = graph.vertices[uid];
      if (vertex) {
        for (const roadId of vertex.roadIds) componentRoadIds.add(roadId);
      }
      for (const next of adjacency[uid] ?? []) {
        if (visited[next]) continue;
        visited[next] = true;
        queue.push(next);
      }
    }
    components.push({
      index: components.length,
      nodeCount: count,
      roadIds: orderedRoadIds(componentRoadIds, roadOrder),
    });
  }

  const resolvedRoads = roads.map((road) => ({ road, points: resolveRoadPoints(map, road) }));
  const roadSegments = [];
  for (const entry of resolvedRoads) {
    for (let i = 0; i < entry.points.length - 1; i += 1) {
      const a = entry.points[i];
      const b = entry.points[i + 1];
      if (distanceBetween(a, b) <= GEOM_EPS) continue;
      roadSegments.push({ a, b });
    }
  }

  const boundLocationIds = new Set();
  for (const road of roads) {
    for (let i = 0; i < (road.points?.length ?? 0); i += 1) {
      const ref = resolveVertexRef(map, road.pointRefs?.[i]);
      if (ref !== null && ref.kind === "location") boundLocationIds.add(ref.id);
    }
  }
  const scaleInfo = resolveMapScale(map, travelConfig);
  const maxSnap = travelConfig?.roadSnapMaxDistance ?? null;
  const isolatedLocations = [];
  for (const location of Array.isArray(map?.locations) ? map.locations : []) {
    if (!location || boundLocationIds.has(location.id)) continue;
    const point = { x: location.x, y: location.y };
    const nearestDistancePx = pointToRoadSegmentsDistance(point, roadSegments);
    let isolated = false;
    if (nearestDistancePx === null) {
      isolated = true;
    } else if (maxSnap !== null) {
      if (nearestDistancePx * scaleInfo.unitsPerPixelInTravelUnit > maxSnap + GEOM_EPS) isolated = true;
    }
    if (!isolated) continue;
    isolatedLocations.push({
      locationId: location.id,
      name: location.name,
      x: location.x,
      y: location.y,
      nearestDistancePx,
      nearestDistanceScaled:
        nearestDistancePx === null ? null : nearestDistancePx * scaleInfo.unitsPerPixelInTravelUnit,
      distanceUnit: scaleInfo.travelUnit,
      maxSnapDistance: maxSnap,
      bound: false,
    });
  }

  const findGraphUidNear = (point) => {
    let bestUid = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const vertex of graph.vertices) {
      const distance = distanceBetween(point, vertex.point);
      if (
        distance < bestDistance - 1e-12 ||
        (Math.abs(distance - bestDistance) <= 1e-12 && (bestUid === -1 || vertex.uid < bestUid))
      ) {
        bestDistance = distance;
        bestUid = vertex.uid;
      }
    }
    return bestDistance <= VERTEX_EPS ? bestUid : -1;
  };

  const kindRank = { location: 0, junction: 1, "road-vertex": 2, "road-segment": 3 };
  const findNearestDanglingTarget = (point, ownRoadId) => {
    let best = null;
    const consider = (candidate) => {
      if (best === null) {
        best = candidate;
        return;
      }
      const diff = candidate.distancePx - best.distancePx;
      if (diff < -1e-9) {
        best = candidate;
        return;
      }
      if (Math.abs(diff) <= 1e-9) {
        const rankDiff = kindRank[candidate.kind] - kindRank[best.kind];
        if (rankDiff < 0 || (rankDiff === 0 && String(candidate.id).localeCompare(String(best.id)) < 0)) {
          best = candidate;
        }
      }
    };
    for (const location of Array.isArray(map?.locations) ? map.locations : []) {
      if (!location || !isFinitePoint(location)) continue;
      consider({
        kind: "location",
        id: location.id,
        label: location.name || location.id,
        distancePx: distanceBetween(point, { x: location.x, y: location.y }),
      });
    }
    for (const junction of Array.isArray(map?.junctions) ? map.junctions : []) {
      if (!junction || !isFinitePoint(junction)) continue;
      consider({
        kind: "junction",
        id: junction.id,
        label: junction.name || junction.id,
        distancePx: distanceBetween(point, { x: junction.x, y: junction.y }),
      });
    }
    for (const entry of resolvedRoads) {
      if (entry.road.id === ownRoadId) continue;
      const roadName = entry.road.name || entry.road.id;
      for (let i = 0; i < entry.points.length; i += 1) {
        consider({
          kind: "road-vertex",
          id: `${entry.road.id}#${i}`,
          label: `${roadName} · 顶点 #${i + 1}`,
          distancePx: distanceBetween(point, entry.points[i]),
        });
      }
      for (let i = 0; i < entry.points.length - 1; i += 1) {
        const a = entry.points[i];
        const b = entry.points[i + 1];
        if (distanceBetween(a, b) <= GEOM_EPS) continue;
        const projection = projectPointOntoSegment(point, a, b);
        consider({
          kind: "road-segment",
          id: `${entry.road.id}@${i}`,
          label: `${roadName} · 线段 #${i + 1}`,
          distancePx: projection.distance,
        });
      }
    }
    return best;
  };

  const danglingEndpoints = [];
  for (const entry of resolvedRoads) {
    const pointCount = entry.points.length;
    if (pointCount < 2) continue;
    for (const pointIndex of [0, pointCount - 1]) {
      const ref = resolveVertexRef(map, entry.road.pointRefs?.[pointIndex]);
      if (ref !== null) continue;
      const point = entry.points[pointIndex];
      const uid = findGraphUidNear(point);
      if (uid !== -1 && (degree[uid] ?? 0) > 1) continue;
      const nearest = findNearestDanglingTarget(point, entry.road.id);
      if (nearest === null) continue;
      if (nearest.distancePx <= VERTEX_EPS || nearest.distancePx > danglingThresholdPx + 1e-9) continue;
      danglingEndpoints.push({
        roadId: entry.road.id,
        roadName: entry.road.name,
        pointIndex,
        x: point.x,
        y: point.y,
        nearestKind: nearest.kind,
        nearestId: nearest.id,
        nearestLabel: nearest.label,
        distancePx: nearest.distancePx,
      });
    }
  }

  return {
    nodes,
    components,
    componentCount: components.length,
    isolatedLocations,
    danglingEndpoints,
  };
}

function clampThreshold(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * 为全部未绑定道路端点生成确定性吸附候选（每个端点至多一个最优目标）。
 * 目标优先级：地点 > 已有连接点 > 其他道路已有顶点 > 其他道路线段。
 */
export function computeAutoBindCandidates(map, options = {}) {
  const roads = Array.isArray(map?.roads) ? map.roads : [];
  const locations = Array.isArray(map?.locations) ? map.locations : [];
  const junctions = Array.isArray(map?.junctions) ? map.junctions : [];
  const thresholdPx = clampThreshold(
    options && typeof options === "object" ? options.thresholdPx : undefined,
    DEFAULT_AUTO_BIND_THRESHOLD,
  );
  const resolvedByRoadId = new Map();
  for (const road of roads) {
    resolvedByRoadId.set(road.id, resolveRoadPoints(map, road));
  }

  const candidates = [];
  const endpointKeys = [];
  const tryCandidate = (road, pointIndex, x, y) => {
    let best = null;
    const consider = (candidate) => {
      if (candidate.distancePx > thresholdPx + GEOM_EPS) return;
      if (
        best === null ||
        candidate.priority < best.priority ||
        (candidate.priority === best.priority && candidate.distancePx < best.distancePx - 1e-9)
      ) {
        best = candidate;
      } else if (
        candidate.priority === best.priority &&
        Math.abs(candidate.distancePx - best.distancePx) <= 1e-9 &&
        `${candidate.targetId}`.localeCompare(`${best.targetId}`) < 0
      ) {
        best = candidate;
      }
    };

    for (const location of locations) {
      if (!location || !isFinitePoint(location)) continue;
      consider({
        priority: 0,
        kind: "location",
        targetId: location.id,
        targetLabel: location.name || location.id,
        distancePx: distanceBetween({ x, y }, { x: location.x, y: location.y }),
        snapX: location.x,
        snapY: location.y,
        ref: { kind: "location", id: location.id },
      });
    }
    for (const junction of junctions) {
      if (!junction || !isFinitePoint(junction)) continue;
      consider({
        priority: 1,
        kind: "junction",
        targetId: junction.id,
        targetLabel: junction.name || junction.id,
        distancePx: distanceBetween({ x, y }, { x: junction.x, y: junction.y }),
        snapX: junction.x,
        snapY: junction.y,
        ref: { kind: "junction", id: junction.id },
      });
    }
    for (const other of roads) {
      if (other.id === road.id) continue;
      const points = resolvedByRoadId.get(other.id) ?? [];
      const roadName = other.name || other.id;
      for (let i = 0; i < points.length; i += 1) {
        const targetPoint = points[i];
        const targetRef = resolveVertexRef(map, other.pointRefs?.[i]);
        consider({
          priority: 2,
          kind: "road-vertex",
          targetId: `${other.id}#${i}`,
          targetLabel: `${roadName} · 顶点 #${i + 1}`,
          distancePx: distanceBetween({ x, y }, targetPoint),
          snapX: targetPoint.x,
          snapY: targetPoint.y,
          ref: targetRef === null ? null : { kind: targetRef.kind, id: targetRef.id },
          targetRoadId: other.id,
          targetPointIndex: i,
        });
      }
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i];
        const b = points[i + 1];
        if (distanceBetween(a, b) <= GEOM_EPS) continue;
        const projection = projectPointOntoSegment({ x, y }, a, b);
        consider({
          priority: 3,
          kind: "road-segment",
          targetId: `${other.id}@${i}`,
          targetLabel: `${roadName} · 线段 #${i + 1}`,
          distancePx: projection.distance,
          snapX: projection.x,
          snapY: projection.y,
          ref: null,
          targetRoadId: other.id,
          targetEdgeIndex: i,
        });
      }
    }
    if (best === null) return;
    candidates.push({
      roadId: road.id,
      roadName: road.name,
      pointIndex,
      x,
      y,
      kind: best.kind,
      targetKind: best.kind,
      targetId: best.targetId,
      targetLabel: best.targetLabel,
      distancePx: best.distancePx,
      distance: best.distancePx,
      snapX: best.snapX,
      snapY: best.snapY,
      ref: best.ref,
      ...(best.targetRoadId !== undefined ? { targetRoadId: best.targetRoadId } : {}),
      ...(best.targetPointIndex !== undefined ? { targetPointIndex: best.targetPointIndex } : {}),
      ...(best.targetEdgeIndex !== undefined ? { targetEdgeIndex: best.targetEdgeIndex } : {}),
    });
  };

  for (const road of roads) {
    const points = resolvedByRoadId.get(road.id) ?? [];
    const count = points.length;
    if (count < 2) continue;
    for (const pointIndex of [0, count - 1]) {
      const ref = road.pointRefs?.[pointIndex];
      if (ref !== undefined && ref !== null) continue;
      const point = points[pointIndex];
      endpointKeys.push({ road, pointIndex, point });
    }
  }
  for (const { road, pointIndex, point } of endpointKeys) {
    tryCandidate(road, pointIndex, point.x, point.y);
  }
  candidates.sort((a, b) => {
    const priority = { location: 0, junction: 1, "road-vertex": 2, "road-segment": 3 };
    const pa = priority[a.kind] ?? 9;
    const pb = priority[b.kind] ?? 9;
    if (pa !== pb) return pa - pb;
    if (Math.abs(a.distancePx - b.distancePx) > 1e-9) return a.distancePx - b.distancePx;
    const roadDiff = String(a.roadId).localeCompare(String(b.roadId));
    if (roadDiff !== 0) return roadDiff;
    if (a.pointIndex !== b.pointIndex) return a.pointIndex - b.pointIndex;
    return String(a.targetId).localeCompare(String(b.targetId));
  });
  return candidates;
}
