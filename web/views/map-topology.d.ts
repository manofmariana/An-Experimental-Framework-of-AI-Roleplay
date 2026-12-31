export interface MapTopologyPoint {
  x: number;
  y: number;
}

export interface MapTopologyPointRef {
  kind: "location" | "junction";
  id: string;
}

export interface MapTopologyLocationLike extends MapTopologyPoint {
  id: string;
  name?: string;
}

export interface MapTopologyJunctionLike extends MapTopologyPoint {
  id: string;
  name?: string;
}

export interface MapTopologyRoadLike {
  id: string;
  name?: string;
  points: MapTopologyPoint[];
  pointRefs?: Array<MapTopologyPointRef | null>;
}

export interface MapTopologyMapLike {
  width?: number;
  height?: number;
  scale?: { unitsPerPixel: number; unit?: "m" | "km" } | null;
  locations?: MapTopologyLocationLike[];
  junctions?: MapTopologyJunctionLike[];
  roads?: MapTopologyRoadLike[];
}

export interface MapTopologyTravelConfigLike {
  distanceUnit?: "m" | "km" | null;
  roadSnapMaxDistance?: number | null;
}

export interface MapTopologyNode {
  id: string;
  x: number;
  y: number;
  degree: number;
  kind: "location" | "junction" | "intersection" | "endpoint" | "vertex";
  refId?: string;
  roadIds: string[];
}

export interface MapTopologyComponent {
  index: number;
  nodeCount: number;
  roadIds: string[];
}

export interface MapTopologyIsolatedLocation {
  locationId: string;
  name: string;
  x: number;
  y: number;
  nearestDistancePx: number | null;
  nearestDistanceScaled: number | null;
  distanceUnit: "m" | "km" | null;
  maxSnapDistance: number | null;
  bound: boolean;
}

export interface MapTopologyDanglingEndpoint {
  roadId: string;
  roadName: string;
  pointIndex: number;
  x: number;
  y: number;
  nearestKind: "location" | "junction" | "road-vertex" | "road-segment";
  nearestId: string;
  nearestLabel: string;
  distancePx: number;
}

export interface MapTopologyAnalysis {
  nodes: MapTopologyNode[];
  components: MapTopologyComponent[];
  componentCount: number;
  isolatedLocations: MapTopologyIsolatedLocation[];
  danglingEndpoints: MapTopologyDanglingEndpoint[];
}

export interface AnalyzeMapTopologyOptions {
  danglingThresholdPx?: number;
}

export interface AutoBindCandidate {
  roadId: string;
  roadName: string;
  pointIndex: number;
  x: number;
  y: number;
  kind: "location" | "junction" | "road-vertex" | "road-segment";
  targetKind: "location" | "junction" | "road-vertex" | "road-segment";
  targetId: string;
  targetLabel: string;
  distancePx: number;
  distance: number;
  snapX: number;
  snapY: number;
  ref: MapTopologyPointRef | null;
  targetRoadId?: string;
  targetPointIndex?: number;
  targetEdgeIndex?: number;
}

export interface ComputeAutoBindCandidatesOptions {
  thresholdPx?: number;
}

export function resolveRoadPoints(map: MapTopologyMapLike, road: MapTopologyRoadLike): MapTopologyPoint[];
export function analyzeMapTopology(
  map: MapTopologyMapLike,
  travelConfig?: MapTopologyTravelConfigLike | null,
  options?: AnalyzeMapTopologyOptions,
): MapTopologyAnalysis;
export function computeAutoBindCandidates(
  map: MapTopologyMapLike,
  options?: ComputeAutoBindCandidatesOptions,
): AutoBindCandidate[];
