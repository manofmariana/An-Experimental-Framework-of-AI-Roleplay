import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileFormula } from "../src/shared/formula.js";

/** 队列骰子（依序消费并记录 face，耗尽抛错）。 */
function queueDice(values: number[]): { roll: (face: number) => number; faces: number[] } {
  const q = [...values];
  const faces: number[] = [];
  return {
    faces,
    roll: (face) => {
      const v = q.shift();
      if (v === undefined) throw new Error("骰子队列耗尽");
      faces.push(face);
      return v;
    },
  };
}

const noRoll = (): number => {
  throw new Error("不该投骰");
};

describe("公式求值器", () => {
  it("四则优先级与括号", () => {
    assert.equal(compileFormula("1 + 2 * 3 - 8 / 4").evaluate({}, noRoll), 5);
    assert.equal(compileFormula("(1 + 2) * (3 - 8) / 4").evaluate({}, noRoll), -3.75);
  });

  it("^ 右结合且高于 * /", () => {
    assert.equal(compileFormula("2 ^ 3 ^ 2").evaluate({}, noRoll), 512); // 2^(3^2)
    assert.equal(compileFormula("2 * 3 ^ 2").evaluate({}, noRoll), 18);
  });

  it("一元负号：-x^2 = -(x^2)，右操作数允许 2^-2", () => {
    assert.equal(compileFormula("-2 ^ 2").evaluate({}, noRoll), -4);
    assert.equal(compileFormula("(-2) ^ 2").evaluate({}, noRoll), 4);
    assert.equal(compileFormula("2 ^ -2").evaluate({}, noRoll), 0.25);
    assert.equal(compileFormula("- -3").evaluate({}, noRoll), 3);
    assert.equal(compileFormula("-(1 + 2) * 2").evaluate({}, noRoll), -6);
  });

  it("函数库：ln/exp/sqrt/abs/tanh/sigmoid/clamp/min/max", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.ok(Math.abs(ev("ln(exp(2))") - 2) < 1e-12);
    assert.equal(ev("sqrt(9)"), 3);
    assert.equal(ev("abs(-3)"), 3);
    assert.ok(Math.abs(ev("tanh(0)")) < 1e-12);
    assert.equal(ev("sigmoid(0)"), 0.5);
    assert.equal(ev("clamp(5, 0, 3)"), 3);
    assert.equal(ev("clamp(-5, 0, 3)"), 0);
    assert.equal(ev("min(3, 1, 2)"), 1);
    assert.equal(ev("max(3, 1, 2)"), 3);
    assert.equal(ev("min(7)"), 7);
  });

  it("变量：variables 去重按首次出现序；scope 注入", () => {
    const f = compileFormula("b + a * b - a");
    assert.deepEqual(f.variables, ["b", "a"]);
    assert.equal(f.evaluate({ a: 2, b: 5 }, noRoll), 5 + 10 - 2);
  });

  it("骰子项：NdM 与 dM 从左到右逐骰消费", () => {
    // (2d20 − 2) − (d20 − 1)：先 2d20 两骰，再 d20 一骰
    const { roll, faces } = queueDice([3, 7, 12]);
    assert.equal(compileFormula("(2d20 - 2) - (d20 - 1)").evaluate({}, roll), (3 + 7 - 2) - (12 - 1));
    assert.deepEqual(faces, [20, 20, 20]);
    // dM 省略 N = 1 骰
    const single = queueDice([4]);
    assert.equal(compileFormula("d6 + 1").evaluate({}, single.roll), 5);
    assert.deepEqual(single.faces, [6]);
  });

  it("hasDice：含 NdM/dM 为 true，纯数字与变量为 false（短路分支里的骰子也算）", () => {
    assert.equal(compileFormula("2d6 + 1").hasDice, true);
    assert.equal(compileFormula("d20").hasDice, true);
    assert.equal(compileFormula("d6 > 3 && d20 > 10").hasDice, true);
    assert.equal(compileFormula("0 && 2d6").hasDice, true, "静态判定不看短路是否实际消费");
    assert.equal(compileFormula("3").hasDice, false);
    assert.equal(compileFormula("atk - def").hasDice, false);
    assert.equal(compileFormula("ln(x) + clamp(y, 0, 1)").hasDice, false);
  });

  it("含骰子项但未给骰子端口 → 求值期报错", () => {
    assert.throws(() => compileFormula("2d6").evaluate({}), /骰子项 2d6 需要骰子端口/);
  });

  it("语法错误解析期抛出（消息带表达式原文）", () => {
    assert.throws(() => compileFormula("1 +"), (e: Error) => e.message.includes("1 +"));
    assert.throws(() => compileFormula("(1 + 2"), /期望/);
    assert.throws(() => compileFormula("1 2"), /多余内容/);
    assert.throws(() => compileFormula("1 & 2"), /无法识别的字符/);
  });

  it("未知函数/参数个数错误解析期抛出", () => {
    assert.throws(() => compileFormula("foo(1)"), /未知函数 "foo"/);
    assert.throws(() => compileFormula("ln(1, 2)"), /函数 ln 需要 1 个参数/);
    assert.throws(() => compileFormula("min()"), /至少需要 1 个参数/);
  });

  it("未知变量求值期抛出（消息带变量名）", () => {
    assert.throws(() => compileFormula("a + 1").evaluate({}, noRoll), /变量 "a" 未提供/);
  });

  it("比较运算符：六种与优先级（算术/幂高于比较，比较高于逻辑）", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.equal(ev("1 + 2 > 2"), 1);
    assert.equal(ev("2 ^ 2 >= 4"), 1);
    assert.equal(ev("-1 < 0"), 1);
    assert.equal(ev("1 == 1"), 1);
    assert.equal(ev("1 != 2"), 1);
    assert.equal(ev("3 <= 2"), 0);
    assert.equal(ev("3 > 2"), 1);
    assert.equal(ev("2 < 1"), 0);
    assert.equal(ev("0 == 0 || 0"), 1); // (0 == 0) || 0
  });

  it("逻辑优先级与真值：非 0 且非 NaN 为真", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.equal(ev("0 || 3 && 2"), 1); // 0 || (3 && 2)
    assert.equal(ev("0 && 1"), 0);
    assert.equal(ev("0/0 && 1"), 0); // NaN 为假
    assert.equal(ev("0/0 || 1"), 1);
    assert.equal(ev("2 && 0"), 0);
    assert.equal(ev("-1 && 2"), 1);
  });

  it("短路不消费骰子", () => {
    assert.equal(compileFormula("0 && 2d6").evaluate({}, noRoll), 0);
    assert.equal(compileFormula("1 || 2d6").evaluate({}, noRoll), 1);
    // 短路也不访问右项的变量
    assert.equal(compileFormula("0 && missing").evaluate({}, noRoll), 0);
    assert.equal(compileFormula("1 || missing").evaluate({}, noRoll), 1);
    const { roll, faces } = queueDice([4, 5]);
    assert.equal(compileFormula("1 && 2d6").evaluate({}, roll), 1); // 逻辑结果恒为 1/0
    assert.deepEqual(faces, [6, 6]);
  });

  it("条件骰序：短路使骰子按条件消费", () => {
    const first = queueDice([2]);
    assert.equal(compileFormula("d6 > 3 && d20 > 10").evaluate({}, first.roll), 0);
    assert.deepEqual(first.faces, [6]);
    const both = queueDice([5, 15]);
    assert.equal(compileFormula("d6 > 3 && d20 > 10").evaluate({}, both.roll), 1);
    assert.deepEqual(both.faces, [6, 20]);
  });

  it("取整函数：floor/ceil/round（含负数与四舍五入）", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.equal(ev("floor(2.7)"), 2);
    assert.equal(ev("floor(-2.1)"), -3);
    assert.equal(ev("ceil(2.1)"), 3);
    assert.equal(ev("ceil(-2.1)"), -2);
    assert.equal(ev("round(2.4)"), 2);
    assert.equal(ev("round(2.5)"), 3);
    assert.equal(ev("round(-2.5)"), -2);
    assert.throws(() => compileFormula("floor(1, 2)"), /函数 floor 需要 1 个参数/);
  });

  it("比较运算符不可连写", () => {
    assert.throws(() => compileFormula("1 < 2 < 3"), /不可连写/);
    assert.throws(() => compileFormula("1 == 2 == 3"), /不可连写/);
  });

  it("! 优先级高于比较：!a == b 为 (!a) == b", () => {
    const ev = (s: string, scope: Record<string, number> = {}): number =>
      compileFormula(s).evaluate(scope, noRoll);
    assert.equal(ev("!1 == 0"), 1);
    assert.equal(ev("!0"), 1);
    assert.equal(ev("!2"), 0);
    assert.equal(ev("!(1 > 2)"), 1);
    assert.equal(ev("!a == b", { a: 2, b: 1 }), 0); // (!2) == 1 = 0，而非 !(2 == 1) = 1
  });

  it("函数实参与括号内可写完整表达式（含比较与逻辑）", () => {
    assert.equal(compileFormula("clamp(3 > 2, 0, 1)").evaluate({}, noRoll), 1);
    assert.equal(compileFormula("(1 > 2) + 1").evaluate({}, noRoll), 1);
  });

  it("裸 floor 仍是变量：仅标识符后紧跟括号才是函数调用", () => {
    const f = compileFormula("floor + 1");
    assert.deepEqual(f.variables, ["floor"]);
    assert.equal(f.evaluate({ floor: 2 }, noRoll), 3);
    assert.equal(compileFormula("floor * 2").evaluate({ floor: 3 }, noRoll), 6);
  });

  it("单 = 报错并提示 ==；单 & / | 仍报无法识别", () => {
    assert.throws(
      () => compileFormula("1 = 1"),
      (e: Error) => e.message.includes('无法识别的字符 "="') && e.message.includes('"=="'),
    );
    assert.throws(() => compileFormula("1 & 2"), /无法识别的字符/);
    assert.throws(() => compileFormula("1 | 2"), /无法识别的字符/);
  });

  it("variables 收集全部标识符（含比较与逻辑右侧，短路不影响收集）", () => {
    assert.deepEqual(compileFormula("a && (b || c)").variables, ["a", "b", "c"]);
    assert.deepEqual(compileFormula("x < y || z != w").variables, ["x", "y", "z", "w"]);
    assert.deepEqual(compileFormula("0 && nope").variables, ["nope"]);
  });
});

