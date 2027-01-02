/**
 * 内容源投影层（收编原 activation 上下文构建器）：
 * 三个无状态 activation 的全部注入内容在这里从**最新真相 + 派生投影现算**——
 * 每次渲染读 live stores 的只读数据（恒冻结保证不被误写），无任何跨调用缓存：
 * - cast 每次现建（动态改名/增角色后下一次渲染直接读到最新）；
 * - lore 逐次从 loreStore 档内副本读取（运行期可编辑，必须读到最新）。
 *
 * 投影 = RenderHost 实现（引擎只感知该接口）：占位符定义读者无关，取数范围由本层按
 * 读者供给，同一 source 跨对象复用。落盘四根（events/lores/characters/world）全量供给
 * （仅两处取数范围截取：prose 读者的事件滑窗 = 供给窗口截取，不是过滤；prose 读者的
 * lores = 本轮参与者触发集，保正文 lore 触发制语义），TAG 过滤统一收进引擎逐末端求值。
 * TAG 过滤上下文（四根同一读者口径）：角色读者有效 TAG 集 = 落盘 has_tag 池纯名集
 * （从动公式已并入 cid、多级坐标区域链、地点名、频道编号与 channel_methods），
 * 开放类别实例 = cid/channel/location 三类
 *（location = 各角色 location.coords[*].regions ∪ 地点名；命中归一化为类别记号）；
 * GM/正文 = 持系统全知（恒穿透任意 DNF 链条）。characters 根全量遍历（一切读者同一取数范围；
 * 每角色 = 单棵实例树），world/characters 两根供给前做 vars-tags 附加层的读取期合并
 * （cid 类按属主分发、不物化进实例值；自顶向下合并 tags、剥离 detags 并应用 extend_tags），
 * 对 appearance=false 角色的非 workingset 末端虚拟对全部既有链并入 fappear（不落盘、
 * 不污染 TAG 池），对同非零组同先攻值他人的 workingset[] 在角色读视图中剥离言行末端。
 * 身份替换 = 组装后处理统一出口（renderIdentity：角色 =
 * renderForReader/renderRefsForReader；GM = refs 渲染、事件保持 @ID 原文；正文 =
 * renderForGm 演员表渲染、refs 保持原文）；events 根 string 末端由引擎过 cid 模式。
 *
 * 旧 run 在途 activation 完成结果的丢弃（消息身份 runId/activationId/epoch）
 * 不在本文件范围，由 SessionCoordinator 会话隔离负责（见 sessionCoordinator.ts 注释）。
 */
import type { AssembledSource } from "../compile/placeholders.js";
import type {
  IdentityMode,
  RenderHost,
  ReaderRef,
  SourceEntry,
  VarsView,
} from "../compile/render.js";
import type { IncidentHit } from "../scheduler/incident.js";
import {
  BONUS_TAG,
  FAPPEAR_TAG,
  SYSTEM_OMNISCIENT_TAG,
  TAG_CATEGORIES,
  UPGRADE_TAG,
  type TagCategory,
} from "../tags/registry.js";
import { evaluateTagFilter, extendAllChains, type ReaderScope } from "../tags/evaluate.js";
import type { CharacterState } from "../truth/charactersStore.js";

import {
  buildCastLines,
  renderForGm,
  renderForReader,
  renderRefsForGm,
  renderRefsForReader,
  type CastMember,
} from "../truth/identity.js";

import type { TruthStores } from "../truth/stores.js";
import { parseSys, type ParsedSys } from "../truth/sysStore.js";
import { minutesToText, type AdjudicationPackage, type InvitationMode, type TimeUnitsConfig } from "../types.js";
import { OUTPUT_CHANNEL_IDS, OUTPUT_CHANNEL_LABELS } from "../vars/abilities.js";
import { characterEvalScope } from "../vars/systemChar.js";
import { resolveAttachLayers } from "../vars/template.js";
import { isShellInstance, isTerminalInstance, mergeAttachMounts, readTerminal } from "../vars/tree.js";
import {
  lastProse,
  participantTags,
  proseWindow,
  proseWindowFor,
  proseWindowForRound,
} from "./historyProjection.js";
import { buildActorInjectionProjection, type ActorInjectionProjection } from "./actorProjection.js";
import { renderMapContextEntries } from "./mapProjection.js";
import { buildCharacterVisibleContext, sliceVisibleContext } from "./statusbarProjection.js";

