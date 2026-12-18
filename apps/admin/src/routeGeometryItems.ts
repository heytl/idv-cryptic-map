export type Point = { x: number; y: number };
export type RouteLine = { kind: "line"; color: string; width: number; arrow: boolean; dash: "solid" | "dashed" | "dotted"; points: Point[];
  role?: "primary" | "secondary"; corner?: "miter" | "round"; arrowStyle?: "open" | "filled"; needsReview?: boolean };
type Marker = Point & { color: string; size: number };
export type RouteText = Marker & { kind: "text"; text: string; floor?: string; outlineColor?: string; outlineWidth?: number | null };
export type LegacyRouteItem = RouteLine | (Marker & { kind: "icon"; icon: string }) |
  RouteText;
export type Direction = "horizontal" | "vertical";
export type RouteRoom = { kind: "roomHighlight"; floor: string; owner: string; paths: Point[][]; label: string; labelPos: Point; fontSize?: number;
  labelColor?: string; labelOutlineColor?: string; labelOutlineWidth?: number };
export type PortalEndpoint = Point & { floor: string; owner?: string };
export type RoutePortal = { kind: "portalLink"; from: PortalEndpoint; to: PortalEndpoint; directionRoutes?: Partial<Record<Direction, Point[]>> };
export type RouteItem = LegacyRouteItem | RouteRoom;

export function check(condition: unknown, message = "路线工程内容无效"): asserts condition {
  if (!condition) throw new Error(message);
}
export const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const range = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const color = (v: unknown): v is string => typeof v === "string" && /^#[\da-f]{6}$/i.test(v);
const escapeText = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const glyphs: Record<string, string> = {
  pin: "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13Z M12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  flag: "M5 22V3h13l-3 5 3 5H5", star: "M12 2l3 6h7l-5 5 2 8-7-4-7 4 2-8-5-5h7Z",
  warning: "M12 3l10 18H2Z M12 9v5m0 3v1", stairs: "M2 21h5v-5h5v-5h5V6h5 M4 12l9-9m-5 0h5v5",
  target: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 8v8m-4-4h8",
  repair: "M20 3a6 6 0 0 1-7 8L5 21l-3-3 9-9a6 6 0 0 1 8-7l-4 4 2 2Z",
};

const at = (p: unknown, width: number, height: number): p is Point =>
  object(p) && range(p.x, 0, width) && range(p.y, 0, height);
const floorId = (v: unknown): v is string => typeof v === "string" && /^floor_-?\d+$/.test(v);
const ownerId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,80}$/.test(v);
const label = (v: unknown): v is string => typeof v === "string" && v.length <= 200 && !/[\u0000-\u001f]/.test(v);

export function readRoom(item: unknown, width: number, height: number): RouteRoom {
  check(object(item) && item.kind === "roomHighlight" && floorId(item.floor) && ownerId(item.owner) &&
    label(item.label) && at(item.labelPos, width, height) &&
    (item.fontSize === undefined || range(item.fontSize, 8, 120)) &&
    (item.labelColor === undefined || color(item.labelColor)) &&
    (item.labelOutlineColor === undefined || color(item.labelOutlineColor)) &&
    (item.labelOutlineWidth === undefined || range(item.labelOutlineWidth, 0, 40)) &&
    Array.isArray(item.paths) && item.paths.length > 0 && item.paths.length <= 64 &&
    item.paths.every(p => Array.isArray(p) && p.length >= 3 && p.length <= 512 && p.every(v => at(v, width, height))),
    "特殊房间归属、轮廓或标签无效");
  const { kind, floor, owner, paths, label: name, labelPos, fontSize, labelColor, labelOutlineColor, labelOutlineWidth } = item;
  return { kind, floor, owner, paths, label: name, labelPos, fontSize, labelColor, labelOutlineColor, labelOutlineWidth };
}

