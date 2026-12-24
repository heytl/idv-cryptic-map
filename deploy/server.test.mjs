import { layerFixture } from './layered-fixture.mjs';
import { isSpaNavigation, retiredDocumentResponse } from './static-assets.mjs';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

test('SPA fallback only covers document navigation routes', () => {
  assert.equal(isSpaNavigation('/S1/4/16', 'GET', 'text/html'), true);
  assert.equal(isSpaNavigation('/maps/lady-of-doom/hard/side', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/about', 'HEAD', 'text/html'), true);
  assert.equal(isSpaNavigation('/v1', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/not-a-known-page', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/maps-v6.json', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/r2/maps/full/a.webp', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/assets/app.js', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/api/admin/v4/maps', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/admin/', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/sw.js', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/favicon.ico', 'GET', 'text/html'), false);
  assert.equal(isSpaNavigation('/S1/4/16', 'POST', 'text/html'), false);
  assert.equal(isSpaNavigation('/S1/4/16', 'GET', 'application/json'), false);
});

test('retired documents discard the query and fragment without serving the SPA to other methods', async () => {
  for (const path of ['/maps', '/maps/map/hard/front/layout/100/b2', '/layouts/map/hard/920010/b1', '/v1', '/nightmare/front/map/100/b1']) {
    for (const method of ['GET', 'HEAD']) {
      const response = retiredDocumentResponse(path, method, 'text/html,application/xhtml+xml');
      assert.equal(response?.status, 302, path);
      assert.equal(response.headers.get('Location'), '/#');
      assert.equal(response.headers.get('Vary'), 'Accept');
      assert.equal(await response.text(), '');
    }
    assert.equal(retiredDocumentResponse(path, 'POST', 'text/html'), null);
    assert.equal(retiredDocumentResponse(path, 'GET', 'application/json'), null);
  }
  for (const path of ['/maps/unknown', '/r2/maps/full/a.webp', '/maps/full/a.webp', '/maps-v6.json', '/admin/', '/S1/4/999'])
    assert.equal(retiredDocumentResponse(path, 'GET', 'text/html'), null);
});
test('server authentication, SQLite migrations, media, backups, conflicts and restart persistence', async () => {
  const data = mkdtempSync(join(tmpdir(), 'idv-docker-'));
  const base = 'http://localhost:18767';
  const key = 'integration-test-random-key-with-32-characters';
  const auth = { Authorization: `Bearer ${key}` };
  let child;
  const start = async (loginKey = key) => {
    child = spawn(process.execPath, ['deploy/server.mjs'], { env: { ...process.env, DATA_DIR: data, PORT: '18767', ADMIN_KEY: loginKey }, stdio: ['ignore', 'pipe', 'pipe'] });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Server exited before startup'); })]);
  };
  const stop = async () => { child.kill(); await once(child, 'exit'); };
  const call = async (path, options = {}) => {
    if (!options.headers?.Host) return fetch(base + path, { ...options, headers: { ...auth, ...options.headers } });
    // fetch reserves Host; use HTTP directly to emulate a proxy preserving it.
    const prepared = new Request(base + path, { ...options, headers: { ...auth, ...options.headers } });
    const body = options.body ? Buffer.from(await prepared.arrayBuffer()) : undefined;
    return new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { method: prepared.method, headers: Object.fromEntries(prepared.headers) }, res => {
        const chunks = []; res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
      });
      req.on('error', reject); req.end(body);
    });
  };
  try {
    await start();
    const documentHeaders = { Accept: 'text/html' };
    const home = await call('/', { headers: documentHeaders });
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('Link'), '</maps-v6.json?catalog=layouts>; rel=preload; as=fetch; crossorigin=anonymous');
    for (const path of ['/about', '/changelog', '/S999/3/25', '/healthz']) {
      assert.equal((await call(path, { headers: documentHeaders })).headers.get('Link'), null, path);
    }
    assert.equal((await fetch(base + '/api/admin/v4/maps')).status, 401);
    assert.equal((await fetch(base + '/admin/', { redirect: 'manual' })).status, 303);
    assert.match(await (await fetch(base + '/admin/')).text(), /登录工作台/);
    const login = body => fetch(base + '/auth/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await login({ key: 'wrong' })).status, 401);
    assert.equal((await fetch(base + '/api/admin/stats')).headers.get('WWW-Authenticate'), null);
    assert.equal((await fetch(base + '/auth/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })).status, 403);
    const signedIn = await login({ key });
    assert.equal(signedIn.status, 200);
    const setCookie = signedIn.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/);
    const Cookie = setCookie.split(';')[0];
    const formLogin = (password, remember = false) => fetch(base + '/auth/login', { method: 'POST', redirect: 'manual', headers: { Origin: base }, body: new URLSearchParams({ username: 'admin', password, ...(remember ? { remember: 'on' } : {}) }) });
    const rejectedForm = await formLogin('incorrect', true);
    assert.equal(rejectedForm.status, 401);
    const rejectedHtml = await rejectedForm.text();
    assert.match(rejectedHtml, /密钥不正确/);
    assert.doesNotMatch(rejectedHtml, /value="incorrect"/);
    assert.match(rejectedHtml, /type="checkbox" checked/);
    const ordinaryForm = await formLogin(key);
    assert.equal(ordinaryForm.status, 303); assert.equal(ordinaryForm.headers.get('location'), '/admin/');
    assert.match(ordinaryForm.headers.get('set-cookie'), /Max-Age=28800/);
    const rememberedForm = await formLogin(key, true);
    assert.equal(rememberedForm.status, 303);
    assert.match(rememberedForm.headers.get('set-cookie'), /Max-Age=2592000/);
    const RememberCookie = rememberedForm.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/admin/stats', { headers: { Authorization: 'Basic '+Buffer.from('admin:'+key).toString('base64') } })).status, 401);
    assert.equal((await fetch(base + '/api/admin/stats', { headers: { Cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/admin/v4/maps', { method: 'PUT', headers: { Cookie, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await call('/healthz')).status, 200);
    const httpsLogin = await call('/auth/login', { method: 'POST', headers: { Host: 'maps.example', Origin: 'https://maps.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    assert.equal(httpsLogin.status, 200);
    assert.match(httpsLogin.headers.get('set-cookie'), /; Secure/);
    assert.match(httpsLogin.headers.get('set-cookie'), /Max-Age=28800/);
    assert.equal(httpsLogin.headers.get('set-cookie').includes(key), false);
    assert.equal((await call('/api/admin/stats')).status, 200);
    const config = await (await call('/api/admin/v4/maps')).json();
    const save = () => call('/api/admin/v4/maps', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config, baseVersion: 0 }) });
    assert.equal((await save()).status, 200);
    assert.equal((await save()).status, 409);
    assert.equal((await (await call('/api/admin/v4/backups')).json()).backups.length, 1);
    const form = new FormData(); form.set('kind', 'full'); form.set('file', new Blob(['RIFF0000WEBPtest'], { type: 'image/webp' }), 'test.webp');
    const uploaded = await call('/api/admin/v4/images', { method: 'POST', body: form });
    assert.equal(uploaded.status, 200);
    const { asset, url } = await uploaded.json();
    assert.equal(url, '/r2/' + asset.key);
    for (const domain of ['first.example', 'second.example']) {
      const headers = { Host: domain, Origin: `https://${domain}` };
      const form = new FormData(); form.set('kind', 'full'); form.set('file', new Blob(['RIFF0000WEBPtest']), 'test.webp');
      const r = await call('/api/admin/v4/images', { method: 'POST', headers, body: form });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).url, '/r2/' + asset.key);
      assert.equal((await call('/telemetry/events', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
      assert.equal((await call('/telemetry/events', { method: 'POST', headers: { ...headers, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
      const publicResponse = await call('/maps-v4.json', { headers });
      assert.match(publicResponse.headers.get('ETag'), /-relative/);
      const modernResponse = await call('/maps-v5.json', { headers });
      assert.equal((await modernResponse.json()).schemaVersion, 5);
      assert.match(modernResponse.headers.get('ETag'), /maps-v5-.*-relative/);
    }
    assert.equal((await fetch(base + '/r2/' + asset.key)).status, 200);
    const svgForm = new FormData();
    svgForm.set('kind', 'route');
    svgForm.set('file', new Blob(['<svg viewBox="0 0 24 24"><path d="M0 0L24 24"/></svg>']), 'route.svg');
    const svgUpload = await call('/api/admin/v4/images', { method: 'POST', body: svgForm });
    assert.equal(svgUpload.status, 200);
    const { url: svgUrl } = await svgUpload.json();
    const publicSvg = async (method = 'GET') => {
      const response = await fetch(base + svgUrl, { method });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
      assert.match(response.headers.get('content-security-policy'), /script-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox$/);
      return response.text();
    };
    const svgText = await publicSvg();
    assert.match(svgText, /<path d="M0 0L24 24"\/>/);
    assert.equal(await publicSvg('HEAD'), '');
    assert.equal((await fetch(base + '/r2/backups-v3/snapshot-v0.json')).status, 404);
    assert.equal((await call('/api/admin/v4/maps', { method: 'PUT', headers: { Origin: 'https://evil.example' } })).status, 403);
    // 验证更新日志与系统反馈公开/后台接口及重启持久化
    assert.equal((await fetch(base + '/api/admin/v4/changelogs')).status, 401);
    assert.equal((await fetch(base + '/api/admin/v4/feedback')).status, 401);
    const createdLogRes = await call('/api/admin/v4/changelogs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 'V6.9.0',
        tag: 'release',
        title: 'Docker 集成测试更新日志',
        summary: '验证重启持久化与 ETag 304',
        content: '- 持久化测试项',
        status: 'published',
        notifyPopup: true,
      }),
    });
    assert.equal(createdLogRes.status, 201);
    const publicLog = await fetch(base + '/changelog.json');
    assert.equal(publicLog.status, 200);
    const logEtag = publicLog.headers.get('etag');
    assert.ok(logEtag);
    assert.equal((await fetch(base + '/changelog.json', { headers: { 'If-None-Match': logEtag } })).status, 304);
    assert.equal((await publicLog.json()).entries[0].version, 'V6.9.0');

    // 公开反馈同源校验、写入与去重限流
    const fbPayload = {
      category: 'suggestion',
      content: '这是一条用于验证 Docker 持久化与同源校验的系统反馈内容。',
      openedDurationMs: 2500,
      clientToken: 'docker-test-token-1234567890',
      context: { pageType: 'catalog', pageUrl: '/' },
    };
    assert.equal((await fetch(base + '/feedback', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify(fbPayload),
    })).status, 403);
    const fbOk = await fetch(base + '/feedback', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(fbPayload),
    });
    assert.equal(fbOk.status, 201);
    const fbDup = await fetch(base + '/feedback', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(fbPayload),
    });
    assert.equal(fbDup.status, 429);
    await stop(); await start();
    assert.equal((await (await fetch(base + '/changelog.json')).json()).entries[0].version, 'V6.9.0');
    assert.equal((await (await call('/api/admin/v4/feedback/summary')).json()).openCount, 1);
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie: RememberCookie } })).status, 200);
    assert.equal((await fetch(base + '/auth/logout', { method: 'POST', headers: { Cookie: RememberCookie, Origin: base } })).status, 200);
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie: RememberCookie } })).status, 401);
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie } })).status, 200);
    assert.equal((await (await call('/api/admin/v4/maps')).json()).version, 1);
    assert.equal((await fetch(base + '/r2/' + asset.key)).status, 200);
    assert.equal(await publicSvg(), svgText);
    assert.equal((await call('/api/admin/stats/export')).status, 200);
    assert.equal((await fetch(base + '/auth/logout', { method: 'POST', headers: { Cookie, Origin: base } })).status, 200);
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie } })).status, 401);
    const expiredLogin = await login({ key });
    const expiredCookie = expiredLogin.headers.get('set-cookie').split(';')[0];
    const db = new DatabaseSync(join(data, 'app.sqlite'));
    const row = db.prepare('SELECT token_hash FROM admin_sessions').get();
    assert.ok(row); assert.notEqual(row.token_hash, expiredCookie.split('=')[1]);
    db.exec('UPDATE admin_sessions SET expires=0'); db.close();
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie: expiredCookie } })).status, 401);
    const beforeRotation = await login({ key });
    const rotationCookie = beforeRotation.headers.get('set-cookie').split(';')[0];
    const rotationRemember = (await formLogin(key, true)).headers.get('set-cookie').split(';')[0];
    await stop(); await start('a-different-key-that-is-longer-than-32-characters');
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie: rotationCookie } })).status, 401);
    assert.equal((await fetch(base + '/auth/session', { headers: { Cookie: rotationRemember } })).status, 401);
    await stop(); await start();
    for (let i = 0; i < 10; i++) assert.equal((await login({ key: 'wrong' })).status, 401);
    const limited = await login({ key });
    assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  } finally { if (child && child.exitCode === null) await stop(); rmSync(data, { recursive: true, force: true }); }
});

