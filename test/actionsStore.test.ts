import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ActionsStore,
  ActionsFileSchema,
  emptyActionsFile,
  parseActionsFile,
  renderActionNotice,
  type ActionDefinition,
} from "../src/truth/actionsStore.js";
import { parseVarsTemplate, type VarsTemplate } from "../src/vars/template.js";

// ---------------------------------------------------------------------------
// actions.json 第八真相文件：形状闸 + 加载期语义（公式闭包/复数结果别名/一次性分类
// 与效果闭包/路径口径/target 占位可用性/时间分支与通配禁用）+ 纯内存容器回环。unit 层零 IO。
// ---------------------------------------------------------------------------

/** 测试模板：world 世界根 + character 作者子树（含 number 末端、非 number 末端、结构化数组）。 */
const TEMPLATE_RAW = {
  world: {
    children: {
      hp: "number",
      flag: "boolean",
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      tags: {
        valueType: "string_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      stats: { children: { HP: "number", MP: "number", ATKP: "number", DEFP: "number" } },
      items: { array: { children: { hp: "number", name: "string" } } },
    },
  },
};

const template: VarsTemplate = parseVarsTemplate(TEMPLATE_RAW);

/** 合法定义基线：攻击（actor 读取攻击力，target 扣 HP）。 */
function action(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "攻击",
    description: "对目标造成伤害",
    target: "character",
    inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP" }],
    formulas: ["2d6 + atk"],
    effects: [{ path: "characters.{target}.vars.stats.HP", op: "-=", expr: "result" }],
    notice: "{actor} 对 {target} 使用了攻击",
    ...overrides,
  };
}

/** 双输入双公式基线（actor atk / target def；result1 逐目标、result2 一次性）。 */
function multiAction(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return action({
    target: "characters",
    inputs: [
      { name: "atk", path: "characters.{actor}.vars.stats.ATKP" },
      { name: "def", path: "characters.{target}.vars.stats.DEFP" },
    ],
    formulas: ["2d6 + atk - def", "3"],
    effects: [
      { path: "characters.{target}.vars.stats.HP", op: "-=", expr: "result1" },
      { path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "result2" },
    ],
    ...overrides,
  });
}

function file(definition: Record<string, unknown>): { actions: Record<string, unknown> } {
  return { actions: { attack: definition } };
}

function expectReject(definition: Record<string, unknown>, pattern: RegExp): void {
  assert.throws(() => parseActionsFile(file(definition), template), pattern);
}

/** 断言抛出 zod 形状错误（只看抛不抛；具体措辞由 zod 决定）。 */
function expectShapeReject(raw: unknown): void {
  assert.throws(() => parseActionsFile(raw, template));
}

describe("ActionsFileSchema（形状闸）", () => {
  it("顶层只允许 actions", () => {
    expectShapeReject({ ...file(action()), extra: true });
    expectShapeReject({});
  });

  it("定义只允许七个键", () => {
    expectShapeReject(file(action({ extra: 1 })));
  });

  it("name/description/formulas/notice 非空（formulas 至少一项且每项非空）", () => {
    expectShapeReject(file(action({ name: "" })));
    expectShapeReject(file(action({ description: "" })));
    expectShapeReject(file(action({ formulas: [] })));
    expectShapeReject(file(action({ formulas: [""] })));
    expectShapeReject(file(action({ formulas: undefined })));
    expectShapeReject(file(action({ notice: "" })));
  });

  it("target 只接受 none/character/characters", () => {
    expectShapeReject(file(action({ target: "self" })));
    expectShapeReject(file(action({ target: "" })));
  });

  it("inputs 每项只允许 name/path，effects 每项只允许 path/op/expr", () => {
    expectShapeReject(file(action({ inputs: [{ name: "atk", path: "world.hp", bonus: 1 }] })));
    expectShapeReject(file(action({ effects: [{ path: "world.hp", op: "=", extra: 1 }] })));
  });

  it("effects.op 只接受 =/+=/-=", () => {
    expectShapeReject(file(action({ effects: [{ path: "world.hp", op: "*=" }] })));
  });

  it("ActionsFileSchema 只做形状（不编公式）：非法公式可过 shape 闸", () => {
    assert.doesNotThrow(() => ActionsFileSchema.parse(file(action({ formulas: ["2d6 +"] }))));
  });

  it("空动作表合法", () => {
    assert.deepEqual(parseActionsFile(emptyActionsFile(), template).compiled, {});
  });
});

