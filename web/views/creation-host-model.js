/**
 * 开局创角 iframe 桥接纯逻辑模型（零 DOM、零网络、import 期零副作用）。
 *
 * 复用统一 `ui-event-host-model.js` 协议层，向下兼容旧版 `ofair:creation:*` 页面
 * 与新版 `ofair:ui:*`（`event: "creation"`）页面，并合成提交给 `new_session` 的 `playerOverrides`。
 */

import {
  buildUiInitPayload,
  clampIframeHeight,
  DEFAULT_IFRAME_HEIGHT,
  LEGACY_CREATION_MSG,
  MAX_IFRAME_HEIGHT,
  MIN_IFRAME_HEIGHT,
  normalizeAvatarUpload,
  UI_PROTOCOL_VERSION,
} from "./ui-event-host-model.js";

export {
  clampIframeHeight,
  DEFAULT_IFRAME_HEIGHT,
  MAX_IFRAME_HEIGHT,
  MIN_IFRAME_HEIGHT,
  normalizeAvatarUpload,
};

export const CREATION_PROTOCOL_VERSION = UI_PROTOCOL_VERSION;
export const CREATION_MSG = LEGACY_CREATION_MSG;

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 规范化创角页上报的 `state` 消息（兼容 `ofair:creation:state` 与 `ofair:ui:state`）。 */
export function normalizeCreationStateMessage(msg) {
  const source = isPlainObject(msg) ? msg : {};
  const valid = typeof source.valid === "boolean" ? source.valid : true;
  const error = typeof source.error === "string" ? source.error.trim() : "";

  const vars = {};
  if (isPlainObject(source.vars)) {
    for (const [key, value] of Object.entries(source.vars)) {
      if (typeof key !== "string" || key === "" || UNSAFE_KEYS.has(key)) continue;
      if (value === undefined) continue;
      vars[key] = value;
    }
  }

  let avatar;
  if (source.avatar === null) {
    avatar = null;
  } else if (typeof source.avatar === "string" && source.avatar.trim() !== "") {
    avatar = source.avatar.trim();
  }

  const avatarUpload = normalizeAvatarUpload(source.avatarUpload);
  return { valid, error, vars, avatar, avatarUpload };
}

/**
 * 构造宿主下发给创角 iframe 的初始化载荷。
 * 当 `options.legacy === false` 或未指定且 `info.protocol === "ui"` 时产出 `ofair:ui:init`，
 * 否则产出兼容旧版的 `ofair:creation:init`。
 */
export function buildCreationInitPayload(info, options = {}) {
  const worldSetId = typeof info?.worldSetId === "string" ? info.worldSetId : "";
  const theme = options?.theme === "dark" ? "dark" : "light";
  const protocol =
    options?.legacy === true
      ? "legacy_creation"
      : options?.legacy === false
        ? "ui"
        : info?.protocol === "ui"
          ? "ui"
          : "legacy_creation";

  return buildUiInitPayload({
    protocol,
    event: "creation",
    worldSetId,
    theme,
    playerDefaults: isPlainObject(info?.playerDefaults) ? info.playerDefaults : null,
    characterTemplate: isPlainObject(info?.characterTemplate) ? info.characterTemplate : null,
    avatars: Array.isArray(info?.avatars) ? info.avatars : [],
    maps: isPlainObject(info?.maps) ? info.maps : null,
    apiBase: worldSetId !== "" ? `/api/worlds/${encodeURIComponent(worldSetId)}` : "",
  });
}

/**
 * 由规范化创角态构造 `new_session.playerOverrides`；
 * 没有任何覆写字段时返回 `undefined`（避免发送空对象）。
 */
