import type {
  AdminChangelogItem,
  AdminChangelogListResponse,
  AdminFeedbackItem,
  AdminFeedbackListResponse,
  ChangelogStatus,
  ChangelogTag,
  FeedbackCategory,
  FeedbackClientMeta,
  FeedbackContext,
  FeedbackStatus,
  FeedbackSubmissionReceipt,
  FeedbackSummary,
  MapConfigV4,
  PublicChangelogResponse,
  StatsQuery,
  StatsReport,
  VisitEvent,
} from "../../shared/src/index";

export interface ContentRepository {
  readonly atomicVersionWrites?: boolean;
  read(): Promise<MapConfigV4>;
  /** KV implementation uses a best-effort version check, not an atomic CAS. */
  save(config: MapConfigV4, expectedVersion: number): Promise<void>;
  backup(config: MapConfigV4): Promise<void>;
  backups(): Promise<{ key: string; uploaded: string }[]>;
  readBackup(key: string): Promise<MapConfigV4 | null>;
}
export interface StoredAsset {
  bytes: ArrayBuffer;
  contentType: string;
}
export interface AssetStorage {
  get(key: string): Promise<StoredAsset | null>;
  exists(key: string): Promise<boolean>;
  put(key: string, bytes: ArrayBuffer, contentType: string): Promise<void>;
  url(key: string): string;
}
export interface StatisticsRepository {
  record(event: VisitEvent): Promise<void>;
  report(query: StatsQuery): Promise<StatsReport>;
  export(query: StatsQuery): Promise<VisitEvent[]>;
  prune(before: string): Promise<void>;
}
export interface AdminIdentity {
  id: string;
}
export interface AdminAuth {
  authenticate(request: Request): Promise<AdminIdentity | null>;
}

export interface ValidatedChangelogRecord {
  version: string;
  tag: ChangelogTag;
  title: string;
  summary: string;
  content: string;
  status: ChangelogStatus;
  notifyPopup: boolean;
  publishedAt: string | null;
}

export interface AdminChangelogQuery {
  status?: ChangelogStatus;
  notifyPopup?: boolean;
  search?: string;
  page: number;
  pageSize: number;
}

export interface ChangelogRepository {
  revision(): Promise<number>;
  listPublic(limit: number, offset: number): Promise<PublicChangelogResponse>;
  listAdmin(query: AdminChangelogQuery): Promise<AdminChangelogListResponse>;
  create(input: ValidatedChangelogRecord, now: string): Promise<AdminChangelogItem>;
  update(id: number, input: ValidatedChangelogRecord, now: string): Promise<AdminChangelogItem>;
  publish(id: number, options: { notifyPopup?: boolean; publishedAt?: string }, now: string): Promise<AdminChangelogItem>;
  unpublish(id: number, now: string): Promise<AdminChangelogItem>;
  remove(id: number): Promise<void>;
  seedLegacy(items: ValidatedChangelogRecord[], now: string): Promise<{ imported: number }>;
}

export interface ValidatedFeedbackRecord {
  category: FeedbackCategory;
  content: string;
  contact: string;
  gameMapId: string | null;
  layoutId: number | null;
  mode: string | null;
  pageType: FeedbackContext["pageType"];
  context: FeedbackContext;
  clientMeta: FeedbackClientMeta;
  contentHash: string;
  clientTokenHash: string;
  ipHash: string;
}

export interface AdminFeedbackQuery {
  status?: FeedbackStatus;
  category?: FeedbackCategory;
  gameMapId?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export interface FeedbackRepository {
  getOrCreateDailySalt(day: string): Promise<string>;
  submit(record: ValidatedFeedbackRecord, now: Date): Promise<FeedbackSubmissionReceipt>;
  summary(): Promise<FeedbackSummary>;
  list(query: AdminFeedbackQuery): Promise<AdminFeedbackListResponse>;
  update(id: number, patch: { status?: FeedbackStatus; adminNote?: string }, now: string): Promise<AdminFeedbackItem>;
  remove(id: number): Promise<void>;
  prune(before: string, saltDayBefore: string): Promise<void>;
}
