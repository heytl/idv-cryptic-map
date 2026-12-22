<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  ENTRANCE_LABELS,
  MODE_LABELS,
  formatBeijingDateDot,
  formatUpdatedAt,
} from "@idv-map/shared/dynamic";
import OfflineCache from "./components/OfflineCache.vue";
import HandbookIcon from "./components/HandbookIcon.vue";
import {
  ENABLE_CHANGELOG_FETCH,
  ENABLE_CHANGELOG_POPUP,
  ENABLE_FEEDBACK,
} from "./capabilities";
import { useChangelog } from "./composables/useChangelog";
import { openFeedbackModal } from "./composables/useFeedbackModal";
import { gameMaps, mapsV2Loaded, mapsV2UpdatedAt } from "./data/maps-v2";
import { projectInfo } from "./data/project-info";
import { preferredCatalog } from "./catalogPreferences";
import { currentLayout, returnToCatalog } from "./layoutNavigation";
import { strategyView } from "./routes";

const route = useRoute();
const router = useRouter();
const isAppendix = computed(() =>
  ["about", "changelog"].includes(String(route.name)),
);
const StrategyView = defineAsyncComponent(strategyView);
const ChangelogPopup =
  !import.meta.env.VITE_MINITOOL && ENABLE_CHANGELOG_POPUP
    ? defineAsyncComponent(() => import("./components/ChangelogPopup.vue"))
    : null;
const FeedbackDialog =
  !import.meta.env.VITE_MINITOOL &&
  !import.meta.env.VITE_STATIC_BUILD &&
  !import.meta.env.VITE_MAP_API_BASE_URL
    ? defineAsyncComponent(() => import("./components/FeedbackDialog.vue"))
    : null;

const layout = computed(() => currentLayout(router));
const internalDetail = computed(() => route.name === "home" && !!layout.value);
const showProjectEntry = computed(() => route.name === "home" && !internalDetail.value);
const mapsUpdatedAt = computed(() =>
  mapsV2UpdatedAt.value
    ? formatBeijingDateDot(mapsV2UpdatedAt.value) || "时间未知"
    : "",
);
const activeGameMapId = computed(() => layout.value?.gameMapId ??
  (showProjectEntry.value ? preferredCatalog(gameMaps)?.gameMapId : undefined));

const {
  loaded: changelogLoaded,
  hasUnread: hasUnreadChangelog,
  ensureChangelog,
  maybeOpenChangelogPopup,
  refreshChangelogIfStale,
} = useChangelog();

const goHome = () => {
  returnToCatalog(router, layout.value);
};

function openCatalogFeedback() {
  if (!ENABLE_FEEDBACK) return;
  const selection = preferredCatalog(gameMaps);
  const selectedMap = selection ? gameMaps.find((m) => m.id === selection.gameMapId) : undefined;
  openFeedbackModal({
    defaultCategory: "suggestion",
    context: {
      pageType: "catalog",
      gameMapId: selection?.gameMapId,
      gameMapName: selectedMap?.name,
      mode: selection?.mode,
      modeLabel: selection?.mode ? MODE_LABELS[selection.mode] ?? selection.mode : undefined,
      entranceType: selection?.entrance,
      entranceLabel: selection?.entrance
        ? ENTRANCE_LABELS[selection.entrance] ?? selection.entrance
        : undefined,
      filter: selection?.filter,
      pageUrl: typeof window !== "undefined" ? window.location.pathname : "/",
    },
  });
}

function onVisibilityChange() {
  if (document.visibilityState === "visible" && showProjectEntry.value) {
    void refreshChangelogIfStale(true);
  }
}

