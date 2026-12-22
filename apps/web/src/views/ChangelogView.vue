<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { CHANGELOG_TAG_LABELS } from "@idv-map/shared";
import HandbookIcon from "../components/HandbookIcon.vue";
import ChangelogContent from "../components/ChangelogContent.vue";
import { ENABLE_FEEDBACK } from "../capabilities";
import { fallbackChangelogEntries } from "../data/changelog-snapshot";
import { formatChangelogDate, useChangelog } from "../composables/useChangelog";
import { openFeedbackModal } from "../composables/useFeedbackModal";

const {
  entries,
  loading,
  loaded,
  error,
  ensureChangelog,
  markChangelogSeen,
} = useChangelog();

const batchSize = 10;
const visibleCount = ref(batchSize);
// 空的动态日志库沿用站内历史，避免将归档编号写入动态日志已读水位。
const displayEntries = computed(() =>
  ENABLE_FEEDBACK && loaded.value && !error.value && entries.value.length === 0
    ? fallbackChangelogEntries
    : entries.value,
);
const visibleEntries = computed(() =>
  displayEntries.value.slice(0, visibleCount.value),
);
const remainingCount = computed(() =>
  Math.max(0, displayEntries.value.length - visibleCount.value),
);

function retry() {
  void ensureChangelog(true).then((ok) => {
    if (ok) markChangelogSeen();
  });
}

function openChangelogFeedback() {
  if (!ENABLE_FEEDBACK) return;
  openFeedbackModal({
    defaultCategory: "suggestion",
    context: {
      pageType: "changelog",
      pageUrl: "/changelog",
    },
  });
}

onMounted(() => {
  void ensureChangelog().then((ok) => {
    if (ok) markChangelogSeen();
  });
});

watch(loaded, (isLoaded) => {
  if (isLoaded) markChangelogSeen();
});
</script>

<template>
  <main class="changelog-page view-panel active">
    <nav class="log-navigation" aria-label="页面导航">
      <div class="log-nav-left">
        <RouterLink to="/" class="back-link"
          ><HandbookIcon name="arrow-left" />地图目录</RouterLink
        >
        <span class="nav-sep" aria-hidden="true">·</span>
        <RouterLink to="/about" class="back-link-secondary">关于手册</RouterLink>
      </div>
      <button
        v-if="ENABLE_FEEDBACK"
        type="button"
        class="log-feedback-btn"
        @click="openChangelogFeedback"
      >
        <HandbookIcon name="message" />
        <span>意见反馈</span>
      </button>
    </nav>
    <h1>更新日志</h1>

    <div v-if="loading && !entries.length" class="log-state" role="status">
      正在加载更新日志…
    </div>
    <div v-else-if="error && !entries.length" class="log-state log-error" role="alert">
      <p>{{ error }}</p>
      <button type="button" class="load-more" @click="retry">重新加载</button>
    </div>
    <div v-else-if="displayEntries.length" class="updates-list">
      <details
        v-for="(entry, index) in visibleEntries"
        :key="entry.id"
        class="update-entry"
        :open="index === 0"
      >
        <summary>
          <span class="timeline-dot" :class="{ latest: index === 0 }"></span>
          <span class="update-summary">
            <span class="update-meta"
              ><strong>{{ entry.version }}</strong
              ><span class="version-status" :class="`tag-${entry.tag}`">{{
                CHANGELOG_TAG_LABELS[entry.tag]
              }}</span
              ><time :datetime="entry.publishedAt">{{
                formatChangelogDate(entry.publishedAt)
              }}</time></span
            >
            <h2>{{ entry.title }}</h2>
          </span>
          <HandbookIcon name="chevron" class="update-chevron" />
        </summary>
        <p v-if="entry.summary" class="entry-summary">{{ entry.summary }}</p>
        <ChangelogContent :blocks="entry.blocks" />
      </details>
    </div>
    <p v-else class="empty-log">暂无更新记录。</p>
    <button
      v-if="remainingCount"
      type="button"
      class="load-more"
      @click="visibleCount += batchSize"
    >
      加载更多（剩余 {{ remainingCount }} 条）
    </button>
  </main>
</template>

