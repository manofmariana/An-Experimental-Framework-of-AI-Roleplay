/**
 * 统一角色注入投影（unit 层，零 IO）：
 * - 玩家/NPC 同源：同一份真相对同一 CID，投影字段与角色读者注入源逐条一致；
 * - 扩员候选面：contact 要求同时钟、confirm 不比时钟，均与 eligibleGuestCids 同口径；
 * - 动作可见性：公共按 TAG 过滤、私有恒可见；
 * - 升级面板：等级差（pendingLevels）决定入口，bonus 只供显示，加点目标逐项门控；
 * - 玩家定位：isPlayer 末端字典序最小，无玩家角色 = null。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProjectionBuilder } from "../src/application/activationContexts.js";
import {
  buildActorInjectionProjection,
  buildPlayerActorProjection,
  type PendingInvitation,
} from "../src/application/actorProjection.js";
import { eligibleGuestCids } from "../src/application/scheduleEffects.js";
import type { ActionDefinition } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import {
  CharactersStore,
  type CharacterState,
} from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore, parseSys } from "../src/truth/sysStore.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { defaultWorldTimeInstance } from "../src/vars/systemWorld.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import {
  ACTION_TYPE_CHILDREN,
  buildActionElement,
  buildCharacterState,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildTruthStores,
  buildWorldTree,
  characterTreesOf,
} from "./builders/index.js";

const CLOCK = new WorldStore(buildWorldTree()).clock;

/** 注入投影与角色读者注入源的对照（一个 CID + 可选的待答邀请）。 */
function hostFor(truth: TruthStores, cid: string, invitation?: PendingInvitation) {
  return new ProjectionBuilder().for(
    { kind: "character", cid },
    { truth, proseWindowTurns: 5, ...(invitation !== undefined ? { invitation } : {}) },
  );
}

// ---------------------------------------------------------------------------
// 同源一致性：玩家与 NPC 走同一套判定
// ---------------------------------------------------------------------------

/** 玩家 + 四个 NPC：同组同刻的同伴、持频道者、后台陌生人、异地无计时器者。 */
function sharedTruth(): TruthStores {
  return buildTruthStores({
    characters: {
      C0: buildCharacterState({
        cid: "C0",
        name: "玩家",
        isPlayer: true,
        group: 2,
        location: { name: "loc_A", level: 1 },
        timer: CLOCK + 100,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["@C1001", "C1002", "C0", "C1002", "@C9999"] }],
      }),
      C1001: buildCharacterState({
        cid: "C1001",
        name: "甲",
        group: 2,
        location: { name: "loc_A", level: 1 },
        timer: CLOCK + 100,
        tools: [{ name: "纸条", methods: ["V"], list: [] }],
      }),
      C1002: buildCharacterState({
        cid: "C1002",
        name: "乙",
        group: 0,
        location: { name: "loc_A", level: 1 },
        timer: CLOCK - 50,
        channel: 1,
        channel_role: "principal",
        channel_methods: ["A", "V"],
      }),
      C1003: buildCharacterState({
        cid: "C1003",
        name: "丙",
        group: 0,
        location: { name: "loc_A", level: 1 },
        timer: CLOCK + 300,
      }),
      C1004: buildCharacterState({
        cid: "C1004",
        name: "丁",
        group: 0,
        location: { name: "loc_B", level: 1 },
        timer: null,
      }),
    },
  });
}