// ---------------------------------------------------------------------------
// 一等动态骰子函数 roll
// ---------------------------------------------------------------------------

describe("roll(face, dice?, times?, keep?) 动态掷骰", () => {
  it("roll(face) / roll(face, dice) 等价单骰与多骰求和（经 rollDice 统一入口）", () => {
    const single = queueDice([4]);
    assert.equal(compileFormula("roll(6)").evaluate({}, single.roll), 4);
    assert.deepEqual(single.faces, [6]);

    const multi = queueDice([2, 5]);
    assert.equal(compileFormula("roll(6, 2)").evaluate({}, multi.roll), 7);
    assert.deepEqual(multi.faces, [6, 6]);
  });

  it("roll(face, dice, times, keep)：多次投掷按次求和后取高/低", () => {
    const high = queueDice([6, 1, 2, 5]);
    assert.equal(compileFormula('roll(6, 2, 2, "high")').evaluate({}, high.roll), 7);
    assert.deepEqual(high.faces, [6, 6, 6, 6]);

    const low = queueDice([6, 1, 5, 5]);
    assert.equal(compileFormula('roll(6, 2, 2, "low")').evaluate({}, low.roll), 7);

    // 缺省 keep = "high"
    const defaultKeep = queueDice([1, 1, 6, 6]);
    assert.equal(compileFormula("roll(6, 2, 2)").evaluate({}, defaultKeep.roll), 12);
  });

  it("变量参数动态骰：roll(faces, counts)", () => {
    const { roll, faces } = queueDice([3, 4, 5]);
    assert.equal(compileFormula("roll(faces, counts)").evaluate({ faces: 8, counts: 3 }, roll), 12);
    assert.deepEqual(faces, [8, 8, 8]);
  });

  it("hasDice 对 roll 与短路分支内的 roll 恒为 true；roll 不产生 variables", () => {
    assert.equal(compileFormula("roll(6)").hasDice, true);
    assert.equal(compileFormula("if(0, roll(6), 1)").hasDice, true);
    assert.equal(compileFormula("0 && roll(6)").hasDice, true);
    assert.equal(compileFormula("match(1, 2, roll(6), 0, 9)").hasDice, true);
    assert.deepEqual(compileFormula("roll(6)").variables, []);
    assert.deepEqual(compileFormula("roll(faces, counts)").variables, ["faces", "counts"]);
  });

  it("非法参数：缺/多参数、非正整数、未知 keep、缺骰子端口、非数值面数", () => {
    assert.throws(() => compileFormula("roll()"), /函数 roll 需要 1 到 4 个参数/);
    assert.throws(() => compileFormula("roll(1, 2, 3, 4, 5)"), /函数 roll 需要 1 到 4 个参数/);
    assert.throws(() => compileFormula("roll(0)").evaluate({}, noRoll), /须为正整数/);
    assert.throws(() => compileFormula("roll(6, 0)").evaluate({}, noRoll), /须为正整数/);
    assert.throws(() => compileFormula("roll(6, 1, 0)").evaluate({}, noRoll), /须为正整数/);
    assert.throws(
      () => compileFormula('roll(6, 1, 1, "mid")').evaluate({}, queueDice([1]).roll),
      /keep 参数必须是 "high" 或 "low"/,
    );
    assert.throws(() => compileFormula("roll(6)").evaluate({}), /函数 roll 需要骰子端口/);
    assert.throws(() => compileFormula('roll("6")').evaluate({}, noRoll), /需要数值/);
  });

  it("NdM 与 roll 共用 rollDice 语义（多骰求和）", () => {
    const viaSyntax = queueDice([3, 4]);
    assert.equal(compileFormula("2d6").evaluate({}, viaSyntax.roll), 7);
    const viaRoll = queueDice([3, 4]);
    assert.equal(compileFormula("roll(6, 2)").evaluate({}, viaRoll.roll), 7);
    assert.deepEqual(viaSyntax.faces, viaRoll.faces);
  });
});

