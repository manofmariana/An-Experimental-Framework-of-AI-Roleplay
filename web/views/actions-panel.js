/**
 * 游玩页动作面板 view（折叠 details）：可见动作列表 + 目标选择 + 清除选择 + 面板错误行。
 *
 * 面板不再发送任何命令，也不"执行"动作：它把执行者作用域内的一条动作定义**附加到本次行动**
 * （DecisionPackage.markers 的唯一 action 标记，按动作名指定），由 play.js 在主发送时并入决策包。
 *
 * 数据源与状态所有权：
 * - 动作集合 = GET /api/actions 的 {actions}（后端已按玩家作用域过滤：公共可见 ∪ 自己的私有）；
 * - 角色/phase/action_used/待发标记 = 注入的 getState / getMarkers（store 与输入区只读口）；
 * - 局部态 = 当前选中动作名（作用域内唯一）+ 已选目标（切换动作清空）+ 面板错误行。
 *
 * 可用性（判据在 actions-panel-model）：仅玩家回合、非 interrupted、未 action_used、
 * 无流式在途、无突发评估挂起，且输入区未选 leave/contact/recall/confirm（与 action 互斥）。
 * 选中/清除经 onSelectionChange 通知编排层，用于反向禁用输入区的冲突标记按钮。
 */
import {
  actionEntries,
  actionPanelAvailability,
  buildActionMarker,
  characterChoices,
  playerCidOf,
  targetSelectionValid,
} from "./actions-panel-model.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {() => any} deps.getState store 只读口
 * @param {() => readonly object[]} [deps.getMarkers] 输入区当前待发标记（互斥判定）
 * @param {(selected: boolean) => void} [deps.onSelectionChange] 选中态变化（编排层联动输入区）
 */
