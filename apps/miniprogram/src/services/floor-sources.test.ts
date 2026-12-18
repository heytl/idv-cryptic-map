import { readFileSync } from "node:fs";
import { ModuleKind, transpileModule } from "typescript";
import * as vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as shared from "@idv-map/shared";
import { resolveFloorSource, resolveViewportOrientation, type PublicLayoutV4 } from "@idv-map/shared/dynamic";
import * as images from "./images";
import * as gestures from "./map-gestures";

it("chooses the matching combined image only after passing the orientation threshold", () => {
  const view = (name: string, width: number, height: number) => ({
    svgUrl: `/${name}.svg`, routeSvgUrl: `/${name}-route.svg`, rasterUrl: `/${name}.webp`,
    logicalWidth: width, logicalHeight: height, rasterWidth: width, rasterHeight: height,
    viewBox: `0 0 ${width} ${height}`,
  });
  const layout: Pick<PublicLayoutV4, "floorImages" | "floorRegions" | "presentation"> = {
    floorImages: { full: { url: "/old.webp" } },
    floorRegions: { sourceUrl: "/old.webp", imageWidth: 800, imageHeight: 1200, regions: {
      floor2: { x: 0, y: 600, width: 800, height: 600 },
    } },
    presentation: {
      full: { horizontal: view("wide", 720, 360), vertical: view("tall", 360, 720) },
      floors: { floor1: view("floor", 360, 360) },
    },
  };
  const vertical = resolveViewportOrientation(360, 720);
  const nearSquare = resolveViewportOrientation(104, 100, vertical);
  const horizontal = resolveViewportOrientation(105, 100, nearSquare);
  expect(nearSquare).toBe("vertical");
  expect(horizontal).toBe("horizontal");
  const sources = [nearSquare, horizontal].map(orientation =>
    ["full", "floor1", "floor2"].map(floor => resolveFloorSource(layout, floor, { orientation, preferRaster: true })));
  expect(sources.map(items => items.map(source => source?.url))).toEqual([
    ["/tall.webp", "/floor.webp", "/old.webp"],
    ["/wide.webp", "/floor.webp", "/old.webp"],
  ]);
  expect(sources[0]?.[0]).toMatchObject({ isSvg: false, imageWidth: 360, imageHeight: 720 });
  expect(sources[0]?.[0]?.overlayUrl).toBeUndefined();
  expect(sources[0]?.[1]?.region).toBeUndefined();
  expect(sources[0]?.[2]?.region).toEqual(layout.floorRegions?.regions.floor2);
});

