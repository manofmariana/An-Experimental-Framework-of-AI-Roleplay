/**
 * 通用基础组件工厂：按钮、输入、选择、进度条、徽章。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 组件不依赖具体页面、网络或全局状态。
 */

/** 进度百分比：范围非法或数值非有限时按 0；结果钳在 0–100。 */
function percentOf(value, min, max) {
  const numericValue = Number.isFinite(value) ? value : 0;
  const lower = Number.isFinite(min) ? min : 0;
  const upper = Number.isFinite(max) ? max : 100;
  if (!(upper > lower)) return 0;
  const percent = ((numericValue - lower) / (upper - lower)) * 100;
  return Math.min(100, Math.max(0, percent));
}

/** 有限数兜底：非有限数一律按 0。 */
function finiteOrZero(value) {
  return Number.isFinite(value) ? value : 0;
}

/**
 * 按钮：变体与尺寸落 of-btn 语义类，绑定 type/disabled/title/aria-label/onclick。
 *
 * @param {{el: Function, label?: string, variant?: string, size?: string, icon?: any,
 *          title?: string, disabled?: boolean, type?: string, ariaLabel?: string,
 *          onClick?: Function}} options
 * @returns {any} button 元素
 */
export function createButton({
  el,
  label = "",
  variant = "secondary",
  size = "md",
  icon,
  title,
  disabled = false,
  type = "button",
  ariaLabel,
  onClick,
}) {
  const classes = ["of-btn", `of-btn--${variant}`];
  if (size === "sm") classes.push("of-btn--sm");

  const button = el("button", classes.join(" "));
  button.type = type;
  button.disabled = disabled === true;
  if (title !== undefined) button.title = title;
  if (ariaLabel !== undefined) button.setAttribute("aria-label", ariaLabel);

  if (icon !== undefined && icon !== null) {
    button.appendChild(typeof icon === "string" ? el("span", "of-btn__icon", icon) : icon);
  }
  button.appendChild(el("span", "of-btn__label", label));
  if (typeof onClick === "function") button.onclick = onClick;
  return button;
}

/**
 * 输入控件：type 为 textarea 时创建多行文本域，否则创建 input。
 *
 * @param {{el: Function, type?: string, value?: string, placeholder?: string,
 *          disabled?: boolean, readonly?: boolean, ariaLabel?: string, rows?: number,
 *          min?: number|string, max?: number|string, step?: number|string,
 *          onInput?: Function, onChange?: Function}} options
 * @returns {any} input 或 textarea 元素
 */
export function createInput({
  el,
  type = "text",
  value = "",
  placeholder,
  disabled = false,
  readonly = false,
  ariaLabel,
  rows,
  min,
  max,
  step,
  onInput,
  onChange,
}) {
  const isTextarea = type === "textarea";
  const field = el(isTextarea ? "textarea" : "input", isTextarea ? "of-textarea" : "of-input");
  if (!isTextarea) field.type = type;
  field.value = value ?? "";
  if (placeholder !== undefined) field.placeholder = placeholder;
  field.disabled = disabled === true;
  field.readOnly = readonly === true;
  if (ariaLabel !== undefined) field.setAttribute("aria-label", ariaLabel);
  if (isTextarea && rows !== undefined) field.rows = rows;
  if (min !== undefined) field.min = String(min);
  if (max !== undefined) field.max = String(max);
  if (step !== undefined) field.step = String(step);

  if (typeof onInput === "function") field.oninput = (event) => onInput(field.value, event);
  if (typeof onChange === "function") field.onchange = (event) => onChange(field.value, event);
  return field;
}

/**
 * 选择框：渲染选项并设定初始选中值，变更时回调当前值。
 *
 * @param {{el: Function, options?: Array<{value: string, label: string, disabled?: boolean}>,
 *          value?: string, disabled?: boolean, ariaLabel?: string, onChange?: Function}} options
 * @returns {any} select 元素
 */
export function createSelect({
  el,
  options = [],
  value,
  disabled = false,
  ariaLabel,
  onChange,
}) {
  const select = el("select", "of-select");
  select.disabled = disabled === true;
  if (ariaLabel !== undefined) select.setAttribute("aria-label", ariaLabel);

  let initial = value;
  if (initial === undefined) {
    const firstEnabled = options.find((option) => option.disabled !== true);
    initial = firstEnabled ? firstEnabled.value : (options[0]?.value ?? "");
  }

  for (const option of options) {
    const node = el("option", null, option.label);
    node.value = option.value;
    node.disabled = option.disabled === true;
    node.selected = option.value === initial;
    select.appendChild(node);
  }
  select.value = initial ?? "";
  if (typeof onChange === "function") select.onchange = (event) => onChange(select.value, event);
  return select;
}

/**
 * 进度条：根节点带 progressbar 语义，按 min/max 换算百分比并钳在 0–100。
 *
 * @param {{el: Function, value?: number, min?: number, max?: number, label?: string,
 *          showValue?: boolean}} options
 * @returns {{root: any, update: Function}}
 */
export function createProgressBar({
  el,
  value = 0,
  min = 0,
  max = 100,
  label,
  showValue = true,
}) {
  const root = el("div", "of-progress");
  root.setAttribute("role", "progressbar");

  const labelEl = el("span", "of-progress__label");
  const track = el("div", "of-progress__track");
  const fill = el("div", "of-progress__fill");
  const valueEl = showValue === true ? el("span", "of-progress__value") : null;

  track.appendChild(fill);
  root.appendChild(labelEl);
  root.appendChild(track);
  if (valueEl) root.appendChild(valueEl);

  const state = { value, min, max };

  function applyLabel(text) {
    const hasText = typeof text === "string" && text.length > 0;
    labelEl.textContent = hasText ? text : "";
    labelEl.hidden = !hasText;
  }

  function paint() {
    const numericValue = finiteOrZero(state.value);
    const lower = Number.isFinite(state.min) ? state.min : 0;
    const upper = Number.isFinite(state.max) ? state.max : 100;
    const percent = percentOf(state.value, state.min, state.max);
    const now = upper > lower ? Math.min(upper, Math.max(lower, numericValue)) : 0;

    fill.style.width = `${Math.round(percent * 10) / 10}%`;
    root.setAttribute("aria-valuemin", String(lower));
    root.setAttribute("aria-valuemax", String(upper));
    root.setAttribute("aria-valuenow", String(now));
    if (valueEl) valueEl.textContent = String(numericValue);
  }

  applyLabel(label);
  paint();

  return {
    root,
    update(next) {
      if (next !== undefined && next !== null) {
        if (next.value !== undefined) state.value = next.value;
        if (next.min !== undefined) state.min = next.min;
        if (next.max !== undefined) state.max = next.max;
        if (next.label !== undefined) applyLabel(next.label);
      }
      paint();
    },
  };
}

/**
 * 徽章：tone 落 of-badge--${tone}，可通过 set 动态换文案与色调。
 *
 * @param {{el: Function, text?: string, tone?: string}} options
 * @returns {{root: any, set: Function}}
 */
export function createBadge({ el, text = "", tone = "neutral" }) {
  const root = el("span", `of-badge of-badge--${tone}`, text);
  let currentTone = tone;

  return {
    root,
    set(next) {
      if (next !== undefined && next !== null) {
        if (next.text !== undefined) root.textContent = next.text;
        if (next.tone !== undefined && next.tone !== currentTone) {
          root.classList.remove(`of-badge--${currentTone}`);
          currentTone = next.tone;
          root.classList.add(`of-badge--${currentTone}`);
        }
      }
    },
  };
}
