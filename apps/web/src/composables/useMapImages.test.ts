import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import type { FloorSource } from '@idv-map/shared';
import { clearMapImageCache, decodeMapImage, mapImageScale, prefetchMapImage, useMapImages } from './useMapImages';

const requests = new Map<string, { ready: () => void; fail: () => void }>();
let createCount = 0;
class DeferredImage {
  src = '';
  decoding = '';
  fetchPriority = '';
  naturalWidth = 720;
  naturalHeight = 540;
  constructor() { createCount += 1; }
  decode() {
    return new Promise<void>((resolve, reject) => requests.set(this.src, { ready: resolve, fail: reject }));
  }
}
const wide: FloorSource = { url: '/wide.svg', orientation: 'horizontal', isSvg: true, imageWidth: 360, imageHeight: 270, overlayUrl: '/wide-route.svg' };
const tall: FloorSource = { url: '/tall.svg', orientation: 'vertical', isSvg: true, rasterUrl: '/tall.webp', overlayUrl: '/tall-route.svg' };
let scope: ReturnType<typeof effectScope>;

function setup() {
  const source = ref(wide);
  const showRoute = ref(true);
  const images = scope.run(() => useMapImages(source, () => 0, () => showRoute.value))!;
  return { source, showRoute, ...images };
}
beforeEach(() => {
  scope = effectScope();
  vi.useFakeTimers();
  vi.stubGlobal('Image', DeferredImage);
  requests.clear();
  clearMapImageCache();
  createCount = 0;
});
afterEach(() => {
  scope.stop();
  clearMapImageCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('gates base and active route together and reveals them in one commit, keeping previous direction until both decode', async () => {
  const images = setup();
  const first = images.load();
  await vi.advanceTimersByTimeAsync(200);
  expect(images.message.value).toBe('正在加载地图…');
  // 底图先到，但路线未解码完毕前不提前亮底图。
  requests.get(wide.url)!.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(images.displayed.value).toBeUndefined();
  expect(images.message.value).toBe('正在加载地图…');
  requests.get(wide.overlayUrl!)!.ready();
  await first;
  expect(images.displayed.value).toMatchObject({ width: 360, height: 270, src: wide.url, route: { status: 'ready', url: wide.overlayUrl } });
  expect(images.message.value).toBe('');

  // 切换方向：保留旧方向直到新方向底图和路线都就绪，且能忽略过期请求。
  images.source.value = tall;
  const next = images.load();
  await vi.advanceTimersByTimeAsync(399);
  expect(images.displayed.value?.src).toBe(wide.url);
  expect(images.message.value).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  expect(images.message.value).toBe('正在适配当前屏幕…');
  images.source.value = wide;
  // 切回已缓存方向：直接同步命中缓存零等待切换。
  await images.load();
  requests.get(tall.url)!.ready();
  requests.get(tall.overlayUrl!)!.ready();
  await next;
  expect(images.displayed.value?.src).toBe(wide.url);
  expect(images.displayed.value?.route.status).toBe('ready');
  expect(images.message.value).toBe('');
  images.dispose();
});

it('degrades smoothly to base map when route fails, allows retry, and suppresses overlay on raster fallback without waiting for slow route', async () => {
  const images = setup();
  const first = images.load();
  requests.get(wide.url)!.ready();
  requests.get(wide.overlayUrl!)!.fail();
  await first;
  expect(images.displayed.value).toMatchObject({ src: wide.url, route: { status: 'failed' } });
  expect(images.failed.value).toBe(false);
  expect(images.message.value).toBe('');

  // 重试路线后可恢复显示。
  images.retryRoute();
  const retryKey = [...requests.keys()].find(k => k.includes('wide-route.svg') && k.includes('_retry='));
  expect(retryKey).toBeTruthy();
  requests.get(retryKey!)!.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(images.displayed.value?.route.status).toBe('ready');

  // 底图 SVG 失败走兼容 WebP 回退时，无需等待慢路线，直接切合成位图。
  images.source.value = tall;
  const next = images.load();
  requests.get(tall.url)!.fail();
  await vi.advanceTimersByTimeAsync(0);
  requests.get(tall.rasterUrl!)!.ready();
  await next;
  expect(images.displayed.value).toMatchObject({ src: tall.rasterUrl, width: 720, height: 540, route: { status: 'idle' } });
  expect(images.displayed.value?.source.overlayUrl).toBeUndefined();
  images.dispose();
});

it('defers an initially hidden route, reveals base immediately, and decodes route on demand', async () => {
  const images = setup();
  images.showRoute.value = false;
  const first = images.load();
  requests.get(wide.url)!.ready();
  await first;
  expect(images.displayed.value?.src).toBe(wide.url);
  expect(requests.has(wide.overlayUrl!)).toBe(false);
  images.showRoute.value = true;
  await nextTick();
  expect(requests.has(wide.overlayUrl!)).toBe(true);
  requests.get(wide.overlayUrl!)!.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(images.displayed.value?.route.status).toBe('ready');
  images.dispose();
});

it('deduplicates concurrent prefetches and reuses decoded cache for instant switches', async () => {
  prefetchMapImage(wide.url, 'high');
  prefetchMapImage(wide.url, 'high');
  prefetchMapImage(wide.overlayUrl, 'high');
  expect(createCount).toBe(2);

  const images = setup();
  const loadPromise = images.load();
  // 与预取共享同一在途解码，不会重复创建 Image。
  expect(createCount).toBe(2);
  requests.get(wide.url)!.ready();
  requests.get(wide.overlayUrl!)!.ready();
  await loadPromise;
  expect(images.displayed.value?.src).toBe(wide.url);
  expect(images.displayed.value?.route.status).toBe('ready');

  // 再次切回同一资源直接命中缓存，不创建新 Image。
  images.source.value = { ...wide, overlayUrl: undefined };
  await images.load();
  expect(images.displayed.value?.route.status).toBe('idle');
  images.source.value = wide;
  await images.load();
  expect(images.displayed.value?.route.status).toBe('ready');
  expect(createCount).toBe(2);
  images.dispose();
});

it('does not reuse an earlier route when selection changes or disappears', async () => {
  const images = setup();
  const first = images.load();
  requests.get(wide.url)!.ready();
  requests.get(wide.overlayUrl!)!.ready();
  await first;
  await nextTick();

  images.source.value = { ...wide, overlayUrl: '/other-route.svg' };
  await images.load();
  expect(images.displayed.value?.route.status).toBe('loading');
  expect(images.displayed.value?.source.overlayUrl).toBe('/other-route.svg');
  images.source.value = { ...wide, overlayUrl: undefined };
  await images.load();
  requests.get('/other-route.svg')!.ready();
  await nextTick();
  expect(images.displayed.value?.source.overlayUrl).toBeUndefined();
  expect(images.displayed.value?.route.status).toBe('idle');
});

it('shows the base error only after fallback fails and recovers on reload', async () => {
  const images = setup();
  images.source.value = { ...tall, url: './tall.svg', rasterUrl: './tall.webp', overlayUrl: undefined };
  const first = images.load();
  requests.get('./tall.svg')!.fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(images.failed.value).toBe(false);
  requests.get('./tall.webp')!.fail();
  await first;
  expect(images.failed.value).toBe(true);
  expect(images.displayed.value).toBeUndefined();
  const retry = images.load(true);
  requests.get('./tall.svg')!.ready();
  await retry;
  expect(images.failed.value).toBe(false);
  expect(images.displayed.value?.src).toBe('./tall.svg');
  images.dispose();
});

it('handles image load events when the browser lacks decode', async () => {
  vi.stubGlobal('Image', class {
    onload?: () => void;
    set src(_url: string) { this.onload?.(); }
  });
  await expect(decodeMapImage('/map.svg')).resolves.toBeInstanceOf(Image);
});

it('accounts for the physical pixel ratio while limiting resampled dimensions', () => {
  expect(mapImageScale(360, 360, 1.5, 2)).toBe(3);
  expect(mapImageScale(360, 360, 0.4, 1)).toBe(1);
  expect(mapImageScale(720, 360, 8, 2) * 720).toBe(4096);
});
