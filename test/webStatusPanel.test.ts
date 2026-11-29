/**
 * web/views/status-panel.js 单元测试（unit 层：零 IO）：
 * 视角工具条（默认拟真、无玩家置灰并强制全知）、denied 模糊条点击揭示、切全知解除模糊、
 * 重渲增删末端、树滚动位置保持（同一树节点）/换 runId 回顶与清揭示、折叠状态记忆、
 * 无会话占位、只读（不暴露命令端口）、视角偏好持久化。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStatusMode, createStatusPanel, openStatusTemplateEditor } from "../web/views/status-panel.js";
import type { StatusModeStorage } from "../web/views/status-panel.js";
import type { StatusTemplate } from "../web/views/status-model.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖状态面板用到的 DOM 面：classList/open/scrollTop/style）
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private read(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  private write(tokens: Set<string>): void {
    this.node.className = [...tokens].join(" ");
  }
  add(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.add(token);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.delete(token);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.read().has(token);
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
  className = "";
  hidden = false;
  disabled = false;
  open = false;
  title = "";
  scrollTop = 0;
  value = "";
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: ((e?: any) => unknown) | null = null;
  private text = "";
  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }
  // DOM 语义：读 = 自身文本 + 子孙文本聚合；写 = 清空子节点
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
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
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function findByText(root: FakeEl, tag: string, text: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === tag && n.textContent === text);
  assert.ok(hit, `未找到 <${tag}>「${text}」`);
  return hit;
}

function hasClass(node: FakeEl, token: string): boolean {
  return node.classList.contains(token);
}

/** key 卡片（status-key 文本命中后取父卡片）。 */
function cardOfKey(root: FakeEl, key: string): FakeEl {
  const keyNode = walk(root).find((n) => hasClass(n, "status-key") && n.textContent === key);
  assert.ok(keyNode, `未找到卡片键「${key}」`);
  assert.ok(keyNode.parent, "卡片键没有父节点");
  return keyNode.parent;
}

/** 按 summary 文本取 details 菜单。 */
function menuOfLabel(root: FakeEl, label: string): FakeEl {
  const summary = walk(root).find((n) => n.tag === "summary" && n.textContent === label);
  assert.ok(summary, `未找到菜单「${label}」`);
  assert.ok(summary.parent, "summary 没有父节点");
  return summary.parent;
}

/** 内容树（工具条之后的第二个子节点）。 */
function treeOf(panel: ReturnType<typeof createStatusPanel>): FakeEl {
  return panel.root.children[1]!;
}

const shell = (value: unknown) => ({ value, tags: [] });

function memoryStorage(): StatusModeStorage & { has(key: string): boolean } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    has: (key: string) => map.has(key),
  };
}

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    runId: "000001",
    world: { hp: shell(10), time: { h: shell(9) } },
    characters: { C1001: { name: shell("甲"), group: shell(1), timer: shell(90) } },
    events: [],
    status: { playerCid: "C1001", denied: ["world.hp"] },
    ...overrides,
  };
}

function makePanel(state: any, extras: {
  getTemplate?: () => StatusTemplate | null;
  onEditTemplate?: () => void;
  zone?: string;
} = {}) {
  const storage = memoryStorage();
  const mode = createStatusMode({ storage });
  const panel = createStatusPanel({
    el: fakeEl,
    getState: () => state,
    mode,
    ...(extras.getTemplate !== undefined ? { getTemplate: extras.getTemplate } : {}),
    ...(extras.onEditTemplate !== undefined ? { onEditTemplate: extras.onEditTemplate } : {}),
    ...(extras.zone !== undefined ? { zone: extras.zone } : {}),
  });
  return { panel, mode, storage };
}

describe("状态面板：视角工具条", () => {
  it("默认拟真；有玩家时拟真可点、提示隐藏", () => {
    const { panel } = makePanel(makeState());
    const realistic = findByText(panel.root, "button", "拟真");
    const omniscient = findByText(panel.root, "button", "全知");
    assert.equal(hasClass(realistic, "active"), true);
    assert.equal(hasClass(omniscient, "active"), false);
    assert.equal(realistic.disabled, false);
    const hint = walk(panel.root).find((n) => hasClass(n, "status-hint"));
    assert.ok(hint, "工具条应有提示节点");
    assert.equal(hint.hidden, true);
  });

  it("无玩家角色：拟真 disabled、强制全知、显示提示", () => {
    const { panel } = makePanel(makeState({ status: null }));
    const realistic = findByText(panel.root, "button", "拟真");
    const omniscient = findByText(panel.root, "button", "全知");
    assert.equal(realistic.disabled, true);
    assert.equal(hasClass(realistic, "active"), false);
    assert.equal(hasClass(omniscient, "active"), true);
    const hint = walk(panel.root).find((n) => hasClass(n, "status-hint"));
    assert.ok(hint);
    assert.equal(hint.hidden, false);
    assert.equal(hint.textContent, "无玩家角色，拟真不可用");
  });

  it("bottom zone 不渲染工具条，根节点只有内容树", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    const panel = createStatusPanel({ el: fakeEl, getState: () => makeState(), mode, zone: "bottom" });
    assert.equal(panel.root.children.length, 1);
    assert.equal(panel.root.children[0]!.className, "status-tree");
  });
});

