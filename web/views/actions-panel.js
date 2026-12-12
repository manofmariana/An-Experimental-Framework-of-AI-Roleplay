/**
 * 游玩页动作面板 view：可见动作列表 + 目标选择 + 清除选择 + 面板错误行。
 *
 * 面板不是"执行"动作：它把执行者作用域内的一条动作定义附加到本次行动
 * （DecisionPackage.markers 的唯一 action 标记，按动作名指定），由 play.js 在主发送时并入决策包。
 *
 * 两种宿主形态：
 * - 默认：`<details class="actions-panel">` 折叠面板；
 * - embedded：`<div class="actions-popover-content">`，直接放进 Composer 的动作浮层，
 *   标题行显示动作数/选中摘要并在右侧给出清除选择，说明行随可用性变化；动作列表为
 *   自适应多列网格，不嵌套 details。
 *
 * 数据源与状态所有权：
 * - 动作集合 = store 的角色注入投影 actorView.actions.available（后端已按玩家作用域过滤：
 *   公共可见 ∪ 自己的私有；编排层在每次快照/增量后同步喂入）；
 * - 角色候选 = actorView.actions.targetCandidates；phase/action_used/待发标记 = 注入的
 *   getState / getMarkers（store 与输入区只读口）；
 * - 局部态 = 当前选中动作名（作用域内唯一）+ 已选目标（切换动作清空）+ 面板错误行。
 *
 * 可用性（判据在 actions-panel-model）：仅玩家回合、非 interrupted、未 action_used、
 * 无流式在途、无突发评估挂起，且输入区未选 leave/contact/confirm（与 action 互斥）。
 * 选中/清除经 onSelectionChange 通知编排层，用于反向禁用输入区的冲突标记按钮。
 */
import {
  actionEntries,
  actionPanelAvailability,
  actionTargetChoices,
  buildActionMarker,
  targetSelectionValid,
} from "./actions-panel-model.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {() => any} deps.getState store 只读口
 * @param {() => readonly object[]} [deps.getMarkers] 输入区当前待发标记（互斥判定）
 * @param {(selected: boolean) => void} [deps.onSelectionChange] 选中态变化（编排层联动输入区）
 * @param {boolean} [deps.embedded] true = 浮层内嵌形态（无 details 外壳）
 */
