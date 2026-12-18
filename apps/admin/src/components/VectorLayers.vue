<script setup lang="ts">
import type { VectorViewRef } from "@idv-map/shared/dynamic";
import { mediaUrl } from "../layoutMedia";

withDefaults(defineProps<{ view: VectorViewRef; routeKey?: string; showRoute?: boolean; lazy?: boolean }>(), { showRoute: true });
</script>

<template>
  <div class="vector-layers" :style="{ '--map-ratio': view.logicalWidth / view.logicalHeight }">
    <img :src="mediaUrl(view.svgKey)" :loading="lazy ? 'lazy' : 'eager'" alt="" />
    <img v-if="routeKey || view.routeSvgKey" v-show="showRoute" :src="mediaUrl((routeKey || view.routeSvgKey)!)"
      :loading="lazy ? 'lazy' : 'eager'" alt="" />
  </div>
</template>
