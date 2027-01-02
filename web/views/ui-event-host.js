/**
 * 统一世界包前端事件 iframe 宿主（零 innerHTML，import 期零副作用）。
 *
 * - `mountUiIframeHost`：创建隔离 `<iframe>`，统一处理 `ofair:ui:*` 双向 postMessage
 *   （init / ready / state / submit / resize / close / pick-avatar / avatar-picked）。
 * - `createCreationHost`：新建会话弹窗的开局创角宿主（保留事件 `creation`，嵌入态持续上报 `state`）。
 * - `createUiEventModalHost`：按世界包事件表将游玩期 `ui_event` 分流为排队模态框或 Toast 降级，
 *   并在提交时调用 `POST /api/session/ui-event/submit` 回发 `result`。
 */

import { openAvatarCropperModal } from "./avatar-cropper.js";
import {
  buildUiAvatarPickedPayload,
  buildUiInitPayload,
  buildUiResultPayload,
  clampIframeHeight,
  createCreationHostModel,
  createUiEventQueueModel,
  DEFAULT_IFRAME_HEIGHT,
  normalizeUiEventMap,
  normalizeUiMessage,
  normalizeUiSubmitMessage,
} from "./ui-event-host-model.js";

const DEFAULT_CREATION_TITLE = "开局角色定制";

