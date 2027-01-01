/**
 * 调度效应（application 层）：
 * 把 scheduler 派生语义翻成对 TruthStores 的常规 VarChange 写入——
 * 轮首 setup 落账（applyScheduleSetup）、组派生 + 先攻补投（rederiveGroups）、
 * 频道清理 pass（cleanupChannels），以及规划器共用的调度视图小工具。
 *
 * 只变异传入的 truth 视图（live 或 draft）并返回 VarChange[]；永不持久化。
 * session 内核（轮首步）与两个效果规划器（actorEffects/gmEffects）共用本模块。
 */
import { defaultDice, type DicePort } from "../ports.js";
import type { ScheduleSetup } from "../scheduler/derive.js";
import {
  groupLocationOf,
  reconcileGroups,
  rerollInitiative,
  sameLocation,
  type GroupableLocation,
  type SimChar,
} from "../scheduler/simulator.js";
import type { CharacterState, CharacterVarPatch } from "../truth/charactersStore.js";
import type { TruthStores } from "../truth/stores.js";
import type { VarChange } from "../truth/varChanges.js";
import { PLAYER_CID } from "../types.js";
import { isActorActionBlockedByStatus, nextStatusEventTimeOf } from "../vars/statusEffects.js";

export type TimeStatusSettler = (
  truth: TruthStores,
  clock: number,
  rollDice: DicePort,
) => { changes: VarChange[]; triggeredGm: boolean };

let registeredTimeStatusSettler: TimeStatusSettler | null = null;

/** 注册时钟推进后的定长状态结算回调（由 statusEffects 模块加载时注册，避免循环依赖）。 */
export function registerTimeStatusSettler(settler: TimeStatusSettler): void {
  registeredTimeStatusSettler = settler;
}

export type TravelAdvancer = (
  truth: TruthStores,
  clock: number,
  rollDice: DicePort,
) => { changes: VarChange[]; arrivedCids: string[] };

let registeredTravelAdvancer: TravelAdvancer | null = null;

/** 注册时钟推进后的旅途插值与抵达结算回调（由 mapTravelEffects 模块加载时注册，避免循环依赖）。 */
export function registerTravelAdvancer(advancer: TravelAdvancer): void {
  registeredTravelAdvancer = advancer;
}

/** 全部角色同构条目（characters.json 不再存 GM 伪角色）。 */
export function playableCharacters(truth: TruthStores): Record<string, CharacterState> {
  return { ...truth.characters.all() };
}

/** 玩家操控角色 cid（await_player 一律按 isPlayer 判定，不硬编码 C0；缺省回落 C0）。 */
export function playerCidOf(truth: TruthStores): string {
  for (const [cid, s] of Object.entries(playableCharacters(truth))) {
    if (s.isPlayer) return cid;
  }
  return PLAYER_CID;
}

/** 调度视图（SimChar）：timer 直传存储原值（未结算离开者 timer 本就是 null = 无计时器，永不弹出）。 */
export function simCharsOf(truth: TruthStores): Record<string, SimChar> {
  const worldRoot = truth.world.world;
  return Object.fromEntries(
    Object.entries(playableCharacters(truth)).map(([cid, s]) => {
      const tree = truth.characters.tree(cid);
      return [
        cid,
        {
          timer: s.timer,
          group: s.group,
          location: s.location,
          isPlayer: s.isPlayer,
          initiative: s.initiative,
          channel: s.channel,
          alive: s.alive,
          actionBlocked: isActorActionBlockedByStatus(tree, worldRoot),
          nextStatusEventAt: nextStatusEventTimeOf(tree, worldRoot),
        },
      ];
    }),
  );
}

/** 周期计数 X（sys 根程序计数键 cycles_since_gm）。 */
export function cycleCountOf(truth: TruthStores): number {
  return truth.sys.counters.cycles_since_gm;
}

/**
 * 一侧的 guest 合格集：同组（group=0 单人组无成员）、同地、无频道，排除给定 CID 后按 CID 排序。
 * sameTimer = true（缺省）时另要求 timer 与入参一致（contact 扩员要求同时钟）；
 * false 时忽略 timer（扩员候选面只按组/地/频道筛人，实际选取在结算时另行校验）。
 */
export function eligibleGuestCids(
  truth: TruthStores,
  group: number,
  location: GroupableLocation,
  timer: number | null | undefined,
  excluded: readonly string[],
  sameTimer = true,
): string[] {
  if (group === 0) return [];
  return Object.keys(truth.characters.all())
    .filter((other) => !excluded.includes(other))
    .filter((other) => {
      const state = truth.characters.get(other);
      return (
        state.alive !== false &&
        state.group === group &&
        sameLocation(state.location, location) &&
        (!sameTimer || state.timer === timer) &&
        state.channel === null
      );
    })
    .sort();
}

