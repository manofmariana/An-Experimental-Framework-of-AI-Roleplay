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
