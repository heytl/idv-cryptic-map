<script setup lang="ts">
import { useRouter } from "vue-router";
import { computed } from "vue";
import { MODE_LABELS } from "@idv-map/shared/dynamic";
import { gameMaps, mapsV2 } from "../data/maps-v2";
import { openLayout } from "../layoutNavigation";
import { prefetchLayout } from "../prefetchLayout";
import type { PublicLayout } from "@idv-map/shared/dynamic";

const router = useRouter();
const mapNames = computed(() => new Map(gameMaps.map(map => [map.id, map.name])));
const layouts = computed(() => mapsV2.filter(layout => layout.baseOnly));

function warmHover(layout: PublicLayout) {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    prefetchLayout(layout);
  }
}
</script>

<template>
  <section v-if="layouts.length">
    <h3>布局底图</h3>
    <div class="entry-grid">
      <button v-for="layout in layouts" :key="layout.id" type="button" class="map-card-item"
        @pointerdown="prefetchLayout(layout)" @mouseenter="warmHover(layout)" @click="openLayout(router, layout)">
        <div class="img-wrapper"><img :src="layout.floorImages.full?.url" alt="" loading="lazy" /></div>
        <div class="map-card-info">
          <div class="map-card-name">{{ layout.displayName }}</div>
          <div class="map-card-dir">{{ mapNames.get(layout.gameMapId) }} · {{ MODE_LABELS[layout.mode] }}</div>
        </div>
      </button>
    </div>
  </section>
</template>
