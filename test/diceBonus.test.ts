import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatDiceExpr,
  normalizeDiceExpr,
  parseDiceExpr,
  rollDiceExpr,
  wrapDicePort,
  type DicePort,
  type RollRecord,
} from "../src/ports.js";
import { compileFormula } from "../src/shared/formula.js";
import { parseAbilitiesRegistry } from "../src/vars/abilities.js";
import { assertValidActiveWhen } from "../src/vars/activeWhen.js";
import {
  buildDerivedPlan,
  buildRootDerivedPlan,
  evalDerived,
  evalDerivedTarget,
  evalDiceSum,
} from "../src/vars/derived.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { normalizeInstance, readTerminal } from "../src/vars/tree.js";

function queueDice(values: number[]): { port: DicePort; calls: number[] } {
  const queue = [...values];
  const calls: number[] = [];
  const port: DicePort = (face: number) => {
    calls.push(face);
    const next = queue.shift();
    if (next === undefined) throw new Error("骰子队列耗尽");
    return next;
  };
  return { port, calls };
}

describe("受限骰子表达式 parse / format / normalize", () => {
  it("支持空串、纯空白、省略数量的 dM 与大小写 D", () => {
    assert.deepEqual(parseDiceExpr(""), { dice: [], constant: 0 });
    assert.deepEqual(parseDiceExpr("   \t\n  "), { dice: [], constant: 0 });
    assert.equal(formatDiceExpr({ dice: [], constant: 0 }), "");
    assert.deepEqual(parseDiceExpr("d6"), { dice: [{ face: 6, count: 1 }], constant: 0 });
    assert.deepEqual(parseDiceExpr("2D4"), { dice: [{ face: 4, count: 2 }], constant: 0 });
    assert.equal(normalizeDiceExpr("  +D8 - 0 + 1d4 "), "1d4+1d8");
  });

  it("按面数合并并升序排列，零项抵消，常数置尾", () => {
    const parsed = parseDiceExpr("1d6 + 2d4 + 3 - 1d6 + 1d4 - 1");
    assert.deepEqual(parsed, { dice: [{ face: 4, count: 3 }], constant: 2 });
    assert.equal(formatDiceExpr(parsed), "3d4+2");

    assert.equal(
      formatDiceExpr({
        dice: [
          { face: 6, count: 1 },
          { face: 4, count: 2 },
        ],
        constant: 3,
      }),
      "2d4+1d6+3",
    );

    assert.deepEqual(parseDiceExpr("1d4 + 1d4 - 2d4"), { dice: [], constant: 0 });
    assert.equal(normalizeDiceExpr(["1d4", "1d4", "-2d4"]), "");
    assert.equal(normalizeDiceExpr(["3", "-3"]), "");
    assert.equal(normalizeDiceExpr("3 - 1d6"), "-1d6+3");
    assert.equal(normalizeDiceExpr("-d6 - 2"), "-1d6-2");
    assert.equal(normalizeDiceExpr(["2d6+1", "1d4+2", "1d6-4"]), "1d4+3d6-1");
  });

  it("拒绝非法语法、浮点、括号、乘除、越界与尾运算符", () => {
    const badExprs = [
      "1.5d6",
      "1.5",
      "1d6+str",
      "(1d6)",
      "2*1d6",
      "1d6/2",
      "0d6",
      "2d0",
      "abc",
      "1d6+",
      "1d6-",
      "+",
      "-",
      "1d6 2d4",
      "1d6+-1d4",
      "1001d6",
      "1d10001",
      "1000001",
    ];
    for (const expr of badExprs) {
      assert.throws(() => parseDiceExpr(expr), (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes(expr), `错误信息应包含 "${expr}"，实为: ${err.message}`);
        return true;
      });
    }
  });
});

