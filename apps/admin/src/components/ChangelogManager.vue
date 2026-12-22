<script setup lang="ts">
import { computed, h, onMounted, reactive, ref } from "vue";
import {
  CHANGELOG_CONTENT_MAX,
  CHANGELOG_SUMMARY_MAX,
  CHANGELOG_TAG_LABELS,
  CHANGELOG_TAGS,
  CHANGELOG_TITLE_MAX,
  CHANGELOG_VERSION_MAX,
  formatBeijingDateDot,
  formatUpdatedAt,
  parseChangelogBlocks,
  type AdminChangelogItem,
  type ChangelogBlock,
  type ChangelogStatus,
  type ChangelogTag,
} from "@idv-map/shared";
import {
  NAlert,
  NButton,
  NCard,
  NDataTable,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPagination,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTag,
  useMessage,
  type DataTableColumns,
} from "naive-ui";
import {
  createAdminChangelog,
  deleteAdminChangelog,
  fetchAdminChangelogs,
  publishAdminChangelog,
  seedLegacyChangelogs,
  unpublishAdminChangelog,
  updateAdminChangelog,
} from "../api-v2";
import { useIsNarrow } from "../ui";

const message = useMessage();
const narrow = useIsNarrow();

const loading = ref(false);
const errorText = ref("");
const items = ref<AdminChangelogItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const seeding = ref(false);

const statusFilter = ref<"" | ChangelogStatus>("");
const notifyFilter = ref<"" | "true" | "false">("");
const searchKeyword = ref("");

const hasFilter = computed(
  () => Boolean(statusFilter.value || notifyFilter.value || searchKeyword.value.trim()),
);

const tagOptions = CHANGELOG_TAGS.map((value) => ({
  label: CHANGELOG_TAG_LABELS[value],
  value,
}));

const statusFilterOptions = [
  { label: "全部状态", value: "" },
  { label: "已发布", value: "published" },
  { label: "草稿", value: "draft" },
];

const notifyFilterOptions = [
  { label: "全部推送方式", value: "" },
  { label: "触发弹窗", value: "true" },
  { label: "静默归档", value: "false" },
];

function tagType(tag: ChangelogTag): "default" | "success" | "info" | "warning" | "error" {
  if (tag === "map") return "success";
  if (tag === "fix") return "info";
  if (tag === "notice") return "warning";
  return "default";
}

function displayDate(iso: string | null): string {
  if (!iso) return "未发布";
  return formatUpdatedAt(iso);
}

async function loadList(resetPage = false): Promise<void> {
  if (resetPage) page.value = 1;
  loading.value = true;
  errorText.value = "";
  try {
    const res = await fetchAdminChangelogs({
      status: statusFilter.value,
      notifyPopup:
        notifyFilter.value === "" ? "" : notifyFilter.value === "true",
      search: searchKeyword.value,
      page: page.value,
      pageSize: pageSize.value,
    });
    items.value = res.items;
    total.value = res.total;
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "读取更新日志失败";
  } finally {
    loading.value = false;
  }
}

function resetFilters(): void {
  statusFilter.value = "";
  notifyFilter.value = "";
  searchKeyword.value = "";
  void loadList(true);
}

// ---- 新建 / 编辑 ----
const editorOpen = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const form = reactive({
  version: "",
  tag: "release" as ChangelogTag,
  title: "",
  summary: "",
  content: "",
  notifyPopup: true,
  publishedAt: "",
});

const livePreviewBlocks = computed<ChangelogBlock[]>(() =>
  parseChangelogBlocks(form.content),
);

function openCreate(): void {
  editingId.value = null;
  form.version = "";
  form.tag = "release";
  form.title = "";
  form.summary = "";
  form.content = "- ";
  form.notifyPopup = true;
  form.publishedAt = "";
  editorOpen.value = true;
}

function openEdit(item: AdminChangelogItem): void {
  editingId.value = item.id;
  form.version = item.version;
  form.tag = item.tag;
  form.title = item.title;
  form.summary = item.summary;
  form.content = item.content;
  form.notifyPopup = item.notifyPopup;
  form.publishedAt = item.publishedAt ?? "";
  editorOpen.value = true;
}

