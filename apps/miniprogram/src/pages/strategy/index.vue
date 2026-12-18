<script setup lang="ts">
import { computed, ref, shallowRef, nextTick, onBeforeUnmount, watch, getCurrentInstance } from "vue";
import { onHide, onLoad, onResize, onShow } from "@dcloudio/uni-app";
import { DEFAULT_FLOOR, floorLabel, availableFloors, availableRoutes, resolveFloorSource, resolveViewportOrientation,
  enabledEntranceTypes, type FloorType, type PublicLayoutV4, type ViewportOrientation } from "@idv-map/shared/dynamic";
import MapViewport from "../../components/MapViewport.vue";
import FloorPreview from "../../components/FloorPreview.vue";
import { adjacentFloor } from "../../services/map-gestures";
import { content } from "../../services/content";
import { createMiniProgramVisitTracker } from "../../services/telemetry";

const layout = shallowRef<PublicLayoutV4>();
const floor = ref<FloorType>(DEFAULT_FLOOR);
const error = ref("");
const loading = ref(false);
const focused = ref(false);
const transitioningFloor = ref<number | null>(null);
const windowHeight = ref(0);
const windowWidth = ref(0);
const orientation = ref<ViewportOrientation>();
function updateWindowSize(size: Pick<UniApp.GetWindowInfoResult, "windowWidth" | "windowHeight">) {
  windowWidth.value = size.windowWidth;
  windowHeight.value = size.windowHeight;
  orientation.value = resolveViewportOrientation(windowWidth.value, windowHeight.value, orientation.value);
}
const mapReady = ref(false);
const mapInteracting = ref(false);
const foreground = ref(true);
const viewer = ref<InstanceType<typeof MapViewport>>();
const imagePreview = ref<InstanceType<typeof FloorPreview>>();
let params: Record<string, string | undefined> = {};
const floors = computed(() => layout.value ? availableFloors(layout.value) : []);
const floorIndex = computed(() => floors.value.indexOf(floor.value));
const selectedRoute = ref<string | null>();
const routeOptions = computed(() => layout.value ? availableRoutes(layout.value, floor.value, orientation.value) : []);
watch(routeOptions, options => {
  if (selectedRoute.value === undefined && options.length) selectedRoute.value = options[0].routeId;
});
const routeItems = computed(() => [...routeOptions.value, { routeId: null, name: "隐藏路线" }]);
const routeIndex = computed(() => routeItems.value.findIndex(item => item.routeId === selectedRoute.value));
function selectRoute(event: { detail: { value: string | number } }) {
  const item = routeItems.value[Number(event.detail.value)];
  if (item) selectedRoute.value = item.routeId;
}
const floorSources = computed(() => layout.value
  ? floors.value.map(item => resolveFloorSource(layout.value!, item, { orientation: orientation.value, preferRaster: true, routeId: selectedRoute.value })!) : []);
const source = computed(() => floorSources.value[floorIndex.value]);
const highlightedFloor = computed(() => transitioningFloor.value ?? floorIndex.value);
const instance = getCurrentInstance();
const tabBoxes = ref<{left:number;width:number}[]>([]);
const scrollLeft = ref(0); const scrollWidth = ref(0);
function centerCurrent() {
  const box=tabBoxes.value[floorIndex.value];
  if(box) scrollLeft.value=Math.max(0,box.left-(scrollWidth.value-box.width)/2);
}
function measureTabs() {
  if (!instance?.proxy || disposed || floors.value.length <= 1) return;
  uni.createSelectorQuery().in(instance.proxy).select('.floor-scroll').boundingClientRect().select('.floor-track').boundingClientRect().selectAll('.floor-tab').boundingClientRect().exec((result: any[]) => {
    if(disposed || !result[0] || !result[1] || !Array.isArray(result[2])) return;
    scrollWidth.value=result[0].width;
    tabBoxes.value=result[2].map((r:{left:number;width:number})=>({left:r.left-result[1].left,width:r.width}));
    centerCurrent();
  });
}
const indicatorStyle = computed(() => {
  const value=Math.max(0,Math.min(tabBoxes.value.length-1,highlightedFloor.value));
  const a=tabBoxes.value[Math.floor(value)],b=tabBoxes.value[Math.ceil(value)]??a;
  if(!a)return {visibility:'hidden' as const};
  const fraction=value-Math.floor(value);
  return {width:`${a.width+(b.width-a.width)*fraction}px`,transform:`translateX(${a.left+(b.left-a.left)*fraction}px)`};
});
watch(floors,async()=>{await nextTick();measureTabs();});
watch(floorIndex,centerCurrent);
let disposed = false;
const tracker = createMiniProgramVisitTracker();
function trackVisit() {
  const selected = layout.value;
  const entrance = selected?.entrances.find(e => e.type === params.entrance) ?? selected?.entrances[0];
  if (selected && entrance) tracker.navigate({
    gameMapId: selected.gameMapId, layoutId: selected.id, entranceId: entrance.id,
  }, foreground.value, true);
}

