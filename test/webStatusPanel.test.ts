/**
 * web/views/status-panel.js 单元测试（unit 层：零 IO）：
 * 侧栏底部视角分段胶囊（默认拟真、无玩家禁用并强制全知、胶囊吸底不随内容滚走）、
 * CRPG 精简侧栏（世界时间条、历法切换、紧凑角色名片、基础资源条）、
 * 角色/世界详情弹窗（完整属性、装备与技能、默认折叠的底层系统区）、
 * denied 模糊与点击揭示（资源条揭示不误开详卡）、换 runId 关闭详卡与回顶、
 * statusbar.json 模板模式、只读契约、视角偏好持久化与模板编辑器。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStatusMode, createStatusPanel, openStatusTemplateEditor } from "../web/views/status-panel.js";
import type { StatusModeStorage } from "../web/views/status-panel.js";
import type { StatusTemplate } from "../web/views/status-model.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖状态面板用到的 DOM 面：classList/open/scrollTop/style/append/remove）
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private read(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  private write(tokens: Set<string>): void {
    this.node.className = [...tokens].join(" ");
  }
  add(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.add(token);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.delete(token);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.read().has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.contains(token);
    if (on) this.add(token);
    else this.remove(token);
    return on;
  }
}

class FakeEl {
  readonly tag: string;
  className = "";
  hidden = false;
  disabled = false;
  open = false;
  title = "";
  scrollTop = 0;
  value = "";
  type = "";
  removed = false;
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((e?: any) => unknown) | null = null;
  private text = "";
  private readonly attrs = new Map<string, string>();
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }
  appendChild(c: FakeEl): FakeEl {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    for (const c of cs) c.parent = this;
    this.children.push(...cs);
  }
  insertBefore(c: FakeEl, ref: FakeEl): FakeEl {
    const index = this.children.indexOf(ref);
    if (index < 0) {
      this.children.push(c);
    } else {
      this.children.splice(index, 0, c);
    }
    c.parent = this;
    return c;
  }
  remove(): void {
    this.removed = true;
    if (this.parent !== null) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
      this.parent = null;
    }
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function findAll(root: FakeEl, className: string): FakeEl[] {
  return walk(root).filter((node) => hasClass(node, className));
}

function findOne(root: FakeEl, className: string): FakeEl {
  const hit = findAll(root, className)[0];
  assert.ok(hit, `未找到 .${className}`);
  return hit;
}

function findByText(root: FakeEl, tag: string, text: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === tag && n.textContent === text);
  assert.ok(hit, `未找到 <${tag}>「${text}」`);
  return hit;
}

function hasClass(node: FakeEl, token: string): boolean {
  return node.classList.contains(token);
}

/** key 卡片（模板部件 status-key 文本命中后取父卡片）。 */
function cardOfKey(root: FakeEl, key: string): FakeEl {
  const keyNode = walk(root).find((n) => hasClass(n, "status-key") && n.textContent === key);
  assert.ok(keyNode, `未找到卡片键「${key}」`);
  assert.ok(keyNode.parent, "卡片键没有父节点");
  return keyNode.parent;
}

/** 内容树（侧栏与底部都是第一个子节点；侧栏最后一个是底部视角滑块）。 */
function treeOf(panel: ReturnType<typeof createStatusPanel>): FakeEl {
  return panel.root.children[0]!;
}

/** 侧栏底部迷你视角滑块栏。 */
function modeFooterOf(panel: ReturnType<typeof createStatusPanel>): FakeEl {
  return findOne(panel.root, "status-mode-footer");
}

/** 侧栏底部视角分段胶囊。 */
function modeSegOf(panel: ReturnType<typeof createStatusPanel>): FakeEl {
  return findOne(panel.root, "status-mode-seg");
}

/** 胶囊内的两枚按钮（拟真 / 全知）。 */
function modeButtonsOf(panel: ReturnType<typeof createStatusPanel>): FakeEl[] {
  return findAll(modeSegOf(panel), "of-segmented__item");
}

/** 按文本取卡片内元素。 */
function elementWithText(root: FakeEl, className: string, text: string): FakeEl {
  const hit = findAll(root, className).find((node) => node.textContent === text);
  assert.ok(hit, `未找到 .${className}「${text}」`);
  return hit;
}

const shell = (value: unknown) => ({ value, tags: [] });

function memoryStorage(): StatusModeStorage & { has(key: string): boolean } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    has: (key: string) => map.has(key),
  };
}

/** 角色模板：8 项 stats + 数组/装备槽/标签/经验（baitan 结构）。 */
function panelTemplate(): Record<string, unknown> {
  const stat = () => ({ children: { max: "number", current: "number", origin: "number" } });
  return {
    world: { children: { actions: { array: { type: "action" } } } },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: "tag_object_list",
        removetags: "string_list",
        stats: {
          children: {
            HP: stat(),
            MP: stat(),
            ATKP: stat(),
            ATKM: stat(),
            DEFP: stat(),
            DEFM: stat(),
            PENP: stat(),
            PENM: stat(),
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
        skills: { array: { type: "skill" } },
        exp: "number",
      },
    },
  };
}

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    runId: "000001",
    world: {
      time: {
        clock: shell(9 * 60 + 30),
        periods: [
          { key: shell("白天"), from: shell(6), to: shell(18) },
          { key: shell("夜晚"), from: shell(18), to: shell(6) },
        ],
      },
      region: shell("北境"),
      weather: shell("雨"),
      actions: [{ id: shell("a1"), name: shell("突进") }],
    },
    characters: {
      C1002: {
        cid: shell("C1002"),
        name: shell("乙"),
        isPlayer: shell(false),
        gender: shell("女"),
        age: shell("20"),
        personality: shell("沉静"),
        appearance: shell(false),
        level: { current: shell(2), upgraded: shell(2) },
        group: shell(1),
        timer: shell(90),
        acted: shell(false),
        action_used: shell(false),
        location: { name: shell("驿站"), level: shell(1) },
        channel: shell(null),
        channel_role: shell(null),
        channel_methods: shell([]),
        attachtags: shell(["vis"]),
        stats: {
          HP: { max: shell(100), current: shell(20), origin: shell(100) },
          MP: { max: shell(50), current: shell(50), origin: shell(50) },
        },
      },
      C1001: {
        cid: shell("C1001"),
        name: shell("甲"),
        isPlayer: shell(true),
        gender: shell("男"),
        age: shell("25"),
        personality: shell("直率"),
        appearance: shell(true),
        level: { current: shell(5), upgraded: shell(3) },
        bonus: shell(4),
        reaction: shell(2),
        omniscience: shell(0),
        group: shell(1),
        timer: shell(null),
        acted: shell(true),
        action_used: shell(false),
        location: { name: shell("大厅"), level: shell(2) },
        channel: shell(7),
        channel_role: shell("principal"),
        channel_methods: shell(["A"]),
        relations: [{ cid: shell("C1002"), name: shell("乙"), impression: shell("信任") }],
        long_term_memory: shell(["记得约定"]),
        tools: [{ name: shell("传讯"), methods: shell(["A", "V"]), list: shell(["C1002"]) }],
        has_tag: shell(["aud"]),
        attachtags: shell(["aud", "vis"]),
        removetags: shell([]),
        exp: shell(0),
        skills: [{ name: shell("剑术"), category: shell("战斗"), describe: shell("斩击"), level: shell(2) }],
        stats: {
          HP: { max: shell(100), current: shell(100), origin: shell(100) },
          MP: { max: shell(50), current: shell(50), origin: shell(50) },
          ATKP: { max: shell(10), current: shell(10), origin: shell(10) },
          DEFP: { max: shell(5), current: shell(5), origin: shell(5) },
        },
      },
    },
    events: [],
    status: {
      playerCid: "C1001",
      denied: ["world.weather"],
    },
    ...overrides,
  };
}

