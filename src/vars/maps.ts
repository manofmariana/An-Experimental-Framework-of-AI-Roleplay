/**
 * 坐标地图契约与空间几何引擎（纯逻辑，零 IO，禁依赖 truth/agents/server/application/scheduler）。
 *
 * 地图数据存储在世界包 maps.json，新会话拷入存档 sys.json 副本：
 * - 多张地图（id 唯一，width/height 正有限数，可选背景底图文件名）
 * - 分级区域（polygon 多边形顶点数组，至少 3 点；parentId 表达嵌套父子关系，禁止成环；带有限数 level 与自由内容侧 TAG 挂载 1..19）
 * - 地点（坐标 (x, y)，可选显式 regionId 与独立 level，缺省时按最内层包含区域推导与继承）
 * - bindings 路径绑定默认依托角色 location 容器：coordsPath 指向多级坐标数组
 *   location.coords；mapIdPath/xPath/yPath/regionPath/levelPath 保留为旧扁平字段兼容读取
 */
import { z } from "zod";
import {
  IMAGE_ASSET_MIME_BY_EXT,
  isSafeImageAssetFilename,
  mimeTypeForImageAsset,
} from "../shared/imageAsset.js";
import type { AbilitiesRegistry } from "./abilities.js";
import { assertValidTriggerExpr } from "./triggerExpr.js";

// ---------------------------------------------------------------------------
// 底图资产文件名安全校验与 MIME 映射（复用 shared/imageAsset，保留原名别名）
// ---------------------------------------------------------------------------

export const MAP_ASSET_MIME_BY_EXT = IMAGE_ASSET_MIME_BY_EXT;

/** 校验底图文件名是否安全（无路径分隔符/.. /控制字符，且扩展名为 png/jpg/jpeg/webp）。 */
export const isSafeMapAssetFilename = isSafeImageAssetFilename;

/** 按扩展名返回底图 MIME 类型（非法扩展名返回 null）。 */
export const mimeTypeForMapAsset = mimeTypeForImageAsset;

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

/** 显式道路连接点（路口 / 共享顶点）：可被道路顶点通过 pointRefs 绑定。 */
export const MapJunctionSchema = z
  .object({
    id: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    name: z.string().optional(),
  })
  .strict();
export type MapJunction = z.infer<typeof MapJunctionSchema>;

/** 道路顶点对同图地点或连接点的显式引用。 */
export const MapRoadPointRefSchema = z
  .object({
    kind: z.enum(["location", "junction"]),
    id: z.string().min(1),
  })
  .strict();
export type MapRoadPointRef = z.infer<typeof MapRoadPointRefSchema>;

/** 可选标签偏移（地图坐标单位；允许负值，将标签锚点从默认位置平移）。 */
export const MapLabelOffsetSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
  })
  .strict();
export type MapLabelOffset = z.infer<typeof MapLabelOffsetSchema>;

export const MapTagMountSchema = z
  .object({
    name: z.string().min(1),
    level: z.number().int().min(1).max(19),
  })
  .strict();
export type MapTagMount = z.infer<typeof MapTagMountSchema>;

export const MapLevelRuleSchema = z
  .object({
    when: z.string().min(1),
    level: z.number().finite(),
  })
  .strict();
export type MapLevelRule = z.infer<typeof MapLevelRuleSchema>;

export const MapSpeedFactorRuleSchema = z
  .object({
    when: z.string().min(1),
    speedFactor: z.number().positive().finite(),
  })
  .strict();
export type MapSpeedFactorRule = z.infer<typeof MapSpeedFactorRuleSchema>;

export const MapDistanceUnitSchema = z.enum(["cm", "m", "km"]);
export type MapDistanceUnit = z.infer<typeof MapDistanceUnitSchema>;

export const MapSpeedUnitSchema = z.enum(["km/h", "m/min", "m/s", "km/min"]);
export type MapSpeedUnit = z.infer<typeof MapSpeedUnitSchema>;

export const MapScaleSchema = z
  .object({
    unitsPerPixel: z.number().positive().finite(),
    unit: MapDistanceUnitSchema,
  })
  .strict();
export type MapScale = z.infer<typeof MapScaleSchema>;

export const MapRegionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** 父区域 ID（省略或 null = 顶层大区域；同图内须存在且不可成环） */
    parentId: z.string().min(1).nullable().optional(),
    /** 多边形顶点数组（至少 3 个点；矩形由 4 顶点表达，统一数据结构） */
    polygon: z.array(MapPointSchema).min(3),
    /** 合并产生的附加地块（每个多边形至少 3 点；空时省略）。与 polygon 共同组成同一区域。 */
    extraPolygons: z.array(z.array(MapPointSchema).min(3)).optional(),
    /** 区域层级 / 探索与突发参考基准 level（有限数，可由子地点继承） */
    level: z.number().finite(),
    /** 动态 level 覆写规则（按序取首条命中） */
    levelRules: z.array(MapLevelRuleSchema).optional(),
    /** 静态可通行标记（运行期缺省 true） */
    passable: z.boolean().optional(),
    /** 动态可通行条件表达式（设定时优先判定；群体全员须为真） */
    passableWhen: z.string().min(1).optional(),
    /** 通行所需能力列表（群体全员须持有全部能力） */
    requiredAbilities: z.array(z.string().min(1)).optional(),
    /** 静态移速系数（运行期缺省 1） */
    speedFactor: z.number().positive().finite().optional(),
    /** 动态移速系数覆写规则（按序取首条命中） */
    speedFactorRules: z.array(MapSpeedFactorRuleSchema).optional(),
    /** 标签显式偏移（可选；缺省由布局自动避让） */
    labelOffset: MapLabelOffsetSchema.optional(),
    /** 是否隐藏标签（可选；选中或悬停时仍会展示） */
    labelHidden: z.boolean().optional(),
    description: z.string().optional(),
    /** 内容侧 TAG 挂载（缺省空数组 = 全员可见；用于探索迷雾/秘密区域隔离） */
    tags: z.array(MapTagMountSchema).optional(),
  })
  .strict();
