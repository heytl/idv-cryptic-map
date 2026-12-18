import { describe, expect, it, vi } from "vitest";
import { retireLegacyLocation } from "./history";

describe("retired browser addresses", () => {
  it.each([
    "/?old=1#/maps/lady-of-doom/nightmare/front/layout/100/b1?old=2",
    "/index.html#/layouts/phosphorescence-disease/nightmare/920010/b1",
    "/layouts/phosphorescence-disease/nightmare/920010/b1?floor=b2#ignored",
    "/#",
  ])("replaces %s with a clean home entry and clears detail state", path => {
    const replaceState = vi.fn();
    retireLegacyLocation(new URL(path, "https://example.test"), {
      state: { position: 3, idvLayout: 100, idvEntrance: "front", idvCatalogBack: true }, replaceState,
    });
    expect(replaceState).toHaveBeenCalledExactlyOnceWith({
      position: 3, current: "/", idvLayout: null, idvEntrance: null, idvCatalogBack: false,
    }, "", "/");
  });

  it.each(["/", "/#notes", "/#/admin/", "/#/api/item", "/#/unknown", "/admin/#/maps", "/S0/4/107016"])(
    "leaves %s intact", path => {
      const replaceState = vi.fn();
      retireLegacyLocation(new URL(path, "https://example.test"), { state: null, replaceState });
      expect(replaceState).not.toHaveBeenCalled();
    },
  );
});
