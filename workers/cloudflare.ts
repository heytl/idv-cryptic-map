import {
  normalizeMapConfigV4,
  beijingDay,
  dayOffset,
  parseChangelogBlocks,
  type AdminChangelogItem,
  type AdminChangelogListResponse,
  type AdminFeedbackItem,
  type AdminFeedbackListResponse,
  type ChangelogStatus,
  type ChangelogTag,
  type FeedbackCategory,
  type FeedbackClientMeta,
  type FeedbackContext,
  type FeedbackStatus,
  type FeedbackSubmissionReceipt,
  type FeedbackSummary,
  type MapConfigV2,
  type MapConfigV4,
  type PublicChangelogEntry,
  type PublicChangelogResponse,
  type StatsQuery,
  type StatsReport,
  type StatRow,
  type VisitEvent,
} from "../packages/shared/src/index";
import { checkedConfig, ServiceError } from "../packages/server/src/content";
import type {
  AdminAuth,
  AdminChangelogQuery,
  AdminFeedbackQuery,
  AssetStorage,
  ChangelogRepository,
  ContentRepository,
  FeedbackRepository,
  StatisticsRepository,
  ValidatedChangelogRecord,
  ValidatedFeedbackRecord,
} from "../packages/server/src/ports";
import { requireAuth } from "./auth";
import type { Env } from "./types";
import { IMMUTABLE_MEDIA_CACHE, SVG_CONTENT_TYPE } from "./media";

export const CONFIG_V3_KEY = "config:v3:current";
export const BACKUP_V3_PREFIX = "backups-v3/";
export const CONFIG_V4_KEY = 'config:v4:current';
export const BACKUP_V4_PREFIX = 'backups-v4/';
async function mediaExists(media: Env['MEDIA'], key: string) {
  return media?.exists ? media.exists(key) : !!(await media?.head(key));
}