/** 投影输入（truth 之外的全部逐次渲染变量；四 Context 接口重叠字段归并为单一接口）。 */
export interface ProjectionInput {
  truth: TruthStores;
  proseWindowTurns: number;
  /** 邀请应答激活的待答邀请（incoming_contact/incoming_wake 注入；character 读者；常规激活省略） */
  invitation?:
    | { kind?: "contact" | "wake"; inviter: string; tool: string; mode?: InvitationMode }
    | undefined;
  /** 本轮行动者 → 行动时所在组（GM 读者 prose_window 连续场景滑窗过滤输入） */
  roundScenes?: Record<string, number> | undefined;
  /** 良恶/程度判定（机械渲染；现投现算，由 session 内核注入；GM 读者） */
  fortune?: string | undefined;
  /** 突发命中结果（incident_target 目标组渲染输入；突发 GM） */
  hit?: IncidentHit | undefined;
  /** 本轮 GM 裁决包（gm_event 注入 = events + narrativity；prose 读者） */
  adjudication?: AdjudicationPackage | undefined;
  /** 本轮参与者 cid（prose 读者 lores 根供给截取 = 参与者触发集输入） */
  participantCids?: string[] | undefined;
}

/** 演员表现建：唯一真相 = characters 档内副本的 name（C0 与 NPC 同规），按 CID 排序（确定性）。
 *  不维护任何长期 cast 状态——改名/增角色后下一次渲染直接反映。 */
export function buildCast(truth: TruthStores): CastMember[] {
  return Object.entries(truth.characters.all())
    .map(([cid, state]) => ({ cid, name: state.name }))
    .sort((a, b) => a.cid.localeCompare(b.cid));
}

/** 突发 GM 的目标组机械渲染（成员/地点/level/剩余休眠时长/错位度）；时间文案按档内时间单位表折算。 */
function renderIncidentTarget(truth: TruthStores, hit: IncidentHit, units?: Partial<TimeUnitsConfig>): string {
  const members = hit.group.cids
    .map((cid) => {
      const state = truth.characters.get(cid);
      return `- @${cid}（${state.name}，level ${state.level.current}）`;
    })
    .join("\n");
  const location =
    hit.group.locationLevel !== undefined
      ? `地点：${hit.group.locationName}（level ${hit.group.locationLevel}）`
      : `地点：${hit.group.locationName}`;
  return [
    `${location}；错位度 D=${hit.D.toFixed(1)}；已休眠 ${minutesToText(hit.group.remainingMinutes, units)}`,
    `成员：`,
    members,
  ].join("\n");
}

/** 扁平条目构造（无属主、不身份替换的缺省形态）。 */
function e(content: string, extra?: { owner?: string; identity?: IdentityMode }): SourceEntry {
  return { content, ...(extra?.owner !== undefined ? { owner: extra.owner } : {}), ...(extra?.identity !== undefined ? { identity: extra.identity } : {}) };
}

/**
 * 后台角色变量树的虚拟挂载变换（不落盘、不污染 TAG 池）：
 * appearance=false 角色的非 workingset 末端对全部既有渠道链并入 fappear（空集合化为
 * [[fappear]]）——系统全知恒见，普通读者须持 fappear 纯名方可放行。
 * 顶层 workingset 跳过挂载（由各末端自身 TAG 控制可见性）。
 * 调用方对属主 = 读者的子树跳过本变换（自豁免）。
 */
function withBackgroundMount(node: unknown, skipWorkingset = false): unknown {
  // 外壳判定看键集：initiative 等系统容器带 value 子键，不能只凭 value 键判定
  if (isShellInstance(node)) {
    return {
      ...node,
      tags: extendAllChains(node.tags, FAPPEAR_TAG),
    };
  }
  if (Array.isArray(node)) return node.map((item) => withBackgroundMount(item, false));
  if (typeof node === "object" && node !== null) {
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        skipWorkingset && key === "workingset" ? value : withBackgroundMount(value, false),
      ]),
    );
  }
  return node;
}

