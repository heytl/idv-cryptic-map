<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import type { RouteChoice } from "@idv-map/shared/dynamic";
import { useRouteMenu } from "../composables/useRouteMenu";

const props = defineProps<{ choices: readonly RouteChoice[]; visible: boolean; selected?: string; floorIndex: number }>();
const emit = defineEmits<{ select: [id: string | null]; openMenu: [] }>();
const trigger = ref<HTMLButtonElement | null>(null);
const host = ref<HTMLElement | null>(null);
const menuId = useId();
const { open, multiple, toggle, select } = useRouteMenu(props, id => emit("select", id),
  node => !!host.value?.contains(node as Node), () => trigger.value?.focus());
const label = computed(() => multiple.value ? "切换路线" : props.visible ? "隐藏路线" : "显示路线");

watch(open, visible => {
  if (visible) {
    emit("openMenu");
    host.value?.querySelector<HTMLElement>('.route-menu-item[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
}, { flush: "post" });
</script>

<template>
  <div v-if="choices.length" ref="host" class="route-switcher" @click.stop>
    <button ref="trigger" type="button" class="tool-btn route-btn" :class="{ active: visible }"
      :title="label" :aria-label="label" :aria-pressed="multiple ? undefined : visible"
      :aria-expanded="multiple ? open : undefined" :aria-controls="multiple && open ? menuId : undefined"
      @click="toggle">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 21h5a3.5 3.5 0 0 0 0-7H7a3.5 3.5 0 0 1 0-7h14m-4-4 4 4-4 4" />
        <path v-if="!visible" d="M3 3l18 18" />
      </svg>
    </button>
    <div v-if="open" :id="menuId" class="route-menu" role="group" aria-label="选择路线" @wheel.stop @touchstart.stop @mousedown.stop>
      <button v-for="choice in choices" :key="choice.routeId" type="button" class="route-menu-item"
        :aria-pressed="visible && selected === choice.routeId" :data-route-id="choice.routeId" @click="select(choice.routeId)">
        <span>{{ choice.name }}</span>
        <span v-if="visible && selected === choice.routeId" aria-hidden="true">✓</span>
      </button>
      <button type="button" class="route-menu-item route-menu-hide" :aria-pressed="!visible" @click="select(null)">
        <span>隐藏路线</span><span v-if="!visible" aria-hidden="true">✓</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.route-switcher { position: relative; }
.route-menu {
  position: absolute; right: calc(100% + 6px); top: 0;
  inline-size: max-content; min-inline-size: 104px; max-inline-size: min(44vw, 172px);
  max-block-size: min(15rem, max(84px, calc(var(--strategy-viewport-height, 100dvh) - 9rem)));
  padding: 4px; overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y;
  background: var(--detail-ink); border: 1px solid var(--detail-brass); border-radius: 9px;
  box-shadow: 0 5px 18px #0007;
}
.route-menu-item {
  display: flex; gap: 8px; align-items: center; justify-content: space-between;
  inline-size: 100%; min-block-size: 36px; padding: 5px 8px; text-align: start;
  font: inherit; font-size: .82rem; line-height: 1.35; color: var(--detail-muted); overflow-wrap: anywhere;
  border: 0; border-radius: 5px; background: transparent; cursor: pointer;
}
.route-menu-item[aria-pressed="true"] { background: #3d3528; color: #f0d8ab; }
.route-menu-item:focus-visible { outline: 1px solid var(--detail-brass); outline-offset: -1px; }
@media (hover: hover) { .route-menu-item:hover { color: #f0d8ab; background: #3d3528; } }
.route-menu-hide { margin-block-start: 3px; border-block-start: 1px solid var(--detail-line); border-radius: 0 0 5px 5px; }
</style>