describe("actorProjection：玩家与 NPC 同源", () => {
  it("同一真相同一 CID：投影字段与角色读者注入源逐条一致", () => {
    const truth = sharedTruth();
    const parsed = parseSys(truth.sys.saveData());
    for (const cid of ["C0", "C1001", "C1002"]) {
      const view = buildActorInjectionProjection(truth, parsed, cid);
      const host = hostFor(truth, cid);

      assert.deepEqual(
        host.entries("contacts").map((entry) => entry.content),
        view.contact.reachableCids.map((candidate) => `- @${candidate.cid}`),
        `${cid} contacts`,
      );
      assert.deepEqual(
        host.entries("wake_candidates").map((entry) => entry.content),
        view.wake.candidates.map((candidate) => `- @${candidate.cid}（${candidate.name}）`),
        `${cid} wake_candidates`,
      );
      assert.deepEqual(
        host.entries("character_tools").map((entry) => entry.content),
        view.contact.tools.map((tool) => {
          const methods = tool.methods.length === 0 ? "无" : tool.methods.join("/");
          const targets =
            tool.targets.length === 0
              ? "无可联系对象"
              : `可联系 ${tool.targets.map((candidate) => `@${candidate.cid}`).join("、")}`;
          return `${tool.name}：${methods}（${targets}）`;
        }),
        `${cid} character_tools`,
      );

      const channel = view.channel;
      const channelLines =
        channel.channel === null
          ? []
          : [
              `你正处在远程通话中（频道 ${channel.channel}，身份 ${
                channel.role === "principal" ? "principal（发起者）" : "guest（参与者）"
              }）。通话中可输出 {"type":"leave"} 标记挂断/退出远程通话；principal 挂断会解散整个频道。`,
            ];
      assert.deepEqual(
        host.entries("channel_actions").map((entry) => entry.content),
        channelLines,
        `${cid} channel_actions`,
      );
    }
  });

  it("候选面口径：可联系对象只取后台且无频道者；唤醒候选另要求同地与不同组", () => {
    const truth = sharedTruth();
    const parsed = parseSys(truth.sys.saveData());
    const player = buildActorInjectionProjection(truth, parsed, "C0");

    assert.equal(player.contact.available, true);
    assert.deepEqual(
      player.contact.reachableCids.map((candidate) => candidate.cid),
      ["C1001", "C1003", "C1004"],
    );
    assert.deepEqual(
      player.contact.reachableCids.find((candidate) => candidate.cid === "C1003"),
      { cid: "C1003", name: "丙" },
    );
    assert.deepEqual(
      player.wake.candidates.map((candidate) => candidate.cid),
      ["C1003"],
      "同组同伴、持频道者、异地者都不是合法唤醒目标",
    );

    // 工具 list：归一化去 @、去自己、去重、去掉不存在的 CID，按 CID 排序
    assert.deepEqual(player.contact.tools, [
      {
        name: "电话",
        methods: ["A", "V"],
        targets: [
          { cid: "C1001", name: "甲" },
          { cid: "C1002", name: "乙" },
        ],
      },
    ]);
  });

  it("待答邀请：contact 与 wake 的注入文案与 pending 视图同源，且候选面整体关闭", () => {
    const truth = sharedTruth();
    const parsed = parseSys(truth.sys.saveData());

    const contactInvite: PendingInvitation = {
      kind: "contact",
      inviter: "C0",
      tool: "电话",
      target: "C1001",
      mode: "public",
    };
    const invited = buildActorInjectionProjection(truth, parsed, "C1001", contactInvite);
    assert.deepEqual(invited.confirm.pending, {
      kind: "contact",
      inviter: "C0",
      tool: "电话",
      target: "C1001",
      mode: "public",
    });
    assert.equal(invited.contact.available, false, "待答邀请期间不可再发起联系");
    assert.deepEqual(invited.contact.reachableCids, []);
    const host = hostFor(truth, "C1001", contactInvite);
    assert.deepEqual(host.entries("contacts"), []);
    assert.deepEqual(
      host.entries("incoming_contact").map((entry) => entry.content),
      [
        `@C0 正在通过「电话」联系你（对方以 public 模式发起，邀请者一侧同组同地同时钟的成员也可能一并加入通话）。接受：输出 {"type":"confirm"} 标记（本轮输出即你的首轮回复；可选 "mode":"private"|"public" 决定你这一侧是否带本方同组成员——缺省 private，public 时可用 "publicCids" 指定、省略 = 全员）；拒绝：不立标记，在 dialogue 或 action 中说明理由`,
      ],
    );
    assert.deepEqual(host.entries("incoming_wake"), []);

    const wakeInvite: PendingInvitation = { kind: "wake", inviter: "C1003", tool: "", target: "C0" };
    const woken = buildActorInjectionProjection(truth, parsed, "C0", wakeInvite);
    assert.deepEqual(woken.confirm.pending, { kind: "wake", inviter: "C1003", tool: "", target: "C0" });
    const wakeHost = hostFor(truth, "C0", wakeInvite);
    assert.deepEqual(
      wakeHost.entries("incoming_wake").map((entry) => entry.content),
      [
        "@C1003 想唤醒你。接受：输出 {\"type\":\"confirm\"} 标记进入对方组；拒绝：不立标记，保持原组与原 timer，在 dialogue 或 action 中说明理由",
      ],
    );
    assert.deepEqual(wakeHost.entries("incoming_contact"), []);
  });

  it("待答邀请缺省 kind = contact，mode 缺省 private（下行视图只带 target）", () => {
    const truth = sharedTruth();
    const parsed = parseSys(truth.sys.saveData());
    const view = buildActorInjectionProjection(truth, parsed, "C1001", {
      inviter: "C0",
      tool: "电话",
    });
    assert.deepEqual(view.confirm.pending, {
      kind: "contact",
      inviter: "C0",
      tool: "电话",
      target: "C1001",
      mode: "private",
    });
  });
});

