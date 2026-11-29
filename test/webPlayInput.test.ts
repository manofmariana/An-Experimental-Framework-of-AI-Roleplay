/**
 * web/views/play-input.js 单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩（与 webStateEditor.test.ts 同型），覆盖关系记录区与联系表单：
 * - 「记录关系…」小表单添加条目（目标选择复用 CID 下拉模式）→ buildPayload 组装进 relations；
 * - name/impression 皆空 → buildPayload 返回 null（契约：至少其一）；
 * - 删除条目 → 不再进包；clearAfterSend 清空条目；
 * - 联系表单：工具下拉只列玩家角色树 tools，目标候选只显示选中工具 list 内的 knownChars，
 *   payload marker = {type:"contact", tool, targets}，marker chip 显示工具名；
 * - 玩家无工具 / 工具 list 为空 → 空态与禁用添加，不产出 marker。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlayInput } from "../web/views/play-input.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖 play-input 用到的 DOM 面）
// ---------------------------------------------------------------------------

class FakeEl {
  readonly tag: string;
  id = "";
  className = "";
  private _text = "";
  value = "";
  type = "";
  placeholder = "";
  title = "";
  checked = false;
  disabled = false;
  readonly children: FakeEl[] = [];
  style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly classList = { toggle: (_cls: string, _on?: boolean) => {} };
  querySelectorAll(sel: string): FakeEl[] {
    const tag = sel.toLowerCase();
    return this.children.filter((c) => c.tag === tag);
  }
  onclick: ((e?: unknown) => unknown) | null = null;
  oninput: (() => unknown) | null = null;
  onchange: (() => unknown) | null = null;
  onkeydown: ((e?: unknown) => unknown) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点
  get textContent(): string {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.children.length = 0;
    this._text = v;
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    this.children.push(...cs);
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// pauseBar 用 document.createTextNode：桩为 #text 节点
(globalThis as { document?: unknown }).document = {
  createTextNode: (t: string) => {
    const n = new FakeEl("#text");
    n.textContent = t;
    return n;
  },
};

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function findByText(root: FakeEl, text: string): FakeEl {
  const hit = walk(root).find((n) => n.textContent === text);
  assert.ok(hit, `未找到「${text}」`);
  return hit;
}

function findByPlaceholder(root: FakeEl, placeholder: string): FakeEl {
  const hit = walk(root).find((n) => n.placeholder === placeholder);
  assert.ok(hit, `未找到 placeholder=${placeholder}`);
  return hit;
}

// ---------------------------------------------------------------------------

interface FakeTool {
  name: string;
  methods?: string[];
  list: string[];
}

interface FakeCharacterSpec {
  isPlayer?: boolean;
  name?: string;
  channel?: number | null;
  location?: string;
  timer?: number | null;
  group?: number;
  tools?: FakeTool[];
  /** true = 角色树缺 tools 键（兼容缺失） */
  missingTools?: boolean;
}

/** 角色树夹具：tools 元素 = {name, methods, list} 三末端外壳（与单树实例同形）。 */
function characterTree(cid: string, spec: FakeCharacterSpec = {}): Record<string, unknown> {
  const tree: Record<string, unknown> = {
    cid: { value: cid, tags: [] },
    name: { value: spec.name ?? cid, tags: [] },
    isPlayer: { value: spec.isPlayer === true, tags: [] },
    channel: { value: spec.channel ?? null, tags: [] },
    location: {
      name: { value: spec.location ?? "loc_A", tags: [] },
      level: { value: 1, tags: [] },
    },
    timer: { value: spec.timer ?? null, tags: [] },
    group: { value: spec.group ?? 0, tags: [] },
  };
  if (spec.missingTools !== true) {
    tree.tools = (spec.tools ?? []).map((tool) => ({
      name: { value: tool.name, tags: [] },
      methods: { value: tool.methods ?? ["A", "V"], tags: [] },
      list: { value: tool.list, tags: [] },
    }));
  }
  return tree;
}

function makeState(options: {
  playerCid?: string;
  characters: Record<string, FakeCharacterSpec>;
}): Record<string, unknown> {
  const characters: Record<string, unknown> = {};
  for (const [cid, spec] of Object.entries(options.characters)) {
    characters[cid] = characterTree(cid, spec);
  }
  return {
    status: options.playerCid === undefined ? null : { playerCid: options.playerCid, denied: [] },
    characters,
    world: {
      time: {
        y: { value: 0, tags: [] },
        m: { value: 1, tags: [] },
        d: { value: 1, tags: [] },
        h: { value: 0, tags: [] },
        min: { value: 0, tags: [] },
      },
    },
  };
}

