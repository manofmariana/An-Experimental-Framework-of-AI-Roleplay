import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CharacterActivation } from "../src/agents/character.js";
import { buildCast, ProjectionBuilder } from "../src/application/activationContexts.js";
import {
  advanceTravelsToClock,
  applyGmTravels,
  syncCharacterMapPosition,
} from "../src/application/mapTravelEffects.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore, type CharacterState } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parsePlaceholders } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import {
  buildCharacterState,
  buildEvent,
  characterTreeOf,
  characterTreesOf,
  buildLocationTagTruth,
  buildLoreEntry,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTruthStores,
  buildVarsTemplate,
  buildWorldTree,
} from "./builders/index.js";

const DECL = buildVarsTemplate().characterVars;
import { ScriptedChatPort } from "./fakes/chatPort.js";
import { factoryPromptsStore } from "./harness/session.js";

// ---------------------------------------------------------------------------
// 内容源投影层：
// ① 连续两次 activation 用不同投影，第二次 prompt 不含第一次独有内容；
// ② cast 现建（改名后下一次投影直接读到最新）；
// ③ lore 逐次读取（改 loreStore 后 GM 投影的 lores 根反映新内容）。
// 零服务零存档：七真相 Store 全内存构造 + fake ChatPort（decide 读档内 PromptsStore 模板）。
// ---------------------------------------------------------------------------

const START = 8 * 60; // 绝对分钟：08:00

/** 出厂模板档内副本（activation 构造注入）。 */
const FACTORY_PROMPTS = factoryPromptsStore();

/** 全内存七真相 Store（与 sessionFactory 新档装配同序：NPC manifests → ensurePlayer）。 */
function makeTruth(options?: { visibleEvent?: string }): TruthStores {
  const start = START;
  const world = new WorldStore(buildWorldTree(start));
  const sys = new SysStore(buildSysFile());
  const characters = CharactersStore.fromManifests(
    // 固有 TAG「旧闻」写在 vars.attachtags（角色根保留名末端，string_list 纯名集合；tags 池由 fromManifest 物化）
    [buildManifest({ id: "C1001", name: "林雾", vars: { attachtags: ["旧闻"] } })],
    start,
    DECL,
  );
  characters.ensurePlayer(buildManifest({ id: "C0", name: "玩家", isPlayer: true }), start, DECL);
  const events = new EventsStore();
  if (options?.visibleEvent !== undefined) {
    events.append(buildEvent({ id: "evt_0001", t: start, seq: 1, content: options.visibleEvent, tags: [{ name: "C1001", level: 1 }] }));
  }
  const loreStore = LoreStore.initFrom({ default: [buildLoreEntry("lore_a", "灯塔旧事A", [{ name: "旧闻", level: 1 }])] });
  const archive = new ArchiveStore();
  const promptsStore = buildPromptsStore();
  return { world, sys, characters, events, archive, loreStore, promptsStore };
}

const signal = () => new AbortController().signal;

