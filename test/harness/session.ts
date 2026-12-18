/**
 * GameSession 级测试 harness：收敛各 application 测试反复手写的装配——
 * 临时根（save/ + assets/，随套件结束自动清理）+ FakeChatScript + 确定性骰子队列
 * + 临时世界包构造（含包内 prompts/ 矩阵全量模板 + incident.json，从真实默认包拷贝模板）。
 * GameSession 的注入点（SessionOptions.baseDir/assetsDir/chatPorts/rollDice）
 * 为既有生产端口，harness 只做组装，不改生产行为。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveWorldDir, type AgentKind, type LLMConfig } from "../../src/config.js";
import type { GameSession } from "../../src/application/gameSession.js";
import {
  createGameSession,
  loadPackPlaceholders,
  loadPackPrompts,
  resumeGameSession,
  type SessionOptions,
} from "../../src/application/sessionFactory.js";
import { packPromptsDir } from "../../src/resources/worldRepository.js";
import type { CharacterToolManifest } from "../../src/agents/character.js";
import type { CharacterState, CharacterTree } from "../../src/truth/charactersStore.js";
import { characterStateOf } from "../builders/index.js";
import type { ActionDefinition } from "../../src/truth/actionsStore.js";
import { PROMPT_TEMPLATE_IDS, PromptsStore } from "../../src/truth/promptsStore.js";
import { buildActionElement, buildManifest, buildTagRegistryRaw, TEST_PLACEHOLDER_OVERRIDES, TEST_VARS_TEMPLATE_RAW } from "../builders/index.js";
import { FakeChatScript, type RecordedCall } from "../fakes/chatPort.js";
import { tempDir } from "./tempDir.js";

/** 出厂四份模板 + 占位符目录 → PromptsStore（activation 直构造测试注入用；读真实默认包）。 */
export function factoryPromptsStore(): PromptsStore {
  const worldDir = resolveWorldDir();
  const catalog = loadPackPlaceholders(worldDir);
  return PromptsStore.initFrom(loadPackPrompts(worldDir, catalog), catalog);
}

/** 世界构图单元：一个角色。isPlayer 的进 player.json（恰一个），其余入 characters/。 */
export interface CharSpec {
  id: string;
  name: string;
  location?: string;
  /** 地点 level（突发错位度输入；缺省 1） */
  locationLevel?: number;
  /** 角色 level（缺省 1） */
  level?: number;
  /** 已兑现奖励的等级账本（缺省 = level；比 level 小 = 有未兑现等级/可分配点数） */
  upgraded?: number;
  timer?: number | null;
  /** 初始频道 id（缺省 null；channel_role/methods 由框架默认 guest/空） */
  channel?: number | null;
  isPlayer?: boolean;
  /** 联系方式工具表（缺省空） */
  tools?: CharacterToolManifest[];
  /** 初始持续状态数组（缺省空） */
  statuses?: unknown[];
  /** manifest 初始变量树（原始形状，装配时按 character 模板 normalize） */
  vars?: Record<string, unknown>;
}

/** 突发公式默认配置（与 baitan 标定 v1 同形状同值；测试世界包的 incident.json）。 */
const DEFAULT_INCIDENT_CONFIG = {
  d: {
    method: "log_ratio",
    log_ratio: { expr: "kappa * ln((L_loc + c) / (L_geo + c))", consts: { kappa: 33, c: 10 } },
    absolute_diff: { expr: "L_loc - L_avg" },
  },
  f: {
    expr: "(base + amp * tanh((D - shift) / densityScale) ^ 2) * (floor + (1 - floor) * sigmoid((D - shift) / compressScale))",
    consts: { base: 0.3, amp: 0.7, shift: 3, densityScale: 24, floor: 0.4, compressScale: 8 },
  },
  g: { expr: "sigmoid(a * ln(T) - b)", consts: { a: 0.4205, b: 4.1531 } },
  p_hit: { expr: "f * g" },
  p_malign: { expr: "clamp(D + offset, 0, 100)", consts: { offset: 50 } },
  severity: { expr: "f * scale + offset + (2d20 - 2) - (d20 - 1)", consts: { scale: 50, offset: 10 } },
};

const DUMMY_CFG: LLMConfig = { apiKey: "dummy", baseURL: "http://127.0.0.1:9", model: "m", jsonMode: false };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 目录元素 id（外壳 {value,tags} 或简写字符串）+ id 末端 TAG 挂载。 */
function directoryEntryOf(raw: unknown): { id: string; tags: { name: string; level: number }[] } | null {
  if (!isPlainObject(raw)) return null;
  const field = raw["id"];
  if (isPlainObject(field) && typeof field["value"] === "string") {
    const tags = Array.isArray(field["tags"]) ? (field["tags"] as { name: string; level: number }[]) : [];
    return { id: field["value"], tags };
  }
  if (typeof field === "string") return { id: field, tags: [] };
  return null;
}

