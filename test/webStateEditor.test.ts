/**
 * web/views/state-editor.js 单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩（textContent/appendChild/append/isConnected/remove 级别）
 * 覆盖 modal 生命周期断言：
 * - 「变量 / 事件」两标签页：默认变量页（事件区 display:none），切换互显互隐；
 * - 打开捕获 {runId, baseRevision}，保存 PUT 携带 baseRevision，成功后**不关窗**——
 *   行内提示「已保存」+ baseRevision 用应答新 revision 推进（下一次保存带新闸值）；
 * - 变量区为树状状态编辑器（var-tree-model 工作副本）：无编辑时保存载荷与打开时 store 数据一致；
 * - 打开后切 run → 保存被拒（不写当前会话），编辑器内提示；
 * - 409 REVISION_CONFLICT → 编辑器内提示「状态已变化，请刷新」，不静默覆盖、不退出；
 * - 事件 JSON 解析失败 → 编辑器内报错，不发请求；
 * - 无会话 → notifyError，不挂 modal；
 * - trackModal 注册 → 模拟 runId 变化统一关闭（isConnected 变 false）；
 * - 取消确认：有未保存修改先 confirm（拒 = 不关；确认 = 关），无修改直接关不 confirm；
 *   保存成功清脏 → 取消直接关；
 * - 仅程序字段：program 字段不渲染输入、带「仅程序」徽记；自由字段照常可编且写值进保存
 *   载荷；
 * - 滚动保持：整树重渲（折叠切换/增删）复用树区滚动容器并还原 scrollTop，换作用域回顶。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openStateEditor, type StateEditorState } from "../web/views/state-editor.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖 state-editor 与 var-tree-editor 用到的 DOM 面）
// ---------------------------------------------------------------------------

class FakeEl {
  readonly tag: string;
  className = "";
  private text = "";
  value = "";
  type = "";
  checked = false;
  min: string | number = "";
  max: string | number = "";
  title = "";
  placeholder = "";
  disabled = false;
  isConnected = false;
  id = "";
  scrollTop = 0;
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  onclick: ((e?: unknown) => unknown) | null = null;
  onchange: (() => unknown) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  /** 与 DOM 同语义：赋值清空子节点（var-tree-editor 整树重渲 = root.textContent = ""）。 */
  get textContent(): string {
    return this.text;
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]): void {
    this.children.push(...cs);
  }
  setAttribute(_name: string, _value: string): void {}
  remove(): void {
    this.isConnected = false;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 深度遍历（含根）。 */
function walk(node: FakeEl): FakeEl[] {
  return [node, ...node.children.flatMap(walk)];
}

function findByText(root: FakeEl, tag: string, text: string): FakeEl {
  const hit = walk(root).find((n) => n.tag === tag && n.textContent === text);
  assert.ok(hit, `未找到 <${tag}>「${text}」`);
  return hit;
}

function findByClass(root: FakeEl, cls: string): FakeEl {
  const hit = walk(root).find((n) => n.className === cls);
  assert.ok(hit, `未找到 class=${cls}`);
  return hit;
}

/** 变量树行（.vte-row 内 .vte-key 文本 = key）。 */
function rowByKey(root: FakeEl, key: string): FakeEl {
  const hit = walk(root).find(
    (n) => n.className === "vte-row" && n.children.some((c) => c.className.split(" ").includes("vte-key") && c.textContent === key),
  );
  assert.ok(hit, `未找到变量行 ${key}`);
  return hit;
}

/** 行内第一个 input（只读行没有）。 */
function inputInRow(row: FakeEl): FakeEl | undefined {
  return walk(row).find((n) => n.tag === "input");
}

// ---------------------------------------------------------------------------
// 装配：fake el/api/store/trackModal/mountModal
// ---------------------------------------------------------------------------

interface PutCall {
  path: string;
  method: string;
  body: Record<string, unknown>;
}

/** 框架声明（GET /api/framework 载荷：原始 spec + 存在性/修改权策略表）。 */
const FRAMEWORK = {
  character: {
    cid: "string",
    name: "string",
    level: { children: { current: "number", upgraded: "number" } },
    timer: { valueType: "number", nullable: true },
    isPlayer: "boolean",
  },
  world: {},
  policies: {
    character: {
      cid: { presence: "required", write: "program" },
      isPlayer: { presence: "required", write: "program" },
      timer: { presence: "required", write: "program" },
      name: { presence: "required", write: "free" },
      level: { presence: "required", write: "free" },
      "level.current": { presence: "required", write: "free" },
      "level.upgraded": { presence: "required", write: "free" },
    },
    world: {},
  },
};

/** 角色实例树（wire = 单树；末端外壳 {value, tags}）。 */
function characterTree(name: string): Record<string, unknown> {
  const shell = (value: unknown) => ({ value, tags: [] });
  return {
    cid: shell("C1001"),
    name: shell(name),
    isPlayer: shell(false),
    level: { current: shell(1), upgraded: shell(0) },
    timer: shell(0),
  };
}

function harness(options: {
  runId: string | null;
  revision?: number;
  apiError?: Error & { code?: string };
  confirmResult?: boolean;
  /** 覆盖 sys 根变量模板（默认空声明树）；用于容器/数组渲染用例。 */
  varsTemplate?: unknown;
  /** 覆盖角色树夹具（默认 characterTree("甲")）。 */
  characters?: Record<string, unknown>;
  /** 覆盖世界树夹具（默认只有 hp）。 */
  world?: Record<string, unknown>;
  /** 覆盖框架声明载荷（默认 FRAMEWORK）。 */
  framework?: unknown;
}) {
  const state: StateEditorState = {
    runId: options.runId,
    revision: options.revision ?? 7,
    world: options.world ?? { hp: { value: 1, tags: [] } },
    characters: options.characters ?? { C1001: characterTree("甲") },
    events: [{ id: "e1", seq: 1 }],
  };
  const mounted: FakeEl[] = [];
  const closers = new Set<() => void>(); // 模拟 play.js 的会话 modal 注册表
  const puts: PutCall[] = [];
  const errors: string[] = [];
  const confirms: string[] = [];
  const deps = {
    el: fakeEl,
    api: async (path: string, method = "GET", body?: unknown): Promise<unknown> => {
      if (path === "/api/session/state/sys" && method === "GET") {
        // 结构信息取数（树编辑器只读对拍基准）
        return { varsTemplate: options.varsTemplate ?? { world: { children: {} }, character: { children: {} } }, varsTags: { world: {}, character: {} }, baseRevision: 7 };
      }
      if (path === "/api/framework" && method === "GET") {
        // 框架声明取数（框架字段声明 + 写权策略；Web 不持有本地镜像）
        return options.framework ?? FRAMEWORK;
      }
      puts.push({ path, method, body: body as Record<string, unknown> });
      if (options.apiError) throw options.apiError;
      return { note: "已保存，立即生效", revision: 8 }; // 应答附保存后新 revision
    },
    getState: () => state,
    trackModal: (overlay: FakeEl) => {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        closers.delete(close);
        overlay.remove();
      };
      closers.add(close);
      return close;
    },
    mountModal: (overlay: FakeEl) => {
      overlay.isConnected = true;
      mounted.push(overlay);
    },
    notifyError: (text: string) => {
      errors.push(text);
    },
    confirm: (msg: string) => {
      confirms.push(msg);
      return options.confirmResult ?? true;
    },
  };
  return { state, mounted, closers, puts, errors, confirms, deps };
}

