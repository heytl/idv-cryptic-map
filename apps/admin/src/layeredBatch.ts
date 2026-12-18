import { layeredDirectionInputSha256, verifyLayeredSourceInputs, type LayeredDirectionV1 } from "@idv-map/shared";
import { IMAGE_KINDS } from "@idv-map/shared/media-paths";
import { composeFloorSvg, planFloorLayout, SVG_LAYOUT_GENERATOR_VERSION } from "@idv-map/shared/svg-layout";
import { validId, validateMapConfigV3, type Layout, type VectorViewRef } from "@idv-map/shared/dynamic";
import { sanitizeSvg } from "../../../packages/shared/src/svg-layout-sanitizer";
import { API_BASE, fetchConfigV2, request, type UploadKindV2 } from "./api-v2";
import { fetchMedia, viewKind } from "./layoutMedia";
import { deriveRouteViews, exportOriginalRoute, toolchainFloorMap, type Direction, type LayeredRouteProject, type RouteSheets } from "./routeGeometry";
import { check } from "./routeGeometryItems";
import { parseProject, routeRefs } from "./routeProject";
import { getVectorView, inspectSvgText, rasterizeVectorView, type ViewSlot } from "./svgTools";
import { saveImmediateV2 } from "./store-v2";

export const directions = ["horizontal", "vertical"] as const;
export const copyLayout = (layout: Layout): Layout => JSON.parse(JSON.stringify(layout));
const stale = "配置、目标或来源已变化，请重新预览";
const digest = async (blob: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), b => b.toString(16).padStart(2, "0")).join("");
const jsonDigest = (value: unknown) => digest(new Blob([JSON.stringify(value)]));
const keyHash = (key: string) => key.match(/\/([0-9a-f]{64})\.(?:webp|svg)$/)?.[1];
const zeroMargin = { top: 0, right: 0, bottom: 0, left: 0 };
export interface FloorInput { floorId: string; sourceId: string; file?: Blob }
export class ReviewRequired extends Error {}
export interface BaseInput {
  archive?: Blob;
  layoutId: string; revision: string; floors: FloorInput[];
  modes: Record<Direction, "auto" | "manual">;
}

function start(layout: Layout) {
  const target = copyLayout(layout);
  const assets = new Map<string, Blob>();
  const previews: { label: string; blob: Blob }[] = [];
  const changes: string[] = [];
  async function asset(kind: UploadKindV2, blob: Blob) {
    const sum = await digest(blob);
    const key = "maps/" + IMAGE_KINDS[kind] + "/" + sum + (blob.type === "image/svg+xml" ? ".svg" : ".webp");
    assets.set(key, blob);
    return key;
  }
  return { target, assets, previews, changes, asset, reviewOnly: false };
}
type Stage = ReturnType<typeof start>;
async function finish(stage: Stage, source: unknown, baseline: string, version: number) {
  const frozen = JSON.stringify(stage.target);
  const assets = [...stage.assets];
  const sourceSha = await jsonDigest(source);
  const targetSha = await jsonDigest(stage.target);
  let applying = false;
  const archiveSha = stage.target.layeredSource?.origin.sha256;
  return { sourceSha, targetSha, archiveSha, version, reviewOnly: stage.reviewOnly, previews: stage.previews, changes: stage.changes, async commit(current: () => string) {
    check(!stage.reviewOnly, "待审工程仅可预览原视图");
    check(!applying, "正在提交");
    const fresh = () => check(current() === baseline, stale);
    applying = true;
    try {
      fresh();
      const capabilities = await request<{ layeredSourceWrites?: boolean }>("/api/admin/v4/capabilities", {cache:"no-store"});
      check(capabilities?.layeredSourceWrites === true, "此后端尚不支持分层配置条件提交");
      fresh();
      const config = await fetchConfigV2();
      fresh();
      if (config.version !== version) throw new ReviewRequired(stale);
      const replace = (c: typeof config) => {
        const next = JSON.parse(frozen) as Layout;
        const index = c.layouts.findIndex(l => l.id === next.id);
        if (index === -1) c.layouts.push(next);
        else c.layouts[index] = next;
      };
      replace(config);
      const validation = validateMapConfigV3(config);
      check(validation.valid, validation.errors.join("；"));
      for (const [key, blob] of assets) {
        fresh();
        const path = "/api/admin/v4/assets?key=" + encodeURIComponent(key);
        const existing = await fetch(API_BASE + path, { cache: "no-store" });
        fresh();
        if (existing.ok) {
          check(await digest(await existing.blob()) === keyHash(key), "已有对象字节摘要不符");
          continue;
        }
        check(existing.status === 404, "无法核对已有对象");
        const receipt = await request<{ key: string; sha256: string }>(path, { method: "PUT",
          headers: { "X-Content-SHA256": keyHash(key)! }, body: blob });
        check(receipt.key === key && receipt.sha256 === keyHash(key), "媒体保存回执不符");
      }
      fresh();
      const failure = await saveImmediateV2(replace);
      if (failure) throw new ReviewRequired(failure);
    } finally { applying = false; }
  }};
}
export type LayerCandidate = Awaited<ReturnType<typeof finish>>;

