import type { Layout, VectorViewRef } from "@idv-map/shared/dynamic";
import { API_BASE, uploadImageV2, type UploadedImageV2, type UploadKindV2 } from "./api-v2";
import {
  COMPATIBLE_IMAGE_ERROR, getVectorView, isFullSlot, rasterizeVectorView, slotOrientation,
  type SvgRole, type ViewSlot,
} from "./svgTools";

export type LayoutMedia = Pick<Layout, "floorImages" | "floorRegions" | "presentation">;
export const mediaUrl = (key: string) => `${API_BASE}/r2/${key}`;

export async function fetchMedia(key: string, signal?: AbortSignal) {
  try {
    const response = await fetch(mediaUrl(key), { signal });
    if (response.ok) return await response.blob();
  } catch {
    // 统一处理网络、响应和图片读取失败。
  }
  throw new Error(COMPATIBLE_IMAGE_ERROR);
}

export function vectorGeometry(upload: UploadedImageV2) {
  if (!upload.viewBox || !upload.width || !upload.height) throw new Error(COMPATIBLE_IMAGE_ERROR);
  return { viewBox: upload.viewBox, logicalWidth: upload.width, logicalHeight: upload.height };
}

export const svgUpload = (file: Blob) => file.slice(0, file.size, "image/svg+xml");

export function viewKind(slot: ViewSlot): UploadKindV2 {
  if (slot === "full:horizontal") return "full";
  if (slot === "full:vertical") return "fullVertical";
  return "floor";
}

async function syncFull(media: LayoutMedia, verticalBlob?: Blob) {
  const { horizontal, vertical } = media.presentation?.full ?? {};
  if (horizontal) media.floorImages.full = { key: horizontal.rasterKey };
  else if (vertical) {
    const blob = verticalBlob ?? await fetchMedia(vertical.rasterKey);
    media.floorImages.full = (await uploadImageV2("full", blob)).asset;
  } else {
    delete media.floorImages.full;
    if (media.presentation) delete media.presentation.full;
  }
  delete media.floorRegions;
}

export async function updateVectorMedia(
  media: LayoutMedia,
  slot: ViewSlot,
  change: { file: Blob; role: SvgRole; overlay?: Blob } | { remove: "route" | "base" },
) {
  const current = getVectorView(media.presentation, slot);
  const kind = viewKind(slot);

  let view: VectorViewRef | undefined;
  let rasterBlob: Blob | undefined;
  if (!("remove" in change) || change.remove !== "base") {
    let svgKey = current?.svgKey;
    let routeSvgKey = current?.routeSvgKey;
    let geometry: ReturnType<typeof vectorGeometry> | undefined = current;
    if ("file" in change) {
      const isRoute = change.role === "pure_route";
      if (isRoute && !current) throw new Error("请先上传对应位置的底图");
      const uploaded = await uploadImageV2(isRoute ? "route" : kind, svgUpload(change.file));
      if (isRoute) routeSvgKey = uploaded.asset.key;
      else {
        svgKey = uploaded.asset.key;
        geometry = vectorGeometry(uploaded);
        if (current?.svgKey !== svgKey || change.role === "merged_route_map") routeSvgKey = undefined;
        if (change.overlay) routeSvgKey = (await uploadImageV2("route", svgUpload(change.overlay))).asset.key;
      }
    } else routeSvgKey = undefined;
    if (!svgKey || !geometry) throw new Error("请先上传对应位置的底图");
    const [base, route] = await Promise.all([fetchMedia(svgKey), routeSvgKey ? fetchMedia(routeSvgKey) : undefined]);
    const raster = await rasterizeVectorView(base, route, geometry);
    rasterBlob = raster.blob;
    const { asset } = await uploadImageV2(kind, rasterBlob);
    const { viewBox, logicalWidth, logicalHeight } = geometry;
    view = { viewBox, logicalWidth, logicalHeight, svgKey, rasterKey: asset.key, rasterWidth: raster.width, rasterHeight: raster.height };
    if (current?.routes?.length) {
      view.routes = current.routes;
      if (current.svgKey !== svgKey) {
        const ids = new Set(current.routes.map(r => r.routeId));
        const now = new Date().toISOString();
        for (const sibling of [...Object.values(media.presentation?.full ?? {}), ...Object.values(media.presentation?.floors ?? {})])
          for (const route of sibling?.routes ?? []) if (ids.has(route.routeId)) route.deletedAt ??= now;
      }
    }
    if (routeSvgKey) view.routeSvgKey = routeSvgKey;
  }
  const presentation = media.presentation ??= {};
  if (isFullSlot(slot)) {
    const full = presentation.full ??= {};
    const orientation = slotOrientation(slot);
    if (view) full[orientation] = view;
    else delete full[orientation];
    // 更新横屏时只有移除操作需要从保留的竖屏图补齐兼容全图。
    await syncFull(media, orientation === "vertical" ? rasterBlob : undefined);
  } else {
    const floors = presentation.floors ??= {};
    const id = slot.slice(6);
    if (view) {
      floors[id] = view;
      media.floorImages[id] = { key: view.rasterKey };
    } else {
      delete floors[id];
      delete media.floorImages[id];
    }
    if (!Object.keys(floors).length) delete presentation.floors;
    if (media.floorRegions) delete media.floorRegions.regions[id];
  }
  if (!presentation.full && !presentation.floors) delete media.presentation;
}