describe("activationContexts（内容源投影层）", () => {
  it("连续两次 activation 用不同投影：第二次 prompt 不含第一次独有内容", async () => {
    const port = new ScriptedChatPort(() => ({
      text: JSON.stringify({ action: "环顾", inner: "警惕。", dialogue: "谁？" }),
      reasoning: "",
      usage: { hit: 0, miss: 0, output: 0 },
    }));
    const activation = new CharacterActivation(port, FACTORY_PROMPTS);
    const builder = new ProjectionBuilder();

    // 第一次：真相 A（含独有事件 + 角色名「林雾」）
    const truthA = makeTruth({ visibleEvent: "旧档独有事件Alpha" });
    await activation.decide(
      builder.for({ kind: "character", cid: "C1001" }, { truth: truthA, proseWindowTurns: 5 }),
      1,
      signal(),
    );

    // 第二次：真相 B（无该事件，角色已改名「周砚」）——模拟另一存档/改名后的全新调用
    const truthB = makeTruth();
    const renamed = JSON.parse(JSON.stringify(truthB.characters.all())) as Record<string, CharacterState>;
    renamed["C1001"]!.name = "周砚";
    truthB.characters.restoreSnapshot(characterTreesOf(renamed));
    await activation.decide(
      builder.for({ kind: "character", cid: "C1001" }, { truth: truthB, proseWindowTurns: 5 }),
      2,
      signal(),
    );

    assert.equal(port.calls.length, 2);
    const first = port.calls[0]!.messages.map((m) => m.content).join("\n");
    const second = port.calls[1]!.messages.map((m) => m.content).join("\n");
    assert.ok(first.includes("旧档独有事件Alpha") && first.includes("林雾"), "第一次 prompt 含第一次投影内容");
    assert.ok(!second.includes("旧档独有事件Alpha"), "第二次 prompt 不含第一次独有事件");
    assert.ok(!second.includes("林雾"), "第二次 prompt 不含第一次独有角色名");
    assert.ok(second.includes("周砚"), "第二次 prompt 反映最新真相");
  });

  it("cast 现建：改角色名后下一次投影的 cast 反映新名", () => {
    const truth = makeTruth();
    const builder = new ProjectionBuilder();
    const castText = (host: { entries(source: "cast"): { content: string }[] }) =>
      host.entries("cast").map((entry) => entry.content).join("\n");
    const before = builder.for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 });
    assert.deepEqual(buildCast(truth), [
      { cid: "C0", name: "玩家" },
      { cid: "C1001", name: "林雾" },
    ]);
    assert.ok(castText(before).includes("@C1001 = 我（林雾）"), "角色读者 cast 自身标「我」");

    const renamed = JSON.parse(JSON.stringify(truth.characters.all())) as Record<string, CharacterState>;
    renamed["C1001"]!.name = "新名字";
    truth.characters.restoreSnapshot(characterTreesOf(renamed));

    const after = builder.for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 });
    assert.ok(castText(after).includes("新名字"), "改名后 cast 立即反映");
    assert.ok(!castText(after).includes("林雾"));
  });

  it("lores 根逐次读取：改 loreStore 后 GM 投影的 lores 视图反映新内容", () => {
    const truth = makeTruth();
    const builder = new ProjectionBuilder();
    const gmLores = () =>
      (
        builder
          .for(
            { kind: "gm" },
            { truth, proseWindowTurns: 5, roundScenes: {}, fortune: "良恶判定：良性；程度 30（1–100）" },
          )
          .vars()
          .lores["default"] ?? []
      ).map((entry) => (entry as { content: { value: string } }).content.value);

    assert.deepEqual(gmLores(), ["灯塔旧事A"], "GM lores 全量供给档内副本");

    truth.loreStore.applyChange({
      seq: 1,
      bookId: "default",
      op: "update",
      before: buildLoreEntry("lore_a", "灯塔旧事A", [{ name: "旧闻", level: 1 }]),
      after: buildLoreEntry("lore_a", "灯塔旧事B", [{ name: "旧闻", level: 1 }]),
    });

    assert.deepEqual(gmLores(), ["灯塔旧事B"], "lore 编辑后下一次 GM 投影即读新内容");
  });

  it("{{time}} = world.calendars[*].format：GM 见全部历法，角色按 TAG 只见所属历法", () => {
    const truth = makeTruth();
    // 两套历法：format 末端带内容侧 TAG（持有该名的读者才放行）
    truth.world.writeRaw("calendars", [
      {
        name: { value: "标准历", tags: [] },
        format: { value: "0年1月1日·白天", tags: [{ name: "标准历", level: 1 }] },
        period: { value: "白天", tags: [] },
        T: [],
      },
      {
        name: { value: "星落历", tags: [] },
        format: { value: "星落前100年·夜", tags: [{ name: "星落历", level: 1 }] },
        period: { value: "夜", tags: [] },
        T: [],
      },
    ]);
    // 两个角色各持一套历法的标记（has_tag 池 = 读者有效 TAG 集的落盘部分）
    truth.characters.restoreSnapshot({
      ...truth.characters.trees(),
      C1002: characterTreeOf(buildCharacterState({ cid: "C1002", name: "星落客" })),
    });
    truth.characters.writeRaw("C1001", "has_tag", { value: ["旧闻", "标准历"], tags: [] });
    truth.characters.writeRaw("C1002", "has_tag", { value: ["星落历"], tags: [] });
    const catalog = parsePlaceholders({
      time: {
        description: "历法",
        segments: [
          {
            kind: "entry",
            pass: { template: "{world.calendars[*].format}" },
            separator: "\n",
          },
        ],
      },
    });
    const template = {
      id: "time.probe",
      modules: [{ key: "time", role: "system" as const, content: "{{time}}" }],
    };
    const render = (reader: { kind: "character"; cid: string } | { kind: "gm" } | { kind: "prose" }): string =>
      renderPrompt(template, catalog, new ProjectionBuilder().for(reader, { truth, proseWindowTurns: 5 }))
        .map((message) => message.content)
        .join("\n");
    const gmText = render({ kind: "gm" });
    assert.ok(gmText.includes("0年1月1日·白天"));
    assert.ok(gmText.includes("星落前100年·夜"), "GM 全知见全部历法");
    const characterText = render({ kind: "character", cid: "C1001" });
    assert.ok(characterText.includes("0年1月1日·白天"));
    assert.equal(characterText.includes("星落前100年·夜"), false, "角色只见所属历法");
    const starfallText = render({ kind: "character", cid: "C1002" });
    assert.ok(starfallText.includes("星落前100年·夜"));
    assert.equal(starfallText.includes("0年1月1日·白天"), false, "另一角色只见自己的历法");
    assert.equal(render({ kind: "character", cid: "C0" }), "", "无历法标记的角色整段空渲染");
  });
});

