/**
 * 通用分区拖动柄：侧栏、底部 Dock 等可调面板之间的分隔条。
 *
 * 指针坐标只在拖动期间读取（水平读 clientX、垂直读 clientY），尺寸换算统一按
 * `(坐标差 × direction)`：direction=1 表示正向拖动变大（左导航右缘往右），
 * direction=-1 表示反向拖动变大（右侧栏左缘往左、底部 Dock 顶缘往上）。
 *
 * 尺寸上下限、当前尺寸与持久化都经注入函数完成，组件本身不假设布局单位；
 * max 允许传函数，便于按视口比例给出响应式上限。storage 缺省用 localStorage，
 * 读写都容错（隐私模式/无存储环境退化为不持久化）。拖动的文档级监听在抬起、
 * 取消与 dispose 时完整移除，重复 dispose 无副作用。
 */

/** 键盘步长（像素）：普通 16、按住 Shift 48。 */
const KEY_STEP = 16;
const KEY_STEP_LARGE = 48;

/** 数值有效判定（NaN/Infinity/非数字一律无效）。 */
function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** 主按键判定：fake 事件可能没有 button 属性，缺省按主键处理。 */
function isPrimaryButton(event) {
  return event?.button === undefined || event.button === 0;
}

/**
 * 分区拖动柄。
 * @param {object} options
 * @param {(tag: string, className?: string|null, text?: string) => any} options.el DOM 构造器
 * @param {"horizontal"|"vertical"} [options.axis] horizontal = 左右拖，vertical = 上下拖
 * @param {1|-1} [options.direction] 1 = 正向增大，-1 = 反向增大
 * @param {number} [options.min] 尺寸下限
 * @param {number|(() => number)} [options.max] 尺寸上限（静态数字或每次求值）
 * @param {number|null} [options.defaultSize] 复位尺寸；null = 清空尺寸与已存偏好
 * @param {string} [options.storageKey] 尺寸偏好的 localStorage 键
 * @param {() => number|null} [options.getSize] 读取当前尺寸
 * @param {(size: number|null) => void} [options.setSize] 应用尺寸
 * @param {string} [options.ariaLabel] 分隔条可读名称
 * @param {object} [options.doc] 文档宿主（缺省 globalThis.document）
 * @param {object|null} [options.storage] 存储桩（缺省 globalThis.localStorage）
 * @returns {{root: any, reset: () => number|null, apply: (size: number|null) => number|null,
 *            getStored: () => number|null, dispose: () => void}}
 */
