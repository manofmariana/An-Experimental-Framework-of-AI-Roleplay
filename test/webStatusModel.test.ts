/**
 * web/views/status-model.js 单元测试（unit 层：零 IO）：
 * 末端/容器/数组识别、世界时间与 timer 边界、末端值显示、服务端 denied 投影 → 视图模型
 * （拟真/全知、玩家优先排序、denied 路径、角色名遮蔽、数组绝对路径、变量增删反映）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  STATUS_MODE,
  SYSTEM_CHAR_KEYS,
  SYSTEM_META_AUTHOR_KEYS,
  SYSTEM_WORLD_KEYS,
  buildBaselineStatusView,
  buildStatusView,
  buildTemplateZones,
  formatStatusValue,
  formatTimer,
  formatWorldTime,
  isTerminalShell,
  resolveStatusNode,
} from "../web/views/status-model.js";
import type {
  AuthorBlock,
  AuthorCardsBlock,
  AuthorGroupBlock,
  AuthorKpiBlock,
  BaselineCharacterView,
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

// ---------------------------------------------------------------------------
// 基线状态栏：world.time 时钟 + 系统角色卡 + 作者变量可增殖块
// ---------------------------------------------------------------------------

function baselineWorld(hour = 7) {
  return {
    time: {
      y: shell(1),
      m: shell(2),
      d: shell(3),
      h: shell(hour),
      min: shell(5),
      periods: [
        { key: shell("清晨"), from: shell(6), to: shell(10) },
        { key: shell("夜"), from: shell(22), to: shell(6) },
      ],
    },
    weather: shell("雨"),
    calendar: { season: shell("冬"), festival: shell("灯会") },
  };
}

function baselineCharacters() {
  return {
    C2: {
      cid: shell("C2"),
      name: shell("乙"),
      gender: shell("女"),
      age: shell("20"),
      personality: shell("冷静"),
      appearance: shell(false),
      isPlayer: shell(false),
      level: { current: shell(2), upgraded: shell(2) },
      bonus: shell(0),
      reaction: shell(3),
      omniscience: shell(0),
      initiative: { value: shell(8), group: shell(1) },
      location: { name: shell("书库"), level: shell(2) },
      group: shell(1),
      timer: shell(90),
      acted: shell(false),
      action_used: shell(false),
      channel: shell(null),
      channel_role: shell(null),
      channel_methods: shell([]),
      relations: [{ cid: shell("C1"), name: shell("甲"), impression: shell("信任") }],
      long_term_memory: shell(["记得雨夜"]),
      tools: [{ name: shell("传讯"), methods: shell(["A", "V"]), list: shell(["C1"]) }],
      mood: shell("冷静"),
      stats: { str: shell(5), dex: shell(6) },
      skills: [{ name: shell("剑术"), category: shell("战斗"), describe: shell("斩击"), level: shell(2) }],
      aliases: ["a", "b"],
      profile: { bio: { text: shell("简介") } },
    },
    C1: {
      cid: shell("C1"),
      name: shell("甲"),
      gender: shell("男"),
      age: shell("25"),
      personality: shell("直率"),
      appearance: shell(true),
      isPlayer: shell(true),
      level: { current: shell(5), upgraded: shell(3) },
      bonus: shell(4),
      reaction: shell(2),
      omniscience: shell(1),
      initiative: { value: shell(6), group: shell(1) },
      location: { name: shell("大厅"), level: shell(1) },
      group: shell(1),
      timer: shell(null),
      acted: shell(true),
      action_used: shell(false),
      channel: shell(null),
      channel_role: shell(null),
      channel_methods: shell([]),
      stamina: shell(42),
    },
    C3: {
      cid: shell("C3"),
      name: shell("丙"),
      isPlayer: shell(false),
      channel: shell(5),
      channel_role: shell("guest"),
      channel_methods: shell(["A"]),
    },
  };
}

function baselineView(overrides: Record<string, unknown> = {}) {
  return buildBaselineStatusView(
    {
      runId: "run-1",
      world: baselineWorld(),
      characters: baselineCharacters(),
      status: { playerCid: "C1", denied: [] },
      ...overrides,
    },
    STATUS_MODE.OMNISCIENT,
  );
}

function blockOfTitle(blocks: readonly AuthorBlock[], title: string): AuthorBlock {
  const hit = blocks.find((block) => block.title === title);
  assert.ok(hit, `未找到作者块「${title}」`);
  return hit;
}

describe("status-model：buildBaselineStatusView 世界时钟", () => {
  it("时间锚格式化 + 时段按小时命中（含跨午夜）", () => {
    assert.equal(baselineView().world.clock.text, "1年2月3日 07:05");
    assert.equal(baselineView().world.clock.period, "清晨");

    const at = (hour: number) => baselineView({ world: baselineWorld(hour) }).world.clock.period;
    assert.equal(at(23), "夜", "22→6 跨午夜");
    assert.equal(at(5), "夜");
    assert.equal(at(6), "清晨");
    assert.equal(at(10), null, "10 点不落在任何时段");
  });

  it("time 缺失：占位文本，世界作者变量仍成块", () => {
    const view = baselineView({ world: { weather: shell("雨") } });
    assert.equal(view.world.clock.text, "—");
    assert.equal(view.world.clock.period, null);
    assert.equal(view.empty, false);
    const basics = blockOfTitle(view.world.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.deepEqual(
      basics.items.map((item) => [item.key, item.display]),
      [["weather", "雨"]],
    );
  });

  it("世界根除 time 外的散落末端聚合 KPI；整层标量容器成独立 KPI", () => {
    const blocks = baselineView().world.customBlocks;
    const basics = blockOfTitle(blocks, "基础属性") as AuthorKpiBlock;
    assert.deepEqual(
      basics.items.map((item) => item.key),
      ["weather"],
    );
    const calendar = blockOfTitle(blocks, "calendar") as AuthorKpiBlock;
    assert.equal(calendar.kind, "kpi");
    assert.deepEqual(
      calendar.items.map((item) => [item.key, item.display]),
      [
        ["season", "冬"],
        ["festival", "灯会"],
      ],
    );
  });
});

describe("status-model：buildBaselineStatusView 角色卡", () => {
  it("玩家置顶、其余保持原序；身份头与固定字段格式化", () => {
    const view = baselineView();
    assert.deepEqual(
      view.characters.map((character) => character.cid),
      ["C1", "C2", "C3"],
    );
    const player = view.characters[0]!;
    assert.equal(player.isPlayer, true);
    assert.equal(player.title, "甲");
    assert.equal(player.avatarChar, "甲");
    assert.equal(player.gender.display, "男");
    assert.equal(player.age.display, "25");
    assert.equal(player.personality.display, "直率");
    assert.equal(player.appearance.display, "在场");
    assert.equal(player.level.current.display, "5");
    assert.equal(player.level.upgraded.display, "3");
    assert.equal(player.level.pendingLevels, 2);
    assert.equal(player.level.bonus.display, "4");
    assert.equal(player.location.name.display, "大厅");
    assert.equal(player.schedule.group.display, "1");
    assert.equal(player.schedule.timer.display, "无计时器");
    assert.equal(player.schedule.acted.display, "已行动");
    assert.equal(player.schedule.actionUsed.display, "可用");
    assert.equal(player.channel, null);
  });

  it("timer 按同角色 group 格式化（null + group=0 = 已离开待结算）", () => {
    const characters = {
      C0: { cid: shell("C0"), name: shell("甲"), group: shell(0), timer: shell(null), isPlayer: shell(true) },
    };
    const view = baselineView({ characters, status: { playerCid: "C0", denied: [] } });
    assert.equal(view.characters[0]!.schedule.timer.display, "已离开待结算");
  });

  it("频道仅在有非空 channel 时出现；角色映射主控方/受邀方/原值", () => {
    const view = baselineView();
    const watcher = view.characters.find((character) => character.cid === "C2")!;
    assert.equal(watcher.channel, null, "channel=null → 无频道条");

    const guest = view.characters.find((character) => character.cid === "C3")!;
    assert.deepEqual(guest.channel, {
      id: 5,
      role: "受邀方",
      methods: ["A"],
      path: "characters.C3.channel",
      denied: false,
    });

    const characters = {
      C0: {
        cid: shell("C0"),
        isPlayer: shell(true),
        channel: shell(9),
        channel_role: shell("principal"),
        channel_methods: shell(["A", "V"]),
      },
      C1: {
        cid: shell("C1"),
        isPlayer: shell(false),
        channel: shell(9),
        channel_role: shell("custom"),
        channel_methods: shell([]),
      },
    };
    const classified = baselineView({ characters, status: { playerCid: "C0", denied: [] } });
    assert.equal(classified.characters[0]!.channel!.role, "主控方");
    assert.deepEqual(classified.characters[0]!.channel!.methods, ["A", "V"]);
    assert.equal(classified.characters[1]!.channel!.role, "custom", "未知角色原值透出");
  });

  it("关系 / 长期记忆 / 联络工具 / 系统调度逐项抽取", () => {
    const watcher = baselineView().characters.find((character) => character.cid === "C2")!;
    assert.deepEqual(watcher.relations[0], {
      cid: "C1",
      name: "甲",
      impression: "信任",
      path: "characters.C2.relations[0]",
      denied: false,
    });
    assert.deepEqual(watcher.memories, [
      { text: "记得雨夜", path: "characters.C2.long_term_memory", denied: false },
    ]);
    assert.deepEqual(watcher.tools[0], {
      name: "传讯",
      methods: ["A", "V"],
      list: ["C1"],
      path: "characters.C2.tools[0]",
      denied: false,
    });
    const details = new Map(watcher.systemDetails.map((detail) => [detail.key, detail]));
    assert.deepEqual(
      [details.get("cid")!.display, details.get("cid")!.path],
      ["C2", "characters.C2.cid"],
    );
    assert.deepEqual(
      [details.get("timer")!.display, details.get("timer")!.path],
      ["0年1月1日 01:30", "characters.C2.timer"],
    );
    assert.equal(details.get("group")!.display, "1");
    assert.equal(details.get("acted")!.display, "未行动");
    assert.equal(details.get("action_used")!.display, "可用");
    assert.deepEqual(
      [details.get("reaction")!.display, details.get("reaction")!.path],
      ["3", "characters.C2.reaction"],
    );
    assert.deepEqual(
      [details.get("omniscience")!.display, details.get("omniscience")!.path],
      ["0", "characters.C2.omniscience"],
    );
    assert.deepEqual(
      [details.get("initiative")!.display, details.get("initiative")!.path],
      ["8", "characters.C2.initiative.value"],
    );
    assert.equal(details.has("tags"), false, "实例无 tags 且无模板声明时不占位");
    assert.equal(details.has("attachtags"), false);
  });
});

describe("status-model：buildBaselineStatusView 作者变量可增殖块", () => {
  it("散落标量聚合成基础属性 KPI；整层标量容器成独立 KPI", () => {
    const blocks = baselineView().characters.find((character) => character.cid === "C2")!.customBlocks;
    assert.deepEqual(
      blocks.map((block) => block.title),
      ["基础属性", "stats", "skills", "aliases", "profile"],
    );

    const basics = blocks[0] as AuthorKpiBlock;
    assert.equal(basics.kind, "kpi");
    assert.deepEqual(
      basics.items.map((item) => [item.key, item.display, item.path]),
      [["mood", "冷静", "characters.C2.mood"]],
    );

    const stats = blockOfTitle(blocks, "stats") as AuthorKpiBlock;
    assert.deepEqual(
      stats.items.map((item) => [item.key, item.display]),
      [
        ["str", "5"],
        ["dex", "6"],
      ],
    );
  });

  it("结构化对象数组 → 对象卡片：标题/徽章/简介/其余字段", () => {
    const blocks = baselineView().characters.find((character) => character.cid === "C2")!.customBlocks;
    const skills = blockOfTitle(blocks, "skills") as AuthorCardsBlock;
    assert.equal(skills.kind, "cards");
    assert.equal(skills.count, 1);
    const card = skills.items[0]!;
    assert.equal(card.title, "剑术");
    assert.deepEqual(card.badges, ["战斗"]);
    assert.equal(card.description, "斩击");
    assert.equal(card.path, "characters.C2.skills[0]");
    assert.deepEqual(
      card.fields.map((field) => [field.label, field.display, field.path]),
      [["level", "2", "characters.C2.skills[0].level"]],
    );
  });

  it("嵌套容器与普通值数组 → 分组树（任何深度都不丢）", () => {
    const blocks = baselineView().characters.find((character) => character.cid === "C2")!.customBlocks;
    const profile = blockOfTitle(blocks, "profile") as AuthorGroupBlock;
    assert.equal(profile.kind, "group");
    const profileNode = profile.node;
    assert.ok(profileNode !== undefined, "分组块应带树节点");
    assert.equal(profileNode.kind, "container");
    assert.deepEqual(
      profileNode.kind === "container" ? profileNode.children.map((child) => child.label) : [],
      ["bio"],
    );
    const bio = profileNode.kind === "container" ? profileNode.children[0]! : null;
    assert.equal(bio?.kind, "container");
    const text = bio?.kind === "container" ? bio.children[0]! : null;
    assert.equal(text?.kind, "terminal");
    assert.equal(text?.kind === "terminal" ? text.display : "", "简介");

    const aliases = blockOfTitle(blocks, "aliases") as AuthorGroupBlock;
    assert.equal(aliases.kind, "group");
    const aliasesNode = aliases.node;
    assert.ok(aliasesNode !== undefined, "普通值数组分组应带树节点");
    assert.equal(aliasesNode.kind, "array");
    assert.deepEqual(
      aliasesNode.kind === "array"
        ? aliasesNode.children.map((child) => (child.kind === "terminal" ? child.display : child.label))
        : [],
      ["a", "b"],
      "普通值数组逐项呈现",
    );
  });

  it("结构化数组里的容器不被吞掉：name 对象降级为字段而非标题", () => {
    const characters: any = baselineCharacters();
    characters.C2.skills[0].name = { first: shell("剑"), last: shell("术") };
    const blocks = baselineView({ characters }).characters.find((character) => character.cid === "C2")!
      .customBlocks;
    const skills = blockOfTitle(blocks, "skills") as AuthorCardsBlock;
    const card = skills.items[0]!;
    assert.equal(card.title, "#1");
    assert.deepEqual(
      card.fields.map((field) => field.label),
      ["name.first", "name.last", "level"],
    );
  });

  it("作者变量增删随快照自动增殖/消失", () => {
    const characters = baselineCharacters();
    const roll = (chars: Record<string, any>) =>
      baselineView({ characters: chars }).characters.find((character) => character.cid === "C2")!;
    assert.equal(roll(characters).customBlocks.length, 5);

    const next = baselineCharacters() as Record<string, any>;
    delete next.C2.stats;
    next.C2.newField = shell("新值");
    const blocks = roll(next).customBlocks;
    assert.equal(blocks.some((block) => block.title === "stats"), false);
    const basics = blockOfTitle(blocks, "基础属性") as AuthorKpiBlock;
    assert.deepEqual(
      basics.items.map((item) => item.key),
      ["mood", "newField"],
    );
  });
});

describe("status-model：buildBaselineStatusView denied 透传", () => {
  const denied = [
    "world.weather",
    "world.time.h",
    "characters.C1.name",
    "characters.C1.gender",
    "characters.C1.stamina",
    "characters.C2.skills[0].name",
    "characters.C2.relations[0].impression",
    "characters.C2.long_term_memory",
    "characters.C2.mood",
  ];

  function realistic() {
    return buildBaselineStatusView(
      {
        runId: "run-1",
        world: baselineWorld(),
        characters: baselineCharacters(),
        status: { playerCid: "C1", denied },
      },
      STATUS_MODE.REALISTIC,
    );
  }

  it("拟真：每个被 denied 的末端带 true 与绝对路径；名字遮蔽回退 cid", () => {
    const view = realistic();
    assert.equal(view.world.clock.denied, true);
    assert.equal(view.world.clock.path, "world.time.h");
    const basics = blockOfTitle(view.world.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.equal(basics.items[0]!.denied, true);

    const player = view.characters.find((character) => character.cid === "C1")!;
    assert.equal(player.title, "C1", "名字被 denied 时不泄露");
    assert.equal(player.avatarChar, "C");
    assert.equal(player.gender.denied, true);
    const playerBasics = blockOfTitle(player.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.equal(
      playerBasics.items.find((item) => item.key === "stamina")!.denied,
      true,
    );

    const watcher = view.characters.find((character) => character.cid === "C2")!;
    const skills = blockOfTitle(watcher.customBlocks, "skills") as AuthorCardsBlock;
    assert.equal(skills.items[0]!.title, "#1", "被 denied 的标题不泄露");
    const relations = watcher.relations[0]!;
    assert.equal(relations.denied, true);
    assert.equal(relations.impression, "信任");
    assert.equal(watcher.memories[0]!.denied, true);
    const watcherBasics = blockOfTitle(watcher.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.equal(watcherBasics.items[0]!.denied, true);
  });

  it("全知：同一份 denied 投影不生效", () => {
    const view = baselineView({
      status: { playerCid: "C1", denied },
    });
    assert.equal(view.effectiveMode, STATUS_MODE.OMNISCIENT);
    assert.equal(view.world.clock.denied, false);
    const player = view.characters.find((character) => character.cid === "C1")!;
    assert.equal(player.title, "甲");
    assert.equal(player.gender.denied, false);
    const basics = blockOfTitle(player.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.equal(basics.items.find((item) => item.key === "stamina")!.denied, false);
  });

  it("无玩家角色：拟真不可用、强制全知", () => {
    const view = buildBaselineStatusView(
      {
        runId: "run-1",
        world: baselineWorld(),
        characters: baselineCharacters(),
        status: { playerCid: null, denied },
      },
      STATUS_MODE.REALISTIC,
    );
    assert.equal(view.realisticAvailable, false);
    assert.equal(view.effectiveMode, STATUS_MODE.OMNISCIENT);
    assert.equal(view.characters.find((character) => character.cid === "C1")!.title, "甲");
  });

  it("等级账本被 denied 时不推算待兑现等级（防从徽章反推）", () => {
    const view = buildBaselineStatusView(
      {
        runId: "run-1",
        world: baselineWorld(),
        characters: baselineCharacters(),
        status: { playerCid: "C1", denied: ["characters.C1.level.current"] },
      },
      STATUS_MODE.REALISTIC,
    );
    const player = view.characters.find((character) => character.cid === "C1")!;
    assert.equal(player.level.current.denied, true);
    assert.equal(player.level.pendingLevels, null);
  });
});

describe("status-model：buildBaselineStatusView 空态与系统键集", () => {
  it("runId=null 或 world=null → empty", () => {
    const noRun = baselineView({ runId: null });
    assert.equal(noRun.empty, true);
    assert.deepEqual(noRun.characters, []);
    assert.equal(noRun.world.clock.text, "—");

    const noWorld = baselineView({ world: null });
    assert.equal(noWorld.empty, true);
    assert.deepEqual(noWorld.characters, []);
  });

  it("系统键集覆盖世界与角色固定字段", () => {
    assert.equal(SYSTEM_WORLD_KEYS.has("time"), true);
    assert.equal(SYSTEM_WORLD_KEYS.has("weather"), false);
    for (const key of [
      "cid",
      "name",
      "gender",
      "age",
      "personality",
      "reaction",
      "level",
      "bonus",
      "omniscience",
      "location",
      "initiative",
      "relations",
      "long_term_memory",
      "tools",
      "acted",
      "action_used",
      "group",
      "channel",
      "channel_role",
      "channel_methods",
      "timer",
      "isPlayer",
      "appearance",
    ]) {
      assert.equal(SYSTEM_CHAR_KEYS.has(key), true, key);
    }
    assert.equal(SYSTEM_CHAR_KEYS.has("mood"), false);
    assert.equal(SYSTEM_CHAR_KEYS.has("tags"), false, "标签类单独归底层系统区");
    for (const key of ["tags", "attachtags"]) {
      assert.equal(SYSTEM_META_AUTHOR_KEYS.has(key), true, key);
    }
    assert.equal(SYSTEM_META_AUTHOR_KEYS.has("stats"), false);
  });
});

// ---------------------------------------------------------------------------
// 模板驱动：8 项 stats → 2 资源条 + 6 属性 KPI；声明但未初始化保留占位
// ---------------------------------------------------------------------------

/** baitan 角色模板的 8 项 current/max 复合数值声明。 */
function compositeDecl(): Record<string, unknown> {
  return { children: { max: { valueType: "number" }, current: "number", origin: "number" } };
}

