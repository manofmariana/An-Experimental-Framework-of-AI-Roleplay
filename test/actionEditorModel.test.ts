import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildActionDefinition,
  buildActionsPayload,
  normalizeActionFields,
} from "../web/views/action-editor-model.js";

// ---------------------------------------------------------------------------
// 配置页动作编辑器纯逻辑（unit 零 IO）：定义 ↔ 表单行状态、整份 PUT 载荷构造
// （公式按行拆分、空行过滤、半填行报错、id 非空/不重复先检）。
// ---------------------------------------------------------------------------

const ATTACK = {
  name: "攻击",
  description: "对目标造成伤害",
  target: "single",
  inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP.current" }],
  formulas: ["max(1, 1d6 + atk)"],
  effects: [{ path: "characters.{target}.vars.stats.HP.current", op: "-=", expr: "result1" }],
  notice: "{actor} 攻击了 {target}",
};

describe("normalizeActionFields", () => {
  it("服务端定义 → 表单行状态（formulas 换行连接），缺字段给空值", () => {
    const fields = normalizeActionFields(ATTACK);
    assert.equal(fields.name, "攻击");
    assert.equal(fields.target, "single");
    assert.equal(fields.formulasText, "max(1, 1d6 + atk)");
    assert.deepEqual(fields.inputs, ATTACK.inputs);
    assert.deepEqual(fields.effects, ATTACK.effects);

    const empty = normalizeActionFields(undefined);
    assert.equal(empty.target, "single");
    assert.equal(empty.formulasText, "");
    assert.deepEqual(empty.inputs, []);
    assert.deepEqual(empty.effects, []);
  });

  it("旧 target 值（none/character/characters）回落 single", () => {
    for (const legacy of ["none", "character", "characters"]) {
      assert.equal(normalizeActionFields({ ...ATTACK, target: legacy }).target, "single");
    }
  });
});

describe("buildActionDefinition", () => {
  it("公式按行拆分去空；全空 inputs/effects 行过滤；expr 留空 = 省略", () => {
    const definition = buildActionDefinition({
      name: " 攻击 ",
      description: " 伤害 ",
      target: "single",
      notice: " {actor} 攻击 {target} ",
      formulasText: " 1d6 + atk \n\n -def \r\n",
      inputs: [
        { name: " atk ", path: " characters.{actor}.vars.stats.ATKP.current " },
        { name: "", path: "" },
      ],
      effects: [
        { path: " characters.{target}.vars.stats.HP.current ", op: "-=", expr: " result1 " },
        { path: "characters.{target}.vars.stats.MP.current", op: "+=", expr: "" },
        { path: "", op: "=", expr: "" },
      ],
    });
    assert.deepEqual(definition, {
      name: "攻击",
      description: "伤害",
      target: "single",
      inputs: [{ name: "atk", path: "characters.{actor}.vars.stats.ATKP.current" }],
      formulas: ["1d6 + atk", "-def"],
      effects: [
        { path: "characters.{target}.vars.stats.HP.current", op: "-=", expr: "result1" },
        { path: "characters.{target}.vars.stats.MP.current", op: "+=" },
      ],
      notice: "{actor} 攻击 {target}",
    });
  });

  it("结构性预检：空 name/description/notice、非法 target、零公式、半填行", () => {
    const base = {
      name: "攻击", description: "伤害", target: "single", notice: "攻击",
      formulasText: "1", inputs: [], effects: [],
    };
    assert.throws(() => buildActionDefinition({ ...base, name: "" }), /name/);
    assert.throws(() => buildActionDefinition({ ...base, description: "" }), /description/);
    assert.throws(() => buildActionDefinition({ ...base, notice: "" }), /notice/);
    assert.throws(() => buildActionDefinition({ ...base, target: "self" }), /target/);
    assert.throws(() => buildActionDefinition({ ...base, target: "character" }), /target/);
    assert.throws(() => buildActionDefinition({ ...base, formulasText: "\n  \n" }), /公式/);
    assert.throws(
      () => buildActionDefinition({ ...base, inputs: [{ name: "atk", path: "" }] }),
      /同时填写 name 与 path/,
    );
    assert.throws(
      () => buildActionDefinition({ ...base, effects: [{ path: "", op: "-=", expr: "result" }] }),
      /缺少 path/,
    );
    assert.throws(
      () => buildActionDefinition({ ...base, effects: [{ path: "world.hp", op: "*=" }] }),
      /op 非法/,
    );
  });
});

describe("buildActionsPayload", () => {
  it("动作列表 → {actions: {id: 定义}}（整份 PUT 请求体）", () => {
    const payload = buildActionsPayload([{ id: "attack", ...normalizeActionFields(ATTACK) }]);
    assert.deepEqual(payload, { actions: { attack: ATTACK } });
  });

  it("id 为空 / 重复 → 抛错不提交", () => {
    const fields = normalizeActionFields(ATTACK);
    assert.throws(() => buildActionsPayload([{ id: " ", ...fields }]), /actionId/);
    assert.throws(
      () => buildActionsPayload([{ id: "attack", ...fields }, { id: "attack", ...fields }]),
      /重复/,
    );
  });

  it("空动作表 = {actions: {}}（允许清空）", () => {
    assert.deepEqual(buildActionsPayload([]), { actions: {} });
  });
});
