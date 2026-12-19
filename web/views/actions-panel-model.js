/**
 * 游玩页动作面板纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 面板不是"执行动作"，而是**把一条动作定义附加到本次行动**：
 * - 动作集合 = store 的角色注入投影 actorView.actions.available（后端已按玩家作用域过滤：
 *   公共可见 ∪ 自己的私有）；
 * - 每条定义以 `name` 标识（执行者作用域内唯一），面板显示与 marker 都用 name；
 * - 选中动作后按定义的 group 形态选目标：false = 恰好 1；true = ≥1；`requires_target=false`
 *   不接受目标（目标集恒为空）；
 * - 动作的 `consumes_action_slot=false` 不占行动槽：本回合已用过动作时仍可继续选择；
 * - 数据条目选择器（selectors）的候选来自 actorView.actions.selectorCandidates，选中项以
 *   `selections: { selectorName: key }` 进入 marker；
 * - 目标候选 = actorView.actions.targetCandidates（含玩家，按 CID 排序）；
 * - getMarker（view 层）产出 DecisionPackage.markers 的唯一 action 标记；无选择/目标不全/选择器未选齐 = null。
 *
 * 互斥：action 只能与 gm_request 共存。已选 leave/contact/confirm 时任一项 →
 * 面板禁用并提示；已选动作时输入区也不得再添加这些标记（view 联动）。
 */

/** 与 action 互斥的标记类型（action 只能与 gm_request 共存）。 */
export const ACTION_CONFLICT_MARKER_TYPES = ["leave", "contact", "wake", "confirm"];

const CONFLICT_MARKER_LABELS = {
  leave: "挂断",
  contact: "联系",
  wake: "唤醒",
  confirm: "确认",
};

/** 动作是否需要目标（缺省 true；仅显式 `requires_target === false` 时不需要）。 */
export function actionRequiresTarget(actionDef) {
  return actionDef?.requires_target !== false;
}

/** 动作是否消耗行动槽（缺省 true；仅显式 `consumes_action_slot === false` 时不占槽）。 */
export function actionConsumesSlot(actionDef) {
  return actionDef?.consumes_action_slot !== false;
}

/** 动作目标候选（角色注入投影单一出处；缺省 = 空数组，条目归一化并透传次级/群体元数据）。 */
export function actionTargetChoices(state, actionDef) {
  const list = state?.actorView?.actions?.targetCandidates;
  if (!Array.isArray(list)) return [];
  const result = [];
  for (const choice of list) {
    if (choice === null || typeof choice !== "object") continue;
    if (typeof choice.cid !== "string" || choice.cid === "") continue;
    const item = {
      cid: choice.cid,
      name: typeof choice.name === "string" && choice.name !== "" ? choice.name : choice.cid,
      isPlayer: choice.isPlayer === true,
      alive: choice.alive !== false,
    };
    if (choice.unitTier === "secondary" || choice.unitTier === "primary") {
      item.unitTier = choice.unitTier;
    }
    if (typeof choice.unitCount === "number" && Number.isFinite(choice.unitCount)) {
      item.unitCount = choice.unitCount;
    }
    if (typeof choice.swarmMultiplier === "number" && Number.isFinite(choice.swarmMultiplier)) {
      item.swarmMultiplier = choice.swarmMultiplier;
    }
    result.push(item);
  }
  if (actionDef === undefined || actionDef === null) return result;
  const mode = actionDef?.target_alive ?? "alive";
  if (mode === "any") return result;
  if (mode === "dead") return result.filter((choice) => choice.alive === false);
  return result.filter((choice) => choice.alive === true);
}

/** 选择器规格归一化（丢弃非法/重名条目；保留源字段，label 仅在有值时给出）。 */
function normalizeSelectorSpecs(rawList) {
  if (!Array.isArray(rawList)) return [];
  const specs = [];
  const seen = new Set();
  for (const item of rawList) {
    if (item === null || typeof item !== "object") continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    const spec = { ...item, name };
    if (typeof item.label === "string" && item.label.trim() !== "") spec.label = item.label.trim();
    else delete spec.label;
    specs.push(spec);
  }
  return specs;
}

/** 动作声明的数据条目选择器规格列表（缺省/非法 = 空数组）。 */
export function actionSelectorSpecs(actionDef) {
  return normalizeSelectorSpecs(actionDef?.selectors);
}

