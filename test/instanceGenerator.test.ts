/**
 * 通用结构化实例生成（unit 层，严格零 IO）：
 * 覆盖 GenerateOpRequestSchema、summarizeTypeSchema（嵌套/防环/derived/active_when/白名单）、
 * resolveGenerateTarget（array/map/container/slot 匹配与错配拒绝）、
 * validateGeneratedInstances（嵌套自定义类型递归校验、allowed_nested_types 拦截、with_action 编译与作用域唯一性）、
 * applyGeneratedInstances（program 写通道 + 级联 + 可逆回滚）与 SkillActivation.generateInstances（双读者 + 重试）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SkillActivation } from "../src/agents/skill.js";
import {
  applyGeneratedInstances,
  resolveGenerateTarget,
  summarizeTypeSchema,
  validateGeneratedInstances,
} from "../src/application/instanceGenerateEffects.js";
import { PromptsStore } from "../src/truth/promptsStore.js";
import { parseSys } from "../src/truth/sysStore.js";
import { AdjudicationPackageSchema, GenerateOpRequestSchema } from "../src/types.js";
import { parseEffectsRegistry } from "../src/vars/effects.js";
import { parseVarsTemplate, type ContainerDecl } from "../src/vars/template.js";
import {
  ACTION_TYPE_CHILDREN,
  SKILL_TYPE_CHILDREN,
  buildCharacterState,
  buildPromptsFile,
  buildTruthStores,
  TEST_VARS_TEMPLATE_RAW,
} from "./builders/index.js";
import { ScriptedChatPort } from "./fakes/chatPort.js";

const EFFECTS_RAW = {
  patterns: {
    buff: {
      regex: "(?<stat>[A-Za-z_][A-Za-z0-9_]*)\\s*(?<op>[+\\-*/])\\s*(?<value>\\d+(?:\\.\\d+)?)(?<percent>%)?(?:\\[(?<cond>[^\\]]+)\\])?",
    },
  },
};

const RICH_TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      actions: { array: { type: "action" } },
      quest_board: { array: { type: "quest" } },
      featured_quest: {
        children: {
          title: { valueType: "string", required: true },
          summary: "string",
          reward_gold: { valueType: "number", required: true },
          reward_items: { array: { type: "item" } },
          reward_skills: { array: { type: "skill" } },
          needs_gm_on_complete: "boolean",
        },
      },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      items: { array: { type: "item" } },
      slots: { map: { type: "item", keys: ["main", "off"] } },
      bag_map: { map: { type: "item" } },
      stats: {
        children: {
          ATKP: {
            children: {
              origin: "number",
              current: {
                valueType: "number",
                formula: {
                  op: "get_buffs",
                  base: "stats.ATKP.origin",
                  sources: [{ path: "items[*].effects[*].effect", groupBy: "group" }],
                  pattern: "buff",
                  target: "ATKP",
                },
              },
            },
          },
        },
      },
      resources: {
        children: {
          HP: { children: { origin: "number", max: "number", current: "number" } },
        },
      },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: { children: SKILL_TYPE_CHILDREN },
    effect: {
      children: {
        effect: { valueType: "string", required: true },
        group: "string",
      },
    },
    item: {
      children: {
        name: { valueType: "string", required: true },
        count: { valueType: "number", required: true },
        describe: "string",
        power_score: {
          valueType: "number",
          formula: { expr: "count * 10", binds: { count: "count" } },
        },
        effects: { map: { type: "effect" } },
        attachtags: "string_list",
      },
      active_when: "count > 0",
    },
    quest: {
      children: {
        title: { valueType: "string", required: true },
        summary: "string",
        reward_gold: { valueType: "number", required: true },
        reward_items: { array: { type: "item" } },
        reward_skills: { array: { type: "skill" } },
        needs_gm_on_complete: "boolean",
      },
    },
  },
};

function shell<T>(value: T): { value: T; tags: [] } {
  return { value, tags: [] };
}

