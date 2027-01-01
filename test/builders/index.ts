/**
 * 测试 builders：最小合法内存对象 + overrides 模式。不写盘、不依赖 fs。
 * 只收 3 处以上文件重复的构造；一次性字面量仍留在各测试本地。
 */
import type { CharacterManifest } from "../../src/agents/character.js";
import { ProjectionBuilder, type ProjectionInput } from "../../src/application/activationContexts.js";
import type { ReaderRef, RenderHost } from "../../src/compile/render.js";
import { TAG_CATEGORIES, SYSTEM_TAG_NAMES } from "../../src/tags/registry.js";
import type { ActionDefinition } from "../../src/truth/actionsStore.js";
import { ArchiveStore } from "../../src/truth/archive.js";
import { CharactersStore, toCharacterTree, type CharacterState, type CharacterTree, type CharacterWorkingSetItem } from "../../src/truth/charactersStore.js";
import { EventsStore } from "../../src/truth/events.js";
import type { SaveSet } from "../../src/truth/generationRepository.js";
import { LoreStore } from "../../src/truth/loreStore.js";
import { PromptsStore, type PromptsFile } from "../../src/truth/promptsStore.js";
import { SAVE_SCHEMA_VERSION } from "../../src/truth/saveSchema.js";
import { EMPTY_MAPS_REGISTRY, parseMapsRegistry } from "../../src/vars/maps.js";
import { buildCharacterLocationCoords } from "../../src/vars/mapTravel.js";
import type { TruthStores } from "../../src/truth/stores.js";
import { SysStore, parseSys, type SysFile } from "../../src/truth/sysStore.js";
import { WorldStore } from "../../src/truth/worldStore.js";
import { bindCascade, varWriteDepsOf, writeVars } from "../../src/truth/varWrite.js";
import type { Event, LoreEntry } from "../../src/types.js";
import { defaultWorldSystemInstance } from "../../src/vars/systemWorld.js";
import { evalTagsPool } from "../../src/vars/derived.js";
import { characterEvalScope, SYSTEM_CHAR_CHILDREN, type CharacterPendingInvitation, type PendingInvitationKind, type PendingInvitationMode } from "../../src/vars/systemChar.js";
import { parseVarsTemplate, type VarsTemplate } from "../../src/vars/template.js";
import type { InstanceNode } from "../../src/vars/tree.js";

/**
 * 测试变量模板原始形状：world 根 children 覆盖测试用到的世界变量
 * （region.fog/region.harbor.fog/omen/A/hp/fresh）；character 根 = attachtags /
 * removetags（对象侧 TAG 纯名集合，tag_object_list）+ has_tag（tag_object_list 池，
 * union terms = 自身 attachtags ∪ cid/location/channel 系统字段常驻项，并扣除
 * removetags，与出厂基线同形）+ actions/skills（私有动作与技能的结构化数组声明；
 * 实例可缺省）。
 */
/** 动作元素类型（七键 + 可选管线字段）的声明形状（仅供测试模板声明 character.actions/world.actions 复用）。 */
export const ACTION_TYPE_CHILDREN = {
  id: "string",
  name: "string",
  description: "string",
  group: "boolean",
  inputs: { array: { children: { name: "string", path: "string" } } },
  notice: "string",
  required_abilities: "ability_list",
  target_alive: "string",
};

/** 技能元素类型（四必需键 + 可选 category）的声明形状（测试模板复用）。 */
export const SKILL_TYPE_CHILDREN = {
  name: "string",
  describe: "string",
  effects: "string",
  attachtags: "string_list",
};

export const TEST_VARS_TEMPLATE_RAW = {
  world: {
    children: {
      region: { children: { fog: "boolean", harbor: { children: { fog: "boolean" } } } },
      omen: "number",
      A: "number",
      hp: "number",
      fresh: "number",
      /** 世界历法数组（占位符 {world.calendars[*].format} 的声明基准；实例可缺省）。 */
      calendars: {
        array: {
          children: {
            name: "string",
            format: "string",
            period: "string",
            T: { array: { children: { name: "string", text: "string" } } },
          },
        },
      },
    },
  },
  character: {
    children: {
      attachtags: "tag_object_list",
      removetags: "tag_object_list",
      has_tag: {
        valueType: "tag_object_list",
        formula: {
          op: "union",
          terms: [
            { attach: [] as string[] },
            { sys: "cid" },
            { sys: "location" },
            { sys: "channel" },
            { sys: "upgradable" },
            { sys: "has_bonus" },
          ],
        },
      },
      gender: "string",
      age: "string",
      personality: "string",
      location: { children: { level: "number" } },
      actions: { array: { type: "action" } },
      skills: { array: { type: "skill" } },
    },
  },
  types: {
    action: { children: ACTION_TYPE_CHILDREN },
    skill: { children: SKILL_TYPE_CHILDREN },
  },
};

