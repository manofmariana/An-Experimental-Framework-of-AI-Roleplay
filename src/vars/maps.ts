/**
 * 坐标地图契约与空间几何引擎（纯逻辑，零 IO，禁依赖 truth/agents/server/application/scheduler）。
 *
 * 地图数据存储在世界包 maps.json，新会话拷入存档 sys.json 副本：
 * - 多张地图（id 唯一，width/height 正有限数，可选背景底图文件名）
 * - 分级区域（polygon 多边形顶点数组，至少 3 点；parentId 表达嵌套父子关系，禁止成环；带有限数 level 与自由内容侧 TAG 挂载 1..19）
 * - 地点（坐标 (x, y)，可选显式 regionId 与独立 level，缺省时按最内层包含区域推导与继承）
 * - bindings 路径绑定默认依托角色 location 容器扩展（location.{map_id,x,y,region,level}）
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// 底图资产文件名安全校验与 MIME 映射
// ---------------------------------------------------------------------------

export const MAP_ASSET_MIME_BY_EXT: Readonly<Record<string, "image/png" | "image/jpeg" | "image/webp">> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** 校验底图文件名是否安全（无路径分隔符/.. /控制字符，且扩展名为 png/jpg/jpeg/webp）。 */
export function isSafeMapAssetFilename(filename: string): boolean {
  if (typeof filename !== "string" || filename.length === 0) return false;
  if (filename === "." || filename === ".." || filename.includes("..")) return false;
  if (filename.includes("/") || filename.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(filename)) return false;
  if (filename.trim() !== filename) return false;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = filename.slice(dot).toLowerCase();
  return Object.hasOwn(MAP_ASSET_MIME_BY_EXT, ext);
}

/** 按扩展名返回底图 MIME 类型（非法扩展名返回 null）。 */
export function mimeTypeForMapAsset(filename: string): "image/png" | "image/jpeg" | "image/webp" | null {
  if (!isSafeMapAssetFilename(filename)) return null;
  const dot = filename.lastIndexOf(".");
  const ext = filename.slice(dot).toLowerCase();
  return MAP_ASSET_MIME_BY_EXT[ext] ?? null;
}

// ---------------------------------------------------------------------------
// Zod 数据契约
// ---------------------------------------------------------------------------

export const MapPointSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
  })
  .strict();
export type MapPoint = z.infer<typeof MapPointSchema>;

export const MapTagMountSchema = z
  .object({
    name: z.string().min(1),
    level: z.number().int().min(1).max(19),
  })
  .strict();
export type MapTagMount = z.infer<typeof MapTagMountSchema>;

export const MapRegionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** 父区域 ID（省略或 null = 顶层大区域；同图内须存在且不可成环） */
    parentId: z.string().min(1).nullable().optional(),
    /** 多边形顶点数组（至少 3 个点；矩形由 4 顶点表达，统一数据结构） */
    polygon: z.array(MapPointSchema).min(3),
    /** 区域层级 / 探索与突发参考基准 level（有限数，可由子地点继承） */
    level: z.number().finite(),
    description: z.string().optional(),
    /** 内容侧 TAG 挂载（缺省空数组 = 全员可见；用于探索迷雾/秘密区域隔离） */
    tags: z.array(MapTagMountSchema).optional(),
  })
  .strict();
export type MapRegion = z.infer<typeof MapRegionSchema>;

export const MapLocationSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    /** 显式归属区域 ID（可选；未填时按坐标点包含自动推导最内层区域） */
    regionId: z.string().min(1).nullable().optional(),
    /** 地点独立 level（可选；未填时自动继承所属最内层区域的 level） */
    level: z.number().finite().optional(),
    description: z.string().optional(),
    /** 内容侧 TAG 挂载（缺省空数组 = 全员可见；用于未知地点迷雾隔离） */
    tags: z.array(MapTagMountSchema).optional(),
  })
  .strict();
export type MapLocation = z.infer<typeof MapLocationSchema>;

