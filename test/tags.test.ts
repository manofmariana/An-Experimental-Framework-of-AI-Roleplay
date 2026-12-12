import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_PERCEPTION_LEVELS,
  FAPPEAR_LEVEL,
  FORCE_OMNISCIENT_TAG,
  OMNISCIENT_TAG,
  SYSTEM_OMNISCIENT_TAG,
  SYSTEM_TAG_NAMES,
  progressGateLevel,
  parseTagRegistry,
  type TagRegistry,
} from "../src/tags/registry.js";
import {
  MAX_AUTHOR_TAG_LEVEL,
  MAX_OMNISCIENCE_WEIGHT,
  MAX_TAG_LEVEL,
  MIN_TAG_LEVEL,
  applyTagDelta,
  evalCondition,
  evaluateTagFilter,
  type MountedTag,
  type ReaderScope,
} from "../src/tags/evaluate.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

/** 三个开放类别的同名 system 类别条目（加载时要求齐备；system + category 同现）。 */
const CATEGORY_ENTRIES = {
  cid: { name: "cid", system: true, category: "cid" },
  channel: { name: "channel", system: true, category: "channel" },
  location: { name: "location", system: true, category: "location" },
} as const;

/** 最小注册表：system 条目（含三类别条目）+ 纯名称条目 + condition 条目。 */
const REGISTRY: TagRegistry = parseTagRegistry({
  aud: { name: "aud", system: true },
  vis: { name: "vis", system: true },
  A: { name: "A", system: true },
  V: { name: "V", system: true },
  全知: { name: "全知", system: true },
  系统全知: { name: "系统全知", system: true },
  强制全知: { name: "强制全知", system: true },
  ...CATEGORY_ENTRIES,
  魔法师: { name: "魔法师" },
  暗语: { name: "暗语" },
  密探: { name: "密探" },
  王室: { name: "王室" },
  感知门槛: { name: "感知门槛", condition: { path: "characters.self.感知", op: "ge", value: 5 } },
  感知区间: { name: "感知区间", condition: { path: "characters.self.感知", op: "between", value: [3, 7] } },
  中毒状态: { name: "中毒状态", condition: { path: "characters.self.状态", op: "contains", value: "中毒" } },
});

function reader(tags: string[], extra?: Partial<ReaderScope>): ReaderScope {
  return { tags: new Set(tags), ...extra };
}

function mount(...tags: Array<[string, number]>): MountedTag[] {
  return tags.map(([name, level]) => ({ name, level }));
}

// ---------------------------------------------------------------------------
// 注册表校验
// ---------------------------------------------------------------------------

