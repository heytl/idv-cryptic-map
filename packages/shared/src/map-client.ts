import { DEFAULT_FLOOR, FLOOR_ORDER, GAME_MODES, ENTRANCE_TYPES, DIRECTIONS_V2, PASSAGES_V2, type FloorType } from "./map-v2";
import { validPixelRect, type PublicMapConfigV4, type PublicMapConfigV5, type PixelRect } from "./map-v3";
import type { PublicLayoutV6, RouteChoice, ViewportOrientation } from "./map-v4";

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string";
const url = (v: unknown): v is string => text(v) && /^https?:\/\/[^\s]+$/.test(v);
const integer = (v: unknown) => Number.isSafeInteger(v);

/** Resolve same-origin media before validating the shared absolute-URL contract. */
export function resolvePublicMediaUrls(value: unknown, endpoint: string): unknown {
  const origin = endpoint.match(/^https?:\/\/[^/]+/)?.[0];
  if (!origin) throw new Error('Invalid API endpoint');
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!object(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([key, child]) => [key,
      /url$/i.test(key) && text(child) && /^\/r2\/[^\\\s]+$/.test(child)
        ? origin + child : walk(child),
    ]));
  };
  return walk(value);
}

/** Validate the public boundary before either client renders it. No browser APIs. */
export function isPublicMapConfigV4(value: unknown): value is PublicMapConfigV4 {
  if (!object(value) || value.schemaVersion !== 4 || value.defaultFloor !== DEFAULT_FLOOR ||
      !integer(value.dataVersion) || (value.dataVersion as number) < 0 || !text(value.updatedAt) ||
      !Array.isArray(value.gameMaps) || !Array.isArray(value.layouts) || !object(value.dictionaries)) return false;
  const dictionaries = value.dictionaries;
  if (!["modes", "entrances", "directions", "passages", "floors"].every(key =>
    Array.isArray(dictionaries[key]) && dictionaries[key].every((d: unknown) => object(d) && text(d.value) && text(d.label)))) return false;
  const maps = new Set<string>();
  for (const m of value.gameMaps) {
    if (!object(m) || !text(m.id) || !m.id || maps.has(m.id) || !text(m.name) ||
        !Number.isFinite(m.sort) || m.published !== true || m.deletedAt) return false;
    maps.add(m.id);
  }
  const layouts = new Set<number>();
  for (const l of value.layouts) {
    if (!object(l) || !integer(l.id) || layouts.has(l.id as number) || !maps.has(l.gameMapId as string) ||
        !GAME_MODES.includes(l.mode as never) || !text(l.name) || !text(l.displayName) ||
        !text(l.remarks) || !Number.isFinite(l.sort) || !Array.isArray(l.legacyNames) || !l.legacyNames.every(text) ||
        !object(l.floorImages) || !object(l.floorImages.full) || !url(l.floorImages.full.url) || !Array.isArray(l.entrances)) return false;
    layouts.add(l.id as number);
    for (const [floor, asset] of Object.entries(l.floorImages)) {
      if (!FLOOR_ORDER.includes(floor as FloorType) || !object(asset) || !url(asset.url)) return false;
    }
    const entrances = new Set<string>();
    for (const e of l.entrances) {
      if (!object(e) || !text(e.id) || entrances.has(e.id) || !ENTRANCE_TYPES.includes(e.type as never) ||
          !text(e.typeLabel) || !DIRECTIONS_V2.includes(e.direction as never) || !text(e.directionLabel) ||
          !url(e.imageUrl) || !url(e.thumbUrl) ||
          (e.passage !== undefined && !PASSAGES_V2.includes(e.passage as never)) ||
          (e.passageLabel !== undefined && !text(e.passageLabel))) return false;
      entrances.add(e.id);
    }
    if (l.floorRegions !== undefined) {
      const r = l.floorRegions;
      if (!object(r) || r.sourceUrl !== l.floorImages.full.url || !integer(r.imageWidth) || !integer(r.imageHeight) ||
          (r.imageWidth as number) <= 0 || (r.imageHeight as number) <= 0 || !object(r.regions)) return false;
      for (const [floor, rect] of Object.entries(r.regions)) {
        if (floor === "full" || !FLOOR_ORDER.includes(floor as FloorType) || l.floorImages[floor] ||
            !validPixelRect(rect, r.imageWidth as number, r.imageHeight as number)) return false;
      }
    }
  }
  return true;
}

