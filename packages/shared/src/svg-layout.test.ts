import { describe, expect, it } from 'vitest';
import { composeFloorSvg, planFloorLayout, type FloorLayoutOptions } from './svg-layout';
import { sanitizeSvg } from '#svg-layout-sanitizer';

const first = { floorId: 'B1', width: 6, height: 3 };
const second = { floorId: 'B2', width: 3, height: 8 };
const art = '<defs><clipPath id="clip"><rect width="50%" height="4"/></clipPath>' +
  '<linearGradient id="ink"><stop offset="0" stop-color="red"/></linearGradient>' +
  '<path id="abc" d="M0 0L9 9" stroke="#abc" fill="url(#ink)"/></defs>' +
  '<use xlink:href="#abc" clip-path="url(#clip)" stroke="url(#ink)"/><desc>#abc &amp; 说明</desc>';
function source(size = first, contents = art) {
  return { ...size, svg: `<svg width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}" xmlns:xlink="http://www.w3.org/1999/xlink">${contents}</svg>` };
}

describe('楼层布局', () => {
  it('保持清单顺序，以逻辑视口和明确边距定位奇数尺寸面板', () => {
    const options = { padding: { top: 2, right: 4, bottom: 1, left: 3 } };
    expect(planFloorLayout([second, first], 'horizontal', options)).toEqual({
      width: 76, height: 11, viewBox: '0 0 76 11',
      panels: [{ ...second, x: 3, y: 2 }, { ...first, x: 66, y: 4 }],
    });
    expect(planFloorLayout([first, second], 'vertical', { ...options, gap: 0 })).toEqual({
      width: 13, height: 14, viewBox: '0 0 13 14',
      panels: [{ ...first, x: 3, y: 2 }, { ...second, x: 4, y: 5 }],
    });
    expect(planFloorLayout([first], 'vertical')).toEqual({
      width: 6, height: 3, viewBox: '0 0 6 3', panels: [{ ...first, x: 0, y: 0 }],
    });
  });

  it('拒绝空、重复、无效尺寸及超过像素预算的布局', () => {
    for (const floors of [[], [first, first], [{ ...first, floorId: '' }],
      ...[0, -1, Infinity, NaN, 0.2, 16385].map(width => [{ ...first, width }]),
      [{ ...first, width: 4001, height: 4000 }], [{ ...first, width: 16384 }, second]]) {
      expect(() => planFloorLayout(floors, 'horizontal')).toThrow();
    }
    for (const opts of [{ gap: -1 }, { gap: null }, { padding: { top: NaN } },
      { padding: null }, { padding: { start: 8 } }, { align: 'end' }]) {
      expect(() => planFloorLayout([first], 'vertical', opts as FloorLayoutOptions)).toThrow();
    }
    expect(() => planFloorLayout([first], 'diagonal' as 'vertical')).toThrow();
  });
});

describe('楼层 SVG 合成', () => {
  it('复用排版，隔离相同的 defs 和引用，保留文字及颜色，结果可重复净化', () => {
    const floors = [source(), source(second)];
    const a = composeFloorSvg(floors, 'vertical');
    const b = composeFloorSvg(floors.map(f => ({ ...f, svg: new TextEncoder().encode(f.svg) })), 'vertical');
    expect(a).toEqual(b);
    expect(a).toMatchObject(planFloorLayout(floors, 'vertical'));
    expect(sanitizeSvg(a.bytes).bytes).toEqual(a.bytes);
    for (const index of [0, 1]) {
      for (const attr of ['id="floorN_abc"', 'href="#floorN_abc"', 'clip-path="url(#floorN_clip)"',
        'fill="url(#floorN_ink)"', 'stroke="url(#floorN_ink)"']) expect(a.text).toContain(attr.replace('N', String(index)));
    }
    expect(a.text.match(/stroke="#abc"/g)).toHaveLength(2);
    expect(a.text.match(/<desc>#abc &amp; 说明<\/desc>/g)).toHaveLength(2);
    expect(a.text).toContain('<svg height="8" viewBox="0 0 3 8" width="3" x="1" y="63">');
    expect(a.text).not.toContain('xlink:href');
  });

  it.each([
    '<svg width="6" height="3"/>', '<svg viewBox="0 0 6 3"/>',
    '<svg width="6" height="3" viewBox="1 0 6 3"/>',
    '<svg width="6" height="3" viewBox="0 0 12 6"/>',
    '<svg width="6%" height="3" viewBox="0 0 6 3"/>',
    ...['opacity=".5"', 'preserveAspectRatio="none"', 'overflow="visible"', 'transform="scale(2)"', 'x="2"']
      .map(attr => `<svg width="6" height="3" viewBox="0 0 6 3" ${attr}/>`),
    source(first, '<rect display="none"/>').svg,
    source(first, '<!--来源和许可信息-->').svg,
    source(first, '<g id="one"/><g id="one"/>').svg,
    source(first, '<use href="#missing"/>').svg,
    source(first, '<g id="one"><use href="#one"/></g>').svg,
    source(first, '<script/>').svg,
    source(first, '<svg width="1" height="1"/>').svg,
  ])('不支持的语义及不安全输入交由该方向人工保留 %s', svg => {
    expect(() => composeFloorSvg([{ ...first, svg }], 'horizontal')).toThrow();
  });

  it('所有输入及最终成品执行字节和复杂性限制', () => {
    for (const svg of [new Uint8Array(2 * 1024 * 1024 + 1), Uint8Array.of(0xc0, 0x80), '\uD800']) {
      expect(() => composeFloorSvg([{ ...first, svg }], 'horizontal')).toThrow();
    }
    const floor = source(first, '<path d="M0 0"/>'.repeat(15000));
    expect(() => composeFloorSvg([floor, { ...floor, floorId: 'B2' }], 'vertical')).toThrow(/节点/);
  });

  it('保留最长合法标识对应的引用', () => {
    const id = 'x'.repeat(128);
    const floor = source(first, `<defs><path id="${id}" d="M0 0L1 1"/></defs><use href="#${id}"/>`);
    expect(composeFloorSvg([floor], 'vertical').text).toContain('href="#long0_0"');
  });

  it('只有可证实全部笔画在面板内的直线图形才省去视口裁切', () => {
    const size = { floorId: 'F', width: 30, height: 30 };
    const contents = (x: number) => `<defs><path id="p" d="M0 0L5 6"/></defs>
      <use href="#p" stroke="red" stroke-width="1" transform="translate(${x},7) rotate(90)"/>`;
    const render = (body: string) => composeFloorSvg([source(size, body)], 'vertical').text;
    expect(render(contents(12)).match(/<svg /g)).toHaveLength(1);
    for (const xml of [contents(8), '<rect x="29" y="10" width="5" height="5"/>',
      '<rect x="5%" y="3" width="5" height="5"/>', '<path d="M2 2C3 90 40 1 10 5"/>',
      '<g transform="scale(500000)"><rect x="1" y="1" width="1" height="1"/></g>']) {
      expect(render(xml).match(/<svg /g)).toHaveLength(2);
    }
  });
});