export function createActionsPanel({ el, getState, getMarkers, onSelectionChange, embedded = false }) {
  /** 可见动作定义数组（投影的 actions.available 原样）。 */
  let actions = null;
  /** 当前选中动作名（null = 未附加动作）。 */
  let selectedName = null;
  /** 当前选中动作的目标 CID（切换动作清空）。 */
  let selectedTargets = [];
  /** 面板错误行。 */
  let error = "";

  const inPopover = embedded === true;
  const root = inPopover ? el("div", "actions-popover-content") : el("details", "actions-panel");
  const head = inPopover ? el("div", "actions-popover-head") : null;
  const headRow = inPopover ? el("div", "actions-popover-head-row") : null;
  const title = inPopover ? el("div", "actions-popover-title") : null;
  const headActions = inPopover ? el("div", "actions-popover-actions") : null;
  const statusLine = inPopover ? el("div", "actions-popover-status muted") : null;
  const summary = inPopover ? null : el("summary", null, "动作");
  const body = el("div", "actions-body");
  if (inPopover && head !== null && headRow !== null) {
    headRow.append(title, headActions);
    head.append(headRow, statusLine);
    root.append(head, body);
  } else {
    root.append(summary, body);
  }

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

  function targetChoiceLabel(choice) {
    const base = choice.isPlayer ? `${choice.name}（你）` : choice.name;
    return choice.alive === false ? `${base}（已死亡）` : base;
  }

  /** 剔除不再匹配当前动作 target_alive 模式或已不在候选中的已选目标。 */
  function pruneSelectedTargets() {
    if (selectedTargets.length === 0) return false;
    const definition = selectedDefinition();
    if (definition === undefined) {
      selectedTargets = [];
      return true;
    }
    const allowed = new Set(actionTargetChoices(getState(), definition).map((choice) => choice.cid));
    const filtered = selectedTargets.filter((cid) => allowed.has(cid));
    if (filtered.length === selectedTargets.length) return false;
    selectedTargets = filtered;
    return true;
  }

  function renderTargetControl(definition, availability) {
    const wrap = el("div", "action-targets");
    if (selectedName !== definition.name || !availability.enabled) return wrap;
    const choices = actionTargetChoices(getState(), definition);
    if (definition.group === false) {
      const select = document.createElement("select");
      const blank = el("option", null, "— 选择目标 —");
      blank.value = "";
      select.appendChild(blank);
      for (const choice of choices) {
        const option = el("option", null, targetChoiceLabel(choice));
        option.value = choice.cid;
        if (selectedTargets[0] === choice.cid) option.selected = true;
        select.appendChild(option);
      }
      select.onchange = () => {
        selectedTargets = select.value === "" ? [] : [select.value];
        notify();
        render();
      };
      wrap.appendChild(select);
      return wrap;
    }
    // group：checkbox 多选
    if (choices.length === 0) {
      wrap.appendChild(el("span", "muted", "（无目标候选）"));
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
        notify();
        render();
      };
      label.append(box, document.createTextNode(targetChoiceLabel(choice)));
      wrap.appendChild(label);
    }
    return wrap;
  }

  function renderAction(definition, availability) {
    const block = el("div", selectedName === definition.name ? "action-block selected" : "action-block");
    const headRow = el("label", "action-head");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "action-marker-select";
    radio.checked = selectedName === definition.name;
    radio.disabled = !availability.enabled;
    radio.onchange = () => {
      if (!radio.checked) return;
      if (selectedName !== definition.name) selectedTargets = [];
      selectedName = definition.name;
      pruneSelectedTargets();
      error = "";
      notify();
      render();
    };
    headRow.append(radio, el("span", "action-name", definition.name));
    block.appendChild(headRow);
    block.appendChild(el("div", "action-desc muted", definition.description));
    block.appendChild(renderTargetControl(definition, availability));

    if (selectedName === definition.name && availability.enabled) {
      const targetValid = targetSelectionValid(definition.group, selectedTargets);
      block.appendChild(
        el(
          "div",
          "action-hint muted",
          targetValid
            ? "已附加到本次行动：发送时随决策包提交"
            : definition.group === false
              ? "请选择恰好 1 个目标"
              : "请至少选择 1 个目标",
        ),
      );
    }
    return block;
  }

  /** 标题文案：已选动作优先（折叠也能一眼看到附加了什么），否则给动作条数。 */
  function summaryLabel() {
    if (selectedName !== null) return `动作 · 已选：${selectedName}`;
    const list = entries();
    if (list.length > 0) return `动作（${list.length}）`;
    return "动作";
  }

  /** 清除选中动作与目标（不清动作目录与错误以外状态），并通知编排层。 */
  function clearSelection() {
    selectedName = null;
    selectedTargets = [];
    error = "";
    notify();
    render();
  }

  /** 清除选择按钮：浮层态收进标题行右侧，折叠态留在列表尾部。 */
  function clearButton(label, className) {
    const clear = el("button", className, label);
    clear.type = "button";
    clear.onclick = () => clearSelection();
    return clear;
  }

  /** 当前选中摘要：未选中 = null；text 形如「重击 → C1002」或「重击（请选择目标）」。 */
  function getSelectedSummary() {
    const definition = selectedDefinition();
    if (definition === undefined) return null;
    const valid = targetSelectionValid(definition.group, selectedTargets);
    return {
      name: definition.name,
      valid,
      text: valid
        ? `${definition.name} → ${selectedTargets.join("、")}`
        : `${definition.name}（请选择目标）`,
    };
  }

  function render() {
    body.textContent = "";
    const state = getState();
    const availability = actionPanelAvailability(state, { markers: currentMarkers() });
    if (inPopover) {
      if (title !== null) title.textContent = summaryLabel();
      if (headActions !== null) {
        headActions.textContent = "";
        headActions.appendChild(
          selectedName !== null
            ? clearButton("清除选择", "act action-clear actions-popover-clear")
            : el("span", "actions-popover-note muted", "未选择"),
        );
      }
      if (statusLine !== null) {
        statusLine.textContent = availability.enabled
          ? "选择一条动作附加到本次行动（至多一个；目标齐全后随发送提交）"
          : availability.reason;
        statusLine.classList.toggle("is-blocked", !availability.enabled);
      }
    } else if (summary !== null) {
      summary.textContent = summaryLabel();
      body.appendChild(
        el(
          "div",
          "action-status muted",
          availability.enabled
            ? "选择一条动作附加到本次行动（至多一个；目标齐全后随发送提交）"
            : availability.reason,
        ),
      );
    }
    if (actions === null) {
      body.appendChild(el("div", "muted", "（动作载入中…）"));
    } else {
      const list = entries();
      if (list.length === 0) body.appendChild(el("div", "muted", "（当前没有可用动作）"));
      for (const definition of list) {
        body.appendChild(renderAction(definition, availability));
      }
      if (!inPopover && selectedName !== null && availability.enabled) {
        body.appendChild(clearButton("清除动作选择", "act action-clear"));
      }
    }
    if (error !== "") body.appendChild(el("div", "of-banner of-banner--error action-status line-error", error));
  }

  return {
    /** 挂载：返回面板根元素（编排层 append 到页面或浮层）。 */
    mount() {
      render();
      return root;
    },
    /** 动作定义数组整体替换（投影同步时调用）；选中按集合剪枝。 */
    setActions(nextActions) {
      actions = Array.isArray(nextActions) ? nextActions : [];
      let changed = false;
      if (selectedName !== null && selectedDefinition() === undefined) {
        selectedName = null;
        selectedTargets = [];
        changed = true;
      } else if (pruneSelectedTargets()) {
        changed = true;
      }
      if (changed) notify();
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
      if (pruneSelectedTargets()) notify();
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
      return buildActionMarker(definition.name, definition.group, selectedTargets);
    },
    /** 发送成功后清空选择（发送失败由编排层保留）。 */
    resetAfterSend() {
      selectedName = null;
      selectedTargets = [];
      notify();
      render();
    },
    /** 清空当前选中动作与目标，重渲并通知编排层（false）。 */
    clearSelection,
    /** 未选中 = null；已选中 = {name, valid, text}（text 给 Composer 摘要 chip）。 */
    getSelectedSummary,
  };
}
