export const MAX_SVG_BYTES = 2 * 1024 * 1024;
const MAX_NODES = 30_000;
const MAX_DEPTH = 32;
const MAX_ATTRIBUTES = 64;
const MAX_EXPANDED_NODES = 100_000;
const MAX_EXPANDED_DEPTH = 64;
const MAX_EXPANDED_GEOMETRY = 16 * MAX_SVG_BYTES;
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

type SvgErrorCode = 'svg_too_large' | 'svg_too_complex' | 'unsafe_svg' | 'invalid_svg';
export class SvgSanitizeError extends Error {
  readonly code: SvgErrorCode;
  constructor(code: SvgErrorCode, detail: string) {
    super(detail);
    this.code = code;
    this.name = 'SvgSanitizeError';
  }
}
function fail(code: SvgErrorCode, detail: string): never {
  throw new SvgSanitizeError(code, detail);
}

const elements = new Set('svg defs g path rect circle ellipse line polyline polygon text tspan use clipPath linearGradient radialGradient stop image title desc'.split(' '));
const dangerousElements = new Set('script foreignobject iframe object embed style a animate animatetransform animatemotion set handler feimage switch'.split(' '));
const textElements = new Set(['text', 'tspan', 'title', 'desc']);
const useTargets = new Set('svg g path rect circle ellipse line polyline polygon text tspan use image'.split(' '));
const idPattern = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const fragment = /^#[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const paintReference = /^url\(#([A-Za-z_][A-Za-z0-9_.:-]{0,127})\)$/;
const nonXmlCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;
const whitespace = /^[ \t\n\r]*$/;
const numberSource = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const numberPattern = new RegExp('^' + numberSource + '$');
const lengthPattern = new RegExp('^(' + numberSource + ')(?:%|px|pt|pc|mm|cm|in|em|ex)?$');
const length = (v: string) => {
  const match = lengthPattern.exec(v);
  return match ? Number(match[1]) : NaN;
};
const number = (v: string) => numberPattern.test(v) && Number.isFinite(Number(v));
const numericLength = (v: string) => Number.isFinite(length(v));

function numberList(input: string, min: number, max = min, unit = ''): number[] | null {
  const token = new RegExp('(' + numberSource + ')' + unit, 'y');
  const separator = /(?:[ \t\n\r]*,[ \t\n\r]*|[ \t\n\r]+)/y;
  const values: number[] = [];
  let offset = 0;
  while (offset < input.length && values.length < max) {
    token.lastIndex = offset;
    const match = token.exec(input);
    const value = Number(match?.[1]);
    if (!Number.isFinite(value)) return null;
    values.push(value);
    offset = token.lastIndex;
    if (offset === input.length) return values.length >= min ? values : null;
    separator.lastIndex = offset;
    if (!separator.exec(input)) return null;
    offset = separator.lastIndex;
  }
  return null;
}

function viewBox(value: string) {
  const parts = numberList(value, 4);
  return parts && parts[2] > 0 && parts[3] > 0 ? parts : null;
}

function validPath(value: string) {
  const numeric = new RegExp(numberSource, 'y');
  const spaces = /[ \t\n\r]*/y;
  const arity: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  let offset = 0;
  let command = '';
  let first = true;
  const skipSpace = () => {
    spaces.lastIndex = offset;
    spaces.exec(value);
    offset = spaces.lastIndex;
  };
  while (offset < value.length) {
    const explicit = /[A-Za-z]/.test(value[offset]);
    if (explicit) {
      command = value[offset++].toLowerCase();
      if (!Object.hasOwn(arity, command) || (first && command !== 'm')) return false;
    }
    if (!command || (!explicit && command === 'z')) return false;
    for (let i = 0; i < arity[command]; i++) {
      skipSpace();
      if (value[offset] === ',' && (i > 0 || !explicit)) {
        offset++;
        skipSpace();
      }
      if (command === 'a' && (i === 3 || i === 4)) {
        if (value[offset] !== '0' && value[offset] !== '1') return false;
        offset++;
      } else {
        numeric.lastIndex = offset;
        const match = numeric.exec(value);
        if (!match || !Number.isFinite(Number(match[0])) || (command === 'a' && i < 2 && /^[+-]/.test(match[0]))) return false;
        offset = numeric.lastIndex;
      }
    }
    first = false;
    skipSpace();
  }
  return !first;
}

