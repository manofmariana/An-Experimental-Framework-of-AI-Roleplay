import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { CharacterManifestSchema } from "../src/agents/character.js";
import { ProjectionBuilder } from "../src/application/activationContexts.js";
import { loadPackPlaceholders } from "../src/application/sessionFactory.js";
import { resolveWorldDir } from "../src/config.js";
import { renderPrompt } from "../src/compile/render.js";
import { validateTemplate } from "../src/compile/template.js";
import { parseSys, SysStore, type ParsedSys } from "../src/truth/sysStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { bindCascade, cascadeAllRoots, varWriteDepsOf } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { compileWorldActions } from "../src/truth/actionsStore.js";
import { SYSTEM_TAG_NAMES } from "../src/tags/registry.js";
import { parseEffectsRegistry, type EffectsRegistry } from "../src/vars/effects.js";
import { parseVarsTemplate, type TerminalDecl, type VarsTemplate } from "../src/vars/template.js";
import { normalizeInstance, type InstanceNode } from "../src/vars/tree.js";
import { buildRootDerivedPlan, evalDerivedTarget } from "../src/vars/derived.js";
import { parseTriggersRegistry } from "../src/vars/triggers.js";
import { listWorldUiEvents } from "../src/resources/worldRepository.js";
import {
  parsePlaceholders,
  validatePlaceholders,
  type PlaceholderEntrySegment,
} from "../src/compile/placeholders.js";
import { defaultWorldTimeInstance, readWorldClock } from "../src/vars/systemWorld.js";
import { buildPromptsStore } from "./builders/index.js";
import { SessionHarness } from "./harness/session.js";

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
  it("初始时钟 = world.time.clock 代码缺省 0；world.json 不写 time（历法在 calendars[] 派生）", () => {
    const dir = resolveWorldDir("baitan");
    assert.equal(fs.existsSync(path.join(dir, "time.json")), false, "世界包不再携带 time.json");
    const { template } = loadBaitan();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8")) as Record<string, unknown>;
    assert.equal(Object.hasOwn(raw, "time"), false, "world.json 不写系统 time（装配以代码缺省补齐）");
    const world = normalizeInstance(
      { ...raw, time: defaultWorldTimeInstance() },
      template.world,
      "world",
    ) as InstanceNode;
    assert.equal(readWorldClock(world as unknown as Record<string, unknown>), 0);

    const target = (path: string) => {
      const hit = buildRootDerivedPlan(template.world, world).find((item) => item.path === path);
      assert.ok(hit !== undefined, `缺少历法从动目标 ${path}`);
      return hit;
    };
    const value = (path: string): unknown => evalDerivedTarget(target(path), template.world, world);
    assert.equal(((world as unknown as Record<string, any>)["calendars"][0]["name"] as { value: string }).value, "标准历");
    assert.deepEqual(
      ["calendars.0.T.0.text", "calendars.0.T.1.text", "calendars.0.T.2.text", "calendars.0.T.3.text", "calendars.0.T.4.text", "calendars.0.T.5.text"].map(value),
      ["0", "1", "1", "0", "0", "夜晚"],
      "T = 年/月/日/时/分/时段（360 天制）",
    );
    assert.equal(value("calendars.0.format"), "0年1月1日·夜晚");
    assert.equal(value("calendars.0.period"), "夜晚");

    // 时钟推进后同一份历法公式按新时钟重算
    ((world as unknown as Record<string, any>)["time"]["clock"] as { value: number }).value = 8 * 60;
    assert.equal(value("calendars.0.format"), "0年1月1日·白天");
    assert.equal(value("calendars.0.T.3.text"), "8");
  });
  it("lores/default.json 已删除 npc_laozhou（条目 = 全末端外壳，tags 落在 content 末端）", () => {
    const entries = JSON.parse(fs.readFileSync(path.join(resolveWorldDir("baitan"), "lores", "default.json"), "utf8")) as { id: { value: string } }[];
    assert.equal(entries.some((entry) => entry.id.value === "npc_laozhou"), false);
  });
  it("baitan 世界包不含 tags.json；内置系统 TAG 常量不含已移除的 upgrade/bonus/「升级」", () => {
    assert.equal(fs.existsSync(path.join(resolveWorldDir("baitan"), "tags.json")), false, "baitan 不应再携带 tags.json");
    assert.equal((SYSTEM_TAG_NAMES as readonly string[]).includes("upgrade"), false, "upgrade 不再是内置系统 TAG");
    assert.equal((SYSTEM_TAG_NAMES as readonly string[]).includes("bonus"), false, "bonus 不再是内置系统 TAG");
    assert.equal((SYSTEM_TAG_NAMES as readonly string[]).includes("升级"), false, "旧系统 TAG 名不得残留");

    const template = JSON.parse(
      fs.readFileSync(path.join(resolveWorldDir("baitan"), "vars-template.json"), "utf8"),
    ) as { character: { children: { has_tag: { formula: { terms: { sys?: string }[] } } } } };
    const sysTerms = template.character.children.has_tag.formula.terms.flatMap((term) => (term.sys === undefined ? [] : [term.sys]));
    assert.equal(sysTerms.includes("upgradable"), false, "upgradable 系统项已移除");
    assert.equal(sysTerms.includes("has_bonus"), false, "has_bonus 系统项已移除");
  });
  it("升级迁移校验：无 progression.json / character.upgrade.prompt.json，triggers.json 与 ui/level_up 有效", () => {
    const { dir, template } = loadBaitan();
    assert.equal(fs.existsSync(path.join(dir, "progression.json")), false, "baitan 不再携带 progression.json");
    assert.equal(
      fs.existsSync(path.join(dir, "prompts", "character.upgrade.prompt.json")),
      false,
      "baitan 不再携带 character.upgrade.prompt.json",
    );
    const triggers = parseTriggersRegistry(JSON.parse(fs.readFileSync(path.join(dir, "triggers.json"), "utf8")));
    const triggerIds = triggers.triggers.map((item) => item.id);
    assert.ok(triggerIds.includes("baitan_exp_level_up"), "应含 baitan_exp_level_up 触发器");
    assert.ok(triggerIds.includes("baitan_level_up_ui"), "应含 baitan_level_up_ui 触发器");
    assert.ok(template.character.children && "exp" in template.character.children, "character 应声明 exp");

    const events = listWorldUiEvents(dir);
    const levelUp = events["level_up"];
    assert.ok(levelUp !== undefined, "应发现 ui/level_up 事件");
    assert.equal(levelUp.mode, "immediate");
    assert.equal(levelUp.scope, "actor");
    assert.ok(levelUp.generators && "skill_choices" in levelUp.generators, "应声明 generators.skill_choices");
    assert.ok(levelUp.npc !== undefined, "应声明 npc 配置");
    for (const asset of ["index.html", "app.js", "style.css"]) {
      const assetPath = path.join(dir, "ui", "level_up", asset);
      assert.ok(fs.existsSync(assetPath), `缺少 ui/level_up/${asset}`);
      assert.ok(fs.readFileSync(assetPath, "utf8").trim().length > 0, `ui/level_up/${asset} 不应为空`);
    }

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
    assert.deepEqual(Object.keys(item), ["count", "name", "describe", "effects", "attachtags", "category"]);
    assert.equal(item.describe, "string");
    assert.equal(item.category, "string");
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
      "stages",
      "selectors",
      "notice",
      "required_abilities",
      "target_alive",
      "consumes_action_slot",
      "requires_target",
    ]);

    const parsed = parseVarsTemplate(raw, effects);
    const itemDecl = parsed.types.item;
    assert.ok(itemDecl !== undefined);
    assert.deepEqual(Object.keys(itemDecl.children), ["count", "name", "describe", "effects", "attachtags", "category"]);
    assert.equal(itemDecl.children.effects?.kind, "map");
    assert.equal(itemDecl.children.category?.kind, "terminal");
    for (const slot of ["head", "torso", "hands", "legs", "foot"]) {
      assert.equal(parsed.categories.character.get(slot)?.path, `equipments.${slot}`);
    }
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
    assert.deepEqual(
      attack.stages[0]?.vars.map((variable) => variable.expr.expr),
      ["max(1, 1d6 + atk - def)"],
    );
    const attackOp = attack.stages[0]?.ops[0];
    assert.equal(attackOp?.kind, "set");
    if (attackOp?.kind === "set") {
      assert.equal(attackOp.path.relative, "resources.HP.current");
      assert.equal(attackOp.op, "-=");
    }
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
              category: "head",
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

  it("placeholders.json 通过真实白滩镇模板机检", () => {
    const { dir, template } = loadBaitan();
    const catalog = parsePlaceholders(
      JSON.parse(fs.readFileSync(path.join(dir, "prompts", "placeholders.json"), "utf8")),
    );
    assert.doesNotThrow(() => validatePlaceholders(catalog, { template }));

    const items = catalog["character_items"];
    assert.ok(items !== undefined, "缺少 character_items 占位符");
    const itemSegments = items.segments.filter(
      (segment): segment is PlaceholderEntrySegment => segment.kind === "entry",
    );
    assert.equal(itemSegments.length, 2, "物品清单与效果明细必须是两段");
    assert.equal(items.traversal, "per-placeholder");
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

// ---------------------------------------------------------------------------
// 资料字段降级为作者可选扩展：baitan 是首个显式声明的真实世界包
// ---------------------------------------------------------------------------

describe("资料字段降级为作者扩展", () => {
  it("baitan 模板显式声明 gender/age/personality/location.level（必须有）", () => {
    const { template } = loadBaitan();
    for (const path of ["gender", "age", "personality", "location.level"]) {
      const decl = template.resolve("character", path) as TerminalDecl;
      assert.equal(decl.kind, "terminal", path);
      assert.equal(decl.required, true, `${path} 必须有（与既有角色卡对齐）`);
    }
    assert.equal((template.resolve("character", "gender") as TerminalDecl).valueType, "string");
    assert.equal((template.resolve("character", "location.level") as TerminalDecl).valueType, "number");
    // 系统末端仍不可重声明（声明来自作者模板、系统分支只保留 name）
    assert.equal((template.resolve("character", "location.name") as TerminalDecl).valueType, "string");
  });

  it("真实包 manifest → 单树装配：四字段落树、系统容器/数组保持系统形状", () => {
    const { dir, template } = loadBaitan();
    const files = [
      path.join(dir, "player.json"),
      ...fs.readdirSync(path.join(dir, "characters")).filter((file) => file.endsWith(".json")).sort()
        .map((file) => path.join(dir, "characters", file)),
    ];
    const manifests = files.map((file) => CharacterManifestSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))));
    const store = CharactersStore.fromManifests(manifests, 0, template.characterVars, template.character);
    const state = store.get("C1001");
    assert.equal(state.gender, "女");
    assert.equal(state.age, "26");
    assert.equal(state.personality, "一个死傲娇。");
    assert.deepEqual(state.location, { name: "旧灯塔塔顶", level: 1 });
    const tree = store.tree("C1001") as Record<string, unknown>;
    const location = tree["location"] as Record<string, { value: unknown }>;
    assert.equal(location["level"]!.value, 1);
    assert.equal((tree["level"] as Record<string, { value: unknown }>)["current"]!.value, 1);
    assert.deepEqual(tree["relations"], []);
    assert.equal(((tree["tools"] as Record<string, any>[])[0]!["name"] as { value: unknown }).value, "电话");
  });
});