function baitanTemplate(): Record<string, unknown> {
  return {
    world: { children: { actions: { array: { type: "action" } } } },
    character: {
      children: {
        attachtags: "string_list",
        tags: { valueType: "string_list" },
        stats: {
          children: {
            HP: compositeDecl(),
            MP: compositeDecl(),
            ATKP: compositeDecl(),
            ATKM: compositeDecl(),
            DEFP: compositeDecl(),
            DEFM: compositeDecl(),
            PENP: compositeDecl(),
            PENM: compositeDecl(),
          },
        },
        items: { array: { type: "item" } },
        equipments: {
          children: {
            head: { array: { type: "item" } },
            torso: { array: { type: "item" } },
            hands: { array: { type: "item" } },
            legs: { array: { type: "item" } },
            foot: { array: { type: "item" } },
          },
        },
        weapons: { children: {} },
        actions: { array: { type: "action" } },
        skills: { array: { type: "skill" } },
        exp: "number",
      },
    },
    types: {
      item: { children: { name: "string" } },
      action: { children: { name: "string" } },
      skill: { children: { name: "string" } },
    },
  };
}

/** baitan 玩家实例：stats 只填 4 项（HP / MP / ATKP / DEFP）。 */
function baitanCharacter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cid: shell("C0"),
    name: shell("林凡"),
    gender: shell("男"),
    age: shell("25"),
    personality: shell("疯疯癫癫的神秘人"),
    appearance: shell(true),
    isPlayer: shell(true),
    level: { current: shell(1), upgraded: shell(1) },
    bonus: shell(0),
    location: { name: shell("旧灯塔塔顶"), level: shell(1) },
    timer: shell(0),
    group: shell(0),
    acted: shell(false),
    action_used: shell(false),
    reaction: shell(5),
    omniscience: shell(0),
    tags: shell(["aud", "白滩镇：访客"]),
    attachtags: shell(["aud", "vis"]),
    exp: shell(0),
    stats: {
      HP: { max: shell(100), current: shell(100), origin: shell(100) },
      MP: { max: shell(50), current: shell(50), origin: shell(50) },
      ATKP: { max: shell(10), current: shell(10), origin: shell(10) },
      DEFP: { max: shell(5), current: shell(5), origin: shell(5) },
    },
    ...overrides,
  };
}