describe("parseTagRegistry", () => {
  it("接受合法注册表", () => {
    assert.equal(REGISTRY["魔法师"]?.name, "魔法师");
    assert.equal(REGISTRY["感知门槛"]?.condition?.op, "ge");
  });

  it("键名必须等于条目名", () => {
    assert.throws(() => parseTagRegistry({ x: { name: "y" } }), /键名不一致/);
  });

  it("system: true 必须在代码常量内", () => {
    assert.throws(() => parseTagRegistry({ x: { name: "x", system: true } }), /不在代码常量内/);
  });

  it("程序化 TAG 名称不得被非 system 条目占用", () => {
    assert.throws(() => parseTagRegistry({ aud: { name: "aud" } }), /占用/);
  });

  it("类别声明唯一", () => {
    assert.throws(
      () =>
        parseTagRegistry({
          ...CATEGORY_ENTRIES,
          a: { name: "a", category: "cid" },
        }),
      /重复声明/,
    );
  });

  it("三个开放类别的同名 system 类别条目必须齐备（缺一条即拒装）", () => {
    for (const missing of ["cid", "channel", "location"] as const) {
      const partial = Object.fromEntries(
        Object.entries(CATEGORY_ENTRIES).filter(([k]) => k !== missing),
      );
      assert.throws(() => parseTagRegistry(partial), new RegExp(`缺 system 类别条目.*${missing}`));
    }
  });

  it("system 与 category 同现 = 类别条目合法形态（非 system 占用类别名拒绝）", () => {
    const reg = parseTagRegistry({ ...CATEGORY_ENTRIES, x: { name: "x" } });
    assert.equal(reg["cid"]?.system, true);
    assert.equal(reg["cid"]?.category, "cid");
    // 类别名为代码常量：非 system 条目占用即拒
    assert.throws(
      () => parseTagRegistry({ cid: { name: "cid", category: "cid" }, channel: CATEGORY_ENTRIES.channel, location: CATEGORY_ENTRIES.location }),
      /占用/,
    );
  });

  it("between 的 value 必须是数值二元组，其余 op 禁止数组 value", () => {
    assert.throws(() =>
      parseTagRegistry({ x: { name: "x", condition: { path: "p", op: "between", value: 5 } } }),
    );
    assert.throws(() =>
      parseTagRegistry({ x: { name: "x", condition: { path: "p", op: "eq", value: [1, 2] } } }),
    );
    assert.doesNotThrow(() =>
      parseTagRegistry({
        ...CATEGORY_ENTRIES,
        x: { name: "x", condition: { path: "p", op: "between", value: [1, 2] } },
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 等级常量与程序化名称
// ---------------------------------------------------------------------------

describe("等级常量", () => {
  it("1-20 级硬范围：1 下界、20 系统全知独占上界、作者侧 1-19、叙事全知权重 0-19", () => {
    assert.equal(MIN_TAG_LEVEL, 1);
    assert.equal(MAX_TAG_LEVEL, 20);
    assert.equal(MAX_AUTHOR_TAG_LEVEL, 19);
    assert.equal(MAX_OMNISCIENCE_WEIGHT, 19);
    assert.equal(FAPPEAR_LEVEL, 19);
  });

  it("感知层与进度门控：缺省 P=1，门控等级 = P+1", () => {
    assert.equal(DEFAULT_PERCEPTION_LEVELS, 1);
    assert.equal(progressGateLevel(), 2);
    assert.equal(progressGateLevel(2), 3);
    assert.equal(progressGateLevel(5), 6);
  });

  it("系统全知是代码常量，强制全知保留为兼容别名", () => {
    const names = new Set<string>(SYSTEM_TAG_NAMES);
    assert.ok(names.has(SYSTEM_OMNISCIENT_TAG));
    assert.ok(names.has(FORCE_OMNISCIENT_TAG));
    assert.equal(SYSTEM_OMNISCIENT_TAG, "系统全知");
    assert.equal(FORCE_OMNISCIENT_TAG, "强制全知");
  });
});

// ---------------------------------------------------------------------------
// 等级表达式：T =（一级 ∨）∧ … ∧（二十级 ∨）
// ---------------------------------------------------------------------------

describe("等级表达式求值", () => {
  const content = mount(["魔法师", 1], ["暗语", 1], ["密探", 2]);

  it("同级取或、跨级取与", () => {
    // 只中一级 → 二级组不满足 → fail
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["魔法师"]), REGISTRY).status, "fail");
    // 只中二级 → fail
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["密探"]), REGISTRY).status, "fail");
    // 两组各中其一 → pass
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["魔法师", "密探"]), REGISTRY).status, "pass");
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["暗语", "密探"]), REGISTRY).status, "pass");
  });

  it("多级与运算：分挂三级的 A/B/C 必须全部持有", () => {
    const abc = mount(["魔法师", 1], ["密探", 2], ["王室", 3]);
    assert.equal(
      evaluateTagFilter({ content: 1, tags: abc }, reader(["魔法师", "密探", "王室"]), REGISTRY).status,
      "pass",
    );
    assert.equal(
      evaluateTagFilter({ content: 1, tags: abc }, reader(["魔法师", "密探"]), REGISTRY).status,
      "fail",
    );
  });

  it("无 TAG = 恒通过，matched 为空（含空内容合法放行）", () => {
    const r = evaluateTagFilter({ content: null, tags: [] }, reader([]), REGISTRY);
    assert.equal(r.status, "pass");
    assert.equal(r.content, null);
    assert.deepEqual(r.matched, []);
  });

  it("空等级组无约束：只挂一级时其余级不参与判定", () => {
    const r = evaluateTagFilter({ content: "x", tags: mount(["魔法师", 1]) }, reader(["魔法师"]), REGISTRY);
    assert.equal(r.status, "pass");
  });

  it("pass 原样返回 content 引用，fail 返回 null", () => {
    const value = { hp: 50 };
    const ok = evaluateTagFilter({ content: value, tags: mount(["魔法师", 1]) }, reader(["魔法师"]), REGISTRY);
    assert.equal(ok.content, value);
    const no = evaluateTagFilter({ content: value, tags: mount(["魔法师", 1]) }, reader([]), REGISTRY);
    assert.equal(no.status, "fail");
    assert.equal(no.content, null);
  });

  it("等级越界拒绝（1-20 封闭）", () => {
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: mount(["魔法师", 21]) }, reader(["魔法师"]), REGISTRY),
      RangeError,
    );
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: mount(["魔法师", 0]) }, reader(["魔法师"]), REGISTRY),
      RangeError,
    );
    // 20 级组合法（系统全知独占）：普通读者持有同名 TAG 也可命中
    assert.equal(
      evaluateTagFilter({ content: 1, tags: mount(["魔法师", 20]) }, reader(["魔法师"]), REGISTRY).status,
      "pass",
    );
  });
});

