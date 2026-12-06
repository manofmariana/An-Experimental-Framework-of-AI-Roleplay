import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { CharacterManifestSchema } from "../src/agents/character.js";
import { resolveWorldDir } from "../src/config.js";
import { compileWorldActions } from "../src/truth/actionsStore.js";
import { parseTagRegistry, SYSTEM_TAG_NAMES } from "../src/tags/registry.js";
import { parseEffectsRegistry, type EffectsRegistry } from "../src/vars/effects.js";
import { parseVarsTemplate, type TerminalDecl, type VarsTemplate } from "../src/vars/template.js";
import { compileProgression } from "../src/vars/progression.js";
import { normalizeInstance, type InstanceNode } from "../src/vars/tree.js";
import { buildRootDerivedPlan, evalDerivedTarget } from "../src/vars/derived.js";
import {
  parsePlaceholders,
  validatePlaceholders,
  type PlaceholderEntrySegment,
} from "../src/compile/placeholders.js";
import { defaultWorldTimeInstance, readWorldTime, renderTimeHeader } from "../src/vars/systemWorld.js";

/** 真实白滩镇模板 = 包内 vars-template + effects 数值规则注册表。 */
function loadBaitan(): { dir: string; effects: EffectsRegistry; template: VarsTemplate } {
  const dir = resolveWorldDir("baitan");
  const effects = parseEffectsRegistry(JSON.parse(fs.readFileSync(path.join(dir, "effects.json"), "utf8")));
  const template = parseVarsTemplate(
    JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8")),
    effects,
  );
  return { dir, effects, template };
}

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
    const { dir, template } = loadBaitan();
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
  it("vars-template 的 item/skill effects = effect 映射；world.actions 声明 action 结构化数组", () => {
    const { dir, effects } = loadBaitan();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "vars-template.json"), "utf8"));
    const item = raw.types.item.children;
    assert.deepEqual(Object.keys(item), ["count", "name", "describe", "effects", "attachtags"]);
    assert.equal(item.describe, "string");
    assert.deepEqual(item.effects, { map: { type: "effect" } });
    assert.deepEqual(raw.types.skill.children.effects, { map: { type: "effect" } });
    const effectType = raw.types.effect.children as Record<string, unknown>;
    assert.deepEqual(Object.keys(effectType), ["effect", "group"]);
    assert.equal(effectType["effect"], "string");
    assert.equal(effectType["group"], "string");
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

    const parsed = parseVarsTemplate(raw, effects);
    const itemDecl = parsed.types.item;
    assert.ok(itemDecl !== undefined);
    assert.deepEqual(Object.keys(itemDecl.children), ["count", "name", "describe", "effects", "attachtags"]);
    assert.equal(itemDecl.children.effects?.kind, "map");
    const effectDecl = parsed.types.effect;
    assert.ok(effectDecl !== undefined);
    assert.equal(effectDecl.children.effect?.kind, "terminal");
    assert.equal(effectDecl.children.group?.kind, "terminal");
    assert.equal(parsed.types.action?.children.id?.kind, "terminal");
    assert.equal(parsed.resolve("world", "actions").kind, "array");
  });
  it("world.json 的 attack 元素通过真实模板编译；actions.json 已退役；C0/C1001–C1003 具备最小战斗数值", () => {
    const { dir, template } = loadBaitan();
    assert.equal(fs.existsSync(path.join(dir, "actions.json")), false, "actions.json 已退役");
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
    assert.equal(attack.effects[0]?.path, "characters.{target}.resources.HP.current");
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

    // 最小数值实例：四名角色都有 resources.HP/MP 的 origin/max/current 与 stats.ATKP/DEFP 的 origin/current
    const files = [
      path.join(dir, "player.json"),
      ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).sort()
        .map((file) => path.join(dir, "characters", file)),
    ];
    for (const file of files) {
      const manifest = CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
      const vars = manifest.vars as {
        stats?: Record<string, Record<string, number>>;
        resources?: Record<string, Record<string, number>>;
      };
      const resources = vars.resources;
      assert.ok(resources, `${manifest.id} 缺少 resources`);
      for (const key of ["HP", "MP"]) {
        const resource: Record<string, number> | undefined = resources[key];
        assert.ok(resource, `${manifest.id} 缺少 resources.${key}`);
        for (const field of ["origin", "max", "current"]) {
          assert.equal(typeof resource![field], "number", `${manifest.id} resources.${key}.${field} 必须是数值`);
        }
      }
      const stats = vars.stats;
      assert.ok(stats, `${manifest.id} 缺少 stats`);
      for (const key of ["ATKP", "DEFP"]) {
        const stat: Record<string, number> | undefined = stats[key];
        assert.ok(stat, `${manifest.id} 缺少 stats.${key}`);
        for (const field of ["origin", "current"]) {
          assert.equal(typeof stat![field], "number", `${manifest.id} stats.${key}.${field} 必须是数值`);
        }
        assert.equal("max" in stat!, false, `${manifest.id} stats.${key} 不应再有 max`);
      }
      assert.equal("HP" in stats, false, `${manifest.id} 的 HP 已迁到 resources`);
      assert.equal("MP" in stats, false, `${manifest.id} 的 MP 已迁到 resources`);
    }
  });

  it("types.stats.current 与 types.resources.max 均挂 get_buffs；真实模板端到端级联（装备 Map 效果 + 技能 Map 效果）", () => {
    const { template } = loadBaitan();
    const expectedSources = [
      { path: "equipments.head[*].effects[*].effect", groupBy: "group" },
      { path: "equipments.torso[*].effects[*].effect", groupBy: "group" },
      { path: "equipments.hands[*].effects[*].effect", groupBy: "group" },
      { path: "equipments.legs[*].effects[*].effect", groupBy: "group" },
      { path: "equipments.foot[*].effects[*].effect", groupBy: "group" },
      { path: "skills[*].effects[*].effect", groupBy: "group" },
    ];
    for (const targetPath of ["stats.ATKP.current", "resources.HP.max"]) {
      const terminal = template.resolve("character", targetPath) as TerminalDecl;
      const formula = terminal.formula;
      assert.equal(formula?.kind, "get_buffs", `${targetPath} 应挂 get_buffs 从动公式`);
      if (formula?.kind !== "get_buffs") continue;
      assert.equal(formula.buffs.base, "origin");
      assert.equal(formula.buffs.pattern, "buff");
      assert.equal(formula.buffs.target, undefined, "省略 target = 取当前 map 键名");
      assert.deepEqual(
        formula.buffs.sources.map((source) => ({ path: source.path, groupBy: source.groupBy })),
        expectedSources,
      );
      assert.ok(
        formula.buffs.sources.every((source) => source.group === "other"),
        "groupBy 来源的静态 group 一律归 other",
      );
    }

    // 装备 Map 效果：锋利 = ATKP +5 flat（附魔）、生命祝福 = HP +20%（祝福）；
    // 技能 Map 效果：狂暴 = ATKP *1.5 = +50% 普通乘区（状态）
    const instance = normalizeInstance(
      {
        attachtags: ["aud", "vis"],
        equipments: {
          head: [
            {
              name: "测试护符",
              count: 1,
              describe: "",
              effects: {
                锋利: { effect: "ATKP + 5", group: "附魔" },
                生命祝福: { effect: "HP + 20%", group: "祝福" },
              },
              attachtags: [],
            },
          ],
        },
        skills: [
          {
            name: "测试技能",
            describe: "",
            effects: { 狂暴: { effect: "ATKP * 1.5", group: "状态" } },
            attachtags: [],
          },
        ],
        stats: { ATKP: { origin: 10, current: 10 } },
        resources: { HP: { origin: 100, max: 100, current: 100 } },
      },
      template.character,
      "C0",
    ) as InstanceNode;
    const plan = buildRootDerivedPlan(template.character, instance);
    const target = (targetPath: string) => {
      const hit = plan.find((item) => item.path === targetPath);
      assert.ok(hit !== undefined, `缺少从动目标 ${targetPath}`);
      return hit;
    };
    assert.equal(
      evalDerivedTarget(target("stats.ATKP.current"), template.character, instance),
      22.5,
      "stats.ATKP.current = (10 + 5) * 1.5 = 22.5（ATKP + 5 与 ATKP * 1.5）",
    );
    assert.equal(
      evalDerivedTarget(target("resources.HP.max"), template.character, instance),
      120,
      "resources.HP.max = 100 * 1.2 = 120（HP + 20%）",
    );
  });

  it("placeholders.json 通过真实白滩镇模板与 TAG 注册表机检", () => {
    const { dir, template } = loadBaitan();
    const registry = parseTagRegistry(JSON.parse(fs.readFileSync(path.join(dir, "tags.json"), "utf8")));
    const catalog = parsePlaceholders(
      JSON.parse(fs.readFileSync(path.join(dir, "prompts", "placeholders.json"), "utf8")),
    );
    assert.doesNotThrow(() => validatePlaceholders(catalog, { template, registry }));

    const items = catalog["character_items"];
    assert.ok(items !== undefined, "缺少 character_items 占位符");
    const itemSegments = items.segments.filter(
      (segment): segment is PlaceholderEntrySegment => segment.kind === "entry",
    );
    assert.equal(itemSegments.length, 2, "物品清单与效果明细必须是两段");
    assert.deepEqual(
      itemSegments.map((segment) => segment.order),
      ["post", "post"],
    );
    assert.equal(
      itemSegments[0]!.pass.template.includes("items[*].effects"),
      false,
      "清单段不得混入 effects（无效果物品会被内层空轴吞掉）",
    );
    assert.ok(itemSegments[1]!.pass.template.includes("items[*].effects[*].key"));
    assert.ok(itemSegments[1]!.pass.template.includes("items[*].effects[*].effect"));

    const panel = catalog["character_panel"];
    assert.ok(panel !== undefined, "缺少 character_panel 占位符");
    const panelText = panel.segments.map((segment) => (segment.kind === "entry" ? segment.pass.template : "")).join("");
    assert.ok(panelText.includes("characters[*].resources.HP.origin"));
    assert.ok(panelText.includes("characters[*].resources.MP.max"));
    assert.ok(panelText.includes("characters[*].stats.ATKP.origin"));
    assert.equal(panelText.includes("characters[*].stats.HP"), false, "HP 已迁到 resources");

    const gmPanel = catalog["gm_panel"];
    assert.ok(gmPanel !== undefined, "缺少 gm_panel 占位符");
    const gmPanelText = gmPanel.segments.map((segment) => (segment.kind === "entry" ? segment.pass.template : "")).join("");
    assert.ok(gmPanelText.includes("characters[*].resources.HP.max"));
    assert.ok(gmPanelText.includes("characters[*].stats.ATKP.current"));
    assert.equal(gmPanelText.includes("characters[*].stats.ATKP.max"), false, "stats 不再有 max");
  });
});
