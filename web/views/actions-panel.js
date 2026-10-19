/**
 * 游玩页动作面板 view（折叠 details）：动作定义列表 + 目标选择 + 执行按钮 + 面板错误行。
 *
 * 数据源与状态所有权：
 * - 动作定义 = 编排层 GET /api/actions 后经 setActions 注入（本 view 不取数）；
 * - 角色/phase/action_used = 注入的 getState（store 只读口），每次 render 现取；
 * - 局部态仅「每个动作已选目标」（Map<actionId, cid[]>）与错误行；runId 变化由编排层
 *   调 reset() 清空后重新取数。
 *
 * 可用性（判据在 actions-panel-model）：仅玩家回合、非 interrupted、本回合未 action_used、
 * 无流式在途时可执行；否则按钮禁用并在面板顶部显示原因（等待角色/GM/正文、已用过等）。
 * 目标形态：none = 无目标；character = 单选下拉；characters = checkbox 多选；
 * 候选 = 当前角色表全部角色（含玩家自己，允许以自身为目标）。
 * 执行走 perform_action 命令；发送中禁用，失败错误落面板错误行。
 */
import { actionPanelAvailability, characterChoices, playerCidOf, targetSelectionValid } from "./actions-panel-model.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {() => any} deps.getState store 只读口
 * @param {(type: string, fields?: object) => Promise<any>} deps.sendCommand 命令通道（精确应答）
 */
export function createActionsPanel({ el, getState, sendCommand }) {
  /** 动作定义表（GET /api/actions 的 actions 原样）。 */
  let actions = null;
  /** 每个动作已选目标（actionId → cid[]）。 */
  const selected = new Map();
  /** 发送中的 actionId（非空 = 全部执行钮禁用）。 */
  let pending = null;
  /** 面板错误行。 */
  let error = "";

  const root = el("details", "actions-panel");
  const summary = el("summary", null, "动作");
  const body = el("div", "actions-body");
  root.append(summary, body);

  function renderTargetControl(actionId, definition, availability) {
    const wrap = el("div", "action-targets");
    if (definition.target === "none") {
      wrap.appendChild(el("span", "muted", "无目标"));
      return wrap;
    }
    const choices = characterChoices(getState().characters);
    const chosen = selected.get(actionId) ?? [];
    if (definition.target === "character") {
      const select = document.createElement("select");
      const blank = el("option", null, "— 选择目标 —");
      blank.value = "";
      select.appendChild(blank);
      for (const choice of choices) {
        const option = el("option", null, choice.isPlayer ? `${choice.name}（你）` : choice.name);
        option.value = choice.cid;
        if (chosen[0] === choice.cid) option.selected = true;
        select.appendChild(option);
      }
      select.disabled = pending !== null;
      select.onchange = () => {
        if (select.value === "") selected.delete(actionId);
        else selected.set(actionId, [select.value]);
        render();
      };
      wrap.appendChild(select);
      return wrap;
    }
    // characters：checkbox 多选
    if (choices.length === 0) {
      wrap.appendChild(el("span", "muted", "（角色表为空）"));
      return wrap;
    }
    for (const choice of choices) {
      const label = el("label", "action-target");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = choice.cid;
      box.checked = chosen.includes(choice.cid);
      box.disabled = pending !== null;
      box.onchange = () => {
        const next = new Set(selected.get(actionId) ?? []);
        if (box.checked) next.add(choice.cid);
        else next.delete(choice.cid);
        if (next.size === 0) selected.delete(actionId);
        else selected.set(actionId, [...next]);
        render();
      };
      label.append(box, document.createTextNode(choice.isPlayer ? `${choice.name}（你）` : choice.name));
      wrap.appendChild(label);
    }
    return wrap;
  }

  function renderAction(actionId, definition, availability) {
    const block = el("div", "action-block");
    block.appendChild(el("div", "action-name", definition.name));
    block.appendChild(el("div", "action-desc muted", definition.description));

    const target = renderTargetControl(actionId, definition, availability);
    block.appendChild(target);

    const row = el("div", "action-row");
    const chosen = selected.get(actionId) ?? [];
    const valid =
      availability.enabled && targetSelectionValid(definition.target, chosen) && pending === null;
    const run = el("button", "act", pending === actionId ? "执行中…" : "执行");
    run.disabled = !valid;
    if (!availability.enabled) run.title = availability.reason;
    else if (!targetSelectionValid(definition.target, chosen)) {
      run.title = definition.target === "character" ? "请选择恰好 1 个目标" : "请至少选择 1 个目标";
    }
    run.onclick = () => {
      const targetIds = definition.target === "none" ? [] : [...(selected.get(actionId) ?? [])];
      pending = actionId;
      error = "";
      render();
      const fields = definition.target === "none" ? { actionId } : { actionId, targetIds };
      sendCommand("perform_action", fields)
        .then(() => {
          selected.delete(actionId);
        })
        .catch((err) => {
          error = `${definition.name}：${err.message}`;
        })
        .finally(() => {
          pending = null;
          render();
        });
    };
    row.appendChild(run);
    block.appendChild(row);
    return block;
  }

  function render() {
    body.textContent = "";
    const state = getState();
    const playerCid = playerCidOf(state.characters);
    const availability = actionPanelAvailability(state, playerCid);
    body.appendChild(
      el(
        "div",
        "action-status muted",
        availability.enabled ? "本回合可执行一次动作" : availability.reason,
      ),
    );
    if (actions === null) {
      body.appendChild(el("div", "muted", "（动作载入中…）"));
    } else {
      const entries = Object.entries(actions);
      if (entries.length === 0) body.appendChild(el("div", "muted", "（当前没有可用动作）"));
      for (const [actionId, definition] of entries) {
        body.appendChild(renderAction(actionId, definition, availability));
      }
    }
    if (error !== "") body.appendChild(el("div", "line-error", error));
  }

  return {
    /** 挂载：返回面板根元素（编排层 append 到页面）。 */
    mount() {
      render();
      return root;
    },
    /** 动作定义整体替换（GET 后调用）；已选目标按现存动作 ID 剪枝。 */
    setActions(next) {
      actions = next !== null && typeof next === "object" ? next : {};
      for (const actionId of [...selected.keys()]) {
        if (!(actionId in actions)) selected.delete(actionId);
      }
      error = "";
      render();
    },
    /** 面板级错误（动作列表取数失败等）。 */
    setError(text) {
      error = text;
      render();
    },
    /** 会话切换：清空选中/错误/待发状态，等待重新取数。 */
    reset() {
      actions = null;
      selected.clear();
      pending = null;
      error = "";
      render();
    },
    /** 可用性/目标候选重渲（transition/streaming 后调用；不清选中）。 */
    refresh() {
      render();
    },
  };
}
