import { MAX_SVG_BYTES, parseSvg, sanitizeSvg, serialize } from '#svg-layout-sanitizer';
import { fitsFloor } from '#svg-layout-bounds';

export const SVG_LAYOUT_GENERATOR_VERSION = '1';
export type FloorOrientation = 'horizontal' | 'vertical';
export interface FloorSize {
  floorId: string;
  width: number;
  height: number;
}
export interface FloorLayoutOptions {
  gap?: number;
  padding?: { top?: number; right?: number; bottom?: number; left?: number };
}
export interface FloorPanel extends FloorSize {
  x: number;
  y: number;
}
export interface FloorLayout {
  width: number;
  height: number;
  viewBox: string;
  panels: FloorPanel[];
}

// 限制原尺寸解码的单边长度与面积，单张 RGBA 缓冲最多 64 MB。
const maxEdge = 16_384;
const maxPixels = 16_000_000;
function units(value: number, minimum: number) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maxEdge)
    throw new RangeError('拼版尺寸、间距和边距须为范围内的整数');
  return value;
}

function checkOptions(value: object, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new Error('不支持的排版选项');
}

export function planFloorLayout(floors: readonly FloorSize[], orientation: FloorOrientation,
    options: FloorLayoutOptions = {}): FloorLayout {
  if (orientation !== 'horizontal' && orientation !== 'vertical') throw new Error('无效的排版方向');
  if (!Array.isArray(floors) || !floors.length || floors.length > maxEdge) throw new Error('无效的楼层清单');
  checkOptions(options, ['gap', 'padding']);
  const { gap = 60, padding = {} } = options;
  checkOptions(padding, ['top', 'right', 'bottom', 'left']);
  const { top = 0, right = 0, bottom = 0, left = 0 } = padding;
  for (const n of [gap, top, right, bottom, left]) units(n, 0);

  const horizontal = orientation === 'horizontal';
  const ids = new Set<string>();
  let cross = 0;
  let main = gap * (floors.length - 1);
  for (const { floorId, width, height } of floors) {
    if (typeof floorId !== 'string' || !floorId.trim() || floorId.trim() !== floorId || ids.has(floorId))
      throw new Error('楼层标识为空或重复');
    ids.add(floorId);
    units(width, 1);
    units(height, 1);
    main += horizontal ? width : height;
    cross = Math.max(cross, horizontal ? height : width);
  }
  const width = units(left + (horizontal ? main : cross) + right, 1);
  const height = units(top + (horizontal ? cross : main) + bottom, 1);
  if (width * height > maxPixels) throw new RangeError('拼版画布超过 1600 万像素');
  let cursor = horizontal ? left : top;
  const panels = floors.map(({ floorId, width, height }) => {
    const x = horizontal ? cursor : left + Math.floor((cross - width) / 2);
    const y = horizontal ? top + Math.floor((cross - height) / 2) : cursor;
    cursor += (horizontal ? width : height) + gap;
    return { floorId, x, y, width, height };
  });
  return { width, height, viewBox: `0 0 ${width} ${height}`, panels };
}

type SvgNode = ReturnType<typeof parseSvg>['root'];
function rewriteIds(node: SvgNode, ids: Map<string, string>) {
  // 只处理净化器认可的引用属性。文本、颜色与内嵌图片保持原值。
  for (const [name, value] of node.attributes) {
    if (name === 'id') node.attributes.set(name, ids.get(value)!);
    else if (name === 'href' && node.name === 'use') node.attributes.set(name, '#' + ids.get(value.slice(1)));
    else if (['fill', 'stroke', 'clip-path'].includes(name) && value.startsWith('url(#'))
      node.attributes.set(name, 'url(#' + ids.get(value.slice(5, -1)) + ')');
  }
  for (const child of node.children) if (typeof child !== 'string') rewriteIds(child, ids);
}

const encoder = new TextEncoder();
function sourceBytes(svg: string | Uint8Array) {
  if (svg instanceof Uint8Array) return svg;
  if (typeof svg !== 'string' || svg.length > MAX_SVG_BYTES || /[\uD800-\uDFFF]/u.test(svg))
    throw new Error('楼层 SVG 文本无效或过大');
  return encoder.encode(svg);
}

const rootAttributes = new Set(['height', 'width', 'viewBox', 'xmlns']);
export function composeFloorSvg(floors: readonly (FloorSize & { svg: string | Uint8Array })[],
    orientation: FloorOrientation, options?: FloorLayoutOptions) {
  const plan = planFloorLayout(floors, orientation, options);
  const chunks = [`<svg xmlns="http://www.w3.org/2000/svg" width="${plan.width}" height="${plan.height}" viewBox="${plan.viewBox}">`];
  let outputBytes = chunks[0].length + '</svg>'.length;
  let inputBytes = 0;
  for (const [index, panel] of plan.panels.entries()) {
    const source = sourceBytes(floors[index].svg);
    inputBytes += source.byteLength;
    if (inputBytes > MAX_SVG_BYTES) throw new RangeError('拼版源 SVG 合计超过 2 MiB');
    const { root, ids, viewBox } = parseSvg(source, true);
    if ([...root.attributes.keys()].some(name => !rootAttributes.has(name)) ||
        viewBox !== `0 0 ${panel.width} ${panel.height}` ||
        Number(root.attributes.get('width')?.replace(/px$/, '')) !== panel.width ||
        Number(root.attributes.get('height')?.replace(/px$/, '')) !== panel.height)
      throw new Error(`楼层 ${panel.floorId} 的根属性或视口不支持自动派生，请保留该方向人工图`);
    if (fitsFloor(root, panel.width, panel.height)) {
      // 恢复工具链的平移组，避免 Chrome 缩放时因额外裁切而改变边缘采样。
      root.name = 'g';
      root.attributes.clear();
      root.attributes.set('transform', `translate(${panel.x},${panel.y})`);
    } else {
      // 嵌套视口保留百分比的参考系和单层原有的裁切边界。
      root.attributes.delete('xmlns');
      root.attributes.set('x', String(panel.x));
      root.attributes.set('y', String(panel.y));
    }
    const replacements = new Map<string, string>();
    for (const id of ids.keys()) {
      const name = `floor${index}_${id}`;
      replacements.set(id, name.length <= 128 ? name : `long${index}_${replacements.size}`);
    }
    rewriteIds(root, replacements);
    const panelXml = serialize(root);
    outputBytes += encoder.encode(panelXml).length;
    if (outputBytes > MAX_SVG_BYTES) throw new RangeError('拼版 SVG 超过 2 MiB');
    chunks.push(panelXml);
  }
  chunks.push('</svg>');
  const { text, bytes } = sanitizeSvg(encoder.encode(chunks.join('')));
  return { ...plan, text, bytes };
}
