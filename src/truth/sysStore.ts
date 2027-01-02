/**
 * sys 第五根：sys.json 档内容器（纯内存，无 IO）+ 严格解析唯一出口。
 *
 * sys.json = {schema_version, varsTemplate, varsTags, effectsRegistry,
 * abilitiesRegistry, progression, triggers, mapsRegistry, uiEventsRegistry, pending_ui_events,
 * trigger_active, cycles_since_gm, gm_trigger, gm_trigger_batch, pipeline}——schema_version 是全档唯一
 * 盖章点（其余真相文件不再逐文件盖章）；变量体系两件套 + 数值规则注册表（世界包
 * effects.json 的原始形状）+ 能力注册表（世界包 abilities.json 的原始形状，缺省空表）+
 * 进度配置（世界包 progression.json 的原始形状，null = 无升级机制）+ 触发器定义
 * （世界包 triggers.json 的原始形状，缺省空数组并在解析期补齐内置只读触发器）+
 * 坐标地图注册表（世界包 maps.json 的原始形状，缺省空注册表）+
 * 界面事件注册表（世界包 ui/ 清单的原始形状，缺省空注册表）+ 待处理界面事件数组 +
 * 触发器激活表（trigger_active，记录当前激活绑定与 while_true 撤回快照）
 * 与程序计数键（原 world._sys 程序分支）与 pipeline（步边界状态）同归本根。codec 层只验形状
 * （schema_version literal + 键存在），varsTemplate/varsTags/effectsRegistry/
 * abilitiesRegistry/progression/triggers/mapsRegistry/uiEventsRegistry/pending_ui_events 的严格解析
 * 唯一出口 = 本模块 parseSys（装配/续档/直编/占位符机检上下文共用）——
 * 先解析数值规则与能力注册表，再以数值规则为上下文解析模板（含 scan 绑定的模板需要它），并在此做一次从动
 * 依赖成环闸（模板双根各建一次计划）。能力注册表配置了通道所需能力而模板未声明
 * character.has_abilities 时拒装（防能力门控静默不生效）。
 *
 * 写入口分工：程序计数键经 writeRaw（产出 `sys.…` VarChange，回溯可逆）；pipeline 经
 * setPipeline（不落 VarChange，步状态由归档/回溯专门管理）；结构件、注册表与进度配置经
 * replaceStructs（结构编辑档内通道，调用方先 parseSys 校验）。
 */
import { z } from "zod";
import {
  EMPTY_ABILITIES_REGISTRY,
  parseAbilitiesRegistryOrEmpty,
  type AbilitiesRegistry,
} from "../vars/abilities.js";
import { buildDerivedPlan } from "../vars/derived.js";
import { parseEffectsRegistry, type EffectsRegistry } from "../vars/effects.js";
import { EMPTY_MAPS_REGISTRY, parseMapsRegistry, type MapsRegistry } from "../vars/maps.js";
import { compileProgression, type CompiledProgression } from "../vars/progression.js";
import { parseTriggersRegistry, type TriggersRegistry } from "../vars/triggers.js";
import {
  EMPTY_UI_EVENTS_REGISTRY,
  PendingUiEventSchema,
  parsePendingUiEvents,
  parseUiEventsRegistry,
  type PendingUiEvent,
  type UiEventsRegistry,
} from "../vars/uiEvents.js";
import {
  parseVarsTags,
  parseVarsTemplate,
  type VarsTagsNode,
  type VarsTemplate,
} from "../vars/template.js";
import { SAVE_SCHEMA_VERSION } from "./saveSchema.js";
import { deleteByPath, getByPath, makeVarChange, setByPath, type VarChange } from "./varChanges.js";
import { StepChangesSchema, type StepChanges } from "./worldStore.js";

// ---------------------------------------------------------------------------
// pipeline 契约（步边界状态；phase 不落盘，派生量由消费方 phaseOf(deriveNext(...)) 现算）
// ---------------------------------------------------------------------------

export const PipelineCurrentSchema = z.object({
  seq: z.number(), kind: z.string(), result: z.unknown(),
  changes: StepChangesSchema.optional(), interrupted: z.boolean().optional(), edited: z.boolean().optional(),
});
export type PipelineCurrent = z.infer<typeof PipelineCurrentSchema>;
export const PipelineSchema = z.object({
  seq: z.number(), current: PipelineCurrentSchema.nullable(),
});
export type Pipeline = z.infer<typeof PipelineSchema>;

/** 空 pipeline（每次调用新建）。 */
export function emptyPipeline(): Pipeline {
  return { seq: 0, current: null };
}

// ---------------------------------------------------------------------------
// sys.json codec 与严格解析
// ---------------------------------------------------------------------------

