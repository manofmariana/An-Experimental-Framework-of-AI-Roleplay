import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractPathCalls,
  parsePlaceholders,
  validatePlaceholders,
  type PlaceholderCatalog,
  type PlaceholderSegment,
} from "../src/compile/placeholders.js";
import { renderPrompt, type RenderHost, type SourceEntry, type VarsView } from "../src/compile/render.js";
import type { TagChains } from "../src/tags/evaluate.js";
import { parseVarsTemplate, type VarsTemplate } from "../src/vars/template.js";

// ---------------------------------------------------------------------------
// 声明式占位符引擎契约测试（unit：零 IO，模板/实例/注册表全内存构造）：
// traversal 两模式（per-entry/per-placeholder）、自下而上 sortBy（复合键/自动推断/
// TAG 防泄漏）、pass/fail 侧判定、分支精确匹配与缺省兜底、路径到末端机检、
// 最前差异点兼容、空模块丢弃、扁平源 content/owner、懒求值。
// ---------------------------------------------------------------------------

const TEMPLATE: VarsTemplate = parseVarsTemplate({
  world: { children: { omen: "number", region: { children: { name: "string" } } } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      hp: "number",
      note: "string",
      items: { array: { children: { name: "string", secret: "string" } } },
    },
  },
});

/** 测试实例：C1 两件装备（其一 secret 挂「秘密」），C2 一件装备且无 note 实例。 */
const CHARS: Record<string, unknown> = {
  C1: {
    attachtags: { value: ["旧闻"], tags: [] },
    hp: { value: 10, tags: [] },
    note: { value: "甲的笔记", tags: [] },
    items: [
      { name: { value: "剑", tags: [] }, secret: { value: "毒刃", tags: [["秘密"]] } },
      { name: { value: "盾", tags: [] }, secret: { value: "无", tags: [] } },
    ],
  },
  C2: {
    attachtags: { value: [], tags: [] },
    hp: { value: 20, tags: [] },
    items: [{ name: { value: "杖", tags: [] }, secret: { value: "无", tags: [] } }],
  },
};

const WORLD: unknown = {
  omen: { value: 7, tags: [] },
  region: { name: { value: "白潭", tags: [] } },
};

/** vars 测试 host：读者 TAG 集/系统全知开关可配；扁平 entries 可配。 */
function makeHost(options?: {
  readerTags?: string[];
  force?: boolean;
  entries?: SourceEntry[];
  events?: unknown[];
  lores?: Readonly<Record<string, readonly unknown[]>>;
  onIdentity?: (text: string) => string;
}): RenderHost {
  const scope: VarsView["filter"]["scope"] = {
    tags: new Set([...(options?.readerTags ?? []), ...(options?.force === true ? ["强制全知"] : [])]),
    categoryInstances: { cid: new Set(Object.keys(CHARS)) },
  };
  return {
    reader: { kind: "character", cid: "C1" },
    readerLabel: "测试者",
    entries: () => options?.entries ?? [],
    vars: () => ({
      template: TEMPLATE,
      world: WORLD,
      characters: CHARS,
      events: options?.events ?? [],
      lores: options?.lores ?? {},
      filter: { scope },
    }),
    renderIdentity: (text) => options?.onIdentity?.(text) ?? text,
  };
}

function catalogOf(segments: PlaceholderSegment[], source?: string): PlaceholderCatalog {
  // source 二分类：组装源（封闭枚举）/ 落盘四根（缺省，路径首段即根）
  return parsePlaceholders({ p: { description: "测试", ...(source !== undefined ? { source } : {}), segments } });
}

function entry(pass: string, extra?: Record<string, unknown>): PlaceholderSegment {
  return { kind: "entry", pass: { template: pass }, ...extra } as PlaceholderSegment;
}

/** 渲染单占位符模板（{{p}} 唯一模块；空模块丢弃后无消息 = ""）。 */
function render(catalog: PlaceholderCatalog, host: RenderHost): string {
  const messages = renderPrompt({ id: "t", modules: [{ key: "m", role: "system", content: "{{p}}" }] }, catalog, host);
  return messages[0]?.content ?? "";
}

function check(catalog: PlaceholderCatalog): void {
  validatePlaceholders(catalog, { template: TEMPLATE });
}

// ---------------------------------------------------------------------------

describe("组装源：{<source>.content}/{<source>.owner} 命名路径、identity 后处理、空模块丢弃、静态段", () => {
  it("逐条目渲染并拼接；owner 命名路径暴露属主；无属主 = 空串", () => {
    const catalog = catalogOf([entry("{cast.owner}：{cast.content}")], "cast");
    const host = makeHost({
      entries: [
        { content: "林雾", owner: "C1" },
        { content: "周砚" },
      ],
    });
    assert.equal(render(catalog, host), "C1：林雾\n：周砚");
  });

  it("identity 条目注入值过身份替换后处理；未标记条目与静态文本不过", () => {
    const replaced: string[] = [];
    const catalog = catalogOf([entry("{cast.content}")], "cast");
    const host = makeHost({
      entries: [
        { content: "@C1 笑了", identity: "cid" },
        { content: "@C1 哭了" },
      ],
      onIdentity: (text) => {
        replaced.push(text);
        return text.replace("@C1", "我");
      },
    });
    assert.equal(render(catalog, host), "我 笑了\n@C1 哭了");
    assert.deepEqual(replaced, ["@C1 笑了"], "仅 identity 条目过后处理");
  });

  it("条目段 identity:false = 关闭身份过滤：组装源 identity 条目直出原文", () => {
    const replaced: string[] = [];
    const catalog = catalogOf([entry("{cast.content}", { identity: false })], "cast");
    const host = makeHost({
      entries: [{ content: "@C1 笑了", identity: "cid" }],
      onIdentity: (text) => {
        replaced.push(text);
        return text.replace("@C1", "我");
      },
    });
    assert.equal(render(catalog, host), "@C1 笑了");
    assert.deepEqual(replaced, [], "identity:false 段不过 renderIdentity");
  });

  it("渲染后 content 为空的模块整条丢弃；静态段原样输出", () => {
    const empty = catalogOf([entry("{contacts.content}")], "contacts");
    assert.equal(render(empty, makeHost()), "", "空条目集 → 空 → 模块丢弃");
    const withStatic = catalogOf([{ kind: "static", text: "固定文案" }], "contacts");
    assert.equal(render(withStatic, makeHost()), "固定文案");
  });
});

describe("落盘根：遍历树归并与路径解析", () => {
  it("无轴单实例：world 路径与 characters.CID 字面量", () => {
    assert.equal(render(catalogOf([entry("{world.omen}")]), makeHost()), "7");
    assert.equal(render(catalogOf([entry("{world.region.name}")]), makeHost()), "白潭");
    assert.equal(render(catalogOf([entry("{characters.C2.hp}")]), makeHost()), "20");
  });

  it("前置遍历：条目轴独立滚完再进下一条目；有声明无实例 = 放行空内容", () => {
    assert.equal(render(catalogOf([entry("{characters[*].hp}")]), makeHost()), "10\n20");
    // C2 无 note 实例 → 放行侧空内容（不产生 matched）；空渲染实例在轴拼接处整条丢弃
    assert.equal(render(catalogOf([entry("{characters[*].note}")]), makeHost()), "甲的笔记");
  });

  it("嵌套轴：首位轴 separator、更深轴 merge（缺省 = separator）", () => {
    const catalog = catalogOf([entry("{characters[*].items[*].name}", { separator: "/", merge: "," })]);
    assert.equal(render(catalog, makeHost()), "剑,盾/杖");
    // merge 缺省 = separator
    const fallback = catalogOf([entry("{characters[*].items[*].name}", { separator: ";" })]);
    assert.equal(render(fallback, makeHost()), "剑;盾;杖");
  });

  it("公共前缀共享：同轴多路径一次遍历逐实例取多值", () => {
    const catalog = catalogOf([entry("{characters[*].note}（hp={characters[*].hp}）")]);
    assert.equal(render(catalog, makeHost()), "甲的笔记（hp=10）\n（hp=20）");
  });

  it("值 stringify：string_list/tag_list 顿号连接；.tags 选择子取 tag_list（过滤口径与 value 一致）", () => {
    assert.equal(render(catalogOf([entry("{characters.C1.attachtags}")]), makeHost()), "旧闻");
    // 末端 tags 选择子（items[0].secret 挂 秘密 level 1）：持 TAG 者见列表，不持者不放行给空
    assert.equal(render(catalogOf([entry("{characters.C1.items[0].secret.tags}")]), makeHost({ readerTags: ["秘密"] })), "秘密");
    assert.equal(render(catalogOf([entry("{characters.C1.items[0].secret.tags}")]), makeHost()), "");
    assert.equal(render(catalogOf([entry("{characters.C2.attachtags}")]), makeHost()), "");
  });
});

