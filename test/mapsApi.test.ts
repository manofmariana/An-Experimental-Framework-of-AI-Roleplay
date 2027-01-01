/**
 * 坐标地图全链路集成测试（integration 层：真实 HTTP + SessionHarness + 磁盘落盘校验）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { ProjectionBuilder } from "../src/application/activationContexts.js";
import { parsePlaceholders } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import { MAX_MAP_ASSET_BYTES } from "../src/resources/worldRepository.js";
import { SAVE_SCHEMA_VERSION } from "../src/truth/saveSchema.js";
import { serverHarness } from "./harness/server.js";

// 合法最小魔数载荷（PNG / JPEG / WebP）
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.from("RIFF\x18\x00\x00\x00WEBPVP8 ", "binary");

const SAMPLE_MAPS = {
  maps: [
    {
      id: "harbor",
      name: "白滩港",
      width: 1000,
      height: 600,
      background: "harbor.png",
      regions: [
        {
          id: "outer",
          name: "港区",
          polygon: [
            { x: 0, y: 0 },
            { x: 800, y: 0 },
            { x: 800, y: 600 },
            { x: 0, y: 600 },
          ],
          level: 2,
          description: "喧闹的贸易港湾",
        },
        {
          id: "secret-cellar",
          name: "暗潮地窖",
          parentId: "outer",
          polygon: [
            { x: 200, y: 200 },
            { x: 300, y: 200 },
            { x: 300, y: 300 },
            { x: 200, y: 300 },
          ],
          level: 9,
          description: "走私犯的秘密据点",
          tags: [{ name: "密道情报", level: 10 }],
        },
      ],
      locations: [
        {
          id: "pier",
          name: "栈桥",
          x: 100,
          y: 100,
        },
        {
          id: "vault",
          name: "走私密室",
          x: 250,
          y: 250,
          tags: [{ name: "密道情报", level: 10 }],
        },
      ],
    },
  ],
};

interface ApiReply {
  status: number;
  json: { ok: boolean; data?: unknown; error?: { code: string; message: string } };
}

async function callJson(port: number, method: string, urlPath: string, body?: unknown): Promise<ApiReply> {
  const resp = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = (await resp.json()) as ApiReply["json"];
  return { status: resp.status, json };
}

describe("世界包地图配置与底图资产 HTTP API", () => {
  it("GET/PUT /api/worlds/:setId/maps（200 读写 / 400 非法载荷零落盘）", async (t) => {
    const h = await serverHarness(t);

    // 初始缺文件 → exists: false
    const initial = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal(initial.status, 200);
    assert.equal((initial.json.data as { exists: boolean }).exists, false);

    // 合法写入
    const saved = await callJson(h.port, "PUT", "/api/worlds/w/maps", SAMPLE_MAPS);
    assert.equal(saved.status, 200);

    const fetched = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal(fetched.status, 200);
    const data = fetched.json.data as { exists: boolean; maps: { maps: { id: string }[] }; assets: string[] };
    assert.equal(data.exists, true);
    assert.equal(data.maps.maps[0]!.id, "harbor");
    assert.deepEqual(data.assets, []);

    // 非法载荷（成环）→ 400 零落盘
    const bad = await callJson(h.port, "PUT", "/api/worlds/w/maps", {
      maps: [
        {
          id: "bad",
          name: "Bad",
          width: 10,
          height: 10,
          regions: [
            {
              id: "r1",
              name: "R1",
              parentId: "r1",
              polygon: [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
                { x: 0, y: 1 },
              ],
              level: 1,
            },
          ],
        },
      ],
    });
    assert.equal(bad.status, 400);
    const afterBad = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal((afterBad.json.data as { maps: { maps: { id: string }[] } }).maps.maps[0]!.id, "harbor");
  });

  it("底图上传（JSON Base64 + 原始二进制、魔数校验、超 10MB 拒绝、GET 原始流、DELETE 清理）", async (t) => {
    const h = await serverHarness(t);

    // 1. JSON Base64 上传 PNG（含 data URI 前缀）
    const pngUp = await callJson(h.port, "POST", "/api/worlds/w/map-assets", {
      filename: "harbor.png",
      dataBase64: `data:image/png;base64,${PNG_BYTES.toString("base64")}`,
    });
    assert.equal(pngUp.status, 200);
    const pngAsset = (pngUp.json.data as { asset: { filename: string; mimeType: string; size: number; url: string } }).asset;
    assert.equal(pngAsset.filename, "harbor.png");
    assert.equal(pngAsset.mimeType, "image/png");
    assert.equal(pngAsset.size, PNG_BYTES.length);
    assert.equal(pngAsset.url, "/api/worlds/w/map-assets/harbor.png");

    // 2. 原始二进制上传 JPEG + WebP
    const jpgResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/map-assets?filename=photo.jpg`, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: JPEG_BYTES,
    });
    assert.equal(jpgResp.status, 200);

    const webpResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/map-assets?filename=tile.webp`, {
      method: "POST",
      headers: { "Content-Type": "image/webp" },
      body: WEBP_BYTES,
    });
    assert.equal(webpResp.status, 200);

    // 3. 伪装 PNG（扩展名 .png 但魔数是文本）→ 400
    const fake = await callJson(h.port, "POST", "/api/worlds/w/map-assets", {
      filename: "fake.png",
      dataBase64: Buffer.from("not a png file at all").toString("base64"),
    });
    assert.equal(fake.status, 400);

    // 4. 超 10MB 拒绝
    const oversized = Buffer.alloc(MAX_MAP_ASSET_BYTES + 16);
    PNG_BYTES.copy(oversized);
    const bigResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/map-assets?filename=huge.png`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: oversized,
    });
    assert.ok(bigResp.status === 413 || bigResp.status === 400, `预期 413/400，收到 ${bigResp.status}`);

    // 5. GET 返回原始二进制流（绕开 JSON envelope）
    const getPng = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/map-assets/harbor.png`);
    assert.equal(getPng.status, 200);
    assert.equal(getPng.headers.get("content-type"), "image/png");
    assert.equal(getPng.headers.get("cache-control"), "no-cache");
    const gotBytes = Buffer.from(await getPng.arrayBuffer());
    assert.deepEqual(gotBytes, PNG_BYTES);

    // 6. DELETE 清理，再次 GET 404
    const del = await callJson(h.port, "DELETE", "/api/worlds/w/map-assets/harbor.png");
    assert.equal(del.status, 200);
    const afterDel = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/map-assets/harbor.png`);
    assert.equal(afterDel.status, 404);
    const delMissing = await callJson(h.port, "DELETE", "/api/worlds/w/map-assets/harbor.png");
    assert.equal(delMissing.status, 404);
  });

  it("POST /api/worlds/:setId/maps/scaffold-template 安全补齐绑定字段", async (t) => {
    const h = await serverHarness(t);
    await callJson(h.port, "PUT", "/api/worlds/w/maps", SAMPLE_MAPS);
    const resp = await callJson(h.port, "POST", "/api/worlds/w/maps/scaffold-template", {});
    assert.equal(resp.status, 200);
    const data = resp.json.data as {
      ok: boolean;
      template: { character: { children: { location: { children: Record<string, unknown> } } } };
    };
    assert.equal(data.ok, true);
    const locChildren = data.template.character.children.location.children;
    assert.equal(locChildren["x"], "number");
    assert.equal(locChildren["y"], "number");
    assert.equal(locChildren["level"], "number");
    assert.equal(locChildren["region"], "string");
    assert.equal(locChildren["map_id"], "string");
  });
});

describe("存档 v46、map_context 注入迷雾隔离与 GET /api/session/map", () => {
  it("新会话入档 v46，map_context 向 GM 注入完整层级链与 level，角色读者受 TAG 迷雾隔离，GET /api/session/map 区分 realistic 与 omniscient", async (t) => {
    const h = await serverHarness(t, {
      worldId: "maptest",
      chars: [
        {
          id: "C0",
          name: "林澈",
          isPlayer: true,
          location: "栈桥",
          timer: 0,
          vars: { attachtags: ["aud", "vis"], location: { map_id: "harbor", x: 100, y: 100 } },
        },
        {
          id: "C1001",
          name: "暗影",
          location: "走私密室",
          timer: 500,
          vars: { attachtags: ["aud", "vis", "密道情报"], location: { map_id: "harbor", x: 250, y: 250 } },
        },
      ],
    });

    // 无活跃会话 → 404 NO_ACTIVE_SESSION
    const noSession = await callJson(h.port, "GET", "/api/session/map");
    assert.equal(noSession.status, 404);
    assert.equal(noSession.json.error?.code, "NO_ACTIVE_SESSION");

    // 写入 maps.json 并执行 scaffold-template
    const putMaps = await callJson(h.port, "PUT", "/api/worlds/maptest/maps", SAMPLE_MAPS);
    assert.equal(putMaps.status, 200);
    const scaffolded = await callJson(h.port, "POST", "/api/worlds/maptest/maps/scaffold-template", {});
    assert.equal(scaffolded.status, 200);

    // 启动新会话
    const runId = await h.coordinator.execute({ type: "new_session", worldSetId: "maptest" });
    const runRoot = path.join(h.dirs.saveDir, runId);
    const currentGen = fs.readFileSync(path.join(runRoot, "CURRENT"), "utf8").trim();
    const sysPath = path.join(runRoot, "generations", currentGen, "sys.json");
    const sysRaw = JSON.parse(fs.readFileSync(sysPath, "utf8")) as {
      schema_version: number;
      mapsRegistry: { maps: { id: string }[] };
    };
    assert.equal(sysRaw.schema_version, SAVE_SCHEMA_VERSION);
    assert.equal(sysRaw.schema_version, 47);
    assert.equal(sysRaw.mapsRegistry.maps[0]!.id, "harbor");

    // 渲染 map_context：GM 应见暗潮地窖/走私密室/level 9 与 C1001；C0 角色读者应只见港区/栈桥，不可见秘密区域/地点
    const session = (h.coordinator as unknown as { session: { liveTruth: () => Parameters<ProjectionBuilder["for"]>[1]["truth"] } }).session;
    const truth = session.liveTruth();
    const builder = new ProjectionBuilder();
    const catalog = parsePlaceholders({
      map_info: {
        description: "空间地图上下文",
        source: "map_context",
        segments: [{ kind: "entry", pass: { template: "{map_context.content}" } }],
      },
    });
    const tmpl = { id: "gm.decide" as const, modules: [{ key: "m", role: "system" as const, content: "{{map_info}}" }] };

    const gmMsgs = renderPrompt(tmpl, catalog, builder.for({ kind: "gm" }, { truth, proseWindowTurns: 5 }));
    const gmText = gmMsgs.map((m) => m.content).join("\n");
    assert.match(gmText, /白滩港/);
    assert.match(gmText, /港区\(level 2\) > 暗潮地窖\(level 9\)/);
    assert.match(gmText, /走私密室/);
    assert.match(gmText, /@C1001/);

    const c0Msgs = renderPrompt(
      tmpl,
      catalog,
      builder.for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 }),
    );
    const c0Text = c0Msgs.map((m) => m.content).join("\n");
    assert.match(c0Text, /港区\(level 2\)/);
    assert.match(c0Text, /栈桥/);
    assert.doesNotMatch(c0Text, /暗潮地窖/);
    assert.doesNotMatch(c0Text, /走私密室/);

    // 测试 GET /api/session/map（realistic vs omniscient）
    const realistic = await callJson(h.port, "GET", "/api/session/map?mode=realistic");
    assert.equal(realistic.status, 200);
    const realMap = (
      realistic.json.data as {
        enabled: boolean;
        maps: {
          backgroundUrl: string | null;
          regions: { id: string }[];
          locations: { id: string }[];
          characters: { cid: string }[];
        }[];
      }
    ).maps[0]!;
    assert.equal(realMap.backgroundUrl, "/api/worlds/maptest/map-assets/harbor.png");
    assert.deepEqual(realMap.regions.map((r) => r.id), ["outer"]);
    assert.deepEqual(realMap.locations.map((l) => l.id), ["pier"]);
    assert.deepEqual(realMap.characters.map((c) => c.cid), ["C0"], "拟真模式下后台角色 C1001 不可见");

    const omniscient = await callJson(h.port, "GET", "/api/session/map?mode=omniscient");
    assert.equal(omniscient.status, 200);
    const omniMap = (
      omniscient.json.data as {
        maps: {
          regions: { id: string }[];
          locations: { id: string }[];
          characters: { cid: string }[];
        }[];
      }
    ).maps[0]!;
    assert.deepEqual(omniMap.regions.map((r) => r.id), ["outer", "secret-cellar"]);
    assert.deepEqual(omniMap.locations.map((l) => l.id), ["pier", "vault"]);
    assert.deepEqual(omniMap.characters.map((c) => c.cid), ["C0", "C1001"]);

    // 测试 POST /api/session/map/preview-route（realistic vs omniscient）
    const previewBad = await callJson(h.port, "POST", "/api/session/map/preview-route", {
      targetLocationId: "pier",
      mode: "invalid",
    });
    assert.equal(previewBad.status, 400);

    const previewOk = await callJson(h.port, "POST", "/api/session/map/preview-route", {
      mapId: "harbor",
      targetX: 200,
      targetY: 100,
      mode: "realistic",
    });
    assert.equal(previewOk.status, 200);
    const previewData = previewOk.json.data as {
      ok: boolean;
      mapId: string;
      totalDistance: number;
      distanceUnit: string | null;
      rawPixelDistance: number;
      travelMinutes: number;
      segments: unknown[];
    };
    assert.equal(previewData.ok, true);
    assert.equal(previewData.mapId, "harbor");
    assert.equal(previewData.totalDistance, 100);
    assert.equal(previewData.distanceUnit, null);
    assert.equal(previewData.rawPixelDistance, 100);
    assert.ok(previewData.travelMinutes > 0);
    assert.ok(previewData.segments.length >= 1);
  });
});

describe("编辑端试算寻路 POST /api/worlds/:setId/maps/preview-route", () => {
  it("使用请求体草稿 registry 试算（含比例尺、速度、点数与连通路线），且不落盘", async (t) => {
    const h = await serverHarness(t);
    const draftRegistry = {
      travel: { baseSpeed: 10, groupSpeedMode: "min", roadSnapMaxDistance: 40 },
      maps: [
        {
          id: "draft",
          name: "草稿图",
          width: 400,
          height: 200,
          routingMode: "road",
          scale: { unitsPerPixel: 2, unit: "m" },
          locations: [{ id: "gate", name: "学府南桥", x: 100, y: 0 }],
          roads: [
            {
              id: "west",
              name: "西段",
              points: [
                { x: 0, y: 0 },
                { x: 100.4, y: 0.2 },
              ],
              pointRefs: [null, { kind: "location", id: "gate" }],
            },
            {
              id: "east",
              name: "东段",
              points: [
                { x: 99.2, y: 0.3 },
                { x: 200, y: 0 },
              ],
              pointRefs: [{ kind: "location", id: "gate" }, null],
            },
          ],
        },
      ],
    };
    const resp = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "draft",
      from: { x: 0, y: 0 },
      to: { x: 200, y: 0 },
      registry: draftRegistry,
    });
    assert.equal(resp.status, 200);
    const data = resp.json.data as {
      ok: boolean;
      mapId: string;
      routingMode: string;
      points: { x: number; y: number }[];
      totalDistance: number;
      rawPixelDistance: number;
      distanceUnit: string | null;
      speedUnit: string | null;
      speed: number;
      travelMinutes: number;
      usedRoadIds: string[];
      segments: unknown[];
    };
    assert.equal(data.ok, true);
    assert.equal(data.mapId, "draft");
    assert.equal(data.routingMode, "road");
    assert.equal(data.distanceUnit, "m");
    assert.equal(data.speedUnit, "m/min");
    assert.ok(Math.abs(data.rawPixelDistance - 200) < 1e-6);
    assert.ok(Math.abs(data.totalDistance - 400) < 1e-6);
    assert.equal(data.speed, 10);
    assert.equal(data.travelMinutes, 40);
    assert.deepEqual(data.usedRoadIds, ["west", "east"]);
    assert.ok(data.points.length >= 2);
    assert.ok(data.segments.length >= 2);
    const persisted = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal((persisted.json.data as { exists: boolean }).exists, false);
  });

  it("未提供 registry 时读取已落盘 maps.json，并对角色变量 speedExpr 安全回退 baseSpeed", async (t) => {
    const h = await serverHarness(t);
    const maps = {
      travel: {
        speedExpr: "actor.stats.SPD.current",
        baseSpeed: 12,
        groupSpeedMode: "min",
        distanceUnit: "m",
        roadSnapMaxDistance: 50,
      },
      maps: [
        {
          id: "disk",
          name: "落盘图",
          width: 300,
          height: 200,
          routingMode: "road",
          scale: { unitsPerPixel: 2, unit: "m" },
          roads: [{ id: "main", name: "主路", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }],
          locations: [{ id: "end", name: "终点", x: 50, y: 0 }],
        },
      ],
    };
    const saved = await callJson(h.port, "PUT", "/api/worlds/w/maps", maps);
    assert.equal(saved.status, 200);
    const resp = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "disk",
      from: { x: 0, y: 0 },
      to: { x: 50, y: 0 },
    });
    assert.equal(resp.status, 200);
    const data = resp.json.data as {
      ok: boolean;
      routingMode: string;
      totalDistance: number;
      rawPixelDistance: number;
      distanceUnit: string | null;
      speedUnit: string | null;
      speed: number;
      travelMinutes: number;
      points: { x: number; y: number }[];
    };
    assert.equal(data.ok, true);
    assert.equal(data.routingMode, "road");
    assert.equal(data.distanceUnit, "m");
    assert.equal(data.speedUnit, "m/min");
    assert.ok(Math.abs(data.rawPixelDistance - 50) < 1e-6);
    assert.ok(Math.abs(data.totalDistance - 100) < 1e-6);
    assert.equal(data.speed, 12);
    assert.equal(data.travelMinutes, 9);
    assert.deepEqual(data.points[0], { x: 0, y: 0 });
    assert.deepEqual(data.points[data.points.length - 1], { x: 50, y: 0 });
  });

  it("不可通行线阻断、超出吸附距离自动混合寻路与非法载荷给出明确反馈", async (t) => {
    const h = await serverHarness(t);
    const disconnected = {
      travel: { baseSpeed: 5, groupSpeedMode: "min", roadSnapMaxDistance: 100 },
      maps: [
        {
          id: "walled",
          name: "隔墙图",
          width: 500,
          height: 300,
          routingMode: "road",
          barriers: [{ id: "wall", name: "城墙", points: [{ x: 200, y: 0 }, { x: 200, y: 300 }] }],
          roads: [
            { id: "left", name: "左路", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] },
            { id: "right", name: "右路", points: [{ x: 300, y: 0 }, { x: 350, y: 0 }] },
          ],
        },
      ],
    };
    const unreachable = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "walled",
      from: { x: 10, y: 0 },
      to: { x: 320, y: 0 },
      registry: disconnected,
    });
    assert.equal(unreachable.status, 200);
    const unreachableData = unreachable.json.data as {
      ok: boolean;
      reason: string;
      routingMode: string;
      blockedBy?: { kind: string; id?: string; name?: string };
    };
    assert.equal(unreachableData.ok, false);
    assert.equal(unreachableData.routingMode, "road");
    assert.equal(unreachableData.blockedBy?.kind, "barrier");
    assert.equal(unreachableData.blockedBy?.id, "wall");
    assert.equal(unreachableData.blockedBy?.name, "城墙");
    assert.match(unreachableData.reason, /不可通行线 "城墙" 阻挡通行（仅可沿道路跨越）/);

    const tooFarRegistry = {
      travel: { baseSpeed: 5, groupSpeedMode: "min", roadSnapMaxDistance: 5 },
      maps: [
        {
          id: "offroad",
          name: "离路图",
          width: 500,
          height: 300,
          routingMode: "road",
          roads: [{ id: "left", name: "左路", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }],
        },
      ],
    };
    const offRoad = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "offroad",
      from: { x: 10, y: 20 },
      to: { x: 40, y: 0 },
      registry: tooFarRegistry,
    });
    assert.equal(offRoad.status, 200);
    const offRoadData = offRoad.json.data as {
      ok: boolean;
      rawPixelDistance: number;
      usedRoadIds: string[];
      speedUnit: string | null;
      blockedBy?: { kind: string };
    };
    assert.equal(offRoadData.ok, true);
    assert.equal(offRoadData.blockedBy, undefined);
    assert.equal(offRoadData.speedUnit, null);
    assert.deepEqual(offRoadData.usedRoadIds, []);
    assert.ok(Math.abs(offRoadData.rawPixelDistance - Math.hypot(30, 20)) < 1e-6);

    const badBody = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "offroad",
      from: { x: 0, y: 0 },
    });
    assert.equal(badBody.status, 400);

    const missingMap = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "ghost",
      from: { x: 0, y: 0 },
      to: { x: 10, y: 0 },
      registry: disconnected,
    });
    assert.equal(missingMap.status, 400);

    const invalidDraft = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "walled",
      from: { x: 0, y: 0 },
      to: { x: 10, y: 0 },
      registry: {
        maps: [
          {
            ...disconnected.maps[0]!,
            roads: [
              {
                id: "left",
                name: "左路",
                points: [
                  { x: 0, y: 0 },
                  { x: 50, y: 0 },
                ],
                pointRefs: [{ kind: "location", id: "ghost" }, null],
              },
            ],
          },
        ],
      },
    });
    assert.equal(invalidDraft.status, 400);
  });
});

describe("编辑端试算寻路：草稿 barriers 与 km/h 速度单位", () => {
  it("草稿注册表含不可通行线与 km/h：道路跨线成功并透传 speedUnit；无桥返回 barrier 阻塞；非法屏障 400", async (t) => {
    const h = await serverHarness(t);
    const baseRegistry = {
      travel: {
        baseSpeed: 6,
        groupSpeedMode: "min",
        distanceUnit: "m",
        speedUnit: "km/h",
        roadSnapMaxDistance: 20,
      },
      maps: [
        {
          id: "citadel",
          name: "王都",
          width: 1000,
          height: 600,
          routingMode: "road",
          scale: { unitsPerPixel: 2.5, unit: "m" },
          barriers: [
            { id: "inner_wall", name: "内城墙", points: [{ x: 400, y: 0 }, { x: 400, y: 600 }] },
            {
              id: "river",
              name: "安杜里亚河",
              points: [{ x: 0, y: 500 }, { x: 1000, y: 500 }],
              passable: true,
            },
          ],
          roads: [
            { id: "bridge", name: "城门大道", points: [{ x: 300, y: 300 }, { x: 500, y: 300 }], speedFactor: 1 },
          ],
          regions: [],
          locations: [{ id: "east", name: "东市", x: 1000, y: 300 }],
        },
      ],
    };
    const crossed = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "citadel",
      from: { x: 0, y: 300 },
      to: { x: 1000, y: 300 },
      registry: baseRegistry,
    });
    assert.equal(crossed.status, 200);
    const crossedData = crossed.json.data as {
      ok: boolean;
      routingMode: string;
      speedUnit: string | null;
      distanceUnit: string | null;
      totalDistance: number;
      rawPixelDistance: number;
      speed: number;
      travelMinutes: number;
      usedRoadIds: string[];
      segments: { roadId: string | null; length: number }[];
      points: { x: number; y: number }[];
    };
    assert.equal(crossedData.ok, true);
    assert.equal(crossedData.routingMode, "road");
    assert.equal(crossedData.distanceUnit, "m");
    assert.equal(crossedData.speedUnit, "km/h");
    assert.equal(crossedData.speed, 6);
    assert.equal(crossedData.rawPixelDistance, 1000);
    assert.equal(crossedData.totalDistance, 2500);
    assert.equal(crossedData.travelMinutes, 25);
    assert.deepEqual(crossedData.usedRoadIds, ["bridge"]);
    assert.ok(crossedData.segments.some((seg) => seg.roadId === "bridge"));
    assert.ok(crossedData.segments.some((seg) => seg.roadId === null));
    assert.deepEqual(crossedData.points[0], { x: 0, y: 300 });
    assert.deepEqual(crossedData.points[crossedData.points.length - 1], { x: 1000, y: 300 });

    // 无桥：不可通行线阻断，返回 barrier 阻塞及名称
    const noBridgeRegistry = {
      ...baseRegistry,
      maps: [{ ...baseRegistry.maps[0]!, roads: [] }],
    };
    const blocked = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "citadel",
      from: { x: 0, y: 300 },
      to: { x: 1000, y: 300 },
      registry: noBridgeRegistry,
    });
    assert.equal(blocked.status, 200);
    const blockedData = blocked.json.data as {
      ok: boolean;
      reason: string;
      blockedBy?: { kind: string; id?: string; name?: string };
    };
    assert.equal(blockedData.ok, false);
    assert.equal(blockedData.blockedBy?.kind, "barrier");
    assert.equal(blockedData.blockedBy?.id, "inner_wall");
    assert.equal(blockedData.blockedBy?.name, "内城墙");
    assert.match(blockedData.reason, /不可通行线 "内城墙" 阻挡通行（仅可沿道路跨越）/);

    // 非法屏障（重复 ID / 非法表达式）→ 400
    const duplicateIds = {
      ...baseRegistry,
      maps: [
        {
          ...baseRegistry.maps[0]!,
          barriers: [baseRegistry.maps[0]!.barriers[0]!, baseRegistry.maps[0]!.barriers[0]!],
        },
      ],
    };
    const dup = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "citadel",
      from: { x: 0, y: 300 },
      to: { x: 10, y: 300 },
      registry: duplicateIds,
    });
    assert.equal(dup.status, 400);
    const badExprRegistry = {
      ...baseRegistry,
      maps: [
        {
          ...baseRegistry.maps[0]!,
          barriers: [
            {
              ...baseRegistry.maps[0]!.barriers[0]!,
              passableWhen: "world.gateOpen ==",
            },
          ],
        },
      ],
    };
    const badExpr = await callJson(h.port, "POST", "/api/worlds/w/maps/preview-route", {
      mapId: "citadel",
      from: { x: 0, y: 300 },
      to: { x: 10, y: 300 },
      registry: badExprRegistry,
    });
    assert.equal(badExpr.status, 400);
  });

  it("PUT /api/worlds/:setId/maps 持久化 barriers 与 speedUnit，GET 回读一致", async (t) => {
    const h = await serverHarness(t);
    const payload = {
      travel: { baseSpeed: 6, groupSpeedMode: "min", distanceUnit: "m", speedUnit: "km/h" },
      maps: [
        {
          id: "fort",
          name: "要塞",
          width: 200,
          height: 200,
          scale: { unitsPerPixel: 50, unit: "cm" },
          barriers: [{ id: "wall", name: "内城墙", points: [{ x: 100, y: 0 }, { x: 100, y: 200 }] }],
        },
      ],
    };
    const saved = await callJson(h.port, "PUT", "/api/worlds/w/maps", payload);
    assert.equal(saved.status, 200);
    const fetched = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal(fetched.status, 200);
    const data = fetched.json.data as {
      exists: boolean;
      maps: {
        travel?: { speedUnit?: string };
        maps: { id: string; scale?: { unit: string }; barriers: { id: string; name: string }[] }[];
      };
    };
    assert.equal(data.exists, true);
    assert.equal(data.maps.travel?.speedUnit, "km/h");
    assert.equal(data.maps.maps[0]!.scale?.unit, "cm");
    assert.deepEqual(data.maps.maps[0]!.barriers.map((b) => b.id), ["wall"]);
    assert.equal(data.maps.maps[0]!.barriers[0]!.name, "内城墙");
  });

  it("PUT 拓扑校验：共享边界与父子嵌套放行、extraPolygons 往返、非父子交叉 400 零落盘且 GET 兼容存量交叉", async (t) => {
    const h = await serverHarness(t);
    const sq = (x: number, y: number, w: number, h2: number) => [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h2 },
      { x, y: y + h2 },
    ];

    // 共享边界 + 父子嵌套 + extraPolygons 全部放行
    const valid = await callJson(h.port, "PUT", "/api/worlds/w/maps", {
      maps: [
        {
          id: "river",
          name: "河畔城",
          width: 300,
          height: 200,
          regions: [
            { id: "west", name: "西岸区", polygon: sq(0, 0, 100, 100), extraPolygons: [sq(120, 0, 80, 100)], level: 1 },
            { id: "east", name: "东邻区", polygon: sq(200, 0, 80, 100), level: 1 },
            { id: "inner", name: "西岸内街", parentId: "west", polygon: sq(10, 10, 30, 30), level: 2 },
          ],
          locations: [],
        },
      ],
    });
    assert.equal(valid.status, 200);
    const roundTrip = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal(roundTrip.status, 200);
    const rtData = roundTrip.json.data as {
      maps: { maps: { regions: { id: string; extraPolygons?: unknown[][] }[] }[] };
    };
    assert.equal(rtData.maps.maps[0]!.regions[0]!.extraPolygons?.length, 1);

    // 非父子交叉 → 400 拒绝且零落盘
    const bad = await callJson(h.port, "PUT", "/api/worlds/w/maps", {
      maps: [
        {
          id: "overlap",
          name: "冲突城",
          width: 300,
          height: 200,
          regions: [
            { id: "a", name: "甲区", polygon: sq(0, 0, 100, 100), level: 1 },
            { id: "b", name: "乙区", polygon: sq(50, 50, 100, 100), level: 1 },
          ],
          locations: [],
        },
      ],
    });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error?.message ?? "", /甲区/);
    assert.match(bad.json.error?.message ?? "", /乙区/);

    // 原落盘文件未被覆盖
    const afterBad = await callJson(h.port, "GET", "/api/worlds/w/maps");
    const afterBadData = afterBad.json.data as { maps: { maps: { id: string }[] } };
    assert.equal(afterBadData.maps.maps[0]!.id, "river");

    // 存量磁盘上存在交叉草稿时 GET 仍可 200 读出以便打开编辑器修复
    const mapsPath = path.join(h.dirs.assetsDir, "w", "maps.json");
    fs.writeFileSync(
      mapsPath,
      JSON.stringify({
        maps: [
          {
            id: "legacy",
            name: "存量交叉城",
            width: 300,
            height: 200,
            regions: [
              { id: "a", name: "旧甲", polygon: sq(0, 0, 100, 100), level: 1 },
              { id: "b", name: "旧乙", polygon: sq(50, 50, 100, 100), level: 1 },
            ],
            locations: [],
          },
        ],
      }),
      "utf-8",
    );
    const legacyGet = await callJson(h.port, "GET", "/api/worlds/w/maps");
    assert.equal(legacyGet.status, 200);
    const legacyData = legacyGet.json.data as { maps: { maps: { id: string }[] } };
    assert.equal(legacyData.maps.maps[0]!.id, "legacy");
  });
});
