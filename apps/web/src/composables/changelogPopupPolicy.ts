import type { PublicChangelogEntry } from "@idv-map/shared";

export const CHANGELOG_SEEN_STORAGE_KEY = "idv_changelog_seen_v1";
export const MAX_POPUP_ENTRIES = 3;
export const POPUP_MARK_SEEN_DELAY_MS = 500;
export const CHANGELOG_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

export interface ChangelogSeenState {
  lastSeenId: number;
  initializedAt: string;
}

export interface StorageLike {
  length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KNOWN_EXISTING_USER_KEYS = [
  "idv-catalog-conditions",
  "idv-route-preference",
  "idv-compact-view",
];

const KNOWN_EXISTING_USER_PREFIXES = [
  "idv_map_offline_",
  "idv_static_",
];

export function hasExistingUserSignals(storage?: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    for (const key of KNOWN_EXISTING_USER_KEYS) {
      if (storage.getItem(key) !== null) return true;
    }
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k) continue;
      for (const prefix of KNOWN_EXISTING_USER_PREFIXES) {
        if (k.startsWith(prefix)) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function readSeenState(storage?: StorageLike | null): ChangelogSeenState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CHANGELOG_SEEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChangelogSeenState>;
    if (
      typeof parsed?.lastSeenId === "number" &&
      Number.isInteger(parsed.lastSeenId) &&
      parsed.lastSeenId >= 0
    ) {
      return {
        lastSeenId: parsed.lastSeenId,
        initializedAt: typeof parsed.initializedAt === "string" ? parsed.initializedAt : "",
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function writeSeenState(
  storage: StorageLike | null | undefined,
  lastSeenId: number,
  nowIso: string,
): ChangelogSeenState {
  const existing = readSeenState(storage);
  const next: ChangelogSeenState = {
    lastSeenId: Math.max(existing?.lastSeenId ?? 0, lastSeenId),
    initializedAt: existing?.initializedAt || nowIso,
  };
  if (storage) {
    try {
      storage.setItem(CHANGELOG_SEEN_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式或存储配额受限时静默忽略，由会话级内存水位兜底
    }
  }
  return next;
}

export interface PopupEvaluationInput {
  entries: PublicChangelogEntry[];
  latestPopupId: number;
  storage?: StorageLike | null;
  sessionSeenId: number | null;
  popupEnabled: boolean;
  /** 可选：应用启动初期采样的老用户信号，避免本次会话中途写入偏好键造成纯新用户误判。 */
  isExistingUser?: boolean;
  nowIso?: string;
}

export interface SilentInitInput {
  latestPopupId: number;
  storage?: StorageLike | null;
  sessionSeenId: number | null;
  popupEnabled: boolean;
  isExistingUser: boolean;
  nowIso?: string;
}

/**
 * 首次拉取到更新日志时（无论当前在首页还是短链详情页）立即为纯新用户静默初始化已读水位，
 * 避免纯新用户先在详情页写入路线/目录偏好后再回首页被误判为回访老用户而弹窗。
 */
export function silentlyInitializeNewUser(
  input: SilentInitInput,
): { initialized: boolean; nextSessionSeenId: number | null } {
  if (!input.popupEnabled || input.latestPopupId <= 0) {
    return { initialized: false, nextSessionSeenId: input.sessionSeenId };
  }
  const stored = readSeenState(input.storage);
  if (stored !== null || input.sessionSeenId !== null || input.isExistingUser) {
    return { initialized: false, nextSessionSeenId: input.sessionSeenId };
  }
  const saved = writeSeenState(
    input.storage,
    input.latestPopupId,
    input.nowIso ?? new Date().toISOString(),
  );
  return { initialized: true, nextSessionSeenId: saved.lastSeenId };
}

export interface PopupEvaluationResult {
  shouldPopup: boolean;
  initializedSilently: boolean;
  nextSessionSeenId: number | null;
  visibleEntries: PublicChangelogEntry[];
  remainingCount: number;
  totalUnread: number;
  targetSeenId: number;
}

export function evaluateChangelogPopup(
  input: PopupEvaluationInput,
): PopupEvaluationResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const emptyResult = (
    nextSessionSeenId: number | null,
    initializedSilently = false,
  ): PopupEvaluationResult => ({
    shouldPopup: false,
    initializedSilently,
    nextSessionSeenId,
    visibleEntries: [],
    remainingCount: 0,
    totalUnread: 0,
    targetSeenId: input.latestPopupId,
  });

  if (!input.popupEnabled || input.latestPopupId <= 0) {
    return emptyResult(input.sessionSeenId);
  }

  const stored = readSeenState(input.storage);
  let effectiveSeenId: number;

  if (stored === null && input.sessionSeenId === null) {
    const existingUser = input.isExistingUser ?? hasExistingUserSignals(input.storage);
    // 策略 1：纯新用户静默初始化，不触发首次更新弹窗
    if (!existingUser) {
      const saved = writeSeenState(input.storage, input.latestPopupId, nowIso);
      return emptyResult(saved.lastSeenId, true);
    }
    effectiveSeenId = 0;
  } else {
    effectiveSeenId = Math.max(stored?.lastSeenId ?? 0, input.sessionSeenId ?? 0);
  }

  if (input.latestPopupId <= effectiveSeenId) {
    return emptyResult(effectiveSeenId);
  }

  const unread = input.entries.filter(
    (entry) => entry.notifyPopup && entry.id > effectiveSeenId,
  );
  if (unread.length === 0) {
    return emptyResult(effectiveSeenId);
  }

  const targetSeenId = Math.max(
    input.latestPopupId,
    unread.reduce((max, item) => Math.max(max, item.id), 0),
  );

  // 策略 2：单弹窗最多展示最近 3 条未读，超出部分提示跳转查看全部
  return {
    shouldPopup: true,
    initializedSilently: false,
    nextSessionSeenId: effectiveSeenId,
    visibleEntries: unread.slice(0, MAX_POPUP_ENTRIES),
    remainingCount: Math.max(0, unread.length - MAX_POPUP_ENTRIES),
    totalUnread: unread.length,
    targetSeenId,
  };
}

export function computeHasUnread(
  entries: PublicChangelogEntry[],
  latestPopupId: number,
  storage?: StorageLike | null,
  sessionSeenId: number | null = null,
  isExistingUser?: boolean,
): boolean {
  if (latestPopupId <= 0 && entries.length === 0) return false;
  const stored = readSeenState(storage);
  if (stored === null && sessionSeenId === null) {
    const existingUser = isExistingUser ?? hasExistingUserSignals(storage);
    // 纯新用户无未读红点；仅老用户有未读通知时提示微点
    if (!existingUser) return false;
    return entries.some((entry) => entry.notifyPopup);
  }
  const seenId = Math.max(stored?.lastSeenId ?? 0, sessionSeenId ?? 0);
  return latestPopupId > seenId || entries.some((entry) => entry.notifyPopup && entry.id > seenId);
}