/** 解析后的测试变量模板（fromManifests/ensurePlayer 的 character 根声明入参）。 */
export function buildVarsTemplate(): VarsTemplate {
  return parseVarsTemplate(TEST_VARS_TEMPLATE_RAW);
}

/**
 * 测试世界包的占位符覆盖：出厂模板引用的角色面板/GM 面板/物品/关系/动作目录条目，
 * 在测试包里改用测试模板可解析的最小定义（测试世界包没有 stats/items/actions 声明；
 * 生产包的面板路径由各自模板保证，不经过本覆盖）。
 */
export const TEST_PLACEHOLDER_OVERRIDES: Record<string, unknown> = {
  /** 测试世界包通常不带历法实例：time 占位符静态化（生产包的历法路径由真实包对拍验证）。 */
  time: {
    description: "测试世界无历法实例（静态占位）",
    segments: [{ kind: "static", text: "" }],
  },
  character_panel: {
    description: "测试角色面板（仅系统字段）",
    segments: [
      {
        kind: "entry",
        pass: {
          template: "{characters[*].name}（{characters[*].cid}）地点：{characters[*].location.name}｜等级：{characters[*].level.current}",
        },
        separator: "\n\n",
      },
    ],
  },
  gm_panel: {
    description: "测试 GM 面板（仅系统字段）",
    segments: [
      {
        kind: "entry",
        pass: {
          template:
            "{characters[*].name}（{characters[*].cid}）地点：{characters[*].location.name}｜等级：{characters[*].level.current}",
        },
        separator: "\n\n",
      },
    ],
  },
  character_items: {
    description: "测试世界包无物品声明",
    segments: [{ kind: "static", text: "（无物品）" }],
  },
  character_relations: {
    description: "测试人际关系",
    segments: [
      {
        kind: "entry",
        pass: { template: "{characters[*].name} → {characters[*].relations[*].cid}" },
        separator: "\n",
      },
    ],
  },
  action_catalog: {
    description: "测试世界包无动作目录",
    segments: [{ kind: "static", text: "（无可用动作）" }],
  },
};/**
 * 带动作目录声明的测试变量模板（world.actions 结构化数组 + action 类型）：
 * world 根沿用 TEST_VARS_TEMPLATE_RAW 的测试变量，character 根与 types 相同
 * （character.actions/skills 声明随 TEST 模板提供）。
 */
export const ACTION_VARS_TEMPLATE_RAW = {
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      actions: { array: { type: "action" } },
    },
  },
  character: TEST_VARS_TEMPLATE_RAW.character,
  types: TEST_VARS_TEMPLATE_RAW.types,
};

/** 解析后的动作测试模板（world.actions 定义声明）。 */
export function buildActionVarsTemplate(): VarsTemplate {
  return parseVarsTemplate(ACTION_VARS_TEMPLATE_RAW);
}

/** 最小完整动作定义（测试世界树的占位定义：无输入、无操作）。 */
function minimalActionDefinition(id: string, group: boolean): ActionDefinition {
  return {
    id,
    name: id,
    description: `${id} 动作`,
    group,
    inputs: [],
    stages: [{ ops: [] }],
    notice: `${id} 通知`,
  };
}

/**
 * world.actions 元素（完整定义；id 末端可挂 TAG）：definition 的标量字段用简写，
 * id 用外壳以承载可见性挂载。可直接写入 world.json 或按模板 normalize。
 */
export function buildActionElement(
  definition: ActionDefinition,
  tags: { name: string; level: number }[] = [],
): Record<string, unknown> {
  return { ...definition, id: { value: definition.id, tags } };
}

/**
 * 初始 world 变量树（world.json 载荷形状）：actions 目录 + 可选 time 缺省。
 * 每个 id 生成一份完整定义（group 决定目标形态）；tagsById 提供 id 末端 TAG 挂载。
 */
export function buildWorldActionsTree(
  ids: readonly string[],
  tagsById: Record<string, { name: string; level: number }[]> = {},
  groupById: Record<string, boolean> = {},
): Record<string, unknown> {
  return {
    actions: ids.map((id) =>
      buildActionElement(minimalActionDefinition(id, groupById[id] ?? false), tagsById[id] ?? []),
    ),
  };
}

/** 技能元素（四必需键 + 可选 category；characters.{cid}.skills 夹具）。 */
export function buildSkillElement(skill: {
  name: string;
  describe?: string;
  effects?: string;
  attachtags?: string[];
  category?: string;
}): Record<string, unknown> {
  return {
    name: skill.name,
    describe: skill.describe ?? "",
    effects: skill.effects ?? "",
    attachtags: skill.attachtags ?? [],
    ...(skill.category !== undefined ? { category: skill.category } : {}),
  };
}