function validTransform(value: string) {
  const transform = /(translate|scale|rotate|skewX|skewY|matrix)\s*\(([^()]*)\)(?:\s*,\s*|\s*)/y;
  let offset = 0;
  while (offset < value.length) {
    const match = transform.exec(value);
    if (!match) return false;
    const [token, name, argumentsText] = match;
    const args = numberList(argumentsText.trim(), 1, 6);
    if (!args) return false;
    const counts = name === 'matrix' ? [6] : name === 'rotate' ? [1, 3] : name.startsWith('skew') ? [1] : [1, 2];
    if (!counts.includes(args.length)) return false;
    offset = transform.lastIndex;
    if (offset === value.length && token.trimEnd().endsWith(',')) return false;
  }
  return offset > 0;
}

const namedColors = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
  'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey ' +
  'darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite ' +
  'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon ' +
  'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue ' +
  'lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid ' +
  'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin ' +
  'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff ' +
  'peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver ' +
  'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow ' +
  'yellowgreen transparent currentcolor').split(' '));
function validColor(value: string) {
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) || namedColors.has(value.toLowerCase())) return true;
  const match = /^(rgb|rgba|hsl|hsla)\(([^()]*)\)$/i.exec(value);
  if (!match) return false;
  const [, name, channels] = match;
  const commaSyntax = channels.includes(',');
  const parts = channels.trim().split(commaSyntax ? /\s*,\s*/ : /\s*\/\s*|\s+/);
  if (commaSyntax ? parts.length !== name.length : parts.length < 3 || parts.length > 4) return false;
  if (!commaSyntax && (parts.length === 4) !== /^[^/]+\/[^/]+$/.test(channels)) return false;
  const finiteWithUnit = (v: string, units: string) => {
    const m = new RegExp('^(' + numberSource + ')' + units + '$').exec(v);
    return !!m && Number.isFinite(Number(m[1]));
  };
  const alpha = parts.length === 3 || finiteWithUnit(parts[3], '%?');
  return alpha && (name.toLowerCase().startsWith('rgb')
    ? parts.slice(0, 3).every(p => finiteWithUnit(p, '%?'))
    : finiteWithUnit(parts[0], '(?:deg|grad|rad|turn)?') && parts.slice(1, 3).every(p => finiteWithUnit(p, '%')));
}

