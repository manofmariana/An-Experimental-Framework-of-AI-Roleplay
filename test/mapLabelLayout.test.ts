/**
 * 地图标签防重叠、图层显隐与画布视口纯逻辑单元测试（unit 层，零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_MAP_LAYER_VISIBILITY,
  clampLabelBoxToBounds,
  clampMapViewport,
  clientPointToMapPoint,
  computeMapLabelLayout,
  createMapViewport,
  estimateLabelMetrics,
  normalizeMapLayerVisibility,
  panMapViewportBy,
  truncateMapLabel,
  viewportDisplayScale,
  viewportToViewBox,
  zoomMapViewportAt,
  type MapLabelLayoutItem,
  type MapViewport,
} from "../web/views/map-label-layout.js";

const MAP_W = 1920;
const MAP_H = 1080;

function rect(x: number, y: number, w: number, h: number) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function insideBounds(item: MapLabelLayoutItem, margin = 8): boolean {
  return (
    item.bbox.x >= margin - 0.01 &&
    item.bbox.y >= margin - 0.01 &&
    item.bbox.x + item.bbox.width <= MAP_W - margin + 0.01 &&
    item.bbox.y + item.bbox.height <= MAP_H - margin + 0.01
  );
}

function buildDenseFixture() {
  const parentNorth = {
    id: "north",
    name: "北境王国",
    parentId: null,
    polygon: rect(20, 20, 1880, 500),
    level: 1,
  };
  const parentSouth = {
    id: "south",
    name: "南境诸邦",
    parentId: null,
    polygon: rect(20, 560, 1880, 500),
    level: 1,
  };
  const leaves = [
    { id: "n1", name: "霜港城", parentId: "north", polygon: rect(40, 50, 440, 260), level: 4 },
    { id: "n2", name: "雪松林地", parentId: "north", polygon: rect(500, 50, 440, 260), level: 3 },
    { id: "n3", name: "白塔平原", parentId: "north", polygon: rect(960, 50, 440, 260), level: 3 },
    { id: "n4", name: "东境海崖", parentId: "north", polygon: rect(1420, 50, 460, 260), level: 3 },
    { id: "n5", name: "矿脉山谷", parentId: "north", polygon: rect(40, 350, 440, 160), level: 3 },
    { id: "n6", name: "旧战场", parentId: "north", polygon: rect(500, 350, 440, 160), level: 3 },
    { id: "n7", name: "河湾渡口", parentId: "north", polygon: rect(960, 350, 440, 160), level: 3 },
    { id: "n8", name: "雪山营地", parentId: "north", polygon: rect(1420, 350, 460, 160), level: 3 },
    { id: "s1", name: "南门市集", parentId: "south", polygon: rect(40, 590, 440, 250), level: 5 },
    { id: "s2", name: "双果树", parentId: "south", polygon: rect(500, 590, 440, 250), level: 4 },
    { id: "s3", name: "南岭书院", parentId: "south", polygon: rect(960, 590, 440, 250), level: 4 },
    { id: "s4", name: "渡鸦关", parentId: "south", polygon: rect(1420, 590, 460, 250), level: 4 },
    { id: "s5", name: "南境矿营", parentId: "south", polygon: rect(40, 860, 440, 170), level: 4 },
  ];
  const locations = [
    // 贴边地点（分别贴近左边界与右下角预留浮窗）
    { id: "edge-left", name: "西境界碑", x: 20, y: 145 },
    { id: "edge-br", name: "东南海角", x: 1890, y: 1050 },
    { id: "loc-n1a", name: "晨光哨站", x: 100, y: 120 },
    { id: "loc-n1b", name: "风语林地", x: 330, y: 220 },
    { id: "loc-n2a", name: "雪松营地", x: 650, y: 120 },
    { id: "loc-n3a", name: "白塔镇", x: 1080, y: 150 },
    { id: "loc-n3b", name: "古渡口", x: 1280, y: 260 },
    { id: "loc-n4a", name: "霜港码头", x: 1520, y: 120 },
    { id: "loc-n4b", name: "东境灯塔", x: 1760, y: 200 },
    { id: "loc-n5a", name: "矿洞入口", x: 140, y: 430 },
    { id: "loc-n6a", name: "荒原瞭望", x: 700, y: 430 },
    { id: "loc-n6b", name: "旧战场遗址", x: 900, y: 480 },
    { id: "loc-n7a", name: "河湾渡", x: 1100, y: 430 },
    { id: "loc-n8a", name: "雪山营地", x: 1600, y: 430 },
    { id: "loc-n8b", name: "极北祭坛", x: 1820, y: 480 },
    { id: "loc-s1a", name: "南门市集", x: 120, y: 700 },
    { id: "loc-s2a", name: "驿道岔口", x: 620, y: 700 },
    { id: "loc-s2b", name: "双果树", x: 880, y: 790 },
    { id: "loc-s3a", name: "湖心亭", x: 1120, y: 700 },
    { id: "loc-s3b", name: "南岭书院", x: 1340, y: 760 },
    { id: "loc-s4a", name: "渡鸦关", x: 1520, y: 700 },
    { id: "loc-s5a", name: "南境矿营", x: 250, y: 950 },
  ];
  const roads = [
    { id: "r1", name: "南北官道", points: [{ x: 120, y: 80 }, { x: 120, y: 1020 }] },
    { id: "r2", name: "雪原商路", points: [{ x: 420, y: 100 }, { x: 860, y: 100 }, { x: 1320, y: 120 }, { x: 1800, y: 100 }] },
    { id: "r3", name: "旧驿道", points: [{ x: 40, y: 470 }, { x: 1880, y: 480 }] },
    { id: "r4", name: "河谷小径", points: [{ x: 700, y: 360 }, { x: 700, y: 520 }] },
    { id: "r5", name: "南境大道", points: [{ x: 80, y: 740 }, { x: 1800, y: 740 }] },
    { id: "r6", name: "通往极北冰原的古老雪径", points: [{ x: 1880, y: 760 }, { x: 1600, y: 760 }, { x: 1420, y: 800 }, { x: 1200, y: 900 }] },
    { id: "r7", name: "密林曲径", points: [{ x: 980, y: 900 }, { x: 1100, y: 980 }, { x: 1320, y: 1010 }] },
    { id: "r8", name: "双果村道", points: [{ x: 620, y: 700 }, { x: 880, y: 790 }, { x: 1100, y: 700 }] },
    { id: "r9", name: "极北雪径", points: [{ x: 1100, y: 80 }, { x: 1400, y: 120 }, { x: 1760, y: 80 }] },
  ];
  return { regions: [parentNorth, ...leaves, parentSouth], locations, roads };
}

describe("map-label-layout 图层配置与文字工具", () => {
  it("默认图层显隐与合并规则", () => {
    assert.equal(Object.isFrozen(DEFAULT_MAP_LAYER_VISIBILITY), true);
    assert.deepEqual(DEFAULT_MAP_LAYER_VISIBILITY, {
      regionBounds: true,
      regionLabels: true,
      parentRegionLabels: true,
      roads: true,
      roadLabels: false,
      barriers: true,
      barrierLabels: true,
      locationLabels: true,
      levelBadges: true,
    });
    assert.deepEqual(normalizeMapLayerVisibility(), { ...DEFAULT_MAP_LAYER_VISIBILITY });
    const merged = normalizeMapLayerVisibility({ roadLabels: true, roads: false, locationLabels: "no" as never });
    assert.equal(merged.roadLabels, true);
    assert.equal(merged.roads, false);
    assert.equal(merged.locationLabels, true);
    assert.equal(merged.parentRegionLabels, true);
    // 不修改冻结默认值
    assert.equal(DEFAULT_MAP_LAYER_VISIBILITY.roadLabels, false);
    assert.equal(DEFAULT_MAP_LAYER_VISIBILITY.barriers, true);
    assert.equal(DEFAULT_MAP_LAYER_VISIBILITY.barrierLabels, true);
    const mergedBarrier = normalizeMapLayerVisibility({ barriers: false, barrierLabels: false });
    assert.equal(mergedBarrier.barriers, false);
    assert.equal(mergedBarrier.barrierLabels, false);
    assert.equal(normalizeMapLayerVisibility({ barriers: "no" as never }).barriers, true);
  });

  it("文字尺寸估算区分 CJK 与 ASCII，截断按视觉宽度追加省略号", () => {
    const cjk = estimateLabelMetrics("霜港城", 20);
    const ascii = estimateLabelMetrics("ABC", 20);
    assert.ok(cjk.width > ascii.width);
    assert.equal(cjk.height, 24.8);
    assert.equal(ascii.height, 24.8);
    assert.ok(estimateLabelMetrics("A", 10).width > estimateLabelMetrics("i", 10).width);

    assert.deepEqual(truncateMapLabel("短名", 10), { text: "短名", truncated: false });
    const cut = truncateMapLabel("通往极北冰原的古老雪径", 8);
    assert.equal(cut.truncated, true);
    assert.ok(cut.text.endsWith("…"));
    assert.ok(cut.text.length < "通往极北冰原的古老雪径".length);
    const longAscii = truncateMapLabel("Blackwood Crossing", 8);
    assert.equal(longAscii.truncated, true);
    assert.ok(longAscii.text.endsWith("…"));
  });

  it("clampLabelBoxToBounds 向内钳制并自动调整靠边锚点", () => {
    const left = clampLabelBoxToBounds({ x: -40, y: 10, width: 100, height: 24, textAnchor: "middle" }, 400, 300, 10);
    assert.equal(left.x, 10);
    assert.equal(left.y, 10);
    assert.equal(left.textAnchor, "start");
    const right = clampLabelBoxToBounds({ x: 360, y: 280, width: 100, height: 24, textAnchor: "middle" }, 400, 300, 10);
    assert.equal(right.x, 290);
    assert.equal(right.y, 266);
    assert.equal(right.textAnchor, "end");
    const ok = clampLabelBoxToBounds({ x: 150, y: 120, width: 100, height: 24, textAnchor: "middle" }, 400, 300, 10);
    assert.deepEqual(ok, { x: 150, y: 120, width: 100, height: 24, textAnchor: "middle" });
    for (const box of [
      { x: -999, y: -999, width: 80, height: 20 },
      { x: 999, y: 999, width: 80, height: 20 },
    ]) {
      const res = clampLabelBoxToBounds(box, 400, 300, 12);
      assert.ok(res.x >= 12 - 1e-9 && res.y >= 12 - 1e-9);
      assert.ok(res.x + res.width <= 400 - 12 + 1e-9);
      assert.ok(res.y + res.height <= 300 - 12 + 1e-9);
    }
  });
});

describe("computeMapLabelLayout 不可通行线标签", () => {
  const barrier = {
    id: "wall",
    name: "北境长城防线",
    points: [
      { x: 200, y: 300 },
      { x: 600, y: 300 },
    ],
  };

  it("默认显示不可通行线标签：沿折线中点摆放并带归一化切线角", () => {
    const layout = computeMapLabelLayout({
      mapWidth: 1000,
      mapHeight: 800,
      barriers: [barrier],
      locations: [],
      regions: [],
      roads: [],
    });
    const item = layout.byKey["barrier:wall"]!;
    assert.equal(item.kind, "barrier");
    assert.equal(item.tier, "barrier");
    assert.equal(item.hidden, false);
    assert.equal(item.highlighted, false);
    assert.equal(item.text, "北境长城防线");
    assert.equal(item.angleDeg, 0);
    assert.equal(item.muted, false);
    assert.ok(Math.abs(item.bbox.x + item.bbox.width / 2 - 400) < 30);
    assert.ok(Math.abs(item.y - 300) < 30);
    assert.ok(insideBounds(item, 8));
    assert.equal(layout.counts.barrier, 1);

    // 不传 barriers 时行为与原版一致：不产生 barrier 节点
    const without = computeMapLabelLayout({ mapWidth: 1000, mapHeight: 800 });
    assert.equal(without.items.some((entry) => entry.kind === "barrier"), false);
    assert.equal(without.counts.barrier, 0);
  });

  it("受 layers.barriers 与 layers.barrierLabels 双重控制，labelHidden 隐藏但选中/悬停强制显示", () => {
    const base = { mapWidth: 1000, mapHeight: 800, barriers: [barrier] };
    assert.equal(computeMapLabelLayout({ ...base, layers: { barriers: false } }).byKey["barrier:wall"]!.hidden, true);
    assert.equal(
      computeMapLabelLayout({ ...base, layers: { barrierLabels: false } }).byKey["barrier:wall"]!.hidden,
      true,
    );
    assert.equal(computeMapLabelLayout({ ...base, layers: { barriers: true, barrierLabels: true } }).byKey["barrier:wall"]!.hidden, false);
    assert.equal(
      computeMapLabelLayout({ ...base, barriers: [{ ...barrier, labelHidden: true }] }).byKey["barrier:wall"]!.hidden,
      true,
    );

    const selectedHidden = computeMapLabelLayout({
      ...base,
      layers: { barrierLabels: false },
      selected: { kind: "barrier", id: "wall" },
      barriers: [{ ...barrier, labelHidden: true }],
    });
    assert.equal(selectedHidden.byKey["barrier:wall"]!.hidden, false);
    assert.equal(selectedHidden.byKey["barrier:wall"]!.highlighted, true);
    assert.equal(selectedHidden.byKey["barrier:wall"]!.text, barrier.name);

    const hovered = computeMapLabelLayout({ ...base, hovered: { kind: "barrier", id: "wall" } });
    assert.equal(hovered.byKey["barrier:wall"]!.hidden, false);
    assert.equal(hovered.byKey["barrier:wall"]!.highlighted, true);
  });

  it("支持 labelOffset 显式偏移，且视觉层级低于地点与叶区域", () => {
    const offset = computeMapLabelLayout({
      mapWidth: 1000,
      mapHeight: 800,
      barriers: [{ ...barrier, labelOffset: { x: 60, y: -50 } }],
      locations: [],
      regions: [],
      roads: [],
    });
    const shifted = offset.byKey["barrier:wall"]!;
    assert.ok(Math.abs(shifted.x - 460) < 1, `x=${shifted.x}`);
    assert.ok(Math.abs(shifted.y - 250) < 1, `y=${shifted.y}`);

    const withLocation = computeMapLabelLayout({
      mapWidth: 1000,
      mapHeight: 800,
      layers: { barrierLabels: true, roadLabels: true },
      barriers: [barrier],
      locations: [{ id: "gate", name: "城门", x: 400, y: 300 }],
      roads: [{ id: "road1", name: "官道", points: [{ x: 400, y: 320 }, { x: 400, y: 600 }] }],
      regions: [],
    });
    const keys = withLocation.items.map((entry) => entry.key);
    const locIndex = keys.indexOf("location:gate");
    const barrierIndex = keys.indexOf("barrier:wall");
    const roadIndex = keys.indexOf("road:road1");
    assert.ok(locIndex >= 0 && barrierIndex >= 0 && roadIndex >= 0);
    assert.ok(barrierIndex > locIndex, "不可通行线标签应低于地点标签");
    assert.ok(barrierIndex > roadIndex, "同优先级下不可通行线标签排在道路之后");
    const locItem = withLocation.byKey["location:gate"]!;
    const barrierItem = withLocation.byKey["barrier:wall"]!;
    assert.equal(overlaps(locItem.bbox, barrierItem.bbox), false);
    assert.equal(withLocation.counts.barrier, 1);
    assert.equal(withLocation.counts.location, 1);
  });
});

describe("map-label-layout 视口与坐标换算", () => {
  it("createMapViewport / clampMapViewport 钳制缩放与平移范围", () => {
    const vp = createMapViewport(1920, 1080);
    assert.deepEqual(vp, { width: 1920, height: 1080, zoom: 1, panX: 0, panY: 0 });
    assert.equal(createMapViewport(1920, 1080, { zoom: 99, panX: -50, panY: 9999 }).zoom, 8);
    assert.equal(createMapViewport(1920, 1080, { zoom: 0.2 }).zoom, 1);
    const clamped = clampMapViewport({ width: 1000, height: 800, zoom: 2, panX: 900, panY: -50 });
    assert.equal(clamped.panX, 500);
    assert.equal(clamped.panY, 0);
    assert.equal(clamped.width / clamped.zoom, 500);
    const low = clampMapViewport({ width: 1000, height: 800, zoom: 0.1, panX: 300, panY: 300 });
    assert.equal(low.zoom, 1);
    assert.equal(low.panX, 0);
    assert.equal(low.panY, 0);
  });

  it("zoomMapViewportAt 保持锚点下方地图坐标不变并钳制边界", () => {
    const vp = clampMapViewport({ width: 1000, height: 800, zoom: 2, panX: 100, panY: 50 });
    const ax = 500;
    const ay = 350;
    const fx = (ax - vp.panX) / (vp.width / vp.zoom);
    const fy = (ay - vp.panY) / (vp.height / vp.zoom);
    const zoomed = zoomMapViewportAt(vp, 4, ax, ay);
    assert.equal(zoomed.zoom, 4);
    assert.ok(Math.abs((ax - zoomed.panX) / (zoomed.width / zoomed.zoom) - fx) < 1e-9);
    assert.ok(Math.abs((ay - zoomed.panY) / (zoomed.height / zoomed.zoom) - fy) < 1e-9);
    // 超界缩放被钳制到 [1, 8]
    assert.equal(zoomMapViewportAt(vp, 100, ax, ay).zoom, 8);
    assert.equal(zoomMapViewportAt(vp, -3, ax, ay).zoom, 1);
    // 边界处缩放后仍满足视口矩形不越界
    const edge = zoomMapViewportAt(vp, 4, 0, 0);
    assert.ok(edge.panX >= 0 && edge.panX + edge.width / edge.zoom <= edge.width + 1e-9);
    assert.ok(edge.panY >= 0 && edge.panY + edge.height / edge.zoom <= edge.height + 1e-9);
  });

  it("panMapViewportBy 平移并钳制，viewportToViewBox 输出正确", () => {
    const vp = clampMapViewport({ width: 1000, height: 800, zoom: 2, panX: 100, panY: 50 });
    const panned = panMapViewportBy(vp, 100, -25);
    assert.equal(panned.panX, 200);
    assert.equal(panned.panY, 25);
    assert.equal(panMapViewportBy(vp, -9999, 9999).panX, 0);
    assert.equal(panMapViewportBy(vp, -9999, 9999).panY, 400);
    const vb = viewportToViewBox(panned);
    assert.deepEqual({ x: vb.x, y: vb.y, width: vb.width, height: vb.height }, { x: 200, y: 25, width: 500, height: 400 });
    assert.equal(vb.attr, "200 25 500 400");
  });

  it("clientPointToMapPoint 精确处理 xMidYMid meet 留白与缩放平移", () => {
    const vp = createMapViewport(1000, 800);
    // 容器 1000×400：地图按 meet 缩放为 500×400，水平居中留白 250px
    const svgRect = { left: 50, top: 10, width: 1000, height: 400 };
    assert.deepEqual(clientPointToMapPoint(svgRect, vp, 300, 10), { x: 0, y: 0 });
    assert.deepEqual(clientPointToMapPoint(svgRect, vp, 550, 210), { x: 500, y: 400 });
    assert.deepEqual(clientPointToMapPoint(svgRect, vp, 800, 410), { x: 1000, y: 800 });
    // 留白区域仍按同一变换外推
    const outside = clientPointToMapPoint(svgRect, vp, 50, 10);
    assert.equal(outside.x, -500);
    assert.equal(outside.y, 0);
    assert.equal(viewportDisplayScale(svgRect, vp), 0.5);

    const zoomed = clampMapViewport({ ...vp, zoom: 2, panX: 100, panY: 50 });
    assert.equal(viewportDisplayScale(svgRect, zoomed), 1);
    // 视口为 [100,600]×[50,450]；屏幕内容矩形仍是 500×400 位于 (300,10)
    assert.deepEqual(clientPointToMapPoint(svgRect, zoomed, 300, 10), { x: 100, y: 50 });
    assert.deepEqual(clientPointToMapPoint(svgRect, zoomed, 550, 210), { x: 350, y: 250 });
    assert.deepEqual(clientPointToMapPoint(svgRect, zoomed, 800, 410), { x: 600, y: 450 });

    // 宽地图在横向容器中上下留白
    const wideRect = { left: 0, top: 0, width: 800, height: 800 };
    const wideVp = createMapViewport(1920, 1080);
    const fit = Math.min(800 / 1920, 800 / 1080);
    assert.ok(Math.abs(viewportDisplayScale(wideRect, wideVp) - fit) < 1e-12);
    const center = clientPointToMapPoint(wideRect, wideVp, 400, 400);
    assert.ok(Math.abs(center.x - 960) < 1e-9);
    assert.ok(Math.abs(center.y - 540) < 1e-9);
  });
});

describe("computeMapLabelLayout 高密度地图", () => {
  const fixture = buildDenseFixture();
  const reserved = [{ x: MAP_W - 180, y: MAP_H - 56, width: 160, height: 38 }];

  it("高密度 1920×1080：全部可见地点与叶区域标签不裁切、不压预留浮窗、互不重叠", () => {
    const layout = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      layers: { roadLabels: true },
      reservedBoxes: reserved,
      ...fixture,
    });
    const locations = layout.items.filter((item) => item.kind === "location" && !item.hidden);
    const leafRegions = layout.items.filter((item) => item.tier === "leaf-region" && !item.hidden);
    assert.equal(locations.length, 22);
    assert.equal(leafRegions.length, 13);
    assert.equal(layout.counts.location, 22);
    assert.equal(layout.counts.leafRegion, 13);

    for (const item of [...locations, ...leafRegions]) {
      assert.ok(item.bbox.width > 0 && item.bbox.height > 0, `${item.key} 应有有效包围盒`);
      assert.ok(insideBounds(item, 8), `${item.key} 超出安全边界: ${JSON.stringify(item.bbox)}`);
      assert.equal(overlaps(item.bbox, reserved[0]!), false, `${item.key} 压住右下角预留浮窗`);
    }

    // 地点标签两两不重叠
    for (let i = 0; i < locations.length; i += 1) {
      for (let j = i + 1; j < locations.length; j += 1) {
        assert.equal(
          overlaps(locations[i]!.bbox, locations[j]!.bbox),
          false,
          `地点标签重叠：${locations[i]!.key} × ${locations[j]!.key}`,
        );
      }
    }
    // 地点与叶区域标签零重叠（含同区）
    for (const loc of locations) {
      for (const leaf of leafRegions) {
        assert.equal(
          overlaps(loc.bbox, leaf.bbox),
          false,
          `地点与叶区域标签重叠：${loc.key} × ${leaf.key}`,
        );
      }
    }
    // 叶区域标签两两不重叠
    for (let i = 0; i < leafRegions.length; i += 1) {
      for (let j = i + 1; j < leafRegions.length; j += 1) {
        assert.equal(
          overlaps(leafRegions[i]!.bbox, leafRegions[j]!.bbox),
          false,
          `叶区域标签重叠：${leafRegions[i]!.key} × ${leafRegions[j]!.key}`,
        );
      }
    }
    // 贴边点靠近左边界应向右展开、右下点优先向左展开
    const left = layout.byKey["location:edge-left"]!;
    assert.equal(left.textAnchor, "start");
    assert.ok(left.bbox.x >= 8 && left.bbox.x + left.bbox.width <= MAP_W - 8);
    const br = layout.byKey["location:edge-br"]!;
    assert.equal(br.textAnchor, "end");
    assert.ok(br.bbox.x >= 8 && br.bbox.x + br.bbox.width <= MAP_W - 8);
    // 通过扩展的 get 访问同一结果
    assert.equal(layout.byKey.get("location:edge-left"), left);
    assert.equal(layout.byKey.has("region:north"), true);
  });

  it("视觉层级：父区域水印、选中/悬停提升、道路名默认隐藏且悬停出现并带归一化切线角", () => {
    const base = computeMapLabelLayout({ mapWidth: MAP_W, mapHeight: MAP_H, ...fixture });
    const parentNorth = base.byKey["region:north"]!;
    const parentSouth = base.byKey["region:south"]!;
    assert.equal(parentNorth.tier, "parent-region");
    assert.equal(parentNorth.isWatermark, true);
    assert.equal(parentNorth.hidden, false);
    assert.ok(parentNorth.opacity < 0.5);
    assert.ok(parentNorth.fontSize > base.byKey["region:n1"]!.fontSize);
    assert.equal(parentSouth.isWatermark, true);
    // 父区域水印层级低于全部前景标签
    const leafMin = Math.min(...base.items.filter((i) => i.tier === "leaf-region").map((i) => i.fontSize));
    assert.ok(parentNorth.fontSize > leafMin);

    // 道路名默认关闭
    const roadItems = base.items.filter((i) => i.kind === "road");
    assert.equal(roadItems.length, 9);
    assert.equal(base.counts.road, 0);
    for (const road of roadItems) {
      assert.equal(road.hidden, true);
      assert.ok(road.angleDeg >= -85 && road.angleDeg <= 85);
      assert.ok(Number.isFinite(road.angleDeg));
    }
    // 近水平道路角度接近 0；斜向道路归一化到 [-85, 85]
    assert.ok(Math.abs(base.byKey["road:r3"]!.angleDeg) < 1);
    const diagonal = base.byKey["road:r6"]!;
    assert.ok(diagonal.angleDeg >= -85 && diagonal.angleDeg <= 85);
    // 垂直道路不会倒字：角度被压到 ±85 内（实际为 85）
    assert.ok(Math.abs(base.byKey["road:r1"]!.angleDeg) <= 85);
    assert.ok(Math.abs(base.byKey["road:r1"]!.angleDeg) >= 80);

    // 悬停道路：立即浮现、完整名称、高亮
    const hovered = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      viewZoom: 2,
      hovered: { kind: "road", id: "r6" },
      ...fixture,
    });
    const hoveredRoad = hovered.byKey["road:r6"]!;
    assert.equal(hoveredRoad.hidden, false);
    assert.equal(hoveredRoad.highlighted, true);
    assert.equal(hoveredRoad.text, hoveredRoad.fullText);
    assert.match(hoveredRoad.text, /通往极北冰原的古老雪径/);
    assert.ok(hoveredRoad.angleDeg >= -85 && hoveredRoad.angleDeg <= 85);
    assert.ok(hoveredRoad.bbox.x >= 8 && hoveredRoad.bbox.y >= 8);
    assert.ok(hoveredRoad.bbox.x + hoveredRoad.bbox.width <= MAP_W - 8 + 0.01);
    assert.ok(hoveredRoad.bbox.y + hoveredRoad.bbox.height <= MAP_H - 8 + 0.01);
    // 缩放后地图坐标内字号相对变小
    assert.ok(hoveredRoad.fontSize < base.byKey["road:r6"]!.fontSize);

    // 开启图层后全部道路名参与布局，长名称适度截断
    const roadOn = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      layers: { roadLabels: true },
      reservedBoxes: reserved,
      ...fixture,
    });
    assert.equal(roadOn.counts.road, 9);
    assert.equal(roadOn.byKey["road:r6"]!.hidden, false);
    assert.equal(roadOn.byKey["road:r6"]!.highlighted, false);
    assert.ok(roadOn.byKey["road:r6"]!.text.endsWith("…"));
    assert.notEqual(roadOn.byKey["road:r6"]!.text, roadOn.byKey["road:r6"]!.fullText);
    // 开启全部道路名后，前景标签（含道路）整体仍互不重叠且不压预留浮窗
    const foreground = roadOn.items.filter((item) => !item.hidden && !item.isWatermark);
    assert.equal(foreground.length, 44);
    for (let i = 0; i < foreground.length; i += 1) {
      assert.equal(overlaps(foreground[i]!.bbox, reserved[0]!), false, `${foreground[i]!.key} 压住预留浮窗`);
      for (let j = i + 1; j < foreground.length; j += 1) {
        assert.equal(
          overlaps(foreground[i]!.bbox, foreground[j]!.bbox),
          false,
          `前景标签重叠：${foreground[i]!.key} × ${foreground[j]!.key}`,
        );
      }
    }

    // 选中/悬停地点：完整名称、不截断、不隐藏，优先于普通标签
    const longNameLoc = { id: "long", name: "极北冰原边缘的古老观测站遗址", x: 960, y: 540 };
    const longBase = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      locations: [longNameLoc],
      regions: [],
      roads: [],
    });
    assert.equal(longBase.byKey["location:long"]!.hidden, false);
    assert.notEqual(longBase.byKey["location:long"]!.text, longBase.byKey["location:long"]!.fullText);
    const longSelected = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      selected: { kind: "location", id: "long" },
      locations: [longNameLoc],
      regions: [],
      roads: [],
    });
    assert.equal(longSelected.byKey["location:long"]!.highlighted, true);
    assert.equal(longSelected.byKey["location:long"]!.text, longNameLoc.name);
    assert.equal(longSelected.byKey["location:long"]!.text, longSelected.byKey["location:long"]!.fullText);
    assert.ok(insideBounds(longSelected.byKey["location:long"]!, 8));

    // 选中父区域时强制显示且高亮，忽略父区域图层关闭
    const selectedParent = computeMapLabelLayout({
      mapWidth: MAP_W,
      mapHeight: MAP_H,
      layers: { parentRegionLabels: false },
      selected: { kind: "region", id: "north" },
      regions: fixture.regions,
      locations: [],
      roads: [],
    });
    assert.equal(selectedParent.byKey["region:north"]!.hidden, false);
    assert.equal(selectedParent.byKey["region:north"]!.highlighted, true);
    assert.equal(selectedParent.byKey["region:south"]!.hidden, true);
    // 子区域标签仍显示
    assert.equal(selectedParent.byKey["region:n1"]!.hidden, false);
  });

  it("labelOffset 显式偏移与 labelHidden 显隐、边界防裁切及图层开关", () => {
    const regions = [
      { id: "leaf", name: "孤岛", parentId: null, polygon: rect(700, 400, 300, 200), level: 2 },
      {
        id: "parent",
        name: "群岛",
        parentId: null,
        level: 1,
        polygon: rect(600, 300, 500, 400),
      },
      { id: "child", name: "主岛", parentId: "parent", polygon: rect(750, 420, 200, 160), level: 3 },
    ];
    const loc = { id: "l1", name: "码头", x: 800, y: 500 };
    const base = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      regions,
      locations: [loc],
      roads: [],
    });
    const defaultLoc = base.byKey["location:l1"]!;
    const defaultLeaf = base.byKey["region:leaf"]!;
    assert.equal(defaultLoc.hidden, false);
    assert.equal(defaultLeaf.hidden, false);

    // 显式偏移：以 (x+dx, y+dy) 为主锚点
    const moved = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      regions,
      locations: [{ ...loc, labelOffset: { x: -120, y: 70 } }],
      roads: [],
    });
    const movedLoc = moved.byKey["location:l1"]!;
    assert.ok(Math.abs(movedLoc.x - 680) < 0.01);
    assert.ok(Math.abs(movedLoc.y - 570) < 0.01);
    assert.notDeepEqual(movedLoc.bbox, defaultLoc.bbox);

    // 偏移把标签推出画布时自动内钳，不裁切
    const pushed = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      regions: [],
      roads: [],
      locations: [{ id: "edge", name: "边缘站点", x: 20, y: 20, labelOffset: { x: -300, y: -300 } }],
    });
    const edgeItem = pushed.byKey["location:edge"]!;
    assert.ok(edgeItem.bbox.x >= 8 && edgeItem.bbox.y >= 8);
    assert.ok(edgeItem.bbox.x + edgeItem.bbox.width <= 1600 - 8 + 0.01);
    assert.ok(edgeItem.bbox.y + edgeItem.bbox.height <= 900 - 8 + 0.01);
    assert.equal(edgeItem.textAnchor, "start");

    // 区域 labelOffset
    const regionMoved = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      roads: [],
      locations: [],
      regions: [
        { id: "leaf", name: "孤岛", parentId: null, polygon: rect(700, 400, 300, 200), level: 2, labelOffset: { x: 60, y: -40 } },
      ],
    });
    const leafMoved = regionMoved.byKey["region:leaf"]!;
    assert.ok(Math.abs(leafMoved.x - 910) < 0.01);
    assert.ok(Math.abs(leafMoved.y - 460) < 0.01);

    // labelHidden：非高亮隐藏，选中/悬停时强制显示
    const hidden = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      regions: [
        { id: "leaf", name: "孤岛", parentId: null, polygon: rect(700, 400, 300, 200), level: 2, labelHidden: true },
        { id: "parent", name: "群岛", parentId: null, polygon: rect(600, 300, 500, 400), level: 1, labelHidden: true },
      ],
      locations: [{ ...loc, labelHidden: true }],
      roads: [{ id: "r", name: "小路", points: [{ x: 100, y: 100 }, { x: 500, y: 100 }], labelHidden: true }],
    });
    assert.equal(hidden.byKey["location:l1"]!.hidden, true);
    assert.equal(hidden.byKey["region:leaf"]!.hidden, true);
    assert.equal(hidden.byKey["region:parent"]!.hidden, true);
    assert.equal(hidden.byKey["road:r"]!.hidden, true);
    assert.equal(hidden.counts.visible, 0);

    const selected = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      selected: { kind: "location", id: "l1" },
      hovered: { kind: "region", id: "leaf" },
      regions: [
        { id: "leaf", name: "孤岛", parentId: null, polygon: rect(700, 400, 300, 200), level: 2, labelHidden: true },
      ],
      locations: [{ ...loc, labelHidden: true }],
      roads: [],
    });
    assert.equal(selected.byKey["location:l1"]!.hidden, false);
    assert.equal(selected.byKey["location:l1"]!.highlighted, true);
    assert.equal(selected.byKey["region:leaf"]!.hidden, false);
    assert.equal(selected.byKey["region:leaf"]!.highlighted, true);

    // 图层开关：地点名称、区域名称、父区域水印可分别关闭
    const layersOff = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      layers: { locationLabels: false, regionLabels: false },
      regions,
      locations: [loc],
      roads: [],
    });
    assert.equal(layersOff.byKey["location:l1"]!.hidden, true);
    assert.equal(layersOff.byKey["region:leaf"]!.hidden, true);
    assert.equal(layersOff.byKey["region:child"]!.hidden, true);
    assert.equal(layersOff.byKey["region:parent"]!.hidden, true);

    const parentOff = computeMapLabelLayout({
      mapWidth: 1600,
      mapHeight: 900,
      layers: { parentRegionLabels: false },
      regions,
      locations: [],
      roads: [],
    });
    assert.equal(parentOff.byKey["region:parent"]!.hidden, true);
    assert.equal(parentOff.byKey["region:leaf"]!.hidden, false);
    assert.equal(parentOff.byKey["region:child"]!.hidden, false);
  });

  it("多地块区域（extraPolygons）标签质心取面积最大地块，不落入两岸之间空白河流", () => {
    const smallWest = [
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 200 },
      { x: 0, y: 200 },
    ];
    const largeEast = [
      { x: 500, y: 100 },
      { x: 900, y: 100 },
      { x: 900, y: 400 },
      { x: 500, y: 400 },
    ];
    const layout = computeMapLabelLayout({
      mapWidth: 1000,
      mapHeight: 600,
      regions: [{ id: "banks", name: "河畔双岸", polygon: smallWest, extraPolygons: [largeEast], level: 1 }],
      locations: [],
      roads: [],
    });
    const item = layout.byKey["region:banks"]!;
    assert.ok(item.x >= 500 && item.x <= 900, `期望标签 X 落在最大地块 [500, 900]，实际为 ${item.x}`);
    assert.ok(item.y >= 100 && item.y <= 400, `期望标签 Y 落在最大地块 [100, 400]，实际为 ${item.y}`);
  });
});