function makePanel(
  state: any,
  extras: {
    getTemplate?: () => StatusTemplate | null;
    getVarsTemplate?: () => unknown;
    mountModal?: (overlay: any) => void;
    onEditTemplate?: () => void;
    zone?: string;
  } = {},
) {
  const storage = memoryStorage();
  const mode = createStatusMode({ storage });
  const mounted: FakeEl[] = [];
  const panel = createStatusPanel({
    el: fakeEl,
    getState: () => state,
    mode,
    getVarsTemplate:
      extras.getVarsTemplate !== undefined ? extras.getVarsTemplate : () => panelTemplate(),
    mountModal:
      extras.mountModal !== undefined ? extras.mountModal : (overlay: any) => void mounted.push(overlay),
    ...(extras.getTemplate !== undefined ? { getTemplate: extras.getTemplate } : {}),
    ...(extras.onEditTemplate !== undefined ? { onEditTemplate: extras.onEditTemplate } : {}),
    ...(extras.zone !== undefined ? { zone: extras.zone } : {}),
  });
  return { panel, mode, storage, mounted };
}

/** 打开角色详卡（第一张卡片是主控）并返回弹窗浮层。 */
function openPlayerSheet(panel: ReturnType<typeof createStatusPanel>, mounted: FakeEl[], index = 0): FakeEl {
  findAll(panel.root, "sb-roster-card")[index]!.onclick!();
  const overlay = mounted[mounted.length - 1];
  assert.ok(overlay, "详情弹窗应经 mountModal 挂载");
  return overlay;
}

describe("状态面板：底部分段胶囊与冻结契约", () => {
  it("默认拟真：两枚按钮、白色滑块序号 0、提示隐藏", () => {
    const { panel } = makePanel(makeState());
    const seg = modeSegOf(panel);
    assert.equal(seg.getAttribute("role"), "radiogroup");
    assert.equal(seg.getAttribute("aria-label"), "切换拟真与全知视角");
    assert.equal(hasClass(seg, "of-segmented"), true);
    assert.equal(hasClass(seg, "of-segmented--sm"), true);
    assert.equal(seg.style["--seg-count"], "2");
    assert.equal(seg.style["--seg-index"], "0");
    const thumb = seg.children[0]!;
    assert.equal(thumb.tag, "span");
    assert.equal(hasClass(thumb, "of-segmented__thumb"), true);
    assert.equal(thumb.getAttribute("aria-hidden"), "true");

    const buttons = modeButtonsOf(panel);
    assert.deepEqual(
      buttons.map((node) => node.textContent),
      ["拟真", "全知"],
    );
    const [realistic, omniscient] = buttons as [FakeEl, FakeEl];
    assert.equal(hasClass(realistic, "is-active"), true);
    assert.equal(hasClass(realistic, "active"), true);
    assert.equal(realistic.getAttribute("aria-checked"), "true");
    assert.equal(realistic.getAttribute("aria-pressed"), "true");
    assert.equal(realistic.disabled, false);
    assert.equal(hasClass(omniscient, "is-active"), false);
    assert.equal(omniscient.getAttribute("aria-checked"), "false");
    assert.equal(findOne(panel.root, "status-hint").hidden, true);
  });

  it("无玩家角色：拟真禁用、滑块停在全知并显示提示", () => {
    const { panel } = makePanel(makeState({ status: null }));
    const [realistic, omniscient] = modeButtonsOf(panel) as [FakeEl, FakeEl];
    assert.equal(realistic.disabled, true);
    assert.equal(realistic.getAttribute("aria-disabled"), "true");
    assert.equal(hasClass(realistic, "is-active"), false);
    assert.equal(hasClass(omniscient, "is-active"), true);
    assert.equal(modeSegOf(panel).style["--seg-index"], "1");
    const hint = findOne(panel.root, "status-hint");
    assert.equal(hint.hidden, false);
    assert.equal(hint.textContent, "无玩家角色，已切换全知");
  });

  it("点击全知/拟真按钮切换并同步滑块序号与模式", () => {
    const { panel, mode } = makePanel(makeState());
    const [realistic, omniscient] = modeButtonsOf(panel) as [FakeEl, FakeEl];
    omniscient.onclick!();
    assert.equal(mode.get(), "omniscient");
    assert.equal(modeSegOf(panel).style["--seg-index"], "1");
    assert.equal(hasClass(omniscient, "is-active"), true);
    assert.equal(findOne(panel.root, "status-hint").hidden, true);

    realistic.onclick!();
    assert.equal(mode.get(), "realistic");
    assert.equal(modeSegOf(panel).style["--seg-index"], "0");
    assert.equal(hasClass(realistic, "is-active"), true);
  });

  it("拟真不可用时点击拟真被抹平：滑块回正到全知", () => {
    const { panel, mode } = makePanel(makeState({ status: null }));
    const [realistic] = modeButtonsOf(panel) as [FakeEl, FakeEl];
    realistic.onclick!();
    assert.equal(mode.get(), "realistic", "偏好仍保持原值，未被不可用视角改写");
    assert.equal(modeSegOf(panel).style["--seg-index"], "1");
    assert.equal(hasClass(realistic, "active"), false);
  });

  it("根结构：status-tree 在前、.status-mode-footer 吸底在最后且带 status-toolbar 类", () => {
    const { panel } = makePanel(makeState());
    assert.equal(panel.root.children[0]!.className, "status-tree");
    assert.equal(panel.root.children[panel.root.children.length - 1], modeFooterOf(panel));
    assert.equal(hasClass(modeFooterOf(panel), "status-toolbar"), true);
    assert.equal(modeFooterOf(panel).style.justifyContent, "flex-end");
  });

  it("模板部件惰性插入后滑块仍在最底部", () => {
    const { panel } = makePanel(makeState(), {
      getTemplate: () => ({ zones: { side: [{ part: "text", text: "模板文本" }], bottom: [] } }),
    });
    const footer = modeFooterOf(panel);
    const parts = findOne(panel.root, "status-parts");
    assert.equal(panel.root.children.indexOf(parts), 1, "部件容器位于树与滑块之间");
    assert.equal(panel.root.children[panel.root.children.length - 1], footer, "滑块仍是最后一个子节点");
    assert.equal(panel.root.children.indexOf(footer), panel.root.children.length - 1);
  });

  it("游玩页不再渲染「模板」按钮与「兜底」来源徽章（即使注入 onEditTemplate）", () => {
    let calls = 0;
    const { panel } = makePanel(makeState(), {
      onEditTemplate: () => {
        calls += 1;
      },
    });
    assert.equal(
      walk(panel.root).some((node) => node.tag === "button" && node.textContent === "模板"),
      false,
    );
    assert.equal(
      walk(panel.root).some((node) => hasClass(node, "status-source-badge")),
      false,
    );
    assert.equal(
      walk(panel.root).some((node) => node.textContent === "兜底"),
      false,
    );
    assert.equal(calls, 0);
  });

  it("bottom zone 不渲染视角滑块，根节点只有内容树", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    const panel = createStatusPanel({ el: fakeEl, getState: () => makeState(), mode, zone: "bottom" });
    assert.equal(panel.root.children.length, 1);
    assert.equal(panel.root.children[0]!.className, "status-tree");
    assert.equal(findAll(panel.root, "status-mode-footer").length, 0);
  });
});