// ---------------------------------------------------------------------------
// 全知权重 + 虚拟挂载
// ---------------------------------------------------------------------------

describe("叙事全知权重", () => {
  it("权重 N 覆盖每一级 ≤ N 的非空组；N+1 级不被覆盖", () => {
    const low = mount(["魔法师", 1], ["密探", 2]);
    const high = mount(["王室", 3]);
    const w2 = reader([], { omniscienceWeight: 2 });
    assert.equal(evaluateTagFilter({ content: 1, tags: low }, w2, REGISTRY).status, "pass");
    assert.equal(evaluateTagFilter({ content: 1, tags: high }, w2, REGISTRY).status, "fail");
  });

  it("逐级穿透：权重 1..19 覆盖到对应级，永不穿透 20 级", () => {
    for (let weight = 1; weight <= MAX_OMNISCIENCE_WEIGHT; weight++) {
      const covered = mount(["魔法师", weight]);
      assert.equal(
        evaluateTagFilter({ content: 1, tags: covered }, reader([], { omniscienceWeight: weight }), REGISTRY).status,
        "pass",
        `权重 ${weight} 应覆盖 ${weight} 级`,
      );
      if (weight < MAX_TAG_LEVEL) {
        const uncovered = mount(["魔法师", weight + 1]);
        assert.equal(
          evaluateTagFilter({ content: 1, tags: uncovered }, reader([], { omniscienceWeight: weight }), REGISTRY).status,
          "fail",
          `权重 ${weight} 不应覆盖 ${weight + 1} 级`,
        );
      }
    }
    // 最高叙事全知（19）也无法穿透 20 级独占组
    assert.equal(
      evaluateTagFilter(
        { content: 1, tags: mount(["王室", MAX_TAG_LEVEL]) },
        reader([], { omniscienceWeight: MAX_OMNISCIENCE_WEIGHT }),
        REGISTRY,
      ).status,
      "fail",
    );
  });

  it("匹配扁平：多个等级组被覆盖，matched 中全知只出现一次", () => {
    const tags = mount(["魔法师", 1], ["密探", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader([], { omniscienceWeight: 19 }), REGISTRY);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [OMNISCIENT_TAG]);
  });

  it("系统全知（权重 19 + 持系统全知）穿透 1-20 级全部非空组", () => {
    const tags = mount(["魔法师", 1], ["王室", 16], ["密探", MAX_TAG_LEVEL]);
    const gm = reader([SYSTEM_OMNISCIENT_TAG], { omniscienceWeight: MAX_OMNISCIENCE_WEIGHT });
    const r = evaluateTagFilter({ content: 1, tags }, gm, REGISTRY);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [OMNISCIENT_TAG, SYSTEM_OMNISCIENT_TAG].sort());
  });

  it("强制全知（兼容别名）同样独占 20 级，matched 报别名本身", () => {
    const tags = mount(["王室", MAX_TAG_LEVEL]);
    const gm = reader([FORCE_OMNISCIENT_TAG], { omniscienceWeight: MAX_OMNISCIENCE_WEIGHT });
    const r = evaluateTagFilter({ content: 1, tags }, gm, REGISTRY);
    assert.equal(r.status, "pass");
    // 只有 20 级组 → 叙事全知记号不出现，matched 报别名本身
    assert.deepEqual(r.matched, [FORCE_OMNISCIENT_TAG]);
  });

  it("系统全知只持 TAG 不配权重 19 时只穿透 20 级组（等级面由权重决定）", () => {
    assert.equal(
      evaluateTagFilter(
        { content: 1, tags: mount(["王室", MAX_TAG_LEVEL]) },
        reader([SYSTEM_OMNISCIENT_TAG]),
        REGISTRY,
      ).status,
      "pass",
    );
    assert.equal(
      evaluateTagFilter({ content: 1, tags: mount(["魔法师", 1]) }, reader([SYSTEM_OMNISCIENT_TAG]), REGISTRY).status,
      "fail",
    );
  });

  it("权重 0 = 常规角色；tags 集挂字面全知无覆盖效果", () => {
    const tags = mount(["魔法师", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([]), REGISTRY).status, "fail");
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([OMNISCIENT_TAG]), REGISTRY).status, "fail");
  });

  it("无 TAG 内容不追加虚拟挂载，任何权重下恒通过且 matched 为空", () => {
    const r = evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 19 }), REGISTRY);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, []);
  });

  it("权重越界拒绝（0-19 整数）", () => {
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 20 }), REGISTRY),
      RangeError,
    );
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 1.5 }), REGISTRY),
      RangeError,
    );
  });
});

