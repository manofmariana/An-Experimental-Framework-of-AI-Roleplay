/**
 * 世界页触发器主从分栏编辑器 DOM 层（el 注入，import 期零副作用，零 innerHTML）。
 *
 * 左栏：新建自定义触发器按钮 + 触发器列表（内置/自定义徽章、启用状态、选中高亮）。
 * 右栏：选中触发器详情——顶部标题/保存/重置/删除 + 原位反馈条，依次为基本信息、
 * 绑定轴、DNF 分支区与共享效果链。内置只读分支以 `.trigger-branch--readonly` 虚线边框
 * 与 `R` 徽章呈现，条件只读展示且不渲染删改控件；作者分支实线边框可增删条件与整支删除。
 * 内置效果前缀只读展示，尾部可追加额外效果（10 类效果各有表单）。
 *
 * 保存经注入的 onSave(payload) 返回值分流：成功标记已保存并展示提示（默认
 * 「已保存，修改在新会话生效」），失败（含后端 400 校验错误）原位展示错误且保留脏态。
 *
 * 句柄：{ root, load, isDirty, prefillForVariable, dispose }（另暴露 model/render/save）。
 */
import { createButton, createInput, createSelect } from "../ui/index.js";
import {
  TRIGGER_EFFECT_LABELS,
  TRIGGER_EFFECT_TYPES,
  TRIGGER_LIFECYCLE_LABELS,
  builtinEffectPrefixCount,
  createTriggersModel,
  isBuiltinTrigger,
  isReadonlyBranch,
} from "./triggers-model.js";