describe("状态面板：CRPG 精简侧栏", () => {
  it("世界时间条：单行时钟 + 时段徽章 + 详情入口，不堆世界作者变量", () => {
    const { panel } = makePanel(makeState());
    const bar = findOne(panel.root, "sb-world-bar");
    assert.equal(bar.tag, "button");
    assert.equal(bar.type, "button");
    assert.equal(findOne(bar, "sb-clock").textContent, "第 1 天 09:30");
    assert.equal(findOne(bar, "sb-period-badge").textContent, "白天");
    assert.equal(findOne(bar, "sb-world-detail-hint").textContent, "详情");
    assert.equal(findAll(bar, "sb-calendar-switch").length, 0, "单历法不出切换控件");
    assert.equal(treeOf(panel).textContent.includes("突进"), false, "世界条不直接堆 actions");
  });

  it("紧凑角色名片：主控置顶、姓名/Lv/地点名（不写楼层）/主控与通话微标", () => {
    const { panel } = makePanel(makeState());
    const roster = findOne(panel.root, "sb-roster");
    const cards = findAll(roster, "sb-roster-card");
    assert.equal(cards.length, 2);
    assert.equal(hasClass(cards[0]!, "is-player"), true);
    assert.equal(findOne(cards[0]!, "sb-name").textContent, "甲");
    assert.equal(findOne(cards[0]!, "sb-level").textContent, "Lv.5");
    assert.equal(findOne(cards[0]!, "sb-loc-pill").textContent, "大厅");
    assert.equal(findOne(cards[0]!, "sb-player-badge").textContent, "主控");
    assert.deepEqual(
      findAll(cards[0]!, "sb-channel-chip").map((node) => node.textContent),
      ["通话中 · 主控方"],
    );
    assert.equal(findAll(cards[0]!, "sb-bonus-dot").length, 1, "余点/待兑现给金色提示点");
    assert.equal(findAll(cards[1]!, "sb-channel-chip").length, 0, "无频道不显示通话微标");
    assert.equal(findAll(cards[0]!, "sb-card-hint")[0]!.textContent, "点击查看完整角色");
    assert.equal(panel.root.textContent.includes("楼层"), false, "地点只叫层级");
  });

  it("基础资源条：HP/MP 轨道与数值；低血带 is-low", () => {
    const { panel } = makePanel(makeState());
    const cards = findAll(panel.root, "sb-roster-card");
    const playerBars = findAll(cards[0]!, "of-resource-bar");
    assert.deepEqual(
      playerBars.map((bar) => bar.className.split(" ")[1]),
      ["of-resource-bar--hp", "of-resource-bar--mp"],
    );
    assert.equal(findOne(playerBars[0]!, "of-resource-bar__value").textContent, "100 / 100");
    assert.equal(findOne(playerBars[1]!, "of-resource-bar__value").textContent, "50 / 50");
    assert.equal(findOne(playerBars[0]!, "of-resource-bar__fill").style.width, "100%");
    assert.equal(hasClass(playerBars[0]!, "is-low"), false);

    const npcBars = findAll(cards[1]!, "of-resource-bar");
    assert.equal(findOne(npcBars[0]!, "of-resource-bar__value").textContent, "20 / 100");
    assert.equal(findOne(npcBars[0]!, "of-resource-bar__fill").style.width, "20%");
    assert.equal(hasClass(npcBars[0]!, "is-low"), true);
  });

  it("无资源条时用 quickStats 精简数值行兜底", () => {
    const state = {
      runId: "000001",
      world: { time: { clock: shell(9 * 60) } },
      characters: {
        C1: {
          name: shell("甲"),
          isPlayer: shell(true),
          stamina: shell(42),
          mood: shell("冷静"),
          rank: shell("斥候"),
        },
      },
      events: [],
      status: { playerCid: "C1", denied: [] },
    };
    const { panel } = makePanel(state, { getVarsTemplate: () => null });
    const card = findOne(panel.root, "sb-roster-card");
    const quick = findOne(card, "sb-quick-stats");
    assert.deepEqual(
      findAll(quick, "sb-quick-label").map((node) => node.textContent),
      ["stamina", "mood", "rank"],
    );
    assert.deepEqual(
      findAll(quick, "sb-quick-value").map((node) => node.textContent),
      ["42", "冷静", "斥候"],
    );
  });

  it("资源条 denied：模糊可点击揭示，且不误开详卡", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: ["characters.C1001.stats.HP.current"] },
    });
    const { panel, mounted } = makePanel(state);
    const player = findAll(panel.root, "sb-roster-card")[0]!;
    const bar = findAll(player, "of-resource-bar")[0]!;
    assert.equal(hasClass(bar, "status-denied"), true);
    const before = mounted.length;
    bar.onclick!();
    assert.equal(hasClass(bar, "status-revealed"), true);
    assert.equal(mounted.length, before, "资源条揭示不应打开详情弹窗");
  });
});