describe("状态编辑器：打开捕获与保存语义", () => {
  it("「变量 / 事件」标签页：默认变量页，切换互显互隐", async () => {
    const h = harness({ runId: "000001" });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    const tabVars = findByText(overlay, "button", "变量");
    const tabEvents = findByText(overlay, "button", "事件");
    const sections = walk(overlay).filter((n) => n.className === "state-editor-section");
    assert.equal(sections.length, 2);
    const [varsSection, eventsSection] = sections;
    assert.equal(tabVars.className, "state-editor-tab active"); // 默认变量页
    assert.equal(eventsSection!.style.display, "none");
    assert.notEqual(varsSection!.style.display, "none");

    tabEvents.onclick!();
    assert.equal(tabEvents.className, "state-editor-tab active");
    assert.equal(tabVars.className, "state-editor-tab");
    assert.notEqual(eventsSection!.style.display, "none");
    assert.equal(varsSection!.style.display, "none");

    tabVars.onclick!();
    assert.notEqual(varsSection!.style.display, "none");
    assert.equal(eventsSection!.style.display, "none");
  });

  it("打开捕获 {runId, baseRevision}；保存 PUT 携带 baseRevision，成功后不关窗并推进闸值", async () => {
    const h = harness({ runId: "000001", revision: 7 });
    await openStateEditor(h.deps);
    assert.equal(h.mounted.length, 1);
    const overlay = h.mounted[0]!;
    assert.equal(overlay.isConnected, true);
    assert.equal(h.closers.size, 1); // 已注册进统一生命周期
    // 变量区 = 树状编辑器（无 textarea）；事件区 = 唯一 textarea，预填打开时事件数组
    const textareas = walk(overlay).filter((n) => n.tag === "textarea");
    assert.equal(textareas.length, 1);
    assert.deepEqual(JSON.parse(textareas[0]!.value), [{ id: "e1", seq: 1 }]);

    await findByText(overlay, "button", "保存").onclick!();
    assert.equal(h.puts.length, 1);
    assert.equal(h.puts[0]!.path, "/api/session/state");
    assert.equal(h.puts[0]!.method, "PUT");
    assert.equal(h.puts[0]!.body.baseRevision, 7); // 捕获的 baseRevision 上送
    assert.deepEqual(h.puts[0]!.body.world, { hp: { value: 1, tags: [] } }); // 无编辑 → 工作副本原样上送
    assert.deepEqual(h.puts[0]!.body.characters, { C1001: characterTree("甲") });
    // 保存成功不关窗：行内提示「已保存」、注册表仍持有、保存钮恢复可用
    assert.equal(overlay.isConnected, true);
    assert.equal(h.closers.size, 1);
    assert.equal(findByClass(overlay, "raw-ok").textContent, "已保存");
    assert.equal(findByText(overlay, "button", "保存").disabled, false);

    // baseRevision 用应答新 revision 推进：第二次保存带新闸值 8
    await findByText(overlay, "button", "保存").onclick!();
    assert.equal(h.puts.length, 2);
    assert.equal(h.puts[1]!.body.baseRevision, 8);
  });

  it("整树重渲保持树区滚动位（折叠切换不跳顶），换作用域回顶", async () => {
    const varsTemplate = {
      world: { children: {} },
      character: { children: { stats: { children: { HP: { children: { max: "number", current: "number" } } } } } },
    };
    const shell = (value: unknown) => ({ value, tags: [] });
    const h = harness({
      runId: "000001",
      varsTemplate,
      characters: { C1001: { ...characterTree("甲"), stats: { HP: { max: shell(10), current: shell(10) } } } },
    });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    selectCharScope(overlay, "C1001");
    const treeBox = findByClass(overlay, "vte-tree");
    treeBox.scrollTop = 123;

    // 容器折叠箭头：滚动容器节点被复用，滚动位还原（不跳顶）
    const fold = walk(rowByKey(overlay, "HP")).find((n) => n.className === "vte-fold");
    assert.ok(fold, "未找到容器折叠箭头");
    fold.onclick!();
    assert.equal(findByClass(overlay, "vte-tree"), treeBox); // 同一滚动容器节点
    assert.equal(treeBox.scrollTop, 123);

    // 区块折叠箭头同理
    treeBox.scrollTop = 200;
    const secFold = findByClass(overlay, "vte-sec-head").children[0]!;
    assert.equal(secFold.className, "vte-fold");
    secFold.onclick!();
    assert.equal(treeBox.scrollTop, 200);

    // 换作用域 = 换一棵树：回顶
    const scopeSelect = findByClass(overlay, "vte-scope");
    scopeSelect.value = "world";
    scopeSelect.onchange!();
    assert.equal(treeBox.scrollTop, 0);
  });

  it("取消确认：有未保存修改先 confirm（拒不关/确认才关）；无修改直接关不 confirm", async () => {
    // 无修改 → 直接关闭，不弹确认
    const clean = harness({ runId: "000001" });
    await openStateEditor(clean.deps);
    findByText(clean.mounted[0]!, "button", "取消").onclick!();
    assert.equal(clean.confirms.length, 0);
    assert.equal(clean.mounted[0]!.isConnected, false);

    // 有修改（事件区编辑置脏）+ 用户拒绝 → 不关
    const deny = harness({ runId: "000001", confirmResult: false });
    await openStateEditor(deny.deps);
    const overlay = deny.mounted[0]!;
    walk(overlay).filter((n) => n.tag === "textarea")[0]!.onchange!();
    findByText(overlay, "button", "取消").onclick!();
    assert.equal(deny.confirms.length, 1);
    assert.equal(overlay.isConnected, true);

    // 有修改 + 用户确认 → 关闭
    const ok = harness({ runId: "000001", confirmResult: true });
    await openStateEditor(ok.deps);
    const overlay2 = ok.mounted[0]!;
    walk(overlay2).filter((n) => n.tag === "textarea")[0]!.onchange!();
    findByText(overlay2, "button", "取消").onclick!();
    assert.equal(ok.confirms.length, 1);
    assert.equal(overlay2.isConnected, false);

    // 保存成功清脏 → 取消直接关，不再确认
    const saved = harness({ runId: "000001" });
    await openStateEditor(saved.deps);
    const overlay3 = saved.mounted[0]!;
    walk(overlay3).filter((n) => n.tag === "textarea")[0]!.onchange!(); // 先置脏
    await findByText(overlay3, "button", "保存").onclick!(); // 保存成功清脏
    findByText(overlay3, "button", "取消").onclick!();
    assert.equal(saved.confirms.length, 0);
    assert.equal(overlay3.isConnected, false);
  });

  it("打开后切 run → 保存被拒（不写当前会话），编辑器内提示且不发请求", async () => {
    const h = harness({ runId: "000001" });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    h.state.runId = "000002"; // 会话已切换
    await findByText(overlay, "button", "保存").onclick!();
    assert.equal(h.puts.length, 0);
    assert.match(findByClass(overlay, "raw-error").textContent, /会话已切换/);
  });

  it("409 REVISION_CONFLICT → 编辑器内提示「状态已变化，请刷新」，不静默覆盖", async () => {
    const conflict = new Error("revision 冲突") as Error & { code?: string };
    conflict.code = "REVISION_CONFLICT";
    const h = harness({ runId: "000001", apiError: conflict });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    const save = findByText(overlay, "button", "保存");
    await save.onclick!();
    assert.equal(h.puts.length, 1);
    assert.equal(findByClass(overlay, "raw-error").textContent, "状态已变化，请刷新");
    assert.equal(save.disabled, false); // 不退出编辑态，可修正后重试
    assert.equal(overlay.isConnected, true);
    assert.equal(h.closers.size, 1);
  });

  it("事件 JSON 非法 → 编辑器内报错，不发请求", async () => {
    const h = harness({ runId: "000001" });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    walk(overlay).filter((n) => n.tag === "textarea")[0]!.value = "{ 非法";
    await findByText(overlay, "button", "保存").onclick!();
    assert.equal(h.puts.length, 0);
    assert.match(findByClass(overlay, "raw-error").textContent, /事件 JSON 解析失败/);
  });

  it("无活跃会话 → notifyError，不挂 modal", async () => {
    const h = harness({ runId: null });
    await openStateEditor(h.deps);
    assert.equal(h.mounted.length, 0);
    assert.equal(h.errors.length, 1);
    assert.match(h.errors[0]!, /无活跃会话/);
  });

  it("runId 变化统一关闭：注册表 close 全部触发（挂 body 的 modal 不长存）", async () => {
    const h = harness({ runId: "000001" });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    assert.equal(overlay.isConnected, true);
    // 模拟 play.js closeSessionModals（runIdChanged 信号）
    for (const close of [...h.closers]) close();
    assert.equal(overlay.isConnected, false);
    assert.equal(h.closers.size, 0);
  });
});

