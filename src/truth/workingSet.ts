/**
 * 工作集（当前轮未裁决言行暂存区）：条目并集 = 言行条目 | 通知条目 | 指令条目。
 *
 * 言行条目 = {cid, input?, decision?}（decision 引用与落账/投影同形，逐字节还原）；
 * 可见域 = decision.visibility（缺省 B = 只对同地；A = 只对同频道，无频道时按 B），
 * 条目级 TAG 挂载不落条目——渲染时按焊死映射从当前真相派生（speechEntryTagsOf）：
 * 发言（dialogue 非空）= {aud@1, vis@1}（同级取或：听到或看到皆可）；行为（无言）= {vis@1}；
 * 字段 A 追加 频道@2 + channel_methods 三级组；字段 B/缺省 追加 地点@2。
 *
 * 通知条目 = {id, author:"system", notice, tags}：标记（gm_request/leave/recall/contact）
 * 与自定义动作（action）的程序生成注入镜像；标记载荷纯结构化参数、无文本（文案由投影层
 * 机械组装 + 占位符模板渲染），动作载荷另携动作身份与已渲染文案（演员名/目标名已替换，
 * 不含定义、公式、骰点）。标记类 id 同 type 固定复用，动作类 id 按 actor 区分
 * （notice:action:{cid}，同轮多个角色动作互不覆盖；临时内容、昙花一现——同 ID 后来者居上）；
 * 生命周期随工作集清算。标记机制本身（触发 GM/邀请投影）与通知条目并行，互不替代。
 *
 * 指令条目 = {id, author, directive:{mode:"god"|"writing", text}, tags}：玩家元层指令
 * （上帝 = 对世界/剧情、写作 = 对正文文风/写法）的内容单元；author = 主控角色 cid。
 * id 同 mode 固定复用（directive:{mode}，后来者居上）；创建时挂强制全知 7 级（结构就位，
 * 实际供给不过 TAG 求值——投影层按读者轴直接供给：god 仅 GM 读者、writing 仅正文读者，
 * 角色读者恒不见，场景/台词渲染一律跳过）。
 * 生命周期 = 当轮一次性：豁免 GM 清算（narrativity ≠ skip 时；正文取数不走工作集，
 * 写作指令须活到 prose 步），narrativity = skip 随工作集全清，正文步提交清除残留。
 */
import { z } from "zod";
import { FORCE_OMNISCIENT_TAG } from "../tags/registry.js";
import {
  DecisionPackageSchema,
  TagMountRefSchema,
  type Marker,
  type TagMountRef,
} from "../types.js";
import { TOOL_METHODS, type ToolMethod } from "../vars/systemChar.js";
import { normalizeCid } from "./identity.js";

export const WorkingSetSpeechEntrySchema = z.object({
  cid: z.string(),
  input: z.string().optional(),
  decision: DecisionPackageSchema.optional(),
});
export type WorkingSetSpeechEntry = z.infer<typeof WorkingSetSpeechEntrySchema>;

/** 通知条目 type 封闭枚举（随标记/动作种类增长；confirm 不在内——它是应答本身）。 */
export const WORKING_SET_NOTICE_TYPES = ["gm_request", "leave", "recall", "contact", "action"] as const;
export type WorkingSetNoticeType = (typeof WORKING_SET_NOTICE_TYPES)[number];

/** 非动作、非联系通知的 type 集（动作与联系通知各自另带专属字段）。 */
const MARKER_NOTICE_TYPES = ["gm_request", "leave", "recall"] as const;

/** 通知载荷公共字段：行为者 + 目标集。 */
const noticeCommonFields = {
  /** 行为者 CID（标记作者 / 动作执行者） */
  actor: z.string(),
  /** 目标 CID 集（recall/contact/action；无目标 = 空数组） */
  targets: z.array(z.string()),
};

/** 动作通知载荷：动作定义身份 + 已渲染文案（不含定义/公式/骰点）。 */
export const ActionNoticeSchema = z
  .object({
    type: z.literal("action"),
    ...noticeCommonFields,
    /** 动作定义 id（回放/通知重建用） */
    actionId: z.string().optional(),
    /** 动作显示名 */
    actionName: z.string().optional(),
    /** 已渲染文案（演员名与目标名已替换） */
    text: z.string().optional(),
  })
  .strict();

/** 标记通知载荷：纯结构化参数，无文本。 */
const MarkerNoticeSchema = z
  .object({
    type: z.enum(MARKER_NOTICE_TYPES),
    ...noticeCommonFields,
  })
  .strict();