function confirmAction(message) {
  const ask = typeof globalThis.confirm === "function" ? globalThis.confirm : null;
  return ask === null ? true : ask(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function jsonOf(value, fallback) {
  if (value === undefined) return fallback;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return fallback;
  }
}

function effectSummary(effect) {
  try {
    return JSON.stringify(effect);
  } catch {
    return String(effect?.type ?? "");
  }
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(payload: object[]) => ({ok?: boolean, note?: string, error?: string}|void|Promise<...>)} [deps.onSave]
 */
export function createTriggersEditor({ el, onSave }) {
  const model = createTriggersModel(null);
  const root = el("div", "triggers-workbench");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "触发器编辑器");

  const side = el("aside", "triggers-side");
  const sideHead = el("div", "triggers-side-head");
  sideHead.appendChild(el("div", "trigger-side-title", "触发器"));
  const addBtn = createButton({
    el,
    label: "+ 新建触发器",
    variant: "secondary",
    size: "sm",
    title: "新建自定义触发器",
    onClick: () => {
      model.addCustomTrigger();
      setFeedback("", "");
      render();
    },
  });
  addBtn.classList.add("triggers-add");
  sideHead.appendChild(addBtn);
  const list = el("div", "triggers-list");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "触发器列表");
  side.append(sideHead, list);
  const detail = el("section", "triggers-detail");
  root.append(side, detail);

  let feedback = { tone: "", text: "" };
  let feedbackEl = null;
  let dirtyBadgeEl = null;
  let saveBtnEl = null;
  let resetBtnEl = null;
  let saving = false;
  let disposed = false;

  function syncSaveControls() {
    const dirty = model.isDirty();
    if (dirtyBadgeEl !== null) dirtyBadgeEl.hidden = !dirty;
    if (saveBtnEl !== null) {
      saveBtnEl.disabled = saving || !dirty;
      saveBtnEl.classList?.toggle?.("is-busy", saving);
    }
    if (resetBtnEl !== null) resetBtnEl.disabled = saving || !dirty;
  }

  function paintFeedback() {
    if (feedbackEl === null) return;
    feedbackEl.classList.remove("is-error", "is-success", "is-info");
    if (feedback.text === "") {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
      return;
    }
    feedbackEl.hidden = false;
    feedbackEl.classList.add(`is-${feedback.tone === "error" || feedback.tone === "success" ? feedback.tone : "info"}`);
    feedbackEl.setAttribute("role", feedback.tone === "error" ? "alert" : "status");
    feedbackEl.textContent = feedback.text;
  }

  function setFeedback(tone, text) {
    feedback = { tone: typeof tone === "string" ? tone : "", text: typeof text === "string" ? text : "" };
    paintFeedback();
  }

  function requireTriggerError(err) {
    setFeedback("error", err?.message ?? String(err));
  }

  function section(title) {
    const sec = el("section", "trigger-section");
    const head = el("div", "trigger-section-head");
    head.appendChild(el("h3", "trigger-section-title", title));
    sec.appendChild(head);
    return sec;
  }

  // -------------------------------------------------------------------------
  // 左侧列表
  // -------------------------------------------------------------------------

  function renderList() {
    const top = list.scrollTop;
    list.textContent = "";
    const items = model.getTriggers();
    if (items.length === 0) {
      list.appendChild(el("div", "triggers-list-empty muted", "（暂无触发器）"));
    }
    for (const trigger of items) {
      const builtin = isBuiltinTrigger(trigger);
      const active = trigger.id === model.getSelectedId();
      const item = el("button", active ? "trigger-item is-active" : "trigger-item");
      item.type = "button";
      item.setAttribute("aria-pressed", active ? "true" : "false");
      item.title = trigger.id;
      item.onclick = () => {
        model.select(trigger.id);
        setFeedback("", "");
        render();
      };
      const topRow = el("span", "trigger-item-top");
      const name = el("span", "trigger-item-name", trigger.name.trim() === "" ? "（未命名触发器）" : trigger.name);
      const badge = el(
        "span",
        builtin ? "trigger-badge trigger-badge--builtin" : "trigger-badge trigger-badge--custom",
        builtin ? "内置" : "自定义",
      );
      topRow.append(name, badge);
      const meta = el(
        "span",
        "trigger-item-meta",
        `${trigger.branches.length} 分支 · ${trigger.effects.length} 效果 · ${trigger.id || "（无 id）"}`,
      );
      const status = el(
        "span",
        trigger.enabled !== false ? "trigger-item-status is-on" : "trigger-item-status is-off",
        trigger.enabled !== false ? "启用" : "停用",
      );
      item.append(topRow, meta, status);
      list.appendChild(item);
    }
    list.scrollTop = top;
  }

  // -------------------------------------------------------------------------
  // 右侧详情：基本信息
  // -------------------------------------------------------------------------

  function renderBasicSection(trigger, builtin, refs) {
    const sec = section("基本信息");

    const nameInput = createInput({
      el,
      value: trigger.name,
      placeholder: "触发器名称",
      ariaLabel: "触发器名称",
      disabled: builtin,
      onInput: (value) => {
        if (builtin) return;
        try {
          model.setTriggerField(trigger.id, { name: value });
          refs.nameEl.textContent = String(value).trim() === "" ? "（未命名触发器）" : String(value);
          syncSaveControls();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    nameInput.classList.add("trigger-name-input");
    sec.appendChild(fieldRow(el, "名称", nameInput));

    const idInput = createInput({
      el,
      value: trigger.id,
      placeholder: "触发器 id（不以 sys_ 开头）",
      ariaLabel: "触发器 id",
      disabled: builtin,
      onChange: (value) => {
        if (builtin) return;
        try {
          model.setTriggerField(trigger.id, { id: value });
          refs.metaEl.textContent = trigger.id;
          setFeedback("", "");
          syncSaveControls();
        } catch (err) {
          idInput.value = trigger.id;
          requireTriggerError(err);
        }
      },
    });
    idInput.classList.add("trigger-id-input");
    sec.appendChild(fieldRow(el, "ID", idInput));

    const descriptionInput = createInput({
      el,
      type: "textarea",
      rows: 2,
      value: trigger.description ?? "",
      placeholder: "描述（可选，说明这条触发器做什么）",
      ariaLabel: "触发器描述",
      onInput: (value) => {
        try {
          model.setTriggerField(trigger.id, { description: value });
          syncSaveControls();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    descriptionInput.classList.add("trigger-description-input");
    sec.appendChild(fieldRow(el, "描述", descriptionInput));

    const enabledBox = el("input", "trigger-enabled-input");
    enabledBox.type = "checkbox";
    enabledBox.checked = trigger.enabled !== false;
    enabledBox.disabled = builtin;
    enabledBox.setAttribute("aria-label", "启用触发器");
    enabledBox.onchange = () => {
      try {
        model.setTriggerEnabled(trigger.id, enabledBox.checked === true);
        render();
      } catch (err) {
        enabledBox.checked = trigger.enabled !== false;
        requireTriggerError(err);
      }
    };
    const enabledLabel = el("label", "trigger-enabled-row");
    enabledLabel.append(enabledBox, el("span", "trigger-enabled-text", builtin ? "启用（内置恒启用）" : "启用"));
    sec.appendChild(enabledLabel);
    return sec;
  }

  function fieldRow(elFn, labelText, control, extraClass) {
    const row = elFn("label", extraClass ? `trigger-field ${extraClass}` : "trigger-field");
    row.appendChild(elFn("span", "trigger-field-label", labelText));
    row.appendChild(control);
    return row;
  }

  // -------------------------------------------------------------------------
  // 右侧详情：绑定轴
  // -------------------------------------------------------------------------

  function renderBindingsSection(trigger, builtin) {
    const sec = section("绑定轴");
    sechint(sec, "外层变量源：每条绑定把一个变量名映射到数组/字典来源；无绑定则全局单次求值。");
    const bindingsBox = el("div", "trigger-bindings");
    if (trigger.bindings.length === 0) {
      bindingsBox.appendChild(el("span", "muted", "（无绑定：单次全局求值）"));
    }
    if (builtin) {
      sec.appendChild(el("div", "trigger-section-note muted", "内置触发器的绑定轴受保护，不可修改。"));
      for (const binding of trigger.bindings) {
        const row = el("div", "trigger-binding trigger-binding--readonly");
        row.appendChild(el("span", "trigger-binding-var", binding.var));
        row.appendChild(el("span", "trigger-binding-source", binding.source));
        bindingsBox.appendChild(row);
      }
      sec.appendChild(bindingsBox);
      return sec;
    }
    trigger.bindings.forEach((binding, index) => {
      const row = el("div", "trigger-binding");
      const varInput = createInput({
        el,
        value: binding.var,
        placeholder: "变量名（如 c）",
        ariaLabel: `绑定变量名 ${index + 1}`,
        onInput: (value) => {
          try {
            model.updateBinding(trigger.id, index, { var: value });
            syncSaveControls();
          } catch (err) {
            requireTriggerError(err);
          }
        },
      });
      varInput.classList.add("trigger-binding-var-input");
      const sourceInput = createInput({
        el,
        value: binding.source,
        placeholder: "来源表达式（如 characters[*]）",
        ariaLabel: `绑定来源 ${index + 1}`,
        onInput: (value) => {
          try {
            model.updateBinding(trigger.id, index, { source: value });
            syncSaveControls();
          } catch (err) {
            requireTriggerError(err);
          }
        },
      });
      sourceInput.classList.add("trigger-binding-source-input");
      const remove = createButton({
        el,
        label: "×",
        variant: "ghost",
        size: "sm",
        title: "移除该绑定",
        ariaLabel: "移除该绑定",
        onClick: () => {
          try {
            model.removeBinding(trigger.id, index);
            render();
          } catch (err) {
            requireTriggerError(err);
          }
        },
      });
      remove.classList.add("trigger-binding-remove");
      row.append(varInput, sourceInput, remove);
      bindingsBox.appendChild(row);
    });
    const addBinding = createButton({
      el,
      label: "+ 添加绑定",
      variant: "ghost",
      size: "sm",
      title: "追加一条外层绑定轴",
      onClick: () => {
        try {
          model.addBinding(trigger.id, { var: "", source: "" });
          render();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    addBinding.classList.add("trigger-binding-add");
    sec.append(bindingsBox, addBinding);
    return sec;
  }

  function sechint(sec, text) {
    sec.appendChild(el("div", "trigger-section-note muted", text));
  }

  // -------------------------------------------------------------------------
  // 右侧详情：DNF 分支
  // -------------------------------------------------------------------------

  function renderBranchesSection(trigger) {
    const sec = section("触发条件（DNF）");
    sechint(sec, "分支之间是「或」，同一条分支内的条件是「且」；只读核心分支受保护，可追加作者平行分支。");
    const branchesBox = el("div", "trigger-branches");
    trigger.branches.forEach((branch, branchIndex) => {
      const readonly = isReadonlyBranch(branch);
      const card = el(
        "div",
        readonly ? "trigger-branch trigger-branch--readonly" : "trigger-branch trigger-branch--author",
      );
      const head = el("div", "trigger-branch-head");
      const titleWrap = el("div", "trigger-branch-title");
      if (readonly) titleWrap.appendChild(el("span", "trigger-branch-badge", "R"));
      titleWrap.appendChild(
        el("span", "trigger-branch-label", readonly ? "内置只读分支" : `作者分支 ${branchIndex + 1}`),
      );
      if (typeof branch.id === "string" && branch.id !== "") {
        titleWrap.appendChild(el("span", "trigger-branch-id", branch.id));
      }
      head.appendChild(titleWrap);
      if (!readonly) {
        const removeBranch = createButton({
          el,
          label: "删除分支",
          variant: "ghost",
          size: "sm",
          title: trigger.branches.length <= 1 ? "至少保留一个分支" : "删除该分支",
          disabled: trigger.branches.length <= 1,
          onClick: () => {
            if (trigger.branches.length <= 1) return;
            try {
              model.removeBranch(trigger.id, branchIndex);
              setFeedback("", "");
              render();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        removeBranch.classList.add("trigger-branch-remove");
        head.appendChild(removeBranch);
      }
      card.appendChild(head);

      const conditionsBox = el("div", "trigger-conditions");
      branch.conditions.forEach((condition, conditionIndex) => {
        if (readonly) {
          conditionsBox.appendChild(
            el("div", "trigger-condition trigger-condition--readonly", condition),
          );
          return;
        }
        const row = el("div", "trigger-condition");
        const input = createInput({
          el,
          value: condition,
          placeholder: '条件表达式（如 world.weather == "雨"）',
          ariaLabel: `第 ${branchIndex + 1} 条分支第 ${conditionIndex + 1} 个条件`,
          onInput: (value) => {
            try {
              model.updateCondition(trigger.id, branchIndex, conditionIndex, value);
              syncSaveControls();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        input.classList.add("trigger-condition-input");
        const removeCondition = createButton({
          el,
          label: "×",
          variant: "ghost",
          size: "sm",
          title: branch.conditions.length <= 1 ? "分支至少需要一个条件" : "删除该条件",
          ariaLabel: "删除该条件",
          disabled: branch.conditions.length <= 1,
          onClick: () => {
            if (branch.conditions.length <= 1) return;
            try {
              model.removeCondition(trigger.id, branchIndex, conditionIndex);
              render();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        removeCondition.classList.add("trigger-condition-remove");
        row.append(input, removeCondition);
        conditionsBox.appendChild(row);
      });
      card.appendChild(conditionsBox);

      if (!readonly) {
        const addCondition = createButton({
          el,
          label: "+ 添加条件",
          variant: "ghost",
          size: "sm",
          title: "在该分支内追加一个「且」条件",
          onClick: () => {
            try {
              model.addCondition(trigger.id, branchIndex);
              render();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        addCondition.classList.add("trigger-condition-add");
        card.appendChild(addCondition);
      }
      branchesBox.appendChild(card);
    });
    const addBranch = createButton({
      el,
      label: "+ 添加分支",
      variant: "secondary",
      size: "sm",
      title: "追加一条非只读（作者）析取分支",
      onClick: () => {
        try {
          model.addBranch(trigger.id);
          setFeedback("", "");
          render();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    addBranch.classList.add("trigger-branch-add");
    sec.append(branchesBox, addBranch);
    return sec;
  }

  // -------------------------------------------------------------------------
  // 右侧详情：共享效果链
  // -------------------------------------------------------------------------

  function renderEffectsSection(trigger, builtin) {
    const sec = section("效果链");
    sechint(sec, "所有分支共享同一效果链；内置效果前缀只读，可在末尾追加额外效果。");
    const prefixCount = builtin ? builtinEffectPrefixCount(trigger) : 0;
    const effectsBox = el("div", "trigger-effects");
    if (trigger.effects.length === 0) {
      effectsBox.appendChild(el("div", "trigger-effects-empty muted", "（尚无效果）"));
    }
    trigger.effects.forEach((effect, effectIndex) => {
      const locked = builtin && effectIndex < prefixCount;
      const card = el("div", locked ? "trigger-effect trigger-effect--readonly" : "trigger-effect");
      const head = el("div", "trigger-effect-head");
      const label = TRIGGER_EFFECT_LABELS[effect.type] ?? String(effect.type);
      head.appendChild(el("span", "trigger-effect-type", `${label}（${String(effect.type)}）`));
      if (locked) {
        head.appendChild(el("span", "trigger-effect-badge", "内置"));
      } else {
        const kindSelect = createSelect({
          el,
          options: TRIGGER_EFFECT_TYPES.map((type) => ({ value: type, label: TRIGGER_EFFECT_LABELS[type] ?? type })),
          value: effect.type,
          ariaLabel: `效果 ${effectIndex + 1} 的类型`,
          onChange: (value) => {
            try {
              model.updateEffect(trigger.id, effectIndex, { type: value });
              render();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        kindSelect.classList.add("trigger-effect-kind-select");
        head.appendChild(kindSelect);
        const removeEffect = createButton({
          el,
          label: "删除效果",
          variant: "ghost",
          size: "sm",
          title: "删除该效果",
          onClick: () => {
            try {
              model.removeEffect(trigger.id, effectIndex);
              render();
            } catch (err) {
              requireTriggerError(err);
            }
          },
        });
        removeEffect.classList.add("trigger-effect-remove");
        head.appendChild(removeEffect);
      }
      card.appendChild(head);
      if (locked) {
        card.appendChild(el("div", "trigger-effect-summary", effectSummary(effect)));
      } else {
        card.appendChild(renderEffectFields(trigger, effect, effectIndex));
      }
      effectsBox.appendChild(card);
    });
    sec.appendChild(effectsBox);

    const addRow = el("div", "trigger-effect-add-row");
    const typeSelect = createSelect({
      el,
      options: TRIGGER_EFFECT_TYPES.map((type) => ({ value: type, label: TRIGGER_EFFECT_LABELS[type] ?? type })),
      value: "ui_event",
      ariaLabel: "新增效果类型",
    });
    typeSelect.classList.add("trigger-effect-type-select");
    const addEffect = createButton({
      el,
      label: "+ 添加效果",
      variant: "secondary",
      size: "sm",
      title: "在效果链末尾追加一个可编辑效果",
      onClick: () => {
        try {
          model.addEffect(trigger.id, String(typeSelect.value));
          setFeedback("", "");
          render();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    addEffect.classList.add("trigger-effect-add");
    addRow.append(typeSelect, addEffect);
    sec.appendChild(addRow);
    return sec;
  }

  function renderEffectFields(trigger, effect, effectIndex) {
    const body = el("div", "trigger-effect-body");

    function patch(fields, options = {}) {
      const clean = {};
      let shouldRender = options.render === true;
      for (const [key, value] of Object.entries(fields)) {
        if (key === "__render") {
          if (value === true) shouldRender = true;
          continue;
        }
        clean[key] = value;
      }
      try {
        model.updateEffect(trigger.id, effectIndex, clean);
        if (shouldRender) render();
        else syncSaveControls();
      } catch (err) {
        requireTriggerError(err);
      }
    }

    function addRow(labelText, control, extraClass) {
      const row = el("label", extraClass ? `trigger-effect-field ${extraClass}` : "trigger-effect-field");
      row.appendChild(el("span", "trigger-effect-field-label", labelText));
      row.appendChild(control);
      body.appendChild(row);
    }

    function textRow(labelText, field, value, placeholder = "") {
      const input = createInput({
        el,
        value: value === undefined || value === null ? "" : String(value),
        placeholder,
        ariaLabel: labelText,
        onInput: (next) => patch({ [field]: next }),
      });
      input.classList.add("trigger-effect-input");
      addRow(labelText, input);
    }

    function selectRow(labelText, field, options, value, toPatch) {
      const select = createSelect({
        el,
        options,
        value,
        ariaLabel: labelText,
        onChange: (next) => patch(toPatch ? toPatch(next) : { [field]: next }),
      });
      select.classList.add("trigger-effect-select");
      addRow(labelText, select);
    }

    function jsonRow(labelText, field, value, rows, options = {}) {
      const area = createInput({
        el,
        type: "textarea",
        rows,
        value,
        placeholder: options.placeholder ?? "JSON",
        ariaLabel: labelText,
        onChange: (next) => {
          const raw = String(next ?? "").trim();
          if (raw === "") {
            patch({ [field]: options.emptyValue !== undefined ? options.emptyValue : undefined });
            return;
          }
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            setFeedback("error", `${labelText}：JSON 解析失败`);
            return;
          }
          if (options.requireObject === true && (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) {
            setFeedback("error", `${labelText}：须为 JSON 对象`);
            return;
          }
          patch({ [field]: parsed });
        },
      });
      area.classList.add("trigger-effect-json");
      addRow(labelText, area);
    }

    function lifecycleRow() {
      selectRow(
        "生命周期",
        "lifecycle",
        [
          { value: "", label: "未指定" },
          { value: "permanent", label: TRIGGER_LIFECYCLE_LABELS.permanent },
          { value: "while_true", label: TRIGGER_LIFECYCLE_LABELS.while_true },
        ],
        effect.lifecycle ?? "",
        (next) => ({ lifecycle: next === "" ? undefined : next }),
      );
    }

    switch (effect.type) {
      case "object_tag": {
        selectRow(
          "操作 op",
          "op",
          [
            { value: "add", label: "添加标签 (add)" },
            { value: "remove", label: "移除标签 (remove)" },
            { value: "replace", label: "替换标签 (replace)" },
          ],
          effect.op ?? "add",
        );
        textRow("目标 target", "target", effect.target, "如 {actor} 或角色引用");
        textRow("TAG", "tag", effect.tag, "TAG 名称（可含模板）");
        lifecycleRow();
        break;
      }
      case "content_tag": {
        const channel = effect.channel ?? "tags";
        selectRow(
          "操作 op",
          "op",
          [
            { value: "add", label: "添加标签 (add)" },
            { value: "remove", label: "移除标签 (remove)" },
            { value: "replace", label: "替换标签 (replace)" },
          ],
          effect.op ?? "add",
        );
        textRow("路径 path", "path", effect.path, "如 {actor}.name 或变量路径");
        selectRow(
          "通道 channel",
          "channel",
          [
            { value: "tags", label: "正向 tags" },
            { value: "detags", label: "负向 detags" },
            { value: "extend_tags", label: "扩链 extend_tags" },
          ],
          channel,
          (next) => ({
            channel: next,
            tag: next === "extend_tags" ? undefined : effect.tag,
            chain: next === "tags" ? effect.chain : undefined,
            chains: next === "tags" ? effect.chains : undefined,
            tags: next === "detags" ? effect.tags : undefined,
            extend_tags: next === "extend_tags" ? effect.extend_tags : undefined,
            __render: true,
          }),
        );
        if (channel === "tags") {
          textRow("单 TAG（可选）", "tag", effect.tag, "单 TAG 简写（如 vis）");
          jsonRow(
            "单链 chain（JSON，可选）",
            "chain",
            effect.chain === undefined ? "" : jsonOf(effect.chain, ""),
            1,
            { placeholder: '如 ["vis", "中文"]' },
          );
          jsonRow(
            "多链 chains（JSON，可选）",
            "chains",
            effect.chains === undefined ? "" : jsonOf(effect.chains, ""),
            2,
            { placeholder: '如 [["vis"], ["aud", "中文"]]' },
          );
        } else if (channel === "detags") {
          textRow("单 TAG（可选）", "tag", effect.tag, "要从链内摘除的 TAG 名");
          jsonRow(
            "移除列表 tags（JSON，可选）",
            "tags",
            effect.tags === undefined ? "" : jsonOf(effect.tags, ""),
            2,
            { placeholder: '如 ["加密", "密文"]' },
          );
        } else if (channel === "extend_tags") {
          jsonRow(
            "扩链规则 extend_tags（JSON）",
            "extend_tags",
            effect.extend_tags === undefined ? "" : jsonOf(effect.extend_tags, ""),
            3,
            { placeholder: '如 {"vis":["真视"]} 或 [{"when":["vis"],"add":["真视"]}]' },
          );
        }
        lifecycleRow();
        break;
      }
      case "set_var": {
        textRow("变量路径 path", "path", effect.path, "如 world.weather");
        textRow("表达式 expr（优先）", "expr", effect.expr, "留空则使用 value");
        jsonRow(
          "值 value（JSON，expr 为空时使用）",
          "value",
          effect.value === undefined ? "" : jsonOf(effect.value, ""),
          2,
          { placeholder: 'JSON 值，如 "雨" / 0 / true' },
        );
        lifecycleRow();
        break;
      }
      case "copy_item": {
        textRow("来源 from", "from", effect.from, "如 world.items[@id]");
        textRow("目标 to", "to", effect.to, "如 world.bag");
        selectRow(
          "保留标签 preserve_tags",
          "preserve_tags",
          [
            { value: "", label: "未指定" },
            { value: "true", label: "是" },
            { value: "false", label: "否" },
          ],
          effect.preserve_tags === undefined ? "" : String(effect.preserve_tags),
          (next) => ({ preserve_tags: next === "" ? undefined : next === "true" }),
        );
        selectRow(
          "作为引用 as_ref",
          "as_ref",
          [
            { value: "", label: "未指定" },
            { value: "true", label: "是" },
            { value: "false", label: "否" },
          ],
          effect.as_ref === undefined ? "" : String(effect.as_ref),
          (next) => ({ as_ref: next === "" ? undefined : next === "true" }),
        );
        selectRow(
          "容量溢出 overflow",
          "overflow",
          [
            { value: "", label: "未指定" },
            { value: "force-oldest", label: "强制插入·淘汰最旧" },
            { value: "reject", label: "禁止插入" },
          ],
          effect.overflow ?? "",
          (next) => ({ overflow: next === "" ? undefined : next }),
        );
        const categoryMode =
          effect.category_target === "world"
            ? "world"
            : isPlainObject(effect.category_target) && effect.category_target.kind === "character"
              ? "character"
              : "";
        selectRow(
          "分类目标 category_target",
          "category_target",
          [
            { value: "", label: "未指定" },
            { value: "world", label: "世界（world）" },
            { value: "character", label: "角色（character）" },
          ],
          categoryMode,
          (next) => {
            const value = next === "" ? undefined : next === "world" ? "world" : { kind: "character", cid: "" };
            return { category_target: value, __render: true };
          },
        );
        if (categoryMode === "character") {
          const cidInput = createInput({
            el,
            value: isPlainObject(effect.category_target) && typeof effect.category_target.cid === "string"
              ? effect.category_target.cid
              : "",
            placeholder: "角色 CID",
            ariaLabel: "分类目标角色 CID",
            onInput: (next) => patch({ category_target: { kind: "character", cid: next } }),
          });
          cidInput.classList.add("trigger-effect-cid");
          addRow("分类目标 CID", cidInput);
        }
        break;
      }
      case "remove_item": {
        textRow("条目路径 path", "path", effect.path, "如 world.bag[0]");
        break;
      }
      case "apply_status": {
        textRow("目标 target", "target", effect.target, "如 {actor} 或 {target}");
        jsonRow(
          "状态 status（JSON 对象）",
          "status",
          jsonOf(effect.status ?? {}, "{}"),
          3,
          { requireObject: true, emptyValue: {}, placeholder: "{ ... }" },
        );
        break;
      }
      case "remove_status": {
        textRow("目标 target", "target", effect.target, "如 {actor} 或 {target}");
        textRow("状态 id status_id", "status_id", effect.status_id, "与状态名/TAG 至少填一项");
        textRow("状态名 status_name", "status_name", effect.status_name, "可选");
        textRow("状态 TAG", "tag", effect.tag, "可选");
        break;
      }
      case "set_dead": {
        textRow("目标 target", "target", effect.target, "如 {target}");
        break;
      }
      case "trigger_gm": {
        body.appendChild(el("div", "trigger-effect-note muted", "无需参数：激活后触发 GM 判定。"));
        break;
      }
      case "ui_event": {
        textRow("事件名 event", "event", effect.event, "如 upgrade_ready");
        jsonRow(
          "载荷 payload（JSON 对象，可选）",
          "payload",
          effect.payload === undefined ? "" : jsonOf(effect.payload, ""),
          3,
          { requireObject: true, placeholder: '{ "cid": "${c.cid}" }' },
        );
        break;
      }
      default: {
        body.appendChild(el("div", "trigger-effect-note muted", "未知效果类型：请在 JSON 中直接编辑。"));
        break;
      }
    }
    return body;
  }

  // -------------------------------------------------------------------------
  // 右侧详情
  // -------------------------------------------------------------------------

  function renderDetail() {
    detail.textContent = "";
    feedbackEl = null;
    dirtyBadgeEl = null;
    saveBtnEl = null;
    resetBtnEl = null;
    const trigger = model.getSelected();
    if (trigger === null) {
      detail.appendChild(
        el("div", "triggers-empty muted", "未选择触发器：在左侧选择一条，或点「+ 新建触发器」开始编写。"),
      );
      return;
    }
    const builtin = isBuiltinTrigger(trigger);

    const head = el("div", "trigger-detail-head");
    const titleWrap = el("div", "trigger-detail-title");
    const nameEl = el(
      "span",
      "trigger-detail-name",
      trigger.name.trim() === "" ? "（未命名触发器）" : trigger.name,
    );
    const badge = el(
      "span",
      builtin ? "trigger-badge trigger-badge--builtin" : "trigger-badge trigger-badge--custom",
      builtin ? "内置" : "自定义",
    );
    const metaEl = el("span", "trigger-detail-meta", trigger.id || "（无 id）");
    titleWrap.append(nameEl, badge, metaEl);
    const actions = el("div", "trigger-detail-actions");
    const dirtyBadge = el("span", "triggers-dirty", "未保存");
    dirtyBadge.hidden = !model.isDirty();
    dirtyBadge.setAttribute("role", "status");
    const saveBtn = createButton({
      el,
      label: "保存触发器",
      variant: "primary",
      size: "sm",
      title: "保存触发器配置（新会话生效）",
      disabled: saving || !model.isDirty(),
      onClick: () => {
        if (saving || !model.isDirty()) return;
        void runSave();
      },
    });
    saveBtn.classList.add("triggers-save");
    const resetBtn = createButton({
      el,
      label: "重置",
      variant: "ghost",
      size: "sm",
      title: "丢弃未保存修改，恢复为上次加载或保存的内容",
      disabled: saving || !model.isDirty(),
      onClick: () => {
        if (saving || !model.isDirty()) return;
        model.resetToSaved();
        setFeedback("info", "已重置为上次保存的内容");
        render();
      },
    });
    resetBtn.classList.add("triggers-reset");
    dirtyBadgeEl = dirtyBadge;
    saveBtnEl = saveBtn;
    resetBtnEl = resetBtn;
    const deleteBtn = createButton({
      el,
      label: "删除触发器",
      variant: "danger",
      size: "sm",
      title: builtin ? "内置触发器不可删除" : "删除该自定义触发器（保存后生效）",
      disabled: builtin,
      onClick: () => {
        if (builtin) return;
        if (!confirmAction(`删除触发器「${trigger.name || trigger.id}」？保存后生效。`)) return;
        try {
          model.removeTrigger(trigger.id);
          setFeedback("", "");
          render();
        } catch (err) {
          requireTriggerError(err);
        }
      },
    });
    deleteBtn.classList.add("triggers-delete");
    actions.append(dirtyBadge, saveBtn, resetBtn, deleteBtn);
    head.append(titleWrap, actions);
    detail.appendChild(head);

    feedbackEl = el("div", "triggers-feedback");
    feedbackEl.hidden = true;
    feedbackEl.setAttribute("role", "status");
    feedbackEl.setAttribute("aria-live", "polite");
    paintFeedback();
    detail.appendChild(feedbackEl);

    if (builtin) {
      detail.appendChild(
        el(
          "div",
          "trigger-protect-note muted",
          "内置触发器：id / 名称 / 绑定轴 / 启用状态与只读核心分支受保护；可追加作者平行分支与尾部效果。",
        ),
      );
    }

    detail.appendChild(renderBasicSection(trigger, builtin, { nameEl, metaEl }));
    detail.appendChild(renderBindingsSection(trigger, builtin));
    detail.appendChild(renderBranchesSection(trigger));
    detail.appendChild(renderEffectsSection(trigger, builtin));
  }

  // -------------------------------------------------------------------------
  // 保存与生命周期
  // -------------------------------------------------------------------------

  async function runSave() {
    if (saving) return;
    let payload;
    try {
      payload = model.buildSavePayload();
    } catch (err) {
      requireTriggerError(err);
      return;
    }
    if (typeof onSave !== "function") {
      model.markSaved();
      setFeedback("success", "已保存，修改在新会话生效");
      render();
      return;
    }
    saving = true;
    syncSaveControls();
    let result = null;
    try {
      result = await onSave(payload);
    } catch (err) {
      saving = false;
      syncSaveControls();
      setFeedback("error", `保存失败：${err?.message ?? String(err)}`);
      return;
    }
    saving = false;
    if (result !== null && typeof result === "object" && result.ok === false) {
      syncSaveControls();
      setFeedback(
        "error",
        typeof result.error === "string" && result.error !== "" ? result.error : "保存失败",
      );
      return;
    }
    model.markSaved();
    setFeedback(
      "success",
      result !== null && typeof result === "object" && typeof result.note === "string" && result.note !== ""
        ? result.note
        : "已保存，修改在新会话生效",
    );
    render();
  }

  function render() {
    if (disposed) return;
    renderList();
    renderDetail();
  }

  function load(payload) {
    model.load(payload);
    setFeedback("", "");
    render();
  }

  function isDirty() {
    return model.isDirty();
  }

  function prefillForVariable(info) {
    let trigger;
    try {
      trigger = model.prefillForVariable(info);
    } catch (err) {
      requireTriggerError(err);
      return null;
    }
    setFeedback("", "");
    render();
    return trigger;
  }

  function dispose() {
    disposed = true;
    feedbackEl = null;
    list.textContent = "";
    detail.textContent = "";
  }

  render();

  return {
    root,
    load,
    isDirty,
    prefillForVariable,
    dispose,
    model,
    render,
    save: runSave,
  };
}
