import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LoreStore, rollbackLore, type LoresFile } from "../src/truth/loreStore.js";
import type { LoreEntry } from "../src/types.js";
import { buildLoreEntry } from "./builders/index.js";

const e = (id: string, content = `${id}内容`): LoreEntry => buildLoreEntry(id, content);

describe("LoreStore（档内多世界书副本 + changelog 回滚；纯内存容器）", () => {
  it("initFrom 拷入世界多本 lorebook（只动副本，按 order+id 确定性排序）", () => {
    const store = LoreStore.initFrom({
      default: [e("b"), e("a")],
      geo: [buildLoreEntry("g2", "二", [], 20), buildLoreEntry("g1", "一", [], 10)],
    });
    assert.deepEqual(store.bookIds(), ["default", "geo"]);
    assert.deepEqual(
      store.book("default")!.all().map((x) => x.id.value),
      ["a", "b"],
    );
    assert.deepEqual(
      store.book("geo")!.all().map((x) => x.id.value),
      ["g1", "g2"],
    );
    // 档内变更不影响传入数组
    store.applyChange({ seq: 3, bookId: "default", op: "delete", before: e("a"), after: null });
    assert.deepEqual(
      new LoreStore(store.saveData()).book("default")!.all().map((x) => x.id.value),
      ["b"],
    );
  });

  it("applyChange：add/delete/update/create_book/delete_book 均带 bookId + seq 锚且严格可逆", () => {
    const store = LoreStore.initFrom({ default: [e("a")] });
    store.applyChange({ seq: 4, bookId: "default", op: "add", before: null, after: e("b") });
    store.applyChange({ seq: 8, bookId: "default", op: "update", before: e("b"), after: e("b", "b改后") });
    store.applyChange({ seq: 10, bookId: "geo", op: "create_book" });
    store.applyChange({ seq: 11, bookId: "geo", op: "add", before: null, after: e("g1", "地理1") });
    store.applyChange({ seq: 12, bookId: "default", op: "delete", before: e("a"), after: null });
    store.applyChange({ seq: 13, bookId: "geo", op: "delete_book" });

    const reloaded = new LoreStore(store.saveData());
    const book = reloaded.book("default")!;
    assert.equal(book.getByIds(["b"])[0]!.content.value, "b改后");
    assert.throws(() => book.getByIds(["a"]), /不存在/);
    assert.equal(reloaded.book("geo"), undefined);

    // 回滚到 seq 11：恢复 geo 书本及其中条目 g1，且 default 恢复 a
    reloaded.rollbackToSeq(11);
    assert.equal(reloaded.book("geo")!.getByIds(["g1"])[0]!.content.value, "地理1");
    assert.equal(reloaded.book("default")!.getByIds(["a"])[0]!.content.value, "a内容");

    // 回滚到 seq 9：撤销 geo 的 create_book 和 add
    reloaded.rollbackToSeq(9);
    assert.equal(reloaded.book("geo"), undefined);
  });

  it("rollbackLore 纯函数：逐轮反向回滚到指定 seq", () => {
    const file: LoresFile = {
      books: { default: [e("b", "b改后")] },
      changelog: [
        { seq: 4, bookId: "default", op: "add", before: null, after: e("b") },
        { seq: 8, bookId: "default", op: "update", before: e("b"), after: e("b", "b改后") },
        { seq: 12, bookId: "default", op: "delete", before: e("a"), after: null },
      ],
    };
    // 回滚到 seq 8：撤销 delete → a 复原；b 保持改后
    const r8 = rollbackLore(file, 8);
    assert.deepEqual(
      r8.books["default"]!.map((x) => x.id.value).sort(),
      ["a", "b"],
    );
    assert.equal(r8.changelog.length, 2);
    // 回滚到 seq 4：再撤销 update → b 回原文
    const r4 = rollbackLore(file, 4);
    assert.equal(r4.books["default"]!.find((x) => x.id.value === "b")!.content.value, "b内容");
    // 回滚到 seq 0：再撤销 add → 只剩基线的 a
    assert.deepEqual(
      rollbackLore(file, 0).books["default"]!.map((x) => x.id.value),
      ["a"],
    );
  });

  it("rollbackToSeq 后 saveData 回环读回", () => {
    const store = LoreStore.initFrom({ default: [e("a")] });
    store.applyChange({ seq: 5, bookId: "default", op: "delete", before: e("a"), after: null });
    store.rollbackToSeq(3);
    assert.deepEqual(
      new LoreStore(store.saveData()).book("default")!.all().map((x) => x.id.value),
      ["a"],
    );
  });
});
