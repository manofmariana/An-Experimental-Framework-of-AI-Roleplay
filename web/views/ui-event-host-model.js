/**
 * 统一世界包前端事件 iframe 协议与队列纯逻辑模型（零 DOM、零网络、import 期零副作用）。
 *
 * 兼容两套 postMessage 协议：
 * - 新协议 `ofair:ui:*`（统一覆盖开局 `creation` 与游玩期自定义事件）
 * - 旧协议 `ofair:creation:*`（兼容存量世界包 `creation/index.html`）
 */

export const UI_PROTOCOL_VERSION = 1;

export const UI_MSG = Object.freeze({
  READY: "ofair:ui:ready",
  INIT: "ofair:ui:init",
  STATE: "ofair:ui:state",
  SUBMIT: "ofair:ui:submit",
  RESULT: "ofair:ui:result",
  RESIZE: "ofair:ui:resize",
  CLOSE: "ofair:ui:close",
  PICK_AVATAR: "ofair:ui:pick-avatar",
  AVATAR_PICKED: "ofair:ui:avatar-picked",
});

export const LEGACY_CREATION_MSG = Object.freeze({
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

function sanitizeVars(rawVars) {
  const vars = {};
  if (!isPlainObject(rawVars)) return vars;
  for (const [key, value] of Object.entries(rawVars)) {
    if (typeof key !== "string" || key === "" || UNSAFE_KEYS.has(key)) continue;
    if (value === undefined) continue;
    vars[key] = value;
  }
  return vars;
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

/**
 * 识别并标准化 `ofair:ui:*` 与旧 `ofair:creation:*` 上行消息。
 * 非本协议消息返回 `null`。
 */
export function normalizeUiMessage(raw) {
  if (!isPlainObject(raw) || typeof raw.type !== "string") return null;
  switch (raw.type) {
    case UI_MSG.READY:
      return { kind: "ready", legacy: false, raw };
    case UI_MSG.STATE:
      return { kind: "state", legacy: false, raw };
    case UI_MSG.SUBMIT:
      return { kind: "submit", legacy: false, raw };
    case UI_MSG.RESIZE:
      return { kind: "resize", legacy: false, raw };
    case UI_MSG.CLOSE:
      return { kind: "close", legacy: false, raw };
    case UI_MSG.PICK_AVATAR:
      return { kind: "pick_avatar", legacy: false, raw };
    case LEGACY_CREATION_MSG.READY:
      return { kind: "ready", legacy: true, raw };
    case LEGACY_CREATION_MSG.STATE:
      return { kind: "state", legacy: true, raw };
    case LEGACY_CREATION_MSG.RESIZE:
      return { kind: "resize", legacy: true, raw };
    case LEGACY_CREATION_MSG.PICK_AVATAR:
      return { kind: "pick_avatar", legacy: true, raw };
    default:
      return null;
  }
}

/** 规范化游玩期提交消息 `ofair:ui:submit`，过滤危险键与 undefined 值。 */
export function normalizeUiSubmitMessage(msg) {
  const source = isPlainObject(msg) ? msg : {};
  const requestId =
    typeof source.requestId === "string" && source.requestId !== "" ? source.requestId : null;
  const vars = sanitizeVars(source.vars);
  return { requestId, vars };
}

/**
 * 构造宿主下发给 iframe 的初始化载荷。
 * - `protocol === "legacy_creation"` 时产出旧版 `ofair:creation:init` 载荷；
 * - 否则产出新版 `ofair:ui:init` 载荷（`event === "creation"` 带创角上下文，游玩期带会话上下文）。
 */
export function buildUiInitPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const worldSetId = typeof opts.worldSetId === "string" ? opts.worldSetId : "";
  const theme = opts.theme === "dark" ? "dark" : "light";
  const apiBase =
    typeof opts.apiBase === "string"
      ? opts.apiBase
      : worldSetId !== ""
        ? `/api/worlds/${encodeURIComponent(worldSetId)}`
        : "";

  if (opts.protocol === "legacy_creation") {
    return {
      type: LEGACY_CREATION_MSG.INIT,
      protocolVersion: UI_PROTOCOL_VERSION,
      worldSetId,
      theme,
      playerDefaults: isPlainObject(opts.playerDefaults) ? opts.playerDefaults : null,
      characterTemplate: isPlainObject(opts.characterTemplate) ? opts.characterTemplate : null,
      avatars: Array.isArray(opts.avatars) ? opts.avatars : [],
      maps: isPlainObject(opts.maps) ? opts.maps : null,
      apiBase,
    };
  }

  const event = typeof opts.event === "string" ? opts.event : "";
  const base = {
    type: UI_MSG.INIT,
    protocolVersion: UI_PROTOCOL_VERSION,
    event,
    worldSetId,
    theme,
    apiBase,
  };

  if (event === "creation") {
    return {
      ...base,
      playerDefaults: isPlainObject(opts.playerDefaults) ? opts.playerDefaults : null,
      characterTemplate: isPlainObject(opts.characterTemplate) ? opts.characterTemplate : null,
      avatars: Array.isArray(opts.avatars) ? opts.avatars : [],
      maps: isPlainObject(opts.maps) ? opts.maps : null,
    };
  }

  return {
    ...base,
    revision:
      typeof opts.revision === "number" && Number.isFinite(opts.revision) ? opts.revision : null,
    payload: opts.payload !== undefined ? opts.payload : null,
    world: isPlainObject(opts.world) ? opts.world : null,
    player: isPlainObject(opts.player) ? opts.player : null,
  };
}

/** 构造头像剪裁结果回发载荷；按 `legacy` 切换新旧消息类型。 */
export function buildUiAvatarPickedPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const type = opts.legacy === true ? LEGACY_CREATION_MSG.AVATAR_PICKED : UI_MSG.AVATAR_PICKED;
  const requestId =
    typeof opts.requestId === "string" && opts.requestId !== "" ? opts.requestId : null;
  if (opts.cancelled === true) {
    return { type, requestId, cancelled: true };
  }
  const out = { type, requestId, cancelled: false };
  if (opts.filename !== undefined) out.filename = opts.filename;
  if (opts.mimeType !== undefined) out.mimeType = opts.mimeType;
  if (opts.dataBase64 !== undefined) out.dataBase64 = opts.dataBase64;
  return out;
}

/** 构造游玩期提交结果回发载荷 `ofair:ui:result`。 */
export function buildUiResultPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const requestId =
    typeof opts.requestId === "string" && opts.requestId !== "" ? opts.requestId : null;
  const out = {
    type: UI_MSG.RESULT,
    requestId,
    ok: opts.ok === true,
  };
  if (opts.revision !== undefined) out.revision = opts.revision;
  if (opts.changedPaths !== undefined) out.changedPaths = opts.changedPaths;
  if (typeof opts.error === "string" && opts.error !== "") out.error = opts.error;
  return out;
}

