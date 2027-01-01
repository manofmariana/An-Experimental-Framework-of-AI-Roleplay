/**
 * 从动变量纯逻辑（禁 IO/LLM/server/truth/application，审计守护）。
 *
 * 从动末端 = 带 formula 的末端声明：expr = 标量表达式（binds 逐键取值求值，值可为
 * number / string / boolean；结果按末端声明类型收口）；
 * union = 内置算子（terms 按序并集、按名去重——先取者胜；attach 项 = 实例根部
 * 正向池末端值 ∪ 各子树路径下所有同名末端实例值（string[] 纯名集合，子树按项内 paths
 * 顺序），并扣除根与对应子树下全部负向池末端值（对称负向通道：有效池 =
 * (⋃ 正向池 ∪ sys) \ (⋃ 负向池)；mode = tag 走 attachtags/removetags，mode = ability
 * 走 attachabilities/removeabilities）；ban 项 = 显式负向源（列表末端直接取其值、
 * 容器/数组/映射子树递归收集负向池末端值）；sys 项 = 属主角色
 * 系统字段，直接从求值作用域的投影实例取值：cid → [cid]、location → 多级坐标
 * location.coords[*].regions 区域名链（按序去重）∪ [location.name]、channel → 无频道时 []
 * 否则 [频道号字符串] ∪ channel_methods、upgradable → level.current >
 * level.upgraded 时并入升级入口 TAG、has_bonus → bonus > 0 时并入余额播报 TAG）；
 * get_buffs = 数值聚合算子（按效果规则
 * 扫描 sources 词条，复用 scan 求值：base + Σflat 后按普通/独立乘区聚合；target 省略
 * 时取最近外层 map 的键名，sources 始终相对属主根）。
 *
 * 求值作用域 = 所属根整棵实例树（角色根 + 只读 time 分支；world 根 = world 树自身）。
 * 系统字段与作者变量同在一棵树，本模块不区分来源；sys 项取不到实例字段 = 抛错
 * （作用域构造错误应尽早暴露）。
 *
 * buildDerivedPlan = 依赖图构建：expr 依赖 = binds 逐项路径（path 项 = 该路径；
 * scan 项 = 全部 source 路径 ∪ groupBy 路径 ∪ base 路径；依赖路径统一按段归一化，
 * `键[*]` → `键.*`）；union 依赖 = 各 attach/ban 项 paths（粗粒度：子树任意写入触发重算，
 * 即子树下每个从动末端都是被依赖项）；get_buffs 依赖 = 全部 source（含 groupBy）∪
 * base；union 的 sys 项不产生图边（系统字段变化触发整根级联，不做细粒度失效）。
 * 拓扑排序输出求值顺序供写时级联重算；成环 = 抛错（消息带环路径）。
 * 同根限定：依赖路径不得含 world./characters. 前缀（纯相对模板路径）。结构化数组与
 * 键值映射在静态计划中按通配段 "*" 展开一次（实例无关的依赖形状）。
 *
 * buildRootDerivedPlan = 写时级联用的根级计划：模板声明 formula ∪ 实例携带 formula
 * （实例覆盖同路径模板声明），拓扑排序后把 "*" 通配段按实例树枚举为元素下标/动态键，
 * 输出实例侧求值目标序列。数组元素结构内的 formula 的 binds/attach paths 以元素结构根为
 * 基准，并入计划时按挂载路径补齐前缀（"*" 段在求值时逐位替换为具体下标/动态键）；
 * 键值映射同理，每个动态键各自成为一个求值目标（互不串扰）。
 *
 * evalDerived = 按声明的 formula 求值：expr 先逐项取全部 path 绑定标量（scope.resolve
 * 取 number / string / boolean，数值子集另作 scan 条件作用域）再逐项算 scan 绑定（source
 * 逐段文本、matcher 全局匹配，按 stat/运算符/数值/条件过滤后按对象分类归组，flat/percent
 * 两桶合并，普通/独立乘区逐区钳 0；条件表达式作用域 = 本公式数值 path 绑定值），最后按
 * 末端声明类型收口结果；union 走本模块算子（需要 scope.declRoot 做子树路径解析）。
 * evalDerivedTarget = 求值一个实例侧目标：expr 依赖末端无实例（取不到值）时返回
 * undefined（跳过重算，保持现值），不报错；scan 的 base 同此口径，source 缺实例 = 空文本。
 */
import { normalizeDiceExpr } from "../shared/dice.js";
import { compileFormula, type CompiledFormula, type FormulaValue } from "../shared/formula.js";
import { BONUS_TAG, UPGRADE_TAG } from "../tags/registry.js";
import { isNodeActive } from "./activeWhen.js";
import { resolveNodeOverlay, type RefResolveContext } from "./refs.js";
import {
  isAbilityListType,
  resolveDeclPath,
  splitVarPath,
  validateFormulaSpec,
  type BindDecl,
  type ContainerDecl,
  type DeclNode,
  type DiceSumDecl,
  type FormulaDecl,
  type GetBuffsDecl,
  type ScanBinding,
  type ScanSource,
  type TerminalDecl,
  type UnionTermDecl,
} from "./template.js";
import { INSTANCE_META_KEYS, isTerminalInstance, readTerminal, type InstanceNode } from "./tree.js";

// ---------------------------------------------------------------------------
// union 算子
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 节点启用判定：容器携带 enabled=false（外壳或简写）视为停用。 */
function isNodeEnabled(node: unknown): boolean {
  if (!isPlainObject(node)) return true;
  const raw = node["enabled"];
  if (raw === false) return false;
  if (isTerminalInstance(raw) && raw.value === false) return false;
  return true;
}

/** 取实例子树（沿途展开 ref 与校验 active_when / enabled；休眠或缺失返回 undefined）。 */
function instanceAtPath(
  instanceRoot: unknown,
  dottedPath: string,
  ctx?: RefResolveContext,
  declRoot?: DeclNode,
): unknown {
  let node = instanceRoot;
  let curDecl = declRoot;
  for (const seg of splitVarPath(dottedPath)) {
    if (isPlainObject(node) && !isTerminalInstance(node)) {
      if (ctx !== undefined && typeof node["ref"] === "string") {
        node = resolveNodeOverlay(node, ctx).resolved;
      }
      if (!isNodeEnabled(node)) return undefined;
      if (ctx !== undefined) {
        const declActiveWhen = curDecl !== undefined && curDecl.kind !== "terminal" ? curDecl.activeWhen : undefined;
        if (!isNodeActive(node, ctx, declActiveWhen)) return undefined;
      }
    } else if (Array.isArray(node)) {
      if (ctx !== undefined && curDecl?.kind === "array" && !isNodeActive(node, ctx, curDecl.activeWhen)) {
        return undefined;
      }
    }
    if ((!isPlainObject(node) && !Array.isArray(node)) || isTerminalInstance(node)) return undefined;
    node = (node as Record<string, unknown>)[seg];
    if (node === undefined) return undefined;
    if (curDecl !== undefined && curDecl.kind !== "terminal") {
      curDecl = curDecl.kind === "array" || curDecl.kind === "map" ? curDecl.element : curDecl.children[seg];
    }
  }
  if (isPlainObject(node) && !isTerminalInstance(node)) {
    if (ctx !== undefined && typeof node["ref"] === "string") {
      node = resolveNodeOverlay(node, ctx).resolved;
    }
    if (!isNodeEnabled(node)) return undefined;
    if (ctx !== undefined) {
      const declActiveWhen = curDecl !== undefined && curDecl.kind !== "terminal" ? curDecl.activeWhen : undefined;
      if (!isNodeActive(node, ctx, declActiveWhen)) return undefined;
    }
  } else if (ctx !== undefined && Array.isArray(node) && curDecl?.kind === "array") {
    if (!isNodeActive(node, ctx, curDecl.activeWhen)) return undefined;
  }
  return node;
}

/** 按路径读取末端值（支持沿途 ref overlay 展开与 active_when/enabled 拦截）。 */
function readTerminalResolved(
  instanceRoot: unknown,
  declRoot: DeclNode,
  dottedPath: string,
  ctx: RefResolveContext,
): unknown {
  const decl = resolveDeclPath(declRoot, dottedPath);
  if (decl.kind !== "terminal") {
    throw new Error(`路径 "${dottedPath}" 必须解析到末端（当前为容器/数组/键值映射）`);
  }
  const inst = instanceAtPath(instanceRoot, dottedPath, ctx, declRoot);
  if (isTerminalInstance(inst)) return inst.value;
  if (typeof inst === "string" || (Array.isArray(inst) && inst.every((x) => typeof x === "string"))) {
    return inst;
  }
  return undefined;
}

