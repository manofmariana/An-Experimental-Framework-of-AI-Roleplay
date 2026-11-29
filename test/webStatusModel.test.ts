/**
 * web/views/status-model.js 单元测试（unit 层：零 IO）：
 * 末端/容器/数组识别、世界时间与 timer 边界、末端值显示、服务端 denied 投影 → 视图模型
 * （拟真/全知、玩家优先排序、denied 路径、角色名遮蔽、数组绝对路径、变量增删反映）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  STATUS_MODE,
  buildStatusView,
  buildTemplateZones,
  formatStatusValue,
  formatTimer,
  formatWorldTime,
  isTerminalShell,
  resolveStatusNode,
} from "../web/views/status-model.js";
import type {
  StatusNode,
  StatusPartTemplate,
  StatusTemplate,
  StatusTerminalNode,
} from "../web/views/status-model.js";

const shell = (value: unknown) => ({ value, tags: [] });

/** 深度遍历全部节点（只沿 children）。 */
function allNodes(roots: readonly StatusNode[]): StatusNode[] {
  return roots.flatMap((node) => [node, ...("children" in node ? allNodes(node.children) : [])]);
}

function terminalAt(roots: readonly StatusNode[], path: string): StatusTerminalNode {
  const hit = allNodes(roots).find((node) => node.kind === "terminal" && node.path === path);
  assert.ok(hit, `未找到末端 ${path}`);
  return hit as StatusTerminalNode;
}

function nodeAt(roots: readonly StatusNode[], path: string): StatusNode {
  const hit = allNodes(roots).find((node) => node.path === path);
  assert.ok(hit, `未找到节点 ${path}`);
  return hit;
}

function labels(roots: readonly StatusNode[]): string[] {
  return roots.map((node) => node.label);
}

describe("status-model：形状判定", () => {
  it("末端外壳 = plain object + hasOwn('value') + tags 数组", () => {
    assert.equal(isTerminalShell(shell(1)), true);
    assert.equal(isTerminalShell({ value: 1, tags: [], formula: { expr: "1" } }), true);
    assert.equal(isTerminalShell({ value: 1 }), false, "无 tags 不算外壳（initiative 容器的 value 子键）");
    assert.equal(isTerminalShell({ tags: [] }), false);
    assert.equal(isTerminalShell([{ value: 1, tags: [] }]), false);
    assert.equal(isTerminalShell(null), false);
    assert.equal(isTerminalShell("value"), false);
  });
});

