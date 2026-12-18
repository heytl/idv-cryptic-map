import { exportContent, preserveIdentities } from '../../server/src/content';
import type { AssetStorage, ContentRepository } from '../../server/src/ports';
import { describe, expect, it } from 'vitest';
import { fixtureV4 } from '../test/fixtures';
import { assetKeysV4, isPublicMapConfigV6, normalizeMapConfigV4, projectLegacyConfig,
  resolveFloorSource, toPublicMapConfigV6, validateMapConfigV4, type VectorViewRef } from './map-v4';
import { layeredDirectionInputSha256, verifyLayeredSourceInputs, type LayeredDirectionV1 } from './layered-source';

const root = 'https://media.test';
const hash = (c: string) => c.repeat(64);
function view(role: string, c: string, width = 10): VectorViewRef {
  const path = 'maps/layout/' + role + '/' + hash(c);
  return { viewBox: `0 0 ${width} 10`, logicalWidth: width, logicalHeight: 10,
    rasterWidth: width, rasterHeight: 10, svgKey: path + '.svg', rasterKey: path + '.webp' };
}
const directions = ['horizontal', 'vertical'] as const;

async function sample() {
  const config = fixtureV4(), layout = config.layouts[0]!;
  const difficulty = config.gameMaps.find(m => m.id === layout.gameMapId)!.difficulties.find(d => d.difficultyId === layout.mode)!;
  const floors = ['b1', 'b2', 'b3', 'b4'];
  difficulty.floors.push(...floors.map((id, i) => ({ id, name: id, visible: true, sort: 10 + i })));
  const full = view('full', 'a', 220);
  layout.presentation = { floors: Object.fromEntries(floors.map((id, i) => [id, view('floor', String(i + 1))])), full: { horizontal: full } };
  layout.floorImages = { full: { key: full.rasterKey } };
  delete layout.floorRegions;
  const rule = (mode: 'auto' | 'manual'): LayeredDirectionV1 => ({
    mode, gap: 60, margin: { top: 0, right: 0, bottom: 0, left: 0 }, inputSha256: hash('0'),
    output: mode === 'auto' ? { svgSha256: hash('a'), rasterSha256: hash('a') } : null,
  });
  const source = layout.layeredSource = {
    version: 1, origin: { layoutId: 'official-001', revision: 'r1', sha256: hash('f') },
    floors: floors.map((floorId, i) => ({ floorId, sourceId: '-' + (i + 1), svgSha256: hash(String(i + 1)) })),
    generatorVersion: '1', directions: { horizontal: rule('auto'), vertical: rule('manual') },
  };
  for (const dir of directions) source.directions[dir].inputSha256 = await layeredDirectionInputSha256(layout, dir);
  return { config, layout, full, source };
}

