/**
 * web/views/play-input.js 单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩（与 webStateEditor.test.ts 同型），覆盖关系记录区与联系表单：
 * - 「记录关系…」小表单添加条目（目标选择复用 CID 下拉模式）→ buildPayload 组装进 relations；
 * - name/impression 皆空 → buildPayload 返回 null（契约：至少其一）；
 * - 删除条目 → 不再进包；clearAfterSend 清空条目；
 * - 联系表单：工具下拉只列玩家角色树 tools，目标候选只显示选中工具 list 内的 knownChars，
 *   payload marker = {type:"contact", tool, targets, mode}，marker chip 显示工具名；
 * - 联系/确认表单的扩员 mode（缺省 private；public 列本方同组同地、无频道成员，
 *   contact 另要求同时钟、confirm 不比 timer；勾选 = publicCids，全不选 = 省略），
 *   private 时 public 区不渲染、不产出 publicCids；
 * - 确认小表单：确定才立 {type:"confirm", mode}（取消 = 拒绝不立标记），chip 显示 mode；
 * - 玩家无工具 / 工具 list 为空 / 单人组无公开成员 → 空态与禁用添加，不产出非法 marker；
 * - 上弹扩展大框：点输入块展开（标题/说明/placeholder/字数/下方高亮）、大框多行输入实时写回、
 *   普通 Enter 只换行不发送而 Ctrl/Cmd+Enter 发送、点另一块原地切换、右下角按钮与 Escape 收回、
 *   发送/重置/切模式自动收回、上帝指令框同样可扩展。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlayInput } from "../web/views/play-input.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖 play-input 用到的 DOM 面）
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private tokens(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  private write(tokens: Set<string>): void {
    this.node.className = [...tokens].join(" ");
  }
  add(...tokens: string[]): void {
    const set = this.tokens();
    for (const token of tokens) set.add(token);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.tokens();
    for (const token of tokens) set.delete(token);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.tokens().has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.contains(token);
    if (on) this.add(token);
    else this.remove(token);
    return on;
  }
}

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
  hidden = false;
  multiple = false;
  focused = false;
  parent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly classList: FakeClassList;
  private readonly attrs = new Map<string, string>();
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
    this.classList = new FakeClassList(this);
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
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    for (const c of cs) c.parent = this;
    this.children.push(...cs);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  remove(): void {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parent = null;
  }
  focus(): void {
    this.focused = true;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// 组件工厂与暂停持久化会触碰文档级能力与本地存储
const pauseStorage = new Map<string, string>();
(globalThis as { document?: unknown }).document = {
  createTextNode: (t: string) => {
    const n = new FakeEl("#text");
    n.textContent = t;
    return n;
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  activeElement: null,
};
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => pauseStorage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    pauseStorage.set(key, value);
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

/** 视图回调注入（发送 / 指令 / 输入变化计数）。 */
interface ViewHooks {
  onEnter?: () => void;
  onDirective?: (mode: "god" | "writing", text: string, key: string) => void;
  onInputChange?: () => void;
}

function makeView(
  state: Record<string, unknown> = defaultState(),
  known: { cid: string; name: string }[] = [],
  hooks: ViewHooks = {},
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
    onInputChange: () => hooks.onInputChange?.(),
    onEnter: () => hooks.onEnter?.(),
    onDirective: (mode: "god" | "writing", text: string, key: string) => hooks.onDirective?.(mode, text, key),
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

/** 按文本找按钮（组件标签可能同时出现在 aria 名称里）。 */
function findButton(root: FakeEl, text: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === "button" && n.textContent === text);
  assert.ok(hit, `未找到按钮「${text}」`);
  return hit;
}

/** 按 class 找节点（多 class 字符串按空白拆分匹配）。 */
function findByClass(root: FakeEl, className: string): FakeEl {
  const hit = walk(root).find((n) => n.className.split(/\s+/).includes(className));
  assert.ok(hit, `未找到 .${className}`);
  return hit;
}

// ---------------------------------------------------------------------------
// 上弹扩展大框辅助：大框容器 / 多行编辑区 / 下方输入块外层
// ---------------------------------------------------------------------------

/** 下方输入框（按 placeholder 定位，只匹配 input，避开占位文案相同的大框 textarea）。 */
function lowerInput(root: FakeEl, placeholder: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === "input" && n.placeholder === placeholder);
  assert.ok(hit, `未找到输入框 placeholder=${placeholder}`);
  return hit;
}

/** 上弹扩展大框容器。 */
function expandPanel(root: FakeEl): FakeEl {
  return findByClass(root, "composer-expand-panel");
}

/** 大框多行编辑区。 */
function expandTextarea(root: FakeEl): FakeEl {
  const hit = walk(root).find((n) => n.tag === "textarea");
  assert.ok(hit, "未找到大框 textarea");
  return hit;
}

/** 大框字数文案。 */
function expandCount(root: FakeEl): string {
  return findByClass(root, "composer-expand-count").textContent;
}

