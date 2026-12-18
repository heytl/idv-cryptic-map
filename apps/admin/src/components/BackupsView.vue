<script setup lang="ts">
import { onMounted, ref } from "vue";
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NPopconfirm,
  NSpace,
  NSpin,
  useMessage,
} from "naive-ui";
import { request } from "../api-v2";
import { restoreBackupV2, storeV2 } from "../store-v2";

const backups = ref<{ key: string; uploaded: string }[]>([]);
const error = ref("");
const loading = ref(false);
const message = useMessage();

async function load() {
  loading.value = true;
  error.value = "";
  try {
    backups.value = (await request<{ backups: typeof backups.value }>("/api/admin/v4/backups")).backups;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "备份列表加载失败";
  } finally {
    loading.value = false;
  }
}

function uploadedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

async function restore(key: string) {
  error.value = "";
  const err = await restoreBackupV2(key);
  if (err) {
    error.value = err;
    return;
  }
  await load();
  message.success("已恢复为新版本");
}

onMounted(load);
</script>

<template>
  <section class="admin-page">
    <n-card class="surface-card" :bordered="false">
      <template #header>
        <div class="card-title-row">
          <div>
            <h2>历史版本</h2>
            <p>恢复会创建一个新版本，当前内容会先自动备份。</p>
          </div>
          <n-space align="center" :size="12">
            <span class="stats-panel-count">{{ backups.length }} 个备份</span>
            <n-button :loading="loading" :disabled="storeV2.restoring" @click="load">刷新列表</n-button>
          </n-space>
        </div>
      </template>

      <n-alert type="info" :show-icon="true">
        恢复历史存档会立即生效并更新正式手册（不会改变访问统计，也不会复用已移除的布局编号）；系统会先自动备份当前内容。
      </n-alert>
      <n-alert v-if="storeV2.dirty" type="warning" :show-icon="true" style="margin-top: 12px">
        有未保存的内容。请先保存或刷新撤销修改，再恢复历史版本。
      </n-alert>
      <n-alert v-if="error" type="error" :show-icon="true" style="margin-top: 12px">{{ error }}</n-alert>

      <n-spin :show="loading || storeV2.restoring">
        <div v-if="backups.length" class="backup-list">
          <article v-for="item in backups" :key="item.key" class="backup-row">
            <div class="backup-meta">
              <div class="backup-title-row">
                <strong :title="item.key">{{
                  item.key.includes("baseline")
                    ? "版本升级初始存档"
                    : /snapshot-v(\d+)/.test(item.key)
                      ? `第 ${item.key.match(/snapshot-v(\d+)/)?.[1]} 版自动存档`
                      : "历史存档"
                }}</strong>
                <span class="backup-kind">· {{ item.key.includes("baseline") ? "升级基线" : item.key.startsWith("backups-v3/") ? "早期存档" : "自动存档" }}</span>
              </div>
              <span class="backup-time">备份时间：{{ uploadedAt(item.uploaded) }}</span>
            </div>
            <n-popconfirm
              positive-text="立即恢复并上线"
              negative-text="取消"
              :disabled="storeV2.dirty || storeV2.saving || storeV2.restoring"
              @positive-click="restore(item.key)"
            >
              <template #trigger>
                <n-button type="primary" secondary :disabled="storeV2.dirty || storeV2.saving || storeV2.restoring">恢复</n-button>
              </template>
              确定将此历史存档立即恢复为当前正式版本？确认后将立刻更新正式手册，系统会先自动备份现有内容。
            </n-popconfirm>
          </article>
        </div>
        <n-empty v-else-if="!loading" description="暂无历史备份，首次保存后生成" />
      </n-spin>
    </n-card>
  </section>
</template>
