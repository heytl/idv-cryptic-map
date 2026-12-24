import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, sep, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { createAuth } from './auth.mjs';
import { isDocumentRequest, shortLayoutPath } from './static-assets.mjs';
import { Readable } from 'node:stream';
import worker from '../dist/worker.mjs';

const adminKey = process.env.ADMIN_KEY || process.env.ADMIN_PASSWORD;
const data = resolve(process.env.DATA_DIR || './data');
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(resolve(data, 'app.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY,bytes BLOB NOT NULL,metadata TEXT NOT NULL,uploaded TEXT NOT NULL); CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)');
for (const name of readdirSync(new URL('../workers/migrations/', import.meta.url)).filter(n => n.endsWith('.sql')).sort()) {
  if (db.prepare('SELECT name FROM migrations WHERE name=?').get(name)) continue;
  db.exec('BEGIN IMMEDIATE');
  try { db.exec(readFileSync(new URL(`../workers/migrations/${name}`, import.meta.url), 'utf8')); db.prepare('INSERT INTO migrations VALUES (?)').run(name); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function statement(sql, args = []) {
  return {
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const res = db.prepare(sql).run(...args);
      return {
        results: [],
        meta: {
          ...res,
          changes: Number(res.changes ?? 0),
          last_row_id: Number(res.lastInsertRowid ?? 0),
        },
      };
    },
    execute: () => ({ results: db.prepare(sql).all(...args) }),
  };
}
// 独立缓存兼容旧库和四列写入方，覆盖同键对象时在原写事务内失效。
db.exec(`
  CREATE TABLE IF NOT EXISTS object_digests (key TEXT PRIMARY KEY, sha256 TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS invalidate_digest_insert AFTER INSERT ON objects BEGIN
    DELETE FROM object_digests WHERE key=NEW.key;
  END;
  CREATE TRIGGER IF NOT EXISTS invalidate_digest_update AFTER UPDATE OF key,bytes ON objects BEGIN
    DELETE FROM object_digests WHERE key IN (OLD.key, NEW.key);
  END;
  CREATE TRIGGER IF NOT EXISTS invalidate_digest_delete AFTER DELETE ON objects BEGIN
    DELETE FROM object_digests WHERE key=OLD.key;
  END;
`);
const objectQuery = 'FROM objects LEFT JOIN object_digests USING (key) WHERE key=?';
const readMeta = db.prepare(`SELECT metadata, uploaded, length(bytes) AS size, sha256 ${objectQuery}`);
// 尚无摘要时延后读取正文，在补算事务内只取一次 BLOB。
const readObject = db.prepare(`SELECT CASE WHEN sha256 IS NOT NULL THEN bytes END AS bytes, metadata, uploaded, length(bytes) AS size, sha256 ${objectQuery}`);
const readLegacyObject = db.prepare(`SELECT bytes, metadata, uploaded, length(bytes) AS size, sha256 ${objectQuery}`);
const hasObject = db.prepare('SELECT 1 FROM objects WHERE key=?');
const saveDigest = db.prepare('INSERT OR REPLACE INTO object_digests (key,sha256) VALUES (?,?)');
const putObject = db.prepare('INSERT OR REPLACE INTO objects (key,bytes,metadata,uploaded) VALUES (?,?,?,?)');

function object(key, includeBody) {
  let row = (includeBody ? readObject : readMeta).get(key);
  if (!row) return null;
  if (!row.sha256) {
    // 仅为历史对象补算，持有写锁时复核当前版本，防止摘要与替换后的内容错配。
    db.exec('BEGIN IMMEDIATE');
    try {
      row = readLegacyObject.get(key);
      if (row && !row.sha256) {
        row.sha256 = createHash('sha256').update(row.bytes).digest('hex');
        saveDigest.run(key, row.sha256);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    if (!row) return null;
  }
  const info = {
    key, size: row.size, uploaded: new Date(row.uploaded),
    httpMetadata: JSON.parse(row.metadata), httpEtag: '"' + row.sha256 + '"',
  };
  if (!includeBody) return info;
  return {
    ...info, body: row.bytes,
    arrayBuffer: async () => row.bytes.byteOffset === 0 && row.bytes.byteLength === row.bytes.buffer.byteLength
      ? row.bytes.buffer
      : row.bytes.buffer.slice(row.bytes.byteOffset, row.bytes.byteOffset + row.bytes.byteLength),
    json: async () => JSON.parse(new TextDecoder().decode(row.bytes)),
  };
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml; charset=utf-8', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
// 单条 SQLite 写语句在同一事务中比较当前有效版本并写入，沿用旧库读取优先级。
const switchConfig = db.prepare(`
  INSERT INTO kv (key,value)
  SELECT 'config:v4:current', ? WHERE ? = COALESCE((
    SELECT json_extract(value,'$.version') FROM kv
    WHERE key IN ('config:v4:current','config:v3:current','config:v2:current')
    ORDER BY key DESC LIMIT 1
  ),0)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value
`);
const env = {
  DEV_DISABLE_AUTH: '1', // Only reached after the server's own Basic authentication gate.
  RELATIVE_MEDIA_URLS: '1',
  TELEMETRY_WECHAT_APP_ID: process.env.TELEMETRY_WECHAT_APP_ID,
  TRUST_PROXY_IP_HEADER: process.env.TRUST_PROXY_IP_HEADER,
  CONFIG: {
    get: async (key, type) => { const value = db.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value ?? null; return value && type === 'json' ? JSON.parse(value) : value; },
    compareAndSetCurrent: async (value, expected) => switchConfig.run(value, expected).changes === 1,
    put: async (key, value) => { db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?)').run(key, value); },
  },
  MEDIA: {
    exists: async key => !!hasObject.get(key),
    get: async key => object(key, true), head: async key => object(key, false),
    put: async (key, value, options = {}) => {
      const bytes = typeof value === 'string' ? Buffer.from(value) : new Uint8Array(value);
      const metadata = JSON.stringify(options.httpMetadata || {});
      const uploaded = new Date().toISOString();
      if (!options.sha256) {
        putObject.run(key, bytes, metadata, uploaded);
        return;
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        putObject.run(key, bytes, metadata, uploaded);
        saveDigest.run(key, options.sha256);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    list: async ({ prefix = '', cursor = '' }) => {
      const rows = db.prepare('SELECT key,uploaded FROM objects WHERE substr(key,1,?)=? AND key>? ORDER BY key LIMIT 1001').all(prefix.length, prefix, cursor);
      const objects = rows.slice(0, 1000).map(row => ({ ...row, uploaded: new Date(row.uploaded) }));
      return { objects, truncated: rows.length > 1000, cursor: objects.at(-1)?.key };
    },
  },
  STATS: { prepare: statement, batch: async statements => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = statements.map(s => s.execute()); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  } },
  TELEMETRY_LIMITER: { limit: async ({ key }) => {
    const now = Date.now();
    for (const [ip, value] of limits) if (now - value.start >= 60000) limits.delete(ip);
    let bucket = limits.get(key);
    if (!bucket) { bucket = { start: now, count: 0 }; limits.set(key, bucket); }
    return { success: ++bucket.count <= 60 };
  } },
  FEEDBACK_LIMITER: { limit: async ({ key }) => {
    const now = Date.now();
    for (const [ip, value] of feedbackLimits) {
      if (now - value.hourStart >= 3600000) feedbackLimits.delete(ip);
    }
    let bucket = feedbackLimits.get(key);
    if (!bucket) {
      bucket = { minStart: now, minCount: 0, hourStart: now, hourCount: 0 };
      feedbackLimits.set(key, bucket);
    }
    if (now - bucket.minStart >= 60000) {
      bucket.minStart = now;
      bucket.minCount = 0;
    }
    if (now - bucket.hourStart >= 3600000) {
      bucket.hourStart = now;
      bucket.hourCount = 0;
    }
    if (bucket.minCount >= 15 || bucket.hourCount >= 100) {
      return { success: false };
    }
    bucket.minCount += 1;
    bucket.hourCount += 1;
    return { success: true };
  } },
  ASSETS: { fetch: async request => {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const root = resolve('apps/web/dist');
    const asset = path === '/' ? '/index.html' : path === '/404' ? '/404.html' : path === '/admin/' ? '/admin/index.html' : path;
    const file = resolve(root, `.${asset}`);
    if (!file.startsWith(root + sep)) return new Response(null, { status: 404 });
    try {
      if (!statSync(file).isFile()) return new Response(null, { status: 404 });
      return new Response(request.method === 'HEAD' ? null : readFileSync(file), { headers: { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': path.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache' } });
    } catch { return new Response(null, { status: 404 }); }
  } },
};
const auth = createAuth(db, adminKey);
const limits = new Map();
const feedbackLimits = new Map();
// Serialize requests so read/check/backup/save cannot interleave across editors.
let queue = Promise.resolve();
const server = createServer((req, res) => {
  const run = async () => {
    // The reverse proxy must preserve Host. Do not trust forwarded headers.
    const incomingOrigin = req.headers.origin;
    const host = req.headers.host;
    if (!host || /[/\\\s@?#]/.test(host)) { res.writeHead(400); res.end(); return; }
    let browserOrigin;
    try { browserOrigin = incomingOrigin ? new URL(incomingOrigin) : null; } catch {}
    const sameHost = browserOrigin && ['http:', 'https:'].includes(browserOrigin.protocol) && browserOrigin.host === host;
    const origin = sameHost ? browserOrigin.origin : `http://${host}`;
    const url = new URL(req.url, origin);
    if (await auth.handle(req, res, url, sameHost)) return;
    const admin = url.pathname === '/admin' || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/api/');
    if (admin && !auth.authenticated(req)) {
      const page = (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) && ['GET', 'HEAD'].includes(req.method);
      res.writeHead(page ? 303 : 401, { ...(page ? { Location: '/admin/login' } : { 'Content-Type': 'application/json' }), 'Cache-Control': 'no-store' }); res.end(page ? undefined : JSON.stringify({ error: '登录已过期，请重新登录', loginUrl: '/admin/login' })); return;
    }
    if (admin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && ((incomingOrigin && !sameHost) || req.headers['sec-fetch-site'] === 'cross-site')) { res.writeHead(403); res.end(); return; }
    if (admin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.headers.authorization?.startsWith('Bearer ') && !sameHost) { res.writeHead(403); res.end(); return; }
    if (url.pathname === '/healthz') { db.prepare('SELECT 1').get(); res.writeHead(200); res.end('ok'); return; }
    if (url.pathname === '/admin') { res.writeHead(308, { Location: '/admin/' }); res.end(); return; }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    headers.set('CF-Connecting-IP', req.socket.remoteAddress || 'unknown');
    const request = new Request(url, { method: req.method, headers, ...(!['GET', 'HEAD'].includes(req.method) ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
    const response = await worker.fetch(request, { ...env, TELEMETRY_ORIGIN: origin });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set('X-Content-Type-Options', 'nosniff');
    if (response.status === 200 && isDocumentRequest(req.method, headers.get('Accept') || '') &&
        (url.pathname === '/' || url.pathname === '/index.html' || shortLayoutPath.test(url.pathname))) {
      // 目录和攻略都要等公开配置。让浏览器把它与入口脚本、样式并行加载。
      responseHeaders.append('Link', '</maps-v6.json?catalog=layouts>; rel=preload; as=fetch; crossorigin=anonymous');
    }
    if (admin) {
      responseHeaders.set('Cache-Control', 'no-store');
      responseHeaders.set('X-Frame-Options', 'DENY');
    }
    res.writeHead(response.status, Object.fromEntries(responseHeaders));
    if (req.method === 'HEAD' || !response.body) res.end(); else res.end(Buffer.from(await response.arrayBuffer()));
  };
  queue = queue.then(run).catch(error => { console.error('request_failed', error); if (!res.headersSent) res.writeHead(500); res.end(); });
});
server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => console.log('Server listening with same-origin media (domain independent)'));
const maintenance = setInterval(() => { queue = queue.then(() => worker.scheduled({}, env)).catch(console.error); }, 86400000);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { clearInterval(maintenance); server.close(() => { db.close(); process.exit(0); }); });
