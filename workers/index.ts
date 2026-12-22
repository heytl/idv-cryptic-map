import {
  assetKeysV4 as assetKeys,
  beijingDay,
  dayOffset,
  FEEDBACK_MAX_BODY_BYTES,
  toPublicMapConfigV6,
  findOfficialLayoutInConfig,
  projectLegacyConfig,
  validateStatsQuery,
  type StatsQuery,
} from "../packages/shared/src/index";
import {
  checkedConfig,
  exportContent,
  importContent,
  restoreContent,
  saveContent,
  ServiceError,
} from "../packages/server/src/content";
import {
  buildLegacyChangelogSeedRecords,
  normalizePublishedAt,
  parseAdminChangelogQuery,
  validateChangelogInput,
} from "../packages/server/src/changelog";
import {
  dailyIpHash,
  parseAdminFeedbackQuery,
  validateFeedbackPatch,
  validateFeedbackSubmission,
} from "../packages/server/src/feedback";
import { makeVisit } from "../packages/server/src/telemetry";
import {
  CloudflareAssets,
  CloudflareAuth,
  CloudflareContent,
  D1Changelogs,
  D1Feedback,
  D1Statistics,
} from "./cloudflare";
import { handleR2, SVG_CONTENT_TYPE, SVG_RESPONSE_HEADERS } from "./media";
import { MAX_SVG_BYTES, sanitizeSvg, SvgSanitizeError } from "./svg-sanitizer";
import { runSnapshot } from "./snapshot";
import { telemetryClient } from "./telemetry-source";
import { jsonError, jsonResponse, type Env } from "./types";
import { IMAGE_KINDS as KINDS, isContentAssetKey } from '../packages/shared/src/media-paths.mjs';
import { isDocumentRequest, isSpaNavigation, retiredDocumentResponse, seasonDocumentPath, shortLayoutPath } from '../deploy/static-assets.mjs';