function makeRichTruth() {
  return buildTruthStores({
    characters: {
      C0: buildCharacterState({
        cid: "C0",
        isPlayer: true,
        vars: {
          attachtags: shell([]),
          has_tag: shell(["C0", "loc"]),
          stats: { ATKP: { origin: shell(10), current: shell(10) } },
          resources: { HP: { origin: shell(20), max: shell(20), current: shell(20) } },
          items: [{ name: shell("木剑"), count: shell(1), describe: shell("旧木剑"), effects: {}, attachtags: shell([]) }],
        },
      }),
      C1001: buildCharacterState({
        cid: "C1001",
        isPlayer: false,
        vars: {
          attachtags: shell([]),
          has_tag: shell(["C1001", "loc"]),
          stats: { ATKP: { origin: shell(8), current: shell(8) } },
          resources: { HP: { origin: shell(15), max: shell(15), current: shell(15) } },
        },
      }),
    },
    world: {
      time: { clock: 0 },
      actions: [
        {
          id: "world_slash",
          name: "重斩",
          description: "基础重斩",
          group: false,
          inputs: [],
          stages: [
            {
              id: "hit",
              scope: "per_target",
              vars: [{ name: "dmg", expr: "3" }],
              ops: [{ kind: "set", path: "characters.{target}.resources.HP.current", op: "-=", expr: "dmg" }],
            },
          ],
          notice: "{actor} 挥砍 {target}",
        },
      ],
      quest_board: [{ title: "清理史莱姆", reward_gold: 10 }],
    },
    sysStructs: {
      varsTemplate: RICH_TEMPLATE_RAW,
      effectsRegistry: EFFECTS_RAW,
    },
  });
}

describe("GenerateOpRequestSchema 与 AdjudicationPackageSchema", () => {
  it("严格校验 generate_ops 请求形状", () => {
    const valid = GenerateOpRequestSchema.parse({
      type_name: "item",
      target_path: "characters.C0.items",
      spec: "生成一把铁剑",
    });
    assert.equal(valid.type_name, "item");
    assert.throws(() =>
      GenerateOpRequestSchema.parse({
        type_name: "item",
        target_path: "characters.C0.items",
        spec: "x",
        count: 11,
      }),
    );
    assert.throws(() =>
      GenerateOpRequestSchema.parse({
        type_name: "item",
        target_path: "characters.C0.items",
        spec: "x",
        extraField: true,
      }),
    );
    const adj = AdjudicationPackageSchema.parse({
      events: [],
      narrativity: "skip",
      deltas: [],
      generate_ops: [valid],
      durations: [{ cid: "C0", span: { min: 5 } }],
    });
    assert.equal(adj.generate_ops?.length, 1);
  });
});

