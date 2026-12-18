import type { RouteRecordRaw } from "vue-router";
import CatalogV2View from "./views/CatalogV2View.vue";
import NotFoundView from "./views/NotFoundView.vue";
export { normalizeV2Route } from "./v2Navigation";

import { strategyView } from "./strategyView";
export { strategyView };

export const routes: RouteRecordRaw[] = [
  { path: "/", name: "home", component: CatalogV2View },
  { path: "/about", name: "about", component: () => import("./views/AboutView.vue") },
  { path: "/changelog", name: "changelog", component: () => import("./views/ChangelogView.vue") },
  { path: "/:officialSeason(S[0-9]+)/:officialDifficulty/:officialNumber", name: "strategy-short", component: strategyView, sensitive: true, strict: true },
  { path: "/:pathMatch(.*)*", name: "not-found", component: NotFoundView },
];
