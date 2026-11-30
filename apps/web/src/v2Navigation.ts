import { computed, ref } from "vue";
import type { RouteLocationNormalized, Router } from "vue-router";
import { availableModes, enabledEntranceTypes, defaultEntrance } from "@idv-map/shared/dynamic";
import { preferredCatalogPath } from "./catalogPreferences";
import {
  availableFloors,
  ensureMapsV2,
  findEntranceV2,
  findMapV2,
  gameMaps,
  isCatalogFilterV2,
  isEntranceType,
  isGameMode,
  mapsV2Loaded,
} from "./data/maps-v2";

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
    window.addEventListener("hashchange", bumpNavigationEpoch);
    window.addEventListener("popstate", bumpNavigationEpoch);
  }
}

/** Attaches the V2 navigation guard and synchronous navigation epoch hooks onto a router instance. */
export function installV2Router(router: Router): void {
  installEpochHook(router);
  router.beforeEach(normalizeV2Route);
}

function resolveV2RouteLoaded(to: RouteLike) {
  if (to.name === "game-maps") {
    const path = preferredCatalogPath(gameMaps);
    return path ? { path, replace: true } : true;
  }
  const gameMapId = String(to.params.gameMapId);
  const gameMap = gameMaps.find((m) => m.id === gameMapId);
  if (!gameMap)
    return { path: "/maps", replace: true };
  const modes = availableModes(gameMap);
  const mode = isGameMode(to.params.mode) && modes.includes(to.params.mode) ? to.params.mode : modes[0];
  if (!mode) return { path: "/maps", replace: true };
  const requested = to.params.entrance;
  const entrance =
    isEntranceType(requested) && enabledEntranceTypes(gameMap, mode).includes(requested)
      ? requested
      : defaultEntrance(gameMap, mode);
  if (!entrance) return { path: "/maps", replace: true };
  const base = `/maps/${gameMapId}/${mode}/${entrance}`;
  if (to.name === "catalog-v2") {
    const filter = to.params.filter;
    const path =
      base +
      (requested === entrance && to.params.mode === mode && filter && isCatalogFilterV2(entrance, filter, gameMap, mode) ? `/${filter}` : "");
    return to.path === path ? true : { path, replace: true };
  }
  const layout = findMapV2(Number(to.params.layoutId), mode, gameMapId);
  if (!layout || !findEntranceV2(layout, entrance))
    return { path: base, replace: true };
  const floor = String(to.params.floor || "full");
  const validFloor = availableFloors(layout).find((f) => f === floor) || "full";
  const path = `${base}/layout/${layout.id}${validFloor === "full" ? "" : `/${validFloor}`}`;
  return path === to.path ? true : { path, replace: true };
}

/** Normalizes V2 map routes once configuration has loaded; keeps the requested path when loading fails and aborts silently if superseded. */
export async function normalizeV2Route(to: RouteLike) {
  if (guardStartedEpoch === navigationEpoch) {
    bumpNavigationEpoch();
  }
  guardStartedEpoch = navigationEpoch;
  currentEpoch.value = navigationEpoch;
  const myEpoch = navigationEpoch;
  if (!["game-maps", "catalog-v2", "map-v2"].includes(String(to.name)))
    return true;
  const alreadyLoaded = mapsV2Loaded.value || gameMaps.length > 0;
  if (!(await ensureMapsV2()))
    return true;
  if (!alreadyLoaded) await Promise.resolve();
  if (navigationEpoch !== myEpoch) {
    markSuperseded(false);
    return false;
  }
  return resolveV2RouteLoaded(to);
}

/** Retries map loading in place and normalizes the current route once data arrives unless a newer navigation took over. */
export async function retryMapsRoute(router: Router, route: RouteLike): Promise<void> {
  installEpochHook(router);
  const startEpoch = navigationEpoch;
  const alreadyLoaded = mapsV2Loaded.value || gameMaps.length > 0;
  activeRetries += 1;
  mapsRouteRetrying.value = true;
  try {
    if (!(await ensureMapsV2())) return;
    if (!alreadyLoaded) await Promise.resolve();
    if (navigationEpoch !== startEpoch) {
      markSuperseded(true);
      return;
    }
    const target = resolveV2RouteLoaded(route);
    if (navigationEpoch !== startEpoch) {
      markSuperseded(true);
      return;
    }
    if (target && typeof target === "object" && "path" in target) {
      await router.replace(target.path);
    }
  } finally {
    activeRetries -= 1;
    if (activeRetries === 0) mapsRouteRetrying.value = false;
  }
}