describe("summarizeTypeSchema", () => {
  it("递归摘要嵌套类型、标注 required/derived/active_when 与白名单约束", () => {
    const template = parseVarsTemplate(RICH_TEMPLATE_RAW, parseEffectsRegistry(EFFECTS_RAW));
    const summary = summarizeTypeSchema("quest", template, ["item"]);
    assert.match(summary, /类型 "quest" Schema/);
    assert.match(summary, /允许嵌套类型白名单：\[item\]/);
    assert.match(summary, /title: string \[required\]/);
    assert.match(summary, /reward_items: array<item>/);
    assert.match(summary, /power_score: number \[optional, derived\(只读派生/);
    assert.match(summary, /reward_skills: array<skill>.*不在白名单内：请保持空数组 \[\]/);

    assert.throws(() => summarizeTypeSchema("missing_type", template), /不存在/);
    assert.throws(() => summarizeTypeSchema("quest", template, ["missing_nested"]), /未声明的自定义类型/);
  });

  it("构造合成循环 AST 时能安全防环终止", () => {
    const template = parseVarsTemplate(RICH_TEMPLATE_RAW, parseEffectsRegistry(EFFECTS_RAW));
    const cyclicNode: ContainerDecl = { kind: "container", children: {} };
    cyclicNode.children["self_list"] = {
      kind: "array",
      typeName: "cyclic",
      element: cyclicNode,
    };
    const fakeTemplate = {
      ...template,
      types: { ...template.types, cyclic: cyclicNode },
    };
    const summary = summarizeTypeSchema("cyclic", fakeTemplate);
    assert.match(summary, /循环引用类型 cyclic/);
  });
});

describe("resolveGenerateTarget", () => {
  it("解析 array/map/container/map_entry/array_slot 并拒绝错配与越界", () => {
    const truth = makeRichTruth();
    const parsedSys = parseSys(truth.sys.saveData());

    const arrTarget = resolveGenerateTarget(
      truth,
      { type_name: "item", target_path: "characters.C0.items", spec: "短剑" },
      parsedSys,
    );
    assert.equal(arrTarget.mode, "append");
    assert.equal(arrTarget.ownerCid, "C0");
    assert.deepEqual(arrTarget.existingNames, ["木剑"]);

    const mapTarget = resolveGenerateTarget(
      truth,
      { type_name: "item", target_path: "characters.C0.slots", count: 2, spec: "主副手" },
      parsedSys,
    );
    assert.equal(mapTarget.mode, "set");
    assert.equal(mapTarget.targetKind, "map");

    const mapEntryTarget = resolveGenerateTarget(
      truth,
      { type_name: "item", target_path: "characters.C0.slots.main", spec: "主手武器" },
      parsedSys,
    );
    assert.equal(mapEntryTarget.targetKind, "map_entry");
    assert.equal(mapEntryTarget.leafKey, "main");

    const containerTarget = resolveGenerateTarget(
      truth,
      { type_name: "quest", target_path: "world.featured_quest", owner_cid: "@C1001", spec: "悬赏" },
      parsedSys,
    );
    assert.equal(containerTarget.targetKind, "container");
    assert.equal(containerTarget.ownerCid, "C1001");

    // 错配拒绝
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "quest", target_path: "characters.C0.items", spec: "x" }, parsedSys),
      /不匹配/,
    );
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "item", target_path: "characters.C0.items", mode: "set", spec: "x" }, parsedSys),
      /仅支持 mode="append"/,
    );
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "item", target_path: "characters.C0.slots.main", count: 2, spec: "x" }, parsedSys),
      /count 必须为 1/,
    );
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "item", target_path: "characters.C0.items", owner_cid: "C1001", spec: "x" }, parsedSys),
      /矛盾/,
    );
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "item", target_path: "characters.C0.items[5]", spec: "x" }, parsedSys),
      /越界/,
    );
    assert.throws(
      () => resolveGenerateTarget(truth, { type_name: "item", target_path: "world.time", spec: "x" }, parsedSys),
      /不允许通过实例生成写入/,
    );
  });
});

