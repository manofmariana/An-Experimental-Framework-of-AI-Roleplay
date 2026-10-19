/**
 * 游玩页动作面板纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * - 角色候选：当前角色表全部角色（含玩家自己），按 CID 排序（C0 自然在前）；
 * - 玩家 CID：isPlayer === true 的角色，缺省回落 C0；
 * - 可用性：仅「玩家回合 + 当前步非 stopped/interrupted + 本回合未用过动作 + 无流式在途」
 *   可执行；否则给出原因（等待谁 / 本回合已用过）；
 * - 目标形态校验：none = 无目标；character = 恰好 1；characters = ≥1。
 */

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
 * 动作面板可用性（单一判据；UI 只渲染结果）。
 * @param {object} state store 快照（pipeline/streaming/characters）
 * @param {string} playerCid 玩家 CID
 * @returns {{enabled: boolean, reason: string}} reason 仅在 disabled 时有意义
 */
export function actionPanelAvailability(state, playerCid) {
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
  return { enabled: true, reason: "" };
}

/** 目标形态与已选目标是否匹配（none 不接受目标；character 恰好 1；characters ≥1）。 */
export function targetSelectionValid(target, selectedIds) {
  const count = Array.isArray(selectedIds) ? selectedIds.length : 0;
  if (target === "none") return count === 0;
  if (target === "character") return count === 1;
  if (target === "characters") return count >= 1;
  return false;
}
