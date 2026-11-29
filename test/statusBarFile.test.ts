/**
 * 状态栏模板文件仓储（contract 套件，真实临时目录）：缺文件 null、写读回环、
 * 覆盖写原子（.tmp → rename，旧内容被替换且无残留），以及非缺失读取错误原样抛出。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  STATUS_BAR_FILE,
  readStatusBarFile,
  statusBarPath,
  writeStatusBarFile,
} from "../src/resources/statusBarRepository.js";
import { tempDir } from "./harness/tempDir.js";

describe("statusbar 文件仓储", () => {
  it("STATUS_BAR_FILE / statusBarPath：run 根与世界包根同名文件", (t) => {
    const dir = tempDir("airp-statusbar-file-", t);
    assert.equal(STATUS_BAR_FILE, "statusbar.json");
    assert.equal(statusBarPath(dir), path.join(dir, "statusbar.json"));
  });

  it("缺文件 → null", (t) => {
    const dir = tempDir("airp-statusbar-file-missing-", t);
    assert.equal(readStatusBarFile(dir), null);
  });

  it("写读回环（UTF-8 文本原样）", (t) => {
    const dir = tempDir("airp-statusbar-file-roundtrip-", t);
    const content = JSON.stringify({ zones: { side: [], bottom: [] } }, null, 2) + "\n";
    writeStatusBarFile(dir, content);
    assert.equal(readStatusBarFile(dir), content);
    assert.ok(fs.existsSync(path.join(dir, "statusbar.json")));
  });

  it("覆盖写原子：旧内容被替换，且不残留 .tmp", (t) => {
    const dir = tempDir("airp-statusbar-file-overwrite-", t);
    writeStatusBarFile(dir, "旧内容\n");
    writeStatusBarFile(dir, "新内容\n");
    assert.equal(readStatusBarFile(dir), "新内容\n");
    assert.deepEqual(fs.readdirSync(dir), ["statusbar.json"]);
  });

  it("非缺失读取错误原样抛出（目标是目录）", (t) => {
    const dir = tempDir("airp-statusbar-file-error-", t);
    fs.mkdirSync(statusBarPath(dir));
    assert.throws(() => readStatusBarFile(dir), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.notEqual((err as NodeJS.ErrnoException).code, "ENOENT");
      return true;
    });
  });
});
