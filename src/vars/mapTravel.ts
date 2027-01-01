/**
 * 地图移动、寻路、时钟插值与精确相遇检测引擎（纯逻辑，零 IO，禁依赖 truth/agents/server/application/scheduler）。
 *
 * 职责：
 * - 动态规则求值（levelRules / speedFactorRules / passableWhen）
 * - 群体通行判定（区域全员能力、道路/地点全员能力 + 至少一人满足 TAG）
 * - 属性优先级解析（地点 / 道路 > 小区域 > 大区域）
 * - 移速计算（个体 speedExpr 回退 baseSpeed，群体 min/avg/max）
 * - 双模式寻路（straight 多边形边精确切分；road 统一混合最快寻路：道路图 + 离线直达/接驳 + Dijkstra）
 * - 时钟插值（按已规划路段实时计算当前坐标、所属区域与有效 level）
 * - 精确相遇检测（同图线性轨迹解析求根，跳过同坐标异室内名静止实体）
 */
import { evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import { hasAllAbilities } from "./abilities.js";
import {
  DEFAULT_TRAVEL_BASE_SPEED,
  distanceBetween,
  findContainingRegions,
  mapHierarchyChain,
  readUnwrappedPath,
  regionChain,
  resolveCharacterMapPosition,
  resolveMapRoadPoints,
  resolveMapTravelScale,
  type MapBarrier,
  type MapDistanceUnit,
  type MapDefinition,
  type MapLevelRule,
  type MapLocation,
  type MapPoint,
  type MapRoadPointRef,
  type MapRegion,
  type MapRoad,
  type MapsRegistry,
  type MapSpeedFactorRule,
  type MapSpeedUnit,
  type MapTravelConfig,
} from "./maps.js";
import { compileTriggerExpr } from "./triggerExpr.js";

// ---------------------------------------------------------------------------
// 公共类型
// ---------------------------------------------------------------------------

export interface TravelerEvalContext {
  cid: string;
  actorTree: Record<string, unknown>;
  abilities: readonly string[];
  readerScope: ReaderScope;
}

export interface MapEvalRoots {
  world: Record<string, unknown>;
  characters: Record<string, unknown>;
}

export interface TravelSegment {
  from: MapPoint;
  to: MapPoint;
  length: number;
  startMinute: number;
  endMinute: number;
  speedFactor: number;
  roadId: string | null;
  regionId: string | null;
  level: number | null;
}

export interface CharacterTravelState {
  mapId: string;
  startedAt: number;
  arriveAt: number;
  speed: number;
  segments: TravelSegment[];
  destination: {
    x: number;
    y: number;
    locationId: string | null;
    locationName: string;
  };
  companionCids: string[];
  peacefulWakeCount: number;
}

export type TravelPlanResult =
  | {
      ok: true;
      totalDistance: number;
      distanceUnit: MapDistanceUnit | null;
      speedUnit: MapSpeedUnit | null;
      rawPixelDistance: number;
      speed: number;
      travelMinutes: number;
      segments: TravelSegment[];
      usedRoadIds: string[];
      passedRegionIds: string[];
    }
  | {
      ok: false;
      reason: string;
      blockedBy?: {
        kind: "region" | "road" | "location" | "barrier" | "snap";
        id?: string;
        name?: string;
      };
    };

export interface PassabilityResult {
  ok: boolean;
  reason?: string;
}

export interface EffectivePointAttributes {
  level: number | null;
  speedFactor: number;
  regionId: string | null;
  regionName: string | null;
  regionChain: MapRegion[];
}

export interface PlanMapTravelOptions {
  map: MapDefinition;
  from: MapPoint;
  to: MapPoint;
  travelers: readonly TravelerEvalContext[];
  roots: MapEvalRoots;
  config?: MapTravelConfig;
  destinationLocation?: MapLocation;
}

export interface SampledTravelPosition {
  arrived: boolean;
  x: number;
  y: number;
  regionId: string | null;
  regionName: string | null;
  level: number | null;
  roadId: string | null;
  progress: number;
}

export interface EncounterEntityInput {
  key: string;
  mapId: string;
  locationName: string;
  staticPos: MapPoint;
  travel: CharacterTravelState | null;
}

export interface EncounterHit {
  time: number;
  exactTime: number;
  mapId: string;
  keyA: string;
  keyB: string;
  posA: MapPoint;
  posB: MapPoint;
  distance: number;
}

// ---------------------------------------------------------------------------
// 常量与基础几何工具
// ---------------------------------------------------------------------------

const EPS = 1e-9;
const VERTEX_EPS = 1e-4;
const STATIC_POS_EPS = 1e-6;
const EMPTY_ROOTS: MapEvalRoots = { world: {}, characters: {} };

function midpoint(a: MapPoint, b: MapPoint): MapPoint {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

function lerpPoint(a: MapPoint, b: MapPoint, t: number): MapPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function cross2(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function sortAndDedupeParams(params: number[], tol = EPS): number[] {
  const sorted = params
    .filter((t) => Number.isFinite(t) && t >= -tol && t <= 1 + tol)
    .map((t) => (t < 0 ? 0 : t > 1 ? 1 : t))
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) {
    if (out.length === 0 || t - out[out.length - 1]! > tol) {
      out.push(t);
    }
  }
  return out;
}

interface SegmentIntersectionResult {
  t: number;
  u: number;
  point: MapPoint;
}

function segmentIntersection(
  a: MapPoint,
  b: MapPoint,
  c: MapPoint,
  d: MapPoint,
): SegmentIntersectionResult | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = cross2(rx, ry, sx, sy);
  if (Math.abs(denom) <= 1e-12) return null;
  const cax = c.x - a.x;
  const cay = c.y - a.y;
  const t = cross2(cax, cay, sx, sy) / denom;
  const u = cross2(cax, cay, rx, ry) / denom;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  const tc = Math.max(0, Math.min(1, t));
  const uc = Math.max(0, Math.min(1, u));
  return { t: tc, u: uc, point: lerpPoint(a, b, tc) };
}

/** 线段相交或共线重叠（含端点接触与退化线段上的点）。 */
function segmentsIntersectOrOverlap(
  a: MapPoint,
  b: MapPoint,
  c: MapPoint,
  d: MapPoint,
): boolean {
  if (segmentIntersection(a, b, c, d) !== null) return true;
  const pointOnSegment = (p: MapPoint, s: MapPoint, e: MapPoint): boolean =>
    projectPointOntoSegment(p, s, e).distance <= EPS;
  return (
    pointOnSegment(a, c, d) ||
    pointOnSegment(b, c, d) ||
    pointOnSegment(c, a, b) ||
    pointOnSegment(d, a, b)
  );
}

interface ProjectionResult {
  point: MapPoint;
  t: number;
  distance: number;
}

function projectPointOntoSegment(p: MapPoint, a: MapPoint, b: MapPoint): ProjectionResult {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPS * EPS) {
    return { point: { x: a.x, y: a.y }, t: 0, distance: distanceBetween(p, a) };
  }
  const rawT = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const point = { x: a.x + t * dx, y: a.y + t * dy };
  return { point, t, distance: distanceBetween(p, point) };
}

/** 收集线段 a -> b 与地图全部区域多边形边的交点参数 t ∈ [0, 1]（已排序去重，含 0 和 1）。 */
function splitParamsAgainstRegions(a: MapPoint, b: MapPoint, map: MapDefinition): number[] {
  const params: number[] = [0, 1];
  for (const region of map.regions) {
    const poly = region.polygon;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const c = poly[j]!;
      const d = poly[i]!;
      const hit = segmentIntersection(a, b, c, d);
      if (hit !== null) {
        params.push(hit.t);
        continue;
      }
      // 共线重叠时纳入落在线段上的多边形顶点参数
      const pc = projectPointOntoSegment(c, a, b);
      if (pc.distance <= EPS) params.push(pc.t);
      const pd = projectPointOntoSegment(d, a, b);
      if (pd.distance <= EPS) params.push(pd.t);
    }
  }
  return sortAndDedupeParams(params, EPS);
}

// ---------------------------------------------------------------------------
// 动态规则求值
// ---------------------------------------------------------------------------

function evalExpr(
  expr: string,
  roots: MapEvalRoots,
  actorTree?: Record<string, unknown>,
  exposeActorFields = false,
): unknown {
  const compiled = compileTriggerExpr(expr);
  if (actorTree === undefined) {
    return compiled.evaluate({
      world: roots.world,
      characters: roots.characters,
    });
  }
  const bindings: Record<string, unknown> = { actor: actorTree };
  const bindingOwners: Record<string, unknown> = { actor: actorTree };
  if (exposeActorFields) {
    for (const [key, value] of Object.entries(actorTree)) {
      if (key === "world" || key === "characters" || key === "sys" || key === "actor") continue;
      bindings[key] = value;
      bindingOwners[key] = actorTree;
    }
  }
  return compiled.evaluate({
    world: roots.world,
    characters: roots.characters,
    bindings,
    bindingOwners,
  });
}