type Validator = (value: string) => boolean;
const oneOf = (values: string): Validator => {
  const allowed = new Set(values.split(' '));
  return value => allowed.has(value);
};
const numericLists = (value: string) => numberList(value, 1, MAX_SVG_BYTES, '(?:%|px|pt|pc|mm|cm|in|em|ex)?') !== null;
const scalar = (value: string) => number(value.endsWith('%') ? value.slice(0, -1) : value);
const metadata = (value: string) => /^[\p{L}\p{N}_.:+-]{1,128}$/u.test(value);
function pointData(value: string) {
  if (value.length > 64 * 1024) return false;
  try {
    const points: unknown = JSON.parse(value);
    return Array.isArray(points) && points.every(p => Array.isArray(p)
      ? p.length === 2 && p.every(Number.isFinite)
      : p && typeof p === 'object' && Object.keys(p).length === 2 && Number.isFinite(p.x) && Number.isFinite(p.y));
  } catch {
    return false;
  }
}
const attributes: ReadonlyMap<string, Validator> = new Map<string, Validator>([
  ...'x y x1 x2 y1 y2 cx cy fx fy r rx ry fr width height stroke-width stroke-dashoffset font-size letter-spacing word-spacing textLength'.split(' ')
    .map(name => [name, numericLength] as const),
  ...'opacity fill-opacity stroke-opacity stop-opacity offset'.split(' ').map(name => [name, scalar] as const),
  ...'transform gradientTransform'.split(' ').map(name => [name, validTransform] as const),
  ...'fill-rule clip-rule'.split(' ').map(name => [name, oneOf('nonzero evenodd inherit')] as const),
  ...'gradientUnits clipPathUnits'.split(' ').map(name => [name, oneOf('userSpaceOnUse objectBoundingBox')] as const),
  ['d', validPath],
  ['points', value => { const points = numberList(value, 2, MAX_SVG_BYTES); return points !== null && points.length % 2 === 0; }],
  ['viewBox', value => viewBox(value) !== null],
  ['preserveAspectRatio', value => /^(?:none|(?:xMin|xMid|xMax)(?:YMin|YMid|YMax))(?: (?:meet|slice))?$/.test(value)],
  ['stroke-linecap', oneOf('butt round square inherit')],
  ['stroke-linejoin', oneOf('arcs bevel miter miter-clip round inherit')],
  ['stroke-miterlimit', number],
  ['stroke-dasharray', value => value === 'none' || numericLists(value)],
  ['spreadMethod', oneOf('pad reflect repeat')],
  ['stop-color', validColor],
  ['color', validColor],
  ['font-family', value => value.length <= 256 && value.split(',').every(family =>
    /^(?:[\p{L}\p{N}_ -]+|"[\p{L}\p{N}_ -]+"|'[\p{L}\p{N}_ -]+')$/u.test(family.trim()))],
  ['font-weight', value => /^(?:normal|bold|bolder|lighter|[1-9]\d{0,2}|1000)$/.test(value)],
  ['font-style', oneOf('normal italic oblique')],
  ['text-anchor', oneOf('start middle end')],
  ['dominant-baseline', oneOf('auto text-bottom alphabetic ideographic middle central mathematical hanging text-top text-before-edge text-after-edge')],
  ['alignment-baseline', oneOf('auto baseline before-edge text-before-edge middle central after-edge text-after-edge ideographic alphabetic hanging mathematical')],
  ['paint-order', value => value === 'normal' || /^(?:fill|stroke|markers)(?: (?:fill|stroke|markers)){0,2}$/.test(value) &&
    new Set(value.split(' ')).size === value.split(' ').length],
  ['vector-effect', oneOf('none non-scaling-stroke')],
  ['lengthAdjust', oneOf('spacing spacingAndGlyphs')],
  ['dx', numericLists],
  ['dy', numericLists],
  ['rotate', value => numberList(value, 1, MAX_SVG_BYTES) !== null],
  ['xml:space', oneOf('default preserve')],
  ['data-kind', metadata], ['data-instance', metadata], ['data-dash', metadata],
  ['data-x', number], ['data-y', number], ['data-scale', number],
  ['data-points', value => pointData(value) || numberList(value, 2, MAX_SVG_BYTES) !== null],
]);

function validateImage(value: string) {
  const match = /^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) fail('unsafe_svg', '内嵌图片必须是 PNG 或 WebP 的 Base64 数据');
  const [, format, encoded] = match;
  if (encoded.length % 4 !== 0) fail('invalid_svg', '内嵌图片 Base64 无效');
  if (encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0) > 128 * 1024)
    fail('svg_too_complex', '单张内嵌图片超过 128 KiB');
  const decoded = atob(encoded);
  if (btoa(decoded) !== encoded) fail('invalid_svg', '内嵌图片 Base64 无效');
  const valid = format === 'png'
    ? decoded.startsWith('\x89PNG\r\n\x1A\n')
    : decoded.startsWith('RIFF') && decoded.slice(8, 12) === 'WEBP';
  if (!valid) fail('unsafe_svg', '内嵌图片内容与 MIME 不匹配');
}

interface Reference {
  id: string;
  kind: 'use' | 'paint' | 'clip';
}
interface ElementNode {
  name: string;
  attributes: Map<string, string>;
  children: (ElementNode | string)[];
  references: Reference[];
}
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);
function decodeXml(value: string) {
  return value.replace(/&(?:#(?:x[0-9a-fA-F]+|\d+)|[A-Za-z]+);|&/g, entity => {
    const code = entity.slice(1, -1);
    const named = entities.get(code);
    if (named) return named;
    if (!code.startsWith('#')) fail('invalid_svg', 'XML 实体无效');
    const point = code.startsWith('#x') ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    if (point > 0x10ffff) fail('invalid_svg', 'XML 字符引用越界');
    const decoded = String.fromCodePoint(point);
    if (nonXmlCharacters.test(decoded)) fail('invalid_svg', 'XML 字符引用无效');
    return decoded;
  });
}

