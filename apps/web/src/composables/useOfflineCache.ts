import { computed, reactive, watch, type Ref } from "vue";
import { isContentImageUrl } from "@idv-map/shared/media-paths";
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
  const urls = new Set<string>();
  for (const layout of mapsV2) {
    if (layout.gameMapId !== gameMapId) continue;
    const { presentation, floorRegions } = layout;
    const hasFull = Boolean(presentation?.full?.horizontal || presentation?.full?.vertical);
    // 底图目录用兼容全图作封面；只有竖屏时，其键与详情位图不同。
    if (layout.baseOnly && layout.floorImages.full) urls.add(layout.floorImages.full.url);
    for (const view of [...Object.values(presentation?.full ?? {}), ...Object.values(presentation?.floors ?? {})]) {
      if (view?.svgUrl) urls.add(view.svgUrl);
      if (view?.routeSvgUrl) urls.add(view.routeSvgUrl);
      if (view?.rasterUrl) urls.add(view.rasterUrl);
      for (const route of view?.routes ?? []) {
        urls.add(route.routeSvgUrl);
        if (route.rasterUrl) urls.add(route.rasterUrl);
      }
    }
    for (const [floor, image] of Object.entries(layout.floorImages)) {
      if (image?.url && !(floor === 'full' && hasFull) && !presentation?.floors?.[floor]) urls.add(image.url);
    }
    // 旧楼层仍可能依赖长图裁切，即使全图已有独立资源。
    if (hasFull && floorRegions && Object.keys(floorRegions.regions).some(floor => !presentation?.floors?.[floor])) {
      urls.add(floorRegions.sourceUrl);
    }
    for (const entrance of layout.entrances) {
      if (entrance.vector?.svgUrl) urls.add(entrance.vector.svgUrl);
      else {
        urls.add(entrance.imageUrl);
        urls.add(entrance.thumbUrl);
      }
    }
  }
  return [...urls];
}

function markerKey(id: string, version = mapsV2Version.value): string {
  const protocol = mapsV2.some(layout => layout.gameMapId === id && layout.baseOnly) ? "v6b" : "v6";
  return `idv_map_offline_${protocol}_${id}_${version}`;
}

async function persistImage(cache: Cache, url: string): Promise<void> {
  // 历史资源使用 8 位哈希，新资源使用完整 SHA-256。
  if (isContentImageUrl(url) && /\/(?:[a-f0-9]{8}|[a-f0-9]{64})\.(?:webp|svg)$/.test(url)) {
    const cached = await cache.match(url);
    if (cached) {
      const date = Date.parse(cached.headers.get("date") ?? "");
      // 与 SW 的 365 天有效期一致。Cache.put 只在完整响应体已写入后成功。
      const expired = date < Date.now() - 365 * 86400000;
      if (cached.status === 200 && cached.body && !expired) return;
      // CacheFirst 可能存有不透明响应；移除后重试才能取得可读响应。
      await cache.delete(url);
    }
  }
  const response = await fetch(url);
  if (response.status !== 200 || !response.body) throw new Error("图片下载失败");
  await cache.put(url, response);
}

function isMapOfflineMarker(storageKey: string, mapId: string): boolean {
  const match = /^idv_map_offline_v(?:6b|[456])_(.+)_(\d+)$/.exec(storageKey);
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
      // 首次下载时 SW 可能尚未接管页面。
      if (typeof caches === "undefined") throw new Error("当前环境无法保存离线缓存");
      const endpoint = publicEndpoint();
      const response = await fetch(endpoint, { cache: "no-cache" });
      if (!response.ok) throw new Error("配置下载失败");
      const config = await response.clone().json();
      if (config.schemaVersion !== 6) throw new Error("配置格式无效");
      if (config.dataVersion !== downloadVersion)
        throw new Error("地图内容已更新，请刷新页面后重新下载离线包");
      await (await caches.open("maps-config-v6")).put(endpoint, response);
      void navigator.storage?.persist?.().catch(() => undefined);
      const cache = await caches.open("map-images-r2");
      let index = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (index < urls.length) {
            const url = urls[index++]!;
            try {
              await persistImage(cache, url);
            } catch {
              task.failed++;
            } finally {
              task.done++;
            }
          }
        }),
      );
      if (task.failed) throw new Error(`${task.failed} 张图片下载失败，请重试`);
      localStorage.setItem(savedKey, "true");
      task.phase = "done";
    })().catch((e: unknown) => {
      task.phase = "error";
      task.error = e instanceof Error ? e.message : "离线缓存保存失败，请重试";
      task.failedAction = "warm";
      try {
        localStorage.removeItem(savedKey);
      } catch {}
    }).finally(() => {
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