describe("状态面板：denied 模糊与视角切换", () => {
  it("denied 卡片带 status-denied；点击揭示/再点收起", () => {
    const { panel } = makePanel(makeState());
    const card = cardOfKey(panel.root, "hp");
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), false);

    card.onclick!();
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), true);

    card.onclick!();
    assert.equal(hasClass(card, "status-revealed"), false);
  });

  it("非 denied 卡片不带点击揭示", () => {
    const { panel } = makePanel(makeState());
    const card = cardOfKey(panel.root, "h");
    assert.equal(hasClass(card, "status-denied"), false);
    assert.equal(card.onclick, null);
  });

  it("切全知后重渲：同一路径卡片不再 denied；切回拟真恢复模糊", () => {
    const { panel, mode } = makePanel(makeState());
    findByText(panel.root, "button", "全知").onclick!();
    assert.equal(mode.get(), "omniscient");
    assert.equal(hasClass(findByText(panel.root, "button", "全知"), "active"), true);
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), false);

    findByText(panel.root, "button", "拟真").onclick!();
    assert.equal(mode.get(), "realistic");
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), true);
  });
});

describe("状态面板：重渲与树状态", () => {
  it("render() 后新增末端出现、删除末端消失", () => {
    const state = makeState();
    const { panel } = makePanel(state);
    assert.equal(
      walk(panel.root).some((n) => n.textContent === "紧张"),
      false,
    );
    (state.world as Record<string, unknown>).mood = shell("紧张");
    panel.render();
    assert.ok(walk(panel.root).some((n) => n.textContent === "紧张"));
    delete (state.world as Record<string, unknown>).mood;
    panel.render();
    assert.equal(
      walk(panel.root).some((n) => n.textContent === "紧张"),
      false,
    );
  });

  it("重渲保持 tree.scrollTop（树节点同一实例）；换 runId 回顶并清揭示记忆", () => {
    const state = makeState();
    const { panel } = makePanel(state);
    const tree = treeOf(panel);
    tree.scrollTop = 42;

    cardOfKey(panel.root, "hp").onclick!();
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), true);

    (state.world as Record<string, unknown>).mood = shell("紧张");
    panel.render();
    assert.equal(treeOf(panel), tree, "树节点保持同一实例");
    assert.equal(tree.scrollTop, 42);
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), true, "同 run 保持揭示");

    state.runId = "000002";
    panel.render();
    assert.equal(tree.scrollTop, 0, "换 run 回顶");
    assert.equal(
      hasClass(cardOfKey(panel.root, "hp"), "status-revealed"),
      false,
      "换 run 清揭示记忆",
    );
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-denied"), true);
  });

  it("根默认展开、嵌套默认收起；用户折叠/展开状态重渲保持", () => {
    const { panel } = makePanel(makeState());
    const world = menuOfLabel(panel.root, "世界");
    const time = menuOfLabel(panel.root, "time");
    assert.equal(world.open, true);
    assert.equal(time.open, false);

    // 展开嵌套 time，折叠根 world
    findByText(panel.root, "summary", "time").onclick!();
    assert.equal(menuOfLabel(panel.root, "time").open, true);
    findByText(panel.root, "summary", "世界").onclick!();
    assert.equal(menuOfLabel(panel.root, "世界").open, false);

    panel.render();
    assert.equal(menuOfLabel(panel.root, "time").open, true, "嵌套展开记忆");
    assert.equal(menuOfLabel(panel.root, "世界").open, false, "根折叠记忆");
  });

  it("无会话 runId=null → 占位；store 就绪后 render 出树", () => {
    const state: any = { runId: null, world: null, characters: {}, status: null, events: [] };
    const { panel } = makePanel(state);
    assert.match(treeOf(panel).textContent, /数据未到/);

    state.runId = "000003";
    state.world = { hp: shell(10) };
    state.status = { playerCid: null, denied: [] };
    panel.render();
    assert.equal(
      treeOf(panel).textContent.includes("数据未到"),
      false,
    );
    assert.ok(walk(panel.root).some((n) => n.textContent === "世界"));
  });
});

