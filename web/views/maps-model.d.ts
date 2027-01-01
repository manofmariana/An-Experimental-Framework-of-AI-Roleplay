export interface MapPoint {
  x: number;
  y: number;
}

export interface MapJunctionDraft {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface MapRoadPointRef {
  kind: "location" | "junction";
  id: string;
}

export interface MapLabelOffset {
  x: number;
  y: number;
}

export type MapDistanceUnit = "cm" | "m" | "km";
export type MapSpeedUnit = "km/h" | "m/min" | "m/s" | "km/min";

export interface MapScale {
  unitsPerPixel: number;
  unit: MapDistanceUnit;
}

export type MapTagChain = string[];
export type MapTagChains = MapTagChain[];

export interface MapLevelRule {
  when: string;
  level: number;
}

export interface MapSpeedFactorRule {
  when: string;
  speedFactor: number;
}

export interface MapPeacefulWakeConfig {
  enabled: boolean;
  probability: number;
  maxWakesPerTrip: number;
}

export interface MapTravelConfigDraft {
  speedExpr: string;
  distanceUnit: MapDistanceUnit | null;
  speedUnit: MapSpeedUnit | null;
  baseSpeed: number;
  groupSpeedMode: "min" | "avg" | "max";
  roadSnapMaxDistance: number | null;
  peacefulWake: MapPeacefulWakeConfig;
}

export interface MapTravelConfigPayload {
  speedExpr?: string;
  distanceUnit?: MapDistanceUnit;
  speedUnit?: MapSpeedUnit;
  baseSpeed: number;
  groupSpeedMode: "min" | "avg" | "max";
  roadSnapMaxDistance?: number | null;
  peacefulWake?: MapPeacefulWakeConfig;
}

export interface MapBindings {
  coordsPath: string;
  mapIdPath: string;
  xPath: string;
  yPath: string;
  regionPath: string;
  levelPath: string;
}

export interface MapRegionDraft {
  id: string;
  name: string;
  parentId: string | null;
  polygon: MapPoint[];
  extraPolygons?: MapPoint[][] | undefined;
  level: number;
  levelRules: MapLevelRule[];
  passable?: boolean | undefined;
  passableWhen: string;
  requiredAbilities: string[];
  speedFactor?: number | undefined;
  speedFactorRules: MapSpeedFactorRule[];
  labelOffset?: MapLabelOffset | null | undefined;
  labelHidden: boolean;
  description: string;
  tags: MapTagChains;
}

export interface MapRoadDraft {
  id: string;
  name: string;
  points: MapPoint[];
  pointRefs?: Array<MapRoadPointRef | null> | undefined;
  bidirectional: boolean;
  level?: number | undefined;
  levelRules: MapLevelRule[];
  speedFactor?: number | undefined;
  segmentFactors?: number[] | undefined;
  speedFactorRules: MapSpeedFactorRule[];
  passable?: boolean | undefined;
  passableWhen: string;
  requiredAbilities: string[];
  labelOffset?: MapLabelOffset | null | undefined;
  labelHidden: boolean;
  description: string;
  tags: MapTagChains;
}

export interface MapLocationDraft {
  id: string;
  name: string;
  x: number;
  y: number;
  regionId: string | null;
  level?: number | undefined;
  levelRules: MapLevelRule[];
  passable?: boolean | undefined;
  passableWhen: string;
  requiredAbilities: string[];
  speedFactor?: number | undefined;
  speedFactorRules: MapSpeedFactorRule[];
  labelOffset?: MapLabelOffset | null | undefined;
  labelHidden: boolean;
  description: string;
  tags: MapTagChains;
}

export interface MapBarrierDraft {
  id: string;
  name: string;
  points: MapPoint[];
  passable: boolean;
  passableWhen: string;
  requiredAbilities: string[];
  labelOffset?: MapLabelOffset | null | undefined;
  labelHidden: boolean;
  description: string;
  tags: MapTagChains;
}

export interface MapDefinitionDraft {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string | null;
  kind?: "world" | "submap" | "scene" | undefined;
  parentMapId: string | null;
  parentLocationId: string | null;
  routingMode: "straight" | "road";
  encounterDistance: number | null;
  scale: MapScale | null;
  roads: MapRoadDraft[];
  barriers: MapBarrierDraft[];
  junctions: MapJunctionDraft[];
  regions: MapRegionDraft[];
  locations: MapLocationDraft[];
}

export interface MapsRegistryPayload {
  bindings: MapBindings;
  travel?: MapTravelConfigPayload;
  maps: Array<{
    id: string;
    name: string;
    width: number;
    height: number;
    background?: string;
    kind?: "world" | "submap" | "scene";
    parentMapId?: string | null;
    parentLocationId?: string | null;
    routingMode?: "straight" | "road";
    encounterDistance?: number | null;
    scale?: MapScale;
    junctions?: Array<{
      id: string;
      x: number;
      y: number;
      name?: string;
    }>;
    roads?: Array<{
      id: string;
      name: string;
      points: MapPoint[];
      pointRefs?: Array<MapRoadPointRef | null>;
      bidirectional?: boolean;
      level?: number;
      levelRules?: MapLevelRule[];
      speedFactor?: number;
      segmentFactors?: number[];
      speedFactorRules?: MapSpeedFactorRule[];
      passable?: boolean;
      passableWhen?: string;
      requiredAbilities?: string[];
      labelOffset?: MapLabelOffset;
      labelHidden?: boolean;
      description?: string;
      tags?: MapTagChains;
    }>;
    barriers?: Array<{
      id: string;
      name: string;
      points: MapPoint[];
      passable?: boolean;
      passableWhen?: string;
      requiredAbilities?: string[];
      labelOffset?: MapLabelOffset;
      labelHidden?: boolean;
      description?: string;
      tags?: MapTagChains;
    }>;
    regions: Array<{
      id: string;
      name: string;
      parentId?: string;
      polygon: MapPoint[];
      extraPolygons?: MapPoint[][];
      level: number;
      levelRules?: MapLevelRule[];
      passable?: boolean;
      passableWhen?: string;
      requiredAbilities?: string[];
      speedFactor?: number;
      speedFactorRules?: MapSpeedFactorRule[];
      labelOffset?: MapLabelOffset;
      labelHidden?: boolean;
      description?: string;
      tags?: MapTagChains;
    }>;
    locations: Array<{
      id: string;
      name: string;
      x: number;
      y: number;
      regionId?: string;
      level?: number;
      levelRules?: MapLevelRule[];
      passable?: boolean;
      passableWhen?: string;
      requiredAbilities?: string[];
      speedFactor?: number;
      speedFactorRules?: MapSpeedFactorRule[];
      labelOffset?: MapLabelOffset;
      labelHidden?: boolean;
      description?: string;
      tags?: MapTagChains;
    }>;
  }>;
}

export interface SelectedEntity {
  kind: "region" | "location" | "road" | "barrier" | "junction";
  id: string;
}

export interface RegionLevelPreview {
  level: number | null;
  inherited: boolean;
  regionChain: MapRegionDraft[];
  chainText: string;
  source: "explicit" | "inherited" | "none";
}

export const DEFAULT_MAP_BINDINGS: Readonly<MapBindings>;
export const DEFAULT_TRAVEL_CONFIG: Readonly<MapTravelConfigDraft>;

export function isSafeMapAssetFilename(filename: string): boolean;
export function makeRectPolygon(x: number, y: number, w: number, h: number): MapPoint[];
export function polygonToSvgPoints(polygon: readonly MapPoint[]): string;
export function polylineToSvgPoints(points: readonly MapPoint[]): string;
export function polylineMidpoint(points: readonly MapPoint[]): MapPoint;
export function polygonArea(polygon: readonly MapPoint[]): number;
export function regionArea(
  region: Pick<MapRegionDraft, "polygon" | "extraPolygons"> | null | undefined,
): number;
export function regionPolygonsOf(
  region: Pick<MapRegionDraft, "polygon" | "extraPolygons"> | null | undefined,
): readonly (readonly MapPoint[])[];
export function isPointInRegion(
  point: MapPoint,
  region: Pick<MapRegionDraft, "polygon" | "extraPolygons"> | null | undefined,
): boolean;
export function findRegionOverlaps(
  map: { regions?: readonly MapRegionDraft[] } | null | undefined,
): import("./map-geometry.js").RegionOverlap[];
export function polygonCentroid(polygon: readonly MapPoint[]): MapPoint;
export function isPointInPolygon(point: MapPoint, polygon: readonly MapPoint[]): boolean;
export function regionChain(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): MapRegionDraft[];
export function regionDepth(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): number;
export function getDescendantRegionIds(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): Set<string>;
export function getDescendantMapIds(maps: readonly Pick<MapDefinitionDraft, "id" | "parentMapId">[] | null | undefined, mapId: string | null | undefined): Set<string>;
export function findContainingRegions(map: { regions: MapRegionDraft[] } | null | undefined, point: MapPoint): MapRegionDraft[];
export function computeClientRegionLevelPreview(map: { regions: MapRegionDraft[] } | null | undefined, loc: Partial<MapLocationDraft> | null | undefined): RegionLevelPreview;

export interface ScaleBarOptions {
  minPx?: number;
  maxPx?: number;
  viewZoom?: number;
}

export interface ScaleBarSpec {
  barPx: number;
  label: string;
  meters: number;
}

export function formatMapDistanceValue(distance: number, unit: MapDistanceUnit | null | undefined): string;
export function formatMapSpeedValue(speed: number, unit: MapDistanceUnit | MapSpeedUnit | null | undefined): string;
export const VALID_DISTANCE_UNITS: ReadonlySet<string>;
export const DISTANCE_UNIT_METERS: Readonly<Record<MapDistanceUnit, number>>;
export const VALID_SPEED_UNITS: ReadonlySet<string>;
export function computeScaleFromTotalSpan(
  spanPixels: number,
  realSpan: number,
  unit: MapDistanceUnit,
): MapScale | null;
export function calibrateScaleFromTwoPoints(
  p1: MapPoint,
  p2: MapPoint,
  realDistance: number,
  unit: MapDistanceUnit,
): MapScale | null;
export function computeScaleBarSpec(
  scale: Partial<MapScale> | null | undefined,
  options?: ScaleBarOptions,
): ScaleBarSpec | null;

export interface MapsModel {
  getBindings(): MapBindings;
  setBindings(patch: Partial<MapBindings>): void;
  getTravelConfig(): MapTravelConfigDraft;
  updateTravelConfig(patch: Partial<Omit<MapTravelConfigDraft, "peacefulWake">> & { peacefulWake?: Partial<MapPeacefulWakeConfig> }): void;
  getMaps(): MapDefinitionDraft[];
  getMap(mapId: string): MapDefinitionDraft | null;
  getSelectedMapId(): string | null;
  getSelectedMap(): MapDefinitionDraft | null;
  selectMap(mapId: string | null): void;
  getSelectedEntity(): SelectedEntity | null;
  selectEntity(entity: SelectedEntity | null): void;
  selectRoad(roadId: string | null): void;
  getSelectedRoad(): MapRoadDraft | null;
  selectBarrier(barrierId: string | null): void;
  getSelectedBarrier(): MapBarrierDraft | null;
  getSelectedJunction(): MapJunctionDraft | null;
  subscribe(listener: () => void): () => void;
  pushHistorySnapshot(label?: string): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  clearHistory(): void;
  isDirty(): boolean;
  markSaved(): void;
  load(registry: Partial<MapsRegistryPayload> | null | undefined): void;
  reset(): void;
  addMap(input?: Partial<{
    id: string;
    name: string;
    width: number;
    height: number;
    background: string | null;
    kind: "world" | "submap" | "scene";
    parentMapId: string | null;
    parentLocationId: string | null;
    routingMode: "straight" | "road";
    encounterDistance: number | null;
    scale: MapScale | null;
  }>): MapDefinitionDraft;
  updateMap(mapId: string, patch: Partial<{
    id: string;
    name: string;
    width: number;
    height: number;
    background: string | null;
    kind: "world" | "submap" | "scene" | "" | undefined;
    parentMapId: string | null;
    parentLocationId: string | null;
    routingMode: "straight" | "road";
    encounterDistance: number | null;
    scale: MapScale | null;
  }>): boolean;
  deleteMap(mapId: string): boolean;
  addRegion(mapId: string, input?: Partial<MapRegionDraft>): MapRegionDraft | null;
  updateRegion(mapId: string, regionId: string, patch: Partial<MapRegionDraft>): boolean;
  deleteRegion(mapId: string, regionId: string): boolean;
  moveRegionVertex(mapId: string, regionId: string, index: number, x: number, y: number, polygonIndex?: number): boolean;
  insertRegionVertex(mapId: string, regionId: string, index: number, x: number, y: number, polygonIndex?: number): number;
  deleteRegionVertex(mapId: string, regionId: string, index: number, polygonIndex?: number): boolean;
  translateRegionPolygon(mapId: string, regionId: string, dx: number, dy: number): boolean;
  mergeRegions(
    mapId: string,
    regionIds: readonly string[],
    primaryRegionId?: string,
  ):
    | { ok: true; primaryRegionId: string; mergedCount: number; polygonCount: number }
    | { ok: false; error: string };
  addRoad(init?: Partial<MapRoadDraft>): MapRoadDraft | null;
  addRoad(mapId: string, init?: Partial<MapRoadDraft>): MapRoadDraft | null;
  updateRoad(roadId: string, patch: Partial<MapRoadDraft>): boolean;
  updateRoad(mapId: string, roadId: string, patch: Partial<MapRoadDraft>): boolean;
  moveRoadVertex(mapId: string, roadId: string, index: number, x: number, y: number): boolean;
  insertRoadVertex(mapId: string, roadId: string, index: number, x: number, y: number): number;
  deleteRoadVertex(mapId: string, roadId: string, index: number): boolean;
  deleteRoad(roadId: string): boolean;
  deleteRoad(mapId: string, roadId: string): boolean;
  getBarrier(mapId: string, barrierId: string): MapBarrierDraft | null;
  getBarrier(barrierId: string): MapBarrierDraft | null;
  addBarrier(init?: Partial<MapBarrierDraft>): MapBarrierDraft | null;
  addBarrier(mapId: string, init?: Partial<MapBarrierDraft>): MapBarrierDraft | null;
  updateBarrier(barrierId: string, patch: Partial<MapBarrierDraft>): boolean;
  updateBarrier(mapId: string, barrierId: string, patch: Partial<MapBarrierDraft>): boolean;
  moveBarrierVertex(mapId: string, barrierId: string, index: number, x: number, y: number): boolean;
  insertBarrierVertex(mapId: string, barrierId: string, index: number, x: number, y: number): number;
  deleteBarrierVertex(mapId: string, barrierId: string, index: number): boolean;
  deleteBarrier(barrierId: string): boolean;
  deleteBarrier(mapId: string, barrierId: string): boolean;
  addLocation(mapId: string, input?: Partial<MapLocationDraft>): MapLocationDraft | null;
  updateLocation(mapId: string, locId: string, patch: Partial<MapLocationDraft>): boolean;
  moveLocation(mapId: string, locId: string, x: number, y: number): boolean;
  deleteLocation(mapId: string, locId: string): boolean;
  addJunction(mapId: string, spec?: Partial<MapJunctionDraft>): MapJunctionDraft | null;
  updateJunction(mapId: string, junctionId: string, patch: Partial<MapJunctionDraft>): boolean;
  moveJunction(mapId: string, junctionId: string, x: number, y: number): boolean;
  deleteJunction(mapId: string, junctionId: string): boolean;
  splitJunction(mapId: string, junctionId: string): boolean;
  bindRoadVertex(mapId: string, roadId: string, index: number, ref: MapRoadPointRef | null): boolean;
  unbindRoadVertex(mapId: string, roadId: string, index: number): boolean;
  splitRoadSegmentAndBindJunction(
    mapId: string,
    targetRoadId: string,
    edgeIndex: number,
    x: number,
    y: number,
    sourceRoadId?: string,
    sourceVertexIndex?: number,
  ): MapJunctionDraft | null;
  autoBindMapTopology(
    mapId: string,
    options?: { thresholdPx?: number },
  ): {
    boundToLocations: number;
    boundToJunctions: number;
    createdJunctions: number;
    tJunctions: number;
    totalBound: number;
  };
  validate(): { ok: boolean; errors: string[] };
  serialize(): MapsRegistryPayload;
  toPayload(): MapsRegistryPayload;
}

export function createMapsModel(initialRegistry?: Partial<MapsRegistryPayload> | null): MapsModel;