export type MapRegion = z.infer<typeof MapRegionSchema>;

export const MapRoadSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** 道路折线顶点序列（至少 2 个点） */
    points: z.array(MapPointSchema).min(2),
    /** 与 points 等长的可选绑定引用；null 表示使用裸坐标 */
    pointRefs: z.array(MapRoadPointRefSchema.nullable()).optional(),
    /** 是否双向通行（运行期缺省 true） */
    bidirectional: z.boolean().optional(),
    /** 道路独立 level（可选；缺省继承所在区域） */
    level: z.number().finite().optional(),
    /** 动态 level 覆写规则（按序取首条命中） */
    levelRules: z.array(MapLevelRuleSchema).optional(),
    /** 静态移速系数（运行期缺省 1） */
    speedFactor: z.number().positive().finite().optional(),
    /** 分段移速系数（若设置，长度须等于 points.length - 1） */
    segmentFactors: z.array(z.number().positive().finite()).optional(),
    /** 动态移速系数覆写规则（按序取首条命中） */
    speedFactorRules: z.array(MapSpeedFactorRuleSchema).optional(),
    /** 静态可通行标记（运行期缺省 true） */
    passable: z.boolean().optional(),
    /** 动态可通行条件表达式（设定时优先判定；群体全员须为真） */
    passableWhen: z.string().min(1).optional(),
    /** 通行所需能力列表（群体全员须持有全部能力） */
    requiredAbilities: z.array(z.string().min(1)).optional(),
    /** 内容侧 TAG 挂载（用于密道等：群体至少一人满足即可通行） */
    tags: z.array(MapTagMountSchema).optional(),
    /** 标签显式偏移（可选；缺省由布局自动避让） */
    labelOffset: MapLabelOffsetSchema.optional(),
    /** 是否隐藏标签（可选；选中或悬停时仍会展示） */
    labelHidden: z.boolean().optional(),
    description: z.string().optional(),
  })
  .strict();
export type MapRoad = z.infer<typeof MapRoadSchema>;

/** 不可通行线：阻断离线直线跨越，仅可沿道路（桥梁/城门/关卡）跨越。 */
export const MapBarrierSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    points: z.array(MapPointSchema).min(2),
    /** 静态可通行标记（不可通行线缺省 false = 阻断；设为 true 表示临时放行/失效） */
    passable: z.boolean().optional(),
    /** 动态放行条件表达式（全员求值为真时允许离线直接跨越） */
    passableWhen: z.string().min(1).optional(),
    /** 离线直接跨越所需能力（如飞行/渡河；全员持有时可离线跨越） */
    requiredAbilities: z.array(z.string().min(1)).optional(),
    labelOffset: MapLabelOffsetSchema.optional(),
    labelHidden: z.boolean().optional(),
    description: z.string().optional(),
    tags: z.array(MapTagMountSchema).optional(),
  })
  .strict();
export type MapBarrier = z.infer<typeof MapBarrierSchema>;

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
    /** 动态 level 覆写规则（按序取首条命中） */
    levelRules: z.array(MapLevelRuleSchema).optional(),
    /** 静态移速系数（可选） */
    speedFactor: z.number().positive().finite().optional(),
    /** 动态移速系数覆写规则（按序取首条命中） */
    speedFactorRules: z.array(MapSpeedFactorRuleSchema).optional(),
    /** 静态可通行标记（运行期缺省 true） */
    passable: z.boolean().optional(),
    /** 动态可通行条件表达式（设定时优先判定；群体全员须为真） */
    passableWhen: z.string().min(1).optional(),
    /** 通行所需能力列表（群体全员须持有全部能力） */
    requiredAbilities: z.array(z.string().min(1)).optional(),
    /** 标签显式偏移（可选；缺省由布局自动避让） */
    labelOffset: MapLabelOffsetSchema.optional(),
    /** 是否隐藏标签（可选；选中或悬停时仍会展示） */
    labelHidden: z.boolean().optional(),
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
    /** 地图层级类型（可选） */
    kind: z.enum(["world", "submap", "scene"]).optional(),
    /** 父地图 ID（与 parentLocationId 成对出现或同时为空） */
    parentMapId: z.string().min(1).nullable().optional(),
    /** 父地图上对应的地点 ID（与 parentMapId 成对出现或同时为空） */
    parentLocationId: z.string().min(1).nullable().optional(),
    /** 寻路模式（运行期缺省 straight） */
    routingMode: z.enum(["straight", "road"]).optional(),
    /** 道路折线集合（缺省空数组） */
    roads: z.array(MapRoadSchema).default([]),
    /** 不可通行线折线集合（缺省空数组；阻断离线直接跨越，仅道路可跨） */
    barriers: z.array(MapBarrierSchema).default([]),
    /** 显式连接点集合（缺省空数组） */
    junctions: z.array(MapJunctionSchema).default([]),
    /** 同图相遇判定距离（可选，正有限数） */
    encounterDistance: z.number().positive().finite().nullable().optional(),
    /** 可选现实比例尺（每画布像素对应的现实距离与单位） */
    scale: MapScaleSchema.optional(),
    regions: z.array(MapRegionSchema).default([]),
    locations: z.array(MapLocationSchema).default([]),
  })
  .strict();
