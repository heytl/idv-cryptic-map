import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  assetKeysV4 as assetKeys,
  normalizeMapConfigV4,
  entranceFilterFor,
  purgeGameMap,
  toPublicMapConfigV6,
  type MapConfigV4 as MapConfigV3,
} from "../packages/shared/src/index";
import {
  checkedConfig,
  exportContent,
  maintenance,
  preserveIdentities,
  restoreContent,
  saveContent,
} from "../packages/server/src/content";
import type {
  AssetStorage,
  ContentRepository,
} from "../packages/server/src/ports";
import snapshot from "../apps/web/src/data/maps-v2.snapshot.json";
let current: MapConfigV3;
let repo: ContentRepository;
let storage: AssetStorage;
beforeEach(() => {
  current = normalizeMapConfigV4(structuredClone(snapshot));
  repo = {
    read: async () => structuredClone(current),
    save: vi.fn(async (c) => {
      current = c;
    }),
    backup: vi.fn(async () => {}),
    backups: async () => [],
    readBackup: async () => null,
  };
  storage = {
    exists: async () => true,
    get: async () => ({ bytes: new ArrayBuffer(0), contentType: "image/webp" }),
    put: async () => {},
    url: (key) => `https://media.test/${key}`,
  };
});
describe("portable content service", () => {
  it("releases a soft-deleted layout's route while retaining its historical identity", async () => {
    const [owner, replacement] = current.layouts.filter(layout => layout.published && !layout.deletedAt && layout.mode==='hard');
    const identity = { officialNumber:'16', officialLayoutId:'103016' };
    Object.assign(owner!,identity);
    const removed = structuredClone(current);
    const retired = removed.layouts.find(layout => layout.id === owner!.id)!;
    retired.deletedAt = '2026-12-09T00:00:00.000Z';
    retired.published = false;
    const afterRemoval = await saveContent(repo, storage, removed, current.version);

    const rebound = structuredClone(afterRemoval);
    Object.assign(rebound.layouts.find(layout => layout.id === replacement!.id)!,identity);
    const saved = await saveContent(repo, storage, rebound, afterRemoval.version);
    expect(saved.layouts.find(layout => layout.id === owner!.id)).toMatchObject(identity);
    const published = toPublicMapConfigV6(saved, 'https://media.test');
    expect(published.layouts.filter(layout => layout.officialNumber === '16').map(layout => layout.id))
      .toEqual([replacement!.id]);

    const undo = structuredClone(saved);
    delete undo.layouts.find(layout => layout.id === owner!.id)!.deletedAt;
    await expect(saveContent(repo, storage, undo, saved.version)).rejects.toThrow(/官方短链 .* 冲突/);
  });

  it("restores an older route owner while tombstoning a post-snapshot owner of the same route", async () => {
    const owner = current.layouts.find(layout => layout.published && !layout.deletedAt && layout.mode==='hard')!;
    const identity = { officialNumber:'16', officialLayoutId:'103016' };
    Object.assign(owner,identity);
    const snapshot = structuredClone(current);
    const legacy = snapshot.layouts.find(layout => layout.id === owner.id)!;
    delete legacy.officialNumber;
    delete legacy.officialLayoutId;
    Object.assign(legacy, { official: { difficulty:'3', number:'103016' } });
    const next = structuredClone(current);
    const previous = next.layouts.find(layout => layout.id === owner.id)!;
    delete previous.officialNumber;
    delete previous.officialLayoutId;
    const replacement = {
      ...structuredClone(owner), id: 920016, name: 'replacement',
      entrances: owner.entrances.map(entrance => ({ ...entrance, id: `replacement-${entrance.id}` })),
    };
    next.layouts.push(replacement);
    const saved = await saveContent(repo, storage, next, current.version);
    repo.readBackup = async () => structuredClone(snapshot);
    const restored = await restoreContent(repo, storage, 'official-backup', saved.version);
    expect(restored.layouts.find(layout => layout.id === replacement.id)).toMatchObject({
      deletedAt: expect.any(String), ...identity, published: false,
    });
    expect(toPublicMapConfigV6(restored, 'https://media.test').layouts
      .filter(layout => layout.officialNumber === '16').map(layout => layout.id)).toEqual([owner.id]);
  });

  it("persists official binding, rejects duplicate owners and malformed writes, and exports an unbound layout", async () => {
    const draft = structuredClone(current);
    const [target, other] = draft.layouts.filter(layout => layout.published && !layout.deletedAt && layout.mode==='hard');
    const identity = { officialNumber:'16', officialLayoutId:'103016' };
    Object.assign(target!,identity);
    let saved = await saveContent(repo, storage, draft, current.version);
    expect((await exportContent(repo, storage)).config.layouts.find(layout => layout.id === target!.id)).toMatchObject(identity);
    const published = toPublicMapConfigV6(saved, 'https://media.test').layouts.find(layout => layout.id === target!.id);
    expect(published?.officialNumber).toBe('16');
    expect(published).not.toHaveProperty('officialLayoutId');

    const conflict = structuredClone(saved);
    Object.assign(conflict.layouts.find(layout => layout.id === other!.id)!,identity);
    await expect(saveContent(repo, storage, conflict, saved.version)).rejects.toThrow(
      new RegExp(`官方布局号 103016 冲突.*#${target!.id}.*#${other!.id}`));
    for (const invalid of [
      { ...identity, number: '016' }, { ...identity, number: '0' }, { ...identity, season: 'S01' },
      { ...identity, difficulty: '5' }, { difficulty: '4', number: '107016' },
    ]) {
      const malformed = structuredClone(saved);
      Object.assign(malformed.layouts.find(layout => layout.id === target!.id)!, { official: invalid });
      await expect(saveContent(repo, storage, malformed, saved.version)).rejects.toMatchObject({ code: 'invalid_official_identity' });
    }
    for (const alter of [
      (config: MapConfigV3) => { delete config.gameMaps.find(map=>map.id===target!.gameMapId)!.season; },
      (config: MapConfigV3) => { delete config.difficulties.find(mode=>mode.id===target!.mode)!.officialCode; },
      (config: MapConfigV3) => { config.difficulties.find(mode=>mode.id==='nightmare')!.officialCode='3'; },
      (config: MapConfigV3) => { config.gameMaps.push({ ...config.gameMaps[0]!, id:'duplicate-season', published:false }); },
      (config: MapConfigV3) => { config.layouts.find(layout=>layout.id===target!.id)!.officialLayoutId='107016'; },
    ]) {
      const invalid = structuredClone(saved);
      alter(invalid);
      await expect(saveContent(repo, storage, invalid, saved.version)).rejects.toMatchObject({ code:'invalid_config' });
    }
    const change = structuredClone(saved);
    const changing = change.layouts.find(layout => layout.id === target!.id)!;
    delete changing.officialNumber;
    changing.officialLayoutId='103017';
    saved = await saveContent(repo, storage, change, saved.version);
    expect(saved.layouts.find(layout => layout.id === target!.id)).toMatchObject({ officialNumber:'17',officialLayoutId:'103017' });
    const unbind = structuredClone(saved);
    const unbound = unbind.layouts.find(layout => layout.id === target!.id)!;
    delete unbound.officialNumber;
    delete unbound.officialLayoutId;
    saved = await saveContent(repo, storage, unbind, saved.version);
    expect(toPublicMapConfigV6(saved, 'https://media.test').layouts.find(layout => layout.id === target!.id)).not.toHaveProperty('officialNumber');
  });

  it('preserves layout identity across base-only release, withdrawal and promotion', async () => {
    const config = structuredClone(current);
    const guide = config.layouts.find(l => l.published && l.entrances.some(e => e.image && !e.deletedAt))!;
    const layout = { ...structuredClone(guide), id: 910001, modeLocked: false, baseOnly: true as const, entrances: [] };
    config.layouts.push(layout);
    let saved = await saveContent(repo, storage, config, current.version);
    const revision = saved.version;
    const visible = () => toPublicMapConfigV6(current, 'https://media.test', 'https://media.test', true).layouts.some(l => l.id === layout.id);
    expect(visible()).toBe(true);
    expect(toPublicMapConfigV6(current, 'https://media.test').layouts.some(l => l.id === layout.id)).toBe(false);
    let next = structuredClone(saved);
    next.layouts.at(-1)!.published = false;
    saved = await saveContent(repo, storage, next, revision);
    expect(visible()).toBe(false);
    await expect(saveContent(repo, storage, config, revision)).rejects.toMatchObject({ code: 'version_conflict' });
    next = structuredClone(saved);
    next.layouts.at(-1)!.published = true;
    saved = await saveContent(repo, storage, next, saved.version);
    expect(visible()).toBe(true);
    next = structuredClone(saved);
    const promoted = next.layouts.at(-1)!;
    delete promoted.baseOnly;
    await expect(saveContent(repo, storage, next, saved.version)).rejects.toMatchObject({ code: 'invalid_publication' });
    promoted.entrances = guide.entrances.map((e, i) => ({ ...e, id: 'base-entry-' + i }));
    saved = await saveContent(repo, storage, next, saved.version);
    expect(toPublicMapConfigV6(saved, 'https://media.test').layouts.some(l => l.id === layout.id)).toBe(true);
    await expect(saveContent(repo, storage, config, saved.version)).rejects.toMatchObject({ code: 'invalid_publication' });
  });
  it('purges a recycled map and its layouts while retaining identities and media for historical statistics', async () => {
    const candidate = structuredClone(current), map = candidate.gameMaps[0];
    expect(() => purgeGameMap(candidate, map.id)).toThrow('回收站');
    map.deletedAt = '2026-11-05T12:00:00.000Z';
    const beforeIds = candidate.layouts.map(l => l.id), beforeAssets = assetKeys(candidate);
    purgeGameMap(candidate, map.id, new Date('2026-11-05T13:00:00.000Z'));
    await saveContent(repo, storage, candidate, current.version);
    expect(current.gameMaps[0].purgedAt).toBe('2026-11-05T13:00:00.000Z');
    expect(current.layouts.filter(l => l.gameMapId === map.id).every(l => l.deletedAt && !l.published)).toBe(true);
    expect(current.layouts.map(l => l.id)).toEqual(beforeIds);
    expect(assetKeys(current)).toEqual(beforeAssets);
    expect(toPublicMapConfigV6(current, 'https://media.test').gameMaps.some(m => m.id === map.id)).toBe(false);
    expect((await exportContent(repo, storage)).config.gameMaps[0].name).toBe(map.name);
  });
  it('never resurrects purged maps on save or backup restore, and releases their dictionary references', async () => {
    const baseline = structuredClone(current), candidate = structuredClone(current);
    candidate.gameMaps[0].deletedAt = '2026-11-05T12:00:00.000Z';
    purgeGameMap(candidate, candidate.gameMaps[0].id);
    await saveContent(repo, storage, candidate, current.version);
    const revived = structuredClone(current);
    delete revived.gameMaps[0].purgedAt;
    await expect(saveContent(repo, storage, revived, current.version)).rejects.toMatchObject({ code: 'retired_map' });
    const activeLayout = structuredClone(current);
    activeLayout.layouts[0].deletedAt = null;
    await expect(saveContent(repo, storage, activeLayout, current.version)).rejects.toMatchObject({ code: 'invalid_config' });
    const next = structuredClone(current);
    next.difficulties.forEach(d => { d.deletedAt = new Date().toISOString(); });
    next.entranceTypes.forEach(d => { d.deletedAt = new Date().toISOString(); });
    await saveContent(repo, storage, next, current.version);
    const restored = preserveIdentities(baseline, current);
    expect(restored.gameMaps[0].purgedAt).toBe(current.gameMaps[0].purgedAt);
    expect(restored.layouts.filter(l => l.gameMapId === restored.gameMaps[0].id).every(l => l.deletedAt && !l.published)).toBe(true);
    await saveContent(repo, storage, restored, current.version);
  });
  it('saves deletion of persisted unused definitions and floors without losing their identities', async () => {
    const candidate = structuredClone(current);
    candidate.difficulties.push({ id: 'unused', name: '未使用难度', sort: 100 });
    candidate.entranceTypes.push({ id: 'unused', name: '未使用入口', sort: 100 });
    candidate.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.push({ id: 'unused', name: '未使用分类', sort: 100 });
    candidate.gameMaps[0].difficulties[0].floors.push({ id: 'unused', name: '未使用楼层', sort: 100, visible: true });
    await saveContent(repo, storage, candidate, current.version);
    const next = await repo.read(), deletedAt = '2026-11-05T12:00:00.000Z';
    const records = [next.difficulties.at(-1)!, next.entranceTypes.at(-1)!, next.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.at(-1)!, next.gameMaps[0].difficulties[0].floors.at(-1)!];
    records.forEach(d => Object.assign(d, { deletedAt, archived: true }));
    next.gameMaps[0].difficulties[0].floors.at(-1)!.visible = false;
    await saveContent(repo, storage, next, current.version);
    expect((await repo.read()).difficulties.at(-1)).toMatchObject({ id: 'unused', deletedAt });
    expect((await exportContent(repo, storage)).config).toEqual(current);
    const removed = structuredClone(current);
    removed.difficulties.pop();
    await expect(saveContent(repo, storage, removed, current.version)).rejects.toMatchObject({ code: 'missing_identity' });
    const restored = preserveIdentities(normalizeMapConfigV4(structuredClone(snapshot)), current);
    expect(restored.difficulties.at(-1)?.deletedAt).toBe(deletedAt);
    await saveContent(repo, storage, restored, current.version);
  });
  it('rejects direct API deletion of referenced dictionaries and reusing a deleted option', async () => {
    const next = structuredClone(current);
    next.difficulties[0].deletedAt = '2026-11-05T12:00:00.000Z';
    await expect(saveContent(repo, storage, next, current.version)).rejects.toMatchObject({ code: 'invalid_config' });
    expect(repo.save).not.toHaveBeenCalled();
    const option = structuredClone(current);
    const l = option.layouts[0], e = l.entrances[0], def = entranceFilterFor(option.gameMaps.find(m => m.id === l.gameMapId), l.mode, e.type)!;
    def.filterOptions.push({ id: 'deleted', name: '已删除分类', sort: 100, deletedAt: '2026-11-05T12:00:00.000Z' });
    e.filterValue = 'deleted';
    await expect(saveContent(repo, storage, option, current.version)).rejects.toMatchObject({ code: 'invalid_config' });
    expect(repo.save).not.toHaveBeenCalled();
  });
  it("rejects an outdated admin writer without discarding entrance rules", async () => {
    const candidate = { ...structuredClone(current), schemaVersion: 3 };
    await expect(saveContent(repo, storage, candidate, current.version)).rejects.toMatchObject({ code: "admin_upgrade_required" });
    expect(repo.save).not.toHaveBeenCalled();
  });
  it("exports complete resources and restores content into an isolated repository", async () => {
    const bundle = await exportContent(repo, storage);
    expect(bundle.assets.map((a) => a.key)).toEqual(assetKeys(current));
    const isolated = {
      ...repo,
      read: async () =>
        normalizeMapConfigV4({
          schemaVersion: 3,
          version: 0,
          updatedAt: "",
          gameMaps: [],
          layouts: [],
        }),
      save: vi.fn(async () => {}),
    };
    const restored = await saveContent(isolated, storage, bundle.config, 0);
    expect(restored.layouts).toEqual(current.layouts);
    expect(restored.gameMaps).toEqual(current.gameMaps);
    expect(isolated.save).toHaveBeenCalledTimes(1);
  });
  it("round-trips mixed region content and restores a legacy backup", async () => {
    const legacy = structuredClone(current);
    const candidate = structuredClone(current);
    const layout = candidate.layouts.find(l => l.mode === "hard" && l.published)!;
    const oldFloorKey = layout.floorImages.floor1!.key;
    delete layout.floorImages.floor1;
    layout.floorRegions = { sourceKey: layout.floorImages.full!.key, imageWidth: 900, imageHeight: 1500,
      regions: { floor1: { x: 0, y: 0, width: 900, height: 700 } } };
    await saveContent(repo, storage, candidate, current.version);
    const bundle = await exportContent(repo, storage);
    expect(bundle.config.layouts.find(l => l.id === layout.id)!.floorRegions).toEqual(layout.floorRegions);
    expect(bundle.assets.some(a => a.key === oldFloorKey)).toBe(false);
    await saveContent(repo, storage, checkedConfig(JSON.parse(JSON.stringify(bundle.config))), current.version);
    const restored = await saveContent(repo, storage, preserveIdentities(legacy, current), current.version);
    expect(restored.layouts.find(l => l.id === layout.id)!.floorImages.floor1?.key).toBe(oldFloorKey);
    expect(restored.layouts.find(l => l.id === layout.id)!.floorRegions).toBeUndefined();
  });
  it("rejects stale saves and missing media without changing content", async () => {
    await expect(saveContent(repo, storage, current, -1)).rejects.toMatchObject(
      { status: 409 },
    );
    storage.exists = async () => false;
    await expect(
      saveContent(repo, storage, current, current.version),
    ).rejects.toMatchObject({ code: "missing_asset" });
    expect(repo.save).not.toHaveBeenCalled();
  });
  it("does not recycle IDs or change layout ownership", async () => {
    const next = structuredClone(current);
    next.layouts.pop();
    await expect(
      saveContent(repo, storage, next, current.version),
    ).rejects.toMatchObject({ code: "immutable_layout" });
    const moved = structuredClone(current);
    moved.gameMaps.push({
      id: "other",
      name: "其他",
      sort: 2,
      published: true,
      difficulties: structuredClone(current.gameMaps[0].difficulties),
    });
    moved.layouts[0]!.gameMapId = "other";
    await expect(
      saveContent(repo, storage, moved, current.version),
    ).rejects.toMatchObject({ code: "immutable_layout" });
  });
  it("restore preserves new IDs as tombstones", () => {
    const old = structuredClone(current);
    current.layouts.push({ ...current.layouts[0]!, id: 999, entrances: current.layouts[0].entrances.map(e=>({...e,id:`999-${e.type}`})) });
    const restored = preserveIdentities(old, current);
    expect(restored.layouts.find((l) => l.id === 999)).toMatchObject({
      published: false,
      deletedAt: expect.any(String),
    });
  });
  it("scheduler cleans up even when backup fails", async () => {
    repo.backup = async () => {
      throw new Error("backup");
    };
    const prune = vi.fn(async () => {});
    await expect(
      maintenance(
        repo,
        {
          prune,
          record: async () => {},
          report: vi.fn(),
          export: async () => [],
        },
        new Date("2026-09-22T16:00:00Z"),
      ),
    ).rejects.toThrow("backup");
    expect(prune).toHaveBeenCalledWith("2026-06-25T16:00:00.000Z");
  });
  it("malformed config fails safely", () => {
    expect(() =>
      checkedConfig({ schemaVersion: 3, gameMaps: [], layouts: [null] }),
    ).toThrow();
  });
  it('only lets new unpublished drafts change difficulty, and never unlocks after publication or restore', async () => {
    const draft = { ...structuredClone(current.layouts[0]), id: 9001, mode: 'hard', modeLocked: false, published: false, floorImages: {}, floorRegions: undefined, entrances: [] };
    await saveContent(repo, storage, { ...current, layouts: [...current.layouts, draft] }, current.version);
    let candidate=structuredClone(current);
    candidate.layouts.find(l=>l.id===9001)!.mode='nightmare';
    await saveContent(repo,storage,candidate,current.version);
    const beforePublish=structuredClone(current);
    candidate=structuredClone(current);
    const target=candidate.layouts.find(l=>l.id===9001)!;
    target.published=true; target.floorImages={full:current.layouts[0].floorImages.full};
    target.entrances=[{id:'9001-front',type:'front',image:current.layouts[0].entrances[0].image}];
    await saveContent(repo,storage,candidate,current.version);
    expect(current.layouts.find(l=>l.id===9001)!.modeLocked).toBe(true);
    candidate=structuredClone(current); candidate.layouts.find(l=>l.id===9001)!.mode='hard';
    await expect(saveContent(repo,storage,candidate,current.version)).rejects.toMatchObject({code:'immutable_mode'});
    const restored=preserveIdentities(beforePublish,current);
    expect(restored.layouts.find(l=>l.id===9001)!.modeLocked).toBe(true);
    await saveContent(repo,storage,restored,current.version);
  });
  it('retains added global definitions, floor identities and classifications across a restore', async () => {
    const baseline=structuredClone(current), candidate=structuredClone(current);
    candidate.difficulties.push({id:'abyss',name:'深渊',sort:30});
    candidate.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.push({id:'center',name:'中央',sort:50});
    candidate.gameMaps[0].difficulties[0].floors.push({id:'b4',name:'负四楼',sort:40,visible:true});
    await saveContent(repo,storage,candidate,current.version);
    const restored=preserveIdentities(baseline,current);
    expect(restored.difficulties.find(d=>d.id==='abyss')?.archived).toBe(true);
    expect(restored.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.find(d=>d.id==='center')?.archived).toBe(true);
    expect(restored.gameMaps[0].difficulties[0].floors.find(f=>f.id==='b4')?.visible).toBe(false);
    await saveContent(repo,storage,restored,current.version);
  });
  it('saves classifications for one map difficulty without changing another or permitting identity loss', async () => {
    const candidate = structuredClone(current), map = candidate.gameMaps[0], [hard, nightmare] = map.difficulties;
    const original = structuredClone(nightmare.entranceFilters);
    hard.entranceFilters!.side.filterLabel = '颜色';
    hard.entranceFilters!.side.filterOptions[0].name = '红色';
    await saveContent(repo, storage, candidate, current.version);
    expect(current.gameMaps[0].difficulties[1].entranceFilters).toEqual(original);
    expect(current.gameMaps[0].difficulties[0].entranceFilters!.side.filterLabel).toBe('颜色');
    const removed = structuredClone(current);
    delete removed.gameMaps[0].difficulties[0].entranceFilters!.side;
    for (const l of removed.layouts.filter(l => l.gameMapId === map.id && l.mode === hard.difficultyId))
      l.entrances.forEach(e => { if (e.type === 'side') delete e.filterValue; });
    await expect(saveContent(repo, storage, removed, current.version)).rejects.toMatchObject({ code: 'missing_identity' });
  });
  it('keeps option deletion and restore scoped when the same option ID exists in another difficulty', async () => {
    const candidate = structuredClone(current), [hard, nightmare] = candidate.gameMaps[0].difficulties;
    hard.entranceFilters!.side.filterOptions.push({ id: 'scoped', name: '本地图分类', sort: 100 });
    nightmare.entranceFilters!.side.filterOptions.push({ id: 'scoped', name: '其他难度分类', sort: 100 });
    await saveContent(repo, storage, candidate, current.version);
    const baseline = structuredClone(current), next = structuredClone(current);
    next.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.find(o => o.id === 'scoped')!.deletedAt = '2026-11-06T00:00:00.000Z';
    next.gameMaps[0].difficulties[1].entranceFilters!.side.filterOptions.push({ id: 'later', name: '后续分类', sort: 110 });
    await saveContent(repo, storage, next, current.version);
    expect(current.gameMaps[0].difficulties[1].entranceFilters!.side.filterOptions.find(o => o.id === 'scoped')!.deletedAt).toBeUndefined();
    const restored = preserveIdentities(baseline, current);
    expect(restored.gameMaps[0].difficulties[1].entranceFilters!.side.filterOptions.find(o => o.id === 'later')?.archived).toBe(true);
    expect(restored.gameMaps[0].difficulties[0].entranceFilters!.side.filterOptions.some(o => o.id === 'later')).toBe(false);
    await saveContent(repo, storage, restored, current.version);
  });
});
