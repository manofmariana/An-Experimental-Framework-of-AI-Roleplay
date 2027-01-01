/**
 * 建角与晋升确定性落盘器（application 层，纯内存变异产标准 VarChange[]）。
 *
 * 将 GM 建角指令（create_secondary / create_primary / promote）与 gm.create_character 输出
 * 翻成按档内 character 模板 normalize + 级联的完整 CharacterTree，经 CharactersStore 的
 * 实体级通道（createCharacter / replaceCharacter）落盘，天然可回溯。
 */
import { normalizeCid } from "../truth/identity.js";
import { toCharacterTree, type CharacterTree } from "../truth/charactersStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { ParsedSys } from "../truth/sysStore.js";
import { makeVarChange, setByPath, type VarChange } from "../truth/varChanges.js";
import { cascadeRoot } from "../truth/varWrite.js";
import type { CharCreatePackage, CharOpRequest } from "../types.js";
import { evalTagsPool } from "../vars/derived.js";
import {
  characterEvalScope,
  EMPTY_PENDING_INVITATION,
  SYSTEM_CHAR_DECL_KEYS,
  unitTierOfTree,
  validateFrameworkTree,
} from "../vars/systemChar.js";
import {
  computeSwarmMultiplier,
  resolveDeclPath,
  type ContainerDecl,
  type VarsTemplate,
} from "../vars/template.js";
import {
  isTerminalInstance,
  normalizeInstance,
  validateRequiredNodes,
  type InstanceNode,
  type TerminalInstance,
} from "../vars/tree.js";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function deepMerge(
  base: Readonly<Record<string, unknown>>,
  overlay: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    const prior = out[key];
    out[key] = isPlainObject(prior) && isPlainObject(value) ? deepMerge(prior, value) : value;
  }
  return out;
}

function declaresPath(decl: ContainerDecl, relPath: string): boolean {
  try {
    resolveDeclPath(decl, relPath);
    return true;
  } catch {
    return false;
  }
}

function shell(value: unknown): TerminalInstance {
  return { value: value as TerminalInstance["value"], tags: [] };
}

function pkgProfileExtras(pkg: CharCreatePackage | undefined, characterDecl: ContainerDecl): Record<string, unknown> {
  if (pkg === undefined) return {};
  const extras: Record<string, unknown> = {};
  for (const key of ["gender", "age", "personality"] as const) {
    if (pkg[key] !== undefined && declaresPath(characterDecl, key)) {
      extras[key] = pkg[key];
    }
  }
  if (typeof pkg.location === "object" && pkg.location !== null) {
    const locExtras: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pkg.location)) {
      if (k === "name" || k === "coords" || v === undefined) continue;
      if (k === "level" && !declaresPath(characterDecl, "location.level")) continue;
      locExtras[k] = v;
    }
    if (Object.keys(locExtras).length > 0) extras["location"] = locExtras;
  }
  return extras;
}

/** 建角包 location.coords（系统可选数组字段；非数组或非对象元素由树构造过滤）。 */
function locationCoordsFrom(pkgLocation: CharCreatePackage["location"]): unknown[] | null {
  if (pkgLocation === undefined || typeof pkgLocation === "string") return null;
  const raw = (pkgLocation as Record<string, unknown>)["coords"];
  return Array.isArray(raw) ? raw : null;
}

function finalizeTree(
  cid: string,
  tree: CharacterTree,
  template: VarsTemplate,
  tier: "primary" | "secondary",
  worldRoot?: unknown,
): CharacterTree {
  const at = `characters.${cid}`;
  const normalized = normalizeInstance(
    tree,
    template.character,
    at,
    undefined,
    true,
    template.character,
  ) as CharacterTree;
  normalized["has_tag"] = {
    value: evalTagsPool(
      characterEvalScope(normalized, worldRoot as Readonly<Record<string, unknown>> | undefined),
      template.character,
      worldRoot,
    ),
    tags: [],
  } satisfies TerminalInstance;
  cascadeRoot(
    template.character,
    () => characterEvalScope(normalized, worldRoot as Readonly<Record<string, unknown>> | undefined),
    (relPath, nextShell) => {
      setByPath(normalized as Record<string, unknown>, relPath, nextShell);
      return makeVarChange(`${at}.${relPath}`, undefined, nextShell);
    },
    worldRoot,
    template.swarmScale,
  );
  validateRequiredNodes(at, template.character, normalized, {
    ownerRoot: normalized,
    worldRoot,
    tier,
  });
  validateFrameworkTree(normalized as Record<string, unknown>, { tier });
  return normalized;
}