// ---------------------------------------------------------------------------
// 仅程序字段恒只读、自由字段可写：program 字段不渲染输入、带「仅程序」徽记；
// 自由字段照常可编且写值进保存载荷。
// ---------------------------------------------------------------------------

/** 切到角色 C1001 作用域（框架字段在角色树）。 */
function selectCharScope(overlay: FakeEl, cid: string): void {
  const select = findByClass(overlay, "vte-scope");
  select.value = cid;
  select.onchange!();
}

describe("状态编辑器：仅程序字段恒只读、自由字段可写", () => {
  it("program 字段（timer/cid/isPlayer）无输入、带「仅程序」徽记", async () => {
    const h = harness({ runId: "000001" });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    selectCharScope(overlay, "C1001");

    for (const key of ["timer", "cid", "isPlayer"]) {
      const row = rowByKey(overlay, key);
      assert.equal(inputInRow(row), undefined, key);
      assert.ok(walk(row).some((n) => n.className === "vte-badge" && n.textContent === "仅程序"), key);
      assert.match(row.title, /仅程序/, key);
    }

    // 事件页不受影响：切换标签页后事件 raw JSON 区仍在且可编
    findByText(overlay, "button", "事件").onclick!();
    const eventsTa = findByClass(overlay, "state-editor-textarea");
    assert.deepEqual(JSON.parse(eventsTa.value), [{ id: "e1", seq: 1 }]);
  });

  it("free 字段（level.current/name）可编，写值进工作副本与保存载荷；program 值不被改动", async () => {
    const h = harness({ runId: "000001", confirmResult: false });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    selectCharScope(overlay, "C1001");

    const currentInput = inputInRow(rowByKey(overlay, "current"))!;
    assert.equal(currentInput.type, "number");
    currentInput.value = "2";
    currentInput.onchange!();
    const nameInput = inputInRow(rowByKey(overlay, "name"))!;
    assert.equal(nameInput.type, "text");
    nameInput.value = "乙";
    nameInput.onchange!();
    assert.equal(inputInRow(rowByKey(overlay, "current"))!.value, "2");
    assert.equal(inputInRow(rowByKey(overlay, "name"))!.value, "乙");

    // 编辑已置脏：取消先 confirm（此处拒绝放弃）；保存载荷带自由字段新值
    findByText(overlay, "button", "取消").onclick!();
    assert.equal(h.confirms.length, 1);
    assert.equal(overlay.isConnected, true);
    await findByText(overlay, "button", "保存").onclick!();
    assert.equal(h.puts.length, 1);
    const chars = h.puts[0]!.body.characters as Record<string, Record<string, any>>;
    assert.deepEqual(chars["C1001"]!["level"], {
      current: { value: 2, tags: [] },
      upgraded: { value: 0, tags: [] },
    });
    assert.equal(chars["C1001"]!["name"].value, "乙");
    assert.deepEqual(chars["C1001"]!["timer"], { value: 0, tags: [] }, "program 字段保持原值");
  });
});

