<script setup lang="ts">
import {
  DEFAULT_FLOOR,
  floorLabel,
  resolveFloorSource,
  resolveViewportOrientation,
  ENTRANCE_LABELS,
  MODE_LABELS,
  enabledEntranceTypes,
  catalogFilterTitle,
  type EntranceType,
  type FloorType,
  type ViewportOrientation,
} from "@idv-map/shared/dynamic";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import FloorSwitchV2 from "../components/FloorSwitchV2.vue";
import HandbookIcon from "../components/HandbookIcon.vue";
import LegendBox from "../components/LegendBox.vue";
import MapViewport from "../components/MapViewport.vue";
import { ENABLE_FEEDBACK } from "../capabilities";
import { openFeedbackModal } from "../composables/useFeedbackModal";
import {
  availableFloors,
  gameMaps,
  entranceFilterLabelV2,
  findEntranceV2,
  mapsV2Error,
  mapsV2Loaded,
  mapsV2Loading,
} from "../data/maps-v2";
import { findOfficialLayout, officialLayoutPath } from "../data/official-layout";
import { currentLayout, initialEntrance, returnToCatalog } from "../layoutNavigation";
import { retryMapsRoute } from "../v2Navigation";
import { layoutRouteChoices, useRoutePreference } from "../routePreference";
import { prefetchLayoutRoutes } from "../prefetchLayout";

const referenceDialog = ref<HTMLDialogElement | null>(null);
const referenceMounted = ref(false);
const viewer = ref<InstanceType<typeof MapViewport> | null>(null);
const floorMotion = ref<{ index: number; duration: number } | null>(null);
// iPad Safari may size 100dvh beyond the currently visible area when its bars
// are shown. Use the visual viewport so the map's fitted image stays visible.
const viewportHeight = ref(0);
const orientation = ref<ViewportOrientation>(resolveViewportOrientation(
  window.innerWidth, window.visualViewport?.height ?? window.innerHeight,
));
function onViewportResize(width: number, height: number) {
  orientation.value = resolveViewportOrientation(width, height, orientation.value);
}
function updateViewportHeight() {
  viewportHeight.value = window.visualViewport?.height ?? window.innerHeight;
}
onMounted(() => {
  updateViewportHeight();
  window.addEventListener("resize", updateViewportHeight);
  window.visualViewport?.addEventListener("resize", updateViewportHeight);
});
onUnmounted(() => {
  window.removeEventListener("resize", updateViewportHeight);
  window.visualViewport?.removeEventListener("resize", updateViewportHeight);
});
async function openReference() {
  referenceMounted.value = true;
  await nextTick();
  referenceDialog.value?.showModal();
}
function closeReference(event: MouseEvent) {
  if (event.target !== referenceDialog.value) return;
  const box = referenceDialog.value!.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) referenceDialog.value?.close();
}

