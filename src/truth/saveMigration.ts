/**
 * 存档版本 30 → 31 的一次性迁移（单树化；纯函数零 IO）。
 *
 * 读档时由 GenerationRepository 在严格 codec 之前挂钩：先读裸 JSON 取 schema_version，
 * 30 = 迁移，31 = 直通；其它版本 = version 错误（不迁移、不回退旧格式）。
 *
 * 迁移内容（顺序固定）：
 * 1. 路径字符串重写：`characters.<键>.vars.` / `characters[*].vars.` → 去存储层，
 *    作用于 sys.varsTemplate、sys.progression、world.actions 与 prompts 文本；
 * 2. 角色：旧 typed 顶层 + 作者 vars 子树 → 单树（框架字段成外壳、系统末端 TAG 侧车
 *    按 splitVarPath 落到末端外壳 tags、initiative null → 两 null 末端、默认值补齐、
 *    作者 vars normalize 后并入根），再整树 normalizeInstance + validateRequiredNodes +
 *    框架字段语义校验（错误带 `characters.<cid>.<路径>`）；
 * 3. world：actions 路径重写后按档内模板 normalize + 必须有校验；缺 time 用装配期
 *    缺省，time 已在但缺 periods 补默认时段（不改作者变量的默认值）；
 * 4. 历史账本：sys.pipeline.current.changes 与 archive[].changes 的 path 去 `.vars.`；
 *    characters 域裸值按声明展开为末端外壳（tags = 末端当前 tags），null → null 值
 *    外壳；解析不到声明 = 迁移失败。
 *
 * 失败一律 `SaveLoadError("version", "存档迁移失败（<file>#<pointer>）：<原因>")`；
 * 不做部分加载。迁移写入属于 program 通道（不经过外部写入口）。
 */
import { resolveDeclPath, type DeclNode } from "../vars/template.js";
import { defaultWorldTimeInstance } from "../vars/systemWorld.js";
import type { TagMount, TerminalInstance } from "../vars/tree.js";
import {
  isTerminalInstance,
  normalizeInstance,
  validateRequiredNodes,
} from "../vars/tree.js";
import { validateFrameworkTree } from "../vars/systemChar.js";
import { toCharacterTree, type CharacterTree } from "./charactersStore.js";
import { getByPath } from "./varChanges.js";
import { parseSys, type ParsedSys } from "./sysStore.js";
import { SAVE_SCHEMA_VERSION } from "./saveSchema.js";
import { SaveLoadError } from "./validation/errors.js";