/** 投影实例的末端值（union sys 项用：按实例形状直接下行，不依赖声明路径解析）。 */
function instanceTerminalValue(instanceRoot: unknown, dottedPath: string): unknown {
  const node = instanceAtPath(instanceRoot, dottedPath);
  return isTerminalInstance(node) ? node.value : undefined;
}

/** union sys 项读取投影实例字段（缺字段 = 抛错：作用域构造错误应尽早暴露）。 */
function requireInstanceValue(instanceRoot: InstanceNode, path: string, what: string): unknown {
  const value = instanceTerminalValue(instanceRoot, path);
  if (value === undefined) {
    throw new Error(`union sys 项 "${what}" 取不到投影实例字段 ${path}（求值作用域必须是根投影后的整棵树）`);
  }
  return value;
}

/** 末端外壳解包（仅 value/tags/detags/extend_tags/formula 键）；裸标量/数组原样返回。 */
function unwrapShellValue(value: unknown): unknown {
  if (!isPlainObject(value) || !Object.hasOwn(value, "value")) return value;
  return Object.keys(value).every(
    (key) =>
      key === "value" ||
      key === "tags" ||
      key === "detags" ||
      key === "extend_tags" ||
      key === "formula",
  )
    ? value["value"]
    : value;
}

/** 追加非空名称并按原字符串去重保序。 */
function pushUniqueName(out: string[], seen: Set<string>, raw: unknown): void {
  if (typeof raw !== "string" || raw.trim() === "") return;
  if (seen.has(raw)) return;
  seen.add(raw);
  out.push(raw);
}

/** 收集 location.coords 各项 regions 的区域名（兼容裸数组/外壳数组/元素外壳与裸标量）。 */
function collectLocationCoordRegions(coordsNode: unknown, out: string[], seen: Set<string>): void {
  const coords = unwrapShellValue(coordsNode);
  if (!Array.isArray(coords)) return;
  for (const rawItem of coords) {
    const item = unwrapShellValue(rawItem);
    if (!isPlainObject(item)) continue;
    const regions = unwrapShellValue(item["regions"]);
    if (!Array.isArray(regions)) continue;
    for (const rawRegion of regions) pushUniqueName(out, seen, unwrapShellValue(rawRegion));
  }
}

/** union sys 项 → 并入池的 TAG 名列表（channel null / 条件为假 = 空集；次级单位缺省重型字段视为空集）。 */
function sysTermItems(instanceRoot: InstanceNode, sys: UnionTermDecl & { kind: "sys" }): string[] {
  const isSecondary = instanceTerminalValue(instanceRoot, "unit_tier") === "secondary";
  switch (sys.sys) {
    case "cid": {
      const value = requireInstanceValue(instanceRoot, "cid", sys.sys);
      if (typeof value !== "string") throw new Error(`union sys 项 "cid" 的投影实例值必须是 string`);
      return [value];
    }
    case "location": {
      const out: string[] = [];
      const seen = new Set<string>();
      collectLocationCoordRegions(instanceAtPath(instanceRoot, "location.coords"), out, seen);
      const name = requireInstanceValue(instanceRoot, "location.name", sys.sys);
      if (typeof name !== "string") throw new Error(`union sys 项 "location" 的投影实例值必须是 string`);
      pushUniqueName(out, seen, name);
      return out;
    }
    case "channel": {
      const value = isSecondary
        ? instanceTerminalValue(instanceRoot, "channel")
        : requireInstanceValue(instanceRoot, "channel", sys.sys);
      if (value === undefined || value === null) return [];
      if (typeof value !== "number") throw new Error(`union sys 项 "channel" 的投影实例值必须是 number 或 null`);
      const out = [String(value)];
      const methods = unwrapShellValue(
        instanceTerminalValue(instanceRoot, "channel_methods") ??
          instanceAtPath(instanceRoot, "channel_methods"),
      );
      if (Array.isArray(methods)) {
        const seen = new Set(out);
        for (const method of methods) {
          if (typeof method !== "string" || method.trim() === "") continue;
          if (seen.has(method)) continue;
          seen.add(method);
          out.push(method);
        }
      }
      return out;
    }
    case "upgradable": {
      const current = isSecondary
        ? instanceTerminalValue(instanceRoot, "level.current")
        : requireInstanceValue(instanceRoot, "level.current", sys.sys);
      const upgraded = isSecondary
        ? instanceTerminalValue(instanceRoot, "level.upgraded")
        : requireInstanceValue(instanceRoot, "level.upgraded", sys.sys);
      if (isSecondary && (current === undefined || upgraded === undefined)) return [];
      if (typeof current !== "number" || typeof upgraded !== "number") {
        throw new Error(`union sys 项 "upgradable" 需要投影实例的 level.current / level.upgraded 数值`);
      }
      return current > upgraded ? [UPGRADE_TAG] : [];
    }
    case "has_bonus": {
      const bonus = isSecondary
        ? instanceTerminalValue(instanceRoot, "bonus")
        : requireInstanceValue(instanceRoot, "bonus", sys.sys);
      if (isSecondary && bonus === undefined) return [];
      if (typeof bonus !== "number") throw new Error(`union sys 项 "has_bonus" 需要投影实例的 bonus 数值`);
      return bonus > 0 ? [BONUS_TAG] : [];
    }
  }
}

/** 纯名池模式：tag = 对象侧 TAG 池（attachtags/removetags）；ability = 能力池（attachabilities/removeabilities）。 */
export type PoolMode = "tag" | "ability";

/** 模式对应的正向/负向末端键。 */
function poolKeysOf(mode: PoolMode): { positive: string; negative: string } {
  return mode === "ability"
    ? { positive: "attachabilities", negative: "removeabilities" }
    : { positive: "attachtags", negative: "removetags" };
}

/**
 * 递归收集实例子树内所有名为 key 的末端实例值
 *（string[] 纯名集合；数组逐元素递归；休眠节点整棵跳过，ref 先展开 overlay）。
 */
function collectPoolNames(
  node: unknown,
  key: string,
  sink: (items: readonly string[]) => void,
  ctx: RefResolveContext,
  decl?: DeclNode,
): void {
  if (isTerminalInstance(node)) return;
  if (Array.isArray(node)) {
    if (decl?.kind === "array" && !isNodeActive(node, ctx, decl.activeWhen)) return;
    const elemDecl = decl?.kind === "array" ? decl.element : undefined;
    for (const el of node) collectPoolNames(el, key, sink, ctx, elemDecl);
    return;
  }
  if (!isPlainObject(node)) return;
  const effectiveNode =
    typeof node["ref"] === "string" ? resolveNodeOverlay(node, ctx).resolved : node;
  if (!isPlainObject(effectiveNode) || isTerminalInstance(effectiveNode)) return;
  if (!isNodeEnabled(effectiveNode)) return;
  const declActiveWhen = decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
  if (!isNodeActive(effectiveNode, ctx, declActiveWhen)) return;

  for (const [childKey, value] of Object.entries(effectiveNode)) {
    if (INSTANCE_META_KEYS.has(childKey)) continue;
    const childDecl =
      decl?.kind === "container"
        ? decl.children[childKey]
        : decl?.kind === "map"
          ? decl.element
          : undefined;
    if (childKey === key) {
      if (isTerminalInstance(value) && Array.isArray(value.value)) {
        sink(value.value as string[]);
        continue;
      }
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
        sink(value as string[]);
        continue;
      }
    }
    collectPoolNames(value, key, sink, ctx, childDecl);
  }
}

/**
 * union 求值：terms 按序并集、按名去重（先取者胜）。attach 项 = 实例根部正向池末端值 ∪
 * 各子树路径下所有同名末端实例值（子树路径必须解析到容器/数组声明；实例子树缺失按空集
 * 处理），并以根与对应子树下全部负向池末端值为扣除项（对称负向通道）；ban 项 = 显式
 * 负向源：解析到列表末端时直接取其值，解析到容器/数组/映射子树时递归收集其下全部负向
 * 池末端值。mode = tag 走 attachtags/removetags（20 级系统全知是程序虚拟挂载、不在
 * 对象侧池内，故不受影响），mode = ability 走 attachabilities/removeabilities（根级
 * 两键均可选声明，未声明按空集处理）。sys 项 = 属主角色系统字段，直接从投影实例取值
 *（求值作用域必须携带 cid/location/channel/level/bonus；world 根校验期已拒 sys 项）。
 */
