/**
 * 动作路径级联菜单数据纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 动作定义里的 inputs/effects 路径是绝对真值路径，且只接受 number 末端
 * （inputs 与 effects 都是数值读写）：world.<相对路径> 或
 * characters.{actor|target}.vars.<相对路径>。本模块把变量模板原始声明树投影成选择树：
 * - 「世界」根：world.<相对路径> 容器/数组逐级展开；排除 time 系统分支（时间只能经
 *   调度时钟推进）；只暴露 number 末端；
 * - 「角色」根：先选 {actor} / {target}，再接 characters.<占位>.vars.<相对路径>；
 *   基准是 character 作者子树（不含系统声明分支，系统字段天然不可写）。
 *
 * 数组层：动作禁止 [*] 通配（执行期一次性落账，必须指向具体末端），所以声明层不展开
 * 元素下标——选择树给出手输下标行；expandActionArray 只接受数字下标并在确认后展开
 * 元素结构（引用类型按 types 内联，成环护断）。
 *
 * 节点三态（与占位符引用菜单同型，便于复用同一 dropdown 交互）：
 * - {kind:"endpoint", label, path}  number 末端，选定即写入完整路径；
 * - {kind:"branch", label, children}  容器（可带 role 标记：角色根的两个占位分支）；
 * - {kind:"array", label, prefix, elementChildren, types, typeStack}  数组层，下标手输。
 */
import { classifyRawDecl, isPlainObject, splitVarPath } from "./var-decl-model.js";

/** 角色路径的两个占位根（执行期分别代入动作发起者/目标 CID）。 */
export const ACTION_ROLE_ROOTS = [
  { role: "{actor}", label: "角色 {actor}（动作发起者）" },
  { role: "{target}", label: "角色 {target}（动作目标）" },
];

/** 原始声明节点 → 容器子键表（缺失/不可判别 = 空）。 */
function containerChildrenOf(raw) {
  const cls = classifyRawDecl(raw);
  return cls !== null && cls.kind === "container" ? cls.children : {};
}

/** 类型名 → 容器子键表（未声明/非容器 = null）。 */
function typeChildrenOf(types, name) {
  if (!isPlainObject(types)) return null;
  const raw = types[name];
  if (raw === undefined) return null;
  const cls = classifyRawDecl(raw);
  return cls !== null && cls.kind === "container" ? cls.children : null;
}

/** 数组声明的元素结构（引用类型内联；成环护断 = 空元素结构）。 */
function arrayElementOf(cls, types, typeStack) {
  if (cls.elementType !== undefined) {
    if (typeStack.includes(cls.elementType)) {
      return { children: {}, types, typeStack };
    }
    return {
      children: typeChildrenOf(types, cls.elementType) ?? {},
      types,
      typeStack: [...typeStack, cls.elementType],
    };
  }
  return { children: cls.elementChildren ?? {}, types, typeStack };
}

/** 原始声明子树内是否存在 number 末端（引用类型数组同样下探；成环护断）。 */
function hasNumberTerminal(raw, types, typeStack) {
  const cls = classifyRawDecl(raw);
  if (cls === null) return false;
  if (cls.kind === "terminal") return cls.valueType === "number";
  if (cls.kind === "container") {
    return Object.values(cls.children).some((child) => hasNumberTerminal(child, types, typeStack));
  }
  const element = arrayElementOf(cls, types, typeStack);
  return Object.values(element.children).some((child) =>
    hasNumberTerminal(child, element.types, element.typeStack),
  );
}

/** 容器子键 → 菜单项序列（prefix = 到该容器为止的完整路径）。 */
function childrenItems(children, prefix, types, typeStack) {
  const items = [];
  for (const [key, raw] of Object.entries(children)) {
    const cls = classifyRawDecl(raw);
    if (cls === null) continue;
    if (cls.kind === "terminal") {
      // inputs/effects 都要求 number 末端；其余类型不暴露（避免选中即 400）
      if (cls.valueType !== "number") continue;
      items.push({ kind: "endpoint", label: key, path: `${prefix}.${key}` });
      continue;
    }
    if (cls.kind === "container") {
      const kids = childrenItems(cls.children, `${prefix}.${key}`, types, typeStack);
      if (kids.length > 0) items.push({ kind: "branch", label: key, children: kids });
      continue;
    }
    const element = arrayElementOf(cls, types, typeStack);
    if (!Object.values(element.children).some((child) =>
      hasNumberTerminal(child, element.types, element.typeStack),
    )) {
      continue;
    }
    items.push({
      kind: "array",
      label: `${key}[…]`,
      prefix: `${prefix}.${key}`,
      elementChildren: element.children,
      types: element.types,
      typeStack: element.typeStack,
    });
  }
  return items;
}

/**
 * 构建动作路径选择树。
 * @param {object} [template] 变量模板原始声明树（vars-template 原始形状）
 * @param {unknown} [template.world] 世界作者声明子树
 * @param {unknown} [template.character] 角色作者声明子树（系统分支不在其中）
 * @param {unknown} [template.types] 结构化数组的类型别名注册表
 * @returns {Array<object>} 顶层「世界」「角色」两个菜单分支
 */
export function buildActionPathMenu({ world, character, types } = {}) {
  const typeMap = isPlainObject(types) ? types : {};
  // time 是系统时间分支：世界根第一层排除（其余容器同名不影响）
  const worldChildren = Object.fromEntries(
    Object.entries(containerChildrenOf(world)).filter(([key]) => key !== "time"),
  );
  const worldBranch = {
    kind: "branch",
    label: "世界",
    children: childrenItems(worldChildren, "world", typeMap, []),
  };

  const charChildren = containerChildrenOf(character);
  const roleBranches = ACTION_ROLE_ROOTS.map(({ role, label }) => ({
    kind: "branch",
    role,
    label,
    children: childrenItems(charChildren, `characters.${role}.vars`, typeMap, []),
  }));

  return [worldBranch, { kind: "branch", label: "角色", children: roleBranches }];
}

/** 数组层节点按数字下标展开元素结构子级；通配/非法下标抛错（动作路径禁止 [*]）。 */
export function expandActionArray(node, segment) {
  if (!isPlainObject(node) || node.kind !== "array") {
    throw new Error("不是动作路径的数组层节点");
  }
  const seg = typeof segment === "string" ? segment.trim() : "";
  if (!/^\d+$/.test(seg)) {
    throw new Error("动作路径需要具体数字下标（如 0）；不支持通配 [*]");
  }
  return childrenItems(
    isPlainObject(node.elementChildren) ? node.elementChildren : {},
    `${node.prefix}[${seg}]`,
    isPlainObject(node.types) ? node.types : {},
    Array.isArray(node.typeStack) ? node.typeStack : [],
  );
}

/** 末端节点 → 完整路径文本；容器/数组节点 = null（选定动作必须有具体末端）。 */
export function actionPathOf(node) {
  return isPlainObject(node) && node.kind === "endpoint" && typeof node.path === "string"
    ? node.path
    : null;
}

/**
 * 路径文本 → 段序列（复用变量路径语法；供编辑器校验手输路径）。
 * 非法路径抛错；`*` 段由调用方按动作口径拒绝。
 */
export function actionPathSegments(path) {
  return splitVarPath(path);
}
