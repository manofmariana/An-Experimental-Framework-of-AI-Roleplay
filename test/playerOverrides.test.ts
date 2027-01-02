/**
 * 开局主角覆写纯逻辑单测（unit 层，零 IO）：
 * - PlayerOverridesSchema / PlayerAvatarUploadSchema 形状与严格性；
 * - validatePlayerOverridePath 合法路径解析与安全拦截（program 字段、avatar、
 *   从动公式末端、未声明路径、通配/穿越/绝对根、数组/映射/容器规则）；
 * - applyPlayerOverridesToManifest 的 manifest 映射、vars 深度写入（保留同级）、延迟 bonus、
 *   avatar 设值/清除与错误 valueType 拦截。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PlayerAvatarUploadSchema,
  PlayerOverridesSchema,
  applyPlayerOverridesToManifest,
  applyUiEventVarPatchesToTrees,
  validatePlayerOverridePath,
  validateUiEventVarPatch,
  validateWorldOverridePath,
  type PlayerOverrides,
} from "../src/vars/playerOverrides.js";
import { parseVarsTemplate } from "../src/vars/template.js";
import {
  EMPTY_UI_EVENTS_REGISTRY,
  makePendingUiEventId,
  matchesUiEventAllowedPath,
  parsePendingUiEvents,
  parseUiEventNpcConfig,
  parseUiEventsRegistry,
} from "../src/vars/uiEvents.js";

const TEMPLATE_RAW = {
  world: { children: {} },
  character: {
    children: {
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }, { sys: "cid" }] },
      },
      gender: "string",
      age: "string",
      personality: "string",
      title: "string",
      flag: "boolean",
      nums: "number_list",
      notes: "string_list",
      tags_list: "tag_list",
      tags_content: "tag_content_list",
      attachabilities: "ability_list",
      has_abilities: {
        valueType: "ability_list",
        formula: { op: "union", terms: [{ attach: [] as string[] }] },
      },
      power: {
        valueType: "number",
        formula: { expr: "lv + b", binds: { lv: "level.current", b: "bonus" } },
      },
      location: {
        children: { level: "number", map_id: "string", x: "number", y: "number", region: "string" },
      },
      level: { children: { realm: "string" } },
      stats: { children: { str: "number", dex: "number" } },
      identity: { children: { title: "string", rank: "number" } },
      skills: { array: { children: { name: "string", describe: "string", level: "number" } } },
      inventory: { array: { children: { id: "string", count: "number" } } },
      meta: { map: { children: { tag: "string" }, keys: ["a", "b"] } },
      open_map: { map: { children: { score: "number" } } },
    },
  },
  types: {},
};

const TPL = parseVarsTemplate(TEMPLATE_RAW);
const DECL = TPL.character;

const BASE_MANIFEST: Record<string, unknown> = {
  id: "C0",
  name: "默认主角",
  isPlayer: true,
  reaction: 0,
  location: { name: "初始地点", level: 1 },
  timer: 0,
  group: 0,
  initiative: null,
  level: { current: 1, upgraded: 1 },
  alive: true,
  relations: [{ cid: "C1001", name: "同伴", impression: "友好" }],
  initial_memories: ["初始记忆"],
  tools: [{ name: "传讯", methods: ["A"], list: ["C1001"] }],
  statuses: [],
  routes: {},
  vars: {
    attachtags: ["aud", "vis"],
    stats: { str: 1, dex: 2 },
    identity: { title: "旅人", rank: 1 },
    skills: [{ name: "观察", describe: "看清细节", level: 1 }],
    inventory: [{ id: "potion", count: 1 }],
  },
};
const BASE_SNAPSHOT = structuredClone(BASE_MANIFEST);

function apply(
  overrides: PlayerOverrides,
  manifest: Record<string, unknown> = BASE_MANIFEST,
): { manifest: Record<string, unknown>; postEnsureVars: Record<string, unknown> } {
  return applyPlayerOverridesToManifest(manifest, overrides, DECL);
}

function varsOf(manifest: Record<string, unknown>): Record<string, unknown> {
  return manifest["vars"] as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

describe("PlayerOverridesSchema / PlayerAvatarUploadSchema", () => {
  it("接受合法 vars / avatar / avatarUpload 载荷并保持 strict", () => {
    const parsed = PlayerOverridesSchema.parse({
      vars: { name: "新名", "location.x": 1 },
      avatar: "hero.png",
      avatarUpload: { filename: "custom.webp", dataBase64: "AAAA" },
    });
    assert.deepEqual(parsed.vars, { name: "新名", "location.x": 1 });
    assert.equal(parsed.avatar, "hero.png");
    assert.equal(parsed.avatarUpload?.filename, "custom.webp");

    assert.deepEqual(PlayerOverridesSchema.parse({ avatar: null }), { avatar: null });
    assert.deepEqual(PlayerOverridesSchema.parse({}), {});
    assert.deepEqual(PlayerOverridesSchema.parse({ vars: {} }), { vars: {} });
  });

  it("拒绝非法头像文件名、空 Base64、未知字段", () => {
    for (const bad of [
      { avatar: "" },
      { avatar: "../escape.png" },
      { avatar: "dir/hero.png" },
      { avatar: "hero.svg" },
      { vars: { name: "x" }, extra: true },
      { avatarUpload: { filename: "a.png", dataBase64: "" } },
      { avatarUpload: { filename: "a.png", dataBase64: "   " } },
      { avatarUpload: { filename: "a.png", dataBase64: "x", extra: 1 } },
      { avatarUpload: { filename: "../a.png", dataBase64: "x" } },
      { avatarUpload: { filename: "a.gif", dataBase64: "x" } },
    ]) {
      assert.throws(() => PlayerOverridesSchema.parse(bad), `应拒绝: ${JSON.stringify(bad)}`);
    }
    assert.throws(() => PlayerAvatarUploadSchema.parse({ filename: "a.png", dataBase64: "" }));
    assert.throws(() => PlayerAvatarUploadSchema.parse({ filename: "a.png", dataBase64: "x", more: 1 }));
  });
});

// ---------------------------------------------------------------------------
// 路径校验
// ---------------------------------------------------------------------------

describe("validatePlayerOverridePath 合法路径与声明解析", () => {
  it("框架字段、作者变量、数组下标（两种写法）、封闭/开放映射、可写容器均可解析", () => {
    const terminalPaths = [
      "name",
      "reaction",
      "alive",
      "unit_count",
      "location.name",
      "level.current",
      "level.upgraded",
      "level.realm",
      "initiative.value",
      "initiative.group",
      "long_term_memory",
      "bonus",
      "gender",
      "age",
      "personality",
      "location.map_id",
      "location.x",
      "location.y",
      "location.region",
      "location.level",
      "stats.str",
      "stats.dex",
      "identity.title",
      "identity.rank",
      "skills[0].name",
      "skills.0.name",
      "inventory[0].count",
      "meta.a.tag",
      "meta.b.tag",
      "open_map.anything.score",
      "attachtags",
      "removetags",
      "attachabilities",
    ];
    for (const path of terminalPaths) {
      const decl = validatePlayerOverridePath(DECL, path);
      assert.equal(decl.kind, "terminal", `${path} 应解析到末端`);
    }
    assert.equal(validatePlayerOverridePath(DECL, "level").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "location").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "initiative").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "skills").kind, "array");
    assert.equal(validatePlayerOverridePath(DECL, "skills[0]").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "stats").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "meta").kind, "map");
    assert.equal(validatePlayerOverridePath(DECL, "meta.a").kind, "container");
    assert.equal(validatePlayerOverridePath(DECL, "open_map").kind, "map");
    assert.equal(validatePlayerOverridePath(DECL, "relations").kind, "array");
    assert.equal(validatePlayerOverridePath(DECL, "tools").kind, "array");
    assert.equal(validatePlayerOverridePath(DECL, "statuses").kind, "array");
    assert.equal(validatePlayerOverridePath(DECL, "routes").kind, "map");
  });
});

describe("validatePlayerOverridePath 安全拦截", () => {
  it("拒绝程序维护字段（program）", () => {
    const programPaths = [
      "cid",
      "isPlayer",
      "acted",
      "action_used",
      "group",
      "channel",
      "channel_role",
      "channel_methods",
      "timer",
      "appearance",
      "workingset",
      "workingset[0].seq",
      "workingset.0.dialogue",
      "pending_invitation",
      "pending_invitation.kind",
      "pending_invitation.armed",
      "travel",
      "unit_tier",
      "swarm_multiplier",
    ];
    for (const path of programPaths) {
      assert.throws(
        () => validatePlayerOverridePath(DECL, path),
        (err: unknown) => err instanceof Error && /program|程序维护/.test(err.message),
        `应拒绝程序字段 ${path}`,
      );
    }
  });

  it("拒绝头像 vars 路径", () => {
    assert.throws(() => validatePlayerOverridePath(DECL, "avatar"), /avatar/);
  });

  it("拒绝从动公式末端（含多个从动字段与嵌套路径）", () => {
    for (const path of ["has_tag", "has_abilities", "power"]) {
      assert.throws(
        () => validatePlayerOverridePath(DECL, path),
        (err: unknown) => err instanceof Error && /从动|级联/.test(err.message),
        `应拒绝从动字段 ${path}`,
      );
    }
  });

  it("拒绝未声明路径、穿越末端与非法映射键", () => {
    for (const path of [
      "nope",
      "location.nope",
      "stats.nope",
      "meta.c.tag",
      "name.first",
      "skills[0].nope",
      "skills.abc.name",
      "meta.a.more",
      "meta.0.tag",
    ]) {
      assert.throws(() => validatePlayerOverridePath(DECL, path), Error, `应拒绝未声明路径 ${path}`);
    }
  });

  it("拒绝空串、空白、..、空段、通配段、绝对根前缀与原型敏感键", () => {
    const invalidPaths = [
      "",
      " name",
      "name ",
      "..",
      "../name",
      "stats..str",
      ".name",
      "name.",
      "skills[*].name",
      "skills[*]",
      "open_map[*].score",
      "world.name",
      "characters.C0.name",
      "sys.clock",
      "world",
      "characters",
      "sys",
      "__proto__",
      "stats.constructor",
      "skills[abc].name",
    ];
    for (const path of invalidPaths) {
      assert.throws(() => validatePlayerOverridePath(DECL, path), Error, `应拒绝非法路径 ${JSON.stringify(path)}`);
    }
  });
});

// ---------------------------------------------------------------------------
// 合并
// ---------------------------------------------------------------------------

describe("applyPlayerOverridesToManifest 合法写入", () => {
  it("覆盖全部框架顶层映射、作者嵌套/数组/对象侧/能力池变量与头像，且不修改入参", () => {
    const result = apply({
      vars: {
        name: "新名",
        reaction: 7,
        alive: false,
        unit_count: 3,
        "location.name": "新港",
        "location.map_id": "m1",
        "location.x": 12.5,
        "location.y": 34,
        "location.region": "港口",
        "location.level": 4,
        gender: "女",
        age: "20",
        personality: "冷静",
        "stats.str": 9,
        "stats.dex": 8,
        "identity.title": "船长",
        attachtags: ["aud"],
        attachabilities: ["witness"],
        title: "头衔",
        flag: true,
        nums: [1, 2.5],
        notes: ["a", "b"],
        tags_list: [["aud"]],
        tags_content: [["secret"]],
        "skills[0].name": "潜行",
        "inventory.0.count": 5,
        "meta.a.tag": "ok",
        "open_map.dynamic.score": 4,
        bonus: 5,
      },
      avatar: "hero.png",
    });
    const manifest = result.manifest;
    const vars = varsOf(manifest);

    assert.equal(manifest["name"], "新名");
    assert.equal(manifest["reaction"], 7);
    assert.equal(manifest["alive"], false);
    assert.equal(manifest["unit_count"], 3);
    assert.deepEqual(manifest["location"], { name: "新港", level: 1 });
    assert.deepEqual(manifest["level"], { current: 1, upgraded: 1 });
    assert.equal(manifest["avatar"], "hero.png");
    assert.deepEqual(result.postEnsureVars, { bonus: 5 });

    // 作者变量深度写入并保留同级字段
    assert.deepEqual(vars["stats"], { str: 9, dex: 8 });
    assert.deepEqual(vars["identity"], { title: "船长", rank: 1 });
    assert.deepEqual(vars["skills"], [{ name: "潜行", describe: "看清细节", level: 1 }]);
    assert.deepEqual(vars["inventory"], [{ id: "potion", count: 5 }]);
    assert.deepEqual(vars["location"], {
      map_id: "m1",
      x: 12.5,
      y: 34,
      region: "港口",
      level: 4,
    });
    assert.deepEqual(vars["meta"], { a: { tag: "ok" } });
    assert.deepEqual(vars["open_map"], { dynamic: { score: 4 } });
    assert.equal(vars["gender"], "女");
    assert.equal(vars["age"], "20");
    assert.equal(vars["personality"], "冷静");
    assert.equal(vars["title"], "头衔");
    assert.equal(vars["flag"], true);
    assert.deepEqual(vars["nums"], [1, 2.5]);
    assert.deepEqual(vars["notes"], ["a", "b"]);
    assert.deepEqual(vars["tags_list"], [["aud"]]);
    assert.deepEqual(vars["tags_content"], [["secret"]]);
    assert.deepEqual(vars["attachtags"], ["aud"]);
    assert.deepEqual(vars["attachabilities"], ["witness"]);
    assert.equal(vars["bonus"], undefined, "bonus 延迟写，不进 manifest.vars");
    assert.equal(manifest["bonus"], undefined);

    // 未覆盖字段保持原样
    assert.deepEqual(manifest["initiative"], null);
    assert.deepEqual(manifest["relations"], BASE_SNAPSHOT["relations"]);
    assert.deepEqual(manifest["tools"], BASE_SNAPSHOT["tools"]);
    assert.deepEqual(manifest["initial_memories"], BASE_SNAPSHOT["initial_memories"]);

    // 入参未被原地修改，产物与入参不共享引用
    assert.deepEqual(BASE_MANIFEST, BASE_SNAPSHOT);
    assert.notEqual(manifest, BASE_MANIFEST);
    assert.notEqual(manifest["vars"], BASE_MANIFEST["vars"]);
  });

  it("level / initiative / location / long_term_memory / 关系工具状态路由整体覆盖与合并", () => {
    const relations = [{ cid: "C1001", name: "甲", impression: "信任" }];
    const tools = [{ name: "联络", methods: ["A"], list: ["@C1001"] }];
    const statuses = [{ id: "s1", name: "中毒" }];
    const routes = { hp: { mode: "overflow" } };
    const result = apply({
      vars: {
        "level.current": 5,
        "level.upgraded": 4,
        "initiative.value": 12,
        "initiative.group": 2,
        long_term_memory: ["新记忆一", "新记忆二"],
        relations,
        tools,
        statuses,
        routes,
      },
    });
    const manifest = result.manifest;
    assert.deepEqual(manifest["level"], { current: 5, upgraded: 4 });
    assert.deepEqual(manifest["initiative"], { value: 12, group: 2 });
    assert.deepEqual(manifest["initial_memories"], ["新记忆一", "新记忆二"]);
    assert.deepEqual(manifest["relations"], relations);
    assert.deepEqual(manifest["tools"], tools);
    assert.deepEqual(manifest["statuses"], statuses);
    assert.deepEqual(manifest["routes"], routes);
    const vars = varsOf(manifest);
    for (const key of ["relations", "tools", "statuses", "routes", "long_term_memory", "level", "initiative"]) {
      assert.equal(vars[key], undefined, `${key} 不应写入 vars`);
    }

    // 容器整体覆盖：level 带作者扩展键；initiative 整体对象；location 拆分 name 与作者扩展
    const whole = apply({
      vars: {
        level: { current: 3, upgraded: 2, realm: "金丹" },
        initiative: { value: 8, group: 1 },
        location: { name: "灯塔", x: 7, region: "海岸" },
      },
    }).manifest;
    assert.deepEqual(whole["level"], { current: 3, upgraded: 2, realm: "金丹" });
    assert.deepEqual(whole["initiative"], { value: 8, group: 1 });
    assert.deepEqual(whole["location"], { name: "灯塔", level: 1 });
    assert.deepEqual(varsOf(whole)["location"], { x: 7, region: "海岸" });
  });

  it("avatar 设值 / null 清除 / 缺省保持；overrides 值深拷贝隔离", () => {
    assert.equal(apply({ avatar: "hero.png" }).manifest["avatar"], "hero.png");
    const cleared = apply({ avatar: null }, { ...structuredClone(BASE_SNAPSHOT), avatar: "old.png" }).manifest;
    assert.equal(Object.hasOwn(cleared, "avatar"), false);
    const kept = apply({}, { ...structuredClone(BASE_SNAPSHOT), avatar: "old.png" }).manifest;
    assert.equal(kept["avatar"], "old.png");

    const overrideSkills = [{ name: "潜行", describe: "无声", level: 1 }];
    const result = apply({ vars: { skills: overrideSkills } });
    (varsOf(result.manifest)["skills"] as { name: string }[])[0]!.name = "篡改";
    assert.equal(overrideSkills[0]!.name, "潜行");
  });

  it("manifest.vars 非普通对象时规范为空对象再写入", () => {
    for (const badVars of [null, ["x"], "text", 1]) {
      const base = { ...structuredClone(BASE_SNAPSHOT), vars: badVars };
      const result = apply({ vars: { title: "补写" } }, base);
      assert.deepEqual(varsOf(result.manifest), { title: "补写" });
      assert.deepEqual(base["vars"], badVars, "入参仍不被修改");
    }
  });
});

describe("applyPlayerOverridesToManifest 安全拦截与类型校验", () => {
  it("拦截 program / avatar 走 vars / 从动 / 未声明 / 非法路径", () => {
    assert.throws(() => apply({ vars: { cid: "C1" } }), /program|程序维护/);
    assert.throws(() => apply({ vars: { isPlayer: true } }), /program|程序维护/);
    assert.throws(() => apply({ vars: { group: 1 } }), /program|程序维护/);
    assert.throws(() => apply({ vars: { timer: 3 } }), /program|程序维护/);
    assert.throws(() => apply({ vars: { travel: null } }), /program|程序维护/);
    assert.throws(() => apply({ vars: { avatar: "hero.png" } }), /avatar|头像/);
    assert.throws(() => apply({ vars: { has_tag: ["aud"] } }), /从动|级联/);
    assert.throws(() => apply({ vars: { power: 10 } }), /从动|级联/);
    assert.throws(() => apply({ vars: { nope: 1 } }), /未声明/);
    assert.throws(() => apply({ vars: { "skills[*].name": "x" } }), /通配/);
    assert.throws(() => apply({ vars: { "world.name": "x" } }), /根前缀|world/);
    assert.throws(() => apply({ vars: { "location.bogus": 1 } }), /未声明/);
  });

  it("错误 valueType 直接抛带路径的中文错误（number/string/boolean/列表/挂载表/null）", () => {
    const cases: [string, unknown][] = [
      ["reaction", "5"],
      ["reaction", Number.NaN],
      ["reaction", Number.POSITIVE_INFINITY],
      ["alive", "yes"],
      ["unit_count", "3"],
      ["gender", 5],
      ["flag", 1],
      ["nums", "1,2"],
      ["nums", [1, Number.NaN]],
      ["nums", [1, "2"]],
      ["notes", "x"],
      ["notes", ["a", 1]],
      ["attachtags", "aud"],
      ["attachtags", [1]],
      ["attachabilities", [null]],
      ["tags_list", [[""]]],
      ["tags_list", [{ name: "aud", level: 1 }]],
      ["tags_content", [[""]]],
      ["tags_content", "aud"],
      ["initiative.value", "5"],
      ["initiative.group", Number.NaN],
      ["stats.str", "9"],
      ["skills[0].name", 1],
      ["location.map_id", 2],
      ["location.x", "12"],
      ["skills", "not-array"],
      ["skills", {}],
      ["meta", []],
      ["stats", "not-object"],
      ["identity", []],
      ["level", []],
    ];
    for (const [path, value] of cases) {
      assert.throws(
        () => apply({ vars: { [path]: value } }),
        (err: unknown) => err instanceof Error && err.message.includes(path),
        `应拒绝 ${path}=${JSON.stringify(value)} 且错误含路径`,
      );
    }
  });

  it("name / location.name 非空字符串与容器子对象脏键校验", () => {
    assert.throws(() => apply({ vars: { name: "" } }), /name/);
    assert.throws(() => apply({ vars: { name: 1 } }), /name/);
    assert.throws(() => apply({ vars: { "location.name": "" } }), /location\.name/);
    assert.throws(() => apply({ vars: { location: { name: "" } } }), /location\.name/);
    assert.throws(() => apply({ vars: { location: { name: "x", bogus: 1 } } }), /未声明字段/);
    assert.throws(() => apply({ vars: { level: { current: "3" } } }), /level\.current/);
    assert.throws(() => apply({ vars: { level: { bogus: 1 } } }), /未声明字段/);
    assert.throws(() => apply({ vars: { initiative: { value: "x" } } }), /initiative\.value/);
    assert.throws(() => apply({ vars: { location: "x" } }), /对象/);
    assert.throws(() => apply({ vars: { relations: "x" } }), /数组/);
    assert.throws(() => apply({ vars: { tools: {} } }), /数组/);
    assert.throws(() => apply({ vars: { statuses: null } }), /数组/);
    assert.throws(() => apply({ vars: { routes: [] } }), /对象/);
  });

  it("nullable 字段接受 null，非 nullable 拒绝 null", () => {
    const manifest = apply({ vars: { "initiative.value": null } }).manifest;
    assert.deepEqual(manifest["initiative"], { value: null, group: null });
    assert.throws(() => apply({ vars: { gender: null } }), /gender/);
    assert.throws(() => apply({ vars: { nums: null } }), /nums/);
  });
});

// ---------------------------------------------------------------------------
// validateWorldOverridePath / validateUiEventVarPatch / applyUiEventVarPatchesToTrees
// ---------------------------------------------------------------------------

const UI_EVENT_TPL = parseVarsTemplate({
  world: {
    children: {
      time: { children: { season: "string" } },
      mood: "string",
      rate: "number",
      derived_tax: {
        valueType: "number",
        formula: { expr: "r * 2", binds: { r: "rate" } },
      },
      climate: { children: { weather: "string", temp: "number" } },
      mixed_box: {
        children: {
          note: "string",
          calc: {
            valueType: "number",
            formula: { expr: "r + 1", binds: { r: "rate" } },
          },
        },
      },
      rumors: { array: { children: { title: "string", weight: "number" } } },
      closed_map: { map: { children: { flag: "boolean" }, keys: ["north", "south"] } },
    },
  },
  character: TEMPLATE_RAW.character,
  types: {},
});
const WORLD_WITH_PROJ = {
  ...UI_EVENT_TPL.world,
  children: {
    ...UI_EVENT_TPL.world.children,
    ro_proj: { kind: "terminal" as const, valueType: "string" as const, projectionOnly: true },
  },
};

describe("validateWorldOverridePath", () => {
  it("放行合法作者字段、time 作者分叉、数组下标、封闭映射键", () => {
    assert.equal(validateWorldOverridePath(UI_EVENT_TPL.world, "mood").kind, "terminal");
    assert.equal(validateWorldOverridePath(UI_EVENT_TPL.world, "time.season").kind, "terminal");
    assert.equal(validateWorldOverridePath(UI_EVENT_TPL.world, "climate").kind, "container");
    assert.equal(validateWorldOverridePath(UI_EVENT_TPL.world, "rumors[0].title").kind, "terminal");
    assert.equal(validateWorldOverridePath(UI_EVENT_TPL.world, "closed_map.north.flag").kind, "terminal");
  });

  it("拦截 program / formula / projectionOnly / 含从动容器 / 非法前缀与语法", () => {
    const cases: [string, RegExp][] = [
      ["", /不能为空/],
      [" mood", /空白/],
      ["a..b", /\.\./],
      ["rumors[*].title", /通配/],
      ["__proto__", /不允许的字段名/],
      ["world.mood", /根前缀/],
      ["characters.C0.name", /根前缀/],
      ["sys.schema_version", /根前缀/],
      ["player.name", /根前缀/],
      ["unknown", /未声明/],
      ["time", /program|程序维护/],
      ["time.clock", /program|程序维护/],
      ["directives", /program|程序维护/],
      ["directives.god", /program|程序维护/],
      ["incident", /program|程序维护/],
      ["incident.text", /program|程序维护/],
      ["derived_tax", /从动/],
      ["mixed_box", /从动|程序维护/],
      ["ro_proj", /只读投影/],
      ["closed_map.east.flag", /未声明键/],
      ["rumors.bad.title", /数字下标/],
    ];
    for (const [p, re] of cases) {
      assert.throws(() => validateWorldOverridePath(WORLD_WITH_PROJ, p), re, `应拒绝 world 路径 "${p}"`);
    }
  });
});

describe("validateUiEventVarPatch / applyUiEventVarPatchesToTrees", () => {
  it("validateUiEventVarPatch 校验前缀、非空、类型与主角 name/location 规则", () => {
    const valid = validateUiEventVarPatch(UI_EVENT_TPL, {
      "player.name": "新主角",
      "player.stats": { str: 8 },
      "world.mood": "晴朗",
      "world.time.season": "秋",
    });
    assert.equal(valid.length, 4);

    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, {}), /至少包含 1 个键/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { name: "x" }), /player\." 或 "world\./);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "sys.x": 1 }), /player\." 或 "world\./);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "characters.C0.name": "x" }), /player\." 或 "world\./);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "player.name": "" }), /非空字符串/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "player.location.name": "" }), /非空字符串/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "player.location": { coords: [] } }), /location\.coords/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "world.rate": "bad" }), /number/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "world.time.clock": 5 }), /program|程序维护/);
    assert.throws(() => validateUiEventVarPatch(UI_EVENT_TPL, { "world.derived_tax": 5 }), /从动/);
  });

  it("applyUiEventVarPatchesToTrees 保留末端 tags 外壳、深合并容器、不修改入参", () => {
    const worldTree: Record<string, unknown> = {
      time: {
        clock: { value: 0, tags: [] },
        season: { value: "春", tags: [["season_tag"]] },
      },
      mood: { value: "阴", tags: [["mood_tag"]], detags: ["old"], extend_tags: [["ext"]] },
      climate: {
        weather: { value: "雨", tags: [["w_tag"]] },
        temp: { value: 15, tags: [["t_tag"]] },
      },
      rumors: [],
    };
    const playerTree: Record<string, unknown> = {
      stats: {
        str: { value: 3, tags: [["str_tag"]] },
        dex: { value: 4, tags: [["dex_tag"]] },
      },
      gender: { value: "未知", tags: [["g_tag"]] },
      skills: [],
    };
    const worldSnap = structuredClone(worldTree);
    const playerSnap = structuredClone(playerTree);

    const res = applyUiEventVarPatchesToTrees(
      { world: worldTree, player: playerTree },
      UI_EVENT_TPL,
      {
        "world.mood": "晴",
        "world.climate": { weather: "多云" },
        "world.time.season": "夏",
        "world.rumors": [{ title: "传言一", weight: 2 }],
        "player.stats": { str: 9 },
        "player.gender": "女",
        "player.title": "行者",
      },
    );

    assert.equal(res.worldTouched, true);
    assert.equal(res.playerTouched, true);
    assert.deepEqual(res.changedPaths, [
      "world.mood",
      "world.climate",
      "world.time.season",
      "world.rumors",
      "player.stats",
      "player.gender",
      "player.title",
    ]);

    // 保留已有末端外壳元数据
    assert.deepEqual(res.world["mood"], {
      value: "晴",
      tags: [["mood_tag"]],
      detags: ["old"],
      extend_tags: [["ext"]],
    });
    assert.deepEqual(res.world["climate"], {
      weather: { value: "多云", tags: [["w_tag"]] },
      temp: { value: 15, tags: [["t_tag"]] },
    });
    assert.deepEqual((res.world["time"] as Record<string, unknown>)["season"], {
      value: "夏",
      tags: [["season_tag"]],
    });
    assert.deepEqual(res.world["rumors"], [{ title: "传言一", weight: 2 }]);
    assert.deepEqual(res.player["stats"], {
      str: { value: 9, tags: [["str_tag"]] },
      dex: { value: 4, tags: [["dex_tag"]] },
    });
    assert.deepEqual(res.player["gender"], { value: "女", tags: [["g_tag"]] });
    assert.equal(res.player["title"], "行者");

    // 入参零修改
    assert.deepEqual(worldTree, worldSnap);
    assert.deepEqual(playerTree, playerSnap);

    // 任一路径非法则整体抛错且不改动入参
    assert.throws(() =>
      applyUiEventVarPatchesToTrees(
        { world: worldTree, player: playerTree },
        UI_EVENT_TPL,
        {
          "world.mood": "暴风",
          "world.time.clock": 999,
        },
      ),
    );
    assert.deepEqual(worldTree, worldSnap);
    assert.deepEqual(playerTree, playerSnap);
  });
});

describe("validateUiEventVarPatch self 前缀与 allowedPaths 白名单", () => {
  it("actorPrefix=self 允许 self./world.，拒绝 player./characters./sys.，默认仍只认 player.", () => {
    const valid = validateUiEventVarPatch(
      UI_EVENT_TPL,
      {
        "self.name": "新主角",
        "self.stats": { str: 8 },
        "self.location.name": "港口",
        "world.mood": "晴",
      },
      { actorPrefix: "self" },
    );
    assert.equal(valid.length, 4);
    assert.equal(valid[0]!.domain, "player");
    assert.equal(valid[0]!.relPath, "name");

    const selfPrefixError = /self\." 或 "world\./;
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "player.name": "x" }, { actorPrefix: "self" }),
      selfPrefixError,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "characters.C0.name": "x" }, { actorPrefix: "self" }),
      selfPrefixError,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "sys.x": 1 }, { actorPrefix: "self" }),
      selfPrefixError,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "self.name": "" }, { actorPrefix: "self" }),
      /非空字符串/,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "self.location": { coords: [] } }, { actorPrefix: "self" }),
      /self\.location\.coords/,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "self.name": "x" }),
      /player\." 或 "world\./,
    );

    const both = validateUiEventVarPatch(
      UI_EVENT_TPL,
      {
        "player.name": "甲",
        "self.gender": "女",
        "world.mood": "雨",
      },
      { actorPrefix: "both" },
    );
    assert.equal(both.length, 3);
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "sys.x": 1 }, { actorPrefix: "both" }),
      /player\."、"self\." 或 "world\./,
    );
  });

  it("allowedPaths 白名单按 player→self 归一匹配，允许子字段，空数组拒绝全部路径", () => {
    const ok = validateUiEventVarPatch(
      UI_EVENT_TPL,
      {
        "player.name": "甲",
        "self.gender": "女",
        "world.mood": "晴",
        "world.climate.weather": "雨",
      },
      {
        actorPrefix: "both",
        allowedPaths: ["self.name", "self.gender", "world.mood", "world.climate.*"],
      },
    );
    assert.equal(ok.length, 4);

    assert.throws(
      () =>
        validateUiEventVarPatch(
          UI_EVENT_TPL,
          { "player.stats": { str: 1 } },
          { allowedPaths: ["self.stats.str"] },
        ),
      /allowedPaths/,
    );
    assert.throws(
      () =>
        validateUiEventVarPatch(
          UI_EVENT_TPL,
          { "world.climate.temp": 1 },
          { allowedPaths: ["world.climate.weather"] },
        ),
      /allowedPaths/,
    );
    assert.throws(
      () => validateUiEventVarPatch(UI_EVENT_TPL, { "world.mood": "晴" }, { allowedPaths: [] }),
      /allowedPaths/,
    );
  });

  it("applyUiEventVarPatchesToTrees 透传 self 前缀与 allowedPaths", () => {
    const trees = {
      world: {
        time: {
          clock: { value: 0, tags: [] },
          season: { value: "春", tags: [] },
        },
        mood: { value: "阴", tags: [["mood_tag"]] },
        climate: {
          weather: { value: "雨", tags: [] },
          temp: { value: 15, tags: [] },
        },
      },
      player: {
        stats: {
          str: { value: 3, tags: [] },
          dex: { value: 4, tags: [] },
        },
        gender: { value: "未知", tags: [["g_tag"]] },
        skills: [],
      },
    };
    const snapshot = structuredClone(trees);
    const res = applyUiEventVarPatchesToTrees(
      trees,
      UI_EVENT_TPL,
      {
        "self.gender": "女",
        "self.stats.str": 9,
        "world.mood": "晴",
      },
      {
        actorPrefix: "self",
        allowedPaths: ["self.gender", "self.stats", "world.mood"],
      },
    );
    assert.equal(res.playerTouched, true);
    assert.equal(res.worldTouched, true);
    assert.deepEqual(res.changedPaths, ["self.gender", "self.stats.str", "world.mood"]);
    assert.deepEqual(res.player["gender"], { value: "女", tags: [["g_tag"]] });
    assert.deepEqual(res.player["stats"], {
      str: { value: 9, tags: [] },
      dex: { value: 4, tags: [] },
    });
    assert.deepEqual(res.world["mood"], { value: "晴", tags: [["mood_tag"]] });
    assert.deepEqual(trees, snapshot);

    assert.throws(
      () =>
        applyUiEventVarPatchesToTrees(
          trees,
          UI_EVENT_TPL,
          { "self.stats": { str: 9 } },
          { actorPrefix: "self", allowedPaths: ["self.gender"] },
        ),
      /allowedPaths/,
    );
    assert.deepEqual(trees, snapshot);
  });
});

describe("uiEvents.ts 契约解析与白名单匹配", () => {
  it("parseUiEventNpcConfig 接受合法配置并保留字段", () => {
    const config = parseUiEventNpcConfig(
      {
        prompt: " 与商人交易 ",
        contextPaths: ["world", "self.stats", "world.tasks.q1"],
        allowedPaths: ["world.tasks.*", "world.tasks.*.status", "self.items", "self.*.flag"],
        returnSyntax: { description: "返回 JSON", example: { price: 10 } },
      },
      "shop",
    );
    assert.deepEqual(config, {
      prompt: " 与商人交易 ",
      contextPaths: ["world", "self.stats", "world.tasks.q1"],
      allowedPaths: ["world.tasks.*", "world.tasks.*.status", "self.items", "self.*.flag"],
      returnSyntax: { description: "返回 JSON", example: { price: 10 } },
    });
    assert.equal(
      parseUiEventNpcConfig({ prompt: "x", returnSyntax: "任意文本" }).returnSyntax,
      "任意文本",
    );
    assert.deepEqual(
      parseUiEventNpcConfig({ prompt: "x", returnSyntax: { example: null } }).returnSyntax,
      { example: null },
    );
    assert.deepEqual(
      parseUiEventNpcConfig({ prompt: "x", returnSyntax: { description: "仅描述" } }).returnSyntax,
      { description: "仅描述" },
    );
  });

  it("parseUiEventNpcConfig 拒绝未知字段、空 prompt、非法路径与非法 returnSyntax", () => {
    const badConfigs: [unknown, RegExp][] = [
      [null, /必须是普通对象/],
      [[], /必须是普通对象/],
      [{}, /prompt/],
      [{ prompt: "   " }, /prompt/],
      [{ prompt: 1 }, /prompt/],
      [{ prompt: "x", extra: 1 }, /未知字段/],
      [{ prompt: "x", contextPaths: [] }, /contextPaths/],
      [{ prompt: "x", contextPaths: "world" }, /contextPaths/],
      [{ prompt: "x", contextPaths: [1] }, /contextPaths.*必须是字符串/],
      [{ prompt: "x", contextPaths: [""] }, /contextPaths.*不能为空/],
      [{ prompt: "x", contextPaths: [" self.stats"] }, /contextPaths.*空白/],
      [{ prompt: "x", contextPaths: ["a.b"] }, /contextPaths.*开头/],
      [{ prompt: "x", contextPaths: ["world."] }, /contextPaths.*空路径段/],
      [{ prompt: "x", contextPaths: ["world.a..b"] }, /contextPaths.*\.\./],
      [{ prompt: "x", contextPaths: ["world.a.*"] }, /contextPaths.*通配符/],
      [{ prompt: "x", contextPaths: ["world.__proto__"] }, /contextPaths.*危险键/],
      [{ prompt: "x", contextPaths: ["self.constructor"] }, /contextPaths.*危险键/],
      [{ prompt: "x", allowedPaths: [] }, /allowedPaths/],
      [{ prompt: "x", allowedPaths: ["world"] }, /allowedPaths.*开头/],
      [{ prompt: "x", allowedPaths: ["player.items"] }, /allowedPaths.*开头/],
      [{ prompt: "x", allowedPaths: ["world.a..b"] }, /allowedPaths.*\.\./],
      [{ prompt: "x", allowedPaths: ["world.a*"] }, /allowedPaths.*通配符/],
      [{ prompt: "x", allowedPaths: ["world.prototype"] }, /allowedPaths.*危险键/],
      [{ prompt: "x", returnSyntax: 123 }, /returnSyntax/],
      [{ prompt: "x", returnSyntax: "   " }, /returnSyntax/],
      [{ prompt: "x", returnSyntax: {} }, /至少需要提供/],
      [{ prompt: "x", returnSyntax: { description: "   " } }, /description/],
      [{ prompt: "x", returnSyntax: { description: "x", extra: 1 } }, /未知字段/],
    ];
    for (const [raw, pattern] of badConfigs) {
      assert.throws(() => parseUiEventNpcConfig(raw, "shop"), pattern, `应拒绝 ${JSON.stringify(raw)}`);
    }
    assert.doesNotThrow(() => parseUiEventNpcConfig({ prompt: "x", allowedPaths: ["world.*", "self.items"] }));
    assert.doesNotThrow(() => parseUiEventNpcConfig({ prompt: "x", contextPaths: ["world", "self"] }));
  });

  it("parseUiEventsRegistry 容忍 undefined/null，严格校验条目与 npc", () => {
    assert.deepEqual(parseUiEventsRegistry(undefined), {});
    assert.deepEqual(parseUiEventsRegistry(null), {});
    assert.deepEqual(EMPTY_UI_EVENTS_REGISTRY, {});
    assert.equal(Object.isFrozen(EMPTY_UI_EVENTS_REGISTRY), true);

    const registry = parseUiEventsRegistry({
      shop: {
        event: "shop",
        entry: "shop/index.html",
        title: "商店",
        npc: { prompt: "卖货", allowedPaths: ["self.items"], contextPaths: ["world.mood"] },
      },
      tavern: { event: "tavern", entry: "tavern.html" },
    });
    assert.deepEqual(registry, {
      shop: {
        event: "shop",
        entry: "shop/index.html",
        title: "商店",
        npc: { prompt: "卖货", allowedPaths: ["self.items"], contextPaths: ["world.mood"] },
      },
      tavern: { event: "tavern", entry: "tavern.html" },
    });

    const badRegistries: [unknown, RegExp][] = [
      [[], /普通对象/],
      ["x", /普通对象/],
      [{ shop: "x" }, /普通对象/],
      [{ "  ": { event: "x", entry: "a.html" } }, /空事件名/],
      [{ shop: { event: "", entry: "a.html" } }, /event/],
      [{ shop: { event: "shop" } }, /entry/],
      [{ shop: { event: "shop", entry: "a.html", extra: 1 } }, /未知字段/],
      [{ shop: { event: "shop", entry: "a.html", title: 1 } }, /title/],
      [{ shop: { event: "shop", entry: "a.html", title: "  " } }, /title/],
      [{ shop: { event: "shop", entry: "a.html", npc: { prompt: " " } } }, /prompt/],
      [{ shop: { event: "shop", entry: "a.html", npc: { prompt: "x", extra: 1 } } }, /未知字段/],
    ];
    for (const [raw, pattern] of badRegistries) {
      assert.throws(() => parseUiEventsRegistry(raw), pattern, `应拒绝 ${JSON.stringify(raw)}`);
    }
  });

  it("parsePendingUiEvents 严格校验数组每项与 id 唯一，makePendingUiEventId 生成稳定键", () => {
    const pending = [
      {
        id: "C0::shop::t1::",
        event: "shop",
        targetCid: "C0",
        payload: { npc: "铁匠" },
        triggerId: "t1",
      },
      {
        id: "C1::quest::t2::b1",
        event: "quest",
        targetCid: "C1",
        payload: {},
        triggerId: "t2",
        bindingKey: "b1",
      },
    ];
    assert.deepEqual(parsePendingUiEvents(pending), pending);
    assert.equal(makePendingUiEventId("C0", "shop", "t1"), "C0::shop::t1::");
    assert.equal(makePendingUiEventId("C1", "quest", "t2", "b1"), "C1::quest::t2::b1");

    const badPending: [unknown, RegExp][] = [
      [{}, /数组/],
      [null, /数组/],
      [[null], /非法/],
      [[{ ...pending[0]!, id: " " }], /id/],
      [[{ ...pending[0]!, event: "" }], /event/],
      [[{ ...pending[0]!, targetCid: "" }], /targetCid/],
      [[{ ...pending[0]!, payload: [] }], /payload/],
      [[{ ...pending[0]!, triggerId: 1 }], /triggerId/],
      [[{ ...pending[0]!, bindingKey: 1 }], /bindingKey/],
      [[{ ...pending[0]!, extra: 1 }], /Unrecognized|非法/],
      [[pending[0], pending[0]], /重复/],
    ];
    for (const [raw, pattern] of badPending) {
      assert.throws(() => parsePendingUiEvents(raw), pattern, `应拒绝 ${JSON.stringify(raw)}`);
    }
  });

  it("matchesUiEventAllowedPath 归一 player→self 并支持末段/中段段级通配", () => {
    assert.equal(matchesUiEventAllowedPath("world.tasks.q1", ["world.tasks.*"]), true);
    assert.equal(matchesUiEventAllowedPath("world.tasks.q1.status", ["world.tasks.*"]), true);
    assert.equal(matchesUiEventAllowedPath("world.tasks", ["world.tasks.*"]), false);
    assert.equal(matchesUiEventAllowedPath("world.tasks.q1.title", ["world.tasks.*.status"]), false);
    assert.equal(matchesUiEventAllowedPath("world.tasks.q1.status", ["world.tasks.*.status"]), true);
    assert.equal(
      matchesUiEventAllowedPath("world.tasks.q1.status.extra", ["world.tasks.*.status"]),
      true,
    );
    assert.equal(matchesUiEventAllowedPath("self.items", ["self.items"]), true);
    assert.equal(matchesUiEventAllowedPath("self.items.0.count", ["self.items"]), true);
    assert.equal(matchesUiEventAllowedPath("player.items.0.count", ["self.items"]), true);
    assert.equal(matchesUiEventAllowedPath("player.stats.str", ["self.*"]), true);
    assert.equal(matchesUiEventAllowedPath("world.anything.deep", ["world.*"]), true);
    assert.equal(matchesUiEventAllowedPath("world.stats.str", ["self.*"]), false);
    assert.equal(matchesUiEventAllowedPath("characters.C0.name", ["self.items"]), false);
    assert.equal(matchesUiEventAllowedPath("sys.schema_version", ["world.*"]), false);
    assert.equal(matchesUiEventAllowedPath("self.items", []), false);
    assert.equal(matchesUiEventAllowedPath("self.items", ["world.mood", "self.gender"]), false);
  });
});