export function unionTerms(
  instanceRoot: InstanceNode,
  declRoot: DeclNode,
  terms: readonly UnionTermDecl[],
  mode: PoolMode = "tag",
  worldRoot?: unknown,
): string[] {
  const ctx: RefResolveContext = { ownerRoot: instanceRoot, worldRoot };
  const out: string[] = [];
  const seen = new Set<string>();
  const removals = new Set<string>();
  const pushAll = (items: readonly string[]): void => {
    for (const item of items) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
  };
  const removeAll = (items: readonly string[]): void => {
    for (const item of items) removals.add(item);
  };
  // 根级池是可选声明：模板未声明时不做根级收集/扣除（子树同名池照常收集）
  const rootDeclared = (key: string): boolean =>
    declRoot.kind === "container" && declRoot.children[key] !== undefined;
  const readRootPool = (key: string): readonly string[] => {
    if (!rootDeclared(key)) return [];
    const value = readTerminal(instanceRoot, declRoot, key);
    return Array.isArray(value) ? (value as string[]) : [];
  };
  const { positive, negative } = poolKeysOf(mode);
  for (const term of terms) {
    if (term.kind === "attach") {
      pushAll(readRootPool(positive));
      removeAll(readRootPool(negative));
      let includesStatuses = false;
      for (const p of term.paths) {
        if (splitVarPath(p).join(".") === "statuses") includesStatuses = true;
        const decl = resolveDeclPath(declRoot, p);
        if (decl.kind === "terminal") {
          throw new Error(`union attach 子树路径 "${p}" 必须解析到容器/数组声明`);
        }
        const subtree = instanceAtPath(instanceRoot, p, ctx, declRoot);
        collectPoolNames(subtree, positive, pushAll, ctx, decl);
        collectPoolNames(subtree, negative, removeAll, ctx, decl);
      }
      if (
        !includesStatuses &&
        isPlainObject(instanceRoot) &&
        Array.isArray(instanceRoot["statuses"])
      ) {
        const statusesDecl =
          declRoot.kind === "container" ? declRoot.children["statuses"] : undefined;
        const subtree = instanceAtPath(instanceRoot, "statuses", ctx, declRoot);
        collectPoolNames(subtree, positive, pushAll, ctx, statusesDecl);
        collectPoolNames(subtree, negative, removeAll, ctx, statusesDecl);
      }
      continue;
    }
    if (term.kind === "ban") {
      for (const p of term.paths) {
        const decl = resolveDeclPath(declRoot, p);
        if (decl.kind === "terminal") {
          const value = readTerminalResolved(instanceRoot, declRoot, p, ctx);
          if (Array.isArray(value)) removeAll(value as string[]);
          continue;
        }
        collectPoolNames(instanceAtPath(instanceRoot, p, ctx, declRoot), negative, removeAll, ctx, decl);
      }
      continue;
    }
    pushAll(sysTermItems(instanceRoot, term));
  }
  return removals.size === 0 ? out : out.filter((name) => !removals.has(name));
}

/**
 * character 根对象侧有效池（has_tag）求值：按根 has_tag 末端声明的 union terms 求
 * unionTerms（模板解析已保证该末端存在且为 union 从动末端；instanceRoot = 该角色
 * 投影后的求值作用域——sys 项直接从投影实例取值）。
 */
export function evalTagsPool(
  instanceRoot: InstanceNode,
  characterDecl: ContainerDecl,
  worldRoot?: unknown,
): string[] {
  const poolDecl = characterDecl.children["has_tag"] as TerminalDecl | undefined;
  const formula = poolDecl?.formula;
  if (formula?.kind !== "union") {
    throw new Error("character 根 has_tag 末端必须是 union 从动末端");
  }
  return unionTerms(instanceRoot, characterDecl, formula.terms, "tag", worldRoot);
}

/**
 * character 根能力池（has_abilities）求值：模板未声明该末端 = null（该世界包未启用能力
 * 体系）；声明为 union 从动末端（或实例侧 union 覆盖）= 按 ability 模式求 unionTerms；
 * 声明为普通 ability_list 末端 = 直接读其值。instanceRoot = 该角色投影后的求值作用域。
 */
export function evalAbilitiesPool(
  instanceRoot: InstanceNode,
  characterDecl: ContainerDecl,
  worldRoot?: unknown,
): string[] | null {
  const poolDecl = characterDecl.children["has_abilities"];
  if (poolDecl === undefined) return null;
  if (poolDecl.kind !== "terminal" || !isAbilityListType(poolDecl.valueType)) {
    throw new Error("character 根 has_abilities 末端必须是 ability_list");
  }
  if (poolDecl.formula?.kind === "union") {
    return unionTerms(instanceRoot, characterDecl, poolDecl.formula.terms, "ability", worldRoot);
  }
  if (poolDecl.formula !== undefined) {
    throw new Error("character 根 has_abilities 的 formula 必须是 union");
  }
  const value = readTerminal(instanceRoot, characterDecl, "has_abilities");
  return Array.isArray(value) ? [...(value as string[])] : [];
}

// ---------------------------------------------------------------------------
// 依赖图与拓扑排序
// ---------------------------------------------------------------------------

export interface DerivedPlan {
  /** 从动末端路径按求值顺序排列（被依赖者在前） */
  order: string[];
  /** 每个从动末端的直接依赖路径（expr = binds 逐项路径；union = 各 attach 项 paths；sys 项无边） */
  deps: Readonly<Record<string, readonly string[]>>;
}

/** 同根限定：依赖路径不得含 world./characters. 前缀。 */
function checkRelativePath(path: string, atPath: string): void {
  const head = splitVarPath(path)[0];
  if (head === "world" || head === "characters") {
    throw new Error(`从动依赖路径 "${path}" 必须是同根相对路径（${atPath}）`);
  }
}

/** 扫描来源的直接依赖：源路径；groupBy 相对 owner，转换为同根绝对路径后一并入图。 */
function scanSourceDeps(source: ScanSource): readonly string[] {
  const deps = [source.path];
  if (source.groupBy !== undefined) {
    const owner = source.path.split(".").slice(0, -1).join(".");
    deps.push(owner === "" ? source.groupBy : `${owner}.${source.groupBy}`);
  }
  return deps;
}

/** expr 绑定的直接依赖路径：path 项 = 该路径；scan 项 = 全部 source（含 groupBy）∪ base。 */
function bindDeps(bind: BindDecl): readonly string[] {
  return bind.kind === "path" ? [bind.path] : [...bind.scan.sources.flatMap(scanSourceDeps), bind.scan.base];
}

/** dice_sum 算子的直接依赖路径：各源路径及可选子字段路径（供依赖图排序）。 */
function diceSumDeps(decl: DiceSumDecl): readonly string[] {
  const out: string[] = [];
  for (const p of decl.paths) {
    out.push(p);
    if (decl.diceField !== undefined) out.push(`${p}.${decl.diceField}`);
    if (decl.abilityField !== undefined) out.push(`${p}.${decl.abilityField}`);
    if (decl.filterField !== undefined) out.push(`${p}.${decl.filterField}`);
  }
  return out;
}

/**
 * 提取 formula 的直接依赖路径（expr = binds 逐项；union = 各 attach/ban 项 paths，sys 项
 * 无边；get_buffs = 全部 source（含 groupBy）∪ base；dice_sum = 各源路径及子字段）并做同根限定。
 */
function formulaDeps(path: string, f: FormulaDecl): readonly string[] {
  const list =
    f.kind === "expr"
      ? Object.values(f.binds).flatMap(bindDeps)
      : f.kind === "union"
        ? f.terms.flatMap((t) => (t.kind === "attach" || t.kind === "ban" ? [...t.paths] : []))
        : f.kind === "dice_sum"
          ? diceSumDeps(f.diceSum)
          : [...f.buffs.sources.flatMap(scanSourceDeps), f.buffs.base];
  // 依赖路径按段归一化（`键[数字]` / `键[*]` → 点分下标/通配段），否则数组路径的依赖匹配失效
  const normalized = list.map((p) => splitVarPath(p).join("."));
  for (const p of normalized) checkRelativePath(p, path);
  return normalized;
}

