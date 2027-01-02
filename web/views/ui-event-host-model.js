/**
 * 统一世界包前端事件 iframe 协议与状态模型（零 DOM、零网络、import 期零副作用）。
 *
 * 唯一 postMessage 协议 `ofair:ui:*` 同时承载：
 * - 开局创角（内置保留事件 `event: "creation"`，持续上报 `ofair:ui:state` 并合成 `playerOverrides`）
 * - 游玩期触发器自定义事件（排队弹窗、提交 `ofair:ui:submit` 并接收 `ofair:ui:result`）
 */

export const UI_PROTOCOL_VERSION = 1;

export const UI_MSG = Object.freeze({
  READY: "ofair:ui:ready",
  INIT: "ofair:ui:init",
  STATE: "ofair:ui:state",
  SUBMIT: "ofair:ui:submit",
  RESULT: "ofair:ui:result",
  GENERATE: "ofair:ui:generate",
  GENERATE_RESULT: "ofair:ui:generate-result",
  CONTEXT: "ofair:ui:context",
  RESIZE: "ofair:ui:resize",
  CLOSE: "ofair:ui:close",
  PICK_AVATAR: "ofair:ui:pick-avatar",
  AVATAR_PICKED: "ofair:ui:avatar-picked",
});

export const DEFAULT_IFRAME_HEIGHT = 420;
export const MIN_IFRAME_HEIGHT = 180;
export const MAX_IFRAME_HEIGHT = 1200;

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyTrimString(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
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
 * 识别并标准化 `ofair:ui:*` 上行消息。
 * 非本协议消息返回 `null`。
 */
export function normalizeUiMessage(raw) {
  if (!isPlainObject(raw) || typeof raw.type !== "string") return null;
  switch (raw.type) {
    case UI_MSG.READY:
      return { kind: "ready", raw };
    case UI_MSG.STATE:
      return { kind: "state", raw };
    case UI_MSG.SUBMIT:
      return { kind: "submit", raw };
    case UI_MSG.GENERATE:
      return { kind: "generate", raw };
    case UI_MSG.RESIZE:
      return { kind: "resize", raw };
    case UI_MSG.CLOSE:
      return { kind: "close", raw };
    case UI_MSG.PICK_AVATAR:
      return { kind: "pick_avatar", raw };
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
  const done = typeof source.done === "boolean" ? source.done : true;
  const summary = nonEmptyTrimString(source.summary) ?? undefined;
  const dismiss = source.dismiss === true;
  return {
    requestId,
    vars,
    done,
    ...(summary !== undefined ? { summary } : {}),
    dismiss,
  };
}

/** 规范化游玩期 AI 生成请求消息 `ofair:ui:generate`。 */
export function normalizeUiGenerateMessage(msg) {
  const source = isPlainObject(msg) ? msg : {};
  const requestId =
    typeof source.requestId === "string" && source.requestId !== "" ? source.requestId : null;
  const generator = typeof source.generator === "string" ? source.generator.trim() : "";
  const out = { requestId, generator };
  if (source.spec !== undefined) out.spec = source.spec;
  if (typeof source.count === "number" && Number.isInteger(source.count) && source.count > 0) {
    out.count = source.count;
  }
  if (Array.isArray(source.excludeNames)) {
    out.excludeNames = source.excludeNames
      .filter((entry) => typeof entry === "string" && entry.trim() !== "")
      .map((entry) => entry.trim());
  }
  if (isPlainObject(source.previewVars)) {
    out.previewVars = sanitizeVars(source.previewVars);
  }
  return out;
}

/** 规范化创角页上报的 `ofair:ui:state` 消息。 */
export function normalizeCreationStateMessage(msg) {
  const source = isPlainObject(msg) ? msg : {};
  const valid = typeof source.valid === "boolean" ? source.valid : true;
  const error = typeof source.error === "string" ? source.error.trim() : "";
  const vars = sanitizeVars(source.vars);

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
 * 由规范化创角态构造 `new_session.playerOverrides`；
 * 没有任何覆写字段时返回 `undefined`（避免发送空对象）。
 */
export function buildPlayerOverrides(state) {
  if (!isPlainObject(state)) return undefined;
  const out = {};

  const cleanVars = sanitizeVars(state.vars);
  if (Object.keys(cleanVars).length > 0) {
    out.vars = cleanVars;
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

/**
 * 构造宿主下发给 iframe 的 `ofair:ui:init` 载荷。
 * - `event === "creation"` 时携带开局创角上下文（playerDefaults/characterTemplate/avatars/maps）；
 * - 其余游玩期事件携带当前会话只读上下文（revision/payload/world/player）。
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

  const out = {
    ...base,
    revision:
      typeof opts.revision === "number" && Number.isFinite(opts.revision) ? opts.revision : null,
    payload: opts.payload !== undefined ? opts.payload : null,
    world: isPlainObject(opts.world) ? opts.world : null,
    player: isPlainObject(opts.player) ? opts.player : null,
  };
  const mode = nonEmptyTrimString(opts.mode);
  if (mode !== null) out.mode = mode;
  const pendingId = nonEmptyTrimString(opts.pendingId);
  if (pendingId !== null) out.pendingId = pendingId;
  if (Array.isArray(opts.generators) || isPlainObject(opts.generators)) {
    out.generators = opts.generators;
  }
  return out;
}

/** 构造头像剪裁结果回发载荷 `ofair:ui:avatar-picked`。 */
export function buildUiAvatarPickedPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const requestId =
    typeof opts.requestId === "string" && opts.requestId !== "" ? opts.requestId : null;
  if (opts.cancelled === true) {
    return { type: UI_MSG.AVATAR_PICKED, requestId, cancelled: true };
  }
  const out = { type: UI_MSG.AVATAR_PICKED, requestId, cancelled: false };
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
  if (typeof opts.done === "boolean") out.done = opts.done;
  if (typeof opts.error === "string" && opts.error !== "") out.error = opts.error;
  return out;
}

/** 构造游玩期 AI 生成结果回发载荷 `ofair:ui:generate-result`。 */
export function buildUiGenerateResultPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const requestId =
    typeof opts.requestId === "string" && opts.requestId !== "" ? opts.requestId : null;
  const out = {
    type: UI_MSG.GENERATE_RESULT,
    requestId,
    ok: opts.ok === true,
  };
  if (Array.isArray(opts.items)) out.items = opts.items;
  if (typeof opts.remainingCalls === "number" && Number.isFinite(opts.remainingCalls)) {
    out.remainingCalls = opts.remainingCalls;
  }
  if (typeof opts.error === "string" && opts.error !== "") out.error = opts.error;
  return out;
}

/** 构造游玩期多轮上下文刷新载荷 `ofair:ui:context`。 */
export function buildUiContextPayload(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const out = {
    type: UI_MSG.CONTEXT,
    revision:
      typeof opts.revision === "number" && Number.isFinite(opts.revision) ? opts.revision : null,
    world: isPlainObject(opts.world) ? opts.world : null,
    player: isPlainObject(opts.player) ? opts.player : null,
    payload: opts.payload !== undefined ? opts.payload : null,
  };
  const pendingId = nonEmptyTrimString(opts.pendingId);
  if (pendingId !== null) out.pendingId = pendingId;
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

  function normalizeEntryMeta(entry) {
    const mode = nonEmptyTrimString(entry.mode);
    const scope = nonEmptyTrimString(entry.scope);
    const hasGenerators = Array.isArray(entry.generators) || isPlainObject(entry.generators);
    return {
      ...(typeof entry.title === "string" ? { title: entry.title.trim() } : {}),
      ...(mode !== null ? { mode } : {}),
      ...(scope !== null ? { scope } : {}),
      ...(hasGenerators ? { generators: entry.generators } : {}),
    };
  }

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
        ...normalizeEntryMeta(entry),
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
        ...normalizeEntryMeta(entry),
      });
    }
  }
  return map;
}

