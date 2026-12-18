import { validId, type Layout } from "@idv-map/shared/dynamic";
import type { ViewSlot } from "./svgTools";
import { arrowTips, check, drawPortal, drawPortalBadge, drawRouteItem, object, range, readPortal, readRoom, readRouteDocument, readRouteItem,
  type Direction, type LegacyRouteItem, type Point, type PortalEndpoint, type RouteItem, type RoutePortal } from "./routeGeometryItems";
import { sanitizeSvg } from "../../../packages/shared/src/svg-layout-sanitizer";

export type { Direction, RouteItem } from "./routeGeometryItems";
export interface RoutePanel { floorId: string; x: number; y: number; width: number; height: number }
export interface RouteSheet { width: number; height: number; viewBox: string; panels: RoutePanel[] }
export type RouteSheets = Partial<Record<Direction, RouteSheet>>;
export interface RouteMapping {
  confirmed: true;
  sourceLayoutId: string;
  sourceRevision: string;
  targetLayoutId: number;
  floorMap: Record<string, string>;
  routeId: string;
}
export interface LocalRouteItem { floorId: string; item: RouteItem }
export interface RouteReview { index: number; reason: "text" | "outside-or-crossing" | "ambiguous" }
export interface LayeredRouteProject {
  format: "layered-route";
  version: 1;
  name: string;
  binding: RouteMapping;
  sourceSheet: RouteSheet;
  source: { version: 1 | 2; sha256: string; originalText: string };
  items: LocalRouteItem[];
  links?: RoutePortal[];
  review: RouteReview[];
  originalSlot: ViewSlot;
}
export interface RouteGeometryView {
  slot: ViewSlot;
  width: number;
  height: number;
  viewBox: string;
  shapes: string;
  svg: Blob;
}

const zeroBox = (width: number, height: number) => `0 0 ${width} ${height}`;
const sha256 = async (blob: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
  n => n.toString(16).padStart(2, "0")).join("");
const directions: Direction[] = ["horizontal", "vertical"];

// 仅在工具链边界加前缀；来源清单中的原始拼写参与输入摘要。
export function toolchainFloorMap(floors: readonly { sourceId: string; floorId: string }[]) {
  const entries = floors.map(({ sourceId, floorId }) =>
    [/^-?\d+$/.test(sourceId) ? "floor_" + sourceId : sourceId, floorId] as const);
  check(new Set(entries.map(([source]) => source)).size === entries.length &&
    new Set(entries.map(([, target]) => target)).size === entries.length, "来源和目标楼层需要逐层唯一映射");
  return Object.fromEntries(entries);
}

function validateSheet(sheet: RouteSheet) {
  check(object(sheet) && range(sheet.width, 1, 1e7) && range(sheet.height, 1, 1e7) &&
    sheet.viewBox === zeroBox(sheet.width, sheet.height), "排版必须使用原大小、零原点的 viewBox");
  check(Array.isArray(sheet.panels) && sheet.panels.length > 0 && sheet.panels.length <= 500, "缺少有效楼层面板");
  const ids = new Set<string>();
  for (const p of sheet.panels) {
    check(object(p) && validId(p.floorId) && !ids.has(p.floorId) &&
      range(p.width, 1, sheet.width) && range(p.height, 1, sheet.height) &&
      range(p.x, 0, sheet.width - p.width) && range(p.y, 0, sheet.height - p.height), "楼层面板越界、重复或尺寸无效");
    ids.add(p.floorId);
  }
}

function validateMapping(binding: RouteMapping, sheet: RouteSheet, sourceId: string) {
  check(object(binding) && binding.confirmed === true && sourceId === binding.sourceLayoutId &&
    typeof binding.sourceRevision === "string" && binding.sourceRevision.trim() && binding.sourceRevision.length <= 200 &&
    Number.isSafeInteger(binding.targetLayoutId) && binding.targetLayoutId > 0 &&
    validId(binding.routeId) && binding.routeId !== "legacy" && object(binding.floorMap), "请明确确认来源版次、布局及路线 ID");
  const ids = Object.values(binding.floorMap);
  check(ids.every(validId) && ids.length === sheet.panels.length && new Set(ids).size === ids.length &&
    sheet.panels.every(p => /^floor_-?\d+$/.test(p.floorId) && Object.hasOwn(binding.floorMap, p.floorId)), "工具链和站内楼层需要逐层唯一映射");
}

function offset(item: LegacyRouteItem, dx: number, dy: number): LegacyRouteItem {
  if (item.kind === "line") return { ...item, points: item.points.map(p => ({ x: p.x + dx, y: p.y + dy })) };
  return { ...item, x: item.x + dx, y: item.y + dy };
}

