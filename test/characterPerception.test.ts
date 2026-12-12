/**
 * 「角色感知」全链契约测试（application 层，内存真相零 IO）：
 * vars-tags 附加（cid 类按属主分发）→ 投影层读取期合并 → characters 根全量遍历 →
 * 引擎逐末端 TAG 过滤 → matched 分支精确匹配（自 = [cid, 角色感知] / 他 = [角色感知]）。
 * 另钉：cid 系统末端建角物化（fromManifests/ensurePlayer）与只读（deltas 拒写）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePlaceholders } from "../src/compile/placeholders.js";
import { renderPrompt } from "../src/compile/render.js";
import { ArchiveStore } from "../src/truth/archive.js";
import { CharactersStore } from "../src/truth/charactersStore.js";
import { EventsStore } from "../src/truth/events.js";
import { LoreStore } from "../src/truth/loreStore.js";
import { SysStore } from "../src/truth/sysStore.js";
import { parseSys } from "../src/truth/sysStore.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import { applyVarDeltas, varWriteDepsOf } from "../src/truth/varWrite.js";
import { WorldStore } from "../src/truth/worldStore.js";
import {
  buildCharacterState,
  characterTreesOf,
  buildManifest,
  buildPromptsStore,
  buildProjectionHost,
  buildSysFile,
  buildTagRegistryRaw,
  buildTagsPool,
  buildVarsTemplate,
  buildWorldTree,
} from "./builders/index.js";

// ---------------------------------------------------------------------------
// 夹具：包形注册表（system 条目 + 角色感知）+ vars-tags 附加（baitan 同构）
// ---------------------------------------------------------------------------

const REGISTRY_RAW = {
  ...buildTagRegistryRaw(),
  角色感知: { name: "角色感知", description: "感知在场角色的存在" },
};

/**
 * baitan 同构附加：根级 {cid 类@1}（只见自身兜底）+ cid 末端 {角色感知@1, cid 类@1}
 *（同一级取或：他人凭角色感知可见、自己凭自身 cid 命中自我标注分支）+ name/location {cid 类@1}。
 */
const VARS_TAGS_RAW = {
  world: {},
  character: {
    tags: [{ category: "cid", level: 1 }],
    children: {
      cid: { tags: [{ name: "角色感知", level: 1 }, { category: "cid", level: 1 }] },
      name: { tags: [{ category: "cid", level: 1 }] },
      location: { tags: [{ category: "cid", level: 1 }] },
    },
  },
};

/** 持「角色感知」的角色状态（has_tag 池 = 附加名 ∪ cid/地点常驻项，程序消费角色 TAG 集唯一路径）。 */
function perceivedChar(cid: string, name: string, appearance: boolean) {
  return buildCharacterState({
    cid,
    name,
    location: { name: "灯塔", level: 1 },
    appearance,
    vars: {
      attachtags: { value: ["角色感知"], tags: [] },
      has_tag: buildTagsPool(["角色感知"], { cid, locationName: "灯塔", channel: null }),
    },
  });
}

function truth() {
  return {
    world: new WorldStore(buildWorldTree()),
    sys: new SysStore(buildSysFile({ tagRegistry: REGISTRY_RAW, varsTags: VARS_TAGS_RAW })),
    characters: new CharactersStore(
      characterTreesOf({
        C1001: perceivedChar("C1001", "林雾", true),
        C1002: perceivedChar("C1002", "周砚", true),
        C1003: perceivedChar("C1003", "丙", false), // 后台：fappear 虚拟挂载 → 权重 0 读者不可见
      }),
    ),
    events: new EventsStore(),
    archive: new ArchiveStore(),
    loreStore: LoreStore.initFrom([]),
    promptsStore: buildPromptsStore(),
  };
}

/** baitan present_cid / self_name / self_location 同构目录。 */
const CATALOG = parsePlaceholders({
  present: {
    description: "在场角色 CID 表",
    segments: [
      { kind: "static", text: "##在场角色：" },
      {
        kind: "entry",
        identity: false,
        pass: {
          template: "{characters[*].cid}",
          branches: [{ tokens: ["cid", "角色感知"], template: "{characters[*].cid}←这是你自己" }],
        },
        separator: ",",
      },
    ],
  },
  self_name: {
    description: "自己的角色名",
    segments: [{ kind: "entry", pass: { template: "{characters[*].name}" } }],
  },
  self_location: {
    description: "自己的当前地点名",
    segments: [{ kind: "entry", pass: { template: "{characters[*].location.name}" } }],
  },
});

function renderOne(key: string, reader: { kind: "character"; cid: string } | { kind: "gm" }): string {
  const host = buildProjectionHost(reader, truth());
  const messages = renderPrompt({ id: "t", modules: [{ key: "m", role: "system", content: `{{${key}}}` }] }, CATALOG, host);
  return messages[0]?.content ?? "";
}

