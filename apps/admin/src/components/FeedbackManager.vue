<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import {
  FEEDBACK_ADMIN_NOTE_MAX,
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_PAGE_TYPE_LABELS,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUSES,
  formatUpdatedAt,
  sanitizeSameOriginPath,
  type AdminFeedbackItem,
  type FeedbackCategory,
  type FeedbackStatus,
} from "@idv-map/shared";
import {
  NAlert,
  NButton,
  NCard,
  NDataTable,
  NDescriptions,
  NDescriptionsItem,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NInput,
  NPagination,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSpace,
  NSpin,
  NTag,
  useMessage,
  type DataTableColumns,
} from "naive-ui";
import {
  deleteAdminFeedback,
  fetchAdminFeedback,
  fetchFeedbackSummary,
  patchAdminFeedback,
} from "../api-v2";
import {
  activeMapsV2,
  refreshFeedbackSummary,
  requestFocusLayout,
  storeV2,
} from "../store-v2";
import { useIsNarrow } from "../ui";

const message = useMessage();
const narrow = useIsNarrow();

const loading = ref(false);
const errorText = ref("");
const items = ref<AdminFeedbackItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const openCount = ref(0);
const inProgressCount = ref(0);
const totalAll = ref(0);

const statusFilter = ref<"" | FeedbackStatus>("");
const categoryFilter = ref<"" | FeedbackCategory>("");
const mapFilter = ref("");
const searchKeyword = ref("");

const hasFilter = computed(() =>
  Boolean(
    statusFilter.value ||
      categoryFilter.value ||
      mapFilter.value ||
      searchKeyword.value.trim(),
  ),
);

const categoryOptions = [
  { label: "全部分类", value: "" },
  ...FEEDBACK_CATEGORIES.map((value) => ({
    label: FEEDBACK_CATEGORY_LABELS[value],
    value,
  })),
];

const mapFilterOptions = computed(() => [
  { label: "全部关联地图", value: "" },
  ...storeV2.gameMaps
    .filter((m) => !m.deletedAt)
    .map((m) => ({ label: m.name, value: m.id })),
]);

const statusSelectOptions = FEEDBACK_STATUSES.map((value) => ({
  label: FEEDBACK_STATUS_LABELS[value],
  value,
}));

const statusFilterOptions = computed(() => [
  { label: `全部（${totalAll.value}）`, value: "" },
  { label: `待处理（${openCount.value}）`, value: "open" },
  { label: `处理中（${inProgressCount.value}）`, value: "in_progress" },
  { label: "已解决", value: "resolved" },
  { label: "已忽略", value: "ignored" },
]);

function statusTagType(
  status: FeedbackStatus,
): "error" | "warning" | "success" | "default" {
  if (status === "open") return "error";
  if (status === "in_progress") return "warning";
  if (status === "resolved") return "success";
  return "default";
}

function categoryTagType(
  category: FeedbackCategory,
): "warning" | "info" | "error" | "success" | "default" {
  if (category === "map_error") return "warning";
  if (category === "entrance_error") return "info";
  if (category === "bug") return "error";
  if (category === "suggestion") return "success";
  return "default";
}

function contextLabel(item: AdminFeedbackItem): string {
  const ctx = item.context;
  if (ctx.layoutName || ctx.gameMapName) {
    const parts = [ctx.gameMapName || item.gameMapId, ctx.modeLabel || item.mode, ctx.layoutName].filter(Boolean);
    const tail = [ctx.floorLabel || ctx.floor, ctx.routeName].filter(Boolean);
    return `${parts.join(" · ")}${tail.length ? ` (${tail.join(" / ")})` : ""}`;
  }
  return FEEDBACK_PAGE_TYPE_LABELS[item.pageType] || "全项目通用";
}

function frontendHref(item: AdminFeedbackItem): string | null {
  return (
    sanitizeSameOriginPath(item.context.shortPath, 64) ??
    sanitizeSameOriginPath(item.context.pageUrl, 240) ??
    null
  );
}

function canEditLayout(item: AdminFeedbackItem): boolean {
  if (!item.layoutId) return false;
  return activeMapsV2.value.some((layout) => layout.id === item.layoutId);
}

