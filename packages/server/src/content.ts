import { assetKeysV4 as assetKeys, normalizeMapConfigV4, purgeGameMap, type MapConfigV4, } from "../../shared/src/index";
import { entranceAvailabilityIssues, entranceFilterFor, layoutPublicationIssues, } from "../../shared/src/map-v4";
import { verifyLayeredSourceInputs } from "../../shared/src/layered-source";
import type { AssetStorage, ContentRepository, StatisticsRepository, } from "./ports";
export class ServiceError extends Error {
  constructor(public status: number, public code: string, message = code) {
    super(message);
  }
}
export function checkedConfig(value: unknown): MapConfigV4 {
  try {
    return normalizeMapConfigV4(value);
  }
  catch (error) {
    throw new ServiceError(400, 'invalid_config', error instanceof Error ? error.message : '配置无效');
  }
}
function preserveDefinitionReferences(next: MapConfigV4, current: MapConfigV4) {
  const keep = <T>(old: T[], values: T[], key: (item: T) => string) => {
    const ids = new Set(values.map(key));
    if (old.some(item => !ids.has(key(item))))
      throw new ServiceError(400, 'missing_identity', '字典、难度关联和楼层标识必须保留；删除请保留 deletedAt 记录');
  };
  keep(current.difficulties, next.difficulties, d => d.id);
  keep(current.entranceTypes, next.entranceTypes, d => d.id);
  for (const m of current.gameMaps) {
    const target = next.gameMaps.find(n => n.id === m.id);
    if (!target)
      continue;
    keep(m.difficulties, target.difficulties, d => d.difficultyId);
    for (const d of m.difficulties) {
      const nextDifficulty = target.difficulties.find(n => n.difficultyId === d.difficultyId)!;
      keep(d.floors, nextDifficulty.floors, f => f.id);
      for (const [type, filter] of Object.entries(d.entranceFilters ?? {}))
        keep(filter.filterOptions, nextDifficulty.entranceFilters?.[type]?.filterOptions ?? [], o => o.id);
    }
  }
  const archivedModes = new Set(next.difficulties.filter(d => d.archived).map(d => d.id));
  const archivedTypes = new Set(next.entranceTypes.filter(d => d.archived).map(d => d.id));
  for (const m of next.gameMaps)
    for (const d of m.difficulties) {
      const old = current.gameMaps.find(n => n.id === m.id)?.difficulties.find(n => n.difficultyId === d.difficultyId);
      if (!old && archivedModes.has(d.difficultyId))
        throw new ServiceError(400, 'archived_definition', '停用难度不能新增关联');
      if (d.entranceRules.allowed.some(id => archivedTypes.has(id) && !old?.entranceRules.allowed.includes(id)))
        throw new ServiceError(400, 'archived_definition', '停用入口不能新增关联');
    }
  const oldEntries = new Map(current.layouts.flatMap(l => l.entrances.map(e => [e.id, { e, mode: l.mode, gameMapId: l.gameMapId }] as const)));
  const maps = new Map(next.gameMaps.map(m => [m.id, m]));
  for (const l of next.layouts)
    for (const e of l.entrances)
      if (e.filterValue && (oldEntries.get(e.id)?.e.filterValue !== e.filterValue || oldEntries.get(e.id)?.mode !== l.mode || oldEntries.get(e.id)?.gameMapId !== l.gameMapId) && entranceFilterFor(maps.get(l.gameMapId), l.mode, e.type)?.filterOptions.find(o => o.id === e.filterValue)?.archived)
        throw new ServiceError(400, 'archived_definition', '停用分类不能新增使用');
}
export async function saveContent(repo: ContentRepository, assets: AssetStorage, candidate: unknown, expectedVersion: number, now = new Date()): Promise<MapConfigV4> {
  const submitted = candidate as Partial<MapConfigV4> | null;
  if (submitted?.schemaVersion !== 4)
    throw new ServiceError(409, 'admin_upgrade_required', '请刷新后台后再保存');
  if (Array.isArray(submitted.layouts)) {
    for (const layout of submitted.layouts) {
      if (layout && Object.prototype.hasOwnProperty.call(layout, 'official'))
        throw new ServiceError(400, 'invalid_official_identity', `布局 #${layout.id} 携带旧官方身份，请刷新后台后用局内序号或完整布局号保存`);
    }
  }
  const current = await repo.read();
  const config = checkedConfig({ ...submitted, officialIdentityVersion: 1 });
  return writeContent(repo, assets, config, current, expectedVersion, now);
}