function lookupEventEntry(eventMap, eventName) {
  if (!eventMap || typeof eventName !== "string" || eventName === "" || UNSAFE_KEYS.has(eventName)) {
    return null;
  }
  if (eventMap instanceof Map) {
    return eventMap.get(eventName) ?? null;
  }
  if (isPlainObject(eventMap) && Object.prototype.hasOwnProperty.call(eventMap, eventName)) {
    return eventMap[eventName] ?? null;
  }
  return null;
}

/**
 * 将 `GET /api/worlds/:setId/ui-events` 响应规范化为 `Map<eventName, entry>`。
 * 兼容 `{ events: [...] }`、`{ events: { ... } }`、`{ items: [...] }` 与数组形式。
 */
export function normalizeUiEventMap(raw) {
  const map = new Map();
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw.events)
      ? raw.events
      : isPlainObject(raw) && Array.isArray(raw.items)
        ? raw.items
        : null;

  if (list !== null) {
    for (const entry of list) {
      if (!isPlainObject(entry)) continue;
      const event = typeof entry.event === "string" ? entry.event.trim() : "";
      const entryUrl = typeof entry.entryUrl === "string" ? entry.entryUrl.trim() : "";
      if (event === "" || entryUrl === "" || UNSAFE_KEYS.has(event)) continue;
      map.set(event, {
        ...entry,
        event,
        entryUrl,
        ...(typeof entry.title === "string" ? { title: entry.title.trim() } : {}),
      });
    }
    return map;
  }

  if (isPlainObject(raw) && isPlainObject(raw.events)) {
    for (const [key, entry] of Object.entries(raw.events)) {
      if (key === "" || UNSAFE_KEYS.has(key) || !isPlainObject(entry)) continue;
      const entryUrl = typeof entry.entryUrl === "string" ? entry.entryUrl.trim() : "";
      if (entryUrl === "") continue;
      const event = typeof entry.event === "string" && entry.event.trim() !== "" ? entry.event.trim() : key;
      map.set(key, {
        ...entry,
        event,
        entryUrl,
        ...(typeof entry.title === "string" ? { title: entry.title.trim() } : {}),
      });
    }
  }
  return map;
}

/** 创建游玩期弹窗事件队列模型。 */
export function createUiEventQueueModel() {
  const pending = [];
  let active = null;

  function partitionAndEnqueue(items, eventMap) {
    const list = Array.isArray(items) ? items : [];
    const fallbackItems = [];
    let queuedCount = 0;

    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const eventName = typeof item.event === "string" ? item.event.trim() : "";
      const entry = eventName !== "" && eventName !== "creation" ? lookupEventEntry(eventMap, eventName) : null;
      const entryUrl = isPlainObject(entry) && typeof entry.entryUrl === "string" ? entry.entryUrl.trim() : "";

      if (entryUrl !== "") {
        pending.push({
          item,
          entry: { ...entry, event: eventName, entryUrl },
        });
        queuedCount += 1;
      } else {
        fallbackItems.push(item);
      }
    }

    return { queuedCount, fallbackItems };
  }

  function current() {
    return active;
  }

  function activateNext() {
    if (active === null && pending.length > 0) {
      active = pending.shift();
    }
    return active;
  }

  function finishCurrent() {
    active = null;
    return activateNext();
  }

  function clear() {
    active = null;
    pending.length = 0;
  }

  return {
    partitionAndEnqueue,
    current,
    activateNext,
    finishCurrent,
    clear,
  };
}
