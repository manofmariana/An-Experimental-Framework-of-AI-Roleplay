/**
 * 坐标地图旅途效果（application 层）：
 * - 封装 GM 裁决包 travels 校验（validateGmTravels）与落账（applyGmTravels）；
 * - 时钟推进时按已规划折线实时插值坐标/区域/level，并在到达时刻恢复地点名与重派生分组；
 * - 遭遇/突发中断旅途时在当前插值坐标落地并清理 travel 状态；
 * - 在给定时间窗内检测同图移动/静止实体的最早接近相遇点（encounter_tick 输入）；
 * - 模块加载时通过 registerTravelAdvancer 注册到 scheduleEffects，避免运行期循环依赖。
 */
import type { DicePort } from "../ports.js";
import { actionReaderScope, readActorAbilities } from "../truth/actionCatalog.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys, type ParsedSys } from "../truth/sysStore.js";
import type { VarChange } from "../truth/varChanges.js";
import { varWriteDepsOf, writeVars, type VarWriteRequest } from "../truth/varWrite.js";
import type { AdjudicationTravel } from "../types.js";
import {
  DEFAULT_TRAVEL_BASE_SPEED,
  encounterDistanceToPixels,
  findContainingRegions,
  readLocationCoordEntries,
  readUnwrappedPath,
  resolveCharacterMapPosition,
  type MapDefinition,
  type MapLocation,
  type MapPoint,
  type MapRoad,
} from "../vars/maps.js";
import {
  buildCharacterLocationCoords,
  checkGroupLocationPassable,
  checkGroupRegionPassable,
  findEarliestEncounter,
  planMapTravel,
  resolveEffectivePointAttributes,
  sampleTravelAtClock,
  type CharacterTravelState,
  type EncounterEntityInput,
  type MapEvalRoots,
  type TravelerEvalContext,
  type TravelSegment,
} from "../vars/mapTravel.js";
import type { ContainerDecl, DeclNode } from "../vars/template.js";
import { rederiveGroups, registerTravelAdvancer } from "./scheduleEffects.js";

export interface NextEncounterInfo {
  time: number;
  mapId: string;
  cids: string[];
  locationName: string;
}

export interface ApplyGmTravelsResult {
  changes: VarChange[];
  overriddenTimers: Map<string, number>;
}

export interface AdvanceTravelsResult {
  changes: VarChange[];
  arrivedCids: string[];
}

/**
 * 位置同步辅助选项（不接受外部传入 region）。
 * location.coords[*].regions 与 bindings.regionPath（location.region）为纯从动派生字段，
 * 始终由 (mapId, x, y) 按地图区域几何计算得出。
 */
export interface SyncMapPositionOptions {
  locationName?: string;
  road?: MapRoad | null;
  roadSegmentIndex?: number;
  location?: MapLocation | null;
}

/** 构造动态规则求值根对象。 */
export function buildMapEvalRoots(truth: TruthStores): MapEvalRoots {
  return {
    world: truth.world.world as Record<string, unknown>,
    characters: truth.characters.trees() as Record<string, unknown>,
  };
}

/** 构造单个角色的通行与移速求值上下文（复用角色能力读取与 TAG 作用域）。 */
export function buildTravelerContext(
  truth: TruthStores,
  parsedSys: ParsedSys,
  cid: string,
): TravelerEvalContext {
  const actorTree = truth.characters.tree(cid) as Record<string, unknown>;
  const { held } = readActorAbilities(truth, cid, parsedSys);
  const readerScope = actionReaderScope(truth, cid);
  return {
    cid,
    actorTree,
    abilities: [...held],
    readerScope,
  };
}

function resolveCharacterDeclNode(root: ContainerDecl, dottedPath: string): DeclNode | null {
  const segments = dottedPath.split(".").filter((seg) => seg.length > 0);
  if (segments.length === 0) return null;
  let curr: DeclNode | undefined = root;
  for (const seg of segments) {
    if (curr === undefined || curr.kind !== "container") return null;
    curr = curr.children[seg];
  }
  return curr ?? null;
}

