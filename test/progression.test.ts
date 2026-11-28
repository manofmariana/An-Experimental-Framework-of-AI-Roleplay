import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileFormula } from "../src/shared/formula.js";
import {
  allocDeltaOf,
  compileProgression,
  consumeExp,
  expToNext,
  gateState,
  settleLevelChange,
} from "../src/vars/progression.js";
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

/** stats.MP.origin 是从动末端（formula），用于拒绝用例。 */
function templateWithDerivedOrigin(): VarsTemplate {
  const raw = JSON.parse(JSON.stringify(TEST_VARS_TEMPLATE_RAW)) as {
    character: { children: Record<string, unknown> };
  };
  raw.character.children["exp"] = "number";
  raw.character.children["stats"] = {
    children: {
      HP: { children: { origin: "number" } },
      MP: { children: { origin: { valueType: "number", formula: { expr: "1" } } } },
    },
  };
  return parseVarsTemplate(raw);
}

const CONFIG = {
  expPath: "characters.{cid}.exp",
  curve: CURVE,
  pointsPerLevel: 3,
  perPoint: 1,
  downgrade: "keep",
};

describe("经验曲线：等级内相对经验", () => {
  it("expToNext 按目标等级取段：1→2/2→3 各 10，3→4 起 100，30→31 起 1000", () => {
    assert.equal(expToNext(CURVE, 1), 10);
    assert.equal(expToNext(CURVE, 2), 10);
    assert.equal(expToNext(CURVE, 9), 10);
    assert.equal(expToNext(CURVE, 10), 100);
    assert.equal(expToNext(CURVE, 29), 100);
    assert.equal(expToNext(CURVE, 30), 1000);
    assert.throws(() => expToNext([{ untilLevel: 3, perLevel: 5 }], 3), /未覆盖等级/);
  });

  it("consumeExp 溢出升级并结转余数；一次多级", () => {
    assert.deepEqual(consumeExp(CURVE, 1, 0), { level: 1, exp: 0, gained: 0 });
    assert.deepEqual(consumeExp(CURVE, 1, 9), { level: 1, exp: 9, gained: 0 });
    assert.deepEqual(consumeExp(CURVE, 1, 10), { level: 2, exp: 0, gained: 1 });
    assert.deepEqual(consumeExp(CURVE, 1, 25), { level: 3, exp: 5, gained: 2 });
    assert.deepEqual(consumeExp(CURVE, 1, 95), { level: 10, exp: 5, gained: 9 });
    assert.deepEqual(consumeExp(CURVE, 3, 250), { level: 11, exp: 80, gained: 8 });
    assert.deepEqual(consumeExp(CURVE, 30, 2500), { level: 32, exp: 500, gained: 2 });
  });

  it("非有限经验拒绝；负数按 0；溢出上限保护", () => {
    assert.throws(() => consumeExp(CURVE, 1, Number.NaN), /有限数值/);
    assert.deepEqual(consumeExp(CURVE, 1, -50), { level: 1, exp: 0, gained: 0 });
    assert.throws(() => consumeExp([{ untilLevel: null, perLevel: 1 }], 1, 20000), /溢出过大/);
  });
});

