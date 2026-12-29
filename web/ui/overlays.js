/**
 * 通用浮层组件工厂：弹窗、提示条与渐进披露浮层。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 弹窗的文档级键盘监听在 close 时完整移除；浮层的文档监听只在打开期间存在，
 * 关闭与 dispose 都立即摘除，重复调用无副作用。
 */

/** 焦点陷阱候选：常规可聚焦元素与显式 tabindex。 */
const FOCUSABLE_SELECTOR = "button, [href], input, select, textarea, [tabindex]";

/** 模态标题自增序号，确保 aria-labelledby 的 id 在文档内唯一。 */
let modalSeq = 0;

/** 判定当前环境是否原生支持 dialog[closedby]（用于渐进增强守卫）。 */
function supportsDialogClosedBy() {
  return typeof globalThis.HTMLDialogElement === "function" && "closedBy" in globalThis.HTMLDialogElement.prototype;
}

/** 判定指针事件坐标是否落在矩形外部。 */
function isPointerOutsideRect(event, rect) {
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * 原生 <dialog> 接线：声明 closedby，绑定 close / cancel 监听，
 * 在不支持 closedBy 的环境中补 pointerdown + pointerup 框外轻点关闭兜底。
 *
 * @param {any} dialog
 * @param {{closeOnBackdrop?: boolean, closeOnEsc?: boolean, onCancel?: Function, onClose?: Function}} [options]
 * @returns {{hasNativeDialog: boolean, open: Function, dispose: Function}}
 */
export function wireNativeDialog(
  dialog,
  { closeOnBackdrop = true, closeOnEsc = true, onCancel, onClose } = {},
) {
  const closedby = !closeOnEsc ? "none" : closeOnBackdrop ? "any" : "closerequest";
  dialog.setAttribute?.("closedby", closedby);

  const hasNativeDialog = typeof dialog.showModal === "function";
  const supportsClosedBy = supportsDialogClosedBy();
  const cleanups = [];

  const listen = (type, handler) => {
    if (typeof dialog.addEventListener !== "function") return;
    dialog.addEventListener(type, handler);
    cleanups.push(() => dialog.removeEventListener?.(type, handler));
  };

  if (hasNativeDialog) {
    if (typeof onClose === "function") {
      listen("close", () => onClose());
    }

    if (!closeOnEsc || typeof onCancel === "function") {
      listen("cancel", (event) => {
        event?.preventDefault?.();
        if (typeof onCancel === "function") onCancel(event);
      });
    }

    if (closeOnBackdrop && closeOnEsc && !supportsClosedBy) {
      let downOutside = false;
      listen("pointerdown", (event) => {
        if (typeof dialog.getBoundingClientRect !== "function") {
          downOutside = false;
          return;
        }
        downOutside = isPointerOutsideRect(event, dialog.getBoundingClientRect());
      });
      listen("pointerup", (event) => {
        if (!downOutside) return;
        downOutside = false;
        if (typeof dialog.getBoundingClientRect !== "function") return;
        if (isPointerOutsideRect(event, dialog.getBoundingClientRect())) {
          if (dialog.open && typeof dialog.close === "function") dialog.close();
          else if (typeof onClose === "function") onClose();
        }
      });
    }
  }

  return {
    hasNativeDialog,
    open() {
      if (!hasNativeDialog) return;
      if (!dialog.isConnected || dialog.open) return;
      dialog.showModal();
    },
    dispose() {
      while (cleanups.length > 0) cleanups.pop()();
    },
  };
}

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
 * 弹窗：基于原生 <dialog> 与声明式 closedby，由顶层模态原生承担焦点陷阱、惰性背景、
 * Esc 关闭与关闭后焦点返回；在无 showModal 的轻量测试 DOM 中提供等价兜底。
 * close 幂等：清理监听、关闭并移除弹窗、回调 onClose。
 *
 * @param {{el: Function, title?: string, body?: any, footer?: any, size?: string,
 *          closeOnBackdrop?: boolean, closeOnEsc?: boolean, onClose?: Function,
 *          doc?: any, triggerEl?: any, ariaLabel?: string}} options
 * @returns {{overlay: any, box: any, header: any, content: any, footer: any, open: Function, close: Function}}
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
  ariaLabel,
}) {
  const scope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);

  const overlay = el("dialog", `of-modal-overlay of-modal-overlay--${size}`);
  const box = el("div", `of-modal-box of-modal-box--${size}`);

  const header = el("div", "of-modal-header");
  const titleEl = el("h2", "of-modal-title", title);
  if (title) {
    const titleId = `of-modal-title-${++modalSeq}`;
    titleEl.setAttribute?.("id", titleId);
    overlay.setAttribute("aria-labelledby", titleId);
  } else if (ariaLabel) {
    overlay.setAttribute("aria-label", ariaLabel);
  }
  header.appendChild(titleEl);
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
  let wiring = null;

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
    wiring?.dispose();
    if (!wiring?.hasNativeDialog) {
      scope?.removeEventListener?.("keydown", onKeydown);
    }
    if (overlay.open && typeof overlay.close === "function") {
      overlay.close();
    }
    overlay.remove?.();
    if (!wiring?.hasNativeDialog) {
      triggerEl?.focus?.();
    }
    if (typeof onClose === "function") onClose();
  }

  wiring = wireNativeDialog(overlay, {
    closeOnBackdrop,
    closeOnEsc,
    onClose: close,
  });

  function open() {
    if (!closed && wiring.hasNativeDialog && overlay.isConnected && !overlay.open) {
      overlay.showModal();
    }
  }

  if (wiring.hasNativeDialog) {
    queueMicrotask(() => open());
  } else {
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    if (title) box.setAttribute("aria-label", title);
    if (!supportsDialogClosedBy()) {
      overlay.onclick = (event) => {
        if (closeOnBackdrop === true && event?.target === overlay) close();
      };
    }
    scope?.addEventListener?.("keydown", onKeydown);
  }

  return { overlay, box, header, content, footer: footerEl, open, close };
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