function pushDeclaredPathWrite(
  requests: VarWriteRequest[],
  charDecl: ContainerDecl,
  charTree: Record<string, unknown>,
  cid: string,
  relPath: string,
  value: string | number | null,
): void {
  const decl = resolveCharacterDeclNode(charDecl, relPath);
  if (decl === null || decl.kind !== "terminal") return;
  if (decl.formula !== undefined) return;
  if (value === null && decl.nullable !== true) return;
  if (typeof value === "string" && decl.valueType !== "string") return;
  if (typeof value === "number" && (decl.valueType !== "number" || !Number.isFinite(value))) return;
  if (readUnwrappedPath(charTree, relPath) === value) return;
  requests.push({ path: `characters.${cid}.${relPath}`, op: "=", value });
}

/**
 * 将角色地图坐标 (mapId, x, y) 及可选位置名同步写入已声明的模板路径。
 * 区域字段（location.coords[*].regions 与 bindings.regionPath）均为纯从动字段，
 * 100% 由 (mapId, x, y) 根据地图区域几何计算派生，不接受调用方手传或覆盖。
 */
export function syncCharacterMapPosition(
  truth: TruthStores,
  parsedSys: ParsedSys,
  cid: string,
  mapId: string,
  x: number,
  y: number,
  options?: SyncMapPositionOptions,
): VarChange[] {
  const registry = parsedSys.mapsRegistry;
  const map = registry.maps.find((m) => m.id === mapId);
  const roots = buildMapEvalRoots(truth);
  const actorTree = truth.characters.tree(cid) as Record<string, unknown>;

  let regionName: string | null = null;
  let level: number | null = null;
  if (map !== undefined) {
    // 区域名严格按 (x, y) 几何包含计算（纯从动，不受地点显式 regionId 覆盖）
    const containing = findContainingRegions(map, { x, y });
    regionName = containing[0]?.name ?? null;
    const attrs = resolveEffectivePointAttributes(map, { x, y }, roots, {
      actorTree,
      ...(options?.road !== undefined && options.road !== null ? { road: options.road } : {}),
      ...(options?.roadSegmentIndex !== undefined ? { roadSegmentIndex: options.roadSegmentIndex } : {}),
      ...(options?.location !== undefined && options.location !== null ? { location: options.location } : {}),
    });
    level = attrs.level;
  }

  const charDecl = parsedSys.template.character;
  const bindings = registry.bindings;
  const charTree = truth.characters.tree(cid) as Record<string, unknown>;
  const requests: VarWriteRequest[] = [];
  if (options?.locationName !== undefined && options.locationName.length > 0) {
    if (readUnwrappedPath(charTree, "location.name") !== options.locationName) {
      requests.push({ path: `characters.${cid}.location.name`, op: "=", value: options.locationName });
    }
  }
  if (map !== undefined) {
    const nextCoords = buildCharacterLocationCoords(registry, map, x, y);
    const currentCoords = readLocationCoordEntries(charTree, bindings.coordsPath);
    if (JSON.stringify(currentCoords) !== JSON.stringify(nextCoords)) {
      requests.push({ path: `characters.${cid}.${bindings.coordsPath}`, op: "=", value: nextCoords });
    }
  }
  pushDeclaredPathWrite(requests, charDecl, charTree, cid, bindings.mapIdPath, mapId);
  pushDeclaredPathWrite(requests, charDecl, charTree, cid, bindings.xPath, x);
  pushDeclaredPathWrite(requests, charDecl, charTree, cid, bindings.yPath, y);
  const regionDecl = resolveCharacterDeclNode(charDecl, bindings.regionPath);
  const regionWriteValue =
    regionName !== null
      ? regionName
      : regionDecl?.kind === "terminal" && regionDecl.nullable === true
        ? null
        : "";
  pushDeclaredPathWrite(requests, charDecl, charTree, cid, bindings.regionPath, regionWriteValue);
  pushDeclaredPathWrite(requests, charDecl, charTree, cid, bindings.levelPath, level);

  if (requests.length === 0) return [];
  const deps = varWriteDepsOf(parsedSys, new Set(Object.keys(truth.characters.all())));
  return writeVars({ world: truth.world, characters: truth.characters }, requests, "program", deps);
}

