import { afterEach, expect, it, vi } from 'vitest';
import { ref, effectScope } from 'vue';
import { mapsV2, mapsV2Version } from '../data/maps-v2';
import { imageUrls, useOfflineCache, resetOfflineCacheState } from './useOfflineCache';
import { toPublicMapConfigV6, migrateV3ToV4, hydrateConfigV6, type MapConfigV3 } from '@idv-map/shared';
import snapshot from '../data/maps-v3.snapshot.json';
afterEach(() => { resetOfflineCacheState(); vi.unstubAllGlobals(); mapsV2.splice(0); });

function offlineFixture() {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const layout = hydrateConfigV6(config).layouts[0]!;
  const first = 'https://test/maps/entrance-thumb/01234567.webp';
  const second = 'https://test/maps/layout/full/' + 'a'.repeat(64) + '.webp';
  layout.floorImages = { full: { url: second }, floor1: { url: first } };
  layout.entrances = [];
  mapsV2.push(layout);
  mapsV2Version.value = config.dataVersion;
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key),
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });
  const images = new Map<string, Response>();
  const put = vi.fn(async (url: string, response: Response) => {
    images.set(url, new Response(await response.blob(), { headers: response.headers }));
  });
  const cache = { put, match: (url: string) => images.get(url), delete: (url: string) => images.delete(url) };
  const open = vi.fn(async (name: string) => name === 'map-images-r2' ? cache : { put: vi.fn() });
  vi.stubGlobal('caches', { open });
  const get = vi.fn(async (url: string) => new Response(url.includes('maps-v6.json') ? JSON.stringify(config) : 'image'));
  vi.stubGlobal('fetch', get);
  const scope = effectScope();
  const state = scope.run(() => useOfflineCache(ref(layout.gameMapId)))!;
  return { scope, state, layout, first, second, images, put, get, open, stored };
}

it('reuses complete immutable responses, retries failed writes and repairs eviction', async () => {
  const { scope, state, images, put, get, first, second, stored } = offlineFixture();
  try {
    put.mockRejectedValueOnce(new Error('quota'));
    await state.warm();
    expect(state.phase.value).toBe('error');
    expect(stored.size).toBe(0);
    expect(images.size).toBe(1);
    put.mockClear();
    await state.warm();
    expect(state.phase.value).toBe('done');
    expect(put).toHaveBeenCalledTimes(1);
    get.mockClear();
    put.mockClear();
    await state.warm();
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    images.delete(first);
    await state.warm();
    expect(put.mock.calls.map(([url]) => url)).toEqual([first]);
    images.set(second, Response.error());
    await state.warm();
    expect(put.mock.calls.map(([url]) => url)).toEqual([first, second]);
    expect(state.phase.value).toBe('done');
  } finally { scope.stop(); }
});

it('invalidates old completion when image storage fails or Cache Storage is unavailable', async () => {
  const { scope, state, open, stored } = offlineFixture();
  try {
    await state.warm();
    expect(stored.size).toBe(1);
    open.mockResolvedValueOnce({ put: vi.fn() }).mockRejectedValueOnce(new Error('storage blocked'));
    await state.warm();
    expect(state.phase.value).toBe('error');
    expect(stored.size).toBe(0);
    vi.stubGlobal('caches', undefined);
    await state.warm();
    expect(state.failedAction.value).toBe('warm');
    expect(stored.size).toBe(0);
  } finally { scope.stop(); }
});

it('keeps a shared immutable image when one map clears its offline package', async () => {
  const { scope, state, layout, first, second, images, put, stored } = offlineFixture();
  mapsV2.push({ ...layout, id: layout.id + 1, gameMapId: 'second-map', floorImages: { full: { url: first } } });
  const other = scope.run(() => useOfflineCache(ref('second-map')))!;
  try {
    await state.warm();
    expect(images.has(second)).toBe(true);
    put.mockClear();
    await other.warm();
    expect(other.phase.value).toBe('done');
    expect(put).not.toHaveBeenCalled();
    await state.clear();
    expect(state.phase.value).toBe('idle');
    expect([...images.keys()]).toEqual([first]);
    expect(stored.size).toBe(1);
  } finally { scope.stop(); }
});

