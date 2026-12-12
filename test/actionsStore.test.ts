import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compileActionElements,
  compileWorldActions,
  renderActionNotice,
  type ActionDefinition,
} from "../src/truth/actionsStore.js";
import { parseVarsTemplate, type VarsTemplate } from "../src/vars/template.js";

// ---------------------------------------------------------------------------
// world.actions 动作定义：严格八键形状 + 加载期语义（公式闭包/复数结果别名/一次性分类
// 与效果闭包/路径口径/target 两值/时间分支与通配禁用）+ 元素数组编译入口。unit 层零 IO。
// ---------------------------------------------------------------------------

/** 测试模板：world 根含 actions 声明 + 世界数值末端；character 作者子树（含 number 末端、
 *  非 number 末端、结构化数组）。 */
const TEMPLATE_RAW = {
  world: {
    children: {
      hp: "number",
      flag: "boolean",
      actions: { array: { type: "action" } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      stats: { children: { HP: "number", MP: "number", ATKP: "number", DEFP: "number" } },
      items: { array: { children: { hp: "number", name: "string" } } },
    },
  },
  types: {
    action: {
      children: {
        id: "string",
        name: "string",
        description: "string",
        group: "boolean",
        inputs: { array: { children: { name: "string", path: "string" } } },
        formulas: "string_list",
        effects: { array: { children: { path: "string", op: "string", expr: "string" } } },
        notice: "string",
      },
    },
  },
};

const template: VarsTemplate = parseVarsTemplate(TEMPLATE_RAW);

/** 合法定义基线：攻击（actor 读取攻击力，target 扣 HP）；group = 唯一目标形态声明。 */
function action(overrides: Record<string, unknown> = {}): ActionDefinition {
  const merged: Record<string, unknown> = {
    id: "attack",
    name: "攻击",
    description: "对目标造成伤害",
    group: false,
    inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
    formulas: ["2d6 + atk"],
    effects: [{ path: "characters.{target}.stats.HP", op: "-=", expr: "result" }],
    notice: "{actor} 对 {target} 使用了攻击",
    ...overrides,
  };
  return merged as unknown as ActionDefinition;
}

/** 双输入双公式基线（actor atk / target def；result1 逐目标、result2 一次性）。 */
function multiAction(overrides: Record<string, unknown> = {}): ActionDefinition {
  return action({
    group: true,
    inputs: [
      { name: "atk", path: "characters.{actor}.stats.ATKP" },
      { name: "def", path: "characters.{target}.stats.DEFP" },
    ],
    formulas: ["2d6 + atk - def", "3"],
    effects: [
      { path: "characters.{target}.stats.HP", op: "-=", expr: "result1" },
      { path: "characters.{actor}.stats.MP", op: "-=", expr: "result2" },
    ],
    ...overrides,
  });
}

function compile(...definitions: ActionDefinition[]) {
  return compileActionElements(definitions, template);
}

function expectReject(definition: Record<string, unknown>, pattern: RegExp): void {
  assert.throws(() => compileActionElements([definition], template), pattern);
}

/** 断言抛出形状错误（只看抛不抛；具体措辞由 zod/元素解码决定）。 */
function expectShapeReject(raw: unknown): void {
  assert.throws(() => compileActionElements([raw], template));
}

describe("动作定义形状闸（严格八键）", () => {
  it("元素只允许八个键（多一个 / 少一个都拒）", () => {
    expectShapeReject({ ...action(), extra: 1 });
    const missing = { ...action() } as Record<string, unknown>;
    delete missing["notice"];
    expectShapeReject(missing);
  });

  it("name/description/formulas/notice 非空（formulas 至少一项且每项非空）", () => {
    expectShapeReject(action({ name: "" }));
    expectShapeReject(action({ description: "" }));
    expectShapeReject(action({ formulas: [] }));
    expectShapeReject(action({ formulas: [""] }));
    expectShapeReject(action({ formulas: undefined }));
    expectShapeReject(action({ notice: "" }));
  });

  it("group 只接受布尔值（false 单体 / true 群体）", () => {
    assert.doesNotThrow(() => compile(action({ group: false })));
    assert.doesNotThrow(() => compile(action({ group: true })));
    for (const legacy of ["single", "group", "none", 1, null]) {
      expectShapeReject(action({ group: legacy }));
    }
  });

  it("inputs 每项只允许 name/path，effects 每项只允许 path/op/expr", () => {
    expectShapeReject(action({ inputs: [{ name: "atk", path: "world.hp", bonus: 1 }] }));
    expectShapeReject(action({ effects: [{ path: "world.hp", op: "=", extra: 1 }] }));
  });

  it("effects.op 只接受 =/+=/-=", () => {
    expectShapeReject(action({ effects: [{ path: "world.hp", op: "*=" }] }));
  });

  it("空元素数组 = 空编译产物", () => {
    assert.deepEqual(compileActionElements([], template).definitions, {});
    assert.deepEqual(compileWorldActions({ actions: [] }, template).entries, []);
  });
});

describe("compileActionElements（语义闸：公式与结果别名）", () => {
  it("公式闭包：引用未声明的标识符 → 拒绝", () => {
    expectReject(action({ formulas: ["2d6 + atk + def"] }), /未声明的标识符 "def"/);
  });

  it("骰子公式 NdM 可编译，hasDice 为 true", () => {
    const compiled = compile(action({ formulas: ["3d8 + atk"] })).definitions["attack"]!;
    assert.equal(compiled.formulas[0]?.expr, "3d8 + atk");
    assert.deepEqual(compiled.formulas[0]?.variables, ["atk"]);
    assert.equal(compiled.formulas[0]?.hasDice, true);
  });

  it("一等 roll(face, dice)、if/match、mod 与 % 可编译；含 roll = 非 once", () => {
    const compiled = compile(
      action({
        inputs: [
          { name: "atk", path: "characters.{actor}.stats.ATKP" },
          { name: "faces", path: "characters.{actor}.stats.DEFP" },
        ],
        formulas: ["roll(faces, 2) + if(atk > 5, 1, 0) + match(atk > 5, 3, 0) + mod(atk, 4) + atk % 5"],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.formulas[0]?.hasDice, true);
    assert.deepEqual(compiled.onceFormulas, [false]);
    assert.deepEqual(compiled.formulas[0]?.variables, ["faces", "atk"]);
  });

  it("复数公式：按序编译，第 i 项结果标识符 = result{i}（1 起）", () => {
    const compiled = compile(multiAction()).definitions["attack"]!;
    assert.equal(compiled.formulas.length, 2);
    assert.deepEqual(compiled.formulas.map((f) => f.expr), ["2d6 + atk - def", "3"]);
    assert.deepEqual(compiled.onceFormulas, [false, true], "result1 含骰且引用目标输入，result2 为 once");
  });

  it("effects.expr 缺省 = result（result1 的别名）", () => {
    const compiled = compile(
      action({ effects: [{ path: "characters.{target}.stats.HP", op: "=" }] }),
    ).definitions["attack"]!;
    const effect = compiled.effects[0];
    assert.equal(effect?.expr.expr, "result");
    assert.deepEqual(effect?.expr.variables, ["result"]);
  });

  it("逐目标效果可引用全部输入与全部结果别名", () => {
    const compiled = compile(
      multiAction({
        effects: [
          { path: "characters.{target}.stats.HP", op: "-=", expr: "result1 + result2 + atk + def" },
        ],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.effects[0]?.expr.variables, ["result1", "result2", "atk", "def"]);
  });

  it("一次性效果可引用一次性输入与 onceFormula 结果；result 别名 = result1", () => {
    const compiled = compile(
      multiAction({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        formulas: ["3", "atk + 1"],
        effects: [
          { path: "characters.{actor}.stats.MP", op: "-=", expr: "result + result2 + atk" },
        ],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.onceFormulas, [true, true]);
    assert.deepEqual(compiled.effects[0]?.expr.variables, ["result", "result2", "atk"]);
  });

  it("一次性效果引用目标输入 → 拒绝", () => {
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.stats.MP", op: "-=", expr: "def" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"def"/,
    );
  });

  it("一次性效果引用目标相关结果（含 result 别名）→ 拒绝", () => {
    // result1 含骰且引用目标输入 → 非 once：result1 与 result 别名都不可用于一次性效果
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.stats.MP", op: "-=", expr: "result1" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"result1"/,
    );
    expectReject(
      multiAction({
        effects: [{ path: "characters.{actor}.stats.MP", op: "-=", expr: "result" }],
      }),
      /一次性效果不能引用目标输入\/目标相关结果.*"result"/,
    );
  });

  it("effects.expr 引用未声明变量 → 拒绝（逐目标效果）", () => {
    expectReject(
      action({ effects: [{ path: "characters.{target}.stats.HP", op: "-=", expr: "result + luck" }] }),
      /未声明的标识符 "luck"/,
    );
  });

  it("公式词法器不支持 $（统一 result）", () => {
    expectReject(
      action({ effects: [{ path: "characters.{target}.stats.HP", op: "-=", expr: "$result" }] }),
      /公式编译失败/,
    );
  });

  it("inputs.name 必须是合法标识符、在定义内唯一、且不得占用结果保留名", () => {
    expectReject(
      action({ inputs: [{ name: "1atk", path: "characters.{actor}.stats.ATKP" }], formulas: ["atk"] }),
      /不是合法标识符/,
    );
    expectReject(
      action({
        inputs: [
          { name: "atk", path: "characters.{actor}.stats.ATKP" },
          { name: "atk", path: "characters.{actor}.stats.DEFP" },
        ],
      }),
      /重复/,
    );
    expectReject(
      action({ inputs: [{ name: "result", path: "characters.{actor}.stats.ATKP" }] }),
      /结果保留名/,
    );
    expectReject(
      action({ inputs: [{ name: "result2", path: "characters.{actor}.stats.ATKP" }] }),
      /结果保留名/,
    );
  });
});

describe("compileActionElements（一次性公式分类）", () => {
  it("含骰子 → 非 once", () => {
    const compiled = compile(action({ formulas: ["2d6"] })).definitions["attack"]!;
    assert.deepEqual(compiled.onceFormulas, [false]);
  });

  it("引用 {target} 输入 → 非 once（无骰也算）", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "def", path: "characters.{target}.stats.DEFP" }],
        formulas: ["def"],
        effects: [],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.onceFormulas, [false]);
  });

  it("无骰且只用一次性输入 → once", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        formulas: ["atk - 1"],
        effects: [{ path: "characters.{actor}.stats.MP", op: "-=", expr: "result" }],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.onceFormulas, [true]);
  });

  it("纯数字公式 → once；world 输入 → once", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "hp", path: "world.hp" }],
        formulas: ["3", "hp - 1"],
        effects: [{ path: "world.hp", op: "=", expr: "result2" }],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.onceFormulas, [true, true]);
  });
});