function detectTheme(docScope) {
  const html = docScope?.documentElement;
  const attr = html?.getAttribute?.("data-theme") ?? html?.dataset?.theme ?? "";
  return attr === "dark" ? "dark" : "light";
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

function appendAll(parent, ...nodes) {
  for (const node of nodes) {
    if (!node) continue;
    if (typeof parent.appendChild === "function") parent.appendChild(node);
    else if (typeof parent.append === "function") parent.append(node);
  }
}

/**
 * 挂载单个隔离 iframe 事件宿主并建立双向 postMessage 桥接。
 */
export function mountUiIframeHost({
  el,
  win,
  doc,
  trackModal,
  openCropper,
  container,
  entryUrl,
  title = "",
  className = "of-ui-event-frame",
  initialHeight = DEFAULT_IFRAME_HEIGHT,
  getInitPayload,
  getAvatarCharacterName,
  onReady,
  onState,
  onSubmit,
  onClose,
  onResize,
} = {}) {
  const winScope = win ?? (typeof globalThis === "object" ? globalThis.window : undefined);
  const docScope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);
  const cropperFn = typeof openCropper === "function" ? openCropper : openAvatarCropperModal;

  let destroyed = false;
  let activeCropperModal = null;
  let listenerAttached = false;
  let loadListenerAttached = false;

  const iframe = el("iframe", className);
  iframe.setAttribute?.("sandbox", "allow-scripts allow-forms allow-same-origin");
  if (title) iframe.setAttribute?.("title", title);
  const startHeight = clampIframeHeight(initialHeight);
  if (iframe.style) iframe.style.height = `${startHeight}px`;

  function postMessage(payload) {
    if (destroyed || !payload) return;
    try {
      iframe?.contentWindow?.postMessage?.(payload, "*");
    } catch {
      // iframe 尚未就绪或已卸载时静默忽略
    }
  }

  function postInit() {
    if (destroyed || typeof getInitPayload !== "function") return;
    const payload = getInitPayload({
      theme: detectTheme(docScope),
    });
    postMessage(payload);
  }

  function closeCropper() {
    if (activeCropperModal && typeof activeCropperModal.close === "function") {
      try {
        activeCropperModal.close();
      } catch {
        // 忽略关闭异常
      }
    }
    activeCropperModal = null;
  }

  function handlePickAvatar(normalized) {
    closeCropper();
    const raw = normalized.raw;
    const requestId = nonEmptyString(raw.requestId) || null;
    const fallbackName =
      typeof getAvatarCharacterName === "function"
        ? nonEmptyString(getAvatarCharacterName()) || "主角"
        : "主角";
    const characterName = nonEmptyString(raw.characterName) || fallbackName;

    let confirmed = false;
    activeCropperModal = cropperFn({
      el,
      trackModal,
      characterId: "player",
      characterName,
      confirmLabel: "确认剪裁",
      doc: docScope,
      onConfirm: async (result) => {
        confirmed = true;
        if (!destroyed) {
          postMessage(
            buildUiAvatarPickedPayload({
              requestId,
              cancelled: false,
              filename: result?.filename,
              mimeType: result?.mimeType,
              dataBase64: result?.dataBase64,
            }),
          );
        }
      },
      onClose: () => {
        activeCropperModal = null;
        if (!confirmed && !destroyed) {
          postMessage(
            buildUiAvatarPickedPayload({
              requestId,
              cancelled: true,
            }),
          );
        }
      },
    });
  }

  function onMessage(event) {
    if (destroyed) return;
    if (event?.source !== iframe.contentWindow) return;
    const normalized = normalizeUiMessage(event?.data);
    if (!normalized) return;

    switch (normalized.kind) {
      case "ready":
        onReady?.(normalized);
        postInit();
        break;
      case "resize": {
        const nextHeight = clampIframeHeight(normalized.raw.height);
        if (iframe.style) iframe.style.height = `${nextHeight}px`;
        onResize?.(nextHeight, normalized);
        break;
      }
      case "pick_avatar":
        handlePickAvatar(normalized);
        break;
      case "state":
        onState?.(normalized.raw, normalized);
        break;
      case "submit":
        onSubmit?.(normalizeUiSubmitMessage(normalized.raw), normalized);
        break;
      case "close":
        onClose?.(normalized.raw, normalized);
        break;
      default:
        break;
    }
  }

  function handleLoad() {
    postInit();
  }

  if (typeof iframe.addEventListener === "function") {
    iframe.addEventListener("load", handleLoad);
    loadListenerAttached = true;
  } else {
    iframe.onload = handleLoad;
  }

  iframe.src = entryUrl;

  if (container) {
    appendAll(container, iframe);
  }

  if (winScope && typeof winScope.addEventListener === "function") {
    winScope.addEventListener("message", onMessage);
    listenerAttached = true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (listenerAttached && winScope && typeof winScope.removeEventListener === "function") {
      winScope.removeEventListener("message", onMessage);
      listenerAttached = false;
    }
    if (loadListenerAttached && typeof iframe.removeEventListener === "function") {
      iframe.removeEventListener("load", handleLoad);
      loadListenerAttached = false;
    } else if (iframe.onload === handleLoad) {
      iframe.onload = null;
    }
    closeCropper();
    if (container) {
      container.textContent = "";
    }
  }

  return {
    iframe,
    postMessage,
    postInit,
    destroy,
  };
}

/**
 * 创建游玩期自定义 UI 事件弹窗队列控制器。
 */