export function createActionsPanel({ el, getState, getMarkers, onSelectionChange }) {
  /** 可见动作定义数组（GET /api/actions 的 actions 原样）。 */
  let actions = null;
  /** 当前选中动作名（null = 未附加动作）。 */
  let selectedName = null;
  /** 当前选中动作的目标 CID（切换动作清空）。 */
  let selectedTargets = [];
  /** 面板错误行。 */
  let error = "";

  const root = el("details", "actions-panel");
  const summary = el("summary", null, "动作");
  const body = el("div", "actions-body");
  root.append(summary, body);

  function currentMarkers() {
    return typeof getMarkers === "function" ? getMarkers() : [];
  }

  function notify() {
    if (typeof onSelectionChange === "function") onSelectionChange(selectedName !== null);
  }

  function entries() {
    return actionEntries(actions);
  }

  function selectedDefinition() {
    if (selectedName === null) return undefined;
    return entries().find((definition) => definition.name === selectedName);
  }

  function renderTargetControl(definition, availability) {
    const wrap = el("div", "action-targets");
    if (selectedName !== definition.name || !availability.enabled) return wrap;
    const choices = characterChoices(getState().characters);
    if (definition.target === "single") {
      const select = document.createElement("select");
      const blank = el("option", null, "— 选择目标 —");
      blank.value = "";
      select.appendChild(blank);
      for (const choice of choices) {
        const option = el("option", null, choice.isPlayer ? `${choice.name}（你）` : choice.name);
        option.value = choice.cid;
        if (selectedTargets[0] === choice.cid) option.selected = true;
        select.appendChild(option);
      }
      select.onchange = () => {
        selectedTargets = select.value === "" ? [] : [select.value];
        render();
      };
      wrap.appendChild(select);
      return wrap;
    }
    // group：checkbox 多选
    if (choices.length === 0) {
      wrap.appendChild(el("span", "muted", "（角色表为空）"));
      return wrap;
    }
    for (const choice of choices) {
      const label = el("label", "action-target");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = choice.cid;
      box.checked = selectedTargets.includes(choice.cid);
      box.onchange = () => {
        const next = new Set(selectedTargets);
        if (box.checked) next.add(choice.cid);
        else next.delete(choice.cid);
        selectedTargets = [...next];
        render();
      };
      label.append(box, document.createTextNode(choice.isPlayer ? `${choice.name}（你）` : choice.name));
      wrap.appendChild(label);
    }
    return wrap;
  }

  function renderAction(definition, availability) {
    const block = el("div", selectedName === definition.name ? "action-block selected" : "action-block");
    const head = el("label", "action-head");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "action-marker-select";
    radio.checked = selectedName === definition.name;
    radio.disabled = !availability.enabled;
    radio.onchange = () => {
      if (!radio.checked) return;
      if (selectedName !== definition.name) selectedTargets = [];
      selectedName = definition.name;
      error = "";
      notify();
      render();
    };
    head.append(radio, el("span", "action-name", definition.name));
    block.appendChild(head);
    block.appendChild(el("div", "action-desc muted", definition.description));
    block.appendChild(renderTargetControl(definition, availability));

    if (selectedName === definition.name && availability.enabled) {
      const targetValid = targetSelectionValid(definition.target, selectedTargets);
      block.appendChild(
        el(
          "div",
          "action-hint muted",
          targetValid
            ? "已附加到本次行动：发送时随决策包提交"
            : definition.target === "single"
              ? "请选择恰好 1 个目标"
              : "请至少选择 1 个目标",
        ),
      );
    }
    return block;
  }

  function render() {
    body.textContent = "";
    const state = getState();
    const playerCid = playerCidOf(state.characters);
    const availability = actionPanelAvailability(state, playerCid, { markers: currentMarkers() });
    body.appendChild(
      el(
        "div",
        "action-status muted",
        availability.enabled
          ? "选择一条动作附加到本次行动（至多一个；目标齐全后随发送提交）"
          : availability.reason,
      ),
    );
    if (actions === null) {
      body.appendChild(el("div", "muted", "（动作载入中…）"));
    } else {
      const list = entries();
      if (list.length === 0) body.appendChild(el("div", "muted", "（当前没有可用动作）"));
      for (const definition of list) {
        body.appendChild(renderAction(definition, availability));
      }
      if (selectedName !== null && availability.enabled) {
        const clear = el("button", "act action-clear", "清除动作选择");
        clear.type = "button";
        clear.onclick = () => {
          selectedName = null;
          selectedTargets = [];
          error = "";
          notify();
          render();
        };
        body.appendChild(clear);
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
    /** 动作定义数组整体替换（GET 后调用）；选中按集合剪枝。 */
    setActions(nextActions) {
      actions = Array.isArray(nextActions) ? nextActions : [];
      if (selectedName !== null && selectedDefinition() === undefined) {
        selectedName = null;
        selectedTargets = [];
        notify();
      }
      error = "";
      render();
    },
    /** 面板级错误（动作列表取数失败等）。 */
    setError(text) {
      error = text;
      render();
    },
    /** 会话切换：清空选中/错误/待取状态，等待重新取数。 */
    reset() {
      actions = null;
      selectedName = null;
      selectedTargets = [];
      error = "";
      notify();
      render();
    },
    /** 可用性/待发标记/角色表重渲（transition/streaming 后调用；不清选中）。 */
    refresh() {
      render();
    },
    /** 是否有选中的动作（含目标未选全的状态：编排层据此阻止发送）。 */
    hasSelection() {
      return selectedName !== null;
    },
    /** 当前 selection 的 action 标记（无选择或目标不合法 = null）。 */
    getMarker() {
      const definition = selectedDefinition();
      if (definition === undefined) return null;
      return buildActionMarker(definition.name, definition.target, selectedTargets);
    },
    /** 发送成功后清空选择（发送失败由编排层保留）。 */
    resetAfterSend() {
      selectedName = null;
      selectedTargets = [];
      notify();
      render();
    },
  };
}
