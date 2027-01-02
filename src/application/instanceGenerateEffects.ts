/**
 * 模板类型驱动的通用结构化实例生成纯逻辑模块（application 层，纯内存校验/落盘产标准 VarChange[]）。
 *
 * 职责：
 * 1. summarizeTypeSchema：按 vars-template 的 types 定义递归摘要目标类型（及允许嵌套类型）的
 *    字段名、值类型、必填、只读派生（derived）、active_when 与容量/封闭键约束，带防环保护；
 * 2. resolveGenerateTarget：校验目标路径（双根 world.* / characters.<cid>.*）、自定义类型兼容性、
 *    写入模式（append/set）、关联情境角色 ownerCid 与防重列表；
 * 3. validateGeneratedInstances：零副作用预检生成结果（数量、递归 normalizeInstance +
 *    validateRequiredNodes、allowed_nested_types 非空拦截、可选 ActionDefinition 编译与作用域唯一性）；
 * 4. applyGeneratedInstances：经 writeVars（program 通道）一次性落盘并附带写入私有/公共动作，
 *    产出可逆 VarChange[] 并触发同根从动级联。
 */
import type { InstanceGenerationPackage } from "../agents/skill.js";
import {
  ActionDefinitionSchema,
  assertActionScopeNameUnique,
  compileCharacterActions,
  compileWorldActions,
  type ActionDefinition,
} from "../truth/actionsStore.js";
import { normalizeCid } from "../truth/identity.js";
import { compileCharacterSkills } from "../truth/skillsStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import { getByPath, type VarChange } from "../truth/varChanges.js";
import { varWriteDepsOf, writeVars, type VarWriteRequest } from "../truth/varWrite.js";
import type { GenerateOpRequest } from "../types.js";
import {
  assertDynamicKeyName,
  dotPathOf,
  parseAbsPath,
  resolveAbsPath,
  type AbsPathSegment,
  type ArrayDecl,
  type ContainerDecl,
  type DeclNode,
  type MapDecl,
  type VarsTemplate,
} from "../vars/template.js";
import {
  INSTANCE_META_KEYS,
  isTerminalInstance,
  normalizeInstance,
  validateRequiredNodes,
} from "../vars/tree.js";

export type GenerateTargetKind = "array" | "map" | "container" | "map_entry" | "array_slot";

export interface ResolvedGenerateTarget {
  root: "world" | "character";
  targetPath: string;
  relPath: string;
  targetCid?: string | undefined;
  ownerCid?: string | undefined;
  mode: "append" | "set";
  expectedCount: number;
  targetKind: GenerateTargetKind;
  decl: DeclNode;
  elementDecl: ContainerDecl;
  targetTypeDecl: ContainerDecl;
  leafKey?: string | undefined;
  slotIndex?: number | undefined;
  parentArrayAbsPath?: string | undefined;
  parentArrayRelPath?: string | undefined;
  actionOwnerCid?: string | undefined;
  existingNames: readonly string[];
  allowSys: boolean;
  ownerRoot: unknown;
}

export interface ValidatedGeneratedItem {
  normalized: Record<string, unknown>;
  key?: string | undefined;
  action?: ActionDefinition | undefined;
}

export interface AppliedGeneratedItemMeta {
  path: string;
  key?: string;
  actionId?: string;
}

const BLOCKED_WORLD_TOP_KEYS = new Set(["time", "directives", "incident"]);
const BLOCKED_CHAR_TOP_KEYS = new Set([
  "workingset",
  "pending_invitation",
  "level",
  "location",
  "initiative",
  "tools",
  "relations",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEntryLabel(raw: unknown): string | undefined {
  if (!isPlainObject(raw)) return undefined;
  for (const key of ["name", "title", "id"] as const) {
    const field = raw[key];
    const val = isTerminalInstance(field) ? field.value : field;
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return undefined;
}

function collectExistingNamesFromArray(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const label = readEntryLabel(item);
    if (label !== undefined && !seen.has(label)) {
      seen.add(label);
      names.push(label);
    }
  }
  return names;
}

function collectExistingNamesFromMap(mapObj: unknown): string[] {
  if (!isPlainObject(mapObj)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const [k, v] of Object.entries(mapObj)) {
    if (INSTANCE_META_KEYS.has(k)) continue;
    if (!seen.has(k)) {
      seen.add(k);
      names.push(k);
    }
    const label = readEntryLabel(v);
    if (label !== undefined && !seen.has(label)) {
      seen.add(label);
      names.push(label);
    }
  }
  return names;
}

/** 递归比对两个声明节点结构是否兼容（用于内联数组/容器与命名类型的结构对拍）。 */
function areDeclNodesCompatible(a: DeclNode, b: DeclNode): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "terminal" && b.kind === "terminal") {
    return a.valueType === b.valueType;
  }
  if (a.kind === "array" && b.kind === "array") {
    if (a.typeName !== undefined && b.typeName !== undefined && a.typeName !== b.typeName) return false;
    return areContainerDeclsCompatible(a.element, b.element);
  }
  if (a.kind === "map" && b.kind === "map") {
    if (a.typeName !== undefined && b.typeName !== undefined && a.typeName !== b.typeName) return false;
    return areContainerDeclsCompatible(a.element, b.element);
  }
  if (a.kind === "container" && b.kind === "container") {
    return areContainerDeclsCompatible(a, b);
  }
  return false;
}