class SvgParser {
  readonly ids = new Map<string, ElementNode>();
  private readonly stack: ElementNode[] = [];
  private readonly name = /[A-Za-z_][A-Za-z0-9_.:-]*/y;
  private readonly spaces = /[ \t\n\r]*/y;
  private offset = 0;
  private nodes = 0;
  private images = 0;
  private nestedSvg = 0;
  private root?: ElementNode;

  private readonly input: string;
  private readonly forComposition: boolean;
  constructor(input: string, forComposition: boolean) {
    this.input = input;
    this.forComposition = forComposition;
  }

  parse() {
    while (this.offset < this.input.length) {
      if (this.input[this.offset] !== '<') this.readText();
      else if (this.at('<!--')) this.readComment();
      else if (this.at('<?xml') && /[ \t\n\r]/.test(this.input[this.offset + 5] ?? '') && this.offset === 0) this.readDeclaration();
      else if (this.at('<!') || this.at('<?')) fail('unsafe_svg', '禁止 XML 声明以外的指令或标记声明');
      else if (this.at('</')) this.readClose();
      else this.readOpen();
    }
    if (!this.root || this.stack.length) fail('invalid_svg', 'SVG 根元素缺失或标签未闭合');
    return this.root;
  }

  private at(token: string) {
    return this.input.startsWith(token, this.offset);
  }

  private consume(token: string) {
    if (!this.at(token)) return false;
    this.offset += token.length;
    return true;
  }

  private skipSpace() {
    this.spaces.lastIndex = this.offset;
    const match = this.spaces.exec(this.input)!;
    this.offset = this.spaces.lastIndex;
    return match[0].length > 0;
  }

  private readName() {
    this.name.lastIndex = this.offset;
    const match = this.name.exec(this.input);
    if (!match) fail('invalid_svg', 'XML 名称无效');
    this.offset = this.name.lastIndex;
    return match[0];
  }

  private readText() {
    const end = this.input.indexOf('<', this.offset);
    const raw = this.input.slice(this.offset, end === -1 ? undefined : end);
    this.offset = end === -1 ? this.input.length : end;
    if (raw.includes(']]>')) fail('invalid_svg', 'XML 文本包含无效字符序列');
    const parent = this.stack.at(-1);
    if (parent && textElements.has(parent.name)) {
      this.countNode();
      parent.children.push(decodeXml(raw));
    } else if (!whitespace.test(raw)) fail('invalid_svg', '该位置不允许 SVG 文本');
  }

  private readComment() {
    const end = this.input.indexOf('--', this.offset + 4);
    if (end === -1 || this.input[end + 2] !== '>') fail('invalid_svg', 'XML 注释无效');
    if (this.forComposition) fail('invalid_svg', '楼层源含不会写入净化成品的 XML 注释，请保留原件复核');
    this.offset = end + 3;
  }

