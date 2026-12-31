import type { MapPoint } from "./maps-model.js";

export interface PolygonGeometryValidation {
  ok: boolean;
  selfIntersecting: boolean;
  degenerateArea: boolean;
  area: number;
  warnings: string[];
}

export interface PolygonGeometryValidationOptions {
  minArea?: number;
}

export interface SegmentProjection {
  x: number;
  y: number;
  t: number;
  distance: number;
}

export interface SnapPointTarget {
  x: number;
  y: number;
  kind: string;
  entityId: string;
  index?: number;
  label?: string;
}

export interface SnapSegmentTarget {
  a: MapPoint;
  b: MapPoint;
  kind: string;
  entityId: string;
  edgeIndex?: number;
  label?: string;
}

export interface SnapTargets {
  points?: SnapPointTarget[];
  segments?: SnapSegmentTarget[];
}

export interface SnapOptions {
  threshold?: number;
  vertexBias?: number;
}

export interface SnapTargetInfo {
  kind: string;
  entityId: string;
  index?: number;
  edgeIndex?: number;
  label?: string;
  onSegment?: boolean;
  t?: number;
}

export interface SnapResult {
  snapped: boolean;
  x: number;
  y: number;
  target: SnapTargetInfo | null;
  distance: number;
}

export function polygonSignedArea(polygon: readonly MapPoint[]): number;
export function polygonArea(polygon: readonly MapPoint[]): number;
export function segmentsProperlyIntersect(
  a1: MapPoint,
  a2: MapPoint,
  b1: MapPoint,
  b2: MapPoint,
  eps?: number,
): boolean;
export function isPolygonSelfIntersecting(polygon: readonly MapPoint[]): boolean;
export function validateRegionPolygonGeometry(
  polygon: readonly MapPoint[],
  options?: PolygonGeometryValidationOptions,
): PolygonGeometryValidation;
export function projectPointOntoSegment(pt: MapPoint, a: MapPoint, b: MapPoint): SegmentProjection;
export function snapPointToMapTargets(
  pt: MapPoint,
  targets: SnapTargets | null | undefined,
  options?: SnapOptions,
): SnapResult;
