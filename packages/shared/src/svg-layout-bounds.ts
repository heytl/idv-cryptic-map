import type { parseSvg } from '#svg-layout-sanitizer';

type Node = ReturnType<typeof parseSvg>['root'];
type Bounds = [number, number, number, number];

// 仅证明工具链已知的直线轮廓、矩形、直角旋转和平移。其他图形使用完整楼层视口。
const allowed = new Map(Object.entries({
  defs: '', desc: '', title: '', g: 'id transform data-kind data-instance',
  linearGradient: 'id x1 y1 x2 y2', stop: 'offset stop-color stop-opacity',
  path: 'id d fill-rule fill opacity', rect: 'x y width height transform fill data-kind',
  use: 'href transform fill stroke stroke-width stroke-linejoin',
}).map(([tag, attrs]) => [tag, new Set(attrs.split(' '))]));

const drawing = new Set(['g', 'defs', 'use', 'path', 'rect', 'title', 'desc']);
const definitions = new Set(['path', 'linearGradient']);
const childrenByParent = new Map([
  ['svg', drawing], ['g', drawing], ['defs', definitions], ['linearGradient', new Set(['stop'])],
]);

function pathBounds(d: string): Bounds | null {
  // 净化器已经校验语法。此处只接受显式指令，无法确定边界时交回视口裁切。
  const segment = /\s*([MLhvZ])\s*(?:([+-]?\d+(?:\.\d+)?)(?:[,\s]+([+-]?\d+(?:\.\d+)?))?)?/y;
  let x = 0, y = 0, startX = 0, startY = 0, offset = 0;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  while (offset < d.length) {
    const match = segment.exec(d);
    if (!match) return null;
    offset = segment.lastIndex;
    const [, command, a, b] = match;
    if (command === 'Z') {
      if (a !== undefined) return null;
      x = startX;
      y = startY;
    } else if (command === 'M' || command === 'L') {
      if (b === undefined) return null;
      x = Number(a);
      y = Number(b);
      if (command === 'M') { startX = x; startY = y; }
    } else {
      if (a === undefined || b !== undefined) return null;
      if (command === 'h') x += Number(a);
      else y += Number(a);
    }
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return [left, top, right, bottom];
}

function transformed(box: Bounds, transforms: string[]): Bounds | null {
  let [left, top, right, bottom] = box;
  if (!box.every(n => Number.isFinite(n) && Math.abs(n) <= 65_536)) return null;
  const op = /^\s*(translate|rotate|scale)\(([+-]?\d+(?:\.\d+)?)(?:,([+-]?\d+(?:\.\d+)?))?\)$/;
  for (let i = transforms.length - 1; i >= 0; i--) {
    const match = op.exec(transforms[i]);
    if (!match) return null;
    const [, name, first, second] = match;
    const x = Number(first);
    if (name === 'translate') {
      const y = Number(second ?? 0);
      left += x;
      right += x;
      top += y;
      bottom += y;
    } else if (name === 'scale' && !second && x >= 0.001 && x <= 64) {
      left *= x;
      right *= x;
      top *= x;
      bottom *= x;
    } else if (name === 'rotate' && !second) {
      if (x === 90) [left, top, right, bottom] = [-bottom, left, -top, right];
      else if (x === 180) [left, top, right, bottom] = [-right, -bottom, -left, -top];
      else if (x === 270) [left, top, right, bottom] = [top, -right, bottom, -left];
      else if (x !== 0) return null;
    } else return null;
    if (Math.max(Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom)) > 65_536) return null;
  }
  return [left, top, right, bottom];
}

export function fitsFloor(root: Node, width: number, height: number) {
  const paths = new Map<string, Bounds>();
  function check(node: Node, parent: string): boolean {
    if (!childrenByParent.get(parent)?.has(node.name)) return false;
    const attrs = allowed.get(node.name);
    if (!attrs || [...node.attributes].some(([name, value]) => !attrs.has(name) || value.includes('%'))) return false;
    const id = node.attributes.get('id');
    if (node.name === 'path' && id) {
      const box = pathBounds(node.attributes.get('d') ?? '');
      if (!box) return false;
      paths.set(id, box);
    }
    return node.children.every(child => typeof child === 'string' || check(child, node.name));
  }
  function inside(node: Node, parentTransforms: string[]): boolean {
    const attrs = node.attributes;
    const transform = attrs.get('transform');
    const transforms = transform ? [...parentTransforms, ...transform.split(/(?<=\))/).filter(Boolean)] : parentTransforms;
    if (transforms.length > 8) return false;
    let box: Bounds | null | undefined;
    if (node.name === 'use') {
      const target = paths.get(attrs.get('href')!.slice(1));
      if (!target) return false;
      // 默认 miterlimit 为 4，保守包含连接处和端点。
      const stroke = 4 * Number(attrs.get('stroke-width') ?? 1);
      if (!Number.isFinite(stroke) || stroke < 0) return false;
      box = [target[0] - stroke, target[1] - stroke, target[2] + stroke, target[3] + stroke];
    } else if (node.name === 'path') {
      box = paths.get(attrs.get('id') ?? '') ?? pathBounds(attrs.get('d') ?? '');
    } else if (node.name === 'rect') {
      const x = Number(attrs.get('x') ?? 0), y = Number(attrs.get('y') ?? 0);
      box = [x, y, x + Number(attrs.get('width')), y + Number(attrs.get('height'))];
      if (box[2] < x || box[3] < y) return false;
    } else if (node.name === 'g') {
      return node.children.every(child => typeof child === 'string' || inside(child, transforms));
    } else return true;
    const bounds = box && transformed(box, transforms);
    return !!bounds && bounds[0] >= 1 && bounds[1] >= 1 && bounds[2] <= width - 1 && bounds[3] <= height - 1;
  }
  return root.children.every(child => typeof child === 'string' || check(child, 'svg')) &&
    root.children.every(child => typeof child === 'string' || inside(child, []));
}