interface ResolvedTravelPlan {
  cids: string[];
  departureMap: MapDefinition;
  from: MapPoint;
  targetMap: MapDefinition;
  to: MapPoint;
  targetLocation: MapLocation | null;
  resolvedDestName: string;
  speed: number;
  travelMinutes: number;
  segments: TravelSegment[];
  extraMinutes: number;
}

function getEffectiveCharPoint(
  truth: TruthStores,
  parsedSys: ParsedSys,
  cid: string,
  clock: number,
  roots: MapEvalRoots,
): { map: MapDefinition; point: MapPoint; locationName: string } | null {
  const registry = parsedSys.mapsRegistry;
  if (registry.maps.length === 0) return null;
  const state = truth.characters.get(cid);
  if (state.travel !== null) {
    const travelMap = registry.maps.find((m) => m.id === state.travel!.mapId);
    if (travelMap !== undefined) {
      const sampled = sampleTravelAtClock(
        state.travel,
        clock,
        travelMap,
        roots,
        truth.characters.tree(cid) as Record<string, unknown>,
      );
      return {
        map: travelMap,
        point: { x: sampled.x, y: sampled.y },
        locationName: sampled.arrived ? state.travel.destination.locationName : state.location.name,
      };
    }
  }
  const pos = resolveCharacterMapPosition(truth.characters.tree(cid), registry);
  if (pos.map === null) return null;
  if (pos.x !== null && pos.y !== null) {
    return {
      map: pos.map,
      point: { x: pos.x, y: pos.y },
      locationName: state.location.name,
    };
  }
  return {
    map: pos.map,
    point: { x: pos.map.width * 0.5, y: pos.map.height * 0.5 },
    locationName: state.location.name,
  };
}

function resolveTravelTarget(
  targetMap: MapDefinition,
  item: AdjudicationTravel,
  switchingMaps: boolean,
): { to: MapPoint; targetLocation: MapLocation | null; resolvedDestName: string } {
  const hasX = item.target_x !== undefined;
  const hasY = item.target_y !== undefined;
  if (hasX !== hasY) {
    throw new Error("移动目标坐标必须同时提供 target_x 与 target_y");
  }

  let targetLocation: MapLocation | null = null;
  if (item.target_location_id !== undefined) {
    targetLocation = targetMap.locations.find((loc) => loc.id === item.target_location_id) ?? null;
    if (targetLocation === null) {
      throw new Error(`地图 "${targetMap.name}" 中不存在目标地点 ID: ${item.target_location_id}`);
    }
  } else if (item.target_location_name !== undefined) {
    targetLocation = targetMap.locations.find((loc) => loc.name === item.target_location_name) ?? null;
    if (targetLocation === null && !hasX) {
      throw new Error(`地图 "${targetMap.name}" 中不存在目标地点: ${item.target_location_name}`);
    }
  }

  let to: MapPoint;
  if (hasX && hasY) {
    to = { x: item.target_x!, y: item.target_y! };
  } else if (targetLocation !== null) {
    to = { x: targetLocation.x, y: targetLocation.y };
  } else if (switchingMaps) {
    to = { x: targetMap.width * 0.5, y: targetMap.height * 0.5 };
  } else {
    throw new Error(`地图 "${targetMap.name}" 的移动指令缺少目标地点或坐标`);
  }

  const resolvedDestName =
    targetLocation?.name ??
    item.target_location_name ??
    `(${Number.isInteger(to.x) ? to.x : to.x.toFixed(1)}, ${Number.isInteger(to.y) ? to.y : to.y.toFixed(1)})`;

  return { to, targetLocation, resolvedDestName };
}

function appendPauseSegmentIfNeeded(
  segments: TravelSegment[],
  to: MapPoint,
  baseMinutes: number,
  totalMinutes: number,
  map: MapDefinition,
  roots: MapEvalRoots,
  targetLocation: MapLocation | null,
): TravelSegment[] {
  if (totalMinutes <= baseMinutes) return segments;
  const attrs = resolveEffectivePointAttributes(map, to, roots, {
    ...(targetLocation !== undefined && targetLocation !== null ? { location: targetLocation } : {}),
  });
  return [
    ...segments,
    {
      from: { x: to.x, y: to.y },
      to: { x: to.x, y: to.y },
      length: 0,
      startMinute: baseMinutes,
      endMinute: totalMinutes,
      speedFactor: 1,
      roadId: null,
      regionId: attrs.regionId,
      level: attrs.level,
    },
  ];
}