function envelope(item: Exclude<LegacyRouteItem, { kind: "text" }>) {
  const points = item.kind === "line" ? [...item.points, ...arrowTips(item)] : [item];
  const margin = (item.kind === "line" ? item.width : item.size) / 2;
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return { left: Math.min(...xs) - margin, right: Math.max(...xs) + margin,
    top: Math.min(...ys) - margin, bottom: Math.max(...ys) + margin };
}

function splitSource(doc: Awaited<ReturnType<typeof readRouteDocument>>, binding: RouteMapping, sheet: RouteSheet) {
  const full = doc.floor === "all";
  if (doc.floors) check(doc.floors.length === sheet.panels.length && doc.floors.every((id, i) => id === sheet.panels[i]?.floorId),
    "工程与底图的楼层清单或排列顺序不同");
  const floor = sheet.panels.find(p => p.floorId === doc.floor);
  const frame = full ? sheet : floor;
  check(frame && frame.width === doc.width && frame.height === doc.height, "源工程与已确认布局的楼层或尺寸不符");
  const panels = floor ? [{ ...floor, x: 0, y: 0 }] : sheet.panels;
  const items: LocalRouteItem[] = [];
  const links: RoutePortal[] = [];
  const review: RouteReview[] = [];
  doc.items.forEach((item, index) => {
    if (item.kind === "roomHighlight") {
      const panel = panels.find(p => p.floorId === item.floor);
      check(panel, "特殊房间引用未知楼层");
      items.push({ floorId: binding.floorMap[panel.floorId], item: readRoom(item, panel.width, panel.height) });
      return;
    }
    if (item.kind === "portalLink") {
      check(full, "跨层联通需要全图工程");
      validatePortalPanels(item, panels);
      links.push(item);
      return;
    }
    if (item.kind === "text") {
      if (doc.version !== 2 || !item.floor) {
        review.push({ index, reason: "text" });
        return;
      }
      const panel = panels.find(p => p.floorId === item.floor);
      check(panel && range(item.x, 0, panel.width) && range(item.y, 0, panel.height), "文字越界或来源楼层未知");
      items.push({ floorId: binding.floorMap[panel.floorId], item });
      return;
    }
    const b = envelope(item);
    const hit = panels.filter(p => b.right >= p.x && b.left <= p.x + p.width && b.bottom >= p.y && b.top <= p.y + p.height);
    const owner = hit.find(p => b.left >= p.x && b.right <= p.x + p.width && b.top >= p.y && b.bottom <= p.y + p.height);
    if (owner && hit.length === 1) {
      items.push({ floorId: binding.floorMap[owner.floorId], item: offset(item, -owner.x, -owner.y) });
    } else {
      review.push({ index, reason: owner ? "ambiguous" : "outside-or-crossing" });
    }
  });
  const originalSlot: ViewSlot = full ? `full:${doc.direction}` : `floor:${binding.floorMap[doc.floor]}`;
  return { items, ...(links.length ? { links } : {}), review, originalSlot };
}

function validatePortalPanels(link: RoutePortal, panels: RoutePanel[]) {
  for (const endpoint of [link.from, link.to]) {
    const panel = panels.find(p => p.floorId === endpoint.floor);
    check(panel && range(endpoint.x, 0, panel.width) && range(endpoint.y, 0, panel.height), "跨层联通端点越界或楼层未知");
  }
}

export async function migrateRouteProject(file: Blob, binding: RouteMapping, sourceSheet: RouteSheet): Promise<LayeredRouteProject> {
  const doc = await readRouteDocument(file);
  validateSheet(sourceSheet);
  validateMapping(binding, sourceSheet, doc.id);
  const geometry = splitSource(doc, binding, sourceSheet);
  // 保留 UTF-8 BOM 与换行，重开原工程时须恢复相同字节。
  const originalText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  return { format: "layered-route", version: 1, name: doc.name,
    binding: JSON.parse(JSON.stringify(binding)), sourceSheet: JSON.parse(JSON.stringify(sourceSheet)),
    source: { version: doc.version, sha256: await sha256(file), originalText }, ...geometry };
}

export async function exportOriginalRoute(project: LayeredRouteProject): Promise<Blob> {
  check((project.source?.version === 1 || project.source?.version === 2) && typeof project.source.originalText === "string", "缺少工具链原工程");
  const file = new Blob([project.source.originalText], { type: "application/json" });
  check(file.size <= 16 * 1024 * 1024 && await sha256(file) === project.source.sha256, "原工程摘要不符");
  return file;
}

