<script setup lang="ts">
import type { PublicEntranceV2, PublicLayout } from "@idv-map/shared/dynamic";
import { useRouter } from "vue-router";
import { entranceFilterLabelV2 } from "../data/maps-v2";
import { openLayout } from "../layoutNavigation";
import { prefetchLayout } from "../prefetchLayout";

const props = defineProps<{ map: PublicLayout; entrance: PublicEntranceV2 }>();
const router = useRouter();

function warm() {
  prefetchLayout(props.map);
}

function warmHover() {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    prefetchLayout(props.map);
  }
}

function open() {
  openLayout(router, props.map, props.entrance.type);
}
</script>

<template>
  <button
    type="button"
    class="map-card-item"
    :data-filter="entrance.filterValue"
    @pointerdown="warm"
    @mouseenter="warmHover"
    @click="open"
  >
    <div class="img-wrapper" :class="{ 'is-svg': entrance.vector?.svgUrl }">
      <img
        :src="entrance.vector?.svgUrl ?? entrance.thumbUrl"
        :alt="`${map.displayName} · ${entrance.typeLabel}`"
        loading="lazy"
      />
    </div>
    <div class="map-card-info">
      <div class="map-card-name">{{ map.displayName }}</div>
      <div class="map-card-dir">
        {{ entrance.typeLabel }}<template v-if="entranceFilterLabelV2(entrance)"> · {{ entranceFilterLabelV2(entrance) }}</template>
      </div>
    </div>
  </button>
</template>
