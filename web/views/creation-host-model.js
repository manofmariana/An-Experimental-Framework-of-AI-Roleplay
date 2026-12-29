/**
 * 开局创角 iframe 桥接纯逻辑模型（零 DOM、零网络、import 期零副作用）。
 *
 * 负责维护世界包 `creation/index.html` 经 postMessage 上报的创角状态，
 * 规范化双向协议载荷，并合成提交给 `new_session` 的 `playerOverrides`。
 */

export const CREATION_PROTOCOL_VERSION = 1;

export const CREATION_MSG = Object.freeze({
  READY: "ofair:creation:ready",
  INIT: "ofair:creation:init",
  STATE: "ofair:creation:state",
  RESIZE: "ofair:creation:resize",
  PICK_AVATAR: "ofair:creation:pick-avatar",
  AVATAR_PICKED: "ofair:creation:avatar-picked",
});

export const DEFAULT_IFRAME_HEIGHT = 420;
export const MIN_IFRAME_HEIGHT = 180;
export const MAX_IFRAME_HEIGHT = 1200;

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 将 iframe 高度限制在安全像素区间，非法值回落默认高度。 */
export function clampIframeHeight(
  raw,
  { min = MIN_IFRAME_HEIGHT, max = MAX_IFRAME_HEIGHT, fallback = DEFAULT_IFRAME_HEIGHT } = {},
) {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/** 规范化自定义上传头像载荷；不完整则返回 undefined。 */
export function normalizeAvatarUpload(raw) {
  if (!isPlainObject(raw)) return undefined;
  const filename = typeof raw.filename === "string" ? raw.filename.trim() : "";
  const dataBase64 = typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";
  if (filename === "" || dataBase64 === "") return undefined;
  return { filename, dataBase64 };
}

/** 规范化创角页上报的 `ofair:creation:state` 消息。 */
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

/** 构造宿主下发给创角 iframe 的 `ofair:creation:init` 载荷。 */
export function buildCreationInitPayload(info, options = {}) {
  const worldSetId = typeof info?.worldSetId === "string" ? info.worldSetId : "";
  const theme = options?.theme === "dark" ? "dark" : "light";
  return {
    type: CREATION_MSG.INIT,
    protocolVersion: CREATION_PROTOCOL_VERSION,
    worldSetId,
    theme,
    playerDefaults: isPlainObject(info?.playerDefaults) ? info.playerDefaults : null,
    characterTemplate: isPlainObject(info?.characterTemplate) ? info.characterTemplate : null,
    avatars: Array.isArray(info?.avatars) ? info.avatars : [],
    maps: isPlainObject(info?.maps) ? info.maps : null,
    apiBase: worldSetId !== "" ? `/api/worlds/${encodeURIComponent(worldSetId)}` : "",
  };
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
    const hasCustomCreator = info?.hasCustomCreator === true && typeof info?.entryUrl === "string" && info.entryUrl !== "";
    state = {
      worldSetId,
      info: isPlainObject(info) ? info : null,
      hasCustomCreator,
      entryUrl: hasCustomCreator ? info.entryUrl : null,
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