// ---------------------------------------------------------------------------
// 多历法切换：世界条微按钮 + 详卡分段按钮
// ---------------------------------------------------------------------------

/** 两套历法：安历（T[] 分量）+ 公约历（format 文本）。 */
function twoCalendars(): unknown[] {
  return [
    {
      name: shell("安历"),
      T: [
        { name: shell("年"), value: shell(-12) },
        { name: shell("月"), value: shell(3) },
        { name: shell("日"), value: shell(5) },
      ],
    },
    { name: shell("公约历"), format: shell("公约 3021 年") },
  ];
}

function calendarState(calendars: unknown[], denied: string[] = []): any {
  const base = makeState();
  return {
    ...base,
    world: { ...base.world, time: { clock: shell(600) }, calendars },
    status: { playerCid: "C1001", denied },
  };
}

/** 点击事件桩：记录是否阻止冒泡（避免误开详卡）。 */
function clickEvent() {
  const state = { stopped: false, prevented: false };
  const event = {
    stopPropagation: () => {
      state.stopped = true;
    },
    preventDefault: () => {
      state.prevented = true;
    },
  };
  return { event, state };
}

describe("状态面板：多历法切换", () => {
  it("单历法：不渲染切换器；详卡展示分量明细与绝对时钟", () => {
    const { panel, mounted } = makePanel(calendarState([twoCalendars()[0]]));
    assert.equal(findAll(panel.root, "sb-calendar-switch").length, 0);
    assert.equal(findOne(panel.root, "sb-clock").textContent, "-12年3月5日");

    findOne(panel.root, "sb-world-bar").onclick!();
    const overlay = mounted[mounted.length - 1]!;
    assert.equal(findAll(overlay, "sb-calendar-tabs").length, 0, "单历法不出分段按钮组");
    assert.deepEqual(
      findAll(overlay, "sb-calendar-field-name").map((node) => node.textContent),
      ["年", "月", "日"],
    );
    assert.deepEqual(
      findAll(overlay, "sb-calendar-field-value").map((node) => node.textContent),
      ["-12", "3", "5"],
    );
    assert.equal(findOne(overlay, "sb-clock-absolute").textContent, "绝对时钟：600 分钟");
  });

  it("多可见历法：时间条微按钮循环切换且不打开详卡", () => {
    const { panel, mounted } = makePanel(calendarState(twoCalendars()));
    const bar = findOne(panel.root, "sb-world-bar");
    assert.equal(findOne(bar, "sb-clock").textContent, "-12年3月5日");
    const control = findOne(bar, "sb-calendar-switch");
    assert.equal(control.textContent, "安历");
    assert.equal(control.getAttribute("role"), "button");

    const before = mounted.length;
    const first = clickEvent();
    control.onclick!(first.event);
    assert.equal(first.state.stopped, true, "切换历法阻止冒泡，避免打开详卡");
    assert.equal(mounted.length, before, "切换历法不打开详情弹窗");
    assert.equal(findOne(panel.root, "sb-clock").textContent, "公约 3021 年");
    assert.equal(findOne(panel.root, "sb-calendar-switch").textContent, "公约历");

    findOne(panel.root, "sb-calendar-switch").onclick!(clickEvent().event);
    assert.equal(findOne(panel.root, "sb-clock").textContent, "-12年3月5日", "循环回到第一套");
  });

  it("详卡分段按钮组实时切换详卡与侧栏展示的历法", () => {
    const { panel, mounted } = makePanel(calendarState(twoCalendars()));
    findOne(panel.root, "sb-world-bar").onclick!();
    const overlay = mounted[mounted.length - 1]!;
    const tabs = findAll(overlay, "sb-calendar-tab");
    assert.deepEqual(
      tabs.map((tab) => tab.textContent),
      ["安历", "公约历"],
    );
    assert.equal(hasClass(tabs[0]!, "is-active"), true);
    assert.equal(tabs[0]!.getAttribute("aria-selected"), "true");

    tabs[1]!.onclick!(clickEvent().event);
    assert.equal(findOne(overlay, "sb-world-clock").textContent, "公约 3021 年");
    assert.equal(hasClass(findAll(overlay, "sb-calendar-tab")[1]!, "is-active"), true);
    assert.equal(findOne(panel.root, "sb-clock").textContent, "公约 3021 年", "侧栏同步切换");
    assert.equal(findAll(overlay, "sb-calendar-field").length, 0, "该历法无 T[] 分量则不出明细");
  });

  it("换 runId 重置选中历法", () => {
    const state = calendarState(twoCalendars());
    const { panel } = makePanel(state);
    findOne(panel.root, "sb-calendar-switch").onclick!(clickEvent().event);
    assert.equal(findOne(panel.root, "sb-clock").textContent, "公约 3021 年");
    state.runId = "000002";
    panel.render();
    assert.equal(findOne(panel.root, "sb-clock").textContent, "-12年3月5日");
  });

  it("全知切回拟真：所选历法被 denied 时自动回落第一套可见历法", () => {
    const state = calendarState(twoCalendars(), ["world.calendars[1]"]);
    const { panel } = makePanel(state);
    assert.equal(findAll(panel.root, "sb-calendar-switch").length, 0, "拟真下只剩一套可见历法");

    modeButtonsOf(panel)[1]!.onclick!();
    assert.equal(findAll(panel.root, "sb-calendar-switch").length, 1);
    findOne(panel.root, "sb-calendar-switch").onclick!(clickEvent().event);
    assert.equal(findOne(panel.root, "sb-clock").textContent, "公约 3021 年");

    modeButtonsOf(panel)[0]!.onclick!();
    assert.equal(findOne(panel.root, "sb-clock").textContent, "-12年3月5日", "自动回落可见历法");
    assert.equal(findAll(panel.root, "sb-calendar-switch").length, 0);
  });
});

