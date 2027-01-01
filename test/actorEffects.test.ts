import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planActorDecision, type ActorInvitationContext } from "../src/application/actorEffects.js";
import { cleanupChannels } from "../src/application/scheduleEffects.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore, type CharacterState } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { SysStore } from "../src/truth/sysStore.js";
import type { VarChange } from "../src/truth/varChanges.js";
import { WorldStore } from "../src/truth/worldStore.js";
import {
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildVarsTemplate,
  buildWorldTree,
} from "./builders/index.js";
import { DecisionPackageSchema, type DecisionPackage } from "../src/types.js";

// ---------------------------------------------------------------------------
// planActorDecision（unit：draft stores 是纯内存容器，零 IO）——
// 表驱动：同一 DecisionPackage 正常/编辑重放产出相同 effects；标记谱系；邀请应答两分支。
// ---------------------------------------------------------------------------

const DECL = buildVarsTemplate().characterVars;

function makeTruth(specs: (Parameters<typeof buildManifest>[0])[]): TruthStores {
  return {
    world: new WorldStore(buildWorldTree(0)),
    sys: new SysStore(buildSysFile()),
    characters: CharactersStore.fromManifests(specs.map(buildManifest), 0, DECL),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
  };
}

function decision(overrides?: Record<string, unknown>): DecisionPackage {
  return DecisionPackageSchema.parse({ action: "行动", inner: "内心", ...overrides });
}

/** 确定性骰子队列（耗尽抛错——暴露预期外投掷）。 */
function diceQueue(values: number[]): () => number {
  return () => {
    const v = values.shift();
    if (v === undefined) throw new Error("骰子队列耗尽（出现预期外的先攻投掷）");
    return v;
  };
}

/** 倒序反转一组变更（与 gameSession.revertVarChanges 同分发口径）。 */
function revert(truth: TruthStores, changes: readonly VarChange[]): void {
  for (const c of [...changes].reverse()) {
    if (c.path.startsWith("world.")) truth.world.revertChange(c);
    else if (c.path.startsWith("sys.")) truth.sys.revertChange(c);
    else truth.characters.revertChange(c);
  }
}

const trio = () => [
  { id: "C0", name: "玩家", isPlayer: true, timer: 0 },
  { id: "C1001", name: "甲", timer: 0 },
  { id: "C1002", name: "乙", timer: 0 },
];

describe("planActorDecision（同一 DecisionPackage：正常与编辑重放产出相同 effects）", () => {
  it("正常规划确定性：两个相同 draft 同一 pkg → changes 与工作集逐字节一致", () => {
    const pkg = decision({ dialogue: "台词", relations: [{ target: "C0", name: "玩家", impression: "友好" }] });
    const a = makeTruth(trio());
    const b = makeTruth(trio());
    const ea = planActorDecision(a, { cid: "C1001", pkg, stepSeq: 1, rollDice: diceQueue([]) });
    const eb = planActorDecision(b, { cid: "C1001", pkg, stepSeq: 1, rollDice: diceQueue([]) });
    assert.deepEqual(ea.changes, eb.changes);
    assert.deepEqual(a.characters.all(), b.characters.all());
  });

  it("普通行动：relations 落账 + 工作集追加 + acted 置位（效应顺序 = relations → acted → markers → workingset）", () => {
    const truth = makeTruth(trio());
    const pkg = decision({ relations: [{ target: "C0", name: "玩家" }] });
    const { changes } = planActorDecision(truth, { cid: "C1001", pkg, stepSeq: 1, rollDice: diceQueue([]) });
    assert.deepEqual(
      changes.map((c) => c.path),
      ["characters.C1001.relations.0", "characters.C1001.acted", "characters.C1001.workingset"],
    );
    assert.equal(truth.characters.get("C1001").acted, true);
    assert.deepEqual(truth.characters.get("C1001").relations, [{ cid: "C0", name: "玩家" }]);
    assert.deepEqual(truth.characters.get("C1001").workingset, [{ seq: 1, action: "行动", inner: "内心" }]);
  });
});

