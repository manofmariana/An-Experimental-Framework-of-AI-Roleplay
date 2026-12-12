/**
 * 数值规则扫描（effects.json 注册表 + 模板 scan 绑定）单元测试（unit 层，纯内存零 IO）。
 * 覆盖：注册表解析闸（命名组/编译/flags/未知键）；模板 scan 绑定校验（pattern 存在、
 * source/base 末端类型、同根限定、注册表缺省拒装、实例公式拒装）；求值聚合（flat/percent
 * 分桶、可叠加求和/不可叠加取强、普通/独立乘区、逐区钳零、count 有效词条数）、目标不匹配
 * 与自然语言碎片忽略、条件表达式过滤与缺变量抛错、除零/非正系数抛错、空贡献、多 source
 * 合并；分类 groupBy/groupPrefix、依赖图（scan 的 source/groupBy/base 进 deps、数组通配段
 * 归一化、数组元素内公式挂载前缀补齐）；get_buffs 内置算子的 types 声明 + map 挂载
 * （省略 target 取键名）、显式 target、依赖图、校验闸与 time 依赖。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDerivedPlan,
  buildRootDerivedPlan,
  evalDerived,
  evalDerivedTarget,
  targetsUseTimeDependencies,
} from "../src/vars/derived.js";
import {
  EMPTY_EFFECTS_REGISTRY,
  parseEffectsRegistry,
  parseEffectsRegistryOrEmpty,
} from "../src/vars/effects.js";
import {
  parseVarsTemplate,
  type FormulaDecl,
  type ScanSource,
  type TerminalDecl,
} from "../src/vars/template.js";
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
    has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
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

// ---------------------------------------------------------------------------
// get_buffs 内置公式算子（types 声明 + map 挂载 / 显式 target / 校验闸 / time 依赖）
// ---------------------------------------------------------------------------

/** 词条规则：`ATKP+10` / `ATKP+20%` / `ATKP*1.5`（缺省 pattern id = buff）。 */
const BUFF_MOD = String.raw`(?<stat>[A-Za-z]+)\s*(?<op>[+\-*/])\s*(?<value>\d+(?:\.\d+)?)(?<percent>%)?`;

const BUFF_REGISTRY = parseEffectsRegistry({
  patterns: { buff: { regex: BUFF_MOD } },
  groups: {
    "no:potion": { stackable: false },
    "indep:aura": { independentMultiplier: true },
  },
});

const BUFF_CHARACTER = {
  children: {
    attachtags: "string_list",
    has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
    equipments: { children: { head: { array: { children: { effects: "string", category: "string" } } } } },
    skills: { array: { children: { effects: "string", category: "string" } } },
    stats: { map: { type: "statBlock", keys: ["ATKP"] } },
    resources: { map: { type: "statBlock", keys: ["HP"] } },
    abilities: { map: { type: "buffBlock", keys: ["ATK"] } },
    summary: {
      valueType: "number",
      formula: {
        expr: "atkp + hp",
        binds: { atkp: "stats.ATKP.max", hp: "resources.HP.max" },
      },
    },
  },
};

const BUFF_TYPES = {
  statBlock: {
    children: {
      origin: "number",
      max: {
        valueType: "number",
        formula: {
          op: "get_buffs",
          base: "origin",
          sources: ["equipments.head[*].effects", "skills[*].effects"],
        },
      },
    },
  },
  buffBlock: {
    children: {
      origin: "number",
      max: {
        valueType: "number",
        formula: {
          op: "get_buffs",
          base: "origin",
          sources: [
            { path: "equipments.head[*].effects", groupBy: "category", groupPrefix: "no" },
            { path: "skills[*].effects", groupBy: "category", groupPrefix: "indep" },
          ],
        },
      },
    },
  },
};

const BUFF_TEMPLATE = parseVarsTemplate(
  { world: { children: {} }, character: BUFF_CHARACTER, types: BUFF_TYPES },
  BUFF_REGISTRY,
);

function buffInstance(raw: Record<string, unknown>): InstanceNode {
  return normalizeInstance(raw, BUFF_TEMPLATE.character, "c") as InstanceNode;
}

