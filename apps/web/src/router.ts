import { watch } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { routes } from "./routes";
import { findEntranceV2, mapsV2Loaded } from "./data/maps-v2";
import { clearSupersededNavigation, installV2Router, mapsRouteRetrying, navigationSuperseded } from "./v2Navigation";
import { createVisitTracker } from "./telemetry";
import { installLegacyLocationGuard, retireLegacyHashChanges, retireLegacyLocation } from "./history";
import { currentLayout, initialEntrance } from "./layoutNavigation";

if (typeof window !== "undefined") retireLegacyLocation(window.location, window.history);

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0, left: 0 };
  },
});

installLegacyLocationGuard(router);
if (typeof window !== "undefined") retireLegacyHashChanges(router, window);
installV2Router(router);

const tracker = createVisitTracker(
  (event) => {
    if (import.meta.env.VITE_MAP_API_BASE_URL) return; // 镜像不发送统计。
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
  const layout = currentLayout(router);
  const type = initialEntrance(router, layout);
  const entrance = layout && type ? findEntranceV2(layout, type) : undefined;
  tracker.navigate(
    layout && entrance ? { gameMapId: layout.gameMapId, layoutId: layout.id, entranceId: entrance.id } : null,
    document.visibilityState === "visible",
    navigator.onLine,
  );
}
router.afterEach((_to, _from, failure) => {
  if (failure) return;
  clearSupersededNavigation();
  trackVisit();
});
document.addEventListener("visibilitychange", trackVisit);
watch([mapsV2Loaded, mapsRouteRetrying], ([loaded, retrying]) => {
  if (loaded && !retrying) trackVisit();
}, { flush: "sync" });