/** 读取某动作某选择器的当前候选（actorView.actions.selectorCandidates → [{key, label}]）。 */
export function actionSelectorChoices(state, actionDef, selectorName) {
  if (typeof selectorName !== "string" || selectorName === "") return [];
  const actionName = typeof actionDef?.name === "string" ? actionDef.name : "";
  if (actionName === "") return [];
  const perAction = state?.actorView?.actions?.selectorCandidates?.[actionName];
  const list = perAction?.[selectorName];
  if (!Array.isArray(list)) return [];
  const choices = [];
  const seen = new Set();
  for (const choice of list) {
    if (choice === null || typeof choice !== "object") continue;
    if (typeof choice.key !== "string" || choice.key === "") continue;
    if (seen.has(choice.key)) continue;
    seen.add(choice.key);
    choices.push({
      key: choice.key,
      label: typeof choice.label === "string" && choice.label !== "" ? choice.label : choice.key,
    });
  }
  return choices;
}

/**
 * 选择器选择校验：每个必选 selector 都选中当前候选中的合法 key
 * （selector.required === false 时允许不选；已选值仍须命中当前候选）。
 */
export function selectorSelectionValid(state, actionDef, selectedSelections) {
  const specs = actionSelectorSpecs(actionDef);
  if (specs.length === 0) return true;
  const selections =
    selectedSelections !== null && typeof selectedSelections === "object" ? selectedSelections : {};
  for (const spec of specs) {
    const selected = selections[spec.name];
    if (selected === undefined || selected === null || selected === "") {
      if (spec.required === false) continue;
      return false;
    }
    if (typeof selected !== "string") return false;
    const choices = actionSelectorChoices(state, actionDef, spec.name);
    if (!choices.some((choice) => choice.key === selected)) return false;
  }
  return true;
}

/** 非玩家回合的等待原因文案（phase 派生值 → 可读提示）。 */
export function phaseWaitReason(phase) {
  if (phase === "await_character") return "等待角色行动";
  if (phase === "await_gm") return "等待 GM 裁决";
  if (phase === "await_prose") return "等待正文渲染";
  if (phase === "await_status") return "持续状态结算中";
  if (phase === "player_dead") return "主控已阵亡";
  return "世界进行中";
}

/**
 * 与 action 互斥的已选标记（返回标记类型数组；空 = 无冲突）。
 * action 只能与 gm_request 共存，其余任一标记都构成冲突。
 */
export function actionConflictMarkers(markers) {
  if (!Array.isArray(markers)) return [];
  return markers
    .map((marker) => marker?.type)
    .filter((type) => ACTION_CONFLICT_MARKER_TYPES.includes(type));
}

/** 冲突标记的可读文案（提示行用）。 */
export function actionConflictReason(markers) {
  const conflicts = actionConflictMarkers(markers);
  if (conflicts.length === 0) return "";
  const labels = [...new Set(conflicts)].map((type) => CONFLICT_MARKER_LABELS[type] ?? type);
  return `已选择${labels.join("、")}标记：动作只能与 GM 请求共存，请先移除这些标记`;
}

/**
 * 动作面板可用性（单一判据；UI 只渲染结果）。
 * 本回合已用过动作时，仅当存在不占行动槽的可用动作，面板整体才保持可用；
 * 逐条动作的可用性由 actionItemAvailability 区分。
 * @param {object} state store 快照（runId/pipeline/streaming/actorView）
 * @param {{markers?: readonly object[]}} [options] 输入区当前待发标记（互斥判定）
 * @returns {{enabled: boolean, reason: string}}
 */
