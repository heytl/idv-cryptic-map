import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { Layout, VectorViewRef } from "@idv-map/shared/dynamic";
import { sanitizeSvg } from "../../../workers/svg-sanitizer";
import { uploadImageV2 } from "./api-v2";
import { parseProject, prepareRoute, setWithdrawn } from "./routeProject";
import { updateVectorMedia } from "./layoutMedia";
import { rasterizeVectorView } from "./svgTools";
const original = {
  format: "codex-route", version: 1, name: "合成甲线",
  map: { id: "71", floor: "all", direction: "horizontal", width: 6360, height: 2160 },
  items: [{ kind: "line", color: "#ee6633", width: 4, dash: "solid", arrow: true,
    points: [{ x: 80, y: 180 }, { x: 120, y: 290 }] }],
};

vi.mock("./api-v2", () => ({ API_BASE: "", uploadImageV2: vi.fn() }));
vi.mock("./svgTools", async importOriginal => ({
  ...await importOriginal<typeof import("./svgTools")>(), rasterizeVectorView: vi.fn(),
}));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });
const slot = "full:horizontal";
const baseText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 6360 2160"><path d="M1 2 L3 4"/></svg>';
const project = (doc: unknown = original) => parseProject(new Blob([JSON.stringify(doc)]));
async function fixture() {
  const objects = new Map<string, Blob>();
  const put = async (role: string, blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const svg = blob.type === "image/svg+xml" ? sanitizeSvg(bytes) : undefined;
    const data = svg?.bytes ?? bytes;
    const digest = createHash("sha256").update(data).digest("hex");
    const key = `maps/layout/${role}/${digest}.${svg ? "svg" : "webp"}`;
    objects.set(key, svg ? new Blob([svg.text], { type: blob.type }) : blob);
    return { asset: { key }, url: "/r2/"+key, width: svg?.width, height: svg?.height, viewBox: svg?.viewBox };
  };
  const base = await put("full", new Blob([baseText], { type: "image/svg+xml" }));
  const view: VectorViewRef = { svgKey: base.asset.key, rasterKey: "base.webp", routeSvgKey: "legacy.svg",
    logicalWidth: 6360, logicalHeight: 2160, viewBox: "0 0 6360 2160", rasterWidth: 4096, rasterHeight: 1391 };
  const layout: Layout = { id: 811, gameMapId: "frozen", mode: "test", modeLocked: false, name: "冻结样本",
    displayName: "", remarks: "", sort: 1, published: false, entrances: [], floorImages: {}, presentation: { full: { horizontal: view } } };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const found = objects.get(url.slice(4));
    return found ? new Response(found) : new Response(null, {status: 404});
  }));
  const upload = vi.mocked(uploadImageV2).mockImplementation(put);
  vi.mocked(rasterizeVectorView).mockImplementation(async (_base, route) => ({
    blob: new Blob([route ?? "base"], { type: "image/webp" }), width: 4096, height: 1391,
  }));
  return { layout, view, put, upload };
}

it("imports two synthetic routes and isolates replacement, legacy slot and shared withdrawal", async () => {
  const { layout, view, upload } = await fixture();
  const first = await project();
  const sampleB = structuredClone(original);
  sampleB.name = "测试乙线";
  sampleB.items = [{ ...sampleB.items[0], color: "#41ea6c", points: [{ x: 600, y: 550 }, { x: 1350, y: 900 }] }];
  const second = await project(sampleB);
  const a = await prepareRoute(layout, slot, 5, first, "r-a", "甲线");
  expect(a.binding).toMatchObject({ sourceLayout: "71", layoutId: 811, slot, direction: "horizontal", sourceFloor: "all" });
  expect(upload).not.toHaveBeenCalled();
  await a.apply(layout, () => 5);
  const b = await prepareRoute(layout, slot, 5, second, "r-b", "测试乙线");
  await b.apply(layout, () => 5);
  const savedB = structuredClone(view.routes![1]);
  const replacement = await prepareRoute(layout, slot, 5, second, "r-a", "甲线");
  await replacement.apply(layout, () => 5);
  expect(view.routes!.map(r => r.routeId)).toEqual(["r-a","r-b"]);
  expect(view.routes![1]).toEqual(savedB);
  expect(view.routeSvgKey).toBe("legacy.svg");
  expect(view.rasterKey).toBe("base.webp");

  const floor = { ...view, routes: [], routeSvgKey: undefined };
  layout.presentation!.floors = { b2: floor };
  const floorProject = await project({ ...original, map: { ...original.map, floor: "floor_-2" } });
  const floorCandidate = await prepareRoute(layout, "floor:b2", 5, floorProject, "r-a", "甲线");
  await floorCandidate.apply(layout, () => 5);
  const rename = await prepareRoute(layout, slot, 5, first, "r-a", "北线");
  await rename.apply(layout, () => 5);
  expect(floor.routes[0]).toHaveProperty("name", "北线");
  const previousWrites = upload.mock.calls.length;
  await setWithdrawn(layout, "r-a", true, () => 5);
  expect(floor.routes[0]).toHaveProperty("deletedAt", view.routes![0].deletedAt);
  expect(view.routes![1]).toEqual(savedB);
  await setWithdrawn(layout, "r-a", false, () => 5);
  expect(view.routes![0].deletedAt).toBeNull();
  expect(floor.routes[0]).toHaveProperty("deletedAt", null);
  expect(upload).toHaveBeenCalledTimes(previousWrites);
});

