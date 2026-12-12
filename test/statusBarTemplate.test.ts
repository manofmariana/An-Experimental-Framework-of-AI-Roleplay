/**
 * 状态栏可定制区契约（unit 套件，零 IO）：严格 schema + 绑定路径语义机检。
 * 夹具变量模板 = builders 的 TEST_VARS_TEMPLATE_RAW（world 业务树 + 框架 character 根
 * 合并 time 投影），与生产装配同一解析口径。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  emptyStatusBarTemplate,
  parseStatusBarTemplate,
  STATUS_PART_KINDS,
  validateStatusBarTemplate,
  type StatusBarTemplate,
} from "../src/compile/statusBarTemplate.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";

const VARS = parseVarsTemplate(TEST_VARS_TEMPLATE_RAW);

function parse(zones: unknown): StatusBarTemplate {
  return parseStatusBarTemplate({ zones });
}

/** 解析 + 语义机检（等价路由 PUT 的两段校验）；断言抛错消息。 */
function expectSemanticError(zones: unknown, re: RegExp): void {
  const template = parse(zones);
  assert.throws(() => validateStatusBarTemplate(template, { template: VARS }), re);
}

/** 单个部件模板（side 区）；语义机检。 */
function withSide(part: unknown): unknown {
  return { side: [part], bottom: [] };
}

describe("statusbar 模板 schema（严格形状）", () => {
  it("最小 {zones:{}} 与空 zones 解析为双空数组；emptyStatusBarTemplate 每次新建数组", () => {
    assert.deepEqual(parse({}), { zones: { side: [], bottom: [] } });
    assert.deepEqual(parse({ side: [], bottom: [] }), { zones: { side: [], bottom: [] } });
    assert.deepEqual(parse({ side: [{ part: "text", text: "HP" }] }), {
      zones: { side: [{ part: "text", text: "HP" }], bottom: [] },
    });
    // 空模板互不共享数组：改写一个不影响另一个
    const a = emptyStatusBarTemplate();
    const b = emptyStatusBarTemplate();
    a.zones.side.push({ part: "text", text: "x" });
    assert.deepEqual(b.zones.side, []);
    assert.notEqual(a.zones.side, b.zones.side);
  });

  it("未知键 / 未知 part / 非对象拒绝", () => {
    assert.throws(() => parseStatusBarTemplate({ zones: {}, extra: 1 }));
    assert.throws(() => parse({ side: [], bottom: [], top: [] }));
    assert.throws(() => parse({ side: [{ part: "chart", bind: "world.omen" }] }));
    assert.throws(() => parse({ side: [{ part: "menu", bind: "world.omen", extra: true }] }));
    assert.throws(() => parseStatusBarTemplate(null));
    assert.throws(() => parseStatusBarTemplate([]));
    assert.throws(() => parseStatusBarTemplate({})); // zones 必填
  });

  it("label 1-80 字、text ≤4000 字、单区最多 100 个部件", () => {
    assert.doesNotThrow(() => parse({ side: [{ part: "menu", bind: "world.omen", label: "一".repeat(80) }] }));
    assert.throws(() => parse({ side: [{ part: "menu", bind: "world.omen", label: "" }] }));
    assert.throws(() => parse({ side: [{ part: "menu", bind: "world.omen", label: "一".repeat(81) }] }));
    assert.doesNotThrow(() => parse({ side: [{ part: "text", text: "字".repeat(4000) }] }));
    assert.throws(() => parse({ side: [{ part: "text", text: "字".repeat(4001) }] }));
    const many = Array.from({ length: 100 }, () => ({ part: "text", text: "x" }));
    const ninetyNine = many.slice(0, 99);
    assert.doesNotThrow(() => parse({ side: ninetyNine }));
    assert.throws(() => parse({ side: many.slice(0, 100).concat([{ part: "text", text: "x" }]) }));
    assert.doesNotThrow(() => parse({ side: many }));
  });

  it("min/max 必须有限数（NaN/Infinity 拒绝）", () => {
    assert.throws(() => parse({ side: [{ part: "progress", bind: "world.hp", min: Number.POSITIVE_INFINITY }] }));
    assert.throws(() => parse({ side: [{ part: "progress", bind: "world.hp", max: Number.NaN }] }));
  });

  it("四类部件封闭集齐备", () => {
    assert.deepEqual([...STATUS_PART_KINDS], ["menu", "card", "progress", "text"]);
  });
});

