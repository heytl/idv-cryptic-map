<script setup lang="ts">
import { computed, watch, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useZoomPan, ZOOM_CONFIG } from "../composables/useZoomPan";
import { useFloorMotion } from '../composables/useFloorMotion';
import { mapImageScale, prefetchMapImage, useMapImages } from '../composables/useMapImages';

import type { FloorSource, PixelRect } from "@idv-map/shared";
import type { RouteChoice } from "@idv-map/shared/dynamic";
import FloorStill from './FloorStill.vue';
import RouteSwitcher from './RouteSwitcher.vue';
const props = withDefaults(defineProps<{ imageUrl: string; region?: PixelRect; source?: FloorSource; sources?: FloorSource[]; floorIndex?: number; showRoute?: boolean; routeChoices?: RouteChoice[]; selectedRoute?: string }>(), {
  sources: () => [], floorIndex: 0, showRoute: true, routeChoices: () => [],
});
const emit = defineEmits<{ changeFloor: [index: number]; floorMotion: [index: number, duration: number];
  viewportResize: [width: number, height: number]; selectRoute: [id: string | null]; openRouteMenu: [] }>();

const viewportEl = ref<HTMLElement | null>(null);
const wrapperEl = ref<HTMLElement | null>(null);
const imgEl = ref<HTMLImageElement | null>(null);
const trackEl = ref<HTMLElement | null>(null);
const viewportSize = ref({ width: 0, height: 0 });
const { pendingFloor, settling, cancelMotion, dragTrack, returnTrack, requestFloor: startFloorMotion } = useFloorMotion({
  track: trackEl,
  width: () => viewportEl.value?.clientWidth ?? viewportSize.value.width,
  index: () => props.floorIndex,
  count: () => props.sources.length,
  change: index => emit('changeFloor', index),
  progress: (index, duration) => emit('floorMotion', index, duration),
});
function requestFloor(index: number) {
  const target = props.sources[index];
  if (target) {
    prefetchMapImage(target.url, 'high');
    if (props.showRoute && target.overlayUrl) prefetchMapImage(target.overlayUrl, 'high');
  }
  return startFloorMotion(index);
}
const previousIndex = computed(() => pendingFloor.value !== null && pendingFloor.value < props.floorIndex ? pendingFloor.value : props.floorIndex - 1);
const nextIndex = computed(() => pendingFloor.value !== null && pendingFloor.value > props.floorIndex ? pendingFloor.value : props.floorIndex + 1);
const previousSource = computed(() => props.sources[previousIndex.value]);
const nextSource = computed(() => props.sources[nextIndex.value]);