<style scoped>
.changelog-page {
  --log-border: #36352e;
  --log-muted: #afa99b;
  width: 100%;
  max-width: 840px;
  margin: 0 auto;
  padding-bottom: 36px;
  font-family: "Noto Serif SC", "Songti SC", "PingFang SC", "Microsoft YaHei", serif;
}
.log-navigation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 24px;
}
.log-nav-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.nav-sep {
  color: var(--log-muted);
}
.back-link,
.back-link-secondary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  color: var(--gold);
  font-size: 14px;
  text-decoration: none;
}
.back-link-secondary {
  color: var(--log-muted);
}
.back-link:hover,
.back-link-secondary:hover {
  color: var(--gold-hover);
}
.log-feedback-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--gold-dark);
  border-radius: 999px;
  background: rgba(195, 161, 104, 0.1);
  color: var(--gold);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: border-color 160ms, background-color 160ms, color 160ms;
}
.log-feedback-btn:hover {
  border-color: var(--gold);
  background: rgba(195, 161, 104, 0.18);
  color: var(--gold-hover);
}
.log-feedback-btn svg {
  width: 15px;
  height: 15px;
}
h1 {
  font-size: 30px;
  font-weight: 600;
  color: var(--text-light);
}
.log-state {
  margin-top: 28px;
  padding: 24px;
  border: 1px solid var(--log-border);
  border-radius: 4px;
  color: var(--log-muted);
  text-align: center;
}
.log-error p {
  margin: 0 0 12px;
  color: #e9b4af;
}
.updates-list {
  margin-top: 32px;
  padding-top: 24px;
  border-top: 1px solid var(--log-border);
}
.update-entry {
  position: relative;
  margin-left: 5px;
  padding: 0 0 24px 26px;
  border-left: 1px solid var(--log-border);
}
.update-entry:last-child {
  padding-bottom: 0;
}
.update-entry summary {
  display: flex;
  align-items: center;
  gap: 20px;
  min-height: 60px;
  padding: 4px 0 8px;
  list-style: none;
  cursor: pointer;
}
.update-entry summary::-webkit-details-marker {
  display: none;
}
.update-entry summary:hover h2 {
  color: var(--gold-hover);
}
.timeline-dot {
  position: absolute;
  left: -4px;
  top: 14px;
  width: 7px;
  height: 7px;
  background: #938370;
  border-radius: 50%;
}
.timeline-dot.latest {
  background: var(--gold);
  box-shadow: 0 0 0 4px #c3a16816;
}
.update-summary {
  flex: 1;
  min-width: 0;
}
.update-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.update-meta strong {
  color: var(--gold);
  font-size: 16px;
  font-weight: 500;
}
.version-status {
  padding: 0 6px;
  border: 1px solid var(--gold-dark);
  border-radius: 2px;
  color: var(--text-light);
  font-size: 11px;
  line-height: 1.5;
}
.version-status.tag-map {
  border-color: #5c8a72;
  color: #cbe7d7;
}
.version-status.tag-fix {
  border-color: #6b88a8;
  color: #d2e2f4;
}
.version-status.tag-notice {
  border-color: #a45448;
  color: #f3cbc4;
}
.update-meta time {
  margin-left: auto;
  color: var(--log-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.update-summary h2 {
  margin-top: 10px;
  font-size: 18px;
  line-height: 1.6;
  font-weight: 500;
  transition: color 160ms;
}
.entry-summary {
  margin: 4px 0 12px;
  padding: 8px 12px;
  border-left: 2px solid var(--gold-dark);
  background: rgba(195, 161, 104, 0.06);
  color: #dfd5c4;
  font-size: 13.5px;
  line-height: 1.7;
}
.update-chevron {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--log-muted);
  transition: transform 160ms;
}
.update-entry[open] .update-chevron {
  transform: rotate(180deg);
}
.load-more {
  display: block;
  min-height: 44px;
  margin: 30px auto 0;
  padding: 10px 22px;
  border: 1px solid var(--gold-dark);
  border-radius: 3px;
  background: var(--bg-mid);
  color: var(--gold);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.load-more:hover {
  color: var(--gold-hover);
  border-color: var(--gold);
}
.empty-log {
  margin-top: 24px;
  color: var(--log-muted);
}
@media (max-width: 680px) {
  .log-navigation {
    margin-bottom: 18px;
  }
  h1 {
    font-size: 24px;
  }
  .updates-list {
    margin-top: 24px;
  }
  .update-entry {
    padding-left: 20px;
  }
  .update-entry summary {
    gap: 10px;
  }
  .update-meta {
    gap: 8px;
  }
  .update-meta strong {
    font-size: 14px;
  }
  .update-meta time {
    width: 100%;
    margin-left: 0;
  }
  .update-summary h2 {
    font-size: 17px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .update-summary h2,
  .update-chevron {
    transition: none;
  }
}
</style>