/** 定义表条目 → 完整动作定义（id 来自键名；group 由定义显式给出）。 */
function definitionOf(id: string, raw: unknown): ActionDefinition {
  if (!isPlainObject(raw)) throw new Error(`动作定义 "${id}" 必须是对象`);
  return {
    id,
    name: raw["name"] as string,
    description: raw["description"] as string,
    group: raw["group"] as boolean,
    inputs: (raw["inputs"] ?? []) as ActionDefinition["inputs"],
    stages: raw["stages"] as ActionDefinition["stages"],
    notice: raw["notice"] as string,
    ...(raw["required_abilities"] !== undefined
      ? { required_abilities: raw["required_abilities"] as string[] }
      : {}),
    ...(raw["target_alive"] !== undefined
      ? { target_alive: raw["target_alive"] as ActionDefinition["target_alive"] }
      : {}),
    ...(raw["consumes_action_slot"] !== undefined
      ? { consumes_action_slot: raw["consumes_action_slot"] as boolean }
      : {}),
    ...(raw["requires_target"] !== undefined
      ? { requires_target: raw["requires_target"] as boolean }
      : {}),
    ...(raw["selectors"] !== undefined
      ? { selectors: raw["selectors"] as ActionDefinition["selectors"] }
      : {}),
  };
}

/**
 * 把 opts.actions（定义表）+ opts.world.actions（目录，含 id 末端 TAG）按 id 合并成
 * world.json 的完整动作元素（目录顺序在前，定义表独占的 id 追加在后）。
 * 动作定义住在 world 变量树里，不再有独立的动作文件。
 */
function mergeActionsIntoWorld(actions: unknown, world: unknown): unknown {
  const table = isPlainObject(actions) && isPlainObject(actions["actions"]) ? actions["actions"] : {};
  const worldObject = isPlainObject(world) ? { ...world } : {};
  const directory = Array.isArray(worldObject["actions"]) ? (worldObject["actions"] as unknown[]) : [];
  const elements: Record<string, unknown>[] = [];
  const consumed = new Set<string>();
  for (const raw of directory) {
    const entry = directoryEntryOf(raw);
    if (entry === null) {
      elements.push(raw as Record<string, unknown>);
      continue;
    }
    if (!Object.hasOwn(table, entry.id)) {
      throw new Error(`world.actions 目录条目 "${entry.id}" 缺少定义`);
    }
    elements.push(buildActionElement(definitionOf(entry.id, table[entry.id]), entry.tags));
    consumed.add(entry.id);
  }
  for (const [id, definition] of Object.entries(table)) {
    if (consumed.has(id)) continue;
    elements.push(buildActionElement(definitionOf(id, definition)));
  }
  if (elements.length === 0 && worldObject["actions"] === undefined) return world;
  worldObject["actions"] = elements;
  return worldObject;
}

export class SessionHarness {
  readonly root: string;
  readonly saveDir: string;
  readonly assetsDir: string;
  readonly llm = new FakeChatScript();
  readonly configs: Record<AgentKind, LLMConfig> = {
    character: DUMMY_CFG,
    secondary: DUMMY_CFG,
    gm: DUMMY_CFG,
    prose: DUMMY_CFG,
    skill: DUMMY_CFG,
  };
  /** 先攻骰子队列（rollDice 依序消费；耗尽抛错——暴露预期外的先攻投掷）。 */
  diceQueue: number[] = [];

  constructor(prefix = "airp-session-") {
    this.root = tempDir(prefix);
    this.saveDir = path.join(this.root, "save");
    this.assetsDir = path.join(this.root, "assets");
  }

  /** 全部已记录 LLM 调用（含被 abort 的）。 */
  get calls(): readonly RecordedCall[] {
    return this.llm.port.calls;
  }