const SPEECH_WORKINGS_KEYS: ReadonlySet<string> = new Set(["dialogue", "action", "inner"]);

/** 判断某角色的 workingset 是否应对当前角色读者做同值批读视图隔离。 */
function shouldIsolateWorkingset(
  selfState: CharacterState,
  otherCid: string,
  otherState: CharacterState,
): boolean {
  if (otherCid === selfState.cid) return false;
  // 未结算离场者：条目在原组时产生，对原组成员保留可见
  if (otherState.group === 0 && otherState.timer === null) return false;
  const selfInit = selfState.initiative;
  const otherInit = otherState.initiative;
  if (selfInit === null || otherInit === null) return false;
  if (selfInit.group === null || selfInit.group === 0 || selfInit.value === null) return false;
  return otherInit.group === selfInit.group && otherInit.value === selfInit.value;
}

/** 读视图级同值批隔离：剥离他人 workingset[] 中言行末端，保留无先攻批次的通知末端；仅剩 seq 的条目过滤掉。 */
function isolateWorkingsetView(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  const out: unknown[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item as Record<string, unknown>)) {
      if (SPEECH_WORKINGS_KEYS.has(key)) continue;
      filtered[key] = value;
    }
    const remainingKeys = Object.keys(filtered).filter((key) => key !== "seq");
    if (remainingKeys.length === 0) continue;
    out.push(filtered);
  }
  return out;
}

/**
 * 进度门控挂载（不落盘）：在系统末端对全部既有渠道链并入对应系统 TAG（空集合化为
 * [[tag]]）。池内是否持有该 TAG 由 has_tag 池 union 的 sys 项按条件决定
 * （有未处理等级 / 有可分配点数）；持有 = 该末端放行，不持有 = 判 fail——
 * 升级语法段与余额播报段据此各自门控。
 */
/**
 * 进度门控挂载的写前副本：实例树是真相（commit 后恒冻结），门控挂载只改读取期视图。
 * 只复制被 mountProgressGate 触及的顶层末端与 level 容器（浅拷贝到 needed 深度）。
 */
function progressGateView(tree: Record<string, unknown>): Record<string, unknown> {
  const copyShell = (node: unknown): unknown =>
    isShellInstance(node)
      ? {
          ...node,
          tags: node.tags.map((chain) => [...chain]),
          ...(node.detags !== undefined ? { detags: [...node.detags] } : {}),
          ...(node.extend_tags !== undefined
            ? { extend_tags: node.extend_tags.map((rule) => ({ when: [...rule.when], add: [...rule.add] })) }
            : {}),
        }
      : node;
  const out: Record<string, unknown> = { ...tree };
  out["bonus"] = copyShell(out["bonus"]);
  const level = out["level"];
  if (Array.isArray(level) || typeof level !== "object" || level === null) {
    out["level"] = copyShell(level);
  } else {
    const next: Record<string, unknown> = { ...(level as Record<string, unknown>) };
    for (const [key, value] of Object.entries(next)) next[key] = copyShell(value);
    out["level"] = next;
  }
  return out;
}

function mountProgressGate(
  node: Record<string, unknown>,
  key: string,
  tag: string,
): void {
  const terminal = node[key];
  if (!isTerminalInstance(terminal)) return;
  node[key] = {
    ...terminal,
    value: terminal.value,
    tags: extendAllChains(terminal.tags, tag),
  };
}

/**
 * 内容源投影（RenderHost 实现）：reader 限定取数范围，input/statics 逐次渲染现算。
 * 方法均为纯读取组装（不写真相、不做 IO）。
 */