const requested = computed(() => props.source ?? {
  url: props.imageUrl, region: props.region, isSvg: /\.svg(?:[?#]|$)/i.test(props.imageUrl),
});
const { displayed, message, failed, dismissedRouteError, load, retryRoute, dispose } =
  useMapImages(requested, () => props.floorIndex, () => props.showRoute);
const neighborsEnabled = computed(() => Boolean(displayed.value) || pendingFloor.value !== null);
const displayedRegion = computed(() => displayed.value?.source.region);
const displayedIsSvg = computed(() => !!displayed.value?.source.isSvg && !displayedRegion.value);
const logicalSize = computed(() => displayedRegion.value ?? displayed.value);
const resampleScale = ref(1);
let resampleTimer: ReturnType<typeof setTimeout> | undefined;
let gestureActive = false;
function cancelResample() { clearTimeout(resampleTimer); }
function resample() {
  const size = logicalSize.value;
  resampleScale.value = displayedIsSvg.value && size
    ? mapImageScale(size.width, size.height, zoom.state.scale, window.devicePixelRatio || 1)
    : 1;
}
function scheduleResample() {
  cancelResample();
  if (displayedIsSvg.value && !gestureActive) resampleTimer = setTimeout(resample, 150);
}

const zoom = useZoomPan({
  viewport: viewportEl,
  wrapper: wrapperEl,
  img: imgEl,
  size: () => logicalSize.value,
  interaction(active) {
    gestureActive = active;
    scheduleResample();
  },
  swipe: {
    blocked: () => settling.value,
    previous: () => !!previousSource.value,
    next: () => !!nextSource.value,
    move: dragTrack,
    end: step => { if (step) void requestFloor(props.floorIndex + step); else returnTrack(); },
    cancel: cancelMotion,
  },
});

function fitWrapperToImage(reset: boolean) {
  if (reset) zoom.reset(true);
  else zoom.syncViewportResize();
  cancelResample();
  resample();
}
const wrapperStyle = computed(() => logicalSize.value
  ? { width: `${logicalSize.value.width}px`, height: `${logicalSize.value.height}px` } : undefined);
const layerStyle = computed(() => logicalSize.value && {
  width: `${logicalSize.value.width * resampleScale.value}px`,
  height: `${logicalSize.value.height * resampleScale.value}px`,
  transform: `scale(${1 / resampleScale.value})`,
  transformOrigin: '0 0',
});
const imageStyle = computed(() => {
  const region = displayedRegion.value;
  if (region) return {
    position: 'absolute' as const, left: `${-region.x}px`, top: `${-region.y}px`,
    width: `${displayed.value!.width}px`, height: 'auto', maxWidth: 'none',
  };
  return { position: 'static' as const, width: 'auto', height: 'auto', maxWidth: 'none',
    ...(displayedIsSvg.value ? layerStyle.value : undefined) };
});
function measureViewport() {
  const width = viewportEl.value?.clientWidth ?? 0;
  const height = viewportEl.value?.clientHeight ?? 0;
  viewportSize.value = { width, height };
  if (displayed.value) {
    zoom.syncViewportResize();
    scheduleResample();
  }
  emit('viewportResize', width, height);
}
let resizeObserver: ResizeObserver | undefined;
onMounted(() => {
  resizeObserver = new ResizeObserver(() => {
    measureViewport();
  });
  if (viewportEl.value) resizeObserver.observe(viewportEl.value);
  measureViewport();
  if (displayed.value) fitWrapperToImage(true);
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  cancelResample();
  dispose();
});
watch([() => props.floorIndex, () => requested.value.url, () => requested.value.region,
  () => requested.value.overlayUrl, () => requested.value.rasterUrl, () => requested.value.isSvg,
  () => requested.value.orientation, () => requested.value.imageWidth, () => requested.value.imageHeight], () => {
  cancelMotion();
  void load();
}, { immediate: true });
watch(displayed, (view, old) => {
  if (!view || !wrapperEl.value) return;
  const directionChanged = view.source.orientation !== old?.source.orientation && view.source.url !== old?.source.url;
  fitWrapperToImage(!old || old.floor !== view.floor || directionChanged);
});
watch(() => zoom.state.scale, scheduleResample);
defineExpose({ requestFloor, cancelMotion });

// ---- 页内全屏 ----
const isFullscreen = ref(false);
const closeBtnEl = ref<HTMLButtonElement | null>(null);
const fullscreenBtnEl = ref<HTMLButtonElement | null>(null);

async function toggleFullscreen() {
  const next = !isFullscreen.value;
  isFullscreen.value = next;
  await nextTick();
  measureViewport();
  if (next) closeBtnEl.value?.focus();
  else fullscreenBtnEl.value?.focus();
}

watch(isFullscreen, (open, _prev, onCleanup) => {
  if (!open || typeof window === 'undefined') return;
  const onKeydown = (e: KeyboardEvent) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      void toggleFullscreen();
      return;
    }
    if (e.key === 'Tab' && viewportEl.value) {
      const focusables = Array.from(
        viewportEl.value.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])',
        ),
      ).filter(
        (el) =>
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== 'hidden',
      );
      if (!focusables.length) {
        e.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const current = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!current || !viewportEl.value.contains(current) || current === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!current || !viewportEl.value.contains(current) || current === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  window.addEventListener('keydown', onKeydown);
  onCleanup(() => window.removeEventListener('keydown', onKeydown));
});

