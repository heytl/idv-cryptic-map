import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { composeFloorSvg, SVG_LAYOUT_GENERATOR_VERSION } from '../../packages/shared/src/svg-layout.ts';
import { sanitizeSvg } from '../../packages/shared/src/svg-layout-sanitizer.ts';
import { layeredDirectionInputSha256, verifyLayeredSourceInputs } from '../../packages/shared/src/layered-source.ts';
import { isContentAssetKey } from '../../packages/shared/src/media-paths.mjs';
import { deriveOfficialIdentity, migrateOfficialIdentity, officialIdentityFromSourceId, officialLayoutScope, officialLayoutPath, validOfficialDifficulty } from '../../packages/shared/src/official-layout.ts';
import { immutable, json, model, readInside, sha, withEncoder } from './runtime.mjs';

function index(rows, id) {
  const map = new Map(rows.map(row => [row[id], row]));
  assert.equal(map.size, rows.length, '来源身份有歧义');
  return map;
}
export function guard(config, target) {
  const map = config.gameMaps.find(row => row.id === target.gameMapId);
  assert(map && !map.deletedAt && !map.purgedAt, '目标地图不可用');
  return sha(JSON.stringify([map, config.difficulties, config.entranceTypes]));
}
export function checkIdentity(config, target, sourceId) {
  const source = officialIdentityFromSourceId(String(sourceId));
  const others = config.layouts.filter(row => row.id !== target.id &&
    (row.layeredSource?.origin.layoutId === String(sourceId) || row.remarks === String(sourceId) ||
      (source && sameOfficialIdentity(deriveOfficialIdentity(row, config), source))));
  assert.equal(others.length, 0, '官方标识已用于另一布局，需复核映射');
}

function sameOfficialIdentity(value, identity) {
  return value && officialLayoutPath(value) === officialLayoutPath(identity);
}