const route = useRoute();
const router = useRouter();
const shortRoute = computed(() => route.name === "strategy-short");
const officialLookup = computed(() =>
  shortRoute.value
    ? findOfficialLayout(route.params.officialSeason, route.params.officialDifficulty, route.params.officialNumber)
    : undefined,
);
const shortError = computed(() =>
  officialLookup.value?.status === "conflict"
    ? "官方序号存在冲突，暂不可访问"
    : "该地图不存在或已撤下",
);
const map = computed(() => currentLayout(router));
const mode = computed(() => map.value?.mode ?? "hard");
const localEntranceType = ref<EntranceType>();
const localFloor = ref<FloorType>(DEFAULT_FLOOR);
const entranceType = computed<EntranceType>(() =>
  localEntranceType.value ?? initialEntrance(router, map.value) ?? "",
);
watch(() => map.value?.id, () => {
  localFloor.value = DEFAULT_FLOOR;
  localEntranceType.value = undefined;
  referenceMounted.value = false;
});
const entrance = computed(() => {
  if (!map.value) return undefined;
  return findEntranceV2(map.value, entranceType.value);
});
const currentGameMap = computed(() =>
  gameMaps.find((m) => m.id === map.value?.gameMapId),
);
const enabledEntrances = computed(() => {
  const enabled = enabledEntranceTypes(currentGameMap.value, mode.value);
  return (
    map.value?.entrances.filter((item) => enabled.includes(item.type)) ?? []
  );
});
const entranceFilterTitleText = computed(() =>
  catalogFilterTitle(entranceType.value, currentGameMap.value, mode.value),
);
const entranceFilterText = computed(() =>
  entrance.value ? entranceFilterLabelV2(entrance.value) : "",
);
const floors = computed(() =>
  map.value ? availableFloors(map.value) : [DEFAULT_FLOOR],
);
const floorLabels = computed(() => Object.fromEntries(floors.value.map(id => [id, floorLabel(map.value, id)])));
const floor = computed<FloorType>(() => {
  return floors.value.includes(localFloor.value) ? localFloor.value : DEFAULT_FLOOR;
});
const routeChoices = computed(() => map.value ? layoutRouteChoices(map.value, floors.value) : []);
const { showRoute, selected, subtitle: routeSubtitle, isHidden: isRouteHidden, selectRoute } = useRoutePreference(() => routeChoices.value);
const floorSources = computed(() => {
  const layout = map.value;
  if (!layout) return [];
  const routeId = showRoute.value ? selected.value?.routeId ?? null : null;
  return floors.value.map(item => resolveFloorSource(layout, item, { orientation: orientation.value, routeId })!);
});
const floorIndex = computed(() => floors.value.indexOf(floor.value));
const source = computed(() => floorSources.value[floorIndex.value]);
const region = computed(() => source.value?.region);
const imageUrl = computed(() => source.value?.url ?? "");

function setFloor(next: FloorType) {
  localFloor.value = next;
}
function selectFloor(next: FloorType) { void viewer.value?.requestFloor(floors.value.indexOf(next)); }
function trackFloorMotion(index: number, duration: number) { floorMotion.value = { index, duration }; }

function setEntrance(next: EntranceType) {
  if (shortRoute.value) {
    localEntranceType.value = next;
    return;
  }
  void router.replace({ path: "/", force: true, state: { idvEntrance: next } });
}

function warmRouteMenu() {
  if (!showRoute.value) return;
  prefetchLayoutRoutes(map.value, floor.value, orientation.value, routeChoices.value, selected.value?.routeId);
}

function goBack() {
  returnToCatalog(router, map.value);
}

function openMapFeedback(closeDrawer = false) {
  if (!ENABLE_FEEDBACK) return;
  if (closeDrawer && referenceDialog.value?.open) {
    referenceDialog.value.close();
  }
  const layout = map.value;
  const currentShort = layout ? officialLayoutPath(layout) ?? undefined : undefined;
  openFeedbackModal({
    defaultCategory: "map_error",
    context: {
      pageType: "strategy",
      gameMapId: layout?.gameMapId,
      gameMapName: currentGameMap.value?.name,
      mode: layout?.mode,
      modeLabel: layout?.mode ? MODE_LABELS[layout.mode] ?? layout.mode : undefined,
      layoutId: layout?.id,
      layoutName: layout?.displayName,
      shortPath: currentShort,
      entranceType: entrance.value?.type,
      entranceLabel:
        entrance.value?.typeLabel ||
        (entrance.value?.type ? ENTRANCE_LABELS[entrance.value.type] ?? entrance.value.type : undefined),
      floor: floor.value,
      floorLabel: floorLabels.value[floor.value] ?? floor.value,
      routeId: showRoute.value ? selected.value?.routeId ?? undefined : undefined,
      routeName: showRoute.value ? selected.value?.name ?? undefined : undefined,
      showRoute: showRoute.value,
      pageUrl: currentShort || (typeof window !== "undefined" ? window.location.pathname : "/"),
    },
  });
}
</script>

