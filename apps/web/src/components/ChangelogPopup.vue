<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { CHANGELOG_TAG_LABELS } from "@idv-map/shared";
import ChangelogContent from "./ChangelogContent.vue";
import {
  formatChangelogDate,
  useChangelog,
} from "../composables/useChangelog";
import { POPUP_MARK_SEEN_DELAY_MS } from "../composables/changelogPopupPolicy";

const router = useRouter();
const {
  popupOpen,
  popupEntries,
  popupRemainingCount,
  popupTargetSeenId,
  markChangelogSeen,
  closeChangelogPopup,
} = useChangelog();

const dialogEl = ref<HTMLDialogElement | null>(null);
let seenTimer: ReturnType<typeof setTimeout> | null = null;

function clearSeenTimer() {
  if (seenTimer !== null) {
    clearTimeout(seenTimer);
    seenTimer = null;
  }
}

function commitSeen() {
  clearSeenTimer();
  if (popupTargetSeenId.value > 0) {
    markChangelogSeen(popupTargetSeenId.value);
  }
}

function onPageHide() {
  if (popupOpen.value) commitSeen();
}

function dismiss() {
  commitSeen();
  if (dialogEl.value?.open) {
    dialogEl.value.close();
  }
  closeChangelogPopup(true);
}

function viewAll() {
  dismiss();
  void router.push("/changelog");
}

function onDialogClose() {
  commitSeen();
  closeChangelogPopup(true);
}

function onBackdropClick(event: MouseEvent) {
  const el = dialogEl.value;
  if (!el || event.target !== el) return;
  const box = el.getBoundingClientRect();
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  ) {
    dismiss();
  }
}

watch(
  [popupOpen, dialogEl],
  ([open, el]) => {
    if (open) {
      if (!el) return;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
        window.addEventListener("pagehide", onPageHide, { once: true });
      }
      if (!el.open) {
        try {
          el.showModal();
        } catch {
          // 某些测试或旧环境无 showModal 时回退 open 属性
          el.setAttribute("open", "");
        }
      }
      // 策略 2：弹窗打开并可见满 500ms 即刻落盘已读，避免刷新或直关标签后重复弹出
      if (seenTimer === null) {
        seenTimer = setTimeout(() => {
          commitSeen();
        }, POPUP_MARK_SEEN_DELAY_MS);
      }
    } else {
      clearSeenTimer();
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      if (el?.open) {
        el.close();
      }
    }
  },
  { flush: "post", immediate: true },
);

onBeforeUnmount(() => {
  clearSeenTimer();
  if (typeof window !== "undefined") {
    window.removeEventListener("pagehide", onPageHide);
  }
});
</script>