class Projection implements RenderHost {
  readonly readerLabel: string;
  /** cast 懒缓存（一次渲染内复用；不跨渲染持有） */
  private castCache: CastMember[] | null = null;
  /** sys 根严格解析懒缓存（四根视图与过滤上下文共用） */
  private sysCache: ParsedSys | null = null;
  /** 角色读者的统一注入投影懒缓存（一次渲染内复用；与玩家下行/HTTP 视图同一份判定） */
  private actorCache: ActorInjectionProjection | null = null;
  constructor(
    readonly reader: ReaderRef,
    private readonly input: ProjectionInput,
  ) {
    this.readerLabel =
      reader.kind === "character" ? input.truth.characters.get(reader.cid).name : reader.kind === "gm" ? "GM" : "正文";
  }

  private get truth(): TruthStores {
    return this.input.truth;
  }

  private self(): CharacterState {
    if (this.reader.kind !== "character") throw new Error("非角色读者无自身状态");
    return this.truth.characters.get(this.reader.cid);
  }

  private cast(): CastMember[] {
    this.castCache ??= buildCast(this.truth);
    return this.castCache;
  }

  private sys(): ParsedSys {
    this.sysCache ??= parseSys(this.truth.sys.saveData());
    return this.sysCache;
  }

  /** 角色读者的统一注入投影（懒计算一次；非角色读者无此面）。 */
  private actor(): ActorInjectionProjection {
    if (this.reader.kind !== "character") throw new Error("非角色读者无角色注入投影");
    this.actorCache ??= buildActorInjectionProjection(
      this.truth,
      this.sys(),
      this.reader.cid,
      this.input.invitation ?? null,
    );
    return this.actorCache;
  }

  /** 全体角色（cid 排序，确定性渲染序）。 */
  private sortedStates(): [string, CharacterState][] {
    return Object.entries(this.truth.characters.all()).sort(([a], [b]) => a.localeCompare(b));
  }

  /** 开放类别实例集（cid = 现存角色 / channel = 活跃频道编号 / location = 各角色坐标区域链 ∪ 地点名；懒缓存）。 */
  private instancesCache: Partial<Record<TagCategory, ReadonlySet<string>>> | null = null;
  private categoryInstances(): Partial<Record<TagCategory, ReadonlySet<string>>> {
    if (this.instancesCache === null) {
      const all = Object.values(this.truth.characters.all());
      const locations = new Set<string>();
      for (const state of all) {
        for (const entry of state.location.coords ?? []) {
          for (const region of entry.regions) {
            if (region.trim() !== "") locations.add(region);
          }
        }
        locations.add(state.location.name);
      }
      this.instancesCache = {
        cid: new Set(Object.keys(this.truth.characters.all())),
        channel: new Set(all.flatMap((s) => (s.channel === null ? [] : [String(s.channel)]))),
        location: locations,
      };
    }
    return this.instancesCache;
  }

  /**
   * 角色读者的 TAG 过滤上下文（事件/lore/vars 同一口径）：
   * 有效 TAG 集 = 对象侧有效池（has_tag；自身 cid、多级坐标区域链、地点名、频道号与
   * channel_methods 均经 union sys 项从动入池）；
   * 开放类别实例集 = cid/channel/location 三类（命中归一化为类别记号）。
   */
  private characterScope(cid: string): ReaderScope {
    const tags = new Set(this.truth.characters.tagNames(cid));
    return {
      tags,
      categoryInstances: this.categoryInstances(),
    };
  }

  /** GM/正文读者的过滤上下文：持系统全知（恒穿透任意 DNF 链条）。 */
  private omniscientScope(): ReaderScope {
    return { tags: new Set([SYSTEM_OMNISCIENT_TAG]) };
  }