describe("落盘根：TAG 过滤、pass/fail 侧与分支精确匹配", () => {
  const SECRET = "{characters[*].items[*].secret}";

  it("pass/fail 侧判定：放行框全部路径放行 → 放行侧；任一不放行 → 不放行侧", () => {
    const catalog = catalogOf([
      entry(SECRET, { fail: { template: "（未知装备）" } }),
    ]);
    // 读者不持「秘密」：C1.item0 不放行、C1.item1/C2.item0 放行（无 TAG 恒通过）
    assert.equal(render(catalog, makeHost()), "（未知装备）,无,无".replace(/,/g, "\n"));
    // 读者持「秘密」：全部放行
    assert.equal(render(catalog, makeHost({ readerTags: ["秘密"] })), "毒刃\n无\n无");
    // GM 口径（系统全知）：全集可见
    assert.equal(render(catalog, makeHost({ force: true })), "毒刃\n无\n无");
  });

  it("不放行侧路径照常解析：放行的给值、未放行的给空", () => {
    const catalog = catalogOf([
      entry("{characters[*].items[*].secret}", {
        fail: { template: "secret=[{characters[*].items[*].secret}] name={characters[*].items[*].name}" },
      }),
    ]);
    // 侧选择逐实例判定：剑落不放行侧（fail 模板内放行路径照常给值、未放行给空），盾/杖落放行侧
    assert.equal(render(catalog, makeHost()), "secret=[] name=剑\n无\n无");
  });

  it("分支键 = matched 并集精确匹配：命中走分支模板，未命中走该侧缺省", () => {
    const catalog = catalogOf([
      entry(SECRET, {
        pass: {
          template: "{characters[*].items[*].secret}",
          branches: [
            { tokens: ["秘密"], template: "【识破】{characters[*].items[*].secret}" },
            { tokens: ["强制全知"], template: "【全知】{characters[*].items[*].secret}" },
          ],
        },
        fail: { template: "（未知装备）" },
      }),
    ]);
    // 持「秘密」：matched = [秘密] → 命中分支
    assert.equal(render(catalog, makeHost({ readerTags: ["秘密"] })), "【识破】毒刃\n无\n无");
    // 系统全知穿透：matched = [强制全知] → 命中全知分支
    assert.equal(render(catalog, makeHost({ force: true })), "【全知】毒刃\n无\n无");
    // 不持有：该实例落不放行侧缺省
    assert.equal(render(catalog, makeHost()), "（未知装备）\n无\n无");
  });

  it("开放类别命中归一化为类别记号（cid）参与分支键", () => {
    const charsWithCidTag: Record<string, unknown> = {
      C1: { hp: { value: 10, tags: [["C1"]] } },
    };
    const host: RenderHost = {
      reader: { kind: "character", cid: "C1" },
      readerLabel: "测试者",
      entries: () => [],
      vars: () => ({
        template: TEMPLATE,
        world: WORLD,
        characters: charsWithCidTag,
        events: [],
        lores: {},
        filter: {
          scope: { tags: new Set(["C1"]), categoryInstances: { cid: new Set(["C1"]) } },
        },
      }),
      renderIdentity: (text) => text,
    };
    const catalog = catalogOf([
      entry("{characters[*].hp}", {
        pass: {
          template: "缺省{characters[*].hp}",
          branches: [{ tokens: ["cid"], template: "自身{characters[*].hp}" }],
        },
      }),
    ]);
    assert.equal(render(catalog, host), "自身10");
  });
});

describe("遍历模式 per-placeholder（无 sortBy）：按首位轴融合与静态前后缀", () => {
  it("两个条目同首位轴：逐切片融合、过滤空条目段与全空切片、切片间 separator 拼接", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "测试",
        traversal: "per-placeholder",
        segments: [entry("{characters[*].hp}"), entry("{characters[*].note}")],
      },
    });
    check(catalog);
    // C2 无 note 实例：空条目段过滤不留尾随换行
    assert.equal(render(catalog, makeHost()), "10\n甲的笔记\n20");
  });

  it("首尾静态段作为整体前缀/后缀只输出一次；中间偶发静态段随非空切片保留、全空切片丢弃", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "测试",
        traversal: "per-placeholder",
        segments: [
          { kind: "static", text: "===开始===\n" },
          entry("{characters[*].note}"),
          { kind: "static", text: "---" },
          entry("{characters[*].note}"),
          { kind: "static", text: "\n===结束===" },
        ],
      },
    });
    check(catalog);
    // C1 有 note -> 保留切片（含中间静态段 "---"）；C2 无 note -> 全空切片丢弃
    assert.equal(render(catalog, makeHost()), "===开始===\n甲的笔记\n---\n甲的笔记\n===结束===");
  });

  it("全静态段占位符在 per-placeholder 模式下原样拼接输出", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "测试",
        traversal: "per-placeholder",
        segments: [
          { kind: "static", text: "前" },
          { kind: "static", text: "后" },
        ],
      },
    });
    check(catalog);
    assert.equal(render(catalog, makeHost()), "前后");
  });

  it("组装源 per-placeholder：逐条目融合多个条目段并过滤空段/空条目", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "测试",
        source: "cast",
        traversal: "per-placeholder",
        segments: [entry("{cast.content}"), entry("（属主 {cast.owner}）")],
      },
    });
    check(catalog);
    const host = makeHost({ entries: [{ content: "林雾", owner: "C1" }, { content: "周砚", owner: "C2" }] });
    assert.equal(render(catalog, host), "林雾\n（属主 C1）\n周砚\n（属主 C2）");
  });

  it("机检：per-placeholder 无 sortBy 时全部条目段首位轴必须一致", () => {
    const bad = parsePlaceholders({
      p: {
        description: "测试",
        traversal: "per-placeholder",
        segments: [entry("{characters[*].hp}"), entry("{world.omen}")],
      },
    });
    assert.throws(() => check(bad), /首位轴必须一致/);
    // 同首位轴（含共享轴下的更深分叉）合法
    check(
      parsePlaceholders({
        p: {
          description: "测试",
          traversal: "per-placeholder",
          segments: [entry("{characters[*].hp}"), entry("{characters[*].items[*].name}")],
        },
      }),
    );
  });
});

describe("编辑期机检（validatePlaceholders）", () => {
  it("路径必须解析到末端：容器/数组/穿越末端一律拒绝", () => {
    for (const path of ["{world.region}", "{characters[*].items}", "{characters[*].items[*].name.x}", "{characters[*].attachtags[0]}"]) {
      assert.throws(() => check(catalogOf([entry(path)])), new RegExp("末端|穿越"), path);
    }
    // tag_list/string_list 原子即止：末端本身合法
    check(catalogOf([entry("{characters[*].attachtags}")]));
    check(catalogOf([entry("{characters[*].items[*].secret.tags}")]));
  });

  it("最前差异点规则：差异不在 [*] 轴上的路径组合拒绝", () => {
    assert.throws(() => check(catalogOf([entry("{world.omen} 与 {characters[*].hp}")])), /最前差异点/);
    assert.throws(() => check(catalogOf([entry("{characters[*].hp} 与 {world.omen}")])), /最前差异点/);
    // 同轴分叉与字面量/通配混合 = 合法
    check(catalogOf([entry("{characters[*].hp} 与 {characters[*].note}")]));
    check(catalogOf([entry("{characters[*].hp} 与 {characters.C1.note}")]));
  });

  it("组装源只允许 {<source>.content}/{<source>.owner} 命名路径；落盘四根条目至少一条路由链", () => {
    assert.throws(() => check(catalogOf([entry("{world.omen}")], "cast")), /命名路径/);
    assert.throws(() => check(catalogOf([entry("{cast.owner}")], "timers")), /命名路径/); // 命名路径首段必须 = 条目 source
    assert.throws(() => check(catalogOf([entry("{_content}")])), /路由链/); // {_content} 伪路径已弃用
    assert.throws(() => check(catalogOf([entry("纯文本无路径")])), /路由链/);
    // 落盘根非法首段拒绝
    assert.throws(() => check(catalogOf([entry("{vars.hp}")])), /根必须是|路由链/);
  });

  it("分支记号允许任意非空自由 TAG 名；空记号拒绝", () => {
    check(
      catalogOf([
        { kind: "entry", pass: { template: "{characters[*].hp}", branches: [{ tokens: ["自由自定义"], template: "b" }] } } as PlaceholderSegment,
      ]),
    );
    assert.throws(
      () =>
        check(
          catalogOf([
            { kind: "entry", pass: { template: "{characters[*].hp}", branches: [{ tokens: [""], template: "b" }] } } as PlaceholderSegment,
          ]),
        ),
      /at least 1 character/,
    );
    assert.throws(
      () =>
        check({
          p: {
            description: "d",
            segments: [
              { kind: "entry", pass: { template: "{characters[*].hp}", branches: [{ tokens: [""], template: "b" }] } } as PlaceholderSegment,
            ],
          },
        } as PlaceholderCatalog),
      /空记号/,
    );
    check(
      catalogOf([
        { kind: "entry", pass: { template: "{characters[*].hp}", branches: [{ tokens: ["全知"], template: "b" }] } } as PlaceholderSegment,
      ]),
    );
    check(
      catalogOf([
        { kind: "entry", pass: { template: "{characters[*].hp}", branches: [{ tokens: ["强制全知", "cid"], template: "b" }] } } as PlaceholderSegment,
      ]),
    );
  });

  it("分支记号集规范化后重复的分支键拒装（parsePlaceholders）", () => {
    assert.throws(
      () =>
        parsePlaceholders({
          p: {
            description: "d",
            segments: [
              {
                kind: "entry",
                pass: {
                  template: "{world.omen}",
                  branches: [
                    { tokens: ["aud", "vis"], template: "b1" },
                    { tokens: ["vis", "aud"], template: "b2" },
                  ],
                },
              },
            ],
          },
        }),
      /重复分支键/,
    );
  });
});