function matchLevelRule(
  rules: readonly MapLevelRule[] | undefined,
  roots: MapEvalRoots,
  actorTree?: Record<string, unknown>,
): number | undefined {
  if (rules === undefined || rules.length === 0) return undefined;
  for (const rule of rules) {
    if (Boolean(evalExpr(rule.when, roots, actorTree))) {
      return rule.level;
    }
  }
  return undefined;
}

function matchSpeedFactorRule(
  rules: readonly MapSpeedFactorRule[] | undefined,
  roots: MapEvalRoots,
  actorTree?: Record<string, unknown>,
): number | undefined {
  if (rules === undefined || rules.length === 0) return undefined;
  for (const rule of rules) {
    if (Boolean(evalExpr(rule.when, roots, actorTree))) {
      return rule.speedFactor;
    }
  }
  return undefined;
}

/** 按规则顺序求值动态 level；无命中返回 baseLevel。 */
export function evaluateEntityLevel(
  baseLevel: number | null,
  rules: readonly MapLevelRule[] | undefined,
  roots: MapEvalRoots,
  actorTree?: Record<string, unknown>,
): number | null {
  const matched = matchLevelRule(rules, roots, actorTree);
  return matched !== undefined ? matched : baseLevel;
}

/** 按规则顺序求值动态移速系数；无命中返回 baseFactor。 */
export function evaluateEntitySpeedFactor(
  baseFactor: number,
  rules: readonly MapSpeedFactorRule[] | undefined,
  roots: MapEvalRoots,
  actorTree?: Record<string, unknown>,
): number {
  const matched = matchSpeedFactorRule(rules, roots, actorTree);
  return matched !== undefined ? matched : baseFactor;
}

/** 求值可通行性：若设 passableWhen，则所有旅行者均须求值为真；否则返回 basePassable ?? true。 */
export function evaluateEntityPassable(
  basePassable: boolean | undefined,
  passableWhen: string | undefined,
  roots: MapEvalRoots,
  actorTrees: readonly Record<string, unknown>[],
): boolean {
  if (passableWhen !== undefined && passableWhen.trim() !== "") {
    if (actorTrees.length === 0) {
      return Boolean(evalExpr(passableWhen, roots));
    }
    return actorTrees.every((tree) => Boolean(evalExpr(passableWhen, roots, tree)));
  }
  return basePassable ?? true;
}

// ---------------------------------------------------------------------------
// 群体通行判定
// ---------------------------------------------------------------------------

function checkAbilitiesForAll(
  label: string,
  requiredAbilities: readonly string[] | undefined,
  travelers: readonly TravelerEvalContext[],
): PassabilityResult {
  if (requiredAbilities === undefined || requiredAbilities.length === 0) {
    return { ok: true };
  }
  for (const traveler of travelers) {
    if (!hasAllAbilities(new Set(traveler.abilities), requiredAbilities)) {
      return {
        ok: false,
        reason: `${label} 需要能力 [${requiredAbilities.join("、")}]，成员 "${traveler.cid}" 不满足`,
      };
    }
  }
  return { ok: true };
}

function checkTagsForAny(
  label: string,
  tags: readonly { name: string; level: number }[] | undefined,
  travelers: readonly TravelerEvalContext[],
): PassabilityResult {
  if (tags === undefined || tags.length === 0) {
    return { ok: true };
  }
  for (const traveler of travelers) {
    if (evaluateTagFilter({ content: null, tags }, traveler.readerScope).status === "pass") {
      return { ok: true };
    }
  }
  return {
    ok: false,
    reason: `${label} 需要至少一名成员掌握对应情报/TAG 才可通行`,
  };
}

/** 区域群体通行判定：静态/动态 passable 全员为真 + requiredAbilities 全员持有（区域不做 TAG 通行校验）。 */
export function checkGroupRegionPassable(
  region: MapRegion,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): PassabilityResult {
  const actorTrees = travelers.map((t) => t.actorTree);
  if (!evaluateEntityPassable(region.passable, region.passableWhen, roots, actorTrees)) {
    return { ok: false, reason: `区域 "${region.name}" 当前不可通行` };
  }
  return checkAbilitiesForAll(`区域 "${region.name}"`, region.requiredAbilities, travelers);
}

/** 道路群体通行判定：静态/动态 passable 全员为真 + requiredAbilities 全员持有 + tags 至少一人通过。 */
export function checkGroupRoadPassable(
  road: MapRoad,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): PassabilityResult {
  const actorTrees = travelers.map((t) => t.actorTree);
  if (!evaluateEntityPassable(road.passable, road.passableWhen, roots, actorTrees)) {
    return { ok: false, reason: `道路 "${road.name}" 当前不可通行` };
  }
  const abRes = checkAbilitiesForAll(`道路 "${road.name}"`, road.requiredAbilities, travelers);
  if (!abRes.ok) return abRes;
  return checkTagsForAny(`道路 "${road.name}"`, road.tags, travelers);
}

/** 地点群体通行判定：静态/动态 passable 全员为真 + requiredAbilities 全员持有 + tags 至少一人通过。 */
export function checkGroupLocationPassable(
  loc: MapLocation,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): PassabilityResult {
  const actorTrees = travelers.map((t) => t.actorTree);
  if (!evaluateEntityPassable(loc.passable, loc.passableWhen, roots, actorTrees)) {
    return { ok: false, reason: `地点 "${loc.name}" 当前不可通行` };
  }
  const abRes = checkAbilitiesForAll(`地点 "${loc.name}"`, loc.requiredAbilities, travelers);
  if (!abRes.ok) return abRes;
  return checkTagsForAny(`地点 "${loc.name}"`, loc.tags, travelers);
}

/**
 * 不可通行线群体跨越判定：静态/动态放行或全员具备所需能力时允许离线直接跨越，否则仅可沿道路跨越。
 */
export function checkGroupBarrierCrossable(
  barrier: MapBarrier,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): PassabilityResult {
  if (barrier.passable === true) return { ok: true };
  const passableWhen = barrier.passableWhen;
  if (passableWhen !== undefined && passableWhen.trim() !== "") {
    const actorTrees = travelers.map((traveler) => traveler.actorTree);
    const opened =
      actorTrees.length === 0
        ? Boolean(evalExpr(passableWhen, roots))
        : actorTrees.every((tree) => Boolean(evalExpr(passableWhen, roots, tree)));
    if (opened) return { ok: true };
  }
  const requiredAbilities = barrier.requiredAbilities;
  if (requiredAbilities !== undefined && requiredAbilities.length > 0 && travelers.length > 0) {
    let allSatisfied = true;
    for (const traveler of travelers) {
      if (!hasAllAbilities(new Set(traveler.abilities), requiredAbilities)) {
        allSatisfied = false;
        break;
      }
    }
    if (allSatisfied) return { ok: true };
  }
  const required = requiredAbilities;
  const reason =
    required !== undefined && required.length > 0
      ? `不可通行线 "${barrier.name}" 阻挡通行（仅可沿道路跨越，或全员具备 [${required.join("、")}]）`
      : `不可通行线 "${barrier.name}" 阻挡通行（仅可沿道路跨越）`;
  return { ok: false, reason };
}

// ---------------------------------------------------------------------------
// 属性优先级解析（地点 / 道路 > 小区域 > 大区域）
// ---------------------------------------------------------------------------