// ---------------------------------------------------------------------------
// 容器展开：容器/数组不是末端，不得被当成一个值输入框（整容器表单只属于 null initiative）
// ---------------------------------------------------------------------------

describe("状态编辑器：容器按完整层级展开", () => {
  it("stats/HP 是容器：渲染 max/current/origin 末端行，而不是整容器输入表单", async () => {
    const varsTemplate = {
      world: { children: {} },
      character: {
        children: {
          stats: {
            children: {
              HP: { children: { max: "number", current: "number", origin: "number" } },
            },
          },
          equipments: {
            children: { head: { array: { children: { count: "number", name: "string" } } } },
          },
        },
      },
    };
    const shell = (value: unknown) => ({ value, tags: [] });
    const tree = {
      ...characterTree("甲"),
      stats: { HP: { max: shell(10), current: shell(10), origin: shell(10) } },
      equipments: { head: [] },
    };
    const h = harness({ runId: "000001", varsTemplate, characters: { C1001: tree } });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    selectCharScope(overlay, "C1001");

    for (const key of ["stats", "HP"]) {
      const row = rowByKey(overlay, key);
      assert.equal(inputInRow(row), undefined, `${key} 是容器，不应有值输入框`);
      assert.equal(
        walk(row).some((n) => n.className === "vte-badge" && n.textContent === "null"),
        false,
        `${key} 不应被当作 null 容器`,
      );
      assert.ok(walk(row).some((n) => n.className === "vte-fold"), `${key} 应是可折叠容器`);
    }
    // 三个末端都作为独立行出现，且只有末端带输入
    for (const key of ["max", "current", "origin"]) {
      const row = rowByKey(overlay, key);
      assert.ok(inputInRow(row), `${key} 是末端，应有输入`);
    }
    // 数组/元素结构：equipments.head 是数组，展开为空数组行而不是输入框
    const headRow = rowByKey(overlay, "head");
    assert.equal(inputInRow(headRow), undefined);
    assert.ok(walk(headRow).some((n) => n.className.split(" ").includes("vte-badge") && (n.textContent === "内联数组" || n.textContent.includes("[]"))));
  });
});

