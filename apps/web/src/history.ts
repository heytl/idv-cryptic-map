import type { Router } from "vue-router";
import { isAppNavigationPath, isRetiredPath } from "../../../deploy/static-assets.mjs";

export const clearedDetail = { idvLayout: null, idvEntrance: null, idvCatalogBack: false };

function isRetiredHash(path: string, hash: string): boolean {
  if ((path !== "/" && path !== "/index.html") || !hash.startsWith("#/")) return false;
  const target = hash.slice(1).split(/[?#]/, 1)[0]!;
  return target === "/" || isRetiredPath(target) || isAppNavigationPath(target);
}

/** 在 Router 读取地址前替换旧书签；宿主无法读取浏览器片段。 */
export function retireLegacyLocation(
  location: Pick<Location, "pathname" | "hash" | "href">,
  history: Pick<History, "state" | "replaceState">,
): void {
  const { pathname, hash, href } = location;
  if (isRetiredPath(pathname) || isRetiredHash(pathname, hash) ||
      (pathname === "/" && href.endsWith("/#"))) {
    history.replaceState({ ...history.state, ...clearedDetail, current: "/" }, "", "/");
  }
}

export function installLegacyLocationGuard(router: Router): void {
  const home = { name: "home", query: {}, hash: "", replace: true, force: true, state: clearedDetail };
  router.beforeEach(to => {
    if (!isRetiredPath(to.path) && !isRetiredHash(to.path, to.hash)) return;
    return home;
  });
}

export function retireLegacyHashChanges(router: Router, browser: Window): void {
  browser.addEventListener("hashchange", () => {
    if (!isRetiredHash(browser.location.pathname, browser.location.hash)) return;
    void router.replace({ name: "home", hash: "", replace: true, force: true, state: clearedDetail });
  });
}
