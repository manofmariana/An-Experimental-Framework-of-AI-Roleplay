import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isPolygonSelfIntersecting,
  polygonArea,
  polygonSignedArea,
  projectPointOntoSegment,
  segmentsProperlyIntersect,
  snapPointToMapTargets,
  validateRegionPolygonGeometry,
} from "../web/views/map-geometry.js";

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

describe("map-geometry 面积计算", () => {
  it("polygonSignedArea 按顶点绕向返回正负面积", () => {
    assert.equal(polygonSignedArea(square), 100);
    assert.equal(polygonSignedArea([...square].reverse()), -100);
  });

  it("polygonSignedArea 计算凹多边形面积", () => {
    const concave = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 50, y: 50 },
      { x: 50, y: 100 },
      { x: 0, y: 100 },
    ];
    assert.equal(polygonSignedArea(concave), 7500);
    assert.equal(polygonArea(concave), 7500);
    assert.equal(polygonSignedArea([...concave].reverse()), -7500);
  });

  it("polygonSignedArea 与 polygonArea 对退化点列返回 0", () => {
    assert.equal(polygonSignedArea([]), 0);
    assert.equal(polygonSignedArea([{ x: 0, y: 0 }, { x: 10, y: 10 }]), 0);
    assert.equal(polygonArea([{ x: 0, y: 0 }]), 0);
    assert.equal(
      polygonSignedArea([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
      ]),
      0,
    );
    assert.equal(polygonArea(square), 100);
  });
});

describe("map-geometry 线段交叉与多边形自交", () => {
  it("segmentsProperlyIntersect 识别真正交叉与共线重叠", () => {
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 }),
      true,
    );
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 }),
      true,
    );
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }),
      false,
    );
  });

  it("segmentsProperlyIntersect 对分离、共享端点与纯端点接触返回 false", () => {
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 }),
      false,
    );
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }),
      false,
    );
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }),
      false,
    );
    assert.equal(
      segmentsProperlyIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }),
      false,
    );
  });

  it("isPolygonSelfIntersecting 对凸/凹多边形返回 false", () => {
    assert.equal(isPolygonSelfIntersecting(square), false);
    assert.equal(
      isPolygonSelfIntersecting([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
        { x: 50, y: 50 },
        { x: 50, y: 100 },
        { x: 0, y: 100 },
      ]),
      false,
    );
    assert.equal(
      isPolygonSelfIntersecting([
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ]),
      false,
    );
  });

  it("isPolygonSelfIntersecting 识别蝴蝶结自交", () => {
    assert.equal(
      isPolygonSelfIntersecting([
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 },
      ]),
      true,
    );
  });

  it("isPolygonSelfIntersecting 识别相邻边折返折叠与非相邻边接触", () => {
    assert.equal(
      isPolygonSelfIntersecting([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 40, y: 0 },
        { x: 0, y: 60 },
      ]),
      true,
    );
    assert.equal(
      isPolygonSelfIntersecting([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 50, y: 0 },
        { x: 0, y: 100 },
      ]),
      true,
    );
  });
});

describe("map-geometry 区域多边形校验", () => {
  it("正常凸/凹多边形通过校验", () => {
    const convex = validateRegionPolygonGeometry(square);
    assert.equal(convex.ok, true);
    assert.equal(convex.selfIntersecting, false);
    assert.equal(convex.degenerateArea, false);
    assert.equal(convex.area, 100);
    assert.deepEqual(convex.warnings, []);

    const concave = validateRegionPolygonGeometry([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 50, y: 50 },
      { x: 50, y: 100 },
      { x: 0, y: 100 },
    ]);
    assert.equal(concave.ok, true);
    assert.equal(concave.area, 7500);
    assert.deepEqual(concave.warnings, []);
  });

  it("蝴蝶结自交报错并给出中文告警", () => {
    const bowtie = validateRegionPolygonGeometry([
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 60 },
    ]);
    assert.equal(bowtie.ok, false);
    assert.equal(bowtie.selfIntersecting, true);
    assert.equal(bowtie.degenerateArea, false);
    assert.ok(bowtie.area > 0);
    assert.ok(bowtie.warnings.some((w) => w.includes("自交")), `缺少自交提示：${bowtie.warnings}`);
  });

  it("零面积或面积过小告警，且尊重 minArea 选项", () => {
    const collinear = validateRegionPolygonGeometry([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ]);
    assert.equal(collinear.ok, false);
    assert.equal(collinear.degenerateArea, true);
    assert.equal(collinear.area, 0);
    assert.ok(collinear.warnings.some((w) => w.includes("面积过小")), `缺少面积提示：${collinear.warnings}`);

    const tiny = validateRegionPolygonGeometry(
      [
        { x: 0, y: 0 },
        { x: 0.5, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 0, y: 0.5 },
      ],
      { minArea: 1 },
    );
    assert.equal(tiny.ok, false);
    assert.equal(tiny.degenerateArea, true);
    assert.equal(tiny.area, 0.25);

    const relaxed = validateRegionPolygonGeometry(
      [
        { x: 0, y: 0 },
        { x: 0.5, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 0, y: 0.5 },
      ],
      { minArea: 0.1 },
    );
    assert.equal(relaxed.ok, true);
    assert.equal(relaxed.degenerateArea, false);
  });

  it("顶点数不足 3 个时给出顶点数告警", () => {
    const result = validateRegionPolygonGeometry([{ x: 0, y: 0 }, { x: 10, y: 10 }]);
    assert.equal(result.ok, false);
    assert.equal(result.degenerateArea, true);
    assert.equal(result.selfIntersecting, false);
    assert.ok(result.warnings.some((w) => w.includes("至少")), `缺少顶点数提示：${result.warnings}`);
    assert.equal(validateRegionPolygonGeometry([]).ok, false);
  });
});

