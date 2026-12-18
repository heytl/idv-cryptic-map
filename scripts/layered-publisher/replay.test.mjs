import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync, backup } from 'node:sqlite';
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname, relative, join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { apply, loopback } from './apply.mjs';
import { checkIdentity, guard } from './prepare.mjs';
import { json, model, sha, chromium } from './runtime.mjs';

const run = promisify(execFile);
const cwd = resolve(import.meta.dirname, '../..');
const local = p => resolve(cwd, p);
test('仅可连接指定回环副本', () => {
  for (const url of ['https://example.invalid','http://127.0.0.1','http://127.0.0.1:80','http://localhost:8000'])
    assert.throws(() => loopback(url, 'local'));
  assert.throws(() => loopback('http://127.0.0.1:1234','local')('//example.invalid'));
});

test('官方身份和目标字典变更须重新核准', () => {
  const target = { id:100, gameMapId:'map' };
  const config = { layouts:[{id:2,remarks:'107016',deletedAt:'2026-01-01'}], gameMaps:[{id:'map'}],
    difficulties:[{id:'hard'}], entranceTypes:[] };
  assert.throws(() => checkIdentity(config,target,107016),/另一布局/);
  config.layouts = [{id:2,layeredSource:{origin:{layoutId:'107016'}}}];
  assert.throws(() => checkIdentity(config,target,107016),/另一布局/);
  config.layouts = [{id:100,remarks:'107016'}];
  checkIdentity(config,target,107016);
  const original = guard(config,target);
  config.layouts.push({id:3,name:'并发编辑'});
  assert.equal(guard(config,target),original);
  config.difficulties[0].archived = true;
  assert.notEqual(guard(config,target),original);
});