// ---------------------------------------------------------------------------
// 落盘四根同构契约（events/lores = 系统固定元素结构；逐末端过滤 + 分支与 vars 同口径）
// ---------------------------------------------------------------------------

/** 外壳简写。 */
const sh = <T extends string | number>(value: T, tags: TagChains = []): { value: T; tags: TagChains } => ({ value, tags });

function eventOf(id: string, content: string, tags: TagChains = []): unknown {
  return { id: sh(id), t: sh(0), seq: sh(1), kind: sh("world"), content: { value: content, tags } };
}

const NL = "\n";

describe("落盘四根同构：events/lores 路由与逐末端过滤", () => {
  const EVENTS = [
    eventOf("evt_1", "@C1 进了灯塔", [["C1"]]),
    eventOf("evt_2", "@C2 的低语", [["C2"]]),
    eventOf("evt_3", "钟声响起"), // 空 tags = 广播恒通过
    eventOf("evt_4", "密谋", [["C1", "秘密"]]), // 链内 = 与
  ];

  it("{events[*].content} 逐末端 TAG 过滤：命中读者有效 TAG 集即可见；链内 = 与；广播恒过", () => {
    const catalog = catalogOf([entry("{events[*].content}")]);
    check(catalog);
    assert.equal(render(catalog, makeHost({ readerTags: ["C1"], events: EVENTS })), ["@C1 进了灯塔", "钟声响起"].join(NL));
    assert.equal(
      render(catalog, makeHost({ readerTags: ["C1", "秘密"], events: EVENTS })),
      ["@C1 进了灯塔", "钟声响起", "密谋"].join(NL),
    );
    assert.equal(render(catalog, makeHost({ events: EVENTS })), "钟声响起");
    // 系统全知 = 全量（GM/正文口径）
    assert.equal(
      render(catalog, makeHost({ force: true, events: EVENTS })),
      ["@C1 进了灯塔", "@C2 的低语", "钟声响起", "密谋"].join(NL),
    );
  });

  it("events 根 string 末端过 renderIdentity 身份替换后处理（cid 模式）；其余根不过", () => {
    const replaced: string[] = [];
    const catalog = catalogOf([entry("{events[*].content}")]);
    const host = makeHost({
      events: [eventOf("evt_1", "@C1 笑了")],
      onIdentity: (text) => {
        replaced.push(text);
        return text.replace("@C1", "我");
      },
    });
    assert.equal(render(catalog, host), "我 笑了");
    assert.deepEqual(replaced, ["@C1 笑了"]);
  });

  it("events 根条目段 identity:false = 直出 @CID 原文（不过 renderIdentity）", () => {
    const replaced: string[] = [];
    const catalog = catalogOf([entry("{events[*].content}", { identity: false })]);
    check(catalog);
    const host = makeHost({
      events: [eventOf("evt_1", "@C1 笑了")],
      onIdentity: (text) => {
        replaced.push(text);
        return text.replace("@C1", "我");
      },
    });
    assert.equal(render(catalog, host), "@C1 笑了");
    assert.deepEqual(replaced, []);
  });

  it("{lores[*][*].id} + {lores[*][*].content} 同构遍历；content 过滤失败整条落不放行侧", () => {
    const LORES = {
      default: [
        { id: sh("lore_a"), content: { value: "灯塔旧事", tags: [["旧闻"]] } },
        { id: sh("lore_b"), content: { value: "公开常识", tags: [] } },
      ],
    };
    const catalog = catalogOf([entry("[{lores[*][*].id}] {lores[*][*].content}")]);
    check(catalog);
    assert.equal(render(catalog, makeHost({ lores: LORES })), "[lore_b] 公开常识");
    assert.equal(
      render(catalog, makeHost({ readerTags: ["旧闻"], lores: LORES })),
      ["[lore_a] 灯塔旧事", "[lore_b] 公开常识"].join(NL),
    );
  });

  it("多世界书按书本 ID 定向遍历、lores[*].key 动态键与空书本过滤", () => {
    const LORES = {
      geo: [{ id: sh("g1"), content: { value: "海崖", tags: [] }, order: { value: 20, tags: [] } },
            { id: sh("g2"), content: { value: "灯塔", tags: [] }, order: { value: 10, tags: [] } }],
      empty: [],
      magic: [{ id: sh("m1"), content: { value: "星象", tags: [] }, order: { value: 5, tags: [] } }],
    };
    const byBook = catalogOf([entry("[{lores.geo[*].id}] {lores.geo[*].content}")]);
    check(byBook);
    assert.equal(render(byBook, makeHost({ lores: LORES })), ["[g1] 海崖", "[g2] 灯塔"].join(NL));

    const missingBook = catalogOf([entry("{lores.nope[*].content}")]);
    check(missingBook);
    assert.equal(render(missingBook, makeHost({ lores: LORES })), "");

    const withKey = catalogOf([entry("{lores[*].key}:{lores[*][*].id}={lores[*][*].content}")]);
    check(withKey);
    assert.equal(
      render(withKey, makeHost({ lores: LORES })),
      ["geo:g1=海崖", "geo:g2=灯塔", "magic:m1=星象"].join(NL),
    );

    const sortedByOrder = catalogOf([
      entry("{lores.geo[*].id}", { sortBy: { path: "lores.geo[*].order", dir: "asc" } }),
    ]);
    check(sortedByOrder);
    assert.equal(render(sortedByOrder, makeHost({ lores: LORES })), ["g2", "g1"].join(NL));
  });

  it("events 根分支精确匹配：matched 并集命中分支模板", () => {
    const catalog = catalogOf([
      entry("{events[*].content}", {
        pass: {
          template: "{events[*].content}",
          branches: [{ tokens: ["cid"], template: "【亲历】{events[*].content}" }],
        },
      }),
    ]);
    check(catalog);
    const host = makeHost({ readerTags: ["C1"], events: [eventOf("evt_1", "事", [["C1"]])] });
    assert.equal(render(catalog, host), "【亲历】事");
  });

  it("机检四根路径：非法首段 / 不到末端 / 穿越末端一律拒", () => {
    assert.throws(() => check(catalogOf([entry("{events[*]}")])), /末端/); // 元素 = 容器
    assert.throws(() => check(catalogOf([entry("{events[*].content.x}")])), /穿越|不可解析/);
    assert.throws(() => check(catalogOf([entry("{lores[*][*].tags}")])), /末端/); // .tags 选择子剥落后停在数组元素（容器）
    assert.throws(() => check(catalogOf([entry("{lores[0].content}")])), /书本映射/); // lores 根不支持数字下标
    assert.throws(() => check(catalogOf([entry("{lores.default.content}")])), /下标/); // 缺条目下标 [*]
    assert.throws(() => check(catalogOf([entry("{lores.default.key}")])), /遍历轴/); // .key 只能用于 [*]
    assert.throws(() => check(catalogOf([entry("{sys.pipeline}")])), /根必须是|路由链/);
    // {events[*].content.tags} 选择子与 location/t 末端合法
    check(catalogOf([entry("{events[*].content.tags}")]));
    check(catalogOf([entry("{events[*].location} {events[*].t}")]));
  });
});

