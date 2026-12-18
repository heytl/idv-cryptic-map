import { ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicLayout, RouteChoice } from "@idv-map/shared/dynamic";
import { HIDDEN_ROUTE_LABEL, layoutRouteChoices } from "./routePreference";

const first = { routeId: "a", name: "路线 A" };
const second = { routeId: "b", name: "路线 B" };
const legacy = { routeId: "legacy", name: "默认路线" };
const key = "idv-route-preference";

function presentation(full: RouteChoice[], floor: RouteChoice[], old = false) {
  const view = (routes: RouteChoice[]) => ({
    svgUrl: "/base.svg", rasterUrl: "/base.webp", viewBox: "0 0 50 100",
    logicalWidth: 50, logicalHeight: 100, rasterWidth: 50, rasterHeight: 100,
    routes: routes.map(route => ({ ...route, routeSvgUrl: "/route.svg", rasterUrl: "/route.webp" })),
  });
  return {
    presentation: {
      full: { horizontal: view(full), vertical: view(full.slice(0, 1)) },
      floors: { b1: { ...view(floor), routeSvgUrl: old ? "/legacy.svg" : undefined } },
    },
  } satisfies Pick<PublicLayout, "presentation">;
}

it("按布局汇总路线，楼层和横竖图的绑定差异不改变选择", () => {
  expect(layoutRouteChoices(presentation([first, second], [second], true), ["full", "b1"])).toEqual([first, second]);
  expect(layoutRouteChoices(presentation([], [first]), ["b1"])).toEqual([first]);
  expect(layoutRouteChoices(presentation([], [], true), ["b1"])).toEqual([legacy]);
  expect(layoutRouteChoices({}, ["full"])).toEqual([]);
});

describe("全局路线偏好", () => {
  let data: Map<string, string>;
  let write: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.resetModules();
    data = new Map();
    write = vi.fn((key: string, value: string) => data.set(key, value));
    vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: write });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("只记主动选择，刷新恢复并优先按 ID，找不到 ID 再按去空格后的精确名称", async () => {
    const { useRoutePreference, preferredFloorRouteId } = await import("./routePreference");
    const routes = ref([first, second]);
    const state = useRoutePreference(() => routes.value);
    expect(state.subtitle.value).toBe(first.name);
    expect(state.isHidden.value).toBe(false);
    expect(preferredFloorRouteId(presentation([first, second], [second]), ["full", "b1"])).toBe(first.routeId);
    expect(write).not.toHaveBeenCalled();
    state.selectRoute(second.routeId);
    expect(data.get(key)).toBe(JSON.stringify({ routeId: "b", routeName: "路线 B" }));
    expect(preferredFloorRouteId(presentation([first, second], [second]), ["full", "b1"])).toBe(second.routeId);
    vi.resetModules();
    const reloaded = (await import("./routePreference")).useRoutePreference(() => routes.value);
    expect(reloaded.subtitle.value).toBe(second.name);
    const renamed = { routeId: second.routeId, name: "改名 B" };
    const sameName = { routeId: "new-b", name: "  路线 B " };
    routes.value = [sameName, renamed, first];
    expect(reloaded.selected.value).toEqual(renamed);
    routes.value = [first, { routeId: "similar", name: "路线 B 备用" }, sameName];
    expect(reloaded.selected.value).toEqual(sameName);
    routes.value = [first];
    expect(reloaded.selected.value).toEqual(first);
    routes.value = [];
    expect(reloaded.subtitle.value).toBe("");
    expect(reloaded.isHidden.value).toBe(false);
    routes.value = [first, second];
    expect(reloaded.selected.value).toEqual(second);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("隐藏跨布局与刷新保留并在有路线布局显示已隐藏路线，无路线布局不留副标题，再主动开启才切回路线", async () => {
    const { useRoutePreference } = await import("./routePreference");
    useRoutePreference(() => [first]).selectRoute(null);
    vi.resetModules();
    const { useRoutePreference: afterRefresh, preferredFloorRouteId } = await import("./routePreference");
    const state = afterRefresh(() => [second]);
    expect(state.showRoute.value).toBe(false);
    expect(state.isHidden.value).toBe(true);
    expect(state.subtitle.value).toBe(HIDDEN_ROUTE_LABEL);
    expect(preferredFloorRouteId(presentation([second], []), ["full"])).toBeNull();
    const noRoutes = afterRefresh(() => []);
    expect(noRoutes.isHidden.value).toBe(false);
    expect(noRoutes.subtitle.value).toBe("");
    state.selectRoute(second.routeId);
    expect(state.showRoute.value).toBe(true);
    expect(state.isHidden.value).toBe(false);
    expect(state.subtitle.value).toBe(second.name);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("损坏的偏好回退到首条，存储不可用时选择仍在当前会话生效", async () => {
    data.set(key, "{}");
    const { useRoutePreference } = await import("./routePreference");
    const state = useRoutePreference(() => [first, second]);
    expect(state.selected.value).toEqual(first);
    write.mockImplementation(() => { throw Error("存储不可用"); });
    expect(() => state.selectRoute(second.routeId)).not.toThrow();
    expect(state.selected.value).toEqual(second);
  });
});