export function readPortal(item: unknown): RoutePortal {
  const endpoint = (v: unknown): v is PortalEndpoint => object(v) && floorId(v.floor) &&
    (v.owner === undefined || ownerId(v.owner)) && at(v, 1e7, 1e7);
  check(object(item) && item.kind === "portalLink" && endpoint(item.from) && endpoint(item.to) && item.from.floor !== item.to.floor,
    "跨层联通需要两个不同楼层的有效端点");
  const { kind, from, to } = item;
  const directionRoutes: RoutePortal["directionRoutes"] = {};
  if (item.directionRoutes !== undefined) {
    check(object(item.directionRoutes), "跨层线路方向无效");
    for (const [dir, points] of Object.entries(item.directionRoutes)) {
      check((dir === "horizontal" || dir === "vertical") && Array.isArray(points) && points.length >= 2 &&
        points.length <= 128 && points.every((p, i) => at(p, 1e7, 1e7) && (!i || points[i-1].x === p.x || points[i-1].y === p.y)),
        "跨层覆写必须为正交折线");
      directionRoutes[dir] = points;
    }
  }
  return { kind, from, to, directionRoutes };
}

export async function readRouteItem(item: unknown, width: number, height: number): Promise<LegacyRouteItem> {
  check(object(item) && color(item.color));
  const { color: ink, kind } = item;
  if (kind === "line") {
    const { width: weight, dash, arrow, points, role, corner, arrowStyle, needsReview } = item;
    check(range(weight, 1, 120) && typeof arrow === "boolean" &&
      (dash === "dashed" || dash === "dotted" || dash === "solid") &&
      Array.isArray(points) && points.length >= 2 && points.length <= 5000 && points.every(p => at(p, width, height)) &&
      (role === undefined || role === "primary" || role === "secondary") &&
      (corner === undefined || corner === "miter" || corner === "round") &&
      (arrowStyle === undefined || arrowStyle === "open" || arrowStyle === "filled") &&
      (needsReview === undefined || typeof needsReview === "boolean"));
    return { kind, color: ink, width: weight, dash, arrow, points: points.map(({ x, y }) => ({ x, y })), role, corner, arrowStyle, needsReview };
  }
  const { x, y, size } = item;
  check(range(x, 0, width) && range(y, 0, height) && range(size, 8, 300));
  if (kind === "text") {
    const { text, outlineWidth, outlineColor, floor } = item;
    check(typeof text === "string" && text.length <= 200 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) &&
      (outlineColor === undefined || color(outlineColor)) && (outlineWidth == null || range(outlineWidth, 0, 40)));
    check(floor === undefined || (floorId(floor) && label(text)), "文字楼层或内容无效");
    return { kind, color: ink, x, y, size, text, outlineColor, outlineWidth, ...(floor === undefined ? {} : { floor }) };
  }
  const { icon } = item;
  check(kind === "icon" && typeof icon === "string");
  if (!Object.hasOwn(glyphs, icon)) check(Object.hasOwn((await import("./routeIcons.json")).default, icon), "未知工具链图标");
  return { kind, color: ink, x, y, size, icon };
}

function lastShaftIndex(points: Point[]) {
  const end = points.at(-1)!;
  let index = points.length - 2;
  while (index >= 0 && points[index].x === end.x && points[index].y === end.y) index--;
  return index;
}

export function arrowTips(line: RouteLine): Point[] {
  if (!line.arrow) return [];
  const end = line.points[line.points.length - 1];
  const prev = line.points[lastShaftIndex(line.points)];
  if (!prev) return [];
  if (line.arrowStyle === "filled") {
    const distance = Math.hypot(end.x - prev.x, end.y - prev.y);
    const ux = (end.x - prev.x) / distance, uy = (end.y - prev.y) / distance;
    const length = Math.max(14, line.width * 3.25), half = length * .43;
    const x = end.x - length * ux, y = end.y - length * uy;
    return [{ x: x + half * uy, y: y - half * ux }, { x: x - half * uy, y: y + half * ux }];
  }
  const angle = Math.atan2(end.y - prev.y, end.x - prev.x);
  const size = Math.max(14, line.width * 4);
  return [angle - .5, angle + .5].map(a => ({ x: end.x - size * Math.cos(a), y: end.y - size * Math.sin(a) }));
}

