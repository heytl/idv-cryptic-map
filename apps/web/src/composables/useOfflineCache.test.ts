import { afterEach, expect, it, vi } from 'vitest';
import { ref, effectScope } from 'vue';
import { mapsV2, mapsV2Version } from '../data/maps-v2';
import { useOfflineCache, resetOfflineCacheState } from './useOfflineCache';
import { toPublicMapConfigV6, migrateV3ToV4, hydrateConfigV6, type MapConfigV3 } from '@idv-map/shared';
import snapshot from '../data/maps-v3.snapshot.json';
afterEach(() => { resetOfflineCacheState(); vi.unstubAllGlobals(); mapsV2.splice(0); });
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
