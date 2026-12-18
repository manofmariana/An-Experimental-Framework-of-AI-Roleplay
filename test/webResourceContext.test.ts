/**
 * web/resource-context.js 单元测试（unit 层）：
 * URL 构造器携带 ?set=（编码）、身份捕获即不可变（冻结）、worldSetId 必填校验。
 * 零 IO：纯 URL 构造器直测。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createResourceContext,
  DEFAULT_USERNAME,
  loadSelectedWorldSet,
  PACK_SELECTION_KEY,
  saveSelectedWorldSet,
} from "../web/resource-context.js";

describe("createResourceContext：URL 构造器", () => {
  it("全部资源 URL 携带 ?set=（world/characters/单角色/单文件）", () => {
    const ctx = createResourceContext({ worldSetId: "baitan" });
    assert.equal(ctx.worldSetsUrl(), "/api/worlds"); // 列表端点跨包，不带 set
    assert.equal(ctx.worldUrl(), "/api/world?set=baitan");
    assert.equal(ctx.worldFileUrl("setting"), "/api/world/setting?set=baitan");
    assert.equal(ctx.worldFileUrl("tone-card"), "/api/world/tone-card?set=baitan");
    assert.equal(ctx.worldFileUrl("lorebook"), "/api/world/lorebook?set=baitan");
    assert.equal(ctx.worldLorebooksUrl(), "/api/world/lorebooks?set=baitan");
    assert.equal(ctx.worldLorebookUrl("geo"), "/api/world/lorebooks/geo?set=baitan");
    assert.equal(ctx.worldLorebookRenameUrl("geo"), "/api/world/lorebooks/geo/rename?set=baitan");
    assert.equal(ctx.charactersUrl(), "/api/characters?set=baitan");
    assert.equal(ctx.characterUrl("C1001"), "/api/characters/C1001?set=baitan");
    assert.equal(ctx.statusbarUrl(), "/api/statusbar?set=baitan");
    assert.equal(ctx.promptsUrl(), "/api/prompts?set=baitan");
    assert.equal(ctx.promptUrl("character.decision"), "/api/prompts/character.decision?set=baitan");
    assert.equal(ctx.placeholdersUrl(), "/api/prompts/placeholders?set=baitan");
  });

  it("set 与路径段经 encodeURIComponent 编码", () => {
    const ctx = createResourceContext({ worldSetId: "包 甲/乙" });
    assert.equal(ctx.worldUrl(), `/api/world?set=${encodeURIComponent("包 甲/乙")}`);
    assert.equal(ctx.characterUrl("C 1"), `/api/characters/C%201?set=${encodeURIComponent("包 甲/乙")}`);
  });

  it("默认 username = default_user，自定义保留", () => {
    assert.equal(createResourceContext({ worldSetId: "a" }).username, DEFAULT_USERNAME);
    assert.equal(createResourceContext({ username: "u2", worldSetId: "a" }).username, "u2");
  });

  it("worldSetId 必填：缺省/空串/空白即抛（无 set 的 URL 不允许漏带）", () => {
    assert.throws(() => createResourceContext(), /worldSetId 必填/);
    assert.throws(() => createResourceContext({}), /worldSetId 必填/);
    assert.throws(() => createResourceContext({ worldSetId: "" }), /worldSetId 必填/);
    assert.throws(() => createResourceContext({ worldSetId: "  " }), /worldSetId 必填/);
  });
});

describe("createResourceContext：捕获即不可变", () => {
  it("返回对象冻结：身份字段不可改写，URL 构造器不可替换", () => {
    const ctx = createResourceContext({ worldSetId: "baitan" });
    assert.equal(Object.isFrozen(ctx), true);
    assert.throws(() => {
      (ctx as { worldSetId: string }).worldSetId = "other";
    }, TypeError);
    // 冻结保证：反复构造 URL 恒为捕获时的 set（不随外部 picker 漂移）
    assert.equal(ctx.charactersUrl(), "/api/characters?set=baitan");
    assert.equal(ctx.charactersUrl(), "/api/characters?set=baitan");
  });

  it("两次捕获互不影响（打开 A 后切 B = 新 ctx，旧表单仍写 A）", () => {
    const a = createResourceContext({ worldSetId: "set-a" });
    const b = createResourceContext({ worldSetId: "set-b" });
    assert.equal(a.worldUrl(), "/api/world?set=set-a");
    assert.equal(b.worldUrl(), "/api/world?set=set-b");
  });
});

// ---------------------------------------------------------------------------
// 世界包选择跨页记忆
// ---------------------------------------------------------------------------

/** 内存 storage 桩（localStorage 形状）。 */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