describe("bind 类别约束（menu / card / text / progress）", () => {
  it("menu 可绑容器、数组、末端与两根根容器", () => {
    for (const bind of ["world", "world.region", "characters.C0", "characters.C0.skills", "world.omen"]) {
      const template = parse(withSide({ part: "menu", bind }));
      assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: VARS }), bind);
    }
  });

  it("card 必须末端；容器/数组/根容器拒绝", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "card", bind: "characters.C0.name" })), { template: VARS }),
    );
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "card", bind: "characters.C0.skills[0].name" })), {
        template: VARS,
      }),
    );
    for (const bind of ["world", "world.region", "characters.C0", "characters.C0.skills"]) {
      expectSemanticError(withSide({ part: "card", bind }), /statusbar\.json zones\.side\[0\]\.bind.*必须解析到末端/);
    }
  });

  it("text 字面量与 bind 形态都合法；bind 必须是末端", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "text", text: "生命值" })), { template: VARS }),
    );
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "text", bind: "characters.C0.name" })), { template: VARS }),
    );
    expectSemanticError(withSide({ part: "text", bind: "world.region" }), /必须解析到末端/);
  });

  it("progress 必须 number 末端", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "progress", bind: "world.hp", min: 0, max: 100 })), {
        template: VARS,
      }),
    );
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "progress", bind: "characters.C0.level.current" })), {
        template: VARS,
      }),
    );
    expectSemanticError(withSide({ part: "progress", bind: "characters.C0.name" }), /必须是 number 末端/);
    expectSemanticError(withSide({ part: "progress", bind: "world.region" }), /必须解析到末端/);
  });

  it("text 部件 bind 与 text 恰好其一；其余部件 bind 必填且 text 禁止", () => {
    expectSemanticError(withSide({ part: "text" }), /text 部件必须恰好提供 bind 与 text 之一/);
    expectSemanticError(withSide({ part: "text", bind: "world.omen", text: "x" }), /恰好提供/);
    expectSemanticError(withSide({ part: "menu" }), /menu 部件缺少 bind/);
    expectSemanticError(withSide({ part: "card", bind: "world.omen", text: "x" }), /不允许 text/);
  });

  it("min/max 只允许 progress", () => {
    expectSemanticError(withSide({ part: "menu", bind: "world.omen", min: 0 }), /只允许用于 progress/);
    expectSemanticError(withSide({ part: "card", bind: "world.omen", max: 10 }), /只允许用于 progress/);
    expectSemanticError(withSide({ part: "text", text: "x", min: 0 }), /只允许用于 progress/);
  });

  it("bind 未声明路径拒绝（消息含定位与原始解析错误）", () => {
    expectSemanticError(withSide({ part: "menu", bind: "world.nope" }), /statusbar\.json zones\.side\[0\]\.bind.*不可解析/);
  });
});

describe("绝对路径解析（world / characters.<cid>）", () => {
  it("裸 characters、非法 cid、相对路径均拒绝", () => {
    expectSemanticError(withSide({ part: "menu", bind: "characters" }), /不能只写 characters/);
    expectSemanticError(withSide({ part: "menu", bind: "characters.hero.name" }), /角色 id 非法/);
    expectSemanticError(withSide({ part: "menu", bind: "skills[0].name" }), /必须以 world 或 characters/);
    expectSemanticError(withSide({ part: "menu", bind: "events" }), /必须以 world 或 characters/);
  });

  it("空段（含 ..）与 [*] 通配拒绝", () => {
    expectSemanticError(withSide({ part: "menu", bind: "world..region" }), /含空段/);
    expectSemanticError(withSide({ part: "menu", bind: "characters.C0..name" }), /含空段/);
    expectSemanticError(withSide({ part: "menu", bind: "world.region[*].fog" }), /不允许使用 \[\*\] 通配/);
    expectSemanticError(withSide({ part: "menu", bind: "characters[*].name" }), /不允许使用 \[\*\] 通配/);
  });

  it("characters.<cid> 单独出现 = 角色根容器", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "menu", bind: "characters.C0" })), { template: VARS }),
    );
    expectSemanticError(withSide({ part: "card", bind: "characters.C0" }), /必须解析到末端/);
  });

  it("数字下标可穿越数组层", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(parse(withSide({ part: "menu", bind: "characters.C0.skills[0]" })), {
        template: VARS,
      }),
    );
  });
});

