import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeActionMarker } from "../src/application/actionEffects.js";
import { wrapDicePort, type DicePort, type RollRecord } from "../src/ports.js";
import { readActionScope } from "../src/truth/actionCatalog.js";
import { compileWorldActions } from "../src/truth/actionsStore.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys, SysStore } from "../src/truth/sysStore.js";
import { bindCascade, varWriteDepsOf, applyVarDeltas } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import { parseAbilitiesRegistry } from "../src/vars/abilities.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { readTerminal } from "../src/vars/tree.js";
import {
  buildActionElement,
  buildManifest,
  buildPromptsStore,
  buildSysFile,
  buildSysStructsRaw,
  buildWorldTree,
} from "./builders/index.js";

function queueDice(values: number[]): { port: DicePort; calls: number[] } {
  const queue = [...values];
  const calls: number[] = [];
  const port: DicePort = (face: number) => {
    calls.push(face);
    const next = queue.shift();
    if (next === undefined) throw new Error(`骰子队列耗尽（请求 d${face}）`);
    return next;
  };
  return { port, calls };
}

const ABILITIES_RAW = {
  abilities: {
    weapon_attack: { description: "武器攻击" },
    melee_attack: { description: "近战攻击" },
    spell_cast: { description: "施法" },
  },
};

const BG3_TEMPLATE_RAW = {
  world: {
    children: {
      actions: { array: { type: "action" } },
    },
  },
  character: {
    children: {
      hp: "number",
      str_mod: "number",
      plain_text: "string",
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [{ attach: [] as string[] }, { sys: "cid" }, { sys: "location" }, { sys: "channel" }],
        },
      },
      attachabilities: "ability_list",
      has_abilities: {
        valueType: "ability_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }] },
      },
      equipment: {
        array: {
          children: {
            id: "string",
            enabled: "boolean",
            bonus_dice: "string",
            element: "string",
            applies_to: "ability_list",
          },
        },
      },
      statuses: {
        array: {
          children: {
            bonus_dice: "string",
            element: "string",
            applies_to: "ability_list",
          },
        },
      },
      bonus_dice: {
        children: {
          fire: {
            valueType: "string",
            formula: {
              op: "dice_sum",
              paths: ["equipment[*]", "statuses[*]"],
              dice_field: "bonus_dice",
              ability_field: "applies_to",
              filter_field: "element",
              filter_value: "fire",
            },
          },
          acid: {
            valueType: "string",
            formula: {
              op: "dice_sum",
              paths: ["equipment[*]", "statuses[*]"],
              dice_field: "bonus_dice",
              ability_field: "applies_to",
              filter_field: "element",
              filter_value: "acid",
            },
          },
        },
      },
      bonus_map: {
        map: {
          keys: ["fire", "acid"],
          children: {
            dice: {
              valueType: "string",
              formula: {
                op: "dice_sum",
                paths: ["equipment[*]", "statuses[*]"],
                dice_field: "bonus_dice",
                ability_field: "applies_to",
                filter_field: "element",
              },
            },
          },
        },
      },
      actions: { array: { type: "action" } },
    },
  },
  types: {
    action: {
      children: {
        id: "string",
        name: "string",
        description: "string",
        group: "boolean",
        required_abilities: "ability_list",
        inputs: { array: { children: { name: "string", path: "string" } } },
        notice: "string",
      },
    },
  },
};

function makeActions() {
  return [
    buildActionElement({
      id: "melee_slash",
      name: "近战挥砍",
      description: "挥剑斩击并触发附加火焰与酸蚀骰",
      group: false,
      required_abilities: ["weapon_attack", "melee_attack"],
      inputs: [{ name: "str", path: "characters.{actor}.str_mod" }],
      stages: [
        {
          id: "hit",
          vars: [
            { name: "nat", expr: "roll(20)" },
            { name: "mult", expr: "if(nat == 20, 2, 1)" },
            { name: "fire_dmg", expr: "roll_expr(matched.bonus_dice.fire, mult)" },
            { name: "acid_dmg", expr: "roll_expr(matched.bonus_map.acid.dice, mult)" },
            { name: "total_dmg", expr: "str + fire_dmg + acid_dmg" },
          ],
          ops: [{ kind: "set", path: "characters.{target}.hp", op: "-=", expr: "total_dmg" }],
          notice: "附伤火焰({matched.bonus_dice.fire})=${fire_dmg}，酸蚀({matched.bonus_map.acid.dice})=${acid_dmg}",
        },
      ],
      notice: "{actor} 挥砍 {target}（火焰附加 {matched.bonus_dice.fire}）",
    }),
    buildActionElement({
      id: "fireball",
      name: "火球术",
      description: "施法触发法术与通用附加骰",
      group: false,
      required_abilities: ["spell_cast"],
      inputs: [],
      stages: [
        {
          id: "blast",
          vars: [
            { name: "fire_dmg", expr: "roll_expr(matched.bonus_dice.fire, 1)" },
            { name: "acid_dmg", expr: "roll_expr(matched.bonus_dice.acid, 1)" },
            { name: "total_dmg", expr: "fire_dmg + acid_dmg" },
          ],
          ops: [{ kind: "set", path: "characters.{target}.hp", op: "-=", expr: "total_dmg" }],
          notice: "火球附伤(${matched.bonus_dice.fire})=${fire_dmg}",
        },
      ],
      notice: "{actor} 释放火球术轰击 {target}",
    }),
    buildActionElement({
      id: "unclassified_shove",
      name: "推撞",
      description: "无能力标签的通用动作，仅享受通用状态附加骰",
      group: false,
      required_abilities: [],
      inputs: [],
      stages: [
        {
          id: "push",
          vars: [{ name: "fire_dmg", expr: "roll_expr(matched.bonus_dice.fire, 1)" }],
          ops: [{ kind: "set", path: "characters.{target}.hp", op: "-=", expr: "fire_dmg" }],
          notice: "推撞附伤({matched.bonus_dice.fire})=${fire_dmg}",
        },
      ],
      notice: "{actor} 推撞 {target}",
    }),
  ];
}

