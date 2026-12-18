import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertActionUsable, type ActionRuntime } from "../src/application/actionEffects.js";
import { parseTagRegistry } from "../src/tags/registry.js";
import { isActionVisibleTo, readActionScope } from "../src/truth/actionCatalog.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import type { VarChange } from "../src/truth/varChanges.js";
import { writeVars, type VarWriteDeps, type VarWriteStores } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import {
  assertValidActiveWhen,
  compileActiveWhen,
  evalActiveWhen,
  isNodeActive,
} from "../src/vars/activeWhen.js";
import {
  buildRootDerivedPlan,
  evalAbilitiesPool,
  evalDerivedTarget,
  evalTagsPool,
  unionTerms,
} from "../src/vars/derived.js";
import { parseEffectsRegistry } from "../src/vars/effects.js";
import {
  assertValidRefPath,
  interpolateDisplayText,
  MAX_REF_DEPTH,
  parseRefPath,
  resolveNodeOverlay,
  resolveRefTarget,
  resolveRefTargetStrict,
} from "../src/vars/refs.js";
import { defaultWorldSystemInstance, defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import { parseVarsTags, parseVarsTemplate, resolveAttachLayers } from "../src/vars/template.js";
import {
  INSTANCE_META_KEYS,
  mergeAttachMounts,
  NODE_BEHAVIOR_META_KEYS,
  normalizeInstance,
  TAG_META_KEYS,
  validateRequiredNodes,
} from "../src/vars/tree.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTagRegistryRaw,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// 测试基建（严格零 IO）
// ---------------------------------------------------------------------------

const BASE_CHAR_HEADER = {
  attachtags: "tag_object_list",
  removetags: "tag_object_list",
  has_tag: {
    valueType: "tag_object_list",
    formula: {
      op: "union",
      terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
    },
  },
};

function revertAll(stores: VarWriteStores, changes: readonly VarChange[]): void {
  for (const change of [...changes].reverse()) {
    if (change.path.startsWith("world.")) stores.world!.revertChange(change);
    else if (change.path.startsWith("characters.")) stores.characters!.revertChange(change);
  }
}

// ---------------------------------------------------------------------------
// 1. parseRefPath / assertValidRefPath
// ---------------------------------------------------------------------------

describe("ref 稳定路径语法解析与校验", () => {
  it("支持 world.*、arrayKey[id=...] 与同根相对路径", () => {
    const p1 = parseRefPath("world.status_defs.burn");
    assert.equal(p1.root, "world");
    assert.deepEqual(p1.segments, [
      { kind: "key", key: "status_defs" },
      { kind: "key", key: "burn" },
    ]);

    const p2 = parseRefPath("world.quests[id=q01].reward");
    assert.equal(p2.root, "world");
    assert.deepEqual(p2.segments, [
      { kind: "idLookup", key: "quests", id: "q01" },
      { kind: "key", key: "reward" },
    ]);

    const p3 = parseRefPath("skills.fireball");
    assert.equal(p3.root, "self_root");
    assert.deepEqual(p3.segments, [
      { kind: "key", key: "skills" },
      { kind: "key", key: "fireball" },
    ]);

    const p4 = assertValidRefPath("inventory[id=sword_01]", "characters.C0.equipped");
    assert.equal(p4.root, "self_root");
    assert.deepEqual(p4.segments, [{ kind: "idLookup", key: "inventory", id: "sword_01" }]);
  });

  it("拒绝裸数字下标、通配 [*] 与跨角色引用 characters.*", () => {
    for (const bad of [
      "skills[0]",
      "world.skills[0]",
      "world.skills.0.name",
      "skills[*]",
      "world.skills[*]",
      "world.*",
      "characters.C1001.skills.fireball",
      "characters",
      "world",
      "",
      "   ",
      "world..burn",
      "world.quests[id=]",
      "world.quests[0]",
    ]) {
      assert.throws(() => parseRefPath(bad), `应拒绝非法 ref 路径: ${bad}`);
    }
    assert.throws(
      () => assertValidRefPath("skills[0]", "characters.C0.slot"),
      /characters\.C0\.slot/,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. resolveRefTarget / resolveNodeOverlay
// ---------------------------------------------------------------------------

describe("ref 实体解析与 Overlay 深合并", () => {
  it("支持容器递归合并、末端覆盖、继承基底 tags 与 active_when", () => {
    const worldRoot = {
      skills: {
        fireball: {
          name: { value: "火球术", tags: [] },
          secret: { value: "禁咒残篇", tags: [{ name: "秘密", level: 6 }] },
          stats: {
            cost: { value: 10, tags: [] },
            power: { value: 50, tags: [{ name: "核心", level: 3 }] },
          },
          tags: [{ name: "火系", level: 2 }],
          active_when: "owner.level >= 3",
        },
      },
    };
    const instance = {
      ref: "world.skills.fireball",
      name: { value: "改·火球术", tags: [] },
      stats: {
        cost: { value: 5, tags: [] },
      },
      tags: [],
    };
    const { resolved, refChain } = resolveNodeOverlay(instance, { ownerRoot: {}, worldRoot });
    assert.deepEqual(refChain, ["world.skills.fireball"]);
    const obj = resolved as Record<string, unknown>;
    // 末端覆盖使用实例自身
    assert.deepEqual(obj["name"], { value: "改·火球术", tags: [] });
    // 来自基底的末端保留受保护 tags
    assert.deepEqual(obj["secret"], { value: "禁咒残篇", tags: [{ name: "秘密", level: 6 }] });
    // 非末端普通容器递归合并，保留基底末端 tags
    assert.deepEqual(obj["stats"], {
      cost: { value: 5, tags: [] },
      power: { value: 50, tags: [{ name: "核心", level: 3 }] },
    });
    // 实例空 tags 不覆盖基底保护挂载
    assert.deepEqual(obj["tags"], [{ name: "火系", level: 2 }]);
    // 未覆写 active_when 时继承基底
    assert.equal(obj["active_when"], "owner.level >= 3");
    assert.equal(Object.hasOwn(obj, "ref"), false);

    // 实例显式覆写 active_when 时以实例为准
    const overridden = resolveNodeOverlay(
      { ...instance, active_when: "owner.level >= 1" },
      { ownerRoot: {}, worldRoot },
    ).resolved as Record<string, unknown>;
    assert.equal(overridden["active_when"], "owner.level >= 1");
  });

  it("支持 [id=...] 寻址与多层链式引用（上限 4 层），超限与成环立即报错", () => {
    const worldRoot = {
      items: [
        { id: { value: "s1", tags: [] }, label: { value: "铁剑", tags: [] } },
        { id: "s2", label: { value: "秘银剑", tags: [] }, ref: "world.items[id=s1]" },
      ],
      chain: {
        l4: { dmg: { value: 40, tags: [] } },
        l3: { ref: "world.chain.l4", c3: { value: 3, tags: [] } },
        l2: { ref: "world.chain.l3", c2: { value: 2, tags: [] } },
        l1: { ref: "world.chain.l2", c1: { value: 1, tags: [] } },
        l0: { ref: "world.chain.l1" },
      },
      cycleA: { ref: "world.cycleB" },
      cycleB: { ref: "world.cycleA" },
      selfLoop: { ref: "world.selfLoop" },
    };

    assert.equal(MAX_REF_DEPTH, 4);
    const idRes = resolveNodeOverlay({ ref: "world.items[id=s2]" }, { ownerRoot: {}, worldRoot });
    assert.deepEqual(idRes.refChain, ["world.items[id=s2]", "world.items[id=s1]"]);
    assert.deepEqual((idRes.resolved as Record<string, unknown>)["label"], { value: "秘银剑", tags: [] });

    // 4 层链合法
    const fourHops = resolveNodeOverlay(worldRoot.chain.l1, { ownerRoot: {}, worldRoot });
    assert.equal(fourHops.refChain.length, 3);
    const exactMax = resolveNodeOverlay(worldRoot.chain.l0, { ownerRoot: {}, worldRoot });
    assert.equal(exactMax.refChain.length, 4);

    // 超过 MAX_REF_DEPTH = 4 报错
    assert.throws(
      () => resolveNodeOverlay({ ref: "world.chain.l0" }, { ownerRoot: {}, worldRoot }),
      /超过上限 4/,
    );

    // 直接成环 / 间接成环报错
    assert.throws(
      () => resolveNodeOverlay({ ref: "world.selfLoop" }, { ownerRoot: {}, worldRoot }),
      /成环/,
    );
    assert.throws(
      () => resolveNodeOverlay({ ref: "world.cycleA" }, { ownerRoot: {}, worldRoot }),
      /成环/,
    );
  });

  it("目标缺失时 resolveNodeOverlay 安全回退保留实例字段，resolveRefTargetStrict 严格抛错", () => {
    const inst = { ref: "world.missing.node", stacks: { value: 2, tags: [] } };
    const { resolved, refChain } = resolveNodeOverlay(inst, { ownerRoot: {}, worldRoot: {} });
    assert.deepEqual(refChain, []);
    assert.deepEqual(resolved, { stacks: { value: 2, tags: [] } });

    const parsed = parseRefPath("world.missing.node");
    assert.equal(resolveRefTarget(parsed, { ownerRoot: {}, worldRoot: {} }), undefined);
    assert.throws(() => resolveRefTargetStrict(parsed, { ownerRoot: {}, worldRoot: {} }), /不存在/);
  });
});

// ---------------------------------------------------------------------------
// 3. interpolateDisplayText
// ---------------------------------------------------------------------------

describe("纯展示文案只读插值（interpolateDisplayText）", () => {
  it("替换可见标量与数组（顿号连接），不可见与空值替换为空串防泄漏", () => {
    const text =
      "释放者：${owner.name}，层数：${self.stacks}，属性：${self.标签}，秘密：${owner.secret}，缺失：${owner.none}";
    const out = interpolateDisplayText(text, {
      resolvePath: (path) => {
        switch (path) {
          case "owner.name":
            return { visible: true, value: "艾琳" };
          case "self.stacks":
            return { visible: true, value: 3 };
          case "self.标签":
            return { visible: true, value: ["火焰", "爆发"] };
          case "owner.secret":
            return { visible: false, value: "暗杀者" };
          default:
            return { visible: true, value: undefined };
        }
      },
    });
    assert.equal(out, "释放者：艾琳，层数：3，属性：火焰、爆发，秘密：，缺失：");
  });
});

// ---------------------------------------------------------------------------
// 4. active_when 编译、校验、fail-closed 求值与 ref 联动
// ---------------------------------------------------------------------------

describe("active_when 编译校验与求值", () => {
  it("支持比较/逻辑/if/match/switch 与点分路径，拒绝含骰子或非法语法", () => {
    const c = compileActiveWhen("self.stacks >= 2 && owner.level.current > 3");
    assert.equal(c.hasDice, false);
    assert.deepEqual(c.variables, ["self.stacks", "owner.level.current"]);

    assert.throws(() => assertValidActiveWhen(""), /非空字符串/);
    assert.throws(() => assertValidActiveWhen("1d6 > 3"), /骰子/);
    assert.throws(() => assertValidActiveWhen("roll(6) >= 4"), /骰子/);
    assert.throws(() => assertValidActiveWhen("if(owner.ok, 2d6 > 5, true)"), /骰子/);
    assert.throws(() => assertValidActiveWhen("self.stacks >="), /编译失败/);
  });

  it("fail-closed 语义：缺变量/null/非标量/字符串结果/求值异常一律返回 false", () => {
    const scope = {
      selfNode: {
        stacks: { value: 3, tags: [] },
        tag: { value: "ready", tags: [] },
        badNull: { value: null, tags: [] },
      },
      ownerRoot: {
        level: { current: { value: 5, tags: [] } },
      },
    };
    assert.equal(evalActiveWhen("self.stacks >= 3 && owner.level.current >= 5", scope), true);
    assert.equal(evalActiveWhen('if(self.tag == "ready", true, false)', scope), true);
    assert.equal(
      evalActiveWhen("match(self.stacks >= 5, true, owner.level.current >= 5, true, false)", scope),
      true,
    );
    assert.equal(evalActiveWhen("self.missing >= 1", scope), false);
    assert.equal(evalActiveWhen("self.badNull == 0", scope), false);
    assert.equal(evalActiveWhen("self.tag", scope), false);
    assert.equal(evalActiveWhen("self.tag < 10", scope), false);
  });

  it("多人共享同一世界技能图鉴，按各自熟练度解锁不同阶位", () => {
    const worldRoot = {
      skills: {
        slash_t1: {
          tier: { value: 1, tags: [] },
          active_when: "owner.proficiency >= 10",
        },
        slash_t2: {
          tier: { value: 2, tags: [] },
          active_when: "owner.proficiency >= 30 && self.tier == 2",
        },
      },
    };
    const novice = {
      proficiency: { value: 15, tags: [] },
      skills: {
        t1: { ref: "world.skills.slash_t1" },
        t2: { ref: "world.skills.slash_t2" },
      },
    };
    const master = {
      proficiency: { value: 40, tags: [] },
      skills: {
        t1: { ref: "world.skills.slash_t1" },
        t2: { ref: "world.skills.slash_t2" },
      },
    };

    assert.equal(isNodeActive(novice.skills.t1, { ownerRoot: novice, worldRoot }), true);
    assert.equal(isNodeActive(novice.skills.t2, { ownerRoot: novice, worldRoot }), false);
    assert.equal(isNodeActive(master.skills.t1, { ownerRoot: master, worldRoot }), true);
    assert.equal(isNodeActive(master.skills.t2, { ownerRoot: master, worldRoot }), true);
  });
});

// ---------------------------------------------------------------------------
// 5. 模板/实例树扩展（reserved keys, normalizeInstance, validateRequiredNodes, mergeAttachMounts）
// ---------------------------------------------------------------------------

describe("template / tree 对 ref 与 active_when 的支持", () => {
  it("保留名集合与模板 active_when 校验", () => {
    assert.equal(TAG_META_KEYS.has("tags"), true);
    assert.equal(NODE_BEHAVIOR_META_KEYS.has("ref"), true);
    assert.equal(NODE_BEHAVIOR_META_KEYS.has("active_when"), true);
    assert.equal(INSTANCE_META_KEYS.has("ref"), true);
    assert.equal(INSTANCE_META_KEYS.has("active_when"), true);

    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: { ref: "string" } },
          character: { children: { ...BASE_CHAR_HEADER } },
        }),
      /保留名/,
    );
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: { active_when: "string" } },
          character: { children: { ...BASE_CHAR_HEADER } },
        }),
      /保留名/,
    );
    assert.throws(
      () =>
        parseVarsTemplate({
          world: {
            children: {
              buff: { children: { val: "number" }, active_when: "1d6 > 2" },
            },
          },
          character: { children: { ...BASE_CHAR_HEADER } },
        }),
      /骰子/,
    );

    const tpl = parseVarsTemplate({
      world: {
        children: {
          buff: { children: { val: "number" }, active_when: "world.flag == true" },
          flag: "boolean",
        },
      },
      character: { children: { ...BASE_CHAR_HEADER } },
    });
    assert.equal(tpl.world.children["buff"]?.kind, "container");
    if (tpl.world.children["buff"]?.kind === "container") {
      assert.equal(tpl.world.children["buff"].activeWhen, "world.flag == true");
    }
  });

  it("normalizeInstance 保留合法 ref/active_when，validateRequiredNodes 不误报未展开的 ref", () => {
    const tpl = parseVarsTemplate({
      world: {
        children: {
          skill_defs: {
            map: {
              children: {
                name: { valueType: "string", required: true },
                power: { valueType: "number", required: true },
              },
            },
          },
        },
      },
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          skills: {
            map: {
              children: {
                name: { valueType: "string", required: true },
                power: { valueType: "number", required: true },
              },
            },
          },
        },
      },
    });

    const normalized = normalizeInstance(
      {
        attachtags: [],
        has_tag: [],
        skills: {
          fireball: {
            ref: "world.skill_defs.fireball",
            active_when: "owner.level.current >= 2",
          },
        },
      },
      tpl.characterVars,
      "characters.C0",
    ) as Record<string, unknown>;

    const skills = normalized["skills"] as Record<string, Record<string, unknown>>;
    assert.equal(skills["fireball"]?.["ref"], "world.skill_defs.fireball");
    assert.equal(skills["fireball"]?.["active_when"], "owner.level.current >= 2");

    // 未传 worldRoot 且带 ref 时，不误报缺失 required 字段
    assert.doesNotThrow(() => validateRequiredNodes("characters.C0", tpl.characterVars, normalized));

    // 传入 worldRoot 后展开 overlay 再校验 required：基底缺 power 应报错，补齐后通过
    assert.throws(
      () =>
        validateRequiredNodes("characters.C0", tpl.characterVars, normalized, {
          ownerRoot: normalized,
          worldRoot: { skill_defs: { fireball: { name: { value: "火球", tags: [] } } } },
        }),
      /power/,
    );
    assert.doesNotThrow(() =>
      validateRequiredNodes("characters.C0", tpl.characterVars, normalized, {
        ownerRoot: normalized,
        worldRoot: {
          skill_defs: {
            fireball: {
              name: { value: "火球", tags: [] },
              power: { value: 20, tags: [] },
            },
          },
        },
      }),
    );
  });

  it("mergeAttachMounts 保留 ref/active_when 并抑制休眠节点的隐藏 detags 传播", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          aura: {
            children: {
              label: "string",
            },
          },
        },
      },
    });
    const varsTags = parseVarsTags(
      {
        children: {
          aura: {
            tags: [{ name: "默认可见", level: 1 }],
          },
        },
      },
      tpl.character,
    );
    const layers = resolveAttachLayers(varsTags, tpl.character, { categories: new Set() });

    const dormantOwner = {
      level: { current: { value: 1, tags: [] } },
      aura: {
        active_when: "owner.level.current >= 5",
        detags: [{ name: "默认可见", level: 1 }],
        label: { value: "高阶光环", tags: [] },
      },
    };
    const projectedDormant = mergeAttachMounts(
      dormantOwner,
      layers,
      "",
      tpl.character,
      [],
      { ownerRoot: dormantOwner },
    ) as Record<string, unknown>;
    const auraDormant = projectedDormant["aura"] as Record<string, unknown>;
    assert.equal(auraDormant["active_when"], "owner.level.current >= 5");
    assert.deepEqual((auraDormant["label"] as Record<string, unknown>)["tags"], [
      { name: "默认可见", level: 1 },
    ]);

    const activeOwner = {
      ...dormantOwner,
      level: { current: { value: 6, tags: [] } },
    };
    const projectedActive = mergeAttachMounts(
      activeOwner,
      layers,
      "",
      tpl.character,
      [],
      { ownerRoot: activeOwner },
    ) as Record<string, unknown>;
    const auraActive = projectedActive["aura"] as Record<string, unknown>;
    assert.deepEqual((auraActive["label"] as Record<string, unknown>)["tags"], []);
  });
});