it('retries an expired image, a mutable URL and a response whose body fails during persistence', async () => {
  const { scope, state, first, second, images, put, get } = offlineFixture();
  const mutable = 'https://test/maps/full/current.webp';
  mapsV2[0]!.floorImages.floor2 = { url: mutable };
  images.set(first, new Response('expired', { headers: { date: new Date(0).toUTCString() } }));
  images.set(mutable, new Response('previous'));
  const normalFetch = get.getMockImplementation()!;
  get.mockImplementation(async (url: string) => {
    if (url !== second) return normalFetch(url);
    return new Response(new ReadableStream({ start(controller) { controller.error(new Error('truncated')); } }));
  });
  try {
    await state.warm();
    expect(state.phase.value).toBe('error');
    expect(state.failed.value).toBe(1);
    expect(images.has(second)).toBe(false);
    expect(await images.get(first)!.clone().text()).toBe('image');
    expect(await images.get(mutable)!.clone().text()).toBe('image');
    put.mockClear();
    get.mockImplementation(normalFetch);
    await state.warm();
    expect(state.phase.value).toBe('done');
    expect(put.mock.calls.map(([url]) => url).sort()).toEqual([second, mutable].sort());
  } finally { scope.stop(); }
});

it('downloads both SVG orientations, their routes and only the legacy images still rendered', () => {
  const config = hydrateConfigV6(toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test'));
  const layout = config.layouts[0]!;
  const view = (name: string) => ({
    svgUrl: `/${name}.svg`, routeSvgUrl: `/${name}-route.svg`, rasterUrl: `/${name}.webp`,
    logicalWidth: 360, logicalHeight: 360, rasterWidth: 720, rasterHeight: 720, viewBox: '0 0 360 360',
  });
  layout.presentation = { full: { horizontal: view('horizontal'), vertical: view('vertical') }, floors: { floor1: view('floor1') } };
  layout.floorImages = { full: { url: '/old-full.webp' }, floor1: { url: '/old-floor1.webp' }, floor2: { url: '/floor2.webp' } };
  layout.floorRegions = undefined;
  const template = layout.entrances[0]!;
  layout.entrances = [
    { ...template, imageUrl: '/unused.webp', thumbUrl: '/unused-thumb.webp', vector: { svgUrl: '/entrance.svg', logicalWidth: 32, logicalHeight: 32, viewBox: '0 0 32 32' } },
    { ...template, imageUrl: '/entrance.webp', thumbUrl: '/entrance-thumb.webp', vector: undefined },
  ];
  mapsV2.push(layout);
  expect(imageUrls(layout.gameMapId).sort()).toEqual([
    '/horizontal.svg', '/horizontal-route.svg', '/vertical.svg', '/vertical-route.svg',
    '/horizontal.webp', '/vertical.webp', '/floor1.webp',
    '/floor1.svg', '/floor1-route.svg', '/floor2.webp', '/entrance.svg', '/entrance.webp', '/entrance-thumb.webp',
  ].sort());
  layout.floorRegions = { sourceUrl: '/old-full.webp', imageWidth: 800, imageHeight: 800, regions: {
    floor1: { x: 0, y: 0, width: 800, height: 400 }, floor3: { x: 0, y: 400, width: 800, height: 400 },
  } };
  expect(imageUrls(layout.gameMapId)).toContain('/old-full.webp');
  layout.floorRegions = undefined;
  layout.presentation = { floors: layout.presentation.floors };
  expect(imageUrls(layout.gameMapId)).toContain('/old-full.webp');
});

it('enumerates both named routes and their fallback images without duplicating shared media', () => {
  const config = hydrateConfigV6(toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test'));
  const layout = config.layouts[0]!;
  const routes = [
    { routeId: 'north', name: '北线', routeSvgUrl: '/north.svg', rasterUrl: '/north.webp' },
    { routeId: 'south', name: '南线', routeSvgUrl: '/south.svg', rasterUrl: '/south.webp' },
  ];
  const view = {
    svgUrl: '/base.svg', rasterUrl: '/base.webp', routes,
    logicalWidth: 360, logicalHeight: 360, rasterWidth: 720, rasterHeight: 720, viewBox: '0 0 360 360',
  };
  layout.presentation = { full: { horizontal: view, vertical: view }, floors: { floor1: view } };
  layout.floorRegions = undefined;
  layout.floorImages = { full: { url: '/old.webp' } };
  layout.entrances = [];
  mapsV2.push(layout);
  expect(imageUrls(layout.gameMapId).sort()).toEqual([
    '/base.svg', '/base.webp', '/north.svg', '/north.webp', '/south.svg', '/south.webp',
  ].sort());
  view.routes = [routes[0]!];
  expect(imageUrls(layout.gameMapId).sort()).toEqual(['/base.svg', '/base.webp', '/north.svg', '/north.webp'].sort());
});
it('clears current and historical completion markers without clearing another map', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  mapsV2.splice(0, mapsV2.length, ...hydrateConfigV6(config).layouts);
  mapsV2Version.value = config.dataVersion;
  const id = config.gameMaps[0]!.id;
  const stored = new Map([
    [`idv_map_offline_v6_${id}_${config.dataVersion}`, 'true'],
    [`idv_map_offline_v4_${id}_${config.dataVersion}`, 'true'],
    ['idv_map_offline_v6_other_1', 'true'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key), removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; }, key: (index: number) => [...stored.keys()][index],
  });
  vi.stubGlobal('caches', { open: async () => ({ delete: async () => true }) });
  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(ref(id)))!;
    expect(state.phase.value).toBe('done');
    await state.clear();
    expect(state.phase.value).toBe('idle');
    expect([...stored.keys()]).toEqual(['idv_map_offline_v6_other_1']);
    expect(scope.run(() => useOfflineCache(ref(id)))!.phase.value).toBe('idle');
  } finally { scope.stop(); }
});
it('does not mark a mixed-version offline package complete when content changes during download', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  mapsV2.splice(0, mapsV2.length, ...hydrateConfigV6(config).layouts);
  mapsV2Version.value = config.dataVersion;
  const open = vi.fn();
  const setItem = vi.fn();
  vi.stubGlobal('caches', { open });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem });
  const fetch = vi.fn(async () => new Response(JSON.stringify({ ...config, dataVersion: config.dataVersion + 1 })));
  vi.stubGlobal('fetch', fetch);
  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(ref(config.gameMaps[0]!.id)))!;
    await state.warm();
    expect(state.phase.value).toBe('error');
    expect(state.error.value).toContain('刷新');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  } finally { scope.stop(); }
});
it('snapshots the target map during clear, ignores overlapping warm, and keeps other maps intact', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const hydrated = hydrateConfigV6(config);
  const firstId = config.gameMaps[0]!.id;
  const secondLayout = structuredClone(hydrated.layouts[0]!);
  secondLayout.id = 9999;
  secondLayout.gameMapId = 'second-map';
  mapsV2.splice(0, mapsV2.length, ...hydrated.layouts, secondLayout);
  mapsV2Version.value = config.dataVersion;

  const stored = new Map([
    [`idv_map_offline_v6_${firstId}_${config.dataVersion}`, 'true'],
    [`idv_map_offline_v6_second-map_${config.dataVersion}`, 'true'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, val: string) => stored.set(key, val),
    removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });

  let releaseOpen!: () => void;
  vi.stubGlobal('caches', {
    open: () => new Promise((resolve) => {
      releaseOpen = () => resolve({ delete: async () => true });
    }),
  });
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);

  const mapRef = ref(firstId);
  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(mapRef))!;
    expect(state.phase.value).toBe('done');
    const clearingPromise = state.clear();
    expect(state.phase.value).toBe('clearing');
    await state.warm();
    expect(fetchSpy).not.toHaveBeenCalled();

    mapRef.value = 'second-map';
    await Promise.resolve();
    expect(state.phase.value).toBe('done');

    mapRef.value = firstId;
    await Promise.resolve();
    expect(state.phase.value).toBe('clearing');

    releaseOpen();
    await clearingPromise;
    expect(stored.has(`idv_map_offline_v6_${firstId}_${config.dataVersion}`)).toBe(false);
    expect(stored.get(`idv_map_offline_v6_second-map_${config.dataVersion}`)).toBe('true');
    expect(state.phase.value).toBe('idle');
    mapRef.value = 'second-map';
    await Promise.resolve();
    expect(state.phase.value).toBe('done');
  } finally { scope.stop(); }
});

