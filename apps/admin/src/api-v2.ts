import type {
  AdminChangelogItem,
  AdminChangelogListResponse,
  AdminFeedbackItem,
  AdminFeedbackListResponse,
  AssetRef,
  ChangelogMutationInput,
  ChangelogStatus,
  FeedbackCategory,
  FeedbackStatus,
  FeedbackSummary,
  MapConfigV3,
} from "@idv-map/shared/dynamic";
import { ApiError } from "./http";
export const API_BASE = (import.meta.env.VITE_MAP_API_BASE_URL || "").replace(
  /\/$/,
  "",
);
const STATUS_MESSAGES: Record<number, string> = {
  400: "提交的信息有误，请检查后重试",
  401: "登录已失效，请重新登录",
  403: "安全校验未通过，请刷新页面后重试",
  404: "请求的数据不存在或已被删除",
  409: "数据已被其他人或另一窗口修改，请先刷新同步后再保存",
  413: "提交的内容或图片体积过大，请适当压缩后再试",
  429: "操作过于频繁，请稍后再试",
  500: "服务端暂时异常，请稍后重试",
  502: "网关暂时无法响应，请稍后重试",
  503: "服务暂时不可用，请稍后重试",
  504: "服务响应超时，请稍后重试",
};

const KNOWN_ERROR_MESSAGES: Record<string, string> = {
  invalid_svg: "文件不是有效的地图矢量图，请重新从工具导出后上传",
  unsafe_svg: "文件包含不受支持的内容（如脚本或外部链接），已被安全拦截，请使用地图工具重新导出",
  svg_too_large: "地图文件体积过大，请精简后重试",
  svg_too_complex: "地图元素过于复杂，请重新导出后再试",
  unsupported_media_type: "不支持的文件格式，请上传 SVG 或常见图片格式",
  noncanonical_svg: "地图矢量图内容未通过规范校验，请重新上传",
  asset_key_checksum_mismatch: "地图文件校验信息不一致，请重新上传",
  invalid_image: "上传的图片文件无效，请重新选择图片",
  invalid_webp: "图片格式校验失败，请上传有效的 WebP 图片或重新选择图片",
  invalid_asset_key: "图片资源路径无效，请刷新页面后重试",
  body_too_large: "提交的内容或图片体积过大，请适当压缩后再试",
  bad_json: "请求数据格式异常，请刷新页面后重试",
  method_not_allowed: "当前操作不被允许，请刷新页面后重试",
  origin_not_allowed: "来源校验未通过，请在本站页面操作",
  rate_limited: "操作过于频繁，请稍后再试",
  unauthorized: "登录已失效，请重新登录",
  forbidden: "没有执行该操作的权限，请重新登录",
  not_found: "请求的数据或备份不存在",
  backup_not_found: "未找到指定的历史存档，可能已被清理或不存在",
  invalid_backup_key: "所选历史存档标识无效，请刷新列表后重试",
  version_conflict: "内容版本已过期，请刷新页面后重试",
  conflict: "数据已被其他修改覆盖，请刷新后重试",
  admin_upgrade_required: "后台版本已更新，请刷新页面后再保存",
  immutable_asset_conflict: "图片内容与已有记录不一致，请刷新后重新上传",
  checksum_mismatch: "图片传输校验失败，请重新上传",
  asset_checksum_mismatch: "图片资源完整性校验未通过，请重试",
  asset_manifest_mismatch: "图片与提交列表不一致，请刷新页面后重试",
  invalid_manifest: "提交的媒体清单无效，请刷新后重试",
  internal_error: "服务端暂时异常，请稍后重试",
  content_not_configured: "内容存储尚未配置完成，请检查服务端配置",
  media_not_configured: "媒体存储尚未配置完成，请检查服务端配置",
  storage_not_configured: "存储服务尚未配置完成，请检查服务端配置",
  statistics_not_configured: "统计服务尚未配置完成，请检查服务端配置",
  access_not_configured: "登录认证尚未配置完成，请检查服务端配置",
  retired: "当前接口版本已下线，请刷新页面重试",
  invalid_payload: "提交的数据格式不正确",
  invalid_config: "配置数据结构无效，请检查后重试",
  invalid_date_range: "查询日期范围无效，需在最近 90 天内",
  invalid_event: "统计事件格式无效",
  invalid_layout: "目标布局不存在或已无效",
  invalid_changelog: "更新日志信息填写不完整或格式无效",
  changelog_not_empty: "已存在更新日志记录，无需重复导入历史记录",
  invalid_feedback: "反馈处理信息格式无效",
  duplicate_feedback: "近期已收到相同内容的反馈",
  submitted_too_fast: "提交过快，请稍后再试",
  spam_detected: "提交未通过安全校验",
};

