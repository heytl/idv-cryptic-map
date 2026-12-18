import { describe, it, expect, vi } from "vitest";
import worker from "./index";
import { migrateV2ToV3, normalizeMapConfigV4, type MapConfigV2 } from "../packages/shared/src/index";
import snapshot from "../apps/web/src/data/maps-v2.snapshot.json";
import type { Env } from "./types";
const config = migrateV2ToV3(snapshot as MapConfigV2);
const env = () =>
  ({
    ASSETS: { fetch: vi.fn(async () => new Response("html")) },
    CONFIG: { get: async () => config },
    TELEMETRY_ORIGIN: "https://primary.test",
    TELEMETRY_LIMITER: { limit: async () => ({ success: true }) },
  }) as unknown as Env;
describe("HTTP boundaries", () => {
  it("serves short documents only for a unique verified identity and returns a real 404 otherwise", async () => {
    const candidate = normalizeMapConfigV4(structuredClone(config));
    const layout = candidate.layouts.find(item => item.published && !item.deletedAt && item.mode === "nightmare" && item.entrances.length)!;
    candidate.gameMaps.find(item=>item.id===layout.gameMapId)!.season='S1';
    layout.officialNumber = "16";
    const requestedAssets: string[] = [];
    const e = {
      ...env(),
      CONFIG: { get: async () => candidate },
      ASSETS: {
        fetch: async (request: Request) => {
          requestedAssets.push(new URL(request.url).pathname);
          return new Response(new URL(request.url).pathname === "/404" ? "not found" : "index",
            { headers: { "Content-Type": "text/html; charset=utf-8" } });
        },
      },
    } as unknown as Env;
    const get = (path: string) => worker.fetch(new Request(`https://primary.test${path}`, {
      headers: { Accept: "text/html" },
    }), e);

    expect((await get("/S1/4/16")).status).toBe(200);
    expect(requestedAssets).toContain("/");
    expect((await get("/S0/4/107016")).status).toBe(404);
    expect((await get("/S1/16/4")).status).toBe(404);
    expect((await get("/S1/4/016")).status).toBe(404);
    expect((await get("/S1/4/16/")).status).toBe(404);
    expect(requestedAssets.filter(path => path === "/404")).toHaveLength(4);
    expect((await get("/not-a-known-page")).status).toBe(404);
    expect(requestedAssets.at(-1)).toBe("/404");

    const retired = structuredClone(candidate);
    retired.layouts.find(item => item.id === layout.id)!.published = false;
    e.CONFIG = { get: async () => retired };
    expect((await get("/S1/4/16")).status).toBe(404);

    const conflicted = structuredClone(candidate);
    const other = conflicted.layouts.find(item => item.id !== layout.id && item.mode === layout.mode && item.published && !item.deletedAt && item.entrances.length)!;
    other.officialNumber = "16";
    e.CONFIG = { get: async () => conflicted };
    expect((await get("/S1/4/16")).status).toBe(404);
  });

  it("publishes V5 rules without admin-only fields and uses a distinct ETag", async () => {
    const response = await worker.fetch(new Request("https://primary.test/maps-v5.json"), env());
    expect(response.status).toBe(200);
    const data = await response.json() as any;
    expect(data.schemaVersion).toBe(5);
    expect(data.gameMaps[0].enabledEntrances.hard).toEqual(["side"]);
    expect(data.gameMaps[0].entranceRules).toBeUndefined();
    expect(data.layouts.filter((l: any) => l.mode === "hard").every((l: any) => l.entrances.every((e: any) => e.type === "side"))).toBe(true);
    const etag = response.headers.get("ETag")!;
    expect(etag).toContain("maps-v5-");
    expect((await worker.fetch(new Request("https://primary.test/maps-v5.json", { headers: { "If-None-Match": etag } }), env())).status).toBe(304);
  });
  it.each(["/maps.json", "/maps-v2.json", "/maps-v3.json", "/api/public/v2/maps", "/api/maps", "/api/restore", "/api/admin/v2/maps"])(
    "%s is retired without SPA fallback",
    async (path) => {
      expect(
        (await worker.fetch(new Request(`https://primary.test${path}`), env()))
          .status,
      ).toBe(410);
    },
  );
  it("publishes V4 with conditional requests", async () => {
    const e = env();
    const r = await worker.fetch(
      new Request("https://primary.test/maps-v4.json"),
      e,
    );
    expect(((await r.json()) as any).layouts).toHaveLength(
      config.layouts.filter((l) => l.published && !l.deletedAt).length,
    );
    const v2 = await worker.fetch(
      new Request("https://primary.test/maps-v4.json"),
      e,
    );
    expect(((await v2.json()) as any).schemaVersion).toBe(4);
    expect(
      (
        await worker.fetch(
          new Request("https://primary.test/maps-v4.json", {
            headers: { "If-None-Match": v2.headers.get("ETag")! },
          }),
          e,
        )
      ).status,
    ).toBe(304);
  });
  it("requires admin authentication", async () => {
    expect(
      (
        await worker.fetch(
          new Request("https://primary.test/api/admin/stats"),
          env(),
        )
      ).status,
    ).toBe(401);
  });
  it("rejects mirrors and isolates stats failures from content", async () => {
    const e = env();
    expect(
      (
        await worker.fetch(
          new Request("https://mirror.test/telemetry/events", {
            method: "POST",
            headers: { Origin: "https://mirror.test" },
          }),
          e,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await worker.fetch(
          new Request("https://primary.test/telemetry/events", {
            method: "POST",
            headers: { Origin: "https://primary.test" },
          }),
          e,
        )
      ).status,
    ).toBe(503);
    expect(
      (await worker.fetch(new Request("https://primary.test/maps-v4.json"), e))
        .status,
    ).toBe(200);
  });
  it("limits oversized and invalid events before insertion", async () => {
    const e = env();
    e.STATS = {} as D1Database;
    const headers = {
      Origin: "https://primary.test",
      "Content-Type": "application/json",
    };
    expect(
      (
        await worker.fetch(
          new Request("https://primary.test/telemetry/events", {
            method: "POST",
            headers,
            body: " ".repeat(3000),
          }),
          e,
        )
      ).status,
    ).toBe(413);
    expect(
      (
        await worker.fetch(
          new Request("https://primary.test/telemetry/events", {
            method: "POST",
            headers,
            body: "{}",
          }),
          e,
        )
      ).status,
    ).toBe(400);
  });
});
