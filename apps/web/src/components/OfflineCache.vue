<script setup lang="ts">
// 页脚「离线缓存」入口：一键预热当前地图图片，断网也能查图；清除前需要二次确认避免误操作
import { useOfflineCache } from "../composables/useOfflineCache";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";

const route = useRoute();
const gameMapId = computed(() => String(route.params.gameMapId || ""));
const { phase, done, total, error, failedAction, warm, clear } =
  useOfflineCache(gameMapId);

const confirmingClear = ref(false);
const clearBtnEl = ref<HTMLButtonElement | null>(null);
const confirmClearBtnEl = ref<HTMLButtonElement | null>(null);
const cancelClearBtnEl = ref<HTMLButtonElement | null>(null);
let resetConfirmTimer: ReturnType<typeof setTimeout> | null = null;

function stopConfirmTimer() {
  if (resetConfirmTimer !== null) {
    clearTimeout(resetConfirmTimer);
    resetConfirmTimer = null;
  }
}

function cancelClear(restoreFocus = false) {
  stopConfirmTimer();
  confirmingClear.value = false;
  if (restoreFocus) {
    void nextTick(() => clearBtnEl.value?.focus());
  }
}

function requestClear() {
  confirmingClear.value = true;
  stopConfirmTimer();
  resetConfirmTimer = setTimeout(() => {
    const focusedInsideConfirm =
      typeof document !== "undefined" &&
      (document.activeElement === confirmClearBtnEl.value ||
        document.activeElement === cancelClearBtnEl.value);
    confirmingClear.value = false;
    resetConfirmTimer = null;
    if (focusedInsideConfirm) {
      void nextTick(() => clearBtnEl.value?.focus());
    }
  }, 5000);
  void nextTick(() => confirmClearBtnEl.value?.focus());
}

async function confirmClear() {
  cancelClear(false);
  await clear();
}

async function startWarm() {
  cancelClear(false);
  await warm();
}

async function retryOrWarm() {
  cancelClear(false);
  if (phase.value === "error" && failedAction.value === "clear") {
    await clear();
  } else {
    await warm();
  }
}

watch(gameMapId, () => cancelClear(false));
onBeforeUnmount(stopConfirmTimer);
</script>

<template>
  <span class="offline-cache">
    <span v-if="phase === 'running'" class="offline-running"
      >缓存中 {{ done }}/{{ total }}…</span
    >
    <span v-else-if="phase === 'clearing'" class="offline-running"
      >正在清除缓存…</span
    >
    <template v-else-if="phase === 'done'">
      <template v-if="confirmingClear">
        <button
          ref="confirmClearBtnEl"
          type="button"
          class="offline-clear-btn offline-clear-confirm"
          @click="confirmClear"
        >
          确认清除缓存
        </button>
        <span class="footer-divider">·</span>
        <button
          ref="cancelClearBtnEl"
          type="button"
          class="offline-clear-btn"
          @click="cancelClear(true)"
        >
          取消
        </button>
      </template>
      <template v-else>
        <button
          type="button"
          class="offline-btn"
          title="重新校验并增量补全当前地图图片"
          @click="startWarm"
        >
          ✓ 已可离线使用 · 复查
        </button>
        <span class="footer-divider">·</span>
        <button
          ref="clearBtnEl"
          type="button"
          class="offline-clear-btn"
          title="清除已存到本机的当前地图离线缓存，释放磁盘空间"
          @click="requestClear"
        >
          清除缓存
        </button>
      </template>
    </template>
    <button
      v-else
      type="button"
      class="offline-btn"
      :title="error || '把当前地图图片存到本机，断网也能查图'"
      @click="retryOrWarm"
    >
      <template v-if="phase === 'error'">{{
        failedAction === "clear" ? "清除缓存未完成 · 重试" : "离线缓存未完成 · 重试"
      }}</template>
      <template v-else>下载地图离线包</template>
    </button>
    <span v-if="phase === 'error' && error" class="offline-error-hint"
      >（{{ error }}）</span
    >
  </span>
</template>

<style scoped>
.offline-cache {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.offline-btn,
.offline-clear-btn {
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  cursor: pointer;
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.offline-btn:hover,
.offline-clear-btn:hover {
  opacity: 0.8;
}
.offline-running {
  font-variant-numeric: tabular-nums;
}
.footer-divider {
  opacity: 0.5;
}
.offline-clear-confirm {
  color: #e09a8b;
  font-weight: 600;
}
.offline-error-hint {
  color: #e09a8b;
}
</style>