async function cleanSvg(blob: Blob) {
  check(blob.size <= 2 * 1024 * 1024, "单个 SVG 超过 2 MiB");
  const clean = sanitizeSvg(new Uint8Array(await blob.arrayBuffer()));
  return { ...clean, blob: new Blob([clean.text], { type: "image/svg+xml" }) };
}

export async function prepareBases(layout: Layout, input: BaseInput, baseline: string, version: number) {
  toolchainFloorMap(input.floors);
  const stage = start(layout);
  const { target, changes } = stage;
  const old = target.layeredSource;
  const floors = [];
  const sources = [];
  const previous = target.presentation ??= {};
  const views = previous.floors ??= {};
  const selected = new Set(input.floors.map(f => f.floorId));
  check([...Object.keys(views), ...Object.keys(target.floorImages).filter(id => id !== "full"),
    ...Object.keys(target.floorRegions?.regions ?? {})].every(id => selected.has(id)), "现有楼层仍在使用，请将其一并纳入");
  const changedRoutes = new Set<string>();
  async function build(slot: ViewSlot, svg: Blob, current?: VectorViewRef) {
    const kind = viewKind(slot);
    const svgKey = await stage.asset(kind, svg);
    if (current?.svgKey === svgKey && (old || current.routeSvgKey)) { stage.assets.delete(svgKey); return current; }
    check(!current?.routeSvgKey, "此槽含旧默认路线，请先保留该方向或在旧槽处理路线");
    const geometry = inspectSvgText(await svg.text());
    const raster = await rasterizeVectorView(svg, undefined, geometry, undefined, true);
    const rasterKey = await stage.asset(kind, raster.blob);
    const view: VectorViewRef = { logicalWidth: geometry.logicalWidth, logicalHeight: geometry.logicalHeight,
      viewBox: geometry.viewBox, svgKey, rasterKey, rasterWidth: raster.width, rasterHeight: raster.height };
    if (current?.routes?.length) {
      view.routes = current.routes;
      if (current.svgKey !== svgKey) current.routes.forEach(r => changedRoutes.add(r.routeId));
    }
    stage.previews.push({ label: slot, blob: raster.blob });
    changes.push(slot);
    return view;
  }
  for (const f of input.floors) {
    const current = views[f.floorId];
    check(f.file || current, "请选择每个新楼层的 SVG");
    const blob = f.file ?? await fetchMedia(current!.svgKey);
    const clean = await cleanSvg(blob);
    check(inspectSvgText(clean.text).role === "base_map", "请选择纯底图 SVG");
    if (!f.file) check(await digest(clean.blob) === keyHash(current!.svgKey), "已有底图摘要不符");
    const view = await build(`floor:${f.floorId}`, clean.blob, current);
    views[f.floorId] = view;
    target.floorImages[f.floorId] = { key: view.rasterKey };
    floors.push({ floorId: f.floorId, sourceId: f.sourceId, svgSha256: keyHash(view.svgKey)! });
    sources.push({ floorId: f.floorId, width: clean.width, height: clean.height,
      svg: f.file ? new Uint8Array(await f.file.arrayBuffer()) : clean.text });
  }
  const reuseArchive = old && old.origin.layoutId === input.layoutId && old.origin.revision === input.revision &&
    JSON.stringify(floors) === JSON.stringify(old.floors);
  check(input.archive?.size || reuseArchive, "请选择本次核对的来源包或固定工具链导出件");
  const origin = { layoutId: input.layoutId, revision: input.revision,
    sha256: input.archive ? await digest(input.archive) : old!.origin.sha256 };
  const locks = {} as Record<Direction, LayeredDirectionV1>;
  const sameSources = old?.generatorVersion === SVG_LAYOUT_GENERATOR_VERSION && JSON.stringify(old.floors) === JSON.stringify(floors);
  const staleDirections = sameSources ? await verifyLayeredSourceInputs(layout) : [];
  for (const direction of directions) {
    const mode = input.modes[direction];
    const gap = old?.directions[direction].gap ?? 60;
    const margin = old?.directions[direction].margin ?? zeroMargin;
    const slot = `full:${direction}` as const;
    let view = previous.full?.[direction];
    if (mode === "auto" && !(sameSources && old.directions[direction].mode === "auto" && !staleDirections.includes(direction))) {
      const result = composeFloorSvg(sources, direction, { gap, padding: margin });
      view = await build(slot, new Blob([result.text], { type: "image/svg+xml" }), view);
      (previous.full ??= {})[direction] = view;
      if (direction === "horizontal") target.floorImages.full = { key: view.rasterKey };
    } else if (mode === "manual") {
      changes.push(slot + " 保留人工版或原回退");
      if (view) check(await digest(await fetchMedia(view.svgKey)) === keyHash(view.svgKey), "人工方向 SVG 摘要不符");
    }
    locks[direction] = { mode, gap, margin, inputSha256: "", output: view ? {
      svgSha256: keyHash(view.svgKey)!,
      rasterSha256: mode === "manual" ? await digest(await fetchMedia(view.rasterKey)) : keyHash(view.rasterKey)!,
    } : null };
    if (mode === "manual" && old?.directions[direction].output && view) {
      const retained = old.directions[direction].output!;
      check(locks[direction].output?.rasterSha256 === retained.rasterSha256 &&
        locks[direction].output?.svgSha256 === retained.svgSha256, "人工方向与保留版本的内容摘要不符");
    }
  }
  for (const direction of directions) {
    if (locks[direction].mode !== "manual" || previous.full?.[direction]) continue;
    const other = direction === "horizontal" ? "vertical" : "horizontal";
    const before = layout.presentation?.full?.[other]?.svgKey ?? layout.floorImages.full?.key;
    const after = previous.full?.[other]?.svgKey ?? target.floorImages.full?.key;
    check(!before || before === after, "更新会改变未设图方向的历史回退，请同时保留原方向或显式选择自动拼版");
  }
  if (target.floorRegions) {
    changes.push("以已核对的独立楼层 SVG 替换原框选楼层");
    delete target.floorRegions;
  }
  if (!target.floorImages.full && previous.full?.vertical) {
    const key = previous.full.vertical.rasterKey;
    target.floorImages.full = { key: await stage.asset("full", stage.assets.get(key) ?? await fetchMedia(key)) };
  }
  for (const id of changedRoutes) {
    changes.push("撤回失效路线 " + id);
    const stamp = new Date().toISOString();
    routeRefs(target, id).forEach(r => r.deletedAt ??= stamp);
  }
  target.layeredSource = { version: 1, generatorVersion: SVG_LAYOUT_GENERATOR_VERSION, floors, origin, directions: locks };
  for (const dir of directions) locks[dir].inputSha256 = await layeredDirectionInputSha256(target, dir);
  check(!(await verifyLayeredSourceInputs(target)).length, "分层清单不符");
  return finish(stage, target.layeredSource, baseline, version);
}