/** 解析坐标点有效属性（regionChain 按最内层到最外层排列）。 */
export function resolveEffectivePointAttributes(
  map: MapDefinition,
  point: MapPoint,
  roots: MapEvalRoots,
  options?: {
    actorTree?: Record<string, unknown>;
    road?: MapRoad;
    roadSegmentIndex?: number;
    location?: MapLocation;
  },
): EffectivePointAttributes {
  const actorTree = options?.actorTree;
  const loc = options?.location;
  const road = options?.road;
  const roadSegIdx = options?.roadSegmentIndex;

  let chain: MapRegion[];
  if (loc?.regionId !== undefined && loc.regionId !== null) {
    chain = regionChain(map, loc.regionId).reverse();
  } else {
    chain = findContainingRegions(map, point);
  }

  let level: number | null = null;
  if (loc !== undefined) {
    const locLevel = evaluateEntityLevel(loc.level ?? null, loc.levelRules, roots, actorTree);
    if (locLevel !== null) level = locLevel;
  }
  if (level === null && road !== undefined) {
    const roadLevel = evaluateEntityLevel(road.level ?? null, road.levelRules, roots, actorTree);
    if (roadLevel !== null) level = roadLevel;
  }
  if (level === null) {
    for (const region of chain) {
      const rLevel = evaluateEntityLevel(region.level, region.levelRules, roots, actorTree);
      if (rLevel !== null) {
        level = rLevel;
        break;
      }
    }
  }

  let speedFactor: number | undefined;
  if (loc !== undefined) {
    const locRule = matchSpeedFactorRule(loc.speedFactorRules, roots, actorTree);
    if (locRule !== undefined) speedFactor = locRule;
    else if (loc.speedFactor !== undefined) speedFactor = loc.speedFactor;
  }
  if (speedFactor === undefined && road !== undefined) {
    const roadRule = matchSpeedFactorRule(road.speedFactorRules, roots, actorTree);
    if (roadRule !== undefined) {
      speedFactor = roadRule;
    } else if (roadSegIdx !== undefined && road.segmentFactors?.[roadSegIdx] !== undefined) {
      speedFactor = road.segmentFactors[roadSegIdx]!;
    } else if (road.speedFactor !== undefined) {
      speedFactor = road.speedFactor;
    }
  }
  if (speedFactor === undefined) {
    for (const region of chain) {
      const rRule = matchSpeedFactorRule(region.speedFactorRules, roots, actorTree);
      if (rRule !== undefined) {
        speedFactor = rRule;
        break;
      }
      if (region.speedFactor !== undefined) {
        speedFactor = region.speedFactor;
        break;
      }
    }
  }

  const innermost = chain[0];
  return {
    level,
    speedFactor: speedFactor ?? 1,
    regionId: innermost?.id ?? null,
    regionName: innermost?.name ?? null,
    regionChain: chain,
  };
}

// ---------------------------------------------------------------------------
// 移速计算
// ---------------------------------------------------------------------------

/** 计算单个旅行者移速：优先执行 speedExpr（支持 actor.* 与直接根键），非法或非正有限数时回退 baseSpeed。 */
export function computeActorSpeed(
  config: MapTravelConfig | undefined,
  roots: MapEvalRoots,
  actorTree: Record<string, unknown>,
): number {
  const fallback = config?.baseSpeed ?? DEFAULT_TRAVEL_BASE_SPEED;
  const expr = config?.speedExpr;
  if (expr === undefined || expr.trim() === "") return fallback;
  const raw = evalExpr(expr, roots, actorTree, true);
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return fallback;
}

/** 计算群体移速：按 groupSpeedMode（min / avg / max）聚合各成员移速。 */
export function computeGroupSpeed(
  config: MapTravelConfig | undefined,
  roots: MapEvalRoots,
  actorTrees: readonly Record<string, unknown>[],
): number {
  const fallback = config?.baseSpeed ?? DEFAULT_TRAVEL_BASE_SPEED;
  if (actorTrees.length === 0) return fallback;
  const speeds = actorTrees.map((tree) => computeActorSpeed(config, roots, tree));
  const mode = config?.groupSpeedMode ?? "min";
  if (mode === "max") {
    return Math.max(...speeds);
  }
  if (mode === "avg") {
    let sum = 0;
    for (const s of speeds) sum += s;
    return sum / speeds.length;
  }
  return Math.min(...speeds);
}

// ---------------------------------------------------------------------------
// 寻路辅助：直线切分与道路图 Dijkstra
// ---------------------------------------------------------------------------

type StraightLegResult =
  | { ok: true; segments: TravelSegment[] }
  | {
      ok: false;
      reason: string;
      blockedBy: { kind: "region" | "barrier"; id: string; name: string };
    };

function buildStraightLeg(
  from: MapPoint,
  to: MapPoint,
  map: MapDefinition,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): StraightLegResult {
  if (distanceBetween(from, to) <= EPS) return { ok: true, segments: [] };

  for (const barrier of map.barriers ?? []) {
    if (barrier.points.length < 2) continue;
    const check = checkGroupBarrierCrossable(barrier, travelers, roots);
    if (check.ok) continue;
    for (let i = 0; i < barrier.points.length - 1; i += 1) {
      const c = barrier.points[i]!;
      const d = barrier.points[i + 1]!;
      if (!segmentsIntersectOrOverlap(from, to, c, d)) continue;
      return {
        ok: false,
        reason: check.reason ?? `不可通行线 "${barrier.name}" 阻挡通行（仅可沿道路跨越）`,
        blockedBy: { kind: "barrier", id: barrier.id, name: barrier.name },
      };
    }
  }

  const leadActorTree = travelers[0]?.actorTree;
  const params = splitParamsAgainstRegions(from, to, map);
  const segments: TravelSegment[] = [];

  for (let i = 0; i < params.length - 1; i += 1) {
    const p0 = lerpPoint(from, to, params[i]!);
    const p1 = lerpPoint(from, to, params[i + 1]!);
    const len = distanceBetween(p0, p1);
    if (len <= EPS) continue;
    const mid = midpoint(p0, p1);
    const containing = findContainingRegions(map, mid);
    const innermost = containing[0];
    if (innermost !== undefined) {
      const check = checkGroupRegionPassable(innermost, travelers, roots);
      if (!check.ok) {
        return {
          ok: false,
          reason: check.reason ?? `区域 "${innermost.name}" 当前不可通行`,
          blockedBy: { kind: "region", id: innermost.id, name: innermost.name },
        };
      }
    }
    const attrs = resolveEffectivePointAttributes(
      map,
      mid,
      roots,
      leadActorTree !== undefined ? { actorTree: leadActorTree } : undefined,
    );
    segments.push({
      from: p0,
      to: p1,
      length: len,
      startMinute: 0,
      endMinute: 0,
      speedFactor: attrs.speedFactor,
      roadId: null,
      regionId: attrs.regionId,
      level: attrs.level,
    });
  }

  return { ok: true, segments };
}

interface ExplicitRoadVertexRef {
  key: string;
  kind: "location" | "junction";
  id: string;
}

function resolveRoadVertexRef(
  map: MapDefinition,
  ref: MapRoadPointRef | null | undefined,
): ExplicitRoadVertexRef | null {
  if (ref === undefined || ref === null) return null;
  if (ref.kind === "location") {
    if (!(map.locations ?? []).some((location) => location.id === ref.id)) return null;
    return { key: `location:${ref.id}`, kind: "location", id: ref.id };
  }
  if (ref.kind === "junction") {
    if (!(map.junctions ?? []).some((junction) => junction.id === ref.id)) return null;
    return { key: `junction:${ref.id}`, kind: "junction", id: ref.id };
  }
  return null;
}

class VertexTable {
  private readonly eps: number;
  readonly points: MapPoint[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly keyed = new Map<string, number>();
  readonly keyInfo = new Map<number, ExplicitRoadVertexRef>();
  readonly keyRoadIds = new Map<number, Set<string>>();

  constructor(eps = VERTEX_EPS) {
    this.eps = eps;
  }

  private cellKey(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  private insert(point: MapPoint): number {
    const id = this.points.length;
    const cx = Math.floor(point.x / this.eps);
    const cy = Math.floor(point.y / this.eps);
    this.points.push({ x: point.x, y: point.y });
    const key = this.cellKey(cx, cy);
    const bucket = this.buckets.get(key);
    if (bucket !== undefined) bucket.push(id);
    else this.buckets.set(key, [id]);
    return id;
  }

  intern(point: MapPoint): number {
    const cx = Math.floor(point.x / this.eps);
    const cy = Math.floor(point.y / this.eps);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const list = this.buckets.get(this.cellKey(cx + dx, cy + dy));
        if (list === undefined) continue;
        for (const id of list) {
          if (distanceBetween(point, this.points[id]!) <= this.eps) {
            return id;
          }
        }
      }
    }
    return this.insert(point);
  }

  /** 显式绑定顶点按拓扑键合并，不参与几何近邻合并。 */
  internExplicit(ref: ExplicitRoadVertexRef, point: MapPoint): number {
    const existing = this.keyed.get(ref.key);
    if (existing !== undefined) return existing;
    const id = this.insert(point);
    this.keyed.set(ref.key, id);
    this.keyInfo.set(id, { ...ref });
    this.keyRoadIds.set(id, new Set());
    return id;
  }

  getKeyed(key: string): number | undefined {
    return this.keyed.get(key);
  }
}

interface RawRoadSeg {
  road: MapRoad;
  segIndex: number;
  a: MapPoint;
  b: MapPoint;
  aRef: ExplicitRoadVertexRef | null;
  bRef: ExplicitRoadVertexRef | null;
  bidirectional: boolean;
  splits: number[];
}

interface RoadGraphVertex {
  uid: number;
  key: string | null;
  kind: "location" | "junction" | null;
  refId: string | null;
  point: MapPoint;
  roadIds: Set<string>;
}