describe("加点目标表", () => {
  it("缺 allocate = legacy 展开 stats 子树的 origin 末端（perPoint 为每点增量）", () => {
    const cfg = compileProgression({ ...CONFIG, perPoint: 2 }, templateWithExp());
    assert.deepEqual(cfg.allocate, [
      { id: "HP", path: "characters.{cid}.stats.HP.origin", label: "HP", mode: { kind: "fixed", value: 2 } },
      { id: "magic.fire", path: "characters.{cid}.stats.magic.fire.origin", label: "magic.fire", mode: { kind: "fixed", value: 2 } },
    ]);
  });

  it("legacy 展开跳过从动 origin（不可写目标）", () => {
    const cfg = compileProgression(CONFIG, templateWithDerivedOrigin());
    assert.deepEqual(cfg.allocate, [
      { id: "HP", path: "characters.{cid}.stats.HP.origin", label: "HP", mode: { kind: "fixed", value: 1 } },
    ]);
  });

  it("显式 targets：label/mode 缺省补齐，dice 公式编译为无变量闭包，gate 规范化", () => {
    const cfg = compileProgression(
      {
        ...CONFIG,
        allocate: {
          targets: [
            { id: "HP", path: "characters.{cid}.stats.HP.origin", label: "生命", mode: { kind: "dice", expr: "1d8" } },
            { id: "MP", path: "characters.{cid}.stats.magic.fire.origin" },
            { id: "PENP", path: "characters.{cid}.stats.HP.current", mode: { kind: "fixed", value: -1 }, gate: { minLevel: 10 } },
          ],
        },
      },
      templateWithExp(),
    );
    assert.equal(cfg.allocate.length, 3);
    const hp = cfg.allocate[0]!;
    assert.equal(hp.label, "生命");
    assert.equal(hp.mode.kind, "dice");
    assert.deepEqual(hp.expr?.variables, []);
    assert.equal(hp.expr?.evaluate({}, () => 6), 6);
    const mp = cfg.allocate[1]!;
    assert.equal(mp.label, "MP");
    assert.deepEqual(mp.mode, { kind: "fixed", value: 1 });
    const penp = cfg.allocate[2]!;
    assert.deepEqual(penp.gate, { tags: [], minLevel: 10 });
  });

  it("path 未声明/容器/非 number 末端 一律拒装", () => {
    const tpl = templateWithExp();
    const compile = (targets: unknown[]) => () =>
      compileProgression({ ...CONFIG, allocate: { targets } }, tpl);
    assert.throws(compile([{ id: "HP", path: "characters.{cid}.stats.nosuch.origin" }]), /progression\.json：.*未在变量模板中声明/);
    assert.throws(compile([{ id: "HP", path: "characters.{cid}.stats.HP" }]), /必须解析到 number 末端/);
    assert.throws(compile([{ id: "HP", path: "characters.{cid}.stats.magic" }]), /必须解析到 number 末端/);
  });

  it("从动末端不可作为加点目标", () => {
    assert.throws(
      () =>
        compileProgression(
          { ...CONFIG, allocate: { targets: [{ id: "MP", path: "characters.{cid}.stats.MP.origin" }] } },
          templateWithDerivedOrigin(),
        ),
      /从动变量不可作为加点目标/,
    );
  });

  it("gate.tags 要求模板声明 tags 池（否则门控永远打不开）", () => {
    const tpl = templateWithExp();
    delete tpl.characterVars.children["tags"];
    assert.throws(
      () =>
        compileProgression(
          {
            ...CONFIG,
            allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", gate: { tags: ["aud"] } }] },
          },
          tpl,
        ),
      /使用 gate\.tags 需要变量模板声明 tags 池/,
    );
  });

  it("id 表内唯一；dice 表达式不得含变量标识符", () => {
    const tpl = templateWithExp();
    assert.throws(
      () =>
        compileProgression(
          {
            ...CONFIG,
            allocate: {
              targets: [
                { id: "HP", path: "characters.{cid}.stats.HP.origin" },
                { id: "HP", path: "characters.{cid}.stats.magic.fire.origin" },
              ],
            },
          },
          tpl,
        ),
      /id 重复/,
    );
    assert.throws(
      () =>
        compileProgression(
          {
            ...CONFIG,
            allocate: { targets: [{ id: "HP", path: "characters.{cid}.stats.HP.origin", mode: { kind: "dice", expr: "1d6 + atk" } }] },
          },
          tpl,
        ),
      /含变量标识符/,
    );
  });

  it("path 表内唯一", () => {
    assert.throws(
      () =>
        compileProgression(
          {
            ...CONFIG,
            allocate: {
              targets: [
                { id: "HP", path: "characters.{cid}.stats.HP.origin" },
                { id: "HP2", path: "characters.{cid}.stats.HP.origin" },
              ],
            },
          },
          templateWithExp(),
        ),
      /progression\.json：allocate\.targets 的 path 重复/,
    );
  });
});