export function createUiEventModalHost({
  el,
  api,
  mountModal,
  trackModal,
  getRunId,
  win,
  doc,
  openCropper,
} = {}) {
  const winScope = win ?? (typeof globalThis === "object" ? globalThis.window : undefined);
  const docScope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);

  const queue = createUiEventQueueModel();
  const eventMapCache = new Map();
  let cachedWorldSetId = "";
  let activeSession = null;
  let opening = false;
  let epoch = 0;
  let disposed = false;
  let trackedRunId = typeof getRunId === "function" ? getRunId() : null;

  function checkRunBoundary() {
    if (typeof getRunId !== "function") return;
    const currentRunId = getRunId();
    if (currentRunId !== trackedRunId) {
      reset();
      trackedRunId = currentRunId;
    }
  }

  async function fetchContext() {
    if (typeof api !== "function") {
      throw new Error("缺少 api 注入");
    }
    return api("/api/session/ui-event/context");
  }

  async function fetchEventMap(worldSetId) {
    if (!worldSetId || typeof api !== "function") return new Map();
    const cached = eventMapCache.get(worldSetId);
    if (cached) return cached;
    const res = await api(`/api/worlds/${encodeURIComponent(worldSetId)}/ui-events`);
    const map = normalizeUiEventMap(res);
    eventMapCache.set(worldSetId, map);
    return map;
  }

  function closeActiveSession({ advance }) {
    const session = activeSession;
    if (!session || session.closed) return;
    session.closed = true;
    activeSession = null;
    if (session.keyTarget && typeof session.keyTarget.removeEventListener === "function") {
      session.keyTarget.removeEventListener("keydown", session.onKeydown);
    }
    session.host?.destroy();
    if (typeof session.untrackClose === "function") {
      session.untrackClose();
    } else {
      session.backdrop?.remove?.();
    }
    if (advance && !disposed && session.epoch === epoch) {
      queue.finishCurrent();
      void openNext();
    }
  }

  async function openNext() {
    if (disposed || activeSession !== null || opening) return;
    const next = queue.activateNext();
    if (!next) return;

    opening = true;
    const myEpoch = epoch;
    const { item, entry } = next;

    let ctx = null;
    let ctxError = null;
    try {
      ctx = await fetchContext();
      if (ctx && typeof ctx.worldSetId === "string" && ctx.worldSetId !== "") {
        cachedWorldSetId = ctx.worldSetId;
      }
    } catch (err) {
      ctxError = err instanceof Error && err.message ? err.message : String(err ?? "加载事件上下文失败");
    }

    opening = false;
    if (disposed || myEpoch !== epoch) return;

    const titleText =
      nonEmptyString(entry.title) ||
      nonEmptyString(item?.payload?.title) ||
      nonEmptyString(item?.event) ||
      "事件";

    const backdrop = el("div", "of-modal-backdrop");
    backdrop.setAttribute?.("role", "presentation");

    const modal = el("div", "of-modal of-ui-event-modal");
    modal.setAttribute?.("role", "dialog");
    modal.setAttribute?.("aria-modal", "true");
    modal.setAttribute?.("aria-label", titleText);

    const header = el("div", "of-modal-header of-ui-event-header");
    const titleEl = el("h2", "of-modal-title of-ui-event-title", titleText);
    const closeBtn = el("button", "of-modal-close of-ui-event-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute?.("aria-label", "关闭");
    appendAll(header, titleEl, closeBtn);

    const errorEl = el("div", "of-ui-event-error");
    errorEl.setAttribute?.("role", "alert");
    if (ctxError) {
      errorEl.textContent = ctxError;
      errorEl.hidden = false;
    } else {
      errorEl.hidden = true;
    }

    const frameWrap = el("div", "of-ui-event-frame-wrap");
    appendAll(modal, header, errorEl, frameWrap);
    appendAll(backdrop, modal);

    function setError(message) {
      const msg = nonEmptyString(message);
      errorEl.textContent = msg;
      errorEl.hidden = msg === "";
    }

    function clearError() {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }

    const session = {
      epoch: myEpoch,
      closed: false,
      submitting: false,
      closing: false,
      resolved: false,
      pendingId: nonEmptyString(item.pendingId) || null,
      worldSetId: nonEmptyString(ctx?.worldSetId) || cachedWorldSetId,
      revision:
        typeof ctx?.revision === "number" && Number.isFinite(ctx.revision)
          ? ctx.revision
          : null,
      world: ctx?.world ?? null,
      player: ctx?.player ?? null,
      backdrop,
      host: null,
      untrackClose: null,
      keyTarget:
        docScope && typeof docScope.addEventListener === "function"
          ? docScope
          : winScope && typeof winScope.addEventListener === "function"
            ? winScope
            : null,
      onKeydown: null,
    };

    async function submitDismiss() {
      const body = {
        baseRevision: session.revision,
        event: item.event,
        dismiss: true,
        pendingId: session.pendingId,
      };
      try {
        return await api("/api/session/ui-event/submit", "POST", body);
      } catch (err) {
        if (err?.code !== "REVISION_CONFLICT") throw err;
        const latest = await fetchContext();
        if (typeof latest?.revision !== "number" || !Number.isFinite(latest.revision)) {
          throw err;
        }
        session.revision = latest.revision;
        return await api("/api/session/ui-event/submit", "POST", {
          ...body,
          baseRevision: session.revision,
        });
      }
    }

    const closeCurrent = async () => {
      if (activeSession !== session || session.closed) return;
      if (session.closing) return;
      if (session.pendingId !== null && !session.resolved) {
        session.closing = true;
        clearError();
        try {
          const res = await submitDismiss();
          if (disposed || session.epoch !== epoch) return;
          if (typeof res?.revision === "number" && Number.isFinite(res.revision)) {
            session.revision = res.revision;
          }
          session.resolved = true;
          session.closing = false;
          closeActiveSession({ advance: true });
        } catch (err) {
          session.closing = false;
          if (disposed || session.epoch !== epoch) return;
          const msg =
            err instanceof Error && err.message
              ? err.message
              : String(err ?? "放弃界面事件失败");
          setError(msg);
        }
        return;
      }
      closeActiveSession({ advance: true });
    };

    closeBtn.onclick = () => {
      void closeCurrent();
    };
    backdrop.onclick = (event) => {
      if (event?.target === backdrop) void closeCurrent();
    };
    session.onKeydown = (event) => {
      if (event?.key === "Escape") {
        event.preventDefault?.();
        void closeCurrent();
      }
    };

    if (typeof mountModal === "function") {
      mountModal(backdrop);
    } else {
      appendAll(docScope?.body, backdrop);
    }
    if (typeof trackModal === "function") {
      session.untrackClose = trackModal(backdrop);
    }
    if (session.keyTarget) {
      session.keyTarget.addEventListener("keydown", session.onKeydown);
    }

    activeSession = session;

    session.host = mountUiIframeHost({
      el,
      win: winScope,
      doc: docScope,
      trackModal,
      openCropper,
      container: frameWrap,
      entryUrl: entry.entryUrl,
      title: titleText,
      className: "of-ui-event-frame",
      initialHeight: DEFAULT_IFRAME_HEIGHT,
      getInitPayload: ({ theme }) =>
        buildUiInitPayload({
          event: item.event,
          payload: item.payload ?? null,
          revision: session.revision,
          worldSetId: session.worldSetId,
          theme,
          world: session.world,
          player: session.player,
        }),
      getAvatarCharacterName: () =>
        nonEmptyString(session.player?.name) || "主角",
      onSubmit: async ({ requestId, vars }) => {
        if (session.closed || disposed || session.epoch !== epoch) return;
        if (session.submitting) {
          session.host?.postMessage(
            buildUiResultPayload({
              requestId,
              ok: false,
              error: "正在提交中，请稍候",
            }),
          );
          return;
        }
        if (!vars || Object.keys(vars).length === 0) {
          const msg = "提交内容不能为空";
          setError(msg);
          session.host?.postMessage(
            buildUiResultPayload({ requestId, ok: false, error: msg }),
          );
          return;
        }

        session.submitting = true;
        try {
          const res = await api("/api/session/ui-event/submit", "POST", {
            baseRevision: session.revision,
            event: item.event,
            vars,
            ...(session.pendingId !== null ? { pendingId: session.pendingId } : {}),
          });
          session.resolved = true;
          if (session.closed || disposed || session.epoch !== epoch) return;
          if (typeof res?.revision === "number" && Number.isFinite(res.revision)) {
            session.revision = res.revision;
          }
          clearError();
          session.host?.postMessage(
            buildUiResultPayload({
              requestId,
              ok: true,
              revision: session.revision,
              ...(res?.changedPaths !== undefined ? { changedPaths: res.changedPaths } : {}),
            }),
          );
        } catch (err) {
          if (session.closed || disposed || session.epoch !== epoch) return;
          const msg =
            err instanceof Error && err.message
              ? err.message
              : String(err ?? "提交失败");
          setError(msg);
          session.host?.postMessage(
            buildUiResultPayload({ requestId, ok: false, error: msg }),
          );
        } finally {
          session.submitting = false;
        }
      },
      onClose: () => {
        void closeCurrent();
      },
    });
  }

  async function prefetch(worldSetId) {
    if (disposed) return new Map();
    checkRunBoundary();
    const myEpoch = epoch;
    try {
      let setId = nonEmptyString(worldSetId) || cachedWorldSetId;
      if (!setId) {
        const ctx = await fetchContext();
        if (disposed || myEpoch !== epoch) return new Map();
        setId = nonEmptyString(ctx?.worldSetId);
      }
      if (!setId) return new Map();
      cachedWorldSetId = setId;
      return await fetchEventMap(setId);
    } catch {
      return new Map();
    }
  }

  async function handleUiEvents(items, { onFallbackToast } = {}) {
    if (disposed) return { queuedCount: 0, fallbackItems: [] };
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return { queuedCount: 0, fallbackItems: [] };

    checkRunBoundary();
    const myEpoch = epoch;
    const fallback = typeof onFallbackToast === "function" ? onFallbackToast : null;

    try {
      let setId = cachedWorldSetId;
      if (!setId) {
        const ctx = await fetchContext();
        if (disposed || myEpoch !== epoch) return { queuedCount: 0, fallbackItems: [] };
        setId = nonEmptyString(ctx?.worldSetId);
        if (setId) cachedWorldSetId = setId;
      }
      const eventMap = setId ? await fetchEventMap(setId) : new Map();
      if (disposed || myEpoch !== epoch) return { queuedCount: 0, fallbackItems: [] };

      const { queuedCount, fallbackItems } = queue.partitionAndEnqueue(list, eventMap, {
        activePendingId: activeSession?.pendingId ?? null,
      });
      for (const item of fallbackItems) {
        fallback?.(item);
      }
      if (queuedCount > 0 && activeSession === null && !opening) {
        await openNext();
      }
      return { queuedCount, fallbackItems };
    } catch {
      if (disposed || myEpoch !== epoch) return { queuedCount: 0, fallbackItems: [] };
      for (const item of list) {
        fallback?.(item);
      }
      return { queuedCount: 0, fallbackItems: [...list] };
    }
  }

  async function syncPendingEvents({ onFallbackToast } = {}) {
    if (disposed) return { queuedCount: 0, fallbackItems: [] };
    const myEpoch = epoch;
    let ctx;
    try {
      ctx = await fetchContext();
    } catch {
      return { queuedCount: 0, fallbackItems: [] };
    }
    if (disposed || myEpoch !== epoch) return { queuedCount: 0, fallbackItems: [] };
    if (ctx && typeof ctx.worldSetId === "string" && ctx.worldSetId !== "") {
      cachedWorldSetId = ctx.worldSetId;
    }
    const pendingItems = Array.isArray(ctx?.pendingUiEvents) ? ctx.pendingUiEvents : [];
    if (pendingItems.length === 0) return { queuedCount: 0, fallbackItems: [] };
    return handleUiEvents(pendingItems, {
      ...(typeof onFallbackToast === "function" ? { onFallbackToast } : {}),
    });
  }

  function reset() {
    epoch += 1;
    opening = false;
    cachedWorldSetId = "";
    eventMapCache.clear();
    queue.clear();
    trackedRunId = typeof getRunId === "function" ? getRunId() : null;
    closeActiveSession({ advance: false });
  }

  function dispose() {
    disposed = true;
    reset();
  }

  return {
    prefetch,
    handleUiEvents,
    syncPendingEvents,
    reset,
    dispose,
  };
}

