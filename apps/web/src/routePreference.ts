import { availableRoutes, type PublicLayout, type RouteChoice } from "@idv-map/shared/dynamic";
import { computed, shallowRef } from "vue";

const KEY = "idv-route-preference";
export const HIDDEN_ROUTE_LABEL = "已隐藏路线";
type RoutePreference = { routeId: string; routeName: string } | { hidden: true };
const sessionPreference = shallowRef<RoutePreference>();

export function layoutRouteChoices(layout: Pick<PublicLayout, "presentation">, floors: readonly string[]): RouteChoice[] {
  const choices = [
    ...availableRoutes(layout, "full", "horizontal"),
    ...availableRoutes(layout, "full", "vertical"),
    ...floors.filter(floor => floor !== "full").flatMap(floor => availableRoutes(layout, floor)),
  ];
  const unique = new Map(choices.map(choice => [choice.routeId, choice]));
  const named = [...unique.values()].filter(choice => choice.routeId !== "legacy");
  const legacy = unique.get("legacy");
  return named.length ? named : legacy ? [legacy] : [];
}

function readPreference(): RoutePreference | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved?.hidden === true) return { hidden: true };
    if (typeof saved?.routeId === "string" && saved.routeId.trim() &&
        typeof saved.routeName === "string" && saved.routeName.trim()) {
      return { routeId: saved.routeId, routeName: saved.routeName.trim() };
    }
  } catch { /* 存储不可用或内容损坏时使用默认路线。 */ }
}

function resolveSelected(routes: readonly RouteChoice[], preferred: RoutePreference | undefined): RouteChoice | undefined {
  if (preferred && "routeId" in preferred) {
    return routes.find(route => route.routeId === preferred.routeId)
      ?? routes.find(route => route.name.trim() === preferred.routeName)
      ?? routes[0];
  }
  return routes[0];
}

export function preferredFloorRouteId(layout: Pick<PublicLayout, "presentation">, floors: readonly string[]): string | null {
  const preferred = sessionPreference.value ?? readPreference();
  if (preferred && "hidden" in preferred) return null;
  const routes = layoutRouteChoices(layout, floors);
  return resolveSelected(routes, preferred)?.routeId ?? null;
}

export function useRoutePreference(choices: () => readonly RouteChoice[]) {
  const saved = computed(() => sessionPreference.value ?? readPreference());
  const showRoute = computed(() => !(saved.value && "hidden" in saved.value));
  const selected = computed(() => resolveSelected(choices(), saved.value));
  const isHidden = computed(() => choices().length > 0 && !showRoute.value);
  const subtitle = computed(() => {
    if (!choices().length) return "";
    return showRoute.value ? selected.value?.name ?? "" : HIDDEN_ROUTE_LABEL;
  });

  function selectRoute(id: string | null) {
    const choice = choices().find(route => route.routeId === id);
    if (id !== null && !choice) return;
    const preference: RoutePreference = choice ? { routeId: choice.routeId, routeName: choice.name.trim() } : { hidden: true };
    sessionPreference.value = preference;
    try { localStorage.setItem(KEY, JSON.stringify(preference)); } catch { /* 继续使用会话偏好。 */ }
  }

  return { showRoute, selected, subtitle, isHidden, selectRoute };
}
