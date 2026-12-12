import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharactersStore, type CharacterTree } from "../src/truth/charactersStore.js";
import type { VarChange } from "../src/truth/varChanges.js";
import { applyVarDeltas, writeVars, type VarWriteDeps, type VarWriteStores } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import {
  normalizeValueRouteRule,
  planRoutedNumericWrites,
  validateRoutingGraph,
  validateValueRouteRule,
  type ValueRouteRule,
} from "../src/vars/routing.js";
import { defaultWorldSystemInstance } from "../src/vars/systemWorld.js";
import { parseVarsTemplate, type TerminalDecl, type VarsTemplate } from "../src/vars/template.js";
import { readTerminal } from "../src/vars/tree.js";

// ---------------------------------------------------------------------------
// 测试基建（严格零 IO）
// ---------------------------------------------------------------------------

const BASE_CHAR_HEADER = {
  attachtags: "string_list",
  has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
};

function makeTemplate(overrides: { world?: unknown; character?: unknown; types?: unknown }): VarsTemplate {
  return parseVarsTemplate({
    world: overrides.world ?? { children: {} },
    character: overrides.character ?? { children: { ...BASE_CHAR_HEADER } },
    ...(overrides.types !== undefined ? { types: overrides.types } : {}),
  });
}

function makeStores(
  template: VarsTemplate,
  worldData: Record<string, unknown>,
  charTrees: Record<string, Record<string, unknown>> = {},
): {
  stores: VarWriteStores;
  world: WorldStore;
  characters: CharactersStore;
  deps: VarWriteDeps;
} {
  const world = new WorldStore({ ...defaultWorldSystemInstance(), ...worldData });
  const normalizedChars: Record<string, CharacterTree> = {};
  for (const [cid, tree] of Object.entries(charTrees)) {
    normalizedChars[cid] = {
      attachtags: { value: [], tags: [] },
      has_tag: { value: [], tags: [] },
      ...tree,
    } as CharacterTree;
  }
  const characters = new CharactersStore(normalizedChars, template.characterVars);
  const deps: VarWriteDeps = {
    template,
    registeredNames: new Set(["护盾", "受伤"]),
    categories: {},
    progression: null,
  };
  return { stores: { world, characters }, world, characters, deps };
}

function revertAll(stores: VarWriteStores, changes: readonly VarChange[]): void {
  for (const change of [...changes].reverse()) {
    if (change.path.startsWith("world.")) stores.world!.revertChange(change);
    else if (change.path.startsWith("characters.")) stores.characters!.revertChange(change);
  }
}

// ---------------------------------------------------------------------------
// 一、模板声明与校验
// ---------------------------------------------------------------------------

