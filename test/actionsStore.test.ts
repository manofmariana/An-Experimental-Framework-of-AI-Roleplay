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
// world.actions 动作定义：严格七键形状 + 可选管线键 + 多阶段管线编译语义
// + 数据条目选择器声明 + 动作管线声明补充。unit 层零 IO。
// ---------------------------------------------------------------------------

/** 测试模板：world 根含 actions 声明 + 世界数值末端；character 作者子树（含标量末端、
 *  结构化数组与字典，供选择器来源测试）。types.action 只声明基础字段，管线字段由解析期补入。 */
const TEMPLATE_RAW = {
  world: {
    children: {
      hp: "number",
      flag: "boolean",
      title: "string",
      actions: { array: { type: "action" } },
      items: { array: { children: { id: "string", name: "string" } } },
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
      flag: "boolean",
      title: "string",
      items: { array: { children: { id: "string", name: "string", hp: "number" } } },
      beliefs: { map: { children: { id: "string", name: "string", power: "number" } } },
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
        notice: "string",
      },
    },
  },
};

const template: VarsTemplate = parseVarsTemplate(TEMPLATE_RAW);

/** 合法定义基线：攻击（actor 读取攻击力，target 扣 HP）；stages 承载多阶段管线。 */
function action(overrides: Record<string, unknown> = {}): ActionDefinition {
  const merged: Record<string, unknown> = {
    id: "attack",
    name: "攻击",
    description: "对目标造成伤害",
    group: false,
    inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
    stages: [
      {
        id: "damage",
        vars: [{ name: "dmg", expr: "2d6 + atk" }],
        ops: [
          {
            kind: "set",
            path: "characters.{target}.stats.HP",
            op: "-=",
            expr: "dmg",
          },
        ],
      },
    ],
    notice: "{actor} 对 {target} 使用了攻击",
    ...overrides,
  };
  return merged as unknown as ActionDefinition;
}

function compile(...definitions: ActionDefinition[]) {
  return compileActionElements(definitions, template);
}

function expectReject(definition: Record<string, unknown>, pattern: RegExp): void {
  assert.throws(() => compileActionElements([definition], template), pattern);
}

function expectShapeReject(raw: unknown): void {
  assert.throws(() => compileActionElements([raw], template));
}

describe("动作定义形状闸（严格七键 + 可选管线键）", () => {
  it("元素只允许七键与可选管线键（多一个 / 少一个都拒）", () => {
    expectShapeReject({ ...action(), extra: 1 });
    const missing = { ...action() } as Record<string, unknown>;
    delete missing["notice"];
    expectShapeReject(missing);
  });

  it("旧键 effects / 顶层 formulas 明确拒绝", () => {
    expectReject(action({ effects: [] }), /不支持的动作键 \[effects\]/);
    expectReject(action({ formulas: ["1"] }), /不支持的动作键 \[formulas\]/);
    expectReject(action({ effects: [], formulas: ["1"] }), /不支持的动作键 \[effects, formulas\]/);
  });

  it("可选键允许出现：required_abilities / target_alive / consumes_action_slot / requires_target / selectors", () => {
    assert.doesNotThrow(() =>
      compile(
        action({
          required_abilities: [],
          target_alive: "any",
          consumes_action_slot: false,
          requires_target: false,
          selectors: [],
          inputs: [],
          stages: [{ ops: [] }],
        }),
      ),
    );
  });

  it("name/description/notice 非空；stages 至少一项", () => {
    expectShapeReject(action({ name: "" }));
    expectShapeReject(action({ description: "" }));
    expectShapeReject(action({ stages: [] }));
    expectShapeReject(action({ stages: undefined }));
    expectShapeReject(action({ stages: [{ ops: [], gate: "" }] }));
    expectShapeReject(action({ notice: "" }));
  });

  it("group 只接受布尔值（false 单体 / true 群体）", () => {
    assert.doesNotThrow(() => compile(action({ group: false })));
    assert.doesNotThrow(() => compile(action({ group: true })));
    for (const legacy of ["single", "group", "none", 1, null]) {
      expectShapeReject(action({ group: legacy }));
    }
  });

  it("inputs 每项只允许 name/path；set 每项只允许 kind/path/op/expr", () => {
    expectShapeReject(action({ inputs: [{ name: "atk", path: "world.hp", bonus: 1 }] }));
    expectShapeReject(
      action({
        stages: [
          { ops: [{ kind: "set", path: "world.hp", op: "=", expr: "1", extra: 1 }] },
        ],
      }),
    );
  });

  it("set.op 只接受 =/+=/-=", () => {
    expectShapeReject(
      action({ stages: [{ ops: [{ kind: "set", path: "world.hp", op: "*=", expr: "1" }] }] }),
    );
  });

  it("空元素数组 = 空编译产物", () => {
    assert.deepEqual(compileActionElements([], template).definitions, {});
    assert.deepEqual(compileWorldActions({ actions: [] }, template).entries, []);
  });
});