it('shares clearing mutex across component unmount/remount, matches exact map IDs, and invalidates markers on partial failure', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const hydrated = hydrateConfigV6(config);
  const firstLayout = structuredClone(hydrated.layouts[0]!);
  firstLayout.id = 9001;
  firstLayout.gameMapId = 'map';
  firstLayout.floorImages = { full: { url: 'https://test/unique-map-1.webp' }, floor1: { url: 'https://test/unique-map-2.webp' } };
  firstLayout.entrances = [];
  const prefixSibling = structuredClone(hydrated.layouts[0]!);
  prefixSibling.id = 9002;
  prefixSibling.gameMapId = 'map_other';
  mapsV2.splice(0, mapsV2.length, firstLayout, prefixSibling);
  mapsV2Version.value = config.dataVersion;

  const stored = new Map([
    [`idv_map_offline_v6_map_${config.dataVersion}`, 'true'],
    [`idv_map_offline_v4_map_${config.dataVersion}`, 'true'],
    [`idv_map_offline_v6_map_other_${config.dataVersion}`, 'true'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, val: string) => stored.set(key, val),
    removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });

  let releaseDelete!: () => void;
  let markDeleteStarted!: () => void;
  const deleteStarted = new Promise<void>((resolve) => { markDeleteStarted = resolve; });
  let pauseOnSecondDelete = true;
  const deletedUrls: string[] = [];
  vi.stubGlobal('caches', {
    open: async () => ({
      delete: (url: string) => {
        if (pauseOnSecondDelete && url.endsWith('unique-map-2.webp')) {
          return new Promise<boolean>((_resolve, reject) => {
            markDeleteStarted();
            releaseDelete = () => reject(new Error('disk error'));
          });
        }
        deletedUrls.push(url);
        return Promise.resolve(true);
      },
    }),
  });
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);

  const scope1 = effectScope();
  const state1 = scope1.run(() => useOfflineCache(ref('map')))!;
  expect(state1.phase.value).toBe('done');
  const clearingPromise = state1.clear();
  scope1.stop();

  const scope2 = effectScope();
  try {
    const state2 = scope2.run(() => useOfflineCache(ref('map')))!;
    expect(state2.phase.value).toBe('clearing');
    await state2.warm();
    expect(fetchSpy).not.toHaveBeenCalled();

    await deleteStarted;
    expect(deletedUrls).toEqual(['https://test/unique-map-1.webp']);
    releaseDelete();
    await clearingPromise;
    expect(stored.has(`idv_map_offline_v6_map_${config.dataVersion}`)).toBe(false);
    expect(stored.has(`idv_map_offline_v4_map_${config.dataVersion}`)).toBe(false);
    expect(stored.get(`idv_map_offline_v6_map_other_${config.dataVersion}`)).toBe('true');
    expect(state2.phase.value).toBe('error');
    expect(state2.failedAction.value).toBe('clear');

    // Fresh instance after reload will not falsely report 'done' because markers were invalidated.
    const scope3 = effectScope();
    try {
      const state3 = scope3.run(() => useOfflineCache(ref('map')))!;
      expect(state3.phase.value).toBe('error');
      expect(state3.failedAction.value).toBe('clear');

      pauseOnSecondDelete = false;
      await state3.clear();
      expect(state3.phase.value).toBe('idle');
      expect(deletedUrls).toContain('https://test/unique-map-2.webp');
    } finally { scope3.stop(); }
  } finally { scope2.stop(); }
});

