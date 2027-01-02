/**
 * 通用 Trigger 求值引擎（application 层，纯内存变异，产出标准 VarChange[] 与 UiEventItem[]）。
 *
 * - 读取档内 `sys.triggers`（parseSys 合并内置只读核心触发器后的注册表），逐条启用 Trigger
 *   枚举绑定元组（`evaluateBindingTuples` 跨轴等值键哈希剪枝），按 DNF 分支（∨）与分支内
 *   条件合取（∧）判定当前匹配的 `triggerId::bindingKey`；
 * - 与 `sys.trigger_active` 对比做边沿检测：
 *   - 上升沿（false → true）：按顺序执行全部效果；`lifecycle: "while_true"` 的
 *     `object_tag`/`content_tag`/`set_var` 记录最小可逆快照存入激活项；
 *   - 持续为真（true → true）：不重复触发一次性副作用（不重复推送 `ui_event`、不重复
 *     顶入数组等）；
 *   - 下降沿（true → false）：倒序撤回 `while_true` 快照并删除激活键；
 * - 效果：对象侧 TAG 增删替换、内容侧 tags/detags/extend_tags（复用 varOps.mutateContentTags）、
 *   标量赋值（复用 varOps.setScalarIdempotent，同值幂等静默）、结构化元素拷贝/移除
 *   （varOps.copyVarElement/removeVarElement）、持续状态施加/移除（statusEffects）、
 *   角色死亡态、唤醒 GM（sys.gm_trigger = true）、前端具名事件；
 * - 每轮全部激活表与副作用变更经 `sys.writeRaw`/`writeVars` 产出 VarChange，回溯可逆；
 * - 单次求值最多循环 `MAX_TRIGGER_PASSES = 8` 轮直至收敛，防级联死循环。
 */
import { defaultDice, type DicePort } from "../ports.js";
import {
  normalizeTagChains,
  normalizeTagExtend,
  type TagChains,
  type TagExtendInput,
  type TagExtendRule,
} from "../tags/evaluate.js";
import { getByPath, type VarChange } from "../truth/varChanges.js";
import {
  copyVarElement,
  mutateContentTags,
  removeVarElement,
  setScalarIdempotent,
} from "../truth/varOps.js";
import type { TruthStores } from "../truth/stores.js";
import { parseSys } from "../truth/sysStore.js";
import { varWriteDepsOf, writeVars, type VarWriteDeps, type VarWriteRequest } from "../truth/varWrite.js";
import {
  compileTriggerExpr,
  compileTriggerTemplate,
  type TriggerEvalScope,
  type TriggerRoots,
} from "../vars/triggerExpr.js";
import {
  evaluateBindingTuples,
  triggerActiveKeyOf,
  type BindingTuple,
  type CompiledTrigger,
  type CompiledTriggerBranch,
  type TriggerEffectSpec,
  type TriggerLifecycle,
} from "../vars/triggers.js";
import { isShellInstance } from "../vars/tree.js";
import { makePendingUiEventId, type PendingUiEvent } from "../vars/uiEvents.js";
import { reconcileDeadCharacters } from "./scheduleEffects.js";
import {
  applyStatusEffect,
  registerTimeTickTriggerEvaluator,
  removeStatusEffect,
  type ApplyStatusInput,
} from "./statusEffects.js";

/** 单次提交内触发器级联最大轮数（超过即安全中止，防环路死循环）。 */
export const MAX_TRIGGER_PASSES = 8;

/** 前端具名事件（随 SessionTransition.changed.uiEvents 广播）。 */
export interface UiEventItem {
  event: string;
  payload: Record<string, unknown>;
  triggerId: string;
  /** 触发绑定的稳定键（无绑定触发器省略）。 */
  bindingKey?: string;
  /** 绑定角色的待处理事件目标 CID（瞬时广播事件省略）。 */
  targetCid?: string;
  /** 待处理界面事件稳定键（绑定角色的事件携带）。 */
  pendingId?: string;
}

export interface EvaluateTriggersOptions {
  rollDice?: DicePort;
  parsedSys?: ReturnType<typeof parseSys>;
  deps?: VarWriteDeps;
}