function makeBg3Truth(): { truth: TruthStores; parsed: ReturnType<typeof parseSys> } {
  const sysFile = buildSysFile(
    buildSysStructsRaw({
      varsTemplate: BG3_TEMPLATE_RAW,
      abilitiesRegistry: ABILITIES_RAW,
    }),
  );
  const sys = new SysStore(sysFile);
  const parsed = parseSys(sys.saveData());
  const world = new WorldStore({
    ...buildWorldTree(0),
    actions: makeActions(),
  });
  const hero = buildManifest({
    id: "C0",
    name: "勇者",
    isPlayer: true,
    timer: 0,
    location: { name: "arena", level: 1 },
    statuses: [
      {
        id: "dipped_in_fire",
        name: "浸火",
      },
    ],
    vars: {
      hp: 50,
      str_mod: 3,
      plain_text: "not a dice_sum",
      attachtags: ["vis", "aud"],
      attachabilities: ["weapon_attack", "melee_attack", "spell_cast"],
      equipment: [
        {
          id: "flame_sword",
          enabled: true,
          bonus_dice: "1d4",
          element: "fire",
          applies_to: ["weapon_attack", "melee_attack"],
        },
        {
          id: "caustic_ring",
          enabled: true,
          bonus_dice: "1d4",
          element: "acid",
          applies_to: ["weapon_attack"],
        },
        {
          id: "arcane_amulet",
          enabled: true,
          bonus_dice: "1d6",
          element: "fire",
          applies_to: ["spell_cast"],
        },
      ],
      statuses: [
        {
          bonus_dice: "1d4",
          element: "fire",
          applies_to: [],
        },
      ],
      bonus_map: {
        fire: { dice: "" },
        acid: { dice: "" },
      },
    },
  });
  const goblin = buildManifest({
    id: "C1",
    name: "哥布林",
    isPlayer: false,
    timer: 10,
    location: { name: "arena", level: 1 },
    vars: { hp: 60, str_mod: 1, attachtags: ["vis", "aud"] },
  });
  const characters = CharactersStore.fromManifests(
    [hero, goblin],
    world.clock,
    parsed.template.characterVars,
    parsed.template.character,
  );
  const truth: TruthStores = {
    sys,
    world,
    characters,
    loreStore: LoreStore.initFrom({}),
    promptsStore: buildPromptsStore(),
    events: new EventsStore([]),
    archive: new ArchiveStore([]),
  };
  const deps = varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all())));
  bindCascade({ world: truth.world, characters: truth.characters }, deps);
  // 触发一次能力池级联，确保 has_abilities 由 attachabilities 派生就绪
  applyVarDeltas(
    truth,
    [{ path: "characters.C0.attachabilities", op: "=", value: ["weapon_attack", "melee_attack", "spell_cast"] }],
    deps,
  );
  return { truth, parsed };
}

function runtimeFor(truth: TruthStores, parsed: ReturnType<typeof parseSys>, actor: string) {
  const scope = readActionScope(truth, actor, parsed);
  return {
    definitions: scope.definitions,
    catalog: scope.publicCatalog,
    privateNames: scope.privateNames,
    deps: varWriteDepsOf(parsed, new Set(Object.keys(truth.characters.all()))),
  };
}

function readHp(truth: TruthStores, parsed: ReturnType<typeof parseSys>, cid: string): number {
  return readTerminal(truth.characters.tree(cid), parsed.template.character, "hp") as number;
}

