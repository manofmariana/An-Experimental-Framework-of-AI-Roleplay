/**
 * 游玩页触发器 UI 事件通道（零 import 副作用，node:test 可直接 import）。
 *
 * - dispatchUiEvents(items, options)：逐条向宿主派发 `ofair:ui-event` 可取消 CustomEvent
 *   （detail = 事件条目）；未被 `preventDefault()` 取消的条目交默认 Toast 回调。
 *   无 CustomEvent / 无 window / 无 dispatchEvent 的极简宿主安全降级为「未取消」。
 * - uiEventText(item)：从 payload 提取语义标题与正文（title → message → text → 事件名兜底）。
 * - createUiToastStack：页面右下角堆叠 Toast 容器；超上限裁剪最旧、可手动关闭、
 *   定时自动移除、dispose 清理全部定时器与节点。
 */

export const UI_EVENT_NAME = "ofair:ui-event";
export const UI_TOAST_MAX = 5;
export const UI_TOAST_DURATION_MS = 4500;

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "" ? value : "";
}

/** 从 UiEventItem 提取 Toast 语义标题/正文（payload.title / message / text 优先，事件名兜底）。 */
export function uiEventText(item) {
  const event = nonEmptyString(item?.event) || "提示";
  const payload =
    item?.payload !== null && typeof item?.payload === "object" && !Array.isArray(item.payload) ? item.payload : {};
  const title = nonEmptyString(payload.title);
  const message = nonEmptyString(payload.message);
  const text = nonEmptyString(payload.text);
  if (title !== "") {
    return { title, body: message !== "" ? message : text, event };
  }
  if (message !== "") {
    return { title: message, body: text, event };
  }
  if (text !== "") {
    return { title: text, body: "", event };
  }
  return { title: event, body: "", event };
}

/**
 * 派发触发器 UI 事件并触发默认 Toast。
 * @param {readonly object[]} items UiEventItem 数组
 * @param {{target?: any, CustomEventImpl?: any, onToast?: (item: object) => void}} [options]
 * @returns {Array<{item: object, cancelled: boolean}>}
 */
export function dispatchUiEvents(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const opts = options !== null && typeof options === "object" ? options : {};
  const target =
    opts.target !== undefined
      ? opts.target
      : typeof globalThis.window !== "undefined"
        ? globalThis.window
        : null;
  const CustomEventImpl =
    opts.CustomEventImpl !== undefined
      ? opts.CustomEventImpl
      : typeof globalThis.CustomEvent === "function"
        ? globalThis.CustomEvent
        : null;
  const onToast = typeof opts.onToast === "function" ? opts.onToast : null;
  const results = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    let cancelled = false;
    if (
      target !== null &&
      target !== undefined &&
      typeof target.dispatchEvent === "function" &&
      typeof CustomEventImpl === "function"
    ) {
      try {
        const event = new CustomEventImpl(UI_EVENT_NAME, { detail: item, cancelable: true });
        cancelled = target.dispatchEvent(event) === false;
      } catch {
        cancelled = false;
      }
    }
    if (!cancelled && onToast !== null) onToast(item);
    results.push({ item, cancelled });
  }
  return results;
}

/**
 * 创建堆叠 Toast 容器。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {any} [deps.document] DOM 宿主（缺省 globalThis.document）
 * @param {{setTimeout: Function, clearTimeout: Function}} [deps.timers] 定时器注入（测试用）
 * @param {number} [deps.max] 同时展示上限（缺省 5）
 * @param {number} [deps.durationMs] 自动移除延迟（缺省 4500ms；0 = 不自动移除）
 */
export function createUiToastStack({ el, document: doc, timers, max = UI_TOAST_MAX, durationMs = UI_TOAST_DURATION_MS } = {}) {
  const docScope = doc ?? (typeof globalThis.document !== "undefined" ? globalThis.document : null);
  const makeEl =
    typeof el === "function"
      ? el
      : (tag, className, text) => {
          if (docScope === null || typeof docScope.createElement !== "function") {
            throw new Error("createUiToastStack 需要 el 注入或可用 document");
          }
          const node = docScope.createElement(tag);
          if (className) node.className = className;
          if (text !== undefined) node.textContent = text;
          return node;
        };
  const clock =
    timers !== null && typeof timers === "object" && typeof timers.setTimeout === "function"
      ? timers
      : {
          setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
          clearTimeout: (id) => globalThis.clearTimeout(id),
        };
  const limit = Number.isInteger(max) && max > 0 ? max : UI_TOAST_MAX;
  const autoMs = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : UI_TOAST_DURATION_MS;

  const root = makeEl("div", "of-toast-stack");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "通知");
  root.setAttribute("aria-live", "polite");

  const toasts = [];
  let disposed = false;

  function remove(entry) {
    if (entry === null || entry === undefined || entry.removed === true) return;
    entry.removed = true;
    if (entry.timer !== null && entry.timer !== undefined) {
      try {
        clock.clearTimeout(entry.timer);
      } catch {
        /* 定时器清理失败不影响节点移除 */
      }
      entry.timer = null;
    }
    const index = toasts.indexOf(entry);
    if (index >= 0) toasts.splice(index, 1);
    if (typeof entry.node.remove === "function") entry.node.remove();
    else if (typeof root.removeChild === "function") root.removeChild(entry.node);
  }

  function schedule(entry) {
    if (autoMs <= 0) return;
    entry.timer = clock.setTimeout(() => {
      entry.timer = null;
      remove(entry);
    }, autoMs);
  }

  /**
   * 推入一条 Toast。content 可为字符串或 {title, message, text, body, event}。
   * @returns {{node: any, title: string, body: string, remove: () => void} | null}
   */
  function push(content, options = {}) {
    if (disposed) return null;
    const spec = typeof content === "string" ? { title: content } : content !== null && typeof content === "object" ? content : {};
    const rawTitle = nonEmptyString(spec.title);
    const rawMessage = nonEmptyString(spec.message);
    const rawText = nonEmptyString(spec.text);
    const title = rawTitle || rawMessage || rawText || nonEmptyString(spec.event) || "提示";
    let body = nonEmptyString(spec.body);
    if (body === "") {
      if (rawTitle !== "") body = rawMessage !== "" ? rawMessage : rawText;
      else if (rawMessage !== "") body = rawText;
    }
    const event = nonEmptyString(options.event) || nonEmptyString(spec.event);
    const node = makeEl("div", "of-toast");
    if (event !== "") node.setAttribute("data-event", event);
    node.appendChild(makeEl("div", "of-toast-title", title));
    if (body !== "") node.appendChild(makeEl("div", "of-toast-body", body));
    const close = makeEl("button", "of-toast-close", "×");
    close.type = "button";
    close.title = "关闭提示";
    close.setAttribute("aria-label", "关闭提示");
    node.appendChild(close);

    const entry = { node, title, body, event, timer: null, removed: false };
    close.onclick = () => remove(entry);
    entry.remove = () => remove(entry);
    root.appendChild(node);
    toasts.push(entry);
    while (toasts.length > limit) remove(toasts[0]);
    schedule(entry);
    return entry;
  }

  /** 按 UiEventItem 语义推入 Toast。 */
  function pushUiEvent(item, options = {}) {
    const text = uiEventText(item);
    return push({ title: text.title, body: text.body }, { ...options, event: text.event });
  }

  function clear() {
    for (const entry of [...toasts]) remove(entry);
  }

  function dispose() {
    disposed = true;
    clear();
    if (typeof root.remove === "function") root.remove();
  }

  return {
    root,
    push,
    pushUiEvent,
    clear,
    dispose,
    count() {
      return toasts.length;
    },
  };
}
