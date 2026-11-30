import { computed, reactive, watch, type Ref } from "vue";
import { mapsV2, mapsV2Version, publicEndpoint } from "../data/maps-v2";

type CachePhase = "idle" | "running" | "clearing" | "done" | "error";
type CacheAction = "warm" | "clear" | null;

interface MapCacheTask {
  phase: CachePhase;
  done: number;
  total: number;
  failed: number;
  error: string;
  failedAction: CacheAction;
  version: number;
}

const tasks = reactive(new Map<string, MapCacheTask>());
const inflight = new Map<string, Promise<void>>();

export function resetOfflineCacheState(): void {
  tasks.clear();
  inflight.clear();
}

export function imageUrls(gameMapId: string): string[] {
  return [
    ...new Set(
      mapsV2
        .filter((l) => l.gameMapId === gameMapId)
        .flatMap((l) => [
          ...Object.values(l.floorImages).map((a) => a?.url),
          ...l.entrances.flatMap((e) => [e.imageUrl, e.thumbUrl]),
        ])
        .filter((s): s is string => !!s),
    ),
  ];
}

function markerKey(id: string, version = mapsV2Version.value): string {
  return `idv_map_offline_v6_${id}_${version}`;
}

function isMapOfflineMarker(storageKey: string, mapId: string): boolean {
  const match = /^idv_map_offline_v[456]_(.+)_(\d+)$/.exec(storageKey);
  return match?.[1] === mapId;
}

function readStoredDone(id: string, version = mapsV2Version.value): boolean {
  try {
    return localStorage.getItem(markerKey(id, version)) === "true";
  } catch {
    return false;
  }
}

function clearMapMarkers(targetId: string): void {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k && isMapOfflineMarker(k, targetId)) {
      localStorage.removeItem(k);
    }
  }
}

function ensureTask(id: string): MapCacheTask {
  const existing = tasks.get(id);
  if (existing) return existing;
  const ver = mapsV2Version.value;
  const created: MapCacheTask = reactive({
    phase: readStoredDone(id, ver) ? "done" : "idle",
    done: 0,
    total: 0,
    failed: 0,
    error: "",
    failedAction: null,
    version: ver,
  });
  tasks.set(id, created);
  return created;
}

function syncMapPhase(id: string): void {
  if (!id || inflight.has(id)) return;
  const task = ensureTask(id);
  const ver = mapsV2Version.value;
  if (task.phase === "error" && task.version === ver) return;
  task.phase = readStoredDone(id, ver) ? "done" : "idle";
  task.error = "";
  task.failedAction = null;
  task.version = ver;
}

