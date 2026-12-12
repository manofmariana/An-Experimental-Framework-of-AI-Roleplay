/**
 * web/views/var-decl-editor.js 单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩，覆盖两个树编辑器的重渲滚动保持：
 * - createVarDeclEditor：整树重渲（区块/容器折叠）复用 .vte-tree 节点并还原 scrollTop；
 * - createVarsTagsEditor：容器折叠重渲同样保持；两者换声明根都回顶。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVarDeclEditor, createVarsTagsEditor } from "../web/views/var-decl-editor.js";
import { createVarDeclModel } from "../web/views/var-decl-model.js";

// ---------------------------------------------------------------------------
// 极简 fake element 桩（覆盖两个编辑器用到的 DOM 面）
// ---------------------------------------------------------------------------

class FakeEl {
  readonly tag: string;
  className = "";
  private text = "";
  value = "";
  type = "";
  title = "";
  placeholder = "";
  min = "";
  max = "";
  step = "";
  rows = 0;
  checked = false;
  disabled = false;
  isConnected = false;
  id = "";
  scrollTop = 0;
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  onclick: ((e?: unknown) => unknown) | null = null;
  onchange: ((e?: unknown) => unknown) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  /** 与 DOM 同语义：赋值清空子节点（整树重渲 = root.textContent = ""）。 */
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

function findByClass(root: FakeEl, cls: string): FakeEl {
  const hit = walk(root).find((n) => n.className === cls);
  assert.ok(hit, `未找到 class=${cls}`);
  return hit;
}

/** 变量行（.vte-row 内 .vte-key 文本 = key）。 */
function rowByKey(root: FakeEl, key: string): FakeEl {
  const hit = walk(root).find(
    (n) => n.className === "vte-row" && n.children.some((c) => c.className.split(" ").includes("vte-key") && c.textContent === key),
  );
  assert.ok(hit, `未找到变量行 ${key}`);
  return hit;
}

const ROOTS = [
  { id: "world", label: "世界" },
  { id: "character", label: "角色" },
];

describe("变量结构编辑器：重渲滚动保持", () => {
  it("声明树：区块/容器折叠不跳顶，换声明根回顶", () => {
    const model = {
      listRoots: () => ROOTS,
      buildRootView: () => ({
        rootEntries: [],
        children: [{ key: "stats", path: "stats", kind: "declContainer", children: [], system: false, canDelete: true }],
      }),
      buildTypesView: () => ({ children: [] }),
    };
    const editor = createVarDeclEditor({ el: fakeEl, model });
    const treeBox = findByClass(editor.root, "vte-tree");
    treeBox.scrollTop = 42;

    const containerFold = walk(rowByKey(editor.root, "stats")).find((n) => n.className === "vte-fold");
    assert.ok(containerFold, "未找到容器折叠箭头");
    containerFold.onclick!();
    assert.equal(findByClass(editor.root, "vte-tree"), treeBox); // 同一滚动容器节点
    assert.equal(treeBox.scrollTop, 42);

    const secFold = findByClass(editor.root, "vte-sec-head").children[0]!;
    assert.equal(secFold.className, "vte-fold");
    treeBox.scrollTop = 99;
    secFold.onclick!();
    assert.equal(treeBox.scrollTop, 99);

    const select = findByClass(editor.root, "vte-scope");
    select.value = "character";
    select.onchange!();
    assert.equal(treeBox.scrollTop, 0); // 换声明根 = 换一棵树，回顶
  });

  it("TAG 附加树：容器折叠不跳顶，换声明根回顶", () => {
    const model = {
      listRoots: () => ROOTS,
      buildRootView: () => ({
        rootEntries: [],
        children: [{ key: "stats", path: "stats", entries: [], children: [] }],
      }),
    };
    const editor = createVarsTagsEditor({ el: fakeEl, model, tagNames: [] });
    const treeBox = findByClass(editor.root, "vte-tree");
    treeBox.scrollTop = 42;

    const containerFold = walk(rowByKey(editor.root, "stats")).find((n) => n.className === "vte-fold");
    assert.ok(containerFold, "未找到容器折叠箭头");
    containerFold.onclick!();
    assert.equal(findByClass(editor.root, "vte-tree"), treeBox);
    assert.equal(treeBox.scrollTop, 42);

    const select = findByClass(editor.root, "vte-scope");
    select.value = "character";
    select.onchange!();
    assert.equal(treeBox.scrollTop, 0);
  });
});

