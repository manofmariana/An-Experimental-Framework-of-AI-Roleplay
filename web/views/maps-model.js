/**
 * 坐标地图编辑器纯逻辑数据模型与几何辅助（零 DOM、零网络）。
 *
 * 管理多地图、分级区域（polygon + parentId + level + tags）、地点（x/y + regionId + level + tags）
 * 以及路径绑定（bindings）的编辑草稿、脏态快照、防成环查询、客户端校验与严格序列化。
 */

export const DEFAULT_MAP_BINDINGS = Object.freeze({
  mapIdPath: "location.map_id",
  xPath: "location.x",
  yPath: "location.y",
  regionPath: "location.region",
  levelPath: "location.level",
});

const MAP_ASSET_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const GEOM_EPS = 1e-9;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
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

/** 鞋带公式计算多边形绝对面积。 */
export function polygonArea(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pj = polygon[j];
    const pi = polygon[i];
    sum += pj.x * pi.y - pi.x * pj.y;
  }
  return Math.abs(sum) * 0.5;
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

/** 返回包含该点的全部区域（深度降序 → 面积升序 → ID 升序）。 */
export function findContainingRegions(map, point) {
  if (!map || !Array.isArray(map.regions)) return [];
  const matched = map.regions.filter((region) => isPointInPolygon(point, region.polygon));
  const depthCache = new Map();
  const areaCache = new Map();
  for (const region of matched) {
    depthCache.set(region.id, regionDepth(map, region.id));
    areaCache.set(region.id, polygonArea(region.polygon));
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

function normalizeBindings(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    mapIdPath: typeof src.mapIdPath === "string" && src.mapIdPath.trim() !== "" ? src.mapIdPath : DEFAULT_MAP_BINDINGS.mapIdPath,
    xPath: typeof src.xPath === "string" && src.xPath.trim() !== "" ? src.xPath : DEFAULT_MAP_BINDINGS.xPath,
    yPath: typeof src.yPath === "string" && src.yPath.trim() !== "" ? src.yPath : DEFAULT_MAP_BINDINGS.yPath,
    regionPath: typeof src.regionPath === "string" && src.regionPath.trim() !== "" ? src.regionPath : DEFAULT_MAP_BINDINGS.regionPath,
    levelPath: typeof src.levelPath === "string" && src.levelPath.trim() !== "" ? src.levelPath : DEFAULT_MAP_BINDINGS.levelPath,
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

function normalizeRegion(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    parentId: typeof raw?.parentId === "string" && raw.parentId !== "" ? raw.parentId : null,
    polygon: normalizePolygon(raw?.polygon),
    level: typeof raw?.level === "number" ? raw.level : Number(raw?.level ?? 1),
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeLocation(raw) {
  const hasLevel = raw?.level !== undefined && raw?.level !== null && raw?.level !== "";
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    x: typeof raw?.x === "number" ? raw.x : Number(raw?.x ?? 0),
    y: typeof raw?.y === "number" ? raw.y : Number(raw?.y ?? 0),
    regionId: typeof raw?.regionId === "string" && raw.regionId !== "" ? raw.regionId : null,
    level: hasLevel ? (typeof raw.level === "number" ? raw.level : Number(raw.level)) : undefined,
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: normalizeTagList(raw?.tags),
  };
}

function normalizeMap(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    width: typeof raw?.width === "number" ? raw.width : Number(raw?.width ?? 1000),
    height: typeof raw?.height === "number" ? raw.height : Number(raw?.height ?? 800),
    background: typeof raw?.background === "string" && raw.background !== "" ? raw.background : null,
    regions: Array.isArray(raw?.regions) ? raw.regions.map(normalizeRegion) : [],
    locations: Array.isArray(raw?.locations) ? raw.locations.map(normalizeLocation) : [],
  };
}

function nextUniqueId(existingSet, prefix) {
  let index = 1;
  while (existingSet.has(`${prefix}_${index}`)) index += 1;
  return `${prefix}_${index}`;
}

function serializeRegistry(bindings, maps) {
  return {
    bindings: {
      mapIdPath: String(bindings.mapIdPath ?? "").trim(),
      xPath: String(bindings.xPath ?? "").trim(),
      yPath: String(bindings.yPath ?? "").trim(),
      regionPath: String(bindings.regionPath ?? "").trim(),
      levelPath: String(bindings.levelPath ?? "").trim(),
    },
    maps: maps.map((map) => {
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
          if (region.parentId !== null && region.parentId !== undefined && region.parentId !== "") {
            outRegion.parentId = region.parentId;
          }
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
          if (typeof loc.description === "string" && loc.description !== "") {
            outLoc.description = loc.description;
          }
          if (Array.isArray(loc.tags) && loc.tags.length > 0) {
            outLoc.tags = loc.tags.map((t) => ({ name: String(t.name ?? "").trim(), level: t.level }));
          }
          return outLoc;
        }),
      };
      if (typeof map.background === "string" && map.background !== "") {
        outMap.background = map.background;
      }
      return outMap;
    }),
  };
}