export function targetSheets(layout: Layout) {
  const source = layout.layeredSource;
  check(source, "请先确认楼层排版");
  const floors = source.floors.map(({ floorId }) => {
    const view = layout.presentation!.floors![floorId]!;
    return { floorId, width: view.logicalWidth, height: view.logicalHeight };
  });
  const sheets: RouteSheets = {};
  for (const d of directions) {
    const lock = source.directions[d];
    if (lock.mode === "auto") sheets[d] = planFloorLayout(floors, d, { gap: lock.gap, padding: lock.margin });
  }
  return sheets;
}

export async function prepareRoutes(layout: Layout, projects: LayeredRouteProject[], baseline: string, version: number) {
  check(!layout.baseOnly && layout.layeredSource && projects.length && !(await verifyLayeredSourceInputs(layout)).length, "当前布局尚未就绪或仅发布底图");
  const stage = start(layout);
  const sheets = targetSheets(layout);
  const expectedFloors = Object.entries(toolchainFloorMap(layout.layeredSource.floors));
  const groups = new Map<string, LayeredRouteProject[]>();
  for (const project of projects) {
    const id = project.binding.routeId;
    const group = groups.get(id);
    if (group) group.push(project);
    else groups.set(id, [project]);
  }
  const baseCache = new Map<string, Blob>();
  for (const [routeId, group] of groups) {
    const name = group[0].name;
    const bySlot = new Map<ViewSlot, { slot: ViewSlot; width: number; height: number; viewBox: string; shapes: string }>();
    const owners = new Set<string>();
    for (const project of group) {
      const { targetLayoutId, floorMap, sourceRevision, sourceLayoutId } = project.binding;
      const manifest = layout.layeredSource;
      check(validId(routeId) && project.name === name && layout.id === targetLayoutId &&
        manifest.origin.layoutId === sourceLayoutId && manifest.origin.revision === sourceRevision &&
        Object.keys(floorMap).length === expectedFloors.length &&
        expectedFloors.every(([key, floorId]) => Object.hasOwn(floorMap, key) && floorMap[key] === floorId),
        "目标布局、来源版本、路线 ID 或楼层映射不符");
      if (group.length > 1) {
        check(!project.review.length && project.originalSlot.startsWith("floor:") && project.items.length,
          "同一路线的多个工程需要来自不同楼层，跨层待审或全图工程请单独确认");
        const used = new Set(project.items.map(item => item.floorId));
        check([...used].every(id => !owners.has(id)), "同一路线的多个工程包含重复楼层");
        used.forEach(id => owners.add(id));
      }
      const derived = await deriveRouteViews(project, sheets);
      const views = [...derived.views];
      if (derived.retainedSlot) {
        stage.reviewOnly = true;
        const original = await parseProject(await exportOriginalRoute(project), project.sourceSheet);
        const dest = getVectorView(layout.presentation, derived.retainedSlot);
        const box = `0 0 ${original.width} ${original.height}`;
        check(dest && dest.viewBox === box, "原视图已缺失或尺寸已变，请在旧槽核对原工程");
        const base = await fetchMedia(dest.svgKey);
        check(await digest(base) === keyHash(dest.svgKey), "原视图底图摘要不符");
        const overlay = (await cleanSvg(new Blob([`<svg width="${original.width}" height="${original.height}" viewBox="${box}">${original.shapes}</svg>`]))).blob;
        const preview = await rasterizeVectorView(base, overlay, dest, {width: dest.rasterWidth, height: dest.rasterHeight}, true);
        stage.previews.push({label: project.name + " · 原视图 " + derived.retainedSlot, blob: preview.blob});
        const reasons = { text: "文字边界待核", ambiguous: "面板重叠", "outside-or-crossing": "越界或跨层" };
        stage.changes.push(project.name + " " + derived.review.map(r => "第" + (r.index + 1) + "项" + reasons[r.reason]).join("、") +
          "，保留原槽 " + derived.retainedSlot + "。需要录入原视图时可导出原件，在该槽的命名路线中单独核对");
        continue;
      }
      check(views.length, "工程没有可应用的标注");
      for (const v of views) {
        const slot = bySlot.get(v.slot);
        if (slot) slot.shapes += v.shapes;
        else bySlot.set(v.slot, {slot: v.slot, width: v.width, height: v.height, viewBox: v.viewBox, shapes: v.shapes});
      }
    }
    const views = [...bySlot.values()];
    if (!views.length) continue;
    const manifest = layout.layeredSource;
    const deletedAt = routeRefs(stage.target, routeId).find(r => r.deletedAt)?.deletedAt;
    const affected = new Set(views.map(v => v.slot));
    // 完整分层工程替换自动生成的旧槽；人工方向继续由原视图负责。
    for (const slot of [
      ...manifest.floors.map(f => `floor:${f.floorId}` as const), ...directions.filter(d => sheets[d]).map(d => `full:${d}` as const),
    ]) {
      const dest = getVectorView(stage.target.presentation, slot);
      if (!affected.has(slot) && dest?.routes?.some(r => r.routeId === routeId)) {
        dest.routes = dest.routes.filter(r => r.routeId !== routeId);
        if (!dest.routes.length) delete dest.routes;
        stage.changes.push(routeId + " 移除 " + slot);
      }
    }
    const refs = routeRefs(stage.target, routeId);
    refs.forEach(r => r.name = name);
    for (const v of views) {
      const dest = getVectorView(stage.target.presentation, v.slot);
      check(dest && dest.viewBox === v.viewBox, "路线与目标视图尺寸不符");
      let base = baseCache.get(dest.svgKey);
      if (!base) {
        base = await fetchMedia(dest.svgKey);
        check(await digest(base) === keyHash(dest.svgKey) && inspectSvgText(await base.text()).role === "base_map", "底图内容或摘要不符");
        baseCache.set(dest.svgKey, base);
      }
      const binding = { layoutId: layout.id, slot: v.slot, routeId, viewBox: dest.viewBox, baseSha256: keyHash(dest.svgKey) };
      const svg = (await cleanSvg(new Blob([`<svg width="${v.width}" height="${v.height}" viewBox="${v.viewBox}"><desc>route-binding-v1 ${encodeURIComponent(JSON.stringify(binding))}</desc><g id="route-annotations">${v.shapes}</g></svg>`]))).blob;
      const raster = await rasterizeVectorView(base, svg, dest, { width: dest.rasterWidth, height: dest.rasterHeight }, true);
      const ref = { routeId, name, routeSvgKey: await stage.asset("route", svg),
        rasterKey: await stage.asset(viewKind(v.slot), raster.blob), ...(deletedAt && { deletedAt }) };
      const existing = dest.routes?.find(r => r.routeId === routeId);
      if (existing) Object.assign(existing, ref);
      else (dest.routes ??= []).push(ref);
      stage.previews.push({ label: name + " · " + v.slot, blob: raster.blob });
      stage.changes.push(routeId + " → " + v.slot);
    }
  }
  return finish(stage, projects, baseline, version);
}
