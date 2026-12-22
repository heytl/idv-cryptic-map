import {
  validateMapConfigV3,
  normalizeEntranceRules,
  entranceAvailabilityIssues,
  type Definition,
  type EntranceDefinition,
  type GameMap,
  type GameMode,
  type Layout,
  type MapConfigV3,
} from "@idv-map/shared/dynamic";
import { computed, reactive } from "vue";
import {
  fetchConfigV2,
  fetchFeedbackSummary,
  restoreConfigV2,
  saveConfigV2,
} from "./api-v2";
import { ApiError } from "./http";

export interface RemovedLayoutRecord {
  mapId: number;
  displayName: string;
  wasPublished: boolean;
}

export const storeV2 = reactive({
  loaded: false,
  loading: false,
  fatal: "",
  version: 0,
  updatedAt: "",
  maps: [] as Layout[],
  gameMaps: [] as GameMap[],
  difficulties: [] as Definition[],
  entranceTypes: [] as EntranceDefinition[],
  retiredLayoutIds: [] as number[],
  lastRemoved: null as RemovedLayoutRecord | null,
  dirty: false,
  saving: false,
  restoring: false,
  pendingFocusLayoutId: null as number | null,
  feedbackOpenCount: 0,
});
let editRevision = 0;
let loadedConfig: MapConfigV3 | undefined;
function syncRetiredLayoutIds(config: MapConfigV3): void {
  storeV2.retiredLayoutIds = config.layouts
    .filter((l) => Boolean(l.deletedAt))
    .map((l) => l.id);
}
function syncLastRemoved(): void {
  const removed = storeV2.lastRemoved;
  if (!removed) return;
  const target = storeV2.maps.find((m) => m.id === removed.mapId);
  if (
    !target ||
    !target.deletedAt ||
    storeV2.retiredLayoutIds.includes(removed.mapId)
  ) {
    storeV2.lastRemoved = null;
  }
}
function applyLoadedConfig(raw: MapConfigV3): void {
  const c = normalizeEntranceRules(raw);
  loadedConfig = JSON.parse(JSON.stringify(c));
  syncRetiredLayoutIds(c);
  storeV2.lastRemoved = null;
  storeV2.version = c.version;
  storeV2.updatedAt = c.updatedAt;
  storeV2.maps = c.layouts;
  storeV2.gameMaps = c.gameMaps;
  storeV2.difficulties = c.difficulties;
  storeV2.entranceTypes = c.entranceTypes;
  storeV2.dirty = false;
  storeV2.fatal = "";
  storeV2.loaded = true;
}
export async function loadV2() {
  storeV2.loading = true;
  storeV2.fatal = "";
  try {
    applyLoadedConfig(await fetchConfigV2());
  } catch (e) {
    storeV2.fatal = e instanceof Error ? e.message : "无法读取内容";
  } finally {
    storeV2.loading = false;
  }
}
export function markDirtyV2() {
  editRevision++;
  storeV2.dirty = true;
}
export function removeLayoutV2(map: Layout): void {
  const wasPublished = map.published;
  map.deletedAt = new Date().toISOString();
  map.published = false;
  storeV2.lastRemoved = {
    mapId: map.id,
    displayName: map.displayName,
    wasPublished,
  };
  markDirtyV2();
}
export function undoRemoveLayoutV2(): {
  mapId: number;
  displayName: string;
  gameMapId: string;
  mode: GameMode;
} | null {
  if (storeV2.saving || storeV2.restoring) return null;
  const removed = storeV2.lastRemoved;
  if (!removed) return null;
  const target = storeV2.maps.find((m) => m.id === removed.mapId);
  if (!target || storeV2.retiredLayoutIds.includes(removed.mapId)) {
    storeV2.lastRemoved = null;
    return null;
  }
  delete target.deletedAt;
  target.published = removed.wasPublished;
  storeV2.lastRemoved = null;
  markDirtyV2();
  return {
    mapId: target.id,
    displayName: target.displayName,
    gameMapId: target.gameMapId,
    mode: target.mode,
  };
}
export function dismissUndoRemoveV2(): void {
  storeV2.lastRemoved = null;
}
function currentConfigV2(): MapConfigV3 {
  return {
    schemaVersion: 4,
    officialIdentityVersion: 1,
    version: storeV2.version,
    updatedAt: storeV2.updatedAt,
    gameMaps: storeV2.gameMaps,
    layouts: storeV2.maps,
    difficulties: storeV2.difficulties,
    entranceTypes: storeV2.entranceTypes,
  };
}
export function saveV2(): Promise<string | null> {
  return persistV2(JSON.parse(JSON.stringify(currentConfigV2())));
}
/** Persist one operation against the saved baseline, leaving other drafts local. */
export async function saveImmediateV2(change: (config: MapConfigV3) => void): Promise<string | null> {
  if (storeV2.saving || storeV2.restoring) return "正在保存或恢复，请稍后重试";
  if (!loadedConfig) return "请先读取配置";
  const candidate: MapConfigV3 = JSON.parse(JSON.stringify(loadedConfig));
  try {
    change(candidate);
  } catch (e) {
    return e instanceof Error ? e.message : "无法修改配置";
  }
  return persistV2(candidate, change);
}
export async function restoreBackupV2(key: string): Promise<string | null> {
  if (storeV2.saving || storeV2.restoring) return "正在保存或恢复，请稍后重试";
  if (storeV2.dirty) return "有未保存的内容。请先保存或刷新撤销修改，再恢复历史版本。";
  storeV2.restoring = true;
  try {
    let restored: MapConfigV3 | undefined;
    try {
      restored = await restoreConfigV2(key, storeV2.version);
    } catch (e) {
      if (!(e instanceof ApiError && e.status >= 200 && e.status < 300)) {
        return e instanceof Error ? e.message : "恢复失败";
      }
      // Server returned 2xx (restore committed) with an unparseable response; sync from formal config.
    }
    if (
      restored &&
      typeof restored === "object" &&
      "version" in restored &&
      Array.isArray(restored.layouts)
    ) {
      try {
        applyLoadedConfig(restored);
        return null;
      } catch {
        // Payload passed shallow checks but failed normalization; fall back to formal config fetch.
      }
    }
    await loadV2();
    if (storeV2.fatal) {
      storeV2.loaded = false;
      return `已恢复为新版本，但重新读取配置失败：${storeV2.fatal}`;
    }
    return null;
  } finally {
    storeV2.restoring = false;
  }
}
async function persistV2(c: MapConfigV3, apply?: (config: MapConfigV3) => void): Promise<string | null> {
  if (storeV2.saving || storeV2.restoring) return "正在保存或恢复，请稍后重试";
  c.officialIdentityVersion = 1;
  const check = validateMapConfigV3(c);
  if (!check.valid) return check.errors.join("；");
  const readiness = loadedConfig ? entranceAvailabilityIssues(c, loadedConfig) : [];
  if (readiness.length) return readiness.join("；");
  storeV2.saving = true;
  const savingRevision = editRevision;
  try {
    const next = await saveConfigV2(storeV2.version, c);
    // Apply only after success. Reuse the live arrays so open editors and
    // changes made while the request was in flight keep their references.
    if (apply) {
      const live = currentConfigV2();
      apply(live);
      storeV2.gameMaps = live.gameMaps;
      storeV2.maps = live.layouts;
      storeV2.difficulties = live.difficulties;
      storeV2.entranceTypes = live.entranceTypes;
    }
    storeV2.version = next.version;
    storeV2.updatedAt = next.updatedAt;
    loadedConfig = JSON.parse(JSON.stringify(next));
    syncRetiredLayoutIds(next);
    for (const layout of storeV2.maps) if (next.layouts.find(l => l.id === layout.id)?.modeLocked) layout.modeLocked = true;
    syncLastRemoved();
    const content = (config: MapConfigV3) => JSON.stringify([config.gameMaps, config.layouts, config.difficulties, config.entranceTypes]);
    storeV2.dirty = apply ? content(currentConfigV2()) !== content(next) : editRevision !== savingRevision;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "保存失败";
  } finally {
    storeV2.saving = false;
  }
}
export const activeMapsV2 = computed(() =>
  storeV2.maps.filter((l) => !l.deletedAt),
);
export function nextIdV2() {
  return Math.max(0, ...storeV2.maps.map((l) => l.id)) + 1;
}
export function requestFocusLayout(layoutId: number): void {
  storeV2.pendingFocusLayoutId = layoutId;
}
export function clearPendingFocusLayout(): void {
  storeV2.pendingFocusLayoutId = null;
}
export async function refreshFeedbackSummary(): Promise<void> {
  try {
    const summary = await fetchFeedbackSummary();
    storeV2.feedbackOpenCount = summary.openCount;
  } catch {
    // 统计数据库未就绪或会话异常时静默保留原角标
  }
}