function checkPointDestinationPassable(
  map: MapDefinition,
  to: MapPoint,
  travelers: readonly TravelerEvalContext[],
  roots: MapEvalRoots,
  targetLocation: MapLocation | null,
): void {
  if (targetLocation !== null) {
    const locRes = checkGroupLocationPassable(targetLocation, travelers, roots);
    if (!locRes.ok) {
      throw new Error(locRes.reason ?? `地点 "${targetLocation.name}" 不可通行`);
    }
  }
  const containing = findContainingRegions(map, to);
  for (const region of containing) {
    const regRes = checkGroupRegionPassable(region, travelers, roots);
    if (!regRes.ok) {
      throw new Error(regRes.reason ?? `区域 "${region.name}" 不可通行`);
    }
  }
}

function resolveSingleTravelPlan(
  truth: TruthStores,
  parsedSys: ParsedSys,
  item: AdjudicationTravel,
): ResolvedTravelPlan | null {
  const registry = parsedSys.mapsRegistry;
  if (registry.maps.length === 0) {
    throw new Error("当前世界未配置坐标地图，无法执行 travels 移动指令");
  }
  const allChars = truth.characters.all();
  const cids = [...new Set(item.cids)]
    .filter((cid) => cid in allChars && truth.characters.get(cid).alive !== false)
    .sort((a, b) => a.localeCompare(b));
  if (cids.length === 0) return null;

  const roots = buildMapEvalRoots(truth);
  const clock = truth.world.clock;
  const leadCid = cids[0]!;
  const departure = getEffectiveCharPoint(truth, parsedSys, leadCid, clock, roots);
  const departureMap = departure?.map ?? registry.maps[0]!;
  const from = departure?.point ?? { x: departureMap.width * 0.5, y: departureMap.height * 0.5 };

  const targetMap =
    item.target_map_id !== undefined
      ? (registry.maps.find((m) => m.id === item.target_map_id) ?? null)
      : departureMap;
  if (targetMap === null) {
    throw new Error(`不存在目标地图 ID: ${item.target_map_id}`);
  }

  const switchingMaps = targetMap.id !== departureMap.id;
  const { to, targetLocation, resolvedDestName } = resolveTravelTarget(targetMap, item, switchingMaps);
  const travelers = cids.map((cid) => buildTravelerContext(truth, parsedSys, cid));
  const extraMinutes = Math.ceil(item.extra_minutes ?? 0);

  if (switchingMaps) {
    // 情况 A：从父地图进入子地图
    if (targetMap.parentMapId === departureMap.id && targetMap.parentLocationId) {
      checkPointDestinationPassable(targetMap, to, travelers, roots, targetLocation);
      const totalMinutes = extraMinutes;
      const segments = appendPauseSegmentIfNeeded([], to, 0, totalMinutes, targetMap, roots, targetLocation);
      return {
        cids,
        departureMap,
        from,
        targetMap,
        to,
        targetLocation,
        resolvedDestName,
        speed: registry.travel?.baseSpeed ?? DEFAULT_TRAVEL_BASE_SPEED,
        travelMinutes: totalMinutes,
        segments,
        extraMinutes,
      };
    }

    // 情况 B：从子地图返回父地图，从父地点出发并在父地图上正常寻路
    if (departureMap.parentMapId === targetMap.id && departureMap.parentLocationId) {
      const parentLoc = targetMap.locations.find((loc) => loc.id === departureMap.parentLocationId);
      const exitFrom: MapPoint = parentLoc !== undefined ? { x: parentLoc.x, y: parentLoc.y } : from;
      const plan = planMapTravel({
        map: targetMap,
        from: exitFrom,
        to,
        travelers,
        roots,
        ...(registry.travel !== undefined ? { config: registry.travel } : {}),
        ...(targetLocation !== null ? { destinationLocation: targetLocation } : {}),
      });
      if (!plan.ok) {
        throw new Error(plan.reason);
      }
      const totalMinutes = plan.travelMinutes + extraMinutes;
      const segments = appendPauseSegmentIfNeeded(
        plan.segments,
        to,
        plan.travelMinutes,
        totalMinutes,
        targetMap,
        roots,
        targetLocation,
      );
      return {
        cids,
        departureMap,
        from: exitFrom,
        targetMap,
        to,
        targetLocation,
        resolvedDestName,
        speed: plan.speed,
        travelMinutes: totalMinutes,
        segments,
        extraMinutes,
      };
    }

    // 情况 C：其他跨地图转移
    checkPointDestinationPassable(targetMap, to, travelers, roots, targetLocation);
    const totalMinutes = extraMinutes;
    const segments = appendPauseSegmentIfNeeded([], to, 0, totalMinutes, targetMap, roots, targetLocation);
    return {
      cids,
      departureMap,
      from,
      targetMap,
      to,
      targetLocation,
      resolvedDestName,
      speed: registry.travel?.baseSpeed ?? DEFAULT_TRAVEL_BASE_SPEED,
      travelMinutes: totalMinutes,
      segments,
      extraMinutes,
    };
  }

  // 同图寻路移动
  const plan = planMapTravel({
    map: targetMap,
    from,
    to,
    travelers,
    roots,
    ...(registry.travel !== undefined ? { config: registry.travel } : {}),
    ...(targetLocation !== null ? { destinationLocation: targetLocation } : {}),
  });
  if (!plan.ok) {
    throw new Error(plan.reason);
  }
  const totalMinutes = plan.travelMinutes + extraMinutes;
  const segments = appendPauseSegmentIfNeeded(
    plan.segments,
    to,
    plan.travelMinutes,
    totalMinutes,
    targetMap,
    roots,
    targetLocation,
  );
  return {
    cids,
    departureMap,
    from,
    targetMap,
    to,
    targetLocation,
    resolvedDestName,
    speed: plan.speed,
    travelMinutes: totalMinutes,
    segments,
    extraMinutes,
  };
}