export function useOfflineCache(gameMapId: Ref<string>) {
  watch(
    [gameMapId, mapsV2Version],
    ([id]) => {
      if (id) syncMapPhase(id);
    },
    { immediate: true },
  );

  const currentTask = computed(() =>
    gameMapId.value ? ensureTask(gameMapId.value) : null,
  );
  const phase = computed<CachePhase>(() => currentTask.value?.phase ?? "idle");
  const done = computed(() => currentTask.value?.done ?? 0);
  const total = computed(() => currentTask.value?.total ?? 0);
  const failed = computed(() => currentTask.value?.failed ?? 0);
  const error = computed(() => currentTask.value?.error ?? "");
  const failedAction = computed<CacheAction>(
    () => currentTask.value?.failedAction ?? null,
  );

  async function warm() {
    const id = gameMapId.value;
    if (!id || inflight.has(id)) return;
    const task = ensureTask(id);
    if (task.phase === "running" || task.phase === "clearing") return;

    const downloadVersion = mapsV2Version.value;
    const savedKey = markerKey(id, downloadVersion);
    const urls = imageUrls(id);
    if (!urls.length) {
      task.phase = "error";
      task.error = "当前地图没有可下载的图片";
      task.failedAction = "warm";
      task.version = downloadVersion;
      return;
    }
    task.phase = "running";
    task.done = 0;
    task.failed = 0;
    task.total = urls.length;
    task.error = "";
    task.failedAction = null;
    task.version = downloadVersion;

    let run!: Promise<void>;
    run = (async () => {
      // First visit may precede SW activation. Persist the config explicitly as well.
      try {
        if (typeof caches !== "undefined") {
          const response = await fetch(publicEndpoint(), { cache: "no-cache" });
          if (!response.ok) throw new Error("配置下载失败");
          const config = await response.clone().json();
          if (config.schemaVersion !== 6) throw new Error("配置格式无效");
          if (config.dataVersion !== downloadVersion)
            throw new Error("地图内容已更新，请刷新页面后重新下载离线包");
          await (
            await caches.open("maps-config-v6")
          ).put(publicEndpoint(), response);
        }
      } catch (e) {
        task.phase = "error";
        task.error =
          e instanceof Error ? e.message : "地图配置下载失败，请联网重试";
        task.failedAction = "warm";
        return;
      }
      void navigator.storage?.persist?.().catch(() => undefined);
      const cache =
        typeof caches !== "undefined"
          ? await caches.open("map-images-r2").catch(() => null)
          : null;
      let index = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (index < urls.length) {
            const url = urls[index++]!;
            try {
              const res = await fetch(url);
              if (!res.ok) throw new Error();
              if (cache) await cache.put(url, res.clone());
              await res.arrayBuffer();
            } catch {
              task.failed++;
            } finally {
              task.done++;
            }
          }
        }),
      );
      if (task.failed) {
        task.phase = "error";
        task.error = `${task.failed} 张图片下载失败，请重试`;
        task.failedAction = "warm";
      } else {
        task.phase = "done";
        task.error = "";
        task.failedAction = null;
      }
      try {
        if (!task.failed) localStorage.setItem(savedKey, "true");
        else localStorage.removeItem(savedKey);
      } catch {}
    })().finally(() => {
      if (inflight.get(id) === run) inflight.delete(id);
      if (mapsV2Version.value !== downloadVersion) {
        syncMapPhase(id);
      }
    });

    inflight.set(id, run);
    return run;
  }

  async function clear() {
    const targetId = gameMapId.value;
    if (!targetId || inflight.has(targetId)) return;
    const task = ensureTask(targetId);
    if (task.phase === "running" || task.phase === "clearing") return;

    task.phase = "clearing";
    task.error = "";
    task.failedAction = null;
    task.version = mapsV2Version.value;

    let run!: Promise<void>;
    run = (async () => {
      try {
        // Invalidate completion markers first; abort before deleting cached images if storage fails.
        clearMapMarkers(targetId);
        const own = imageUrls(targetId);
        const shared = new Set(
          mapsV2
            .filter((l) => l.gameMapId !== targetId)
            .flatMap((l) => imageUrls(l.gameMapId)),
        );
        if (typeof caches !== "undefined") {
          const cache = await caches.open("map-images-r2");
          for (const url of own) if (!shared.has(url)) await cache.delete(url);
        }
        task.phase = "idle";
        task.done = 0;
        task.total = 0;
        task.failed = 0;
        task.error = "";
        task.failedAction = null;
        task.version = mapsV2Version.value;
      } catch {
        task.phase = "error";
        task.error = "清除离线缓存失败，请重试";
        task.failedAction = "clear";
        task.version = mapsV2Version.value;
      }
    })().finally(() => {
      if (inflight.get(targetId) === run) inflight.delete(targetId);
    });

    inflight.set(targetId, run);
    return run;
  }

  return { phase, done, total, failed, error, failedAction, warm, clear };
}

/** Only V1-specific caches/markers. Shared R2 media is never bulk deleted. */
export async function retireLegacyCaches() {
  try {
    localStorage.removeItem("idv_map_offline_cached_ready");
    if (typeof caches !== "undefined") {
      await caches.delete("map-images");
      if ((await caches.keys()).includes("maps-config")) {
        const cache = await caches.open("maps-config");
        for (const request of await cache.keys())
          if (new URL(request.url).pathname === "/maps.json")
            await cache.delete(request);
      }
    }
  } catch {
    /* Storage may be unavailable. */
  }
}
