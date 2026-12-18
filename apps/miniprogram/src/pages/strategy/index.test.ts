import { readFileSync } from "node:fs";
import { ModuleKind, transpileModule } from "typescript";
import * as vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { expect, it, vi } from "vitest";
import * as floorPreview from "../../services/floor-preview";
import * as previewIdle from "../../services/preview-idle";
import * as dynamic from "@idv-map/shared/dynamic";

const noop = () => {};
const renderer = vue.createRenderer({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  insert: noop, remove: noop, setText: noop, setElementText: noop, patchProp: noop,
  parentNode: () => null, nextSibling: () => null,
});

function component(path: string, modules: Record<string, unknown>) {
  const filename = path.split("/").pop()!;
  const descriptor = parse(readFileSync(new URL(path, import.meta.url), "utf8"), { filename }).descriptor;
  const compiled = transpileModule(compileScript(descriptor, { id: "strategy-test" }).content, {
    compilerOptions: { module: ModuleKind.CommonJS },
  }).outputText;
  const exports: { default?: vue.Component } = {};
  new Function("require", "exports", compiled)((name: string) => modules[name] ?? {}, exports);
  return Object.assign(exports.default!, { render: () => null });
}

it("详情选择与预览共用楼层来源，缺层、转屏或隐藏不重复统计", async () => {
  const view = (name: string) => ({
    svgUrl: name + ".svg", rasterUrl: name + ".webp", viewBox: "0 0 96 96",
    logicalWidth: 96, logicalHeight: 96, rasterWidth: 96, rasterHeight: 96,
  });
  const routes = ["a", "b"].map(routeId => ({ routeId, name: routeId, rasterUrl: routeId + ".webp", routeSvgUrl: routeId + ".svg" }));
  const layout = {
    id: 1, gameMapId: "map", mode: "hard", entrances: [{ type: "door", id: "entrance" }],
    floorImages: { full: { url: "historical.webp" } }, presentation: {
      full: { horizontal: { ...view("wide"), routes }, vertical: { ...view("tall"), routeSvgUrl: "legacy.svg" } },
      floors: { floor1: { ...view("floor"), routes: [routes[0]] }, floor2: view("base") },
    },
  };
  const navigate = vi.fn();
  const gameMaps = [{ id: "map", difficulties: [{ difficultyId: "hard", enabledEntrances: ["door"] }] }];
  const modules: Record<string, unknown> = {
    vue, "@idv-map/shared/dynamic": dynamic,
    "@dcloudio/uni-app": { onLoad: noop, onResize: noop, onShow: noop, onHide: noop },
    "../../services/content": { content: { load: async () => ({ layouts: [layout], gameMaps }) } },
    "../../services/telemetry": { createMiniProgramVisitTracker: () => ({ navigate }) },
  };
  const query = { in: () => query, select: () => query, selectAll: () => query, boundingClientRect: () => query, exec: noop };
  vi.stubGlobal("uni", { setNavigationBarTitle: noop, createSelectorQuery: () => query });
  const root = {};
  try {
    const vnode = vue.createVNode(component("./index.vue", modules));
    renderer.render(vnode, root);
    const state = (vnode.component as unknown as { setupState: {
      params: Record<string, string>; floor: string; orientation: string; source: dynamic.FloorSource;
      routeOptions: { routeId: string }[]; floorSources: dynamic.FloorSource[];
      selectRoute(event: { detail: { value: number } }): void; load(): Promise<void>;
    } }).setupState;
    Object.assign(state.params, { layoutId: "1", gameMapId: "map" });
    await state.load();
    await vue.nextTick();
    expect(state.source.url).toBe("a.webp");
    const select = (index: number) => state.selectRoute({ detail: { value: index } });
    select(1);
    expect(state.floorSources.map(s => s.url)).toEqual(["b.webp", "floor.webp", "base.webp"]);
    state.floor = "floor1";
    expect(state.source.hasRoute).toBe(false);
    state.floor = "full";
    state.orientation = "vertical";
    expect(state.source).toMatchObject({ url: "tall.svg", hasRoute: false });
    expect(state.routeOptions.map(item => item.routeId)).toEqual(["legacy"]);
    state.orientation = "horizontal";
    expect(state.source.url).toBe("b.webp");
    select(2);
    expect(state.floorSources.every(s => !s.hasRoute)).toBe(true);
    state.orientation = "vertical";
    expect(state.source.url).toBe("tall.svg");
    select(0);
    expect(state.source.url).toBe("tall.webp");
    expect(navigate).toHaveBeenCalledTimes(1);
    // 同一个详情入口接受仅有底图的深链，统计不产生虚构入口。
    layout.entrances.length = 0;
    gameMaps[0]!.difficulties[0]!.enabledEntrances.length = 0;
    Object.assign(layout, { baseOnly: true, presentation: {} });
    delete state.params.entrance;
    await state.load();
    await vue.nextTick();
    expect(state.source.url).toBe("historical.webp");
    expect(state.source.hasRoute).toBeFalsy();
    expect(navigate).toHaveBeenCalledTimes(1);
  } finally {
    renderer.render(null, root);
    vi.unstubAllGlobals();
  }
});

it("原生预览忽略切换前的准备结果，打开当前楼层和路线的资源", async () => {
  const root = {};
  const previewImage = vi.fn();
  vi.stubGlobal("uni", { previewImage });
  try {
    const Preview = component("../../components/FloorPreview.vue", {
      vue, "../services/floor-preview": floorPreview, "../services/preview-idle": previewIdle,
      "../services/floor-preview-storage": {},
    });
    function render(url: string) {
      const vnode = vue.createVNode(Preview, {
        sources: [{ url }, { url: "floor.webp" }], current: 0, ready: true, interacting: false, foreground: true,
      });
      renderer.render(vnode, root);
      return (vnode.component!.exposed as { open(): Promise<void> });
    }
    const pending = render("route.webp").open();
    const hidden = render("bare.svg");
    await pending;
    expect(previewImage).not.toHaveBeenCalled();
    await hidden.open();
    expect(previewImage).toHaveBeenCalledTimes(1);
    expect(previewImage).toHaveBeenCalledWith(expect.objectContaining({
      urls: ["bare.svg", "floor.webp"], current: "bare.svg",
    }));
  } finally {
    renderer.render(null, root);
    vi.unstubAllGlobals();
  }
});
