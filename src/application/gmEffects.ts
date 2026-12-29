/**
 * 统一效果规划器——GM 裁决。
 *
 * GM 正常裁决与 GM 编辑统一进入 planGmAdjudication；agent 通知段（GM 全文观察 +
 * 各角色按 TAG 过滤的感知通知）不在此——留在 session 内核，commit 成功后执行（两段式）。
 *
 * 真相段：deltas 落库 + durations（时长 → 到期时刻 timer 变量）/location 应用 + 周期计数/
 * 触发复位 + 结算成员 acted 清零 + reconcileGroups 回写 group 与先攻补投 + 频道清理
 * pass + 事件逐条 commit（ID 经注入分配器，调用方只在 commit 成功后推进水位）+
 * 无 timer 校验 + **工作集/指令/突发/邀请生命期清算**：
 * - 激活全部 contact 待答邀请（armed 置 true）；
 * - 总是清空 world.directives.god；若 world.incident.target_cids 与 roundCids 有交集，清空 world.incident；
 * - narrativity = skip 时同步清空 world.directives.writing 与全部角色的 workingset；否则保留给后续正文步消费。
 *
 * 规划器只变异传入的 draft（或 live）视图并返回常规 VarChange[] 与本步提交的事件，
 * 永不持久化；提交由调用方负责。
 */
import type { DicePort } from "../ports.js";
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { parseSys } from "../truth/sysStore.js";
import { applyVarDeltas, varWriteDepsOf } from "../truth/varWrite.js";
import { spanToMinutes, type AdjudicationPackage, type Event } from "../types.js";
import { executeGmActionCall } from "./actionEffects.js";
import { applyGmTravels } from "./mapTravelEffects.js";
import { cleanupChannels, playableCharacters, reconcileDeadCharacters, rederiveGroups, setAppearance } from "./scheduleEffects.js";
import { settleTurnStatuses } from "./statusEffects.js";
import { evaluateTriggers, type UiEventItem } from "./triggerEffects.js";

export interface GmAdjudicationContext {
  /** 本步 seq（事件落账用）。 */
  seq: number;
  pkg: AdjudicationPackage;
  /** 本轮行动者（工作集去重；事件 tags 缺省 = 全员可见）。 */
  roundCids: string[];
  /** 事件 ID 分配器（draft 安全：只在调用方局部计数器上推进）。 */
  allocateEventId: () => string;
  rollDice: DicePort;
}

export interface GmStepEffects {
  /** StepChanges.effects 段（setup 段由调度落账产生，见 scheduleEffects.applyScheduleSetup）。 */
  changes: VarChange[];
  /** 本步提交的事件（供 commit 后的 agent 通知段使用）。 */
  committed: Event[];
  /** 本轮提交产生的触发器前端事件（随提交挂到 Transition.changed.uiEvents）。 */
  uiEvents?: UiEventItem[];
  /** 经 travels 覆盖 timer 后的实际分钟偏移（仅在 travels 覆盖了任意成员时存在）。 */
  effectiveDurations?: { cid: string; minutes: number }[];
}

