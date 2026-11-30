import type {
  RouteLocationGeneric,
  RouteRecordRaw,
} from "vue-router";
import { DEFAULT_GAME_MAP_ID } from "@idv-map/shared/dynamic";
import CatalogV2View from "./views/CatalogV2View.vue";
import StrategyV2View from "./views/StrategyV2View.vue";
import GameMapsView from "./views/GameMapsView.vue";
export { normalizeV2Route } from "./v2Navigation";

const oldCatalog = (to: RouteLocationGeneric) =>
  `/maps/${DEFAULT_GAME_MAP_ID}/${to.params.mode}/${to.params.entrance}${to.params.filter ? `/${to.params.filter}` : ""}`;
const oldLayout = (to: RouteLocationGeneric) =>
  `/maps/${DEFAULT_GAME_MAP_ID}/${to.params.mode}/${to.params.entrance}/layout/${to.params.id}${to.params.floor ? `/${to.params.floor}` : ""}`;
export const routes: RouteRecordRaw[] = [
  { path: "/", redirect: "/maps" },
  {
    path: "/about",
    name: "about",
    component: () => import("./views/AboutView.vue"),
  },
  {
    path: "/changelog",
    name: "changelog",
    component: () => import("./views/ChangelogView.vue"),
  },
  { path: "/maps", name: "game-maps", component: GameMapsView },
  {
    path: "/maps/:gameMapId/:mode/:entrance/layout/:layoutId/:floor?",
    name: "map-v2",
    component: StrategyV2View,
  },
  {
    path: "/maps/:gameMapId/:mode/:entrance/:filter?",
    name: "catalog-v2",
    component: CatalogV2View,
  },
  {
    path: "/:mode(hard|nightmare)/:entrance/map/:id/:floor?",
    redirect: oldLayout,
  },
  { path: "/:mode(hard|nightmare)/:entrance/:filter?", redirect: oldCatalog },
  { path: "/v2/:mode/:entrance/map/:id/:floor?", redirect: oldLayout },
  { path: "/v2/:mode/:entrance/:filter?", redirect: oldCatalog },
  { path: "/v2", redirect: `/maps/${DEFAULT_GAME_MAP_ID}/hard/side` },
  { path: "/:pathMatch(.*)*", redirect: "/maps" },
];