it('aborts cache deletion when removing localStorage markers fails and preserves images', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const hydrated = hydrateConfigV6(config);
  const id = config.gameMaps[0]!.id;
  mapsV2.splice(0, mapsV2.length, ...hydrated.layouts);
  mapsV2Version.value = config.dataVersion;

  const marker = `idv_map_offline_v6_${id}_${config.dataVersion}`;
  const stored = new Map([[marker, 'true']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: () => { throw new Error('storage blocked'); },
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });
  const openSpy = vi.fn();
  vi.stubGlobal('caches', { open: openSpy });

  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(ref(id)))!;
    expect(state.phase.value).toBe('done');
    await state.clear();
    expect(openSpy).not.toHaveBeenCalled();
    expect(state.phase.value).toBe('error');
    expect(state.failedAction.value).toBe('clear');
    expect(stored.get(marker)).toBe('true');
  } finally { scope.stop(); }
});

it('syncs to the new version instead of staying done if mapsV2Version changes during warm', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const hydrated = hydrateConfigV6(config);
  const id = config.gameMaps[0]!.id;
  const layout = structuredClone(hydrated.layouts[0]!);
  layout.floorImages = { full: { url: 'https://test/img1.webp' } };
  layout.entrances = [];
  mapsV2.splice(0, mapsV2.length, layout);
  mapsV2Version.value = 1;

  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, val: string) => stored.set(key, val),
    removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });
  vi.stubGlobal('caches', {
    open: async () => ({ put: async () => undefined }),
  });

  let releaseImage!: () => void;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('maps-v6.json')) {
      return new Response(JSON.stringify({ ...config, dataVersion: 1 }));
    }
    return new Promise<Response>((resolve) => {
      releaseImage = () => resolve(new Response('ok'));
    });
  }));

  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(ref(id)))!;
    const warmPromise = state.warm();
    await vi.waitFor(() => expect(releaseImage).toBeTypeOf('function'));
    mapsV2Version.value = 2;
    releaseImage();
    await warmPromise;
    expect(stored.get(`idv_map_offline_v6_${id}_1`)).toBe('true');
    expect(stored.has(`idv_map_offline_v6_${id}_2`)).toBe(false);
    expect(state.phase.value).toBe('idle');
  } finally { scope.stop(); }
});