/** sys 根结构件原始形状（SysStore.initial 入参；effectsRegistry/abilitiesRegistry = 空注册表，测试可覆盖）。 */
export function buildSysStructsRaw(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    varsTemplate: TEST_VARS_TEMPLATE_RAW,
    varsTags: { world: {}, character: {} },
    effectsRegistry: { patterns: {} },
    abilitiesRegistry: { abilities: {}, channels: {} },
    progression: null,
    triggers: [],
    mapsRegistry: structuredClone(EMPTY_MAPS_REGISTRY),
    ...overrides,
  };
}

/** sys.json 信封（Generation 载荷形状；pipeline 缺省空、计数键归零，overrides 精准覆盖）。 */
export function buildSysFile(overrides?: Record<string, unknown>): SysFile {
  return {
    schema_version: SAVE_SCHEMA_VERSION,
    ...buildSysStructsRaw(),
    cycles_since_gm: 0,
    gm_trigger: false,
    gm_trigger_batch: null,
    trigger_active: {},
    pipeline: { seq: 0, current: null },
    ...overrides,
  } as unknown as SysFile;
}

/** world 变量树（纯内容根；缺省 = 含 time / directives / incident 完整系统分支，clock 按分钟入参）。 */
export function buildWorldTree(clock?: number): Record<string, unknown> {
  const tree = defaultWorldSystemInstance();
  if (clock !== undefined) {
    (tree["time"] as Record<string, unknown>)["clock"] = { value: clock, tags: [] };
  }
  return tree;
}

/** has_tag 池末端外壳：对象侧附加名 ∪ 系统字段常驻/派生项（sys 项从投影实例取值；手搭角色夹具的 vars.has_tag 用）。 */
export function buildTagsPool(
  attachtags: string[],
  sys: {
    cid: string;
    locationName: string;
    channel: number | null;
    channelMethods?: string[];
    upgradable?: boolean;
    hasBonus?: boolean;
  },
): { value: string[]; tags: never[] } {
  // 最小投影实例：作者 attachtags + 系统字段末端（union sys 项直接从实例取值）
  const shell = (value: unknown): { value: unknown; tags: never[] } => ({ value, tags: [] });
  const instance = {
    attachtags: shell(attachtags),
    cid: shell(sys.cid),
    location: { name: shell(sys.locationName) },
    channel: shell(sys.channel),
    channel_methods: shell(sys.channelMethods ?? []),
    level: { current: shell(sys.upgradable === true ? 2 : 1), upgraded: shell(1) },
    bonus: shell(sys.hasBonus === true ? 1 : 0),
  } as unknown as InstanceNode;
  const pool = evalTagsPool(instance, buildVarsTemplate().character);
  return { value: pool, tags: [] };
}

/**
 * 角色 manifest（世界设定集 characters/*.json 与 player.json 的统一形状）。
 * id 必填；name 缺省 = id；personality 缺省 "谨慎。"。
 */
export function buildManifest(overrides: Partial<CharacterManifest> & { id: string }): CharacterManifest {
  return {
    name: overrides.id,
    gender: "未设定",
    age: "未设定",
    personality: "谨慎。",
    initial_memories: [],
    location: { name: "loc_A", level: 1 },
    reaction: 5,
    timer: 0,
    group: 0,
    initiative: null,
    channel: null,
    acted: false,
    level: { current: 1, upgraded: 1 },
    omniscience: 0,
    isPlayer: false,
    relations: [],
    tools: [],
    vars: {},
    ...overrides,
  };
}

/** 运行时角色状态（characters.json 条目形状；long_term_memory 为状态专有字段）。
 *  vars 缺省 = attachtags 空壳 + has_tag 池物化值（按测试模板对合并后状态重算，与
 *  fromManifest/saveSet 安全网同口径）；overrides.vars 提供时原样采用（调用方负责池一致性）。 */
export function buildCharacterState(overrides?: Partial<CharacterState>): CharacterState {
  const state: CharacterState = {
    cid: "C0",
    name: "某人",
    gender: "未设定",
    age: "未设定",
    personality: "谨慎。",
    reaction: 5,
    location: { name: "loc", level: 1 },
    timer: 100,
    group: 0,
    initiative: null,
    channel: null,
    channel_role: null,
    channel_methods: [],
    acted: false,
    action_used: false,
    level: { current: 1, upgraded: 1 },
    bonus: 0,
    omniscience: 0,
    isPlayer: false,
    alive: true,
    travel: null,
    unit_tier: "primary",
    unit_count: 1,
    swarm_multiplier: 1,
    relations: [],
    appearance: false,
    workingset: [],
    pending_invitation: null,
    statuses: [],
    routes: {},
    long_term_memory: [],
    tools: [],
    systemTags: {},
    vars: {},
    ...overrides,
  };
  if (overrides?.vars === undefined) {
    const attachtags = { value: [] as string[], tags: [] };
    state.vars = { attachtags };
    state.vars["has_tag"] = {
      value: evalTagsPool(characterEvalScope(toCharacterTree(state)), buildVarsTemplate().character),
      tags: [],
    };
  }
  return state;
}