describe("planActorDecision（标记谱系：程序即时执行，全走 VarChange）", () => {
  it("gm_request：立 gm_trigger + 触发批 = 当前先攻值（无先攻 → 哨兵批）", () => {
    const withInit = makeTruth([{ id: "C1001", initiative: { value: 12, group: 1 }, group: 1 }]);
    const r1 = planActorDecision(withInit, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "gm_request" }] }),
      rollDice: diceQueue([]),
    });
    assert.equal(withInit.sys.counters.gm_trigger, true);
    assert.equal(withInit.sys.counters.gm_trigger_batch, 12);
    assert.ok(r1.changes.some((c) => c.path === "sys.gm_trigger" && c.after === true));

    const noInit = makeTruth([{ id: "C1001" }]);
    planActorDecision(noInit, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "gm_request" }] }),
      rollDice: diceQueue([]),
    });
    assert.equal(noInit.sys.counters.gm_trigger_batch, -Number.MAX_SAFE_INTEGER);
  });

  it("leave 非频道持有者 → 拒绝该步（明确错误，不静默忽略）", () => {
    const truth = makeTruth([{ id: "C1001", group: 1, timer: 0 }]);
    assert.throws(
      () =>
        planActorDecision(truth, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "leave" }] }),
          rollDice: diceQueue([]),
        }),
      /只对频道持有者有效/,
    );
  });

  it("频道 guest 本地 leave：清频道 + group 立即回原组，timer/appearance/acted 不变", () => {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, group: 1, initiative: { value: 10, group: 1 } },
      {
        id: "C1001",
        timer: 0,
        group: 1,
        channel: 2,
        initiative: { value: 20, group: 1 },
      },
    ]);
    truth.characters.setVars("C1001", { channel_role: "guest", channel_methods: ["A"], appearance: true });
    planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "leave" }] }),
      rollDice: diceQueue([]), // 同地同 timer：rederive 复用已存先攻，不重投
    });
    const s = truth.characters.get("C1001");
    assert.equal(s.channel, null);
    assert.equal(s.channel_role, null);
    assert.deepEqual(s.channel_methods, []);
    assert.equal(s.group, 1, "本地 leave：同地同 timer 立即重派生回原组");
    assert.equal(s.timer, 0, "timer 不变");
    assert.equal(s.appearance, true, "在场位不变");
    assert.equal(s.acted, true, "acted 只由普通行动置位，leave 不重置");
    assert.notEqual(truth.sys.counters.gm_trigger, true);
  });

  it("单人频道持有者（group=0）leave：按本地处理，timer 不变、不被置 null，group 仍 0", () => {
    const truth = makeTruth([
      { id: "C1001", timer: 0, group: 0, channel: 2 },
    ]);
    truth.characters.setVars("C1001", { channel_role: "guest", channel_methods: ["A"], appearance: true });
    planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "leave" }] }),
      rollDice: diceQueue([]), // 单人 group=0：rederive 无组可投
    });
    const s = truth.characters.get("C1001");
    assert.equal(s.channel, null);
    assert.equal(s.group, 0, "单人仍为 0");
    assert.equal(s.timer, 0, "本地处理：timer 保持原值，不被置 null");
    assert.equal(s.appearance, true, "本地处理：在场位不冻结");
  });

  it("频道 guest 异地 leave：清频道 + group=0 + timer=null + appearance=false，acted 不重置", () => {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, group: 1, initiative: { value: 30, group: 1 } },
      {
        id: "C1001",
        timer: 60,
        group: 1,
        channel: 2,
        location: { name: "loc_B", level: 1 },
        initiative: { value: 10, group: 1 },
      },
    ]);
    truth.characters.setVars("C1001", { channel_role: "guest", channel_methods: ["A"], appearance: true });
    planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "leave" }] }),
      rollDice: diceQueue([]),
    });
    const s = truth.characters.get("C1001");
    assert.equal(s.channel, null);
    assert.equal(s.group, 0);
    assert.equal(s.timer, null);
    assert.equal(s.appearance, false);
    assert.equal(s.acted, true, "leave 不重置 acted");
  });

  it("频道 principal 异地 leave：清同频道全体频道字段，其他 holder 的 group/timer/appearance 不变", () => {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, group: 1, initiative: { value: 30, group: 1 } },
      {
        id: "C1001",
        timer: 60,
        group: 1,
        channel: 5,
        location: { name: "loc_B", level: 1 },
        initiative: { value: 10, group: 1 },
      },
      {
        id: "C1002",
        timer: 30,
        group: 2,
        channel: 5,
        location: { name: "loc_B", level: 1 },
        initiative: { value: 20, group: 2 },
      },
    ]);
    truth.characters.setVars("C1001", { channel_role: "principal", channel_methods: ["A", "V"], appearance: true });
    truth.characters.setVars("C1002", { channel_role: "guest", channel_methods: ["A"], appearance: true });
    planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "leave" }] }),
      rollDice: diceQueue([]),
    });
    const principal = truth.characters.get("C1001");
    assert.equal(principal.channel, null);
    assert.equal(principal.group, 0);
    assert.equal(principal.timer, null);
    assert.equal(principal.appearance, false);
    const guest = truth.characters.get("C1002");
    assert.equal(guest.channel, null, "principal 离开清同频道全体频道字段");
    assert.equal(guest.channel_role, null);
    assert.deepEqual(guest.channel_methods, []);
    assert.equal(guest.group, 2, "其他 holder 的 group 不动");
    assert.equal(guest.timer, 30, "其他 holder 的 timer 不动");
    assert.equal(guest.appearance, true, "其他 holder 的在场位不动");
  });

  it("contact：邀请者与全部目标分配同一新频道（role=principal、methods=全局交集）+ 立 GM 触发", () => {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      {
        id: "C1001",
        name: "甲",
        timer: 0,
        tools: [{ name: "电话", methods: ["A", "V"], list: ["@C0", "C1002"] }],
      },
      { id: "C1002", name: "乙", timer: 0, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
    ]);
    truth.characters.setVars("C1002", { channel: 7 }); // 现有最大频道 7 → 新频道 8
    const { changes } = planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "contact", tool: "电话", targets: ["@C0", "C1002"] }] }),
      rollDice: diceQueue([]),
    });
    for (const cid of ["C1001", "C0", "C1002"]) {
      const s = truth.characters.get(cid);
      assert.equal(s.channel, 8, `${cid} 入新频道（max+1，@ 前缀目标已归一化）`);
      assert.equal(s.channel_role, "principal", cid);
      assert.deepEqual(s.channel_methods, ["A", "V"], cid);
    }
    assert.equal(truth.sys.counters.gm_trigger, true, "contact 触发 GM 立即激活");
  });

  it("游离 confirm（非应答步）：忽略", () => {
    const truth = makeTruth([{ id: "C1001" }]);
    const { changes } = planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "confirm" }] }),
      rollDice: diceQueue([]),
    });
    assert.deepEqual(changes.map((c) => c.path), ["characters.C1001.acted", "characters.C1001.workingset"]);
  });
});