async function loadSummary(): Promise<void> {
  try {
    const res = await fetchFeedbackSummary();
    openCount.value = res.openCount;
    inProgressCount.value = res.inProgressCount;
    totalAll.value = res.total;
    storeV2.feedbackOpenCount = res.openCount;
  } catch {
    // 忽略摘要刷新异常
  }
}

async function loadList(resetPage = false): Promise<void> {
  if (resetPage) page.value = 1;
  loading.value = true;
  errorText.value = "";
  try {
    const [res] = await Promise.all([
      fetchAdminFeedback({
        status: statusFilter.value,
        category: categoryFilter.value,
        gameMapId: mapFilter.value,
        search: searchKeyword.value,
        page: page.value,
        pageSize: pageSize.value,
      }),
      loadSummary(),
    ]);
    items.value = res.items;
    total.value = res.total;
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "读取系统反馈失败";
  } finally {
    loading.value = false;
  }
}

function resetFilters(): void {
  statusFilter.value = "";
  categoryFilter.value = "";
  mapFilter.value = "";
  searchKeyword.value = "";
  void loadList(true);
}

// ---- 详情抽屉 ----
const drawerOpen = ref(false);
const activeItem = ref<AdminFeedbackItem | null>(null);
const draftStatus = ref<FeedbackStatus>("open");
const draftNote = ref("");
const savingPatch = ref(false);

function openDetail(item: AdminFeedbackItem): void {
  activeItem.value = item;
  draftStatus.value = item.status;
  draftNote.value = item.adminNote;
  drawerOpen.value = true;
}

async function copyContact(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    message.success("联系方式已复制");
  } catch {
    message.warning("复制失败，请手动选中复制");
  }
}

async function saveDetail(): Promise<void> {
  if (!activeItem.value) return;
  savingPatch.value = true;
  try {
    const updated = await patchAdminFeedback(activeItem.value.id, {
      status: draftStatus.value,
      adminNote: draftNote.value,
    });
    activeItem.value = updated;
    const idx = items.value.findIndex((x) => x.id === updated.id);
    if (idx !== -1) items.value[idx] = updated;
    message.success(`反馈 #${updated.id} 已保存`);
    await Promise.all([loadList(), refreshFeedbackSummary()]);
  } catch (error) {
    message.error(error instanceof Error ? error.message : "保存处理结果失败");
  } finally {
    savingPatch.value = false;
  }
}

async function handleDelete(item: AdminFeedbackItem): Promise<void> {
  try {
    await deleteAdminFeedback(item.id);
    message.success(`已删除反馈 #${item.id}`);
    if (activeItem.value?.id === item.id) {
      drawerOpen.value = false;
      activeItem.value = null;
    }
    await Promise.all([loadList(), refreshFeedbackSummary()]);
  } catch (error) {
    message.error(error instanceof Error ? error.message : "删除失败");
  }
}

function jumpToFrontend(item: AdminFeedbackItem): void {
  const href = frontendHref(item);
  if (!href) return;
  window.open(href, "_blank", "noopener,noreferrer");
}

function jumpToLayoutEditor(item: AdminFeedbackItem): void {
  if (!item.layoutId) return;
  drawerOpen.value = false;
  requestFocusLayout(item.layoutId);
}