function areContainerDeclsCompatible(a: ContainerDecl, b: ContainerDecl): boolean {
  const keysA = Object.keys(a.children);
  const keysB = Object.keys(b.children);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    const childA = a.children[key];
    const childB = b.children[key];
    if (childA === undefined || childB === undefined) return false;
    if (!areDeclNodesCompatible(childA, childB)) return false;
  }
  return true;
}

/**
 * 递归生成目标自定义类型的模板 Schema 摘要文本（防环 + 白名单指引 + 标注 required/derived/active_when）。
 */
export function summarizeTypeSchema(
  typeName: string,
  template: VarsTemplate,
  allowedNestedTypes?: readonly string[],
): string {
  if (!Object.hasOwn(template.types, typeName) || template.types[typeName] === undefined) {
    const available = Object.keys(template.types).sort().join("、") || "（无）";
    throw new Error(`目标自定义类型 "${typeName}" 不存在于当前变量模板的 types 定义中（可用类型：${available}）`);
  }
  if (allowedNestedTypes !== undefined) {
    for (const nested of allowedNestedTypes) {
      if (!Object.hasOwn(template.types, nested) || template.types[nested] === undefined) {
        throw new Error(`allowed_nested_types 包含未声明的自定义类型 "${nested}"`);
      }
    }
  }
  const hasWhitelist = allowedNestedTypes !== undefined && allowedNestedTypes.length > 0;
  const allowedSet = hasWhitelist ? new Set(allowedNestedTypes) : undefined;
  const lines: string[] = [`类型 "${typeName}" Schema：`];
  if (hasWhitelist) {
    lines.push(`允许嵌套类型白名单：[${allowedNestedTypes!.join(", ")}]`);
  }

  const expandedTypes = new Set<string>([typeName]);
  const walkContainer = (
    decl: ContainerDecl,
    indent: string,
    ancestors: ReadonlySet<string>,
  ): void => {
    const entries = Object.entries(decl.children);
    if (entries.length === 0) {
      lines.push(`${indent}（空对象 {}）`);
      return;
    }
    for (const [key, child] of entries) {
      const flags: string[] = [child.required === true ? "required" : "optional"];
      if (child.kind !== "terminal" && child.activeWhen !== undefined) {
        flags.push(`active_when="${child.activeWhen}"`);
      }
      if (child.kind === "terminal") {
        if (child.nullable === true) flags.push("nullable");
        if (child.formula !== undefined) {
          flags.push("derived(只读派生，程序自动计算，勿手动填写)");
        }
        lines.push(`${indent}- ${key}: ${child.valueType} [${flags.join(", ")}]`);
        continue;
      }
      if (child.kind === "container") {
        lines.push(`${indent}- ${key}: object [${flags.join(", ")}]`);
        walkContainer(child, `${indent}  `, ancestors);
        continue;
      }
      if (child.kind === "array") {
        const typeLabel = child.typeName ?? "inline";
        const extra: string[] = [...flags];
        if (child.category !== undefined) extra.push(`category="${child.category}"`);
        if (child.maxItems !== undefined) extra.push(`maxItems=${child.maxItems}`);
        const disallowed =
          allowedSet !== undefined && child.typeName !== undefined && !allowedSet.has(child.typeName);
        if (disallowed) extra.push("不在白名单内：请保持空数组 []");
        lines.push(`${indent}- ${key}: array<${typeLabel}> [${extra.join(", ")}]`);
        if (!disallowed) {
          if (child.typeName !== undefined) {
            if (ancestors.has(child.typeName)) {
              lines.push(`${indent}  （循环引用类型 ${child.typeName}，已省略展开）`);
            } else if (expandedTypes.has(child.typeName)) {
              lines.push(`${indent}  （结构同类型 ${child.typeName}）`);
            } else {
              expandedTypes.add(child.typeName);
              const nextAncestors = new Set(ancestors);
              nextAncestors.add(child.typeName);
              walkContainer(child.element, `${indent}  `, nextAncestors);
            }
          } else {
            walkContainer(child.element, `${indent}  `, ancestors);
          }
        }
        continue;
      }
      const typeLabel = child.typeName ?? "inline";
      const extra: string[] = [...flags];
      if (child.keys !== undefined) extra.push(`keys=[${child.keys.join(", ")}]`);
      else extra.push("开放动态键");
      const disallowed =
        allowedSet !== undefined && child.typeName !== undefined && !allowedSet.has(child.typeName);
      if (disallowed) extra.push("不在白名单内：请保持空对象 {}");
      lines.push(`${indent}- ${key}: map<${typeLabel}> [${extra.join(", ")}]`);
      if (!disallowed) {
        if (child.typeName !== undefined) {
          if (ancestors.has(child.typeName)) {
            lines.push(`${indent}  （循环引用类型 ${child.typeName}，已省略展开）`);
          } else if (expandedTypes.has(child.typeName)) {
            lines.push(`${indent}  （结构同类型 ${child.typeName}）`);
          } else {
            expandedTypes.add(child.typeName);
            const nextAncestors = new Set(ancestors);
            nextAncestors.add(child.typeName);
            walkContainer(child.element, `${indent}  `, nextAncestors);
          }
        } else {
          walkContainer(child.element, `${indent}  `, ancestors);
        }
      }
    }
  };

  walkContainer(template.types[typeName]!, "", new Set([typeName]));
  return lines.join("\n");
}

