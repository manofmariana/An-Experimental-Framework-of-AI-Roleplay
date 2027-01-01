/**
 * 共享结构化变量操作（truth 层；纯内存变异，统一产出标准 VarChange[]）。
 *
 * - 结构化元素拷贝：按绝对真值路径读取数组元素 / 字典条目（支持 `[index]`、`[id=...]`、
 *   字典键），默认递归剥离源实例级 tags/detags 后深拷贝，支持 `as_ref` 稳定引用插入；
 *   目标为 `category` 时委托 insertByCategory，目标为数组节点时按 maxItems 与溢出策略
 *   追加整数组落账，目标为字典条目路径时直接 = 写入该键；
 * - 元素移除：数组元素（按末段 `[index]` / `[id=...]`）过滤删除后整数组 = 落账，或
 *   字典键删除后整字典 = 落账；
 * - 内容侧挂载 tags/detags/extend_tags 的增/删/替换；
 * - 同值幂等标量写辅助（= 且当前值相等时零落账）。
 *
 * 所有写路径最终经 writeVars / insertByCategory 落账，从动级联与回溯可逆性沿用同一通道。
 */
import type { TagChains, TagExtendInput } from "../tags/evaluate.js";
import { assertValidRefPath } from "../vars/refs.js";
import {
  parseAbsPath,
  resolveAbsPath,
  type ArrayDecl,
  type ContainerDecl,
  type DeclNode,
} from "../vars/template.js";
import {
  isShellInstance,
  isTerminalInstance,
  parseDetags,
  parseExtendTags,
  parseTagChains,
} from "../vars/tree.js";
import { insertByCategory, type CategoryInsertTarget } from "./varCategory.js";
import type { VarChange } from "./varChanges.js";
import {
  writeVars,
  type VarWriteDeps,
  type VarWriteStores,
  type WriteChannel,
} from "./varWrite.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 结构化元素拷贝请求。 */
export interface CopyVarElementSpec {
  fromPath: string;
  toPath: string;
  preserveTags?: boolean;
  asRef?: boolean;
  overflow?: "force-oldest" | "reject";
  categoryTarget?: { kind: "world" } | { kind: "character"; cid: string };
  channel?: WriteChannel;
}

/** 内容侧挂载变更请求。 */
export interface MutateContentTagsSpec {
  path: string;
  op: "add" | "remove" | "replace";
  channel: "tags" | "detags" | "extend_tags";
  /** tags: TagChains; detags: string[]; extend_tags: TagExtendInput */
  value: TagChains | string[] | TagExtendInput;
  writeChannel?: WriteChannel;
}

// ---------------------------------------------------------------------------
// 路径拆分与解析
// ---------------------------------------------------------------------------

type PathQualifier = { kind: "index"; index: number } | { kind: "id"; id: string };

interface RawPathToken {
  key: string;
  qualifier?: PathQualifier;
}

interface StablePart {
  kind: "key";
  key: string;
}

interface StableArrayPart {
  kind: "array";
  key: string;
  index: number;
  element: unknown;
}

type StablePartSpec = StablePart | StableArrayPart;

interface ResolvedPathInfo {
  rootKind: "world" | "character";
  cid?: string;
  prefix: string;
  rootTree: Record<string, unknown>;
  tokens: RawPathToken[];
  relSegments: string[];
  truthPath: string;
  finalNode: unknown;
  finalDecl: DeclNode;
  lastToken: RawPathToken;
  parentNode?: unknown;
  parentDecl?: DeclNode;
  parentPath: string;
  arrayPath?: string;
  arrayIndex?: number;
  arrayValue?: unknown[];
  stableParts: StablePartSpec[];
}

function splitPathTokens(path: string): RawPathToken[] {
  const rawParts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of path) {
    if (ch === "[") depth += 1;
    if (ch === "]") depth -= 1;
    if (depth < 0) throw new Error(`路径 "${path}" 的括号不匹配`);
    if (ch === "." && depth === 0) {
      rawParts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (depth !== 0) throw new Error(`路径 "${path}" 的括号不匹配`);
  rawParts.push(current);
  return rawParts.map((raw) => {
    if (raw === "") throw new Error(`路径 "${path}" 含空路径段`);
    const match = /^([^[\]]+)(?:\[([^\]]*)\])?$/.exec(raw);
    if (match === null) throw new Error(`路径 "${path}" 的段 "${raw}" 非法`);
    const key = match[1]!;
    const bracket = match[2];
    if (bracket === undefined) return { key };
    if (bracket === "*") throw new Error(`路径 "${path}" 不允许通配下标 [*]`);
    if (/^\d+$/.test(bracket)) {
      return { key, qualifier: { kind: "index", index: Number(bracket) } };
    }
    if (bracket.startsWith("id=")) {
      const id = bracket.slice("id=".length);
      if (id === "") throw new Error(`路径 "${path}" 的 [id=...] 不能为空`);
      return { key, qualifier: { kind: "id", id } };
    }
    throw new Error(`路径 "${path}" 含非法下标 "[${bracket}]"`);
  });
}

