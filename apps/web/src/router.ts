import { watch } from "vue";
import { createRouter, createWebHashHistory } from "vue-router";
import { routes } from "./routes";
import {
  findEntranceV2,
  findMapV2,
  gameMaps,
  isEntranceType,
  isGameMode,
  mapsV2Loaded,
} from "./data/maps-v2";
import {
  clearSupersededNavigation,
  installV2Router,
  mapsRouteRetrying,
  navigationSuperseded,
} from "./v2Navigation";
import { rememberCatalog } from "./catalogPreferences";
import { createVisitTracker } from "./telemetry";
import { enabledEntranceTypes } from "@idv-map/shared/dynamic";

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior(_to, _from, savedPosition) {
    if (savedPosition) {
      return savedPosition;
    }
    return { top: 0, left: 0 };
  },
});

installV2Router(router);

const tracker = createVisitTracker(
  (event) => {
    if (import.meta.env.VITE_MAP_API_BASE_URL) return; // Mirrors are outside the initial scope.
    void fetch("/telemetry/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
      keepalive: true,
    }).catch(() => undefined);
  },
  () => crypto.randomUUID(),
);
function trackVisit() {
  if (mapsRouteRetrying.value || navigationSuperseded.value) return;
  const route = router.currentRoute.value;
  if (route.name !== "map-v2") {
    tracker.navigate(null, document.visibilityState === "visible", navigator.onLine);
    return;
  }
  const gameMapId = String(route.params.gameMapId);
  const gameMap = gameMaps.find((m) => m.id === gameMapId);
  const mode = route.params.mode;
  const entranceType = route.params.entrance;
  const layout =
    gameMap &&
    isGameMode(mode) &&
    isEntranceType(entranceType) &&
    enabledEntranceTypes(gameMap, mode).includes(entranceType)
      ? findMapV2(Number(route.params.layoutId), mode, gameMapId)
      : undefined;
  const entrance =
    layout && isEntranceType(entranceType)
      ? findEntranceV2(layout, entranceType)
      : undefined;
  tracker.navigate(
    layout && entrance
      ? {
          gameMapId: layout.gameMapId,
          layoutId: layout.id,
          entranceId: entrance.id,
        }
      : null,
    document.visibilityState === "visible",
    navigator.onLine,
  );
}
router.afterEach((to, _from, failure) => {
  if (!failure) {
    clearSupersededNavigation();
    if (to.name === "catalog-v2") rememberCatalog(String(to.params.gameMapId), String(to.params.mode), String(to.params.entrance));
    trackVisit();
  }
});
document.addEventListener("visibilitychange", trackVisit);
watch(
  [mapsV2Loaded, mapsRouteRetrying],
  ([loaded, retrying]) => {
    if (loaded && !retrying && !navigationSuperseded.value) trackVisit();
  },
  { flush: "sync" },
);