/**
 * 轮首步的调度落账：时钟跳转到弹出时刻 + 维护性变更（周期计数 X+1、后台/周期完成
 * acted + action_used 清零、前台组成员在场位置位）——产出 StepChanges.setup 段，回溯天然可逆。
 */
export function applyScheduleSetup(
  truth: TruthStores,
  setup: ScheduleSetup,
  rollDice: DicePort = defaultDice,
): VarChange[] {
  const changes: VarChange[] = [];
  const beforeClock = truth.world.clock;
  if (setup.due !== undefined) {
    const to = Math.max(setup.due, truth.world.clock); // 防御：时钟不倒退
    if (to > truth.world.clock) changes.push(...truth.world.setClock(to));
  }
  if (truth.world.clock > beforeClock && registeredTimeStatusSettler !== null) {
    changes.push(...registeredTimeStatusSettler(truth, truth.world.clock, rollDice).changes);
  }
  if (truth.world.clock > beforeClock && registeredTravelAdvancer !== null) {
    changes.push(...registeredTravelAdvancer(truth, truth.world.clock, rollDice).changes);
  }
  if (setup.cycleIncrement) {
    changes.push(truth.sys.writeRaw("cycles_since_gm", cycleCountOf(truth) + 1));
  }
  for (const cid of setup.actedClears) {
    changes.push(...truth.characters.setVars(cid, { acted: false }));
    // 动作计次与 acted 同点复位（值未变不产生额外 VarChange）
    if (truth.characters.get(cid).action_used) {
      changes.push(...truth.characters.setVars(cid, { action_used: false }));
    }
  }
  for (const cid of setup.foreground) changes.push(...setAppearance(truth, cid, true));
  return changes;
}

/**
 * 在场位置位唯一写口（setVars 程序写，随 changes 落账，回溯可逆）：
 * appearance = 角色是否在场（组弹出前台/入组 = true；结算进后台/离组 = false），
 * vars 源对不在场角色的全部末端虚拟挂载 fappear 19 级。未知角色/值已到位 = 空。
 */
export function setAppearance(truth: TruthStores, cid: string, value: boolean): VarChange[] {
  const state = truth.characters.all()[cid];
  if (state === undefined || state.appearance === value) return [];
  return truth.characters.setVars(cid, { appearance: value });
}

/**
 * 组派生 + 先攻补投回写（GM 步/开局共用）：reconcileGroups 保稳指派 group
 * （VarChange 通道），rerollInitiative 只为 initiative 为空或组编号不符的成员
 * 单独补投插入既有顺序（已存值对上即复用，不重投）——行动顺序由此派生还原。
 * 入组位置 ≠ 组位置的新成员先攻 -1。
 * 频道不在此清理：组 id 随 GM 结算 churn（拆散/重并）是常态，频道生命周期归
 * leave 标记（退组清除）/ 拒绝 / 同地清理 pass 管。
 * record=false 时丢弃 VarChange（仅开局初始分组用：seq 1 之前，回溯不越过）。
 */
export function rederiveGroups(truth: TruthStores, rollDice: DicePort, record = true): VarChange[] {
  const chars = playableCharacters(truth);
  const prev = Object.fromEntries(Object.entries(chars).map(([cid, s]) => [cid, s.group]));
  const { group } = reconcileGroups(chars, prev);
  const changes: VarChange[] = [];
  for (const cid of Object.keys(group)) {
    if (group[cid]! !== (prev[cid] ?? 0)) {
      changes.push(...truth.characters.setVars(cid, { group: group[cid]! }));
    }
  }
  const groups = new Map<number, string[]>();
  for (const [cid, g] of Object.entries(group)) {
    if (g === 0) continue;
    const bucket = groups.get(g);
    if (bucket === undefined) groups.set(g, [cid]);
    else bucket.push(cid);
  }
  for (const [id, cids] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const rolled = rerollInitiative(
      cids.map((c) => ({
        cid: c,
        reaction: truth.characters.get(c).reaction,
        initiative: truth.characters.get(c).initiative,
      })),
      id,
      rollDice,
    );
    if (rolled.length === 0) continue;
    for (const r of rolled) changes.push(...truth.characters.setVars(r.cid, { initiative: r.initiative }));
    // 入组位置 ≠ 组位置 → 先攻 -1（按补投后的原始值先定组位置）
    const gl = groupLocationOf(simCharsOf(truth), id);
    for (const r of rolled) {
      if (gl !== null && !sameLocation(truth.characters.get(r.cid).location, gl)) {
        changes.push(
          ...truth.characters.setVars(r.cid, {
            initiative: { value: r.initiative.value - 1, group: id },
          }),
        );
      }
    }
  }
  return record ? changes : [];
}