export function createSplitter({
  el,
  axis = "horizontal",
  direction = 1,
  min,
  max,
  defaultSize,
  storageKey,
  getSize,
  setSize,
  ariaLabel,
  doc,
  storage,
}) {
  const vertical = axis === "vertical";
  const sign = direction === -1 ? -1 : 1;
  const minSize = isNumber(min) ? min : 0;

  const root = el("div", `of-splitter of-splitter--${vertical ? "vertical" : "horizontal"}`);
  root.setAttribute?.("role", "separator");
  root.setAttribute?.("tabindex", "0");
  root.setAttribute?.("aria-orientation", vertical ? "horizontal" : "vertical");
  root.setAttribute?.("aria-label", ariaLabel ?? (vertical ? "调整高度" : "调整宽度"));

  let scope = null;
  try {
    scope = doc ?? globalThis.document ?? null;
  } catch {
    scope = null; // 文档访问被禁：仍可渲染，拖动只在事件注入时生效
  }

  let store = null;
  try {
    store = storage ?? globalThis.localStorage ?? null;
  } catch {
    store = null; // 存储不可用：尺寸偏好仅本次页内有效
  }

  /** 上限求值：函数形式按每次调用重算，非法值视为无上限。 */
  function resolveMax() {
    let value = max;
    if (typeof value === "function") {
      try {
        value = value();
      } catch {
        value = undefined;
      }
    }
    return isNumber(value) ? Math.max(minSize, value) : Number.POSITIVE_INFINITY;
  }

  /** 钳到 [min, resolveMax()]；非有限数返回 null。 */
  function clamp(size) {
    if (!isNumber(size)) return null;
    return Math.min(resolveMax(), Math.max(minSize, size));
  }

  /** 当前尺寸（getSize 抛错/非数字按未知）。 */
  function readSize() {
    try {
      const size = getSize?.();
      return isNumber(size) ? size : null;
    } catch {
      return null;
    }
  }

  /** 应用尺寸（setSize 抛错不影响拖动主流程）。 */
  function writeSize(size) {
    try {
      setSize?.(size);
    } catch {
      /* 宿主布局拒绝：忽略本次写入 */
    }
  }

  function getStored() {
    if (typeof storageKey !== "string" || storageKey === "") return null;
    try {
      const raw = store?.getItem(storageKey);
      if (raw === null || raw === undefined || raw === "") return null;
      const value = Number(raw);
      return isNumber(value) ? value : null;
    } catch {
      return null;
    }
  }

  function persist(size) {
    if (typeof storageKey !== "string" || storageKey === "" || !isNumber(size)) return;
    try {
      store?.setItem(storageKey, String(size));
    } catch {
      /* 存储不可写：偏好仅本次页内有效 */
    }
  }

  function clearStored() {
    if (typeof storageKey !== "string" || storageKey === "") return;
    try {
      store?.removeItem?.(storageKey);
    } catch {
      /* 存储不可写：忽略 */
    }
  }

  /** 应用一个尺寸（钳制后写回）；null 原样交给 setSize。 */
  function apply(size) {
    if (size === null || size === undefined) {
      writeSize(null);
      return null;
    }
    const clamped = clamp(size);
    if (clamped === null) return null;
    writeSize(clamped);
    return clamped;
  }

  /** 恢复默认尺寸：null = 清空尺寸与已存偏好，数字 = 钳制后写入。 */
  function reset() {
    if (defaultSize === null || defaultSize === undefined) {
      writeSize(null);
      clearStored();
      return null;
    }
    const clamped = clamp(defaultSize) ?? defaultSize;
    writeSize(clamped);
    persist(clamped);
    return clamped;
  }

  // 初始化：读取已存尺寸并应用（不回写，避免把钳制结果当成用户选择）。
  const stored = getStored();
  if (stored !== null) {
    const initial = clamp(stored);
    if (initial !== null) writeSize(initial);
  }

  let disposed = false;
  let dragging = false;
  let startCoord = 0;
  let startSize = 0;
  let lastSize = null;

  function coordOf(event) {
    const value = vertical ? event?.clientY : event?.clientX;
    return isNumber(value) ? value : null;
  }

  function onPointerDown(event) {
    if (disposed || dragging) return;
    if (!isPrimaryButton(event)) return;
    const coord = coordOf(event);
    if (coord === null) return;
    const current = readSize();
    startCoord = coord;
    startSize = current ?? (isNumber(defaultSize) ? defaultSize : minSize);
    lastSize = startSize;
    dragging = true;
    event?.preventDefault?.();
    root.classList?.add?.("is-dragging");
    scope?.body?.classList?.add?.("of-resizing");
    scope?.addEventListener?.("pointermove", onPointerMove);
    scope?.addEventListener?.("pointerup", onPointerUp);
    scope?.addEventListener?.("pointercancel", onPointerUp);
  }

  function onPointerMove(event) {
    if (disposed || !dragging) return;
    const coord = coordOf(event);
    if (coord === null) return;
    const next = clamp(startSize + (coord - startCoord) * sign);
    if (next === null) return;
    lastSize = next;
    writeSize(next);
  }

  function onPointerUp() {
    stopDragging();
  }

  /** 结束拖动：移除文档监听与状态类，并持久化最终尺寸。 */
  function stopDragging() {
    if (!dragging) return;
    dragging = false;
    root.classList?.remove?.("is-dragging");
    scope?.body?.classList?.remove?.("of-resizing");
    scope?.removeEventListener?.("pointermove", onPointerMove);
    scope?.removeEventListener?.("pointerup", onPointerUp);
    scope?.removeEventListener?.("pointercancel", onPointerUp);
    const finalSize = readSize() ?? lastSize;
    if (isNumber(finalSize)) persist(finalSize);
  }

  function onDoubleClick(event) {
    if (disposed) return;
    event?.preventDefault?.();
    reset();
  }

  function onKeydown(event) {
    if (disposed) return;
    const key = event?.key;
    if (key === "Home") {
      event?.preventDefault?.();
      reset();
      return;
    }
    const forward = vertical ? (key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0) : key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
    if (forward === 0) return;
    event?.preventDefault?.();
    const step = event?.shiftKey === true ? KEY_STEP_LARGE : KEY_STEP;
    const current = readSize() ?? (isNumber(defaultSize) ? defaultSize : minSize);
    apply(current + forward * step * sign);
  }

  root.addEventListener?.("pointerdown", onPointerDown);
  root.addEventListener?.("dblclick", onDoubleClick);
  root.addEventListener?.("keydown", onKeydown);

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopDragging();
    root.removeEventListener?.("pointerdown", onPointerDown);
    root.removeEventListener?.("dblclick", onDoubleClick);
    root.removeEventListener?.("keydown", onKeydown);
    scope?.body?.classList?.remove?.("of-resizing");
  }

  return { root, reset, apply, getStored, dispose };
}
