import { catalogMap } from '../../../packages/shared/test/fixtures';
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("catalog device preferences", () => {
  const maps = [catalogMap("lady-of-doom"), catalogMap("second")];
  it("remembers map, mode and entrance", async () => {
    const { preferredCatalog, rememberCatalog } = await import("./catalogPreferences");
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem: () => "", setItem });
    const selection = { gameMapId: "second", mode: "nightmare", entrance: "upstairs" } as const;
    rememberCatalog(selection);
    expect(preferredCatalog(maps)).toMatchObject(selection);
    expect(setItem).toHaveBeenCalledWith("idv-catalog-conditions", JSON.stringify(selection));
  });

  it("reads old stored preferences and normalizes removed maps and disabled entrances", async () => {
    const { preferredCatalog } = await import("./catalogPreferences");
    const stored = { gameMapId: "second", mode: "nightmare", entrance: "upstairs", filter: "removed" };
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(stored) });
    expect(preferredCatalog(maps)).toEqual({ ...stored, filter: undefined });
    stored.gameMapId = "removed";
    expect(preferredCatalog(maps)).toMatchObject({ gameMapId: "lady-of-doom", mode: "nightmare", entrance: "upstairs" });
  });

  it("retains the session selection with unavailable storage", async () => {
    const { preferredCatalog, rememberCatalog } = await import("./catalogPreferences");
    const unavailable = () => { throw new Error("disabled"); };
    vi.stubGlobal("localStorage", { getItem: unavailable, setItem: unavailable });
    rememberCatalog({ gameMapId: "second", mode: "hard", entrance: "side" });
    expect(preferredCatalog(maps)).toMatchObject({ gameMapId: "second", mode: "hard", entrance: "side" });
    expect(preferredCatalog([])).toBeUndefined();
  });
});
