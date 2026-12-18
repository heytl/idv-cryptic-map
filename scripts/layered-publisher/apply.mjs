import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readInside, sha, model } from './runtime.mjs';
import { checkIdentity, guard } from './prepare.mjs';
import { verifyLayeredSourceInputs } from '../../packages/shared/src/layered-source.ts';
import { isContentAssetKey } from '../../packages/shared/src/media-paths.mjs';

const api = '/api/admin/v4/';
export function loopback(origin, secret) {
  const base = new URL(origin);
  assert(base.origin === origin && base.protocol === 'http:' && base.hostname === '127.0.0.1' && base.port,
    '本地副本须使用显式 IPv4 回环端口');
  return (path, opts = {}) => {
    const url = new URL(path, base);
    assert.equal(url.origin, origin);
    return fetch(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + secret, ...opts.headers } });
  };
}
async function response(res) {
  if (res.ok) return res;
  throw Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 500));
}
export async function apply(request, folder, id, namespace) {
  const time = performance.now();
  const raw = await readInside(folder, 'candidate.json');
  assert.equal(sha(raw), id, '必须使用审核确认的候选摘要');
  const plan = JSON.parse(raw);
  assert.equal(plan.format, 'idv-layered-patch-v1');
  assert.equal(plan.namespace, namespace, '目标命名空间不符');
  const assets = new Map(plan.closure.map(a => [a.key, a]));
  assert.equal(assets.size, plan.closure.length);
  const payloads = new Map();
  function verify(bytes, a) {
    assert(bytes.length === a.size && sha(bytes) === a.sha256, '对象字节冲突：' + a.key);
  }
  for (const asset of assets.values()) {
    assert(isContentAssetKey(asset.key));
    if (!asset.generated) continue;
    const bytes = await readInside(folder, 'assets/' + asset.key);
    verify(bytes, asset);
    assert(asset.key.endsWith('/' + asset.sha256 + (asset.key.endsWith('.svg') ? '.svg' : '.webp')));
    payloads.set(asset.key, bytes);
  }
  assert.deepEqual(await verifyLayeredSourceInputs(plan.layout), []);
  const get = async name => (await response(await request(api + name))).json();
  assert.equal((await get('capabilities')).layeredSourceWrites, true, '后端缺少分层原子写能力');
  const log = { writes: [], bytes: 0, conflicts: 0, commitCount: 0 };
  const assetUrl = key => api + 'assets?key=' + encodeURIComponent(key);
  async function check(a) {
    const res = await request(assetUrl(a.key));
    if (res.status === 404) { await res.arrayBuffer(); return false; }
    verify(Buffer.from(await (await response(res)).arrayBuffer()), a);
    return true;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await get('maps');
    const prior = current.layouts.find(l => l.id === plan.layout.id) ?? null;
    assert(current.version >= plan.baseVersion, '修订早于审核基线');
    if (current.version === plan.baseVersion) assert.equal(sha(JSON.stringify(current)), plan.baselineSha256, '同修订配置基线不符');
    assert.equal(guard(current, plan.layout), plan.dependencies, '目标地图或字典已变更，请重新审核');
    checkIdentity(current, plan.layout, plan.sourceId);
    const committed = isDeepStrictEqual(prior, plan.layout);
    if (!committed && attempt === 0) assert.equal(current.version, plan.baseVersion, '目标修订已变更，须重新核准基线');
    assert(committed || isDeepStrictEqual(prior, plan.prior), '目标布局已被其他编辑改动，请重新审核');
    const config = { ...current, layouts: prior ? current.layouts.map(l => l.id === plan.layout.id ? plan.layout : l)
      : [...current.layouts, plan.layout] };
    const valid = model.validateMapConfigV4(config);
    assert(valid.valid, JSON.stringify(valid));
    const body = JSON.stringify({ config, baseVersion: current.version });
    assert(Buffer.byteLength(body) <= 2 * 1024 * 1024, '配置超限');
    const keys = model.assetKeysV4(config);
    const missing = [];
    for (const key of keys) {
      const asset = assets.get(key);
      assert(asset, '并发新增了未核验的媒体闭包，须重新生成候选');
      if (!await check(asset)) {
        assert(!committed && asset.generated, '已发布或保留的媒体缺失：' + key);
        missing.push(asset);
      }
    }
    if (committed) return { ...log, committed: false, version: current.version, writeMs: performance.now() - time };
    for (const asset of missing) {
      await (await response(await request(assetUrl(asset.key), { method: 'PUT', body: payloads.get(asset.key),
        headers: { 'Content-Type': asset.key.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
          'X-Content-SHA256': asset.sha256 } }))).arrayBuffer();
      log.writes.push(asset.key);
      log.bytes += asset.size;
    }
    for (const asset of missing) assert(await check(asset), '写入后对象缺失');
    const res = await request(api + 'maps', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
    if (res.status === 409 && attempt === 0 && (await res.clone().json()).error === 'version_conflict') {
      await res.arrayBuffer();
      log.conflicts++;
      continue;
    }
    const saved = await (await response(res)).json();
    assert.equal(saved.version, current.version + 1);
    log.commitCount++;
    const actual = await get('maps');
    assert.deepEqual(actual.layouts.find(l => l.id === plan.layout.id), plan.layout);
    return { ...log, committed: true, version: saved.version, writeMs: performance.now() - time };
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [folder, id, namespace, origin] = process.argv.slice(2);
  assert(folder && id && namespace && origin && process.env.ADMIN_KEY,
    'node scripts/layered-publisher/apply.mjs <候选目录> <已核准摘要> <命名空间> <本地副本 URL>');
  console.log(JSON.stringify(await apply(loopback(origin, process.env.ADMIN_KEY), folder, id, namespace), null, 2));
}
