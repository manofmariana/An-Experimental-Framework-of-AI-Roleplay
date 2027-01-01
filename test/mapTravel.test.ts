/**
 * 地图扩展契约、移动寻路、动态规则、时钟插值与精确相遇检测单元测试（unit 层，严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AbilitiesRegistry } from "../src/vars/abilities.js";
import {
  childMapOfLocation,
  distanceUnitToMeters,
  encounterDistanceToPixels,
  formatDistanceInUnit,
  formatScaledDistance,
  mapHierarchyChain,
  parseMapsRegistry,
  resolveMapTravelScale,
  type MapDefinition,
  type MapPoint,
} from "../src/vars/maps.js";
import {
  analyzeMapRoadTopology,
  checkGroupBarrierCrossable,
  checkGroupLocationPassable,
  checkGroupRegionPassable,
  checkGroupRoadPassable,
  computeActorSpeed,
  computeGroupSpeed,
  evaluateEntityLevel,
  evaluateEntityPassable,
  evaluateEntitySpeedFactor,
  findEarliestEncounter,
  planMapTravel,
  resolveCharacterLocationTagNames,
  resolveEffectivePointAttributes,
  sampleTravelAtClock,
  type CharacterTravelState,
  type EncounterEntityInput,
  type MapEvalRoots,
  type TravelerEvalContext,
} from "../src/vars/mapTravel.js";

function rect(x1: number, y1: number, x2: number, y2: number): MapPoint[] {
  return [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
}

function makeTraveler(
  cid: string,
  opts?: {
    actorTree?: Record<string, unknown>;
    abilities?: readonly string[];
    tags?: readonly string[];
    omniscienceWeight?: number;
  },
): TravelerEvalContext {
  return {
    cid,
    actorTree: opts?.actorTree ?? { cid },
    abilities: opts?.abilities ?? [],
    readerScope: {
      tags: new Set(opts?.tags ?? []),
      ...(opts?.omniscienceWeight !== undefined
        ? { omniscienceWeight: opts.omniscienceWeight }
        : {}),
    },
  };
}

function emptyRoots(world: Record<string, unknown> = {}, characters: Record<string, unknown> = {}): MapEvalRoots {
  return { world, characters };
}

function makeMap(overrides: Partial<MapDefinition> & Pick<MapDefinition, "id" | "name">): MapDefinition {
  return {
    width: 1000,
    height: 1000,
    roads: [],
    barriers: [],
    junctions: [],
    regions: [],
    locations: [],
    ...overrides,
  };
}

function makeTravelState(
  mapId: string,
  startedAt: number,
  plan: ReturnType<typeof planMapTravel>,
  destination: CharacterTravelState["destination"],
  companionCids: string[] = [],
): CharacterTravelState {
  if (!plan.ok) throw new Error(plan.reason);
  assert.equal(plan.ok, true);
  return {
    mapId,
    startedAt,
    arriveAt: startedAt + plan.travelMinutes,
    speed: plan.speed,
    segments: plan.segments,
    destination,
    companionCids,
    peacefulWakeCount: 0,
  };
}

describe("maps.ts 扩展契约与跨字段校验", () => {
  it("向后兼容旧 maps.json（缺省 roads/travel/kind/routingMode 等字段）", () => {
    const parsed = parseMapsRegistry({
      maps: [
        {
          id: "old",
          name: "旧地图",
          width: 200,
          height: 200,
          regions: [{ id: "r1", name: "平原", polygon: rect(0, 0, 100, 100), level: 1 }],
          locations: [{ id: "l1", name: "村庄", x: 50, y: 50 }],
        },
      ],
    });
    assert.equal(parsed.maps.length, 1);
    assert.deepEqual(parsed.maps[0]!.roads, []);
    assert.equal(parsed.travel, undefined);
  });

  it("支持区域/道路/地点动态规则与 travel 配置解析", () => {
    const abilities: AbilitiesRegistry = {
      abilities: {
        飞行: { id: "飞行" },
        攀岩: { id: "攀岩" },
      },
      channels: {},
    };
    const parsed = parseMapsRegistry(
      {
        travel: {
          speedExpr: "actor.stats.SPD.current",
          baseSpeed: 2,
          groupSpeedMode: "avg",
          roadSnapMaxDistance: 30,
          peacefulWake: { enabled: true, probability: 0.25, maxWakesPerTrip: 3 },
        },
        maps: [
          {
            id: "world",
            name: "世界",
            width: 1000,
            height: 1000,
            kind: "world",
            routingMode: "road",
            encounterDistance: 15,
            regions: [
              {
                id: "r1",
                name: "峡谷",
                polygon: rect(0, 0, 500, 500),
                level: 3,
                levelRules: [{ when: "world.night == true", level: 7 }],
                speedFactor: 0.5,
                speedFactorRules: [{ when: "world.clear == true", speedFactor: 1.2 }],
                passable: true,
                passableWhen: "world.flooded != true",
                requiredAbilities: ["攀岩"],
              },
            ],
            roads: [
              {
                id: "rd1",
                name: "栈道",
                points: [
                  { x: 0, y: 0 },
                  { x: 100, y: 0 },
                  { x: 200, y: 0 },
                ],
                bidirectional: false,
                level: 2,
                levelRules: [{ when: "world.war == true", level: 9 }],
                speedFactor: 1.5,
                segmentFactors: [1.5, 0.8],
                speedFactorRules: [{ when: "world.snow == true", speedFactor: 0.4 }],
                passableWhen: "world.bridgeOpen == true",
                requiredAbilities: ["飞行"],
                tags: [{ name: "密道情报", level: 5 }],
              },
            ],
            locations: [
              {
                id: "city",
                name: "主城",
                x: 100,
                y: 100,
                level: 1,
                levelRules: [{ when: "world.siege == true", level: 10 }],
                speedFactor: 2,
                speedFactorRules: [{ when: "world.curfew == true", speedFactor: 0.5 }],
                passableWhen: "world.gateOpen == true",
                requiredAbilities: ["飞行"],
              },
            ],
          },
        ],
      },
      abilities,
    );
    assert.equal(parsed.travel?.baseSpeed, 2);
    assert.equal(parsed.travel?.groupSpeedMode, "avg");
    assert.equal(parsed.travel?.peacefulWake?.maxWakesPerTrip, 3);
    assert.equal(parsed.maps[0]!.roads[0]!.segmentFactors?.length, 2);
  });

  it("拒绝 segmentFactors 长度不匹配、重复道路 ID、非法/骰子表达式与未登记能力", () => {
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              roads: [
                {
                  id: "r",
                  name: "R",
                  points: [
                    { x: 0, y: 0 },
                    { x: 10, y: 0 },
                    { x: 20, y: 0 },
                  ],
                  segmentFactors: [1.2],
                },
              ],
            },
          ],
        }),
      /segmentFactors 长度/,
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
              roads: [
                { id: "dup", name: "A", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
                { id: "dup", name: "B", points: [{ x: 1, y: 0 }, { x: 2, y: 0 }] },
              ],
            },
          ],
        }),
      /道路 ID 重复/,
    );

    // 语法错误表达式
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "m",
            name: "M",
            width: 100,
            height: 100,
            regions: [
              { id: "r", name: "R", polygon: rect(0, 0, 10, 10), level: 1, passableWhen: "world.x ==" },
            ],
          },
        ],
      }),
    );

    // 骰子表达式拒绝
    assert.throws(() =>
      parseMapsRegistry({
        maps: [
          {
            id: "m",
            name: "M",
            width: 100,
            height: 100,
            regions: [
              { id: "r", name: "R", polygon: rect(0, 0, 10, 10), level: 1, passableWhen: "1d20 > 10" },
            ],
          },
        ],
      }),
    );

    // travel.speedExpr 拒绝骰子
    assert.throws(() =>
      parseMapsRegistry({
        travel: { speedExpr: "roll(1, 6)" },
        maps: [],
      }),
    );

    // 未登记能力校验（仅在能力注册表非空时触发）
    const registry: AbilitiesRegistry = { abilities: { 步行: { id: "步行" } }, channels: {} };
    assert.throws(
      () =>
        parseMapsRegistry(
          {
            maps: [
              {
                id: "m",
                name: "M",
                width: 100,
                height: 100,
                regions: [
                  {
                    id: "r",
                    name: "R",
                    polygon: rect(0, 0, 10, 10),
                    level: 1,
                    requiredAbilities: ["瞬移"],
                  },
                ],
              },
            ],
          },
          registry,
        ),
      /未登记的能力: 瞬移/,
    );

    // 空能力注册表跳过检查
    assert.doesNotThrow(() =>
      parseMapsRegistry(
        {
          maps: [
            {
              id: "m",
              name: "M",
              width: 100,
              height: 100,
              regions: [
                {
                  id: "r",
                  name: "R",
                  polygon: rect(0, 0, 10, 10),
                  level: 1,
                  requiredAbilities: ["任意能力"],
                },
              ],
            },
          ],
        },
        { abilities: {}, channels: {} },
      ),
    );
  });

  it("地图层级校验：成对出现、目标存在、防重复认领、防成环及层级查询 helper", () => {
    const valid = parseMapsRegistry({
      maps: [
        {
          id: "world",
          name: "大陆",
          width: 1000,
          height: 1000,
          kind: "world",
          locations: [{ id: "port", name: "海港", x: 100, y: 100 }],
        },
        {
          id: "sub-port",
          name: "海港城区",
          width: 500,
          height: 500,
          kind: "submap",
          parentMapId: "world",
          parentLocationId: "port",
          locations: [{ id: "tavern", name: "酒馆", x: 20, y: 20 }],
        },
        {
          id: "scene-tavern",
          name: "酒馆一层",
          width: 100,
          height: 100,
          kind: "scene",
          parentMapId: "sub-port",
          parentLocationId: "tavern",
        },
      ],
    });
    assert.deepEqual(
      mapHierarchyChain(valid, "scene-tavern").map((m) => m.id),
      ["world", "sub-port", "scene-tavern"],
    );
    assert.equal(childMapOfLocation(valid, "world", "port")?.id, "sub-port");
    assert.equal(childMapOfLocation(valid, "world", "missing"), null);

    // 缺少配对
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [{ id: "a", name: "A", width: 10, height: 10, parentMapId: "b" }],
        }),
      /同时设置或同时为空/,
    );

    // 重复认领同一 (parentMapId, parentLocationId)
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "p",
              name: "P",
              width: 100,
              height: 100,
              locations: [{ id: "l", name: "L", x: 1, y: 1 }],
            },
            { id: "c1", name: "C1", width: 50, height: 50, parentMapId: "p", parentLocationId: "l" },
            { id: "c2", name: "C2", width: 50, height: 50, parentMapId: "p", parentLocationId: "l" },
          ],
        }),
      /重复绑定/,
    );

    // 地图层级成环
    assert.throws(
      () =>
        parseMapsRegistry({
          maps: [
            {
              id: "a",
              name: "A",
              width: 10,
              height: 10,
              parentMapId: "b",
              parentLocationId: "lb",
              locations: [{ id: "la", name: "LA", x: 1, y: 1 }],
            },
            {
              id: "b",
              name: "B",
              width: 10,
              height: 10,
              parentMapId: "a",
              parentLocationId: "la",
              locations: [{ id: "lb", name: "LB", x: 1, y: 1 }],
            },
          ],
        }),
      /循环引用/,
    );
  });
});

describe("速度单位与比例尺换算（cm/m/km × km/h/m/s/m/min/km/min）", () => {
  it("2.5 m/px、baseSpeed 6 km/h 走 400px=1000m=1km 恰好 10 分钟", () => {
    const map = makeMap({
      id: "city",
      name: "王都",
      scale: { unitsPerPixel: 2.5, unit: "m" },
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 400, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 6, groupSpeedMode: "min", distanceUnit: "m", speedUnit: "km/h" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.speedUnit, "km/h");
    assert.equal(plan.distanceUnit, "m");
    assert.equal(plan.rawPixelDistance, 400);
    assert.equal(plan.totalDistance, 1000);
    assert.equal(plan.speed, 6);
    assert.equal(plan.travelMinutes, 10);
    assert.equal(plan.segments.length, 1);
    assert.equal(plan.segments[0]!.length, 1000);
    assert.equal(plan.segments[0]!.startMinute, 0);
    assert.equal(plan.segments[0]!.endMinute, 10);
  });

  it("m/s、m/min、km/min 精确耗时与跨区域 speedFactor 的分段 endMinute 按真实耗时分配", () => {
    const map = makeMap({
      id: "city",
      name: "王都",
      scale: { unitsPerPixel: 2.5, unit: "m" },
    });
    const cases: Array<{ speedUnit: "m/s" | "m/min" | "km/min"; baseSpeed: number; expectedMinutes: number }> = [
      { speedUnit: "m/s", baseSpeed: 2, expectedMinutes: 9 },
      { speedUnit: "m/min", baseSpeed: 100, expectedMinutes: 10 },
      { speedUnit: "km/min", baseSpeed: 0.1, expectedMinutes: 10 },
    ];
    for (const item of cases) {
      const plan = planMapTravel({
        map,
        from: { x: 0, y: 0 },
        to: { x: 400, y: 0 },
        travelers: [makeTraveler("p1")],
        roots: emptyRoots(),
        config: {
          baseSpeed: item.baseSpeed,
          groupSpeedMode: "min",
          distanceUnit: "m",
          speedUnit: item.speedUnit,
        },
      });
      assert.equal(plan.ok, true, `${item.speedUnit} 规划应成功`);
      if (!plan.ok) return;
      assert.equal(plan.speedUnit, item.speedUnit);
      assert.equal(plan.totalDistance, 1000);
      assert.equal(plan.travelMinutes, item.expectedMinutes);
      assert.equal(plan.segments[0]!.length, 1000);
      assert.equal(plan.segments[0]!.endMinute, item.expectedMinutes);
    }

    const mixed = makeMap({
      id: "mixed",
      name: "混速城",
      scale: { unitsPerPixel: 2.5, unit: "m" },
      regions: [
        {
          id: "a",
          name: "东区",
          polygon: rect(0, 0, 200, 100),
          level: 1,
          speedFactor: 1,
        },
        {
          id: "b",
          name: "西区",
          polygon: rect(200, 0, 400, 100),
          level: 2,
          speedFactor: 0.5,
        },
      ],
    });
    const mixedPlan = planMapTravel({
      map: mixed,
      from: { x: 0, y: 50 },
      to: { x: 400, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 6, groupSpeedMode: "min", distanceUnit: "m", speedUnit: "km/h" },
    });
    assert.equal(mixedPlan.ok, true);
    if (!mixedPlan.ok) return;
    // 东区 500 m / 100 m/min = 5 分钟；西区 500 m / (100 × 0.5) = 10 分钟；合计 15 分钟
    assert.equal(mixedPlan.speedUnit, "km/h");
    assert.equal(mixedPlan.totalDistance, 1000);
    assert.equal(mixedPlan.travelMinutes, 15);
    assert.equal(mixedPlan.segments.length, 2);
    assert.equal(mixedPlan.segments[0]!.length, 500);
    assert.equal(mixedPlan.segments[0]!.speedFactor, 1);
    assert.equal(mixedPlan.segments[0]!.startMinute, 0);
    assert.equal(mixedPlan.segments[0]!.endMinute, 5);
    assert.equal(mixedPlan.segments[1]!.length, 500);
    assert.equal(mixedPlan.segments[1]!.speedFactor, 0.5);
    assert.equal(mixedPlan.segments[1]!.startMinute, 5);
    assert.equal(mixedPlan.segments[1]!.endMinute, 15);
  });

  it("cm 室内图：默认 m/min 速度口径与显式 m/min / m/s 速度单位", () => {
    const indoor = makeMap({
      id: "indoor",
      name: "室内",
      width: 200,
      height: 200,
      scale: { unitsPerPixel: 50, unit: "cm" },
    });
    // 100 px × 50 cm/px = 5000 cm = 50 m
    const explicit = planMapTravel({
      map: indoor,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 5, groupSpeedMode: "min", speedUnit: "m/min" },
    });
    assert.equal(explicit.ok, true);
    if (!explicit.ok) return;
    assert.equal(explicit.distanceUnit, "cm");
    assert.equal(explicit.speedUnit, "m/min");
    assert.equal(explicit.totalDistance, 5000);
    assert.equal(explicit.travelMinutes, 10);
    assert.equal(explicit.segments[0]!.length, 5000);
    assert.equal(explicit.segments[0]!.endMinute, 10);

    const defaultUnit = planMapTravel({
      map: indoor,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 2, groupSpeedMode: "min" },
    });
    assert.equal(defaultUnit.ok, true);
    if (!defaultUnit.ok) return;
    assert.equal(defaultUnit.distanceUnit, "cm");
    assert.equal(defaultUnit.speedUnit, "m/min");
    assert.equal(defaultUnit.totalDistance, 5000);
    // 缺省 speedUnit 统一按 m/min：50 m ÷ 2 m/min = 25 分钟
    assert.equal(defaultUnit.travelMinutes, 25);

    const mps = planMapTravel({
      map: indoor,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 1, groupSpeedMode: "min", distanceUnit: "m", speedUnit: "m/s" },
    });
    assert.equal(mps.ok, true);
    if (!mps.ok) return;
    assert.equal(mps.distanceUnit, "m");
    assert.equal(mps.totalDistance, 50);
    assert.equal(mps.speedUnit, "m/s");
    assert.equal(mps.travelMinutes, 1);
  });

  it("未配置 travel/speedUnit 时统一默认 60 m/min（无比例尺时 speedUnit 为 null）", () => {
    const mMap = makeMap({
      id: "m_map",
      name: "米图",
      scale: { unitsPerPixel: 2.5, unit: "m" },
    });
    const mDefault = planMapTravel({
      map: mMap,
      from: { x: 0, y: 0 },
      to: { x: 240, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(mDefault.ok, true);
    if (!mDefault.ok) return;
    // 240 px × 2.5 m/px = 600 m；默认 60 m/min → 10 分钟
    assert.equal(mDefault.speed, 60);
    assert.equal(mDefault.speedUnit, "m/min");
    assert.equal(mDefault.totalDistance, 600);
    assert.equal(mDefault.travelMinutes, 10);

    const mPlan = planMapTravel({
      map: mMap,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min" },
    });
    assert.equal(mPlan.ok, true);
    if (!mPlan.ok) return;
    assert.equal(mPlan.speedUnit, "m/min");
    assert.equal(mPlan.totalDistance, 250);
    assert.equal(mPlan.travelMinutes, 4);

    const kmMap = makeMap({
      id: "km_map",
      name: "公里图",
      scale: { unitsPerPixel: 0.06, unit: "km" },
    });
    const kmPlan = planMapTravel({
      map: kmMap,
      from: { x: 0, y: 0 },
      to: { x: 10, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(kmPlan.ok, true);
    if (!kmPlan.ok) return;
    // 10 px × 0.06 km/px = 0.6 km = 600 m；默认 60 m/min → 10 分钟
    assert.equal(kmPlan.speed, 60);
    assert.equal(kmPlan.speedUnit, "m/min");
    assert.equal(kmPlan.totalDistance, 0.6);
    assert.equal(kmPlan.travelMinutes, 10);

    const plain = makeMap({ id: "plain", name: "无比例尺" });
    const plainPlan = planMapTravel({
      map: plain,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min", speedUnit: "km/h" },
    });
    assert.equal(plainPlan.ok, true);
    if (!plainPlan.ok) return;
    assert.equal(plainPlan.speedUnit, null);
    assert.equal(plainPlan.travelMinutes, 2);
  });
});

describe("不可通行线：契约、直线阻断与放行", () => {
  it("checkGroupBarrierCrossable：静态阻断、动态放行与全员能力", () => {
    const base = { id: "wall", name: "内城墙", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }] };
    const walker = makeTraveler("walker", { abilities: [] });
    const flyer = makeTraveler("flyer", { abilities: ["飞行"] });
    const flyer2 = makeTraveler("flyer2", { abilities: ["飞行"] });

    const staticCheck = checkGroupBarrierCrossable(base, [walker], emptyRoots());
    assert.equal(staticCheck.ok, false);
    assert.match(staticCheck.reason ?? "", /不可通行线 "内城墙" 阻挡通行（仅可沿道路跨越）/);

    assert.equal(checkGroupBarrierCrossable({ ...base, passable: true }, [], emptyRoots()).ok, true);

    const gate = { ...base, passableWhen: "world.gateOpen == true" };
    assert.equal(checkGroupBarrierCrossable(gate, [], emptyRoots({ gateOpen: false })).ok, false);
    assert.equal(checkGroupBarrierCrossable(gate, [], emptyRoots({ gateOpen: true })).ok, true);
    assert.equal(checkGroupBarrierCrossable(gate, [walker], emptyRoots({ gateOpen: true })).ok, true);

    const actorGate = { ...base, passableWhen: "actor.rank >= 3" };
    assert.equal(
      checkGroupBarrierCrossable(actorGate, [makeTraveler("low", { actorTree: { rank: 1 } })], emptyRoots()).ok,
      false,
    );
    assert.equal(
      checkGroupBarrierCrossable(actorGate, [makeTraveler("high", { actorTree: { rank: 3 } })], emptyRoots()).ok,
      true,
    );

    const flyBarrier = { ...base, requiredAbilities: ["飞行"] };
    assert.equal(checkGroupBarrierCrossable(flyBarrier, [flyer, flyer2], emptyRoots()).ok, true);
    const partial = checkGroupBarrierCrossable(flyBarrier, [flyer, walker], emptyRoots());
    assert.equal(partial.ok, false);
    assert.match(partial.reason ?? "", /仅可沿道路跨越，或全员具备 \[飞行\]/);
  });

  it("straight 模式被不可通行线阻断（相交、共线重叠、端点接触），放行后直穿", () => {
    const blockedMap = makeMap({
      id: "wall",
      name: "城墙图",
      width: 200,
      height: 100,
      routingMode: "straight",
      barriers: [{ id: "inner_wall", name: "内城墙", points: [{ x: 100, y: 0 }, { x: 100, y: 100 }] }],
    });
    const cross = planMapTravel({
      map: blockedMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(cross.ok, false);
    if (!cross.ok) {
      assert.equal(cross.blockedBy?.kind, "barrier");
      assert.equal(cross.blockedBy?.id, "inner_wall");
      assert.equal(cross.blockedBy?.name, "内城墙");
      assert.equal(cross.reason, '不可通行线 "内城墙" 阻挡通行（仅可沿道路跨越）');
    }

    // 经过屏障端点（端点接触）同样视为命中
    const touchEndpoint = planMapTravel({
      map: blockedMap,
      from: { x: 10, y: 100 },
      to: { x: 190, y: 100 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(touchEndpoint.ok, false);
    if (!touchEndpoint.ok) assert.equal(touchEndpoint.blockedBy?.kind, "barrier");

    // 平行且不重叠的线段不阻断
    const parallelMap = makeMap({
      id: "parallel",
      name: "平行屏障",
      width: 200,
      height: 100,
      barriers: [{ id: "rail", name: "栅栏", points: [{ x: 40, y: 50 }, { x: 160, y: 50 }] }],
    });
    const parallelOk = planMapTravel({
      map: parallelMap,
      from: { x: 0, y: 20 },
      to: { x: 200, y: 20 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(parallelOk.ok, true);

    // 共线重叠：沿屏障线移动也被阻断
    const collinear = planMapTravel({
      map: parallelMap,
      from: { x: 0, y: 50 },
      to: { x: 200, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(collinear.ok, false);
    if (!collinear.ok) {
      assert.equal(collinear.blockedBy?.kind, "barrier");
      assert.equal(collinear.blockedBy?.id, "rail");
    }

    // 多段折线屏障：任一线段命中均阻断
    const polylineMap = makeMap({
      id: "polyline",
      name: "折线屏障",
      width: 200,
      height: 200,
      barriers: [
        {
          id: "wall",
          name: "折墙",
          points: [{ x: 40, y: 0 }, { x: 40, y: 120 }, { x: 200, y: 120 }],
        },
      ],
    });
    const hitSecond = planMapTravel({
      map: polylineMap,
      from: { x: 100, y: 100 },
      to: { x: 100, y: 180 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(hitSecond.ok, false);
    if (!hitSecond.ok) assert.equal(hitSecond.blockedBy?.id, "wall");

    // 静态放行
    const openedMap = {
      ...blockedMap,
      barriers: [{ ...blockedMap.barriers[0]!, passable: true }],
    };
    const opened = planMapTravel({
      map: openedMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(opened.ok, true);
    if (opened.ok) assert.ok(Math.abs(opened.rawPixelDistance - 180) < 1e-6);

    // 动态放行
    const gateMap = {
      ...blockedMap,
      barriers: [{ ...blockedMap.barriers[0]!, passableWhen: "world.gateOpen == true" }],
    };
    const closed = planMapTravel({
      map: gateMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots({ gateOpen: false }),
    });
    assert.equal(closed.ok, false);
    const open = planMapTravel({
      map: gateMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots({ gateOpen: true }),
    });
    assert.equal(open.ok, true);

    // 全员持有能力可直穿；有人缺失则按 barrier 阻断
    const flyMap = {
      ...blockedMap,
      barriers: [{ ...blockedMap.barriers[0]!, requiredAbilities: ["飞行"] }],
    };
    const flyAll = planMapTravel({
      map: flyMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("a", { abilities: ["飞行"] }), makeTraveler("b", { abilities: ["飞行"] })],
      roots: emptyRoots(),
    });
    assert.equal(flyAll.ok, true);
    const flyMissing = planMapTravel({
      map: flyMap,
      from: { x: 10, y: 50 },
      to: { x: 190, y: 50 },
      travelers: [makeTraveler("a", { abilities: ["飞行"] }), makeTraveler("b", { abilities: [] })],
      roots: emptyRoots(),
    });
    assert.equal(flyMissing.ok, false);
    if (!flyMissing.ok) {
      assert.equal(flyMissing.blockedBy?.kind, "barrier");
      assert.equal(flyMissing.blockedBy?.id, "inner_wall");
      assert.match(flyMissing.reason, /全员具备 \[飞行\]/);
    }
  });

  it("road 模式无桥可跨城墙：直线与离线入路均被阻挡，返回 barrier 阻塞", () => {
    const map = makeMap({
      id: "no_bridge",
      name: "无桥要塞",
      width: 100,
      height: 100,
      routingMode: "road",
      barriers: [{ id: "wall", name: "内城墙", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }] }],
      roads: [
        { id: "left", name: "左路", points: [{ x: 0, y: 50 }, { x: 40, y: 50 }] },
        { id: "right", name: "右路", points: [{ x: 60, y: 50 }, { x: 100, y: 50 }] },
      ],
    });
    const res = planMapTravel({
      map,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.blockedBy?.kind, "barrier");
      assert.equal(res.blockedBy?.id, "wall");
      assert.equal(res.blockedBy?.name, "内城墙");
      assert.match(res.reason, /不可通行线 "内城墙" 阻挡通行/);
    }

    // 静态放行/能力满足时无需绕路，直接跨线
    const openedMap = { ...map, barriers: [{ ...map.barriers[0]!, passable: true }] };
    const opened = planMapTravel({
      map: openedMap,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(opened.ok, true);

    const flyMap = { ...map, barriers: [{ ...map.barriers[0]!, requiredAbilities: ["飞行"] }] };
    const fly = planMapTravel({
      map: flyMap,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("a", { abilities: ["飞行"] }), makeTraveler("b", { abilities: ["飞行"] })],
      roots: emptyRoots(),
    });
    assert.equal(fly.ok, true);
    if (fly.ok) assert.ok(Math.abs(fly.rawPixelDistance - 80) < 1e-6);
  });

  it("道路跨越不可通行线：离线至桥头沿桥跨线再离线到终点（含斜角河流）", () => {
    const wallMap = makeMap({
      id: "wall_bridge",
      name: "城门桥",
      width: 100,
      height: 100,
      routingMode: "road",
      barriers: [{ id: "inner_wall", name: "内城墙", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }] }],
      roads: [{ id: "bridge", name: "城门大道", points: [{ x: 40, y: 50 }, { x: 60, y: 50 }] }],
    });
    const wallPlan = planMapTravel({
      map: wallMap,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(wallPlan.ok, true);
    if (!wallPlan.ok) return;
    assert.deepEqual(wallPlan.usedRoadIds, ["bridge"]);
    assert.ok(Math.abs(wallPlan.rawPixelDistance - 80) < 1e-6);
    assert.equal(wallPlan.travelMinutes, 8);
    assert.deepEqual(wallPlan.segments.map((seg) => seg.roadId), [null, "bridge", null]);
    assert.deepEqual(
      wallPlan.segments.map((seg) => Math.round(seg.length * 1e6) / 1e6),
      [30, 20, 30],
    );
    assert.deepEqual(wallPlan.segments[0]!.from, { x: 10, y: 50 });
    assert.deepEqual(wallPlan.segments[0]!.to, { x: 40, y: 50 });
    assert.deepEqual(wallPlan.segments[1]!.from, { x: 40, y: 50 });
    assert.deepEqual(wallPlan.segments[1]!.to, { x: 60, y: 50 });
    assert.deepEqual(wallPlan.segments[2]!.to, { x: 90, y: 50 });

    const riverMap = makeMap({
      id: "river_bridge",
      name: "斜河桥",
      width: 200,
      height: 200,
      routingMode: "road",
      barriers: [{ id: "river", name: "安杜里亚河", points: [{ x: 0, y: 100 }, { x: 100, y: 0 }] }],
      roads: [{ id: "bridge", name: "渡河桥", points: [{ x: 20, y: 60 }, { x: 70, y: 50 }] }],
    });
    const riverPlan = planMapTravel({
      map: riverMap,
      from: { x: 10, y: 50 },
      to: { x: 80, y: 60 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(riverPlan.ok, true);
    if (!riverPlan.ok) return;
    assert.deepEqual(riverPlan.usedRoadIds, ["bridge"]);
    assert.deepEqual(riverPlan.segments.map((seg) => seg.roadId), [null, "bridge", null]);
    const expectedRaw = Math.hypot(10, 10) + Math.hypot(50, 10) + Math.hypot(10, 10);
    assert.ok(Math.abs(riverPlan.rawPixelDistance - expectedRaw) < 1e-6);
    assert.equal(riverPlan.travelMinutes, 8);
    assert.deepEqual(riverPlan.segments[0]!.to, { x: 20, y: 60 });
    assert.deepEqual(riverPlan.segments[1]!.from, { x: 20, y: 60 });
    assert.deepEqual(riverPlan.segments[1]!.to, { x: 70, y: 50 });
    assert.deepEqual(riverPlan.segments[2]!.from, { x: 70, y: 50 });
    assert.deepEqual(riverPlan.segments[2]!.to, { x: 80, y: 60 });

    // 直线穿越被河道阻挡，故必然经由桥梁跨线
    const directOnly = planMapTravel({
      map: { ...riverMap, roads: [] },
      from: { x: 10, y: 50 },
      to: { x: 80, y: 60 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(directOnly.ok, false);
    if (!directOnly.ok) assert.equal(directOnly.blockedBy?.kind, "barrier");
  });
});

describe("统一混合最快寻路（road 模式）", () => {
  it("两点远离道路且超出 roadSnapMaxDistance 时自动走直线，不返回 snap 失败", () => {
    const map = makeMap({
      id: "far_offroad",
      name: "远离道路",
      width: 300,
      height: 300,
      routingMode: "road",
      roads: [{ id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 173.6 },
      to: { x: 100, y: 173.6 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min", roadSnapMaxDistance: 120 },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal("blockedBy" in plan, false);
    assert.equal(plan.usedRoadIds.length, 0);
    assert.ok(Math.abs(plan.rawPixelDistance - 100) < 1e-6);
    assert.equal(plan.segments.length, 1);
    assert.equal(plan.segments[0]!.roadId, null);
    assert.equal(plan.travelMinutes, 10);
  });

  it("高速官道自动组合离线接驳：比纯直线更快，路段时间与耗时按真实系数计费", () => {
    const map = makeMap({
      id: "highway",
      name: "官道",
      width: 300,
      height: 100,
      routingMode: "road",
      roads: [{ id: "official", name: "官道", points: [{ x: 0, y: 0 }, { x: 200, y: 0 }], speedFactor: 2.5 }],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 10 },
      to: { x: 200, y: 10 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(plan.usedRoadIds, ["official"]);
    assert.deepEqual(plan.segments.map((seg) => seg.roadId), [null, "official", null]);
    assert.ok(Math.abs(plan.rawPixelDistance - 220) < 1e-6);
    assert.deepEqual(plan.segments.map((seg) => seg.length), [10, 200, 10]);
    assert.equal(plan.segments[1]!.speedFactor, 2.5);
    // 离线 10+10 px：2 分钟；官道 200 px ÷ 2.5 = 8 分钟；合计 10 分钟，纯直线需 20 分钟
    assert.equal(plan.travelMinutes, 10);

    const directOnly = planMapTravel({
      map: { ...map, roads: [] },
      from: { x: 0, y: 10 },
      to: { x: 200, y: 10 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(directOnly.ok, true);
    if (directOnly.ok) assert.equal(directOnly.travelMinutes, 20);
    assert.ok(plan.travelMinutes < 20);
  });

  it("离线直线更快时自动选直线；等耗时平局时优先沿道路", () => {
    const detourMap = makeMap({
      id: "detour",
      name: "绕路",
      width: 200,
      height: 400,
      routingMode: "road",
      roads: [
        {
          id: "long_road",
          name: "绕城路",
          points: [
            { x: 0, y: 0 },
            { x: 0, y: 300 },
            { x: 100, y: 300 },
            { x: 100, y: 0 },
          ],
          speedFactor: 2.5,
        },
      ],
    });
    const direct = planMapTravel({
      map: detourMap,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(direct.ok, true);
    if (!direct.ok) return;
    assert.deepEqual(direct.usedRoadIds, []);
    assert.deepEqual(direct.segments.map((seg) => seg.roadId), [null]);
    assert.ok(Math.abs(direct.rawPixelDistance - 100) < 1e-6);
    assert.equal(direct.travelMinutes, 10);

    const tieMap = makeMap({
      id: "tie",
      name: "平局图",
      width: 200,
      height: 100,
      routingMode: "road",
      roads: [{ id: "straight_road", name: "直路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }],
    });
    const tie = planMapTravel({
      map: tieMap,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(tie.ok, true);
    if (!tie.ok) return;
    assert.deepEqual(tie.usedRoadIds, ["straight_road"]);
    assert.deepEqual(tie.segments.map((seg) => seg.roadId), ["straight_road"]);
    assert.ok(Math.abs(tie.rawPixelDistance - 100) < 1e-6);
    assert.equal(tie.travelMinutes, 10);
  });

  it("不连通道路网经可通行草地离线转乘连通，并自动选更快组合", () => {
    const map = makeMap({
      id: "two_networks",
      name: "两段路网",
      width: 500,
      height: 100,
      routingMode: "road",
      roads: [
        { id: "left", name: "左路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], speedFactor: 2 },
        { id: "right", name: "右路", points: [{ x: 300, y: 0 }, { x: 400, y: 0 }], speedFactor: 2 },
      ],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 400, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(plan.usedRoadIds, ["left", "right"]);
    assert.deepEqual(plan.segments.map((seg) => seg.roadId), ["left", null, "right"]);
    assert.deepEqual(plan.segments.map((seg) => seg.length), [100, 200, 100]);
    assert.deepEqual(plan.segments.map((seg) => seg.speedFactor), [2, 1, 2]);
    assert.equal(plan.rawPixelDistance, 400);
    // 左路 5 分钟 + 草地 20 分钟 + 右路 5 分钟 = 30 分钟，纯直线需 40 分钟
    assert.equal(plan.travelMinutes, 30);

    const directOnly = planMapTravel({
      map: { ...map, roads: [] },
      from: { x: 0, y: 0 },
      to: { x: 400, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(directOnly.ok, true);
    if (directOnly.ok) assert.equal(directOnly.travelMinutes, 40);
  });

  it("没有可通行道路时退回直线，不再报无道路错误", () => {
    const map = makeMap({
      id: "blocked_roads",
      name: "封闭道路",
      width: 200,
      height: 100,
      routingMode: "road",
      roads: [{ id: "closed", name: "封闭路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], passable: false }],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 20 },
      to: { x: 100, y: 20 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(plan.usedRoadIds, []);
    assert.deepEqual(plan.segments.map((seg) => seg.roadId), [null]);
    assert.ok(Math.abs(plan.rawPixelDistance - 100) < 1e-6);
    assert.equal(plan.travelMinutes, 10);
  });
});

describe("未划定区域默认可通行", () => {
  it("整图无区域时直线路径零报错，各段 regionId/level 为 null 且 speedFactor 为 1", () => {
    const map = makeMap({ id: "blank", name: "空白图", width: 200, height: 200, routingMode: "straight" });
    const plan = planMapTravel({
      map,
      from: { x: 10, y: 10 },
      to: { x: 90, y: 90 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const expectedLen = Math.hypot(80, 80);
    assert.ok(Math.abs(plan.rawPixelDistance - expectedLen) < 1e-6);
    assert.equal(plan.segments.length, 1);
    assert.equal(plan.segments[0]!.regionId, null);
    assert.equal(plan.segments[0]!.level, null);
    assert.equal(plan.segments[0]!.speedFactor, 1);
    assert.deepEqual(plan.passedRegionIds, []);
    assert.equal(plan.travelMinutes, Math.ceil(expectedLen / 10));
  });

  it("局部划定区域时，起点/终点在空白区、路径穿越空白区均正常通行并按区域系数计费", () => {
    const map = makeMap({
      id: "partial",
      name: "局部区域图",
      width: 200,
      height: 200,
      routingMode: "straight",
      regions: [
        {
          id: "forest",
          name: "密林",
          polygon: rect(40, 0, 60, 100),
          level: 3,
          speedFactor: 2,
        },
      ],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 50 },
      to: { x: 100, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.segments.length, 3);
    assert.equal(plan.segments[0]!.regionId, null);
    assert.equal(plan.segments[0]!.level, null);
    assert.equal(plan.segments[0]!.speedFactor, 1);
    assert.equal(plan.segments[1]!.regionId, "forest");
    assert.equal(plan.segments[1]!.level, 3);
    assert.equal(plan.segments[1]!.speedFactor, 2);
    assert.equal(plan.segments[2]!.regionId, null);
    assert.equal(plan.segments[2]!.level, null);
    assert.equal(plan.segments[2]!.speedFactor, 1);
    assert.deepEqual(plan.passedRegionIds, ["forest"]);
    // 40/10 + 20/(10×2) + 40/10 = 9 分钟
    assert.equal(plan.travelMinutes, 9);

    // road 模式：空白区域中的直线候选与离线接驳同样视为可通行（speedFactor 1）
    const roadMap = makeMap({
      id: "partial_road",
      name: "局部区域道路图",
      width: 200,
      height: 200,
      routingMode: "road",
      regions: [
        {
          id: "forest",
          name: "密林",
          polygon: rect(40, 0, 60, 100),
          level: 3,
          speedFactor: 2,
        },
      ],
      roads: [{ id: "far_road", name: "远路", points: [{ x: 100, y: 0 }, { x: 200, y: 0 }] }],
    });
    const roadPlan = planMapTravel({
      map: roadMap,
      from: { x: 10, y: 10 },
      to: { x: 90, y: 90 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(roadPlan.ok, true);
    if (!roadPlan.ok) return;
    assert.deepEqual(roadPlan.usedRoadIds, []);
    const midSegment = roadPlan.segments.find((seg) => seg.regionId === "forest");
    assert.ok(midSegment !== undefined);
    assert.equal(midSegment!.speedFactor, 2);
    const blankSegments = roadPlan.segments.filter((seg) => seg.regionId === null);
    assert.equal(blankSegments.length, 2);
    assert.equal(blankSegments.every((seg) => seg.speedFactor === 1 && seg.level === null), true);
  });
});

describe("显式道路绑定与拓扑诊断", () => {
  it("显式 location / junction 绑定强制合并节点并忽略微小坐标差异", () => {
    const map = makeMap({
      id: "bound",
      name: "绑定图",
      width: 500,
      height: 400,
      routingMode: "road",
      locations: [{ id: "hub", name: "学府南桥", x: 100, y: 100 }],
      junctions: [{ id: "j1", name: "冷山北口", x: 250, y: 100 }],
      roads: [
        {
          id: "r1",
          name: "西段",
          points: [{ x: 0, y: 100 }, { x: 100.6, y: 100.4 }],
          pointRefs: [null, { kind: "location", id: "hub" }],
        },
        {
          id: "r2",
          name: "中段",
          points: [{ x: 99.2, y: 99.4 }, { x: 200, y: 100 }],
          pointRefs: [{ kind: "location", id: "hub" }, null],
        },
        {
          id: "r3",
          name: "东段",
          points: [{ x: 200, y: 100 }, { x: 250.4, y: 100.3 }],
          pointRefs: [null, { kind: "junction", id: "j1" }],
        },
        {
          id: "r4",
          name: "北支",
          points: [{ x: 249.5, y: 99.6 }, { x: 300, y: 100 }],
          pointRefs: [{ kind: "junction", id: "j1" }, null],
        },
      ],
    });
    const full = planMapTravel({
      map,
      from: { x: 0, y: 100 },
      to: { x: 300, y: 100 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(full.ok, true);
    if (full.ok) {
      assert.deepEqual(full.usedRoadIds, ["r1", "r2", "r3", "r4"]);
      assert.ok(Math.abs(full.rawPixelDistance - 300) < 1e-6);
    }

    // 从绑定地点出发：起终点到该地点的吸附距离为 0，不产生额外连接段
    const fromHub = planMapTravel({
      map,
      from: { x: 100, y: 100 },
      to: { x: 200, y: 100 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(fromHub.ok, true);
    if (fromHub.ok) {
      assert.equal(fromHub.segments.some((segment) => segment.roadId === null), false);
      assert.deepEqual(fromHub.usedRoadIds, ["r2"]);
      assert.ok(Math.abs(fromHub.rawPixelDistance - 100) < 1e-6);
    }

    // 同样道路保留裸坐标时无法在 1px 级缝隙处连通（拓扑分裂，混合寻路退回直线）
    const unbound = {
      ...map,
      roads: map.roads.map((road) => {
        const { pointRefs: _pointRefs, ...rest } = road;
        return rest;
      }),
    };
    const broken = planMapTravel({
      map: unbound,
      from: { x: 0, y: 100 },
      to: { x: 200, y: 100 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(broken.ok, true);
    if (broken.ok) {
      assert.equal(broken.usedRoadIds.includes("r1"), false);
      assert.ok(Math.abs(broken.rawPixelDistance - 200) < 1e-6);
    }
    assert.ok(analyzeMapRoadTopology(unbound).componentCount > 1);
    assert.equal(analyzeMapRoadTopology(map).componentCount, 1);
  });

  it("analyzeMapRoadTopology 识别 T 路口、显式度≥3 路口与多连通分量", () => {
    const tMap = makeMap({
      id: "t",
      name: "T 图",
      width: 500,
      height: 300,
      routingMode: "road",
      roads: [
        { id: "r1", name: "横路", points: [{ x: 0, y: 0 }, { x: 200, y: 0 }] },
        { id: "r2", name: "竖路", points: [{ x: 100, y: 100 }, { x: 100, y: 0 }] },
      ],
    });
    const tAnalysis = analyzeMapRoadTopology(tMap);
    assert.equal(tAnalysis.componentCount, 1);
    assert.deepEqual(tAnalysis.components[0]!.roadIds, ["r1", "r2"]);
    const tNode = tAnalysis.nodes.find((node) => node.kind === "intersection");
    assert.ok(tNode);
    assert.equal(tNode!.degree, 3);
    assert.deepEqual(tNode!.roadIds, ["r1", "r2"]);
    assert.ok(Math.abs(tNode!.x - 100) < 1e-6 && Math.abs(tNode!.y) < 1e-6);
    assert.equal(tAnalysis.danglingEndpoints.length, 0);

    const junctionMap = makeMap({
      id: "j",
      name: "连接点图",
      width: 400,
      height: 300,
      routingMode: "road",
      junctions: [{ id: "j1", name: "冷山北口", x: 100, y: 100 }],
      roads: [
        {
          id: "a",
          name: "A",
          points: [{ x: 0, y: 100 }, { x: 100.5, y: 100.4 }],
          pointRefs: [null, { kind: "junction", id: "j1" }],
        },
        {
          id: "b",
          name: "B",
          points: [{ x: 99.2, y: 99.6 }, { x: 100, y: 0 }],
          pointRefs: [{ kind: "junction", id: "j1" }, null],
        },
        {
          id: "c",
          name: "C",
          points: [{ x: 100.4, y: 100.2 }, { x: 200, y: 100 }],
          pointRefs: [{ kind: "junction", id: "j1" }, null],
        },
        { id: "d", name: "D", points: [{ x: 300, y: 200 }, { x: 350, y: 250 }] },
      ],
    });
    const analysis = analyzeMapRoadTopology(junctionMap);
    assert.equal(analysis.componentCount, 2);
    const junctionNode = analysis.nodes.find((node) => node.id === "junction:j1");
    assert.ok(junctionNode);
    assert.equal(junctionNode!.kind, "junction");
    assert.equal(junctionNode!.refId, "j1");
    assert.equal(junctionNode!.degree, 3);
    assert.deepEqual(junctionNode!.roadIds, ["a", "b", "c"]);
    const comps = analysis.components.map((component) => component.roadIds);
    assert.deepEqual(comps, [["a", "b", "c"], ["d"]]);
  });

  it("analyzeMapRoadTopology 识别 1.68px 脱节悬空端点与最近目标类型", () => {
    const vertexNear = makeMap({
      id: "near-v",
      name: "近顶点",
      width: 400,
      height: 300,
      roads: [
        {
          id: "main",
          name: "主路",
          points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }],
        },
        { id: "spur", name: "支路", points: [{ x: 100, y: 1.68 }, { x: 100, y: 25 }] },
      ],
    });
    const nearVertex = analyzeMapRoadTopology(vertexNear);
    assert.equal(nearVertex.componentCount, 2);
    assert.equal(nearVertex.danglingEndpoints.length, 1);
    const dangling = nearVertex.danglingEndpoints[0]!;
    assert.equal(dangling.roadId, "spur");
    assert.equal(dangling.pointIndex, 0);
    assert.equal(dangling.nearestKind, "road-vertex");
    assert.equal(dangling.nearestId, "main#1");
    assert.ok(Math.abs(dangling.distancePx - 1.68) < 1e-6);
    assert.doesNotMatch(dangling.nearestLabel, /^$/);

    const segmentNear = makeMap({
      id: "near-s",
      name: "近线段",
      width: 400,
      height: 300,
      roads: [
        { id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 200, y: 0 }] },
        { id: "spur", name: "支路", points: [{ x: 100, y: 1.68 }, { x: 100, y: 25 }] },
      ],
    });
    const nearSegment = analyzeMapRoadTopology(segmentNear);
    assert.equal(nearSegment.danglingEndpoints.length, 1);
    assert.equal(nearSegment.danglingEndpoints[0]!.nearestKind, "road-segment");
    assert.equal(nearSegment.danglingEndpoints[0]!.nearestId, "main@0");
    assert.ok(Math.abs(nearSegment.danglingEndpoints[0]!.distancePx - 1.68) < 1e-6);

    // 阈值可配置：默认 20px 收 1.68px，极低阈值则不纳入
    assert.equal(analyzeMapRoadTopology(vertexNear, undefined, { danglingThresholdPx: 1 }).danglingEndpoints.length, 0);
    assert.equal(analyzeMapRoadTopology(vertexNear, undefined, { danglingThresholdPx: 2 }).danglingEndpoints.length, 1);

    // 精确重合的 T 路口被合并，不算悬空
    const merged = makeMap({
      id: "merged",
      name: "已合并",
      width: 400,
      height: 300,
      roads: [
        { id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 200, y: 0 }] },
        { id: "spur", name: "支路", points: [{ x: 100, y: 0 }, { x: 100, y: 25 }] },
      ],
    });
    assert.equal(analyzeMapRoadTopology(merged).danglingEndpoints.length, 0);
  });

  it("analyzeMapRoadTopology 识别带比例尺阈值的孤立地点并遵循未配置阈值语义", () => {
    const map = makeMap({
      id: "iso",
      name: "孤立图",
      width: 700,
      height: 500,
      routingMode: "road",
      scale: { unitsPerPixel: 2, unit: "m" },
      locations: [
        { id: "bound", name: "桥头", x: 0, y: 0 },
        { id: "far", name: "远村", x: 100, y: 130 },
        { id: "near", name: "近村", x: 100, y: 30 },
      ],
      roads: [
        {
          id: "a",
          name: "A",
          points: [{ x: 0, y: 0 }, { x: 300, y: 0 }],
          pointRefs: [{ kind: "location", id: "bound" }, null],
        },
        { id: "b", name: "B", points: [{ x: 500, y: 100 }, { x: 600, y: 100 }] },
      ],
    });
    const config = {
      baseSpeed: 1,
      groupSpeedMode: "min" as const,
      distanceUnit: "m" as const,
      roadSnapMaxDistance: 100,
    };
    const analysis = analyzeMapRoadTopology(map, config);
    assert.equal(analysis.componentCount, 2);
    assert.deepEqual(analysis.isolatedLocations.map((item) => item.locationId), ["far"]);
    const far = analysis.isolatedLocations[0]!;
    assert.equal(far.name, "远村");
    assert.equal(far.bound, false);
    assert.ok(Math.abs(far.nearestDistancePx! - 130) < 1e-6);
    assert.ok(Math.abs(far.nearestDistanceScaled! - 260) < 1e-6);
    assert.equal(far.distanceUnit, "m");
    assert.equal(far.maxSnapDistance, 100);

    // 未配置 roadSnapMaxDistance 时，有道路且距离有限的地点不标孤立
    const noMax = analyzeMapRoadTopology(map, { baseSpeed: 1, groupSpeedMode: "min" });
    assert.equal(noMax.isolatedLocations.length, 0);

    // 无道路时所有未绑定地点均孤立，距离字段为 null
    const noRoads = makeMap({
      id: "none",
      name: "无路",
      width: 700,
      height: 500,
      locations: [{ id: "lonely", name: "孤点", x: 10, y: 20 }],
    });
    const noRoadsAnalysis = analyzeMapRoadTopology(noRoads);
    assert.equal(noRoadsAnalysis.componentCount, 0);
    assert.equal(noRoadsAnalysis.isolatedLocations.length, 1);
    assert.equal(noRoadsAnalysis.isolatedLocations[0]!.nearestDistancePx, null);
    assert.equal(noRoadsAnalysis.isolatedLocations[0]!.nearestDistanceScaled, null);
    assert.equal(noRoadsAnalysis.isolatedLocations[0]!.bound, false);
  });
});

describe("动态规则与属性优先级解析", () => {
  it("按规则顺序取首条命中并正确处理 truthiness（0 / \"\" / false / null 为假）", () => {
    const roots = emptyRoots({ count: 0, text: "", flag: false, empty: null, active: true });
    assert.equal(evaluateEntityLevel(1, [{ when: "world.count", level: 9 }, { when: "world.active", level: 5 }], roots), 5);
    assert.equal(evaluateEntitySpeedFactor(1, [{ when: "world.text", speedFactor: 3 }, { when: "world.flag", speedFactor: 2 }], roots), 1);
    assert.equal(evaluateEntityPassable(true, "world.empty", roots, []), false);
    assert.equal(evaluateEntityPassable(false, undefined, roots, []), false);
    assert.equal(evaluateEntityPassable(undefined, undefined, roots, []), true);
  });

  it("属性优先级：location / road > 小区域 > 大区域，并随 world.* 与 actor.* 动态切换", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      regions: [
        {
          id: "outer",
          name: "外域",
          polygon: rect(0, 0, 100, 100),
          level: 2,
          speedFactor: 0.5,
          levelRules: [{ when: "world.storm == true", level: 6 }],
        },
        {
          id: "inner",
          name: "内城",
          parentId: "outer",
          polygon: rect(20, 20, 80, 80),
          level: 4,
          speedFactor: 1.0,
          speedFactorRules: [{ when: "actor.mounted == true", speedFactor: 2.0 }],
        },
      ],
      roads: [
        {
          id: "rd",
          name: "官道",
          points: [
            { x: 0, y: 50 },
            { x: 50, y: 50 },
            { x: 100, y: 50 },
          ],
          level: 1,
          speedFactor: 1.5,
          segmentFactors: [1.5, 2.5],
          levelRules: [{ when: "world.ambush == true", level: 8 }],
          speedFactorRules: [{ when: "world.mud == true", speedFactor: 0.4 }],
        },
      ],
      locations: [
        {
          id: "loc",
          name: "关隘",
          x: 50,
          y: 50,
          level: 7,
          speedFactor: 0.8,
        },
      ],
    });

    const normal = resolveEffectivePointAttributes(map, { x: 10, y: 10 }, emptyRoots({ storm: false }));
    assert.equal(normal.level, 2);
    assert.equal(normal.speedFactor, 0.5);
    assert.deepEqual(normal.regionChain.map((r) => r.id), ["outer"]);

    const innerNormal = resolveEffectivePointAttributes(map, { x: 50, y: 50 }, emptyRoots(), {
      actorTree: { mounted: false },
    });
    assert.equal(innerNormal.level, 4);
    assert.equal(innerNormal.speedFactor, 1.0); // 显式 1.0 覆盖外域 0.5
    assert.deepEqual(innerNormal.regionChain.map((r) => r.id), ["inner", "outer"]);

    const innerMounted = resolveEffectivePointAttributes(map, { x: 50, y: 50 }, emptyRoots(), {
      actorTree: { mounted: true },
    });
    assert.equal(innerMounted.speedFactor, 2.0);

    const onRoadSeg1 = resolveEffectivePointAttributes(map, { x: 50, y: 50 }, emptyRoots({ ambush: false, mud: false }), {
      road: map.roads[0]!,
      roadSegmentIndex: 1,
    });
    assert.equal(onRoadSeg1.level, 1);
    assert.equal(onRoadSeg1.speedFactor, 2.5);

    const onRoadDynamic = resolveEffectivePointAttributes(map, { x: 50, y: 50 }, emptyRoots({ ambush: true, mud: true }), {
      road: map.roads[0]!,
      roadSegmentIndex: 1,
    });
    assert.equal(onRoadDynamic.level, 8);
    assert.equal(onRoadDynamic.speedFactor, 0.4);

    const atLocation = resolveEffectivePointAttributes(map, { x: 50, y: 50 }, emptyRoots({ ambush: true }), {
      road: map.roads[0]!,
      location: map.locations[0]!,
    });
    assert.equal(atLocation.level, 7);
    assert.equal(atLocation.speedFactor, 0.8);
  });
});

describe("群体通行判定", () => {
  it("区域要求全员拥有全部 requiredAbilities，且不做 TAG 通行校验", () => {
    const region = {
      id: "lava",
      name: "熔岩带",
      polygon: rect(0, 0, 100, 100),
      level: 8,
      requiredAbilities: ["飞行", "耐火"],
      tags: [{ name: "隐秘", level: 15 }],
    };
    const a = makeTraveler("a", { abilities: ["飞行", "耐火"] });
    const bMissing = makeTraveler("b", { abilities: ["飞行"] });
    const bFull = makeTraveler("b", { abilities: ["飞行", "耐火"] });

    assert.equal(checkGroupRegionPassable(region, [a, bMissing], emptyRoots()).ok, false);
    assert.equal(checkGroupRegionPassable(region, [a, bFull], emptyRoots()).ok, true);
  });

  it("道路（密道）要求全员能力 AND 至少一人通过 TAG 过滤", () => {
    const secretRoad = {
      id: "secret",
      name: "暗道",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      requiredAbilities: ["潜行"],
      tags: [{ name: "密道图", level: 5 }],
    };
    const guide = makeTraveler("guide", { abilities: ["潜行"], tags: ["密道图"] });
    const follower = makeTraveler("follower", { abilities: ["潜行"], tags: [] });
    const clumsyGuide = makeTraveler("clumsy", { abilities: [], tags: ["密道图"] });

    // 向导带队：全员有能力 + 至少一人有 TAG => 通过
    assert.equal(checkGroupRoadPassable(secretRoad, [guide, follower], emptyRoots()).ok, true);
    // 无人有 TAG => 拒绝
    assert.equal(checkGroupRoadPassable(secretRoad, [follower], emptyRoots()).ok, false);
    // 向导缺能力 => 拒绝
    assert.equal(checkGroupRoadPassable(secretRoad, [clumsyGuide, follower], emptyRoots()).ok, false);

    // 地点采用相同规则
    const secretLoc = {
      id: "vault",
      name: "密室",
      x: 50,
      y: 50,
      requiredAbilities: ["潜行"],
      tags: [{ name: "密道图", level: 5 }],
    };
    assert.equal(checkGroupLocationPassable(secretLoc, [guide, follower], emptyRoots()).ok, true);
    assert.equal(checkGroupLocationPassable(secretLoc, [follower], emptyRoots()).ok, false);
  });
});

describe("移速计算", () => {
  it("支持个体 speedExpr（含 actor.* 与裸属性路径）、baseSpeed 回退及群体 min/avg/max", () => {
    const a = { stats: { SPD: { current: { value: 4 } } } };
    const b = { stats: { SPD: { current: { value: 10 } } } };
    const bad = { stats: { SPD: { current: { value: 0 } } } };

    assert.equal(computeActorSpeed({ speedExpr: "actor.stats.SPD.current", baseSpeed: 2, groupSpeedMode: "min" }, emptyRoots(), a), 4);
    assert.equal(computeActorSpeed({ speedExpr: "stats.SPD.current", baseSpeed: 2, groupSpeedMode: "min" }, emptyRoots(), b), 10);
    assert.equal(computeActorSpeed({ speedExpr: "actor.stats.SPD.current", baseSpeed: 2, groupSpeedMode: "min" }, emptyRoots(), bad), 2);
    assert.equal(computeActorSpeed(undefined, emptyRoots(), a), 60);

    assert.equal(computeGroupSpeed({ speedExpr: "actor.stats.SPD.current", baseSpeed: 2, groupSpeedMode: "min" }, emptyRoots(), [a, b]), 4);
    assert.equal(computeGroupSpeed({ speedExpr: "actor.stats.SPD.current", baseSpeed: 2, groupSpeedMode: "avg" }, emptyRoots(), [a, b]), 7);
    assert.equal(computeGroupSpeed({ speedExpr: "actor.stats.SPD.current", baseSpeed: 2, groupSpeedMode: "max" }, emptyRoots(), [a, b]), 10);
  });
});

describe("straight 模式寻路", () => {
  it("跨多区域精确切分多边形边界并按不同 speedFactor 计费", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      routingMode: "straight",
      regions: [
        { id: "grass", name: "草原", polygon: rect(0, 0, 50, 50), level: 1, speedFactor: 1 },
        { id: "swamp", name: "沼泽", polygon: rect(50, 0, 100, 50), level: 4, speedFactor: 0.5 },
      ],
    });
    const res = planMapTravel({
      map,
      from: { x: 0, y: 25 },
      to: { x: 100, y: 25 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.segments.length, 2);
    assert.equal(res.segments[0]!.regionId, "grass");
    assert.equal(res.segments[0]!.length, 50);
    assert.equal(res.segments[0]!.speedFactor, 1);
    assert.equal(res.segments[1]!.regionId, "swamp");
    assert.equal(res.segments[1]!.length, 50);
    assert.equal(res.segments[1]!.speedFactor, 0.5);
    // 50/(10*1) + 50/(10*0.5) = 5 + 10 = 15
    assert.equal(res.travelMinutes, 15);
    assert.deepEqual(res.passedRegionIds, ["grass", "swamp"]);
  });

  it("被不可通行内湖阻挡；当 world 变量翻转 passableWhen 后放行", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      regions: [
        { id: "land", name: "大陆", polygon: rect(0, 0, 100, 100), level: 1 },
        {
          id: "lake",
          name: "冰湖",
          parentId: "land",
          polygon: rect(40, 20, 60, 80),
          level: 2,
          passableWhen: "world.frozen == true",
        },
      ],
    });
    const blocked = planMapTravel({
      map,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots({ frozen: false }),
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.blockedBy?.kind, "region");
      assert.equal(blocked.blockedBy?.id, "lake");
    }

    const open = planMapTravel({
      map,
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots({ frozen: true }),
    });
    assert.equal(open.ok, true);
  });

  it("零距离移动检查目的地通行且返回 0 分钟", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      regions: [{ id: "r", name: "城内", polygon: rect(0, 0, 100, 100), level: 1 }],
    });
    const ok = planMapTravel({
      map,
      from: { x: 10, y: 10 },
      to: { x: 10, y: 10 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.travelMinutes, 0);
      assert.equal(ok.segments.length, 0);
    }
  });
});

describe("road 模式寻路（Dijkstra）", () => {
  it("优先选择更快的官道而非更短的泥路", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      routingMode: "road",
      roads: [
        {
          id: "mud",
          name: "泥路",
          points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
          speedFactor: 0.5, // cost = 200
        },
        {
          id: "highway",
          name: "官道",
          points: [
            { x: 0, y: 0 },
            { x: 0, y: 40 },
            { x: 100, y: 40 },
            { x: 100, y: 0 },
          ],
          speedFactor: 2.0, // len = 180, cost = 90
        },
      ],
    });
    const res = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.usedRoadIds, ["highway"]);
    assert.equal(res.totalDistance, 180);
    assert.equal(res.travelMinutes, 9);
  });

  it("遵守 bidirectional: false 单行道方向限制：正向沿道路跨线，反向被阻挡；无线时可退回直线", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      width: 100,
      height: 100,
      routingMode: "road",
      barriers: [{ id: "rift", name: "裂谷", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }] }],
      roads: [
        {
          id: "oneway",
          name: "单行索道",
          points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
          bidirectional: false,
        },
      ],
    });
    const forward = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(forward.ok, true);
    if (forward.ok) {
      assert.deepEqual(forward.usedRoadIds, ["oneway"]);
      assert.ok(Math.abs(forward.rawPixelDistance - 100) < 1e-6);
    }

    const reverse = planMapTravel({
      map,
      from: { x: 100, y: 0 },
      to: { x: 0, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(reverse.ok, false);
    if (!reverse.ok) {
      assert.equal(reverse.blockedBy?.kind, "barrier");
      assert.equal(reverse.blockedBy?.id, "rift");
    }

    const openMap = { ...map, barriers: [] };
    const reverseOpen = planMapTravel({
      map: openMap,
      from: { x: 100, y: 0 },
      to: { x: 0, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(reverseOpen.ok, true);
    if (reverseOpen.ok) {
      assert.deepEqual(reverseOpen.usedRoadIds, []);
      assert.equal(reverseOpen.segments.every((segment) => segment.roadId === null), true);
    }
  });

  it("自动切分交叉路口（X 路口 / T 路口）并允许换路", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      routingMode: "road",
      roads: [
        // 水平主路 y=50
        { id: "ew", name: "东西路", points: [{ x: 0, y: 50 }, { x: 100, y: 50 }], speedFactor: 2 },
        // 垂直支路 x=50 与水平主路形成 X 交叉
        { id: "ns", name: "南北路", points: [{ x: 50, y: 0 }, { x: 50, y: 100 }], speedFactor: 2 },
        // T 路口支路从 (50, 100) 连向 (100, 100)
        { id: "spur", name: "南支路", points: [{ x: 50, y: 100 }, { x: 100, y: 100 }], speedFactor: 2 },
      ],
    });
    const res = planMapTravel({
      map,
      from: { x: 0, y: 50 },
      to: { x: 100, y: 100 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.usedRoadIds, ["ew", "ns", "spur"]);
    assert.equal(res.totalDistance, 150);
  });

  it("道路可横穿不可通行沼泽区域，密道在有向导 TAG 时启用、无向导时绕行", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      routingMode: "road",
      regions: [
        {
          id: "swamp",
          name: "毒沼",
          polygon: rect(20, -20, 80, 20),
          level: 6,
          passable: false,
        },
      ],
      roads: [
        // 长绕路（普通路，穿过不可通行沼泽但道路本身可通行）
        {
          id: "bridge",
          name: "栈桥绕路",
          points: [
            { x: 0, y: 0 },
            { x: 50, y: 0 },
            { x: 100, y: 0 },
          ],
          speedFactor: 1,
        },
        // 秘密捷径（更高移速系数，需要 TAG）
        {
          id: "secret",
          name: "密道",
          points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
          speedFactor: 2.5,
          tags: [{ name: "密道知识", level: 5 }],
        },
      ],
    });

    const withGuide = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [
        makeTraveler("guide", { tags: ["密道知识"] }),
        makeTraveler("rookie", { tags: [] }),
      ],
      roots: emptyRoots(),
    });
    assert.equal(withGuide.ok, true);
    if (withGuide.ok) assert.deepEqual(withGuide.usedRoadIds, ["secret"]);

    const withoutGuide = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("rookie", { tags: [] })],
      roots: emptyRoots(),
    });
    assert.equal(withoutGuide.ok, true);
    if (withoutGuide.ok) assert.deepEqual(withoutGuide.usedRoadIds, ["bridge"]);
  });

  it("roadSnapMaxDistance 不再硬拒混合寻路：越界仍可离线入路；离线连接段穿过禁行区被拦截", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      routingMode: "road",
      regions: [
        { id: "cliff", name: "绝壁", polygon: rect(0, 10, 100, 30), level: 5, passable: false },
      ],
      roads: [{ id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], speedFactor: 3 }],
    });

    const blockedConnector = planMapTravel({
      map,
      from: { x: 50, y: 50 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 1, groupSpeedMode: "min", roadSnapMaxDistance: 20 },
    });
    assert.equal(blockedConnector.ok, false);
    if (!blockedConnector.ok) {
      assert.equal(blockedConnector.blockedBy?.kind, "region");
      assert.equal(blockedConnector.blockedBy?.id, "cliff");
    }

    const openMap = { ...map, regions: [] };
    const viaRoad = planMapTravel({
      map: openMap,
      from: { x: 50, y: 50 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 1, groupSpeedMode: "min", roadSnapMaxDistance: 20 },
    });
    assert.equal(viaRoad.ok, true);
    if (viaRoad.ok) {
      assert.deepEqual(viaRoad.usedRoadIds, ["main"]);
      assert.ok(Math.abs(viaRoad.rawPixelDistance - 100) < 1e-6);
    }
  });
});

describe("时钟插值 sampleTravelAtClock", () => {
  it("多路段旅途中平滑插值并实时更新 regionId / level，到达时返回 arrived: true", () => {
    const map = makeMap({
      id: "m",
      name: "M",
      regions: [
        { id: "safe", name: "安全区", polygon: rect(0, 0, 50, 50), level: 1, speedFactor: 1 },
        { id: "danger", name: "危险区", polygon: rect(50, 0, 100, 50), level: 5, speedFactor: 1 },
      ],
    });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 25 },
      to: { x: 100, y: 25 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    const travel = makeTravelState("m", 100, plan, {
      x: 100,
      y: 25,
      locationId: null,
      locationName: "终点",
    });

    const p1 = sampleTravelAtClock(travel, 102.5, map, emptyRoots());
    assert.equal(p1.arrived, false);
    assert.ok(Math.abs(p1.x - 25) < 1e-6);
    assert.equal(p1.regionId, "safe");
    assert.equal(p1.level, 1);

    const p2 = sampleTravelAtClock(travel, 107.5, map, emptyRoots());
    assert.equal(p2.arrived, false);
    assert.ok(Math.abs(p2.x - 75) < 1e-6);
    assert.equal(p2.regionId, "danger");
    assert.equal(p2.level, 5);

    const done = sampleTravelAtClock(travel, 110, map, emptyRoots());
    assert.equal(done.arrived, true);
    assert.equal(done.x, 100);
    assert.equal(done.y, 25);
    assert.equal(done.progress, 1);
  });
});

describe("精确接近相遇检测 findEarliestEncounter", () => {
  it("两支相向行进的队伍在中途精确相遇（即使起终点相距很远）", () => {
    const map = makeMap({ id: "world", name: "世界" });
    const planA = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("a")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    const planB = planMapTravel({
      map,
      from: { x: 100, y: 0 },
      to: { x: 0, y: 0 },
      travelers: [makeTraveler("b")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    const entities: EncounterEntityInput[] = [
      {
        key: "teamA",
        mapId: "world",
        locationName: "出发点A",
        staticPos: { x: 0, y: 0 },
        travel: makeTravelState("world", 0, planA, { x: 100, y: 0, locationId: null, locationName: "B" }),
      },
      {
        key: "teamB",
        mapId: "world",
        locationName: "出发点B",
        staticPos: { x: 100, y: 0 },
        travel: makeTravelState("world", 0, planB, { x: 0, y: 0, locationId: null, locationName: "A" }),
      },
    ];
    const hit = findEarliestEncounter(entities, 0, 10, new Map([["world", 10]]));
    assert.ok(hit !== null);
    assert.equal(hit.mapId, "world");
    assert.equal(hit.keyA, "teamA");
    assert.equal(hit.keyB, "teamB");
    // |20t - 100| = 10 => t = 4.5
    assert.ok(Math.abs(hit.exactTime - 4.5) < 1e-6);
    assert.equal(hit.time, 5);
    assert.ok(Math.abs(hit.distance - 10) < 1e-6);
  });

  it("行进队伍接近静止队伍在精确时刻触发相遇", () => {
    const map = makeMap({ id: "world", name: "世界" });
    const plan = planMapTravel({
      map,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("a")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    const hit = findEarliestEncounter(
      [
        {
          key: "mover",
          mapId: "world",
          locationName: "荒野",
          staticPos: { x: 0, y: 0 },
          travel: makeTravelState("world", 10, plan, { x: 100, y: 0, locationId: null, locationName: "营地" }),
        },
        {
          key: "camper",
          mapId: "world",
          locationName: "路边",
          staticPos: { x: 50, y: 0 },
          travel: null,
        },
      ],
      10,
      20,
      new Map([["world", 10]]),
    );
    assert.ok(hit !== null);
    // 10 分钟起点，速度 10，距离 40 时到达 x=40 => t = 14
    assert.ok(Math.abs(hit.exactTime - 14) < 1e-6);
    assert.equal(hit.time, 14);
  });

  it("不同地图（submap vs world）永不相遇；同坐标异室内名静止实体不误合并", () => {
    const entities: EncounterEntityInput[] = [
      { key: "worldOne", mapId: "world", locationName: "酒馆", staticPos: { x: 10, y: 10 }, travel: null },
      { key: "subOne", mapId: "submap", locationName: "酒馆", staticPos: { x: 10, y: 10 }, travel: null },
      { key: "roomA", mapId: "world", locationName: "酒馆一楼", staticPos: { x: 50, y: 50 }, travel: null },
      { key: "roomB", mapId: "world", locationName: "酒馆二楼", staticPos: { x: 50, y: 50 }, travel: null },
    ];
    const dists = new Map([
      ["world", 20],
      ["submap", 20],
    ]);
    assert.equal(findEarliestEncounter(entities, 0, 10, dists), null);

    // 若同坐标且同 locationName，则会判定相遇
    const sameRoom = findEarliestEncounter(
      [
        { key: "r1", mapId: "world", locationName: "酒馆一楼", staticPos: { x: 50, y: 50 }, travel: null },
        { key: "r2", mapId: "world", locationName: "酒馆一楼", staticPos: { x: 50, y: 50 }, travel: null },
      ],
      5,
      10,
      dists,
    );
    assert.ok(sameRoom !== null);
    assert.equal(sameRoom.exactTime, 5);
    assert.equal(sameRoom.time, 5);
  });
});

describe("地图比例尺与现实距离单位换算", () => {
  it("纯换算辅助：单位换算、比例解析、相遇半径与格式化", () => {
    assert.equal(distanceUnitToMeters("m"), 1);
    assert.equal(distanceUnitToMeters("km"), 1000);

    assert.deepEqual(resolveMapTravelScale({}), {
      hasScale: false,
      travelUnit: null,
      mapUnit: null,
      unitsPerPixelInTravelUnit: 1,
      metersPerPixel: null,
      speedUnit: null,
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
    assert.deepEqual(resolveMapTravelScale({ scale: { unitsPerPixel: 2.5, unit: "m" } }, { distanceUnit: "km" }), {
      hasScale: true,
      travelUnit: "km",
      mapUnit: "m",
      unitsPerPixelInTravelUnit: 0.0025,
      metersPerPixel: 2.5,
      speedUnit: "m/min",
      speedUnitMetersPerMinute: 1,
    });

    assert.equal(encounterDistanceToPixels({ encounterDistance: 20 }), 20);
    assert.equal(encounterDistanceToPixels({ encounterDistance: 20, scale: { unitsPerPixel: 2.5, unit: "m" } }), 8);
    assert.equal(encounterDistanceToPixels({ encounterDistance: 50, scale: { unitsPerPixel: 2.5, unit: "m" } }), 20);
    assert.equal(encounterDistanceToPixels({ encounterDistance: null }), null);
    assert.equal(encounterDistanceToPixels({ encounterDistance: 0, scale: { unitsPerPixel: 2.5, unit: "m" } }), null);
    assert.equal(encounterDistanceToPixels({ encounterDistance: -3 }), null);

    assert.equal(formatScaledDistance(123.4), "123.4");
    assert.equal(formatScaledDistance(120), "120");
    assert.equal(formatScaledDistance(128, { scale: { unitsPerPixel: 2.5, unit: "m" } }), "320 m");
    assert.equal(formatScaledDistance(10.2, { scale: { unitsPerPixel: 2.5, unit: "m" } }), "25.5 m");
    assert.equal(formatScaledDistance(568, { scale: { unitsPerPixel: 2.5, unit: "m" } }), "1.42 km");
    assert.equal(formatScaledDistance(2, { scale: { unitsPerPixel: 0.6, unit: "km" } }), "1.2 km");
    assert.equal(formatScaledDistance(0.5, { scale: { unitsPerPixel: 0.6, unit: "km" } }), "300 m");

    assert.equal(formatDistanceInUnit(1420, "m"), "1.42 km");
    assert.equal(formatDistanceInUnit(320, "m"), "320 m");
    assert.equal(formatDistanceInUnit(123.4, null), "123.4");
    assert.equal(formatDistanceInUnit(0.32, "km"), "320 m");
    assert.equal(formatDistanceInUnit(1.42, "km"), "1.42 km");
  });

  it("跨图共享速度一致换算：anduria_city 2.5 m/px 与 royal_academy 0.6 m/px 同为 100px 分别 250m/4分钟 与 60m/1分钟", () => {
    const city = makeMap({
      id: "anduria_city",
      name: "安都瑞尔王都",
      scale: { unitsPerPixel: 2.5, unit: "m" },
    });
    const academy = makeMap({
      id: "royal_academy",
      name: "皇家学府",
      scale: { unitsPerPixel: 0.6, unit: "m" },
    });
    const config = { baseSpeed: 75, groupSpeedMode: "min" as const, distanceUnit: "m" as const };

    const cityPlan = planMapTravel({
      map: city,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config,
    });
    assert.equal(cityPlan.ok, true);
    if (!cityPlan.ok) return;
    assert.equal(cityPlan.distanceUnit, "m");
    assert.equal(cityPlan.rawPixelDistance, 100);
    assert.equal(cityPlan.totalDistance, 250);
    assert.equal(cityPlan.speed, 75);
    // 250 / 75 = 3.33 → 4 分钟
    assert.equal(cityPlan.travelMinutes, 4);
    assert.equal(cityPlan.segments[0]!.length, 250);
    assert.equal(cityPlan.segments[0]!.startMinute, 0);
    assert.equal(cityPlan.segments[0]!.endMinute, 4);

    const academyPlan = planMapTravel({
      map: academy,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config,
    });
    assert.equal(academyPlan.ok, true);
    if (!academyPlan.ok) return;
    assert.equal(academyPlan.distanceUnit, "m");
    assert.equal(academyPlan.rawPixelDistance, 100);
    assert.equal(academyPlan.totalDistance, 60);
    assert.equal(academyPlan.speed, 75);
    // 60 / 75 = 0.8 → 1 分钟
    assert.equal(academyPlan.travelMinutes, 1);
    assert.equal(academyPlan.segments[0]!.length, 60);
    assert.equal(academyPlan.segments[0]!.endMinute, 1);
  });

  it("km 地图与 m 速度混用、m 地图与 km 速度混用均自动换算", () => {
    const kmMap = makeMap({
      id: "km_map",
      name: "公里图",
      scale: { unitsPerPixel: 0.5, unit: "km" },
    });
    const kmPlan = planMapTravel({
      map: kmMap,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min", distanceUnit: "m" },
    });
    assert.equal(kmPlan.ok, true);
    if (!kmPlan.ok) return;
    assert.equal(kmPlan.distanceUnit, "m");
    assert.equal(kmPlan.rawPixelDistance, 100);
    // 100 px × 0.5 km/px = 50 km = 50000 m
    assert.equal(kmPlan.totalDistance, 50000);
    assert.equal(kmPlan.segments[0]!.length, 50000);
    assert.equal(kmPlan.speed, 75);
    assert.equal(kmPlan.travelMinutes, 667);

    const mMap = makeMap({
      id: "m_map",
      name: "米图",
      scale: { unitsPerPixel: 2.5, unit: "m" },
    });
    const mPlan = planMapTravel({
      map: mMap,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 0.075, groupSpeedMode: "min", distanceUnit: "km", speedUnit: "km/min" },
    });
    assert.equal(mPlan.ok, true);
    if (!mPlan.ok) return;
    assert.equal(mPlan.distanceUnit, "km");
    assert.equal(mPlan.rawPixelDistance, 100);
    // 100 px × 2.5 m/px = 250 m = 0.25 km
    assert.equal(mPlan.totalDistance, 0.25);
    assert.equal(mPlan.segments[0]!.length, 0.25);
    assert.equal(mPlan.speed, 0.075);
    assert.equal(mPlan.travelMinutes, 4);

    // 缺省 travel.distanceUnit 时沿用地图比例尺单位
    const autoPlan = planMapTravel({
      map: mMap,
      from: { x: 0, y: 0 },
      to: { x: 40, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 10, groupSpeedMode: "min" },
    });
    assert.equal(autoPlan.ok, true);
    if (!autoPlan.ok) return;
    assert.equal(autoPlan.distanceUnit, "m");
    assert.equal(autoPlan.totalDistance, 100);
    assert.equal(autoPlan.travelMinutes, 10);
  });

  it("roadSnapMaxDistance 仅用于拓扑诊断：越界仍沿更快的混合路线；直连更快时自动走直线", () => {
    const roadMap = makeMap({
      id: "road_map",
      name: "道路图",
      routingMode: "road",
      scale: { unitsPerPixel: 2.5, unit: "m" },
      roads: [{ id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], speedFactor: 1.5 }],
    });

    const viaRoad = planMapTravel({
      map: roadMap,
      from: { x: 50, y: 10 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min", distanceUnit: "m", roadSnapMaxDistance: 20 },
    });
    assert.equal(viaRoad.ok, true);
    if (!viaRoad.ok) return;
    assert.equal(viaRoad.distanceUnit, "m");
    assert.equal(viaRoad.speedUnit, "m/min");
    assert.equal(viaRoad.rawPixelDistance, 60);
    assert.equal(viaRoad.totalDistance, 150);
    assert.equal(viaRoad.travelMinutes, 2);
    assert.deepEqual(viaRoad.usedRoadIds, ["main"]);
    assert.deepEqual(
      viaRoad.segments.map((seg) => seg.length),
      [25, 125],
    );

    const slowRoadMap = {
      ...roadMap,
      roads: roadMap.roads.map((road) => ({ ...road, speedFactor: 1 })),
    };
    const direct = planMapTravel({
      map: slowRoadMap,
      from: { x: 50, y: 10 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min", distanceUnit: "m", roadSnapMaxDistance: 20 },
    });
    assert.equal(direct.ok, true);
    if (!direct.ok) return;
    assert.deepEqual(direct.usedRoadIds, []);
    assert.deepEqual(direct.segments.map((seg) => seg.roadId), [null]);
    assert.ok(Math.abs(direct.rawPixelDistance - Math.hypot(50, 10)) < 1e-6);
    assert.ok(Math.abs(direct.segments[0]!.length - Math.hypot(50, 10) * 2.5) < 1e-6);
  });

  it("encounterDistanceToPixels 供画布像素半径相遇检测使用", () => {
    const map = makeMap({
      id: "world",
      name: "世界",
      scale: { unitsPerPixel: 2.5, unit: "m" },
      encounterDistance: 20,
    });
    const radiusPx = encounterDistanceToPixels(map);
    assert.equal(radiusPx, 8);

    const travel: CharacterTravelState = {
      mapId: "world",
      startedAt: 0,
      arriveAt: 10,
      speed: 10,
      segments: [
        {
          from: { x: 0, y: 0 },
          to: { x: 100, y: 0 },
          length: 100,
          startMinute: 0,
          endMinute: 10,
          speedFactor: 1,
          roadId: null,
          regionId: null,
          level: null,
        },
      ],
      destination: { x: 100, y: 0, locationId: null, locationName: "终点" },
      companionCids: [],
      peacefulWakeCount: 0,
    };
    const entities: EncounterEntityInput[] = [
      { key: "mover", mapId: "world", locationName: "路上", staticPos: { x: 0, y: 0 }, travel },
      { key: "walker", mapId: "world", locationName: "路边", staticPos: { x: 45, y: 0 }, travel: null },
    ];
    const hit = findEarliestEncounter(entities, 0, 10, new Map([["world", radiusPx!]]));
    assert.ok(hit !== null);
    // 行进者位置 x = 10t，与 x=45 的静止者相距 8 px 时：45 - 10t = 8 → t = 3.7
    assert.ok(Math.abs(hit.exactTime - 3.7) < 1e-6);

    // 无比例尺旧地图保持原像素距离与旧报错文案
    const legacyMap = makeMap({
      id: "legacy",
      name: "旧图",
      routingMode: "road",
      encounterDistance: 20,
      roads: [{ id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }],
    });
    assert.equal(encounterDistanceToPixels(legacyMap), 20);
    const legacyHybrid = planMapTravel({
      map: legacyMap,
      from: { x: 50, y: 10 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 1, groupSpeedMode: "min", roadSnapMaxDistance: 5 },
    });
    assert.equal(legacyHybrid.ok, true);
    if (legacyHybrid.ok) {
      assert.equal(legacyHybrid.distanceUnit, null);
      assert.equal(legacyHybrid.speedUnit, null);
      assert.deepEqual(legacyHybrid.usedRoadIds, []);
      assert.deepEqual(legacyHybrid.segments.map((seg) => seg.roadId), [null]);
      assert.ok(Math.abs(legacyHybrid.rawPixelDistance - Math.hypot(50, 10)) < 1e-6);
    }
  });

  it("无 scale 旧图 100% 向后兼容：距离/时长/分段与旧值一致且距离单位为 null", () => {
    const legacy = makeMap({ id: "legacy", name: "旧图" });
    const plan = planMapTravel({
      map: legacy,
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
      config: { baseSpeed: 75, groupSpeedMode: "min" },
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.distanceUnit, null);
    assert.equal(plan.rawPixelDistance, 100);
    assert.equal(plan.totalDistance, 100);
    assert.equal(plan.travelMinutes, 2);
    assert.equal(plan.segments[0]!.length, 100);
    assert.equal(plan.segments[0]!.startMinute, 0);
    assert.equal(plan.segments[0]!.endMinute, 2);

    const zero = planMapTravel({
      map: legacy,
      from: { x: 10, y: 10 },
      to: { x: 10, y: 10 },
      travelers: [makeTraveler("p1")],
      roots: emptyRoots(),
    });
    assert.equal(zero.ok, true);
    if (zero.ok) {
      assert.equal(zero.distanceUnit, null);
      assert.equal(zero.rawPixelDistance, 0);
      assert.equal(zero.totalDistance, 0);
    }
  });
});

// ---------------------------------------------------------------------------
// 多级位置 TAG 名（读取期现算）
// ---------------------------------------------------------------------------

const LOCATION_TAG_REGISTRY = parseMapsRegistry({
  maps: [
    {
      id: "anduria_city",
      name: "安都瑞尔城",
      width: 1000,
      height: 1000,
      regions: [
        { id: "reg_anduria", name: "安都瑞尔", polygon: rect(0, 0, 1000, 1000), level: 1 },
        {
          id: "reg_inner_city",
          name: "安都瑞尔内城",
          parentId: "reg_anduria",
          polygon: rect(300, 0, 1000, 1000),
          level: 2,
        },
        {
          id: "reg_municipal",
          name: "市政区",
          parentId: "reg_inner_city",
          polygon: rect(500, 0, 700, 500),
          level: 3,
        },
        {
          id: "reg_palace",
          name: "王宫区（晴翠宫）",
          parentId: "reg_inner_city",
          polygon: rect(700, 0, 900, 500),
          level: 3,
        },
        { id: "reg_nw_suburbs", name: "西北郊区与学府大道", polygon: rect(0, 0, 300, 1000), level: 2 },
      ],
      locations: [
        { id: "loc_royal_academy", name: "通往王立高等学校", x: 150, y: 500 },
        { id: "loc_city_hall", name: "市政厅", x: 600, y: 250 },
        { id: "loc_green_palace", name: "晴翠宫", x: 800, y: 250 },
      ],
    },
    {
      id: "royal_academy",
      name: "王立高等学校与学府镇",
      width: 1000,
      height: 600,
      parentMapId: "anduria_city",
      parentLocationId: "loc_royal_academy",
      regions: [
        { id: "reg_campus", name: "王立高等学校", polygon: rect(0, 0, 600, 600), level: 2 },
        {
          id: "reg_acad_core",
          name: "学府核心区",
          parentId: "reg_campus",
          polygon: rect(0, 0, 300, 300),
          level: 3,
        },
        {
          id: "reg_arc_ridge",
          name: "奥术高地",
          parentId: "reg_campus",
          polygon: rect(300, 0, 600, 300),
          level: 3,
        },
        { id: "reg_exit", name: "东北外街与东桥通道", polygon: rect(600, 0, 1000, 600), level: 2 },
      ],
      locations: [
        { id: "loc_library", name: "大图书馆", x: 100, y: 100 },
        { id: "loc_arcane", name: "奥术学院楼", x: 450, y: 150 },
        { id: "loc_exit", name: "通往安都瑞尔内城", x: 800, y: 300 },
      ],
    },
  ],
});

function locationCharTree(location: {
  name?: string;
  mapId?: string;
  x?: number;
  y?: number;
  travel?: unknown;
}): Record<string, unknown> {
  return {
    cid: { value: "C0", tags: [] },
    location: {
      name: { value: location.name ?? "", tags: [] },
      ...(location.mapId !== undefined ? { map_id: { value: location.mapId, tags: [] } } : {}),
      ...(location.x !== undefined ? { x: { value: location.x, tags: [] } } : {}),
      ...(location.y !== undefined ? { y: { value: location.y, tags: [] } } : {}),
    },
    ...(location.travel !== undefined
      ? {
          travel: {
            value: typeof location.travel === "string" ? location.travel : JSON.stringify(location.travel),
            tags: [],
          },
        }
      : {}),
  };
}

function travelStateOf(
  mapId: string,
  from: MapPoint,
  to: MapPoint,
  minutes: number,
  destination: { locationId: string | null; locationName: string },
): CharacterTravelState {
  return {
    mapId,
    startedAt: 0,
    arriveAt: minutes,
    speed: Math.hypot(to.x - from.x, to.y - from.y) / minutes,
    segments: [
      {
        from,
        to,
        length: Math.hypot(to.x - from.x, to.y - from.y),
        startMinute: 0,
        endMinute: minutes,
        speedFactor: 1,
        roadId: null,
        regionId: null,
        level: null,
      },
    ],
    destination: {
      x: to.x,
      y: to.y,
      locationId: destination.locationId,
      locationName: destination.locationName,
    },
    companionCids: ["C0"],
    peacefulWakeCount: 0,
  };
}

describe("多级位置 TAG 名 resolveCharacterLocationTagNames", () => {
  it("双层地图全链展开：父地图名 → 入口地点名 → 当前地图名 → 顶层区域 → 子区域 → 地点叶子名", () => {
    const tree = locationCharTree({ name: "大图书馆", mapId: "royal_academy", x: 100, y: 100 });
    assert.deepEqual(
      resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "学府核心区", "大图书馆"],
    );
  });

  it("图内区域切换：奥术高地仍保留王立高等学校，但不含学府核心区", () => {
    const tree = locationCharTree({ name: "奥术学院楼", mapId: "royal_academy", x: 450, y: 150 });
    assert.deepEqual(
      resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "奥术高地", "奥术学院楼"],
    );
  });

  it("未启用地图回退 [location.name]；空/空白地点名返回空数组", () => {
    const legacy = parseMapsRegistry({ maps: [] });
    assert.deepEqual(
      resolveCharacterLocationTagNames(
        locationCharTree({ name: "灯塔", mapId: "royal_academy", x: 100, y: 100 }),
        legacy,
        emptyRoots(),
        0,
      ),
      ["灯塔"],
    );
    assert.deepEqual(
      resolveCharacterLocationTagNames(locationCharTree({ name: "   " }), legacy, emptyRoots(), 0),
      [],
    );
    assert.deepEqual(
      resolveCharacterLocationTagNames(locationCharTree({}), legacy, emptyRoots(), 0),
      [],
    );
  });

  it("启用地图但无坐标且地点名未命中任何地点（source none）：只回退 [location.name]，不泄露 maps[0].name", () => {
    const tree = locationCharTree({ name: "无名之地" });
    assert.deepEqual(
      resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["无名之地"],
    );
    // 有 rawMapId 但地点名不属于该图：同样不回退地图名
    const withMapId = locationCharTree({ name: "无名之地", mapId: "royal_academy" });
    assert.deepEqual(
      resolveCharacterLocationTagNames(withMapId, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["无名之地"],
    );
  });

  it("无坐标但 location.name 命中已知地点：按地点坐标展开区域链与地图层级", () => {
    // 命中 maps[0]（anduria_city）的地点
    const parentHit = locationCharTree({ name: "市政厅" });
    assert.deepEqual(
      resolveCharacterLocationTagNames(parentHit, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "安都瑞尔", "安都瑞尔内城", "市政区", "市政厅"],
    );
    // 显式 mapId 后命中子图地点
    const subHit = locationCharTree({ name: "大图书馆", mapId: "royal_academy" });
    assert.deepEqual(
      resolveCharacterLocationTagNames(subHit, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "学府核心区", "大图书馆"],
    );
    // 无 rawMapId 的子图地点：与 resolveCharacterMapPosition 一致（只在 maps[0] 查名，source none → 仅叶子名）
    const subHitWithoutMapId = locationCharTree({ name: "大图书馆" });
    assert.deepEqual(
      resolveCharacterLocationTagNames(subHitWithoutMapId, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["大图书馆"],
    );
  });

  it("未知地图 ID 即使带坐标也不泄露地图层级名；空白叶子被忽略、带空白字符串保留原值", () => {
    const unknownMap = locationCharTree({ name: "大图书馆", mapId: "no_such_map", x: 100, y: 100 });
    assert.deepEqual(
      resolveCharacterLocationTagNames(unknownMap, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["大图书馆"],
    );
    const spaced = locationCharTree({ name: " 大图书馆 ", mapId: "royal_academy", x: 100, y: 100 });
    const tags = resolveCharacterLocationTagNames(spaced, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.ok(tags.includes(" 大图书馆 "), "保留原字符串值本身");
    assert.equal(tags.includes("大图书馆"), false);
    const blankLeaf = locationCharTree({ name: "   ", mapId: "royal_academy", x: 100, y: 100 });
    assert.deepEqual(
      resolveCharacterLocationTagNames(blankLeaf, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "学府核心区"],
    );
  });

  it("父子/跨图重名：按纯名称独立挂载并去重保序", () => {
    const dedupeRegistry = parseMapsRegistry({
      maps: [
        {
          id: "m1",
          name: "重名",
          width: 100,
          height: 100,
          regions: [{ id: "r1", name: "重名", polygon: rect(0, 0, 100, 100), level: 1 }],
          locations: [{ id: "entry", name: "重名", x: 10, y: 10 }],
        },
        {
          id: "m2",
          name: "重名",
          width: 100,
          height: 100,
          parentMapId: "m1",
          parentLocationId: "entry",
          regions: [{ id: "r2", name: "重名", polygon: rect(0, 0, 100, 100), level: 2 }],
          locations: [{ id: "l2", name: "重名", x: 20, y: 20 }],
        },
      ],
    });
    const tree = locationCharTree({ name: "重名", mapId: "m2", x: 20, y: 20 });
    assert.deepEqual(resolveCharacterLocationTagNames(tree, dedupeRegistry, emptyRoots(), 0), ["重名"]);
  });

  it("离开区域/子图后旧层级 TAG 立即消失（静态坐标与跨图切换）", () => {
    const atLibrary = locationCharTree({ name: "大图书馆", mapId: "royal_academy", x: 100, y: 100 });
    const inside = resolveCharacterLocationTagNames(atLibrary, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.ok(inside.includes("王立高等学校") && inside.includes("学府核心区"));
    // 同一子图内移到奥术高地：学府核心区消失，王立高等学校仍在
    const atArcane = locationCharTree({ name: "奥术学院楼", mapId: "royal_academy", x: 450, y: 150 });
    const moved = resolveCharacterLocationTagNames(atArcane, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.equal(moved.includes("学府核心区"), false);
    assert.ok(moved.includes("王立高等学校"));
    // 跨子图回到父图市政区：全部校内层级 TAG 消失
    const atMunicipal = locationCharTree({ name: "市政厅", mapId: "anduria_city", x: 600, y: 250 });
    const left = resolveCharacterLocationTagNames(atMunicipal, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.deepEqual(left, ["安都瑞尔城", "安都瑞尔", "安都瑞尔内城", "市政区", "市政厅"]);
    for (const stale of ["王立高等学校", "学府核心区", "王立高等学校与学府镇", "通往王立高等学校"]) {
      assert.equal(left.includes(stale), false, `离开后不应残留 ${stale}`);
    }
  });

  it("旅途中按当前时钟采样：出发在学府核心区，进入奥术高地后旧区域消失，离开学府后校内层级全部消失", () => {
    const travel = travelStateOf(
      "royal_academy",
      { x: 100, y: 100 },
      { x: 800, y: 300 },
      60,
      { locationId: "loc_exit", locationName: "通往安都瑞尔内城" },
    );
    const tree = locationCharTree({
      name: "前往通往安都瑞尔内城",
      mapId: "royal_academy",
      x: 100,
      y: 100,
      travel,
    });
    const atStart = resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.deepEqual(atStart, [
      "安都瑞尔城",
      "通往王立高等学校",
      "王立高等学校与学府镇",
      "王立高等学校",
      "学府核心区",
      "前往通往安都瑞尔内城",
    ]);
    // t=30：坐标 (450, 200) 位于奥术高地
    const midway = resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 30);
    assert.equal(midway.includes("学府核心区"), false, "离开学府核心区后旧区域 TAG 消失");
    assert.ok(midway.includes("奥术高地"));
    assert.ok(midway.includes("王立高等学校"), "仍在校园内保留顶层区域 TAG");
    // t=54：坐标 (730, 280) 已到东北外街与东桥通道，离开校园
    const outside = resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 54);
    assert.deepEqual(outside, [
      "安都瑞尔城",
      "通往王立高等学校",
      "王立高等学校与学府镇",
      "东北外街与东桥通道",
      "前往通往安都瑞尔内城",
    ]);
    for (const stale of ["王立高等学校", "学府核心区", "奥术高地"]) {
      assert.equal(outside.includes(stale), false, `离开校园后不应残留 ${stale}`);
    }
  });

  it("旅途到达（clock ≥ arriveAt）回退静态位置：到达后为目标区域与目标地点名", () => {
    const travel = travelStateOf(
      "royal_academy",
      { x: 100, y: 100 },
      { x: 800, y: 300 },
      60,
      { locationId: "loc_exit", locationName: "通往安都瑞尔内城" },
    );
    // 时钟到达后静态坐标已被推进到目的地，travel 即使尚未清空也按静态解析
    const arrivedTree = locationCharTree({
      name: "通往安都瑞尔内城",
      mapId: "royal_academy",
      x: 800,
      y: 300,
      travel,
    });
    assert.deepEqual(
      resolveCharacterLocationTagNames(arrivedTree, LOCATION_TAG_REGISTRY, emptyRoots(), 60),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "东北外街与东桥通道", "通往安都瑞尔内城"],
    );
    assert.deepEqual(
      resolveCharacterLocationTagNames(arrivedTree, LOCATION_TAG_REGISTRY, emptyRoots(), 90),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "东北外街与东桥通道", "通往安都瑞尔内城"],
    );
  });

  it("父图内旅途进入市政区：出发层级被当前采样区域替换", () => {
    const travel = travelStateOf(
      "anduria_city",
      { x: 150, y: 500 },
      { x: 600, y: 250 },
      60,
      { locationId: "loc_city_hall", locationName: "市政厅" },
    );
    const tree = locationCharTree({ name: "前往市政厅", mapId: "anduria_city", x: 150, y: 500, travel });
    const atStart = resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 0);
    assert.deepEqual(atStart, ["安都瑞尔城", "西北郊区与学府大道", "前往市政厅"]);
    // t=54：坐标 (555, 275) 位于市政区
    const inMunicipal = resolveCharacterLocationTagNames(tree, LOCATION_TAG_REGISTRY, emptyRoots(), 54);
    assert.deepEqual(inMunicipal, ["安都瑞尔城", "安都瑞尔", "安都瑞尔内城", "市政区", "前往市政厅"]);
    assert.equal(inMunicipal.includes("西北郊区与学府大道"), false, "离开原区域后旧区域 TAG 消失");
  });

  it("travel 字段损坏/非字符串时回退静态解析，不抛错", () => {
    const malformed = locationCharTree({
      name: "大图书馆",
      mapId: "royal_academy",
      x: 100,
      y: 100,
      travel: "{not-json",
    });
    assert.deepEqual(
      resolveCharacterLocationTagNames(malformed, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "学府核心区", "大图书馆"],
    );
    const wrongShape = locationCharTree({
      name: "大图书馆",
      mapId: "royal_academy",
      x: 100,
      y: 100,
      travel: { mapId: "royal_academy", segments: "oops" },
    });
    assert.deepEqual(
      resolveCharacterLocationTagNames(wrongShape, LOCATION_TAG_REGISTRY, emptyRoots(), 0),
      ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇", "王立高等学校", "学府核心区", "大图书馆"],
    );
  });
});
