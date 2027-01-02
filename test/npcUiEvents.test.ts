/**
 * NPC 界面事件（unit 套件，零 IO）：
 * - trigger ui_event 目标分流（无目标瞬时广播 / NPC 有 npc 配置写待办 / 无配置静默忽略 / 阵亡忽略 / 玩家目标写待办）；
 * - 待办写盘按稳定 id 去重、同内容幂等、payload 原地替换、绑定键进入 id；
 * - 通用角色可见上下文与切片（严格 TAG 读者视野、不泄露他人角色树与 sys）；
 * - 声明式占位符 pending_ui_events 注入（标题/prompt/载荷/上下文切片/白名单/返回语法/回应指令/同名 pendingId）；
 * - 界面事件响应校验（邀请轮/无待办/漏答/越权/程序字段/公式字段）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProjectionBuilder } from "../src/application/activationContexts.js";
import { validateActorUiEventResponses } from "../src/application/actorEffects.js";
import {
  buildCharacterVisibleContext,
  sliceVisibleContext,
} from "../src/application/statusbarProjection.js";
import { evaluateTriggers } from "../src/application/triggerEffects.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys } from "../src/truth/sysStore.js";
import {
  PendingUiEventSchema,
  makePendingUiEventId,
  parseUiEventGeneratorConfig,
  parseUiEventNpcConfig,
  parseUiEventsRegistry,
} from "../src/vars/uiEvents.js";
import {
  buildCharacterState,
  buildTagsPool,
  buildTruthStores,
  buildWorldTree,
  TEST_VARS_TEMPLATE_RAW,
} from "./builders/index.js";

const sh = (value: unknown) => ({ value, tags: [] as never[] });

const TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      hp: "number",
      A: "number",
      score: { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } },
      secret_hp: "string",
      tasks: {
        array: {
          children: { id: "string", status: "string", note: "string" },
        },
      },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      items: { array: { children: { name: "string", count: "number" } } },
      grade: "string",
      secret_note: "string",
    },
  },
  types: TEST_VARS_TEMPLATE_RAW.types,
};

const NPC_CONFIG = {
  prompt: "请根据可见上下文提交任务结果或放弃。",
  contextPaths: ["world.tasks", "world.hp", "self.items", "self.grade"],
  allowedPaths: ["self.items", "self.grade", "world.tasks.q1.status", "world.hp"],
  returnSyntax: {
    description: "请在 ui_event_responses 中按说明回应。",
    example: { event: "npc_task", vars: { "self.grade": "A" } },
  },
};

const REGISTRY = {
  npc_task: {
    event: "npc_task",
    entry: "npc_task.html",
    title: "任务提交",
    npc: NPC_CONFIG,
  },
  plain_event: {
    event: "plain_event",
    entry: "plain_event.html",
  },
};

function trigger(
  id: string,
  branches: Array<{ id?: string; conditions: string[] }>,
  effects: Array<Record<string, unknown>>,
  bindings?: Array<{ var: string; source: string }>,
) {
  return {
    id,
    name: id,
    ...(bindings !== undefined ? { bindings } : {}),
    branches,
    effects,
  };
}

function makeTruth(options?: {
  triggers?: unknown[];
  uiEventsRegistry?: unknown;
  pending?: unknown[];
}) {
  const characters = {
    C0: buildCharacterState({
      cid: "C0",
      name: "玩家",
      isPlayer: true,
      location: { name: "loc_A", level: 1 },
      vars: {
        attachtags: sh(["vis"]),
        has_tag: buildTagsPool(["vis"], { cid: "C0", locationName: "loc_A", channel: null }),
        grade: sh("C"),
        items: [],
        secret_note: { value: "玩家秘密", tags: [["secret"]] as never[] },
      },
    }),
    C1: buildCharacterState({
      cid: "C1",
      name: "甲",
      isPlayer: false,
      alive: true,
      location: { name: "loc_A", level: 1 },
      vars: {
        attachtags: sh(["vis"]),
        has_tag: buildTagsPool(["vis"], { cid: "C1", locationName: "loc_A", channel: null }),
        grade: { value: "F", tags: [["vis"]] as never[] },
        items: [
          {
            name: { value: "木剑", tags: [["vis"]] as never[] },
            count: { value: 1, tags: [] as never[] },
          },
          {
            name: { value: "隐藏物品", tags: [["secret"]] as never[] },
            count: { value: 2, tags: [] as never[] },
          },
        ],
        secret_note: { value: "甲的隐藏笔记", tags: [["secret"]] as never[] },
      },
    }),
    C2: buildCharacterState({
      cid: "C2",
      name: "乙",
      isPlayer: false,
      alive: false,
      location: { name: "loc_A", level: 1 },
      vars: {
        attachtags: sh(["vis"]),
        has_tag: buildTagsPool(["vis"], { cid: "C2", locationName: "loc_A", channel: null }),
        grade: sh("D"),
        items: [],
        secret_note: { value: "乙的隐藏笔记", tags: [["secret"]] as never[] },
      },
    }),
  };
  const world = {
    ...buildWorldTree(0),
    hp: { value: 10, tags: [["vis"]] as never[] },
    A: { value: 1, tags: [] as never[] },
    score: { value: 20, tags: [] as never[] },
    secret_hp: { value: "99", tags: [["secret"]] as never[] },
    tasks: [
      {
        id: { value: "q1", tags: [["vis"]] as never[] },
        status: { value: "open", tags: [["vis"]] as never[] },
        note: { value: "隐藏任务备注", tags: [["secret"]] as never[] },
      },
    ],
  };
  return buildTruthStores({
    characters,
    world,
    sysStructs: {
      varsTemplate: TEMPLATE_RAW,
      triggers: options?.triggers ?? [],
      uiEventsRegistry: options?.uiEventsRegistry ?? REGISTRY,
      ...(options?.pending !== undefined ? { pending_ui_events: options.pending } : {}),
    },
  });
}

function pendingPathChanges(result: ReturnType<typeof evaluateTriggers>) {
  return result.changes.filter((change) => change.path === "sys.pending_ui_events");
}

describe("trigger ui_event 目标分流与待办写盘", () => {
  it("无 target：保持瞬时 uiEvents 广播，不写 pending_ui_events", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_global",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "plain_event", payload: { hp: "${world.hp}" } }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    const ownEvents = result.uiEvents.filter((item) => item.triggerId === "t_global");
    assert.equal(ownEvents.length, 1);
    assert.equal(ownEvents[0]?.event, "plain_event");
    assert.deepEqual(ownEvents[0]?.payload, { hp: "10" });
    assert.equal(ownEvents[0]?.pendingId, undefined);
    assert.equal(truth.sys.pendingUiEvents.length, 0);
    assert.equal(pendingPathChanges(result).length, 0);
  });

  it("有 target 指向 NPC 且事件无 npc 配置：静默忽略（不入队、不报错、不推前端）", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_npc_plain",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "plain_event", target: "characters.C1", payload: { x: 1 } }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((item) => item.event === "plain_event").length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 0);
    assert.equal(pendingPathChanges(result).length, 0);
  });

  it("有 target 指向 NPC 且配置了 npc：写 pending_ui_events（稳定 id、VarChange），不进入瞬时 uiEvents", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_npc",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "npc_task", target: "characters.C1", payload: { hp: "${world.hp}" } }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((item) => item.event === "npc_task").length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.deepEqual(truth.sys.pendingUiEvents[0], {
      id: "C1::npc_task::t_npc::",
      event: "npc_task",
      targetCid: "C1",
      payload: { hp: "10" },
      triggerId: "t_npc",
    });
    const pendingChanges = pendingPathChanges(result);
    assert.equal(pendingChanges.length, 1);
    assert.equal(pendingChanges[0]?.path, "sys.pending_ui_events");
    assert.deepEqual(pendingChanges[0]?.after, truth.sys.pendingUiEvents);

    // 持续为真：不重复触发
    const second = evaluateTriggers(truth);
    assert.equal(second.changes.length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
  });

  it("目标 NPC 已阵亡：静默忽略", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_dead",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "npc_task", target: "characters.C2", payload: {} }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((item) => item.triggerId === "t_dead").length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 0);
    assert.equal(pendingPathChanges(result).length, 0);
  });

  it("有 target 指向玩家：写入 pending_ui_events，不进入瞬时 uiEvents（无需 npc 配置）", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_player",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "player_evt", target: "characters.C0", payload: { note: "玩家事件" } }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((item) => item.event === "player_evt").length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.equal(truth.sys.pendingUiEvents[0]?.id, "C0::player_evt::t_player::");
    assert.equal(truth.sys.pendingUiEvents[0]?.targetCid, "C0");
    assert.equal(pendingPathChanges(result).length, 1);
  });

  it("同 id 重触发：payload 变更原地替换不追加，内容相同则幂等跳过写盘", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_npc",
          [{ conditions: ["world.hp == 10"] }],
          [{ type: "ui_event", event: "npc_task", target: "characters.C1", payload: { n: "${world.A}" } }],
        ),
      ],
    });
    evaluateTriggers(truth);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.deepEqual(truth.sys.pendingUiEvents[0]?.payload, { n: "1" });

    // 下降沿后改 A，再上升沿：同 id 原地替换
    truth.world.writeRaw("hp", sh(11));
    evaluateTriggers(truth);
    truth.world.writeRaw("A", sh(2));
    truth.world.writeRaw("hp", sh(10));
    const replaced = evaluateTriggers(truth);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.deepEqual(truth.sys.pendingUiEvents[0]?.payload, { n: "2" });
    assert.equal(pendingPathChanges(replaced).length, 1);

    // 再次下降/上升，payload 不变：幂等跳过 pending 写盘
    truth.world.writeRaw("hp", sh(11));
    evaluateTriggers(truth);
    truth.world.writeRaw("hp", sh(10));
    const idempotent = evaluateTriggers(truth);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.equal(pendingPathChanges(idempotent).length, 0);
  });

  it("绑定触发器：pendingId 含 bindingKey，target 取绑定角色", () => {
    const truth = makeTruth({
      triggers: [
        trigger(
          "t_bind",
          [{ conditions: ['c.cid == "C1"'] }],
          [{ type: "ui_event", event: "npc_task", target: "c", payload: { who: "${c.name}" } }],
          [{ var: "c", source: "characters[*]" }],
        ),
      ],
    });
    const result = evaluateTriggers(truth);
    assert.equal(result.uiEvents.filter((item) => item.event === "npc_task").length, 0);
    assert.equal(truth.sys.pendingUiEvents.length, 1);
    assert.equal(truth.sys.pendingUiEvents[0]?.id, "C1::npc_task::t_bind::c=C1");
    assert.equal(truth.sys.pendingUiEvents[0]?.bindingKey, "c=C1");
    assert.equal(truth.sys.pendingUiEvents[0]?.targetCid, "C1");
    assert.deepEqual(truth.sys.pendingUiEvents[0]?.payload, { who: "甲" });
  });
});

describe("buildCharacterVisibleContext 与 sliceVisibleContext", () => {
  it("严格 TAG 过滤：只含世界与自身可见末端，不泄露他人角色树、自身隐藏末端与 sys", () => {
    const truth = makeTruth();
    const parsed = parseSys(truth.sys.saveData());
    const ctx = buildCharacterVisibleContext(truth, parsed, "C1");
    assert.ok(ctx !== null);
    assert.equal(ctx.cid, "C1");
    assert.equal(ctx.world["hp"], 10);
    assert.equal(Object.hasOwn(ctx.world, "secret_hp"), false);
    assert.deepEqual(ctx.world["tasks"], [{ id: "q1", status: "open" }]);
    assert.equal(ctx.self["grade"], "F");
    assert.equal(Object.hasOwn(ctx.self, "secret_note"), false);
    assert.deepEqual(ctx.self["items"], [{ name: "木剑", count: 1 }, { count: 2 }]);
    assert.equal(Object.hasOwn(ctx.world, "characters"), false);
    assert.equal(Object.hasOwn(ctx.world, "sys"), false);
    assert.equal(Object.hasOwn(ctx.self, "characters"), false);
    assert.equal(JSON.stringify(ctx.world).includes("隐藏任务备注"), false);
    assert.equal(JSON.stringify(ctx.self).includes("甲的隐藏笔记"), false);
    assert.equal(JSON.stringify(ctx.self).includes("玩家秘密"), false);
    assert.equal(JSON.stringify(ctx.self).includes("乙的隐藏笔记"), false);
    assert.equal(buildCharacterVisibleContext(truth, parsed, "C404"), null);
  });

  it("sliceVisibleContext 按原路径键精确切片并深拷贝，缺失或被过滤的路径省略", () => {
    const truth = makeTruth();
    const parsed = parseSys(truth.sys.saveData());
    const ctx = buildCharacterVisibleContext(truth, parsed, "C1")!;
    const slices = sliceVisibleContext(ctx, [
      "world",
      "self",
      "world.tasks",
      "world.secret_hp",
      "self.items",
      "self.secret_note",
      "self.missing",
    ]);
    assert.deepEqual(Object.keys(slices), ["world", "self", "world.tasks", "self.items"]);
    assert.deepEqual(slices["world"], ctx.world);
    assert.deepEqual(slices["self"], ctx.self);
    assert.deepEqual(slices["world.tasks"], [{ id: "q1", status: "open" }]);
    assert.deepEqual(slices["self.items"], [{ name: "木剑", count: 1 }, { count: 2 }]);

    // 深拷贝隔离
    const tasks = slices["world.tasks"] as Array<Record<string, unknown>>;
    tasks[0]!["status"] = "hacked";
    assert.deepEqual(ctx.world["tasks"], [{ id: "q1", status: "open" }]);
  });
});

describe("pending_ui_events 声明式占位符注入", () => {
  function entriesFor(
    truth: TruthStores,
    reader: Parameters<ProjectionBuilder["for"]>[0],
    input?: { invitation?: { kind: "contact"; inviter: string; tool: string } },
  ) {
    return new ProjectionBuilder()
      .for(reader, {
        truth,
        proseWindowTurns: 5,
        ...(input?.invitation !== undefined ? { invitation: input.invitation } : {}),
      })
      .entries("pending_ui_events");
  }

  const pendingA = {
    id: "C1::npc_task::t_npc::",
    event: "npc_task",
    targetCid: "C1",
    payload: { taskId: "q1" },
    triggerId: "t_npc",
  };
  const pendingB = {
    id: "C1::npc_task::t_npc2::",
    event: "npc_task",
    targetCid: "C1",
    payload: { taskId: "q2" },
    triggerId: "t_npc2",
  };

  it("仅角色常规轮次注入：含标题/prompt/载荷/可见上下文切片/白名单/返回语法/回应指令", () => {
    const truth = makeTruth({ pending: [pendingA] });
    const entries = entriesFor(truth, { kind: "character", cid: "C1" });
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    assert.equal(entry.owner, "C1");
    const content = entry.content;
    assert.ok(content.startsWith("### 界面事件：npc_task（任务提交）"));
    assert.equal(content.includes("pendingId"), false, "同名待处理仅 1 条时不提示 pendingId");
    assert.ok(content.includes(NPC_CONFIG.prompt));
    assert.ok(content.includes('触发载荷：{"taskId":"q1"}'));
    assert.ok(content.includes('"self.grade":"F"'));
    assert.ok(content.includes('"name":"木剑"'));
    assert.ok(content.includes('"status":"open"'));
    assert.equal(content.includes("隐藏任务备注"), false, "上下文切片遵循 NPC 自身 TAG 视野");
    assert.equal(content.includes("玩家秘密"), false);
    assert.ok(content.includes("允许写入路径白名单：self.items、self.grade、world.tasks.q1.status、world.hp"));
    assert.ok(content.includes(`返回语法提示：${NPC_CONFIG.returnSyntax.description}`));
    assert.ok(content.includes(`返回示例：${JSON.stringify(NPC_CONFIG.returnSyntax.example)}`));
    assert.ok(content.includes("ui_event_responses"));
    assert.ok(content.includes('提交：在数组中加入 {"event":"npc_task","vars":{...}}（仅允许 self.* / world.* 路径）'));
    assert.ok(content.includes('放弃：在数组中加入 {"event":"npc_task","dismiss":true}'));

    // 其他角色与 GM/正文读者不注入
    assert.equal(entriesFor(truth, { kind: "character", cid: "C0" }).length, 0);
    assert.equal(entriesFor(truth, { kind: "character", cid: "C2" }).length, 0);
    assert.equal(entriesFor(truth, { kind: "gm" }).length, 0);
    assert.equal(entriesFor(truth, { kind: "prose" }).length, 0);
  });

  it("邀请应答步不注入待办事件；无 npc 配置的待办跳过", () => {
    const truth = makeTruth({
      pending: [
        pendingA,
        {
          id: "C1::plain_event::t_plain::",
          event: "plain_event",
          targetCid: "C1",
          payload: {},
          triggerId: "t_plain",
        },
      ],
    });
    assert.equal(
      entriesFor(truth, { kind: "character", cid: "C1" }, { invitation: { kind: "contact", inviter: "C0", tool: "电话" } }).length,
      0,
    );
    const entries = entriesFor(truth, { kind: "character", cid: "C1" });
    assert.equal(entries.length, 1);
    assert.ok(entries[0]!.content.startsWith("### 界面事件：npc_task"));
  });

  it("同名多条待处理事件：附 pendingId 与对应回应格式；returnSyntax 字符串原样注入", () => {
    const truth = makeTruth({
      pending: [pendingA, pendingB],
      uiEventsRegistry: {
        npc_task: {
          event: "npc_task",
          entry: "npc_task.html",
          npc: { prompt: "处理任务", returnSyntax: "按约定 JSON 返回 vars" },
        },
      },
    });
    const entries = entriesFor(truth, { kind: "character", cid: "C1" });
    assert.equal(entries.length, 2);
    assert.ok(entries[0]!.content.includes("### 界面事件：npc_task [pendingId: C1::npc_task::t_npc::]"));
    assert.ok(entries[1]!.content.includes("[pendingId: C1::npc_task::t_npc2::]"));
    assert.ok(
      entries[0]!.content.includes(
        '提交：在数组中加入 {"event":"npc_task","pendingId":"C1::npc_task::t_npc::","vars":{...}}',
      ),
    );
    assert.ok(
      entries[0]!.content.includes('放弃：在数组中加入 {"event":"npc_task","pendingId":"C1::npc_task::t_npc::","dismiss":true}'),
    );
    assert.ok(entries[0]!.content.includes("返回语法提示：按约定 JSON 返回 vars"));
  });
});

describe("validateActorUiEventResponses 响应校验", () => {
  const pending = {
    id: "C1::npc_task::t_npc::",
    event: "npc_task",
    targetCid: "C1",
    payload: {},
    triggerId: "t_npc",
  };
  const parsedOf = (truth: TruthStores) => parseSys(truth.sys.saveData());

  it("邀请应答轮与无待办轮：拒绝多余 ui_event_responses，缺省返回空", () => {
    const truth = makeTruth();
    assert.deepEqual(validateActorUiEventResponses(truth, "C1", undefined, parsedOf(truth), { isInvitation: true }), []);
    assert.throws(
      () =>
        validateActorUiEventResponses(truth, "C1", [{ event: "npc_task", dismiss: true }], parsedOf(truth), {
          isInvitation: true,
        }),
      /邀请应答轮不处理界面事件，不得输出 ui_event_responses/,
    );
    assert.deepEqual(validateActorUiEventResponses(truth, "C1", undefined, parsedOf(truth)), []);
    assert.throws(
      () => validateActorUiEventResponses(truth, "C1", [{ event: "npc_task", dismiss: true }], parsedOf(truth)),
      /当前没有待处理的界面事件，不得输出 ui_event_responses/,
    );
  });

  it("漏答/未知事件/重复回复/漏回应全部被拒绝", () => {
    const truth = makeTruth({ pending: [pending] });
    assert.throws(
      () => validateActorUiEventResponses(truth, "C1", undefined, parsedOf(truth)),
      /存在未处理的待办界面事件（npc_task）：必须在 ui_event_responses 中逐一提交 vars 或使用 dismiss: true 放弃，不允许漏答/,
    );
    assert.throws(
      () => validateActorUiEventResponses(truth, "C1", [{ event: "other", dismiss: true }], parsedOf(truth)),
      /无法匹配待处理界面事件/,
    );
    assert.throws(
      () =>
        validateActorUiEventResponses(
          truth,
          "C1",
          [
            { event: "npc_task", dismiss: true },
            { event: "npc_task", dismiss: true },
          ],
          parsedOf(truth),
        ),
      /无法匹配待处理界面事件/,
    );
    assert.throws(
      () =>
        validateActorUiEventResponses(
          truth,
          "C1",
          [{ event: "npc_task", pendingId: "wrong", dismiss: true }],
          parsedOf(truth),
        ),
      /无法匹配待处理界面事件/,
    );
  });

  it("逐条试跑受控写入：白名单外/他人树/sys/程序字段/公式字段/非法路径整包抛错，原 truth 零脏写", () => {
    const validated = () => {
      const truth = makeTruth({ pending: [pending] });
      const before = JSON.stringify({
        world: truth.world.saveData(),
        characters: truth.characters.saveData(),
        sys: truth.sys.saveData(),
      });
      const attempt = (vars: Record<string, unknown>) =>
        validateActorUiEventResponses(truth, "C1", [{ event: "npc_task", vars }], parsedOf(truth));
      return { truth, before, attempt };
    };

    {
      const { attempt } = validated();
      const matched = attempt({ "self.grade": "A" });
      assert.equal(matched.length, 1);
      assert.equal(matched[0]?.pending.id, pending.id);
      assert.deepEqual(matched[0]?.allowedPaths, NPC_CONFIG.allowedPaths);
    }
    const badCases: Array<[Record<string, unknown>, RegExp]> = [
      [{ "world.tasks.q1.note": "篡改" }, /allowedPaths/],
      [{ "self.secret_note": "篡改" }, /allowedPaths/],
      [{ "characters.C0.grade": "A" }, /必须以 "self\." 或 "world\." 开头/],
      [{ "sys.schema_version": 1 }, /必须以 "self\." 或 "world\." 开头/],
      [{ "self.cid": "C9" }, /程序维护字段|程序|非法/],
      [{ "world.score": 99 }, /从动|公式|formula|非法/],
      [{ "world.time.clock": 5 }, /程序|非法/],
      [{ "self.nope": 1 }, /未声明|路径|非法/],
    ];
    for (const [vars, pattern] of badCases) {
      const { truth, before, attempt } = validated();
      assert.throws(() => attempt(vars), pattern, `应拒绝 ${JSON.stringify(vars)}`);
      const after = JSON.stringify({
        world: truth.world.saveData(),
        characters: truth.characters.saveData(),
        sys: truth.sys.saveData(),
      });
      assert.equal(after, before, `拒绝后零脏写：${JSON.stringify(vars)}`);
    }
  });

  it("uiEvents 契约：mode/scope、generators、npc.maxRounds、PendingUiEvent targetCid 规则", () => {
    const gen = parseUiEventGeneratorConfig(
      {
        typeName: "item",
        targetPath: "world.shop.items",
        mode: "append",
        defaultCount: 2,
        maxCount: 5,
        withAction: true,
        allowedNestedTypes: ["affix"],
        needsGmOnComplete: false,
        specHint: "生成武器",
        autoRun: true,
        maxCalls: 10,
        npcMaxCalls: 4,
      },
      "gen_items",
      "shop",
    );
    assert.equal(gen.id, "gen_items");
    assert.equal(gen.defaultCount, 2);
    assert.throws(() =>
      parseUiEventGeneratorConfig({ typeName: "item", targetPath: "world.shop.items", id: "other" }, "gen_items"),
      /不一致/,
    );
    assert.throws(() =>
      parseUiEventGeneratorConfig({ typeName: "item", targetPath: "world.__proto__.x" }, "gen_items"),
      /危险键/,
    );
    assert.throws(() =>
      parseUiEventGeneratorConfig({ typeName: "item", targetPath: "world.a", defaultCount: 5, maxCount: 3 }, "gen_items"),
      /defaultCount/,
    );
    assert.throws(() =>
      parseUiEventGeneratorConfig({ typeName: "item", targetPath: "characters.C1" }, "gen_items"),
      /characters/,
    );

    const npcCfg = parseUiEventNpcConfig({ prompt: "交易", maxRounds: 5 }, "shop");
    assert.equal(npcCfg.maxRounds, 5);
    assert.throws(() => parseUiEventNpcConfig({ prompt: "交易", maxRounds: 21 }, "shop"), /maxRounds/);

    const reg = parseUiEventsRegistry({
      shop: {
        event: "shop",
        entry: "shop/index.html",
        mode: "persistent",
        scope: "location",
        npc: { prompt: "买卖", maxRounds: 3 },
        generators: {
          stock: { typeName: "item", targetPath: "world.stock" },
        },
      },
    });
    assert.equal(reg["shop"]?.mode, "persistent");
    assert.equal(reg["shop"]?.scope, "location");
    assert.equal(reg["shop"]?.generators?.["stock"]?.id, "stock");

    assert.equal(makePendingUiEventId("C1", "shop", "t1", "b1"), "C1::shop::t1::b1");
    assert.equal(makePendingUiEventId(undefined, "shop", "t1", "b1"), "*::shop::t1::b1");
    assert.ok(
      PendingUiEventSchema.safeParse({
        id: "*::shop::t1::",
        event: "shop",
        payload: {},
        triggerId: "t1",
        mode: "persistent",
        scope: "location",
        locationName: "集市",
        generateCalls: { stock: 1 },
      }).success,
    );
    assert.equal(
      PendingUiEventSchema.safeParse({
        id: "*::shop::t1::",
        event: "shop",
        payload: {},
        triggerId: "t1",
        mode: "on_turn",
        scope: "location",
      }).success,
      false,
    );
    assert.equal(
      PendingUiEventSchema.safeParse({
        id: "*::shop::t1::",
        event: "shop",
        payload: {},
        triggerId: "t1",
        mode: "persistent",
        scope: "actor",
      }).success,
      false,
    );
  });
});