export function buildPlayerOverrides(state) {
  if (!isPlainObject(state)) return undefined;
  const out = {};

  if (isPlainObject(state.vars)) {
    const cleanVars = {};
    for (const [key, value] of Object.entries(state.vars)) {
      if (typeof key !== "string" || key === "" || UNSAFE_KEYS.has(key)) continue;
      if (value === undefined) continue;
      cleanVars[key] = value;
    }
    if (Object.keys(cleanVars).length > 0) {
      out.vars = cleanVars;
    }
  }

  const upload = normalizeAvatarUpload(state.avatarUpload);
  if (upload) {
    out.avatarUpload = upload;
  } else if (state.avatar === null) {
    out.avatar = null;
  } else if (typeof state.avatar === "string" && state.avatar.trim() !== "") {
    out.avatar = state.avatar.trim();
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/** 创建开局创角宿主状态模型。 */
export function createCreationHostModel() {
  let state = {
    worldSetId: "",
    info: null,
    hasCustomCreator: false,
    entryUrl: null,
    protocol: "legacy_creation",
    title: "",
    ready: false,
    valid: true,
    error: "",
    vars: {},
    avatar: undefined,
    avatarUpload: undefined,
    height: DEFAULT_IFRAME_HEIGHT,
  };

  function reset(worldSetId = "") {
    state = {
      worldSetId: typeof worldSetId === "string" ? worldSetId : "",
      info: null,
      hasCustomCreator: false,
      entryUrl: null,
      protocol: "legacy_creation",
      title: "",
      ready: false,
      valid: true,
      error: "",
      vars: {},
      avatar: undefined,
      avatarUpload: undefined,
      height: DEFAULT_IFRAME_HEIGHT,
    };
  }

  function loadInfo(info) {
    const worldSetId = typeof info?.worldSetId === "string" ? info.worldSetId : "";
    const hasCustomCreator =
      info?.hasCustomCreator === true && typeof info?.entryUrl === "string" && info.entryUrl !== "";
    const protocol = info?.protocol === "ui" ? "ui" : "legacy_creation";
    const title = typeof info?.title === "string" && info.title.trim() !== "" ? info.title.trim() : "";
    state = {
      worldSetId,
      info: isPlainObject(info) ? info : null,
      hasCustomCreator,
      entryUrl: hasCustomCreator ? info.entryUrl : null,
      protocol,
      title,
      ready: false,
      valid: true,
      error: "",
      vars: {},
      avatar: undefined,
      avatarUpload: undefined,
      height: DEFAULT_IFRAME_HEIGHT,
    };
    return getSnapshot();
  }

  function markReady() {
    state.ready = true;
  }

  function applyStateMessage(msg) {
    const normalized = normalizeCreationStateMessage(msg);
    state.valid = normalized.valid;
    state.error = normalized.error;
    state.vars = normalized.vars;
    state.avatar = normalized.avatar;
    state.avatarUpload = normalized.avatarUpload;
    return getSnapshot();
  }

  function applyResizeMessage(msg) {
    const next = clampIframeHeight(msg?.height);
    state.height = next;
    return next;
  }

  function getInitPayload(options = {}) {
    return buildCreationInitPayload(state.info, options);
  }

  function getPlayerOverrides() {
    if (!state.hasCustomCreator) return undefined;
    return buildPlayerOverrides(state);
  }

  function isValid() {
    if (!state.hasCustomCreator) return true;
    return state.valid;
  }

  function getError() {
    if (!state.hasCustomCreator) return "";
    return state.error;
  }

  function getSnapshot() {
    return {
      worldSetId: state.worldSetId,
      hasCustomCreator: state.hasCustomCreator,
      entryUrl: state.entryUrl,
      protocol: state.protocol,
      title: state.title,
      ready: state.ready,
      valid: state.valid,
      error: state.error,
      vars: { ...state.vars },
      avatar: state.avatar,
      avatarUpload: state.avatarUpload ? { ...state.avatarUpload } : undefined,
      height: state.height,
    };
  }

  return {
    reset,
    loadInfo,
    markReady,
    applyStateMessage,
    applyResizeMessage,
    getInitPayload,
    getPlayerOverrides,
    isValid,
    getError,
    getSnapshot,
  };
}