function locationNameFrom(
  pkgLocation: CharCreatePackage["location"],
  fallback: string,
): string {
  if (typeof pkgLocation === "string") return pkgLocation;
  if (pkgLocation !== undefined) return pkgLocation.name;
  return fallback;
}

/** 构造次级单位变量树（只物化次级核心系统字段 + 模板声明的次级/传入作者变量）。 */
export function buildSecondaryTree(
  cid: string,
  request: Extract<CharOpRequest, { op: "create_secondary" }>,
  pkg: CharCreatePackage | undefined,
  template: VarsTemplate,
  clock: number,
  worldRoot?: unknown,
): CharacterTree {
  const at = `characters.${cid}`;
  const name = pkg?.name ?? request.name;
  const locationName = locationNameFrom(pkg?.location, request.location);
  const locationCoords = locationCoordsFrom(pkg?.location);
  const unitCount = pkg?.unit_count ?? request.unit_count ?? 1;
  const swarmMultiplier = computeSwarmMultiplier(unitCount, template.swarmScale);
  const reaction = pkg?.reaction ?? request.reaction ?? 5;
  const timer = request.timer === undefined ? clock : request.timer === null ? null : clock + request.timer;

  const rawAuthor = deepMerge(
    deepMerge({ attachtags: [] }, pkgProfileExtras(pkg, template.character)),
    deepMerge(request.vars ?? {}, pkg?.vars ?? {}),
  );
  const normalizedVars = normalizeInstance(
    rawAuthor,
    template.characterVars,
    at,
    undefined,
    true,
    template.character,
  ) as Record<string, unknown>;

  const tree = toCharacterTree(
    {
      cid,
      name,
      reaction,
      location: { name: locationName, ...(locationCoords !== null ? { coords: locationCoords } : {}) },
      timer,
      group: request.group ?? 0,
      initiative: null,
      acted: false,
      action_used: false,
      omniscience: pkg?.omniscience ?? 0,
      isPlayer: false,
      alive: unitCount > 0,
      unit_tier: "secondary",
      unit_count: unitCount,
      swarm_multiplier: swarmMultiplier,
      appearance: false,
      workingset: [],
      statuses: [],
      routes: {},
      vars: normalizedVars,
    },
    at,
  );
  return finalizeTree(cid, tree, template, "secondary", worldRoot);
}

/** 构造主角色变量树（完整主角色系统字段 + 作者变量）。 */
export function buildPrimaryTree(
  cid: string,
  request: Extract<CharOpRequest, { op: "create_primary" }>,
  pkg: CharCreatePackage | undefined,
  template: VarsTemplate,
  clock: number,
  worldRoot?: unknown,
): CharacterTree {
  const at = `characters.${cid}`;
  const name = pkg?.name ?? request.name;
  const locationName = locationNameFrom(pkg?.location, request.location);
  const locationCoords = locationCoordsFrom(pkg?.location);
  const level = pkg?.level ?? request.level ?? { current: 1, upgraded: 1 };
  const reaction = pkg?.reaction ?? request.reaction ?? 5;
  const timer = request.timer === undefined ? clock : request.timer === null ? null : clock + request.timer;

  const rawAuthor = deepMerge(
    deepMerge({ attachtags: [] }, pkgProfileExtras(pkg, template.character)),
    deepMerge(request.vars ?? {}, pkg?.vars ?? {}),
  );
  const normalizedVars = normalizeInstance(
    rawAuthor,
    template.characterVars,
    at,
    undefined,
    true,
    template.character,
  ) as Record<string, unknown>;

  const tree = toCharacterTree(
    {
      cid,
      name,
      reaction,
      location: { name: locationName, ...(locationCoords !== null ? { coords: locationCoords } : {}) },
      timer,
      group: request.group ?? 0,
      initiative: null,
      channel: null,
      channel_role: null,
      channel_methods: [],
      acted: false,
      action_used: false,
      level,
      bonus: 0,
      omniscience: pkg?.omniscience ?? 0,
      isPlayer: false,
      alive: true,
      relations: pkg?.relations ?? [],
      appearance: false,
      long_term_memory: pkg?.initial_memories ?? [],
      tools: pkg?.tools ?? [],
      statuses: [],
      routes: {},
      vars: normalizedVars,
    },
    at,
  );
  return finalizeTree(cid, tree, template, "primary", worldRoot);
}