describe("数值路由模板声明与静态校验", () => {
  it("合法路由声明正确编译并保留缺省值（ratio=1, priority=0）", () => {
    const tpl = makeTemplate({
      world: {
        children: {
          limit: "number",
          max_limit: { valueType: "number", formula: { expr: "limit * 2", binds: { limit: "limit" } } },
          heat: {
            valueType: "number",
            routing: [
              { mode: "overflow", direction: "increase", target: "damage", threshold: "max_limit", ratio: -0.5, priority: 5 },
            ],
          },
          damage: "number",
        },
      },
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          hp: {
            valueType: "number",
            routing: [
              { mode: "intercept", direction: "decrease", target: "shield", threshold: 0 },
              { mode: "overflow", direction: "increase", target: "overheal", threshold: "time.clock" },
            ],
          },
          shield: "number",
          overheal: "number",
        },
      },
    });
    const hpDecl = tpl.resolve("character", "hp") as TerminalDecl;
    assert.equal(hpDecl.routing?.length, 2);
    assert.deepEqual(hpDecl.routing?.[0], {
      mode: "intercept",
      direction: "decrease",
      target: "shield",
      threshold: 0,
      ratio: 1,
      priority: 0,
    });
    assert.equal(hpDecl.routing?.[1]?.threshold, "time.clock");

    const heatDecl = tpl.resolve("world", "heat") as TerminalDecl;
    assert.equal(heatDecl.routing?.[0]?.ratio, -0.5);
    assert.equal(heatDecl.routing?.[0]?.priority, 5);
  });

  it("types 与内联数组/映射元素结构按元素根解析路由，且 time 只读投影清除 routing", () => {
    const tpl = makeTemplate({
      world: {
        children: {
          time: {
            children: {
              charge: {
                valueType: "number",
                routing: [{ mode: "overflow", direction: "increase", target: "pool", threshold: 10 }],
              },
            },
          },
          pool: "number",
        },
      },
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          units: { array: { type: "unit" } },
          slots: {
            map: {
              children: {
                hp: {
                  valueType: "number",
                  routing: [{ mode: "intercept", direction: "decrease", target: "barrier", threshold: 0 }],
                },
                barrier: "number",
              },
            },
          },
        },
      },
      types: {
        unit: {
          children: {
            hp: {
              valueType: "number",
              routing: [{ mode: "intercept", direction: "decrease", target: "armor", threshold: 0 }],
            },
            armor: "number",
          },
        },
      },
    });
    const unitHp = tpl.resolve("character", "units[0].hp") as TerminalDecl;
    assert.equal(unitHp.routing?.[0]?.target, "armor");
    const slotHp = tpl.resolve("character", "slots.head.hp") as TerminalDecl;
    assert.equal(slotHp.routing?.[0]?.target, "barrier");

    const worldCharge = tpl.resolve("world", "time.charge") as TerminalDecl;
    assert.equal(worldCharge.routing?.length, 1);
    const projectedCharge = tpl.resolve("character", "time.charge") as TerminalDecl;
    assert.equal(projectedCharge.projectionOnly, true);
    assert.equal(projectedCharge.routing, undefined);
  });

  it("非 number 末端与从动末端挂路由均拒装", () => {
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              label: {
                valueType: "string",
                routing: [{ mode: "intercept", direction: "decrease", target: "x", threshold: 0 }],
              },
              x: "number",
            },
          },
        }),
      /number 末端/,
    );
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              base: "number",
              derived: {
                valueType: "number",
                formula: { expr: "base", binds: { base: "base" } },
                routing: [{ mode: "overflow", direction: "increase", target: "sink", threshold: 10 }],
              },
              sink: "number",
            },
          },
        }),
      /非从动/,
    );
  });

  it("target 非法情形一律拒装（不存在/非 number/从动/只读投影/系统末端/通配/跨根/自引用）", () => {
    const expectReject = (target: string, extraWorld: Record<string, unknown> = {}, extraChar?: Record<string, unknown>) => {
      assert.throws(() =>
        makeTemplate({
          world: {
            children: {
              hp: {
                valueType: "number",
                routing: [{ mode: "intercept", direction: "decrease", target, threshold: 0 }],
              },
              derived_num: { valueType: "number", formula: { expr: "1" } },
              text: "string",
              arr: { array: { children: { sub: "number" } } },
              ...extraWorld,
            },
          },
          ...(extraChar !== undefined ? { character: { children: { ...BASE_CHAR_HEADER, ...extraChar } } } : {}),
        }),
      );
    };
    expectReject("missing");
    expectReject("text");
    expectReject("derived_num");
    expectReject("time.clock");
    expectReject("arr[*].sub");
    expectReject("world.derived_num");
    expectReject("hp");

    assert.throws(
      () =>
        makeTemplate({
          character: {
            children: {
              ...BASE_CHAR_HEADER,
              hp: {
                valueType: "number",
                routing: [{ mode: "intercept", direction: "decrease", target: "time.clock", threshold: 0 }],
              },
            },
          },
        }),
      /只读投影/,
    );

    assert.throws(
      () =>
        makeTemplate({
          character: {
            children: {
              ...BASE_CHAR_HEADER,
              hp: {
                valueType: "number",
                routing: [{ mode: "intercept", direction: "decrease", target: "group", threshold: 0 }],
              },
            },
          },
        }),
      /系统末端/,
    );
  });

  it("threshold 为字符串路径时检验同作用域、无通配且解析为 number 末端", () => {
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              hp: {
                valueType: "number",
                routing: [{ mode: "overflow", direction: "increase", target: "sink", threshold: "label" }],
              },
              sink: "number",
              label: "string",
            },
          },
        }),
      /number 末端/,
    );
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              hp: {
                valueType: "number",
                routing: [{ mode: "overflow", direction: "increase", target: "sink", threshold: "items[*].cap" }],
              },
              sink: "number",
              items: { array: { children: { cap: "number" } } },
            },
          },
        }),
      /通配/,
    );
  });

  it("静态成环检测拒装（含两节点互指、三节点环、元素内成环）", () => {
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              a: { valueType: "number", routing: [{ mode: "overflow", direction: "increase", target: "b", threshold: 10 }] },
              b: { valueType: "number", routing: [{ mode: "overflow", direction: "increase", target: "a", threshold: 10 }] },
            },
          },
        }),
      /静态环路.*a -> b -> a/,
    );
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              a: { valueType: "number", routing: [{ mode: "intercept", direction: "decrease", target: "b", threshold: 0 }] },
              b: { valueType: "number", routing: [{ mode: "overflow", direction: "decrease", target: "c", threshold: 0 }] },
              c: { valueType: "number", routing: [{ mode: "intercept", direction: "decrease", target: "a", threshold: 0 }] },
            },
          },
        }),
      /静态环路/,
    );
    assert.throws(
      () =>
        makeTemplate({
          world: {
            children: {
              items: {
                array: {
                  children: {
                    x: { valueType: "number", routing: [{ mode: "overflow", direction: "increase", target: "y", threshold: 5 }] },
                    y: { valueType: "number", routing: [{ mode: "overflow", direction: "increase", target: "x", threshold: 5 }] },
                  },
                },
              },
            },
          },
        }),
      /静态环路/,
    );
  });

  it("ratio 合法性校验（intercept > 0, overflow !== 0）与直接校验函数", () => {
    assert.throws(
      () => normalizeValueRouteRule({ mode: "intercept", direction: "decrease", target: "s", threshold: 0, ratio: 0 }, "hp"),
      /大于 0/,
    );
    assert.throws(
      () => normalizeValueRouteRule({ mode: "intercept", direction: "decrease", target: "s", threshold: 0, ratio: -1 }, "hp"),
      /大于 0/,
    );
    assert.throws(
      () => normalizeValueRouteRule({ mode: "overflow", direction: "increase", target: "s", threshold: 10, ratio: 0 }, "hp"),
      /不能为 0/,
    );
    const negOverflow = normalizeValueRouteRule(
      { mode: "overflow", direction: "increase", target: "s", threshold: 10, ratio: -2 },
      "hp",
    );
    assert.equal(negOverflow.ratio, -2);

    const rootDecl = makeTemplate({ world: { children: { hp: "number", shield: "number" } } }).world;
    const validated = validateValueRouteRule(
      { mode: "intercept", direction: "decrease", target: "shield", threshold: 0 },
      rootDecl.children["hp"]!,
      "hp",
      rootDecl,
    );
    assert.equal(validated.priority, 0);
    assert.throws(() =>
      validateRoutingGraph([
        { sourcePath: "hp", rules: [validated] },
        { sourcePath: "shield", rules: [{ ...validated, target: "hp" }] },
      ]),
      /静态环路/,
    );
  });
});

