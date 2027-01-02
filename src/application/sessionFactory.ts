/**
 * 会话装配工厂：
 * 给定 configs/runId/options/worldSetId → 装配好的 GameSession 内核实例。
 * 职责 = ChatPort/adapter 装配、提示词模板档内副本装载（新档拷自世界包、续档读档）、
 * 存档 meta.json（world_set）读写、七真相 Store 初始/续档装载、无状态 activation
 * 装配（四个 activation 各持对应 kind 的 ChatPort；上下文由投影层逐调用现算）。
 * 命令串行/会话切换在 sessionCoordinator.ts；内核步编排在 gameSession.ts。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  CharacterActivation,
  CharacterManifestSchema,
  type CharacterManifest,
} from "../agents/character.js";
import { GmActivation } from "../agents/gm.js";
import { ProseActivation } from "../agents/prose.js";
import { SkillActivation } from "../agents/skill.js";
import {
  parsePlaceholders,
  validatePlaceholders,
  type PlaceholderCatalog,
} from "../compile/placeholders.js";
import {
  parseStatusBarTemplate,
  validateStatusBarTemplate,
  type StatusBarTemplate,
} from "../compile/statusBarTemplate.js";
import { loadTemplate, type PromptTemplate } from "../compile/template.js";
import {
  AGENT_KINDS,
  CONFIG_FILE,
  DEFAULT_GM_INTERVAL_CYCLES,
  DEFAULT_PROSE_WINDOW_TURNS,
  DEFAULT_WORLD_SET,
  SAVE_DIR,
  resolveWorldDir,
  runDir,
  type AgentKind,
  type LLMConfig,
} from "../config.js";
import type { UserSettings } from "../contracts/config.js";
import type { Display } from "../display.js";
import { CallLogChatPort } from "../llm/callLog.js";
import { createChatAdapter } from "../llm/adapterFactory.js";
import type { ChatPort, ConfigurableChatPort } from "../llm/chatPort.js";
import { defaultDice, type DicePort } from "../ports.js";
import {
  readStatusBarFile,
  statusBarPath,
  writeStatusBarFile,
} from "../resources/statusBarRepository.js";
import { resolveUserDirectories } from "../resources/userDirectories.js";
import {
  copyWorldImageAssetsToDir,
  listWorldUiEvents,
  MAX_AVATAR_ASSET_BYTES,
  packPromptsDir,
  readAbilitiesFile,
  readEffectsFile,
  readLorebooks,
  readMapsFile,
  readOpeningsFile,
  readTriggersFile,
  readWorldInstanceFile,
  readWorldImageAsset,
  saveImageAssetInDir,
} from "../resources/worldRepository.js";
import {
  detectImageMime,
  isSafeImageAssetFilename,
  mimeTypeForImageAsset,
} from "../shared/imageAsset.js";
import { compileIncidentConfig, type IncidentConfig } from "../scheduler/incident.js";
import { safeSegment } from "../shared/safeSegment.js";
import { compileActionScopes } from "../truth/actionsStore.js";
import { ArchiveStore } from "../truth/archive.js";
import { CharactersStore, type CharacterTree } from "../truth/charactersStore.js";
import { EventsStore } from "../truth/events.js";
import { GenerationRepository } from "../truth/generationRepository.js";
import { LoreStore } from "../truth/loreStore.js";
import { PROMPT_TEMPLATE_IDS, PromptsStore } from "../truth/promptsStore.js";
import { compileAllCharacterSkills } from "../truth/skillsStore.js";
import { parseSys, SysStore, type ParsedSys, type SysStructs } from "../truth/sysStore.js";
import { bindCascade, cascadeAllRoots, varWriteDepsOf } from "../truth/varWrite.js";
import { WorldStore } from "../truth/worldStore.js";
import {
  DEFAULT_WORLD_CLOCK,
  defaultWorldSystemInstance,
  readWorldClock,
} from "../vars/systemWorld.js";
import { normalizeInstance, isTerminalInstance, readTerminal, validateRequiredNodes } from "../vars/tree.js";
import { unitTierOfTree, validateFrameworkTree } from "../vars/systemChar.js";
import { EMPTY_MAPS_REGISTRY } from "../vars/maps.js";
import { consumeExp, settleLevelChange } from "../vars/progression.js";
import { getByPath } from "../truth/varChanges.js";
import { GameSession } from "./gameSession.js";
import { loadConfigState, type ConfigServiceDeps } from "./configService.js";
import { PLAYER_CID, type OpeningGreeting } from "../types.js";
import { applyPlayerOverridesToManifest, type PlayerOverrides } from "../vars/playerOverrides.js";

function readText(file: string): string {
  return fs.readFileSync(file, "utf8").trim();
}

// ---------------------------------------------------------------------------
// 存档元数据（save/{runId}/meta.json：世界设定集选择，resume 按此加载）
// ---------------------------------------------------------------------------

const SaveMetaSchema = z.object({ world_set: z.string() });

/** 世界设定集提供的 C0 完整角色 manifest。 */
function loadPlayerInitial(worldDir: string): CharacterManifest {
  const file = path.join(worldDir, "player.json");
  if (!fs.existsSync(file)) throw new Error(`世界设定集缺少玩家开局配置: ${file}`);
  return CharacterManifestSchema.parse(JSON.parse(readText(file)));
}

