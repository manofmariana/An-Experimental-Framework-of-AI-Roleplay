/**
 * 通用浮层组件工厂：弹窗与提示条。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 弹窗的文档级键盘监听在 close 时完整移除，重复关闭无副作用。
 */

/** 焦点陷阱候选：常规可聚焦元素与显式 tabindex。 */
const FOCUSABLE_SELECTOR = "button, [href], input, select, textarea, [tabindex]";

/** 把字符串 / 节点 / 节点数组追加到容器；字符串包装为普通块。 */
function appendContent(parent, el, content, textTag = "div") {
  if (content === undefined || content === null) return;
  if (Array.isArray(content)) {
    for (const item of content) appendContent(parent, el, item, textTag);
    return;
  }
  if (typeof content === "string" || typeof content === "number") {
    parent.appendChild(el(textTag, null, String(content)));
    return;
  }
  parent.appendChild(content);
}

/**
 * 弹窗：role=dialog + aria-modal，支持遮罩点击、Esc 关闭与 Tab 焦点陷阱。
 * close 幂等：移除监听、移除浮层、恢复触发元素焦点并回调 onClose。
 *
 * @param {{el: Function, title?: string, body?: any, footer?: any, size?: string,
 *          closeOnBackdrop?: boolean, closeOnEsc?: boolean, onClose?: Function,
 *          doc?: any, triggerEl?: any}} options
 * @returns {{overlay: any, box: any, header: any, content: any, footer: any, close: Function}}
 */
export function createModal({
  el,
  title = "",
  body,
  footer,
  size = "md",
  closeOnBackdrop = true,
  closeOnEsc = true,
  onClose,
  doc,
  triggerEl,
}) {
  const scope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);

  const overlay = el("div", "of-modal-overlay");
  const box = el("div", `of-modal-box of-modal-box--${size}`);
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  if (title) box.setAttribute("aria-label", title);

  const header = el("div", "of-modal-header");
  header.appendChild(el("h2", "of-modal-title", title));
  const closeButton = el("button", "of-modal-close", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "关闭");
  closeButton.onclick = () => close();
  header.appendChild(closeButton);

  const content = el("div", "of-modal-content");
  if (typeof body === "string" || typeof body === "number") content.textContent = String(body);
  else appendContent(content, el, body);

  let footerEl = null;
  if (footer !== undefined && footer !== null) {
    footerEl = el("div", "of-modal-footer");
    appendContent(footerEl, el, footer);
  }

  box.appendChild(header);
  box.appendChild(content);
  if (footerEl) box.appendChild(footerEl);
  overlay.appendChild(box);

  let closed = false;

  function collectFocusables() {
    if (typeof box.querySelectorAll !== "function") return [];
    const raw = box.querySelectorAll(FOCUSABLE_SELECTOR);
    const found = [];
    const length = raw !== null && raw !== undefined && typeof raw.length === "number" ? raw.length : 0;
    for (let index = 0; index < length; index += 1) {
      const node = raw[index];
      if (!node || node.disabled === true) continue;
      if (typeof node.getAttribute === "function" && node.getAttribute("tabindex") === "-1") continue;
      found.push(node);
    }
    return found;
  }

  function onKeydown(event) {
    const key = event?.key;
    if (key === "Escape" && closeOnEsc === true) {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
      return;
    }
    if (key !== "Tab") return;

    const focusables = collectFocusables();
    if (focusables.length === 0) {
      event.preventDefault?.();
      box.focus?.();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeElement = scope?.activeElement;
    const inside = Boolean(activeElement) && focusables.includes(activeElement);

    if (event.shiftKey === true) {
      if (!inside || activeElement === first) {
        event.preventDefault?.();
        last?.focus?.();
      }
    } else if (!inside || activeElement === last) {
      event.preventDefault?.();
      first?.focus?.();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    scope?.removeEventListener?.("keydown", onKeydown);
    overlay.remove?.();
    triggerEl?.focus?.();
    if (typeof onClose === "function") onClose();
  }

  overlay.onclick = (event) => {
    if (closeOnBackdrop === true && event?.target === overlay) close();
  };

  scope?.addEventListener?.("keydown", onKeydown);

  return { overlay, box, header, content, footer: footerEl, close };
}

/**
 * 提示条：info/success/warning/error 四种色调；error 用 alert 语义，其余 status。
 * 可关闭时渲染关闭按钮，dismiss 只执行一次并回调 onDismiss。
 *
 * @param {{el: Function, tone?: string, message?: string, detail?: string,
 *          dismissible?: boolean, onDismiss?: Function}} options
 * @returns {{root: any, setMessage: Function, setTone: Function, dismiss: Function}}
 */
export function createBanner({
  el,
  tone = "info",
  message = "",
  detail,
  dismissible = false,
  onDismiss,
}) {
  let currentTone = tone;
  let dismissed = false;

  const root = el("div", `of-banner of-banner--${tone}`);
  root.setAttribute("role", tone === "error" ? "alert" : "status");

  const bodyEl = el("div", "of-banner__body");
  const messageEl = el("span", "of-banner__message", message);
  const detailEl = el("span", "of-banner__detail", detail ?? "");
  detailEl.hidden = detail === undefined || detail === "";
  bodyEl.appendChild(messageEl);
  bodyEl.appendChild(detailEl);
  root.appendChild(bodyEl);

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    if (typeof root.remove === "function") root.remove();
    else root.hidden = true;
    if (typeof onDismiss === "function") onDismiss();
  }

  if (dismissible === true) {
    const closeButton = el("button", "of-banner__close", "×");
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "关闭");
    closeButton.onclick = () => dismiss();
    root.appendChild(closeButton);
  }

  return {
    root,
    setMessage(nextMessage, nextDetail) {
      messageEl.textContent = nextMessage === undefined || nextMessage === null ? "" : String(nextMessage);
      if (nextDetail !== undefined && nextDetail !== null && nextDetail !== "") {
        detailEl.textContent = String(nextDetail);
        detailEl.hidden = false;
      } else {
        detailEl.textContent = "";
        detailEl.hidden = true;
      }
    },
    setTone(nextTone) {
      if (nextTone === currentTone) return;
      root.classList.remove(`of-banner--${currentTone}`);
      currentTone = nextTone;
      root.classList.add(`of-banner--${currentTone}`);
      root.setAttribute("role", currentTone === "error" ? "alert" : "status");
    },
    dismiss,
  };
}