interface RoadGraphEdge {
  u: number;
  v: number;
  seg: RawRoadSeg;
  fromT: number;
  toT: number;
}

interface BuiltRoadGraph {
  table: VertexTable;
  vertices: RoadGraphVertex[];
  edges: RoadGraphEdge[];
}

interface GraphEdge {
  to: number;
  cost: number;
  segments: TravelSegment[];
}

function splitRoadPieceByRegions(
  from: MapPoint,
  to: MapPoint,
  road: MapRoad,
  segIndex: number,
  map: MapDefinition,
  roots: MapEvalRoots,
  leadActorTree?: Record<string, unknown>,
): TravelSegment[] {
  const params = splitParamsAgainstRegions(from, to, map);
  const out: TravelSegment[] = [];
  for (let i = 0; i < params.length - 1; i += 1) {
    const p0 = lerpPoint(from, to, params[i]!);
    const p1 = lerpPoint(from, to, params[i + 1]!);
    const len = distanceBetween(p0, p1);
    if (len <= EPS) continue;
    const mid = midpoint(p0, p1);
    const attrs = resolveEffectivePointAttributes(map, mid, roots, {
      ...(leadActorTree !== undefined ? { actorTree: leadActorTree } : {}),
      road,
      roadSegmentIndex: segIndex,
    });
    out.push({
      from: p0,
      to: p1,
      length: len,
      startMinute: 0,
      endMinute: 0,
      speedFactor: attrs.speedFactor,
      roadId: road.id,
      regionId: attrs.regionId,
      level: attrs.level,
    });
  }
  return out;
}

function reverseSegments(segments: readonly TravelSegment[]): TravelSegment[] {
  const out: TravelSegment[] = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const s = segments[i]!;
    out.push({
      from: { x: s.to.x, y: s.to.y },
      to: { x: s.from.x, y: s.from.y },
      length: s.length,
      startMinute: 0,
      endMinute: 0,
      speedFactor: s.speedFactor,
      roadId: s.roadId,
      regionId: s.regionId,
      level: s.level,
    });
  }
  return out;
}

