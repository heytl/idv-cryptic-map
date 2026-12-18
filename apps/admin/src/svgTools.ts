import type { Layout, ViewportOrientation } from "@idv-map/shared/dynamic";
import { THUMB_WIDTH } from "./imageTools";

const INVALID_SVG = "文件不是有效的地图矢量图，请重新从工具导出后上传";
export const COMPATIBLE_IMAGE_ERROR = "生成多端兼容显示图失败，请重试上传（如持续失败，请刷新页面后再试）";
export const MAP_IMAGE_BACKGROUND = "#151d23";
const SVG_MIME = "image/svg+xml";

export async function isSvgFile(file: File | Blob): Promise<boolean> {
  const header = await file.slice(0, 512).text();
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return false;
  return file.type === SVG_MIME || ("name" in file && /\.svg$/i.test(file.name)) ||
    /^(?:<svg(?=[\s/>])|<\?xml\b|<!--)/i.test(header.trimStart());
}

export type SvgRole = "base_map" | "pure_route" | "merged_route_map";
export interface SvgInspection {
  viewBox: string;
  logicalWidth: number;
  logicalHeight: number;
  ratio: number;
  hasRouteAnnotations: boolean;
  hasMapTerrain: boolean;
  role: SvgRole;
}

const BOX_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function pixels(value?: string) {
  const number = value?.trim().replace(/px$/i, "") ?? "";
  return BOX_NUMBER.test(number) ? Number(number) : NaN;
}
function readAttributes(tag: string) {
  return new Map(Array.from(tag.matchAll(/(?:^|\s)([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
    match => [match[1], match[2] ?? match[3]]));
}

export function inspectSvgText(text: string, filename = ""): SvgInspection {
  const markup = text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g, "");
  const root = markup.trimStart().match(/^<svg(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/);
  if (!root) throw new Error(INVALID_SVG);
  const attributes = readAttributes(root[0]);
  const rawBox = attributes.get("viewBox");
  const box = rawBox === undefined
    ? [0, 0, pixels(attributes.get("width")), pixels(attributes.get("height"))]
    : rawBox.trim().split(/\s*,\s*|\s+/).map(part => BOX_NUMBER.test(part) ? Number(part) : NaN);
  const [, , logicalWidth, logicalHeight] = box;
  const ratio = logicalWidth / logicalHeight;
  if (box.length !== 4 || !box.every(Number.isFinite) || logicalWidth <= 0 || logicalHeight <= 0 ||
      !Number.isFinite(ratio) || ratio <= 0) throw new Error(INVALID_SVG);

  let hasRouteAnnotations = false;
  let hasMapTerrain = false;
  let terrainShapes = 0;
  const contexts: { name: string; inRoute: boolean; inDefs: boolean }[] = [];
  let started = false;
  for (const [tag, name] of markup.matchAll(/<\/?([\w:.-]+)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/g)) {
    if (tag.startsWith("</")) {
      if (contexts.pop()?.name !== name) throw new Error(INVALID_SVG);
      continue;
    }
    const parent = contexts.at(-1);
    if (started && !parent) throw new Error(INVALID_SVG);
    started = true;
    const attrs = readAttributes(tag);
    const id = attrs.get("id") ?? "";
    const isRouteRoot = id === "route-annotations";
    hasRouteAnnotations ||= isRouteRoot;
    const href = attrs.get("href") ?? attrs.get("xlink:href") ?? "";
    const inRoute = isRouteRoot || Boolean(parent?.inRoute) || /^(?:route|arrow)[-_]/i.test(id) ||
      /^#(?:route|arrow)[-_]/i.test(href);
    const inDefs = name === "defs" || Boolean(parent?.inDefs);
    if (!tag.endsWith("/>")) contexts.push({ name, inRoute, inDefs });
    if (inRoute) continue;
    hasMapTerrain ||= attrs.has("data-kind") || id === "floor" || /floor0_|#3c404e|#5a5046/i.test(tag);
    if (!inDefs && (name === "use" || name === "path")) terrainShapes++;
  }
  if (contexts.length) throw new Error(INVALID_SVG);
  hasMapTerrain ||= terrainShapes >= 16;
  const role = hasMapTerrain && hasRouteAnnotations ? "merged_route_map"
    : !hasMapTerrain && (hasRouteAnnotations || /路线|route/i.test(filename)) ? "pure_route"
    : "base_map";
  return { viewBox: box.join(" "), logicalWidth, logicalHeight, ratio, hasRouteAnnotations, hasMapTerrain, role };
}

type FullSlot = `full:${ViewportOrientation}`;
export type ViewSlot = FullSlot | `floor:${string}`;
export const FULL_SLOTS = ["full:horizontal", "full:vertical"] as const;
export const floorSlot = (id: string): ViewSlot => `floor:${id}`;
export const isFullSlot = (slot: ViewSlot): slot is FullSlot => slot.startsWith("full:");
export const slotOrientation = (slot: FullSlot): ViewportOrientation =>
  slot === "full:horizontal" ? "horizontal" : "vertical";
export const fullSlotLabel = (slot: FullSlot) => slot === "full:horizontal" ? "横屏全图" : "竖屏全图";
export const otherFullSlot = (slot: FullSlot): FullSlot =>
  slot === "full:horizontal" ? "full:vertical" : "full:horizontal";
export function getVectorView(presentation: Layout["presentation"], slot: ViewSlot) {
  if (isFullSlot(slot)) return presentation?.full?.[slotOrientation(slot)];
  const floors = presentation?.floors;
  const id = slot.slice(6);
  return floors && Object.hasOwn(floors, id) ? floors[id] : undefined;
}
export function hasVectorViews(presentation: Layout["presentation"]) {
  return Boolean(presentation?.full?.horizontal || presentation?.full?.vertical ||
    Object.keys(presentation?.floors ?? {}).length);
}

export interface BatchContext extends Pick<Layout, "presentation" | "floorImages" | "floorRegions"> {
  configuredFloors: readonly { id: string; name: string }[];
}
export function slotLabel(slot: ViewSlot, floors: BatchContext["configuredFloors"]) {
  return isFullSlot(slot) ? fullSlotLabel(slot) : floors.find(floor => floorSlot(floor.id) === slot)?.name ?? slot.slice(6);
}

const CHINESE_DIGITS = "零一二三四五";
function floorNumber(name: string): number | undefined {
  const basement = name.match(/(?:^|[^a-z0-9])basement(\d*)(?![a-z0-9])/i);
  if (basement) return -Number(basement[1] || 1);
  const latin = name.match(/(?:^|[^a-z0-9])(?:floor[_ ]?(-?\d+)|([bf])[_ -]?(\d+))(?![a-z0-9])/i);
  if (latin) return latin[1] ? Number(latin[1]) : Number(latin[3]) * (latin[2].toLowerCase() === "b" ? -1 : 1);
  const cn = name.match(/(负|地下)\s*([一二三四五1-5])(?:楼|层)?|([一二三四五1-5])\s*(?:楼|层)/);
  if (!cn) return undefined;
  const digit = cn[2] ?? cn[3];
  return (Number(digit) || CHINESE_DIGITS.indexOf(digit)) * (cn[1] ? -1 : 1);
}

export function orientationSuggestion(slot: ViewSlot, ratio: number): FullSlot | undefined {
  if (slot === "full:horizontal" && ratio < 0.85) return "full:vertical";
  if (slot === "full:vertical" && ratio > 1.18) return "full:horizontal";
}
export const ratioDeviation = (routeRatio: number, baseRatio: number) => Math.abs(routeRatio / baseRatio - 1);
export const ratiosMatch = (routeRatio: number, baseRatio: number) =>
  ratioDeviation(routeRatio, baseRatio) <= 0.02 + Number.EPSILON;
export function bestRatioSlot(ratio: number, bases: ReadonlyMap<ViewSlot, number>): ViewSlot | undefined {
  const matches = [...bases].filter(([, baseRatio]) => ratiosMatch(ratio, baseRatio))
    .sort((a, b) => ratioDeviation(ratio, a[1]) - ratioDeviation(ratio, b[1]));
  if (matches.length > 1 && Math.abs(ratioDeviation(ratio, matches[0][1]) -
      ratioDeviation(ratio, matches[1][1])) <= Number.EPSILON) return undefined;
  return matches[0]?.[0];
}

type BatchIssue = "invalid_svg" | "non_svg_in_batch" | "unmatched_floor" | "orientation_mismatch" |
  "merged_route_map" | "route_reassigned" | "route_ratio_mismatch" | "duplicate_target";
export interface BatchFile {
  filename: string;
  isSvg: boolean;
  inspection?: SvgInspection;
  note?: string;
}
export interface BatchRow extends BatchFile {
  index: number;
  target: ViewSlot | null;
  issues: { code: BatchIssue; message: string }[];
  willOverwrite: boolean;
}

function inferSlot(filename: string, ratio: number, floors: BatchContext["configuredFloors"]): ViewSlot | null {
  if (/horizontal|横向|横版|横屏/i.test(filename)) return "full:horizontal";
  if (/vertical|竖向|竖版|竖屏/i.test(filename)) return "full:vertical";
  if (/(?:^|[^a-z0-9])all(?![a-z0-9])|全图|全楼层/i.test(filename))
    return ratio >= 1 ? "full:horizontal" : "full:vertical";
  const number = floorNumber(filename);
  if (number === undefined) return null;
  const floor = floors.find(floor => (floorNumber(floor.name) ?? floorNumber(floor.id)) === number);
  return floor ? floorSlot(floor.id) : null;
}

export const isRouteRow = (file: BatchFile) => file.inspection?.role === "pure_route";
export const batchTargetKey = (file: BatchFile, slot: ViewSlot) => `${isRouteRow(file) ? "route" : "base"}:${slot}`;
export function willReplaceSlot(context: BatchContext, slot: ViewSlot, isRoute: boolean) {
  const view = getVectorView(context.presentation, slot);
  if (isRoute) return Boolean(view?.routeSvgKey);
  if (isFullSlot(slot)) return Boolean(view || (!context.presentation?.full && context.floorImages.full));
  const id = slot.slice(6);
  return Boolean(view || context.floorImages[id] || context.floorRegions?.regions[id]);
}

export function classifyBatchFiles(files: readonly BatchFile[], context: BatchContext) {
  const slots = [...FULL_SLOTS, ...context.configuredFloors.map(floor => floorSlot(floor.id))];
  const nonSvgMessage = hasVectorViews(context.presentation)
    ? "地图底图仅支持矢量文件；普通入口图请在下方“入口选项图”上传"
    : "普通图片请单独在对应位置上传";
  const baseRatios = new Map<ViewSlot, number>();
  for (const slot of slots) {
    const view = getVectorView(context.presentation, slot);
    if (view) baseRatios.set(slot, view.logicalWidth / view.logicalHeight);
  }
  const rows = files.map<BatchRow>((file, index) => {
    const row: BatchRow = { ...file, index, target: null, issues: [], willOverwrite: false };
    if (!file.inspection) {
      row.issues.push(file.isSvg
        ? { code: "invalid_svg", message: file.note ?? INVALID_SVG }
        : { code: "non_svg_in_batch", message: nonSvgMessage });
      return row;
    }
    const { ratio, role } = file.inspection;
    row.target = inferSlot(file.filename, ratio, context.configuredFloors);
    if (row.target) {
      const suggested = orientationSuggestion(row.target, ratio);
      if (suggested) {
        row.target = suggested;
        row.issues.push({ code: "orientation_mismatch", message: `画面比例更适合「${fullSlotLabel(suggested)}」，已自动推荐` });
      }
    }
    if (role === "merged_route_map") row.issues.push({ code: "merged_route_map", message: "此文件已合并底图与路线，不能作为纯路线叠加" });
    if (!row.target && role !== "pure_route") row.issues.push({ code: "unmatched_floor", message: "未识别到对应楼层，请手动选择" });
    return row;
  });
  for (const row of rows) {
    if (row.target && row.inspection && !isRouteRow(row)) baseRatios.set(row.target, row.inspection.ratio);
  }
  const targets = new Map<string, BatchRow[]>();
  for (const row of rows) {
    if (!row.inspection) continue;
    const isRoute = isRouteRow(row);
    if (isRoute) {
      const baseRatio = row.target ? baseRatios.get(row.target) : undefined;
      if (baseRatio === undefined || !ratiosMatch(row.inspection.ratio, baseRatio)) {
        row.target = bestRatioSlot(row.inspection.ratio, baseRatios) ?? null;
        row.issues.push(row.target
          ? { code: "route_reassigned", message: `比例与「${slotLabel(row.target, context.configuredFloors)}」一致，已自动改配` }
          : { code: "route_ratio_mismatch", message: "与当前底图比例不一致，叠加后可能错位，建议核对后重导" });
      }
    }
    if (!row.target) continue;
    row.willOverwrite = willReplaceSlot(context, row.target, isRoute);
    const key = batchTargetKey(row, row.target);
    const group = targets.get(key) ?? [];
    group.push(row);
    targets.set(key, group);
  }
  for (const group of targets.values()) {
    if (group.length < 2) continue;
    for (const row of group) row.issues.push({ code: "duplicate_target", message: "多个文件选中了同一位置，请保留其中一个或改选位置" });
  }
  const isLegacyToVectorMigration = !context.presentation?.full && Boolean(context.floorImages.full || context.floorRegions) &&
    rows.some(row => row.target && isFullSlot(row.target) && !isRouteRow(row));
  const autoPass = rows.length > 0 && !isLegacyToVectorMigration &&
    rows.every(row => row.target && !row.issues.length && !row.willOverwrite);
  return { rows, autoPass, isLegacyToVectorMigration };
}

export function boundedImageSize(width: number, height: number, maxEdge = 4096, upscale = false) {
  const maxArea = 16_000_000;
  const scale = Math.min(upscale ? Infinity : 1, maxEdge / Math.max(width, height),
    Math.sqrt(maxArea / width / height));
  const imageWidth = Math.max(1, Math.round(width * scale));
  const imageHeight = Math.max(1, Math.round(height * scale));
  if (imageWidth * imageHeight <= maxArea) return { width: imageWidth, height: imageHeight };
  return { width: imageWidth, height: Math.floor(maxArea / imageWidth) };
}

export type SvgSource = Blob | string;
async function loadSvgImage(source: SvgSource): Promise<HTMLImageElement> {
  const blob = typeof source === "string" ? new Blob([source], { type: SVG_MIME }) : source.slice(0, source.size, SVG_MIME);
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function paintWebp(width: number, height: number, base: CanvasImageSource, route?: CanvasImageSource, transparent = false) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  if (!transparent) {
    ctx.fillStyle = MAP_IMAGE_BACKGROUND;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(base, 0, 0, width, height);
  if (route) ctx.drawImage(route, 0, 0, width, height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      canvas.width = canvas.height = 0;
      if (blob?.type === "image/webp") resolve(blob);
      else reject(new Error(COMPATIBLE_IMAGE_ERROR));
    }, "image/webp", 0.88);
  });
}

async function svgDimensions(source: SvgSource) {
  return inspectSvgText(typeof source === "string" ? source : await source.text());
}

export async function rasterizeVectorView(base: SvgSource, route?: SvgSource, geometry?: Pick<SvgInspection, "logicalWidth" | "logicalHeight">, target?: { width: number; height: number }, transparent = false) {
  try {
    const [size, baseImage, routeImage] = await Promise.all([
      geometry ?? svgDimensions(base), loadSvgImage(base), route ? loadSvgImage(route) : undefined,
    ]);
    const { width, height } = target ?? boundedImageSize(size.logicalWidth, size.logicalHeight);
    if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) || width * height > 16_000_000)
      throw new Error(COMPATIBLE_IMAGE_ERROR);
    return { blob: await paintWebp(width, height, baseImage, routeImage, transparent), width, height };
  } catch {
    throw new Error(COMPATIBLE_IMAGE_ERROR);
  }
}

export async function rasterizeEntranceSvg(source: SvgSource) {
  try {
    const [{ logicalWidth, logicalHeight }, image] = await Promise.all([svgDimensions(source), loadSvgImage(source)]);
    const { width, height } = boundedImageSize(logicalWidth, logicalHeight, 600, true);
    const thumbSize = boundedImageSize(THUMB_WIDTH, THUMB_WIDTH * logicalHeight / logicalWidth);
    const [imageBlob, thumbBlob] = await Promise.all([
      paintWebp(width, height, image), paintWebp(thumbSize.width, thumbSize.height, image),
    ]);
    return { image: imageBlob, thumb: thumbBlob, width, height };
  } catch {
    throw new Error(COMPATIBLE_IMAGE_ERROR);
  }
}