async function verifiedProject(input: LayeredRouteProject) {
  check(object(input) && input.format === "layered-route" && input.version === 1 &&
    typeof input.name === "string" && input.name.trim() && input.name.length <= 72, "分层工程版本或名称无效");
  const doc = await readRouteDocument(await exportOriginalRoute(input));
  check(doc.version === input.source.version, "原工程版本不符");
  validateSheet(input.sourceSheet);
  validateMapping(input.binding, input.sourceSheet, doc.id);
  const source = splitSource(doc, input.binding, input.sourceSheet);
  check(input.originalSlot === source.originalSlot && Array.isArray(input.review) && input.review.length === source.review.length &&
    source.review.every((r, i) => r.index === input.review[i]?.index && r.reason === input.review[i]?.reason), "原视图待审状态不符");
  check(Array.isArray(input.items) && input.items.length <= 500, "路线标注超出限制");
  const floors = siteFloors(input);
  const items = await Promise.all(input.items.map(async entry => {
    const floor = floors.get(entry?.floorId);
    check(floor, "编辑标注引用未知站内楼层");
    const item = entry.item?.kind === "roomHighlight" ? readRoom(entry.item, floor.width, floor.height)
      : await readRouteItem(entry.item, floor.width, floor.height);
    if (item.kind === "roomHighlight") check(input.binding.floorMap[item.floor] === entry.floorId, "特殊房间的来源与目标楼层不符");
    if (item.kind === "text" && item.floor) check(doc.version === 2 && input.binding.floorMap[item.floor] === entry.floorId, "文字的来源与目标楼层不符");
    return { floorId: entry.floorId, item };
  }));
  check(input.links === undefined || (doc.version === 2 && Array.isArray(input.links) && input.links.length <= 500), "跨层联通数量无效");
  const links = input.links?.map(readPortal);
  check(items.length + (links?.length ?? 0) <= 500, "路线标注超出限制");
  links?.forEach(link => validatePortalPanels(link, input.sourceSheet.panels));
  return { ...input, items, ...(links ? { links } : {}), review: source.review };
}

function siteFloors(project: LayeredRouteProject) {
  return new Map(project.sourceSheet.panels.map(panel => [project.binding.floorMap[panel.floorId], panel]));
}

export async function exportLayeredRoute(project: LayeredRouteProject) {
  const file = new Blob([JSON.stringify(await verifiedProject(project))], { type: "application/json" });
  check(file.size <= 64 * 1024 * 1024, "分层工程过大");
  return file;
}

export async function openLayeredRoute(file: Blob): Promise<LayeredRouteProject> {
  check(file.size <= 64 * 1024 * 1024, "分层工程过大");
  return verifiedProject(JSON.parse(await file.text()));
}

function makeView(slot: ViewSlot, width: number, height: number, shapes: string): RouteGeometryView {
  const viewBox = zeroBox(width, height);
  const svg = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}"><g id="route-annotations">${shapes}</g></svg>`], { type: "image/svg+xml" });
  check(svg.size <= 2 * 1024 * 1024, "路线图层超过 2 MiB");
  return { slot, width, height, viewBox, shapes, svg };
}

function portalPoints(link: RoutePortal, dir: Direction, sheet: RouteSheet, panels: Map<string, RoutePanel>) {
  const from = panels.get(link.from.floor), to = panels.get(link.to.floor);
  check(from && to, "目标方向缺少跨层联通所需楼层");
  const absolute = (p: PortalEndpoint, panel: RoutePanel) => ({ x: p.x + panel.x, y: p.y + panel.y });
  const a = absolute(link.from, from), b = absolute(link.to, to);
  const same = (p: Point, q: Point) => p.x === q.x && p.y === q.y;
  const override = link.directionRoutes?.[dir];
  if (override && same(override[0], a) && same(override.at(-1)!, b) &&
      override.every(p => range(p.x, 0, sheet.width) && range(p.y, 0, sheet.height))) return override;
  const [axis, cross] = dir === "horizontal" ? ["x", "y"] as const : ["y", "x"] as const;
  const length = (p: RoutePanel) => dir === "horizontal" ? p.width : p.height;
  const span = dir === "horizontal" ? sheet.height : sheet.width;
  const forward = a[axis] < b[axis];
  const exit = from[axis] + (forward ? length(from) + 8 : -8);
  const entry = to[axis] + (forward ? -8 : length(to) + 8);
  const lane = a[cross] + b[cross] < span ? 8 : span - 8;
  const point = (u: number, v: number) => dir === "horizontal" ? {x:u,y:v} : {x:v,y:u};
  const neighboring = !sheet.panels.some(p => p !== from && p !== to &&
    p[axis] > Math.min(from[axis], to[axis]) && p[axis] < Math.max(from[axis], to[axis]));
  const middle = (exit + entry) / 2;
  const points = neighboring
    ? [a, point(middle,a[cross]), point(middle,b[cross]), b]
    : [a, point(exit,a[cross]), point(exit,lane), point(entry,lane), point(entry,b[cross]), b];
  return points.filter((p, i) => !i || !same(p, points[i-1]));
}