// ---------------------------------------------------------------------------
// 扩员候选面：contact 同时钟 / confirm 不比时钟
// ---------------------------------------------------------------------------

describe("actorProjection：public 扩员候选", () => {
  /** 同组三人（其中一人 timer 不同）+ 异地 + 持频道 + 单人组。 */
  function guestTruth(): TruthStores {
    return buildTruthStores({
      characters: {
        C0: buildCharacterState({ cid: "C0", isPlayer: true, group: 3, location: { name: "loc_A", level: 1 }, timer: CLOCK + 60 }),
        C1: buildCharacterState({ cid: "C1", group: 3, location: { name: "loc_A", level: 1 }, timer: CLOCK + 60 }),
        C2: buildCharacterState({ cid: "C2", group: 3, location: { name: "loc_A", level: 1 }, timer: CLOCK + 90 }),
        C3: buildCharacterState({ cid: "C3", group: 3, location: { name: "loc_B", level: 1 }, timer: CLOCK + 60 }),
        C4: buildCharacterState({
          cid: "C4",
          group: 3,
          location: { name: "loc_A", level: 1 },
          timer: CLOCK + 60,
          channel: 2,
          channel_role: "guest",
          channel_methods: ["A"],
        }),
        C5: buildCharacterState({ cid: "C5", group: 0, location: { name: "loc_A", level: 1 }, timer: CLOCK + 60 }),
      },
    });
  }

  it("contact 要求同时钟，confirm 不比时钟（同组同地无频道、排除自己）", () => {
    const truth = guestTruth();
    const parsed = parseSys(truth.sys.saveData());
    const view = buildActorInjectionProjection(truth, parsed, "C0");

    assert.deepEqual(
      view.contact.publicCandidates.map((candidate) => candidate.cid),
      ["C1"],
      "同时钟同伴才是 contact 扩员候选",
    );
    assert.deepEqual(
      view.confirm.publicCandidates.map((candidate) => candidate.cid),
      ["C1", "C2"],
      "confirm 扩员候选不比时钟",
    );

    assert.deepEqual(
      view.contact.publicCandidates.map((candidate) => candidate.cid),
      eligibleGuestCids(truth, 3, { name: "loc_A" }, CLOCK + 60, ["C0"]),
    );
    assert.deepEqual(
      view.confirm.publicCandidates.map((candidate) => candidate.cid),
      eligibleGuestCids(truth, 3, { name: "loc_A" }, null, ["C0"], false),
    );
  });

  it("单人组（group=0）两侧候选面都为空", () => {
    const truth = guestTruth();
    const parsed = parseSys(truth.sys.saveData());
    const view = buildActorInjectionProjection(truth, parsed, "C5");
    assert.deepEqual(view.contact.publicCandidates, []);
    assert.deepEqual(view.confirm.publicCandidates, []);
  });
});

