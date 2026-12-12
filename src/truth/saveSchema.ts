export const SAVE_SCHEMA_VERSION = 40;

/**
 * version 类加载错误的统一措辞（机器判别走 SaveLoadError.kind）：
 * 口径 = 只认当前版本 40，更老/更新的存档请新建会话。
 */
export const INCOMPATIBLE_SAVE_MESSAGE = "存档结构版本不兼容（只认当前版本），请新建会话/重启服务";