export class CloudflareContent implements ContentRepository {
  constructor(private env: Env) {}
  get atomicVersionWrites() { return typeof this.env.CONFIG?.compareAndSetCurrent === 'function'; }
  async read(): Promise<MapConfigV4> {
    if (!this.env.CONFIG) throw new ServiceError(503, "content_not_configured");
    const current = await this.env.CONFIG.get<MapConfigV4>(
      CONFIG_V4_KEY,
      "json",
    );
    if (current) return checkedConfig(current);
    const legacy = await this.env.CONFIG.get<unknown>(CONFIG_V3_KEY, 'json');
    if (legacy) return checkedConfig(legacy);
    // Read-only bridge. Only an explicit save persists the migrated document.
    const v2 = await this.env.CONFIG.get<MapConfigV2>(
      "config:v2:current",
      "json",
    );
    if (!v2)
      return normalizeMapConfigV4({ schemaVersion: 3, version: 0, updatedAt: '', gameMaps: [], layouts: [] });
    return normalizeMapConfigV4(v2);
  }
  async save(config: MapConfigV4, expectedVersion: number): Promise<void> {
    if (this.env.CONFIG?.compareAndSetCurrent) {
      if (!await this.env.CONFIG.compareAndSetCurrent(JSON.stringify(config), expectedVersion))
        throw new ServiceError(409, 'version_conflict', '内容已更新，请刷新后重试');
      return;
    }
    if ((await this.read()).version !== expectedVersion)
      throw new ServiceError(409, "version_conflict");
    // KV is eventually consistent; this check is not a multi-writer lock.
    await this.env.CONFIG!.put(CONFIG_V4_KEY, JSON.stringify(config));
  }
  async backup(config: MapConfigV4): Promise<void> {
    if (!this.env.MEDIA) throw new ServiceError(503, "media_not_configured");
    if (!(await this.env.CONFIG?.get(CONFIG_V4_KEY))) {
      const baseline = await this.env.CONFIG?.get(CONFIG_V3_KEY) ?? await this.env.CONFIG?.get('config:v2:current');
      if (
        baseline &&
        !(await mediaExists(this.env.MEDIA, 'backups-v4/v3-baseline.json'))
      )
        await this.env.MEDIA.put('backups-v4/v3-baseline.json', baseline, {
          httpMetadata: { contentType: "application/json" },
        });
    }
    const key = `${BACKUP_V4_PREFIX}snapshot-v${config.version}.json`;
    if (!(await mediaExists(this.env.MEDIA, key)))
      await this.env.MEDIA.put(key, JSON.stringify(config), {
        httpMetadata: { contentType: "application/json" },
      });
    // No automatic pruning: retained backup assets must remain restorable.
  }
  async backups() {
    if (!this.env.MEDIA) throw new ServiceError(503, "media_not_configured");
    const items: { key: string; uploaded: string }[] = [];
    for (const prefix of [BACKUP_V3_PREFIX, BACKUP_V4_PREFIX]) {
    let cursor: string | undefined;
    do {
      const page = await this.env.MEDIA.list({
        prefix,
        cursor,
      });
      items.push(
        ...page.objects
          .filter((o) => /^backups-v[34]\/(?:snapshot-v\d+|v3-baseline)\.json$/.test(o.key))
          .map((o) => ({ key: o.key, uploaded: o.uploaded.toISOString() })),
      );
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    }
    return items.sort((a, b) => b.uploaded.localeCompare(a.uploaded));
  }
  async readBackup(key: string) {
    if (!/^backups-v[34]\/(?:snapshot-v\d+|v3-baseline)\.json$/.test(key))
      throw new ServiceError(400, "invalid_backup_key");
    const obj = await this.env.MEDIA?.get(key);
    return obj ? checkedConfig(await obj.json()) : null;
  }
}
export class CloudflareAssets implements AssetStorage {
  constructor(
    private env: Env,
    private origin: string,
  ) {}
  async get(key: string) {
    const o = await this.env.MEDIA?.get(key);
    return o
      ? {
          bytes: await o.arrayBuffer(),
          contentType: key.endsWith('.svg') ? SVG_CONTENT_TYPE : (o.httpMetadata?.contentType ?? "image/webp"),
        }
      : null;
  }
  async exists(key: string) {
    return mediaExists(this.env.MEDIA, key);
  }
  async put(key: string, bytes: ArrayBuffer, contentType: string, sha256?: string) {
    if (!this.env.MEDIA) throw new ServiceError(503, "media_not_configured");
    await this.env.MEDIA.put(key, bytes, {
      sha256,
      httpMetadata: {
        contentType,
        cacheControl: IMMUTABLE_MEDIA_CACHE,
      },
    });
  }
  url(key: string) {
    if (this.env.RELATIVE_MEDIA_URLS === '1') return `/r2/${key}`;
    // SVG 必须经过 Worker 的响应头策略，即使 WebP 使用独立媒体域名。
    if (key.endsWith('.svg')) return new URL(`/r2/${key}`, this.origin).href;
    return new URL(
      `${(this.env.IMG_BASE_URL || "/r2").replace(/\/$/, "")}/${key}`,
      this.origin,
    ).href;
  }
}
export class CloudflareAuth implements AdminAuth {
  constructor(private env: Env) {}
  async authenticate(request: Request) {
    return (await requireAuth(request, this.env))
      ? null
      : { id: "access-admin" };
  }
}
export class D1Statistics implements StatisticsRepository {
  constructor(private db: D1Database) {}
  async record(e: VisitEvent) {
    await this.db.batch([
      this.db
        .prepare(
          "INSERT OR IGNORE INTO visits (event_id,layout_id,entrance_id,entrance_type,game_map_id,mode,received_at,day,client) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          e.eventId,
          e.layoutId,
          e.entranceId,
          e.entranceType,
          e.gameMapId,
          e.mode,
          e.receivedAt,
          beijingDay(new Date(e.receivedAt)),
          e.client ?? "web",
        ),
      this.db
        .prepare(
          "INSERT OR IGNORE INTO stats_meta (key,value) VALUES ('started_at',?)",
        )
        .bind(e.receivedAt),
    ]);
  }
  private where(q: StatsQuery) {
    const clauses = ["day >= ?", "day <= ?"];
    const args: string[] = [q.from, q.to];
    if (q.gameMapId) {
      clauses.push("game_map_id = ?");
      args.push(q.gameMapId);
    }
    if (q.mode) {
      clauses.push("mode = ?");
      args.push(q.mode);
    }
    return { sql: clauses.join(" AND "), args };
  }
  async report(q: StatsQuery): Promise<StatsReport> {
    const { sql, args } = this.where(q);
    const columns = [
      "day",
      "game_map_id",
      "layout_id",
      "mode",
      "entrance_type",
    ] as const;
    // One transactional batch keeps totals and all distributions consistent.
    const results = await this.db.batch<{
      count?: number;
      key?: string;
      value?: string;
    }>([
      this.db
        .prepare(`SELECT COUNT(*) AS count FROM visits WHERE ${sql}`)
        .bind(...args),
      ...columns.map((c) =>
        this.db
          .prepare(
            `SELECT CAST(${c} AS TEXT) AS key, COUNT(*) AS count FROM visits WHERE ${sql} GROUP BY ${c} ORDER BY count DESC, key`,
          )
          .bind(...args),
      ),
      this.db.prepare("SELECT value FROM stats_meta WHERE key='started_at'"),
      this.db.prepare(`SELECT client AS key, COUNT(*) AS count FROM visits WHERE ${sql} GROUP BY client ORDER BY count DESC, key`).bind(...args),
    ]);
    const total = Number(results[0]!.results[0]?.count ?? 0);
    const rows = (i: number): StatRow[] =>
      results[i]!.results.map((r) => ({
        key: String(r.key),
        count: Number(r.count),
        share: total ? Number(r.count) / total : 0,
      }));
    const dailyMap = new Map(rows(1).map((r) => [r.key, r]));
    const daily: StatRow[] = [];
    for (let day = q.from; day <= q.to; day = dayOffset(day, 1))
      daily.push(dailyMap.get(day) ?? { key: day, count: 0, share: 0 });
    return {
      query: q,
      total,
      startedAt: (results[6]!.results[0]?.value as string) ?? null,
      daily,
      gameMaps: rows(2),
      layouts: rows(3),
      modes: rows(4),
      entrances: rows(5),
      clients: rows(7),
    };
  }
  async export(q: StatsQuery): Promise<VisitEvent[]> {
    const { sql, args } = this.where(q);
    const result = await this.db
      .prepare(
        `SELECT event_id AS eventId, layout_id AS layoutId, entrance_id AS entranceId, entrance_type AS entranceType, game_map_id AS gameMapId, mode, received_at AS receivedAt, client FROM visits WHERE ${sql} ORDER BY received_at,event_id LIMIT 10001`,
      )
      .bind(...args)
      .all<VisitEvent>();
    if (result.results.length > 10000)
      throw new ServiceError(
        413,
        "export_too_large",
        "请缩小日期范围，每次最多导出 10000 条",
      );
    return result.results;
  }
  async prune(before: string) {
    await this.db
      .prepare("DELETE FROM visits WHERE received_at < ?")
      .bind(before)
      .run();
  }
}

interface ChangelogRow {
  id: number;
  version: string;
  tag: string;
  title: string;
  summary: string;
  content: string;
  status: string;
  notify_popup: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapAdminChangelog(row: ChangelogRow): AdminChangelogItem {
  return {
    id: Number(row.id),
    version: row.version,
    tag: row.tag as ChangelogTag,
    title: row.title,
    summary: row.summary,
    content: row.content,
    blocks: parseChangelogBlocks(row.content),
    status: row.status as ChangelogStatus,
    notifyPopup: Number(row.notify_popup) === 1,
    publishedAt: row.published_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPublicChangelog(row: ChangelogRow): PublicChangelogEntry {
  return {
    id: Number(row.id),
    version: row.version,
    tag: row.tag as ChangelogTag,
    title: row.title,
    summary: row.summary,
    content: row.content,
    blocks: parseChangelogBlocks(row.content),
    notifyPopup: Number(row.notify_popup) === 1,
    publishedAt: row.published_at || row.created_at,
  };
}

const BUMP_CHANGELOG_REVISION_SQL =
  "INSERT INTO stats_meta (key, value) VALUES ('changelog_revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)";

export class D1Changelogs implements ChangelogRepository {
  constructor(private db: D1Database) {}

  async revision(): Promise<number> {
    const res = await this.db
      .prepare("SELECT value FROM stats_meta WHERE key = 'changelog_revision'")
      .all<{ value: string }>();
    return Number.parseInt(res.results[0]?.value ?? "0", 10) || 0;
  }

  async listPublic(limit: number, offset: number): Promise<PublicChangelogResponse> {
    const [revRes, totalRes, popupRes, rowsRes] = await this.db.batch<{
      value?: string;
      count?: number;
      maxId?: number | null;
      id?: number;
    }>([
      this.db.prepare("SELECT value FROM stats_meta WHERE key = 'changelog_revision'"),
      this.db.prepare("SELECT COUNT(*) AS count FROM changelogs WHERE status = 'published'"),
      this.db.prepare(
        "SELECT COALESCE(MAX(id), 0) AS maxId FROM changelogs WHERE status = 'published' AND notify_popup = 1",
      ),
      this.db
        .prepare(
          "SELECT id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at FROM changelogs WHERE status = 'published' ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT ? OFFSET ?",
        )
        .bind(limit, offset),
    ]);
    const revision = Number.parseInt(revRes!.results[0]?.value ?? "0", 10) || 0;
    const total = Number(totalRes!.results[0]?.count ?? 0);
    const latestPopupId = Number(popupRes!.results[0]?.maxId ?? 0);
    const entries = (rowsRes!.results as unknown as ChangelogRow[]).map(mapPublicChangelog);
    return {
      schemaVersion: 1,
      revision,
      latestPopupId,
      total,
      entries,
    };
  }

  async listAdmin(query: AdminChangelogQuery): Promise<AdminChangelogListResponse> {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (query.status) {
      clauses.push("status = ?");
      args.push(query.status);
    }
    if (query.notifyPopup !== undefined) {
      clauses.push("notify_popup = ?");
      args.push(query.notifyPopup ? 1 : 0);
    }
    if (query.search) {
      clauses.push("(version LIKE ? OR title LIKE ? OR summary LIKE ? OR content LIKE ?)");
      const like = `%${query.search}%`;
      args.push(like, like, like, like);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const offset = (query.page - 1) * query.pageSize;
    const [countRes, rowsRes] = await this.db.batch<{ count?: number }>([
      this.db.prepare(`SELECT COUNT(*) AS count FROM changelogs ${whereSql}`).bind(...args),
      this.db
        .prepare(
          `SELECT id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at FROM changelogs ${whereSql} ORDER BY CASE WHEN status = 'draft' THEN 0 ELSE 1 END ASC, COALESCE(published_at, updated_at) DESC, id DESC LIMIT ? OFFSET ?`,
        )
        .bind(...args, query.pageSize, offset),
    ]);
    return {
      total: Number(countRes!.results[0]?.count ?? 0),
      page: query.page,
      pageSize: query.pageSize,
      items: (rowsRes!.results as unknown as ChangelogRow[]).map(mapAdminChangelog),
    };
  }

  private async getById(id: number): Promise<ChangelogRow | null> {
    const res = await this.db
      .prepare(
        "SELECT id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at FROM changelogs WHERE id = ?",
      )
      .bind(id)
      .all<ChangelogRow>();
    return res.results[0] ?? null;
  }

  async create(input: ValidatedChangelogRecord, now: string): Promise<AdminChangelogItem> {
    const statements = [
      this.db
        .prepare(
          "INSERT INTO changelogs (version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at",
        )
        .bind(
          input.version,
          input.tag,
          input.title,
          input.summary,
          input.content,
          input.status,
          input.notifyPopup ? 1 : 0,
          input.publishedAt,
          now,
          now,
        ),
    ];
    if (input.status === "published") {
      statements.push(this.db.prepare(BUMP_CHANGELOG_REVISION_SQL));
    }
    const results = await this.db.batch<ChangelogRow>(statements);
    const created = results[0]?.results[0];
    if (!created) throw new ServiceError(500, "internal_error", "创建更新日志失败");
    return mapAdminChangelog(created);
  }

  async update(id: number, input: ValidatedChangelogRecord, now: string): Promise<AdminChangelogItem> {
    const existing = await this.getById(id);
    if (!existing) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    const publishedAt =
      input.status === "published"
        ? (input.publishedAt ?? existing.published_at ?? now)
        : input.publishedAt;
    const affectsPublic = existing.status === "published" || input.status === "published";
    const statements = [
      this.db
        .prepare(
          "UPDATE changelogs SET version = ?, tag = ?, title = ?, summary = ?, content = ?, status = ?, notify_popup = ?, published_at = ?, updated_at = ? WHERE id = ? RETURNING id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at",
        )
        .bind(
          input.version,
          input.tag,
          input.title,
          input.summary,
          input.content,
          input.status,
          input.notifyPopup ? 1 : 0,
          publishedAt,
          now,
          id,
        ),
    ];
    if (affectsPublic) {
      statements.push(this.db.prepare(BUMP_CHANGELOG_REVISION_SQL));
    }
    const results = await this.db.batch<ChangelogRow>(statements);
    const updated = results[0]?.results[0];
    if (!updated) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    return mapAdminChangelog(updated);
  }

  async publish(
    id: number,
    options: { notifyPopup?: boolean; publishedAt?: string },
    now: string,
  ): Promise<AdminChangelogItem> {
    const existing = await this.getById(id);
    if (!existing) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    const notifyPopup =
      options.notifyPopup !== undefined ? (options.notifyPopup ? 1 : 0) : existing.notify_popup;
    const publishedAt = options.publishedAt ?? existing.published_at ?? now;
    const results = await this.db.batch<ChangelogRow>([
      this.db
        .prepare(
          "UPDATE changelogs SET status = 'published', notify_popup = ?, published_at = ?, updated_at = ? WHERE id = ? RETURNING id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at",
        )
        .bind(notifyPopup, publishedAt, now, id),
      this.db.prepare(BUMP_CHANGELOG_REVISION_SQL),
    ]);
    const updated = results[0]?.results[0];
    if (!updated) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    return mapAdminChangelog(updated);
  }

  async unpublish(id: number, now: string): Promise<AdminChangelogItem> {
    const existing = await this.getById(id);
    if (!existing) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    const statements = [
      this.db
        .prepare(
          "UPDATE changelogs SET status = 'draft', updated_at = ? WHERE id = ? RETURNING id, version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at",
        )
        .bind(now, id),
    ];
    if (existing.status === "published") {
      statements.push(this.db.prepare(BUMP_CHANGELOG_REVISION_SQL));
    }
    const results = await this.db.batch<ChangelogRow>(statements);
    const updated = results[0]?.results[0];
    if (!updated) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    return mapAdminChangelog(updated);
  }

  async remove(id: number): Promise<void> {
    const existing = await this.getById(id);
    if (!existing) throw new ServiceError(404, "not_found", "未找到指定的更新日志");
    const statements = [
      this.db.prepare("DELETE FROM changelogs WHERE id = ?").bind(id),
    ];
    if (existing.status === "published") {
      statements.push(this.db.prepare(BUMP_CHANGELOG_REVISION_SQL));
    }
    await this.db.batch(statements);
  }

  async seedLegacy(items: ValidatedChangelogRecord[], now: string): Promise<{ imported: number }> {
    const countRes = await this.db
      .prepare("SELECT COUNT(*) AS count FROM changelogs")
      .all<{ count: number }>();
    if (Number(countRes.results[0]?.count ?? 0) > 0) {
      throw new ServiceError(409, "changelog_not_empty", "当前已存在更新日志记录，无需重复导入历史记录");
    }
    if (items.length === 0) return { imported: 0 };
    const statements = items.map((item) =>
      this.db
        .prepare(
          "INSERT INTO changelogs (version, tag, title, summary, content, status, notify_popup, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'published', 0, ?, ?, ?)",
        )
        .bind(
          item.version,
          item.tag,
          item.title,
          item.summary,
          item.content,
          item.publishedAt ?? now,
          now,
          now,
        ),
    );
    statements.push(this.db.prepare(BUMP_CHANGELOG_REVISION_SQL));
    await this.db.batch(statements);
    return { imported: items.length };
  }
}

interface FeedbackRow {
  id: number;
  category: string;
  content: string;
  contact: string;
  status: string;
  admin_note: string;
  game_map_id: string | null;
  layout_id: number | null;
  mode: string | null;
  page_type: string;
  context_json: string;
  client_meta_json: string;
  created_at: string;
  updated_at: string;
  handled_at: string | null;
}

function parseJsonObject<T extends object>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function mapAdminFeedback(row: FeedbackRow): AdminFeedbackItem {
  const pageType = row.page_type as FeedbackContext["pageType"];
  return {
    id: Number(row.id),
    category: row.category as FeedbackCategory,
    content: row.content,
    contact: row.contact,
    status: row.status as FeedbackStatus,
    adminNote: row.admin_note,
    gameMapId: row.game_map_id ?? null,
    layoutId: row.layout_id != null ? Number(row.layout_id) : null,
    mode: row.mode ?? null,
    pageType,
    context: parseJsonObject<FeedbackContext>(row.context_json, { pageType }),
    clientMeta: parseJsonObject<FeedbackClientMeta>(row.client_meta_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    handledAt: row.handled_at ?? null,
  };
}

export class D1Feedback implements FeedbackRepository {
  constructor(private db: D1Database) {}

  async getOrCreateDailySalt(day: string): Promise<string> {
    const key = `feedback_salt:${day}`;
    const candidate = crypto.randomUUID();
    await this.db
      .prepare("INSERT OR IGNORE INTO stats_meta (key, value) VALUES (?, ?)")
      .bind(key, candidate)
      .run();
    const res = await this.db
      .prepare("SELECT value FROM stats_meta WHERE key = ?")
      .bind(key)
      .all<{ value: string }>();
    return res.results[0]?.value || candidate;
  }

  async submit(record: ValidatedFeedbackRecord, now: Date): Promise<FeedbackSubmissionReceipt> {
    const nowIso = now.toISOString();
    const tenMinAgo = new Date(now.getTime() - 10 * 60_000).toISOString();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
    const oneMinAgo = new Date(now.getTime() - 60_000).toISOString();
    const oneHourAgo = new Date(now.getTime() - 60 * 60_000).toISOString();

    const dedupeRes = await this.db
      .prepare(
        "SELECT id FROM feedback_items WHERE content_hash = ? AND created_at >= ? LIMIT 1",
      )
      .bind(record.contentHash, tenMinAgo)
      .all<{ id: number }>();
    if (dedupeRes.results.length > 0) {
      throw new ServiceError(429, "duplicate_feedback", "刚刚已收到相同内容的反馈，请勿重复提交");
    }

    if (record.clientTokenHash) {
      const [shortTokenRes, dailyTokenRes] = await this.db.batch<{ count: number }>([
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM feedback_items WHERE client_token_hash = ? AND created_at >= ?",
          )
          .bind(record.clientTokenHash, tenMinAgo),
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM feedback_items WHERE client_token_hash = ? AND created_at >= ?",
          )
          .bind(record.clientTokenHash, oneDayAgo),
      ]);
      if (Number(shortTokenRes!.results[0]?.count ?? 0) >= 3) {
        throw new ServiceError(429, "rate_limited", "提交过于频繁，请稍后再试");
      }
      if (Number(dailyTokenRes!.results[0]?.count ?? 0) >= 10) {
        throw new ServiceError(429, "rate_limited", "今日提交次数已达上限，请明天再试");
      }
    }

    if (record.ipHash) {
      const [minuteIpRes, hourIpRes] = await this.db.batch<{ count: number }>([
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM feedback_items WHERE ip_hash = ? AND created_at >= ?",
          )
          .bind(record.ipHash, oneMinAgo),
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM feedback_items WHERE ip_hash = ? AND created_at >= ?",
          )
          .bind(record.ipHash, oneHourAgo),
      ]);
      if (
        Number(minuteIpRes!.results[0]?.count ?? 0) >= 15 ||
        Number(hourIpRes!.results[0]?.count ?? 0) >= 100
      ) {
        throw new ServiceError(429, "rate_limited", "当前提交较多，请稍后再试");
      }
    }

    const inserted = await this.db
      .prepare(
        `INSERT INTO feedback_items (
          category, content, contact, status, admin_note,
          game_map_id, layout_id, mode, page_type,
          context_json, client_meta_json, content_hash, client_token_hash, ip_hash,
          created_at, updated_at, handled_at
        ) VALUES (?, ?, ?, 'open', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        RETURNING id, status, created_at`,
      )
      .bind(
        record.category,
        record.content,
        record.contact,
        record.gameMapId,
        record.layoutId,
        record.mode,
        record.pageType,
        JSON.stringify(record.context),
        JSON.stringify(record.clientMeta),
        record.contentHash,
        record.clientTokenHash,
        record.ipHash,
        nowIso,
        nowIso,
      )
      .all<{ id: number; status: "open"; created_at: string }>();
    const row = inserted.results[0];
    if (!row) throw new ServiceError(500, "internal_error", "提交反馈失败");
    return {
      id: Number(row.id),
      status: "open",
      createdAt: row.created_at,
    };
  }

  async summary(): Promise<FeedbackSummary> {
    const res = await this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS openCount,
          SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS inProgressCount,
          COUNT(*) AS total
        FROM feedback_items`,
      )
      .all<{ openCount: number | null; inProgressCount: number | null; total: number }>();
    const row = res.results[0];
    return {
      openCount: Number(row?.openCount ?? 0),
      inProgressCount: Number(row?.inProgressCount ?? 0),
      total: Number(row?.total ?? 0),
    };
  }

  async list(query: AdminFeedbackQuery): Promise<AdminFeedbackListResponse> {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (query.status) {
      clauses.push("status = ?");
      args.push(query.status);
    }
    if (query.category) {
      clauses.push("category = ?");
      args.push(query.category);
    }
    if (query.gameMapId) {
      clauses.push("game_map_id = ?");
      args.push(query.gameMapId);
    }
    if (query.search) {
      clauses.push(
        "(content LIKE ? OR contact LIKE ? OR admin_note LIKE ? OR context_json LIKE ?)",
      );
      const like = `%${query.search}%`;
      args.push(like, like, like, like);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const offset = (query.page - 1) * query.pageSize;
    const [countRes, rowsRes] = await this.db.batch<{ count?: number }>([
      this.db.prepare(`SELECT COUNT(*) AS count FROM feedback_items ${whereSql}`).bind(...args),
      this.db
        .prepare(
          `SELECT id, category, content, contact, status, admin_note, game_map_id, layout_id, mode, page_type, context_json, client_meta_json, created_at, updated_at, handled_at
          FROM feedback_items ${whereSql}
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
        )
        .bind(...args, query.pageSize, offset),
    ]);
    return {
      total: Number(countRes!.results[0]?.count ?? 0),
      page: query.page,
      pageSize: query.pageSize,
      items: (rowsRes!.results as unknown as FeedbackRow[]).map(mapAdminFeedback),
    };
  }

  async update(
    id: number,
    patch: { status?: FeedbackStatus; adminNote?: string },
    now: string,
  ): Promise<AdminFeedbackItem> {
    const existingRes = await this.db
      .prepare(
        "SELECT id, category, content, contact, status, admin_note, game_map_id, layout_id, mode, page_type, context_json, client_meta_json, created_at, updated_at, handled_at FROM feedback_items WHERE id = ?",
      )
      .bind(id)
      .all<FeedbackRow>();
    const existing = existingRes.results[0];
    if (!existing) throw new ServiceError(404, "not_found", "未找到指定的反馈记录");

    const nextStatus = patch.status ?? (existing.status as FeedbackStatus);
    const nextNote = patch.adminNote !== undefined ? patch.adminNote : existing.admin_note;
    let nextHandledAt = existing.handled_at;
    if (patch.status !== undefined) {
      if (nextStatus === "resolved" || nextStatus === "ignored") {
        nextHandledAt = existing.handled_at ?? now;
      } else {
        nextHandledAt = null;
      }
    }

    const updatedRes = await this.db
      .prepare(
        `UPDATE feedback_items
        SET status = ?, admin_note = ?, updated_at = ?, handled_at = ?
        WHERE id = ?
        RETURNING id, category, content, contact, status, admin_note, game_map_id, layout_id, mode, page_type, context_json, client_meta_json, created_at, updated_at, handled_at`,
      )
      .bind(nextStatus, nextNote, now, nextHandledAt, id)
      .all<FeedbackRow>();
    const row = updatedRes.results[0];
    if (!row) throw new ServiceError(404, "not_found", "未找到指定的反馈记录");
    return mapAdminFeedback(row);
  }

  async remove(id: number): Promise<void> {
    const existingRes = await this.db
      .prepare("SELECT id FROM feedback_items WHERE id = ?")
      .bind(id)
      .all<{ id: number }>();
    if (existingRes.results.length === 0) {
      throw new ServiceError(404, "not_found", "未找到指定的反馈记录");
    }
    await this.db.prepare("DELETE FROM feedback_items WHERE id = ?").bind(id).run();
  }

  async prune(before: string, saltDayBefore: string): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(
          "DELETE FROM feedback_items WHERE status IN ('resolved', 'ignored') AND COALESCE(handled_at, updated_at) < ?",
        )
        .bind(before),
      this.db
        .prepare("DELETE FROM stats_meta WHERE key LIKE 'feedback_salt:%' AND key < ?")
        .bind(`feedback_salt:${saltDayBefore}`),
    ]);
  }
}
