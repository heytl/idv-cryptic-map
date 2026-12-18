import type { LayoutV4, VectorViewRef, ViewportOrientation } from './map-v4';

export interface LayeredDirectionV1 {
  mode: 'auto' | 'manual';
  gap: number;
  margin: { top: number; right: number; bottom: number; left: number };
  inputSha256: string;
  output: { svgSha256: string; rasterSha256: string } | null;
}

export interface LayeredSourceV1 {
  version: 1;
  origin: { layoutId: string; revision: string; sha256: string };
  floors: { floorId: string; sourceId: string; svgSha256: string }[];
  generatorVersion: string;
  directions: Record<ViewportOrientation, LayeredDirectionV1>;
}

const orientations = ['horizontal', 'vertical'] as const;
const edges = ['top', 'right', 'bottom', 'left'] as const;
const digest = (v: unknown) => typeof v === 'string' && v.length === 64 && !/[^a-f0-9]/.test(v);
const label = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 128 &&
  !/[^a-zA-Z0-9._:+\-\u00a1-\uffff]|\s/.test(v);
const units = (v: number) => Number.isSafeInteger(v) && v >= 0;

function fields(value: unknown, keys: readonly string[]) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
}

function geometry(view: VectorViewRef) {
  return [view.viewBox, view.logicalWidth, view.logicalHeight];
}

function validOutput(lock: LayeredDirectionV1, view: VectorViewRef | undefined) {
  if (!view) return lock.mode === 'manual' && lock.output === null;
  const out = lock.output;
  if (!out || !fields(out, ['svgSha256', 'rasterSha256']) || !digest(out.svgSha256) ||
      !digest(out.rasterSha256) || !view.svgKey.endsWith('/' + out.svgSha256 + '.svg')) return false;
  // 老位图可用历史文件名；实际字节由导入器和发布器校验。
  if (lock.mode === 'manual') return true;
  return view.rasterKey.endsWith('/' + out.rasterSha256 + '.webp');
}

export function validLayeredSource(layout: LayoutV4): boolean {
  const s = layout.layeredSource;
  if (!s || !fields(s, ['version', 'origin', 'floors', 'generatorVersion', 'directions']) ||
      s.version !== 1 || !label(s.generatorVersion) || !fields(s.origin, ['layoutId', 'revision', 'sha256']) ||
      !label(s.origin.layoutId) || !label(s.origin.revision) || !digest(s.origin.sha256) ||
      !Array.isArray(s.floors) || !s.floors.length || !fields(s.directions, orientations)) return false;
  const views = layout.presentation?.floors;
  if (!views || Object.keys(views).length !== s.floors.length) return false;
  const ids = new Set<string>(), sources = new Set<string>();
  for (const f of s.floors) {
    if (!fields(f, ['floorId', 'sourceId', 'svgSha256']) || typeof f.floorId !== 'string' ||
        ids.has(f.floorId) || !Object.prototype.hasOwnProperty.call(views, f.floorId) || !label(f.sourceId) ||
        sources.has(f.sourceId) || !digest(f.svgSha256) ||
        views[f.floorId]?.svgKey !== 'maps/layout/floor/' + f.svgSha256 + '.svg') return false;
    ids.add(f.floorId);
    sources.add(f.sourceId);
  }
  for (const dir of orientations) {
    const lock = s.directions[dir];
    if (!fields(lock, ['mode', 'gap', 'margin', 'inputSha256', 'output']) ||
        (lock.mode !== 'auto' && lock.mode !== 'manual') || !units(lock.gap) ||
        !fields(lock.margin, edges) || !edges.every(edge => units(lock.margin[edge])) ||
        !digest(lock.inputSha256) || !validOutput(lock, layout.presentation?.full?.[dir])) return false;
    if (!lock.output && !layout.presentation?.full?.[dir === 'horizontal' ? 'vertical' : 'horizontal'] && !layout.floorImages.full) return false;
    if (lock.mode === 'auto') {
      if (dir === 'horizontal' && layout.floorImages.full?.key !== layout.presentation?.full?.horizontal?.rasterKey) return false;
      if (Object.keys(layout.floorImages).some(id => id !== 'full' && !ids.has(id)) ||
          Object.keys(layout.floorRegions?.regions ?? {}).some(id => !ids.has(id))) return false;
      const horizontal = dir === 'horizontal';
      let main = lock.gap * (s.floors.length - 1), cross = 0;
      for (const { floorId } of s.floors) {
        const view = views[floorId]!;
        const compatibility = layout.floorImages[floorId];
        if (compatibility && compatibility.key !== view.rasterKey) return false;
        const [x, y, w, h] = view.viewBox.trim().split(/\s*,\s*|\s+/).map(Number);
        if (x !== 0 || y !== 0 || w !== view.logicalWidth || h !== view.logicalHeight ||
            !Number.isSafeInteger(w) || !Number.isSafeInteger(h)) return false;
        main += horizontal ? w : h;
        cross = Math.max(cross, horizontal ? h : w);
      }
      const width = lock.margin.left + (horizontal ? main : cross) + lock.margin.right;
      const height = lock.margin.top + (horizontal ? cross : main) + lock.margin.bottom;
      const full = layout.presentation?.full?.[dir];
      if (!full || full.logicalWidth !== width || full.logicalHeight !== height ||
          full.viewBox.trim().split(/\s*,\s*|\s+/).map(Number).join(' ') !== `0 0 ${width} ${height}`) return false;
    }
  }
  if (layout.baseOnly && [...Object.values(views), ...Object.values(layout.presentation?.full ?? {})]
    .some(v => v && (v.routeSvgKey || v.routes?.length))) return false;
  return true;
}