<template>
  <main v-if="map && (entrance || map.baseOnly)" id="strategy-v2-view" class="view-panel active" :style="viewportHeight ? { '--strategy-viewport-height': `${viewportHeight}px` } : undefined">
    <div class="control-bar">
      <button class="btn-back" aria-label="返回手记目录" @click="goBack">‹ 返回</button>
      <div class="map-title-container">
        <h2 class="map-title">{{ map.displayName }}</h2>
        <span v-if="routeSubtitle" class="map-route-subtitle" :class="{ 'is-hidden': isRouteHidden }" aria-live="polite">{{ routeSubtitle }}</span>
      </div>
      <div class="floor-toggle-wrapper">
        <FloorSwitchV2 :labels="floorLabels" :floor="floor" :floors="floors" :motion-index="floorMotion?.index" :duration="floorMotion?.duration" @change="selectFloor" />
      </div>
      <button v-if="entrance" class="reference-trigger" @click="openReference">入口参考</button>
    </div>

    <div class="detail-container">
      <dialog v-if="entrance" ref="referenceDialog" class="reference-dialog" aria-labelledby="reference-title" @click="closeReference">
        <header class="reference-heading"><h2 id="reference-title">入口参考与备注</h2><button aria-label="关闭入口参考" @click="referenceDialog?.close()">×</button></header>
        <div v-if="referenceMounted" class="parchment-card tight">
          <div class="card-inner">
            <h3 class="sidebar-title">{{ entrance.typeLabel }}入口参考</h3>
            <div class="entry-img-container" :class="{ 'is-svg': entrance.vector?.svgUrl }">
              <img
                :src="entrance.vector?.svgUrl ?? entrance.imageUrl"
                :alt="`${entrance.typeLabel}入口图`"
              />
              <div class="scan-line"></div>
            </div>
            <div v-if="entranceFilterText || map.remarks" class="sidebar-info-box">
              <div v-if="entranceFilterText" class="info-item">
                <span class="label">{{ entranceFilterTitleText }}:</span>
                <span class="value">{{ entranceFilterText }}</span>
              </div>
              <div v-if="map.remarks" class="info-item">
                <span class="label">特征备注:</span
                ><span class="value handwriting">{{ map.remarks }}</span>
              </div>
            </div>
            <div v-if="enabledEntrances.length > 1" class="v2-entrance-switch">
              <button
                v-for="item in enabledEntrances"
                :key="item.id"
                class="tab-btn"
                :class="{ active: item.type === entranceType }"
                @click="setEntrance(item.type)"
              >
                {{ item.typeLabel || ENTRANCE_LABELS[item.type] || item.type }}
              </button>
            </div>
            <LegendBox />
            <button
              v-if="ENABLE_FEEDBACK"
              type="button"
              class="reference-feedback-btn"
              @click="openMapFeedback(true)"
            >
              <HandbookIcon name="message" class="reference-feedback-icon" />
              <span>本图有误？提交纠错反馈</span>
            </button>
          </div>
        </div>
      </dialog>

      <section class="map-main-panel">
        <MapViewport :key="map.id" ref="viewer" :source="source" :image-url="imageUrl" :region="region"
          :sources="floorSources" :floor-index="floorIndex" :show-route="showRoute"
          :route-choices="routeChoices" :selected-route="selected?.routeId" @select-route="selectRoute"
          @open-route-menu="warmRouteMenu"
          @viewport-resize="onViewportResize" @change-floor="setFloor(floors[$event]!)" @floor-motion="trackFloorMotion">
          <template v-if="ENABLE_FEEDBACK" #bottom-left>
            <button
              type="button"
              class="map-feedback-fab"
              title="反馈本图路线或问题"
              aria-label="反馈本图路线或问题"
              @click="openMapFeedback(false)"
            >
              <HandbookIcon name="message" class="map-feedback-fab-icon" />
              <span class="map-feedback-fab-label">反馈</span>
            </button>
          </template>
        </MapViewport>
      </section>
    </div>
  </main>
  <main v-else-if="shortRoute && mapsV2Loaded && !mapsV2Loading && !mapsV2Error" id="strategy-v2-view" class="view-panel active">
    <section class="parchment-card strategy-load-state">
      <div class="card-inner">
        <div class="v2-empty">
          <p class="v2-empty-text" role="status">{{ shortError }}</p>
          <div class="strategy-load-actions">
            <button
              type="button"
              class="tab-btn v2-empty-action"
              @click="goBack"
            >
              返回选图
            </button>
          </div>
        </div>
      </div>
    </section>
  </main>
  <main v-else-if="mapsV2Error || mapsV2Loading" id="strategy-v2-view" class="view-panel active">
    <section class="parchment-card strategy-load-state">
      <div class="card-inner">
        <div class="v2-empty">
          <p class="v2-empty-text" role="status">
            {{ mapsV2Loading ? "正在加载地图…" : mapsV2Error }}
          </p>
          <div class="strategy-load-actions">
            <button
              type="button"
              class="tab-btn v2-empty-action"
              :disabled="mapsV2Loading"
              @click="retryMapsRoute(router)"
            >
              重新加载
            </button>
            <button
              type="button"
              class="tab-btn v2-empty-action"
              @click="goBack"
            >
              返回选图
            </button>
          </div>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