/** sys.json 文件 codec（形状闸；schema_version = 全档唯一盖章点）。 */
export const SysFileSchema = z.object({
  schema_version: z.literal(SAVE_SCHEMA_VERSION),
  varsTemplate: z.unknown(),
  varsTags: z.object({ world: z.unknown(), character: z.unknown() }).strict(),
  effectsRegistry: z.unknown(),
  /** 能力注册表原始形状（缺省 = 空注册表：未启用能力体系）。 */
  abilitiesRegistry: z.unknown().default(EMPTY_ABILITIES_REGISTRY),
  progression: z.unknown(),
  /** 触发器定义原始形状（缺省 = 空数组，经 parseSys 自动补齐内置只读触发器）。 */
  triggers: z.unknown().default([]),
  /** 坐标地图注册表原始形状（缺省 = 空注册表）。 */
  mapsRegistry: z.unknown().default(EMPTY_MAPS_REGISTRY),
  /** 界面事件注册表原始形状（缺省 = 空注册表）。 */
  uiEventsRegistry: z.unknown().default(EMPTY_UI_EVENTS_REGISTRY),
  /** 待处理界面事件数组（缺省 = 空数组）。 */
  pending_ui_events: z.array(PendingUiEventSchema).default([]),
  /** 当前激活的触发器绑定快照（triggerId::bindingKey → 激活记录与 while_true 撤回快照）。 */
  trigger_active: z.record(z.string(), z.unknown()).default({}),
  cycles_since_gm: z.number(),
  gm_trigger: z.boolean(),
  gm_trigger_batch: z.number().nullable(),
  pipeline: PipelineSchema,
});
export type SysFile = z.infer<typeof SysFileSchema>;

/** 解析后的 sys 根（结构件严格解析产物 + 程序计数键）。 */
export interface ParsedSys {
  template: VarsTemplate;
  varsTags: { world: VarsTagsNode; character: VarsTagsNode };
  effectsRegistry: EffectsRegistry;
  /** 能力注册表（世界包 abilities.json 档内副本；空表 = 未启用能力体系） */
  abilitiesRegistry: AbilitiesRegistry;
  /** 进度配置（世界包 progression.json 档内副本；null = 无升级机制） */
  progression: CompiledProgression | null;
  /** 触发器注册表（档内 triggers 合并内置只读核心触发器后的规范视图）。 */
  triggers: TriggersRegistry;
  /** 坐标地图注册表（世界包 maps.json 档内副本；空表 = 未启用坐标地图）。 */
  mapsRegistry: MapsRegistry;
  /** 界面事件注册表（世界包 ui/ 清单档内副本；空表 = 无界面事件元数据）。 */
  uiEventsRegistry: UiEventsRegistry;
  /** 待处理界面事件响应数组（触发器 ui_event 产生）。 */
  pendingUiEvents: PendingUiEvent[];
  /** 当前激活的触发器绑定快照（triggerId::bindingKey → 激活记录）。 */
  triggerActive: Record<string, unknown>;
  cycles_since_gm: number;
  gm_trigger: boolean;
  gm_trigger_batch: number | null;
}

/** parseSys 输入形状：计数键可缺省（装配期世界包结构件不带计数键），缺省 = 归零初值；
 *  注册表缺省 = 空注册表（不含 scan 的模板不依赖它；能力注册表缺省 = 空表）。 */
const SysParseSchema = z.object({
  varsTemplate: z.unknown(),
  varsTags: z.object({ world: z.unknown(), character: z.unknown() }).strict(),
  effectsRegistry: z.unknown().default({ patterns: {} }),
  abilitiesRegistry: z.unknown().default({ abilities: {}, channels: {} }),
  progression: z.unknown().default(null),
  triggers: z.unknown().default([]),
  mapsRegistry: z.unknown().default(EMPTY_MAPS_REGISTRY),
  uiEventsRegistry: z.unknown().default(EMPTY_UI_EVENTS_REGISTRY),
  pending_ui_events: z.unknown().default([]),
  trigger_active: z.record(z.string(), z.unknown()).default({}),
  cycles_since_gm: z.number().default(0),
  gm_trigger: z.boolean().default(false),
  gm_trigger_batch: z.number().nullable().default(null),
});