// ---------------------------------------------------------------------------
// 二、planRoutedNumericWrites 纯单测
// ---------------------------------------------------------------------------

describe("planRoutedNumericWrites 确定性分流求解器", () => {
  const rule = (partial: Partial<ValueRouteRule> & Pick<ValueRouteRule, "mode" | "direction" | "target" | "threshold">): ValueRouteRule => ({
    ratio: 1,
    priority: 0,
    ...partial,
  });

  const runPlan = (
    state: Record<string, number | undefined>,
    rules: Record<string, ValueRouteRule[]>,
    sourcePath: string,
    delta: number,
    maxDepth?: number,
  ) =>
    planRoutedNumericWrites({
      sourcePath,
      delta,
      readNumber: (p) => state[p],
      rulesFor: (p) => rules[p] ?? [],
      ...(maxDepth !== undefined ? { maxDepth } : {}),
    });

  it("护盾全吸收、部分吸收与空盾直穿", () => {
    const rules = {
      hp: [rule({ mode: "intercept", direction: "decrease", target: "shield", threshold: 0 })],
    };
    assert.deepEqual(runPlan({ hp: 100, shield: 50 }, rules, "hp", -30), [
      { path: "shield", before: 50, after: 20, delta: -30 },
    ]);
    assert.deepEqual(runPlan({ hp: 100, shield: 20 }, rules, "hp", -35), [
      { path: "shield", before: 20, after: 0, delta: -20 },
      { path: "hp", before: 100, after: 85, delta: -15 },
    ]);
    assert.deepEqual(runPlan({ hp: 100, shield: 0 }, rules, "hp", -35), [
      { path: "hp", before: 100, after: 65, delta: -35 },
    ]);
  });

  it("多盾按 priority 降序稳定排序吸收，并跳过未物化目标", () => {
    const rules = {
      hp: [
        rule({ mode: "intercept", direction: "decrease", target: "missing_shield", threshold: 0, priority: 100 }),
        rule({ mode: "intercept", direction: "decrease", target: "inner", threshold: 0, priority: 5 }),
        rule({ mode: "intercept", direction: "decrease", target: "outer", threshold: 0, priority: 10 }),
        rule({ mode: "intercept", direction: "decrease", target: "reserve", threshold: 0, priority: 5 }),
      ],
    };
    const writes = runPlan({ hp: 100, outer: 10, inner: 15, reserve: 20 }, rules, "hp", -35);
    assert.deepEqual(writes, [
      { path: "outer", before: 10, after: 0, delta: -10 },
      { path: "inner", before: 15, after: 0, delta: -15 },
      { path: "reserve", before: 20, after: 10, delta: -10 },
    ]);
  });

  it("intercept 支持 ratio 换算与正向增量拦截", () => {
    const decRules = {
      hp: [rule({ mode: "intercept", direction: "decrease", target: "mana", threshold: 0, ratio: 0.5 })],
    };
    // -20 生命：按 ratio 0.5 消耗 10 法力，完全抵消
    assert.deepEqual(runPlan({ hp: 100, mana: 30 }, decRules, "hp", -20), [
      { path: "mana", before: 30, after: 20, delta: -10 },
    ]);
    // 只有 6 法力：只能吸收 6 / 0.5 = 12 伤害，余 8 扣生命
    assert.deepEqual(runPlan({ hp: 100, mana: 6 }, decRules, "hp", -20), [
      { path: "mana", before: 6, after: 0, delta: -6 },
      { path: "hp", before: 100, after: 92, delta: -8 },
    ]);

    const incRules = {
      gold: [rule({ mode: "intercept", direction: "increase", target: "tax_box", threshold: 50, ratio: 1 })],
    };
    assert.deepEqual(runPlan({ gold: 10, tax_box: 35 }, incRules, "gold", 25), [
      { path: "tax_box", before: 35, after: 50, delta: 15 },
      { path: "gold", before: 10, after: 20, delta: 10 },
    ]);
  });

  it("overflow 上限溢出、动态路径阈值、负 ratio 超载反噬与下限溢出", () => {
    const overRules = {
      hp: [rule({ mode: "overflow", direction: "increase", target: "overheal", threshold: "max_hp", ratio: 0.5 })],
    };
    assert.deepEqual(runPlan({ hp: 90, max_hp: 100, overheal: 0 }, overRules, "hp", 30), [
      { path: "hp", before: 90, after: 100, delta: 10 },
      { path: "overheal", before: 0, after: 10, delta: 10 },
    ]);

    const backlashRules = {
      heat: [rule({ mode: "overflow", direction: "increase", target: "hp", threshold: 100, ratio: -0.5 })],
    };
    assert.deepEqual(runPlan({ heat: 80, hp: 100 }, backlashRules, "heat", 50), [
      { path: "heat", before: 80, after: 100, delta: 20 },
      { path: "hp", before: 100, after: 85, delta: -15 },
    ]);

    const floorRules = {
      stamina: [rule({ mode: "overflow", direction: "decrease", target: "hp", threshold: 0, ratio: 1 })],
    };
    assert.deepEqual(runPlan({ stamina: 10, hp: 50 }, floorRules, "stamina", -25), [
      { path: "stamina", before: 10, after: 0, delta: -10 },
      { path: "hp", before: 50, after: 35, delta: -15 },
    ]);
  });

  it("intercept + overflow 串联、多级代理递归与同一路径合并", () => {
    const rules = {
      hp: [
        rule({ mode: "intercept", direction: "decrease", target: "shield", threshold: 0 }),
        rule({ mode: "overflow", direction: "decrease", target: "wound", threshold: 0, ratio: -1 }),
      ],
      shield: [rule({ mode: "intercept", direction: "decrease", target: "barrier", threshold: 0 })],
    };
    // 受到 60 伤害：hp 向 shield 拦截 20（shield 内再由 barrier 吸 15、shield 自担 5），余 -40 落 hp（10->0）并溢出 30 转入 wound
    assert.deepEqual(runPlan({ hp: 10, shield: 20, barrier: 15, wound: 0 }, rules, "hp", -60), [
      { path: "barrier", before: 15, after: 0, delta: -15 },
      { path: "shield", before: 20, after: 15, delta: -5 },
      { path: "hp", before: 10, after: 0, delta: -10 },
      { path: "wound", before: 0, after: 30, delta: 30 },
    ]);

    // 菱形 DAG（非环）合法且合并最终净变化（shield -> pool 与 barrier -> pool，总变化合并为一条）
    const diamond = {
      a: [
        rule({ mode: "overflow", direction: "increase", target: "b", threshold: 10, priority: 10 }),
        rule({ mode: "overflow", direction: "increase", target: "c", threshold: 20, priority: 5 }),
      ],
      b: [rule({ mode: "overflow", direction: "increase", target: "d", threshold: 0 })],
      c: [rule({ mode: "overflow", direction: "increase", target: "d", threshold: 0 })],
    };
    // a=0 -> +25: rule1(thresh 10) -> allowed 10, fwd b +15 -> d +15; rule2(thresh 20) -> no overflow
    assert.deepEqual(runPlan({ a: 0, b: 0, c: 0, d: 0 }, diamond, "a", 25), [
      { path: "a", before: 0, after: 10, delta: 10 },
      { path: "d", before: 0, after: 15, delta: 15 },
    ]);
  });

  it("净变化为 0 的路径跳过，运行期动态环路与超深度均报错", () => {
    const cancelRules = {
      a: [rule({ mode: "overflow", direction: "increase", target: "b", threshold: 10 })],
      b: [rule({ mode: "overflow", direction: "increase", target: "c", threshold: 10 })],
    };
    // a=10 溢出 5 -> b=10 溢出 5 -> c=0 -> c=+5（a 和 b 净变化为 0，均跳过）
    assert.deepEqual(runPlan({ a: 10, b: 10, c: 0 }, cancelRules, "a", 5), [
      { path: "c", before: 0, after: 5, delta: 5 },
    ]);

    const cycleRules = {
      a: [rule({ mode: "overflow", direction: "increase", target: "b", threshold: 0 })],
      b: [rule({ mode: "overflow", direction: "increase", target: "a", threshold: 0 })],
    };
    assert.throws(() => runPlan({ a: 10, b: 10 }, cycleRules, "a", 5), /运行期成环：a -> b -> a/);

    const chainRules = {
      n0: [rule({ mode: "overflow", direction: "increase", target: "n1", threshold: 0 })],
      n1: [rule({ mode: "overflow", direction: "increase", target: "n2", threshold: 0 })],
      n2: [rule({ mode: "overflow", direction: "increase", target: "n3", threshold: 0 })],
    };
    assert.throws(() => runPlan({ n0: 0, n1: 0, n2: 0, n3: 0 }, chainRules, "n0", 5, 2), /最大递归深度/);
  });
});