describe("世界包选择跨页记忆：PACK_SELECTION_KEY", () => {
  it("键名固定（三页共用同一基线条目）", () => {
    assert.equal(PACK_SELECTION_KEY, "ofair.selectedWorldSet");
  });
});

describe("世界包选择跨页记忆：loadSelectedWorldSet", () => {
  it("记忆命中可用列表 = 采用记忆值（切页不跳回默认包）", () => {
    const storage = memoryStorage({ [PACK_SELECTION_KEY]: "set-b" });
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-a", storage), "set-b");
  });

  it("无记忆 / 记忆值不在列表（包已删除）= 回落 fallback", () => {
    const empty = memoryStorage();
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-b", empty), "set-b");
    const stale = memoryStorage({ [PACK_SELECTION_KEY]: "deleted-set" });
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-b", stale), "set-b");
    // fallback 不在列表内 = 回落到列表首项
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "nosuch", stale), "set-a");
    assert.equal(loadSelectedWorldSet(["set-a"], undefined, empty), "set-a");
  });

  it("空列表 = null；非字符串条目被忽略", () => {
    const storage = memoryStorage({ [PACK_SELECTION_KEY]: "set-a" });
    assert.equal(loadSelectedWorldSet([], "set-a", storage), null);
    assert.equal(loadSelectedWorldSet(["", "set-a", null as any, 7 as any], "", storage), "set-a");
  });

  it("storage 不可用 / 抛错 / 非法值：静默回落 fallback", () => {
    const throwing = {
      getItem(): string | null {
        throw new Error("SecurityError");
      },
      setItem(): void {
        throw new Error("QuotaExceeded");
      },
    };
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-a", throwing), "set-a");
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-b", null), "set-b");
    // 缺省 storage（node 环境无 localStorage）不抛
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-a"), "set-a");
    const garbage = memoryStorage({ [PACK_SELECTION_KEY]: "   " });
    assert.equal(loadSelectedWorldSet(["set-a"], "set-a", garbage), "set-a");
  });
});

describe("世界包选择跨页记忆：saveSelectedWorldSet", () => {
  it("非空字符串才写入，可被 load 读回（跨页一致）", () => {
    const storage = memoryStorage();
    saveSelectedWorldSet("set-b", storage);
    assert.equal(storage.data.get(PACK_SELECTION_KEY), "set-b");
    assert.equal(loadSelectedWorldSet(["set-a", "set-b"], "set-a", storage), "set-b");
  });

  it("空串 / 空白 / 非字符串不写；storage 抛错静默", () => {
    const storage = memoryStorage();
    saveSelectedWorldSet("", storage);
    saveSelectedWorldSet("   ", storage);
    saveSelectedWorldSet(null as any, storage);
    saveSelectedWorldSet(undefined as any, storage);
    assert.equal(storage.data.has(PACK_SELECTION_KEY), false);

    const throwing = {
      getItem(): string | null {
        return null;
      },
      setItem(): void {
        throw new Error("QuotaExceeded");
      },
    };
    assert.doesNotThrow(() => saveSelectedWorldSet("set-a", throwing));
    assert.doesNotThrow(() => saveSelectedWorldSet("set-a"));
  });
});