describe("rollDiceExpr 掷骰与追踪", () => {
  it("diceMultiplier 仅放大骰子数量，不放大常数", () => {
    const src0 = queueDice([]);
    const rec0: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(src0.port, rec0), "2d4+3", 0), 3);
    assert.deepEqual(src0.calls, []);
    assert.equal(rec0.length, 0);

    const src1 = queueDice([2, 3]);
    const rec1: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(src1.port, rec1), "2d4+3", 1), 8);
    assert.deepEqual(src1.calls, [4, 4]);
    assert.equal(rec1.length, 1);
    assert.deepEqual(rec1[0]!.rolls, [[2, 3]]);

    const src2 = queueDice([1, 2, 3, 4]);
    const rec2: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(src2.port, rec2), "2d4+3", 2), 13);
    assert.deepEqual(src2.calls, [4, 4, 4, 4]);
    assert.equal(rec2[0]!.dice, 4);

    const src3 = queueDice([1, 1, 1, 1, 1, 1]);
    assert.equal(rollDiceExpr(src3.port, "2d4+3", 3), 9);
    assert.deepEqual(src3.calls, [4, 4, 4, 4, 4, 4]);
  });

  it("空串不掷骰且不产生记录；多面骰按面数升序产生记录；负骰扣除", () => {
    const emptySrc = queueDice([]);
    const emptyRec: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(emptySrc.port, emptyRec), "", 2), 0);
    assert.equal(emptyRec.length, 0);

    const multiSrc = queueDice([2, 4, 5]);
    const multiRec: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(multiSrc.port, multiRec), "1d6+2d4", 1), 11);
    assert.deepEqual(multiSrc.calls, [4, 4, 6]);
    assert.equal(multiRec.length, 2);
    assert.equal(multiRec[0]!.face, 4);
    assert.equal(multiRec[0]!.dice, 2);
    assert.deepEqual(multiRec[0]!.rolls, [[2, 4]]);
    assert.equal(multiRec[1]!.face, 6);
    assert.equal(multiRec[1]!.dice, 1);
    assert.deepEqual(multiRec[1]!.rolls, [[5]]);

    const negSrc = queueDice([3]);
    const negRec: RollRecord[] = [];
    assert.equal(rollDiceExpr(wrapDicePort(negSrc.port, negRec), "10-1d4", 1), 7);
    assert.equal(negRec.length, 1);
    assert.equal(negRec[0]!.kept, 3);
  });

  it("非法倍率与超限总骰数抛明确错误", () => {
    const src = queueDice([]);
    assert.throws(() => rollDiceExpr(src.port, "1d6", -1), /diceMultiplier/);
    assert.throws(() => rollDiceExpr(src.port, "1d6", 1.5), /diceMultiplier/);
    assert.throws(() => rollDiceExpr(src.port, "1d6", Number.NaN), /diceMultiplier/);
    assert.throws(() => rollDiceExpr(src.port, "1d6", Number.POSITIVE_INFINITY), /diceMultiplier/);
    assert.throws(() => rollDiceExpr(src.port, "1000d6", 11), /上限/);
  });
});