describe("actorProjection / eligibleGuestCids：同地点判定 = 末级坐标（map_id/xy）+ 末级地点名", () => {
  const loc = (name: string, coords?: { map_id: string; x: number; y: number }[]) =>
    coords === undefined
      ? { name }
      : { name, coords: coords.map((coord) => ({ ...coord, regions: [] as string[] })) };

  it("同名不同坐标的“酒馆”不并组也不进扩员候选；同坐标同名才纳入；仅一方有坐标或异名均排除", () => {
    const truth = buildTruthStores({
      characters: {
        C0: buildCharacterState({ cid: "C0", group: 3, timer: 60, location: loc("酒馆", [{ map_id: "a", x: 10, y: 20 }]) }),
        C1: buildCharacterState({ cid: "C1", group: 3, timer: 60, location: loc("酒馆", [{ map_id: "b", x: 10, y: 20 }]) }),
        C2: buildCharacterState({ cid: "C2", group: 3, timer: 60, location: loc("酒馆", [{ map_id: "a", x: 10, y: 20 }]) }),
        C3: buildCharacterState({ cid: "C3", group: 3, timer: 60, location: loc("酒馆", [{ map_id: "a", x: 80, y: 20 }]) }),
        C4: buildCharacterState({ cid: "C4", group: 3, timer: 60, location: loc("酒馆二楼", [{ map_id: "a", x: 10, y: 20 }]) }),
        C5: buildCharacterState({ cid: "C5", group: 3, timer: 60, location: loc("酒馆") }),
      },
    });
    assert.deepEqual(
      eligibleGuestCids(truth, 3, loc("酒馆", [{ map_id: "a", x: 10, y: 20 }]), 60, ["C0"]),
      ["C2"],
    );
    // 调用方无坐标时：有坐标的 C1/C2/C3/C4 均排除（仅一方有坐标 = false），无坐标的 C5 按名称命中
    assert.deepEqual(eligibleGuestCids(truth, 3, loc("酒馆"), 60, ["C0", "C2"]), ["C5"]);
  });

  it("唤醒候选按同地点过滤：只留同坐标同名；同名异坐标/同坐标异名/无坐标均排除", () => {
    const truth = buildTruthStores({
      characters: {
        C0: buildCharacterState({ cid: "C0", group: 0, timer: null, location: loc("酒馆", [{ map_id: "a", x: 10, y: 20 }]) }),
        C1: buildCharacterState({ cid: "C1", timer: null, location: loc("酒馆", [{ map_id: "b", x: 10, y: 20 }]) }),
        C2: buildCharacterState({ cid: "C2", timer: null, location: loc("酒馆", [{ map_id: "a", x: 10, y: 20 }]) }),
        C3: buildCharacterState({ cid: "C3", timer: null, location: loc("酒馆", [{ map_id: "a", x: 80, y: 20 }]) }),
        C4: buildCharacterState({ cid: "C4", timer: null, location: loc("酒馆二楼", [{ map_id: "a", x: 10, y: 20 }]) }),
        C5: buildCharacterState({ cid: "C5", timer: null, location: loc("酒馆") }),
      },
    });
    const parsed = parseSys(truth.sys.saveData());
    const view = buildActorInjectionProjection(truth, parsed, "C0");
    assert.deepEqual(view.wake.candidates.map((candidate) => candidate.cid), ["C2"]);
  });
});

// ---------------------------------------------------------------------------
// 动作可见性
// ---------------------------------------------------------------------------

/** 公共动作：攻击（无 TAG，恒可见）。 */
const ATTACK: ActionDefinition = {
  id: "attack",
  name: "攻击",
  description: "对单个目标造成伤害",
  group: false,
  inputs: [],
  stages: [{ ops: [] }],
  notice: "{actor} 攻击了 {target}",
};

