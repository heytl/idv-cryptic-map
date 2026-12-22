import {
  FEEDBACK_ADMIN_NOTE_MAX,
  FEEDBACK_CONTACT_MAX,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  FEEDBACK_MIN_OPEN_MS,
  isFeedbackCategory,
  isFeedbackPageType,
  isFeedbackStatus,
  sanitizeSameOriginPath,
  type FeedbackCategory,
  type FeedbackClientMeta,
  type FeedbackContext,
  type FeedbackStatus,
} from "../../shared/src/index";
import { ServiceError } from "./content";
import type { AdminFeedbackQuery, ValidatedFeedbackRecord } from "./ports";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const CLIENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function cleanSingleLine(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/\r\n?/g, " ")
    .replace(/\n/g, " ")
    .replace(CONTROL_CHARS, "")
    .trim();
  return cleaned ? cleaned.slice(0, maxLen) : undefined;
}

function cleanMultiLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").trim();
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashFeedbackContent(
  category: FeedbackCategory,
  content: string,
): Promise<string> {
  const normalized = content.replace(/\s+/g, " ").trim().toLowerCase();
  return sha256Hex(`${category}:${normalized}`);
}

export async function dailyIpHash(
  ip: string,
  day: string,
  salt: string,
): Promise<string> {
  return (await sha256Hex(`${day}:${salt}:${ip}`)).slice(0, 16);
}

function sanitizeContext(raw: unknown): FeedbackContext {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { pageType: "unknown" };
  }
  const obj = raw as Record<string, unknown>;
  const pageType = isFeedbackPageType(obj.pageType) ? obj.pageType : "unknown";
  const context: FeedbackContext = { pageType };
  const setStr = (
    key: Exclude<keyof FeedbackContext, "pageType" | "layoutId" | "showRoute">,
    maxLen: number,
  ) => {
    const cleaned = cleanSingleLine(obj[key], maxLen);
    if (cleaned !== undefined) context[key] = cleaned;
  };
  setStr("gameMapId", 64);
  setStr("gameMapName", 80);
  setStr("mode", 40);
  setStr("modeLabel", 40);
  setStr("layoutName", 100);
  setStr("entranceType", 40);
  setStr("entranceLabel", 40);
  setStr("floor", 40);
  setStr("floorLabel", 40);
  setStr("routeId", 64);
  setStr("routeName", 80);
  setStr("filter", 64);
  const safeShortPath = sanitizeSameOriginPath(obj.shortPath, 64);
  if (safeShortPath) {
    context.shortPath = safeShortPath;
  }
  const safePageUrl = sanitizeSameOriginPath(obj.pageUrl, 240);
  if (safePageUrl) {
    context.pageUrl = safePageUrl;
  }
  if (
    typeof obj.layoutId === "number" &&
    Number.isInteger(obj.layoutId) &&
    obj.layoutId > 0 &&
    obj.layoutId <= 1_000_000_000
  ) {
    context.layoutId = obj.layoutId;
  }
  if (typeof obj.showRoute === "boolean") {
    context.showRoute = obj.showRoute;
  }
  return context;
}

function sanitizeClientMeta(raw: unknown, userAgentHeader?: string | null): FeedbackClientMeta {
  const meta: FeedbackClientMeta = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const finiteInt = (v: unknown, min: number, max: number) =>
      typeof v === "number" && Number.isFinite(v) && v >= min && v <= max
        ? Math.round(v)
        : undefined;
    const vw = finiteInt(obj.viewportWidth, 100, 16384);
    const vh = finiteInt(obj.viewportHeight, 100, 16384);
    if (vw !== undefined) meta.viewportWidth = vw;
    if (vh !== undefined) meta.viewportHeight = vh;
    if (typeof obj.dpr === "number" && Number.isFinite(obj.dpr) && obj.dpr > 0 && obj.dpr <= 16) {
      meta.dpr = Math.round(obj.dpr * 100) / 100;
    }
    const orientation = cleanSingleLine(obj.orientation, 32);
    if (orientation) meta.orientation = orientation;
    if (typeof obj.isStandalonePwa === "boolean") {
      meta.isStandalonePwa = obj.isStandalonePwa;
    }
    const ver = finiteInt(obj.mapsDataVersion, 0, 1_000_000_000);
    if (ver !== undefined) meta.mapsDataVersion = ver;
  }
  const ua = cleanSingleLine(userAgentHeader ?? "", 300);
  if (ua) meta.userAgent = ua;
  return meta;
}

