import { beforeEach, describe, expect, it } from "vitest";
import { fixtureV6 } from "../../../../packages/shared/test/fixtures";
import { difficulties, gameMaps, mapsV2 } from "./maps-v2";
import { findOfficialLayout } from "./official-layout";

describe("official short route lookup", () => {
  beforeEach(() => {
    const config = fixtureV6();
    mapsV2.splice(0, mapsV2.length, ...config.layouts);
    gameMaps.splice(0,gameMaps.length,...config.gameMaps);
    difficulties.splice(0,difficulties.length,...config.dictionaries.modes);
  });

  it("requires both the fixed difficulty segment and the complete number", () => {
    const layout = mapsV2.find(item => item.mode === 'nightmare' && item.entrances.length)!;
    layout.officialNumber = '16';
    expect(findOfficialLayout("S0", "4", "16")).toMatchObject({ status: "ok", layout: { id: layout.id } });
    expect(findOfficialLayout("S1", "107016", "4")).toEqual({ status: "missing" });
    expect(findOfficialLayout("S1", "4", "10701")).toEqual({ status: "missing" });
    expect(findOfficialLayout("S1", "04", "16")).toEqual({ status: "missing" });
  });

  it("reports a conflict instead of picking one duplicate", () => {
    const [first, second] = mapsV2.filter(item => item.mode === 'nightmare' && item.entrances.length);
    first!.officialNumber = second!.officialNumber = '16';
    expect(findOfficialLayout("S0", "4", "16")).toEqual({ status: "conflict", matches: 2 });
  });
});