/** 在本地准备/复验阶段计算；配置版本和路线编辑不改变底图生成输入。 */
export async function layeredDirectionInputSha256(layout: LayoutV4, orientation: ViewportOrientation): Promise<string> {
  const s = layout.layeredSource;
  if (!s) throw new Error('缺少分层源清单');
  const d = s.directions[orientation];
  const floors = s.floors.map(f => {
    const view = layout.presentation?.floors?.[f.floorId];
    if (!view || view.svgKey !== 'maps/layout/floor/' + f.svgSha256 + '.svg') throw new Error('楼层来源与当前底图不符');
    return [f.floorId, f.sourceId, f.svgSha256, ...geometry(view)];
  });
  // 人工版锁定其实际视图；没有该方向时锁定原有对向及兼容位图回退。
  const full = layout.presentation?.full;
  const manual = full?.[orientation] ?? full?.[orientation === 'horizontal' ? 'vertical' : 'horizontal'];
  const retained = d.mode === 'manual' ? [
    manual ? [manual.svgKey, manual.rasterKey, ...geometry(manual), manual.rasterWidth, manual.rasterHeight] : null,
    layout.floorImages.full?.key ?? null, d.output?.svgSha256 ?? null, d.output?.rasterSha256 ?? null,
  ] : null;
  const target = full?.[orientation];
  const rasterSize = target ? [target.rasterWidth, target.rasterHeight] : null;
  const input = ['layered-source-v1', layout.gameMapId, layout.mode, layout.id,
    s.origin.layoutId, s.origin.revision, s.origin.sha256, s.generatorVersion,
    orientation, d.mode, d.gap, edges.map(e => d.margin[e]), floors, rasterSize, retained];
  const bytes = new TextEncoder().encode(JSON.stringify(input));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

/** 返回需要重建或人工复核的方向；没有清单的旧布局无需迁移。 */
export async function verifyLayeredSourceInputs(layout: LayoutV4): Promise<ViewportOrientation[]> {
  if (layout.layeredSource === undefined) return [];
  if (!validLayeredSource(layout)) throw new Error('分层源与当前底图或输出不符');
  const locks = layout.layeredSource.directions;
  const hashes = await Promise.all(orientations.map(o => layeredDirectionInputSha256(layout, o)));
  return orientations.filter((o, i) => hashes[i] !== locks[o].inputSha256);
}