export function actionPanelAvailability(state, options = {}) {
  const pipeline = state?.pipeline ?? {};
  const streaming = state?.streaming ?? null;
  if (state?.runId === null) return { enabled: false, reason: "尚未建立会话" };
  if (streaming !== null) return { enabled: false, reason: "世界生成中，请稍候" };
  if (pipeline.interrupted === true) {
    return { enabled: false, reason: "当前步已被停止：请先回溯或编辑补全" };
  }
  if (pipeline.pending_incident === true) {
    return { enabled: false, reason: "突发事件判定中：请先继续" };
  }
  if (pipeline.phase === "player_dead" || state?.actorView?.alive === false) {
    return { enabled: false, reason: "主控已阵亡" };
  }
  if (pipeline.phase !== "await_player") {
    return { enabled: false, reason: phaseWaitReason(pipeline.phase) };
  }
  // 本步动作计次由投影给出（与后端结算同一判定）：已用过时必须仍有不占槽动作可选
  if (state?.actorView?.actions?.used === true) {
    const available = state?.actorView?.actions?.available;
    const hasFreeAction = actionEntries(available).some((definition) => actionConsumesSlot(definition) === false);
    if (!hasFreeAction) return { enabled: false, reason: "本回合已使用过动作" };
  }
  const conflict = actionConflictReason(options.markers);
  if (conflict !== "") return { enabled: false, reason: conflict };
  return { enabled: true, reason: "" };
}

/**
 * 单条动作的可用性：面板整体可用时，已用过动作的耗槽动作仍逐条禁用并标示原因；
 * 面板整体不可用时沿用面板级原因。
 */
export function actionItemAvailability(state, actionDef, options = {}) {
  const panel = actionPanelAvailability(state, options);
  if (!panel.enabled) return panel;
  if (state?.actorView?.actions?.used === true && actionConsumesSlot(actionDef)) {
    return { enabled: false, reason: "本回合已用过耗槽动作" };
  }
  return { enabled: true, reason: "" };
}

/**
 * 目标形态与已选目标是否匹配（group=false 恰好 1；group=true ≥1）。
 * requiresTarget=false 时不接受目标，校验恒通过（目标集由调用方置空）。
 */
export function targetSelectionValid(group, selectedIds, requiresTarget = true) {
  if (requiresTarget === false) return true;
  const count = Array.isArray(selectedIds) ? selectedIds.length : 0;
  if (typeof group !== "boolean") return false;
  return group ? count >= 1 : count === 1;
}

/** 动作定义数组（后端目录顺序原样；非对象条目跳过）。 */
export function actionEntries(actions) {
  if (!Array.isArray(actions)) return [];
  return actions.filter((definition) => definition !== null && typeof definition === "object");
}

/**
 * 构造 DecisionPackage 的 action 标记（目标不合法/动作名为空/选择器校验失败 = null）。
 * action 字段 = 动作名（执行者可见作用域内唯一）；唯一 action 标记由调用方并入 markers。
 * 兼容旧 3 参调用；第 4 参 options 支持：
 * - requiresTarget：动作是否需要目标（缺省取 actionDef.requires_target）；
 * - selections / selectorSpecs / state / actionDef：数据条目选择器校验与输出
 *   （声明了 selectors 时产出 selections；未声明时省略该字段保持旧契约）。
 */
export function buildActionMarker(actionName, group, selectedIds, options = {}) {
  if (typeof actionName !== "string" || actionName === "") return null;
  const opts = options !== null && typeof options === "object" ? options : {};
  const requiresTarget =
    typeof opts.requiresTarget === "boolean" ? opts.requiresTarget : actionRequiresTarget(opts.actionDef);
  if (!targetSelectionValid(group, selectedIds, requiresTarget)) return null;
  const targetIds = requiresTarget && Array.isArray(selectedIds) ? [...selectedIds] : [];
  const specs = Array.isArray(opts.selectorSpecs)
    ? normalizeSelectorSpecs(opts.selectorSpecs)
    : actionSelectorSpecs(opts.actionDef);
  if (specs.length === 0) {
    return { type: "action", action: actionName, targetIds };
  }
  const rawSelections =
    opts.selections !== null && typeof opts.selections === "object" ? opts.selections : {};
  let valid;
  if (opts.state !== undefined && opts.actionDef !== undefined) {
    valid = selectorSelectionValid(opts.state, opts.actionDef, rawSelections);
  } else {
    valid = true;
    for (const spec of specs) {
      const selected = rawSelections[spec.name];
      if (selected === undefined || selected === null || selected === "") {
        if (spec.required === false) continue;
        valid = false;
        break;
      }
      if (typeof selected !== "string") {
        valid = false;
        break;
      }
    }
  }
  if (!valid) return null;
  const selections = {};
  for (const spec of specs) {
    const selected = rawSelections[spec.name];
    if (typeof selected === "string" && selected !== "") selections[spec.name] = selected;
  }
  return { type: "action", action: actionName, targetIds, selections };
}