async function submitEditor(status: ChangelogStatus): Promise<void> {
  if (!form.version.trim() || !form.title.trim() || !form.content.trim()) {
    message.warning("请完整填写版本号、标题和正文内容");
    return;
  }
  saving.value = true;
  try {
    const payload = {
      version: form.version.trim(),
      tag: form.tag,
      title: form.title.trim(),
      summary: form.summary.trim(),
      content: form.content.trim(),
      status,
      notifyPopup: form.notifyPopup,
      publishedAt: form.publishedAt.trim() || null,
    };
    if (editingId.value == null) {
      await createAdminChangelog(payload);
      message.success(status === "published" ? "更新日志已发布上线" : "已保存为草稿");
    } else {
      await updateAdminChangelog(editingId.value, payload);
      message.success(status === "published" ? "更新日志已更新并发布" : "草稿已更新");
    }
    editorOpen.value = false;
    await loadList();
  } catch (error) {
    message.error(error instanceof Error ? error.message : "保存更新日志失败");
  } finally {
    saving.value = false;
  }
}

async function handlePublish(item: AdminChangelogItem): Promise<void> {
  try {
    await publishAdminChangelog(item.id, { notifyPopup: item.notifyPopup });
    message.success(`「${item.version}」已发布上线`);
    await loadList();
  } catch (error) {
    message.error(error instanceof Error ? error.message : "发布失败");
  }
}

async function handleUnpublish(item: AdminChangelogItem): Promise<void> {
  try {
    await unpublishAdminChangelog(item.id);
    message.info(`「${item.version}」已撤回为草稿`);
    await loadList();
  } catch (error) {
    message.error(error instanceof Error ? error.message : "撤回失败");
  }
}

async function handleDelete(item: AdminChangelogItem): Promise<void> {
  try {
    await deleteAdminChangelog(item.id);
    message.success(`已删除「${item.version}」`);
    await loadList();
  } catch (error) {
    message.error(error instanceof Error ? error.message : "删除失败");
  }
}

async function handleSeedLegacy(): Promise<void> {
  seeding.value = true;
  try {
    const res = await seedLegacyChangelogs();
    message.success(`已静默导入 ${res.imported} 条历史更新日志（不触发弹窗）`);
    await loadList(true);
  } catch (error) {
    message.error(error instanceof Error ? error.message : "导入历史日志失败");
  } finally {
    seeding.value = false;
  }
}

// ---- 1:1 用户端弹窗预览 ----
interface PreviewEntry {
  version: string;
  tag: ChangelogTag;
  title: string;
  summary: string;
  blocks: ChangelogBlock[];
  publishedAt: string;
  notifyPopup: boolean;
}

const previewOpen = ref(false);
const previewViewport = ref<"desktop" | "mobile">("desktop");
const previewEntry = ref<PreviewEntry | null>(null);

function openPreviewFromItem(item: AdminChangelogItem): void {
  previewEntry.value = {
    version: item.version,
    tag: item.tag,
    title: item.title,
    summary: item.summary,
    blocks: item.blocks,
    publishedAt: item.publishedAt ?? item.updatedAt,
    notifyPopup: item.notifyPopup,
  };
  previewOpen.value = true;
}

function openPreviewFromDraft(): void {
  previewEntry.value = {
    version: form.version.trim() || "V6.x",
    tag: form.tag,
    title: form.title.trim() || "（未填写更新标题）",
    summary: form.summary.trim(),
    blocks: parseChangelogBlocks(form.content),
    publishedAt: form.publishedAt.trim() || new Date().toISOString(),
    notifyPopup: form.notifyPopup,
  };
  previewOpen.value = true;
}

