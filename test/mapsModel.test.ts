import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMapsRegistry } from "../src/vars/maps.js";
// @ts-expect-error 纯 ESM 前端模块（由 .d.ts 覆盖 maps-model，map-viewer 无单独 .d.ts）
import { createMapViewerView, sortRegionsByDepth } from "../web/views/map-viewer.js";
// @ts-expect-error 纯 ESM 前端模块（maps-editor 无单独 .d.ts）
import { createMapsEditor } from "../web/views/maps-editor.js";
import {
  DEFAULT_MAP_BINDINGS,
  DEFAULT_TRAVEL_CONFIG,
  DISTANCE_UNIT_METERS,
  VALID_DISTANCE_UNITS,
  VALID_SPEED_UNITS,
  calibrateScaleFromTwoPoints,
  computeScaleBarSpec,
  computeClientRegionLevelPreview,
  computeScaleFromTotalSpan,
  createMapsModel,
  findRegionOverlaps,
  formatMapDistanceValue,
  formatMapSpeedValue,
  getDescendantMapIds,
  getDescendantRegionIds,
  isPointInRegion,
  isSafeMapAssetFilename,
  makeRectPolygon,
  polygonCentroid,
  polygonToSvgPoints,
  polylineMidpoint,
  polylineToSvgPoints,
  regionArea,
  regionPolygonsOf,
} from "../web/views/maps-model.js";

/** 极简 DOM 桩（零浏览器依赖，覆盖 createMapViewerView 用到的接口）。 */
interface StubNode {
  tagName: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  disabled: boolean;
  selected: boolean;
  children: StubNode[];
  attrs: Record<string, string>;
  style: Record<string, string>;
  listeners: Record<string, Array<(ev?: unknown) => void>>;
  classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => boolean;
    contains: (name: string) => boolean;
  };
  appendChild: (child: StubNode) => StubNode;
  append: (...items: StubNode[]) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  addEventListener: (type: string, fn: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev?: unknown) => void) => void;
  dispatch: (type: string, ev?: unknown) => void;
  onclick?: ((ev?: unknown) => void) | null;
  onchange?: ((ev?: unknown) => void) | null;
  oninput?: ((ev?: unknown) => void) | null;
}

function makeStubNode(tagName: string, className?: string | null, text?: string): StubNode {
  const classes = new Set(
    (className ?? "")
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const node: StubNode = {
    tagName: tagName.toLowerCase(),
    className: [...classes].join(" "),
    textContent: text ?? "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
    disabled: false,
    selected: false,
    children: [],
    attrs: {},
    style: {},
    listeners: {},
    classList: {
      add: (...names) => {
        for (const n of names) if (n) classes.add(n);
        node.className = [...classes].join(" ");
      },
      remove: (...names) => {
        for (const n of names) classes.delete(n);
        node.className = [...classes].join(" ");
      },
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : force;
        if (next) classes.add(name);
        else classes.delete(name);
        node.className = [...classes].join(" ");
        return next;
      },
      contains: (name) => classes.has(name),
    },
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    append(...items) {
      for (const item of items) node.children.push(item);
    },
    setAttribute(k, v) {
      node.attrs[k] = String(v);
      if (k === "class") {
        classes.clear();
        for (const n of String(v).split(/\s+/).filter(Boolean)) classes.add(n);
        node.className = [...classes].join(" ");
      }
    },
    getAttribute(k) {
      return node.attrs[k];
    },
    addEventListener(type, fn) {
      if (!node.listeners[type]) node.listeners[type] = [];
      node.listeners[type]!.push(fn);
    },
    removeEventListener(type, fn) {
      node.listeners[type] = (node.listeners[type] ?? []).filter((f) => f !== fn);
    },
    dispatch(type, ev) {
      for (const fn of node.listeners[type] ?? []) fn(ev);
    },
  };
  let internalText = text ?? "";
  Object.defineProperty(node, "textContent", {
    get() {
      return internalText;
    },
    set(val: string) {
      internalText = String(val ?? "");
      if (internalText === "") node.children = [];
    },
  });
  return node;
}

function collectNodes(root: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.children) collectNodes(child, pred, out);
  return out;
}

function collectText(root: StubNode): string {
  const parts: string[] = [];
  if (root.textContent) parts.push(root.textContent);
  for (const child of root.children) parts.push(collectText(child));
  return parts.join(" ");
}

describe("maps-model 纯几何辅助", () => {
  it("makeRectPolygon 生成 4 顶点并归一化负宽高", () => {
    assert.deepEqual(makeRectPolygon(10, 20, 100, 50), [
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ]);
    assert.deepEqual(makeRectPolygon(110, 70, -100, -50), [
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ]);
  });

  it("polygonToSvgPoints 与 polygonCentroid 计算准确", () => {
    const rect = makeRectPolygon(0, 0, 200, 100);
    assert.equal(polygonToSvgPoints(rect), "0,0 200,0 200,100 0,100");
    const c = polygonCentroid(rect);
    assert.equal(c.x, 100);
    assert.equal(c.y, 50);

    // 退化共线多边形回退顶点均值
    const colinear = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ];
    assert.deepEqual(polygonCentroid(colinear), { x: 10, y: 0 });
  });

  it("isSafeMapAssetFilename 校验规则", () => {
    assert.equal(isSafeMapAssetFilename("world.png"), true);
    assert.equal(isSafeMapAssetFilename("bg_01.WEBP"), true);
    assert.equal(isSafeMapAssetFilename("../evil.png"), false);
    assert.equal(isSafeMapAssetFilename("dir/world.png"), false);
    assert.equal(isSafeMapAssetFilename("world.gif"), false);
    assert.equal(isSafeMapAssetFilename(".png"), false);
  });

  it("polylineToSvgPoints 与 polylineMidpoint 计算准确", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    assert.equal(polylineToSvgPoints(pts), "0,0 100,0 100,100");
    assert.deepEqual(polylineMidpoint(pts), { x: 100, y: 0 });

    assert.deepEqual(polylineMidpoint([]), { x: 0, y: 0 });
    assert.deepEqual(polylineMidpoint([{ x: 12, y: 34 }]), { x: 12, y: 34 });
    assert.deepEqual(
      polylineMidpoint([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ]),
      { x: 50, y: 0 },
    );
  });
});