/** 公共动作：秘技（id 末端挂 1 级 TAG，未持该 TAG 的读者不可见）。 */
const SECRET: ActionDefinition = { ...ATTACK, id: "secret", name: "秘技" };

/** 私有动作：潜袭（属主恒可见）。 */
const STRIKE: ActionDefinition = { ...ATTACK, id: "strike", name: "潜袭" };

const ACTION_TEMPLATE_RAW = {
  world: { children: { actions: { array: { type: "action" } } } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      actions: { array: { type: "action" } },
    },
  },
  types: { action: { children: ACTION_TYPE_CHILDREN } },
};

/** 动作真相：公共目录（attack 无 TAG / secret 挂 TAG）+ 两个角色。 */
function actionTruth(): TruthStores {
  const template = parseVarsTemplate(ACTION_TEMPLATE_RAW);
  const manifests = [
    buildManifest({
      id: "C0",
      name: "玩家",
      isPlayer: true,
      location: { name: "loc_A", level: 1 },
      vars: { attachtags: [], actions: [buildActionElement(STRIKE)] },
    }),
    buildManifest({
      id: "C1001",
      name: "知情者",
      location: { name: "loc_A", level: 1 },
      vars: { attachtags: ["秘密"] },
    }),
  ];
  return {
    world: new WorldStore({
      actions: [buildActionElement(ATTACK), buildActionElement(SECRET, [{ name: "秘密", level: 1 }])],
      time: defaultWorldTimeInstance(),
    }),
    sys: new SysStore(buildSysFile({ varsTemplate: ACTION_TEMPLATE_RAW })),
    characters: CharactersStore.fromManifests(manifests, 0, template.characterVars),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
  };
}

describe("actorProjection：动作视图", () => {
  it("公共动作按 TAG 过滤、私有动作恒可见；目标候选为全部角色且带 isPlayer", () => {
    const truth = actionTruth();
    const parsed = parseSys(truth.sys.saveData());

    const player = buildActorInjectionProjection(truth, parsed, "C0");
    assert.deepEqual(
      player.actions.available.map((definition) => definition.name),
      ["攻击", "潜袭"],
      "未持秘密 TAG：公共秘技不可见，自己的私有动作可见",
    );
    assert.equal(player.actions.used, false);
    assert.deepEqual(player.actions.targetCandidates, [
      { cid: "C0", name: "玩家", isPlayer: true, alive: true },
      { cid: "C1001", name: "知情者", isPlayer: false, alive: true },
    ]);

    const insider = buildActorInjectionProjection(truth, parsed, "C1001");
    assert.deepEqual(
      insider.actions.available.map((definition) => definition.name),
      ["攻击", "秘技"],
      "持秘密 TAG：公共秘技可见，无私有动作",
    );
  });

  it("action_used 反映本步动作计次", () => {
    const truth = actionTruth();
    const parsed = parseSys(truth.sys.saveData());
    truth.characters.setVars("C0", { action_used: true });
    assert.equal(buildActorInjectionProjection(truth, parsed, "C0").actions.used, true);
  });
});

// ---------------------------------------------------------------------------
// 升级视图
// ---------------------------------------------------------------------------

const PROGRESS_TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      stats: {
        children: { HP: { children: { origin: "number", max: "number", current: "number" } } },
      },
    },
  },
};

const ALLOC_PROGRESSION = {
  pointsPerLevel: 3,
  allocate: {
    targets: [
      { id: "HP", label: "体力", path: "characters.{cid}.stats.HP.origin", mode: { kind: "fixed", value: 1 } },
      {
        id: "LATE",
        label: "后手",
        path: "characters.{cid}.stats.HP.current",
        mode: { kind: "dice", expr: "1d4" },
        gate: { minLevel: 5 },
      },
    ],
  },
};

