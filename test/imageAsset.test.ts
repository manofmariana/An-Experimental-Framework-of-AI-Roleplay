/**
 * 受控图片资产纯逻辑与角色 avatar 数据契约单元测试（unit 层，严格零 IO）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharacterManifestSchema } from "../src/agents/character.js";
import {
  IMAGE_ASSET_MIME_BY_EXT,
  detectImageMime,
  isSafeImageAssetFilename,
  mimeTypeForImageAsset,
} from "../src/shared/imageAsset.js";
import { CharactersStore, toCharacterTree } from "../src/truth/charactersStore.js";
import { writeVars } from "../src/truth/varWrite.js";
import {
  CHARACTER_FIELD_POLICY,
  SYSTEM_CHAR_CHILDREN,
  validateFrameworkTree,
  validateFrameworkValue,
} from "../src/vars/systemChar.js";
import {
  isSafeMapAssetFilename,
  mimeTypeForMapAsset,
  MAP_ASSET_MIME_BY_EXT,
} from "../src/vars/maps.js";
import { buildCharacterState, buildManifest, buildVarsTemplate } from "./builders/index.js";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x18, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, // WEBP
]);

describe("shared/imageAsset 纯函数", () => {
  it("白名单常量与 vars/maps 别名一致", () => {
    assert.deepEqual(IMAGE_ASSET_MIME_BY_EXT, {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
    });
    assert.equal(MAP_ASSET_MIME_BY_EXT, IMAGE_ASSET_MIME_BY_EXT);
    assert.equal(isSafeMapAssetFilename, isSafeImageAssetFilename);
    assert.equal(mimeTypeForMapAsset, mimeTypeForImageAsset);
  });

  it("isSafeImageAssetFilename 放行合法文件名并拒绝路径穿越/控制字符/非白名单扩展名", () => {
    assert.equal(isSafeImageAssetFilename("hero.png"), true);
    assert.equal(isSafeImageAssetFilename("portrait_01.JPG"), true);
    assert.equal(isSafeImageAssetFilename("avatar-v2.jpeg"), true);
    assert.equal(isSafeImageAssetFilename("林澈 头像.webp"), true);

    const invalid = [
      "",
      ".",
      "..",
      ".png",
      "a..b.png",
      "../hero.png",
      "dir/hero.png",
      "dir\\hero.png",
      "hero.png ",
      " hero.png",
      "hero\u0000.png",
      "hero\n.png",
      "hero.gif",
      "hero.svg",
      "hero.txt",
      "hero",
    ];
    for (const name of invalid) {
      assert.equal(isSafeImageAssetFilename(name), false, `应拒绝 ${JSON.stringify(name)}`);
    }
  });

  it("mimeTypeForImageAsset 按扩展名返回 MIME（大小写不敏感）", () => {
    assert.equal(mimeTypeForImageAsset("a.png"), "image/png");
    assert.equal(mimeTypeForImageAsset("a.JPG"), "image/jpeg");
    assert.equal(mimeTypeForImageAsset("a.jpeg"), "image/jpeg");
    assert.equal(mimeTypeForImageAsset("a.WeBp"), "image/webp");
    assert.equal(mimeTypeForImageAsset("../a.png"), null);
    assert.equal(mimeTypeForImageAsset("a.gif"), null);
  });

  it("detectImageMime 识别 PNG / JPEG / WebP 魔数并兼容 Buffer 与 Uint8Array", () => {
    assert.equal(detectImageMime(PNG_BYTES), "image/png");
    assert.equal(detectImageMime(Buffer.from(PNG_BYTES)), "image/png");
    assert.equal(detectImageMime(JPEG_BYTES), "image/jpeg");
    assert.equal(detectImageMime(WEBP_BYTES), "image/webp");

    assert.equal(detectImageMime(new Uint8Array([])), null);
    assert.equal(detectImageMime(PNG_BYTES.subarray(0, 4)), null);
    assert.equal(detectImageMime(new Uint8Array([0xff, 0xd8])), null);
    // RIFF 容器但非 WEBP
    assert.equal(
      detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])),
      null,
    );
    assert.equal(detectImageMime(Buffer.from("not an image")), null);
  });
});

describe("角色 avatar 数据契约与 CharactersStore 落树", () => {
  const tpl = buildVarsTemplate();

  it("SYSTEM_CHAR_CHILDREN 与 CHARACTER_FIELD_POLICY 已登记 avatar", () => {
    assert.deepEqual(SYSTEM_CHAR_CHILDREN["avatar"], {
      kind: "terminal",
      valueType: "string",
      system: true,
      nullable: true,
    });
    assert.deepEqual(CHARACTER_FIELD_POLICY["avatar"], { presence: "optional", write: "free" });
  });

  it("CharacterManifestSchema 校验可选 avatar", () => {
    const base = buildManifest({ id: "C0", isPlayer: true });
    const withoutAvatar = CharacterManifestSchema.parse(base);
    assert.equal(withoutAvatar.avatar, undefined);

    const withAvatar = CharacterManifestSchema.parse({ ...base, avatar: "hero.webp" });
    assert.equal(withAvatar.avatar, "hero.webp");

    assert.throws(
      () => CharacterManifestSchema.parse({ ...base, avatar: "../evil.png" }),
      /avatar 必须是合法图片文件名/,
    );
    assert.throws(
      () => CharacterManifestSchema.parse({ ...base, avatar: "bad.svg" }),
      /avatar 必须是合法图片文件名/,
    );
  });

  it("validateFrameworkValue 与 validateFrameworkTree 校验 avatar", () => {
    assert.doesNotThrow(() => validateFrameworkValue("avatar", null));
    assert.doesNotThrow(() => validateFrameworkValue("avatar", "c0.png"));
    assert.throws(() => validateFrameworkValue("avatar", ""), /合法图片文件名/);
    assert.throws(() => validateFrameworkValue("avatar", "a/b.png"), /合法图片文件名/);
    assert.throws(() => validateFrameworkValue("avatar", 123), /合法图片文件名/);

    const validTree = toCharacterTree(buildCharacterState({ cid: "C0", avatar: "c0.png" }));
    assert.doesNotThrow(() => validateFrameworkTree(validTree));

    const badTree = toCharacterTree(buildCharacterState({ cid: "C0", avatar: "../bad.png" }));
    assert.throws(() => validateFrameworkTree(badTree), /合法图片文件名/);
  });

  it("fromManifests / toCharacterTree / get / writeVars 正确读写可选 avatar", () => {
    const store = CharactersStore.fromManifests(
      [
        buildManifest({ id: "C0", isPlayer: true, avatar: "player.png" }),
        buildManifest({ id: "C1001", isPlayer: false }),
      ],
      0,
      tpl.characterVars,
      tpl.character,
    );

    assert.deepEqual(store.tree("C0")["avatar"], { value: "player.png", tags: [] });
    assert.equal(store.get("C0").avatar, "player.png");
    assert.equal(Object.hasOwn(store.get("C0").vars, "avatar"), false);

    assert.equal(Object.hasOwn(store.tree("C1001"), "avatar"), false);
    assert.equal(store.get("C1001").avatar, null);

    // toCharacterTree 支持显式 null
    const nullTree = toCharacterTree(buildCharacterState({ cid: "C1002", avatar: null }));
    assert.deepEqual(nullTree["avatar"], { value: null, tags: [] });

    // writeVars 支持写入合法文件名与 null，拒绝非法文件名
    const deps = { template: tpl, cidInstances: new Set(["C0", "C1001"]), progression: null };
    writeVars(
      { characters: store },
      [{ path: "characters.C1001.avatar", op: "=", value: "npc.jpg" }],
      "admin",
      deps,
    );
    assert.equal(store.get("C1001").avatar, "npc.jpg");

    writeVars(
      { characters: store },
      [{ path: "characters.C0.avatar", op: "=", value: null }],
      "admin",
      deps,
    );
    assert.equal(store.get("C0").avatar, null);

    assert.throws(
      () =>
        writeVars(
          { characters: store },
          [{ path: "characters.C1001.avatar", op: "=", value: "../oops.png" }],
          "admin",
          deps,
        ),
      /合法图片文件名/,
    );
  });
});