/** 收集根下全部带 formula 的末端声明（结构化数组与键值映射按 "*" 通配段展开一次）。 */
function collectDerived(decl: DeclNode, path: string, out: Array<{ path: string; decl: TerminalDecl }>): void {
  if (decl.kind === "terminal") {
    if (decl.formula !== undefined) out.push({ path, decl });
    return;
  }
  if (decl.kind === "array" || decl.kind === "map") {
    collectDerived(decl.element, `${path}.*`, out);
    return;
  }
  for (const [key, child] of Object.entries(decl.children)) {
    collectDerived(child, path === "" ? key : `${path}.${key}`, out);
  }
}

/** 计划节点：path 可含 "*" 通配段（结构化数组层）或为实例侧具体路径。 */
interface PlanNode {
  path: string;
  deps: readonly string[];
}

/** 依赖匹配：dep 是 nodePath 的段级前缀（任一侧的 "*" 段与任意段互配）。 */
function depMatches(nodePath: string, dep: string): boolean {
  const nodeSegs = nodePath.split(".");
  const depSegs = dep.split(".");
  if (depSegs.length > nodeSegs.length) return false;
  return depSegs.every((s, i) => s === "*" || nodeSegs[i] === "*" || s === nodeSegs[i]);
}

/** Kahn 拓扑排序（按收集顺序取零入度节点，确定性输出）；成环 = 抛错（消息带环路径）。 */
function topoSortDerived(nodes: readonly PlanNode[]): PlanNode[] {
  const paths = nodes.map((n) => n.path);
  // 边：被依赖从动末端 -> 依赖方（拓扑序中被依赖者在前）
  const edges = new Map<string, Set<string>>();
  for (const p of paths) edges.set(p, new Set());
  for (const node of nodes) {
    for (const dep of node.deps) {
      for (const other of paths) {
        if (other === node.path) continue;
        if (depMatches(other, dep)) edges.get(other)!.add(node.path);
      }
    }
  }
  const indegree = new Map<string, number>();
  for (const p of paths) indegree.set(p, 0);
  for (const targets of edges.values()) {
    for (const t of targets) indegree.set(t, (indegree.get(t) ?? 0) + 1);
  }
  const queue = paths.filter((p) => indegree.get(p) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const p = queue.shift()!;
    order.push(p);
    for (const t of edges.get(p)!) {
      const d = indegree.get(t)! - 1;
      indegree.set(t, d);
      if (d === 0) queue.push(t);
    }
  }
  if (order.length !== paths.length) {
    const cyclic = paths.filter((p) => (indegree.get(p) ?? 0) > 0);
    throw new Error(`从动变量依赖成环：${cyclic.join(" -> ")}`);
  }
  const byPath = new Map(nodes.map((n) => [n.path, n]));
  return order.map((p) => byPath.get(p)!);
}

/**
 * 构建从动依赖图并拓扑排序：expr 依赖 = binds 值路径（精确匹配从动末端建边）；
 * union 依赖 = 各 attach 项 paths（粗粒度：子树下每个从动末端都建边；sys 项无边）。
 * 成环 = 抛错（消息带环路径）。
 */
export function buildDerivedPlan(declRoot: DeclNode): DerivedPlan {
  const derived: Array<{ path: string; decl: TerminalDecl }> = [];
  collectDerived(declRoot, "", derived);
  const deps: Record<string, readonly string[]> = {};
  const nodes: PlanNode[] = [];
  for (const { path, decl } of derived) {
    const list = formulaDeps(path, decl.formula!);
    deps[path] = list;
    nodes.push({ path, deps: list });
  }
  const ordered = topoSortDerived(nodes);
  return { order: ordered.map((n) => n.path), deps };
}

// ---------------------------------------------------------------------------
// 求值
// ---------------------------------------------------------------------------

export interface DerivedScope {
  /** 按同根相对路径取值（expr 公式 path 绑定用） */
  resolve: (path: string) => unknown;
  /** 同根声明树（union attach 子树解析与 scan 绑定求值用；只含 path 绑定的 expr 公式可不传） */
  declRoot?: DeclNode | undefined;
  /** 世界根实例（ref: "world.*" 与 active_when 的 world.* 求值用） */
  worldRoot?: unknown;
}

/** scan 命中词条：flat（加减）或 percent（百分比/旧乘除换算）。 */
interface ScanTerm {
  kind: "flat" | "percent";
  value: number;
  group: string;
  order: number;
}

function isScanOperator(value: string | undefined): value is "+" | "-" | "*" | "/" {
  return value === "+" || value === "-" || value === "*" || value === "/";
}

/** 同组内取绝对值最大的词条（平手取先出现）；空表 = 0。 */
function strongestTerm(terms: readonly ScanTerm[]): number {
  let best: ScanTerm | undefined;
  for (const term of terms) {
    if (best === undefined || Math.abs(term.value) > Math.abs(best.value)) best = term;
  }
  return best?.value ?? 0;
}

/** 同组内可叠加时求和，否则取绝对值最大。 */
function mergeTerms(terms: readonly ScanTerm[], stackable: boolean): number {
  if (stackable) return terms.reduce((sum, term) => sum + term.value, 0);
  return strongestTerm(terms);
}

/** count 语义：可叠加组逐词条计数；不可叠加组每个桶至多计 1 个。 */
function countTerms(terms: readonly ScanTerm[], stackable: boolean): number {
  if (terms.length === 0) return 0;
  return stackable ? terms.length : 1;
}

/** 词条的最终分类：groupBy 相对 owner 读取宿主对象字段；缺省/空值/other 一律归 other。 */
function scanGroupOf(
  source: { group: string; groupBy?: string | undefined; groupPrefix?: string | undefined },
  concretePath: string,
  instanceRoot: InstanceNode,
  declRoot: DeclNode,
  ctx: RefResolveContext,
): string {
  if (source.groupBy === undefined) return source.group;
  const owner = concretePath.split(".").slice(0, -1).join(".");
  const groupPath = owner === "" ? source.groupBy : `${owner}.${source.groupBy}`;
  const raw = readTerminalResolved(instanceRoot, declRoot, groupPath, ctx);
  if (typeof raw !== "string" || raw.trim() === "") return "other";
  const name = raw.trim();
  if (name === "other") return "other";
  return source.groupPrefix === undefined ? name : `${source.groupPrefix}:${name}`;
}

/**
 * 扫描绑定求值：source 枚举实例中的具体路径 → 逐段文本全局匹配（每次匹配前重置
 * lastIndex）→ 按 stat 目标、运算符、有限数值、条件表达式过滤（stat 不匹配 = 自然
 * 语言碎片，忽略）→ 词条按对象分类归组 → 组内按策略合并 → 普通/独立乘区。
 *
 * 词条只分 flat（+/-）与 percent（+/-% 或旧乘除换算）；同一乘区先求和，再钳
 * max(0, 1 + Σpercent/100)。可叠加组 = 求和；不可叠加组 = 每个桶取绝对值最大；
 * 独立乘区各自钳 0 后连乘。count = 合并后的有效词条数（不可叠加组每桶至多 1）。
 */
