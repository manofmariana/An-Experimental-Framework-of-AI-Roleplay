/**
 * 人类用户状态投影（unit 套件，零 IO）：
 * isPlayer 显式定位（多者取 CID 字典序最小、无则 null 不回落 C0）→ 读者 scope 与注入侧
 * 同口径（全知权重 / condition 按玩家变量求真）→ world/characters 逐末端 TAG 求值 →
 * vars-tags 读取期合并（cid 类按属主分发）→ appearance=false 非玩家子树逐末端 fappear
 * 虚拟挂载（玩家自身自豁免）→ 输出绝对路径（数组下标 `[i]`）排序去重。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStatusProjection, type StatusProjection } from "../src/application/statusbarProjection.js";
import type { CharacterState } from "../src/truth/charactersStore.js";
import type { TruthStores } from "../src/truth/stores.js";
import { parseSys } from "../src/truth/sysStore.js";
import type { StateTree } from "../src/truth/worldStore.js";
import {
  buildCharacterState,
  buildSysFile,
  buildTagRegistryRaw,
  buildTagsPool,
  buildTruthStores,
  buildWorldTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// 夹具：注册表（system 条目 + 测试用 secret，可带 condition）+ 内存真相当场构造
// ---------------------------------------------------------------------------

interface FixtureOptions {
  characters: Record<string, CharacterState>;
  world?: StateTree;
  varsTags?: { world: unknown; character: unknown };
  /** secret 条目的 condition（缺省无 condition：仅等级组参与判定） */
  secretCondition?: Record<string, unknown>;
}

/** 包形注册表：system 条目齐备 + secret（condition 可选）。 */
function registryRaw(secretCondition?: Record<string, unknown>): Record<string, unknown> {
  return {
    ...buildTagRegistryRaw(),
    secret: { name: "secret", ...(secretCondition !== undefined ? { condition: secretCondition } : {}) },
  };
}

/** 内存七真相（零 IO）：builders 建基线后按需替换 world 树与 sys 结构件（模板不变，级联接线仍有效）。 */
function truthOf(opts: FixtureOptions): TruthStores {
  const truth = buildTruthStores({ characters: opts.characters });
  if (opts.world !== undefined) truth.world.restoreData(opts.world);
  if (opts.varsTags !== undefined || opts.secretCondition !== undefined) {
    truth.sys.restoreData(
      buildSysFile({
        tagRegistry: registryRaw(opts.secretCondition),
        ...(opts.varsTags !== undefined ? { varsTags: opts.varsTags } : {}),
      }),
    );
  }
  return truth;
}

function project(truth: TruthStores): StatusProjection {
  return buildStatusProjection(truth, parseSys(truth.sys.saveData()));
}

/** 角色夹具：缺省在场（appearance=true），专属变量池按测试模板物化。 */
function character(overrides: Partial<CharacterState> & { cid: string }): CharacterState {
  return buildCharacterState({ appearance: true, location: { name: "灯塔", level: 1 }, ...overrides });
}