/** 创建游玩期弹窗事件队列模型。 */
export function createUiEventQueueModel() {
  const pending = [];
  let active = null;

  function partitionAndEnqueue(items, eventMap, options = {}) {
    const list = Array.isArray(items) ? items : [];
    const fallbackItems = [];
    let queuedCount = 0;
    const activePendingId = nonEmptyTrimString(options?.activePendingId);

    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const eventName = typeof item.event === "string" ? item.event.trim() : "";
      const pendingId = nonEmptyTrimString(item.pendingId);
      const targetCid = nonEmptyTrimString(item.targetCid);
      if (pendingId !== null) {
        if (activePendingId !== null && activePendingId === pendingId) continue;
        if (pending.some((queued) => nonEmptyTrimString(queued.item?.pendingId) === pendingId)) continue;
        if (nonEmptyTrimString(active?.item?.pendingId) === pendingId) continue;
      }
      const normalizedItem = {
        ...item,
        ...(pendingId !== null ? { pendingId } : {}),
        ...(targetCid !== null ? { targetCid } : {}),
      };
      const entry = eventName !== "" && eventName !== "creation" ? lookupEventEntry(eventMap, eventName) : null;
      const entryUrl = isPlainObject(entry) && typeof entry.entryUrl === "string" ? entry.entryUrl.trim() : "";

      if (entryUrl !== "") {
        pending.push({
          item: normalizedItem,
          entry: { ...entry, event: eventName, entryUrl },
        });
        queuedCount += 1;
      } else {
        fallbackItems.push(normalizedItem);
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

/** 创建开局创角（内置 `creation` 事件）状态模型。 */
export function createCreationHostModel() {
  let state = {
    worldSetId: "",
    info: null,
    hasCustomCreator: false,
    entryUrl: null,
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
    const title = typeof info?.title === "string" && info.title.trim() !== "" ? info.title.trim() : "";
    state = {
      worldSetId,
      info: isPlainObject(info) ? info : null,
      hasCustomCreator,
      entryUrl: hasCustomCreator ? info.entryUrl : null,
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
    const worldSetId = typeof state.info?.worldSetId === "string" ? state.info.worldSetId : "";
    return buildUiInitPayload({
      event: "creation",
      worldSetId,
      theme: options?.theme === "dark" ? "dark" : "light",
      playerDefaults: isPlainObject(state.info?.playerDefaults) ? state.info.playerDefaults : null,
      characterTemplate: isPlainObject(state.info?.characterTemplate) ? state.info.characterTemplate : null,
      avatars: Array.isArray(state.info?.avatars) ? state.info.avatars : [],
      maps: isPlainObject(state.info?.maps) ? state.info.maps : null,
      apiBase: worldSetId !== "" ? `/api/worlds/${encodeURIComponent(worldSetId)}` : "",
    });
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