it('syncs to the new version instead of keeping a stale error when config fetch fails after a version switch', async () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const hydrated = hydrateConfigV6(config);
  const id = config.gameMaps[0]!.id;
  mapsV2.splice(0, mapsV2.length, ...hydrated.layouts);
  mapsV2Version.value = 1;

  const stored = new Map([[`idv_map_offline_v6_${id}_2`, 'true']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, val: string) => stored.set(key, val),
    removeItem: (key: string) => stored.delete(key),
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
  });
  vi.stubGlobal('caches', {
    open: async () => ({ put: async () => undefined }),
  });

  let releaseConfig!: (resp: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
    releaseConfig = resolve;
  })));

  const scope = effectScope();
  try {
    const state = scope.run(() => useOfflineCache(ref(id)))!;
    const warmPromise = state.warm();
    await vi.waitFor(() => expect(releaseConfig).toBeTypeOf('function'));

    mapsV2Version.value = 2;
    releaseConfig(new Response('server error', { status: 500 }));
    await warmPromise;

    expect(state.phase.value).toBe('done');
    expect(state.error.value).toBe('');
    expect(state.failedAction.value).toBeNull();
  } finally { scope.stop(); }
});

it('底图目录封面与仅竖屏详情使用不同对象时两者都可离线', () => {
  const config = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), 'https://test');
  const layout = structuredClone(config.layouts[0]!);
  layout.baseOnly = true;
  layout.entrances = [];
  layout.presentation = { full: { vertical: {
    viewBox: '0 0 100 200', logicalWidth: 100, logicalHeight: 200, rasterWidth: 100, rasterHeight: 200,
    svgUrl: 'https://test/vertical.svg', rasterUrl: 'https://test/vertical.webp',
  } } };
  mapsV2.splice(0, mapsV2.length, layout);
  expect(imageUrls(layout.gameMapId)).toEqual(expect.arrayContaining([
    layout.floorImages.full!.url, 'https://test/vertical.svg', 'https://test/vertical.webp',
  ]));
});