export const MapDefinitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    width: z.number().positive().finite(),
    height: z.number().positive().finite(),
    /** 可选背景底图文件名（位于世界包 maps/<filename>，禁止路径分隔符） */
    background: z.string().min(1).optional(),
    regions: z.array(MapRegionSchema).default([]),
    locations: z.array(MapLocationSchema).default([]),
  })
  .strict();
export type MapDefinition = z.infer<typeof MapDefinitionSchema>;

export const DEFAULT_MAP_BINDINGS = {
  mapIdPath: "location.map_id",
  xPath: "location.x",
  yPath: "location.y",
  regionPath: "location.region",
  levelPath: "location.level",
} as const;

export const MapBindingsSchema = z
  .object({
    mapIdPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.mapIdPath),
    xPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.xPath),
    yPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.yPath),
    regionPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.regionPath),
    levelPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.levelPath),
  })
  .strict();
export type MapBindings = z.infer<typeof MapBindingsSchema>;

export const MapsRegistrySchema = z
  .object({
    bindings: MapBindingsSchema.optional(),
    maps: z.array(MapDefinitionSchema).default([]),
  })
  .strict();

export interface MapsRegistry {
  bindings: MapBindings;
  maps: MapDefinition[];
}

export const EMPTY_MAPS_REGISTRY: MapsRegistry = {
  bindings: { ...DEFAULT_MAP_BINDINGS },
  maps: [],
};

// ---------------------------------------------------------------------------
// 严格解析与跨字段语义校验
// ---------------------------------------------------------------------------

/**
 * 严格解析地图注册表：
 * - 校验 Zod 形状（strict，无多余键）
 * - 校验 maps[].id 唯一
 * - 校验每张图内 regions[].id、locations[].id 唯一
 * - 校验 region.parentId 在同图存在且无父子循环引用
 * - 校验 location.regionId（若非空）在同图存在
 * - 校验 background（若存在）不含路径分隔符或 .. 且扩展名为 .png/.jpg/.jpeg/.webp
 * - 缺省 bindings 自动补齐 DEFAULT_MAP_BINDINGS
 */
export function parseMapsRegistry(raw: unknown): MapsRegistry {
  const parsed = MapsRegistrySchema.parse(raw);
  const bindings: MapBindings = {
    mapIdPath: parsed.bindings?.mapIdPath ?? DEFAULT_MAP_BINDINGS.mapIdPath,
    xPath: parsed.bindings?.xPath ?? DEFAULT_MAP_BINDINGS.xPath,
    yPath: parsed.bindings?.yPath ?? DEFAULT_MAP_BINDINGS.yPath,
    regionPath: parsed.bindings?.regionPath ?? DEFAULT_MAP_BINDINGS.regionPath,
    levelPath: parsed.bindings?.levelPath ?? DEFAULT_MAP_BINDINGS.levelPath,
  };

  const mapIds = new Set<string>();
  for (const map of parsed.maps) {
    if (mapIds.has(map.id)) {
      throw new Error(`地图 ID 重复: ${map.id}`);
    }
    mapIds.add(map.id);

    if (map.background !== undefined && !isSafeMapAssetFilename(map.background)) {
      throw new Error(
        `地图 "${map.id}" 的底图文件名非法: ${JSON.stringify(map.background)}（禁止 / \\ ..，仅支持 .png/.jpg/.jpeg/.webp）`,
      );
    }

    const regionById = new Map<string, MapRegion>();
    for (const region of map.regions) {
      if (regionById.has(region.id)) {
        throw new Error(`地图 "${map.id}" 的区域 ID 重复: ${region.id}`);
      }
      regionById.set(region.id, region);
    }

    for (const region of map.regions) {
      if (region.parentId !== undefined && region.parentId !== null) {
        if (!regionById.has(region.parentId)) {
          throw new Error(`地图 "${map.id}" 的区域 "${region.id}" 引用了不存在的父区域: ${region.parentId}`);
        }
      }
    }

    // 父子循环引用检测
    const visited = new Set<string>();
    for (const region of map.regions) {
      if (visited.has(region.id)) continue;
      const visiting = new Set<string>();
      let curr: MapRegion | undefined = region;
      while (curr !== undefined) {
        if (visiting.has(curr.id)) {
          throw new Error(`地图 "${map.id}" 的区域存在父子循环引用: ${curr.id}`);
        }
        if (visited.has(curr.id)) break;
        visiting.add(curr.id);
        const parentId: string | null | undefined = curr.parentId;
        curr = parentId !== undefined && parentId !== null ? regionById.get(parentId) : undefined;
      }
      for (const id of visiting) visited.add(id);
    }

    const locationIds = new Set<string>();
    for (const loc of map.locations) {
      if (locationIds.has(loc.id)) {
        throw new Error(`地图 "${map.id}" 的地点 ID 重复: ${loc.id}`);
      }
      locationIds.add(loc.id);
      if (loc.regionId !== undefined && loc.regionId !== null && !regionById.has(loc.regionId)) {
        throw new Error(`地图 "${map.id}" 的地点 "${loc.id}" 引用了不存在的区域: ${loc.regionId}`);
      }
    }
  }

  return {
    bindings,
    maps: parsed.maps,
  };
}