// ---------------------------------------------------------------------------
// 系统沿途容器下的作者分叉：直编状态树可写、系统末端仍只读
// ---------------------------------------------------------------------------

describe("状态编辑器：系统沿途容器下作者分叉可直编", () => {
  it("world.time 下 season 可编、clock 仍「仅程序」只读；gender / location.level 为普通作者字段", async () => {
    const shell = (value: unknown) => ({ value, tags: [] });
    const framework = {
      character: {
        name: "string",
        level: { children: { current: "number", upgraded: "number" } },
        gender: "string",
        location: { children: { name: "string" } },
      },
      world: {
        time: {
          children: {
            clock: { valueType: "number", required: true },
          },
        },
      },
      policies: {
        character: {
          name: { presence: "required", write: "free" },
          level: { presence: "required", write: "free" },
          "level.current": { presence: "required", write: "free" },
          "level.upgraded": { presence: "required", write: "free" },
          gender: { presence: "optional", write: "free" },
          location: { presence: "required", write: "free" },
          "location.name": { presence: "required", write: "free" },
        },
        world: {
          time: { presence: "required", write: "program" },
          "time.clock": { presence: "required", write: "program" },
        },
      },
    };
    const varsTemplate = {
      world: { children: { time: { children: { season: "string" } } } },
      character: { children: { location: { children: { level: "number" } } } },
    };
    const characters = {
      C1001: {
        ...characterTree("甲"),
        gender: shell("女"),
        location: { name: shell("酒馆"), level: shell(2) },
      },
    };
    const h = harness({
      runId: "000001",
      varsTemplate,
      characters,
      framework,
      world: { time: { clock: shell(1440), season: shell("夏") } },
    });
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;

    // 世界作用域：time.season 普通作者末端可编，time.clock 仍「仅程序」只读
    const scope = findByClass(overlay, "vte-scope");
    scope.value = "world";
    scope.onchange!();
    const seasonInput = inputInRow(rowByKey(overlay, "season"));
    assert.ok(seasonInput, "time.season 应有输入");
    seasonInput.value = "秋";
    seasonInput.onchange!();
    const clockRow = rowByKey(overlay, "clock");
    assert.equal(inputInRow(clockRow), undefined, "系统时钟末端无输入");
    assert.ok(walk(clockRow).some((n) => n.className === "vte-badge" && n.textContent === "仅程序"));

    // 角色作用域：gender 与 location.level 是普通作者末端（可编）
    selectCharScope(overlay, "C1001");
    assert.ok(inputInRow(rowByKey(overlay, "gender")), "gender 不再只读");
    const levelRows = walk(overlay).filter(
      (n) =>
        n.className === "vte-row" &&
        n.children.some((c) => c.className.split(" ").includes("vte-key") && c.textContent === "level"),
    );
    assert.equal(levelRows.length, 2, "角色等级容器 + location.level 末端各一行");
    const locationLevelRow = levelRows[1]!;
    assert.ok(inputInRow(locationLevelRow), "location.level 作为作者末端可编");

    // 保存载荷：作者分叉写进工作副本，系统字段保持原值
    await findByText(overlay, "button", "保存").onclick!();
    const chars = h.puts[0]!.body.characters as Record<string, any>;
    assert.equal(chars["C1001"].location.level.value, 2);
    assert.equal(chars["C1001"].gender.value, "女");
    const world = h.puts[0]!.body.world as Record<string, any>;
    assert.equal(world.time.season.value, "秋");
    assert.equal(world.time.clock.value, 1440);
  });
});

