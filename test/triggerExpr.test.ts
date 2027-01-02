import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_QUANTIFIER_DEPTH,
  collectEqualityJoins,
  compileTriggerExpr,
  compileTriggerTemplate,
  evaluateKeyPath,
  formatTriggerValue,
  type TriggerEvalScope,
} from "../src/vars/triggerExpr.js";

const sh = (value: unknown) => ({ value, tags: [] as never[] });

function buildRoots() {
  const C0 = {
    cid: sh("C0"),
    name: sh("林雾"),
    alive: sh(true),
    level: { current: sh(2), upgraded: sh(1) },
    inventory: [
      { name: sh("药草"), count: sh(3) },
      { name: sh("铁剑"), count: sh(1) },
    ],
    has_tag: sh(["常识", "角色感知"]),
    has_abilities: sh(["火球", "辨识"]),
  };
  const quest = {
    id: sh("q1"),
    target_items: [
      { name: sh("药草"), counts: sh(2) },
      { name: sh("铁剑"), counts: sh(1) },
    ],
  };
  const world = {
    flag: sh(true),
    count: sh(4),
    defs: {
      sword: { name: sh("铁剑"), power: sh(5) },
    },
    items: {
      sword: { ref: "defs.sword", power: sh(9) },
    },
    quests: [quest],
    list: [
      { active_when: "world.flag == true", name: sh("可用") },
      { active_when: "world.flag == false", name: sh("不可用") },
    ],
    gated: { active_when: "world.flag == false", name: sh("暗门") },
  };
  const sys = { cycles_since_gm: sh(1), gm_trigger: sh(false) };
  const scope: TriggerEvalScope = {
    world,
    characters: { C0 },
    sys,
    bindings: { c: C0, q: quest },
  };
  return { scope, world, characters: { C0 }, C0, quest };
}

function ev(expr: string, scope?: TriggerEvalScope): unknown {
  const base = buildRoots().scope;
  return compileTriggerExpr(expr).evaluate(scope ?? base);
}

function withFlag(flag: boolean): TriggerEvalScope {
  const { scope, world, characters } = buildRoots();
  (world as { flag: { value: unknown; tags: never[] } }).flag = sh(flag);
  return { ...scope, world, characters, sys: scope.sys };
}

describe("Trigger 表达式：字面量、算术、比较与逻辑", () => {
  it("算术/括号/取余/一元运算", () => {
    assert.equal(ev("2 + 3 * 4"), 14);
    assert.equal(ev("(2 + 3) * 4"), 20);
    assert.equal(ev("10 % 4"), 2);
    assert.equal(ev("7 / 2"), 3.5);
    assert.equal(ev("-3 + 5"), 2);
    assert.equal(ev("-(2 + 3)"), -5);
    assert.equal(ev('"a" + "b"'), "ab");
    assert.equal(ev('"值" + 3'), "值3");
  });

  it("比较、相等、逻辑与短路", () => {
    assert.equal(ev("2 < 3"), true);
    assert.equal(ev("2 <= 2"), true);
    assert.equal(ev("3 > 2"), true);
    assert.equal(ev("2 >= 3"), false);
    assert.equal(ev('1 == "1"'), false);
    assert.equal(ev("1 != 2"), true);
    assert.equal(ev("null == null"), true);
    assert.equal(ev("true && !false"), true);
    assert.equal(ev("false || 3 > 2"), true);
    assert.equal(ev("1 > 2 || 3 > 2"), true);
    assert.equal(ev("false && (1 / 0 == 0)"), false);
    assert.equal(ev("true || (1 / 0 == 0)"), true);
    assert.equal(ev("!0"), true);
    assert.equal(ev("!\"x\""), false);
  });

  it("非法语法与多余片段编译期报错", () => {
    for (const bad of ["", "   ", "1 +", "world..flag", "all(world.list, x => true", "foo(", "1 2"]) {
      assert.throws(() => compileTriggerExpr(bad), /Trigger 表达式|必须是非空字符串/);
    }
  });
});

