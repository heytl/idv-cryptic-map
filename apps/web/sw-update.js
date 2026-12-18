// Activation bridge also upgrades old pages that have no update listener.
const APP_SHELL_CACHE = "app-shell-v2";
const RETIRED_SHELL_CACHES = ["app-shell-v1", "app-navigation-v1", "legacy-shell"];
const OFFLINE_SHELL = "/index.html";
const shellUrl = new URL(OFFLINE_SHELL, self.location.origin).href;
const upgradeExistingApp = !!self.registration.active;
// document-paths

function isHtml(response) {
  return response.ok && /text\/html/i.test(response.headers.get("Content-Type") || "");
}

function isAppNavigation(request) {
  if (request.method !== "GET" || request.mode !== "navigate") return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  const path = url.pathname;
  return path === "/" || path === OFFLINE_SHELL || retiredPath.test(path) ||
    appendixPath.test(path) || shortLayoutPath.test(path);
}

async function cachedShell() {
  return (await caches.open(APP_SHELL_CACHE).then(cache => cache.match(shellUrl))) ||
    matchCurrentPrecache();
}

async function matchCurrentPrecache() {
  const precache = await caches.open(`workbox-precache-v2-${self.registration.scope}`);
  const keys = await precache.keys(shellUrl, { ignoreSearch: true });
  return keys.length === 1 ? precache.match(keys[0]) : undefined;
}

// 在 Workbox 的预缓存路由前处理文档，在线保留宿主状态，网络失败才读离线壳。
self.addEventListener("fetch", event => {
  if (!isAppNavigation(event.request)) return;
  const response = fetch(event.request, { signal: AbortSignal.timeout(4000) });
  if (!retiredPath.test(new URL(event.request.url).pathname)) {
    event.waitUntil(response.then(async result => {
      if (!isHtml(result)) return;
      const copy = result.clone();
      await (await caches.open(APP_SHELL_CACHE)).put(shellUrl, copy);
    }).catch(() => {}));
  }
  event.respondWith(response.catch(async () => (await cachedShell()) ||
    new Response("离线应用壳不可用", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    })),
  );
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await Promise.all(RETIRED_SHELL_CACHES.map(name => caches.delete(name)));
    if (!upgradeExistingApp) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const home = new URL("/", self.location.origin).href;
      const options = { cache: "no-store", signal: controller.signal };
      let response = await fetch(home, options).catch(() => null);
      if (!response || !isHtml(response)) response = await fetch(shellUrl, options);
      if (!isHtml(response)) return;
      const shell = await caches.open(APP_SHELL_CACHE);
      await shell.put(shellUrl, response);
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        const url = new URL(client.url);
        if (url.origin !== self.location.origin) continue;
        // 旧缓存可能仍承载已作废的 pathname，根入口也可能带旧 hash。
        if (url.pathname !== "/" && url.pathname !== "/index.html" && !retiredPath.test(url.pathname)) continue;
        // Do not await navigation here: it can wait for activation to finish.
        // Back-office paths are excluded so unsaved edits are never reloaded.
        void client.navigate(client.url).catch(() => {});
      }
    } catch { /* A failed/offline update must not discard the offline shell. */ }
    finally { clearTimeout(timer); }
  })());
});