/** 解码并校验自定义头像上传载荷（可选 data URI 前缀；体积上限、PNG/JPEG/WebP 魔数与扩展名对拍）。 */
function decodeAvatarUpload(overrides: PlayerOverrides): Buffer {
  const upload = overrides.avatarUpload!;
  if (!isSafeImageAssetFilename(upload.filename)) {
    throw new Error(`非法头像文件名: ${JSON.stringify(upload.filename)}`);
  }
  const stripped = upload.dataBase64
    .replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, "")
    .replace(/\s+/g, "");
  if (stripped.length === 0) throw new Error("头像上传 dataBase64 不能为空");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(stripped) || stripped.length % 4 !== 0) {
    throw new Error("头像上传 dataBase64 不是有效的 Base64 数据");
  }
  const maxChars = Math.ceil((MAX_AVATAR_ASSET_BYTES * 4) / 3) + 4;
  if (stripped.length > maxChars) {
    throw new Error(`头像文件超过上限（最大 ${MAX_AVATAR_ASSET_BYTES} 字节）`);
  }
  const buffer = Buffer.from(stripped, "base64");
  if (buffer.length === 0) throw new Error("头像文件不能为空");
  if (buffer.length > MAX_AVATAR_ASSET_BYTES) {
    throw new Error(`头像文件超过上限（最大 ${MAX_AVATAR_ASSET_BYTES} 字节，收到 ${buffer.length} 字节）`);
  }
  const detected = detectImageMime(buffer);
  if (detected === null) {
    throw new Error("头像文件内容不是受支持的图片格式（仅支持 PNG/JPEG/WebP）");
  }
  const expected = mimeTypeForImageAsset(upload.filename);
  if (expected === null || detected !== expected) {
    throw new Error(`头像文件内容与扩展名不匹配（期望 ${expected ?? "未知"}，检测为 ${detected}）`);
  }
  return buffer;
}

/**
 * 开局覆写预处理：
 * - 自定义上传头像写入当前存档 run 根 avatars/（不触碰世界包），最终生效头像 = 落盘文件名；
 * - 预设头像校验世界包 avatars/ 中存在该文件，不存在即拒装。
 */