/** 裸 JSON 七文件载荷（迁移入口 = 严格 codec 之前的原始形状）。 */
export interface RawSaveFiles {
  world: unknown;
  sys: unknown;
  characters: unknown;
  events: unknown;
  archive: unknown;
  lores: unknown;
  prompts: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const CHARACTER_PATH_PREFIX = "characters.";

/** 迁移失败：统一 version 类错误 + 文件#指针定位。 */
function migrationFail(file: string, pointer: string, cause: unknown): never {
  const reason = cause instanceof Error ? cause.message : String(cause);
  throw new SaveLoadError("version", `存档迁移失败（${file}#${pointer}）：${reason}`, { cause });
}

/** JSON Pointer 段转义（`~` → `~0`、`/` → `~1`）。 */
function pointerOf(...segments: (string | number)[]): string {
  if (segments.length === 0) return "";
  return `/${segments
    .map((segment) => String(segment).replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("/")}`;
}

// ---------------------------------------------------------------------------
// 路径字符串重写（去存储层 `vars.`）
// ---------------------------------------------------------------------------

/** `characters[*].vars.` → `characters[*].`（目录通配形态；`[数字]` 不是合法目录寻址，留作残留失败）。 */
const WILDCARD_VARS_PATH = /characters\[(\*)\]\.vars\./g;
/** `characters.<键>.vars.` → `characters.<键>.`（键含 {cid}/{actor}/{target} 模板键名）。 */
const KEYED_VARS_PATH = /characters\.([^.[\]\s"']+)\.vars\./g;
/** 重写后的残留（无法按新路径表达的旧形态）= 迁移失败。 */
const LEFTOVER_VARS_PATH = /characters(?:\[[^\]]*\]|\.[^.[\]\s"']+)\.vars(?:\b)/;

function rewritePathText(text: string): string {
  return text.replace(WILDCARD_VARS_PATH, "characters[$1].").replace(KEYED_VARS_PATH, "characters.$1.");
}

/**
 * 深走字符串值做路径重写：只改字符串（路径/模板文本），不改数字/布尔；返回新结构。
 * 重写后仍含旧 `vars` 存储层 = 迁移失败（无法重写的路径）。
 */
function rewriteStringsDeep(
  value: unknown,
  file: string,
  segments: (string | number)[] = [],
): unknown {
  if (typeof value === "string") {
    const rewritten = rewritePathText(value);
    if (LEFTOVER_VARS_PATH.test(rewritten)) {
      migrationFail(file, pointerOf(...segments), new Error(`路径含无法重写的旧存储层: ${JSON.stringify(value)}`));
    }
    return rewritten;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => rewriteStringsDeep(item, file, [...segments, index]));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = rewriteStringsDeep(child, file, [...segments, key]);
    }
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// 角色：typed 状态 → 单树
// ---------------------------------------------------------------------------

function authorVarsOf(legacy: Record<string, unknown>): unknown {
  return legacy["vars"] === undefined ? {} : legacy["vars"];
}

/** 角色 typed 状态 → 单树（author vars normalize 后并入根，再整树 normalize + 存在性/语义校验）。 */
function migrateCharacter(
  cid: string,
  legacy: Record<string, unknown>,
  parsed: ParsedSys,
): CharacterTree {
  const at = `${CHARACTER_PATH_PREFIX}${cid}`;
  const pointerBase = pointerOf("characters", cid);
  let authorVars: Record<string, unknown>;
  try {
    authorVars = normalizeInstance(
      authorVarsOf(legacy),
      parsed.template.characterVars,
      at,
      undefined,
      true,
      parsed.template.character,
    ) as Record<string, unknown>;
  } catch (error) {
    migrationFail("characters.json", `${pointerBase}/vars`, error);
  }
  let tree: CharacterTree;
  try {
    tree = toCharacterTree({ ...legacy, vars: authorVars }, at);
  } catch (error) {
    migrationFail("characters.json", pointerBase, error);
  }
  // 目录键是身份唯一出处：cid 由迁移通道程序写入。
  const cidShell = tree["cid"];
  tree["cid"] = {
    value: cid,
    tags: isTerminalInstance(cidShell) ? cidShell.tags : [],
  } satisfies TerminalInstance;
  let normalized: CharacterTree;
  try {
    normalized = normalizeInstance(
      tree,
      parsed.template.character,
      at,
      undefined,
      true,
      parsed.template.character,
    ) as CharacterTree;
  } catch (error) {
    migrationFail("characters.json", pointerBase, error);
  }
  try {
    validateRequiredNodes(at, parsed.template.character, normalized);
  } catch (error) {
    migrationFail("characters.json", pointerBase, error);
  }
  try {
    validateFrameworkTree(normalized as Record<string, unknown>);
  } catch (error) {
    migrationFail("characters.json", pointerBase, error);
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// 世界：路径重写 + 校验（缺 time 用装配期缺省）
// ---------------------------------------------------------------------------

function migrateWorld(raw: unknown, parsed: ParsedSys): Record<string, unknown> {
  const file = "world.json";
  if (!isPlainObject(raw)) migrationFail(file, "", new Error("world 载荷必须是对象"));
  if (!isPlainObject(raw["world"])) migrationFail(file, "/world", new Error("world 载荷必须是 {world: 变量树}"));
  const tree = { ...(raw["world"] as Record<string, unknown>) };
  if (tree["actions"] !== undefined) {
    tree["actions"] = rewriteStringsDeep(tree["actions"], file, ["actions"]);
  }
  if (tree["time"] === undefined) {
    tree["time"] = defaultWorldTimeInstance();
  } else if (isPlainObject(tree["time"]) && (tree["time"] as Record<string, unknown>)["periods"] === undefined) {
    // time 锚已在但缺时段表：补装配期默认时段（其余 time 末端缺失仍按「必须有」拒绝）
    const defaults = defaultWorldTimeInstance() as Record<string, unknown>;
    tree["time"] = { ...(tree["time"] as Record<string, unknown>), periods: defaults["periods"] };
  }
  let normalized: Record<string, unknown>;
  try {
    normalized = normalizeInstance(tree, parsed.template.world, "world", undefined) as Record<string, unknown>;
  } catch (error) {
    migrationFail(file, "", error);
  }
  try {
    validateRequiredNodes("world", parsed.template.world, normalized);
  } catch (error) {
    migrationFail(file, "", error);
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// 历史账本：path 去 `.vars.` + 裸值 → 末端外壳
// ---------------------------------------------------------------------------

/** 历史值 → 单树节点（终端裸值 = {value, tags: 当前 tags}；容器/数组按声明递归）。 */
function ledgerNode(
  raw: unknown,
  decl: DeclNode,
  current: unknown,
  file: string,
  pointer: string,
  path: string,
): unknown {
  const tagListOf = (node: unknown): TagMount[] => (isTerminalInstance(node) ? node.tags : []);
  const build = (value: unknown, node: DeclNode, cur: unknown, at: string): unknown => {
    if (node.kind === "terminal") {
      if (isTerminalInstance(value)) return value;
      // 裸值 → 外壳（tags = 末端当前 tags）；null = 无值（tags 归空）
      return {
        value: (value === undefined ? null : value) as TerminalInstance["value"],
        tags: value === null || value === undefined ? [] : tagListOf(cur),
      } satisfies TerminalInstance;
    }
    if (node.kind === "array") {
      if (!Array.isArray(value)) {
        migrationFail(file, pointer, new Error(`历史路径 "${at}" 的值必须是数组`));
      }
      const currentList = Array.isArray(cur) ? cur : [];
      return value.map((element, index) => build(element, node.element, currentList[index], `${at}[${index}]`));
    }
    if (value === null) {
      // typed null 容器（v30 只有 initiative）：可空末端清空（null = 无值，tags 归空）
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node.children)) {
        if (child.kind === "terminal") out[key] = { value: null, tags: [] };
      }
      return out;
    }
    if (!isPlainObject(value)) {
      migrationFail(file, pointer, new Error(`历史路径 "${at}" 的值必须是对象`));
    }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const childDecl = node.children[key];
      if (childDecl === undefined) {
        migrationFail(file, pointer, new Error(`历史路径 "${at}.${key}" 不可解析：容器缺子键`));
      }
      out[key] = build(child, childDecl, isPlainObject(cur) ? cur[key] : undefined, `${at}.${key}`);
    }
    return out;
  };
  const candidate = build(raw, decl, current, path);
  try {
    return normalizeInstance(candidate, decl, path, undefined, true);
  } catch (error) {
    migrationFail(file, pointer, error);
  }
}

/** 单条 VarChange 迁移（path 去 `.vars.`；characters 域裸值展开为树节点）。 */
function migrateChange(
  raw: unknown,
  file: string,
  pointer: string,
  parsed: ParsedSys,
  trees: Readonly<Record<string, CharacterTree>>,
): unknown {
  if (!isPlainObject(raw)) migrationFail(file, pointer, new Error("变更记录必须是对象"));
  const rawPath = raw["path"];
  if (typeof rawPath !== "string") migrationFail(file, pointer, new Error("变更记录缺 path"));
  const path = rewritePathText(rawPath);
  if (LEFTOVER_VARS_PATH.test(path)) {
    migrationFail(file, pointer, new Error(`变更路径含无法重写的旧存储层: ${rawPath}`));
  }
  const out: Record<string, unknown> = { ...raw, path };
  if (!path.startsWith(CHARACTER_PATH_PREFIX)) return out;
  const restText = path.slice(CHARACTER_PATH_PREFIX.length);
  const dot = restText.indexOf(".");
  if (dot <= 0) migrationFail(file, pointer, new Error(`角色变更路径缺路径段: ${path}`));
  const cid = restText.slice(0, dot);
  const rel = restText.slice(dot + 1);
  const tree = trees[cid];
  if (tree === undefined) migrationFail(file, pointer, new Error(`角色变更指向未知角色: ${cid}`));
  let decl: DeclNode;
  try {
    decl = resolveDeclPath(parsed.template.character, rel);
  } catch (error) {
    migrationFail(file, pointer, error);
  }
  const current = getByPath(tree, rel);
  if (raw["before_exists"] !== false) {
    out["before"] = ledgerNode(raw["before"], decl, current, file, pointer, path);
  }
  if (raw["after_exists"] !== false) {
    out["after"] = ledgerNode(raw["after"], decl, current, file, pointer, path);
  }
  return out;
}

/** StepChanges（setup/effects 两段）迁移；结构缺失 = 原样返回。 */
function migrateStepChanges(
  raw: unknown,
  file: string,
  pointer: string,
  parsed: ParsedSys,
  trees: Readonly<Record<string, CharacterTree>>,
): unknown {
  if (!isPlainObject(raw)) return raw;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if ((key === "setup" || key === "effects") && Array.isArray(value)) {
      out[key] = value.map((change, index) =>
        migrateChange(change, file, `${pointer}/${key}/${index}`, parsed, trees),
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

function migrateArchive(
  raw: unknown,
  parsed: ParsedSys,
  trees: Readonly<Record<string, CharacterTree>>,
): unknown {
  if (!isPlainObject(raw)) migrationFail("archive.json", "", new Error("archive 载荷必须是对象"));
  const entries = raw["entries"];
  if (!Array.isArray(entries)) migrationFail("archive.json", "/entries", new Error("archive.entries 必须是数组"));
  const out = entries.map((entry, index) => {
    if (!isPlainObject(entry) || entry["changes"] === undefined) return entry;
    return {
      ...entry,
      changes: migrateStepChanges(entry["changes"], "archive.json", `/entries/${index}/changes`, parsed, trees),
    };
  });
  return { ...raw, entries: out };
}

// ---------------------------------------------------------------------------
// 进度配置：旧 perPoint 丢弃；缺 allocate = 无目标
// ---------------------------------------------------------------------------

function sanitizeProgression(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const out: Record<string, unknown> = { ...raw };
  delete out["perPoint"];
  if (!isPlainObject(out["allocate"])) out["allocate"] = { targets: [] };
  return out;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 版本 30 裸载荷 → 版本 31 裸载荷（严格 codec 之前调用；失败 = SaveLoadError("version")）。
 * 返回值与输入同形，交给同一套 File codec 解析。
 */
export function migrateSaveFiles(raw: RawSaveFiles): RawSaveFiles {
  if (!isPlainObject(raw.sys)) migrationFail("sys.json", "", new Error("sys 载荷必须是对象"));
  const sys: Record<string, unknown> = { ...raw.sys };
  sys["varsTemplate"] = rewriteStringsDeep(sys["varsTemplate"], "sys.json", ["varsTemplate"]);
  sys["progression"] = sanitizeProgression(
    rewriteStringsDeep(sys["progression"], "sys.json", ["progression"]),
  );
  let parsed: ParsedSys;
  try {
    parsed = parseSys({ ...sys, schema_version: SAVE_SCHEMA_VERSION });
  } catch (error) {
    migrationFail("sys.json", "", error);
  }

  if (!isPlainObject(raw.characters) || !isPlainObject(raw.characters["characters"])) {
    migrationFail("characters.json", "/characters", new Error("characters 载荷必须是 {characters: {cid: 状态}}"));
  }
  const legacyCharacters = raw.characters["characters"] as Record<string, unknown>;
  const trees: Record<string, CharacterTree> = {};
  for (const [cid, legacy] of Object.entries(legacyCharacters)) {
    if (!isPlainObject(legacy)) {
      migrationFail("characters.json", pointerOf("characters", cid), new Error("角色状态必须是对象"));
    }
    trees[cid] = migrateCharacter(cid, legacy, parsed);
  }

  const world = migrateWorld(raw.world, parsed);
  const prompts = rewriteStringsDeep(raw.prompts, "prompts.json");
  const archive = migrateArchive(raw.archive, parsed, trees);

  const pipeline = sys["pipeline"];
  const migratedPipeline = isPlainObject(pipeline) && pipeline["current"] !== undefined && pipeline["current"] !== null
    ? {
        ...pipeline,
        current: isPlainObject(pipeline["current"]) && pipeline["current"]["changes"] !== undefined
          ? {
              ...pipeline["current"],
              changes: migrateStepChanges(
                pipeline["current"]["changes"],
                "sys.json",
                "/pipeline/current/changes",
                parsed,
                trees,
              ),
            }
          : pipeline["current"],
      }
    : pipeline;

  return {
    world: { world },
    sys: { ...sys, schema_version: SAVE_SCHEMA_VERSION, pipeline: migratedPipeline },
    characters: { ...raw.characters, characters: trees },
    events: raw.events,
    archive,
    lores: raw.lores,
    prompts,
  };
}