#strategy-v2-view { display: flex; flex-direction: column; height: var(--strategy-viewport-height, 100vh); min-height: 0; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.control-bar { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; flex: none; margin: 0; border: 0; border-radius: 0; box-shadow: none; }
.btn-back { width: auto; background: transparent; border: 0; box-shadow: none; padding: 6px 10px; }
.map-title-container { min-width: 0; flex-wrap: nowrap; gap: 0; }
.map-title, .map-route-subtitle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.4; }
.map-title { flex: none; max-width: 100%; font-size: 1.1rem; }
.map-title:not(:last-child) { max-width: 60%; }
.map-route-subtitle { margin-left: 8px; font-size: .75rem; color: var(--detail-muted); }
.map-route-subtitle.is-hidden { opacity: .72; }
.control-bar button { min-height: 44px; }
.floor-toggle-wrapper { margin: 0; }
.reference-trigger { padding: 6px 10px; border: 0; box-shadow: none; background: transparent; }
.detail-container { display: flex; flex: 1; min-height: 0; gap: 0; }
.map-main-panel { flex: 1; min-width: 0; min-height: 0; }
.strategy-load-state { margin: 24px auto; width: min(560px, calc(100% - 32px)); }
.strategy-load-actions { display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; margin-top: 12px; }
.strategy-load-actions .v2-empty-action:disabled { opacity: 0.6; cursor: wait; }
.map-main-panel :deep(.map-viewport) { min-height: 0; border: 0; border-radius: 0; }
.map-main-panel :deep(.vignette-overlay) { display: none; }
.reference-dialog { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(360px, 100%); max-width: 100%; height: var(--strategy-viewport-height, 100vh); max-height: var(--strategy-viewport-height, 100vh); overflow: auto; border: 0; padding: 16px; }
.reference-dialog::backdrop { background: rgba(10,11,13,.65); }
.reference-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.reference-heading h2 { font-size: 1.1rem; }
.reference-heading button { width: 44px; height: 44px; border: 0; background: transparent; font: inherit; font-size: 24px; color: inherit; cursor: pointer; }
.reference-dialog .parchment-card { padding: 0; border: 0; box-shadow: none; }
.reference-dialog .card-inner { padding: 0; border: 0; }