/** 升级真相：模板带 stats 声明，玩家带等级差与余额。 */
function progressTruth(overrides?: {
  level?: { current: number; upgraded: number };
  bonus?: number;
  progression?: unknown;
}): TruthStores {
  const player = buildCharacterState({
    cid: "C0",
    name: "玩家",
    isPlayer: true,
    level: overrides?.level ?? { current: 4, upgraded: 2 },
    bonus: overrides?.bonus ?? 6,
    vars: {
      attachtags: { value: [], tags: [] },
      has_tag: { value: [], tags: [] },
      stats: {
        HP: {
          origin: { value: 10, tags: [] },
          max: { value: 20, tags: [] },
          current: { value: 15, tags: [] },
        },
      },
    },
  });
  return {
    world: new WorldStore({ time: defaultWorldTimeInstance() }),
    sys: new SysStore(
      buildSysFile({
        varsTemplate: PROGRESS_TEMPLATE_RAW,
        ...(overrides?.progression !== undefined ? { progression: overrides.progression } : {}),
      }),
    ),
    characters: new CharactersStore(characterTreesOf({ C0: player })),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
  };
}

describe("actorProjection：升级视图", () => {
  it("等级差 = 可进入加点面板；bonus 只供显示；加点目标逐项门控", () => {
    const truth = progressTruth({ progression: ALLOC_PROGRESSION });
    const parsed = parseSys(truth.sys.saveData());
    const upgrade = buildActorInjectionProjection(truth, parsed, "C0").upgrade;

    assert.equal(upgrade.enabled, true);
    assert.equal(upgrade.pendingLevels, 2);
    assert.equal(upgrade.bonus, 6);
    assert.equal(upgrade.canUpgrade, true, "等级差 > 0 即可进入");
    assert.deepEqual(upgrade.level, { current: 4, upgraded: 2 });

    const hp = upgrade.attributes.find((attribute) => attribute.target === "HP");
    assert.ok(hp);
    assert.equal(hp.enabled, true);
    assert.equal(hp.path, "characters.C0.stats.HP.origin");
    assert.equal(hp.value, 10);
    assert.equal(hp.detail, "上限 20 / 当前 15");
    assert.equal(hp.modeText, "1 点 = +1");

    const late = upgrade.attributes.find((attribute) => attribute.target === "LATE");
    assert.ok(late);
    assert.equal(late.enabled, false);
    assert.equal(late.lockedReason, "需要等级 5");
    assert.equal(late.modeText, "1 点 = 1d4");
  });

  it("等级已处理完但 bonus > 0：canUpgrade = false（余额不构成入口）", () => {
    const truth = progressTruth({ level: { current: 3, upgraded: 3 }, bonus: 9, progression: ALLOC_PROGRESSION });
    const parsed = parseSys(truth.sys.saveData());
    const upgrade = buildActorInjectionProjection(truth, parsed, "C0").upgrade;
    assert.equal(upgrade.pendingLevels, 0);
    assert.equal(upgrade.bonus, 9);
    assert.equal(upgrade.canUpgrade, false);
  });

  it("无进度配置：enabled = false，不进入面板，无加点目标行", () => {
    const truth = progressTruth();
    const parsed = parseSys(truth.sys.saveData());
    const upgrade = buildActorInjectionProjection(truth, parsed, "C0").upgrade;
    assert.equal(upgrade.enabled, false);
    assert.equal(upgrade.canUpgrade, false);
    assert.deepEqual(upgrade.attributes, []);
    assert.equal(upgrade.pendingLevels, 2);
    assert.equal(upgrade.bonus, 6);
  });
});

// ---------------------------------------------------------------------------
// 玩家定位
// ---------------------------------------------------------------------------