// ---------------------------------------------------------------------------
// 键值映射（map）与末端 number_list：精确键路径 / [*] 遍历渲染
// ---------------------------------------------------------------------------

/** 映射模板：resources 开放动态键（元素 = current number / note string），world.nums = number_list。 */
const MAP_TEMPLATE: VarsTemplate = parseVarsTemplate({
  world: { children: { nums: "number_list" } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      resources: { map: { type: "resource" } },
    },
  },
  types: { resource: { children: { current: "number", note: "string" } } },
});

const MAP_WORLD: unknown = { nums: { value: [1, 2, 3], tags: [] } };

/** 实例：C1 三资源（MP 无 note），C2 一资源；键序 = 对象属性序。 */
const MAP_CHARS: Record<string, unknown> = {
  C1: {
    attachtags: { value: [], tags: [] },
    resources: {
      HP: { current: { value: 100, tags: [] }, note: { value: "血", tags: [] } },
      MP: { current: { value: 50, tags: [] } },
      SP: { current: { value: 80, tags: [] }, note: { value: "体", tags: [] } },
    },
  },
  C2: {
    attachtags: { value: [], tags: [] },
    resources: { HP: { current: { value: 10, tags: [] } } },
  },
};

const MAP_HOST: RenderHost = {
  reader: { kind: "character", cid: "C1" },
  readerLabel: "测试者",
  entries: () => [],
  vars: () => ({
    template: MAP_TEMPLATE,
    world: MAP_WORLD,
    characters: MAP_CHARS,
    events: [],
    lores: {},
    filter: { scope: { tags: new Set<string>() } },
  }),
  renderIdentity: (text) => text,
};

function mapCatalog(pass: string, extra?: Record<string, unknown>): PlaceholderCatalog {
  return catalogOf([entry(pass, extra)]);
}

function checkMap(catalog: PlaceholderCatalog): void {
  validatePlaceholders(catalog, { template: MAP_TEMPLATE });
}

// ---------------------------------------------------------------------------
// 路径调用词法：Unicode 键名与 JSON 误捕防护
// ---------------------------------------------------------------------------

describe("路径调用词法", () => {
  it("识别中文/连字符键名；JSON 示例不误捕", () => {
    assert.deepEqual(extractPathCalls("{characters[*].stats.生命.current}"), ["characters[*].stats.生命.current"]);
    assert.deepEqual(extractPathCalls("{characters[*].items[*].effects.毒-弱.effect}"), [
      "characters[*].items[*].effects.毒-弱.effect",
    ]);
    assert.deepEqual(extractPathCalls('{"name": "林", "nested": {"a": 1}, "items": [1, 2]}'), []);
    assert.deepEqual(extractPathCalls("{a:1} { a }"), []);
  });
});

// ---------------------------------------------------------------------------
// 键值映射（map）的 .key 选择子：取 [*] 遍历轴的动态键名
// ---------------------------------------------------------------------------

/** `.key` 模板：items 数组 → effects 开放 map；stats 开放 map；world.periods 元素含真实 key 字段。 */
const KEY_TEMPLATE: VarsTemplate = parseVarsTemplate({
  world: { children: { periods: { array: { children: { key: "string", from: "number" } } } } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      items: { array: { children: { name: "string", effects: { map: { type: "effect" } } } } },
      stats: { map: { type: "stat" } },
    },
  },
  types: {
    effect: { children: { effect: "string", stacks: "number" } },
    stat: { children: { current: "number" } },
  },
});

const KEY_WORLD: unknown = {
  periods: [{ key: { value: "晨", tags: [] }, from: { value: 5, tags: [] } }],
};

/** 实例：C1 一件装备两种效果（毒-弱 的 effect 挂「秘密」）；stats 键 = 中文；C2 空 map。 */
const KEY_CHARS: Record<string, unknown> = {
  C1: {
    attachtags: { value: [], tags: [] },
    items: [
      {
        name: { value: "剑", tags: [] },
        effects: {
          "毒-弱": { effect: { value: "中毒", tags: [["秘密"]] }, stacks: { value: 2, tags: [] } },
          灼烧: { effect: { value: "灼烧", tags: [] }, stacks: { value: 1, tags: [] } },
        },
      },
    ],
    stats: { 生命: { current: { value: 100, tags: [] } }, 法力: { current: { value: 50, tags: [] } } },
  },
  C2: { attachtags: { value: [], tags: [] }, items: [], stats: {} },
};

function keyHost(readerTags: string[] = []): RenderHost {
  return {
    reader: { kind: "character", cid: "C1" },
    readerLabel: "测试者",
    entries: () => [],
    vars: () => ({
      template: KEY_TEMPLATE,
      world: KEY_WORLD,
      characters: KEY_CHARS,
      events: [],
      lores: {},
      filter: { scope: { tags: new Set(readerTags) } },
    }),
    renderIdentity: (text) => text,
  };
}

function checkKey(catalog: PlaceholderCatalog): void {
  validatePlaceholders(catalog, { template: KEY_TEMPLATE });
}

describe("键值映射 .key 选择子：取 [*] 遍历轴的动态键名", () => {
  const KEY = "{characters[*].items[*].effects[*].key}";
  const EFFECT = "{characters[*].items[*].effects[*].effect}";

  it("与同 map 的 [*].effect 同轴：键名与末端值逐实例成对输出", () => {
    const catalog = mapCatalog(`${KEY}：${EFFECT}`);
    checkKey(catalog);
    assert.equal(render(catalog, keyHost(["秘密"])), "毒-弱：中毒\n灼烧：灼烧");
    // 更深轴 merge 自定义：同一遍历树下的键名与值共用实例
    const merged = mapCatalog(`${KEY}：${EFFECT}`, { separator: "/", merge: "," });
    assert.equal(render(merged, keyHost(["秘密"])), "毒-弱：中毒,灼烧：灼烧");
  });

  it("TAG 过滤失败整条落不放行侧：.key 与同轴路径同实例判定", () => {
    const catalog = mapCatalog(`${KEY}：${EFFECT}`, { fail: { template: `？（${KEY}）` } });
    // 不持「秘密」：毒-弱 的 effect 不放行 → 该实例走 fail 侧；灼烧 无 TAG 照常放行
    assert.equal(render(catalog, keyHost()), "？（毒-弱）\n灼烧：灼烧");
  });

  it("空 map / 键实例缺失：.key 产出空串（空模块丢弃）", () => {
    assert.equal(render(mapCatalog("{characters.C2.stats[*].key}"), keyHost()), "");
    assert.equal(render(mapCatalog("{characters.C9.stats[*].key}"), keyHost()), "");
  });

  it("静态 Unicode map 键名（中文与连字符）可直接寻址", () => {
    assert.equal(render(mapCatalog("{characters[*].stats.生命.current}"), keyHost()), "100");
    assert.equal(render(mapCatalog("{characters[*].items[*].effects.毒-弱.effect}"), keyHost(["秘密"])), "中毒");
  });

  it("元素真实声明 key 末端时按常规末端字段读取（不是动态键名）", () => {
    assert.equal(render(mapCatalog("{world.periods[*].key}"), keyHost()), "晨");
  });

  it("机检：map 的 [*].key 接受（含多层嵌套），与同轴 .effect 兼容；静态中文键接受", () => {
    for (const path of [
      "{characters[*].items[*].effects[*].key}",
      "{characters[*].stats[*].key}",
      "{characters[*].items[*].effects.毒-弱.effect}",
      "{characters[*].stats.生命.current}",
      "{world.periods[*].key}",
    ]) {
      checkKey(mapCatalog(path));
    }
    checkKey(mapCatalog(`${KEY}：${EFFECT}`));
  });

  it("机检：array 上的 [*].key 拒绝（元素无 key 字段）", () => {
    assert.throws(() => checkKey(mapCatalog("{characters[*].items[*].key}")), /只能用于键值映射/);
  });

  it("机检：.key 不是末端外壳，不能附加 .tags", () => {
    assert.throws(() => checkKey(mapCatalog("{characters[*].items[*].effects[*].key.tags}")), /选择子/);
  });
});