// ---------------------------------------------------------------------------
// 6. 全系统联动：unionTerms / scan / get_buffs / routing / writeVars / actionCatalog
// ---------------------------------------------------------------------------

describe("全系统联动（derived / routing / varWrite / actionCatalog）", () => {
  it("unionTerms（has_tag / has_abilities + 负向槽）跳过休眠条目并展开 ref 条目", () => {
    const tpl = parseVarsTemplate({
      world: {
        children: {
          skill_defs: {
            map: {
              children: {
                attachtags: "tag_object_list",
                removetags: "tag_object_list",
                attachabilities: "ability_list",
                removeabilities: "ability_list",
              },
            },
          },
        },
      },
      character: {
        children: {
          attachtags: "tag_object_list",
          removetags: "tag_object_list",
          has_tag: {
            valueType: "tag_object_list",
            formula: {
              op: "union",
              terms: [{ attach: ["skills"] }, { sys: "cid" }],
            },
          },
          has_abilities: {
            valueType: "ability_list",
            formula: {
              op: "union",
              terms: [{ attach: ["skills"] }],
            },
          },
          skills: {
            map: {
              children: {
                attachtags: "tag_object_list",
                removetags: "tag_object_list",
                attachabilities: "ability_list",
                removeabilities: "ability_list",
              },
            },
          },
        },
      },
    });

    const worldRoot = {
      skill_defs: {
        fire: {
          attachtags: { value: ["火焰"], tags: [] },
          attachabilities: { value: ["cast_fire"], tags: [] },
        },
        silence: {
          removetags: { value: ["火焰"], tags: [] },
          removeabilities: { value: ["cast_fire"], tags: [] },
        },
      },
    };

    const charTree: Record<string, unknown> = {
      cid: { value: "C0", tags: [] },
      location: { name: { value: "主城", tags: [] } },
      channel: { value: null, tags: [] },
      level: { current: { value: 1, tags: [] }, upgraded: { value: 1, tags: [] } },
      bonus: { value: 0, tags: [] },
      attachtags: { value: [], tags: [] },
      removetags: { value: [], tags: [] },
      has_tag: { value: [], tags: [] },
      has_abilities: { value: [], tags: [] },
      skills: {
        fire: { ref: "world.skill_defs.fire", active_when: "owner.level.current >= 1" },
        silence: { ref: "world.skill_defs.silence", active_when: "owner.level.current >= 5" },
      },
    };

    // level = 1: silence 休眠（既不扣火系 TAG 也不扣能力）
    assert.deepEqual(evalTagsPool(charTree as CharacterTree, tpl.character, worldRoot), ["火焰", "C0"]);
    assert.deepEqual(evalAbilitiesPool(charTree as CharacterTree, tpl.character, worldRoot), ["cast_fire"]);

    // level = 5: silence 激活 → 负向扣除生效
    (charTree["level"] as Record<string, unknown>)["current"] = { value: 5, tags: [] };
    assert.deepEqual(evalTagsPool(charTree as CharacterTree, tpl.character, worldRoot), ["C0"]);
    assert.deepEqual(evalAbilitiesPool(charTree as CharacterTree, tpl.character, worldRoot), []);

    // 直接调用 unionTerms 同样保持兼容
    assert.deepEqual(
      unionTerms(
        charTree as CharacterTree,
        tpl.character,
        [{ kind: "attach", paths: ["skills"] }],
        "tag",
        worldRoot,
      ),
      [],
    );
  });

  it("get_buffs 与 scan 跳过休眠条目并展开 ref 词条，且支持 writeVars + cascadeDerived 级联与零漂移回溯", () => {
    const effects = parseEffectsRegistry({
      patterns: {
        stat_mod: {
          regex: "(?<stat>ATK|DEF)\\s*(?<op>[+-])(?<value>\\d+)(?<percent>%?)",
        },
      },
      groups: {
        passive: { stackable: true },
      },
    });

    const tpl = parseVarsTemplate(
      {
        world: {
          children: {
            buff_defs: {
              map: {
                children: {
                  kind: "string",
                  effect_text: "string",
                },
              },
            },
          },
        },
        character: {
          children: {
            ...BASE_CHAR_HEADER,
            base_atk: "number",
            rage_active: "boolean",
            buffs: {
              map: {
                children: {
                  kind: "string",
                  effect_text: "string",
                },
              },
            },
            total_atk: {
              valueType: "number",
              formula: {
                op: "get_buffs",
                base: "base_atk",
                target: "ATK",
                sources: [{ path: "buffs[*].effect_text", groupBy: "kind" }],
                pattern: "stat_mod",
              },
            },
            scan_atk: {
              valueType: "number",
              formula: {
                expr: "b",
                binds: {
                  b: {
                    scan: {
                      base: "base_atk",
                      target: "ATK",
                      source: [{ path: "buffs[*].effect_text", groupBy: "kind" }],
                      pattern: "stat_mod",
                    },
                  },
                },
              },
            },
          },
        },
      },
      effects,
    );

    const world = new WorldStore({
      ...defaultWorldSystemInstance(),
      buff_defs: {
        berserk: {
          kind: { value: "passive", tags: [] },
          effect_text: { value: "ATK +25", tags: [] },
        },
      },
    });

    const charTree = {
      cid: { value: "C0", tags: [] },
      name: { value: "测试者", tags: [] },
      reaction: { value: 0, tags: [] },
      level: { current: { value: 1, tags: [] }, upgraded: { value: 1, tags: [] } },
      bonus: { value: 0, tags: [] },
      omniscience: { value: 0, tags: [] },
      location: { name: { value: "营地", tags: [] } },
      initiative: { value: { value: null, tags: [] }, group: { value: null, tags: [] } },
      relations: [],
      long_term_memory: [],
      tools: [],
      acted: { value: false, tags: [] },
      action_used: { value: false, tags: [] },
      group: { value: 0, tags: [] },
      channel: { value: null, tags: [] },
      channel_role: { value: null, tags: [] },
      channel_methods: [],
      timer: { value: 0, tags: [] },
      isPlayer: { value: true, tags: [] },
      appearance: { value: true, tags: [] },
      workingset: [],
      pending_invitation: {
        kind: { value: null, tags: [] },
        contact_seq: { value: null, tags: [] },
        inviter: { value: null, tags: [] },
        tool: { value: null, tags: [] },
        mode: { value: null, tags: [] },
        public_cids: { value: [], tags: [] },
        pre_wake_timer: { value: null, tags: [] },
        armed: { value: false, tags: [] },
      },
      attachtags: { value: [], tags: [] },
      has_tag: { value: ["C0", "营地"], tags: [] },
      base_atk: { value: 100, tags: [] },
      rage_active: { value: false, tags: [] },
      buffs: {
        berserk: {
          ref: "world.buff_defs.berserk",
          active_when: "owner.rage_active == true",
        },
      },
      total_atk: { value: 100, tags: [] },
      scan_atk: { value: 100, tags: [] },
    } as unknown as CharacterTree;

    const characters = new CharactersStore({ C0: charTree }, tpl.characterVars);
    const deps: VarWriteDeps = {
      template: tpl,
      registeredNames: new Set(),
      categories: {},
      progression: null,
    };
    const stores: VarWriteStores = { world, characters };

    const plan = buildRootDerivedPlan(tpl.character, characters.tree("C0"), true, world.world);
    const totalTarget = plan.find((t) => t.path === "total_atk")!;
    assert.equal(evalDerivedTarget(totalTarget, tpl.character, characters.tree("C0"), world.world), 100);

    // 激活狂暴条件 → 级联自动重算为 125
    const c1 = writeVars(
      stores,
      [{ path: "characters.C0.rage_active", op: "=", value: true }],
      "generic",
      deps,
    );
    assert.equal((characters.tree("C0")["total_atk"] as { value: number }).value, 125);
    assert.equal((characters.tree("C0")["scan_atk"] as { value: number }).value, 125);

    // 跌落条件 → 自动休眠回到 100
    const c2 = writeVars(
      stores,
      [{ path: "characters.C0.rage_active", op: "=", value: false }],
      "generic",
      deps,
    );
    assert.equal((characters.tree("C0")["total_atk"] as { value: number }).value, 100);
    assert.equal((characters.tree("C0")["scan_atk"] as { value: number }).value, 100);

    // 单独写入 .active_when 与 .ref，随后倒序回滚至初始态零漂移
    const c3 = writeVars(
      stores,
      [
        { path: "characters.C0.buffs.berserk.active_when", op: "=", value: "owner.base_atk >= 50" },
      ],
      "admin",
      deps,
    );
    assert.equal((characters.tree("C0")["total_atk"] as { value: number }).value, 125);

    revertAll(stores, [...c1, ...c2, ...c3]);
    assert.equal((characters.tree("C0")["rage_active"] as { value: boolean }).value, false);
    assert.equal((characters.tree("C0")["total_atk"] as { value: number }).value, 100);
    assert.equal(
      ((characters.tree("C0")["buffs"] as Record<string, Record<string, unknown>>)["berserk"]?.[
        "active_when"
      ]),
      "owner.rage_active == true",
    );
  });

  it("actionCatalog 与 assertActionUsable 支持 ref 展开、可见性过滤与执行期硬校验", () => {
    const rawTemplate = {
      ...ACTION_VARS_TEMPLATE_RAW,
      world: {
        children: {
          ...ACTION_VARS_TEMPLATE_RAW.world.children,
          action_templates: {
            map: {
              children: {
                id: "string",
                name: "string",
                description: "string",
                group: "boolean",
                inputs: { array: { children: { name: "string", path: "string" } } },
                stages: {
                  array: {
                    children: {
                      vars: { array: { children: { name: "string", expr: "string" } } },
                      ops: {
                        array: {
                          children: {
                            kind: "string",
                            path: "string",
                            op: "string",
                            expr: "string",
                          },
                        },
                      },
                    },
                  },
                },
                notice: "string",
              },
            },
          },
        },
      },
      character: {
        children: {
          ...ACTION_VARS_TEMPLATE_RAW.character.children,
          stats: { children: { HP: "number", ATKP: "number" } },
          actions: { array: { type: "action" } },
        },
      },
    };
    const template = parseVarsTemplate(rawTemplate);
    const registry = parseTagRegistry(buildTagRegistryRaw());

    const baseAction = buildActionElement({
      id: "heavy_strike",
      name: "重击",
      description: "强力打击",
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "10" }],
          ops: [
            {
              kind: "set",
              path: "characters.{target}.stats.HP",
              op: "-=",
              expr: "dmg",
            },
          ],
        },
      ],
      notice: "{actor} 重击了 {target}",
    });

    const world = new WorldStore({
      time: defaultWorldTimeInstance(),
      action_templates: {
        heavy_strike: baseAction,
      },
      actions: [
        {
          ref: "world.action_templates.heavy_strike",
          active_when: "owner.level.current >= 5",
        },
      ],
    });
    const sys = new SysStore(buildSysFile({ varsTemplate: rawTemplate, tagRegistry: registry }));
    const privateAction = buildActionElement({
      id: "secret_art",
      name: "秘技",
      description: "高阶秘技",
      group: false,
      inputs: [],
      stages: [
        {
          vars: [{ name: "dmg", expr: "20" }],
          ops: [
            {
              kind: "set",
              path: "characters.{target}.stats.HP",
              op: "-=",
              expr: "dmg",
            },
          ],
        },
      ],
      notice: "{actor} 发动秘技攻击 {target}",
    });
    const characters = CharactersStore.fromManifests(
      [
        buildManifest({
          id: "C0",
          isPlayer: true,
          level: { current: 2, upgraded: 2 },
          vars: {
            stats: { HP: 50, ATKP: 10 },
            actions: [{ ...privateAction, active_when: "owner.level.current >= 4" }],
          },
        }),
        buildManifest({
          id: "C1001",
          level: { current: 6, upgraded: 6 },
          vars: { stats: { HP: 50, ATKP: 10 }, actions: [] },
        }),
      ],
      0,
      template.characterVars,
    );
    const truth: TruthStores = {
      world,
      sys,
      characters,
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom({}),
      promptsStore: buildPromptsStore(),
    };

    // C0 等级为 2：公共 ref 动作与私有动作均未激活（目录不可见）
    const scopeC0 = readActionScope(truth, "C0");
    assert.deepEqual(scopeC0.list.map((e) => e.id), []);
    assert.equal(isActionVisibleTo(truth, "C0", scopeC0.publicCatalog.entries.get("heavy_strike")!, registry), true);

    const runtimeC0: ActionRuntime = {
      definitions: scopeC0.definitions,
      catalog: scopeC0.publicCatalog,
      privateNames: scopeC0.privateNames,
      registry,
      deps: {
        template,
        registeredNames: new Set(Object.keys(registry)),
        categories: {},
        progression: null,
      },
    };
    assert.throws(
      () =>
        assertActionUsable(truth, "C0", runtimeC0, {
          type: "action",
          action: "重击",
          targetIds: ["C1001"],
        }),
      /动作当前未激活/,
    );
    assert.throws(
      () =>
        assertActionUsable(truth, "C0", runtimeC0, {
          type: "action",
          action: "秘技",
          targetIds: ["C1001"],
        }),
      /动作当前未激活/,
    );

    // C1001 等级为 6：公共 ref 动作已激活且可执行
    const scopeC1001 = readActionScope(truth, "C1001");
    assert.deepEqual(scopeC1001.list.map((e) => e.id), ["heavy_strike"]);
    const runtimeC1001: ActionRuntime = {
      ...runtimeC0,
      definitions: scopeC1001.definitions,
      catalog: scopeC1001.publicCatalog,
      privateNames: scopeC1001.privateNames,
    };
    assert.doesNotThrow(() =>
      assertActionUsable(truth, "C1001", runtimeC1001, {
        type: "action",
        action: "重击",
        targetIds: ["C0"],
      }),
    );
  });

  it("数值路由：休眠数组/映射元素不激活其挂载的 intercept 路由，激活后生效", () => {
    const tpl = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          hp: "number",
          shield_on: "boolean",
          shields: {
            map: {
              children: {
                pool: {
                  valueType: "number",
                },
              },
            },
          },
          hp_routed: {
            valueType: "number",
            routing: [
              {
                mode: "intercept",
                direction: "decrease",
                target: "shields.barrier.pool",
                threshold: 0,
              },
            ],
          },
        },
      },
    });
    const world = new WorldStore(defaultWorldSystemInstance());
    const charTree = {
      cid: { value: "C0", tags: [] },
      name: { value: "测试者", tags: [] },
      reaction: { value: 0, tags: [] },
      level: { current: { value: 1, tags: [] }, upgraded: { value: 1, tags: [] } },
      bonus: { value: 0, tags: [] },
      omniscience: { value: 0, tags: [] },
      location: { name: { value: "营地", tags: [] } },
      initiative: { value: { value: null, tags: [] }, group: { value: null, tags: [] } },
      relations: [],
      long_term_memory: [],
      tools: [],
      acted: { value: false, tags: [] },
      action_used: { value: false, tags: [] },
      group: { value: 0, tags: [] },
      channel: { value: null, tags: [] },
      channel_role: { value: null, tags: [] },
      channel_methods: [],
      timer: { value: 0, tags: [] },
      isPlayer: { value: true, tags: [] },
      appearance: { value: true, tags: [] },
      workingset: [],
      pending_invitation: {
        kind: { value: null, tags: [] },
        contact_seq: { value: null, tags: [] },
        inviter: { value: null, tags: [] },
        tool: { value: null, tags: [] },
        mode: { value: null, tags: [] },
        public_cids: { value: [], tags: [] },
        pre_wake_timer: { value: null, tags: [] },
        armed: { value: false, tags: [] },
      },
      attachtags: { value: [], tags: [] },
      has_tag: { value: ["C0", "营地"], tags: [] },
      hp: { value: 100, tags: [] },
      shield_on: { value: false, tags: [] },
      shields: {
        barrier: {
          active_when: "owner.shield_on == true",
          pool: { value: 30, tags: [] },
        },
      },
      hp_routed: { value: 100, tags: [] },
    } as unknown as CharacterTree;
    const characters = new CharactersStore({ C0: charTree }, tpl.characterVars);
    const stores: VarWriteStores = { world, characters };
    const deps: VarWriteDeps = {
      template: tpl,
      registeredNames: new Set(),
      categories: {},
      progression: null,
    };

    // shield_on = false: 护盾元素休眠，hp_routed -= 20 直接扣 hp_routed，不消耗护盾
    writeVars(stores, [{ path: "characters.C0.hp_routed", op: "-=", value: 20 }], "generic", deps);
    assert.equal((characters.tree("C0")["hp_routed"] as { value: number }).value, 80);
    assert.equal(
      ((characters.tree("C0")["shields"] as Record<string, Record<string, { value: number }>>)["barrier"]!["pool"]!).value,
      30,
    );

    // shield_on = true: 护盾元素激活，hp_routed -= 20 由护盾吸收
    writeVars(
      stores,
      [
        { path: "characters.C0.shield_on", op: "=", value: true },
        { path: "characters.C0.hp_routed", op: "-=", value: 20 },
      ],
      "generic",
      deps,
    );
    assert.equal((characters.tree("C0")["hp_routed"] as { value: number }).value, 80);
    assert.equal(
      ((characters.tree("C0")["shields"] as Record<string, Record<string, { value: number }>>)["barrier"]!["pool"]!).value,
      10,
    );
  });
});
