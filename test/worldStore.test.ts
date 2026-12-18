import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldStore } from "../src/truth/worldStore.js";
import { buildWorldTree } from "./builders/index.js";

describe("WorldStore（纯变量树容器）", () => {
  it("saveData = 纯变量树（含 time 系统分支实例）；程序分支在 sys 根不在本树", () => {
    const store = new WorldStore({ ...buildWorldTree(), weather: "fog" });
    store.writeRaw("weather", "clear");
    const tree = store.saveData();
    assert.deepEqual(Object.keys(tree).sort(), ["directives", "incident", "routes", "time", "weather"]);
    assert.equal(tree["weather"], "clear");
    // saveData → 重建回环（纯内存，无落盘）
    assert.equal(new WorldStore(store.saveData()).world["weather"], "clear");
  });
  it("clock 读 world.time.clock；setClock 写该末端（作者兄弟分叉与 tags 保留）并可逆", () => {
    const time = buildWorldTree(0)["time"] as Record<string, unknown>;
    time["season"] = { value: "春", tags: [] };
    time["clock"] = { value: 0, tags: [{ name: "时间", level: 1 }] };
    const store = new WorldStore({ time });
    const changes = store.setClock(60);
    assert.equal(changes[0]?.path, "world.time.clock");
    assert.equal(store.clock, 60);
    const after = store.world["time"] as Record<string, Record<string, unknown>>;
    assert.equal(after["clock"]!["value"], 60);
    assert.deepEqual(after["clock"]!["tags"], [{ name: "时间", level: 1 }], "clock 外壳 tags 保留");
    assert.deepEqual(after["season"], { value: "春", tags: [] }, "作者兄弟分叉原样保留");
    for (const change of [...changes].reverse()) store.revertChange(change);
    assert.equal(store.clock, 0);
  });
  it("setClock 大整数精确无损且拒绝负数/非安全整数/小数", () => {
    const store = new WorldStore(buildWorldTree());
    const clock = 100_000_000 * 518400;
    assert.ok(Number.isSafeInteger(clock));
    store.setClock(clock);
    assert.equal(store.clock, clock);
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => store.setClock(value), /非负安全整数分钟/, String(value));
    }
    assert.equal(store.clock, clock, "非法写入不改时钟");
  });
  it("writeRaw 低层写入产出逐步 before 并可倒序恢复（校验编排在 varWrite，不在本层）", () => {
    const store = new WorldStore({ ...buildWorldTree(), hp: 10 });
    const changes = [store.writeRaw("hp", 8), store.writeRaw("hp", 13)];
    assert.deepEqual(changes.map((change) => [change.path, change.before, change.after]), [
      ["world.hp", 10, 8],
      ["world.hp", 8, 13],
    ]);
    for (const change of [...changes].reverse()) store.revertChange(change);
    assert.equal(store.world["hp"], 10);
  });
  it("replaceWorld：world.time.clock 缺失/畸形 = 拒写", () => {
    const store = new WorldStore(buildWorldTree());
    assert.throws(() => store.replaceWorld({ weather: "fog" }), /world\.time/);
    assert.throws(() => store.replaceWorld({ time: { clock: { value: -1, tags: [] } } }), /world\.time\.clock/);
    assert.equal(store.world["weather"], undefined);
  });
});
