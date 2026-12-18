import { reactive, ref, shallowRef, watch, type Ref } from 'vue';
import type { FloorSource } from '@idv-map/shared';

export type DecodePriority = 'high' | 'low' | 'auto';
export interface DecodeImageOptions {
  priority?: DecodePriority;
  bypassCache?: boolean;
}
export interface DecodedMapImage {
  image: HTMLImageElement;
  width: number;
  height: number;
}

const MAX_CACHE_ENTRIES = 32;
const decodedCache = new Map<string, DecodedMapImage>();
const inflightDecodes = new Map<string, Promise<DecodedMapImage>>();

function rememberDecoded(url: string, entry: DecodedMapImage) {
  decodedCache.delete(url);
  decodedCache.set(url, entry);
  while (decodedCache.size > MAX_CACHE_ENTRIES) {
    const oldest = decodedCache.keys().next().value;
    if (oldest === undefined) break;
    decodedCache.delete(oldest);
  }
}

export function getDecodedMapImage(url: string | undefined): DecodedMapImage | undefined {
  if (!url) return undefined;
  const entry = decodedCache.get(url);
  if (!entry) return undefined;
  // 命中时刷新 LRU 位置，保持最近访问的底图与路线常驻已解码缓存。
  decodedCache.delete(url);
  decodedCache.set(url, entry);
  return entry;
}

export function clearMapImageCache() {
  decodedCache.clear();
  inflightDecodes.clear();
}

function loadAndDecode(url: string, priority?: DecodePriority): Promise<DecodedMapImage> {
  const image = new Image();
  image.decoding = 'sync';
  if (priority && 'fetchPriority' in image) {
    (image as HTMLImageElement & { fetchPriority?: string }).fetchPriority = priority;
  }
  const done = typeof image.decode === 'function'
    ? (() => {
        image.src = url;
        return image.decode().then(() => image);
      })()
    : new Promise<HTMLImageElement>((resolve, reject) => {
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = url;
      });
  return done.then(loaded => ({
    image: loaded,
    width: loaded.naturalWidth,
    height: loaded.naturalHeight,
  }));
}

export function decodeMapImage(url: string, options?: DecodeImageOptions): Promise<HTMLImageElement> {
  const bypass = Boolean(options?.bypassCache);
  if (bypass) {
    decodedCache.delete(url);
    inflightDecodes.delete(url);
  } else {
    const cached = getDecodedMapImage(url);
    if (cached) return Promise.resolve(cached.image);
    const inflight = inflightDecodes.get(url);
    if (inflight) return inflight.then(entry => entry.image);
  }

  let task!: Promise<DecodedMapImage>;
  task = loadAndDecode(url, options?.priority).then(
    entry => {
      rememberDecoded(url, entry);
      if (inflightDecodes.get(url) === task) inflightDecodes.delete(url);
      return entry;
    },
    error => {
      if (inflightDecodes.get(url) === task) inflightDecodes.delete(url);
      throw error;
    },
  );
  inflightDecodes.set(url, task);
  return task.then(entry => entry.image);
}

export function prefetchMapImage(url: string | undefined, priority: DecodePriority = 'high') {
  if (!url || typeof Image === 'undefined') return;
  if (getDecodedMapImage(url) || inflightDecodes.has(url)) return;
  void decodeMapImage(url, { priority }).catch(() => undefined);
}

export function mapImageScale(width: number, height: number, scale: number, dpr: number) {
  // 逻辑尺寸本身超过上限时，实际绘制仍受物理像素上限约束。
  return Math.min(Math.max(1, scale * dpr), 4096 / Math.max(width, height));
}

type RouteImage = { url: string; status: 'idle' | 'loading' | 'ready' | 'failed' };
type DisplayedMap = {
  source: FloorSource;
  floor: number;
  src: string;
  width: number;
  height: number;
  route: RouteImage;
};

function imageUrl(url: string, retry: boolean) {
  if (!retry || url.startsWith('./')) return url;
  const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
  const result = new URL(url, base);
  result.searchParams.set('_retry', String(Date.now()));
  return result.href;
}

function buildDisplayed(
  source: FloorSource,
  floor: number,
  src: string,
  width: number,
  height: number,
  route: RouteImage,
): DisplayedMap {
  return {
    source,
    floor,
    src,
    route,
    width: source.isSvg ? source.imageWidth ?? width : width,
    height: source.isSvg ? source.imageHeight ?? height : height,
  };
}

