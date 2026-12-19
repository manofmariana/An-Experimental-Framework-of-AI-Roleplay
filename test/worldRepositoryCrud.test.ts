/**
 * 世界仓储 CRUD 契约测试（contract 层：真实临时目录 IO）。
 * 覆盖 createWorldSet / deleteWorldSet（无任何包名或剩余数量保护，允许删至 []）、
 * isValidWorldSetId、nextCharacterManifestId、createCharacterManifest / deleteCharacterManifest。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  WorldRepositoryError,
  createCharacterManifest,
  createWorldSet,
  deleteCharacterManifest,
  deleteWorldSet,
  isValidWorldSetId,
  listWorldSets,
  nextCharacterManifestId,
} from "../src/resources/worldRepository.js";
import { tempDir } from "./harness/tempDir.js";

function expectWorldError(fn: () => unknown, code: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof WorldRepositoryError, `预期 WorldRepositoryError，实得 ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

describe("worldRepository：世界包 CRUD（无包保护，允许空列表）", () => {
  it("isValidWorldSetId 校验合法字符集与路径穿越", () => {
    assert.equal(isValidWorldSetId("baitan"), true);
    assert.equal(isValidWorldSetId("my-world_01"), true);
    assert.equal(isValidWorldSetId(""), false);
    assert.equal(isValidWorldSetId("../escape"), false);
    assert.equal(isValidWorldSetId("a/b"), false);
    assert.equal(isValidWorldSetId("bad space"), false);
  });

  it("createWorldSet 支持空白骨架创建、克隆（排除 .DS_Store）、重名冲突与非法名", () => {
    const assetsDir = tempDir("ofair-world-crud-");
    const blankDir = createWorldSet(assetsDir, "blank_pack", {
      files: {
        "lores/default.json": "[]\n",
        "player.json": '{"id":"C0"}\n',
        "prompts/placeholders.json": "{}\n",
      },
    });
    assert.ok(fs.existsSync(path.join(blankDir, "lores", "default.json")));
    assert.ok(fs.existsSync(path.join(blankDir, "characters")));
    assert.ok(fs.existsSync(path.join(blankDir, "prompts", "placeholders.json")));
    assert.equal(fs.existsSync(path.join(blankDir, "tags.json")), false);

    // 写入 .DS_Store 验证克隆时排除
    fs.writeFileSync(path.join(blankDir, ".DS_Store"), "junk");
    const clonedDir = createWorldSet(assetsDir, "cloned_pack", { cloneFrom: "blank_pack" });
    assert.ok(fs.existsSync(path.join(clonedDir, "player.json")));
    assert.equal(fs.existsSync(path.join(clonedDir, ".DS_Store")), false);

    // 冲突 409 / 非法名 400 / 源不存在 404
    expectWorldError(() => createWorldSet(assetsDir, "blank_pack"), "WORLD_SET_CONFLICT");
    expectWorldError(() => createWorldSet(assetsDir, "../evil"), "INVALID_WORLD_SET");
    expectWorldError(() => createWorldSet(assetsDir, "x", { cloneFrom: "missing" }), "WORLD_SET_NOT_FOUND");
    expectWorldError(() => createWorldSet(assetsDir, "x", { cloneFrom: "" }), "INVALID_WORLD_SET");
  });

  it("deleteWorldSet 无包名/数量保护：可删除 baitan 副本并删空至 []", () => {
    const assetsDir = tempDir("ofair-world-del-");
    createWorldSet(assetsDir, "baitan", { files: { "player.json": "{}\n" } });
    createWorldSet(assetsDir, "other", { files: { "player.json": "{}\n" } });
    assert.deepEqual(listWorldSets(assetsDir), ["baitan", "other"]);

    deleteWorldSet(assetsDir, "baitan");
    assert.deepEqual(listWorldSets(assetsDir), ["other"]);

    deleteWorldSet(assetsDir, "other");
    assert.deepEqual(listWorldSets(assetsDir), []);

    expectWorldError(() => deleteWorldSet(assetsDir, "other"), "WORLD_SET_NOT_FOUND");
    expectWorldError(() => deleteWorldSet(assetsDir, "../bad"), "INVALID_WORLD_SET");
  });
});

describe("worldRepository：角色 manifest CRUD", () => {
  it("自动分配 ID、显式新建、重名冲突、禁删 C0 与删除不存在", () => {
    const worldDir = tempDir("ofair-char-crud-");
    assert.equal(nextCharacterManifestId(worldDir), "C1001");

    createCharacterManifest(worldDir, "C1001", { id: "C1001", name: "甲" });
    assert.equal(nextCharacterManifestId(worldDir), "C1002");

    createCharacterManifest(worldDir, "C1010", { id: "C1010", name: "乙" });
    assert.equal(nextCharacterManifestId(worldDir), "C1011");

    expectWorldError(() => createCharacterManifest(worldDir, "C0", { id: "C0" }), "INVALID_CHARACTER_ID");
    expectWorldError(() => createCharacterManifest(worldDir, "C01", { id: "C01" }), "INVALID_CHARACTER_ID");
    expectWorldError(() => createCharacterManifest(worldDir, "NPC1", { id: "NPC1" }), "INVALID_CHARACTER_ID");
    expectWorldError(() => createCharacterManifest(worldDir, "C1001", { id: "C1001" }), "CHARACTER_CONFLICT");

    expectWorldError(() => deleteCharacterManifest(worldDir, "C0"), "INVALID_CHARACTER_ID");
    expectWorldError(() => deleteCharacterManifest(worldDir, "bad-id"), "INVALID_CHARACTER_ID");
    deleteCharacterManifest(worldDir, "C1001");
    assert.equal(fs.existsSync(path.join(worldDir, "characters", "C1001.json")), false);
    expectWorldError(() => deleteCharacterManifest(worldDir, "C1001"), "CHARACTER_NOT_FOUND");
  });
});
