import { GAME_MODES, MODE_LABELS, ENTRANCE_TYPES, ENTRANCE_LABELS, FLOOR_ORDER, FLOOR_LABELS, REQUIRED_LAYOUTS, DIRECTIONS_V2, DIRECTION_LABELS, PASSAGES_V2, PASSAGE_LABELS, ENABLED_ENTRANCES, type AssetRef, type PublicEntranceV2 } from './map-v2';
import { migrateV2ToV3, normalizeEntranceRules, validateMapConfigV3, validPixelRect, type MapConfigV3, type PixelRect, type PublicMapConfigV4, type PublicMapConfigV5 } from './map-v3';
import { isContentAssetForRole } from './media-paths.mjs';
import { validLayeredSource, type LayeredSourceV1 } from './layered-source';
import { definitionReferences } from './definition-references';
import { migrateOfficialIdentity, migratePublicOfficialIdentity, officialConfigIssues } from './official-layout';
export { resolveFloorSource } from './map-client';
export type DifficultyId = string;
export type EntranceTypeId = string;
export type FloorId = string;
export type ViewportOrientation = 'horizontal' | 'vertical';
interface VectorGeometry {
  viewBox: string;
  logicalWidth: number;
  logicalHeight: number;
}
interface RasterGeometry {
  rasterWidth: number;
  rasterHeight: number;
}
export interface VectorViewRef extends VectorGeometry, RasterGeometry {
  svgKey: string;
  rasterKey: string;
  routeSvgKey?: string;
  routes?: RouteViewRef[];
}
export interface RouteChoice {
  routeId: string;
  name: string;
}
export interface RouteViewRef extends RouteChoice {
  routeSvgKey: string;
  rasterKey: string;
  deletedAt?: string | null;
}
export interface PublicRouteViewV6 extends RouteChoice {
  routeSvgUrl: string;
  rasterUrl: string;
}
interface LayoutPresentation<View> {
  full?: Partial<Record<ViewportOrientation, View>>;
  floors?: Partial<Record<string, View>>;
}
export interface LayoutPresentationV4 extends LayoutPresentation<VectorViewRef> {}
export interface EntranceVectorRef extends VectorGeometry {
  svgKey: string;
}
export interface PublicVectorViewV6 extends VectorGeometry, RasterGeometry {
  svgUrl: string;
  rasterUrl: string;
  routeSvgUrl?: string;
  routes?: PublicRouteViewV6[];
}
export interface PublicLayoutPresentationV6 extends LayoutPresentation<PublicVectorViewV6> {}
export interface PublicEntranceVectorV6 extends VectorGeometry {
  svgUrl: string;
}
export interface Definition {
  id: string;
  name: string;
  sort: number;
  archived?: boolean;
  deletedAt?: string | null;
}
export interface DifficultyDefinition extends Definition {
  officialCode?: string;
}
export interface FloorDefinition extends Definition {
  visible: boolean;
}
export type EntranceDefinition = Definition;
export interface EntranceFilter {
  filterLabel: string;
  filterOptions: Definition[];
}
export interface MapDifficulty {
  difficultyId: string;
  sort: number;
  visible: boolean;
  deletedAt?: string | null;
  floors: FloorDefinition[];
  entranceFilters?: Record<string, EntranceFilter>;
  entranceRules: {
    allowed: string[];
    enabled: string[];
  };
}
export interface GameMapV4 {
  id: string;
  name: string;
  sort: number;
  published: boolean;
  season?: string;
  deletedAt?: string | null;
  purgedAt?: string | null;
  difficulties: MapDifficulty[];
}
export interface EntranceV4 {
  id: string;
  type: string;
  filterValue?: string;
  image?: AssetRef;
  thumb?: AssetRef;
  vector?: EntranceVectorRef;
  deletedAt?: string | null;
}
export interface LayoutV4 {
  id: number;
  gameMapId: string;
  mode: string;
  officialNumber?: string;
  officialLayoutId?: string;
  baseOnly?: true;
  modeLocked: boolean;
  name: string;
  displayName: string;
  remarks: string;
  sort: number;
  published: boolean;
  deletedAt?: string | null;
  legacyNames?: string[];
  floorImages: Partial<Record<string, AssetRef>>;
  presentation?: LayoutPresentationV4;
  layeredSource?: LayeredSourceV1;
  floorRegions?: {
    sourceKey: string;
    imageWidth: number;
    imageHeight: number;
    regions: Record<string, PixelRect>;
  };
  entrances: EntranceV4[];
}
export interface MapConfigV4 {
  schemaVersion: 4;
  version: number;
  updatedAt: string;
  officialIdentityVersion?: 1;
  difficulties: DifficultyDefinition[];
  entranceTypes: EntranceDefinition[];
  gameMaps: GameMapV4[];
  layouts: LayoutV4[];
}
export interface PublicEntranceV6 {
  id: string;
  type: string;
  typeLabel: string;
  filterValue?: string;
  filterLabel?: string;
  imageUrl: string;
  thumbUrl: string;
  vector?: PublicEntranceVectorV6;
}
export interface PublicGameMapV6 extends Omit<GameMapV4, 'deletedAt' | 'purgedAt' | 'difficulties'> {
  difficulties: {
    difficultyId: string;
    sort: number;
    floors: FloorDefinition[];
    enabledEntrances: string[];
    entranceFilters?: Record<string, EntranceFilter>;
  }[];
}
export interface PublicLayoutV6 extends Omit<LayoutV4, 'officialLayoutId' | 'modeLocked' | 'published' | 'deletedAt' | 'floorImages' | 'floorRegions' | 'presentation' | 'layeredSource' | 'entrances' | 'legacyNames'> {
  legacyNames: string[];
  floorImages: Partial<Record<string, {
    url: string;
  }>>;
  floorRegions?: {
    sourceUrl: string;
    imageWidth: number;
    imageHeight: number;
    regions: Record<string, PixelRect>;
  };
  entrances: PublicEntranceV6[];
  presentation?: PublicLayoutPresentationV6;
  /** Client-only reference, attached after validating the wire document. */
  floorDefinitions?: FloorDefinition[];
}
export interface PublicMapConfigV6 {
  schemaVersion: 6;
  dataVersion: number;
  updatedAt: string;
  defaultFloor: 'full';
  dictionaries: {
    modes: DifficultyDefinition[];
    entrances: EntranceDefinition[];
  };
  gameMaps: PublicGameMapV6[];
  layouts: PublicLayoutV6[];
}
export const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
function validViewBox(value: unknown) {
  if (typeof value !== 'string') return false;
  const parts = value.trim().split(/\s*,\s*|\s+/);
  if (parts.length !== 4 || !parts.every(p => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(p) && Number.isFinite(Number(p)))) return false;
  return Number(parts[2]) > 0 && Number(parts[3]) > 0;
}
type MediaRole = Parameters<typeof isContentAssetForRole>[1];
type MediaFormat = '.svg' | '.webp';
type MediaValidator = (value: unknown, role: MediaRole, extension: MediaFormat) => boolean;
const mediaKey: MediaValidator = (value, role, extension) =>
  isContentAssetForRole(value, role) && value.endsWith(extension);
