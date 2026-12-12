import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import type { VarChange } from "../src/truth/varChanges.js";
import { buildManifest, buildVarsTemplate, buildWorldTree } from "./builders/index.js";

const start = 1440 * 364 + 23 * 60 + 50; // 绝对分钟（年末跨年前一刻）
const DECL = buildVarsTemplate().characterVars;
const manifest = buildManifest({ id: "C1001", name: "林雾", location: { name: "灯塔", level: 1 }, timer: 10, initial_memories: ["记忆"] });

describe("时钟与角色变更回溯", () => {
  it("world.time.clock 推进后通过 VarChange 逐字节恢复", () => {
    const world = new WorldStore({ ...buildWorldTree(start), hp: 10 });
    const initial = JSON.stringify(world.world); const changes: VarChange[] = [];
    changes.push(world.writeRaw("hp", 7)); changes.push(...world.setClock(world.clock + 20));
    assert.equal((world.world["time"] as Record<string, { value: number }>)["clock"]!.value, start + 20);
    for (const change of [...changes].reverse()) world.revertChange(change);
    assert.equal(JSON.stringify(world.world), initial);
  });
  it("characters relations/timer/long_term_memory 倒序恢复", () => {
    const store = CharactersStore.fromManifests([manifest], 100, DECL); const initial = JSON.stringify(store.all());
    const changes = [...store.updateRelations("C1001", [{ target: "@C0", name: "旅人" }]), ...store.setVars("C1001", { timer: 500 }), ...store.appendLongTerm("C1001", "新增")];
    for (const change of [...changes].reverse()) store.revertChange(change);
    assert.equal(JSON.stringify(store.all()), initial);
  });
});