export async function validateFeedbackSubmission(
  raw: unknown,
  meta: { ipHash: string; userAgent?: string | null },
): Promise<ValidatedFeedbackRecord> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ServiceError(400, "invalid_feedback", "反馈数据格式无效");
  }
  const body = raw as Record<string, unknown>;

  // 蜜罐字段检测：普通用户不可见，非空即判定为自动脚本提交
  if (typeof body.website === "string" && body.website.trim().length > 0) {
    throw new ServiceError(400, "spam_detected", "提交校验未通过");
  }

  // 打开时长检测：防止无人工交互瞬时脚本请求
  if (
    typeof body.openedDurationMs !== "number" ||
    !Number.isFinite(body.openedDurationMs) ||
    body.openedDurationMs < FEEDBACK_MIN_OPEN_MS
  ) {
    throw new ServiceError(400, "submitted_too_fast", "提交过快，请确认内容后再试");
  }

  if (!isFeedbackCategory(body.category)) {
    throw new ServiceError(400, "invalid_feedback", "请选择有效的反馈分类");
  }

  const content = cleanMultiLine(body.content);
  if (content.length < FEEDBACK_CONTENT_MIN || content.length > FEEDBACK_CONTENT_MAX) {
    throw new ServiceError(
      400,
      "invalid_feedback",
      `问题描述需为 ${FEEDBACK_CONTENT_MIN}~${FEEDBACK_CONTENT_MAX} 个字符`,
    );
  }

  const contact = cleanSingleLine(body.contact ?? "", FEEDBACK_CONTACT_MAX) ?? "";
  if (typeof body.contact === "string" && body.contact.trim().length > FEEDBACK_CONTACT_MAX) {
    throw new ServiceError(
      400,
      "invalid_feedback",
      `联系方式不能超过 ${FEEDBACK_CONTACT_MAX} 个字符`,
    );
  }

  let clientTokenHash = "";
  if (typeof body.clientToken === "string" && body.clientToken.trim().length > 0) {
    const token = body.clientToken.trim();
    if (!CLIENT_TOKEN_PATTERN.test(token)) {
      throw new ServiceError(400, "invalid_feedback", "客户端标识无效");
    }
    clientTokenHash = (await sha256Hex(`token:${token}`)).slice(0, 32);
  }

  const context = sanitizeContext(body.context);
  const clientMeta = sanitizeClientMeta(body.clientMeta, meta.userAgent);
  const contentHash = await hashFeedbackContent(body.category, content);

  return {
    category: body.category,
    content,
    contact,
    gameMapId: context.gameMapId ?? null,
    layoutId: context.layoutId ?? null,
    mode: context.mode ?? null,
    pageType: context.pageType,
    context,
    clientMeta,
    contentHash,
    clientTokenHash,
    ipHash: meta.ipHash,
  };
}

export function validateFeedbackPatch(
  raw: unknown,
): { status?: FeedbackStatus; adminNote?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ServiceError(400, "invalid_feedback", "更新数据格式无效");
  }
  const body = raw as Record<string, unknown>;
  const patch: { status?: FeedbackStatus; adminNote?: string } = {};
  if (body.status !== undefined) {
    if (!isFeedbackStatus(body.status)) {
      throw new ServiceError(400, "invalid_feedback", "反馈状态无效");
    }
    patch.status = body.status;
  }
  if (body.adminNote !== undefined) {
    if (typeof body.adminNote !== "string") {
      throw new ServiceError(400, "invalid_feedback", "处理备注格式无效");
    }
    const note = cleanMultiLine(body.adminNote);
    if (note.length > FEEDBACK_ADMIN_NOTE_MAX) {
      throw new ServiceError(
        400,
        "invalid_feedback",
        `处理备注不能超过 ${FEEDBACK_ADMIN_NOTE_MAX} 个字符`,
      );
    }
    patch.adminNote = note;
  }
  if (patch.status === undefined && patch.adminNote === undefined) {
    throw new ServiceError(400, "invalid_feedback", "请提供需要更新的状态或备注");
  }
  return patch;
}

export function parseAdminFeedbackQuery(url: URL): AdminFeedbackQuery {
  const rawStatus = url.searchParams.get("status") || "";
  const status = rawStatus
    ? isFeedbackStatus(rawStatus)
      ? rawStatus
      : (() => {
          throw new ServiceError(400, "invalid_payload", "无效的工单状态筛选");
        })()
    : undefined;
  const rawCategory = url.searchParams.get("category") || "";
  const category = rawCategory
    ? isFeedbackCategory(rawCategory)
      ? rawCategory
      : (() => {
          throw new ServiceError(400, "invalid_payload", "无效的反馈分类筛选");
        })()
    : undefined;
  const gameMapId = cleanSingleLine(url.searchParams.get("gameMapId") || "", 64);
  const search = cleanSingleLine(url.searchParams.get("search") || "", 80);
  const page = Math.max(1, Math.min(1000, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const pageSize = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get("pageSize") || "20", 10) || 20));
  return { status, category, gameMapId, search, page, pageSize };
}
