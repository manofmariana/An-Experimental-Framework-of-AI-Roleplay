import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMapsRegistry } from "../src/vars/maps.js";
// @ts-expect-error 纯 ESM 前端模块（由 .d.ts 覆盖 maps-model，map-viewer 无单独 .d.ts）
import { createMapViewerView, sortRegionsByDepth } from "../web/views/map-viewer.js";
import {
  DEFAULT_MAP_BINDINGS,
  computeClientRegionLevelPreview,
  createMapsModel,
  getDescendantRegionIds,
  isSafeMapAssetFilename,
  makeRectPolygon,
  polygonCentroid,
  polygonToSvgPoints,
} from "../web/views/maps-model.js";

/** 极简 DOM 桩（零浏览器依赖，覆盖 createMapViewerView 用到的接口）。 */
interface StubNode {
  tagName: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  hidden: boolean;
  disabled: boolean;
  selected: boolean;
  children: StubNode[];
  attrs: Record<string, string>;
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
    hidden: false,
    disabled: false,
    selected: false,
    children: [],
    attrs: {},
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
});