/** 联系通知载荷：工具名 + 目标集 + 频道方法（A/V 子集，已解析的全局交集）。 */
export const ContactNoticeSchema = z
  .object({
    type: z.literal("contact"),
    ...noticeCommonFields,
    /** 邀请者 tools 中的工具名 */
    tool: z.string().min(1),
    /** 频道可用方法（A/V 固定顺序、已去重、非空） */
    methods: z.array(z.enum(TOOL_METHODS)).min(1),
  })
  .strict();

/** 通知载荷（按 type 判别：动作通知独有三键，联系通知独有 tool/methods）。 */
export const WorkingSetNoticeSchema = z.discriminatedUnion("type", [
  ActionNoticeSchema,
  ContactNoticeSchema,
  MarkerNoticeSchema,
]);
export type WorkingSetNotice = z.infer<typeof WorkingSetNoticeSchema>;

export const WorkingSetNoticeEntrySchema = z
  .object({
    /** 同 type 固定复用（notice:{type}；昙花一现的临时内容不做独立分配） */
    id: z.string(),
    author: z.literal("system"),
    notice: WorkingSetNoticeSchema,
    /** 条目级 TAG 挂载（生成时按焊死映射安插；纯函数可重放，投影重建逐字节一致） */
    tags: z.array(TagMountRefSchema),
  })
  .strict();
export type WorkingSetNoticeEntry = z.infer<typeof WorkingSetNoticeEntrySchema>;

/** 指令模式封闭枚举：god = 上帝指令（对世界/剧情）；writing = 写作指令（对正文文风/写法）。 */
export const DIRECTIVE_MODES = ["god", "writing"] as const;
export type DirectiveMode = (typeof DIRECTIVE_MODES)[number];

/** 指令载荷：模式 + 文本（原样透传，不做身份替换后处理）。 */
export const WorkingSetDirectiveSchema = z
  .object({
    mode: z.enum(DIRECTIVE_MODES),
    text: z.string().min(1),
  })
  .strict();
export type WorkingSetDirective = z.infer<typeof WorkingSetDirectiveSchema>;

export const WorkingSetDirectiveEntrySchema = z
  .object({
    /** 同 mode 固定复用（directive:{mode}；当轮一次性的临时内容不做独立分配） */
    id: z.string(),
    /** 主控角色 cid（提交时由协调层填入） */
    author: z.string(),
    directive: WorkingSetDirectiveSchema,
    /** 条目级 TAG 挂载（创建时挂强制全知 7 级；结构就位——实际供给走读者轴，不过 TAG 求值） */
    tags: z.array(TagMountRefSchema),
  })
  .strict();
export type WorkingSetDirectiveEntry = z.infer<typeof WorkingSetDirectiveEntrySchema>;

export const WorkingSetEntrySchema = z.union([
  WorkingSetSpeechEntrySchema,
  WorkingSetNoticeEntrySchema,
  WorkingSetDirectiveEntrySchema,
]);
export type WorkingSetEntry = z.infer<typeof WorkingSetEntrySchema>;

export function isNoticeEntry(entry: WorkingSetEntry): entry is WorkingSetNoticeEntry {
  return "notice" in entry;
}

export function isDirectiveEntry(entry: WorkingSetEntry): entry is WorkingSetDirectiveEntry {
  return "directive" in entry;
}

/** 通知条目固定 ID（标记类同 type 复用；动作通知按 actor 区分，见 actionNoticeIdOf）。 */
export function noticeIdOf(type: WorkingSetNoticeType): string {
  return `notice:${type}`;
}

/** 动作通知条目 ID：按 actor 区分（同轮多个角色动作互不覆盖）。 */
export function actionNoticeIdOf(actor: string): string {
  return `notice:action:${actor}`;
}

/** 指令条目固定 ID（同 mode 复用）。 */
export function directiveIdOf(mode: DirectiveMode): string {
  return `directive:${mode}`;
}

/** 指令条目构造（纯函数）：id 同 mode 固定复用，tags 挂强制全知 7 级。 */
export function directiveEntryOf(mode: DirectiveMode, text: string, author: string): WorkingSetDirectiveEntry {
  return {
    id: directiveIdOf(mode),
    author,
    directive: { mode, text },
    tags: [{ name: FORCE_OMNISCIENT_TAG, level: 7 }],
  };
}