describe("wake_candidates / incoming_wake 源", () => {
  const states = (): Record<string, CharacterState> => ({
    C0: buildCharacterState({ cid: "C0", name: "玩家", isPlayer: true, timer: 0, group: 1, location: { name: "loc_A", level: 1 } }),
    C1001: buildCharacterState({
      cid: "C1001",
      name: "林雾",
      timer: 0,
      group: 1,
      location: { name: "loc_A", level: 1 },
    }),
    C1002: buildCharacterState({ cid: "C1002", name: "周砚", timer: 60, group: 0, location: { name: "loc_A", level: 1 } }),
    C1003: buildCharacterState({ cid: "C1003", name: "休眠者", timer: null, group: 0, location: { name: "loc_A", level: 1 } }),
    C1004: buildCharacterState({ cid: "C1004", name: "同组", timer: 60, group: 1, location: { name: "loc_A", level: 1 } }),
    C1005: buildCharacterState({ cid: "C1005", name: "异地", timer: 60, group: 0, location: { name: "loc_B", level: 1 } }),
    C1006: buildCharacterState({
      cid: "C1006",
      name: "通话中",
      timer: 60,
      group: 0,
      channel: 3,
      location: { name: "loc_A", level: 1 },
    }),
    C1007: buildCharacterState({ cid: "C1007", name: "前台", timer: 0, group: 0, location: { name: "loc_A", level: 1 } }),
  });

  it("wake_candidates：仅同地、后台、无频道、非当前组；owner = 候选 cid；GM/正文恒空", () => {
    const truth = buildTruthStores({ characters: states() });
    const entries = new ProjectionBuilder()
      .for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 })
      .entries("wake_candidates");
    assert.deepEqual(
      entries.map((entry) => entry.content),
      ["- @C1002（周砚）", "- @C1003（休眠者）"],
    );
    assert.deepEqual(entries.map((entry) => entry.owner), ["C1002", "C1003"]);
    assert.deepEqual(
      new ProjectionBuilder().for({ kind: "gm" }, { truth, proseWindowTurns: 5 }).entries("wake_candidates"),
      [],
    );
    assert.deepEqual(
      new ProjectionBuilder().for({ kind: "prose" }, { truth, proseWindowTurns: 5 }).entries("wake_candidates"),
      [],
    );
  });

  it("incoming_wake：仅 wake 应答步 + 角色读者；文案给接受/拒绝方式", () => {
    const truth = buildTruthStores({ characters: states() });
    const builder = new ProjectionBuilder();
    const wake = builder
      .for({ kind: "character", cid: "C1002" }, {
        truth,
        proseWindowTurns: 5,
        invitation: { kind: "wake", inviter: "C1001", tool: "" },
      })
      .entries("incoming_wake");
    assert.equal(wake.length, 1);
    assert.match(wake[0]!.content, /@C1001 想唤醒你/);
    assert.match(wake[0]!.content, /confirm/);
    assert.match(wake[0]!.content, /原组与原 timer/);
    assert.deepEqual(
      builder
        .for({ kind: "character", cid: "C1002" }, {
          truth,
          proseWindowTurns: 5,
          invitation: { kind: "contact", inviter: "C1001", tool: "电话" },
        })
        .entries("incoming_wake"),
      [],
      "contact 应答步不注入 wake 通知",
    );
    assert.deepEqual(
      builder
        .for({ kind: "gm" }, { truth, proseWindowTurns: 5, invitation: { kind: "wake", inviter: "C1001", tool: "" } })
        .entries("incoming_wake"),
      [],
      "GM 不注入",
    );
    assert.deepEqual(
      builder
        .for({ kind: "character", cid: "C1002" }, {
          truth,
          proseWindowTurns: 5,
          invitation: { kind: "wake", inviter: "C1001", tool: "" },
        })
        .entries("incoming_contact"),
      [],
      "wake 应答步不重复注入 contact 通知",
    );
  });
});

