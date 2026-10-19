import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionPathOf,
  actionPathSegments,
  buildActionPathMenu,
  expandActionArray,
  type ActionPathBranch,
  type ActionPathNode,
} from "../web/views/action-path-menu.js";

// ---------------------------------------------------------------------------
// 动作路径级联菜单纯逻辑（unit 零 IO）：
// 世界根排除 time / 只暴露 number 末端；角色根两个占位分支；数组层手输数字下标
// （禁止 [*]）；类型引用内联；路径/段工具。
// ---------------------------------------------------------------------------

const TEMPLATE = {
  world: {
    children: {
      hp: "number",
      flag: "boolean",
      region: { children: { fog: "boolean", depth: "number" } },
      time: { children: { y: "number" } },
      items: { array: { children: { count: "number", name: "string" } } },
      emptyArray: { array: { children: { name: "string" } } },
    },
  },
  character: {
    children: {
      attachtags: "string_list",
      stats: {
        children: {
          HP: { children: { current: "number", max: "number" } },
          note: "string",
        },
      },
      items: { array: { type: "item" } },
    },
  },
  types: {
    item: { children: { count: "number", label: "string" } },
  },
};

function branchByLabel(nodes: readonly ActionPathNode[], label: string): ActionPathBranch {
  const found = nodes.find((node) => node.kind === "branch" && node.label === label);
  assert.ok(found, `缺少分支 ${label}`);
  return found as ActionPathBranch;
}

function leafPaths(nodes: readonly ActionPathNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.kind === "endpoint") paths.push(node.path);
    else if (node.kind === "branch") paths.push(...leafPaths(node.children));
  }
  return paths;
}

function arrayNode(nodes: readonly ActionPathNode[], label: string) {
  const found = nodes.find((node) => node.kind === "array" && node.label === label);
  assert.ok(found, `缺少数组层 ${label}`);
  return found as Extract<ActionPathNode, { kind: "array" }>;
}

describe("buildActionPathMenu（世界/角色两棵选择树）", () => {
  it("顶层 = 世界 + 角色；世界根排除 time 与空数组，只留 number 末端", () => {
    const menu = buildActionPathMenu(TEMPLATE);
    assert.deepEqual(menu.map((node) => node.label), ["世界", "角色"]);
    const world = branchByLabel(menu, "世界");
    assert.deepEqual(leafPaths(world.children), ["world.hp", "world.region.depth"]);
    assert.ok(!leafPaths(world.children).some((path) => path.includes("time")), "time 系统分支必须排除");
    assert.ok(!leafPaths(world.children).some((path) => path.includes("flag")), "boolean 末端不暴露");
    const worldItems = arrayNode(world.children, "items[…]");
    assert.deepEqual(
      leafPaths(expandActionArray(worldItems, "0")),
      ["world.items[0].count"],
    );
    assert.throws(() => expandActionArray(worldItems, "*"), /具体数字下标|通配/);
    assert.throws(() => expandActionArray(worldItems, "x"), /具体数字下标/);
    // 该数组元素下没有 number 末端 → 整层不出现
    assert.equal(world.children.some((node) => node.kind === "array" && node.label === "emptyArray[…]"), false);
  });

  it("角色根先选 {actor}/{target}，路径 = characters.<占位>.vars.<相对路径>（只留 number）", () => {
    const menu = buildActionPathMenu(TEMPLATE);
    const character = branchByLabel(menu, "角色");
    assert.equal(character.children.length, 2);
    const actor = branchByLabel(character.children, "角色 {actor}（动作发起者）");
    const target = branchByLabel(character.children, "角色 {target}（动作目标）");
    assert.equal(actor.role, "{actor}");
    assert.equal(target.role, "{target}");
    assert.deepEqual(leafPaths(actor.children), [
      "characters.{actor}.vars.stats.HP.current",
      "characters.{actor}.vars.stats.HP.max",
    ]);
    assert.deepEqual(leafPaths(target.children), [
      "characters.{target}.vars.stats.HP.current",
      "characters.{target}.vars.stats.HP.max",
    ]);
    // 引用类型数组内联元素结构（items[*] 的 count 是 number；label 是 string）
    const items = arrayNode(actor.children, "items[…]");
    assert.deepEqual(
      leafPaths(expandActionArray(items, "2")),
      ["characters.{actor}.vars.items[2].count"],
    );
  });

  it("空/缺失模板降级为空树（不抛错）", () => {
    const menu = buildActionPathMenu();
    assert.deepEqual(menu.map((node) => node.label), ["世界", "角色"]);
    assert.deepEqual(branchByLabel(menu, "世界").children, []);
    const character = branchByLabel(menu, "角色");
    for (const node of character.children) {
      assert.equal((node as ActionPathBranch).children.length, 0);
    }
  });
});

describe("actionPathOf / actionPathSegments", () => {
  it("末端节点出完整路径；容器/数组节点 = null", () => {
    const menu = buildActionPathMenu(TEMPLATE);
    const world = branchByLabel(menu, "世界");
    const hp = world.children.find((node) => node.kind === "endpoint");
    assert.ok(hp);
    assert.equal(actionPathOf(hp), "world.hp");
    assert.equal(actionPathOf(world), null);
    assert.equal(actionPathOf(null), null);
  });

  it("路径段工具复用变量路径语法（占位段与数字下标本段拆开）", () => {
    assert.deepEqual(actionPathSegments("characters.{actor}.vars.items[3].count"), [
      "characters",
      "{actor}",
      "vars",
      "items",
      "3",
      "count",
    ]);
    assert.throws(() => actionPathSegments("world.[bad]"), /非法段/);
  });
});