describe("validateGeneratedInstances 与 applyGeneratedInstances", () => {
  it("嵌套自定义类型全量归一化与必填校验、白名单拦截", () => {
    const truth = makeRichTruth();
    const parsedSys = parseSys(truth.sys.saveData());

    const op = GenerateOpRequestSchema.parse({
      type_name: "quest",
      target_path: "world.quest_board",
      spec: "悬赏讨伐巨狼",
      allowed_nested_types: ["item", "effect"],
      needs_gm_on_complete: true,
    });

    // 合法嵌套 item（带 effect map）+ 空 reward_skills
    const valid = validateGeneratedInstances(
      truth,
      op,
      {
        items: [
          {
            instance: {
              title: "讨伐白狼王",
              summary: "带回狼牙并向村长复命",
              reward_gold: 120,
              reward_items: [{ name: "银狼匕首", count: 1, describe: "锋利", effects: { 锐利: { effect: "ATKP + 4", group: "base" } }, attachtags: [] }],
              reward_skills: [],
              needs_gm_on_complete: true,
            },
          },
        ],
      },
      parsedSys,
    );
    assert.equal(valid.length, 1);

    // 嵌套 reward_items[0] 缺少必填 count → 拒绝
    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          op,
          {
            items: [
              {
                instance: {
                  title: "残缺任务",
                  reward_gold: 50,
                  reward_items: [{ name: "破剑" }],
                },
              },
            ],
          },
          parsedSys,
        ),
      /必须有字段缺失/,
    );

    // 非空 reward_skills 不在 allowed_nested_types=["item","effect"] 内 → 拒绝
    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          op,
          {
            items: [
              {
                instance: {
                  title: "越权任务",
                  reward_gold: 50,
                  reward_items: [],
                  reward_skills: [{ name: "秘传剑术", describe: "x", effects: "y", attachtags: [] }],
                },
              },
            ],
          },
          parsedSys,
        ),
      /allowed_nested_types 白名单/,
    );
  });

  it("with_action 守卫、动作编译校验与作用域重名拦截", () => {
    const truth = makeRichTruth();
    const parsedSys = parseSys(truth.sys.saveData());

    const baseAction = {
      id: "fire_dagger",
      name: "炽炎投掷",
      description: "投出附魔匕首",
      group: false,
      inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP.current" }],
      stages: [
        {
          id: "hit",
          scope: "per_target",
          vars: [{ name: "dmg", expr: "atk + 2" }],
          ops: [{ kind: "set", path: "characters.{target}.resources.HP.current", op: "-=", expr: "dmg" }],
        },
      ],
      notice: "{actor} 向 {target} 掷出炽炎匕首",
    };

    // with_action 未开启却附带 action → 拒绝
    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          { type_name: "item", target_path: "characters.C0.items", spec: "炎匕" },
          { items: [{ instance: { name: "炽炎匕首", count: 1 }, action: baseAction as never }] },
          parsedSys,
        ),
      /未开启 with_action/,
    );

    // 与世界公共动作重名 "重斩" → 拒绝
    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          { type_name: "item", target_path: "characters.C0.items", spec: "炎匕", with_action: true },
          {
            items: [
              {
                instance: { name: "炽炎匕首", count: 1 },
                action: { ...baseAction, name: "重斩" } as never,
              },
            ],
          },
          parsedSys,
        ),
      /与公共动作重名/,
    );

    // 非法动作路径 → 编译拒绝
    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          { type_name: "item", target_path: "characters.C0.items", spec: "炎匕", with_action: true },
          {
            items: [
              {
                instance: { name: "炽炎匕首", count: 1 },
                action: {
                  ...baseAction,
                  inputs: [{ name: "atk", path: "characters.{actor}.stats.NOPE.current" }],
                } as never,
              },
            ],
          },
          parsedSys,
        ),
      /不可解析/,
    );

    // 合法附带动作落盘 + 级联 + 可逆回滚
    const op = GenerateOpRequestSchema.parse({
      type_name: "item",
      target_path: "characters.C0.items",
      spec: "炎匕",
      with_action: true,
    });
    const validated = validateGeneratedInstances(
      truth,
      op,
      {
        items: [
          {
            instance: {
              name: "炽炎匕首",
              count: 2,
              effects: { 炽炎: { effect: "ATKP + 5", group: "base" } },
            },
            action: baseAction as never,
          },
        ],
      },
      parsedSys,
    );
    const applied = applyGeneratedInstances(truth, op, validated, parsedSys);
    assert.equal(applied.items[0]?.path, "characters.C0.items[1]");
    assert.equal(applied.items[0]?.actionId, "fire_dagger");
    // 级联重算：ATKP.current 10 -> 15，item[1].power_score -> 20
    const c0Tree = truth.characters.tree("C0") as Record<string, any>;
    assert.equal(c0Tree["stats"]["ATKP"]["current"]["value"], 15);
    assert.equal(c0Tree["items"][1]["power_score"]["value"], 20);
    assert.equal(c0Tree["actions"].length, 1);

    // 倒序回滚还原
    for (const c of [...applied.changes].reverse()) {
      truth.characters.revertChange(c);
    }
    const revertedTree = truth.characters.tree("C0") as Record<string, any>;
    assert.equal(revertedTree["items"].length, 1);
    assert.equal(revertedTree["stats"]["ATKP"]["current"]["value"], 10);
    assert.equal(revertedTree["actions"], undefined);
  });

  it("map 目标必须提供合法不重复 key 且支持写盘", () => {
    const truth = makeRichTruth();
    const parsedSys = parseSys(truth.sys.saveData());
    const op = GenerateOpRequestSchema.parse({
      type_name: "item",
      target_path: "characters.C0.slots",
      count: 2,
      spec: "配齐主副手",
    });

    assert.throws(
      () =>
        validateGeneratedInstances(
          truth,
          op,
          {
            items: [
              { instance: { name: "长剑", count: 1 } },
              { key: "off", instance: { name: "圆盾", count: 1 } },
            ],
          },
          parsedSys,
        ),
      /必须提供非空 key/,
    );

    const validated = validateGeneratedInstances(
      truth,
      op,
      {
        items: [
          { key: "main", instance: { name: "长剑", count: 1 } },
          { key: "off", instance: { name: "圆盾", count: 1 } },
        ],
      },
      parsedSys,
    );
    const applied = applyGeneratedInstances(truth, op, validated, parsedSys);
    assert.deepEqual(
      applied.items.map((i) => i.key),
      ["main", "off"],
    );
  });
});