  private readDeclaration() {
    const end = this.input.indexOf('?>', this.offset + 5);
    if (end === -1 || !/^<\?xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])UTF-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>$/i.test(this.input.slice(this.offset, end + 2)))
      fail('invalid_svg', '仅支持 XML 1.0 UTF-8 声明');
    this.offset = end + 2;
  }

  private readClose() {
    this.offset += 2;
    const name = this.readName();
    this.skipSpace();
    const node = this.stack.pop();
    if (!this.consume('>') || node?.name !== name) fail('invalid_svg', 'SVG 标签闭合不匹配');
    if (name === 'svg') this.nestedSvg--;
  }

  private readOpen() {
    this.offset++;
    const name = this.readName();
    if (dangerousElements.has(name.toLowerCase())) fail('unsafe_svg', '禁止 SVG 元素 ' + name);
    if (!elements.has(name)) fail('invalid_svg', '未知 SVG 元素 ' + name);
    this.countNode();
    if (this.stack.length >= MAX_DEPTH || (name === 'svg' && this.nestedSvg >= 2))
      fail('svg_too_complex', 'SVG 嵌套深度超限');
    const parent = this.stack.at(-1);
    if (!parent && (this.root || name !== 'svg')) fail('invalid_svg', '文档必须只有一个 SVG 根元素');
    const node: ElementNode = { name, attributes: new Map(), children: [], references: [] };
    const seen = new Set<string>();
    while (true) {
      const separated = this.skipSpace();
      if (this.consume('/>')) break;
      if (this.consume('>')) {
        this.stack.push(node);
        if (name === 'svg') this.nestedSvg++;
        break;
      }
      if (!separated) fail('invalid_svg', 'SVG 属性必须使用空白分隔');
      const attr = this.readName();
      if (seen.has(attr)) fail('invalid_svg', '重复 SVG 属性');
      seen.add(attr);
      if (seen.size > MAX_ATTRIBUTES) fail('svg_too_complex', 'SVG 元素属性过多');
      this.skipSpace();
      if (!this.consume('=')) fail('invalid_svg', 'SVG 属性缺少值');
      this.skipSpace();
      const quote = this.input[this.offset++];
      if (quote !== '"' && quote !== "'") fail('invalid_svg', 'SVG 属性值必须加引号');
      const end = this.input.indexOf(quote, this.offset);
      const raw = this.input.slice(this.offset, end);
      if (end === -1 || raw.includes('<')) fail('invalid_svg', 'SVG 属性值无效');
      this.offset = end + 1;
      this.readAttribute(node, attr, decodeXml(raw.replace(/[\t\n\r]/g, ' ')));
    }
    if (name === 'image' && !node.attributes.has('href')) fail('invalid_svg', '内嵌图片缺少数据');
    if (name === 'use' && !node.attributes.has('href')) fail('invalid_svg', 'use 缺少内部引用');
    if (parent) parent.children.push(node);
    else this.root = node;
  }

  private countNode() {
    if (++this.nodes > MAX_NODES) fail('svg_too_complex', 'SVG 节点数超限');
  }

  private readAttribute(node: ElementNode, attr: string, decoded: string) {
    const value = decoded.trim();
    if (/^on/i.test(attr) || /^style$/i.test(attr)) fail('unsafe_svg', '禁止事件或行内样式');
    if (attr === 'xmlns' || attr.startsWith('xmlns:')) {
      if ((attr === 'xmlns' && decoded === SVG_NS) || (attr === 'xmlns:xlink' && decoded === XLINK_NS)) return;
      fail('unsafe_svg', '禁止非标准 SVG 命名空间');
    }
    if (attr === 'id') {
      if (!idPattern.test(decoded) || this.ids.has(decoded)) fail('invalid_svg', 'SVG 标识无效或重复');
      this.ids.set(decoded, node);
    } else if (attr === 'href' || attr === 'xlink:href') {
      if (node.attributes.has('href')) fail('invalid_svg', '重复 SVG 引用');
      if (node.name === 'image') {
        if (++this.images > 200) fail('svg_too_complex', '内嵌图片数量超限');
        validateImage(decoded);
      } else {
        if (node.name !== 'use' || !fragment.test(decoded)) fail('unsafe_svg', '只允许 use 引用内部标识');
        node.references.push({ id: decoded.slice(1), kind: 'use' });
      }
      attr = 'href';
    } else if (attr === 'clip-path' || attr === 'fill' || attr === 'stroke') {
      const reference = paintReference.exec(value);
      if (reference) node.references.push({ id: reference[1], kind: attr === 'clip-path' ? 'clip' : 'paint' });
      else if (/url\s*\(/i.test(value)) fail('unsafe_svg', '只允许引用内部渐变或裁剪路径');
      else if (value !== 'none' && value !== 'inherit' && (attr === 'clip-path' || !validColor(value)))
        fail('invalid_svg', 'SVG 填充、描边或裁剪无效');
    } else {
      const validate = attributes.get(attr);
      if (!validate) {
        if (this.forComposition) fail('invalid_svg', '自动拼版无法保留属性 ' + attr);
        return;
      }
      if (!validate(value)) fail('invalid_svg', 'SVG 属性无效 ' + attr);
    }
    node.attributes.set(attr, value);
  }
}