describe("Trigger 表达式：路径、结构访问与 ref/active_when", () => {
  it("点号、数组下标、对象映射与末端外壳展开", () => {
    assert.equal(ev("world.flag"), true);
    assert.equal(ev("world.quests[0].target_items[1].name"), "铁剑");
    assert.equal(ev("characters.C0.level.current"), 2);
    assert.equal(ev("sys.gm_trigger"), false);
    assert.equal(ev("world.nope.deep"), undefined);
    assert.equal(ev("world.quests.length"), 1);
    assert.equal(ev("c.inventory[0].count"), 3);
  });

  it("通配 [*] 遍历数组与对象映射，跳过 active_when 休眠元素", () => {
    assert.deepEqual(ev("world.list[*].name"), ["可用"]);
    assert.deepEqual(ev("world.list[*].name", withFlag(false)), ["不可用"]);
    assert.deepEqual(ev("characters[*].name"), ["林雾"]);
    assert.deepEqual(ev("world.quests[*].target_items[*].name"), ["药草", "铁剑"]);
    assert.equal(ev("len(world.list[*])"), 1);
  });

  it("ref 覆盖合并基底的字段，实例侧覆盖同名末端", () => {
    assert.equal(ev("world.items.sword.power"), 9);
    assert.equal(ev("world.items.sword.name"), "铁剑");
  });

  it("active_when 门控：不可见节点读取为缺省、通配跳过、下标访问同样门控", () => {
    assert.equal(ev("world.gated.name"), undefined);
    assert.equal(ev("world.gated.name", withFlag(false)), "暗门");
    assert.equal(ev("world.list[0].name"), "可用");
    assert.equal(ev("world.list[0].name", withFlag(false)), undefined);
    assert.equal(ev("world.list[1].name", withFlag(false)), "不可用");
  });
});

describe("Trigger 表达式：集合量词与内建函数", () => {
  it("all / any / count_where / sum_where / len", () => {
    assert.equal(ev("all(world.quests[*].target_items[*], item => item.counts >= 1)"), true);
    assert.equal(ev("all(world.quests[*].target_items[*], item => item.counts > 1)"), false);
    assert.equal(ev('any(c.inventory[*], i => i.name == "铁剑")'), true);
    assert.equal(ev('any(c.inventory[*], i => i.name == "不存在")'), false);
    assert.equal(ev("count_where(c.inventory[*], i => i.count >= 2)"), 1);
    assert.equal(ev("sum_where(c.inventory[*], i => i.count > 0, i.count)"), 4);
    assert.equal(ev('sum_where(c.inventory[*], i => i.name == "铁剑", i.count * 10)'), 10);
    assert.equal(ev("len(c.inventory)"), 2);
    assert.equal(ev('len("abc")'), 3);
    assert.equal(ev("len(world.nope)"), 0);
  });

  it("跨两层嵌套：任务提交校验（外层任务需求 × 内层背包求和）", () => {
    const expr =
      "all(q.target_items[*], req => sum_where(c.inventory[*], inv => inv.name == req.name, inv.count) >= req.counts)";
    assert.equal(ev(expr), true);
    const { scope, quest } = buildRoots();
    (quest.target_items[0] as { counts: { value: unknown; tags: never[] } }).counts.value = 5;
    assert.equal(compileTriggerExpr(expr).evaluate(scope), false);
    // 量词游标遮蔽外层同名变量也正确求值
    assert.equal(ev("all(c.inventory[*], c => c.count >= 1)"), true);
    assert.equal(ev("any(c.inventory[*], x => any(c.inventory[*], y => x.name == y.name && x.count != y.count))"), false);
  });

  it("has_tag / has_ability 对接对象侧池与能力判定", () => {
    assert.equal(ev('has_tag(c, "常识")'), true);
    assert.equal(ev('has_tag(c, "不存在")'), false);
    assert.equal(ev('has_tag(c, "常识" + "")'), true);
    assert.equal(ev('has_ability(c, "火球")'), true);
    assert.equal(ev('has_ability(c, "冰霜")'), false);
  });

  it("has_tag 直读对象侧 has_tag 池（位置区域链/频道方法已由从动公式并入）并在量词内生效", () => {
    const { scope, C0 } = buildRoots();
    C0.has_tag = sh(["常识", "角色感知", "王立高等学校", "学府核心区"]);
    assert.equal(ev('has_tag(c, "常识")', scope), true);
    assert.equal(ev('has_tag(c, "王立高等学校")', scope), true);
    assert.equal(ev('has_tag(c, "学府核心区")', scope), true);
    assert.equal(ev('has_tag(c, "奥术高地")', scope), false);
    assert.equal(ev('any(characters[*], x => has_tag(x, "王立高等学校"))', scope), true);
    assert.equal(ev('any(characters[*], x => has_tag(x, "奥术高地"))', scope), false);
  });

  it("量词嵌套深度上限 MAX_QUANTIFIER_DEPTH = 3（第 4 层编译期报错）", () => {
    assert.equal(MAX_QUANTIFIER_DEPTH, 3);
    const depth3 = "all(world.quests[*], a => all(c.inventory[*], b => all(world.list[*], x => true)))";
    assert.doesNotThrow(() => compileTriggerExpr(depth3));
    const depth4 =
      "all(world.quests[*], a => all(c.inventory[*], b => all(world.list[*], x => all(c.inventory[*], y => true))))";
    assert.throws(() => compileTriggerExpr(depth4), /嵌套深度超过上限 3/);
    const lenDepth4 = "len(all(world.quests[*], a => all(c.inventory[*], b => all(world.list[*], x => len(c.inventory) > 0))))";
    // len 同为内建调用，嵌套计数达到第 4 层
    assert.throws(() => compileTriggerExpr(lenDepth4), /嵌套深度超过上限 3/);
  });

  it("编译期禁用骰子表达式（roll / dN / NdM），字符串字面量内不受影响", () => {
    for (const bad of ["roll(20)", "1d6", "d20", "2d6 + 1", "all(world.list[*], x => 1d20 > 5)"]) {
      assert.throws(() => compileTriggerExpr(bad), /禁止包含骰子/);
    }
    assert.equal(ev('"d20 roll(1)"'), "d20 roll(1)");
  });
});