function validVectorGeometry(view: Record<string, unknown>) {
  return validViewBox(view.viewBox) && positive(view.logicalWidth) && positive(view.logicalHeight);
}
function validEntranceVector(view: unknown, fields: 'Key' | 'Url', media: MediaValidator) {
  return obj(view) && validVectorGeometry(view) && media(view[`svg${fields}`], 'entrance', '.svg');
}
function validPresentation(value: unknown, floors: Set<string>, fields: 'Key' | 'Url', media: MediaValidator) {
  if (!obj(value)) return false;
  const names = new Map<string, string>();
  const validRoutes = (routes: unknown, role: MediaRole) => {
    if (routes === undefined) return true;
    if (!Array.isArray(routes)) return false;
    const ids = new Set<string>();
    for (const route of routes) {
      if (!obj(route) || !validId(route.routeId) || route.routeId === 'legacy' || ids.has(route.routeId) ||
          typeof route.name !== 'string' || !route.name.trim() ||
          (route.deletedAt !== undefined && (fields === 'Url' ||
            (route.deletedAt !== null && (typeof route.deletedAt !== 'string' || !Number.isFinite(Date.parse(route.deletedAt)))))) ||
          (names.has(route.routeId) && names.get(route.routeId) !== route.name) ||
          !media(route[`routeSvg${fields}`], 'route', '.svg') || !media(route[`raster${fields}`], role, '.webp')) return false;
      names.set(route.routeId, route.name);
      ids.add(route.routeId);
    }
    return true;
  };
  const view = (v: unknown, role: 'full' | 'fullVertical' | 'floor') => obj(v) && validVectorGeometry(v) &&
    Number.isSafeInteger(v.rasterWidth) && v.rasterWidth > 0 && Number.isSafeInteger(v.rasterHeight) && v.rasterHeight > 0 &&
    media(v[`svg${fields}`], role, '.svg') && media(v[`raster${fields}`], role, '.webp') &&
    (v[`routeSvg${fields}`] === undefined || media(v[`routeSvg${fields}`], 'route', '.svg')) && validRoutes(v.routes, role);
  const { full, floors: floorViews } = value;
  return (full === undefined || (obj(full) && Object.keys(full).every(direction => direction === 'horizontal' || direction === 'vertical') &&
    (full.horizontal === undefined || view(full.horizontal, 'full')) &&
    (full.vertical === undefined || view(full.vertical, 'fullVertical')))) &&
    (floorViews === undefined || (obj(floorViews) && Object.entries(floorViews).every(([id, v]) =>
      id !== 'full' && floors.has(id) && view(v, 'floor'))));
}
const sorted = <T extends {
  sort: number;
}>(values: readonly T[]): T[] => [...values].sort((a, b) => a.sort - b.sort);
export function legacyDefinitions() {
  return {
    difficulties: GAME_MODES.map((id, i) => ({ id, name: MODE_LABELS[id], sort: (i + 1) * 10 })),
    entranceTypes: ENTRANCE_TYPES.map((id, i) => ({
      id, name: ENTRANCE_LABELS[id], sort: (i + 1) * 10,
      filterLabel: id === 'front' ? '通道' : '方向', filterOptions: (id === 'front' ? PASSAGES_V2 : DIRECTIONS_V2).map((value, index) => ({
        id: value, name: id === 'front' ? PASSAGE_LABELS[value as keyof typeof PASSAGE_LABELS] : DIRECTION_LABELS[value as keyof typeof DIRECTION_LABELS], sort: (index + 1) * 10
      }))
    })),
  };
}
export function migrateV3ToV4(value: MapConfigV3): MapConfigV4 {
  const check = validateMapConfigV3(value);
  if (!check.valid)
    throw new Error(check.errors.join('\n'));
  const c = normalizeEntranceRules(value);
  return migrateEntranceFilters({
    schemaVersion: 4, version: c.version, updatedAt: c.updatedAt, ...legacyDefinitions(),
    gameMaps: c.gameMaps.map(({ entranceRules, modeVisibility, ...m }) => ({
      ...m, difficulties: GAME_MODES.map((mode, i) => ({
        difficultyId: mode, sort: (i + 1) * 10, visible: modeVisibility![mode],
        floors: FLOOR_ORDER.filter(f => f !== 'full' && (REQUIRED_LAYOUTS[mode].includes(f) || c.layouts.some(l => l.gameMapId === m.id && l.mode === mode && (l.floorImages[f] || l.floorRegions?.regions[f])))).map((id, index) => ({ id, name: FLOOR_LABELS[id], sort: (index + 1) * 10, visible: true })),
        entranceRules: structuredClone(entranceRules![mode]),
      }))
    })),
    layouts: c.layouts.map(l => ({
      ...l, modeLocked: true, floorImages: { ...l.floorImages }, floorRegions: l.floorRegions ? structuredClone(l.floorRegions) as LayoutV4['floorRegions'] : undefined,
      entrances: l.entrances.map(({ direction, passage, ...e }) => ({ ...e, ...(e.type === 'front' ? passage ? { filterValue: passage } : {} : direction ? { filterValue: direction } : {}) })),
    })),
  });
}
export function normalizeMapConfigV4(value: unknown): MapConfigV4 {
  if (!obj(value))
    throw new Error('配置必须是对象');
  if (value.schemaVersion === 2)
    return migrateOfficialIdentity(migrateV3ToV4(migrateV2ToV3(value as any)));
  if (value.schemaVersion === 3)
    return migrateOfficialIdentity(migrateV3ToV4(value as MapConfigV3));
  const normalized = migrateOfficialIdentity(migrateEntranceFilters(value as MapConfigV4));
  const check = validateNormalizedMapConfigV4(normalized);
  if (!check.valid)
    throw new Error(check.errors.join('\n'));
  return normalized;
}