/** 将现有次级单位树原位晋升为主角色树（补全重型主角色字段，并将 unit_count/swarm_multiplier 归一为 1）。 */
export function buildPromotedTree(
  existingTree: CharacterTree,
  request: Extract<CharOpRequest, { op: "promote" }>,
  pkg: CharCreatePackage | undefined,
  template: VarsTemplate,
  worldRoot?: unknown,
): CharacterTree {
  if (unitTierOfTree(existingTree as Record<string, unknown>) !== "secondary") {
    const cidNode = existingTree["cid"];
    const cidText = isTerminalInstance(cidNode) ? String(cidNode.value) : "unknown";
    throw new Error(`只有次级单位可以晋升为主角色（${cidText} 当前非 secondary）`);
  }
  const cloned = JSON.parse(JSON.stringify(existingTree)) as Record<string, InstanceNode>;
  const cidNode = cloned["cid"];
  const cid = isTerminalInstance(cidNode) ? String(cidNode.value) : normalizeCid(request.cid);
  const at = `characters.${cid}`;

  if (pkg?.name !== undefined || request.name !== undefined) {
    cloned["name"] = shell(pkg?.name ?? request.name);
  }
  if (pkg?.reaction !== undefined) {
    cloned["reaction"] = shell(pkg.reaction);
  }
  if (pkg?.omniscience !== undefined) {
    cloned["omniscience"] = shell(pkg.omniscience);
  }
  cloned["unit_tier"] = shell("primary");
  cloned["unit_count"] = shell(1);
  cloned["swarm_multiplier"] = shell(1);

  if (cloned["level"] === undefined || pkg?.level !== undefined) {
    const lv = pkg?.level ?? { current: 1, upgraded: 1 };
    const prevLevel = isPlainObject(cloned["level"]) ? cloned["level"] : {};
    cloned["level"] = {
      ...prevLevel,
      current: shell(lv.current),
      upgraded: shell(lv.upgraded),
    } as unknown as InstanceNode;
  }
  if (cloned["bonus"] === undefined) cloned["bonus"] = shell(0);
  if (cloned["channel"] === undefined) cloned["channel"] = shell(null);
  if (cloned["channel_role"] === undefined) cloned["channel_role"] = shell(null);
  if (cloned["channel_methods"] === undefined) cloned["channel_methods"] = shell([]);
  if (cloned["pending_invitation"] === undefined) {
    cloned["pending_invitation"] = {
      kind: shell(EMPTY_PENDING_INVITATION.kind),
      contact_seq: shell(EMPTY_PENDING_INVITATION.contact_seq),
      inviter: shell(EMPTY_PENDING_INVITATION.inviter),
      tool: shell(EMPTY_PENDING_INVITATION.tool),
      mode: shell(EMPTY_PENDING_INVITATION.mode),
      public_cids: shell([...EMPTY_PENDING_INVITATION.public_cids]),
      pre_wake_timer: shell(EMPTY_PENDING_INVITATION.pre_wake_timer),
      armed: shell(EMPTY_PENDING_INVITATION.armed),
    } as unknown as InstanceNode;
  }
  if (cloned["relations"] === undefined || pkg?.relations !== undefined) {
    cloned["relations"] = (pkg?.relations ?? []).map((rel) => {
      const out: Record<string, InstanceNode> = { cid: shell(rel.cid) };
      if (rel.name !== undefined) out["name"] = shell(rel.name);
      if (rel.impression !== undefined) out["impression"] = shell(rel.impression);
      for (const [k, v] of Object.entries(rel)) {
        if (k === "cid" || k === "name" || k === "impression" || v === undefined) continue;
        out[k] = shell(v);
      }
      return out;
    }) as unknown as InstanceNode;
  }
  if (cloned["long_term_memory"] === undefined || pkg?.initial_memories !== undefined) {
    cloned["long_term_memory"] = shell([...(pkg?.initial_memories ?? [])]);
  }
  if (cloned["tools"] === undefined || pkg?.tools !== undefined) {
    cloned["tools"] = (pkg?.tools ?? []).map((tool) => ({
      name: shell(tool.name),
      methods: shell([...tool.methods]),
      list: shell([...tool.list]),
    })) as unknown as InstanceNode;
  }

  const rawOverlay = deepMerge(
    pkgProfileExtras(pkg, template.character),
    deepMerge(request.vars ?? {}, pkg?.vars ?? {}),
  );
  if (Object.keys(rawOverlay).length > 0) {
    const normalizedOverlay = normalizeInstance(
      rawOverlay,
      template.characterVars,
      at,
      undefined,
      true,
      template.character,
    ) as Record<string, InstanceNode>;
    for (const [k, v] of Object.entries(normalizedOverlay)) {
      if (SYSTEM_CHAR_DECL_KEYS.has(k) && isPlainObject(cloned[k]) && isPlainObject(v)) {
        cloned[k] = deepMerge(cloned[k] as Record<string, unknown>, v as Record<string, unknown>) as InstanceNode;
      } else {
        cloned[k] = v;
      }
    }
  }

  return finalizeTree(cid, cloned as CharacterTree, template, "primary", worldRoot);
}