function evalScanBinding(
  scan: ScanBinding,
  instanceRoot: InstanceNode,
  declRoot: DeclNode,
  pathValues: Record<string, number>,
  worldRoot?: unknown,
): number {
  const ctx: RefResolveContext = { ownerRoot: instanceRoot, worldRoot };
  // count 只数条数，不读 base（base 末端允许有声明无实例）
  let base = 0;
  if (scan.op === "sum") {
    const rawBase = readTerminalResolved(instanceRoot, declRoot, scan.base, ctx);
    if (typeof rawBase !== "number" || !Number.isFinite(rawBase)) {
      throw new Error(`scan 绑定（pattern "${scan.pattern}"）的 base 路径 "${scan.base}" 取不到有限数值`);
    }
    base = rawBase;
  }
  const condCache = new Map<string, CompiledFormula>();
  const terms: ScanTerm[] = [];
  let order = 0;
  for (const source of scan.sources) {
    for (const concrete of expandWildcard(instanceRoot, splitVarPath(source.path).join("."), declRoot, ctx)) {
      const rawText = readTerminalResolved(instanceRoot, declRoot, concrete, ctx);
      const texts =
        typeof rawText === "string"
          ? [rawText]
          : Array.isArray(rawText)
            ? rawText.filter((item): item is string => typeof item === "string")
            : [];
      if (texts.length === 0) continue;
      let group: string | undefined;
      for (const text of texts) {
        scan.matcher.lastIndex = 0;
        for (;;) {
          const match = scan.matcher.exec(text);
          if (match === null) break;
          if (match[0] === "") {
            // 零长匹配：强制推进，防死循环
            scan.matcher.lastIndex += 1;
            continue;
          }
          const captures = match.groups ?? {};
          if (captures["stat"] !== scan.target) continue;
          const op = captures["op"];
          if (!isScanOperator(op)) continue;
          const rawValue = captures["value"];
          // 空 value 组 = 未给出数值，按自然语言忽略（Number("") 会误当 0 贡献）
          if (rawValue === undefined || rawValue.trim() === "") continue;
          const value = Number(rawValue);
          if (!Number.isFinite(value)) continue;
          const condText = captures["cond"]?.trim();
          if (condText !== undefined && condText !== "") {
            let compiled = condCache.get(condText);
            if (compiled === undefined) {
              compiled = compileFormula(condText);
              condCache.set(condText, compiled);
            }
            const truth = compiled.evaluate(pathValues);
            if (truth === 0 || Number.isNaN(truth)) continue;
          }
          group ??= scanGroupOf(source, concrete, instanceRoot, declRoot, ctx);
          if (op === "+" || op === "-") {
            const isPercent = captures["percent"] === "%";
            terms.push({
              kind: isPercent ? "percent" : "flat",
              value: op === "-" ? -value : value,
              group,
              order: order++,
            });
            continue;
          }
          // 旧 *// 语法：语义上自动换算为百分比；非正系数拒绝
          if (op === "/" && value === 0) {
            throw new Error(
              `scan 绑定（pattern "${scan.pattern}"，target "${scan.target}"）的除法除数为 0`,
            );
          }
          const factor = op === "*" ? value : 1 / value;
          if (!Number.isFinite(factor) || factor <= 0) {
            throw new Error(
              `scan 绑定（pattern "${scan.pattern}"，target "${scan.target}"）的乘除系数必须为正数`,
            );
          }
          terms.push({ kind: "percent", value: (factor - 1) * 100, group, order: order++ });
        }
      }
    }
  }

  const buckets = new Map<string, { flat: ScanTerm[]; percent: ScanTerm[] }>();
  for (const term of terms) {
    let bucket = buckets.get(term.group);
    if (bucket === undefined) {
      bucket = { flat: [], percent: [] };
      buckets.set(term.group, bucket);
    }
    (term.kind === "flat" ? bucket.flat : bucket.percent).push(term);
  }

  let flatTotal = 0;
  let normalPercent = 0;
  const independentPercents: number[] = [];
  let count = 0;
  for (const [group, bucket] of buckets) {
    const policy =
      group === "other" ? { stackable: true, independentMultiplier: false } : scan.groupPolicies[group];
    const stackable = policy?.stackable ?? true;
    const independent = policy?.independentMultiplier ?? false;
    flatTotal += mergeTerms(bucket.flat, stackable);
    const percent = mergeTerms(bucket.percent, stackable);
    if (independent) independentPercents.push(percent);
    else normalPercent += percent;
    count += countTerms(bucket.flat, stackable) + countTerms(bucket.percent, stackable);
  }
  if (scan.op === "count") return count;

  let acc = base + flatTotal;
  acc *= Math.max(0, 1 + normalPercent / 100);
  for (const percent of independentPercents) {
    acc *= Math.max(0, 1 + percent / 100);
  }
  return acc;
}

/**
 * get_buffs 编译声明 + 已解析目标名 → 等价 scan 绑定（与 scan 共用求值引擎：
 * base + Σflat 后按普通/独立乘区聚合）。
 */
function getBuffsScan(decl: GetBuffsDecl, target: string, base: string): ScanBinding {
  return {
    sources: decl.sources,
    pattern: decl.pattern,
    target,
    base,
    op: "sum",
    matcher: decl.matcher,
    groupPolicies: decl.groupPolicies,
  };
}

/**
 * 实例侧具体路径上最近外层 map 的键名：沿声明树下行，每次进入 map 节点时记录当前段，
 * 无外层 map = undefined。
 */
export function enclosingMapKeyOf(declRoot: DeclNode, concretePath: string): string | undefined {
  let node: DeclNode = declRoot;
  let mapKey: string | undefined;
  for (const seg of splitVarPath(concretePath)) {
    if (node.kind === "terminal") break;
    if (node.kind === "map") {
      mapKey = seg;
      node = node.element;
      continue;
    }
    if (node.kind === "array") {
      node = node.element;
      continue;
    }
    const child = node.children[seg];
    if (child === undefined) break;
    node = child;
  }
  return mapKey;
}

// ---------------------------------------------------------------------------
// dice_sum 算子
// ---------------------------------------------------------------------------

/** 激活判定并展开 ref overlay；停用或未激活返回 undefined。 */
function resolveActiveNode(
  node: unknown,
  decl: DeclNode | undefined,
  ctx: RefResolveContext,
): unknown {
  if (isPlainObject(node) && !isTerminalInstance(node)) {
    let resolved: unknown = node;
    if (typeof node["ref"] === "string") {
      resolved = resolveNodeOverlay(node, ctx).resolved;
    }
    if (!isNodeEnabled(resolved)) return undefined;
    const declActiveWhen = decl !== undefined && decl.kind !== "terminal" ? decl.activeWhen : undefined;
    if (!isNodeActive(resolved, ctx, declActiveWhen)) return undefined;
    return resolved;
  }
  if (Array.isArray(node) && decl?.kind === "array") {
    if (!isNodeActive(node, ctx, decl.activeWhen)) return undefined;
  }
  return node;
}

/** 沿路径枚举所有激活的实例节点（支持数组与映射的 `[*]` 通配，逐段展开 ref 与校验 active_when/enabled）。 */
function collectActiveNodesAtPath(
  instanceRoot: unknown,
  declRoot: DeclNode,
  dottedPath: string,
  ctx: RefResolveContext,
): Array<{ node: unknown; decl: DeclNode | undefined }> {
  let fronts: Array<{ node: unknown; decl: DeclNode | undefined }> = [
    { node: instanceRoot, decl: declRoot },
  ];
  for (const seg of splitVarPath(dottedPath)) {
    const next: Array<{ node: unknown; decl: DeclNode | undefined }> = [];
    for (const front of fronts) {
      const cur = resolveActiveNode(front.node, front.decl, ctx);
      if (cur === undefined) continue;
      if ((!isPlainObject(cur) && !Array.isArray(cur)) || isTerminalInstance(cur)) continue;
      const curDecl = front.decl;
      if (seg === "*") {
        if (Array.isArray(cur)) {
          const childDecl = curDecl?.kind === "array" ? curDecl.element : undefined;
          for (const el of cur) {
            if (el !== undefined) next.push({ node: el, decl: childDecl });
          }
        } else {
          for (const [key, val] of Object.entries(cur)) {
            if (INSTANCE_META_KEYS.has(key) || val === undefined) continue;
            const childDecl =
              curDecl?.kind === "map"
                ? curDecl.element
                : curDecl?.kind === "container"
                  ? curDecl.children[key]
                  : undefined;
            next.push({ node: val, decl: childDecl });
          }
        }
        continue;
      }
      if (Array.isArray(cur)) {
        if (!/^\d+$/.test(seg)) continue;
        const val = cur[Number(seg)];
        if (val === undefined) continue;
        const childDecl = curDecl?.kind === "array" ? curDecl.element : undefined;
        next.push({ node: val, decl: childDecl });
        continue;
      }
      const val = cur[seg];
      if (val === undefined) continue;
      const childDecl =
        curDecl?.kind === "map"
          ? curDecl.element
          : curDecl?.kind === "container"
            ? curDecl.children[seg]
            : undefined;
      next.push({ node: val, decl: childDecl });
    }
    fronts = next;
    if (fronts.length === 0) break;
  }
  const active: Array<{ node: unknown; decl: DeclNode | undefined }> = [];
  for (const front of fronts) {
    const cur = resolveActiveNode(front.node, front.decl, ctx);
    if (cur !== undefined) active.push({ node: cur, decl: front.decl });
  }
  return active;
}

/** 读取节点或末端外壳的裸值。 */
function unwrapTerminalValue(node: unknown): unknown {
  return isTerminalInstance(node) ? node.value : node;
}

/** 从已激活的容器条目读取子字段裸值（支持沿途 ref/enabled/active_when 拦截）。 */
function readEntryField(
  entry: { node: unknown; decl: DeclNode | undefined },
  fieldPath: string,
  ctx: RefResolveContext,
): unknown {
  return unwrapTerminalValue(instanceAtPath(entry.node, fieldPath, ctx, entry.decl));
}