function segmentKey(seg: AbsPathSegment): string {
  if (seg.kind === "key") return seg.key;
  if (seg.kind === "index") return String(seg.index);
  return "*";
}

function parentDeclOf(
  rootDecl: ContainerDecl,
  relSegments: readonly AbsPathSegment[],
): DeclNode {
  let cursor: DeclNode = rootDecl;
  for (const segment of relSegments.slice(0, -1)) {
    if (cursor.kind === "array" || cursor.kind === "map") {
      cursor = cursor.element;
      continue;
    }
    if (cursor.kind === "container") {
      cursor = cursor.children[segmentKey(segment)]!;
      continue;
    }
    break;
  }
  return cursor;
}

function assertElementDeclMatchesType(
  declTypeName: string | undefined,
  elementDecl: ContainerDecl,
  expectedTypeName: string,
  expectedTypeDecl: ContainerDecl,
  targetPath: string,
): void {
  if (declTypeName !== undefined) {
    if (declTypeName !== expectedTypeName) {
      throw new Error(
        `目标路径 "${targetPath}" 声明类型为 "${declTypeName}"，与请求的 type_name "${expectedTypeName}" 不匹配`,
      );
    }
    return;
  }
  if (elementDecl !== expectedTypeDecl && !areContainerDeclsCompatible(elementDecl, expectedTypeDecl)) {
    throw new Error(`目标路径 "${targetPath}" 的结构声明与类型 "${expectedTypeName}" 不兼容`);
  }
}

/**
 * 解析并校验生成目标路径、写入模式、关联情境角色与既有条目防重名列表。
 */
