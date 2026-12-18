import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const root = process.cwd();
const run = resolve(root, '.tmp/minitool-local-verify');
const baseline = JSON.parse(await readFile(resolve(run, 'baseline-build.json')));
if (baseline.source.kind !== 'git-snapshot') throw Error('Expected a frozen baseline build');
const source = resolve(run, baseline.snapshotSha, 'site');
const destination = resolve(root, '.tmp/minitool-local-verify/candidate');
await mkdir(resolve(destination, 'media'), { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const endpoint = 'https://snapshot.invalid/maps-v6.json';
const config = JSON.parse(await readFile(resolve(source, 'maps-v6.json')));
const index = new Map();
async function add(bytes, role, extension) {
  const hash = sha(bytes), path = `media/${hash}.${extension}`;
  const url = `/maps/${role}/${hash}.${extension}`;
  await writeFile(resolve(destination, path), bytes);
  index.set(new URL(url, endpoint).href, { source: new URL(url, endpoint).href, path, sha256: hash, bytes: bytes.length });
  return url;
}
function svg(content) { return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">${content}</svg>`); }
const sharp = createRequire(resolve(root, 'apps/web/package.json'))('sharp');
const base = '<rect width="100" height="100" fill="#ddd"/><path d="M10 10H90V90H10Z" fill="none" stroke="#555"/>';
const paths = ['<path d="M10 20L80 80" fill="none" stroke="red" stroke-width="4"/>', '<path d="M10 80L80 20" fill="none" stroke="blue" stroke-width="4"/>'];
const layout = config.layouts[0];
async function view(role) {
  const routes = [];
  for (let i = 0; i < paths.length; i++) {
    routes.push({ routeId: `route-${i + 1}`, name: `测试路线${i + 1}`,
      routeSvgUrl: await add(svg(paths[i]), 'layout/route', 'svg'),
      rasterUrl: await add(await sharp(svg(base + paths[i])).webp({ lossless: true }).toBuffer(), role, 'webp') });
  }
  return { svgUrl: await add(svg(base), role, 'svg'), rasterUrl: await add(await sharp(svg(base)).webp({ lossless: true }).toBuffer(), role, 'webp'),
    viewBox: '0 0 100 100', logicalWidth: 100, logicalHeight: 100, rasterWidth: 100, rasterHeight: 100, routes };
}
layout.presentation = { full: { horizontal: await view('layout/full'), vertical: await view('layout/full-vertical') }, floors: { b1: await view('layout/floor') } };
layout.entrances[0].vector = { svgUrl: await add(svg(base), 'entrance', 'svg'), viewBox: '0 0 100 100', logicalWidth: 100, logicalHeight: 100 };
// 已撤回素材留在抓取目录与索引中，但不出现在公开配置。
const withdrawn = await add(svg('<path d="M1 1L2 2"/>'), 'layout/route', 'svg');
async function collect(value) {
  for (const [key, field] of Object.entries(value)) {
    if ((key === 'url' || key.endsWith('Url')) && typeof field === 'string') {
      const sourceUrl = new URL(field, endpoint).href;
      if (index.has(sourceUrl)) continue;
      const path = field.slice(1), bytes = await readFile(resolve(source, path));
      await copyFile(resolve(source, path), resolve(destination, path));
      index.set(sourceUrl, { source: sourceUrl, path, sha256: sha(bytes), bytes: bytes.length });
    } else if (field && typeof field === 'object') await collect(field);
  }
}
await collect(config);
const configBytes = Buffer.from(JSON.stringify(config, null, 2));
await writeFile(resolve(destination, 'source.json'), configBytes);
await writeFile(resolve(destination, 'capture.json'), JSON.stringify({ sourceUrl: endpoint, capturedAt: new Date().toISOString(), configSha256: sha(configBytes), mediaIndex: [...index.values()] }, null, 2));
console.log(JSON.stringify({ layout: layout.id, withdrawn, capture: destination, sourceConfigSha256: sha(configBytes) }));