/** 创建坐标地图编辑器状态模型。 */
export function createMapsModel(initialRegistry = null) {
  let bindings = normalizeBindings(initialRegistry?.bindings);
  let maps = Array.isArray(initialRegistry?.maps) ? initialRegistry.maps.map(normalizeMap) : [];
  let selectedMapId = maps[0]?.id ?? null;
  let selectedEntity = null;
  let baselineSnapshot = JSON.stringify(serializeRegistry(bindings, maps));

  function findMap(mapId) {
    return maps.find((m) => m.id === mapId) ?? null;
  }

  function snapshotNow() {
    return JSON.stringify(serializeRegistry(bindings, maps));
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

  const model = {
    getBindings() {
      return { ...bindings };
    },
    setBindings(patch) {
      if (!isPlainObject(patch)) return;
      for (const key of ["mapIdPath", "xPath", "yPath", "regionPath", "levelPath"]) {
        if (Object.hasOwn(patch, key) && typeof patch[key] === "string") {
          bindings[key] = patch[key];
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
      } else {
        selectedEntity = null;
      }
    },
    isDirty() {
      return snapshotNow() !== baselineSnapshot;
    },
    markSaved() {
      baselineSnapshot = snapshotNow();
    },
    load(registry) {
      bindings = normalizeBindings(registry?.bindings);
      maps = Array.isArray(registry?.maps) ? registry.maps.map(normalizeMap) : [];
      selectedMapId = maps[0]?.id ?? null;
      selectedEntity = null;
      baselineSnapshot = snapshotNow();
    },
    reset() {
      const saved = cloneJson(JSON.parse(baselineSnapshot));
      bindings = normalizeBindings(saved.bindings);
      maps = Array.isArray(saved.maps) ? saved.maps.map(normalizeMap) : [];
      if (selectedMapId === null || findMap(selectedMapId) === null) {
        selectedMapId = maps[0]?.id ?? null;
      }
      if (selectedEntity !== null) {
        model.selectEntity(selectedEntity);
      }
    },

    // ---- 地图 CRUD ----
    addMap({ id, name, width = 1000, height = 800, background = null } = {}) {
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
      return true;
    },
    deleteMap(mapId) {
      const index = maps.findIndex((m) => m.id === mapId);
      if (index === -1) return false;
      maps.splice(index, 1);
      if (selectedMapId === mapId) {
        selectedMapId = maps[Math.min(index, maps.length - 1)]?.id ?? null;
        selectedEntity = null;
      }
      return true;
    },

    // ---- 区域 CRUD ----
    addRegion(mapId, { id, name, parentId = null, polygon, level = 1, description = "", tags = [] } = {}) {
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
        level: typeof level === "number" ? level : Number(level),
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
      if (Object.hasOwn(patch, "level")) {
        region.level = typeof patch.level === "number" ? patch.level : Number(patch.level);
      }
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
      // 联动清理：子区域提升为顶层（parentId = null），归属该区域的地点清空 regionId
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

    // ---- 地点 CRUD ----
    addLocation(mapId, { id, name, x = 0, y = 0, regionId = null, level, description = "", tags = [] } = {}) {
      const map = findMap(mapId);
      if (!map) return null;
      const existingIds = new Set(map.locations.map((l) => l.id));
      const nextId =
        typeof id === "string" && id.trim() !== "" && !existingIds.has(id.trim())
          ? id.trim()
          : nextUniqueId(existingIds, "loc");
      const hasLevel = level !== undefined && level !== null && level !== "";
      const loc = {
        id: nextId,
        name: typeof name === "string" && name.trim() !== "" ? name.trim() : `地点 ${map.locations.length + 1}`,
        x: roundCoord(typeof x === "number" ? x : Number(x)),
        y: roundCoord(typeof y === "number" ? y : Number(y)),
        regionId: typeof regionId === "string" && regionId !== "" ? regionId : null,
        level: hasLevel ? (typeof level === "number" ? level : Number(level)) : undefined,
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
      if (Object.hasOwn(patch, "regionId")) {
        loc.regionId = typeof patch.regionId === "string" && patch.regionId !== "" ? patch.regionId : null;
      }
      if (Object.hasOwn(patch, "level")) {
        if (patch.level === undefined || patch.level === null || patch.level === "") {
          loc.level = undefined;
        } else {
          loc.level = typeof patch.level === "number" ? patch.level : Number(patch.level);
        }
      }
      if (Object.hasOwn(patch, "description") && typeof patch.description === "string") {
        loc.description = patch.description;
      }
      if (Object.hasOwn(patch, "tags")) {
        loc.tags = normalizeTagList(patch.tags);
      }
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
      return true;
    },
    deleteLocation(mapId, locId) {
      const map = findMap(mapId);
      if (!map) return false;
      const index = map.locations.findIndex((l) => l.id === locId);
      if (index === -1) return false;
      map.locations.splice(index, 1);
      if (selectedMapId === map.id && selectedEntity?.kind === "location" && selectedEntity.id === locId) {
        selectedEntity = null;
      }
      return true;
    },

    // ---- 校验与序列化 ----
    validate() {
      const errors = [];
      for (const [key, label] of [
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

      const mapIds = new Set();
      for (const map of maps) {
        const mapId = String(map.id ?? "").trim();
        const mapLabel = `地图「${map.name || mapId || "未命名"}」`;
        if (mapId === "") {
          errors.push(`${mapLabel} 的 ID 不能为空`);
        } else if (mapIds.has(mapId)) {
          errors.push(`地图 ID 重复：${mapId}`);
        } else {
          mapIds.add(mapId);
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
          if (!isFiniteNumber(region.level)) {
            errors.push(`${rLabel} 的 level 必须为有限数`);
          }
          validateTags(region.tags, rLabel, errors);
        }

        // 检查父区域存在性及循环引用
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
          }
          if (loc.regionId !== null && loc.regionId !== undefined && loc.regionId !== "") {
            if (!regionById.has(loc.regionId)) {
              errors.push(`${lLabel} 引用了不存在的区域：${loc.regionId}`);
            }
          }
          if (loc.level !== undefined && loc.level !== null && !isFiniteNumber(loc.level)) {
            errors.push(`${lLabel} 的 level 必须为有限数`);
          }
          validateTags(loc.tags, lLabel, errors);
        }
      }

      return { ok: errors.length === 0, errors };
    },
    toPayload() {
      return serializeRegistry(bindings, maps);
    },
  };

  return model;
}