describe("compileActionElements（阶段表达式闭包与作用域）", () => {
  it("vars/gate 表达式引用未声明的标识符 → 拒绝", () => {
    expectReject(
      action({
        stages: [{ ops: [], vars: [{ name: "v", expr: "1 + atk + missing" }] }],
      }),
      /未声明的标识符 "missing"/,
    );
    expectReject(
      action({
        stages: [{ ops: [], gate: "missing > 1" }],
      }),
      /未声明的标识符 "missing"/,
    );
  });

  it("前序阶段 vars 对后续阶段可见；同阶段 vars 对 gate/ops 可见", () => {
    const compiled = compile(
      action({
        stages: [
          { vars: [{ name: "base", expr: "atk" }], ops: [] },
          {
            vars: [{ name: "dmg", expr: "base + 2" }],
            gate: "dmg > 0",
            ops: [{ kind: "set", path: "characters.{target}.stats.HP", op: "-=", expr: "dmg" }],
          },
        ],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.stages[1]?.gate?.variables[0], "dmg");
    assert.equal(compiled.stages[1]?.vars[0]?.expr.variables[0], "base");
  });

  it("作用域路径 actor.* / target.* / world.* / selected.<name>.* 可编译", () => {
    const compiled = compile(
      action({
        inputs: [],
        selectors: [
          {
            name: "item",
            source: "characters.{actor}.items",
          },
        ],
        stages: [
          {
            vars: [
              { name: "a", expr: "actor.stats.ATKP" },
              { name: "d", expr: "target.stats.DEFP" },
              { name: "w", expr: "world.hp" },
              { name: "s", expr: "selected.item.hp" },
            ],
            ops: [],
          },
        ],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.stages[0]?.vars.map((v) => v.expr.variables), [
      ["actor.stats.ATKP"],
      ["target.stats.DEFP"],
      ["world.hp"],
      ["selected.item.hp"],
    ]);
    assert.equal(compiled.stages[0]?.scope, "per_target", "引用 target.* 推断 per_target");
  });

  it("selected 选择器未声明 / 路径不可解析 → 拒绝", () => {
    expectReject(
      action({
        stages: [{ ops: [], vars: [{ name: "v", expr: "selected.nope.x" }] }],
      }),
      /未声明的选择器 "nope"/,
    );
    expectReject(
      action({
        inputs: [],
        selectors: [{ name: "item", source: "characters.{actor}.items" }],
        stages: [{ ops: [], vars: [{ name: "v", expr: "selected.item.nope" }] }],
      }),
      /不可解析/,
    );
  });

  it("作用域声明方向与允许集合：支持骰子；未知点分前缀拒绝", () => {
    const compiled = compile(
      action({
        inputs: [],
        stages: [{ ops: [], gate: "actor.stats.ATKP + 2d6 > target.stats.DEFP" }],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.stages[0]?.gate?.hasDice, true);
    expectReject(
      action({ stages: [{ ops: [], gate: "owner.level.current > 1" }] }),
      /不支持：可用作用域/,
    );
  });

  it("阶段变量名合法标识符、不得与输入/选择器/保留名/其它阶段重复", () => {
    expectReject(
      action({ stages: [{ vars: [{ name: "1bad", expr: "1" }], ops: [] }] }),
      /不是合法标识符/,
    );
    expectReject(
      action({ stages: [{ vars: [{ name: "atk", expr: "1" }], ops: [] }] }),
      /与输入或选择器重名/,
    );
    expectReject(
      action({
        stages: [
          { vars: [{ name: "v", expr: "1" }], ops: [] },
          { vars: [{ name: "v", expr: "2" }], ops: [] },
        ],
      }),
      /在动作内重复/,
    );
  });
});

describe("compileActionElements（阶段作用域推断与目标开关）", () => {
  it("无目标引用 → once；引用 {target} / target.* / target-role 输入 → per_target", () => {
    const once = compile(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        stages: [{ ops: [{ kind: "set", path: "characters.{actor}.stats.MP", op: "-=", expr: "atk" }] }],
      }),
    ).definitions["attack"]!;
    assert.equal(once.stages[0]?.scope, "once");

    const unusedTargetInput = compile(
      action({
        inputs: [{ name: "def", path: "characters.{target}.stats.DEFP" }],
        stages: [{ ops: [] }],
      }),
    ).definitions["attack"]!;
    assert.equal(unusedTargetInput.stages[0]?.scope, "once");

    const roleInput = compile(
      action({
        inputs: [{ name: "def", path: "characters.{target}.stats.DEFP" }],
        stages: [{ vars: [{ name: "v", expr: "def" }], ops: [] }],
      }),
    ).definitions["attack"]!;
    assert.equal(roleInput.stages[0]?.scope, "per_target");

    const exprTarget = compile(
      action({
        inputs: [],
        stages: [{ ops: [], gate: "target.stats.HP > 0" }],
      }),
    ).definitions["attack"]!;
    assert.equal(exprTarget.stages[0]?.scope, "per_target");
  });

  it("显式 scope 覆盖推断", () => {
    const compiled = compile(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        stages: [{ scope: "per_target", ops: [] }],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.stages[0]?.scope, "per_target");
  });

  it("requires_target = false 拒绝任何目标引用（输入/路径/表达式/状态/通知）", () => {
    expectReject(
      action({
        requires_target: false,
        inputs: [{ name: "def", path: "characters.{target}.stats.DEFP" }],
      }),
      /requires_target = false/,
    );
    expectReject(
      action({
        requires_target: false,
        stages: [
          {
            ops: [{ kind: "set", path: "characters.{target}.stats.HP", op: "-=", expr: "1" }],
          },
        ],
      }),
      /requires_target = false/,
    );
    expectReject(
      action({
        requires_target: false,
        stages: [{ ops: [], gate: "target.stats.HP > 0" }],
      }),
      /未启用目标/,
    );
    expectReject(
      action({
        requires_target: false,
        stages: [{ ops: [{ kind: "apply_status", target: "{target}", status: { id: "x", name: "y" } }] }],
      }),
      /未启用目标/,
    );
    expectReject(
      action({
        requires_target: false,
        stages: [{ ops: [], notice: "命中 {target}" }],
      }),
      /不得引用 \{target\}/,
    );
    assert.doesNotThrow(() =>
      compile(
        action({
          requires_target: false,
          inputs: [],
          stages: [{ ops: [], notice: "无需目标" }],
        }),
      ),
    );
  });
});

describe("compileActionElements（操作路径与状态操作校验）", () => {
  it("set 路径须为标量末端；+=/-= 仅 number；禁止世界时间分支与通配", () => {
    expectReject(
      action({
        stages: [{ ops: [{ kind: "set", path: "characters.{target}.stats", op: "=", expr: "1" }] }],
      }),
      /必须解析到 number \/ string \/ boolean 末端/,
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "set", path: "world.flag", op: "+=", expr: "1" }] }],
      }),
      /只能用于 number 末端/,
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "set", path: "world.time.clock", op: "=", expr: "1" }] }],
      }),
      /时间系统分支/,
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "set", path: "characters.{actor}.items[*].hp", op: "=", expr: "1" }] }],
      }),
      /不允许数组通配/,
    );
    assert.doesNotThrow(() =>
      compile(
        action({
          stages: [
            {
              ops: [
                { kind: "set", path: "world.title", op: "=", expr: '"ok"' },
                { kind: "set", path: "world.flag", op: "=", expr: "true" },
                { kind: "set", path: "world.hp", op: "=", expr: "1" },
              ],
            },
          ],
        }),
      ),
    );
  });

  it("copy / remove 路径与选择器引用校验", () => {
    assert.doesNotThrow(() =>
      compile(
        action({
          inputs: [],
          selectors: [{ name: "item", source: "characters.{actor}.items" }],
          stages: [
            {
              ops: [
                { kind: "copy", from: "selected.item", to: "characters.{actor}.items" },
                { kind: "copy", from: "selected.item", to: "category", target: "{actor}" },
                { kind: "remove", target: "characters.{actor}.items[id=x]" },
              ],
            },
          ],
        }),
      ),
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "copy", from: "selected.nope", to: "world.hp" }] }],
      }),
      /未声明的选择器/,
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "copy", from: "world.hp", to: "world.hp", target: "nope" }] }],
      }),
      /copy\.target/,
    );
    expectReject(
      action({
        stages: [{ ops: [{ kind: "remove", target: "world.time" }] }],
      }),
      /时间系统分支/,
    );
  });

  it("remove_status 至少提供三个匹配键之一；apply_status 目标校验", () => {
    assert.doesNotThrow(() =>
      compile(
        action({
          stages: [
            {
              ops: [
                { kind: "remove_status", target: "{actor}", status_id: "burn" },
                { kind: "remove_status", target: "{target}", tag: "火" },
                { kind: "apply_status", target: "{target}", status: { id: "burn", name: "灼烧" } },
              ],
            },
          ],
        }),
      ),
    );
    expectShapeReject(
      action({
        stages: [{ ops: [{ kind: "remove_status", target: "{actor}" }] }],
      }),
    );
    expectShapeReject(
      action({
        stages: [{ ops: [{ kind: "apply_status", target: "someone", status: { id: "x", name: "y" } }] }],
      }),
    );
  });

  it("trigger_gm / notice 幂等键 / on_fail 编译", () => {
    const compiled = compile(
      action({
        stages: [
          {
            gate: "world.hp > 0",
            ops: [{ kind: "trigger_gm" }],
            on_fail: { ops: [{ kind: "notice", text: "失败", idempotent_key: "fail" }], stop: false },
            notice: "成功",
          },
        ],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.stages[0]?.onFail?.stop, false);
    assert.equal(compiled.stages[0]?.onFail?.ops[0]?.kind, "notice");
    assert.equal(compiled.stages[0]?.notice, "成功");
  });
});