export function resolveGenerateTarget(
  truth: TruthStores,
  op: GenerateOpRequest,
  parsedSys: ParsedSys,
): ResolvedGenerateTarget {
  const template = parsedSys.template;
  const targetTypeDecl = template.types[op.type_name];
  if (!Object.hasOwn(template.types, op.type_name) || targetTypeDecl === undefined) {
    throw new Error(`目标自定义类型 "${op.type_name}" 不存在于当前变量模板的 types 定义中`);
  }
  if (op.allowed_nested_types !== undefined) {
    for (const nested of op.allowed_nested_types) {
      if (!Object.hasOwn(template.types, nested) || template.types[nested] === undefined) {
        throw new Error(`allowed_nested_types 包含未声明的自定义类型 "${nested}"`);
      }
    }
  }

  const abs = parseAbsPath(op.target_path);
  if (abs.root !== "world" && abs.root !== "characters") {
    throw new Error(`target_path "${op.target_path}" 只允许 world.<路径> 或 characters.<cid>.<路径>`);
  }
  if (abs.segments.some((seg) => seg.kind === "wildcard")) {
    throw new Error(`target_path "${op.target_path}" 不允许包含 [*] 通配`);
  }

  const decl = resolveAbsPath(abs.root, abs.segments, template, { allowWildcard: false });
  if (decl.kind === "terminal") {
    throw new Error(`target_path "${op.target_path}" 指向末端字段（${decl.valueType}），不能作为自定义类型生成目标`);
  }

  let root: "world" | "character";
  let targetCid: string | undefined;
  let ownerCid: string | undefined;
  let relSegments: readonly AbsPathSegment[];
  let relPath: string;
  let rootTree: Record<string, unknown>;
  let rootDecl: ContainerDecl;

  if (abs.root === "characters") {
    root = "character";
    const [cidSeg, ...rest] = abs.segments;
    if (cidSeg === undefined || cidSeg.kind !== "key" || rest.length === 0) {
      throw new Error(`target_path "${op.target_path}" 必须包含具体的角色 CID 与相对路径`);
    }
    targetCid = normalizeCid(cidSeg.key);
    if (truth.characters.trees()[targetCid] === undefined) {
      throw new Error(`target_path 指向不存在的角色 "${targetCid}"`);
    }
    if (op.owner_cid !== undefined) {
      const explicitOwner = normalizeCid(op.owner_cid);
      if (explicitOwner !== targetCid) {
        throw new Error(`owner_cid "${explicitOwner}" 与 target_path 所属角色 "${targetCid}" 矛盾`);
      }
    }
    ownerCid = targetCid;
    relSegments = rest;
    relPath = dotPathOf(rest);
    const topKey = segmentKey(rest[0]!);
    if (BLOCKED_CHAR_TOP_KEYS.has(topKey)) {
      throw new Error(`target_path "${op.target_path}" 指向系统调度分支 "${topKey}"，不允许通过实例生成写入`);
    }
    rootTree = truth.characters.tree(targetCid);
    rootDecl = template.character;
  } else {
    root = "world";
    if (abs.segments.length === 0) {
      throw new Error(`target_path "${op.target_path}" 缺少 world 根内路径`);
    }
    if (op.owner_cid !== undefined) {
      ownerCid = normalizeCid(op.owner_cid);
      if (truth.characters.trees()[ownerCid] === undefined) {
        throw new Error(`owner_cid 指向不存在的角色 "${ownerCid}"`);
      }
    }
    relSegments = abs.segments;
    relPath = dotPathOf(abs.segments);
    const topKey = segmentKey(abs.segments[0]!);
    if (BLOCKED_WORLD_TOP_KEYS.has(topKey)) {
      throw new Error(`target_path "${op.target_path}" 指向系统分支 "${topKey}"，不允许通过实例生成写入`);
    }
    rootTree = truth.world.world;
    rootDecl = template.world;
  }

  const targetPath = root === "world" ? `world.${relPath}` : `characters.${targetCid!}.${relPath}`;
  const expectedCount = op.count ?? 1;
  const currentValue = getByPath(rootTree, relPath);

  let mode: "append" | "set";
  let targetKind: GenerateTargetKind;
  let elementDecl: ContainerDecl;
  let leafKey: string | undefined;
  let slotIndex: number | undefined;
  let parentArrayAbsPath: string | undefined;
  let parentArrayRelPath: string | undefined;
  let existingNames: string[] = [];

  if (decl.kind === "array") {
    mode = op.mode ?? "append";
    if (mode !== "append") {
      throw new Error(`目标路径 "${targetPath}" 是结构化数组，仅支持 mode="append"（指定槽位请用下标路径）`);
    }
    assertElementDeclMatchesType(decl.typeName, decl.element, op.type_name, targetTypeDecl, targetPath);
    targetKind = "array";
    elementDecl = decl.element;
    existingNames = collectExistingNamesFromArray(currentValue);
  } else if (decl.kind === "map") {
    mode = op.mode ?? "set";
    if (mode !== "set") {
      throw new Error(`目标路径 "${targetPath}" 是键值映射，仅支持 mode="set"`);
    }
    assertElementDeclMatchesType(decl.typeName, decl.element, op.type_name, targetTypeDecl, targetPath);
    targetKind = "map";
    elementDecl = decl.element;
    existingNames = collectExistingNamesFromMap(currentValue);
  } else {
    mode = op.mode ?? "set";
    if (mode !== "set") {
      throw new Error(`目标路径 "${targetPath}" 是容器/槽位节点，仅支持 mode="set"`);
    }
    if (expectedCount !== 1) {
      throw new Error(`写入单个容器或槽位 "${targetPath}" 时 count 必须为 1（收到 ${expectedCount}）`);
    }
    elementDecl = decl;
    const parent = parentDeclOf(rootDecl, relSegments);
    const lastSeg = relSegments[relSegments.length - 1]!;
    if (parent.kind === "map") {
      assertElementDeclMatchesType(parent.typeName, decl, op.type_name, targetTypeDecl, targetPath);
      targetKind = "map_entry";
      leafKey = segmentKey(lastSeg);
      const parentRel = dotPathOf(relSegments.slice(0, -1));
      existingNames = collectExistingNamesFromMap(getByPath(rootTree, parentRel));
    } else if (parent.kind === "array") {
      assertElementDeclMatchesType(parent.typeName, decl, op.type_name, targetTypeDecl, targetPath);
      targetKind = "array_slot";
      slotIndex = lastSeg.kind === "index" ? lastSeg.index : Number(segmentKey(lastSeg));
      parentArrayRelPath = dotPathOf(relSegments.slice(0, -1));
      parentArrayAbsPath =
        root === "world" ? `world.${parentArrayRelPath}` : `characters.${targetCid!}.${parentArrayRelPath}`;
      const rawArr = getByPath(rootTree, parentArrayRelPath);
      const arr = Array.isArray(rawArr) ? rawArr : [];
      if (slotIndex > arr.length) {
        throw new Error(`数组槽位下标 [${slotIndex}] 越界（当前长度 ${arr.length}，路径 "${targetPath}"）`);
      }
      existingNames = collectExistingNamesFromArray(arr);
    } else {
      assertElementDeclMatchesType(undefined, decl, op.type_name, targetTypeDecl, targetPath);
      targetKind = "container";
      const currentLabel = readEntryLabel(currentValue);
      existingNames = currentLabel !== undefined ? [currentLabel] : [];
    }
  }

  const actionOwnerCid = ownerCid;
  if (op.with_action === true) {
    if (relPath === "actions") {
      throw new Error(`目标路径 "${targetPath}" 本身就是动作目录，无需再开启 with_action`);
    }
    const actionsDecl =
      actionOwnerCid !== undefined ? template.character.children["actions"] : template.world.children["actions"];
    if (actionsDecl === undefined || actionsDecl.kind !== "array") {
      const scopeLabel = actionOwnerCid !== undefined ? `characters.${actionOwnerCid}.actions` : "world.actions";
      throw new Error(`当前变量模板未声明 ${scopeLabel}，无法附带 action`);
    }
  }

  return {
    root,
    targetPath,
    relPath,
    targetCid,
    ownerCid,
    mode,
    expectedCount,
    targetKind,
    decl,
    elementDecl,
    targetTypeDecl,
    leafKey,
    slotIndex,
    parentArrayAbsPath,
    parentArrayRelPath,
    actionOwnerCid,
    existingNames,
    allowSys: root === "character",
    ownerRoot: rootTree,
  };
}