describe("变量结构编辑器：数值末端路由规则（routing）", () => {
  function hasClass(node: FakeEl, cls: string): boolean {
    return node.className.split(/\s+/).includes(cls);
  }

  function findAllByClass(root: FakeEl, cls: string): FakeEl[] {
    return walk(root).filter((n) => hasClass(n, cls));
  }

  function routingBtnOfRow(row: FakeEl): FakeEl | undefined {
    return walk(row).find((n) => n.tag === "button" && n.textContent === "⇄");
  }

  function makeEditor(template: any, framework?: any) {
    const model = createVarDeclModel({ template, framework });
    const editor = createVarDeclEditor({ el: fakeEl, model });
    return { model, editor };
  }

  it("仅可写非系统 number 末端渲染 ⇄ 按钮，并展示已配置数量与摘要", () => {
    const template = {
      world: {
        children: {
          hp: {
            valueType: "number",
            routing: [{ mode: "intercept", direction: "decrease", target: "shield", threshold: 0 }],
          },
          shield: "number",
          label: "string",
          derived_hp: { valueType: "number", formula: { expr: "hp * 2", binds: { hp: "hp" } } },
        },
      },
      character: { children: { attachtags: "string_list", has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } } } },
    };
    const framework = { world: { time: { children: { clock: "number" } } }, character: {} };
    const { editor } = makeEditor(template, framework);

    const hpRow = rowByKey(editor.root, "hp");
    assert.ok(routingBtnOfRow(hpRow), "可写 number 末端应有 ⇄ 按钮");
    assert.ok(walk(hpRow).some((n) => hasClass(n, "vte-routing-badge") && n.textContent === "路由 1"));
    assert.ok(walk(hpRow).some((n) => hasClass(n, "vte-routing-summary") && n.textContent.includes("shield")));

    assert.ok(routingBtnOfRow(rowByKey(editor.root, "shield")), "未配置 routing 的 number 末端也应可点 ⇄");
    assert.equal(routingBtnOfRow(rowByKey(editor.root, "label")), undefined, "string 末端不出 ⇄");
    assert.equal(routingBtnOfRow(rowByKey(editor.root, "derived_hp")), undefined, "从动末端不出 ⇄");
    assert.equal(routingBtnOfRow(rowByKey(editor.root, "clock")), undefined, "系统核心末端不出 ⇄");
  });

  it("增删改路由规则、数字/路径阈值识别、可选 ratio/priority 与清空回简写", () => {
    const template: any = {
      world: { children: { hp: "number", shield: "number", max_hp: "number" } },
      character: { children: { attachtags: "string_list", has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } } } },
      types: { item: { children: { durability: "number", backup: "number" } } },
    };
    const { editor } = makeEditor(template);

    // 打开 world.hp 的数值路由表单
    routingBtnOfRow(rowByKey(editor.root, "hp"))!.onclick!();
    assert.equal(findAllByClass(editor.root, "vte-routing-row").length, 1);

    // 第一条规则：intercept / decrease / target=shield / threshold=0 / ratio=0.5 / priority=5
    findAllByClass(editor.root, "vte-routing-mode")[0]!.value = "intercept";
    findAllByClass(editor.root, "vte-routing-direction")[0]!.value = "decrease";
    findAllByClass(editor.root, "vte-routing-target")[0]!.value = "shield";
    findAllByClass(editor.root, "vte-routing-threshold")[0]!.value = "0";
    findAllByClass(editor.root, "vte-routing-ratio")[0]!.value = "0.5";
    findAllByClass(editor.root, "vte-routing-priority")[0]!.value = "5";

    // 追加第二条规则（先触发 onchange 保留第一条草稿），测试路径阈值与负数 overflow ratio
    findAllByClass(editor.root, "vte-routing-mode")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-direction")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-target")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-threshold")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-ratio")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-priority")[0]!.onchange!();
    findAllByClass(editor.root, "vte-routing-add")[0]!.onclick!();

    assert.equal(findAllByClass(editor.root, "vte-routing-row").length, 2);
    findAllByClass(editor.root, "vte-routing-mode")[1]!.value = "overflow";
    findAllByClass(editor.root, "vte-routing-direction")[1]!.value = "increase";
    findAllByClass(editor.root, "vte-routing-target")[1]!.value = "max_hp";
    findAllByClass(editor.root, "vte-routing-threshold")[1]!.value = "max_hp";
    findAllByClass(editor.root, "vte-routing-ratio")[1]!.value = "-1";

    findAllByClass(editor.root, "vte-routing-save")[0]!.onclick!();
    assert.equal(findByClass(editor.root, "vte-error").textContent, "");
    assert.deepEqual(template.world.children.hp, {
      valueType: "number",
      routing: [
        { mode: "intercept", direction: "decrease", target: "shield", threshold: 0, ratio: 0.5, priority: 5 },
        { mode: "overflow", direction: "increase", target: "max_hp", threshold: "max_hp", ratio: -1 },
      ],
    });
    assert.ok(walk(rowByKey(editor.root, "hp")).some((n) => hasClass(n, "vte-routing-badge") && n.textContent === "路由 2"));

    // 再次打开并删除第一条，留第二条保存
    routingBtnOfRow(rowByKey(editor.root, "hp"))!.onclick!();
    findAllByClass(editor.root, "vte-routing-remove")[0]!.onclick!();
    assert.equal(findAllByClass(editor.root, "vte-routing-row").length, 1);
    findAllByClass(editor.root, "vte-routing-save")[0]!.onclick!();
    assert.equal(template.world.children.hp.routing.length, 1);
    assert.equal(template.world.children.hp.routing[0].target, "max_hp");

    // 清空按钮回退字符串简写
    routingBtnOfRow(rowByKey(editor.root, "hp"))!.onclick!();
    findAllByClass(editor.root, "vte-routing-clear")[0]!.onclick!();
    assert.equal(template.world.children.hp, "number");

    // 非法输入原位落错、不落盘
    routingBtnOfRow(rowByKey(editor.root, "hp"))!.onclick!();
    findAllByClass(editor.root, "vte-routing-target")[0]!.value = "hp";
    findAllByClass(editor.root, "vte-routing-save")[0]!.onclick!();
    assert.match(findByClass(editor.root, "vte-error").textContent, /自身路径/);
    assert.equal(template.world.children.hp, "number");

    // 取消关闭表单
    findAllByClass(editor.root, "vte-routing-cancel")[0]!.onclick!();
    assert.equal(findAllByClass(editor.root, "vte-routing-form").length, 0);

    // 类型区 number 字段同样可编 routing
    routingBtnOfRow(rowByKey(editor.root, "durability"))!.onclick!();
    findAllByClass(editor.root, "vte-routing-target")[0]!.value = "backup";
    findAllByClass(editor.root, "vte-routing-threshold")[0]!.value = "10";
    findAllByClass(editor.root, "vte-routing-save")[0]!.onclick!();
    assert.deepEqual(template.types.item.children.durability, {
      valueType: "number",
      routing: [{ mode: "intercept", direction: "both", target: "backup", threshold: 10 }],
    });
    assert.ok(walk(rowByKey(editor.root, "durability")).some((n) => hasClass(n, "vte-routing-badge") && n.textContent === "路由 1"));
  });

  it("容器 / 数组 / 映射条件激活表达式（active_when）徽记展示与行内编辑/清空", () => {
    const template: any = {
      world: {
        children: {
          hp: "number",
          box: { children: { x: "number" }, active_when: "hp > 0" },
          arr: { array: { children: { label: "string" } } },
          dict: { map: { children: { v: "number" } } },
        },
      },
      character: {
        children: {
          attachtags: "string_list",
          has_tag: { valueType: "tag_object_list", formula: { op: "union", terms: [{ attach: [] }] } },
        },
      },
    };
    const framework = { world: { time: { children: { clock: "number" } } }, character: {} };
    const { editor } = makeEditor(template, framework);

    const activeBtnOf = (row: FakeEl) => walk(row).find((n) => n.tag === "button" && n.textContent === "⚡");

    const boxRow = rowByKey(editor.root, "box");
    assert.ok(walk(boxRow).some((n) => hasClass(n, "vte-active-when") && n.textContent === "激活: hp > 0"));
    assert.ok(activeBtnOf(boxRow));
    assert.ok(activeBtnOf(rowByKey(editor.root, "arr")));
    assert.ok(activeBtnOf(rowByKey(editor.root, "dict")));
    assert.equal(activeBtnOf(rowByKey(editor.root, "hp")), undefined, "末端不渲染 ⚡");
    assert.equal(activeBtnOf(rowByKey(editor.root, "time")), undefined, "系统沿途容器不渲染 ⚡");

    // 编辑 arr 的 active_when
    activeBtnOf(rowByKey(editor.root, "arr"))!.onclick!();
    findAllByClass(editor.root, "vte-active-when-input")[0]!.value = "hp >= 5";
    findAllByClass(editor.root, "vte-active-when-save")[0]!.onclick!();
    assert.equal(template.world.children.arr.active_when, "hp >= 5");
    assert.ok(walk(rowByKey(editor.root, "arr")).some((n) => hasClass(n, "vte-active-when") && n.textContent === "激活: hp >= 5"));

    // 清空 box 的 active_when
    activeBtnOf(rowByKey(editor.root, "box"))!.onclick!();
    findAllByClass(editor.root, "vte-active-when-clear")[0]!.onclick!();
    assert.equal(Object.hasOwn(template.world.children.box, "active_when"), false);
    assert.equal(walk(rowByKey(editor.root, "box")).some((n) => hasClass(n, "vte-active-when")), false);
  });
});
