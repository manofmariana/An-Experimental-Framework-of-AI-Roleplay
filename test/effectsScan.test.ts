/**
 * 数值规则扫描（effects.json 注册表 + 模板 scan 绑定）单元测试（unit 层，纯内存零 IO）。
 * 覆盖：注册表解析闸（命名组/编译/flags/未知键）；模板 scan 绑定校验（pattern 存在、
 * source/base 末端类型、同根限定、注册表缺省拒装、实例公式拒装）；求值聚合（flat/percent
 * 分桶、可叠加求和/不可叠加取强、普通/独立乘区、逐区钳零、count 有效词条数）、目标不匹配
 * 与自然语言碎片忽略、条件表达式过滤与缺变量抛错、除零/非正系数抛错、空贡献、多 source
 * 合并；分类 groupBy/groupPrefix、依赖图（scan 的 source/groupBy/base 进 deps、数组通配段
 * 归一化、数组元素内公式挂载前缀补齐）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDerivedPlan,
  buildRootDerivedPlan,
  evalDerived,
  evalDerivedTarget,
} from "../src/vars/derived.js";
import {
  EMPTY_EFFECTS_REGISTRY,
  parseEffectsRegistry,
  parseEffectsRegistryOrEmpty,
} from "../src/vars/effects.js";
import { parseVarsTemplate, type TerminalDecl } from "../src/vars/template.js";
import { normalizeInstance, readTerminal, type InstanceNode } from "../src/vars/tree.js";

// ---------------------------------------------------------------------------
// 测试基建：一条可带条件的数值规则 + 扫描模板
// ---------------------------------------------------------------------------

/** 规则：`HP+10` / `HP-5` / `HP*1.5` / `HP+10[tier>5]`（可选条件组）。 */
const STAT_MOD = String.raw`(?<stat>[A-Za-z]+)\s*(?<op>[+\-*/])\s*(?<value>\d+(?:\.\d+)?)(?:\[(?<cond>[^\]]+)\])?`;

const REGISTRY = parseEffectsRegistry({ patterns: { stat_mod: { regex: STAT_MOD } } });

const CHARACTER = {
  children: {
    attachtags: "string_list",
    tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
  },
};

const SCAN_TEMPLATE = {
  world: {
    children: {
      base: "number",
      tier: "number",
      note: "string",
      items: { array: { children: { effects: "string" } } },
      other: { array: { children: { effects: "string" } } },
      total: {
        valueType: "number",
        formula: {
          expr: "hp",
          binds: {
            hp: { scan: { source: ["items[*].effects"], pattern: "stat_mod", target: "HP", base: "base" } },
          },
        },
      },
      tally: {
        valueType: "number",
        formula: {
          expr: "hp",
          binds: {
            hp: {
              scan: { source: ["items[*].effects"], pattern: "stat_mod", target: "HP", base: "base", op: "count" },
            },
          },
        },
      },
      gated: {
        valueType: "number",
        formula: {
          expr: "hp",
          binds: {
            hp: { scan: { source: ["items[*].effects"], pattern: "stat_mod", target: "HP", base: "base" } },
            tier: "tier",
          },
        },
      },
      merged: {
        valueType: "number",
        formula: {
          expr: "hp",
          binds: {
            hp: {
              scan: {
                source: ["items[*].effects", "other[*].effects"],
                pattern: "stat_mod",
                target: "HP",
                base: "base",
              },
            },
          },
        },
      },
    },
  },
  character: CHARACTER,
};

const TPL = parseVarsTemplate(SCAN_TEMPLATE, REGISTRY);

function worldInstance(raw: Record<string, unknown>): InstanceNode {
  return normalizeInstance(raw, TPL.world, "w") as InstanceNode;
}

function evalWorld(path: string, instance: InstanceNode): unknown {
  const decl = TPL.resolve("world", path) as TerminalDecl;
  return evalDerived(decl, instance, {
    resolve: (p) => readTerminal(instance, TPL.world, p, "value"),
    declRoot: TPL.world,
  });
}

