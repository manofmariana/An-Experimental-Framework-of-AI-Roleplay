/**
 * 坐标地图游玩投影与 map_context 占位符注入（纯逻辑零 IO）。
 *
 * - projectMapView：按读者 scope（拟真 = 玩家读者 / 全知 = 系统全知）过 TAG 过滤区域、地点与角色位置，
 *   输出前端渲染与 GET /api/session/map 共用的视图载荷；拟真模式严禁泄露不可见角色、隐藏父区域或未知地点。
 * - renderMapContextEntries：为 activationContexts.ts 的 map_context 组装源产出条目集：
 *   - 未启用地图（maps.length === 0）返回 []（零开销、零干扰旧模板）；
 *   - GM 读者见全部地图概览、所有角色坐标/大区域层级链与 level 参考基准及邻近地点距离；
 *   - 角色读者仅见受 TAG 迷雾过滤的可见区域/地点以及自身位置与可见周边地点距离。
 */
import type { ReaderRef, SourceEntry } from "../compile/render.js";
import { evaluateTagFilter, type ReaderScope } from "../tags/evaluate.js";
import { FAPPEAR_LEVEL, FAPPEAR_TAG, TAG_CATEGORIES } from "../tags/registry.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import {
  formatScaledDistance,
  regionChain as computeRegionChain,
  regionDepth,
  resolveCharacterMapPosition,
  resolveLocationEffectiveLevel,
  resolveMapRoadPoints,
  resolveMapTravelScale,
  type MapBindings,
  type MapDistanceUnit,
  type MapJunction,
  type MapPoint,
  type MapRoadPointRef,
  type MapRegion,
  type MapScale,
  type MapSpeedUnit,
  type MapTravelConfig,
} from "../vars/maps.js";
import {
  checkGroupBarrierCrossable,
  evaluateEntityLevel,
  evaluateEntityPassable,
  evaluateEntitySpeedFactor,
  sampleTravelAtClock,
  type MapEvalRoots,
  type TravelerEvalContext,
} from "../vars/mapTravel.js";
import { readActorAbilities } from "../truth/actionCatalog.js";
import { resolveAttachLayers } from "../vars/template.js";
import { isShellInstance, mergeAttachMounts, type TagMount } from "../vars/tree.js";

// ---------------------------------------------------------------------------
// 视图载荷类型
// ---------------------------------------------------------------------------

export interface MapRegionChainItem {
  id: string;
  name: string;
  level: number;
  depth: number;
}

export interface ProjectedMapRegion {
  id: string;
  name: string;
  parentId: string | null;
  polygon: MapPoint[];
  extraPolygons?: MapPoint[][];
  level: number;
  effectiveLevel: number;
  depth: number;
  passable: boolean;
  requiredAbilities: string[];
  speedFactor: number;
  labelOffset?: { x: number; y: number };
  labelHidden?: boolean;
  description?: string;
}

export interface ProjectedMapRoad {
  id: string;
  name: string;
  points: MapPoint[];
  pointRefs?: Array<MapRoadPointRef | null>;
  bidirectional: boolean;
  level?: number;
  effectiveLevel: number | null;
  speedFactor: number;
  passable: boolean;
  requiredAbilities: string[];
  labelOffset?: { x: number; y: number };
  labelHidden?: boolean;
  description?: string;
}

export interface ProjectedBarrier {
  id: string;
  name: string;
  points: MapPoint[];
  passable: boolean;
  requiredAbilities: string[];
  labelOffset?: { x: number; y: number };
  labelHidden?: boolean;
  description?: string;
}

export interface ProjectedMapLocation {
  id: string;
  name: string;
  x: number;
  y: number;
  regionId: string | null;
  level?: number;
  effectiveLevel: number | null;
  regionChain: MapRegionChainItem[];
  passable: boolean;
  requiredAbilities: string[];
  speedFactor: number;
  childMapId: string | null;
  labelOffset?: { x: number; y: number };
  labelHidden?: boolean;
  description?: string;
}