const columns = computed<DataTableColumns<AdminFeedbackItem>>(() => [
  {
    title: "编号 / 状态",
    key: "id",
    width: 132,
    render: (row) =>
      h(NSpace, { size: 6, align: "center" }, () => [
        h("span", { class: "muted" }, `#${row.id}`),
        h(
          NTag,
          { size: "small", bordered: false, type: statusTagType(row.status) },
          () => FEEDBACK_STATUS_LABELS[row.status],
        ),
      ]),
  },
  {
    title: "分类",
    key: "category",
    width: 140,
    render: (row) =>
      h(
        NTag,
        { size: "small", bordered: false, type: categoryTagType(row.category) },
        () => FEEDBACK_CATEGORY_LABELS[row.category],
      ),
  },
  {
    title: "反馈内容与位置",
    key: "content",
    minWidth: 280,
    render: (row) =>
      h("div", { style: "display:grid;gap:4px;" }, [
        h(
          "div",
          {
            style:
              "color:var(--text);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;",
          },
          row.content,
        ),
        h("span", { class: "muted", style: "font-size:12px;" }, contextLabel(row)),
      ]),
  },
  {
    title: "提交时间",
    key: "createdAt",
    width: 165,
    render: (row) => h("span", { class: "muted" }, formatUpdatedAt(row.createdAt)),
  },
  {
    title: "操作",
    key: "actions",
    width: 210,
    render: (row) =>
      h(NSpace, { size: 6, wrap: true }, () => [
        h(
          NButton,
          { size: "small", type: "primary", secondary: true, onClick: () => openDetail(row) },
          () => "查看处理",
        ),
        canEditLayout(row)
          ? h(
              NButton,
              { size: "small", onClick: () => jumpToLayoutEditor(row) },
              () => "改图",
            )
          : null,
        h(
          NPopconfirm,
          {
            positiveText: "确认删除",
            negativeText: "取消",
            onPositiveClick: () => handleDelete(row),
          },
          {
            trigger: () =>
              h(NButton, { size: "small", type: "error", quaternary: true }, () => "删除"),
            default: () => `确认删除反馈 #${row.id}？删除后不可恢复。`,
          },
        ),
      ]),
  },
]);

onMounted(() => {
  void loadList();
});
</script>

