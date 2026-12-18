<script setup lang="ts">
import type { Layout } from "@idv-map/shared/dynamic";
import { computed, ref, shallowRef, watch, onBeforeUnmount } from "vue";
import { NButton, NFormItem, NInput, NModal, NPopconfirm, useMessage } from "naive-ui";
import { parseProject, prepareRoute, setWithdrawn } from "../routeProject";
import { getVectorView, type ViewSlot } from "../svgTools";

const props = defineProps<{ layout: Layout; slot: ViewSlot; label: string; version: number }>();
const emit = defineEmits<{ close: []; changed: []; batch: []; busy: [value: string] }>();
const view = computed(() => getVectorView(props.layout.presentation, props.slot));
const message = useMessage();
const project = shallowRef<Awaited<ReturnType<typeof parseProject>>>();
const candidate = shallowRef<Awaited<ReturnType<typeof prepareRoute>>>();
const previewUrl = ref("");
const routeId = ref("");
const name = ref("");
const active = ref(false);
function clear() {
  candidate.value = undefined;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
}
watch([routeId, name, () => props.version, () => JSON.stringify(props.layout.presentation), () => props.layout.mode], clear, { flush: "sync" });
onBeforeUnmount(clear);
async function run(label: string, work: () => Promise<void>) {
  if (active.value) return;
  emit("busy", label);
  active.value = true;
  try { await work(); } catch (err) { message.error(err instanceof Error ? err.message : "操作失败，请重试"); }
  finally { active.value = false; emit("busy", ""); }
}
function pick(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  clear();
  project.value = undefined;
  void run("读取路线工程", async () => {
    project.value = await parseProject(file);
    if (!routeId.value) name.value = project.value.name;
  });
}
function preview() {
  clear();
  void run("生成本地预览", async () => {
    candidate.value = await prepareRoute(props.layout, props.slot, props.version, project.value!, routeId.value.trim(), name.value.trim());
    previewUrl.value = URL.createObjectURL(candidate.value.preview);
  });
}
function confirm() {
  void run("正在应用路线", async () => {
    await candidate.value!.apply(props.layout, () => props.version);
    emit("changed");
    clear();
    message.success("路线已应用到布局草稿");
  });
}
function changeState(id: string, withdraw: boolean) {
  void run("更新路线状态", async () => {
    await setWithdrawn(props.layout, id, withdraw, () => props.version);
    emit("changed");
  });
}
</script>
<template>
  <n-modal :show="true" preset="card" :title="`命名路线 · ${label}`" class="svg-import-modal" :mask-closable="false"
    :closable="!active" :close-on-esc="!active" @update:show="v => !v && !active && emit('close')">
    <n-button v-if="layout.layeredSource" :disabled="active" @click="emit('batch')">批量录入分层路线</n-button>
    <div v-if="view?.routeSvgKey">默认路线（旧槽）</div>
    <div v-for="r in view?.routes" :key="r.routeId" class="row-actions">
      <strong>{{ r.name }}</strong><span>{{ r.routeId }} {{ r.deletedAt ? '已撤回' : '' }}</span>
      <n-button size="small" :disabled="active" @click="routeId = r.routeId; name = r.name">替换</n-button>
      <n-popconfirm @positive-click="changeState(r.routeId, !r.deletedAt)">
        <template #trigger><n-button size="small" :disabled="active">{{ r.deletedAt ? '恢复' : '撤回' }}</n-button></template>
        {{ r.deletedAt ? '恢复' : '撤回' }}所有视图中的「{{ r.name }}」？
      </n-popconfirm>
    </div>
    <n-form-item label="工具链路线工程"><input type="file" accept=".json" :disabled="active" @change="pick"></n-form-item>
    <template v-if="project">
      <n-form-item label="路线 ID"><n-input v-model:value="routeId" :disabled="active" placeholder="稳定 ID，如 north" /></n-form-item>
      <n-form-item label="路线名称"><n-input v-model:value="name" :disabled="active" /></n-form-item>
      <p>来源 {{ project.id }} · {{ project.floor }} · {{ project.direction }} → 站点布局 #{{ layout.id }} · {{ label }}（{{ slot }}）</p>
      <template v-if="candidate">
        <p v-if="view?.routes?.some(r => r.routeId === routeId.trim() && r.name !== name.trim())">确认后，同一路线的所有视图将统一使用「{{ name.trim() }}」。</p>
        <p style="overflow-wrap:anywhere">底图 SHA-256 {{ candidate.binding.baseSha256 }} · viewBox {{ candidate.binding.viewBox }}</p>
        <img :src="previewUrl" style="max-width:100%;max-height:42vh" alt="当前底图与候选路线合成预览" />
      </template>
    </template>
    <template #footer><div class="dialog-actions">
      <n-button :disabled="active" @click="emit('close')">关闭</n-button>
      <n-button v-if="!candidate" :disabled="active || !project || !routeId.trim() || !name.trim()" @click="preview">本地预览</n-button>
      <n-button v-else type="primary" :disabled="active" @click="confirm">确认绑定并{{ view?.routes?.some(r => r.routeId === routeId.trim()) ? '替换' : '追加' }}</n-button>
    </div></template>
  </n-modal>
</template>
