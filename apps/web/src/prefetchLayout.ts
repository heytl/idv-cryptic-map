import {
  DEFAULT_FLOOR,
  availableFloors,
  resolveFloorSource,
  resolveViewportOrientation,
  type FloorType,
  type PublicLayout,
  type RouteChoice,
  type ViewportOrientation,
} from "@idv-map/shared/dynamic";
import { prefetchMapImage } from "./composables/useMapImages";
import { preferredFloorRouteId } from "./routePreference";
import { strategyView } from "./strategyView";

export function prefetchLayout(layout: PublicLayout | undefined): void {
  if (!layout || typeof window === "undefined") return;
  void strategyView();
  const floors = availableFloors(layout);
  const targetFloor = floors.includes(DEFAULT_FLOOR) ? DEFAULT_FLOOR : floors[0];
  if (!targetFloor) return;
  const orientation = resolveViewportOrientation(
    window.innerWidth,
    window.visualViewport?.height ?? window.innerHeight,
  );
  const routeId = preferredFloorRouteId(layout, floors);
  const source = resolveFloorSource(layout, targetFloor, { orientation, routeId });
  if (!source?.url) return;
  prefetchMapImage(source.url, "high");
  if (routeId !== null && source.overlayUrl) {
    prefetchMapImage(source.overlayUrl, "high");
  }
}

export function prefetchLayoutRoutes(
  layout: PublicLayout | undefined,
  floor: FloorType,
  orientation: ViewportOrientation,
  choices: readonly RouteChoice[],
  activeRouteId?: string,
): void {
  if (!layout || typeof window === "undefined") return;
  for (const choice of choices) {
    if (choice.routeId === activeRouteId) continue;
    const source = resolveFloorSource(layout, floor, { orientation, routeId: choice.routeId });
    if (source?.overlayUrl) prefetchMapImage(source.overlayUrl, "low");
  }
}
