import { computed, ref } from "vue";
import {
  formatBeijingDateDot,
  isPublicChangelogResponse,
  type PublicChangelogEntry,
} from "@idv-map/shared";
import {
  changelogEndpoint,
  ENABLE_CHANGELOG_FETCH,
  ENABLE_CHANGELOG_POPUP,
  IS_STATIC_BUILD,
} from "../capabilities";
import { fallbackChangelogEntries } from "../data/changelog-snapshot";
import {
  CHANGELOG_REFRESH_INTERVAL_MS,
  computeHasUnread,
  evaluateChangelogPopup,
  hasExistingUserSignals,
  readSeenState,
  silentlyInitializeNewUser,
  writeSeenState,
  type StorageLike,
} from "./changelogPopupPolicy";

const entries = ref<PublicChangelogEntry[]>([]);
const loading = ref(false);
const loaded = ref(false);
const error = ref("");
const revision = ref(0);
const latestPopupId = ref(0);
const total = ref(0);
const lastCheckedAt = ref(0);

const popupOpen = ref(false);
const popupEntries = ref<PublicChangelogEntry[]>([]);
const popupRemainingCount = ref(0);
const popupTargetSeenId = ref(0);

let sessionSeenId: number | null = null;
let initialExistingUserSignal: boolean | null = null;
let inFlight: Promise<boolean> | null = null;
const hasUnreadState = ref(false);

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 在应用启动初期（任意路由或详情页偏好写入之前）采样一次老用户信号并锁定，
 * 确保纯新用户经短链进入详情页写入偏好后再返回首页不会被误判为老用户。
 */
export function captureInitialUserSignal(): boolean {
  if (initialExistingUserSignal === null) {
    initialExistingUserSignal = hasExistingUserSignals(browserStorage());
  }
  return initialExistingUserSignal;
}

captureInitialUserSignal();

function refreshUnreadFlag() {
  hasUnreadState.value = computeHasUnread(
    entries.value,
    latestPopupId.value,
    browserStorage(),
    sessionSeenId,
    captureInitialUserSignal(),
  );
}

function hasOtherOpenDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector("dialog[open]:not(.changelog-popup-dialog)"));
}

export function formatChangelogDate(iso: string): string {
  const dot = formatBeijingDateDot(iso);
  if (dot) return dot;
  return iso.slice(0, 10).split("-").join(".");
}

export async function ensureChangelog(force = false): Promise<boolean> {
  if (import.meta.env.VITE_MINITOOL || !ENABLE_CHANGELOG_FETCH) {
    if (!loaded.value) {
      entries.value = fallbackChangelogEntries;
      total.value = fallbackChangelogEntries.length;
      latestPopupId.value = 0;
      loaded.value = true;
      error.value = "";
      refreshUnreadFlag();
    }
    return true;
  }
  if (loaded.value && !force) return true;
  if (inFlight && !force) return inFlight;

  let task: Promise<boolean> | null = null;
  task = (async () => {
    loading.value = true;
    error.value = "";
    try {
      const response = await fetch(changelogEndpoint(), { cache: "no-cache" });
      if (!response.ok) {
        // 静态站若尚未打包 changelog.json，平滑回落到内置静态日志快照
        if (IS_STATIC_BUILD && response.status === 404) {
          entries.value = fallbackChangelogEntries;
          total.value = fallbackChangelogEntries.length;
          latestPopupId.value = 0;
          loaded.value = true;
          lastCheckedAt.value = Date.now();
          refreshUnreadFlag();
          return true;
        }
        throw new Error(
          response.status === 503
            ? "更新日志服务暂未就绪，请稍后再试"
            : "更新日志暂时无法加载，请稍后重试",
        );
      }
      const data: unknown = await response.json();
      if (!isPublicChangelogResponse(data)) {
        throw new Error("更新日志数据格式异常，请稍后重试");
      }
      entries.value = data.entries;
      revision.value = data.revision;
      latestPopupId.value = data.latestPopupId;
      total.value = data.total;
      loaded.value = true;
      lastCheckedAt.value = Date.now();
      // 首次拉取成功时（无论当前处于首页还是短链详情页）立即为纯新用户静默初始化已读水位
      const silentInit = silentlyInitializeNewUser({
        latestPopupId: data.latestPopupId,
        storage: browserStorage(),
        sessionSeenId,
        popupEnabled: ENABLE_CHANGELOG_POPUP,
        isExistingUser: captureInitialUserSignal(),
      });
      if (silentInit.nextSessionSeenId !== null) {
        sessionSeenId = Math.max(sessionSeenId ?? 0, silentInit.nextSessionSeenId);
      }
      refreshUnreadFlag();
      return true;
    } catch (err) {
      if (entries.value.length === 0 && IS_STATIC_BUILD) {
        entries.value = fallbackChangelogEntries;
        total.value = fallbackChangelogEntries.length;
        latestPopupId.value = 0;
        loaded.value = true;
        refreshUnreadFlag();
        return true;
      }
      const msg = err instanceof Error ? err.message : "";
      error.value = /fetch|network|load failed/i.test(msg)
        ? "网络连接失败，暂时无法获取最新更新日志"
        : msg || "更新日志加载失败，请稍后重试";
      return false;
    } finally {
      loading.value = false;
      if (inFlight === task) inFlight = null;
    }
  })();
  inFlight = task;
  return task;
}

