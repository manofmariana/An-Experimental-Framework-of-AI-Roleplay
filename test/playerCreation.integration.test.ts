/**
 * 开局创角装配与只读路由集成测试（integration 层：真实 HTTP/WS + 临时世界包 + 磁盘落盘校验）。
 * 覆盖：
 * 1. createGameSession 带 playerOverrides：框架变量/地图坐标变量写入、从动上限自动重算、
 *    延迟 bonus 先落值再级联、预设头像与自定义上传头像隔离落盘到 save/{runId}/avatars/、
 *    非法上传/不存在预设拒装且零 Generation；
 * 2. 无 playerOverrides 向后兼容；WS new_session 透传 playerOverrides；
 * 3. GET /api/worlds/:setId/creation-info（有/无 creation/index.html、maps.json、avatars/、
 *    缺失 player.json / 损坏 vars-template.json）；
 * 4. GET /api/worlds/:setId/creation/*assetPath（HTML/JS/CSS/JSON/SVG/字体、嵌套子目录、404、
 *    目录穿越与符号链接逃逸拦截）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { MAX_AVATAR_ASSET_BYTES } from "../src/resources/worldRepository.js";
import { SAVE_SCHEMA_VERSION } from "../src/truth/saveSchema.js";
import { DEFAULT_MAP_BINDINGS } from "../src/vars/maps.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { readTerminal } from "../src/vars/tree.js";
import { ACTION_TYPE_CHILDREN } from "./builders/index.js";
import { serverHarness } from "./harness/server.js";
import { SessionHarness } from "./harness/session.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PNG_BYTES_ALT = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0xaa, 0xbb, 0xcc, 0xdd,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.from("RIFF\x18\x00\x00\x00WEBPVP8 ", "binary");

/** 创角装配模板：声明地图绑定扩展字段、作者嵌套/数组变量与两个从动字段。 */
const CREATION_TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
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
      gender: "string",
      age: "string",
      personality: "string",
      base: "number",
      cap: {
        valueType: "number",
        formula: { expr: "base + lv", binds: { base: "base", lv: "level.current" } },
      },
      bonus_echo: {
        valueType: "boolean",
        formula: { expr: "b > 0", binds: { b: "bonus" } },
      },
      attachabilities: "ability_list",
      location: {
        children: { level: "number", map_id: "string", x: "number", y: "number", region: "string" },
      },
      identity: { children: { title: "string" } },
      skills: {
        array: { children: { name: "string", describe: "string", effects: "string", attachtags: "string_list" } },
      },
      inventory: { array: { children: { id: "string", count: "number" } } },
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

const TPL = parseVarsTemplate(CREATION_TEMPLATE_RAW);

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

function playerTree(session: ReturnType<SessionHarness["makeSession"]>): Record<string, unknown> {
  const characters = session.getState().characters as Record<string, Record<string, unknown>>;
  const tree = characters["C0"];
  assert.ok(tree, "缺少玩家角色 C0");
  return tree;
}

