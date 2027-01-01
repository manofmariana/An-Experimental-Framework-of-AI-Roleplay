import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SaveSet } from "../src/truth/generationRepository.js";
import type { ActionDefinition } from "../src/truth/actionsStore.js";
import { SaveLoadError } from "../src/truth/validation/errors.js";
import { validateSaveSet } from "../src/truth/validation/saveSet.js";
import {
  ACTION_VARS_TEMPLATE_RAW,
  buildActionElement,
  buildCharacterState,
  buildCharacterTree,
  buildEvent,
  buildLoreEntry,
  buildSaveSet,
  buildSkillElement,
  buildSysFile,
  buildWorldTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// validateSaveSet（两级校验第二级：整档跨文件不变量）。
// unit 层：纯函数零 IO。基线 = buildSaveSet（空档可提交态）/ runningSave（进行中档），
// 每个用例用 overrides 精准打破一条不变量。
// ---------------------------------------------------------------------------

/** 进行中档基线：seq=2、GM 步在途、archive 一条角色步、事件 seq=2。 */
function runningSave(overrides?: Partial<SaveSet>): SaveSet {
  return buildSaveSet({
    sys: buildSysFile({
      pipeline: {
        seq: 2,
        current: { seq: 2, kind: "gm", result: null },
      },
    }),
    characters: { C0: buildCharacterState({ isPlayer: true }), C1001: buildCharacterState() },
    archive: [{ seq: 1, kind: "character:C1001", result: null, changes: { setup: [], effects: [] } }],
    events: [buildEvent({ id: "evt_1", seq: 2 })],
    ...overrides,
  });
}

/** 断言抛 SaveLoadError("invariant") 且消息命中违规项。 */
function expectInvariant(save: SaveSet, pattern: RegExp): void {
  assert.throws(
    () => validateSaveSet(save),
    (error: unknown) => {
      assert.ok(error instanceof SaveLoadError, `应为 SaveLoadError，实为 ${String(error)}`);
      assert.equal(error.kind, "invariant", `kind 应为 invariant：${error.message}`);
      assert.match(error.message, pattern);
      return true;
    },
  );
}

describe("validateSaveSet（可提交态基线）", () => {
  it("空档基线通过（seq=0、current=null、archive 空）", () => {
    assert.doesNotThrow(() => validateSaveSet(buildSaveSet()));
  });

  it("进行中档基线通过（current.seq === pipeline.seq，archive 严格递增且不越界）", () => {
    assert.doesNotThrow(() => validateSaveSet(runningSave()));
  });

  it("多个 isPlayer:true 合法（玩家集合不写死 C0）", () => {
    const save = buildSaveSet({
      characters: {
        C0: buildCharacterState({ isPlayer: true }),
        C1001: buildCharacterState({ isPlayer: true }),
      },
    });
    assert.doesNotThrow(() => validateSaveSet(save));
  });

  it("含 location.coords 与 channel_methods 的存档 has_tag 对账通过；池被篡改即 invariant", () => {
    const coords = [
      { map_id: "anduria_city", x: 150, y: 500, regions: ["西北郊区与学府大道"] },
      { map_id: "royal_academy", x: 100, y: 100, regions: ["王立高等学校", "学府核心区"] },
    ];
    const save = buildSaveSet({
      characters: {
        C0: buildCharacterState({
          isPlayer: true,
          channel: 1,
          channel_role: "principal",
          channel_methods: ["A", "V"],
          location: { name: "大图书馆", level: 1, coords },
        }),
        C1001: buildCharacterState(),
      },
    });
    assert.doesNotThrow(() => validateSaveSet(save));
    const pool = save.characters["C0"]!["has_tag"] as { value: string[] };
    assert.deepEqual(pool.value, [
      "C0",
      "西北郊区与学府大道",
      "王立高等学校",
      "学府核心区",
      "大图书馆",
      "1",
      "A",
      "V",
    ]);
    pool.value = ["C0", "大图书馆"];
    expectInvariant(save, /has_tag 池与档内模板重算值不一致/);
  });
});

describe("validateSaveSet（pipeline / archive 边界）", () => {
  it("pipeline.seq 非整数 → invariant", () => {
    expectInvariant(buildSaveSet({ sys: buildSysFile({ pipeline: { seq: 1.5, current: null } }) }), /pipeline\.seq 必须为非负整数/);
  });

  it("current.seq ≠ pipeline.seq → invariant", () => {
    const save = runningSave();
    save.sys.pipeline.current = { seq: 3, kind: "gm", result: null };
    expectInvariant(save, /进行中步骤 seq（3）≠ pipeline\.seq（2）/);
  });

  it("current=null 但 pipeline.seq ≠ 0 → invariant", () => {
    expectInvariant(buildSaveSet({ sys: buildSysFile({ pipeline: { seq: 1, current: null } }) }), /current=null.*pipeline\.seq 必须为 0/);
  });

  it("current=null 但 archive 非空 → invariant", () => {
    const save = buildSaveSet({ archive: [{ seq: 1, kind: "gm", result: null, changes: { setup: [], effects: [] } }] });
    expectInvariant(save, /current=null.*archive 必须为空/);
  });

  it("archive 乱序 → invariant", () => {
    const save = runningSave({
      archive: [
        { seq: 2, kind: "gm", result: null, changes: { setup: [], effects: [] } },
        { seq: 1, kind: "gm", result: null, changes: { setup: [], effects: [] } },
      ],
    });
    save.sys.pipeline = { seq: 3, current: { seq: 3, kind: "gm", result: null } };
    expectInvariant(save, /严格递增/);
  });

  it("archive 重复 seq → invariant", () => {
    const save = runningSave({
      archive: [
        { seq: 1, kind: "gm", result: null, changes: { setup: [], effects: [] } },
        { seq: 1, kind: "gm", result: null, changes: { setup: [], effects: [] } },
      ],
    });
    expectInvariant(save, /严格递增/);
  });

  it("archive 越界（seq ≥ 进行中步骤 seq）→ invariant", () => {
    const save = runningSave({
      archive: [
        { seq: 1, kind: "gm", result: null, changes: { setup: [], effects: [] } },
        { seq: 2, kind: "gm", result: null, changes: { setup: [], effects: [] } },
      ],
    });
    expectInvariant(save, /archive 条目 seq（2）越界/);
  });

  it("archive seq 非 ≥1 整数 → invariant", () => {
    const save = runningSave({ archive: [{ seq: 0, kind: "gm", result: null, changes: { setup: [], effects: [] } }] });
    expectInvariant(save, /archive 条目 seq 必须为 ≥1 整数/);
  });
});

describe("validateSaveSet（events）", () => {
  it("事件 id 重复 → invariant", () => {
    const save = runningSave({
      events: [buildEvent({ id: "evt_1", seq: 1 }), buildEvent({ id: "evt_1", seq: 2 })],
    });
    expectInvariant(save, /事件 id 重复: evt_1/);
  });

  it("事件 id 为空 → invariant", () => {
    const save = runningSave({ events: [buildEvent({ id: "", seq: 1 })] });
    expectInvariant(save, /事件 id 不能为空/);
  });

  it("事件 seq 超过 pipeline.seq 合法（直编整体替换事件表可注入任意 seq，误杀排查裁决）", () => {
    const save = runningSave({ events: [buildEvent({ id: "evt_9", seq: 3 })] });
    assert.doesNotThrow(() => validateSaveSet(save));
    // 空档（seq=0）注入 seq=1 事件同样合法（directEdit 既有用例）
    const fresh = buildSaveSet({ events: [buildEvent({ id: "evt_e1", seq: 1 })] });
    assert.doesNotThrow(() => validateSaveSet(fresh));
  });

  it("事件 seq 非 ≥1 整数 → invariant", () => {
    const save = runningSave({ events: [buildEvent({ id: "evt_1", seq: 0 })] });
    expectInvariant(save, /事件 evt_1 的 seq 必须为 ≥1 整数/);
  });
});

describe("validateSaveSet（引用闭包与角色表）", () => {
  it("archive 角色步引用未知 cid → invariant", () => {
    const save = runningSave({
      archive: [{ seq: 1, kind: "character:C9999", result: null, changes: { setup: [], effects: [] } }],
    });
    expectInvariant(save, /archive 角色步引用未知角色: C9999/);
  });

  it("非法角色 CID 键 → invariant", () => {
    const save = buildSaveSet({
      characters: { C0: buildCharacterState({ isPlayer: true }), npc_1: buildCharacterState() },
    });
    expectInvariant(save, /非法角色 CID 键: "npc_1"/);
  });
});

describe("validateSaveSet（lore）", () => {
  it("lore 条目 id 重复 → invariant", () => {
    const save = buildSaveSet();
    save.lores.books["default"] = [buildLoreEntry("lore_a", "甲"), buildLoreEntry("lore_a", "乙")];
    expectInvariant(save, /lore 条目 id 重复（default）: lore_a/);
  });

  it("lore 非法书本 id → invariant", () => {
    const save = buildSaveSet();
    save.lores.books["bad book!"] = [];
    expectInvariant(save, /非法世界书 id: bad book!/);
  });

  it("lore changelog seq 非整数 → invariant", () => {
    const save = buildSaveSet();
    save.lores.changelog = [
      { seq: 1.5, bookId: "default", op: "add", before: null, after: buildLoreEntry("lore_a", "甲") },
    ];
    expectInvariant(save, /lore changelog seq 必须为整数/);
  });
});

describe("validateSaveSet（has_tag 池安全网）", () => {
  it("池与档内模板重算值不一致 → invariant（写路径漏挂当场报错）", () => {
    const save = buildSaveSet({
      characters: {
        C0: buildCharacterState({
          isPlayer: true,
          vars: { attachtags: { value: [], tags: [] }, has_tag: { value: ["stale"], tags: [] } },
        }),
      },
    });
    expectInvariant(save, /角色 C0 的 has_tag 池与档内模板重算值不一致/);
  });

  it("池缺 has_tag 末端 → invariant", () => {
    const save = buildSaveSet({ characters: { C0: buildCharacterState({ isPlayer: true, vars: {} }) } });
    expectInvariant(save, /has_tag 池/);
  });

  it("池含 attachtags/cid/location/channel 且与重算一致 → 通过（含持频道）", () => {
    const c0 = buildCharacterState({ isPlayer: true, channel: 7 });
    assert.deepEqual(c0.vars["has_tag"], { value: ["C0", "loc", "7"], tags: [] });
    assert.doesNotThrow(() => validateSaveSet(buildSaveSet({ characters: { C0: c0 } })));
  });
});

describe("validateSaveSet（actions 语义闸）", () => {
  const definition: ActionDefinition = {
    id: "drain",
    name: "吸取",
    description: "按世界 HP 结算",
    group: false,
    inputs: [{ name: "hp", path: "world.hp" }],
    stages: [
      {
        vars: [{ name: "next", expr: "hp - 1" }],
        ops: [{ kind: "set", path: "world.hp", op: "=", expr: "next" }],
      },
    ],
    notice: "世界 HP 变化",
  };
  const actionSave = (
    definitions: readonly ActionDefinition[] = [definition],
    overrides: Parameters<typeof buildSaveSet>[0] = {},
  ): SaveSet =>
    buildSaveSet({
      world: {
        actions: definitions.map((item) => buildActionElement(item)),
        ...buildWorldTree(),
      },
      sys: buildSysFile({ varsTemplate: ACTION_VARS_TEMPLATE_RAW }),
      ...overrides,
    });

  it("合法动作定义通过（严格七键 + 阶段表达式闭包 + 路径解析到 number 末端）", () => {
    assert.doesNotThrow(() => validateSaveSet(actionSave()));
  });

  it("公式引用未声明标识符 → invariant", () => {
    expectInvariant(
      actionSave([
        { ...definition, stages: [{ vars: [{ name: "v", expr: "hp + missing" }], ops: [] }] },
      ]),
      /actions 语义校验失败.*未声明的标识符 "missing"/,
    );
  });

  it("路径不可解析 → invariant", () => {
    expectInvariant(
      actionSave([{ ...definition, inputs: [{ name: "hp", path: "world.nope" }] }]),
      /actions 语义校验失败.*不可解析/,
    );
  });

  it("多出 target 键 / name 重复 / 缺定义字段 → invariant（严格八键 + 公共作用域唯一）", () => {
    expectInvariant(
      actionSave([{ ...definition, target: "single" } as unknown as ActionDefinition]),
      /actions 语义校验失败.*多出 \[target\]/,
    );
    expectInvariant(
      actionSave([definition, { ...definition, id: "guard" }]),
      /actions 语义校验失败.*动作 name 重复/,
    );
    expectInvariant(
      actionSave([{ ...definition, stages: [] }]),
      /actions 语义校验失败.*定义形状非法/,
    );
  });

  /** 角色带额外变量子树（私有动作/技能；has_tag 池沿用 buildCharacterState 的物化值）。 */
  function characterWithVars(vars: Record<string, unknown>, isPlayer = true): ReturnType<typeof buildCharacterState> {
    const state = buildCharacterState({ isPlayer });
    return { ...state, vars: { ...(state.vars as Record<string, unknown>), ...vars } };
  }

  it("私有动作与公共同名 → invariant（跨角色私有同名不在此校验）", () => {
    expectInvariant(
      actionSave([definition], {
        characters: { C0: characterWithVars({ actions: [buildActionElement({ ...definition, id: "copy" })] }) },
      }),
      /actions 语义校验失败.*characters\.C0\.actions 的动作名 "吸取" 与公共动作重名/,
    );
  });

  it("私有动作形状/语义非法 → invariant（与公共同一口径）", () => {
    expectInvariant(
      actionSave([definition], {
        characters: {
          C0: characterWithVars({
            actions: [
              buildActionElement({
                ...definition,
                id: "copy",
                name: "私货",
                stages: [{ vars: [{ name: "v", expr: "hp + missing" }], ops: [] }],
              }),
            ],
          }),
        },
      }),
      /actions 语义校验失败.*未声明的标识符 "missing"/,
    );
  });

  it("私有实例带键但模板未声明 actions → invariant", () => {
    const noActionsTemplate = JSON.parse(JSON.stringify(ACTION_VARS_TEMPLATE_RAW)) as {
      character: { children: Record<string, unknown> };
    };
    delete noActionsTemplate.character.children["actions"];
    expectInvariant(
      actionSave([], {
        world: { ...buildWorldTree() },
        sys: buildSysFile({ varsTemplate: noActionsTemplate }),
        characters: {
          C0: characterWithVars({ actions: [buildActionElement({ ...definition, id: "copy", name: "私货" })] }),
        },
      }),
      /actions 语义校验失败.*characters\.C0\.actions 目录未在变量模板中声明/,
    );
  });

  it("技能数组：按档内模板解码、角色内名唯一 → invariant", () => {
    assert.doesNotThrow(() =>
      validateSaveSet(
        actionSave([definition], {
          characters: { C0: characterWithVars({ skills: [buildSkillElement({ name: "火球" })] }) },
        }),
      ),
    );
    expectInvariant(
      actionSave([definition], {
        characters: {
          C0: characterWithVars({
            skills: [buildSkillElement({ name: "火球" }), buildSkillElement({ name: "火球" })],
          }),
        },
      }),
      /skills 语义校验失败.*技能名重复: "火球"/,
    );
  });
});

describe("validateSaveSet（角色框架字段安全网）", () => {
  it("tools 必须有：缺 tools 的树 → invariant", () => {
    const tree = buildCharacterTree({ isPlayer: true });
    delete tree["tools"];
    expectInvariant(buildSaveSet({ characters: { C0: tree } }), /角色 C0 框架字段非法.*必须有字段缺失.*\.tools/);
  });

  it("tools 语义：名称重复 / methods 非 A-V / list 非 CID → invariant", () => {
    expectInvariant(
      buildSaveSet({
        characters: {
          C0: buildCharacterState({
            isPlayer: true,
            tools: [
              { name: "电话", methods: ["A"], list: [] },
              { name: "电话", methods: ["V"], list: [] },
            ],
          }),
        },
      }),
      /工具名重复/,
    );
    const badMethods = buildCharacterTree({ isPlayer: true });
    (badMethods["tools"] as Record<string, unknown>[]) = [
      { name: { value: "电话", tags: [] }, methods: { value: ["B"], tags: [] }, list: { value: [], tags: [] } },
    ];
    expectInvariant(buildSaveSet({ characters: { C0: badMethods } }), /methods.*只允许 A\/V/);
    const badList = buildCharacterTree({ isPlayer: true });
    (badList["tools"] as Record<string, unknown>[]) = [
      { name: { value: "电话", tags: [] }, methods: { value: ["A"], tags: [] }, list: { value: ["林雾"], tags: [] } },
    ];
    expectInvariant(buildSaveSet({ characters: { C0: badList } }), /list.*CID 字符串/);
  });

  it("channel_role 封闭枚举 / channel_methods A-V：非法值 → invariant", () => {
    const badRole = buildCharacterTree({ isPlayer: true });
    badRole["channel_role"] = { value: "host", tags: [] };
    expectInvariant(buildSaveSet({ characters: { C0: badRole } }), /channel_role.*principal\/guest 或 null/);
    const badMethods = buildCharacterTree({ isPlayer: true });
    badMethods["channel_methods"] = { value: ["A", "A"], tags: [] };
    expectInvariant(buildSaveSet({ characters: { C0: badMethods } }), /channel_methods.*不得重复/);
  });
});
