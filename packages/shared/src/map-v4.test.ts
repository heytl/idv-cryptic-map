import { layoutPublicationIssues } from "./map-v4";
import { describe, expect, it } from 'vitest';
import { fixtureV4 } from '../test/fixtures';
import { migrateV3ToV4, normalizeMapConfigV4, validateMapConfigV4, toPublicMapConfigV6, isPublicMapConfigV6, projectLegacyConfig, hydrateConfigV6, availableFloors, resolveFloorSource, entranceFilterFor, entranceAvailabilityIssues } from './map-v4';
import { formatBeijingDateDot } from './date';
import { availableRoutes, isPublicMapConfigV4, isPublicMapConfigV5, resolvePublicMediaUrls } from './map-client';
import { isContentAssetKey, isContentAssetForRole, CONTENT_IMAGE_URL_PATTERN } from './media-paths.mjs';
import { toPublicMapConfigV5, type MapConfigV3 } from './map-v3';
import { assetKeysV4, definitionReferences, resolveViewportOrientation, type VectorViewRef } from './dynamic';
import snapshot from '../../../apps/web/src/data/maps-v3.snapshot.json';
describe('dynamic map boundary', () => {
  it('preserves legacy numeric IDs and entrance instance IDs without applying route-ID constraints', () => {
    const legacy=structuredClone(snapshot) as MapConfigV3;
    legacy.layouts[0].id=0;
    legacy.layouts[0].entrances[0].id='historical:entry/one';
    const c=migrateV3ToV4(legacy);
    expect(validateMapConfigV4(c).valid).toBe(true);
    expect(c.layouts[0].entrances[0].id).toBe('historical:entry/one');
    expect(isPublicMapConfigV6(toPublicMapConfigV6(c,'https://media.test'))).toBe(true);
  });
  it('migrates without changing the source, identities, media or legacy public content', () => {
    const original = structuredClone(snapshot), c = migrateV3ToV4(original as MapConfigV3);
    expect(original).toEqual(snapshot);
    expect(c.layouts.map(l => l.id)).toEqual(snapshot.layouts.map(l => l.id));
    expect(c.layouts.map(l => l.floorImages)).toEqual(snapshot.layouts.map(l => l.floorImages));
    expect(c.layouts.every(l => l.modeLocked)).toBe(true);
    expect(validateMapConfigV4(c)).toEqual({ valid: true, errors: [] });
    const normalized = normalizeMapConfigV4(c);
    expect(normalized.layouts).toEqual(c.layouts);
    expect(normalized.difficulties.map(mode=>mode.officialCode)).toEqual(['3','4']);
    const legacy = projectLegacyConfig(c, 'https://media.test', 5);
    expect(isPublicMapConfigV5(legacy)).toBe(true);
    expect(legacy.layouts).toEqual(toPublicMapConfigV5(snapshot as MapConfigV3, 'https://media.test').layouts);
    expect(isPublicMapConfigV4(projectLegacyConfig(c, 'https://media.test', 4))).toBe(true);
  });
  it('底图目录只向协商过的客户端公开，普通攻略仍须匹配入口', () => {
    const config = fixtureV4(), source = config.layouts[0]!;
    const layout = { ...source, id: 910001, baseOnly: true as const, entrances: [], published: true };
    config.layouts.push(layout);
    const url = 'https://media.test';
    const enhanced = toPublicMapConfigV6(config, url, url, true);
    expect(isPublicMapConfigV6(enhanced, true)).toBe(true);
    expect(isPublicMapConfigV6(enhanced)).toBe(false);
    expect(enhanced.layouts.find(l => l.id === layout.id)?.entrances).toEqual([]);
    for (const legacy of [toPublicMapConfigV6(config, url), projectLegacyConfig(config, url, 5), projectLegacyConfig(config, url, 4)])
      expect(legacy.layouts.some(l => l.id === layout.id)).toBe(false);
    expect(layoutPublicationIssues({ ...layout, baseOnly: undefined }, config.gameMaps.find(m => m.id === layout.gameMapId))).not.toEqual([]);
  });
  it('supports arbitrary difficulties, four basement floors, custom entries and partial sources', () => {
    const c = fixtureV4();
    c.difficulties.push({ id: 'abyss', name: '深渊', sort: 30 });
    c.entranceTypes.push({ id: 'shaft', name: '竖井', sort: 40 });
    const m = c.gameMaps[0];
    m.difficulties.push({
      difficultyId: 'abyss', sort: 30, visible: true, floors: [1, 2, 3, 4].map(i => ({ id: `b${i}`, name: `负${i}楼`, sort: i, visible: true })), entranceRules: { allowed: ['shaft'], enabled: ['shaft'] }, entranceFilters: { shaft: { filterLabel: '入口颜色', filterOptions: [{ id: 'blue', name: '蓝色', sort: 10 }] } }
    });
    const l = structuredClone(c.layouts[0]);
    Object.assign(l, {
      id: 9000, mode: 'abyss', modeLocked: false, published: true, floorImages: { full: l.floorImages.full }, entrances: [{ id: 'entry-shaft', type: 'shaft', filterValue: 'blue', image: l.entrances[0].image }]
    });
    l.floorRegions = {
      sourceKey: l.floorImages.full!.key, imageWidth: 100, imageHeight: 100, regions: { b2: { x: 0, y: 0, width: 50, height: 50 } }
    };
    c.layouts.push(l);
    expect(validateMapConfigV4(c).valid).toBe(true);
    const raw = toPublicMapConfigV6(c, '/r2');
    const resolved = resolvePublicMediaUrls(raw, 'https://map.test/maps-v6.json');
    expect(isPublicMapConfigV6(resolved)).toBe(true);
    const client = hydrateConfigV6(resolved as typeof raw), item = client.layouts.find(i => i.id === 9000)!;
    expect(availableFloors(item)).toEqual(['full', 'b2']);
    expect(resolveFloorSource(item, 'b2')?.url).toBe(item.floorImages.full!.url);
    expect(item.entrances[0].filterLabel).toBe('蓝色');
    expect(projectLegacyConfig(c, 'https://media.test', 5).layouts.some(i => i.id === 9000)).toBe(false);
  });
  it('projects current classification values and honors V4 entrance restrictions', () => {
    const c = fixtureV4(), l = c.layouts.find(l => l.mode === 'nightmare' && l.published)!;
    l.entrances.find(e => e.type === 'front')!.filterValue = 'triple';
    const old = projectLegacyConfig(c, 'https://media.test', 5).layouts.find(i => i.id === l.id)!;
    expect(old.entrances.find(e => e.type === 'front')).toMatchObject({ direction: 'south', passage: 'triple' });
    delete l.entrances.find(e => e.type === 'front')!.filterValue;
    expect(projectLegacyConfig(c, 'https://media.test', 5).layouts.find(i => i.id === l.id)!.entrances.find(e => e.type === 'front')!.passage).toBeUndefined();
    c.gameMaps[0].difficulties.find(d => d.difficultyId === 'hard')!.floors.push({ id: 'b4', name: '负四楼', sort: 100, visible: true });
    const hard = c.layouts.find(l => l.mode === 'hard' && l.published)!;
    expect(projectLegacyConfig(c, 'https://media.test', 5).layouts.some(i => i.id === hard.id)).toBe(true);
    hard.floorImages.b4 = hard.floorImages.full;
    expect(projectLegacyConfig(c, 'https://media.test', 5).layouts.some(i => i.id === hard.id)).toBe(false);
  });
  it('rejects dangling floor references, mismatched regions and unsafe media keys', () => {
    const c = fixtureV4();
    c.layouts[0].floorImages.unknown = c.layouts[0].floorImages.full;
    expect(validateMapConfigV4(c).valid).toBe(false);
    expect(isContentAssetKey(`maps/layout/floor/${'a'.repeat(64)}.webp`)).toBe(true);
    expect(isContentAssetForRole('maps/entrance/test.webp','floor')).toBe(false);
    expect(CONTENT_IMAGE_URL_PATTERN.test(`https://media.test/maps/layout/floor/${'a'.repeat(64)}.webp`)).toBe(true);
    for (const key of ['maps/layout/floor/short.webp', 'maps/layout/floor/../x.webp', 'maps/private/x.webp', 'maps/full/%2e%2e.webp'])
      expect(isContentAssetKey(key)).toBe(false);
    const raw = toPublicMapConfigV6(fixtureV4(), 'https://media.test');
    raw.layouts[0].entrances[0].filterValue = 'unknown';
    expect(isPublicMapConfigV6(raw)).toBe(false);
  });
  it('does not expose unused dictionaries or accept source-less draft regions', () => {
    const c=fixtureV4();c.difficulties.push({id:'future',name:'未公开',sort:100});
    expect(toPublicMapConfigV6(c,'https://media.test').dictionaries.modes.some(d=>d.id==='future')).toBe(false);
    const l=c.layouts[0];l.published=false;delete l.floorImages.full;
    l.floorRegions={sourceKey:undefined as any,imageWidth:100,imageHeight:100,regions:{floor1:{x:0,y:0,width:50,height:50}}};
    expect(validateMapConfigV4(c).valid).toBe(false);
  });
  it('accepts unused deletion records but removes them from public classification choices', () => {
    const c = fixtureV4(), deletedAt = '2026-11-05T12:00:00.000Z';
    c.difficulties.push({ id: 'unused', name: '未使用难度', sort: 100, archived: true, deletedAt });
    c.entranceTypes.push({ id: 'unused', name: '未使用入口', sort: 100, deletedAt });
    c.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.push({ id: 'unused', name: '未使用分类', sort: 100, deletedAt });
    c.gameMaps[0].difficulties[0].floors.push({ id: 'unused', name: '未使用楼层', sort: 100, visible: false, deletedAt });
    expect(validateMapConfigV4(c)).toEqual({ valid: true, errors: [] });
    const publicConfig = toPublicMapConfigV6(c, 'https://media.test');
    expect(isPublicMapConfigV6(publicConfig)).toBe(true);
    expect(JSON.stringify(publicConfig)).not.toContain('unused');
  });
  it('blocks deletion of referenced definitions, including drafts, retired instances and cropped floors', () => {
    const deletedAt = '2026-11-05T12:00:00.000Z';
    const mode = fixtureV4();
    mode.difficulties[0].deletedAt = deletedAt;
    expect(validateMapConfigV4(mode).errors.join()).toContain('难度');
    const entry = fixtureV4();
    entry.entranceTypes[0].deletedAt = deletedAt;
    expect(validateMapConfigV4(entry).errors.join()).toContain('入口');
    const option = fixtureV4(), l = option.layouts[0], e = l.entrances[0];
    const def = entranceFilterFor(option.gameMaps.find(m => m.id === l.gameMapId), l.mode, e.type)!;
    e.filterValue = def.filterOptions[0].id;
    e.deletedAt = deletedAt;
    l.deletedAt = deletedAt;
    def.filterOptions[0].deletedAt = deletedAt;
    expect(validateMapConfigV4(option).errors.join()).toContain('分类');
    for (const source of ['image', 'region']) {
      const c = fixtureV4(), l = c.layouts[0];
      const d = c.gameMaps.find(m => m.id === l.gameMapId)!.difficulties.find(d => d.difficultyId === l.mode)!;
      d.floors.push({ id: 'cropped', name: '自定义楼层', sort: 100, visible: false, deletedAt });
      l.published = false;
      if (source === 'image') l.floorImages.cropped = { key: `maps/layout/floor/${'a'.repeat(64)}.webp` };
      else l.floorRegions = { sourceKey: l.floorImages.full!.key, imageWidth: 100, imageHeight: 100, regions: { cropped: { x: 0, y: 0, width: 50, height: 50 } } };
      expect(validateMapConfigV4(c).errors.join()).toContain('图片或区域引用');
    }
  });
  it('formats Beijing dot dates and reports human-readable entrance availability issues', () => {
    expect(formatBeijingDateDot('2026-11-29T18:30:00.000Z')).toBe('2026.11.30');
    expect(formatBeijingDateDot('2026-11-29')).toBe('2026.11.29');
    expect(formatBeijingDateDot('')).toBe('');
    expect(formatBeijingDateDot(null)).toBe('');
    expect(formatBeijingDateDot('not-a-date')).toBe('');

    const before = fixtureV4();
    before.gameMaps[0].difficulties[0].entranceRules.enabled = [];
    const next = structuredClone(before);
    next.gameMaps[0].difficulties[0].entranceRules.enabled = ['side'];
    for (const l of next.layouts) {
      if (l.gameMapId === next.gameMaps[0].id && l.mode === next.gameMaps[0].difficulties[0].difficultyId) {
        l.published = false;
      }
    }
    const issues = entranceAvailabilityIssues(next, before);
    expect(issues.length).toBeGreaterThan(0);
    const diffName = next.difficulties.find(d => d.id === next.gameMaps[0].difficulties[0].difficultyId)?.name ?? '';
    expect(issues[0]).toContain(diffName);
    expect(issues[0]).toContain('侧门');
    expect(issues[0]).toContain('请先补充完整布局或关闭开放');
  });
});

