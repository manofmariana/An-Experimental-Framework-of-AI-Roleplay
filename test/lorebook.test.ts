import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveWorldDir } from "../src/config.js";
import {
  deleteLorebook,
  listLorebookIds,
  readLorebook,
  readLorebooks,
  renameLorebook,
  WorldRepositoryError,
  writeLorebook,
} from "../src/resources/worldRepository.js";
import { Lorebook } from "../src/truth/lorebook.js";
import { buildLoreEntry } from "./builders/index.js";
import { tempDir } from "./harness/tempDir.js";

describe("Lorebook（条目容器：ID 唯一 + 确定性排序；TAG 过滤在引擎）", () => {
  it("按 ID 取条目：返回按 ID 字典序排序（与传入顺序无关）", () => {
    const book = new Lorebook([
      buildLoreEntry("b", "乙"),
      buildLoreEntry("a", "甲"),
      buildLoreEntry("c", "丙"),
    ]);
    assert.deepEqual(
      book.getByIds(["c", "a"]).map((e) => e.id.value),
      ["a", "c"],
    );
    assert.throws(() => book.getByIds(["zz"]), /不存在/);
  });

  it("ID 重复拒装；all() 按 ID 排序", () => {
    assert.throws(
      () =>
        new Lorebook([
          buildLoreEntry("a", "甲"),
          buildLoreEntry("a", " duplicate"),
        ]),
      /重复/,
    );
    const book = new Lorebook([buildLoreEntry("b", "乙"), buildLoreEntry("a", "甲")]);
    assert.deepEqual(
      book.all().map((e) => e.id.value),
      ["a", "b"],
    );
  });

  it("按 order 升序 + 同 order 按 ID 字典序排序（缺省 order 视作 0）", () => {
    const book = new Lorebook([
      buildLoreEntry("a", "甲", [], 20),
      buildLoreEntry("c", "丙", []),
      buildLoreEntry("b", "乙", [], -5),
      buildLoreEntry("d", "丁", []),
    ]);
    assert.deepEqual(
      book.all().map((e) => e.id.value),
      ["b", "c", "d", "a"],
    );
    assert.deepEqual(
      book.getByIds(["a", "c", "b"]).map((e) => e.id.value),
      ["b", "c", "a"],
    );
  });

  it("出厂世界包 lores/default.json 可加载（末端外壳：tags 全部落在 content 末端）", () => {
    const book = Lorebook.load(path.join(resolveWorldDir("baitan"), "lores", "default.json"));
    assert.ok(book.all().length >= 3);
    const entry = book.getByIds(["loc_baitan"])[0]!;
    assert.equal(entry.content.value.startsWith("白滩镇"), true);
    assert.deepEqual(entry.content.tags, [{ name: "白滩镇：常识", level: 1 }]);
  });

  it("worldRepository 多世界书 CRUD 与旧单文件 lores.json 兼容迁移", () => {
    const dir = tempDir("airp-lorebooks-");
    // 旧单文件布局：向后兼容按 default 读取，写其他书本时自动迁移并清理旧文件
    fs.writeFileSync(path.join(dir, "lores.json"), JSON.stringify([buildLoreEntry("legacy_1", "旧内容")]));
    assert.deepEqual(listLorebookIds(dir), ["default"]);
    assert.equal(readLorebook(dir, "default")![0]!.id.value, "legacy_1");

    const geoSaved = writeLorebook(dir, "geo", [
      buildLoreEntry("g2", "二", [], 20),
      buildLoreEntry("g1", "一", [], 10),
    ]);
    assert.deepEqual(geoSaved.map((e) => e.id.value), ["g1", "g2"]);
    assert.equal(fs.existsSync(path.join(dir, "lores.json")), false, "迁移后应清理旧单文件");
    assert.equal(fs.existsSync(path.join(dir, "lores", "default.json")), true);
    assert.deepEqual(listLorebookIds(dir), ["default", "geo"]);
    assert.deepEqual(Object.keys(readLorebooks(dir)), ["default", "geo"]);

    // 重命名：合法成功、源不存在报 LOREBOOK_NOT_FOUND、目标已存在报 LOREBOOK_CONFLICT
    renameLorebook(dir, "geo", "geography");
    assert.deepEqual(listLorebookIds(dir), ["default", "geography"]);
    assert.throws(
      () => renameLorebook(dir, "nope", "x"),
      (err: unknown) => err instanceof WorldRepositoryError && err.code === "LOREBOOK_NOT_FOUND",
    );
    assert.throws(
      () => renameLorebook(dir, "geography", "default"),
      (err: unknown) => err instanceof WorldRepositoryError && err.code === "LOREBOOK_CONFLICT",
    );

    // 非法书本 ID 拒写
    assert.throws(
      () => writeLorebook(dir, "bad/id", []),
      (err: unknown) => err instanceof WorldRepositoryError && err.code === "INVALID_LOREBOOK_ID",
    );

    // 删除
    assert.equal(deleteLorebook(dir, "geography"), true);
    assert.equal(deleteLorebook(dir, "geography"), false);
    assert.deepEqual(listLorebookIds(dir), ["default"]);
  });
});
