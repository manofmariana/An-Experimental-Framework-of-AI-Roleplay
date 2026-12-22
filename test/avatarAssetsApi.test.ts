/**
 * 受控图片资产（avatars/icons）、角色头像校验与会话旁路拷贝集成测试（integration 层）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { MAX_AVATAR_ASSET_BYTES, MAX_ICON_ASSET_BYTES } from "../src/resources/worldRepository.js";
import { serverHarness } from "./harness/server.js";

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

describe("世界包受控图片资产 API（avatars / icons）", () => {
  it("支持 Base64 与二进制双上传、魔数校验、超体积 413、非法路径拒绝、列表/读取/删除", async (t) => {
    const h = await serverHarness(t);

    // 初始列表为空
    const emptyAvatars = await callJson(h.port, "GET", "/api/worlds/w/avatars");
    assert.equal(emptyAvatars.status, 200);
    assert.deepEqual((emptyAvatars.json.data as { assets: unknown[] }).assets, []);

    const emptyIcons = await callJson(h.port, "GET", "/api/worlds/w/icons");
    assert.equal(emptyIcons.status, 200);
    assert.deepEqual((emptyIcons.json.data as { assets: unknown[] }).assets, []);

    // avatars：JSON Base64（含 data URI 前缀）上传 PNG
    const avPng = await callJson(h.port, "POST", "/api/worlds/w/avatars", {
      filename: "hero.png",
      dataBase64: `data:image/png;base64,${PNG_BYTES.toString("base64")}`,
    });
    assert.equal(avPng.status, 200);
    assert.deepEqual((avPng.json.data as { asset: Record<string, unknown> }).asset, {
      filename: "hero.png",
      size: PNG_BYTES.length,
      mimeType: "image/png",
      url: "/api/worlds/w/avatars/hero.png",
    });

    // avatars：二进制上传 JPEG
    const avJpg = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/avatars?filename=ally.jpg`, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: JPEG_BYTES,
    });
    assert.equal(avJpg.status, 200);

    // avatars：二进制上传缺少 filename → 400
    const missingName = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/avatars`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: PNG_BYTES,
    });
    assert.equal(missingName.status, 400);

    // icons：二进制上传 WebP
    const icWebp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/icons?filename=sword.webp`, {
      method: "POST",
      headers: { "Content-Type": "image/webp" },
      body: WEBP_BYTES,
    });
    assert.equal(icWebp.status, 200);

    // icons：JSON Base64 上传 PNG（application/octet-stream 也测试一下）
    const icBin = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/icons?filename=badge.png`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: PNG_BYTES,
    });
    assert.equal(icBin.status, 200);

    // 列表顺序确定性
    const avList = await callJson(h.port, "GET", "/api/worlds/w/avatars");
    assert.equal(avList.status, 200);
    assert.deepEqual(
      (avList.json.data as { assets: { filename: string; url: string }[] }).assets,
      [
        { filename: "ally.jpg", url: "/api/worlds/w/avatars/ally.jpg" },
        { filename: "hero.png", url: "/api/worlds/w/avatars/hero.png" },
      ],
    );

    const icList = await callJson(h.port, "GET", "/api/worlds/w/icons");
    assert.equal(icList.status, 200);
    assert.deepEqual(
      (icList.json.data as { assets: { filename: string; url: string }[] }).assets,
      [
        { filename: "badge.png", url: "/api/worlds/w/icons/badge.png" },
        { filename: "sword.webp", url: "/api/worlds/w/icons/sword.webp" },
      ],
    );

    // 魔数不匹配 → 400
    const mismatch = await callJson(h.port, "POST", "/api/worlds/w/avatars", {
      filename: "fake.png",
      dataBase64: JPEG_BYTES.toString("base64"),
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.json.error?.code, "VALIDATION_ERROR");

    // 非法文件名（路径穿越 / 不支持扩展名）→ 400
    const traverseUp = await callJson(h.port, "POST", "/api/worlds/w/icons", {
      filename: "../escape.png",
      dataBase64: PNG_BYTES.toString("base64"),
    });
    assert.equal(traverseUp.status, 400);

    const badExt = await callJson(h.port, "POST", "/api/worlds/w/avatars", {
      filename: "script.svg",
      dataBase64: Buffer.from("<svg/>").toString("base64"),
    });
    assert.equal(badExt.status, 400);

    const traverseGet = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/avatars/%2e%2e%2fsecret.png`);
    assert.equal(traverseGet.status, 400);

    // 超体积 → 413（avatars > 2MB，icons > 512KB）
    const bigAvatar = Buffer.alloc(MAX_AVATAR_ASSET_BYTES + 16);
    PNG_BYTES.copy(bigAvatar);
    const bigAvatarResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/avatars?filename=big.png`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: bigAvatar,
    });
    assert.equal(bigAvatarResp.status, 413);

    const bigIcon = Buffer.alloc(MAX_ICON_ASSET_BYTES + 16);
    PNG_BYTES.copy(bigIcon);
    const bigIconResp = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/icons?filename=big.png`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: bigIcon,
    });
    assert.equal(bigIconResp.status, 413);

    // 读取原始二进制 + header
    const getAv = await fetch(`http://127.0.0.1:${h.port}/api/worlds/w/avatars/hero.png`);
    assert.equal(getAv.status, 200);
    assert.equal(getAv.headers.get("content-type"), "image/png");
    assert.equal(getAv.headers.get("cache-control"), "no-cache");
    assert.deepEqual(Buffer.from(await getAv.arrayBuffer()), PNG_BYTES);

    // 删除 + 再次读取/删除 404 ASSET_NOT_FOUND
    const delAv = await callJson(h.port, "DELETE", "/api/worlds/w/avatars/hero.png");
    assert.equal(delAv.status, 200);
    assert.equal((delAv.json.data as { deleted: string }).deleted, "hero.png");

    const getMissing = await callJson(h.port, "GET", "/api/worlds/w/avatars/hero.png");
    assert.equal(getMissing.status, 404);
    assert.equal(getMissing.json.error?.code, "ASSET_NOT_FOUND");

    const delMissing = await callJson(h.port, "DELETE", "/api/worlds/w/avatars/hero.png");
    assert.equal(delMissing.status, 404);
    assert.equal(delMissing.json.error?.code, "ASSET_NOT_FOUND");
  });
});

describe("角色 manifest avatar 与新会话旁路资产隔离/回退", () => {
  it("POST/PUT /api/characters 保存、校验与清除 avatar 字段", async (t) => {
    const h = await serverHarness(t);

    const created = await callJson(h.port, "POST", "/api/characters?set=w", {
      name: "新角色",
      avatar: "new_char.png",
      reaction: 1,
      location: { name: "广场" },
      timer: 0,
      level: { current: 1, upgraded: 1 },
      isPlayer: false,
      relations: [],
      initial_memories: [],
      vars: {},
    });
    assert.equal(created.status, 200);
    const id = (created.json.data as { id: string }).id;
    const read1 = await callJson(h.port, "GET", `/api/characters/${id}?set=w`);
    assert.equal((read1.json.data as { avatar?: string }).avatar, "new_char.png");

    // 非法 avatar → 400
    const badCreate = await callJson(h.port, "POST", "/api/characters?set=w", {
      name: "坏角色",
      avatar: "../evil.png",
      reaction: 1,
      location: { name: "广场" },
      timer: 0,
      level: { current: 1, upgraded: 1 },
      isPlayer: false,
      relations: [],
      initial_memories: [],
      vars: {},
    });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.json.error?.code, "VALIDATION_ERROR");

    // PUT 更新为另一张合法图
    const manifest = read1.json.data as Record<string, unknown>;
    const updated = await callJson(h.port, "PUT", `/api/characters/${id}?set=w`, {
      ...manifest,
      avatar: "updated.webp",
    });
    assert.equal(updated.status, 200);
    const read2 = await callJson(h.port, "GET", `/api/characters/${id}?set=w`);
    assert.equal((read2.json.data as { avatar?: string }).avatar, "updated.webp");

    // PUT 省略 avatar 清除字段
    const { avatar: _omit, ...clearedManifest } = read2.json.data as Record<string, unknown>;
    const cleared = await callJson(h.port, "PUT", `/api/characters/${id}?set=w`, clearedManifest);
    assert.equal(cleared.status, 200);
    const read3 = await callJson(h.port, "GET", `/api/characters/${id}?set=w`);
    assert.equal(Object.hasOwn(read3.json.data as Record<string, unknown>, "avatar"), false);
  });

  it("新会话拷贝 avatars/icons 至存档 run 根，优先读副本且无副本时回退世界包", async (t) => {
    const h = await serverHarness(t, { worldId: "assetworld" });

    // 无活跃会话 → 404 NO_ACTIVE_SESSION
    const noSess = await callJson(h.port, "GET", "/api/session/assets/avatars/hero.png");
    assert.equal(noSess.status, 404);
    assert.equal(noSess.json.error?.code, "NO_ACTIVE_SESSION");

    // 非法 bucket → 400 VALIDATION_ERROR
    const badBucket = await callJson(h.port, "GET", "/api/session/assets/maps/hero.png");
    assert.equal(badBucket.status, 400);
    assert.equal(badBucket.json.error?.code, "VALIDATION_ERROR");

    // 在世界包预置头像和图标
    assert.equal(
      (await callJson(h.port, "POST", "/api/worlds/assetworld/avatars", {
        filename: "hero.png",
        dataBase64: PNG_BYTES.toString("base64"),
      })).status,
      200,
    );
    assert.equal(
      (await callJson(h.port, "POST", "/api/worlds/assetworld/icons", {
        filename: "crest.webp",
        dataBase64: WEBP_BYTES.toString("base64"),
      })).status,
      200,
    );

    // 启动新会话
    const runId = await h.coordinator.execute({ type: "new_session", worldSetId: "assetworld" });
    const runRoot = path.join(h.dirs.saveDir, runId);

    // 拷贝在 run 根旁路目录，而非 generations/
    assert.equal(fs.existsSync(path.join(runRoot, "avatars", "hero.png")), true);
    assert.equal(fs.existsSync(path.join(runRoot, "icons", "crest.webp")), true);
    const currentGen = fs.readFileSync(path.join(runRoot, "CURRENT"), "utf8").trim();
    assert.equal(fs.existsSync(path.join(runRoot, "generations", currentGen, "avatars")), false);
    assert.equal(fs.existsSync(path.join(runRoot, "generations", currentGen, "icons")), false);

    // 修改并删除世界包资产后，活跃会话仍读到开局拷贝副本
    assert.equal(
      (await callJson(h.port, "POST", "/api/worlds/assetworld/avatars", {
        filename: "hero.png",
        dataBase64: PNG_BYTES_ALT.toString("base64"),
      })).status,
      200,
    );
    assert.equal((await callJson(h.port, "DELETE", "/api/worlds/assetworld/icons/crest.webp")).status, 200);

    const sessAvatar = await fetch(`http://127.0.0.1:${h.port}/api/session/assets/avatars/hero.png`);
    assert.equal(sessAvatar.status, 200);
    assert.equal(sessAvatar.headers.get("content-type"), "image/png");
    assert.equal(sessAvatar.headers.get("cache-control"), "no-cache");
    assert.deepEqual(Buffer.from(await sessAvatar.arrayBuffer()), PNG_BYTES);

    const sessIcon = await fetch(`http://127.0.0.1:${h.port}/api/session/assets/icons/crest.webp`);
    assert.equal(sessIcon.status, 200);
    assert.equal(sessIcon.headers.get("content-type"), "image/webp");
    assert.deepEqual(Buffer.from(await sessIcon.arrayBuffer()), WEBP_BYTES);

    // 会话开局后世界包新增资产（run 根无副本）→ 回退世界包
    assert.equal(
      (await callJson(h.port, "POST", "/api/worlds/assetworld/avatars", {
        filename: "late.jpg",
        dataBase64: JPEG_BYTES.toString("base64"),
      })).status,
      200,
    );
    const fallbackAvatar = await fetch(`http://127.0.0.1:${h.port}/api/session/assets/avatars/late.jpg`);
    assert.equal(fallbackAvatar.status, 200);
    assert.equal(fallbackAvatar.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await fallbackAvatar.arrayBuffer()), JPEG_BYTES);

    // 都不存在 → 404 ASSET_NOT_FOUND
    const missing = await callJson(h.port, "GET", "/api/session/assets/icons/nope.png");
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error?.code, "ASSET_NOT_FOUND");

    // 非法文件名 → 400 VALIDATION_ERROR
    const badPath = await fetch(`http://127.0.0.1:${h.port}/api/session/assets/avatars/%2e%2e%2fsecret.png`);
    assert.equal(badPath.status, 400);

    // 世界包被删除后，缺失资产仍返回 404 ASSET_NOT_FOUND
    fs.rmSync(path.join(h.dirs.assetsDir, "assetworld"), { recursive: true, force: true });
    const missingAfterWorldDel = await callJson(h.port, "GET", "/api/session/assets/avatars/absent.png");
    assert.equal(missingAfterWorldDel.status, 404);
    assert.equal(missingAfterWorldDel.json.error?.code, "ASSET_NOT_FOUND");
  });
});