describe("加点目标门槛 gateState", () => {
  it("缺省 gate = 恒启用；minLevel 未达给出文案", () => {
    assert.deepEqual(gateState(undefined, {}, { current: 1 }), { open: true });
    assert.deepEqual(gateState({ tags: [], minLevel: 10 }, {}, { current: 5 }), {
      open: false,
      reason: "需要等级 10",
    });
    assert.deepEqual(gateState({ tags: [], minLevel: 10 }, {}, { current: 10 }), { open: true });
  });

  it("tags 池命中（外壳与裸数组都兼容）", () => {
    const pool = { tags: { value: ["aud", "怒气值"], tags: [] } };
    assert.deepEqual(gateState({ tags: ["aud", "怒气值"] }, pool, { current: 1 }), { open: true });
    assert.deepEqual(gateState({ tags: ["aud"] }, { tags: ["aud"] }, { current: 1 }), { open: true });
    assert.deepEqual(gateState({ tags: ["怒气值", "missing"] }, pool, { current: 1 }), {
      open: false,
      reason: "需要 TAG：missing",
    });
  });

  it("不再看原始 attachtags：未进 tags 池 = 未持有", () => {
    const vars = {
      attachtags: { value: ["怒气值"], tags: [] },
      tags: { value: ["aud"], tags: [] },
      slot: { inner: { attachtags: ["怒气值"] } },
    };
    assert.deepEqual(gateState({ tags: ["怒气值"] }, vars, { current: 1 }), {
      open: false,
      reason: "需要 TAG：怒气值",
    });
  });

  it("同时不满足：两段 reason 用「；」连接", () => {
    assert.deepEqual(gateState({ tags: ["怒气值"], minLevel: 10 }, { tags: ["aud"] }, { current: 5 }), {
      open: false,
      reason: "需要等级 10；需要 TAG：怒气值",
    });
  });
});

describe("allocDeltaOf（每点增量）", () => {
  const fixed = { id: "HP", path: "characters.{cid}.stats.HP.origin", label: "HP", mode: { kind: "fixed" as const, value: -2 } };
  const dice = {
    id: "HP",
    path: "characters.{cid}.stats.HP.origin",
    label: "HP",
    mode: { kind: "dice" as const, expr: "1d6" },
    expr: compileFormula("1d6"),
  };

  it("fixed 可负：delta = points × value", () => {
    assert.deepEqual(allocDeltaOf(fixed, 3, () => 1), { delta: -6 });
  });

  it("dice 逐点求值：rolls 记录每点结果且总和对齐", () => {
    assert.deepEqual(allocDeltaOf(dice, 2, () => 3), { delta: 6, rolls: [3, 3] });
  });
});

describe("progression 配置校验", () => {
  it("合法配置编译：expPath 保存角色根内相对路径，缺省值补齐", () => {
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
      () => compileProgression({ ...CONFIG, expPath: "characters.C0.exp" }, tpl),
      /必须形如/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.nosuch" }, tpl),
      /未在变量模板中声明/,
    );
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.profile" }, tpl),
      /必须解析到 number 末端/,
    );
    // 解析基准 = 合并后的角色根：框架字段也是合法路径（存在性/修改权在后续阶段接表）
    assert.equal(
      compileProgression({ ...CONFIG, expPath: "characters.{cid}.level.current" }, tpl).expVarsPath,
      "level.current",
    );
    // 从动末端不可作为经验写入点
    assert.throws(
      () => compileProgression({ ...CONFIG, expPath: "characters.{cid}.stats.MP.origin" }, templateWithDerivedOrigin()),
      /从动末端/,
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