function baitanView(
  overrides: Record<string, unknown> = {},
  template: Record<string, unknown> | null = baitanTemplate(),
) {
  return buildBaselineStatusView(
    {
      runId: "run-baitan",
      world: {
        time: {
          y: shell(0),
          m: shell(1),
          d: shell(1),
          h: shell(9),
          min: shell(0),
          periods: [{ key: shell("白天"), from: shell(6), to: shell(18) }],
        },
      },
      characters: { C0: baitanCharacter() },
      status: { playerCid: "C0", denied: [] },
      ...overrides,
    },
    STATUS_MODE.OMNISCIENT,
    template,
  );
}

describe("status-model：模板驱动的资源条与属性归一", () => {
  it("8 项 stats 拆成 HP/MP 资源条 + 其余 6 项属性 KPI（未初始化显示 —）", () => {
    const character = baitanView().characters[0]!;
    assert.deepEqual(
      character.resources.map((resource) => [resource.key, resource.tone, resource.percent, resource.display]),
      [
        ["HP", "hp", 100, "100 / 100"],
        ["MP", "mp", 100, "50 / 50"],
      ],
    );
    for (const resource of character.resources) {
      assert.equal(resource.initialized, true);
      assert.equal(resource.low, false);
      assert.equal(resource.path, `characters.C0.stats.${resource.key}.current`);
    }

    const stats = blockOfTitle(character.customBlocks, "stats") as AuthorKpiBlock;
    assert.equal(stats.kind, "kpi");
    assert.deepEqual(
      stats.items.map((item) => [item.key, item.display, item.initialized]),
      [
        ["ATKP", "10", true],
        ["ATKM", "—", false],
        ["DEFP", "5", true],
        ["DEFM", "—", false],
        ["PENP", "—", false],
        ["PENM", "—", false],
      ],
    );
    assert.equal(stats.items[0]!.subtext, null, "current === max === origin 时无简注");
  });

  it("低血资源条：HP < 30% 标 low；全部未初始化时资源条占位 — / —", () => {
    const low = baitanView({
      characters: {
        C0: baitanCharacter({
          stats: {
            HP: { max: shell(100), current: shell(20), origin: shell(100) },
            MP: { max: shell(50), current: shell(50), origin: shell(50) },
          },
        }),
      },
    }).characters[0]!;
    assert.equal(low.resources[0]!.percent, 20);
    assert.equal(low.resources[0]!.low, true);
    assert.equal(low.resources[1]!.low, false, "只有 HP 系低于 30% 才算低血");

    const missing = baitanView({
      characters: { C0: baitanCharacter({ stats: undefined }) },
    }).characters[0]!;
    assert.deepEqual(
      missing.resources.map((resource) => [resource.key, resource.display, resource.initialized]),
      [
        ["HP", "— / —", false],
        ["MP", "— / —", false],
      ],
    );
    const missingStats = blockOfTitle(missing.customBlocks, "stats") as AuthorKpiBlock;
    assert.equal(missingStats.items.length, 6, "声明但缺失的属性仍完整占位");
    assert.equal(
      missingStats.items.every((item) => item.initialized === false && item.display === "—"),
      true,
    );
  });

  it("模板声明但实例缺失的数组与装备槽保留完整结构（count:0）", () => {
    const character = baitanView().characters[0]!;
    const titles = character.customBlocks.map((block) => [block.kind, block.title]);
    assert.deepEqual(titles, [
      ["kpi", "stats"],
      ["cards", "items"],
      ["group", "equipments"],
      ["cards", "actions"],
      ["cards", "skills"],
      ["kpi", "基础属性"],
    ]);
    assert.equal((blockOfTitle(character.customBlocks, "items") as AuthorCardsBlock).count, 0);

    const equipments = blockOfTitle(character.customBlocks, "equipments") as AuthorGroupBlock;
    const slots = equipments.children ?? [];
    assert.deepEqual(
      slots.map((block) => [block.kind, block.title]),
      [
        ["cards", "head"],
        ["cards", "torso"],
        ["cards", "hands"],
        ["cards", "legs"],
        ["cards", "foot"],
      ],
    );
    for (const slot of slots) {
      assert.equal((slot as AuthorCardsBlock).count, 0);
      assert.deepEqual((slot as AuthorCardsBlock).items, []);
    }
  });

  it("tags / attachtags 归入 systemDetails，不进作者变量块", () => {
    const character = baitanView().characters[0]!;
    const keys = character.systemDetails.map((detail) => detail.key);
    assert.deepEqual(keys, [
      "cid",
      "tags",
      "attachtags",
      "timer",
      "group",
      "acted",
      "action_used",
      "reaction",
      "omniscience",
    ]);
    assert.equal(character.customBlocks.some((block) => block.title === "tags"), false);
    assert.equal(character.customBlocks.some((block) => block.title === "attachtags"), false);
    assert.equal(character.location.level.display, "1", "地点层级保留数值");
  });

  it("世界模板声明 actions：即使实例缺失也有空卡片块", () => {
    const view = baitanView();
    const actions = blockOfTitle(view.world.customBlocks, "actions") as AuthorCardsBlock;
    assert.equal(actions.kind, "cards");
    assert.equal(actions.count, 0);
    assert.equal(view.world.clock.periods.length, 1);
  });

  it("varsTemplate 可经 state.varsTemplate 传入；两种传法等价", () => {
    const template = baitanTemplate();
    const viaState = buildBaselineStatusView(
      {
        runId: "run-baitan",
        world: { time: { y: shell(0), m: shell(1), d: shell(1), h: shell(9), min: shell(0) } },
        characters: { C0: baitanCharacter() },
        status: { playerCid: "C0", denied: [] },
        varsTemplate: template,
      },
      STATUS_MODE.OMNISCIENT,
    );
    assert.deepEqual(
      viaState.characters[0]!.resources.map((resource) => resource.key),
      ["HP", "MP"],
    );
  });
});

