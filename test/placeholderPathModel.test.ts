// web 占位符引用寻路与 chip 序列化单测（零 IO 纯逻辑，unit 层）。
import assert from "node:assert/strict";
import test from "node:test";
import { createPlaceholderEditor } from "../web/views/placeholder-editor.js";
import {
  SORT_DIRS,
  SORT_TYPES,
  TRAVERSAL_MODES,
  buildPlaceholderCatalog,
  buildRefMenu,
  buildSortPathMenu,
  deriveEntrySource,
  expandArray,
  expandMap,
  joinPathTokens,
  normalizeSortSpec,
  serializeSortSpec,
  splitPathCalls,
  type RefMenuArray,
  type RefMenuBranch,
  type RefMenuEndpoint,
  type RefMenuMap,
  type RefMenuNode,
} from "../web/views/placeholder-path-model.js";

const TEMPLATE = {
  world: {
    children: {
      regions: { array: { children: { name: "string", danger: "number" } } },
      note: "string",
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      items: { array: { children: { name: "string", count: "number" } } },
      traits: { array: { type: "trait" } },
    },
  },
  types: {
    trait: { children: { label: "string", marks: "tag_list" } },
  },
};

/** 服务端框架声明（GET /api/framework 载荷；菜单的框架字段来源）。 */
const FRAMEWORK = {
  character: {
    cid: "string",
    name: "string",
    level: { children: { current: "number", upgraded: "number" } },
    location: { children: { name: "string" } },
    relations: { array: { children: { cid: "string", name: "string", impression: "string" } } },
    timer: "number",
  },
  world: {
    time: {
      children: {
        clock: { valueType: "number", required: true },
      },
    },
  },
  policies: {},
};

function endpointsOf(nodes: RefMenuNode[]): string[] {
  return nodes.filter((n): n is RefMenuEndpoint => n.kind === "endpoint").map((n) => n.path);
}

test("splitPathCalls/joinPathTokens 往返恒等", () => {
  const cases = [
    "",
    "纯文本无调用",
    "{events[*].content}",
    "前{events[*].content}中{characters.*.name}后",
    "{prose_window.content}{prose_window.owner}",
    "含空格 { not-a-path } 与双花 {{x}} 原样保留",
    "{world.time.periods[*].key}\n{characters.C1001.items[0].name}",
    "{world.regions[*].marks.tags}",
  ];
  for (const text of cases) {
    assert.deepEqual(joinPathTokens(splitPathCalls(text)), text);
  }
});

test("splitPathCalls 提取路径（去花括号、按出现顺序）", () => {
  const tokens = splitPathCalls("a{events[*].content}b{lores[*].id}c");
  assert.deepEqual(tokens, [
    { type: "text", value: "a" },
    { type: "path", value: "events[*].content" },
    { type: "text", value: "b" },
    { type: "path", value: "lores[*].id" },
    { type: "text", value: "c" },
  ]);
});

test("splitPathCalls 识别含中文键名/连字符的路径调用；JSON 示例保留为文本", () => {
  assert.deepEqual(splitPathCalls("前{characters[*].stats.生命.current}后"), [
    { type: "text", value: "前" },
    { type: "path", value: "characters[*].stats.生命.current" },
    { type: "text", value: "后" },
  ]);
  assert.deepEqual(splitPathCalls("{characters[*].items[*].effects.毒-弱.effect}"), [
    { type: "path", value: "characters[*].items[*].effects.毒-弱.effect" },
  ]);
  assert.deepEqual(splitPathCalls('{"a": 1}'), [{ type: "text", value: '{"a": 1}' }]);
});

const SOURCES = ["prose_window", "cast"] as const;

/** 顶层两大类：「路径」= 落盘四根逐级树；「程序」= 组装源 → content/owner。 */
function diskItems(roots: RefMenuNode[]): RefMenuNode[] {
  const disk = roots[0] as RefMenuBranch;
  assert.equal(disk.kind, "branch");
  assert.equal(disk.label, "路径");
  return disk.children;
}

test("buildRefMenu：顶层 = 路径/程序两大类；程序 = 组装源列表 → content/owner 两末端", () => {
  const roots = buildRefMenu(TEMPLATE, SOURCES, FRAMEWORK);
  assert.deepEqual(roots.map((n) => n.label), ["路径", "程序"]);
  const program = roots[1] as RefMenuBranch;
  assert.deepEqual(program.children.map((n) => n.label), ["prose_window", "cast"]);
  const pw = program.children[0] as RefMenuBranch;
  assert.deepEqual(endpointsOf(pw.children), ["prose_window.content", "prose_window.owner"]);
});

