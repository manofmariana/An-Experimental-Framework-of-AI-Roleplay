import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BONUS_TAG,
  FAPPEAR_TAG,
  FORCE_OMNISCIENT_TAG,
  SYSTEM_OMNISCIENT_TAG,
  SYSTEM_TAG_NAMES,
  TAG_CATEGORIES,
  UPGRADE_TAG,
  isSystemOmniscientTag,
} from "../src/tags/registry.js";
import {
  appendTagChainsExact,
  applyTagDelta,
  applyTagDetags,
  applyTagExtend,
  chainSignature,
  evaluateTagFilter,
  extendAllChains,
  isProperSubsetChain,
  mergeTagChainsSubset,
  normalizeHostTagExtend,
  normalizeTagChain,
  normalizeTagChains,
  normalizeTagExtend,
  type ReaderScope,
  type TagChains,
} from "../src/tags/evaluate.js";

// ---------------------------------------------------------------------------
// 测试基建
// ---------------------------------------------------------------------------

function reader(tags: string[], extra?: Partial<ReaderScope>): ReaderScope {
  return { tags: new Set(tags), ...extra };
}

// ---------------------------------------------------------------------------
// 注册表常量
// ---------------------------------------------------------------------------

describe("TAG_CATEGORIES / SYSTEM_TAG_NAMES", () => {
  it("开放类别固定为 cid/channel/location，且全部列在 SYSTEM_TAG_NAMES 中", () => {
    assert.deepEqual([...TAG_CATEGORIES], ["cid", "channel", "location"]);
    for (const cat of TAG_CATEGORIES) {
      assert.ok(SYSTEM_TAG_NAMES.includes(cat));
    }
  });

  it("系统全知与兼容别名判定正确，且不包含已移除的字面全知", () => {
    const names = new Set<string>(SYSTEM_TAG_NAMES);
    assert.ok(names.has(SYSTEM_OMNISCIENT_TAG));
    assert.ok(names.has(FORCE_OMNISCIENT_TAG));
    assert.ok(names.has(UPGRADE_TAG));
    assert.ok(names.has(BONUS_TAG));
    assert.ok(names.has(FAPPEAR_TAG));
    assert.ok(!names.has("全知"));
    assert.equal(isSystemOmniscientTag(SYSTEM_OMNISCIENT_TAG), true);
    assert.equal(isSystemOmniscientTag(FORCE_OMNISCIENT_TAG), true);
    assert.equal(isSystemOmniscientTag("全知"), false);
    assert.equal(isSystemOmniscientTag("vis"), false);
  });
});

// ---------------------------------------------------------------------------
// DNF 基础求值
// ---------------------------------------------------------------------------