// ---------------------------------------------------------------------------
// 白滩镇世界包端到端：world.json + 档内模板装配、时钟推进级联历法、{{time}} 渲染
// ---------------------------------------------------------------------------

/** 世界包结构件 + 世界树装配（与装配期同序：parseSys → normalize → 级联）。 */
function assembleBaitanWorld(): {
  parsed: ParsedSys;
  world: WorldStore;
  read: (file: string) => unknown;
} {
  const dir = resolveWorldDir("baitan");
  const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown;
  const parsed = parseSys({
    varsTemplate: read("vars-template.json"),
    varsTags: read("vars-tags.json"),
    effectsRegistry: read("effects.json"),
  });
  const instance = normalizeInstance(
    { ...(read("world.json") as Record<string, unknown>), time: defaultWorldTimeInstance() },
    parsed.template.world,
    "world",
  ) as InstanceNode;
  const world = new WorldStore(instance as unknown as Record<string, unknown>);
  const characters = new CharactersStore({});
  cascadeAllRoots({ world, characters }, varWriteDepsOf(parsed, new Set()));
  return { parsed, world, read };
}

describe("世界包端到端（历法与占位符）", () => {
  it("装配后 calendars[0] 按 clock 派生；推进时钟级联更新；{{time}} 渲染日历文本", () => {
    const { parsed, world, read } = assembleBaitanWorld();
    const calendar = (): Record<string, { value: unknown }> =>
      (world.world["calendars"] as Record<string, { value: unknown }>[])[0]!;
    assert.equal(calendar()["format"]!.value, "0年1月1日·夜晚", "原点 = 0 年 1 月 1 日夜晚");
    assert.equal(calendar()["period"]!.value, "夜晚");

    // 局部装配：接上线后 setClock 先级联 world 根（重算历法）
    const characters = new CharactersStore({});
    bindCascade({ world, characters }, varWriteDepsOf(parsed, new Set()));
    world.setClock(8 * 60);
    assert.equal(calendar()["format"]!.value, "0年1月1日·白天", "推进后历法文本级联更新");
    assert.equal(calendar()["period"]!.value, "白天");

    // {{time}} 端到端：真实占位符目录 + 全知读者（GM）渲染世界历法文本
    const catalog = loadPackPlaceholders(resolveWorldDir("baitan"));
    const template = validateTemplate(
      { id: "time.probe", modules: [{ key: "time", role: "system", content: "时间：{{time}}" }] },
      Object.keys(catalog),
    );
    const truth: TruthStores = {
      world,
      sys: SysStore.initial({
        varsTemplate: read("vars-template.json"),
        varsTags: read("vars-tags.json") as { world?: unknown; character?: unknown },
        effectsRegistry: read("effects.json"),
        abilitiesRegistry: { abilities: {}, channels: {} },
        triggers: [],
      }),
      characters,
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom({}),
      promptsStore: buildPromptsStore(),
    };
    const text = renderPrompt(template, catalog, new ProjectionBuilder().for({ kind: "gm" }, { truth, proseWindowTurns: 5 }))
      .map((message) => message.content)
      .join("\n");
    assert.equal(text, "时间：0年1月1日·白天");
  });

  it("端到端升级触发器：C0 exp 0 → 25 推进 level.current 1→3、bonus 0→6，并立即进入 await_ui_event_player", () => {
    const baitanDir = resolveWorldDir("baitan");
    const h = new SessionHarness("airp-baitan-e2e-");
    const session = h.makeSession("run-baitan-level-up", "baitan", {
      dice: [10, 10, 10, 10],
      options: { assetsDir: path.dirname(baitanDir) },
    });

    const characters = JSON.parse(JSON.stringify(session.getState().characters)) as Record<
      string,
      Record<string, any>
    >;
    assert.equal(characters["C0"]!["exp"]["value"], 0);
    assert.equal(characters["C0"]!["level"]["current"]["value"], 1);
    assert.equal(characters["C0"]!["bonus"]["value"], 0);

    characters["C0"]!["exp"]["value"] = 25;
    session.applyDirectEdit({ characters });

    const after = session.getState().characters as Record<string, Record<string, any>>;
    assert.equal(after["C0"]!["level"]["current"]["value"], 3, "exp=25 应连升两级到 Lv3");
    assert.equal(after["C0"]!["bonus"]["value"], 6, "连升两级应补发 2×3=6 点 bonus");
    assert.equal(session.pipelineInfo.phase, "await_ui_event_player", "应立即排入 immediate level_up 事件");
    const imm = session.getUiEventContext().activeImmediate;
    assert.ok(imm !== null);
    assert.equal(imm.event, "level_up");
    assert.equal(imm.mode, "immediate");
  });
});