test('upgrade a populated legacy SQLite database without changing content until an explicit V4 save', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'idv-upgrade-'));
  const base = 'http://localhost:18768';
  const key = randomBytes(32).toString('hex');
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const legacy = JSON.parse(readFileSync('apps/web/src/data/maps-v3.snapshot.json', 'utf8'));
  const baseline = JSON.stringify(legacy);
  const media = readFileSync('scripts/fixtures/layout.webp');
  const keys = new Set();
  const collect = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.key === 'string') keys.add(value.key);
    Object.values(value).forEach(collect);
  };
  collect(legacy);
  const seed = new DatabaseSync(join(data, 'app.sqlite'));
  seed.exec('CREATE TABLE kv (key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE objects (key TEXT PRIMARY KEY,bytes BLOB NOT NULL,metadata TEXT NOT NULL,uploaded TEXT NOT NULL); CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of ['0001_statistics.sql', '0002_visit_client.sql']) {
    seed.exec(readFileSync(`workers/migrations/${name}`, 'utf8'));
    seed.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  seed.prepare('INSERT INTO kv VALUES (?,?)').run('config:v3:current', baseline);
  for (const asset of keys) seed.prepare('INSERT INTO objects VALUES (?,?,?,?)').run(asset, media, '{"contentType":"image/webp"}', legacy.updatedAt);
  seed.prepare('INSERT INTO visits VALUES (?,?,?,?,?,?,?,?,?)').run('upgrade-baseline', 1, '1-side', 'side', legacy.gameMaps[0].id, 'hard', legacy.updatedAt, legacy.updatedAt.slice(0, 10), 'web');
  seed.close();
  let child;
  const start = async () => {
    child = spawn(process.execPath, ['deploy/server.mjs'], { env: { ...process.env, DATA_DIR: data, PORT: '18768', ADMIN_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Upgrade server exited before startup'); })]);
  };
  const stop = async () => { child.kill(); await once(child, 'exit'); };
  const get = async path => {
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  try {
    await start();
    const v4 = await get('/maps-v4.json');
    const v5 = await get('/maps-v5.json');
    assert.equal(v4.schemaVersion, 4);
    assert.equal(v5.schemaVersion, 5);
    assert.equal(v5.dataVersion, legacy.version);
    assert.deepEqual(v5.layouts.map(l => l.id), v4.layouts.map(l => l.id));
    assert.ok(v5.layouts.length > 0);
    const config = await get('/api/admin/v4/maps');
    assert.equal(config.schemaVersion, 4);
    assert.deepEqual(config.layouts.map(l=>l.id), legacy.layouts.map(l=>l.id));
    assert.ok(config.layouts.every(l=>l.modeLocked));
    // 历史四列对象仍以真实字节为准，旧写入方更新同键后必须失效。
    const legacyDb = new DatabaseSync(join(data, 'app.sqlite'));
    try {
      const mediaKey = 'maps/full/' + '0'.repeat(64) + '.webp';
      const resource = base + '/r2/' + mediaKey;
      const tag = value => '"' + createHash('sha256').update(value).digest('hex') + '"';
      const digestRow = legacyDb.prepare('SELECT sha256 FROM object_digests WHERE key=?');
      const replace = legacyDb.prepare('INSERT OR REPLACE INTO objects VALUES (?,?,?,?)');
      replace.run(mediaKey, media, '{"cacheControl":"private, max-age=60"}', legacy.updatedAt);
      for (const method of ['HEAD', 'GET']) {
        const response = await fetch(resource, { method, headers: { 'If-None-Match': '"else", W/' + tag(media) } });
        assert.equal(response.status, 304);
        assert.equal(response.headers.get('etag'), tag(media));
        assert.equal(response.headers.get('cache-control'), 'private, max-age=60');
        assert.equal((await response.arrayBuffer()).byteLength, 0);
      }
      assert.equal(digestRow.get(mediaKey).sha256, tag(media).slice(1, -1));
      const next = Buffer.concat([media, Buffer.from('changed')]);
      legacyDb.prepare('UPDATE objects SET bytes=? WHERE key=?').run(next, mediaKey);
      assert.equal(digestRow.get(mediaKey), undefined);
      const changed = await fetch(resource, { headers: { 'If-None-Match': tag(media) } });
      assert.equal(changed.status, 200);
      assert.equal(changed.headers.get('etag'), tag(next));
      assert.deepEqual(Buffer.from(await changed.arrayBuffer()), next);
      replace.run(mediaKey, media, '{}', legacy.updatedAt);
      assert.equal(digestRow.get(mediaKey), undefined);
      assert.equal((await fetch(resource, { method: 'HEAD' })).headers.get('etag'), tag(media));
      legacyDb.prepare('DELETE FROM objects WHERE key=?').run(mediaKey);
      assert.equal(digestRow.get(mediaKey), undefined);
      assert.equal((await fetch(resource, { headers: { 'If-None-Match': '*' } })).status, 404);
    } finally { legacyDb.close(); }
    const disk = new DatabaseSync(join(data, 'app.sqlite'), { readOnly: true });
    try {
      assert.equal(disk.prepare('SELECT value FROM kv WHERE key=?').get('config:v3:current').value, baseline);
      assert.equal(disk.prepare('SELECT count(*) AS n FROM migrations').get().n, 3);
      assert.ok(disk.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='changelogs'").get());
      assert.ok(disk.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback_items'").get());
    } finally { disk.close(); }
    const stale = await fetch(base + '/api/admin/v4/maps', { method: 'PUT', headers, body: JSON.stringify({ config: legacy, baseVersion: legacy.version }) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error, 'admin_upgrade_required');
    assert.equal((await get('/api/admin/v4/maps')).version, legacy.version);
    config.gameMaps[0].difficulties.find(d=>d.difficultyId==='hard').visible = false;
    const saved = await fetch(base + '/api/admin/v4/maps', { method: 'PUT', headers, body: JSON.stringify({ config, baseVersion: legacy.version }) });
    assert.equal(saved.status, 200, await saved.text());
    await stop();
    await start();
    const persisted = await get('/api/admin/v4/maps');
    assert.equal(persisted.version, legacy.version + 1);
    assert.equal(persisted.gameMaps[0].difficulties.find(d=>d.difficultyId==='hard').visible, false);
    assert.deepEqual(persisted.layouts, config.layouts);
    for (const endpoint of ['/maps-v4.json', '/maps-v5.json']) {
      const visible = await get(endpoint);
      assert.ok(visible.layouts.length > 0);
      assert.ok(visible.layouts.every(l => l.mode !== 'hard'));
    }
    assert.ok((await get('/api/admin/v4/backups')).backups.some(b => b.key === `backups-v4/snapshot-v${legacy.version}.json`));
    assert.equal((await fetch(base + '/r2/' + [...keys][0])).status, 200);
    const diskAfter = new DatabaseSync(join(data, 'app.sqlite'), { readOnly: true });
    try { assert.equal(diskAfter.prepare('SELECT count(*) AS n FROM visits WHERE event_id=?').get('upgrade-baseline').n, 1); }
    finally { diskAfter.close(); }
    await testLayeredWrites(t, { base, headers, get, config: persisted, data, key, media });
  } finally {
    if (child && child.exitCode === null) await stop();
    rmSync(data, { recursive: true, force: true });
  }
});

async function testLayeredWrites(t, { base, headers, get, config, data, key, media }) {
  const call = async (path, body, origin = base) => {
    const started = performance.now();
    const response = await fetch(origin + '/api/admin/v4/' + path, {
      method: path === 'maps' ? 'PUT' : 'POST', headers, body: JSON.stringify(body),
    });
    const json = await response.json();
    return { status: response.status, json, ms: performance.now() - started };
  };
  const save = (config, origin) => call('maps', { config, baseVersion: config.version }, origin);
  const success = result => {
    assert.equal(result.status, 200, JSON.stringify(result.json.error ?? null) + ' ' + (result.json.detail ?? ''));
    return result.json;
  };
  const failure = (result, status, error) => {
    assert.equal(result.status, status, JSON.stringify(result.json).slice(0, 300));
    assert.equal(result.json.error, error);
  };
  assert.deepEqual(await get('/api/admin/v4/capabilities'), { layeredSourceWrites: true });
  assert.equal((await fetch(base + '/api/admin/v4/capabilities')).status, 401);
  const upload = async (kind, content, fileName) => {
    const form = new FormData();
    form.set('kind', kind);
    form.set('file', new Blob([content]), fileName);
    const response = await fetch(base + '/api/admin/v4/images', {
      method: 'POST', headers: { Authorization: headers.Authorization }, body: form,
    });
    assert.equal(response.status, 200);
    return (await response.json()).asset.key.split('/').pop().split('.')[0];
  };
  const svg = '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>';
  const svgHash = await upload('full', svg, 'full.svg');
  const rasterHash = await upload('full', media, 'full.webp');
  await upload('floor', svg, 'floor.svg');
  await upload('floor', media, 'floor.webp');
  const layered = structuredClone(config);
  await layerFixture(layered.layouts[0], svgHash, rasterHash);
  const source = structuredClone(layered.layouts[0].layeredSource);
  delete layered.layouts[0].layeredSource;
  let state = success(await save(layered));
  const oldExport = await get('/api/admin/v4/export');
  oldExport.assets.forEach(a => { a.sha256 = a.key.endsWith('.svg') ? svgHash : rasterHash; });
  const times = async (state, n) => {
    const ms = [];
    for (let i = 0; i < n; i++) {
      state.layouts[0].remarks = '编辑 ' + i;
      const result = await save(state);
      state = success(result);
      ms.push(result.ms);
    }
    ms.sort((a,b) => a - b);
    return { state, p50: ms[Math.ceil(n * .5) - 1], p95: ms[Math.ceil(n * .95) - 1] };
  };
  const old = await times(state, 30);
  state = old.state;
  const before = structuredClone(state);
  state.layouts[0].layeredSource = source;
  const enabled = await save(state);
  state = success(enabled);
  const modern = await times(state, 30);
  state = modern.state;
  t.diagnostic(JSON.stringify({ equivalentMediaKeys: oldExport.assets.length, samplesPerGroup: 30,
    oldP50: old.p50, oldP95: old.p95, layeredP50: modern.p50, layeredP95: modern.p95, enableMs: enabled.ms }));
  const dropped = structuredClone(state);
  delete dropped.layouts[0].layeredSource;
  failure(await save(dropped), 409, 'layered_source_required');
  failure(await call('import', { manifest: oldExport, baseVersion: state.version }), 409, 'layered_source_required');
  const stale = structuredClone(state);
  stale.layouts[0].layeredSource.origin.revision = 'r2';
  const invalid = await save(stale);
  failure(invalid, 409, 'layered_source_stale');
  assert.match(invalid.json.detail, /horizontal.*重新拼版.*vertical.*人工复核/);
  assert.deepEqual(await get('/api/admin/v4/maps'), state);

  const peer = spawn(process.execPath, ['deploy/server.mjs'], { env: { ...process.env, PORT: '18769', DATA_DIR: data, ADMIN_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await Promise.race([once(peer.stdout, 'data'), once(peer, 'exit').then(() => { throw Error('并发服务启动失败'); })]);
    const edits = ['第一个编辑', '第二个编辑'].map((remark, i) => {
      const next = structuredClone(state);
      next.layouts[0].remarks = remark;
      return save(next, i ? 'http://localhost:18769' : base);
    });
    const results = await Promise.all(edits);
    assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
    failure(results.find(r => r.status === 409), 409, 'version_conflict');
    state = success(results.find(r => r.status === 200));
    assert.deepEqual(await get('/api/admin/v4/maps'), state);
  } finally {
    if (peer.exitCode === null) { peer.kill(); await once(peer, 'exit'); }
  }
  const restore = (snapshot, version) => call('restore', {
    key: 'backups-v4/snapshot-v' + snapshot + '.json', baseVersion: version,
  });
  failure(await restore(before.version, state.version - 1), 409, 'version_conflict');
  // 仅在隔离测试库模拟已留存对象和快照受损，检查失败不会提前切换版本。
  const disk = new DatabaseSync(join(data, 'app.sqlite'));
  try {
    const key = state.layouts[0].presentation.full.horizontal.rasterKey;
    const oldMedia = disk.prepare('SELECT bytes FROM objects WHERE key=?').get(key).bytes;
    const replace = disk.prepare('UPDATE objects SET bytes=? WHERE key=?');
    replace.run(Buffer.from('corrupted'), key);
    failure(await restore(before.version, state.version), 400, 'asset_checksum_mismatch');
    replace.run(oldMedia, key);
    const snapKey = 'backups-v4/snapshot-v' + before.version + '.json';
    const snap = disk.prepare('SELECT bytes FROM objects WHERE key=?').get(snapKey).bytes;
    replace.run(Buffer.from(JSON.stringify({ ...before, version: before.version + 1 })), snapKey);
    failure(await restore(before.version, state.version), 400, 'invalid_backup_version');
    replace.run(snap, snapKey);
    const currentKey = 'backups-v4/snapshot-v' + state.version + '.json';
    disk.prepare('INSERT INTO objects VALUES (?,?,?,?)').run(currentKey, snap, '{}', state.updatedAt);
    failure(await restore(before.version, state.version), 409, 'backup_conflict');
    disk.prepare('DELETE FROM objects WHERE key=?').run(currentKey);
    assert.deepEqual(await get('/api/admin/v4/maps'), state);
  } finally { disk.close(); }
  const oldState = success(await restore(before.version, state.version));
  assert.deepEqual(oldState.layouts, before.layouts);
  const replay = success(await restore(state.version, oldState.version));
  assert.deepEqual(replay.layouts, state.layouts);
  const latest = await get('/api/admin/v4/export');
  latest.assets.forEach(a => { a.sha256 = a.key.endsWith('.svg') ? svgHash : rasterHash; });
  latest.config.layouts[0].remarks = '导入的编辑';
  const imported = success(await call('import', { manifest: latest, baseVersion: replay.version }));
  assert.deepEqual(imported.layouts[0].layeredSource, source);
  failure(await call('import', { manifest: latest, baseVersion: replay.version }), 409, 'version_conflict');
}
