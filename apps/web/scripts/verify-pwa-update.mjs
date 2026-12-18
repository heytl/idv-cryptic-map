// Old cache-first fixture + new production build on one localhost origin.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve, extname, relative } from "node:path";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { isAppNavigationPath, isRetiredPath, retiredDocumentResponse, seasonDocumentPath } from "../../../deploy/static-assets.mjs";
const root = resolve(import.meta.dirname, "../../..");
const newDir = resolve(root, process.env.WEB_DIST_DIR ?? "apps/web/dist");
const routeFixture = process.env.WEB_VERIFY_OFFICIAL_FIXTURE
  ? await readFile(process.env.WEB_VERIFY_OFFICIAL_FIXTURE)
  : null;
const shortPath = "/S1/4/16";
// Minimal fixture of the old production policy: cached HTML + registration
// script, delayed registration, and no page-side update listener.
const legacyWorker = `self.skipWaiting();self.addEventListener('install',e=>e.waitUntil(caches.open('legacy-shell').then(c=>c.addAll(['/','/registerSW.js']))));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(['/','/registerSW.js'].includes(new URL(e.request.url).pathname))e.respondWith(caches.open('legacy-shell').then(async c=>(await c.match(e.request))||fetch(e.request)));});`;
let version = "old";
let slowImage = false;
let rejectActivationHome = false;
let delayShortDocument = false;
const types = { ".js": "application/javascript", ".html": "text/html", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon" };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/slow-image") return; // Intentionally prevent window.load.
    if (path === shortPath && delayShortDocument) return;
    if (routeFixture && seasonDocumentPath.test(path) && path !== shortPath) {
      res.writeHead(404, { "Content-Type": "text/html" }); res.end(); return;
    }
    if (rejectActivationHome && path === "/" && req.headers["sec-fetch-mode"] === "cors" && req.headers["cache-control"] === "no-cache") {
      rejectActivationHome = false;
      res.writeHead(503, { "Cache-Control": "no-store" }); res.end(); return;
    }
    if (version === "old" && (["/", "/sw.js", "/registerSW.js"].includes(path) || isRetiredPath(path))) {
      const html = path === "/" || isRetiredPath(path);
      res.writeHead(200,{"Content-Type":html?"text/html":"application/javascript","Cache-Control":"no-cache"});
      res.end(html?'<html data-release="old"><body>Legacy shell<script src="/registerSW.js"></script></body></html>':path==="/sw.js"?legacyWorker:"window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js'));");return;
    }
    if (path === "/admin/") {
      res.setHeader("Content-Type", "text/html");res.end('<input id="draft" value=""><p>admin</p>');return;
    }
    if (routeFixture && path === "/maps-v6.json") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
      res.end(routeFixture);
      return;
    }
    if (/^\/(maps-v[456]\.json|r2\/|telemetry\/)/.test(path)) {
      const r = await fetch(`${process.env.WEB_VERIFY_UPSTREAM ?? "http://127.0.0.1:8787"}${req.url}`, { method: req.method, ...(req.method === "POST" ? { body: "{}", headers: {"Content-Type":"application/json"} } : {}) });
      res.writeHead(r.status, Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;
    }
    const retired = retiredDocumentResponse(path, req.method, req.headers.accept || "");
    if (retired) { res.writeHead(retired.status, Object.fromEntries(retired.headers)); res.end(); return; }
    const shell = path === "/" || isAppNavigationPath(path) ? "/index.html" : path;
    const file = resolve(newDir, `.${shell}`);
    if (relative(newDir, file).startsWith("..")) {res.writeHead(404);res.end();return;}
    await stat(file);
    let bytes = await readFile(file);
    if (shell === "/index.html") {
      bytes = Buffer.from(bytes.toString().replace('<html lang="zh-CN">', `<html lang="zh-CN" data-release="${version}">`).replace('</body>', `${slowImage ? '<img src="/slow-image">' : ''}</body>`));
    }
    res.writeHead(200, {"Content-Type":types[extname(file)] || "application/octet-stream", "Cache-Control":"no-cache"});res.end(bytes);
  } catch {res.writeHead(404);res.end();}
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({channel:"chrome",headless:true});
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base, {waitUntil:"domcontentloaded"});
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  assert.equal(await page.getAttribute("html", "data-release"), "old");
  // Preserve a real V4 configuration and media before activating the V6 app.
  await page.evaluate(async () => {
    const response = await fetch('/maps-v4.json');
    const config = await response.clone().json();
    await (await caches.open('maps-config-v4')).put('/maps-v4.json', response);
    await (await caches.open('app-navigation-v1')).put('/index.html', new Response('retired shell'));
    localStorage.setItem(`idv_map_offline_v4_${config.gameMaps[0]?.id ?? 'fixture'}_${config.dataVersion}`, 'true');
    await (await caches.open('map-images-r2')).put('/r2/maps/full/keep.webp', new Response('keep'));
  });
  const admin = await context.newPage();await admin.goto(base+"/admin/");await admin.fill("#draft", "unsaved");
  const oldPath = await context.newPage();
  const oldHash = await context.newPage();
  await oldPath.goto(base + "/layouts/lady-of-doom/hard/920010/b1?discard=1#old");
  await oldHash.goto(base + "/?discard=1#/maps/lady-of-doom/hard/side/layout/100/floor1");
  assert.equal(await oldPath.getAttribute("html", "data-release"), "old");
  assert.equal(await oldHash.getAttribute("html", "data-release"), "old");
  version = "new";
  rejectActivationHome = true;
  await page.reload({waitUntil:"domcontentloaded"});
  await page.waitForFunction(() => document.documentElement.dataset.release === "new", undefined, {timeout:30000});
  await page.waitForFunction(async () => {
    const response = await (await caches.open('maps-config-v6')).match('/maps-v6.json?catalog=layouts');
    return response && (await response.json()).schemaVersion === 6;
  });
  await page.getByRole('button', { name: '下载地图离线包', exact: true }).waitFor();
  for (const retiredPage of [oldPath, oldHash]) {
    await retiredPage.waitForURL(base + "/");
    await retiredPage.locator(".condition-summary").waitFor();
    assert.equal(await retiredPage.locator("#strategy-v2-view").count(), 0);
  }
  assert.equal(rejectActivationHome, false, "The transient failure must reach the activation request");
  await oldHash.evaluate(() => { location.hash = "#/maps/lady-of-doom/hard/side/layout/100/floor1"; });
  await oldHash.waitForURL(base + "/");
  await page.waitForFunction(async () => !(await caches.has("legacy-shell")) && !(await caches.has("app-navigation-v1")));
  assert.equal(await page.evaluate(async () => (await (await caches.open('map-images-r2')).match('/r2/maps/full/keep.webp'))?.text()), 'keep');
  assert.equal(await admin.inputValue("#draft"), "unsaved");
  version = "next";
  await page.reload({waitUntil:"domcontentloaded"});
  assert.equal(await page.getAttribute("html", "data-release"), "next");
  if (routeFixture) {
    for (const invalid of ["/S0/4/107016", "/S1/4/016"]) {
      assert.equal((await context.request.get(base + invalid, { headers: { Accept: "text/html" } })).status(), 404);
    }
    assert.equal((await page.goto(base + shortPath)).status(), 200);
    await page.locator(".floor-switch .switch-btn.active").waitFor();
    const floor = page.locator(".floor-switch .switch-btn").nth(1);
    await floor.click();
    await floor.and(page.locator(".active")).waitFor();
    assert.equal(page.url(), base + shortPath);
    await page.goto(base);
    await page.evaluate(() => localStorage.setItem("idv-catalog-conditions", JSON.stringify({
      gameMapId: "phosphorescence-disease", mode: "nightmare", entrance: "basement-entry",
    })));
    await page.reload();
    await page.locator(".map-card-item").filter({ has: page.getByText("地图16", { exact: true }) }).click();
    await page.waitForURL(base + shortPath);
    delayShortDocument = true;
    await page.reload({ waitUntil: "domcontentloaded", timeout: 9000 });
    await page.locator(".floor-switch").waitFor();
    assert.equal(page.url(), base + shortPath);
    delayShortDocument = false;
    await page.evaluate(() => caches.delete("app-shell-v2"));
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".floor-switch").waitFor();
    assert.equal(page.url(), base + shortPath);
    await context.setOffline(false);
    await page.goto(base);
    console.log("PASS: S1 direct and from catalog, unchanged floor URL, legacy short and leading-zero 404, stalled and offline navigation");
  }
  // A successful activation seeded the offline HTML without deleting maps.
  await page.evaluate(async () => {
    const cache = await caches.open("map-images-r2");await cache.put("/r2/maps/full/keep.webp",new Response("keep"));
  });
  await context.setOffline(true);
  await page.reload({waitUntil:"domcontentloaded"});
  assert.equal(await page.getAttribute("html","data-release"),"next");
  assert.equal(await page.evaluate(async()=> (await(await caches.open("map-images-r2")).match("/r2/maps/full/keep.webp"))?.text()),"keep");
  await context.close();
  // First installation checks updates before slow resources finish loading.
  slowImage = true;
  const fresh = await browser.newContext();const freshPage = await fresh.newPage();
  await freshPage.goto(base,{waitUntil:"domcontentloaded"});
  await freshPage.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, {timeout:15000});
  assert.notEqual(await freshPage.evaluate(()=>document.readyState),"complete");
  await fresh.close();
  console.log("PASS: legacy and V4-to-V6 upgrade, offline marker reset, retained media, online HTML refresh, admin drafts, offline shell/maps, registration before slow images finish");
} finally {await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
