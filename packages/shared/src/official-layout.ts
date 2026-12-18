export interface OfficialLayoutIdentityV1 {
  season: string;
  difficulty: string;
  number: string;
  layoutId?: string;
}

const identityFields = ['season', 'difficulty', 'number'] as const;
const seasonPattern = /^S(?:0|[1-9]\d*)$/;
const difficultyPattern = /^[0-4]$/;
const numberPattern = /^[1-9]\d{0,2}$/;

const obj = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function exactFields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return obj(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

export function validOfficialDifficulty(value: unknown): value is string {
  return typeof value === 'string' && difficultyPattern.test(value);
}
export function validOfficialSeason(value: unknown): value is string {
  return typeof value === 'string' && seasonPattern.test(value);
}

export function validOfficialNumber(value: unknown): value is string {
  return typeof value === 'string' && numberPattern.test(value);
}

export function validOfficialLayoutIdentity(value: unknown): value is OfficialLayoutIdentityV1 {
  return exactFields(value, identityFields) &&
    typeof value.season === 'string' && seasonPattern.test(value.season) &&
    validOfficialDifficulty(value.difficulty) && validOfficialNumber(value.number);
}

export function officialIdentityFromSourceId(sourceId: string): OfficialLayoutIdentityV1 | undefined {
  if (typeof sourceId !== 'string') return undefined;
  const match = /^(10[0-7])(\d{3})$/.exec(sourceId);
  if (!match) return undefined;
  const level = Number(match[1]);
  const difficulty = String(level <= 104 ? level - 100 : level - 103);
  const number = String(Number(match[2]));
  if (!validOfficialNumber(number)) return undefined;
  return { season: level <= 104 ? 'S0' : 'S1', difficulty, number };
}

export function normalizeOfficialLayoutIdentity(value: unknown): OfficialLayoutIdentityV1 | undefined {
  if (validOfficialLayoutIdentity(value)) return value;
  if (!exactFields(value, ['difficulty', 'number']) || typeof value.number !== 'string') return undefined;
  const identity = officialIdentityFromSourceId(value.number);
  return identity?.difficulty === value.difficulty ? identity : undefined;
}

export function officialLayoutPath(identity: Pick<OfficialLayoutIdentityV1, 'season' | 'difficulty' | 'number'>): string {
  return `/${identity.season}/${identity.difficulty}/${identity.number}`;
}

type OfficialMap = { id: string; season?: string; deletedAt?: string | null; purgedAt?: string | null };
type OfficialDifficulty = { id: string; officialCode?: string; deletedAt?: string | null };
type OfficialLayout = {
  id: number; gameMapId: string; mode: string; deletedAt?: string | null;
  officialNumber?: string; officialLayoutId?: string; name?: string; displayName?: string;
};
export interface OfficialDefinitions {
  gameMaps: readonly OfficialMap[];
  difficulties: readonly OfficialDifficulty[];
}

export function officialLayoutScope(gameMapId: string, mode: string, definitions: OfficialDefinitions) {
  const map = definitions.gameMaps.find(item => item.id === gameMapId && !item.deletedAt && !item.purgedAt);
  const difficulty = definitions.difficulties.find(item => item.id === mode && !item.deletedAt);
  return validOfficialSeason(map?.season) && validOfficialDifficulty(difficulty?.officialCode)
    ? { season: map.season, difficulty: difficulty.officialCode } : undefined;
}

export function deriveOfficialIdentity(layout: OfficialLayout, definitions: OfficialDefinitions): OfficialLayoutIdentityV1 | undefined {
  if (layout.deletedAt || !validOfficialNumber(layout.officialNumber)) return undefined;
  const scope = officialLayoutScope(layout.gameMapId, layout.mode, definitions);
  if (!scope) return undefined;
  return { ...scope, number: layout.officialNumber, ...(layout.officialLayoutId ? { layoutId: layout.officialLayoutId } : {}) };
}

export function deriveOfficialLayoutPath(layout: OfficialLayout, definitions: OfficialDefinitions): string | undefined {
  const identity = deriveOfficialIdentity(layout, definitions);
  return identity && officialLayoutPath(identity);
}

export function findOfficialLayoutInConfig<T extends OfficialLayout>(
  config: { gameMaps: readonly OfficialMap[]; layouts: readonly T[]; dictionaries: { modes: readonly OfficialDifficulty[] } },
  season: unknown, difficulty: unknown, number: unknown,
) {
  const definitions = { gameMaps: config.gameMaps, difficulties: config.dictionaries.modes };
  return config.layouts.flatMap(layout => {
    const identity = deriveOfficialIdentity(layout, definitions);
    return identity && identity.season === season && identity.difficulty === difficulty && identity.number === number
      ? [{ layout, identity }] : [];
  });
}

export function officialConfigIssues(layouts: readonly OfficialLayout[], definitions: OfficialDefinitions): string[] {
  const issues: string[] = [];
  const owners = new Map<string, string>();
  function reserve(key: string, label: string, owner: string) {
    const previous = owners.get(key);
    if (previous) issues.push(`${label} 冲突：${previous} 和 ${owner}`);
    else owners.set(key, owner);
  }
  for (const map of definitions.gameMaps) {
    if (map.season === undefined) continue;
    if (!validOfficialSeason(map.season)) issues.push(`地图 ${map.id} 的官方赛季格式无效`);
    else if (!map.deletedAt && !map.purgedAt) reserve('map:'+map.season, `官方赛季 ${map.season}`, map.id);
  }
  for (const difficulty of definitions.difficulties) {
    if (difficulty.officialCode === undefined) continue;
    if (!validOfficialDifficulty(difficulty.officialCode)) issues.push(`难度 ${difficulty.id} 的官方难度码无效`);
    else if (!difficulty.deletedAt) reserve('mode:'+difficulty.officialCode, `官方难度码 ${difficulty.officialCode}`, difficulty.id);
  }
  for (const layout of layouts) {
    if (layout.deletedAt || (layout.officialNumber === undefined && layout.officialLayoutId === undefined)) continue;
    if (definitions.gameMaps.some(map => map.id === layout.gameMapId && (map.deletedAt || map.purgedAt))) continue;
    const owner = `布局 #${layout.id}${layout.displayName ? `「${layout.displayName}」` : ''}`;
    if (!validOfficialNumber(layout.officialNumber)) {
      issues.push(`${owner} 的局内序号须为无前导零的 1–3 位正整数`);
      continue;
    }
    const identity = deriveOfficialIdentity(layout, definitions);
    if (!identity) { issues.push(`${owner} 已绑定官方编号，请保留所属地图的官方赛季及难度码`); continue; }
    if (layout.officialLayoutId !== undefined) {
      const source = officialIdentityFromSourceId(layout.officialLayoutId);
      if (!source || officialLayoutPath(source) !== officialLayoutPath(identity)) {
        issues.push(`${owner} 的完整布局号 ${layout.officialLayoutId} 与所属赛季、难度或局内序号不符`);
        continue;
      }
      reserve('full:'+layout.officialLayoutId, `官方布局号 ${layout.officialLayoutId}`, owner);
    }
    const path = officialLayoutPath(identity);
    reserve('path:'+path, `官方短链 ${path}`, owner);
  }
  return issues;
}

const defaultSeason = new Map([['lady-of-doom','S0'],['phosphorescence-disease','S1']]);
const defaultCode = new Map([['beginner','0'],['easy','1'],['normal','2'],['hard','3'],['nightmare','4']]);
const levels: Readonly<Record<string, readonly number[]>> = {
  'S0/0': [100,1], 'S0/1': [101,19], 'S0/2': [102,19], 'S0/3': [103,30], 'S0/4': [104,28,20],
  'S1/2': [105,15,6,7], 'S1/3': [106,25,6,9,14,20], 'S1/4': [107,20,18],
};

export function knownOfficialSourceId(identity: OfficialLayoutIdentityV1): string | undefined {
  const [level,last,...excluded] = levels[`${identity.season}/${identity.difficulty}`] ?? [];
  const number = Number(identity.number);
  return level !== undefined && last !== undefined && validOfficialNumber(identity.number) && number <= last && !excluded.includes(number)
    ? String(level * 1000 + number) : undefined;
}

export function migrateOfficialIdentity<T extends {
  officialIdentityVersion?: 1; gameMaps: OfficialMap[]; difficulties: OfficialDifficulty[];
  layouts: (OfficialLayout & { official?: unknown; remarks?: unknown; layeredSource?: { origin?: { layoutId?: unknown } } | null })[];
}>(config: T, fillDefaults = config.officialIdentityVersion !== 1): T {
  if (!Array.isArray(config.gameMaps) || !Array.isArray(config.difficulties) || !Array.isArray(config.layouts)) return config;
  const needsDefaults = fillDefaults && (config.gameMaps.some(map => obj(map) && map.season === undefined && defaultSeason.has(map.id)) ||
    config.difficulties.some(item => obj(item) && item.officialCode === undefined && defaultCode.has(item.id)));
  if (!needsDefaults && !config.layouts.some(layout => obj(layout) &&
      ('official' in layout || (layout.officialLayoutId !== undefined && layout.officialNumber === undefined)))) return config;
  const maps = config.gameMaps.map(map => obj(map) && fillDefaults && map.season === undefined && defaultSeason.has(map.id)
    ? { ...map, season: defaultSeason.get(map.id) } : map);
  const difficulties = config.difficulties.map(item => obj(item) && fillDefaults && item.officialCode === undefined && defaultCode.has(item.id)
    ? { ...item, officialCode: defaultCode.get(item.id) } : item);
  const layouts = config.layouts.map(layout => {
    if (!obj(layout)) return layout;
    if (!Object.prototype.hasOwnProperty.call(layout, 'official')) {
      const source = typeof layout.officialLayoutId === 'string' && officialIdentityFromSourceId(layout.officialLayoutId);
      return source && layout.officialNumber === undefined ? { ...layout, officialNumber: source.number } : layout;
    }
    const { official, ...next } = layout;
    const identity = normalizeOfficialLayoutIdentity(official);
    const map = maps.find(item => item?.id === layout.gameMapId);
    const difficulty = difficulties.find(item => item?.id === layout.mode);
    if (!identity || map?.season !== identity.season || difficulty?.officialCode !== identity.difficulty ||
        (next.officialNumber !== undefined && next.officialNumber !== identity.number))
      throw new Error(`布局 #${layout.id} 的历史官方身份与所属赛季、难度或局内序号不符`);
    const legacyNumber = obj(official) && typeof official.number === 'string' ? official.number : '';
    const matchingSource = [legacyNumber, layout.layeredSource?.origin?.layoutId, layout.remarks].find(value => {
      if (typeof value !== 'string') return false;
      const source = officialIdentityFromSourceId(value);
      return source && officialLayoutPath(source) === officialLayoutPath(identity);
    });
    const sourceId = typeof matchingSource === 'string' ? matchingSource : knownOfficialSourceId(identity);
    if (next.officialLayoutId !== undefined && sourceId !== undefined && next.officialLayoutId !== sourceId)
      throw new Error(`布局 #${layout.id} 的历史完整布局号不一致`);
    return { ...next, officialNumber: identity.number, ...(sourceId ? { officialLayoutId: sourceId } : {}) };
  });
  return { ...config, gameMaps: maps, difficulties, layouts };
}

export function migratePublicOfficialIdentity<T>(config: T): T {
  if (!obj(config) || !Array.isArray(config.layouts) || !Array.isArray(config.gameMaps) ||
      !obj(config.dictionaries) || !Array.isArray(config.dictionaries.modes) ||
      !config.layouts.some(layout => obj(layout) && 'official' in layout)) return config;
  const { gameMaps, difficulties, layouts } = migrateOfficialIdentity({
    gameMaps: config.gameMaps as OfficialMap[], difficulties: config.dictionaries.modes as OfficialDifficulty[],
    layouts: config.layouts as OfficialLayout[],
  });
  return { ...config, gameMaps, dictionaries: { ...config.dictionaries, modes: difficulties },
    layouts: layouts.map(({ officialLayoutId: _private, ...layout }) => layout) };
}


export interface OfficialLayoutMappingEntry extends Omit<OfficialLayoutIdentityV1, 'layoutId'> {
  sourceLayoutId: string;
  gameMapId: string;
  mode: string;
  /** 可选；给出时必须与来源清单或精确备注命中的布局一致。 */
  layoutId?: number;
}

export interface OfficialLayoutMappingV1 {
  format: 'idv-official-layout-map';
  formatVersion: 1;
  source?: string;
  entries: OfficialLayoutMappingEntry[];
}

export interface OfficialLayoutMappingResult<T> {
  config: T;
  applied: { layoutId: number; identity: OfficialLayoutIdentityV1 }[];
  unresolved: OfficialLayoutMappingEntry[];
}

interface MigrationLayout extends OfficialLayout {
  remarks?: unknown;
  official?: unknown;
  layeredSource?: { origin?: { layoutId?: unknown } } | null;
}

function mappingEntries(value: unknown): OfficialLayoutMappingEntry[] {
  if (!obj(value) || value.format !== 'idv-official-layout-map' ||
      value.formatVersion !== 1 || !Array.isArray(value.entries))
    throw new Error('官方身份映射格式无效');
  const entries = value.entries as OfficialLayoutMappingEntry[];
  const numbers = new Set<string>();
  for (const entry of entries) {
    if (!obj(entry) || typeof entry.sourceLayoutId !== 'string' ||
        !/^[1-9]\d{3,11}$/.test(entry.sourceLayoutId) ||
        !validOfficialLayoutIdentity({ season: entry.season, difficulty: entry.difficulty, number: entry.number }) ||
        String(Number(entry.sourceLayoutId) % 1000) !== entry.number ||
        typeof entry.gameMapId !== 'string' || !entry.gameMapId.trim() ||
        typeof entry.mode !== 'string' || !entry.mode.trim() ||
        (entry.layoutId !== undefined && !Number.isSafeInteger(entry.layoutId)))
      throw new Error('官方身份映射条目无效');
    const path = officialLayoutPath(entry);
    if (numbers.has(path))
      throw new Error(`官方身份映射重复声明 ${path}`);
    numbers.add(path);
  }
  return entries;
}

function exactRemarks(layout: MigrationLayout, number: string): boolean {
  return typeof layout.remarks === 'string' && layout.remarks === number;
}

function sourceNumber(layout: MigrationLayout): string | undefined {
  const value = layout.layeredSource?.origin?.layoutId;
  return typeof value === 'string' ? value : undefined;
}

/**
 * 只把显式映射应用到已有布局；来源清单或精确备注必须唯一命中目标。
 * 任何冲突都拒绝整份映射，未命中的布局保持原样。
 */
export function applyOfficialLayoutMappings<T extends {
  layouts: MigrationLayout[]; gameMaps: OfficialMap[]; difficulties: OfficialDifficulty[];
}>(
  value: T,
  mapping: OfficialLayoutMappingV1,
): OfficialLayoutMappingResult<T> {
  const entries = mappingEntries(mapping);
  const next = structuredClone(migrateOfficialIdentity(value));
  const layouts = next.layouts.filter(layout => !layout.deletedAt);
  const applied: OfficialLayoutMappingResult<T>['applied'] = [];
  const unresolved: OfficialLayoutMappingEntry[] = [];
  const targets = new Map<number, OfficialLayoutIdentityV1>();

  for (const entry of entries) {
    const identity = { season: entry.season, difficulty: entry.difficulty, number: entry.number };
    const path = officialLayoutPath(identity);
    const claims = layouts.filter(layout => {
      const existing = deriveOfficialIdentity(layout, next);
      return sourceNumber(layout) === entry.sourceLayoutId || exactRemarks(layout, entry.sourceLayoutId) ||
        (existing && officialLayoutPath(existing) === path);
    });
    if (claims.length > 1)
      throw new Error(`官方地图序号 ${entry.number} 有多个候选布局，需人工复核`);
    if (claims.length === 1) {
      const claim = claims[0]!;
      if (claim.gameMapId !== entry.gameMapId || claim.mode !== entry.mode)
        throw new Error(`官方地图序号 ${entry.number} 与布局 ${claim.id} 的地图或难度不符`);
      if (entry.layoutId !== undefined && claim.id !== entry.layoutId)
        throw new Error(`官方地图序号 ${entry.number} 已由布局 ${claim.id} 占用`);
    }
    const target = entry.layoutId !== undefined
      ? layouts.find(layout => layout.id === entry.layoutId)
      : claims[0];
    if (!target) {
      unresolved.push(entry);
      continue;
    }
    if (target.gameMapId !== entry.gameMapId || target.mode !== entry.mode)
      throw new Error(`官方地图序号 ${entry.number} 的目标地图或难度不符`);
    const claimedSource = sourceNumber(target);
    if (claimedSource !== undefined && claimedSource !== entry.sourceLayoutId)
      throw new Error(`布局 ${target.id} 已有另一官方来源 ${claimedSource}`);
    if (typeof target.remarks === 'string' && /^[1-9]\d{3,11}$/.test(target.remarks) && target.remarks !== entry.sourceLayoutId)
      throw new Error(`布局 ${target.id} 的精确备注指向另一官方序号`);
    const existing = deriveOfficialIdentity(target, next);
    const scope = officialLayoutScope(target.gameMapId, target.mode, next);
    if (scope?.season !== identity.season || scope?.difficulty !== identity.difficulty)
      throw new Error(`布局 ${target.id} 的官方赛季或难度码不符`);
    if (target.officialNumber !== undefined && (!existing || officialLayoutPath(existing) !== path))
      throw new Error(`布局 ${target.id} 已有另一官方序号`);
    const previous = targets.get(target.id);
    if (previous && officialLayoutPath(previous) !== path)
      throw new Error(`布局 ${target.id} 被映射到多个官方身份`);
    const verified = { ...identity, layoutId: entry.sourceLayoutId };
    targets.set(target.id, verified);
    applied.push({ layoutId: target.id, identity: verified });
  }

  const occupied = new Map<string, number>();
  for (const layout of next.layouts) {
    if (layout.deletedAt) continue;
    const identity = targets.get(layout.id) ?? deriveOfficialIdentity(layout, next);
    if (!identity) continue;
    const path = officialLayoutPath(identity);
    const previous = occupied.get(path);
    if (previous !== undefined && previous !== layout.id)
      throw new Error(`官方地图序号 ${identity.number} 同时用于布局 ${previous} 与布局 ${layout.id}`);
    occupied.set(path, layout.id);
  }
  for (const layout of next.layouts) {
    const identity = targets.get(layout.id);
    if (identity) {
      layout.officialNumber = identity.number;
      layout.officialLayoutId = identity.layoutId;
    }
  }
  const issues = officialConfigIssues(next.layouts, next);
  if (issues.length) throw new Error(issues.join('；'));
  return { config: next, applied, unresolved };
}