// ---------------------------------------------------------------------------
// 全类型隐藏 TAG 槽编辑（tags / detags，1-19 级）
// ---------------------------------------------------------------------------

/** 全层级夹具：普通容器 / 数组元素 / 字典条目 / 末端都带隐藏槽。 */
function tagHarness() {
  const shell = (value: unknown) => ({ value, tags: [] });
  const varsTemplate = {
    world: { children: {} },
    character: {
      children: {
        mood: "string",
        profile: { children: { nickname: "string" } },
        bag: { array: { children: { name: "string" } } },
        registry: { map: { children: { v: "number" } } },
      },
    },
  };
  const characters = {
    C1001: {
      ...characterTree("甲"),
      mood: shell("开心"),
      profile: {
        nickname: shell("小王"),
        tags: [{ name: "公开", level: 2 }],
        detags: [{ name: "vis", level: 1 }],
      },
      bag: [{ name: shell("铁剑"), tags: [{ name: "元素", level: 3 }], detags: [{ name: "辨识", level: 1 }] }],
      registry: { A: { v: shell(1), tags: [{ name: "条目", level: 2 }] } },
    },
  };
  return harness({ runId: "000001", varsTemplate, characters });
}

/** 指定文本所在的 .vte-form 表单。 */
function formWithText(root: FakeEl, text: string): FakeEl {
  const hit = walk(root).find((n) => n.className === "vte-form" && walk(n).some((c) => c.textContent === text));
  assert.ok(hit, `未找到表单「${text}」`);
  return hit;
}

/** 行内 tags 操作钮。 */
function tagsButtonIn(root: FakeEl, key: string): FakeEl {
  const row = rowByKey(root, key);
  const hit = walk(row).find((n) => n.tag === "button" && n.textContent.startsWith("tags·"));
  assert.ok(hit, `未找到 ${key} 的 tags 钮`);
  return hit;
}

/** 表单内的添加钮（行尾 +）。 */
function addButtonIn(form: FakeEl): FakeEl {
  const hit = walk(form).find((n) => n.tag === "button" && n.textContent === "+");
  assert.ok(hit, "未找到添加钮");
  return hit;
}

/** 切换树编辑器作用域到指定角色。 */
function switchScope(root: FakeEl, scope: string): void {
  const select = findByClass(root, "vte-scope");
  select.value = scope;
  select.onchange!();
}

