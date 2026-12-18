import { createContentClient } from "./content-client";
import { resolvePublicMediaUrls } from "@idv-map/shared/dynamic";
import { requestErrorMessage } from "./request-errors";
import { floorPreviewCache } from "./floor-preview-storage";
import { floorPreviewSources } from "./floor-preview-cache";

export const apiOrigin = import.meta.env.VITE_MAP_API_BASE_URL.replace(/\/$/, "");
export const content = createContentClient(() => new Promise((resolve, reject) => {
  uni.request({
    url: `${apiOrigin}/maps-v6.json?catalog=layouts`, method: "GET", timeout: 15000,
    success: response => {
      if (response.statusCode === 200) resolve(resolvePublicMediaUrls(response.data, `${apiOrigin}/maps-v6.json`));
      else reject(new Error(response.statusCode === 404 ? "地图数据暂未就绪，请稍后再试" : "地图服务暂时不可用，请稍后重试"));
    },
    fail: cause => {
      console.error("[content] request failed", apiOrigin, cause.errMsg);
      reject(new Error(requestErrorMessage(cause.errMsg)));
    },
  });
}), data => { void floorPreviewCache.reconcile(floorPreviewSources(data)); });
