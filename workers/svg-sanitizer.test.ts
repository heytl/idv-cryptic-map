import { describe, expect, it } from 'vitest';
import { MAX_SVG_BYTES, sanitizeSvg, SvgSanitizeError } from './svg-sanitizer';

const encode = (text: string) => new TextEncoder().encode(text);
const clean = (text: string) => sanitizeSvg(encode(text));
const svg = (contents: string) => '<svg viewBox="0 0 5640 2520">' + contents + '</svg>';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=';
const image = '<image width="10" height="10" xlink:href="' + png + '"/>';
function reject(text: string, code: SvgSanitizeError['code']) {
  expect(() => clean(text)).toThrow(expect.objectContaining({ name: 'SvgSanitizeError', code }));
}

describe('SVG 规范化', () => {
  it('保留工具链的楼层渐变、裁剪、引用、路线标注和内嵌图标', () => {
    const map = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 5640 2520">' +
      '<defs><path id="native-icon" d="M1.5 2 l.3-.4z"/>' +
      '<clipPath id="mask"><rect width="120" height="130"/></clipPath></defs>' +
      '<g id="floor0_map-features" data-instance="45" clip-path="url(#mask)" transform="translate(60 74) rotate(45) scale(0.3)">' +
      '<defs><linearGradient id="floor0_stair-band-v" x1="0%" x2="100%"><stop offset=".1" stop-color="#5a6070" stop-opacity=".10"/></linearGradient></defs>' +
      '<path data-kind="stair-gradient-band" fill-rule="evenodd" fill="url(#floor0_stair-band-v)" opacity="0.251" d="M.5 3 A2 1 45 01 20 30 z"/>' +
      '<use xlink:href="#native-icon" stroke="#3c404e" stroke-linejoin="miter" stroke-width="4.266666666666667"/>'.repeat(115) +
      '</g></svg>';
    const marks = '<g id="route-annotations">' +
      '<polyline points="10,20 30,40" stroke="rgb(5, 15, 25)" fill="none" stroke-dasharray=" 12 8"/>' +
      '<text x="10" y="20" paint-order="stroke" font-family="system-ui, sans-serif" font-weight="700" dominant-baseline="central">路线 &amp; <tspan>入口 &#x1F6AA;</tspan></text>' +
      image + '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M1 2L3 4"/></svg></g>';
    const result = clean('<?xml version="1.0" encoding="UTF-8"?>\n<!--地图-->' + svg(map + marks));
    expect(result).toMatchObject({ viewBox: '0 0 5640 2520', width: 5640, height: 2520 });
    expect(result.text).toContain('data-instance="45" id="floor0_map-features"');
    expect(result.text).toContain('fill="url(#floor0_stair-band-v)" fill-rule="evenodd"');
    expect(result.text).toContain('<defs><linearGradient id="floor0_stair-band-v"');
    expect(result.text).toContain('stop-opacity=".10"');
    expect(result.text.match(/href="#native-icon"/g)).toHaveLength(115);
    expect(result.text).toContain('href="' + png + '"');
    expect(result.text).toContain('路线 &amp; <tspan>入口 🚪</tspan>');
    expect(result.text).not.toMatch(/<!--|<\?xml|xlink/);
    expect(sanitizeSvg(result.bytes).bytes).toEqual(result.bytes);
  });

  it('从 viewBox 或宽高得到逻辑尺寸并保留根图的显式视口', () => {
    expect(clean('<svg width="20px" height="12.5"/>')).toMatchObject({ viewBox: '0 0 20 12.5', width: 20, height: 12.5 });
    const vector = clean('<svg height="500" width="50%" viewBox="-4,2,120,300"/>');
    expect(vector).toMatchObject({ viewBox: '-4 2 120 300', width: 120, height: 300 });
    expect(vector.text).toContain('height="500" viewBox="-4 2 120 300" width="50%"');
    expect(clean('<svg viewBox="0 0 10 20" class="discarded"/>').text).toBe(
      '<svg height="20" viewBox="0 0 10 20" width="10" xmlns="http://www.w3.org/2000/svg"/>');
    expect(clean(svg('<image href="data:image/webp;base64,' + btoa('RIFF0000WEBP') + '"/>')).text).toContain('data:image/webp;base64,');
  });

  it.each([
    '<!DOCTYPE svg>', '<!ENTITY example "text">', '<?xml-stylesheet href="external.css"?>', '<![CDATA[]]>',
    '<script/>', '<foreignObject/>', '<animate/>', '<style/>', '<a/>', '<rect onload="x"/>', '<g style="fill:red"/>',
    '<g xmlns="urn:other"/>', '<use href="https://media.test/id.svg#path"/>',
    '<rect fill="url(https://media.test/a.svg)"/>', '<rect fill="url(&#x68;ttps://media.test/a.svg)"/>',
    '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>', '<image href="data:image/png;base64,PHN2Zy8+"/>',
  ])('拒绝不安全内容 %s', markup => reject(svg(markup), 'unsafe_svg'));

  it.each([
    '<rect', '<g></path>', '<g id="one"/><g id="one"/>', '<path id="not valid"/>',
    '<path d="L0 0"/>', '<path d="M0 0 Q10 10"/>', '<path d="M0 0 L1e999 1"/>',
    '<polyline points="0 1 2"/>', '<g transform="matrix(1 2 3)"/>', '<text font-family="x; color:red">a</text>',
    '<rect fill="url(#missing)"/>', '<use href="#missing"/>', '<g id="one"><use href="#one"/></g>',
    '<defs><clipPath id="clip"><use href="#shape"/></clipPath></defs><path id="shape" clip-path="url(#clip)"/>',
    '<rect fill="#invalid"/>', '<text>&unknown;</text>', '<text>&#0;</text>', '<image href="data:image/png;base64,Z"/>',
  ])('拒绝无效内容 %s', markup => reject(svg(markup), 'invalid_svg'));

  it('限制输入、深度、节点、元素属性、图片与引用展开', () => {
    expect(() => sanitizeSvg(new Uint8Array(MAX_SVG_BYTES + 1))).toThrow(expect.objectContaining({ code: 'svg_too_large' }));
    expect(() => sanitizeSvg(Uint8Array.of(0xc0, 0x80))).toThrow(expect.objectContaining({ code: 'invalid_svg' }));
    reject(svg('<g>'.repeat(32) + '</g>'.repeat(32)), 'svg_too_complex');
    reject(svg('<svg><svg/></svg>'), 'svg_too_complex');
    reject(svg('<rect/>'.repeat(30_000)), 'svg_too_complex');
    reject(svg('<g ' + Array.from({ length: 65 }, (_, i) => 'a' + i + '="a"').join(' ') + '/>'), 'svg_too_complex');
    reject(svg(image.repeat(201)), 'svg_too_complex');
    reject(svg('<image href="data:image/png;base64,' + 'AAAA'.repeat(44_000) + '"/>'), 'svg_too_complex');
    const group = (i: number) => '<g id="group' + i + '">' + ('<use href="#group' + (i - 1) + '"/>').repeat(2) + '</g>';
    reject(svg('<defs><g id="group0"/>' + Array.from({ length: 18 }, (_, i) => group(i + 1)).join('') + '</defs><use href="#group18"/>'),
      'svg_too_complex');
    reject(svg('<defs><path id="repeated" d="M0 0 ' + '1 2 '.repeat(2000) + '"/></defs>' + '<use href="#repeated"/>'.repeat(4400)),
      'svg_too_complex');
  });
});