describe("状态编辑器：全类型隐藏 TAG 槽", () => {
  it("非末端隐藏 tags / detags 不渲染为业务子节点；根 / 容器 / 元素 / 条目均有 tags 入口", async () => {
    const h = tagHarness();
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    switchScope(overlay, "C1001");
    const keys = walk(overlay)
      .filter((n) => n.className === "vte-key")
      .map((n) => n.textContent);
    assert.equal(keys.includes("tags"), false, "隐藏 tags 不作变量行");
    assert.equal(keys.includes("detags"), false, "隐藏 detags 不作变量行");
    // 根行 + 容器 / 数组元素 / 字典条目行都有 tags 钮
    assert.ok(walk(rowByKey(overlay, "角色根")).some((n) => n.tag === "button" && n.textContent.startsWith("tags·")));
    assert.ok(tagsButtonIn(overlay, "profile"));
    assert.ok(tagsButtonIn(overlay, "0"));
    assert.ok(tagsButtonIn(overlay, "A"));
    assert.ok(tagsButtonIn(overlay, "mood"));
  });

  it("根级 tags 与 detags 编辑：等级 1-19、20 级原位报错、保存载荷落根隐藏槽", async () => {
    const h = tagHarness();
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    switchScope(overlay, "C1001");
    tagsButtonIn(overlay, "角色根").onclick!();

    const tagsForm = formWithText(overlay, "内容侧 tags（正向附加）");
    const detagsForm = formWithText(overlay, "内容侧 detags（负向移除）");
    const levelInputs = walk(tagsForm).filter((n) => n.tag === "input" && n.type === "number");
    assert.equal(levelInputs[0]!.min, "1");
    assert.equal(levelInputs[0]!.max, "19");

    // 20 级拒收：原位错误行提示
    const nameInput = walk(tagsForm).find((n) => n.tag === "input" && n.type === "text")!;
    nameInput.value = "公开";
    levelInputs[0]!.value = "20";
    addButtonIn(tagsForm).onclick!();
    assert.ok(walk(overlay).some((n) => n.textContent.includes("1-19")), "20 级应原位报错");

    // 19 级合法
    const form2 = formWithText(overlay, "内容侧 tags（正向附加）");
    walk(form2).find((n) => n.tag === "input" && n.type === "text")!.value = "公开";
    walk(form2).filter((n) => n.tag === "input" && n.type === "number")[0]!.value = "19";
    addButtonIn(form2).onclick!();
    assert.ok(walk(overlay).some((n) => n.textContent === "Lv19"));

    const negName = walk(formWithText(overlay, "内容侧 detags（负向移除）")).find(
      (n) => n.tag === "input" && n.type === "text",
    )!;
    negName.value = "vis";
    addButtonIn(formWithText(overlay, "内容侧 detags（负向移除）")).onclick!();

    await findByText(overlay, "button", "保存").onclick!();
    const saved = h.puts.at(-1)!.body.characters as Record<string, any>;
    assert.deepEqual(saved.C1001.tags, [{ name: "公开", level: 19 }]);
    assert.deepEqual(saved.C1001.detags, [{ name: "vis", level: 1 }]);
  });

  it("容器 / 数组元素 / 字典条目的 detags 与 tags 编辑各自落位", async () => {
    const h = tagHarness();
    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    switchScope(overlay, "C1001");

    // 普通容器：追加 detags 条目（编辑完收起，避免多节点编辑区混淆）
    tagsButtonIn(overlay, "profile").onclick!();
    const detagName = walk(formWithText(overlay, "内容侧 detags（负向移除）")).find(
      (n) => n.tag === "input" && n.type === "text",
    )!;
    detagName.value = "aud";
    addButtonIn(formWithText(overlay, "内容侧 detags（负向移除）")).onclick!();
    tagsButtonIn(overlay, "profile").onclick!();

    // 数组元素：追加 tags 条目
    tagsButtonIn(overlay, "0").onclick!();
    const elemTags = formWithText(overlay, "内容侧 tags（正向附加）");
    walk(elemTags).find((n) => n.tag === "input" && n.type === "text")!.value = "防火";
    addButtonIn(elemTags).onclick!();
    tagsButtonIn(overlay, "0").onclick!();

    // 字典条目：追加 tags 条目
    tagsButtonIn(overlay, "A").onclick!();
    const mapTags = formWithText(overlay, "内容侧 tags（正向附加）");
    walk(mapTags).find((n) => n.tag === "input" && n.type === "text")!.value = "条目二";
    addButtonIn(mapTags).onclick!();

    await findByText(overlay, "button", "保存").onclick!();
    const saved = h.puts.at(-1)!.body.characters as Record<string, any>;
    assert.deepEqual(saved.C1001.profile.detags, [
      { name: "vis", level: 1 },
      { name: "aud", level: 1 },
    ]);
    assert.deepEqual(saved.C1001.profile.tags, [{ name: "公开", level: 2 }]);
    assert.deepEqual(saved.C1001.bag[0].tags, [
      { name: "元素", level: 3 },
      { name: "防火", level: 1 },
    ]);
    assert.deepEqual(saved.C1001.registry.A.tags, [
      { name: "条目", level: 2 },
      { name: "条目二", level: 1 },
    ]);
  });
});