/** 严格解析 sys 根（形状闸 + 注册表/模板/附加/进度/触发器 parse + 从动依赖成环闸；任何违规 = 抛错）。输入含 pipeline 键亦可（忽略）。 */
export function parseSys(raw: unknown): ParsedSys {
  const parsed = SysParseSchema.parse(raw);
  // 先解析数值规则注册表与能力注册表：含 scan 绑定的模板需要前者作为编译上下文
  const effectsRegistry = parseEffectsRegistry(parsed.effectsRegistry);
  const abilitiesRegistry = parseAbilitiesRegistryOrEmpty(parsed.abilitiesRegistry);
  const template = parseVarsTemplate(parsed.varsTemplate, effectsRegistry, abilitiesRegistry);
  // 能力门控防呆：注册表要求的能力通道必须由模板声明有效持有池，否则门控会静默失效
  if (template.character.children["has_abilities"] === undefined) {
    for (const [id, spec] of Object.entries(abilitiesRegistry.channels)) {
      if (spec === undefined || spec.required_abilities.length === 0) continue;
      throw new Error(
        `能力注册表的通道 "${id}" 配置了 required_abilities，但变量模板未声明 character.has_abilities（能力门控不会生效；请先声明该末端）`,
      );
    }
  }
  // 进度配置在模板之后解析（expPath 需按作者变量声明校验）
  const progression = parsed.progression === null ? null : compileProgression(parsed.progression, template);
  // 触发器在模板之后解析：合并内置只读核心触发器 + 条件/模板编译校验 + 防篡改
  const triggers = parseTriggersRegistry(parsed.triggers);
  // 坐标地图注册表严格解析
  const mapsRegistry = parseMapsRegistry(parsed.mapsRegistry, abilitiesRegistry);
  // 界面事件注册表与待处理界面事件严格解析
  const uiEventsRegistry = parseUiEventsRegistry(parsed.uiEventsRegistry);
  const pendingUiEvents = parsePendingUiEvents(parsed.pending_ui_events);
  // 成环闸：双根各建一次从动计划，成环即拒（装配/续档/直编共用本出口）
  buildDerivedPlan(template.world);
  buildDerivedPlan(template.character);
  return {
    template,
    varsTags: {
      world: parseVarsTags(parsed.varsTags.world, template.world),
      character: parseVarsTags(parsed.varsTags.character, template.character),
    },
    effectsRegistry,
    abilitiesRegistry,
    progression,
    triggers,
    mapsRegistry,
    uiEventsRegistry,
    pendingUiEvents,
    triggerActive: parsed.trigger_active,
    cycles_since_gm: parsed.cycles_since_gm,
    gm_trigger: parsed.gm_trigger,
    gm_trigger_batch: parsed.gm_trigger_batch,
  };
}

/** 结构件（结构编辑档内通道的读写面）与数值规则注册表。 */
export interface SysStructs {
  varsTemplate: unknown;
  varsTags: { world?: unknown; character?: unknown };
  /** 数值规则注册表原始形状（parseSys 严格解析）。 */
  effectsRegistry: unknown;
  /** 能力注册表原始形状（parseSys 严格解析；缺省空表）。 */
  abilitiesRegistry: unknown;
  /** 进度配置原始形状（null = 无升级机制；parseSys 严格解析）。 */
  progression: unknown;
  /** 触发器定义原始形状（parseSys 严格解析并补齐内置只读触发器）。 */
  triggers: unknown;
  /** 坐标地图注册表原始形状（可选，缺省按 EMPTY_MAPS_REGISTRY 处理；parseSys 严格解析）。 */
  mapsRegistry?: unknown;
  /** 界面事件注册表原始形状（可选，缺省按 EMPTY_UI_EVENTS_REGISTRY 处理；parseSys 严格解析）。 */
  uiEventsRegistry?: unknown;
}

// ---------------------------------------------------------------------------
// 容器
// ---------------------------------------------------------------------------

/** sys 根容器（纯内存）：每次变异只改内存；落盘由 GenerationRepository 步边界整代提交。 */
export class SysStore {
  private data: SysFile;

  constructor(data: SysFile) {
    const cloned = JSON.parse(JSON.stringify(data)) as SysFile;
    if (cloned.triggers === undefined) cloned.triggers = [];
    if (cloned.mapsRegistry === undefined) cloned.mapsRegistry = structuredClone(EMPTY_MAPS_REGISTRY);
    if (cloned.uiEventsRegistry === undefined) cloned.uiEventsRegistry = structuredClone(EMPTY_UI_EVENTS_REGISTRY);
    if (cloned.pending_ui_events === undefined) cloned.pending_ui_events = [];
    if (cloned.trigger_active === undefined) cloned.trigger_active = {};
    this.data = cloned;
  }

  /** 新档初始根：结构件与各注册表 + 计数键归零 + 空 pipeline。 */
  static initial(structs: SysStructs): SysStore {
    return new SysStore({
      schema_version: SAVE_SCHEMA_VERSION,
      ...structs,
      triggers: structs.triggers ?? [],
      mapsRegistry: structs.mapsRegistry ?? structuredClone(EMPTY_MAPS_REGISTRY),
      uiEventsRegistry: structs.uiEventsRegistry ?? structuredClone(EMPTY_UI_EVENTS_REGISTRY),
      pending_ui_events: [],
      trigger_active: {},
      cycles_since_gm: 0,
      gm_trigger: false,
      gm_trigger_batch: null,
      pipeline: emptyPipeline(),
    });
  }