function checkReferences(root: ElementNode, ids: Map<string, ElementNode>) {
  const active = new Set<ElementNode>();
  type Cost = { nodes: number; depth: number; geometry: number };
  const costs = new Map<ElementNode, Cost>();
  function visit(node: ElementNode, level: number): Cost {
    if (active.has(node)) fail('invalid_svg', 'SVG 引用存在循环');
    if (level > MAX_EXPANDED_DEPTH) fail('svg_too_complex', 'SVG 引用展开深度超限');
    const cached = costs.get(node);
    if (cached) return cached;
    active.add(node);
    let nodes = 1, depth = 1;
    // 长路径可通过 use 多次绘制，节点数之外也限制展开后的几何数据量。
    let geometry = (node.attributes.get('d')?.length ?? 0) + (node.attributes.get('points')?.length ?? 0);
    const add = (child: ElementNode) => {
      const cost = visit(child, level + 1);
      nodes += cost.nodes;
      depth = Math.max(depth, cost.depth + 1);
      geometry += cost.geometry;
      if (nodes > MAX_EXPANDED_NODES || depth > MAX_EXPANDED_DEPTH || geometry > MAX_EXPANDED_GEOMETRY)
        fail('svg_too_complex', 'SVG 引用展开超限');
    };
    for (const child of node.children) if (typeof child !== 'string') add(child);
    for (const ref of node.references) {
      const target = ids.get(ref.id);
      if (!target || (ref.kind === 'clip' && target.name !== 'clipPath') ||
          (ref.kind === 'paint' && target.name !== 'linearGradient' && target.name !== 'radialGradient') ||
          (ref.kind === 'use' && !useTargets.has(target.name))) fail('invalid_svg', 'SVG 引用目标缺失或类型不匹配');
      add(target);
    }
    active.delete(node);
    const cost = { nodes, depth, geometry };
    costs.set(node, cost);
    return cost;
  }
  visit(root, 1);
}

const xmlEscape = (text: string) => text.replace(/[&<>"'\r\t\n]/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\r': '&#13;', '\t': '&#9;', '\n': '&#10;' })[char]!);
export function serialize(node: ElementNode): string {
  const attrs = [...node.attributes.keys()].sort().map(name => ' ' + name + '="' + xmlEscape(node.attributes.get(name)!) + '"').join('');
  const open = '<' + node.name + attrs;
  if (!node.children.length) return open + '/>';
  return open + '>' + node.children.map(child => typeof child === 'string' ? xmlEscape(child) : serialize(child)).join('') + '</' + node.name + '>';
}

export function parseSvg(input: Uint8Array, forComposition: boolean) {
  if (input.byteLength > MAX_SVG_BYTES) fail('svg_too_large', 'SVG 超过 2 MiB');
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    fail('invalid_svg', 'SVG 必须使用 UTF-8');
  }
  if (nonXmlCharacters.test(decoded)) fail('invalid_svg', '文档包含无效 XML 字符');
  const parser = new SvgParser(decoded.replace(/\r\n?/g, '\n'), forComposition);
  const root = parser.parse();
  const size = (name: 'width' | 'height') => root.attributes.get(name);
  const rawBox = root.attributes.get('viewBox');
  if (forComposition && (rawBox === undefined || size('width') === undefined || size('height') === undefined))
    fail('invalid_svg', '自动拼版要求显式的 width、height 和 viewBox');
  const dimensions = rawBox === undefined
    ? [0, 0, ...(['width', 'height'] as const).map(name => Number(size(name)?.replace(/px$/, '')))]
    : viewBox(rawBox)!;
  const [, , width, height] = dimensions;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    fail('invalid_svg', 'SVG 缺少有效的 viewBox 或宽高');
  for (const [name, logical] of [['width', width], ['height', height]] as const) {
    const value = size(name);
    if (value === undefined) root.attributes.set(name, String(logical));
    else if (length(value) <= 0) fail('invalid_svg', 'SVG 根元素宽高必须为正');
  }
  const box = dimensions.join(' ');
  root.attributes.set('viewBox', box);
  root.attributes.set('xmlns', SVG_NS);
  if (root.attributes.size > MAX_ATTRIBUTES) fail('svg_too_complex', '规范化后的根元素属性过多');
  checkReferences(root, parser.ids);
  return { root, ids: parser.ids, viewBox: box, width, height };
}

export function sanitizeSvg(input: Uint8Array) {
  const { root, viewBox: box, width, height } = parseSvg(input, false);
  const text = serialize(root);
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_SVG_BYTES) fail('svg_too_large', '净化后的 SVG 超过 2 MiB');
  return { bytes, text, viewBox: box, width, height };
}