describe("map-geometry 点到线段投影", () => {
  it("垂足落在线段内部时返回投影点与参数 t", () => {
    const proj = projectPointOntoSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 });
    assert.equal(proj.x, 5);
    assert.equal(proj.y, 0);
    assert.equal(proj.t, 0.5);
    assert.equal(proj.distance, 5);
  });

  it("投影超出端点时钳制到端点", () => {
    const before = projectPointOntoSegment({ x: -5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 });
    assert.deepEqual(before, { x: 0, y: 0, t: 0, distance: 5 });
    const after = projectPointOntoSegment({ x: 15, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 });
    assert.equal(after.x, 10);
    assert.equal(after.y, 0);
    assert.equal(after.t, 1);
    assert.ok(Math.abs(after.distance - Math.hypot(5, 3)) < 1e-9);
  });

  it("斜线与退化线段投影正确", () => {
    const diagonal = projectPointOntoSegment({ x: 0, y: 10 }, { x: 0, y: 0 }, { x: 10, y: 10 });
    assert.ok(Math.abs(diagonal.x - 5) < 1e-9);
    assert.ok(Math.abs(diagonal.y - 5) < 1e-9);
    assert.ok(Math.abs(diagonal.t - 0.5) < 1e-9);
    assert.ok(Math.abs(diagonal.distance - Math.hypot(5, 5)) < 1e-9);

    const degenerate = projectPointOntoSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 });
    assert.deepEqual(degenerate, { x: 0, y: 0, t: 0, distance: 5 });
  });
});

describe("map-geometry 通用吸附", () => {
  const targets = {
    points: [{ x: 100, y: 100, kind: "region-vertex", entityId: "r1", index: 2, label: "甲区" }],
    segments: [
      {
        a: { x: 0, y: 200 },
        b: { x: 200, y: 200 },
        kind: "region-edge",
        entityId: "r2",
        edgeIndex: 1,
        label: "乙区",
      },
    ],
  };

  it("阈值内吸附最近顶点并返回目标信息", () => {
    const result = snapPointToMapTargets({ x: 103, y: 102 }, targets);
    assert.equal(result.snapped, true);
    assert.equal(result.x, 100);
    assert.equal(result.y, 100);
    assert.equal(result.target?.kind, "region-vertex");
    assert.equal(result.target?.entityId, "r1");
    assert.equal(result.target?.index, 2);
    assert.equal(result.target?.label, "甲区");
    assert.ok(Math.abs(result.distance - Math.hypot(3, 2)) < 1e-9);
  });

  it("无候选顶点时吸附到最近边线投影点", () => {
    const result = snapPointToMapTargets({ x: 50, y: 205 }, targets);
    assert.equal(result.snapped, true);
    assert.equal(result.x, 50);
    assert.equal(result.y, 200);
    assert.equal(result.target?.kind, "region-edge");
    assert.equal(result.target?.entityId, "r2");
    assert.equal(result.target?.edgeIndex, 1);
    assert.equal(result.target?.onSegment, true);
    assert.equal(result.target?.t, 0.25);
    assert.equal(result.distance, 5);
  });

  it("顶点优先于边线：边线更近仍吸附顶点", () => {
    const mixed = {
      points: [{ x: 100, y: 100, kind: "region-vertex", entityId: "r1", index: 0 }],
      segments: [
        {
          a: { x: 90, y: 110 },
          b: { x: 110, y: 110 },
          kind: "region-edge",
          entityId: "r2",
          edgeIndex: 0,
        },
      ],
    };
    const result = snapPointToMapTargets({ x: 100, y: 105 }, mixed);
    assert.equal(result.snapped, true);
    assert.equal(result.x, 100);
    assert.equal(result.y, 100);
    assert.equal(result.target?.kind, "region-vertex");
    assert.equal(result.target?.entityId, "r1");
    assert.equal(result.distance, 5);
  });

  it("超出阈值不吸附，返回原点与空目标", () => {
    const result = snapPointToMapTargets({ x: 500, y: 500 }, targets);
    assert.deepEqual(result, { snapped: false, x: 500, y: 500, target: null, distance: Infinity });
  });

  it("支持自定义阈值、空目标与仅顶点/仅边线目标", () => {
    const near = snapPointToMapTargets({ x: 110, y: 100 }, targets, { threshold: 8 });
    assert.equal(near.snapped, false);
    const wide = snapPointToMapTargets({ x: 110, y: 100 }, targets, { threshold: 12 });
    assert.equal(wide.snapped, true);
    assert.equal(wide.x, 100);

    const edgeOnly = snapPointToMapTargets({ x: 100, y: 203 }, { segments: targets.segments });
    assert.equal(edgeOnly.snapped, true);
    assert.equal(edgeOnly.y, 200);

    const vertexOnly = snapPointToMapTargets({ x: 100, y: 203 }, { points: targets.points }, { threshold: 12 });
    assert.equal(vertexOnly.snapped, false);

    const empty = snapPointToMapTargets({ x: 1, y: 2 }, null);
    assert.deepEqual(empty, { snapped: false, x: 1, y: 2, target: null, distance: Infinity });
  });
});