describe("compileActionElements（数据条目选择器声明）", () => {
  it("source 须解析到数组或字典；支持数组与字典来源", () => {
    const compiled = compile(
      action({
        inputs: [],
        selectors: [
          { name: "item", source: "characters.{actor}.items", filter_by_tags: false, required: false },
          { name: "belief", source: "characters.{actor}.beliefs", label_path: "name", key_path: "id" },
          { name: "worldThing", source: "world.items" },
        ],
        stages: [{ ops: [] }],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.selectors[0]?.sourceRoot, "character");
    assert.equal(compiled.selectors[0]?.sourceRelative, "items");
    assert.equal(compiled.selectors[0]?.filterByTags, false);
    assert.equal(compiled.selectors[0]?.required, false);
    assert.equal(compiled.selectors[1]?.labelPath, "name");
    assert.equal(compiled.selectors[1]?.keyPath, "id");
  });

  it("source 非数组/字典、目标角色来源、非法 filter、重名保留名 → 拒", () => {
    expectReject(
      action({ inputs: [], selectors: [{ name: "x", source: "world.title" }], stages: [{ ops: [] }] }),
      /必须解析到数组或字典声明/,
    );
    expectReject(
      action({
        inputs: [],
        selectors: [{ name: "x", source: "characters.{target}.items" }],
        stages: [{ ops: [] }],
      }),
      /只能指向行动者或世界/,
    );
    expectReject(
      action({
        inputs: [],
        selectors: [{ name: "x", source: "characters.{actor}.items", filter: "1d6 > 2" }],
        stages: [{ ops: [] }],
      }),
      /骰子/,
    );
    expectReject(
      action({
        inputs: [{ name: "atk", path: "characters.{actor}.stats.ATKP" }],
        selectors: [{ name: "atk", source: "characters.{actor}.items" }],
        stages: [{ ops: [] }],
      }),
      /与保留名、输入重名/,
    );
    expectReject(
      action({
        inputs: [],
        selectors: [
          { name: "x", source: "characters.{actor}.items" },
          { name: "x", source: "characters.{actor}.items" },
        ],
        stages: [{ ops: [] }],
      }),
      /在定义内重复/,
    );
  });
});

describe("compileActionElements（路径口径）", () => {
  it("inputs 允许 number / string / boolean 标量末端", () => {
    const compiled = compile(
      action({
        inputs: [
          { name: "hp", path: "characters.{actor}.stats.HP" },
          { name: "title", path: "world.title" },
          { name: "flag", path: "characters.{actor}.flag" },
        ],
        stages: [{ ops: [] }],
      }),
    ).definitions["attack"]!;
    assert.deepEqual(compiled.inputs.map((input) => input.valueType), ["number", "string", "boolean"]);
    expectReject(
      action({
        inputs: [{ name: "tags", path: "characters.{actor}.has_tag" }],
        stages: [{ ops: [] }],
      }),
      /必须解析到 number \/ string \/ boolean 末端/,
    );
  });

  it("字面 CID / vars 层 / 占位段位置 / 路径根 / 时间分支 / 通配均按口径校验", () => {
    expectReject(
      action({
        inputs: [{ name: "hp", path: "characters.C1001.stats.HP" }],
        stages: [{ ops: [] }],
      }),
      /不支持字面 CID/,
    );
    expectReject(
      action({
        inputs: [{ name: "hp", path: "characters.{actor}.vars.stats.HP" }],
        stages: [{ ops: [] }],
      }),
      /不可解析/,
    );
    expectReject(
      action({
        inputs: [{ name: "hp", path: "characters.{actor}.stats.{target}" }],
        stages: [{ ops: [] }],
      }),
      /占位段/,
    );
    expectReject(
      action({
        inputs: [{ name: "hp", path: "world.{actor}.hp" }],
        stages: [{ ops: [] }],
      }),
      /占位段/,
    );
    expectReject(
      action({
        inputs: [{ name: "hp", path: "sys.cycles_since_gm" }],
        stages: [{ ops: [] }],
      }),
      /必须以 world\. 或 characters\. 开头/,
    );
    expectReject(
      action({
        inputs: [{ name: "min", path: "world.time.min" }],
        stages: [{ ops: [] }],
      }),
      /时间系统分支/,
    );
    expectReject(
      action({
        inputs: [{ name: "hp", path: "characters.{actor}.items[*].hp" }],
        stages: [{ ops: [] }],
      }),
      /数组通配/,
    );
  });

  it("精确下标与框架字段可解析", () => {
    const compiled = compile(
      action({
        inputs: [
          { name: "hp", path: "characters.{actor}.items[0].hp" },
          { name: "level", path: "characters.{actor}.level.current" },
        ],
        stages: [
          {
            ops: [{ kind: "set", path: "characters.{target}.level.current", op: "+=", expr: "1" }],
          },
        ],
      }),
    ).definitions["attack"]!;
    assert.equal(compiled.inputs[0]?.relative, "items[0].hp");
    assert.equal(compiled.inputs[1]?.relative, "level.current");
  });
});

describe("compileActionElements（目录身份）", () => {
  it("id 唯一、name 唯一；按 id 产出编译产物与 raw 定义", () => {
    const compiled = compile(
      action(),
      action({ id: "guard", name: "防御", stages: [{ ops: [] }] }),
    );
    assert.deepEqual(Object.keys(compiled.definitions), ["attack", "guard"]);
    assert.deepEqual(
      compiled.entries.map((entry) => [entry.id, entry.name, entry.group]),
      [
        ["attack", "攻击", false],
        ["guard", "防御", false],
      ],
    );
    assert.deepEqual(compiled.raw["guard"], action({ id: "guard", name: "防御", stages: [{ ops: [] }] }));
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
      () =>
        compileActionElements(
          [action(), action({ id: "guard", name: "防御", stages: [{ ops: [], gate: "nope > 1" }] })],
          template,
        ),
      /动作 "guard" 的 stages\[0\] 的 gate.*未声明的标识符 "nope"/,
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