function assertAllowedNestedTypes(
  decl: ContainerDecl,
  node: unknown,
  allowedSet: ReadonlySet<string>,
  atPath: string,
): void {
  if (!isPlainObject(node)) return;
  for (const [key, childDecl] of Object.entries(decl.children)) {
    const childVal = node[key];
    if (childVal === undefined) continue;
    const childPath = `${atPath}.${key}`;
    if (childDecl.kind === "container") {
      assertAllowedNestedTypes(childDecl, childVal, allowedSet, childPath);
      continue;
    }
    if (childDecl.kind === "array") {
      if (!Array.isArray(childVal) || childVal.length === 0) continue;
      if (childDecl.typeName !== undefined && !allowedSet.has(childDecl.typeName)) {
        throw new Error(
          `嵌套字段 "${childPath}" 引用了不在 allowed_nested_types 白名单内的自定义类型 "${childDecl.typeName}"（白名单：${[...allowedSet].join("、")}）`,
        );
      }
      childVal.forEach((el, idx) => {
        assertAllowedNestedTypes(childDecl.element, el, allowedSet, `${childPath}[${idx}]`);
      });
      continue;
    }
    if (childDecl.kind === "map") {
      if (!isPlainObject(childVal)) continue;
      const entries = Object.entries(childVal).filter(([k]) => !INSTANCE_META_KEYS.has(k));
      if (entries.length === 0) continue;
      if (childDecl.typeName !== undefined && !allowedSet.has(childDecl.typeName)) {
        throw new Error(
          `嵌套字段 "${childPath}" 引用了不在 allowed_nested_types 白名单内的自定义类型 "${childDecl.typeName}"（白名单：${[...allowedSet].join("、")}）`,
        );
      }
      for (const [k, v] of entries) {
        assertAllowedNestedTypes(childDecl.element, v, allowedSet, `${childPath}.${k}`);
      }
    }
  }
}

/**
 * 零副作用预检生成结果（供结构化 activation retry 通道调用）：
 * 数量、递归 normalizeInstance + validateRequiredNodes、白名单拦截、分类/容量校验与动作编译唯一性校验。
 */