describe("键值映射：精确键与 [*] 遍历渲染", () => {
  it("精确动态键路径取末端值；键不存在 = 放行侧空内容", () => {
    assert.equal(render(mapCatalog("{characters.C1.resources.HP.current}"), MAP_HOST), "100");
    assert.equal(render(mapCatalog("{characters.C1.resources.HP.note}"), MAP_HOST), "血");
    // MP 无 note 实例：放行侧空内容 → 空渲染整条丢弃
    assert.equal(render(mapCatalog("{characters.C1.resources.MP.note}"), MAP_HOST), "");
    assert.equal(render(mapCatalog("{characters.C9.resources.HP.current}"), MAP_HOST), "");
  });

  it("[*] 遍历动态键：外层 separator、内层 merge，键序 = Object.keys 顺序", () => {
    assert.equal(
      render(mapCatalog("{characters[*].resources[*].current}"), MAP_HOST),
      "100\n50\n80\n10",
    );
    // 缺失键的实例整条丢弃（与数组元素同口径）
    assert.equal(render(mapCatalog("{characters[*].resources[*].note}"), MAP_HOST), "血\n体");
    // 更深轴 merge 自定义
    assert.equal(
      render(mapCatalog("{characters[*].resources[*].current}", { separator: "/", merge: "," }), MAP_HOST),
      "100,50,80/10",
    );
  });

  it("映射层与末端同段混用：同轴多路径一次遍历逐实例取多值", () => {
    assert.equal(
      render(mapCatalog("{characters.C1.resources.HP.current}/{characters.C1.resources.HP.note}"), MAP_HOST),
      "100/血",
    );
  });

  it("number_list 末端渲染为顿号连接的数值序列", () => {
    assert.equal(render(mapCatalog("{world.nums}"), MAP_HOST), "1、2、3");
  });

  it("机检：精确键与 [*] 路径放行；映射节点本身不是末端 = 拒绝", () => {
    assert.doesNotThrow(() => checkMap(mapCatalog("{characters.C1.resources.HP.current}")));
    assert.doesNotThrow(() => checkMap(mapCatalog("{characters[*].resources[*].current}")));
    assert.doesNotThrow(() => checkMap(mapCatalog("{world.nums}")));
    const invalid = mapCatalog("{characters.C1.resources}");
    assert.throws(() => checkMap(invalid), /必须解析到末端（当前为容器\/数组\/键值映射）/);
  });
});

// ---------------------------------------------------------------------------
// 自下而上排序（sortBy）与 traversal 完整契约测试
// ---------------------------------------------------------------------------

const SORT_TEMPLATE: VarsTemplate = parseVarsTemplate({
  world: { children: { omen: "number" } },
  character: {
    children: {
      attachtags: "string_list",
      has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
      rank: "number",
      skills: { array: { children: { name: "string" } } },
      items: {
        array: {
          children: {
            name: "string",
            count: "number",
            priority: "number",
            secretScore: "number",
            effects: { array: { children: { label: "string" } } },
          },
        },
      },
    },
  },
});

const SORT_CHARS: Record<string, unknown> = {
  C1: {
    cid: { value: "C1", tags: [] },
    attachtags: { value: [], tags: [] },
    rank: { value: 20, tags: [] },
    skills: [{ name: { value: "剑术", tags: [] } }, { name: { value: "格挡", tags: [] } }],
    items: [
      {
        name: { value: "铁剑", tags: [] },
        count: { value: 2, tags: [] },
        priority: { value: 5, tags: [] },
        secretScore: { value: 99, tags: [["秘密"]] },
        effects: [{ label: { value: "锋利", tags: [] } }, { label: { value: "流血", tags: [] } }],
      },
      {
        name: { value: "药水", tags: [] },
        count: { value: 5, tags: [] },
        priority: { value: 1, tags: [] },
        effects: [],
      },
    ],
  },
  C2: {
    cid: { value: "C2", tags: [] },
    attachtags: { value: [], tags: [] },
    rank: { value: 10, tags: [] },
    skills: [{ name: { value: "火球", tags: [] } }],
    items: [
      {
        name: { value: "木盾", tags: [] },
        count: { value: 5, tags: [] },
        priority: { value: 3, tags: [] },
        secretScore: { value: 50, tags: [] },
        effects: [{ label: { value: "坚固", tags: [] } }],
      },
      {
        name: { value: "短弓", tags: [] },
        count: { value: 2, tags: [] },
        priority: { value: 5, tags: [] },
        secretScore: { value: 10, tags: [] },
        effects: [],
      },
    ],
  },
};

function sortHost(readerTags: string[] = []): RenderHost {
  return {
    reader: { kind: "character", cid: "C1" },
    readerLabel: "测试者",
    entries: () => [],
    vars: () => ({
      template: SORT_TEMPLATE,
      world: { omen: { value: 7, tags: [] } },
      characters: SORT_CHARS,
      events: [],
      lores: {},
      filter: { scope: { tags: new Set(readerTags) } },
    }),
    renderIdentity: (text) => text,
  };
}

function checkSort(catalog: PlaceholderCatalog): void {
  validatePlaceholders(catalog, { template: SORT_TEMPLATE });
}

