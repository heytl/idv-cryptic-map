import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile, realpath } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(resolve(root, 'package.json'));
const { build } = createRequire(require.resolve('wrangler/package.json'))('esbuild');
export const { chromium } = createRequire(resolve(root, 'apps/web/package.json'))('playwright-core');
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const json = async path => JSON.parse(await readFile(path, 'utf8'));
export async function readInside(root, name) {
  const base = await realpath(root);
  const file = await realpath(resolve(base, name));
  const rel = relative(base, file);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('文件超出来源目录');
  return readFile(file);
}
export async function immutable(file, bytes) {
  await mkdir(dirname(file), { recursive: true });
  try { await writeFile(file, bytes, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(sha(await readFile(file)), sha(bytes), '已有文件摘要冲突');
  }
}
async function bundle(entry, format) {
  const result = await build({ absWorkingDir: root, entryPoints: [entry], bundle: true,
    format, ...(format === 'iife' ? { globalName: 'svgTools' } : {}), write: false });
  return result.outputFiles[0].text;
}
export const model = await import('data:text/javascript;base64,' +
  Buffer.from(await bundle('packages/shared/src/map-v4.ts', 'esm')).toString('base64'));

export async function withEncoder(fn) {
  const script = await bundle('apps/admin/src/svgTools.ts', 'iife');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ offline: true });
    await page.addScriptTag({ content: script });
    const encode = async text => {
      const data = await page.evaluate(async svg => {
        const inspection = svgTools.inspectSvgText(svg);
        if (inspection.role !== 'base_map' || inspection.hasRouteAnnotations || !inspection.hasMapTerrain)
          throw Error('首发仅允许审核后的纯底图');
        const { blob, width, height } = await svgTools.rasterizeVectorView(svg);
        const url = await new Promise((ok, fail) => {
          const reader = new FileReader();
          reader.onload = () => ok(reader.result);
          reader.onerror = () => fail(reader.error);
          reader.readAsDataURL(blob);
        });
        return { url, width, height };
      }, text);
      return { width: data.width, height: data.height, bytes: Buffer.from(data.url.split(',')[1], 'base64') };
    };
    return await fn(encode, { chrome: browser.version(), encoderCodeSha256: sha(script) });
  } finally { await browser.close(); }
}