function joinTruthPath(prefix: string, segments: readonly string[]): string {
  return segments.length === 0 ? prefix : `${prefix}.${segments.join(".")}`;
}

/** 元素 id 值（外壳或原始标量）；取不到 = undefined。 */
function elementIdOf(element: unknown): string | undefined {
  if (!isPlainObject(element)) return undefined;
  const idField = element["id"];
  if (typeof idField === "string") return idField;
  if (typeof idField === "number") return String(idField);
  if (isPlainObject(idField)) {
    const value = (idField as { value?: unknown }).value;
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

function rootOfPath(
  stores: VarWriteStores,
  deps: VarWriteDeps,
  tokens: readonly RawPathToken[],
  path: string,
): {
  rootKind: "world" | "character";
  cid?: string;
  prefix: string;
  rootTree: Record<string, unknown>;
  rootDecl: ContainerDecl;
  rest: RawPathToken[];
} {
  const head = tokens[0];
  if (head === undefined || head.qualifier !== undefined) {
    throw new Error(`路径 "${path}" 缺少合法根段（world.* 或 characters.<cid>.*）`);
  }
  if (head.key === "world") {
    const world = stores.world;
    if (world === undefined) throw new Error(`world 路径需要世界根：${path}`);
    return {
      rootKind: "world",
      prefix: "world",
      rootTree: world.world,
      rootDecl: deps.template.world,
      rest: tokens.slice(1),
    };
  }
  if (head.key === "characters") {
    const characters = stores.characters;
    if (characters === undefined) throw new Error(`角色路径需要角色表：${path}`);
    const cidToken = tokens[1];
    if (
      cidToken === undefined ||
      cidToken.qualifier !== undefined ||
      cidToken.key === "" ||
      tokens.length < 3
    ) {
      throw new Error(`路径 "${path}" 缺少角色 CID 或根内相对路径`);
    }
    const cid = cidToken.key;
    if (characters.trees()[cid] === undefined) throw new Error(`路径 "${path}" 指向未知角色 ${cid}`);
    return {
      rootKind: "character",
      cid,
      prefix: `characters.${cid}`,
      rootTree: characters.tree(cid),
      rootDecl: deps.template.character,
      rest: tokens.slice(2),
    };
  }
  throw new Error(`路径 "${path}" 必须以 world. 或 characters.<cid>. 开头`);
}

function resolvePathInfo(
  stores: VarWriteStores,
  deps: VarWriteDeps,
  path: string,
): ResolvedPathInfo {
  const tokens = splitPathTokens(path);
  const root = rootOfPath(stores, deps, tokens, path);
  if (root.rest.length === 0) throw new Error(`路径 "${path}" 缺少根内段`);
  const relSegments: string[] = [];
  const stableParts: StablePartSpec[] = [];
  let currentNode: unknown = root.rootTree;
  let currentDecl: DeclNode = root.rootDecl;
  let parentNode: unknown = undefined;
  let parentDecl: DeclNode | undefined = undefined;
  let parentPath = root.prefix;
  let lastToken: RawPathToken = root.rest[0]!;
  let arrayPath: string | undefined;
  let arrayIndex: number | undefined;
  let arrayValue: unknown[] | undefined;

  for (const token of root.rest) {
    const segmentsBefore = [...relSegments];
    parentNode = currentNode;
    parentDecl = currentDecl;
    parentPath = joinTruthPath(root.prefix, segmentsBefore);
    lastToken = token;
    arrayPath = undefined;
    arrayIndex = undefined;
    arrayValue = undefined;

    if (currentDecl.kind === "terminal") {
      throw new Error(`路径 "${path}" 穿越末端（段 "${token.key}"）`);
    }
    let childDecl: DeclNode | undefined;
    if (currentDecl.kind === "array") {
      throw new Error(`路径 "${path}" 的数组层需要 [下标] 寻址（段 "${token.key}"）`);
    }
    if (currentDecl.kind === "map") {
      if (token.qualifier !== undefined) {
        throw new Error(`路径 "${path}" 的映射层不支持下标（段 "${token.key}"）`);
      }
      childDecl = currentDecl.element;
    } else {
      childDecl = currentDecl.children[token.key];
      if (childDecl === undefined) {
        throw new Error(`路径 "${path}" 不存在（第 "${token.key}" 段不在容器内）`);
      }
    }

    if (token.qualifier !== undefined) {
      if (currentDecl.kind !== "container") {
        throw new Error(`路径 "${path}" 的段 "${token.key}" 不能带下标`);
      }
      if (childDecl.kind !== "array") {
        throw new Error(`路径 "${path}" 的段 "${token.key}" 不是结构化数组，不能带下标`);
      }
      if (!isPlainObject(currentNode)) {
        throw new Error(`路径 "${path}" 的数组节点 "${token.key}" 不存在`);
      }
      const arrayRaw = currentNode[token.key];
      if (!Array.isArray(arrayRaw)) {
        throw new Error(`路径 "${path}" 的数组节点 "${token.key}" 不是数组`);
      }
      const array = arrayRaw as unknown[];
      let index: number;
      if (token.qualifier.kind === "index") {
        index = token.qualifier.index;
        if (index < 0 || index >= array.length) {
          throw new Error(`路径 "${path}" 的数组下标 ${index} 越界（当前长度 ${array.length}）`);
        }
      } else {
        const wanted = token.qualifier.id;
        index = array.findIndex((element) => elementIdOf(element) === wanted);
        if (index < 0) throw new Error(`路径 "${path}" 找不到 id 为 "${wanted}" 的数组元素`);
      }
      const element = array[index];
      const arrayPathHere = joinTruthPath(root.prefix, [...segmentsBefore, token.key]);
      arrayPath = arrayPathHere;
      arrayIndex = index;
      arrayValue = array;
      stableParts.push({ kind: "array", key: token.key, index, element });
      relSegments.push(token.key, String(index));
      currentNode = element;
      currentDecl = (childDecl as ArrayDecl).element;
      continue;
    }

    stableParts.push({ kind: "key", key: token.key });
    relSegments.push(token.key);
    if (currentDecl.kind === "map") {
      currentNode = isPlainObject(currentNode) ? (currentNode as Record<string, unknown>)[token.key] : undefined;
    } else {
      currentNode = isPlainObject(currentNode) ? (currentNode as Record<string, unknown>)[token.key] : undefined;
    }
    currentDecl = childDecl;
    if (currentDecl.kind === "array") {
      arrayPath = joinTruthPath(root.prefix, relSegments);
      arrayValue = Array.isArray(currentNode) ? (currentNode as unknown[]) : undefined;
    }
  }

  return {
    rootKind: root.rootKind,
    ...(root.cid !== undefined ? { cid: root.cid } : {}),
    prefix: root.prefix,
    rootTree: root.rootTree,
    tokens: root.rest,
    relSegments,
    truthPath: joinTruthPath(root.prefix, relSegments),
    finalNode: currentNode,
    finalDecl: currentDecl,
    lastToken,
    ...(parentNode !== undefined ? { parentNode } : {}),
    ...(parentDecl !== undefined ? { parentDecl } : {}),
    parentPath,
    ...(arrayPath !== undefined ? { arrayPath } : {}),
    ...(arrayIndex !== undefined ? { arrayIndex } : {}),
    ...(arrayValue !== undefined ? { arrayValue } : {}),
    stableParts,
  };
}

function stableRefPathOf(info: ResolvedPathInfo, fromPath: string): string {
  const parts: string[] = [];
  for (const part of info.stableParts) {
    if (part.kind === "key") {
      parts.push(part.key);
      continue;
    }
    const id = elementIdOf(part.element);
    if (id === undefined) {
      throw new Error(`路径 "${fromPath}" 的数组元素缺少 id，无法生成稳定 ref 路径`);
    }
    parts.push(`${part.key}[id=${id}]`);
  }
  const ref = info.rootKind === "world" ? `world.${parts.join(".")}` : parts.join(".");
  assertValidRefPath(ref, fromPath);
  return ref;
}

// ---------------------------------------------------------------------------
// 实例 TAG 剥离
// ---------------------------------------------------------------------------

/**
 * 递归深拷贝并剥离实例级 tags/detags/extend_tags：末端外壳保留 tags: []、删除 detags/extend_tags；
 * 容器对象删除 tags/detags/extend_tags 键；保留 value/formula/ref/active_when 及全部业务子字段。
 */
export function stripInstanceTags(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => stripInstanceTags(item));
  if (!isPlainObject(node)) return node;
  if (isShellInstance(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "tags" || key === "detags" || key === "extend_tags") continue;
      out[key] = key === "value" ? JSON.parse(JSON.stringify(value ?? null)) : stripInstanceTags(value);
    }
    out["tags"] = [];
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "tags" || key === "detags" || key === "extend_tags") continue;
    out[key] = stripInstanceTags(value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 结构化元素拷贝
// ---------------------------------------------------------------------------

function destinationArrayInfo(
  stores: VarWriteStores,
  deps: VarWriteDeps,
  toPath: string,
): { arrayDecl: ArrayDecl; current: unknown[] } | null {
  if (toPath.includes("[id=")) {
    throw new Error(`目标路径不支持 [id=...] 寻址（请直接写数组节点或字典条目）：${toPath}`);
  }
  const abs = parseAbsPath(toPath);
  let decl: DeclNode;
  try {
    decl = resolveAbsPath(abs.root, abs.segments, deps.template, { allowWildcard: false });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`目标路径 "${toPath}" 不可解析：${detail}`);
  }
  if (decl.kind !== "array") return null;
  let rootTree: Record<string, unknown>;
  let segments = abs.segments;
  if (abs.root === "world") {
    const world = stores.world;
    if (world === undefined) throw new Error(`world 目标需要世界根：${toPath}`);
    rootTree = world.world;
  } else if (abs.root === "characters") {
    const characters = stores.characters;
    if (characters === undefined) throw new Error(`角色目标需要角色表：${toPath}`);
    const cidSeg = segments[0];
    if (cidSeg === undefined || cidSeg.kind !== "key") {
      throw new Error(`目标路径 "${toPath}" 的 CID 段必须是具体角色键`);
    }
    const cid = cidSeg.key;
    if (characters.trees()[cid] === undefined) throw new Error(`目标路径 "${toPath}" 指向未知角色 ${cid}`);
    rootTree = characters.tree(cid);
    segments = segments.slice(1);
  } else {
    throw new Error(`目标路径 "${toPath}" 必须使用 world. 或 characters.<cid>.`);
  }
  let node: unknown = rootTree;
  for (const segment of segments) {
    if (!isPlainObject(node) && !Array.isArray(node)) {
      node = undefined;
      break;
    }
    const key = segment.kind === "key" ? segment.key : segment.kind === "index" ? String(segment.index) : "";
    node = (node as Record<string, unknown>)[key];
  }
  if (node !== undefined && !Array.isArray(node)) {
    throw new Error(`目标数组 "${toPath}" 的当前值不是数组`);
  }
  return { arrayDecl: decl, current: node === undefined ? [] : [...(node as unknown[])] };
}

/**
 * 拷贝一个结构化变量元素：默认深拷贝并剥离源实例级 TAG；asRef 插入稳定引用；目标可以是
 * category（委托按分类插入）、模板数组节点（容量/溢出后整数组 =）或字典条目路径（=）。
 */
export function copyVarElement(
  stores: VarWriteStores,
  spec: CopyVarElementSpec,
  deps: VarWriteDeps,
): VarChange[] {
  const channel: WriteChannel = spec.channel ?? "generic";
  const source = resolvePathInfo(stores, deps, spec.fromPath);
  if (source.finalNode === undefined) {
    throw new Error(`拷贝源不存在：${spec.fromPath}`);
  }
  let value: unknown;
  if (spec.asRef === true) {
    value = { ref: stableRefPathOf(source, spec.fromPath) };
  } else {
    value = JSON.parse(JSON.stringify(source.finalNode));
    if (spec.preserveTags !== true) value = stripInstanceTags(value);
  }

  if (spec.toPath === "category") {
    const target: CategoryInsertTarget =
      spec.categoryTarget !== undefined
        ? spec.categoryTarget
        : source.rootKind === "world"
          ? { kind: "world" }
          : { kind: "character", cid: source.cid! };
    // 来源是实例树节点：分类判定读取 category 标量值（外壳形态先展开为原始值）。
    let itemForInsert: unknown = value;
    if (isPlainObject(value)) {
      const categoryField = value["category"];
      if (isPlainObject(categoryField) && Object.hasOwn(categoryField, "value")) {
        itemForInsert = { ...value, category: (categoryField as { value?: unknown }).value };
      }
    }
    const result = insertByCategory(stores, { target, item: itemForInsert, channel }, deps);
    return result.changes;
  }

  const arrayInfo = destinationArrayInfo(stores, deps, spec.toPath);
  if (arrayInfo !== null) {
    const list = [...arrayInfo.current];
    const maxItems = arrayInfo.arrayDecl.maxItems;
    if (maxItems !== undefined && list.length >= maxItems) {
      const policy = spec.overflow ?? arrayInfo.arrayDecl.overflow ?? "reject";
      if (policy === "force-oldest") {
        list.shift();
      } else {
        throw new Error(`数组 "${spec.toPath}" 已达容量 ${maxItems}（策略 reject）`);
      }
    }
    list.push(value);
    return writeVars(stores, [{ path: spec.toPath, op: "=", value: list }], channel, deps);
  }

  return writeVars(stores, [{ path: spec.toPath, op: "=", value }], channel, deps);
}

// ---------------------------------------------------------------------------
// 结构化元素移除
// ---------------------------------------------------------------------------

/** 移除数组元素（末段 [index] / [id=...]）或字典条目（末段键名）。 */
export function removeVarElement(
  stores: VarWriteStores,
  absPath: string,
  deps: VarWriteDeps,
  channel: WriteChannel = "generic",
): VarChange[] {
  const info = resolvePathInfo(stores, deps, absPath);
  if (info.finalNode === undefined && info.parentDecl?.kind !== "map") {
    throw new Error(`移除目标不存在：${absPath}`);
  }
  if (info.arrayPath !== undefined && info.arrayIndex !== undefined && info.arrayValue !== undefined) {
    const next = [...info.arrayValue];
    next.splice(info.arrayIndex, 1);
    return writeVars(stores, [{ path: info.arrayPath, op: "=", value: next }], channel, deps);
  }
  if (info.parentDecl?.kind === "map") {
    const mapRaw = info.parentNode;
    if (!isPlainObject(mapRaw)) throw new Error(`移除目标不存在：${absPath}`);
    const next: Record<string, unknown> = { ...(mapRaw as Record<string, unknown>) };
    delete next[info.lastToken.key];
    return writeVars(stores, [{ path: info.parentPath, op: "=", value: next }], channel, deps);
  }
  throw new Error(`移除目标必须是数组元素或字典条目：${absPath}`);
}

// ---------------------------------------------------------------------------
// 内容侧挂载变更
// ---------------------------------------------------------------------------

/** 内容侧 tags / detags / extend_tags 的增/删/替换。 */
export function mutateContentTags(
  stores: VarWriteStores,
  spec: MutateContentTagsSpec,
  deps: VarWriteDeps,
): VarChange[] {
  const label = `${spec.path}.${spec.channel} 写值`;
  const value =
    spec.channel === "tags"
      ? parseTagChains(spec.value, label)
      : spec.channel === "detags"
        ? parseDetags(spec.value, label)
        : parseExtendTags(spec.value, label);
  const op = spec.op === "add" ? "+=" : spec.op === "remove" ? "-=" : "=";
  return writeVars(
    stores,
    [{ path: `${spec.path}.${spec.channel}`, op, value }],
    spec.writeChannel ?? "generic",
    deps,
  );
}

// ---------------------------------------------------------------------------
// 同值幂等标量写
// ---------------------------------------------------------------------------

/** 读取节点当前语义值（末端外壳取 value；路径不可解析/不存在 = undefined）。 */
function readScalarAt(stores: VarWriteStores, deps: VarWriteDeps, path: string): unknown {
  let info: ResolvedPathInfo;
  try {
    info = resolvePathInfo(stores, deps, path);
  } catch {
    return undefined;
  }
  const node = info.finalNode;
  if (isTerminalInstance(node)) return (node as { value?: unknown }).value;
  return node;
}

/**
 * 标量幂等写：op = "=" 且当前值与目标值 JSON 相等时零落账返回 []，否则经 writeVars 落账。
 */
export function setScalarIdempotent(
  stores: VarWriteStores,
  path: string,
  op: "=" | "+=" | "-=",
  value: unknown,
  channel: WriteChannel,
  deps: VarWriteDeps,
): VarChange[] {
  if (op === "=") {
    const current = readScalarAt(stores, deps, path);
    if (JSON.stringify(current) === JSON.stringify(value)) return [];
  }
  return writeVars(stores, [{ path, op, value }], channel, deps);
}

// ---------------------------------------------------------------------------
// 内部工具（供本模块测试/复用）
// ---------------------------------------------------------------------------

/** 根声明读取（模板侧；类型导出供调用方复用）。 */
export type VarOpsRootDecl = ContainerDecl;