/** 干跑校验 GM 裁决包内的 travels 指令（任意目标不存在、不可通行或寻路失败均抛错）。 */
export function validateGmTravels(
  truth: TruthStores,
  parsedSys: ParsedSys,
  travels: readonly AdjudicationTravel[],
): void {
  for (const item of travels) {
    resolveSingleTravelPlan(truth, parsedSys, item);
  }
}

/** 执行 GM 裁决包内的 travels 指令：写入起点/终点位置、travel 状态并覆盖目标成员 timer。 */
export function applyGmTravels(
  truth: TruthStores,
  parsedSys: ParsedSys,
  travels: readonly AdjudicationTravel[],
  _rollDice: DicePort,
): ApplyGmTravelsResult {
  const changes: VarChange[] = [];
  const overriddenTimers = new Map<string, number>();
  const clock = truth.world.clock;

  for (const item of travels) {
    const resolved = resolveSingleTravelPlan(truth, parsedSys, item);
    if (resolved === null) continue;
    const { cids, from, targetMap, to, targetLocation, resolvedDestName, speed, travelMinutes, segments } =
      resolved;

    if (travelMinutes <= 0) {
      for (const cid of cids) {
        changes.push(
          ...syncCharacterMapPosition(truth, parsedSys, cid, targetMap.id, to.x, to.y, {
            locationName: resolvedDestName,
            location: targetLocation,
          }),
        );
        changes.push(...truth.characters.setVars(cid, { travel: null }));
      }
      continue;
    }

    const arriveAt = clock + travelMinutes;
    const travelState: CharacterTravelState = {
      mapId: targetMap.id,
      startedAt: clock,
      arriveAt,
      speed,
      segments,
      destination: {
        x: to.x,
        y: to.y,
        locationId: targetLocation?.id ?? null,
        locationName: resolvedDestName,
      },
      companionCids: [...cids],
      peacefulWakeCount: 0,
    };
    const movingName = `前往${resolvedDestName}`;
    for (const cid of cids) {
      changes.push(
        ...syncCharacterMapPosition(truth, parsedSys, cid, targetMap.id, from.x, from.y, {
          locationName: movingName,
        }),
      );
      changes.push(...truth.characters.setVars(cid, { timer: arriveAt, travel: travelState }));
      overriddenTimers.set(cid, arriveAt);
    }
  }

  return { changes, overriddenTimers };
}