describe("evaluateTagFilter DNF 求值", () => {
  const secretChains: TagChains = [
    ["王室：秘密"],
    ["王室成员"],
    ["国王寝宫", "医术>50"],
  ];

  it("多链析取、链内合取：覆盖各类读者原型", () => {
    const content = { secret: "poison" };

    const insider = evaluateTagFilter({ content, tags: secretChains }, reader(["王室：秘密"]));
    assert.equal(insider.status, "pass");
    assert.equal(insider.content, content);
    assert.deepEqual(insider.matched, ["王室：秘密"]);
    assert.deepEqual(insider.unmatched, ["医术>50", "国王寝宫", "王室成员"]);

    const royal = evaluateTagFilter({ content, tags: secretChains }, reader(["王室成员"]));
    assert.equal(royal.status, "pass");
    assert.deepEqual(royal.matched, ["王室成员"]);

    const physician = evaluateTagFilter(
      { content, tags: secretChains },
      reader(["国王寝宫", "医术>50"]),
    );
    assert.equal(physician.status, "pass");
    assert.deepEqual(physician.matched, ["医术>50", "国王寝宫"]);
    assert.deepEqual(physician.unmatched, ["王室成员", "王室：秘密"]);

    const guard = evaluateTagFilter({ content, tags: secretChains }, reader(["国王寝宫"]));
    assert.equal(guard.status, "fail");
    assert.equal(guard.content, null);
    assert.deepEqual(guard.matched, ["国王寝宫"]);
    assert.deepEqual(guard.unmatched, ["医术>50", "王室成员", "王室：秘密"]);

    const healerOutside = evaluateTagFilter({ content, tags: secretChains }, reader(["医术>50"]));
    assert.equal(healerOutside.status, "fail");
    assert.equal(healerOutside.content, null);
    assert.deepEqual(healerOutside.matched, ["医术>50"]);

    const stranger = evaluateTagFilter({ content, tags: secretChains }, reader(["平民"]));
    assert.equal(stranger.status, "fail");
    assert.deepEqual(stranger.matched, []);
    assert.deepEqual(stranger.unmatched, ["医术>50", "国王寝宫", "王室成员", "王室：秘密"]);
  });

  it("广播语义：空外层 [] 与显式空链 [[]] 恒通过且 matched/unmatched 均为空", () => {
    const empty = evaluateTagFilter({ content: null, tags: [] }, reader([]));
    assert.equal(empty.status, "pass");
    assert.equal(empty.content, null);
    assert.deepEqual(empty.matched, []);
    assert.deepEqual(empty.unmatched, []);

    const explicitEmpty = evaluateTagFilter({ content: "hi", tags: [[]] }, reader([]));
    assert.equal(explicitEmpty.status, "pass");
    assert.equal(explicitEmpty.content, "hi");
    assert.deepEqual(explicitEmpty.matched, []);
    assert.deepEqual(explicitEmpty.unmatched, []);
  });

  it("无感知层 TAG 依赖：懂英语的盲人仍可放行 [[\"英语\"]]", () => {
    const r = evaluateTagFilter({ content: "text", tags: [["英语"]] }, reader(["英语", "失明"]));
    assert.equal(r.status, "pass");
    assert.equal(r.content, "text");
    assert.deepEqual(r.matched, ["英语"]);
    assert.deepEqual(r.unmatched, []);
  });

  it("空 TAG 名拒绝", () => {
    assert.throws(() => normalizeTagChain([""]), RangeError);
    assert.throws(() => evaluateTagFilter({ content: "x", tags: [["vis", ""]] }, reader(["vis"])), RangeError);
    assert.throws(() => extendAllChains([["vis"]], ""), RangeError);
  });
});

// ---------------------------------------------------------------------------
// matched / unmatched 对称性与开放类别归一化
// ---------------------------------------------------------------------------

describe("matched / unmatched 对称性与开放类别归一化", () => {
  const instances = {
    cid: new Set(["C01", "C02"]),
    channel: new Set(["ch-3"]),
    location: new Set(["酒馆"]),
  };

  it("发光水晶：pass 与 fail 均满足 matched ∪ unmatched = 全集且互斥", () => {
    const crystal: TagChains = [
      ["C01"],
      ["酒馆", "感光"],
      ["酒馆", "辨识", "xvis"],
    ];

    const blindSensitive = evaluateTagFilter(
      { content: "glow", tags: crystal },
      reader(["酒馆", "感光"], { categoryInstances: instances }),
    );
    assert.equal(blindSensitive.status, "pass");
    assert.deepEqual(blindSensitive.matched, ["location", "感光"]);
    assert.deepEqual(blindSensitive.unmatched, ["cid", "xvis", "辨识"]);

    const normalAtTavern = evaluateTagFilter(
      { content: "glow", tags: crystal },
      reader(["酒馆", "辨识"], { categoryInstances: instances }),
    );
    assert.equal(normalAtTavern.status, "fail");
    assert.equal(normalAtTavern.content, null);
    assert.deepEqual(normalAtTavern.matched, ["location", "辨识"]);
    assert.deepEqual(normalAtTavern.unmatched, ["cid", "xvis", "感光"]);

    const fullSight = evaluateTagFilter(
      { content: "glow", tags: crystal },
      reader(["酒馆", "辨识", "xvis"], { categoryInstances: instances }),
    );
    assert.equal(fullSight.status, "pass");
    assert.deepEqual(fullSight.matched, ["location", "xvis", "辨识"]);
    assert.deepEqual(fullSight.unmatched, ["cid", "感光"]);
  });

  it("匕首：属主走 cid 链放行，旁观者缺 xvis 被拒", () => {
    const dagger: TagChains = [
      ["C01"],
      ["酒馆", "辨识", "xvis"],
    ];

    const owner = evaluateTagFilter(
      { content: "dagger", tags: dagger },
      reader(["C01"], { categoryInstances: instances }),
    );
    assert.equal(owner.status, "pass");
    assert.deepEqual(owner.matched, ["cid"]);
    assert.deepEqual(owner.unmatched, ["location", "xvis", "辨识"]);

    const bystander = evaluateTagFilter(
      { content: "dagger", tags: dagger },
      reader(["酒馆", "辨识"], { categoryInstances: instances }),
    );
    assert.equal(bystander.status, "fail");
    assert.deepEqual(bystander.matched, ["location", "辨识"]);
    assert.deepEqual(bystander.unmatched, ["cid", "xvis"]);
  });

  it("channel / location / cid 实例归一化，未登记同名按字面处理", () => {
    const r = evaluateTagFilter(
      { content: 1, tags: [["ch-3", "酒馆"], ["C02", "C99"]] },
      reader(["ch-3", "酒馆", "C99"], { categoryInstances: instances }),
    );
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, ["C99", "channel", "location"]);
    assert.deepEqual(r.unmatched, ["cid"]);
  });
});