// ---------------------------------------------------------------------------
// 挂载表增量变换（正向叠加 / 负向剥离 / 20 级硬保护）
// ---------------------------------------------------------------------------

describe("applyTagDelta", () => {
  it("先叠加 addTags（按 name + level 去重保序），再扣除 removeDetags", () => {
    const base = mount(["vis", 1]);
    const out = applyTagDelta(base, mount(["vis", 1], ["aud", 1]), mount(["vis", 1]));
    assert.deepEqual(out, mount(["aud", 1]));
    assert.deepEqual(base, mount(["vis", 1]), "不改入参");
  });

  it("同名异级是两条独立挂载：detags 只剥离精确匹配", () => {
    const out = applyTagDelta(mount(["vis", 1], ["vis", 2]), [], mount(["vis", 1]));
    assert.deepEqual(out, mount(["vis", 2]));
  });

  it("20 级系统全知恒不可被 detags 剥离", () => {
    const base = mount(["系统全知", MAX_TAG_LEVEL], ["vis", 1]);
    const out = applyTagDelta(base, [], mount(["系统全知", MAX_TAG_LEVEL], ["vis", 1]));
    assert.deepEqual(out, mount(["系统全知", MAX_TAG_LEVEL]));
  });

  it("缺省参数 = 拷贝", () => {
    const base = mount(["vis", 1]);
    const out = applyTagDelta(base);
    assert.deepEqual(out, base);
    assert.notEqual(out, base);
  });
});

// ---------------------------------------------------------------------------
// matched 归一化
// ---------------------------------------------------------------------------

describe("开放类别归一化", () => {
  const instances = {
    cid: new Set(["C01", "C02"]),
    channel: new Set(["ch-3"]),
    location: new Set(["酒馆"]),
  };

  it("类别实例命中报类别名记号，字面 TAG 报本名", () => {
    const tags = mount(["C01", 1], ["魔法师", 1]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["C01", "魔法师"], { categoryInstances: instances }), REGISTRY);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, ["cid", "魔法师"]);
  });

  it("channel / location 实例同样归一化", () => {
    const tags = mount(["ch-3", 1], ["酒馆", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["ch-3", "酒馆"], { categoryInstances: instances }), REGISTRY);
    assert.deepEqual(r.matched, ["channel", "location"]);
  });

  it("未登记为实例的同名按字面 TAG 处理", () => {
    const tags = mount(["C99", 1]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["C99"], { categoryInstances: instances }), REGISTRY);
    assert.deepEqual(r.matched, ["C99"]);
  });

  it("matched 去重排序（同名多处命中只出一次）", () => {
    const tags = mount(["魔法师", 1], ["魔法师", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["魔法师"]), REGISTRY);
    assert.deepEqual(r.matched, ["魔法师"]);
  });
});