/** 按目标时钟推进全体旅途中角色的实时位置；抵达者落到目的地并重派生分组。 */
export function advanceTravelsToClock(
  truth: TruthStores,
  parsedSys: ParsedSys,
  clock: number,
  rollDice: DicePort,
): AdvanceTravelsResult {
  const registry = parsedSys.mapsRegistry;
  if (registry.maps.length === 0) return { changes: [], arrivedCids: [] };

  const changes: VarChange[] = [];
  const arrivedCids: string[] = [];
  const roots = buildMapEvalRoots(truth);
  const allChars = truth.characters.all();

  for (const cid of Object.keys(allChars).sort((a, b) => a.localeCompare(b))) {
    const state = allChars[cid]!;
    if (state.alive === false || state.travel === null) continue;
    const travel = state.travel;
    const map = registry.maps.find((m) => m.id === travel.mapId);
    if (clock >= travel.arriveAt) {
      const targetLoc =
        map !== undefined && travel.destination.locationId !== null
          ? (map.locations.find((loc) => loc.id === travel.destination.locationId) ?? null)
          : null;
      changes.push(
        ...syncCharacterMapPosition(
          truth,
          parsedSys,
          cid,
          travel.mapId,
          travel.destination.x,
          travel.destination.y,
          {
            locationName: travel.destination.locationName,
            location: targetLoc,
          },
        ),
      );
      changes.push(...truth.characters.setVars(cid, { travel: null }));
      arrivedCids.push(cid);
    } else {
      const actorTree = truth.characters.tree(cid) as Record<string, unknown>;
      const sampled = sampleTravelAtClock(travel, clock, map, roots, actorTree);
      const road =
        map !== undefined && sampled.roadId !== null
          ? (map.roads.find((r) => r.id === sampled.roadId) ?? null)
          : null;
      changes.push(
        ...syncCharacterMapPosition(truth, parsedSys, cid, travel.mapId, sampled.x, sampled.y, {
          road,
        }),
      );
    }
  }

  if (arrivedCids.length > 0) {
    changes.push(...rederiveGroups(truth, rollDice));
  }
  return { changes, arrivedCids };
}

/** 中断指定角色的旅途，在当前时钟插值坐标落地并清空 travel 状态。 */
export function interruptCharacterTravel(
  truth: TruthStores,
  parsedSys: ParsedSys,
  cid: string,
  clock: number,
  locationNameOverride?: string,
): VarChange[] {
  const state = truth.characters.get(cid);
  if (state.travel === null) return [];
  const travel = state.travel;
  const registry = parsedSys.mapsRegistry;
  const map = registry.maps.find((m) => m.id === travel.mapId);
  const roots = buildMapEvalRoots(truth);
  const actorTree = truth.characters.tree(cid) as Record<string, unknown>;
  const sampled = sampleTravelAtClock(travel, clock, map, roots, actorTree);
  const road =
    map !== undefined && sampled.roadId !== null
      ? (map.roads.find((r) => r.id === sampled.roadId) ?? null)
      : null;
  const locName =
    locationNameOverride ??
    (road?.name || sampled.regionName || `前往${travel.destination.locationName}途中`);

  const changes: VarChange[] = [];
  changes.push(
    ...syncCharacterMapPosition(truth, parsedSys, cid, travel.mapId, sampled.x, sampled.y, {
      locationName: locName,
      road,
    }),
  );
  changes.push(...truth.characters.setVars(cid, { travel: null }));
  return changes;
}