function preparePlayerOverrides(
  worldDir: string,
  saveDir: string,
  overrides: PlayerOverrides,
): PlayerOverrides {
  if (overrides.avatarUpload !== undefined) {
    const buffer = decodeAvatarUpload(overrides);
    const saved = saveImageAssetInDir(saveDir, "avatars", overrides.avatarUpload.filename, buffer);
    return { ...overrides, avatar: saved.filename };
  }
  if (typeof overrides.avatar === "string") {
    let preset: unknown;
    try {
      preset = readWorldImageAsset(worldDir, "avatars", overrides.avatar);
    } catch (err) {
      throw new Error(
        `预设头像文件名非法: ${overrides.avatar}（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
    if (preset === null) {
      throw new Error(`预设头像不存在: ${overrides.avatar}（世界包 avatars/ 目录中未找到该文件）`);
    }
  }
  return overrides;
}

/** 突发公式配置（世界包 incident.json；缺文件/损坏即拒装——公式结构与参数唯一出处，无代码内缺省）。 */
function loadIncidentConfig(worldDir: string): IncidentConfig {
  const file = path.join(worldDir, "incident.json");
  if (!fs.existsSync(file)) throw new Error(`世界设定集缺少突发公式配置: ${file}`);
  return compileIncidentConfig(JSON.parse(readText(file)));
}

/**
 * 世界包变量体系文件原始内容（vars-template.json / vars-tags.json 缺文件即拒装，
 * incident.json 先例；effects.json 与 abilities.json 可选，缺文件 = 空注册表）——原始形状
 * 进 sys 文件，严格解析统一在 parseSys。
 */
function loadVarsPackFiles(worldDir: string): SysStructs {
  const read = (name: string): unknown => {
    const file = path.join(worldDir, name);
    if (!fs.existsSync(file)) throw new Error(`世界设定集缺少变量体系文件: ${file}`);
    return JSON.parse(readText(file));
  };
  return {
    varsTemplate: read("vars-template.json"),
    varsTags: read("vars-tags.json") as { world: unknown; character: unknown },
    effectsRegistry: readEffectsFile(worldDir) ?? { patterns: {} },
    abilitiesRegistry: readAbilitiesFile(worldDir) ?? { abilities: {}, channels: {} },
    progression: readProgressionFile(worldDir),
    triggers: readTriggersFile(worldDir) ?? [],
    mapsRegistry: readMapsFile(worldDir) ?? EMPTY_MAPS_REGISTRY,
    uiEventsRegistry: listWorldUiEvents(worldDir),
  };
}

/** 进度配置（世界包 progression.json；可选，缺文件 = null = 无升级机制）。 */
function readProgressionFile(worldDir: string): unknown {
  const file = path.join(worldDir, "progression.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(readText(file));
}

/**
 * 新档初始经验结算：种子 `exp` 是等级内相对经验，装配时按曲线溢出一次
 * （写回余数、推进等级、事件式发点）；写后由 setVars 与装配尾的全量级联物化
 * has_tag 池与其他从动末端。
 */
function settleInitialProgress(characters: CharactersStore, parsed: ParsedSys): void {
  const progression = parsed.progression;
  if (progression === null || progression.expVarsPath === undefined || progression.curve === undefined) return;
  const rel = progression.expVarsPath;
  for (const cid of characters.cids()) {
    const state = characters.get(cid);
    const tree = characters.tree(cid) as Record<string, unknown>;
    const exp = readTerminal(tree, parsed.template.character, rel);
    if (typeof exp !== "number" || !Number.isFinite(exp)) continue;
    const consumed = consumeExp(progression.curve, state.level.current, exp);
    if (consumed.gained === 0 && consumed.exp === exp) continue;
    // 先写经验余数再写等级/发点：setVars 的整根级联看到的是两项都落账后的状态
    if (consumed.exp !== exp) {
      const existing = getByPath(tree, rel);
      const shell = isTerminalInstance(existing) ? { ...existing, value: consumed.exp } : consumed.exp;
      characters.writeRaw(cid, rel, shell);
    }
    const settlement = settleLevelChange(progression, { level: state.level, bonus: state.bonus }, consumed.level);
    characters.setVars(cid, {
      level: settlement.level,
      ...(settlement.bonus !== state.bonus ? { bonus: settlement.bonus } : {}),
    });
  }
}

/**
 * 新档初始 world 变量树：世界包 world.json（可选）按档内模板 normalize；缺文件 =
 * 系统分支（time / directives / incident）。缺系统分支或 clock 时以代码缺省补齐
 * （作者只写容器下扩展分叉也合法），作者分叉原样保留；补齐后经 normalize + clock 回读 + 存在性校验收口。
 */
function loadInitialWorldTree(worldDir: string, template: ParsedSys["template"]): Record<string, unknown> {
  const raw = (readWorldInstanceFile(worldDir) ?? {}) as Record<string, unknown>;
  const seeded = withDefaultWorldSystem(raw);
  const normalized = normalizeInstance(seeded, template.world, "world") as Record<string, unknown>;
  readWorldClock(normalized); // clock 系统末端必备回读校验（缺项/畸形 = 拒装）
  validateRequiredNodes("world", template.world, normalized); // 必须有（含系统分支与作者 required）
  return normalized;
}

/** world.json 补齐系统分支（time / directives / incident / routes 缺项时以代码缺省补全；作者分叉保留）。 */
function withDefaultWorldSystem(raw: Record<string, unknown>): Record<string, unknown> {
  const defaults = defaultWorldSystemInstance();
  const out: Record<string, unknown> = { ...raw };
  for (const key of ["time", "directives", "incident"] as const) {
    const existing = raw[key];
    const defBranch = defaults[key] as Record<string, unknown>;
    if (existing === undefined) {
      out[key] = defBranch;
      continue;
    }
    if (typeof existing === "object" && existing !== null && !Array.isArray(existing)) {
      out[key] = { ...defBranch, ...(existing as Record<string, unknown>) };
    }
  }
  if (raw["routes"] === undefined) {
    out["routes"] = {};
  }
  return out;
}

/**
 * 世界包占位符目录（prompts/placeholders.json）：缺文件/校验失败即拒装
 * （loadVarsPackFiles 先例）；zod 形状 + 分支记号集规范化在 parsePlaceholders，
 * 语义机检（vars 路径/置后同轴/分支记号）在装配点经 validatePlaceholders 对档内模板。
 */
export function loadPackPlaceholders(worldDir: string): PlaceholderCatalog {
  const file = path.join(packPromptsDir(worldDir), "placeholders.json");
  if (!fs.existsSync(file)) throw new Error(`世界设定集缺少占位符目录: ${file}`);
  return parsePlaceholders(JSON.parse(readText(file)));
}

/**
 * 世界包提示词模板（prompts/{object}.{function}.prompt.json，键集 = PROMPT_TEMPLATE_IDS 矩阵扁平键）：
 * 缺文件即拒装（loadVarsPackFiles 先例）；逐份按占位符目录键集过 validateTemplate
 * + id 与文件名一致校验（loadTemplate），新会话拷入档内 PromptsStore。
 */
export function loadPackPrompts(worldDir: string, catalog: PlaceholderCatalog): PromptTemplate[] {
  const dir = packPromptsDir(worldDir);
  const keys = Object.keys(catalog);
  return PROMPT_TEMPLATE_IDS.map((id) => {
    const file = path.join(dir, `${id}.prompt.json`);
    if (!fs.existsSync(file)) throw new Error(`世界设定集缺少提示词模板: ${file}`);
    return loadTemplate(id, keys, dir);
  });
}

/**
 * 世界包状态栏模板（可选文件 data/assets/{setId}/statusbar.json）：缺文件 = null
 * （档内不建副本 = 空 zones，前端回退默认树）；存在则严格结构解析，损坏即拒装。
 * 语义机检依赖档内变量模板，由调用方在 parseSys 之后完成。
 */
function loadPackStatusBar(worldDir: string): StatusBarTemplate | null {
  const raw = readStatusBarFile(worldDir);
  if (raw === null) return null;
  try {
    return parseStatusBarTemplate(JSON.parse(raw) as unknown);
  } catch (err) {
    throw new Error(
      `世界设定集状态栏文件损坏（${statusBarPath(worldDir)}）: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function readWorldSet(runId: string, baseDir?: string): string {
  const file = path.join(baseDir ?? runDir(runId), "meta.json");
  if (!fs.existsSync(file)) return DEFAULT_WORLD_SET;
  return SaveMetaSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))).world_set;
}

function writeWorldSet(runId: string, worldSet: string, baseDir?: string): void {
  const dir = baseDir ?? runDir(runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "meta.json"),
    JSON.stringify({ world_set: worldSet }, null, 2) + "\n",
    "utf8",
  );
}