export function validateGeneratedInstances(
  truth: TruthStores,
  op: GenerateOpRequest,
  pkg: InstanceGenerationPackage,
  parsedSys: ParsedSys,
): ValidatedGeneratedItem[] {
  const resolved = resolveGenerateTarget(truth, op, parsedSys);
  if (pkg.items.length < resolved.expectedCount) {
    throw new Error(`生成实例数量不足：要求 ${resolved.expectedCount} 条，实际返回 ${pkg.items.length} 条`);
  }
  const entries = pkg.items.slice(0, resolved.expectedCount);
  const deps = varWriteDepsOf(parsedSys, new Set(Object.keys(truth.characters.all())));
  const allowedNestedSet =
    op.allowed_nested_types !== undefined && op.allowed_nested_types.length > 0
      ? new Set(op.allowed_nested_types)
      : undefined;

  const existingLen =
    resolved.targetKind === "array"
      ? (() => {
          const raw =
            resolved.root === "world"
              ? getByPath(truth.world.world, resolved.relPath)
              : getByPath(truth.characters.tree(resolved.targetCid!), resolved.relPath);
          return Array.isArray(raw) ? raw.length : 0;
        })()
      : 0;

  if (resolved.decl.kind === "array" && resolved.decl.maxItems !== undefined) {
    if (existingLen + resolved.expectedCount > resolved.decl.maxItems) {
      throw new Error(
        `数组 "${resolved.targetPath}" 当前 ${existingLen} 项，追加 ${resolved.expectedCount} 项将超出容量上限 ${resolved.decl.maxItems}`,
      );
    }
  }

  const batchMapKeys = new Set<string>();
  const batchActionIds = new Set<string>();
  const batchActionNames = new Set<string>();
  const validated: ValidatedGeneratedItem[] = [];

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.action !== undefined && op.with_action !== true) {
      throw new Error(`未开启 with_action 时不得附带 action（第 ${index + 1} 项）`);
    }

    let key: string | undefined;
    let itemPath = resolved.targetPath;
    if (resolved.targetKind === "map") {
      if (entry.key === undefined || entry.key.trim() === "") {
        throw new Error(`目标路径 "${resolved.targetPath}" 为键值映射，第 ${index + 1} 项必须提供非空 key`);
      }
      key = entry.key;
      assertDynamicKeyName(key, resolved.targetPath);
      const mapDecl = resolved.decl as MapDecl;
      if (mapDecl.keys !== undefined && !mapDecl.keys.includes(key)) {
        throw new Error(
          `第 ${index + 1} 项的 key "${key}" 不在映射封闭键表 [${mapDecl.keys.join("、")}] 内`,
        );
      }
      if (batchMapKeys.has(key)) {
        throw new Error(`本批生成结果的映射键 "${key}" 重复`);
      }
      batchMapKeys.add(key);
      itemPath = `${resolved.targetPath}.${key}`;
    } else if (resolved.targetKind === "map_entry") {
      key = resolved.leafKey;
    } else if (resolved.targetKind === "array") {
      itemPath = `${resolved.targetPath}[${existingLen + index}]`;
    }

    const normalized = normalizeInstance(
      entry.instance,
      resolved.elementDecl,
      itemPath,
      deps,
      resolved.allowSys,
    ) as Record<string, unknown>;
    validateRequiredNodes(itemPath, resolved.elementDecl, normalized, {
      ownerRoot: resolved.ownerRoot,
      worldRoot: truth.world.world,
    });

    if (allowedNestedSet !== undefined) {
      assertAllowedNestedTypes(resolved.elementDecl, normalized, allowedNestedSet, itemPath);
    }

    if (resolved.decl.kind === "array" && resolved.decl.category !== undefined) {
      const catField = normalized["category"];
      const catVal = isTerminalInstance(catField) ? catField.value : undefined;
      if (catVal !== resolved.decl.category) {
        throw new Error(
          `分类数组 "${resolved.targetPath}" 的成员 category 必须等于 "${resolved.decl.category}"（第 ${index + 1} 项）`,
        );
      }
    }

    let action: ActionDefinition | undefined;
    if (entry.action !== undefined) {
      action = ActionDefinitionSchema.parse(entry.action);
      if (batchActionIds.has(action.id)) {
        throw new Error(`本批生成的动作 id "${action.id}" 重复`);
      }
      if (batchActionNames.has(action.name)) {
        throw new Error(`本批生成的动作 name "${action.name}" 重复`);
      }
      batchActionIds.add(action.id);
      batchActionNames.add(action.name);
    }

    validated.push({
      normalized,
      ...(key !== undefined ? { key } : {}),
      ...(action !== undefined ? { action } : {}),
    });
  }

  // 若直接生成到技能或动作约定数组，提前跑一次领域编译校验以触发重试
  if (resolved.root === "character" && resolved.relPath === "skills") {
    const vars = truth.characters.get(resolved.targetCid!).vars;
    const existingSkills = Array.isArray(vars["skills"]) ? (vars["skills"] as unknown[]) : [];
    compileCharacterSkills(
      { ...vars, skills: [...existingSkills, ...validated.map((v) => v.normalized)] },
      parsedSys.template,
      resolved.targetPath,
    );
  }
  if (resolved.relPath === "actions") {
    if (resolved.root === "character") {
      const cid = resolved.targetCid!;
      const vars = truth.characters.get(cid).vars;
      const existingActions = Array.isArray(vars["actions"]) ? (vars["actions"] as unknown[]) : [];
      const privateSet = compileCharacterActions(
        { ...vars, actions: [...existingActions, ...validated.map((v) => v.normalized)] },
        parsedSys.template,
        resolved.targetPath,
        parsedSys.abilitiesRegistry,
        truth.world.world,
      );
      const publicSet = compileWorldActions(
        truth.world.world,
        parsedSys.template,
        parsedSys.abilitiesRegistry,
      );
      assertActionScopeNameUnique(publicSet, privateSet, resolved.targetPath);
    } else {
      const existingActions = Array.isArray(truth.world.world["actions"])
        ? (truth.world.world["actions"] as unknown[])
        : [];
      const publicSet = compileWorldActions(
        { ...truth.world.world, actions: [...existingActions, ...validated.map((v) => v.normalized)] },
        parsedSys.template,
        parsedSys.abilitiesRegistry,
      );
      for (const [cid, state] of Object.entries(truth.characters.all())) {
        const privateSet = compileCharacterActions(
          state.vars,
          parsedSys.template,
          `characters.${cid}.actions`,
          parsedSys.abilitiesRegistry,
          truth.world.world,
        );
        assertActionScopeNameUnique(publicSet, privateSet, `characters.${cid}.actions`);
      }
    }
  }

  const batchActions = validated.flatMap((v) => (v.action !== undefined ? [v.action] : []));
  if (batchActions.length > 0) {
    if (resolved.actionOwnerCid !== undefined) {
      const ownerCid = resolved.actionOwnerCid;
      const ownerVars = truth.characters.get(ownerCid).vars;
      const existingPrivate = Array.isArray(ownerVars["actions"])
        ? (ownerVars["actions"] as unknown[])
        : [];
      const privateSet = compileCharacterActions(
        { ...ownerVars, actions: [...existingPrivate, ...batchActions] },
        parsedSys.template,
        `characters.${ownerCid}.actions`,
        parsedSys.abilitiesRegistry,
        truth.world.world,
      );
      const publicSet = compileWorldActions(
        truth.world.world,
        parsedSys.template,
        parsedSys.abilitiesRegistry,
      );
      assertActionScopeNameUnique(publicSet, privateSet, `characters.${ownerCid}.actions`);
      for (const action of batchActions) {
        if (publicSet.byId.has(action.id)) {
          throw new Error(
            `characters.${ownerCid}.actions 的动作 id "${action.id}" 与世界公共动作 id 冲突`,
          );
        }
      }
    } else {
      const existingWorld = Array.isArray(truth.world.world["actions"])
        ? (truth.world.world["actions"] as unknown[])
        : [];
      const publicSet = compileWorldActions(
        { ...truth.world.world, actions: [...existingWorld, ...batchActions] },
        parsedSys.template,
        parsedSys.abilitiesRegistry,
      );
      for (const [cid, state] of Object.entries(truth.characters.all())) {
        const privateSet = compileCharacterActions(
          state.vars,
          parsedSys.template,
          `characters.${cid}.actions`,
          parsedSys.abilitiesRegistry,
          truth.world.world,
        );
        assertActionScopeNameUnique(publicSet, privateSet, `characters.${cid}.actions`);
        for (const action of batchActions) {
          if (privateSet.byId.has(action.id)) {
            throw new Error(`world.actions 的动作 id "${action.id}" 与角色 ${cid} 私有动作 id 冲突`);
          }
        }
      }
    }
  }

  return validated;
}

