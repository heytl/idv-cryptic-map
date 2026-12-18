import { deriveOfficialIdentity, findOfficialLayoutInConfig, officialLayoutPath as identityPath, type OfficialLayoutIdentityV1, type PublicLayoutV4 } from "@idv-map/shared/dynamic";
import { difficulties, gameMaps, mapsV2 } from "./maps-v2";
export type OfficialLayoutLookup =
  | { status: "ok"; layout: PublicLayoutV4; identity: OfficialLayoutIdentityV1 }
  | { status: "missing" }
  | { status: "conflict"; matches: number };

/** 短地址只认已核实的公开官方身份；重复或未映射时不回落到任何其它入口。 */
export function findOfficialLayout(season: unknown, difficulty: unknown, number: unknown): OfficialLayoutLookup {
  const matches = findOfficialLayoutInConfig({ gameMaps, dictionaries: { modes: difficulties }, layouts: mapsV2 }, season, difficulty, number);
  if (matches.length > 1) return { status: "conflict", matches: matches.length };
  const match = matches[0];
  return match ? { status: "ok", ...match } : { status: "missing" };
}

/** 只有全局唯一的已核实身份才生成短地址。 */
export function officialLayoutPath(layout: PublicLayoutV4): string | null {
  const identity = deriveOfficialIdentity(layout, { gameMaps, difficulties });
  if (!identity) return null;
  const match = findOfficialLayout(identity.season, identity.difficulty, identity.number);
  return match.status === "ok" && match.layout.id === layout.id ? identityPath(identity) : null;
}

