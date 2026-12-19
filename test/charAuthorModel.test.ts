/**
 * 角色作者纯逻辑单测（unit 层：零 IO）。
 * 覆盖 web/views/char-author-model.js 的 tools、vars 拆分/补全/合并与 vars.actions 草稿校验。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDefaultValueFromDecl,
  createEmptyActionDraft,
  describeTemplateVarFields,
  fillMissingVarsFromTemplate,
  formatContactListText,
  mergeCharacterVars,
  normalizeActionsDraftList,
  normalizeToolsList,
  parseContactListText,
  parseCustomVarsJson,
  splitCustomVars,
  validateAndSerializeActions,
  validateAndSerializeTools,
} from "../web/views/char-author-model.js";

describe("char-author-model：tools 联络工具", () => {
  it("归一化保留扩展键并去重媒介与联系人", () => {
    const tools = normalizeToolsList([
      { name: "对讲机", methods: ["A", "V", "A", "X"], list: [" @C0 ", "", "@C1001"], range: 500 },
    ]);
    assert.deepEqual(tools, [
      { name: "对讲机", methods: ["A", "V"], list: ["@C0", "@C1001"], extras: { range: 500 } },
    ]);
    assert.deepEqual(parseContactListText("@C0，@C1001, @C0  C1002"), ["@C0", "@C1001", "C1002"]);
    assert.equal(formatContactListText(["@C0", "@C1001"]), "@C0, @C1001");
  });

  it("校验空名、重名与空媒介，通过后输出干净对象", () => {
    assert.equal(validateAndSerializeTools([{ name: "", methods: ["A"], list: [] }]).ok, false);
    assert.equal(validateAndSerializeTools([{ name: "电话", methods: [], list: [] }]).ok, false);
    assert.equal(
      validateAndSerializeTools([
        { name: "电话", methods: ["A"], list: [] },
        { name: "电话", methods: ["V"], list: [] },
      ]).ok,
      false,
    );
    const ok = validateAndSerializeTools([
      { name: "电话", methods: ["A", "V"], list: ["@C0"], extras: { note: "便携" } },
    ]);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.tools, [{ note: "便携", name: "电话", methods: ["A", "V"], list: ["@C0"] }]);
    }
  });
});

describe("char-author-model：custom vars 拆分、补全与合并", () => {
  const sampleTemplate = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "tag_object_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [] } },
        exp: "number",
        bio: { valueType: "string", nullable: true },
        stats: {
          children: {
            HP: { children: { current: "number", max: "number" } },
            derived: { valueType: "number", formula: { expr: "1" } },
          },
        },
        traits: { array: { children: { name: "string" } } },
        buffs: { map: { keys: ["a", "b"], value: "number" } },
      },
    },
    types: {},
  };

  it("splitCustomVars 隔离 attachtags 与 actions 并保留其余自定义初值", () => {
    const split = splitCustomVars({
      attachtags: ["aud"],
      actions: [{ id: "a1" }],
      exp: 10,
      stats: { HP: { current: 50, max: 50 } },
    });
    assert.deepEqual(split.attachtags, ["aud"]);
    assert.equal(split.hasActionsKey, true);
    assert.deepEqual(split.actions, [{ id: "a1" }]);
    assert.deepEqual(split.custom, { exp: 10, stats: { HP: { current: 50, max: 50 } } });
  });

  it("fillMissingVarsFromTemplate 只补缺不覆写，且跳过公式与受管键", () => {
    assert.equal(buildDefaultValueFromDecl("boolean"), false);
    assert.deepEqual(buildDefaultValueFromDecl("string_list"), []);
    const { next, addedPaths } = fillMissingVarsFromTemplate(
      { stats: { HP: { current: 80 } } },
      sampleTemplate,
    );
    assert.deepEqual(next, {
      exp: 0,
      bio: null,
      stats: { HP: { current: 80, max: 0 } },
      traits: [],
      buffs: { a: 0, b: 0 },
    });
    assert.ok(addedPaths.includes("exp"));
    assert.ok(addedPaths.includes("stats.HP.max"));
    assert.ok(!addedPaths.some((p) => p.includes("has_tag") || p.includes("derived") || p.includes("attachtags")));

    const refs = describeTemplateVarFields(sampleTemplate);
    assert.ok(refs.some((r) => r.path === "exp" && r.kind === "number"));
    assert.ok(!refs.some((r) => r.path === "attachtags" || r.path === "has_tag"));
  });

  it("parseCustomVarsJson 拦截非对象与受管键，mergeCharacterVars 保持整洁", () => {
    assert.equal(parseCustomVarsJson("[]").ok, false);
    assert.equal(parseCustomVarsJson('{"attachtags":[]}').ok, false);
    assert.equal(parseCustomVarsJson('{"actions":[]}').ok, false);
    assert.equal(parseCustomVarsJson("{bad").ok, false);
    const parsed = parseCustomVarsJson('{"exp":5}');
    assert.equal(parsed.ok, true);

    const omitted = mergeCharacterVars({
      customVars: { exp: 5 },
      attachtags: ["vis"],
      actions: [],
      hadActionsKey: false,
    });
    assert.equal(Object.hasOwn(omitted, "actions"), false);

    const kept = mergeCharacterVars({
      customVars: { exp: 5 },
      attachtags: ["vis"],
      actions: [],
      hadActionsKey: true,
    });
    assert.deepEqual(kept.actions, []);
  });
});

describe("char-author-model：vars.actions 私有动作", () => {
  it("生成默认骨架并可无损往返校验序列化", () => {
    const first = createEmptyActionDraft([]);
    const second = createEmptyActionDraft([first]);
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.name, second.name);

    const serialized = validateAndSerializeActions([first, second]);
    assert.equal(serialized.ok, true);
    if (serialized.ok) {
      assert.equal(serialized.actions.length, 2);
      const restored = normalizeActionsDraftList(serialized.actions);
      assert.equal(restored[0]!.id, first.id);
      assert.equal(restored[1]!.name, second.name);
    }
  });

  it("拦截重名 id/name、非法 JSON、空 stages 与缺 ops 阶段", () => {
    const base = createEmptyActionDraft([]);
    assert.equal(validateAndSerializeActions([base, { ...base, name: "另一个" }]).ok, false);
    assert.equal(validateAndSerializeActions([base, { ...base, id: "other_id" }]).ok, false);
    assert.equal(validateAndSerializeActions([{ ...base, inputsText: "{bad" }]).ok, false);
    assert.equal(validateAndSerializeActions([{ ...base, stagesText: "[]" }]).ok, false);
    assert.equal(validateAndSerializeActions([{ ...base, stagesText: "[{}]" }]).ok, false);
    assert.equal(validateAndSerializeActions([{ ...base, targetAlive: "invalid" }]).ok, false);
  });
});