describe("character_tools 源（角色自身联系方式工具）", () => {
  const statesOf = (tools: CharacterState["tools"]): Record<string, CharacterState> => ({
    C0: buildCharacterState({ isPlayer: true }),
    C1001: buildCharacterState({ cid: "C1001", name: "林雾", tools }),
    C1002: buildCharacterState({
      cid: "C1002",
      name: "周砚",
      tools: [{ name: "信件", methods: ["V"], list: ["@C1001"] }],
    }),
  });

  it("角色读者逐工具输出 name/methods/list，owner = 自身 cid，只读自身 tools", () => {
    const truth = buildTruthStores({
      characters: statesOf([
        { name: "电话", methods: ["A", "V"], list: ["@C0", "C1002"] },
        { name: "纸条", methods: ["V"], list: [] },
      ]),
    });
    const entries = new ProjectionBuilder()
      .for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 })
      .entries("character_tools");
    assert.deepEqual(
      entries.map((entry) => entry.content),
      ["电话：A/V（可联系 @C0、@C1002）", "纸条：V（无可联系对象）"],
    );
    assert.ok(entries.every((entry) => entry.owner === "C1001"), "owner = 读者自身 cid");
    assert.ok(entries.every((entry) => !entry.content.includes("信件")), "不读他人 tools");
  });

  it("角色无 tools / 空数组 = 空集", () => {
    const truth = buildTruthStores({ characters: statesOf([]) });
    assert.deepEqual(
      new ProjectionBuilder()
        .for({ kind: "character", cid: "C1001" }, { truth, proseWindowTurns: 5 })
        .entries("character_tools"),
      [],
    );
  });

  it("GM / 正文读者恒空（角色持 tools 也不返回）", () => {
    const truth = buildTruthStores({ characters: statesOf([{ name: "电话", methods: ["A"], list: ["@C0"] }]) });
    const builder = new ProjectionBuilder();
    assert.deepEqual(builder.for({ kind: "gm" }, { truth, proseWindowTurns: 5 }).entries("character_tools"), []);
    assert.deepEqual(builder.for({ kind: "prose" }, { truth, proseWindowTurns: 5 }).entries("character_tools"), []);
  });
});

