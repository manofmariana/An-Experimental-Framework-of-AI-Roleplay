/**
 * 坐标地图旅途运行期集成测试（application 套件）：
 * 1. 角色 travel 状态持久化与原子回溯（setVars + VarChange undo/redo）；
 * 2. GM travels 校验与执行（straight/road 双模式、timer 覆盖、effectiveDurations、能力阻断、密道 TAG 群体通过/拒绝、父子地图切换）；
 * 3. 时钟推进与途中插值（中间坐标/区域/level 实时更新，到达时刻恢复地点名、清 travel 并合组）；
 * 4. 精确接近相遇（encounter_tick：双向相向移动组精确中断合组；跨图或同坐标异室静止实体不误报）；
 * 5. 旅途平和唤醒（peacefulWake: enabled=true, probability=1 → 途中平和唤醒且无恶性判定）；
 * 6. projectMapView / renderMapContextEntries / previewMapRoute（拟真隐藏无 TAG 密道、全知可见、旅途折线与 ETA 实时投影）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { buildHistory } from "../src/application/historyProjection.js";
import { ProjectionBuilder } from "../src/application/activationContexts.js";
import {
  advanceTravelsToClock,
  applyGmTravels,
  detectNextTravelEncounter,
  interruptCharacterTravel,
  syncCharacterMapPosition,
  validateGmTravels,
} from "../src/application/mapTravelEffects.js";
import { projectMapView, renderMapContextEntries } from "../src/application/mapProjection.js";
import { applyScheduleSetup } from "../src/application/scheduleEffects.js";
import type { DicePort } from "../src/ports.js";
import { MAX_OMNISCIENCE_WEIGHT } from "../src/tags/evaluate.js";
import { SYSTEM_OMNISCIENT_TAG } from "../src/tags/registry.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { actionReaderScope, readActionScope } from "../src/truth/actionCatalog.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { bindCascade, cascadeAllRoots, varWriteDepsOf, writeVars } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { resolveCharacterMapPosition } from "../src/vars/maps.js";
import { buildCharacterLocationCoords, type CharacterTravelState } from "../src/vars/mapTravel.js";
import { gateState } from "../src/vars/progression.js";
import { compileTriggerExpr } from "../src/vars/triggerExpr.js";
import {
  TEST_VARS_TEMPLATE_RAW,
  buildAdjudication,
  buildDecision,
  buildLocationTagTruth,
  buildManifest,
  buildPromptsStore,
  buildCharacterState,
  buildSysFile,
  buildSysStructsRaw,
  buildTruthStores,
  buildWorldTree,
  buildWorldActionsTree,
  LOCATION_TAG_MAPS_RAW,
  writeMapLocation,
} from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-map-travel-rt-");
const PAUSE_EVERY_STEP = { everyStep: true, beforeGm: false, afterGm: false, afterProse: false };

const MAP_TEMPLATE_RAW = {
  ...TEST_VARS_TEMPLATE_RAW,
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      location: {
        children: {
          map_id: "string",
          x: "number",
          y: "number",
          region: "string",
          level: "number",
        },
      },
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
          ],
        },
      },
      attachabilities: "ability_list",
      removeabilities: "ability_list",
      has_abilities: {
        valueType: "ability_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }],
        },
      },
    },
  },
};

const ABILITIES_RAW = {
  abilities: {
    climb: { description: "可翻越峭壁区域" },
  },
  channels: {},
};

const STRAIGHT_MAPS_RAW = {
  travel: {
    baseSpeed: 10,
    groupSpeedMode: "min" as const,
  },
  maps: [
    {
      id: "world",
      name: "边境荒原",
      width: 1000,
      height: 1000,
      kind: "world" as const,
      routingMode: "straight" as const,
      encounterDistance: 20,
      regions: [
        {
          id: "plains",
          name: "平原",
          polygon: [
            { x: 0, y: 0 },
            { x: 1000, y: 0 },
            { x: 1000, y: 1000 },
            { x: 0, y: 1000 },
          ],
          level: 1,
        },
        {
          id: "cliff",
          name: "峭壁",
          parentId: "plains",
          polygon: [
            { x: 100, y: 0 },
            { x: 200, y: 0 },
            { x: 200, y: 400 },
            { x: 100, y: 400 },
          ],
          level: 5,
          requiredAbilities: ["climb"],
        },
      ],
      locations: [
        { id: "west", name: "西镇", x: 0, y: 100 },
        { id: "east", name: "东营", x: 300, y: 100 },
        { id: "south", name: "南岗", x: 0, y: 500 },
        { id: "se", name: "东南驿", x: 300, y: 500 },
      ],
    },
    {
      id: "inn_submap",
      name: "西镇旅店",
      width: 200,
      height: 200,
      kind: "submap" as const,
      parentMapId: "world",
      parentLocationId: "west",
      encounterDistance: 20,
      regions: [],
      locations: [
        { id: "lobby", name: "大堂", x: 50, y: 50 },
        { id: "room1", name: "一楼客房", x: 120, y: 50 },
      ],
    },
  ],
};

const ROAD_MAPS_RAW = {
  travel: {
    baseSpeed: 10,
    groupSpeedMode: "min" as const,
  },
  maps: [
    {
      id: "valley",
      name: "双路峡谷",
      width: 500,
      height: 500,
      routingMode: "road" as const,
      barriers: [
        {
          id: "rift",
          name: "断崖裂谷",
          points: [
            { x: 100, y: 0 },
            { x: 100, y: 500 },
          ],
        },
      ],
      roads: [
        {
          id: "main_road",
          name: "大道",
          points: [
            { x: 0, y: 0 },
            { x: 0, y: 200 },
            { x: 200, y: 200 },
            { x: 200, y: 0 },
          ],
          bidirectional: true,
          level: 2,
          speedFactor: 1,
        },
        {
          id: "secret_path",
          name: "密道",
          points: [
            { x: 0, y: 0 },
            { x: 200, y: 0 },
          ],
          bidirectional: true,
          level: 4,
          speedFactor: 1,
          tags: [{ name: "密道情报", level: 10 }],
          description: "仅知情人晓得的捷径",
        },
      ],
      regions: [
        {
          id: "mid_zone",
          name: "峡谷中段",
          polygon: [
            { x: 50, y: 150 },
            { x: 150, y: 150 },
            { x: 150, y: 250 },
            { x: 50, y: 250 },
          ],
          level: 3,
        },
      ],
      locations: [
        { id: "start", name: "谷口", x: 0, y: 0 },
        { id: "end", name: "谷尾", x: 200, y: 0 },
      ],
    },
  ],
};

function fixedDice(value: number): DicePort {
  return () => value;
}

function makeTruth(
  mapsRegistry: unknown,
  chars: {
    cid: string;
    name: string;
    locationName: string;
    mapId?: string;
    x?: number;
    y?: number;
    timer?: number | null;
    group?: number;
    isPlayer?: boolean;
    abilities?: string[];
    tags?: string[];
    level?: number;
  }[],
  clock = 0,
): TruthStores {
  const sysData = buildSysFile(
    buildSysStructsRaw({
      varsTemplate: MAP_TEMPLATE_RAW,
      abilitiesRegistry: ABILITIES_RAW,
      mapsRegistry,
    }),
  );
  const sys = new SysStore(sysData);
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore(buildWorldTree(clock));
  const manifests = chars.map((spec) =>
    buildManifest({
      id: spec.cid,
      name: spec.name,
      isPlayer: spec.isPlayer ?? false,
      timer: spec.timer === undefined ? 0 : spec.timer,
      level: { current: spec.level ?? 1, upgraded: spec.level ?? 1 },
      location: { name: spec.locationName, level: 1 },
      vars: {
        attachtags: ["aud", "vis", ...(spec.tags ?? [])],
        attachabilities: [...(spec.abilities ?? [])],
      },
    }),
  );
  const characters = CharactersStore.fromManifests(
    manifests,
    clock,
    parsed.template.characterVars,
    parsed.template.character,
  );
  const deps = varWriteDepsOf(parsed, new Set(Object.keys(characters.all())));
  for (const spec of chars) {
    if (spec.group !== undefined && spec.group !== 0) {
      characters.setVars(spec.cid, { group: spec.group });
    }
    if (spec.mapId !== undefined || spec.x !== undefined || spec.y !== undefined) {
      characters.writeRaw(spec.cid, "location.map_id", { value: spec.mapId ?? "", tags: [] });
      characters.writeRaw(spec.cid, "location.x", { value: spec.x ?? 0, tags: [] });
      characters.writeRaw(spec.cid, "location.y", { value: spec.y ?? 0, tags: [] });
      const map = parsed.mapsRegistry.maps.find((candidate) => candidate.id === spec.mapId);
      if (map !== undefined) {
        writeVars(
          { world, characters },
          [
            {
              path: `characters.${spec.cid}.${parsed.mapsRegistry.bindings.coordsPath}`,
              op: "=",
              value: buildCharacterLocationCoords(parsed.mapsRegistry, map, spec.x ?? 0, spec.y ?? 0),
            },
          ],
          "program",
          deps,
        );
      }
    }
  }
  bindCascade({ world, characters }, deps);
  cascadeAllRoots({ world, characters }, deps);
  return {
    world,
    characters,
    events: new EventsStore(),
    loreStore: LoreStore.initFrom({}),
    prompts: buildPromptsStore(),
    archive: new ArchiveStore(),
    sys,
  } as unknown as TruthStores;
}

describe("mapTravelRuntime：持久状态、寻路执行、插值、相遇、平和唤醒与投影", () => {
  it("1. Character.travel 状态持久化、序列化与原子 VarChange 回溯", () => {
    const truth = makeTruth(STRAIGHT_MAPS_RAW, [
      { cid: "C0", name: "主角", locationName: "西镇", mapId: "world", x: 0, y: 100, isPlayer: true },
    ]);
    assert.equal(truth.characters.get("C0").travel, null);

    const travelState: CharacterTravelState = {
      mapId: "world",
      startedAt: 0,
      arriveAt: 30,
      speed: 10,
      segments: [
        {
          from: { x: 0, y: 100 },
          to: { x: 300, y: 100 },
          length: 300,
          startMinute: 0,
          endMinute: 30,
          speedFactor: 1,
          roadId: null,
          regionId: "plains",
          level: 1,
        },
      ],
      destination: { x: 300, y: 100, locationId: "east", locationName: "东营" },
      companionCids: ["C0"],
      peacefulWakeCount: 0,
    };

    const setChanges = truth.characters.setVars("C0", { travel: travelState });
    assert.ok(setChanges.length >= 1);
    const travelChange = setChanges.find((c) => c.path === "characters.C0.travel");
    assert.ok(travelChange !== undefined);
    assert.equal(
      typeof (travelChange.after as { value?: unknown })?.value,
      "string",
      "VarChange 外壳 value 应存储原子序列化字符串",
    );
    assert.deepEqual(truth.characters.get("C0").travel, travelState);

    // 模拟 save/reload 往返
    const reloaded = new CharactersStore(
      JSON.parse(JSON.stringify(truth.characters.saveData().characters)),
    );
    assert.deepEqual(reloaded.get("C0").travel, travelState);

    // 逆序回溯 travel 写入
    for (const ch of [...setChanges].reverse()) {
      truth.characters.revertChange(ch);
    }
    assert.equal(truth.characters.get("C0").travel, null);

    // 再次写入后清零，再回溯应恢复
    truth.characters.setVars("C0", { travel: travelState });
    const clearChanges = truth.characters.setVars("C0", { travel: null });
    assert.equal(truth.characters.get("C0").travel, null);
    for (const ch of [...clearChanges].reverse()) {
      truth.characters.revertChange(ch);
    }
    assert.deepEqual(truth.characters.get("C0").travel, travelState);
  });

  it("2. GM travels 校验与执行：能力阻断、密道 TAG 群体放行/绕路、timer 覆盖与父子地图切换", () => {
    // 2a. straight 模式：穿越峭壁需要全员持有 climb
    const blockedTruth = makeTruth(STRAIGHT_MAPS_RAW, [
      { cid: "C0", name: "主角", locationName: "西镇", mapId: "world", x: 0, y: 100, isPlayer: true, abilities: ["climb"] },
      { cid: "C1001", name: "随从", locationName: "西镇", mapId: "world", x: 0, y: 100, abilities: [] },
    ]);
    const blockedSys = parseSys(blockedTruth.sys.saveData());
    assert.throws(
      () =>
        validateGmTravels(blockedTruth, blockedSys, [
          { cids: ["C0", "C1001"], target_location_id: "east" },
        ]),
      /攀岩|climb/,
      "任一成员缺少所需能力应阻断通行并给出清晰报错",
    );

    // 补齐南路（无峭壁）可正常出发，且覆盖 timer 与 location.name
    const okRes = applyGmTravels(
      blockedTruth,
      blockedSys,
      [{ cids: ["C0", "C1001"], target_location_id: "south" }],
      fixedDice(10),
    );
    assert.equal(okRes.overriddenTimers.get("C0"), 40);
    assert.equal(okRes.overriddenTimers.get("C1001"), 40);
    assert.equal(blockedTruth.characters.get("C0").timer, 40);
    assert.equal(blockedTruth.characters.get("C0").location.name, "前往南岗");
    assert.equal(blockedTruth.characters.get("C1001").location.name, "前往南岗");
    assert.equal(blockedTruth.characters.get("C0").travel?.destination.locationName, "南岗");

    // 2b. road 模式：裂谷阻断离线直穿，密道 TAG（至少一人持有即可走捷径，无人持有绕走大道）
    const withTagTruth = makeTruth(ROAD_MAPS_RAW, [
      { cid: "C0", name: "向导", locationName: "谷口", mapId: "valley", x: 0, y: 0, isPlayer: true, tags: ["密道情报"] },
      { cid: "C1001", name: "同伴", locationName: "谷口", mapId: "valley", x: 0, y: 0 },
    ]);
    const withTagSys = parseSys(withTagTruth.sys.saveData());
    const fastRes = applyGmTravels(
      withTagTruth,
      withTagSys,
      [{ cids: ["C0", "C1001"], target_location_id: "end" }],
      fixedDice(10),
    );
    assert.equal(fastRes.overriddenTimers.get("C0"), 20, "持有密道情报时走 200 距离捷径 = 20 分钟");
    assert.ok(withTagTruth.characters.get("C0").travel!.segments.some((s) => s.roadId === "secret_path"));

    const noTagTruth = makeTruth(ROAD_MAPS_RAW, [
      { cid: "C0", name: "旅人", locationName: "谷口", mapId: "valley", x: 0, y: 0, isPlayer: true },
      { cid: "C1001", name: "同伴", locationName: "谷口", mapId: "valley", x: 0, y: 0 },
    ]);
    const noTagSys = parseSys(noTagTruth.sys.saveData());
    const slowRes = applyGmTravels(
      noTagTruth,
      noTagSys,
      [{ cids: ["C0", "C1001"], target_location_id: "end" }],
      fixedDice(10),
    );
    assert.equal(slowRes.overriddenTimers.get("C0"), 60, "无密道情报时绕走 600 距离大道 = 60 分钟");
    assert.ok(noTagTruth.characters.get("C0").travel!.segments.every((s) => s.roadId !== "secret_path"));
    assert.ok(noTagTruth.characters.get("C0").travel!.segments.some((s) => s.roadId === "main_road"));

    // 2c. 父子地图进入与退出（world <-> inn_submap）
    const subTruth = makeTruth(STRAIGHT_MAPS_RAW, [
      { cid: "C0", name: "主角", locationName: "西镇", mapId: "world", x: 0, y: 100, isPlayer: true },
    ]);
    const subSys = parseSys(subTruth.sys.saveData());
    applyGmTravels(
      subTruth,
      subSys,
      [{ cids: ["C0"], target_map_id: "inn_submap", target_location_id: "lobby" }],
      fixedDice(10),
    );
    assert.equal(subTruth.characters.get("C0").location.name, "大堂");
    assert.equal(subTruth.characters.get("C0").travel, null);
    assert.equal(
      (subTruth.characters.tree("C0")["location"] as Record<string, { value: unknown }>)["map_id"]?.value,
      "inn_submap",
    );

    // 从子地图返回父地图并前往南岗（从父地点西镇 (0,100) 出发 → (0,500) = 40 分钟）
    const exitRes = applyGmTravels(
      subTruth,
      subSys,
      [{ cids: ["C0"], target_map_id: "world", target_location_id: "south" }],
      fixedDice(10),
    );
    assert.equal(exitRes.overriddenTimers.get("C0"), 40);
    assert.equal(subTruth.characters.get("C0").travel?.mapId, "world");
    assert.equal(subTruth.characters.get("C0").travel?.destination.locationName, "南岗");
  });

  it("3. 时钟推进与途中插值：中程更新坐标/区域/level，抵达后恢复地点名并合组", () => {
    const truth = makeTruth(ROAD_MAPS_RAW, [
      { cid: "C0", name: "行者", locationName: "谷口", mapId: "valley", x: 0, y: 0, isPlayer: true, timer: 0 },
      { cid: "C1001", name: "守卫", locationName: "谷尾", mapId: "valley", x: 200, y: 0, timer: 60 },
    ]);
    const parsedSys = parseSys(truth.sys.saveData());
    applyGmTravels(truth, parsedSys, [{ cids: ["C0"], target_location_id: "end" }], fixedDice(10));
    assert.equal(truth.characters.get("C0").timer, 60);

    // 推进到 30 分钟（大道中段 x=100, y=200，位于峡谷中段）
    applyScheduleSetup(truth, { due: 30, actedClears: [], cycleIncrement: false, foreground: [] }, fixedDice(10));
    const midLoc = truth.characters.tree("C0")["location"] as Record<string, { value: unknown }>;
    assert.equal(midLoc["x"]?.value, 100);
    assert.equal(midLoc["y"]?.value, 200);
    assert.equal(midLoc["region"]?.value, "峡谷中段");
    assert.equal(truth.characters.get("C0").location.name, "前往谷尾", "途中不得篡改 location.name");
    assert.ok(truth.characters.get("C0").travel !== null);

    // 推进到 60 分钟抵达目的地，应清理 travel 并与 C1001 合组
    const arriveRes = advanceTravelsToClock(truth, parsedSys, 60, fixedDice(10));
    assert.deepEqual(arriveRes.arrivedCids, ["C0"]);
    assert.equal(truth.characters.get("C0").travel, null);
    assert.equal(truth.characters.get("C0").location.name, "谷尾");
    assert.ok(
      truth.characters.get("C0").group !== 0 &&
        truth.characters.get("C0").group === truth.characters.get("C1001").group,
      "抵达后应通过 rederiveGroups 与同地同刻角色合组",
    );
  });

  it("4. 精确接近相遇（encounter_tick）与静态跨图/异室防误报", async () => {
    // 4a. 防误报：不同地图与同坐标不同室内房间均不触发相遇
    const staticTruth = makeTruth(STRAIGHT_MAPS_RAW, [
      { cid: "C0", name: "甲", locationName: "房间A", mapId: "world", x: 0, y: 100, isPlayer: true },
      { cid: "C1001", name: "乙", locationName: "房间B", mapId: "world", x: 0, y: 100 },
      { cid: "C1002", name: "丙", locationName: "大堂", mapId: "inn_submap", x: 0, y: 100 },
    ]);
    const staticSys = parseSys(staticTruth.sys.saveData());
    assert.equal(detectNextTravelEncounter(staticTruth, staticSys, 0, 100), null);

    // 4b. GameSession 端到端相遇：C0 从南岗(0,500)→东南驿(300,500)，C1001 从东南驿→南岗
    //     距离 300，各速度 10，相向接近速度 20，encounterDistance = 20 → 距 20 发生在 t = (300 - 20)/20 = 14
    const worldId = "encounter_world";
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          location: "南岗",
          timer: 0,
          isPlayer: true,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "world", x: 0, y: 500 } },
        },
        {
          id: "C1001",
          name: "商队",
          location: "东南驿",
          timer: 30,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "world", x: 300, y: 500 } },
        },
      ],
      { varsTemplate: MAP_TEMPLATE_RAW, abilities: ABILITIES_RAW },
    );
    fs.writeFileSync(path.join(h.assetsDir, worldId, "maps.json"), JSON.stringify(STRAIGHT_MAPS_RAW, null, 2) + "\n");

    const s = h.makeSession(`run-enc-${process.pid}`, worldId, {
      gm: [
        buildAdjudication({
          narrativity: "skip",
          durations: [{ cid: "C0", span: { min: 1 } }],
          travels: [{ cids: ["C0"], target_location_id: "se" }],
        }),
      ],
      options: { rollDice: fixedDice(99) },
    });
    s.setPauseOptions(PAUSE_EVERY_STEP);
    // 给 C1001 设置反向旅途（从东南驿前往南岗，t=0..30）
    const sTruth = (s as unknown as { liveTruth: () => TruthStores }).liveTruth();
    const parsedSys = parseSys(sTruth.sys.saveData());
    applyGmTravels(sTruth, parsedSys, [{ cids: ["C1001"], target_location_id: "south" }], fixedDice(10));

    // 玩家回合 → GM 裁决启动 C0 旅途
    await s.handlePlayerInput(JSON.stringify(buildDecision({ action: "出发前往东南驿" })));
    await s.continuePipeline();
    assert.equal(h.charState(s, "C0").travel?.arriveAt, 30);
    assert.equal(h.charState(s, "C1001").travel?.arriveAt, 30);

    // 下一步应派发 encounter_tick 并于 t=14 精确中断双方旅途、合组
    await s.continuePipeline();
    assert.equal(s.getPipelineCurrent()?.kind, "encounter_tick");
    assert.equal(sTruth.world.clock, 14);
    assert.equal(h.charState(s, "C0").travel, null);
    assert.equal(h.charState(s, "C1001").travel, null);
    assert.equal(h.charState(s, "C0").location.name, h.charState(s, "C1001").location.name);
    assert.equal(h.charState(s, "C0").location.name, "平原");
    assert.ok(
      h.charState(s, "C0").group !== 0 &&
        h.charState(s, "C0").group === h.charState(s, "C1001").group,
      "相遇中断后双方应合并到同一个分组",
    );
    assert.equal(h.charState(s, "C0").timer, 14);
    assert.equal(h.charState(s, "C1001").timer, 14);
  });

  it("5. 旅途平和唤醒：enabled=true, probability=1 → 途中平和唤醒且无恶性判定", async () => {
    const peacefulMaps = {
      ...STRAIGHT_MAPS_RAW,
      travel: {
        baseSpeed: 10,
        groupSpeedMode: "min" as const,
        peacefulWake: {
          enabled: true,
          probability: 1,
          maxWakesPerTrip: 2,
        },
      },
    };
    const worldId = "peaceful_world";
    h.setupWorld(
      worldId,
      [
        {
          id: "C0",
          name: "主角",
          location: "南岗",
          timer: 0,
          isPlayer: true,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "world", x: 0, y: 500 } },
        },
        {
          id: "C1001",
          name: "旅人",
          location: "西镇",
          timer: 10,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "world", x: 0, y: 100 } },
        },
      ],
      { varsTemplate: MAP_TEMPLATE_RAW, abilities: ABILITIES_RAW },
    );
    fs.writeFileSync(path.join(h.assetsDir, worldId, "maps.json"), JSON.stringify(peacefulMaps, null, 2) + "\n");

    // 骰子队列：常规 GM 判定等取高值（100）使普通突发不命中，平和唤醒 roll 1 <= 10000 命中
    const incidentMissDice: DicePort = (sides) => (sides === 10000 ? 1 : sides);
    const s2 = h.makeSession(`run-peace-${process.pid}`, worldId, {
      gm: [
        buildAdjudication({
          narrativity: "skip",
          durations: [{ cid: "C0", span: { min: 1 } }],
        }),
        { text: "路边歇脚时遇到一位友好的行商。", deltas: [] },
      ],
      options: { rollDice: incidentMissDice },
    });
    s2.setPauseOptions(PAUSE_EVERY_STEP);
    const s2Truth = (s2 as unknown as { liveTruth: () => TruthStores }).liveTruth();
    const sys2 = parseSys(s2Truth.sys.saveData());
    applyGmTravels(s2Truth, sys2, [{ cids: ["C1001"], target_location_id: "south" }], incidentMissDice);
    // 让 C0 行动并经 GM skip 结算，触发 maybeTriggerIncident → 命中平和唤醒 C1001
    await s2.handlePlayerInput(JSON.stringify(buildDecision({ action: "整理行装" })));
    await s2.continuePipeline();

    const incStep = s2.getPipelineCurrent();
    assert.equal(incStep?.kind, "incident");
    const incResult = incStep?.result as {
      peaceful?: boolean;
      roll: { malignant: boolean; severity: number };
      target: { cids: string[] };
    };
    assert.equal(incResult.peaceful, true);
    assert.equal(incResult.roll.malignant, false);
    assert.equal(incResult.roll.severity, 0);
    assert.deepEqual(incResult.target.cids, ["C1001"]);
    assert.equal(h.charState(s2, "C1001").travel, null, "平和唤醒后旅途应中断落地");
    assert.equal(h.charState(s2, "C1001").timer, s2Truth.world.clock);

    // historyProjection 透传 peaceful
    const hist = buildHistory(s2.getEvents(), s2.getArchive(), s2.getPipelineCurrent());
    assert.equal(hist.mode, "full");
    if (hist.mode === "full") {
      const inc = hist.turns.flatMap((t) => t.incidents ?? [])[0];
      assert.equal(inc?.peaceful, true);
      assert.equal(inc?.malignant, false);
    }
  });

  it("6. projectMapView / renderMapContextEntries / previewMapRoute：密道 TAG 迷雾与实时插值", () => {
    const truth = makeTruth(ROAD_MAPS_RAW, [
      { cid: "C0", name: "旅人", locationName: "谷口", mapId: "valley", x: 0, y: 0, isPlayer: true, timer: 0 },
      { cid: "C1001", name: "向导", locationName: "谷口", mapId: "valley", x: 0, y: 0, timer: 0, tags: ["密道情报"] },
    ]);
    const parsedSys = parseSys(truth.sys.saveData());
    const playerScope = { tags: new Set(["aud", "vis", "C0", "谷口"]), omniscienceWeight: 0 };
    const omniScope = { tags: new Set([SYSTEM_OMNISCIENT_TAG]), omniscienceWeight: MAX_OMNISCIENCE_WEIGHT };

    // 拟真视图隐藏密道，全知视图展示密道
    const realView = projectMapView(truth, parsedSys, playerScope, "test", { selfCid: "C0", omniscient: false });
    assert.equal(realView.clock, 0);
    assert.equal(realView.maps[0]!.routingMode, "road");
    assert.deepEqual(realView.maps[0]!.roads.map((r) => r.id), ["main_road"]);

    const omniView = projectMapView(truth, parsedSys, omniScope, "test", { omniscient: true });
    assert.deepEqual(omniView.maps[0]!.roads.map((r) => r.id), ["main_road", "secret_path"]);

    // 启动 C0 沿大道移动并在 t=30 投影：应呈现实时坐标 (100, 200) 与 travel 折线
    applyGmTravels(truth, parsedSys, [{ cids: ["C0"], target_location_id: "end" }], fixedDice(10));
    truth.world.setClock(30);
    const midView = projectMapView(truth, parsedSys, playerScope, "test", { selfCid: "C0", omniscient: false });
    const c0Proj = midView.maps[0]!.characters.find((c) => c.cid === "C0")!;
    assert.equal(c0Proj.x, 100);
    assert.equal(c0Proj.y, 200);
    assert.ok(c0Proj.travel !== null);
    assert.equal(c0Proj.travel.destinationName, "谷尾");
    assert.equal(c0Proj.travel.progress, 0.5);
    assert.ok(c0Proj.travel.segments.length >= 1);

    // 提示词上下文注入：角色不可见密道但可见自身旅途 ETA；GM 可见密道与 travels 提醒
    const charCtx = renderMapContextEntries(truth, parsedSys, { kind: "character", cid: "C0" }, playerScope)
      .map((e) => e.content)
      .join("\n");
    assert.doesNotMatch(charCtx, /密道/);
    assert.match(charCtx, /大道/);
    assert.match(charCtx, /预计到达时刻 60/);

    const gmCtx = renderMapContextEntries(truth, parsedSys, { kind: "gm" }, omniScope)
      .map((e) => e.content)
      .join("\n");
    assert.match(gmCtx, /密道/);
    assert.match(gmCtx, /AdjudicationPackage\.travels/);

    // interruptCharacterTravel 直接落在大道名称上
    interruptCharacterTravel(truth, parsedSys, "C0", 30);
    assert.equal(truth.characters.get("C0").travel, null);
    assert.equal(truth.characters.get("C0").location.name, "大道");

    // GameSession.previewMapRoute：拟真模式不泄露密道，全知模式可走密道；同组能力门控生效
    const previewWorldId = "preview_world";
    h.setupWorld(
      previewWorldId,
      [
        {
          id: "C0",
          name: "旅人",
          location: "谷口",
          timer: 0,
          isPlayer: true,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "valley", x: 0, y: 0 } },
        },
      ],
      { varsTemplate: MAP_TEMPLATE_RAW, abilities: ABILITIES_RAW },
    );
    fs.writeFileSync(path.join(h.assetsDir, previewWorldId, "maps.json"), JSON.stringify(ROAD_MAPS_RAW, null, 2) + "\n");
    const ps = h.makeSession(`run-preview-${process.pid}`, previewWorldId);
    ps.setPauseOptions(PAUSE_EVERY_STEP);

    const realPreview = ps.previewMapRoute({ mapId: "valley", targetLocationId: "end", mode: "realistic" });
    assert.equal(realPreview.ok, true);
    if (realPreview.ok) {
      assert.equal(realPreview.travelMinutes, 60);
      assert.ok(!realPreview.usedRoadIds.includes("secret_path"));
    }
    const omniPreview = ps.previewMapRoute({ mapId: "valley", targetLocationId: "end", mode: "omniscient" });
    assert.equal(omniPreview.ok, true);
    if (omniPreview.ok) {
      assert.equal(omniPreview.travelMinutes, 20);
      assert.ok(omniPreview.usedRoadIds.includes("secret_path"));
    }
  });

  it("7. 比例尺地图：投影与 map_context 携带比例尺/带单位距离，相遇按比例尺换算，previewMapRoute 透传单位与像素距离", () => {
    const scaledMapsRaw = {
      travel: { baseSpeed: 75, groupSpeedMode: "min" as const, distanceUnit: "m" as const },
      maps: [
        {
          id: "city",
          name: "王都",
          width: 1000,
          height: 800,
          scale: { unitsPerPixel: 2.5, unit: "m" as const },
          encounterDistance: 50,
          locations: [
            { id: "gate", name: "城门", x: 0, y: 0 },
            { id: "plaza", name: "广场", x: 128, y: 0 },
            { id: "east", name: "东门", x: 100, y: 0 },
            { id: "far", name: "远驿", x: 568, y: 0 },
          ],
        },
      ],
    };
    const truth = makeTruth(scaledMapsRaw, [
      { cid: "C0", name: "旅人", locationName: "城门", mapId: "city", x: 0, y: 0, isPlayer: true },
      { cid: "C1", name: "哨兵", locationName: "哨站", mapId: "city", x: 70, y: 0 },
    ]);
    const parsedSys = parseSys(truth.sys.saveData());
    const playerScope = { tags: new Set(["aud", "vis", "C0", "城门"]), omniscienceWeight: 0 };
    const omniScope = { tags: new Set([SYSTEM_OMNISCIENT_TAG]), omniscienceWeight: MAX_OMNISCIENCE_WEIGHT };

    const view = projectMapView(truth, parsedSys, omniScope, "test", { omniscient: true });
    assert.deepEqual(view.maps[0]!.scale, { unitsPerPixel: 2.5, unit: "m" });
    assert.equal(view.maps[0]!.travelDistanceUnit, "m");

    const charCtx = renderMapContextEntries(truth, parsedSys, { kind: "character", cid: "C0" }, playerScope)
      .map((e) => e.content)
      .join("\n");
    assert.match(charCtx, /比例尺 2\.5 m\/px/);
    assert.match(charCtx, /距离 320 m/);
    assert.match(charCtx, /距离 1\.42 km/);

    const gmCtx = renderMapContextEntries(truth, parsedSys, { kind: "gm" }, omniScope)
      .map((e) => e.content)
      .join("\n");
    assert.match(gmCtx, /比例尺 2\.5 m\/px/);
    assert.match(gmCtx, /距离 320 m/);
    assert.match(gmCtx, /距离 1\.42 km/);

    // 相遇半径：50 m ÷ 2.5 m/px = 20 px；C0 4 分钟走 100 px（25 px/min），与 x=70 的静止者相距 20 px 时 t=2
    applyGmTravels(truth, parsedSys, [{ cids: ["C0"], target_location_id: "east" }], fixedDice(10));
    const encounter = detectNextTravelEncounter(truth, parsedSys, 0, 10);
    assert.ok(encounter !== null);
    assert.equal(encounter!.mapId, "city");
    assert.equal(encounter!.time, 2);

    // previewMapRoute 透传 distanceUnit 与 rawPixelDistance
    const previewWorldId = "scale-preview-world";
    h.setupWorld(
      previewWorldId,
      [
        {
          id: "C0",
          name: "旅人",
          location: "城门",
          timer: 0,
          isPlayer: true,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "city", x: 0, y: 0 } },
        },
      ],
      { varsTemplate: MAP_TEMPLATE_RAW, abilities: ABILITIES_RAW },
    );
    fs.writeFileSync(path.join(h.assetsDir, previewWorldId, "maps.json"), JSON.stringify(scaledMapsRaw, null, 2) + "\n");
    const ps = h.makeSession(`run-scale-preview-${process.pid}`, previewWorldId);
    ps.setPauseOptions(PAUSE_EVERY_STEP);
    const preview = ps.previewMapRoute({ mapId: "city", targetLocationId: "far", mode: "realistic" });
    assert.equal(preview.ok, true);
    if (preview.ok) {
      assert.equal(preview.totalDistance, 1420);
      assert.equal(preview.distanceUnit, "m");
      assert.equal(preview.rawPixelDistance, 568);
      assert.equal(preview.travelMinutes, 19);
    }
  });

  it("8. 标签微调字段投影透传：区域/道路/地点 labelOffset 拷贝与 labelHidden 仅在 true 时保留", () => {
    const labelMapsRaw = {
      travel: { baseSpeed: 10, groupSpeedMode: "min" as const },
      maps: [
        {
          id: "labels",
          name: "标签投影图",
          width: 800,
          height: 600,
          regions: [
            {
              id: "parent",
              name: "大区",
              polygon: [
                { x: 0, y: 0 },
                { x: 800, y: 0 },
                { x: 800, y: 600 },
                { x: 0, y: 600 },
              ],
              level: 1,
              labelOffset: { x: -14, y: 8 },
              labelHidden: true,
            },
            {
              id: "child",
              name: "小区",
              parentId: "parent",
              polygon: [
                { x: 100, y: 100 },
                { x: 300, y: 100 },
                { x: 300, y: 300 },
                { x: 100, y: 300 },
              ],
              level: 3,
              labelOffset: { x: 4, y: -6 },
              labelHidden: false,
            },
          ],
          roads: [
            {
              id: "road1",
              name: "主路",
              points: [
                { x: 0, y: 0 },
                { x: 400, y: 0 },
              ],
              labelOffset: { x: 2.5, y: -3.5 },
              labelHidden: true,
            },
            {
              id: "road2",
              name: "支路",
              points: [
                { x: 0, y: 50 },
                { x: 300, y: 50 },
              ],
              labelHidden: false,
            },
          ],
          locations: [
            { id: "l1", name: "地点甲", x: 120, y: 120, labelOffset: { x: 10, y: 20 }, labelHidden: true },
            { id: "l2", name: "地点乙", x: 200, y: 200, labelHidden: false },
          ],
        },
      ],
    };
    const truth = makeTruth(labelMapsRaw, [
      { cid: "C0", name: "旅人", locationName: "地点甲", mapId: "labels", x: 120, y: 120, isPlayer: true },
    ]);
    const parsedSys = parseSys(truth.sys.saveData());
    const omniScope = { tags: new Set([SYSTEM_OMNISCIENT_TAG]), omniscienceWeight: MAX_OMNISCIENCE_WEIGHT };
    const view = projectMapView(truth, parsedSys, omniScope, "test", { omniscient: true });
    const map = view.maps[0]!;
    const parent = map.regions.find((r) => r.id === "parent")!;
    const child = map.regions.find((r) => r.id === "child")!;
    const road1 = map.roads.find((r) => r.id === "road1")!;
    const road2 = map.roads.find((r) => r.id === "road2")!;
    const l1 = map.locations.find((l) => l.id === "l1")!;
    const l2 = map.locations.find((l) => l.id === "l2")!;

    assert.deepEqual(parent.labelOffset, { x: -14, y: 8 });
    assert.equal(parent.labelHidden, true);
    assert.deepEqual(child.labelOffset, { x: 4, y: -6 });
    assert.equal(child.labelHidden, undefined, "false 不写入投影");
    assert.deepEqual(road1.labelOffset, { x: 2.5, y: -3.5 });
    assert.equal(road1.labelHidden, true);
    assert.equal(road2.labelOffset, undefined);
    assert.equal(road2.labelHidden, undefined);
    assert.deepEqual(l1.labelOffset, { x: 10, y: 20 });
    assert.equal(l1.labelHidden, true);
    assert.equal(l2.labelOffset, undefined);
    assert.equal(l2.labelHidden, undefined);

    // 透传的是副本：修改投影不会污染原始注册表对象
    const before = parent.labelOffset!.x;
    parent.labelOffset!.x = 999;
    const viewAgain = projectMapView(truth, parsedSys, omniScope, "test", { omniscient: true });
    assert.equal(viewAgain.maps[0]!.regions.find((r) => r.id === "parent")!.labelOffset!.x, before);
  });

  it("9. 速度单位与不可通行线：投影 barriers/travelSpeedUnit、map_context 提示与 previewMapRoute 透传", () => {
    const citadelMapsRaw = {
      travel: {
        baseSpeed: 6,
        groupSpeedMode: "min" as const,
        distanceUnit: "m" as const,
        speedUnit: "km/h" as const,
        roadSnapMaxDistance: 50,
      },
      maps: [
        {
          id: "citadel",
          name: "王都",
          width: 1000,
          height: 600,
          routingMode: "road" as const,
          scale: { unitsPerPixel: 2.5, unit: "m" as const },
          barriers: [
            {
              id: "inner_wall",
              name: "内城墙",
              points: [
                { x: 400, y: 0 },
                { x: 400, y: 600 },
              ],
            },
            {
              id: "river",
              name: "安杜里亚河",
              points: [
                { x: 0, y: 500 },
                { x: 1000, y: 500 },
              ],
              passable: true,
            },
            {
              id: "secret_gate",
              name: "密门",
              points: [
                { x: 700, y: 0 },
                { x: 700, y: 100 },
              ],
              tags: [{ name: "密道情报", level: 5 }],
            },
            {
              id: "climb_wall",
              name: "峭壁",
              points: [
                { x: 800, y: 0 },
                { x: 800, y: 100 },
              ],
              requiredAbilities: ["climb"],
            },
          ],
          roads: [
            {
              id: "bridge",
              name: "城门大道",
              points: [
                { x: 300, y: 300 },
                { x: 500, y: 300 },
              ],
              speedFactor: 1,
            },
          ],
          regions: [],
          locations: [
            { id: "west", name: "西市", x: 0, y: 300 },
            { id: "east", name: "东市", x: 1000, y: 300 },
          ],
        },
      ],
    };
    const truth = makeTruth(citadelMapsRaw, [
      {
        cid: "C0",
        name: "旅人",
        locationName: "西市",
        mapId: "citadel",
        x: 0,
        y: 300,
        isPlayer: true,
        abilities: ["climb"],
      },
    ]);
    const parsedSys = parseSys(truth.sys.saveData());
    const playerScope = { tags: new Set(["aud", "vis", "C0", "西市"]), omniscienceWeight: 0 };
    const omniScope = { tags: new Set([SYSTEM_OMNISCIENT_TAG]), omniscienceWeight: MAX_OMNISCIENCE_WEIGHT };

    // 拟真投影：旅行者自身能力为 climb，可直穿峭壁；带 TAG 的密门对玩家不可见
    const realView = projectMapView(truth, parsedSys, playerScope, "test", { selfCid: "C0", omniscient: false });
    const realMap = realView.maps[0]!;
    assert.equal(realMap.travelSpeedUnit, "km/h");
    assert.equal(realMap.travelDistanceUnit, "m");
    assert.deepEqual(realMap.barriers.map((b) => b.id), ["inner_wall", "river", "climb_wall"]);
    const realById = new Map(realMap.barriers.map((b) => [b.id, b]));
    assert.equal(realById.get("inner_wall")!.passable, false);
    assert.deepEqual(realById.get("inner_wall")!.points, [
      { x: 400, y: 0 },
      { x: 400, y: 600 },
    ]);
    assert.deepEqual(realById.get("inner_wall")!.requiredAbilities, []);
    assert.equal(realById.get("river")!.passable, true);
    assert.equal(realById.get("climb_wall")!.passable, true);
    assert.deepEqual(realById.get("climb_wall")!.requiredAbilities, ["climb"]);

    // 全知投影：展示全部不可通行线；无具体旅行者上下文时能力门槛视为未满足
    const omniView = projectMapView(truth, parsedSys, omniScope, "test", { omniscient: true });
    const omniMap = omniView.maps[0]!;
    assert.equal(omniMap.travelSpeedUnit, "km/h");
    assert.deepEqual(omniMap.barriers.map((b) => b.id), ["inner_wall", "river", "secret_gate", "climb_wall"]);
    const omniById = new Map(omniMap.barriers.map((b) => [b.id, b]));
    assert.equal(omniById.get("inner_wall")!.passable, false);
    assert.equal(omniById.get("river")!.passable, true);
    assert.equal(omniById.get("secret_gate")!.passable, false);
    assert.equal(omniById.get("climb_wall")!.passable, false);

    // GM 提示词列出当前未放行的不可通行线：静态阻断、密门与能力门槛均在列，已放行的河不在列
    const gmCtx = renderMapContextEntries(truth, parsedSys, { kind: "gm" }, omniScope)
      .map((entry) => entry.content)
      .join("\n");
    assert.match(gmCtx, /不可通行线（仅沿道路可跨）：内城墙、密门、峭壁/);
    assert.doesNotMatch(gmCtx, /不可通行线（仅沿道路可跨）：[^\n]*护城河|安杜里亚河/);

    // 角色读者：只列自己不可跨越的可见线；持 climb 不列峭壁，且不泄露隐藏密门
    const charCtx = renderMapContextEntries(truth, parsedSys, { kind: "character", cid: "C0" }, playerScope)
      .map((entry) => entry.content)
      .join("\n");
    assert.match(charCtx, /不可通行线（仅沿道路可跨）：内城墙/);
    assert.doesNotMatch(charCtx, /密门/);
    assert.doesNotMatch(charCtx, /峭壁/);

    // previewMapRoute：由西市到东市需经城门大道跨内城墙，按 km/h 速度单位计算
    const previewWorldId = "citadel-preview-world";
    h.setupWorld(
      previewWorldId,
      [
        {
          id: "C0",
          name: "旅人",
          location: "西市",
          timer: 0,
          isPlayer: true,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "citadel", x: 0, y: 300 } },
        },
      ],
      { varsTemplate: MAP_TEMPLATE_RAW, abilities: ABILITIES_RAW },
    );
    fs.writeFileSync(path.join(h.assetsDir, previewWorldId, "maps.json"), JSON.stringify(citadelMapsRaw, null, 2) + "\n");
    const ps = h.makeSession(`run-citadel-preview-${process.pid}`, previewWorldId);
    ps.setPauseOptions(PAUSE_EVERY_STEP);

    const preview = ps.previewMapRoute({ mapId: "citadel", targetLocationId: "east", mode: "realistic" });
    assert.equal(preview.ok, true);
    if (preview.ok) {
      assert.equal(preview.speedUnit, "km/h");
      assert.equal(preview.distanceUnit, "m");
      assert.equal(preview.totalDistance, 2500);
      assert.equal(preview.rawPixelDistance, 1000);
      assert.equal(preview.speed, 6);
      assert.equal(preview.travelMinutes, 25);
      assert.deepEqual(preview.usedRoadIds, ["bridge"]);
      assert.ok(preview.segments.some((seg) => seg.roadId === "bridge"));
      assert.ok(preview.segments.some((seg) => seg.roadId === null));
    }
  });
});

describe("mapProjection：多级位置 TAG 经 actionReaderScope 参与区域可见性", () => {
  it("角色持王立高等学校时校园区域可见；离开校园回市政区后校园区域被过滤、市政区区域可见", () => {
    const taggedMaps = {
      ...structuredClone(LOCATION_TAG_MAPS_RAW),
      maps: LOCATION_TAG_MAPS_RAW.maps.map((map) => ({
        ...map,
        regions: map.regions.map((region) => ({
          ...region,
          ...(region.id === "reg_campus"
            ? { tags: [{ name: "王立高等学校", level: 2 }] }
            : region.id === "reg_municipal"
              ? { tags: [{ name: "市政区", level: 2 }] }
              : {}),
        })),
      })),
    };
    const truth = buildLocationTagTruth({ mapsRegistry: taggedMaps });
    const viewAt = () => {
      const parsed = parseSys(truth.sys.saveData());
      const scope = actionReaderScope(truth, "C0");
      return projectMapView(truth, parsed, scope, "location-tag-world");
    };

    // 大图书馆：处于王立高等学校内
    let view = viewAt();
    let academy = view.maps.find((map) => map.id === "royal_academy")!;
    let parent = view.maps.find((map) => map.id === "anduria_city")!;
    assert.ok(academy.regions.some((region) => region.id === "reg_campus"), "校园区域可见");
    assert.equal(parent.regions.some((region) => region.id === "reg_municipal"), false, "市政区区域不可见");

    // 奥术高地：仍持王立高等学校，校园区域保持可见
    writeMapLocation(truth, "C0", { mapId: "royal_academy", x: 450, y: 150, name: "奥术学院楼" });
    view = viewAt();
    academy = view.maps.find((map) => map.id === "royal_academy")!;
    assert.ok(academy.regions.some((region) => region.id === "reg_campus"));

    // 回到父图市政区：离校后校园区域不可见；持市政区后市政区区域可见
    writeMapLocation(truth, "C0", { mapId: "anduria_city", x: 600, y: 250, name: "市政厅" });
    view = viewAt();
    academy = view.maps.find((map) => map.id === "royal_academy")!;
    parent = view.maps.find((map) => map.id === "anduria_city")!;
    assert.equal(academy.regions.some((region) => region.id === "reg_campus"), false, "离校后校园区域被过滤");
    assert.ok(parent.regions.some((region) => region.id === "reg_municipal"), "市政区区域可见");
  });
});

describe("location.coords + has_tag 从动公式：Starfall 跨图场景与位置写入契约", () => {
  it("大图书馆 / 校外酒馆 / 父图入口 / 临时地点：coords 区域链与 has_tag 对齐，绝不含地图名与父图兴趣点名", () => {
    const truth = buildLocationTagTruth();
    const parsed = parseSys(truth.sys.saveData());
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 100, y: 100, regions: ["王立高等学校", "学府核心区"] },
    ]);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "大图书馆",
    ]);
    // 不泄露父图连接兴趣点名与地图名；无重复项
    const libraryTags = truth.characters.tagNames("C0");
    assert.equal(new Set(libraryTags).size, libraryTags.length, "池内不得有重复名");
    for (const forbidden of ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇"]) {
      assert.equal(libraryTags.includes(forbidden), false, `has_tag 不应含 ${forbidden}`);
    }

    // 校外街区酒馆：两层坐标；父层只剩父图区域链，末层为校外街区
    syncCharacterMapPosition(truth, parsed, "C0", "royal_academy", 800, 300, { locationName: "某酒馆" });
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 800, y: 300, regions: ["东北外街与东桥通道"] },
    ]);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "东北外街与东桥通道",
      "某酒馆",
    ]);

    // 站在父图连接兴趣点门口未进入子图：一层坐标 + 兴趣点作为末级地点名
    syncCharacterMapPosition(truth, parsed, "C0", "anduria_city", 150, 500, { locationName: "通往王立高等学校" });
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
    ]);
    assert.deepEqual(truth.characters.tagNames("C0"), ["C0", "西北郊区与学府大道", "通往王立高等学校"]);

    // 未预设兴趣点（临时地点）：坐标照常存区域链，location.name 独立由 GM 赋值
    syncCharacterMapPosition(truth, parsed, "C0", "royal_academy", 700, 450, { locationName: "废弃水车旁" });
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 700, y: 450, regions: ["东北外街与东桥通道"] },
    ]);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "东北外街与东桥通道",
      "废弃水车旁",
    ]);
    const pos = resolveCharacterMapPosition(truth.characters.tree("C0"), parsed.mapsRegistry);
    assert.equal(pos.map?.id, "royal_academy");
    assert.equal(pos.x, 700);
    assert.equal(pos.y, 450);
    assert.equal(pos.matchedLocation, null);
    assert.equal(pos.locationName, "废弃水车旁");
  });

  it("GM 改 location.name / 整体写 location 保留 coords 并级联重算 has_tag；program 直写 coords 同样级联", () => {
    const truth = buildLocationTagTruth();
    const parsed = parseSys(truth.sys.saveData());
    const deps = varWriteDepsOf(parsed, new Set(truth.characters.cids()));
    const initialCoords = structuredClone(truth.characters.get("C0").location.coords);
    assert.ok(initialCoords !== undefined);

    // 单字段更新 location.name：coords 原样保留，has_tag 以新地点名替换旧名
    const nameChanges = writeVars(
      { world: truth.world, characters: truth.characters },
      [{ path: "characters.C0.location.name", op: "=", value: "废弃水车旁" }],
      "generic",
      deps,
    );
    assert.ok(nameChanges.some((change) => change.path === "characters.C0.has_tag"));
    assert.deepEqual(truth.characters.get("C0").location.coords, initialCoords);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "废弃水车旁",
    ]);

    // GM 整体写 location（未给 coords）：坐标数组不被静默清空，池随新地点名重算
    writeVars(
      { world: truth.world, characters: truth.characters },
      [{ path: "characters.C0.location", op: "=", value: { name: "临时营地" } }],
      "generic",
      deps,
    );
    assert.deepEqual(truth.characters.get("C0").location.coords, initialCoords);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "临时营地",
    ]);

    // program 直写 coords：区域链随坐标变化，location.name 保持不变，has_tag 级联更新
    const municipalCoords = [
      { map_id: "anduria_city", x: 600, y: 250, regions: ["安都瑞尔", "安都瑞尔内城", "市政区"] },
    ];
    writeVars(
      { world: truth.world, characters: truth.characters },
      [{ path: "characters.C0.location.coords", op: "=", value: municipalCoords }],
      "program",
      deps,
    );
    assert.deepEqual(truth.characters.get("C0").location.coords, municipalCoords);
    assert.equal(truth.characters.get("C0").location.name, "临时营地");
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "安都瑞尔",
      "安都瑞尔内城",
      "市政区",
      "临时营地",
    ]);

    // GM 整体写 location 且显式提供 coords：替换坐标数组并级联重算
    const tavernCoords = [
      { map_id: "royal_academy", x: 800, y: 300, regions: ["东北外街与东桥通道"] },
    ];
    writeVars(
      { world: truth.world, characters: truth.characters },
      [{ path: "characters.C0.location", op: "=", value: { name: "某酒馆", coords: tavernCoords } }],
      "generic",
      deps,
    );
    assert.deepEqual(truth.characters.get("C0").location.coords, tavernCoords);
    assert.equal(truth.characters.get("C0").location.name, "某酒馆");
    assert.deepEqual(truth.characters.tagNames("C0"), ["C0", "东北外街与东桥通道", "某酒馆"]);
  });

  it("channel_methods 从动入 has_tag：triggerExpr / actionCatalog / activationContexts / progression.gate.tags 直接命中", () => {
    const world = {
      ...buildWorldTree(0),
      ...buildWorldActionsTree(["a_channel"], { a_channel: [{ name: "A", level: 1 }] }),
    };
    const truth = buildLocationTagTruth({ world });
    // 加点门槛直接命中坐标区域链中的高层区域名
    assert.equal(
      gateState({ tags: ["西北郊区与学府大道", "学府核心区"] }, truth.characters.tree("C0"), { current: 1 }).open,
      true,
    );
    assert.equal(gateState({ tags: ["市政区"] }, truth.characters.tree("C0"), { current: 1 }).open, false);

    truth.characters.setVars("C0", { channel: 1, channel_methods: ["A", "V"] });
    const tags = truth.characters.tagNames("C0");
    for (const name of ["1", "A", "V"]) assert.ok(tags.includes(name), `持频道后 has_tag 应含 ${name}`);
    const scopeTags = actionReaderScope(truth, "C0").tags;
    for (const name of ["1", "A", "V"]) assert.ok(scopeTags.has(name));
    assert.deepEqual([...(actionReaderScope(truth, "C0").categoryInstances?.channel ?? [])], ["1"]);
    assert.ok(actionReaderScope(truth, "C0").categoryInstances?.location?.has("学府核心区"));
    assert.equal(actionReaderScope(truth, "C0").categoryInstances?.location?.has("A"), false);
    assert.deepEqual(
      readActionScope(truth, "C0").list.map((entry) => entry.id),
      ["a_channel"],
      "挂 A 的公共动作对持频道者可见",
    );
    const projectionScope = new ProjectionBuilder()
      .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
      .vars().filter.scope;
    for (const name of ["1", "A", "V"]) assert.ok(projectionScope.tags.has(name));
    assert.deepEqual([...(projectionScope.categoryInstances?.channel ?? [])], ["1"]);
    assert.equal(projectionScope.categoryInstances?.location?.has("A"), false);
    const roots = () => ({
      world: truth.world.world,
      characters: truth.characters.trees(),
      sys: truth.sys.saveData(),
      bindings: { c: truth.characters.tree("C0") },
    });
    assert.equal(compileTriggerExpr('has_tag(c, "A")').evaluateBoolean(roots()), true);
    assert.equal(compileTriggerExpr('has_tag(c, "V")').evaluateBoolean(roots()), true);
    assert.equal(gateState({ tags: ["A"] }, truth.characters.tree("C0"), { current: 1 }).open, true);

    // 退频道 + 清空方法：has_tag 自动移出编号与 A/V，动作与门槛同步失效
    truth.characters.setVars("C0", { channel: null, channel_methods: [] });
    const after = truth.characters.tagNames("C0");
    for (const name of ["1", "A", "V"]) {
      assert.equal(after.includes(name), false, `退频道后 has_tag 不应残留 ${name}`);
    }
    assert.deepEqual(readActionScope(truth, "C0").list, []);
    assert.equal(compileTriggerExpr('has_tag(c, "A")').evaluateBoolean(roots()), false);
    assert.equal(gateState({ tags: ["A"] }, truth.characters.tree("C0"), { current: 1 }).open, false);
    const afterScope = new ProjectionBuilder()
      .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
      .vars().filter.scope;
    assert.equal(afterScope.tags.has("A"), false);
    assert.ok(afterScope.tags.has("西北郊区与学府大道"), "退频道不影响位置区域 TAG");
  });

  it("旅途推进实时同步 location.coords 与 has_tag：同刻采样无变化不产生 VarChange，跨区域旧 TAG 消失，到达后落目标地点名", () => {
    const truth = buildLocationTagTruth();
    const parsed = parseSys(truth.sys.saveData());
    const dice: DicePort = () => 10;
    applyGmTravels(truth, parsed, [{ cids: ["C0"], target_location_id: "loc_exit" }], dice);
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 100, y: 100, regions: ["王立高等学校", "学府核心区"] },
    ]);
    assert.ok(truth.characters.tagNames("C0").includes("前往通往安都瑞尔内城"));

    // 同刻重复推进：采样坐标/区域与树内一致 → 不产生任何 VarChange
    assert.deepEqual(advanceTravelsToClock(truth, parsed, 0, dice).changes, []);

    // t=30：进入奥术高地，学府核心区旧 TAG 消失
    advanceTravelsToClock(truth, parsed, 30, dice);
    assert.deepEqual(truth.characters.get("C0").location.coords?.[1]?.regions, ["王立高等学校", "奥术高地"]);
    let tags = truth.characters.tagNames("C0");
    assert.ok(tags.includes("奥术高地"));
    assert.ok(tags.includes("王立高等学校"));
    assert.ok(tags.includes("西北郊区与学府大道"));
    assert.equal(tags.includes("学府核心区"), false);

    // t=60：离开校园进入东北外街与东桥通道，校园层级 TAG 全部消失
    advanceTravelsToClock(truth, parsed, 60, dice);
    assert.deepEqual(truth.characters.get("C0").location.coords?.[1]?.regions, ["东北外街与东桥通道"]);
    tags = truth.characters.tagNames("C0");
    assert.ok(tags.includes("东北外街与东桥通道"));
    assert.ok(tags.includes("西北郊区与学府大道"));
    assert.equal(tags.includes("王立高等学校"), false);
    assert.equal(tags.includes("奥术高地"), false);

    // 到达：清空 travel，coords 落目的地 (800,300)，地点名恢复为目标地点
    const arriveAt = truth.characters.get("C0").travel!.arriveAt;
    const arrived = advanceTravelsToClock(truth, parsed, arriveAt, dice);
    assert.deepEqual(arrived.arrivedCids, ["C0"]);
    assert.equal(truth.characters.get("C0").travel, null);
    assert.deepEqual(truth.characters.get("C0").location.coords?.[1], {
      map_id: "royal_academy",
      x: 800,
      y: 300,
      regions: ["东北外街与东桥通道"],
    });
    tags = truth.characters.tagNames("C0");
    assert.ok(tags.includes("东北外街与东桥通道"));
    assert.ok(tags.includes("通往安都瑞尔内城"));
    assert.equal(tags.includes("前往通往安都瑞尔内城"), false);
    assert.equal(tags.includes("王立高等学校"), false);
  });

  it("projectMapView 静态位置优先读取 location.coords 末项（临时地点也落在正确地图与坐标）", () => {
    const truth = buildLocationTagTruth();
    const parsed = parseSys(truth.sys.saveData());
    writeMapLocation(truth, "C0", { mapId: "royal_academy", x: 700, y: 450, name: "废弃水车旁" });
    const scope = actionReaderScope(truth, "C0");
    const view = projectMapView(truth, parsed, scope, "location-coords-world", { selfCid: "C0" });
    const academy = view.maps.find((map) => map.id === "royal_academy")!;
    const c0 = academy.characters.find((character) => character.cid === "C0");
    assert.ok(c0 !== undefined);
    assert.equal(c0.x, 700);
    assert.equal(c0.y, 450);
    assert.equal(c0.locationName, "废弃水车旁");
    assert.equal(c0.source, "coordinates");
    assert.deepEqual(c0.regionChain.map((region) => region.name), ["东北外街与东桥通道"]);
  });

  it("世界包未声明旧扁平字段/显式 coords：program 仍写入系统可选 location.coords，has_tag 同步区域链", () => {
    const truth = buildTruthStores({
      characters: {
        C0: buildCharacterState({
          cid: "C0",
          isPlayer: true,
          location: { name: "大图书馆", level: 1 },
        }),
      },
      sysStructs: {
        varsTemplate: TEST_VARS_TEMPLATE_RAW,
        mapsRegistry: LOCATION_TAG_MAPS_RAW,
      },
    });
    const parsed = parseSys(truth.sys.saveData());
    syncCharacterMapPosition(truth, parsed, "C0", "royal_academy", 100, 100);
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 100, y: 100, regions: ["王立高等学校", "学府核心区"] },
    ]);
    assert.deepEqual(truth.characters.tagNames("C0"), [
      "C0",
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "大图书馆",
    ]);
  });

  it("syncCharacterMapPosition 仅按 (map_id, x, y) 几何派生 region（忽略 location.regionId 覆盖），projectMapView 透传 extraPolygons", () => {
    const west = [
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 80, y: 100 },
      { x: 0, y: 100 },
    ];
    const east = [
      { x: 120, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 120, y: 100 },
    ];
    const other = [
      { x: 200, y: 0 },
      { x: 280, y: 0 },
      { x: 280, y: 100 },
      { x: 200, y: 100 },
    ];
    const mapsRaw = {
      maps: [
        {
          id: "m1",
          name: "双岸城",
          width: 300,
          height: 200,
          regions: [
            { id: "bank", name: "两岸区", polygon: west, extraPolygons: [east], level: 2 },
            { id: "other", name: "外城区", polygon: other, level: 3 },
          ],
          locations: [
            // 显式 regionId 故意指向 other，而坐标 (160, 50) 落在 bank 的附加地块内
            { id: "pier", name: "东岸码头", x: 160, y: 50, regionId: "other" },
          ],
        },
      ],
    };
    const truth = buildLocationTagTruth({ mapsRegistry: mapsRaw });
    const parsed = parseSys(truth.sys.saveData());
    const map = parsed.mapsRegistry.maps[0]!;
    const pier = map.locations[0]!;

    syncCharacterMapPosition(truth, parsed, "C0", "m1", 160, 50, {
      locationName: "东岸码头",
      location: pier,
    });
    const tree = truth.characters.tree("C0") as {
      location?: {
        region?: { value?: string };
      };
    };
    assert.equal(tree.location?.region?.value, "两岸区");
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "m1", x: 160, y: 50, regions: ["两岸区"] },
    ]);

    // 落到河面 (100, 50)：即使传入 pier（含 regionId: "other"），region 仍派生为 null / []
    syncCharacterMapPosition(truth, parsed, "C0", "m1", 100, 50, {
      locationName: "河面",
      location: pier,
    });
    const riverTree = truth.characters.tree("C0") as {
      location?: {
        region?: { value?: string | null };
      };
    };
    assert.equal(riverTree.location?.region?.value === "" || riverTree.location?.region?.value === null, true);
    assert.deepEqual(truth.characters.get("C0").location.coords, [
      { map_id: "m1", x: 100, y: 50, regions: [] },
    ]);

    // projectMapView：有 extraPolygons 时透传，无时省略
    const view = projectMapView(truth, parsed, actionReaderScope(truth, "C0"), "river-world", {
      omniscient: true,
    });
    const projectedRegions = view.maps[0]!.regions;
    assert.equal(projectedRegions[0]!.extraPolygons?.length, 1);
    assert.equal(Object.hasOwn(projectedRegions[1]!, "extraPolygons"), false);
  });
});