describe("web/views/state-editor.js：routes 映射直编与动态键增删", () => {
  it("框架下发 routes map 声明后展开为可编辑字段（非未声明），支持 +/- 动态键且保留 active_when", async () => {
    const routesDecl = {
      map: {
        children: {
          source: { valueType: "string", required: true },
          mode: { valueType: "string", required: true },
          direction: { valueType: "string", required: true },
          target: { valueType: "string", required: true },
          threshold: { valueType: "string", required: true },
          ratio: { valueType: "number", nullable: true },
          priority: { valueType: "number", nullable: true },
          describe: "string",
        },
      },
      required: true,
    };
    const framework = {
      ...FRAMEWORK,
      world: { ...FRAMEWORK.world, routes: routesDecl },
      character: { ...FRAMEWORK.character, routes: routesDecl },
      policies: {
        character: { ...FRAMEWORK.policies.character, routes: { presence: "required", write: "free" } },
        world: { ...FRAMEWORK.policies.world, routes: { presence: "required", write: "free" } },
      },
    };
    const shell = (value: unknown) => ({ value, tags: [] });
    const h = harness({
      runId: "r1",
      framework,
      world: {
        hp: shell(10),
        routes: {
          route_1: {
            source: shell("resources.HP.current"),
            mode: shell("intercept"),
            direction: shell("decrease"),
            target: shell("resources.SHIELD.current"),
            threshold: shell("0"),
            describe: shell("旧说明"),
            active_when: "resources.SHIELD.current > 0",
          },
        },
      },
    });

    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;

    // 不出现「未声明」徽记
    const routesRow = rowByKey(overlay, "routes");
    assert.equal(walk(routesRow).some((n) => n.textContent === "未声明"), false);
    const r1Row = rowByKey(overlay, "route_1");
    assert.equal(walk(r1Row).some((n) => n.textContent === "未声明"), false);

    // 直接编辑 source 与 describe
    const sourceInput = inputInRow(rowByKey(overlay, "source"))!;
    sourceInput.value = "resources.MP.current";
    sourceInput.onchange!();
    const descInput = inputInRow(rowByKey(overlay, "describe"))!;
    descInput.value = "新说明";
    descInput.onchange!();

    // 点击 routes 的 + 按钮新增动态路由 route_2
    const addBtn = walk(rowByKey(overlay, "routes")).find((n) => n.tag === "button" && n.textContent === "+")!;
    addBtn.onclick!();
    const formInput = walk(overlay).find((n) => n.tag === "input" && n.placeholder.includes("route_1"))!;
    formInput.value = "route_2";
    findByText(overlay, "button", "确定").onclick!();
    assert.ok(rowByKey(overlay, "route_2"), "应渲染新增的 route_2");

    // 保存校验
    await findByText(overlay, "button", "保存").onclick!();
    const savedWorld = h.puts.at(-1)!.body.world as Record<string, any>;
    assert.equal(savedWorld.routes.route_1.source.value, "resources.MP.current");
    assert.equal(savedWorld.routes.route_1.describe.value, "新说明");
    assert.equal(savedWorld.routes.route_1.active_when, "resources.SHIELD.current > 0");
    assert.equal(savedWorld.routes.route_2.mode.value, "intercept");
    assert.equal(savedWorld.routes.route_2.ratio.value, null);

    // 删除 route_1
    const delBtn = walk(rowByKey(overlay, "route_1")).find((n) => n.tag === "button" && n.textContent === "×")!;
    delBtn.onclick!();
    await findByText(overlay, "button", "保存").onclick!();
    const afterDelete = h.puts.at(-1)!.body.world as Record<string, any>;
    assert.equal(Object.hasOwn(afterDelete.routes, "route_1"), false);
    assert.equal(Object.hasOwn(afterDelete.routes, "route_2"), true);
  });
});

describe("状态编辑器原生 dialog 与深拷贝语义", () => {
  it("使用 <dialog closedby=\"none\"> 并经 cancel 事件触发脏检查确认；工作副本与原状态隔离", async () => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Set<(event?: any) => void>>();
    let open = false;
    let showModalCalls = 0;
    const h = harness({ runId: "000001", confirmResult: false });
    const originalEl = h.deps.el;
    h.deps.el = (tag: string, className?: string | null, text?: string) => {
      const node = originalEl(tag, className, text) as FakeEl & {
        open?: boolean;
        showModal?: () => void;
        close?: () => void;
        getAttribute?: (name: string) => string | null;
        addEventListener?: (type: string, cb: (event?: any) => void) => void;
        removeEventListener?: (type: string, cb: (event?: any) => void) => void;
      };
      if (tag === "dialog") {
        node.setAttribute = (name: string, value: string) => void attrs.set(name, value);
        node.getAttribute = (name: string) => attrs.get(name) ?? null;
        node.showModal = () => {
          showModalCalls += 1;
          open = true;
          node.open = true;
        };
        node.close = () => {
          open = false;
          node.open = false;
          for (const cb of [...(listeners.get("close") ?? [])]) cb();
        };
        node.addEventListener = (type, cb) => {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(cb);
        };
        node.removeEventListener = (type, cb) => {
          listeners.get(type)?.delete(cb);
        };
      }
      return node;
    };

    await openStateEditor(h.deps);
    const overlay = h.mounted[0]!;
    assert.equal(overlay.tag, "dialog");
    assert.equal(attrs.get("closedby"), "none");
    assert.equal(attrs.get("aria-label"), "直接编辑真相层");
    assert.equal(showModalCalls, 1);
    assert.equal(open, true);

    // 编辑工作副本不污染原 store 对象
    selectCharScope(overlay, "C1001");
    const nameInput = inputInRow(rowByKey(overlay, "name"))!;
    nameInput.value = "新名字";
    nameInput.onchange!();
    assert.equal((h.state.characters as Record<string, any>).C1001.name.value, "甲");

    // cancel（Esc）被阻止并触发未保存确认
    const cancelEvent = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const cb of [...(listeners.get("cancel") ?? [])]) cb(cancelEvent);
    assert.equal(cancelEvent.defaultPrevented, true);
    assert.equal(h.confirms.length, 1);
    assert.equal(overlay.isConnected, true);
  });
});