/* A continuous ink-blue canvas, with brass reserved for controls. */
#strategy-v2-view {
  --detail-ink: #151d23;
  --detail-surface: #1c272f;
  --detail-brass: #c3a168;
  --detail-muted: #b1a58f;
  --detail-line: #454a49;
  background: transparent;
}
.control-bar {
  position: relative;
  isolation: isolate;
  background: transparent;
  border-bottom: 0;
  padding: 3px 16px;
  gap: 16px;
}
.control-bar::before {
  content: "";
  position: absolute;
  inset: 0 calc((100% - 100vw) / 2);
  z-index: -1;
  pointer-events: none;
  background: rgba(17, 24, 30, .72);
  border-bottom: 1px solid rgba(195, 161, 104, .14);
}
.map-title-container { justify-content: flex-start; padding-left: 16px; border-left: 1px solid var(--detail-line); }
.map-title { color: #e1c795; font-weight: 500; letter-spacing: .06em; }
.control-bar .btn-back,
.control-bar .reference-trigger {
  color: var(--detail-brass); background: transparent; border: 0;
  border-radius: 0; box-shadow: none; font: inherit; font-weight: 500; transform: none; cursor: pointer;
  transition: color .18s ease;
}
.control-bar .reference-trigger { padding-inline: 10px; }
.control-bar .btn-back:hover,
.control-bar .reference-trigger:hover { color: #f0d8ab; }
.floor-toggle-wrapper :deep(.floor-switch) { border: 1px solid var(--detail-line); border-radius: 999px; background: var(--detail-ink); padding: 2px; gap: 2px; }
.floor-toggle-wrapper :deep(.switch-btn) { color: var(--detail-muted); border-radius: 999px; min-width: 52px; padding: 6px 12px; background: transparent; font-family: inherit; font-weight: 500; transition: color .18s ease, background-color .18s ease; }
.floor-toggle-wrapper :deep(.switch-btn:hover) { color: #f0d8ab; }
.floor-toggle-wrapper :deep(.switch-btn.active) { color: #171710; background: transparent; box-shadow: none; }
.map-main-panel :deep(.map-viewport) {
  background: transparent;
}
.map-main-panel :deep(.map-viewport.in-page-fullscreen) {
  background-color: var(--strategy-canvas);
  background-image: var(--strategy-atmosphere);
}
.map-main-panel :deep(.tool-btn),
.map-main-panel :deep(.fullscreen-close-btn) {
  border: 1px solid var(--detail-line); border-radius: 50%;
  background: var(--detail-surface); color: var(--detail-brass); opacity: 1;
  box-shadow: 0 2px 8px rgba(0,0,0,.2); transform: none;
  transition: color .18s ease, border-color .18s ease, background-color .18s ease;
}
.map-main-panel :deep(.route-btn.active) { background-color: var(--detail-brass); color: var(--detail-ink); }
@media (hover: hover) and (pointer: fine) {
  .map-main-panel :deep(.tool-btn:hover),
  .map-main-panel :deep(.fullscreen-close-btn:hover) { color: #f0d8ab; border-color: #917345; background: #2a3740; transform: none; }
  .map-main-panel :deep(.tool-btn.route-btn.active:hover) { background-color: #d4b57d; color: var(--detail-ink); }
  .map-main-panel :deep(.tool-btn.route-btn.active:active) { background-color: #b08f56; }
}
.map-main-panel :deep(.tool-btn:active) { background: var(--detail-brass); color: var(--detail-ink); transform: none; }
.reference-dialog { inset-inline-end: max(0px, calc((100vw - var(--strategy-max-width)) / 2)); border-left: 1px solid var(--detail-line); background: var(--detail-surface); color: var(--text-light); color-scheme: dark; }
.reference-dialog .parchment-card { background: transparent; color: inherit; }
.reference-dialog .sidebar-title { color: #e1c795; border-color: var(--detail-line); }
.reference-dialog .entry-img-container { border-color: var(--detail-line); }
.reference-dialog .sidebar-info-box { background: transparent; padding-inline: 0; }
.reference-dialog .info-item .label { color: var(--detail-muted); }
.reference-dialog .tab-btn { background: transparent; color: var(--detail-muted); border: 1px solid var(--detail-line); box-shadow: none; transform: none; }
.reference-dialog .tab-btn:hover { color: #f0d8ab; border-color: var(--detail-brass); }
.reference-dialog .tab-btn.active { background: var(--detail-brass); color: var(--detail-ink); border-color: var(--detail-brass); }
.reference-dialog :deep(.legend-box) { border-color: var(--detail-line); }
.reference-dialog :deep(.legend-label) { color: var(--text-light); }
.reference-dialog :deep(.legend-title) { color: var(--detail-muted); }
.reference-heading { color: #e1c795; border-bottom: 1px solid var(--detail-line); padding-bottom: 8px; }
.reference-feedback-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 42px;
  margin-top: 16px;
  padding: 9px 12px;
  border: 1px solid rgba(195, 161, 104, 0.45);
  border-radius: 4px;
  background: rgba(195, 161, 104, 0.1);
  color: var(--detail-brass);
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color .18s ease, border-color .18s ease, color .18s ease;
}
.reference-feedback-btn:hover {
  background: rgba(195, 161, 104, 0.2);
  border-color: var(--detail-brass);
  color: #f3dfb8;
}
.reference-feedback-icon { width: 16px; height: 16px; flex-shrink: 0; }
.map-main-panel :deep(.map-bottom-left-slot) {
  position: absolute;
  left: 12px;
  bottom: 12px;
  bottom: calc(12px + env(safe-area-inset-bottom));
  z-index: 8;
}
.map-feedback-fab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 34px;
  padding: 5px 11px;
  border: 1px solid rgba(195, 161, 104, 0.34);
  border-radius: 999px;
  background: rgba(21, 29, 35, 0.68);
  color: rgba(225, 199, 149, 0.88);
  backdrop-filter: blur(4px);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: background-color .18s ease, border-color .18s ease, color .18s ease, opacity .18s ease;
}
.map-feedback-fab:hover {
  background: rgba(28, 39, 47, 0.92);
  border-color: var(--detail-brass);
  color: #f3dfb8;
}
.map-feedback-fab-icon { width: 15px; height: 15px; flex-shrink: 0; }
@media (max-width: 768px) {
  .map-main-panel :deep(.map-bottom-left-slot) { left: 8px; bottom: 8px; bottom: calc(8px + env(safe-area-inset-bottom)); }
  .map-feedback-fab { min-width: 36px; min-height: 36px; padding: 6px 8px; }
  .map-feedback-fab-label { display: none; }
  .control-bar { grid-template-columns: auto minmax(0, 1fr) auto; }
  .floor-toggle-wrapper { grid-column: 1 / -1; grid-row: 2; justify-content: center; }
  .reference-trigger { grid-column: 3; grid-row: 1; }
  .btn-back { padding: 4px; }
  .reference-dialog { inset: auto 0 0; width: 100%; height: auto; max-height: 80dvh; border-radius: 12px 12px 0 0; padding-bottom: max(16px, env(safe-area-inset-bottom)); }
  .control-bar { padding: 0 8px 5px; gap: 0 6px; }
  .map-title-container { justify-content: center; align-items: center; padding-left: 0; border-left: 0; }
  .map-title { font-size: .98rem; letter-spacing: .02em; }
  .map-route-subtitle { margin-left: 6px; font-size: .7rem; }
  .control-bar .reference-trigger { padding: 4px 6px; }
  .floor-toggle-wrapper :deep(.floor-switch) { width: min(100%, 320px); background: transparent; border: 0; padding: 0; }
  .floor-toggle-wrapper :deep(.switch-btn) { min-width: 0; padding: 5px 10px; }
  .reference-dialog { border-left: 0; border-top: 1px solid var(--detail-line); }
  .control-bar .btn-back { font-size: .85rem; }
  .control-bar .reference-trigger { font-size: .8rem; }
}
@media (prefers-reduced-motion: reduce) {
  .control-bar button, .floor-toggle-wrapper :deep(.switch-btn), .map-main-panel :deep(.tool-btn) { transition: none; }
}
</style>