async function load() {
  loading.value = true; error.value = "";
  try {
    const data = await content.load();
    if (disposed) return;
    const selected = data.layouts.find(l => l.id === Number(params.layoutId) && l.gameMapId === params.gameMapId);
    if (!selected) throw new Error("地图不存在或已下架，请返回目录刷新");
    const allowed = selected.entrances.filter(e => enabledEntranceTypes(data.gameMaps.find(m => m.id === selected.gameMapId), selected.mode).includes(e.type));
    if (!allowed.length && !selected.baseOnly) throw new Error("此地图暂无可用入口");
    params.entrance = allowed.find(e => e.type === params.entrance)?.type ?? allowed[0]?.type;
    selectedRoute.value = undefined;
    layout.value = selected;
    trackVisit();
    uni.setNavigationBarTitle({ title: selected.displayName });
    floor.value = DEFAULT_FLOOR;
  } catch (cause) { if (!disposed) error.value = cause instanceof Error ? cause.message : "加载失败"; }
  finally { if (!disposed) loading.value = false; }
}
async function toggleFocus() { focused.value = !focused.value; await nextTick(); viewer.value?.measure(); }
function switchFloor(step: number) {
  const next = adjacentFloor(floors.value, floor.value, step);
  if (next) floor.value = next;
  transitioningFloor.value = null;
}
function selectFloor(item: FloorType) { viewer.value?.requestFloor(floors.value.indexOf(item) - floorIndex.value); }
function floorTransition(step: number) { transitioningFloor.value = step ? floorIndex.value + step : null; }
function previewFloors() {
  if (layout.value) void imagePreview.value?.open();
}
function back() { uni.navigateBack({ fail: () => uni.reLaunch({ url: "/pages/maps/index" }) }); }
onLoad(query => {
  params = query ?? {};
  updateWindowSize(uni.getWindowInfo());
  void load();
});
onResize(event => {
  updateWindowSize(event.size?.windowWidth && event.size.windowHeight ? event.size : uni.getWindowInfo());
  viewer.value?.measure();
  void nextTick(measureTabs);
});
onShow(() => { foreground.value = true; trackVisit(); });
onHide(() => { foreground.value = false; });
onBeforeUnmount(() => { disposed = true; });
</script>

<template>
  <view class="strategy" :style="windowHeight ? { height: `${windowHeight}px` } : undefined">
    <view v-if="loading" class="status">正在加载地图…</view>
    <view v-else-if="error" class="status"><text>{{ error }}</text><button @tap="load">重试</button><button @tap="back">返回目录</button></view>
    <template v-else-if="layout && source">
      <view v-if="!focused && floors.length > 1" class="header">
        <scroll-view class="floor-scroll" scroll-x :scroll-left="scrollLeft" :show-scrollbar="false"><view class="floor-track"><view class="floor-indicator" :style="indicatorStyle" aria-hidden="true"/><button v-for="(item,index) in floors" :key="item" class="floor-tab" :class="{active:highlightedFloor===index}" :data-floor="item" :aria-pressed="floor===item" hover-class="floor-pressed" @tap="selectFloor(item)"><view class="floor-face">{{floorLabel(layout,item)}}</view></button></view></scroll-view>
      </view>
      <picker v-if="!focused && routeOptions.length" class="route-picker" mode="selector"
        :range="routeItems" range-key="name" :value="Math.max(0, routeIndex)" @change="selectRoute">
        <view class="route-choice">{{ routeItems[routeIndex]?.name ?? '此视图无所选路线' }} ▾</view>
      </picker>
      <view class="map-panel"><MapViewport ref="viewer" :source="source" :route-id="source.hasRoute ? selectedRoute : null" :sources="floorSources" :floor-index="floorIndex" :focused="focused" :align-top="floor === DEFAULT_FLOOR && !focused" @toggle-focus="toggleFocus" @switch-floor="switchFloor" @floor-transition="floorTransition" @preview="previewFloors" @ready="mapReady = $event" @interaction="mapInteracting = $event" @activity="imagePreview?.activity()" /></view>
      <FloorPreview ref="imagePreview" :sources="floorSources" :current="floorIndex" :ready="mapReady" :interacting="mapInteracting" :foreground="foreground" />
    </template>
  </view>
</template>

<style scoped>
.strategy { --detail-muted: #b1a58f; display: flex; flex-direction: column; height: 100vh; padding-bottom: env(safe-area-inset-bottom); overflow: hidden; position: relative; }
.header { flex: none; padding: 0 8px; background: rgba(17,24,30,.72); }
/* Match the Web pill dimensions while keeping a 44px native tap target. */
.floor-scroll { width:100%; max-width:320px; margin:0 auto; white-space:nowrap; }
.floor-track { position:relative; display:inline-flex; min-width:100%; gap:2px; }
.floor-indicator { position: absolute; left: 0; top: 8.36px; height: 27.28px; border-radius: 999px; background: var(--gold); box-shadow: inset 0 1px 0 #ead5aa; transition: transform 240ms cubic-bezier(.22,.8,.24,1); pointer-events: none; }
.floor-tab { position: relative; display: flex; align-items: center; justify-content: center; flex: 1 0 auto; min-width: 44px; height: 44px; min-height: 44px; padding: 0; margin: 0; border: 0; border-radius: 0; background: transparent; font-family: inherit; font-size: 14.4px; line-height: 1.2; font-weight: 500; }
.floor-face { width: 100%; padding: 5px 10px; border-radius: 999px; color: var(--detail-muted); background: transparent; text-align: center; white-space: nowrap; transition: color 180ms ease; }
.floor-tab.active .floor-face { color: #171710; }
.floor-pressed .floor-face { color: #f0d8ab; }
.map-panel { flex: 1; min-height: 0; }
.route-picker { align-self: center; max-width: 100%; }
.route-choice { padding: 5px 12px; color: var(--gold); font-size: 14px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
</style>