export type MapDefinition = z.infer<typeof MapDefinitionSchema>;

/** 解析道路顶点的当前坐标：有效绑定取目标当前坐标，否则保留裸坐标。 */
export function resolveMapRoadPoints(
  map: Pick<MapDefinition, "locations" | "junctions">,
  road: Pick<MapRoad, "points" | "pointRefs">,
): MapPoint[] {
  const locationById = new Map<string, MapLocation>();
  for (const location of map.locations ?? []) locationById.set(location.id, location);
  const junctionById = new Map<string, MapJunction>();
  for (const junction of map.junctions ?? []) junctionById.set(junction.id, junction);
  return road.points.map((point, index) => {
    const ref = road.pointRefs?.[index];
    if (ref !== undefined && ref !== null) {
      if (ref.kind === "location") {
        const target = locationById.get(ref.id);
        if (target !== undefined) return { x: target.x, y: target.y };
      } else if (ref.kind === "junction") {
        const target = junctionById.get(ref.id);
        if (target !== undefined) return { x: target.x, y: target.y };
      }
    }
    return { x: point.x, y: point.y };
  });
}

export const MapPeacefulWakeConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    probability: z.number().min(0).max(1).default(0),
    maxWakesPerTrip: z.number().int().min(0).default(2),
  })
  .strict();
export type MapPeacefulWakeConfig = z.infer<typeof MapPeacefulWakeConfigSchema>;

export const MapTravelConfigSchema = z
  .object({
    speedExpr: z.string().min(1).optional(),
    /** 旅途距离单位（同时决定缺省速度口径与 roadSnapMaxDistance 单位）；缺省沿用各地图比例尺单位 */
    distanceUnit: MapDistanceUnitSchema.optional(),
    /** baseSpeed / speedExpr 的速度单位；有比例尺时缺省按 m/min（默认 60 m/min）换算 */
    speedUnit: MapSpeedUnitSchema.optional(),
    baseSpeed: z.number().positive().finite().default(60),
    groupSpeedMode: z.enum(["min", "avg", "max"]).default("min"),
    roadSnapMaxDistance: z.number().nonnegative().finite().nullable().optional(),
    peacefulWake: MapPeacefulWakeConfigSchema.optional(),
  })
  .strict();
export type MapTravelConfig = z.infer<typeof MapTravelConfigSchema>;

/** 寻路默认基础速度（与默认速度单位 m/min 配合，即 60 m/min）。 */
export const DEFAULT_TRAVEL_BASE_SPEED = 60;
/** 寻路默认速度单位（有比例尺且未显式指定 speedUnit 时使用）。 */
export const DEFAULT_TRAVEL_SPEED_UNIT: MapSpeedUnit = "m/min";

/** 多级位置坐标项：地图 ID、坐标与该图所属区域名链（大 → 小）。 */
export interface LocationCoordEntry {
  map_id: string;
  x: number;
  y: number;
  regions: string[];
}

export const DEFAULT_MAP_BINDINGS = {
  coordsPath: "location.coords",
  mapIdPath: "location.map_id",
  xPath: "location.x",
  yPath: "location.y",
  regionPath: "location.region",
  levelPath: "location.level",
} as const;

export const MapBindingsSchema = z
  .object({
    coordsPath: z.string().min(1).default(DEFAULT_MAP_BINDINGS.coordsPath),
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
    travel: MapTravelConfigSchema.optional(),
    maps: z.array(MapDefinitionSchema).default([]),
  })
  .strict();

export interface MapsRegistry {
  bindings: MapBindings;
  travel?: MapTravelConfig;
  maps: MapDefinition[];
}

export const EMPTY_MAPS_REGISTRY: MapsRegistry = {
  bindings: { ...DEFAULT_MAP_BINDINGS },
  maps: [],
};

// ---------------------------------------------------------------------------
// 严格解析与跨字段语义校验
// ---------------------------------------------------------------------------

function validateDynamicRules(
  entity: {
    passableWhen?: string | undefined;
    levelRules?: readonly MapLevelRule[] | undefined;
    speedFactorRules?: readonly MapSpeedFactorRule[] | undefined;
  },
  ctxLabel: string,
): void {
  if (entity.passableWhen !== undefined) {
    assertValidTriggerExpr(entity.passableWhen, `${ctxLabel}.passableWhen`);
  }
  if (entity.levelRules !== undefined) {
    for (let i = 0; i < entity.levelRules.length; i += 1) {
      assertValidTriggerExpr(entity.levelRules[i]!.when, `${ctxLabel}.levelRules[${i}].when`);
    }
  }
  if (entity.speedFactorRules !== undefined) {
    for (let i = 0; i < entity.speedFactorRules.length; i += 1) {
      assertValidTriggerExpr(entity.speedFactorRules[i]!.when, `${ctxLabel}.speedFactorRules[${i}].when`);
    }
  }
}

