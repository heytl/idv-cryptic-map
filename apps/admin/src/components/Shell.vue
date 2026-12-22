<script setup lang="ts">
import { computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  NAlert,
  NBadge,
  NButton,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NLayout,
  NLayoutContent,
  NLayoutHeader,
  NLayoutSider,
  NMenu,
  NSpace,
  NSpin,
  useDialog,
  useMessage,
  type MenuOption,
} from "naive-ui";
import { formatUpdatedAt } from "@idv-map/shared";
import { loadV2, refreshFeedbackSummary, saveV2, storeV2 } from "../store-v2";
import { useIsNarrow } from "../ui";

const V2Workspace = defineAsyncComponent(() => import("./V2Workspace.vue"));
const GameMapManager = defineAsyncComponent(() => import("./GameMapManager.vue"));
const StatsView = defineAsyncComponent(() => import("./StatsView.vue"));
const ChangelogManager = defineAsyncComponent(() => import("./ChangelogManager.vue"));
const FeedbackManager = defineAsyncComponent(() => import("./FeedbackManager.vue"));
const BackupsView = defineAsyncComponent(() => import("./BackupsView.vue"));

const sections = [
  { label: "布局管理", key: "layouts" },
  { label: "地图管理", key: "maps" },
  { label: "更新日志", key: "changelogs" },
  { label: "系统反馈", key: "feedback" },
  { label: "访问统计", key: "statistics" },
  { label: "备份与恢复", key: "backups" },
];
const viewFromHash = () => {
  const key = window.location.hash.slice(1);
  return sections.some((item) => item.key === key) ? key : "layouts";
};
const view = ref(viewFromHash());
const contentRef = ref<InstanceType<typeof NLayoutContent> | null>(null);
const narrow = useIsNarrow();
const drawerOpen = ref(false);
watch(narrow, (isNarrow) => {
  if (!isNarrow) drawerOpen.value = false;
});
const message = useMessage();
const dialog = useDialog();
const keyLogin = ref(false);
const sessionExpired = ref(false);
let bypassUnloadGuard = false;
function onSessionExpired(): void { keyLogin.value = true; sessionExpired.value = true; }
async function performLogout(): Promise<void> {
  try {
    const response = await fetch('/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error('退出失败');
    bypassUnloadGuard = true;
    window.location.replace('/admin/login');
  } catch {
    bypassUnloadGuard = false;
    message.error('退出登录失败，请稍后重试');
  }
}
function logout(): void {
  if (!storeV2.dirty) {
    void performLogout();
    return;
  }
  dialog.warning({
    title: '退出登录',
    content: '当前工作台还有未保存的修改，退出登录将丢失这些改动。确定退出吗？',
    positiveText: '仍要退出',
    negativeText: '继续编辑',
    positiveButtonProps: { type: 'error' },
    onPositiveClick: () => performLogout(),
  });
}
function logoutFromDrawer(): void {
  drawerOpen.value = false;
  logout();
}
const saveStatusText = computed(() =>
  storeV2.restoring ? "正在恢复" : storeV2.saving ? "正在保存" : storeV2.dirty ? "有未保存修改" : "已保存",
);
const dataStatus = computed(() =>
  storeV2.fatal
    ? "读取失败"
    : storeV2.loaded
      ? "配置已加载"
      : storeV2.loading
        ? "正在读取配置"
        : "等待配置",
);
const title = computed(
  () => sections.find((item) => item.key === view.value)?.label ?? "内容管理",
);
const description = computed(() => {
  const copy: Record<string, string> = {
    layouts: "整理地图布局、入口图与发布状态，保存修改后即时更新正式手册。",
    maps: "管理地图目录、标识和前台可见状态。",
    changelogs: "撰写与发布更新日志，支持 1:1 预览并向回访玩家推送一次性弹窗。",
    feedback: "集中查看并处理来自全站和地图详情页的玩家反馈工单。",
    statistics: "查看正式主站的访问趋势与分布。",
    backups: "浏览历史版本，并在需要时恢复内容。",
  };
  return copy[view.value] ?? "管理地图内容与发布。";
});
const menuOptions = computed<MenuOption[]>(() =>
  sections.map((item) => ({
    key: item.key,
    disabled: storeV2.restoring && item.key !== view.value,
    label:
      item.key === "feedback" && storeV2.feedbackOpenCount > 0
        ? () =>
            h(
              "span",
              {
                style:
                  "display:inline-flex;align-items:center;justify-content:space-between;width:100%;gap:8px;",
              },
              [
                h("span", item.label),
                h(NBadge, {
                  value: storeV2.feedbackOpenCount,
                  max: 99,
                  type: "error",
                }),
              ],
            )
        : item.label,
  })),
);

watch(
  () => storeV2.pendingFocusLayoutId,
  (layoutId) => {
    if (layoutId != null && view.value !== "layouts") {
      selectView("layouts");
    }
  },
);

function selectView(key: string): void {
  if (storeV2.restoring) return;
  const changed = view.value !== key;
  view.value = key;
  drawerOpen.value = false;
  if (window.location.hash !== `#${key}`)
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${key}`);
  if (changed) contentRef.value?.scrollTo({ top: 0 });
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (bypassUnloadGuard || (!storeV2.dirty && !storeV2.restoring)) return;
  event.preventDefault();
  event.returnValue = "";
}

async function save(): Promise<void> {
  if (storeV2.saving || storeV2.restoring) return;
  const error = await saveV2();
  if (error) message.error(error, { duration: 10000, closable: true });
  else message.success(`内容已保存（v${storeV2.version}）`);
}

function hasOpenModal(): boolean {
  const candidates = document.querySelectorAll<HTMLElement>(
    '.n-modal-container .n-modal, [role="dialog"]',
  );
  return Array.from(candidates).some(
    (el) =>
      el.getClientRects().length > 0 &&
      !el.closest(".fade-in-scale-up-transition-leave-active") &&
      getComputedStyle(el).display !== "none" &&
      getComputedStyle(el).visibility !== "hidden",
  );
}

function onKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
  event.preventDefault();
  if (!storeV2.loaded || storeV2.saving || storeV2.restoring) return;
  if (hasOpenModal()) {
    message.info("请先点击弹窗底部的“应用”或“确定”，再按 Ctrl+S 保存修改");
    return;
  }
  if (!storeV2.dirty) {
    message.info("当前内容已保存，暂无新的修改");
    return;
  }
  void save();
}

onMounted(() => {
  void fetch('/auth/session').then(r => { if (r.ok) keyLogin.value = true; }).catch(() => {});
  window.addEventListener('admin-session-expired', onSessionExpired);
  if (!storeV2.loaded && !storeV2.loading) void loadV2();
  void refreshFeedbackSummary();
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener('admin-session-expired', onSessionExpired);
});
</script>

<template>
  <n-layout has-sider class="admin-layout" content-style="height: 100%; overflow: hidden;">
    <n-layout-sider v-if="!narrow" bordered :width="236" :native-scrollbar="false" content-style="display: flex; flex-direction: column; min-height: 100%;" class="admin-sidebar">
      <div class="brand-lockup">
        <div class="brand-mark" aria-hidden="true">
          <svg class="brand-mark-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H18a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 18 21H6.5A1.5 1.5 0 0 1 5 19.5v-15Z" />
            <path d="M8.5 3v18" opacity="0.55" />
            <path d="M14 8.5 15.1 11.4 18 12.5 15.1 13.6 14 16.5 12.9 13.6 10 12.5 12.9 11.4Z" />
          </svg>
        </div>
        <div>
          <strong>加页手记</strong>
          <span>内容工作台</span>
        </div>
      </div>
      <n-menu :value="view" :options="menuOptions" @update:value="selectView" />
      <div class="sidebar-footer">
        <span class="status-light" :class="{ error: !!storeV2.fatal, loading: storeV2.loading }" aria-hidden="true"></span>
        <span>{{ dataStatus }}</span>
        <small>当前版本 v{{ storeV2.version }}</small>
      </div>
    </n-layout-sider>

    <n-layout class="admin-main-layout" content-style="display: flex; flex-direction: column; height: 100%; overflow: hidden;">
      <n-layout-header bordered class="admin-topbar">
        <div class="topbar-heading">
          <div class="topbar-title-row">
            <n-button
              v-if="narrow"
              quaternary
              class="mobile-menu-trigger"
              aria-label="打开导航菜单"
              :aria-expanded="drawerOpen"
              @click="drawerOpen = true"
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M4 6.5h16M4 12h16M4 17.5h16" />
              </svg>
            </n-button>
            <h1>{{ title }}</h1>
            <span v-if="narrow && (storeV2.dirty || storeV2.saving || storeV2.restoring)" class="status-light mobile-save-dot" :class="{ dirty: storeV2.dirty }" :title="saveStatusText" aria-hidden="true"></span>
            <span v-if="narrow" class="sr-only" role="status" aria-live="polite">
              <span>{{ saveStatusText }}</span>
              <span>· v{{ storeV2.version }}</span>
            </span>
          </div>
          <p>{{ description }}</p>
        </div>
        <n-space class="topbar-actions" align="center" :size="14">
          <n-button v-if="keyLogin && !narrow" quaternary :disabled="storeV2.restoring" @click="logout">退出登录</n-button>
          <div v-if="!narrow" class="save-state" role="status" aria-live="polite">
            <span class="status-light" :class="{ dirty: storeV2.dirty }" aria-hidden="true"></span>
            <span>{{ saveStatusText }}</span>
            <span class="save-version">· v{{ storeV2.version }}</span>
          </div>
          <n-button type="primary" :loading="storeV2.saving" :disabled="!storeV2.dirty || storeV2.restoring" @click="save">
            保存修改
          </n-button>
        </n-space>
      </n-layout-header>

      <n-drawer v-if="narrow" v-model:show="drawerOpen" placement="left" :width="272" aria-label="工作台导航" class="mobile-nav-drawer">
        <n-drawer-content :native-scrollbar="false" body-content-style="padding: 0; display: flex; flex-direction: column; min-height: 100%;">
          <div class="drawer-brand-row">
            <div class="brand-lockup drawer-brand-lockup">
              <div class="brand-mark" aria-hidden="true">
                <svg class="brand-mark-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H18a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 18 21H6.5A1.5 1.5 0 0 1 5 19.5v-15Z" />
                  <path d="M8.5 3v18" opacity="0.55" />
                  <path d="M14 8.5 15.1 11.4 18 12.5 15.1 13.6 14 16.5 12.9 13.6 10 12.5 12.9 11.4Z" />
                </svg>
              </div>
              <div>
                <strong>加页手记</strong>
                <span>内容工作台</span>
              </div>
            </div>
            <n-button quaternary size="small" class="drawer-close-btn" aria-label="关闭导航菜单" @click="drawerOpen = false">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </n-button>
          </div>
          <n-menu class="drawer-menu" :value="view" :options="menuOptions" @update:value="selectView" />
          <div class="sidebar-footer drawer-footer">
            <span class="status-light" :class="{ error: !!storeV2.fatal, loading: storeV2.loading }" aria-hidden="true"></span>
            <span>{{ dataStatus }}</span>
            <small>当前版本 v{{ storeV2.version }}</small>
            <small class="drawer-updated">更新于 {{ formatUpdatedAt(storeV2.updatedAt) }}</small>
            <n-button v-if="keyLogin" secondary block class="drawer-logout-btn" :disabled="storeV2.restoring" @click="logoutFromDrawer">
              退出登录
            </n-button>
          </div>
        </n-drawer-content>
      </n-drawer>

      <n-layout-content ref="contentRef" class="admin-content" :native-scrollbar="false">
        <div class="content-inner">
          <n-alert v-if="sessionExpired" type="warning" style="margin-bottom: 16px">
            登录已过期，当前草稿仍保留。<a href="/admin/login" target="_blank" rel="noopener">在新标签页重新登录</a>后可继续操作。
          </n-alert>
          <p class="updated-meta">最后更新：{{ formatUpdatedAt(storeV2.updatedAt) }}</p>
          <n-spin :show="storeV2.loading" class="config-loading">
            <template v-if="storeV2.loaded">
              <V2Workspace v-if="view === 'layouts'" />
              <GameMapManager v-else-if="view === 'maps'" />
              <ChangelogManager v-else-if="view === 'changelogs'" />
              <FeedbackManager v-else-if="view === 'feedback'" />
              <StatsView v-else-if="view === 'statistics'" />
              <BackupsView v-else />
            </template>
            <n-alert v-else-if="storeV2.fatal" type="error" :show-icon="true">
              无法读取当前配置：{{ storeV2.fatal }}
              <n-button size="small" style="margin-left: 10px" @click="loadV2">重新读取</n-button>
            </n-alert>
            <n-empty v-else description="正在读取地图配置" />
          </n-spin>
        </div>
      </n-layout-content>
    </n-layout>
  </n-layout>
</template>
