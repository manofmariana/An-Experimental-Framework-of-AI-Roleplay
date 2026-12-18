/**
 * 资源上下文：
 * 世界/角色等用户资源 URL 的唯一构造口。createResourceContext 捕获
 * {username, worldSetId} 即不可变——编辑表单打开时捕获，保存写同一捕获目标，
 * 不随 picker 当前值漂移（「打开 A 后切到 B 却把旧表单写入 B」的结构性消除）。
 *
 * 与服务端 D3 路由对齐：worlds/characters 域均已支持 ?set=（resolveWorldDir）。
 * 与 Session 的 runId/revision 身份分离（那是会话域，这是资源域）。
 *
 * 另含跨页记忆的世界包选择助手（PACK_SELECTION_KEY / loadSelectedWorldSet /
 * saveSelectedWorldSet）：世界 / 角色 / 提示词三页共享同一包基线，切页不跳回默认包。
 *
 * 纯 ESM、零 DOM 零网络（node:test 可直接 import；resource-context.d.ts 供 TS 测试）。
 */

export const DEFAULT_USERNAME = "default_user";

/** 跨页记忆的世界包选择键（作者三页共用同一基线包）。 */
export const PACK_SELECTION_KEY = "ofair.selectedWorldSet";

/** storage 解析：显式传入即用（null = 不持久化），缺省回落 globalThis.localStorage（访问即抛则 null）。 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage ?? null;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 读取记忆的世界包：storage 里的选择命中 availableSets 才采用，否则回落 fallback
 * （fallback 不在列表内时再回落 availableSets[0]）；storage 不可用 / 内容非法时静默回落。
 *
 * @param {readonly string[]} availableSets 当前可用世界包（顺序 = 服务端列表序）
 * @param {string} [fallback] 记忆缺失时的首选项（通常 = 列表首项）
 * @param {object|null} [storage] 持久化桩（缺省 globalThis.localStorage）
 * @returns {string|null} 命中列表的包 id；列表为空 = null
 */
export function loadSelectedWorldSet(availableSets, fallback, storage) {
  const list = Array.isArray(availableSets)
    ? availableSets.filter((value) => typeof value === "string" && value !== "")
    : [];
  if (list.length === 0) return null;
  let stored = null;
  try {
    stored = resolveStorage(storage)?.getItem?.(PACK_SELECTION_KEY) ?? null;
  } catch {
    stored = null; // 存储不可读：静默回落
  }
  if (typeof stored === "string" && list.includes(stored)) return stored;
  if (typeof fallback === "string" && list.includes(fallback)) return fallback;
  return list[0] ?? null;
}

/**
 * 记住世界包选择：非空字符串才写入（storage 不可写 / 抛错一律静默）。
 *
 * @param {string} worldSetId 选中的世界包 id
 * @param {object|null} [storage] 持久化桩（缺省 globalThis.localStorage）
 */
export function saveSelectedWorldSet(worldSetId, storage) {
  if (typeof worldSetId !== "string" || worldSetId.trim() === "") return;
  try {
    resolveStorage(storage)?.setItem?.(PACK_SELECTION_KEY, worldSetId);
  } catch {
    /* 存储不可写：静默容错，选择仅本次页内有效 */
  }
}

/**
 * @param {object} identity
 * @param {string} [identity.username] 用户资源目录名（当前仅 default_user，预留多用户）
 * @param {string} identity.worldSetId 目标世界设定集（必填，空串即抛——无 set 的 URL 一律经 ctx 构造，不允许漏带）
 * @returns {Readonly<object>} 冻结的上下文：身份字段 + URL 构造器（全部携带 ?set=）
 */
export function createResourceContext({ username = DEFAULT_USERNAME, worldSetId } = {}) {
  if (typeof worldSetId !== "string" || worldSetId.trim() === "") {
    throw new Error("createResourceContext: worldSetId 必填（非空字符串）");
  }
  const set = worldSetId;
  const setQuery = `?set=${encodeURIComponent(set)}`;
  return Object.freeze({
    username,
    worldSetId: set,
    /** 世界设定集列表（不带 set——列表本身跨包）。 */
    worldSetsUrl: () => "/api/worlds",
    /** 世界三文件整读（setting + toneCard + lorebook）。 */
    worldUrl: () => `/api/world${setQuery}`,
    /** 世界单文件写（name ∈ setting / tone-card / lorebook）。 */
    worldFileUrl: (name) => `/api/world/${encodeURIComponent(name)}${setQuery}`,
    /** 多世界书列表读（{ books, lorebooks }）。 */
    worldLorebooksUrl: () => `/api/world/lorebooks${setQuery}`,
    /** 单本世界书读/写/删。 */
    worldLorebookUrl: (bookId) => `/api/world/lorebooks/${encodeURIComponent(bookId)}${setQuery}`,
    /** 单本世界书重命名。 */
    worldLorebookRenameUrl: (bookId) => `/api/world/lorebooks/${encodeURIComponent(bookId)}/rename${setQuery}`,
    /** 角色 manifest 列表。 */
    charactersUrl: () => `/api/characters${setQuery}`,
    /** 单角色 manifest 读/写。 */
    characterUrl: (id) => `/api/characters/${encodeURIComponent(id)}${setQuery}`,
    /** 状态栏模板读/写（无会话包基线携带 ?set=）。 */
    statusbarUrl: () => `/api/statusbar${setQuery}`,
    /** 提示词模板列表读（无会话包基线携带 ?set=）。 */
    promptsUrl: () => `/api/prompts${setQuery}`,
    /** 单份提示词模板写（无会话包基线携带 ?set=）。 */
    promptUrl: (id) => `/api/prompts/${encodeURIComponent(id)}${setQuery}`,
    /** 占位符目录读/写（无会话包基线携带 ?set=）。 */
    placeholdersUrl: () => `/api/prompts/placeholders${setQuery}`,
  });
}