onMounted(() => {
  if (ENABLE_CHANGELOG_FETCH) {
    void ensureChangelog();
  }
  if (ENABLE_CHANGELOG_POPUP && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
});

onUnmounted(() => {
  if (ENABLE_CHANGELOG_POPUP && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
});

watch(
  [showProjectEntry, mapsV2Loaded, changelogLoaded],
  ([onHome, mapsReady, logReady]) => {
    if (ENABLE_CHANGELOG_POPUP && onHome && mapsReady && logReady) {
      maybeOpenChangelogPopup(true);
    }
  },
  { flush: "post" },
);

// 页面级布局状态：详情页占满高度，目录页使用紧凑页头。
watchEffect(() => {
  document.body.classList.toggle(
    "strategy-view-active",
    internalDetail.value || route.name === "strategy-short",
  );
  document.body.classList.toggle(
    "catalog-v2-view-active",
    showProjectEntry.value,
  );
  document.body.classList.toggle("about-view-active", isAppendix.value);
});
</script>

<template>
  <!-- 提灯光晕背景 -->
  <div class="glow-bg"></div>

  <div class="app-container">
    <!-- 头部栏 -->
    <header class="app-header">
      <div class="header-decoration left-deco"></div>
      <h1 class="app-title" @click="goHome">
        <span class="en-font">CRYPTIC HANDBOOK</span>
        <span>{{ projectInfo.name }}</span>
      </h1>
      <div class="header-decoration right-deco"></div>
      <nav
        v-if="showProjectEntry"
        class="header-quick-nav"
        aria-label="站点快捷入口"
      >
        <RouterLink to="/changelog" class="header-nav-pill">
          <span>更新日志</span>
          <span
            v-if="hasUnreadChangelog"
            class="unread-dot"
            aria-label="有未读更新"
          ></span>
        </RouterLink>
        <button
          v-if="ENABLE_FEEDBACK"
          type="button"
          class="header-nav-pill header-nav-feedback"
          @click="openCatalogFeedback"
        >
          <HandbookIcon name="message" class="header-nav-icon" />
          <span>意见反馈</span>
        </button>
      </nav>
    </header>

    <StrategyView v-if="internalDetail" />
    <router-view v-else />

    <!-- 页脚 -->
    <footer v-if="!isAppendix" class="app-footer">
      <div class="footer-copyright">
        <span>© 2026 OUU 第五人格</span>
        <span class="footer-copyright-title">
          <span aria-hidden="true">·</span>
          <span>{{ projectInfo.name }}</span>
        </span>
        <span v-if="showProjectEntry" class="footer-about-entry">
          <span aria-hidden="true">·</span>
          <RouterLink to="/about" class="footer-link">关于手册</RouterLink>
          <span aria-hidden="true">·</span>
          <RouterLink to="/changelog" class="footer-link footer-changelog-link">
            <span>更新日志</span>
            <span
              v-if="hasUnreadChangelog"
              class="unread-dot"
              aria-label="有未读更新"
            ></span>
          </RouterLink>
          <template v-if="ENABLE_FEEDBACK">
            <span aria-hidden="true">·</span>
            <button
              type="button"
              class="footer-link footer-action-btn"
              @click="openCatalogFeedback"
            >
              问题反馈
            </button>
          </template>
        </span>
      </div>
      <div class="footer-meta">
        <span class="footer-source"
          >素材来源<a
            :href="projectInfo.authorUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="footer-link"
            >凉哈皮</a
          ></span
        >
        <span v-if="mapsUpdatedAt" class="footer-divider" aria-hidden="true"
          >·</span
        >
        <span
          v-if="mapsUpdatedAt"
          class="update-time"
          :title="`北京时间 ${formatUpdatedAt(mapsV2UpdatedAt)}`"
          >数据更新
          <time :datetime="mapsV2UpdatedAt">{{ mapsUpdatedAt }}</time></span
        >
        <span
          v-if="activeGameMapId"
          class="footer-divider"
          aria-hidden="true"
          >·</span
        >
        <OfflineCache v-if="activeGameMapId" :game-map-id="activeGameMapId" />
      </div>
    </footer>
  </div>

  <component :is="ChangelogPopup" v-if="ChangelogPopup" />
  <component :is="FeedbackDialog" v-if="FeedbackDialog" />
</template>

<style scoped>
.header-quick-nav {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.header-nav-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 11px;
  border: 1px solid rgba(195, 161, 104, 0.34);
  border-radius: 999px;
  background: rgba(20, 22, 26, 0.78);
  color: var(--gold);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.2;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 160ms, background-color 160ms, color 160ms;
}
.header-nav-pill:hover {
  border-color: var(--gold);
  background: rgba(195, 161, 104, 0.14);
  color: var(--gold-hover);
}
.header-nav-feedback {
  border-color: rgba(195, 161, 104, 0.52);
  background: rgba(195, 161, 104, 0.12);
}
.header-nav-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.footer-changelog-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.footer-action-btn {
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.unread-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gold-hover);
  box-shadow: 0 0 6px rgba(229, 195, 140, 0.75);
}
@media (max-width: 768px) {
  .app-header .app-title {
    font-size: 1rem;
  }
  .app-header .app-title .en-font {
    font-size: 0.5rem;
    letter-spacing: 1px;
  }
  .header-quick-nav {
    position: static;
    transform: none;
    justify-content: center;
    margin-top: 6px;
    gap: 8px;
  }
  .header-nav-pill {
    min-height: 30px;
    padding: 3px 10px;
    font-size: 12px;
  }
}
</style>
