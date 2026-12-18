import { knownOfficialSourceId, type OfficialLayoutIdentityV1 } from "@idv-map/shared";

export const officialDifficulties = ["新手", "简单", "普通", "困难", "噩梦"]
  .map((name, difficulty) => ({ value: String(difficulty), label: `${difficulty} · ${name}` }));

export function officialCatalogWarning(identity: OfficialLayoutIdentityV1): string {
  return knownOfficialSourceId(identity)
    ? ""
    : "该短链未在已核实的官方布局清单中，请对照最新官方数据核实后再保存。";
}
