import { describe, expect, it } from "vitest";
import type { PublicChangelogEntry } from "@idv-map/shared";
import {
  CHANGELOG_SEEN_STORAGE_KEY,
  computeHasUnread,
  evaluateChangelogPopup,
  hasExistingUserSignals,
  readSeenState,
  silentlyInitializeNewUser,
  type StorageLike,
} from "./changelogPopupPolicy";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) this.map.set(k, v);
  }
  get length() {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function makeEntry(id: number, notifyPopup = true): PublicChangelogEntry {
  return {
    id,
    version: `V6.${id}.0`,
    tag: "release",
    title: `更新条目 ${id}`,
    summary: "",
    content: `- 更新内容 ${id}`,
    blocks: [{ type: "list", items: [`更新内容 ${id}`] }],
    notifyPopup,
    publishedAt: `2026-12-${String(10 + id).padStart(2, "0")}T00:00:00.000Z`,
  };
}

describe("changelog popup policy", () => {
  it("silently initializes pure new users without showing popup, then notifies on future releases", () => {
    const storage = new MemoryStorage();
    const entries = [makeEntry(10), makeEntry(9)];
    const first = evaluateChangelogPopup({
      entries,
      latestPopupId: 10,
      storage,
      sessionSeenId: null,
      popupEnabled: true,
      nowIso: "2026-12-22T00:00:00.000Z",
    });
    expect(first.shouldPopup).toBe(false);
    expect(first.initializedSilently).toBe(true);
    expect(readSeenState(storage)?.lastSeenId).toBe(10);

    // 后续发布 11 号新更新时，应触发一次弹窗
    const second = evaluateChangelogPopup({
      entries: [makeEntry(11), ...entries],
      latestPopupId: 11,
      storage,
      sessionSeenId: first.nextSessionSeenId,
      popupEnabled: true,
    });
    expect(second.shouldPopup).toBe(true);
    expect(second.visibleEntries.map((e) => e.id)).toEqual([11]);
    expect(second.targetSeenId).toBe(11);
  });

  it("aggregates at most 3 unread entries for returning users and reports overflow count", () => {
    const storage = new MemoryStorage({
      "idv-catalog-conditions": '{"gameMapId":"lady-of-doom"}',
    });
    const entries = [
      makeEntry(15),
      makeEntry(14),
      makeEntry(13),
      makeEntry(12),
      makeEntry(11, false),
      makeEntry(10),
    ];
    const result = evaluateChangelogPopup({
      entries,
      latestPopupId: 15,
      storage,
      sessionSeenId: null,
      popupEnabled: true,
    });
    expect(result.shouldPopup).toBe(true);
    expect(result.visibleEntries.map((e) => e.id)).toEqual([15, 14, 13]);
    expect(result.remainingCount).toBe(2);
    expect(result.targetSeenId).toBe(15);
    expect(computeHasUnread(entries, 15, storage, null)).toBe(true);
  });

  it("never re-opens once seen in session even when storage writes fail (privacy mode)", () => {
    const brokenStorage: StorageLike = {
      length: 1,
      key: () => "idv-compact-view",
      getItem: (k) => (k === "idv-compact-view" ? "1" : null),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const entries = [makeEntry(20)];
    const first = evaluateChangelogPopup({
      entries,
      latestPopupId: 20,
      storage: brokenStorage,
      sessionSeenId: null,
      popupEnabled: true,
    });
    expect(first.shouldPopup).toBe(true);

    // 落盘失败后，会话内存 sessionSeenId 推进到 20，二次评估绝不再弹
    const second = evaluateChangelogPopup({
      entries,
      latestPopupId: 20,
      storage: brokenStorage,
      sessionSeenId: 20,
      popupEnabled: true,
    });
    expect(second.shouldPopup).toBe(false);
  });

  it("stays silent when popupEnabled is false or only silent archive entries exist", () => {
    const storage = new MemoryStorage({
      [CHANGELOG_SEEN_STORAGE_KEY]: JSON.stringify({
        lastSeenId: 5,
        initializedAt: "2026-12-01T00:00:00.000Z",
      }),
    });
    expect(
      evaluateChangelogPopup({
        entries: [makeEntry(8)],
        latestPopupId: 8,
        storage,
        sessionSeenId: null,
        popupEnabled: false,
      }).shouldPopup,
    ).toBe(false);

    expect(
      evaluateChangelogPopup({
        entries: [makeEntry(8, false)],
        latestPopupId: 0,
        storage,
        sessionSeenId: null,
        popupEnabled: true,
      }).shouldPopup,
    ).toBe(false);
  });

  it("does not misclassify a pure new user who first lands on a short detail link and writes route/catalog prefs", () => {
    // 场景 A：纯新用户经短链进详情页，启动采样为 false，首次拉取即静默初始化，再写偏好后回首页绝不弹窗
    const storageA = new MemoryStorage();
    const initialSignalA = hasExistingUserSignals(storageA);
    expect(initialSignalA).toBe(false);

    const silent = silentlyInitializeNewUser({
      latestPopupId: 12,
      storage: storageA,
      sessionSeenId: null,
      popupEnabled: true,
      isExistingUser: initialSignalA,
      nowIso: "2026-12-22T01:00:00.000Z",
    });
    expect(silent.initialized).toBe(true);
    expect(silent.nextSessionSeenId).toBe(12);
    expect(readSeenState(storageA)?.lastSeenId).toBe(12);

    // 详情页切路线与返回首页目录写入本地偏好
    storageA.setItem("idv-route-preference", JSON.stringify({ routeId: "r1", routeName: "路线A" }));
    storageA.setItem("idv-catalog-conditions", JSON.stringify({ gameMapId: "lady-of-doom" }));

    const evalA = evaluateChangelogPopup({
      entries: [makeEntry(12), makeEntry(11)],
      latestPopupId: 12,
      storage: storageA,
      sessionSeenId: silent.nextSessionSeenId,
      popupEnabled: true,
      isExistingUser: initialSignalA,
    });
    expect(evalA.shouldPopup).toBe(false);

    // 场景 B（慢网速竞态）：日志尚未返回前，详情页已写入偏好；日志返回后以启动采样 initialSignal=false 为准仍静默初始化不误弹
    const storageB = new MemoryStorage();
    const initialSignalB = hasExistingUserSignals(storageB);
    expect(initialSignalB).toBe(false);
    storageB.setItem("idv-route-preference", JSON.stringify({ routeId: "r1", routeName: "路线A" }));
    storageB.setItem("idv-catalog-conditions", JSON.stringify({ gameMapId: "lady-of-doom" }));

    const evalB = evaluateChangelogPopup({
      entries: [makeEntry(12)],
      latestPopupId: 12,
      storage: storageB,
      sessionSeenId: null,
      popupEnabled: true,
      isExistingUser: initialSignalB,
      nowIso: "2026-12-22T01:05:00.000Z",
    });
    expect(evalB.shouldPopup).toBe(false);
    expect(evalB.initializedSilently).toBe(true);
    expect(readSeenState(storageB)?.lastSeenId).toBe(12);

    // 场景 C（真正回访老用户）：启动前已有偏好，silentlyInitializeNewUser 不会提前吞掉，回首页后正常弹出
    const storageC = new MemoryStorage({
      "idv-route-preference": JSON.stringify({ routeId: "r1", routeName: "路线A" }),
    });
    const initialSignalC = hasExistingUserSignals(storageC);
    expect(initialSignalC).toBe(true);

    const noSilentC = silentlyInitializeNewUser({
      latestPopupId: 12,
      storage: storageC,
      sessionSeenId: null,
      popupEnabled: true,
      isExistingUser: initialSignalC,
    });
    expect(noSilentC.initialized).toBe(false);

    const evalC = evaluateChangelogPopup({
      entries: [makeEntry(12)],
      latestPopupId: 12,
      storage: storageC,
      sessionSeenId: noSilentC.nextSessionSeenId,
      popupEnabled: true,
      isExistingUser: initialSignalC,
    });
    expect(evalC.shouldPopup).toBe(true);
    expect(evalC.visibleEntries.map((e) => e.id)).toEqual([12]);
  });
});
