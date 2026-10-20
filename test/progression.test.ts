import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileProgression, expForLevel, levelForExp, settleLevelChange } from "../src/vars/progression.js";
import { collectAllocatable } from "../src/application/upgradeEffects.js";
import { parseVarsTemplate, type VarsTemplate } from "../src/vars/template.js";
import { TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";

// ---------------------------------------------------------------------------
// 进度配置纯逻辑：分段曲线正查/反查、expPath 解析、校验口径（零 IO）。
// ---------------------------------------------------------------------------

const CURVE = [
  { untilLevel: 10, perLevel: 10 },
  { untilLevel: 30, perLevel: 100 },
  { untilLevel: null, perLevel: 1000 },
];

function templateWithExp(): VarsTemplate {
  const raw = JSON.parse(JSON.stringify(TEST_VARS_TEMPLATE_RAW)) as {
    character: { children: Record<string, unknown> };
  };
  raw.character.children["exp"] = "number";
  raw.character.children["profile"] = { children: { age: "number" } };
  raw.character.children["stats"] = {
    children: {
      HP: { children: { origin: "number", max: "number", current: "number" } },
      magic: { children: { fire: { children: { origin: "number" } } } },
    },
  };
  return parseVarsTemplate(raw);
}

const CONFIG = {
  expPath: "characters.{cid}.vars.exp",
  curve: CURVE,
  pointsPerLevel: 3,
  perPoint: 1,
  downgrade: "keep",
};

describe("经验曲线：累计阈值分段反查", () => {
  it("起始 1 级 0 经验；段内每级计费；跨段累计", () => {
    const cases: [number, number][] = [
      [0, 1],
      [9, 1],
      [10, 2],
      [89, 9],
      [90, 10],
      [189, 10],
      [190, 11],
      [2090, 30],
      [2090 + 999, 30],
      [3090, 31],
    ];
    for (const [exp, level] of cases) assert.equal(levelForExp(CURVE, exp), level, `exp=${exp}`);
  });

  it("一级一阈值 = 每段只覆盖一级；有限曲线封顶末级", () => {
    const perLevel = [{ untilLevel: 2, perLevel: 5 }, { untilLevel: 3, perLevel: 7 }];
    assert.equal(levelForExp(perLevel, 4), 1);
    assert.equal(levelForExp(perLevel, 5), 2);
    assert.equal(levelForExp(perLevel, 11), 2);
    assert.equal(levelForExp(perLevel, 12), 3);
    assert.equal(levelForExp(perLevel, 999999), 3, "有限曲线超出 = 封顶");
  });

  it("expForLevel 与 levelForExp 互逆（含段边界）", () => {
    for (const level of [1, 2, 10, 11, 30, 31, 50]) {
      assert.equal(levelForExp(CURVE, expForLevel(CURVE, level)), level, `level=${level}`);
    }
    assert.equal(expForLevel(CURVE, 10), 90);
    assert.equal(expForLevel(CURVE, 11), 190);
    assert.equal(expForLevel(CURVE, 30), 2090);
    assert.throws(() => expForLevel([{ untilLevel: 3, perLevel: 5 }], 4), /未覆盖等级/);
  });

  it("非有限经验拒绝；负数按 0 处理", () => {
    assert.throws(() => levelForExp(CURVE, Number.NaN), /有限数值/);
    assert.equal(levelForExp(CURVE, -50), 1);
  });
});

describe("可加点属性枚举", () => {
  it("只列 stats 下名为 origin 的 number 末端（有实例），带 max/current 同层值", () => {
    const tpl = templateWithExp();
    const instance = {
      stats: {
        HP: { origin: { value: 10, tags: [] }, max: { value: 20, tags: [] }, current: { value: 15, tags: [] } },
        magic: { fire: { origin: { value: 3, tags: [] } } },
      },
    };
    assert.deepEqual(collectAllocatable(tpl.characterVars, instance), [
      { target: "HP", origin: 10, max: 20, current: 15 },
      { target: "magic.fire", origin: 3 },
    ]);
    assert.deepEqual(collectAllocatable(tpl.characterVars, {}), []);
  });
});

describe("progression 配置校验", () => {
  it("合法配置编译：过期路径保存 vars 相对路径，缺省值补齐", () => {
    const cfg = compileProgression(CONFIG, templateWithExp());
    assert.equal(cfg.expVarsPath, "exp");
    assert.equal(cfg.pointsPerLevel, 3);
    assert.equal(cfg.perPoint, 1);
    assert.equal(cfg.downgrade, "keep");
    assert.equal(cfg.skillOptions, 3, "技能候选数缺省 3");
    assert.equal(cfg.skillChoices, 1, "二次选择缺省 1");
  });

  it("技能流程参数：skillOptions 可 0（不做技能）；skillChoices 只支持 1", () => {
    const tpl = templateWithExp();
    assert.equal(compileProgression({ ...CONFIG, skillOptions: 0 }, tpl).skillOptions, 0);
    assert.equal(compileProgression({ ...CONFIG, skillOptions: 5, skillChoices: 1 }, tpl).skillOptions, 5);
    assert.throws(
      () => compileProgression({ ...CONFIG, skillChoices: 2, skillOptions: 3 }, tpl),
      /只支持 1/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, skillOptions: 1, skillChoices: 2 }, tpl),
      /只支持 1/,
    );
  });

  it("expPath 与 curve 必须成对", () => {
    assert.throws(() => compileProgression({ expPath: CONFIG.expPath }, templateWithExp()), /必须同时给出/);
    assert.throws(() => compileProgression({ curve: CURVE }, templateWithExp()), /必须同时给出/);
  });

  it("expPath 形状/未声明/容器/数组 一律拒装", () => {
    const tpl = templateWithExp();
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.C0.vars.exp" }, tpl),
      /必须形如/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.vars.nosuch" }, tpl),
      /未在变量模板中声明/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.vars.profile" }, tpl),
      /必须解析到 number 末端/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.vars.level.current" }, tpl),
      /未在变量模板中声明/,
      "系统分支不在作者子树内",
    );
  });

  it("曲线严格递增、null 只能末段", () => {
    const tpl = templateWithExp();
    assert.throws(
      () => compileProgression({ ...CONFIG, curve: [{ untilLevel: 5, perLevel: 10 }, { untilLevel: 5, perLevel: 20 }] }, tpl),
      /严格递增/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, curve: [{ untilLevel: null, perLevel: 10 }, { untilLevel: 30, perLevel: 20 }] }, tpl),
      /只能是最后一段/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, curve: [{ untilLevel: 10, perLevel: 0 }] }, tpl),
      /perLevel/,
    );
  });
});