describe("状态面板：只读与视角偏好持久化", () => {
  it("不暴露命令端口", () => {
    const { panel } = makePanel(makeState());
    for (const key of ["send", "sendCommand", "sendCmd", "command", "snapshot", "socket"]) {
      assert.equal(key in panel, false, `面板不应暴露 ${key}`);
    }
  });

  it("视角偏好写 localStorage（key = ofair.statusMode），新实例读取；非法值忽略", () => {
    const storage = memoryStorage();
    const mode = createStatusMode({ storage });
    assert.equal(mode.get(), "realistic");
    mode.set("omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
    assert.equal(createStatusMode({ storage }).get(), "omniscient");

    mode.set("bogus");
    assert.equal(mode.get(), "omniscient");
    assert.equal(storage.getItem("ofair.statusMode"), "omniscient");
  });

  it("subscribe 退订后不再被通知", () => {
    const mode = createStatusMode({ storage: memoryStorage() });
    let calls = 0;
    const unsubscribe = mode.subscribe(() => {
      calls += 1;
    });
    mode.set("omniscient");
    assert.equal(calls, 1);
    unsubscribe();
    mode.set("realistic");
    assert.equal(calls, 1);
  });
});

// ---------------------------------------------------------------------------
// 模板区：statusbar.json 部件渲染、底部区、进度、denied 揭示、编辑器
// ---------------------------------------------------------------------------

describe("状态面板：模板区渲染", () => {
  it("side 有模板部件：渲染部件、隐藏并清空兜底树", () => {
    const tpl: StatusTemplate = { zones: { side: [{ part: "text", text: "模板文本" }], bottom: [] } };
    const { panel } = makePanel(makeState(), { getTemplate: () => tpl });
    assert.ok(walk(panel.root).some((node) => node.tag === "p" && node.textContent === "模板文本"));
    assert.equal(treeOf(panel).style.display, "none");
    assert.equal(treeOf(panel).textContent.includes("世界"), false, "兜底树不再显示");
    assert.equal(panel.root.children.length, 3, "工具条 + 兜底树 + 部件容器");
  });

  it("side 空模板：回退现有兜底树（世界根可见）", () => {
    const { panel } = makePanel(makeState(), {
      getTemplate: () => ({ zones: { side: [], bottom: [] } }),
    });
    assert.equal(treeOf(panel).style.display, "");
    assert.ok(walk(panel.root).some((node) => node.textContent === "世界"));
    assert.equal(panel.root.children.length, 2, "空模板不创建部件容器");
  });

  it("bottom 有部件：只显示部件；空部件：整区隐藏", () => {
    const filled = makePanel(makeState(), {
      zone: "bottom",
      getTemplate: () => ({ zones: { side: [], bottom: [{ part: "text", text: "底部文本" }] } }),
    });
    assert.equal(filled.panel.root.style.display, "");
    assert.ok(walk(filled.panel.root).some((node) => node.tag === "p" && node.textContent === "底部文本"));
    assert.equal(filled.panel.root.children[0]!.style.display, "none", "底部不显示兜底树");

    const empty = makePanel(makeState(), {
      zone: "bottom",
      getTemplate: () => ({ zones: { side: [], bottom: [] } }),
    });
    assert.equal(empty.panel.root.style.display, "none");
  });

  it("模板部件全部被 condition 过滤：side 显示空提示、bottom 隐藏", () => {
    const state = makeState();
    (state.world as any).flag = shell(false);
    const side = makePanel(state, {
      getTemplate: () => ({ zones: { side: [{ part: "text", text: "隐藏", condition: "world.flag" }] } }),
    });
    assert.ok(walk(side.panel.root).some((node) => node.textContent === "（模板未产生可见部件）"));
    assert.equal(treeOf(side.panel).style.display, "none");

    const bottom = makePanel(state, {
      zone: "bottom",
      getTemplate: () => ({ zones: { bottom: [{ part: "text", text: "隐藏", condition: "world.flag" }] } }),
    });
    assert.equal(bottom.panel.root.style.display, "none");
  });

  it("progress：宽度按 min/max 计算并钳在 0-100", () => {
    const state = makeState();
    const world = state.world as Record<string, any>;
    world.hp = shell(150);
    const { panel } = makePanel(state, {
      getTemplate: () => ({ zones: { side: [{ part: "progress", bind: "world.hp" }] } }),
    });
    const width = () => {
      const fill = walk(panel.root).find((node) => hasClass(node, "status-progress-fill"));
      assert.ok(fill, "未找到进度条填充");
      return fill!.style.width;
    };
    assert.equal(width(), "100%", "超过 max 钳到 100%");
    world.hp = shell(-20);
    panel.render();
    assert.equal(width(), "0%", "低于 min 钳到 0%");

    world.hp = shell(35);
    const ranged = makePanel(state, {
      getTemplate: () => ({
        zones: { side: [{ part: "progress", bind: "world.hp", min: 10, max: 60 }] },
      }),
    });
    ranged.panel.render();
    const fill = walk(ranged.panel.root).find((node) => hasClass(node, "status-progress-fill"));
    assert.equal(fill!.style.width, "50%", "(35-10)/(60-10)");
  });

  it("模板 denied 部件带 status-denied，点击揭示且重渲保留（同一 revealed Set）", () => {
    const { panel } = makePanel(makeState(), {
      getTemplate: () => ({ zones: { side: [{ part: "card", bind: "world.hp" }] } }),
    });
    const card = cardOfKey(panel.root, "hp");
    assert.equal(hasClass(card, "status-denied"), true);
    assert.equal(hasClass(card, "status-revealed"), false);

    card.onclick!();
    assert.equal(hasClass(card, "status-revealed"), true);
    panel.render();
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), true, "同 run 重渲保留揭示");

    cardOfKey(panel.root, "hp").onclick!();
    assert.equal(hasClass(cardOfKey(panel.root, "hp"), "status-revealed"), false);
  });

  it("「模板」按钮仅在注入 onEditTemplate 时出现并触发回调", () => {
    let calls = 0;
    const { panel } = makePanel(makeState(), {
      onEditTemplate: () => {
        calls += 1;
      },
    });
    const button = findByText(panel.root, "button", "模板");
    button.onclick!();
    assert.equal(calls, 1);

    const plain = makePanel(makeState());
    assert.equal(
      walk(plain.panel.root).some((node) => node.tag === "button" && node.textContent === "模板"),
      false,
    );

    // 无会话：按钮存在但禁点（避免从游玩页误写世界包基线）
    const noSession = makePanel({ ...makeState(), runId: null }, { onEditTemplate: () => {} });
    assert.equal(findByText(noSession.panel.root, "button", "模板").disabled, true);
  });
});