/**
 * 纯预检建角/晋升输出：无副作用构造并校验完整目标树（供结构化激活重试闸门调用）。
 */
export function validateCharCreateOp(
  truth: TruthStores,
  op: CharOpRequest,
  pkg: CharCreatePackage | undefined,
  parsedSys: ParsedSys,
): void {
  if (op.op === "create_secondary") {
    const cid = op.cid !== undefined ? normalizeCid(op.cid) : truth.characters.nextAvailableCid();
    buildSecondaryTree(cid, op, pkg, parsedSys.template, truth.world.clock, truth.world.world);
    return;
  }
  if (op.op === "create_primary") {
    const cid = op.cid !== undefined ? normalizeCid(op.cid) : truth.characters.nextAvailableCid();
    buildPrimaryTree(cid, op, pkg, parsedSys.template, truth.world.clock, truth.world.world);
    return;
  }
  const cid = normalizeCid(op.cid);
  const existing = truth.characters.tree(cid);
  buildPromotedTree(existing, op, pkg, parsedSys.template, truth.world.world);
}

/**
 * 统一执行单条建角/晋升请求：创建/替换角色树，返回落盘后的 cid 与实体级 VarChange[]。
 */
export function applyCharCreateOp(
  truth: TruthStores,
  op: CharOpRequest,
  pkg: CharCreatePackage | undefined,
  parsedSys: ParsedSys,
): { cid: string; changes: VarChange[] } {
  if (op.op === "create_secondary") {
    const cid = op.cid !== undefined ? normalizeCid(op.cid) : truth.characters.nextAvailableCid();
    const tree = buildSecondaryTree(
      cid,
      op,
      pkg,
      parsedSys.template,
      truth.world.clock,
      truth.world.world,
    );
    const change = truth.characters.createCharacter(cid, tree);
    return { cid, changes: [change] };
  }
  if (op.op === "create_primary") {
    const cid = op.cid !== undefined ? normalizeCid(op.cid) : truth.characters.nextAvailableCid();
    const tree = buildPrimaryTree(
      cid,
      op,
      pkg,
      parsedSys.template,
      truth.world.clock,
      truth.world.world,
    );
    const change = truth.characters.createCharacter(cid, tree);
    return { cid, changes: [change] };
  }
  const cid = normalizeCid(op.cid);
  const existing = truth.characters.tree(cid);
  const nextTree = buildPromotedTree(
    existing,
    op,
    pkg,
    parsedSys.template,
    truth.world.world,
  );
  const change = truth.characters.replaceCharacter(cid, nextTree);
  return { cid, changes: [change] };
}