describe("角色感知：vars-tags 附加 + 全量遍历 + 引擎过滤全链", () => {
  it("角色读者：全体在场者 cid 平列，自己经 matched=[cid,角色感知] 分支标注；后台角色不可见", () => {
    assert.equal(renderOne("present", { kind: "character", cid: "C1001" }), "##在场角色：C1001←这是你自己,C1002");
    assert.equal(renderOne("present", { kind: "character", cid: "C1002" }), "##在场角色：C1001,C1002←这是你自己");
  });

  it("GM 读者（系统全知）：全量含后台、无自我标注分支", () => {
    assert.equal(renderOne("present", { kind: "gm" }), "##在场角色：C1001,C1002,C1003");
  });

  it("name/location 末端 {cid 类@1} 附加 = 只见自身（保住 cast 保护：名字靠剧情获得）", () => {
    assert.equal(renderOne("self_name", { kind: "character", cid: "C1001" }), "林雾");
    assert.equal(renderOne("self_location", { kind: "character", cid: "C1002" }), "灯塔");
    // GM 系统全知（权重 19 + 20 级独占）全量可见
    assert.equal(renderOne("self_name", { kind: "gm" }), "林雾\n周砚\n丙");
  });
});

describe("cid 系统末端：建角物化与只读", () => {
  it("fromManifests/ensurePlayer 物化 cid = manifest.id / C0", () => {
    const decl = buildVarsTemplate().characterVars;
    const store = CharactersStore.fromManifests([buildManifest({ id: "C1001", name: "林雾" })], 0, decl);
    assert.equal(store.get("C1001").cid, "C1001");
    store.ensurePlayer(buildManifest({ id: "C0", name: "玩家", isPlayer: true }), 0, decl);
    assert.equal(store.get("C0").cid, "C0");
  });

  it("deltas/varWrite 拒写：框架字段（cid）走程序专用通道，旧 vars 层路径不可解析", () => {
    const t = truth();
    const sys = parseSys(t.sys.saveData());
    const deps = varWriteDepsOf(sys, new Set(Object.keys(t.characters.all())));
    assert.throws(
      () => applyVarDeltas(t, [{ path: "characters.C1001.cid", op: "=", value: "C9999" }], deps),
      /仅程序字段/,
    );
    assert.throws(
      () => applyVarDeltas(t, [{ path: "characters.C1001.vars.cid", op: "=", value: "C9999" }], deps),
      /vars/,
    );
  });

  it("投影层 cid 末端值 = 记录键（characters 根路径调用可读）", () => {
    const host = buildProjectionHost({ kind: "gm" }, truth());
    const view = host.vars();
    const tree = view.characters["C1001"] as Record<string, { value: unknown }>;
    assert.equal(tree["cid"]!.value, "C1001");
  });
});

// ---------------------------------------------------------------------------
// 全类型实例隐藏槽（投影层全链）：角色根 detags 剥离 vis = 整体隐身
// ---------------------------------------------------------------------------

describe("全类型实例隐藏槽（投影层全链）", () => {
  /** 最小模板：仅对象侧池 + 框架字段（根/末端外壳足够验证继承与剥离）。 */
  const MIN_TPL_RAW = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "tag_object_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      },
    },
  };

  const CATALOG_NAMES = parsePlaceholders({
    names: {
      description: "角色名",
      segments: [{ kind: "entry", pass: { template: "{characters[*].name}" }, separator: "," }],
    },
  });

  function hiddenTruth() {
    const template = parseVarsTemplate(MIN_TPL_RAW);
    const state = (cid: string, name: string) =>
      buildCharacterState({
        cid,
        name,
        appearance: true,
        vars: {
          attachtags: { value: ["vis"], tags: [] },
          has_tag: { value: ["vis", cid], tags: [] },
        },
      });
    const trees = characterTreesOf({ C1: state("C1", "隐者"), C2: state("C2", "路人") });
    // 角色根隐藏 detags：剥离整棵树的 vis@1（隐身）
    (trees["C1"] as Record<string, unknown>)["detags"] = [{ name: "vis", level: 1 }];
    const truth = {
      world: new WorldStore(buildWorldTree()),
      sys: new SysStore(
        buildSysFile({
          tagRegistry: buildTagRegistryRaw(),
          varsTemplate: MIN_TPL_RAW,
          varsTags: {
            world: {},
            character: { tags: [{ category: "cid", level: 1 }, { name: "vis", level: 1 }] },
          },
        }),
      ),
      characters: new CharactersStore(trees),
      events: new EventsStore(),
      archive: new ArchiveStore(),
      loreStore: LoreStore.initFrom([]),
      promptsStore: buildPromptsStore(),
    };
    return truth;
  }

  function render(reader: { kind: "character"; cid: string } | { kind: "gm" }): string {
    const host = buildProjectionHost(reader, hiddenTruth());
    return renderPrompt({ id: "t", modules: [{ key: "m", role: "system", content: "{{names}}" }] }, CATALOG_NAMES, host)[0]?.content ?? "";
  }

  it("他人（持 vis）看不到隐身角色的任何末端；GM（系统全知）恒见", () => {
    assert.equal(render({ kind: "character", cid: "C2" }), "路人");
    assert.equal(render({ kind: "gm" }), "隐者,路人");
  });

  it("投影树里隐身角色末端的有效挂载只剩自身 cid（vis 已被根 detags 剥离）", () => {
    const host = buildProjectionHost({ kind: "gm" }, hiddenTruth());
    const view = host.vars();
    const tree = view.characters["C1"] as Record<string, unknown>;
    assert.deepEqual((tree["name"] as { tags: unknown[] }).tags, [{ name: "C1", level: 1 }]);
    assert.equal(Object.hasOwn(tree, "detags"), false, "投影树不保留容器层隐藏槽");
  });
});