describe('内部楼层源契约', () => {
  it('跨公开协议投影、当前与撤回媒体闭包均与原布局一致，历史 B4 和方向回退可读', async () => {
    const { config, layout, full } = await sample();
    full.routes = ['b', 'c'].map(c => ({ routeId: c, name: c, routeSvgKey: 'maps/layout/route/' + hash(c) + '.svg',
      rasterKey: view('full', c).rasterKey, ...(c === 'c' ? { deletedAt: '2026-01-01T00:00:00Z' } : {}) }));
    const old = structuredClone(config);
    delete old.layouts[0]!.layeredSource;
    expect(normalizeMapConfigV4(old)).toEqual(old);
    expect(normalizeMapConfigV4(JSON.parse(JSON.stringify(config)))).toEqual(config);
    expect(await verifyLayeredSourceInputs(layout)).toEqual([]);
    expect(assetKeysV4(config)).toEqual(assetKeysV4(old));
    for (const r of full.routes) expect(assetKeysV4(config)).toEqual(expect.arrayContaining([r.rasterKey, r.routeSvgKey]));
    for (const protocol of [4, 5] as const)
      expect(projectLegacyConfig(config, root, protocol)).toEqual(projectLegacyConfig(old, root, protocol));
    for (const base of [false, true]) {
      const pub = toPublicMapConfigV6(config, root, root, base);
      expect(pub).toEqual(toPublicMapConfigV6(old, root, root, base));
      const target = pub.layouts.find(l => l.id === layout.id)!;
      expect(target.presentation?.floors?.b4?.svgUrl).toContain(hash('4'));
      expect(resolveFloorSource(target, 'full', { orientation: 'vertical' })?.orientation).toBe('horizontal');
      expect(target.presentation?.full?.horizontal?.routes?.map(r => r.routeId)).toEqual(['b']);
      Object.assign(target, { layeredSource: layout.layeredSource });
      expect(isPublicMapConfigV6(pub, base)).toBe(false);
    }
  });

  it('区分错绑、换层待重建与人工复核，完整还原旧视图后恢复旧锁', async () => {
    const { config, layout, source } = await sample();
    const saved = structuredClone(layout);
    const views = layout.presentation!.floors!;
    views.b2 = view('floor', '5');
    expect(validateMapConfigV4(config).valid).toBe(false);
    await expect(layeredDirectionInputSha256(layout, 'horizontal')).rejects.toThrow('来源');
    source.floors[1]!.svgSha256 = hash('5');
    expect(await verifyLayeredSourceInputs(layout)).toEqual(directions);
    const originalOther = [views.b1, views.b3, views.b4];
    Object.assign(layout, saved);
    expect([layout.presentation!.floors!.b1, layout.presentation!.floors!.b3, layout.presentation!.floors!.b4]).toEqual(originalOther);
    expect(await verifyLayeredSourceInputs(layout)).toEqual([]);
    layout.layeredSource!.floors.reverse();
    expect(await verifyLayeredSourceInputs(layout)).toEqual(directions);
  });

  it('拒绝丢层、未核准字段、重复映射、错输出和错误的自动画布', async () => {
    const { config, layout, source, full } = await sample();
    const errors = () => expect(validateMapConfigV4(config).valid).toBe(false);
    const b4 = source.floors.pop()!;
    errors(); source.floors.push(b4);
    Object.assign(source, { svg: '<svg/>' }); errors(); Reflect.deleteProperty(source, 'svg');
    b4.sourceId = '-1'; errors(); b4.sourceId = '-4';
    source.directions.vertical.mode = 'auto'; errors(); source.directions.vertical.mode = 'manual';
    source.directions.horizontal.output!.svgSha256 = hash('e'); errors();
    source.directions.horizontal.output!.svgSha256 = hash('a');
    full.logicalHeight++; errors(); full.logicalHeight--;
    layout.floorImages.full = { key: view('full', '6').rasterKey }; errors();
  });

  it('内容导出和恢复身份合并保留分层源，可读回基线快照且保留新增身份', async () => {
    const { config, layout } = await sample();
    const baseline = structuredClone(config);
    delete baseline.layouts[0]!.layeredSource;
    const repo: ContentRepository = { read: async () => structuredClone(config), save: async () => {},
      backup: async () => {}, backups: async () => [], readBackup: async () => null };
    const storage: AssetStorage = { exists: async () => true, get: async () => null, put: async () => {},
      url: key => root + '/' + key };
    const manifest = await exportContent(repo, storage);
    const transferred = JSON.parse(JSON.stringify(manifest));
    expect(transferred.assets.map((a: { key: string }) => a.key)).toEqual(assetKeysV4(config));
    expect(normalizeMapConfigV4(transferred.config).layouts[0]!.layeredSource).toEqual(layout.layeredSource);
    const later = structuredClone(config);
    later.layouts.push({ ...structuredClone(layout), id: 999991, published: false, entrances: [], layeredSource: undefined });
    const rollback = preserveIdentities(baseline, later);
    expect(rollback.layouts[0]!.layeredSource).toBeUndefined();
    expect(rollback.layouts.at(-1)?.deletedAt).toBeTruthy();
    expect(validateMapConfigV4(rollback).valid).toBe(true);
    const restored = preserveIdentities(transferred.config, rollback);
    expect(restored.layouts[0]!.layeredSource).toEqual(layout.layeredSource);
    expect(await verifyLayeredSourceInputs(restored.layouts[0]!)).toEqual([]);
  });

  it('保留人工方向原件，使用新楼层时仍须再次核准', async () => {
    const { config, layout, source } = await sample();
    const manual = view('full-vertical', '8', 33);
    layout.presentation!.full!.vertical = manual;
    source.directions.vertical.output = { svgSha256: hash('8'), rasterSha256: hash('8') };
    expect(await verifyLayeredSourceInputs(layout)).toEqual(['vertical']);
    source.directions.vertical.inputSha256 = await layeredDirectionInputSha256(layout, 'vertical');
    const before = structuredClone(manual);
    layout.presentation!.floors!.b2 = view('floor', '9');
    source.floors[1]!.svgSha256 = hash('9');
    expect(await verifyLayeredSourceInputs(layout)).toEqual(directions);
    expect(layout.presentation!.full!.vertical).toEqual(before);
    expect(validateMapConfigV4(config).valid).toBe(true);
  });

  it('纯底图禁止遗留路线、活动或已撤回路线，包括待发布的新清单', async () => {
    const { config, layout, full } = await sample();
    layout.baseOnly = true;
    layout.entrances = [];
    expect(validateMapConfigV4(config).valid).toBe(true);
    const pub = toPublicMapConfigV6(config, root, root, true);
    expect(pub.layouts.find(l => l.id === layout.id)).toMatchObject({ baseOnly: true, entrances: [] });
    expect(toPublicMapConfigV6(config, root).layouts.some(l => l.id === layout.id)).toBe(false);
    layout.published = false;
    const route = 'maps/layout/route/' + hash('d') + '.svg';
    full.routeSvgKey = route;
    expect(validateMapConfigV4(config).valid).toBe(false);
    delete full.routeSvgKey;
    full.routes = [{ routeId: 'a', name: 'A', routeSvgKey: route, rasterKey: full.rasterKey, deletedAt: '2026-01-01' }];
    expect(validateMapConfigV4(config).valid).toBe(false);
  });
});