// ---------------------------------------------------------------------------
// 欧几里得取模
// ---------------------------------------------------------------------------

describe("% 与 mod(a, b) 欧几里得取模", () => {
  it("正数、负数、整除（结果非负且两入口同语义）", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.equal(ev("13 % 12"), 1);
    assert.equal(ev("mod(13, 12)"), 1);
    assert.equal(ev("-1 % 12"), 11);
    assert.equal(ev("mod(-1, 12)"), 11);
    assert.equal(ev("-1440 % 1440"), 0);
    assert.equal(ev("mod(-1440, 1440)"), 0);
    assert.equal(ev("-13 % 12"), 11);
    assert.equal(ev("mod(-13, 12)"), 11);
  });

  it("优先级与 * / 同级、左结合", () => {
    const ev = (s: string): number => compileFormula(s).evaluate({}, noRoll);
    assert.equal(ev("7 % 3 + 1"), 2);
    assert.equal(ev("2 + 7 % 3"), 3);
    assert.equal(ev("7 % 3 * 2"), 2);
    assert.equal(ev("2 * 7 % 4"), 2);
  });

  it("除零 / 非有限 / 非数值 = 明确错误", () => {
    assert.throws(() => compileFormula("1 % 0").evaluate({}, noRoll), /取模除数不能为 0/);
    assert.throws(() => compileFormula("mod(1, 0)").evaluate({}, noRoll), /取模除数不能为 0/);
    assert.throws(() => compileFormula('"a" % 2').evaluate({}, noRoll), /需要数值/);
    assert.throws(() => compileFormula("mod(1, 2, 3)"), /函数 mod 需要 2 个参数/);
    assert.throws(() => compileFormula("mod(0/0, 2)").evaluate({}, noRoll), /取模要求有限数值/);
  });
});

