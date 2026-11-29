/**
 * 世界设定集解析单测：listWorldSets / resolveWorldDir（data/assets 目录布局）。
 * 旧 config.json 分层解析语义的对拍基准在 test/harness/legacyConfigResolver.ts，
 * 由迁移等价性测试消费。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_WORLD_SET,
  listWorldSets,
  resolveWorldDir,
} from "../src/config.js";

describe("世界设定集（data/assets）", () => {
  it("listWorldSets 含示例集 baitan", () => {
    assert.ok(listWorldSets().includes("baitan"));
  });

  it("resolveWorldDir：缺省回落默认集；非法/不存在拒绝", () => {
    assert.ok(resolveWorldDir().endsWith(DEFAULT_WORLD_SET));
    assert.ok(resolveWorldDir("baitan").endsWith("baitan"));
    assert.throws(() => resolveWorldDir("../etc"), /非法/);
    assert.throws(() => resolveWorldDir("no-such-set"), /不存在/);
  });
});