/** 世界树 + 挂 secret@3 的 hp 末端（world 根末端）。 */
function worldWithSecretHp(): StateTree {
  return { ...buildWorldTree(), hp: { value: 5, tags: [{ name: "secret", level: 3 }] } };
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

describe("buildStatusProjection 拟真模式（逐末端 denied）", () => {
  it("无 isPlayer 角色 → playerCid null、denied 空（不回落 C0）", () => {
    const truth = truthOf({
      characters: {
        C0: character({ cid: "C0", isPlayer: false }),
        C1: character({ cid: "C1", isPlayer: false }),
      },
      world: worldWithSecretHp(),
    });
    assert.deepEqual(project(truth), { playerCid: null, denied: [] });
  });

  it("多个 isPlayer → 取 CID 字典序最小", () => {
    // 建档期只允许 C0 为玩家，但投影按显式 isPlayer 求值，不依赖该不变量
    const truth = truthOf({
      characters: {
        C2: character({ cid: "C2", isPlayer: true }),
        C1: character({ cid: "C1", isPlayer: true }),
      },
    });
    assert.equal(project(truth).playerCid, "C1");
  });

  it("全知权重覆盖等级组：weight 0/2 看不到 secret@3，weight 3 起可见；weight 6 恒空", () => {
    const deniedAt = (omniscience: number): readonly string[] => {
      const truth = truthOf({
        characters: {
          C0: character({
            cid: "C0",
            isPlayer: true,
            omniscience,
            systemTags: { name: [{ name: "secret", level: 3 }] },
          }),
        },
        world: worldWithSecretHp(),
      });
      return project(truth).denied;
    };
    assert.deepEqual(deniedAt(0), ["characters.C0.name", "world.directives.god", "world.directives.writing", "world.hp"]);
    assert.deepEqual(deniedAt(2), ["characters.C0.name", "world.directives.god", "world.directives.writing", "world.hp"]);
    assert.deepEqual(deniedAt(3), ["world.directives.god", "world.directives.writing"]);
    // 权重仅覆盖 1-19 级；world.directives.* 持 20 级系统全知对角色不可见
    assert.deepEqual(deniedAt(6), ["world.directives.god", "world.directives.writing"]);
  });

  it("appearance=false 且非玩家：子树每个末端被 denied（fappear 虚拟挂载）；玩家自身子树自豁免", () => {
    const truth = truthOf({
      characters: {
        C0: character({ cid: "C0", isPlayer: true }),
        C1: character({ cid: "C1", appearance: false }),
      },
    });
    const projection = project(truth);
    assert.equal(projection.playerCid, "C0");
    assert.ok(projection.denied.includes("characters.C1.name"), "后台角色末端不可见");
    assert.ok(projection.denied.includes("characters.C1.location.name"));
    assert.ok(projection.denied.includes("characters.C1.initiative.value"), "容器子末端同样挂 fappear");
    // 末端外壳判据：initiative 是容器（子键名恰好是 value），不作为末端路径上报
    assert.ok(!projection.denied.includes("characters.C1.initiative"));
    assert.deepEqual(
      projection.denied.filter((path) => path.startsWith("characters.C0.")),
      [],
      "玩家自己的变量自豁免（不因 appearance 被挂 fappear）",
    );
  });

  it("vars-tags 读取期合并生效（world / character 根；cid 类按属主分发）且不写回真相", () => {
    const world = { ...buildWorldTree(), hp: { value: 5, tags: [] } };
    const truth = truthOf({
      characters: {
        C0: character({ cid: "C0", isPlayer: true }),
        C1: character({ cid: "C1" }),
      },
      world,
      varsTags: {
        world: { children: { hp: { tags: [{ name: "secret", level: 3 }] } } },
        character: {
          children: {
            name: { tags: [{ name: "secret", level: 3 }] },
            location: { children: { level: { tags: [{ category: "cid", level: 3 }] } } },
          },
        },
      },
    });
    assert.deepEqual(project(truth).denied, [
      "characters.C0.name",
      // C1 的 cid 类挂载解析为 C1：玩家池只持 C0 → 不可见；C0 自己的同名挂载解析为 C0 → 可见
      "characters.C1.location.level",
      "characters.C1.name",
      "world.directives.god",
      "world.directives.writing",
      "world.hp",
    ]);
    // 读取期合并：附加挂载不物化进真相树
    assert.deepEqual(truth.world.world["hp"], { value: 5, tags: [] });
  });

  it("结构化数组末端路径带下标：characters.C0.relations[0].name", () => {
    const truth = truthOf({
      characters: {
        C0: character({
          cid: "C0",
          isPlayer: true,
          relations: [{ cid: "C1", name: "周砚" }],
          systemTags: { "relations[0].name": [{ name: "secret", level: 3 }] },
        }),
        C1: character({ cid: "C1" }),
      },
    });
    assert.deepEqual(project(truth).denied, [
      "characters.C0.relations[0].name",
      "world.directives.god",
      "world.directives.writing",
    ]);
  });

  it("denied 按绝对路径字典序排序且去重", () => {
    const truth = truthOf({
      characters: {
        C0: character({
          cid: "C0",
          isPlayer: true,
          systemTags: {
            name: [{ name: "secret", level: 3 }],
            "location.name": [{ name: "secret", level: 3 }],
          },
        }),
        C1: character({ cid: "C1", appearance: false }),
      },
      world: worldWithSecretHp(),
    });
    const { denied } = project(truth);
    assert.ok(denied.length > 3);
    assert.deepEqual(denied, [...new Set(denied)].sort());
    assert.equal(new Set(denied).size, denied.length, "无重复路径");
    assert.equal(denied[0], "characters.C0.location.name");
    assert.equal(denied[denied.length - 1], "world.hp");
  });

  it("condition 按玩家变量求真（fail-closed）：持有记号即可见，未持有不可见", () => {
    const condition = { path: "attachtags", op: "contains", value: "条件" };
    const player = (attached: string[]): CharacterState =>
      character({
        cid: "C0",
        isPlayer: true,
        vars: {
          attachtags: { value: attached, tags: [] },
          has_tag: buildTagsPool(attached, { cid: "C0", locationName: "灯塔", channel: null }),
        },
        systemTags: { name: [{ name: "secret", level: 3 }] },
      });
    const deniedOf = (attached: string[]): readonly string[] =>
      project(truthOf({ characters: { C0: player(attached) }, secretCondition: condition })).denied;
    assert.deepEqual(deniedOf([]), ["characters.C0.name", "world.directives.god", "world.directives.writing"], "condition 不成立（权重 0 + 无记号）");
    assert.deepEqual(deniedOf(["条件"]), ["world.directives.god", "world.directives.writing"], "condition 成立即放行（与等级组无关）");
  });
});