type Layout = MapConfigV4['layouts'][number];

async function verifyLayout(layout: Layout) {
  const stale = await verifyLayeredSourceInputs(layout);
  if (stale.length) {
    const actions = stale.map(dir => dir + (layout.layeredSource!.directions[dir].mode === 'auto' ? ' 需要重新拼版' : ' 需要人工复核'));
    throw new ServiceError(409, 'layered_source_stale', `布局 ${layout.id}：${actions.join('，')}`);
  }
}

function lockedObjects(layout?: Layout) {
  const result: [string, string][] = [];
  if (!layout?.layeredSource) return result;
  for (const floor of layout.layeredSource.floors)
    result.push([layout.presentation!.floors![floor.floorId]!.svgKey, floor.svgSha256]);
  for (const dir of ['horizontal', 'vertical'] as const) {
    const output = layout.layeredSource.directions[dir].output;
    if (!output) continue;
    const view = layout.presentation!.full![dir]!;
    result.push([view.svgKey, output.svgSha256], [view.rasterKey, output.rasterSha256]);
  }
  return result;
}

async function verifyObjects(assets: AssetStorage, layout: Layout, checked: Map<string, string>, previous?: Layout) {
  const known = new Map(lockedObjects(previous));
  for (const [key, expected] of lockedObjects(layout)) {
    if (known.get(key) === expected || checked.get(key) === expected) continue;
    const obj = await assets.get(key);
    if (!obj) throw new ServiceError(400, 'missing_asset', `缺少图片：${key}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', obj.bytes));
    if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== expected)
      throw new ServiceError(400, 'asset_checksum_mismatch', `分层源对象摘要不符：${key}`);
    checked.set(key, expected);
  }
}

export async function importContent(repo: ContentRepository, assets: AssetStorage, imported: MapConfigV4, expectedVersion: number) {
  const current = await repo.read();
  if (current.version !== expectedVersion)
    throw new ServiceError(409, 'version_conflict', '内容已更新，请刷新后重试');
  // 普通导入必须提供原布局，不能借身份合并把清单丢失变成软删除。
  const importedLayouts = new Map(imported.layouts.map(l => [l.id, l]));
  for (const layout of current.layouts)
    if (layout.layeredSource && !importedLayouts.get(layout.id)?.layeredSource)
      throw missingLayeredSource(layout);
  const now = new Date();
  const merged = checkedConfig(preserveIdentities(imported, current, now));
  return writeContent(repo, assets, merged, current, expectedVersion, now);
}

function missingLayeredSource(layout: Layout) {
  return new ServiceError(409, 'layered_source_required', `布局 ${layout.id} 缺少已有分层源，请刷新后台或明确选择同一目标的备份恢复`);
}

export async function restoreContent(repo: ContentRepository, assets: AssetStorage, key: string, expectedVersion: number) {
  const backup = await repo.readBackup(key);
  if (!backup) throw new ServiceError(404, 'backup_not_found');
  const current = await repo.read();
  if (current.version !== expectedVersion) throw new ServiceError(409, 'version_conflict', '内容已更新，请刷新后重试');
  const snapVersion = /snapshot-v(\d+)\.json$/.exec(key);
  if (snapVersion && Number(snapVersion[1]) !== backup.version)
    throw new ServiceError(400, 'invalid_backup_version', '备份版本与所选快照不一致');
  const now = new Date();
  const candidate = preserveIdentities(checkedConfig(backup), current, now);
  return writeContent(repo, assets, checkedConfig(candidate), current, expectedVersion, now, backup);
}

async function writeContent(repo: ContentRepository, assets: AssetStorage, config: MapConfigV4, current: MapConfigV4, expectedVersion: number, now: Date, backup?: MapConfigV4): Promise<MapConfigV4> {
  if (current.version !== expectedVersion)
    throw new ServiceError(409, "version_conflict", "内容已更新，请刷新后重试");
  if (!repo.atomicVersionWrites && (config.layouts.some(l => l.layeredSource) || current.layouts.some(l => l.layeredSource)))
    throw new ServiceError(409, 'layered_write_unavailable', '当前后端没有原子版本写入能力，无法保存分层配置');
  preserveDefinitionReferences(config, current);
  // Keep tombstones: IDs must remain reserved even across restore/import.
  const maps = new Map(config.gameMaps.map((m) => [m.id, m]));
  for (const map of current.gameMaps)
    if (!maps.has(map.id))
      throw new ServiceError(400, "missing_map", "地图记录必须保留；请使用下架或软删除");
    else if (map.purgedAt && maps.get(map.id)!.purgedAt !== map.purgedAt)
      throw new ServiceError(400, 'retired_map', '已从回收站删除的地图不可复用');
  // The existing row keeps this ID reserved. Clearing deletedAt restores that
  // same map; removing the row entirely is still rejected by the check above.
  const layouts = new Map(config.layouts.map((l) => [l.id, l]));
  for (const l of current.layouts) {
    const next = layouts.get(l.id);
    if (!next || next.gameMapId !== l.gameMapId)
      throw new ServiceError(400, "immutable_layout", "已有布局不可移除或改变地图归属；请使用软删除");
    if (l.layeredSource && !next.layeredSource && (!backup || next.mode !== l.mode))
      throw missingLayeredSource(l);
    if (l.published && next.published && !next.deletedAt && l.entrances.some(e => !e.deletedAt && e.image) &&
        !next.entrances.some(e => !e.deletedAt && e.image))
      throw new ServiceError(400, 'invalid_publication', '已有攻略发布时必须保留有效入口');
    if (!l.baseOnly && next.baseOnly)
      throw new ServiceError(400, 'immutable_layout', '已有攻略不可改为底图首发');
    if (l.deletedAt && !next.deletedAt)
      throw new ServiceError(400, "retired_id", "已移除布局 ID 不可复用");
    if (l.modeLocked && (next.mode !== l.mode || !next.modeLocked))
      throw new ServiceError(400, 'immutable_mode', '已发布或历史布局不可原 ID 修改难度或解锁，请复制布局');
    for (const e of l.entrances) {
      const target = next.entrances.find(item => item.id === e.id);
      if (!target || target.type !== e.type || (e.deletedAt && !target.deletedAt))
        throw new ServiceError(400, 'immutable_entrance', '入口实例必须保留身份，请使用软删除');
    }
  }
  const oldLayouts = new Map(current.layouts.map(l => [l.id, l]));
  const checkedObjects = new Map<string, string>();
  if (backup) {
    for (const layout of [...backup.layouts, ...current.layouts]) {
      if (!layout.layeredSource) continue;
      await verifyLayout(layout);
      await verifyObjects(assets, layout, checkedObjects);
    }
  }
  for (const layout of config.layouts) {
    if (!layout.layeredSource) continue;
    const prior = oldLayouts.get(layout.id);
    if (JSON.stringify(prior) !== JSON.stringify(layout)) {
      await verifyLayout(layout);
      await verifyObjects(assets, layout, checkedObjects, prior);
    }
  }
  const mapById = new Map(config.gameMaps.map(m => [m.id, m]));
  for (const layout of config.layouts)
    if (layout.published && !layout.deletedAt &&
      (!oldLayouts.get(layout.id)?.published || oldLayouts.get(layout.id)?.baseOnly !== layout.baseOnly || oldLayouts.get(layout.id)?.mode !== layout.mode)) {
      const issues = layoutPublicationIssues(layout, mapById.get(layout.gameMapId));
      if (issues.length)
        throw new ServiceError(400, "invalid_publication", `布局 ${layout.id}：${issues.join("；")}`);
    }
  const readiness = entranceAvailabilityIssues(config, current);
  if (readiness.length)
    throw new ServiceError(400, "entrance_not_ready", readiness.join("；"));
  const checkBaseline = backup && (current.layouts.some(l => l.layeredSource) || backup.layouts.some(l => l.layeredSource));
  const keys = new Set(assetKeys(config));
  if (checkBaseline) {
    for (const history of [backup, current])
      for (const key of assetKeys(history)) keys.add(key);
  }
  for (const key of keys)
    if (!checkedObjects.has(key) && !await assets.exists(key))
      throw new ServiceError(400, 'missing_asset', `缺少图片：${key}`);
  const next = {
    ...config,
    layouts: config.layouts.map(l => ({ ...l, modeLocked: l.modeLocked || l.published })),
    version: current.version + 1,
    updatedAt: now.toISOString(),
  };
  await repo.backup(current);
  if (checkBaseline) {
    const baseline = await repo.readBackup(`backups-v4/snapshot-v${current.version}.json`);
    if (JSON.stringify(baseline) !== JSON.stringify(current))
      throw new ServiceError(409, 'backup_conflict', '恢复前版本与已保存快照不一致');
  }
  await repo.save(next, expectedVersion);
  return next;
}
export interface ContentManifest {
  format: "idv-content";
  formatVersion: 2;
  config: MapConfigV4;
  assets: {
    key: string;
    url: string;
  }[];
}
export async function exportContent(repo: ContentRepository, storage: AssetStorage): Promise<ContentManifest> {
  const config = checkedConfig(await repo.read());
  return {
    format: "idv-content",
    formatVersion: 2,
    config,
    assets: assetKeys(config).map((key) => ({ key, url: storage.url(key) })),
  };
}
/** Keep post-backup additions as tombstones; never recycle IDs on restore. */
export function preserveIdentities(restored: MapConfigV4, current: MapConfigV4, now = new Date()): MapConfigV4 {
  const result = structuredClone(restored);
  const merge = <T extends {
    id: string;
  }>(target: T[], existing: T[], hide: (v: T) => T) => {
    for (const item of existing)
      if (!target.some(v => v.id === item.id))
        target.push(hide(structuredClone(item)));
  };
  merge(result.difficulties, current.difficulties, v => ({ ...v, archived: true }));
  merge(result.entranceTypes, current.entranceTypes, v => ({ ...v, archived: true }));
  for (const map of current.gameMaps)
    if (!result.gameMaps.some((m) => m.id === map.id))
      result.gameMaps.push({ ...map, published: false });
  for (const map of current.gameMaps)
    if (map.deletedAt) {
      const target = result.gameMaps.find((m) => m.id === map.id)!;
      target.deletedAt = map.deletedAt;
      target.published = false;
    }
  for (const map of current.gameMaps) {
    const target = result.gameMaps.find(m => m.id === map.id)!;
    for (const d of map.difficulties) {
      const restoredDifficulty = target.difficulties.find(n => n.difficultyId === d.difficultyId);
      if (!restoredDifficulty)
        target.difficulties.push({ ...structuredClone(d), visible: false });
      else {
        merge(restoredDifficulty.floors, d.floors, f => ({ ...f, visible: false }));
        for (const [type, filter] of Object.entries(d.entranceFilters ?? {})) {
          restoredDifficulty.entranceFilters ??= {};
          restoredDifficulty.entranceFilters[type] ??= { filterLabel: filter.filterLabel, filterOptions: [] };
          merge(restoredDifficulty.entranceFilters[type].filterOptions, filter.filterOptions, o => ({ ...o, archived: true }));
        }
      }
    }
  }
  for (const l of current.layouts) {
    const index = result.layouts.findIndex((item) => item.id === l.id);
    if (index < 0)
      result.layouts.push({
        ...l,
        published: false,
        deletedAt: now.toISOString(),
      });
    else if (l.deletedAt)
      result.layouts[index] = {
        ...result.layouts[index]!,
        published: false,
        deletedAt: l.deletedAt,
      };
    const target = result.layouts.find(item => item.id === l.id)!;
    if (l.modeLocked && target.mode !== l.mode)
      Object.assign(target, structuredClone(l), { published: false });
    target.modeLocked = target.modeLocked || l.modeLocked;
    for (const e of l.entrances) {
      const restoredEntry = target.entrances.find(v => v.id === e.id);
      if (!restoredEntry)
        target.entrances.push({ ...structuredClone(e), deletedAt: e.deletedAt ?? now.toISOString() });
      else if (e.deletedAt)
        restoredEntry.deletedAt = e.deletedAt;
    }
  }
  for (const map of current.gameMaps)
    if (map.purgedAt) {
      result.gameMaps.find(m => m.id === map.id)!.purgedAt = map.purgedAt;
      purgeGameMap(result, map.id, new Date(map.purgedAt));
    }
  return result;
}
/** Callable from any scheduler; does not depend on a Worker context. */
export async function maintenance(repo: ContentRepository, statistics?: StatisticsRepository, now = new Date()): Promise<void> {
  const outcomes = await Promise.allSettled([
    repo.read().then((c) => repo.backup(checkedConfig(c))),
    statistics?.prune(new Date(Date.parse(new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10) +
      "T00:00:00+08:00") -
      89 * 86400000).toISOString()),
  ]);
  const failure = outcomes.find((r) => r.status === "rejected");
  if (failure?.status === "rejected")
    throw failure.reason;
}
