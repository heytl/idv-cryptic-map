import { computed, ref } from "vue";
import type { RouteLocationNormalized, Router } from "vue-router";
import { ensureMapsV2, gameMaps, mapsV2Loaded } from "./data/maps-v2";
import { findOfficialLayout } from "./data/official-layout";
import { prefetchLayout } from "./prefetchLayout";

export type RouteLike = Pick<RouteLocationNormalized, "name" | "params" | "path">;

let activeRetries = 0;
let navigationEpoch = 0;
let guardStartedEpoch = 0;
let supersededSticky = false;
const currentEpoch = ref(0);
const supersededEpoch = ref(0);
const hookedRouters = new WeakSet<Router>();
const hookedWindows = new WeakSet<object>();
export const mapsRouteRetrying = ref(false);
export const navigationSuperseded = computed(
  () =>
    supersededEpoch.value !== 0 &&
    (supersededSticky
      ? currentEpoch.value >= supersededEpoch.value
      : currentEpoch.value === supersededEpoch.value),
);

function bumpNavigationEpoch(): void {
  navigationEpoch += 1;
  currentEpoch.value = navigationEpoch;
}

function markSuperseded(sticky: boolean): void {
  supersededEpoch.value = navigationEpoch;
  supersededSticky = sticky;
}

export function clearSupersededNavigation(): void {
  supersededEpoch.value = 0;
  supersededSticky = false;
}

function installEpochHook(router: Router): void {
  if (!hookedRouters.has(router)) {
    hookedRouters.add(router);
    const origPush = router.push.bind(router);
    const origReplace = router.replace.bind(router);
    router.push = ((...args: Parameters<Router["push"]>) => {
      bumpNavigationEpoch();
      return origPush(...args);
    }) as Router["push"];
    router.replace = ((...args: Parameters<Router["replace"]>) => {
      bumpNavigationEpoch();
      return origReplace(...args);
    }) as Router["replace"];
    router.afterEach((_to, _from, failure) => {
      if (!failure) clearSupersededNavigation();
    });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !hookedWindows.has(window)) {
    hookedWindows.add(window);
    window.addEventListener("popstate", bumpNavigationEpoch);
  }
}

/** Attaches the V2 navigation guard and synchronous navigation epoch hooks onto a router instance. */
export function installV2Router(router: Router): void {
  installEpochHook(router);
  router.beforeEach(normalizeV2Route);
}

/** Normalizes V2 map routes once configuration has loaded; keeps the requested path when loading fails and aborts silently if superseded. */
export async function normalizeV2Route(to: RouteLike) {
  if (guardStartedEpoch === navigationEpoch) {
    bumpNavigationEpoch();
  }
  guardStartedEpoch = navigationEpoch;
  currentEpoch.value = navigationEpoch;
  const myEpoch = navigationEpoch;
  if (!["home", "strategy-short"].includes(String(to.name)))
    return true;
  const alreadyLoaded = mapsV2Loaded.value || gameMaps.length > 0;
  if (!(await ensureMapsV2()))
    return true;
  if (!alreadyLoaded) await Promise.resolve();
  if (navigationEpoch !== myEpoch) {
    markSuperseded(false);
    return false;
  }
  if (to.name === "strategy-short") {
    const match = findOfficialLayout(to.params.officialSeason, to.params.officialDifficulty, to.params.officialNumber);
    if (match.status === "ok") prefetchLayout(match.layout);
  }
  return true;
}

/** 就地重试；新导航接管后不再为旧详情发送访问统计。 */
export async function retryMapsRoute(router: Router): Promise<void> {
  installEpochHook(router);
  const startEpoch = navigationEpoch;
  const alreadyLoaded = mapsV2Loaded.value || gameMaps.length > 0;
  activeRetries += 1;
  mapsRouteRetrying.value = true;
  try {
    if (!(await ensureMapsV2())) return;
    if (!alreadyLoaded) await Promise.resolve();
    if (navigationEpoch !== startEpoch) markSuperseded(true);
  } finally {
    activeRetries -= 1;
    if (activeRetries === 0) mapsRouteRetrying.value = false;
  }
}