test("buildRefMenu：路径类 = 落盘四根，events/lores 镜像结构逐级到末端（lores 为多世界书映射）", () => {
  const roots = diskItems(buildRefMenu(TEMPLATE, SOURCES, FRAMEWORK, ["default", "geo"]));
  assert.equal(roots.length, 4);
  const events = roots[0] as RefMenuArray;
  assert.equal(events.kind, "array");
  assert.equal(events.axis, "index");
  const eventChildren = expandArray(events, "*");
  assert.deepEqual(endpointsOf(eventChildren), [
    "events[*].id",
    "events[*].t",
    "events[*].seq",
    "events[*].kind",
    "events[*].location",
    "events[*].content",
  ]);
  const lores = roots[1] as RefMenuMap;
  assert.equal(lores.kind, "map");
  const starChildren = expandMap(lores, "*");
  assert.equal((starChildren[0] as RefMenuEndpoint).path, "lores[*].key");
  const starArray = starChildren[1] as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(starArray, "*")), [
    "lores[*][*].id",
    "lores[*][*].content",
    "lores[*][*].order",
    "lores[*][*].enabled",
  ]);
  const geoChildren = expandMap(lores, "geo");
  assert.deepEqual(endpointsOf(expandArray(geoChildren[0] as RefMenuArray, "*")), [
    "lores.geo[*].id",
    "lores.geo[*].content",
    "lores.geo[*].order",
    "lores.geo[*].enabled",
  ]);
  // 已知书本快捷分支也出现在 children 中
  assert.deepEqual(
    lores.children.map((c) => c.label),
    ["default", "geo", "[*]"],
  );
});

test("expandArray：数字下标与 characters 根 cid 轴", () => {
  const roots = diskItems(buildRefMenu(TEMPLATE, SOURCES, FRAMEWORK));
  const events = roots[0] as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(events, "3")).at(-1), "events[3].content");

  const chars = roots[2] as RefMenuArray;
  assert.equal(chars.join, "dot");
  assert.equal(chars.axis, "cid");
  const star = expandArray(chars, "*");
  // 框架声明并入（cid/name 等）+ 作者子树（items/traits/attachtags/tags）
  assert.ok(endpointsOf(star).includes("characters.*.cid"));
  assert.ok(endpointsOf(star).includes("characters.*.name"));
  const cid = expandArray(chars, "C1001");
  assert.ok(endpointsOf(cid).includes("characters.C1001.name"));
  const items = star.find((n) => n.kind === "array" && n.prefix === "characters.*.items") as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(items, "*")), [
    "characters.*.items[*].name",
    "characters.*.items[*].count",
  ]);
});

test("tag_list 末端出 值/.tags 两末端项；类型引用内联；world 框架声明（time）并入", () => {
  const roots = diskItems(buildRefMenu(TEMPLATE, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  const star = expandArray(chars, "*");
  const traits = star.find((n) => n.kind === "array" && n.prefix === "characters.*.traits") as RefMenuArray;
  // {type:"trait"} 内联：label 末端 + marks tag_list 双末端
  assert.deepEqual(endpointsOf(expandArray(traits, "*")), [
    "characters.*.traits[*].label",
    "characters.*.traits[*].marks",
    "characters.*.traits[*].marks.tags",
  ]);

  const world = roots[3] as RefMenuBranch;
  assert.equal(world.kind, "branch");
  const time = world.children.find((n) => n.kind === "branch" && n.label === "time") as RefMenuBranch;
  assert.ok(endpointsOf(time.children).includes("world.time.clock"));
  const regions = world.children.find((n) => n.kind === "array") as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(regions, "*")), [
    "world.regions[*].name",
    "world.regions[*].danger",
  ]);
});

