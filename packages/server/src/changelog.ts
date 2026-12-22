import {
  CHANGELOG_CONTENT_MAX,
  CHANGELOG_SUMMARY_MAX,
  CHANGELOG_TITLE_MAX,
  CHANGELOG_VERSION_MAX,
  isChangelogStatus,
  isChangelogTag,
  legacyEntriesToSeedInputs,
  parseChangelogBlocks,
  type ChangelogStatus,
  type ChangelogTag,
} from "../../shared/src/index";
import { ServiceError } from "./content";
import { LEGACY_CHANGELOG_MARKDOWN } from "./legacy-changelog-data";
import type { AdminChangelogQuery, ValidatedChangelogRecord } from "./ports";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function cleanSingleLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, " ").replace(/\n/g, " ").replace(CONTROL_CHARS, "").trim();
}

function cleanMultiLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").trim();
}

export function normalizePublishedAt(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") {
    throw new ServiceError(400, "invalid_changelog", "发布时间格式无效");
  }
  const parsed = Date.parse(value.trim());
  if (!Number.isFinite(parsed)) {
    throw new ServiceError(400, "invalid_changelog", "发布时间格式无效");
  }
  return new Date(parsed).toISOString();
}

export function validateChangelogInput(
  raw: unknown,
  now = new Date(),
): ValidatedChangelogRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ServiceError(400, "invalid_changelog", "更新日志内容格式无效");
  }
  const body = raw as Record<string, unknown>;
  const version = cleanSingleLine(body.version);
  if (!version || version.length > CHANGELOG_VERSION_MAX) {
    throw new ServiceError(
      400,
      "invalid_changelog",
      `版本号需为 1~${CHANGELOG_VERSION_MAX} 个字符`,
    );
  }
  const tag: ChangelogTag = body.tag === undefined ? "release" : isChangelogTag(body.tag)
    ? body.tag
    : (() => {
        throw new ServiceError(400, "invalid_changelog", "更新日志分类标签无效");
      })();

  const title = cleanSingleLine(body.title);
  if (!title || title.length > CHANGELOG_TITLE_MAX) {
    throw new ServiceError(
      400,
      "invalid_changelog",
      `标题需为 1~${CHANGELOG_TITLE_MAX} 个字符`,
    );
  }

  const summary = cleanSingleLine(body.summary ?? "");
  if (summary.length > CHANGELOG_SUMMARY_MAX) {
    throw new ServiceError(
      400,
      "invalid_changelog",
      `摘要不能超过 ${CHANGELOG_SUMMARY_MAX} 个字符`,
    );
  }

  const content = cleanMultiLine(body.content);
  if (!content || content.length > CHANGELOG_CONTENT_MAX) {
    throw new ServiceError(
      400,
      "invalid_changelog",
      `正文需为 1~${CHANGELOG_CONTENT_MAX} 个字符`,
    );
  }
  const blocks = parseChangelogBlocks(content);
  if (blocks.length === 0) {
    throw new ServiceError(400, "invalid_changelog", "正文不能为空");
  }

  const status: ChangelogStatus =
    body.status === undefined
      ? "draft"
      : isChangelogStatus(body.status)
        ? body.status
        : (() => {
            throw new ServiceError(400, "invalid_changelog", "发布状态无效");
          })();

  const notifyPopup =
    body.notifyPopup === undefined
      ? true
      : typeof body.notifyPopup === "boolean"
        ? body.notifyPopup
        : (() => {
            throw new ServiceError(400, "invalid_changelog", "弹窗推送标记无效");
          })();

  let publishedAt = normalizePublishedAt(body.publishedAt);
  if (status === "published" && !publishedAt) {
    publishedAt = now.toISOString();
  }

  return {
    version,
    tag,
    title,
    summary,
    content,
    status,
    notifyPopup,
    publishedAt,
  };
}

export function parseAdminChangelogQuery(url: URL): AdminChangelogQuery {
  const rawStatus = url.searchParams.get("status") || "";
  const status = rawStatus
    ? isChangelogStatus(rawStatus)
      ? rawStatus
      : (() => {
          throw new ServiceError(400, "invalid_payload", "无效的状态筛选");
        })()
    : undefined;
  const rawNotify = url.searchParams.get("notifyPopup");
  let notifyPopup: boolean | undefined;
  if (rawNotify === "true" || rawNotify === "1") notifyPopup = true;
  else if (rawNotify === "false" || rawNotify === "0") notifyPopup = false;

  const search = cleanSingleLine(url.searchParams.get("search") || "").slice(0, 80) || undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const pageSize = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get("pageSize") || "20", 10) || 20));
  return { status, notifyPopup, search, page, pageSize };
}

export function buildLegacyChangelogSeedRecords(): ValidatedChangelogRecord[] {
  return legacyEntriesToSeedInputs(LEGACY_CHANGELOG_MARKDOWN).map((item) =>
    validateChangelogInput(item),
  );
}