it("binds confirmation to version and bytes, retries only failed upload, requires fresh review after base replacement", async () => {
  const { layout, view, upload, put } = await fixture();
  const src = await project();
  const candidate = await prepareRoute(layout, slot, 5, src, "route-a", "甲线");
  await expect(candidate.apply(layout, () => 6)).rejects.toThrow("重新预览");
  expect(upload).not.toHaveBeenCalled();
  upload.mockImplementationOnce(put).mockRejectedValueOnce(new Error("位图失败"));
  await expect(candidate.apply(layout, () => 5)).rejects.toThrow("位图失败");
  expect(view.routes).toBeUndefined();
  await candidate.apply(layout, () => 5);
  expect(upload.mock.calls.map(([k]) => k)).toEqual(["route", "full", "full"]);
  const originalKey = view.routes![0].routeSvgKey;
  const stale = await prepareRoute(layout, slot, 5, src, "route-a", "甲线");
  delete view.routeSvgKey;
  await updateVectorMedia(layout, slot, { file: new Blob([baseText.replace("L3 4","L3 5")], {type:"image/svg+xml"}), role: "base_map" });
  const changed = layout.presentation!.full!.horizontal!;
  expect(changed.routes![0].deletedAt).toBeTruthy();
  expect(changed.routes![0].routeSvgKey).toBe(originalKey);
  await expect(stale.apply(layout, () => 5)).rejects.toThrow("重新预览");
  await expect(setWithdrawn(layout, "route-a", false, () => 5)).rejects.toThrow("底图已变更");
  const fresh = await prepareRoute(layout, slot, 5, src, "route-a", "甲线");
  await fresh.apply(layout, () => 5);
  expect(changed.routes![0].deletedAt).toBeTruthy();
  await setWithdrawn(layout, "route-a", false, () => 5);
  expect(changed.routes![0].deletedAt).toBeNull();
  expect(layout.entrances).toEqual([]);
});

it("rejects empty projects, wrong view geometry, direction and corrupted base bytes before upload", async () => {
  const { layout, view, upload } = await fixture();
  await expect(project({ ...original, items: [] })).rejects.toThrow();
  const src = await project();
  await expect(prepareRoute(layout, slot, 5, { ...src, direction: "vertical" }, "a", "甲")).rejects.toThrow("方向");
  await expect(prepareRoute(layout, slot, 5, { ...src, width: 1 }, "a", "甲")).rejects.toThrow("viewBox");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(baseText+" ")));
  await expect(prepareRoute(layout, slot, 5, src, "a", "甲")).rejects.toThrow("摘要");
  expect(upload).not.toHaveBeenCalled();
  expect(view.routes).toBeUndefined();
});

it("does not apply a candidate if the layout changes while a media upload is in flight", async () => {
  const { layout, view, upload, put } = await fixture();
  const candidate = await prepareRoute(layout, slot, 5, await project(), "route-a", "甲线");
  let finishUpload!: () => void;
  const pendingUpload = new Promise<void>(resolve => { finishUpload = resolve; });
  upload.mockImplementationOnce(async (kind, blob) => {
    await pendingUpload;
    return put(kind, blob);
  });
  const applying = candidate.apply(layout, () => 5);
  view.viewBox = "0 0 6360 2159";
  finishUpload();
  await expect(applying).rejects.toThrow("重新预览");
  expect(upload).toHaveBeenCalledTimes(1);
  expect(view.routes).toBeUndefined();
});

it("preserves shared withdrawal when a route is added to another view", async () => {
  const { layout, view } = await fixture();
  const source = await project();
  await (await prepareRoute(layout, slot, 5, source, "route-a", "甲线")).apply(layout, () => 5);
  await setWithdrawn(layout, "route-a", true, () => 5);
  const withdrawnAt = view.routes![0].deletedAt;
  const floor = { ...view, routes: [], routeSvgKey: undefined };
  layout.presentation!.floors = { b2: floor };
  const floorSource = await project({ ...original, map: { ...original.map, floor: "floor_-2" } });
  await (await prepareRoute(layout, "floor:b2", 5, floorSource, "route-a", "甲线")).apply(layout, () => 5);
  expect(floor.routes[0].deletedAt).toBe(withdrawnAt);
  await setWithdrawn(layout, "route-a", false, () => 5);
  expect(view.routes![0].deletedAt).toBeNull();
  expect(floor.routes[0].deletedAt).toBeNull();
});