const hasOwn = (obj: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const PREFER_MAPPED_CODES = new Set([
  "invalid_svg",
  "unsafe_svg",
  "svg_too_large",
  "svg_too_complex",
  "unsupported_media_type",
  "noncanonical_svg",
  "asset_key_checksum_mismatch",
  "access_not_configured",
  "unauthorized",
  "forbidden",
  "internal_error",
]);

function resolveErrorMessage(status: number, rawCode?: string, rawDetail?: string): string {
  const code = rawCode?.trim();
  const detail = rawDetail?.trim();
  if (code && PREFER_MAPPED_CODES.has(code) && hasOwn(KNOWN_ERROR_MESSAGES, code)) {
    return KNOWN_ERROR_MESSAGES[code]!;
  }
  if (detail) return detail;
  if (code) {
    if (hasOwn(KNOWN_ERROR_MESSAGES, code)) return KNOWN_ERROR_MESSAGES[code]!;
    if (/^fixture_/.test(code) || /[\u4e00-\u9fff]/.test(code)) return code;
  }
  return hasOwn(STATUS_MESSAGES, status)
    ? STATUS_MESSAGES[status]!
    : `请求未完成（${status}），请稍后重试`;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, "network_error", "网络连接失败，请检查网络或服务状态后重试");
  }
  if (!res.ok) {
    let rawDetail: string | undefined;
    let rawCode: string | undefined;
    try {
      const b = await res.json();
      rawCode = typeof b?.error === "string" ? b.error : undefined;
      rawDetail = typeof b?.detail === "string" ? b.detail : undefined;
      if (res.status === 401 && b?.loginUrl === '/admin/login') window.dispatchEvent(new Event('admin-session-expired'));
    } catch {}
    const code = rawCode?.trim() || `http_${res.status}`;
    const userMessage = resolveErrorMessage(res.status, rawCode, rawDetail);
    throw new ApiError(res.status, code, userMessage);
  }
  try {
    return (await res.json()) as T;
  } catch {
    const contentType = res.headers?.get("content-type") ?? "";
    if (/text\/html/i.test(contentType) && typeof window !== "undefined") {
      window.dispatchEvent(new Event("admin-session-expired"));
      throw new ApiError(
        res.status,
        "invalid_response",
        "登录状态可能已过期或网关返回了网页，请刷新页面重新登录后重试",
      );
    }
    throw new ApiError(
      res.status,
      "invalid_response",
      "服务返回的数据格式异常，请刷新页面后重试",
    );
  }
}
export function fetchConfigV2(): Promise<MapConfigV3> {
  return request("/api/admin/v4/maps");
}
export function saveConfigV2(
  baseVersion: number,
  config: MapConfigV3,
): Promise<MapConfigV3> {
  return request("/api/admin/v4/maps", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseVersion, config }),
  });
}
export function restoreConfigV2(key: string, baseVersion: number): Promise<MapConfigV3> {
  return request("/api/admin/v4/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, baseVersion }),
  });
}
export type UploadKindV2 =
  | "full"
  | "fullVertical"
  | "floor"
  | "route"
  | "entrance"
  | "entranceThumb";
export interface UploadedImageV2 {
  asset: AssetRef;
  url: string;
  mime?: string;
  viewBox?: string;
  width?: number;
  height?: number;
}
export function uploadImageV2(
  kind: UploadKindV2,
  file: Blob,
): Promise<UploadedImageV2> {
  const svg = file.type === "image/svg+xml" ||
    (typeof File !== "undefined" && file instanceof File && /\.svg$/i.test(file.name));
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", file, `${kind}.${svg ? "svg" : "webp"}`);
  return request("/api/admin/v4/images", { method: "POST", body: form });
}

export function fetchAdminChangelogs(params: {
  status?: ChangelogStatus | "";
  notifyPopup?: boolean | "";
  search?: string;
  page?: number;
  pageSize?: number;
} = {}): Promise<AdminChangelogListResponse> {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (typeof params.notifyPopup === "boolean") {
    query.set("notifyPopup", String(params.notifyPopup));
  }
  if (params.search?.trim()) query.set("search", params.search.trim());
  if (params.page) query.set("page", String(params.page));
  if (params.pageSize) query.set("pageSize", String(params.pageSize));
  const qs = query.toString();
  return request(`/api/admin/v4/changelogs${qs ? `?${qs}` : ""}`);
}

export function createAdminChangelog(
  input: ChangelogMutationInput,
): Promise<AdminChangelogItem> {
  return request("/api/admin/v4/changelogs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateAdminChangelog(
  id: number,
  input: ChangelogMutationInput,
): Promise<AdminChangelogItem> {
  return request(`/api/admin/v4/changelogs/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function publishAdminChangelog(
  id: number,
  options?: { notifyPopup?: boolean; publishedAt?: string },
): Promise<AdminChangelogItem> {
  return request(`/api/admin/v4/changelogs/${id}/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options ?? {}),
  });
}

export function unpublishAdminChangelog(id: number): Promise<AdminChangelogItem> {
  return request(`/api/admin/v4/changelogs/${id}/unpublish`, {
    method: "POST",
  });
}

export function deleteAdminChangelog(id: number): Promise<{ deleted: true; id: number }> {
  return request(`/api/admin/v4/changelogs/${id}`, {
    method: "DELETE",
  });
}

export function seedLegacyChangelogs(): Promise<{ imported: number }> {
  return request("/api/admin/v4/changelogs/seed-legacy", {
    method: "POST",
  });
}

export function fetchFeedbackSummary(): Promise<FeedbackSummary> {
  return request("/api/admin/v4/feedback/summary");
}

export function fetchAdminFeedback(params: {
  status?: FeedbackStatus | "";
  category?: FeedbackCategory | "";
  gameMapId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
} = {}): Promise<AdminFeedbackListResponse> {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.category) query.set("category", params.category);
  if (params.gameMapId) query.set("gameMapId", params.gameMapId);
  if (params.search?.trim()) query.set("search", params.search.trim());
  if (params.page) query.set("page", String(params.page));
  if (params.pageSize) query.set("pageSize", String(params.pageSize));
  const qs = query.toString();
  return request(`/api/admin/v4/feedback${qs ? `?${qs}` : ""}`);
}

export function patchAdminFeedback(
  id: number,
  patch: { status?: FeedbackStatus; adminNote?: string },
): Promise<AdminFeedbackItem> {
  return request(`/api/admin/v4/feedback/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function deleteAdminFeedback(id: number): Promise<{ deleted: true; id: number }> {
  return request(`/api/admin/v4/feedback/${id}`, {
    method: "DELETE",
  });
}