// ---------------------------------------------------------------------------
// 字符串 / 布尔字面量与多态标量
// ---------------------------------------------------------------------------

describe("字符串与布尔字面量、多态标量值", () => {
  it("单/双引号与转义（\\n \\t \\r \\' \\\" \\\\）", () => {
    const ev = (s: string): unknown => compileFormula(s).evaluateValue({}, noRoll);
    assert.equal(ev('"hi"'), "hi");
    assert.equal(ev("'hi'"), "hi");
    assert.equal(ev('"a\\nb"'), "a\nb");
    assert.equal(ev("'it\\'s'"), "it's");
    assert.equal(ev('"q\\"q"'), 'q"q');
    assert.equal(ev('"a\\\\b"'), "a\\b");
    assert.equal(ev('"\\t|\\r"'), "\t|\r");
  });

  it("未闭合字符串 / 非法转义 = 语法错", () => {
    assert.throws(() => compileFormula('"abc'), /字符串未闭合/);
    assert.throws(() => compileFormula("'abc"), /字符串未闭合/);
    assert.throws(() => compileFormula('"a\\q"'), /非法转义/);
  });

  it("布尔字面量 true/false 不进 variables，参与逻辑与同类比较", () => {
    const f = compileFormula("true && !false");
    assert.deepEqual(f.variables, []);
    assert.equal(f.evaluate({}, noRoll), 1);
    assert.equal(compileFormula("true == true").evaluate({}, noRoll), 1);
    assert.equal(compileFormula("true != false").evaluate({}, noRoll), 1);
    assert.equal(compileFormula("true == 1").evaluate({}, noRoll), 0);
    assert.equal(compileFormula("false == 0").evaluate({}, noRoll), 0);
    assert.equal(compileFormula('1 == "1"').evaluate({}, noRoll), 0);
    assert.equal(compileFormula('"a" == "a"').evaluate({}, noRoll), 1);
    assert.equal(compileFormula('"a" != "b"').evaluate({}, noRoll), 1);
  });

  it("+ 字符串拼接；布尔参与 +（无字符串）= 类型错", () => {
    const ev = (s: string): unknown => compileFormula(s).evaluateValue({}, noRoll);
    assert.equal(ev('"a" + "b"'), "ab");
    assert.equal(ev('"n=" + 2'), "n=2");
    assert.equal(ev('1 + "x"'), "1x");
    assert.equal(ev('true + "!"'), "true!");
    assert.throws(() => compileFormula("true + 1").evaluate({}, noRoll), /不支持 boolean/);
    assert.throws(() => compileFormula("false - 1").evaluate({}, noRoll), /需要数值/);
  });

  it("关系比较要求数值；逻辑与 ! 按真值短路，结果恒为 1/0", () => {
    assert.throws(() => compileFormula('"a" < "b"').evaluate({}, noRoll), /需要数值/);
    assert.equal(compileFormula('"a" && 1').evaluate({}, noRoll), 1);
    assert.equal(compileFormula('"" || 0').evaluate({}, noRoll), 0);
    assert.equal(compileFormula('!"x"').evaluate({}, noRoll), 0);
    assert.equal(compileFormula('!""').evaluate({}, noRoll), 1);
    assert.equal(compileFormula("false || 2 < 3").evaluate({}, noRoll), 1);
  });

  it("evaluate() 数值入口向后兼容；evaluateValue() 返回实际标量", () => {
    assert.throws(() => compileFormula('"s"').evaluate({}, noRoll), /公式期望数值结果，实为 string/);
    assert.equal(compileFormula("true").evaluate({}, noRoll), 1);
    assert.equal(compileFormula("false").evaluate({}, noRoll), 0);
    assert.equal(compileFormula("true").evaluateValue({}, noRoll), true);
    assert.equal(compileFormula("x").evaluateValue({ x: "s" }, noRoll), "s");
    assert.equal(compileFormula("x").evaluateValue({ x: true }, noRoll), true);
    assert.equal(compileFormula("x").evaluate({ x: false }, noRoll), 0);
  });
});

