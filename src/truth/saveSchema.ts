export const SAVE_SCHEMA_VERSION = 31;

/**
 * 可迁移的最低存档版本：只支持 30 → 31 一次性迁移（单树化）；更老版本请新建会话。
 */
export const MIGRATABLE_SAVE_SCHEMA_VERSION = 30;

/**
 * version 类加载错误的统一措辞（机器判别走 SaveLoadError.kind）：
 * 口径 = 仅支持 30 → 31 一次性迁移，更老/更新的存档请新建会话。
 */
export const INCOMPATIBLE_SAVE_MESSAGE =
  "存档结构版本不兼容（仅支持 30 → 31 一次性迁移），请新建会话/重启服务（更老版本不支持迁移）";