  /** 每测试独立世界包：写 lores + 各角色 manifest + 包内 prompts/。 */
  setupWorld(
    worldId: string,
    specs: CharSpec[],
    opts?: {
      varsTemplate?: unknown;
      effects?: unknown;
      /** 能力注册表原始形状（可选世界包文件 abilities.json；缺省不写 = 空注册表） */
      abilities?: unknown;
      /** 动作定义表（{actions: {id: 定义}}）；按 id 并入 world.json 的 actions 元素 */
      actions?: unknown;
      /** 初始世界树（world.actions 元素可只带 id/name/description/group 与 id tags） */
      world?: unknown;
      progression?: unknown;
      /** TAG 附加文件原始形状（缺省空双根；cid 类作用域测试可传 character 根 {tags:[{category:"cid"}]}） */
      varsTags?: unknown;
    },
  ): void {
    const dir = path.join(this.assetsDir, worldId);
    fs.mkdirSync(path.join(dir, "characters"), { recursive: true });
    fs.mkdirSync(path.join(dir, "lores"), { recursive: true });
    fs.writeFileSync(path.join(dir, "lores", "default.json"), "[]\n");
    // 包内提示词矩阵全量副本 + 占位符目录：从真实默认包拷贝
    // （新档装配读取校验后拷入档内 prompts.json）
    const from = packPromptsDir(resolveWorldDir());
    const to = packPromptsDir(dir);
    fs.mkdirSync(to, { recursive: true });
    for (const id of PROMPT_TEMPLATE_IDS) {
      fs.copyFileSync(path.join(from, `${id}.prompt.json`), path.join(to, `${id}.prompt.json`));
    }
    // 占位符目录从真实默认包拷贝后，用测试模板可解析的最小定义覆盖面板类条目
    // （测试世界包没有 stats/items 声明；生产包的面板路径由各自模板保证）
    const rawCatalog = JSON.parse(fs.readFileSync(path.join(from, "placeholders.json"), "utf8")) as Record<string, unknown>;
    fs.writeFileSync(
      path.join(to, "placeholders.json"),
      JSON.stringify({ ...rawCatalog, ...TEST_PLACEHOLDER_OVERRIDES }, null, 2) + "\n",
    );
    // 突发公式配置（装配启动校验必需）
    fs.writeFileSync(path.join(dir, "incident.json"), JSON.stringify(DEFAULT_INCIDENT_CONFIG, null, 2) + "\n");
    // 变量体系三文件（装配启动校验必需）：tags.json = system 条目（含 cid/channel/location
    // 三类别条目，builders 唯一出处）+ 角色感知（拷贝的占位符目录分支记号引用）；vars-template
    // = 测试变量模板（builders 唯一出处，可经 opts.varsTemplate 覆盖）；vars-tags = 空结构；
    // effects.json = 数值规则注册表（可选文件，缺省空 patterns，可经 opts.effects 覆盖）
    fs.writeFileSync(path.join(dir, "tags.json"), JSON.stringify({
      ...buildTagRegistryRaw(),
      角色感知: { name: "角色感知", description: "感知在场角色的存在（占位符分支记号引用）" },
    }, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "vars-template.json"), JSON.stringify(opts?.varsTemplate ?? TEST_VARS_TEMPLATE_RAW, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "vars-tags.json"), JSON.stringify(opts?.varsTags ?? { world: {}, character: {} }, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "effects.json"), JSON.stringify(opts?.effects ?? { patterns: {} }, null, 2) + "\n");
    // 能力注册表（可选世界包文件；缺省不写 = 空注册表 = 未启用能力体系）
    if (opts?.abilities !== undefined) {
      fs.writeFileSync(path.join(dir, "abilities.json"), JSON.stringify(opts.abilities, null, 2) + "\n");
    }
    // 进度配置（可选世界包文件，缺省 = 无升级机制）
    if (opts?.progression !== undefined) {
      fs.writeFileSync(path.join(dir, "progression.json"), JSON.stringify(opts.progression, null, 2) + "\n");
    }
    // 初始 world 变量树（可选世界包文件；缺省 = 仅代码缺省 time 分支）。
    // 动作定义随世界树落账：opts.actions 的定义表按 id 并入世界 actions 元素（保留目录顺序与 id TAG）。
    const mergedWorld = mergeActionsIntoWorld(opts?.actions, opts?.world);
    if (mergedWorld !== undefined && (opts?.world !== undefined || opts?.actions !== undefined)) {
      fs.writeFileSync(path.join(dir, "world.json"), JSON.stringify(mergedWorld, null, 2) + "\n");
    }
    for (const spec of specs) {
      const file = spec.isPlayer === true
        ? path.join(dir, "player.json")
        : path.join(dir, "characters", `${spec.id}.json`);
      fs.writeFileSync(file, JSON.stringify(buildManifest({
        id: spec.id,
        name: spec.name,
        personality: `${spec.name}谨慎。`,
        initial_memories: [`${spec.name}的记忆`],
        location: { name: spec.location ?? "loc_A", level: spec.locationLevel ?? 1 },
        level: { current: spec.level ?? 1, upgraded: spec.upgraded ?? spec.level ?? 1 },
        timer: spec.timer === undefined ? 0 : spec.timer,
        channel: spec.channel ?? null,
        isPlayer: spec.isPlayer === true,
        tools: spec.tools ?? [],
        ...(spec.statuses !== undefined ? { statuses: spec.statuses } : {}),
        vars: spec.vars ?? { attachtags: ["aud", "vis"] }, // 测试世界角色默认可听可视（感知 TAG = 内容侧持有）
      })));
    }
  }