export interface ProjectedCharacterTravel {
  startedAt: number;
  arriveAt: number;
  progress: number;
  destinationName: string;
  destinationX: number;
  destinationY: number;
  segments: Array<{ from: MapPoint; to: MapPoint; roadId: string | null }>;
}

export interface ProjectedMapCharacter {
  cid: string;
  name: string;
  isPlayer: boolean;
  x: number;
  y: number;
  source: "coordinates" | "location_name";
  region: string | null;
  level: number | null;
  effectiveLevel: number | null;
  regionChain: MapRegionChainItem[];
  locationName: string | null;
  travel: ProjectedCharacterTravel | null;
}

export interface ProjectedMap {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string | null;
  backgroundUrl: string | null;
  kind?: "world" | "submap" | "scene";
  parentMapId?: string | null;
  parentLocationId?: string | null;
  routingMode: "straight" | "road";
  encounterDistance: number | null;
  scale: MapScale | null;
  travelDistanceUnit: MapDistanceUnit | null;
  travelSpeedUnit: MapSpeedUnit | null;
  junctions: MapJunction[];
  regions: ProjectedMapRegion[];
  roads: ProjectedMapRoad[];
  barriers: ProjectedBarrier[];
  locations: ProjectedMapLocation[];
  characters: ProjectedMapCharacter[];
}

export interface MapViewProjection {
  enabled: boolean;
  bindings: MapBindings;
  clock: number;
  travelConfig: MapTravelConfig | null;
  maps: ProjectedMap[];
}

export interface ProjectMapViewOptions {
  /** 当前读者自身 CID（拟真模式下自身位置恒可见，豁免后台 fappear 挂载）。 */
  selfCid?: string | null;
  /** 是否全知视图（true = 跳过角色位置可见性过滤并保留完整区域链）。 */
  omniscient?: boolean;
}

// ---------------------------------------------------------------------------
// 内部辅助
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNodeAtDottedPath(root: unknown, dottedPath: string): unknown {
  if (!isPlainRecord(root) || dottedPath.trim() === "") return undefined;
  let curr: unknown = root;
  for (const seg of dottedPath.split(".")) {
    if (!isPlainRecord(curr) || !Object.hasOwn(curr, seg)) return undefined;
    curr = curr[seg];
  }
  return curr;
}

function passTags(tags: readonly TagMount[], scope: ReaderScope, content: unknown = null): boolean {
  return evaluateTagFilter({ content, tags }, scope).status === "pass";
}

function isCharacterLocationVisible(
  truth: TruthStores,
  parsedSys: ParsedSys,
  cid: string,
  scope: ReaderScope,
  options?: ProjectMapViewOptions,
): boolean {
  if (options?.omniscient === true) return true;
  if (options?.selfCid !== undefined && options.selfCid !== null && cid === options.selfCid) {
    return true;
  }
  const state = truth.characters.get(cid);
  const background = state.appearance === false;
  const categories = new Set<string>(TAG_CATEGORIES);
  const attach = resolveAttachLayers(parsedSys.varsTags.character, parsedSys.template.character, {
    categories,
    ownerCid: cid,
  });
  const rawTree = truth.characters.tree(cid);
  const merged = mergeAttachMounts(rawTree, attach, "", parsedSys.template.character, [], {
    ownerRoot: rawTree,
    worldRoot: truth.world.world,
  });

  const bindings = parsedSys.mapsRegistry.bindings;
  const pathsToCheck = [
    "location.name",
    bindings.mapIdPath,
    bindings.xPath,
    bindings.yPath,
    bindings.regionPath,
    bindings.levelPath,
  ];
  const uniquePaths = new Set(pathsToCheck);
  for (const p of uniquePaths) {
    const node = readNodeAtDottedPath(merged, p);
    if (isShellInstance(node)) {
      const tags: readonly TagMount[] = background
        ? [...node.tags, { name: FAPPEAR_TAG, level: FAPPEAR_LEVEL }]
        : node.tags;
      if (!passTags(tags, scope, node.value)) {
        return false;
      }
    }
  }
  // 后台角色即使所有位置末端未显式设标签，仍受 fappear 19 级隔离保护
  if (background && !passTags([{ name: FAPPEAR_TAG, level: FAPPEAR_LEVEL }], scope, null)) {
    return false;
  }
  return true;
}