/** 指令条目并入工作集（同 ID 复用：先摘后附，后来者居上；返回新数组）。 */
export function appendDirectives(
  entries: readonly WorkingSetEntry[],
  directives: readonly WorkingSetDirectiveEntry[],
): WorkingSetEntry[] {
  if (directives.length === 0) return [...entries];
  const ids = new Set(directives.map((d) => d.id));
  return [...entries.filter((e) => !isDirectiveEntry(e) || !ids.has(e.id)), ...directives];
}

/**
 * 通知条目 TAG 挂载（焊死映射）：contact = 感知 1 级 + 目标 cid 2 级 + 已解析 methods 三级组；
 * 其余 = {vis@1}。
 */
export function noticeTagsOf(notice: WorkingSetNotice): TagMountRef[] {
  if (notice.type === "contact") {
    return [
      { name: "aud", level: 1 },
      { name: "vis", level: 1 },
      ...notice.targets.map((cid) => ({ name: cid, level: 2 })),
      ...notice.methods.map((method) => ({ name: method, level: 3 })),
    ];
  }
  return [{ name: "vis", level: 1 }];
}

/**
 * 动作通知条目构造（纯函数）：id 按 actor 区分（notice:action:{cid}），author = system，
 * 载荷 = 动作身份 + 已渲染文案；TAG 挂载走焊死映射（动作 = {vis@1}）。
 */
export function actionNoticeEntryOf(params: {
  actor: string;
  targets: readonly string[];
  actionId: string;
  actionName: string;
  text: string;
}): WorkingSetNoticeEntry {
  const notice: WorkingSetNotice = {
    type: "action",
    actor: params.actor,
    targets: [...params.targets],
    actionId: params.actionId,
    actionName: params.actionName,
    text: params.text,
  };
  return { id: actionNoticeIdOf(params.actor), author: "system", notice, tags: noticeTagsOf(notice) };
}

/** contact 通知的已解析数据（targets 已归一化/去重/去自己；methods = 频道全局交集）。 */
export interface ContactNoticeData {
  targets: readonly string[];
  methods: readonly ToolMethod[];
}

/**
 * 标记 → 通知条目（纯函数；confirm 不生成）。载荷镜像标记本身（目标归一化、不含未知目标
 * 校验——校验归标记执行层；纯函数保证规划器落账与投影重建同源同结果）。
 * contact 必须携带已解析数据（调用方先解析再生成通知）；缺失即抛，非法联系不留通知。
 */
export function noticesOfMarkers(
  actor: string,
  markers: readonly Marker[],
  contactData?: ReadonlyMap<Marker, ContactNoticeData>,
): WorkingSetNoticeEntry[] {
  const out: WorkingSetNoticeEntry[] = [];
  for (const marker of markers) {
    switch (marker.type) {
      case "gm_request":
      case "leave": {
        const notice: WorkingSetNotice = { type: marker.type, actor, targets: [] };
        out.push({ id: noticeIdOf(marker.type), author: "system", notice, tags: noticeTagsOf(notice) });
        break;
      }
      case "recall": {
        const target = normalizeCid(marker.target);
        const notice: WorkingSetNotice = { type: "recall", actor, targets: [target] };
        out.push({ id: noticeIdOf("recall"), author: "system", notice, tags: noticeTagsOf(notice) });
        break;
      }
      case "contact": {
        const data = contactData?.get(marker);
        if (data === undefined) {
          throw new Error(`contact 通知缺少已解析数据（工具「${marker.tool}」）：解析必须先于通知生成`);
        }
        const notice: WorkingSetNotice = {
          type: "contact",
          actor,
          tool: marker.tool,
          targets: [...data.targets],
          methods: [...data.methods],
        };
        out.push({ id: noticeIdOf("contact"), author: "system", notice, tags: noticeTagsOf(notice) });
        break;
      }
      case "confirm":
        break; // 应答本身，不生成通知
      case "action":
        break; // 动作通知由结算层生成（文案需演员名/目标名，id 按 actor 区分）
    }
  }
  return out;
}

/** 通知条目并入工作集（同 ID 复用：先摘后附，后来者居上；返回新数组）。 */
export function appendNotices(
  entries: readonly WorkingSetEntry[],
  notices: readonly WorkingSetNoticeEntry[],
): WorkingSetEntry[] {
  if (notices.length === 0) return [...entries];
  const ids = new Set(notices.map((n) => n.id));
  return [...entries.filter((e) => !isNoticeEntry(e) || !ids.has(e.id)), ...notices];
}