describe("状态栏模板编辑器", () => {
  it("本地 JSON 解析失败：错误行提示且不发请求", () => {
    let calls = 0;
    const overlay = openStatusTemplateEditor({
      el: fakeEl,
      api: async () => {
        calls += 1;
        return { zones: {} };
      },
      getTemplate: () => null,
      mountModal: () => {},
    });
    const textarea = walk(overlay).find((node) => node.tag === "textarea");
    assert.ok(textarea, "编辑器应有 textarea");
    textarea!.value = "{not json";
    findByText(overlay, "button", "保存").onclick!();
    assert.equal(calls, 0);
    const error = walk(overlay).find((node) => hasClass(node, "line-error"));
    assert.ok(error, "编辑器应有错误行");
    assert.match(error!.textContent, /JSON 解析失败/);
  });

  it("保存成功：PUT {zones} → onSaved(data.zones) 并关闭", async () => {
    const requests: Array<{ path: string; method?: string | undefined; body?: unknown }> = [];
    let saved: unknown = null;
    let closed = 0;
    const overlay = openStatusTemplateEditor({
      el: fakeEl,
      api: async (path, method, body) => {
        requests.push({ path, method, body });
        return { zones: { side: [{ part: "text", text: "新" }], bottom: [] } };
      },
      getTemplate: () => null,
      mountModal: () => {},
      trackModal: () => () => {
        closed += 1;
      },
      onSaved: (zones) => {
        saved = zones;
      },
    });
    const textarea = walk(overlay).find((node) => node.tag === "textarea");
    assert.ok(textarea);
    textarea!.value = JSON.stringify({ zones: { side: [{ part: "text", text: "新" }], bottom: [] } });
    await findByText(overlay, "button", "保存").onclick!();
    assert.deepEqual(requests[0], {
      path: "/api/statusbar",
      method: "PUT",
      body: { zones: { side: [{ part: "text", text: "新" }], bottom: [] } },
    });
    assert.deepEqual(saved, { side: [{ part: "text", text: "新" }], bottom: [] });
    assert.equal(closed, 1);
  });
});
