import { jsonError, type Env } from "./types";
import { isContentAssetKey } from '../packages/shared/src/media-paths.mjs';

export const SVG_CONTENT_TYPE = 'image/svg+xml; charset=utf-8';
export const IMMUTABLE_MEDIA_CACHE = 'public, max-age=31536000, immutable';
export const SVG_RESPONSE_HEADERS = {
  'Content-Type': SVG_CONTENT_TYPE,
  'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'none'; script-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
};

// 标签中的逗号属于标签内容，GET 和 HEAD 均按弱比较处理。
function matchesEntityTag(condition: string, etag: string): boolean {
  if (condition.trim() === '*') return true;
  const current = etag.replace(/^W\//, '');
  const item = /[ \t]*(?:(?:W\/)?("[!#-~\x80-\xff]*")[ \t]*)?(?:,|$)/y;
  let matched = false;
  while (item.lastIndex < condition.length) {
    const start = item.lastIndex;
    const token = item.exec(condition);
    if (!token || item.lastIndex === start) return false;
    if (token[1] === current) matched = true;
  }
  return matched;
}

export async function handleR2(request: Request, env: Env): Promise<Response> {
  function mediaError(status: number, code: string) {
    const error = jsonError(status, code);
    return request.method === 'HEAD' ? new Response(null, { status, headers: error.headers }) : error;
  }
  if (request.method !== "GET" && request.method !== "HEAD")
    return mediaError(405, "method_not_allowed");
  if (!env.MEDIA) return mediaError(503, "storage_not_configured");
  let key: string;
  try { key = decodeURIComponent(new URL(request.url).pathname.slice('/r2/'.length)); }
  catch { return mediaError(404, "not_found"); }
  // 只允许读图片目录，backups/ 等不对外
  if (!isContentAssetKey(key)) return mediaError(404, "not_found");
  const condition = request.headers.get('If-None-Match');
  function respond(obj: R2Object, body: ReadableStream | null, matched: boolean) {
    return new Response(body, {
      status: matched ? 304 : 200,
      headers: {
        "Content-Type": obj.httpMetadata?.contentType ?? "image/webp",
        "Cache-Control": obj.httpMetadata?.cacheControl ?? IMMUTABLE_MEDIA_CACHE,
        "Access-Control-Allow-Origin": "*",
        ETag: obj.httpEtag,
        ...(!matched && typeof obj.size === 'number' ? { 'Content-Length': String(obj.size) } : {}),
        ...(key.endsWith('.svg') ? { ...SVG_RESPONSE_HEADERS, 'Cache-Control': IMMUTABLE_MEDIA_CACHE } : {}),
      },
    });
  }
  if (request.method === 'HEAD' || condition) {
    const obj = await env.MEDIA.head(key);
    if (!obj) return mediaError(404, 'not_found');
    const matched = !!condition && matchesEntityTag(condition, obj.httpEtag);
    if (request.method === 'HEAD' || matched) return respond(obj, null, matched);
  }
  const obj = await env.MEDIA.get(key);
  if (!obj) return mediaError(404, 'not_found');
  // 两次读取之间对象可能变化，须对实际返回的版本重新比较。
  if (condition && matchesEntityTag(condition, obj.httpEtag)) {
    await obj.body.cancel?.();
    return respond(obj, null, true);
  }
  return respond(obj, obj.body, false);
}
