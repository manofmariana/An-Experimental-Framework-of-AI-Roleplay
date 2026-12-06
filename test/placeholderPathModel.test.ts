// web 占位符引用寻路与 chip 序列化单测（零 IO 纯逻辑，unit 层）。
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRefMenu,
  deriveEntrySource,
  expandArray,
  expandMap,
  joinPathTokens,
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
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
    relations: { array: { children: { cid: "string", name: "string", impression: "string" } } },
    timer: "number",
  },
  world: {
    time: {
      children: {
        y: "number",
        m: "number",
        d: "number",
        h: "number",
        min: "number",
        periods: { array: { children: { key: "string", from: "number", to: "number" } } },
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
    "{working_set.content}{working_set.owner}",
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

const SOURCES = ["working_set", "cast"] as const;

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
  assert.deepEqual(program.children.map((n) => n.label), ["working_set", "cast"]);
  const ws = program.children[0] as RefMenuBranch;
  assert.deepEqual(endpointsOf(ws.children), ["working_set.content", "working_set.owner"]);
});

test("buildRefMenu：路径类 = 落盘四根，events/lores 镜像结构逐级到末端", () => {
  const roots = diskItems(buildRefMenu(TEMPLATE, SOURCES, FRAMEWORK));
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
  const lores = roots[1] as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(lores, "*")), [
    "lores[*].id",
    "lores[*].content",
    "lores[*].enabled",
  ]);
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
  assert.ok(endpointsOf(time.children).includes("world.time.y"));
  const regions = world.children.find((n) => n.kind === "array") as RefMenuArray;
  assert.deepEqual(endpointsOf(expandArray(regions, "*")), [
    "world.regions[*].name",
    "world.regions[*].danger",
  ]);
});

test("varsTemplate 缺失降级：events/lores 与框架声明（characters/world）仍可展开", () => {
  const roots = diskItems(buildRefMenu(null, SOURCES, FRAMEWORK));
  const chars = roots[2] as RefMenuArray;
  assert.ok(endpointsOf(expandArray(chars, "*")).includes("characters.*.name"));
  const world = roots[3] as RefMenuBranch;
  const time = world.children.find((n) => n.kind === "branch" && n.label === "time") as RefMenuBranch;
  assert.ok(endpointsOf(time.children).includes("world.time.min"));
});

test("类型引用成环护断：循环类型展开为空", () => {
  const cyclic = {
    world: { children: {} },
    character: {
      children: {
        attachtags: "string_list",
        tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
      tags: { valueType: "string_list", formula: { op: "union", terms: [{ attach: [] }] } },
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
  assert.equal(deriveEntrySource([entrySeg("{characters[*].cid} 与 {world.time.y}")], SOURCES), undefined);
  assert.equal(deriveEntrySource([{ kind: "static", text: "纯文本" }], SOURCES), undefined);
  assert.equal(deriveEntrySource([entrySeg("无路径文本")], SOURCES), undefined);
  // 无法归类的路径（首段既非组装源也非落盘四根）不在此判非法，留给服务端机检
  assert.equal(deriveEntrySource([entrySeg("{foo.bar}")], SOURCES), undefined);
});

test("deriveEntrySource：组装类路径全同一 source（含分支模板扫描）→ 推得该 source", () => {
  assert.equal(deriveEntrySource([entrySeg("{working_set.content}")], SOURCES), "working_set");
  const seg = entrySeg("{cast.content}", {
    fail: { template: "", branches: [{ tokens: ["x"], template: "{cast.owner}" }] },
  });
  assert.equal(deriveEntrySource([seg], SOURCES), "cast");
});

test("deriveEntrySource：混多个组装源 / 组装源混落盘根 = 抛错不提交", () => {
  assert.throws(
    () => deriveEntrySource([entrySeg("{cast.content}"), entrySeg("{working_set.content}")], SOURCES),
    /混用多个组装源/,
  );
  assert.throws(() => deriveEntrySource([entrySeg("{cast.content}{events[*].content}")], SOURCES), /混用组装源/);
});