const RETIRED = new Set([
  "/maps.json",
  "/api/maps",
  "/api/images",
  "/api/backups",
  "/api/preview",
  "/api/restore",
]);
async function bytes(request: Request, max: number, limitCode = "body_too_large"): Promise<Uint8Array> {
  if (Number(request.headers.get("Content-Length")) > max)
    throw new ServiceError(413, limitCode);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const r = await reader.read();
    if (r.done) break;
    size += r.value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new ServiceError(413, limitCode);
    }
    chunks.push(r.value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
async function body(request: Request, max = 2 * 1024 * 1024): Promise<any> {
  try {
    return JSON.parse(new TextDecoder().decode(await bytes(request, max)));
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError(400, "bad_json");
  }
}
async function hash(buffer: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function webp(buffer: ArrayBuffer) {
  const b = new Uint8Array(buffer);
  return (
    b.length >= 12 &&
    new TextDecoder().decode(b.slice(0, 4)) === "RIFF" &&
    new TextDecoder().decode(b.slice(8, 12)) === "WEBP"
  );
}
function looksLikeSvg(file: File, buffer: ArrayBuffer) {
  return file.type.toLowerCase().includes('svg') || file.name.toLowerCase().endsWith('.svg') ||
    /^(?:<svg(?=[\s/>]|$)|<\?xml|<!--)/.test(new TextDecoder().decode(buffer.slice(0, 512)).trimStart());
}
function checkedSvg(buffer: ArrayBuffer) {
  try {
    return sanitizeSvg(new Uint8Array(buffer));
  } catch (error) {
    if (error instanceof SvgSanitizeError)
      throw new ServiceError(error.code === 'svg_too_large' ? 413 : 400, error.code, error.message);
    throw error;
  }
}
function statsQuery(url: URL): StatsQuery {
  const today = beijingDay();
  const q = {
    from: url.searchParams.get("from") || dayOffset(today, -6),
    to: url.searchParams.get("to") || today,
    gameMapId: url.searchParams.get("gameMapId") || undefined,
    mode: url.searchParams.get("mode") || undefined,
  };
  if (!validateStatsQuery(q))
    throw new ServiceError(400, "invalid_date_range", "日期需在最近 90 天内");
  return q;
}

function parsePositiveIntId(raw: string): number {
  if (!/^[1-9]\d{0,9}$/.test(raw)) {
    throw new ServiceError(400, "invalid_payload", "无效的记录编号");
  }
  return Number.parseInt(raw, 10);
}

function isFeedbackOriginAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  const requestOrigin = new URL(request.url).origin;
  if (env.TELEMETRY_ORIGIN) {
    return requestOrigin === env.TELEMETRY_ORIGIN && origin === env.TELEMETRY_ORIGIN;
  }
  return origin === requestOrigin;
}

function feedbackClientIp(request: Request, env: Env): string {
  const headerName = env.TRUST_PROXY_IP_HEADER?.trim();
  if (headerName && /^[A-Za-z0-9-]+$/.test(headerName)) {
    const trusted = request.headers.get(headerName)?.split(",")[0]?.trim();
    if (trusted) return trusted;
  }
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(etag);
}

const fileExtension = /\.[a-z0-9]+$/i;

async function documentAsset(request: Request, env: Env, path: string, status = 200) {
  const url = new URL(request.url);
  url.pathname = path;
  url.search = '';
  const response = await env.ASSETS.fetch(new Request(url, {
    method: request.method,
    headers: request.headers,
  }));
  if (status === 200) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-cache, must-revalidate');
  return new Response(request.method === 'HEAD' ? null : await response.arrayBuffer(), {
    status,
    headers,
  });
}

async function shortLayoutDocument(request: Request, env: Env, repo: CloudflareContent) {
  if (!['GET', 'HEAD'].includes(request.method))
    return jsonError(405, 'method_not_allowed');
  if (!isDocumentRequest(request.method, request.headers.get('Accept') || ''))
    return jsonError(404, 'not_found');
  const match = new URL(request.url).pathname.match(shortLayoutPath);
  if (!match)
    return documentAsset(request, env, '/404', 404);
  try {
    const config = await repo.read();
    const [, season, difficulty, number] = match;
    const matches = findOfficialLayoutInConfig(toPublicMapConfigV6(config, '/r2', '/r2', true), season, difficulty, number);
    if (matches.length === 1)
      return documentAsset(request, env, '/');
  } catch (error) {
    if (error instanceof ServiceError && error.status === 503) throw error;
    if (!(error instanceof ServiceError)) throw error;
  }
  return documentAsset(request, env, '/404', 404);
}

export async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const accept = request.headers.get('Accept') || '';
  const retired = retiredDocumentResponse(path, request.method, accept);
  if (retired) return retired;
  const repo = new CloudflareContent(env);
  const storage = new CloudflareAssets(env, url.origin);
  if (["/maps-v2.json", "/maps-v3.json", "/api/public/v2/maps"].includes(path))
    return new Response(JSON.stringify({ error: "client_upgrade_required", detail: "请升级客户端并使用 /maps-v4.json" }), {
      status: 410, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
    });
  if (RETIRED.has(path) || path.startsWith("/api/admin/v2/"))
    return jsonError(410, "retired", "请使用当前正式版本");
  if (path.startsWith("/r2/")) return handleR2(request, env);
  if (path.startsWith("/_vercel/")) return new Response(null, { status: 404 });
  if (
    path === "/maps-v4.json" || path === "/maps-v5.json" || path === '/maps-v6.json'
  ) {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "If-None-Match",
      "Access-Control-Expose-Headers": "ETag",
      "Cache-Control": "no-cache, must-revalidate",
    };
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    if (!["GET", "HEAD"].includes(request.method))
      return jsonError(405, "method_not_allowed");
    const config = await repo.read();
    const protocol = path === '/maps-v6.json' ? 6 : path === "/maps-v5.json" ? 5 : 4;
    const includeBaseMaps = protocol === 6 && url.searchParams.get("catalog") === "layouts";
    const etag = `"maps-v${protocol}${includeBaseMaps ? '-layouts' : ''}-${config.version}${env.RELATIVE_MEDIA_URLS === '1' ? '-relative' : ''}${protocol === 6 ? '-official-ssot' : ''}"`;
    const responseHeaders = { ...headers, ETag: etag };
    if (request.headers.get("If-None-Match") === etag)
      return new Response(null, { status: 304, headers: responseHeaders });
    const base = env.RELATIVE_MEDIA_URLS === '1' ? '/r2' : new URL(env.IMG_BASE_URL || "/r2", url.origin).href;
    const svgBase = env.RELATIVE_MEDIA_URLS === '1' ? '/r2' : new URL('/r2', url.origin).href;
    const output = protocol === 6 ? toPublicMapConfigV6(config, base, svgBase, includeBaseMaps) : projectLegacyConfig(config, base, protocol);
    return request.method === "HEAD"
      ? new Response(null, { headers: responseHeaders })
      : jsonResponse(output, 200, responseHeaders);
  }
  if (path === "/changelog.json") {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "If-None-Match",
      "Access-Control-Expose-Headers": "ETag",
      "Cache-Control": "no-cache, must-revalidate",
    };
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    if (!["GET", "HEAD"].includes(request.method))
      return jsonError(405, "method_not_allowed");
    if (!env.STATS)
      return jsonError(503, "statistics_not_configured");
    const rawLimit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
    const rawOffset = Number.parseInt(url.searchParams.get("offset") || "0", 10);
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? rawLimit : 50));
    const offset = Math.max(0, Math.min(10000, Number.isFinite(rawOffset) ? rawOffset : 0));
    const changelogs = new D1Changelogs(env.STATS);
    const revision = await changelogs.revision();
    const etag = `"changelog-v1-${revision}${limit !== 50 || offset !== 0 ? `-${limit}-${offset}` : ""}"`;
    const responseHeaders = { ...headers, ETag: etag };
    if (etagMatches(request.headers.get("If-None-Match"), etag))
      return new Response(null, { status: 304, headers: responseHeaders });
    if (request.method === "HEAD")
      return new Response(null, { headers: responseHeaders });
    const payload = await changelogs.listPublic(limit, offset);
    const actualEtag = `"changelog-v1-${payload.revision}${limit !== 50 || offset !== 0 ? `-${limit}-${offset}` : ""}"`;
    return jsonResponse(payload, 200, { ...headers, ETag: actualEtag });
  }
  if (path === "/feedback") {
    if (request.method !== "POST") return jsonError(405, "method_not_allowed");
    if (!isFeedbackOriginAllowed(request, env))
      return jsonError(403, "origin_not_allowed");
    if (!env.STATS)
      return jsonError(503, "statistics_not_configured");
    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
      return jsonError(415, "json_required");
    const ip = feedbackClientIp(request, env);
    if (env.FEEDBACK_LIMITER) {
      const limited = await env.FEEDBACK_LIMITER.limit({ key: ip });
      if (!limited.success) return jsonError(429, "rate_limited", "当前提交较多，请稍后再试");
    }
    const rawBody = await body(request, FEEDBACK_MAX_BODY_BYTES);
    const now = new Date();
    const day = beijingDay(now);
    const feedbackRepo = new D1Feedback(env.STATS);
    const salt = await feedbackRepo.getOrCreateDailySalt(day);
    const ipHash = await dailyIpHash(ip, day, salt);
    const record = await validateFeedbackSubmission(rawBody, {
      ipHash,
      userAgent: request.headers.get("User-Agent"),
    });
    const receipt = await feedbackRepo.submit(record, now);
    return jsonResponse(receipt, 201, { "Cache-Control": "no-store" });
  }
  if (path === "/telemetry/events") {
    if (request.method !== "POST") return jsonError(405, "method_not_allowed");
    const client = telemetryClient(request, env);
    if (!client)
      return jsonError(403, "origin_not_allowed");
    if (!env.STATS || !env.TELEMETRY_LIMITER)
      return jsonError(503, "statistics_not_configured");
    if (!request.headers.get("Content-Type")?.startsWith("application/json"))
      return jsonError(415, "json_required");
    const limited = await env.TELEMETRY_LIMITER.limit({
      key: request.headers.get("CF-Connecting-IP") || "unknown",
    });
    if (!limited.success) return jsonError(429, "rate_limited");
    const event = makeVisit(await body(request, 2048), await repo.read());
    event.client = client;
    await new D1Statistics(env.STATS).record(event);
    return new Response(null, {
      status: 204,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (path.startsWith("/api/")) {
    if (!(await new CloudflareAuth(env).authenticate(request)))
      return jsonError(401, "unauthorized");
    if (path.startsWith('/api/admin/v3/')) return jsonError(409, 'admin_upgrade_required', '请刷新并使用新版后台');
    if (path === '/api/admin/v4/capabilities' && request.method === 'GET')
      return jsonResponse({ layeredSourceWrites: repo.atomicVersionWrites }, 200, { 'Cache-Control': 'no-store' });
    if (path === "/api/admin/v4/maps") {
      if (request.method === "GET")
        return jsonResponse(await repo.read(), 200, {
          "Cache-Control": "no-store",
        });
      if (request.method === "PUT") {
        const b = await body(request);
        return jsonResponse(
          await saveContent(repo, storage, b.config, b.baseVersion),
        );
      }
      return jsonError(405, "method_not_allowed");
    }
    if (path === "/api/admin/v4/images" && request.method === "POST") {
      const raw = await bytes(request, 20 * 1024 * 1024);
      const form = await new Response(raw.buffer as ArrayBuffer, {
        headers: { "Content-Type": request.headers.get("Content-Type") || "" },
      }).formData();
      const kind = String(form.get("kind")) as keyof typeof KINDS;
      const file = form.get("file");
      if (!Object.hasOwn(KINDS, kind) || !(file instanceof File))
        return jsonError(400, "invalid_image");
      const buffer = await file.arrayBuffer();
      if (webp(buffer)) {
        const digest = await hash(buffer);
        const key = `maps/${KINDS[kind]}/${digest}.webp`;
        await storage.put(key, buffer, "image/webp", digest);
        return jsonResponse({ asset: { key }, url: storage.url(key) });
      }
      if (!looksLikeSvg(file, buffer))
        return jsonError(400, file.name.toLowerCase().endsWith('.webp') ? 'invalid_webp' : 'unsupported_media_type');
      const { bytes: clean, viewBox, width, height } = checkedSvg(buffer);
      const digest = await hash(clean.buffer);
      const key = `maps/${KINDS[kind]}/${digest}.svg`;
      await storage.put(key, clean.buffer, SVG_CONTENT_TYPE, digest);
      return jsonResponse({ asset: { key }, url: storage.url(key), mime: 'image/svg+xml', viewBox, width, height });
    }
    if (path === "/api/admin/v4/export" && request.method === "GET")
      return jsonResponse(await exportContent(repo, storage), 200, {
        "Cache-Control": "no-store",
      });
    if (path === "/api/admin/v4/assets") {
      const key = url.searchParams.get("key") || "";
      if (!isContentAssetKey(key))
        return jsonError(400, "invalid_asset_key");
      const svg = key.endsWith('.svg');
      if (request.method === "GET") {
        const a = await storage.get(key);
        return a
          ? new Response(a.bytes, {
              headers: {
                "Content-Type": a.contentType,
                ...(svg ? SVG_RESPONSE_HEADERS : {}),
                "Cache-Control": "no-store",
              },
            })
          : jsonError(404, "not_found");
      }
      if (request.method === "PUT") {
        const buffer = (await bytes(request, svg ? MAX_SVG_BYTES : 20 * 1024 * 1024, svg ? 'svg_too_large' : undefined))
          .buffer as ArrayBuffer;
        if (!svg && !webp(buffer)) return jsonError(400, "invalid_webp");
        const digest = await hash(buffer);
        if (request.headers.get("X-Content-SHA256") !== digest)
          return jsonError(400, "checksum_mismatch");
        if (svg) {
          if (await hash(checkedSvg(buffer).bytes.buffer) !== digest) return jsonError(400, 'noncanonical_svg');
          if (!key.endsWith(`/${digest}.svg`)) return jsonError(400, 'asset_key_checksum_mismatch');
        }
        const existing = await storage.get(key);
        if (existing && (await hash(existing.bytes)) !== digest)
          return jsonError(409, "immutable_asset_conflict");
        if (!existing) await storage.put(key, buffer, svg ? SVG_CONTENT_TYPE : "image/webp", digest);
        return jsonResponse({ key, sha256: digest });
      }
    }
    if (path === "/api/admin/v4/import" && request.method === "POST") {
      const b = await body(request);
      const manifest = b.manifest;
      if (
        manifest?.format !== "idv-content" ||
        ![1, 2].includes(manifest.formatVersion) ||
        !Array.isArray(manifest.assets)
      )
        return jsonError(400, "invalid_manifest");
      const config = checkedConfig(manifest.config);
      const keys = assetKeys(config);
      const supplied = manifest.assets
        .map((a: { key: string }) => a.key)
        .sort();
      if (JSON.stringify(keys) !== JSON.stringify(supplied))
        return jsonError(400, "asset_manifest_mismatch");
      for (const asset of manifest.assets) {
        const existing = await storage.get(asset.key);
        if (
          !existing ||
          typeof asset.sha256 !== "string" ||
          (await hash(existing.bytes)) !== asset.sha256
        )
          return jsonError(400, "asset_checksum_mismatch");
      }
      return jsonResponse(await importContent(repo, storage, config, b.baseVersion));
    }
    if (path === "/api/admin/v4/backups" && request.method === "GET")
      return jsonResponse({ backups: await repo.backups() });
    if (path === "/api/admin/v4/restore" && request.method === "POST") {
      const b = await body(request);
      return jsonResponse(await restoreContent(repo, storage, String(b.key), b.baseVersion));
    }
    if (path === "/api/admin/v4/changelogs") {
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const changelogs = new D1Changelogs(env.STATS);
      if (request.method === "GET") {
        const q = parseAdminChangelogQuery(url);
        return jsonResponse(await changelogs.listAdmin(q), 200, {
          "Cache-Control": "no-store",
        });
      }
      if (request.method === "POST") {
        const now = new Date();
        const input = validateChangelogInput(await body(request, 64 * 1024), now);
        return jsonResponse(
          await changelogs.create(input, now.toISOString()),
          201,
          { "Cache-Control": "no-store" },
        );
      }
      return jsonError(405, "method_not_allowed");
    }
    if (path === "/api/admin/v4/changelogs/seed-legacy") {
      if (request.method !== "POST") return jsonError(405, "method_not_allowed");
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const changelogs = new D1Changelogs(env.STATS);
      const seedRecords = buildLegacyChangelogSeedRecords();
      return jsonResponse(
        await changelogs.seedLegacy(seedRecords, new Date().toISOString()),
        201,
        { "Cache-Control": "no-store" },
      );
    }
    const changelogActionMatch = path.match(/^\/api\/admin\/v4\/changelogs\/([^/]+)\/(publish|unpublish)$/);
    if (changelogActionMatch) {
      if (request.method !== "POST") return jsonError(405, "method_not_allowed");
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const id = parsePositiveIntId(changelogActionMatch[1]!);
      const action = changelogActionMatch[2]!;
      const changelogs = new D1Changelogs(env.STATS);
      const nowIso = new Date().toISOString();
      if (action === "publish") {
        let opts: { notifyPopup?: boolean; publishedAt?: string } = {};
        const rawBytes = await bytes(request, 16 * 1024);
        if (rawBytes.byteLength > 0) {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(new TextDecoder().decode(rawBytes));
          } catch {
            throw new ServiceError(400, "bad_json");
          }
          if (parsed && typeof parsed === "object") {
            if (parsed.notifyPopup !== undefined) {
              if (typeof parsed.notifyPopup !== "boolean") {
                throw new ServiceError(400, "invalid_changelog", "弹窗推送标记无效");
              }
              opts.notifyPopup = parsed.notifyPopup;
            }
            if (parsed.publishedAt !== undefined && parsed.publishedAt !== null && parsed.publishedAt !== "") {
              opts.publishedAt = normalizePublishedAt(parsed.publishedAt) ?? undefined;
            }
          }
        }
        return jsonResponse(await changelogs.publish(id, opts, nowIso), 200, {
          "Cache-Control": "no-store",
        });
      }
      return jsonResponse(await changelogs.unpublish(id, nowIso), 200, {
        "Cache-Control": "no-store",
      });
    }
    const changelogItemMatch = path.match(/^\/api\/admin\/v4\/changelogs\/([^/]+)$/);
    if (changelogItemMatch) {
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const id = parsePositiveIntId(changelogItemMatch[1]!);
      const changelogs = new D1Changelogs(env.STATS);
      if (request.method === "PUT") {
        const now = new Date();
        const input = validateChangelogInput(await body(request, 64 * 1024), now);
        return jsonResponse(
          await changelogs.update(id, input, now.toISOString()),
          200,
          { "Cache-Control": "no-store" },
        );
      }
      if (request.method === "DELETE") {
        await changelogs.remove(id);
        return jsonResponse({ deleted: true, id }, 200, {
          "Cache-Control": "no-store",
        });
      }
      return jsonError(405, "method_not_allowed");
    }
    if (path === "/api/admin/v4/feedback/summary") {
      if (request.method !== "GET") return jsonError(405, "method_not_allowed");
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      return jsonResponse(await new D1Feedback(env.STATS).summary(), 200, {
        "Cache-Control": "no-store",
      });
    }
    if (path === "/api/admin/v4/feedback") {
      if (request.method !== "GET") return jsonError(405, "method_not_allowed");
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const q = parseAdminFeedbackQuery(url);
      return jsonResponse(await new D1Feedback(env.STATS).list(q), 200, {
        "Cache-Control": "no-store",
      });
    }
    const feedbackItemMatch = path.match(/^\/api\/admin\/v4\/feedback\/([^/]+)$/);
    if (feedbackItemMatch) {
      if (!env.STATS)
        return jsonError(503, "statistics_not_configured", "数据库尚未配置");
      const id = parsePositiveIntId(feedbackItemMatch[1]!);
      const feedbackRepo = new D1Feedback(env.STATS);
      if (request.method === "PATCH") {
        const patch = validateFeedbackPatch(await body(request, 16 * 1024));
        return jsonResponse(
          await feedbackRepo.update(id, patch, new Date().toISOString()),
          200,
          { "Cache-Control": "no-store" },
        );
      }
      if (request.method === "DELETE") {
        await feedbackRepo.remove(id);
        return jsonResponse({ deleted: true, id }, 200, {
          "Cache-Control": "no-store",
        });
      }
      return jsonError(405, "method_not_allowed");
    }
    if (
      ["/api/admin/stats", "/api/admin/stats/export"].includes(path) &&
      request.method === "GET"
    ) {
      if (!env.STATS)
        return jsonError(
          503,
          "statistics_not_configured",
          "统计数据库尚未配置",
        );
      const stats = new D1Statistics(env.STATS);
      const q = statsQuery(url);
      if (path.endsWith("/export"))
        return jsonResponse(
          {
            format: "idv-visits",
            formatVersion: 1,
            query: q,
            events: await stats.export(q),
            dictionaries: await repo.read().then(c => ({ modes: c.difficulties, entrances: c.entranceTypes, gameMaps: c.gameMaps.map(m => ({ id: m.id, name: m.name })), layouts: c.layouts.map(l => ({ id: l.id, name: l.displayName })) })),
          },
          200,
          { "Cache-Control": "no-store" },
        );
      const report = await stats.report(q);
      const c = await repo.read();
      const mapNames = new Map(c.gameMaps.map(m => [m.id, m.name]));
      const layoutNames = new Map(c.layouts.map(l => [String(l.id), `${mapNames.get(l.gameMapId) ?? l.gameMapId} · ${l.displayName}`]));
      for (const r of report.gameMaps)
        r.label = mapNames.get(r.key) || r.key;
      for (const r of report.layouts) {
        r.label = layoutNames.get(r.key) || r.key;
      }
      const modeNames = new Map(c.difficulties.map(d => [d.id, d.name])), entryNames = new Map(c.entranceTypes.map(e => [e.id, e.name]));
      for (const r of report.modes) r.label = modeNames.get(r.key) ?? r.key;
      for (const r of report.entrances) r.label = entryNames.get(r.key) ?? r.key;
      for (const r of report.modes) if (!modeNames.has(r.key)) modeNames.set(r.key, r.key);
      if (q.mode && !modeNames.has(q.mode)) modeNames.set(q.mode, q.mode);
      report.modeOptions = [...modeNames].map(([value, label]) => ({ value, label }));
      return jsonResponse(report, 200, { "Cache-Control": "no-store" });
    }
    return jsonError(404, "not_found");
  }
  if (seasonDocumentPath.test(path))
    return shortLayoutDocument(request, env, repo);
  if (isSpaNavigation(path, request.method, accept))
    return documentAsset(request, env, '/');
  if (path !== '/' && path !== '/index.html' && !/^\/(?:admin)(?:\/|$)/.test(path) &&
      isDocumentRequest(request.method, accept) && !fileExtension.test(path))
    return documentAsset(request, env, '/404', 404);
  return env.ASSETS.fetch(request);
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (e) {
      if (e instanceof ServiceError)
        return jsonError(e.status, e.code, e.message);
      console.error("request_failed", e);
      return jsonError(500, "internal_error");
    }
  },
  async scheduled(_event: ScheduledController, env: Env) {
    await runSnapshot(env);
  },
} satisfies ExportedHandler<Env>;
