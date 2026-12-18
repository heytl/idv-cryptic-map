<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { fitScale, type FloorSource } from '@idv-map/shared';
import { decodeMapImage, getDecodedMapImage } from '../composables/useMapImages';

const props = withDefaults(defineProps<{ source: FloorSource; width: number; height: number; showRoute?: boolean }>(), { showRoute: true });
const baseUrl = ref(props.source.url);
const ready = ref(false);
const baseFailed = ref(false);
const routeUrl = ref('');
const routeReady = ref(false);
const naturalSize = ref({ width: props.source.imageWidth ?? 0, height: props.source.imageHeight ?? 0 });
let requestId = 0;

function resolveSize(source: FloorSource, activeUrl: string, width: number, height: number) {
  const vector = Boolean(source.isSvg) && activeUrl === source.url;
  return {
    width: (vector ? source.imageWidth : undefined) ?? width,
    height: (vector ? source.imageHeight : undefined) ?? height,
  };
}

async function syncStill() {
  const id = ++requestId;
  const source = props.source;
  const wantRoute = Boolean(props.showRoute && source.overlayUrl);
  baseFailed.value = false;

  if (!source.url) {
    ready.value = false;
    routeReady.value = false;
    routeUrl.value = '';
    return;
  }

  const cachedBase = getDecodedMapImage(source.url);
  const cachedRoute = wantRoute && source.overlayUrl ? getDecodedMapImage(source.overlayUrl) : undefined;
  if (cachedBase && (!wantRoute || cachedRoute)) {
    baseUrl.value = source.url;
    naturalSize.value = resolveSize(source, source.url, cachedBase.width, cachedBase.height);
    routeUrl.value = wantRoute && source.overlayUrl ? source.overlayUrl : '';
    routeReady.value = wantRoute && Boolean(source.overlayUrl);
    ready.value = true;
    return;
  }

  ready.value = false;
  routeReady.value = false;
  routeUrl.value = '';
  baseUrl.value = source.url;
  naturalSize.value = { width: source.imageWidth ?? 0, height: source.imageHeight ?? 0 };

  const basePromise = cachedBase
    ? Promise.resolve<Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>>({
        naturalWidth: cachedBase.width,
        naturalHeight: cachedBase.height,
      })
    : decodeMapImage(source.url, { priority: 'low' });
  const routePromise = wantRoute && source.overlayUrl
    ? (cachedRoute
        ? Promise.resolve(true)
        : decodeMapImage(source.overlayUrl, { priority: 'low' }).then(() => true, () => false))
    : null;

  let activeUrl = source.url;
  let fellBack = false;
  let image: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>;
  try {
    image = await basePromise;
  } catch {
    if (id !== requestId) return;
    if (source.isSvg && source.rasterUrl && source.rasterUrl !== source.url) {
      fellBack = true;
      activeUrl = source.rasterUrl;
      try {
        image = await decodeMapImage(activeUrl, { priority: 'low' });
      } catch {
        if (id !== requestId) return;
        baseFailed.value = true;
        return;
      }
    } else {
      baseFailed.value = true;
      return;
    }
  }
  if (id !== requestId) return;

  let overlayOk = false;
  if (!fellBack && routePromise) {
    overlayOk = await routePromise;
    if (id !== requestId) return;
  }

  baseUrl.value = activeUrl;
  naturalSize.value = resolveSize(source, activeUrl, image.naturalWidth, image.naturalHeight);
  routeUrl.value = overlayOk && source.overlayUrl ? source.overlayUrl : '';
  routeReady.value = overlayOk && Boolean(source.overlayUrl);
  ready.value = true;
}

watch(
  [
    () => props.source.url,
    () => props.source.overlayUrl,
    () => props.source.rasterUrl,
    () => props.source.isSvg,
    () => props.source.imageWidth,
    () => props.source.imageHeight,
    () => props.showRoute,
  ],
  () => { void syncStill(); },
  { immediate: true },
);

onUnmounted(() => { ++requestId; });

const size = computed(() => props.source.region ?? naturalSize.value);
const ratio = computed(() => size.value.width && size.value.height
  ? fitScale(size.value, { width: props.width, height: props.height }) : 0);
const clipStyle = computed(() => ({
  width: `${size.value.width * ratio.value}px`, height: `${size.value.height * ratio.value}px`,
  left: `${(props.width - size.value.width * ratio.value) / 2}px`,
  top: `${(props.height - size.value.height * ratio.value) / 2}px`,
}));
const imageStyle = computed(() => ({
  width: `${naturalSize.value.width * ratio.value}px`, height: `${naturalSize.value.height * ratio.value}px`,
  left: `${-(props.source.region?.x ?? 0) * ratio.value}px`, top: `${-(props.source.region?.y ?? 0) * ratio.value}px`,
}));
</script>

<template>
  <div class="floor-still" aria-hidden="true">
    <div v-if="ready && !baseFailed" class="still-clip" :style="clipStyle">
      <img :key="baseUrl" :src="baseUrl" :style="imageStyle" alt="" draggable="false" decoding="sync" fetchpriority="low" />
      <img v-if="routeReady && routeUrl" :key="routeUrl" class="route-overlay" :src="routeUrl" :style="imageStyle" alt="" draggable="false" decoding="sync" fetchpriority="low" />
    </div>
  </div>
</template>

<style scoped>
.floor-still { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.still-clip { position: absolute; overflow: hidden; }
.still-clip img { position: absolute; max-width: none; }
</style>
