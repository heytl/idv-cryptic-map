<script setup lang="ts">
import type { LayoutPresentationV4, ViewportOrientation } from "@idv-map/shared/dynamic";
import { NAlert, NButton, NButtonGroup, NModal, NRadioButton, NRadioGroup, NSelect, NSwitch } from "naive-ui";
import { computed, nextTick, ref, watch } from "vue";
import { fetchMedia } from "../layoutMedia";
import { floorSlot, getVectorView, inspectSvgText, isFullSlot, ratiosMatch, slotOrientation, type ViewSlot } from "../svgTools";
import VectorLayers from "./VectorLayers.vue";

const props = defineProps<{
  displayName: string;
  presentation: LayoutPresentationV4;
  floorLabels: Record<string, string>;
  initialSlot: ViewSlot;
}>();
const emit = defineEmits<{ close: [] }>();
const selection = ref<"all" | ViewSlot>(isFullSlot(props.initialSlot) ? "all" : props.initialSlot);
const orientation = ref<ViewportOrientation>(isFullSlot(props.initialSlot) ? slotOrientation(props.initialSlot) : "horizontal");
const showRoute = ref(true);
const zoom = ref(1);
const stage = ref<HTMLElement>();
const options = computed(() => [
  ...(props.presentation.full?.horizontal || props.presentation.full?.vertical ? [{ value: "all", label: "全图" }] : []),
  ...Object.keys(props.presentation.floors ?? {}).map(id => ({ value: floorSlot(id), label: props.floorLabels[id] ?? id })),
]);
const fullView = computed(() => selection.value === "all");
const fallback = computed(() => fullView.value && !props.presentation.full?.[orientation.value]);
const view = computed(() => {
  if (selection.value !== "all") return getVectorView(props.presentation, selection.value);
  const full = props.presentation.full;
  return full?.[orientation.value] ?? full?.horizontal ?? full?.vertical;
});
const routeOptions = computed(() => [
  ...(view.value?.routeSvgKey ? [{ value: "legacy", label: "默认路线", key: view.value.routeSvgKey }] : []),
  ...(view.value?.routes ?? []).filter(r => !r.deletedAt).map(r => ({ value: r.routeId, label: r.name, key: r.routeSvgKey })),
]);
const selectedRoute = ref<string>();
const currentRoute = computed(() => routeOptions.value.find(r => r.value === selectedRoute.value) ?? routeOptions.value[0]);
const routeRatio = ref<number>();
watch(() => currentRoute.value?.key, async (key, _, onCleanup) => {
  routeRatio.value = undefined;
  if (!key) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const svg = await (await fetchMedia(key, controller.signal)).text();
    if (!controller.signal.aborted) routeRatio.value = inspectSvgText(svg).ratio;
  } catch {
    // 预览图片仍可独立加载。
  }
}, { immediate: true });
const ratioMismatch = computed(() => view.value && routeRatio.value !== undefined &&
  !ratiosMatch(routeRatio.value, view.value.logicalWidth / view.value.logicalHeight));
const fallbackText = computed(() => orientation.value === "vertical"
  ? "当前未上传竖屏全图，竖屏设备将自动展示横屏全图。"
  : "当前未上传横屏全图，横屏设备将自动展示竖屏全图。");

watch([selection, orientation], () => { zoom.value = 1; });
async function setZoom(value: number, event?: WheelEvent) {
  const next = Math.max(1, Math.min(8, value));
  const element = stage.value;
  if (!element || next === zoom.value) return;
  const bounds = element.getBoundingClientRect();
  const x = event ? event.clientX - bounds.left : element.clientWidth / 2;
  const y = event ? event.clientY - bounds.top : element.clientHeight / 2;
  const relativeX = (element.scrollLeft + x) / element.scrollWidth;
  const relativeY = (element.scrollTop + y) / element.scrollHeight;
  zoom.value = next;
  await nextTick();
  element.scrollTo(relativeX * element.scrollWidth - x, relativeY * element.scrollHeight - y);
}
</script>

<template>
  <n-modal :show="true" preset="card" :title="`双端预览 · ${displayName || '当前布局'}`"
    class="vector-preview-modal" @update:show="show => { if (!show) emit('close'); }">
    <div class="vector-preview-controls">
      <n-select v-model:value="selection" :options="options" aria-label="预览视图" />
      <n-radio-group v-if="fullView" v-model:value="orientation" aria-label="设备方向">
        <n-radio-button value="horizontal">横屏预览</n-radio-button>
        <n-radio-button value="vertical">竖屏预览</n-radio-button>
      </n-radio-group>
      <n-select v-if="routeOptions.length > 1" :value="currentRoute?.value" :options="routeOptions" aria-label="预览路线" @update:value="v => selectedRoute = v" />
      <label v-if="currentRoute" class="vector-route-toggle">
        <n-switch v-model:value="showRoute" aria-label="显示路线" />显示路线
      </label>
      <n-button-group>
        <n-button :disabled="zoom === 1" @click="setZoom(zoom / 1.25)">缩小</n-button>
        <n-button @click="setZoom(1)">适应画面</n-button>
        <n-button :disabled="zoom === 8" @click="setZoom(zoom * 1.25)">放大</n-button>
      </n-button-group>
    </div>
    <p v-if="fallback" class="muted vector-fallback">{{ fallbackText }}</p>
    <n-alert v-if="ratioMismatch" type="warning" class="vector-ratio-alert">
      路线与底图比例存在差异，请放大检查关键点位是否错位。
    </n-alert>
    <div v-if="view" ref="stage" class="vector-preview-stage" :class="fullView && orientation"
      tabindex="0" aria-label="地图预览" @wheel.prevent="setZoom(zoom * (Math.sign($event.deltaY) > 0 ? 1 / 1.15 : 1.15), $event)">
      <div class="vector-preview-scene" :style="{ '--zoom': zoom }">
        <VectorLayers :view="view" :show-route="showRoute" :route-key="currentRoute?.key" />
      </div>
    </div>
  </n-modal>
</template>
