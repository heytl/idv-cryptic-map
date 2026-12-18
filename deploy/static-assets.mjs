// 仅匹配曾由前台声明的地址，保留媒体、静态文件和未知路径自己的响应。
const segment = '[^/]+';
const pair = `${segment}/${segment}`;
const layout = `${segment}(?:/${segment})?`;
const suffix = detail => `(?:/${segment}|/${detail}/${layout})?`;
export const retiredPath = new RegExp(
  `^(?!.*\\.[a-z0-9]+/?$)/(?:maps(?:/${pair}/${segment}${suffix('layout')})?` +
  `|layouts(?:/${pair}(?:/${layout})?)?` +
  `|(?:hard|nightmare)/${segment}${suffix('map')}` +
  `|v2(?:/${pair}${suffix('map')})?` +
  '|(?:v1|legacy|map|dir)(?:/.*)?)/?$',
  'i',
);
export const appendixPath = /^\/(?:about|changelog)\/?$/i;
export const shortLayoutPath = /^\/(S(?:0|[1-9]\d*))\/([0-4])\/([1-9]\d{0,2})$/;
export const seasonDocumentPath = /^\/S\d+(?:\/|$)/;
export function isRetiredPath(path) {
  return retiredPath.test(path);
}

export function isDocumentRequest(method, accept) {
  return (method === 'GET' || method === 'HEAD') && /(?:^|,)\s*text\/html(?:[;,\s]|$)/i.test(accept);
}

export function isAppNavigationPath(path) {
  return appendixPath.test(path) || shortLayoutPath.test(path);
}

export function isSpaNavigation(path, method = 'GET', accept = '') {
  return isDocumentRequest(method, accept) && isAppNavigationPath(path);
}

export function retiredDocumentResponse(path, method, accept) {
  if (!isDocumentRequest(method, accept) || !isRetiredPath(path)) return null;
  // 显式空片段阻止浏览器从旧 pathname 继承任意 hash；应用启动时移除空的 #。
  return new Response(null, {
    status: 302,
    headers: { Location: '/#', 'Cache-Control': 'no-store', Vary: 'Accept' },
  });
}