describe("Trigger 模板插值", () => {
  it("${expr} 任意表达式插值", () => {
    const scope = buildRoots().scope;
    const t = compileTriggerTemplate("角色 ${c.name} 处于 ${characters.C0.level.current} 级，背包数 ${len(c.inventory)}");
    assert.equal(t.render(scope), "角色 林雾 处于 2 级，背包数 2");
    assert.equal(compileTriggerTemplate("${all(world.quests[*], q => q.id == \"q1\")}").render(scope), "true");
    assert.equal(compileTriggerTemplate("缺失=${world.nope}").render(scope), "缺失=");
  });

  it("% 主值简写：显式主值/作用域主值，%% 为字面 %", () => {
    const scope = buildRoots().scope;
    assert.equal(compileTriggerTemplate("%：常识").render(scope, "火球"), "火球：常识");
    assert.equal(compileTriggerTemplate("%：常识").render({ ...scope, primary: "冰霜" }), "冰霜：常识");
    assert.equal(compileTriggerTemplate("进度 100%%").render(scope, "x"), "进度 100%");
    assert.equal(compileTriggerTemplate("%").render(scope, undefined), "");
  });

  it("模板编译期拒绝非法表达式与未闭合插值", () => {
    assert.throws(() => compileTriggerTemplate("${1 +}"), /Trigger 表达式/);
    assert.throws(() => compileTriggerTemplate("${world.flag"), /未闭合/);
  });

  it("formatTriggerValue 数组与对象形态", () => {
    assert.equal(formatTriggerValue(["甲", "乙"]), "甲、乙");
    assert.equal(formatTriggerValue({ name: "铁剑" }), "铁剑");
    assert.equal(formatTriggerValue(sh("值")), "值");
    assert.equal(formatTriggerValue(null), "");
  });
});

describe("等值连接键提取与键路径求值", () => {
  it("仅提取顶层合取中的跨轴等值键；|| / ! 内不提取", () => {
    const vars = new Set(["a", "b"]);
    const join = collectEqualityJoins(compileTriggerExpr("a.key == b.key && a.val > 0"), vars);
    assert.deepEqual(join, [{ leftVar: "a", leftPath: ["key"], rightVar: "b", rightPath: ["key"] }]);
    assert.deepEqual(collectEqualityJoins(compileTriggerExpr("(a.key == b.key) || a.val > 0"), vars), []);
    assert.deepEqual(collectEqualityJoins(compileTriggerExpr("!(a.key == b.key)"), vars), []);
    assert.deepEqual(collectEqualityJoins(compileTriggerExpr("all(a.items[*], x => a.key == b.key)"), vars), []);
    assert.deepEqual(collectEqualityJoins(compileTriggerExpr("a.key == b.key && b.n > 1"), vars), [
      { leftVar: "a", leftPath: ["key"], rightVar: "b", rightPath: ["key"] },
    ]);
  });

  it("evaluateKeyPath 沿键路径读取并展开末端外壳", () => {
    const { scope, C0, quest } = buildRoots();
    assert.equal(evaluateKeyPath(C0, ["level", "current"], scope), 2);
    assert.equal(evaluateKeyPath(quest, ["target_items", "name"], scope), undefined);
    assert.equal((evaluateKeyPath(C0, ["inventory"], scope) as unknown[]).length, 2);
    assert.equal((evaluateKeyPath(scope.world, ["quests"], scope) as unknown[]).length, 1);
  });
});