<template>
  <dialog
    ref="dialogEl"
    class="changelog-popup-dialog"
    aria-labelledby="changelog-popup-title"
    @close="onDialogClose"
    @cancel.prevent="dismiss"
    @click="onBackdropClick"
  >
    <div v-if="popupOpen && popupEntries.length" class="popup-shell">
      <header class="popup-header">
        <div>
          <span class="popup-eyebrow en-font">HANDBOOK UPDATE</span>
          <h2 id="changelog-popup-title">
            {{ popupEntries.length > 1 ? `最近 ${popupEntries.length} 条更新` : "手册更新公告" }}
          </h2>
        </div>
        <button
          type="button"
          class="popup-close"
          aria-label="关闭更新公告"
          @click="dismiss"
        >
          ×
        </button>
      </header>

      <div class="popup-body">
        <!-- 最新 1 条完整展开 -->
        <article v-if="popupEntries[0]" class="popup-featured">
          <div class="popup-meta">
            <strong class="popup-version">{{ popupEntries[0].version }}</strong>
            <span class="popup-tag" :class="`tag-${popupEntries[0].tag}`">
              {{ CHANGELOG_TAG_LABELS[popupEntries[0].tag] }}
            </span>
            <time :datetime="popupEntries[0].publishedAt">
              {{ formatChangelogDate(popupEntries[0].publishedAt) }}
            </time>
          </div>
          <h3 class="popup-entry-title">{{ popupEntries[0].title }}</h3>
          <p v-if="popupEntries[0].summary" class="popup-summary">
            {{ popupEntries[0].summary }}
          </p>
          <ChangelogContent :blocks="popupEntries[0].blocks" :heading-level="4" />
        </article>

        <!-- 其余最多 2 条折叠/紧凑排列 -->
        <div v-if="popupEntries.length > 1" class="popup-more-list">
          <details
            v-for="item in popupEntries.slice(1)"
            :key="item.id"
            class="popup-compact-item"
          >
            <summary class="popup-compact-summary">
              <div class="popup-compact-head">
                <strong class="popup-version">{{ item.version }}</strong>
                <span class="popup-tag" :class="`tag-${item.tag}`">
                  {{ CHANGELOG_TAG_LABELS[item.tag] }}
                </span>
                <time :datetime="item.publishedAt">
                  {{ formatChangelogDate(item.publishedAt) }}
                </time>
              </div>
              <span class="popup-compact-title">{{ item.title }}</span>
            </summary>
            <div class="popup-compact-body">
              <p v-if="item.summary" class="popup-summary">{{ item.summary }}</p>
              <ChangelogContent :blocks="item.blocks" :heading-level="4" />
            </div>
          </details>
        </div>

        <p v-if="popupRemainingCount > 0" class="popup-overflow-hint">
          还有 {{ popupRemainingCount }} 条更早更新未展示，点击下方「查看全部」浏览完整记录。
        </p>
      </div>

      <footer class="popup-footer">
        <button type="button" class="popup-btn-secondary" @click="viewAll">
          查看全部
        </button>
        <button type="button" class="popup-btn-primary" @click="dismiss">
          我知道了
        </button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.changelog-popup-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(520px, calc(100% - 32px));
  max-height: 82dvh;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--gold-dark);
  border-radius: 6px;
  background: #171a1d;
  color: var(--text-light);
  box-shadow: 0 22px 64px rgba(0, 0, 0, 0.72);
  font-family: "Noto Serif SC", "Songti SC", "PingFang SC", "Microsoft YaHei", serif;
}
.changelog-popup-dialog::backdrop {
  background: rgba(8, 10, 12, 0.74);
  backdrop-filter: blur(2px);
}
.popup-shell {
  display: flex;
  flex-direction: column;
  max-height: 82dvh;
}
.popup-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid #30312c;
  background: linear-gradient(180deg, rgba(195, 161, 104, 0.08), transparent);
}
.popup-eyebrow {
  display: block;
  font-size: 11px;
  letter-spacing: 1.8px;
  color: var(--gold);
  margin-bottom: 3px;
}
.popup-header h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #efe5d3;
  line-height: 1.35;
}
.popup-close {
  width: 36px;
  height: 36px;
  margin: -6px -8px 0 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #afa99b;
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
}
.popup-close:hover {
  color: var(--gold-hover);
  background: rgba(195, 161, 104, 0.1);
}
.popup-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.popup-featured {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.popup-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.popup-version {
  color: var(--gold);
  font-size: 15px;
  font-weight: 600;
}
.popup-tag {
  padding: 1px 7px;
  border: 1px solid var(--gold-dark);
  border-radius: 2px;
  font-size: 11px;
  line-height: 1.5;
  color: #e6dcc9;
  background: rgba(195, 161, 104, 0.1);
}
.popup-tag.tag-map {
  border-color: #5c8a72;
  color: #cbe7d7;
  background: rgba(92, 138, 114, 0.14);
}
.popup-tag.tag-fix {
  border-color: #6b88a8;
  color: #d2e2f4;
  background: rgba(107, 136, 168, 0.14);
}
.popup-tag.tag-notice {
  border-color: #a45448;
  color: #f3cbc4;
  background: rgba(164, 84, 72, 0.16);
}
.popup-meta time,
.popup-compact-head time {
  margin-left: auto;
  color: #9e9687;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.popup-entry-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  color: #f3ead9;
  line-height: 1.5;
}
.popup-summary {
  margin: 0;
  padding: 8px 12px;
  border-left: 2px solid var(--gold);
  background: rgba(195, 161, 104, 0.08);
  color: #e4d9c5;
  font-size: 13.5px;
  line-height: 1.65;
}
.popup-more-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed #35352f;
}
.popup-compact-item {
  border: 1px solid #2e302c;
  border-radius: 4px;
  background: #1d2125;
  padding: 10px 12px;
}
.popup-compact-summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.popup-compact-summary::-webkit-details-marker {
  display: none;
}
.popup-compact-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.popup-compact-title {
  color: #e9dfd0;
  font-size: 14px;
  font-weight: 500;
}
.popup-compact-body {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #2c2f2c;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.popup-overflow-hint {
  margin: 0;
  padding: 8px 10px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.03);
  color: #afa99b;
  font-size: 12.5px;
  line-height: 1.6;
}
.popup-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 20px 16px;
  border-top: 1px solid #30312c;
  background: #14171a;
}
.popup-btn-secondary,
.popup-btn-primary {
  min-height: 40px;
  padding: 8px 18px;
  border-radius: 4px;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  transition: background-color 160ms, border-color 160ms, color 160ms;
}
.popup-btn-secondary {
  border: 1px solid #444239;
  background: transparent;
  color: var(--text-light);
}
.popup-btn-secondary:hover {
  border-color: var(--gold-dark);
  color: var(--gold-hover);
}
.popup-btn-primary {
  border: 1px solid var(--gold);
  background: var(--gold);
  color: #16130e;
  font-weight: 600;
}
.popup-btn-primary:hover {
  background: var(--gold-hover);
  border-color: var(--gold-hover);
}
@media (max-width: 680px) {
  .changelog-popup-dialog {
    inset: auto 0 0;
    margin: 0;
    width: 100%;
    max-width: none;
    max-height: 80dvh;
    border-radius: 14px 14px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
  }
  .popup-shell {
    max-height: 80dvh;
  }
  .popup-footer {
    padding-bottom: max(16px, env(safe-area-inset-bottom));
  }
}
</style>
