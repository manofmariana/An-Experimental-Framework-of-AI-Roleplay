/**
 * 坐标地图契约与空间几何引擎单元测试（unit 层，严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_MAP_BINDINGS,
  EMPTY_MAPS_REGISTRY,
  MapDistanceUnitSchema,
  MapSpeedUnitSchema,
  distanceBetween,
  distanceUnitToMeters,
  findContainingRegions,
  findRegionOverlaps,
  formatDistanceInUnit,
  formatScaledDistance,
  isPointInPolygon,
  isPointInRegion,
  isSafeMapAssetFilename,
  mimeTypeForMapAsset,
  parseMapsRegistry,
  polygonArea,
  regionArea,
  regionChain,
  regionDepth,
  regionPolygonsOf,
  resolveCharacterMapPosition,
  resolveLocationEffectiveLevel,
  resolveMapRoadPoints,
  resolveMapTravelScale,
  scaffoldMapBindingsIntoTemplate,
  speedUnitToMetersPerMinute,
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
    barriers: [],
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
      barriers: [],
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

  it("location.coords 非空且末项有效时优先读取末项 map_id/x/y；空/非法 coords 回退旧扁平字段", () => {
    const registry = parseMapsRegistry({ maps: [sampleMap()] });
    // 旧扁平字段故意指向另一张图/另一坐标：优先采信 coords 末项（外壳数组形态）
    const byCoords = resolveCharacterMapPosition(
      {
        location: {
          name: { value: "老街市集", tags: [] },
          map_id: { value: "ghost_map", tags: [] },
          x: { value: 999, tags: [] },
          y: { value: 999, tags: [] },
          coords: {
            value: [
              { map_id: "mainland", x: 10, y: 10, regions: ["北境"] },
              { map_id: "mainland", x: 130, y: 130, regions: ["北境", "老街市集"] },
            ],
            tags: [],
          },
        },
      },
      registry,
    );
    assert.equal(byCoords.source, "coordinates");
    assert.equal(byCoords.mapId, "mainland");
    assert.equal(byCoords.x, 130);
    assert.equal(byCoords.y, 130);
    assert.deepEqual(byCoords.regionChain.map((r) => r.id), ["r-outer", "r-market-small"]);

    // 裸数组 + 外壳元素字段同样可读
    const bare = resolveCharacterMapPosition(
      {
        location: {
          name: "古井",
          coords: [
            {
              map_id: { value: "mainland", tags: [] },
              x: { value: 260, tags: [] },
              y: { value: 260, tags: [] },
              regions: { value: ["北境"], tags: [] },
            },
          ],
        },
      },
      registry,
    );
    assert.equal(bare.mapId, "mainland");
    assert.equal(bare.x, 260);
    assert.equal(bare.y, 260);

    // coords 为空或末项非法 → 回退旧扁平 map_id/x/y
    const fallback = resolveCharacterMapPosition(
      {
        location: {
          name: "街角",
          map_id: "mainland",
          x: 130,
          y: 130,
          coords: [{ map_id: "mainland", x: "bad", y: 130, regions: [] }],
        },
      },
      registry,
    );
    assert.equal(fallback.mapId, "mainland");
    assert.equal(fallback.x, 130);
    assert.equal(fallback.y, 130);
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

describe("距离/速度单位扩展与不可通行线契约", () => {
  it("MapDistanceUnitSchema 支持 cm/m/km，MapSpeedUnitSchema 支持四种速度单位并拒绝非法值", () => {
    for (const unit of ["cm", "m", "km"] as const) {
      assert.equal(MapDistanceUnitSchema.parse(unit), unit);
    }
    assert.throws(() => MapDistanceUnitSchema.parse("mm"));
    for (const unit of ["km/h", "m/min", "m/s", "km/min"] as const) {
      assert.equal(MapSpeedUnitSchema.parse(unit), unit);
    }
    assert.throws(() => MapSpeedUnitSchema.parse("mph"));
    assert.throws(() => MapSpeedUnitSchema.parse("m/h"));

    assert.equal(distanceUnitToMeters("cm"), 0.01);
    assert.equal(distanceUnitToMeters("m"), 1);
    assert.equal(distanceUnitToMeters("km"), 1000);

    assert.equal(speedUnitToMetersPerMinute("km/h"), 1000 / 60);
    assert.equal(speedUnitToMetersPerMinute("m/min"), 1);
    assert.equal(speedUnitToMetersPerMinute("m/s"), 60);
    assert.equal(speedUnitToMetersPerMinute("km/min"), 1000);
  });

  it("resolveMapTravelScale 返回速度单位与米/分钟换算，并覆盖 cm/m/km 及显式 speedUnit", () => {
    assert.deepEqual(resolveMapTravelScale({}), {
      hasScale: false,
      travelUnit: null,
      mapUnit: null,
      unitsPerPixelInTravelUnit: 1,
      metersPerPixel: null,
      speedUnit: null,
      speedUnitMetersPerMinute: 1,
    });
    assert.deepEqual(resolveMapTravelScale({}, { speedUnit: "km/h" }), {
      hasScale: false,
      travelUnit: null,
      mapUnit: null,
      unitsPerPixelInTravelUnit: 1,
      metersPerPixel: null,
      speedUnit: null,
      speedUnitMetersPerMinute: 1,
    });

    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 50, unit: "cm" } }), {
      hasScale: true,
      travelUnit: "cm",
      mapUnit: "cm",
      unitsPerPixelInTravelUnit: 50,
      metersPerPixel: 0.5,
      speedUnit: "m/min",
      speedUnitMetersPerMinute: 1,
    });
    assert.deepEqual(
      resolveMapTravelScale(
        { scale: { unitsPerPixel: 50, unit: "cm" } },
        { distanceUnit: "m", speedUnit: "km/h" },
      ),
      {
        hasScale: true,
        travelUnit: "m",
        mapUnit: "cm",
        unitsPerPixelInTravelUnit: 0.5,
        metersPerPixel: 0.5,
        speedUnit: "km/h",
        speedUnitMetersPerMinute: 1000 / 60,
      },
    );
    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 2.5, unit: "m" } }), {
      hasScale: true,
      travelUnit: "m",
      mapUnit: "m",
      unitsPerPixelInTravelUnit: 2.5,
      metersPerPixel: 2.5,
      speedUnit: "m/min",
      speedUnitMetersPerMinute: 1,
    });
    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 2.5, unit: "m" } }, { speedUnit: "m/s" }), {
      hasScale: true,
      travelUnit: "m",
      mapUnit: "m",
      unitsPerPixelInTravelUnit: 2.5,
      metersPerPixel: 2.5,
      speedUnit: "m/s",
      speedUnitMetersPerMinute: 60,
    });
    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 2.5, unit: "m" } }, { distanceUnit: "km" }), {
      hasScale: true,
      travelUnit: "km",
      mapUnit: "m",
      unitsPerPixelInTravelUnit: 0.0025,
      metersPerPixel: 2.5,
      speedUnit: "m/min",
      speedUnitMetersPerMinute: 1,
    });
    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 0.5, unit: "km" } }), {
      hasScale: true,
      travelUnit: "km",
      mapUnit: "km",
      unitsPerPixelInTravelUnit: 0.5,
      metersPerPixel: 500,
      speedUnit: "m/min",
      speedUnitMetersPerMinute: 1,
    });
  });

  it("cm 地图格式化：不足 1 m 输出 cm（去除多余 .0），1..999 m 输出 m，≥1000 m 输出 km；m/km 规则不变", () => {
    const cmMap = { scale: { unitsPerPixel: 50, unit: "cm" as const } };
    assert.equal(formatScaledDistance(0.9, cmMap), "45 cm");
    assert.equal(formatScaledDistance(1, cmMap), "50 cm");
    assert.equal(formatScaledDistance(2, cmMap), "1 m");
    assert.equal(formatScaledDistance(40, cmMap), "20 m");
    assert.equal(formatScaledDistance(2000, cmMap), "1 km");

    assert.equal(formatDistanceInUnit(45, "cm"), "45 cm");
    assert.equal(formatDistanceInUnit(1, "cm"), "1 cm");
    assert.equal(formatDistanceInUnit(100, "cm"), "1 m");
    assert.equal(formatDistanceInUnit(150, "cm"), "1.5 m");
    assert.equal(formatDistanceInUnit(100000, "cm"), "1 km");

    // m / km 既有规则保持：不足 1000 m 以 m 输出，≥1000 m 以 km 输出
    assert.equal(formatDistanceInUnit(0.45, "m"), "0.5 m");
    assert.equal(formatDistanceInUnit(320, "m"), "320 m");
    assert.equal(formatDistanceInUnit(1420, "m"), "1.42 km");
    assert.equal(formatDistanceInUnit(0.32, "km"), "320 m");
    assert.equal(formatDistanceInUnit(1.42, "km"), "1.42 km");
    assert.equal(formatScaledDistance(128, { scale: { unitsPerPixel: 2.5, unit: "m" } }), "320 m");
    assert.equal(formatScaledDistance(568, { scale: { unitsPerPixel: 2.5, unit: "m" } }), "1.42 km");
  });

  it("travel 配置接受 speedUnit 与 cm 比例尺，非法速度单位被拒绝", () => {
    const parsed = parseMapsRegistry({
      travel: {
        baseSpeed: 6,
        groupSpeedMode: "min",
        distanceUnit: "m",
        speedUnit: "km/h",
        roadSnapMaxDistance: 40,
      },
      maps: [
        {
          id: "harbor",
          name: "港区",
          width: 100,
          height: 100,
          scale: { unitsPerPixel: 50, unit: "cm" },
        },
      ],
    });
    assert.equal(parsed.travel?.speedUnit, "km/h");
    assert.equal(parsed.maps[0]!.scale?.unit, "cm");
    assert.throws(
      () => parseMapsRegistry({ travel: { speedUnit: "mph" }, maps: [] }),
      /Invalid enum value|Invalid option/,
    );
  });

  it("barriers 缺省空数组向后兼容；完整字段解析并保留顺序", () => {
    const legacy = parseMapsRegistry({ maps: [sampleMap()] });
    assert.deepEqual(legacy.maps[0]!.barriers, []);

    const abilities = { abilities: { 飞行: { id: "飞行" } }, channels: {} };
    const parsed = parseMapsRegistry(
      {
        maps: [
          {
            id: "fort",
            name: "要塞",
            width: 500,
            height: 500,
            barriers: [
              {
                id: "inner_wall",
                name: "内城墙",
                points: [
                  { x: 200, y: 0 },
                  { x: 200, y: 300 },
                  { x: 400, y: 300 },
                ],
                passable: false,
                passableWhen: "world.gateOpen == true",
                requiredAbilities: ["飞行"],
                labelOffset: { x: 4, y: -6 },
                labelHidden: true,
                description: "分隔内外城的高墙",
                tags: [{ name: "城墙情报", level: 5 }],
              },
              {
                id: "river",
                name: "护城河",
                points: [
                  { x: 0, y: 450 },
                  { x: 500, y: 450 },
                ],
                passable: true,
              },
            ],
          },
        ],
      },
      abilities,
    );
    const barriers = parsed.maps[0]!.barriers;
    assert.equal(barriers.length, 2);
    assert.equal(barriers[0]!.id, "inner_wall");
    assert.equal(barriers[0]!.name, "内城墙");
    assert.deepEqual(barriers[0]!.points, [
      { x: 200, y: 0 },
      { x: 200, y: 300 },
      { x: 400, y: 300 },
    ]);
    assert.equal(barriers[0]!.passable, false);
    assert.equal(barriers[0]!.passableWhen, "world.gateOpen == true");
    assert.deepEqual(barriers[0]!.requiredAbilities, ["飞行"]);
    assert.deepEqual(barriers[0]!.labelOffset, { x: 4, y: -6 });
    assert.equal(barriers[0]!.labelHidden, true);
    assert.equal(barriers[0]!.description, "分隔内外城的高墙");
    assert.deepEqual(barriers[0]!.tags, [{ name: "城墙情报", level: 5 }]);
    assert.equal(barriers[1]!.passable, true);
    assert.equal(barriers[1]!.passableWhen, undefined);
  });

  it("严格校验 barriers：唯一 ID、points≥2、表达式语法、能力登记与多余字段", () => {
    const base = { id: "m", name: "M", width: 100, height: 100 };
    const barrier = { id: "wall", name: "墙", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }] };

    assert.throws(
      () => parseMapsRegistry({ maps: [{ ...base, barriers: [barrier, barrier] }] }),
      /不可通行线 ID 重复/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ id: "wall", name: "墙", points: [{ x: 50, y: 0 }] }] }],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ ...barrier, passableWhen: "world.gateOpen ==" }] }],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ ...barrier, passableWhen: "1d20 > 10" }] }],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry(
          {
            maps: [{ ...base, barriers: [{ ...barrier, requiredAbilities: ["瞬移"] }] }],
          },
          { abilities: { 飞行: { id: "飞行" } }, channels: {} },
        ),
      /未登记的能力: 瞬移/,
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ ...barrier, extra: true }] }],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ id: "", name: "墙", points: barrier.points }] }],
        }),
    );
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ ...base, barriers: [{ id: "wall", name: "", points: barrier.points }] }],
        }),
    );

    // 空能力注册表跳过登记校验
    assert.doesNotThrow(() =>
      parseMapsRegistry(
        { maps: [{ ...base, barriers: [{ ...barrier, requiredAbilities: ["任意能力"] }] }] },
        { abilities: {}, channels: {} },
      ),
    );
  });
});

describe("多地块区域与非父子区域拓扑校验", () => {
  const sq = (x: number, y: number, w: number, h: number): MapPoint[] => [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];

  it("regionPolygonsOf / regionArea / isPointInRegion / findContainingRegions 支持河流切割多地块", () => {
    const west = sq(0, 0, 40, 100);
    const east = sq(60, 0, 40, 100); // 40..60 为河流缺口
    const registry = parseMapsRegistry({
      maps: [
        {
          id: "river_city",
          name: "河城",
          width: 200,
          height: 200,
          regions: [
            { id: "city", name: "河畔区", polygon: west, extraPolygons: [east], level: 2 },
            { id: "big", name: "大城区", polygon: sq(0, 0, 100, 100), level: 1 },
          ],
          locations: [],
        },
      ],
    });
    const map = registry.maps[0]!;
    const city = map.regions[0]!;
    assert.equal(regionPolygonsOf(city).length, 2);
    assert.equal(regionArea(city), 8000);
    assert.equal(isPointInRegion({ x: 20, y: 50 }, city), true);
    assert.equal(isPointInRegion({ x: 80, y: 50 }, city), true);
    assert.equal(isPointInRegion({ x: 50, y: 50 }, city), false);
    assert.equal(findContainingRegions(map, { x: 80, y: 50 })[0]?.id, "city");
    assert.equal(findContainingRegions(map, { x: 50, y: 50 })[0]?.id, "big");
    // 面积之和作为同深度排序依据
    const tieMap: MapDefinition = {
      ...map,
      regions: [
        { id: "multi", name: "双块区", polygon: sq(0, 0, 10, 10), extraPolygons: [sq(20, 0, 50, 10)], level: 1 },
        { id: "single", name: "单块区", polygon: sq(0, 0, 20, 10), level: 1 },
      ],
    };
    assert.deepEqual(
      findContainingRegions(tieMap, { x: 5, y: 5 }).map((r) => r.id),
      ["single", "multi"],
    );
    // extraPolygons 少于 3 点拒装
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "bad_extra",
            name: "坏图",
            width: 100,
            height: 100,
            regions: [
              { id: "r", name: "R", polygon: west, extraPolygons: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]], level: 1 },
            ],
            locations: [],
          },
        ],
      }),
    );
  });

  it("findRegionOverlaps：父子/祖孙、共享边/顶点、同区域多地块放行；交叉/包含/对角/重合拒绝", () => {
    // 父子 + 三层祖孙嵌套放行
    const nested: Pick<MapDefinition, "regions"> = {
      regions: [
        { id: "gp", name: "大陆", polygon: sq(0, 0, 200, 200), level: 1 },
        { id: "p", name: "王国", parentId: "gp", polygon: sq(20, 20, 120, 120), level: 2 },
        { id: "c", name: "王都", parentId: "p", polygon: sq(40, 40, 40, 40), level: 3 },
      ],
    };
    assert.deepEqual(findRegionOverlaps(nested), []);

    // 非父子共享边界与共享顶点放行
    const adjacent: Pick<MapDefinition, "regions"> = {
      regions: [
        { id: "a", name: "西区", polygon: sq(0, 0, 50, 50), level: 1 },
        { id: "b", name: "东区", polygon: sq(50, 0, 50, 50), level: 1 },
        { id: "c", name: "东南角", polygon: sq(100, 50, 50, 50), level: 1 },
      ],
    };
    assert.deepEqual(findRegionOverlaps(adjacent), []);

    // 同区域 polygon 与 extraPolygons 不互相报错
    const sameRegion: Pick<MapDefinition, "regions"> = {
      regions: [
        { id: "self", name: "自叠", polygon: sq(0, 0, 50, 50), extraPolygons: [sq(25, 25, 50, 50)], level: 1 },
      ],
    };
    assert.deepEqual(findRegionOverlaps(sameRegion), []);

    // 边严格相交
    const cross = findRegionOverlaps({
      regions: [
        { id: "a", name: "A", polygon: sq(0, 0, 60, 60), level: 1 },
        { id: "b", name: "B", polygon: sq(30, 30, 60, 60), level: 1 },
      ],
    });
    assert.equal(cross.length, 1);
    assert.equal(cross[0]!.reason, "edge_cross");

    // 完全包含（非父子）
    const contained = findRegionOverlaps({
      regions: [
        { id: "a", name: "A", polygon: sq(0, 0, 100, 100), level: 1 },
        { id: "b", name: "B", polygon: sq(20, 20, 30, 30), level: 1 },
      ],
    });
    assert.equal(contained.length, 1);
    assert.equal(contained[0]!.reason, "interior_overlap");

    // 对角穿入（无顶点严格在内，但边中点严格在内）
    const diagonal = findRegionOverlaps({
      regions: [
        { id: "a", name: "正方形", polygon: sq(0, 0, 100, 100), level: 1 },
        { id: "b", name: "三角", polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }], level: 1 },
      ],
    });
    assert.equal(diagonal.length, 1);
    assert.equal(diagonal[0]!.reason, "interior_overlap");

    // 完全重合（含反向绕序 + 额外共线顶点）
    const coincident = findRegionOverlaps({
      regions: [
        { id: "a", name: "甲", polygon: sq(0, 0, 100, 100), level: 1 },
        {
          id: "b",
          name: "乙",
          polygon: [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 50, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }],
          level: 1,
        },
      ],
    });
    assert.equal(coincident.length, 1);
    assert.equal(coincident[0]!.reason, "interior_overlap");

    // parseMapsRegistry 兼容读取存量交叉地图（不抛错）
    assert.doesNotThrow(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "legacy",
            name: "存量图",
            width: 200,
            height: 200,
            regions: [
              { id: "a", name: "A", polygon: sq(0, 0, 60, 60), level: 1 },
              { id: "b", name: "B", polygon: sq(30, 30, 60, 60), level: 1 },
            ],
            locations: [],
          },
        ],
      }),
    );
  });
});
