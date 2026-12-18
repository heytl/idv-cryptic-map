import { expect, it } from 'vitest';
import { assetKeysV4 } from '../packages/shared/src/index';
import { fixtureV4 } from '../packages/shared/test/fixtures';
import worker from './index';
import { MAX_SVG_BYTES } from './svg-sanitizer';
import type { Env } from './types';

const origin = 'https://map.test';
const svgType = 'image/svg+xml; charset=utf-8';
const source = '<?xml version="1.0"?><svg width="40" height="20"><!-- note --><rect width="2" height="3"/></svg>';
const sha = async (value: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', value))]
  .map(n => n.toString(16).padStart(2, '0')).join('');

function harness() {
  const config = fixtureV4();
  const kv = new Map([['config:v4:current', JSON.stringify(config)]]);
  const webp = new TextEncoder().encode('RIFF0000WEBPfixture').buffer;
  const items = new Map<string, { bytes: ArrayBuffer; httpMetadata: R2HTTPMetadata }>(assetKeysV4(config)
    .map(key => [key, { bytes: webp, httpMetadata: { contentType: 'image/webp' } }]));
  const env = {
    DEV_DISABLE_AUTH: '1',
    IMG_BASE_URL: 'https://raster.test',
    CONFIG: {
      get: async (key: string, type?: string) => type === 'json' ? JSON.parse(kv.get(key) ?? 'null') : kv.get(key),
      put: async (key: string, value: string) => kv.set(key, value),
    },
    MEDIA: {
      get: async (key: string) => {
        const item = items.get(key);
        return item && { ...item, body: item.bytes, httpEtag: '"content"', arrayBuffer: async () => item.bytes };
      },
      head: async (key: string) => {
        const item = items.get(key);
        return item && { httpMetadata: item.httpMetadata, httpEtag: '"content"' };
      },
      put: async (key: string, bytes: ArrayBuffer | string, { httpMetadata }: { httpMetadata: R2HTTPMetadata }) =>
        items.set(key, { bytes: typeof bytes === 'string' ? new TextEncoder().encode(bytes).buffer : bytes, httpMetadata }),
    },
  } as unknown as Env;
  const request = (path: string, options?: RequestInit) => worker.fetch(new Request(new URL(path, origin), options), env);
  const upload = (content: BlobPart, name = 'map.svg', kind = 'fullVertical') => {
    const form = new FormData();
    form.set('kind', kind);
    form.set('file', new Blob([content]), name);
    return request('/api/admin/v4/images', { method: 'POST', body: form });
  };
  const assetPath = (key: string) => '/api/admin/v4/assets?key=' + encodeURIComponent(key);
  return { config, items, request, upload, assetPath };
}

it('上传规范 SVG，经带安全头的同源路由分发，备份恢复保留原字节', async () => {
  const { config, items, request, upload, assetPath } = harness();
  const uploaded = await upload(source, 'sniff-me.txt');
  expect(uploaded.status).toBe(200);
  const { asset, url, ...metadata } = await uploaded.json() as { asset: { key: string }; url: string };
  expect(metadata).toEqual({ mime: 'image/svg+xml', viewBox: '0 0 40 20', width: 40, height: 20 });
  expect(url).toBe(origin + '/r2/' + asset.key);
  expect(items.get(asset.key)?.httpMetadata.contentType).toBe(svgType);
  const downloaded = await request(assetPath(asset.key));
  const stored = await downloaded.arrayBuffer();
  const digest = await sha(stored);
  expect(asset.key).toBe('maps/layout/full-vertical/' + digest + '.svg');
  expect(new TextDecoder().decode(stored)).not.toMatch(/<!--|<\?xml/);
  expect(downloaded.headers.get('cache-control')).toBe('no-store');
  expect(downloaded.headers.get('content-type')).toBe(svgType);
  items.get(asset.key)!.httpMetadata = { contentType: 'text/plain', cacheControl: 'no-cache' };
  for (const method of ['GET', 'HEAD']) {
    const publicAsset = await request(url, { method });
    expect(publicAsset.status).toBe(200);
    expect(publicAsset.headers.get('content-type')).toBe(svgType);
    expect(publicAsset.headers.get('content-security-policy')).toBe("default-src 'none'; img-src data:; style-src 'none'; script-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox");
    expect(publicAsset.headers.get('x-content-type-options')).toBe('nosniff');
    expect(publicAsset.headers.get('access-control-allow-origin')).toBe('*');
    expect(publicAsset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await publicAsset.arrayBuffer()).byteLength).toBe(method === 'GET' ? stored.byteLength : 0);
  }
  items.delete(asset.key);
  const restored = await request(assetPath(asset.key), { method: 'PUT', headers: { 'X-Content-SHA256': digest }, body: stored });
  expect(restored.status).toBe(200);
  expect(items.get(asset.key)).toMatchObject({ bytes: stored, httpMetadata: { contentType: svgType } });

  const legacyFull = await upload('RIFF0000WEBPfixture', 'compat.webp');
  const raster = (await legacyFull.json() as { asset: { key: string } }).asset;
  const layout = config.layouts.find(l => l.published && !l.deletedAt)!;
  layout.presentation = { full: { vertical: {
    svgKey: asset.key, rasterKey: raster.key, viewBox: '0 0 40 20', logicalWidth: 40, logicalHeight: 20, rasterWidth: 40, rasterHeight: 20,
  } } };
  const saved = await request('/api/admin/v4/maps', {
    method: 'PUT', body: JSON.stringify({ config, baseVersion: config.version }),
  });
  expect(saved.status).toBe(200);
  const manifest = await (await request('/api/admin/v4/export')).json() as { assets: { key: string; url: string }[] };
  expect(manifest.assets).toContainEqual({ key: asset.key, url });
  const publicConfig = await (await request('/maps-v6.json')).json() as any;
  expect(publicConfig.layouts.find((l: { id: number }) => l.id === layout.id)?.presentation.full.vertical)
    .toMatchObject({ svgUrl: url, rasterUrl: 'https://raster.test/' + raster.key });
});

