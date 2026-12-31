export interface MapLayerVisibility {
  regionBounds: boolean;
  regionLabels: boolean;
  parentRegionLabels: boolean;
  roads: boolean;
  roadLabels: boolean;
  barriers: boolean;
  barrierLabels: boolean;
  locationLabels: boolean;
  levelBadges: boolean;
}

export const DEFAULT_MAP_LAYER_VISIBILITY: Readonly<MapLayerVisibility>;

export function normalizeMapLayerVisibility(partial?: Partial<MapLayerVisibility> | null): MapLayerVisibility;

export interface MapViewport {
  width: number;
  height: number;
  zoom: number;
  panX: number;
  panY: number;
}

export interface SvgRectLike {
  left?: number;
  top?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export function createMapViewport(
  width: number,
  height: number,
  initial?: Partial<Pick<MapViewport, "zoom" | "panX" | "panY">> | null,
): MapViewport;
export function clampMapViewport(vp: Partial<MapViewport>): MapViewport;
export function zoomMapViewportAt(
  vp: Partial<MapViewport>,
  nextZoom: number,
  anchorMapX: number,
  anchorMapY: number,
): MapViewport;
export function panMapViewportBy(vp: Partial<MapViewport>, deltaMapX: number, deltaMapY: number): MapViewport;
export function viewportToViewBox(vp: Partial<MapViewport>): {
  x: number;
  y: number;
  width: number;
  height: number;
  attr: string;
};
export function clientPointToMapPoint(
  svgRect: SvgRectLike | null | undefined,
  vp: Partial<MapViewport>,
  clientX: number,
  clientY: number,
): { x: number; y: number };
export function viewportDisplayScale(svgRect: SvgRectLike | null | undefined, vp: Partial<MapViewport>): number;

export function estimateLabelMetrics(text: string, fontSize: number): { width: number; height: number };
export function truncateMapLabel(text: string, maxUnits: number): { text: string; truncated: boolean };

export interface LabelBoxInput {
  x?: number;
  y?: number;
  left?: number;
  top?: number;
  width: number;
  height: number;
  textAnchor?: "start" | "middle" | "end";
}

export interface LabelBoxResult {
  x: number;
  y: number;
  width: number;
  height: number;
  textAnchor: "start" | "middle" | "end";
}

export function clampLabelBoxToBounds(
  box: LabelBoxInput,
  mapWidth: number,
  mapHeight: number,
  margin?: number,
): LabelBoxResult;

export type MapLabelKind = "location" | "region" | "road" | "barrier" | "character";
export type MapLabelTier = "parent-region" | "leaf-region" | "location" | "road" | "barrier" | "character";
export type MapLabelTextAnchor = "start" | "middle" | "end";

export interface MapLabelSelection {
  kind: MapLabelKind;
  id: string;
}

export interface MapLabelReservedBox {
  x?: number;
  y?: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  w?: number;
  h?: number;
}

export interface MapLabelEntity {
  id?: string;
  cid?: string;
  name?: string;
  x?: number;
  y?: number;
  points?: Array<{ x: number; y: number }>;
  polygon?: Array<{ x: number; y: number }>;
  parentId?: string | null;
  level?: number;
  effectiveLevel?: number | null;
  labelOffset?: { x: number; y: number } | null;
  labelHidden?: boolean;
  badge?: string;
  [key: string]: unknown;
}

export interface MapLabelLayoutInput {
  mapWidth: number;
  mapHeight: number;
  viewZoom?: number;
  layers?: Partial<MapLayerVisibility> | null;
  selected?: MapLabelSelection | null;
  hovered?: MapLabelSelection | null;
  reservedBoxes?: MapLabelReservedBox[] | null;
  characters?: MapLabelEntity[] | null;
  locations?: MapLabelEntity[] | null;
  regions?: MapLabelEntity[] | null;
  roads?: MapLabelEntity[] | null;
  barriers?: MapLabelEntity[] | null;
}

export interface MapLabelLayoutItem {
  key: string;
  kind: MapLabelKind;
  id: string;
  x: number;
  y: number;
  textAnchor: MapLabelTextAnchor;
  text: string;
  fullText: string;
  fontSize: number;
  tier: MapLabelTier;
  opacity: number;
  angleDeg: number;
  isWatermark: boolean;
  highlighted: boolean;
  muted: boolean;
  hasPill: boolean;
  hidden: boolean;
  bbox: { x: number; y: number; width: number; height: number };
}

export interface MapLabelLayoutCounts {
  total: number;
  visible: number;
  hidden: number;
  highlighted: number;
  parentRegion: number;
  leafRegion: number;
  location: number;
  road: number;
  barrier: number;
  character: number;
}

export type MapLabelLayoutByKey = Record<string, MapLabelLayoutItem> & {
  get(key: string): MapLabelLayoutItem | undefined;
  has(key: string): boolean;
};

export interface MapLabelLayoutResult {
  items: MapLabelLayoutItem[];
  byKey: MapLabelLayoutByKey;
  counts: MapLabelLayoutCounts;
}

export function computeMapLabelLayout(input?: MapLabelLayoutInput): MapLabelLayoutResult;
