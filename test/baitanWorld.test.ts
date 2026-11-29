import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { CharacterManifestSchema } from "../src/agents/character.js";
import { resolveWorldDir } from "../src/config.js";
import { compileWorldActions } from "../src/truth/actionsStore.js";
import { parseTagRegistry, SYSTEM_TAG_NAMES } from "../src/tags/registry.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { compileProgression } from "../src/vars/progression.js";
import { normalizeInstance } from "../src/vars/tree.js";
import { defaultWorldTimeInstance, readWorldTime, renderTimeHeader } from "../src/vars/systemWorld.js";

describe("白滩镇统一角色数据", () => {
  it("C0 与 C1001-3 manifest 同构、relations 空、无 voice/persona", () => {
    const dir = resolveWorldDir("baitan");
    const files = [path.join(dir, "player.json"), ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).sort().map((file) => path.join(dir, "characters", file))];
    const manifests = files.map((file) => CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))));
    assert.deepEqual(manifests.map((item) => item.timer), [0, 0, 10, 60]);
    for (const item of manifests) {
      assert.deepEqual(item.relations, []);
      assert.equal("persona" in item, false);
      assert.equal("voice_anchor" in item, false);
      // 联系方式工具：至少一个可用工具，methods = A/V 子集，list 含示例 CID
      assert.ok(item.tools.length >= 1, `${item.id} 缺 tools`);
      for (const tool of item.tools) {
        assert.ok(tool.methods.length >= 1, `${item.id}/${tool.name} methods 非空`);
        assert.ok(tool.methods.every((method) => method === "A" || method === "V"), `${item.id}/${tool.name} methods 仅 A/V`);
        assert.ok(tool.list.length >= 1 && tool.list.every((cid) => /^@?C\d+$/.test(cid)), `${item.id}/${tool.name} list 为 CID`);
      }
    }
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
  it("TAG 注册表 system 条目与代码常量双向一致：upgrade/bonus 在册、旧名「升级」不再出现", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(resolveWorldDir("baitan"), "tags.json"), "utf8")) as Record<
      string,
      { name: string; system?: boolean }
    >;
    const registry = parseTagRegistry(raw);
    for (const name of SYSTEM_TAG_NAMES) {
      assert.equal(registry[name]?.system, true, `注册表缺 system 条目 ${name}`);
      assert.equal(registry[name]?.name, name);
    }
    assert.equal(registry["upgrade"]?.system, true);
    assert.equal(registry["bonus"]?.system, true);
    assert.equal("升级" in raw, false, "旧系统 TAG 名不得残留");

    const template = JSON.parse(
      fs.readFileSync(path.join(resolveWorldDir("baitan"), "vars-template.json"), "utf8"),
    ) as { character: { children: { tags: { formula: { terms: { sys?: string }[] } } } } };
    const sysTerms = template.character.children.tags.formula.terms.flatMap((term) => (term.sys === undefined ? [] : [term.sys]));
    assert.ok(sysTerms.includes("upgradable"), "upgrade TAG 由 upgradable 系统项并入");
    assert.ok(sysTerms.includes("has_bonus"), "bonus TAG 由 has_bonus 系统项并入");
  });
  it("进度配置最小可用：progression.json 编译通过，角色 exp 已声明且初值 0", () => {
    const dir = resolveWorldDir("baitan");
    const template = parseVarsTemplate(JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8")));
    const config = compileProgression(
      JSON.parse(fs.readFileSync(path.join(dir, "progression.json"), "utf8")),
      template,
    );
    assert.equal(config.expVarsPath, "exp");
    assert.equal(config.pointsPerLevel, 3);
    assert.equal(config.skillOptions, 2);
    const files = [
      path.join(dir, "player.json"),
      ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).map((file) => path.join(dir, "characters", file)),
    ];
    for (const file of files) {
      const manifest = CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
      assert.equal(manifest.vars["exp"], 0, `${file} 的 exp 初值应为 0`);
    }
  });
  it("vars-template 的 item 类型 = describe/effects 两段文本；world.actions 声明 action 结构化数组", () => {    const raw = JSON.parse(fs.readFileSync(path.join(resolveWorldDir("baitan"), "vars-template.json"), "utf8"));
    const item = raw.types.item.children;
    assert.deepEqual(Object.keys(item), ["count", "name", "describe", "effects", "attachtags"]);
    assert.equal(item.describe, "string");
    assert.equal(item.effects, "string");
    assert.equal("buffs" in item, false);
    assert.deepEqual(raw.world.children.actions, { array: { type: "action" } });
    assert.deepEqual(Object.keys(raw.types.action.children), [
      "id",
      "name",
      "description",
      "group",
      "inputs",
      "formulas",
      "effects",
      "notice",
    ]);

    const parsed = parseVarsTemplate(raw);
    const itemDecl = parsed.types.item;
    assert.ok(itemDecl !== undefined);
    assert.deepEqual(Object.keys(itemDecl.children), ["count", "name", "describe", "effects", "attachtags"]);
    assert.equal(parsed.types.action?.children.id?.kind, "terminal");
    assert.equal(parsed.resolve("world", "actions").kind, "array");
  });
  it("world.json 的 attack 元素通过真实模板编译；actions.json 已退役；C0/C1001–C1003 具备最小战斗数值", () => {
    const dir = resolveWorldDir("baitan");
    assert.equal(fs.existsSync(path.join(dir, "actions.json")), false, "actions.json 已退役");
    const template = parseVarsTemplate(
      JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8")),
    );
    const world = normalizeInstance(
      JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8")),
      template.world,
      "world",
    ) as Record<string, unknown>;
    const compiled = compileWorldActions(world, template);
    const attack = compiled.definitions["attack"];
    assert.ok(attack, "world.json 必须包含 attack 完整定义");
    assert.equal(attack.group, false);
    assert.equal(attack.inputs[0]?.name, "atk");
    assert.equal(attack.inputs[0]?.path, "characters.{actor}.stats.ATKP.current");
    assert.equal(attack.inputs[1]?.name, "def");
    assert.equal(attack.inputs[1]?.path, "characters.{target}.stats.DEFP.current");
    assert.deepEqual(attack.formulas.map((formula) => formula.expr), ["max(1, 1d6 + atk - def)"]);
    assert.equal(attack.effects[0]?.path, "characters.{target}.stats.HP.current");
    assert.equal(attack.effects[0]?.op, "-=");
    assert.equal(compiled.raw["attack"]?.notice, "{actor} 攻击了 {target}");

    // world.json 初始世界树：attack 元素（id 外壳 + 完整定义字段）
    const worldFile = JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8")) as {
      actions?: Record<string, unknown>[];
    };
    assert.ok(Array.isArray(worldFile.actions), "world.json 必须有 actions 数组");
    const entry = worldFile.actions![0]!;
    assert.deepEqual(entry["id"], { value: "attack", tags: [] });
    assert.deepEqual(entry["name"], { value: "攻击", tags: [] });
    assert.deepEqual(entry["group"], { value: false, tags: [] });
    assert.deepEqual(
      compiled.entries.map((item) => item.id),
      ["attack"],
    );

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