describe("parseActionsFile（语义闸：公式与结果别名）", () => {
  it("公式闭包：引用未声明的标识符 → 拒绝", () => {
    expectReject(action({ formulas: ["2d6 + atk + def"] }), /未声明的标识符 "def"/);
  });

  it("骰子公式 NdM 可编译，hasDice 为 true", () => {
    const parsed = parseActionsFile(file(action({ formulas: ["3d8 + atk"] })), template);
    assert.equal(parsed.compiled["attack"]?.formulas[0]?.expr, "3d8 + atk");
    assert.deepEqual(parsed.compiled["attack"]?.formulas[0]?.variables, ["atk"]);
    assert.equal(parsed.compiled["attack"]?.formulas[0]?.hasDice, true);
  });

  it("复数公式：按序编译，第 i 项结果标识符 = result{i}（1 起）", () => {
    const parsed = parseActionsFile(file(multiAction()), template);
    const compiled = parsed.compiled["attack"]!;
    assert.equal(compiled.formulas.length, 2);
    assert.deepEqual(compiled.formulas.map((f) => f.expr), ["2d6 + atk - def", "3"]);
    assert.deepEqual(compiled.onceFormulas, [false, true], "result1 含骰且引用目标输入，result2 为 once");
  });

  it("effects.expr 缺省 = result（result1 的别名）", () => {
    const parsed = parseActionsFile(
      file(action({ effects: [{ path: "characters.{target}.vars.stats.HP", op: "=" }] })),
      template,
    );
    const effect = parsed.compiled["attack"]?.effects[0];
    assert.equal(effect?.expr.expr, "result");
    assert.deepEqual(effect?.expr.variables, ["result"]);
  });

  it("逐目标效果可引用全部输入与全部结果别名", () => {
    const parsed = parseActionsFile(
      file(
        multiAction({
          effects: [
            { path: "characters.{target}.vars.stats.HP", op: "-=", expr: "result1 + result2 + atk + def" },
          ],
        }),
      ),
      template,
    );
    assert.deepEqual(parsed.compiled["attack"]?.effects[0]?.expr.variables, ["result1", "result2", "atk", "def"]);
  });

  it("一次性效果可引用一次性输入与 onceFormula 结果；result 别名 = result1", () => {
    const parsed = parseActionsFile(
      file(
        multiAction({
          target: "character",
          inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP" }],
          formulas: ["3", "atk + 1"],
          effects: [
            { path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "result + result2 + atk" },
          ],
        }),
      ),
      template,
    );
    assert.deepEqual(parsed.compiled["attack"]?.onceFormulas, [true, true]);
    assert.deepEqual(parsed.compiled["attack"]?.effects[0]?.expr.variables, ["result", "result2", "atk"]);
  });

  it("一次性效果引用目标输入 → 拒绝", () => {
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "def" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"def"/,
    );
  });

  it("一次性效果引用目标相关结果（含 result 别名）→ 拒绝", () => {
    // result1 含骰且引用目标输入 → 非 once：result1 与 result 别名都不可用于一次性效果
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "result1" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"result1"/,
    );
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "result" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"result"/,
    );
  });

  it("effects.expr 引用未声明变量 → 拒绝（逐目标效果）", () => {
    expectReject(
      action({ effects: [{ path: "characters.{target}.vars.stats.HP", op: "-=", expr: "result + luck" }] }),
      /未声明的标识符 "luck"/,
    );
  });

  it("公式词法器不支持 $（统一 result）", () => {
    expectReject(
      action({ effects: [{ path: "characters.{target}.vars.stats.HP", op: "-=", expr: "$result" }] }),
      /公式编译失败/,
    );
  });

  it("inputs.name 必须是合法标识符、在定义内唯一、且不得占用结果保留名", () => {
    expectReject(
      action({ inputs: [{ name: "1atk", path: "characters.{actor}.vars.stats.ATKP" }], formulas: ["atk"] }),
      /不是合法标识符/,
    );
    expectReject(
      action({
        inputs: [
          { name: "atk", path: "characters.{actor}.vars.stats.ATKP" },
          { name: "atk", path: "characters.{actor}.vars.stats.DEFP" },
        ],
      }),
      /重复/,
    );
    expectReject(
      action({ inputs: [{ name: "result", path: "characters.{actor}.vars.stats.ATKP" }] }),
      /结果保留名/,
    );
    expectReject(
      action({ inputs: [{ name: "result2", path: "characters.{actor}.vars.stats.ATKP" }] }),
      /结果保留名/,
    );
  });
});

