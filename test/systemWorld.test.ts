import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SAVE_SCHEMA_VERSION } from "../src/truth/saveSchema.js";
import { DEFAULT_TIME_UNITS, minutesToText, resolveTimeUnits, spanToMinutes } from "../src/types.js";
import {
  DEFAULT_WORLD_CLOCK,
  defaultWorldTimeInstance,
  projectReadonlyTime,
  readWorldClock,
} from "../src/vars/systemWorld.js";

describe("世界时钟（world.time.clock 绝对分钟）", () => {
  it("缺省实例 = clock 0；readWorldClock 回读一致", () => {
    assert.equal(DEFAULT_WORLD_CLOCK, 0);
    const time = defaultWorldTimeInstance();
    assert.deepEqual(time, { clock: { value: 0, tags: [] } });
    assert.equal(readWorldClock({ time }), 0);
  });

  it("readWorldClock 拒绝缺失/畸形/负数/非安全整数/小数", () => {
    assert.throws(() => readWorldClock({}), /world\.time/);
    assert.throws(() => readWorldClock({ time: 1 }), /world\.time/);
    assert.throws(() => readWorldClock({ time: [] }), /world\.time/);
    assert.throws(() => readWorldClock({ time: {} }), /world\.time\.clock/);
    assert.throws(() => readWorldClock({ time: { clock: 5 } }), /world\.time\.clock/);
    assert.throws(() => readWorldClock({ time: { clock: { value: "5", tags: [] } } }), /world\.time\.clock/);
    assert.throws(() => readWorldClock({ time: { clock: { value: -1, tags: [] } } }), /world\.time\.clock/);
    assert.throws(() => readWorldClock({ time: { clock: { value: 1.5, tags: [] } } }), /world\.time\.clock/);
    assert.throws(
      () => readWorldClock({ time: { clock: { value: Number.MAX_SAFE_INTEGER + 1, tags: [] } } }),
      /world\.time\.clock/,
    );
    assert.equal(
      readWorldClock({ time: { clock: { value: Number.MAX_SAFE_INTEGER, tags: [] } } }),
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("百年/亿年量级的绝对分钟精确无损（安全整数上限内）", () => {
    for (const years of [100, 10_000, 100_000_000]) {
      const clock = years * DEFAULT_TIME_UNITS.y;
      assert.ok(Number.isSafeInteger(clock), `${years} 年分钟数必须在安全整数内`);
      assert.equal(readWorldClock({ time: { clock: { value: clock, tags: [] } } }), clock);
    }
  });

  it("projectReadonlyTime 递归投影 clock 与作者分叉（丢 formula、复制 tags）", () => {
    const tags = [{ name: "星落历", level: 2 }];
    const world = {
      time: {
        clock: { value: 90, tags },
        season: { value: "春", tags: [] },
        nested: { phase: { value: 2, tags: [] } },
        list: [{ value: "a", tags: [] }, { value: "b", tags: [] }],
      },
    };
    const projected = projectReadonlyTime(world);
    assert.ok(projected !== undefined);
    assert.deepEqual(projected["clock"], { value: 90, tags });
    assert.deepEqual(projected["season"], { value: "春", tags: [] });
    assert.deepEqual(projected["nested"], { phase: { value: 2, tags: [] } });
    assert.deepEqual(projected["list"], [{ value: "a", tags: [] }, { value: "b", tags: [] }]);
    // formula 不复制（投影不可写、不落盘）
    const withFormula = { time: { clock: { value: 0, tags: [], formula: { expr: "1" } } } };
    assert.deepEqual(projectReadonlyTime(withFormula)!["clock"], { value: 0, tags: [] });
  });

  it("projectReadonlyTime 对缺失/非平面 time 返回 undefined", () => {
    assert.equal(projectReadonlyTime(undefined), undefined);
    assert.equal(projectReadonlyTime({}), undefined);
    assert.equal(projectReadonlyTime({ time: 5 }), undefined);
    assert.equal(projectReadonlyTime({ time: [] }), undefined);
  });

  it("存档版本字面量锚定（结构/口径变更须随版本闸递增）", () => {
    assert.equal(SAVE_SCHEMA_VERSION, 40);
  });
});

describe("时间单位表（spanToMinutes / minutesToText）", () => {
  it("缺省 = 地球参考值：360 天年、30 天月、24 小时天", () => {
    assert.deepEqual(DEFAULT_TIME_UNITS, { y: 518400, m: 43200, d: 1440, h: 60, min: 1 });
    assert.equal(spanToMinutes({ y: 1 }), 518400);
    assert.equal(spanToMinutes({ m: 1 }), 43200);
    assert.equal(spanToMinutes({ d: 1, h: 2, min: 3 }), 1440 + 120 + 3);
    assert.equal(spanToMinutes({ d: -1 }), 0, "负值钳制为 0");
    assert.equal(minutesToText(1440 + 60 + 5), "1天1小时5分钟");
    assert.equal(minutesToText(0), "0分钟");
  });

  it("自定义 timeUnits（1 天 = 1200 分钟、1 年 = 480000 分钟）驱动 span 与时长文案", () => {
    const units = { y: 480000, m: 40000, d: 1200, h: 100, min: 1 };
    assert.equal(spanToMinutes({ d: 1 }, units), 1200);
    assert.equal(spanToMinutes({ y: 1 }, units), 480000);
    assert.equal(spanToMinutes({ y: 1, h: 2, min: 3 }, units), 480000 + 200 + 3);
    assert.equal(minutesToText(2 * 1200 + 3 * 100 + 5, units), "2天3小时5分钟");
    assert.equal(minutesToText(1200, units), "1天");
    assert.equal(minutesToText(5, units), "5分钟");
  });

  it("resolveTimeUnits 部分补丁回落缺省", () => {
    const resolved = resolveTimeUnits({ d: 1200 });
    assert.equal(resolved.d, 1200);
    assert.equal(resolved.y, DEFAULT_TIME_UNITS.y);
    assert.equal(resolved.min, 1);
    assert.deepEqual(resolveTimeUnits(), { ...DEFAULT_TIME_UNITS });
  });
});
