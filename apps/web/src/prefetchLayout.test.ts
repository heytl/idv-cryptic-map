import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicLayout } from "@idv-map/shared/dynamic";

const requested: Array<{ src: string; priority: string }> = [];
class MockImage {
  decoding = "";
  fetchPriority = "";
  naturalWidth = 400;
  naturalHeight = 300;
  private _src = "";
  get src() { return this._src; }
  set src(value: string) {
    this._src = value;
    requested.push({ src: value, priority: this.fetchPriority });
  }
  decode() { return Promise.resolve(); }
}

const layout: PublicLayout = {
  id: 1,
  gameMapId: "map-1",
  mode: "hard",
  name: "布局1",
  displayName: "布局1",
  remarks: "",
  sort: 1,
  legacyNames: [],
  floorImages: { full: { url: "/fallback.webp" } },
  entrances: [],
  presentation: {
    full: {
      horizontal: {
        svgUrl: "/h-base.svg",
        rasterUrl: "/h-base.webp",
        viewBox: "0 0 400 300",
        logicalWidth: 400,
        logicalHeight: 300,
        rasterWidth: 400,
        rasterHeight: 300,
        routes: [
          { routeId: "r1", name: "路线一", routeSvgUrl: "/h-r1.svg", rasterUrl: "/h-r1.webp" },
          { routeId: "r2", name: "路线二", routeSvgUrl: "/h-r2.svg", rasterUrl: "/h-r2.webp" },
        ],
      },
      vertical: {
        svgUrl: "/v-base.svg",
        rasterUrl: "/v-base.webp",
        viewBox: "0 0 300 400",
        logicalWidth: 300,
        logicalHeight: 400,
        rasterWidth: 300,
        rasterHeight: 400,
        routes: [
          { routeId: "r1", name: "路线一", routeSvgUrl: "/v-r1.svg", rasterUrl: "/v-r1.webp" },
        ],
      },
    },
  },
};

describe("prefetchLayout", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.resetModules();
    requested.length = 0;
    storage = new Map();
    vi.stubGlobal("Image", MockImage);
    vi.stubGlobal("window", { innerWidth: 1440, innerHeight: 940 });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("高优先级并行预取当前方向底图与激活路线", async () => {
    const { clearMapImageCache } = await import("./composables/useMapImages");
    clearMapImageCache();
    const { prefetchLayout } = await import("./prefetchLayout");
    prefetchLayout(layout);
    expect(requested).toEqual([
      { src: "/h-base.svg", priority: "high" },
      { src: "/h-r1.svg", priority: "high" },
    ]);
  });

  it("隐藏路线态仅预取底图，不预拉路线资源", async () => {
    storage.set("idv-route-preference", JSON.stringify({ hidden: true }));
    const { clearMapImageCache } = await import("./composables/useMapImages");
    clearMapImageCache();
    const { prefetchLayout } = await import("./prefetchLayout");
    prefetchLayout(layout);
    expect(requested).toEqual([{ src: "/h-base.svg", priority: "high" }]);
  });

  it("展开路线菜单时低优先级预热本层其余路线", async () => {
    const { clearMapImageCache } = await import("./composables/useMapImages");
    clearMapImageCache();
    const { prefetchLayoutRoutes } = await import("./prefetchLayout");
    prefetchLayoutRoutes(layout, "full", "horizontal", [
      { routeId: "r1", name: "路线一" },
      { routeId: "r2", name: "路线二" },
    ], "r1");
    expect(requested).toEqual([{ src: "/h-r2.svg", priority: "low" }]);
  });
});