describe("BG3 附加骰子动作端到端结算", () => {
  it("近战挥砍：火伤 2d4 不重复计入，酸蚀 1d4，排除法术项链，暴击翻倍骰数不翻倍 str_mod，notice 正确插值", () => {
    {
      const { truth, parsed } = makeBg3Truth();
      const runtime = runtimeFor(truth, parsed, "C0");
      // 普通命中：d20=10 -> mult=1；火伤 2d4=[2,3]=5；酸蚀 1d4=[4]=4；总伤=3+5+4=12
      const normalSrc = queueDice([10, 2, 3, 4]);
      const normalRecords: RollRecord[] = [];
      const resNormal = executeActionMarker(truth, {
        actor: "C0",
        marker: { type: "action", action: "近战挥砍", targetIds: ["C1"] },
        runtime,
        rollDice: wrapDicePort(normalSrc.port, normalRecords),
      });
      assert.deepEqual(normalSrc.calls, [20, 4, 4, 4]);
      assert.equal(readHp(truth, parsed, "C1"), 48);
      assert.equal(resNormal.action.noticeText, "勇者 挥砍 哥布林（火焰附加 2d4）");
      assert.equal(resNormal.stageNotices[0], "附伤火焰(2d4)=5，酸蚀(1d4)=4");
      assert.equal(normalRecords.length, 3);
      assert.equal(normalRecords[1]!.face, 4);
      assert.equal(normalRecords[1]!.dice, 2);
      assert.deepEqual(normalRecords[1]!.rolls, [[2, 3]]);
    }

    {
      const { truth, parsed } = makeBg3Truth();
      const runtime = runtimeFor(truth, parsed, "C0");
      // 暴击：d20=20 -> mult=2；火伤 4d4=[2,2,3,4]=11；酸蚀 2d4=[1,3]=4；总伤=3+11+4=18（str_mod 未翻倍）
      const critSrc = queueDice([20, 2, 2, 3, 4, 1, 3]);
      const critRecords: RollRecord[] = [];
      executeActionMarker(truth, {
        actor: "C0",
        marker: { type: "action", action: "近战挥砍", targetIds: ["C1"] },
        runtime,
        rollDice: wrapDicePort(critSrc.port, critRecords),
      });
      assert.deepEqual(critSrc.calls, [20, 4, 4, 4, 4, 4, 4]);
      assert.equal(readHp(truth, parsed, "C1"), 42);
      assert.equal(critRecords[1]!.dice, 4);
      assert.equal(critRecords[2]!.dice, 2);
    }
  });

  it("火球术：火伤 1d4+1d6，酸蚀为空且零掷骰", () => {
    const { truth, parsed } = makeBg3Truth();
    const runtime = runtimeFor(truth, parsed, "C0");
    const src = queueDice([3, 5]);
    const records: RollRecord[] = [];
    const res = executeActionMarker(truth, {
      actor: "C0",
      marker: { type: "action", action: "火球术", targetIds: ["C1"] },
      runtime,
      rollDice: wrapDicePort(src.port, records),
    });
    assert.deepEqual(src.calls, [4, 6]);
    assert.equal(readHp(truth, parsed, "C1"), 52);
    assert.equal(records.length, 2);
    assert.equal(res.stageNotices[0], "火球附伤(1d4+1d6)=8");
  });

  it("无分类动作：仅享受通用状态 1d4 火焰附加", () => {
    const { truth, parsed } = makeBg3Truth();
    const runtime = runtimeFor(truth, parsed, "C0");
    const src = queueDice([4]);
    const records: RollRecord[] = [];
    const res = executeActionMarker(truth, {
      actor: "C0",
      marker: { type: "action", action: "推撞", targetIds: ["C1"] },
      runtime,
      rollDice: wrapDicePort(src.port, records),
    });
    assert.deepEqual(src.calls, [4]);
    assert.equal(readHp(truth, parsed, "C1"), 56);
    assert.equal(records.length, 1);
    assert.equal(res.stageNotices[0], "推撞附伤(1d4)=4");
  });

  it("静态校验拒绝 matched 指向非 dice_sum 字段或不存在路径", () => {
    const abilities = parseAbilitiesRegistry(ABILITIES_RAW);
    const template = parseVarsTemplate(BG3_TEMPLATE_RAW, undefined, abilities);

    assert.throws(
      () =>
        compileWorldActions(
          {
            actions: [
              buildActionElement({
                id: "bad_non_dice_sum",
                name: "错误动作1",
                description: "引用非 dice_sum 字段",
                group: false,
                inputs: [],
                stages: [
                  {
                    vars: [{ name: "x", expr: "roll_expr(matched.plain_text, 1)" }],
                    ops: [],
                  },
                ],
                notice: "x",
              }),
            ],
          },
          template,
          abilities,
        ),
      /dice_sum/,
    );

    assert.throws(
      () =>
        compileWorldActions(
          {
            actions: [
              buildActionElement({
                id: "bad_missing",
                name: "错误动作2",
                description: "引用缺失字段",
                group: false,
                inputs: [],
                stages: [
                  {
                    vars: [{ name: "x", expr: "roll_expr(matched.missing_field, 1)" }],
                    ops: [],
                  },
                ],
                notice: "x",
              }),
            ],
          },
          template,
          abilities,
        ),
      /matched\.missing_field/,
    );

    assert.throws(
      () =>
        compileWorldActions(
          {
            actions: [
              buildActionElement({
                id: "bad_notice",
                name: "错误动作3",
                description: "通知引用非 dice_sum",
                group: false,
                inputs: [],
                stages: [{ ops: [] }],
                notice: "附加 {matched.plain_text}",
              }),
            ],
          },
          template,
          abilities,
        ),
      /dice_sum/,
    );
  });
});