/** 下方输入外层块（.is-expanding 高亮宿主；上帝指令的输入在 row 内，需向上找）。 */
function blockWrapOf(root: FakeEl, placeholder: string): FakeEl {
  let node: FakeEl | null = lowerInput(root, placeholder).parent;
  while (node !== null && !node.classList.contains("input-block")) node = node.parent;
  assert.ok(node !== null, `未找到 placeholder=${placeholder} 的外层块`);
  return node;
}

/** 在大框内按键（默认无修饰键），返回事件是否被拦截。 */
function pressInExpand(
  root: FakeEl,
  key: string,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean } = {},
): { flags: { prevented: boolean; stopped: boolean } } {
  const flags = { prevented: false, stopped: false };
  expandTextarea(root).onkeydown!({
    key,
    ctrlKey: modifiers.ctrlKey === true,
    metaKey: modifiers.metaKey === true,
    preventDefault: () => {
      flags.prevented = true;
    },
    stopPropagation: () => {
      flags.stopped = true;
    },
  });
  return { flags };
}

/** 关系浮层（触发钮 + 面板）；需要时打开，已打开则不重复点。 */
function relationPanel(root: FakeEl): FakeEl {
  const body = walk(root).find((n) => n.className.split(/\s+/).includes("composer-popover-relations"))!;
  assert.ok(body, "未找到关系浮层");
  const panel = body.parent;
  if (panel?.hidden !== false) findButton(root, "关系").onclick!();
  return body;
}

/** 经「关系」浮层添加一条目标为 cid 的条目。 */
function addRelation(root: FakeEl, cid: string): void {
  const panel = relationPanel(root);
  const sel = walk(panel).find((n) => n.tag === "select")!;
  sel.value = cid;
  findButton(panel, "添加关系").onclick!();
}

/** 打开「联系…」小表单，返回表单容器。 */
function openContact(root: FakeEl): FakeEl {
  findByText(root, "联系…").onclick!();
  return walk(root).find((n) => n.className.split(/\s+/).includes("marker-form"))!;
}

/** 表单内目标候选 checkbox（按渲染顺序）。 */
function targetBoxes(form: FakeEl): FakeEl[] {
  return walk(form).filter((n) => n.tag === "input" && n.type === "checkbox");
}

/** 联系表单的目标候选 checkbox（只取 .contact-targets 区，与 public 扩员区分开）。 */
function contactTargetBoxes(form: FakeEl): FakeEl[] {
  const host = walk(form).find((n) => n.className === "contact-targets")!;
  return walk(host).filter((n) => n.tag === "input" && n.type === "checkbox");
}

/** 扩员 mode 下拉（联系/确认表单共用 class）。 */
function modeSelect(form: FakeEl): FakeEl {
  const sel = walk(form).find((n) => n.tag === "select" && n.className === "invite-mode");
  assert.ok(sel, "未找到扩员 mode 下拉");
  return sel;
}

/** public 扩员区容器。 */
function publicHost(form: FakeEl): FakeEl {
  const host = walk(form).find((n) => n.className === "contact-public");
  assert.ok(host, "未找到 public 扩员区");
  return host;
}