  /** 整代提交的写盘数据源（sys.json 信封）。 */
  saveData(): SysFile {
    return this.data;
  }

  /** 数据整体替换（错误再同步用：对象身份保持，内容回到指定 Generation）。 */
  restoreData(data: SysFile): void {
    this.data = JSON.parse(JSON.stringify(data)) as SysFile;
  }

  get pipeline(): Pipeline {
    return this.data.pipeline;
  }

  setPipeline(patch: Partial<Pipeline>): void {
    this.data = { ...this.data, pipeline: { ...this.data.pipeline, ...patch } };
  }

  /** 程序计数键读取口。 */
  get counters(): { cycles_since_gm: number; gm_trigger: boolean; gm_trigger_batch: number | null } {
    return {
      cycles_since_gm: this.data.cycles_since_gm,
      gm_trigger: this.data.gm_trigger,
      gm_trigger_batch: this.data.gm_trigger_batch,
    };
  }

  /** 结构件与数值规则注册表读取口（GET sys 端点/占位符机检上下文）。 */
  get structs(): SysStructs {
    return {
      varsTemplate: this.data.varsTemplate,
      varsTags: this.data.varsTags,
      effectsRegistry: this.data.effectsRegistry,
      abilitiesRegistry: this.data.abilitiesRegistry,
      progression: this.data.progression,
      triggers: this.data.triggers,
      mapsRegistry: this.data.mapsRegistry,
      uiEventsRegistry: this.data.uiEventsRegistry,
    };
  }

  /** 结构件替换（结构编辑档内通道，部分键；解析校验在调用方 parseSys，本口不重复）。 */
  replaceStructs(patch: {
    varsTemplate?: unknown;
    varsTags?: unknown;
    effectsRegistry?: unknown;
    abilitiesRegistry?: unknown;
    progression?: unknown;
    triggers?: unknown;
    mapsRegistry?: unknown;
    uiEventsRegistry?: unknown;
  }): void {
    const next: Record<string, unknown> = { ...this.data };
    if (patch.varsTemplate !== undefined) next["varsTemplate"] = patch.varsTemplate;
    if (patch.varsTags !== undefined) next["varsTags"] = patch.varsTags;
    if (patch.effectsRegistry !== undefined) next["effectsRegistry"] = patch.effectsRegistry;
    if (patch.abilitiesRegistry !== undefined) next["abilitiesRegistry"] = patch.abilitiesRegistry;
    if (patch.progression !== undefined) next["progression"] = patch.progression;
    if (patch.triggers !== undefined) next["triggers"] = patch.triggers;
    if (patch.mapsRegistry !== undefined) next["mapsRegistry"] = patch.mapsRegistry;
    if (patch.uiEventsRegistry !== undefined) next["uiEventsRegistry"] = patch.uiEventsRegistry;
    this.data = next as unknown as SysFile;
  }

  /** 待处理界面事件只读视图（写入经 writeRaw("pending_ui_events", 整表)）。 */
  get pendingUiEvents(): readonly PendingUiEvent[] {
    return this.data.pending_ui_events;
  }

  /** 当前激活的触发器绑定快照（只读视图；写入走 writeRaw("trigger_active", 整表)）。 */
  get triggerActive(): Record<string, unknown> {
    return this.data.trigger_active;
  }

  /**
   * 程序计数键低层写入口（调用方负责校验；path = sys 根内点路径，值 = 该路径整体新值；
   * pipeline 与结构件各有专口，不经此）。产出真相根路径 VarChange（`sys.…`）。
   */
  writeRaw(path: string, value: unknown): VarChange {
    if (path === "pipeline" || path.startsWith("pipeline.")) {
      throw new Error(`pipeline 经 setPipeline 专口写入: ${path}`);
    }
    const data = JSON.parse(JSON.stringify(this.data)) as Record<string, unknown>;
    const before = getByPath(data, path);
    setByPath(data, path, value);
    this.data = data as unknown as SysFile;
    return makeVarChange(`sys.${path}`, before, value);
  }

  revertChange(change: VarChange): void {
    if (!change.path.startsWith("sys.")) throw new Error(`sysStore 无法反向的路径: ${change.path}`);
    const data = JSON.parse(JSON.stringify(this.data)) as Record<string, unknown>;
    const dotted = change.path.slice("sys.".length);
    if (change.before_exists === false) deleteByPath(data, dotted);
    else setByPath(data, dotted, change.before);
    this.data = data as unknown as SysFile;
  }
}
