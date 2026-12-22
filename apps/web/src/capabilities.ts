// 全部基于 Vite 构建期字面量常量表达式（避免函数包装），确保 Rollup 100% 执行死代码消除（DCE）。
export const IS_MINITOOL = !!import.meta.env.VITE_MINITOOL;

export const IS_STATIC_BUILD =
  !import.meta.env.VITE_MINITOOL &&
  (!!import.meta.env.VITE_STATIC_BUILD || !!import.meta.env.VITE_MAP_API_BASE_URL);

/** 历史静态归档子目录（例如 /v3/）禁止自动弹窗推送；根路径静态站（/）与动态站允许。 */
export const IS_ARCHIVE_STATIC_BUILD =
  IS_STATIC_BUILD &&
  !!import.meta.env.VITE_MAP_API_BASE_URL &&
  import.meta.env.VITE_MAP_API_BASE_URL !== "/";

/** 仅动态后端部署启用站内系统反馈；静态站与小红书小工具在构建期彻底裁切。 */
export const ENABLE_FEEDBACK =
  !import.meta.env.VITE_MINITOOL &&
  !import.meta.env.VITE_STATIC_BUILD &&
  !import.meta.env.VITE_MAP_API_BASE_URL;

/** 小红书离线小工具严禁任何网络请求，构建期注入静态日志快照。 */
export const ENABLE_CHANGELOG_FETCH = !import.meta.env.VITE_MINITOOL;

/** 仅动态站与最新静态站根路径支持更新日志一次性弹窗；小工具与静态归档版禁弹。 */
export const ENABLE_CHANGELOG_POPUP =
  !import.meta.env.VITE_MINITOOL && !IS_ARCHIVE_STATIC_BUILD;

export function changelogEndpoint(): string {
  const base = (import.meta.env.VITE_MAP_API_BASE_URL ?? "").trim().replace(/\/$/, "");
  return `${base}/changelog.json`;
}