// ---------------------------------------------------------------------------
// map（键值映射）驱动：封闭 keys 资源条 / 开放动态键 KPI / 未初始化占位
// ---------------------------------------------------------------------------

/** map 模板：resources = 封闭 keys 引用 types.resources；stats = 开放动态引用 types.stats。 */
function mapTemplate(): Record<string, unknown> {
  return {
    world: {
      children: {
        actions: { array: { type: "action" } },
        regions: { map: { type: "region" } },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        tags: { valueType: "string_list" },
        resources: { map: { type: "resources", keys: ["HP", "MP"] } },
        stats: { map: { type: "stats" } },
        items: { array: { type: "item" } },
        exp: "number",
      },
    },
    types: {
      resources: { children: { max: "number", current: "number" } },
      stats: { children: { origin: "number", current: "number", max: "number" } },
      region: { children: { name: "string", danger: "number" } },
      item: { children: { name: "string" } },
      action: { children: { name: "string" } },
    },
  };
}

/** map 模板的玩家实例：resources 封闭两键齐备，stats 开放动态键 2 项。 */
function mapCharacter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cid: shell("C0"),
    name: shell("林凡"),
    isPlayer: shell(true),
    level: { current: shell(1), upgraded: shell(1) },
    bonus: shell(0),
    location: { name: shell("旧灯塔"), level: shell(1) },
    timer: shell(0),
    group: shell(0),
    acted: shell(false),
    action_used: shell(false),
    reaction: shell(5),
    omniscience: shell(0),
    tags: shell([]),
    attachtags: shell([]),
    exp: shell(0),
    resources: {
      HP: { max: shell(100), current: shell(100) },
      MP: { max: shell(50), current: shell(50) },
    },
    stats: {
      ATKP: { max: shell(10), current: shell(10), origin: shell(10) },
      DEFP: { max: shell(5), current: shell(5), origin: shell(5) },
    },
    ...overrides,
  };
}