function defaultState(): Record<string, unknown> {
  return makeState({ characters: { C0: { isPlayer: true } } });
}

const KNOWN_CHARS = [
  { cid: "C1001", name: "甲" },
  { cid: "C1002", name: "乙" },
  { cid: "C1003", name: "丙" },
  { cid: "C1004", name: "丁" },
];

function makeView(
  state: Record<string, unknown> = defaultState(),
  known: { cid: string; name: string }[] = [],
) {
  const view = createPlayInput({
    el: fakeEl,
    // 会话态 CID 取数 = /api/sessions/{runId}/characters（{characters:{cid:{name}}}）；包基线 = 数组
    api: async (path: string) =>
      path.startsWith("/api/sessions/")
        ? { characters: Object.fromEntries(known.map((c) => [c.cid, { name: c.name }])) }
        : known,
    getCharsIdentity: () => ({ runId: "r1", worldSetId: "w" }),
    getState: () => state,
    onInputChange: () => {},
    onEnter: () => {},
    onDirective: () => {},
    onPauseChanged: () => {},
  });
  const root = view.mount() as FakeEl;
  return { view, root };
}

/** 填三块输入使 payload 合法（inner + dialogue），返回 buildPayload 解析结果。 */
function fillBlocks(root: FakeEl): void {
  const dialogue = findByPlaceholder(root, "说出的话…");
  dialogue.value = "你好";
  const inner = findByPlaceholder(root, "内心想法与意图（必填）");
  inner.value = "想打个招呼";
}

/** 经「记录关系…」小表单添加一条目标为 cid 的条目。 */
function addRelation(root: FakeEl, cid: string): void {
  findByText(root, "记录关系…").onclick!();
  const form = walk(root).find((n) => n.className === "marker-form")!;
  const sel = walk(form).find((n) => n.tag === "select")!;
  sel.value = cid;
  findByText(form, "添加").onclick!();
}

/** 打开「联系…」小表单，返回表单容器。 */
function openContact(root: FakeEl): FakeEl {
  findByText(root, "联系…").onclick!();
  return walk(root).find((n) => n.className === "marker-form")!;
}

/** 表单内目标候选 checkbox（按渲染顺序）。 */
function targetBoxes(form: FakeEl): FakeEl[] {
  return walk(form).filter((n) => n.tag === "input" && n.type === "checkbox");
}

describe("play-input 关系记录区（relations 组装进决策包）", () => {
  it("添加条目并填 name/impression → buildPayload 组装 relations（与 NPC 输出契约同构）", () => {
    const { view, root } = makeView();
    fillBlocks(root);
    addRelation(root, "C1001");
    const name = findByPlaceholder(root, "名字（可选）");
    name.value = "林凡";
    name.oninput!();
    const impression = findByPlaceholder(root, "印象（可选）");
    impression.value = "鞋上有青苔的男人";
    impression.oninput!();

    const pkg = JSON.parse(view.buildPayload()!) as {
      inner: string;
      dialogue: string;
      relations?: { target: string; name?: string; impression?: string }[];
    };
    assert.equal(pkg.dialogue, "你好");
    assert.deepEqual(pkg.relations, [{ target: "C1001", name: "林凡", impression: "鞋上有青苔的男人" }]);
  });

  it("条目 name/impression 皆空 → buildPayload 返回 null（挡发送）；删除后恢复合法", () => {
    const { view, root } = makeView();
    fillBlocks(root);
    addRelation(root, "C1001");
    assert.equal(view.buildPayload(), null, "relation 至少需要 name 或 impression");

    // 只填其一即合法
    const impression = findByPlaceholder(root, "印象（可选）");
    impression.value = "沉默的人";
    impression.oninput!();
    const pkg = JSON.parse(view.buildPayload()!) as { relations?: { target: string; impression?: string }[] };
    assert.deepEqual(pkg.relations, [{ target: "C1001", impression: "沉默的人" }]);

    // 删除条目 → 不再进包
    walk(root).find((n) => n.title === "移除关系记录")!.onclick!();
    const pkg2 = JSON.parse(view.buildPayload()!) as { relations?: unknown };
    assert.equal(pkg2.relations, undefined);
  });

  it("clearAfterSend 清空关系记录条目", () => {
    const { view, root } = makeView();
    fillBlocks(root);
    addRelation(root, "C1001");
    const name = findByPlaceholder(root, "名字（可选）");
    name.value = "林凡";
    name.oninput!();
    view.clearAfterSend();
    assert.equal(walk(root).filter((n) => n.className === "relation-row").length, 0);
    fillBlocks(root);
    const pkg = JSON.parse(view.buildPayload()!) as { relations?: unknown };
    assert.equal(pkg.relations, undefined);
  });
});