/**
 * 纯函数预览投影：把已校验的生成条目映射为零副作用的预览返回形状（不落盘、不改真相）。
 */
export function previewGeneratedItems(
  validated: readonly ValidatedGeneratedItem[],
): Array<{ instance: Record<string, unknown>; action?: ActionDefinition; key?: string }> {
  return validated.map((item) => ({
    instance: structuredClone(item.normalized),
    ...(item.action !== undefined ? { action: structuredClone(item.action) } : {}),
    ...(item.key !== undefined ? { key: item.key } : {}),
  }));
}

/**
 * 确定性落盘已校验实例（及可选附带动作）：
 * 全部走 writeVars（program 通道），保证产出标准可逆 VarChange[] 并触发同根从动级联。
 */
export function applyGeneratedInstances(
  draft: TruthStores,
  op: GenerateOpRequest,
  validated: readonly ValidatedGeneratedItem[],
  parsedSys: ParsedSys,
): { items: AppliedGeneratedItemMeta[]; changes: VarChange[] } {
  const resolved = resolveGenerateTarget(draft, op, parsedSys);
  const deps = varWriteDepsOf(parsedSys, new Set(Object.keys(draft.characters.all())));
  const requests: VarWriteRequest[] = [];
  const items: AppliedGeneratedItemMeta[] = [];

  if (resolved.targetKind === "array") {
    const raw =
      resolved.root === "world"
        ? getByPath(draft.world.world, resolved.relPath)
        : getByPath(draft.characters.tree(resolved.targetCid!), resolved.relPath);
    const existing = Array.isArray(raw) ? raw : [];
    const nextArray = [...existing, ...validated.map((v) => v.normalized)];
    requests.push({ path: resolved.targetPath, op: "=", value: nextArray });
    validated.forEach((v, idx) => {
      items.push({
        path: `${resolved.targetPath}[${existing.length + idx}]`,
        ...(v.action !== undefined ? { actionId: v.action.id } : {}),
      });
    });
  } else if (resolved.targetKind === "map") {
    for (const v of validated) {
      const itemPath = `${resolved.targetPath}.${v.key!}`;
      requests.push({ path: itemPath, op: "=", value: v.normalized });
      items.push({
        path: itemPath,
        key: v.key!,
        ...(v.action !== undefined ? { actionId: v.action.id } : {}),
      });
    }
  } else if (resolved.targetKind === "map_entry") {
    const v = validated[0]!;
    requests.push({ path: resolved.targetPath, op: "=", value: v.normalized });
    items.push({
      path: resolved.targetPath,
      ...(resolved.leafKey !== undefined ? { key: resolved.leafKey } : {}),
      ...(v.action !== undefined ? { actionId: v.action.id } : {}),
    });
  } else if (resolved.targetKind === "array_slot") {
    const v = validated[0]!;
    const rawArr =
      resolved.root === "world"
        ? getByPath(draft.world.world, resolved.parentArrayRelPath!)
        : getByPath(draft.characters.tree(resolved.targetCid!), resolved.parentArrayRelPath!);
    const existingArr = Array.isArray(rawArr) ? rawArr : [];
    if (resolved.slotIndex! < existingArr.length) {
      requests.push({ path: resolved.targetPath, op: "=", value: v.normalized });
    } else {
      requests.push({
        path: resolved.parentArrayAbsPath!,
        op: "=",
        value: [...existingArr, v.normalized],
      });
    }
    items.push({
      path: resolved.targetPath,
      ...(v.action !== undefined ? { actionId: v.action.id } : {}),
    });
  } else {
    const v = validated[0]!;
    requests.push({ path: resolved.targetPath, op: "=", value: v.normalized });
    items.push({
      path: resolved.targetPath,
      ...(v.action !== undefined ? { actionId: v.action.id } : {}),
    });
  }

  const actionsToWrite = validated.flatMap((v) => (v.action !== undefined ? [v.action] : []));
  if (actionsToWrite.length > 0) {
    if (resolved.actionOwnerCid !== undefined) {
      const ownerCid = resolved.actionOwnerCid;
      const existingActions = Array.isArray(draft.characters.get(ownerCid).vars["actions"])
        ? (draft.characters.get(ownerCid).vars["actions"] as unknown[])
        : [];
      requests.push({
        path: `characters.${ownerCid}.actions`,
        op: "=",
        value: [...existingActions, ...actionsToWrite],
      });
    } else {
      const existingWorldActions = Array.isArray(draft.world.world["actions"])
        ? (draft.world.world["actions"] as unknown[])
        : [];
      requests.push({
        path: "world.actions",
        op: "=",
        value: [...existingWorldActions, ...actionsToWrite],
      });
    }
  }

  const changes = writeVars(draft, requests, "program", deps);
  return { items, changes };
}