describe("createMapsModel 状态、CRUD 与联动", () => {
  it("初始化默认 bindings、脏态跟踪、markSaved 与 reset", () => {
    const model = createMapsModel(null);
    assert.deepEqual(model.getBindings(), DEFAULT_MAP_BINDINGS);
    assert.equal(model.isDirty(), false);
    assert.equal(model.getMaps().length, 0);

    const m1 = model.addMap({ name: "大陆总图", width: 1200, height: 900 });
    assert.equal(m1.id, "map_1");
    assert.equal(model.getSelectedMapId(), "map_1");
    assert.equal(model.isDirty(), true);

    model.markSaved();
    assert.equal(model.isDirty(), false);

    model.updateMap("map_1", { name: "改名后" });
    assert.equal(model.isDirty(), true);
    model.reset();
    assert.equal(model.getMap("map_1")?.name, "大陆总图");
    assert.equal(model.isDirty(), false);
  });

  it("地图增删改与自动唯一 ID", () => {
    const model = createMapsModel();
    const m1 = model.addMap({ id: "world", name: "世界" });
    const m2 = model.addMap({ id: "world", name: "重复ID自动避让" });
    assert.equal(m1.id, "world");
    assert.notEqual(m2.id, "world");

    model.updateMap(m2.id, { id: "dungeon", background: "cave.jpg" });
    assert.equal(model.getSelectedMapId(), "dungeon");
    assert.equal(model.getMap("dungeon")?.background, "cave.jpg");

    assert.equal(model.deleteMap("dungeon"), true);
    assert.equal(model.getSelectedMapId(), "world");
  });

  it("删除父区域时自动置子区域 parentId=null 并清空归属地点 regionId", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "主图" });
    const outer = model.addRegion(map.id, {
      id: "r_outer",
      name: "外域",
      polygon: makeRectPolygon(0, 0, 500, 500),
      level: 2,
    })!;
    const inner = model.addRegion(map.id, {
      id: "r_inner",
      name: "内城",
      parentId: outer.id,
      polygon: makeRectPolygon(100, 100, 200, 200),
      level: 4,
    })!;
    const loc = model.addLocation(map.id, {
      id: "loc_1",
      name: "北门",
      x: 150,
      y: 150,
      regionId: outer.id,
    })!;

    model.selectEntity({ kind: "region", id: outer.id });
    assert.equal(model.deleteRegion(map.id, outer.id), true);
    assert.equal(model.getSelectedEntity(), null);
    assert.equal(inner.parentId, null);
    assert.equal(loc.regionId, null);
  });

  it("重命名区域 ID 同步更新子区域与地点引用，getDescendantRegionIds 正确排除后代", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "主图" });
    model.addRegion(map.id, { id: "r_a", name: "A", polygon: makeRectPolygon(0, 0, 400, 400), level: 1 });
    model.addRegion(map.id, { id: "r_b", name: "B", parentId: "r_a", polygon: makeRectPolygon(20, 20, 200, 200), level: 2 });
    model.addRegion(map.id, { id: "r_c", name: "C", parentId: "r_b", polygon: makeRectPolygon(40, 40, 80, 80), level: 3 });
    model.addLocation(map.id, { id: "l1", name: "点", x: 50, y: 50, regionId: "r_b" });

    assert.deepEqual([...getDescendantRegionIds(map, "r_a")].sort(), ["r_a", "r_b", "r_c"]);
    assert.deepEqual([...getDescendantRegionIds(map, "r_b")].sort(), ["r_b", "r_c"]);

    model.selectEntity({ kind: "region", id: "r_b" });
    model.updateRegion(map.id, "r_b", { id: "r_b_new" });
    assert.equal(model.getSelectedEntity()?.id, "r_b_new");
    assert.equal(map.regions.find((r) => r.id === "r_c")?.parentId, "r_b_new");
    assert.equal(map.locations.find((l) => l.id === "l1")?.regionId, "r_b_new");
  });

  it("moveLocation 更新坐标并保留两位小数", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "主图" });
    const loc = model.addLocation(map.id, { id: "l1", name: "哨站", x: 10, y: 20 })!;
    assert.equal(model.moveLocation(map.id, loc.id, 123.456, 78.912), true);
    assert.equal(loc.x, 123.46);
    assert.equal(loc.y, 78.91);
  });

  it("validate 拦截重复 ID、不足 3 顶点、parentId 成环与非法 TAG 等级", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "测试图", background: "bad/../bg.png" });
    model.addRegion(map.id, {
      id: "r1",
      name: "环1",
      parentId: "r2",
      polygon: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
      level: Number.NaN,
      tags: [{ name: "秘密", level: 20 }],
    });
    model.addRegion(map.id, {
      id: "r2",
      name: "环2",
      parentId: "r1",
      polygon: makeRectPolygon(0, 0, 100, 100),
      level: 1,
    });
    model.addLocation(map.id, {
      id: "dup",
      name: "点1",
      x: 5,
      y: 5,
      tags: [{ name: "", level: 0 }],
    });
    const loc2 = model.addLocation(map.id, { id: "loc_2", name: "点2", x: 10, y: 10 })!;
    model.updateLocation(map.id, loc2.id, { id: "dup" });

    const res = model.validate();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("底图文件名非法")), `missing bg error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("至少需要 3 个顶点")), `missing poly error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("level 必须为有限数")), `missing level error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("循环引用")), `missing cycle error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("1–19")), `missing tag level error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("TAG 名称不能为空")), `missing tag name error: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("地点 ID 重复")), `missing dup loc error: ${res.errors}`);
  });

  it("toPayload 输出严格通过后端 parseMapsRegistry 校验", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "starfall", name: "星落大陆", width: 2000, height: 1500, background: "continent.png" });
    model.addRegion(map.id, {
      id: "moonplain",
      name: "月野草原",
      polygon: makeRectPolygon(100, 100, 800, 600),
      level: 2,
      description: "开阔的草原",
      tags: [{ name: "地理", level: 1 }],
    });
    model.addLocation(map.id, {
      id: "watchtower",
      name: "旧哨塔",
      x: 300,
      y: 250,
      description: "荒废石塔",
    });

    const check = model.validate();
    assert.equal(check.ok, true, check.errors.join("; "));
    const payload = model.toPayload();
    const parsed = parseMapsRegistry(payload);
    assert.equal(parsed.maps.length, 1);
    assert.equal(parsed.maps[0]!.regions.length, 1);
    assert.equal(parsed.maps[0]!.locations[0]!.level, undefined);
    assert.equal(parsed.maps[0]!.locations[0]!.regionId, undefined);
  });

  it("computeClientRegionLevelPreview 正确计算自动推导、显式 regionId 与 level 继承", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "大陆" });
    model.addRegion(map.id, { id: "outer", name: "月野草原", polygon: makeRectPolygon(0, 0, 500, 500), level: 2 });
    model.addRegion(map.id, {
      id: "inner",
      name: "断垣门区",
      parentId: "outer",
      polygon: makeRectPolygon(100, 100, 200, 200),
      level: 5,
    });

    // 坐标自动推导命中内层区域，继承 Lv.5
    const autoLoc = model.addLocation(map.id, { id: "l1", name: "哨站", x: 150, y: 150 })!;
    const p1 = computeClientRegionLevelPreview(map, autoLoc);
    assert.equal(p1.level, 5);
    assert.equal(p1.inherited, true);
    assert.equal(p1.source, "inherited");
    assert.equal(p1.chainText, "月野草原 › 断垣门区");

    // 独立 level 覆盖继承值
    const explicitLevelLoc = model.addLocation(map.id, { id: "l2", name: "遗迹", x: 150, y: 150, level: 9 })!;
    const p2 = computeClientRegionLevelPreview(map, explicitLevelLoc);
    assert.equal(p2.level, 9);
    assert.equal(p2.inherited, false);
    assert.equal(p2.source, "explicit");
    assert.equal(p2.chainText, "月野草原 › 断垣门区");

    // 显式指定外层 regionId 优先于坐标推导
    const explicitRegionLoc = model.addLocation(map.id, {
      id: "l3",
      name: "边哨",
      x: 150,
      y: 150,
      regionId: "outer",
    })!;
    const p3 = computeClientRegionLevelPreview(map, explicitRegionLoc);
    assert.equal(p3.level, 2);
    assert.equal(p3.chainText, "月野草原");

    // 区域外无 level
    const outsideLoc = model.addLocation(map.id, { id: "l4", name: "孤岛", x: 900, y: 900 })!;
    const p4 = computeClientRegionLevelPreview(map, outsideLoc);
    assert.equal(p4.level, null);
    assert.equal(p4.source, "none");
  });

  it("道路 CRUD、选择与顶点移动工作正常", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "大陆", routingMode: "road" });
    const r1 = model.addRoad({
      name: "官道",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      bidirectional: false,
      level: 2,
      speedFactor: 1.5,
      segmentFactors: [1.2, 0.8],
      passable: true,
      passableWhen: "world.gate_open == true",
      requiredAbilities: ["ride"],
      levelRules: [{ when: "world.night == true", level: 5 }],
      speedFactorRules: [{ when: "world.rain == true", speedFactor: 0.7 }],
      tags: [{ name: "地理", level: 1 }],
      description: "主干道",
    })!;
    assert.equal(r1.id, "road_1");
    assert.equal(r1.bidirectional, false);
    model.selectRoad(r1.id);
    assert.deepEqual(model.getSelectedEntity(), { kind: "road", id: r1.id });
    assert.equal(model.getSelectedRoad()?.name, "官道");

    assert.equal(model.moveRoadVertex(map.id, r1.id, 1, 120.345, 50.678), true);
    assert.deepEqual(r1.points[1], { x: 120.35, y: 50.68 });

    assert.equal(model.updateRoad(r1.id, { id: "king_road", name: "王者大道" }), true);
    assert.equal(model.getSelectedEntity()?.id, "king_road");
    assert.equal(model.getSelectedRoad()?.name, "王者大道");

    assert.equal(model.deleteRoad("king_road"), true);
    assert.equal(model.getSelectedRoad(), null);
    assert.equal(map.roads.length, 0);
  });

  it("validate 校验道路 ID 唯一、顶点数、segmentFactors、动态规则与所需能力", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "测试图", encounterDistance: -5 });
    model.addRoad(map.id, {
      id: "dup_road",
      name: "坏路1",
      points: [{ x: 0, y: 0 }],
      speedFactor: 0,
      levelRules: [{ when: "", level: Number.NaN }],
      speedFactorRules: [{ when: "ok == true", speedFactor: -1 }],
      requiredAbilities: [""],
    });
    const badRoad2 = model.addRoad(map.id, {
      id: "road_2",
      name: "坏路2",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
      ],
      segmentFactors: [1.5],
    })!;
    model.updateRoad(map.id, badRoad2.id, { id: "dup_road" });

    const res = model.validate();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("encounterDistance")), `missing encounterDistance: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("道路 ID 重复")), `missing dup road: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("至少需要 2 个顶点")), `missing road points: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("segmentFactors 长度")), `missing segmentFactors len: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("speedFactor 必须为正有限数")), `missing speedFactor: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("levelRules 条件不能为空")), `missing levelRules when: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("levelRules 的 level 必须为有限数")), `missing levelRules val: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("speedFactorRules 的 speedFactor")), `missing speedFactorRules: ${res.errors}`);
    assert.ok(res.errors.some((e) => e.includes("requiredAbilities 不能为空")), `missing requiredAbilities: ${res.errors}`);
  });

  it("地图层级 getDescendantMapIds 防成环与父子关系/重复认领校验及联动清理", () => {
    const model = createMapsModel();
    const world = model.addMap({ id: "world", name: "世界图", kind: "world" });
    model.addLocation(world.id, { id: "city_gate", name: "王城", x: 100, y: 100 });
    const city = model.addMap({
      id: "city",
      name: "王城图",
      kind: "submap",
      parentMapId: "world",
      parentLocationId: "city_gate",
    });
    model.addLocation(city.id, { id: "tavern", name: "酒馆", x: 50, y: 50 });
    const scene = model.addMap({
      id: "scene",
      name: "酒馆室内",
      kind: "scene",
      parentMapId: "city",
      parentLocationId: "tavern",
    });

    assert.deepEqual([...getDescendantMapIds(model.getMaps(), "world")].sort(), ["city", "scene", "world"]);
    assert.deepEqual([...getDescendantMapIds(model.getMaps(), "city")].sort(), ["city", "scene"]);
    assert.equal(model.validate().ok, true);

    // 重命名父地图/父地点联动更新子引用
    model.updateMap("world", { id: "world_v2" });
    assert.equal(city.parentMapId, "world_v2");
    model.updateLocation("world_v2", "city_gate", { id: "capital_gate" });
    assert.equal(city.parentLocationId, "capital_gate");
    assert.equal(model.validate().ok, true);

    // 重复认领同一父地点 + 未成对 + 循环引用校验
    const dupChild = model.addMap({
      id: "dup_child",
      name: "重复子图",
      parentMapId: "world_v2",
      parentLocationId: "capital_gate",
    });
    const unpaired = model.addMap({ id: "unpaired", name: "单边", parentMapId: "world_v2" });
    const res1 = model.validate();
    assert.equal(res1.ok, false);
    assert.ok(res1.errors.some((e) => e.includes("重复绑定")), `missing dup slot: ${res1.errors}`);
    assert.ok(res1.errors.some((e) => e.includes("必须同时设置")), `missing unpaired: ${res1.errors}`);

    model.deleteMap(dupChild.id);
    model.deleteMap(unpaired.id);

    // 强制成环
    model.updateMap("world_v2", { parentMapId: scene.id, parentLocationId: "missing_loc" });
    const res2 = model.validate();
    assert.equal(res2.ok, false);
    assert.ok(res2.errors.some((e) => e.includes("不存在")), `missing parent loc error: ${res2.errors}`);

    model.addLocation(scene.id, { id: "portal", name: "传送门", x: 10, y: 10 });
    model.updateMap("world_v2", { parentMapId: scene.id, parentLocationId: "portal" });
    const res3 = model.validate();
    assert.equal(res3.ok, false);
    assert.ok(res3.errors.some((e) => e.includes("循环引用")), `missing map cycle: ${res3.errors}`);

    // 删除父地点自动解除子图挂载
    model.deleteLocation(city.id, "tavern");
    assert.equal(scene.parentMapId, null);
    assert.equal(scene.parentLocationId, null);
  });

  it("旅途全局配置 travel 更新、校验、脏态跟踪与严格 serialize() 往返通过 parseMapsRegistry", () => {
    const model = createMapsModel();
    assert.deepEqual(model.getTravelConfig(), DEFAULT_TRAVEL_CONFIG);
    assert.equal(model.serialize().travel, undefined);

    model.updateTravelConfig({
      speedExpr: "1 + 0.5",
      baseSpeed: 2,
      groupSpeedMode: "avg",
      roadSnapMaxDistance: 30,
      peacefulWake: { enabled: true, probability: 0.25, maxWakesPerTrip: 3 },
    });
    assert.equal(model.isDirty(), true);

    const world = model.addMap({
      id: "world",
      name: "主世界",
      kind: "world",
      routingMode: "road",
      encounterDistance: 40,
    });
    model.addRegion(world.id, {
      id: "forest",
      name: "密林",
      polygon: makeRectPolygon(0, 0, 500, 500),
      level: 3,
      passable: true,
      passableWhen: "world.safe == true",
      requiredAbilities: ["climb"],
      speedFactor: 0.6,
      levelRules: [{ when: "world.night == true", level: 6 }],
      speedFactorRules: [{ when: "world.rain == true", speedFactor: 0.4 }],
    });
    model.addLocation(world.id, {
      id: "camp",
      name: "营地",
      x: 100,
      y: 100,
      passable: false,
      requiredAbilities: ["fly"],
      speedFactor: 1.1,
      levelRules: [{ when: "world.boss_dead == true", level: 1 }],
      speedFactorRules: [{ when: "world.wind == true", speedFactor: 0.9 }],
    });
    model.addRoad(world.id, {
      id: "trail",
      name: "山道",
      points: [
        { x: 10, y: 10 },
        { x: 100, y: 100 },
        { x: 200, y: 80 },
      ],
      bidirectional: false,
      level: 2,
      speedFactor: 1.3,
      segmentFactors: [1.0, 0.8],
      passableWhen: "world.snow == false",
      requiredAbilities: ["hike"],
      levelRules: [{ when: "world.war == true", level: 8 }],
      speedFactorRules: [{ when: "world.mud == true", speedFactor: 0.5 }],
      tags: [{ name: "隐秘", level: 5 }],
      description: "狭窄山道",
    });
    model.addMap({
      id: "camp_sub",
      name: "营地内部",
      kind: "submap",
      parentMapId: "world",
      parentLocationId: "camp",
    });

    const check = model.validate();
    assert.equal(check.ok, true, check.errors.join("; "));

    const payload = model.serialize();
    const parsed = parseMapsRegistry(payload);
    assert.equal(parsed.travel?.baseSpeed, 2);
    assert.equal(parsed.travel?.groupSpeedMode, "avg");
    assert.equal(parsed.travel?.roadSnapMaxDistance, 30);
    assert.equal(parsed.travel?.peacefulWake?.enabled, true);
    assert.equal(parsed.maps[0]!.routingMode, "road");
    assert.equal(parsed.maps[0]!.roads.length, 1);
    assert.equal(parsed.maps[0]!.roads[0]!.bidirectional, false);
    assert.deepEqual(parsed.maps[0]!.roads[0]!.segmentFactors, [1.0, 0.8]);
    assert.equal(parsed.maps[1]!.parentMapId, "world");
    assert.equal(parsed.maps[1]!.parentLocationId, "camp");

    model.markSaved();
    assert.equal(model.isDirty(), false);
    model.updateTravelConfig({
      baseSpeed: 0,
      roadSnapMaxDistance: -1,
      peacefulWake: { probability: 1.5, maxWakesPerTrip: 1.2 },
    });
    const bad = model.validate();
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes("baseSpeed")));
    assert.ok(bad.errors.some((e) => e.includes("roadSnapMaxDistance")));
    assert.ok(bad.errors.some((e) => e.includes("probability")));
    assert.ok(bad.errors.some((e) => e.includes("maxWakesPerTrip")));
    model.reset();
    assert.equal(model.getTravelConfig().baseSpeed, 2);
    assert.equal(model.isDirty(), false);
  });
});

describe("maps-model 区域多边形顶点编辑", () => {
  function setupRegionModel() {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "编辑图", width: 200, height: 100 });
    const region = model.addRegion(map.id, {
      id: "r1",
      name: "中心区",
      polygon: [
        { x: 10, y: 10 },
        { x: 110, y: 10 },
        { x: 110, y: 60 },
        { x: 10, y: 60 },
      ],
      level: 1,
    })!;
    return { model, map, region };
  }

  it("moveRegionVertex 钳制到画布范围、roundCoord、标记脏态并通知监听器", () => {
    const { model, map, region } = setupRegionModel();
    let notifications = 0;
    const unsubscribe = model.subscribe(() => {
      notifications += 1;
    });

    assert.equal(model.moveRegionVertex(map.id, region.id, 1, 150.678, 80.123), true);
    assert.deepEqual(region.polygon[1], { x: 150.68, y: 80.12 });
    assert.equal(notifications, 1);
    assert.equal(model.isDirty(), true);

    assert.equal(model.moveRegionVertex(map.id, region.id, 2, -20, 500), true);
    assert.deepEqual(region.polygon[2], { x: 0, y: 100 });
    assert.equal(notifications, 2);

    assert.equal(model.moveRegionVertex(map.id, region.id, 9, 10, 10), false);
    assert.equal(model.moveRegionVertex(map.id, region.id, -1, 10, 10), false);
    assert.equal(model.moveRegionVertex(map.id, region.id, 0, Number.NaN, 10), false);
    assert.equal(model.moveRegionVertex(map.id, "missing", 0, 10, 10), false);
    assert.equal(notifications, 2);

    unsubscribe();
    assert.equal(model.moveRegionVertex(map.id, region.id, 0, 30, 30), true);
    assert.equal(notifications, 2);
  });

  it("insertRegionVertex 钳制插入下标与坐标并返回新顶点索引", () => {
    const { model, map, region } = setupRegionModel();
    let notifications = 0;
    model.subscribe(() => {
      notifications += 1;
    });

    const inserted = model.insertRegionVertex(map.id, region.id, 1, 60.555, 10);
    assert.equal(inserted, 1);
    assert.equal(region.polygon.length, 5);
    assert.deepEqual(region.polygon[1], { x: 60.56, y: 10 });
    assert.deepEqual(region.polygon[2], { x: 110, y: 10 });

    // 下标越界时钳制到 0 或末尾
    assert.equal(model.insertRegionVertex(map.id, region.id, -5, 5, 70.126), 0);
    assert.deepEqual(region.polygon[0], { x: 5, y: 70.13 });
    assert.equal(model.insertRegionVertex(map.id, region.id, 999, 500, -30), region.polygon.length - 1);
    assert.deepEqual(region.polygon[region.polygon.length - 1], { x: 200, y: 0 });

    assert.equal(model.insertRegionVertex(map.id, region.id, 0, Number.NaN, 1), -1);
    assert.equal(model.insertRegionVertex(map.id, "missing", 0, 1, 1), -1);
    assert.equal(model.insertRegionVertex(map.id, region.id, 0, 1, 1) !== -1, true);
    assert.ok(notifications >= 4);
  });

  it("deleteRegionVertex 正常删点并在仅剩 3 顶点时拒绝", () => {
    const { model, map, region } = setupRegionModel();
    assert.equal(model.deleteRegionVertex(map.id, region.id, 4), false);
    assert.equal(model.deleteRegionVertex(map.id, region.id, -1), false);
    assert.equal(model.deleteRegionVertex(map.id, region.id, 2), true);
    assert.equal(region.polygon.length, 3);
    assert.deepEqual(region.polygon, [
      { x: 10, y: 10 },
      { x: 110, y: 10 },
      { x: 10, y: 60 },
    ]);
    assert.equal(model.deleteRegionVertex(map.id, region.id, 0), false);
    assert.equal(region.polygon.length, 3);
    assert.equal(model.deleteRegionVertex(map.id, "missing", 0), false);
  });

  it("translateRegionPolygon 整体平移并保持形状，贴边时按包围盒整体钳制不变形", () => {
    const { model, map, region } = setupRegionModel();
    assert.equal(model.translateRegionPolygon(map.id, region.id, 20.123, -5), true);
    assert.deepEqual(region.polygon, [
      { x: 30.12, y: 5 },
      { x: 130.12, y: 5 },
      { x: 130.12, y: 55 },
      { x: 30.12, y: 55 },
    ]);
    const widthBefore = region.polygon[1]!.x - region.polygon[0]!.x;
    const heightBefore = region.polygon[3]!.y - region.polygon[0]!.y;

    // 向右下大幅平移：按包围盒整体钳制（x 最多 +69.88，y 最多 +45），全部顶点均匀移动且不出界
    assert.equal(model.translateRegionPolygon(map.id, region.id, 500, 500), true);
    assert.deepEqual(region.polygon, [
      { x: 100, y: 50 },
      { x: 200, y: 50 },
      { x: 200, y: 100 },
      { x: 100, y: 100 },
    ]);
    assert.equal(region.polygon[1]!.x - region.polygon[0]!.x, widthBefore);
    assert.equal(region.polygon[3]!.y - region.polygon[0]!.y, heightBefore);
    for (const pt of region.polygon) {
      assert.ok(pt.x >= 0 && pt.x <= map.width);
      assert.ok(pt.y >= 0 && pt.y <= map.height);
    }

    // 向左上大幅平移：整体钳制到左上角，形状仍保持一致
    assert.equal(model.translateRegionPolygon(map.id, region.id, -999, -999), true);
    assert.deepEqual(region.polygon, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ]);
    assert.equal(region.polygon[1]!.x - region.polygon[0]!.x, widthBefore);
    assert.equal(region.polygon[3]!.y - region.polygon[0]!.y, heightBefore);

    assert.equal(model.translateRegionPolygon(map.id, region.id, Number.NaN, 1), false);
    assert.equal(model.translateRegionPolygon(map.id, "missing", 1, 1), false);
  });
});

describe("maps-model 撤销重做历史栈", () => {
  it("pushHistorySnapshot / undo / redo / canUndo / canRedo 恢复地图数据与选中状态", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "历史图", width: 200, height: 100 });
    const region = model.addRegion(map.id, {
      id: "r1",
      name: "原区域",
      polygon: makeRectPolygon(10, 10, 50, 40),
      level: 1,
    })!;
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), false);
    assert.equal(model.undo(), false);
    assert.equal(model.redo(), false);

    model.selectEntity({ kind: "region", id: region.id });
    model.pushHistorySnapshot("移动顶点前");
    assert.equal(model.canUndo(), true);
    assert.equal(model.canRedo(), false);
    model.moveRegionVertex(map.id, region.id, 0, 40, 30);
    model.pushHistorySnapshot("重命名前");
    model.updateRegion(map.id, region.id, { name: "改名区域" });
    model.selectEntity(null);

    assert.equal(model.undo(), true);
    assert.equal(model.getMap("m1")?.regions[0]?.name, "原区域");
    assert.deepEqual(model.getMap("m1")?.regions[0]?.polygon[0], { x: 40, y: 30 });
    assert.equal(model.canRedo(), true);
    // 第一次撤销恢复到重命名前快照，选中状态还原为区域
    assert.deepEqual(model.getSelectedEntity(), { kind: "region", id: "r1" });

    assert.equal(model.undo(), true);
    assert.deepEqual(model.getMap("m1")?.regions[0]?.polygon[0], { x: 10, y: 10 });
    assert.equal(model.getMap("m1")?.regions[0]?.name, "原区域");
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), true);
    assert.equal(model.undo(), false);

    assert.equal(model.redo(), true);
    assert.deepEqual(model.getMap("m1")?.regions[0]?.polygon[0], { x: 40, y: 30 });
    assert.equal(model.redo(), true);
    assert.equal(model.getMap("m1")?.regions[0]?.name, "改名区域");
    assert.equal(model.getMap("m1")?.regions[0]?.tags?.length ?? 0, 0);
    assert.equal(model.canRedo(), false);
    assert.equal(model.redo(), false);
  });

  it("撤销与基线对比恢复脏态，分支操作清空重做栈", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "脏态图", width: 200, height: 100 });
    const region = model.addRegion(map.id, {
      id: "r1",
      name: "区域",
      polygon: makeRectPolygon(0, 0, 100, 50),
      level: 1,
    })!;
    model.markSaved();
    assert.equal(model.isDirty(), false);

    model.pushHistorySnapshot();
    model.moveRegionVertex(map.id, region.id, 0, 20, 20);
    assert.equal(model.isDirty(), true);
    assert.equal(model.undo(), true);
    assert.equal(model.isDirty(), false);
    assert.equal(model.redo(), true);
    assert.equal(model.isDirty(), true);

    // 撤销后开始新的分支操作：重做栈被清空，新操作只回退到分支起点
    assert.equal(model.undo(), true);
    assert.equal(model.canRedo(), true);
    model.pushHistorySnapshot();
    model.moveRegionVertex(map.id, region.id, 1, 150, 50);
    assert.equal(model.canRedo(), false);
    assert.equal(model.redo(), false);
    assert.equal(model.undo(), true);
    assert.deepEqual(model.getMap("m1")?.regions[0]?.polygon[0], { x: 0, y: 0 });
    assert.equal(model.undo(), false);
  });

  it("撤销重做快照包含路径绑定与旅途配置", () => {
    const model = createMapsModel();
    model.addMap({ id: "m1", name: "配置图", width: 200, height: 100 });
    model.markSaved();
    model.pushHistorySnapshot();
    model.setBindings({ xPath: "location.new_x" });
    model.updateTravelConfig({ baseSpeed: 3 });
    assert.equal(model.getBindings().xPath, "location.new_x");
    assert.equal(model.getTravelConfig().baseSpeed, 3);
    assert.equal(model.undo(), true);
    assert.equal(model.getBindings().xPath, DEFAULT_MAP_BINDINGS.xPath);
    assert.equal(model.getTravelConfig().baseSpeed, 60);
    assert.equal(model.isDirty(), false);
    assert.equal(model.redo(), true);
    assert.equal(model.getBindings().xPath, "location.new_x");
    assert.equal(model.getTravelConfig().baseSpeed, 3);
  });

  it("历史栈容量上限为 50 步，clearHistory / load / reset 清空历史", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "容量图", width: 500, height: 100 });
    const region = model.addRegion(map.id, {
      id: "r1",
      name: "区域",
      polygon: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
        { x: 0, y: 50 },
      ],
      level: 1,
    })!;
    for (let i = 0; i < 60; i += 1) {
      model.pushHistorySnapshot(`第 ${i + 1} 步`);
      model.moveRegionVertex(map.id, region.id, 0, i + 1, 0);
    }
    let undoCount = 0;
    while (model.undo()) undoCount += 1;
    assert.equal(undoCount, 50);
    // 最早的 10 份快照已被淘汰：回到第 11 次操作前的顶点 x=10
    assert.equal(model.getMap("m1")?.regions[0]?.polygon[0]?.x, 10);
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), true);
    assert.equal(model.redo(), true);
    assert.equal(model.getMap("m1")?.regions[0]?.polygon[0]?.x, 11);

    model.clearHistory();
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), false);
    assert.equal(model.undo(), false);

    model.pushHistorySnapshot();
    model.moveRegionVertex(map.id, region.id, 0, 30, 0);
    assert.equal(model.canUndo(), true);
    model.load(model.toPayload());
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), false);

    model.pushHistorySnapshot();
    model.moveRegionVertex(map.id, region.id, 0, 40, 0);
    assert.equal(model.canUndo(), true);
    model.reset();
    assert.equal(model.canUndo(), false);
    assert.equal(model.canRedo(), false);
  });
});

describe("maps-model 标签微调字段归一化、更新与序列化", () => {
  it("load 归一化 labelOffset/labelHidden，toPayload 仅保留显式偏移与 true，且通过后端契约", () => {
    const model = createMapsModel({
      maps: [
        {
          id: "m",
          name: "标签地图",
          width: 1000,
          height: 800,
          regions: [
            {
              id: "r1",
              name: "区域一",
              polygon: makeRectPolygon(0, 0, 400, 300),
              level: 2,
              labelOffset: { x: -12, y: 6 },
              labelHidden: true,
            },
            {
              id: "r2",
              name: "区域二",
              polygon: makeRectPolygon(400, 0, 400, 300),
              level: 2,
              labelHidden: false,
            },
          ],
          roads: [
            {
              id: "rd1",
              name: "道路一",
              points: [
                { x: 10, y: 400 },
                { x: 500, y: 400 },
              ],
              labelOffset: { x: 3, y: -4 },
              labelHidden: true,
            },
          ],
          locations: [
            { id: "l1", name: "地点一", x: 100, y: 100, labelOffset: { x: 8, y: 9 }, labelHidden: true },
            { id: "l2", name: "地点二", x: 200, y: 100, labelHidden: false },
          ],
        },
      ],
    });
    assert.equal(model.isDirty(), false);
    const map = model.getMap("m")!;
    assert.deepEqual(map.regions[0]!.labelOffset, { x: -12, y: 6 });
    assert.equal(map.regions[0]!.labelHidden, true);
    assert.equal(map.regions[1]!.labelOffset, undefined);
    assert.equal(map.regions[1]!.labelHidden, false);
    assert.deepEqual(map.roads[0]!.labelOffset, { x: 3, y: -4 });
    assert.equal(map.roads[0]!.labelHidden, true);
    assert.deepEqual(map.locations[0]!.labelOffset, { x: 8, y: 9 });
    assert.equal(map.locations[0]!.labelHidden, true);
    assert.equal(map.locations[1]!.labelHidden, false);

    const payload = model.toPayload();
    const outMap = payload.maps[0]!;
    assert.deepEqual(outMap.regions[0]!.labelOffset, { x: -12, y: 6 });
    assert.equal(outMap.regions[0]!.labelHidden, true);
    assert.equal("labelOffset" in outMap.regions[1]!, false);
    assert.equal("labelHidden" in outMap.regions[1]!, false);
    assert.deepEqual(outMap.roads![0]!.labelOffset, { x: 3, y: -4 });
    assert.equal(outMap.roads![0]!.labelHidden, true);
    assert.deepEqual(outMap.locations[0]!.labelOffset, { x: 8, y: 9 });
    assert.equal(outMap.locations[0]!.labelHidden, true);
    assert.equal("labelOffset" in outMap.locations[1]!, false);
    assert.equal("labelHidden" in outMap.locations[1]!, false);
    assert.doesNotThrow(() => parseMapsRegistry(payload));
    assert.equal(model.isDirty(), false);
  });

  it("add/update 支持标签字段，传入 null 清除偏移，validate 拦截非法偏移", () => {
    const model = createMapsModel(null);
    const map = model.addMap({ id: "m", name: "M", width: 1000, height: 800 });
    const region = model.addRegion(map.id, {
      id: "r",
      polygon: makeRectPolygon(0, 0, 100, 100),
      level: 1,
      labelOffset: { x: -5, y: 7 },
      labelHidden: true,
    })!;
    assert.deepEqual(region.labelOffset, { x: -5, y: 7 });
    assert.equal(region.labelHidden, true);
    const road = model.addRoad(map.id, {
      id: "rd",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      labelOffset: { x: 1, y: 2 },
    })!;
    assert.deepEqual(road.labelOffset, { x: 1, y: 2 });
    const loc = model.addLocation(map.id, { id: "l", x: 10, y: 10, labelHidden: true })!;
    assert.equal(loc.labelHidden, true);
    assert.equal(loc.labelOffset, undefined);

    assert.equal(model.updateRegion(map.id, region.id, { labelOffset: { x: -20, y: 30 } }), true);
    assert.equal(model.updateRegion(map.id, region.id, { labelHidden: false }), true);
    assert.deepEqual(model.getMap(map.id)!.regions[0]!.labelOffset, { x: -20, y: 30 });
    assert.equal(model.getMap(map.id)!.regions[0]!.labelHidden, false);
    model.updateRegion(map.id, region.id, { labelOffset: null });
    assert.equal(model.getMap(map.id)!.regions[0]!.labelOffset, undefined);
    assert.equal("labelOffset" in model.toPayload().maps[0]!.regions[0]!, false);

    model.updateRoad(map.id, road.id, { labelOffset: { x: 9, y: -8 }, labelHidden: true });
    assert.deepEqual(model.getMap(map.id)!.roads[0]!.labelOffset, { x: 9, y: -8 });
    assert.equal(model.getMap(map.id)!.roads[0]!.labelHidden, true);
    model.updateRoad(map.id, road.id, { labelOffset: null, labelHidden: false });
    assert.equal(model.getMap(map.id)!.roads[0]!.labelOffset, undefined);
    assert.equal("labelOffset" in model.toPayload().maps[0]!.roads![0]!, false);
    assert.equal("labelHidden" in model.toPayload().maps[0]!.roads![0]!, false);

    model.updateLocation(map.id, loc.id, { labelOffset: { x: 4, y: -6 }, labelHidden: false });
    assert.deepEqual(model.getMap(map.id)!.locations[0]!.labelOffset, { x: 4, y: -6 });
    assert.equal(model.getMap(map.id)!.locations[0]!.labelHidden, false);
    model.updateLocation(map.id, loc.id, { labelOffset: null, labelHidden: true });
    assert.equal(model.getMap(map.id)!.locations[0]!.labelOffset, undefined);
    assert.equal(model.getMap(map.id)!.locations[0]!.labelHidden, true);

    // 非法偏移不会进入草稿；若草稿被直接改写为非法值，validate 必须报错
    model.updateRegion(map.id, region.id, { labelOffset: { x: Number.POSITIVE_INFINITY, y: 0 } });
    assert.equal(model.getMap(map.id)!.regions[0]!.labelOffset, undefined);
    assert.equal(model.validate().ok, true);
    model.getMap(map.id)!.regions[0]!.labelOffset = { x: Number.NaN, y: 1 };
    const check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("labelOffset")));
  });
});

describe("比例尺与距离单位纯逻辑辅助", () => {
  it("formatMapDistanceValue 与 formatMapSpeedValue 按单位人性化格式化且无单位保持纯数字", () => {
    assert.equal(formatMapDistanceValue(1420, "m"), "1.42 km");
    assert.equal(formatMapDistanceValue(320, "m"), "320 m");
    assert.equal(formatMapDistanceValue(25.5, "m"), "25.5 m");
    assert.equal(formatMapDistanceValue(0.32, "km"), "320 m");
    assert.equal(formatMapDistanceValue(1.42, "km"), "1.42 km");
    assert.equal(formatMapDistanceValue(75, null), "75");
    assert.equal(formatMapDistanceValue(123.4, undefined), "123.4");

    assert.equal(formatMapSpeedValue(75, "m"), "75 m/min");
    assert.equal(formatMapSpeedValue(1500, "m"), "1.5 km/min");
    assert.equal(formatMapSpeedValue(1.5, "km"), "1.5 km/min");
    assert.equal(formatMapSpeedValue(5, null), "5");
    assert.equal(formatMapSpeedValue(12.5, undefined), "12.5");
  });

  it("calibrateScaleFromTwoPoints 由两点像素距离与现实距离反算比例尺，非法输入返回 null", () => {
    assert.deepEqual(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 3, y: 4 }, 1000, "m"), {
      unitsPerPixel: 200,
      unit: "m",
    });
    const kmScale = calibrateScaleFromTwoPoints({ x: 10, y: 10 }, { x: 10, y: 110 }, 2, "km");
    assert.ok(kmScale !== null);
    assert.equal(kmScale!.unit, "km");
    assert.ok(Math.abs(kmScale!.unitsPerPixel - 0.02) < 1e-12);

    assert.equal(calibrateScaleFromTwoPoints({ x: 5, y: 5 }, { x: 5, y: 5 }, 100, "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, -5, "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, Number.NaN, "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, Number.POSITIVE_INFINITY, "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 100, "yards" as "m"), null);
    assert.equal(calibrateScaleFromTwoPoints({ x: Number.NaN, y: 0 }, { x: 10, y: 0 }, 100, "m"), null);

    const cmScale = calibrateScaleFromTwoPoints({ x: 0, y: 0 }, { x: 0, y: 50 }, 100, "cm");
    assert.deepEqual(cmScale, { unitsPerPixel: 2, unit: "cm" });
  });

  it("computeScaleBarSpec 在目标屏幕像素范围内挑选 1/2/5 × 10^n 整刻度", () => {
    assert.equal(computeScaleBarSpec(null), null);
    assert.equal(computeScaleBarSpec({ unitsPerPixel: 0, unit: "m" }), null);
    assert.equal(computeScaleBarSpec({ unitsPerPixel: -1, unit: "m" }), null);
    assert.equal(computeScaleBarSpec({ unitsPerPixel: 1, unit: "yards" as "m" }), null);

    const city = computeScaleBarSpec({ unitsPerPixel: 2.5, unit: "m" });
    assert.ok(city !== null);
    assert.equal(city!.meters, 200);
    assert.equal(city!.label, "200 m");
    assert.equal(city!.barPx, 80);
    assert.ok(city!.barPx >= 70 && city!.barPx <= 150);

    const academy = computeScaleBarSpec({ unitsPerPixel: 0.6, unit: "m" });
    assert.ok(academy !== null);
    assert.equal(academy!.meters, 50);
    assert.equal(academy!.label, "50 m");
    assert.ok(Math.abs(academy!.barPx - 50 / 0.6) < 1e-9);
    assert.ok(academy!.barPx >= 70 && academy!.barPx <= 150);

    const kmSmall = computeScaleBarSpec({ unitsPerPixel: 0.001, unit: "km" });
    assert.ok(kmSmall !== null);
    assert.equal(kmSmall!.meters, 100);
    assert.equal(kmSmall!.label, "100 m");
    assert.equal(kmSmall!.barPx, 100);

    const kmLarge = computeScaleBarSpec({ unitsPerPixel: 0.01, unit: "km" });
    assert.ok(kmLarge !== null);
    assert.equal(kmLarge!.meters, 1000);
    assert.equal(kmLarge!.label, "1 km");
    assert.equal(kmLarge!.barPx, 100);

    const huge = computeScaleBarSpec({ unitsPerPixel: 1000, unit: "m" });
    assert.ok(huge !== null);
    assert.equal(huge!.meters, 100000);
    assert.equal(huge!.label, "100 km");
    assert.equal(huge!.barPx, 100);

    // 视图缩放：屏幕像素/地图像素 = 2 时，对应现实刻度减半、屏幕宽度仍落于目标范围
    const zoomed = computeScaleBarSpec({ unitsPerPixel: 2.5, unit: "m" }, { viewZoom: 2 });
    assert.ok(zoomed !== null);
    assert.equal(zoomed!.meters, 100);
    assert.equal(zoomed!.label, "100 m");
    assert.equal(zoomed!.barPx, 80);

    // 自定义像素范围
    const custom = computeScaleBarSpec({ unitsPerPixel: 1, unit: "m" }, { minPx: 40, maxPx: 80 });
    assert.ok(custom !== null);
    assert.equal(custom!.meters, 50);
    assert.equal(custom!.label, "50 m");
    assert.equal(custom!.barPx, 50);
  });
});

describe("maps-model 比例尺与 distanceUnit 往返序列化", () => {
  it("保留并归一化 map.scale 与 travel.distanceUnit，updateMap(null) 清除比例尺，并拦截非法配置", () => {
    const model = createMapsModel();
    model.updateTravelConfig({ distanceUnit: "m", baseSpeed: 75 });
    const city = model.addMap({
      id: "anduria_city",
      name: "安都瑞尔王都",
      encounterDistance: 80,
    });
    model.updateMap(city.id, { scale: { unitsPerPixel: 2.5, unit: "m" } });
    const academy = model.addMap({
      id: "royal_academy",
      name: "皇家学府",
      scale: { unitsPerPixel: 0.6, unit: "km" },
    });
    assert.deepEqual(model.getMap(city.id)!.scale, { unitsPerPixel: 2.5, unit: "m" });
    assert.deepEqual(model.getMap(academy.id)!.scale, { unitsPerPixel: 0.6, unit: "km" });
    assert.equal(model.getTravelConfig().distanceUnit, "m");
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));

    const payload = model.serialize();
    assert.equal(payload.travel?.distanceUnit, "m");
    assert.deepEqual(payload.maps[0]!.scale, { unitsPerPixel: 2.5, unit: "m" });
    assert.deepEqual(payload.maps[1]!.scale, { unitsPerPixel: 0.6, unit: "km" });
    const parsed = parseMapsRegistry(payload);
    assert.equal(parsed.travel?.distanceUnit, "m");
    assert.deepEqual(parsed.maps[0]!.scale, { unitsPerPixel: 2.5, unit: "m" });
    assert.deepEqual(parsed.maps[1]!.scale, { unitsPerPixel: 0.6, unit: "km" });

    // load 往返保持
    const restored = createMapsModel(payload);
    assert.equal(restored.getTravelConfig().distanceUnit, "m");
    assert.deepEqual(restored.getMap("royal_academy")!.scale, { unitsPerPixel: 0.6, unit: "km" });
    assert.equal(restored.isDirty(), false);

    // 清除比例尺与单位后序列化不再输出可选字段
    model.updateMap(city.id, { scale: null });
    assert.equal(model.getMap(city.id)!.scale, null);
    model.updateTravelConfig({ distanceUnit: null });
    assert.equal(model.getTravelConfig().distanceUnit, null);
    const cleared = model.serialize();
    assert.equal(cleared.travel?.distanceUnit, undefined);
    assert.equal(cleared.maps[0]!.scale, undefined);
    assert.doesNotThrow(() => parseMapsRegistry(cleared));

    // 非法比例尺与单位由 validate 拦截
    model.updateMap(city.id, { scale: { unitsPerPixel: 0, unit: "m" } });
    const badZero = model.validate();
    assert.equal(badZero.ok, false);
    assert.ok(badZero.errors.some((e) => e.includes("unitsPerPixel")), badZero.errors.join("; "));
    model.updateMap(city.id, { scale: { unitsPerPixel: 1, unit: "yards" as "m" } });
    const badUnit = model.validate();
    assert.equal(badUnit.ok, false);
    assert.ok(badUnit.errors.some((e) => e.includes("unit")), badUnit.errors.join("; "));
    // cm 现在是合法比例尺单位
    model.updateMap(city.id, { scale: { unitsPerPixel: 0.5, unit: "cm" } });
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));
    model.updateMap(city.id, { scale: { unitsPerPixel: 1, unit: "m" } });
    model.updateTravelConfig({ distanceUnit: "yards" as "m" });
    const badTravelUnit = model.validate();
    assert.equal(badTravelUnit.ok, false);
    assert.ok(badTravelUnit.errors.some((e) => e.includes("distanceUnit")), badTravelUnit.errors.join("; "));
  });
});

describe("map-viewer 极简 DOM 桩测试", () => {
  it("sortRegionsByDepth 按 depth 升序排列", () => {
    const sorted = sortRegionsByDepth([
      { id: "c", depth: 2 },
      { id: "a", depth: 0 },
      { id: "b", depth: 1 },
    ]);
    assert.deepEqual(
      sorted.map((r: { id: string }) => r.id),
      ["a", "b", "c"],
    );
  });

  it("未启用地图时显示空态提示", async () => {
    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async () => ({ enabled: false, maps: [], bindings: DEFAULT_MAP_BINDINGS, mode: "realistic", baseRevision: 1 }),
    });
    await view.load("realistic");
    const text = collectText(view.root);
    assert.match(text, /当前世界包未配置坐标地图/);
    assert.equal(view.getState().enabled, false);
    view.dispose();
  });

  it("有图时渲染区域、地点、主控高亮角色，并支持切换模式重新拉取", async () => {
    const seenModes: string[] = [];
    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => {
        seenModes.push(mode);
        return {
          enabled: true,
          mode,
          baseRevision: 3,
          bindings: DEFAULT_MAP_BINDINGS,
          maps: [
            {
              id: "m1",
              name: "月野",
              width: 1000,
              height: 800,
              background: null,
              backgroundUrl: null,
              regions: [
                { id: "inner", name: "内城", parentId: "outer", polygon: makeRectPolygon(100, 100, 200, 200), level: 4, depth: 1 },
                { id: "outer", name: "大草原", parentId: null, polygon: makeRectPolygon(0, 0, 800, 600), level: 2, depth: 0 },
              ],
              locations: [
                { id: "loc1", name: "酒馆", x: 150, y: 150, regionId: "inner", effectiveLevel: 4, regionChain: [{ id: "outer", name: "大草原", level: 2, depth: 0 }, { id: "inner", name: "内城", level: 4, depth: 1 }] },
              ],
              characters:
                mode === "omniscient"
                  ? [
                      { cid: "C0", name: "主角", isPlayer: true, x: 150, y: 150, source: "coordinates", region: "内城", level: 4, effectiveLevel: 4, regionChain: [], locationName: "酒馆" },
                      { cid: "C1", name: "暗影", isPlayer: false, x: 400, y: 300, source: "coordinates", region: "大草原", level: 2, effectiveLevel: 2, regionChain: [], locationName: "草丛" },
                    ]
                  : [
                      { cid: "C0", name: "主角", isPlayer: true, x: 150, y: 150, source: "coordinates", region: "内城", level: 4, effectiveLevel: 4, regionChain: [], locationName: "酒馆" },
                    ],
            },
          ],
        };
      },
    });

    await view.load("realistic");
    const regionNodes = collectNodes(view.root, (n) => n.classList.contains("map-canvas__region"));
    assert.deepEqual(
      regionNodes.map((n) => n.getAttribute("data-region-id")),
      ["outer", "inner"],
    );
    let charNodes = collectNodes(view.root, (n) => n.classList.contains("map-viewer__char"));
    assert.equal(charNodes.length, 1);
    assert.equal(charNodes[0]!.classList.contains("is-player"), true);

    await view.setMode("omniscient");
    charNodes = collectNodes(view.root, (n) => n.classList.contains("map-viewer__char"));
    assert.equal(charNodes.length, 2);
    assert.deepEqual(seenModes, ["realistic", "omniscient"]);
    view.dispose();
  });

  it("渲染道路（含单向箭头与禁行虚线）、在途轨迹、父子图跳转与路线预览成功/失败", async () => {
    const previewCalls: unknown[] = [];
    let nextPreviewResult: unknown = {
      ok: true,
      mapId: "world",
      totalDistance: 250,
      speed: 5,
      travelMinutes: 50,
      segments: [
        { from: { x: 100, y: 100 }, to: { x: 200, y: 100 }, roadId: "r_oneway" },
        { from: { x: 200, y: 100 }, to: { x: 300, y: 200 }, roadId: null },
      ],
      usedRoadIds: ["r_oneway"],
    };

    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => ({
        enabled: true,
        mode,
        clock: 120,
        travelConfig: null,
        bindings: DEFAULT_MAP_BINDINGS,
        maps: [
          {
            id: "world",
            name: "世界图",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            kind: "world",
            routingMode: "road",
            encounterDistance: 30,
            regions: [
              {
                id: "reg_1",
                name: "平原",
                parentId: null,
                polygon: makeRectPolygon(0, 0, 800, 600),
                level: 1,
                effectiveLevel: 2,
                depth: 0,
                passable: true,
                requiredAbilities: [],
                speedFactor: 1,
              },
            ],
            roads: [
              {
                id: "r_oneway",
                name: "单行道",
                points: [
                  { x: 100, y: 100 },
                  { x: 300, y: 100 },
                ],
                bidirectional: false,
                effectiveLevel: 2,
                speedFactor: 1.5,
                passable: true,
                requiredAbilities: [],
                description: "只能向东行",
              },
              {
                id: "r_blocked",
                name: "断桥",
                points: [
                  { x: 100, y: 300 },
                  { x: 300, y: 300 },
                ],
                bidirectional: true,
                effectiveLevel: null,
                speedFactor: 1,
                passable: false,
                requiredAbilities: ["fly"],
              },
            ],
            locations: [
              {
                id: "loc_city",
                name: "主城",
                x: 300,
                y: 200,
                regionId: "reg_1",
                effectiveLevel: 2,
                regionChain: [],
                passable: true,
                requiredAbilities: [],
                speedFactor: 1,
                childMapId: "sub_city",
              },
            ],
            characters: [
              {
                cid: "C0",
                name: "主角",
                isPlayer: true,
                x: 150,
                y: 100,
                source: "coordinates",
                region: "平原",
                level: 2,
                effectiveLevel: 2,
                regionChain: [],
                locationName: "途中",
                travel: {
                  startedAt: 100,
                  arriveAt: 150,
                  progress: 0.4,
                  destinationName: "主城",
                  destinationX: 300,
                  destinationY: 200,
                  segments: [
                    { from: { x: 100, y: 100 }, to: { x: 300, y: 100 }, roadId: "r_oneway" },
                    { from: { x: 300, y: 100 }, to: { x: 300, y: 200 }, roadId: null },
                  ],
                },
              },
            ],
          },
          {
            id: "sub_city",
            name: "主城内部",
            width: 600,
            height: 600,
            background: null,
            backgroundUrl: null,
            kind: "submap",
            parentMapId: "world",
            parentLocationId: "loc_city",
            routingMode: "straight",
            encounterDistance: null,
            regions: [],
            roads: [],
            locations: [],
            characters: [],
          },
        ],
      }),
      previewRoute: async (body: unknown) => {
        previewCalls.push(body);
        return nextPreviewResult;
      },
    });

    await view.load("realistic");

    // 混合寻路徽章、单向箭头与禁行道路样式
    assert.match(collectText(view.root), /混合寻路/);
    const roadNodes = collectNodes(view.root, (n) => n.classList.contains("map-viewer__road"));
    assert.equal(roadNodes.length, 2);
    const oneWay = roadNodes.find((n) => n.getAttribute("data-road-id") === "r_oneway")!;
    assert.equal(oneWay.classList.contains("is-oneway"), true);
    assert.equal(collectNodes(oneWay, (n) => n.classList.contains("map-viewer__road-arrow")).length, 1);
    const blocked = roadNodes.find((n) => n.getAttribute("data-road-id") === "r_blocked")!;
    assert.equal(blocked.classList.contains("is-impassable"), true);

    // 活跃旅途轨迹与目的地标记
    const travelLines = collectNodes(view.root, (n) => n.classList.contains("map-viewer__travel-line"));
    assert.equal(travelLines.length, 1);
    assert.equal(travelLines[0]!.getAttribute("data-travel-cid"), "C0");
    const travelDests = collectNodes(view.root, (n) => n.classList.contains("map-viewer__travel-dest"));
    assert.equal(travelDests.length, 1);

    // 选中角色显示旅途进度与剩余时间
    view.selectItem({ kind: "character", id: "C0" });
    const charInfoText = collectText(view.root);
    assert.match(charInfoText, /旅途中：前往 主城/);
    assert.match(charInfoText, /进度 40%/);
    assert.match(charInfoText, /预计 T=150/);
    assert.match(charInfoText, /剩余 30 分钟/);

    // 选中地点显示预览路线与进入子地图按钮
    view.selectItem({ kind: "location", id: "loc_city" });
    const previewBtn = collectNodes(view.root, (n) => n.tagName === "button" && collectText(n).includes("预览路线"))[0]!;
    assert.ok(previewBtn);
    previewBtn.onclick?.();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(previewCalls.length, 1);
    assert.match(collectText(view.root), /路线预览：距离 250 · 速度 5 · 预计耗时 50 分钟/);
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-viewer__preview-line")).length, 1);

    // 路线预览失败显示不可通行原因
    nextPreviewResult = { ok: false, reason: "缺少能力 fly" };
    await view.previewTo({ targetLocationId: "loc_city" });
    assert.match(collectText(view.root), /无法通行：缺少能力 fly/);

    // 进入子地图 & 返回上级
    view.selectItem({ kind: "location", id: "loc_city" });
    const enterBtn = collectNodes(view.root, (n) => n.tagName === "button" && collectText(n).includes("进入子地图 →"))[0]!;
    assert.ok(enterBtn);
    enterBtn.onclick?.();
    assert.equal(view.getState().selectedMapId, "sub_city");
    const backBtn = collectNodes(view.root, (n) => n.classList.contains("map-viewer__parent-btn"))[0]!;
    assert.equal(backBtn.hidden, false);
    backBtn.onclick?.();
    assert.equal(view.getState().selectedMapId, "world");

    view.dispose();
  });

  it("渲染动态比例尺标尺（随地图 scale 显示/隐藏）并按 distanceUnit 格式化路线预览", async () => {
    const scaledView = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => ({
        enabled: true,
        mode,
        clock: 0,
        travelConfig: { distanceUnit: "m", baseSpeed: 75, groupSpeedMode: "min" },
        bindings: DEFAULT_MAP_BINDINGS,
        maps: [
          {
            id: "city",
            name: "王都",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            routingMode: "straight",
            encounterDistance: 80,
            scale: { unitsPerPixel: 2.5, unit: "m" },
            travelDistanceUnit: "m",
            regions: [],
            roads: [],
            locations: [{ id: "loc_gate", name: "城门", x: 500, y: 400, regionId: null, effectiveLevel: null, regionChain: [], passable: true, requiredAbilities: [], speedFactor: 1, childMapId: null }],
            characters: [],
          },
          {
            id: "plain",
            name: "无比例尺图",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            routingMode: "straight",
            encounterDistance: null,
            scale: null,
            travelDistanceUnit: null,
            regions: [],
            roads: [],
            locations: [],
            characters: [],
          },
        ],
      }),
      previewRoute: async () => ({
        ok: true,
        mapId: "city",
        totalDistance: 1420,
        distanceUnit: "m",
        rawPixelDistance: 568,
        speed: 75,
        travelMinutes: 19,
        segments: [{ from: { x: 100, y: 100 }, to: { x: 668, y: 100 }, roadId: null }],
        usedRoadIds: [],
      }),
    });

    await scaledView.load("realistic");
    let barNodes = collectNodes(scaledView.root, (n) => n.classList.contains("map-scale-bar"));
    assert.equal(barNodes.length, 1);
    assert.equal(barNodes[0]!.hidden, false);
    assert.match(collectText(barNodes[0]!), /200 m/);
    const barLine = collectNodes(barNodes[0]!, (n) => n.classList.contains("map-scale-bar__line"))[0]!;
    assert.equal(barLine.getAttribute("style"), "width:80px");

    await scaledView.previewTo({ targetLocationId: "loc_gate" });
    assert.match(
      collectText(scaledView.root),
      /路线预览：距离 1\.42 km · 速度 75 m\/min · 预计耗时 19 分钟/,
    );

    // 切到无比例尺地图后标尺隐藏
    scaledView.selectMap("plain");
    barNodes = collectNodes(scaledView.root, (n) => n.classList.contains("map-scale-bar"));
    assert.equal(barNodes.length, 1);
    assert.equal(barNodes[0]!.hidden, true);
    scaledView.dispose();
  });

  it("图层开关、标签按层级渲染与悬停浮现道路名、缩放控制及拖拽阈值", async () => {
    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => ({
        enabled: true,
        mode,
        clock: 0,
        bindings: DEFAULT_MAP_BINDINGS,
        maps: [
          {
            id: "labels",
            name: "标签测试图",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            routingMode: "road",
            scale: { unitsPerPixel: 2.5, unit: "m" },
            regions: [
              {
                id: "outer",
                name: "大区域",
                parentId: null,
                polygon: makeRectPolygon(0, 0, 800, 600),
                level: 1,
                depth: 0,
                labelOffset: { x: 0, y: 0 },
              },
              {
                id: "inner",
                name: "内城",
                parentId: "outer",
                polygon: makeRectPolygon(100, 100, 200, 200),
                level: 4,
                depth: 1,
                labelHidden: true,
              },
            ],
            roads: [
              {
                id: "r1",
                name: "主干道",
                points: [
                  { x: 100, y: 500 },
                  { x: 600, y: 500 },
                ],
                bidirectional: true,
                effectiveLevel: null,
                speedFactor: 1,
                passable: true,
                requiredAbilities: [],
                labelHidden: false,
              },
            ],
            locations: [
              {
                id: "loc1",
                name: "酒馆",
                x: 150,
                y: 150,
                regionId: "inner",
                effectiveLevel: 4,
                regionChain: [],
                passable: true,
                requiredAbilities: [],
                speedFactor: 1,
                childMapId: null,
              },
            ],
            characters: [
              {
                cid: "C0",
                name: "主角",
                isPlayer: true,
                x: 150,
                y: 150,
                source: "coordinates",
                region: "内城",
                level: 4,
                effectiveLevel: 4,
                regionChain: [],
                locationName: "酒馆",
              },
            ],
          },
          {
            id: "other",
            name: "另一张图",
            width: 600,
            height: 600,
            background: null,
            backgroundUrl: null,
            routingMode: "straight",
            regions: [],
            roads: [],
            locations: [],
            characters: [],
          },
        ],
      }),
    });

    await view.load("realistic");

    // 父区域水印、地点、角色与隐藏的叶区域
    const labelNode = (cls: string) => collectNodes(view.root, (n) => n.classList.contains(cls));
    assert.equal(labelNode("map-label-parent-region").length, 1);
    assert.equal(labelNode("map-label-leaf-region").length, 0, "labelHidden 叶区域默认隐藏");
    assert.equal(labelNode("map-label-location").length, 1);
    assert.equal(labelNode("map-label-character").length, 1);
    assert.equal(labelNode("map-canvas__loc-label").length, 0, "旧静态标签不再单独渲染");
    assert.equal(labelNode("map-canvas__region-label").length, 0);
    // 标签带 <title> 完整名称与胶囊标记
    const locLabel = labelNode("map-label-location")[0]!;
    assert.equal(collectNodes(locLabel, (n) => n.tagName === "title").length, 1);
    assert.match(collectText(locLabel), /酒馆/);
    assert.equal(collectNodes(locLabel, (n) => n.classList.contains("map-label__pill")).length, 1);
    assert.equal(collectNodes(labelNode("map-label-character")[0]!, (n) => n.classList.contains("map-label__pill")).length, 1);

    // 道路名默认关闭，悬停道路时完整浮现，离开后隐藏
    assert.equal(labelNode("map-label-road").length, 0);
    const roadNode = labelNode("map-viewer__road")[0]!;
    roadNode.dispatch("pointerenter");
    let roadLabels = labelNode("map-label-road");
    assert.equal(roadLabels.length, 1);
    assert.match(collectText(roadLabels[0]!), /主干道/);
    assert.equal(roadLabels[0]!.classList.contains("map-label-highlighted"), true);
    roadNode.dispatch("pointerleave");
    assert.equal(labelNode("map-label-road").length, 0);

    // 打开图层面板并切换道路名称 / 区域边界
    let layerBtn = labelNode("map-layer-toggle")[0]!;
    layerBtn.onclick?.();
    let popover = labelNode("map-layer-popover")[0]!;
    assert.equal(popover.hidden, false);
    assert.equal(
      collectNodes(popover, (n) => n.getAttribute("data-layer") !== undefined).length,
      9,
    );
    let roadNameChk = collectNodes(popover, (n) => n.getAttribute("data-layer") === "roadLabels")[0]!;
    roadNameChk.checked = true;
    roadNameChk.onchange?.();
    roadLabels = labelNode("map-label-road");
    assert.equal(roadLabels.length, 1);
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-layer-popover"))[0]!.hidden, false);

    popover = labelNode("map-layer-popover")[0]!;
    const boundsChk = collectNodes(popover, (n) => n.getAttribute("data-layer") === "regionBounds")[0]!;
    boundsChk.checked = false;
    boundsChk.onchange?.();
    assert.equal(labelNode("map-canvas__region").length, 0);
    // 区域标签不受边界隐藏影响
    assert.equal(labelNode("map-label-parent-region").length, 1);
    popover = labelNode("map-layer-popover")[0]!;
    const boundsChk2 = collectNodes(popover, (n) => n.getAttribute("data-layer") === "regionBounds")[0]!;
    boundsChk2.checked = true;
    boundsChk2.onchange?.();
    assert.equal(labelNode("map-canvas__region").length, 2);

    // 选中/悬停被 labelHidden 隐藏的叶区域时强制显示完整标签
    view.selectItem({ kind: "region", id: "inner" });
    assert.equal(labelNode("map-label-leaf-region").length, 1);
    assert.match(collectText(labelNode("map-label-leaf-region")[0]!), /内城/);
    assert.equal(view.getState().layerVisibility.roadLabels, true);

    // 缩放条：+ 放大到 125%，比例尺随视口缩放动态刷新，重置回 100%
    let plusBtn = labelNode("map-zoom-bar__plus")[0]!;
    plusBtn.onclick?.();
    assert.equal(view.getViewport()!.zoom, 1.25);
    assert.ok(Math.abs(view.getState().viewport!.zoom - 1.25) < 1e-9);
    let svg = labelNode("map-viewer__svg")[0]!;
    assert.notEqual(svg.getAttribute("viewBox"), "0 0 1000 800");
    let bar = labelNode("map-scale-bar")[0]!;
    let barLine = collectNodes(bar, (n) => n.classList.contains("map-scale-bar__line"))[0]!;
    assert.equal(barLine.getAttribute("style"), "width:100px");
    const resetBtn = labelNode("map-zoom-bar__reset")[0]!;
    assert.match(collectText(resetBtn), /125%/);
    resetBtn.onclick?.();
    assert.equal(view.getViewport()!.zoom, 1);
    assert.equal(view.getViewport()!.panX, 0);
    svg = labelNode("map-viewer__svg")[0]!;
    assert.equal(svg.getAttribute("viewBox"), "0 0 1000 800");
    bar = labelNode("map-scale-bar")[0]!;
    barLine = collectNodes(bar, (n) => n.classList.contains("map-scale-bar__line"))[0]!;
    assert.equal(barLine.getAttribute("style"), "width:80px");

    // 滚轮以鼠标位置为锚点缩放
    svg = labelNode("map-viewer__svg")[0]!;
    svg.dispatch("wheel", { deltaY: -200, clientX: 500, clientY: 400, preventDefault() {} });
    const afterWheel = view.getViewport()!;
    assert.ok(afterWheel.zoom > 1.3);
    assert.ok(afterWheel.panX > 0 && afterWheel.panY > 0);
    assert.equal(labelNode("map-viewer__svg")[0]!.getAttribute("viewBox") ? true : false, true);

    // 拖拽阈值：<4px 视为点击不移动视口；>=4px 平移并更新 viewBox
    const svgForPan = labelNode("map-viewer__svg")[0]!;
    const beforePan = view.getViewport()!;
    svgForPan.dispatch("pointerdown", { button: 0, clientX: 100, clientY: 100 });
    svgForPan.dispatch("pointermove", { clientX: 102, clientY: 101 });
    svgForPan.dispatch("pointerup", { clientX: 102, clientY: 101 });
    assert.equal(view.getViewport()!.panX, beforePan.panX);
    assert.equal(view.getViewport()!.panY, beforePan.panY);

    svgForPan.dispatch("pointerdown", { button: 0, clientX: 100, clientY: 100 });
    svgForPan.dispatch("pointermove", { clientX: 160, clientY: 100 });
    svgForPan.dispatch("pointerup", { clientX: 160, clientY: 100 });
    const afterPan = view.getViewport()!;
    assert.ok(afterPan.panX < beforePan.panX);
    assert.notEqual(labelNode("map-viewer__svg")[0]!.getAttribute("viewBox"), "0 0 1000 800");

    // 程序化切图重置视口
    view.setLayerVisibility({ roadLabels: false });
    assert.deepEqual(view.getLayerVisibility().roadLabels, false);
    view.selectMap("other");
    assert.equal(view.getState().selectedMapId, "other");
    assert.equal(view.getViewport()!.zoom, 1);
    assert.equal(view.getViewport()!.panX, 0);

    view.dispose();
  });
});

describe("maps-model 连接点、显式绑定与自动吸附", () => {
  it("junctions 与 pointRefs 归一化、往返序列化、省略空值并通过后端契约", () => {
    const model = createMapsModel({
      maps: [
        {
          id: "topo",
          name: "拓扑图",
          width: 500,
          height: 400,
          regions: [],
          junctions: [
            { id: "j1", name: "冷山北口", x: 100, y: 100 },
            { id: "j2", x: 200, y: 150 },
          ],
          locations: [{ id: "l1", name: "学府南桥", x: 20, y: 30 }],
          roads: [
            {
              id: "r1",
              name: "主路",
              points: [
                { x: 20, y: 30 },
                { x: 100, y: 100 },
                { x: 160, y: 100 },
              ],
              pointRefs: [
                { kind: "location", id: "l1" },
                { kind: "junction", id: "j1" },
                null,
              ],
            },
            {
              id: "r2",
              name: "全空绑定路",
              points: [
                { x: 0, y: 0 },
                { x: 10, y: 10 },
              ],
              pointRefs: [null, null],
            },
            {
              id: "r3",
              name: "旧式道路",
              points: [
                { x: 0, y: 10 },
                { x: 10, y: 0 },
              ],
            },
          ],
        },
        {
          id: "plain",
          name: "无连接点地图",
          width: 300,
          height: 200,
          regions: [],
          locations: [],
          roads: [
            {
              id: "old",
              name: "旧路",
              points: [
                { x: 0, y: 0 },
                { x: 50, y: 0 },
              ],
            },
          ],
        },
      ],
    });
    const map = model.getMap("topo")!;
    assert.equal(map.junctions.length, 2);
    assert.equal(map.junctions[0]!.name, "冷山北口");
    assert.equal(map.roads[0]!.pointRefs?.length, 3);
    assert.equal(map.roads[1]!.pointRefs?.length, 2);
    assert.equal(map.roads[2]!.pointRefs, undefined);

    model.selectEntity({ kind: "junction", id: "j1" });
    assert.deepEqual(model.getSelectedEntity(), { kind: "junction", id: "j1" });
    assert.equal(model.getSelectedJunction()?.name, "冷山北口");

    const payload = model.toPayload();
    const topo = payload.maps[0]!;
    assert.deepEqual(topo.junctions, [
      { id: "j1", x: 100, y: 100, name: "冷山北口" },
      { id: "j2", x: 200, y: 150 },
    ]);
    assert.deepEqual(topo.roads![0]!.pointRefs, [
      { kind: "location", id: "l1" },
      { kind: "junction", id: "j1" },
      null,
    ]);
    assert.equal("pointRefs" in topo.roads![1]!, false, "全 null 的 pointRefs 应省略");
    assert.equal("pointRefs" in topo.roads![2]!, false);
    assert.equal("junctions" in payload.maps[1]!, false, "空 junctions 应省略");
    assert.doesNotThrow(() => parseMapsRegistry(payload));
    assert.equal(model.isDirty(), false);
  });

  it("addJunction / moveJunction / updateJunction 维护唯一 ID、坐标约束与多道路同步", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 400, height: 300 });
    const j1 = model.addJunction(map.id, { x: 100, y: 100, name: "冷山北口" })!;
    assert.match(j1.id, /^jnc_/);
    const j2 = model.addJunction(map.id, { id: "custom", x: 200, y: 120 })!;
    assert.equal(j2.id, "custom");
    const j3 = model.addJunction(map.id, { id: "custom", x: 210, y: 130 })!;
    assert.notEqual(j3.id, "custom");
    assert.match(j3.id, /^jnc_/);

    const r1 = model.addRoad(map.id, {
      id: "r1",
      name: "R1",
      points: [
        { x: 10, y: 100 },
        { x: 100, y: 100 },
      ],
      pointRefs: [null, { kind: "junction", id: j1.id }],
    })!;
    const r2 = model.addRoad(map.id, {
      id: "r2",
      name: "R2",
      points: [
        { x: 100, y: 100 },
        { x: 100, y: 200 },
      ],
      pointRefs: [{ kind: "junction", id: j1.id }, null],
    })!;
    let notifications = 0;
    model.subscribe(() => {
      notifications += 1;
    });
    assert.equal(model.moveJunction(map.id, j1.id, 120.345, 80.678), true);
    assert.deepEqual({ x: j1.x, y: j1.y }, { x: 120.35, y: 80.68 });
    assert.deepEqual(r1.points[1], { x: 120.35, y: 80.68 });
    assert.deepEqual(r2.points[0], { x: 120.35, y: 80.68 });
    assert.ok(notifications > 0);

    assert.equal(model.updateJunction(map.id, j1.id, { x: 130, y: 70, name: "新北口" }), true);
    assert.equal(j1.name, "新北口");
    assert.deepEqual(r1.points[1], { x: 130, y: 70 });
    assert.deepEqual(r2.points[0], { x: 130, y: 70 });
    assert.equal(model.updateJunction("missing", j1.id, { x: 1 }), false);
    assert.equal(model.moveJunction(map.id, "missing", 1, 2), false);

    model.getMap(map.id)!.junctions[0]!.x = 500;
    assert.ok(model.validate().errors.some((error) => error.includes("超出地图范围")));
  });

  it("moveLocation / updateLocation / deleteLocation 联动绑定道路顶点并清理失效引用", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 500, height: 400 });
    const loc = model.addLocation(map.id, { id: "l1", name: "学府南桥", x: 50, y: 50 })!;
    const r1 = model.addRoad(map.id, {
      id: "r1",
      name: "R1",
      points: [
        { x: 50, y: 50 },
        { x: 200, y: 50 },
      ],
      pointRefs: [{ kind: "location", id: loc.id }, null],
    })!;
    const r2 = model.addRoad(map.id, {
      id: "r2",
      name: "R2",
      points: [
        { x: 200, y: 100 },
        { x: 50, y: 50 },
      ],
      pointRefs: [null, { kind: "location", id: loc.id }],
    })!;

    assert.equal(model.moveLocation(map.id, loc.id, 60.123, 70.456), true);
    assert.equal(loc.x, 60.12);
    assert.equal(loc.y, 70.46);
    assert.deepEqual(r1.points[0], { x: 60.12, y: 70.46 });
    assert.deepEqual(r2.points[1], { x: 60.12, y: 70.46 });

    assert.equal(model.updateLocation(map.id, loc.id, { x: 80, y: 90 }), true);
    assert.deepEqual(r1.points[0], { x: 80, y: 90 });
    assert.deepEqual(r2.points[1], { x: 80, y: 90 });

    const beforeR2 = { ...r2.points[1]! };
    assert.equal(model.deleteLocation(map.id, loc.id), true);
    assert.equal(map.locations.length, 0);
    assert.equal(r1.pointRefs![0], null);
    assert.equal(r2.pointRefs![1], null);
    assert.deepEqual(r1.points[0], { x: 80, y: 90 });
    assert.deepEqual(r2.points[1], beforeR2);
    assert.equal(model.validate().ok, true);
  });

  it("bindRoadVertex / unbindRoadVertex / deleteJunction / splitJunction 保留坐标并解除引用", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 500, height: 400 });
    const loc = model.addLocation(map.id, { id: "l1", name: "地点", x: 40, y: 60 })!;
    const junction = model.addJunction(map.id, { id: "j1", name: "北口", x: 100, y: 100 })!;
    const road = model.addRoad(map.id, {
      id: "r1",
      name: "R1",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    })!;
    assert.equal(model.bindRoadVertex(map.id, road.id, 0, { kind: "location", id: loc.id }), true);
    assert.deepEqual(road.points[0], { x: 40, y: 60 });
    assert.deepEqual(road.pointRefs![0], { kind: "location", id: loc.id });
    assert.equal(model.bindRoadVertex(map.id, road.id, 1, { kind: "junction", id: junction.id }), true);
    assert.deepEqual(road.points[1], { x: 100, y: 100 });
    assert.equal(road.pointRefs!.length, 2);
    assert.equal(model.bindRoadVertex(map.id, road.id, 0, { kind: "location", id: "ghost" }), false);
    assert.equal(model.bindRoadVertex(map.id, road.id, 99, { kind: "location", id: loc.id }), false);
    assert.equal(model.unbindRoadVertex(map.id, road.id, 0), true);
    assert.equal(road.pointRefs![0], null);
    assert.deepEqual(road.points[0], { x: 40, y: 60 });

    // 移动连接点同步曾绑定的顶点
    model.moveJunction(map.id, junction.id, 110, 120);
    assert.deepEqual(road.points[1], { x: 110, y: 120 });

    // splitJunction 不覆盖道路各自当前裸坐标
    road.points[1] = { x: 115, y: 125 };
    assert.equal(model.splitJunction(map.id, junction.id), true);
    assert.equal(map.junctions!.some((item) => item.id === junction.id), false);
    assert.equal(road.pointRefs![1], null);
    assert.deepEqual(road.points[1], { x: 115, y: 125 });

    // 重新绑定后 deleteJunction 同样解除引用并保留坐标
    const j2 = model.addJunction(map.id, { id: "j2", x: 130, y: 140 })!;
    assert.equal(model.bindRoadVertex(map.id, road.id, 1, { kind: "junction", id: j2.id }), true);
    assert.deepEqual(road.points[1], { x: 130, y: 140 });
    road.points[1] = { x: 131, y: 141 };
    assert.equal(model.deleteJunction(map.id, j2.id), true);
    assert.equal(road.pointRefs![1], null);
    assert.deepEqual(road.points[1], { x: 131, y: 141 });
    assert.equal(model.validate().ok, true);
  });

  it("splitRoadSegmentAndBindJunction 创建 T 路口并共享绑定，insert/deleteRoadVertex 同步 pointRefs", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 500, height: 400 });
    const horizontal = model.addRoad(map.id, {
      id: "h",
      name: "横路",
      points: [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      segmentFactors: [2],
    })!;
    const branch = model.addRoad(map.id, {
      id: "b",
      name: "支路",
      points: [
        { x: 100, y: 100 },
        { x: 100, y: 0.5 },
      ],
    })!;
    const junction = model.splitRoadSegmentAndBindJunction(map.id, horizontal.id, 0, 100, 0, branch.id, 1);
    assert.ok(junction);
    assert.deepEqual({ x: junction!.x, y: junction!.y }, { x: 100, y: 0 });
    assert.equal(horizontal.points.length, 3);
    assert.deepEqual(horizontal.points[1], { x: 100, y: 0 });
    assert.deepEqual(horizontal.pointRefs, [null, { kind: "junction", id: junction!.id }, null]);
    assert.equal(horizontal.segmentFactors?.length, 2);
    assert.deepEqual(branch.points[1], { x: 100, y: 0 });
    assert.deepEqual(branch.pointRefs, [null, { kind: "junction", id: junction!.id }]);
    assert.equal(model.validate().ok, true);

    const inserted = model.insertRoadVertex(map.id, horizontal.id, 2, 150.126, 20.444);
    assert.equal(inserted, 2);
    assert.equal(horizontal.points.length, 4);
    assert.deepEqual(horizontal.points[2], { x: 150.13, y: 20.44 });
    assert.equal(horizontal.pointRefs?.length, 4);
    assert.equal(horizontal.pointRefs?.[2], null);
    assert.deepEqual(horizontal.pointRefs?.[1], { kind: "junction", id: junction!.id });
    assert.equal(horizontal.segmentFactors?.length, 3);

    assert.equal(model.deleteRoadVertex(map.id, horizontal.id, 2), true);
    assert.equal(horizontal.points.length, 3);
    assert.equal(horizontal.pointRefs?.length, 3);
    assert.deepEqual(horizontal.pointRefs?.[1], { kind: "junction", id: junction!.id });
    assert.equal(horizontal.segmentFactors?.length, 2);
    assert.equal(model.deleteRoadVertex(map.id, horizontal.id, 0), true);
    assert.equal(horizontal.points.length, 2);
    assert.equal(model.deleteRoadVertex(map.id, horizontal.id, 0), false, "至少保留 2 个顶点");
    assert.equal(horizontal.points.length, 2);
    assert.equal(model.validate().ok, true);
    const fresh = createMapsModel();
    const m2 = fresh.addMap({ id: "m2", name: "M2", width: 300, height: 200 });
    const r = fresh.addRoad(m2.id, {
      id: "r",
      name: "R",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      pointRefs: [null, { kind: "junction", id: "j" }],
    })!;
    fresh.getMap(m2.id)!.junctions = [{ id: "j", name: "", x: 100, y: 0 }];
    assert.equal(fresh.insertRoadVertex(m2.id, r.id, 1, 50, 0), 1);
    assert.deepEqual(r.pointRefs, [null, null, { kind: "junction", id: "j" }]);
    assert.equal(fresh.insertRoadVertex(m2.id, r.id, 99, 120, 10), 3);
    assert.equal(r.pointRefs?.length, 4);
    assert.equal(fresh.validate().ok, true);
  });

  it("autoBindMapTopology 依次落定地点/连接点/共享顶点/T 路口，undo 完整还原", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "auto", name: "自动吸附图", width: 600, height: 400, routingMode: "road" });
    model.addLocation(map.id, { id: "loc1", name: "学府南桥", x: 20, y: 20 });
    model.addJunction(map.id, { id: "j1", name: "冷山北口", x: 150, y: 20 });
    const roadA = model.addRoad(map.id, {
      id: "A",
      name: "A",
      points: [
        { x: 20, y: 20 },
        { x: 150, y: 20 },
      ],
    })!;
    const roadB = model.addRoad(map.id, {
      id: "B",
      name: "B",
      points: [
        { x: 299, y: 21 },
        { x: 350, y: 20.5 },
      ],
    })!;
    const roadC = model.addRoad(map.id, {
      id: "C",
      name: "C",
      points: [
        { x: 300, y: 20 },
        { x: 450, y: 20 },
      ],
    })!;
    model.markSaved();
    model.pushHistorySnapshot("一键吸附绑定");
    const stats = model.autoBindMapTopology(map.id);
    assert.deepEqual(stats, {
      boundToLocations: 1,
      boundToJunctions: 4,
      createdJunctions: 2,
      tJunctions: 1,
      totalBound: 5,
    });
    assert.deepEqual(roadA.pointRefs, [
      { kind: "location", id: "loc1" },
      { kind: "junction", id: "j1" },
    ]);
    assert.ok(roadB.pointRefs?.every((ref) => ref?.kind === "junction"));
    assert.equal(roadB.pointRefs?.length, 2);
    const sharedJunctionId = roadB.pointRefs![0]!.id;
    const tJunctionId = roadB.pointRefs![1]!.id;
    assert.notEqual(sharedJunctionId, tJunctionId);
    assert.equal(map.junctions?.length, 3);
    assert.deepEqual(roadC.pointRefs, [
      { kind: "junction", id: sharedJunctionId },
      { kind: "junction", id: tJunctionId },
      null,
    ]);
    assert.equal(roadC.points.length, 3);
    assert.ok(Math.abs(roadC.points[1]!.x - 350) < 1e-6);
    assert.deepEqual(roadB.points[0], { x: 300, y: 20 });
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));
    assert.doesNotThrow(() => parseMapsRegistry(model.toPayload()));
    assert.equal(model.isDirty(), true);

    assert.equal(model.undo(), true);
    const restored = model.getMap(map.id)!;
    assert.equal(restored.roads.find((road) => road.id === "A")?.pointRefs, undefined);
    assert.equal(restored.roads.find((road) => road.id === "B")?.pointRefs, undefined);
    assert.equal(restored.roads.find((road) => road.id === "C")?.pointRefs, undefined);
    assert.equal(restored.roads.find((road) => road.id === "C")?.points.length, 2);
    assert.equal(restored.junctions?.length, 1);
    assert.equal(restored.junctions?.[0]?.id, "j1");
    assert.equal(model.isDirty(), false);

    assert.equal(model.redo(), true);
    const redone = model.getMap(map.id)!;
    assert.equal(redone.roads.find((road) => road.id === "C")?.points.length, 3);
    assert.equal(redone.junctions?.length, 3);
    assert.equal(model.isDirty(), true);
  });
});

describe("maps-model 现实比例尺扩展（cm / m / km）与全图宽度标定", () => {
  it("单位常量、computeScaleFromTotalSpan 与 cm / m / km 距离格式化", () => {
    assert.deepEqual([...VALID_DISTANCE_UNITS].sort(), ["cm", "km", "m"]);
    assert.equal(DISTANCE_UNIT_METERS.cm, 0.01);
    assert.equal(DISTANCE_UNIT_METERS.m, 1);
    assert.equal(DISTANCE_UNIT_METERS.km, 1000);
    for (const unit of ["km/h", "m/s", "m/min", "km/min"]) {
      assert.equal(VALID_SPEED_UNITS.has(unit), true, unit);
    }
    assert.equal(VALID_SPEED_UNITS.has("mph"), false);

    assert.deepEqual(computeScaleFromTotalSpan(1000, 3000, "m"), { unitsPerPixel: 3, unit: "m" });
    assert.deepEqual(computeScaleFromTotalSpan(1000, 3, "km"), { unitsPerPixel: 0.003, unit: "km" });
    const cmScale = computeScaleFromTotalSpan(500, 250, "cm");
    assert.ok(cmScale !== null);
    assert.equal(cmScale!.unit, "cm");
    assert.ok(Math.abs(cmScale!.unitsPerPixel - 0.5) < 1e-12);
    assert.equal(computeScaleFromTotalSpan(0, 100, "m"), null);
    assert.equal(computeScaleFromTotalSpan(-10, 100, "m"), null);
    assert.equal(computeScaleFromTotalSpan(100, 0, "m"), null);
    assert.equal(computeScaleFromTotalSpan(100, -5, "m"), null);
    assert.equal(computeScaleFromTotalSpan(Number.NaN, 100, "m"), null);
    assert.equal(computeScaleFromTotalSpan(100, Number.POSITIVE_INFINITY, "m"), null);
    assert.equal(computeScaleFromTotalSpan(100, 100, "yards" as "m"), null);

    assert.equal(formatMapDistanceValue(45, "cm"), "45 cm");
    assert.equal(formatMapDistanceValue(45.5, "cm"), "45.5 cm");
    assert.equal(formatMapDistanceValue(45.678, "cm"), "45.68 cm");
    assert.equal(formatMapDistanceValue(100, "cm"), "1 m");
    assert.equal(formatMapDistanceValue(250, "cm"), "2.5 m");
    assert.equal(formatMapDistanceValue(100000, "cm"), "1 km");
    assert.equal(formatMapDistanceValue(1420, "m"), "1.42 km");
    assert.equal(formatMapDistanceValue(320, "m"), "320 m");
    assert.equal(formatMapDistanceValue(0.32, "km"), "320 m");
    assert.equal(formatMapDistanceValue(45, null), "45");
  });

  it("formatMapSpeedValue 支持速度单位与 cm / m / km 距离单位并保持无单位纯数字", () => {
    assert.equal(formatMapSpeedValue(5, "km/h"), "5 km/h");
    assert.equal(formatMapSpeedValue(1.5, "m/s"), "1.5 m/s");
    assert.equal(formatMapSpeedValue(80, "m/min"), "80 m/min");
    assert.equal(formatMapSpeedValue(2.25, "km/min"), "2.25 km/min");
    assert.equal(formatMapSpeedValue(7.126, "km/h"), "7.13 km/h");
    assert.equal(formatMapSpeedValue(0.004, "m/s"), "0 m/s");
    assert.equal(formatMapSpeedValue(75, "m"), "75 m/min");
    assert.equal(formatMapSpeedValue(1500, "m"), "1.5 km/min");
    assert.equal(formatMapSpeedValue(1.5, "km"), "1.5 km/min");
    assert.equal(formatMapSpeedValue(50, "cm"), "50 cm/min");
    assert.equal(formatMapSpeedValue(87, "cm"), "87 cm/min");
    assert.equal(formatMapSpeedValue(15000, "cm"), "150 m/min");
    assert.equal(formatMapSpeedValue(5, null), "5");
    assert.equal(formatMapSpeedValue(12.5, undefined), "12.5");
  });

  it("computeScaleBarSpec 支持 cm 单位并在刻度 < 1 m 时自动显示 cm 标签", () => {
    const cm = computeScaleBarSpec({ unitsPerPixel: 1, unit: "cm" });
    assert.ok(cm !== null);
    assert.equal(cm!.meters, 1);
    assert.equal(cm!.label, "1 m");
    assert.equal(cm!.barPx, 100);

    const cmSmall = computeScaleBarSpec({ unitsPerPixel: 0.5, unit: "cm" });
    assert.ok(cmSmall !== null);
    assert.equal(cmSmall!.meters, 0.5);
    assert.equal(cmSmall!.label, "50 cm");
    assert.equal(cmSmall!.barPx, 100);

    const tinyM = computeScaleBarSpec({ unitsPerPixel: 0.001, unit: "m" });
    assert.ok(tinyM !== null);
    assert.ok(tinyM!.meters < 1);
    assert.equal(tinyM!.label, "10 cm");
    assert.ok(tinyM!.barPx >= 70 && tinyM!.barPx <= 150);

    // 非法单位仍返回 null
    assert.equal(computeScaleBarSpec({ unitsPerPixel: 1, unit: "yards" as "m" }), null);
  });
});

describe("maps-model 速度单位 speedUnit 与全图宽度比例尺往返", () => {
  it("DEFAULT_TRAVEL_CONFIG 默认 60 m/min，克隆/校验/序列化并拦截非法值", () => {
    assert.equal(DEFAULT_TRAVEL_CONFIG.baseSpeed, 60);
    assert.equal(DEFAULT_TRAVEL_CONFIG.speedUnit, "m/min");
    const model = createMapsModel();
    assert.equal(model.getTravelConfig().baseSpeed, 60);
    assert.equal(model.getTravelConfig().speedUnit, "m/min");
    assert.equal(model.validate().ok, true);

    for (const unit of ["km/h", "m/s", "m/min", "km/min"] as const) {
      model.updateTravelConfig({ speedUnit: unit });
      assert.equal(model.getTravelConfig().speedUnit, unit);
      assert.equal(model.validate().ok, true, model.validate().errors.join("; "));
    }

    model.updateTravelConfig({ speedUnit: "km/h", distanceUnit: "cm", baseSpeed: 5 });
    const payload = model.toPayload();
    assert.equal(payload.travel?.speedUnit, "km/h");
    assert.equal(payload.travel?.distanceUnit, "cm");
    const parsed = parseMapsRegistry(payload);
    assert.equal(parsed.travel?.speedUnit, "km/h");
    assert.equal(parsed.travel?.distanceUnit, "cm");
    const restored = createMapsModel(payload);
    assert.equal(restored.getTravelConfig().speedUnit, "km/h");
    assert.equal(restored.getTravelConfig().distanceUnit, "cm");
    assert.equal(restored.isDirty(), false);

    // 非法 speedUnit 不进入克隆/序列化，但 validate 拦截
    model.updateTravelConfig({ speedUnit: "warp" as "km/h" });
    const bad = model.validate();
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes("speedUnit")), bad.errors.join("; "));
    const cleared = createMapsModel({ travel: { speedUnit: "furlong/s" as "km/h", baseSpeed: 5, groupSpeedMode: "min" } });
    assert.equal(cleared.getTravelConfig().speedUnit, null);
    assert.equal(cleared.validate().ok, true);

    model.updateTravelConfig({ speedUnit: null });
    assert.equal(model.getTravelConfig().speedUnit, null);
    assert.equal(model.toPayload().travel?.speedUnit, undefined);
    assert.equal(model.validate().ok, true);
  });

  it("map.scale 支持 cm，按全图宽度换算并结合距离格式化输出", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "cm_map", name: "厘米图", width: 800, height: 600 });
    const scale = computeScaleFromTotalSpan(map.width, 400, "cm");
    assert.deepEqual(scale, { unitsPerPixel: 0.5, unit: "cm" });
    model.updateMap(map.id, { scale });
    assert.deepEqual(model.getMap(map.id)!.scale, { unitsPerPixel: 0.5, unit: "cm" });
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));

    const payload = model.toPayload();
    assert.deepEqual(payload.maps[0]!.scale, { unitsPerPixel: 0.5, unit: "cm" });
    const parsed = parseMapsRegistry(payload);
    assert.deepEqual(parsed.maps[0]!.scale, { unitsPerPixel: 0.5, unit: "cm" });
    const restored = createMapsModel(payload);
    assert.deepEqual(restored.getMap("cm_map")!.scale, { unitsPerPixel: 0.5, unit: "cm" });

    const current = model.getMap(map.id)!.scale!;
    assert.equal(formatMapDistanceValue(current.unitsPerPixel * map.width, current.unit), "4 m");
    assert.equal(formatMapDistanceValue(current.unitsPerPixel * map.height, current.unit), "3 m");

    // 单位改为 km 后数值按现实长度换算
    model.updateMap(map.id, { scale: { unitsPerPixel: 0.003, unit: "km" } });
    assert.equal(formatMapDistanceValue(model.getMap(map.id)!.scale!.unitsPerPixel * map.width, "km"), "2.4 km");
    assert.equal(model.validate().ok, true);
  });
});

describe("maps-model 不可通行线 barriers：CRUD、校验、序列化与撤销重做", () => {
  it("add/get/update/delete 自动唯一 ID、顶点辅助与选区联动", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m1", name: "王都", width: 1000, height: 800 });
    assert.deepEqual(map.barriers, []);
    model.markSaved();
    assert.equal(model.isDirty(), false);

    model.pushHistorySnapshot("绘制不可通行线");
    const b1 = model.addBarrier(map.id, {
      points: [
        { x: 100, y: 100 },
        { x: 900, y: 100 },
      ],
    })!;
    assert.equal(b1.id, "barrier_1");
    assert.equal(b1.name, "不可通行线 1");
    assert.equal(b1.passable, false);
    assert.equal(b1.passableWhen, "");
    assert.deepEqual(b1.requiredAbilities, []);
    assert.equal(b1.labelHidden, false);
    assert.deepEqual(b1.tags, []);

    const b2 = model.addBarrier(map.id, {
      id: "wall",
      name: "内城墙",
      points: [
        { x: 100, y: 300 },
        { x: 900, y: 300 },
      ],
      passable: true,
      passableWhen: "flag.wall_open",
      requiredAbilities: ["fly"],
      labelOffset: { x: 4, y: -3 },
      labelHidden: true,
      description: "城墙描述",
      tags: [{ name: "gm", level: 2 }],
    })!;
    assert.equal(b2.id, "wall");
    assert.equal(b2.passable, true);

    // 显式重复 ID 自动回退为唯一 ID
    const b3 = model.addBarrier(map.id, {
      id: "wall",
      points: [
        { x: 0, y: 500 },
        { x: 1000, y: 500 },
      ],
    })!;
    assert.equal(b3.id, "barrier_2");
    assert.equal(model.getBarrier(map.id, "wall"), b2);
    assert.equal(model.getBarrier("wall"), b2);
    assert.equal(model.getBarrier(map.id, "missing"), null);
    assert.equal(model.getBarrier("missing_map", "wall"), null);

    // 选区联动与 ID 重命名
    model.selectEntity({ kind: "barrier", id: "wall" });
    assert.deepEqual(model.getSelectedEntity(), { kind: "barrier", id: "wall" });
    assert.equal(model.getSelectedBarrier(), b2);
    assert.equal(model.updateBarrier(map.id, "wall", { id: "inner_wall" }), true);
    assert.deepEqual(model.getSelectedEntity(), { kind: "barrier", id: "inner_wall" });
    assert.equal(model.getBarrier(map.id, "inner_wall")?.name, "内城墙");
    assert.equal(model.selectEntity({ kind: "barrier", id: "nope" }), undefined);
    assert.equal(model.getSelectedEntity(), null);
    assert.equal(model.updateBarrier(map.id, "inner_wall", { name: "外城墙", passable: false }), true);
    assert.equal(model.getBarrier(map.id, "inner_wall")!.passable, false);
    assert.equal(model.updateBarrier("inner_wall", { name: "外城墙·改" }), true);
    assert.equal(model.getBarrier(map.id, "inner_wall")!.name, "外城墙·改");
    assert.equal(model.updateBarrier(map.id, "missing", { name: "x" }), false);
    assert.equal(model.updateBarrier("missing", { name: "x" }), false);

    // 顶点移动 / 插入 / 删除（至少 2 点）
    assert.equal(model.moveBarrierVertex(map.id, "inner_wall", 0, 150, 320), true);
    assert.deepEqual(model.getBarrier(map.id, "inner_wall")!.points[0], { x: 150, y: 320 });
    assert.equal(model.moveBarrierVertex(map.id, "inner_wall", 9, 1, 1), false);
    assert.equal(model.insertBarrierVertex(map.id, "inner_wall", 1, 500, 350), 1);
    assert.equal(model.getBarrier(map.id, "inner_wall")!.points.length, 3);
    assert.deepEqual(model.getBarrier(map.id, "inner_wall")!.points[1], { x: 500, y: 350 });
    assert.equal(model.deleteBarrierVertex(map.id, "inner_wall", 1), true);
    assert.equal(model.getBarrier(map.id, "inner_wall")!.points.length, 2);
    assert.equal(model.deleteBarrierVertex(map.id, "inner_wall", 0), false);

    // 删除选中项清理选区
    model.selectEntity({ kind: "barrier", id: "barrier_1" });
    assert.equal(model.deleteBarrier(map.id, "barrier_1"), true);
    assert.equal(model.getSelectedEntity(), null);
    assert.equal(model.getBarrier(map.id, "barrier_1"), null);
    assert.equal(model.deleteBarrier(map.id, "missing"), false);
    assert.equal(model.deleteBarrier("missing_map", "x"), false);

    // 便捷删除当前选中地图上的不可通行线
    model.selectEntity({ kind: "barrier", id: "barrier_2" });
    assert.equal(model.selectBarrier("barrier_2"), undefined);
    assert.equal(model.selectBarrier("nope"), undefined);
    assert.equal(model.getSelectedBarrier(), null);
    assert.equal(model.selectBarrier("barrier_2"), undefined);
    assert.equal(model.getSelectedBarrier()?.id, "barrier_2");
    assert.equal(model.deleteBarrier("barrier_2"), true);
    assert.equal(model.getBarrier(map.id, "barrier_2"), null);
    assert.equal(model.getSelectedBarrier(), null);
    assert.equal(model.isDirty(), true);
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));
  });

  it("序列化：空数组省略；非空只输出非缺省可选字段并通过后端契约", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 1000, height: 800 });
    assert.equal("barriers" in model.toPayload().maps[0]!, false);

    const defaultBarrier = model.addBarrier(map.id, {
      id: "b_block",
      name: "城墙",
      points: [
        { x: 10, y: 10 },
        { x: 900, y: 10 },
      ],
    })!;
    let out = model.toPayload().maps[0]!.barriers!;
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], {
      id: "b_block",
      name: "城墙",
      points: [
        { x: 10, y: 10 },
        { x: 900, y: 10 },
      ],
    });
    for (const key of ["passable", "passableWhen", "requiredAbilities", "labelOffset", "labelHidden", "description", "tags"]) {
      assert.equal(key in out[0]!, false, `缺省字段 ${key} 应省略`);
    }
    assert.equal(defaultBarrier.passable, false);

    model.addBarrier(map.id, {
      id: "b_open",
      name: "护城河",
      points: [
        { x: 0, y: 400 },
        { x: 1000, y: 400 },
      ],
      passable: true,
      passableWhen: "  flag.open  ",
      requiredAbilities: ["fly", " swim ", ""],
      labelOffset: { x: 12, y: -8 },
      labelHidden: true,
      description: "可游过",
      tags: [{ name: "gm", level: 3 }],
    });
    out = model.toPayload().maps[0]!.barriers!;
    assert.equal(out.length, 2);
    assert.deepEqual(out[1], {
      id: "b_open",
      name: "护城河",
      points: [
        { x: 0, y: 400 },
        { x: 1000, y: 400 },
      ],
      passable: true,
      passableWhen: "flag.open",
      requiredAbilities: ["fly", "swim"],
      labelOffset: { x: 12, y: -8 },
      labelHidden: true,
      description: "可游过",
      tags: [{ name: "gm", level: 3 }],
    });
    assert.doesNotThrow(() => parseMapsRegistry(model.toPayload()));
    const parsed = parseMapsRegistry(model.toPayload());
    assert.equal(parsed.maps[0]!.barriers?.length, 2);
    assert.equal(parsed.maps[0]!.barriers?.[1]?.passable, true);

    // 清空可选字段后重新省略
    model.updateBarrier(map.id, "b_open", {
      passable: false,
      passableWhen: "",
      requiredAbilities: [],
      labelOffset: null,
      labelHidden: false,
      description: "",
      tags: [],
    });
    out = model.toPayload().maps[0]!.barriers!;
    assert.deepEqual(out[1], {
      id: "b_open",
      name: "护城河",
      points: [
        { x: 0, y: 400 },
        { x: 1000, y: 400 },
      ],
    });
    // 删除全部后 barriers 字段整体省略
    model.deleteBarrier(map.id, "b_block");
    model.deleteBarrier(map.id, "b_open");
    assert.equal("barriers" in model.toPayload().maps[0]!, false);
    assert.doesNotThrow(() => parseMapsRegistry(model.toPayload()));
  });

  it("validate 校验 ID 非空且唯一、名称非空、顶点数至少 2 且坐标有限并在图内", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 500, height: 400 });
    assert.equal(model.validate().ok, true);

    const b = model.addBarrier(map.id, {
      id: "b1",
      name: "线",
      points: [{ x: 10, y: 10 }],
    })!;
    let check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("至少需要 2 个顶点")), check.errors.join("; "));

    b.points = [
      { x: 10, y: 10 },
      { x: 20, y: 20 },
    ];
    b.name = "   ";
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("名称不能为空")), check.errors.join("; "));
    b.name = "线";
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));

    // 重复 ID
    const dup = model.addBarrier(map.id, {
      name: "重复线",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
    })!;
    dup.id = "b1";
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("不可通行线 ID 重复")), check.errors.join("; "));
    dup.id = "b2";
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));

    // 空 ID
    dup.id = "   ";
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("不可通行线") && e.includes("ID 不能为空")), check.errors.join("; "));
    dup.id = "b2";

    // 坐标越界与非法数
    dup.points = [
      { x: 600, y: 10 },
      { x: 10, y: 10 },
    ];
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("超出地图范围")), check.errors.join("; "));
    dup.points = [
      { x: Number.NaN, y: 10 },
      { x: 10, y: 10 },
    ];
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("必须为有限数")), check.errors.join("; "));
    dup.points = [
      { x: 0, y: 0 },
      { x: 500, y: 400 },
    ];
    assert.equal(model.validate().ok, true, model.validate().errors.join("; "));

    // 标签与 TAG 校验复用既有规则
    dup.labelOffset = { x: Number.NaN, y: 0 };
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("labelOffset")), check.errors.join("; "));
    dup.labelOffset = undefined;
    dup.tags = [{ name: "", level: 99 }];
    check = model.validate();
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes("TAG")), check.errors.join("; "));
  });

  it("不可通行线增删改与顶点操作进入 undo/redo 历史快照并同步脏态与选区", () => {
    const model = createMapsModel();
    const map = model.addMap({ id: "m", name: "M", width: 500, height: 400 });
    model.markSaved();
    model.pushHistorySnapshot("绘制不可通行线");
    const b = model.addBarrier(map.id, {
      points: [
        { x: 10, y: 10 },
        { x: 200, y: 10 },
      ],
    })!;
    model.pushHistorySnapshot("修改不可通行线");
    model.updateBarrier(map.id, b.id, { passable: true, name: "放行线" });
    model.pushHistorySnapshot("编辑不可通行线顶点");
    model.updateBarrier(map.id, b.id, {
      points: [
        { x: 10, y: 10 },
        { x: 200, y: 10 },
        { x: 200, y: 120 },
      ],
    });
    assert.equal(model.isDirty(), true);

    // 撤销顶点改动 → 撤销 passable/name → 撤销创建
    assert.equal(model.undo(), true);
    assert.equal(model.getBarrier(map.id, b.id)!.points.length, 2);
    assert.equal(model.getBarrier(map.id, b.id)!.passable, true);
    assert.equal(model.undo(), true);
    let restored = model.getBarrier(map.id, b.id)!;
    assert.equal(restored.passable, false);
    assert.equal(restored.name, "不可通行线 1");
    assert.equal(model.undo(), true);
    assert.equal(model.getMap(map.id)!.barriers.length, 0);
    assert.equal(model.isDirty(), false);
    assert.equal(model.canUndo(), false);

    assert.equal(model.redo(), true);
    assert.equal(model.getMap(map.id)!.barriers.length, 1);
    assert.equal(model.getMap(map.id)!.barriers[0]!.name, "不可通行线 1");
    assert.equal(model.redo(), true);
    restored = model.getBarrier(map.id, "barrier_1")!;
    assert.equal(restored.passable, true);
    assert.equal(restored.name, "放行线");
    assert.equal(model.redo(), true);
    assert.equal(model.getBarrier(map.id, "barrier_1")!.points.length, 3);
    assert.equal(model.isDirty(), true);

    // 删除与撤销：选区随快照恢复
    model.selectEntity({ kind: "barrier", id: "barrier_1" });
    model.pushHistorySnapshot("删除不可通行线");
    model.deleteBarrier(map.id, "barrier_1");
    assert.equal(model.getMap(map.id)!.barriers.length, 0);
    assert.equal(model.getSelectedEntity(), null);
    assert.equal(model.undo(), true);
    assert.equal(model.getMap(map.id)!.barriers.length, 1);
    assert.deepEqual(model.getSelectedEntity(), { kind: "barrier", id: "barrier_1" });
    assert.equal(model.redo(), true);
    assert.equal(model.getMap(map.id)!.barriers.length, 0);
    assert.equal(model.getSelectedEntity(), null);

    // 切换地图清空选区
    model.undo();
    const other = model.addMap({ id: "m2", name: "副图", width: 300, height: 300 });
    model.selectEntity({ kind: "barrier", id: "barrier_1" });
    model.selectMap(other.id);
    assert.equal(model.getSelectedEntity(), null);
    model.selectMap("m");
    assert.equal(model.getSelectedEntity(), null);
    model.selectEntity({ kind: "barrier", id: "barrier_1" });
    assert.deepEqual(model.getSelectedEntity(), { kind: "barrier", id: "barrier_1" });
    model.updateMap(map.id, { id: "m_renamed" });
    assert.equal(model.getSelectedMapId(), "m_renamed");
    assert.deepEqual(model.getSelectedEntity(), { kind: "barrier", id: "barrier_1" });
  });
});

describe("map-viewer 不可通行线渲染、cm 单位与 speedUnit 路线预览", () => {
  it("渲染阻断/放行不可通行线与名称标签，点击选中并在信息面板展示详情", async () => {
    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => ({
        enabled: true,
        mode,
        clock: 0,
        bindings: DEFAULT_MAP_BINDINGS,
        maps: [
          {
            id: "wall_map",
            name: "城墙地图",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            routingMode: "road",
            scale: null,
            regions: [],
            roads: [],
            barriers: [
              {
                id: "wall",
                name: "内城墙",
                points: [
                  { x: 100, y: 100 },
                  { x: 900, y: 100 },
                ],
                passable: false,
                requiredAbilities: ["fly"],
                description: "厚重城墙，仅可沿道路城门跨越",
              },
              {
                id: "moat",
                name: "护城河",
                points: [
                  { x: 100, y: 300 },
                  { x: 900, y: 300 },
                ],
                passable: true,
                requiredAbilities: [],
                description: "吊桥已放下",
              },
            ],
            locations: [],
            characters: [],
          },
        ],
      }),
    });
    await view.load("realistic");
    assert.match(collectText(view.root), /混合寻路/);

    let barrierNodes = collectNodes(view.root, (n) => n.classList.contains("map-viewer__barrier"));
    assert.equal(barrierNodes.length, 2);
    const wallNode = barrierNodes.find((n) => n.getAttribute("data-barrier-id") === "wall")!;
    const moatNode = barrierNodes.find((n) => n.getAttribute("data-barrier-id") === "moat")!;
    assert.equal(wallNode.classList.contains("is-blocking"), true);
    assert.equal(moatNode.classList.contains("is-passable"), true);
    assert.equal(collectNodes(wallNode, (n) => n.classList.contains("map-viewer__barrier-line")).length, 1);
    assert.equal(collectNodes(wallNode, (n) => n.classList.contains("map-viewer__barrier-casing")).length, 1);

    // 默认图层下不可通行线名称参与标签布局
    let labelNodes = collectNodes(view.root, (n) => n.classList.contains("map-label-barrier"));
    assert.equal(labelNodes.length, 2);
    assert.ok(labelNodes.some((n) => collectText(n).includes("内城墙")));
    assert.ok(labelNodes.some((n) => collectText(n).includes("护城河")));

    // 关闭不可通行线图层 → 线与名称同时隐藏
    const layers = view.setLayerVisibility({ barriers: false });
    assert.equal(layers.barriers, false);
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-viewer__barrier")).length, 0);
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-label-barrier")).length, 0);
    // 仅关闭名称 → 线仍在、名称隐藏
    view.setLayerVisibility({ barriers: true, barrierLabels: false });
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-viewer__barrier")).length, 2);
    assert.equal(collectNodes(view.root, (n) => n.classList.contains("map-label-barrier")).length, 0);
    view.setLayerVisibility({ barrierLabels: true });

    // 点击阻断线选中并显示详情
    barrierNodes = collectNodes(view.root, (n) => n.classList.contains("map-viewer__barrier"));
    const wallLine = collectNodes(
      barrierNodes.find((n) => n.getAttribute("data-barrier-id") === "wall")!,
      (n) => n.classList.contains("map-viewer__barrier-line"),
    )[0]!;
    wallLine.dispatch("click", { stopPropagation() {} });
    assert.deepEqual(view.getState().selectedItem, { kind: "barrier", id: "wall" });
    let infoText = collectText(view.root);
    assert.match(infoText, /内城墙/);
    assert.match(infoText, /阻断（仅可沿道路跨越）/);
    assert.match(infoText, /跨越所需能力：fly/);
    assert.match(infoText, /厚重城墙/);

    // 点击放行线
    const moatLine = collectNodes(
      collectNodes(view.root, (n) => n.classList.contains("map-viewer__barrier")).find(
        (n) => n.getAttribute("data-barrier-id") === "moat",
      )!,
      (n) => n.classList.contains("map-viewer__barrier-line"),
    )[0]!;
    moatLine.dispatch("click", { stopPropagation() {} });
    assert.deepEqual(view.getState().selectedItem, { kind: "barrier", id: "moat" });
    infoText = collectText(view.root);
    assert.match(infoText, /护城河/);
    assert.match(infoText, /已放行/);
    assert.match(infoText, /吊桥已放下/);

    // 程序化选中同样生效
    view.selectItem({ kind: "barrier", id: "wall" });
    assert.match(collectText(view.root), /阻断（仅可沿道路跨越）/);
    view.dispose();
  });

  it("路线预览支持 cm 单位并优先使用 speedUnit 格式化速度", async () => {
    let nextPreview: any = {
      ok: true,
      mapId: "city",
      totalDistance: 450,
      distanceUnit: "cm",
      speed: 5,
      speedUnit: "km/h",
      travelMinutes: 12,
      segments: [{ from: { x: 100, y: 100 }, to: { x: 300, y: 100 }, roadId: null }],
      usedRoadIds: [],
    };
    const view = createMapViewerView({
      el: makeStubNode,
      initialMode: "realistic",
      fetchMap: async (mode: string) => ({
        enabled: true,
        mode,
        clock: 0,
        bindings: DEFAULT_MAP_BINDINGS,
        maps: [
          {
            id: "city",
            name: "王都",
            width: 1000,
            height: 800,
            background: null,
            backgroundUrl: null,
            routingMode: "straight",
            scale: { unitsPerPixel: 0.004, unit: "m" },
            regions: [],
            roads: [],
            barriers: [],
            locations: [{ id: "gate", name: "城门", x: 500, y: 400 }],
            characters: [],
          },
        ],
      }),
      previewRoute: async () => nextPreview,
    });
    await view.load("realistic");
    assert.match(collectText(view.root), /直线寻路/);
    await view.previewTo({ targetLocationId: "gate" });
    assert.match(collectText(view.root), /路线预览：距离 4\.5 m · 速度 5 km\/h · 预计耗时 12 分钟/);

    // speedUnit 缺省回退 distanceUnit/分钟
    nextPreview = {
      ok: true,
      mapId: "city",
      totalDistance: 250,
      distanceUnit: "m",
      speed: 75,
      travelMinutes: 4,
      segments: [],
    };
    await view.previewTo({ targetLocationId: "gate" });
    assert.match(collectText(view.root), /路线预览：距离 250 m · 速度 75 m\/min · 预计耗时 4 分钟/);

    // 仅有 speedUnit 时也能正确格式化速度
    nextPreview = {
      ok: true,
      mapId: "city",
      totalDistance: 250,
      distanceUnit: null,
      speed: 1.5,
      speedUnit: "m/s",
      travelMinutes: 3,
      segments: [],
    };
    await view.previewTo({ targetLocationId: "gate" });
    assert.match(collectText(view.root), /路线预览：距离 250 · 速度 1\.5 m\/s · 预计耗时 3 分钟/);
    view.dispose();
  });
});

describe("maps-editor 列表编辑器（TAG / 动态规则）防陈旧闭包覆盖", () => {
  it("道路连续添加并编辑多个 TAG 时不会清空已有 TAG 的名称与等级", () => {
    const editor = createMapsEditor({
      el: makeStubNode,
      api: async () => ({}),
      confirm: () => true,
    });
    editor.load({
      setId: "test",
      maps: {
        maps: [
          {
            id: "city",
            name: "测试城",
            width: 800,
            height: 600,
            routingMode: "road",
            roads: [
              {
                id: "secret_road",
                name: "密道",
                points: [
                  { x: 100, y: 100 },
                  { x: 300, y: 100 },
                ],
              },
            ],
          },
        ],
      },
    });

    const findAll = (node: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] => {
      if (pred(node)) out.push(node);
      for (const child of node.children) findAll(child, pred, out);
      return out;
    };
    const findButtonsByText = (node: StubNode, text: string): StubNode[] =>
      findAll(node, (n) => n.tagName === "button" && collectText(n).trim() === text);

    // 通过分类菜单选中道路并打开属性窗口
    const dockTriggers = findAll(editor.root, (n) => n.className.split(/\s+/).includes("maps-dock__trigger"));
    dockTriggers[1]!.onclick?.({});
    const roadCatBtn = findAll(editor.root, (n) => n.className.split(/\s+/).includes("maps-dock__menu-item"))[2]!;
    roadCatBtn.onclick?.({});
    const roadItem = findAll(editor.root, (n) => n.className.split(/\s+/).includes("maps-quicklist__item"))[0]!;
    roadItem.onclick?.({});

    // 1. 添加第 1 个 TAG，输入名称并修改等级
    findButtonsByText(editor.root, "+ TAG")[0]!.onclick?.({});
    let tag1Name = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 名称")[0]!;
    let tag1Level = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 等级")[0]!;
    tag1Name.value = "暗巷情报";
    tag1Name.oninput?.({});
    tag1Level.value = "5";
    tag1Level.onchange?.({});

    // 2. 再点击 + TAG 添加第 2 个 TAG：第 1 个 TAG 必须保留原名与原等级
    findButtonsByText(editor.root, "+ TAG")[0]!.onclick?.({});
    tag1Name = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 名称")[0]!;
    tag1Level = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 等级")[0]!;
    const tag2Name = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 2 名称")[0]!;
    const tag2Level = findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 2 等级")[0]!;
    assert.equal(tag1Name.value, "暗巷情报");
    assert.equal(tag1Level.value, "5");
    assert.equal(tag2Name.value, "");
    assert.equal(tag2Level.value, "1");

    // 3. 填写第 2 个 TAG 后再添加第 3 个 TAG，前两个均完整保留
    tag2Name.value = "盗贼工会";
    tag2Name.oninput?.({});
    tag2Level.value = "3";
    tag2Level.onchange?.({});
    findButtonsByText(editor.root, "+ TAG")[0]!.onclick?.({});

    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 名称")[0]!.value, "暗巷情报");
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 1 等级")[0]!.value, "5");
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 2 名称")[0]!.value, "盗贼工会");
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 2 等级")[0]!.value, "3");
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "TAG 3 名称")[0]!.value, "");

    // 4. 动态 level 规则与动态移速规则连续添加时同样保留第一条的 when 与数值
    findButtonsByText(editor.root, "+ 规则")[0]!.onclick?.({});
    const lv1When = findAll(editor.root, (n) => n.attrs["aria-label"] === "level 规则 1 条件")[0]!;
    const lv1Val = findAll(editor.root, (n) => n.attrs["aria-label"] === "level 规则 1 值")[0]!;
    lv1When.value = "world.time.hour >= 22";
    lv1When.oninput?.({});
    lv1Val.value = "4";
    lv1Val.oninput?.({});
    findButtonsByText(editor.root, "+ 规则")[0]!.onclick?.({});
    assert.equal(
      findAll(editor.root, (n) => n.attrs["aria-label"] === "level 规则 1 条件")[0]!.value,
      "world.time.hour >= 22",
    );
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "level 规则 1 值")[0]!.value, "4");

    findButtonsByText(editor.root, "+ 规则")[1]!.onclick?.({});
    const r1When = findAll(editor.root, (n) => n.attrs["aria-label"] === "移速规则 1 条件")[0]!;
    const r1Val = findAll(editor.root, (n) => n.attrs["aria-label"] === "移速规则 1 系数")[0]!;
    r1When.value = "world.weather == 'rain'";
    r1When.oninput?.({});
    r1Val.value = "0.6";
    r1Val.oninput?.({});

    findButtonsByText(editor.root, "+ 规则")[1]!.onclick?.({});
    assert.equal(
      findAll(editor.root, (n) => n.attrs["aria-label"] === "移速规则 1 条件")[0]!.value,
      "world.weather == 'rain'",
    );
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "移速规则 1 系数")[0]!.value, "0.6");
    assert.equal(findAll(editor.root, (n) => n.attrs["aria-label"] === "移速规则 2 条件")[0]!.value, "");

    editor.dispose();
  });
});

describe("maps-model 多地块合并、拓扑校验与 map-viewer 多地块渲染", () => {
  it("mergeRegions：合并两岸地块、保留主区域属性、重定向子区域与地点、防自环/跳级成环、Undo/Redo 与后端契约往返", () => {
    const model = createMapsModel({
      maps: [
        {
          id: "city",
          name: "河城",
          width: 400,
          height: 300,
          regions: [
            { id: "grand", name: "总督府域", polygon: makeRectPolygon(0, 0, 300, 300), level: 1 },
            { id: "mid", name: "中城", parentId: "grand", polygon: makeRectPolygon(20, 20, 200, 200), level: 2 },
            {
              id: "west",
              name: "西岸区",
              parentId: "mid",
              polygon: makeRectPolygon(30, 30, 60, 80),
              level: 3,
              tags: [{ name: "商业", level: 5 }],
              description: "西岸集市",
            },
            { id: "east", name: "东岸区", parentId: "mid", polygon: makeRectPolygon(110, 30, 60, 80), level: 4 },
            { id: "east_sub", name: "东岸码头街", parentId: "east", polygon: makeRectPolygon(120, 40, 20, 20), level: 5 },
          ],
          locations: [{ id: "dock", name: "东岸码头", x: 130, y: 50, regionId: "east" }],
        },
      ],
    });
    assert.equal(model.isDirty(), false);
    const res = model.mergeRegions("city", ["west", "east"], "west");
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.primaryRegionId, "west");
      assert.equal(res.mergedCount, 1);
      assert.equal(res.polygonCount, 2);
    }
    assert.equal(model.isDirty(), true);
    const mapAfter = model.getMap("city")!;
    const west = mapAfter.regions.find((r) => r.id === "west")!;
    assert.equal(west.name, "西岸区");
    assert.equal(west.level, 3);
    assert.equal(west.description, "西岸集市");
    assert.deepEqual(west.tags, [{ name: "商业", level: 5 }]);
    assert.equal(regionPolygonsOf(west).length, 2);
    assert.equal(regionArea(west), 9600);
    assert.equal(isPointInRegion({ x: 140, y: 70 }, west), true);
    assert.equal(isPointInRegion({ x: 100, y: 70 }, west), false);
    assert.equal(mapAfter.regions.some((r) => r.id === "east"), false);
    assert.equal(mapAfter.regions.find((r) => r.id === "east_sub")!.parentId, "west");
    assert.equal(mapAfter.locations.find((l) => l.id === "dock")!.regionId, "west");
    assert.deepEqual(model.getSelectedEntity(), { kind: "region", id: "west" });

    // 序列化通过后端 parseMapsRegistry，且未合并区域省略 extraPolygons
    const payload = model.toPayload();
    const parsed = parseMapsRegistry(payload);
    const parsedWest = parsed.maps[0]!.regions.find((r) => r.id === "west")!;
    assert.equal(parsedWest.extraPolygons?.length, 1);
    const parsedMid = payload.maps[0]!.regions.find((r) => r.id === "mid")!;
    assert.equal(Object.hasOwn(parsedMid, "extraPolygons"), false);

    // Undo / Redo 完整还原
    assert.equal(model.undo(), true);
    assert.equal(model.getMap("city")!.regions.length, 5);
    assert.equal(model.getMap("city")!.locations[0]!.regionId, "east");
    assert.equal(model.getMap("city")!.regions.find((r) => r.id === "west")!.extraPolygons?.length ?? 0, 0);
    assert.equal(model.redo(), true);
    assert.equal(model.getMap("city")!.regions.length, 4);

    // 跳级合并（grand -> mid -> west，直接合并 [west, grand] 跳过 mid）不得形成环
    const skipRes = model.mergeRegions("city", ["west", "grand"], "west");
    assert.equal(skipRes.ok, true);
    const skippedMap = model.getMap("city")!;
    assert.equal(skippedMap.regions.find((r) => r.id === "mid")!.parentId, null);
    assert.equal(skippedMap.regions.find((r) => r.id === "west")!.parentId, "mid");
    assert.equal(model.validate().ok, true);

    // 附加地块顶点编辑 + 整体平移所有地块
    assert.equal(model.moveRegionVertex("city", "west", 0, 115, 35, 1), true);
    assert.deepEqual(model.getMap("city")!.regions.find((r) => r.id === "west")!.extraPolygons![0]![0], {
      x: 115,
      y: 35,
    });
    const beforeShiftMain = model.getMap("city")!.regions.find((r) => r.id === "west")!.polygon[0]!.x;
    const beforeShiftExtra = model.getMap("city")!.regions.find((r) => r.id === "west")!.extraPolygons![0]![0]!.x;
    assert.equal(model.translateRegionPolygon("city", "west", 10, 0), true);
    assert.equal(model.getMap("city")!.regions.find((r) => r.id === "west")!.polygon[0]!.x, beforeShiftMain + 10);
    assert.equal(
      model.getMap("city")!.regions.find((r) => r.id === "west")!.extraPolygons![0]![0]!.x,
      beforeShiftExtra + 10,
    );
  });

  it("validate() 与 findRegionOverlaps 拦截非父子区域交叉并列出区域名", () => {
    const model = createMapsModel({
      maps: [
        {
          id: "m",
          name: "测试图",
          width: 200,
          height: 200,
          regions: [
            { id: "a", name: "甲区", polygon: makeRectPolygon(0, 0, 80, 80), level: 1 },
            { id: "b", name: "乙区", polygon: makeRectPolygon(40, 40, 80, 80), level: 1 },
          ],
          locations: [],
        },
      ],
    });
    assert.equal(findRegionOverlaps(model.getMap("m")).length, 1);
    const v = model.validate();
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.includes("甲区") && e.includes("乙区")));
  });

  it("map-viewer 渲染区域的全部地块（polygon + extraPolygons）到同一 <g> 分组", async () => {
    const findAll = (node: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] => {
      if (pred(node)) out.push(node);
      for (const child of node.children) findAll(child, pred, out);
      return out;
    };
    const viewer = createMapViewerView({
      el: makeStubNode,
      api: async () => ({
        enabled: true,
        clock: 0,
        maps: [
          {
            id: "river",
            name: "河畔城",
            width: 300,
            height: 200,
            regions: [
              {
                id: "bank",
                name: "双岸区",
                parentId: null,
                polygon: makeRectPolygon(10, 10, 60, 80),
                extraPolygons: [makeRectPolygon(120, 10, 60, 80)],
                level: 2,
                effectiveLevel: 2,
                depth: 0,
                passable: true,
                requiredAbilities: [],
                speedFactor: 1,
              },
            ],
            roads: [],
            barriers: [],
            junctions: [],
            locations: [],
            characters: [],
          },
        ],
      }),
    });
    await viewer.load();
    const regionGroups = findAll(
      viewer.root,
      (n) => n.tagName === "g" && n.attrs["data-region-id"] === "bank",
    );
    assert.equal(regionGroups.length, 1);
    const polys = findAll(regionGroups[0]!, (n) => n.tagName === "polygon");
    assert.equal(polys.length, 2);
    assert.deepEqual(
      polys.map((p) => p.attrs["data-poly-index"]),
      ["0", "1"],
    );
    viewer.dispose();
  });
});