const columns = computed<DataTableColumns<AdminChangelogItem>>(() => [
  {
    title: "版本 / 标签",
    key: "version",
    width: 170,
    render: (row) =>
      h(NSpace, { size: 6, align: "center" }, () => [
        h("strong", { style: "color: var(--accent-hover);" }, row.version),
        h(
          NTag,
          { size: "small", bordered: false, type: tagType(row.tag) },
          () => CHANGELOG_TAG_LABELS[row.tag],
        ),
      ]),
  },
  {
    title: "标题与摘要",
    key: "title",
    minWidth: 260,
    render: (row) =>
      h("div", { style: "display:grid;gap:4px;" }, [
        h("strong", { style: "color: var(--text);" }, row.title),
        row.summary
          ? h("span", { class: "muted", style: "font-size:12px;" }, row.summary)
          : null,
      ]),
  },
  {
    title: "状态",
    key: "status",
    width: 150,
    render: (row) =>
      h(NSpace, { size: 6, align: "center" }, () => [
        h(
          NTag,
          {
            size: "small",
            bordered: false,
            type: row.status === "published" ? "success" : "default",
          },
          () => (row.status === "published" ? "已发布" : "草稿"),
        ),
        h(
          NTag,
          {
            size: "small",
            bordered: false,
            type: row.notifyPopup ? "warning" : "default",
          },
          () => (row.notifyPopup ? "弹窗推送" : "静默归档"),
        ),
      ]),
  },
  {
    title: "发布时间",
    key: "publishedAt",
    width: 170,
    render: (row) => h("span", { class: "muted" }, displayDate(row.publishedAt)),
  },
  {
    title: "操作",
    key: "actions",
    width: 280,
    render: (row) =>
      h(NSpace, { size: 6, wrap: true }, () => [
        h(
          NButton,
          { size: "small", secondary: true, onClick: () => openPreviewFromItem(row) },
          () => "预览弹窗",
        ),
        h(
          NButton,
          { size: "small", onClick: () => openEdit(row) },
          () => "编辑",
        ),
        row.status === "draft"
          ? h(
              NButton,
              { size: "small", type: "primary", onClick: () => handlePublish(row) },
              () => "发布",
            )
          : h(
              NPopconfirm,
              {
                positiveText: "确认撤回",
                negativeText: "取消",
                onPositiveClick: () => handleUnpublish(row),
              },
              {
                trigger: () =>
                  h(NButton, { size: "small", type: "warning", quaternary: true }, () => "撤回"),
                default: () => `确认将「${row.version}」撤回为草稿？撤回后前台将立刻隐藏该条日志。`,
              },
            ),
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
            default: () =>
              row.status === "published"
                ? `「${row.version}」已发布，删除后不可恢复，确认删除？`
                : `确认删除草稿「${row.version}」？`,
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
  <div class="admin-page changelog-manager">
    <div class="toolbar v2-mode-toolbar">
      <div class="v2-toolbar-scope">
        <n-select
          v-model:value="statusFilter"
          :options="statusFilterOptions"
          style="width: 128px"
          aria-label="筛选发布状态"
          @update:value="loadList(true)"
        />
        <n-select
          v-model:value="notifyFilter"
          :options="notifyFilterOptions"
          style="width: 144px"
          aria-label="筛选弹窗推送"
          @update:value="loadList(true)"
        />
        <n-input
          v-model:value="searchKeyword"
          clearable
          placeholder="搜索版本号、标题或正文"
          style="width: 220px"
          @keyup.enter="loadList(true)"
          @clear="loadList(true)"
        />
        <n-button secondary @click="loadList(true)">查询</n-button>
        <n-button v-if="hasFilter" quaternary @click="resetFilters">重置</n-button>
      </div>
      <div class="v2-toolbar-tools">
        <n-popconfirm
          v-if="!loading && total === 0 && !hasFilter"
          positive-text="确认导入"
          negative-text="取消"
          @positive-click="handleSeedLegacy"
        >
          <template #trigger>
            <n-button secondary :loading="seeding">导入历史 6 条日志</n-button>
          </template>
          将仓库历史基线（docs/CHANGELOG.md）的 6 条记录以“已发布 + 静默归档（不弹窗）”方式导入数据库。
        </n-popconfirm>
        <n-button type="primary" @click="openCreate">新建更新日志</n-button>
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
            :row-key="(row: AdminChangelogItem) => row.id"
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
            <div class="mobile-log-head">
              <n-space align="center" :size="6">
                <strong style="color: var(--accent-hover)">{{ item.version }}</strong>
                <n-tag size="small" :bordered="false" :type="tagType(item.tag)">
                  {{ CHANGELOG_TAG_LABELS[item.tag] }}
                </n-tag>
                <n-tag
                  size="small"
                  :bordered="false"
                  :type="item.status === 'published' ? 'success' : 'default'"
                >
                  {{ item.status === "published" ? "已发布" : "草稿" }}
                </n-tag>
                <n-tag
                  size="small"
                  :bordered="false"
                  :type="item.notifyPopup ? 'warning' : 'default'"
                >
                  {{ item.notifyPopup ? "弹窗推送" : "静默归档" }}
                </n-tag>
              </n-space>
              <span class="muted">{{ displayDate(item.publishedAt) }}</span>
            </div>
            <h3 class="mobile-log-title">{{ item.title }}</h3>
            <p v-if="item.summary" class="muted" style="margin: 4px 0 10px">
              {{ item.summary }}
            </p>
            <n-space :size="8" wrap>
              <n-button size="small" secondary @click="openPreviewFromItem(item)">预览弹窗</n-button>
              <n-button size="small" @click="openEdit(item)">编辑</n-button>
              <n-button
                v-if="item.status === 'draft'"
                size="small"
                type="primary"
                @click="handlePublish(item)"
              >
                发布
              </n-button>
              <n-popconfirm
                v-else
                positive-text="确认撤回"
                negative-text="取消"
                @positive-click="handleUnpublish(item)"
              >
                <template #trigger>
                  <n-button size="small" type="warning" quaternary>撤回</n-button>
                </template>
                确认撤回「{{ item.version }}」为草稿？
              </n-popconfirm>
              <n-popconfirm
                positive-text="确认删除"
                negative-text="取消"
                @positive-click="handleDelete(item)"
              >
                <template #trigger>
                  <n-button size="small" type="error" quaternary>删除</n-button>
                </template>
                确认删除「{{ item.version }}」？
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
        :description="hasFilter ? '没有符合条件的更新日志' : '还没有更新日志，可新建一条或导入历史基线记录'"
        class="v2-empty"
      >
        <template #extra>
          <n-space justify="center">
            <n-button v-if="hasFilter" @click="resetFilters">清除筛选</n-button>
            <n-button v-else secondary :loading="seeding" @click="handleSeedLegacy">
              导入历史 6 条日志
            </n-button>
            <n-button type="primary" @click="openCreate">新建更新日志</n-button>
          </n-space>
        </template>
      </n-empty>
    </n-spin>

    <!-- 新建 / 编辑更新日志弹窗 -->
    <n-modal
      v-model:show="editorOpen"
      preset="card"
      :title="editingId == null ? '新建更新日志' : `编辑更新日志 #${editingId}`"
      class="editor-modal"
      :mask-closable="false"
    >
      <n-form label-placement="top">
        <div class="form-cols">
          <n-form-item label="版本号" required>
            <n-input
              v-model:value="form.version"
              :maxlength="CHANGELOG_VERSION_MAX"
              placeholder="例如：V6.2.0 / 地图更新"
            />
          </n-form-item>
          <n-form-item label="分类标签" required>
            <n-select v-model:value="form.tag" :options="tagOptions" />
          </n-form-item>
          <n-form-item label="更新标题" class="full" required>
            <n-input
              v-model:value="form.title"
              :maxlength="CHANGELOG_TITLE_MAX"
              show-count
              placeholder="简明概括本次更新（最多 80 字）"
            />
          </n-form-item>
          <n-form-item label="简短摘要（选填，将在弹窗顶部高亮展示）" class="full">
            <n-input
              v-model:value="form.summary"
              :maxlength="CHANGELOG_SUMMARY_MAX"
              show-count
              placeholder="可选：一句话说明本次更新核心亮点（最多 200 字）"
            />
          </n-form-item>
          <n-form-item label="正文内容（支持 - 列表项 与 #### 小标题，不渲染 HTML）" class="full" required>
            <div class="editor-split">
              <n-input
                v-model:value="form.content"
                type="textarea"
                :rows="8"
                :maxlength="CHANGELOG_CONTENT_MAX"
                show-count
                placeholder="- 新增 xxx 功能&#10;- 修复 xxx 路线偏移&#10;&#10;#### 细节说明&#10;补充说明文字..."
              />
              <div class="live-preview-box">
                <div class="live-preview-title">正文结构实时预览</div>
                <div v-if="livePreviewBlocks.length" class="live-preview-content">
                  <template v-for="(block, idx) in livePreviewBlocks" :key="idx">
                    <h4 v-if="block.type === 'heading'">{{ block.text }}</h4>
                    <ul v-else-if="block.type === 'list'">
                      <li v-for="(li, liIdx) in block.items" :key="liIdx">{{ li }}</li>
                    </ul>
                    <p v-else>{{ block.text }}</p>
                  </template>
                </div>
                <p v-else class="muted">输入正文后将在此实时预览排版结构</p>
              </div>
            </div>
          </n-form-item>
          <n-form-item label="触发用户端一次性弹窗">
            <n-space align="center">
              <n-switch v-model:value="form.notifyPopup" />
              <span class="muted">
                {{ form.notifyPopup ? "开启：向回访老用户及后续新更新弹一次公告" : "关闭：静默归档，仅在更新日志页展示" }}
              </span>
            </n-space>
          </n-form-item>
          <n-form-item label="发布时间（选填 ISO 时间，留空则发布时取当前时间）">
            <n-input
              v-model:value="form.publishedAt"
              placeholder="留空自动生成，如 2026-12-22T08:00:00.000Z"
            />
          </n-form-item>
        </div>
      </n-form>

      <template #footer>
        <div class="dialog-actions">
          <n-button secondary @click="openPreviewFromDraft">1:1 预览弹窗</n-button>
          <div class="spacer"></div>
          <n-button @click="editorOpen = false">取消</n-button>
          <n-button secondary :loading="saving" @click="submitEditor('draft')">
            保存草稿
          </n-button>
          <n-button type="primary" :loading="saving" @click="submitEditor('published')">
            发布上线
          </n-button>
        </div>
      </template>
    </n-modal>

    <!-- 1:1 用户端弹窗预览模态框 -->
    <n-modal
      v-model:show="previewOpen"
      preset="card"
      title="用户端更新弹窗 1:1 预览"
      style="width: min(640px, 95vw)"
    >
      <div class="preview-toolbar">
        <n-radio-group v-model:value="previewViewport" size="small">
          <n-radio-button value="desktop">桌面宽幅（520px）</n-radio-button>
          <n-radio-button value="mobile">手机宽幅（390px）</n-radio-button>
        </n-radio-group>
        <n-tag
          v-if="previewEntry"
          size="small"
          :bordered="false"
          :type="previewEntry.notifyPopup ? 'warning' : 'default'"
        >
          {{ previewEntry.notifyPopup ? "已开启自动弹窗推送" : "当前为静默归档（不会自动弹出）" }}
        </n-tag>
      </div>

      <div class="preview-stage">
        <div
          v-if="previewEntry"
          class="preview-client-popup"
          :class="{ 'is-mobile': previewViewport === 'mobile' }"
        >
          <div class="pcp-header">
            <div>
              <span class="pcp-eyebrow">HANDBOOK UPDATE</span>
              <h3>手册更新公告</h3>
            </div>
            <span class="pcp-close" aria-hidden="true">×</span>
          </div>
          <div class="pcp-body">
            <div class="pcp-meta">
              <strong>{{ previewEntry.version }}</strong>
              <span class="pcp-tag" :class="`tag-${previewEntry.tag}`">
                {{ CHANGELOG_TAG_LABELS[previewEntry.tag] }}
              </span>
              <time>{{ formatBeijingDateDot(previewEntry.publishedAt) || previewEntry.publishedAt.slice(0, 10) }}</time>
            </div>
            <h4 class="pcp-title">{{ previewEntry.title }}</h4>
            <p v-if="previewEntry.summary" class="pcp-summary">{{ previewEntry.summary }}</p>
            <div class="pcp-content">
              <template v-for="(block, idx) in previewEntry.blocks" :key="idx">
                <h5 v-if="block.type === 'heading'">{{ block.text }}</h5>
                <ul v-else-if="block.type === 'list'">
                  <li v-for="(li, liIdx) in block.items" :key="liIdx">{{ li }}</li>
                </ul>
                <p v-else>{{ block.text }}</p>
              </template>
            </div>
          </div>
          <div class="pcp-footer">
            <span class="pcp-btn-sec">查看全部</span>
            <span class="pcp-btn-pri">我知道了</span>
          </div>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.pagination-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}
.mobile-log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.mobile-log-title {
  margin: 8px 0 4px;
  font-size: 15px;
  color: var(--text);
}
.editor-split {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 12px;
}
.live-preview-box {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  max-height: 220px;
  overflow-y: auto;
}
.live-preview-title {
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 8px;
}
.live-preview-content {
  font-size: 13px;
  line-height: 1.75;
  color: var(--text);
}
.live-preview-content h4 {
  margin: 8px 0 4px;
  color: var(--accent);
  font-size: 14px;
}
.live-preview-content ul {
  margin: 4px 0;
  padding-left: 18px;
}
.live-preview-content p {
  margin: 4px 0;
}
.dialog-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.preview-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.preview-stage {
  display: flex;
  justify-content: center;
  padding: 18px 12px;
  border-radius: 10px;
  background: radial-gradient(circle at 50% 10%, rgba(195, 161, 104, 0.12), #090b0d 72%);
}
.preview-client-popup {
  width: 100%;
  max-width: 520px;
  border: 1px solid #7e633a;
  border-radius: 6px;
  background: #171a1d;
  color: #d1c7b7;
  box-shadow: 0 22px 64px rgba(0, 0, 0, 0.72);
  font-family: "Noto Serif SC", "Songti SC", "PingFang SC", "Microsoft YaHei", serif;
  overflow: hidden;
  transition: max-width 180ms ease;
}
.preview-client-popup.is-mobile {
  max-width: 358px;
  border-radius: 14px 14px 4px 4px;
}
.pcp-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 16px 18px 12px;
  border-bottom: 1px solid #30312c;
  background: linear-gradient(180deg, rgba(195, 161, 104, 0.08), transparent);
}
.pcp-eyebrow {
  display: block;
  font-size: 11px;
  letter-spacing: 1.8px;
  color: #c3a168;
  margin-bottom: 3px;
}
.pcp-header h3 {
  margin: 0;
  font-size: 17px;
  color: #efe5d3;
}
.pcp-close {
  color: #afa99b;
  font-size: 22px;
  line-height: 1;
}
.pcp-body {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pcp-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pcp-meta strong {
  color: #c3a168;
  font-size: 15px;
}
.pcp-meta time {
  margin-left: auto;
  color: #9e9687;
  font-size: 12px;
}
.pcp-tag {
  padding: 1px 7px;
  border: 1px solid #7e633a;
  border-radius: 2px;
  font-size: 11px;
  color: #e6dcc9;
  background: rgba(195, 161, 104, 0.1);
}
.pcp-tag.tag-map {
  border-color: #5c8a72;
  color: #cbe7d7;
}
.pcp-tag.tag-fix {
  border-color: #6b88a8;
  color: #d2e2f4;
}
.pcp-tag.tag-notice {
  border-color: #a45448;
  color: #f3cbc4;
}
.pcp-title {
  margin: 0;
  font-size: 16px;
  color: #f3ead9;
}
.pcp-summary {
  margin: 0;
  padding: 8px 12px;
  border-left: 2px solid #c3a168;
  background: rgba(195, 161, 104, 0.08);
  color: #e4d9c5;
  font-size: 13px;
  line-height: 1.6;
}
.pcp-content {
  font-size: 13.5px;
  line-height: 1.8;
  color: #d1c7b7;
}
.pcp-content h5 {
  margin: 8px 0 4px;
  color: #c3a168;
  font-size: 14px;
}
.pcp-content ul {
  margin: 4px 0;
  padding-left: 18px;
}
.pcp-content p {
  margin: 4px 0;
}
.pcp-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 18px 14px;
  border-top: 1px solid #30312c;
  background: #14171a;
}
.pcp-btn-sec,
.pcp-btn-pri {
  display: inline-flex;
  align-items: center;
  padding: 7px 16px;
  border-radius: 4px;
  font-size: 13.5px;
}
.pcp-btn-sec {
  border: 1px solid #444239;
  color: #d1c7b7;
}
.pcp-btn-pri {
  background: #c3a168;
  color: #16130e;
  font-weight: 600;
}
@media (max-width: 720px) {
  .editor-split {
    grid-template-columns: 1fr;
  }
}
</style>
