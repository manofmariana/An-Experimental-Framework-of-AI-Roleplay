/**
 * 游玩页动作面板纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 面板不是"执行动作"，而是**把一条目录动作附加到本次行动**：
 * - 可见集合 = GET /api/actions 的 visible（后端已按玩家 TAG/condition 过滤目录）；
 * - 选中动作后按 target 形态选目标：single = 恰好 1；group = ≥1；
 * - getMarker（view 层）产出 DecisionPackage.markers 的唯一 action 标记；无选择/目标不全 = null。
 *
 * 互斥：action 只能与 gm_request 共存。已选 leave/contact/recall/confirm 时任一项 →
 * 面板禁用并提示；已选动作时输入区也不得再添加这些标记（view 联动）。
 */

/** 与 action 互斥的标记类型（action 只能与 gm_request 共存）。 */
export const ACTION_CONFLICT_MARKER_TYPES = ["leave", "contact", "recall", "confirm"];

const CONFLICT_MARKER_LABELS = {
  leave: "离开",
  contact: "联系",
  recall: "召回",
  confirm: "确认",
};

/** 玩家操控角色 CID（isPlayer 标记；缺省回落 C0——与后端 playerCidOf 同口径）。 */
export function playerCidOf(characters) {
  const table = characters !== null && typeof characters === "object" ? characters : {};
  for (const [cid, character] of Object.entries(table)) {
    if (character !== null && typeof character === "object" && character.isPlayer === true) return cid;
  }
  return "C0";
}

/** 目标候选（角色表全部角色，含玩家；按 CID 排序保证稳定）。 */
export function characterChoices(characters) {
  const table = characters !== null && typeof characters === "object" ? characters : {};
  return Object.entries(table)
    .map(([cid, character]) => ({
      cid,
      name:
        character !== null && typeof character === "object" && typeof character.name === "string"
          ? character.name
          : cid,
      isPlayer: character !== null && typeof character === "object" && character.isPlayer === true,
    }))
    .sort((a, b) => a.cid.localeCompare(b.cid));
}

/** 非玩家回合的等待原因文案（phase 派生值 → 可读提示）。 */
export function phaseWaitReason(phase) {
  if (phase === "await_character") return "等待角色行动";
  if (phase === "await_gm") return "等待 GM 裁决";
  if (phase === "await_prose") return "等待正文渲染";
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
 * @param {object} state store 快照（pipeline/streaming/characters）
 * @param {string} playerCid 玩家 CID
 * @param {{markers?: readonly object[]}} [options] 输入区当前待发标记（互斥判定）
 * @returns {{enabled: boolean, reason: string}}
 */
export function actionPanelAvailability(state, playerCid, options = {}) {
  const pipeline = state?.pipeline ?? {};
  const streaming = state?.streaming ?? null;
  const player = state?.characters?.[playerCid];
  if (state?.runId === null) return { enabled: false, reason: "尚未建立会话" };
  if (streaming !== null) return { enabled: false, reason: "世界生成中，请稍候" };
  if (pipeline.interrupted === true) {
    return { enabled: false, reason: "当前步已被停止：请先回溯或编辑补全" };
  }
  if (pipeline.pending_incident === true) {
    return { enabled: false, reason: "突发事件判定中：请先继续" };
  }
  if (pipeline.phase !== "await_player") {
    return { enabled: false, reason: phaseWaitReason(pipeline.phase) };
  }
  if (player !== null && typeof player === "object" && player.action_used === true) {
    return { enabled: false, reason: "本回合已使用过动作" };
  }
  const conflict = actionConflictReason(options.markers);
  if (conflict !== "") return { enabled: false, reason: conflict };
  return { enabled: true, reason: "" };
}

/** 目标形态与已选目标是否匹配（single 恰好 1；group ≥1）。 */
export function targetSelectionValid(target, selectedIds) {
  const count = Array.isArray(selectedIds) ? selectedIds.length : 0;
  if (target === "single") return count === 1;
  if (target === "group") return count >= 1;
  return false;
}

/** 可见动作条目（visible 顺序 → [id, definition]；定义缺失的 id 跳过）。 */
export function visibleActionEntries(actions, visible) {
  const table = actions !== null && typeof actions === "object" ? actions : {};
  const ids = Array.isArray(visible) ? visible : [];
  return ids
    .filter((id) => typeof id === "string" && Object.hasOwn(table, id))
    .map((id) => [id, table[id]]);
}

/**
 * 构造 DecisionPackage 的 action 标记（目标不合法/动作 id 空 = null）。
 * 唯一 action 标记由调用方并入 markers。
 */
export function buildActionMarker(actionId, target, selectedIds) {
  if (typeof actionId !== "string" || actionId === "") return null;
  if (!targetSelectionValid(target, selectedIds)) return null;
  return { type: "action", actionId, targetIds: [...selectedIds] };
}