test('官方导出、内容副本、故障重试及四种公开投影', { skip: !process.env.IDV_PATCH_BEFORE }, async () => {
  const root = local('.tmp/svg-layer-build/publisher');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'replay-'));
  const evidence = local('.tmp/public-release-dec10/trial2');
  const baseline = local('.tmp/base-release-1210-final');
  const preview = join(evidence, 'map-tools/map-preview');
  const data = join(evidence, 'idv-map-svg-pipeline/work/dwrg-analysis/手记分析');
  const old = await json(join(evidence, 'rehearsal.json'));
  const binding = old.actions.find(a => a.id === 107016);
  assert.equal(binding.siteId, 100);
  assert.equal(binding.matchedByArchivedFullHash, true);
  const require = createRequire(join(cwd,'package.json'));
  const build = createRequire(require.resolve('wrangler/package.json'))('esbuild').build;
  await build({ entryPoints:[local('workers/index.ts')], bundle:true, format:'esm', platform:'browser',
    outfile:join(dir,'dist/worker.mjs') });
  await cp(local('workers/migrations'),join(dir,'workers/migrations'),{ recursive:true });
  for (const name of ['auth.mjs','login.html','static-assets.mjs']) await cp(local('deploy/'+name),join(dir,'deploy',name));
  // 在本地运行副本中显式绑定动态回环端口；服务处理器、存储、认证和 CAS 仍使用真实实现。
  const server = await readFile(local('deploy/server.mjs'),'utf8');
  const listen = server.indexOf('server.listen(');
  assert(listen > 0);
  await writeFile(join(dir,'deploy/server.mjs'), server.slice(0,listen) +
    "server.listen(0,'127.0.0.1',()=>console.log(server.address().port));\n");
  await cp(join(baseline,'runtime/apps/web/dist'),join(dir,'apps/web/dist'),{ recursive:true, dereference:true });
  const results = {};
  for (const kind of ['update', 'test-new']) {
    const folder = join(dir,kind);
    await mkdir(folder);
    const sourceDb = new DatabaseSync(join(baseline,'replay-J8w5hc/app.sqlite'), { readOnly:true });
    const file = join(folder,'app.sqlite');
    try { await backup(sourceDb,file); } finally { sourceDb.close(); }
    const db = new DatabaseSync(file);
    const sql = "SELECT value FROM kv WHERE key='config:v4:current'";
    const fixture = JSON.parse(db.prepare(sql).get().value);
    assert.equal(fixture.version,14);
    const target = fixture.layouts.find(l => l.id === binding.siteId);
    assert.equal(target.remarks, String(binding.id));
    if (kind === 'test-new') {
      fixture.layouts = fixture.layouts.filter(l => l.id !== target.id);
      const keep = new Set(model.assetKeysV4(fixture));
      for (const { key } of db.prepare('SELECT key FROM objects').all()) {
        if (!keep.has(key)) db.prepare('DELETE FROM objects WHERE key=?').run(key);
      }
      db.prepare("UPDATE kv SET value=? WHERE key='config:v4:current'").run(JSON.stringify(fixture));
    }

    db.exec('CREATE TEMP TABLE visits_before AS SELECT * FROM visits');
    db.exec('CREATE TEMP TABLE original_media AS SELECT key,bytes FROM objects');
    const rowCount = db.prepare('SELECT count(*) AS n FROM visits_before').get().n;
    const secret = randomUUID();
    const proc = spawn(process.execPath,['deploy/server.mjs'],{cwd:dir, env:{...process.env,ADMIN_KEY:secret,DATA_DIR:folder},
      stdio:['ignore','pipe','inherit']});
    try {
      const port = Number((await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(() => {throw Error('副本启动失败');})]))[0].toString().trim());
      const url = 'http://127.0.0.1:' + port;
      const request = loopback(url,secret);
      const get = async path => { const res = await request(path); assert.equal(res.status,200); return res.json(); };
      await run(process.execPath,[local('scripts/content-transfer.mjs'),'export',url,join(folder,'base')], {
        env:{...process.env,ADMIN_KEY:secret,CF_ACCESS_CLIENT_ID:'',CF_ACCESS_CLIENT_SECRET:'',CF_ACCESS_JWT:''} });
      const pin = async file => ({ file:relative(folder,file),sha256:sha(await readFile(file)) });
      const mapManifest = join(preview,'manifest.json');
      const upstream = (await json(mapManifest)).find(row => row.id === binding.id);
      const floors = [];
      for (const sourceId of [-1,-2,-3]) {
        const raw = await readFile(join(preview,upstream.output_dir,'svg','floor_'+sourceId+'.svg'));
        floors.push({floorId:'b'+(-sourceId),sourceId,sha256:sha(raw)});
      }
      const review = { namespace:'local-replay-'+kind, kind, sourceId:binding.id, revision:'2026-12-09',
        ...(kind === 'update' ? { officialDifficulty:'4' } : {}),
        before:await pin(resolve(process.env.IDV_PATCH_BEFORE)), after:await pin(join(data,'地图布局明细.json')),
        exportData:await pin(join(data,'可视化地图/real-map-data.json')), mapManifest:await pin(mapManifest),
        backup:await pin(join(folder,'base/manifest.json')), floors,
        target:{id:kind === 'update' ? target.id : 920009,gameMapId:target.gameMapId,mode:target.mode,name:'本地三层首发',sort:180},
        directions:{horizontal:'auto',vertical:kind === 'update' ? 'manual':'auto'} };
      const reviewFile = join(folder,'review.json');
      await writeFile(reviewFile,JSON.stringify(review,null,2));
      const pre = await get('/api/admin/v4/maps');
      const objectCount = () => db.prepare('SELECT COUNT(*) AS n FROM objects').get().n;
      const preCount = objectCount();
      const buildCandidate = async () => JSON.parse((await run(process.execPath,
        [local('scripts/layered-publisher/prepare.mjs'),reviewFile,join(folder,'candidate')])).stdout);
      const candidate = await buildCandidate();
      assert.equal((await buildCandidate()).id,candidate.id,'相同输入应重复生成同一候选');
      assert.deepEqual(await get('/api/admin/v4/maps'),pre);
      assert.equal(objectCount(),preCount);
      const plan = await json(join(candidate.folder,'candidate.json'));
      if (kind === 'update') {
        assert.equal(plan.layout.officialNumber,'16');
        assert.equal(plan.layout.officialLayoutId,'107016');
        assert(!Object.hasOwn(plan.layout,'official'));
      }
      assert.deepEqual(plan.diff,old.source);
      const applyWith = handler => apply(handler,candidate.folder,candidate.id,review.namespace);
      const restricted = async (path,opts) => {
        assert(!opts?.method, '无写入能力时禁止变更内容');
        if (path.endsWith('/capabilities')) return Response.json({layeredSourceWrites:false});
        throw Error('意外读取');
      };
      await assert.rejects(applyWith(restricted),/原子写能力/);
      const edited = structuredClone(pre);
      edited.version++;
      if (kind === 'update') edited.layouts.find(l => l.id === target.id).remarks = '人工修订';
      else edited.layouts.push({...target,id:review.target.id});
      await assert.rejects(applyWith((path,opts) => {
        assert(!opts?.method);
        return path.endsWith('/maps') ? Response.json(edited) : request(path,opts);
      }),/核准基线|其他编辑/);
      await assert.rejects(applyWith((path,opts) => {
        assert(!opts?.method);
        return path.includes('/assets?') ? new Response('broken') : request(path,opts);
      }),/对象字节冲突/);
      const projected = async () => Promise.all(['/maps-v4.json','/maps-v5.json','/maps-v6.json','/maps-v6.json?catalog=layouts'].map(get));
      const oldPublic = await projected();
      let interruption;
      let conflict = false;
      if (kind === 'test-new') {
        await assert.rejects(applyWith(async (path,opts) => {
          const res = await request(path,opts);
          if (opts?.method === 'PUT' && path.includes('/assets?')) {
            assert.equal(res.status,200);
            interruption = { key:new URLSearchParams(path.split('?')[1]).get('key'), bytes:opts.body.length };
            throw Error('模拟媒体中断');
          }
          return res;
        }),/模拟媒体中断/);
        assert.deepEqual(await projected(),oldPublic);
      }
      let lostVersion;
      const startedWriting = performance.now();
      const persistedKeys = [];
      let persistedBytes = 0;
      let observedConflicts = 0;
      const attempt = applyWith(async (path,opts) => {
        if (!conflict && opts?.method === 'PUT' && path.endsWith('/maps')) {
          conflict = true;
          const other = await get(path);
          other.layouts.find(l => l.id === 102).remarks += ' 并发校验';
          assert.equal((await request(path,{method:'PUT',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({config:other,baseVersion:other.version})})).status,200);
        }
        const res = await request(path,opts);
        if (opts?.method === 'PUT' && path.includes('/assets?') && res.ok) {
          persistedKeys.push(new URLSearchParams(path.split('?')[1]).get('key'));
          persistedBytes += opts.body.length;
        }
        if (res.status === 409) observedConflicts++;
        if (kind === 'test-new' && path.endsWith('/maps') && opts?.method === 'PUT' && res.ok) {
          lostVersion = (await res.json()).version;
          throw Error('模拟确认响应丢失');
        }
        return res;
      });
      let committed;
      if (kind === 'update') committed = await attempt;
      else {
        await assert.rejects(attempt,/模拟确认响应丢失/);
        const recovery = await applyWith(request);
        assert.equal(recovery.commitCount,0);
        assert.equal(recovery.version,lostVersion);
        committed = { writes:persistedKeys, bytes:persistedBytes, conflicts:observedConflicts,
          commitCount:1, version:lostVersion, writeMs:performance.now()-startedWriting, recovery };
      }
      assert.equal(committed.conflicts,1);
      assert.equal(committed.commitCount,1);
      if (interruption) assert(!committed.writes.includes(interruption.key));
      assert.equal((await applyWith(request)).commitCount,0);
      const current = await get('/api/admin/v4/maps');
      assert.equal(current.version,pre.version+2);
      const saved = current.layouts.find(l => l.id === review.target.id);
      assert.deepEqual(saved,plan.layout);
      const retained = current.layouts.find(l => l.id === 102);
      assert.deepEqual(retained,{...pre.layouts.find(l => l.id === 102),remarks:'107018 并发校验'});
      if (kind === 'update') {
        assert.deepEqual(saved.presentation.full.vertical,target.presentation.full.vertical);
        for (const k of ['id','mode','name','displayName','legacyNames','modeLocked','entrances'])
          assert.deepEqual(saved[k],target[k]);
      }
      const projections = await projected();
      if (kind === 'test-new') for (let i=0;i<3;i++) assert.deepEqual(projections[i].layouts,oldPublic[i].layouts);
      const published = projections[3].layouts.find(l => l.id === saved.id);
      assert(published && !Object.hasOwn(published,'layeredSource'));
      const first = {};
      const browser = await chromium.launch({channel:'chrome'});
      try {
        for (const floor of ['full','b1','b2','b3']) {
          const ctx = await browser.newContext({ serviceWorkers:'block', viewport:{width:1200,height:750} });
          await ctx.route(/^https?:/,route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
          const page = await ctx.newPage();
          const link = kind === 'update' ? '/maps/'+saved.gameMapId+'/'+saved.mode+'/'+saved.entrances[0].type+'/layout/'+saved.id
            : '/layouts/'+saved.gameMapId+'/'+saved.mode+'/'+saved.id;
          const view = floor === 'full' ? published.presentation.full.horizontal : published.presentation.floors[floor];
          const t = performance.now();
          await page.goto(url+'/#'+link+(floor==='full'?'':'/'+floor), {waitUntil:'domcontentloaded'});
          await page.waitForFunction(() => {const img=document.querySelector('#main-map-img'); return img?.complete && img.naturalWidth>0;});
          const decoded = await page.locator('#main-map-img').evaluate(async img => {
            await img.decode();
            const bytes = await (await fetch(img.currentSrc)).arrayBuffer();
            return {digest:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join(''),
              width:img.naturalWidth,height:img.naturalHeight};
          });
          assert([view.svgUrl,view.rasterUrl].some(u => u.includes(decoded.digest)), '首见媒体与本修订楼层不符');
          first[floor] = { ms:performance.now()-t,...decoded };
          await ctx.close();
        }
      } finally { await browser.close(); }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM (SELECT * FROM visits_before EXCEPT SELECT * FROM visits)').get().n,0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM (SELECT * FROM original_media EXCEPT SELECT key,bytes FROM objects)').get().n,0);
      results[kind] = { candidate:relative(root,candidate.folder), id:candidate.id, sourceDiff:plan.diff,
        phases:candidate.elapsed, prepareMs:candidate.totalMs, contentBytes:candidate.contentBytes, interruption,
        commit:committed, firstDecode:first, conservedStats:rowCount, publisherProcessPeakRssKiB:candidate.publisherPeakRssKiB,
        fixtureProcessPeakRssKiB:process.resourceUsage().maxRSS,
        chromeVersion:plan.tooling.chrome };
      await writeFile(join(dir,'measurements.json'),JSON.stringify(results,null,2));
    } finally { if (proc.exitCode === null && proc.signalCode === null) { const done = once(proc,'exit'); proc.kill(); await done; } db.close(); }
  }
  console.log('本地证据 '+relative(cwd,dir));
});