// ---------------------------------------------------------------------------
// 三、writeVars / applyVarDeltas 集成单测
// ---------------------------------------------------------------------------

describe("writeVars / applyVarDeltas 数值路由集成", () => {
  const INTEGRATED_TPL = makeTemplate({
    world: {
      children: {
        danger: {
          valueType: "number",
          routing: [{ mode: "overflow", direction: "increase", target: "crisis", threshold: 100 }],
        },
        crisis: "number",
        alert: {
          valueType: "string",
          formula: { expr: "if(crisis >= 10, 'red', 'green')", binds: { crisis: "crisis" } },
        },
      },
    },
    character: {
      children: {
        ...BASE_CHAR_HEADER,
        max_hp: "number",
        hp: {
          valueType: "number",
          routing: [
            { mode: "intercept", direction: "decrease", target: "shield", threshold: 0, priority: 10 },
            { mode: "overflow", direction: "increase", target: "overheal", threshold: "max_hp", priority: 5 },
          ],
        },
        shield: "number",
        overheal: "number",
        hp_pct: {
          valueType: "number",
          formula: { expr: "hp / max_hp", binds: { hp: "hp", max_hp: "max_hp" } },
        },
        time_gated: {
          valueType: "number",
          routing: [{ mode: "overflow", direction: "increase", target: "overheal", threshold: "time.clock" }],
        },
        items: {
          array: {
            children: {
              hp: {
                valueType: "number",
                routing: [{ mode: "intercept", direction: "decrease", target: "shield", threshold: 0 }],
              },
              shield: "number",
              broken: {
                valueType: "boolean",
                formula: { expr: "hp <= 0", binds: { hp: "hp" } },
              },
            },
          },
        },
        slots: {
          map: {
            children: {
              hp: {
                valueType: "number",
                routing: [{ mode: "intercept", direction: "decrease", target: "barrier", threshold: 0 }],
              },
              barrier: "number",
            },
          },
        },
      },
    },
  });

  it("world 与 character 根均支持 -= / += / = 触发路由与级联重算，且保留既有 tags/formula", () => {
    const { stores, world, characters, deps } = makeStores(
      INTEGRATED_TPL,
      {
        danger: { value: 90, tags: [{ name: "护盾", level: 2 }] },
        crisis: { value: 0, tags: [] },
        alert: { value: "green", tags: [] },
      },
      {
        C1: {
          max_hp: { value: 100, tags: [] },
          hp: { value: 80, tags: [{ name: "受伤", level: 1 }] },
          shield: { value: 30, tags: [{ name: "护盾", level: 3 }] },
          overheal: { value: 0, tags: [] },
          hp_pct: { value: 0.8, tags: [] },
        },
      },
    );

    // world 溢出 + 级联 alert
    const wChanges = applyVarDeltas(stores, [{ path: "world.danger", op: "+=", value: 25 }], deps);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "danger"), 100);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "crisis"), 15);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "alert"), "red");
    assert.deepEqual(readTerminal(world.world, INTEGRATED_TPL.world, "danger.tags"), [{ name: "护盾", level: 2 }]);
    assert.ok(wChanges.length >= 3);

    // character -= 护盾部分吸收 + hp 扣减 + hp_pct 级联
    const cChanges = applyVarDeltas(stores, [{ path: "characters.C1.hp", op: "-=", value: 50 }], deps);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "shield"), 0);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp"), 60);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp_pct"), 0.6);
    assert.deepEqual(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "shield.tags"), [{ name: "护盾", level: 3 }]);
    assert.deepEqual(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp.tags"), [{ name: "受伤", level: 1 }]);

    // character = 净变化触发上限溢出（从 60 设到 115 => delta +55 => 落 100，overheal +15）
    const eqChanges = writeVars(stores, [{ path: "characters.C1.hp", op: "=", value: 115 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp"), 100);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "overheal"), 15);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp_pct"), 1);

    // 回溯复原：先回溯 eqChanges 再回溯 cChanges 与 wChanges
    revertAll(stores, eqChanges);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp"), 60);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "overheal"), 0);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp_pct"), 0.6);

    revertAll(stores, cChanges);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "shield"), 30);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp"), 80);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "hp_pct"), 0.8);

    revertAll(stores, wChanges);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "danger"), 90);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "crisis"), 0);
    assert.equal(readTerminal(world.world, INTEGRATED_TPL.world, "alert"), "green");
  });

  it("首次初始化 = 不触发路由；admin 与 program 通道绝不触发路由", () => {
    const tpl = makeTemplate({
      character: {
        children: {
          ...BASE_CHAR_HEADER,
          hp: {
            valueType: "number",
            routing: [{ mode: "intercept", direction: "decrease", target: "shield", threshold: 0 }],
          },
          shield: "number",
        },
      },
    });
    const { stores, characters, deps } = makeStores(tpl, {}, { C1: { shield: { value: 20, tags: [] } } });

    // 首次初始化 hp = 100（原值不存在）
    writeVars(stores, [{ path: "characters.C1.hp", op: "=", value: 100 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "hp"), 100);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "shield"), 20);

    // admin 通道精确直写，不经过护盾
    writeVars(stores, [{ path: "characters.C1.hp", op: "-=", value: 10 }], "admin", deps);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "hp"), 90);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "shield"), 20);

    // program 通道精确直写，不经过护盾
    writeVars(stores, [{ path: "characters.C1.hp", op: "-=", value: 10 }], "program", deps);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "hp"), 80);
    assert.equal(readTerminal(characters.tree("C1"), tpl.character, "shield"), 20);
  });

  it("数组与映射元素内静态路由自动补齐元素前缀，元素间互不串扰", () => {
    const { stores, characters, deps } = makeStores(
      INTEGRATED_TPL,
      {},
      {
        C1: {
          items: [
            { hp: { value: 50, tags: [] }, shield: { value: 15, tags: [] }, broken: { value: false, tags: [] } },
            { hp: { value: 40, tags: [] }, shield: { value: 99, tags: [] }, broken: { value: false, tags: [] } },
          ],
          slots: {
            main: { hp: { value: 30, tags: [] }, barrier: { value: 10, tags: [] } },
            off: { hp: { value: 30, tags: [] }, barrier: { value: 50, tags: [] } },
          },
        },
      },
    );

    const arrChanges = writeVars(stores, [{ path: "characters.C1.items[0].hp", op: "-=", value: 65 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].shield"), 0);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].hp"), 0);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].broken"), true);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[1].shield"), 99);

    writeVars(stores, [{ path: "characters.C1.slots.main.hp", op: "-=", value: 15 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "slots.main.barrier"), 0);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "slots.main.hp"), 25);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "slots.off.barrier"), 50);

    revertAll(stores, arrChanges);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].shield"), 15);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].hp"), 50);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "items[0].broken"), false);
  });

  it("dynamicRoutes 注入、只读 time.clock 阈值投影、以及目标权限拒写原子回滚", () => {
    const { stores, characters, deps } = makeStores(
      INTEGRATED_TPL,
      { time: { clock: { value: 20, tags: [] } } },
      {
        C1: {
          max_hp: { value: 100, tags: [] },
          hp: { value: 100, tags: [] },
          shield: { value: 0, tags: [] },
          overheal: { value: 0, tags: [] },
          time_gated: { value: 15, tags: [] },
        },
        C2: {
          max_hp: { value: 100, tags: [] },
          hp: { value: 100, tags: [] },
          shield: { value: 40, tags: [] },
          overheal: { value: 0, tags: [] },
          hp_pct: { value: 1, tags: [] },
        },
      },
    );

    // 角色根 threshold 读 world.time.clock (20)：15 + 12 = 27 => time_gated=20, overheal=+7
    writeVars(stores, [{ path: "characters.C1.time_gated", op: "+=", value: 12 }], "generic", deps);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "time_gated"), 20);
    assert.equal(readTerminal(characters.tree("C1"), INTEGRATED_TPL.character, "overheal"), 7);

    // dynamicRoutes 按角色注入额外护盾拦截：C2 的 hp 转向 overheal（或临时护盾）
    const dynDeps: VarWriteDeps = {
      ...deps,
      dynamicRoutes: (root, relPath): readonly ValueRouteRule[] => {
        if (root.kind === "character" && root.cid === "C2" && relPath === "overheal") {
          return [{ mode: "intercept", direction: "decrease", target: "shield", threshold: 0, ratio: 1, priority: 1 }];
        }
        return [];
      },
    };
    writeVars(stores, [{ path: "characters.C2.overheal", op: "-=", value: 15 }], "generic", dynDeps);
    assert.equal(readTerminal(characters.tree("C2"), INTEGRATED_TPL.character, "shield"), 25);
    assert.equal(readTerminal(characters.tree("C2"), INTEGRATED_TPL.character, "overheal"), 0);

    // dynamicRoutes 试图写入从动目标 hp_pct（或只读/仅程序字段）时整体拒绝，不落部分写
    const badDynDeps: VarWriteDeps = {
      ...deps,
      dynamicRoutes: (_root, relPath): readonly ValueRouteRule[] => {
        if (relPath === "hp") {
          return [{ mode: "overflow", direction: "increase", target: "hp_pct", threshold: 100, ratio: 1, priority: 20 }];
        }
        return [];
      },
    };
    assert.throws(
      () => writeVars(stores, [{ path: "characters.C2.hp", op: "+=", value: 10 }], "generic", badDynDeps),
      /从动末端拒写/,
    );
    assert.equal(readTerminal(characters.tree("C2"), INTEGRATED_TPL.character, "hp"), 100);
  });
});