describe("settleLevelChange（事件式发点纯函数）", () => {
  const cfg = { pointsPerLevel: 3, downgrade: "keep" as const };
  const before = { level: { current: 1, upgraded: 1 }, bonus: 5 };

  it("等级增加才发点：credit = floor(new − max(old, upgraded)) × pointsPerLevel", () => {
    assert.deepEqual(settleLevelChange(cfg, before, 4), {
      level: { current: 4, upgraded: 1 },
      bonus: 14,
      credit: 9,
    });
    assert.equal(settleLevelChange(cfg, before, 1).credit, 0, "同级不发");
    assert.equal(settleLevelChange(cfg, before, 0).credit, 0, "降级不发（keep 不动 upgraded）");
  });

  it("已处理水位参与基线：upgraded 追平 current 后不再重复发", () => {
    const settled = { level: { current: 4, upgraded: 1 }, bonus: 14 };
    assert.equal(settleLevelChange(cfg, settled, 4).credit, 0, "同级重写不发");
    assert.equal(settleLevelChange(cfg, settled, 5).credit, 3, "从 max(current, upgraded) 起算");
  });

  it("regrant 降级把 upgraded 下调到新等级（不产生负额度）；keep 不动", () => {
    const settled = { level: { current: 4, upgraded: 4 }, bonus: 14 };
    assert.deepEqual(settleLevelChange({ ...cfg, downgrade: "regrant" }, settled, 2), {
      level: { current: 2, upgraded: 2 },
      bonus: 14,
      credit: 0,
    });
    assert.deepEqual(settleLevelChange(cfg, settled, 2).level, { current: 2, upgraded: 4 });
    // 重修再升：regrant 下 upgraded 已降到 2 → 3 级发 1 级额度
    assert.equal(
      settleLevelChange({ ...cfg, downgrade: "regrant" }, { level: { current: 2, upgraded: 2 }, bonus: 14 }, 3).credit,
      3,
    );
  });
});