function resolveSessionWorldDir(setId: string | undefined, assetsDir?: string): string {
  if (assetsDir === undefined) return resolveWorldDir(setId);
  const id = setId === undefined || setId === "" ? DEFAULT_WORLD_SET : setId;
  if (!/^[\w-]+$/.test(id)) throw new Error(`非法世界设定集名: ${JSON.stringify(id)}`);
  const dir = path.join(assetsDir, id);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`世界设定集不存在: ${id}`);
  return dir;
}

// ---------------------------------------------------------------------------
// 装配
// ---------------------------------------------------------------------------

/** 可配置注入点（测试用）：确定性骰子、fake ChatPort 与临时数据根。 */
export interface SessionOptions {  /** 单骰端口（默认 defaultDice；先攻投掷用，经 rollDice 投 d20） */
  rollDice?: DicePort;
  /**
   * 逐 agent kind 注入 ChatPort（测试 fake）：注入的 kind 跳过 adapter 构造
   * （无 API key 也能建会话）；未注入的 kind 走生产路径 CallLogChatPort(具体协议 adapter)。
   */
  chatPorts?: Partial<Record<AgentKind, ChatPort>>;
  /** 存档文件目录；省略时使用 save/{runId}。 */
  baseDir?: string;
  /** 世界资产根目录；省略时使用 data/assets。 */
  assetsDir?: string;
  /** 正文滑窗轮数；缺省 = DEFAULT_PROSE_WINDOW_TURNS（生产路径由 settings 传入）。 */
  proseWindowTurns?: number;
  /** GM 硬保险间隔（行动周期数）；缺省 = DEFAULT_GM_INTERVAL_CYCLES（生产路径由 settings 传入）。 */
  gmIntervalCycles?: number;
  /** 开场白 ID：省略 = 自动选首条；null = 显式跳过；string = 必须命中世界包 openings.json，找不到拒装。 */
  openingId?: string | null | undefined;
  /** 开局主角覆写：变量覆写与头像/自定义上传头像（仅新档生效；续档忽略）。 */
  playerOverrides?: PlayerOverrides | undefined;
}