/**
 * 频道清理 pass（生命周期）：全部持有者 location 相同 → 频道变量全清（channel /
 * channel_role / channel_methods），仍非组位置的持有者组归 0 + timer 置 null
 * （待下一次 GM 结算）。
 */
export function cleanupChannels(truth: TruthStores): VarChange[] {
  const all = truth.characters.all();
  const holders = Object.keys(all).filter((cid) => all[cid]!.channel !== null).sort();
  if (holders.length === 0) return [];
  const baseLocation = all[holders[0]!]!.location;
  if (!holders.every((cid) => sameLocation(all[cid]!.location, baseLocation))) return [];
  const changes: VarChange[] = [];
  for (const cid of holders) {
    changes.push(...truth.characters.setVars(cid, { channel: null, channel_role: null, channel_methods: [] }));
  }
  const sim = simCharsOf(truth);
  for (const cid of holders) {
    const g = truth.characters.get(cid).group;
    if (g === 0) continue;
    const gl = groupLocationOf(sim, g);
    if (gl !== null && !sameLocation(truth.characters.get(cid).location, gl)) {
      changes.push(...truth.characters.setVars(cid, { group: 0, timer: null }));
      changes.push(...setAppearance(truth, cid, false));
    }
  }
  return changes;
}

/** 仅写入与当前不同的频道清零字段，幂等不产生多余 VarChange。 */
function clearChannelVars(truth: TruthStores, cid: string): VarChange[] {
  const s = truth.characters.get(cid);
  const patch: CharacterVarPatch = {};
  if (s.channel !== null) patch.channel = null;
  if (s.channel_role !== null) patch.channel_role = null;
  if (s.channel_methods.length > 0) patch.channel_methods = [];
  return Object.keys(patch).length === 0 ? [] : truth.characters.setVars(cid, patch);
}

/**
 * 死亡角色进入后的幂等确定性清理（全走标准 VarChange，复活/回溯可逆）：
 * 1. 频道清理（principal 死亡解散同频道全部成员；否则只清自身）；
 * 2. 调度与在场状态清零（timer/group/acted/action_used/pending_invitation/appearance）；
 * 3. 清理全体角色中由死者发起的待答邀请。
 * 保留尸体、物品、变量、历史事件与既有 workingset 真相，不删除角色。
 */
export function reconcileDeadCharacters(truth: TruthStores): VarChange[] {
  const cids = Object.keys(truth.characters.all()).sort();
  const changes: VarChange[] = [];
  for (const cid of cids) {
    const state = truth.characters.get(cid);
    if (state.unit_tier === "secondary" && state.unit_count <= 0 && state.alive !== false) {
      changes.push(...truth.characters.setVars(cid, { alive: false }));
    }
  }
  const deadCids = cids.filter((cid) => truth.characters.get(cid).alive === false);
  if (deadCids.length === 0) return changes;
  for (const cid of deadCids) {
    const state = truth.characters.get(cid);
    if (state.channel !== null) {
      if (state.channel_role === "principal") {
        const channelId = state.channel;
        const others = Object.keys(truth.characters.all())
          .filter((other) => other !== cid && truth.characters.all()[other]!.channel === channelId)
          .sort();
        for (const other of others) {
          changes.push(...clearChannelVars(truth, other));
        }
      }
      changes.push(...clearChannelVars(truth, cid));
    }
    const current = truth.characters.get(cid);
    const patch: CharacterVarPatch = {};
    if (current.timer !== null) patch.timer = null;
    if (current.group !== 0) patch.group = 0;
    if (current.acted !== false) patch.acted = false;
    if (current.action_used !== false) patch.action_used = false;
    if (current.pending_invitation !== null) patch.pending_invitation = null;
    if (Object.keys(patch).length > 0) {
      changes.push(...truth.characters.setVars(cid, patch));
    }
    changes.push(...setAppearance(truth, cid, false));
  }
  const deadSet = new Set(deadCids);
  for (const otherCid of cids) {
    const other = truth.characters.get(otherCid);
    if (other.pending_invitation !== null && deadSet.has(other.pending_invitation.inviter)) {
      changes.push(...truth.characters.setVars(otherCid, { pending_invitation: null }));
    }
  }
  return changes;
}