// ---------------------------------------------------------------------------
// 纯空间几何与层级查询算法
// ---------------------------------------------------------------------------

const GEOM_EPS = 1e-9;

function isPointOnSegment(point: MapPoint, a: MapPoint, b: MapPoint): boolean {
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

/** 射线法 + 边界段判定：点落在多边形内部、边上或顶点上均判为包含。 */
export function isPointInPolygon(point: MapPoint, polygon: readonly MapPoint[]): boolean {
  if (polygon.length < 3) return false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (isPointOnSegment(point, polygon[j]!, polygon[i]!)) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i]!;
    const pj = polygon[j]!;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 鞋带公式计算多边形绝对面积。 */
export function polygonArea(polygon: readonly MapPoint[]): number {
  if (polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pj = polygon[j]!;
    const pi = polygon[i]!;
    sum += pj.x * pi.y - pi.x * pj.y;
  }
  return Math.abs(sum) * 0.5;
}

/** 返回从顶层大区域到目标区域的有序链 [root, ..., leaf]；找不到返回 []。 */
export function regionChain(map: MapDefinition, regionId: string): MapRegion[] {
  const byId = new Map<string, MapRegion>();
  for (const r of map.regions) byId.set(r.id, r);
  const chain: MapRegion[] = [];
  const seen = new Set<string>();
  let curr = byId.get(regionId);
  while (curr !== undefined) {
    if (seen.has(curr.id)) break;
    seen.add(curr.id);
    chain.push(curr);
    curr = curr.parentId !== undefined && curr.parentId !== null ? byId.get(curr.parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/** 区域深度（顶层大区域 = 0，子区域 = 1，不存在 = -1）。 */
export function regionDepth(map: MapDefinition, regionId: string): number {
  const chain = regionChain(map, regionId);
  return chain.length === 0 ? -1 : chain.length - 1;
}

/** 返回包含该点的所有区域，按 (depth 降序, area 升序, id 升序) 排列；第 0 项为最内层权威区域。 */
export function findContainingRegions(map: MapDefinition, point: MapPoint): MapRegion[] {
  const matched = map.regions.filter((region) => isPointInPolygon(point, region.polygon));
  const depthCache = new Map<string, number>();
  const areaCache = new Map<string, number>();
  for (const region of matched) {
    depthCache.set(region.id, regionDepth(map, region.id));
    areaCache.set(region.id, polygonArea(region.polygon));
  }
  return matched.sort((a, b) => {
    const depthDiff = (depthCache.get(b.id) ?? 0) - (depthCache.get(a.id) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    const areaDiff = (areaCache.get(a.id) ?? 0) - (areaCache.get(b.id) ?? 0);
    if (areaDiff !== 0) return areaDiff;
    return a.id.localeCompare(b.id);
  });
}

/** 解析地点的有效 level 与所属区域链（优先显式 regionId，否则按坐标推导最内层区域；level 缺省继承最内层区域）。 */
export function resolveLocationEffectiveLevel(
  map: MapDefinition,
  loc: MapLocation,
): { level: number | null; regionChain: MapRegion[] } {
  let chain: MapRegion[] = [];
  if (loc.regionId !== undefined && loc.regionId !== null) {
    chain = regionChain(map, loc.regionId);
  } else {
    const containing = findContainingRegions(map, { x: loc.x, y: loc.y });
    const innermost = containing[0];
    if (innermost !== undefined) {
      chain = regionChain(map, innermost.id);
    }
  }
  const innermostLevel = chain.length > 0 ? chain[chain.length - 1]!.level : null;
  const level = loc.level !== undefined ? loc.level : innermostLevel;
  return { level, regionChain: chain };
}

/** 欧氏距离。 */
export function distanceBetween(a: MapPoint, b: MapPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ---------------------------------------------------------------------------
// 角色地图位置解析与模板脚手架
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUnwrappedPath(root: unknown, dottedPath: string): unknown {
  if (!isPlainRecord(root) || dottedPath.trim() === "") return undefined;
  const segments = dottedPath.split(".");
  let curr: unknown = root;
  for (const seg of segments) {
    if (!isPlainRecord(curr) || !Object.hasOwn(curr, seg)) return undefined;
    curr = curr[seg];
  }
  if (isPlainRecord(curr) && Object.hasOwn(curr, "value")) {
    const keys = Object.keys(curr);
    if (keys.every((k) => k === "value" || k === "tags" || k === "detags" || k === "formula")) {
      return curr["value"];
    }
  }
  return curr;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export interface NearbyMapLocation {
  location: MapLocation;
  distance: number;
  effectiveLevel: number | null;
  regionChain: MapRegion[];
}

export interface ResolvedCharacterMapPosition {
  map: MapDefinition | null;
  mapId: string | null;
  x: number | null;
  y: number | null;
  region: string | null;
  level: number | null;
  locationName: string | null;
  matchedLocation: MapLocation | null;
  source: "coordinates" | "location_name" | "none";
  regionChain: MapRegion[];
  effectiveLevel: number | null;
  nearbyLocations: NearbyMapLocation[];
}

/**
 * 从角色变量树（兼容 { value } 外壳与原始标量）解析其在地图上的位置、区域层级链、有效 level 与邻近地点（按距离升序）。
 * 若无坐标但 location.name 命中某已知地点名，则回退定位到该地点坐标与区域链。
 */
export function resolveCharacterMapPosition(
  charTree: unknown,
  registry: MapsRegistry,
): ResolvedCharacterMapPosition {
  const { bindings, maps } = registry;
  const rawMapId = asNonEmptyString(readUnwrappedPath(charTree, bindings.mapIdPath));
  const rawX = asFiniteNumber(readUnwrappedPath(charTree, bindings.xPath));
  const rawY = asFiniteNumber(readUnwrappedPath(charTree, bindings.yPath));
  const region = asNonEmptyString(readUnwrappedPath(charTree, bindings.regionPath));
  const rawLevel = asFiniteNumber(readUnwrappedPath(charTree, bindings.levelPath));
  const locationName = asNonEmptyString(readUnwrappedPath(charTree, "location.name"));

  let map: MapDefinition | null = null;
  if (rawMapId !== null) {
    map = maps.find((m) => m.id === rawMapId) ?? null;
  } else if (maps.length > 0) {
    map = maps[0] ?? null;
  }

  let x: number | null = rawX;
  let y: number | null = rawY;
  let source: "coordinates" | "location_name" | "none" = "none";
  let matchedLocation: MapLocation | null = null;

  if (rawX !== null && rawY !== null) {
    source = "coordinates";
    if (map !== null && locationName !== null) {
      matchedLocation = map.locations.find((loc) => loc.name === locationName) ?? null;
    }
  } else if (map !== null && locationName !== null) {
    const byName = map.locations.find((loc) => loc.name === locationName) ?? null;
    if (byName !== null) {
      x = byName.x;
      y = byName.y;
      matchedLocation = byName;
      source = "location_name";
    }
  }

  let chain: MapRegion[] = [];
  let effectiveLevel: number | null = rawLevel;
  let nearbyLocations: NearbyMapLocation[] = [];

  if (map !== null && x !== null && y !== null) {
    const point: MapPoint = { x, y };
    if (source === "location_name" && matchedLocation !== null) {
      const resolved = resolveLocationEffectiveLevel(map, matchedLocation);
      chain = resolved.regionChain;
      if (effectiveLevel === null) {
        effectiveLevel = resolved.level;
      }
    } else {
      const containing = findContainingRegions(map, point);
      const innermost = containing[0];
      if (innermost !== undefined) {
        chain = regionChain(map, innermost.id);
      }
      if (effectiveLevel === null) {
        effectiveLevel = chain.length > 0 ? chain[chain.length - 1]!.level : null;
      }
    }

    nearbyLocations = map.locations
      .map((loc) => {
        const resolved = resolveLocationEffectiveLevel(map, loc);
        return {
          location: loc,
          distance: distanceBetween(point, { x: loc.x, y: loc.y }),
          effectiveLevel: resolved.level,
          regionChain: resolved.regionChain,
        };
      })
      .sort((a, b) => {
        if (a.distance !== b.distance) return a.distance - b.distance;
        return a.location.id.localeCompare(b.location.id);
      });
  }

  return {
    map,
    mapId: map?.id ?? rawMapId,
    x,
    y,
    region,
    level: rawLevel,
    locationName,
    matchedLocation,
    source,
    regionChain: chain,
    effectiveLevel,
    nearbyLocations,
  };
}

/**
 * 纯函数：按 bindings 向 rawTemplate.character.children 安全补入尚不存在的声明节点
 * （x/y/level 为 "number"，mapId/region 为 "string"），绝不覆盖已有声明。
 */
export function scaffoldMapBindingsIntoTemplate(
  rawTemplate: unknown,
  bindings?: MapBindings,
): Record<string, unknown> {
  if (!isPlainRecord(rawTemplate)) {
    throw new Error("变量模板必须是对象");
  }
  const cloned = structuredClone(rawTemplate);
  const effective: MapBindings = {
    mapIdPath: bindings?.mapIdPath ?? DEFAULT_MAP_BINDINGS.mapIdPath,
    xPath: bindings?.xPath ?? DEFAULT_MAP_BINDINGS.xPath,
    yPath: bindings?.yPath ?? DEFAULT_MAP_BINDINGS.yPath,
    regionPath: bindings?.regionPath ?? DEFAULT_MAP_BINDINGS.regionPath,
    levelPath: bindings?.levelPath ?? DEFAULT_MAP_BINDINGS.levelPath,
  };

  const rawCharacter = cloned["character"];
  let characterNode: Record<string, unknown>;
  if (!isPlainRecord(rawCharacter)) {
    characterNode = { children: {} };
    cloned["character"] = characterNode;
  } else {
    characterNode = rawCharacter;
  }
  const rawRootChildren = characterNode["children"];
  let rootChildren: Record<string, unknown>;
  if (!isPlainRecord(rawRootChildren)) {
    rootChildren = {};
    characterNode["children"] = rootChildren;
  } else {
    rootChildren = rawRootChildren;
  }

  const targets: readonly { path: string; valueType: "string" | "number" }[] = [
    { path: effective.mapIdPath, valueType: "string" },
    { path: effective.xPath, valueType: "number" },
    { path: effective.yPath, valueType: "number" },
    { path: effective.regionPath, valueType: "string" },
    { path: effective.levelPath, valueType: "number" },
  ];

  for (const target of targets) {
    const segments = target.path.split(".").filter((s) => s.length > 0);
    if (segments.length === 0) continue;
    let cursor: Record<string, unknown> = rootChildren;
    let blocked = false;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      const existing = cursor[seg];
      if (existing === undefined) {
        const nextContainer: Record<string, unknown> = { children: {} };
        cursor[seg] = nextContainer;
        cursor = nextContainer["children"] as Record<string, unknown>;
      } else if (isPlainRecord(existing) && isPlainRecord(existing["children"])) {
        cursor = existing["children"];
      } else {
        // 已有非容器声明，绝不覆盖
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const leaf = segments[segments.length - 1]!;
    if (!Object.hasOwn(cursor, leaf)) {
      cursor[leaf] = target.valueType;
    }
  }

  return cloned;
}