test("框架沿途节点下的作者分叉并入菜单：location 同时出 name/region、time 同时出 clock 与 season", () => {
  const template = {
    ...TEMPLATE,
    character: {
      children: {
        ...TEMPLATE.character.children,
        location: { children: { region: "string" } },
      },
    },
    world: {
      children: {
        ...TEMPLATE.world.children,
        time: { children: { season: "string" } },
      },
    },
  };
  const roots = diskItems(buildRefMenu(template, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  const cidItems = expandArray(chars, "C1001");
  const location = cidItems.find((n) => n.kind === "branch" && n.label === "location") as RefMenuBranch;
  assert.ok(location, "框架系统的 location 容器应逐级展开");
  assert.deepEqual(endpointsOf(location.children), [
    "characters.C1001.location.name",
    "characters.C1001.location.region",
  ]);

  const world = roots[3] as RefMenuBranch;
  const time = world.children.find((n) => n.kind === "branch" && n.label === "time") as RefMenuBranch;
  const timePaths = endpointsOf(time.children);
  assert.ok(timePaths.includes("world.time.clock"), "系统时间字段");
  assert.ok(timePaths.includes("world.time.season"), "作者扩展字段");
});

test("varsTemplate 缺失降级：events/lores 与框架声明（characters/world）仍可展开", () => {
  const roots = diskItems(buildRefMenu(null, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  assert.ok(endpointsOf(expandArray(chars, "*")).includes("characters.*.name"));
  const world = roots[3] as RefMenuBranch;
  const time = world.children.find((n) => n.kind === "branch" && n.label === "time") as RefMenuBranch;
  assert.ok(endpointsOf(time.children).includes("world.time.clock"));
});

test("类型引用成环护断：循环类型展开为空", () => {
  const cyclic = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        links: { array: { type: "node" } },
      },
    },
    types: { node: { children: { next: { array: { type: "node" } }, label: "string" } } },
  };
  const roots = diskItems(buildRefMenu(cyclic, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  const star = expandArray(chars, "*");
  const links = star.find((n) => n.kind === "array" && n.prefix === "characters.*.links") as RefMenuArray;
  const level1 = expandArray(links, "*");
  assert.ok(endpointsOf(level1).includes("characters.*.links[*].label"));
  const next = level1.find((n) => n.kind === "array") as RefMenuArray;
  assert.deepEqual(expandArray(next, "*"), []); // 循环类型不再展开
});

// ---------------------------------------------------------------------------
// map（键值映射）寻路：封闭 keys 预设项 + [*]、开放动态键 + 手输轴
// ---------------------------------------------------------------------------

/** 映射菜单模板：traits 封闭 keys 引用类型 / index 开放动态引用类型 / flags 内联元素结构。 */
const MAP_TEMPLATE = {
  world: {
    children: {
      flags: { map: { children: { on: "boolean", note: "string" } } },
      slots: { map: { children: { key: "string", from: "number" } } },
      regions: { children: { name: "string" } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
      traits: { map: { type: "trait", keys: ["HP", "MP"] } },
      index: { map: { type: "trait" } },
      links: { map: { type: "node" } },
    },
  },
  types: {
    trait: { children: { label: "string", marks: "tag_list" } },
    node: { children: { next: { map: { type: "node" } }, label: "string" } },
  },
};

function mapItems() {
  const roots = diskItems(buildRefMenu(MAP_TEMPLATE, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  return { roots, star: expandArray(chars, "*") };
}

test("封闭 map：预设 keys 直接列常规子级 + [*] 遍历项（引用类型元素内联）", () => {
  const { star } = mapItems();
  const traits = star.find((n) => n.kind === "map" && n.prefix === "characters.*.traits") as RefMenuMap;
  assert.ok(traits, "缺 traits map 菜单项");
  assert.deepEqual(traits.keys, ["HP", "MP"]);
  assert.deepEqual(traits.children.map((n) => n.label), ["HP", "MP", "[*]"]);

  const hp = traits.children[0] as RefMenuBranch;
  assert.deepEqual(endpointsOf(hp.children), [
    "characters.*.traits.HP.label",
    "characters.*.traits.HP.marks",
    "characters.*.traits.HP.marks.tags",
  ]);
  const wildcard = traits.children[2] as RefMenuBranch;
  assert.deepEqual(endpointsOf(wildcard.children), [
    "characters.*.traits[*].key",
    "characters.*.traits[*].label",
    "characters.*.traits[*].marks",
    "characters.*.traits[*].marks.tags",
  ]);
});

test("map 手输动态键轴：expandMap 按 `前缀.键名` 展开（[*] 走 `前缀[*]`）", () => {
  const { star } = mapItems();
  const traits = star.find((n) => n.kind === "map" && n.prefix === "characters.*.traits") as RefMenuMap;
  assert.deepEqual(endpointsOf(expandMap(traits, "LUCK")), [
    "characters.*.traits.LUCK.label",
    "characters.*.traits.LUCK.marks",
    "characters.*.traits.LUCK.marks.tags",
  ]);
  assert.deepEqual(endpointsOf(expandMap(traits, "*")), [
    "characters.*.traits[*].key",
    "characters.*.traits[*].label",
    "characters.*.traits[*].marks",
    "characters.*.traits[*].marks.tags",
  ]);
});

test("开放动态 map：keys = null，子级只有 [*] 遍历项", () => {
  const { star } = mapItems();
  const index = star.find((n) => n.kind === "map" && n.prefix === "characters.*.index") as RefMenuMap;
  assert.equal(index.keys, null);
  assert.deepEqual(index.children.map((n) => n.label), ["[*]"]);
  assert.deepEqual(endpointsOf(expandMap(index, "HP")), [
    "characters.*.index.HP.label",
    "characters.*.index.HP.marks",
    "characters.*.index.HP.marks.tags",
  ]);
});

test("内联元素结构的 map（world.flags）展开为常规子级", () => {
  const roots = diskItems(buildRefMenu(MAP_TEMPLATE, SOURCES, FRAMEWORK));
  const world = roots[3] as RefMenuBranch;
  const flags = world.children.find((n) => n.kind === "map") as RefMenuMap;
  assert.ok(flags, "缺 flags map 菜单项");
  assert.equal(flags.elementChildren != null, true);
  assert.equal(flags.keys, null);
  assert.deepEqual(endpointsOf(expandMap(flags, "A")), ["world.flags.A.on", "world.flags.A.note"]);
  assert.deepEqual(endpointsOf(expandMap(flags, "*")), [
    "world.flags[*].key",
    "world.flags[*].on",
    "world.flags[*].note",
  ]);
});

test("expandMap(node, \"*\"): 元素无 key 字段时列首给 .key 键名末端", () => {
  const { star } = mapItems();
  const index = star.find((n) => n.kind === "map" && n.prefix === "characters.*.index") as RefMenuMap;
  const items = expandMap(index, "*");
  assert.deepEqual(items[0], { kind: "endpoint", label: ".key（键名）", path: "characters.*.index[*].key" });
  assert.deepEqual(endpointsOf(items).slice(0, 2), [
    "characters.*.index[*].key",
    "characters.*.index[*].label",
  ]);
  // 手输具体键名（非 [*]）不给 .key 选择子
  assert.deepEqual(endpointsOf(expandMap(index, "HP")), [
    "characters.*.index.HP.label",
    "characters.*.index.HP.marks",
    "characters.*.index.HP.marks.tags",
  ]);
});

test("expandMap(node, \"*\"): 元素已有 key 字段时不重复添加 .key 末端", () => {
  const roots = diskItems(buildRefMenu(MAP_TEMPLATE, SOURCES, FRAMEWORK));
  const world = roots[3] as RefMenuBranch;
  const slots = world.children.find((n) => n.kind === "map" && n.prefix === "world.slots") as RefMenuMap;
  const keys = expandMap(slots, "*").filter(
    (n): n is RefMenuEndpoint => n.kind === "endpoint" && n.path === "world.slots[*].key",
  );
  assert.equal(keys.length, 1);
  assert.equal(keys[0]!.label, "key", "元素真实 key 字段照常出末端，不追加 .key（键名）项");
});

test("map 类型引用成环护断：循环类型展开为空", () => {
  const { star } = mapItems();
  const links = star.find((n) => n.kind === "map" && n.prefix === "characters.*.links") as RefMenuMap;
  const level1 = expandMap(links, "L1");
  assert.ok(endpointsOf(level1).includes("characters.*.links.L1.label"));
  const next = level1.find((n) => n.kind === "map") as RefMenuMap;
  assert.ok(next, "缺嵌套 map 菜单项");
  assert.deepEqual(next.children.map((n) => n.label), ["[*]"]);
  assert.deepEqual(expandMap(next, "L2"), []); // 循环类型不再展开
});

// ---------------------------------------------------------------------------
// deriveEntrySource（保存时 source 推导）
// ---------------------------------------------------------------------------

const entrySeg = (pass: string, extra?: Record<string, unknown>): Record<string, unknown> => ({
  kind: "entry",
  pass: { template: pass },
  ...extra,
});

test("deriveEntrySource：纯落盘根路径/纯静态/无路径 = undefined（source 省略）", () => {
  assert.equal(deriveEntrySource([entrySeg("{events[*].content}")], SOURCES), undefined);
  assert.equal(deriveEntrySource([entrySeg("{characters[*].cid} 与 {world.time.clock}")], SOURCES), undefined);
  assert.equal(deriveEntrySource([{ kind: "static", text: "纯文本" }], SOURCES), undefined);
  assert.equal(deriveEntrySource([entrySeg("无路径文本")], SOURCES), undefined);
  // 无法归类的路径（首段既非组装源也非落盘四根）不在此判非法，留给服务端机检
  assert.equal(deriveEntrySource([entrySeg("{foo.bar}")], SOURCES), undefined);
});

test("deriveEntrySource：组装类路径全同一 source（含分支模板扫描）→ 推得该 source", () => {
  assert.equal(deriveEntrySource([entrySeg("{prose_window.content}")], SOURCES), "prose_window");
  const seg = entrySeg("{cast.content}", {
    fail: { template: "", branches: [{ tokens: ["x"], template: "{cast.owner}" }] },
  });
  assert.equal(deriveEntrySource([seg], SOURCES), "cast");
});

test("deriveEntrySource：混多个组装源 / 组装源混落盘根 = 抛错不提交", () => {
  assert.throws(
    () => deriveEntrySource([entrySeg("{cast.content}"), entrySeg("{prose_window.content}")], SOURCES),
    /混用多个组装源/,
  );
  assert.throws(() => deriveEntrySource([entrySeg("{cast.content}{events[*].content}")], SOURCES), /混用组装源/);
});

// ---------------------------------------------------------------------------
// 双侧 TAG 列表末端的占位符寻路
// ---------------------------------------------------------------------------

/** 递归收集菜单全部末端路径。 */
function allEndpointPaths(nodes: RefMenuNode[]): string[] {
  const out: string[] = [];
  const visit = (node: RefMenuNode) => {
    if (node.kind === "endpoint") out.push(node.path);
    else if (node.kind === "branch") for (const child of node.children) visit(child);
    else if (node.kind === "array") for (const child of expandArray(node, "*")) visit(child);
    else if (node.kind === "map") for (const child of expandMap(node, "*")) visit(child);
  };
  for (const node of nodes) visit(node);
  return out;
}

test("tag_content_list 出 .tags 末端；tag_object_list 只出值末端", () => {
  const template = {
    ...TEMPLATE,
    character: {
      children: {
        ...TEMPLATE.character.children,
        content_pool: "tag_content_list",
        object_pool: "tag_object_list",
      },
    },
  };
  const paths = allEndpointPaths(buildRefMenu(template, [], FRAMEWORK));
  assert.ok(paths.includes("characters.*.content_pool"));
  assert.ok(paths.includes("characters.*.content_pool.tags"));
  assert.ok(paths.includes("characters.*.object_pool"));
  assert.equal(paths.includes("characters.*.object_pool.tags"), false, "对象侧纯名列表无外壳 tags 末端");
});

test("ability_list 是原子末端：只出值末端，无 .tags 展开", () => {
  const template = {
    ...TEMPLATE,
    character: {
      children: {
        ...TEMPLATE.character.children,
        abilities: "ability_list",
        ability_pool: "ability_list",
      },
    },
  };
  const paths = allEndpointPaths(buildRefMenu(template, [], FRAMEWORK));
  assert.ok(paths.includes("characters.*.abilities"));
  assert.ok(paths.includes("characters.*.ability_pool"));
  assert.equal(paths.includes("characters.*.abilities.tags"), false);
  assert.equal(paths.includes("characters.*.ability_pool.tags"), false);
});

test("程序组装源：available_outputs 与其它组装源同口径（content/owner 两末端 + source 推导）", () => {
  const sources = [...SOURCES, "available_outputs"];
  const roots = buildRefMenu(TEMPLATE, sources, FRAMEWORK);
  const program = roots[1] as RefMenuBranch;
  const entry = program.children.find(
    (node): node is RefMenuBranch => node.kind === "branch" && node.label === "available_outputs",
  );
  assert.ok(entry, "程序组装源缺失 available_outputs");
  assert.deepEqual(endpointsOf(entry.children), ["available_outputs.content", "available_outputs.owner"]);
  assert.equal(deriveEntrySource([entrySeg("{available_outputs.content}")], sources), "available_outputs");
});

// ---------------------------------------------------------------------------
// 遍历模式枚举 & 排序键（sortBy）读写规范化 / 选路菜单
// ---------------------------------------------------------------------------

test("常量枚举：TRAVERSAL_MODES / SORT_TYPES / SORT_DIRS 与 Wire 契约对齐", () => {
  assert.deepEqual(TRAVERSAL_MODES, ["per-entry", "per-placeholder"]);
  assert.deepEqual(SORT_TYPES, ["number", "string"]);
  assert.deepEqual(SORT_DIRS, ["asc", "desc"]);
});

test("normalizeSortSpec：支持 undefined / 单键对象 / 多键数组，过滤无效项并填充默认值", () => {
  assert.deepEqual(normalizeSortSpec(undefined), []);
  assert.deepEqual(normalizeSortSpec(null), []);
  assert.deepEqual(normalizeSortSpec({ path: "characters[*].items[*].count" }), [
    { path: "characters[*].items[*].count", type: "", dir: "asc" },
  ]);
  assert.deepEqual(
    normalizeSortSpec([
      { path: " events[*].t ", type: "number", dir: "desc" },
      { path: "   " },
      { path: "events[*].seq", type: "string" },
    ]),
    [
      { path: "events[*].t", type: "number", dir: "desc" },
      { path: "events[*].seq", type: "string", dir: "asc" },
    ],
  );
  // 非法元素被安全跳过
  assert.deepEqual(
    normalizeSortSpec([null as never, { path: "" }, { path: "world.time.clock", dir: "asc" }]),
    [{ path: "world.time.clock", type: "", dir: "asc" }],
  );
});

test("serializeSortSpec：空列表省略、单键出对象并省略默认值、多键出数组、剥离花括号", () => {
  assert.equal(serializeSortSpec([]), undefined);
  assert.equal(serializeSortSpec([{ path: "   ", type: "number", dir: "desc" }]), undefined);
  assert.equal(serializeSortSpec([{ path: "{}" }]), undefined);

  // 单键省略默认 type 与 dir="asc"
  assert.deepEqual(
    serializeSortSpec([{ path: "{characters[*].items[*].count}", type: "", dir: "asc" }]),
    { path: "characters[*].items[*].count" },
  );
  assert.deepEqual(
    serializeSortSpec([{ path: " { events[*].t } ", type: "number", dir: "desc" }]),
    { path: "events[*].t", type: "number", dir: "desc" },
  );

  // 多键出数组（含跳空行与剥花括号）
  assert.deepEqual(
    serializeSortSpec([
      { path: "{world.regions[*].danger}", type: "number", dir: "desc" },
      { path: "" },
      { path: "world.regions[*].name", type: "auto", dir: "asc" },
    ]),
    [
      { path: "world.regions[*].danger", type: "number", dir: "desc" },
      { path: "world.regions[*].name" },
    ],
  );
});

test("buildSortPathMenu：仅含落盘四根、不含程序分支、过滤 .tags 末端并保留 .key 与常规末端", () => {
  const sortRoots = buildSortPathMenu(MAP_TEMPLATE, FRAMEWORK);
  assert.equal(sortRoots.length, 4);
  assert.deepEqual(
    sortRoots.map((n) => n.label),
    ["events 事件", "lores 世界书", "characters 角色", "world 世界"],
  );
  assert.equal(sortRoots.some((n) => n.label === "程序"), false);

  const paths = allEndpointPaths(sortRoots);
  // 过滤 .tags 末端
  assert.equal(paths.some((p) => p.endsWith(".tags")), false);
  // 保留常规末端与 tag_list 值末端
  assert.ok(paths.includes("events[*].t"));
  assert.ok(paths.includes("characters.*.traits[*].label"));
  assert.ok(paths.includes("characters.*.traits[*].marks"));
  // 保留开放 map 的 .key 键名末端
  assert.ok(paths.includes("characters.*.index[*].key"));
  assert.ok(paths.includes("world.flags[*].key"));

  // 封闭键表预设分支同样过滤 .tags，保留常规末端
  const chars = sortRoots[2] as RefMenuArray;
  const star = expandArray(chars, "*");
  const traits = star.find((n): n is RefMenuMap => n.kind === "map" && n.prefix === "characters.*.traits");
  assert.ok(traits);
  const hp = traits.children.find((n): n is RefMenuBranch => n.kind === "branch" && n.label === "HP");
  assert.ok(hp);
  assert.equal(endpointsOf(hp.children).some((p) => p.endsWith(".tags")), false);
  assert.ok(endpointsOf(hp.children).includes("characters.*.traits.HP.marks"));
  assert.ok(endpointsOf(hp.children).includes("characters.*.traits.HP.label"));
});

test("buildRefMenu / buildSortPathMenu 跳过 ref / active_when / tags / detags 元键", () => {
  const dirtyTemplate = {
    world: {
      children: {
        note: "string",
        ref: "string",
        active_when: "string",
        tags: "string_list",
        detags: "string_list",
        box: {
          children: {
            title: "string",
            ref: "string",
            active_when: "string",
          },
        },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        ref: "string",
        active_when: "string",
      },
    },
  };
  const refPaths = allEndpointPaths(buildRefMenu(dirtyTemplate, SOURCES, FRAMEWORK));
  const sortPaths = allEndpointPaths(buildSortPathMenu(dirtyTemplate, FRAMEWORK));
  for (const list of [refPaths, sortPaths]) {
    assert.equal(list.some((p) => p.endsWith(".ref") || p.endsWith(".active_when") || p.endsWith(".detags")), false);
    assert.ok(list.includes("world.note"));
    assert.ok(list.includes("world.box.title"));
  }
});

test("buildPlaceholderCatalog：落盘条目段 activeOnly/expandRef/dedupeRef 默认值省略，非默认保留，组装类剥离", () => {
  const catalog = buildPlaceholderCatalog(
    [
      {
        key: "disk_default",
        description: "默认态",
        segments: [
          {
            kind: "entry",
            pass: { template: "{world.note}" },
            activeOnly: true,
            expandRef: true,
            dedupeRef: false,
          },
        ],
      },
      {
        key: "disk_custom",
        description: "非默认态",
        segments: [
          {
            kind: "entry",
            pass: { template: "{characters.*.name}" },
            activeOnly: false,
            expandRef: false,
            dedupeRef: true,
          },
          { kind: "static", text: "---" },
        ],
      },
      {
        key: "assembled_entry",
        description: "组装源",
        segments: [
          {
            kind: "entry",
            pass: { template: "{prose_window.content}" },
            activeOnly: false,
            expandRef: false,
            dedupeRef: true,
          },
        ],
      },
    ],
    SOURCES,
  );

  assert.deepEqual(catalog.disk_default.segments[0], {
    kind: "entry",
    pass: { template: "{world.note}" },
  });
  assert.deepEqual(catalog.disk_custom.segments[0], {
    kind: "entry",
    pass: { template: "{characters.*.name}" },
    activeOnly: false,
    expandRef: false,
    dedupeRef: true,
  });
  assert.equal(catalog.assembled_entry.source, "prose_window");
  assert.deepEqual(catalog.assembled_entry.segments[0], {
    kind: "entry",
    pass: { template: "{prose_window.content}" },
  });
});

function createFakeEditorEnv() {
  class FakeClassList {
    constructor(private readonly owner: FakeDomEl) {}
    add(...tokens: string[]): void {
      const set = new Set(this.owner.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.add(t);
      this.owner.className = [...set].join(" ");
    }
    remove(...tokens: string[]): void {
      const set = new Set(this.owner.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.delete(t);
      this.owner.className = [...set].join(" ");
    }
    contains(token: string): boolean {
      return this.owner.className.split(/\s+/).filter(Boolean).includes(token);
    }
  }

  class FakeDomEl {
    readonly nodeType = 1;
    readonly tagName: string;
    className = "";
    type = "";
    value = "";
    placeholder = "";
    title = "";
    rows = 0;
    checked = false;
    disabled = false;
    hidden = false;
    contentEditable = "";
    spellcheck = false;
    scrollTop = 0;
    scrollHeight = 0;
    readonly dataset: Record<string, string> = {};
    readonly style: Record<string, any> = {
      setProperty(k: string, v: string) {
        this[k] = v;
      },
    };
    readonly classList = new FakeClassList(this);
    readonly childNodes: any[] = [];
    onclick: ((e?: any) => void) | null = null;
    onchange: ((e?: any) => void) | null = null;
    oninput: ((e?: any) => void) | null = null;
    onkeydown: ((e?: any) => void) | null = null;
    private readonly listeners = new Map<string, Set<(e?: any) => void>>();
    private text = "";

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get textContent(): string {
      return this.text;
    }
    set textContent(v: string) {
      this.text = v;
      this.childNodes.length = 0;
    }
    get children(): FakeDomEl[] {
      return this.childNodes.filter((c): c is FakeDomEl => c?.nodeType === 1);
    }
    appendChild(c: any): any {
      this.childNodes.push(c);
      return c;
    }
    append(...cs: any[]): void {
      this.childNodes.push(...cs);
    }
    prepend(...cs: any[]): void {
      this.childNodes.unshift(...cs);
    }
    setAttribute(_k: string, _v: string): void {}
    addEventListener(ev: string, fn: (e?: any) => void): void {
      let set = this.listeners.get(ev);
      if (set === undefined) {
        set = new Set();
        this.listeners.set(ev, set);
      }
      set.add(fn);
    }
    removeEventListener(ev: string, fn: (e?: any) => void): void {
      this.listeners.get(ev)?.delete(fn);
    }
    dispatchEvent(event: { type: string } | string): void {
      const ev = typeof event === "string" ? { type: event, target: this } : { target: this, ...event };
      const set = this.listeners.get(ev.type);
      if (set !== undefined) {
        for (const fn of set) fn(ev);
      }
    }
    querySelector(sel: string): FakeDomEl | null {
      const cls = sel.startsWith(".") ? sel.slice(1) : sel;
      for (const c of this.children) {
        if (c.classList.contains(cls)) return c;
        const hit = c.querySelector(sel);
        if (hit !== null) return hit;
      }
      return null;
    }
    remove(): void {}
  }

  const fakeEl = (tag: string, className?: string | null, text?: string) => {
    const node = new FakeDomEl(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const walk = (n: FakeDomEl): FakeDomEl[] => [n, ...n.children.flatMap(walk)];
  const findByCls = (root: FakeDomEl, cls: string) => {
    const hit = walk(root).find((n) => n.classList.contains(cls));
    assert.ok(hit, `未找到 .${cls}`);
    return hit;
  };
  const findAllByCls = (root: FakeDomEl, cls: string) =>
    walk(root).filter((n) => n.classList.contains(cls));

  const run = async (fn: () => Promise<void> | void) => {
    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: (tag: string) => new FakeDomEl(tag),
      createTextNode: (data: string) => ({ nodeType: 3, data }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      await fn();
    } finally {
      if (prevDoc === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prevDoc;
    }
  };

  return { FakeDomEl, fakeEl, walk, findByCls, findAllByCls, run };
}

test("createPlaceholderEditor：落盘条目段 activeOnly / expandRef / dedupeRef 勾选与序列化", async () => {
  const { FakeDomEl, fakeEl, walk, findByCls, run } = createFakeEditorEnv();
  await run(async () => {
    let savedCatalog: Record<string, any> | null = null;
    const host = new FakeDomEl("div");
    const editor = createPlaceholderEditor({
      el: fakeEl,
      entries: [
        {
          key: "disk_entry",
          description: "落盘占位符",
          segments: [{ kind: "entry", pass: { template: "{world.note}" } }],
        },
        {
          key: "asm_entry",
          description: "组装源占位符",
          segments: [{ kind: "entry", pass: { template: "{prose_window.content}" } }],
        },
      ],
      sources: SOURCES,
      tagNames: [],
      varsTemplate: TEMPLATE,
      framework: FRAMEWORK,
      save: async (catalog) => {
        savedCatalog = catalog;
      },
    });
    editor.mount(host);

    // 1. 落盘条目段默认勾选：activeOnly=true, expandRef=true, dedupeRef=false
    const diskOpts = findByCls(host, "ph-disk-opts");
    assert.equal(diskOpts.hidden, false);
    const activeBox = findByCls(host, "ph-active-only");
    const expandBox = findByCls(host, "ph-expand-ref");
    const dedupeBox = findByCls(host, "ph-dedupe-ref");
    assert.equal(activeBox.checked, true);
    assert.equal(expandBox.checked, true);
    assert.equal(dedupeBox.checked, false);

    // 默认态保存：三个字段均省略
    await editor.saveNow();
    assert.deepEqual(savedCatalog!.disk_entry.segments[0], {
      kind: "entry",
      pass: { template: "{world.note}" },
    });

    // 2. 切换为非默认态后保存：写出 activeOnly:false, expandRef:false, dedupeRef:true
    activeBox.checked = false;
    expandBox.checked = false;
    dedupeBox.checked = true;
    await editor.saveNow();
    assert.deepEqual(savedCatalog!.disk_entry.segments[0], {
      kind: "entry",
      pass: { template: "{world.note}" },
      activeOnly: false,
      expandRef: false,
      dedupeRef: true,
    });

    // 3. 切换到组装源条目：选项隐藏且禁用
    const items = walk(host).filter((n) => n.classList.contains("ph-list-item"));
    assert.equal(items.length, 2);
    items[1]!.onclick!();
    const asmDiskOpts = findByCls(host, "ph-disk-opts");
    assert.equal(asmDiskOpts.hidden, true);
    assert.equal(findByCls(host, "ph-active-only").disabled, true);
    assert.equal(findByCls(host, "ph-expand-ref").disabled, true);
    assert.equal(findByCls(host, "ph-dedupe-ref").disabled, true);
  });
});

test("createPlaceholderEditor：分支双层布局、unmatched 空集序列化与输入/空集互斥", async () => {
  const { FakeDomEl, fakeEl, findByCls, findAllByCls, run } = createFakeEditorEnv();
  await run(async () => {
    let savedCatalog: Record<string, any> | null = null;
    const host = new FakeDomEl("div");
    const editor = createPlaceholderEditor({
      el: fakeEl,
      entries: [
        {
          key: "branch_demo",
          description: "分支演示",
          segments: [
            {
              kind: "entry",
              pass: {
                template: "{world.note}",
                branches: [
                  { tokens: ["战斗"], unmatched: ["逃跑"], template: "A:{world.note}" },
                  { unmatched: [], template: "B:{world.note}" },
                ],
              },
            },
          ],
        },
      ],
      sources: SOURCES,
      tagNames: ["战斗", "逃跑"],
      varsTemplate: TEMPLATE,
      framework: FRAMEWORK,
      save: async (catalog) => {
        savedCatalog = catalog;
      },
    });
    editor.mount(host);

    const branches = findAllByCls(host, "ph-branch");
    assert.equal(branches.length, 2);

    // 双层卡片结构：顶层 .ph-branch-conds，底层 .ph-tpl-wrap
    const first = branches[0]!;
    assert.equal(first.children.length, 2);
    assert.ok(first.children[0]!.classList.contains("ph-branch-conds"));
    assert.ok(first.children[1]!.classList.contains("ph-tpl-wrap"));

    const firstTokens = findByCls(first, "br-tokens");
    const firstTokensEmpty = findByCls(first, "br-tokens-empty");
    const firstUnmatched = findByCls(first, "br-unmatched");
    const firstUnmatchedEmpty = findByCls(first, "br-unmatched-empty");
    assert.equal(firstTokens.value, "战斗");
    assert.equal(firstTokensEmpty.checked, false);
    assert.equal(firstUnmatched.value, "逃跑");
    assert.equal(firstUnmatchedEmpty.checked, false);

    const second = branches[1]!;
    const secondTokens = findByCls(second, "br-tokens");
    const secondTokensEmpty = findByCls(second, "br-tokens-empty");
    const secondUnmatched = findByCls(second, "br-unmatched");
    const secondUnmatchedEmpty = findByCls(second, "br-unmatched-empty");
    assert.equal(secondTokens.value, "");
    assert.equal(secondTokensEmpty.checked, false);
    assert.equal(secondUnmatched.value, "");
    assert.equal(secondUnmatchedEmpty.checked, true);

    // 初始序列化保留 { tokens, unmatched, template } 与 { unmatched: [], template }
    await editor.saveNow();
    assert.deepEqual(savedCatalog!.branch_demo.segments[0].pass.branches, [
      { tokens: ["战斗"], unmatched: ["逃跑"], template: "A:{world.note}" },
      { unmatched: [], template: "B:{world.note}" },
    ]);

    // 互斥同步：勾选空集清空输入框
    firstTokensEmpty.checked = true;
    firstTokensEmpty.dispatchEvent("change");
    assert.equal(firstTokens.value, "");

    firstUnmatchedEmpty.checked = true;
    firstUnmatchedEmpty.dispatchEvent("change");
    assert.equal(firstUnmatched.value, "");

    // 互斥同步：输入非空文本取消空集勾选
    secondUnmatched.value = "潜行";
    secondUnmatched.dispatchEvent("input");
    assert.equal(secondUnmatchedEmpty.checked, false);

    firstTokens.value = "防御";
    firstTokens.dispatchEvent("input");
    assert.equal(firstTokensEmpty.checked, false);

    await editor.saveNow();
    assert.deepEqual(savedCatalog!.branch_demo.segments[0].pass.branches, [
      { tokens: ["防御"], unmatched: [], template: "A:{world.note}" },
      { unmatched: ["潜行"], template: "B:{world.note}" },
    ]);
  });
});

test("createPlaceholderEditor：.ph-source-badge 落盘根隐藏、组装源显示、冲突显示", async () => {
  const { FakeDomEl, fakeEl, walk, findByCls, run } = createFakeEditorEnv();
  await run(async () => {
    const host = new FakeDomEl("div");
    const editor = createPlaceholderEditor({
      el: fakeEl,
      entries: [
        {
          key: "disk_only",
          description: "普通落盘占位符",
          segments: [{ kind: "entry", pass: { template: "{world.note}" } }],
        },
        {
          key: "cast_entry",
          description: "cast 组装源占位符",
          segments: [{ kind: "entry", pass: { template: "{cast.content}" } }],
        },
        {
          key: "conflict_entry",
          description: "混源冲突占位符",
          segments: [
            { kind: "entry", pass: { template: "{cast.content}" } },
            { kind: "entry", pass: { template: "{world.note}" } },
          ],
        },
      ],
      sources: SOURCES,
      tagNames: [],
      varsTemplate: TEMPLATE,
      framework: FRAMEWORK,
      save: async () => {},
    });
    editor.mount(host);

    // 1. 普通落盘根：徽标隐藏且不含 [落盘四根]
    let badge = findByCls(host, "ph-source-badge");
    assert.equal(badge.hidden, true);
    assert.equal(badge.textContent.includes("落盘四根"), false);

    // 2. 组装源：徽标可见并显示 [cast]
    const items = walk(host).filter((n) => n.classList.contains("ph-list-item"));
    assert.equal(items.length, 3);
    items[1]!.onclick!();
    badge = findByCls(host, "ph-source-badge");
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "[cast]");

    // 3. 混源冲突：徽标可见并显示 [来源冲突]
    items[2]!.onclick!();
    badge = findByCls(host, "ph-source-badge");
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "[来源冲突]");
  });
});