export async function readRouteDocument(file: Blob) {
  check(file.size <= 16 * 1024 * 1024, "路线工程过大");
  const doc: unknown = JSON.parse(await file.text());
  check(object(doc) && doc.format === "codex-route" && (doc.version === 1 || doc.version === 2) && object(doc.map));
  const { id, floor, direction, width, height, floors } = doc.map;
  check(typeof id === "string" && /^\d+$/.test(id) && typeof floor === "string" &&
    (floor === "all" || /^floor_-?\d+$/.test(floor)) && (direction === "horizontal" || direction === "vertical"));
  check(range(width, 1, 1e7) && range(height, 1, 1e7) && typeof doc.name === "string" && doc.name.trim().length && doc.name.length <= 72);
  check(floors === undefined || (doc.version === 2 && floor === "all" && Array.isArray(floors) &&
    floors.length > 0 && floors.length <= 500 && new Set(floors).size === floors.length && floors.every(floorId)), "工程楼层清单无效");
  check(Array.isArray(doc.items) && doc.items.length && doc.items.length <= 500, "路线工程需要 1 至 500 个标注");
  const items = await Promise.all(doc.items.map(item => {
    if (doc.version === 2 && object(item)) {
      if (item.kind === "roomHighlight") return readRoom(item, width, height);
      if (item.kind === "portalLink") return readPortal(item);
    }
    return readRouteItem(item, width, height);
  }));
  return { id, floor, direction: direction as Direction, width, height, floors: floors as string[] | undefined,
    name: doc.name.trim(), version: doc.version as 1 | 2, items };
}

const vertices = (points: Point[]) => points.map(p => p.x+","+p.y).join(" ");

function textLayout(pos: Point, text: string, preferred: number, outline: number, centered: boolean,
    frame?: { width: number; height: number }) {
  if (!frame) return { x: pos.x, y: pos.y, size: preferred };
  const units = Array.from(text).reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) ? .66 : 1), 0);
  const margin = Math.max(6, outline / 2);
  const size = Math.min(preferred, Math.max(1, (frame.width - 2 * margin) / Math.max(1, units)), Math.max(1, frame.height - 2 * margin));
  const halfWidth = Math.min(frame.width / 2, size * units / 2 + margin);
  const halfHeight = Math.min(frame.height / 2, size * .6 + margin);
  return { size, x: centered ? Math.min(frame.width - halfWidth, Math.max(halfWidth, pos.x))
    : Math.min(Math.max(margin, frame.width - 2 * halfWidth + margin), Math.max(margin, pos.x)),
    y: Math.min(frame.height - halfHeight, Math.max(halfHeight, pos.y)) };
}

function shaftPoints(line: RouteLine, tips: Point[]): Point[] {
  const end = line.points.at(-1)!;
  if (line.arrowStyle !== "filled" || tips.length !== 2) return line.points;
  // 线身只进入箭头根部少量距离，避免线帽盖住三角尖端。
  const base = { x: (tips[0].x + tips[1].x) / 2, y: (tips[0].y + tips[1].y) / 2 };
  const prevIndex = lastShaftIndex(line.points);
  const prev = line.points[prevIndex];
  const distance = Math.hypot(end.x - prev.x, end.y - prev.y);
  const ratio = Math.min(1, .82 * Math.hypot(end.x - base.x, end.y - base.y) / distance);
  return [...line.points.slice(0, prevIndex + 1),
    { x: end.x + (prev.x - end.x) * ratio, y: end.y + (prev.y - end.y) * ratio }];
}