// ---------------------------------------------------------------------------
// condition 求值
// ---------------------------------------------------------------------------

describe("condition", () => {
  const perception = (v: unknown) => (path: string) => (path === "characters.self.感知" ? v : undefined);
  const status = (v: unknown) => (path: string) => (path === "characters.self.状态" ? v : undefined);

  it("ge / between / contains 求真", () => {
    const ge = mount(["感知门槛", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags: ge }, reader([], { varReader: perception(6) }), REGISTRY).status, "pass");
    assert.equal(evaluateTagFilter({ content: 1, tags: ge }, reader([], { varReader: perception(4) }), REGISTRY).status, "fail");

    const between = mount(["感知区间", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags: between }, reader([], { varReader: perception(3) }), REGISTRY).status, "pass");
    assert.equal(evaluateTagFilter({ content: 1, tags: between }, reader([], { varReader: perception(8) }), REGISTRY).status, "fail");

    const contains = mount(["中毒状态", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags: contains }, reader([], { varReader: status(["中毒", "疲惫"]) }), REGISTRY).status, "pass");
    assert.equal(evaluateTagFilter({ content: 1, tags: contains }, reader([], { varReader: status(["疲惫"]) }), REGISTRY).status, "fail");
  });

  it("condition 为真计入 matched；直接持有同名 TAG 时不走 condition", () => {
    const tags = mount(["感知门槛", 1]);
    const byCond = evaluateTagFilter({ content: 1, tags }, reader([], { varReader: perception(9) }), REGISTRY);
    assert.deepEqual(byCond.matched, ["感知门槛"]);
    const byHold = evaluateTagFilter({ content: 1, tags }, reader(["感知门槛"], { varReader: perception(0) }), REGISTRY);
    assert.equal(byHold.status, "pass");
    assert.deepEqual(byHold.matched, ["感知门槛"]);
  });

  it("fail-closed：无 varReader / 路径取不到值 / 类型错配均不成立", () => {
    const tags = mount(["感知门槛", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([]), REGISTRY).status, "fail");
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([], { varReader: () => undefined }), REGISTRY).status, "fail");
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([], { varReader: perception("高") }), REGISTRY).status, "fail");
  });

  it("组被全知权重覆盖时跳过 condition 求值（varReader 被调用即失败）", () => {
    const tags = mount(["感知门槛", 1]);
    const boom = () => {
      throw new Error("全知读者不应触发 varReader");
    };
    const r = evaluateTagFilter({ content: 1, tags }, reader([], { omniscienceWeight: 1, varReader: boom }), REGISTRY);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [OMNISCIENT_TAG]);
  });

  it("evalCondition 全 op 直测", () => {
    const rd = (v: unknown) => () => v;
    assert.equal(evalCondition({ path: "p", op: "eq", value: 5 }, rd(5)), true);
    assert.equal(evalCondition({ path: "p", op: "ne", value: 5 }, rd(4)), true);
    assert.equal(evalCondition({ path: "p", op: "lt", value: 5 }, rd(4)), true);
    assert.equal(evalCondition({ path: "p", op: "le", value: 5 }, rd(5)), true);
    assert.equal(evalCondition({ path: "p", op: "gt", value: 5 }, rd(6)), true);
    assert.equal(evalCondition({ path: "p", op: "ge", value: 5 }, rd(5)), true);
    assert.equal(evalCondition({ path: "p", op: "between", value: [3, 7] }, rd(7)), true);
    assert.equal(evalCondition({ path: "p", op: "contains", value: "毒" }, rd("剧毒药膏")), true);
    assert.equal(evalCondition({ path: "p", op: "eq", value: 5 }, rd("5")), false);
  });
});