  /** 组装源取数：同一 source 按读者限定取数范围（定义读者无关，取数读者有关）。 */
  entries(source: AssembledSource): SourceEntry[] {
    const { truth, input } = this;
    const reader = this.reader;
    switch (source) {
      case "prose_window": {
        const archive = truth.archive.readAll();
        if (reader.kind === "character") {
          return proseWindowFor(archive, reader.cid, this.self().group, input.proseWindowTurns).map((block) =>
            e(block, { identity: "refs" }),
          );
        }
        if (reader.kind === "gm") {
          return proseWindowForRound(archive, input.roundScenes ?? {}, input.proseWindowTurns).map((block) =>
            e(block, { identity: "refs" }),
          );
        }
        // 正文读者 = 全量连续文风输入（refs 指称保持原文）
        return proseWindow(archive, input.proseWindowTurns).map((block) => e(block));
      }
      case "last_prose":
        return [e(lastProse(truth.archive.readAll()))];
      case "cast": {
        const selfCid = reader.kind === "character" ? reader.cid : undefined;
        return this.cast().map((member) => e(buildCastLines([member], selfCid)[0]!, { owner: member.cid }));
      }
      case "contacts": {
        // 频道持有者防重入（已在通话中不可被重复邀请）；角色侧整体闸：自身持频道或待答邀请 = 名单不可见
        if (reader.kind === "prose") return [];
        if (reader.kind === "character") {
          return this.actor().contact.reachableCids.map((candidate) =>
            e(`- @${candidate.cid}`, { owner: candidate.cid }),
          );
        }
        return this.sortedStates()
          .filter(([, state]) => state.alive !== false && state.channel === null && (state.timer === null || state.timer > truth.world.clock))
          .map(([cid, state]) => e(`- @${cid}（${state.name}）：${state.location.name}`, { owner: cid }));
      }
      case "channel_actions": {
        if (reader.kind !== "character") return [];
        const channel = this.actor().channel;
        if (channel.channel === null) return [];
        const role = channel.role === "principal" ? "principal（发起者）" : "guest（参与者）";
        return [
          e(
            `你正处在远程通话中（频道 ${channel.channel}，身份 ${role}）。通话中可输出 {"type":"leave"} 标记挂断/退出远程通话；principal 挂断会解散整个频道。`,
            { owner: reader.cid },
          ),
        ];
      }
      case "incoming_contact": {
        if (reader.kind !== "character") return [];
        const pending = this.actor().confirm.pending;
        if (pending === null || pending.kind === "wake") return [];
        const modeNote =
          pending.mode === "public"
            ? "，邀请者一侧同组同地同时钟的成员也可能一并加入通话"
            : "，只邀请你一人";
        return [
          e(
            `@${pending.inviter} 正在通过「${pending.tool}」联系你（对方以 ${pending.mode} 模式发起${modeNote}）。接受：输出 {"type":"confirm"} 标记（本轮输出即你的首轮回复；可选 "mode":"private"|"public" 决定你这一侧是否带本方同组成员——缺省 private，public 时可用 "publicCids" 指定、省略 = 全员）；拒绝：不立标记，在 dialogue 或 action 中说明理由`,
          ),
        ];
      }
      case "incoming_wake": {
        if (reader.kind !== "character") return [];
        const pending = this.actor().confirm.pending;
        if (pending === null || pending.kind !== "wake") return [];
        return [
          e(
            `@${pending.inviter} 想唤醒你。接受：输出 {"type":"confirm"} 标记进入对方组；拒绝：不立标记，保持原组与原 timer，在 dialogue 或 action 中说明理由`,
          ),
        ];
      }
      case "wake_candidates": {
        // 同地点、后台、无频道、不在你当前组的角色（wake 合法目标的唯一候选面）
        if (reader.kind !== "character") return [];
        return this.actor().wake.candidates.map((candidate) =>
          e(`- @${candidate.cid}（${candidate.name}）`, { owner: candidate.cid }),
        );
      }
      case "timers": {
        if (reader.kind !== "gm") return [];
        const clock = truth.world.clock;
        const units = this.sys().template.timeUnits;
        return this.sortedStates().map(([cid, state]) =>
          e(
            state.timer === null
              ? `- @${cid}：无计时器`
              : state.timer <= clock
                ? `- @${cid}：已到期（${state.acted ? "已行动" : "未行动"}）`
                : `- @${cid}：${minutesToText(state.timer - clock, units)}后到期`,
            { owner: cid },
          ),
        );
      }
      case "fortune":
        return reader.kind === "gm" ? [e(input.fortune ?? "")] : [];
      case "gm_event": {
        if (reader.kind !== "prose" || input.adjudication === undefined) return [];
        return [
          e(JSON.stringify({ events: input.adjudication.events, narrativity: input.adjudication.narrativity })),
        ];
      }
      case "incident_target":
        return reader.kind === "gm" && input.hit !== undefined
          ? [e(renderIncidentTarget(truth, input.hit, this.sys().template.timeUnits))]
          : [];
      case "group_members": {
        if (reader.kind !== "character") return [];
        const group = this.self().group;
        if (group === 0) return [];
        return this.sortedStates()
          .filter(([, state]) => state.group === group)
          .map(([cid, state]) =>
            e(`- @${cid} ${state.name}（${state.location.name}）${cid === reader.cid ? "（你）" : ""}`, { owner: cid }),
          );
      }
      case "long_term_memory":
        return reader.kind === "character" ? this.self().long_term_memory.map((item) => e(`- ${item}`)) : [];
      case "character_tools": {
        if (reader.kind !== "character") return [];
        return this.actor().contact.tools.map((tool) => {
          const methods = tool.methods.length === 0 ? "无" : tool.methods.join("/");
          const targets =
            tool.targets.length === 0
              ? "无可联系对象"
              : `可联系 ${tool.targets.map((candidate) => `@${candidate.cid}`).join("、")}`;
          return e(`${tool.name}：${methods}（${targets}）`, { owner: reader.cid });
        });
      }
      // 能力体系启用时输出持有能力与逐通道开放/禁用清单（禁用行带缺失能力）；
      // 未启用能力体系的旧世界包恒空，零注入污染
      case "available_outputs": {
        if (reader.kind !== "character") return [];
        const abilities = this.actor().abilities;
        if (!abilities.enabled) return [];
        const held = abilities.held.length === 0 ? "无" : abilities.held.join("、");
        const entries: SourceEntry[] = [e(`- 当前持有能力：${held}`, { owner: reader.cid })];
        for (const id of OUTPUT_CHANNEL_IDS) {
          const gate = abilities.channels[id];
          const label = `${OUTPUT_CHANNEL_LABELS[id]} ${id}`;
          if (gate.allowed) {
            entries.push(e(`- 可用：${label}`, { owner: reader.cid }));
            continue;
          }
          const missing =
            gate.missingAbilities.length === 0 ? "" : `（缺少 ${gate.missingAbilities.join("、")}）`;
          entries.push(e(`- 已禁用：${label}${missing}`, { owner: reader.cid }));
        }
        return entries;
      }
      // 可见动作的行动槽/目标开关与选择器候选摘要（玩家与 NPC 同源）
      case "action_options": {
        if (reader.kind !== "character") return [];
        const actions = this.actor().actions;
        if (actions.available.length === 0) return [];
        const lines: string[] = [];
        for (const definition of actions.available) {
          const requiresTarget = definition.requires_target !== false;
          const consumesSlot = definition.consumes_action_slot !== false;
          lines.push(
            `- [${definition.name}] ${definition.description}（需要目标：${requiresTarget ? "是" : "否"}；消耗行动槽：${consumesSlot ? "是" : "否"}）`,
          );
          const selectors = actions.selectorCandidates[definition.name];
          if (selectors !== undefined) {
            for (const [name, candidates] of Object.entries(selectors)) {
              const options =
                candidates.length === 0
                  ? "（无可选项）"
                  : candidates.map((candidate) => `${candidate.key}=${candidate.label}`).join("、");
              lines.push(`  - 选择器 ${name}：${options}`);
            }
          }
        }
        return [e(lines.join("\n"), { owner: reader.cid })];
      }
      case "map_context": {
        const scope =
          reader.kind === "character" ? this.characterScope(reader.cid) : this.omniscientScope();
        return renderMapContextEntries(truth, this.sys(), reader, scope);
      }
      case "pending_ui_events":
        {
          if (reader.kind !== "character" || input.invitation !== undefined) return [];
          const pending = truth.sys.pendingUiEvents.filter((item) => item.targetCid === reader.cid);
          if (pending.length === 0) return [];
          const counts = new Map<string, number>();
          for (const item of pending) {
            counts.set(item.event, (counts.get(item.event) ?? 0) + 1);
          }
          const parsed = this.sys();
          const visible = buildCharacterVisibleContext(truth, parsed, reader.cid);
          const entries: SourceEntry[] = [];
          for (const item of pending) {
            const registryEntry = parsed.uiEventsRegistry[item.event];
            const npc = registryEntry?.npc;
            if (registryEntry === undefined || npc === undefined) continue;
            const needId = (counts.get(item.event) ?? 0) > 1;
            const idSuffix = needId ? ` [pendingId: ${item.id}]` : "";
            const title = `### 界面事件：${item.event}${
              registryEntry.title !== undefined ? `（${registryEntry.title}）` : ""
            }${idSuffix}`;
            const lines: string[] = [title, npc.prompt];
            lines.push(`触发载荷：${JSON.stringify(item.payload)}`);
            if (npc.contextPaths !== undefined && npc.contextPaths.length > 0) {
              const slices = visible === null ? {} : sliceVisibleContext(visible, npc.contextPaths);
              lines.push(
                `可见上下文切片（严格遵循你的 TAG 读者视野，按 contextPaths 提取）：${JSON.stringify(slices)}`,
              );
            }
            if (npc.allowedPaths !== undefined && npc.allowedPaths.length > 0) {
              lines.push(`允许写入路径白名单：${npc.allowedPaths.join("、")}`);
            }
            if (npc.returnSyntax !== undefined) {
              if (typeof npc.returnSyntax === "string") {
                lines.push(`返回语法提示：${npc.returnSyntax}`);
              } else {
                if (npc.returnSyntax.description !== undefined) {
                  lines.push(`返回语法提示：${npc.returnSyntax.description}`);
                }
                if (npc.returnSyntax.example !== undefined) {
                  lines.push(`返回示例：${JSON.stringify(npc.returnSyntax.example)}`);
                }
              }
            }
            const idField = needId ? `,"pendingId":${JSON.stringify(item.id)}` : "";
            const eventField = `"event":${JSON.stringify(item.event)}`;
            lines.push(
              `你必须在本次 JSON 输出的 ui_event_responses 数组中对该事件作出明确回应（不得漏答）。提交：在数组中加入 {${eventField}${idField},"vars":{...}}（仅允许 self.* / world.* 路径）；放弃：在数组中加入 {${eventField}${idField},"dismiss":true}`,
            );
            entries.push(e(lines.join("\n"), { owner: reader.cid }));
          }
          return entries;
        }
    }
  }