// 点击图片外部（即视口黑边背景）退出全屏
function onViewportClick(e: MouseEvent) {
  if (isFullscreen.value && (e.target === viewportEl.value || (e.target as Element).classList.contains('current-floor-window'))) {
    toggleFullscreen();
  }
}
</script>

<template>
  <!-- 地图视口 -->
  <div
    id="map-viewport"
    ref="viewportEl"
    class="map-viewport"
    :class="{ 'in-page-fullscreen': isFullscreen, 'floor-settling': settling }"
    :role="isFullscreen ? 'dialog' : undefined"
    :aria-modal="isFullscreen ? 'true' : undefined"
    :aria-label="isFullscreen ? '全屏查看地图' : undefined"
    @pointerdown.capture="cancelResample"
    @pointerup.capture="scheduleResample"
    @pointercancel.capture="scheduleResample"
    @wheel.capture="scheduleResample"
    @click="onViewportClick"
  >
    <!-- 全屏关闭按钮 -->
    <button
      ref="closeBtnEl"
      class="fullscreen-close-btn"
      title="退出全屏" aria-label="退出全屏"
      @click.stop="toggleFullscreen"
    >
      &times;
    </button>
    <div ref="trackEl" class="floor-track">
      <div v-if="neighborsEnabled && previousSource" class="floor-neighbor previous"><FloorStill :key="previousIndex + previousSource.url" :source="previousSource" :width="viewportSize.width" :height="viewportSize.height" :show-route="showRoute" /></div>
      <div v-if="neighborsEnabled && nextSource" class="floor-neighbor next"><FloorStill :key="nextIndex + nextSource.url" :source="nextSource" :width="viewportSize.width" :height="viewportSize.height" :show-route="showRoute" /></div>
      <div class="current-floor-window">
        <div id="map-wrapper" ref="wrapperEl" class="map-wrapper" :style="wrapperStyle">
          <img
            v-if="displayed"
            id="main-map-img"
            ref="imgEl"
            :src="displayed.src"
            :style="imageStyle"
            alt="交互地图"
            draggable="false"
            decoding="sync"
            fetchpriority="high"
          />
          <img v-if="showRoute && displayed?.route.status === 'ready' && displayed.source.overlayUrl === requested.overlayUrl" :key="displayed.route.url" class="route-overlay"
            :src="displayed.route.url" :style="layerStyle" alt="" draggable="false" decoding="sync" fetchpriority="high"
            @error="displayed.route.status = 'failed'" />
        </div>
      </div>
    </div>
    <!-- 遮罩图层，制造神秘感 -->
    <div class="vignette-overlay"></div>
    <div v-if="failed" class="map-load-state map-load-error" role="alert">
      <span>地图图片加载失败，请检查网络后重试</span>
      <button class="tab-btn" type="button" @click.stop="load(true)">重新加载</button>
    </div>
    <span v-else-if="message" class="map-load-state" role="status">{{ message }}</span>
    <div v-if="showRoute && displayed?.route.status === 'failed' && !dismissedRouteError"
      class="map-route-status map-route-error">
      <span role="status">路线图层加载失败</span>
      <button type="button" @click.stop="retryRoute">重试</button>
      <button type="button" aria-label="关闭提示" @click.stop="dismissedRouteError = true">×</button>
    </div>

    <!-- 地图浮动工具栏 -->
    <div class="map-floating-controls">
      <button
        v-if="!isFullscreen"
        ref="fullscreenBtnEl"
        class="tool-btn fullscreen-btn"
        title="全屏查看"
        aria-label="全屏查看"
        @click.stop="toggleFullscreen"
      >
        <svg
          class="fullscreen-icon-expand"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M15 3h6v6"></path>
          <path d="M9 21H3v-6"></path>
          <path d="M21 3l-7 7"></path>
          <path d="M3 21l7-7"></path>
        </svg>
      </button>
      <RouteSwitcher :choices="routeChoices" :visible="showRoute" :selected="selectedRoute"
        :floor-index="floorIndex" @select="emit('selectRoute', $event)" @open-menu="emit('openRouteMenu')" />
      <button
        class="tool-btn rotate-btn"
        title="顺时针旋转 90°"
        aria-label="顺时针旋转 90°"
        @click.stop="zoom.rotateMap()"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"></path>
          <polyline points="21 3 21 8 16 8"></polyline>
        </svg>
      </button>
      <button
        class="tool-btn reset-btn"
        title="重置视角与居中"
        aria-label="重置视角与居中"
        @click.stop="zoom.reset(true)"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M3 9V5a2 2 0 0 1 2-2h4"></path>
          <path d="M15 3h4a2 2 0 0 1 2 2v4"></path>
          <path d="M21 15v4a2 2 0 0 1-2 2h-4"></path>
          <path d="M9 21H5a2 2 0 0 1-2-2v-4"></path>
          <circle cx="12" cy="12" r="3"></circle>
        </svg>
      </button>
      <button
        class="tool-btn zoom-in-btn"
        :disabled="!zoom.canZoomIn.value"
        :title="zoom.canZoomIn.value ? '放大地图' : '已放到最大'"
        :aria-label="zoom.canZoomIn.value ? '放大地图' : '已放到最大'"
        @click.stop="zoom.zoomByFactor(ZOOM_CONFIG.buttonZoomFactor)"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </button>
      <button
        class="tool-btn zoom-out-btn"
        :disabled="!zoom.canZoomOut.value"
        :title="zoom.canZoomOut.value ? '缩小地图' : '已缩到最小'"
        :aria-label="zoom.canZoomOut.value ? '缩小地图' : '已缩到最小'"
        @click.stop="zoom.zoomByFactor(1 / ZOOM_CONFIG.buttonZoomFactor)"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </button>
    </div>
    <div v-if="!isFullscreen" class="map-bottom-left-slot" @click.stop>
      <slot name="bottom-left" />
    </div>
  </div>