// ---------------------------------------------------------------------------
// 惰性分支 if / match / switch
// ---------------------------------------------------------------------------

describe("惰性短路分支 if / match / switch", () => {
  it("if(cond, then, else)：正常求值并只求命中分支", () => {
    assert.equal(compileFormula("if(1, 2, 3)").evaluate({}, noRoll), 2);
    assert.equal(compileFormula("if(0, 2, 3)").evaluate({}, noRoll), 3);
    assert.equal(compileFormula('if(1 > 2, "a", "b")').evaluateValue({}, noRoll), "b");
    // 未命中分支不消费骰子、不访问变量
    const q = queueDice([6]);
    assert.equal(compileFormula("if(1, 7, 2d6)").evaluate({}, q.roll), 7);
    assert.deepEqual(q.faces, []);
    assert.equal(compileFormula("if(0, missing, 3)").evaluate({}, noRoll), 3);
    // 命中分支的骰子照常消费
    const hit = queueDice([4, 5]);
    assert.equal(compileFormula("if(1, 2d6, 0)").evaluate({}, hit.roll), 9);
    assert.deepEqual(hit.faces, [6, 6]);
  });

  it("if 参数个数编译期报错", () => {
    assert.throws(() => compileFormula("if(1)"), /函数 if 需要 3 个参数/);
    assert.throws(() => compileFormula("if(1, 2)"), /函数 if 需要 3 个参数/);
    assert.throws(() => compileFormula("if(1, 2, 3, 4)"), /函数 if 需要 3 个参数/);
  });

  it("match(c1, v1, ..., default)：顺序命中并短路，默认值兜底", () => {
    assert.equal(compileFormula('match(0, "a", 1, "b", "c")').evaluateValue({}, noRoll), "b");
    assert.equal(compileFormula('match(0, "a", 0, "b", "c")').evaluateValue({}, noRoll), "c");
    // 未命中条件与其值不求值、不消费骰子
    const q = queueDice([5]);
    assert.equal(compileFormula("match(1, 9, 2d6, 7, 0)").evaluate({}, q.roll), 9);
    assert.deepEqual(q.faces, []);
    // 首个命中后的分支不消费骰子
    const q2 = queueDice([3]);
    assert.equal(compileFormula("match(1, 8, 1, 2d6, 0)").evaluate({}, q2.roll), 8);
    assert.deepEqual(q2.faces, []);
    // 条件按序求值：命中条件之前的骰子照常消费
    const q3 = queueDice([2, 2]);
    assert.equal(compileFormula("match(2d6 > 5, 1, 1, 2, 0)").evaluate({}, q3.roll), 2);
    assert.deepEqual(q3.faces, [6, 6]);
  });

  it("match 参数个数 = 至少 3 且为奇数", () => {
    assert.throws(() => compileFormula('match(1, "a")'), /至少 3 个且为奇数个参数/);
    assert.throws(() => compileFormula('match(1, "a", 0, "b")'), /至少 3 个且为奇数个参数/);
  });

  it("switch(target, k1, v1, ..., default)：严格相等、顺序命中、默认兜底与短路", () => {
    assert.equal(compileFormula('switch(2, 1, "a", 2, "b", "z")').evaluateValue({}, noRoll), "b");
    assert.equal(compileFormula('switch(9, 1, "a", 2, "b", "z")').evaluateValue({}, noRoll), "z");
    // 类型严格：1 与 "1" 不相等
    assert.equal(compileFormula('switch("1", 1, "num", "1", "str", "z")').evaluateValue({}, noRoll), "str");
    // 命中后的分支不消费骰子
    const q = queueDice([1]);
    assert.equal(compileFormula("switch(1, 1, 5, 2, 2d6, 0)").evaluate({}, q.roll), 5);
    assert.deepEqual(q.faces, []);
  });

  it("switch 参数个数 = 至少 4 且为偶数", () => {
    assert.throws(() => compileFormula('switch(1, 1, "a")'), /至少 4 个且为偶数个参数/);
    assert.throws(() => compileFormula('switch(1, 1, "a", 2, "b")'), /至少 4 个且为偶数个参数/);
  });
});