// ---------------------------------------------------------------------------
// 系统全知与强制全知
// ---------------------------------------------------------------------------

describe("系统全知 / 强制全知", () => {
  it("系统全知恒穿透任意非空链且 unmatched 恒为空", () => {
    const tags: TagChains = [["王室：秘密"], ["国王寝宫", "医术>50"]];
    const r = evaluateTagFilter({ content: "secret", tags }, reader([SYSTEM_OMNISCIENT_TAG]));
    assert.equal(r.status, "pass");
    assert.equal(r.content, "secret");
    assert.deepEqual(r.matched, [SYSTEM_OMNISCIENT_TAG]);
    assert.deepEqual(r.unmatched, []);
  });

  it("强制全知（兼容别名）同样恒穿透且报别名本身", () => {
    const r = evaluateTagFilter({ content: "secret", tags: [["秘境"]] }, reader([FORCE_OMNISCIENT_TAG]));
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [FORCE_OMNISCIENT_TAG]);
    assert.deepEqual(r.unmatched, []);
  });

  it("系统全知自然命中普通内容时不额外附加全知记号", () => {
    const r = evaluateTagFilter(
      { content: "plain", tags: [["公共"]] },
      reader([SYSTEM_OMNISCIENT_TAG, "公共"]),
    );
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, ["公共"]);
    assert.deepEqual(r.unmatched, []);
  });

  it("系统全知对跨别名内容记号可直接命中，不重复追加自身记号", () => {
    const r = evaluateTagFilter(
      { content: "sys", tags: [[FORCE_OMNISCIENT_TAG]] },
      reader([SYSTEM_OMNISCIENT_TAG]),
    );
    assert.equal(r.status, "pass");
    assert.deepEqual(r.matched, [FORCE_OMNISCIENT_TAG]);
    assert.deepEqual(r.unmatched, []);
  });

  it("系统全知与强制全知均不可被 applyTagDetags 剥离", () => {
    const base: TagChains = [[SYSTEM_OMNISCIENT_TAG, "vis"], [FORCE_OMNISCIENT_TAG, "aud"]];
    const out = applyTagDetags(base, [SYSTEM_OMNISCIENT_TAG, FORCE_OMNISCIENT_TAG, "vis"]);
    assert.deepEqual(out, [[SYSTEM_OMNISCIENT_TAG], [FORCE_OMNISCIENT_TAG, "aud"]]);
  });
});

// ---------------------------------------------------------------------------
// 链归一化与合并代数
// ---------------------------------------------------------------------------

describe("normalize / merge / append", () => {
  it("normalizeTagChain 去重保序，chainSignature 与顺序无关", () => {
    assert.deepEqual(normalizeTagChain(["B", "A", "B", "C"]), ["B", "A", "C"]);
    assert.equal(chainSignature(["B", "A"]), chainSignature(["A", "B"]));
    assert.deepEqual(normalizeTagChains([["B", "A"], ["A", "B"], ["C"]]), [["B", "A"], ["C"]]);
  });

  it("isProperSubsetChain：空链永不被视作真子集", () => {
    assert.equal(isProperSubsetChain(["A", "B"], ["A", "B", "C"]), true);
    assert.equal(isProperSubsetChain(["A", "B"], ["A", "B"]), false);
    assert.equal(isProperSubsetChain([], ["A", "B"]), false);
  });

  it("mergeTagChainsSubset：吞并真子集，保留无关链与显式空链", () => {
    assert.deepEqual(mergeTagChainsSubset([["A", "B"]], [["A", "B", "C"]]), [["A", "B", "C"]]);
    assert.deepEqual(mergeTagChainsSubset([["cid"]], [["location", "aud"]]), [["cid"], ["location", "aud"]]);
    assert.deepEqual(mergeTagChainsSubset([[]], [["A", "B"]]), [[], ["A", "B"]]);
    assert.deepEqual(mergeTagChainsSubset([], [["A", "B"]]), [["A", "B"]]);
    assert.deepEqual(mergeTagChainsSubset([], []), []);
  });

  it("appendTagChainsExact：保留真子集，仅去重完全相同的集合", () => {
    assert.deepEqual(
      appendTagChainsExact([["A", "B"]], [["A", "B", "C"], ["B", "A"]]),
      [["A", "B"], ["A", "B", "C"]],
    );
  });
});