export function useMapImages(source: Ref<FloorSource>, floor: () => number, showRoute: () => boolean) {
  const displayed = shallowRef<DisplayedMap>();
  const message = ref('');
  const failed = ref(false);
  const dismissedRouteError = ref(false);
  let requestId = 0;
  let routeRequestId = 0;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;

  function loadRoute(route: RouteImage, url: string | undefined, retry = false) {
    if (!url || (!retry && route.status !== 'idle')) return;
    const src = imageUrl(url, retry);
    if (!retry && getDecodedMapImage(src)) {
      route.url = src;
      route.status = 'ready';
      return;
    }
    const token = ++routeRequestId;
    route.status = 'loading';
    route.url = src;
    void decodeMapImage(src, { priority: 'high', bypassCache: retry }).then(
      () => { if (token === routeRequestId) route.status = 'ready'; },
      () => { if (token === routeRequestId) route.status = 'failed'; },
    );
  }

  watch(showRoute, visible => {
    const view = displayed.value;
    if (visible && view) loadRoute(view.route, view.source.overlayUrl);
  });

  async function load(retry = false) {
    const id = ++requestId;
    ++routeRequestId;
    const next = source.value;
    const floorIndex = floor();
    const old = displayed.value;
    const directionChange = old?.floor === floorIndex && !!next.orientation &&
      !!old.source.orientation && old.source.url !== next.url;
    clearTimeout(messageTimer);
    message.value = '';
    failed.value = false;
    dismissedRouteError.value = false;
    if (!next.url) {
      displayed.value = undefined;
      return;
    }

    let activeSource = next;
    let src = imageUrl(next.url, retry);
    const wantRoute = showRoute() && Boolean(next.overlayUrl);
    const routeSrc = wantRoute && next.overlayUrl ? imageUrl(next.overlayUrl, retry) : '';

    const sameBase = !retry && old?.floor === floorIndex && old.src === src;
    const cachedBase = !retry ? getDecodedMapImage(src) : undefined;
    const cachedRoute = !retry && routeSrc ? getDecodedMapImage(routeSrc) : undefined;
    const reuseRoute = !retry && old?.source.url === next.url && old.source.overlayUrl === next.overlayUrl
      ? old.route
      : undefined;

    // 同步快路径：底图与（若需展示的）激活路线都已在内存已解码缓存中，直接同帧无闪烁切换。
    const syncBaseSize = sameBase
      ? { width: old.width, height: old.height }
      : cachedBase
        ? { width: cachedBase.width, height: cachedBase.height }
        : undefined;
    const routeAlreadyReady = !wantRoute
      || Boolean(cachedRoute)
      || (reuseRoute?.status === 'ready' && reuseRoute.url === routeSrc);

    if (syncBaseSize && routeAlreadyReady) {
      const route = wantRoute
        ? (reuseRoute && reuseRoute.status === 'ready' && reuseRoute.url === routeSrc
            ? reuseRoute
            : reactive<RouteImage>({ url: routeSrc, status: 'ready' }))
        : reactive<RouteImage>({ url: '', status: 'idle' });
      displayed.value = buildDisplayed(activeSource, floorIndex, src, syncBaseSize.width, syncBaseSize.height, route);
      return;
    }

    // 同楼层同底图仅切换路线（或从隐藏切到显示）：底图保持可见不闪白，同时立即隐藏旧路线并加载新路线。
    if (sameBase && wantRoute) {
      const route = reuseRoute ?? reactive<RouteImage>({ url: '', status: 'idle' });
      displayed.value = buildDisplayed(activeSource, floorIndex, src, old.width, old.height, route);
      loadRoute(route, next.overlayUrl, false);
      return;
    }

    if (old?.floor !== floorIndex || (old && !old.source.isSvg && old.src !== next.url)) {
      displayed.value = undefined;
    }
    messageTimer = setTimeout(() => {
      message.value = directionChange ? '正在适配当前屏幕…' : '正在加载地图…';
    }, directionChange ? 400 : 200);

    let route = reactive<RouteImage>({ url: '', status: 'idle' });
    // 底图与激活路线并行拉取并预解码，等两者都就绪（或路线失败平滑降级）后再同帧一起提交显示。
    const basePromise = cachedBase
      ? Promise.resolve<Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>>({
          naturalWidth: cachedBase.width,
          naturalHeight: cachedBase.height,
        })
      : decodeMapImage(src, { priority: 'high', bypassCache: retry });
    const routePromise = wantRoute
      ? (cachedRoute
          ? Promise.resolve<'ready'>('ready')
          : decodeMapImage(routeSrc, { priority: 'high', bypassCache: retry }).then(
              () => 'ready' as const,
              () => 'failed' as const,
            ))
      : null;

    try {
      let image: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>;
      let fellBackToRaster = false;
      try {
        image = await basePromise;
      } catch (error) {
        if (id !== requestId) return;
        if (!next.isSvg || !next.rasterUrl || next.rasterUrl === next.url) throw error;
        fellBackToRaster = true;
        activeSource = { url: next.rasterUrl, orientation: next.orientation };
        src = imageUrl(activeSource.url, retry);
        route = reactive<RouteImage>({ url: '', status: 'idle' });
        image = await decodeMapImage(src, { priority: 'high', bypassCache: retry });
      }
      if (id !== requestId) return;

      if (!fellBackToRaster && routePromise) {
        const status = await routePromise;
        if (id !== requestId) return;
        route.url = routeSrc;
        route.status = status;
      }

      displayed.value = buildDisplayed(activeSource, floorIndex, src, image.naturalWidth, image.naturalHeight, route);
    } catch {
      if (id !== requestId) return;
      displayed.value = undefined;
      failed.value = true;
    } finally {
      if (id === requestId) {
        clearTimeout(messageTimer);
        message.value = '';
      }
    }
  }

  function retryRoute() {
    const view = displayed.value;
    if (!view) return;
    dismissedRouteError.value = false;
    loadRoute(view.route, view.source.overlayUrl, true);
  }

  function dispose() {
    ++requestId;
    ++routeRequestId;
    clearTimeout(messageTimer);
  }

  return { displayed, message, failed, dismissedRouteError, load, retryRoute, dispose };
}