export async function drawRouteItem(item: RouteItem, frame?: { width: number; height: number }): Promise<string> {
  const shapes: string[] = [];
  if (item.kind === "line") {
    const points: Point[] = item.points;
    const w = item.width;
    const stroke = `fill="none" stroke="${item.color}" stroke-width="${w}" stroke-linecap="${item.corner === "miter" ? "butt" : "round"}" stroke-linejoin="${item.corner ?? "round"}"`;
    const dash = item.dash === "dashed" ? `${w*3} ${w*2}` : item.dash === "dotted" ? `0 ${w*2.5}` : "none";
    const end = points[points.length - 1];
    const tips = arrowTips(item);
    shapes.push(`<polyline ${stroke} stroke-dasharray="${dash}" points="${vertices(shaftPoints(item, tips))}"/>`);
    const [left, right] = tips;
    if (left && right) {
      shapes.push(item.arrowStyle === "filled" ? `<polygon fill="${item.color}" points="${vertices([left, end, right])}"/>`
        : `<path ${stroke} d="M${left.x},${left.y} L${end.x},${end.y} L${right.x},${right.y}"/>`);
    }
  } else if (item.kind === "roomHighlight") {
    shapes.push(...item.paths.map(p => `<polygon fill="none" stroke="#FFE600" stroke-width="5.5" stroke-linejoin="miter" points="${vertices(p)}"/>`));
    if (item.label) {
      const points = item.paths.flat();
      const span = (axis: keyof Point) => Math.max(...points.map(p => p[axis])) - Math.min(...points.map(p => p[axis]));
      const size = item.fontSize ?? (Math.min(span("x"), span("y")) < 116 ? 48 : 60);
      const outline = item.labelOutlineWidth ?? 9.5;
      const at = textLayout(item.labelPos, item.label, size, outline, true, frame);
      shapes.push(`<text x="${at.x}" y="${at.y}" fill="${item.labelColor ?? "#FFFFFF"}" stroke="${item.labelOutlineColor ?? "#151D23"}" stroke-width="${outline}" stroke-linejoin="round" paint-order="stroke" text-anchor="middle" font-family="system-ui, sans-serif" font-weight="800" font-size="${at.size}" dominant-baseline="central">${escapeText(item.label)}</text>`);
    }
  } else {
    if (item.kind === "text") {
      const text = item.text || "标注";
      const outline = item.outlineWidth ?? Math.max(2,item.size*.09);
      const at = textLayout(item, text, item.size, outline, false, item.floor ? frame : undefined);
      shapes.push(`<text x="${at.x}" y="${at.y}" fill="${item.color}" stroke="${item.outlineColor ?? "#171b22"}" stroke-width="${outline}" stroke-linejoin="round" paint-order="stroke" font-family="system-ui, sans-serif" font-weight="700" font-size="${at.size}" dominant-baseline="central">${escapeText(text)}</text>`);
    } else {
      const bounds = `x="${item.x-item.size/2}" y="${item.y-item.size/2}" width="${item.size}" height="${item.size}"`;
      if (Object.hasOwn(glyphs, item.icon)) shapes.push(`<svg ${bounds} viewBox="0 0 24 24"><path d="${glyphs[item.icon]}" fill="none" stroke="${item.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
      else {
        const icons: Record<string,string[]> = (await import("./routeIcons.json")).default;
        shapes.push(`<image ${bounds} href="${icons[item.icon][1]}"/>`);
      }
    }
  }
  return shapes.join("");
}

export function drawPortal(points: Point[]) {
  const color = "#FF2D2D";
  const line = { kind: "line", color, width: 5, points, arrow: true, arrowStyle: "filled", dash: "dashed" } as const;
  const tips = arrowTips(line);
  const [left, right] = tips;
  return `<polyline points="${vertices(shaftPoints(line, tips))}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="miter" stroke-dasharray="12 10"/>` +
    (left && right ? `<polygon fill="${color}" points="${vertices([left, points.at(-1)!, right])}"/>` : "");
}

export function drawPortalBadge(point: Point, up: boolean) {
  const tip = up ? -6 : 6;
  return `<g transform="translate(${point.x} ${point.y})"><circle r="10" fill="#151D23"/><path d="M-5 ${-tip / 3} L0 ${tip} L5 ${-tip / 3}" fill="none" stroke="#FF2D2D" stroke-width="2.5"/></g>`;
}