describe("contact 解析与校验（工具/list/交集/拒绝）", () => {
  type ToolSpec = { name: string; methods: ("A" | "V")[]; list: string[] };
  const CALL: ToolSpec = { name: "电话", methods: ["A", "V"], list: ["C0", "C1002"] };
  function specs(overrides?: {
    inviter?: ToolSpec[];
    target?: ToolSpec[];
    target2?: ToolSpec[];
  }): Parameters<typeof buildManifest>[0][] {
    return [
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, tools: [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1001", name: "甲", timer: 0, tools: overrides?.inviter ?? [CALL] },
      { id: "C1002", name: "乙", timer: 0, tools: overrides?.target ?? [{ name: "接听", methods: ["A", "V"], list: [] }] },
      { id: "C1003", name: "丙", timer: 0, tools: overrides?.target2 ?? [{ name: "接听", methods: ["A", "V"], list: [] }] },
    ];
  }
  const contact = (tool: string, targets: string[]) => decision({ markers: [{ type: "contact", tool, targets }] });

  it("邀请者没有同名工具 → 整步拒绝，且不产生通知/频道", () => {
    const truth = makeTruth(specs());
    assert.throws(
      () => planActorDecision(truth, { cid: "C1001", pkg: contact("视频", ["C0"]), rollDice: diceQueue([]) }),
      /没有名为「视频」的工具/,
    );
    assert.deepEqual(truth.characters.get("C1001").workingset, [], "非法联系不留工作集");
    assert.equal(truth.characters.get("C1001").channel, null);
    assert.notEqual(truth.sys.counters.gm_trigger, true);
  });

  it("目标不在邀请者工具的 list 中 / 目标不存在 → 拒绝", () => {
    const notListed = makeTruth(specs({ inviter: [{ ...CALL, list: ["C0"] }] }));
    assert.throws(
      () => planActorDecision(notListed, { cid: "C1001", pkg: contact("电话", ["C1002"]), rollDice: diceQueue([]) }),
      /不在工具「电话」的 list 中/,
    );
    const unknown = makeTruth(specs({ inviter: [{ ...CALL, list: ["C0", "C9999"] }] }));
    assert.throws(
      () => planActorDecision(unknown, { cid: "C1001", pkg: contact("电话", ["C9999"]), rollDice: diceQueue([]) }),
      /目标 @C9999 不存在/,
    );
  });

  it("targets 归一化（去 @/去重/去自己）；归一化后为空 → 拒绝", () => {
    const truth = makeTruth(specs());
    planActorDecision(truth, {
      cid: "C1001",
      pkg: contact("电话", ["@C0", "C0", "C1001"]),
      rollDice: diceQueue([]),
    });
    assert.equal(truth.characters.get("C0").channel, 1, "去 @/去重后仅 C0 入频道");
    assert.equal(truth.characters.get("C1001").channel_role, "principal");
    assert.equal(truth.characters.get("C1001").workingset[0]?.contact, "【系统通知】@C1001 通过「电话」联系 @C0");
    assert.equal(truth.characters.get("C0").pending_invitation?.kind, "contact");
    assert.equal(truth.characters.get("C0").pending_invitation?.armed, false);

    const empty = makeTruth(specs());
    assert.throws(
      () => planActorDecision(empty, { cid: "C1001", pkg: contact("电话", ["C1001"]), rollDice: diceQueue([]) }),
      /目标列表归一化后为空/,
    );
  });

  it("目标没有任何方法与邀请者工具交集 → 拒绝", () => {
    const truth = makeTruth(
      specs({
        inviter: [{ name: "电话", methods: ["A"], list: ["C1002"] }],
        target: [{ name: "短信", methods: ["V"], list: [] }],
      }),
    );
    assert.throws(
      () => planActorDecision(truth, { cid: "C1001", pkg: contact("电话", ["C1002"]), rollDice: diceQueue([]) }),
      /没有与工具「电话」方法交集非空的工具/,
    );
  });

  it("全局交集为空 → 拒绝（各目标分别有交集但无共同方法）", () => {
    const truth = makeTruth(
      specs({
        inviter: [{ name: "电话", methods: ["A", "V"], list: ["C1002", "C1003"] }],
        target: [{ name: "语音", methods: ["A"], list: [] }],
        target2: [{ name: "视频", methods: ["V"], list: [] }],
      }),
    );
    assert.throws(
      () => planActorDecision(truth, { cid: "C1001", pkg: contact("电话", ["C1002", "C1003"]), rollDice: diceQueue([]) }),
      /频道方法交集为空/,
    );
  });

  it("目标多工具：取交集最大者，平手按工具名升序；methods = 全局交集", () => {
    const tie = makeTruth(
      specs({
        target: [
          { name: "b", methods: ["A"], list: [] },
          { name: "a", methods: ["V"], list: [] },
        ],
      }),
    );
    planActorDecision(tie, { cid: "C1001", pkg: contact("电话", ["C1002"]), rollDice: diceQueue([]) });
    assert.deepEqual(tie.characters.get("C1002").channel_methods, ["V"], "平手选工具名升序的 a（仅 V 交集）");

    const bigger = makeTruth(
      specs({
        target: [
          { name: "a", methods: ["A"], list: [] },
          { name: "b", methods: ["A", "V"], list: [] },
        ],
      }),
    );
    planActorDecision(bigger, { cid: "C1001", pkg: contact("电话", ["C1002"]), rollDice: diceQueue([]) });
    assert.deepEqual(bigger.characters.get("C1002").channel_methods, ["A", "V"], "取交集最大者 b");
  });
});

describe("planActorDecision（wake：同地后台目标 + 接受/拒绝复用邀请）", () => {
  function wakeTruth(overrides?: {
    actor?: Partial<Parameters<typeof buildManifest>[0]>;
    target?: Partial<Parameters<typeof buildManifest>[0]>;
  }) {
    return makeTruth([
      {
        id: "C1001",
        name: "甲",
        timer: 0,
        location: { name: "loc_A", level: 1 },
        ...overrides?.actor,
      },
      {
        id: "C1002",
        name: "乙",
        timer: 60,
        location: { name: "loc_A", level: 1 },
        ...overrides?.target,
      },
    ]);
  }

  it("合法唤醒：目标 timer=clock、group/频道/acted 不变、不触发 GM、不生成通知", () => {
    const truth = wakeTruth();
    truth.characters.setVars("C1002", { appearance: false });
    const effects = planActorDecision(truth, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
      rollDice: diceQueue([]),
    });
    assert.deepEqual(effects.wake, [{ target: "C1002", preWakeTimer: 60 }]);
    const target = truth.characters.get("C1002");
    assert.equal(target.timer, 0, "timer 归当前时钟（clock=0）");
    assert.equal(target.group, 0, "group 不变");
    assert.equal(target.channel, null, "不分配频道");
    assert.equal(target.appearance, false, "入场位仍由目标应答步处理");
    assert.equal(target.acted, false, "唤醒本身不置 acted");
    assert.equal(truth.sys.counters.gm_trigger, false, "wake 不触发 GM");
    const c1001Ws = truth.characters.get("C1001").workingset;
    assert.equal(c1001Ws.length, 1);
    assert.equal(c1001Ws[0]?.contact, undefined);
    assert.equal(c1001Ws[0]?.leave, undefined);
    assert.equal(c1001Ws[0]?.gm_request, undefined);
    assert.deepEqual(target.pending_invitation, {
      kind: "wake",
      contact_seq: 1,
      inviter: "C1001",
      tool: "",
      mode: null,
      public_cids: [],
      pre_wake_timer: 60,
      armed: true,
    });
  });

  it("非法唤醒整步拒绝：不同地 / 前台 / 当前组 / 持频道 / 自己 / 未知", () => {
    const different = wakeTruth({ target: { location: { name: "loc_B", level: 1 } } });
    assert.throws(
      () =>
        planActorDecision(different, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
          rollDice: diceQueue([]),
        }),
      /不在同一地点/,
    );
    // 同名末级地点但末级坐标不同（两个区域的“酒馆”）→ 不视为同地，拒绝唤醒
    const sameNameDifferentCoords = wakeTruth({
      actor: { location: { name: "酒馆", coords: [{ map_id: "region_a", x: 10, y: 20, regions: [] }] } as never },
      target: { location: { name: "酒馆", coords: [{ map_id: "region_b", x: 10, y: 20, regions: [] }] } as never },
    });
    assert.throws(
      () =>
        planActorDecision(sameNameDifferentCoords, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
          rollDice: diceQueue([]),
        }),
      /不在同一地点/,
    );
    // 同坐标同名（室内同室）→ 允许唤醒
    const sameCoords = wakeTruth({
      actor: { location: { name: "酒馆", coords: [{ map_id: "a", x: 10, y: 20, regions: [] }] } as never },
      target: { location: { name: "酒馆", coords: [{ map_id: "a", x: 10, y: 20, regions: [] }] } as never },
    });
    const allowed = planActorDecision(sameCoords, {
      cid: "C1001",
      pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
      rollDice: diceQueue([]),
    });
    assert.deepEqual(allowed.wake, [{ target: "C1002", preWakeTimer: 60 }]);
    const foreground = wakeTruth({ target: { timer: 0 } });
    assert.throws(
      () =>
        planActorDecision(foreground, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
          rollDice: diceQueue([]),
        }),
      /不在后台/,
    );
    const sameGroup = wakeTruth({ actor: { group: 5 }, target: { group: 5 } });
    assert.throws(
      () =>
        planActorDecision(sameGroup, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
          rollDice: diceQueue([]),
        }),
      /当前组/,
    );
    const channel = wakeTruth({ target: { channel: 3 } });
    assert.throws(
      () =>
        planActorDecision(channel, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1002" }] }),
          rollDice: diceQueue([]),
        }),
      /远程通话|频道/,
    );
    const self = wakeTruth();
    assert.throws(
      () =>
        planActorDecision(self, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C1001" }] }),
          rollDice: diceQueue([]),
        }),
      /自己/,
    );
    const unknown = wakeTruth();
    assert.throws(
      () =>
        planActorDecision(unknown, {
          cid: "C1001",
          pkg: decision({ markers: [{ type: "wake", target: "C9999" }] }),
          rollDice: diceQueue([]),
        }),
      /不存在/,
    );
    // 非法唤醒不留工作集/真相变更
    assert.deepEqual(unknown.characters.get("C1001").workingset, []);
    assert.equal(unknown.characters.get("C1002").timer, 60);
  });

  it("接受：并入邀请者组、timer=clock、appearance=true、acted=true、无频道", () => {
    const truth = wakeTruth();
    truth.archive.append({ seq: 1, kind: "character:C1001", result: {}, changes: { setup: [], effects: [] } });
    // 唤醒步已把目标 timer 置 0、进入应答；模拟应答步 setup 的在场位
    truth.characters.setVars("C1002", { timer: 0, appearance: true });
    const invitation: ActorInvitationContext = {
      kind: "wake",
      contactSeq: 1,
      inviter: "C1001",
      tool: "",
      preInviteTimer: 60,
    };
    planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ markers: [{ type: "confirm" }] }),
      invitation,
      rollDice: diceQueue([10, 8]),
    });
    const invitee = truth.characters.get("C1002");
    const inviter = truth.characters.get("C1001");
    assert.notEqual(invitee.group, 0);
    assert.equal(inviter.group, invitee.group, "并入邀请者组");
    assert.deepEqual(inviter.initiative, { value: 15, group: invitee.group });
    assert.equal(invitee.timer, 0, "timer 归当前时钟");
    assert.equal(invitee.appearance, true, "入组在场位置位");
    assert.equal(invitee.acted, true, "接受算已行动");
    assert.equal(invitee.channel, null, "wake 不分配频道");
    assert.equal(invitee.channel_role, null);
  });

  it("拒绝：恢复 preWakeTimer、group 不变、不清频道/不调用频道清理", () => {
    const truth = wakeTruth();
    // 旁证：另一组同地频道持有者若被 cleanupChannels 扫到会被清；wake 拒绝绝不能触发它
    truth.characters.setVars("C1001", { channel: 1, channel_role: "principal", channel_methods: ["A"] });
    // 目标当前 timer=0（唤醒后）、组 7、appearance=true（若被前台弹出）
    truth.characters.setVars("C1002", { timer: 0, group: 7, appearance: true });
    truth.archive.append({ seq: 1, kind: "character:C1001", result: {}, changes: { setup: [], effects: [] } });
    const invitation: ActorInvitationContext = {
      kind: "wake",
      contactSeq: 1,
      inviter: "C1001",
      tool: "",
      preInviteTimer: 60,
    };
    planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ dialogue: "我还不想动。" }),
      invitation,
      rollDice: diceQueue([]),
    });
    const target = truth.characters.get("C1002");
    assert.equal(target.timer, 60, "恢复 preWakeTimer");
    assert.equal(target.group, 7, "group 不变");
    assert.equal(target.channel, null, "目标本无频道");
    assert.equal(target.appearance, false, "拒绝后回到后台");
    assert.equal(target.acted, false, "拒绝不计入已行动");
    assert.equal(truth.characters.get("C1001").channel, 1, "wake 拒绝不清理任何频道");
    assert.deepEqual(truth.characters.get("C1001").channel_methods, ["A"]);
  });
});