export function markChangelogSeen(targetId?: number): void {
  const maxEntryId = entries.value.reduce((max, item) => Math.max(max, item.id), 0);
  const nextId = Math.max(
    targetId ?? 0,
    latestPopupId.value,
    maxEntryId,
    sessionSeenId ?? 0,
  );
  if (nextId <= 0) return;
  const saved = writeSeenState(browserStorage(), nextId, new Date().toISOString());
  sessionSeenId = Math.max(sessionSeenId ?? 0, saved.lastSeenId, nextId);
  refreshUnreadFlag();
}

export function maybeOpenChangelogPopup(canShowOnCurrentRoute: boolean): boolean {
  if (!ENABLE_CHANGELOG_POPUP || !canShowOnCurrentRoute || !loaded.value) return false;
  if (popupOpen.value || hasOtherOpenDialog()) return false;

  const storage = browserStorage();
  const evaluation = evaluateChangelogPopup({
    entries: entries.value,
    latestPopupId: latestPopupId.value,
    storage,
    sessionSeenId,
    popupEnabled: ENABLE_CHANGELOG_POPUP,
    isExistingUser: captureInitialUserSignal(),
  });

  if (evaluation.nextSessionSeenId !== null) {
    sessionSeenId = Math.max(sessionSeenId ?? 0, evaluation.nextSessionSeenId);
  }
  refreshUnreadFlag();

  if (!evaluation.shouldPopup) return false;

  popupEntries.value = evaluation.visibleEntries;
  popupRemainingCount.value = evaluation.remainingCount;
  popupTargetSeenId.value = evaluation.targetSeenId;
  popupOpen.value = true;
  return true;
}

export function closeChangelogPopup(markSeen = true): void {
  if (markSeen && popupTargetSeenId.value > 0) {
    markChangelogSeen(popupTargetSeenId.value);
  }
  popupOpen.value = false;
}

export async function refreshChangelogIfStale(canShowOnCurrentRoute: boolean): Promise<void> {
  if (!ENABLE_CHANGELOG_FETCH || !canShowOnCurrentRoute) return;
  if (Date.now() - lastCheckedAt.value < CHANGELOG_REFRESH_INTERVAL_MS) return;
  const ok = await ensureChangelog(true);
  if (ok) maybeOpenChangelogPopup(canShowOnCurrentRoute);
}

export function useChangelog() {
  const latestUpdate = computed(() => entries.value[0] ?? null);
  const lastSeenId = computed(() => {
    const stored = readSeenState(browserStorage());
    return Math.max(stored?.lastSeenId ?? 0, sessionSeenId ?? 0);
  });
  return {
    entries,
    latestUpdate,
    loading,
    loaded,
    error,
    revision,
    latestPopupId,
    total,
    hasUnread: computed(() => hasUnreadState.value),
    lastSeenId,
    popupOpen,
    popupEntries,
    popupRemainingCount,
    popupTargetSeenId,
    ensureChangelog,
    markChangelogSeen,
    maybeOpenChangelogPopup,
    closeChangelogPopup,
    refreshChangelogIfStale,
  };
}