function validateRequiredAbilities(
  required: readonly string[] | undefined,
  abilities: AbilitiesRegistry | undefined,
  ctxLabel: string,
): void {
  if (abilities === undefined || required === undefined || Object.keys(abilities.abilities).length === 0) {
    return;
  }
  for (const name of required) {
    if (!Object.hasOwn(abilities.abilities, name)) {
      throw new Error(`${ctxLabel} 引用了未登记的能力: ${name}`);
    }
  }
}

/**
 * 严格解析地图注册表：
 * - 校验 Zod 形状（strict，无多余键）
 * - 校验 maps[].id 唯一
 * - 校验每张图内 regions[].id、roads[].id、barriers[].id、junctions[].id、locations[].id 唯一
 * - 校验地点与连接点坐标位于地图边界内
 * - 校验 region.parentId 在同图存在且无父子循环引用
 * - 校验 road.segmentFactors 长度等于 points.length - 1
 * - 校验 road.pointRefs 长度等于 points.length，且非空引用指向同图存在的地点或连接点
 * - 校验 location.regionId（若非空）在同图存在
 * - 校验 parentMapId / parentLocationId 成对存在、目标合法、无层级循环且同一地点不被多张子图认领
 * - 校验所有 passableWhen / levelRules[].when / speedFactorRules[].when / travel.speedExpr 语法合法且无骰子
 * - 传入非空能力注册表时校验所有 requiredAbilities 已登记
 * - 校验 background（若存在）不含路径分隔符或 .. 且扩展名为 .png/.jpg/.jpeg/.webp
 * - 缺省 bindings 自动补齐 DEFAULT_MAP_BINDINGS
 */
