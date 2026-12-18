import { shallowRef } from "vue";
import {
  DEFAULT_GAME_MAP_ID, availableModes, enabledEntranceTypes, isCatalogFilterV2,
  type EntranceType, type GameMode, type PublicGameMap,
} from "@idv-map/shared/dynamic";

const KEY = "idv-catalog-conditions";
interface CatalogSelection {
  gameMapId: string;
  mode: GameMode;
  entrance: EntranceType;
  filter?: string;
}

const preference = shallowRef<CatalogSelection>();

export function rememberCatalog(selection: CatalogSelection): void {
  preference.value = selection;
  try { localStorage.setItem(KEY, JSON.stringify(selection)); } catch { /* 设备存储不可用时沿用当前会话。 */ }
}

function storedCatalog(): Partial<CatalogSelection> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved && typeof saved === "object") return saved;
  } catch { /* 损坏或不可读的偏好使用默认条件。 */ }
  return {};
}

export function preferredCatalog(maps: PublicGameMap[]): CatalogSelection | undefined {
  const available = maps.filter(map => availableModes(map).length);
  const saved = preference.value ?? storedCatalog();
  const map = available.find(item => item.id === saved.gameMapId)
    ?? available.find(item => item.id === DEFAULT_GAME_MAP_ID) ?? available[0];
  if (!map) return;
  const modes = availableModes(map);
  const mode = modes.find(item => item === saved.mode) ?? modes[0]!;
  const entrances = enabledEntranceTypes(map, mode);
  const entrance = entrances.find(item => item === saved.entrance) ?? entrances[0];
  if (!entrance) return;
  const sameConditions = map.id === saved.gameMapId && mode === saved.mode && entrance === saved.entrance;
  const filter = sameConditions && isCatalogFilterV2(entrance, saved.filter, map, mode) ? saved.filter : undefined;
  return { gameMapId: map.id, mode, entrance, filter };
}