describe("确定性扩展内建函数（math / if / contains / last）", () => {
  it("floor / ceil / round / abs 对有限数值求值，非数值或非有限返回 NaN", () => {
    const { scope } = buildRoots();
    const ev = (expr: string) => compileTriggerExpr(expr).evaluate(scope);
    assert.equal(ev("floor(3.9)"), 3);
    assert.equal(ev("floor(-1.2)"), -2);
    assert.equal(ev("ceil(3.1)"), 4);
    assert.equal(ev("ceil(-1.9)"), -1);
    assert.equal(ev("round(3.5)"), 4);
    assert.equal(ev("round(3.4)"), 3);
    assert.equal(ev("abs(-7.5)"), 7.5);
    assert.equal(ev("abs(7.5)"), 7.5);
    assert.ok(Number.isNaN(ev('floor("abc")')));
    assert.ok(Number.isNaN(ev("ceil(null)")));
    assert.ok(Number.isNaN(ev("round(1 / 0)")));
    assert.ok(Number.isNaN(ev("abs(1 / 0)")));
  });

  it("min / max 支持 2+ 参数，任一非数值或非有限返回 NaN", () => {
    const { scope } = buildRoots();
    const ev = (expr: string) => compileTriggerExpr(expr).evaluate(scope);
    assert.equal(ev("min(5, 2)"), 2);
    assert.equal(ev("min(5, 2, -3, 9)"), -3);
    assert.equal(ev("max(5, 2)"), 5);
    assert.equal(ev("max(5, 12, -3, 9)"), 12);
    assert.ok(Number.isNaN(ev('min(1, "bad")')));
    assert.ok(Number.isNaN(ev("max(1, 1 / 0)")));
  });

  it("if 惰性求值：仅执行被选中的分支", () => {
    const scope: TriggerEvalScope = {
      world: { flag: sh(true), zero: sh(0), items: sh(["a", "b"]) },
    };
    assert.equal(compileTriggerExpr('if(world.flag, "yes", 1 / 0)').evaluate(scope), "yes");
    assert.equal(compileTriggerExpr('if(!world.flag, 1 / 0, "no")').evaluate(scope), "no");
    assert.equal(compileTriggerExpr("if(world.zero, 10, 20)").evaluate(scope), 20);
    assert.equal(compileTriggerExpr("if(len(world.items) > 1, 1, 0)").evaluateBoolean(scope), true);
    assert.equal(compileTriggerExpr("if(false, 1, 0)").evaluateBoolean(scope), false);
  });

  it("contains / last 正确展开外壳并处理非数组与空数组", () => {
    const { scope } = buildRoots();
    const ev = (expr: string) => compileTriggerExpr(expr).evaluate(scope);
    assert.equal(ev('contains(characters.C0.has_tag, "常识")'), true);
    assert.equal(ev('contains(characters.C0.has_tag, "未知")'), false);
    assert.equal(ev('contains(characters.C0.inventory[*].name, "铁剑")'), true);
    assert.equal(ev('contains(world.count, 4)'), false);
    assert.equal(ev("last(characters.C0.has_tag)"), "角色感知");
    assert.equal(ev("last(characters.C0.inventory[*].name)"), "铁剑");
    assert.equal(ev("last(world.count)"), null);
    const emptyScope: TriggerEvalScope = {
      world: { empty: sh([]), shelled: sh([sh("x"), sh("y")]) },
    };
    assert.equal(compileTriggerExpr("last(world.empty)").evaluate(emptyScope), null);
    assert.equal(compileTriggerExpr('contains(world.shelled, "y")').evaluate(emptyScope), true);
    assert.equal(compileTriggerExpr("last(world.shelled)").evaluate(emptyScope), "y");
  });

  it("编译期参数个数校验给出中文错误", () => {
    for (const [bad, pattern] of [
      ["floor()", /需要恰好 1 个参数/],
      ["floor(1, 2)", /需要恰好 1 个参数/],
      ["ceil(1, 2)", /需要恰好 1 个参数/],
      ["round()", /需要恰好 1 个参数/],
      ["abs(1, 2)", /需要恰好 1 个参数/],
      ["last()", /需要恰好 1 个参数/],
      ["last(1, 2)", /需要恰好 1 个参数/],
      ["min(1)", /需要至少 2 个参数/],
      ["max()", /需要至少 2 个参数/],
      ["contains(world.flag)", /需要恰好 2 个参数/],
      ["if(true, 1)", /需要恰好 3 个参数/],
      ["if(true, 1, 2, 3)", /需要恰好 3 个参数/],
      ["len(1, 2)", /需要恰好 1 个参数/],
      ["has_tag(world.flag)", /需要恰好 2 个参数/],
    ] as const) {
      assert.throws(() => compileTriggerExpr(bad), pattern, `应拒绝 ${bad}`);
    }
  });
});