export interface EvaluateTriggersResult {
  changes: VarChange[];
  uiEvents: UiEventItem[];
  /** 本轮是否执行过 trigger_gm 效果（sys.gm_trigger 已置真或原本为真）。 */
  triggerGm: boolean;
}

type TriggerWithdrawal =
  | {
      kind: "object_tag";
      cid: string;
      tag: string;
      before: { attachtags: string[]; removetags: string[] };
    }
  | {
      kind: "content_tag";
      path: string;
      channel: "tags" | "detags" | "extend_tags";
      before: TagChains | string[] | TagExtendRule[];
    }
  | {
      kind: "set_var";
      path: string;
      before: unknown;
      before_exists: boolean;
    }
  | {
      kind: "ui_event";
      pendingId: string;
    };

interface TriggerActiveEntry {
  triggerId: string;
  bindingKey: string;
  branchId?: string;
  withdrawals: TriggerWithdrawal[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** 构造求值根（has_tag 池已由从动公式落盘，求值直接读角色树）。 */
function currentRoots(truth: TruthStores): TriggerRoots {
  return {
    world: truth.world.world,
    characters: truth.characters.trees(),
    sys: truth.sys.saveData(),
  };
}

function scalarOfNode(node: unknown): unknown {
  return isShellInstance(node) ? node.value : node;
}

function characterNameOf(truth: TruthStores, cid: string): unknown {
  const tree = truth.characters.trees()[cid];
  if (tree === undefined) return undefined;
  return scalarOfNode((tree as Record<string, unknown>)["name"]);
}

function primaryOfTuple(tuple: BindingTuple): unknown {
  for (const value of Object.values(tuple.bindings)) {
    if (isPlainObject(value)) {
      const name = scalarOfNode(value["name"]);
      if (typeof name === "string" || typeof name === "number") return name;
      const cid = scalarOfNode(value["cid"]);
      if (typeof cid === "string" || typeof cid === "number") return cid;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
  }
  return undefined;
}

function resolveCid(truth: TruthStores, value: unknown): string | undefined {
  const trees = truth.characters.trees();
  if (typeof value === "string") {
    const cid = value.startsWith("@") ? value.slice(1) : value;
    return trees[cid] !== undefined ? cid : undefined;
  }
  if (isPlainObject(value)) {
    const field = scalarOfNode(value["cid"]);
    if (typeof field === "string" || typeof field === "number") {
      const cid = String(field).replace(/^@/, "");
      return trees[cid] !== undefined ? cid : undefined;
    }
  }
  return undefined;
}

function renderTemplateText(
  template: string,
  scope: TriggerEvalScope,
  primary?: unknown,
): string {
  return compileTriggerTemplate(template).render(scope, primary);
}

function evaluateTarget(
  rawTarget: string,
  scope: TriggerEvalScope,
  primary?: unknown,
): unknown {
  const text =
    rawTarget.includes("${") || rawTarget.includes("%")
      ? renderTemplateText(rawTarget, scope, primary)
      : rawTarget;
  return compileTriggerExpr(text, { label: "trigger target" }).evaluate(scope);
}

function renderPayload(
  payload: unknown,
  scope: TriggerEvalScope,
  primary?: unknown,
): unknown {
  if (typeof payload === "string") return renderTemplateText(payload, scope, primary);
  if (Array.isArray(payload)) return payload.map((item) => renderPayload(item, scope, primary));
  if (isPlainObject(payload)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      out[key] = renderPayload(value, scope, primary);
    }
    return out;
  }
  return payload;
}

// ---------------------------------------------------------------------------
// 真相路径读取与标量写（world/characters/sys）
// ---------------------------------------------------------------------------

function splitCharactersPath(path: string): { cid: string; rest: string } | null {
  if (!path.startsWith("characters.")) return null;
  const rest = path.slice("characters.".length);
  const dot = rest.indexOf(".");
  if (dot < 0) return null;
  return { cid: rest.slice(0, dot), rest: rest.slice(dot + 1) };
}

function readTruthNode(truth: TruthStores, path: string): unknown {
  if (path.startsWith("world.")) {
    return getByPath(truth.world.world, path.slice("world.".length));
  }
  if (path.startsWith("sys.")) {
    return getByPath(truth.sys.saveData() as unknown as Record<string, unknown>, path.slice("sys.".length));
  }
  const character = splitCharactersPath(path);
  if (character !== null) {
    const tree = truth.characters.trees()[character.cid];
    if (tree === undefined) return undefined;
    return getByPath(tree as Record<string, unknown>, character.rest);
  }
  return undefined;
}

function writeScalarAt(
  truth: TruthStores,
  path: string,
  value: unknown,
  deps: VarWriteDeps,
): VarChange[] {
  if (path.startsWith("sys.")) {
    const current = readTruthNode(truth, path);
    if (sameJson(scalarOfNode(current), value)) return [];
    return [truth.sys.writeRaw(path.slice("sys.".length), value)];
  }
  return setScalarIdempotent(
    { world: truth.world, characters: truth.characters },
    path,
    "=",
    value,
    "program",
    deps,
  );
}

// ---------------------------------------------------------------------------
// 角色对象侧 TAG 池与内容侧挂载辅助
// ---------------------------------------------------------------------------

function characterHasTagField(truth: TruthStores, cid: string, field: string, deps: VarWriteDeps): boolean {
  const decl = deps.template.character;
  if (decl.kind === "container" && decl.children[field] !== undefined) return true;
  const tree = truth.characters.trees()[cid];
  return tree !== undefined && Object.hasOwn(tree as Record<string, unknown>, field);
}

function readCharacterTagPool(truth: TruthStores, cid: string, field: string): string[] {
  const tree = truth.characters.trees()[cid];
  if (tree === undefined) return [];
  return stringList(scalarOfNode((tree as Record<string, unknown>)[field]));
}

function readContentMeta(
  truth: TruthStores,
  path: string,
  channel: "tags" | "detags" | "extend_tags",
): TagChains | string[] | TagExtendRule[] {
  const node = readTruthNode(truth, path);
  if (node === undefined) return [];
  const raw = isShellInstance(node)
    ? channel === "tags"
      ? node.tags
      : channel === "detags"
        ? (node.detags ?? [])
        : (node.extend_tags ?? [])
    : isPlainObject(node)
      ? node[channel]
      : undefined;
  if (raw === undefined || raw === null) return [];
  try {
    if (channel === "tags") {
      if (!Array.isArray(raw)) return [];
      const valid = raw.every(
        (chain) => Array.isArray(chain) && chain.every((tag) => typeof tag === "string" && tag.length > 0),
      );
      return valid ? normalizeTagChains(raw as readonly (readonly string[])[]) : [];
    }
    if (channel === "detags") {
      return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
    }
    return normalizeTagExtend(raw as TagExtendInput);
  } catch {
    return [];
  }
}

function setCharacterTagPools(
  truth: TruthStores,
  cid: string,
  next: { attachtags?: string[]; removetags?: string[] },
  deps: VarWriteDeps,
): VarChange[] {
  const requests: VarWriteRequest[] = [];
  if (next.attachtags !== undefined) {
    const before = readCharacterTagPool(truth, cid, "attachtags");
    if (!sameJson(before, next.attachtags) && characterHasTagField(truth, cid, "attachtags", deps)) {
      requests.push({ path: `characters.${cid}.attachtags`, op: "=", value: next.attachtags });
    }
  }
  if (next.removetags !== undefined) {
    const before = readCharacterTagPool(truth, cid, "removetags");
    if (!sameJson(before, next.removetags) && characterHasTagField(truth, cid, "removetags", deps)) {
      requests.push({ path: `characters.${cid}.removetags`, op: "=", value: next.removetags });
    }
  }
  if (requests.length === 0) return [];
  return writeVars({ world: truth.world, characters: truth.characters }, requests, "program", deps);
}

// ---------------------------------------------------------------------------
// 效果执行
// ---------------------------------------------------------------------------

interface EffectOutcome {
  withdrawals: TriggerWithdrawal[];
  triggerGm: boolean;
}

function executeEffect(
  truth: TruthStores,
  trigger: CompiledTrigger,
  tuple: BindingTuple,
  effect: TriggerEffectSpec,
  scope: TriggerEvalScope,
  deps: VarWriteDeps,
  rollDice: DicePort,
  passChanges: VarChange[],
  uiEventsOut: UiEventItem[],
  withdrawals: TriggerWithdrawal[],
  primary: unknown,
): boolean {
  // 返回是否执行了 trigger_gm
  switch (effect.type) {
    case "object_tag": {
      const targetValue = evaluateTarget(effect.target, scope, primary);
      const cid = resolveCid(truth, targetValue);
      if (cid === undefined) return false;
      const tagPrimary = characterNameOf(truth, cid);
      const tag = renderTemplateText(effect.tag, scope, tagPrimary);
      if (tag === "") return false;
      const before = {
        attachtags: readCharacterTagPool(truth, cid, "attachtags"),
        removetags: readCharacterTagPool(truth, cid, "removetags"),
      };
      let nextAttach = [...before.attachtags];
      let nextRemove = [...before.removetags];
      if (effect.op === "add") {
        if (!nextAttach.includes(tag)) nextAttach.push(tag);
        nextRemove = nextRemove.filter((item) => item !== tag);
      } else if (effect.op === "remove") {
        nextAttach = nextAttach.filter((item) => item !== tag);
        if (!nextRemove.includes(tag)) nextRemove.push(tag);
      } else {
        nextAttach = [tag];
        nextRemove = nextRemove.filter((item) => item !== tag);
      }
      if (effect.lifecycle === "while_true") {
        withdrawals.push({ kind: "object_tag", cid, tag, before });
      }
      passChanges.push(...setCharacterTagPools(truth, cid, { attachtags: nextAttach, removetags: nextRemove }, deps));
      return false;
    }
    case "content_tag": {
      const path = renderTemplateText(effect.path, scope, primary);
      const channel = effect.channel ?? "tags";
      let value: TagChains | string[] | TagExtendRule[];
      if (channel === "tags") {
        const rawChains =
          effect.chains !== undefined
            ? effect.chains
            : effect.chain !== undefined
              ? [effect.chain]
              : effect.tag !== undefined
                ? [[effect.tag]]
                : [];
        const renderedChains: TagChains = [];
        for (const chain of rawChains) {
          const rendered = chain
            .map((item) => renderTemplateText(item, scope, primary))
            .filter((item) => item !== "");
          if (chain.length > 0 && rendered.length === 0) continue;
          renderedChains.push(rendered);
        }
        if (renderedChains.length === 0 && !(effect.op === "replace" && rawChains.length === 0)) {
          return false;
        }
        value = renderedChains;
      } else if (channel === "detags") {
        const rawTags =
          effect.tags !== undefined
            ? effect.tags
            : effect.tag !== undefined
              ? [effect.tag]
              : [];
        const renderedTags = rawTags
          .map((item) => renderTemplateText(item, scope, primary))
          .filter((item) => item !== "");
        if (renderedTags.length === 0 && !(effect.op === "replace" && rawTags.length === 0)) {
          return false;
        }
        value = renderedTags;
      } else {
        if (effect.extend_tags === undefined) return false;
        const renderedExtend = renderPayload(effect.extend_tags, scope, primary) as TagExtendInput;
        value = normalizeTagExtend(renderedExtend);
      }
      if (effect.lifecycle === "while_true") {
        withdrawals.push({ kind: "content_tag", path, channel, before: readContentMeta(truth, path, channel) });
      }
      passChanges.push(
        ...mutateContentTags(
          { world: truth.world, characters: truth.characters },
          { path, op: effect.op, channel, value, writeChannel: "program" },
          deps,
        ),
      );
      return false;
    }
    case "set_var": {
      const path = renderTemplateText(effect.path, scope, primary);
      const value =
        effect.expr !== undefined
          ? compileTriggerExpr(effect.expr, { label: "set_var.expr" }).evaluate(scope)
          : effect.value;
      if (effect.lifecycle === "while_true") {
        const beforeNode = readTruthNode(truth, path);
        withdrawals.push({
          kind: "set_var",
          path,
          before: scalarOfNode(beforeNode),
          before_exists: beforeNode !== undefined,
        });
      }
      passChanges.push(...writeScalarAt(truth, path, value, deps));
      return false;
    }
    case "copy_item": {
      const fromPath = renderTemplateText(effect.from, scope, primary);
      const toPath = renderTemplateText(effect.to, scope, primary);
      const categoryTarget =
        effect.category_target === undefined
          ? undefined
          : effect.category_target === "world"
            ? ({ kind: "world" } as const)
            : { kind: "character" as const, cid: effect.category_target.cid };
      passChanges.push(
        ...copyVarElement(
          { world: truth.world, characters: truth.characters },
          {
            fromPath,
            toPath,
            channel: "program",
            ...(effect.preserve_tags !== undefined ? { preserveTags: effect.preserve_tags } : {}),
            ...(effect.as_ref !== undefined ? { asRef: effect.as_ref } : {}),
            ...(effect.overflow !== undefined ? { overflow: effect.overflow } : {}),
            ...(categoryTarget !== undefined ? { categoryTarget } : {}),
          },
          deps,
        ),
      );
      return false;
    }
    case "remove_item": {
      const path = renderTemplateText(effect.path, scope, primary);
      passChanges.push(
        ...removeVarElement(
          { world: truth.world, characters: truth.characters },
          path,
          deps,
          "program",
        ),
      );
      return false;
    }
    case "apply_status": {
      const targetValue = evaluateTarget(effect.target, scope, primary);
      const cid = resolveCid(truth, targetValue);
      if (cid === undefined) return false;
      const result = applyStatusEffect(truth, cid, effect.status as unknown as ApplyStatusInput, { rollDice });
      passChanges.push(...result.changes);
      return false;
    }
    case "remove_status": {
      const targetValue = evaluateTarget(effect.target, scope, primary);
      const cid = resolveCid(truth, targetValue);
      if (cid === undefined) return false;
      const statusId =
        effect.status_id !== undefined
          ? renderTemplateText(effect.status_id, scope, primary)
          : undefined;
      const statusName =
        effect.status_name !== undefined
          ? renderTemplateText(effect.status_name, scope, primary)
          : undefined;
      const tag = effect.tag !== undefined ? renderTemplateText(effect.tag, scope, primary) : undefined;
      if (statusId === undefined && statusName === undefined && tag === undefined) return false;
      const result = removeStatusEffect(truth, cid, {
        ...(statusId !== undefined ? { statusId } : {}),
        ...(statusName !== undefined ? { statusName } : {}),
        ...(tag !== undefined ? { tag } : {}),
      });
      passChanges.push(...result.changes);
      return false;
    }
    case "set_dead": {
      const targetValue = evaluateTarget(effect.target, scope, primary);
      const cid = resolveCid(truth, targetValue);
      if (cid === undefined) return false;
      if (truth.characters.get(cid).alive === false) return false;
      passChanges.push(...truth.characters.setVars(cid, { alive: false }));
      passChanges.push(...reconcileDeadCharacters(truth));
      return false;
    }
    case "trigger_gm": {
      if (truth.sys.counters.gm_trigger !== true) {
        passChanges.push(truth.sys.writeRaw("gm_trigger", true));
      }
      return true;
    }
    case "ui_event": {
      const event = renderTemplateText(effect.event, scope, primary);
      const payload =
        effect.payload === undefined
          ? {}
          : (renderPayload(effect.payload, scope, primary) as Record<string, unknown>);
      const parsedSys = parseSys(truth.sys.saveData());
      const registryEntry = parsedSys.uiEventsRegistry[event];
      const explicitMode = effect.mode ?? registryEntry?.mode;
      const mode = explicitMode ?? "on_turn";
      const explicitScope = effect.scope ?? registryEntry?.scope;
      const effectiveScope = explicitScope ?? "actor";
      const resolveLocationNameFromBindings = (): string | undefined => {
        for (const value of Object.values(tuple.bindings)) {
          if (isPlainObject(value) && isPlainObject(value["location"])) {
            const locName = scalarOfNode(value["location"]["name"]);
            if (typeof locName === "string" && locName.trim() !== "") return locName.trim();
          }
        }
        const rawPayloadLoc = payload["locationName"];
        if (typeof rawPayloadLoc === "string" && rawPayloadLoc.trim() !== "") {
          return rawPayloadLoc.trim();
        }
        return undefined;
      };
      if (effect.target === undefined && mode !== "persistent") {
        uiEventsOut.push({
          event,
          payload,
          triggerId: trigger.id,
          ...(tuple.bindingKey !== "" ? { bindingKey: tuple.bindingKey } : {}),
        });
        return false;
      }
      if (effect.target === undefined && mode === "persistent") {
        if (effectiveScope === "actor") return false;
        const pendingId = makePendingUiEventId(
          undefined,
          event,
          trigger.id,
          tuple.bindingKey !== "" ? tuple.bindingKey : undefined,
        );
        const locationName =
          effectiveScope === "location" ? resolveLocationNameFromBindings() : undefined;
        const current = truth.sys.pendingUiEvents;
        const existing = current.find((item) => item.id === pendingId);
        const entry: PendingUiEvent = {
          id: pendingId,
          event,
          payload,
          triggerId: trigger.id,
          ...(tuple.bindingKey !== "" ? { bindingKey: tuple.bindingKey } : {}),
          mode: "persistent",
          scope: effectiveScope,
          ...(locationName !== undefined ? { locationName } : {}),
          ...(existing?.generateCalls !== undefined ? { generateCalls: existing.generateCalls } : {}),
        };
        if (effect.lifecycle === "while_true") {
          withdrawals.push({ kind: "ui_event", pendingId });
        }
        if (existing !== undefined && sameJson(existing, entry)) return false;
        const next =
          existing !== undefined
            ? current.map((item) => (item.id === pendingId ? entry : item))
            : [...current, entry];
        passChanges.push(truth.sys.writeRaw("pending_ui_events", next));
        return false;
      }
      const targetCid = resolveCid(truth, evaluateTarget(effect.target!, scope, primary));
      if (targetCid === undefined) return false;
      const targetState = truth.characters.get(targetCid);
      if (targetState === undefined || targetState.alive === false) return false;
      const isPlayer = targetState.isPlayer === true;
      if (!isPlayer && registryEntry?.npc === undefined && !(mode === "persistent" && effectiveScope !== "actor")) {
        return false;
      }
      const pendingId = makePendingUiEventId(
        targetCid,
        event,
        trigger.id,
        tuple.bindingKey !== "" ? tuple.bindingKey : undefined,
      );
      const locationName =
        effectiveScope === "location"
          ? targetState.location.name.trim() !== ""
            ? targetState.location.name.trim()
            : resolveLocationNameFromBindings()
          : undefined;
      const current = truth.sys.pendingUiEvents;
      const existing = current.find((item) => item.id === pendingId);
      const entry: PendingUiEvent = {
        id: pendingId,
        event,
        targetCid,
        payload,
        triggerId: trigger.id,
        ...(tuple.bindingKey !== "" ? { bindingKey: tuple.bindingKey } : {}),
        ...(explicitMode !== undefined ? { mode } : {}),
        ...(explicitScope !== undefined ? { scope: effectiveScope } : {}),
        ...(locationName !== undefined ? { locationName } : {}),
        ...(existing?.generateCalls !== undefined ? { generateCalls: existing.generateCalls } : {}),
      };
      if (effect.lifecycle === "while_true") {
        withdrawals.push({ kind: "ui_event", pendingId });
      }
      if (existing !== undefined && sameJson(existing, entry)) return false;
      const next =
        existing !== undefined
          ? current.map((item) => (item.id === pendingId ? entry : item))
          : [...current, entry];
      passChanges.push(truth.sys.writeRaw("pending_ui_events", next));
      return false;
    }
  }
}

function executeEffects(
  truth: TruthStores,
  trigger: CompiledTrigger,
  tuple: BindingTuple,
  scope: TriggerEvalScope,
  deps: VarWriteDeps,
  rollDice: DicePort,
  passChanges: VarChange[],
  uiEventsOut: UiEventItem[],
): EffectOutcome {
  const withdrawals: TriggerWithdrawal[] = [];
  let triggerGm = false;
  const primary = scope.primary;
  for (const effect of trigger.effects) {
    const triggered = executeEffect(
      truth,
      trigger,
      tuple,
      effect,
      scope,
      deps,
      rollDice,
      passChanges,
      uiEventsOut,
      withdrawals,
      primary,
    );
    if (triggered) triggerGm = true;
  }
  return { withdrawals, triggerGm };
}

// ---------------------------------------------------------------------------
// 激活表读写与 while_true 撤回
// ---------------------------------------------------------------------------

function withdrawalsOf(raw: unknown): TriggerWithdrawal[] {
  if (!isPlainObject(raw)) return [];
  const list = raw["withdrawals"];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is TriggerWithdrawal =>
      isPlainObject(item) &&
      typeof item["kind"] === "string" &&
      (item["kind"] === "object_tag" ||
        item["kind"] === "content_tag" ||
        item["kind"] === "set_var" ||
        item["kind"] === "ui_event"),
  );
}

function writeActiveEntry(
  truth: TruthStores,
  activeKey: string,
  entry: TriggerActiveEntry | null,
  changes: VarChange[],
): void {
  const next: Record<string, unknown> = { ...truth.sys.triggerActive };
  if (entry === null) delete next[activeKey];
  else next[activeKey] = entry;
  changes.push(truth.sys.writeRaw("trigger_active", next));
}

function applyWithdrawals(
  truth: TruthStores,
  withdrawals: readonly TriggerWithdrawal[],
  deps: VarWriteDeps,
): VarChange[] {
  const changes: VarChange[] = [];
  for (const withdrawal of [...withdrawals].reverse()) {
    try {
      if (withdrawal.kind === "object_tag") {
        const cid = withdrawal.cid;
        if (typeof cid !== "string" || truth.characters.trees()[cid] === undefined) continue;
        const before = withdrawal.before;
        changes.push(
          ...setCharacterTagPools(
            truth,
            cid,
            {
              attachtags: stringList(before.attachtags),
              removetags: stringList(before.removetags),
            },
            deps,
          ),
        );
      } else if (withdrawal.kind === "content_tag") {
        const path = withdrawal.path;
        const channel = withdrawal.channel;
        if (
          typeof path !== "string" ||
          (channel !== "tags" && channel !== "detags" && channel !== "extend_tags")
        ) {
          continue;
        }
        const before = readContentMeta(truth, path, channel);
        const target = Array.isArray(withdrawal.before) ? withdrawal.before : [];
        if (sameJson(before, target)) continue;
        changes.push(
          ...mutateContentTags(
            { world: truth.world, characters: truth.characters },
            {
              path,
              op: "replace",
              channel,
              value: target as TagChains | string[] | TagExtendRule[],
              writeChannel: "program",
            },
            deps,
          ),
        );
      } else if (withdrawal.kind === "ui_event") {
        const pendingId = withdrawal.pendingId;
        if (typeof pendingId !== "string") continue;
        const current = truth.sys.pendingUiEvents;
        const remaining = current.filter((item) => item.id !== pendingId).map((item) => ({ ...item }));
        if (remaining.length === current.length) continue;
        changes.push(truth.sys.writeRaw("pending_ui_events", remaining));
      } else {
        const path = withdrawal.path;
        if (typeof path !== "string") continue;
        if (withdrawal.before_exists !== true) continue;
        changes.push(...writeScalarAt(truth, path, withdrawal.before, deps));
      }
    } catch (error) {
      console.warn(
        `[triggerEffects] while_true 撤回失败（已跳过）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return changes;
}

function withdrawActiveKey(
  truth: TruthStores,
  activeKey: string,
  deps: VarWriteDeps,
  passChanges: VarChange[],
): void {
  const raw = truth.sys.triggerActive[activeKey];
  passChanges.push(...applyWithdrawals(truth, withdrawalsOf(raw), deps));
  writeActiveEntry(truth, activeKey, null, passChanges);
}

// ---------------------------------------------------------------------------
// 求值唯一出口
// ---------------------------------------------------------------------------

/**
 * 求值全部启用的触发器并应用边沿副作用（在传入的 truth 视图上直接变异，产出 VarChange[]）。
 * `options.rollDice` 供触发器内 `apply_status` 的豁免检定使用（缺省系统骰）。
 * `options.parsedSys` 与 `options.deps` 供高频推演场景复用预解析缓存，缺省时按当前 truth 现算。
 */
export function evaluateTriggers(
  truth: TruthStores,
  options?: EvaluateTriggersOptions,
): EvaluateTriggersResult {
  const parsed = options?.parsedSys ?? parseSys(truth.sys.saveData());
  const registry = parsed.triggers;
  const deps = options?.deps ?? varWriteDepsOf(parsed, new Set(truth.characters.cids()));
  const rollDice = options?.rollDice ?? defaultDice;
  const changes: VarChange[] = [];
  const uiEvents: UiEventItem[] = [];
  let triggerGm = false;

  for (let pass = 0; pass < MAX_TRIGGER_PASSES; pass += 1) {
    const passChanges: VarChange[] = [];
    const knownIds = new Set(registry.compiled.map((trigger) => trigger.id));

    for (const trigger of registry.compiled) {
      const prefix = `${trigger.id}::`;
      const activeKeysForTrigger = (): string[] =>
        Object.keys(truth.sys.triggerActive).filter((key) => key.startsWith(prefix));
      if (!trigger.enabled) {
        for (const key of activeKeysForTrigger()) {
          withdrawActiveKey(truth, key, deps, passChanges);
        }
        continue;
      }
      const roots = currentRoots(truth);
      const tuples = evaluateBindingTuples(trigger, roots);
      const matched = new Map<string, { tuple: BindingTuple; branch: CompiledTriggerBranch }>();
      const basePrimaryByTuple = new Map<string, unknown>();
      for (const tuple of tuples) {
        const primary = primaryOfTuple(tuple);
        const scope: TriggerEvalScope = {
          ...roots,
          bindings: tuple.bindings,
          bindingOwners: tuple.bindingOwners,
          primary,
        };
        const branch = trigger.branches.find((candidate) =>
          candidate.compiled.every((condition) => {
            try {
              return condition.evaluateBoolean(scope);
            } catch {
              return false;
            }
          }),
        );
        if (branch === undefined) continue;
        const activeKey = triggerActiveKeyOf(trigger.id, tuple.bindingKey);
        matched.set(activeKey, { tuple, branch });
        basePrimaryByTuple.set(activeKey, primary);
      }
      // 下降沿：激活表有但当前不匹配 → 撤回 while_true 并删除激活键
      for (const activeKey of activeKeysForTrigger()) {
        if (matched.has(activeKey)) continue;
        withdrawActiveKey(truth, activeKey, deps, passChanges);
      }
      // 上升沿：当前匹配但激活表没有 → 执行效果并记录激活项
      for (const [activeKey, { tuple, branch }] of matched) {
        if (Object.hasOwn(truth.sys.triggerActive, activeKey)) continue;
        const freshRoots = currentRoots(truth);
        const scope: TriggerEvalScope = {
          ...freshRoots,
          bindings: tuple.bindings,
          bindingOwners: tuple.bindingOwners,
          primary: basePrimaryByTuple.get(activeKey),
        };
        const outcome = executeEffects(
          truth,
          trigger,
          tuple,
          scope,
          deps,
          rollDice,
          passChanges,
          uiEvents,
        );
        if (outcome.triggerGm) triggerGm = true;
        const entry: TriggerActiveEntry = {
          triggerId: trigger.id,
          bindingKey: tuple.bindingKey,
          ...(branch.id !== undefined ? { branchId: branch.id } : {}),
          withdrawals: outcome.withdrawals,
        };
        writeActiveEntry(truth, activeKey, entry, passChanges);
      }
    }

    // 已从注册表移除的触发器：残留激活键按快照撤回并清理
    for (const activeKey of Object.keys(truth.sys.triggerActive)) {
      const triggerId = activeKey.split("::")[0] ?? "";
      if (knownIds.has(triggerId)) continue;
      withdrawActiveKey(truth, activeKey, deps, passChanges);
    }

    if (passChanges.length === 0) break;
    changes.push(...passChanges);
  }

  return { changes, uiEvents, triggerGm };
}

/** 生命周期类型导出（供调用方描述/构造效果）。 */
export type { TriggerLifecycle };

registerTimeTickTriggerEvaluator(evaluateTriggers);