/**
 * 装配会话内核（新档或续档；repo 已存在即续档，否则以世界设定集开局）。
 * 存档 v6+：Generation 布局（CURRENT + generations/{rev}/）；
 * 旧平铺档（run 根有六平铺文件之一但无 CURRENT）明确拒绝，不迁移。
 */
export type SessionAgentConfigs =
  | Record<AgentKind, LLMConfig>
  | (Omit<Record<AgentKind, LLMConfig>, "secondary"> & { secondary?: LLMConfig });

export function createGameSession(
  configs: SessionAgentConfigs,
  runId: string,
  display?: Display,
  worldSetId?: string,
  options?: SessionOptions,
): GameSession {
  // 每个 agent kind 独立 adapter（api_key/base_url/model/协议可分别配置，缓存埋点按 agent 名分开统计）；
  // 注入 fake ChatPort 的 kind 不建 adapter（测试无需 API key）；recordRecent/cacheStats 走 CallLog decorator。
  const adapters: Partial<Record<AgentKind, ConfigurableChatPort>> = {};
  const ports = {} as Record<AgentKind, ChatPort>;
  for (const kind of AGENT_KINDS) {
    const injected =
      options?.chatPorts?.[kind] ??
      (kind === "secondary" ? options?.chatPorts?.character : undefined);
    if (injected !== undefined) {
      ports[kind] = injected;
      continue;
    }
    const cfg = configs[kind] ?? configs.character;
    const adapter = createChatAdapter(cfg);
    adapters[kind] = adapter;
    ports[kind] = new CallLogChatPort(adapter, runId);
  }

  // 数据层：世界设定集（data/assets/{setId}/ 世界包），选择记入存档 meta.json
  const worldDir = resolveSessionWorldDir(worldSetId, options?.assetsDir);
  const worldSet = worldSetId === undefined || worldSetId === "" ? DEFAULT_WORLD_SET : worldSetId;
  const dir = options?.baseDir ?? runDir(runId);
  writeWorldSet(runId, worldSet, dir);

  const worldLoreBooks = readLorebooks(worldDir);
  const incidentConfig = loadIncidentConfig(worldDir);
  const playerInitial = loadPlayerInitial(worldDir);
  const charDir = path.join(worldDir, "characters");
  const manifests = fs.existsSync(charDir)
    ? fs
        .readdirSync(charDir)
        .filter((f) => f.endsWith(".json"))
        .sort((a, b) => a.localeCompare(b))
        .map((f) => CharacterManifestSchema.parse(JSON.parse(readText(path.join(charDir, f)))))
    : [];

  const repo = new GenerationRepository(dir);
  // 新档主角 manifest 与延迟写字段（续档沿用世界包 manifest，ensurePlayer 对已存在 C0 为幂等）
  let playerManifest = playerInitial;
  let postEnsureVars: Record<string, unknown> = {};
  // 新档先解析开场白（指定不存在的 openingId 在写盘前直接拒装）
  let selectedOpening: OpeningGreeting | null = null;
  if (!repo.exists()) {
    const openingId = options?.openingId;
    const openings = readOpeningsFile(worldDir);
    if (openingId === null) {
      selectedOpening = null;
    } else if (openingId === undefined) {
      selectedOpening = openings[0] ?? null;
    } else {
      const found = openings.find((item) => item.id === openingId);
      if (!found) {
        throw new Error(`开场白不存在: ${openingId}`);
      }
      selectedOpening = found;
    }
  }
  // 开局时钟 = world 变量树 world.time.clock（世界先于角色构造；新档支持非 0 开局分钟数）
  let startMinutes = DEFAULT_WORLD_CLOCK;
  // 变量体系三文件（tags/vars-template/vars-tags）：装配时读取（缺文件即拒装）；
  // 新会话解析校验后拷入 sys 第五根，续档改从档内 sys.json 读（校验同理）
  const packVars = loadVarsPackFiles(worldDir);
  // 占位符目录 + 矩阵全量模板（缺文件/校验失败即拒装；语义机检在 sys 解析后）
  const packPlaceholders = loadPackPlaceholders(worldDir);
  const packTemplates = loadPackPrompts(worldDir, packPlaceholders);
  let parsedSys: ParsedSys;
  let revision: number;
  let world: WorldStore;
  let sysStore: SysStore;
  let events: EventsStore;
  let characters: CharactersStore;
  let loreStore: LoreStore;
  let archive: ArchiveStore;
  let promptsStore: PromptsStore;
  if (repo.exists()) {
    // 续档：loadCurrent 逐文件 parse（类型化 SaveLoadError；当前代损坏自动回退上一代）
    const loaded = repo.loadCurrent();
    revision = loaded.revision;
    const save = loaded.save;
    parsedSys = parseSys(save.sys);
    // 续档同样过一遍 normalize（幂等：已 normalize 数据再 normalize 结果相同）
    const normalizedWorld = normalizeInstance(save.world, parsedSys.template.world, "world") as Record<string, unknown>;
    readWorldClock(normalizedWorld); // clock 系统末端必备回读校验
    validateRequiredNodes("world", parsedSys.template.world, normalizedWorld); // 续档必须有（含作者 required）
    world = new WorldStore(normalizedWorld);
    startMinutes = world.clock;
    sysStore = new SysStore(save.sys);
    events = new EventsStore(save.events);
    const normalizedChars: Record<string, CharacterTree> = {};
    for (const [cid, tree] of Object.entries(save.characters)) {
      const at = `characters.${cid}`;
      const normalized = normalizeInstance(
        tree,
        parsedSys.template.character,
        at,
        undefined,
        true,
        parsedSys.template.character,
      ) as CharacterTree;
      const tier = unitTierOfTree(normalized as Record<string, unknown>);
      validateRequiredNodes(at, parsedSys.template.character, normalized, { tier });
      validateFrameworkTree(normalized as Record<string, unknown>, { tier });
      normalizedChars[cid] = normalized;
    }
    characters = new CharactersStore(normalizedChars, parsedSys.template.character);
    loreStore = new LoreStore(save.lores);
    archive = new ArchiveStore(save.archive);
    // 续档：提示词模板与占位符目录从档内副本恢复（不再读世界包）+ 语义机检（同新档口径）
    promptsStore = new PromptsStore(save.prompts);
    validatePlaceholders(promptsStore.placeholders(), { template: parsedSys.template });
  } else {
    // 新档：内存组装初始状态（首次写盘 = GameSession 构造尾的 init 提交 → Generation 1）
    repo.assertNoLegacyFlat();
    revision = 0;
    parsedSys = parseSys(packVars);
    // 状态栏可定制区：世界包 statusbar.json（可选）语义机检后拷入 run 根副本
    // （旁路产物，不进 Generation；续档只读档内副本，不回读包）
    const statusBar = loadPackStatusBar(worldDir);
    if (statusBar !== null) {
      try {
        validateStatusBarTemplate(statusBar, { template: parsedSys.template });
      } catch (err) {
        throw new Error(
          `世界设定集状态栏模板非法（${statusBarPath(worldDir)}）: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      writeStatusBarFile(dir, JSON.stringify(statusBar, null, 2) + "\n");
    }
    // 受控图片资产（avatars/、icons/）：新会话旁路拷贝到存档 run 根，运行期独立于世界包
    copyWorldImageAssetsToDir(worldDir, dir);
    if (options?.playerOverrides !== undefined) {
      const effectiveOverrides = preparePlayerOverrides(worldDir, dir, options.playerOverrides);
      const applied = applyPlayerOverridesToManifest(
        playerInitial,
        effectiveOverrides,
        parsedSys.template.character,
      );
      playerManifest = applied.manifest;
      postEnsureVars = applied.postEnsureVars;
    }
    world = new WorldStore(loadInitialWorldTree(worldDir, parsedSys.template));
    startMinutes = world.clock;
    sysStore = SysStore.initial(packVars);
    events = new EventsStore();
    characters = CharactersStore.fromManifests(
      manifests,
      startMinutes,
      parsedSys.template.characterVars,
      parsedSys.template.character,
      parsedSys.template.swarmScale,
    );
    loreStore = LoreStore.initFrom(worldLoreBooks);
    archive = new ArchiveStore();
    if (selectedOpening !== null) {
      archive.append({
        seq: 0,
        kind: "opening",
        result: {
          id: selectedOpening.id,
          title: selectedOpening.title,
          ...(selectedOpening.summary !== undefined ? { summary: selectedOpening.summary } : {}),
          prose: selectedOpening.prose,
        },
      });
      for (let idx = 0; idx < (selectedOpening.events?.length ?? 0); idx += 1) {
        const ev = selectedOpening.events![idx]!;
        events.append({
          id: { value: `evt_${idx + 1}`, tags: [] },
          t: { value: startMinutes, tags: [] },
          seq: { value: 0, tags: [] },
          kind: { value: "opening", tags: [] },
          content: {
            value: ev.content,
            tags: ev.tags ? ev.tags.map((chain) => [...chain]) : [],
          },
        });
      }
    }
    // 新档：世界包矩阵全量模板 + 占位符目录（缺文件/校验失败即拒装）拷入档内副本，随 init 提交落 Generation 1
    validatePlaceholders(packPlaceholders, { template: parsedSys.template });
    promptsStore = PromptsStore.initFrom(packTemplates, packPlaceholders);
  }
  // 从动级联接线（新档/续档同一出口）：setVars / setClock 两条程序写入口写后自动
  // 整根级联（求值作用域 = 投影树 + 只读 time）
  const startupDeps = varWriteDepsOf(parsedSys, new Set(Object.keys(characters.all())));
  bindCascade({ world, characters }, startupDeps);
  characters.ensurePlayer(
    playerManifest,
    startMinutes,
    parsedSys.template.characterVars,
    parsedSys.template.character,
  );
  // 延迟写字段（bonus 由 buildManifestTree 默认置 0）：在初始经验结算与全量级联之前经程序写通道落值，
  // 使依赖 bonus 的从动变量与 TAG 池按覆写后的值重算
  if (postEnsureVars["bonus"] !== undefined) {
    const bonus = postEnsureVars["bonus"];
    if (typeof bonus !== "number" || !Number.isFinite(bonus)) {
      throw new Error("主角覆写 bonus 必须是有限数值");
    }
    characters.setVars(PLAYER_CID, { bonus });
  }
  // 新档初始经验结算（世界包种子 exp 可能已够升级）：按等级内相对经验溢出一次，
  // 余数与升级/发点写入初始状态；续档的中途状态由同一提交保证已结算，不重跑。
  if (!repo.exists()) settleInitialProgress(characters, parsedSys);
  // 装配/续档初始化整根级联：world 根 + 全部角色根（初始从动末端物化、迁移后回归计算值）
  cascadeAllRoots({ world, characters }, startupDeps);
  // 装配末尾框架字段语义校验（整树一次；迁移终态同一口径）
  for (const cid of characters.cids()) {
    const tree = characters.tree(cid) as Record<string, unknown>;
    validateFrameworkTree(tree, { tier: unitTierOfTree(tree) });
  }
  // 动作定义（公共 world.actions + 各角色私有 actions）加载期完整编译（严格八键/
  // 来源内 id·name 唯一/私有×公共名字唯一/公式与路径口径）与技能声明校验：
  // 新档与续档同一口径，违规即拒装
  const allCharacters = characters.trees();
  compileActionScopes(
    world.world,
    allCharacters,
    parsedSys.template,
    parsedSys.abilitiesRegistry,
  );
  compileAllCharacterSkills(allCharacters, parsedSys.template);

  // 无状态 activation：五类调用规则各持对应 kind 的 ChatPort + 档内 PromptsStore（每轮
  // 激活读档内模板副本与占位符目录），CharacterActivation 服务全部 NPC；
  // 次级单位持独立 secondary ChatPort（未配置时回落 character）。
  const character = new CharacterActivation(ports.character, promptsStore);
  const secondary = new CharacterActivation(ports.secondary, promptsStore);
  const gm = new GmActivation(ports.gm, promptsStore);
  const prose = new ProseActivation(ports.prose, promptsStore);
  const skill = new SkillActivation(ports.skill, promptsStore);

  return new GameSession({
    runId,
    worldSetId: worldSet,
    character,
    secondary,
    gm,
    prose,
    skill,
    events,
    world,
    sysStore,
    characters,
    loreStore,
    archive,
    promptsStore,
    proseWindowTurns: options?.proseWindowTurns ?? DEFAULT_PROSE_WINDOW_TURNS,
    gmIntervalCycles: options?.gmIntervalCycles ?? DEFAULT_GM_INTERVAL_CYCLES,
    rollDice: options?.rollDice ?? defaultDice,
    incidentConfig,
    repo,
    revision,
    adapters,
    ...(display !== undefined ? { display } : {}),
  });
}

/**
 * 续档：从 save/{runId}/ 的落盘数据重建会话运行态（世界设定集按 meta.json）。
 * 数据经 GenerationRepository.loadCurrent 一次读入七 Store；本方法只转发 createGameSession。
 * 不触发任何 LLM 调用（纯数据操作）。
 */
export function resumeGameSession(
  configs: SessionAgentConfigs,
  runId: string,
  display?: Display,
  options?: SessionOptions,
): GameSession {
  return createGameSession(configs, runId, display, readWorldSet(runId, options?.baseDir), options);
}

// ---------------------------------------------------------------------------
// SessionCoordinator 的装配端口（测试注入 fake；生产实现 = productionSessionFactory）
// ---------------------------------------------------------------------------

/** Coordinator 的会话装配端口：configs 读取与存档存在性校验由实现负责。 */
export interface SessionFactory {
  /** 新会话（worldSetId 省略 = 缺省世界设定集；openingId 省略 = 首条开场白，null = 无开场白；playerOverrides 仅新档生效）。 */
  create(
    runId: string,
    worldSetId: string | undefined,
    display?: Display,
    openingId?: string | null,
    playerOverrides?: PlayerOverrides | undefined,
  ): GameSession;
  /** 续档（存档不存在/缺 API key 抛错；runId 先过 safeSegment 防目录穿越）。 */
  resume(runId: string, display?: Display): GameSession;
}

/**
 * 生产配置源：经 configService.loadConfigState 读三资源（含 config.json 一次性
 * 迁移闸——旧档首次进入自动迁移为 secrets/presets/settings）。resolved = null 即
 * 四个 activation 任一解析不出有效配置（未绑定 preset / 缺 key 且无 env 兜底；skill 回落到 gm 绑定）。
 */
function productionConfigDeps(): ConfigServiceDeps {
  return { dirs: resolveUserDirectories(), env: process.env, legacyConfigFile: CONFIG_FILE };
}

function requireConfigState(): { configs: Record<AgentKind, LLMConfig>; settings: UserSettings } {
  const state = loadConfigState(productionConfigDeps());
  if (!state.resolved) {
    throw new Error("未找到 LLM API Key：请在「配置」页写入密钥并绑定 API 预设，或设置 DEEPSEEK_API_KEY 环境变量。");
  }
  return { configs: state.resolved, settings: state.view.settings };
}

/** settings → SessionOptions（滑窗/GM 间隔随会话装配固化；运行中修改走配置事务热应用）。 */
function sessionOptionsFromSettings(settings: UserSettings): SessionOptions {
  return {
    proseWindowTurns: settings.proseWindowTurns ?? DEFAULT_PROSE_WINDOW_TURNS,
    gmIntervalCycles: settings.gmIntervalCycles ?? DEFAULT_GM_INTERVAL_CYCLES,
  };
}

/** 生产装配：configService 配置状态读取 + save/ 存档存在性校验 + createGameSession/resumeGameSession。 */
export const productionSessionFactory: SessionFactory = {
  create(runId, worldSetId, display, openingId, playerOverrides) {
    const { configs, settings } = requireConfigState();
    const opts = sessionOptionsFromSettings(settings);
    if (openingId !== undefined) opts.openingId = openingId;
    if (playerOverrides !== undefined) opts.playerOverrides = playerOverrides;
    return createGameSession(configs, runId, display, worldSetId, opts);
  },
  resume(runId, display) {
    const id = safeSegment(runId); // 路径安全：防目录穿越
    if (!fs.existsSync(path.join(SAVE_DIR, id))) {
      throw new Error(`存档不存在: ${id}`);
    }
    const { configs, settings } = requireConfigState();
    return resumeGameSession(configs, id, display, sessionOptionsFromSettings(settings));
  },
};