/** public 扩员候选人 checkbox（按渲染顺序）。 */
function publicBoxes(form: FakeEl): FakeEl[] {
  return walk(publicHost(form)).filter((n) => n.tag === "input" && n.type === "checkbox");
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
    assert.deepEqual(pkg.markers, [{ type: "contact", tool: "远程开门", targets: ["C1003"], mode: "private" }]);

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
    assert.equal(walk(form).find((n) => n.tag === "select")!.children.filter((n) => n.tag === "option").length, 1, "工具本身仍在下拉里");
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

describe("联系/确认扩员 mode（private/public 与 publicCids）", () => {
  /** 玩家组 1；contact 口径合格 = C1002/C1007；confirm 口径不比 timer，另含 C1003。 */
  function groupState(): Record<string, unknown> {
    return makeState({
      characters: {
        C0: {
          isPlayer: true,
          group: 1,
          location: "loc_A",
          timer: 60,
          tools: [{ name: "电话", list: ["C1001"] }],
        },
        C1001: { group: 0, location: "loc_B", timer: null }, // 目标：异组异地
        C1002: { name: "乙", group: 1, location: "loc_A", timer: 60 }, // 可公开
        C1003: { group: 1, location: "loc_A", timer: 61 }, // 时钟不同 → contact 排除（confirm 保留）
        C1004: { group: 1, location: "loc_A", timer: 60, channel: 7 }, // 持频道 → 排除
        C1005: { group: 1, location: "loc_B", timer: 60 }, // 异地 → 排除
        C1006: { group: 2, location: "loc_A", timer: 60 }, // 异组 → 排除
        C1007: { name: "丁", group: 1, location: "loc_A", timer: 60 }, // 可公开
      },
    });
  }

  function confirmButton(root: FakeEl): FakeEl {
    return findByText(root, "确认…");
  }

  function openConfirm(root: FakeEl): FakeEl {
    confirmButton(root).onclick!();
    return walk(root).find((n) => n.className === "marker-form")!;
  }

  it("联系表单默认 private：marker 带 mode:\"private\"，public 区隐藏且无候选", async () => {
    const { view, root } = makeView(groupState(), KNOWN_CHARS);
    await view.refreshCids();
    const form = openContact(root);

    assert.equal(modeSelect(form).value, "private", "缺省 private");
    assert.equal(publicHost(form).style.display, "none", "private 时 public 区隐藏");
    assert.deepEqual(publicBoxes(form), [], "private 时不渲染扩员候选");
    assert.deepEqual(contactTargetBoxes(form).map((n) => n.value), ["C1001"], "目标列表不受扩员区影响");

    contactTargetBoxes(form)[0]!.checked = true;
    contactTargetBoxes(form)[0]!.onchange!();
    findByText(form, "添加").onclick!();
    fillBlocks(root);

    const pkg = JSON.parse(view.buildPayload()!) as { markers?: unknown };
    assert.deepEqual(pkg.markers, [{ type: "contact", tool: "电话", targets: ["C1001"], mode: "private" }]);
    const chip = walk(root).find((n) => n.className === "marker-chip")!;
    assert.ok(chip.textContent.startsWith("联系（电话）C1001"), `chip 文案：${chip.textContent}`);
  });

  it("contact public：只列本方同组同地同时钟无频道成员；勾选 → publicCids，不勾 → 省略", async () => {
    const { view, root } = makeView(groupState(), KNOWN_CHARS);
    await view.refreshCids();
    const form = openContact(root);
    const sel = modeSelect(form);
    sel.value = "public";
    sel.onchange!();

    assert.equal(publicHost(form).style.display, "");
    assert.deepEqual(publicBoxes(form).map((n) => n.value), ["C1002", "C1007"], "同组/同地/同时钟/无频道/非自己");

    // 勾选其一 → publicCids 只含勾选项
    publicBoxes(form)[1]!.checked = true;
    contactTargetBoxes(form)[0]!.checked = true;
    contactTargetBoxes(form)[0]!.onchange!();
    findByText(form, "添加").onclick!();
    fillBlocks(root);
    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [
      { type: "contact", tool: "电话", targets: ["C1001"], mode: "public", publicCids: ["C1007"] },
    ]);
    assert.ok(walk(root).find((n) => n.className === "marker-chip")!.textContent.startsWith("联系（电话）C1001（public）"));

    // 重开：public 但全不选 → 省略 publicCids（缺省全员），不产出空数组
    view.clearAfterSend();
    const form2 = openContact(root);
    const sel2 = modeSelect(form2);
    sel2.value = "public";
    sel2.onchange!();
    contactTargetBoxes(form2)[0]!.checked = true;
    contactTargetBoxes(form2)[0]!.onchange!();
    findByText(form2, "添加").onclick!();
    fillBlocks(root);
    const markers = JSON.parse(view.buildPayload()!).markers as Record<string, unknown>[];
    assert.equal(markers.length, 1);
    assert.equal(markers[0]!.mode, "public");
    assert.equal("publicCids" in markers[0]!, false, "不勾选 = 省略 publicCids");
  });

  it("public 切回 private：扩员区隐藏、勾选清空，marker 不带 publicCids", async () => {
    const { view, root } = makeView(groupState(), KNOWN_CHARS);
    await view.refreshCids();
    const form = openContact(root);
    const sel = modeSelect(form);
    sel.value = "public";
    sel.onchange!();
    publicBoxes(form)[0]!.checked = true;

    sel.value = "private";
    sel.onchange!();
    assert.equal(publicHost(form).style.display, "none");
    assert.deepEqual(publicBoxes(form), []);

    contactTargetBoxes(form)[0]!.checked = true;
    contactTargetBoxes(form)[0]!.onchange!();
    findByText(form, "添加").onclick!();
    fillBlocks(root);
    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [
      { type: "contact", tool: "电话", targets: ["C1001"], mode: "private" },
    ]);
  });

  it("确认表单默认 private：确定才立 {type:\"confirm\", mode}，取消 = 拒绝不立标记", () => {
    const { view, root } = makeView(groupState());
    fillBlocks(root);
    const form = openConfirm(root);
    assert.equal(modeSelect(form).value, "private");
    assert.equal(publicHost(form).style.display, "none");
    assert.equal(JSON.parse(view.buildPayload()!).markers, undefined, "打开表单本身不立标记");

    findByText(form, "取消").onclick!();
    assert.equal(JSON.parse(view.buildPayload()!).markers, undefined, "取消 = 拒绝，不立标记");

    const form2 = openConfirm(root);
    findByText(form2, "确定").onclick!();
    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [{ type: "confirm", mode: "private" }]);
    assert.ok(walk(root).some((n) => n.className === "marker-chip" && n.textContent.startsWith("确认（private）")));
  });

  it("确认 public：勾选本方成员 → publicCids；chip 显示 mode", () => {
    const { view, root } = makeView(groupState());
    fillBlocks(root);
    const form = openConfirm(root);
    const sel = modeSelect(form);
    sel.value = "public";
    sel.onchange!();

    assert.deepEqual(publicBoxes(form).map((n) => n.value), ["C1002", "C1003", "C1007"], "确认不比 timer，只按同组/同地/无频道过滤");
    publicBoxes(form)[0]!.checked = true;
    findByText(form, "确定").onclick!();

    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [
      { type: "confirm", mode: "public", publicCids: ["C1002"] },
    ]);
    assert.ok(walk(root).find((n) => n.className === "marker-chip")!.textContent.startsWith("确认（public）"));
  });

  it("确认候选不比 timer：玩家 timer 已被 setup 置为 clock，仍列出原组同地成员", () => {
    // 应答步 setup 把玩家 timer 置为当前时钟 5；原组成员仍持原 timer 60
    const state = makeState({
      characters: {
        C0: {
          isPlayer: true,
          group: 1,
          location: "loc_A",
          timer: 5,
          tools: [{ name: "电话", list: ["C1001"] }],
        },
        C1001: { group: 0, location: "loc_B", timer: null }, // 目标
        C1002: { name: "乙", group: 1, location: "loc_A", timer: 60 }, // 原组同地 → 应列出
        C1007: { name: "丁", group: 1, location: "loc_A", timer: 60 }, // 原组同地 → 应列出
        C1008: { group: 1, location: "loc_A", timer: 60, channel: 4 }, // 持频道 → 仍排除
      },
    });
    const { view, root } = makeView(state, KNOWN_CHARS);
    fillBlocks(root);

    // contact 口径不变：玩家 timer=5 与成员 60 不同 → 无公开候选
    const contactForm = openContact(root);
    const contactMode = modeSelect(contactForm);
    contactMode.value = "public";
    contactMode.onchange!();
    assert.deepEqual(publicBoxes(contactForm), [], "contact 仍按同时钟过滤");
    findByText(contactForm, "取消").onclick!();

    // confirm 口径：同组 + 同地 + 无频道 + 非自己（不比 timer），不受玩家当前 clock 影响
    const form = openConfirm(root);
    const sel = modeSelect(form);
    sel.value = "public";
    sel.onchange!();
    assert.deepEqual(publicBoxes(form).map((n) => n.value), ["C1002", "C1007"], "确认表单仍列出原组成员");
    publicBoxes(form)[1]!.checked = true;
    findByText(form, "确定").onclick!();
    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [
      { type: "confirm", mode: "public", publicCids: ["C1007"] },
    ]);
  });

  it("单人组（group=0）无公开成员：public 区空态，marker 不产出 publicCids", async () => {
    const state = makeState({
      characters: {
        C0: {
          isPlayer: true,
          group: 0,
          location: "loc_A",
          timer: 60,
          tools: [{ name: "电话", list: ["C1001"] }],
        },
        C1001: { group: 0, location: "loc_A", timer: 60 },
      },
    });
    const { view, root } = makeView(state, KNOWN_CHARS);
    await view.refreshCids();
    const form = openContact(root);
    const sel = modeSelect(form);
    sel.value = "public";
    sel.onchange!();

    assert.deepEqual(publicBoxes(form), []);
    assert.ok(
      walk(form).some((n) => n.className === "muted contact-empty" && n.textContent.includes("本方没有可公开的成员")),
      "应显示无公开成员空态",
    );

    contactTargetBoxes(form)[0]!.checked = true;
    contactTargetBoxes(form)[0]!.onchange!();
    findByText(form, "添加").onclick!();
    fillBlocks(root);
    assert.deepEqual(JSON.parse(view.buildPayload()!).markers, [
      { type: "contact", tool: "电话", targets: ["C1001"], mode: "public" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 悬浮 Composer：三块紧凑并排 / 摘要行显隐 / 浮层渐进披露 / Toggle 暂停
// ---------------------------------------------------------------------------

describe("Composer 悬浮结构", () => {
  it("根为 #inputarea.composer-card：顶部插槽 + 三块并排 + 摘要行 + 底行工具", () => {
    const { view, root } = makeView();
    assert.equal(root.id, "inputarea");
    assert.ok(root.className.split(/\s+/).includes("composer-card"), "根节点带 composer-card");

    const top = findByClass(root, "composer-top-slot");
    assert.equal(top.hidden, true, "顶部插槽默认隐藏");
    assert.equal(findByClass(root, "input-blocks").children.length, 3, "三块输入并排");
    assert.equal(findByClass(root, "composer-chips-row").hidden, true, "无 chip 时摘要行不占位");
    assert.ok(findByClass(root, "composer-bar"));
    assert.ok(findByClass(root, "composer-tools-extra"));
    assert.ok(findByClass(root, "composer-actions"));

    // 挂载后对外插槽均可用
    assert.ok(view.topSlot);
    assert.ok(view.extraChipsSlot);
    assert.ok(view.extraToolsSlot);
    assert.ok(view.actionsSlot);
    assert.ok(view.popoverGroup);
  });

  it("「标记」浮层由触发钮渐进展开，点开「关系」时互斥收起", () => {
    const { root } = makeView();
    const markerBody = findByClass(root, "composer-popover-markers");
    const markerPanel = markerBody.parent!;
    assert.equal(markerPanel.hidden, true);

    const markerTrigger = findButton(root, "标记");
    markerTrigger.onclick!();
    assert.equal(markerPanel.hidden, false);
    assert.equal(markerTrigger.getAttribute("aria-expanded"), "true");

    const relationBody = findByClass(root, "composer-popover-relations");
    const relationPanel = relationBody.parent!;
    findButton(root, "关系").onclick!();
    assert.equal(relationPanel.hidden, false, "关系浮层展开");
    assert.equal(markerPanel.hidden, true, "同组浮层互斥收起");

    markerTrigger.onclick!();
    assert.equal(markerPanel.hidden, false, "再次点开");
    markerTrigger.onclick!();
    assert.equal(markerPanel.hidden, true, "再次点按收起");
  });

  it("标记数量角标与摘要行联动；外部 chip 增删后 syncChipsVisibility 正确显隐", () => {
    const { view, root } = makeView();
    const chipsRow = findByClass(root, "composer-chips-row");
    assert.equal(chipsRow.hidden, true);
    const markerTrigger = findButton(root, "标记");

    findButton(root, "GM 请求").onclick!();
    assert.equal(chipsRow.hidden, false, "有标记 chip 即显示摘要行");
    const badge = walk(markerTrigger).find((n) => n.className.split(/\s+/).includes("composer-tool-count"))!;
    assert.equal(badge.textContent, "1");
    assert.equal(badge.hidden, false);

    walk(root).find((n) => n.title === "移除标记")!.onclick!();
    assert.equal(chipsRow.hidden, true, "移除后摘要行再次隐藏");
    assert.equal(badge.hidden, true);

    // 外部附加 chips（动作 / 升级）由编排层挂入，增删后可主动刷新
    const extra = view.extraChipsSlot as FakeEl;
    extra.appendChild(fakeEl("span", "composer-chip composer-chip--action", "重击 → C1002"));
    view.syncChipsVisibility();
    assert.equal(chipsRow.hidden, false);
    extra.textContent = "";
    view.syncChipsVisibility();
    assert.equal(chipsRow.hidden, true);
  });

  it("「写作」开关按需展开当前模式槽；有文字时保持展开并高亮", () => {
    const { view, root } = makeView();
    const slots = walk(root).filter((n) => n.className.split(/\s+/).includes("composer-writing-slot"));
    assert.equal(slots.length, 2, "主控 / 上帝各一个写作槽");
    assert.equal(slots[0]!.hidden, true);
    assert.equal(slots[1]!.hidden, true);

    const toggle = findButton(root, "写作");
    toggle.onclick!();
    assert.equal(slots[0]!.hidden, false, "主控写作槽展开");
    assert.ok(toggle.classList.contains("is-active"));

    const writing = findByPlaceholder(root, "对正文文风/写法的直接指令…");
    writing.value = "冷峻克制";
    writing.oninput!();
    toggle.onclick!();
    assert.equal(slots[0]!.hidden, false, "有文字时点收不收起");

    writing.value = "";
    writing.oninput!();
    toggle.onclick!();
    assert.equal(slots[0]!.hidden, true, "清空后可收起");

    // 切到上帝模式后，写作开关作用于上帝面板的槽；标记/关系浮层入口仅主控可见
    findButton(root, "上帝").onclick!();
    assert.equal(view.getMode(), "god");
    assert.equal(findButton(root, "标记").hidden, true);
    assert.equal(findButton(root, "关系").hidden, true);
    toggle.onclick!();
    assert.equal(slots[1]!.hidden, false);
    assert.equal(slots[0]!.hidden, true, "主控槽保持原状");
  });

  it("「暂停」浮层用 Toggle Switch 渲染 5 项，互斥联动与持久化保持原语义", () => {
    pauseStorage.clear();
    const { view, root } = makeView();
    assert.deepEqual(view.pauseOptionsPayload(), {
      everyStep: false,
      beforeGm: false,
      afterGm: false,
      afterProse: false,
    });

    const trackFor = (label: string): FakeEl => {
      const button = walk(root).find((n) => n.tag === "button" && n.getAttribute("aria-label") === label);
      assert.ok(button, `未找到开关「${label}」`);
      return button!;
    };
    assert.ok(trackFor("自动继续"), "自动继续以开关呈现");

    trackFor("每步暂停").onclick!();
    assert.deepEqual(view.pauseOptionsPayload(), {
      everyStep: true,
      beforeGm: false,
      afterGm: false,
      afterProse: false,
    });
    assert.equal(JSON.parse(pauseStorage.get("ofair-pause-options")!).everyStep, true, "持久化到本地存储");
    assert.ok(findButton(root, "暂停").classList.contains("is-active"), "非自动继续时暂停入口高亮");

    // 自动继续 ⟷ 每步暂停互斥
    trackFor("自动继续").onclick!();
    assert.deepEqual(view.pauseOptionsPayload(), {
      everyStep: false,
      beforeGm: false,
      afterGm: false,
      afterProse: false,
    });
    assert.equal(findButton(root, "暂停").classList.contains("is-active"), false);

    // 三个细粒度暂停位可组合，并自动取消自动继续
    trackFor("GM 裁决前").onclick!();
    trackFor("正文渲染后").onclick!();
    assert.deepEqual(view.pauseOptionsPayload(), {
      everyStep: false,
      beforeGm: true,
      afterGm: false,
      afterProse: true,
    });
  });
});

// ---------------------------------------------------------------------------
// 输入框点击上弹扩展大框：标题/说明/字数、实时写回、Enter 语义、切换、收回
// ---------------------------------------------------------------------------

describe("输入框点击上弹扩展大框", () => {
  const DIALOGUE = "说出的话…";
  const ACTION = "做的事…";
  const INNER = "内心想法与意图（必填）";
  const GOD = "对世界/剧情的直接指令…";

  it("点击「台词」输入框 → 大框展开：标题/说明/placeholder/字数/下方高亮/焦点", () => {
    const { view, root } = makeView();
    const initial = expandPanel(root);
    assert.equal(initial.classList.contains("is-open"), false, "默认收起");
    assert.equal(initial.getAttribute("aria-hidden"), "true");
    assert.notEqual(initial.hidden, true, "收起态不靠 hidden 移出（收回过渡要能播完）");
    assert.equal(root.classList.contains("has-expanded-input"), false);

    const dialogue = lowerInput(root, DIALOGUE);
    dialogue.value = "你好";
    dialogue.oninput!();
    dialogue.onclick!();

    const panel = expandPanel(root);
    assert.ok(panel.classList.contains("is-open"), "点输入块弹出大框");
    assert.equal(panel.getAttribute("aria-hidden"), "false");
    assert.notEqual(panel.hidden, true, "展开态同样不用 hidden 控制");
    assert.ok(root.classList.contains("has-expanded-input"), "根节点同步展开态");
    assert.equal(root.children[0], panel, "大框位于卡片最顶部");
    assert.equal(findByClass(root, "composer-expand-title").textContent, "台词");
    assert.equal(findByClass(root, "composer-expand-note").textContent, "可空");
    assert.equal(findByClass(root, "composer-expand-hint").textContent, "Enter 换行 · Ctrl+Enter 发送");
    assert.equal(expandTextarea(root).placeholder, DIALOGUE);
    assert.equal(expandTextarea(root).value, "你好");
    assert.equal(expandCount(root), "2 字");
    assert.ok(blockWrapOf(root, DIALOGUE).classList.contains("is-expanding"), "下方块高亮");
    assert.ok(!blockWrapOf(root, ACTION).classList.contains("is-expanding"));
    assert.equal(expandTextarea(root).focused, true, "自动聚焦大框");
    assert.equal(view.getExpandedField(), "dialogue");

    // 下方输入直接收到输入时同步回大框与字数
    dialogue.value = "改一下";
    dialogue.oninput!();
    assert.equal(expandTextarea(root).value, "改一下");
    assert.equal(expandCount(root), "3 字");
  });

  it("大框输入多行文本实时写回台词、刷新字数并触发 onInputChange；buildPayload 完整", () => {
    let changes = 0;
    const { view, root } = makeView(defaultState(), [], {
      onInputChange: () => {
        changes += 1;
      },
    });
    lowerInput(root, DIALOGUE).onclick!();
    const textarea = expandTextarea(root);
    textarea.value = "第一行\n第二行";
    textarea.oninput!();

    assert.equal(lowerInput(root, DIALOGUE).value, "第一行\n第二行", "实时写回下方输入");
    assert.equal(expandCount(root), "6 字", "字数不计换行");
    assert.equal(changes, 1, "输入变化触发 onInputChange");

    lowerInput(root, INNER).value = "观察四周";
    const pkg = JSON.parse(view.buildPayload()!) as { dialogue: string; inner: string };
    assert.equal(pkg.dialogue, "第一行\n第二行", "换行原样进包");
    assert.equal(pkg.inner, "观察四周");
  });

  it("大框内普通 Enter 只换行不发送；Ctrl+Enter / Meta+Enter 才发送", () => {
    let sends = 0;
    const { view, root } = makeView(defaultState(), [], {
      onEnter: () => {
        sends += 1;
      },
    });
    lowerInput(root, DIALOGUE).onclick!();
    const textarea = expandTextarea(root);
    textarea.value = "第一行";
    textarea.oninput!();

    const plain = pressInExpand(root, "Enter").flags;
    assert.equal(sends, 0, "普通 Enter 绝不触发 onEnter");
    assert.equal(plain.prevented, false, "不阻止浏览器默认换行");
    assert.equal(plain.stopped, false);

    const ctrl = pressInExpand(root, "Enter", { ctrlKey: true }).flags;
    assert.equal(sends, 1);
    assert.equal(ctrl.prevented, true, "Ctrl+Enter 阻止换行");
    assert.equal(ctrl.stopped, true);

    const meta = pressInExpand(root, "Enter", { metaKey: true }).flags;
    assert.equal(sends, 2, "Meta+Enter 等效");
    assert.equal(meta.prevented, true);

    const other = pressInExpand(root, "a").flags;
    assert.equal(sends, 2);
    assert.equal(other.prevented, false);
    assert.equal(view.getExpandedField(), "dialogue", "未收回（发送成功才由 clearAfterSend 收回）");
  });

  it("展开中点击「内心」输入框 → 不关闭大框，直接切换标题/内容/高亮与焦点", () => {
    const { view, root } = makeView();
    const dialogue = lowerInput(root, DIALOGUE);
    dialogue.value = "你好";
    dialogue.oninput!();
    dialogue.onclick!();

    const inner = lowerInput(root, INNER);
    inner.value = "想打个招呼";
    inner.oninput!();
    inner.onclick!();

    const panel = expandPanel(root);
    assert.ok(panel.classList.contains("is-open"), "切换字段不关闭大框");
    assert.equal(panel.getAttribute("aria-hidden"), "false");
    assert.notEqual(panel.hidden, true, "切换过程同样不隐藏大框");
    assert.equal(panel.dataset.field, "inner", "面板切换目标同步");
    assert.equal(view.getExpandedField(), "inner");
    assert.equal(findByClass(root, "composer-expand-title").textContent, "内心（含意图）");
    assert.equal(findByClass(root, "composer-expand-note").textContent, "GM 可见 · 必填");
    assert.equal(expandTextarea(root).placeholder, INNER);
    assert.equal(expandTextarea(root).value, "想打个招呼");
    assert.equal(expandCount(root), "5 字");
    assert.ok(blockWrapOf(root, INNER).classList.contains("is-expanding"));
    assert.ok(!blockWrapOf(root, DIALOGUE).classList.contains("is-expanding"), "旧块高亮移除");
    assert.equal(expandTextarea(root).focused, true);

    // 切走前大框里的编辑落回原字段；切回台词时载入台词自己的内容
    const textarea = expandTextarea(root);
    textarea.value = "换个说法";
    textarea.oninput!();
    assert.equal(inner.value, "换个说法");
    dialogue.onclick!();
    assert.equal(view.getExpandedField(), "dialogue");
    assert.equal(expandTextarea(root).value, "你好");
    assert.ok(blockWrapOf(root, DIALOGUE).classList.contains("is-expanding"));
  });

  it("右下角收回按钮与 Escape 收起大框，焦点回原下方输入框", () => {
    const { view, root } = makeView();
    const dialogue = lowerInput(root, DIALOGUE);
    dialogue.onclick!();
    dialogue.focused = false; // 焦点已在大框

    const collapse = findByClass(root, "composer-expand-collapse");
    assert.equal(collapse.title, "收回大输入框");
    assert.equal(collapse.getAttribute("aria-label"), "收回大输入框");
    assert.ok(walk(collapse).some((n) => n.getAttribute("data-icon") === "arrow-down"), "内含 arrow-down 图标");
    collapse.onclick!();

    const closed = expandPanel(root);
    assert.equal(closed.classList.contains("is-open"), false);
    assert.equal(closed.getAttribute("aria-hidden"), "true");
    assert.notEqual(closed.hidden, true, "收回只摘 is-open，不靠 hidden 掐断过渡");
    assert.equal(root.classList.contains("has-expanded-input"), false);
    assert.equal(view.getExpandedField(), null);
    assert.equal(blockWrapOf(root, DIALOGUE).classList.contains("is-expanding"), false);
    assert.equal(dialogue.focused, true, "焦点回到原触发的下方输入框");
    assert.equal(expandTextarea(root).value, "");

    // Escape 同样收起，且阻止冒泡
    dialogue.onclick!();
    assert.equal(view.getExpandedField(), "dialogue");
    const esc = pressInExpand(root, "Escape").flags;
    assert.equal(esc.prevented, true);
    assert.equal(esc.stopped, true);
    assert.equal(view.getExpandedField(), null);
    assert.equal(expandPanel(root).classList.contains("is-open"), false);
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "true");
  });

  it("收回后大框仍在布局中、可再次展开：is-open 与 aria-hidden 双向切换", () => {
    const { view, root } = makeView();
    const panel = expandPanel(root);
    const dialogue = lowerInput(root, DIALOGUE);

    assert.equal(panel.getAttribute("aria-hidden"), "true");
    assert.notEqual(panel.hidden, true, "初始就留在布局里");

    dialogue.onclick!();
    assert.ok(panel.classList.contains("is-open"));
    assert.equal(panel.getAttribute("aria-hidden"), "false");
    assert.equal(panel.dataset.field, "dialogue");

    view.collapseExpand();
    assert.equal(panel.classList.contains("is-open"), false);
    assert.equal(panel.getAttribute("aria-hidden"), "true");
    assert.notEqual(panel.hidden, true, "收回不移出文档流，过渡可以播完");
    assert.equal(panel.dataset.field, undefined, "收起后清掉面板目标");

    dialogue.onclick!();
    assert.ok(panel.classList.contains("is-open"), "重新展开复用同一节点");
    assert.equal(panel.getAttribute("aria-hidden"), "false");
    assert.equal(root.children[0], panel, "节点位置不变");
  });

  it("clearAfterSend / resetTransient / 切模式 自动收回大框", () => {
    const { view, root } = makeView();
    const dialogue = lowerInput(root, DIALOGUE);

    dialogue.onclick!();
    view.clearAfterSend();
    assert.equal(view.getExpandedField(), null, "发送后收回");
    assert.equal(expandPanel(root).classList.contains("is-open"), false);
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "true");
    assert.notEqual(expandPanel(root).hidden, true);

    dialogue.onclick!();
    view.resetTransient();
    assert.equal(view.getExpandedField(), null, "会话重置收回");

    dialogue.onclick!();
    findButton(root, "上帝").onclick!();
    assert.equal(view.getMode(), "god");
    assert.equal(view.getExpandedField(), null, "主控 → 上帝收回");
    assert.equal(expandPanel(root).classList.contains("is-open"), false);
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "true");

    lowerInput(root, GOD).onclick!();
    assert.equal(view.getExpandedField(), "god");
    findButton(root, "主控").onclick!();
    assert.equal(view.getExpandedField(), null, "上帝 → 主控收回");
  });

  it("上帝模式点击上帝指令框同样上弹；Ctrl+Enter 触发 onDirective 并收回", () => {
    const directives: { mode: string; text: string; key: string }[] = [];
    const { view, root } = makeView(defaultState(), [], {
      onDirective: (mode, text, key) => {
        directives.push({ mode, text, key });
      },
    });
    findButton(root, "上帝").onclick!();
    const god = lowerInput(root, GOD);
    god.value = "让天降暴雨";
    god.oninput!();
    god.onclick!();

    assert.equal(view.getExpandedField(), "god");
    assert.equal(findByClass(root, "composer-expand-title").textContent, "上帝指令");
    assert.equal(findByClass(root, "composer-expand-note").textContent, "仅 GM 可见");
    assert.equal(expandTextarea(root).value, "让天降暴雨");
    assert.equal(expandCount(root), "5 字");
    assert.ok(blockWrapOf(root, GOD).classList.contains("is-expanding"));

    pressInExpand(root, "Enter");
    assert.equal(directives.length, 0, "普通 Enter 不下发指令");

    pressInExpand(root, "Enter", { ctrlKey: true });
    assert.deepEqual(directives, [{ mode: "god", text: "让天降暴雨", key: "god" }]);
    assert.equal(view.getExpandedField(), null, "下发后收回大框");

    // 空文本的 Ctrl+Enter 不下发也不收回
    god.value = "   ";
    god.oninput!();
    god.onclick!();
    pressInExpand(root, "Enter", { ctrlKey: true });
    assert.equal(directives.length, 1);
    assert.equal(view.getExpandedField(), "god");
  });

  it("expandField / collapseExpand 公开方法；禁用态与未知字段不展开", () => {
    const { view, root } = makeView();
    assert.equal(view.getExpandedField(), null);
    assert.equal(view.expandField("action"), true);
    assert.equal(view.getExpandedField(), "action");
    assert.equal(findByClass(root, "composer-expand-title").textContent, "行动");
    assert.equal(expandTextarea(root).placeholder, ACTION);

    view.collapseExpand();
    assert.equal(view.getExpandedField(), null);
    assert.equal(expandPanel(root).classList.contains("is-open"), false);
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "true");
    assert.notEqual(expandPanel(root).hidden, true);
    assert.equal(view.expandField("nope"), false, "未知字段不展开");
    assert.equal(expandPanel(root).classList.contains("is-open"), false);

    // 禁用（流式在途 / 非玩家位）时点击与 expandField 都不弹
    view.setEnabled(false);
    lowerInput(root, DIALOGUE).onclick!();
    assert.equal(expandPanel(root).classList.contains("is-open"), false);
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "true");
    assert.equal(view.expandField("dialogue"), false);

    // 解禁后恢复可展开
    view.setEnabled(true);
    assert.equal(view.expandField("dialogue"), true);
    assert.ok(expandPanel(root).classList.contains("is-open"));
    assert.equal(expandPanel(root).getAttribute("aria-hidden"), "false");
  });
});
