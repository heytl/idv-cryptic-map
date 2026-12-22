// Isolated verification only: real Worker handlers, in-memory KV/R2 and SQLite.
// 引用的图片均来自测试夹具。
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, extname, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
const root = resolve(import.meta.dirname, "..");
const { default: worker } = await import(
  pathToFileURL(resolve(root, ".tmp/worker-build/index.js"))
);
const port = Number(process.env.TEST_PORT || 8787);
const origin = `http://127.0.0.1:${port}`;
const config = JSON.parse(
  readFileSync(
    resolve(root, "apps/web/src/data/maps-v3.snapshot.json"),
    "utf8",
  ),
);
// Add a second map to verify duplicate names and isolated routing/cache downloads.
const l = structuredClone(
  config.layouts.find((l) => l.mode === "hard" && l.published && !l.deletedAt),
);
const sourceMap = config.gameMaps.find(map => map.id === l.gameMapId);
const readyTypes = new Set(l.entrances.filter(e => e.image && !e.deletedAt).map(e => e.type));
const secondMap = structuredClone(sourceMap);
if (config.schemaVersion === 4) {
  for (const difficulty of secondMap.difficulties) {
    if (difficulty.difficultyId !== l.mode) difficulty.visible = false;
    else difficulty.entranceRules.enabled = difficulty.entranceRules.enabled.filter(type => readyTypes.has(type));
  }
} else {
  secondMap.modeVisibility = { hard: true, nightmare: false };
  if (secondMap.entranceRules)
    secondMap.entranceRules.hard.enabled = secondMap.entranceRules.hard.enabled.filter(type => readyTypes.has(type));
}
config.gameMaps.push({
  ...secondMap,
  id: "second",
  name: "测试地图",
  published: true,
  sort: 20,
});
l.id = 999;
l.gameMapId = "second";
l.entrances.forEach((e) => (e.id = `999-${e.type}`));
config.layouts.push(l);
const sample = readFileSync(resolve(root, "scripts/fixtures/layout.webp"));
const svgType = "image/svg+xml; charset=utf-8";
const sampleSvg = Buffer.from('<svg height="100" viewBox="0 0 100 100" width="100" xmlns="http://www.w3.org/2000/svg"><rect fill="#345" height="100" width="100"/></svg>');
const svgDigest = createHash("sha256").update(sampleSvg).digest("hex");
const objects = new Map();
if (process.env.TEST_EMPTY !== "1") {
  for (const item of config.layouts) {
    for (const a of [
      ...Object.values(item.floorImages),
      ...item.entrances.flatMap((e) => [e.image, e.thumb]),
    ])
      if (a) objects.set(a.key, { bytes: sample, type: "image/webp" });
    const views = [...Object.values(item.presentation?.full ?? {}), ...Object.values(item.presentation?.floors ?? {})];
    for (const view of views)
      if (view) objects.set(view.rasterKey, { bytes: sample, type: "image/webp" });
    for (const vector of [...views, ...item.entrances.map(e => e.vector)]) {
      if (!vector) continue;
      for (const field of ["svgKey", "routeSvgKey"]) {
        if (!vector[field]) continue;
        // 保持合成资源的键与字节哈希一致，使验证站备份可重新导入。
        const key = vector[field].replace(/[a-f0-9]{64}\.svg$/, svgDigest + ".svg");
        vector[field] = key;
        objects.set(key, { bytes: sampleSvg, type: svgType });
      }
    }
  }
}
const kv = new Map(
  process.env.TEST_EMPTY === "1"
    ? []
    : [["config:v" + config.schemaVersion + ":current", JSON.stringify(config)]],
);
const db = new DatabaseSync(":memory:");
const migrations = resolve(root, "workers/migrations");
for (const name of readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort()) {
  db.exec(readFileSync(resolve(migrations, name), "utf8"));
}
// Give the local admin demo a useful analytics preview without implying that
// these synthetic visits came from the production site. TEST_EMPTY keeps the
// intentionally empty fixture available for manual empty-state checks.
if (process.env.TEST_EMPTY !== "1") {
  const activeMapIds = new Set(
    config.gameMaps.filter((map) => map.published && !map.deletedAt).map((map) => map.id),
  );
  const layouts = config.layouts.filter(
    (layout) => layout.published && !layout.deletedAt && activeMapIds.has(layout.gameMapId),
  );
  const insert = db.prepare(
    "INSERT INTO visits (event_id,layout_id,entrance_id,entrance_type,game_map_id,mode,received_at,day) VALUES (?,?,?,?,?,?,?,?)",
  );
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  let total = 0;
  let startedAt = "";
  for (let offset = 29; offset >= 0; offset--) {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) - offset * 86400_000)
      .toISOString()
      .slice(0, 10);
    const count = 7 + ((offset * 13 + 11) % 24);
    for (let index = 0; index < count; index++) {
      const layout = layouts[(offset * 17 + index * 11) % layouts.length];
      if (!layout) continue;
      const entrance = layout.entrances[(offset + index) % layout.entrances.length];
      if (!entrance) continue;
      const receivedAt = new Date(
        Date.parse(`${day}T09:00:00+08:00`) + index * 60_000,
      ).toISOString();
      startedAt ||= receivedAt;
      insert.run(
        `demo-${String(++total).padStart(6, "0")}`,
        layout.id,
        entrance.id,
        entrance.type,
        layout.gameMapId,
        layout.mode,
        receivedAt,
        day,
      );
    }
  }
  db.prepare("INSERT INTO stats_meta (key,value) VALUES ('started_at',?)").run(
    startedAt || new Date().toISOString(),
  );
}
function prepare(sql) {
  let values = [];
  return {
    bind(...v) {
      values = v;
      return this;
    },
    async all() {
      return { results: db.prepare(sql).all(...values) };
    },
    async run() {
      return db.prepare(sql).run(...values);
    },
    execute() {
      return /^SELECT/i.test(sql)
        ? { results: db.prepare(sql).all(...values) }
        : { results: [], ...db.prepare(sql).run(...values) };
    },
  };
}
const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".svg": svgType,
};
const env = {
  DEV_DISABLE_AUTH: "1",
  TELEMETRY_ORIGIN: origin,
  IMG_BASE_URL: "/r2",
  TELEMETRY_LIMITER: { limit: async () => ({ success: true }) },
  CONFIG: {
    get: async (k, type) => {
      const v = kv.get(k);
      return v ? (type === "json" ? JSON.parse(v) : v) : null;
    },
    put: async (k, v) => kv.set(k, v),
  },
  MEDIA: {
    head: async (k) => {
      const a = objects.get(k);
      return a ? { key: k, httpMetadata: { contentType: a.type }, httpEtag: '"fixture"' } : null;
    },
    put: async (k, value, options) =>
      objects.set(k, {
        bytes: Buffer.from(value),
        type: options?.httpMetadata?.contentType || "image/webp",
      }),
    get: async (k) => {
      const a = objects.get(k);
      return a
        ? {
            body: new Blob([a.bytes]).stream(),
            httpMetadata: { contentType: a.type },
            httpEtag: '"fixture"',
            arrayBuffer: async () => Uint8Array.from(a.bytes).buffer,
            json: async () => JSON.parse(a.bytes.toString()),
          }
        : null;
    },
    list: async ({ prefix }) => ({
      objects: [...objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key, uploaded: new Date() })),
      truncated: false,
    }),
  },
  STATS: {
    prepare,
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const results = stmts.map((s) => s.execute());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  },
  ASSETS: {
    fetch: async (req) => {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const dist = resolve(root, "apps/web/dist");
      let file = resolve(dist, `.${path === "/404" ? "/404.html" : path}`);
      if (relative(dist, file).startsWith(".."))
        return new Response(null, { status: 404 });
      if (path.endsWith("/")) file = resolve(file, "index.html");
      if (!existsSync(file)) return new Response(null, { status: 404 });
      return new Response(req.method === "HEAD" ? null : readFileSync(file), {
        headers: {
          "Content-Type": mime[extname(file)] || "application/octet-stream",
          "Cache-Control": "no-cache",
        },
      });
    },
  },
};
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(new URL(req.url, origin), {
      method: req.method,
      headers: req.headers,
      ...(!["GET", "HEAD"].includes(req.method)
        ? { body: Buffer.concat(chunks) }
        : {}),
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500);
    res.end("fixture error");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`Verification server ${origin}`),
);
process.on("SIGTERM", () => {
  server.close();
  db.close();
});
