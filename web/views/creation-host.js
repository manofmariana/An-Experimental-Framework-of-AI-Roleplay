/**
 * 新建会话弹窗的开局创角宿主视图（零 innerHTML，import 期零副作用）。
 *
 * 拉取 `GET /api/worlds/:setId/creation-info`：
 * - 若世界包不含 `creation/index.html`，宿主区保持隐藏，零干扰；
 * - 若存在 `creation/index.html`，挂载隔离 `<iframe>` 并建立 `ofair:creation:*` 双向
 *   postMessage 桥接（下发世界包 playerDefaults / characterTemplate / avatars / maps /
 *   apiBase / theme，接收 ready / state / resize / pick-avatar，并可呼起内置头像剪裁器）。
 *
 * 供 `web/pages/play.js` 与 `web/pages/home.js` 共用。
 */

import { openAvatarCropperModal } from "./avatar-cropper.js";
import { CREATION_MSG, createCreationHostModel } from "./creation-host-model.js";

function detectTheme(docScope) {
  const html = docScope?.documentElement;
  const attr = html?.getAttribute?.("data-theme") ?? html?.dataset?.theme ?? "";
  return attr === "dark" ? "dark" : "light";
}

/**
 * 创建开局创角宿主视图实例。
 *
 * @param {{
 *   el: Function,
 *   api?: Function,
 *   win?: any,
 *   doc?: any,
 *   trackModal?: Function,
 *   openCropper?: Function,
 *   onChange?: (state: { hasCustomCreator: boolean, valid: boolean, error: string }) => void,
 * }} options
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
  const winScope = win ?? (typeof globalThis === "object" ? globalThis.window : undefined);
  const docScope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);
  const cropperFn = typeof openCropper === "function" ? openCropper : openAvatarCropperModal;

  const model = createCreationHostModel();
  let loadSeq = 0;
  let destroyed = false;
  let activeIframe = null;
  let activeCropperModal = null;
  let messageListenerAttached = false;

  const root = el("div", "ns-section ns-creation-section");
  root.hidden = true;

  const head = el("div", "ns-creation-head");
  const title = el("div", "ns-section-head", "开局角色定制");
  const badge = el("span", "ns-creation-badge", "世界包自定义界面");
  head.append(title, badge);

  const frameWrap = el("div", "ns-creation-frame-wrap");

  const errorBox = el("div", "ns-creation-error");
  errorBox.setAttribute?.("role", "alert");
  errorBox.hidden = true;

  root.append(head, frameWrap, errorBox);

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

  function postToIframe(iframe, payload) {
    try {
      iframe?.contentWindow?.postMessage?.(payload, "*");
    } catch {
      // iframe 尚未就绪或已卸载时静默忽略
    }
  }

  function postInit(iframe) {
    if (destroyed || !iframe || iframe !== activeIframe) return;
    const payload = model.getInitPayload({ theme: detectTheme(docScope) });
    postToIframe(iframe, payload);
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

  function detachIframe() {
    closeCropper();
    activeIframe = null;
    frameWrap.textContent = "";
  }

  function handlePickAvatar(iframe, data) {
    closeCropper();
    const requestId = typeof data?.requestId === "string" && data.requestId !== "" ? data.requestId : null;
    const snap = model.getSnapshot();
    const fallbackName =
      typeof snap.vars?.name === "string" && snap.vars.name.trim() !== ""
        ? snap.vars.name.trim()
        : typeof model.getInitPayload().playerDefaults?.name === "string" &&
            model.getInitPayload().playerDefaults.name.trim() !== ""
          ? model.getInitPayload().playerDefaults.name.trim()
          : "主角";
    const characterName =
      typeof data?.characterName === "string" && data.characterName.trim() !== ""
        ? data.characterName.trim()
        : fallbackName;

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
        if (!destroyed && activeIframe === iframe) {
          postToIframe(iframe, {
            type: CREATION_MSG.AVATAR_PICKED,
            requestId,
            cancelled: false,
            filename: result.filename,
            mimeType: result.mimeType,
            dataBase64: result.dataBase64,
          });
        }
      },
      onClose: () => {
        activeCropperModal = null;
        if (!confirmed && !destroyed && activeIframe === iframe) {
          postToIframe(iframe, {
            type: CREATION_MSG.AVATAR_PICKED,
            requestId,
            cancelled: true,
          });
        }
      },
    });
  }

  function onMessage(event) {
    if (destroyed || !activeIframe) return;
    if (event?.source !== activeIframe.contentWindow) return;
    const data = event?.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;

    switch (data.type) {
      case CREATION_MSG.READY:
        model.markReady();
        postInit(activeIframe);
        break;
      case CREATION_MSG.STATE:
        model.applyStateMessage(data);
        notify();
        break;
      case CREATION_MSG.RESIZE: {
        const nextHeight = model.applyResizeMessage(data);
        if (activeIframe.style) activeIframe.style.height = `${nextHeight}px`;
        break;
      }
      case CREATION_MSG.PICK_AVATAR:
        handlePickAvatar(activeIframe, data);
        break;
      default:
        break;
    }
  }

  function ensureMessageListener() {
    if (messageListenerAttached || !winScope || typeof winScope.addEventListener !== "function") return;
    winScope.addEventListener("message", onMessage);
    messageListenerAttached = true;
  }

  function removeMessageListener() {
    if (!messageListenerAttached || !winScope || typeof winScope.removeEventListener !== "function") return;
    winScope.removeEventListener("message", onMessage);
    messageListenerAttached = false;
  }

  async function loadForWorld(setId) {
    const seq = ++loadSeq;
    detachIframe();
    model.reset(setId);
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

      const iframe = el("iframe", "ns-creation-frame");
      iframe.setAttribute?.("sandbox", "allow-scripts allow-forms allow-same-origin");
      iframe.setAttribute?.("title", `${snap.worldSetId} 开局角色定制`);
      if (iframe.style) iframe.style.height = `${snap.height}px`;
      iframe.onload = () => {
        postInit(iframe);
      };
      iframe.src = snap.entryUrl;

      activeIframe = iframe;
      frameWrap.appendChild(iframe);
      root.hidden = false;
      ensureMessageListener();
      notify();
    } catch {
      // 拉取失败不阻断建会（按无自定义创角页静默收起）
      if (destroyed || seq !== loadSeq) return;
      model.reset(setId);
      root.hidden = true;
      notify();
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    loadSeq += 1;
    removeMessageListener();
    detachIframe();
    model.reset("");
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