describe("planActorDecision（邀请应答：confirm 接受 / 拒绝两分支）", () => {
  /** 带 contact 步（seq1，C1001 发起）的 draft：C1001 单人，C1002 远程受邀。 */
  function inviteTruth() {
    const truth = makeTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 100, location: { name: "loc_A", level: 1 } },
      { id: "C1001", name: "甲", timer: 0, channel: 1, location: { name: "loc_A", level: 1 } },
      { id: "C1002", name: "乙", timer: 60, channel: 1, location: { name: "loc_B", level: 1 } },
    ]);
    truth.characters.setVars("C1001", { channel_role: "principal", channel_methods: ["A", "V"], appearance: true });
    truth.characters.setVars("C1002", { channel_role: "principal", channel_methods: ["A", "V"] });
    truth.archive.append({
      seq: 1,
      kind: "character:C1001",
      result: {},
      changes: { setup: [], effects: [] },
    });
    return truth;
  }
  const invitation: ActorInvitationContext = { contactSeq: 1, inviter: "C1001", tool: "电话", preInviteTimer: 60 };

  it("confirm 接受：单人邀请者配对成新组并补投、受邀者远程 -1、timer 归当前时钟（立即到期）、计入已行动", () => {
    const truth = inviteTruth();
    planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ markers: [{ type: "confirm" }] }),
      invitation,
      rollDice: diceQueue([10, 8]), // 邀请者 10+5=15；受邀者 8+5=13，远程 -1 → 12
    });
    const invitee = truth.characters.get("C1002");
    const inviter = truth.characters.get("C1001");
    assert.notEqual(invitee.group, 0);
    assert.equal(inviter.group, invitee.group, "配对成同一新组");
    assert.deepEqual(inviter.initiative, { value: 15, group: invitee.group });
    assert.deepEqual(invitee.initiative, { value: 12, group: invitee.group });
    assert.equal(invitee.timer, 0);
    assert.equal(invitee.acted, true, "首轮回复计入已行动");
  });

  it("先攻投掷经统一 rollDice 入口：每次收到 face 20（无裸调 DicePort）", () => {
    const truth = inviteTruth();
    const faces: number[] = [];
    const queue = [10, 8];
    planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ markers: [{ type: "confirm" }] }),
      invitation,
      rollDice: (face) => {
        faces.push(face);
        const v = queue.shift();
        if (v === undefined) throw new Error("骰子队列耗尽");
        return v;
      },
    });
    assert.deepEqual(faces, [20, 20], "邀请者补投 + 受邀者先攻各一次 d20");
    assert.deepEqual(truth.characters.get("C1001").initiative, {
      value: 15,
      group: truth.characters.get("C1002").group,
    });
    assert.deepEqual(truth.characters.get("C1002").initiative, {
      value: 12,
      group: truth.characters.get("C1002").group,
    });
  });

  it("拒绝：timer 还原邀请前值 + 失去频道；全体持有者同地 → 频道自动清除；不计入已行动", () => {
    const truth = inviteTruth();
    // 双方都在 loc_A（同地）→ 拒绝后持有者只剩 C1001 且同地 → 频道清理 pass 全清
    truth.characters.setVars("C1002", { location: { name: "loc_A" } });
    planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ dialogue: "走不开。" }),
      invitation,
      rollDice: diceQueue([]),
    });
    const s = truth.characters.get("C1002");
    assert.equal(s.timer, 60, "timer 还原邀请前值");
    assert.equal(s.channel, null);
    assert.equal(s.channel_role, null, "拒绝路径同时清频道角色");
    assert.deepEqual(s.channel_methods, [], "拒绝路径同时清频道方法");
    assert.equal(s.acted, false, "拒绝回复不计入已行动");
    assert.equal(truth.characters.get("C1001").channel, null, "全体持有者同地 → 频道全清");
  });

  it("应答重放等价：接受后反转再按拒绝重放 = 全新拒绝规划", () => {
    const pkg = decision({ dialogue: "走不开。" });
    const replayed = inviteTruth();
    const accepted = planActorDecision(replayed, {
      cid: "C1002",
      pkg: decision({ markers: [{ type: "confirm" }] }),
      invitation,
      rollDice: diceQueue([10, 8]),
    });
    revert(replayed, accepted.changes);
    const replayEffects = planActorDecision(replayed, { cid: "C1002", pkg, invitation, rollDice: diceQueue([]) });

    const fresh = inviteTruth();
    const freshEffects = planActorDecision(fresh, { cid: "C1002", pkg, invitation, rollDice: diceQueue([]) });
    assert.deepEqual(replayEffects.changes, freshEffects.changes);
    assert.deepEqual(replayed.characters.all(), fresh.characters.all());
  });
});