it('拒绝超限、非规范和哈希不匹配的资源，保留 WebP 错误契约', async () => {
  const { items, request, upload, assetPath } = harness();
  const count = items.size;
  for (const [payload, name, status, error] of [
    ['plain text', 'photo.txt', 400, 'unsupported_media_type'],
    ['plain text', 'photo.webp', 400, 'invalid_webp'],
    ['<svg viewBox="0 0 40 20"><script/></svg>', 'map.svg', 400, 'unsafe_svg'],
    [new Uint8Array(MAX_SVG_BYTES + 1), 'map.svg', 413, 'svg_too_large'],
  ] as const) {
    const result = await upload(payload, name);
    expect(result.status).toBe(status);
    expect(await result.json()).toMatchObject({ error });
  }
  const body = new TextEncoder().encode(source).buffer;
  const digest = await sha(body);
  const path = assetPath('maps/layout/route/' + digest + '.svg');
  for (const [checksum, error] of [['incorrect', 'checksum_mismatch'], [digest, 'noncanonical_svg']]) {
    const result = await request(path, { method: 'PUT', headers: { 'X-Content-SHA256': checksum }, body });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error });
  }
  const tooLarge = await request(path, { method: 'PUT', body: new Uint8Array(MAX_SVG_BYTES + 1) });
  expect(tooLarge.status).toBe(413);
  expect(await tooLarge.json()).toMatchObject({ error: 'svg_too_large' });
  expect(items.size).toBe(count);
  const valid = await upload(source);
  const { url } = await valid.json() as { url: string };
  const canonical = await (await request(url)).arrayBuffer();
  const wrongKey = await request(path, { method: 'PUT', body: canonical, headers: { 'X-Content-SHA256': await sha(canonical) } });
  expect(wrongKey.status).toBe(400);
  expect(await wrongKey.json()).toMatchObject({ error: 'asset_key_checksum_mismatch' });
});