/** 轻量定位计算：按首选方向放置，视口溢出时自动翻转并钳制。 */
function positionHoverCard(trigger, panel, placement, scope) {
  if (typeof trigger?.getBoundingClientRect !== "function") return;
  if (typeof panel?.getBoundingClientRect !== "function") return;
  const triggerRect = trigger.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  if (!triggerRect || !panelRect) return;

  const vw =
    Number(globalThis.window?.innerWidth) ||
    Number(scope?.documentElement?.clientWidth) ||
    1024;
  const vh =
    Number(globalThis.window?.innerHeight) ||
    Number(scope?.documentElement?.clientHeight) ||
    768;
  const gap = 8;
  const pad = 8;
  const pw = Number(panelRect.width) || 0;
  const ph = Number(panelRect.height) || 0;

  let resolved = placement;
  let top = 0;
  let left = 0;

  if (placement === "bottom") {
    top = triggerRect.bottom + gap;
    if (top + ph > vh - pad && triggerRect.top - gap - ph >= pad) {
      resolved = "top";
      top = triggerRect.top - ph - gap;
    }
    left = triggerRect.left + (triggerRect.width - pw) / 2;
  } else if (placement === "left") {
    left = triggerRect.left - pw - gap;
    if (left < pad && triggerRect.right + gap + pw <= vw - pad) {
      resolved = "right";
      left = triggerRect.right + gap;
    }
    top = triggerRect.top + (triggerRect.height - ph) / 2;
  } else if (placement === "right") {
    left = triggerRect.right + gap;
    if (left + pw > vw - pad && triggerRect.left - gap - pw >= pad) {
      resolved = "left";
      left = triggerRect.left - pw - gap;
    }
    top = triggerRect.top + (triggerRect.height - ph) / 2;
  } else {
    resolved = "top";
    top = triggerRect.top - ph - gap;
    if (top < pad && triggerRect.bottom + gap + ph <= vh - pad) {
      resolved = "bottom";
      top = triggerRect.bottom + gap;
    }
    left = triggerRect.left + (triggerRect.width - pw) / 2;
  }

  const maxLeft = Math.max(pad, vw - pw - pad);
  const maxTop = Math.max(pad, vh - ph - pad);
  left = Math.min(Math.max(left, pad), maxLeft);
  top = Math.min(Math.max(top, pad), maxTop);

  if (panel.style) {
    panel.style.position = "fixed";
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }
  if (panel.dataset) panel.dataset.placement = resolved;
}

/**
 * 轻量悬浮卡：懒渲染内容，支持鼠标防抖（移入面板不关闭）、键盘聚焦/失焦、
 * 点击切换与 Escape 关闭。有几何 API 时自动翻转钳制，无几何 API 时安全降级。
 *
 * @param {{el: Function, trigger: any, renderContent: Function, placement?: string,
 *          openDelay?: number, closeDelay?: number, doc?: any}} options
 * @returns {{open: Function, close: Function, isOpen: Function, dispose: Function, panel: any}}
 */
