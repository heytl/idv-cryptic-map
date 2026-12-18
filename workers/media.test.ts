import { describe, expect, it, vi } from 'vitest';
import { handleR2, IMMUTABLE_MEDIA_CACHE, SVG_RESPONSE_HEADERS } from './media';
import type { Env } from './types';

const path = '/r2/maps/layout/route/' + '1'.repeat(64) + '.svg';
const etag = '"opaque,tag"';
const meta = { size: 5, httpEtag: etag, httpMetadata: { contentType: 'text/plain', cacheControl: 'no-store' } };

function harness() {
  const head = vi.fn(async () => meta as typeof meta | null);
  const get = vi.fn(async () => ({ ...meta, body: new Response('image').body! }));
  const env = { MEDIA: { head, get } } as unknown as Env;
  const request = (method: string, condition?: string, resource = path) => handleR2(
    new Request('https://map.test' + resource, { method, headers: condition ? { 'If-None-Match': condition } : {} }),
    env,
  );
  return { request, head, get };
}

describe('公开媒体条件读取', () => {
  it.each(['GET', 'HEAD'])('%s 命中强弱标签、列表或通配符，无需读正文', async method => {
    const { request, get } = harness();
    for (const condition of [etag, 'W/' + etag, '*', '"x", , W/' + etag + ',']) {
      const response = await request(method, condition);
      expect(response.status).toBe(304);
      expect(response.body).toBeNull();
      expect(Object.fromEntries(response.headers)).toMatchObject({
        etag, 'cache-control': IMMUTABLE_MEDIA_CACHE, 'access-control-allow-origin': '*',
        'content-security-policy': SVG_RESPONSE_HEADERS['Content-Security-Policy'],
        'x-content-type-options': 'nosniff',
      });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('忽略无效或未匹配条件，HEAD 与 GET 使用同一表示', async () => {
    const { request, head, get } = harness();
    expect(await (await request('GET')).text()).toBe('image');
    expect(head).not.toHaveBeenCalled();
    for (const condition of ['"other"', '"OPAQUE,tag"', '*, ' + etag, etag + ', bad', 'W/ ' + etag]) {
      const response = await request('HEAD', condition);
      expect(response.status).toBe(200);
      expect(response.body).toBeNull();
      expect(response.headers.get('etag')).toBe(etag);
      expect(response.headers.get('content-length')).toBe('5');
    }
    expect(get).toHaveBeenCalledTimes(1);
    const response = await request('GET', '"stale"');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('image');
  });

  it('缺失与非公开资源不匹配通配符', async () => {
    const { request, head, get } = harness();
    for (const method of ['HEAD', 'GET']) {
      expect((await request(method, '*', '/r2/backups-v4/snapshot-v1.json')).status).toBe(404);
      expect((await request(method, '*', '/r2/%zz')).status).toBe(404);
    }
    expect(head).not.toHaveBeenCalled();
    head.mockResolvedValue(null);
    const missing = await request('HEAD', '*');
    expect(missing.status).toBe(404);
    expect(missing.body).toBeNull();
    expect((await request('POST', '*')).status).toBe(405);
    expect(get).not.toHaveBeenCalled();
  });

  it('两次存储读之间替换对象时检查最终实体标签', async () => {
    const { request, head, get } = harness();
    head.mockResolvedValue({ ...meta, httpEtag: '"old"' });
    const response = await request('GET', etag);
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