/** 末端外壳值（缺键/非外壳 = undefined）。 */
function shellValueOf(tree: Record<string, unknown>, key: string): unknown {
  const node = tree[key];
  if (node === null || typeof node !== "object") return undefined;
  return Object.hasOwn(node, "value") ? (node as { value: unknown }).value : undefined;
}

/**
 * 单树 → typed 只读视图（测试断言用；生产门面在 charactersStore.get/all，wire 只下发树）。
 * 只做值读取与默认值兜底，不做存在性/类型校验。
 */
export function characterStateOf(tree: CharacterTree): CharacterState {
  const source = tree as unknown as Record<string, unknown>;
  const level = (source["level"] ?? {}) as Record<string, unknown>;
  const location = (source["location"] ?? {}) as Record<string, unknown>;
  const initiativeRaw = (source["initiative"] ?? {}) as Record<string, unknown>;
  const initiativeValue = shellValueOf(initiativeRaw, "value");
  const initiativeGroup = shellValueOf(initiativeRaw, "group");
  const relations = (Array.isArray(source["relations"]) ? source["relations"] : []).map((entry) => {
    const rel = (entry ?? {}) as Record<string, unknown>;
    const out: CharacterState["relations"][number] = { cid: shellValueOf(rel, "cid") as string };
    const name = shellValueOf(rel, "name");
    if (name !== undefined) out.name = name as string;
    const impression = shellValueOf(rel, "impression");
    if (impression !== undefined) out.impression = impression as string;
    return out;
  });
  const workingset: CharacterWorkingSetItem[] = (Array.isArray(source["workingset"]) ? source["workingset"] : []).map((entry) => {
    const rec = (entry ?? {}) as Record<string, unknown>;
    const item: {
      seq: number;
      dialogue?: string;
      action?: string;
      inner?: string;
      leave?: string;
      contact?: string;
      gm_request?: string;
      action_notice?: string;
    } = { seq: (shellValueOf(rec, "seq") ?? 0) as number };
    for (const field of ["dialogue", "action", "inner", "leave", "contact", "gm_request", "action_notice"] as const) {
      const val = shellValueOf(rec, field);
      if (typeof val === "string") item[field] = val;
    }
    return item;
  });
  const pendingRaw = (source["pending_invitation"] ?? {}) as Record<string, unknown>;
  const pendingKind = shellValueOf(pendingRaw, "kind");
  const pending_invitation: CharacterPendingInvitation | null =
    pendingKind === "contact" || pendingKind === "wake"
      ? {
          kind: pendingKind as PendingInvitationKind,
          contact_seq: (shellValueOf(pendingRaw, "contact_seq") ?? 0) as number,
          inviter: (shellValueOf(pendingRaw, "inviter") ?? "") as string,
          tool: (shellValueOf(pendingRaw, "tool") ?? "") as string,
          mode: (shellValueOf(pendingRaw, "mode") ?? null) as PendingInvitationMode | null,
          public_cids: (shellValueOf(pendingRaw, "public_cids") ?? []) as string[],
          pre_wake_timer: (shellValueOf(pendingRaw, "pre_wake_timer") ?? null) as number | null,
          armed: Boolean(shellValueOf(pendingRaw, "armed")),
        }
      : null;
  const gender = shellValueOf(source, "gender");
  const age = shellValueOf(source, "age");
  const personality = shellValueOf(source, "personality");
  const locationLevel = shellValueOf(location, "level");
  return {
    cid: shellValueOf(source, "cid") as string,
    name: shellValueOf(source, "name") as string,
    ...(typeof gender === "string" ? { gender } : {}),
    ...(typeof age === "string" ? { age } : {}),
    ...(typeof personality === "string" ? { personality } : {}),
    reaction: shellValueOf(source, "reaction") as number,
    location: {
      name: shellValueOf(location, "name") as string,
      ...(typeof locationLevel === "number" ? { level: locationLevel } : {}),
    },
    timer: (shellValueOf(source, "timer") ?? null) as number | null,
    group: shellValueOf(source, "group") as number,
    // 与 store 门面同口径：两末端值皆 null（未投先攻）= typed null
    initiative:
      (initiativeValue ?? null) === null && (initiativeGroup ?? null) === null
        ? null
        : {
            value: (initiativeValue ?? null) as number | null,
            group: (initiativeGroup ?? null) as number | null,
          },
    channel: (shellValueOf(source, "channel") ?? null) as number | null,
    channel_role: (shellValueOf(source, "channel_role") ?? null) as CharacterState["channel_role"],
    channel_methods: (shellValueOf(source, "channel_methods") ?? []) as string[],
    acted: shellValueOf(source, "acted") as boolean,
    action_used: shellValueOf(source, "action_used") as boolean,
    level: {
      current: shellValueOf(level, "current") as number,
      upgraded: shellValueOf(level, "upgraded") as number,
    },
    bonus: shellValueOf(source, "bonus") as number,
    omniscience: shellValueOf(source, "omniscience") as number,
    isPlayer: shellValueOf(source, "isPlayer") as boolean,
    alive: (shellValueOf(source, "alive") ?? true) as boolean,
    travel: (() => {
      const raw = shellValueOf(source, "travel");
      if (typeof raw !== "string" || raw.length === 0) return null;
      try {
        const parsed = JSON.parse(raw) as unknown;
        return typeof parsed === "object" && parsed !== null ? (parsed as CharacterState["travel"]) : null;
      } catch {
        return null;
      }
    })(),
    unit_tier: (shellValueOf(source, "unit_tier") === "secondary" ? "secondary" : "primary"),
    unit_count: typeof shellValueOf(source, "unit_count") === "number" ? (shellValueOf(source, "unit_count") as number) : 1,
    swarm_multiplier: typeof shellValueOf(source, "swarm_multiplier") === "number" ? (shellValueOf(source, "swarm_multiplier") as number) : 1,
    relations,
    appearance: shellValueOf(source, "appearance") as boolean,
    workingset,
    pending_invitation,
    statuses: Array.isArray(source["statuses"]) ? (source["statuses"] as Record<string, unknown>[]) : [],
    routes:
      source["routes"] !== null && typeof source["routes"] === "object" && !Array.isArray(source["routes"])
        ? (source["routes"] as Record<string, Record<string, unknown>>)
        : {},
    long_term_memory: (shellValueOf(source, "long_term_memory") ?? []) as string[],
    tools: (Array.isArray(source["tools"]) ? source["tools"] : []).map((entry) => {
      const tool = (entry ?? {}) as Record<string, unknown>;
      return {
        name: (shellValueOf(tool, "name") ?? "") as string,
        methods: (shellValueOf(tool, "methods") ?? []) as string[],
        list: (shellValueOf(tool, "list") ?? []) as string[],
      };
    }),
    systemTags: {},
    vars: Object.fromEntries(Object.entries(source).filter(([key]) => !Object.hasOwn(SYSTEM_CHAR_CHILDREN, key))),
  };
}