/** Read legacy entrance-owned classifications without writing or sharing drafts. */
function migrateEntranceFilters<T extends { entranceTypes: EntranceDefinition[]; gameMaps: { difficulties: { difficultyId: string; entranceFilters?: Record<string, EntranceFilter> }[] }[] }>(value: T): T {
  if (!Array.isArray(value.entranceTypes) || !value.entranceTypes.some(e => obj(e) && ('filterLabel' in e || 'filterOptions' in e))) return value;
  const filters = Object.fromEntries(value.entranceTypes.filter(e => 'filterLabel' in e || 'filterOptions' in e).map(e => {
    const legacy = e as EntranceDefinition & EntranceFilter;
    return [e.id, { filterLabel: legacy.filterLabel, filterOptions: legacy.filterOptions }];
  }));
  return { ...value,
    entranceTypes: value.entranceTypes.map(({ id, name, sort, archived, deletedAt }) => ({ id, name, sort, ...(archived !== undefined ? { archived } : {}), ...(deletedAt !== undefined ? { deletedAt } : {}) })),
    gameMaps: value.gameMaps.map(m => ({ ...m, difficulties: m.difficulties.map(d => ({ ...d,
      entranceFilters: d.entranceFilters ?? structuredClone(filters),
    })) })),
  };
}
export function entranceFilterFor(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string, type: string): EntranceFilter | undefined {
  return difficultyFor(map, mode)?.entranceFilters?.[type];
}
export function difficultyFor(map: GameMapV4 | undefined, mode: string): MapDifficulty | undefined;
export function difficultyFor(map: PublicGameMapV6 | undefined, mode: string): PublicGameMapV6['difficulties'][number] | undefined;
export function difficultyFor(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string): MapDifficulty | PublicGameMapV6['difficulties'][number] | undefined;
export function difficultyFor(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string) {
  return map?.difficulties.find(d => d.difficultyId === mode);
}
export function configuredEntranceTypes(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string): string[] {
  const d = difficultyFor(map, mode);
  return !d || ('deletedAt' in d && d.deletedAt) ? [] : 'entranceRules' in d ? d.entranceRules.enabled : d.enabledEntrances;
}
export function enabledEntranceTypes(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string): string[] {
  const d = difficultyFor(map, mode);
  return d && (!('visible' in d) || d.visible) ? configuredEntranceTypes(map, mode) : [];
}
export function allowedEntranceTypes(map: GameMapV4 | undefined, mode: string): string[] {
  return difficultyFor(map, mode)?.entranceRules.allowed ?? [];
}
export function availableModes(map: GameMapV4 | PublicGameMapV6 | undefined): string[] {
  return [...(map?.difficulties ?? [])].sort((a, b) => a.sort - b.sort).filter(d => enabledEntranceTypes(map, d.difficultyId).length).map(d => d.difficultyId);
}
export function defaultEntrance(map: GameMapV4 | PublicGameMapV6 | undefined, mode: string) {
  return enabledEntranceTypes(map, mode)[0];
}
export function completeEntrance(e: EntranceV4) {
  return !e.deletedAt && !!e.image;
}
export function layoutPublicationIssues(l: LayoutV4, map?: GameMapV4, requireOpen = true): string[] {
  const issues = !l.floorImages.full ? ['缺少全图'] : [];
  const types = configuredEntranceTypes(map, l.mode);
  if (l.baseOnly) {
    if (l.entrances.some(e => !e.deletedAt)) issues.push('底图首发不能含入口');
    const views = [...Object.values(l.presentation?.full ?? {}), ...Object.values(l.presentation?.floors ?? {})];
    if (views.some(view => view?.routeSvgKey || view?.routes?.length)) issues.push('底图首发不能含路线');
  } else if (requireOpen && !l.entrances.some(e => types.includes(e.type) && completeEntrance(e)))
    issues.push('至少补齐一个已配置开放入口的入口图');
  return issues;
}
export function entranceAvailabilityIssues(next: MapConfigV4, previous: MapConfigV4): string[] {
  const ready = (c: MapConfigV4) => new Set(c.layouts.filter(l => l.published && !l.deletedAt && l.floorImages.full).flatMap(l => l.entrances.filter(completeEntrance).map(e => `${l.gameMapId}/${l.mode}/${e.type}`)));
  const before = ready(previous), after = ready(next), oldMaps = new Map(previous.gameMaps.map(m => [m.id, m]));
  const modeNames = new Map(next.difficulties.map(d => [d.id, d.name]));
  const entranceNames = new Map(next.entranceTypes.map(t => [t.id, t.name]));
  const errors: string[] = [];
  for (const m of next.gameMaps)
    if (m.published && !m.deletedAt)
      for (const mode of availableModes(m))
        for (const type of enabledEntranceTypes(m, mode)) {
          const key = `${m.id}/${mode}/${type}`, old = oldMaps.get(m.id);
          if (!after.has(key) && (!old?.published || old.deletedAt || !enabledEntranceTypes(old, mode).includes(type) || before.has(key))) {
            const modeLabel = modeNames.get(mode) || MODE_LABELS[mode as keyof typeof MODE_LABELS] || mode;
            const entranceLabel = entranceNames.get(type) || ENTRANCE_LABELS[type as keyof typeof ENTRANCE_LABELS] || type;
            errors.push(`地图 ${m.name}：${modeLabel} · ${entranceLabel} 没有已发布的完整资料，请先补充完整布局或关闭开放`);
          }
        }
  return errors;
}
export function validateMapConfigV4(value: unknown): {
  valid: boolean;
  errors: string[];
} {
  try {
    return validateMapConfigV4Unchecked(obj(value) ? migrateOfficialIdentity(migrateEntranceFilters(value as MapConfigV4)) : value);
  }
  catch {
    return { valid: false, errors: ['配置集合或引用结构无效'] };
  }
}
function validateNormalizedMapConfigV4(value: unknown): {
  valid: boolean;
  errors: string[];
} {
  try {
    return validateMapConfigV4Unchecked(value);
  }
  catch {
    return { valid: false, errors: ['配置集合或引用结构无效'] };
  }
}
function validateMapConfigV4Unchecked(value: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!obj(value) || value.schemaVersion !== 4 || !Number.isSafeInteger(value.version) || value.version < 0 || typeof value.updatedAt !== 'string')
    return { valid: false, errors: ['配置版本或元数据无效'] };
  const c = value as MapConfigV4;
  const definitions = (items: unknown, path: string): Set<string> => {
    const ids = new Set<string>();
    if (!Array.isArray(items)) {
      errors.push(`${path}必须是数组`);
      return ids;
    }
    for (const d of items) {
      if (!obj(d) || !validId(d.id) || ids.has(d.id) || typeof d.name !== 'string' || !d.name.trim() || !Number.isFinite(d.sort) || (d.archived !== undefined && typeof d.archived !== 'boolean') || (d.deletedAt != null && (typeof d.deletedAt !== 'string' || !Number.isFinite(Date.parse(d.deletedAt)))))
        errors.push(`${path}标识、名称或排序无效`);
      else
        ids.add(d.id);
    }
    return ids;
  };
  const modes = definitions(c.difficulties, '难度'), types = definitions(c.entranceTypes, '入口');
  if (!Array.isArray(c.entranceTypes) || !Array.isArray(c.gameMaps) || !Array.isArray(c.layouts))
    return { valid: false, errors: [...errors, '配置集合无效'] };
  const maps = new Map<string, GameMapV4>();
  for (const m of c.gameMaps) {
    if (!obj(m) || !validId(m.id) || maps.has(m.id) || typeof m.name !== 'string' || !m.name.trim() || !Number.isFinite(m.sort) || typeof m.published !== 'boolean' || !Array.isArray(m.difficulties)) {
      errors.push('地图无效或重复');
      continue;
    }
    maps.set(m.id, m);
    if (m.purgedAt != null && (typeof m.purgedAt !== 'string' || !Number.isFinite(Date.parse(m.purgedAt)) || !m.deletedAt || m.published || m.difficulties.some(d => !d.deletedAt || d.visible)))
      errors.push('已从回收站删除的地图不能恢复或发布');
    const used = new Set<string>();
    for (const d of m.difficulties) {
      if (!obj(d) || !modes.has(d.difficultyId) || used.has(d.difficultyId) || typeof d.visible !== 'boolean' || !Number.isFinite(d.sort)) {
        errors.push('地图关联难度无效或重复');
        continue;
      }
      used.add(d.difficultyId);
      if (d.entranceFilters !== undefined && !obj(d.entranceFilters)) errors.push('地图入口分类配置无效');
      for (const [type, filter] of Object.entries(d.entranceFilters ?? {})) {
        if (!types.has(type) || !obj(filter) || typeof filter.filterLabel !== 'string' || (filter.filterOptions?.length && !filter.filterLabel.trim())) {
          errors.push('地图入口分类类型无效');
          continue;
        }
        definitions(filter.filterOptions, '分类');
      }
      const floors = definitions(d.floors, '楼层');
      if (floors.has('full') || d.floors?.some(f => typeof f.visible !== 'boolean'))
        errors.push('楼层显示配置无效');
      if (!obj(d.entranceRules)) {
        errors.push('入口规则无效');
        continue;
      }
      for (const field of ['allowed', 'enabled'] as const)
        if (!Array.isArray(d.entranceRules[field]) || new Set(d.entranceRules[field]).size !== d.entranceRules[field].length || d.entranceRules[field].some(t => !types.has(t)))
          errors.push('入口规则包含无效或重复标识');
      if (Array.isArray(d.entranceRules.allowed) && Array.isArray(d.entranceRules.enabled) && d.entranceRules.enabled.some(t => !d.entranceRules.allowed.includes(t)))
        errors.push('开放入口必须允许录入');
      if (d.visible && !d.deletedAt && !d.entranceRules.enabled.length &&
          !c.layouts.some(layout => layout?.baseOnly && layout.gameMapId === m.id && layout.mode === d.difficultyId))
        errors.push('显示难度请至少配置一个开放入口');
    }
  }
  const layoutIds = new Set<number>(), entranceIds = new Set<string>(), used = new Set<string>();
  const entryDefs = new Map(c.entranceTypes.map(e => [e.id, e]));
  const diffMeta = new Map<MapDifficulty, { floors: Set<string>; allowed: Set<string>; filterOptions: Map<string, Set<string>> }>();
  const asset = (a: unknown, role: MediaRole) => obj(a) && mediaKey(a.key, role, '.webp');
  for (const l of c.layouts) {
    if (!obj(l) || !Number.isSafeInteger(l.id) || layoutIds.has(l.id) || (l.baseOnly !== undefined && l.baseOnly !== true) || typeof l.modeLocked !== 'boolean' || typeof l.published !== 'boolean' || !Number.isFinite(l.sort) || typeof l.name !== 'string' || typeof l.displayName !== 'string' || typeof l.remarks !== 'string' || !l.name.trim() || !l.displayName.trim()) {
      errors.push('布局身份或元数据无效');
      continue;
    }
    layoutIds.add(l.id);
    const map = maps.get(l.gameMapId);
    const d = difficultyFor(map, l.mode);
    if (!d || !obj(l.floorImages) || !Array.isArray(l.entrances)) {
      errors.push(`布局 ${l.id} 的关联或素材集合无效`);
      continue;
    }
    if ((map?.purgedAt && (!l.deletedAt || l.published)) || (d.deletedAt && !l.deletedAt))
      errors.push(`布局 ${l.id} 关联的地图或难度已移除`);
    let meta = diffMeta.get(d);
    if (!meta) {
      const floors = new Set(['full']);
      for (const f of d.floors) floors.add(f.id);
      const allowed = new Set(d.entranceRules.allowed);
      const filterOptions = new Map<string, Set<string>>();
      if (d.entranceFilters) {
        for (const type in d.entranceFilters) {
          const opts = d.entranceFilters[type]?.filterOptions;
          if (opts) {
            const set = new Set<string>();
            for (const o of opts) set.add(o.id);
            filterOptions.set(type, set);
          }
        }
      }
      meta = { floors, allowed, filterOptions };
      diffMeta.set(d, meta);
    }
    const { floors, allowed, filterOptions } = meta;
    if (l.presentation !== undefined && !validPresentation(l.presentation, floors, 'Key', mediaKey))
      errors.push(`布局 ${l.id} 的矢量地图无效`);
    if (l.layeredSource !== undefined && !validLayeredSource(l))
      errors.push(`布局 ${l.id} 的分层源与当前底图或输出不符`);
    for (const id in l.floorImages)
      if (!floors.has(id) || !asset(l.floorImages[id], id === 'full' ? 'full' : 'floor'))
        errors.push(`布局 ${l.id} 的楼层图片无效`);
    if (l.floorRegions !== undefined) {
      const r = l.floorRegions;
      if (!obj(r) || !l.floorImages.full || typeof r.sourceKey !== 'string' || r.sourceKey !== l.floorImages.full.key || !Number.isSafeInteger(r.imageWidth) || !Number.isSafeInteger(r.imageHeight) || r.imageWidth <= 0 || r.imageHeight <= 0 || !obj(r.regions))
        errors.push(`布局 ${l.id} 的区域来源无效`);
      else
        for (const id in r.regions)
          if (id === 'full' || !floors.has(id) || l.floorImages[id] || !validPixelRect(r.regions[id], r.imageWidth, r.imageHeight))
            errors.push(`布局 ${l.id} 的楼层区域无效`);
    }
    used.clear();
    for (const e of l.entrances) {
      const def = entryDefs.get(e?.type);
      if (!obj(e) || typeof e.id !== 'string' || !e.id || entranceIds.has(e.id) || !def || (!e.deletedAt && used.has(e.type))) {
        errors.push(`布局 ${l.id} 的入口标识无效或重复`);
        continue;
      }
      entranceIds.add(e.id);
      if (!e.deletedAt)
        used.add(e.type);
      if (!l.deletedAt && !e.deletedAt && !allowed.has(e.type))
        errors.push(`布局 ${l.id} 的入口不允许录入`);
      if (e.filterValue !== undefined && !filterOptions.get(e.type)?.has(e.filterValue))
        errors.push(`布局 ${l.id} 的分类不存在`);
      if ((e.image && !asset(e.image, 'entrance')) || (e.thumb && !asset(e.thumb, 'thumb')))
        errors.push(`布局 ${l.id} 的入口图片无效`);
      if (e.vector !== undefined && !validEntranceVector(e.vector, 'Key', mediaKey))
        errors.push(`布局 ${l.id} 的矢量入口无效`);
    }
    if (l.published && !l.deletedAt && (!l.floorImages.full || l.baseOnly))
      errors.push(...layoutPublicationIssues(l, map, false).map(e => `布局 ${l.id}：${e}`));
  }
  errors.push(...officialConfigIssues(
    errors.length ? c.layouts.filter(obj) : c.layouts,
    { gameMaps: errors.length ? c.gameMaps.filter(obj) : c.gameMaps, difficulties: errors.length ? c.difficulties.filter(obj) : c.difficulties },
  ));
  if (!errors.length) {
    // Most reads have no deleted definitions; build the index only when needed.
    let refs: ReturnType<typeof definitionReferences> | undefined;
    const references = () => refs ??= definitionReferences(c);
    for (const d of c.difficulties)
      if (d.deletedAt && references().difficulties.has(d.id))
        errors.push(`难度「${d.name}」仍有引用，不能删除`);
    for (const e of c.entranceTypes) {
      if (e.deletedAt && references().entranceTypes.has(e.id))
        errors.push(`入口「${e.name}」仍有引用，不能删除`);
    }
    for (const m of c.gameMaps)
      for (const d of m.difficulties) {
        for (const [type, filter] of Object.entries(d.entranceFilters ?? {}))
          for (const o of filter.filterOptions)
            if (o.deletedAt && references().filterOptions.has(`${m.id}/${d.difficultyId}/${type}/${o.id}`))
              errors.push(`分类「${m.name} / ${o.name}」仍有引用，不能删除`);
        for (const f of d.floors)
          if (f.deletedAt && references().floors.has(`${m.id}/${d.difficultyId}/${f.id}`))
            errors.push(`楼层「${m.name} / ${f.name}」仍有图片或区域引用，不能删除`);
      }
  }
  return { valid: !errors.length, errors };
}
export function assetKeysV4(c: MapConfigV4): string[] {
  const keys = c.layouts.flatMap(l => [
    ...Object.values(l.floorImages).map(a => a?.key),
    ...[...Object.values(l.presentation?.full ?? {}), ...Object.values(l.presentation?.floors ?? {})]
      .flatMap(v => v ? [v.svgKey, v.rasterKey, v.routeSvgKey, ...(v.routes ?? []).flatMap(r => [r.routeSvgKey, r.rasterKey])] : []),
    ...l.entrances.flatMap(e => [e.image?.key, e.thumb?.key, e.vector?.svgKey]),
  ]);
  return [...new Set(keys.filter((k): k is string => !!k))].sort();
}
export function toPublicMapConfigV6(c: MapConfigV4, base: string, svgBase = base, includeBaseMaps = false): PublicMapConfigV6 {
  c = migrateEntranceFilters(c);
  const mediaBase = base.replace(/\/$/, '');
  const mediaUrl = (key: string) => `${mediaBase}/${key}`;
  const svgPrefix = svgBase.replace(/\/$/, '');
  const svgUrl = (key: string) => `${svgPrefix}/${key}`;
  const url = (a: AssetRef) => mediaUrl(a.key);
  const publicView = ({ svgKey, rasterKey, routeSvgKey, routes, viewBox, logicalWidth, logicalHeight, rasterWidth, rasterHeight }: VectorViewRef): PublicVectorViewV6 => {
    const active = routes?.filter(route => !route.deletedAt);
    return {
      svgUrl: svgUrl(svgKey), rasterUrl: mediaUrl(rasterKey), ...(routeSvgKey ? { routeSvgUrl: svgUrl(routeSvgKey) } : {}),
      ...(active?.length ? { routes: active.map(r => ({
        routeId: r.routeId, name: r.name, routeSvgUrl: svgUrl(r.routeSvgKey), rasterUrl: mediaUrl(r.rasterKey),
      })) } : {}),
      viewBox, logicalWidth, logicalHeight, rasterWidth, rasterHeight,
    };
  };
  const maps = new Map<string, GameMapV4>();
  for (const m of c.gameMaps) if (m.published && !m.deletedAt) maps.set(m.id, m);
  const types = new Map<string, EntranceDefinition>();
  for (const e of c.entranceTypes) types.set(e.id, e);
  const ready = new Map<string, Set<string>>();
  const usedModes = new Set<string>(), usedTypes = new Set<string>();
  const diffCache = new Map<MapDifficulty, { ids: Set<string>; filterNames: Map<string, Map<string, string>> }>();
  const layouts: PublicLayoutV6[] = [];
  for (const l of sorted(c.layouts)) {
    const m = maps.get(l.gameMapId), d = difficultyFor(m, l.mode);
    if (!m || !d || !d.visible || d.deletedAt || !l.published || l.deletedAt || !l.floorImages.full)
      continue;
    const enabled = d.entranceRules.enabled;
    let cached = diffCache.get(d);
    if (!cached) {
      const ids = new Set(['full']);
      for (const f of d.floors) if (f.visible && !f.deletedAt) ids.add(f.id);
      const filterNames = new Map<string, Map<string, string>>();
      if (d.entranceFilters) {
        for (const type in d.entranceFilters) {
          const opts = d.entranceFilters[type]?.filterOptions;
          if (opts) {
            const byId = new Map<string, string>();
            for (const o of opts) byId.set(o.id, o.name);
            filterNames.set(type, byId);
          }
        }
      }
      cached = { ids, filterNames };
      diffCache.set(d, cached);
    }
    const { ids, filterNames } = cached;
    const matching: EntranceV4[] = [];
    for (const e of l.entrances) if (!e.deletedAt && e.image && enabled.includes(e.type)) matching.push(e);
    if (matching.length > 1) matching.sort((a, b) => enabled.indexOf(a.type) - enabled.indexOf(b.type));
    const entrances: PublicEntranceV6[] = [];
    for (const e of matching) {
      const def = types.get(e.type)!;
      const vector = e.vector;
      entrances.push({
        id: e.id, type: e.type, typeLabel: def.name,
        ...(e.filterValue ? { filterValue: e.filterValue, filterLabel: filterNames.get(e.type)!.get(e.filterValue)! } : {}),
        imageUrl: url(e.image!), thumbUrl: url(e.thumb ?? e.image!),
        ...(vector ? { vector: { svgUrl: svgUrl(vector.svgKey), viewBox: vector.viewBox, logicalWidth: vector.logicalWidth, logicalHeight: vector.logicalHeight } } : {}),
      });
    }
    if (!entrances.length && !(includeBaseMaps && l.baseOnly))
      continue;
    usedModes.add(l.mode);
    const key = `${m.id}/${d.difficultyId}`;
    let readySet = ready.get(key);
    if (!readySet) {
      readySet = new Set();
      ready.set(key, readySet);
    }
    for (const e of entrances) {
      readySet.add(e.type);
      usedTypes.add(e.type);
    }
    let floorRegions: PublicLayoutV6['floorRegions'];
    if (l.floorRegions) {
      const regions: Record<string, PixelRect> = {};
      let hasRegion = false;
      for (const id in l.floorRegions.regions) {
        if (ids.has(id)) {
          regions[id] = l.floorRegions.regions[id]!;
          hasRegion = true;
        }
      }
      if (hasRegion) {
        floorRegions = {
          sourceUrl: url(l.floorImages.full), imageWidth: l.floorRegions.imageWidth, imageHeight: l.floorRegions.imageHeight, regions
        };
      }
    }
    let presentation: PublicLayoutPresentationV6 | undefined;
    if (l.presentation) {
      const horizontal = l.presentation.full?.horizontal, vertical = l.presentation.full?.vertical;
      const vectorFloors = l.presentation.floors
        ? Object.entries(l.presentation.floors).flatMap(([id, view]) => ids.has(id) && view ? [[id, publicView(view)] as const] : [])
        : [];
      if (horizontal || vertical || vectorFloors.length) {
        presentation = {
          ...(horizontal || vertical ? { full: { ...(horizontal ? { horizontal: publicView(horizontal) } : {}), ...(vertical ? { vertical: publicView(vertical) } : {}) } } : {}),
          ...(vectorFloors.length ? { floors: Object.fromEntries(vectorFloors) } : {}),
        };
      }
    }
    const floorImages: Record<string, { url: string }> = {};
    for (const id in l.floorImages) {
      const a = l.floorImages[id];
      if (ids.has(id) && a) floorImages[id] = { url: url(a) };
    }
    layouts.push({
      ...(l.baseOnly ? { baseOnly: true as const } : {}),
      ...(l.officialNumber ? { officialNumber: l.officialNumber } : {}),
      id: l.id, gameMapId: l.gameMapId, mode: l.mode, name: l.name, displayName: l.displayName, remarks: l.remarks, sort: l.sort, legacyNames: l.legacyNames ?? [],
      floorImages,
      ...(presentation ? { presentation } : {}),
      ...(floorRegions ? { floorRegions } : {}), entrances
    });
  }
  return {
    schemaVersion: 6, dataVersion: c.version, updatedAt: c.updatedAt, defaultFloor: 'full',
    dictionaries: {
      modes: c.difficulties.filter(d => !d.deletedAt && usedModes.has(d.id)).map(d => ({ ...d })),
      entrances: c.entranceTypes.filter(d => !d.deletedAt && usedTypes.has(d.id)).map(d => ({ ...d })),
    },
    gameMaps: sorted([...maps.values()]).map(m => ({
      id: m.id, name: m.name, sort: m.sort, published: true, ...(m.season ? { season: m.season } : {}), difficulties: sorted(m.difficulties).filter(d => ready.has(`${m.id}/${d.difficultyId}`)).map(d => ({
        difficultyId: d.difficultyId, sort: d.sort, floors: sorted(d.floors).filter(f => f.visible && !f.deletedAt).map(f => ({ id: f.id, name: f.name, sort: f.sort, visible: true })), enabledEntrances: d.entranceRules.enabled.filter(e => ready.get(`${m.id}/${d.difficultyId}`)!.has(e)),
        entranceFilters: Object.fromEntries(Object.entries(d.entranceFilters ?? {}).filter(([type]) => ready.get(`${m.id}/${d.difficultyId}`)!.has(type) && d.entranceRules.enabled.includes(type)).map(([type, filter]) => [type, { filterLabel: filter.filterLabel, filterOptions: filter.filterOptions.filter(o => !o.deletedAt).map(o => ({ ...o })) }]))
      }))
    })).filter(m => m.difficulties.length), layouts
  };
}
/** No guessing or loss of effective floors is allowed in legacy projections. */
export function projectLegacyConfig(c: MapConfigV4, base: string, protocol: 4 | 5): PublicMapConfigV4 | PublicMapConfigV5 {
  const current = toPublicMapConfigV6(c, base), presets = legacyDefinitions();
  const modeDefs = new Map(c.difficulties.map(d => [d.id, d]));
  const typeDefs = new Map(c.entranceTypes.map(d => [d.id, d]));
  const maps = new Map(current.gameMaps.map(m => [m.id, m]));
  const layouts = current.layouts.flatMap(({ presentation, officialNumber, ...l }) => {
    const mode = GAME_MODES.find(id => id === l.mode);
    if (!mode || modeDefs.get(mode)?.name !== MODE_LABELS[mode])
      return [];
    const d = difficultyFor(maps.get(l.gameMapId), mode)!;
    const floors = availableFloors(l, d.floors);
    if (floors.some(id => id !== 'full' && (!FLOOR_ORDER.includes(id as any) || d.floors.find(f => f.id === id)?.name !== FLOOR_LABELS[id as keyof typeof FLOOR_LABELS])))
      return [];
    const entrances = l.entrances.flatMap(e => {
      const type = ENTRANCE_TYPES.find(id => id === e.type), def = typeDefs.get(e.type), preset = presets.entranceTypes.find(t => t.id === type);
      const filter = d.entranceFilters?.[e.type];
      if (!type || !def || def.name !== preset!.name || filter?.filterLabel !== preset!.filterLabel || (protocol === 4 && !ENABLED_ENTRANCES[mode].includes(type)))
        return [];
      if (e.filterValue && (!preset!.filterOptions.some(f => f.id === e.filterValue && f.name === filter?.filterOptions.find(v => v.id === e.filterValue)?.name)))
        return [];
      const direction = type === 'front' ? 'south' : DIRECTIONS_V2.find(v => v === e.filterValue);
      if (!direction || (type === 'front' && e.filterValue && !PASSAGES_V2.includes(e.filterValue as any)))
        return [];
      return [{
        id: e.id, type, typeLabel: ENTRANCE_LABELS[type], direction, directionLabel: DIRECTION_LABELS[direction], ...(type === 'front' && e.filterValue ? { passage: e.filterValue, passageLabel: e.filterLabel } : {}), imageUrl: e.imageUrl, thumbUrl: e.thumbUrl
      } as PublicEntranceV2];
    });
    return entrances.length ? [{ ...l, mode, entrances }] : [];
  });
  const gameMaps = current.gameMaps.flatMap(m => {
    const own = layouts.filter(l => l.gameMapId === m.id);
    if (!own.length)
      return [];
    return [{
      id: m.id, name: m.name, sort: m.sort, published: true, ...(protocol === 5 ? { enabledEntrances: Object.fromEntries(GAME_MODES.map(mode => [mode, difficultyFor(m, mode)?.enabledEntrances.filter(type => own.some(l => l.mode === mode && l.entrances.some(e => e.type === type))) ?? []])) } : {})
    }];
  });
  return {
    schemaVersion: protocol, dataVersion: c.version, updatedAt: c.updatedAt, defaultFloor: 'full', gameMaps, layouts,
    dictionaries: {
      modes: GAME_MODES.map(value => ({ value, label: MODE_LABELS[value] })), entrances: ENTRANCE_TYPES.map(value => ({ value, label: ENTRANCE_LABELS[value] })), floors: FLOOR_ORDER.map(value => ({ value, label: FLOOR_LABELS[value], ...(value === 'basement' ? { shortLabel: '负一楼' } : {}) })), directions: DIRECTIONS_V2.map(value => ({ value, label: DIRECTION_LABELS[value] })), passages: PASSAGES_V2.map(value => ({ value, label: PASSAGE_LABELS[value] }))
    }
  } as PublicMapConfigV4 | PublicMapConfigV5;
}
export function availableFloors(l: Pick<PublicLayoutV6, 'floorImages' | 'floorRegions' | 'floorDefinitions' | 'presentation'>, definitions = l.floorDefinitions): string[] {
  const order = definitions ? sorted(definitions).filter(f => f.visible && !f.deletedAt).map(f => f.id) : [...new Set([
    ...FLOOR_ORDER.filter(f => f !== 'full'), ...Object.keys(l.floorImages), ...Object.keys(l.floorRegions?.regions ?? {}), ...Object.keys(l.presentation?.floors ?? {}),
  ])].filter(f => f !== 'full');
  return ['full', ...order].filter(id => !!l.floorImages[id]?.url || !!l.floorRegions?.regions[id]?.width ||
    (id === 'full' ? !!(l.presentation?.full?.horizontal || l.presentation?.full?.vertical) : !!l.presentation?.floors?.[id]?.svgUrl));
}
export function floorLabel(l: Pick<PublicLayoutV6, 'floorDefinitions'> | undefined, id: string) {
  return id === 'full' ? '全图' : l?.floorDefinitions?.find(f => f.id === id)?.name ?? FLOOR_LABELS[id as keyof typeof FLOOR_LABELS] ?? id;
}
export function isPublicMapConfigV6(v: unknown, includeBaseMaps = false): v is PublicMapConfigV6 {
  try {
    return validatePublicMapConfigV6(migratePublicOfficialIdentity(v as PublicMapConfigV6), includeBaseMaps);
  }
  catch {
    return false;
  }
}
function validatePublicMapConfigV6(v: unknown, includeBaseMaps: boolean): v is PublicMapConfigV6 {
  if (!obj(v) || v.schemaVersion !== 6 || v.defaultFloor !== 'full' || !Number.isSafeInteger(v.dataVersion) || v.dataVersion < 0 || typeof v.updatedAt !== 'string' || !obj(v.dictionaries) || !Array.isArray(v.dictionaries.modes) || !Array.isArray(v.dictionaries.entrances) || !Array.isArray(v.gameMaps) || !Array.isArray(v.layouts))
    return false;
  const assetPath = (x: unknown): string | undefined =>
    typeof x === 'string' && !/[\s\\]/.test(x) ? /^https?:\/\/[^/?#]+(\/[^?#]*)/.exec(x)?.[1] : undefined;
  const webpUrl = (x: unknown) => assetPath(x)?.endsWith('.webp') === true;
  const asset = (a: unknown) => obj(a) && webpUrl(a.url);
  const media: MediaValidator = (value, role, extension) => {
    const path = assetPath(value);
    if (!path) return false;
    const start = path.lastIndexOf('/maps/');
    return start >= 0 && mediaKey(path.slice(start + 1), role, extension);
  };
  const candidate = {
    officialIdentityVersion: 1 as const,
    schemaVersion: 4, version: v.dataVersion, updatedAt: v.updatedAt, difficulties: v.dictionaries.modes, entranceTypes: v.dictionaries.entrances,
    gameMaps: v.gameMaps.map((m: any) => obj(m) && Array.isArray(m.difficulties) ? ({ ...m, difficulties: m.difficulties.map((d: any) => obj(d) ? ({ ...d, visible: !includeBaseMaps || d.enabledEntrances?.length > 0, entranceRules: { allowed: d.enabledEntrances, enabled: d.enabledEntrances } }) : d) }) : m),
    layouts: []
  };
  if (!validateMapConfigV4(candidate).valid)
    return false;
  const baseDifficulties = includeBaseMaps && new Set(v.layouts.filter((l: any) => l?.baseOnly === true).map((l: any) => `${l.gameMapId}/${l.mode}`));
  if (v.gameMaps.some((m: any) => m.published !== true || !m.difficulties.length || m.difficulties.some((d: any) => !d.enabledEntrances.length && (!baseDifficulties || !baseDifficulties.has(`${m.id}/${d.difficultyId}`)))))
    return false;
  const normalized = migrateEntranceFilters(candidate as MapConfigV4);
  const maps = new Map<string, any>(normalized.gameMaps.map(m => [m.id, m]));
  const ids = new Set<number>(), entries = new Set<string>();
  if (officialConfigIssues(v.layouts.filter(obj) as PublicLayoutV6[], { gameMaps: v.gameMaps, difficulties: v.dictionaries.modes }).length)
    return false;
  for (const l of v.layouts) {
    if (!obj(l) || !Number.isSafeInteger(l.id) || ids.has(l.id) || !['name', 'displayName', 'remarks'].every(k => typeof l[k] === 'string') || !Array.isArray(l.legacyNames) || !l.legacyNames.every((n: any) => typeof n === 'string') || !Number.isFinite(l.sort) || !obj(l.floorImages) || !asset(l.floorImages.full) || !Array.isArray(l.entrances))
      return false;
    if (Object.prototype.hasOwnProperty.call(l, 'layeredSource')) return false;
    if ('official' in l || 'officialLayoutId' in l) return false;
    if (l.baseOnly === undefined ? !l.entrances.length : !includeBaseMaps || l.baseOnly !== true || l.entrances.length)
      return false;
    ids.add(l.id);
    const map = maps.get(l.gameMapId) as PublicGameMapV6 | undefined, d = difficultyFor(map, l.mode);
    if (!map?.published || !d)
      return false;
    const floors = new Set(['full', ...d.floors.map(f => f.id)]), used = new Set();
    if (Object.entries(l.floorImages).some(([id, a]) => !floors.has(id) || !asset(a)))
      return false;
    if (l.presentation !== undefined && !validPresentation(l.presentation, floors, 'Url', media))
      return false;
    if (l.baseOnly && [...Object.values(l.presentation?.full ?? {}), ...Object.values(l.presentation?.floors ?? {})]
      .some(view => obj(view) && (view.routeSvgUrl || view.routes?.length))) return false;
    for (const e of l.entrances) {
      const def = v.dictionaries.entrances.find((t: any) => t.id === e?.type);
      if (!obj(e) || typeof e.id !== 'string' || !e.id || entries.has(e.id) || used.has(e.type) || !d.enabledEntrances.includes(e.type) || !def || e.typeLabel !== def.name || !webpUrl(e.imageUrl) || !webpUrl(e.thumbUrl) || (e.filterValue !== undefined && !d.entranceFilters?.[e.type]?.filterOptions.some(f => !f.deletedAt && f.id === e.filterValue && f.name === e.filterLabel)))
        return false;
      if (e.vector !== undefined && !validEntranceVector(e.vector, 'Url', media))
        return false;
      if (e.filterValue === undefined && e.filterLabel !== undefined)
        return false;
      entries.add(e.id);
      used.add(e.type);
    }
    if (l.floorRegions !== undefined) {
      const r = l.floorRegions;
      if (!obj(r) || r.sourceUrl !== l.floorImages.full.url || !Number.isSafeInteger(r.imageWidth) || !Number.isSafeInteger(r.imageHeight) || r.imageWidth <= 0 || r.imageHeight <= 0 || !obj(r.regions))
        return false;
      if (Object.entries(r.regions).some(([id, rect]) => id === 'full' || !floors.has(id) || l.floorImages[id] || !validPixelRect(rect, r.imageWidth, r.imageHeight)))
        return false;
    }
  }
  return true;
}
// Client dictionaries are installed only after boundary validation. The server
// always passes its document explicitly and never uses this presentation state.
export const CLIENT_MODE_LABELS: Record<string, string> = { ...MODE_LABELS };
export const CLIENT_ENTRANCE_LABELS: Record<string, string> = { ...ENTRANCE_LABELS };
export function hydrateConfigV6(c: PublicMapConfigV6): PublicMapConfigV6 {
  const normalized = migrateEntranceFilters({ entranceTypes: c.dictionaries.entrances, gameMaps: c.gameMaps });
  c.dictionaries.entrances = normalized.entranceTypes;
  c.gameMaps = normalized.gameMaps;
  Object.keys(CLIENT_MODE_LABELS).forEach(k => delete CLIENT_MODE_LABELS[k]);
  Object.keys(CLIENT_ENTRANCE_LABELS).forEach(k => delete CLIENT_ENTRANCE_LABELS[k]);
  c.dictionaries.modes.forEach(d => CLIENT_MODE_LABELS[d.id] = d.name);
  c.dictionaries.entrances.forEach(d => CLIENT_ENTRANCE_LABELS[d.id] = d.name);
  const floors = new Map(c.gameMaps.flatMap(m => m.difficulties.map(d => [`${m.id}/${d.difficultyId}`, d.floors] as const)));
  for (const l of c.layouts)
    l.floorDefinitions = floors.get(`${l.gameMapId}/${l.mode}`);
  return c;
}
export function catalogFilterValuesV4(type: string, map: PublicGameMapV6 | undefined, mode: string): string[] {
  return sorted(entranceFilterFor(map, mode, type)?.filterOptions ?? []).filter(o => !o.archived && !o.deletedAt).map(o => o.id);
}
export function catalogFilterLabelV4(type: string, value: string, map: PublicGameMapV6 | undefined, mode: string): string {
  return entranceFilterFor(map, mode, type)?.filterOptions.find(o => o.id === value)?.name ?? value;
}
export function catalogFilterTitle(type: string, map: PublicGameMapV6 | undefined, mode: string): string {
  return entranceFilterFor(map, mode, type)?.filterLabel ?? '';
}
export function isCatalogFilterV4(type: string, value: unknown, map: PublicGameMapV6 | undefined, mode: string): value is string {
  return typeof value === 'string' && catalogFilterValuesV4(type, map, mode).includes(value);
}