function savedC0(runRoot: string): Record<string, Record<string, unknown>> {
  const current = fs.readFileSync(path.join(runRoot, "CURRENT"), "utf8").trim();
  const raw = JSON.parse(
    fs.readFileSync(path.join(runRoot, "generations", current, "characters.json"), "utf8"),
  ) as { characters: Record<string, Record<string, Record<string, unknown>>> };
  const tree = raw.characters["C0"];
  assert.ok(tree, "落盘缺少 C0");
  return tree;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// GameSession 级装配
// ---------------------------------------------------------------------------

describe("createGameSession 玩家覆写装配", () => {
  const h = new SessionHarness("airp-player-creation-");
  const worldId = `w-player-creation-${process.pid}`;
  h.setupWorld(
    worldId,
    [
      {
        id: "C0",
        name: "默认主角",
        isPlayer: true,
        location: "初始地点",
        timer: 0,
        vars: {
          attachtags: ["aud", "vis"],
          base: 10,
          identity: { title: "旅人" },
          skills: [{ name: "观察", describe: "看清细节", effects: "", attachtags: [] }],
          inventory: [{ id: "potion", count: 1 }],
        },
      },
      { id: "C1001", name: "同伴", timer: 0 },
    ],
    { varsTemplate: CREATION_TEMPLATE_RAW },
  );
  const worldDir = path.join(h.assetsDir, worldId);
  fs.mkdirSync(path.join(worldDir, "avatars"), { recursive: true });
  fs.writeFileSync(path.join(worldDir, "avatars", "preset.png"), PNG_BYTES);
  const playerJsonBefore = fs.readFileSync(path.join(worldDir, "player.json"), "utf8");

  it("变量覆写 + 地图坐标 + 从动上限重算 + 延迟 bonus 级联 + 自定义上传头像隔离落盘", () => {
    assert.equal(SAVE_SCHEMA_VERSION, 47);
    const runId = `run-creation-${process.pid}`;
    const session = h.makeSession(runId, worldId, {
      options: {
        playerOverrides: {
          vars: {
            name: "风行者",
            gender: "女",
            age: "22",
            personality: "冷静",
            "level.current": 3,
            "level.upgraded": 3,
            "location.name": "新港",
            "location.map_id": "harbor",
            "location.x": 120,
            "location.y": 45.5,
            "location.region": "码头",
            "location.level": 2,
            base: 20,
            "identity.title": "引路人",
            "skills[0].name": "潜行",
            "inventory[0].count": 3,
            attachtags: ["aud"],
            attachabilities: ["航海"],
            bonus: 2,
          },
          avatarUpload: {
            filename: "custom.png",
            dataBase64: `data:image/png;base64,${PNG_BYTES_ALT.toString("base64")}`,
          },
        },
      },
    });

    const tree = playerTree(session);
    assert.equal(readTerminal(tree, TPL.character, "name"), "风行者");
    assert.equal(readTerminal(tree, TPL.character, "gender"), "女");
    assert.equal(readTerminal(tree, TPL.character, "age"), "22");
    assert.equal(readTerminal(tree, TPL.character, "personality"), "冷静");
    assert.equal(readTerminal(tree, TPL.character, "level.current"), 3);
    assert.equal(readTerminal(tree, TPL.character, "level.upgraded"), 3);
    assert.equal(readTerminal(tree, TPL.character, "bonus"), 2);
    assert.equal(readTerminal(tree, TPL.character, "base"), 20);
    // 从动上限按覆写后的 base + level.current 重算；依赖 bonus 的从动字段在 bonus 落值后重算
    assert.equal(readTerminal(tree, TPL.character, "cap"), 23);
    assert.equal(readTerminal(tree, TPL.character, "bonus_echo"), true);
    assert.equal(readTerminal(tree, TPL.character, "location.name"), "新港");
    assert.equal(readTerminal(tree, TPL.character, "location.map_id"), "harbor");
    assert.equal(readTerminal(tree, TPL.character, "location.x"), 120);
    assert.equal(readTerminal(tree, TPL.character, "location.y"), 45.5);
    assert.equal(readTerminal(tree, TPL.character, "location.region"), "码头");
    assert.equal(readTerminal(tree, TPL.character, "location.level"), 2);
    assert.equal(readTerminal(tree, TPL.character, "identity.title"), "引路人");
    assert.equal(readTerminal(tree, TPL.character, "skills[0].name"), "潜行");
    assert.equal(readTerminal(tree, TPL.character, "skills[0].describe"), "看清细节");
    assert.equal(readTerminal(tree, TPL.character, "inventory[0].count"), 3);
    assert.equal(readTerminal(tree, TPL.character, "inventory[0].id"), "potion");
    assert.deepEqual(readTerminal(tree, TPL.character, "attachtags"), ["aud"]);
    assert.deepEqual(readTerminal(tree, TPL.character, "attachabilities"), ["航海"]);
    assert.deepEqual(readTerminal(tree, TPL.character, "has_tag"), ["aud", "C0", "新港"]);
    assert.equal(readTerminal(tree, TPL.character, "avatar"), "custom.png");

    // 自定义头像落盘到新存档 run 根 avatars/；世界包不被污染；预设头像随包拷贝
    const runRoot = path.join(h.saveDir, runId);
    const savedUpload = path.join(runRoot, "avatars", "custom.png");
    assert.equal(fs.existsSync(savedUpload), true);
    assert.deepEqual(fs.readFileSync(savedUpload), PNG_BYTES_ALT);
    assert.equal(fs.existsSync(path.join(runRoot, "avatars", "preset.png")), true);
    assert.equal(fs.existsSync(path.join(worldDir, "avatars", "custom.png")), false);
    assert.deepEqual(fs.readFileSync(path.join(worldDir, "avatars", "preset.png")), PNG_BYTES);
    assert.equal(fs.readFileSync(path.join(worldDir, "player.json"), "utf8"), playerJsonBefore);

    // Generation 1 落盘内容包含合并后的树与头像
    const persisted = savedC0(runRoot);
    assert.equal((persisted["name"] as { value: unknown }).value, "风行者");
    assert.equal((persisted["cap"] as { value: unknown }).value, 23);
    assert.equal((persisted["bonus"] as { value: unknown }).value, 2);
    assert.equal((persisted["avatar"] as { value: unknown }).value, "custom.png");
    assert.equal(
      ((persisted["location"] as Record<string, { value: unknown }>)["map_id"]!).value,
      "harbor",
    );
  });

  it("预设头像生效且不产生额外上传文件；avatarUpload 优先于 avatar", () => {
    const runPreset = `run-preset-${process.pid}`;
    const s1 = h.makeSession(runPreset, worldId, {
      options: { playerOverrides: { avatar: "preset.png", vars: { name: "预设头像主角" } } },
    });
    assert.equal(readTerminal(playerTree(s1), TPL.character, "avatar"), "preset.png");
    assert.equal(fs.existsSync(path.join(h.saveDir, runPreset, "avatars", "preset.png")), true);
    assert.equal(fs.existsSync(path.join(h.saveDir, runPreset, "avatars", "custom.png")), false);

    const runUploadWins = `run-upload-wins-${process.pid}`;
    const s2 = h.makeSession(runUploadWins, worldId, {
      options: {
        playerOverrides: {
          vars: { name: "上传优先主角" },
          avatar: "preset.png",
          avatarUpload: { filename: "custom.webp", dataBase64: WEBP_BYTES.toString("base64") },
        },
      },
    });
    assert.equal(readTerminal(playerTree(s2), TPL.character, "avatar"), "custom.webp");
    assert.equal(
      fs.existsSync(path.join(h.saveDir, runUploadWins, "avatars", "custom.webp")),
      true,
    );
  });

  it("无 playerOverrides 调用保持向后兼容（默认 manifest + 正常落盘）", () => {
    const runId = `run-plain-${process.pid}`;
    const session = h.makeSession(runId, worldId);
    const tree = playerTree(session);
    assert.equal(readTerminal(tree, TPL.character, "name"), "默认主角");
    assert.equal(readTerminal(tree, TPL.character, "cap"), 11);
    assert.equal(readTerminal(tree, TPL.character, "bonus"), 0);
    assert.equal(readTerminal(tree, TPL.character, "avatar"), undefined);
    assert.equal(fs.existsSync(path.join(h.saveDir, runId, "CURRENT")), true);
  });

  it("非法上传 / 超限 / 不存在预设 / 非法预设文件名均拒装且零 Generation 落盘", () => {
    const cases: { tag: string; overrides: Record<string, unknown>; pattern: RegExp }[] = [
      {
        tag: "magic-mismatch",
        overrides: { avatarUpload: { filename: "fake.png", dataBase64: JPEG_BYTES.toString("base64") } },
        pattern: /不匹配/,
      },
      {
        tag: "bad-base64",
        overrides: { avatarUpload: { filename: "bad.png", dataBase64: "!!!not-base64!!!" } },
        pattern: /Base64/,
      },
      {
        tag: "empty-base64",
        overrides: { avatarUpload: { filename: "empty.png", dataBase64: "" } },
        pattern: /不能为空/,
      },
      {
        tag: "missing-preset",
        overrides: { avatar: "missing.png" },
        pattern: /预设头像不存在/,
      },
      {
        tag: "unsafe-preset",
        overrides: { avatar: "../player.json" },
        pattern: /预设头像/,
      },
    ];
    for (const item of cases) {
      const runId = `run-reject-${item.tag}-${process.pid}`;
      assert.throws(
        () => h.makeSession(runId, worldId, { options: { playerOverrides: item.overrides as never } }),
        item.pattern,
        `应拒绝 ${item.tag}`,
      );
      assert.equal(
        fs.existsSync(path.join(h.saveDir, runId, "CURRENT")),
        false,
        `${item.tag} 拒装后不应产生 Generation`,
      );
    }

    const big = Buffer.alloc(MAX_AVATAR_ASSET_BYTES + 8);
    PNG_BYTES.copy(big);
    const bigRun = `run-reject-too-large-${process.pid}`;
    assert.throws(
      () =>
        h.makeSession(bigRun, worldId, {
          options: {
            playerOverrides: {
              avatarUpload: { filename: "big.png", dataBase64: big.toString("base64") },
            },
          },
        }),
      /上限/,
    );
    assert.equal(fs.existsSync(path.join(h.saveDir, bigRun, "CURRENT")), false);
    assert.equal(fs.existsSync(path.join(worldDir, "avatars", "fake.png")), false);
    assert.equal(fs.existsSync(path.join(worldDir, "avatars", "big.png")), false);
  });
});

// ---------------------------------------------------------------------------
// HTTP 创角只读路由 + WS 透传
// ---------------------------------------------------------------------------

describe("世界包创角只读信息与静态资源 HTTP API", () => {
  it("creation-info：无/有 creation 入口、playerDefaults、characterTemplate、avatars、maps；损坏模板回落 null", async (t) => {
    const h = await serverHarness(t, { worldId: "creator" });
    const worldDir = path.join(h.dirs.assetsDir, "creator");
    const rawTemplate = JSON.parse(fs.readFileSync(path.join(worldDir, "vars-template.json"), "utf8")) as {
      character: unknown;
    };

    // 无 creation 目录 + 无 maps.json + 无 avatars
    const before = await callJson(h.port, "GET", "/api/worlds/creator/creation-info");
    assert.equal(before.status, 200);
    const info0 = before.json.data as Record<string, unknown>;
    assert.equal(info0["worldSetId"], "creator");
    assert.equal(info0["hasCustomCreator"], false);
    assert.equal(info0["entryUrl"], null);
    assert.equal((info0["playerDefaults"] as { name: string }).name, "玩家");
    assert.deepEqual(info0["characterTemplate"], rawTemplate.character);
    assert.deepEqual(info0["avatars"], []);
    assert.equal(info0["maps"], null);

    // 补齐 creation 静态文件 + 嵌套目录 + 世界包 avatars + maps.json
    const creationDir = path.join(worldDir, "creation");
    fs.mkdirSync(path.join(creationDir, "styles", "deep"), { recursive: true });
    fs.mkdirSync(path.join(creationDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(worldDir, "avatars"), { recursive: true });
    const files: Record<string, string> = {
      "index.html": "<!doctype html><html><body><h1>创角</h1></body></html>\n",
      "app.js": "export const answer = 42;\n",
      "styles/main.css": "body { color: #333; }\n",
      "styles/deep/data.json": JSON.stringify({ ok: true }) + "\n",
      "assets/logo.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>\n",
      "assets/font.woff2": "wOF2-fake-font-bytes",
      "assets/note.txt": "hello\n",
    };
    for (const [rel, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(creationDir, rel), content);
    }
    fs.writeFileSync(path.join(worldDir, "secret.txt"), "TOP-SECRET\n");
    fs.writeFileSync(path.join(worldDir, "avatars", "hero.png"), PNG_BYTES);
    fs.writeFileSync(path.join(worldDir, "avatars", "ally.jpg"), JPEG_BYTES);
    fs.writeFileSync(
      path.join(worldDir, "maps.json"),
      JSON.stringify({
        maps: [
          { id: "harbor", name: "白滩港", width: 1000, height: 600, background: "harbor.png" },
          { id: "cave", name: "暗洞", width: 400, height: 300 },
        ],
      }),
    );

    const after = await callJson(h.port, "GET", "/api/worlds/creator/creation-info");
    assert.equal(after.status, 200);
    const info = after.json.data as {
      worldSetId: string;
      hasCustomCreator: boolean;
      entryUrl: string | null;
      playerDefaults: { name: string };
      characterTemplate: unknown;
      avatars: { filename: string; url: string }[];
      maps: {
        bindings: Record<string, string>;
        maps: ({ id: string; background?: string; backgroundUrl: string | null })[];
      } | null;
    };
    assert.equal(info.hasCustomCreator, true);
    assert.equal(info.entryUrl, "/api/worlds/creator/creation/index.html");
    assert.equal(info.playerDefaults.name, "玩家");
    assert.deepEqual(info.characterTemplate, rawTemplate.character);
    assert.deepEqual(info.avatars, [
      { filename: "ally.jpg", url: "/api/worlds/creator/avatars/ally.jpg" },
      { filename: "hero.png", url: "/api/worlds/creator/avatars/hero.png" },
    ]);
    assert.ok(info.maps, "存在 maps.json 且 maps 非空时应返回 maps 载荷");
    assert.deepEqual(info.maps!.bindings, DEFAULT_MAP_BINDINGS);
    assert.equal(info.maps!.maps.length, 2);
    assert.equal(info.maps!.maps[0]!.id, "harbor");
    assert.equal(info.maps!.maps[0]!.background, "harbor.png");
    assert.equal(info.maps!.maps[0]!.backgroundUrl, "/api/worlds/creator/map-assets/harbor.png");
    assert.equal(info.maps!.maps[1]!.id, "cave");
    assert.equal(info.maps!.maps[1]!.backgroundUrl, null);

    // 文档兼容别名 /creation/info 返回同形载荷
    const alias = await callJson(h.port, "GET", "/api/worlds/creator/creation/info");
    assert.equal(alias.status, 200);
    assert.deepEqual(alias.json.data, after.json.data);

    // 空 maps 数组 → maps 回落 null；缺失文件的独立世界包：playerDefaults / characterTemplate 均 null
    fs.writeFileSync(path.join(worldDir, "maps.json"), JSON.stringify({ maps: [] }));
    const emptyMaps = await callJson(h.port, "GET", "/api/worlds/creator/creation-info");
    assert.equal((emptyMaps.json.data as { maps: unknown }).maps, null);

    const bareDir = path.join(h.dirs.assetsDir, "bare-world");
    fs.mkdirSync(bareDir, { recursive: true });
    const bare = await callJson(h.port, "GET", "/api/worlds/bare-world/creation-info");
    assert.equal(bare.status, 200);
    const bareInfo = bare.json.data as Record<string, unknown>;
    assert.equal(bareInfo["playerDefaults"], null);
    assert.equal(bareInfo["characterTemplate"], null);
    assert.equal(bareInfo["hasCustomCreator"], false);
    assert.deepEqual(bareInfo["avatars"], []);
    assert.equal(bareInfo["maps"], null);

    // vars-template.json 损坏 → characterTemplate 回落 null 不炸路由
    fs.writeFileSync(path.join(worldDir, "vars-template.json"), "{broken json");
    const broken = await callJson(h.port, "GET", "/api/worlds/creator/creation-info");
    assert.equal(broken.status, 200);
    assert.equal((broken.json.data as { characterTemplate: unknown }).characterTemplate, null);
    assert.equal((broken.json.data as { hasCustomCreator: boolean }).hasCustomCreator, true);
  });

  it("creation/*assetPath：返回正确 MIME/缓存头/内容、支持嵌套子目录；404 与目录穿越/反斜杠拦截", async (t) => {
    const h = await serverHarness(t, { worldId: "creator-assets" });
    const worldDir = path.join(h.dirs.assetsDir, "creator-assets");
    const creationDir = path.join(worldDir, "creation");
    fs.mkdirSync(path.join(creationDir, "styles", "deep"), { recursive: true });
    fs.mkdirSync(path.join(creationDir, "assets"), { recursive: true });
    const files: Record<string, string> = {
      "index.html": "<!doctype html><html><body><h1>创角</h1></body></html>\n",
      "app.js": "export const answer = 42;\n",
      "styles/main.css": "body { color: #333; }\n",
      "styles/deep/data.json": JSON.stringify({ ok: true }) + "\n",
      "assets/logo.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>\n",
      "assets/font.woff2": "wOF2-fake-font-bytes",
      "assets/note.txt": "hello\n",
    };
    for (const [rel, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(creationDir, rel), content);
    }
    fs.writeFileSync(path.join(worldDir, "secret.txt"), "TOP-SECRET\n");

    const expectAsset = async (
      urlPath: string,
      rel: string,
      mimeType: string,
    ): Promise<void> => {
      const resp = await fetch(`http://127.0.0.1:${h.port}${urlPath}`);
      assert.equal(resp.status, 200, `${urlPath} 应返回 200`);
      assert.equal(resp.headers.get("content-type"), mimeType);
      assert.equal(resp.headers.get("cache-control"), "no-cache");
      const text = files[rel]!;
      assert.equal(resp.headers.get("content-length"), String(Buffer.byteLength(text, "utf8")));
      assert.equal(await resp.text(), text);
    };

    await expectAsset("/api/worlds/creator-assets/creation/index.html", "index.html", "text/html; charset=utf-8");
    await expectAsset("/api/worlds/creator-assets/creation/app.js", "app.js", "text/javascript; charset=utf-8");
    await expectAsset("/api/worlds/creator-assets/creation/styles/main.css", "styles/main.css", "text/css; charset=utf-8");
    await expectAsset(
      "/api/worlds/creator-assets/creation/styles/deep/data.json",
      "styles/deep/data.json",
      "application/json; charset=utf-8",
    );
    await expectAsset("/api/worlds/creator-assets/creation/assets/logo.svg", "assets/logo.svg", "image/svg+xml");
    await expectAsset("/api/worlds/creator-assets/creation/assets/font.woff2", "assets/font.woff2", "font/woff2");
    await expectAsset("/api/worlds/creator-assets/creation/assets/note.txt", "assets/note.txt", "text/plain; charset=utf-8");

    // 不存在 / 目录 → 404 ASSET_NOT_FOUND
    for (const missing of [
      "/api/worlds/creator-assets/creation/nope.js",
      "/api/worlds/creator-assets/creation/styles",
    ]) {
      const resp = await fetch(`http://127.0.0.1:${h.port}${missing}`);
      assert.equal(resp.status, 404, `${missing} 应返回 404`);
      const body = (await resp.json()) as { ok: boolean; error?: { code: string } };
      assert.equal(body.ok, false);
      assert.equal(body.error?.code, "ASSET_NOT_FOUND");
    }
    // 缺资源段的 /creation/ 不命中通配路由（404）
    const noAssetPath = await fetch(`http://127.0.0.1:${h.port}/api/worlds/creator-assets/creation/`);
    assert.equal(noAssetPath.status, 404);

    // 目录穿越 / 反斜杠 / 绝对路径：400 且不泄漏 creation/ 外文件
    for (const bad of [
      "/api/worlds/creator-assets/creation/..%2fsecret.txt",
      "/api/worlds/creator-assets/creation/styles/..%2f..%2fsecret.txt",
      "/api/worlds/creator-assets/creation/%2e%2e%2fsecret.txt",
      "/api/worlds/creator-assets/creation/styles%5cmain.css",
      "/api/worlds/creator-assets/creation/%2fetc%2fpasswd",
    ]) {
      const resp = await fetch(`http://127.0.0.1:${h.port}${bad}`);
      const text = await resp.text();
      assert.ok(resp.status >= 400 && resp.status < 500, `${bad} 应返回 4xx（实际 ${resp.status}）`);
      assert.equal(text.includes("TOP-SECRET"), false, `${bad} 不得泄漏创角目录外文件`);
    }

    // 符号链接逃逸：creation/link.txt → 世界包外的 secret（无权限/不支持符号链接则跳过）
    const outside = path.join(h.sessions.root, "outside-secret.txt");
    fs.writeFileSync(outside, "TOP-SECRET-LINK\n");
    let linked = false;
    try {
      fs.symlinkSync(outside, path.join(creationDir, "escape.txt"), "file");
      linked = true;
    } catch {
      linked = false;
    }
    if (linked) {
      const resp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/creator-assets/creation/escape.txt`);
      const text = await resp.text();
      assert.ok(resp.status >= 400 && resp.status < 500, `符号链接逃逸应被拒绝（实际 ${resp.status}）`);
      assert.equal(text.includes("TOP-SECRET-LINK"), false);
    }
  });

  it("WS new_session 透传 playerOverrides：新会话落盘合并后的主角与预设头像", async (t) => {
    const h = await serverHarness(t, { worldId: "creator-ws" });
    const worldDir = path.join(h.dirs.assetsDir, "creator-ws");
    fs.mkdirSync(path.join(worldDir, "avatars"), { recursive: true });
    fs.writeFileSync(path.join(worldDir, "avatars", "preset.png"), PNG_BYTES);
    const playerBefore = fs.readFileSync(path.join(worldDir, "player.json"), "utf8");

    const ws = await h.connect();
    const requestId = "req-new-with-overrides";
    ws.send({
      type: "new_session",
      worldSetId: "creator-ws",
      requestId,
      playerOverrides: {
        vars: { name: "WS旅人", gender: "女", "location.name": "新港" },
        avatar: "preset.png",
      },
    });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const reply = await ws.waitFor(
      (m) => (m.type === "command_result" || m.type === "command_error") && m.requestId === requestId,
    );
    assert.equal(reply.type, "command_result", `新会话失败: ${JSON.stringify(reply)}`);
    const runId = snapshot.runId as string;
    assert.equal(h.coordinator.currentRunId, runId);

    const runRoot = path.join(h.dirs.saveDir, runId);
    const persisted = savedC0(runRoot);
    assert.equal((persisted["name"] as { value: unknown }).value, "WS旅人");
    assert.equal((persisted["gender"] as { value: unknown }).value, "女");
    assert.equal(
      ((persisted["location"] as Record<string, { value: unknown }>)["name"]!).value,
      "新港",
    );
    assert.equal((persisted["avatar"] as { value: unknown }).value, "preset.png");
    assert.equal(fs.existsSync(path.join(runRoot, "avatars", "preset.png")), true);
    assert.equal(fs.readFileSync(path.join(worldDir, "player.json"), "utf8"), playerBefore);

    // 非法覆写经 WS 返回 command_error 且不切换当前会话
    const badRequestId = "req-new-with-bad-overrides";
    ws.send({
      type: "new_session",
      worldSetId: "creator-ws",
      requestId: badRequestId,
      playerOverrides: { vars: { cid: "C9" } },
    });
    const badReply = await ws.waitFor(
      (m) => (m.type === "command_result" || m.type === "command_error") && m.requestId === badRequestId,
    );
    assert.equal(badReply.type, "command_error");
    assert.equal(h.coordinator.currentRunId, runId);
    await sleep(10);
  });
});