/** 在 [windowStart, windowEnd] 时间窗内探测最早的同图旅途接近相遇事件。 */
export function detectNextTravelEncounter(
  truth: TruthStores,
  parsedSys: ParsedSys,
  windowStart: number,
  windowEnd: number,
): NextEncounterInfo | null {
  if (windowEnd <= windowStart) return null;
  const registry = parsedSys.mapsRegistry;
  const encounterDistanceByMap = new Map<string, number>();
  const mapById = new Map<string, MapDefinition>();
  for (const map of registry.maps) {
    mapById.set(map.id, map);
    const encounterPixels = encounterDistanceToPixels(map);
    if (encounterPixels !== null) encounterDistanceByMap.set(map.id, encounterPixels);
  }
  if (encounterDistanceByMap.size === 0) return null;

  const allChars = truth.characters.all();
  const groupBuckets = new Map<string, string[]>();
  for (const cid of Object.keys(allChars).sort((a, b) => a.localeCompare(b))) {
    const state = allChars[cid]!;
    if (state.alive === false) continue;
    const key = state.group !== 0 ? `g${state.group}` : `s${cid}`;
    const bucket = groupBuckets.get(key);
    if (bucket === undefined) groupBuckets.set(key, [cid]);
    else bucket.push(cid);
  }

  const roots = buildMapEvalRoots(truth);
  const entities: EncounterEntityInput[] = [];
  const memberCidsByKey = new Map<string, string[]>();
  const entityByKey = new Map<string, EncounterEntityInput>();
  let anyMoving = false;

  for (const [key, members] of groupBuckets) {
    const leadCid = members[0]!;
    const leadState = allChars[leadCid]!;
    const travel = members.map((cid) => allChars[cid]!.travel).find((t) => t !== null) ?? null;

    let mapId: string | null = null;
    let staticPos: MapPoint | null = null;
    if (travel !== null) {
      mapId = travel.mapId;
      const map = mapById.get(mapId);
      const sampled = sampleTravelAtClock(
        travel,
        windowStart,
        map,
        roots,
        truth.characters.tree(leadCid) as Record<string, unknown>,
      );
      staticPos = { x: sampled.x, y: sampled.y };
    } else {
      const pos = resolveCharacterMapPosition(truth.characters.tree(leadCid), registry);
      if (pos.map !== null && pos.x !== null && pos.y !== null) {
        mapId = pos.map.id;
        staticPos = { x: pos.x, y: pos.y };
      }
    }

    if (mapId === null || staticPos === null || !encounterDistanceByMap.has(mapId)) continue;
    if (travel !== null) anyMoving = true;

    const entity: EncounterEntityInput = {
      key,
      mapId,
      locationName: leadState.location.name,
      staticPos,
      travel,
    };
    entities.push(entity);
    entityByKey.set(key, entity);
    memberCidsByKey.set(key, members);
  }

  if (!anyMoving || entities.length < 2) return null;

  const hit = findEarliestEncounter(entities, windowStart, windowEnd, encounterDistanceByMap, mapById);
  if (hit === null) return null;

  const cids = [
    ...new Set([...(memberCidsByKey.get(hit.keyA) ?? []), ...(memberCidsByKey.get(hit.keyB) ?? [])]),
  ].sort((a, b) => a.localeCompare(b));

  const map = mapById.get(hit.mapId);
  const midPt: MapPoint = {
    x: (hit.posA.x + hit.posB.x) * 0.5,
    y: (hit.posA.y + hit.posB.y) * 0.5,
  };
  let roadName: string | null = null;
  if (map !== undefined) {
    for (const key of [hit.keyA, hit.keyB]) {
      const ent = entityByKey.get(key);
      if (ent?.travel !== null && ent?.travel !== undefined) {
        const sampled = sampleTravelAtClock(ent.travel, hit.exactTime, map, roots);
        if (sampled.roadId !== null) {
          const road = map.roads.find((r) => r.id === sampled.roadId);
          if (road !== undefined) {
            roadName = road.name;
            break;
          }
        }
      }
    }
  }
  const regionName =
    map !== undefined ? resolveEffectivePointAttributes(map, midPt, roots).regionName : null;
  const locationName = roadName ?? regionName ?? "野外遭遇点";

  return {
    time: hit.time,
    mapId: hit.mapId,
    cids,
    locationName,
  };
}

registerTravelAdvancer((truth, clock, rollDice) =>
  advanceTravelsToClock(truth, parseSys(truth.sys.saveData()), clock, rollDice),
);