export async function drawSourceRoute(doc: Awaited<ReturnType<typeof readRouteDocument>>, sheet?: RouteSheet) {
  const byFloor = new Map(sheet?.panels.map(panel => [panel.floorId, panel]));
  const shapes = await Promise.all(doc.items.map(item => {
    if (item.kind === "portalLink") {
      check(sheet && doc.floor === "all", "跨层联通工程请通过分层路线批量导入");
      validatePortalPanels(item, sheet.panels);
      return drawPortal(portalPoints(item, doc.direction, sheet, byFloor));
    }
    if (item.kind !== "roomHighlight" && !(item.kind === "text" && item.floor)) return drawRouteItem(item);
    const panel = item.floor ? byFloor.get(item.floor) : undefined;
    check(doc.floor === item.floor || (doc.floor === "all" && panel), "带楼层标注的全图工程请通过分层路线批量导入");
    const frame = panel ?? doc;
    if (item.kind === "text") check(range(item.x, 0, frame.width) && range(item.y, 0, frame.height), "文字越界");
    return drawRouteItem(item, frame).then(svg => doc.floor === "all" && panel
      ? `<g transform="translate(${panel.x} ${panel.y})">${svg}</g>` : svg);
  }));
  return shapes.join("");
}

export async function deriveRouteViews(input: LayeredRouteProject, sheets: RouteSheets) {
  const project = await verifiedProject(input);
  const portalLinks = project.links ?? [];
  const floors = siteFloors(project);
  const views: RouteGeometryView[] = [];
  const retainedSlot = project.review.length ? project.originalSlot : null;
  if (retainedSlot) return { views, retainedSlot, review: project.review };
  const shapes = await Promise.all(project.items.map(async e =>
    ({ floorId: e.floorId, svg: await drawRouteItem(e.item, floors.get(e.floorId)) })));
  for (const [id, floor] of floors) {
    const badges = portalLinks.flatMap(link => [[link.from, link.to], [link.to, link.from]] as const)
      .filter(([here]) => project.binding.floorMap[here.floor] === id)
      .map(([here, there]) => drawPortalBadge(here, Number(there.floor.slice(6)) > Number(here.floor.slice(6))));
    const markup = shapes.filter(s => s.floorId === id).map(s => s.svg).concat(badges).join("");
    if (markup) views.push(makeView(`floor:${id}`, floor.width, floor.height, markup));
  }
  for (const dir of directions) {
    const sheet = sheets[dir];
    if (!sheet) continue;
    validateSheet(sheet);
    check(sheet.panels.every(p => {
      const f = floors.get(p.floorId);
      return f && f.width === p.width && f.height === p.height;
    }), "目标排版楼层或尺寸与映射不符");
    check(sheet.panels.every((p, i) => sheet.panels.slice(i + 1).every(q =>
      p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y)), "目标排版面板重叠，请复核该方向");
    if (!shapes.length && !portalLinks.length) continue;
    const panels = new Map(sheet.panels.map(p => [p.floorId, p]));
    const used = new Set(shapes.map(s => s.floorId));
    check([...used].every(id => panels.has(id)), "目标方向缺少有路线的楼层，请保留原视图");
    const clips = sheet.panels.filter(p => used.has(p.floorId)).map(p =>
      `<clipPath id="route-panel-${p.floorId}"><rect width="${p.width}" height="${p.height}"/></clipPath>`).join("");
    const body = shapes.map(s => {
      const p = panels.get(s.floorId)!;
      return `<g transform="translate(${p.x},${p.y})" clip-path="url(#route-panel-${p.floorId})">${s.svg}</g>`;
    }).join("");
    const sourcePanels = new Map(project.sourceSheet.panels.map(p => [p.floorId, panels.get(project.binding.floorMap[p.floorId])!]));
    const links = portalLinks.map(link => drawPortal(portalPoints(link, dir, sheet, sourcePanels))).join("");
    views.push(makeView(`full:${dir}`, sheet.width, sheet.height,
      `<defs>${clips}</defs>${body}${links ? `<g id="route-portal-links">${links}</g>` : ""}`));
  }
  if (project.source.version === 2) {
    for (const view of views) {
      const cleaned = sanitizeSvg(new Uint8Array(await view.svg.arrayBuffer()));
      view.svg = new Blob([new Uint8Array(cleaned.bytes)], { type: "image/svg+xml" });
    }
  }
  return { views, retainedSlot, review: project.review };
}

export async function routeGeometryBaseline(layout: Layout, version: number, project: LayeredRouteProject, sheets: RouteSheets) {
  check(layout.id === project.binding.targetLayoutId && Number.isSafeInteger(version), "布局身份或配置版本无效");
  return sha256(new Blob([JSON.stringify([layout, version, project, sheets])]));
}
