<script setup lang="ts">
import type { Layout } from "@idv-map/shared/dynamic";
import { planFloorLayout } from "@idv-map/shared/svg-layout";
import { NAlert, NButton, NCheckbox, NFormItem, NInput, NModal, NSelect, useMessage } from "naive-ui";
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import { copyLayout, directions, prepareBases, prepareRoutes, ReviewRequired, type BaseInput, type LayerCandidate } from "../layeredBatch";
import { exportLayeredRoute, exportOriginalRoute, migrateRouteProject, openLayeredRoute, toolchainFloorMap, type LayeredRouteProject } from "../routeGeometry";
import { readRouteDocument } from "../routeGeometryItems";

const props = defineProps<{ layout: Layout; initialFiles: Record<string,File>; version: number; editorVersion: number; mode: "base" | "routes"; floors: { id: string; name: string; sort: number }[] }>();
const emit = defineEmits<{ close: []; saved: [] }>();
const message = useMessage();
const old = props.layout.layeredSource;
const revision = ref(old?.origin.revision ?? "");
const archive = shallowRef<File>();
const origin = ref(old?.origin.layoutId ?? "");
const ordered = [...props.floors].sort((a,b) => a.sort - b.sort);
const selected = ref([...new Set([...(old?.floors.map(f => f.floorId) ?? []), ...ordered.filter(f => props.initialFiles[f.id]).map(f => f.id)])]);
const sourceIds = reactive<Record<string,string>>(Object.fromEntries(old?.floors.map(f => [f.floorId, f.sourceId]) ?? []));
const files = shallowRef<Record<string,File>>({ ...props.initialFiles });
const modes = reactive<BaseInput["modes"]>({ horizontal: modeFor("horizontal"), vertical: modeFor("vertical") });
function modeFor(dir: "horizontal" | "vertical") {
  return old?.directions[dir].mode ?? (props.layout.presentation?.full?.[dir] || props.layout.floorImages.full ? "manual" : "auto");
}
type Row = { file: File; name: string; id: string; raw?: Awaited<ReturnType<typeof readRouteDocument>>; opened?: LayeredRouteProject };
const rows = ref<Row[]>([]);
const projects = shallowRef<LayeredRouteProject[]>([]);
const candidate = shallowRef<LayerCandidate>();
const previews = ref<{ label: string; url: string }[]>([]);
const candidateSlot = ref(0);
const active = ref(false);
const confirmed = ref(false);
const errorText = ref("");
let generation = 0;
function clear() {
  generation++;
  candidate.value = undefined;
  confirmed.value = false;
  projects.value = [];
  for (const p of previews.value) URL.revokeObjectURL(p.url);
  previews.value = [];
  errorText.value = "";
}
const baseline = () => JSON.stringify([props.version, props.layout, props.floors]);
watch([baseline, revision, origin, archive, selected, files, modes, sourceIds, rows], clear, { deep: true, flush: "sync" });
onBeforeUnmount(clear);
async function run(fn: () => Promise<void>) {
  if (active.value) return;
  active.value = true;
  errorText.value = "";
  try { await fn(); } catch (e) { errorText.value = e instanceof Error ? e.message : "操作失败"; }
  finally { active.value = false; }
}
function pickBase(event: Event, id: string) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) files.value = { ...files.value, [id]: file };
}
async function pickRoutes(event: Event) {
  const input = event.target as HTMLInputElement;
  const list = [...(input.files ?? [])];
  input.value = "";
  if (!list.length) return;
  rows.value = [];
  await run(async () => {
    const picked: Row[] = [];
    for (const file of list) {
      if (file.size > 64 * 1024 * 1024) throw new Error("工程过大");
      if (JSON.parse(await file.text()).format === "layered-route") {
        const opened = await openLayeredRoute(file);
        picked.push({ file, name: opened.name, id: opened.binding.routeId, opened });
      } else {
        const raw = await readRouteDocument(file);
        picked.push({ file, name: raw.name, id: "", raw });
      }
    }
    rows.value = picked;
  });
}
function preview() {
  clear();
  const token = generation;
  const stamp = baseline();
  const version = props.version;
  const layout = copyLayout(props.layout);
  void run(async () => {
    if (props.editorVersion !== version) throw new Error("配置版本已变化，请重新打开布局");
    let result: LayerCandidate;
    const batch: LayeredRouteProject[] = [];
    if (props.mode === "base") {
      if (!selected.value.every(id => props.floors.some(f => f.id === id))) throw new Error("所选楼层已停用，请复核当前难度的活动楼层");
      result = await prepareBases(layout, { layoutId: origin.value.trim(), archive: archive.value, revision: revision.value.trim(), modes: { ...modes },
        floors: selected.value.map(floorId => ({ floorId, sourceId: sourceIds[floorId]?.trim() ?? "", file: files.value[floorId] })) }, stamp, version);
    } else {
      const manifest = layout.layeredSource!;
      const floorMap = toolchainFloorMap(manifest.floors);
      for (const r of rows.value) {
        let project = r.opened;
        if (!project) {
          const raw = r.raw!;
          const lock = manifest.directions[raw.direction];
          const sheet = planFloorLayout(Object.entries(floorMap).map(([sourceId, floorId]) => {
            const v = layout.presentation!.floors![floorId]!;
            return { floorId: sourceId, width: v.logicalWidth, height: v.logicalHeight };
          }), raw.direction, { gap: lock.gap, padding: lock.margin });
          if (raw.floor === "all" && lock.mode === "manual") throw new Error("人工方向缺少原面板坐标，请使用已映射工程或命名路线旧槽");
          project = await migrateRouteProject(r.file, { confirmed: true, sourceLayoutId: manifest.origin.layoutId,
            sourceRevision: manifest.origin.revision, targetLayoutId: layout.id, routeId: r.id.trim(),
            floorMap }, sheet);
        }
        batch.push({ ...project, name: r.name.trim() });
      }
      result = await prepareRoutes(layout, batch, stamp, version);
    }
    if (generation !== token || baseline() !== stamp) throw new Error("候选已过期，请重新预览");
    candidate.value = result;
    projects.value = batch;
    previews.value = result.previews.map(p => ({ label: p.label, url: URL.createObjectURL(p.blob) }));
    candidateSlot.value = 0;
  });
}
function commit() {
  const result = candidate.value;
  if (!result || !confirmed.value) return;
  const token = generation;
  void run(async () => {
    try { await result.commit(() => token === generation ? baseline() : ""); }
    catch (e) { if (e instanceof ReviewRequired) clear(); throw e; }
    message.success("已保存本次布局版本");
    emit("saved");
  });
}
function download(p: LayeredRouteProject, original: boolean) {
  void run(async () => {
    const blob = original ? await exportOriginalRoute(p) : await exportLayeredRoute(p);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    const multi = projects.value.filter(other => other.binding.routeId === p.binding.routeId).length > 1;
    const suffix = multi ? "-" + p.originalSlot.replace(":", "-") : "";
    a.download = p.binding.routeId + suffix + (original ? ".json" : ".layered.json");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}
const ready = computed(() => props.mode === "base"
  ? selected.value.length && origin.value.trim() && revision.value.trim() && selected.value.every(id => sourceIds[id]?.trim())
  : rows.value.length && rows.value.every(r => r.id.trim() && r.name.trim()));
const directionOptions = [{ value: "auto", label: "按楼层生成" }, { value: "manual", label: "保留人工版或历史回退" }];
</script>
<template>
  <n-modal :show="true" preset="card" :title="mode === 'base' ? '楼层拼版' : '批量录入分层路线'" class="svg-import-modal"
    :closable="!active" :mask-closable="false" :close-on-esc="!active" @update:show="v => !v && !active && emit('close')">
    <p>目标 #{{ layout.id }} · {{ layout.displayName }} · {{ layout.gameMapId }} / {{ layout.mode }} · v{{ version }}</p>
    <template v-if="mode === 'base'">
      <n-form-item label="工具链布局 ID"><n-input v-model:value="origin" :disabled="active" /></n-form-item>
      <n-form-item label="来源版次"><n-input v-model:value="revision" :disabled="active" /></n-form-item>
      <n-form-item label="来源包或固定工具链导出件">
        <input aria-label="来源归档" type="file" :disabled="active" @change="archive = ($event.target as HTMLInputElement).files?.[0]">
      </n-form-item>
      <p v-if="old && !archive" style="overflow-wrap:anywhere">原来源 SHA-256 {{ old.origin.sha256 }}</p>
      <n-form-item label="楼层（按选中顺序排版）"><n-select v-model:value="selected" multiple :disabled="active"
        :options="ordered.map(f => ({value:f.id,label:f.name}))" /></n-form-item>
      <div v-for="id in selected" :key="id">
        <n-form-item :label="(ordered.find(f => f.id === id)?.name ?? id) + ' · 来源楼层 ID'">
          <n-input v-model:value="sourceIds[id]" :disabled="active" placeholder="如 floor_-1" />
        </n-form-item>
        <input type="file" accept=".svg" :aria-label="id + ' SVG'" :disabled="active" @change="pickBase($event,id)">
        <span v-if="files[id]">{{ files[id].name }}</span>
        <span v-else-if="layout.presentation?.floors?.[id]">沿用现有底图</span>
      </div>
      <n-form-item v-for="d in directions" :key="d" :label="d === 'horizontal' ? '横版' : '竖版'">
        <n-select v-model:value="modes[d]" :options="directionOptions" :disabled="active" />
      </n-form-item>
    </template>
    <template v-else>
      <p>来源 {{ old?.origin.layoutId }} · {{ old?.origin.revision }} · {{ old?.floors.map(f => f.sourceId + ' → ' + f.floorId).join('，') }}</p>
      <n-form-item label="路线工程"><input type="file" multiple accept=".json" :disabled="active" @change="pickRoutes"></n-form-item>
      <div v-for="(r,i) in rows" :key="i">
        <p>{{ r.file.name }} · {{ r.raw?.id ?? r.opened?.binding.sourceLayoutId }} · {{ r.raw?.floor ?? r.opened?.originalSlot }}</p>
        <n-form-item label="目标路线 ID"><n-input v-model:value="r.id" :disabled="active || !!r.opened" /></n-form-item>
        <n-form-item label="路线名称"><n-input v-model:value="r.name" :disabled="active" /></n-form-item>
      </div>
    </template>
    <n-alert v-if="errorText" type="error">{{ errorText }}</n-alert>
    <template v-if="candidate">
      <p>{{ candidate.changes.join('，') }}</p>
      <div v-if="previews.length">
        <n-select v-model:value="candidateSlot" :options="previews.map((p,i) => ({label:p.label,value:i}))" />
        <img :src="previews[candidateSlot]?.url" style="max-width:100%;max-height:40vh" alt="候选视图" />
      </div>
      <div v-for="p in projects" :key="p.binding.routeId + p.source.sha256" class="row-actions">
        <strong>{{ p.name }} · {{ p.originalSlot }}</strong>
        <n-button :disabled="active" @click="download(p,false)">导出带映射工程</n-button>
        <n-button :disabled="active" @click="download(p,true)">导出原件</n-button>
      </div>
      <p style="overflow-wrap:anywhere">来源归档 SHA-256 {{ candidate.archiveSha }}<br>候选输入 SHA-256 {{ candidate.sourceSha }}<br>目标布局 SHA-256 {{ candidate.targetSha }}</p>
      <n-checkbox v-if="!candidate.reviewOnly" v-model:checked="confirmed" :disabled="active">确认来源、楼层映射、受影响视图，并保存此布局的当前编辑</n-checkbox>
    </template>
    <template #footer><div class="dialog-actions">
      <n-button :disabled="active" @click="emit('close')">取消</n-button>
      <n-button v-if="!candidate" :disabled="active || !ready" @click="preview">本地预览</n-button>
      <n-button v-else type="primary" :disabled="candidate.reviewOnly || active || !confirmed" @click="commit">确认并保存版本</n-button>
    </div></template>
  </n-modal>
</template>