function buffTargetOf(instance: InstanceNode, path: string) {
  const target = buildRootDerivedPlan(BUFF_TEMPLATE.character, instance).find((t) => t.path === path);
  if (target === undefined) throw new Error(`缺少目标 ${path}`);
  return target;
}

function buffEval(instance: InstanceNode, path: string): unknown {
  return evalDerivedTarget(buffTargetOf(instance, path), BUFF_TEMPLATE.character, instance);
}

describe("get_buffs 内置公式算子", () => {
  it("types 内声明、挂载到封闭 map：省略 target 自动取当前 map 键名，flat/percent/*f 混合聚合", () => {
    const instance = buffInstance({
      equipments: { head: [{ effects: "ATKP+10", category: "sword" }] },
      skills: [
        { effects: "ATKP+20%", category: "aura" },
        { effects: "ATKP*1.5", category: "aura" },
        { effects: "HP+5", category: "potion" },
      ],
      stats: { ATKP: { origin: 100 } },
      resources: { HP: { origin: 50 } },
    });
    // stats.ATKP：(100 + 10) * (1 + 20% + 50%)；resources.HP：(50 + 5) * 1
    assert.equal(buffEval(instance, "stats.ATKP.max"), 187);
    assert.equal(buffEval(instance, "resources.HP.max"), 55);
  });

  it("多键互不串扰：ATKP 词条只进 stats.ATKP，HP 词条只进 resources.HP", () => {
    const atkpOnly = buffInstance({
      equipments: { head: [{ effects: "ATKP+10" }] },
      stats: { ATKP: { origin: 100 } },
      resources: { HP: { origin: 50 } },
    });
    assert.equal(buffEval(atkpOnly, "stats.ATKP.max"), 110);
    assert.equal(buffEval(atkpOnly, "resources.HP.max"), 50);

    const hpOnly = buffInstance({
      skills: [{ effects: "HP+7" }],
      stats: { ATKP: { origin: 100 } },
      resources: { HP: { origin: 50 } },
    });
    assert.equal(buffEval(hpOnly, "stats.ATKP.max"), 100);
    assert.equal(buffEval(hpOnly, "resources.HP.max"), 57);
  });

  it("多来源合并 + groupBy 分类：不可叠加组取绝对值最大，独立乘区各自连乘", () => {
    const instance = buffInstance({
      equipments: {
        head: [
          { effects: "ATK+3", category: "potion" },
          { effects: "ATK+1", category: "potion" },
        ],
      },
      skills: [
        { effects: "ATK+20%", category: "aura" },
        { effects: "ATK+50%", category: "aura" },
      ],
      abilities: { ATK: { origin: 100 } },
    });
    // 不可叠加组 flat 取 +3；独立乘区 indep:aura = +20% +50% → (100 + 3) * 1.7
    assert.equal(buffEval(instance, "abilities.ATK.max"), 175.1);
  });

  it("嵌套 Map effects[*].effect + groupBy：同槽位两件装备的不同 group 词条分别按可叠/不可叠/独立乘区结算", () => {
    const registry = parseEffectsRegistry({
      patterns: { buff: { regex: BUFF_MOD } },
      groups: {
        附魔: { stackable: false },
        祝福: { independentMultiplier: true },
      },
    });
    const template = parseVarsTemplate(
      {
        world: { children: {} },
        character: {
          children: {
            attachtags: "string_list",
            has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
            equipments: { children: { head: { array: { type: "item" } } } },
            stats: { map: { type: "statBlock", keys: ["ATKP"] } },
          },
        },
        types: {
          effect: { children: { effect: "string", group: "string" } },
          item: { children: { name: "string", effects: { map: { type: "effect" } } } },
          statBlock: {
            children: {
              origin: "number",
              max: {
                valueType: "number",
                formula: {
                  op: "get_buffs",
                  base: "origin",
                  sources: [{ path: "equipments.head[*].effects[*].effect", groupBy: "group" }],
                },
              },
            },
          },
        },
      },
      registry,
    );
    const decl = template.resolve("character", "stats.ATKP.max") as TerminalDecl;
    assert.equal(decl.formula?.kind, "get_buffs");
    if (decl.formula?.kind === "get_buffs") {
      assert.deepEqual(decl.formula.buffs.sources, [
        { path: "equipments.head[*].effects[*].effect", group: "other", groupBy: "group" },
      ]);
    }

    const instance = normalizeInstance(
      {
        equipments: {
          head: [
            {
              name: "剑",
              effects: {
                锋锐: { effect: "ATKP+10", group: "附魔" },
                祝福一: { effect: "ATKP+20%", group: "祝福" },
                常驻一: { effect: "ATKP+2" },
              },
            },
            {
              name: "盾",
              effects: {
                钝击: { effect: "ATKP+4", group: "附魔" },
                祝福二: { effect: "ATKP+50%", group: "祝福" },
                常驻二: { effect: "ATKP+3" },
              },
            },
          ],
        },
        stats: { ATKP: { origin: 100 } },
      },
      template.character,
      "C0",
    ) as InstanceNode;
    const target = buildRootDerivedPlan(template.character, instance).find(
      (item) => item.path === "stats.ATKP.max",
    );
    assert.ok(target !== undefined);
    // 附魔（不可叠加）flat 取绝对值最大 = 10（10 与 4，求和会是 14）；
    // 祝福（独立乘区）percent 组内可叠 = 20% + 50% = 70%，作为单一乘区 ×1.7（分开乘会是 ×1.2×1.5）；
    // 无 group 词条归 other（可叠）flat = 2 + 3 = 5。
    assert.equal(evalDerivedTarget(target, template.character, instance), 195.5);
  });

  it("编译产物：pattern 缺省 buff、sources 保留 group/groupBy/groupPrefix、target 省略", () => {
    const plainMax = BUFF_TEMPLATE.resolve("character", "stats.ATKP.max") as TerminalDecl;
    const plainFormula = plainMax.formula;
    assert.equal(plainFormula?.kind, "get_buffs");
    if (plainFormula?.kind === "get_buffs") {
      assert.equal(plainFormula.buffs.base, "origin");
      assert.equal(plainFormula.buffs.pattern, "buff");
      assert.equal(plainFormula.buffs.target, undefined);
      assert.equal(plainFormula.buffs.matcher.global, true);
    }

    const categorized = BUFF_TEMPLATE.resolve("character", "abilities.ATK.max") as TerminalDecl;
    const categorizedFormula = categorized.formula;
    assert.equal(categorizedFormula?.kind, "get_buffs");
    if (categorizedFormula?.kind === "get_buffs") {
      assert.deepEqual(categorizedFormula.buffs.sources, [
        { path: "equipments.head[*].effects", group: "other", groupBy: "category", groupPrefix: "no" },
        { path: "skills[*].effects", group: "other", groupBy: "category", groupPrefix: "indep" },
      ]);
    }
  });

  it("依赖图：get_buffs 的 source（含 groupBy）∪ base 进 deps，根级下游按拓扑序求值", () => {
    const plan = buildDerivedPlan(BUFF_TEMPLATE.character);
    assert.deepEqual(plan.deps["stats.*.max"], [
      "equipments.head.*.effects",
      "skills.*.effects",
      "origin",
    ]);
    assert.deepEqual(plan.deps["resources.*.max"], [
      "equipments.head.*.effects",
      "skills.*.effects",
      "origin",
    ]);
    assert.deepEqual(plan.deps["abilities.*.max"], [
      "equipments.head.*.effects",
      "equipments.head.*.category",
      "skills.*.effects",
      "skills.*.category",
      "origin",
    ]);
    assert.deepEqual(plan.deps["summary"], ["stats.ATKP.max", "resources.HP.max"]);
    assert.ok(plan.order.indexOf("stats.*.max") < plan.order.indexOf("summary"));

    const before = buffInstance({
      equipments: { head: [{ effects: "ATKP+10" }] },
      skills: [],
      stats: { ATKP: { origin: 100 } },
      resources: { HP: { origin: 50 } },
    });
    const after = buffInstance({
      equipments: { head: [{ effects: "ATKP+40" }] },
      skills: [],
      stats: { ATKP: { origin: 100 } },
      resources: { HP: { origin: 50 } },
    });
    assert.equal(buffEval(before, "stats.ATKP.max"), 110);
    assert.equal(buffEval(after, "stats.ATKP.max"), 140);

    const paths = buildRootDerivedPlan(BUFF_TEMPLATE.character, before).map((t) => t.path);
    assert.ok(paths.indexOf("stats.ATKP.max") < paths.indexOf("summary"));
  });

  it("base 有声明无实例：跳过重算返回 undefined（不报错）", () => {
    const missing = buffInstance({ stats: { ATKP: {} } });
    assert.equal(buffEval(missing, "stats.ATKP.max"), undefined);
    // origin 存在时正常求值
    const present = buffInstance({ stats: { ATKP: { origin: 10 } } });
    assert.equal(buffEval(present, "stats.ATKP.max"), 10);
  });

  it("显式 target 挂在根级普通 number 末端（非 map）合法并正确求值", () => {
    const tpl = parseVarsTemplate(
      {
        world: {
          children: {
            base: "number",
            effects: { array: { children: { text: "string" } } },
            total: {
              valueType: "number",
              formula: { op: "get_buffs", base: "base", sources: ["effects[*].text"], target: "ATK" },
            },
          },
        },
        character: CHARACTER,
      },
      BUFF_REGISTRY,
    );
    const instance = normalizeInstance(
      { base: 100, effects: [{ text: "ATK+10" }, { text: "OTHER+5" }, { text: "ATK+20%" }] },
      tpl.world,
      "w",
    ) as InstanceNode;
    const decl = tpl.resolve("world", "total") as TerminalDecl;
    const formula = decl.formula;
    assert.equal(formula?.kind, "get_buffs");
    if (formula?.kind === "get_buffs") assert.equal(formula.buffs.target, "ATK");
    const expected = (100 + 10) * 1.2;
    assert.equal(
      evalDerived(decl, instance, {
        resolve: (p) => readTerminal(instance, tpl.world, p, "value"),
        declRoot: tpl.world,
      }),
      expected,
    );
    const target = buildRootDerivedPlan(tpl.world, instance).find((t) => t.path === "total");
    assert.ok(target !== undefined);
    assert.equal(evalDerivedTarget(target, tpl.world, instance), expected);
  });

  it("校验拒绝：非 number 末端 / 缺注册表 / 未知 pattern / 非 map 省略 target", () => {
    assert.throws(
      () =>
        parseVarsTemplate(
          {
            world: {
              children: {
                base: "number",
                note: "string",
                label: {
                  valueType: "string",
                  formula: { op: "get_buffs", base: "base", sources: ["note"], target: "ATK" },
                },
              },
            },
            character: CHARACTER,
          },
          BUFF_REGISTRY,
        ),
      /get_buffs 只能挂在 number 末端（world\.label 为 string）/,
    );

    const buffWorld = (formula: unknown): unknown => ({
      world: {
        children: {
          base: "number",
          effects: { array: { children: { text: "string" } } },
          target: { valueType: "number", formula },
        },
      },
      character: CHARACTER,
    });
    const valid = { op: "get_buffs", base: "base", sources: ["effects[*].text"], target: "ATK" };
    assert.throws(() => parseVarsTemplate(buffWorld(valid)), /get_buffs 需要 effects 注册表/);
    assert.throws(
      () => parseVarsTemplate(buffWorld({ ...valid, pattern: "nope" }), BUFF_REGISTRY),
      /未注册的 pattern "nope"/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          buffWorld({ op: "get_buffs", base: "base", sources: ["effects[*].text"] }),
          BUFF_REGISTRY,
        ),
      /省略 target 时只能声明在 map 元素结构内（world\.target）/,
    );
  });

  it("校验拒绝：types 内 sources 挂载后按属主根解析（不存在 / 非 string / 只存在于元素内）", () => {
    const typeTemplate = (type: unknown): unknown => ({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
          equipments: { children: { head: { array: { children: { effects: "string" } } } } },
          stats: { map: { type: "badBlock", keys: ["ATKP"] } },
          amount: "number",
          note: "string",
        },
      },
      types: { badBlock: type },
    });
    const block = (formula: unknown): unknown => ({
      children: {
        origin: "number",
        effects: "string",
        max: { valueType: "number", formula },
      },
    });
    assert.throws(
      () =>
        parseVarsTemplate(
          typeTemplate(block({ op: "get_buffs", base: "origin", sources: ["nope[*].text"] })),
          BUFF_REGISTRY,
        ),
      /不可解析/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          typeTemplate(block({ op: "get_buffs", base: "origin", sources: ["amount"] })),
          BUFF_REGISTRY,
        ),
      /必须解析到 string 末端/,
    );
    // 元素内存在的 origin 在属主根上不存在：sources 固定按属主根解析
    assert.throws(
      () =>
        parseVarsTemplate(
          typeTemplate(block({ op: "get_buffs", base: "origin", sources: ["origin"] })),
          BUFF_REGISTRY,
        ),
      /不可解析/,
    );
  });

  it("校验拒绝：base 解析不到元素内 number 末端 / sources 空数组或带根前缀", () => {
    const typeTemplate = (type: unknown): unknown => ({
      world: { children: {} },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
          equipments: { children: { head: { array: { children: { effects: "string" } } } } },
          stats: { map: { type: "badBlock", keys: ["ATKP"] } },
        },
      },
      types: { badBlock: type },
    });
    const block = (formula: unknown): unknown => ({
      children: { origin: "number", effects: "string", max: { valueType: "number", formula } },
    });
    assert.throws(
      () =>
        parseVarsTemplate(
          typeTemplate(block({ op: "get_buffs", base: "effects", sources: ["equipments.head[*].effects"] })),
          BUFF_REGISTRY,
        ),
      /base "effects" 必须解析到 number 末端/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          typeTemplate(block({ op: "get_buffs", base: "missing", sources: ["equipments.head[*].effects"] })),
          BUFF_REGISTRY,
        ),
      /不可解析/,
    );

    const buffWorld = (formula: unknown): unknown => ({
      world: {
        children: {
          base: "number",
          effects: { array: { children: { text: "string" } } },
          target: { valueType: "number", formula },
        },
      },
      character: CHARACTER,
    });
    assert.throws(() =>
      parseVarsTemplate(
        buffWorld({ op: "get_buffs", base: "base", sources: [], target: "ATK" }),
        BUFF_REGISTRY,
      ),
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          buffWorld({
            op: "get_buffs",
            base: "base",
            sources: ["characters.stats.ATKP.max"],
            target: "ATK",
          }),
          BUFF_REGISTRY,
        ),
      /必须是同根相对路径/,
    );
    assert.throws(
      () =>
        parseVarsTemplate(
          buffWorld({ op: "get_buffs", base: "world.base", sources: ["effects[*].text"], target: "ATK" }),
          BUFF_REGISTRY,
        ),
      /必须是同根相对路径/,
    );
  });

  it("实例外壳携带 get_buffs = 拒装（实例校验无注册表上下文）", () => {
    assert.throws(
      () =>
        normalizeInstance(
          {
            stats: {
              ATKP: {
                max: {
                  value: 1,
                  formula: { op: "get_buffs", base: "origin", sources: ["equipments.head[*].effects"] },
                },
              },
            },
          },
          BUFF_TEMPLATE.character,
          "c",
        ),
      /get_buffs 需要 effects 注册表/,
    );
  });

  it("targetsUseTimeDependencies：get_buffs 的 sources / base 命中 time.* 即真", () => {
    const buffFormula = (base: string, sources: ScanSource[]): FormulaDecl => ({
      kind: "get_buffs",
      buffs: {
        base,
        sources,
        pattern: "buff",
        target: "ATK",
        matcher: BUFF_REGISTRY.patterns["buff"]!.matcher,
        groupPolicies: BUFF_REGISTRY.groups,
      },
    });
    assert.equal(
      targetsUseTimeDependencies([
        { path: "x", formula: buffFormula("origin", [{ path: "time.effects", group: "other" }]) },
      ]),
      true,
    );
    assert.equal(
      targetsUseTimeDependencies([
        { path: "x", formula: buffFormula("time.h", [{ path: "effects", group: "other" }]) },
      ]),
      true,
    );
    assert.equal(
      targetsUseTimeDependencies([
        { path: "x", formula: buffFormula("origin", [{ path: "effects", group: "other" }]) },
      ]),
      false,
    );
  });
});
