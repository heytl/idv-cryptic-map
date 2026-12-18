import type { Layout, RouteViewRef } from "@idv-map/shared/dynamic";
import { validId } from "@idv-map/shared/dynamic";
import { fetchMedia, viewKind } from "./layoutMedia";
import { uploadImageV2 } from "./api-v2";
import { getVectorView, inspectSvgText, isFullSlot, rasterizeVectorView, type ViewSlot } from "./svgTools";

import { check, readRouteDocument } from "./routeGeometryItems";
import { drawSourceRoute, type RouteSheet } from "./routeGeometry";

export async function parseProject(file: Blob, sheet?: RouteSheet) {
  const doc = await readRouteDocument(file);
  const { items: _items, ...project } = doc;
  return { ...project, shapes: await drawSourceRoute(doc, sheet) };
}

export function routeRefs(layout: Layout, routeId: string) {
  return [...Object.values(layout.presentation?.full ?? {}), ...Object.values(layout.presentation?.floors ?? {})]
    .flatMap(view => view?.routes?.filter(route => route.routeId === routeId) ?? []);
}

const signature = (layout: Layout, version: number) => JSON.stringify([layout.id, layout.gameMapId, layout.mode, layout.presentation, version]);
const stale = "布局、路线或底图已变化，请重新预览并确认";
export async function prepareRoute(layout: Layout, slot: ViewSlot, version: number, project: Awaited<ReturnType<typeof parseProject>>, routeId: string, name: string) {
  const view = getVectorView(layout.presentation, slot);
  check(view && validId(routeId) && routeId !== "legacy" && name.trim(), "请输入有效的路线 ID 和名称");
  const replacing = view.routes?.some(route => route.routeId === routeId);
  check(replacing || routeRefs(layout, routeId).every(r => r.name === name), "同一路线 ID 在所有视图中必须使用同一名称");
  check(isFullSlot(slot) ? project.floor === "all" && slot === "full:"+project.direction : project.floor !== "all", "来源楼层或方向与目标视图不符");
  const viewBox = `0 0 ${project.width} ${project.height}`;
  check(view.viewBox === viewBox && view.logicalWidth === project.width && view.logicalHeight === project.height, "工程坐标与底图 viewBox 不一致");
  const baseline = signature(layout, version);
  const digest = view.svgKey.match(/\/([a-f0-9]{64})\.svg$/)?.[1];
  check(digest, "底图缺少内容摘要");
  const binding = { sourceLayout: project.id, sourceFloor: project.floor, direction: project.direction,
    layoutId: layout.id, slot, baseSha256: digest, viewBox, routeId };
  const svg = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${project.width}" height="${project.height}" viewBox="${viewBox}"><desc>route-binding-v1 ${encodeURIComponent(JSON.stringify(binding))}</desc><g id="route-annotations">${project.shapes}</g></svg>`], { type: "image/svg+xml" });
  check(svg.size <= 2*1024*1024, "路线图层超过 2 MiB");
  const base = await fetchMedia(view.svgKey);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await base.arrayBuffer())), n=>n.toString(16).padStart(2,"0")).join("");
  const inspected = inspectSvgText(await base.text());
  check(hash === digest && inspected.viewBox === viewBox && inspected.role === "base_map", "底图摘要、坐标不符或已包含路线");
  const raster = await rasterizeVectorView(base, svg, view, { width: view.rasterWidth, height: view.rasterHeight });
  check(raster.width === view.rasterWidth && raster.height === view.rasterHeight, "路线合成图尺寸与当前视图不符");
  let uploadedSvg: string | undefined;
  let uploadedRaster: string | undefined;
  return { binding, preview: raster.blob, async apply(current: Layout, getVersion: () => number) {
    const fresh = () => check(signature(current, getVersion()) === baseline, stale);
    fresh();
    uploadedSvg ??= (await uploadImageV2("route", svg)).asset.key;
    fresh();
    uploadedRaster ??= (await uploadImageV2(viewKind(slot), raster.blob)).asset.key;
    fresh();
    const dest = getVectorView(current.presentation, slot)!;
    const refs = routeRefs(current, routeId);
    const existing = dest.routes?.find(r => r.routeId === routeId);
    const next: RouteViewRef = { routeId, name, routeSvgKey: uploadedSvg, rasterKey: uploadedRaster };
    const deletedAt = refs.find(r => r.deletedAt)?.deletedAt;
    if (deletedAt) next.deletedAt = deletedAt;
    for (const ref of refs) ref.name = name;
    if (existing) Object.assign(existing, next);
    else (dest.routes ??= []).push(next);
  }};
}

export async function setWithdrawn(layout: Layout, routeId: string, withdrawn: boolean, version: () => number) {
  const baseline = signature(layout, version());
  const stamp = withdrawn ? new Date().toISOString() : null;
  if (!withdrawn) {
    const views = [...Object.entries(layout.presentation?.full ?? {}).map(([k,v]) => ["full:"+k,v] as const),
      ...Object.entries(layout.presentation?.floors ?? {}).map(([k,v]) => ["floor:"+k,v] as const)];
    for (const [slot, view] of views) {
      const route = view?.routes?.find(r => r.routeId === routeId);
      if (!route || !view) continue;
      const text = await (await fetchMedia(route.routeSvgKey)).text();
      const encoded = text.match(/<desc>route-binding-v1 ([^<]+)<\/desc>/)?.[1];
      check(encoded, "历史路线缺少底图绑定，请先重新导入对应工程");
      const binding = JSON.parse(decodeURIComponent(encoded));
      check(binding.layoutId === layout.id && binding.slot === slot && binding.routeId === routeId &&
        binding.viewBox === view.viewBox && view.svgKey.endsWith("/"+binding.baseSha256+".svg"), "底图已变更，请在对应视图重新预览并确认路线");
    }
  }
  check(signature(layout, version()) === baseline, stale);
  for (const ref of routeRefs(layout, routeId)) ref.deletedAt = stamp;
}
