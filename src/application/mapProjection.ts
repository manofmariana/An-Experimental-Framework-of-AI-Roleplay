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
  regionChain as computeRegionChain,
  regionDepth,
  resolveCharacterMapPosition,
  resolveLocationEffectiveLevel,
  type MapBindings,
  type MapPoint,
  type MapRegion,
} from "../vars/maps.js";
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
  level: number;
  depth: number;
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
  description?: string;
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
}

export interface ProjectedMap {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string | null;
  backgroundUrl: string | null;
  regions: ProjectedMapRegion[];
  locations: ProjectedMapLocation[];
  characters: ProjectedMapCharacter[];
}

export interface MapViewProjection {
  enabled: boolean;
  bindings: MapBindings;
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

function formatDistance(distance: number): string {
  return Number.isInteger(distance) ? String(distance) : distance.toFixed(1);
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
  if (registry.maps.length === 0) {
    return {
      enabled: false,
      bindings: registry.bindings,
      maps: [],
    };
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
      return {
        id: region.id,
        name: region.name,
        parentId: parentVisible,
        polygon: region.polygon,
        level: region.level,
        depth: regionDepth(map, region.id),
        ...(region.description !== undefined ? { description: region.description } : {}),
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
        return {
          id: loc.id,
          name: loc.name,
          x: loc.x,
          y: loc.y,
          regionId: visibleRegionId,
          ...(loc.level !== undefined ? { level: loc.level } : {}),
          effectiveLevel: resolved.level,
          regionChain: toChainItems(map, resolved.regionChain, options?.omniscient ? undefined : visibleRegionIds),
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
      regions,
      locations,
      characters: resolvedCharsByMap.get(map.id)!,
    };
  });

  for (const cid of cids) {
    if (!isCharacterLocationVisible(truth, parsedSys, cid, scope, options)) continue;
    const state = states[cid]!;
    const tree = truth.characters.tree(cid);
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
    });
  }

  return {
    enabled: true,
    bindings: registry.bindings,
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

  if (reader.kind === "gm") {
    // 1. 全图概览（区域层级链、level 与描述、全部地点）
    for (const map of registry.maps) {
      const lines: string[] = [`地图「${map.name}」（id=${map.id}，尺寸 ${map.width}×${map.height}）`];
      if (map.regions.length > 0) {
        lines.push("区域层级：");
        for (const region of map.regions) {
          const chain = computeRegionChain(map, region.id);
          const desc = region.description ? `：${region.description}` : "";
          lines.push(`- ${formatChainText(chain)}${desc}`);
        }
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
        .map((n) => `${n.location.name}（距离 ${formatDistance(n.distance)}${n.effectiveLevel !== null ? `，level ${n.effectiveLevel}` : ""}）`)
        .join("、");
      const nearbyText = nearby ? `；邻近地点：${nearby}` : "";
      charLines.push(
        `- @${cid}（${state.name}）：地图「${pos.map.name}」，坐标 (${pos.x}, ${pos.y})${sourceNote}${chainText}${levelText}${nearbyText}`,
      );
    }
    if (charLines.length > 0) {
      entries.push({ content: ["角色当前空间位置：", ...charLines].join("\n") });
    }
    return entries;
  }

  // reader.kind === "character"：受 TAG 迷雾严格过滤
  const selfCid = reader.cid;
  const selfTree = truth.characters.tree(selfCid);
  const pos = resolveCharacterMapPosition(selfTree, registry);

  if (pos.map !== null && pos.x !== null && pos.y !== null && pos.source !== "none") {
    const visibleRegionIds = new Set(
      pos.map.regions.filter((r) => passTags(r.tags ?? [], scope, r)).map((r) => r.id),
    );
    const visibleChain = pos.regionChain.filter((r) => visibleRegionIds.has(r.id));
    const lines: string[] = [`你当前位于地图「${pos.map.name}」，坐标 (${pos.x}, ${pos.y})`];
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
        .map((n) => `${n.location.name}（距离 ${formatDistance(n.distance)}${n.effectiveLevel !== null ? `，level ${n.effectiveLevel}` : ""}）`)
        .join("、");
      lines.push(`周边可见地点：${nearbyText}`);
    }
    entries.push({ content: lines.join("\n"), owner: selfCid });
  }

  // 可见区域与地点概览
  for (const map of registry.maps) {
    const visibleRegions = map.regions.filter((r) => passTags(r.tags ?? [], scope, r));
    const visibleRegionIds = new Set(visibleRegions.map((r) => r.id));
    const visibleLocations = map.locations.filter((loc) => passTags(loc.tags ?? [], scope, loc));
    if (visibleRegions.length === 0 && visibleLocations.length === 0) continue;

    const lines: string[] = [`可见地图信息「${map.name}」：`];
    if (visibleRegions.length > 0) {
      lines.push("可见区域：");
      for (const r of visibleRegions) {
        const chain = computeRegionChain(map, r.id).filter((item) => visibleRegionIds.has(item.id));
        const desc = r.description ? `：${r.description}` : "";
        lines.push(`- ${formatChainText(chain)}${desc}`);
      }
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