<template>
  <div class="admin-page feedback-manager">
    <div class="feedback-summary-bar">
      <n-radio-group
        v-if="!narrow"
        v-model:value="statusFilter"
        size="small"
        @update:value="loadList(true)"
      >
        <n-radio-button value="">全部（{{ totalAll }}）</n-radio-button>
        <n-radio-button value="open">待处理（{{ openCount }}）</n-radio-button>
        <n-radio-button value="in_progress">处理中（{{ inProgressCount }}）</n-radio-button>
        <n-radio-button value="resolved">已解决</n-radio-button>
        <n-radio-button value="ignored">已忽略</n-radio-button>
      </n-radio-group>
      <n-select
        v-else
        v-model:value="statusFilter"
        class="feedback-status-select"
        :options="statusFilterOptions"
        aria-label="筛选状态"
        @update:value="loadList(true)"
      />

      <div class="feedback-filter-controls">
        <n-select
          v-model:value="categoryFilter"
          :options="categoryOptions"
          style="width: 152px"
          aria-label="筛选分类"
          @update:value="loadList(true)"
        />
        <n-select
          v-model:value="mapFilter"
          :options="mapFilterOptions"
          style="width: 152px"
          aria-label="筛选地图"
          @update:value="loadList(true)"
        />
        <n-input
          v-model:value="searchKeyword"
          clearable
          placeholder="搜索内容、联系方式或备注"
          style="width: 210px"
          @keyup.enter="loadList(true)"
          @clear="loadList(true)"
        />
        <n-button secondary @click="loadList(true)">刷新</n-button>
        <n-button v-if="hasFilter" quaternary @click="resetFilters">重置</n-button>
      </div>
    </div>

    <n-alert v-if="errorText" type="error">
      {{ errorText }}
      <n-button size="small" style="margin-left: 10px" @click="loadList()">重试</n-button>
    </n-alert>

    <n-spin :show="loading">
      <template v-if="items.length">
        <n-card v-if="!narrow" class="surface-card" :bordered="false">
          <n-data-table
            :columns="columns"
            :data="items"
            :row-key="(row: AdminFeedbackItem) => row.id"
            :bordered="false"
            single-line
          />
        </n-card>

        <div v-else class="card-list">
          <n-card
            v-for="item in items"
            :key="item.id"
            class="surface-card"
            size="small"
          >
            <div class="mobile-fb-head">
              <n-space :size="6" align="center">
                <span class="muted">#{{ item.id }}</span>
                <n-tag size="small" :bordered="false" :type="statusTagType(item.status)">
                  {{ FEEDBACK_STATUS_LABELS[item.status] }}
                </n-tag>
                <n-tag size="small" :bordered="false" :type="categoryTagType(item.category)">
                  {{ FEEDBACK_CATEGORY_LABELS[item.category] }}
                </n-tag>
              </n-space>
              <span class="muted">{{ formatUpdatedAt(item.createdAt) }}</span>
            </div>
            <p class="mobile-fb-content">{{ item.content }}</p>
            <p class="muted mobile-fb-context" style="margin: 0 0 10px; font-size: 12px">
              {{ contextLabel(item) }}
            </p>
            <n-space :size="8" wrap>
              <n-button size="small" type="primary" secondary @click="openDetail(item)">
                查看处理
              </n-button>
              <n-button
                v-if="canEditLayout(item)"
                size="small"
                @click="jumpToLayoutEditor(item)"
              >
                编辑该布局
              </n-button>
              <n-popconfirm
                positive-text="确认删除"
                negative-text="取消"
                @positive-click="handleDelete(item)"
              >
                <template #trigger>
                  <n-button size="small" type="error" quaternary>删除</n-button>
                </template>
                确认删除反馈 #{{ item.id }}？
              </n-popconfirm>
            </n-space>
          </n-card>
        </div>

        <div v-if="total > pageSize" class="pagination-row">
          <n-pagination
            v-model:page="page"
            :page-size="pageSize"
            :item-count="total"
            @update:page="loadList()"
          />
        </div>
      </template>

      <n-empty
        v-else-if="!loading"
        :description="hasFilter ? '没有符合条件的反馈工单' : '暂无玩家提交的反馈'"
        class="v2-empty"
      >
        <template v-if="hasFilter" #extra>
          <n-button @click="resetFilters">清除筛选条件</n-button>
        </template>
      </n-empty>
    </n-spin>

    <!-- 反馈详情与处理抽屉 -->
    <n-drawer
      v-model:show="drawerOpen"
      :width="narrow ? '100%' : 560"
      placement="right"
    >
      <n-drawer-content
        v-if="activeItem"
        :title="`反馈工单 #${activeItem.id}`"
        closable
      >
        <div class="fb-detail-stack">
          <n-space align="center" :size="8" wrap>
            <n-tag :bordered="false" :type="statusTagType(activeItem.status)">
              {{ FEEDBACK_STATUS_LABELS[activeItem.status] }}
            </n-tag>
            <n-tag :bordered="false" :type="categoryTagType(activeItem.category)">
              {{ FEEDBACK_CATEGORY_LABELS[activeItem.category] }}
            </n-tag>
            <span class="muted">提交于 {{ formatUpdatedAt(activeItem.createdAt) }}</span>
          </n-space>

          <n-card size="small" title="问题描述" class="surface-card">
            <p class="fb-full-text">{{ activeItem.content }}</p>
          </n-card>

          <n-card size="small" title="联系方式与快速跳转" class="surface-card">
            <div class="contact-row">
              <span class="muted">联系方式：</span>
              <strong v-if="activeItem.contact">{{ activeItem.contact }}</strong>
              <span v-else class="muted">未填写</span>
              <n-button
                v-if="activeItem.contact"
                size="tiny"
                secondary
                @click="copyContact(activeItem.contact)"
              >
                复制
              </n-button>
            </div>
            <n-space :size="8" wrap style="margin-top: 12px">
              <n-button
                v-if="frontendHref(activeItem)"
                size="small"
                secondary
                @click="jumpToFrontend(activeItem)"
              >
                跳转前台核对
              </n-button>
              <n-button
                v-if="canEditLayout(activeItem)"
                size="small"
                type="primary"
                secondary
                @click="jumpToLayoutEditor(activeItem)"
              >
                一键跳转编辑该布局
              </n-button>
            </n-space>
          </n-card>

          <n-card size="small" title="自动采集上下文" class="surface-card">
            <n-descriptions
              :column="1"
              label-placement="left"
              size="small"
              bordered
              label-style="width: 104px; white-space: nowrap;"
            >
              <n-descriptions-item label="来源页面">
                {{ FEEDBACK_PAGE_TYPE_LABELS[activeItem.pageType] || activeItem.pageType }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.gameMapName || activeItem.gameMapId" label="地图">
                {{ activeItem.context.gameMapName || activeItem.gameMapId }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.modeLabel || activeItem.mode" label="难度">
                {{ activeItem.context.modeLabel || activeItem.mode }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.layoutName || activeItem.layoutId" label="布局">
                {{ activeItem.context.layoutName || "" }}
                <span v-if="activeItem.layoutId" class="muted"> (#{{ activeItem.layoutId }})</span>
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.shortPath" label="官方短链">
                <code>{{ activeItem.context.shortPath }}</code>
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.entranceLabel || activeItem.context.entranceType" label="入口">
                {{ activeItem.context.entranceLabel || activeItem.context.entranceType }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.floorLabel || activeItem.context.floor" label="楼层">
                {{ activeItem.context.floorLabel || activeItem.context.floor }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.routeName || activeItem.context.showRoute === false" label="路线">
                {{ activeItem.context.routeName || (activeItem.context.showRoute === false ? "已隐藏路线" : "默认") }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.filter" label="目录筛选">
                {{ activeItem.context.filter }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.context.pageUrl" label="页面地址">
                <code>{{ activeItem.context.pageUrl }}</code>
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.clientMeta.viewportWidth" label="视口与终端">
                {{ activeItem.clientMeta.viewportWidth }}×{{ activeItem.clientMeta.viewportHeight }}
                (DPR {{ activeItem.clientMeta.dpr ?? 1 }} / {{ activeItem.clientMeta.orientation ?? "-" }})
                {{ activeItem.clientMeta.isStandalonePwa ? " · PWA 独立模式" : "" }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.clientMeta.mapsDataVersion" label="地图数据版本">
                v{{ activeItem.clientMeta.mapsDataVersion }}
              </n-descriptions-item>
              <n-descriptions-item v-if="activeItem.clientMeta.userAgent" label="User-Agent">
                <span class="ua-text">{{ activeItem.clientMeta.userAgent }}</span>
              </n-descriptions-item>
            </n-descriptions>
          </n-card>

          <n-card size="small" title="状态流转与处理备注" class="surface-card">
            <div class="handle-form">
              <label class="handle-label">
                <span>工单状态</span>
                <n-select v-model:value="draftStatus" :options="statusSelectOptions" />
              </label>
              <label class="handle-label">
                <span>内部处理备注</span>
                <n-input
                  v-model:value="draftNote"
                  type="textarea"
                  :rows="4"
                  :maxlength="FEEDBACK_ADMIN_NOTE_MAX"
                  show-count
                  placeholder="例如：已在 v48 修正 2 楼路线偏移，待同步线上"
                />
              </label>
              <p v-if="activeItem.handledAt" class="muted" style="margin: 0; font-size: 12px">
                闭环时间：{{ formatUpdatedAt(activeItem.handledAt) }}
              </p>
              <div class="handle-actions">
                <n-popconfirm
                  positive-text="确认删除"
                  negative-text="取消"
                  @positive-click="handleDelete(activeItem)"
                >
                  <template #trigger>
                    <n-button type="error" quaternary>删除工单</n-button>
                  </template>
                  确认删除反馈 #{{ activeItem.id }}？删除后不可恢复。
                </n-popconfirm>
                <n-button type="primary" :loading="savingPatch" @click="saveDetail">
                  保存处理结果
                </n-button>
              </div>
            </div>
          </n-card>
        </div>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>

<style scoped>
.feedback-manager {
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
.feedback-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--panel);
}
.feedback-filter-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}
.feedback-status-select { width: 100%; }
.pagination-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}
.mobile-fb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.mobile-fb-content {
  margin: 8px 0 6px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mobile-fb-context { overflow-wrap: anywhere; }
.fb-detail-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.fb-full-text {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.contact-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.contact-row strong, .fb-detail-stack code { overflow-wrap: anywhere; word-break: break-word; }
.ua-text {
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.handle-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.handle-label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--text-dim);
  font-size: 13px;
}
.handle-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 4px;
}
@media (max-width: 719px) {
  .feedback-summary-bar { min-width: 0; }
  .feedback-filter-controls { width: 100%; }
  .feedback-filter-controls > * { max-width: 100%; }
  .card-list, .card-list > *, .fb-detail-stack, .fb-detail-stack > * { min-width: 0; }
  .handle-actions { flex-wrap: wrap; }
}
</style>