/** 收集字符串或字符串数组中的非空骰子文本。 */
function pushDiceStrings(raw: unknown, out: string[]): void {
  if (typeof raw === "string") {
    if (raw.trim() !== "") out.push(raw);
    return;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && item.trim() !== "") out.push(item);
    }
  }
}

/**
 * 求值 `dice_sum` 算子：沿 `decl.paths` 收集全部激活条目/末端的受限骰子表达式，
 * 按 `filterField`/`filterValue` 与能力集合（`decl.abilities` 与 `options.actionAbilities`）
 * 过滤后，返回经 `normalizeDiceExpr` 归一化的字符串。
 */
export function evalDiceSum(
  decl: DiceSumDecl,
  instanceRoot: unknown,
  declRoot: DeclNode,
  refCtx: RefResolveContext,
  options?: {
    mapKey?: string | undefined;
    actionAbilities?: readonly string[] | undefined;
  },
): string {
  const collected: string[] = [];

  // 计算生效的能力过滤集：静态预览不传 actionAbilities；若 decl.abilities 亦省略则不过滤。
  let allowedAbilities: Set<string> | undefined;
  if (options?.actionAbilities !== undefined) {
    if (decl.abilities !== undefined) {
      const actionSet = new Set(options.actionAbilities);
      allowedAbilities = new Set(decl.abilities.filter((a) => actionSet.has(a)));
    } else {
      allowedAbilities = new Set(options.actionAbilities);
    }
  } else if (decl.abilities !== undefined) {
    allowedAbilities = new Set(decl.abilities);
  }

  for (const p of decl.paths) {
    const entries = collectActiveNodesAtPath(instanceRoot, declRoot, p, refCtx);
    for (const entry of entries) {
      if (decl.diceField === undefined) {
        pushDiceStrings(unwrapTerminalValue(entry.node), collected);
        continue;
      }
      if (!isPlainObject(entry.node) || isTerminalInstance(entry.node)) continue;
      if (decl.filterField !== undefined) {
        const targetValue = decl.filterValue !== undefined ? decl.filterValue : options?.mapKey;
        if (targetValue === undefined) continue;
        const actual = readEntryField(entry, decl.filterField, refCtx);
        if (actual !== targetValue) continue;
      }
      if (allowedAbilities !== undefined && decl.abilityField !== undefined) {
        const rawAbilities = readEntryField(entry, decl.abilityField, refCtx);
        const entryAbilities = Array.isArray(rawAbilities)
          ? rawAbilities
              .filter((a): a is string => typeof a === "string")
              .map((a) => a.trim())
              .filter((a) => a !== "")
          : [];
        if (entryAbilities.length === 0) {
          if (!decl.includeUnscoped) continue;
        } else if (!entryAbilities.some((a) => allowedAbilities.has(a))) {
          continue;
        }
      }
      const rawDice = readEntryField(entry, decl.diceField, refCtx);
      pushDiceStrings(rawDice, collected);
    }
  }

  return normalizeDiceExpr(collected);
}

/**
 * path 绑定的标量取值：数字须有限，string / boolean 原样，其余类型（列表、null 等）报错。
 */
function pathFormulaValue(raw: unknown, key: string, path: string): FormulaValue {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`从动公式绑定 "${key}"（路径 "${path}"）取不到有限数值`);
    return raw;
  }
  if (typeof raw === "string" || typeof raw === "boolean") return raw;
  throw new Error(
    `从动公式绑定 "${key}"（路径 "${path}"）取不到标量值（number / string / boolean）`,
  );
}

/**
 * 从动公式结果按末端声明类型收口：number 须为有限数值；boolean 接受布尔或非 NaN 数值
 * （数值按 != 0 归真）；string 须为字符串。
 */
function coerceDerivedValue(valueType: TerminalDecl["valueType"], raw: FormulaValue): FormulaValue {
  if (valueType === "number") {
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      throw new Error(`从动 number 末端的公式结果必须是有限数值，实为 ${typeof raw}`);
    }
    return raw;
  }
  if (valueType === "boolean") {
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "number" && !Number.isNaN(raw)) return raw !== 0;
    throw new Error(`从动 boolean 末端的公式结果必须是布尔或数值，实为 ${typeof raw}`);
  }
  if (valueType === "string") {
    if (typeof raw !== "string") {
      throw new Error(`从动 string 末端的公式结果必须是字符串，实为 ${typeof raw}`);
    }
    return raw;
  }
  throw new Error(`从动 expr 公式不支持 ${valueType} 末端`);
}

/**
 * 按声明的 formula 求值：expr = 先取齐全部 path 绑定标量（scope.resolve），数值子集
 * 另作 scan 条件作用域，再逐项算 scan 绑定，最后交给编译闭包并按末端类型收口；
 * union 走算子；get_buffs 只在显式 target 时可直接求值（省略 target 需实例侧路径，见
 * evalDerivedTarget）。
 */
export function evalDerived(
  declNode: TerminalDecl,
  instanceRoot: InstanceNode,
  scope: DerivedScope,
  worldRoot?: unknown,
): unknown {
  const effectiveWorld = worldRoot ?? scope.worldRoot;
  const f = declNode.formula;
  if (f === undefined) {
    throw new Error("evalDerived 要求末端声明带 formula");
  }
  if (f.kind === "expr") {
    const pathValues: Record<string, FormulaValue> = {};
    const numericPathValues: Record<string, number> = {};
    const scans: Array<{ key: string; scan: ScanBinding }> = [];
    for (const [key, bind] of Object.entries(f.binds)) {
      if (bind.kind === "scan") {
        scans.push({ key, scan: bind.scan });
        continue;
      }
      const v = pathFormulaValue(scope.resolve(bind.path), key, bind.path);
      pathValues[key] = v;
      if (typeof v === "number") numericPathValues[key] = v;
    }
    const scanValues: Record<string, number> = {};
    for (const { key, scan } of scans) {
      if (scope.declRoot === undefined) {
        throw new Error(`scan 绑定 "${key}" 求值需要 scope.declRoot`);
      }
      scanValues[key] = evalScanBinding(scan, instanceRoot, scope.declRoot, numericPathValues, effectiveWorld);
    }
    const raw = f.compiled.evaluateValue({ ...pathValues, ...scanValues });
    return coerceDerivedValue(declNode.valueType, raw);
  }
  if (f.kind === "get_buffs") {
    if (scope.declRoot === undefined) {
      throw new Error("get_buffs 求值需要 scope.declRoot");
    }
    if (f.buffs.target === undefined) {
      throw new Error("get_buffs 省略 target 时需要实例侧路径（经 evalDerivedTarget 求值）");
    }
    return evalScanBinding(
      getBuffsScan(f.buffs, f.buffs.target, f.buffs.base),
      instanceRoot,
      scope.declRoot,
      {},
      effectiveWorld,
    );
  }
  if (f.kind === "dice_sum") {
    if (scope.declRoot === undefined) {
      throw new Error("dice_sum 求值需要 scope.declRoot");
    }
    if (f.diceSum.filterField !== undefined && f.diceSum.filterValue === undefined) {
      throw new Error("dice_sum 省略 filter_value 时需要实例侧路径（经 evalDerivedTarget 求值）");
    }
    return evalDiceSum(f.diceSum, instanceRoot, scope.declRoot, {
      ownerRoot: instanceRoot,
      worldRoot: effectiveWorld,
    });
  }
  if (scope.declRoot === undefined) {
    throw new Error("union 求值需要 scope.declRoot");
  }
  return unionTerms(
    instanceRoot,
    scope.declRoot,
    f.terms,
    declNode.valueType === "ability_list" ? "ability" : "tag",
    effectiveWorld,
  );
}

// ---------------------------------------------------------------------------
// 写时级联：根级计划（模板声明 ∪ 实例 formula）与实例侧目标求值
// ---------------------------------------------------------------------------

/** 从动求值目标：实例侧具体路径（数组层已枚举为元素下标）+ 生效 formula。 */
export interface DerivedTarget {
  path: string;
  formula: FormulaDecl;
}

