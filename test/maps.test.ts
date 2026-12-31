/**
 * 坐标地图契约与空间几何引擎单元测试（unit 层，严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_MAP_BINDINGS,
  EMPTY_MAPS_REGISTRY,
  distanceBetween,
  findContainingRegions,
  isPointInPolygon,
  isSafeMapAssetFilename,
  mimeTypeForMapAsset,
  parseMapsRegistry,
  polygonArea,
  regionChain,
  regionDepth,
  resolveCharacterMapPosition,
  resolveLocationEffectiveLevel,
  resolveMapRoadPoints,
  scaffoldMapBindingsIntoTemplate,
  type MapDefinition,
  type MapPoint,
} from "../src/vars/maps.js";

const RECT_0_100: MapPoint[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

const CONCAVE_L: MapPoint[] = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 4 },
  { x: 4, y: 4 },
  { x: 4, y: 10 },
  { x: 0, y: 10 },
];

function sampleMap(): MapDefinition {
  return {
    id: "mainland",
    name: "主大陆",
    width: 1000,
    height: 800,
    background: "mainland.png",
    roads: [],
    junctions: [],
    regions: [
      {
        id: "r-outer",
        name: "北境",
        polygon: [
          { x: 0, y: 0 },
          { x: 500, y: 0 },
          { x: 500, y: 500 },
          { x: 0, y: 500 },
        ],
        level: 3,
        description: "辽阔的寒冷边境",
      },
      {
        id: "r-city",
        name: "霜港城",
        parentId: "r-outer",
        polygon: [
          { x: 100, y: 100 },
          { x: 300, y: 100 },
          { x: 300, y: 300 },
          { x: 100, y: 300 },
        ],
        level: 5,
      },
      {
        id: "r-secret-vault",
        name: "密库",
        parentId: "r-city",
        polygon: [
          { x: 150, y: 150 },
          { x: 200, y: 150 },
          { x: 200, y: 200 },
          { x: 150, y: 200 },
        ],
        level: 10,
        tags: [{ name: "秘密", level: 12 }],
      },
      {
        // 同深度 (depth=1) 重叠但面积更小的子区域
        id: "r-market-small",
        name: "老街市集",
        parentId: "r-outer",
        polygon: [
          { x: 120, y: 120 },
          { x: 140, y: 120 },
          { x: 140, y: 140 },
          { x: 120, y: 140 },
        ],
        level: 2,
      },
    ],
    locations: [
      {
        id: "loc-inn",
        name: "白鸥旅店",
        x: 130,
        y: 130,
      },
      {
        id: "loc-tower",
        name: "观星塔",
        x: 260,
        y: 260,
        level: 8,
      },
      {
        id: "loc-explicit",
        name: "远哨站",
        x: 800,
        y: 700,
        regionId: "r-outer",
      },
      {
        id: "loc-wild",
        name: "荒野营地",
        x: 900,
        y: 700,
      },
    ],
  };
}

describe("parseMapsRegistry 契约与语义校验", () => {
  it("缺省 bindings 自动补齐 DEFAULT_MAP_BINDINGS；合法多级嵌套区域通过", () => {
    const parsed = parseMapsRegistry({ maps: [sampleMap()] });
    assert.deepEqual(parsed.bindings, DEFAULT_MAP_BINDINGS);
    assert.equal(parsed.maps.length, 1);
    assert.equal(parsed.maps[0]!.regions.length, 4);
    assert.deepEqual(EMPTY_MAPS_REGISTRY.bindings, DEFAULT_MAP_BINDINGS);
    assert.deepEqual(EMPTY_MAPS_REGISTRY.maps, []);
  });

  it("允许自由 TAG 名 1..19 级；拒绝越界等级（0 / 20）与多余字段", () => {
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "m",
            name: "M",
            width: 100,
            height: 100,
            regions: [
              { id: "r", name: "R", polygon: RECT_0_100, level: 1, tags: [{ name: "禁忌", level: 20 }] },
            ],
            locations: [],
          },
        ],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "m",
            name: "M",
            width: 100,
            height: 100,
            regions: [
              { id: "r", name: "R", polygon: RECT_0_100, level: 1, tags: [{ name: "禁忌", level: 0 }] },
            ],
            locations: [],
          },
        ],
      }),
    );
    assert.throws(() => parseMapsRegistry({ maps: [], extra: 1 }));
  });

  it("拒绝重复地图 ID / 区域 ID / 地点 ID", () => {
    const m = sampleMap();
    assert.throws(() => parseMapsRegistry({ maps: [m, m] }), /地图 ID 重复/);
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...m, regions: [m.regions[0]!, m.regions[0]!] }],
        }),
      /区域 ID 重复/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...m, locations: [m.locations[0]!, m.locations[0]!] }],
        }),
      /地点 ID 重复/,
    );
  });

  it("拒绝悬空 parentId / regionId 与区域父子循环引用（含自环）", () => {
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              regions: [{ id: "r1", name: "R1", parentId: "missing", polygon: RECT_0_100, level: 1 }],
              locations: [],
            },
          ],
        }),
      /不存在的父区域/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              regions: [{ id: "r1", name: "R1", parentId: "r1", polygon: RECT_0_100, level: 1 }],
              locations: [],
            },
          ],
        }),
      /循环引用/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              regions: [
                { id: "a", name: "A", parentId: "b", polygon: RECT_0_100, level: 1 },
                { id: "b", name: "B", parentId: "a", polygon: RECT_0_100, level: 2 },
              ],
              locations: [],
            },
          ],
        }),
      /循环引用/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              regions: [],
              locations: [{ id: "l1", name: "L1", x: 1, y: 1, regionId: "ghost" }],
            },
          ],
        }),
      /不存在的区域/,
    );
  });

  it("拒绝非法底图文件名（路径穿越/分隔符/非法扩展名）", () => {
    for (const bad of ["../a.png", "sub/a.png", "sub\\a.png", "a.gif", "a.svg", ".png", "a.png\0"]) {
      assert.equal(isSafeMapAssetFilename(bad), false, `应拒绝 ${JSON.stringify(bad)}`);
      assert.throws(() =>
        parseMapsRegistry({
          maps: [{ id: "m", name: "M", width: 10, height: 10, background: bad }],
        }),
      );
    }
    for (const good of ["world.png", "city.jpg", "map.JPEG", "bg-01.webp"]) {
      assert.equal(isSafeMapAssetFilename(good), true);
      assert.ok(mimeTypeForMapAsset(good) !== null);
    }
  });
});

describe("parseMapsRegistry 标签微调契约", () => {
  it("区域、道路、地点支持可选 labelOffset（允许负数）与 labelHidden，并向后兼容缺省", () => {
    const map = sampleMap();
    map.regions[0]!.labelOffset = { x: -12.5, y: 8 };
    map.regions[0]!.labelHidden = true;
    map.regions[1]!.labelOffset = { x: 0, y: -4 };
    map.roads = [
      {
        id: "road-1",
        name: "北境大道",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        labelOffset: { x: -3, y: 2.5 },
        labelHidden: true,
      },
    ];
    map.locations[0]!.labelOffset = { x: 6, y: -7 };
    map.locations[0]!.labelHidden = true;

    const parsed = parseMapsRegistry({ maps: [map] });
    const region = parsed.maps[0]!.regions[0]!;
    const road = parsed.maps[0]!.roads[0]!;
    const location = parsed.maps[0]!.locations[0]!;
    assert.deepEqual(region.labelOffset, { x: -12.5, y: 8 });
    assert.equal(region.labelHidden, true);
    assert.deepEqual(parsed.maps[0]!.regions[1]!.labelOffset, { x: 0, y: -4 });
    assert.equal(parsed.maps[0]!.regions[1]!.labelHidden, undefined);
    assert.deepEqual(road.labelOffset, { x: -3, y: 2.5 });
    assert.equal(road.labelHidden, true);
    assert.deepEqual(location.labelOffset, { x: 6, y: -7 });
    assert.equal(location.labelHidden, true);

    // 旧数据不含标签字段仍照常解析
    const legacy = parseMapsRegistry({ maps: [sampleMap()] });
    assert.equal(legacy.maps[0]!.regions[0]!.labelOffset, undefined);
    assert.equal(legacy.maps[0]!.regions[0]!.labelHidden, undefined);
    assert.equal(legacy.maps[0]!.locations[0]!.labelOffset, undefined);
    assert.equal(legacy.maps[0]!.locations[0]!.labelHidden, undefined);
  });

  it("拒绝非法 labelOffset（非有限数/多余字段/字符串）与非法 labelHidden", () => {
    const base = sampleMap();
    const withRegion = (extra: Record<string, unknown>) => ({
      ...base,
      regions: [{ ...base.regions[0]!, ...extra }],
    });
    assert.throws(() =>
      parseMapsRegistry({
        maps: [withRegion({ labelOffset: { x: Number.POSITIVE_INFINITY, y: 0 } })],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [withRegion({ labelOffset: { x: Number.NaN, y: 1 } })],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [withRegion({ labelOffset: { x: 1, y: 2, z: 3 } })],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [withRegion({ labelOffset: { x: "1", y: 2 } })],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [withRegion({ labelHidden: "yes" })],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            ...base,
            locations: [{ ...base.locations[0]!, labelOffset: { x: Number.NaN, y: 0 } }],
          },
        ],
      }),
    );
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            ...base,
            roads: [
              {
                id: "r",
                name: "R",
                points: [
                  { x: 0, y: 0 },
                  { x: 1, y: 1 },
                ],
                labelOffset: { x: 0, y: Number.POSITIVE_INFINITY },
              },
            ],
          },
        ],
      }),
    );
  });
});

describe("空间几何与区域层级查询", () => {
  it("isPointInPolygon 覆盖内部 / 外部 / 边上 / 顶点 / 凹多边形", () => {
    assert.equal(isPointInPolygon({ x: 50, y: 50 }, RECT_0_100), true);
    assert.equal(isPointInPolygon({ x: 150, y: 50 }, RECT_0_100), false);
    assert.equal(isPointInPolygon({ x: 0, y: 50 }, RECT_0_100), true, "左边界");
    assert.equal(isPointInPolygon({ x: 50, y: 100 }, RECT_0_100), true, "上边界");
    assert.equal(isPointInPolygon({ x: 100, y: 100 }, RECT_0_100), true, "顶点");
    // 凹 L 形
    assert.equal(isPointInPolygon({ x: 2, y: 8 }, CONCAVE_L), true);
    assert.equal(isPointInPolygon({ x: 8, y: 2 }, CONCAVE_L), true);
    assert.equal(isPointInPolygon({ x: 8, y: 8 }, CONCAVE_L), false, "凹口外部");
    assert.equal(isPointInPolygon({ x: 4, y: 4 }, CONCAVE_L), true, "内凹拐角顶点");
  });

  it("polygonArea 鞋带公式准确", () => {
    assert.equal(polygonArea(RECT_0_100), 10000);
    assert.equal(polygonArea(CONCAVE_L), 10 * 10 - 6 * 6);
  });

  it("regionDepth / regionChain / findContainingRegions 按深度降序、面积升序排序", () => {
    const map = sampleMap();
    assert.equal(regionDepth(map, "r-outer"), 0);
    assert.equal(regionDepth(map, "r-city"), 1);
    assert.equal(regionDepth(map, "r-secret-vault"), 2);
    assert.equal(regionDepth(map, "missing"), -1);
    assert.deepEqual(
      regionChain(map, "r-secret-vault").map((r) => r.id),
      ["r-outer", "r-city", "r-secret-vault"],
    );

    // 落在 r-secret-vault 内：包含 r-secret-vault(depth 2) > r-city(depth 1) > r-outer(depth 0)
    assert.deepEqual(
      findContainingRegions(map, { x: 175, y: 175 }).map((r) => r.id),
      ["r-secret-vault", "r-city", "r-outer"],
    );

    // 落在 r-market-small 与 r-city 重叠处（同为 depth=1，但 r-market-small 面积 400 < r-city 面积 40000）
    assert.deepEqual(
      findContainingRegions(map, { x: 130, y: 130 }).map((r) => r.id),
      ["r-market-small", "r-city", "r-outer"],
    );
  });

  it("resolveLocationEffectiveLevel：显式 level 优先，缺省继承最内层区域", () => {
    const map = sampleMap();
    const inn = resolveLocationEffectiveLevel(map, map.locations[0]!);
    assert.equal(inn.level, 2);
    assert.deepEqual(inn.regionChain.map((r) => r.id), ["r-outer", "r-market-small"]);

    const tower = resolveLocationEffectiveLevel(map, map.locations[1]!);
    assert.equal(tower.level, 8);
    assert.deepEqual(tower.regionChain.map((r) => r.id), ["r-outer", "r-city"]);

    const explicit = resolveLocationEffectiveLevel(map, map.locations[2]!);
    assert.equal(explicit.level, 3);
    assert.deepEqual(explicit.regionChain.map((r) => r.id), ["r-outer"]);

    const wild = resolveLocationEffectiveLevel(map, map.locations[3]!);
    assert.equal(wild.level, null);
    assert.deepEqual(wild.regionChain, []);
  });

  it("distanceBetween 欧氏距离", () => {
    assert.equal(distanceBetween({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  });
});

describe("道路连接点与显式顶点绑定契约", () => {
  function topologyMap(overrides: Partial<MapDefinition> = {}): MapDefinition {
    return {
      id: "topo",
      name: "拓扑图",
      width: 400,
      height: 300,
      roads: [],
      junctions: [],
      regions: [],
      locations: [],
      ...overrides,
    };
  }

  it("解析合法 junctions 与 pointRefs，并保留旧格式缺省", () => {
    const raw = {
      maps: [
        {
          id: "m",
          name: "M",
          width: 400,
          height: 300,
          junctions: [
            { id: "j1", x: 100, y: 100, name: "冷山北口" },
            { id: "j2", x: 400, y: 300 },
          ],
          locations: [{ id: "l1", name: "学府南桥", x: 0, y: 0 }],
          roads: [
            {
              id: "r1",
              name: "主路",
              points: [
                { x: 0, y: 0 },
                { x: 100, y: 100 },
                { x: 200, y: 100 },
              ],
              pointRefs: [{ kind: "location", id: "l1" }, { kind: "junction", id: "j1" }, null],
            },
          ],
        },
      ],
    };
    const parsed = parseMapsRegistry(raw);
    const map = parsed.maps[0]!;
    assert.deepEqual(map.junctions, [
      { id: "j1", x: 100, y: 100, name: "冷山北口" },
      { id: "j2", x: 400, y: 300 },
    ]);
    assert.deepEqual(map.roads[0]!.pointRefs, [
      { kind: "location", id: "l1" },
      { kind: "junction", id: "j1" },
      null,
    ]);

    const legacy = parseMapsRegistry({
      maps: [
        {
          id: "old",
          name: "旧图",
          width: 100,
          height: 100,
          roads: [{ id: "r", name: "R", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }],
        },
      ],
    });
    assert.deepEqual(legacy.maps[0]!.junctions, []);
    assert.equal(legacy.maps[0]!.roads[0]!.pointRefs, undefined);
  });

  it("拒绝重复/越界 junction、长度不匹配 pointRefs 与悬空引用", () => {
    const base = {
      id: "m",
      name: "M",
      width: 400,
      height: 300,
      locations: [{ id: "l1", name: "L1", x: 10, y: 10 }],
      junctions: [{ id: "j1", x: 100, y: 100, name: "J1" }],
    };
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, junctions: [{ id: "j1", x: 1, y: 1 }, { id: "j1", x: 2, y: 2 }] }],
        }),
      /连接点 ID 重复/,
    );
    for (const bad of [
      { id: "j1", x: -1, y: 0 },
      { id: "j1", x: 401, y: 0 },
      { id: "j1", x: 0, y: -1 },
      { id: "j1", x: 0, y: 301 },
    ]) {
      assert.throws(
        () => parseMapsRegistry({ maps: [{ ...base, junctions: [bad] }] }),
        /连接点.*超出地图范围/,
      );
    }
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, roads: [{ id: "r", name: "R", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], pointRefs: [null] }] }],
        }),
      /pointRefs 长度/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              ...base,
              roads: [
                {
                  id: "r",
                  name: "R",
                  points: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
                  pointRefs: [{ kind: "location", id: "ghost" }, null],
                },
              ],
            },
          ],
        }),
      /不存在的地点/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              ...base,
              roads: [
                {
                  id: "r",
                  name: "R",
                  points: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
                  pointRefs: [null, { kind: "junction", id: "ghost" }],
                },
              ],
            },
          ],
        }),
      /不存在的连接点/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              ...base,
              roads: [
                {
                  id: "r",
                  name: "R",
                  points: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
                  pointRefs: [{ kind: "other", id: "l1" }, null],
                },
              ],
            },
          ],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, locations: [{ id: "l1", name: "L1", x: 500, y: 10 }] }],
        }),
      /地点.*超出地图范围/,
    );
  });

  it("resolveMapRoadPoints 取目标当前坐标，null 与失效引用回退裸坐标", () => {
    const map = topologyMap({
      junctions: [{ id: "j1", x: 100, y: 100 }],
      locations: [{ id: "l1", name: "L1", x: 50, y: 60 }],
      roads: [
        {
          id: "r",
          name: "R",
          points: [
            { x: 999, y: 999 },
            { x: 888, y: 888 },
            { x: 77, y: 88 },
          ],
          pointRefs: [{ kind: "location", id: "l1" }, { kind: "junction", id: "j1" }, null],
        },
      ],
    });
    assert.deepEqual(resolveMapRoadPoints(map, map.roads[0]!), [
      { x: 50, y: 60 },
      { x: 100, y: 100 },
      { x: 77, y: 88 },
    ]);
    const staleRefs = {
      points: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
        { x: 5, y: 6 },
      ],
      pointRefs: [
        { kind: "location" as const, id: "missing" },
        undefined as never,
        { kind: "junction" as const, id: "missing-j" },
      ],
    };
    assert.deepEqual(resolveMapRoadPoints(map, staleRefs), [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
      { x: 5, y: 6 },
    ]);
    const plain = topologyMap({
      roads: [{ id: "plain", name: "Plain", points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }],
    });
    assert.deepEqual(resolveMapRoadPoints(plain, plain.roads[0]!), [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });
});

describe("resolveCharacterMapPosition 与 scaffoldMapBindingsIntoTemplate", () => {
  it("支持外壳 { value } 坐标读取、无坐标时按 location.name 回退定位与邻近地点排序", () => {
    const registry = parseMapsRegistry({ maps: [sampleMap()] });

    // 外壳形式 + 显式坐标
    const byCoords = resolveCharacterMapPosition(
      {
        location: {
          name: { value: "街角", tags: [] },
          x: { value: 130, tags: [] },
          y: { value: 130, tags: [] },
        },
      },
      registry,
    );
    assert.equal(byCoords.source, "coordinates");
    assert.equal(byCoords.mapId, "mainland");
    assert.equal(byCoords.effectiveLevel, 2);
    assert.deepEqual(byCoords.regionChain.map((r) => r.id), ["r-outer", "r-market-small"]);
    assert.equal(byCoords.nearbyLocations[0]!.location.id, "loc-inn");
    assert.equal(byCoords.nearbyLocations[0]!.distance, 0);

    // 原始标量 + 无坐标按地点名回退
    const byName = resolveCharacterMapPosition(
      { location: { name: "观星塔" } },
      registry,
    );
    assert.equal(byName.source, "location_name");
    assert.equal(byName.x, 260);
    assert.equal(byName.y, 260);
    assert.equal(byName.effectiveLevel, 8);
    assert.deepEqual(byName.regionChain.map((r) => r.id), ["r-outer", "r-city"]);

    // 未知地点且无坐标
    const none = resolveCharacterMapPosition({ location: { name: "不存在之处" } }, registry);
    assert.equal(none.source, "none");
    assert.equal(none.x, null);
    assert.equal(none.nearbyLocations.length, 0);
  });

  it("scaffoldMapBindingsIntoTemplate 补齐缺失字段且绝不覆盖已有声明", () => {
    const original = {
      world: { children: {} },
      character: {
        children: {
          location: {
            children: {
              x: { valueType: "number", required: true },
              custom: "string",
            },
          },
        },
      },
      types: {},
    };
    const next = scaffoldMapBindingsIntoTemplate(original);
    const charChildren = (next["character"] as { children: Record<string, unknown> }).children;
    const locChildren = (charChildren["location"] as { children: Record<string, unknown> }).children;

    // 已有声明原样保留
    assert.deepEqual(locChildren["x"], { valueType: "number", required: true });
    assert.equal(locChildren["custom"], "string");
    // 缺失字段按类型补入
    assert.equal(locChildren["y"], "number");
    assert.equal(locChildren["level"], "number");
    assert.equal(locChildren["region"], "string");
    assert.equal(locChildren["map_id"], "string");
    // 纯函数不修改入参
    assert.equal(
      "y" in (original.character.children.location.children as Record<string, unknown>),
      false,
    );
  });
});