export function createHoverCard({
  el,
  trigger,
  renderContent,
  placement = "top",
  openDelay = 120,
  closeDelay = 140,
  doc,
}) {
  const scope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);
  const panel = el("div", `of-hovercard of-hovercard--${placement}`);
  panel.hidden = true;
  panel.setAttribute?.("role", "tooltip");

  let opened = false;
  let disposed = false;
  let rendered = false;
  let openTimer = null;
  let closeTimer = null;

  function clearOpenTimer() {
    if (openTimer !== null) {
      globalThis.clearTimeout(openTimer);
      openTimer = null;
    }
  }

  function clearCloseTimer() {
    if (closeTimer !== null) {
      globalThis.clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function clearTimers() {
    clearOpenTimer();
    clearCloseTimer();
  }

  function ensureContent() {
    if (rendered) return;
    rendered = true;
    const content = typeof renderContent === "function" ? renderContent() : renderContent;
    appendContent(panel, el, content);
  }

  function mountPanel() {
    if (panel.parent || panel.parentNode) return;
    if (typeof scope?.body?.appendChild === "function") {
      scope.body.appendChild(panel);
      return;
    }
    const fallbackParent = trigger?.parent ?? trigger?.parentNode ?? null;
    if (typeof fallbackParent?.appendChild === "function") {
      fallbackParent.appendChild(panel);
    }
  }

  function onDocKeydown(event) {
    if (event?.key !== "Escape") return;
    event.preventDefault?.();
    event.stopPropagation?.();
    close();
    trigger?.focus?.();
  }

  function onDocPointerDown(event) {
    const target = event?.target;
    if (isInside(target, trigger) || isInside(target, panel)) return;
    close();
  }

  function attachDoc() {
    scope?.addEventListener?.("keydown", onDocKeydown);
    scope?.addEventListener?.("pointerdown", onDocPointerDown);
  }

  function detachDoc() {
    scope?.removeEventListener?.("keydown", onDocKeydown);
    scope?.removeEventListener?.("pointerdown", onDocPointerDown);
  }

  function open() {
    if (disposed) return;
    clearTimers();
    if (opened) {
      positionHoverCard(trigger, panel, placement, scope);
      return;
    }
    opened = true;
    ensureContent();
    mountPanel();
    panel.hidden = false;
    panel.classList?.add?.("is-open");
    trigger?.setAttribute?.("aria-expanded", "true");
    positionHoverCard(trigger, panel, placement, scope);
    attachDoc();
  }

  function close() {
    clearTimers();
    if (!opened) return;
    opened = false;
    panel.hidden = true;
    panel.classList?.remove?.("is-open");
    trigger?.setAttribute?.("aria-expanded", "false");
    detachDoc();
    panel.remove?.();
  }

  function scheduleOpen() {
    if (disposed) return;
    clearCloseTimer();
    if (opened) return;
    clearOpenTimer();
    if (openDelay <= 0) {
      open();
      return;
    }
    openTimer = globalThis.setTimeout(() => {
      openTimer = null;
      open();
    }, openDelay);
  }

  function scheduleClose() {
    clearOpenTimer();
    if (!opened) return;
    clearCloseTimer();
    if (closeDelay <= 0) {
      close();
      return;
    }
    closeTimer = globalThis.setTimeout(() => {
      closeTimer = null;
      close();
    }, closeDelay);
  }

  function onTriggerEnter() {
    scheduleOpen();
  }

  function onTriggerLeave() {
    scheduleClose();
  }

  function onTriggerFocus() {
    scheduleOpen();
  }

  function onTriggerBlur() {
    scheduleClose();
  }

  function onTriggerClick(event) {
    event?.stopPropagation?.();
    if (disposed) return;
    if (opened) close();
    else open();
  }

  function onPanelEnter() {
    clearCloseTimer();
  }

  function onPanelLeave() {
    scheduleClose();
  }

  trigger?.addEventListener?.("mouseenter", onTriggerEnter);
  trigger?.addEventListener?.("mouseleave", onTriggerLeave);
  trigger?.addEventListener?.("focus", onTriggerFocus);
  trigger?.addEventListener?.("blur", onTriggerBlur);
  trigger?.addEventListener?.("click", onTriggerClick);
  panel.addEventListener?.("mouseenter", onPanelEnter);
  panel.addEventListener?.("mouseleave", onPanelLeave);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimers();
    close();
    detachDoc();
    panel.remove?.();
    trigger?.removeEventListener?.("mouseenter", onTriggerEnter);
    trigger?.removeEventListener?.("mouseleave", onTriggerLeave);
    trigger?.removeEventListener?.("focus", onTriggerFocus);
    trigger?.removeEventListener?.("blur", onTriggerBlur);
    trigger?.removeEventListener?.("click", onTriggerClick);
    panel.removeEventListener?.("mouseenter", onPanelEnter);
    panel.removeEventListener?.("mouseleave", onPanelLeave);
  }

  return { open, close, isOpen: () => opened, dispose, panel };
}
