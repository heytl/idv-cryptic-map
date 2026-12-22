import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeSvg, capturedMediaPath, collectPublicMediaRefs, mediaPathPattern,
  prepareMinitoolConfig, rewriteMinitoolMedia } from './vector-media.mjs';

async function download(url, contentType) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000), cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
      if (!response.ok) throw Error('HTTP ' + response.status);
      if (contentType && response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== contentType) {
        throw Error('Unexpected image content type');
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length) throw Error('Empty response');
      return bytes;
    } catch (error) {
      if (attempt === 2) throw Error('Cannot capture ' + new URL(url).pathname + ': ' + error.message);
    }
  }
}

async function capture(endpoint, destination, validate, hash) {
  const configBytes = await download(endpoint);
  const config = JSON.parse(configBytes);
  validate(config, endpoint);
  const projected = prepareMinitoolConfig(config);
  const urls = [...new Set(collectPublicMediaRefs(projected).map(([item, key]) => new URL(item[key], endpoint).href))];
  const previous = await readFile(resolve(destination, 'capture.json'), 'utf8')
    .then(data => JSON.parse(data).mediaIndex).catch(() => []);
  const cached = new Map(previous.map(item => [item.source, item.path]));
  const mediaIndex = [];
  let reused = 0, downloaded = 0, index = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (index < urls.length) {
      const href = urls[index++];
      const url = new URL(href);
      const extension = url.pathname.match(/\.(webp|svg)$/)?.[1];
      if (!extension || url.protocol !== 'https:' || url.username || url.password) throw Error('Invalid public media URL');
      const key = url.pathname.match(/\/([a-f0-9]{8}|[a-f0-9]{64})\.(?:webp|svg)$/)?.[1];
      const cachedPath = cached.get(href);
      let bytes;
      if (key && mediaPathPattern.test(cachedPath ?? '')) {
        const candidate = await readFile(resolve(destination, cachedPath)).catch(() => undefined);
        const digest = candidate && hash(candidate);
        if (digest?.startsWith(key) && cachedPath === `media/${digest}.${extension}`) {
          bytes = candidate;
          reused++;
        }
      }
      const needsWrite = !bytes;
      if (!bytes) {
        bytes = await download(url, extension === 'svg' ? 'image/svg+xml' : 'image/webp');
        downloaded++;
      }
      if (extension === 'svg') assertSafeSvg(bytes);
      else if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw Error('Invalid WebP');
      const sha256 = hash(bytes);
      if (key && !sha256.startsWith(key)) throw Error('Public media hash mismatch');
      const path = `media/${sha256}.${extension}`;
      if (needsWrite) await writeFile(resolve(destination, path), bytes);
      // 同一文件可能对应多个公开引用，闭包依靠哈希名去重。
      mediaIndex.push({ source: href, path, sha256, bytes: bytes.length });
    }
  }));
  const configSha256 = hash(configBytes);
  if (hash(await download(endpoint)) !== configSha256) throw Error('Config changed during capture; retry');
  mediaIndex.sort((a, b) => a.source.localeCompare(b.source));
  await writeFile(resolve(destination, 'source.json'), configBytes);
  await writeFile(resolve(destination, 'capture.json'), JSON.stringify({
    sourceUrl: endpoint.href, capturedAt: new Date().toISOString(), configSha256, mediaIndex,
  }, null, 2));
  return { reused, downloaded };
}

async function captureChangelogSnapshot(endpoint) {
  try {
    const url = new URL('/changelog.json', endpoint);
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.schemaVersion === 1 && Array.isArray(data.entries) && data.entries.length > 0) {
      return data.entries;
    }
  } catch {
    // 线上尚未上线 /changelog.json 或离线快照构建时平滑回落内置静态日志
  }
  return null;
}

