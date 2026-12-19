/**
 * web/views/status-model.js 单元测试（unit 层：零 IO）：
 * 末端/容器/数组识别、世界时钟（clock 绝对分钟 / 作者多历法 / 时段表）、timer 边界、
 * 末端值显示、服务端 denied 投影 → 视图模型
 * （拟真/全知、玩家优先排序、denied 路径、角色名遮蔽、数组绝对路径、变量增删反映）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EARTH_TIME_UNITS,
  HEADER_RENDERED_CHAR_KEYS,
  STATUS_MODE,
  SYSTEM_CHAR_KEYS,
  SYSTEM_META_AUTHOR_KEYS,
  SYSTEM_WORLD_KEYS,
  WORLD_HEADER_SKIP_KEYS,
  buildBaselineStatusView,
  buildStatusView,
  buildTemplateZones,
  extractCharacterStatuses,
  formatClockMinutes,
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
  it("绝对分钟 → 地球参考历法（12 月/年、30 日/月、360 日/年）", () => {
    assert.deepEqual(EARTH_TIME_UNITS, { y: 518400, m: 43200, d: 1440, h: 60, min: 1 });
    assert.deepEqual(formatWorldTime(0), { y: 0, m: 1, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(90), { y: 0, m: 1, d: 1, h: 1, min: 30 });
    assert.deepEqual(formatWorldTime(30 * 1440), { y: 0, m: 2, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(360 * 1440), { y: 1, m: 1, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(-5), { y: 0, m: 1, d: 1, h: 0, min: 0 }, "负数钳到 0");
    assert.deepEqual(formatWorldTime(Number.NaN), { y: 0, m: 1, d: 1, h: 0, min: 0 });
  });

  it("timeUnits 覆盖年/月长度（缺项回落地球参考，非法值忽略）", () => {
    // 100 日/年、10 日/月：120 日 = 第 2 年第 1 月第 1 日
    const units = { y: 100 * 1440, m: 10 * 1440, d: 1440, h: 60, min: 1 };
    assert.deepEqual(formatWorldTime(120 * 1440, units), { y: 1, m: 3, d: 1, h: 0, min: 0 });
    assert.deepEqual(formatWorldTime(90, { y: Number.NaN, m: -1 }), formatWorldTime(90), "非法项回落参考");
  });

  it("绝对值 → 第 D 天 HH:MM（1 基天数）", () => {
    assert.equal(formatClockMinutes(0), "第 1 天 00:00");
    assert.equal(formatClockMinutes(570), "第 1 天 09:30");
    assert.equal(formatClockMinutes(1440 + 570), "第 2 天 09:30");
    assert.equal(formatClockMinutes(-1), "第 1 天 00:00", "负数钳到 0");
  });

  it("timer：null + group=0 已离开待结算；null + 其他 无计时器；数值 → 世界时间", () => {
    assert.equal(formatTimer(null, 0), "已离开待结算");
    assert.equal(formatTimer(undefined, 0), "已离开待结算");
    assert.equal(formatTimer(null, 1), "无计时器");
    assert.equal(formatTimer(null, undefined), "无计时器");
    assert.equal(formatTimer(90, 1), "0年1月1日 01:30");
    assert.equal(formatTimer(0, 0), "0年1月1日 00:00", "数值 0 是合法 timer，不算离开");
    assert.equal(formatTimer(360 * 1440, 0), "1年1月1日 00:00", "分钟标量按参考历法换算");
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
  const world = { hp: shell(10), time: { clock: shell(570) } };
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
    assert.equal(terminalAt(view.roots, "world.time.clock").denied, false);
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
// 基线状态栏：world.time.clock 时钟 + 系统角色卡 + 作者变量可增殖块
// ---------------------------------------------------------------------------

/** 基线世界：绝对分钟时钟（hour 决定时段命中）+ 时段表 + 作者变量。 */
function baselineWorld(hour = 7) {
  return {
    time: {
      clock: shell(hour * 60 + 5),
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
  it("world.time.clock 格式化 + 时段按小时命中（含跨午夜）", () => {
    const clock = baselineView().world.clock;
    assert.equal(clock.text, "第 1 天 07:05");
    assert.equal(clock.period, "清晨");
    assert.equal(clock.clockMinutes, 425);
    assert.equal(clock.clockPath, "world.time.clock");
    assert.equal(clock.clockDenied, false);
    assert.deepEqual(clock.calendars, [], "无历法声明 = 空数组");
    assert.equal(clock.path, "world.time.clock");

    const at = (hour: number) => baselineView({ world: baselineWorld(hour) }).world.clock.period;
    assert.equal(at(23), "夜", "22→6 跨午夜");
    assert.equal(at(5), "夜");
    assert.equal(at(6), "清晨");
    assert.equal(at(10), null, "10 点不落在任何时段");
  });

  it("无历法时从 clock 优雅兜底；旧时间锚仍在（兼容兜底用例）", () => {
    const clockOnly = baselineView({
      world: { time: { clock: shell(1440 + 570) } },
    }).world.clock;
    assert.equal(clockOnly.text, "第 2 天 09:30");
    assert.equal(clockOnly.clockMinutes, 2010);

    const emptyTime = baselineView({ world: { time: {} } }).world.clock;
    assert.equal(emptyTime.text, "—");
    assert.equal(emptyTime.clockMinutes, null);

    const legacy = baselineView({
      world: { time: { y: shell(1), m: shell(2), d: shell(3), h: shell(7), min: shell(5) } },
    }).world.clock;
    assert.equal(legacy.text, "1年2月3日 07:05", "作者扩展的 y/m/d/h/min 时间锚仍可展示");
    assert.equal(legacy.clockMinutes, null);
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

  it("模板 timeUnits 覆盖角色 timer 的年/月长度（分钟标量口径不变）", () => {
    const chars = baselineCharacters();
    (chars.C2 as Record<string, any>).timer = shell(120 * 1440);
    const input = {
      runId: "run-1",
      world: baselineWorld(),
      characters: chars,
      status: { playerCid: "C1", denied: [] },
    };
    const template = { world: { children: {} }, character: { children: {} } };
    const timerOf = (withUnits: unknown) => {
      const view = buildBaselineStatusView(input, STATUS_MODE.OMNISCIENT, withUnits);
      const c2 = view.characters.find((character) => character.cid === "C2")!;
      return c2.systemDetails.find((detail) => detail.key === "timer")!.display;
    };
    assert.equal(timerOf(template), "0年5月1日 00:00", "地球参考：12 月/年、30 日/月");
    assert.equal(
      timerOf({ ...template, timeUnits: { y: 100 * 1440, m: 10 * 1440 } }),
      "1年3月1日 00:00",
      "模板 timeUnits 覆盖年/月长度",
    );
  });
});

// ---------------------------------------------------------------------------
// 多历法：world.calendars[] 走变量路径 + 按 denied 隔离
// ---------------------------------------------------------------------------

/** 双历法世界：安历（T[] 分量、负年份）+ 公约历（format 文本优先）。 */
function calendarWorld() {
  return {
    time: { clock: shell(600) },
    calendars: [
      {
        name: shell("安历"),
        period: shell("清晨"),
        T: [
          { name: shell("年"), value: shell(-12) },
          { name: shell("月"), value: shell(3) },
          { name: shell("日"), value: shell(5) },
          { name: shell("时段"), value: shell("清晨") },
        ],
      },
      {
        name: shell("公约历"),
        format: shell("公约 3021 年 7 月 18 日"),
        T: [
          { name: shell("年"), value: shell(3021) },
          { name: shell("月"), value: shell(7) },
          { name: shell("日"), value: shell(18) },
        ],
      },
    ],
    weather: shell("雨"),
  };
}

function calendarView(mode: string, denied: string[] = []) {
  return buildBaselineStatusView(
    {
      runId: "run-cal",
      world: calendarWorld(),
      characters: baselineCharacters(),
      status: { playerCid: "C1", denied },
    },
    mode,
  );
}

describe("status-model：多历法（world.calendars）", () => {
  it("全知：双历法均可见，主展示取第一套；T[] 拼装与 format 文本各自成形", () => {
    const clock = calendarView(STATUS_MODE.OMNISCIENT).world.clock;
    assert.equal(clock.clockMinutes, 600);
    assert.deepEqual(
      clock.calendars.map((calendar) => [calendar.index, calendar.name, calendar.denied]),
      [
        [0, "安历", false],
        [1, "公约历", false],
      ],
    );

    const [an, convention] = clock.calendars as [
      (typeof clock.calendars)[number],
      (typeof clock.calendars)[number],
    ];
    assert.equal(an!.namePath, "world.calendars[0].name");
    assert.equal(an!.text, "-12年3月5日", "T[] 单位分量紧凑拼装（含负年份）");
    assert.equal(an!.period, "清晨", "T[] 时段分量成为时段徽章");
    assert.deepEqual(
      an!.fields.map((field) => [field.name, field.value]),
      [
        ["年", "-12"],
        ["月", "3"],
        ["日", "5"],
        ["时段", "清晨"],
      ],
    );
    assert.equal(an!.fields[0]!.path, "world.calendars[0].T[0].value");
    assert.equal(an!.path, "world.calendars[0].name", "无 denied 时代表路径取 format/name");

    assert.equal(convention!.text, "公约 3021 年 7 月 18 日", "format 非空时优先 format");
    assert.equal(convention!.period, null);

    assert.equal(clock.text, "-12年3月5日", "主展示取第一套可见历法");
    assert.equal(clock.period, "清晨");
    assert.equal(clock.denied, false);

    // 日内时刻单位与日期之间空一格（避免「3日9时」黏连）
    const withTime = buildBaselineStatusView(
      {
        runId: "run-cal",
        world: {
          time: { clock: shell(600) },
          calendars: [
            {
              name: shell("钟历"),
              T: [
                { name: shell("年"), value: shell(1) },
                { name: shell("月"), value: shell(2) },
                { name: shell("日"), value: shell(3) },
                { name: shell("时"), value: shell(9) },
                { name: shell("分"), value: shell(30) },
              ],
            },
          ],
        },
        characters: baselineCharacters(),
        status: { playerCid: "C1", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    assert.equal(withTime.world.clock.text, "1年2月3日 9时30分");
  });

  it("拟真：denied 只遮对应历法，主展示自动落到下一套可见历法", () => {
    const hiddenFirst = calendarView(STATUS_MODE.REALISTIC, ["world.calendars[0]"]).world.clock;
    assert.equal(hiddenFirst.calendars[0]!.denied, true);
    assert.equal(hiddenFirst.calendars[0]!.path, "world.calendars[0]");
    assert.equal(hiddenFirst.calendars[1]!.denied, false);
    assert.equal(hiddenFirst.text, "公约 3021 年 7 月 18 日");
    assert.equal(hiddenFirst.denied, false);

    const hiddenSecond = calendarView(STATUS_MODE.REALISTIC, ["world.calendars[1].name"]).world.clock;
    assert.equal(hiddenSecond.calendars[0]!.denied, false);
    assert.equal(hiddenSecond.calendars[1]!.denied, true, "name 被 denied = 整套历法不可见");
    assert.equal(hiddenSecond.calendars[1]!.path, "world.calendars[1].name", "代表路径取 denied 末端");
    assert.equal(hiddenSecond.text, "-12年3月5日");

    // 部分分量被 denied：历法仍可见，对应明细逐项带 denied
    const partial = calendarView(STATUS_MODE.REALISTIC, ["world.calendars[0].T[0].value"]).world.clock;
    assert.equal(partial.calendars[0]!.denied, false);
    assert.equal(partial.calendars[0]!.fields[0]!.denied, true);
    assert.equal(partial.calendars[0]!.fields[1]!.denied, false);
  });

  it("全部历法被 denied：仍展示第 0 套并标 denied（供揭示）", () => {
    const clock = calendarView(STATUS_MODE.REALISTIC, ["world.calendars"]).world.clock;
    assert.equal(clock.calendars.every((calendar) => calendar.denied), true);
    assert.equal(clock.text, "-12年3月5日");
    assert.equal(clock.denied, true);
    assert.equal(clock.path, "world.calendars", "代表路径取整体 denied 路径");
  });

  it("world.calendars 不进作者变量块（不在 customBlocks 重复堆原始数组）", () => {    const blocks = calendarView(STATUS_MODE.OMNISCIENT).world.customBlocks;
    assert.equal(
      blocks.some((block) => block.title === "calendars"),
      false,
    );
    assert.equal(
      blocks.some((block) => block.id === "world.calendars"),
      false,
    );
    const basics = blockOfTitle(blocks, "基础属性") as AuthorKpiBlock;
    assert.deepEqual(
      basics.items.map((item) => item.key),
      ["weather"],
    );

    // 模板路径同样跳过：声明了 calendars 也不出块，作者其余键照常展开
    const templated = buildBaselineStatusView(
      {
        runId: "run-cal",
        world: calendarWorld(),
        characters: baselineCharacters(),
        status: { playerCid: "C1", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
      {
        world: {
          children: {
            calendars: { array: { children: { name: "string" } } },
            weather: "string",
          },
        },
        character: { children: {} },
      },
    );
    assert.equal(
      templated.world.customBlocks.some((block) => block.title === "calendars"),
      false,
    );
    const templatedBasics = blockOfTitle(templated.world.customBlocks, "基础属性") as AuthorKpiBlock;
    assert.deepEqual(
      templatedBasics.items.map((item) => item.key),
      ["weather"],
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
    assert.equal(details.has("has_tag"), false, "实例无 has_tag 且无模板声明时不占位");
    assert.equal(details.has("attachtags"), false);
    assert.equal(details.has("removetags"), false);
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
    "world.time.clock",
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
    assert.equal(view.world.clock.clockDenied, true);
    assert.equal(view.world.clock.path, "world.time.clock");
    assert.equal(view.world.clock.text, "第 1 天 07:05", "文本仍在，仅视觉遮蔽");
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
    // 世界头已渲染或系统内部持有的跳过键：time/calendars 由时钟与历法区消费，directives/incident 为系统内部容器
    assert.equal(WORLD_HEADER_SKIP_KEYS.has("time"), true);
    assert.equal(WORLD_HEADER_SKIP_KEYS.has("calendars"), true);
    assert.equal(WORLD_HEADER_SKIP_KEYS.has("directives"), true);
    assert.equal(WORLD_HEADER_SKIP_KEYS.has("incident"), true);
    assert.equal(WORLD_HEADER_SKIP_KEYS.has("weather"), false);
    for (const key of [
      "cid",
      "name",
      "alive",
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
      "workingset",
      "pending_invitation",
      "statuses",
    ]) {
      assert.equal(SYSTEM_CHAR_KEYS.has(key), true, key);
    }
    assert.equal(SYSTEM_CHAR_KEYS.has("mood"), false);
    assert.equal(SYSTEM_CHAR_KEYS.has("tags"), false, "标签类单独归底层系统区");
    // 已移出系统末端：普通作者字段（头部已渲染，不进作者变量块）
    for (const key of ["gender", "age", "personality"]) {
      assert.equal(SYSTEM_CHAR_KEYS.has(key), false, key);
      assert.equal(HEADER_RENDERED_CHAR_KEYS.has(key), true, key);
    }
    assert.equal(HEADER_RENDERED_CHAR_KEYS.has("mood"), false);
    for (const key of [
      "has_tag",
      "attachtags",
      "removetags",
      "has_abilities",
      "attachabilities",
      "removeabilities",
    ]) {
      assert.equal(SYSTEM_META_AUTHOR_KEYS.has(key), true, key);
    }
    assert.equal(SYSTEM_META_AUTHOR_KEYS.has("tags"), false, "内容侧 tags 是隐藏槽，不作标签池");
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
        has_tag: { valueType: "tag_object_list" },
        removetags: { valueType: "string_list" },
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
    has_tag: shell(["aud", "白滩镇：访客"]),
    attachtags: shell(["aud", "vis"]),
    removetags: shell([]),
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
          clock: shell(9 * 60),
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

  it("has_tag / attachtags / removetags 归入 systemDetails，不进作者变量块", () => {
    const character = baitanView().characters[0]!;
    const keys = character.systemDetails.map((detail) => detail.key);
    assert.deepEqual(keys, [
      "cid",
      "has_tag",
      "attachtags",
      "removetags",
      "timer",
      "group",
      "acted",
      "action_used",
      "reaction",
      "omniscience",
    ]);
    for (const title of ["has_tag", "attachtags", "removetags", "tags"]) {
      assert.equal(character.customBlocks.some((block) => block.title === title), false, title);
    }
    assert.equal(character.location.level.display, "1", "地点层级保留数值");
  });

  it("has_abilities / attachabilities / removeabilities 归入 systemDetails，ability_list 顿号连接", () => {
    const template = baitanTemplate();
    const decl = (template.character as any).children;
    decl.has_abilities = { valueType: "ability_list", formula: { op: "union", terms: [{ attach: [] }] } };
    decl.attachabilities = "ability_list";
    decl.removeabilities = "ability_list";

    const character = baitanView(
      {
        characters: {
          C0: baitanCharacter({
            has_abilities: shell(["潜行", "格挡"]),
            attachabilities: shell(["潜行"]),
            removeabilities: shell([]),
          }),
        },
      },
      template,
    ).characters[0]!;
    const details = new Map(character.systemDetails.map((detail) => [detail.key, detail]));
    assert.equal(details.get("has_abilities")?.display, "潜行、格挡");
    assert.equal(details.get("attachabilities")?.display, "潜行");
    assert.equal(details.get("removeabilities")?.display, "—");
    for (const title of ["has_abilities", "attachabilities", "removeabilities"]) {
      assert.equal(character.customBlocks.some((block) => block.title === title), false, title);
    }
  });

  it("gender / age / personality / location.level 只在头部展示，不进作者变量块（无重复渲染）", () => {
    const template = baitanTemplate();
    const decl = (template.character as any).children;
    decl.gender = "string";
    decl.age = "string";
    decl.personality = "string";
    decl.location = { children: { level: "number" } };

    const character = baitanView({}, template).characters[0]!;
    assert.equal(character.gender.display, "男");
    assert.equal(character.age.display, "25");
    assert.equal(character.personality.display, "疯疯癫癫的神秘人");
    assert.equal(character.location.level.display, "1", "地点等级仍由头部地点行消费");

    const blockTitles = character.customBlocks.map((block) => block.title);
    const basics = blockOfTitle(character.customBlocks, "基础属性") as AuthorKpiBlock;
    for (const key of ["gender", "age", "personality", "location"]) {
      assert.equal(blockTitles.includes(key), false, `模板路径不重复出块：${key}`);
      assert.equal(basics.items.some((item) => item.key === key), false, `模板路径不重复出 KPI：${key}`);
    }

    // 无模板回退路径同样跳过头部已渲染键
    const fallback = baitanView({}, null).characters[0]!;
    const fallbackBasics = blockOfTitle(fallback.customBlocks, "基础属性") as AuthorKpiBlock;
    for (const key of ["gender", "age", "personality"]) {
      assert.equal(fallbackBasics.items.some((item) => item.key === key), false, `回退路径不重复：${key}`);
    }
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
        world: { time: { clock: shell(9 * 60) } },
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
        has_tag: { valueType: "tag_object_list" },
        removetags: { valueType: "string_list" },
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
    has_tag: shell([]),
    attachtags: shell([]),
    removetags: shell([]),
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

  it("calendar_field {name, text} 契约（避开外壳保留名 value）正常解析分量与 denied 路径", () => {
    const view = buildBaselineStatusView(
      {
        runId: "r-cal-text",
        world: {
          time: { clock: { value: 480, tags: [] } },
          calendars: [
            {
              name: { value: "标准历", tags: [] },
              T: [
                { name: { value: "年", tags: [] }, text: { value: "-12", tags: [] } },
                { name: { value: "月", tags: [] }, text: { value: "3", tags: [] } },
                { name: { value: "时段", tags: [] }, text: { value: "白天", tags: [] } },
              ],
            },
          ],
        },
        characters: {},
        status: { playerCid: "C0", denied: ["world.calendars[0].T[1].text"] },
      },
      "realistic",
    );
    const cal = view.world.clock.calendars[0]!;
    assert.equal(cal.name, "标准历");
    assert.equal(cal.period, "白天");
    assert.equal(cal.fields[0]!.value, "-12");
    assert.equal(cal.fields[0]!.path, "world.calendars[0].T[0].text");
    assert.equal(cal.fields[1]!.denied, true);
    assert.equal(cal.text, "-12年");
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

// ---------------------------------------------------------------------------
// 隐藏 TAG 槽（全类型实例节点）不泄漏进作者变量块
// ---------------------------------------------------------------------------

describe("status-model：隐藏 TAG 槽不泄漏", () => {
  it("容器与数组元素上的 tags / detags 不作业务子变量呈现", () => {
    const template = baitanTemplate();
    (template.character as any).children.profile = { children: { nickname: "string" } };
    (template.types as any).item.children.note = "string";
    const character = baitanCharacter({
      profile: {
        nickname: shell("小王"),
        tags: [{ name: "隐藏", level: 1 }],
        detags: [{ name: "vis", level: 1 }],
      },
      items: [
        {
          name: shell("铁剑"),
          note: shell("旧"),
          tags: [{ name: "隐藏", level: 2 }],
          detags: [{ name: "辨识", level: 1 }],
        },
      ],
    });
    const view = baitanView({ characters: { C0: character } }, template);
    const row = view.characters[0]! as any;
    const profileBlock = row.customBlocks.find((block: any) => block.title === "profile");
    assert.ok(profileBlock, "容器块照常呈现");
    assert.deepEqual(profileBlock.items.map((item: any) => item.key), ["nickname"]);

    const itemBlock = row.customBlocks.find((block: any) => block.title === "items");
    assert.ok(itemBlock, "数组卡片块照常呈现");
    const card = itemBlock.items[0];
    assert.equal(card.title, "铁剑");
    assert.deepEqual(card.fields.map((field: any) => field.label), ["note"]);
    // 根级隐藏槽同样不成立为作者块
    assert.equal(row.customBlocks.some((block: any) => block.title === "tags" || block.title === "detags"), false);
  });
});

describe("status-model：嵌套分组树的隐藏槽", () => {
  it("递归分组渲染同样跳过容器上的 tags / detags", () => {
    const template = baitanTemplate();
    (template.character as any).children.profile = {
      children: { meta: { children: { nickname: "string", bio: "string" } } },
    };
    const character = baitanCharacter({
      profile: {
        meta: {
          nickname: shell("小王"),
          bio: shell("简介"),
          tags: [{ name: "隐藏", level: 1 }],
          detags: [{ name: "vis", level: 1 }],
        },
      },
    });
    const row = baitanView({ characters: { C0: character } }, template).characters[0]! as any;
    const profile = row.customBlocks.find((block: any) => block.title === "profile");
    assert.ok(profile);
    assert.equal(profile.kind, "group");
    const meta = profile.children.find((block: any) => block.title === "meta");
    assert.ok(meta);
    assert.deepEqual(meta.items.map((item: any) => item.key), ["nickname", "bio"]);
  });
});

describe("status-model：角色根与世界根新增系统容器不混入作者变量区", () => {
  it("无模板与模板驱动模式下均跳过 workingset / pending_invitation / directives / incident", () => {
    const collectBlockAndItemNames = (blocks: readonly AuthorBlock[]): string[] => {
      const names: string[] = [];
      for (const block of blocks) {
        names.push(block.title);
        if (block.kind === "kpi") {
          for (const item of block.items) names.push(item.key);
        }
      }
      return names;
    };

    const world = {
      time: { clock: shell(480) },
      weather: shell("晴"),
      directives: { god: [shell("勿动")], writing: [shell("慢节奏")] },
      incident: { pending: shell(false), target: shell("C0") },
    };
    const charC0 = baitanCharacter({
      mood: shell("平静"),
      workingset: { speech: shell("待发送"), actions: [] },
      pending_invitation: { from: shell("C1"), channel: shell(1) },
    });

    // 1. 无模板回退路径
    const fallback = buildBaselineStatusView(
      {
        runId: "run-sys-skip-fallback",
        world,
        characters: { C0: charC0 },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    const fallbackWorldNames = collectBlockAndItemNames(fallback.world.customBlocks);
    assert.equal(fallbackWorldNames.includes("directives"), false);
    assert.equal(fallbackWorldNames.includes("incident"), false);
    assert.equal(fallbackWorldNames.includes("weather"), true);

    const fallbackChar = fallback.characters[0]!;
    const fallbackCharNames = collectBlockAndItemNames(fallbackChar.customBlocks);
    assert.equal(fallbackCharNames.includes("workingset"), false);
    assert.equal(fallbackCharNames.includes("pending_invitation"), false);
    assert.equal(fallbackCharNames.includes("mood"), true);
    assert.equal(
      fallbackChar.quickStats.some((item) => item.key === "workingset" || item.key === "pending_invitation"),
      false,
    );

    // 2. 模板驱动路径（即便声明树合并后含这些键）
    const template = baitanTemplate();
    (template.world as any).children.weather = "string";
    (template.character as any).children.mood = "string";
    const templated = buildBaselineStatusView(
      {
        runId: "run-sys-skip-template",
        world,
        characters: { C0: charC0 },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
      template,
    );
    const templatedWorldNames = collectBlockAndItemNames(templated.world.customBlocks);
    assert.equal(templatedWorldNames.includes("directives"), false);
    assert.equal(templatedWorldNames.includes("incident"), false);
    assert.equal(templatedWorldNames.includes("weather"), true);

    const templatedChar = templated.characters[0]!;
    const templatedCharNames = collectBlockAndItemNames(templatedChar.customBlocks);
    assert.equal(templatedCharNames.includes("workingset"), false);
    assert.equal(templatedCharNames.includes("pending_invitation"), false);
    assert.equal(templatedCharNames.includes("mood"), true);
  });
});

describe("status-model：角色 alive 系统字段与拟真遮蔽", () => {
  it("alive 不进作者变量区/quickStats；缺省 true；系统区展示「存活」/「已死亡」；denied 不泄露真相", () => {
    const template = baitanTemplate();
    (template.character as any).children.mood = "string";
    const world = { time: { clock: shell(480) } };
    const charAlive = baitanCharacter({ alive: shell(true), mood: shell("平静") });
    const charDead = baitanCharacter({ cid: shell("C1"), name: shell("路人"), isPlayer: shell(false), alive: shell(false), mood: shell("沉默") });

    // 1. 全知模式下，死亡角色 card.alive === false，系统区显示「已死亡」
    const omni = buildBaselineStatusView(
      {
        runId: "run-alive-omni",
        world,
        characters: { C0: charAlive, C1: charDead },
        status: { playerCid: "C0", denied: ["characters.C1.alive"] },
      },
      STATUS_MODE.OMNISCIENT,
      template,
    );
    const omniC0 = omni.characters.find((c) => c.cid === "C0")!;
    const omniC1 = omni.characters.find((c) => c.cid === "C1")!;
    assert.equal(omniC0.alive, true);
    assert.equal(omniC1.alive, false);
    assert.equal(omniC0.systemDetails.find((d) => d.key === "alive")?.display, "存活");
    assert.equal(omniC1.systemDetails.find((d) => d.key === "alive")?.display, "已死亡");
    assert.equal(omniC1.systemDetails.find((d) => d.key === "alive")?.denied, false);
    assert.equal(
      omniC1.customBlocks.some((b) => b.title === "alive" || (b.kind === "kpi" && b.items.some((i) => i.key === "alive"))),
      false,
    );

    // 2. 拟真模式下，C1.alive 被 denied 时 card.alive 保持 true（不泄露死亡真相），systemDetails 按常规 denied 标记
    const real = buildBaselineStatusView(
      {
        runId: "run-alive-real",
        world,
        characters: { C0: charAlive, C1: charDead },
        status: { playerCid: "C0", denied: ["characters.C1.alive"] },
      },
      STATUS_MODE.REALISTIC,
      template,
    );
    const realC1 = real.characters.find((c) => c.cid === "C1")!;
    assert.equal(realC1.alive, true, "拟真被 denied 时卡片不泄露死亡态");
    const aliveDetail = realC1.systemDetails.find((d) => d.key === "alive");
    assert.ok(aliveDetail);
    assert.equal(aliveDetail!.denied, true);
    assert.equal(aliveDetail!.path, "characters.C1.alive");

    // 3. 缺省无 alive 字段时默认 true，且系统区无冗余状态行；无模板回退也不进作者变量区
    const noAliveChar = baitanCharacter({ mood: shell("警觉") });
    const fallback = buildBaselineStatusView(
      {
        runId: "run-alive-default",
        world,
        characters: { C0: noAliveChar, C1: charDead },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    assert.equal(fallback.characters.find((c) => c.cid === "C0")!.alive, true);
    assert.equal(fallback.characters.find((c) => c.cid === "C0")!.systemDetails.find((d) => d.key === "alive"), undefined);
    assert.equal(fallback.characters.find((c) => c.cid === "C1")!.alive, false);
    assert.equal(
      fallback.characters.find((c) => c.cid === "C1")!.quickStats.some((i) => i.key === "alive"),
      false,
    );
  });
});

describe("status-model：实例行为元槽 ref / active_when 跳过不泄漏", () => {
  it("容器、数组元素与 map 条目上的 ref / active_when 在模板驱动、无模板回退与树投影下均不作业务子变量渲染", () => {
    const template = baitanTemplate();
    (template.character as any).children.profile = { children: { nickname: "string" } };
    (template.character as any).children.attrs = { map: { children: { current: "number" } } };
    (template.types as any).item.children.note = "string";

    const character = baitanCharacter({
      ref: "characters.C1",
      active_when: "true",
      profile: {
        nickname: shell("阿明"),
        ref: "world.places[0]",
        active_when: "level.current >= 1",
      },
      items: [
        {
          name: shell("长剑"),
          note: shell("锋利"),
          ref: "world.catalog.weapons.sword",
          active_when: "true",
        },
      ],
      attrs: {
        ref: "world.base_attrs",
        active_when: "true",
        STR: {
          current: shell(12),
          ref: "world.templates.str",
          active_when: "true",
        },
      },
    });

    // 1. 模板驱动视图
    const templated = baitanView({ characters: { C0: character } }, template).characters[0]! as any;
    const profileBlock = templated.customBlocks.find((b: any) => b.title === "profile");
    assert.deepEqual(profileBlock.items.map((i: any) => i.key), ["nickname"]);
    const itemCard = templated.customBlocks.find((b: any) => b.title === "items").items[0];
    assert.deepEqual(itemCard.fields.map((f: any) => f.label), ["note"]);
    const attrsBlock = templated.customBlocks.find((b: any) => b.title === "attrs");
    assert.deepEqual(attrsBlock.children.map((c: any) => c.title), ["STR"]);
    assert.deepEqual(attrsBlock.children[0].items.map((i: any) => i.key), ["current"]);
    assert.equal(
      templated.customBlocks.some((b: any) => b.title === "ref" || b.title === "active_when"),
      false,
    );

    // 2. 无模板回退视图
    const fallback = buildBaselineStatusView(
      {
        runId: "run-meta-skip-fallback",
        world: { time: { clock: shell(0) }, ref: "x", active_when: "true" },
        characters: { C0: character },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    const fbChar = fallback.characters[0]!;
    const fbProfile = fbChar.customBlocks.find((b: any) => b.title === "profile") as any;
    assert.deepEqual(fbProfile.items.map((i: any) => i.key), ["nickname"]);
    const fbAttrs = fbChar.customBlocks.find((b: any) => b.title === "attrs") as any;
    assert.deepEqual(fbAttrs.node.children.map((c: any) => c.key), ["STR"]);
    assert.deepEqual(fbAttrs.node.children[0].children.map((c: any) => c.key), ["current"]);
    assert.equal(
      fbChar.customBlocks.some((b: any) => b.title === "ref" || b.title === "active_when"),
      false,
    );

    // 3. 完整状态树视图（buildStatusView）
    const treeView = buildStatusView({
      world: { time: { clock: shell(0) }, ref: "x", active_when: "true" },
      characters: { C0: character },
      status: { playerCid: "C0", denied: [] },
      mode: STATUS_MODE.OMNISCIENT,
    });
    const worldKeys = (treeView.roots[0] as any).children.map((n: any) => n.key);
    assert.equal(worldKeys.includes("ref"), false);
    assert.equal(worldKeys.includes("active_when"), false);
    const c0Keys = (treeView.roots[1] as any).children.map((n: any) => n.key);
    assert.equal(c0Keys.includes("ref"), false);
    assert.equal(c0Keys.includes("active_when"), false);
  });
});

describe("status-model：角色 statuses[] 持续状态提取与拟真遮蔽", () => {
  it("statuses 不混入作者变量区或 quickStats（模板与无模板均隔离）", () => {
    const template = baitanTemplate();
    (template.character as any).children.mood = "string";
    const world = { time: { clock: shell(100) } };
    const char = baitanCharacter({
      mood: shell("警惕"),
      statuses: [
        {
          id: shell("burn"),
          name: shell("灼烧"),
          duration_mode: shell("fixed_time"),
          expires_at: shell(115),
        },
      ],
    });

    const templated = buildBaselineStatusView(
      { runId: "r-st-1", world, characters: { C0: char }, status: { playerCid: "C0", denied: [] } },
      STATUS_MODE.REALISTIC,
      template,
    );
    const cTemplated = templated.characters[0]!;
    assert.equal(cTemplated.statuses.length, 1);
    assert.equal(cTemplated.customBlocks.some((b) => b.title === "statuses"), false);
    assert.equal(cTemplated.quickStats.some((q) => q.key === "statuses"), false);

    const fallback = buildBaselineStatusView(
      { runId: "r-st-2", world, characters: { C0: char }, status: { playerCid: "C0", denied: [] } },
      STATUS_MODE.OMNISCIENT,
    );
    const cFallback = fallback.characters[0]!;
    assert.equal(cFallback.statuses.length, 1);
    assert.equal(cFallback.customBlocks.some((b) => b.title === "statuses"), false);
    assert.equal(cFallback.quickStats.some((q) => q.key === "statuses"), false);
  });

  it("extractCharacterStatuses：三种 duration_mode、层数、block_action 与 enabled: false 跳过", () => {
    const charNode = {
      cid: shell("C0"),
      statuses: [
        {
          id: shell("burn"),
          name: shell("灼烧"),
          describe: shell("持续火焰伤害"),
          stacks: shell(3),
          enabled: shell(true),
          duration_mode: shell("fixed_time"),
          expires_at: shell(115),
          block_action: shell(false),
        },
        {
          id: "expired_poison",
          name: "剧毒",
          duration_mode: "fixed_time",
          expires_at: 90,
        },
        {
          id: shell("stun"),
          name: shell("眩晕"),
          describe: shell("无法行动"),
          enabled: shell(true),
          duration_mode: shell("fixed_turns"),
          remaining_turns: shell(2),
          block_action: shell(true),
        },
        {
          id: "bless",
          name: "祝福",
          duration_mode: "indefinite",
        },
        {
          id: "disabled_buff",
          name: "休眠印记",
          enabled: shell(false),
          duration_mode: shell("indefinite"),
        },
      ],
    };

    const statuses = extractCharacterStatuses(charNode, { clock: 100 });
    assert.deepEqual(statuses, [
      {
        id: "burn",
        name: "灼烧",
        describe: "持续火焰伤害",
        stacks: 3,
        durationText: "剩余 15 分",
        blocked: false,
      },
      {
        id: "expired_poison",
        name: "剧毒",
        describe: "",
        stacks: 1,
        durationText: "已到期",
        blocked: false,
      },
      {
        id: "stun",
        name: "眩晕",
        describe: "无法行动",
        stacks: 1,
        durationText: "剩余 2 轮",
        blocked: true,
      },
      {
        id: "bless",
        name: "祝福",
        describe: "",
        stacks: 1,
        durationText: "持续",
        blocked: false,
      },
    ]);

    // clock === 0 也应正常参与 fixed_time 计算
    const atZero = extractCharacterStatuses(
      { statuses: [{ id: "a", name: "甲", duration_mode: "fixed_time", expires_at: 10 }] },
      { clock: 0 },
    );
    assert.equal(atZero[0]?.durationText, "剩余 10 分");
  });

  it("ref 回落 world 状态定义（缺 name/describe 时），且严格尊重 denied 遮蔽", () => {
    const world = {
      time: { clock: shell(50) },
      status_defs: {
        burn: {
          id: shell("burn"),
          name: shell("烈焰灼烧"),
          describe: shell("源自世界定义"),
          duration_mode: shell("fixed_time"),
          block_action: shell(false),
        },
        curse: {
          id: shell("curse"),
          name: shell("隐秘诅咒"),
          describe: shell("世界定义被遮蔽"),
        },
      },
    };
    const charNode = {
      cid: shell("C1"),
      statuses: [
        {
          ref: "world.status_defs.burn",
          expires_at: shell(65),
          stacks: shell(2),
        },
        {
          ref: "world.status_defs.curse",
          duration_mode: shell("indefinite"),
        },
      ],
    };

    const visible = extractCharacterStatuses(charNode, { world });
    assert.equal(visible.length, 2);
    assert.deepEqual(visible[0], {
      id: "burn",
      name: "烈焰灼烧",
      describe: "源自世界定义",
      stacks: 2,
      durationText: "剩余 15 分",
      blocked: false,
    });

    // 若 world.status_defs.curse 或其 name 被 denied，回落不得泄露
    const masked = extractCharacterStatuses(charNode, {
      world,
      deniedPaths: new Set(["world.status_defs.curse.name"]),
    });
    assert.equal(masked.length, 1);
    assert.equal(masked[0]?.id, "burn");
  });

  it("拟真模式下整条/name/末端被 denied 或省略时不泄露任何真相", () => {
    const world = {
      time: { clock: shell(100) },
      status_defs: {
        burn: { name: shell("燃烧"), describe: shell("不能绕过") },
      },
    };
    const charNode = {
      cid: shell("C2"),
      statuses: [
        {
          id: shell("s0"),
          name: shell("整条被遮蔽"),
          duration_mode: shell("indefinite"),
        },
        {
          id: shell("s1"),
          name: shell("名称路径被遮蔽"),
          ref: "world.status_defs.burn",
          duration_mode: shell("indefinite"),
        },
        {
          id: shell("s2"),
          name: { denied: true },
          duration_mode: shell("indefinite"),
        },
        {
          denied: true,
          id: "s3",
          name: "对象本身被标 denied",
        },
        {
          id: "s4_omitted_name",
          duration_mode: "indefinite",
        },
        {
          id: shell("s5_partial"),
          name: shell("可见外伤"),
          describe: shell("私密伤因"),
          stacks: shell(4),
          expires_at: shell(120),
          duration_mode: shell("fixed_time"),
          block_action: shell(true),
        },
      ],
    };

    const deniedPaths = new Set([
      "characters.C2.statuses[0]",
      "characters.C2.statuses[1].name",
      "characters.C2.statuses[5].describe",
      "characters.C2.statuses[5].stacks",
      "characters.C2.statuses[5].expires_at",
      "characters.C2.statuses[5].block_action",
    ]);

    const extracted = extractCharacterStatuses(charNode, { world, deniedPaths });
    assert.deepEqual(extracted, [
      {
        id: "s5_partial",
        name: "可见外伤",
        describe: "",
        stacks: 1,
        durationText: "",
        blocked: false,
      },
    ]);

    // 整条 statuses 数组被 denied 时全部清空
    assert.deepEqual(
      extractCharacterStatuses(charNode, {
        world,
        deniedPaths: new Set(["characters.C2.statuses"]),
      }),
      [],
    );

    // world.time.clock 被 denied 时 fixed_time 不计算剩余分钟
    const clockDeniedView = buildBaselineStatusView(
      {
        runId: "r-clock-denied",
        world,
        characters: {
          C0: baitanCharacter({ cid: shell("C0"), isPlayer: shell(true) }),
          C2: baitanCharacter({
            cid: shell("C2"),
            isPlayer: shell(false),
            statuses: [
              {
                id: shell("burn"),
                name: shell("灼烧"),
                duration_mode: shell("fixed_time"),
                expires_at: shell(125),
              },
            ],
          }),
        },
        status: { playerCid: "C0", denied: ["world.time.clock"] },
      },
      STATUS_MODE.REALISTIC,
    );
    const c2View = clockDeniedView.characters.find((c) => c.cid === "C2")!;
    assert.equal(c2View.statuses[0]?.durationText, "");
  });
});

describe("status-model：次级单位与集群元数据（SYSTEM_CHAR_KEYS 与 denied 守卫）", () => {
  it("unit_tier / unit_count / swarm_multiplier 归入系统区且不泄漏进作者变量区", () => {
    for (const key of ["unit_tier", "unit_count", "swarm_multiplier"]) {
      assert.equal(SYSTEM_CHAR_KEYS.has(key), true, key);
    }
    const world = { time: { clock: shell(480) } };
    const swarm = baitanCharacter({
      cid: shell("C2"),
      name: shell("哥布林小队"),
      isPlayer: shell(false),
      unit_tier: shell("secondary"),
      unit_count: shell(3),
      swarm_multiplier: shell(2.4),
    });
    const omni = buildBaselineStatusView(
      {
        runId: "r-swarm-omni",
        world,
        characters: { C0: baitanCharacter({ cid: shell("C0"), isPlayer: shell(true) }), C2: swarm },
        status: { playerCid: "C0", denied: [] },
      },
      STATUS_MODE.OMNISCIENT,
    );
    const c2Omni = omni.characters.find((c) => c.cid === "C2")!;
    assert.equal(c2Omni.unitTier, "secondary");
    assert.equal(c2Omni.unitCount, 3);
    assert.equal(c2Omni.swarmMultiplier, 2.4);
    assert.equal(
      c2Omni.customBlocks.some(
        (b) =>
          ["unit_tier", "unit_count", "swarm_multiplier"].includes(b.title) ||
          (b.kind === "kpi" &&
            b.items.some((i) => ["unit_tier", "unit_count", "swarm_multiplier"].includes(i.key))),
      ),
      false,
    );
    const details = new Map(c2Omni.systemDetails.map((d) => [d.key, d]));
    assert.equal(details.get("unit_tier")?.display, "次级单位");
    assert.equal(details.get("unit_count")?.display, "3");
    assert.equal(details.get("swarm_multiplier")?.display, "2.4");

    // 拟真模式下三个字段被 denied 时，卡片视图字段不泄密
    const realistic = buildBaselineStatusView(
      {
        runId: "r-swarm-real",
        world,
        characters: { C0: baitanCharacter({ cid: shell("C0"), isPlayer: shell(true) }), C2: swarm },
        status: {
          playerCid: "C0",
          denied: [
            "characters.C2.unit_tier",
            "characters.C2.unit_count",
            "characters.C2.swarm_multiplier",
          ],
        },
      },
      STATUS_MODE.REALISTIC,
    );
    const c2Real = realistic.characters.find((c) => c.cid === "C2")!;
    assert.equal(c2Real.unitTier, "primary");
    assert.equal(c2Real.unitCount, null);
    assert.equal(c2Real.swarmMultiplier, null);
    const realDetails = new Map(c2Real.systemDetails.map((d) => [d.key, d]));
    assert.equal(realDetails.get("unit_tier")?.denied, true);
    assert.equal(realDetails.get("unit_count")?.denied, true);
    assert.equal(realDetails.get("swarm_multiplier")?.denied, true);
  });
});
