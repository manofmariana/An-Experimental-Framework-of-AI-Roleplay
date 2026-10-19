import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { CharacterManifestSchema } from "../src/agents/character.js";
import { resolveWorldDir } from "../src/config.js";
import { parseActionsFile } from "../src/truth/actionsStore.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { defaultWorldTimeInstance, readWorldTime, renderTimeHeader } from "../src/vars/systemWorld.js";

describe("白滩镇统一角色数据", () => {
  it("C0 与 C1001-3 manifest 同构、relations 空、无 voice/persona", () => {
    const dir = resolveWorldDir("baitan");
    const files = [path.join(dir, "player.json"), ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).sort().map((file) => path.join(dir, "characters", file))];
    const manifests = files.map((file) => CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))));
    assert.deepEqual(manifests.map((item) => item.timer), [0, 0, 10, 60]);
    for (const item of manifests) { assert.deepEqual(item.relations, []); assert.equal("persona" in item, false); assert.equal("voice_anchor" in item, false); }
  });
  it("初始时间 = world.time 系统分支实例（time.json 已删除；新档 = 代码缺省，世界作者经状态直编调整）", () => {
    assert.equal(fs.existsSync(path.join(resolveWorldDir("baitan"), "time.json")), false, "世界包不再携带 time.json");
    const { anchor, periods } = readWorldTime({ time: defaultWorldTimeInstance() });
    assert.equal(renderTimeHeader(anchor, periods), "0年1月1日·夜晚");
  });
  it("lores.json 已删除 npc_laozhou（条目 = 全末端外壳，tags 落在 content 末端）", () => {
    const entries = JSON.parse(fs.readFileSync(path.join(resolveWorldDir("baitan"), "lores.json"), "utf8")) as { id: { value: string } }[];
    assert.equal(entries.some((entry) => entry.id.value === "npc_laozhou"), false);
  });
  it("vars-template 的 item 类型 = describe/effects 两段文本（无 buffs 子结构），可被 parseVarsTemplate 解析", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(resolveWorldDir("baitan"), "vars-template.json"), "utf8"));
    const item = raw.types.item.children;
    assert.deepEqual(Object.keys(item), ["count", "name", "describe", "effects", "attachtags"]);
    assert.equal(item.describe, "string");
    assert.equal(item.effects, "string");
    assert.equal("buffs" in item, false);

    const parsed = parseVarsTemplate(raw);
    const itemDecl = parsed.types.item;
    assert.ok(itemDecl !== undefined);
    assert.deepEqual(Object.keys(itemDecl.children), ["count", "name", "describe", "effects", "attachtags"]);
  });
  it("actions.json 攻击示例通过真实模板解析；C0/C1001–C1003 具备最小战斗数值", () => {
    const dir = resolveWorldDir("baitan");
    const template = parseVarsTemplate(
      JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8")),
    );
    const parsed = parseActionsFile(
      JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8")),
      template,
    );
    const attack = parsed.compiled["attack"];
    assert.ok(attack, "actions.json 必须包含 attack 示例");
    assert.equal(attack.target, "character");
    assert.equal(attack.inputs[0]?.name, "atk");
    assert.equal(attack.inputs[0]?.path, "characters.{actor}.vars.stats.ATKP.current");
    assert.equal(attack.inputs[1]?.name, "def");
    assert.equal(attack.inputs[1]?.path, "characters.{target}.vars.stats.DEFP.current");
    assert.deepEqual(attack.formulas.map((formula) => formula.expr), ["max(1, 1d6 + atk - def)"]);
    assert.equal(attack.effects[0]?.path, "characters.{target}.vars.stats.HP.current");
    assert.equal(attack.effects[0]?.op, "-=");
    assert.equal(parsed.raw.actions["attack"]?.notice, "{actor} 攻击了 {target}");

    // 最小数值实例：四名角色都有 HP/MP/ATKP/DEFP 的 current/max/origin
    const files = [
      path.join(dir, "player.json"),
      ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).sort()
        .map((file) => path.join(dir, "characters", file)),
    ];
    for (const file of files) {
      const manifest = CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
      const stats = (manifest.vars as { stats?: Record<string, Record<string, number>> }).stats;
      assert.ok(stats, `${manifest.id} 缺少 stats`);
      for (const key of ["HP", "MP", "ATKP", "DEFP"]) {
        const stat: Record<string, number> | undefined = stats[key];
        assert.ok(stat, `${manifest.id} 缺少 stats.${key}`);
        for (const field of ["current", "max", "origin"]) {
          assert.equal(typeof stat![field], "number", `${manifest.id} stats.${key}.${field} 必须是数值`);
        }
      }
    }
  });
});
