import { hydrateConfigV6, isPublicMapConfigV5, migratePublicOfficialIdentity, resolvePublicMediaUrls, type DifficultyDefinition, type PublicGameMap, type GameMode, type PublicLayoutV4 } from "@idv-map/shared/dynamic";
export { isGameMode, isEntranceType, enabledEntranceTypesV2, isEnabledEntranceV2, defaultEntranceV2, catalogFilterValuesV2, isCatalogFilterV2, catalogFilterLabelV2, entranceFilterValueV2, entranceFilterLabelV2, findEntranceV2, availableFloors, type CatalogFilterV2 } from "@idv-map/shared/dynamic";
import { reactive, ref } from "vue";

export const mapsV2 = reactive<PublicLayoutV4[]>([]);
export const mapsV2UpdatedAt = ref("");
export const mapsV2Version = ref(0);
export const gameMaps = reactive<PublicGameMap[]>([]);
export const difficulties = reactive<DifficultyDefinition[]>([]);
export const mapsV2Error = ref("");
export const mapsV2Loading = ref(false);
export const mapsV2Loaded = ref(false);

let loadPromise: Promise<boolean> | null = null;

export function publicEndpoint(): string {
  const base = (import.meta.env.VITE_MAP_API_BASE_URL ?? "").replace(/\/$/, "");
  // 正式 Access 策略覆盖 /api/*；使用等价的公开文件路由可让网页、main 静态站和小程序
  // 在无需后台登录的情况下读取，同时仍由 Worker 从同一份 config:v4:current 下发。
  return `${base}/maps-v6.json?catalog=layouts`;
}

export async function ensureMapsV2(): Promise<boolean> {
  if (mapsV2Loaded.value || gameMaps.length > 0) return true;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    mapsV2Loading.value = true;
    mapsV2Error.value = "";
    try {
      const endpoint = publicEndpoint();
      const response = await fetch(endpoint, { cache: "no-cache" }).catch(async error => {
        // 离线升级时，旧版 SW 可能只缓存了未协商的配置。
        const previous = typeof caches !== "undefined" && await (await caches.open("maps-config-v6")).match(endpoint.split("?")[0]!);
        if (previous) return previous;
        throw error;
      });
      if (!response.ok)
        throw new Error(
          response.status === 404
            ? "地图数据尚未准备就绪，请稍后再试"
            : "地图数据暂时无法获取，请检查网络后重试",
        );
      const data = migratePublicOfficialIdentity(resolvePublicMediaUrls(await response.json(), new URL(publicEndpoint(), window.location.href).href));
      if (!isPublicMapConfigV5(data, true)) throw new Error("地图数据格式异常，请刷新页面后重试");
      hydrateConfigV6(data);
      mapsV2.splice(0, mapsV2.length, ...data.layouts);
      gameMaps.splice(0, gameMaps.length, ...data.gameMaps);
      difficulties.splice(0, difficulties.length, ...data.dictionaries.modes);
      mapsV2UpdatedAt.value = data.updatedAt;
      mapsV2Version.value = data.dataVersion;
      mapsV2Loaded.value = true;
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const isJsonError = error instanceof SyntaxError || /json|unexpected token/i.test(message);
      mapsV2Error.value = isJsonError
        ? "地图数据暂时无法读取，请稍后重试"
        : /fetch|network|load failed/i.test(message)
          ? "网络连接失败，请检查网络后重试"
          : message || "地图加载失败，请稍后重试";
      return false;
    } finally {
      mapsV2Loading.value = false;
      loadPromise = null;
    }
  })();
  return loadPromise;
}

export function findMapV2(
  id: number,
  mode?: GameMode,
  gameMapId?: string,
): PublicLayoutV4 | undefined {
  return mapsV2.find(
    (map) =>
      map.id === id &&
      (!mode || map.mode === mode) &&
      (!gameMapId || map.gameMapId === gameMapId),
  );
}