/** 实例侧具体路径 → 模板侧路径（数组/映射层以 "*" 占位；按声明树下行，不可下行时原样返回）。 */
function patternPathOf(declRoot: DeclNode, concretePath: string): string {
  let node = declRoot;
  const out: string[] = [];
  for (const seg of splitVarPath(concretePath)) {
    if (node.kind === "terminal") return concretePath;
    if (node.kind === "array" || node.kind === "map") {
      out.push("*");
      node = node.element;
      continue;
    }
    const child = node.children[seg];
    if (child === undefined) return concretePath;
    out.push(seg);
    node = child;
  }
  return out.join(".");
}

/**
 * 模板侧路径按实例树把 "*" 通配段枚举为实例键/元素下标（无实例的数组 = 零展开；
 * 普通段实例缺失不截断——从动末端允许有声明无实例，求值时再判定）。characters 根
 * 等 cid 键控记录枚举键，结构化数组枚举数字下标——两种通配语义按实例形状分派。
 */
function expandWildcard(
  instanceRoot: unknown,
  patternPath: string,
  declRoot?: DeclNode,
  ctx?: RefResolveContext,
): string[] {
  let fronts: Array<{ node: unknown; segs: string[]; decl: DeclNode | undefined }> = [
    { node: instanceRoot, segs: [], decl: declRoot },
  ];
  for (const seg of patternPath.split(".")) {
    const next: Array<{ node: unknown; segs: string[]; decl: DeclNode | undefined }> = [];
    for (const f of fronts) {
      let curNode = f.node;
      if (ctx !== undefined) {
        if (isPlainObject(curNode) && !isTerminalInstance(curNode)) {
          if (typeof curNode["ref"] === "string") {
            curNode = resolveNodeOverlay(curNode, ctx).resolved;
          }
          if (!isNodeEnabled(curNode)) continue;
          const declActiveWhen =
            f.decl !== undefined && f.decl.kind !== "terminal" ? f.decl.activeWhen : undefined;
          if (!isNodeActive(curNode, ctx, declActiveWhen)) continue;
        } else if (Array.isArray(curNode) && f.decl?.kind === "array") {
          if (!isNodeActive(curNode, ctx, f.decl.activeWhen)) continue;
        }
      } else if (isPlainObject(curNode) && !isTerminalInstance(curNode) && !isNodeEnabled(curNode)) {
        continue;
      }
      const container =
        isPlainObject(curNode) && !isTerminalInstance(curNode)
          ? (curNode as Record<string, unknown>)
          : Array.isArray(curNode)
            ? (curNode as unknown as Record<string, unknown>)
            : undefined;
      if (seg === "*") {
        const isArr = Array.isArray(curNode);
        for (const key of Object.keys(container ?? {})) {
          if (!isArr && INSTANCE_META_KEYS.has(key)) continue;
          const childDecl =
            f.decl?.kind === "array" || f.decl?.kind === "map"
              ? f.decl.element
              : f.decl?.kind === "container"
                ? f.decl.children[key]
                : undefined;
          next.push({
            node: (container as Record<string, unknown>)[key],
            segs: [...f.segs, key],
            decl: childDecl,
          });
        }
      } else {
        const childDecl =
          f.decl?.kind === "array" || f.decl?.kind === "map"
            ? f.decl.element
            : f.decl?.kind === "container"
              ? f.decl.children[seg]
              : undefined;
        next.push({ node: container?.[seg], segs: [...f.segs, seg], decl: childDecl });
      }
    }
    fronts = next;
  }
  return fronts.map((f) => f.segs.join("."));
}

/** 根声明是否为角色根（attachtags/has_tag 两个保留末端是角色根的必备声明）。 */
function rootAllowsSys(declRoot: DeclNode): boolean {
  if (declRoot.kind !== "container") return false;
  return Object.hasOwn(declRoot.children, "attachtags") && Object.hasOwn(declRoot.children, "has_tag");
}

/**
 * 按声明树下行收集实例携带的 formula（实例侧具体路径；声明外实例不感知）。实例树节点
 * 只存 JSON 纯净的原始声明；这里按同根声明现场编译（与模板声明同一套闭包/路径校验），
 * 编译产物只进求值计划，不回写实例。
 */
function collectInstanceFormulas(
  declRoot: DeclNode,
  decl: DeclNode,
  inst: unknown,
  path: string,
  allowSys: boolean,
  out: Array<{ path: string; formula: FormulaDecl }>,
  ctx?: RefResolveContext,
): void {
  if (decl.kind === "terminal") {
    if (isTerminalInstance(inst) && inst.formula !== undefined) {
      out.push({
        path,
        formula: validateFormulaSpec(
          inst.formula,
          decl.valueType,
          declRoot,
          path === "" ? "<根>" : path,
          allowSys,
        ),
      });
    }
    return;
  }
  if (decl.kind === "array") {
    if (!Array.isArray(inst)) return;
    if (ctx !== undefined && !isNodeActive(inst, ctx, decl.activeWhen)) return;
    inst.forEach((el, i) => collectInstanceFormulas(declRoot, decl.element, el, `${path}.${i}`, allowSys, out, ctx));
    return;
  }
  let effectiveInst = inst;
  if (ctx !== undefined && isPlainObject(inst) && !isTerminalInstance(inst)) {
    if (typeof inst["ref"] === "string") {
      effectiveInst = resolveNodeOverlay(inst, ctx).resolved;
    }
    if (!isNodeActive(effectiveInst, ctx, decl.activeWhen)) return;
  }
  if (decl.kind === "map") {
    if (!isPlainObject(effectiveInst) || isTerminalInstance(effectiveInst)) return;
    for (const [key, element] of Object.entries(effectiveInst)) {
      if (INSTANCE_META_KEYS.has(key)) continue;
      collectInstanceFormulas(declRoot, decl.element, element, path === "" ? key : `${path}.${key}`, allowSys, out, ctx);
    }
    return;
  }
  if (!isPlainObject(effectiveInst) || isTerminalInstance(effectiveInst)) return;
  for (const [key, child] of Object.entries(decl.children)) {
    collectInstanceFormulas(declRoot, child, effectiveInst[key], path === "" ? key : `${path}.${key}`, allowSys, out, ctx);
  }
}

/** 模板侧路径的数组挂载前缀（formula 的 binds/paths 解析基准）：含 "*" = 截至末个 "*" 段；否则根。 */
function mountPrefixOf(patternPath: string): string {
  const segs = patternPath.split(".");
  const last = segs.lastIndexOf("*");
  return last < 0 ? "" : segs.slice(0, last + 1).join(".");
}

/**
 * 数组/映射元素结构内的 formula 改写到挂载路径基准：expr 的 binds / scan 的 source+base
 * 与 union 的 attach/ban paths 补前缀（sys 项原样）；get_buffs 只给 base 补前缀，sources
 * 保持属主根路径不变。"*" 段求值时替换为元素下标/动态键。
 */
function rebaseFormula(f: FormulaDecl, mount: string): FormulaDecl {
  if (mount === "") return f;
  if (f.kind === "expr") {
    const binds: Record<string, BindDecl> = {};
    for (const [key, bind] of Object.entries(f.binds)) {
      binds[key] =
        bind.kind === "path"
          ? { kind: "path", path: `${mount}.${bind.path}` }
          : {
              kind: "scan",
              scan: {
                ...bind.scan,
                sources: bind.scan.sources.map((source) => ({ ...source, path: `${mount}.${source.path}` })),
                base: `${mount}.${bind.scan.base}`,
              },
            };
    }
    return { ...f, binds };
  }
  if (f.kind === "union") {
    return {
      kind: "union",
      terms: f.terms.map((t): UnionTermDecl => {
        if (t.kind === "attach") return { kind: "attach", paths: t.paths.map((p) => `${mount}.${p}`) };
        if (t.kind === "ban") return { kind: "ban", paths: t.paths.map((p) => `${mount}.${p}`) };
        return t;
      }),
    };
  }
  if (f.kind === "dice_sum") return f;
  return { kind: "get_buffs", buffs: { ...f.buffs, base: `${mount}.${f.buffs.base}` } };
}

/**
 * 根级从动计划（写时级联用）：模板声明 formula ∪ 实例携带 formula（实例覆盖同路径
 * 模板声明），依赖图拓扑排序（成环 = 抛错）后把 "*" 通配段按实例树枚举为元素下标。
 * 输出 = 按求值顺序排列的实例侧求值目标。数组元素结构内的 formula 的依赖以元素
 * 结构根为基准，并入计划时按挂载路径补齐前缀。实例携带的 formula 按同根声明现场编译
 * （allowSys 缺省按根形态推断：角色根放行 union sys 项，world 根一律拒）。
 */
