/**
 * 游玩页动作面板纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 面板不是"执行动作"，而是**把一条动作定义附加到本次行动**：
 * - 动作集合 = store 的角色注入投影 actorView.actions.available（后端已按玩家作用域过滤：
 *   公共可见 ∪ 自己的私有）；
 * - 每条定义以 `name` 标识（执行者作用域内唯一），面板显示与 marker 都用 name；
 * - 选中动作后按定义的 group 形态选目标：false = 恰好 1；true = ≥1；
 * - 目标候选 = actorView.actions.targetCandidates（含玩家，按 CID 排序）；
 * - getMarker（view 层）产出 DecisionPackage.markers 的唯一 action 标记；无选择/目标不全 = null。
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

/** 动作目标候选（角色注入投影单一出处；缺省 = 空数组，条目归一化为 {cid, name, isPlayer, alive}）。 */
export function actionTargetChoices(state, actionDef) {
  const list = state?.actorView?.actions?.targetCandidates;
  if (!Array.isArray(list)) return [];
  const result = [];
  for (const choice of list) {
    if (choice === null || typeof choice !== "object") continue;
    if (typeof choice.cid !== "string" || choice.cid === "") continue;
    result.push({
      cid: choice.cid,
      name: typeof choice.name === "string" && choice.name !== "" ? choice.name : choice.cid,
      isPlayer: choice.isPlayer === true,
      alive: choice.alive !== false,
    });
  }
  if (actionDef === undefined || actionDef === null) return result;
  const mode = actionDef?.target_alive ?? "alive";
  if (mode === "any") return result;
  if (mode === "dead") return result.filter((choice) => choice.alive === false);
  return result.filter((choice) => choice.alive === true);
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
  // 本步动作计次由投影给出（与后端结算同一判定）
  if (state?.actorView?.actions?.used === true) {
    return { enabled: false, reason: "本回合已使用过动作" };
  }
  const conflict = actionConflictReason(options.markers);
  if (conflict !== "") return { enabled: false, reason: conflict };
  return { enabled: true, reason: "" };
}

/** 目标形态与已选目标是否匹配（group=false 恰好 1；group=true ≥1）。 */
export function targetSelectionValid(group, selectedIds) {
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
 * 构造 DecisionPackage 的 action 标记（目标不合法/动作名为空 = null）。
 * action 字段 = 动作名（执行者可见作用域内唯一）；唯一 action 标记由调用方并入 markers。
 */
export function buildActionMarker(actionName, group, selectedIds) {
  if (typeof actionName !== "string" || actionName === "") return null;
  if (!targetSelectionValid(group, selectedIds)) return null;
  return { type: "action", action: actionName, targetIds: [...selectedIds] };
}
