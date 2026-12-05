/**
 * 通用浮层组件工厂：弹窗、提示条与渐进披露浮层。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 弹窗的文档级键盘监听在 close 时完整移除；浮层的文档监听只在打开期间存在，
 * 关闭与 dispose 都立即摘除，重复调用无副作用。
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

/**
 * 节点是否位于容器内：沿 parent 链上溯，不依赖容器自身的 contains 实现。
 *
 * @param {any} node 待判定节点
 * @param {any} container 期望祖先
 * @returns {boolean}
 */
function isInside(node, container) {
  let current = node;
  while (current !== null && current !== undefined) {
    if (current === container) return true;
    current = current.parent ?? current.parentNode ?? null;
  }
  return false;
}

/**
 * 渐进披露浮层：触发器 + 绝对定位面板，点击触发器切换显隐。
 *
 * 打开期间在文档上挂 pointerdown / mousedown（点在外层自动关闭）与 keydown
 * （Escape 关闭并把焦点还给触发器）；关闭或 dispose 立即摘除全部文档监听。
 * 触发器点击走手柄方法，便于分组互斥在调用链上拦截。
 *
 * @param {{el: Function, trigger: any, content?: any, placement?: string, doc?: any,
 *          onOpenChange?: Function}} options
 * @returns {{root: any, panel: any, open: Function, close: Function, toggle: Function,
 *            isOpen: Function, dispose: Function}}
 */
export function createPopover({ el, trigger, content, placement = "top-start", doc, onOpenChange }) {
  const scope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);

  const root = el("div", "of-popover");
  const panel = el("div", `of-popover__panel of-popover__panel--${placement}`);
  panel.hidden = true;
  appendContent(panel, el, content);

  const triggerNode = trigger ?? el("button", "of-popover__trigger");
  triggerNode.setAttribute?.("aria-expanded", "false");
  root.appendChild(triggerNode);
  root.appendChild(panel);

  let opened = false;
  let disposed = false;

  function notify(next) {
    if (typeof onOpenChange === "function") onOpenChange(next);
  }

  function attach() {
    scope?.addEventListener?.("pointerdown", onPointerDown);
    scope?.addEventListener?.("mousedown", onPointerDown);
    scope?.addEventListener?.("keydown", onKeydown);
  }

  function detach() {
    scope?.removeEventListener?.("pointerdown", onPointerDown);
    scope?.removeEventListener?.("mousedown", onPointerDown);
    scope?.removeEventListener?.("keydown", onKeydown);
  }

  function open() {
    if (opened || disposed) return;
    opened = true;
    panel.hidden = false;
    root.classList.add("is-open");
    triggerNode.classList?.add("is-open");
    triggerNode.setAttribute?.("aria-expanded", "true");
    attach();
    notify(true);
  }

  function close() {
    if (!opened) return;
    opened = false;
    panel.hidden = true;
    root.classList.remove("is-open");
    triggerNode.classList?.remove("is-open");
    triggerNode.setAttribute?.("aria-expanded", "false");
    detach();
    notify(false);
  }

  function toggle() {
    if (opened) close();
    else handle.open();
  }

  function onPointerDown(event) {
    if (isInside(event?.target, root)) return;
    close();
  }

  function onKeydown(event) {
    if (event?.key !== "Escape") return;
    event.preventDefault?.();
    event.stopPropagation?.();
    close();
    triggerNode.focus?.();
  }

  function dispose() {
    if (disposed) return;
    close();
    disposed = true;
    triggerNode.onclick = null;
  }

  const handle = { root, panel, open, close, toggle, isOpen: () => opened, dispose };
  triggerNode.onclick = (event) => {
    event?.stopPropagation?.();
    handle.toggle();
  };

  return handle;
}

/**
 * 浮层分组：同一时刻至多一个成员展开。
 *
 * 注册时包裹成员的 open，展开前先关闭组内其它已打开成员；closeAll 收起全部，
 * dispose 收起并清空成员表，之后成员各自独立工作。
 *
 * @returns {{add: Function, closeAll: Function, dispose: Function}}
 */
export function createPopoverGroup() {
  const members = new Set();

  function closeOthers(keep) {
    for (const member of members) {
      if (member === keep) continue;
      if (typeof member.isOpen === "function" && member.isOpen()) member.close();
    }
  }

  function add(popover) {
    if (!popover || typeof popover.open !== "function" || members.has(popover)) return popover;
    const rawOpen = popover.open;
    popover.open = function groupedOpen(...args) {
      closeOthers(popover);
      return rawOpen.apply(popover, args);
    };
    members.add(popover);
    return popover;
  }

  function closeAll() {
    closeOthers(null);
  }

  function dispose() {
    closeAll();
    members.clear();
  }

  return { add, closeAll, dispose };
}