describe("parseActionsFile（一次性公式分类）", () => {
  it("含骰子 → 非 once", () => {
    const parsed = parseActionsFile(file(action({ formulas: ["2d6"] })), template);
    assert.deepEqual(parsed.compiled["attack"]?.onceFormulas, [false]);
  });

  it("引用 {target} 输入 → 非 once（无骰也算）", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "character",
          inputs: [{ name: "def", path: "characters.{target}.vars.stats.DEFP" }],
          formulas: ["def"],
          effects: [],
        }),
      ),
      template,
    );
    assert.deepEqual(parsed.compiled["attack"]?.onceFormulas, [false]);
  });

  it("无骰且只用一次性输入 → once", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "character",
          inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP" }],
          formulas: ["atk - 1"],
          effects: [{ path: "characters.{actor}.vars.stats.MP", op: "-=", expr: "result" }],
        }),
      ),
      template,
    );
    assert.deepEqual(parsed.compiled["attack"]?.onceFormulas, [true]);
  });

  it("纯数字公式 → once；world 输入 → once", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "none",
          inputs: [{ name: "hp", path: "world.hp" }],
          formulas: ["3", "hp - 1"],
          effects: [{ path: "world.hp", op: "=", expr: "result2" }],
        }),
      ),
      template,
    );
    assert.deepEqual(parsed.compiled["attack"]?.onceFormulas, [true, true]);
  });
});

describe("parseActionsFile（路径口径）", () => {
  it("world 与 characters 两类合法路径", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "none",
          inputs: [{ name: "worldHp", path: "world.hp" }],
          formulas: ["worldHp"],
          effects: [{ path: "world.hp", op: "=", expr: "worldHp" }],
        }),
      ),
      template,
    );
    assert.equal(parsed.compiled["attack"]?.inputs[0]?.root, "world");
    assert.equal(parsed.compiled["attack"]?.inputs[0]?.relative, "hp");
    assert.equal(parsed.compiled["attack"]?.effects[0]?.root, "world");
  });

  it("actors 占位段合法（target=none 也可用）", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "none",
          inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP" }],
          formulas: ["atk"],
          effects: [],
        }),
      ),
      template,
    );
    assert.equal(parsed.compiled["attack"]?.inputs[0]?.role, "{actor}");
  });

  it("target=none 时 {target} 不可用（inputs 与 effects 都拒）", () => {
    expectReject(
      action({
        target: "none",
        inputs: [{ name: "hp", path: "characters.{target}.vars.stats.HP" }],
        formulas: ["hp"],
        effects: [],
      }),
      /\{target\}.*target = "none"/,
    );
    expectReject(
      action({
        target: "none",
        inputs: [],
        formulas: ["1"],
        effects: [{ path: "characters.{target}.vars.stats.HP", op: "-=" }],
      }),
      /\{target\}.*target = "none"/,
    );
  });

  it("target=characters（复数）允许 {target}", () => {
    const parsed = parseActionsFile(
      file(
        action({
          target: "characters",
          inputs: [{ name: "hp", path: "characters.{target}.vars.stats.HP" }],
          formulas: ["hp"],
          effects: [{ path: "characters.{target}.vars.stats.HP", op: "-=", expr: "result" }],
        }),
      ),
      template,
    );
    assert.equal(parsed.compiled["attack"]?.target, "characters");
    assert.equal(parsed.compiled["attack"]?.inputs[0]?.role, "{target}");
  });

  it("字面 CID 段拒绝（提示用占位段）", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.C1001.vars.stats.HP" }], formulas: ["hp"] }),
      /不支持字面 CID/,
    );
  });

  it("characters 缺 .vars. 段拒绝", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.{actor}.stats.HP" }], formulas: ["hp"] }),
      /必须形如 characters\.\{actor\}\.vars/,
    );
  });

  it("占位段必须独占一段且只能出现在 CID 位", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.{actor}.vars.stats.{target}" }], formulas: ["hp"] }),
      /占位段/,
    );
    expectReject(
      action({ inputs: [{ name: "hp", path: "world.{actor}.hp" }], formulas: ["hp"] }),
      /占位段/,
    );
  });

  it("路径终点必须是 number 末端（inputs 与 effects）", () => {
    expectReject(
      action({ inputs: [{ name: "flag", path: "world.flag" }], formulas: ["flag"] }),
      /必须解析到 number 末端/,
    );
    expectReject(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP" }],
        formulas: ["atk"],
        effects: [{ path: "characters.{target}.vars.stats", op: "=" }],
      }),
      /必须解析到 number 末端/,
    );
  });

  it("路径必须以 world. 或 characters. 开头", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "sys.cycles_since_gm" }], formulas: ["hp"] }),
      /必须以 world\. 或 characters\. 开头/,
    );
  });

  it("时间系统分支拒绝（时间只能经调度时钟推进）", () => {
    expectReject(
      action({ inputs: [{ name: "min", path: "world.time.min" }], formulas: ["min"] }),
      /时间系统分支/,
    );
    expectReject(
      action({ inputs: [], formulas: ["1"], effects: [{ path: "world.time", op: "=" }] }),
      /时间系统分支/,
    );
  });

  it("数组通配 [*] 拒绝；精确下标可解析", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.{actor}.vars.items[*].hp" }], formulas: ["hp"] }),
      /数组通配/,
    );
    const parsed = parseActionsFile(
      file(
        action({
          inputs: [{ name: "hp", path: "characters.{actor}.vars.items[0].hp" }],
          formulas: ["hp"],
          effects: [],
        }),
      ),
      template,
    );
    assert.equal(parsed.compiled["attack"]?.inputs[0]?.relative, "items[0].hp");
  });

  it("effects 不允许指向系统声明分支（characterVars 不含系统键）", () => {
    expectReject(
      action({
        inputs: [],
        formulas: ["1"],
        effects: [{ path: "characters.{target}.vars.tags", op: "=" }],
      }),
      /必须解析到 number 末端/,
    );
  });
});