export function parseMapsRegistry(raw: unknown, abilities?: AbilitiesRegistry): MapsRegistry {
  const parsed = MapsRegistrySchema.parse(raw);
  const bindings: MapBindings = {
    coordsPath: parsed.bindings?.coordsPath ?? DEFAULT_MAP_BINDINGS.coordsPath,
    mapIdPath: parsed.bindings?.mapIdPath ?? DEFAULT_MAP_BINDINGS.mapIdPath,
    xPath: parsed.bindings?.xPath ?? DEFAULT_MAP_BINDINGS.xPath,
    yPath: parsed.bindings?.yPath ?? DEFAULT_MAP_BINDINGS.yPath,
    regionPath: parsed.bindings?.regionPath ?? DEFAULT_MAP_BINDINGS.regionPath,
    levelPath: parsed.bindings?.levelPath ?? DEFAULT_MAP_BINDINGS.levelPath,
  };

  if (parsed.travel?.speedExpr !== undefined) {
    assertValidTriggerExpr(parsed.travel.speedExpr, "travel.speedExpr");
  }

  const mapById = new Map<string, MapDefinition>();
  const locationIdsByMap = new Map<string, Set<string>>();
  for (const map of parsed.maps) {
    if (mapById.has(map.id)) {
      throw new Error(`地图 ID 重复: ${map.id}`);
    }
    mapById.set(map.id, map);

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
      const ctx = `地图 "${map.id}" 区域 "${region.id}"`;
      validateDynamicRules(region, ctx);
      validateRequiredAbilities(region.requiredAbilities, abilities, ctx);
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

    const junctionIds = new Set<string>();
    for (const junction of map.junctions) {
      if (junctionIds.has(junction.id)) {
        throw new Error(`地图 "${map.id}" 的连接点 ID 重复: ${junction.id}`);
      }
      junctionIds.add(junction.id);
      if (junction.x < 0 || junction.x > map.width || junction.y < 0 || junction.y > map.height) {
        throw new Error(
          `地图 "${map.id}" 的连接点 "${junction.id}" 坐标超出地图范围: (${junction.x}, ${junction.y})，允许范围 [0, ${map.width}] × [0, ${map.height}]`,
        );
      }
    }

    const roadIds = new Set<string>();
    for (const road of map.roads) {
      if (roadIds.has(road.id)) {
        throw new Error(`地图 "${map.id}" 的道路 ID 重复: ${road.id}`);
      }
      roadIds.add(road.id);
      if (road.segmentFactors !== undefined && road.segmentFactors.length !== road.points.length - 1) {
        throw new Error(
          `地图 "${map.id}" 的道路 "${road.id}" segmentFactors 长度（${road.segmentFactors.length}）必须等于 points.length - 1（${road.points.length - 1}）`,
        );
      }
      const ctx = `地图 "${map.id}" 道路 "${road.id}"`;
      validateDynamicRules(road, ctx);
      validateRequiredAbilities(road.requiredAbilities, abilities, ctx);
    }

    const barrierIds = new Set<string>();
    for (const barrier of map.barriers) {
      if (barrierIds.has(barrier.id)) {
        throw new Error(`地图 "${map.id}" 的不可通行线 ID 重复: ${barrier.id}`);
      }
      barrierIds.add(barrier.id);
      const ctx = `地图 "${map.id}" 不可通行线 "${barrier.id}"`;
      validateDynamicRules(barrier, ctx);
      validateRequiredAbilities(barrier.requiredAbilities, abilities, ctx);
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
      if (loc.x < 0 || loc.x > map.width || loc.y < 0 || loc.y > map.height) {
        throw new Error(
          `地图 "${map.id}" 的地点 "${loc.id}" 坐标超出地图范围: (${loc.x}, ${loc.y})，允许范围 [0, ${map.width}] × [0, ${map.height}]`,
        );
      }
      const ctx = `地图 "${map.id}" 地点 "${loc.id}"`;
      validateDynamicRules(loc, ctx);
      validateRequiredAbilities(loc.requiredAbilities, abilities, ctx);
    }

    for (const road of map.roads) {
      if (road.pointRefs === undefined) continue;
      if (road.pointRefs.length !== road.points.length) {
        throw new Error(
          `地图 "${map.id}" 的道路 "${road.id}" pointRefs 长度（${road.pointRefs.length}）必须等于 points.length（${road.points.length}）`,
        );
      }
      for (let i = 0; i < road.pointRefs.length; i += 1) {
        const ref = road.pointRefs[i];
        if (ref === undefined || ref === null) continue;
        if (ref.kind === "location") {
          if (!locationIds.has(ref.id)) {
            throw new Error(
              `地图 "${map.id}" 的道路 "${road.id}" 第 ${i + 1} 个顶点引用了不存在的地点: ${ref.id}`,
            );
          }
        } else if (ref.kind === "junction") {
          if (!junctionIds.has(ref.id)) {
            throw new Error(
              `地图 "${map.id}" 的道路 "${road.id}" 第 ${i + 1} 个顶点引用了不存在的连接点: ${ref.id}`,
            );
          }
        }
      }
    }
    locationIdsByMap.set(map.id, locationIds);
  }

  // 跨地图层级关系校验：成对出现、目标存在、唯一认领、无环
  const claimedSlots = new Map<string, string>();
  for (const map of parsed.maps) {
    const hasParentMap = map.parentMapId !== undefined && map.parentMapId !== null;
    const hasParentLoc = map.parentLocationId !== undefined && map.parentLocationId !== null;
    if (hasParentMap !== hasParentLoc) {
      throw new Error(`地图 "${map.id}" 的 parentMapId 与 parentLocationId 必须同时设置或同时为空`);
    }
    if (!hasParentMap || !hasParentLoc) continue;
    const parentMapId = map.parentMapId!;
    const parentLocationId = map.parentLocationId!;
    if (!mapById.has(parentMapId)) {
      throw new Error(`地图 "${map.id}" 引用了不存在的父地图: ${parentMapId}`);
    }
    const parentLocIds = locationIdsByMap.get(parentMapId);
    if (parentLocIds === undefined || !parentLocIds.has(parentLocationId)) {
      throw new Error(`地图 "${map.id}" 的父地点 "${parentLocationId}" 在父地图 "${parentMapId}" 中不存在`);
    }
    const slotKey = `${parentMapId}\u0000${parentLocationId}`;
    const existingChild = claimedSlots.get(slotKey);
    if (existingChild !== undefined) {
      throw new Error(
        `父地图 "${parentMapId}" 的地点 "${parentLocationId}" 已被子地图 "${existingChild}" 绑定，不能重复绑定到 "${map.id}"`,
      );
    }
    claimedSlots.set(slotKey, map.id);
  }

  const visitedMaps = new Set<string>();
  for (const map of parsed.maps) {
    if (visitedMaps.has(map.id)) continue;
    const visitingMaps = new Set<string>();
    let curr: MapDefinition | undefined = map;
    while (curr !== undefined) {
      if (visitingMaps.has(curr.id)) {
        throw new Error(`地图层级存在父子循环引用: ${curr.id}`);
      }
      if (visitedMaps.has(curr.id)) break;
      visitingMaps.add(curr.id);
      const parentId: string | null | undefined = curr.parentMapId;
      curr = parentId !== undefined && parentId !== null ? mapById.get(parentId) : undefined;
    }
    for (const id of visitingMaps) visitedMaps.add(id);
  }

  return {
    bindings,
    ...(parsed.travel !== undefined ? { travel: parsed.travel } : {}),
    maps: parsed.maps,
  };
}

