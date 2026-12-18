import { expect, it, vi } from 'vitest';
import { CloudflareContent, CONFIG_V4_KEY } from './cloudflare';
import worker from './index';
import snapshot from '../apps/web/src/data/maps-v3.snapshot.json';
import type { Env } from './types';
it('reads legacy content without writes, archives the raw baseline and reads both backup prefixes', async () => {
  const raw = JSON.stringify(snapshot), kv = new Map([['config:v3:current', raw]]), objects = new Map<string, string>();
  objects.set('backups-v3/snapshot-v1.json', raw);
  const put = vi.fn(async (key: string, value: string) => {
    kv.set(key, value);
  });
  const env = {
    CONFIG: {
      get: async (key: string, kind?: string) => {
        const s = kv.get(key);
        return s && kind === 'json' ? JSON.parse(s) : s ?? null;
      }, put
    }, MEDIA: {
      head: async (key: string) => objects.has(key) ? {} : null,
      put: async (key: string, value: string) => {
        objects.set(key, value);
      },
      get: async (key: string) => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)!) } : null,
      list: async ({ prefix }: {
        prefix: string;
      }) => ({ objects: [...objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key, uploaded: new Date('2026-11-05') })), truncated: false }),
    }
  } as unknown as Env;
  const repo = new CloudflareContent(env), c = await repo.read();
  expect(c.schemaVersion).toBe(4);
  expect(put).not.toHaveBeenCalled();
  expect(kv.has(CONFIG_V4_KEY)).toBe(false);
  await repo.backup(c);
  await repo.save({ ...c, version: c.version + 1 }, c.version);
  expect(objects.get('backups-v4/v3-baseline.json')).toBe(raw);
  expect(kv.get('config:v3:current')).toBe(raw);
  expect((await repo.backups()).map(b => b.key)).toEqual(expect.arrayContaining(['backups-v3/snapshot-v1.json', 'backups-v4/v3-baseline.json']));
  expect((await repo.readBackup('backups-v3/snapshot-v1.json'))?.schemaVersion).toBe(4);
  await expect(repo.readBackup('backups-v4/../private.json')).rejects.toMatchObject({ status: 400 });
  const response = await worker.fetch(new Request('https://test.example/api/admin/v3/maps', { method: 'PUT' }), { ...env, DEV_DISABLE_AUTH: '1' });
  expect(response.status).toBe(409);
  expect((await response.json() as any).error).toBe('admin_upgrade_required');
});

it('原生 KV 接口允许旧内容编辑，同版本并发可能双成功，因此禁止分层配置写入', async () => {
  const { fixtureV4 } = await import('../packages/shared/test/fixtures');
  const { layerFixture } = await import('../deploy/layered-fixture.mjs');
  const config = fixtureV4();
  let raw = JSON.stringify(config);
  let unlock!: () => void;
  const bothSaving = new Promise<void>(resolve => { unlock = resolve; });
  let puts = 0;
  const env = {
    DEV_DISABLE_AUTH: '1',
    CONFIG: {
      get: async (_key: string, kind?: string) => kind === 'json' ? JSON.parse(raw) : raw,
      put: async (_key: string, value: string) => {
        if (++puts === 2) unlock();
        await bothSaving;
        raw = value;
      },
    },
    MEDIA: { head: async () => ({}), put: vi.fn() },
  } as unknown as Env;
  const call = (path: string, candidate?: typeof config) => worker.fetch(new Request('https://kv.test/api/admin/v4/' + path, candidate ? {
    method: 'PUT', body: JSON.stringify({ config: candidate, baseVersion: candidate.version }),
  } : {}), env);
  expect(await (await call('capabilities')).json()).toEqual({ layeredSourceWrites: false });
  const layered = structuredClone(config);
  await layerFixture(layered.layouts[0], 'a'.repeat(64), 'b'.repeat(64));
  const rejected = await call('maps', layered);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({ error: 'layered_write_unavailable' });
  expect(puts).toBe(0);
  expect(env.MEDIA!.put).not.toHaveBeenCalled();
  const edits = ['编辑一', '编辑二'].map(note => {
    const candidate = structuredClone(config);
    candidate.layouts[0]!.remarks = note;
    return call('maps', candidate);
  });
  expect((await Promise.all(edits)).map(r => r.status)).toEqual([200, 200]);
  expect(JSON.parse(raw).version).toBe(config.version + 1);
  expect(puts).toBe(2);
});

it('分层保存仅校验变动布局与新对象，发布、备注和无关修改的读写次数可区分', async () => {
  const { assetKeysV4 } = await import('../packages/shared/src/index');
  const { fixtureV4 } = await import('../packages/shared/test/fixtures');
  const { layerFixture } = await import('../deploy/layered-fixture.mjs');
  const bytes = new TextEncoder().encode('fixture').buffer;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  const initial = fixtureV4();
  const next = structuredClone(initial);
  await layerFixture(next.layouts[0], digest, digest);
  let stored = JSON.stringify(initial);
  const configReads = vi.fn(async (_key: string, kind?: string) => kind === 'json' ? JSON.parse(stored) : stored);
  const switchVersion = vi.fn(async (value: string, expected: number) => {
    if (JSON.parse(stored).version !== expected) return false;
    stored = value;
    return true;
  });
  const get = vi.fn(async () => ({ arrayBuffer: async () => bytes }));
  const exists = vi.fn(async (key: string) => !key.startsWith('backups-'));
  const put = vi.fn();
  const env = { DEV_DISABLE_AUTH: '1', CONFIG: { get: configReads, compareAndSetCurrent: switchVersion },
    MEDIA: { get, exists, put } } as unknown as Env;
  const hash = vi.spyOn(crypto.subtle, 'digest');
  const save = async (candidate: typeof initial, mediaReads: number, hashes: number) => {
    vi.clearAllMocks();
    const result = await worker.fetch(new Request('https://test.example/api/admin/v4/maps', {
      method: 'PUT', body: JSON.stringify({ config: candidate, baseVersion: candidate.version }),
    }), env);
    expect(result.status).toBe(200);
    expect(hash).toHaveBeenCalledTimes(hashes);
    expect(get).toHaveBeenCalledTimes(mediaReads);
    expect(exists).toHaveBeenCalledTimes(assetKeysV4(candidate).length - mediaReads + 1);
    expect(configReads).toHaveBeenCalledTimes(2);
    expect(switchVersion).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    return await result.json() as typeof initial;
  };
  try {
    let c = await save(next, 3, 5);
    c.layouts[0]!.remarks += ' 修改';
    c = await save(c, 0, 2);
    c.gameMaps[0]!.name += ' 修改';
    await save(c, 0, 0);
  } finally { hash.mockRestore(); }
});