  /**
   * 落盘四根视图：events/lores/characters/world 同构供给 + 统一 TAG 过滤上下文。
   * 取数范围按读者供给（过滤在引擎逐末端求值）：
   * - events：character/GM = 全量；prose = 正文滑窗截取（取数范围，不是过滤）；
   * - lores：character/GM = 全量；prose = 本轮参与者触发集（参与者有效 TAG 名并集按
   *   普通读者口径对 content.tags 求值——保正文 lore 触发制语义；enabled 是元数据不参与）；
   * - characters：全量遍历（一切读者同一取数范围），每角色 = 该角色的单棵实例树
   *   （框架字段与作者变量同树，末端 tags 即内容侧挂载）；对 appearance=false 角色的全部末端
   *   虚拟对既有链并入 fappear（见 withBackgroundMount）——系统全知恒见，
   *   普通读者须持 fappear 纯名方可见后台角色变量。
   *   自豁免：属主 = 读者的子树不挂载（自己的变量自己恒见——邀请应答时受邀者仍在后台，
   *   是后台读者的唯一场景）；
   * - world：整棵变量树（含 time 系统分支）。
   * world/characters 两根在供给前做 TAG 附加层读取期合并（resolveAttachLayers 按属主分发 +
   * mergeAttachMounts 自顶向下合并/剥离，不物化进实例值；events/lores 无附加通道）。
   * 角色读者上下文 = characterScope；GM/正文 = omniscientScope。
   */
  vars(): VarsView {
    const { truth, input } = this;
    const sys = this.sys();
    const selfState = this.reader.kind === "character" ? this.self() : null;
    const selfCid = selfState?.cid ?? null;
    // vars-tags {category} 条目合法性基准 = 固定开放类别集合
    const categories = new Set<string>(TAG_CATEGORIES);
    const worldAttach = resolveAttachLayers(sys.varsTags.world, sys.template.world, { categories });
    const worldTree = truth.world.world;
    const characters = Object.fromEntries(
      this.sortedStates().map(([cid, state]) => {
        const attach = resolveAttachLayers(sys.varsTags.character, sys.template.character, { categories, ownerCid: cid });
        const charTree = this.truth.characters.tree(cid);
        const tree = progressGateView(
          mergeAttachMounts(charTree, attach, "", sys.template.character, [], {
            ownerRoot: charTree,
            worldRoot: worldTree,
          }) as Record<string, unknown>,
        );
        // 两条独立门控：level.upgraded（升级入口/语法段）与 bonus（余额播报）
        mountProgressGate(tree, "bonus", BONUS_TAG);
        const level = tree["level"];
        if (typeof level === "object" && level !== null && !Array.isArray(level)) {
          mountProgressGate(level as Record<string, unknown>, "upgraded", UPGRADE_TAG);
        }
        if (selfState !== null && shouldIsolateWorkingset(selfState, cid, state)) {
          tree["workingset"] = isolateWorkingsetView(tree["workingset"]);
        }
        return [cid, state.appearance || cid === selfCid ? tree : withBackgroundMount(tree, true)];
      }),
    );
    const scope =
      this.reader.kind === "character" ? this.characterScope(this.reader.cid) : this.omniscientScope();
    const events =
      this.reader.kind === "prose" ? truth.events.readWindow(input.proseWindowTurns) : truth.events.readAll();
    const allBooks = truth.loreStore.books();
    let lores: Record<string, readonly unknown[]>;
    if (this.reader.kind === "prose") {
      const participantScope: ReaderScope = {
        tags: new Set(
          participantTags(
            (input.participantCids ?? []).map((cid) => [
              ...truth.characters.tagNames(cid),
              cid,
            ]),
          ),
        ),
        categoryInstances: this.categoryInstances(),
      };
      const filtered: Record<string, readonly unknown[]> = {};
      for (const [bookId, entries] of Object.entries(allBooks)) {
        filtered[bookId] = entries.filter(
          (entry) =>
            evaluateTagFilter({ content: null, tags: entry.content.tags }, participantScope).status ===
            "pass",
        );
      }
      lores = filtered;
    } else {
      lores = allBooks;
    }
    return {
      template: sys.template,
      world: mergeAttachMounts(worldTree, worldAttach, "", sys.template.world, [], {
        ownerRoot: worldTree,
        worldRoot: worldTree,
      }),
      characters,
      events,
      lores,
      filter: { scope },
    };
  }