function mapView(overrides: Record<string, unknown> = {}) {
  return buildBaselineStatusView(
    {
      runId: "run-map",
      world: {
        time: {
          y: shell(0), m: shell(1), d: shell(1), h: shell(9), min: shell(0),
          periods: [{ key: shell("白天"), from: shell(6), to: shell(18) }],
        },
        regions: { north: { name: shell("北境"), danger: shell(3) } },
        actions: [],
      },
      characters: { C0: mapCharacter() },
      status: { playerCid: "C0", denied: [] },
      ...overrides,
    },
    STATUS_MODE.OMNISCIENT,
    mapTemplate(),
  );
}

describe("status-model：模板驱动的 map 容器", () => {
  it("resources = map 引用 types.resources + keys [HP, MP]：自动渲染资源条", () => {
    const character = mapView().characters[0]!;
    assert.deepEqual(
      character.resources.map((resource) => [resource.key, resource.tone, resource.display, resource.percent]),
      [
        ["HP", "hp", "100 / 100", 100],
        ["MP", "mp", "50 / 50", 100],
      ],
    );
    for (const resource of character.resources) {
      assert.equal(resource.initialized, true);
      assert.equal(resource.path, `characters.C0.resources.${resource.key}.current`);
    }
  });

  it("封闭 keys 未初始化：仍按声明序给资源条占位 — / —", () => {
    const missing = mapView({
      characters: { C0: mapCharacter({ resources: undefined }) },
    }).characters[0]!;
    assert.deepEqual(
      missing.resources.map((resource) => [resource.key, resource.display, resource.initialized]),
      [
        ["HP", "— / —", false],
        ["MP", "— / —", false],
      ],
    );
    assert.equal(missing.resources[0]!.path, "characters.C0.resources.HP.current");
  });

  it("stats = map 引用 types.stats（开放动态键）：按实例实际键序渲染 KPI", () => {
    const character = mapView().characters[0]!;
    const stats = blockOfTitle(character.customBlocks, "stats") as AuthorKpiBlock;
    assert.equal(stats.kind, "kpi");
    assert.deepEqual(
      stats.items.map((item) => [item.key, item.display, item.initialized]),
      [
        ["ATKP", "10", true],
        ["DEFP", "5", true],
      ],
    );
  });

  it("开放 map 的元素值走复合数值 KPI（基础/上限简注同容器口径）", () => {
    const character = mapView({
      characters: {
        C0: mapCharacter({
          stats: { ATKP: { max: shell(10), current: shell(8), origin: shell(6) } },
        }),
      },
    }).characters[0]!;
    const stats = blockOfTitle(character.customBlocks, "stats") as AuthorKpiBlock;
    assert.deepEqual(
      stats.items.map((item) => [item.key, item.display, item.subtext]),
      [["ATKP", "8", "基础 6 · 上限 10"]],
    );
  });

  it("开放 map 实例为空：给空容器占位块（不隐藏容器）", () => {
    const character = mapView({
      characters: { C0: mapCharacter({ stats: undefined }) },
    }).characters[0]!;
    assert.deepEqual(character.resources.map((resource) => resource.key), ["HP", "MP"], "资源条不受影响");
    const stats = blockOfTitle(character.customBlocks, "stats") as AuthorGroupBlock;
    assert.equal(stats.kind, "group");
    assert.equal(stats.title, "stats");
    assert.deepEqual(stats.children, []);
  });

  it("map 元素结构解析 types 别名：world.regions 分组渲染 + 元素末端 KPI", () => {
    const world = mapView().world;
    const regions = blockOfTitle(world.customBlocks, "regions") as AuthorGroupBlock;
    assert.equal(regions.kind, "group");
    const groupChildren = regions.children ?? [];
    assert.equal(groupChildren.length, 1);
    const north = groupChildren[0] as AuthorKpiBlock;
    assert.equal(north.kind, "kpi");
    assert.equal(north.title, "north");
    assert.deepEqual(
      north.items.map((item) => [item.key, item.display]),
      [
        ["name", "北境"],
        ["danger", "3"],
      ],
    );
  });
});