describe("自下而上排序（sortBy）与 traversal 契约", () => {
  it("per-entry 各自独立 sortBy：数值升降序、字符串升降序、缺省 type/dir 自动推断", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "per-entry 多段独立排序",
        segments: [
          // 缺省 type（推断为 number）与缺省 dir（asc）：10 < 20
          entry("{characters[*].cid}:{characters[*].rank}", {
            sortBy: { path: "characters[*].rank" },
            separator: ",",
          }),
          { kind: "static", text: " | " },
          // 数值降序：药水(5), 木盾(5), 铁剑(2), 短弓(2)（同值保原序）
          entry("{characters[*].items[*].name}:{characters[*].items[*].count}", {
            sortBy: { path: "characters[*].items[*].count", type: "number", dir: "desc" },
            separator: ",",
          }),
          { kind: "static", text: " | " },
          // 字符串升序（缺省推断为 string）
          entry("{characters[*].items[*].name}", {
            sortBy: { path: "characters[*].items[*].name", dir: "asc" },
            separator: ",",
          }),
          { kind: "static", text: " | " },
          // 字符串降序
          entry("{characters[*].items[*].name}", {
            sortBy: { path: "characters[*].items[*].name", type: "string", dir: "desc" },
            separator: ",",
          }),
        ],
      },
    });
    checkSort(catalog);
    const expectedAsc = ["铁剑", "药水", "木盾", "短弓"].sort((a, b) => a.localeCompare(b)).join(",");
    const expectedDesc = ["铁剑", "药水", "木盾", "短弓"].sort((a, b) => b.localeCompare(a)).join(",");
    assert.equal(
      render(catalog, sortHost()),
      `C2:10,C1:20 | 药水:5,木盾:5,铁剑:2,短弓:2 | ${expectedAsc} | ${expectedDesc}`,
    );
  });

  it("per-placeholder + sortBy：跨角色深层轴融合排序，兼容同轴/父轴/下级轴/兄弟轴，切片内用 merge", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "跨角色物品降序融合",
        traversal: "per-placeholder",
        sortBy: [
          { path: "characters[*].items[*].count", dir: "desc" },
          { path: "characters[*].items[*].priority", dir: "asc" },
        ],
        segments: [
          { kind: "static", text: "# 物品总榜\n" },
          entry("[{characters[*].cid}] {characters[*].items[*].name}×{characters[*].items[*].count}", {
            separator: "\n",
          }),
          entry("  {characters[*].items[*].effects[*].label}", { merge: "、" }),
          entry("  {characters[*].skills[*].name}", { merge: "/" }),
          { kind: "static", text: "\n# 结束" },
        ],
      },
    });
    checkSort(catalog);
    // 排序结果：
    // 1. C1 药水 (count=5, priority=1) -> 无 effects（该段空过滤），skills=剑术/格挡
    // 2. C2 木盾 (count=5, priority=3) -> effects=坚固，skills=火球
    // 3. C1 铁剑 (count=2, priority=5) -> effects=锋利、流血，skills=剑术/格挡
    // 4. C2 短弓 (count=2, priority=5) -> 无 effects，skills=火球（原序 C1 铁剑在 C2 短弓前）
    assert.equal(
      render(catalog, sortHost()),
      [
        "# 物品总榜",
        "[C1] 药水×5",
        "  剑术/  格挡",
        "[C2] 木盾×5",
        "  坚固",
        "  火球",
        "[C1] 铁剑×2",
        "  锋利、  流血",
        "  剑术/  格挡",
        "[C2] 短弓×2",
        "  火球",
        "# 结束",
      ].join("\n"),
    );
  });

  it("复合排序（tie-breaker）：先按键 1，同值按键 2，全同严格保原序", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "复合排序",
        segments: [
          entry("{characters[*].cid}.{characters[*].items[*].name}", {
            sortBy: [
              { path: "characters[*].items[*].count", dir: "desc" },
              { path: "characters[*].items[*].priority", dir: "desc" },
            ],
            separator: ",",
          }),
        ],
      },
    });
    checkSort(catalog);
    // count=5: 木盾(priority=3) > 药水(priority=1)
    // count=2: 铁剑(priority=5) 与 短弓(priority=5) 全同，保原枚举序 C1.铁剑 在前
    assert.equal(render(catalog, sortHost()), "C2.木盾,C1.药水,C1.铁剑,C2.短弓");
  });

  it("TAG 过滤防泄漏：不可见与缺失键在 asc 与 desc 下均恒排末尾", () => {
    const makeSortedCatalog = (dir: "asc" | "desc") =>
      parsePlaceholders({
        p: {
          description: "TAG 防泄漏",
          segments: [
            entry("{characters[*].items[*].name}", {
              sortBy: { path: "characters[*].items[*].secretScore", dir },
              separator: ",",
            }),
          ],
        },
      });
    const ascCatalog = makeSortedCatalog("asc");
    const descCatalog = makeSortedCatalog("desc");
    checkSort(ascCatalog);
    checkSort(descCatalog);

    // 未持「秘密」：铁剑 secretScore=99 被过滤为不可见（missing），药水本身缺失（missing）
    // 可见者：短弓(10), 木盾(50)；missing 者（铁剑、药水）在 asc/desc 下均排末尾并保原序（铁剑在药水前）
    assert.equal(render(ascCatalog, sortHost()), "短弓,木盾,铁剑,药水");
    assert.equal(render(descCatalog, sortHost()), "木盾,短弓,铁剑,药水");

    // 持有「秘密」：铁剑 secretScore=99 放行可见！仅药水缺失仍排末尾
    assert.equal(render(ascCatalog, sortHost(["秘密"])), "短弓,木盾,铁剑,药水");
    assert.equal(render(descCatalog, sortHost(["秘密"])), "铁剑,木盾,短弓,药水");
  });

  it("per-placeholder 无轴条目段融合与全空切片丢弃", () => {
    const noAxis = parsePlaceholders({
      p: {
        description: "无轴 per-placeholder",
        traversal: "per-placeholder",
        segments: [
          { kind: "static", text: "[" },
          entry("{world.omen}"),
          entry("{characters.C2.rank}"),
          { kind: "static", text: "]" },
        ],
      },
    });
    checkSort(noAxis);
    assert.equal(render(noAxis, sortHost()), "[7\n10]");
  });

  it("机检拒装：错位 sortBy、组装源 sortBy、.tags 键、无轴键、多键轴不一致、跨根冲突、per-placeholder 首位轴不一致", () => {
    // 1. per-entry 顶层 sortBy 拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              sortBy: { path: "characters[*].rank" },
              segments: [entry("{characters[*].rank}")],
            },
          }),
        ),
      /per-entry/,
    );

    // 2. per-placeholder 段级 sortBy 拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              traversal: "per-placeholder",
              segments: [entry("{characters[*].rank}", { sortBy: { path: "characters[*].rank" } })],
            },
          }),
        ),
      /per-placeholder/,
    );

    // 3. 组装源配 sortBy 拒绝（段级与顶层）
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              source: "cast",
              segments: [entry("{cast.content}", { sortBy: { path: "characters[*].rank" } })],
            },
          }),
        ),
      /组装源.*sortBy/,
    );
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              source: "cast",
              traversal: "per-placeholder",
              sortBy: { path: "characters[*].rank" },
              segments: [entry("{cast.content}")],
            },
          }),
        ),
      /组装源.*sortBy/,
    );

    // 4. .tags 作排序键拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              segments: [entry("{characters[*].rank}", { sortBy: { path: "characters[*].rank.tags" } })],
            },
          }),
        ),
      /\.tags/,
    );

    // 5. 无 [*] 轴排序键拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              segments: [entry("{characters[*].rank}", { sortBy: { path: "world.omen" } })],
            },
          }),
        ),
      /至少一个 \[\*\] 遍历轴/,
    );

    // 6. 复合 sortBy 多键轴序列不一致拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              segments: [
                entry("{characters[*].items[*].name}", {
                  sortBy: [
                    { path: "characters[*].items[*].count" },
                    { path: "characters[*].rank" },
                  ],
                }),
              ],
            },
          }),
        ),
      /共享相同的 \[\*\] 遍历轴序列/,
    );

    // 7. 跨根不兼容路径拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              segments: [entry("{world.omen}", { sortBy: { path: "characters[*].rank" } })],
            },
          }),
        ),
      /路由链不兼容/,
    );

    // 8. per-placeholder 有 sortBy 但无条目段拒绝
    assert.throws(
      () =>
        checkSort(
          parsePlaceholders({
            p: {
              description: "bad",
              traversal: "per-placeholder",
              sortBy: { path: "characters[*].rank" },
              segments: [{ kind: "static", text: "只有静态段" }],
            },
          }),
        ),
      /至少需要一个条目段/,
    );

    // 9. 旧 order 字段被 schema 拒绝
    assert.throws(() =>
      parsePlaceholders({
        p: {
          description: "bad",
          segments: [{ kind: "entry", pass: { template: "{world.omen}" }, order: "post" }],
        },
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// ref 超链接展开、TAG 隔离、dedupeRef 去重、active_when/activeOnly 与展示插值
// ---------------------------------------------------------------------------

describe("ref 超链接展开、TAG 隔离、dedupeRef 去重、active_when 与展示插值", () => {
  const REF_TEMPLATE: VarsTemplate = parseVarsTemplate({
    world: {
      children: {
        omen: "number",
        skills: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              priority: "number",
            },
          },
        },
        skill_arr: {
          array: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              priority: "number",
            },
          },
        },
        status_defs: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
            },
          },
        },
        secret_skills: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
            },
          },
        },
      },
    },
    character: {
      children: {
        attachtags: "string_list",
        has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } },
        rank: "number",
        secret: "string",
        skills: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              stacks: "number",
              priority: "number",
            },
          },
        },
        arr_skills: {
          array: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              stacks: "number",
              priority: "number",
            },
          },
        },
        conditions: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              stacks: "number",
            },
          },
        },
        secret_skills: {
          map: {
            children: {
              id: "string",
              name: "string",
              describe: "string",
              stacks: "number",
            },
          },
        },
        ult: {
          active_when: "owner.rank >= 5",
          children: {
            name: "string",
            describe: "string",
          },
        },
      },
    },
  });

  const REF_WORLD: unknown = {
    omen: sh(7),
    skills: {
      fireball: {
        id: sh("fireball"),
        name: sh("火球术"),
        describe: sh("造成火焰伤害"),
        priority: sh(10),
      },
      secret_art: {
        id: sh("secret_art"),
        name: sh("禁术·星陨"),
        describe: { value: "引动天火焚城", tags: [["秘密"]] },
        priority: sh(30),
      },
      icebolt: {
        id: sh("icebolt"),
        name: sh("冰箭术"),
        describe: sh("造成冰霜减速"),
        priority: sh(20),
        active_when: "owner.rank >= 3",
      },
    },
    skill_arr: [
      {
        id: sh("slash"),
        name: sh("斩击"),
        describe: sh("基础物理挥砍"),
        priority: sh(5),
      },
    ],
    status_defs: {
      burn: {
        id: sh("burn"),
        name: sh("燃烧"),
        describe: sh("燃烧(${self.stacks}层，施法者:${owner.name}，秘:${owner.secret})"),
      },
    },
    secret_skills: {
      secret_art: {
        id: sh("secret_art"),
        name: sh("禁术·星陨"),
        describe: { value: "引动天火焚城", tags: [["秘密"]] },
      },
    },
  };

  const REF_CHARS: Record<string, unknown> = {
    C1: {
      attachtags: { value: [], tags: [] },
      name: sh("艾琳"),
      rank: sh(2),
      secret: { value: "暗夜刺客", tags: [["秘密"]] },
      skills: {
        s_fire: { ref: "world.skills.fireball", stacks: sh(3) },
        s_ice: { ref: "world.skills.icebolt", stacks: sh(1) },
      },
      arr_skills: [{ ref: "world.skill_arr[id=slash]", stacks: sh(2) }],
      conditions: {
        burn: { ref: "world.status_defs.burn", stacks: sh(3) },
      },
      ult: { name: sh("陨石"), describe: sh("未解锁大招") },
    },
    C2: {
      attachtags: { value: [], tags: [] },
      name: sh("巴德"),
      rank: sh(5),
      secret: { value: "王室密探", tags: [["秘密"]] },
      skills: {
        s_secret: { ref: "world.skills.secret_art", stacks: sh(1) },
        s_ice: { ref: "world.skills.icebolt", stacks: sh(4) },
      },
      arr_skills: [],
      conditions: {
        burn: { ref: "world.status_defs.burn", stacks: sh(1) },
      },
      secret_skills: {
        s_secret: { ref: "world.skills.secret_art", stacks: sh(1) },
      },
      ult: { name: sh("圣光"), describe: sh("已解锁大招") },
    },
  };

  function refHost(options?: {
    readerTags?: string[];
    force?: boolean;
    characters?: Record<string, unknown>;
    world?: unknown;
  }): RenderHost {
    const chars = options?.characters ?? REF_CHARS;
    const scope: VarsView["filter"]["scope"] = {
      tags: new Set([...(options?.readerTags ?? []), ...(options?.force === true ? ["强制全知"] : [])]),
      categoryInstances: { cid: new Set(Object.keys(chars)) },
    };
    return {
      reader: { kind: "character", cid: "C1" },
      readerLabel: "测试者",
      entries: () => [],
      vars: () => ({
        template: REF_TEMPLATE,
        world: options?.world ?? REF_WORLD,
        characters: chars,
        events: [],
        lores: {},
        filter: { scope },
      }),
      renderIdentity: (text) => text,
    };
  }

  function checkRef(catalog: PlaceholderCatalog): void {
    validatePlaceholders(catalog, { template: REF_TEMPLATE });
  }

  it("ref 超链接渲染展开：支持 map 与 array[id=...] 寻址，expandRef: false 时不展开基底", () => {
    const mapCatalog = catalogOf([
      entry("{characters.C1.skills[*].name}(x{characters.C1.skills[*].stacks}): {characters.C1.skills[*].describe}"),
    ]);
    checkRef(mapCatalog);
    // C1 level=2，s_ice(level>=3) 自动隐藏，仅渲染 s_fire
    assert.equal(render(mapCatalog, refHost()), "火球术(x3): 造成火焰伤害");

    // array[id=...] 寻址展开
    const arrCatalog = catalogOf([
      entry("{characters.C1.arr_skills[*].name}(x{characters.C1.arr_skills[*].stacks}): {characters.C1.arr_skills[*].describe}"),
    ]);
    checkRef(arrCatalog);
    assert.equal(render(arrCatalog, refHost()), "斩击(x2): 基础物理挥砍");

    // expandRef: false 时仅读实例自身字段，不展开基底 name/describe
    const noExpandCatalog = catalogOf([
      entry("{characters.C1.skills[*].key}:name={characters.C1.skills[*].name},stacks={characters.C1.skills[*].stacks}", {
        expandRef: false,
      }),
    ]);
    checkRef(noExpandCatalog);
    assert.equal(
      render(noExpandCatalog, refHost()),
      ["s_fire:name=,stacks=3", "s_ice:name=,stacks=1"].join(NL),
      "expandRef: false 不展开基底 active_when（仅读实例自身字段）",
    );
  });

  it("渲染期 TAG 隔离硬验证：ref 引用来源末端的高阶秘密 TAG 绝不被绕过", () => {
    const catalog = catalogOf([
      entry("{characters.C2.secret_skills[*].name}: {characters.C2.secret_skills[*].describe}", {
        fail: { template: "{characters.C2.secret_skills[*].name}: [不可见]" },
      }),
    ]);
    checkRef(catalog);

    // 普通读者：ref 展开来源 describe 携带「秘密」，严格进 fail 侧
    assert.equal(render(catalog, refHost()), "禁术·星陨: [不可见]");

    // 持「秘密」的读者 / 系统全知读者：放行渲染完整 describe
    assert.equal(render(catalog, refHost({ readerTags: ["秘密"] })), "禁术·星陨: 引动天火焚城");
    assert.equal(render(catalog, refHost({ force: true })), "禁术·星陨: 引动天火焚城");
  });

  it("dedupeRef: true 同源去重：首次完整展开 describe，后续折叠仅留实例字段与 name/id", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "同源状态去重",
        traversal: "per-placeholder",
        segments: [
          entry("[{characters[*].name}] {characters[*].conditions[*].name}({characters[*].conditions[*].stacks}层)", {
            dedupeRef: true,
          }),
          entry("  说明：{characters[*].conditions[*].describe}", {
            dedupeRef: true,
            skipIfEmpty: true,
          }),
        ],
      },
    });
    checkRef(catalog);

    // 首次（C1）完整展开 describe；第二次（C2）保留 name 与实例 stacks，describe 因折叠而由 skipIfEmpty 跳过
    assert.equal(
      render(catalog, refHost()),
      [
        "[艾琳] 燃烧(3层)",
        "  说明：燃烧(3层，施法者:艾琳，秘:)",
        "[巴德] 燃烧(1层)",
      ].join(NL),
    );
  });

  it("active_when 与 activeOnly 开关：缺省隐藏休眠条目，activeOnly: false 可预览，且绝不把 ref/active_when 枚举为 map 键", () => {
    // 1. enumerateAxis 永不把 ref / active_when 枚举为 map 动态键
    const keysCatalog = catalogOf([entry("{characters.C1.skills[*].key}", { separator: ",", activeOnly: false })]);
    checkRef(keysCatalog);
    assert.equal(render(keysCatalog, refHost()), "s_fire,s_ice");

    // 2. activeOnly 缺省（true）隐藏 C1 的 s_ice（owner.level >= 3）与 C1.ult（owner.level >= 5），仅展示已激活项
    const iceCatalog = catalogOf([
      entry("{characters[*].name}:{characters[*].skills[*].name}", { separator: "," }),
    ]);
    checkRef(iceCatalog);
    assert.equal(render(iceCatalog, refHost()), "艾琳:火球术,巴德:禁术·星陨,巴德:冰箭术");

    // 3. activeOnly: false 可预览未解锁阶位
    const previewCatalog = catalogOf([
      entry("{characters.C1.skills[*].name}", { separator: ",", activeOnly: false }),
    ]);
    checkRef(previewCatalog);
    assert.equal(render(previewCatalog, refHost()), "火球术,冰箭术");

    // 4. 单路径无轴访问休眠容器（模板声明 active_when）：activeOnly 缺省返回空，activeOnly: false 可展示
    const singleDormant = catalogOf([entry("大招：{characters.C1.ult.name}")]);
    const singlePreview = catalogOf([entry("大招：{characters.C1.ult.name}", { activeOnly: false })]);
    checkRef(singleDormant);
    checkRef(singlePreview);
    assert.equal(render(singleDormant, refHost()), "");
    assert.equal(render(singlePreview, refHost()), "大招：陨石");
  });

  it("纯展示文案 ${self.*} / ${owner.*} 只读插值 + TAG 防泄漏 + 原树不可变", () => {
    const worldSnapshot = structuredClone(REF_WORLD);
    const charsSnapshot = structuredClone(REF_CHARS);
    const catalog = catalogOf([entry("{characters[*].conditions[*].describe}")]);
    checkRef(catalog);

    // 普通读者：${self.stacks} 与 ${owner.name} 正常插值，${owner.secret} 因未持「秘密」TAG 安全替换为空串
    assert.equal(
      render(catalog, refHost()),
      ["燃烧(3层，施法者:艾琳，秘:)", "燃烧(1层，施法者:巴德，秘:)"].join(NL),
    );

    // 持「秘密」读者可见 ${owner.secret}
    assert.equal(
      render(catalog, refHost({ readerTags: ["秘密"] })),
      ["燃烧(3层，施法者:艾琳，秘:暗夜刺客)", "燃烧(1层，施法者:巴德，秘:王室密探)"].join(NL),
    );

    // 只读插值绝不修改原树
    assert.deepEqual(REF_WORLD, worldSnapshot);
    assert.deepEqual(REF_CHARS, charsSnapshot);
  });

  it("per-placeholder 与 sortBy 结合 ref + active_when 正常工作", () => {
    const catalog = parsePlaceholders({
      p: {
        description: "per-placeholder + sortBy + ref + active_when",
        traversal: "per-placeholder",
        sortBy: { path: "characters[*].skills[*].priority", dir: "desc" },
        segments: [
          entry("{characters[*].name}:{characters[*].skills[*].name}"),
          entry("  优先级={characters[*].skills[*].priority}"),
        ],
      },
    });
    checkRef(catalog);

    // C1 的 s_ice 因 level<3 休眠被跳过；其余按 priority 降序：secret_art(30) > icebolt(20) > fireball(10)
    assert.equal(
      render(catalog, refHost()),
      [
        "巴德:禁术·星陨",
        "  优先级=30",
        "巴德:冰箭术",
        "  优先级=20",
        "艾琳:火球术",
        "  优先级=10",
      ].join(NL),
    );
  });

  it("环形 ref 在渲染期安全降级且不崩溃", () => {
    const cyclicWorld = {
      ...(REF_WORLD as Record<string, unknown>),
      skills: {
        ...(REF_WORLD as { skills: Record<string, unknown> }).skills,
        loopA: { ref: "world.skills.loopB", name: sh("循环A") },
        loopB: { ref: "world.skills.loopA" },
      },
    };
    const cyclicChars = {
      C1: {
        ...(REF_CHARS["C1"] as Record<string, unknown>),
        skills: {
          broken: { ref: "world.skills.loopA", stacks: sh(9) },
        },
      },
    };
    const catalog = catalogOf([
      entry("{characters.C1.skills[*].key}:name={characters.C1.skills[*].name},stacks={characters.C1.skills[*].stacks}"),
    ]);
    checkRef(catalog);
    assert.equal(render(catalog, refHost({ world: cyclicWorld, characters: cyclicChars })), "broken:name=,stacks=9");
  });

  it("目录机检：组装源禁止设置 activeOnly/expandRef/dedupeRef；.ref/.active_when 元键路径拒绝", () => {
    for (const opt of [{ activeOnly: false }, { expandRef: false }, { dedupeRef: true }]) {
      assert.throws(
        () => checkRef(catalogOf([entry("{cast.content}", opt)], "cast")),
        /组装源.*(activeOnly|expandRef|dedupeRef)/,
      );
    }

    for (const badPath of [
      "{characters[*].skills[*].ref}",
      "{characters[*].skills[*].active_when}",
      "{world.skills.fireball.ref}",
      "{world.skills.fireball.active_when}",
    ]) {
      assert.throws(() => checkRef(catalogOf([entry(badPath)])), /不存在|非法|不可解析/);
    }
  });
});

