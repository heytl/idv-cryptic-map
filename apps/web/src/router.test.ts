import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { toPublicMapConfigV6, migrateV3ToV4, type MapConfigV3 } from "@idv-map/shared";
import snapshot from "./data/maps-v3.snapshot.json";
import { fixtureV6, catalogMap } from "../../../packages/shared/test/fixtures";
import { gameMaps, mapsV2, mapsV2Error, mapsV2Loaded, mapsV2Loading } from "./data/maps-v2";
import { normalizeV2Route, routes } from "./routes";
import { clearSupersededNavigation, mapsRouteRetrying, retryMapsRoute } from "./v2Navigation";
function router() {
  const r = createRouter({ history: createMemoryHistory(), routes });
  r.beforeEach(normalizeV2Route);
  return r;
}
function resetEmptyState() {
  gameMaps.splice(0);
  mapsV2.splice(0);
  mapsV2Loaded.value = false;
  mapsV2Error.value = "";
  mapsV2Loading.value = false;
}
beforeEach(() => {
  const c = fixtureV6();
  gameMaps.splice(0, gameMaps.length, ...c.gameMaps, catalogMap("second"));
  mapsV2.splice(0, mapsV2.length, ...c.layouts);
  mapsV2Loaded.value = false;
  mapsV2Error.value = "";
  mapsV2Loading.value = false;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearSupersededNavigation();
  mapsV2Loaded.value = false;
  mapsV2Error.value = "";
  mapsV2Loading.value = false;
});
describe("multi-map routes", () => {
  it("uses map-specific defaults and drops obsolete filters", async () => {
    gameMaps.find(m => m.id === "second")!.difficulties = catalogMap("second", {hard:["upstairs","front"],nightmare:[]}).difficulties;
    const r = router();
    await r.push("/maps/second/nightmare/side/left");
    expect(r.currentRoute.value.path).toBe("/maps/second/hard/upstairs");
    await r.push("/maps/second/hard/front/triple");
    expect(r.currentRoute.value.path).toBe("/maps/second/hard/front/triple");
  });
  it("leaves fully closed maps without redirect loops", async () => {
    gameMaps.find(m => m.id === "second")!.difficulties = [];
    const r = router();
    await r.push("/maps/second/hard/side");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
  });
  it.each(["/about", "/changelog"])(
    "%s opens independently of map data",
    async (path) => {
      gameMaps.splice(0);
      mapsV2.splice(0);
      const r = router();
      await r.push(path);
      expect(r.currentRoute.value.path).toBe(path);
    },
  );
  it.each(["/", "/v1", "/v1/map/name/1", "/legacy", "/dir/北", "/map/旧名称"])(
    "%s retires to the default catalog",
    async (path) => {
      const r = router();
      await r.push(path);
      expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
    },
  );
  it("preserves formal V2 links and floor", async () => {
    const l = mapsV2.find((l) => l.mode === "nightmare")!;
    const r = router();
    await r.push(`/nightmare/front/map/${l.id}/basement`);
    expect(r.currentRoute.value.path).toBe(
      `/maps/lady-of-doom/nightmare/front/layout/${l.id}/basement`,
    );
  });
  it("normalizes disabled entrances and invalid filters", async () => {
    const r = router();
    await r.push("/hard/front/triple");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
  });
  it("does not resolve another map layout with the same name", async () => {
    const l = mapsV2.find((l) => l.mode === "hard")!;
    const r = router();
    await r.push(`/maps/second/hard/side/layout/${l.id}`);
    expect(r.currentRoute.value.path).toBe("/maps/second/hard/side");
  });
  it("checks parameter changes on the same route record", async () => {
    const r = router();
    await r.push("/maps/lady-of-doom/hard/side/left");
    await r.push("/maps/unknown/hard/side/left");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
  });
  it("preserves catalog and strategy paths on load failure so in-place retry can recover or normalize", async () => {
    resetEmptyState();
    vi.stubGlobal("window", { location: { href: "https://example.test/#/maps/lady-of-doom/hard/side/left" } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 500 })));

    const r = router();
    await r.push("/maps/lady-of-doom/hard/side/left");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side/left");
    expect(mapsV2Error.value).not.toBe("");

    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(validPayload), { status: 200 })));
    await retryMapsRoute(r, r.currentRoute.value);
    expect(mapsV2Error.value).toBe("");
    expect(gameMaps.length).toBeGreaterThan(0);
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side/left");

    // Failed deep-linked invalid filter stays on requested path until retry succeeds, then normalizes.
    resetEmptyState();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 500 })));
    await r.push("/maps/lady-of-doom/hard/front/triple");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/front/triple");
    expect(mapsV2Error.value).not.toBe("");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(validPayload), { status: 200 })));
    await retryMapsRoute(r, r.currentRoute.value);
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");

    // Failed deep-linked strategy path stays on the strategy URL until retry recovers it.
    const sampleLayout = validPayload.layouts.find((l) => l.mode === "hard" && l.entrances.some((e) => e.type === "side"))!;
    const strategyPath = `/maps/lady-of-doom/hard/side/layout/${sampleLayout.id}`;
    resetEmptyState();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 500 })));
    await r.push(strategyPath);
    expect(r.currentRoute.value.path).toBe(strategyPath);
    expect(mapsV2Error.value).not.toBe("");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(validPayload), { status: 200 })));
    await retryMapsRoute(r, r.currentRoute.value);
    expect(mapsV2Error.value).toBe("");
    expect(r.currentRoute.value.path).toBe(strategyPath);
  });
  it("keeps nightmare mode without racing /maps redirect when retrying an unavailable strategy layout", async () => {
    resetEmptyState();
    vi.stubGlobal("window", { location: { href: "https://example.test/#/maps/lady-of-doom/nightmare/side/layout/99999" } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 500 })));

    const r = router();
    await r.push("/maps/lady-of-doom/nightmare/side/layout/99999");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/nightmare/side/layout/99999");

    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(validPayload), { status: 200 })));
    const retryPromise = retryMapsRoute(r, r.currentRoute.value);
    expect(mapsRouteRetrying.value).toBe(true);
    await retryPromise;
    expect(mapsRouteRetrying.value).toBe(false);
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/nightmare/front");
  });
  it("redirects catalog paths to /maps after retry recovers an official zero-map config even if subsequent fetch would fail", async () => {
    resetEmptyState();
    const emptyPayload = {
      ...toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test"),
      gameMaps: [],
      layouts: [],
    };
    let attempt = 0;
    const fetchMock = vi.fn(async () => {
      attempt += 1;
      if (attempt === 2) return new Response(JSON.stringify(emptyPayload), { status: 200 });
      return new Response("err", { status: 500 });
    });
    vi.stubGlobal("window", { location: { href: "https://example.test/#/maps/lady-of-doom/hard/side" } });
    vi.stubGlobal("fetch", fetchMock);

    const r = router();
    await r.push("/maps/lady-of-doom/hard/side");
    expect(r.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
    expect(mapsV2Error.value).not.toBe("");

    await retryMapsRoute(r, r.currentRoute.value);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mapsV2Loaded.value).toBe(true);
    expect(mapsV2Error.value).toBe("");
    expect(r.currentRoute.value.path).toBe("/maps");
  });
  async function createRealRouterHarness(
    initialPath: string,
    configResponder: () => Promise<Response> | Response,
  ) {
    vi.resetModules();
    vi.stubEnv("VITE_MAP_API_BASE_URL", "");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("maps-v6.json")) return await configResponder();
      return new Response(null, { status: 204 });
    });
    const mockLocation = {
      href: `https://example.test/#${initialPath}`,
      origin: "https://example.test",
      pathname: "/",
      search: "",
      hash: `#${initialPath}`,
    };
    const mockHistory: { state: unknown; replaceState: (s: unknown, t: string, u?: string) => void; pushState: (s: unknown, t: string, u?: string) => void } = {
      state: null,
      replaceState: (s, _t, u) => {
        mockHistory.state = s;
        if (typeof u === "string" && u.includes("#")) mockLocation.hash = u.slice(u.indexOf("#"));
      },
      pushState: (s, _t, u) => {
        mockHistory.state = s;
        if (typeof u === "string" && u.includes("#")) mockLocation.hash = u.slice(u.indexOf("#"));
      },
    };
    vi.stubGlobal("location", mockLocation);
    vi.stubGlobal("history", mockHistory);
    vi.stubGlobal("window", {
      location: mockLocation,
      history: mockHistory,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const visibilityListeners = new Set<() => void>();
    const mockDocument = {
      visibilityState: "visible" as DocumentVisibilityState,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "visibilitychange") visibilityListeners.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "visibilitychange") visibilityListeners.delete(cb);
      }),
    };
    vi.stubGlobal("document", mockDocument);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", fetchMock);

    const modRouter = await import("./router");
    const modNav = await import("./v2Navigation");
    const modData = await import("./data/maps-v2");
    modData.gameMaps.splice(0);
    modData.mapsV2.splice(0);
    modData.mapsV2Loaded.value = false;
    const emitVisibility = (nextState: DocumentVisibilityState) => {
      mockDocument.visibilityState = nextState;
      for (const listener of visibilityListeners) listener();
    };
    return { modRouter, modNav, modData, fetchMock, emitVisibility };
  }

  it("records a telemetry visit when an initially failed direct strategy route succeeds on in-place retry", async () => {
    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    const sampleLayout = validPayload.layouts.find((l) => l.mode === "hard" && l.entrances.some((e) => e.type === "side"))!;
    const strategyPath = `/maps/lady-of-doom/hard/side/layout/${sampleLayout.id}`;
    let configOk = false;

    const { modRouter, modNav, fetchMock } = await createRealRouterHarness(strategyPath, () =>
      configOk ? new Response(JSON.stringify(validPayload), { status: 200 }) : new Response("err", { status: 500 }),
    );

    await modRouter.router.push(strategyPath);
    expect(modRouter.router.currentRoute.value.path).toBe(strategyPath);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(0);

    configOk = true;
    await modNav.retryMapsRoute(modRouter.router, modRouter.router.currentRoute.value);
    expect(modRouter.router.currentRoute.value.path).toBe(strategyPath);
    const telemetryCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"));
    expect(telemetryCalls).toHaveLength(1);
    const body = JSON.parse(String(telemetryCalls[0]![1]?.body));
    expect(body.layoutId).toBe(sampleLayout.id);

    await modRouter.router.push(`${strategyPath}/floor1`);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(1);
  });

  it("does not record a mismatched cross-mode strategy layout visit when retrying an invalid route", async () => {
    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    const hardLayout = validPayload.layouts.find((l) => l.mode === "hard" && l.entrances.some((e) => e.type === "side"))!;
    const invalidCrossModePath = `/maps/lady-of-doom/nightmare/side/layout/${hardLayout.id}`;
    let configOk = false;

    const { modRouter, modNav, fetchMock } = await createRealRouterHarness(invalidCrossModePath, () =>
      configOk ? new Response(JSON.stringify(validPayload), { status: 200 }) : new Response("err", { status: 500 }),
    );

    await modRouter.router.push(invalidCrossModePath);
    expect(modRouter.router.currentRoute.value.path).toBe(invalidCrossModePath);

    configOk = true;
    await modNav.retryMapsRoute(modRouter.router, modRouter.router.currentRoute.value);
    expect(modRouter.router.currentRoute.value.path).toBe("/maps/lady-of-doom/nightmare/front");
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(0);
  });

  it("does not cancel a user navigation started while retryMapsRoute is waiting on config fetch", async () => {
    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    const initialPath = "/maps/lady-of-doom/nightmare/side";
    let holdNextFetch = false;
    let releaseFetch!: (resp: Response) => void;
    let aboutResolveStarted!: () => void;
    let releaseAboutResolve!: () => void;
    const waitAboutStarted = new Promise<void>((r) => { aboutResolveStarted = r; });

    const { modRouter, modNav } = await createRealRouterHarness(initialPath, () => {
      if (!holdNextFetch) return new Response("err", { status: 500 });
      return new Promise<Response>((resolve) => {
        releaseFetch = resolve;
      });
    });

    await modRouter.router.push(initialPath);
    expect(modRouter.router.currentRoute.value.path).toBe(initialPath);

    // Pause /about completion right before commit so config fetch finishes first, reproducing the race.
    modRouter.router.beforeResolve(async (to) => {
      if (to.path === "/about") {
        aboutResolveStarted();
        await new Promise<void>((r) => { releaseAboutResolve = r; });
      }
      return true;
    });

    holdNextFetch = true;
    const retryPromise = modNav.retryMapsRoute(modRouter.router, modRouter.router.currentRoute.value);
    const aboutPromise = modRouter.router.push("/about");
    await waitAboutStarted;
    await vi.waitFor(() => expect(releaseFetch).toBeTypeOf("function"));

    // Config fetch finishes before /about commits: retry must yield and not replace away from /about.
    releaseFetch(new Response(JSON.stringify(validPayload), { status: 200 }));
    await retryPromise;
    releaseAboutResolve();
    const failure = await aboutPromise;
    expect(failure).toBeUndefined();
    expect(modRouter.router.currentRoute.value.path).toBe("/about");

    // Subsequent map navigation works normally again and clears superseded guard.
    await modRouter.router.push("/maps/lady-of-doom/hard/side");
    expect(modNav.navigationSuperseded.value).toBe(false);
    expect(modRouter.router.currentRoute.value.path).toBe("/maps/lady-of-doom/hard/side");
  });

  it("does not cancel /about started in the same synchronous turn as fetch resolution during retry or initial guard", async () => {
    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    const initialPath = "/maps/lady-of-doom/nightmare/side";
    let holdNextFetch = false;
    let releaseFetch!: (resp: Response) => void;

    const { modRouter, modNav } = await createRealRouterHarness(initialPath, () => {
      if (!holdNextFetch) return new Response("err", { status: 500 });
      return new Promise<Response>((resolve) => {
        releaseFetch = resolve;
      });
    });

    await modRouter.router.push(initialPath);
    holdNextFetch = true;
    const retryPromise = modNav.retryMapsRoute(modRouter.router, modRouter.router.currentRoute.value);
    await vi.waitFor(() => expect(releaseFetch).toBeTypeOf("function"));

    // Resolve fetch AND start /about in the same synchronous turn before /about reaches beforeEach.
    releaseFetch(new Response(JSON.stringify(validPayload), { status: 200 }));
    const aboutPromise = modRouter.router.push("/about");
    const [, aboutFailure] = await Promise.all([retryPromise, aboutPromise]);
    expect(aboutFailure).toBeUndefined();
    expect(modRouter.router.currentRoute.value.path).toBe("/about");

    // Also cover Case B: initial /maps guard waiting on config fetch, superseded in the same turn by /about.
    let releaseGuardFetch!: (resp: Response) => void;
    const guardHarness = await createRealRouterHarness("/about", () => new Promise<Response>((resolve) => {
      releaseGuardFetch = resolve;
    }));
    const mapsPromise = guardHarness.modRouter.router.push("/maps");
    await vi.waitFor(() => expect(releaseGuardFetch).toBeTypeOf("function"));
    const aboutGuardPromise = guardHarness.modRouter.router.push("/about");
    releaseGuardFetch(new Response(JSON.stringify(validPayload), { status: 200 }));
    const [, secondAboutFailure] = await Promise.all([mapsPromise, aboutGuardPromise]);
    expect(secondAboutFailure).toBeUndefined();
    expect(guardHarness.modRouter.router.currentRoute.value.path).toBe("/about");
  });

  it("blocks visibilitychange telemetry while a superseded retry is waiting on /about commit", async () => {
    const validPayload = toPublicMapConfigV6(migrateV3ToV4(snapshot as MapConfigV3), "https://example.test");
    const sampleLayout = validPayload.layouts.find((l) => l.mode === "hard" && l.entrances.some((e) => e.type === "side"))!;
    const strategyPath = `/maps/lady-of-doom/hard/side/layout/${sampleLayout.id}`;
    let holdNextFetch = false;
    let releaseFetch!: (resp: Response) => void;
    let aboutResolveStarted!: () => void;
    let releaseAboutResolve!: () => void;
    const waitAboutStarted = new Promise<void>((r) => { aboutResolveStarted = r; });

    const { modRouter, modNav, fetchMock, emitVisibility } = await createRealRouterHarness(strategyPath, () => {
      if (!holdNextFetch) return new Response("err", { status: 500 });
      return new Promise<Response>((resolve) => {
        releaseFetch = resolve;
      });
    });

    await modRouter.router.push(strategyPath);
    modRouter.router.beforeResolve(async (to) => {
      if (to.path === "/about") {
        aboutResolveStarted();
        await new Promise<void>((r) => { releaseAboutResolve = r; });
      }
      return true;
    });

    holdNextFetch = true;
    const retryPromise = modNav.retryMapsRoute(modRouter.router, modRouter.router.currentRoute.value);
    const aboutPromise = modRouter.router.push("/about");
    await waitAboutStarted;
    await vi.waitFor(() => expect(releaseFetch).toBeTypeOf("function"));

    // Config arrives and marks superseded while /about is still pending commit.
    releaseFetch(new Response(JSON.stringify(validPayload), { status: 200 }));
    await retryPromise;
    expect(modNav.navigationSuperseded.value).toBe(true);

    // Tab switches hidden -> visible before /about commits: stale strategy route must NOT be reported.
    emitVisibility("hidden");
    emitVisibility("visible");
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(0);

    releaseAboutResolve();
    expect(await aboutPromise).toBeUndefined();
    expect(modRouter.router.currentRoute.value.path).toBe("/about");
    expect(modNav.navigationSuperseded.value).toBe(false);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(0);

    // Navigating to the strategy route intentionally afterwards records normally.
    await modRouter.router.push(strategyPath);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/telemetry/events"))).toHaveLength(1);
  });
});
