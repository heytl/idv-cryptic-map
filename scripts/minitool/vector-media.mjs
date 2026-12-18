export const mediaPathPattern = /^media\/[a-f0-9]{64}\.(?:webp|svg)$/;

function presentationViews(layout) {
  return [...Object.values(layout.presentation?.full ?? {}), ...Object.values(layout.presentation?.floors ?? {})];
}

export function collectPublicMediaRefs(config) {
  const refs = [];
  for (const layout of config.layouts) {
    for (const image of Object.values(layout.floorImages)) refs.push([image, 'url']);
    if (layout.floorRegions) refs.push([layout.floorRegions, 'sourceUrl']);
    for (const entrance of layout.entrances) {
      for (const key of ['imageUrl', 'thumbUrl']) if (Object.hasOwn(entrance, key)) refs.push([entrance, key]);
      if (entrance.vector) refs.push([entrance.vector, 'svgUrl']);
    }
    for (const view of presentationViews(layout)) {
      refs.push([view, 'svgUrl']);
      for (const key of ['rasterUrl', 'routeSvgUrl']) if (Object.hasOwn(view, key)) refs.push([view, key]);
      for (const route of view.routes ?? []) refs.push([route, 'routeSvgUrl'], [route, 'rasterUrl']);
    }
  }
  if (refs.some(([item, key]) => typeof item[key] !== 'string' || !item[key])) throw Error('Missing map image URL');
  return refs;
}

export function rewriteMinitoolMedia(config, resolveUrl) {
  for (const [item, key] of collectPublicMediaRefs(config)) item[key] = resolveUrl(item[key]);
  return config;
}

// 原始公开配置在投影前通过共享协议校验。
export function prepareMinitoolConfig(config) {
  return structuredClone(config);
}

export function capturedMediaPath(url, mediaIndex, endpoint) {
  const source = endpoint && new URL(url, endpoint);
  const path = source ? mediaIndex.get(source.href) : url.slice(1);
  if ((!endpoint && !url.startsWith('/')) || !mediaPathPattern.test(path ?? '')) throw Error('Missing or invalid captured media');
  if (source) {
    const extension = source.pathname.match(/\.(webp|svg)$/)?.[1];
    const digest = source.pathname.match(/\/([a-f0-9]{8}|[a-f0-9]{64})\.(?:webp|svg)$/)?.[1];
    if (!extension || !path.endsWith('.' + extension) || (digest && !path.startsWith('media/' + digest)))
      throw Error('Captured media does not match source URL');
  }
  return path;
}

export function assertSafeSvg(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
    .replace(/^<\?xml\s+[^?]*\?>\s*/, '');
  const selfClosingRoot = /^<svg(?:\s+[^=\s<>]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/>$/;
  if (!/^<svg(?=[\s/>])/.test(text) || (!text.endsWith('</svg>') && !selfClosingRoot.test(text))) throw Error('Expected SVG root');
  // 标准命名空间声明不是资源引用。
  const body = text.replace(/\sxmlns(:xlink)?=(["'])(http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink))\2/g,
    (attribute, prefix, _quote, namespace) => namespace.endsWith(prefix ? '/xlink' : '/svg') ? '' : attribute);
  if (/<\s*(?:[\w.-]+:)?(?:script|foreignObject|style)\b|\son[\w:-]*\s*=|<!\s*(?:DOCTYPE|ENTITY)|<\?|javascript\s*:|data\s*:\s*image\/svg\+xml|https?:\/\/|\u0000/i.test(body)) {
    throw Error('Unsafe SVG');
  }
  for (const match of body.matchAll(/\b(?:href|src|xml:base)\s*=\s*(["'])(.*?)\1/gs)) {
    if (!/^#[\w.:-]+$|^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(match[2])) throw Error('Unsafe SVG reference');
  }
  for (const match of body.matchAll(/url\(([^)]*)\)/gi)) {
    if (!/^#[\w.:-]+$/.test(match[1].trim())) throw Error('Unsafe SVG paint reference');
  }
}