describe("状态面板：完整详情弹窗", () => {
  it("点击角色名片打开 .sb-sheet-modal，展示全部 6 项属性与默认折叠的系统区", () => {
    const { panel, mounted } = makePanel(makeState());
    const overlay = openPlayerSheet(panel, mounted);
    assert.equal(findAll(overlay, "sb-sheet-modal").length, 1);
    const sheet = findOne(overlay, "sb-sheet");
    assert.equal(findOne(sheet, "sb-sheet-name").textContent, "甲");
    assert.equal(findOne(sheet, "sb-sheet-avatar").textContent, "甲");
    assert.match(findOne(sheet, "sb-sheet-meta").textContent, /Lv\.5/);
    assert.match(findOne(sheet, "sb-sheet-meta").textContent, /余点 4/);
    assert.match(findOne(sheet, "sb-sheet-meta").textContent, /经验 0/);
    assert.match(findOne(sheet, "sb-sheet-loc").textContent, /大厅/);
    assert.match(findOne(sheet, "sb-sheet-loc").textContent, /层级 2/);
    assert.equal(sheet.textContent.includes("楼层"), false);

    const statsGrid = findOne(sheet, "sb-kpi-grid");
    assert.deepEqual(
      findAll(statsGrid, "sb-kpi-label").map((node) => node.textContent),
      ["ATKP", "ATKM", "DEFP", "DEFM", "PENP", "PENM"],
    );
    assert.deepEqual(
      findAll(statsGrid, "sb-kpi-value").map((node) => node.textContent),
      ["10", "—", "5", "—", "—", "—"],
    );

    const system = findOne(sheet, "sb-system-section");
    assert.equal(system.tag, "details");
    assert.equal(system.open, false, "底层系统区默认收起");
    const systemKeys = findAll(system, "sb-row-name").map((node) => node.textContent);
    for (const label of ["CID", "持有标签", "附加标签", "移除标签", "计时器", "组", "行动", "动作", "反应", "全知"]) {
      assert.ok(systemKeys.includes(label), `系统区缺少 ${label}`);
    }
    assert.ok(findAll(sheet, "sb-item-card").length > 0, "装备/技能卡片可增殖");
  });

  it("点击世界时间条打开世界详情：完整时钟、时段表与作者变量", () => {
    const { panel, mounted } = makePanel(makeState());
    findOne(panel.root, "sb-world-bar").onclick!();
    const overlay = mounted[mounted.length - 1]!;
    assert.equal(findAll(overlay, "sb-sheet-modal").length, 1);
    assert.equal(findOne(overlay, "sb-world-clock").textContent, "第 1 天 09:30");
    assert.deepEqual(
      findAll(overlay, "sb-period-key").map((node) => node.textContent),
      ["白天", "夜晚"],
    );
    const titles = findAll(overlay, "sb-section-title").map((node) => node.textContent);
    assert.ok(titles.includes("actions"), "世界作者变量 actions 在详情中");
    assert.ok(findOne(overlay, "sb-custom-sections").textContent.includes("突进"));
  });

  it("换 runId 自动关闭详卡；同 run 重渲保持打开并保留揭示", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: ["characters.C1001.stats.HP.current"] },
    });
    const { panel, mounted } = makePanel(state);
    const overlay = openPlayerSheet(panel, mounted);
    const deniedBar = findAll(overlay, "of-resource-bar")[0]!;
    assert.equal(hasClass(deniedBar, "status-denied"), true);
    deniedBar.onclick!();
    assert.equal(hasClass(deniedBar, "status-revealed"), true);

    panel.render();
    assert.equal(overlay.removed, false, "同 run 重渲不关闭详卡");
    assert.equal(
      hasClass(findAll(overlay, "of-resource-bar")[0]!, "status-revealed"),
      true,
      "揭示状态跨重渲保留",
    );

    state.runId = "000002";
    panel.render();
    assert.equal(overlay.removed, true, "换 run 自动关闭详卡");
  });

  it("视角切换同步重渲详卡：切全知解除 denied", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: ["characters.C1001.stats.HP.current"] },
    });
    const { panel, mounted } = makePanel(state);
    const overlay = openPlayerSheet(panel, mounted);
    assert.equal(findAll(overlay, "status-denied").length > 0, true);

    modeButtonsOf(panel)[1]!.onclick!();
    assert.equal(findAll(overlay, "status-denied").length, 0, "切全知后详卡即时清晰");

    modeButtonsOf(panel)[0]!.onclick!();
    assert.equal(findAll(overlay, "status-denied").length > 0, true, "切回拟真恢复模糊");
  });

  it("世界时钟被 denied：时钟文本模糊，点击揭示", () => {
    const state = makeState({ status: { playerCid: "C1001", denied: ["world.time.clock"] } });
    const { panel } = makePanel(state);
    const clock = findOne(panel.root, "sb-clock");
    assert.equal(hasClass(clock, "status-denied"), true);
    assert.equal(clock.textContent, "第 1 天 09:30", "文本仍在，仅视觉遮蔽");
    clock.onclick!();
    assert.equal(hasClass(findOne(panel.root, "sb-clock"), "status-revealed"), true);
  });

  it("换 runId 清空揭示记忆并回顶；树节点保持同一实例", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: ["characters.C1001.stats.HP.current"] },
    });
    const { panel } = makePanel(state);
    const tree = treeOf(panel);
    tree.scrollTop = 42;
    const bar = findAll(panel.root, "of-resource-bar")[0]!;
    bar.onclick!();
    assert.equal(hasClass(bar, "status-revealed"), true);

    panel.render();
    assert.equal(treeOf(panel), tree, "树节点保持同一实例");
    assert.equal(tree.scrollTop, 42, "同 run 保持滚动位置");

    state.runId = "000002";
    panel.render();
    assert.equal(tree.scrollTop, 0, "换 run 回顶");
    const next = findAll(panel.root, "of-resource-bar")[0]!;
    assert.equal(hasClass(next, "status-revealed"), false);
    assert.equal(hasClass(next, "status-denied"), true);
  });

  it("无会话 runId=null → 占位；store 就绪后重渲出世界条与角色名片", () => {
    const state: any = { runId: null, world: null, characters: {}, status: null, events: [] };
    const { panel } = makePanel(state);
    assert.match(treeOf(panel).textContent, /数据未到/);
    assert.equal(findAll(panel.root, "sb-world-bar").length, 0);

    state.runId = "000003";
    state.world = makeState().world;
    state.characters = makeState().characters;
    state.status = { playerCid: "C1001", denied: [] };
    panel.render();
    assert.equal(treeOf(panel).textContent.includes("数据未到"), false);
    assert.equal(findAll(panel.root, "sb-world-bar").length, 1);
    assert.equal(findAll(panel.root, "sb-roster-card").length, 2);
  });
});