// ---------------------------------------------------------------------------
// DNF 渠道链双约束分支（ADR 0029 #7）：tokens × unmatched 优先级与多路径聚合
// ---------------------------------------------------------------------------

describe("双约束分支（tokens / unmatched）与多路径聚合", () => {
  const DUAL_TEMPLATE = parseVarsTemplate({
    world: { children: { a: "string", b: "string" } },
    character: { children: { attachtags: "tag_object_list", has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] as string[] }] } } } },
  });

  function dualHost(world: unknown, readerTags: string[], entries: SourceEntry[] = []): RenderHost {
    return {
      reader: { kind: "character", cid: "C1" },
      readerLabel: "测试者",
      entries: () => entries,
      vars: () => ({
        template: DUAL_TEMPLATE,
        world,
        characters: { C1: { attachtags: { value: [], tags: [] }, has_tag: { value: [], tags: [] } } },
        events: [],
        lores: {},
        filter: { scope: { tags: new Set(readerTags) } },
      }),
      renderIdentity: (text) => text,
    };
  }

  it("双约束分支优先于单约束分支（即使单约束声明在前）", () => {
    const world = { a: { value: "秘闻", tags: [["vis"], ["xvis"]] }, b: { value: "", tags: [] } };
    const catalog = catalogOf([
      entry("{world.a}", {
        pass: {
          template: "缺省:{world.a}",
          branches: [
            { tokens: ["vis"], template: "单tokens:{world.a}" },
            { unmatched: ["xvis"], template: "单unmatched:{world.a}" },
            { tokens: ["vis"], unmatched: ["xvis"], template: "双约束:{world.a}" },
          ],
        },
      }),
    ]);
    assert.equal(render(catalog, dualHost(world, ["vis"])), "双约束:秘闻");
  });

  it("单约束分支按声明序首条命中", () => {
    const world = { a: { value: "秘闻", tags: [["vis"], ["xvis"]] }, b: { value: "", tags: [] } };
    const tokensFirst = catalogOf([
      entry("{world.a}", {
        pass: {
          template: "缺省:{world.a}",
          branches: [
            { tokens: ["vis"], template: "tokens先:{world.a}" },
            { unmatched: ["xvis"], template: "unmatched后:{world.a}" },
          ],
        },
      }),
    ]);
    assert.equal(render(tokensFirst, dualHost(world, ["vis"])), "tokens先:秘闻");

    const unmatchedFirst = catalogOf([
      entry("{world.a}", {
        pass: {
          template: "缺省:{world.a}",
          branches: [
            { unmatched: ["xvis"], template: "unmatched先:{world.a}" },
            { tokens: ["vis"], template: "tokens后:{world.a}" },
          ],
        },
      }),
    ]);
    assert.equal(render(unmatchedFirst, dualHost(world, ["vis"])), "unmatched先:秘闻");
  });

  it("显式空集合 unmatched: [] 仅在无未命中记号时触发", () => {
    const catalog = catalogOf([
      entry("{world.a}", {
        pass: {
          template: "缺省:{world.a}",
          branches: [
            { unmatched: [], template: "完整命中:{world.a}" },
          ],
        },
      }),
    ]);
    const world = { a: { value: "秘闻", tags: [["vis"], ["xvis"]] }, b: { value: "", tags: [] } };
    // 持 vis + xvis → unmatched = [] → 命中
    assert.equal(render(catalog, dualHost(world, ["vis", "xvis"])), "完整命中:秘闻");
    // 仅持 vis → unmatched = ["xvis"] → 不命中，落缺省
    assert.equal(render(catalog, dualHost(world, ["vis"])), "缺省:秘闻");
  });

  it("多路径聚合满足 entryUnmatched = union(unmatched) \\ entryMatched", () => {
    const world = {
      a: { value: "甲", tags: [["vis"], ["aud"]] },
      b: { value: "乙", tags: [["vis"], ["xvis"]] },
    };
    const catalog = catalogOf([
      entry("{world.a}+{world.b}", {
        pass: {
          template: "缺省:{world.a}+{world.b}",
          branches: [
            { tokens: ["vis"], unmatched: ["aud", "xvis"], template: "聚合:{world.a}+{world.b}" },
          ],
        },
      }),
    ]);
    assert.equal(render(catalog, dualHost(world, ["vis"])), "聚合:甲+乙");

    // 跨路径差集：pass 路径 a=[["C1"]] 命中 cid，fail 模板路径 b=[["C2"]] 未命中 cid；
    // entryUnmatched = union(["cid"]) \ ["cid"] = []
    const cidWorld = {
      a: { value: "甲", tags: [["C1"]] },
      b: { value: "乙", tags: [["C2"]] },
    };
    const cidHost: RenderHost = {
      reader: { kind: "character", cid: "C1" },
      readerLabel: "测试者",
      entries: () => [],
      vars: () => ({
        template: DUAL_TEMPLATE,
        world: cidWorld,
        characters: { C1: { attachtags: { value: [], tags: [] }, has_tag: { value: [], tags: [] } } },
        events: [],
        lores: {},
        filter: {
          scope: {
            tags: new Set(["C1"]),
            categoryInstances: { cid: new Set(["C1", "C2"]) },
          },
        },
      }),
      renderIdentity: (text) => text,
    };
    const cidCatalog = catalogOf([
      entry("{world.a}", {
        pass: {
          template: "缺省:{world.a}",
          branches: [
            { tokens: ["cid"], unmatched: [], template: "去差:{world.a}" },
            { tokens: ["cid"], unmatched: ["cid"], template: "错误未去差" },
          ],
        },
        fail: { template: "{world.b}" },
      }),
    ]);
    assert.equal(render(cidCatalog, cidHost), "去差:甲");
  });

  it("SourceEntry.filter 透传 unmatched 到扁平源分支匹配（含去差与双约束）", () => {
    const catalog = catalogOf([
      entry("{cast.content}", {
        pass: {
          template: "缺省:{cast.content}",
          branches: [
            { tokens: ["vis"], template: "单tokens:{cast.content}" },
            { tokens: ["vis"], unmatched: ["xvis"], template: "双约束透传:{cast.content}" },
          ],
        },
        fail: {
          template: "失败缺省",
          branches: [
            { unmatched: ["secret"], template: "未命中secret" },
          ],
        },
      }),
    ], "cast");
    const entries: SourceEntry[] = [
      {
        content: "甲",
        filter: { status: "pass", matched: ["vis"], unmatched: ["vis", "xvis"] },
      },
      {
        content: "乙",
        filter: { status: "fail", matched: [], unmatched: ["secret"] },
      },
    ];
    assert.equal(render(catalog, dualHost({ a: { value: "", tags: [] }, b: { value: "", tags: [] } }, [], entries)), "双约束透传:甲\n未命中secret");
  });
});
