import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { imageQuality, prepareImage } from './media-profile.mjs';
import { assertSafeSvg, capturedMediaPath, collectPublicMediaRefs, prepareMinitoolConfig } from './vector-media.mjs';
const sharp = createRequire(new URL('../../apps/web/package.json', import.meta.url))('sharp');
const sourcePath = bytes => `media/${createHash('sha256').update(bytes).digest('hex')}.webp`;

test('a prepared capture cannot substitute a different route or format', () => {
  const digest = 'a'.repeat(64);
  const url = 'https://snapshot.invalid/maps/layout/route/' + digest + '.svg';
  for (const path of ['media/' + 'b'.repeat(64) + '.svg', 'media/' + digest + '.webp']) {
    assert.throws(() => capturedMediaPath(url, new Map([[url, path]]), url), /does not match source URL/);
  }
});

test('original mode preserves bytes and validates content-addressed source', async () => {
  const bytes = await sharp({create:{width:32,height:24,channels:3,background:'#ad7721'}}).webp({lossless:true}).toBuffer();
  const result = await prepareImage(bytes,sourcePath(bytes),null,null);
  assert.deepEqual(result.bytes,bytes);
  assert.equal(result.record.path,sourcePath(bytes));
  await assert.rejects(prepareImage(bytes,'media/invalid.webp',null,null),/hash mismatch/);
});

test('quality profile retains geometry and records both source and derived hashes', async () => {
  let seed=12345;const pixels=Buffer.alloc(128*96*3);
  for(let i=0;i<pixels.length;i++){seed=(Math.imul(seed,1664525)+1013904223)|0;pixels[i]=seed>>>24;}
  const original=await sharp(pixels,{raw:{width:128,height:96,channels:3}}).webp({lossless:true}).toBuffer();
  const result=await prepareImage(original,sourcePath(original),85,sharp);
  const metadata=await sharp(result.bytes).metadata();
  assert.deepEqual([metadata.width,metadata.height,metadata.hasAlpha],[128,96,false]);
  assert(result.bytes.length<original.length);
  assert.equal(result.record.sourcePath,sourcePath(original));
  assert.equal(result.record.path,sourcePath(result.bytes));
  assert.equal(result.record.reencoded,true);
});

test('profile never enlarges an image or removes transparency', async () => {
  const original=await sharp({create:{width:24,height:20,channels:4,background:{r:210,g:120,b:35,alpha:.4}}}).webp({lossless:true}).toBuffer();
  const result=await prepareImage(original,sourcePath(original),95,sharp);
  assert(result.bytes.length<=original.length);
  assert.equal((await sharp(result.bytes).metadata()).hasAlpha,true);
});

test('quality option rejects invalid values instead of silently reducing quality', () => {
  assert.equal(imageQuality(undefined),null);assert.equal(imageQuality('85'),85);
  for(const value of ['0','101','85.5','auto','-1'])assert.throws(()=>imageQuality(value),/integer/);
});

test('preserves SVG bytes in a mixed quality profile without invoking the raster encoder for SVG', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/></svg>');
  const path = sourcePath(svg).replace(/\.webp$/, '.svg');
  const webp = await sharp({create:{width:12,height:24,channels:3,background:'#ad7721'}}).webp().toBuffer();
  const [vector, raster] = await Promise.all([
    prepareImage(svg, path, 80, () => assert.fail('SVG must bypass sharp')),
    prepareImage(webp, sourcePath(webp), 80, sharp),
  ]);
  assert.equal(vector.bytes, svg);
  assert.equal(vector.record.reencoded, false);
  assert.equal(vector.record.path, path);
  assert.match(raster.record.path, /^media\/[a-f0-9]{64}\.webp$/);
  await assert.rejects(prepareImage(svg, 'media/' + 'a'.repeat(64) + '.svg', null, null), /hash mismatch/);
});

test('preserves legacy and multiple route media without mutating the original', () => {
  const view = name => ({ svgUrl: name + '.svg', routeSvgUrl: name + '-route.svg', rasterUrl: name + '.webp', rasterWidth: 12, rasterHeight: 24,
    routes: [{ routeId: 'one', routeSvgUrl: name + '-one.svg', rasterUrl: name + '-one.webp' }, { routeId: 'two', routeSvgUrl: name + '-two.svg', rasterUrl: name + '-two.webp' }] });
  const legacy = { floorImages: { full: { url: 'legacy.webp' } }, entrances: [{ imageUrl: 'legacy-entry.webp', thumbUrl: 'legacy-thumb.webp' }] };
  const config = { layouts: [legacy, {
    floorImages: { full: { url: 'unused.webp' }, floor1: { url: 'unused-floor1.webp' }, floor2: { url: 'floor2.webp' } },
    floorRegions: { sourceUrl: 'unused.webp', regions: { floor1: {}, floor3: {} } },
    presentation: { full: { horizontal: view('wide'), vertical: view('tall') }, floors: { floor1: view('floor1') } },
    entrances: [{ imageUrl: 'entry.webp', thumbUrl: 'thumb.webp', vector: { svgUrl: 'entry.svg' } }],
  }] };
  const before = structuredClone(config);
  const projected = prepareMinitoolConfig(config);
  const refs = collectPublicMediaRefs(projected).map(([item, key]) => item[key]);
  assert.deepEqual(config, before);
  assert.deepEqual(projected.layouts[0], legacy);
  assert.deepEqual(projected, before);
  assert.deepEqual(refs.sort(), [
    'legacy.webp', 'legacy-entry.webp', 'legacy-thumb.webp', 'floor2.webp', 'unused.webp', 'unused.webp', 'unused-floor1.webp', 'entry.svg', 'entry.webp', 'thumb.webp',
    'wide.svg', 'wide-route.svg', 'wide.webp', 'tall.svg', 'tall-route.svg', 'tall.webp', 'floor1.svg', 'floor1-route.svg', 'floor1.webp',
    ...['wide', 'tall', 'floor1'].flatMap(name => [name + '-one.svg', name + '-one.webp', name + '-two.svg', name + '-two.webp']),
  ].sort());
  assert.equal(projected.layouts[1].presentation.full.horizontal.rasterWidth, 12);
});

test('accepts the SVG namespace and local references, and rejects unsafe SVG media', () => {
  assert.doesNotThrow(() => assertSafeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><use href="#floor"/><path fill="url(#paint)"/></svg>')));
  for (const markup of [
    '<html/>', '<!DOCTYPE svg><svg/>', '<svg><!ENTITY x "x"></svg>', '<svg><script/></svg>',
    '<svg onload="x"/>', '<svg><foreignObject/></svg>', '<svg><use href="javascript:x"/></svg>',
    '<svg><image href="data:image/svg+xml,x"/></svg>', '<svg><image href="https://example.invalid/test.png"/></svg>',
    '<svg><image href="//example.invalid/test.png"/></svg>',
  ]) assert.throws(() => assertSafeSvg(Buffer.from(markup)));
  assert.throws(() => assertSafeSvg(Buffer.from([0xff, 0xfe])));
});