describe("SkillActivation.generateInstances", () => {
  it("支持 character 与 gm 双读者投影，且校验失败自动喂回错误重试", async () => {
    const truth = makeRichTruth();
    const promptsFile = buildPromptsFile();
    promptsFile.templates["skill.generate"] = {
      id: "skill.generate",
      modules: [{ key: "sys", role: "system", content: "通用生成协议" }],
    };
    const prompts = new PromptsStore(promptsFile);

    let attempt = 0;
    const port = new ScriptedChatPort((req) => {
      attempt += 1;
      if (attempt === 1) {
        return {
          text: JSON.stringify({ items: [{ instance: { title: "缺少金币" } }] }),
          reasoning: "",
          usage: { hit: 0, miss: 0, output: 0 },
        };
      }
      return {
        text: JSON.stringify({
          items: [{ instance: { title: "矿洞调查", reward_gold: 80, reward_items: [], reward_skills: [] } }],
        }),
        reasoning: "",
        usage: { hit: 0, miss: 0, output: 0 },
      };
    });

    const activation = new SkillActivation(port, prompts);
    const parsedSys = parseSys(truth.sys.saveData());
    const op = GenerateOpRequestSchema.parse({
      type_name: "quest",
      target_path: "world.quest_board",
      spec: "矿洞异变调查委托",
    });

    const res = await activation.generateInstances(
      {
        reader: { kind: "gm" },
        readerLabel: "GM",
        entries: () => [],
        vars: () => ({
          template: parsedSys.template,
          world: truth.world.world,
          characters: truth.characters.trees(),
          events: [],
          lores: {},
          filter: { scope: { tags: new Set(), omniscienceWeight: 19 }, registry: {} },
        }),
        renderIdentity: (t) => t,
      },
      {
        typeName: "quest",
        targetPath: "world.quest_board",
        mode: "append",
        count: 1,
        spec: op.spec,
        schemaSummary: summarizeTypeSchema("quest", parsedSys.template),
        withAction: false,
        existingNames: ["清理史莱姆"],
        validate: (pkg) => validateGeneratedInstances(truth, op, pkg, parsedSys),
      },
      1,
      new AbortController().signal,
    );

    assert.equal(port.calls.length, 2);
    assert.equal(port.calls[0]?.agent, "skill:world");
    assert.match(port.calls[1]?.messages.at(-1)?.content ?? "", /reward_gold/);
    assert.equal(res.pkg.length, 1);
  });
});