// ---------------------------------------------------------------------------
// 扩链规则与 detags
// ---------------------------------------------------------------------------

describe("normalizeTagExtend / applyTagExtend", () => {
  it("支持字典简写与规则数组两种输入，并规范化排序去重", () => {
    assert.deepEqual(
      normalizeTagExtend({ 辨识: ["xvis", "xvis"] }),
      [{ when: ["辨识"], add: ["xvis"] }],
    );
    assert.deepEqual(
      normalizeTagExtend([
        { when: "vis", add: ["真视"] },
        { when: ["酒馆", "辨识", "酒馆"], add: ["xvis", "感光"] },
      ]),
      [
        { when: ["vis"], add: ["真视"] },
        { when: ["辨识", "酒馆"], add: ["xvis", "感光"] },
      ],
    );
  });

  it("支持全渠道锁（\"\" 与 when: []），并拒绝空 add、含空串的非空 when 及系统全知", () => {
    assert.deepEqual(normalizeTagExtend({ "": ["真视", "真视"] }), [{ when: [], add: ["真视"] }]);
    assert.deepEqual(normalizeTagExtend([{ when: "", add: ["真视"] }]), [{ when: [], add: ["真视"] }]);
    assert.deepEqual(normalizeTagExtend([{ when: [], add: ["真视"] }]), [{ when: [], add: ["真视"] }]);
    assert.throws(() => normalizeTagExtend([{ when: ["", "vis"], add: ["xvis"] }]), RangeError);
    assert.throws(() => normalizeTagExtend([{ when: ["vis"], add: [] }]), RangeError);
    assert.throws(() => normalizeTagExtend([{ when: [""], add: ["xvis"] }]), RangeError);
    assert.throws(() => normalizeTagExtend({ [SYSTEM_OMNISCIENT_TAG]: ["xvis"] }), Error);
    assert.throws(() => normalizeTagExtend([{ when: [FORCE_OMNISCIENT_TAG], add: ["xvis"] }]), Error);
  });

  it("全渠道锁：锁定全部既有链、显式空链 [[]] 与广播 []，且豁免系统全知链", () => {
    const lockRules = normalizeTagExtend({ "": ["真视"] });
    assert.deepEqual(
      applyTagExtend([["C01"], ["loc_A", "vis"]], lockRules),
      [["C01", "真视"], ["loc_A", "vis", "真视"]],
    );
    assert.deepEqual(applyTagExtend([[]], lockRules), [["真视"]]);
    assert.deepEqual(applyTagExtend([], lockRules), [["真视"]]);
    assert.deepEqual(
      applyTagExtend(
        [["C01"], [SYSTEM_OMNISCIENT_TAG], [FORCE_OMNISCIENT_TAG], [SYSTEM_OMNISCIENT_TAG, "vis"]],
        lockRules,
      ),
      [["C01", "真视"], [SYSTEM_OMNISCIENT_TAG], [FORCE_OMNISCIENT_TAG], [SYSTEM_OMNISCIENT_TAG, "vis"]],
    );
    assert.deepEqual(
      applyTagExtend(
        [["C01"], ["loc_A", "vis"]],
        normalizeTagExtend([
          { when: [], add: ["真视"] },
          { when: ["vis"], add: ["感光"] },
        ]),
      ),
      [["C01", "真视"], ["loc_A", "vis", "真视", "感光"]],
    );
  });

  it("normalizeHostTagExtend 支持路径字典与规则数组，并拒绝非空纯空白 path", () => {
    assert.deepEqual(
      normalizeHostTagExtend({
        "": { "": ["真视"] },
        items: [{ when: "vis", add: ["透视"] }, { when: [], add: ["解封"] }],
        "workingset[*].inner": { aud: ["静默"] },
      }),
      [
        { path: "", when: [], add: ["真视"] },
        { path: "items", when: ["vis"], add: ["透视"] },
        { path: "items", when: [], add: ["解封"] },
        { path: "workingset[*].inner", when: ["aud"], add: ["静默"] },
      ],
    );
    assert.deepEqual(
      normalizeHostTagExtend([
        { path: "", when: ["vis"], add: ["真视"] },
        { path: "long_term_memory", when: [], add: ["解封"] },
      ]),
      [
        { path: "", when: ["vis"], add: ["真视"] },
        { path: "long_term_memory", when: [], add: ["解封"] },
      ],
    );
    assert.throws(() => normalizeHostTagExtend([{ path: "   ", when: [], add: ["真视"] }]), RangeError);
    assert.throws(() => normalizeHostTagExtend({ "  \t ": { vis: ["真视"] } }), RangeError);
    assert.throws(() => normalizeHostTagExtend([{ path: "items", when: ["", "vis"], add: ["真视"] }]), RangeError);
    assert.throws(() => normalizeHostTagExtend([{ path: "items", when: [], add: [] }]), RangeError);
    assert.throws(
      () => normalizeHostTagExtend([{ path: "items", when: [SYSTEM_OMNISCIENT_TAG], add: ["真视"] }]),
      Error,
    );
  });

  it("不透明包裹与潜行规则：仅就地扩充命中链，不碰其他链且不新建链", () => {
    const bagRules = normalizeTagExtend({ 辨识: ["xvis"] });
    assert.deepEqual(
      applyTagExtend([["C01"], ["酒馆", "辨识"]], bagRules),
      [["C01"], ["酒馆", "辨识", "xvis"]],
    );

    const stealthRules = normalizeTagExtend({ vis: ["真视"] });
    assert.deepEqual(
      applyTagExtend([["C01"], ["酒馆", "aud"], ["酒馆", "vis"]], stealthRules),
      [["C01"], ["酒馆", "aud"], ["酒馆", "vis", "真视"]],
    );
    assert.deepEqual(applyTagExtend([], stealthRules), []);
    assert.deepEqual(applyTagExtend([[]], stealthRules), [[]]);
  });

  it("多条规则叠加满足交换律与结合律", () => {
    const base: TagChains = [["A", "B"]];
    const r1 = { when: ["A"], add: ["X"] };
    const r2 = { when: ["B"], add: ["Y"] };
    const r3 = { when: ["A", "B"], add: ["Z"] };

    const ab = applyTagExtend(base, [r1, r2, r3]);
    const ba = applyTagExtend(base, [r3, r2, r1]);
    const step = applyTagExtend(applyTagExtend(base, [r1]), [r2, r3]);
    assert.deepEqual(chainSignature(ab[0] ?? []), chainSignature(ba[0] ?? []));
    assert.deepEqual(chainSignature(ab[0] ?? []), chainSignature(step[0] ?? []));
  });
});