/**
 * 创建开局创角宿主视图实例（内置保留事件 `creation`，嵌入新建会话弹窗）。
 */
export function createCreationHost({
  el,
  api,
  win,
  doc,
  trackModal,
  openCropper,
  onChange,
} = {}) {
  const model = createCreationHostModel();
  let loadSeq = 0;
  let destroyed = false;
  let activeHost = null;

  const root = el("div", "ns-section ns-creation-section");
  root.hidden = true;

  const head = el("div", "ns-creation-head");
  const title = el("div", "ns-section-head", DEFAULT_CREATION_TITLE);
  const badge = el("span", "ns-creation-badge", "世界包自定义界面");
  appendAll(head, title, badge);

  const frameWrap = el("div", "ns-creation-frame-wrap");

  const errorBox = el("div", "ns-creation-error");
  errorBox.setAttribute?.("role", "alert");
  errorBox.hidden = true;

  appendAll(root, head, frameWrap, errorBox);

  function syncErrorBox() {
    const msg = model.getError();
    const show = model.getSnapshot().hasCustomCreator && !model.isValid() && msg !== "";
    errorBox.textContent = show ? msg : "";
    errorBox.hidden = !show;
  }

  function notify() {
    syncErrorBox();
    if (typeof onChange === "function") {
      onChange({
        hasCustomCreator: model.getSnapshot().hasCustomCreator,
        valid: model.isValid(),
        error: model.getError(),
      });
    }
  }

  function detachHost() {
    if (activeHost) {
      activeHost.destroy();
      activeHost = null;
    } else {
      frameWrap.textContent = "";
    }
  }

  async function loadForWorld(setId) {
    const seq = ++loadSeq;
    detachHost();
    model.reset(setId);
    title.textContent = DEFAULT_CREATION_TITLE;
    root.hidden = true;
    notify();

    if (destroyed || typeof api !== "function" || !setId) return;
    try {
      const info = await api(`/api/worlds/${encodeURIComponent(setId)}/creation-info`);
      if (destroyed || seq !== loadSeq) return;
      const snap = model.loadInfo(info);
      if (!snap.hasCustomCreator || !snap.entryUrl) {
        root.hidden = true;
        notify();
        return;
      }

      const displayTitle = snap.title || DEFAULT_CREATION_TITLE;
      title.textContent = displayTitle;
      root.hidden = false;

      activeHost = mountUiIframeHost({
        el,
        win,
        doc,
        trackModal,
        openCropper,
        container: frameWrap,
        entryUrl: snap.entryUrl,
        title: `${snap.worldSetId} ${displayTitle}`,
        className: "ns-creation-frame",
        initialHeight: snap.height,
        getInitPayload: (opts) => model.getInitPayload(opts),
        getAvatarCharacterName: () => {
          const current = model.getSnapshot();
          if (typeof current.vars?.name === "string" && current.vars.name.trim() !== "") {
            return current.vars.name.trim();
          }
          const defaultName = model.getInitPayload().playerDefaults?.name;
          if (typeof defaultName === "string" && defaultName.trim() !== "") {
            return defaultName.trim();
          }
          return "主角";
        },
        onReady: () => {
          model.markReady();
        },
        onState: (data) => {
          model.applyStateMessage(data);
          notify();
        },
        onResize: (height) => {
          model.applyResizeMessage({ height });
        },
      });

      notify();
    } catch {
      if (destroyed || seq !== loadSeq) return;
      model.reset(setId);
      title.textContent = DEFAULT_CREATION_TITLE;
      root.hidden = true;
      notify();
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    loadSeq += 1;
    detachHost();
    model.reset("");
    title.textContent = DEFAULT_CREATION_TITLE;
    root.hidden = true;
  }

  return {
    root,
    loadForWorld,
    hasCustomCreator: () => model.getSnapshot().hasCustomCreator,
    isValid: () => model.isValid(),
    getError: () => model.getError(),
    getPlayerOverrides: () => model.getPlayerOverrides(),
    destroy,
  };
}