function toChainItems(
  map: ParsedSys["mapsRegistry"]["maps"][number],
  chain: readonly MapRegion[],
  visibleIds?: ReadonlySet<string>,
): MapRegionChainItem[] {
  const filtered = visibleIds ? chain.filter((r) => visibleIds.has(r.id)) : chain;
  return filtered.map((r) => ({
    id: r.id,
    name: r.name,
    level: r.level,
    depth: regionDepth(map, r.id),
  }));
}

function formatChainText(chain: readonly MapRegion[]): string {
  return chain.map((r) => `${r.name}(level ${r.level})`).join(" > ");
}

function formatScaleRatio(scale: MapScale): string {
  const ratio = Number.isInteger(scale.unitsPerPixel)
    ? String(scale.unitsPerPixel)
    : String(parseFloat(scale.unitsPerPixel.toPrecision(6)));
  return `${ratio} ${scale.unit}/px`;
}

// ---------------------------------------------------------------------------
// 游玩视图投影
// ---------------------------------------------------------------------------

/** 按读者 scope 投影全套地图视图（区域/地点/角色位置均过 TAG 过滤）。 */
export function projectMapView(
  truth: TruthStores,
  parsedSys: ParsedSys,
  scope: ReaderScope,
  worldSetId: string,
  options?: ProjectMapViewOptions,
): MapViewProjection {
  const registry = parsedSys.mapsRegistry;
  const clock = truth.world.clock;
  if (registry.maps.length === 0) {
    return {
      enabled: false,
      bindings: registry.bindings,
      clock,
      travelConfig: registry.travel ?? null,
      maps: [],
    };
  }

  const evalRoots: MapEvalRoots = {
    world: truth.world.world as Record<string, unknown>,
    characters: truth.characters.trees() as Record<string, unknown>,
  };
  const selfTree =
    options?.selfCid !== undefined &&
    options.selfCid !== null &&
    truth.characters.all()[options.selfCid] !== undefined
      ? (truth.characters.tree(options.selfCid) as Record<string, unknown>)
      : undefined;
  const evalActorTrees = selfTree !== undefined ? [selfTree] : [];
  const evalTravelers: TravelerEvalContext[] =
    selfTree !== undefined && options?.selfCid !== undefined && options.selfCid !== null
      ? [
          {
            cid: options.selfCid,
            actorTree: selfTree,
            abilities: [...readActorAbilities(truth, options.selfCid, parsedSys).held],
            readerScope: scope,
          },
        ]
      : [
          {
            cid: "__viewer__",
            actorTree: {},
            abilities: [],
            readerScope: scope,
          },
        ];
  const childMapByParentSlot = new Map<string, string>();
  for (const m of registry.maps) {
    if (m.parentMapId && m.parentLocationId) {
      childMapByParentSlot.set(`${m.parentMapId}\u0000${m.parentLocationId}`, m.id);
    }
  }

  // 预计算可见角色的地图位置
  const states = truth.characters.all();
  const cids = Object.keys(states).sort((a, b) => a.localeCompare(b));
  const resolvedCharsByMap = new Map<string, ProjectedMapCharacter[]>();
  for (const map of registry.maps) {
    resolvedCharsByMap.set(map.id, []);
  }

  const visibleRegionIdsByMap = new Map<string, Set<string>>();
  const projectedMaps: ProjectedMap[] = registry.maps.map((map) => {
    const visibleRegions = map.regions.filter((region) =>
      passTags(region.tags ?? [], scope, region),
    );
    const visibleRegionIds = new Set(visibleRegions.map((r) => r.id));
    visibleRegionIdsByMap.set(map.id, visibleRegionIds);

    const regions: ProjectedMapRegion[] = visibleRegions.map((region) => {
      const parentVisible =
        region.parentId !== undefined && region.parentId !== null && visibleRegionIds.has(region.parentId)
          ? region.parentId
          : null;
      const effectiveLevel =
        evaluateEntityLevel(region.level, region.levelRules, evalRoots, selfTree) ?? region.level;
      const speedFactor = evaluateEntitySpeedFactor(
        region.speedFactor ?? 1,
        region.speedFactorRules,
        evalRoots,
        selfTree,
      );
      const passable = evaluateEntityPassable(
        region.passable,
        region.passableWhen,
        evalRoots,
        evalActorTrees,
      );
      return {
        id: region.id,
        name: region.name,
        parentId: parentVisible,
        polygon: region.polygon,
        ...(region.extraPolygons !== undefined && region.extraPolygons.length > 0
          ? {
              extraPolygons: region.extraPolygons.map((poly) =>
                poly.map((pt) => ({ x: pt.x, y: pt.y })),
              ),
            }
          : {}),
        level: region.level,
        effectiveLevel,
        depth: regionDepth(map, region.id),
        passable,
        requiredAbilities: region.requiredAbilities ? [...region.requiredAbilities] : [],
        speedFactor,
        ...(region.labelOffset !== undefined
          ? { labelOffset: { x: region.labelOffset.x, y: region.labelOffset.y } }
          : {}),
        ...(region.labelHidden === true ? { labelHidden: true } : {}),
        ...(region.description !== undefined ? { description: region.description } : {}),
      };
    });

    const visibleRoads =
      options?.omniscient === true
        ? map.roads
        : map.roads.filter((road) => passTags(road.tags ?? [], scope, road));
    const roads: ProjectedMapRoad[] = visibleRoads.map((road) => {
      const resolvedPoints = resolveMapRoadPoints(map, road);
      const effectiveLevel = evaluateEntityLevel(
        road.level ?? null,
        road.levelRules,
        evalRoots,
        selfTree,
      );
      const speedFactor = evaluateEntitySpeedFactor(
        road.speedFactor ?? 1,
        road.speedFactorRules,
        evalRoots,
        selfTree,
      );
      const passable = evaluateEntityPassable(
        road.passable,
        road.passableWhen,
        evalRoots,
        evalActorTrees,
      );
      return {
        id: road.id,
        name: road.name,
        points: resolvedPoints,
        ...(road.pointRefs !== undefined
          ? { pointRefs: road.pointRefs.map((ref) => (ref === null ? null : { ...ref })) }
          : {}),
        bidirectional: road.bidirectional ?? true,
        ...(road.level !== undefined ? { level: road.level } : {}),
        effectiveLevel,
        speedFactor,
        passable,
        requiredAbilities: road.requiredAbilities ? [...road.requiredAbilities] : [],
        ...(road.labelOffset !== undefined
          ? { labelOffset: { x: road.labelOffset.x, y: road.labelOffset.y } }
          : {}),
        ...(road.labelHidden === true ? { labelHidden: true } : {}),
        ...(road.description !== undefined ? { description: road.description } : {}),
      };
    });

    const visibleBarriers =
      options?.omniscient === true
        ? (map.barriers ?? [])
        : (map.barriers ?? []).filter((barrier) => passTags(barrier.tags ?? [], scope, barrier));
    const barriers: ProjectedBarrier[] = visibleBarriers.map((barrier) => {
      const passable = checkGroupBarrierCrossable(barrier, evalTravelers, evalRoots).ok;
      return {
        id: barrier.id,
        name: barrier.name,
        points: barrier.points.map((point) => ({ x: point.x, y: point.y })),
        passable,
        requiredAbilities: barrier.requiredAbilities ? [...barrier.requiredAbilities] : [],
        ...(barrier.labelOffset !== undefined
          ? { labelOffset: { x: barrier.labelOffset.x, y: barrier.labelOffset.y } }
          : {}),
        ...(barrier.labelHidden === true ? { labelHidden: true } : {}),
        ...(barrier.description !== undefined ? { description: barrier.description } : {}),
      };
    });

    const locations: ProjectedMapLocation[] = map.locations
      .filter((loc) => passTags(loc.tags ?? [], scope, loc))
      .map((loc) => {
        const resolved = resolveLocationEffectiveLevel(map, loc);
        const visibleRegionId =
          loc.regionId !== undefined && loc.regionId !== null && visibleRegionIds.has(loc.regionId)
            ? loc.regionId
            : null;
        const speedFactor = evaluateEntitySpeedFactor(
          loc.speedFactor ?? 1,
          loc.speedFactorRules,
          evalRoots,
          selfTree,
        );
        const passable = evaluateEntityPassable(
          loc.passable,
          loc.passableWhen,
          evalRoots,
          evalActorTrees,
        );
        const childMapId = childMapByParentSlot.get(`${map.id}\u0000${loc.id}`) ?? null;
        return {
          id: loc.id,
          name: loc.name,
          x: loc.x,
          y: loc.y,
          regionId: visibleRegionId,
          ...(loc.level !== undefined ? { level: loc.level } : {}),
          effectiveLevel: resolved.level,
          regionChain: toChainItems(map, resolved.regionChain, options?.omniscient ? undefined : visibleRegionIds),
          passable,
          requiredAbilities: loc.requiredAbilities ? [...loc.requiredAbilities] : [],
          speedFactor,
          childMapId,
          ...(loc.labelOffset !== undefined
            ? { labelOffset: { x: loc.labelOffset.x, y: loc.labelOffset.y } }
            : {}),
          ...(loc.labelHidden === true ? { labelHidden: true } : {}),
          ...(loc.description !== undefined ? { description: loc.description } : {}),
        };
      });

    const background = map.background ?? null;
    const backgroundUrl =
      background !== null
        ? `/api/worlds/${encodeURIComponent(worldSetId)}/map-assets/${encodeURIComponent(background)}`
        : null;

    return {
      id: map.id,
      name: map.name,
      width: map.width,
      height: map.height,
      background,
      backgroundUrl,
      ...(map.kind !== undefined ? { kind: map.kind } : {}),
      ...(map.parentMapId !== undefined ? { parentMapId: map.parentMapId } : {}),
      ...(map.parentLocationId !== undefined ? { parentLocationId: map.parentLocationId } : {}),
      routingMode: map.routingMode ?? "straight",
      encounterDistance: map.encounterDistance ?? null,
      scale: map.scale !== undefined ? { ...map.scale } : null,
      travelDistanceUnit: registry.travel?.distanceUnit ?? map.scale?.unit ?? null,
      travelSpeedUnit: resolveMapTravelScale(map, registry.travel).speedUnit,
      junctions: (map.junctions ?? []).map((junction) => ({ ...junction })),
      regions,
      roads,
      barriers,
      locations,
      characters: resolvedCharsByMap.get(map.id)!,
    };
  });

  for (const cid of cids) {
    if (!isCharacterLocationVisible(truth, parsedSys, cid, scope, options)) continue;
    const state = states[cid]!;
    const tree = truth.characters.tree(cid);
    if (state.travel !== null) {
      const travelMap = registry.maps.find((m) => m.id === state.travel!.mapId);
      const bucket = resolvedCharsByMap.get(state.travel.mapId);
      if (travelMap !== undefined && bucket !== undefined) {
        const sampled = sampleTravelAtClock(
          state.travel,
          clock,
          travelMap,
          evalRoots,
          tree as Record<string, unknown>,
        );
        const chain =
          sampled.regionId !== null ? computeRegionChain(travelMap, sampled.regionId) : [];
        const visibleIds = visibleRegionIdsByMap.get(travelMap.id);
        bucket.push({
          cid,
          name: state.name,
          isPlayer: state.isPlayer,
          x: sampled.x,
          y: sampled.y,
          source: "coordinates",
          region: sampled.regionName,
          level: sampled.level,
          effectiveLevel: sampled.level,
          regionChain: toChainItems(travelMap, chain, options?.omniscient ? undefined : visibleIds),
          locationName: state.location.name,
          travel: {
            startedAt: state.travel.startedAt,
            arriveAt: state.travel.arriveAt,
            progress: sampled.progress,
            destinationName: state.travel.destination.locationName,
            destinationX: state.travel.destination.x,
            destinationY: state.travel.destination.y,
            segments: state.travel.segments.map((seg) => ({
              from: seg.from,
              to: seg.to,
              roadId: seg.roadId,
            })),
          },
        });
        continue;
      }
    }
    const pos = resolveCharacterMapPosition(tree, registry);
    if (pos.map === null || pos.x === null || pos.y === null || pos.source === "none") continue;
    const bucket = resolvedCharsByMap.get(pos.map.id);
    if (!bucket) continue;
    const visibleIds = visibleRegionIdsByMap.get(pos.map.id);
    bucket.push({
      cid,
      name: state.name,
      isPlayer: state.isPlayer,
      x: pos.x,
      y: pos.y,
      source: pos.source,
      region: pos.region,
      level: pos.level,
      effectiveLevel: pos.effectiveLevel,
      regionChain: toChainItems(pos.map, pos.regionChain, options?.omniscient ? undefined : visibleIds),
      locationName: pos.locationName,
      travel: null,
    });
  }

  return {
    enabled: true,
    bindings: registry.bindings,
    clock,
    travelConfig: registry.travel ?? null,
    maps: projectedMaps,
  };
}