/** 返回从顶层地图到目标地图的有序链 [rootMap, ..., map]；找不到返回 []。 */
export function mapHierarchyChain(registry: MapsRegistry, mapId: string): MapDefinition[] {
  const byId = new Map<string, MapDefinition>();
  for (const m of registry.maps) byId.set(m.id, m);
  const chain: MapDefinition[] = [];
  const seen = new Set<string>();
  let curr = byId.get(mapId);
  while (curr !== undefined) {
    if (seen.has(curr.id)) break;
    seen.add(curr.id);
    chain.push(curr);
    const parentId: string | null | undefined = curr.parentMapId;
    curr = parentId !== undefined && parentId !== null ? byId.get(parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/** 返回挂载在指定父地图地点上的子地图；不存在返回 null。 */
export function childMapOfLocation(
  registry: MapsRegistry,
  parentMapId: string,
  locationId: string,
): MapDefinition | null {
  return (
    registry.maps.find(
      (m) => m.parentMapId === parentMapId && m.parentLocationId === locationId,
    ) ?? null
  );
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

/** 返回区域全部地块（主地块在前，附加地块在后）。 */
export function regionPolygonsOf(
  region: Pick<MapRegion, "polygon" | "extraPolygons">,
): readonly (readonly MapPoint[])[] {
  if (region.extraPolygons === undefined || region.extraPolygons.length === 0) {
    return [region.polygon];
  }
  return [region.polygon, ...region.extraPolygons];
}

/** 区域全部地块的绝对面积之和。 */
export function regionArea(region: Pick<MapRegion, "polygon" | "extraPolygons">): number {
  let total = 0;
  for (const poly of regionPolygonsOf(region)) {
    total += polygonArea(poly);
  }
  return total;
}

/** 点是否落在区域任一地块（内部、边上或顶点上）内。 */
export function isPointInRegion(
  point: MapPoint,
  region: Pick<MapRegion, "polygon" | "extraPolygons">,
): boolean {
  for (const poly of regionPolygonsOf(region)) {
    if (isPointInPolygon(point, poly)) return true;
  }
  return false;
}

function isPointStrictlyInPolygon(point: MapPoint, polygon: readonly MapPoint[], eps = GEOM_EPS): boolean {
  if (polygon.length < 3) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const dx = polygon[i]!.x - polygon[j]!.x;
    const dy = polygon[i]!.y - polygon[j]!.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= eps * eps) {
      if (Math.hypot(point.x - polygon[j]!.x, point.y - polygon[j]!.y) <= eps) return false;
    } else {
      const t = ((point.x - polygon[j]!.x) * dx + (point.y - polygon[j]!.y) * dy) / lenSq;
      if (t >= -eps && t <= 1 + eps) {
        const clamped = Math.max(0, Math.min(1, t));
        const projX = polygon[j]!.x + clamped * dx;
        const projY = polygon[j]!.y + clamped * dy;
        if (Math.hypot(point.x - projX, point.y - projY) <= eps) return false;
      }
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

function isPointOnPolygonBoundary(point: MapPoint, polygon: readonly MapPoint[], eps = GEOM_EPS): boolean {
  if (polygon.length < 3) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j]!;
    const b = polygon[i]!;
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

function cross2(a: MapPoint, b: MapPoint, c: MapPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsStrictlyCross(
  a1: MapPoint,
  a2: MapPoint,
  b1: MapPoint,
  b2: MapPoint,
  eps = GEOM_EPS,
): boolean {
  const o1 = cross2(a1, a2, b1);
  const o2 = cross2(a1, a2, b2);
  const o3 = cross2(b1, b2, a1);
  const o4 = cross2(b1, b2, a2);
  const opp12 = (o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps);
  const opp34 = (o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps);
  return opp12 && opp34;
}

interface PolyBbox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function polygonBbox(polygon: readonly MapPoint[]): PolyBbox | null {
  if (polygon.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of polygon) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, maxX, minY, maxY };
}

function bboxesOverlap(a: PolyBbox, b: PolyBbox, eps = GEOM_EPS): boolean {
  return !(
    a.maxX < b.minX - eps ||
    b.maxX < a.minX - eps ||
    a.maxY < b.minY - eps ||
    b.maxY < a.minY - eps
  );
}

function checkPolygonPairOverlap(
  pa: readonly MapPoint[],
  pb: readonly MapPoint[],
  eps = GEOM_EPS,
): "edge_cross" | "interior_overlap" | null {
  for (let i = 0; i < pa.length; i += 1) {
    const a1 = pa[i]!;
    const a2 = pa[(i + 1) % pa.length]!;
    for (let j = 0; j < pb.length; j += 1) {
      const b1 = pb[j]!;
      const b2 = pb[(j + 1) % pb.length]!;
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
    const a1 = pa[i]!;
    const a2 = pa[(i + 1) % pa.length]!;
    const mid = { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
    if (isPointStrictlyInPolygon(mid, pb, eps)) return "interior_overlap";
  }
  for (let j = 0; j < pb.length; j += 1) {
    const b1 = pb[j]!;
    const b2 = pb[(j + 1) % pb.length]!;
    const mid = { x: (b1.x + b2.x) * 0.5, y: (b1.y + b2.y) * 0.5 };
    if (isPointStrictlyInPolygon(mid, pa, eps)) return "interior_overlap";
  }
  // 两地块所有顶点与边中点互相落在对方边界上且面积均大于 eps → 判定重合重叠
  if (polygonArea(pa) > eps && polygonArea(pb) > eps) {
    let allOn = true;
    for (let i = 0; i < pa.length && allOn; i += 1) {
      const a1 = pa[i]!;
      const a2 = pa[(i + 1) % pa.length]!;
      const mid = { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
      if (!isPointOnPolygonBoundary(a1, pb, eps) || !isPointOnPolygonBoundary(mid, pb, eps)) {
        allOn = false;
      }
    }
    for (let j = 0; j < pb.length && allOn; j += 1) {
      const b1 = pb[j]!;
      const b2 = pb[(j + 1) % pb.length]!;
      const mid = { x: (b1.x + b2.x) * 0.5, y: (b1.y + b2.y) * 0.5 };
      if (!isPointOnPolygonBoundary(b1, pa, eps) || !isPointOnPolygonBoundary(mid, pa, eps)) {
        allOn = false;
      }
    }
    if (allOn) return "interior_overlap";
  }
  return null;
}

export interface RegionOverlap {
  regionAId: string;
  regionAName: string;
  regionBId: string;
  regionBName: string;
  polyIndexA: number;
  polyIndexB: number;
  reason: "edge_cross" | "interior_overlap";
}

/**
 * 检测地图内所有非父子/非祖孙区域之间的交叉或内部重叠。
 * 同一区域的多个地块之间不检查；仅共享顶点或共线贴边允许放行。
 */
export function findRegionOverlaps(map: Pick<MapDefinition, "regions">): RegionOverlap[] {
  const regions = map.regions;
  if (regions.length < 2) return [];
  const byId = new Map<string, MapRegion>();
  for (const r of regions) byId.set(r.id, r);

  const isAncestor = (ancestorId: string, descId: string): boolean => {
    const seen = new Set<string>();
    let curr = byId.get(descId);
    while (curr !== undefined) {
      if (seen.has(curr.id)) break;
      seen.add(curr.id);
      const pid = curr.parentId;
      if (pid === undefined || pid === null) return false;
      if (pid === ancestorId) return true;
      curr = byId.get(pid);
    }
    return false;
  };

  const polysByIdx = regions.map((r) => {
    const polys = regionPolygonsOf(r);
    return polys.map((poly) => ({ poly, bbox: polygonBbox(poly) }));
  });

  const overlaps: RegionOverlap[] = [];
  for (let i = 0; i < regions.length; i += 1) {
    const a = regions[i]!;
    const polysA = polysByIdx[i]!;
    for (let j = i + 1; j < regions.length; j += 1) {
      const b = regions[j]!;
      if (a.id === b.id || isAncestor(a.id, b.id) || isAncestor(b.id, a.id)) continue;
      const polysB = polysByIdx[j]!;
      for (let paIdx = 0; paIdx < polysA.length; paIdx += 1) {
        const entryA = polysA[paIdx]!;
        if (entryA.bbox === null) continue;
        for (let pbIdx = 0; pbIdx < polysB.length; pbIdx += 1) {
          const entryB = polysB[pbIdx]!;
          if (entryB.bbox === null) continue;
          if (!bboxesOverlap(entryA.bbox, entryB.bbox)) continue;
          const reason = checkPolygonPairOverlap(entryA.poly, entryB.poly);
          if (reason !== null) {
            overlaps.push({
              regionAId: a.id,
              regionAName: a.name,
              regionBId: b.id,
              regionBName: b.name,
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

/** 返回包含该点的所有区域，按 (depth 降序, area 升序, id 升序) 排列；第 0 项为最内层权威区域。 */
export function findContainingRegions(map: MapDefinition, point: MapPoint): MapRegion[] {
  const matched = map.regions.filter((region) => isPointInRegion(point, region));
  const depthCache = new Map<string, number>();
  const areaCache = new Map<string, number>();
  for (const region of matched) {
    depthCache.set(region.id, regionDepth(map, region.id));
    areaCache.set(region.id, regionArea(region));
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
// 地图比例尺与距离换算（纯逻辑，零 IO）
// ---------------------------------------------------------------------------

/** 将距离单位换算为米。 */
export function distanceUnitToMeters(unit: MapDistanceUnit): number {
  if (unit === "cm") return 0.01;
  if (unit === "km") return 1000;
  return 1;
}

/** 将速度单位换算为米/分钟。 */
export function speedUnitToMetersPerMinute(unit: MapSpeedUnit): number {
  switch (unit) {
    case "km/h":
      return 1000 / 60;
    case "m/min":
      return 1;
    case "m/s":
      return 60;
    case "km/min":
      return 1000;
  }
}

export interface ResolvedMapTravelScale {
  hasScale: boolean;
  travelUnit: MapDistanceUnit | null;
  mapUnit: MapDistanceUnit | null;
  unitsPerPixelInTravelUnit: number;
  metersPerPixel: number | null;
  speedUnit: MapSpeedUnit | null;
  speedUnitMetersPerMinute: number;
}

/**
 * 解析地图比例尺与旅途速度单位的换算关系。
 * 无比例尺时保持无量纲像素语义：换算系数为 1、单位为 null。
 */
export function resolveMapTravelScale(
  map: Pick<MapDefinition, "scale">,
  config?: Pick<MapTravelConfig, "distanceUnit" | "speedUnit">,
): ResolvedMapTravelScale {
  const scale = map.scale ?? null;
  if (scale === null) {
    return {
      hasScale: false,
      travelUnit: null,
      mapUnit: null,
      unitsPerPixelInTravelUnit: 1,
      metersPerPixel: null,
      speedUnit: null,
      speedUnitMetersPerMinute: 1,
    };
  }
  const travelUnit = config?.distanceUnit ?? scale.unit;
  const mapUnit = scale.unit;
  const metersPerPixel = scale.unitsPerPixel * distanceUnitToMeters(mapUnit);
  const unitsPerPixelInTravelUnit = metersPerPixel / distanceUnitToMeters(travelUnit);
  const speedUnit: MapSpeedUnit = config?.speedUnit ?? DEFAULT_TRAVEL_SPEED_UNIT;
  const speedUnitMetersPerMinute = speedUnitToMetersPerMinute(speedUnit);
  return {
    hasScale: true,
    travelUnit,
    mapUnit,
    unitsPerPixelInTravelUnit,
    metersPerPixel,
    speedUnit,
    speedUnitMetersPerMinute,
  };
}

/**
 * 将地图的相遇判定距离换算为画布像素半径。
 * 无比例尺时保持旧的无量纲像素值；无有效距离配置返回 null。
 */
export function encounterDistanceToPixels(
  map: Pick<MapDefinition, "scale" | "encounterDistance">,
): number | null {
  const distance = map.encounterDistance;
  if (typeof distance !== "number" || !Number.isFinite(distance) || distance <= 0) {
    return null;
  }
  const scale = map.scale ?? null;
  if (scale === null) return distance;
  return distance / scale.unitsPerPixel;
}

function formatPlainDistance(distance: number): string {
  if (!Number.isFinite(distance)) return "—";
  return Number.isInteger(distance) ? String(distance) : distance.toFixed(1);
}

function formatMetersDistance(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  if (meters >= 1000) {
    const km = Math.round((meters / 1000) * 100) / 100;
    return `${km} km`;
  }
  const rounded = Math.round(meters * 10) / 10;
  return `${rounded} m`;
}

function formatCentimetersDistance(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  const cm = Math.round(meters * 100 * 10) / 10;
  return `${cm} cm`;
}

function formatDistanceForDisplay(meters: number, preferCentimeters: boolean): string {
  if (preferCentimeters && meters < 1) return formatCentimetersDistance(meters);
  return formatMetersDistance(meters);
}

/**
 * 格式化画布像素距离：有比例尺时按现实米数输出人性化单位，无比例尺时保持旧的无量纲数字。
 */
export function formatScaledDistance(
  pixelDistance: number,
  map?: Pick<MapDefinition, "scale"> | null,
): string {
  const scale = map?.scale ?? null;
  if (scale === null) return formatPlainDistance(pixelDistance);
  const metersPerPixel = scale.unitsPerPixel * distanceUnitToMeters(scale.unit);
  return formatDistanceForDisplay(pixelDistance * metersPerPixel, scale.unit === "cm");
}

/**
 * 将给定单位下的距离格式化为人性化字符串（cm 下不足 1 m 显示 cm，≥1000 m 显示为 km）；
 * unit 为 null 时输出纯数字。
 */
export function formatDistanceInUnit(distance: number, unit: MapDistanceUnit | null): string {
  if (unit === null) return formatPlainDistance(distance);
  return formatDistanceForDisplay(distance * distanceUnitToMeters(unit), unit === "cm");
}

// ---------------------------------------------------------------------------
// 角色地图位置解析与模板脚手架
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 按点分路径读取树值；命中单值外壳（value/tags/detags/formula）时解包为 value。 */
export function readUnwrappedPath(root: unknown, dottedPath: string): unknown {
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

/** 末端外壳解包（仅 value/tags/detags/formula 键）；裸值原样返回。 */
function unwrapShellScalar(value: unknown): unknown {
  if (!isPlainRecord(value) || !Object.hasOwn(value, "value")) return value;
  return Object.keys(value).every((key) => key === "value" || key === "tags" || key === "detags" || key === "formula")
    ? value["value"]
    : value;
}

/**
 * 读取角色树中的多级位置坐标数组（兼容裸数组/外壳数组/元素外壳与裸标量两种形态）。
 * 只保留有效项：map_id 非空字符串、x/y 有限数值；regions 仅收字符串（缺省空表）。
 */
export function readLocationCoordEntries(
  root: unknown,
  dottedPath: string = DEFAULT_MAP_BINDINGS.coordsPath,
): LocationCoordEntry[] {
  const raw = unwrapShellScalar(readUnwrappedPath(root, dottedPath));
  if (!Array.isArray(raw)) return [];
  const out: LocationCoordEntry[] = [];
  for (const rawItem of raw) {
    const item = unwrapShellScalar(rawItem);
    if (!isPlainRecord(item)) continue;
    const mapId = asNonEmptyString(unwrapShellScalar(item["map_id"]));
    const x = asFiniteNumber(unwrapShellScalar(item["x"]));
    const y = asFiniteNumber(unwrapShellScalar(item["y"]));
    if (mapId === null || x === null || y === null) continue;
    const rawRegions = unwrapShellScalar(item["regions"]);
    const regions = Array.isArray(rawRegions)
      ? rawRegions
          .map((name) => unwrapShellScalar(name))
          .filter((name): name is string => typeof name === "string" && name.trim() !== "")
      : [];
    out.push({ map_id: mapId, x, y, regions });
  }
  return out;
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
  const leafCoords = readLocationCoordEntries(charTree, bindings.coordsPath);
  const leaf = leafCoords.length > 0 ? leafCoords[leafCoords.length - 1]! : null;
  const rawMapId = leaf !== null ? leaf.map_id : asNonEmptyString(readUnwrappedPath(charTree, bindings.mapIdPath));
  const rawX = leaf !== null ? leaf.x : asFiniteNumber(readUnwrappedPath(charTree, bindings.xPath));
  const rawY = leaf !== null ? leaf.y : asFiniteNumber(readUnwrappedPath(charTree, bindings.yPath));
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
    coordsPath: bindings?.coordsPath ?? DEFAULT_MAP_BINDINGS.coordsPath,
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

  // location.coords 是系统声明分支的可选末端，不写入作者模板；仅脚手架旧扁平兼容字段。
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