describe("状态面板：statusbar.json 模板模式", () => {
  it("side 有模板部件：渲染部件、隐藏并清空基线树", () => {
    const tpl: StatusTemplate = { zones: { side: [{ part: "text", text: "模板文本" }], bottom: [] } };
    const { panel } = makePanel(makeState(), { getTemplate: () => tpl });
    assert.ok(walk(panel.root).some((node) => node.tag === "p" && node.textContent === "模板文本"));
    assert.equal(treeOf(panel).style.display, "none");
    assert.equal(findAll(treeOf(panel), "sb-world-bar").length, 0, "模板模式不渲染基线名片");
    assert.equal(panel.root.children.length, 3, "树 + 部件容器 + 底部视角滑块");
    assert.equal(panel.root.children[1], findAll(panel.root, "status-parts")[0]);
    assert.equal(panel.root.children[2], modeFooterOf(panel));
  });

  it("side 空模板：回退 CRPG 精简侧栏", () => {
    const { panel } = makePanel(makeState(), {
      getTemplate: () => ({ zones: { side: [], bottom: [] } }),
    });
    assert.equal(treeOf(panel).style.display, "");
    assert.equal(findAll(panel.root, "sb-world-bar").length, 1);
    assert.equal(panel.root.children.length, 2, "空模板不创建部件容器（树 + 视角滑块）");
  });

  it("bottom 有部件：只显示部件；无模板：整区隐藏", () => {
    const filled = makePanel(makeState(), {
      zone: "bottom",
      getTemplate: () => ({ zones: { side: [], bottom: [{ part: "text", text: "底部文本" }] } }),
    });
    assert.equal(filled.panel.root.style.display, "");
    assert.ok(walk(filled.panel.root).some((node) => node.tag === "p" && node.textContent === "底部文本"));
    assert.equal(filled.panel.root.children[0]!.style.display, "none", "底部不显示基线树");

    const empty = makePanel(makeState(), {
      zone: "bottom",
      getTemplate: () => ({ zones: { side: [], bottom: [] } }),
    });
    assert.equal(empty.panel.root.style.display, "none");
  });

  it("模板部件全部被 condition 过滤：side 显示空提示、bottom 隐藏", () => {
    const state = makeState();
    (state.world as any).region = shell("");
    const hidden = makePanel(state, {
      getTemplate: () => ({ zones: { side: [{ part: "text", text: "隐藏", condition: "world.region" }] } }),
    });
    assert.ok(walk(hidden.panel.root).some((node) => node.textContent === "（模板未产生可见部件）"));
    assert.equal(treeOf(hidden.panel).style.display, "none");

    const bottom = makePanel(state, {
      zone: "bottom",
      getTemplate: () => ({ zones: { bottom: [{ part: "text", text: "隐藏", condition: "world.region" }] } }),
    });
    assert.equal(bottom.panel.root.style.display, "none");
  });

  it("progress：宽度按 min/max 计算并钳在 0-100", () => {
    const state = makeState();
    const world = state.world as Record<string, any>;
    world.region = shell(150);
    const { panel } = makePanel(state, {
      getTemplate: () => ({ zones: { side: [{ part: "progress", bind: "world.region" }] } }),
    });
    const width = () => {
      const fill = walk(panel.root).find((node) => hasClass(node, "status-progress-fill"));
      assert.ok(fill, "未找到进度条填充");
      return fill!.style.width;
    };
    assert.equal(width(), "100%", "超过 max 钳到 100%");
    world.region = shell(-20);
    panel.render();
    assert.equal(width(), "0%", "低于 min 钳到 0%");

    world.region = shell(35);
    const ranged = makePanel(state, {
      getTemplate: () => ({
        zones: { side: [{ part: "progress", bind: "world.region", min: 10, max: 60 }] },
      }),
    });
    ranged.panel.render();
    const fill = walk(ranged.panel.root).find((node) => hasClass(node, "status-progress-fill"));
    assert.equal(fill!.style.width, "50%", "(35-10)/(60-10)");
  });

  it("模板 denied 部件带 status-denied，点击揭示且重渲保留", () => {
    const { panel } = makePanel(makeState(), {
      getTemplate: () => ({ zones: { side: [{ part: "card", bind: "world.weather" }] } }),
    });
    const card = cardOfKey(panel.root, "weather");
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), false);

    card.onclick!();
    assert.equal(hasClass(card, "status-revealed"), true);
    panel.render();
    assert.equal(hasClass(cardOfKey(panel.root, "weather"), "status-revealed"), true, "同 run 重渲保留揭示");

    cardOfKey(panel.root, "weather").onclick!();
    assert.equal(hasClass(cardOfKey(panel.root, "weather"), "status-revealed"), false);
  });
});