export function isPublicMapConfigV5(value: unknown): value is PublicMapConfigV5 {
  if (!object(value) || value.schemaVersion !== 5 || !isPublicMapConfigV4({ ...value, schemaVersion: 4 })) return false;
  const config = value as unknown as PublicMapConfigV5;
  const maps = new Map(config.gameMaps.map(map => [map.id, map]));
  for (const map of config.gameMaps) {
    if (!object(map.enabledEntrances) || !GAME_MODES.every(mode => {
      const types = map.enabledEntrances[mode];
      return Array.isArray(types) && new Set(types).size === types.length && types.every(type => ENTRANCE_TYPES.includes(type));
    }) || !GAME_MODES.some(mode => map.enabledEntrances[mode].length)) return false;
  }
  return config.layouts.every(layout => layout.entrances.length > 0 && new Set(layout.entrances.map(e => e.type)).size === layout.entrances.length &&
    layout.entrances.every(e => maps.get(layout.gameMapId)!.enabledEntrances[layout.mode].includes(e.type)));
}

export interface FloorSource {
  url: string;
  region?: PixelRect;
  imageWidth?: number;
  imageHeight?: number;
  overlayUrl?: string;
  rasterUrl?: string;
  isSvg?: boolean;
  viewBox?: string;
  orientation?: ViewportOrientation;
  hasRoute?: boolean;
}

export function resolveViewportOrientation(width: number, height: number, current?: ViewportOrientation): ViewportOrientation {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return current ?? "horizontal";
  if (width >= height * 1.05) return "horizontal";
  if (height >= width * 1.05) return "vertical";
  return current ?? (width >= height ? "horizontal" : "vertical");
}

function floorView(layout: Pick<PublicLayoutV6, "presentation">, floor: string, preferred: ViewportOrientation = "horizontal") {
  const full = layout.presentation?.full;
  let orientation: ViewportOrientation | undefined;
  if (floor === "full" && full) {
    orientation = full[preferred] ? preferred : preferred === "horizontal" ? "vertical" : "horizontal";
  }
  const view = floor === "full" ? orientation && full?.[orientation] : layout.presentation?.floors?.[floor];
  return { view, orientation };
}

export function availableRoutes(
  layout: Pick<PublicLayoutV6, "presentation">, floor: string, orientation?: ViewportOrientation,
): RouteChoice[] {
  const { view } = floorView(layout, floor, orientation);
  const choices = view?.routes?.map(({ routeId, name }) => ({ routeId, name })) ?? [];
  if (view?.routeSvgUrl) choices.unshift({ routeId: "legacy", name: "默认路线" });
  return choices;
}

/** Region coordinates always refer to the original image, never CSS/rpx pixels. */
export function resolveFloorSource(
  layout: Pick<PublicLayoutV6, "floorImages" | "floorRegions" | "presentation">,
  floor: string,
  options?: { orientation?: ViewportOrientation; preferRaster?: boolean; routeId?: string | null },
): FloorSource | undefined {
  const { view, orientation } = floorView(layout, floor, options?.orientation);
  if (view?.svgUrl) {
    const routeId = options?.routeId;
    const legacy = !!view.routeSvgUrl && (routeId === undefined || routeId === "legacy");
    const selectedId = routeId === undefined && !legacy ? view.routes?.[0]?.routeId : routeId;
    const route = selectedId ? view.routes?.find(r => r.routeId === selectedId) : undefined;
    const overlayUrl = legacy ? view.routeSvgUrl : route?.routeSvgUrl;
    // 旧槽位的位图已画入路线，隐藏时只能使用纯 SVG 底图。
    const rasterUrl = route?.rasterUrl ?? (legacy || !view.routeSvgUrl ? view.rasterUrl : undefined);
    const hasRoute = Boolean(overlayUrl);
    return options?.preferRaster && rasterUrl
      ? { url: rasterUrl, imageWidth: view.rasterWidth, imageHeight: view.rasterHeight, isSvg: false, orientation, hasRoute }
      : { url: view.svgUrl, rasterUrl, overlayUrl, imageWidth: view.logicalWidth,
          imageHeight: view.logicalHeight, viewBox: view.viewBox, isSvg: true, orientation, hasRoute };
  }
  const regions = layout.floorRegions;
  const region = floor === "full" ? undefined : regions?.regions[floor];
  if (region && regions) return {
    url: regions.sourceUrl, region, imageWidth: regions.imageWidth, imageHeight: regions.imageHeight,
  };
  const asset = layout.floorImages[floor];
  if (!asset) return undefined;
  return floor === "full" && regions
    ? { url: asset.url, imageWidth: regions.imageWidth, imageHeight: regions.imageHeight }
    : { url: asset.url };
}