describe("applyTagDetags / extendAllChains / applyTagDelta", () => {
  it("applyTagDetags 从多链中剥离指定 TAG，单 TAG 链剥空保留 [] 广播", () => {
    assert.deepEqual(
      applyTagDetags([["A", "B", "C"], ["E", "B", "C"]], ["B"]),
      [["A", "C"], ["E", "C"]],
    );
    assert.deepEqual(applyTagDetags([["B"]], ["B"]), [[]]);
  });

  it("extendAllChains：空集返回 [[tag]]，非空集追加到每条链", () => {
    assert.deepEqual(extendAllChains([], FAPPEAR_TAG), [[FAPPEAR_TAG]]);
    assert.deepEqual(extendAllChains([["cid"]], UPGRADE_TAG), [["cid", UPGRADE_TAG]]);
  });

  it("applyTagDelta 按 add → detag → extend 顺序组合变换", () => {
    const rules = normalizeTagExtend({ C: ["D"] });
    const exact = applyTagDelta([["A", "B"]], [["A", "B", "C"]], ["B"], rules);
    assert.deepEqual(exact, [["A"], ["A", "C", "D"]]);

    const subset = applyTagDelta([["A", "B"]], [["A", "B", "C"]], ["B"], rules, { subsetMerge: true });
    assert.deepEqual(subset, [["A", "C", "D"]]);
  });
});