/** 只声明一个数值末端 target 的世界根（scan 校验用例按需换 formula）。 */
function worldWithFormula(formula: unknown): unknown {
  return {
    world: {
      children: {
        base: "number",
        tier: "number",
        note: "string",
        items: { array: { children: { effects: "string" } } },
        target: { valueType: "number", formula },
      },
    },
    character: CHARACTER,
  };
}

function scanBind(overrides?: { source?: unknown; pattern?: unknown; target?: unknown; base?: unknown; op?: unknown }): unknown {
  return {
    expr: "hp",
    binds: {
      hp: {
        scan: {
          source: overrides?.source ?? ["items[*].effects"],
          pattern: overrides?.pattern ?? "stat_mod",
          target: overrides?.target ?? "HP",
          base: overrides?.base ?? "base",
          ...(overrides?.op !== undefined ? { op: overrides.op } : {}),
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 注册表解析
// ---------------------------------------------------------------------------

describe("parseEffectsRegistry：规则注册表解析", () => {
  it("合法规则：产出 id/regex/matcher（始终带 g，flags 可选 i）", () => {
    const pattern = REGISTRY.patterns["stat_mod"];
    assert.ok(pattern);
    assert.equal(pattern.id, "stat_mod");
    assert.equal(pattern.regex, STAT_MOD);
    assert.ok(pattern.matcher instanceof RegExp);
    assert.equal(pattern.matcher.global, true);
    assert.equal(pattern.matcher.ignoreCase, false);

    const insensitive = parseEffectsRegistry({ patterns: { p: { regex: STAT_MOD, flags: "i" } } });
    assert.equal(insensitive.patterns["p"]?.matcher.ignoreCase, true);
    assert.equal(insensitive.patterns["p"]?.matcher.global, true);
  });

  it("缺 stat/op/value 命名捕获组 = 报错并指出 pattern id；正则编译失败 / 未知键 / 非法 flags 同样拒装", () => {
    assert.throws(
      () => parseEffectsRegistry({ patterns: { bad: { regex: String.raw`(?<op>[+\-])(?<value>\d+)` } } }),
      /pattern "bad" 缺少命名捕获组 "stat"/,
    );
    assert.throws(
      () => parseEffectsRegistry({ patterns: { bad: { regex: String.raw`(?<stat>HP)(?<value>\d+)` } } }),
      /pattern "bad" 缺少命名捕获组 "op"/,
    );
    assert.throws(
      () => parseEffectsRegistry({ patterns: { bad: { regex: String.raw`(?<stat>HP)(?<op>[+])` } } }),
      /pattern "bad" 缺少命名捕获组 "value"/,
    );
    // 命名组齐但正则语法错误
    assert.throws(
      () => parseEffectsRegistry({ patterns: { broken: { regex: String.raw`(?<stat>a)(?<op>b)(?<value>c)(` } } }),
      /pattern "broken" 的正则无法编译/,
    );
    // 未知键：顶层与 pattern 内都拒（strict）
    assert.throws(() => parseEffectsRegistry({ patterns: {}, extra: 1 }), /Unrecognized key/);
    assert.throws(
      () => parseEffectsRegistry({ patterns: { p: { regex: STAT_MOD, extra: 1 } } }),
      /Unrecognized key/,
    );
    // flags 只允许空串 / "i"
    assert.throws(() => parseEffectsRegistry({ patterns: { p: { regex: STAT_MOD, flags: "g" } } }));
  });

  it("缺 patterns 键 = 空注册表；文件缺失按空注册表处理", () => {
    assert.deepEqual(parseEffectsRegistry({}), { patterns: {}, groups: {} });
    assert.deepEqual(EMPTY_EFFECTS_REGISTRY, { patterns: {}, groups: {} });
    assert.equal(parseEffectsRegistryOrEmpty(null), EMPTY_EFFECTS_REGISTRY);
  });

  it("groups 解析：缺省策略、显式开关、other 保留、未知键拒绝", () => {
    const registry = parseEffectsRegistry({
      patterns: { p: { regex: STAT_MOD } },
      groups: {
        g: { independentMultiplier: true },
        h: { stackable: false },
      },
    });
    assert.deepEqual(registry.groups, {
      g: { stackable: true, independentMultiplier: true },
      h: { stackable: false, independentMultiplier: false },
    });
    assert.throws(
      () => parseEffectsRegistry({ groups: { other: { stackable: false } } }),
      /other.*保留兜底/,
    );
    assert.throws(
      () => parseEffectsRegistry({ groups: { g: { unknown: true } } }),
      /Unrecognized key/,
    );
  });
});

// ---------------------------------------------------------------------------
// 模板 scan 绑定校验
// ---------------------------------------------------------------------------

describe("parseVarsTemplate：scan 绑定校验", () => {
  it("合法 scan：op 缺省 sum；source/base 原文保留，matcher 带 g", () => {
    const tpl = parseVarsTemplate(worldWithFormula(scanBind()), REGISTRY);
    const decl = tpl.resolve("world", "target") as TerminalDecl;
    assert.equal(decl.formula?.kind, "expr");
    const bind = decl.formula?.kind === "expr" ? decl.formula.binds["hp"] : undefined;
    assert.ok(bind);
    assert.equal(bind.kind, "scan");
    if (bind.kind !== "scan") return;
    assert.equal(bind.scan.op, "sum");
    assert.deepEqual(bind.scan.sources, [{ path: "items[*].effects", group: "other" }]);
    assert.equal(bind.scan.base, "base");
    assert.equal(bind.scan.target, "HP");
    assert.equal(bind.scan.matcher.global, true);

    const counted = parseVarsTemplate(worldWithFormula(scanBind({ op: "count" })), REGISTRY);
    const countedDecl = counted.resolve("world", "target") as TerminalDecl;
    const countedBind = countedDecl.formula?.kind === "expr" ? countedDecl.formula.binds["hp"] : undefined;
    assert.equal(countedBind?.kind === "scan" ? countedBind.scan.op : undefined, "count");
  });

  it("无 effects 注册表 = 拒装（含 scan 的模板必需注册表）", () => {
    assert.throws(() => parseVarsTemplate(worldWithFormula(scanBind())), /scan 需要 effects 注册表/);
  });

  it("未知 pattern = 拒装", () => {
    assert.throws(
      () => parseVarsTemplate(worldWithFormula(scanBind({ pattern: "nope" })), REGISTRY),
      /未注册的 pattern "nope"/,
    );
  });

  it("source 必须指向 string 末端、base 必须指向 number 末端", () => {
    assert.throws(
      () => parseVarsTemplate(worldWithFormula(scanBind({ source: ["tier"] })), REGISTRY),
      /scan source "tier" 必须解析到 string 末端/,
    );
    assert.throws(
      () => parseVarsTemplate(worldWithFormula(scanBind({ base: "note" })), REGISTRY),
      /scan base "note" 必须解析到 number 末端/,
    );
  });

  it("source/base 必须同根相对路径（不得带 world./characters. 前缀）", () => {
    assert.throws(
      () => parseVarsTemplate(worldWithFormula(scanBind({ source: ["world.items[*].effects"] })), REGISTRY),
      /必须是同根相对路径/,
    );
    assert.throws(
      () => parseVarsTemplate(worldWithFormula(scanBind({ base: "world.base" })), REGISTRY),
      /必须是同根相对路径/,
    );
  });

  it("scan 形状闸：source 空数组 / target 空串 / 未知键都拒", () => {
    assert.throws(() => parseVarsTemplate(worldWithFormula(scanBind({ source: [] })), REGISTRY));
    assert.throws(() => parseVarsTemplate(worldWithFormula(scanBind({ target: "" })), REGISTRY));
    assert.throws(
      () =>
        parseVarsTemplate(
          worldWithFormula({
            expr: "hp",
            binds: {
              hp: {
                scan: {
                  source: ["items[*].effects"],
                  pattern: "stat_mod",
                  target: "HP",
                  base: "base",
                  extra: 1,
                },
              },
            },
          }),
          REGISTRY,
        ),
      /Unrecognized key/,
    );
  });

  it("实例携带的 formula 出现 scan = 拒（实例校验无注册表上下文）", () => {
    assert.throws(
      () =>
        normalizeInstance(
          {
            base: {
              value: 100,
              formula: {
                expr: "hp",
                binds: { hp: { scan: { source: ["items[*].effects"], pattern: "stat_mod", target: "HP", base: "base" } } },
              },
            },
          },
          TPL.world,
          "w",
        ),
      /scan 需要 effects 注册表/,
    );
  });
});

// ---------------------------------------------------------------------------
// 求值
// ---------------------------------------------------------------------------

describe("scan 求值：sum / count", () => {
  it("sum：flat 求和后乘 percent（base 100，+10、-5、*1.5 → 157.5）", () => {
    const instance = worldInstance({
      base: 100,
      tier: 7,
      items: [{ effects: "HP+10" }, { effects: "HP-5" }, { effects: "HP*1.5" }],
    });
    assert.equal(evalWorld("total", instance), 157.5);
  });

  it("count：返回通过过滤的贡献条数（忽略 base 与运算符）", () => {
    const instance = worldInstance({
      base: 100,
      tier: 7,
      items: [{ effects: "HP+10" }, { effects: "HP-5" }, { effects: "HP*1.5" }],
    });
    assert.equal(evalWorld("tally", instance), 3);
  });

  it("count 不依赖 base 实例：base 有声明无实例也能计数", () => {
    const instance = worldInstance({ tier: 7, items: [{ effects: "HP+10" }] });
    const plan = buildRootDerivedPlan(TPL.world, instance);
    const target = plan.find((t) => t.path === "tally");
    assert.ok(target);
    assert.equal(evalDerivedTarget(target, TPL.world, instance), 1);
  });

  it("空 value 组 = 自然语言忽略（不记 0 贡献）", () => {
    const loose = parseEffectsRegistry({
      patterns: { loose: { regex: String.raw`(?<stat>[A-Z]+)(?<op>[+\-])(?<value>\d*)` } },
    });
    const tpl = parseVarsTemplate(
      {
        world: {
          children: {
            base: "number",
            items: { array: { children: { effects: "string" } } },
            total: {
              valueType: "number",
              formula: {
                expr: "hp",
                binds: {
                  hp: { scan: { source: ["items[*].effects"], pattern: "loose", target: "HP", base: "base" } },
                },
              },
            },
          },
        },
        character: CHARACTER,
      },
      loose,
    );
    const instance = normalizeInstance({ base: 100, items: [{ effects: "HP+" }] }, tpl.world, "w") as InstanceNode;
    const decl = tpl.resolve("world", "total") as TerminalDecl;
    const value = evalDerived(decl, instance, {
      resolve: (p) => readTerminal(instance, tpl.world, p, "value"),
      declRoot: tpl.world,
    });
    assert.equal(value, 100);
  });

  it("stat 不匹配 + 认不出的文本 = 忽略（自然语言碎片不参与）", () => {
    const instance = worldInstance({
      base: 100,
      tier: 7,
      items: [
        { effects: "MP+10" },
        { effects: "这是一段自然语言。" },
        { effects: "HP+abc" },
        { effects: "HP^2" },
      ],
    });
    assert.equal(evalWorld("total", instance), 100);
    assert.equal(evalWorld("tally", instance), 0);
  });

  it("条件表达式：真则贡献、假则跳过；引用未定义变量 = 抛错", () => {
    const hit = worldInstance({ base: 100, tier: 7, items: [{ effects: "HP+10[tier>5]" }] });
    assert.equal(evalWorld("gated", hit), 110);
    const miss = worldInstance({ base: 100, tier: 3, items: [{ effects: "HP+10[tier>5]" }] });
    assert.equal(evalWorld("gated", miss), 100);
    const broken = worldInstance({ base: 100, tier: 7, items: [{ effects: "HP+10[missing>5]" }] });
    assert.throws(() => evalWorld("gated", broken), /变量 "missing" 未提供/);
  });

  it("除法除数为 0 = 抛错（整次求值拒绝）", () => {
    const instance = worldInstance({ base: 100, tier: 7, items: [{ effects: "HP/0" }] });
    assert.throws(() => evalWorld("total", instance), /除数为 0/);
  });

  it("空贡献：sum 返回 base，count 返回 0", () => {
    const instance = worldInstance({ base: 100, tier: 7 });
    assert.equal(evalWorld("total", instance), 100);
    assert.equal(evalWorld("tally", instance), 0);
    const empty = worldInstance({ base: 100, tier: 7, items: [] });
    assert.equal(evalWorld("total", empty), 100);
    assert.equal(evalWorld("tally", empty), 0);
  });

  it("多 source 按 source 数组顺序累积", () => {
    const instance = worldInstance({
      base: 100,
      tier: 7,
      items: [{ effects: "HP+10" }],
      other: [{ effects: "HP*2" }],
    });
    assert.equal(evalWorld("merged", instance), 220);
  });
});

// ---------------------------------------------------------------------------
// 依赖图
// ---------------------------------------------------------------------------

describe("scan 依赖：source/base 进 deps 且数组通配段归一化", () => {
  it("expr 的 scan 绑定 = source ∪ base；`键[*]` 归一化为点分通配段", () => {
    const plan = buildDerivedPlan(TPL.world);
    assert.deepEqual(plan.deps["total"], ["items.*.effects", "base"]);
    assert.deepEqual(plan.deps["tally"], ["items.*.effects", "base"]);
    assert.deepEqual(plan.deps["gated"], ["items.*.effects", "base", "tier"]);
    assert.deepEqual(plan.deps["merged"], ["items.*.effects", "other.*.effects", "base"]);
  });

  it("数组元素结构内的 scan 公式：挂载前缀补齐，source/base 的 `*` 段按元素下标替换", () => {
    const tpl = parseVarsTemplate(
      {
        world: {
          children: {
            hero: {
              array: {
                children: {
                  base: "number",
                  effects: { array: { children: { text: "string" } } },
                  hp: {
                    valueType: "number",
                    formula: {
                      expr: "hp",
                      binds: {
                        hp: {
                          scan: {
                            source: ["effects[*].text"],
                            pattern: "stat_mod",
                            target: "HP",
                            base: "base",
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        character: CHARACTER,
      },
      REGISTRY,
    );
    const instance = normalizeInstance(
      { hero: [{ base: 50, effects: [{ text: "HP+5" }] }] },
      tpl.world,
      "w",
    ) as InstanceNode;
    const plan = buildRootDerivedPlan(tpl.world, instance);
    const target = plan.find((t) => t.path === "hero.0.hp");
    assert.ok(target, "元素内 scan 从动末端按下标枚举");
    assert.equal(evalDerivedTarget(target, tpl.world, instance), 55);
  });
});

// ---------------------------------------------------------------------------
// 分类与叠加策略（groups / groupBy / flat-percent / 独立乘区 / 钳零）
// ---------------------------------------------------------------------------

const PERCENT_MOD = String.raw`(?<stat>[A-Za-z]+)\s*(?<op>[+\-*/])\s*(?<value>\d+(?:\.\d+)?)(?<percent>%)?`;

const CAT_REGISTRY = parseEffectsRegistry({
  patterns: { mod: { regex: PERCENT_MOD } },
  groups: {
    "stack:potion": { stackable: true },
    "no:potion": { stackable: false },
    "indep:aura": { stackable: true, independentMultiplier: true },
    "indep:fire": { stackable: true, independentMultiplier: true },
    "noindep:aura": { stackable: false, independentMultiplier: true },
    "slot:head": { stackable: false },
  },
});

function catScan(source: unknown[], op?: "sum" | "count"): unknown {
  return {
    valueType: "number",
    formula: {
      expr: "v",
      binds: {
        v: {
          scan: {
            source,
            pattern: "mod",
            target: "ATK",
            base: "base",
            ...(op !== undefined ? { op } : {}),
          },
        },
      },
    },
  };
}

const CAT_TEMPLATE = parseVarsTemplate(
  {
    world: {
      children: {
        base: "number",
        items: { array: { children: { effects: "string", category: "string" } } },
        skills: { array: { children: { effects: "string", category: "string" } } },
        equipments: {
          children: {
            head: { array: { children: { effects: "string", category: "string" } } },
            rings: { array: { children: { effects: "string", category: "string" } } },
          },
        },
        stackTotal: catScan([{ path: "items[*].effects", groupBy: "category", groupPrefix: "stack" }]),
        noTotal: catScan([{ path: "items[*].effects", groupBy: "category", groupPrefix: "no" }]),
        indepTotal: catScan([{ path: "skills[*].effects", groupBy: "category", groupPrefix: "indep" }]),
        noindepTotal: catScan([{ path: "skills[*].effects", groupBy: "category", groupPrefix: "noindep" }]),
        headTotal: catScan([{ path: "equipments.head[*].effects", group: "slot:head" }]),
        otherTotal: catScan(["items[*].effects"]),
        countNo: catScan([{ path: "items[*].effects", groupBy: "category", groupPrefix: "no" }], "count"),
      },
    },
    character: CHARACTER,
  },
  CAT_REGISTRY,
);

function catInstance(raw: Record<string, unknown>): InstanceNode {
  return normalizeInstance(raw, CAT_TEMPLATE.world, "w") as InstanceNode;
}

function catEval(path: string, raw: Record<string, unknown>): unknown {
  const instance = catInstance(raw);
  const decl = CAT_TEMPLATE.resolve("world", path) as TerminalDecl;
  return evalDerived(decl, instance, {
    resolve: (p) => readTerminal(instance, CAT_TEMPLATE.world, p, "value"),
    declRoot: CAT_TEMPLATE.world,
  });
}

describe("scan 分类与叠加策略", () => {
  it("可叠加组：flat 求和、percent 求和后乘算", () => {
    const value = catEval("stackTotal", {
      base: 100,
      items: [
        { effects: "ATK+3", category: "potion" },
        { effects: "ATK+1", category: "potion" },
        { effects: "ATK+20%", category: "potion" },
        { effects: "ATK+50%", category: "potion" },
      ],
    });
    assert.ok(typeof value === "number" && Math.abs(value - 176.8) < 1e-9);
  });

  it("不可叠加组：flat/percent 各自取绝对值最大，平手取先出现", () => {
    const value = catEval("noTotal", {
      base: 100,
      items: [
        { effects: "ATK+3", category: "potion" },
        { effects: "ATK+1", category: "potion" },
        { effects: "ATK+20%", category: "potion" },
        { effects: "ATK+50%", category: "potion" },
      ],
    });
    // flat 取 +3，percent 取 +50% → (100+3)*1.5
    assert.equal(value, 154.5);
  });

  it("旧 * / / 自动换算为百分比；可叠加时求和", () => {
    const value = catEval("stackTotal", {
      base: 100,
      items: [
        { effects: "ATK*1.5", category: "potion" },
        { effects: "ATK*0.8", category: "potion" },
      ],
    });
    // +50% + (-20%) = +30%
    assert.equal(value, 130);
    const divided = catEval("stackTotal", {
      base: 100,
      items: [{ effects: "ATK/2", category: "potion" }],
    });
    assert.equal(divided, 50);
  });

  it("不可叠加组的旧 * 按绝对值取强", () => {
    const value = catEval("noTotal", {
      base: 100,
      items: [
        { effects: "ATK*1.5", category: "potion" },
        { effects: "ATK*0.8", category: "potion" },
      ],
    });
    assert.equal(value, 150);
  });

  it("独立乘区：分类的 percent 不并入普通乘区，各自连乘", () => {
    const value = catEval("indepTotal", {
      base: 100,
      skills: [
        { effects: "ATK+20%", category: "aura" },
        { effects: "ATK+50%", category: "aura" },
      ],
    });
    assert.equal(value, 170);
  });

  it("多个独立分类各自成区，按乘法叠加", () => {
    const value = catEval("indepTotal", {
      base: 100,
      skills: [
        { effects: "ATK+20%", category: "aura" },
        { effects: "ATK+50%", category: "fire" },
      ],
    });
    assert.equal(value, 180);
  });

  it("不可叠加 + 独立乘区：先取强再作为独立乘区", () => {
    const value = catEval("noindepTotal", {
      base: 100,
      skills: [
        { effects: "ATK+20%", category: "aura" },
        { effects: "ATK+50%", category: "aura" },
      ],
    });
    assert.equal(value, 150);
  });

  it("group 常量：装备槽位分类，不依赖 item.category", () => {
    const value = catEval("headTotal", {
      base: 100,
      equipments: { head: [{ effects: "ATK+3", category: "head" }], rings: [] },
    });
    assert.equal(value, 103);
  });

  it("无 group/groupBy = other；other 永远可叠加", () => {
    const value = catEval("otherTotal", {
      base: 100,
      items: [
        { effects: "ATK+3", category: "potion" },
        { effects: "ATK+1", category: "potion" },
      ],
    });
    assert.equal(value, 104);
  });

  it("groupBy 缺字段 = other", () => {
    const value = catEval("stackTotal", {
      base: 100,
      items: [{ effects: "ATK+3" }, { effects: "ATK+1" }],
    });
    assert.equal(value, 104);
  });

  it("负百分比钳零：四个 -50% 清零，不出现负乘数", () => {
    const value = catEval("stackTotal", {
      base: 100,
      items: [
        { effects: "ATK-50%", category: "potion" },
        { effects: "ATK-50%", category: "potion" },
        { effects: "ATK-50%", category: "potion" },
        { effects: "ATK-50%", category: "potion" },
      ],
    });
    assert.equal(value, 0);
  });

  it("普通区 +50% 与 -50% 抵消；不可叠加区取先出现的 +50%", () => {
    const stacked = catEval("stackTotal", {
      base: 100,
      items: [
        { effects: "ATK+50%", category: "potion" },
        { effects: "ATK-50%", category: "potion" },
      ],
    });
    assert.equal(stacked, 100);
    const nonStacked = catEval("noTotal", {
      base: 100,
      items: [
        { effects: "ATK+50%", category: "potion" },
        { effects: "ATK-50%", category: "potion" },
      ],
    });
    assert.equal(nonStacked, 150);
  });

  it("count：不可叠加组每个桶至多计 1 个有效词条", () => {
    const value = catEval("countNo", {
      base: 100,
      items: [
        { effects: "ATK+3", category: "potion" },
        { effects: "ATK+1", category: "potion" },
        { effects: "ATK+20%", category: "potion" },
        { effects: "ATK+50%", category: "potion" },
      ],
    });
    assert.equal(value, 2);
  });

  it("*0 拒绝；/0 保持除零错误", () => {
    assert.throws(
      () =>
        catEval("stackTotal", {
          base: 100,
          items: [{ effects: "ATK*0", category: "potion" }],
        }),
      /乘除系数必须为正数/,
    );
    assert.throws(
      () =>
        catEval("stackTotal", {
          base: 100,
          items: [{ effects: "ATK/0", category: "potion" }],
        }),
      /除法除数为 0/,
    );
  });

  it("groupBy 路径必须是宿主对象的 string 末端；group 与 groupBy 互斥", () => {
    const bad = (source: unknown[]) => ({
      world: {
        children: {
          base: "number",
          items: { array: { children: { effects: "string" } } },
          target: catScan(source),
        },
      },
      character: CHARACTER,
    });
    assert.throws(
      () => parseVarsTemplate(bad([{ path: "items[*].effects", groupBy: "category" }]), CAT_REGISTRY),
      /groupBy "category" 必须解析到宿主对象的 string 末端|groupBy/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          bad([{ path: "items[*].effects", group: "x", groupBy: "category" }]),
          CAT_REGISTRY,
        ),
      /group 与 groupBy 不能同时提供/,
    );
    assert.throws(
      () => parseVarsTemplate(bad([{ path: "items[*].effects", groupPrefix: "x" }]), CAT_REGISTRY),
      /groupPrefix 只能与 groupBy/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          bad([{ path: "items[*].effects", groupBy: "category[*]" }]),
          CAT_REGISTRY,
        ),
      /不允许通配\/下标/,
    );
  });

  it("groupBy 字段进入从动依赖图（分类变化触发重算）", () => {
    const plan = buildDerivedPlan(CAT_TEMPLATE.world);
    assert.deepEqual(plan.deps["stackTotal"], [
      "items.*.effects",
      "items.*.category",
      "base",
    ]);
  });
});