export function buildRootDerivedPlan(
  declRoot: DeclNode,
  instanceRoot: InstanceNode,
  allowSys: boolean = rootAllowsSys(declRoot),
  worldRoot?: unknown,
): DerivedTarget[] {
  const ctx: RefResolveContext = { ownerRoot: instanceRoot, worldRoot };
  const tplDerived: Array<{ path: string; decl: TerminalDecl }> = [];
  collectDerived(declRoot, "", tplDerived);
  const tplPaths = new Set(tplDerived.map((d) => d.path));

  const instFormulas: Array<{ path: string; formula: FormulaDecl }> = [];
  collectInstanceFormulas(declRoot, declRoot, instanceRoot, "", allowSys, instFormulas, ctx);

  const nodes: PlanNode[] = [];
  const tplFormulaByPath = new Map<string, FormulaDecl>();
  for (const { path, decl } of tplDerived) {
    const formula = rebaseFormula(decl.formula!, mountPrefixOf(path));
    tplFormulaByPath.set(path, formula);
    nodes.push({ path, deps: formulaDeps(path, formula) });
  }
  // 实例 formula：模板同路径已有声明 = 展开阶段覆盖；否则 = 独立从动节点（实例侧具体路径）
  for (const { path, formula } of instFormulas) {
    if (tplPaths.has(patternPathOf(declRoot, path))) continue;
    nodes.push({ path, deps: formulaDeps(path, formula) });
  }

  const ordered = topoSortDerived(nodes);
  const instFormulaByPath = new Map(instFormulas.map((d) => [d.path, d.formula]));
  const targets: DerivedTarget[] = [];
  for (const node of ordered) {
    const tplFormula = tplFormulaByPath.get(node.path);
    if (tplFormula === undefined) {
      targets.push({ path: node.path, formula: instFormulaByPath.get(node.path)! });
      continue;
    }
    for (const concrete of expandWildcard(instanceRoot, node.path, declRoot, ctx)) {
      targets.push({ path: concrete, formula: instFormulaByPath.get(concrete) ?? tplFormula });
    }
  }
  return targets;
}

/**
 * 实例侧路径的真实末端类型：按声明树下行取 terminal 的 valueType，
 * 不可解析 / 非末端（理论上不出现）= 兜底 number。
 */
function derivedValueTypeOf(declRoot: DeclNode, path: string): TerminalDecl["valueType"] {
  try {
    const decl = resolveDeclPath(declRoot, path);
    return decl.kind === "terminal" ? decl.valueType : "number";
  } catch {
    return "number";
  }
}

/**
 * 求值一个实例侧从动目标：expr = binds 逐项把 "*" 段替换为具体下标后取值（path 绑定走
 * readTerminal，scan 的 source/base 同样替换）；path 依赖末端或 scan 的 base 无实例
 * （取不到值）= 返回 undefined（跳过重算，保持现值，不报错），scan 的 source 缺实例 =
 * 该路径无文本；union = 内置算子（attach 子树缺失按空集；sys 项直接从投影实例取属主
 * 系统字段）；get_buffs 的 base 无实例同 expr 的跳过口径，省略 target 时按实例侧路径
 * 取最近外层 map 的键名。expr 结果按实例侧路径的真实末端类型收口（number / string /
 * boolean）。
 */
export function evalDerivedTarget(
  target: DerivedTarget,
  declRoot: DeclNode,
  instanceRoot: InstanceNode,
  worldRoot?: unknown,
): unknown {
  const ctx: RefResolveContext = { ownerRoot: instanceRoot, worldRoot };
  const segs = target.path.split(".");
  const subst = (p: string): string =>
    p
      .split(".")
      .map((s, i) => (s === "*" ? (segs[i] ?? s) : s))
      .join(".");
  const f = target.formula;
  if (f.kind === "expr") {
    const binds: Record<string, BindDecl> = {};
    for (const [key, bind] of Object.entries(f.binds)) {
      if (bind.kind === "path") {
        const path = subst(bind.path);
        if (readTerminalResolved(instanceRoot, declRoot, path, ctx) === undefined) return undefined;
        binds[key] = { kind: "path", path };
        continue;
      }
      const base = subst(bind.scan.base);
      // count 不依赖 base 实例；sum 的 base 无实例 = 跳过重算（保持现值）
      if (bind.scan.op === "sum" && readTerminalResolved(instanceRoot, declRoot, base, ctx) === undefined) {
        return undefined;
      }
      binds[key] = {
        kind: "scan",
        scan: {
          ...bind.scan,
          sources: bind.scan.sources.map((source) => ({ ...source, path: subst(source.path) })),
          base,
        },
      };
    }
    const decl: TerminalDecl = {
      kind: "terminal",
      valueType: derivedValueTypeOf(declRoot, target.path),
      formula: { ...f, binds },
    };
    return evalDerived(
      decl,
      instanceRoot,
      {
        resolve: (p) => readTerminalResolved(instanceRoot, declRoot, p, ctx),
        declRoot,
        worldRoot,
      },
      worldRoot,
    );
  }
  if (f.kind === "get_buffs") {
    const base = subst(f.buffs.base);
    // base 有声明无实例 = 跳过重算（与 scan 的 sum 口径一致）
    if (readTerminalResolved(instanceRoot, declRoot, base, ctx) === undefined) return undefined;
    const resolvedTarget = f.buffs.target ?? enclosingMapKeyOf(declRoot, target.path);
    if (resolvedTarget === undefined) {
      throw new Error(`get_buffs 省略 target 时只能声明在 map 元素结构内（${target.path}）`);
    }
    // sources 固定按属主根解析，不做实例路径替换
    return evalScanBinding(getBuffsScan(f.buffs, resolvedTarget, base), instanceRoot, declRoot, {}, worldRoot);
  }
  if (f.kind === "dice_sum") {
    const needsMapKey = f.diceSum.filterField !== undefined && f.diceSum.filterValue === undefined;
    const mapKey = needsMapKey ? enclosingMapKeyOf(declRoot, target.path) : undefined;
    if (needsMapKey && mapKey === undefined) {
      throw new Error(
        `dice_sum 指定 filter_field 且省略 filter_value 时只能声明在 map 元素结构内（${target.path}）`,
      );
    }
    return evalDiceSum(f.diceSum, instanceRoot, declRoot, ctx, { mapKey });
  }
  const decl: TerminalDecl = {
    kind: "terminal",
    valueType: derivedValueTypeOf(declRoot, target.path),
    formula: {
      kind: "union",
      terms: f.terms.map((t): UnionTermDecl => {
        if (t.kind === "attach") return { kind: "attach", paths: t.paths.map(subst) };
        if (t.kind === "ban") return { kind: "ban", paths: t.paths.map(subst) };
        return t;
      }),
    },
  };
  return evalDerived(decl, instanceRoot, { resolve: () => undefined, declRoot, worldRoot }, worldRoot);
}

/**
 * 根级计划是否声明了只读 time 依赖（`time.*` 根内相对绑定）。时钟推进后只对这类角色根
 * 级联（time 绑定不进入普通跨根依赖图，由调度器统一触发）。
 */
export function targetsUseTimeDependencies(targets: readonly DerivedTarget[]): boolean {
  const pathUsesTime = (path: string): boolean => splitVarPath(path)[0] === "time";
  const sourceUsesTime = (source: ScanSource): boolean => {
    if (pathUsesTime(source.path)) return true;
    if (source.groupBy === undefined) return false;
    const owner = source.path.split(".").slice(0, -1).join(".");
    return pathUsesTime(owner === "" ? source.groupBy : `${owner}.${source.groupBy}`);
  };
  const formulaUsesTime = (f: FormulaDecl): boolean => {
    if (f.kind === "union") {
      return f.terms.some(
        (t) => (t.kind === "attach" || t.kind === "ban") && t.paths.some(pathUsesTime),
      );
    }
    if (f.kind === "get_buffs") {
      return f.buffs.sources.some(sourceUsesTime) || pathUsesTime(f.buffs.base);
    }
    if (f.kind === "dice_sum") {
      return f.diceSum.paths.some(pathUsesTime);
    }
    return Object.values(f.binds).some((bind) =>
      bind.kind === "path"
        ? pathUsesTime(bind.path)
        : bind.scan.sources.some(sourceUsesTime) || pathUsesTime(bind.scan.base),
    );
  };
  return targets.some((target) => formulaUsesTime(target.formula));
}