describe("activationContexts：多级位置 TAG 读取期注入", () => {
  const LOCATION_CATALOG = parsePlaceholders({
    notice: {
      description: "世界通知（王立高等学校）",
      segments: [{ kind: "entry", pass: { template: "{world.hp}" } }],
    },
    core: {
      description: "学府核心区通知",
      segments: [{ kind: "entry", pass: { template: "{world.fresh}" } }],
    },
    arcane: {
      description: "奥术高地通知",
      segments: [{ kind: "entry", pass: { template: "{world.A}" } }],
    },
    municipal: {
      description: "市政区通知",
      segments: [{ kind: "entry", pass: { template: "{world.omen}" } }],
    },
    lore: {
      description: "世界书",
      segments: [{ kind: "entry", pass: { template: "{lores.default[*].content}" }, separator: "\n" }],
    },
  });
  const LOCATION_PROMPT = {
    id: "location-tags-probe",
    modules: [
      { key: "notice", role: "system" as const, content: "{{notice}}" },
      { key: "core", role: "system" as const, content: "{{core}}" },
      { key: "arcane", role: "system" as const, content: "{{arcane}}" },
      { key: "municipal", role: "system" as const, content: "{{municipal}}" },
      { key: "lore", role: "system" as const, content: "{{lore}}" },
    ],
  };

  function renderMessages(
    truth: TruthStores,
    reader: { kind: "character"; cid: string } | { kind: "prose" },
  ): string[] {
    const input =
      reader.kind === "prose"
        ? { truth, proseWindowTurns: 5, participantCids: ["C0"] }
        : { truth, proseWindowTurns: 5 };
    const host = new ProjectionBuilder().for(reader, input);
    return renderPrompt(LOCATION_PROMPT, LOCATION_CATALOG, host).map((message) => message.content);
  }

  it("characterScope 的 has_tag 已含多级坐标区域链、categoryInstances.location 同步展开；world var 与 lore 按高层区域名随移动实时放行", () => {
    const truth = buildLocationTagTruth({
      lores: {
        default: [buildLoreEntry("lore_academy", "校务厅公告正文", [{ name: "王立高等学校", level: 1 }])],
      },
    });
    truth.world.writeRaw("hp", { value: 42, tags: [{ name: "王立高等学校", level: 1 }] });
    truth.world.writeRaw("fresh", { value: 13, tags: [{ name: "学府核心区", level: 1 }] });
    truth.world.writeRaw("A", { value: 7, tags: [{ name: "奥术高地", level: 1 }] });
    truth.world.writeRaw("omen", { value: 5, tags: [{ name: "市政区", level: 1 }] });

    const expectedLibraryTags = [
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "大图书馆",
    ];
    const libraryScope = new ProjectionBuilder()
      .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
      .vars().filter.scope;
    for (const name of expectedLibraryTags) {
      assert.ok(libraryScope.tags.has(name), `角色有效 TAG 应含 ${name}`);
    }
    const libraryInstances = libraryScope.categoryInstances?.location;
    assert.ok(libraryInstances !== undefined);
    for (const name of expectedLibraryTags) {
      assert.ok(libraryInstances.has(name), `location 类别实例集应含 ${name}`);
    }
    for (const forbidden of ["安都瑞尔城", "通往王立高等学校", "王立高等学校与学府镇"]) {
      assert.equal(libraryScope.tags.has(forbidden), false, `有效 TAG 不应含地图名/兴趣点名 ${forbidden}`);
      assert.equal(libraryInstances.has(forbidden), false, `location 类别实例集不应含 ${forbidden}`);
    }
    const libraryMessages = renderMessages(truth, { kind: "character", cid: "C0" });
    assert.ok(libraryMessages.includes("42"), "挂王立高等学校的世界变量在大图书馆可见");
    assert.ok(libraryMessages.includes("13"), "挂学府核心区的世界变量在大图书馆可见");
    assert.ok(libraryMessages.includes("校务厅公告正文"), "挂王立高等学校的世界书在大图书馆可见");
    assert.equal(libraryMessages.includes("7"), false, "奥术高地通知在大图书馆不可见");
    assert.equal(libraryMessages.includes("5"), false, "市政区通知在大图书馆不可见");

    // 移动到奥术高地：仍持王立高等学校，但学府核心区与旧地点名消失
    syncCharacterMapPosition(truth, parseSys(truth.sys.saveData()), "C0", "royal_academy", 450, 150, {
      locationName: "奥术学院楼",
    });
    const arcaneScope = new ProjectionBuilder()
      .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
      .vars().filter.scope;
    assert.ok(arcaneScope.tags.has("王立高等学校"));
    assert.ok(arcaneScope.tags.has("奥术高地"));
    assert.ok(arcaneScope.tags.has("奥术学院楼"));
    assert.equal(arcaneScope.tags.has("学府核心区"), false);
    assert.equal(arcaneScope.tags.has("大图书馆"), false);
    assert.equal(arcaneScope.categoryInstances?.location?.has("学府核心区"), false);
    assert.ok(arcaneScope.categoryInstances?.location?.has("奥术高地"));
    const arcaneMessages = renderMessages(truth, { kind: "character", cid: "C0" });
    assert.ok(arcaneMessages.includes("42"), "移动到奥术高地仍可见王立高等学校通知");
    assert.ok(arcaneMessages.includes("7"), "奥术高地通知可见");
    assert.ok(arcaneMessages.includes("校务厅公告正文"));
    assert.equal(arcaneMessages.includes("13"), false, "离开学府核心区后旧区域通知不可见");

    // 返回父图市政区：校内层级 TAG 全部消失
    syncCharacterMapPosition(truth, parseSys(truth.sys.saveData()), "C0", "anduria_city", 600, 250, {
      locationName: "市政厅",
    });
    const municipalScope = new ProjectionBuilder()
      .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
      .vars().filter.scope;
    assert.ok(municipalScope.tags.has("市政区"));
    assert.ok(municipalScope.tags.has("市政厅"));
    for (const stale of [
      "王立高等学校",
      "学府核心区",
      "大图书馆",
      "王立高等学校与学府镇",
      "通往王立高等学校",
      "安都瑞尔城",
    ]) {
      assert.equal(municipalScope.tags.has(stale), false, `离开后不应残留 ${stale}`);
      assert.equal(municipalScope.categoryInstances?.location?.has(stale), false);
    }
    const municipalMessages = renderMessages(truth, { kind: "character", cid: "C0" });
    assert.equal(municipalMessages.includes("42"), false, "离开后王立高等学校通知不可见");
    assert.equal(municipalMessages.includes("7"), false);
    assert.equal(municipalMessages.includes("13"), false);
    assert.equal(municipalMessages.includes("校务厅公告正文"), false, "离开后校内世界书不可见");
    assert.ok(municipalMessages.includes("5"), "市政区通知可见");
  });

  it("prose 的 participantScope 并入参与者多级位置 TAG 并注入 categoryInstances：世界书按高层区域放行", () => {
    const truth = buildLocationTagTruth({
      lores: {
        default: [
          buildLoreEntry("lore_academy", "校务厅公告正文", [{ name: "王立高等学校", level: 1 }]),
          buildLoreEntry("lore_municipal", "市政厅告示", [{ name: "市政区", level: 1 }]),
        ],
      },
    });
    const proseLoreIds = (): string[] => {
      const entries = new ProjectionBuilder()
        .for({ kind: "prose" }, { truth, proseWindowTurns: 5, participantCids: ["C0"] })
        .vars().lores["default"] ?? [];
      return entries.map((entry) => (entry as { content: { value: string } }).content.value).sort();
    };
    assert.deepEqual(proseLoreIds(), ["校务厅公告正文"]);
    let messages = renderMessages(truth, { kind: "prose" });
    assert.ok(messages.includes("校务厅公告正文"));
    assert.equal(messages.includes("市政厅告示"), false);
    // 无参与者时不注入位置 TAG，两本都不放行
    const noParticipant = new ProjectionBuilder()
      .for({ kind: "prose" }, { truth, proseWindowTurns: 5 })
      .vars().lores["default"] ?? [];
    assert.equal(noParticipant.length, 0);

    syncCharacterMapPosition(truth, parseSys(truth.sys.saveData()), "C0", "anduria_city", 600, 250, {
      locationName: "市政厅",
    });
    assert.deepEqual(proseLoreIds(), ["市政厅告示"]);
    messages = renderMessages(truth, { kind: "prose" });
    assert.ok(messages.includes("市政厅告示"));
    assert.equal(messages.includes("校务厅公告正文"), false);
  });

  it("跨子图旅途：出发离校后旧校内 TAG 立即消失，途中按时钟进入市政区，到达后为目标区域与地点名", () => {
    const truth = buildLocationTagTruth();
    const parsed = parseSys(truth.sys.saveData());
    const dice = (): number => 10;
    const applied = applyGmTravels(
      truth,
      parsed,
      [{ cids: ["C0"], target_map_id: "anduria_city", target_location_id: "loc_city_hall" }],
      dice,
    );
    assert.ok(applied.changes.length > 0);
    const travel = truth.characters.get("C0").travel;
    assert.ok(travel !== null);
    assert.equal(travel?.mapId, "anduria_city");
    const scopeAt = () =>
      new ProjectionBuilder()
        .for({ kind: "character", cid: "C0" }, { truth, proseWindowTurns: 5 })
        .vars().filter.scope;

    // 出发：旅途落在父图入口地点（150,500），属西北郊区与学府大道；校内层级 TAG 立即消失
    let scope = scopeAt();
    assert.ok(scope.tags.has("西北郊区与学府大道"));
    assert.ok(scope.tags.has("前往市政厅"));
    for (const stale of [
      "王立高等学校",
      "学府核心区",
      "王立高等学校与学府镇",
      "通往王立高等学校",
      "大图书馆",
      "安都瑞尔城",
    ]) {
      assert.equal(scope.tags.has(stale), false, `离校出发后不应残留 ${stale}`);
    }

    // 途中 t=42/52：采样坐标进入市政区，旧区域 TAG 消失
    truth.world.setClock(42);
    advanceTravelsToClock(truth, parsed, 42, dice);
    scope = scopeAt();
    assert.ok(scope.tags.has("市政区"));
    assert.ok(scope.tags.has("安都瑞尔内城"));
    assert.equal(scope.tags.has("西北郊区与学府大道"), false, "进入市政区后旧区域 TAG 消失");
    assert.equal(scope.tags.has("王立高等学校"), false);

    // 到达：推进到目的地并清空 travel，静态位置为目标区域与目标地点名
    const arrived = advanceTravelsToClock(truth, parsed, travel!.arriveAt, dice);
    assert.deepEqual(arrived.arrivedCids, ["C0"]);
    assert.equal(truth.characters.get("C0").travel, null);
    scope = scopeAt();
    assert.ok(scope.tags.has("市政厅"));
    assert.ok(scope.tags.has("市政区"));
    assert.ok(scope.categoryInstances?.location?.has("市政厅"));
    assert.equal(scope.tags.has("王立高等学校"), false);
  });
});