describe("planActorDecision（邀请应答：public 扩员）", () => {
  /**
   * 邀请场景：C1001 邀请者（组 5 / loc_A / timer 0 / 频道 1），
   * C1002 受邀者（组 7 / loc_B / timer 60 / 频道 1）；contact 步 seq1 已在档。
   */
  function contactTruth(extra: Parameters<typeof buildManifest>[0][] = []): TruthStores {
    const truth = makeTruth([
      { id: "C1001", name: "甲", timer: 0, group: 5, location: { name: "loc_A", level: 1 }, channel: 1 },
      { id: "C1002", name: "乙", timer: 60, group: 7, location: { name: "loc_B", level: 1 }, channel: 1 },
      ...extra,
    ]);
    truth.characters.setVars("C1001", { channel_role: "principal", channel_methods: ["A", "V"], appearance: true });
    truth.characters.setVars("C1002", { channel_role: "principal", channel_methods: ["A", "V"] });
    truth.archive.append({ seq: 1, kind: "character:C1001", result: {}, changes: { setup: [], effects: [] } });
    return truth;
  }

  const inviterCtx = (overrides: Partial<ActorInvitationContext> = {}): ActorInvitationContext => ({
    kind: "contact",
    contactSeq: 1,
    inviter: "C1001",
    tool: "电话",
    preInviteTimer: 60,
    mode: "private",
    channel: 1,
    methods: ["A", "V"],
    ...overrides,
  });

  function accept(
    truth: TruthStores,
    invitation: ActorInvitationContext,
    confirm: Record<string, unknown> = { type: "confirm" },
    dice: number[] = [10, 8],
  ) {
    return planActorDecision(truth, {
      cid: "C1002",
      pkg: decision({ markers: [confirm] }),
      invitation,
      rollDice: diceQueue(dice),
    });
  }

  it("两侧默认 private：不扩员（同组/同地/同时钟成员保持无频道）", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(truth, inviterCtx());
    assert.equal(truth.characters.get("C1003").channel, null, "邀请者侧不扩");
    assert.equal(truth.characters.get("C1004").channel, null, "被邀请者侧不扩");
    assert.equal(truth.characters.get("C1004").group, 7);
    assert.equal(truth.characters.get("C1002").group, 5, "受邀者照常入组");
  });

  it("邀请者侧 public：同组同地同时钟成员变 guest，channel/methods 一致，group/timer/appearance/acted 不动", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 0, group: 5, location: { name: "loc_C", level: 1 } }, // 不同地
      { id: "C1005", timer: 5, group: 5, location: { name: "loc_A", level: 1 } }, // 不同 timer
      { id: "C1006", timer: 0, group: 5, location: { name: "loc_A", level: 1 }, channel: 2 }, // 已持频道
    ]);
    accept(truth, inviterCtx({ mode: "public" }));
    const guest = truth.characters.get("C1003");
    assert.equal(guest.channel, 1);
    assert.equal(guest.channel_role, "guest");
    assert.deepEqual(guest.channel_methods, ["A", "V"]);
    assert.equal(guest.group, 5, "group 不动");
    assert.equal(guest.timer, 0, "timer 不动");
    assert.equal(guest.appearance, false, "appearance 不动");
    assert.equal(guest.acted, false, "acted 不动");
    assert.equal(truth.characters.get("C1004").channel, null, "不同地不扩");
    assert.equal(truth.characters.get("C1005").channel, null, "不同 timer 不扩");
    assert.equal(truth.characters.get("C1006").channel, 2, "已持频道不覆盖");
    assert.equal(truth.characters.get("C1002").group, 5, "受邀者照常入组");
    assert.equal(guest.workingset.length, 0, "guest 不生成额外工作集条目");
    assert.equal(truth.characters.get("C1002").workingset.length, 1);
  });

  it("被邀请者侧 public：原组同地同时钟成员随其并入邀请者组（timer=clock / appearance / acted / initiative 补投）", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
      { id: "C1004", timer: 60, group: 7, location: { name: "loc_C", level: 1 } }, // 不同地
      { id: "C1005", timer: 55, group: 7, location: { name: "loc_B", level: 1 } }, // 不同 timer
      { id: "C1006", timer: 60, group: 7, location: { name: "loc_B", level: 1 }, channel: 2 }, // 已持频道
    ]);
    accept(truth, inviterCtx(), { type: "confirm", mode: "public" }, [10, 8]);
    const guest = truth.characters.get("C1003");
    assert.equal(guest.channel, 1);
    assert.equal(guest.channel_role, "guest");
    assert.deepEqual(guest.channel_methods, ["A", "V"]);
    assert.equal(guest.group, 5, "并入邀请者组");
    assert.equal(guest.timer, 0, "timer 归当前时钟");
    assert.equal(guest.appearance, true, "入组在场位置位");
    assert.equal(guest.acted, false, "guest 不计入已行动");
    assert.deepEqual(guest.initiative, { value: 12, group: 5 }, "8 + reaction 5 - 远程 1");
    for (const cid of ["C1004", "C1005", "C1006"]) {
      assert.equal(truth.characters.get(cid).group, 7, `${cid} 不扩`);
      assert.equal(truth.characters.get(cid).channel, cid === "C1006" ? 2 : null, cid);
    }
    const target = truth.characters.get("C1002");
    assert.equal(target.channel_role, "principal", "target 自己不被重复加为 guest");
    assert.deepEqual(target.initiative, { value: 14, group: 5 }, "10 + reaction 5 - 远程 1");
  });

  it("双侧 public：两侧各自扩员（模式不必一致）", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(truth, inviterCtx({ mode: "public" }), { type: "confirm", mode: "public" }, [7, 11]);
    const inviterGuest = truth.characters.get("C1003");
    assert.equal(inviterGuest.channel_role, "guest");
    assert.equal(inviterGuest.group, 5);
    assert.equal(inviterGuest.timer, 0);
    const inviteeGuest = truth.characters.get("C1004");
    assert.equal(inviteeGuest.channel_role, "guest");
    assert.equal(inviteeGuest.group, 5);
    assert.equal(inviteeGuest.timer, 0);
    assert.equal(inviteeGuest.appearance, true);
    assert.equal(inviteeGuest.acted, false);
    assert.deepEqual(inviteeGuest.initiative, { value: 15, group: 5 }, "11 + reaction 5 - 远程 1");
  });

  it("一侧 private 一侧 public：contact private + confirm public 只扩被邀请者侧", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(truth, inviterCtx(), { type: "confirm", mode: "public" }, [10, 8]);
    assert.equal(truth.characters.get("C1003").channel, null, "邀请者侧保持 private");
    assert.equal(truth.characters.get("C1004").channel_role, "guest");
  });

  it("一侧 private 一侧 public：contact public + confirm 默认 private 只扩邀请者侧", () => {
    const truth = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(truth, inviterCtx({ mode: "public" }));
    assert.equal(truth.characters.get("C1003").channel_role, "guest");
    assert.equal(truth.characters.get("C1004").group, 7, "被邀请者侧默认 private");
    assert.equal(truth.characters.get("C1004").channel, null);
  });

  it("publicCids 子集 + 归一化去重：只扩显式子集（缺省 = 全员另测）", () => {
    const inviterSide = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
      { id: "C1004", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
    ]);
    accept(inviterSide, inviterCtx({ mode: "public", publicCids: ["@C1003", "C1003"] }));
    assert.equal(inviterSide.characters.get("C1003").channel_role, "guest");
    assert.equal(inviterSide.characters.get("C1004").channel, null, "未列入子集不扩");

    const inviteeSide = contactTruth([
      { id: "C1003", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
      { id: "C1005", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(
      inviteeSide,
      inviterCtx(),
      { type: "confirm", mode: "public", publicCids: ["C1005"] },
      [10, 8],
    );
    assert.equal(inviteeSide.characters.get("C1005").channel_role, "guest");
    assert.equal(inviteeSide.characters.get("C1003").group, 7, "未列入子集不扩");
    assert.equal(inviteeSide.characters.get("C1003").channel, null);
  });

  it("publicCids 非法 CID（不在该侧合格集）→ 拒绝该步且零变异", () => {
    const badInviter = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
    ]);
    assert.throws(
      () => accept(badInviter, inviterCtx({ mode: "public", publicCids: ["C9999"] })),
      /publicCids|邀请者侧/,
    );
    assert.equal(badInviter.characters.get("C1002").group, 7, "目标未入组");
    assert.equal(badInviter.characters.get("C1003").channel, null);

    const badInvitee = contactTruth([
      { id: "C1003", timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
      { id: "C1004", timer: 55, group: 7, location: { name: "loc_B", level: 1 } }, // 不同 timer
    ]);
    assert.throws(
      () => accept(badInvitee, inviterCtx(), { type: "confirm", mode: "public", publicCids: ["C1004"] }),
      /publicCids|被邀请者侧/,
    );
    assert.equal(badInvitee.characters.get("C1002").group, 7, "拒绝时目标未入组");
    assert.equal(badInvitee.characters.get("C1003").channel, null);
  });

  it("player 作为 guest 与其他角色同构（邀请者侧/被邀请者侧）", () => {
    const inviterSide = contactTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
    ]);
    accept(inviterSide, inviterCtx({ mode: "public" }));
    const player = inviterSide.characters.get("C0");
    assert.equal(player.channel, 1);
    assert.equal(player.channel_role, "guest");
    assert.deepEqual(player.channel_methods, ["A", "V"]);
    assert.equal(player.group, 5);
    assert.equal(player.timer, 0);

    const inviteeSide = contactTruth([
      { id: "C0", name: "玩家", isPlayer: true, timer: 60, group: 7, location: { name: "loc_B", level: 1 } },
    ]);
    accept(inviteeSide, inviterCtx(), { type: "confirm", mode: "public" }, [10, 8]);
    const playerGuest = inviteeSide.characters.get("C0");
    assert.equal(playerGuest.channel_role, "guest");
    assert.equal(playerGuest.group, 5);
    assert.equal(playerGuest.timer, 0);
    assert.equal(playerGuest.appearance, true);
    assert.equal(playerGuest.acted, false);
  });

  it("频道缺失 = 拒绝该步；上下文未带频道字段时回退邀请者当前频道（旧档重放）", () => {
    const missing = contactTruth([]);
    assert.throws(
      () => accept(missing, inviterCtx({ channel: null, methods: [] })),
      /频道/,
    );
    assert.equal(missing.characters.get("C1002").group, 7, "拒绝时目标未入组");

    const legacy = contactTruth([
      { id: "C1003", timer: 0, group: 5, location: { name: "loc_A", level: 1 } },
    ]);
    const legacyCtx: ActorInvitationContext = {
      kind: "contact",
      contactSeq: 1,
      inviter: "C1001",
      tool: "电话",
      preInviteTimer: 60,
      mode: "public",
    };
    accept(legacy, legacyCtx);
    assert.equal(legacy.characters.get("C1003").channel, 1, "回退邀请者当前频道");
    assert.equal(legacy.characters.get("C1003").channel_role, "guest");
  });
});

