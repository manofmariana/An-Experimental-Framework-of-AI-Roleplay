import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_PERCEPTION_LEVELS,
  FAPPEAR_LEVEL,
  FORCE_OMNISCIENT_TAG,
  OMNISCIENT_TAG,
  SYSTEM_OMNISCIENT_TAG,
  SYSTEM_TAG_NAMES,
  TAG_CATEGORIES,
  progressGateLevel,
} from "../src/tags/registry.js";
import {
  MAX_AUTHOR_TAG_LEVEL,
  MAX_OMNISCIENCE_WEIGHT,
  MAX_TAG_LEVEL,
  MIN_TAG_LEVEL,
  applyTagDelta,
  evaluateTagFilter,
  type MountedTag,
  type ReaderScope,
} from "../src/tags/evaluate.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

function reader(tags: string[], extra?: Partial<ReaderScope>): ReaderScope {
  return { tags: new Set(tags), ...extra };
}

function mount(...tags: Array<[string, number]>): MountedTag[] {
  return tags.map(([name, level]) => ({ name, level }));
}

// ---------------------------------------------------------------------------
// 开放类别与系统常量
// ---------------------------------------------------------------------------

describe("TAG_CATEGORIES / SYSTEM_TAG_NAMES", () => {
  it("开放类别固定为 cid/channel/location，且全部列在 SYSTEM_TAG_NAMES 中", () => {
    assert.deepEqual([...TAG_CATEGORIES], ["cid", "channel", "location"]);
    for (const cat of TAG_CATEGORIES) {
      assert.ok(SYSTEM_TAG_NAMES.includes(cat));
    }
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
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["魔法师"])).status, "fail");
    // 只中二级 → fail
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["密探"])).status, "fail");
    // 两组各中其一 → pass
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["魔法师", "密探"])).status, "pass");
    assert.equal(evaluateTagFilter({ content: "x", tags: content }, reader(["暗语", "密探"])).status, "pass");
  });

  it("多级与运算：分挂三级的 A/B/C 必须全部持有", () => {
    const abc = mount(["魔法师", 1], ["密探", 2], ["王室", 3]);
    assert.equal(
      evaluateTagFilter({ content: 1, tags: abc }, reader(["魔法师", "密探", "王室"])).status,
      "pass",
    );
    assert.equal(
      evaluateTagFilter({ content: 1, tags: abc }, reader(["魔法师", "密探"])).status,
      "fail",
    );
  });

  it("无 TAG = 恒通过，matched 为空（含空内容合法放行）", () => {
    const r = evaluateTagFilter({ content: null, tags: [] }, reader([]));
    assert.equal(r.status, "pass");
    assert.equal(r.content, null);
    assert.deepEqual(r.matched, []);
  });

  it("空等级组无约束：只挂一级时其余级不参与判定", () => {
    const r = evaluateTagFilter({ content: "x", tags: mount(["魔法师", 1]) }, reader(["魔法师"]));
    assert.equal(r.status, "pass");
  });

  it("pass 原样返回 content 引用，fail 返回 null", () => {
    const value = { hp: 50 };
    const ok = evaluateTagFilter({ content: value, tags: mount(["魔法师", 1]) }, reader(["魔法师"]));
    assert.equal(ok.content, value);
    const no = evaluateTagFilter({ content: value, tags: mount(["魔法师", 1]) }, reader([]));
    assert.equal(no.status, "fail");
    assert.equal(no.content, null);
  });

  it("等级越界拒绝（1-20 封闭）", () => {
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: mount(["魔法师", 21]) }, reader(["魔法师"])),
      RangeError,
    );
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: mount(["魔法师", 0]) }, reader(["魔法师"])),
      RangeError,
    );
    // 20 级组合法（系统全知独占）：普通读者持有同名 TAG 也可命中
    assert.equal(
      evaluateTagFilter({ content: 1, tags: mount(["魔法师", 20]) }, reader(["魔法师"])).status,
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
    assert.equal(evaluateTagFilter({ content: 1, tags: low }, w2).status, "pass");
    assert.equal(evaluateTagFilter({ content: 1, tags: high }, w2).status, "fail");
  });

  it("逐级穿透：权重 1..19 覆盖到对应级，永不穿透 20 级", () => {
    for (let weight = 1; weight <= MAX_OMNISCIENCE_WEIGHT; weight++) {
      const covered = mount(["魔法师", weight]);
      assert.equal(
        evaluateTagFilter({ content: 1, tags: covered }, reader([], { omniscienceWeight: weight })).status,
        "pass",
        `权重 ${weight} 应覆盖 ${weight} 级`,
      );
      if (weight < MAX_TAG_LEVEL) {
        const uncovered = mount(["魔法师", weight + 1]);
        assert.equal(
          evaluateTagFilter({ content: 1, tags: uncovered }, reader([], { omniscienceWeight: weight })).status,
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
      ).status,
      "fail",
    );
  });

  it("匹配扁平：多个等级组被覆盖，matched 中全知只出现一次", () => {
    const tags = mount(["魔法师", 1], ["密探", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader([], { omniscienceWeight: 19 }));
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [OMNISCIENT_TAG]);
  });

  it("系统全知（权重 19 + 持系统全知）穿透 1-20 级全部非空组", () => {
    const tags = mount(["魔法师", 1], ["王室", 16], ["密探", MAX_TAG_LEVEL]);
    const gm = reader([SYSTEM_OMNISCIENT_TAG], { omniscienceWeight: MAX_OMNISCIENCE_WEIGHT });
    const r = evaluateTagFilter({ content: 1, tags }, gm);
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [OMNISCIENT_TAG, SYSTEM_OMNISCIENT_TAG].sort());
  });

  it("强制全知（兼容别名）同样独占 20 级，matched 报别名本身", () => {
    const tags = mount(["王室", MAX_TAG_LEVEL]);
    const gm = reader([FORCE_OMNISCIENT_TAG], { omniscienceWeight: MAX_OMNISCIENCE_WEIGHT });
    const r = evaluateTagFilter({ content: 1, tags }, gm);
    assert.equal(r.status, "pass");
    // 只有 20 级组 → 叙事全知记号不出现，matched 报别名本身
    assert.deepEqual(r.matched, [FORCE_OMNISCIENT_TAG]);
  });

  it("系统全知只持 TAG 不配权重 19 时只穿透 20 级组（等级面由权重决定）", () => {
    assert.equal(
      evaluateTagFilter(
        { content: 1, tags: mount(["王室", MAX_TAG_LEVEL]) },
        reader([SYSTEM_OMNISCIENT_TAG]),
      ).status,
      "pass",
    );
    assert.equal(
      evaluateTagFilter({ content: 1, tags: mount(["魔法师", 1]) }, reader([SYSTEM_OMNISCIENT_TAG])).status,
      "fail",
    );
  });

  it("权重 0 = 常规角色；tags 集挂字面全知无覆盖效果", () => {
    const tags = mount(["魔法师", 1]);
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([])).status, "fail");
    assert.equal(evaluateTagFilter({ content: 1, tags }, reader([OMNISCIENT_TAG])).status, "fail");
  });

  it("无 TAG 内容不追加虚拟挂载，任何权重下恒通过且 matched 为空", () => {
    const r = evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 19 }));
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, []);
  });

  it("权重越界拒绝（0-19 整数）", () => {
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 20 })),
      RangeError,
    );
    assert.throws(
      () => evaluateTagFilter({ content: 1, tags: [] }, reader([], { omniscienceWeight: 1.5 })),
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
    const r = evaluateTagFilter({ content: 1, tags }, reader(["C01", "魔法师"], { categoryInstances: instances }));
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, ["cid", "魔法师"]);
  });

  it("channel / location 实例同样归一化", () => {
    const tags = mount(["ch-3", 1], ["酒馆", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["ch-3", "酒馆"], { categoryInstances: instances }));
    assert.deepEqual(r.matched, ["channel", "location"]);
  });

  it("未登记为实例的同名按字面 TAG 处理", () => {
    const tags = mount(["C99", 1]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["C99"], { categoryInstances: instances }));
    assert.deepEqual(r.matched, ["C99"]);
  });

  it("matched 去重排序（同名多处命中只出一次）", () => {
    const tags = mount(["魔法师", 1], ["魔法师", 2]);
    const r = evaluateTagFilter({ content: 1, tags }, reader(["魔法师"]));
    assert.deepEqual(r.matched, ["魔法师"]);
  });

  it("任意未预登记自由 TAG 名直接参与判定与 matched 输出", () => {
    const tags = mount(["未登记自由TAG", 2]);
    assert.equal(evaluateTagFilter({ content: "ok", tags }, reader([])).status, "fail");
    const hit = evaluateTagFilter({ content: "ok", tags }, reader(["未登记自由TAG"]));
    assert.equal(hit.status, "pass");
    assert.equal(hit.content, "ok");
    assert.deepEqual(hit.matched, ["未登记自由TAG"]);
  });
});
