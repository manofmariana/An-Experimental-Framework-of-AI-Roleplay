/**
 * 前端地图拓扑纯逻辑单元测试（unit 层，严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeMapTopology,
  computeAutoBindCandidates,
  resolveRoadPoints,
  type MapTopologyMapLike,
  type MapTopologyRoadLike,
} from "../web/views/map-topology.js";

function makeMap(overrides: Partial<MapTopologyMapLike> = {}): MapTopologyMapLike {
  return {
    width: 600,
    height: 400,
    locations: [],
    junctions: [],
    roads: [],
    ...overrides,
  } as MapTopologyMapLike;
}

function road(id: string, name: string, points: { x: number; y: number }[], pointRefs?: MapTopologyRoadLike["pointRefs"]): MapTopologyRoadLike {
  return {
    id,
    name,
    points,
    ...(pointRefs !== undefined ? { pointRefs } : {}),
  };
}

describe("resolveRoadPoints", () => {
  it("绑定到地点/连接点时取实时坐标，null 与失效引用回退裸坐标", () => {
    const map = makeMap({
      locations: [{ id: "loc", name: "学府南桥", x: 100, y: 20 }],
      junctions: [{ id: "j1", name: "冷山北口", x: 220, y: 30 }],
    });
    const target = road(
      "r1",
      "主路",
      [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
        { x: 5, y: 6 },
        { x: 7, y: 8 },
      ],
      [
        { kind: "location", id: "loc" },
        { kind: "junction", id: "j1" },
        null,
        { kind: "location", id: "ghost" },
      ],
    );
    assert.deepEqual(resolveRoadPoints(map, target), [
      { x: 100, y: 20 },
      { x: 220, y: 30 },
      { x: 5, y: 6 },
      { x: 7, y: 8 },
    ]);
    const plain = road("r2", "旧路", [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
    assert.deepEqual(resolveRoadPoints(map, plain), [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
  });
});

describe("analyzeMapTopology", () => {
  it("识别 1.68px 脱节悬空端点并标注最近道路顶点/线段", () => {
    const vertexMap = makeMap({
      roads: [
        road("main", "主路", [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 200, y: 0 },
        ]),
        road("spur", "支路", [
          { x: 100, y: 1.68 },
          { x: 100, y: 25 },
        ]),
      ],
    });
    const vertexAnalysis = analyzeMapTopology(vertexMap);
    assert.equal(vertexAnalysis.componentCount, 2);
    assert.equal(vertexAnalysis.danglingEndpoints.length, 1);
    const dangling = vertexAnalysis.danglingEndpoints[0]!;
    assert.equal(dangling.roadId, "spur");
    assert.equal(dangling.pointIndex, 0);
    assert.equal(dangling.nearestKind, "road-vertex");
    assert.equal(dangling.nearestId, "main#1");
    assert.ok(Math.abs(dangling.distancePx - 1.68) < 1e-6);
    assert.match(dangling.nearestLabel, /主路/);

    const segmentMap = makeMap({
      roads: [
        road("main", "主路", [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ]),
        road("spur", "支路", [
          { x: 100, y: 1.68 },
          { x: 100, y: 25 },
        ]),
      ],
    });
    const segmentAnalysis = analyzeMapTopology(segmentMap);
    assert.equal(segmentAnalysis.danglingEndpoints.length, 1);
    assert.equal(segmentAnalysis.danglingEndpoints[0]!.nearestKind, "road-segment");
    assert.equal(segmentAnalysis.danglingEndpoints[0]!.nearestId, "main@0");
    assert.ok(Math.abs(segmentAnalysis.danglingEndpoints[0]!.distancePx - 1.68) < 1e-6);

    // 阈值可配置，默认 20px
    assert.equal(
      analyzeMapTopology(vertexMap, undefined, { danglingThresholdPx: 1 }).danglingEndpoints.length,
      0,
    );
    assert.equal(
      analyzeMapTopology(vertexMap, undefined, { danglingThresholdPx: 2 }).danglingEndpoints.length,
      1,
    );
  });

  it("检测 130px 超阈值孤立地点并考虑比例尺与 roadSnapMaxDistance", () => {
    const map = makeMap({
      width: 700,
      height: 500,
      scale: { unitsPerPixel: 2, unit: "m" },
      locations: [
        { id: "bound", name: "桥头", x: 0, y: 0 },
        { id: "far", name: "远村", x: 100, y: 130 },
        { id: "near", name: "近村", x: 100, y: 30 },
      ],
      roads: [
        road(
          "a",
          "A",
          [
            { x: 0, y: 0 },
            { x: 300, y: 0 },
          ],
          [{ kind: "location", id: "bound" }, null],
        ),
        road("b", "B", [
          { x: 500, y: 100 },
          { x: 600, y: 100 },
        ]),
      ],
    });
    const analysis = analyzeMapTopology(map, { distanceUnit: "m", roadSnapMaxDistance: 100 });
    assert.deepEqual(analysis.isolatedLocations.map((item) => item.locationId), ["far"]);
    const far = analysis.isolatedLocations[0]!;
    assert.equal(far.name, "远村");
    assert.equal(far.bound, false);
    assert.ok(Math.abs(far.nearestDistancePx! - 130) < 1e-6);
    assert.ok(Math.abs(far.nearestDistanceScaled! - 260) < 1e-6);
    assert.equal(far.distanceUnit, "m");
    assert.equal(far.maxSnapDistance, 100);

    // 未配置阈值时有路且距离有限的地点不标孤立
    assert.equal(analyzeMapTopology(map, {}).isolatedLocations.length, 0);

    // 无道路时全部未绑定地点孤立
    const noRoads = makeMap({
      locations: [{ id: "lonely", name: "孤点", x: 10, y: 20 }],
    });
    const noRoadsAnalysis = analyzeMapTopology(noRoads);
    assert.equal(noRoadsAnalysis.componentCount, 0);
    assert.equal(noRoadsAnalysis.isolatedLocations.length, 1);
    assert.equal(noRoadsAnalysis.isolatedLocations[0]!.nearestDistancePx, null);
    assert.equal(noRoadsAnalysis.isolatedLocations[0]!.nearestDistanceScaled, null);
  });

  it("识别 T 路口、显式地点/连接点节点、多连通分量与共享端点", () => {
    const tMap = makeMap({
      roads: [
        road("r1", "横路", [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ]),
        road("r2", "竖路", [
          { x: 100, y: 100 },
          { x: 100, y: 0 },
        ]),
      ],
    });
    const t = analyzeMapTopology(tMap);
    assert.equal(t.componentCount, 1);
    const tNode = t.nodes.find((node) => node.kind === "intersection");
    assert.ok(tNode);
    assert.equal(tNode!.degree, 3);
    assert.deepEqual(tNode!.roadIds, ["r1", "r2"]);
    assert.ok(Math.abs(tNode!.x - 100) < 1e-6 && Math.abs(tNode!.y) < 1e-6);
    assert.equal(t.danglingEndpoints.length, 0);

    const boundMap = makeMap({
      locations: [{ id: "hub", name: "学府南桥", x: 100, y: 100 }],
      junctions: [{ id: "j1", name: "冷山北口", x: 250, y: 100 }],
      roads: [
        road(
          "r1",
          "西段",
          [
            { x: 0, y: 100 },
            { x: 100.5, y: 100.4 },
          ],
          [null, { kind: "location", id: "hub" }],
        ),
        road(
          "r2",
          "东段",
          [
            { x: 99.5, y: 99.6 },
            { x: 200, y: 100 },
          ],
          [{ kind: "location", id: "hub" }, null],
        ),
        road(
          "r3",
          "支路",
          [
            { x: 200, y: 100 },
            { x: 250.4, y: 100.3 },
          ],
          [null, { kind: "junction", id: "j1" }],
        ),
        road(
          "r4",
          "北支",
          [
            { x: 249.5, y: 99.6 },
            { x: 300, y: 100 },
          ],
          [{ kind: "junction", id: "j1" }, null],
        ),
        road("solo", "孤路", [
          { x: 400, y: 300 },
          { x: 450, y: 320 },
        ]),
      ],
    });
    const analysis = analyzeMapTopology(boundMap);
    const locationNode = analysis.nodes.find((node) => node.id === "location:hub");
    assert.ok(locationNode);
    assert.equal(locationNode!.kind, "location");
    assert.equal(locationNode!.refId, "hub");
    assert.equal(locationNode!.degree, 2);
    assert.deepEqual(locationNode!.roadIds, ["r1", "r2"]);
    const junctionNode = analysis.nodes.find((node) => node.id === "junction:j1");
    assert.ok(junctionNode);
    assert.equal(junctionNode!.kind, "junction");
    assert.equal(junctionNode!.degree, 2);
    assert.deepEqual(junctionNode!.roadIds, ["r3", "r4"]);
    assert.equal(analysis.componentCount, 2);
    assert.deepEqual(
      analysis.components.map((component) => component.roadIds),
      [["r1", "r2", "r3", "r4"], ["solo"]],
    );
  });
});

describe("computeAutoBindCandidates", () => {
  it("按地点 > 已有连接点 > 其他道路顶点 > 道路线段优先级挑选最近候选", () => {
    const map = makeMap({
      locations: [{ id: "loc", name: "地点", x: 52, y: 0 }],
      junctions: [{ id: "j1", name: "已有路口", x: 50.5, y: 0 }],
      roads: [
        road("r1", "主路", [
          { x: 50, y: 0 },
          { x: 150, y: 0 },
        ]),
        road("r2", "旁路", [
          { x: 50.2, y: 0.2 },
          { x: 20, y: 100 },
        ]),
      ],
    });
    const candidates = computeAutoBindCandidates(map);
    const r1Start = candidates.find((item) => item.roadId === "r1" && item.pointIndex === 0);
    assert.ok(r1Start);
    // 地点距离 2px，虽比连接点/其他顶点更远，但优先级最高
    assert.equal(r1Start!.kind, "location");
    assert.equal(r1Start!.targetId, "loc");
    assert.equal(r1Start!.distancePx, 2);
    assert.deepEqual(r1Start!.ref, { kind: "location", id: "loc" });
  });

  it("分别命中已有连接点、其他道路顶点与道路线段；已绑定端点不生成候选", () => {
    const junctionOnly = makeMap({
      junctions: [{ id: "j1", name: "北口", x: 102, y: 0 }],
      roads: [
        road("r1", "路", [
          { x: 100, y: 0 },
          { x: 200, y: 0 },
        ]),
      ],
    });
    const jCandidates = computeAutoBindCandidates(junctionOnly);
    assert.equal(jCandidates.length, 1);
    assert.equal(jCandidates[0]!.kind, "junction");
    assert.equal(jCandidates[0]!.targetId, "j1");
    assert.equal(jCandidates[0]!.distancePx, 2);

    const vertexMap = makeMap({
      roads: [
        road("r1", "主路", [
          { x: 100, y: 0 },
          { x: 200, y: 0 },
        ]),
        road("r2", "支路", [
          { x: 101, y: 0.5 },
          { x: 20, y: 100 },
        ]),
      ],
    });
    const vCandidates = computeAutoBindCandidates(vertexMap);
    const vertexStart = vCandidates.find((item) => item.roadId === "r1" && item.pointIndex === 0);
    assert.ok(vertexStart);
    assert.equal(vertexStart!.kind, "road-vertex");
    assert.equal(vertexStart!.targetRoadId, "r2");
    assert.equal(vertexStart!.targetPointIndex, 0);
    assert.equal(vertexStart!.ref, null);

    const segmentMap = makeMap({
      roads: [
        road("r1", "主路", [
          { x: 100, y: 2 },
          { x: 300, y: 2 },
        ]),
        road("r2", "横路", [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ]),
      ],
    });
    const sCandidates = computeAutoBindCandidates(segmentMap);
    const segStart = sCandidates.find((item) => item.roadId === "r1" && item.pointIndex === 0);
    assert.ok(segStart);
    assert.equal(segStart!.kind, "road-segment");
    assert.equal(segStart!.targetRoadId, "r2");
    assert.equal(segStart!.targetEdgeIndex, 0);
    assert.ok(Math.abs(segStart!.snapX - 100) < 1e-6);
    assert.ok(Math.abs(segStart!.snapY) < 1e-6);
    assert.ok(Math.abs(segStart!.distancePx - 2) < 1e-6);

    const boundMap = makeMap({
      locations: [{ id: "loc", name: "地点", x: 50, y: 0 }],
      roads: [
        road(
          "r1",
          "主路",
          [
            { x: 50, y: 0 },
            { x: 150, y: 0 },
          ],
          [{ kind: "location", id: "loc" }, null],
        ),
      ],
    });
    assert.deepEqual(
      computeAutoBindCandidates(boundMap).filter((item) => item.roadId === "r1" && item.pointIndex === 0),
      [],
    );
  });

  it("阈值默认 20px、可自定义，候选列表顺序确定且不吸附同道路自身顶点/线段", () => {
    const map = makeMap({
      roads: [
        road("r1", "主路", [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 20, y: 0 },
        ]),
        road("r2", "远路", [
          { x: 30, y: 20 },
          { x: 100, y: 20 },
        ]),
      ],
    });
    const candidates = computeAutoBindCandidates(map);
    // r1 的两个端点与自身内部顶点/线段距离均为 20/10，但自身不算目标；
    // r2 端点距 r1 端点 20px 恰好命中阈值（0,0 与 30,20 距离约 36，不命中）。
    for (const candidate of candidates) {
      assert.notEqual(candidate.targetRoadId, candidate.roadId);
      assert.ok(candidate.distancePx <= 20 + 1e-9);
    }
    const limited = computeAutoBindCandidates(map, { thresholdPx: 1 });
    assert.equal(limited.length, 0);

    const ordered = computeAutoBindCandidates(
      makeMap({
        locations: [{ id: "loc", name: "地点", x: 0, y: 0 }],
        roads: [
          road("rB", "B", [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
          ]),
          road("rA", "A", [
            { x: 0, y: 0 },
            { x: -100, y: 0 },
          ]),
        ],
      }),
    );
    assert.deepEqual(
      ordered.map((candidate) => `${candidate.roadId}:${candidate.pointIndex}`),
      ["rA:0", "rB:0"],
    );
  });
});