describe("condition（绝对路径且末端）", () => {
  it("末端通过（任意 valueType），容器/数组/相对路径拒绝", () => {
    for (const condition of ["world.omen", "world.region.fog", "characters.C0.name", "characters.C0.level.current"]) {
      const template = parse(withSide({ part: "menu", bind: "world.omen", condition }));
      assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: VARS }), condition);
    }
    expectSemanticError(withSide({ part: "menu", bind: "world.omen", condition: "world.region" }), /condition.*末端/);
    expectSemanticError(withSide({ part: "menu", bind: "world.omen", condition: "characters.C0.skills" }), /condition.*末端/);
    expectSemanticError(withSide({ part: "menu", bind: "world.omen", condition: "omen" }), /必须以 world 或 characters/);
  });
});

describe("repeat（结构化数组 + 元素内相对 bind）", () => {
  it("repeat 绑数组、bind 相对元素通过", () => {
    for (const part of ["card", "text", "menu"] as const) {
      const template = parse(withSide({ part, bind: "name", repeat: "characters.C0.skills" }));
      assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: VARS }), part);
    }
  });

  it("repeat 非数组、bind 不在元素内、repeat 缺 bind 均拒绝", () => {
    expectSemanticError(withSide({ part: "card", bind: "omen", repeat: "world.region" }), /必须解析到结构化数组/);
    expectSemanticError(withSide({ part: "card", bind: "omen", repeat: "world.omen" }), /必须解析到结构化数组/);
    expectSemanticError(withSide({ part: "card", bind: "world.omen", repeat: "characters.C0.skills" }), /不可解析/);
    expectSemanticError(withSide({ part: "card", bind: "nope", repeat: "characters.C0.skills" }), /不可解析/);
    expectSemanticError(withSide({ part: "text", text: "x", repeat: "characters.C0.skills" }), /repeat 需要同时提供 bind/);
  });

  it("repeat 下 condition 仍按绝对路径解析（不相对元素）", () => {
    assert.doesNotThrow(() =>
      validateStatusBarTemplate(
        parse(withSide({ part: "card", bind: "name", repeat: "characters.C0.skills", condition: "world.omen" })),
        { template: VARS },
      ),
    );
    expectSemanticError(
      withSide({ part: "card", bind: "name", repeat: "characters.C0.skills", condition: "omen" }),
      /必须以 world 或 characters/,
    );
  });
});

describe("progress min/max 范围", () => {
  it("按生效范围 min < max；缺省补 0/100，单边越界、相等、倒置拒绝", () => {
    assert.doesNotThrow(() => {
      const template = parse(withSide({ part: "progress", bind: "world.hp", min: -10, max: 0 }));
      validateStatusBarTemplate(template, { template: VARS });
    });
    expectSemanticError(withSide({ part: "progress", bind: "world.hp", min: 5, max: 5 }), /min 必须小于 max/);
    expectSemanticError(withSide({ part: "progress", bind: "world.hp", min: 10, max: 0 }), /min 必须小于 max/);
    // 单边给值也要落在缺省对侧之内（min 缺省 0 / max 缺省 100）
    expectSemanticError(withSide({ part: "progress", bind: "world.hp", min: 100 }), /min 必须小于 max/);
    expectSemanticError(withSide({ part: "progress", bind: "world.hp", max: 0 }), /min 必须小于 max/);
  });
});

// ---------------------------------------------------------------------------
// 键值映射节点（map）：menu 可绑映射本身/动态键，card/progress/text 绑动态键下的末端
// ---------------------------------------------------------------------------