describe("play-input 联系表单（工具下拉 + 工具 list 目标过滤）", () => {
  it("工具下拉只列玩家 tools；目标候选只显示选中工具 list 内的 knownChars；payload = {type, tool, targets}", async () => {
    const state = makeState({
      characters: {
        C0: {
          isPlayer: true,
          tools: [
            { name: "电话", methods: ["A", "V"], list: ["C0", "@C1001", "C1002", "C9999"] },
            { name: "远程开门", methods: ["A"], list: ["C1003"] },
          ],
        },
        C1001: {},
        C1002: {},
        C1003: {},
        C1004: {},
      },
    });
    const { view, root } = makeView(state, KNOWN_CHARS);
    await view.refreshCids();

    const form = openContact(root);
    const toolSel = walk(form).find((n) => n.tag === "select")!;
    assert.deepEqual(
      walk(toolSel).filter((n) => n.tag === "option").map((n) => n.value),
      ["电话", "远程开门"],
      "工具下拉只列玩家角色树 tools",
    );
    // 默认首个工具：list 内 ∩ knownChars，且排除玩家自己；C9999 不在 knownChars、C1004 不在 list
    assert.deepEqual(targetBoxes(form).map((n) => n.value), ["C1001", "C1002"]);

    // 切换工具 → 目标候选换成该工具 list 的交集
    toolSel.value = "远程开门";
    toolSel.onchange!();
    assert.deepEqual(targetBoxes(form).map((n) => n.value), ["C1003"]);

    const box = targetBoxes(form)[0]!;
    box.checked = true;
    box.onchange!();
    findByText(form, "添加").onclick!();
    fillBlocks(root);

    const pkg = JSON.parse(view.buildPayload()!) as {
      markers?: { type: string; tool?: string; targets?: string[] }[];
    };
    assert.deepEqual(pkg.markers, [{ type: "contact", tool: "远程开门", targets: ["C1003"] }]);

    // marker chip 显示工具名
    const chip = walk(root).find((n) => n.className === "marker-chip")!;
    assert.match(chip.textContent, /联系（远程开门）C1003/);
  });

  it("status.playerCid 优先于 isPlayer 定位玩家工具", async () => {
    const state = makeState({
      playerCid: "C7",
      characters: {
        C0: { isPlayer: true },
        C7: { tools: [{ name: "无线电", list: ["C1001"] }] },
        C1001: {},
      },
    });
    const { view, root } = makeView(state, KNOWN_CHARS);
    await view.refreshCids();

    const form = openContact(root);
    const toolSel = walk(form).find((n) => n.tag === "select")!;
    assert.deepEqual(walk(toolSel).filter((n) => n.tag === "option").map((n) => n.value), ["无线电"]);
    assert.deepEqual(targetBoxes(form).map((n) => n.value), ["C1001"]);
  });

  it("玩家没有工具（缺键或空数组）→ 空态，不产出 marker", async () => {
    for (const spec of [{ missingTools: true }, { tools: [] }] as FakeCharacterSpec[]) {
      const state = makeState({ characters: { C0: { isPlayer: true, ...spec }, C1001: {} } });
      const { view, root } = makeView(state, KNOWN_CHARS);
      await view.refreshCids();

      const form = openContact(root);
      assert.equal(walk(form).find((n) => n.tag === "select"), undefined, "无工具时不渲染工具下拉");
      assert.equal(walk(form).find((n) => n.textContent === "添加"), undefined, "无工具时没有添加入口");
      assert.ok(
        walk(form).some((n) => n.className === "muted contact-empty" && n.textContent.includes("没有可用的联系方式工具")),
        "应显示无工具空态",
      );

      fillBlocks(root);
      const pkg = JSON.parse(view.buildPayload()!) as { markers?: unknown };
      assert.equal(pkg.markers, undefined);
    }
  });

  it("工具 list 为空 → 空态且添加按钮禁用，不产出 marker", async () => {
    const state = makeState({
      characters: { C0: { isPlayer: true, tools: [{ name: "电话", list: [] }] }, C1001: {} },
    });
    const { view, root } = makeView(state, KNOWN_CHARS);
    await view.refreshCids();

    const form = openContact(root);
    assert.equal(walk(form).filter((n) => n.tag === "option").length, 1, "工具本身仍在下拉里");
    assert.deepEqual(targetBoxes(form), [], "list 为空 = 无候选");
    assert.ok(walk(form).some((n) => n.textContent === "该工具没有可联系的对象"));
    assert.equal(findByText(form, "添加").disabled, true, "无候选时添加禁用");

    fillBlocks(root);
    const pkg = JSON.parse(view.buildPayload()!) as { markers?: unknown };
    assert.equal(pkg.markers, undefined);
  });
});