  /**
   * 身份替换后处理（组装层统一出口）：
   * 角色 = @CID 按 relations 替换（cid 模式）/ 指称按 relations 过滤（refs 模式）；
   * GM = 事件保持 @ID 原文（cid 模式不动），指称渲染为 称呼（@CID）（refs 模式）；
   * 正文 = @CID 按演员表真名替换（cid 模式），指称保持原文（refs 模式——正文作者需见占位语法）。
   */
  renderIdentity(text: string, mode: IdentityMode): string {
    if (this.reader.kind === "character") {
      const relations = this.self().relations;
      return mode === "cid" ? renderForReader(text, this.reader.cid, relations) : renderRefsForReader(text, relations);
    }
    if (this.reader.kind === "gm") {
      return mode === "cid" ? text : renderRefsForGm(text);
    }
    return mode === "cid" ? renderForGm(text, this.cast()) : text;
  }
}

/**
 * 投影装配器：全部内容逐次渲染现算。
 * 每次激活经 for() 建一份 Projection（RenderHost），交给 activation 渲染当轮模板。
 */
export class ProjectionBuilder {
  /** 按读者建投影（纯读取组装，不写真相、不做 IO）。 */
  for(reader: ReaderRef, input: ProjectionInput): RenderHost {
    return new Projection(reader, input);
  }
}