/** typed 角色状态 → 单树（store 入口统一用；测试仍以 typed 夹具为主）。 */
export function characterTreesOf(characters: Record<string, CharacterState>): Record<string, CharacterTree> {
  return Object.fromEntries(
    Object.entries(characters).map(([cid, state]) => [cid, toCharacterTree(state, `characters.${cid}`)]),
  );
}

/** 单条 typed 夹具 → 单树（wire 树形状的测试用；键 = state.cid）。 */
export function characterTreeOf(state: CharacterState): CharacterTree {
  return toCharacterTree(state, `characters.${state.cid}`);
}

/** typed overrides → 单树（缺省夹具，wire 树形状的测试用）。 */
export function buildCharacterTree(overrides?: Partial<CharacterState>): CharacterTree {
  return toCharacterTree(buildCharacterState(overrides), "characters.C0");
}

/** 角色决策包（fake LLM 脚本队列的 JSON 形状；纯结构，inner/action/dialogue 均可省略）。 */
export function buildDecision(overrides?: Record<string, unknown>): Record<string, unknown> {
  return { action: "行动", inner: "内心", ...overrides };
}

/** GM 裁决包 v2（fake LLM gmQueue 的 JSON 形状；events/narrativity/deltas/durations/location 五键齐全）。 */
export function buildAdjudication(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    events: [{ text: "GM事件", tags: [] }],
    narrativity: "skip",
    deltas: [],
    durations: [],
    location: [],
    ...overrides,
  };
}