// 评审文件同时锁定工具链输入、目标环境的内容导出及本次允许的媒体槽。
export async function prepare(reviewFile, output) {
  const start = performance.now();
  const review = await json(reviewFile);
  const local = file => resolve(dirname(reviewFile), file);
  const readPin = async pin => {
    const bytes = await readFile(local(pin.file));
    assert.equal(sha(bytes), pin.sha256, '核准文件与实际字节不符');
    return JSON.parse(bytes);
  };
  const baseline = await readPin(review.backup);
  assert.equal(baseline.format, 'idv-content');
  assert.equal(baseline.formatVersion, 2);
  const config = migrateOfficialIdentity(baseline.config);
  assert.equal(model.validateMapConfigV4(config).valid, true, '配置基线无效');
  const inventory = index(baseline.assets, 'key');
  assert.deepEqual([...inventory.keys()].sort(), model.assetKeysV4(config), '备份闭包不完整');
  for (const asset of inventory.values()) {
    assert(isContentAssetKey(asset.key));
    const bytes = await readInside(dirname(local(review.backup.file)), 'assets/' + asset.key);
    assert(bytes.length === asset.size && sha(bytes) === asset.sha256, '备份媒体摘要不符');
    if (asset.key.endsWith('.svg')) {
      assert.equal(sha(sanitizeSvg(bytes).bytes), asset.sha256, '保留媒体含非规范 SVG，须复核闭包');
    }
  }
  const diffStart = performance.now();
  const before = index(await readPin(review.before), 'layout_id');
  const after = index(await readPin(review.after), 'layout_id');
  const sourceId = review.sourceId;
  assert(Number.isSafeInteger(sourceId) && typeof review.namespace === 'string' && review.namespace.trim());
  if (review.officialDifficulty !== undefined)
    assert(validOfficialDifficulty(review.officialDifficulty), '官方难度序号无效');
  assert(after.has(sourceId), '布局已撤下或缺少本次来源');
  const diff = {
    added: [...after.keys()].filter(id => !before.has(id)),
    removed: [...before.keys()].filter(id => !after.has(id)),
    changed: [...after.keys()].filter(id => before.has(id) && !isDeepStrictEqual(after.get(id), before.get(id))),
  };
  const diffMs = performance.now() - diffStart;
  const { kind, target } = review;
  assert(['new', 'test-new', 'update'].includes(kind));
  assert((kind === 'new' ? diff.added : diff.changed).includes(sourceId), '新增或更新与来源差分不符');
  const source = index((await readPin(review.exportData)).layouts, 'id');
  assert(source.has(sourceId), '指定导出件缺布局');
  const row = index(await readPin(review.mapManifest), 'id').get(sourceId);
  assert(row && !row.historical, '无法定位当前工具链导出');
  const floors = review.floors;
  assert.deepEqual(new Set(floors.map(f => f.sourceId)).size, floors.length);
  for (const f of floors) assert(Number.isSafeInteger(f.sourceId) && row.floors.includes(f.sourceId), '楼层身份不符');
  const prior = config.layouts.find(l => l.id === target.id) ?? null;
  assert(Number.isSafeInteger(target.id) && target.id > 0);
  checkIdentity(config, target, sourceId);
  if (kind === 'update') {
    assert(prior && prior.gameMapId === target.gameMapId && prior.mode === target.mode && !prior.deletedAt &&
      prior.published && (!prior.layeredSource || prior.layeredSource.origin.layoutId === String(sourceId)), '更新映射不符');
    assert.deepEqual(await verifyLayeredSourceInputs(prior), [], '现有来源锁过期，须复核基线');
    const oldFloors = new Set([...Object.keys(prior.floorImages), ...Object.keys(prior.presentation?.floors ?? {}),
      ...Object.keys(prior.floorRegions?.regions ?? {})].filter(id => id !== 'full'));
    assert([...oldFloors].every(id => floors.some(f => f.floorId === id)), '历史楼层缺少核准映射');
  } else {
    assert(!prior, '新 ID 已占用');
    assert.deepEqual(floors.map(f => [f.floorId,f.sourceId]), [['b1',-1],['b2',-2],['b3',-3]], '首发仅核准 B1–B3');
    assert.deepEqual(review.directions, { horizontal: 'auto', vertical: 'auto' });
  }
  const layout = prior ? structuredClone(prior) : { id: target.id, gameMapId: target.gameMapId, mode: target.mode,
    name: target.name, displayName: target.name, remarks: '', legacyNames: [], sort: target.sort,
    modeLocked: true, baseOnly: true, published: true, entrances: [], floorImages: {} };
  if (review.officialDifficulty !== undefined) {
    const identity = officialIdentityFromSourceId(String(sourceId));
    const scope = officialLayoutScope(target.gameMapId, target.mode, config);
    assert(identity && identity.difficulty === review.officialDifficulty &&
      identity.season === scope?.season && identity.difficulty === scope?.difficulty, '官方来源与赛季或难度不符');
    assert(!prior?.officialNumber || sameOfficialIdentity(deriveOfficialIdentity(prior, config), identity),
      '已有官方身份与本次核准不符');
    layout.officialNumber = identity.number;
    layout.officialLayoutId = String(sourceId);
  }
  const dependencies = guard(config, target);
  const elapsed = { validationAndMappingMs: performance.now() - start - diffMs, diffMs, readExportMs: 0, composeMs: 0, encodeMs: 0 };
  const extract = performance.now();
  const parts = [];
  for (const f of floors) {
    const raw = await readInside(dirname(local(review.mapManifest.file)), row.output_dir + '/svg/floor_' + f.sourceId + '.svg');
    assert.equal(sha(raw), f.sha256, '楼层导出摘要与核准源不符');
    const cleaned = sanitizeSvg(raw);
    parts.push({ floorId: f.floorId, svg: cleaned.bytes, width: cleaned.width, height: cleaned.height, viewBox: cleaned.viewBox });
  }
  elapsed.readExportMs = performance.now() - extract;
  const sourceFloors = parts.map((p,i) => ({ floorId: p.floorId, sourceId: String(floors[i].sourceId), svgSha256: sha(p.svg) }));
  const origin = { layoutId: String(sourceId), revision: review.revision, sha256: review.exportData.sha256 };
  layout.layeredSource = { version: 1, generatorVersion: SVG_LAYOUT_GENERATOR_VERSION, origin, floors: sourceFloors, directions: {} };
  layout.presentation ??= {};
  layout.presentation.floors ??= {};
  layout.presentation.full ??= {};
  const generated = new Map();
  const tooling = await withEncoder(async (encode, versions) => {
    async function representation(part, role, old) {
      const start = performance.now();
      const encoded = await encode(new TextDecoder().decode(part.svg));
      elapsed.encodeMs += performance.now() - start;
      const put = (ext, bytes) => {
        const key = 'maps/layout/' + role + '/' + sha(bytes) + '.' + ext;
        generated.set(key, bytes);
        return key;
      };
      const next = { viewBox: part.viewBox, logicalWidth: part.width, logicalHeight: part.height,
        svgKey: put('svg', part.svg), rasterKey: put('webp', encoded.bytes),
        rasterWidth: encoded.width, rasterHeight: encoded.height };
      if (old?.routes?.length || old?.routeSvgKey) {
        for (const field of Object.keys(next)) assert.deepEqual(next[field], old[field], '路线绑定的底图发生变化，须人工重审');
      }
      return { ...old, ...next };
    }
    for (const part of parts) {
      const ref = await representation(part, 'floor', layout.presentation.floors[part.floorId]);
      layout.presentation.floors[part.floorId] = ref;
      layout.floorImages[part.floorId] = { key: ref.rasterKey };
    }
    for (const dir of ['horizontal', 'vertical']) {
      const mode = review.directions[dir];
      assert(['auto','manual'].includes(mode), '未核准方向');
      let ref = layout.presentation.full[dir];
      let output = null;
      if (mode === 'auto') {
        assert(prior?.layeredSource?.directions[dir]?.mode !== 'manual', '已标记人工图须独立复核');
        assert(dir !== 'horizontal' || !layout.floorRegions, '旧裁切须保留或先审核坐标迁移');
        const t = performance.now();
        const full = composeFloorSvg(parts, dir);
        elapsed.composeMs += performance.now() - t;
        ref = await representation({ ...full, svg: full.bytes }, dir === 'horizontal' ? 'full' : 'full-vertical', ref);
        layout.presentation.full[dir] = ref;
        if (dir === 'horizontal') layout.floorImages.full = { key: ref.rasterKey };
        output = { svgSha256: sha(generated.get(ref.svgKey)), rasterSha256: sha(generated.get(ref.rasterKey)) };
      } else if (ref) {
        const backupRoot = dirname(local(review.backup.file));
        const svg = await readInside(backupRoot, 'assets/' + ref.svgKey);
        const checked = sanitizeSvg(svg);
        assert.equal(sha(checked.bytes), sha(svg), '人工 SVG 不是已核验的规范字节');
        assert.deepEqual([checked.viewBox, checked.width, checked.height],
          [ref.viewBox, ref.logicalWidth, ref.logicalHeight], '人工 SVG 视口与保留记录不符');
        const raster = await readInside(backupRoot, 'assets/' + ref.rasterKey);
        const decoder = sharp(raster, {limitInputPixels:16_000_000, failOn:'warning'});
        const meta = await decoder.metadata();
        assert.deepEqual([meta.format,meta.width,meta.height], ['webp',ref.rasterWidth,ref.rasterHeight], '人工 WebP 与保留记录不符');
        await decoder.stats();
        output = { svgSha256: inventory.get(ref.svgKey).sha256, rasterSha256: inventory.get(ref.rasterKey).sha256 };
      }
      layout.layeredSource.directions[dir] = { mode, gap: 60, margin: { top: 0, right: 0, bottom: 0, left: 0 }, output, inputSha256: '' };
    }
    return versions;
  });
  for (const dir of ['horizontal','vertical'])
    layout.layeredSource.directions[dir].inputSha256 = await layeredDirectionInputSha256(layout, dir);
  assert.deepEqual(await verifyLayeredSourceInputs(layout), []);
  const next = { ...config, layouts: prior ? config.layouts.map(l => l.id === target.id ? layout : l) : [...config.layouts, layout] };
  const validation = model.validateMapConfigV4(next);
  assert(validation.valid, JSON.stringify(validation));
  const visible = model.toPublicMapConfigV6(next, '/r2', '/r2', true).layouts.find(l => l.id === layout.id);
  assert(visible && !Object.hasOwn(visible, 'layeredSource'), '协商目录未包含核准布局或泄漏了作者字段');
  assert(Buffer.byteLength(JSON.stringify({config:next, baseVersion:config.version})) <= 2 * 1024 * 1024, '候选配置超限');
  const closure = model.assetKeysV4(next).map(key => {
    const bytes = generated.get(key);
    if (bytes) return { key, sha256: sha(bytes), size: bytes.length, generated: true };
    const { sha256, size } = inventory.get(key);
    return { key, sha256, size, generated: false };
  });
  const plan = { format: 'idv-layered-patch-v1', namespace: review.namespace, kind, sourceId, baseVersion: config.version,
    baselineSha256: sha(JSON.stringify(config)), dependencies, prior, layout, closure, diff, tooling };
  const bytes = JSON.stringify(plan);
  const id = sha(bytes);
  const folder = resolve(output, id);
  for (const [key, value] of generated) await immutable(resolve(folder, 'assets', key), value);
  await immutable(resolve(folder, 'candidate.json'), bytes);
  return { id, folder, elapsed, totalMs: performance.now() - start, contentBytes: [...generated.values()].reduce((n,b) => n + b.length, 0),
    publisherPeakRssKiB: process.resourceUsage().maxRSS };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [review, output] = process.argv.slice(2);
  assert(review && output, 'node scripts/layered-publisher/prepare.mjs <审核 JSON> <候选目录>');
  console.log(JSON.stringify(await prepare(review, output), null, 2));
}