describe("status-model：无模板回退与简卡摘要", () => {
  it("纯实例回退：实例级 current/max 资源条仍被识别", () => {
    const view = buildBaselineStatusView(
      {
        runId: "run-1",
        world: {},
        characters: {
          C0: {
            isPlayer: shell(true),
            hp: { max: shell(80), current: shell(40) },
            mp: { max: shell(20), current: shell(10) },
            mood: shell("冷静"),
          },
        },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    const character = view.characters[0]!;
    assert.deepEqual(
      character.resources.map((resource) => [resource.key, resource.tone, resource.percent]),
      [
        ["hp", "hp", 50],
        ["mp", "mp", 50],
      ],
    );
    assert.equal(character.customBlocks.some((block) => block.title === "hp"), false);
    assert.deepEqual(character.quickStats, [], "有资源条时不生成简卡摘要");
  });

  it("纯实例回退：stats 复合数值同样拆成资源条 + 属性 KPI", () => {
    const view = buildBaselineStatusView(
      {
        runId: "run-1",
        world: {},
        characters: {
          C0: {
            isPlayer: shell(true),
            stats: {
              HP: { max: shell(100), current: shell(30), origin: shell(100) },
              ATKP: { max: shell(10), current: shell(8), origin: shell(6) },
            },
          },
        },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    const character = view.characters[0]!;
    assert.deepEqual(
      character.resources.map((resource) => [resource.key, resource.percent, resource.low]),
      [["HP", 30, false]],
    );
    const stats = blockOfTitle(character.customBlocks, "stats") as AuthorKpiBlock;
    assert.deepEqual(
      stats.items.map((item) => [item.key, item.display, item.subtext]),
      [["ATKP", "8", "基础 6 · 上限 10"]],
    );
  });

  it("quickStats：无资源条时取前 3 个已初始化作者 KPI", () => {
    const watcher = baselineView().characters.find((character) => character.cid === "C2")!;
    assert.deepEqual(watcher.resources, []);
    assert.deepEqual(
      watcher.quickStats.map((item) => item.key),
      ["mood", "str", "dex"],
    );
    assert.equal(watcher.quickStats.every((item) => item.initialized === true), true);
  });
});

/** 类型导出使用（保证声明文件可被 TS 消费）。 */
const _typeCheck: [
  AuthorBlock | null,
  AuthorCardsBlock | null,
  AuthorGroupBlock | null,
  AuthorKpiBlock | null,
  BaselineCharacterView | null,
] = [null, null, null, null, null];
void _typeCheck;