/** 事件（events.json 条目：全字段末端外壳）；id 必填，content 缺省 = `payload-{id}`。 */
export function buildEvent(overrides: { id: string; t?: number; seq?: number; content?: string; tags?: { name: string; level: number }[] }): Event {
  const shell = <T extends string | number>(value: T, tags: { name: string; level: number }[] = []): { value: T; tags: { name: string; level: number }[] } => ({ value, tags });
  return {
    id: shell(overrides.id),
    t: shell(overrides.t ?? 0),
    seq: shell(overrides.seq ?? 1),
    kind: shell("world" as const),
    content: shell(overrides.content ?? `payload-${overrides.id}`, overrides.tags ?? []),
  };
}

/** lore 条目（lores/{bookId}.json 元素：全末端外壳；TAG 挂载全部落在 content 末端）。 */
export function buildLoreEntry(
  id: string,
  content: string,
  tags: { name: string; level: number }[] = [],
  order?: number,
): LoreEntry {
  return {
    id: { value: id, tags: [] },
    content: { value: content, tags },
    ...(order !== undefined ? { order: { value: order, tags: [] } } : {}),
  };
}

/** 全内存七真相 Store（投影层/activation 直构造测试用；characters 缺省 = 仅玩家 C0）。 */
export function buildTruthStores(overrides?: {
  characters?: Record<string, CharacterState>;
  events?: Event[];
  lores?: LoreEntry[] | Record<string, LoreEntry[]>;
  world?: Record<string, unknown>;
  sysStructs?: Record<string, unknown>;
}): TruthStores {
  const world = new WorldStore(overrides?.world ?? buildWorldTree());
  const sys = new SysStore(
    overrides?.sysStructs !== undefined
      ? buildSysFile(buildSysStructsRaw(overrides.sysStructs))
      : buildSysFile(),
  );
  const characters = new CharactersStore(
    characterTreesOf(overrides?.characters ?? { C0: buildCharacterState({ isPlayer: true }) }),
  );
  const events = new EventsStore();
  for (const event of overrides?.events ?? []) events.append(event);
  const archive = new ArchiveStore();
  const rawLores = overrides?.lores;
  const loreBooks =
    rawLores === undefined
      ? {}
      : Array.isArray(rawLores)
        ? rawLores.length === 0
          ? {}
          : { default: rawLores }
        : rawLores;
  const loreStore = LoreStore.initFrom(loreBooks);
  const promptsStore = buildPromptsStore();
  const truth: TruthStores = { world, sys, characters, events, archive, loreStore, promptsStore };
  // 与生产装配同口径：程序写入口（setVars / setClock）写后自动整根级联
  bindCascade({ world, characters }, varWriteDepsOf(parseSys(sys.saveData()), new Set(Object.keys(characters.all()))));
  return truth;
}

/** 投影层 RenderHost（activation 渲染/投影取数断言用；input 覆盖合并进 ProjectionInput）。 */
export function buildProjectionHost(
  reader: ReaderRef,
  truth: TruthStores,
  input?: Partial<ProjectionInput>,
): RenderHost {
  return new ProjectionBuilder().for(reader, {
    truth,
    proseWindowTurns: 5,
    ...input,
  });
}

/** 档内提示词文件（prompts.json 载荷形状）：矩阵键齐备、id 与键名一致（空模块列表 + 空占位符目录 = 最小合法）。 */
export function buildPromptsFile(): PromptsFile {
  return {
    templates: {
      "character.decision": { id: "character.decision", modules: [] },
      "character.upgrade": { id: "character.upgrade", modules: [] },
      "secondary.decision": { id: "secondary.decision", modules: [] },
      "skill.generate": { id: "skill.generate", modules: [] },
      "gm.adjudication": { id: "gm.adjudication", modules: [] },
      "gm.incident": { id: "gm.incident", modules: [] },
      "gm.create_character": { id: "gm.create_character", modules: [] },
      "prose.render": { id: "prose.render", modules: [] },
    },
    placeholders: {},
  };
}

/** 最小合法内存 PromptsStore（TruthStores 字面量测试用；不写盘）。 */
export function buildPromptsStore(): PromptsStore {
  return new PromptsStore(buildPromptsFile());
}

/** 角色 overrides 可给 typed 夹具（自动转树）或已是树。 */
function asCharacterTrees(
  characters: Record<string, CharacterState | CharacterTree>,
): Record<string, CharacterTree> {
  return Object.fromEntries(
    Object.entries(characters).map(([cid, value]) => {
      const cidField = (value as Record<string, unknown>)["cid"];
      const isTreeField =
        typeof cidField === "object" && cidField !== null && Object.hasOwn(cidField, "value");
      return [cid, isTreeField ? (value as CharacterTree) : toCharacterTree(value as CharacterState, `characters.${cid}`)];
    }),
  );
}

/**
 * 整代存档（Generation 七文件载荷）：缺省 = 刚建会话的空档（seq=0、无进行中步、仅玩家 C0），
 * 即可提交态基线；各违规用例用 overrides 精准打破一条。characters overrides 收 typed 夹具
 * （经 toCharacterTree 供 store）或单树。
 */