describe("actorProjection：玩家定位", () => {
  it("无玩家角色 → null（不回落缺省 CID）", () => {
    const truth = buildTruthStores({
      characters: {
        C1001: buildCharacterState({ cid: "C1001", name: "甲" }),
        C1002: buildCharacterState({ cid: "C1002", name: "乙" }),
      },
    });
    assert.equal(buildPlayerActorProjection(truth, parseSys(truth.sys.saveData())), null);
  });

  it("多个玩家角色 → 取 CID 字典序最小者的投影", () => {
    const truth = buildTruthStores({
      characters: {
        C9: buildCharacterState({ cid: "C9", name: "九", isPlayer: true }),
        C0: buildCharacterState({ cid: "C0", name: "零", isPlayer: true }),
        C1001: buildCharacterState({ cid: "C1001", name: "甲" }),
      },
    });
    const view = buildPlayerActorProjection(truth, parseSys(truth.sys.saveData()));
    assert.ok(view);
    assert.equal(view.cid, "C0");
    assert.equal(view.alive, true);
  });

  it("死者被剔除出联系/唤醒/扩员候选，targetCandidates 保留并标 alive=false；死者自身投影全通道收敛", () => {
    const truth = buildTruthStores({
      sysStructs: {
        varsTemplate: {
          ...ACTION_TEMPLATE_RAW,
          character: {
            ...ACTION_TEMPLATE_RAW.character,
            children: {
              ...ACTION_TEMPLATE_RAW.character.children,
              stats: { children: { HP: { children: { origin: "number", max: "number", current: "number" } } } },
            },
          },
        },
        progression: ALLOC_PROGRESSION,
      },
      world: {
        actions: [buildActionElement(ATTACK)],
        time: defaultWorldTimeInstance(),
      },
      characters: {
        C0: buildCharacterState({
          cid: "C0",
          name: "玩家",
          isPlayer: true,
          alive: true,
          group: 1,
          location: { name: "loc_A", level: 1 },
          timer: CLOCK + 100,
          tools: [{ name: "电话", methods: ["A"], list: ["C1001", "C1002"] }],
        }),
        C1001: buildCharacterState({
          cid: "C1001",
          name: "存活者",
          alive: true,
          group: 1,
          location: { name: "loc_A", level: 1 },
          timer: CLOCK + 100,
        }),
        C1002: buildCharacterState({
          cid: "C1002",
          name: "亡者",
          alive: false,
          group: 0,
          location: { name: "loc_A", level: 1 },
          timer: null,
          channel: 9,
          channel_role: "principal",
          channel_methods: ["A"],
          level: { current: 4, upgraded: 2 },
          bonus: 3,
        }),
        C1003: buildCharacterState({
          cid: "C1003",
          name: "后台存活者",
          alive: true,
          group: 0,
          location: { name: "loc_A", level: 1 },
          timer: CLOCK + 200,
        }),
      },
    });
    const parsed = parseSys(truth.sys.saveData());

    const aliveView = buildActorInjectionProjection(truth, parsed, "C0");
    assert.equal(aliveView.alive, true);
    assert.deepEqual(aliveView.contact.tools[0]!.targets.map((t) => t.cid), ["C1001"]);
    assert.deepEqual(aliveView.contact.reachableCids.map((c) => c.cid), ["C1001", "C1003"]);
    assert.deepEqual(aliveView.contact.publicCandidates.map((c) => c.cid), ["C1001"]);
    assert.deepEqual(aliveView.wake.candidates.map((c) => c.cid), ["C1003"]);
    assert.deepEqual(
      aliveView.actions.targetCandidates.map((c) => ({ cid: c.cid, alive: c.alive })),
      [
        { cid: "C0", alive: true },
        { cid: "C1001", alive: true },
        { cid: "C1002", alive: false },
        { cid: "C1003", alive: true },
      ],
    );

    const deadView = buildActorInjectionProjection(truth, parsed, "C1002");
    assert.equal(deadView.alive, false);
    assert.equal(deadView.contact.available, false);
    assert.deepEqual(deadView.contact.reachableCids, []);
    assert.deepEqual(deadView.contact.publicCandidates, []);
    assert.deepEqual(deadView.wake.candidates, []);
    assert.equal(deadView.channel.canLeave, false);
    assert.deepEqual(deadView.actions.available, []);
    assert.equal(deadView.upgrade.canUpgrade, false);
  });
});