describe("renderActionNotice（文案渲染）", () => {
  it("{actor} 替换演员名、{target} 用「、」连接；无目标 = 无目标", () => {
    assert.equal(renderActionNotice("{actor} 对 {target} 使用了攻击", "玩家", ["甲", "乙"]), "玩家 对 甲、乙 使用了攻击");
    assert.equal(renderActionNotice("{actor} 使用了攻击", "玩家", []), "玩家 使用了攻击");
    assert.equal(renderActionNotice("世界发生了变化", "玩家", []), "世界发生了变化");
    assert.equal(renderActionNotice("[{target}]", "玩家", []), "[无目标]");
  });
});

describe("ActionsStore（纯内存容器）", () => {
  it("saveData/restoreData 回环并刷新编译产物", () => {
    const source = file(action()) as { actions: Record<string, ActionDefinition> };
    const store = new ActionsStore(source, template);
    assert.deepEqual(store.saveData(), source);
    assert.equal(store.compiled["attack"]?.formulas[0]?.expr, "2d6 + atk");
    assert.deepEqual(store.compiled["attack"]?.onceFormulas, [false]);

    const replacement = { actions: { defend: action({ name: "防御", formulas: ["1"], effects: [] }) } } as unknown as {
      actions: Record<string, ActionDefinition>;
    };
    store.restoreData(replacement);
    assert.deepEqual(store.saveData(), replacement);
    assert.equal(store.compiled["attack"], undefined);
    assert.equal(store.compiled["defend"]?.name, "防御");
  });

  it("回环数据与入参相互隔离（改入参不影响容器）", () => {
    const source = file(action()) as { actions: Record<string, ActionDefinition> };
    const store = new ActionsStore(source, template);
    (source.actions["attack"] as { name: string }).name = "被改";
    assert.equal(store.saveData().actions["attack"]?.name, "攻击");
  });

  it("restoreData 语义失败抛错且保留既有数据", () => {
    const store = new ActionsStore(file(action()), template);
    assert.throws(
      () => store.restoreData(file(action({ formulas: ["2d6 + def"] })) as never),
      /未声明的标识符 "def"/,
    );
    assert.equal(store.saveData().actions["attack"]?.name, "攻击");
  });

  it("构造时形状非法 → 抛错", () => {
    assert.throws(() => new ActionsStore({ actions: { attack: action({ target: "self" }) } }, template));
  });
});