/**
 * 言行条目 TAG 挂载派生（焊死映射；渲染时按当前真相现算，不落条目）：
 * 默认 = 发言 {aud@1, vis@1} / 行为 {vis@1}；可见域缺省或 B 追加地点@2；
 * 字段 A 且持频道追加 频道@2 + channel_methods 三级组（无频道时按 B）。
 * extraMounts = 世界性安插预留入口（结构就位，现无世界包内容）。
 */
export function speechEntryTagsOf(
  entry: WorkingSetSpeechEntry,
  actor: { channel: number | null; channel_methods: readonly string[]; location: { name: string } },
  extraMounts?: readonly TagMountRef[],
): TagMountRef[] {
  const speech = entry.decision?.dialogue !== undefined || (entry.decision === undefined && entry.input !== undefined);
  const tags: TagMountRef[] = speech
    ? [
        { name: "aud", level: 1 },
        { name: "vis", level: 1 },
      ]
    : [{ name: "vis", level: 1 }];
  const visibility = entry.decision?.visibility;
  if (visibility === "A" && actor.channel !== null) {
    tags.push({ name: String(actor.channel), level: 2 });
    for (const method of TOOL_METHODS) {
      if (actor.channel_methods.includes(method)) tags.push({ name: method, level: 3 });
    }
  } else {
    tags.push({ name: actor.location.name, level: 2 });
  }
  return extraMounts === undefined ? tags : [...tags, ...extraMounts];
}

/** 通知条目机械文案（系统通知；@CID 原文，身份替换走组装后处理同一出口）。 */
export function renderNoticeText(notice: WorkingSetNotice): string {
  switch (notice.type) {
    case "gm_request":
      return `【系统通知】@${notice.actor} 请求 GM 裁决`;
    case "leave":
      return `【系统通知】@${notice.actor} 离开了当前场景`;
    case "recall":
      return `【系统通知】@${notice.actor} 召回了 ${notice.targets.map((t) => `@${t}`).join("、")}`;
    case "contact":
      return `【系统通知】@${notice.actor} 通过「${notice.tool}」联系 ${notice.targets.map((t) => `@${t}`).join("、")}`;
    case "action":
      return `【行动】${notice.text ?? notice.actionName ?? ""}`;
  }
}

/** 单条目的场景行（renderScene 的逐条目因子；投影层逐条目扁平文本同形复用）。指令条目不进场景文本。 */
export function renderEntryLines(
  entry: WorkingSetEntry,
  viewerCid?: string,
  remoteCids?: ReadonlySet<string>,
): string[] {
  if (isDirectiveEntry(entry)) return [];
  if (isNoticeEntry(entry)) return [renderNoticeText(entry.notice)];
  const lines: string[] = [`##@${entry.cid}${remoteCids?.has(entry.cid) === true ? "（远程）" : ""}`];
  if (entry.input !== undefined) lines.push(`  言行：${entry.input}`);
  if (entry.decision !== undefined) {
    if (entry.decision.action !== undefined) lines.push(`  行动：${entry.decision.action}`);
    // 私域字段：视角过滤——他人条目对角色观察者只暴露可观测的行动与发言
    if (viewerCid === undefined || entry.cid === viewerCid) {
      lines.push(`  内心：${entry.decision.inner}`);
    }
    if (entry.decision.dialogue !== undefined) lines.push(`  发言：${entry.decision.dialogue}`);
  }
  return lines;
}

export function renderScene(
  entries: readonly WorkingSetEntry[],
  viewerCid?: string,
  /** 远程成员（位置 ≠ 组位置）：标题行加注入标注 */
  remoteCids?: ReadonlySet<string>,
): string {
  return entries.flatMap((entry) => renderEntryLines(entry, viewerCid, remoteCids)).join("\n");
}

/** 正文取材（台词+内心）：通知条目与指令条目不是叙事素材，跳过。 */
export function renderSpeech(entries: readonly WorkingSetEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    if (isNoticeEntry(entry) || isDirectiveEntry(entry)) continue;
    lines.push(`##@${entry.cid}`);
    if (entry.input !== undefined) lines.push(`  言行：${entry.input}`);
    if (entry.decision !== undefined) {
      if (entry.decision.dialogue !== undefined) lines.push(`  发言：${entry.decision.dialogue}`);
      lines.push(`  内心：${entry.decision.inner}`);
    }
  }
  return lines.join("\n");
}