// 线上公开接口为默认来源，历史 Git 快照须显式选择。
export async function loadSource({ root, scratch, git, hash, validate }) {
  const frozen = process.env.MINITOOL_SNAPSHOT_REF;
  const publisherSha = git('rev-parse', frozen || 'main').toString().trim();
  const publisher = git('show', `${publisherSha}:scripts/static/lib.mjs`);
  await mkdir(scratch, { recursive: true });
  if (frozen) {
    await writeFile(resolve(scratch, 'static-lib.mjs'), publisher);
    const { extractGitArchive } = await import(pathToFileURL(resolve(scratch, 'static-lib.mjs')).href);
    const release = JSON.parse(git('show', `${publisherSha}:site/release.json`));
    if (release.schemaVersion !== 6) throw Error('Expected a public V6 snapshot');
    const archive = resolve(scratch, 'snapshot.tar');
    await writeFile(archive, git('archive', publisherSha, 'site/maps-v6.json', 'site/media'));
    const captured = resolve(scratch, publisherSha);
    await mkdir(captured, { recursive: true });
    await extractGitArchive(archive, captured);
    const configPath = resolve(captured, 'site/maps-v6.json');
    const configBytes = await readFile(configPath), original = JSON.parse(configBytes);
    validate(original, 'https://snapshot.invalid');
    if (original.layouts.length !== release.layouts || original.gameMaps.length !== release.gameMaps || original.dataVersion !== release.dataVersion) throw Error('Snapshot metadata mismatch');
    const config = prepareMinitoolConfig(original);
    return { config, configBytes, configPath, mediaRoot: resolve(captured, 'site'), publisher,
      snapshotSha: publisherSha, source: { kind: 'git-snapshot', ref: frozen, snapshotSha: publisherSha, capturedAt: release.capturedAt } };
  }

  const project = await readFile(resolve(root, 'packages/shared/src/project-info.ts'), 'utf8');
  const website = project.match(/website:\s*"([^"]+)"/)?.[1];
  if (!website) throw Error('Cannot resolve the project production website');
  const productionUrl = new URL('maps-v6.json?catalog=layouts', website).href;
  const endpoint = new URL(process.env.MINITOOL_SOURCE_URL || productionUrl);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || (endpoint.search && endpoint.search !== '?catalog=layouts') || endpoint.hash || endpoint.pathname !== '/maps-v6.json') throw Error('Use a public HTTPS V6 endpoint without credentials');
  const preparedCapture = process.env.MINITOOL_CAPTURE_DIR;
  const captured = preparedCapture ? resolve(preparedCapture) : resolve(scratch, 'captures/live');
  await mkdir(resolve(captured, 'media'), { recursive: true });
  const stats = preparedCapture ? { reused: 0, downloaded: 0 } : await capture(endpoint, captured, validate, hash);
  const captureInfo = JSON.parse(await readFile(resolve(captured, 'capture.json'), 'utf8'));
  if (captureInfo.sourceUrl !== endpoint.href) throw Error('Prepared capture origin mismatch');
  const capturedAt = Date.parse(captureInfo.capturedAt);
  if (preparedCapture && (!Number.isFinite(capturedAt) || Date.now() - capturedAt > 60 * 60 * 1000)) throw Error('Prepared capture is stale');
  const configPath = resolve(captured, 'source.json');
  const configBytes = await readFile(configPath), original = JSON.parse(configBytes);
  if (hash(configBytes) !== captureInfo.configSha256) throw Error('Capture metadata hash mismatch');
  validate(original, endpoint);
  const byUrl = new Map(captureInfo.mediaIndex.map(item => [item.source, item.path]));
  const config = rewriteMinitoolMedia(prepareMinitoolConfig(original), url => '/' + capturedMediaPath(url, byUrl, endpoint));
  const source = { kind: endpoint.href === productionUrl ? 'production-public-api' : 'custom-public-api',
    url: endpoint.href, capturedAt: captureInfo.capturedAt, configSha256: captureInfo.configSha256,
    configPath: relative(root, configPath).replaceAll('\\','/'), publisherSha, reusedImages: stats.reused, downloadedImages: stats.downloaded };
  const changelogEntries = preparedCapture ? null : await captureChangelogSnapshot(endpoint);
  return { config, configBytes, configPath, mediaRoot: captured, publisher, snapshotSha: null, source, changelogEntries };
}