</template>

<style scoped>
.map-viewport.in-page-fullscreen { width: 100%; height: var(--strategy-viewport-height, 100vh); min-height: 0; }
.map-wrapper { transition: none; overflow: hidden; position: absolute; }
.map-floating-controls { top: 8px; right: 8px; gap: 6px; }
.tool-btn:disabled { opacity: 0.4; cursor: not-allowed; pointer-events: auto; }
.map-viewport { touch-action: none; overscroll-behavior: contain; }
.map-viewport:has(.route-menu) { touch-action: pan-y; }
.floor-track, .current-floor-window, .floor-neighbor { position: absolute; inset: 0; }
.floor-track { will-change: transform; }
.current-floor-window { overflow: hidden; }
.floor-neighbor { pointer-events: none; }
.floor-neighbor.previous { transform: translateX(calc(-100% - 12px)); }
.floor-neighbor.next { transform: translateX(calc(100% + 12px)); }
.route-overlay { position: absolute; left: 0; top: 0; max-width: none; pointer-events: none; }
.map-load-state, .map-route-status { position: absolute; left: 50%; z-index: 9; transform: translateX(-50%); color: var(--detail-muted); }
.map-load-state { top: 50%; transform: translate(-50%, -50%); width: max-content; max-width: calc(100% - 80px); text-align: center; pointer-events: none; }
.map-load-error button { display: block; margin: 12px auto 0; pointer-events: auto; }
.map-route-status { bottom: 20px; bottom: calc(20px + env(safe-area-inset-bottom)); padding: 5px 12px; border: 1px solid var(--detail-line); border-radius: 999px; background: var(--detail-ink); white-space: nowrap; }
.map-route-error button { padding: 5px 8px; border: 0; background: transparent; color: var(--detail-brass); cursor: pointer; }
</style>