describe("formula 引擎 roll_expr 内置函数", () => {
  it("静态标记 hasDice=true，并拒绝错误参数个数", () => {
    const oneArg = compileFormula("roll_expr(bonus)");
    assert.equal(oneArg.hasDice, true);
    assert.deepEqual(oneArg.variables, ["bonus"]);

    const twoArgs = compileFormula("roll_expr(bonus, mult)");
    assert.equal(twoArgs.hasDice, true);
    assert.deepEqual(twoArgs.variables, ["bonus", "mult"]);

    assert.throws(() => compileFormula("roll_expr()"), /1 到 2 个参数/);
    assert.throws(() => compileFormula("roll_expr('1d4', 2, 3)"), /1 到 2 个参数/);
  });

  it("求值支持 1/2 参、短路零消耗与运行时类型检查", () => {
    const f1 = compileFormula("roll_expr(bonus)");
    const s1 = queueDice([3, 4]);
    assert.equal(f1.evaluate({ bonus: "2d4+1" }, s1.port), 8);
    assert.deepEqual(s1.calls, [4, 4]);

    const f2 = compileFormula("roll_expr(bonus, mult)");
    const s2 = queueDice([2, 3, 4, 1]);
    assert.equal(f2.evaluate({ bonus: "2d4+1", mult: 2 }, s2.port), 11);

    const shortCircuit = compileFormula('if(0, roll_expr("1d6"), 0)');
    assert.equal(shortCircuit.hasDice, true);
    const scSrc = queueDice([]);
    const scRec: RollRecord[] = [];
    assert.equal(shortCircuit.evaluate({}, wrapDicePort(scSrc.port, scRec)), 0);
    assert.deepEqual(scSrc.calls, []);
    assert.equal(scRec.length, 0);

    assert.throws(() => f1.evaluate({ bonus: "1d4" }), /骰子端口/);
    assert.throws(() => f1.evaluate({ bonus: 123 }, s2.port), /string/);
    assert.throws(() => f2.evaluate({ bonus: "1d4", mult: "2" }, s2.port), /数值/);
    assert.throws(() => f2.evaluate({ bonus: "1d4", mult: -1 }, s2.port), /diceMultiplier/);
  });

  it("active_when 与从动公式均拒绝 roll_expr", () => {
    assert.throws(() => assertValidActiveWhen('roll_expr("1d4") > 1', "item"), /骰子/);
    assert.throws(
      () =>
        parseVarsTemplate({
          world: { children: {} },
          character: {
            children: {
              attachtags: "tag_object_list",
              has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
              bad: { valueType: "number", formula: { expr: 'roll_expr("1d4")' } },
            },
          },
        }),
      /骰子/,
    );
  });
});