describe("小程序全图转屏", () => {
  const horizontal = { url: "/wide-map.webp", orientation: "horizontal", imageWidth: 720, imageHeight: 360 } as const;
  const vertical = { url: "/tall-map.webp", orientation: "vertical", imageWidth: 360, imageHeight: 720 } as const;
  const filename = "MapViewport.vue";
  const { descriptor } = parse(readFileSync(new URL("../components/MapViewport.vue", import.meta.url), "utf8"), { filename });
  descriptor.script = null; // WXS 由小程序平台运行，单测仅挂载 Vue 部分。
  const script = compileScript(descriptor, { id: "map-viewport-test" }).content;
  const compiled = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const modules: Record<string, unknown> = {
    vue, "@idv-map/shared": shared, "../services/images": images, "../services/map-gestures": gestures,
    "./ImageProbe.vue": {}, "./UiIcon.vue": {}, "./FloorStill.vue": {},
  };
  const exports: { default?: vue.Component } = {};
  new Function("require", "exports", compiled)((name: string) => modules[name], exports);
  const Viewport = Object.assign(exports.default!, { render: () => null });
  const renderer = vue.createRenderer({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {},
    parentNode: () => null, nextSibling: () => null,
  });
  const root = {};
  interface ViewportState {
    image?: images.LoadedImage;
    displayedSource?: shared.FloorSource;
    size: { width: number; height: number };
    probes: { id: number; url: string }[];
    adapting: boolean;
    error: string;
    transformRevision: number;
    zoom(factor: number): Promise<void>;
    rotate(): void;
    retryImage(): void;
    displayLoaded(): void;
    imageLoaded(id: number, url: string, width: number, height: number): void;
    imageFailed(id: number, url: string, detail: string): void;
  }

  async function mount() {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const showToast = vi.fn();
    const query = {
      in: () => query, select: () => query, exec() {},
      boundingClientRect: (callback: (rect: object) => void) => {
        callback({ width: 360, height: 540, left: 0, top: 0 });
        return query;
      },
    };
    vi.stubGlobal("uni", { showToast, onWindowResize() {}, offWindowResize() {}, createSelectorQuery: () => query });
    const ready = vi.fn();
    function render(source: shared.FloorSource, floorIndex = 0) {
      const vnode = vue.createVNode(Viewport, { source, sources: [source], floorIndex, onReady: ready });
      renderer.render(vnode, root);
      return (vnode.component as unknown as { setupState: ViewportState }).setupState;
    }
    const state = render(horizontal);
    state.imageLoaded(state.probes[0].id, horizontal.url, 720, 360);
    await vue.nextTick();
    state.displayLoaded();
    ready.mockClear();
    return { state, render, showToast, ready };
  }

  afterEach(() => {
    renderer.render(null, root);
    images.imageCache.forget(horizontal.url);
    images.imageCache.forget(vertical.url);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("同方向切换路线立即移除旧图并保留缩放旋转，迟到的位图不能覆盖纯底图", async () => {
    const { state, render } = await mount();
    state.rotate();
    await state.zoom(1.3);
    const revision = state.transformRevision;
    const hidden = { ...horizontal, url: "/bare.svg", isSvg: true, hasRoute: false };
    const alternate = { ...horizontal, url: "/second-route.webp", hasRoute: true };
    render(alternate);
    const late = state.probes[0];
    render(hidden);
    expect(state.image).toBeUndefined();
    state.imageLoaded(late.id, alternate.url, 720, 360);
    expect(state.image).toBeUndefined();
    state.imageLoaded(state.probes[0].id, hidden.url, 720, 360);
    expect(state.displayedSource).toEqual(hidden);
    expect(state).toMatchObject({ rotation: 90, transformRevision: revision });
    expect((state as unknown as { commandedScale: number }).commandedScale).toBeGreaterThan(1);
    images.imageCache.forget(hidden.url);
  });

  it("保留旧图及手势位置，超过 400ms 提示，新图就绪后一起更换画面和尺寸", async () => {
    const { state, render, ready } = await mount();
    state.rotate();
    const revision = state.transformRevision;
    render(vertical);
    expect(state.displayedSource).toEqual(horizontal);
    expect(state.image?.path).toBe(horizontal.url);
    expect(state.size).toMatchObject({ width: 720, height: 360 });
    expect(state).toMatchObject({ loading: false, error: "", rotation: 90, transformRevision: revision });
    expect(ready).not.toHaveBeenCalled();
    vi.advanceTimersByTime(399);
    expect(state.adapting).toBe(false);
    vi.advanceTimersByTime(1);
    expect(state.adapting).toBe(true);

    state.imageLoaded(state.probes[0].id, vertical.url, 360, 720);
    expect(state.displayedSource).toEqual(vertical);
    expect(state.image?.path).toBe(vertical.url);
    expect(state.size).toMatchObject({ width: 360, height: 720 });
    expect(state).toMatchObject({ adapting: false, error: "", rotation: 0, transformRevision: revision + 1 });
  });

  it.each(["加载失败", "尺寸不符"])("新图%s时保留旧图，并清除慢网提示", async failure => {
    const { state, render, showToast, ready } = await mount();
    render(vertical);
    const { id } = state.probes[0];
    vi.advanceTimersByTime(400);
    if (failure === "加载失败") state.imageFailed(id, vertical.url, "timeout");
    else state.imageLoaded(id, vertical.url, 100, 100);
    expect(state.image?.path).toBe(horizontal.url);
    expect(state.displayedSource).toEqual(horizontal);
    expect(state).toMatchObject({ adapting: false, loading: false, error: "" });
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ icon: "none" }));
    expect(ready).not.toHaveBeenCalled();
  });

  it("快速转回时取消预加载并忽略迟到的图片结果", async () => {
    const { state, render, ready } = await mount();
    render(vertical);
    const { id } = state.probes[0];
    render(horizontal);
    state.imageLoaded(id, vertical.url, 360, 720);
    vi.advanceTimersByTime(400);
    expect(state.image?.path).toBe(horizontal.url);
    expect(state.probes).toEqual([]);
    expect(state.adapting).toBe(false);
    expect(ready).not.toHaveBeenCalled();
  });

  it("切层仍显示加载和重试，卸载时清除转屏计时器", async () => {
    const { state, render } = await mount();
    render(vertical, 1);
    expect(state.image).toBeUndefined();
    expect(state).toMatchObject({ loading: true, adapting: false });
    state.imageFailed(state.probes[0].id, vertical.url, "timeout");
    expect(state.error).toBe("地图图片加载超时，请检查网络后重试");
    state.retryImage();
    state.imageLoaded(state.probes[0].id, vertical.url, 360, 720);
    render(horizontal, 1);
    expect(vi.getTimerCount()).toBe(0);
    images.imageCache.forget(vertical.url);
    render(vertical, 1);
    expect(vi.getTimerCount()).toBe(1);
    renderer.render(null, root);
    expect(vi.getTimerCount()).toBe(0);
  });
});