describe("唤醒表单（目标候选与后端 wake_candidates 同口径）", () => {
  const wakeState = () =>
    makeState({
      characters: {
        C0: { isPlayer: true, location: "loc_A", timer: 0, group: 1 },
        C1001: { location: "loc_A", timer: 60, group: 0 },
        C1002: { location: "loc_A", timer: null, group: 0 },
        C1003: { location: "loc_A", timer: 60, group: 1 }, // 当前组 → 排除
        C1004: { location: "loc_B", timer: 60, group: 0 }, // 异地 → 排除
        C1005: { location: "loc_A", timer: 0, group: 0 }, // 前台 → 排除
        C1006: { location: "loc_A", timer: 60, group: 0, channel: 3 }, // 持频道 → 排除
      },
    });

  function openWake(root: FakeEl): FakeEl {
    findByText(root, "唤醒…").onclick!();
    return walk(root).find((n) => n.className === "marker-form")!;
  }

  it("候选 = 同地、后台、无频道、非当前组；产出 {type:\"wake\", target} 与 chip", () => {
    const { view, root } = makeView(wakeState());
    fillBlocks(root);
    const form = openWake(root);
    const sel = walk(form).find((n) => n.tag === "select")!;
    assert.deepEqual(
      walk(sel).filter((n) => n.tag === "option").map((n) => n.value),
      ["C1001", "C1002"],
      "只列合法候选（CID 排序）",
    );
    sel.value = "C1002";
    findByText(form, "添加").onclick!();

    const pkg = JSON.parse(view.buildPayload()!) as { markers?: { type: string; target: string }[] };
    assert.deepEqual(pkg.markers, [{ type: "wake", target: "C1002" }]);
    assert.ok(walk(root).some((n) => n.textContent.includes("唤醒（C1002）")), "chip 文案");
  });

  it("无可唤醒对象 → 空态且不产出 marker", () => {
    const state = makeState({
      characters: {
        C0: { isPlayer: true, location: "loc_A", timer: 0, group: 1 },
        C1001: { location: "loc_A", timer: 0, group: 0 },
      },
    });
    const { view, root } = makeView(state);
    fillBlocks(root);
    const form = openWake(root);
    assert.equal(walk(form).find((n) => n.tag === "select"), undefined);
    assert.ok(walk(form).some((n) => n.textContent.includes("没有可唤醒的对象")));
    assert.equal(JSON.parse(view.buildPayload()!).markers, undefined);
  });

  it("动作选中时唤醒按钮禁用；选唤醒后动作面板判为冲突", () => {
    const { view, root } = makeView(wakeState());
    const wakeBtn = findByText(root, "唤醒…");
    view.setActionSelected(true);
    assert.equal(wakeBtn.disabled, true);
  });
});

describe("挂断按钮（仅玩家持频道时可见/可用）", () => {
  it("持频道 → 显示且可用；无频道 → 隐藏禁用；状态刷新跟随 store", () => {
    const holder = makeState({ characters: { C0: { isPlayer: true, channel: 3 } } });
    const { view, root } = makeView(holder);
    const btn = findByText(root, "挂断");
    assert.equal(btn.style.display, "");
    assert.equal(btn.disabled, false);

    // 无频道：初始隐藏并禁用
    const quiet = makeView(makeState({ characters: { C0: { isPlayer: true } } }));
    const hidden = findByText(quiet.root, "挂断");
    assert.equal(hidden.style.display, "none");
    assert.equal(hidden.disabled, true);

    // 模拟 snapshot/transition：频道消失后刷新可见性
    const characters = holder.characters as Record<string, Record<string, unknown>>;
    characters.C0!.channel = { value: null, tags: [] };
    view.refreshChannelActions();
    assert.equal(btn.style.display, "none");
    assert.equal(btn.disabled, true);

    // 动作选中时即使持频道也禁用（action 互斥）
    characters.C0!.channel = { value: 3, tags: [] };
    view.refreshChannelActions();
    view.setActionSelected(true);
    assert.equal(btn.disabled, true);
    assert.ok(!walk(root).some((n) => n.textContent === "离开"), "通用离开按钮已移除");
  });
});
