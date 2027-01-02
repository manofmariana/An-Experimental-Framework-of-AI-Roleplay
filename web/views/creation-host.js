/**
 * 新建会话弹窗的开局创角宿主视图（零 innerHTML，import 期零副作用）。
 *
 * 拉取 `GET /api/worlds/:setId/creation-info`：
 * - 若世界包不含自定义创角页，宿主区保持隐藏，零干扰；
 * - 若存在自定义创角页，复用 `mountUiIframeHost` 挂载隔离 `<iframe>` 并支持
 *   新版 `ofair:ui:*` 与旧版 `ofair:creation:*` 双向 postMessage 桥接（含内置头像剪裁器）。
 *
 * 供 `web/pages/play.js` 与 `web/pages/home.js` 共用。
 */

import { createCreationHostModel } from "./creation-host-model.js";
import { mountUiIframeHost } from "./ui-event-host.js";

const DEFAULT_CREATION_TITLE = "开局角色定制";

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
  const model = createCreationHostModel();
  let loadSeq = 0;
  let destroyed = false;
  let activeHost = null;

  const root = el("div", "ns-section ns-creation-section");
  root.hidden = true;

  const head = el("div", "ns-creation-head");
  const title = el("div", "ns-section-head", DEFAULT_CREATION_TITLE);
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
