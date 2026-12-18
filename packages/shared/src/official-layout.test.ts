import { describe, expect, it } from 'vitest';
import { fixtureV4 } from '../test/fixtures';
import {
  applyOfficialLayoutMappings,
  deriveOfficialIdentity,
  knownOfficialSourceId,
  officialConfigIssues,
  normalizeOfficialLayoutIdentity,
  officialLayoutPath,
  validOfficialLayoutIdentity,
} from './official-layout';
import { isPublicMapConfigV6, normalizeMapConfigV4, projectLegacyConfig, toPublicMapConfigV6, validateMapConfigV4 } from './map-v4';

const mapping = (entries: any[]) => ({
  format: 'idv-official-layout-map' as const,
  formatVersion: 1 as const,
  source: 'test',
  entries,
});

describe('official layout identity', () => {
  it('includes the Christmas layout in the 149 known official layouts', () => {
    const identity = { season: 'S0', difficulty: '4', number: '28' };
    expect(officialLayoutPath(identity)).toBe('/S0/4/28');
    expect(knownOfficialSourceId(identity)).toBe('104028');
    expect(knownOfficialSourceId({ ...identity, number: '29' })).toBeUndefined();
    expect(knownOfficialSourceId({ ...identity, number: '20' })).toBeUndefined();

    const known = ['S0', 'S1'].flatMap(season =>
      ['0', '1', '2', '3', '4'].flatMap(difficulty =>
        Array.from({ length: 999 }, (_, index) =>
          knownOfficialSourceId({ season, difficulty, number: String(index + 1) }))));
    expect(known.filter(Boolean)).toHaveLength(149);
  });

  it('accepts only complete, canonical numbers and fixes the path order', () => {
    expect(validOfficialLayoutIdentity({ season: 'S1', difficulty: '4', number: '16' })).toBe(true);
    expect(validOfficialLayoutIdentity({ season: 'S1', difficulty: '04', number: '16' })).toBe(false);
    expect(validOfficialLayoutIdentity({ season: 'S1', difficulty: '4', number: '10701' })).toBe(false);
    expect(validOfficialLayoutIdentity({ season: 'S1', difficulty: '4', number: '10701x' })).toBe(false);
    expect(validOfficialLayoutIdentity({ season: 'S1', difficulty: '4', number: '16', extra: true })).toBe(false);
    expect(officialLayoutPath({ season: 'S1', difficulty: '4', number: '16' })).toBe('/S1/4/16');
  });

  it('converts verified legacy identities and scopes collisions to a season and difficulty', () => {
    const first = normalizeOfficialLayoutIdentity({ difficulty: '4', number: '104016' })!;
    const second = normalizeOfficialLayoutIdentity({ difficulty: '4', number: '107016' })!;
    expect(officialLayoutPath(first)).toBe('/S0/4/16');
    expect(officialLayoutPath(second)).toBe('/S1/4/16');
    expect(officialConfigIssues([
      { id: 1, gameMapId: 'first', mode: 'nightmare', officialNumber: '16', officialLayoutId: '104016' },
      { id: 2, gameMapId: 'second', mode: 'nightmare', officialNumber: '16', officialLayoutId: '107016' },
    ], { gameMaps:[{ id:'first', season:'S0' }, { id:'second', season:'S1' }],
      difficulties:[{ id:'nightmare', officialCode:'4' }] })).toEqual([]);
    expect(normalizeOfficialLayoutIdentity({ difficulty: '3', number: '107016' })).toBeUndefined();
  });

  it('allows a short-only layout for a future season and rejects a cross-season historical claim', () => {
    const config=fixtureV4();
    const layout=config.layouts.find(item=>item.mode==='hard')!;
    config.gameMaps.find(map=>map.id===layout.gameMapId)!.season='S2';
    layout.officialNumber='16';
    expect(deriveOfficialIdentity(layout,config)).toEqual({ season:'S2',difficulty:'3',number:'16' });
    expect(validateMapConfigV4(config).valid).toBe(true);
    Object.assign(layout, { official: { season:'S1',difficulty:'3',number:'16' } });
    expect(()=>normalizeMapConfigV4(config)).toThrow(/历史官方身份与所属赛季/);
  });

  it('maps an active layout when a deleted layout retains the same source and route', () => {
    const official = { season: 'S1', difficulty: '4', number: '16' };
    const source = { ...official, sourceLayoutId: '107016', gameMapId: 'phosphor', mode: 'nightmare' };
    const retired = { id: 1, gameMapId: source.gameMapId, mode: source.mode, remarks: source.sourceLayoutId,
      deletedAt: '2026-12-09T00:00:00.000Z', official };
    const current = { id: 2, gameMapId: source.gameMapId, mode: source.mode, remarks: source.sourceLayoutId };
    const result = applyOfficialLayoutMappings({ layouts: [retired, current], gameMaps: [{ id: 'phosphor', season: 'S1' }],
      difficulties: [{ id: 'nightmare', officialCode: '4' }] }, mapping([source]));
    expect(result.applied).toEqual([{ layoutId: 2, identity: { ...official, layoutId: '107016' } }]);
    expect(result.config.layouts[0]).toMatchObject({ id:retired.id, deletedAt:retired.deletedAt, officialNumber:'16', officialLayoutId:'107016' });
    expect(result.config.layouts[0]).not.toHaveProperty('official');
    expect(officialConfigIssues(result.config.layouts, result.config)).toEqual([]);
  });

  it('rejects duplicate official map numbers before publication', () => {
    const config = fixtureV4();
    const [first, second] = config.layouts.filter(item => item.mode === 'hard');
    first!.officialNumber = second!.officialNumber = '16';
    expect(validateMapConfigV4(config).errors.some(error => error.includes('/S0/3/16'))).toBe(true);
  });

  it('projects only the verified identity and keeps legacy protocols unchanged', () => {
    const config = fixtureV4();
    const layout = config.layouts.find(item => item.published && item.entrances.length)!;
    const legacy = { season: 'S0', difficulty: '3', number: '16' };
    Object.assign(layout, { official: legacy });
    const migrated = normalizeMapConfigV4(config);
    const saved = migrated.layouts.find(item => item.id === layout.id)!;
    expect(saved).toMatchObject({ officialNumber:'16', officialLayoutId:'103016' });
    expect(saved).not.toHaveProperty('official');
    expect(deriveOfficialIdentity(saved, migrated)).toEqual({ ...legacy, layoutId:'103016' });
    const modern = toPublicMapConfigV6(migrated, 'https://media.test');
    const publicLayout = modern.layouts.find(item => item.id === layout.id)!;
    expect(publicLayout.officialNumber).toBe('16');
    expect(publicLayout).not.toHaveProperty('officialLayoutId');
    expect(Object.hasOwn(publicLayout, 'layeredSource')).toBe(false);
    expect(isPublicMapConfigV6(modern)).toBe(true);
    expect(projectLegacyConfig(migrated, 'https://media.test', 5).layouts.find(item => item.id === layout.id))
      .not.toHaveProperty('officialNumber');
  });

  it('accepts a public catalog after reassigning a default season and difficulty code', () => {
    const config = fixtureV4();
    const originalMap = config.gameMaps.find(map => map.id === 'lady-of-doom')!;
    const originalMode = config.difficulties.find(mode => mode.id === 'hard')!;
    const originalLayout = config.layouts.find(layout =>
      layout.gameMapId === originalMap.id && layout.mode === originalMode.id && layout.published && layout.entrances.length)!;
    config.officialIdentityVersion = 1;
    delete originalMap.season;
    delete originalMode.officialCode;
    config.gameMaps.push({
      ...structuredClone(originalMap), id: 'new-map', season: 'S0',
      difficulties: [{ ...structuredClone(originalMap.difficulties.find(mode => mode.difficultyId === 'hard')!), difficultyId: 'new-mode' }],
    });
    config.difficulties.push({ ...originalMode, id: 'new-mode', officialCode: '3' });
    config.layouts.push({
      ...structuredClone(originalLayout), id: 999999, gameMapId: 'new-map', mode: 'new-mode', officialNumber: '16',
      entrances: originalLayout.entrances.map(entrance => ({ ...structuredClone(entrance), id: `new-${entrance.id}` })),
    });

    const catalog = toPublicMapConfigV6(config, 'https://media.test', undefined, true);
    expect(catalog.gameMaps.map(({ id, season }) => [id, season])).toEqual(expect.arrayContaining([
      ['lady-of-doom', undefined], ['new-map', 'S0'],
    ]));
    expect(catalog.dictionaries.modes.map(({ id, officialCode }) => [id, officialCode])).toEqual(expect.arrayContaining([
      ['hard', undefined], ['new-mode', '3'],
    ]));
    expect(isPublicMapConfigV6(catalog, true)).toBe(true);
  });

  it('migrates exact source claims and leaves unmatched layouts untouched', () => {
    const config = fixtureV4();
    const [fromRemarks, fromSource, untouched] = config.layouts;
    config.officialIdentityVersion = 1;
    config.gameMaps.find(map => map.id === fromRemarks!.gameMapId)!.season = 'S1';
    config.difficulties.find(item => item.id === fromRemarks!.mode)!.officialCode = '4';
    config.difficulties.find(item => item.id === 'nightmare')!.officialCode = undefined;
    fromRemarks!.remarks = '107016';
    fromSource!.layeredSource = {
      version: 1, generatorVersion: 'test',
      origin: { layoutId: '107018', revision: 'r1', sha256: 'a'.repeat(64) },
      floors: [{ floorId: 'b1', sourceId: '-1', svgSha256: 'b'.repeat(64) }],
      directions: {
        horizontal: { mode: 'manual', gap: 0, margin: { top: 0, right: 0, bottom: 0, left: 0 }, inputSha256: 'c'.repeat(64), output: null },
        vertical: { mode: 'manual', gap: 0, margin: { top: 0, right: 0, bottom: 0, left: 0 }, inputSha256: 'd'.repeat(64), output: null },
      },
    };
    const before = structuredClone(config);
    const result = applyOfficialLayoutMappings(config, mapping([
      { season: 'S1', number: '16', sourceLayoutId: '107016', difficulty: '4', gameMapId: fromRemarks!.gameMapId, mode: fromRemarks!.mode },
      { season: 'S1', number: '18', sourceLayoutId: '107018', difficulty: '4', gameMapId: fromSource!.gameMapId, mode: fromSource!.mode },
      { season: 'S1', number: '999', sourceLayoutId: '199999', difficulty: '4', gameMapId: 'missing', mode: 'hard' },
    ]));
    expect(result.applied.map(item => item.layoutId).sort()).toEqual([fromRemarks!.id, fromSource!.id].sort());
    expect(result.config.layouts.find(item => item.id === fromRemarks!.id))
      .toMatchObject({ officialNumber:'16', officialLayoutId:'107016' });
    expect(result.config.layouts.find(item => item.id === fromSource!.id))
      .toMatchObject({ officialNumber:'18', officialLayoutId:'107018' });
    expect(result.config.layouts.find(item => item.id === untouched!.id)?.officialNumber).toBeUndefined();
    expect(result.unresolved.map(item => item.sourceLayoutId)).toEqual(['199999']);
    expect(config).toEqual(before);
  });

  it('refuses ambiguous or contradictory targets', () => {
    const config = fixtureV4();
    const [first, second] = config.layouts;
    first!.remarks = '107016';
    second!.remarks = '107016';
    expect(() => applyOfficialLayoutMappings(config, mapping([
      { season: 'S1', number: '16', sourceLayoutId: '107016', difficulty: '4', gameMapId: first!.gameMapId, mode: first!.mode },
    ]))).toThrow(/多个候选/);
    second!.remarks = '107018';
    second!.layeredSource = { origin: { layoutId: '107016' } } as never;
    expect(() => applyOfficialLayoutMappings(config, mapping([
      { season: 'S1', number: '16', sourceLayoutId: '107016', difficulty: '4', gameMapId: first!.gameMapId, mode: first!.mode },
    ]))).toThrow(/多个候选/);
  });

  it('refuses a target already bound to another official source', () => {
    const config = fixtureV4();
    const layout = config.layouts[0]!;
    layout.layeredSource = { origin: { layoutId: '107099' } } as never;
    expect(() => applyOfficialLayoutMappings(config, mapping([
      { season: 'S1', number: '16', sourceLayoutId: '107016', difficulty: '4', gameMapId: layout.gameMapId, mode: layout.mode, layoutId: layout.id },
    ]))).toThrow(/另一官方来源/);
  });
});