describe("状态面板：只读与视角偏好持久化", () => {
  it("不暴露命令端口", () => {
    const { panel } = makePanel(makeState());
    for (const key of ["send", "sendCommand", "sendCmd", "command", "snapshot", "socket"]) {
      assert.equal(key in panel, false, `面板不应暴露 ${key}`);
    }
  });

  it("视角偏好写 localStorage（key = ofair.statusMode），新实例读取；非法值忽略", () => {
    const storage = memoryStorage();
    const mode = createStatusMode({ storage });
    assert.equal(mode.get(), "realistic");
    mode.set("omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
    assert.equal(createStatusMode({ storage }).get(), "omniscient");

    mode.set("bogus");
    assert.equal(mode.get(), "omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
  });

  it("subscribe 退订后不再被通知", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    let calls = 0;
    const unsubscribe = mode.subscribe(() => {
      calls += 1;
    });
    mode.set("omniscient");
    assert.equal(calls, 1);
    unsubscribe();
    mode.set("realistic");
    assert.equal(calls, 1);
  });
});

describe("状态栏模板编辑器", () => {
  it("本地 JSON 解析失败：错误行提示且不发请求", () => {
    let calls = 0;
    const overlay = openStatusTemplateEditor({
      el: fakeEl,
      api: async () => {
        calls += 1;
        return { zones: {} };
      },
      getTemplate: () => null,
      mountModal: () => {},
    });
    const textarea = walk(overlay).find((node) => node.tag === "textarea");
    assert.ok(textarea, "编辑器应有 textarea");
    textarea!.value = "{not json";
    findByText(overlay, "button", "保存").onclick!();
    assert.equal(calls, 0);
    const error = walk(overlay).find((node) => hasClass(node, "line-error"));
    assert.ok(error, "编辑器应有错误行");
    assert.match(error!.textContent, /JSON 解析失败/);
  });

  it("保存成功：PUT {zones} → onSaved(data.zones) 并关闭", async () => {
    const requests: Array<{ path: string; method?: string | undefined; body?: unknown }> = [];
    let saved: unknown = null;
    let closed = 0;
    const overlay = openStatusTemplateEditor({
      el: fakeEl,
      api: async (path, method, body) => {
        requests.push({ path, method, body });
        return { zones: { side: [{ part: "text", text: "新" }], bottom: [] } };
      },
      getTemplate: () => null,
      mountModal: () => {},
      trackModal: () => () => {
        closed += 1;
      },
      onSaved: (zones) => {
        saved = zones;
      },
    });
    const textarea = walk(overlay).find((node) => node.tag === "textarea");
    assert.ok(textarea);
    textarea!.value = JSON.stringify({ zones: { side: [{ part: "text", text: "新" }], bottom: [] } });
    await findByText(overlay, "button", "保存").onclick!();
    assert.deepEqual(requests[0], {
      path: "/api/statusbar",
      method: "PUT",
      body: { zones: { side: [{ part: "text", text: "新" }], bottom: [] } },
    });
    assert.deepEqual(saved, { side: [{ part: "text", text: "新" }], bottom: [] });
    assert.equal(closed, 1);
  });

  it("使用原生 <dialog closedby=\"any\"> 与无障碍标签，close 事件触发跟踪关闭", () => {
    const listeners = new Map<string, Set<() => void>>();
    let closed = 0;
    let showModalCalls = 0;
    const overlay = openStatusTemplateEditor({
      el: (tag, className, text) => {
        const node = fakeEl(tag, className, text) as FakeEl & {
          isConnected?: boolean;
          showModal?: () => void;
          close?: () => void;
          addEventListener?: (type: string, cb: () => void) => void;
          removeEventListener?: (type: string, cb: () => void) => void;
        };
        if (tag === "dialog") {
          node.isConnected = false;
          node.showModal = () => {
            showModalCalls += 1;
            node.open = true;
          };
          node.close = () => {
            node.open = false;
            for (const cb of [...(listeners.get("close") ?? [])]) cb();
          };
          node.addEventListener = (type, cb) => {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(cb);
          };
          node.removeEventListener = (type, cb) => {
            listeners.get(type)?.delete(cb);
          };
        }
        return node;
      },
      api: async () => ({ zones: { side: [], bottom: [] } }),
      getTemplate: () => null,
      mountModal: (node: any) => {
        node.isConnected = true;
      },
      trackModal: () => () => {
        closed += 1;
      },
    });
    assert.equal(overlay.tag, "dialog");
    assert.equal(overlay.getAttribute("closedby"), "any");
    assert.equal(overlay.getAttribute("aria-label"), "编辑状态栏布局");
    assert.equal(showModalCalls, 1);
    assert.equal(overlay.open, true);

    overlay.close();
    assert.equal(closed, 1);
  });
});

describe("状态面板：角色死亡态渲染与拟真遮蔽", () => {
  it("alive: false 时名片、展开卡与详卡头均带 .is-dead 与「已死亡」微标，系统区显示状态", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: [] },
    });
    (state.characters as any).C1001.alive = shell(true);
    (state.characters as any).C1002.alive = shell(false);

    // 1. side zone：紧凑名片
    const { panel, mounted } = makePanel(state);
    const cards = findAll(panel.root, "sb-roster-card");
    assert.equal(hasClass(cards[0]!, "is-dead"), false);
    assert.equal(findAll(cards[0]!, "sb-dead-badge").length, 0);
    assert.equal(hasClass(cards[1]!, "is-dead"), true);
    assert.equal(findOne(cards[1]!, "sb-dead-badge").textContent, "已死亡");

    // 详卡头 + 系统区
    const npcSheet = openPlayerSheet(panel, mounted, 1);
    const profile = findOne(npcSheet, "sb-sheet-profile");
    assert.equal(hasClass(profile, "is-dead"), true);
    assert.equal(findOne(profile, "sb-dead-badge").textContent, "已死亡");
    const npcSystem = findOne(npcSheet, "sb-system-section");
    const npcAliveRow = findAll(npcSystem, "sb-detail-row").find(
      (row) => findOne(row, "sb-row-name").textContent === "状态",
    );
    assert.ok(npcAliveRow, "系统区应有「状态」行");
    assert.equal(findOne(npcAliveRow!, "sb-row-text").textContent, "已死亡");

    const playerSheet = openPlayerSheet(panel, mounted, 0);
    const playerProfile = findOne(playerSheet, "sb-sheet-profile");
    assert.equal(hasClass(playerProfile, "is-dead"), false);
    assert.equal(findAll(playerProfile, "sb-dead-badge").length, 0);
    const playerSystem = findOne(playerSheet, "sb-system-section");
    const playerAliveRow = findAll(playerSystem, "sb-detail-row").find(
      (row) => findOne(row, "sb-row-name").textContent === "状态",
    );
    assert.equal(findOne(playerAliveRow!, "sb-row-text").textContent, "存活");

    // 2. bottom zone（展开式基线卡）：.sb-char-card 带 .is-dead 与「已死亡」微标
    const bottom = makePanel(state, { zone: "bottom" });
    const charCards = findAll(bottom.panel.root, "sb-char-card");
    assert.equal(hasClass(charCards[0]!, "is-dead"), false);
    assert.equal(hasClass(charCards[1]!, "is-dead"), true);
    assert.equal(findOne(charCards[1]!, "sb-dead-badge").textContent, "已死亡");
  });

  it("拟真模式 alive 被 denied 时卡片不泄露死亡徽标/样式，系统区按常规 denied 模糊展示", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: ["characters.C1002.alive"] },
    });
    (state.characters as any).C1002.alive = shell(false);

    const { panel, mounted } = makePanel(state);
    const npcCard = findAll(panel.root, "sb-roster-card")[1]!;
    assert.equal(hasClass(npcCard, "is-dead"), false);
    assert.equal(findAll(npcCard, "sb-dead-badge").length, 0);

    const npcSheet = openPlayerSheet(panel, mounted, 1);
    const profile = findOne(npcSheet, "sb-sheet-profile");
    assert.equal(hasClass(profile, "is-dead"), false);
    assert.equal(findAll(profile, "sb-dead-badge").length, 0);

    const npcSystem = findOne(npcSheet, "sb-system-section");
    const aliveRow = findAll(npcSystem, "sb-detail-row").find(
      (row) => findOne(row, "sb-row-name").textContent === "状态",
    )!;
    const valEl = findOne(aliveRow, "sb-row-text");
    assert.equal(hasClass(valEl, "status-denied"), true);
    assert.equal(hasClass(valEl, "status-revealed"), false);
    valEl.onclick!();
    assert.equal(hasClass(valEl, "status-revealed"), true);
  });
});