/** 映射模板：resources 开放动态键（元素 = origin/current 两个 number 末端），traits 封闭键。 */
const MAP_VARS = parseVarsTemplate({
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      resources: { map: { type: "resource" } },
      traits: { map: { type: "resource", keys: ["HP", "MP"] } },
    },
  },
  types: { resource: { children: { origin: "number", current: "number" } } },
});

function expectMapError(zones: unknown, re: RegExp): void {
  const template = parse(zones);
  assert.throws(() => validateStatusBarTemplate(template, { template: MAP_VARS }), re);
}

describe("键值映射 bind：menu 可绑映射本身与动态键，card/progress/text 绑动态键下的末端", () => {
  it("menu 可绑映射节点本身、元素结构（动态键）与动态键下的末端", () => {
    for (const bind of [
      "characters.C0.resources",
      "characters.C0.resources.HP",
      "characters.C0.resources.HP.current",
      "characters.C0.traits",
    ]) {
      const template = parse(withSide({ part: "menu", bind }));
      assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: MAP_VARS }), bind);
    }
  });

  it("card/text 绑动态键下的末端放行；绑映射本身或元素结构 = 拒绝（带节点类别）", () => {
    const ok = parse(
      withSide({ part: "card", bind: "characters.C0.resources.HP.current" }),
    );
    assert.doesNotThrow(() => validateStatusBarTemplate(ok, { template: MAP_VARS }));
    const okText = parse(withSide({ part: "text", bind: "characters.C0.resources.HP.current" }));
    assert.doesNotThrow(() => validateStatusBarTemplate(okText, { template: MAP_VARS }));
    expectMapError(withSide({ part: "card", bind: "characters.C0.resources" }), /必须解析到末端（当前为键值映射）/);
    expectMapError(withSide({ part: "card", bind: "characters.C0.resources.HP" }), /必须解析到末端（当前为容器）/);
  });

  it("progress 绑动态键下的 number 末端放行", () => {
    const template = parse(
      withSide({ part: "progress", bind: "characters.C0.resources.HP.current", min: 0, max: 100 }),
    );
    assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: MAP_VARS }));
  });

  it("映射层拒绝 [*] 通配、数字下标与封闭键表外的键", () => {
    expectMapError(withSide({ part: "menu", bind: "characters.C0.resources[*].current" }), /不允许使用 \[\*\] 通配/);
    expectMapError(withSide({ part: "menu", bind: "characters.C0.resources[0].current" }), /不可解析/);
    expectMapError(withSide({ part: "card", bind: "characters.C0.traits.LUCK.origin" }), /不可解析/);
    expectMapError(withSide({ part: "menu", bind: "characters.C0.resources.value" }), /不可解析/);
  });

  it("repeat 必须结构化数组：映射节点拒绝（带节点类别）", () => {
    expectMapError(
      withSide({ part: "card", bind: "current", repeat: "characters.C0.resources" }),
      /必须解析到结构化数组（当前为键值映射）/,
    );
  });

  it("condition 绑动态键下的末端放行", () => {
    const template = parse(
      withSide({
        part: "card",
        bind: "characters.C0.resources.HP.current",
        condition: "characters.C0.resources.HP.origin",
      }),
    );
    assert.doesNotThrow(() => validateStatusBarTemplate(template, { template: MAP_VARS }));
  });
});

describe("number_list 末端：按普通末端放行（card），progress 仍只接受 number", () => {
  const NUMS_VARS = parseVarsTemplate({
    world: { children: { nums: "number_list" } },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      },
    },
  });
  it("card 可绑 number_list；progress 拒绝（必须是 number）", () => {
    const card = parse(withSide({ part: "card", bind: "world.nums" }));
    assert.doesNotThrow(() => validateStatusBarTemplate(card, { template: NUMS_VARS }));
    const progress = parse(withSide({ part: "progress", bind: "world.nums" }));
    assert.throws(
      () => validateStatusBarTemplate(progress, { template: NUMS_VARS }),
      /必须是 number 末端（当前为 number_list）/,
    );
  });
});