export function buildSaveSet(
  overrides?: Partial<Omit<SaveSet, "characters">> & {
    characters?: Record<string, CharacterState | CharacterTree>;
  },
): SaveSet {
  const { characters, ...rest } = overrides ?? {};
  return {
    world: buildWorldTree(),
    sys: buildSysFile(),
    characters: asCharacterTrees(characters ?? { C0: buildCharacterState({ isPlayer: true }) }),
    events: [],
    archive: [],
    lores: { books: {}, changelog: [] },
    prompts: buildPromptsFile(),
    ...rest,
  };
}

// ---------------------------------------------------------------------------
// 多级位置 TAG 夹具：父图（安都瑞尔城）+ 子图（王立高等学校与学府镇）
// ---------------------------------------------------------------------------

/** 坐标地图夹具：安都瑞尔城（含市政区/王宫区/西北郊区）与子图王立高等学校与学府镇（含学府核心区/奥术高地）。 */
export const LOCATION_TAG_MAPS_RAW = {
  travel: { baseSpeed: 10, groupSpeedMode: "min" as const },
  maps: [
    {
      id: "anduria_city",
      name: "安都瑞尔城",
      width: 1000,
      height: 1000,
      regions: [
        {
          id: "reg_anduria",
          name: "安都瑞尔",
          polygon: [
            { x: 0, y: 0 },
            { x: 1000, y: 0 },
            { x: 1000, y: 1000 },
            { x: 0, y: 1000 },
          ],
          level: 1,
        },
        {
          id: "reg_inner_city",
          name: "安都瑞尔内城",
          parentId: "reg_anduria",
          polygon: [
            { x: 300, y: 0 },
            { x: 1000, y: 0 },
            { x: 1000, y: 1000 },
            { x: 300, y: 1000 },
          ],
          level: 2,
        },
        {
          id: "reg_municipal",
          name: "市政区",
          parentId: "reg_inner_city",
          polygon: [
            { x: 500, y: 0 },
            { x: 700, y: 0 },
            { x: 700, y: 500 },
            { x: 500, y: 500 },
          ],
          level: 3,
        },
        {
          id: "reg_palace",
          name: "王宫区（晴翠宫）",
          parentId: "reg_inner_city",
          polygon: [
            { x: 700, y: 0 },
            { x: 900, y: 0 },
            { x: 900, y: 500 },
            { x: 700, y: 500 },
          ],
          level: 3,
        },
        {
          id: "reg_nw_suburbs",
          name: "西北郊区与学府大道",
          polygon: [
            { x: 0, y: 0 },
            { x: 300, y: 0 },
            { x: 300, y: 1000 },
            { x: 0, y: 1000 },
          ],
          level: 2,
        },
      ],
      locations: [
        { id: "loc_royal_academy", name: "通往王立高等学校", x: 150, y: 500 },
        { id: "loc_city_hall", name: "市政厅", x: 600, y: 250 },
        { id: "loc_green_palace", name: "晴翠宫", x: 800, y: 250 },
      ],
    },
    {
      id: "royal_academy",
      name: "王立高等学校与学府镇",
      width: 1000,
      height: 600,
      parentMapId: "anduria_city",
      parentLocationId: "loc_royal_academy",
      regions: [
        {
          id: "reg_campus",
          name: "王立高等学校",
          polygon: [
            { x: 0, y: 0 },
            { x: 600, y: 0 },
            { x: 600, y: 600 },
            { x: 0, y: 600 },
          ],
          level: 2,
        },
        {
          id: "reg_acad_core",
          name: "学府核心区",
          parentId: "reg_campus",
          polygon: [
            { x: 0, y: 0 },
            { x: 300, y: 0 },
            { x: 300, y: 300 },
            { x: 0, y: 300 },
          ],
          level: 3,
        },
        {
          id: "reg_arc_ridge",
          name: "奥术高地",
          parentId: "reg_campus",
          polygon: [
            { x: 300, y: 0 },
            { x: 600, y: 0 },
            { x: 600, y: 300 },
            { x: 300, y: 300 },
          ],
          level: 3,
        },
        {
          id: "reg_exit",
          name: "东北外街与东桥通道",
          polygon: [
            { x: 600, y: 0 },
            { x: 1000, y: 0 },
            { x: 1000, y: 600 },
            { x: 600, y: 600 },
          ],
          level: 2,
        },
      ],
      locations: [
        { id: "loc_library", name: "大图书馆", x: 100, y: 100 },
        { id: "loc_arcane", name: "奥术学院楼", x: 450, y: 150 },
        { id: "loc_exit", name: "通往安都瑞尔内城", x: 800, y: 300 },
      ],
    },
  ],
};

