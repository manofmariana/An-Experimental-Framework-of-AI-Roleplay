/**
 * 游玩页动作面板 view：可见动作列表 + 目标选择 + 数据条目选择器 + 清除选择 + 面板错误行。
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
 * - 角色候选 = actorView.actions.targetCandidates；选择器候选 =
 *   actorView.actions.selectorCandidates（动作名 → 选择器名 → [{key, label}]）；
 *   phase/action_used/待发标记 = 注入的 getState / getMarkers（store 与输入区只读口）；
 * - 局部态 = 当前选中动作名（作用域内唯一）+ 已选目标（切换动作清空）+
 *   已选选择器（切换动作清空，候选刷新剔除失效键）+ 面板错误行。
 *
 * 可用性（判据在 actions-panel-model）：仅玩家回合、非 interrupted、无流式在途、
 * 无突发评估挂起，且输入区未选 leave/contact/confirm（与 action 互斥）。本回合已用过
 * 动作时，存在不占行动槽的动作则面板保持可用，耗槽动作逐条置灰并标示原因；
 * 只有全部可用动作都占槽（或无可用动作）时面板整体才显示已使用过动作。
 *
 * 选中/清除经 onSelectionChange 通知编排层，用于反向禁用输入区的冲突标记按钮。
 */
import {
  actionEntries,
  actionItemAvailability,
  actionPanelAvailability,
  actionRequiresTarget,
  actionSelectorChoices,
  actionSelectorSpecs,
  actionTargetChoices,
  buildActionMarker,
  selectorSelectionValid,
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
  /** 当前选中动作的选择器选择：selectorName → key（切换动作清空）。 */
  let selectedSelections = {};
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
    let base = choice.isPlayer ? `${choice.name}（你）` : choice.name;
    if (choice.unitTier === "secondary") {
      if (typeof choice.unitCount === "number" && choice.unitCount > 1) {
        base = `${base} ×${choice.unitCount}`;
      } else {
        base = `${base}（次级）`;
      }
    }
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
    if (!actionRequiresTarget(definition)) {
      selectedTargets = [];
      return true;
    }
    const allowed = new Set(actionTargetChoices(getState(), definition).map((choice) => choice.cid));
    const filtered = selectedTargets.filter((cid) => allowed.has(cid));
    if (filtered.length === selectedTargets.length) return false;
    selectedTargets = filtered;
    return true;
  }

  /** 剔除已不在当前动作最新选择器候选中的已选 key（含已不存在的选择器名）。 */
  function pruneSelectedSelections() {
    const previousKeys = Object.keys(selectedSelections);
    if (previousKeys.length === 0 && selectedName === null) return false;
    const definition = selectedDefinition();
    const specs = definition === undefined ? [] : actionSelectorSpecs(definition);
    const next = {};
    let changed = false;
    for (const spec of specs) {
      const selected = selectedSelections[spec.name];
      if (typeof selected !== "string" || selected === "") continue;
      const choices = actionSelectorChoices(getState(), definition, spec.name);
      if (choices.some((choice) => choice.key === selected)) next[spec.name] = selected;
      else changed = true;
    }
    if (Object.keys(next).length !== previousKeys.length) changed = true;
    if (!changed) {
      for (const key of previousKeys) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) {
          changed = true;
          break;
        }
      }
    }
    if (changed) selectedSelections = next;
    return changed;
  }

  /** 缺失/非法的必选选择器可读标签（空数组 = 选择器齐全）。 */
  function missingSelectorLabels(definition) {
    const missing = [];
    for (const spec of actionSelectorSpecs(definition)) {
      const selected = selectedSelections[spec.name];
      const choices = actionSelectorChoices(getState(), definition, spec.name);
      const valid = typeof selected === "string" && choices.some((choice) => choice.key === selected);
      if (valid) continue;
      if (spec.required === false && (selected === undefined || selected === null || selected === "")) continue;
      const label = typeof spec.label === "string" && spec.label !== "" ? spec.label : spec.name;
      missing.push(choices.length === 0 ? `${label}（无可用条目）` : label);
    }
    return missing;
  }

  function selectionValidity(definition) {
    const requiresTarget = actionRequiresTarget(definition);
    const targetValid = targetSelectionValid(definition.group, selectedTargets, requiresTarget);
    const selectorsValid = selectorSelectionValid(getState(), definition, selectedSelections);
    return { requiresTarget, targetValid, selectorsValid, valid: targetValid && selectorsValid };
  }

  function renderTargetControl(definition) {
    const wrap = el("div", "action-targets");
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
      select.value = selectedTargets[0] ?? "";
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

  /** 选择器下拉区：每个 selector 一个标签 + 下拉（空候选显示提示，不渲染空下拉）。 */
  function renderSelectorControls(definition) {
    const specs = actionSelectorSpecs(definition);
    if (specs.length === 0) return null;
    const wrap = el("div", "action-selectors");
    for (const spec of specs) {
      const labelText = typeof spec.label === "string" && spec.label !== "" ? spec.label : spec.name;
      const row = el("label", "action-selector");
      row.appendChild(el("span", "action-selector-label", labelText));
      const choices = actionSelectorChoices(getState(), definition, spec.name);
      if (choices.length === 0) {
        row.appendChild(el("span", "action-selector-empty muted", "（无可用条目）"));
        wrap.appendChild(row);
        continue;
      }
      const select = document.createElement("select");
      select.className = "action-selector-select";
      const blank = el("option", null, "— 请选择 —");
      blank.value = "";
      select.appendChild(blank);
      for (const choice of choices) {
        const option = el("option", null, choice.label);
        option.value = choice.key;
        if (selectedSelections[spec.name] === choice.key) option.selected = true;
        select.appendChild(option);
      }
      const current = selectedSelections[spec.name];
      select.value = typeof current === "string" ? current : "";
      select.onchange = () => {
        if (select.value === "") delete selectedSelections[spec.name];
        else selectedSelections[spec.name] = select.value;
        notify();
        render();
      };
      row.appendChild(select);
      wrap.appendChild(row);
    }
    return wrap;
  }

  function renderAction(definition, state, availability) {
    const itemAvailability = actionItemAvailability(state, definition, { markers: currentMarkers() });
    const classes = ["action-block"];
    if (selectedName === definition.name) classes.push("selected");
    if (!itemAvailability.enabled) classes.push("is-disabled");
    const block = el("div", classes.join(" "));
    const headRow = el("label", "action-head");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "action-marker-select";
    radio.checked = selectedName === definition.name;
    radio.disabled = !itemAvailability.enabled;
    radio.onchange = () => {
      if (!radio.checked) return;
      if (selectedName !== definition.name) {
        selectedTargets = [];
        selectedSelections = {};
      }
      selectedName = definition.name;
      pruneSelectedTargets();
      pruneSelectedSelections();
      error = "";
      notify();
      render();
    };
    headRow.append(radio, el("span", "action-name", definition.name));
    if (definition.consumes_action_slot === false) {
      headRow.appendChild(el("span", "action-badge action-badge--free", "不占槽"));
    }
    if (definition.requires_target === false) {
      headRow.appendChild(el("span", "action-badge action-badge--no-target", "无目标"));
    }
    block.appendChild(headRow);
    block.appendChild(el("div", "action-desc muted", definition.description));
    if (availability.enabled && !itemAvailability.enabled && itemAvailability.reason !== "") {
      block.appendChild(el("div", "action-disabled-reason muted", itemAvailability.reason));
    }

    const selectedHere = selectedName === definition.name && itemAvailability.enabled;
    if (selectedHere) {
      if (actionRequiresTarget(definition)) block.appendChild(renderTargetControl(definition));
      const selectorControls = renderSelectorControls(definition);
      if (selectorControls !== null) block.appendChild(selectorControls);
      const validity = selectionValidity(definition);
      const missingSelectors = missingSelectorLabels(definition);
      let hint = "已附加到本次行动：发送时随决策包提交";
      if (!validity.targetValid) {
        hint = definition.group === false ? "请选择恰好 1 个目标" : "请至少选择 1 个目标";
      } else if (missingSelectors.length > 0) {
        hint = `请选择数据条目：${missingSelectors.join("、")}`;
      }
      block.appendChild(el("div", "action-hint muted", hint));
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

  /** 说明行文案：面板不可用给原因；已用过动作且仍有不占槽动作时提示可选项范围。 */
  function statusHint(state, availability) {
    if (!availability.enabled) return availability.reason;
    if (state?.actorView?.actions?.used === true) {
      return "本回合已使用过动作：仅可选择不占槽动作（条件齐全后随发送提交）";
    }
    return "选择一条动作附加到本次行动（至多一个；目标齐全后随发送提交）";
  }

  /** 清除选中动作、目标与选择器（不清动作目录与错误以外状态），并通知编排层。 */
  function clearSelection() {
    selectedName = null;
    selectedTargets = [];
    selectedSelections = {};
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
    const validity = selectionValidity(definition);
    const missingSelectors = missingSelectorLabels(definition);
    const valid = validity.valid;
    let text;
    if (valid) {
      text = validity.requiresTarget ? `${definition.name} → ${selectedTargets.join("、")}` : `${definition.name}（无需目标）`;
    } else if (!validity.targetValid) {
      text = `${definition.name}（请选择目标）`;
    } else {
      text = `${definition.name}（请选择：${missingSelectors.join("、")}）`;
    }
    return { name: definition.name, valid, text };
  }

  function render() {
    body.textContent = "";
    pruneSelectedSelections();
    const state = getState();
    const availability = actionPanelAvailability(state, { markers: currentMarkers() });
    const hintText = statusHint(state, availability);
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
        statusLine.textContent = hintText;
        statusLine.classList.toggle("is-blocked", !availability.enabled);
      }
    } else if (summary !== null) {
      summary.textContent = summaryLabel();
      body.appendChild(el("div", "action-status muted", hintText));
    }
    if (actions === null) {
      body.appendChild(el("div", "muted", "（动作载入中…）"));
    } else {
      const list = entries();
      if (list.length === 0) body.appendChild(el("div", "muted", "（当前没有可用动作）"));
      for (const definition of list) {
        body.appendChild(renderAction(definition, state, availability));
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
    /** 动作定义数组整体替换（投影同步时调用）；选中按集合与候选剪枝。 */
    setActions(nextActions) {
      actions = Array.isArray(nextActions) ? nextActions : [];
      let changed = false;
      if (selectedName !== null && selectedDefinition() === undefined) {
        selectedName = null;
        selectedTargets = [];
        selectedSelections = {};
        changed = true;
      } else {
        if (pruneSelectedTargets()) changed = true;
        if (pruneSelectedSelections()) changed = true;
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
      selectedSelections = {};
      error = "";
      notify();
      render();
    },
    /** 可用性/待发标记/角色表/选择器候选刷新（transition/streaming 后调用；不清选中，剔除失效项）。 */
    refresh() {
      let changed = false;
      if (pruneSelectedTargets()) changed = true;
      if (pruneSelectedSelections()) changed = true;
      if (changed) notify();
      render();
    },
    /** 是否有选中的动作（含目标/选择器未选全的状态：编排层据此阻止发送）。 */
    hasSelection() {
      return selectedName !== null;
    },
    /** 当前 selection 的 action 标记（无选择、目标不合法或选择器未选齐 = null）。 */
    getMarker() {
      pruneSelectedSelections();
      const definition = selectedDefinition();
      if (definition === undefined) return null;
      return buildActionMarker(definition.name, definition.group, selectedTargets, {
        requiresTarget: actionRequiresTarget(definition),
        selections: { ...selectedSelections },
        selectorSpecs: actionSelectorSpecs(definition),
        state: getState(),
        actionDef: definition,
      });
    },
    /** 发送成功后清空选择（发送失败由编排层保留）。 */
    resetAfterSend() {
      selectedName = null;
      selectedTargets = [];
      selectedSelections = {};
      notify();
      render();
    },
    /** 清空当前选中动作、目标与选择器，重渲并通知编排层（false）。 */
    clearSelection,
    /** 未选中 = null；已选中 = {name, valid, text}（text 给 Composer 摘要 chip）。 */
    getSelectedSummary,
  };
}
