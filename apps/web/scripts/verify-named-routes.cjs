const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright-core");
const assertMapControls = require("./assert-map-controls.cjs");

if (process.argv.length !== 5) {
  throw Error("用法: node verify-named-routes.cjs <分层演示快照目录> <Web dist> <截图目录>");
}
const [fixture, dist, shots] = process.argv.slice(2).map(dir => path.resolve(dir));
fs.mkdirSync(shots, { recursive: true });
const config = JSON.parse(fs.readFileSync(path.join(fixture, "public-preview.json"), "utf8"));
const original = config.layouts.find(layout => layout.id === 920010);
assert.ok(original?.presentation.full.horizontal.routes.length >= 2);
const [a, originalB] = original.presentation.full.horizontal.routes;
const b = { ...originalB, name: "负二楼轨道 · 左直-两都有路口" };
const gameMap = config.gameMaps.find(map => map.id === original.gameMapId);
gameMap.season = "S1";
config.dictionaries.modes.find(mode => mode.id === original.mode).officialCode = "4";
const mockPath = layout => `/S1/4/${layout.officialNumber}`;
const views = layout => [...Object.values(layout.presentation.full), ...Object.values(layout.presentation.floors)];
const clone = (offset, name, transform = () => {}) => {
  const layout = structuredClone(original);
  Object.assign(layout, { id: original.id + offset, displayName: name, name, officialNumber: String(901 + offset) });
  layout.entrances.forEach(e => { e.id = e.id + "-" + offset; });
  for (const view of views(layout)) transform(view);
  return layout;
};
const longRouteName = b.name + " · 地下轨道交叉口".repeat(24);
const main = clone(0, "地图4", view => {
  const route = view.routes?.find(route => route.routeId === b.routeId);
  if (route) route.name = b.name;
});
const byId = clone(1, "按编号匹配", view => {
  const route = view.routes?.find(route => route.routeId === b.routeId);
  if (route) route.name = longRouteName;
});
const byName = clone(2, "按名称匹配", view => {
  const route = view.routes?.find(route => route.routeId === b.routeId);
  if (route) Object.assign(route, { routeId: "alias-b", name: `  ${b.name}  ` });
});
const single = clone(3, "单路线布局", view => {
  view.routes = view.routes?.filter(route => route.routeId === a.routeId);
});
const legacy = clone(4, "历史单槽布局", view => {
  const first = view.routes?.[0];
  if (first) Object.assign(view, { routeSvgUrl: first.routeSvgUrl, rasterUrl: first.rasterUrl });
  delete view.routes;
});
const pure = clone(5, "纯底图布局", view => { delete view.routes; });
config.layouts = [main, byId, byName, single, legacy, pure];
const mime = { ".js": "application/javascript", ".json": "application/json", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".html": "text/html", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png" };
const requests = [];
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname === "/telemetry/events" || pathname === "/_vercel/insights/script.js") {
    req.resume();
    res.writeHead(204);
    return res.end();
  }
  try {
    const file = pathname === "/" || config.layouts.some(layout => mockPath(layout) === pathname)
      ? path.join(dist, "index.html") : pathname.startsWith("/r2/maps/")
        ? path.join(fixture, "assets", pathname.slice(4)) : path.join(dist, pathname);
    const bytes = pathname === "/maps-v6.json" ? Buffer.from(JSON.stringify(config)) : fs.readFileSync(file);
    requests.push(pathname);
    res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

const key = "idv-route-preference";
const button = page => page.locator(".route-btn");
const menu = page => page.getByRole("group", { name: "选择路线" });
const overlay = page => page.locator(".current-floor-window .route-overlay");
const title = page => page.locator(".control-bar .map-route-subtitle");
const preference = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
const overlayUrl = (view, id) => view.routes.find(route => route.routeId === id).routeSvgUrl;

async function image(page, selector, expected) {
  await page.waitForFunction(({ selector, expected }) => {
    const el = document.querySelector(selector);
    return expected ? el?.complete && el.naturalWidth > 0 && new URL(el.src).pathname === expected : !el;
  }, { selector, expected });
}
const base = (page, url) => image(page, "#main-map-img", url);
const route = (page, url) => image(page, ".current-floor-window .route-overlay", url);
async function subtitle(page, text) {
  if (text === "") return title(page).waitFor({ state: "detached" });
  await title(page).filter({ hasText: text }).waitFor();
  assert.equal((await title(page).textContent()).trim(), text);
  assert.ok(!(await page.locator(".control-bar").textContent()).includes(original.entrances[0].typeLabel));
}
async function headerGeometry(page, truncated) {
  await page.evaluate(async () => { await document.fonts.ready; });
  const metrics = await page.locator(".control-bar").evaluate(bar => {
    const measure = selector => {
      const element = bar.querySelector(selector);
      if (!element) return null;
      const { left, right, top, width, height } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        left, right, top, width, height,
        centerY: top + height / 2,
        lineHeight: Number.parseFloat(style.lineHeight),
        overflow: element.scrollWidth > element.clientWidth,
        ellipsis: style.textOverflow === "ellipsis",
        nowrap: style.whiteSpace === "nowrap",
      };
    };
    return {
      height: bar.getBoundingClientRect().height,
      map: measure(".map-title"), route: measure(".map-route-subtitle"),
      back: measure(".btn-back"), reference: measure(".reference-trigger"),
    };
  });
  const { map, route, back, reference } = metrics;
  assert.ok(Math.abs(map.height - map.lineHeight) < 1);
  assert.ok(map.nowrap);
  assert.ok(back.right <= map.left && map.right <= reference.left);
  if (truncated === undefined) {
    assert.equal(route, null);
  } else {
    assert.ok(Math.abs(route.height - route.lineHeight) < 1);
    assert.ok(route.width > 0 && route.nowrap && route.ellipsis);
    assert.equal(route.overflow, truncated);
    assert.ok(Math.abs(map.centerY - route.centerY) < 1);
    assert.ok(map.right < route.left && route.right <= reference.left);
  }
  return metrics;
}
async function choose(page, id, touch = false) {
  const activate = locator => touch ? locator.tap() : locator.click();
  await activate(button(page));
  const option = id === null ? menu(page).getByRole("button", { name: "隐藏路线" })
    : menu(page).locator(`[data-route-id="${id}"]`);
  await activate(option);
  await menu(page).waitFor({ state: "detached" });
}
async function enter(page, layout) {
  await page.locator(".map-card-item").filter({ hasText: layout.displayName }).click();
  await page.waitForURL(new RegExp(`${mockPath(layout)}$`));
}
async function back(page) {
  await page.getByRole("button", { name: "返回手记目录" }).click();
  await page.locator(".map-card-item").first().waitFor();
}
function checkConsole(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADER_CHROME_HEADED });
  try {
    for (const [name, viewport, orientation] of [
      ["desktop", { width: 1440, height: 940 }, "horizontal"],
      ["mobile", { width: 390, height: 844 }, "vertical"],
    ]) {
      const context = await browser.newContext({ viewport, hasTouch: name === "mobile", serviceWorkers: "block" });
      await context.route("**/*", request => request.request().url().startsWith(origin + "/") ? request.continue() : request.abort());
      const page = await context.newPage();
      const errors = checkConsole(page);
      const view = main.presentation.full[orientation];
      await page.goto(origin + "/");
      await enter(page, main);
      await route(page, overlayUrl(view, a.routeId));
      assert.equal(await page.locator(".map-floating-controls select").count(), 0);
      const iconSize = name === "desktop" ? 18 : 16;
      const visibleControls = await assertMapControls(page, 40, iconSize, true);
      await page.screenshot({ path: path.join(shots, `${name}-closed.png`) });
      await button(page).click();
      assert.equal(await menu(page).getByRole("button", { name: a.name }).getAttribute("aria-pressed"), "true");
      const [panel, trigger] = await Promise.all([menu(page).boundingBox(), button(page).boundingBox()]);
      assert.ok(panel.x >= 0 && panel.width <= 185 && Math.abs(trigger.x - panel.x - panel.width - 6) < 1);
      await page.screenshot({ path: path.join(shots, `${name}-popover.png`) });
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "detached" });
      assert.equal(await page.locator(":focus").getAttribute("aria-label"), "切换路线");
      await button(page).click();
      await page.locator(".map-viewport").click({ position: { x: 12, y: 250 } });
      await menu(page).waitFor({ state: "detached" });
      await choose(page, b.routeId, name === "mobile");
      await route(page, overlayUrl(view, b.routeId));
      await subtitle(page, b.name);
      const normalHeader = await headerGeometry(page, false);
      await page.screenshot({ path: path.join(shots, `${name}-selected.png`) });
      await page.reload();
      await route(page, overlayUrl(view, b.routeId));
      await subtitle(page, b.name);
      await button(page).click();
      await page.locator('[data-floor="b2"]').click();
      await menu(page).waitFor({ state: "detached" });
      await base(page, main.presentation.floors.b2.svgUrl);
      assert.equal(await overlay(page).count(), 0);
      await subtitle(page, b.name);
      await page.locator('[data-floor="b1"]').click();
      await route(page, overlayUrl(main.presentation.floors.b1, b.routeId));
      await page.locator('[data-floor="full"]').click();
      await route(page, overlayUrl(view, b.routeId));
      const rotated = orientation === "horizontal" ? "vertical" : "horizontal";
      await page.setViewportSize({ width: viewport.height, height: viewport.width });
      await route(page, overlayUrl(main.presentation.full[rotated], b.routeId));
      await page.setViewportSize(viewport);
      await route(page, overlayUrl(view, b.routeId));
      const saved = { routeId: b.routeId, routeName: b.name };
      let longHeader, noRouteHeader;
      for (const [layout, routeName] of [[byId, longRouteName], [byName, b.name], [single, a.name], [pure, ""], [main, b.name]]) {
        await back(page);
        await enter(page, layout);
        await subtitle(page, routeName);
        assert.deepEqual(await preference(page), saved);
        if (layout === byId) {
          await route(page, overlayUrl(view, b.routeId));
          longHeader = await headerGeometry(page, true);
          await page.screenshot({ path: path.join(shots, `${name}-long.png`) });
        }
        if (layout === pure) {
          assert.equal(await button(page).count(), 0);
          noRouteHeader = await headerGeometry(page);
        }
      }
      await choose(page, null);
      await subtitle(page, "已隐藏路线");
      await route(page, null);
      const hiddenHeader = await headerGeometry(page, false);
      for (const header of [longHeader, noRouteHeader, hiddenHeader]) {
        assert.equal(header.height, normalHeader.height);
        assert.deepEqual(header.back, normalHeader.back);
        assert.deepEqual(header.reference, normalHeader.reference);
      }
      await page.mouse.move(0, 0);
      const hiddenControls = await assertMapControls(page, 40, iconSize, false);
      await page.screenshot({ path: path.join(shots, `${name}-hidden.png`) });
      fs.writeFileSync(path.join(shots, `${name}-header.json`), JSON.stringify({ viewport, normalHeader, longHeader, noRouteHeader, hiddenHeader }, null, 2));
      fs.writeFileSync(path.join(shots, `${name}-controls.json`), JSON.stringify({ viewport, visibleControls, hiddenControls }, null, 2));
      await page.reload();
      await subtitle(page, "已隐藏路线");
      await button(page).waitFor();
      assert.equal(await button(page).getAttribute("class").then(classes => classes.includes("active")), false);
      await back(page);
      await enter(page, pure);
      await subtitle(page, "");
      await headerGeometry(page);
      await back(page);
      await enter(page, single);
      await subtitle(page, "已隐藏路线");
      await button(page).click();
      await subtitle(page, a.name);
      await menu(page).waitFor({ state: "detached" });
      await route(page, overlayUrl(view, a.routeId));
      await back(page);
      await enter(page, legacy);
      await route(page, overlayUrl(view, a.routeId));
      await button(page).click();
      await subtitle(page, "已隐藏路线");
      await route(page, null);
      await base(page, view.svgUrl);
      await button(page).click();
      await subtitle(page, "默认路线");
      await route(page, overlayUrl(view, a.routeId));

      const fail = await context.newPage();
      const fallbackErrors = checkConsole(fail);
      await fail.addInitScript(url => {
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function () {
          return new URL(this.src, location.href).pathname === url ? Promise.reject(Error("模拟 SVG 解码失败")) : decode.call(this);
        };
      }, view.svgUrl);
      await fail.goto(origin + mockPath(main));
      await base(fail, view.routes[0].rasterUrl);
      await choose(fail, b.routeId);
      await subtitle(fail, b.name);
      await base(fail, view.routes[1].rasterUrl);
      await route(fail, null);
      assert.deepEqual([...errors, ...fallbackErrors], []);
      await context.close();
      console.log(`${name}: 单路线、多路线、标题、跨布局匹配与回退、刷新、楼层、旋转、WebP 回退通过`);
    }
    const offline = await browser.newContext({ viewport: { width: 1440, height: 940 } });
    const page = await offline.newPage();
    await page.goto(origin + "/");
    await page.getByText("下载地图离线包").click();
    await page.getByText(/已可离线使用/).waitFor({ timeout: 60_000 });
    const cached = await page.evaluate(async () => (await (await caches.open("map-images-r2")).keys()).map(x => new URL(x.url).pathname));
    assert.ok(cached.includes(b.routeSvgUrl));
    requests.length = 0;
    await page.getByText(/已可离线使用/).click();
    await page.getByText(/已可离线使用/).waitFor({ timeout: 60_000 });
    assert.equal(requests.filter(url => url.startsWith("/r2/maps/")).length, 0);
    await enter(page, main);
    await choose(page, b.routeId);
    await route(page, b.routeSvgUrl);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await offline.setOffline(true);
    await page.close();
    const reopened = await offline.newPage();
    await reopened.goto(origin + mockPath(main));
    await route(reopened, b.routeSvgUrl);
    await offline.close();
    for (const view of views(main)) view.routes = view.routes?.filter(route => route.routeId !== b.routeId);
    config.dataVersion++;
    const context = await browser.newContext({ serviceWorkers: "block" });
    const withdrawn = await context.newPage();
    await withdrawn.addInitScript(({ key, b }) => localStorage.setItem(key, JSON.stringify({ routeId: b.routeId, routeName: b.name })), { key, b });
    await withdrawn.goto(origin + mockPath(main));
    await subtitle(withdrawn, a.name);
    await route(withdrawn, a.routeSvgUrl);
    assert.deepEqual(await preference(withdrawn), { routeId: b.routeId, routeName: b.name });
    await context.close();
    console.log("离线关页重开保留路线、复查零媒体请求、撤下回退保留全局偏好通过");
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
