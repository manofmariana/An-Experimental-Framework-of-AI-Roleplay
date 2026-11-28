/**
 * web/views/var-decl-editor.js 单元测试（unit 层）：
 * 无 jsdom——极简 fake element 桩，覆盖两个树编辑器的重渲滚动保持：
 * - createVarDeclEditor：整树重渲（区块/容器折叠）复用 .vte-tree 节点并还原 scrollTop；
 * - createVarsTagsEditor：容器折叠重渲同样保持；两者换声明根都回顶。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVarDeclEditor, createVarsTagsEditor } from "../web/views/var-decl-editor.js";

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