describe('矢量地图协议', () => {
  const key = (role: string, extension: 'svg' | 'webp' = 'svg') => 'maps/' + role + '/' + 'a'.repeat(64) + '.' + extension;
  const geometry = { viewBox: '-1 0 600 400', logicalWidth: 600, logicalHeight: 400 };
  const view = (role: string): VectorViewRef => ({
    ...geometry, svgKey: key(role), rasterKey: key(role, 'webp'), routeSvgKey: key('layout/route'), rasterWidth: 300, rasterHeight: 200,
  });
  const sample = () => {
    const config = fixtureV4();
    const layout = config.layouts.find(l => l.mode === 'hard' && l.published)!;
    const map = config.gameMaps.find(m => m.id === layout.gameMapId)!;
    const difficulty = map.difficulties.find(d => d.difficultyId === layout.mode)!;
    difficulty.floors.push({ id: 'vector-floor', name: '额外楼层', sort: 100, visible: true });
    layout.presentation = { full: { horizontal: view('layout/full'), vertical: view('layout/full-vertical') }, floors: { 'vector-floor': view('layout/floor') } };
    const entrance = layout.entrances.find(e => e.type === 'side')!;
    entrance.vector = { ...geometry, svgKey: key('entrance') };
    return { config, layout, difficulty, entrance };
  };

  it('验证、投影和收集矢量视图，同时保持旧协议输出一致', () => {
    const { config, layout, difficulty, entrance } = sample();
    expect(validateMapConfigV4(config).valid).toBe(true);
    expect(assetKeysV4(config)).toEqual(expect.arrayContaining([
      key('layout/full'), key('layout/full', 'webp'), key('layout/full-vertical'), key('layout/full-vertical', 'webp'),
      key('layout/floor'), key('layout/floor', 'webp'), key('layout/route'), key('entrance'),
    ]));
    expect(definitionReferences(config).floors.get(layout.gameMapId + '/' + layout.mode + '/vector-floor')).toBe(1);
    const projected = resolvePublicMediaUrls(toPublicMapConfigV6(config, '/r2'), 'https://map.test/maps-v6.json');
    expect(isPublicMapConfigV6(projected)).toBe(true);
    if (!isPublicMapConfigV6(projected)) throw new Error('Invalid projection');
    const wire = hydrateConfigV6(projected).layouts.find(l => l.id === layout.id)!;
    expect(wire.entrances.find(e => e.id === entrance.id)?.vector?.svgUrl).toBe('https://map.test/r2/' + key('entrance'));
    expect(availableFloors(wire).at(-1)).toBe('vector-floor');
    expect(availableFloors({ floorImages: {}, presentation: { full: wire.presentation!.full } })).toEqual(['full']);
    expect(resolveFloorSource(wire, 'full', { orientation: 'vertical' })).toEqual({
      url: 'https://map.test/r2/' + key('layout/full-vertical'), rasterUrl: 'https://map.test/r2/' + key('layout/full-vertical', 'webp'),
      overlayUrl: 'https://map.test/r2/' + key('layout/route'), orientation: 'vertical', isSvg: true, hasRoute: true,
      imageWidth: 600, imageHeight: 400, viewBox: geometry.viewBox,
    });
    expect(resolveFloorSource(wire, 'vector-floor', { preferRaster: true })).toMatchObject({
      url: 'https://map.test/r2/' + key('layout/floor', 'webp'), imageWidth: 300, imageHeight: 200, isSvg: false, hasRoute: true,
    });
    delete wire.presentation!.full!.vertical;
    expect(resolveFloorSource(wire, 'full', { orientation: 'vertical', preferRaster: true })).toMatchObject({
      url: 'https://map.test/r2/' + key('layout/full', 'webp'), orientation: 'horizontal', isSvg: false,
    });
    for (const protocol of [4, 5] as const) {
      expect(projectLegacyConfig(config, 'https://media.test', protocol))
        .toEqual(projectLegacyConfig(fixtureV4(), 'https://media.test', protocol));
    }
    difficulty.floors.at(-1)!.visible = false;
    expect(toPublicMapConfigV6(config, 'https://media.test').layouts.find(l => l.id === layout.id)?.presentation?.floors).toBeUndefined();
    difficulty.floors.at(-1)!.deletedAt = '2026-11-05T12:00:00.000Z';
    expect(validateMapConfigV4(config).valid).toBe(false);
  });

  it('按视图选择、撤回和恢复两条命名路线，保留相同布局与底图', () => {
    const { config, layout } = sample();
    const horizontal = layout.presentation!.full!.horizontal!;
    delete horizontal.routeSvgKey;
    const base = 'https://media.test/';
    const project = () => toPublicMapConfigV6(config, base).layouts.find(item => item.id === layout.id)!;
    const legacy = projectLegacyConfig(config, base, 5);
    expect(availableRoutes(project(), 'full')).toEqual([]);
    const routes = ['b', 'c'].map(routeId => ({
      routeId, name: '路线 ' + routeId, routeSvgKey: key('layout/route').replace('a'.repeat(64), routeId.repeat(64)),
      rasterKey: key('layout/full', 'webp').replace('a'.repeat(64), routeId.repeat(64)),
    }));
    horizontal.routes = routes;
    expect(normalizeMapConfigV4(config)).toEqual(config);
    expect(projectLegacyConfig(config, base, 5)).toEqual(legacy);
    const wire = project();
    expect(isPublicMapConfigV6(toPublicMapConfigV6(config, base))).toBe(true);
    expect(availableRoutes(wire, 'full')).toEqual(routes.map(({ routeId, name }) => ({ routeId, name })));
    expect(availableRoutes(wire, 'full', 'vertical')).toEqual([{ routeId: 'legacy', name: '默认路线' }]);
    expect(resolveFloorSource(wire, 'full')?.overlayUrl).toBe(base + routes[0].routeSvgKey);
    for (const { routeId, routeSvgKey, rasterKey } of routes) {
      expect(resolveFloorSource(wire, 'full', { routeId })).toMatchObject({ url: base + horizontal.svgKey, overlayUrl: base + routeSvgKey });
      expect(resolveFloorSource(wire, 'full', { routeId, preferRaster: true })?.url).toBe(base + rasterKey);
    }
    expect(resolveFloorSource(wire, 'full', { routeId: null, preferRaster: true })).toMatchObject({ hasRoute: false, url: base + horizontal.rasterKey });
    expect(resolveFloorSource(wire, 'full', { orientation: 'vertical', routeId: 'c', preferRaster: true })).toMatchObject({ hasRoute: false, isSvg: true, rasterUrl: undefined });
    const removed = horizontal.routes[1];
    removed.deletedAt = '2026-12-09T00:00:00Z';
    expect(availableRoutes(project(), 'full').map(r => r.routeId)).toEqual(['b']);
    expect(assetKeysV4(config)).toEqual(expect.arrayContaining([removed.rasterKey, removed.routeSvgKey]));
    delete removed.deletedAt;
    expect(project()).toEqual(wire);
  });

  it('拒绝重复标识、跨视图名称冲突、错误资源及公开撤回记录', () => {
    const { config, layout } = sample();
    const horizontal = layout.presentation!.full!.horizontal!;
    const route = { routeId: 'north', name: '北线', routeSvgKey: key('layout/route'), rasterKey: key('layout/full', 'webp') };
    for (const invalid of [{ routeId: 'legacy' }, { routeId: '../' }, { name: ' ' }, { rasterKey: key('layout/floor', 'webp') }, { deletedAt: 'bad' }]) {
      horizontal.routes = [{ ...route, ...invalid }];
      expect(validateMapConfigV4(config).valid).toBe(false);
    }
    horizontal.routes = [route, route];
    expect(validateMapConfigV4(config).valid).toBe(false);
    horizontal.routes = [route];
    layout.presentation!.full!.vertical!.routes = [{ ...route, name: '南线', rasterKey: key('layout/full-vertical', 'webp') }];
    expect(validateMapConfigV4(config).valid).toBe(false);
    delete layout.presentation!.full!.vertical!.routes;
    const publicConfig = toPublicMapConfigV6(config, 'https://media.test');
    Object.assign(publicConfig.layouts.find(l => l.id === layout.id)!.presentation!.full!.horizontal!.routes![0], { deletedAt: null });
    expect(isPublicMapConfigV6(publicConfig)).toBe(false);
  });

  it('拒绝放错槽位、伪装格式、无效尺寸和未知楼层', () => {
    const { config, layout, entrance } = sample();
    const horizontal = layout.presentation!.full!.horizontal!;
    for (const invalid of [
      { svgKey: key('layout/full-vertical') }, { svgKey: key('layout/full', 'webp') },
      { rasterKey: key('layout/full') }, { routeSvgKey: key('layout/full') },
      { viewBox: '0 0 600 0' }, { viewBox: '0 0 600 1e999' }, { viewBox: '0 0 600 400 0' },
      { logicalHeight: Infinity }, { rasterWidth: 1.2 }, { rasterHeight: 2 ** 53 },
    ]) {
      layout.presentation!.full!.horizontal = { ...horizontal, ...invalid };
      expect(validateMapConfigV4(config).valid).toBe(false);
    }
    layout.presentation!.full!.horizontal = horizontal;
    layout.presentation!.floors!.full = view('layout/floor');
    expect(validateMapConfigV4(config).valid).toBe(false);
    delete layout.presentation!.floors!.full;
    const publicConfig = () => toPublicMapConfigV6(config, 'https://map.test');
    const wire = publicConfig();
    const publicLayout = wire.layouts.find(l => l.id === layout.id)!;
    publicLayout.presentation!.full!.horizontal!.routeSvgUrl = 'https://map.test/' + key('entrance');
    expect(isPublicMapConfigV6(wire)).toBe(false);
    publicLayout.presentation!.full!.horizontal!.routeSvgUrl = 'https://map.test/' + key('layout/route');
    publicLayout.entrances.find(e => e.id === entrance.id)!.thumbUrl = 'https://map.test/' + key('entrance');
    expect(isPublicMapConfigV6(wire)).toBe(false);
    layout.floorImages.full = { key: horizontal.svgKey };
    expect(validateMapConfigV4(config).valid).toBe(false);
  });

  it('只为规范目录开放 SVG 和新角色 WebP，并按迟滞切换方向', () => {
    for (const role of ['layout/full', 'layout/full-vertical', 'layout/floor', 'layout/route', 'entrance', 'entrance-thumb'])
      for (const extension of ['svg', 'webp'] as const) {
        expect(isContentAssetKey(key(role, extension))).toBe(true);
        expect(CONTENT_IMAGE_URL_PATTERN.test('https://map.test/r2/' + key(role, extension))).toBe(true);
      }
    expect(isContentAssetKey('maps/layout/full/past.webp')).toBe(true);
    expect(isContentAssetKey('maps/layout/full/past.svg')).toBe(false);
    expect(isContentAssetKey(key('full'))).toBe(false);
    expect(resolveViewportOrientation(105, 100, 'vertical')).toBe('horizontal');
    expect(resolveViewportOrientation(100, 105, 'horizontal')).toBe('vertical');
    expect(resolveViewportOrientation(104, 100, 'vertical')).toBe('vertical');
    expect(resolveViewportOrientation(100, 104)).toBe('vertical');
    expect(resolveViewportOrientation(100, 100)).toBe('horizontal');
    expect(resolveViewportOrientation(0, Infinity, 'vertical')).toBe('vertical');
    expect(resolveViewportOrientation(NaN, 1)).toBe('horizontal');
  });
});