function collectRawRoadSegs(
  map: MapDefinition,
  roads: readonly MapRoad[],
): { table: VertexTable; rawSegs: RawRoadSeg[] } {
  const table = new VertexTable(VERTEX_EPS);
  const rawSegs: RawRoadSeg[] = [];
  for (const road of roads) {
    const resolvedPoints = resolveMapRoadPoints(map, road);
    const refs = resolvedPoints.map((_, index) => resolveRoadVertexRef(map, road.pointRefs?.[index]));
    for (let i = 0; i < resolvedPoints.length; i += 1) {
      const ref = refs[i] ?? null;
      if (ref === null) continue;
      const uid = table.internExplicit(ref, resolvedPoints[i]!);
      table.keyRoadIds.get(uid)?.add(road.id);
    }
    const bidirectional = road.bidirectional !== false;
    for (let i = 0; i < resolvedPoints.length - 1; i += 1) {
      const a = resolvedPoints[i]!;
      const b = resolvedPoints[i + 1]!;
      if (distanceBetween(a, b) <= EPS) continue;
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

interface BarrierSegment {
  a: MapPoint;
  b: MapPoint;
}

function collectActiveBarrierSegments(
  map: MapDefinition,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): BarrierSegment[] {
  const segments: BarrierSegment[] = [];
  for (const barrier of map.barriers ?? []) {
    if (barrier.points.length < 2) continue;
    if (checkGroupBarrierCrossable(barrier, travelers, roots).ok) continue;
    for (let i = 0; i < barrier.points.length - 1; i += 1) {
      segments.push({ a: barrier.points[i]!, b: barrier.points[i + 1]! });
    }
  }
  return segments;
}

/**
 * 为道路线段补充起终点投影切分点：仅在不可通行线切分出的安全子区间内取投影，
 * 且投影与起终点之间的离线直线段必须不穿越禁行区域与激活的不可通行线。
 */
function addBarrierSafeRoadProjections(
  rawSegs: readonly RawRoadSeg[],
  from: MapPoint,
  to: MapPoint,
  activeBarrierSegs: readonly BarrierSegment[],
  map: MapDefinition,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
): void {
  const sources: readonly MapPoint[] = [from, to];
  for (const rawSeg of rawSegs) {
    const cuts: number[] = [];
    for (const barrierSeg of activeBarrierSegs) {
      const hit = segmentIntersection(rawSeg.a, rawSeg.b, barrierSeg.a, barrierSeg.b);
      if (hit !== null && hit.t > EPS && hit.t < 1 - EPS) cuts.push(hit.t);
      for (const endpoint of [barrierSeg.a, barrierSeg.b]) {
        const proj = projectPointOntoSegment(endpoint, rawSeg.a, rawSeg.b);
        if (proj.distance <= EPS && proj.t > EPS && proj.t < 1 - EPS) cuts.push(proj.t);
      }
    }
    const sortedCuts = sortAndDedupeParams(cuts, EPS);
    const boundaries = [0, ...sortedCuts, 1];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const t0 = boundaries[i]!;
      const t1 = boundaries[i + 1]!;
      const span = t1 - t0;
      if (span <= EPS) continue;
      const margin = Math.min(1e-3, span * 0.1);
      const safeStart = t0 <= 0 ? 0 : t0 + margin;
      const safeEnd = t1 >= 1 ? 1 : t1 - margin;
      if (safeEnd - safeStart <= EPS) continue;
      const p0 = lerpPoint(rawSeg.a, rawSeg.b, safeStart);
      const p1 = lerpPoint(rawSeg.a, rawSeg.b, safeEnd);
      for (const source of sources) {
        const proj = projectPointOntoSegment(source, p0, p1);
        const t = safeStart + proj.t * (safeEnd - safeStart);
        const leg = buildStraightLeg(source, proj.point, map, travelers, roots);
        if (!leg.ok) continue;
        rawSeg.splits.push(t);
      }
    }
  }
}

function splitRawRoadSegsAtIntersections(rawSegs: readonly RawRoadSeg[]): void {
  for (let i = 0; i < rawSegs.length; i += 1) {
    const si = rawSegs[i]!;
    for (let j = i + 1; j < rawSegs.length; j += 1) {
      const sj = rawSegs[j]!;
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

function resolveGraphVertexUid(
  table: VertexTable,
  seg: RawRoadSeg,
  point: MapPoint,
): number {
  if (seg.aRef !== null && distanceBetween(point, seg.a) <= VERTEX_EPS) {
    return table.internExplicit(seg.aRef, seg.a);
  }
  if (seg.bRef !== null && distanceBetween(point, seg.b) <= VERTEX_EPS) {
    return table.internExplicit(seg.bRef, seg.b);
  }
  return table.intern(point);
}

function buildRoadGraph(table: VertexTable, rawSegs: RawRoadSeg[]): BuiltRoadGraph {
  splitRawRoadSegsAtIntersections(rawSegs);
  const vertices: RoadGraphVertex[] = table.points.map((point, uid) => {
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
  const ensureRoad = (uid: number, roadId: string): void => {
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
  const edges: RoadGraphEdge[] = [];
  for (const seg of rawSegs) {
    const params = sortAndDedupeParams(seg.splits, EPS);
    for (let i = 0; i < params.length - 1; i += 1) {
      const fromT = params[i]!;
      const toT = params[i + 1]!;
      const p0 = lerpPoint(seg.a, seg.b, fromT);
      const p1 = lerpPoint(seg.a, seg.b, toT);
      if (distanceBetween(p0, p1) <= EPS) continue;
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
          point: { x: table.points[uid]!.x, y: table.points[uid]!.y },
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

function runDijkstra(
  adj: readonly GraphEdge[][],
  start: number,
  end: number,
): TravelSegment[] | null {
  if (start === end) return [];
  const n = adj.length;
  const dist = new Float64Array(n);
  dist.fill(Number.POSITIVE_INFINITY);
  const visited = new Uint8Array(n);
  const prevNode = new Int32Array(n);
  prevNode.fill(-1);
  const prevEdge = new Array<GraphEdge | null>(n).fill(null);

  dist[start] = 0;

  while (true) {
    let u = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && dist[i]! < best) {
        best = dist[i]!;
        u = i;
      }
    }
    if (u === -1 || u === end) break;
    visited[u] = 1;
    const edges = adj[u];
    if (edges === undefined) continue;
    for (const edge of edges) {
      if (visited[edge.to]) continue;
      const alt = best + edge.cost;
      if (alt < dist[edge.to]!) {
        dist[edge.to] = alt;
        prevNode[edge.to] = u;
        prevEdge[edge.to] = edge;
      }
    }
  }

  if (!Number.isFinite(dist[end]!)) return null;

  const chosenEdges: GraphEdge[] = [];
  let curr = end;
  while (curr !== start) {
    const edge = prevEdge[curr];
    const p = prevNode[curr]!;
    if (edge === null || edge === undefined || p < 0) return null;
    chosenEdges.push(edge);
    curr = p;
  }
  chosenEdges.reverse();

  const segments: TravelSegment[] = [];
  for (const edge of chosenEdges) {
    segments.push(...edge.segments);
  }
  return segments;
}

const OFFROAD_TIE_BIAS = 1 + 1e-6;
const MULTI_COMPONENT_ALL_PAIRS_MAX_VERTICES = 100;
const MULTI_COMPONENT_NEAREST_PAIRS = 8;

function segmentsTimeCost(segments: readonly TravelSegment[]): number {
  let cost = 0;
  for (const segment of segments) {
    cost += segment.length / segment.speedFactor;
  }
  return cost;
}

function finalizeTravelPlan(
  segments: TravelSegment[],
  map: MapDefinition,
  config: MapTravelConfig | undefined,
  roots: MapEvalRoots,
  travelers: readonly TravelerEvalContext[],
): TravelPlanResult {
  const speed = computeGroupSpeed(
    config,
    roots,
    travelers.map((t) => t.actorTree),
  );
  const scaleInfo = resolveMapTravelScale(map, config);
  const unitsPerPixel = scaleInfo.unitsPerPixelInTravelUnit;
  let rawPixelDistance = 0;
  let totalDistance = 0;
  let rawMinutes = 0;
  const minutesOf = (seg: TravelSegment): number => {
    if (scaleInfo.hasScale) {
      const segMeters = seg.length * scaleInfo.metersPerPixel!;
      const speedMetersPerMin = speed * scaleInfo.speedUnitMetersPerMinute;
      return segMeters / (speedMetersPerMin * seg.speedFactor);
    }
    return seg.length / (speed * seg.speedFactor);
  };
  for (const seg of segments) {
    rawPixelDistance += seg.length;
    const scaledLen = seg.length * unitsPerPixel;
    totalDistance += scaledLen;
    rawMinutes += minutesOf(seg);
  }
  const travelMinutes = totalDistance <= EPS ? 0 : Math.max(1, Math.ceil(rawMinutes));

  const scale = rawMinutes > EPS ? travelMinutes / rawMinutes : 0;
  let acc = 0;
  const timedSegments: TravelSegment[] = segments.map((seg, idx) => {
    const startMinute = acc;
    const scaledLen = seg.length * unitsPerPixel;
    const dur = minutesOf(seg) * scale;
    const endMinute = idx === segments.length - 1 ? travelMinutes : startMinute + dur;
    acc = endMinute;
    return { ...seg, length: scaledLen, startMinute, endMinute };
  });

  const usedRoadIds: string[] = [];
  const usedRoadSet = new Set<string>();
  const passedRegionIds: string[] = [];
  const passedRegionSet = new Set<string>();
  for (const seg of timedSegments) {
    if (seg.roadId !== null && !usedRoadSet.has(seg.roadId)) {
      usedRoadSet.add(seg.roadId);
      usedRoadIds.push(seg.roadId);
    }
    if (seg.regionId !== null && !passedRegionSet.has(seg.regionId)) {
      passedRegionSet.add(seg.regionId);
      passedRegionIds.push(seg.regionId);
    }
  }

  return {
    ok: true,
    totalDistance,
    distanceUnit: scaleInfo.travelUnit,
    speedUnit: scaleInfo.speedUnit,
    rawPixelDistance,
    speed,
    travelMinutes,
    segments: timedSegments,
    usedRoadIds,
    passedRegionIds,
  };
}

// ---------------------------------------------------------------------------
// 寻路主入口
// ---------------------------------------------------------------------------

/** 规划群体从 from 到 to 的移动路径（支持 straight / road 双模式）。 */
export function planMapTravel(options: PlanMapTravelOptions): TravelPlanResult {
  const { map, from, to, travelers, roots, config, destinationLocation } = options;

  if (destinationLocation !== undefined) {
    const locCheck = checkGroupLocationPassable(destinationLocation, travelers, roots);
    if (!locCheck.ok) {
      return {
        ok: false,
        reason: locCheck.reason ?? `地点 "${destinationLocation.name}" 当前不可通行`,
        blockedBy: {
          kind: "location",
          id: destinationLocation.id,
          name: destinationLocation.name,
        },
      };
    }
  }

  if (distanceBetween(from, to) <= EPS) {
    const containing = findContainingRegions(map, from);
    const innermost = containing[0];
    if (innermost !== undefined) {
      const regCheck = checkGroupRegionPassable(innermost, travelers, roots);
      if (!regCheck.ok) {
        return {
          ok: false,
          reason: regCheck.reason ?? `区域 "${innermost.name}" 当前不可通行`,
          blockedBy: { kind: "region", id: innermost.id, name: innermost.name },
        };
      }
    }
    const speed = computeGroupSpeed(
      config,
      roots,
      travelers.map((t) => t.actorTree),
    );
    const scaleInfo = resolveMapTravelScale(map, config);
    return {
      ok: true,
      totalDistance: 0,
      distanceUnit: scaleInfo.travelUnit,
      speedUnit: scaleInfo.speedUnit,
      rawPixelDistance: 0,
      speed,
      travelMinutes: 0,
      segments: [],
      usedRoadIds: [],
      passedRegionIds: innermost !== undefined ? [innermost.id] : [],
    };
  }

  const mode = map.routingMode ?? "straight";
  if (mode === "straight") {
    const leg = buildStraightLeg(from, to, map, travelers, roots);
    if (!leg.ok) return leg;
    return finalizeTravelPlan(leg.segments, map, config, roots, travelers);
  }

  // road 模式：统一混合最快寻路（道路 + 离线直达/接驳，按真实耗时最短选择）
  const directLeg = buildStraightLeg(from, to, map, travelers, roots);
  const passableRoads = map.roads.filter((r) => checkGroupRoadPassable(r, travelers, roots).ok);
  if (passableRoads.length === 0) {
    if (directLeg.ok) return finalizeTravelPlan(directLeg.segments, map, config, roots, travelers);
    return directLeg;
  }

  const { table: nodeTable, rawSegs } = collectRawRoadSegs(map, passableRoads);
  if (rawSegs.length === 0) {
    if (directLeg.ok) return finalizeTravelPlan(directLeg.segments, map, config, roots, travelers);
    return directLeg;
  }

  const activeBarrierSegs = collectActiveBarrierSegments(map, travelers, roots);
  addBarrierSafeRoadProjections(rawSegs, from, to, activeBarrierSegs, map, travelers, roots);

  const graph = buildRoadGraph(nodeTable, rawSegs);
  const vertexCount = graph.vertices.length;
  const START = vertexCount;
  const END = vertexCount + 1;
  const adj: GraphEdge[][] = Array.from({ length: vertexCount + 2 }, () => []);

  const leadActorTree = travelers[0]?.actorTree;
  for (const edge of graph.edges) {
    const { seg, fromT, toT, u, v } = edge;
    const p0 = lerpPoint(seg.a, seg.b, fromT);
    const p1 = lerpPoint(seg.a, seg.b, toT);
    const pieces = splitRoadPieceByRegions(
      p0,
      p1,
      seg.road,
      seg.segIndex,
      map,
      roots,
      leadActorTree,
    );
    if (pieces.length === 0) continue;
    let cost = 0;
    for (const piece of pieces) {
      cost += piece.length / piece.speedFactor;
    }
    adj[u]!.push({ to: v, cost, segments: pieces });
    if (seg.bidirectional) {
      adj[v]!.push({ to: u, cost, segments: reverseSegments(pieces) });
    }
  }

  const addOffroadEdge = (fromNode: number, toNode: number, segments: TravelSegment[]): void => {
    const cost = segmentsTimeCost(segments) * OFFROAD_TIE_BIAS;
    adj[fromNode]!.push({ to: toNode, cost, segments });
  };

  if (directLeg.ok) addOffroadEdge(START, END, directLeg.segments);

  // 起终点与每个路网顶点之间的离线接驳
  for (let u = 0; u < vertexCount; u += 1) {
    const vertexPoint = graph.vertices[u]!.point;
    if (distanceBetween(from, vertexPoint) <= EPS) {
      adj[START]!.push({ to: u, cost: 0, segments: [] });
    } else {
      const leg = buildStraightLeg(from, vertexPoint, map, travelers, roots);
      if (leg.ok) addOffroadEdge(START, u, leg.segments);
    }
    if (distanceBetween(vertexPoint, to) <= EPS) {
      adj[u]!.push({ to: END, cost: 0, segments: [] });
    } else {
      const leg = buildStraightLeg(vertexPoint, to, map, travelers, roots);
      if (leg.ok) addOffroadEdge(u, END, leg.segments);
    }
  }

  // 多连通分量道路网：异分量顶点对之间补离线转乘边
  const componentOf = new Int32Array(vertexCount).fill(-1);
  const components: number[][] = [];
  const roadAdj: number[][] = Array.from({ length: vertexCount }, () => []);
  for (const edge of graph.edges) {
    roadAdj[edge.u]!.push(edge.v);
    roadAdj[edge.v]!.push(edge.u);
  }
  for (let start = 0; start < vertexCount; start += 1) {
    if (componentOf[start] !== -1) continue;
    const component: number[] = [];
    const queue = [start];
    componentOf[start] = components.length;
    while (queue.length > 0) {
      const u = queue.shift()!;
      component.push(u);
      for (const next of roadAdj[u] ?? []) {
        if (componentOf[next] !== -1) continue;
        componentOf[next] = components.length;
        queue.push(next);
      }
    }
    components.push(component);
  }
  if (components.length > 1) {
    for (let ci = 0; ci < components.length; ci += 1) {
      for (let cj = ci + 1; cj < components.length; cj += 1) {
        const pairs: Array<{ u: number; v: number; distance: number }> = [];
        for (const u of components[ci]!) {
          for (const v of components[cj]!) {
            pairs.push({
              u,
              v,
              distance: distanceBetween(graph.vertices[u]!.point, graph.vertices[v]!.point),
            });
          }
        }
        pairs.sort((a, b) => a.distance - b.distance || a.u - b.u || a.v - b.v);
        const limit =
          vertexCount <= MULTI_COMPONENT_ALL_PAIRS_MAX_VERTICES
            ? pairs.length
            : Math.min(pairs.length, MULTI_COMPONENT_NEAREST_PAIRS);
        for (let i = 0; i < limit; i += 1) {
          const pair = pairs[i]!;
          const leg = buildStraightLeg(
            graph.vertices[pair.u]!.point,
            graph.vertices[pair.v]!.point,
            map,
            travelers,
            roots,
          );
          if (!leg.ok) continue;
          addOffroadEdge(pair.u, pair.v, leg.segments);
          addOffroadEdge(pair.v, pair.u, reverseSegments(leg.segments));
        }
      }
    }
  }

  const bestSegments = runDijkstra(adj, START, END);
  if (bestSegments !== null) {
    return finalizeTravelPlan(bestSegments, map, config, roots, travelers);
  }
  if (!directLeg.ok) return directLeg;
  return { ok: false, reason: "起点与终点之间无可达路径" };
}

// ---------------------------------------------------------------------------
// 道路拓扑诊断
// ---------------------------------------------------------------------------

export interface MapTopologyNode {
  id: string;
  x: number;
  y: number;
  degree: number;
  kind: "location" | "junction" | "intersection" | "endpoint" | "vertex";
  refId?: string;
  roadIds: string[];
}

export interface MapTopologyComponent {
  index: number;
  nodeCount: number;
  roadIds: string[];
}

export interface MapTopologyIsolatedLocation {
  locationId: string;
  name: string;
  x: number;
  y: number;
  nearestDistancePx: number | null;
  nearestDistanceScaled: number | null;
  distanceUnit: MapDistanceUnit | null;
  maxSnapDistance: number | null;
  bound: boolean;
}

export interface MapTopologyDanglingEndpoint {
  roadId: string;
  roadName: string;
  pointIndex: number;
  x: number;
  y: number;
  nearestKind: "location" | "junction" | "road-vertex" | "road-segment";
  nearestId: string;
  nearestLabel: string;
  distancePx: number;
}

export interface MapRoadTopologyAnalysis {
  nodes: MapTopologyNode[];
  components: MapTopologyComponent[];
  componentCount: number;
  isolatedLocations: MapTopologyIsolatedLocation[];
  danglingEndpoints: MapTopologyDanglingEndpoint[];
}

export interface AnalyzeMapRoadTopologyOptions {
  danglingThresholdPx?: number;
}

const DEFAULT_DANGLING_THRESHOLD_PX = 20;

function orderedRoadIds(roadIds: ReadonlySet<string>, roadOrder: ReadonlyMap<string, number>): string[] {
  return [...roadIds].sort((a, b) => {
    const ia = roadOrder.get(a) ?? Number.MAX_SAFE_INTEGER;
    const ib = roadOrder.get(b) ?? Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    return a.localeCompare(b);
  });
}

function pointToRoadSegmentsDistance(
  point: MapPoint,
  segments: readonly { a: MapPoint; b: MapPoint }[],
): number | null {
  if (segments.length === 0) return null;
  let best = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    const distance = projectPointOntoSegment(point, segment.a, segment.b).distance;
    if (distance < best) best = distance;
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * 分析地图道路拓扑：显式绑定节点、交叉/T 路口、连通分量、孤立地点与悬空接近端点。
 * 纯只读诊断，不改变地图定义。
 */
export function analyzeMapRoadTopology(
  map: MapDefinition,
  config?: MapTravelConfig,
  options?: AnalyzeMapRoadTopologyOptions,
): MapRoadTopologyAnalysis {
  const roads = map.roads ?? [];
  const roadOrder = new Map<string, number>();
  for (let i = 0; i < roads.length; i += 1) roadOrder.set(roads[i]!.id, i);
  const requestedThreshold = options?.danglingThresholdPx;
  const danglingThresholdPx =
    typeof requestedThreshold === "number" && Number.isFinite(requestedThreshold) && requestedThreshold >= 0
      ? requestedThreshold
      : DEFAULT_DANGLING_THRESHOLD_PX;

  const { table, rawSegs } = collectRawRoadSegs(map, roads);
  const graph = buildRoadGraph(table, rawSegs);
  const nodeCount = graph.vertices.length;
  const adjacency: number[][] = Array.from({ length: nodeCount }, () => []);
  const degree = new Array<number>(nodeCount).fill(0);
  for (const edge of graph.edges) {
    adjacency[edge.u]!.push(edge.v);
    adjacency[edge.v]!.push(edge.u);
    degree[edge.u] = (degree[edge.u] ?? 0) + 1;
    degree[edge.v] = (degree[edge.v] ?? 0) + 1;
  }

  let geometricIndex = 0;
  const nodeIdByUid: string[] = [];
  for (const vertex of graph.vertices) {
    if (vertex.key !== null) {
      nodeIdByUid[vertex.uid] = vertex.key;
    } else {
      geometricIndex += 1;
      nodeIdByUid[vertex.uid] = `node:${geometricIndex}`;
    }
  }

  const nodes: MapTopologyNode[] = graph.vertices.map((vertex) => {
    const d = degree[vertex.uid] ?? 0;
    const roadIds = orderedRoadIds(vertex.roadIds, roadOrder);
    if (vertex.kind !== null) {
      return {
        id: nodeIdByUid[vertex.uid]!,
        x: vertex.point.x,
        y: vertex.point.y,
        degree: d,
        kind: vertex.kind,
        ...(vertex.refId !== null ? { refId: vertex.refId } : {}),
        roadIds,
      };
    }
    let kind: "intersection" | "endpoint" | "vertex";
    if (d <= 1) kind = "endpoint";
    else if (d >= 3 || vertex.roadIds.size >= 2) kind = "intersection";
    else kind = "vertex";
    return {
      id: nodeIdByUid[vertex.uid]!,
      x: vertex.point.x,
      y: vertex.point.y,
      degree: d,
      kind,
      roadIds,
    };
  });

  const visited = new Uint8Array(nodeCount);
  const components: MapTopologyComponent[] = [];
  for (let start = 0; start < nodeCount; start += 1) {
    if (visited[start] === 1) continue;
    visited[start] = 1;
    const queue = [start];
    const componentRoadIds = new Set<string>();
    let count = 0;
    while (queue.length > 0) {
      const uid = queue.shift()!;
      count += 1;
      const vertex = graph.vertices[uid];
      if (vertex !== undefined) {
        for (const roadId of vertex.roadIds) componentRoadIds.add(roadId);
      }
      for (const next of adjacency[uid] ?? []) {
        if (visited[next] === 1) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    components.push({
      index: components.length,
      nodeCount: count,
      roadIds: orderedRoadIds(componentRoadIds, roadOrder),
    });
  }

  const resolvedRoads = roads.map((road) => ({
    road,
    points: resolveMapRoadPoints(map, road),
  }));
  const roadSegments: Array<{ a: MapPoint; b: MapPoint }> = [];
  for (const entry of resolvedRoads) {
    for (let i = 0; i < entry.points.length - 1; i += 1) {
      const a = entry.points[i]!;
      const b = entry.points[i + 1]!;
      if (distanceBetween(a, b) <= EPS) continue;
      roadSegments.push({ a, b });
    }
  }

  const boundLocationIds = new Set<string>();
  for (const road of roads) {
    for (let i = 0; i < road.points.length; i += 1) {
      const ref = resolveRoadVertexRef(map, road.pointRefs?.[i]);
      if (ref !== null && ref.kind === "location") boundLocationIds.add(ref.id);
    }
  }
  const scaleInfo = resolveMapTravelScale(map, config);
  const maxSnap = config?.roadSnapMaxDistance ?? null;
  const isolatedLocations: MapTopologyIsolatedLocation[] = [];
  for (const location of map.locations ?? []) {
    if (boundLocationIds.has(location.id)) continue;
    const point = { x: location.x, y: location.y };
    const nearestDistancePx = pointToRoadSegmentsDistance(point, roadSegments);
    let isolated = false;
    if (nearestDistancePx === null) {
      isolated = true;
    } else if (maxSnap !== null) {
      const scaled = nearestDistancePx * scaleInfo.unitsPerPixelInTravelUnit;
      if (scaled > maxSnap + EPS) isolated = true;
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

  const findGraphUidNear = (point: MapPoint): number => {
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

  const findNearestDanglingTarget = (
    point: MapPoint,
    ownRoadId: string,
  ): { kind: MapTopologyDanglingEndpoint["nearestKind"]; id: string; label: string; distancePx: number } | null => {
    const kindRank: Record<MapTopologyDanglingEndpoint["nearestKind"], number> = {
      location: 0,
      junction: 1,
      "road-vertex": 2,
      "road-segment": 3,
    };
    let best:
      | { kind: MapTopologyDanglingEndpoint["nearestKind"]; id: string; label: string; distancePx: number }
      | null = null;
    const consider = (candidate: {
      kind: MapTopologyDanglingEndpoint["nearestKind"];
      id: string;
      label: string;
      distancePx: number;
    }): void => {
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
        if (rankDiff < 0 || (rankDiff === 0 && candidate.id.localeCompare(best.id) < 0)) {
          best = candidate;
        }
      }
    };
    for (const location of map.locations ?? []) {
      consider({
        kind: "location",
        id: location.id,
        label: location.name || location.id,
        distancePx: distanceBetween(point, { x: location.x, y: location.y }),
      });
    }
    for (const junction of map.junctions ?? []) {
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
          distancePx: distanceBetween(point, entry.points[i]!),
        });
      }
      for (let i = 0; i < entry.points.length - 1; i += 1) {
        const a = entry.points[i]!;
        const b = entry.points[i + 1]!;
        if (distanceBetween(a, b) <= EPS) continue;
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

  const danglingEndpoints: MapTopologyDanglingEndpoint[] = [];
  for (const entry of resolvedRoads) {
    const pointCount = entry.points.length;
    if (pointCount < 2) continue;
    const endpointIndices = [0, pointCount - 1];
    for (const pointIndex of endpointIndices) {
      const ref = resolveRoadVertexRef(map, entry.road.pointRefs?.[pointIndex]);
      if (ref !== null) continue;
      const point = entry.points[pointIndex]!;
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

// ---------------------------------------------------------------------------
// 时钟插值
// ---------------------------------------------------------------------------

/** 按游戏时钟插值计算旅途中实体的坐标、所属区域与有效 level。 */
export function sampleTravelAtClock(
  travel: CharacterTravelState,
  clock: number,
  map?: MapDefinition,
  roots?: MapEvalRoots,
  actorTree?: Record<string, unknown>,
): SampledTravelPosition {
  const effectiveRoots = roots ?? EMPTY_ROOTS;

  if (clock >= travel.arriveAt || travel.segments.length === 0) {
    const destPt: MapPoint = { x: travel.destination.x, y: travel.destination.y };
    if (map !== undefined) {
      const loc =
        travel.destination.locationId !== null
          ? map.locations.find((l) => l.id === travel.destination.locationId)
          : undefined;
      const attrs = resolveEffectivePointAttributes(map, destPt, effectiveRoots, {
        ...(actorTree !== undefined ? { actorTree } : {}),
        ...(loc !== undefined ? { location: loc } : {}),
      });
      return {
        arrived: true,
        x: destPt.x,
        y: destPt.y,
        regionId: attrs.regionId,
        regionName: attrs.regionName,
        level: attrs.level,
        roadId: null,
        progress: 1,
      };
    }
    const last = travel.segments[travel.segments.length - 1];
    return {
      arrived: true,
      x: destPt.x,
      y: destPt.y,
      regionId: last?.regionId ?? null,
      regionName: null,
      level: last?.level ?? null,
      roadId: null,
      progress: 1,
    };
  }

  const totalDuration = travel.arriveAt - travel.startedAt;
  const elapsed = Math.max(0, clock - travel.startedAt);
  const progress = totalDuration > 0 ? Math.min(1, elapsed / totalDuration) : 1;

  let active = travel.segments[travel.segments.length - 1]!;
  for (const seg of travel.segments) {
    if (elapsed <= seg.endMinute + EPS) {
      active = seg;
      break;
    }
  }
  const segDur = active.endMinute - active.startMinute;
  const frac = segDur > EPS ? Math.max(0, Math.min(1, (elapsed - active.startMinute) / segDur)) : 1;
  const pos = lerpPoint(active.from, active.to, frac);

  if (map !== undefined) {
    const road =
      active.roadId !== null ? map.roads.find((r) => r.id === active.roadId) : undefined;
    const attrs = resolveEffectivePointAttributes(map, pos, effectiveRoots, {
      ...(actorTree !== undefined ? { actorTree } : {}),
      ...(road !== undefined ? { road } : {}),
    });
    return {
      arrived: false,
      x: pos.x,
      y: pos.y,
      regionId: attrs.regionId,
      regionName: attrs.regionName,
      level: attrs.level,
      roadId: active.roadId,
      progress,
    };
  }

  return {
    arrived: false,
    x: pos.x,
    y: pos.y,
    regionId: active.regionId,
    regionName: null,
    level: active.level,
    roadId: active.roadId,
    progress,
  };
}

// ---------------------------------------------------------------------------
// 多级位置 TAG 名（读取期现算）
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析角色树中的 travel 状态（兼容 JSON 字符串与已解析对象；字段不合法 = null）。 */
function parseTravelStateFromTree(charTree: unknown): CharacterTravelState | null {
  const raw = readUnwrappedPath(charTree, "travel");
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    if (raw.trim() === "") return null;
    try {
      candidate = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (!isPlainRecord(candidate)) return null;
  const mapId = candidate["mapId"];
  const startedAt = candidate["startedAt"];
  const arriveAt = candidate["arriveAt"];
  if (typeof mapId !== "string" || mapId.trim() === "") return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  if (typeof arriveAt !== "number" || !Number.isFinite(arriveAt)) return null;
  const segments = candidate["segments"];
  if (!Array.isArray(segments)) return null;
  const destination = candidate["destination"];
  if (!isPlainRecord(destination)) return null;
  const destX = destination["x"];
  const destY = destination["y"];
  if (typeof destX !== "number" || !Number.isFinite(destX)) return null;
  if (typeof destY !== "number" || !Number.isFinite(destY)) return null;
  for (const segment of segments) {
    if (!isPlainRecord(segment)) return null;
    const from = segment["from"];
    const to = segment["to"];
    if (!isPlainRecord(from) || !isPlainRecord(to)) return null;
    const coords = [from["x"], from["y"], to["x"], to["y"]];
    if (coords.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
    const startMinute = segment["startMinute"];
    const endMinute = segment["endMinute"];
    if (typeof startMinute !== "number" || !Number.isFinite(startMinute)) return null;
    if (typeof endMinute !== "number" || !Number.isFinite(endMinute)) return null;
  }
  return candidate as unknown as CharacterTravelState;
}

/** 追加一个位置 TAG 名：忽略空/空白字符串，按原字符串去重保序。 */
function pushLocationTagName(out: string[], seen: Set<string>, raw: string | null | undefined): void {
  if (raw === null || raw === undefined) return;
  if (raw.trim() === "") return;
  if (seen.has(raw)) return;
  seen.add(raw);
  out.push(raw);
}

/** 追加跨地图层级名：父地图名 → 父地图对应入口地点名 → … → 当前地图名。 */
function appendMapHierarchyTagNames(
  out: string[],
  seen: Set<string>,
  registry: MapsRegistry,
  map: MapDefinition,
): void {
  const chain = mapHierarchyChain(registry, map.id);
  for (let index = 0; index < chain.length; index += 1) {
    const current = chain[index]!;
    pushLocationTagName(out, seen, current.name);
    const child = chain[index + 1];
    if (child === undefined) continue;
    const parentLocationId = child.parentLocationId;
    if (parentLocationId === undefined || parentLocationId === null) continue;
    const entryLocation = current.locations.find((location) => location.id === parentLocationId);
    if (entryLocation !== undefined) pushLocationTagName(out, seen, entryLocation.name);
  }
}

/**
 * 角色当前位置的多级 TAG 名（读取期现算，纯函数）：
 * - 旅途未到达且在途时按当前时钟采样坐标并取当前地图与区域链；
 * - 静态坐标/已知地点命中时解析地图层级链（父地图名 → 入口地点名 → 当前地图名）与图内区域链（顶层 → 最内层）；
 * - 末尾追加当前地点叶子名 location.name；
 * - 未启用地图、未知地图或位置未命中任何地图/地点时仅保留有效的 location.name；
 * - 结果按原字符串去重保序，忽略空/空白名称。
 */
export function resolveCharacterLocationTagNames(
  charTree: unknown,
  registry: MapsRegistry,
  evalRoots: MapEvalRoots,
  clock: number,
): string[] {
  const position = resolveCharacterMapPosition(charTree, registry);
  const out: string[] = [];
  const seen = new Set<string>();
  const leafName = position.locationName;

  if (registry.maps.length === 0) {
    pushLocationTagName(out, seen, leafName);
    return out;
  }

  const travel = parseTravelStateFromTree(charTree);
  if (travel !== null && travel.segments.length > 0 && clock < travel.arriveAt) {
    const travelMap = registry.maps.find((map) => map.id === travel.mapId);
    if (travelMap !== undefined) {
      const sampled = sampleTravelAtClock(
        travel,
        clock,
        travelMap,
        evalRoots,
        isPlainRecord(charTree) ? charTree : undefined,
      );
      appendMapHierarchyTagNames(out, seen, registry, travelMap);
      const chain = sampled.regionId !== null ? regionChain(travelMap, sampled.regionId) : [];
      for (const region of chain) pushLocationTagName(out, seen, region.name);
      pushLocationTagName(out, seen, leafName);
      return out;
    }
  }

  if (position.source !== "none" && position.map !== null) {
    appendMapHierarchyTagNames(out, seen, registry, position.map);
    for (const region of position.regionChain) pushLocationTagName(out, seen, region.name);
  }
  pushLocationTagName(out, seen, leafName);
  return out;
}

// ---------------------------------------------------------------------------
// 精确接近相遇检测
// ---------------------------------------------------------------------------

function positionAtTime(entity: EncounterEntityInput, t: number): MapPoint {
  const travel = entity.travel;
  if (travel === null) return entity.staticPos;
  if (travel.segments.length === 0 || t >= travel.arriveAt) {
    return { x: travel.destination.x, y: travel.destination.y };
  }
  if (t <= travel.startedAt) {
    return { x: travel.segments[0]!.from.x, y: travel.segments[0]!.from.y };
  }
  const elapsed = t - travel.startedAt;
  let active = travel.segments[travel.segments.length - 1]!;
  for (const seg of travel.segments) {
    if (elapsed <= seg.endMinute + EPS) {
      active = seg;
      break;
    }
  }
  const segDur = active.endMinute - active.startMinute;
  const frac = segDur > EPS ? Math.max(0, Math.min(1, (elapsed - active.startMinute) / segDur)) : 1;
  return lerpPoint(active.from, active.to, frac);
}

function collectBreakpoints(
  a: EncounterEntityInput,
  b: EncounterEntityInput,
  windowStart: number,
  windowEnd: number,
): number[] {
  const raw: number[] = [windowStart, windowEnd];
  const push = (t: number): void => {
    if (Number.isFinite(t) && t >= windowStart - EPS && t <= windowEnd + EPS) {
      raw.push(Math.max(windowStart, Math.min(windowEnd, t)));
    }
  };
  for (const e of [a, b]) {
    if (e.travel === null) continue;
    push(e.travel.startedAt);
    push(e.travel.arriveAt);
    for (const seg of e.travel.segments) {
      push(e.travel.startedAt + seg.startMinute);
      push(e.travel.startedAt + seg.endMinute);
    }
  }
  raw.sort((x, y) => x - y);
  const out: number[] = [];
  for (const t of raw) {
    if (out.length === 0 || t - out[out.length - 1]! > EPS) {
      out.push(t);
    }
  }
  return out;
}

function earliestSubIntervalHit(
  a: EncounterEntityInput,
  b: EncounterEntityInput,
  ta: number,
  tb: number,
  radius: number,
): number | null {
  const pa0 = positionAtTime(a, ta);
  const pb0 = positionAtTime(b, ta);
  const d0x = pa0.x - pb0.x;
  const d0y = pa0.y - pb0.y;
  const rSq = radius * radius;
  const c = d0x * d0x + d0y * d0y - rSq;
  if (c < 0) return ta;

  const dt = tb - ta;
  if (dt <= EPS) return null;

  const pa1 = positionAtTime(a, tb);
  const pb1 = positionAtTime(b, tb);
  const dvx = (pa1.x - pb1.x - d0x) / dt;
  const dvy = (pa1.y - pb1.y - d0y) / dt;
  const aCoef = dvx * dvx + dvy * dvy;
  if (aCoef <= 1e-18) return null;

  const bCoef = 2 * (d0x * dvx + d0y * dvy);
  const disc = bCoef * bCoef - 4 * aCoef * c;
  if (disc <= 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const u1 = (-bCoef - sqrtDisc) / (2 * aCoef);
  const u2 = (-bCoef + sqrtDisc) / (2 * aCoef);
  if (u1 >= dt || u2 <= 0) return null;
  const u = Math.max(0, u1);
  return Math.max(ta, Math.min(tb, ta + u));
}

/**
 * 在时间窗 [windowStart, windowEnd] 内检测同图实体间的最早接近相遇事件。
 *
 * 规则：
 * - 仅比较 mapId 完全相同且 encounterDistance > 0 的实体对
 * - 两个静止实体若位于同一坐标（<= 1e-6）但 locationName 不同（同 POI 不同室内房间），跳过不判相遇
 * - 线性子区间内解析求解 ||D0 + dV * u||^2 < R^2 的最小 u ∈ [0, b - a]
 */
export function findEarliestEncounter(
  entities: readonly EncounterEntityInput[],
  windowStart: number,
  windowEnd: number,
  encounterDistanceByMap: ReadonlyMap<string, number>,
  _mapsById?: ReadonlyMap<string, MapDefinition>,
): EncounterHit | null {
  if (windowEnd < windowStart || entities.length < 2) return null;

  let best: EncounterHit | null = null;

  for (let i = 0; i < entities.length; i += 1) {
    for (let j = i + 1; j < entities.length; j += 1) {
      const e1 = entities[i]!;
      const e2 = entities[j]!;
      if (e1.mapId !== e2.mapId) continue;
      const radius = encounterDistanceByMap.get(e1.mapId);
      if (radius === undefined || !(radius > 0)) continue;

      if (
        e1.travel === null &&
        e2.travel === null &&
        distanceBetween(e1.staticPos, e2.staticPos) <= STATIC_POS_EPS &&
        e1.locationName !== e2.locationName
      ) {
        continue;
      }

      const [a, b] = e1.key.localeCompare(e2.key) <= 0 ? [e1, e2] : [e2, e1];
      const breakpoints = collectBreakpoints(a, b, windowStart, windowEnd);

      let pairExact: number | null = null;
      if (breakpoints.length === 1) {
        pairExact = earliestSubIntervalHit(a, b, breakpoints[0]!, breakpoints[0]!, radius);
      } else {
        for (let k = 0; k < breakpoints.length - 1; k += 1) {
          const hitTime = earliestSubIntervalHit(a, b, breakpoints[k]!, breakpoints[k + 1]!, radius);
          if (hitTime !== null) {
            pairExact = hitTime;
            break;
          }
        }
      }
      if (pairExact === null) continue;

      const isBetter =
        best === null ||
        pairExact < best.exactTime - EPS ||
        (Math.abs(pairExact - best.exactTime) <= EPS &&
          (a.key.localeCompare(best.keyA) < 0 ||
            (a.key === best.keyA && b.key.localeCompare(best.keyB) < 0)));

      if (isBetter) {
        const posA = positionAtTime(a, pairExact);
        const posB = positionAtTime(b, pairExact);
        best = {
          time: Math.min(windowEnd, Math.max(windowStart, Math.ceil(pairExact))),
          exactTime: pairExact,
          mapId: a.mapId,
          keyA: a.key,
          keyB: b.key,
          posA,
          posB,
          distance: distanceBetween(posA, posB),
        };
      }
    }
  }

  return best;
}
