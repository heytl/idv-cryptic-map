export const FEEDBACK_CATEGORIES = [
  "map_error",
  "entrance_error",
  "bug",
  "suggestion",
  "other",
] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  map_error: "路线 / 底图纠错",
  entrance_error: "入口图 / 特征问题",
  bug: "功能异常 / Bug",
  suggestion: "功能建议",
  other: "其他",
};

export const FEEDBACK_STATUSES = [
  "open",
  "in_progress",
  "resolved",
  "ignored",
] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: "待处理",
  in_progress: "处理中",
  resolved: "已解决",
  ignored: "已忽略",
};

export const FEEDBACK_PAGE_TYPES = [
  "catalog",
  "strategy",
  "about",
  "changelog",
  "unknown",
] as const;
export type FeedbackPageType = (typeof FEEDBACK_PAGE_TYPES)[number];

export const FEEDBACK_PAGE_TYPE_LABELS: Record<FeedbackPageType, string> = {
  catalog: "首页目录",
  strategy: "地图详情",
  about: "关于手册",
  changelog: "更新日志",
  unknown: "站内页面",
};

export const FEEDBACK_CONTENT_MIN = 10;
export const FEEDBACK_CONTENT_MAX = 1500;
export const FEEDBACK_CONTACT_MAX = 100;
export const FEEDBACK_ADMIN_NOTE_MAX = 1000;
export const FEEDBACK_MIN_OPEN_MS = 1500;
export const FEEDBACK_COOLDOWN_MS = 60_000;
export const FEEDBACK_MAX_BODY_BYTES = 8192;

export interface FeedbackContext {
  pageType: FeedbackPageType;
  gameMapId?: string;
  gameMapName?: string;
  mode?: string;
  modeLabel?: string;
  layoutId?: number;
  layoutName?: string;
  shortPath?: string;
  entranceType?: string;
  entranceLabel?: string;
  floor?: string;
  floorLabel?: string;
  routeId?: string;
  routeName?: string;
  showRoute?: boolean;
  filter?: string;
  pageUrl?: string;
}

export interface FeedbackClientMeta {
  viewportWidth?: number;
  viewportHeight?: number;
  dpr?: number;
  orientation?: string;
  isStandalonePwa?: boolean;
  mapsDataVersion?: number;
  userAgent?: string;
}

export interface FeedbackSubmissionInput {
  category: FeedbackCategory;
  content: string;
  contact?: string;
  website?: string;
  openedDurationMs: number;
  clientToken?: string;
  context?: FeedbackContext;
  clientMeta?: FeedbackClientMeta;
}

export interface FeedbackSubmissionReceipt {
  id: number;
  status: "open";
  createdAt: string;
}

export interface AdminFeedbackItem {
  id: number;
  category: FeedbackCategory;
  content: string;
  contact: string;
  status: FeedbackStatus;
  adminNote: string;
  gameMapId: string | null;
  layoutId: number | null;
  mode: string | null;
  pageType: FeedbackPageType;
  context: FeedbackContext;
  clientMeta: FeedbackClientMeta;
  createdAt: string;
  updatedAt: string;
  handledAt: string | null;
}

export interface FeedbackSummary {
  openCount: number;
  inProgressCount: number;
  total: number;
}

export interface AdminFeedbackListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: AdminFeedbackItem[];
}

export function isFeedbackCategory(value: unknown): value is FeedbackCategory {
  return typeof value === "string" && (FEEDBACK_CATEGORIES as readonly string[]).includes(value);
}

export function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return typeof value === "string" && (FEEDBACK_STATUSES as readonly string[]).includes(value);
}

export function isFeedbackPageType(value: unknown): value is FeedbackPageType {
  return typeof value === "string" && (FEEDBACK_PAGE_TYPES as readonly string[]).includes(value);
}

const UNSAFE_PATH_CHARS = /[\u0000-\u001f\u007f\s\\]/;

/**
 * 仅接受单斜杠开头的站内相对路径（例如 /、/S1/1/12、/about），
 * 严格拒绝 http://、https://、javascript:、//evil、/\evil、控制字符及超长路径。
 */
export function sanitizeSameOriginPath(
  value: unknown,
  maxLen = 240,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return undefined;
  if (UNSAFE_PATH_CHARS.test(trimmed)) return undefined;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined;
  if (trimmed.includes("://")) return undefined;
  if (/^\/[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined;
  return trimmed;
}