describe("状态面板：持续状态徽章条渲染", () => {
  it("有激活 statuses 时在名片、展开卡与详卡渲染 .sb-statuses / .sb-status-chip，含层数、时长、阻塞态与 tooltip", () => {
    const state = makeState({
      status: { playerCid: "C1001", denied: [] },
    });
    (state.world as any).time = { clock: shell(100) };
    (state.characters as any).C1001.statuses = [
      {
        id: shell("burn"),
        name: shell("灼烧"),
        describe: shell("每轮造成火焰伤害"),
        stacks: shell(3),
        enabled: shell(true),
        duration_mode: shell("fixed_time"),
        expires_at: shell(115),
        block_action: shell(false),
      },
      {
        id: shell("stun"),
        name: shell("眩晕"),
        describe: shell("无法主动行动"),
        stacks: shell(1),
        enabled: shell(true),
        duration_mode: shell("fixed_turns"),
        remaining_turns: shell(2),
        block_action: shell(true),
      },
      {
        id: shell("hidden_off"),
        name: shell("未激活"),
        enabled: shell(false),
        duration_mode: shell("indefinite"),
      },
    ];

    // 1. side zone：紧凑名片显示 .sb-statuses 与徽章
    const { panel, mounted } = makePanel(state);
    const cards = findAll(panel.root, "sb-roster-card");
    const playerStrip = findOne(cards[0]!, "sb-statuses");
    assert.equal(hasClass(playerStrip, "sb-statuses--compact"), true);
    const chips = findAll(playerStrip, "sb-status-chip");
    assert.equal(chips.length, 2, "enabled: false 条目不渲染");

    // 灼烧：层数 ×3、剩余 15 分、无 --blocked、带 tooltip
    assert.equal(findOne(chips[0]!, "sb-status-name").textContent, "灼烧");
    assert.equal(findOne(chips[0]!, "sb-status-stacks").textContent, "×3");
    assert.equal(findOne(chips[0]!, "sb-status-duration").textContent, "剩余 15 分");
    assert.equal(hasClass(chips[0]!, "sb-status-chip--blocked"), false);
    assert.equal(chips[0]!.title, "每轮造成火焰伤害");

    // 眩晕：层数 1 不渲染 ×1、剩余 2 轮、带 --blocked 与 tooltip
    assert.equal(findOne(chips[1]!, "sb-status-name").textContent, "眩晕");
    assert.equal(findAll(chips[1]!, "sb-status-stacks").length, 0);
    assert.equal(findOne(chips[1]!, "sb-status-duration").textContent, "剩余 2 轮");
    assert.equal(hasClass(chips[1]!, "sb-status-chip--blocked"), true);
    assert.equal(chips[1]!.title, "无法主动行动");

    // 无 statuses 的角色（C1002）不渲染 .sb-statuses
    assert.equal(findAll(cards[1]!, "sb-statuses").length, 0);

    // 2. 详情弹窗：渲染「持续状态」区块与完整徽章
    const sheet = openPlayerSheet(panel, mounted, 0);
    const sheetStatuses = findOne(sheet, "sb-sheet-statuses");
    assert.equal(findOne(sheetStatuses, "sb-block-title").textContent, "持续状态");
    assert.equal(findAll(sheetStatuses, "sb-status-chip").length, 2);

    // 3. bottom zone（展开卡）：渲染 .sb-statuses
    const bottom = makePanel(state, { zone: "bottom" });
    const charCards = findAll(bottom.panel.root, "sb-char-card");
    assert.equal(findAll(charCards[0]!, "sb-status-chip").length, 2);
    assert.equal(findAll(charCards[1]!, "sb-statuses").length, 0);
  });

  it("拟真模式下被 denied 的状态条目不渲染任何徽章", () => {
    const state = makeState({
      status: {
        playerCid: "C1001",
        denied: ["characters.C1002.statuses[0]"],
      },
    });
    (state.characters as any).C1002.statuses = [
      {
        id: shell("secret_curse"),
        name: shell("隐秘诅咒"),
        describe: shell("不可见"),
        duration_mode: shell("indefinite"),
      },
    ];

    const { panel } = makePanel(state);
    const npcCard = findAll(panel.root, "sb-roster-card")[1]!;
    assert.equal(findAll(npcCard, "sb-statuses").length, 0);
    assert.equal(npcCard.textContent.includes("隐秘诅咒"), false);
  });
});

describe("状态面板：次级单位与集群数量微标", () => {
  it("侧栏角色卡展示次级微标与 ×N 数量微标，悬浮 title 携带集群倍率", () => {
    const state = makeState({ status: { playerCid: "C1001", denied: [] } });
    (state.characters as any).C1002.unit_tier = shell("secondary");
    (state.characters as any).C1002.unit_count = shell(3);
    (state.characters as any).C1002.swarm_multiplier = shell(2.4);

    const { panel, mounted } = makePanel(state);
    const cards = findAll(panel.root, "sb-roster-card");
    assert.equal(findAll(cards[0]!, "sb-secondary-badge").length, 0);
    assert.equal(findOne(cards[1]!, "sb-secondary-badge").textContent, "次级");
    const countBadge = findOne(cards[1]!, "sb-unit-count-badge");
    assert.equal(countBadge.textContent, "×3");
    assert.equal(countBadge.title, "集群倍率 ×2.4");

    const sheet = openPlayerSheet(panel, mounted, 1);
    assert.equal(findOne(sheet, "sb-secondary-badge").textContent, "次级");
    assert.equal(findOne(sheet, "sb-unit-count-badge").textContent, "×3");
  });
});