// ---------------------------------------------------------------------------
// 占位符注入 map_context
// ---------------------------------------------------------------------------

/** 为 activationContexts.ts 的 entries("map_context") 组装提示词条目。 */
export function renderMapContextEntries(
  truth: TruthStores,
  parsedSys: ParsedSys,
  reader: ReaderRef,
  scope: ReaderScope,
): SourceEntry[] {
  const registry = parsedSys.mapsRegistry;
  if (registry.maps.length === 0) return [];
  if (reader.kind === "prose") return [];

  const entries: SourceEntry[] = [];
  const evalRoots: MapEvalRoots = {
    world: truth.world.world as Record<string, unknown>,
    characters: truth.characters.trees() as Record<string, unknown>,
  };

  if (reader.kind === "gm") {
    const clock = truth.world.clock;
    const gmBarrierProbe: TravelerEvalContext = {
      cid: "__gm_context__",
      actorTree: {},
      abilities: [],
      readerScope: scope,
    };
    // 1. 全图概览（区域层级链、level 与描述、全部地点）
    for (const map of registry.maps) {
      const hierarchyNote =
        map.parentMapId && map.parentLocationId
          ? `，父地图=${map.parentMapId}（地点 ${map.parentLocationId}）`
          : "";
      const childMaps = registry.maps.filter((m) => m.parentMapId === map.id);
      const childNote =
        childMaps.length > 0 ? `，子地图=${childMaps.map((m) => `${m.id}(@${m.parentLocationId})`).join("/")}` : "";
      const routingMode = map.routingMode ?? "straight";
      const scaleNote = map.scale !== undefined ? `，比例尺 ${formatScaleRatio(map.scale)}` : "";
      const lines: string[] = [
        `地图「${map.name}」（id=${map.id}，尺寸 ${map.width}×${map.height}，寻路模式=${routingMode}${scaleNote}${hierarchyNote}${childNote}）`,
      ];
      if (map.regions.length > 0) {
        lines.push("区域层级：");
        for (const region of map.regions) {
          const chain = computeRegionChain(map, region.id);
          const desc = region.description ? `：${region.description}` : "";
          lines.push(`- ${formatChainText(chain)}${desc}`);
        }
      }
      if (map.roads.length > 0) {
        lines.push("道路网络：");
        for (const road of map.roads) {
          const dir = road.bidirectional === false ? "单向" : "双向";
          const levelText = road.level !== undefined ? `，level ${road.level}` : "";
          const desc = road.description ? `：${road.description}` : "";
          lines.push(`- ${road.name}（id=${road.id}，${dir}，${road.points.length}点${levelText}）${desc}`);
        }
      }
      const blockedBarrierNames = (map.barriers ?? [])
        .filter((barrier) => !checkGroupBarrierCrossable(barrier, [gmBarrierProbe], evalRoots).ok)
        .map((barrier) => barrier.name);
      if (blockedBarrierNames.length > 0) {
        lines.push(`不可通行线（仅沿道路可跨）：${blockedBarrierNames.join("、")}`);
      }
      if (map.locations.length > 0) {
        lines.push("已知地点：");
        for (const loc of map.locations) {
          const resolved = resolveLocationEffectiveLevel(map, loc);
          const chainText = resolved.regionChain.length > 0 ? `，区域 ${formatChainText(resolved.regionChain)}` : "";
          const levelText = resolved.level !== null ? `，level ${resolved.level}` : "";
          const desc = loc.description ? `：${loc.description}` : "";
          lines.push(`- ${loc.name}（(${loc.x}, ${loc.y})${levelText}${chainText}）${desc}`);
        }
      }
      entries.push({ content: lines.join("\n") });
    }

    // 2. 各角色当前地图位置、区域层级链与邻近地点距离
    const states = truth.characters.all();
    const cids = Object.keys(states).sort((a, b) => a.localeCompare(b));
    const charLines: string[] = [];
    for (const cid of cids) {
      const state = states[cid]!;
      const pos = resolveCharacterMapPosition(truth.characters.tree(cid), registry);
      if (pos.map === null || pos.x === null || pos.y === null || pos.source === "none") {
        charLines.push(`- @${cid}（${state.name}）：地点 ${state.location.name}（暂无坐标）`);
        continue;
      }
      const sourceNote = pos.source === "location_name" ? "（由地点名定位）" : "";
      const chainText = pos.regionChain.length > 0 ? `，区域链 ${formatChainText(pos.regionChain)}` : "";
      const levelText = pos.effectiveLevel !== null ? `，有效 level ${pos.effectiveLevel}` : "";
      const nearby = pos.nearbyLocations
        .slice(0, 5)
        .map((n) => `${n.location.name}（距离 ${formatScaledDistance(n.distance, pos.map)}${n.effectiveLevel !== null ? `，level ${n.effectiveLevel}` : ""}）`)
        .join("、");
      const nearbyText = nearby ? `；邻近地点：${nearby}` : "";
      const travelText =
        state.travel !== null
          ? `；移动中→${state.travel.destination.locationName}（ETA ${state.travel.arriveAt}，剩余 ${Math.max(0, state.travel.arriveAt - clock)} 分钟）`
          : "";
      charLines.push(
        `- @${cid}（${state.name}）：地图「${pos.map.name}」，坐标 (${pos.x}, ${pos.y})${sourceNote}${chainText}${levelText}${nearbyText}${travelText}`,
      );
    }
    if (charLines.length > 0) {
      entries.push({ content: ["角色当前空间位置：", ...charLines].join("\n") });
    }
    entries.push({
      content:
        "地图移动指令提醒：需要角色跨位置/跨图移动时，请在 AdjudicationPackage.travels 中填写 [{ cids, target_map_id?, target_location_id?, target_location_name?, target_x?, target_y?, extra_minutes? }]，程序会自动寻路并覆盖到达 timer 与途中插值。",
    });
    return entries;
  }

  // reader.kind === "character"：受 TAG 迷雾严格过滤
  const selfCid = reader.cid;
  const selfState = truth.characters.get(selfCid);
  const clock = truth.world.clock;
  const selfTree = truth.characters.tree(selfCid);
  const pos = resolveCharacterMapPosition(selfTree, registry);
  const selfTraveler: TravelerEvalContext = {
    cid: selfCid,
    actorTree: selfTree as Record<string, unknown>,
    abilities: [...readActorAbilities(truth, selfCid, parsedSys).held],
    readerScope: scope,
  };

  if (pos.map !== null && pos.x !== null && pos.y !== null && pos.source !== "none") {
    const visibleRegionIds = new Set(
      pos.map.regions.filter((r) => passTags(r.tags ?? [], scope, r)).map((r) => r.id),
    );
    const visibleChain = pos.regionChain.filter((r) => visibleRegionIds.has(r.id));
    const selfScaleNote = pos.map.scale !== undefined ? `，比例尺 ${formatScaleRatio(pos.map.scale)}` : "";
    const lines: string[] = [`你当前位于地图「${pos.map.name}」${selfScaleNote}，坐标 (${pos.x}, ${pos.y})`];
    if (selfState.travel !== null) {
      const remaining = Math.max(0, selfState.travel.arriveAt - clock);
      lines.push(
        `你正在前往「${selfState.travel.destination.locationName}」（预计到达时刻 ${selfState.travel.arriveAt}，剩余 ${remaining} 分钟）`,
      );
    }
    if (visibleChain.length > 0) {
      lines.push(`所属区域层级：${formatChainText(visibleChain)}`);
    }
    if (pos.effectiveLevel !== null && (visibleChain.length > 0 || pos.level !== null)) {
      lines.push(`当前区域参考 level：${pos.effectiveLevel}`);
    }
    const visibleNearby = pos.nearbyLocations.filter((n) =>
      passTags(n.location.tags ?? [], scope, n.location),
    );
    if (visibleNearby.length > 0) {
      const nearbyText = visibleNearby
        .slice(0, 5)
        .map((n) => `${n.location.name}（距离 ${formatScaledDistance(n.distance, pos.map)}${n.effectiveLevel !== null ? `，level ${n.effectiveLevel}` : ""}）`)
        .join("、");
      lines.push(`周边可见地点：${nearbyText}`);
    }
    entries.push({ content: lines.join("\n"), owner: selfCid });
  }

  // 可见区域与地点概览
  for (const map of registry.maps) {
    const visibleRegions = map.regions.filter((r) => passTags(r.tags ?? [], scope, r));
    const visibleRegionIds = new Set(visibleRegions.map((r) => r.id));
    const visibleRoads = map.roads.filter((road) => passTags(road.tags ?? [], scope, road));
    const visibleBarriers = (map.barriers ?? []).filter((barrier) =>
      passTags(barrier.tags ?? [], scope, barrier),
    );
    const visibleLocations = map.locations.filter((loc) => passTags(loc.tags ?? [], scope, loc));
    if (
      visibleRegions.length === 0 &&
      visibleRoads.length === 0 &&
      visibleBarriers.length === 0 &&
      visibleLocations.length === 0
    ) {
      continue;
    }

    const hierarchyNote =
      map.parentMapId && map.parentLocationId
        ? `（从属地图 ${map.parentMapId}）`
        : "";
    const mapScaleNote = map.scale !== undefined ? `，比例尺 ${formatScaleRatio(map.scale)}` : "";
    const lines: string[] = [
      `可见地图信息「${map.name}」${mapScaleNote}${hierarchyNote}（寻路模式=${map.routingMode ?? "straight"}）：`,
    ];
    if (visibleRegions.length > 0) {
      lines.push("可见区域：");
      for (const r of visibleRegions) {
        const chain = computeRegionChain(map, r.id).filter((item) => visibleRegionIds.has(item.id));
        const desc = r.description ? `：${r.description}` : "";
        lines.push(`- ${formatChainText(chain)}${desc}`);
      }
    }
    if (visibleRoads.length > 0) {
      lines.push("可见道路：");
      for (const road of visibleRoads) {
        const dir = road.bidirectional === false ? "单向" : "双向";
        const levelText = road.level !== undefined ? `，level ${road.level}` : "";
        const desc = road.description ? `：${road.description}` : "";
        lines.push(`- ${road.name}（${dir}${levelText}）${desc}`);
      }
    }
    const blockedBarrierNames = visibleBarriers
      .filter((barrier) => !checkGroupBarrierCrossable(barrier, [selfTraveler], evalRoots).ok)
      .map((barrier) => barrier.name);
    if (blockedBarrierNames.length > 0) {
      lines.push(`不可通行线（仅沿道路可跨）：${blockedBarrierNames.join("、")}`);
    }
    if (visibleLocations.length > 0) {
      lines.push("可见地点：");
      for (const loc of visibleLocations) {
        const resolved = resolveLocationEffectiveLevel(map, loc);
        const visibleChain = resolved.regionChain.filter((item) => visibleRegionIds.has(item.id));
        const chainText = visibleChain.length > 0 ? `，区域 ${formatChainText(visibleChain)}` : "";
        const levelText = resolved.level !== null ? `，level ${resolved.level}` : "";
        lines.push(`- ${loc.name}（(${loc.x}, ${loc.y})${levelText}${chainText}）`);
      }
    }
    entries.push({ content: lines.join("\n"), owner: selfCid });
  }

  return entries;
}