describe("status-model：formatWorldTime / formatTimer", () => {
  it("绝对分钟 → 30 日/月、12 月/年、365 日/年", () => {
    assert.deepEqual(formatWorldTime(0), { y: 0, m: 1, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(90), { y: 0, m: 1, d: 1, h: 1, min: 30 });
    assert.deepEqual(formatWorldTime(30 * 1440), { y: 0, m: 2, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(365 * 1440), { y: 1, m: 1, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(-5), { y: 0, m: 1, d: 1, h: 0, min: 0 }, "负数钳到 0");
    assert.deepEqual(formatWorldTime(Number.NaN), { y: 0, m: 1, d: 1, h: 0, min: 0 });
  });

  it("timer：null + group=0 已离开待结算；null + 其他 无计时器；数值 → 世界时间", () => {
    assert.equal(formatTimer(null, 0), "已离开待结算");
    assert.equal(formatTimer(undefined, 0), "已离开待结算");
    assert.equal(formatTimer(null, 1), "无计时器");
    assert.equal(formatTimer(null, undefined), "无计时器");
    assert.equal(formatTimer(90, 1), "0年1月1日 01:30");
    assert.equal(formatTimer(0, 0), "0年1月1日 00:00", "数值 0 是合法 timer，不算离开");
  });
});

describe("status-model：formatStatusValue", () => {
  it("null/boolean/string/number/数组/对象", () => {
    assert.equal(formatStatusValue(null), "—");
    assert.equal(formatStatusValue(undefined), "—");
    assert.equal(formatStatusValue(true), "是");
    assert.equal(formatStatusValue(false), "否");
    assert.equal(formatStatusValue("林雾"), "林雾");
    assert.equal(formatStatusValue(""), "");
    assert.equal(formatStatusValue(0), "0");
    assert.equal(formatStatusValue(1.5), "1.5");
    assert.equal(formatStatusValue(["剑", "盾"]), "剑、盾");
    assert.equal(formatStatusValue([]), "—");
    assert.equal(
      formatStatusValue([
        { name: "剑术", level: 2 },
        { name: "格挡", level: 1 },
      ]),
      "剑术 Lv2、格挡 Lv1",
    );
    assert.equal(formatStatusValue({ a: 1 }), '{"a":1}');
    assert.equal(formatStatusValue([1, 2]), "[1,2]", "非 string[]/{name,level}[] 数组按 JSON");
  });
});

describe("status-model：buildStatusView 视角与 denied", () => {
  const world = { hp: shell(10), time: { h: shell(9), min: shell(30) } };
  const characters = {
    C1002: {
      name: shell("乙"),
      group: shell(1),
      timer: shell(90),
      skills: [{ name: shell("剑术"), level: shell(2) }],
    },
    C1001: { name: shell("甲"), group: shell(1), timer: shell(null) },
  };
  const status = {
    playerCid: "C1001",
    denied: [
      "characters.C1001.timer",
      "characters.C1002.name",
      "characters.C1002.skills[0].name",
      "world.hp",
    ],
  };

  it("拟真：玩家优先排序；denied 末端 true；容器/数组节点不带 denied", () => {
    const view = buildStatusView({ world, characters, status, mode: STATUS_MODE.REALISTIC });
    assert.equal(view.playerCid, "C1001");
    assert.equal(view.realisticAvailable, true);
    assert.equal(view.effectiveMode, STATUS_MODE.REALISTIC);
    assert.deepEqual(labels(view.roots), ["世界", "C1001 · 甲", "C1002"]);

    assert.equal(terminalAt(view.roots, "world.hp").denied, true);
    assert.equal(terminalAt(view.roots, "world.time.h").denied, false);
    assert.equal(terminalAt(view.roots, "characters.C1001.timer").denied, true);
    assert.equal(terminalAt(view.roots, "characters.C1002.name").denied, true);
    assert.equal(terminalAt(view.roots, "characters.C1002.skills[0].name").denied, true);
    assert.equal(terminalAt(view.roots, "characters.C1002.skills[0].level").denied, false);

    for (const path of ["world", "world.time", "characters.C1002", "characters.C1002.skills"]) {
      assert.equal("denied" in nodeAt(view.roots, path), false, `容器/数组节点 ${path} 不带 denied`);
    }
  });

  it("角色名被 denied 时只显示 cid（不泄名字）", () => {
    const view = buildStatusView({ world, characters, status, mode: STATUS_MODE.REALISTIC });
    assert.equal(view.roots[2]!.label, "C1002");
  });

  it("全知：同一份 denied 投影不生效（末端 denied false、角色名可见）", () => {
    const view = buildStatusView({ world, characters, status, mode: STATUS_MODE.OMNISCIENT });
    assert.equal(view.effectiveMode, STATUS_MODE.OMNISCIENT);
    assert.equal(terminalAt(view.roots, "world.hp").denied, false);
    assert.equal(terminalAt(view.roots, "characters.C1002.name").denied, false);
    assert.deepEqual(labels(view.roots), ["世界", "C1001 · 甲", "C1002 · 乙"]);
  });

  it("无玩家角色：拟真不可用、强制全知（不回落任意角色）", () => {
    const view = buildStatusView({
      world,
      characters: { C0: { name: shell("甲") } },
      status: { playerCid: null, denied: ["characters.C0.name"] },
      mode: STATUS_MODE.REALISTIC,
    });
    assert.equal(view.playerCid, null);
    assert.equal(view.realisticAvailable, false);
    assert.equal(view.effectiveMode, STATUS_MODE.OMNISCIENT);
    assert.equal(terminalAt(view.roots, "characters.C0.name").denied, false);
    assert.equal(view.roots[1]!.label, "C0 · 甲");
  });

  it("status 缺失时按无玩家处理；容器按对象条目展开、原始值按末端防御", () => {
    const view = buildStatusView({
      world: { flag: true, count: 3, nested: { inner: shell("x") } },
      characters: {},
      status: null,
      mode: STATUS_MODE.REALISTIC,
    });
    assert.equal(view.playerCid, null);
    assert.equal(view.effectiveMode, STATUS_MODE.OMNISCIENT);
    assert.equal(terminalAt(view.roots, "world.flag").display, "是");
    assert.equal(terminalAt(view.roots, "world.count").display, "3");
    assert.equal(nodeAt(view.roots, "world.nested").kind, "container");
    assert.equal(terminalAt(view.roots, "world.nested.inner").display, "x");
  });

  it("timer 用同角色 group 格式化：null + group=0 → 已离开待结算；有值 → 世界时间", () => {
    const view = buildStatusView({
      world: {},
      characters: {
        C1: { timer: shell(null), group: shell(0) },
        C2: { timer: shell(90), group: shell(1) },
      },
      status: null,
      mode: STATUS_MODE.OMNISCIENT,
    });
    assert.equal(terminalAt(view.roots, "characters.C1.timer").display, "已离开待结算");
    assert.equal(terminalAt(view.roots, "characters.C2.timer").display, "0年1月1日 01:30");
  });

  it("嵌套数组绝对路径：matrix[0][0]", () => {
    const view = buildStatusView({
      world: { matrix: [[shell(7)]] },
      characters: {},
      status: null,
      mode: STATUS_MODE.OMNISCIENT,
    });
    assert.equal(nodeAt(view.roots, "world.matrix").kind, "array");
    assert.equal(nodeAt(view.roots, "world.matrix[0]").kind, "arrayElement");
    assert.equal(terminalAt(view.roots, "world.matrix[0][0]").display, "7");
  });
});

describe("status-model：变量增删反映", () => {
  it("同一 store 快照对象增删键后再次 build 反映新树", () => {
    const world: Record<string, unknown> = { a: shell(1) };
    const build = () =>
      buildStatusView({ world, characters: {}, status: null, mode: STATUS_MODE.OMNISCIENT });

    assert.ok(terminalAt(build().roots, "world.a"));
    world.b = shell(2);
    assert.equal(terminalAt(build().roots, "world.b").display, "2");
    delete world.a;
    assert.equal(
      allNodes(build().roots).some((node) => node.path === "world.a"),
      false,
      "删除后不再出现",
    );
  });
});

// ---------------------------------------------------------------------------
// 模板展开：resolveStatusNode + buildTemplateZones
// ---------------------------------------------------------------------------

/** 测试用模板构造（保留 zones 字面量的部件联合类型）。 */
function templateOf(zones: {
  side?: StatusPartTemplate[];
  bottom?: StatusPartTemplate[];
}): StatusTemplate {
  return { zones };
}

describe("status-model：resolveStatusNode 路径解析", () => {
  const world = {
    hp: shell(10),
    party: [
      { name: shell("甲"), level: shell(1) },
      { name: shell("乙"), level: shell(2) },
    ],
    matrix: [[shell(7)]],
  };
  const characters = {
    C0: { name: shell("玩家"), skills: [{ name: shell("剑术"), level: shell(2) }] },
  };
  const state = { world, characters };

  it("world / character / 根路径返回原始节点（含外壳）", () => {
    assert.deepEqual(resolveStatusNode(state, "world.hp"), shell(10));
    assert.deepEqual(resolveStatusNode(state, "characters.C0.name"), shell("玩家"));
    assert.equal((resolveStatusNode(state, "world") as any).hp.value, 10);
    assert.equal((resolveStatusNode(state, "characters.C0") as any).name.value, "玩家");
  });

  it("数组段支持 [0] 与点号 0；嵌套数组逐层下标", () => {
    assert.deepEqual(resolveStatusNode(state, "world.party[1].name"), shell("乙"));
    assert.deepEqual(resolveStatusNode(state, "world.party.1.name"), shell("乙"));
    assert.deepEqual(resolveStatusNode(state, "characters.C0.skills[0].name"), shell("剑术"));
    assert.deepEqual(resolveStatusNode(state, "world.matrix[0][0]"), shell(7));
  });

  it("缺失 / 越界 / 非 world|characters 根 → undefined", () => {
    assert.equal(resolveStatusNode(state, "world.nope"), undefined);
    assert.equal(resolveStatusNode(state, "world.party[9]"), undefined);
    assert.equal(resolveStatusNode(state, "characters.C1.name"), undefined);
    assert.equal(resolveStatusNode(state, "sys.hp"), undefined);
    assert.equal(resolveStatusNode(state, ""), undefined);
  });
});

describe("status-model：buildTemplateZones 模板展开", () => {
  const world = {
    hp: shell(35),
    region: shell("北境"),
    flagOn: shell(true),
    flagOff: shell(false),
    empty: shell(""),
    zero: shell(0),
    party: [
      { name: shell("甲"), score: shell(1) },
      { name: shell("乙"), score: shell(2) },
    ],
  };
  const characters = {
    C0: {
      name: shell("玩家"),
      group: shell(1),
      timer: shell(90),
      skills: [
        { name: shell("剑术"), level: shell(2) },
        { name: shell("格挡"), level: shell(1) },
      ],
    },
  };
  const status = { playerCid: "C0", denied: ["characters.C0.skills[0].name", "world.hp"] };

  function makeInput(template: StatusTemplate, mode: string = STATUS_MODE.REALISTIC, statusView: unknown = status) {
    return { template, world, characters, status: statusView as any, mode };
  }

  it("card：末端值格式化；label 缺省取路径末段", () => {
    const zones = buildTemplateZones(
      makeInput(templateOf({ side: [{ part: "card", bind: "world.hp" }] })),
    );
    const part = zones.side[0]!;
    assert.equal(part.kind, "part");
    assert.equal(part.part, "card");
    assert.equal(part.label, "hp");
    assert.equal(part.path, "world.hp");
    assert.equal(part.display, "35");
    assert.equal(part.denied, true, "denied 集合命中末端");
    assert.equal(part.missing, undefined);
  });

  it("menu：以 bind 为根构建子树节点，label 覆盖根节点", () => {
    const zones = buildTemplateZones(
      makeInput(templateOf({ side: [{ part: "menu", bind: "world.party", label: "队伍" }] })),
    );
    const node = zones.side[0]!.node as any;
    assert.equal(zones.side[0]!.label, "队伍");
    assert.equal(node.kind, "array");
    assert.equal(node.label, "队伍");
    assert.equal(node.children.length, 2);
    assert.equal(node.children[0].kind, "arrayElement");
    assert.equal(node.children[0].label, "[0]");
    assert.equal(node.children[0].children[0].label, "name");
    assert.equal(node.children[0].children[0].display, "甲");
  });

  it("progress：number 末端；min/max 缺省 0/100 或取显式值；非有限值按 0", () => {
    const defaults = buildTemplateZones(
      makeInput(templateOf({ side: [{ part: "progress", bind: "world.hp", label: "生命" }] })),
    );
    assert.equal(defaults.side[0]!.value, 35);
    assert.equal(defaults.side[0]!.min, 0);
    assert.equal(defaults.side[0]!.max, 100);

    const explicit = buildTemplateZones(
      makeInput(templateOf({ side: [{ part: "progress", bind: "world.hp", min: 10, max: 60 }] })),
    );
    assert.equal(explicit.side[0]!.min, 10);
    assert.equal(explicit.side[0]!.max, 60);

    const weird = buildTemplateZones({
      template: templateOf({ side: [{ part: "progress", bind: "world.text" }] }),
      world: { text: shell("abc") },
      characters: {},
      status: null,
      mode: STATUS_MODE.REALISTIC,
    });
    assert.equal(weird.side[0]!.value, 0, "非 number 值按 0");
  });

  it("text：字面量原样；bind 形态取格式化值；bottom zone 独立展开", () => {
    const zones = buildTemplateZones(
      makeInput(
        templateOf({
          side: [{ part: "text", text: "固定文案" }, { part: "text", bind: "world.region" }],
          bottom: [{ part: "text", text: "底部文案" }],
        }),
      ),
    );
    assert.equal(zones.side[0]!.text, "固定文案");
    assert.equal(zones.side[0]!.path, null);
    assert.equal(zones.side[0]!.label, "");
    assert.equal(zones.side[1]!.text, "北境");
    assert.equal(zones.side[1]!.label, "region");
    assert.equal(zones.bottom[0]!.text, "底部文案");
  });

  it("condition：绝对路径为假或缺失 → 整件跳过（repeat 也不展开）", () => {
    const zones = buildTemplateZones(
      makeInput(
        templateOf({
          side: [
            { part: "text", text: "开", condition: "world.flagOn" },
            { part: "text", text: "关", condition: "world.flagOff" },
            { part: "text", text: "空串", condition: "world.empty" },
            { part: "text", text: "零", condition: "world.zero" },
            { part: "text", text: "缺失", condition: "world.absent" },
            { part: "text", text: "重复", condition: "world.flagOff", repeat: "world.party", bind: "name" },
          ],
        }),
      ),
    );
    assert.deepEqual(
      zones.side.map((part) => part.text),
      ["开"],
    );
  });

  it("repeat：按数组逐元素展开，bind 相对元素解析，路径用元素 [i]", () => {
    const zones = buildTemplateZones(
      makeInput(
        templateOf({
          side: [{ part: "card", repeat: "characters.C0.skills", bind: "name" }],
        }),
      ),
    );
    assert.deepEqual(
      zones.side.map((part) => part.path),
      ["characters.C0.skills[0].name", "characters.C0.skills[1].name"],
    );
    assert.deepEqual(
      zones.side.map((part) => part.display),
      ["剑术", "格挡"],
    );
    assert.deepEqual(
      zones.side.map((part) => part.label),
      ["name", "name"],
    );
  });

  it("denied：拟真生效、全知不生效；无玩家角色强制全知；repeat 用元素路径", () => {
    const template = templateOf({
      side: [
        { part: "card", repeat: "characters.C0.skills", bind: "name" },
        { part: "card", bind: "characters.C0.name" },
        { part: "card", bind: "world.hp" },
      ],
    });
    const realistic = buildTemplateZones(makeInput(template));
    assert.deepEqual(
      realistic.side.map((part) => part.denied),
      [true, false, false, true],
      "repeat 首个元素 denied；第二个元素与角色名不 denied；world.hp denied",
    );

    const omniscient = buildTemplateZones(makeInput(template, STATUS_MODE.OMNISCIENT));
    assert.deepEqual(
      omniscient.side.map((part) => part.denied),
      [false, false, false, false],
    );

    const noPlayer = buildTemplateZones(
      makeInput(template, STATUS_MODE.REALISTIC, { playerCid: null, denied: ["world.hp"] }),
    );
    assert.deepEqual(
      noPlayer.side.map((part) => part.denied),
      [false, false, false, false],
      "无玩家角色时拟真不可用，denied 不生效",
    );
  });

  it("缺路径：missing + 占位文案；menu 缺失无节点", () => {
    const zones = buildTemplateZones(
      makeInput(
        templateOf({
          side: [
            { part: "card", bind: "world.nope" },
            { part: "text", bind: "characters.C9.name" },
            { part: "menu", bind: "world.nope" },
          ],
        }),
      ),
    );
    assert.equal(zones.side[0]!.missing, true);
    assert.equal(zones.side[0]!.display, "（无此变量）");
    assert.equal(zones.side[0]!.path, "world.nope");
    assert.equal(zones.side[1]!.missing, true);
    assert.equal(zones.side[1]!.text, "（无此变量）");
    assert.equal(zones.side[2]!.missing, true);
    assert.equal(zones.side[2]!.node, undefined);
  });

  it("空模板 / 无 zones / 区形状异常 → 两个 zone 都回退空数组", () => {
    assert.deepEqual(buildTemplateZones({}), { side: [], bottom: [] });
    assert.deepEqual(
      buildTemplateZones(makeInput({ zones: { side: [], bottom: [] } })),
      { side: [], bottom: [] },
    );
    assert.deepEqual(
      buildTemplateZones(makeInput({ zones: { side: "nope" } } as any)),
      { side: [], bottom: [] },
    );
    assert.deepEqual(
      buildTemplateZones(makeInput(templateOf({ side: [{ part: "bogus" } as any] }))),
      { side: [], bottom: [] },
    );
  });
});