/** 带地图坐标字段的测试变量模板（character.location.{map_id,x,y,region,level}；has_tag 同基线）。 */
export const LOCATION_TAG_TEMPLATE_RAW = {
  ...TEST_VARS_TEMPLATE_RAW,
  world: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.world.children,
      actions: { array: { type: "action" } },
    },
  },
  character: {
    children: {
      ...TEST_VARS_TEMPLATE_RAW.character.children,
      location: {
        children: {
          map_id: "string",
          x: "number",
          y: "number",
          region: "string",
          level: "number",
        },
      },
    },
  },
};

/** 地图位置角色夹具：location 带 map_id/x/y 作者扩展字段。 */
export function buildLocationCharacterState(overrides: {
  cid: string;
  locationName: string;
  mapId?: string;
  x?: number;
  y?: number;
  name?: string;
  isPlayer?: boolean;
  appearance?: boolean;
  omniscience?: number;
  timer?: number | null;
  group?: number;
  vars?: Record<string, unknown>;
}): CharacterState {
  const location: Record<string, unknown> = { name: overrides.locationName, level: 1 };
  if (overrides.mapId !== undefined) location["map_id"] = overrides.mapId;
  if (overrides.x !== undefined) location["x"] = overrides.x;
  if (overrides.y !== undefined) location["y"] = overrides.y;
  if (overrides.mapId !== undefined && overrides.x !== undefined && overrides.y !== undefined) {
    const registry = parseMapsRegistry(LOCATION_TAG_MAPS_RAW);
    const map = registry.maps.find((candidate) => candidate.id === overrides.mapId);
    if (map !== undefined) {
      location["coords"] = buildCharacterLocationCoords(registry, map, overrides.x, overrides.y);
    }
  }
  return buildCharacterState({
    cid: overrides.cid,
    name: overrides.name ?? overrides.cid,
    isPlayer: overrides.isPlayer ?? false,
    appearance: overrides.appearance ?? true,
    omniscience: overrides.omniscience ?? 0,
    timer: overrides.timer === undefined ? 0 : overrides.timer,
    group: overrides.group ?? 0,
    location: location as unknown as CharacterState["location"],
    ...(overrides.vars !== undefined ? { vars: overrides.vars } : {}),
  });
}

/** 启用地图的整组内存真相（七 Store；缺省 C0 在子图王立高等学校大图书馆）。 */
export function buildLocationTagTruth(options?: {
  characters?: Record<string, CharacterState>;
  world?: Record<string, unknown>;
  lores?: LoreEntry[] | Record<string, LoreEntry[]>;
  triggers?: unknown[];
  mapsRegistry?: unknown;
  clock?: number;
}): TruthStores {
  const clock = options?.clock ?? 0;
  const characters = options?.characters ?? {
    C0: buildLocationCharacterState({
      cid: "C0",
      name: "主角",
      isPlayer: true,
      locationName: "大图书馆",
      mapId: "royal_academy",
      x: 100,
      y: 100,
    }),
  };
  return buildTruthStores({
    characters,
    world: options?.world ?? buildWorldTree(clock),
    ...(options?.lores !== undefined ? { lores: options.lores } : {}),
    sysStructs: {
      varsTemplate: LOCATION_TAG_TEMPLATE_RAW,
      mapsRegistry: options?.mapsRegistry ?? LOCATION_TAG_MAPS_RAW,
      triggers: options?.triggers ?? [],
    },
  });
}

/** 直接写角色地图位置（location.name / coords / map_id / x / y），走标准写入口并触发级联。 */
export function writeMapLocation(
  truth: TruthStores,
  cid: string,
  location: { mapId: string; x: number; y: number; name: string },
): void {
  const parsed = parseSys(truth.sys.saveData());
  const deps = varWriteDepsOf(parsed, new Set(truth.characters.cids()));
  const registry = parsed.mapsRegistry;
  const map = registry.maps.find((candidate) => candidate.id === location.mapId);
  const coords = map !== undefined ? buildCharacterLocationCoords(registry, map, location.x, location.y) : null;
  writeVars(
    { world: truth.world, characters: truth.characters },
    [
      { path: `characters.${cid}.location.name`, op: "=", value: location.name },
      ...(coords !== null
        ? [{ path: `characters.${cid}.${registry.bindings.coordsPath}`, op: "=" as const, value: coords }]
        : []),
      { path: `characters.${cid}.location.map_id`, op: "=", value: location.mapId },
      { path: `characters.${cid}.location.x`, op: "=", value: location.x },
      { path: `characters.${cid}.location.y`, op: "=", value: location.y },
    ],
    "program",
    deps,
  );
}