  /**
   * SessionOptions 基座：临时 baseDir/assetsDir + fake ChatPort + 队列骰子。
   * 需要真实 OpenAI adapter 的测试（reloadConfig）可经 overrides 显式去掉 chatPorts。
   */
  sessionOptions(runId: string, overrides?: Partial<SessionOptions>): SessionOptions {
    const base: SessionOptions = {
      baseDir: path.join(this.saveDir, runId),
      assetsDir: this.assetsDir,
      proseWindowTurns: 5,
      chatPorts: this.llm.ports,
      rollDice: () => {
        const v = this.diceQueue.shift();
        if (v === undefined) throw new Error("骰子队列耗尽（出现预期外的先攻投掷）");
        return v;
      },
    };
    return { ...base, ...overrides };
  }

  /** 重置 fake LLM（calls/gm 队列/abort/character 队列）与骰子队列后建会话。 */
  makeSession(
    runId: string,
    worldId: string,
    opts?: {
      dice?: number[];
      gm?: Record<string, unknown>[];
      gmIntervalCycles?: number;
      /** 会话 Display（Web 实现/交互式玩家选择测试注入；缺省 = headless） */
      display?: import("../../src/display.js").Display;
      options?: Partial<SessionOptions>;
    },
  ): GameSession {
    this.diceQueue = [...(opts?.dice ?? [])];
    this.llm.port.calls.length = 0;
    this.llm.gmQueue = [...(opts?.gm ?? [])];
    this.llm.abortAt = null;
    this.llm.characterQueues = {};
    this.llm.skillQueues = {};
    this.llm.upgradeQueue = [];
    return createGameSession(
      this.configs,
      runId,
      opts?.display,
      worldId,
      this.sessionOptions(runId, { gmIntervalCycles: opts?.gmIntervalCycles ?? 3, ...opts?.options }),
    );
  }

  /** 纯数据续档（不重置 fake LLM——续档测试通常在步间调用）。 */
  resumeSession(
    runId: string,
    opts?: { gmIntervalCycles?: number; options?: Partial<SessionOptions> },
  ): GameSession {
    return resumeGameSession(
      this.configs,
      runId,
      undefined,
      this.sessionOptions(runId, { gmIntervalCycles: opts?.gmIntervalCycles ?? 3, ...opts?.options }),
    );
  }

  /** 读存档真相文件原文（存档 v6：经 CURRENT 解析到当前 Generation；逐字节断言用）。 */
  runFile(runId: string, file: string): string {
    return this.readGenerationFile(runId, "current", file);
  }

  /** 写一代 Generation（generations/{rev}/ 七文件 JSON + CURRENT 指向；fixture 迁移一次性收口）。 */
  writeGeneration(dir: string, rev: number, files: Record<string, unknown>): void {
    const name = String(rev).padStart(6, "0");
    const genDir = path.join(dir, "generations", name);
    fs.mkdirSync(genDir, { recursive: true });
    for (const [file, data] of Object.entries(files)) {
      fs.writeFileSync(path.join(genDir, file), JSON.stringify(data, null, 2) + "\n", "utf8");
    }
    fs.writeFileSync(path.join(dir, "CURRENT"), name, "utf8");
  }

  /** 读某代（rev 数字）或 CURRENT 指向代（"current"）的真相文件原文。 */
  readGenerationFile(runId: string, rev: number | "current", file: string): string {
    const dir = path.join(this.saveDir, runId);
    const name =
      rev === "current"
        ? fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim()
        : String(rev).padStart(6, "0");
    return fs.readFileSync(path.join(dir, "generations", name, file), "utf8");
  }

  /** 某 agent 第 seq 次激活的全部消息文本（注入内容断言用）。 */
  callsText(agent: string, seq: number): string {
    const call = this.calls.find((c) => c.agent === agent && c.seq === seq);
    assert.ok(call, `缺少调用 ${agent}#${seq}`);
    return call.messages.map((m) => m.content).join("\n");
  }

  charState(session: GameSession, cid: string): CharacterState {
    // wire 只下发单树：断言口从树读值（typed 视图仅供既有行为断言，不验证 wire 形状）
    const tree = (session.getState().characters as Record<string, CharacterTree>)[cid];
    assert.ok(tree, `缺少角色 ${cid}`);
    return characterStateOf(tree);
  }

  worldVars(session: GameSession): Record<string, unknown> {
    return session.getState().world as Record<string, unknown>;
  }

  /** sys 根程序计数键读取口。 */
  worldSys(session: GameSession): Record<string, unknown> {
    return session.snapshot().sys as unknown as Record<string, unknown>;
  }
}
