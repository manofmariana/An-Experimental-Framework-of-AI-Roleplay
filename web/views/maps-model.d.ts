export interface MapPoint {
  x: number;
  y: number;
}

export interface MapTagMount {
  name: string;
  level: number;
}

export interface MapBindings {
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
  level: number;
  description: string;
  tags: MapTagMount[];
}

export interface MapLocationDraft {
  id: string;
  name: string;
  x: number;
  y: number;
  regionId: string | null;
  level?: number | undefined;
  description: string;
  tags: MapTagMount[];
}

export interface MapDefinitionDraft {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string | null;
  regions: MapRegionDraft[];
  locations: MapLocationDraft[];
}

export interface MapsRegistryPayload {
  bindings: MapBindings;
  maps: Array<{
    id: string;
    name: string;
    width: number;
    height: number;
    background?: string;
    regions: Array<{
      id: string;
      name: string;
      parentId?: string;
      polygon: MapPoint[];
      level: number;
      description?: string;
      tags?: MapTagMount[];
    }>;
    locations: Array<{
      id: string;
      name: string;
      x: number;
      y: number;
      regionId?: string;
      level?: number;
      description?: string;
      tags?: MapTagMount[];
    }>;
  }>;
}

export interface SelectedEntity {
  kind: "region" | "location";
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

export function isSafeMapAssetFilename(filename: string): boolean;
export function makeRectPolygon(x: number, y: number, w: number, h: number): MapPoint[];
export function polygonToSvgPoints(polygon: readonly MapPoint[]): string;
export function polygonArea(polygon: readonly MapPoint[]): number;
export function polygonCentroid(polygon: readonly MapPoint[]): MapPoint;
export function isPointInPolygon(point: MapPoint, polygon: readonly MapPoint[]): boolean;
export function regionChain(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): MapRegionDraft[];
export function regionDepth(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): number;
export function getDescendantRegionIds(map: { regions: MapRegionDraft[] } | null | undefined, regionId: string | null | undefined): Set<string>;
export function findContainingRegions(map: { regions: MapRegionDraft[] } | null | undefined, point: MapPoint): MapRegionDraft[];
export function computeClientRegionLevelPreview(map: { regions: MapRegionDraft[] } | null | undefined, loc: Partial<MapLocationDraft> | null | undefined): RegionLevelPreview;

export interface MapsModel {
  getBindings(): MapBindings;
  setBindings(patch: Partial<MapBindings>): void;
  getMaps(): MapDefinitionDraft[];
  getMap(mapId: string): MapDefinitionDraft | null;
  getSelectedMapId(): string | null;
  getSelectedMap(): MapDefinitionDraft | null;
  selectMap(mapId: string | null): void;
  getSelectedEntity(): SelectedEntity | null;
  selectEntity(entity: SelectedEntity | null): void;
  isDirty(): boolean;
  markSaved(): void;
  load(registry: Partial<MapsRegistryPayload> | null | undefined): void;
  reset(): void;
  addMap(input?: { id?: string; name?: string; width?: number; height?: number; background?: string | null }): MapDefinitionDraft;
  updateMap(mapId: string, patch: Partial<{ id: string; name: string; width: number; height: number; background: string | null }>): boolean;
  deleteMap(mapId: string): boolean;
  addRegion(mapId: string, input?: Partial<MapRegionDraft>): MapRegionDraft | null;
  updateRegion(mapId: string, regionId: string, patch: Partial<MapRegionDraft>): boolean;
  deleteRegion(mapId: string, regionId: string): boolean;
  addLocation(mapId: string, input?: Partial<MapLocationDraft>): MapLocationDraft | null;
  updateLocation(mapId: string, locId: string, patch: Partial<MapLocationDraft>): boolean;
  moveLocation(mapId: string, locId: string, x: number, y: number): boolean;
  deleteLocation(mapId: string, locId: string): boolean;
  validate(): { ok: boolean; errors: string[] };
  toPayload(): MapsRegistryPayload;
}

export function createMapsModel(initialRegistry?: Partial<MapsRegistryPayload> | null): MapsModel;