describe("dice_sum 派生算子", () => {
  const baseCharacterBase = {
    attachtags: "tag_object_list",
    has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
  };

  it("支持直连 string / string_list 模式与归一化", () => {
    const template = parseVarsTemplate({
      world: { children: {} },
      character: {
        children: {
          ...baseCharacterBase,
          direct_one: "string",
          direct_list: "string_list",
          combined: {
            valueType: "string",
            formula: { op: "dice_sum", paths: ["direct_one", "direct_list"] },
          },
        },
      },
    });
    const inst = normalizeInstance(
      {
        attachtags: [],
        direct_one: "1d6",
        direct_list: ["2d4", "", "1d6+2"],
      },
      template.characterVars,
      "character",
    );
    const out = evalDerived(
      template.character.children["combined"] as Extract<typeof template.character.children[string], { kind: "terminal" }>,
      inst,
      { resolve: () => undefined, declRoot: template.character },
    );
    assert.equal(out, "2d4+2d6+2");
  });

  it("支持结构化条目、map 动态键匹配、abilities 过滤、include_unscoped、enabled/active_when 与 ref overlay", () => {
    const abilities = parseAbilitiesRegistry({
      abilities: {
        weapon_attack: { description: "武器攻击" },
        melee_attack: { description: "近战攻击" },
        spell_cast: { description: "施法" },
      },
    });
    const template = parseVarsTemplate(
      {
        world: {
          children: {
            catalog_items: {
              array: {
                children: {
                  id: "string",
                  bonus_dice: "string",
                  element: "string",
                  applies_to: "ability_list",
                },
              },
            },
          },
        },
        character: {
          children: {
            ...baseCharacterBase,
            rage_on: "boolean",
            equipment: {
              array: {
                children: {
                  id: "string",
                  enabled: "boolean",
                  bonus_dice: "string",
                  element: "string",
                  applies_to: "ability_list",
                },
              },
            },
            statuses: {
              array: {
                children: {
                  bonus_dice: "string",
                  element: "string",
                  applies_to: "ability_list",
                },
              },
            },
            bonus_by_elem: {
              map: {
                keys: ["fire", "acid", "cold"],
                children: {
                  expr: {
                    valueType: "string",
                    formula: {
                      op: "dice_sum",
                      paths: ["equipment[*]", "statuses[*]"],
                      dice_field: "bonus_dice",
                      ability_field: "applies_to",
                      filter_field: "element",
                    },
                  },
                },
              },
            },
            melee_fire_strict: {
              valueType: "string",
              formula: {
                op: "dice_sum",
                paths: ["equipment[*]", "statuses[*]"],
                dice_field: "bonus_dice",
                ability_field: "applies_to",
                abilities: ["melee_attack"],
                filter_field: "element",
                filter_value: "fire",
                include_unscoped: false,
              },
            },
          },
        },
      },
      undefined,
      abilities,
    );

    const worldInst = {
      catalog_items: [
        { id: "ref_blade", bonus_dice: "1d8", element: "fire", applies_to: ["melee_attack"] },
      ],
    };
    const charInst = normalizeInstance(
      {
        attachtags: [],
        rage_on: true,
        equipment: [
          {
            id: "flame_sword",
            enabled: true,
            bonus_dice: "1d4",
            element: "fire",
            applies_to: ["weapon_attack", "melee_attack"],
          },
          {
            id: "disabled_ring",
            enabled: false,
            bonus_dice: "5d6",
            element: "fire",
            applies_to: ["melee_attack"],
          },
          {
            id: "conditional_helm",
            enabled: true,
            active_when: "owner.rage_on == true",
            bonus_dice: "1d4",
            element: "acid",
            applies_to: ["weapon_attack"],
          },
          {
            id: "ref_item",
            ref: "world.catalog_items[id=ref_blade]",
            enabled: true,
          },
          {
            id: "spell_amulet",
            enabled: true,
            bonus_dice: "1d6",
            element: "fire",
            applies_to: ["spell_cast"],
          },
        ],
        statuses: [
          {
            id: "dipped_fire",
            bonus_dice: "1d4",
            element: "fire",
            applies_to: [],
          },
        ],
        bonus_by_elem: {
          fire: { expr: "" },
          acid: { expr: "" },
          cold: { expr: "" },
        },
      },
      template.characterVars,
      "character",
    );

    // 静态级联计划：map 动态键匹配，不含 actionAbilities，故聚合所有激活火伤（1d4+1d4+1d6+1d8 = 2d4+1d6+1d8）
    const targets = buildRootDerivedPlan(template.character, charInst, true, worldInst);
    const fireTarget = targets.find((t) => t.path === "bonus_by_elem.fire.expr");
    assert.ok(fireTarget);
    assert.equal(
      evalDerivedTarget(fireTarget, template.character, charInst, worldInst),
      "2d4+1d6+1d8",
    );
    const acidTarget = targets.find((t) => t.path === "bonus_by_elem.acid.expr");
    assert.ok(acidTarget);
    assert.equal(evalDerivedTarget(acidTarget, template.character, charInst, worldInst), "1d4");
    const coldTarget = targets.find((t) => t.path === "bonus_by_elem.cold.expr");
    assert.ok(coldTarget);
    assert.equal(evalDerivedTarget(coldTarget, template.character, charInst, worldInst), "");

    // include_unscoped=false + 固定 abilities=["melee_attack"]：排除 dipped_fire 与 spell_amulet，保留 flame_sword 与 ref_blade
    const strictTarget = targets.find((t) => t.path === "melee_fire_strict");
    assert.ok(strictTarget);
    assert.equal(
      evalDerivedTarget(strictTarget, template.character, charInst, worldInst),
      "1d4+1d8",
    );

    // active_when 变为 false 后 acid 自动归空
    (charInst as Record<string, unknown>)["rage_on"] = { value: false };
    assert.equal(evalDerivedTarget(acidTarget, template.character, charInst, worldInst), "");

    // evalDiceSum 动态 actionAbilities 过滤（交集匹配、不重复计入）
    const fireDecl = (
      (
        (template.character.children["bonus_by_elem"] as Extract<typeof template.character.children[string], { kind: "map" }>)
          .element.children["expr"] as Extract<typeof template.character.children[string], { kind: "terminal" }>
      ).formula as Extract<NonNullable<Extract<typeof template.character.children[string], { kind: "terminal" }>["formula"]>, { kind: "dice_sum" }>
    ).diceSum;
    assert.equal(
      evalDiceSum(
        fireDecl,
        charInst,
        template.character,
        { ownerRoot: charInst, worldRoot: worldInst },
        { mapKey: "fire", actionAbilities: ["weapon_attack", "melee_attack"] },
      ),
      "2d4+1d8",
    );
    assert.equal(
      evalDiceSum(
        fireDecl,
        charInst,
        template.character,
        { ownerRoot: charInst, worldRoot: worldInst },
        { mapKey: "fire", actionAbilities: [] },
      ),
      "1d4",
    );

    // 确认依赖计划注册了源路径
    const plan = buildDerivedPlan(template.character);
    assert.ok(plan.deps["bonus_by_elem.*.expr"]?.includes("equipment.*"));
    assert.ok(plan.deps["bonus_by_elem.*.expr"]?.includes("equipment.*.bonus_dice"));
    assert.equal(readTerminal(charInst, template.character, "rage_on"), false);
  });

  it("静态校验拒绝非法 dice_sum 声明", () => {
    const base = {
      attachtags: "tag_object_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      items: {
        array: {
          children: {
            dice: "string",
            count: "number",
            applies_to: "string_list",
          },
        },
      },
    };
    const makeTpl = (targetNode: unknown, abilities?: ReturnType<typeof parseAbilitiesRegistry>) =>
      parseVarsTemplate(
        { world: { children: {} }, character: { children: { ...base, out: targetNode } } },
        undefined,
        abilities,
      );

    // 非 string 末端
    assert.throws(
      () => makeTpl({ valueType: "number", formula: { op: "dice_sum", paths: ["items[*].dice"] } }),
      /string 末端/,
    );
    // filter_value 无 filter_field
    assert.throws(
      () =>
        makeTpl({
          valueType: "string",
          formula: { op: "dice_sum", paths: ["items[*]"], dice_field: "dice", filter_value: "fire" },
        }),
      /filter_value/,
    );
    // 省略 filter_value 但在 map 外
    assert.throws(
      () =>
        makeTpl({
          valueType: "string",
          formula: { op: "dice_sum", paths: ["items[*]"], dice_field: "dice", filter_field: "dice" },
        }),
      /map 元素结构内/,
    );
    // 路径带 world. / characters. 前缀
    assert.throws(
      () => makeTpl({ valueType: "string", formula: { op: "dice_sum", paths: ["world.foo"] } }),
      /同根相对路径/,
    );
    // dice_field 含通配
    assert.throws(
      () =>
        makeTpl({
          valueType: "string",
          formula: { op: "dice_sum", paths: ["items[*]"], dice_field: "*.dice" },
        }),
      /通配/,
    );
    // dice_field 指向非 string/string_list
    assert.throws(
      () =>
        makeTpl({
          valueType: "string",
          formula: { op: "dice_sum", paths: ["items[*]"], dice_field: "count" },
        }),
      /dice_field/,
    );
    // dice_field 存在但路径是数组节点而非 [*] 元素容器
    assert.throws(
      () =>
        makeTpl({
          valueType: "string",
          formula: { op: "dice_sum", paths: ["items"], dice_field: "dice" },
        }),
      /容器声明/,
    );
    // 未注册能力
    const reg = parseAbilitiesRegistry({ abilities: { melee_attack: {} } });
    assert.throws(
      () =>
        makeTpl(
          {
            valueType: "string",
            formula: {
              op: "dice_sum",
              paths: ["items[*]"],
              dice_field: "dice",
              ability_field: "applies_to",
              abilities: ["unknown_ab"],
            },
          },
          reg,
        ),
      /未注册的能力/,
    );
  });
});