export function planGmAdjudication(draft: TruthStores, ctx: GmAdjudicationContext): GmStepEffects {
  const { seq, pkg, roundCids } = ctx;
  const known = draft.characters.all();
  const parsedSys = parseSys(draft.sys.saveData());
  const writeDeps = varWriteDepsOf(parsedSys, new Set(Object.keys(known)));
  const changes = applyVarDeltas(
    draft,
    pkg.deltas,
    writeDeps,
  );
  // GM 裁决包直接调用的确定性动作：在 deltas 落账之后、死亡清理之前逐条结算
  //（不消耗角色行动槽、不触发 GM 递归）；其余管线与选择器校验照常执行。
  for (const call of pkg.actions ?? []) {
    changes.push(...executeGmActionCall(draft, call, writeDeps, ctx.rollDice).changes);
  }
  // 死亡进入确定性清理（先于 durations/rederiveGroups，保证死者不重获 timer 或并入活人组）
  changes.push(...reconcileDeadCharacters(draft));
  // durations：时长 → 到期时刻（timer = 世界时钟 + spanToMinutes(span)，契约保证非 0；
  // 折算口径 = 档内时间单位表，异世界历法 GM 的 span 与解析期零时长判定同源）
  for (const t of pkg.durations) {
    if (!(t.cid in known)) {
      console.warn(`GM 裁决包 durations 指向未知角色 ${t.cid}，已跳过`);
      continue;
    }
    if (draft.characters.get(t.cid).alive === false) continue;
    changes.push(
      ...draft.characters.setVars(t.cid, {
        timer: draft.world.clock + spanToMinutes(t.span, parsedSys.template.timeUnits),
      }),
    );
  }
  // 旅途状态清算与执行：未在本次 travels 中继续移动的本轮角色清空残留 travel；
  // 再应用 pkg.travels（覆盖到达 timer 与移动途中位置），随后由 rederiveGroups 重派生分组。
  const travelCidSet = new Set<string>();
  for (const item of pkg.travels ?? []) {
    for (const cid of item.cids) travelCidSet.add(cid);
  }
  const clearedCandidates = new Set([...roundCids, ...pkg.durations.map((d) => d.cid)]);
  for (const cid of clearedCandidates) {
    if (!(cid in known) || travelCidSet.has(cid)) continue;
    if (draft.characters.get(cid).travel !== null) {
      changes.push(...draft.characters.setVars(cid, { travel: null }));
    }
  }
  let effectiveDurations: { cid: string; minutes: number }[] | undefined;
  if (pkg.travels !== undefined && pkg.travels.length > 0) {
    const travelRes = applyGmTravels(draft, parsedSys, pkg.travels, ctx.rollDice);
    changes.push(...travelRes.changes);
    if (travelRes.overriddenTimers.size > 0) {
      effectiveDurations = pkg.durations.map((d) => {
        const overridden = travelRes.overriddenTimers.get(d.cid);
        const minutes =
          overridden !== undefined
            ? Math.max(0, overridden - draft.world.clock)
            : spanToMinutes(d.span, parsedSys.template.timeUnits);
        return { cid: d.cid, minutes };
      });
    }
  }
  // 地点经普通 deltas 写入（characters.{cid}.location 整体替换），分组由程序派生
  // 任何 GM 激活后：周期计数 X 清零 + 立即触发标记复位
  changes.push(
    draft.sys.writeRaw("cycles_since_gm", 0),
    draft.sys.writeRaw("gm_trigger", false),
  );
  // 本轮被结算的成员转入后台：acted 清零（先攻值不重投，回前台时行动状态已重置）+ 在场位复位；
  // 动作计次与 acted 同点复位（值未变不产生额外 VarChange）
  for (const t of pkg.durations) {
    if (t.cid in known) {
      if (draft.characters.get(t.cid).alive === false) continue;
      const actionUsed = draft.characters.all()[t.cid]?.action_used === true;
      changes.push(
        ...draft.characters.setVars(t.cid, {
          acted: false,
          ...(actionUsed ? { action_used: false } : {}),
        }),
      );
    }
    changes.push(...setAppearance(draft, t.cid, false));
  }
  // 回合制持续状态结算（对本轮参与结算的存活角色，在死亡初清之后、组重派生之前）
  const turnActorCids = [...new Set([...roundCids, ...pkg.durations.map((d) => d.cid)])]
    .filter((cid) => cid in known && draft.characters.get(cid).alive !== false)
    .sort();
  if (turnActorCids.length > 0) {
    changes.push(...settleTurnStatuses(draft, turnActorCids, ctx.rollDice).changes);
  }
  // 组派生 + 先攻补投（location/timer 是分组判据；组 id 保稳，缺投者单独补投）
  changes.push(...rederiveGroups(draft, ctx.rollDice));
  // 频道清理 pass：全部持有者同地 → 全清 + 非组位置持有者按 leave 处理
  changes.push(...cleanupChannels(draft));
  // 事件逐条 commit（事件数 = GM 计划的新组划分；元素 = 全字段末端外壳——
  // GM text → content.value、tags → content.tags（空数组程序补全本轮行动者 cid 类 TAG 一级），
  // t/kind/location 等字段的 tags 留空（挂哪些字段是 GM 输出契约的事，结构先立）
  const committed: Event[] = [];
  for (const ev of pkg.events) {
    const shell = <T extends string | number>(value: T): { value: T; tags: { name: string; level: number }[] } => ({
      value,
      tags: [],
    });
    const event: Event = {
      id: shell(ctx.allocateEventId()),
      t: shell(draft.world.clock),
      seq: shell(seq),
      kind: shell("world" as const),
      ...(ev.location !== undefined ? { location: shell(ev.location) } : {}),
      content: {
        value: ev.text,
        tags: ev.tags.length > 0 ? ev.tags : roundCids.map((cid) => ({ name: cid, level: 1 })),
      },
    };
    draft.events.append(event);
    committed.push(event);
  }
  // 校验：组内角色无 timer → 警告（防 GM 漏设沉底）；group=0 + timer=null 是合法离场态
  //（leave 标记 / 频道清理 pass 的产出，等待下一次 GM 结算），不报
  for (const [cid, s] of Object.entries(playableCharacters(draft))) {
    if (s.timer === null && s.group !== 0) {
      console.warn(`GM 裁决后 ${cid} 无计时器（durations 须覆盖本轮全部行动者）`);
    }
  }
  // 激活全体待激活的 contact 邀请（wake 邀请创建时已 armed，此处仅推进 armed=false 的 contact）
  for (const [cid, state] of Object.entries(draft.characters.all())) {
    const pending = state.pending_invitation;
    if (pending !== null && pending.kind === "contact" && !pending.armed) {
      changes.push(
        ...draft.characters.setVars(cid, {
          pending_invitation: { ...pending, armed: true },
        }),
      );
    }
  }
  // 清算指令、突发与（skip 时）角色工作集（全部走标准 VarChange）
  changes.push(...draft.world.clearDirectives(["god"]));
  if (draft.world.incident.target_cids.some((cid) => roundCids.includes(cid))) {
    changes.push(...draft.world.clearIncident());
  }
  if (pkg.narrativity === "skip") {
    changes.push(...draft.world.clearDirectives(["writing"]));
    for (const cid of Object.keys(known)) {
      changes.push(...draft.characters.clearWorkingSet(cid));
    }
  }
  // 通用触发器：在 GM 裁决全部效应落定后求值（边沿检测 + while_true 生命周期 + 级联收敛）
  const triggered = evaluateTriggers(draft, { rollDice: ctx.rollDice });
  changes.push(...triggered.changes);
  return {
    changes,
    committed,
    ...(triggered.uiEvents.length === 0 ? {} : { uiEvents: triggered.uiEvents }),
    ...(effectiveDurations !== undefined ? { effectiveDurations } : {}),
  };
}