describe("cleanupChannels：频道生命周期清理", () => {
  it("全体持有者同地 → channel/channel_role/channel_methods 全清；非持有者不动", () => {
    const truth = makeTruth([
      { id: "C1001", location: { name: "loc_A", level: 1 } },
      { id: "C1002", location: { name: "loc_A", level: 1 } },
      { id: "C1003", location: { name: "loc_B", level: 1 } },
    ]);
    truth.characters.setVars("C1001", { channel: 1, channel_role: "principal", channel_methods: ["A", "V"] });
    truth.characters.setVars("C1002", { channel: 1, channel_role: "guest", channel_methods: ["A"] });

    const changes = cleanupChannels(truth);
    assert.ok(changes.some((change) => change.path === "characters.C1001.channel_role"));
    assert.ok(changes.some((change) => change.path === "characters.C1002.channel_methods"));
    for (const cid of ["C1001", "C1002"]) {
      const state = truth.characters.get(cid);
      assert.equal(state.channel, null, cid);
      assert.equal(state.channel_role, null, cid);
      assert.deepEqual(state.channel_methods, [], cid);
    }
    assert.equal(truth.characters.get("C1003").channel, null, "非持有者本无频道");
  });

  it("持有者分布在多个地点 → 不清理（跨地点频道保持）", () => {
    const truth = makeTruth([
      { id: "C1001", location: { name: "loc_A", level: 1 } },
      { id: "C1002", location: { name: "loc_B", level: 1 } },
    ]);
    truth.characters.setVars("C1001", { channel: 1, channel_role: "principal", channel_methods: ["A"] });
    truth.characters.setVars("C1002", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    assert.deepEqual(cleanupChannels(truth), []);
    assert.equal(truth.characters.get("C1001").channel_role, "principal");
    assert.deepEqual(truth.characters.get("C1002").channel_methods, ["A"]);
  });

  it("持有者同名但末级坐标不同 → 不清理；同坐标同名 → 清理", () => {
    const separated = makeTruth([
      { id: "C1001", location: { name: "酒馆", coords: [{ map_id: "a", x: 10, y: 20, regions: [] }] } as never },
      { id: "C1002", location: { name: "酒馆", coords: [{ map_id: "b", x: 10, y: 20, regions: [] }] } as never },
    ]);
    separated.characters.setVars("C1001", { channel: 1, channel_role: "principal", channel_methods: ["A"] });
    separated.characters.setVars("C1002", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    assert.deepEqual(cleanupChannels(separated), []);
    assert.equal(separated.characters.get("C1001").channel, 1);

    const together = makeTruth([
      { id: "C1001", location: { name: "酒馆", coords: [{ map_id: "a", x: 10, y: 20, regions: [] }] } as never },
      { id: "C1002", location: { name: "酒馆", coords: [{ map_id: "a", x: 10, y: 20, regions: [] }] } as never },
    ]);
    together.characters.setVars("C1001", { channel: 1, channel_role: "principal", channel_methods: ["A"] });
    together.characters.setVars("C1002", { channel: 1, channel_role: "guest", channel_methods: ["A"] });
    assert.ok(cleanupChannels(together).length > 0);
    assert.equal(together.characters.get("C1001").channel, null);
    assert.equal(together.characters.get("C1002").channel, null);
  });
});