describe("compileActionElements（路径口径）", () => {
  it("world 与 characters 两类合法路径", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "worldHp", path: "world.hp" }],
        formulas: ["worldHp"],
        effects: [{ path: "world.hp", op: "=", expr: "worldHp" }],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.inputs[0]?.root, "world");
    assert.equal(compiled.inputs[0]?.relative, "hp");
    assert.equal(compiled.effects[0]?.root, "world");
  });

  it("group 两种形态都允许 {target} 输入/效果", () => {
    for (const group of [false, true]) {
      const compiled = compile(
        action({
          group,
          inputs: [{ name: "hp", path: "characters.{target}.stats.HP" }],
          formulas: ["hp"],
          effects: [{ path: "characters.{target}.stats.HP", op: "-=", expr: "result" }],
        }),
      ).definitions["attack"]!;
      assert.equal(compiled.group, group);
      assert.equal(compiled.inputs[0]?.role, "{target}");
    }
  });

  it("actors 占位段合法", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        formulas: ["atk"],
        effects: [],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.inputs[0]?.role, "{actor}");
  });

  it("字面 CID 段拒绝（提示用占位段）", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.C1001.stats.HP" }], formulas: ["hp"] }),
      /不支持字面 CID/,
    );
  });

  it("角色路径没有 vars 层：characters.{actor}.vars.… 拒绝，框架字段可解析", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.{actor}.vars.stats.HP" }], formulas: ["hp"] }),
      /不可解析/,
    );
    const compiled = compile(
      action({
        inputs: [{ name: "level", path: "characters.{actor}.level.current" }],
        formulas: ["level"],
        effects: [],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.inputs[0]?.relative, "level.current");
  });

  it("占位段必须独占一段且只能出现在 CID 位", () => {
    expectReject(
      action({ inputs: [{ name: "hp", path: "characters.{actor}.stats.{target}" }], formulas: ["hp"] }),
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
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        formulas: ["atk"],
        effects: [{ path: "characters.{target}.stats", op: "=" }],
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
      action({ inputs: [{ name: "hp", path: "characters.{actor}.items[*].hp" }], formulas: ["hp"] }),
      /数组通配/,
    );
    const compiled = compile(
      action({
        inputs: [{ name: "hp", path: "characters.{actor}.items[0].hp" }],
        formulas: ["hp"],
        effects: [],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.inputs[0]?.relative, "items[0].hp");
  });

  it("框架字段在合并 character 根内可解析；非 number 末端仍拒", () => {
    expectReject(
      action({
        inputs: [],
        formulas: ["1"],
        effects: [{ path: "characters.{target}.has_tag", op: "=" }],
      }),
      /必须解析到 number 末端/,
    );
    const compiled = compile(
      action({
        inputs: [{ name: "level", path: "characters.{actor}.level.current" }],
        formulas: ["level"],
        effects: [{ path: "characters.{target}.level.current", op: "+=", expr: "result" }],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.effects[0]?.relative, "level.current");
  });
});

describe("compileActionElements（目录身份）", () => {
  it("id 唯一、name 唯一；按 id 产出编译产物与 raw 定义", () => {
    const compiled = compile(
      action(),
      action({ id: "guard", name: "防御", formulas: ["1"], effects: [] }),
    );
    assert.deepEqual(Object.keys(compiled.definitions), ["attack", "guard"]);
    assert.deepEqual(
      compiled.entries.map((entry) => [entry.id, entry.name, entry.group]),
      [
        ["attack", "攻击", false],
        ["guard", "防御", false],
      ],
    );
    assert.deepEqual(compiled.raw["guard"], action({ id: "guard", name: "防御", formulas: ["1"], effects: [] }));
  });

  it("id 重复 = 拒（错误带 id）；name 重复 = 拒（公共作用域）", () => {
    assert.throws(() => compile(action(), action({ name: "另一个" })), /目录 id 重复: attack/);
    assert.throws(
      () => compile(action(), action({ id: "guard", name: "攻击" })),
      /动作 name 重复: "攻击"/,
    );
  });

  it("错误消息带元素定位（索引 + 动作 id）", () => {
    assert.throws(
      () => compileActionElements([action(), action({ id: "guard", name: "防御", formulas: ["nope"] })], template),
      /动作 "guard" 的 formulas\[0\]/,
    );
    assert.throws(
      () => compileActionElements([action({ formulas: ["2d6 + missing"] })], template),
      /动作 "attack" 的 formulas\[0\]/,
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
