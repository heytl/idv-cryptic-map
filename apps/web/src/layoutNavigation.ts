import type { Router } from "vue-router";
import type { EntranceType, PublicLayout } from "@idv-map/shared/dynamic";
import { findMapV2, isEntranceType } from "./data/maps-v2";
import { findOfficialLayout, officialLayoutPath } from "./data/official-layout";
import { rememberCatalog } from "./catalogPreferences";
import { clearedDetail } from "./history";
import { prefetchLayout } from "./prefetchLayout";

// Router 更新 currentRoute 后，读取当前历史项的状态。目录和内部详情共用地址。
export function currentLayout(router: Router): PublicLayout | undefined {
  const route = router.currentRoute.value;
  if (route.name === "strategy-short") {
    const match = findOfficialLayout(route.params.officialSeason, route.params.officialDifficulty, route.params.officialNumber);
    return match.status === "ok" ? match.layout : undefined;
  }
  const id = router.options.history.state.idvLayout;
  return route.name === "home" && typeof id === "number" ? findMapV2(id) : undefined;
}

export function initialEntrance(router: Router, layout: PublicLayout | undefined): EntranceType | undefined {
  const type = router.options.history.state.idvEntrance;
  return (isEntranceType(type) && layout?.entrances.some(entrance => entrance.type === type))
    ? type : layout?.entrances[0]?.type;
}

export function openLayout(router: Router, layout: PublicLayout, entrance?: EntranceType): void {
  prefetchLayout(layout);
  const shortPath = import.meta.env.VITE_MINITOOL ? null : officialLayoutPath(layout);
  void router.push({ path: shortPath ?? "/", force: true, state: {
    idvLayout: shortPath ? null : layout.id, idvEntrance: entrance ?? null, idvCatalogBack: true,
  } });
}

export function returnToCatalog(router: Router, layout?: PublicLayout): void {
  const route = router.currentRoute.value;
  const detail = route.name === "strategy-short" || (route.name === "home" && currentLayout(router));
  if (detail && router.options.history.state.idvCatalogBack) {
    router.back();
    return;
  }
  if (layout) {
    const entrance = initialEntrance(router, layout);
    if (entrance) rememberCatalog({ gameMapId: layout.gameMapId, mode: layout.mode, entrance });
  }
  void router.push({ path: "/", state: clearedDetail });
}
