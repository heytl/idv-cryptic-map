<script setup lang="ts">
import { NButton, NModal, NSelect, NTag } from "naive-ui";
import { computed, reactive, ref, watchEffect } from "vue";
import { mediaUrl, svgUpload } from "../layoutMedia";
import {
  batchTargetKey, FULL_SLOTS, floorSlot, getVectorView, isRouteRow, ratiosMatch, slotLabel, willReplaceSlot,
  type BatchContext, type BatchRow, type ViewSlot,
} from "../svgTools";

const props = defineProps<{ rows: BatchRow[]; files: File[]; busy: string; canStop: boolean; context: BatchContext; layeredOnly?: boolean }>();
const emit = defineEmits<{ cancel: []; stop: []; layered: [files: Record<string, File>]; confirm: [rows: { index: number; target: ViewSlot }[]] }>();
const selections = reactive(new Map(props.rows.map(row => [row.index, row.target])));
const slots = computed(() => [...FULL_SLOTS, ...props.context.configuredFloors.map(floor => floorSlot(floor.id))]);
const sortedRows = [...props.rows].sort((a, b) => Number(Boolean(b.issues.length || b.willOverwrite)) -
  Number(Boolean(a.issues.length || a.willOverwrite)));
const selectedRows = computed(() => props.rows.flatMap(row => {
  const target = selections.get(row.index);
  return target ? [{ row, target }] : [];
}));
const previewIndex = ref<number>();
const preview = ref<{ sources: string[]; ratio: number }>();
watchEffect(onCleanup => {
  preview.value = undefined;
  const selected = selectedRows.value.find(({ row }) => row.index === previewIndex.value);
  if (!selected) return;
  const { target } = selected;
  const existing = getVectorView(props.context.presentation, target);
  const atTarget = selectedRows.value.filter(item => item.target === target);
  const base = atTarget.find(({ row }) => !isRouteRow(row))?.row;
  const route = atTarget.find(({ row }) => isRouteRow(row))?.row;
  const urls: string[] = [];
  function source(row?: BatchRow, key?: string) {
    if (!row) return key && mediaUrl(key);
    const url = URL.createObjectURL(svgUpload(props.files[row.index]));
    urls.push(url);
    return url;
  }
  onCleanup(() => urls.forEach(url => URL.revokeObjectURL(url)));
  const sources = [source(base, existing?.svgKey),
    source(route, base?.inspection?.role === "merged_route_map" ? undefined : existing?.routeSvgKey)];
  preview.value = { sources: sources.filter((src): src is string => Boolean(src)),
    ratio: base?.inspection?.ratio ?? (existing ? existing.logicalWidth / existing.logicalHeight : selected.row.inspection!.ratio) };
});
const baseRatios = computed(() => {
  const ratios = new Map<ViewSlot, number>();
  for (const slot of slots.value) {
    const view = getVectorView(props.context.presentation, slot);
    if (view) ratios.set(slot, view.logicalWidth / view.logicalHeight);
  }
  for (const { row, target } of selectedRows.value) {
    if (row.inspection && !isRouteRow(row)) ratios.set(target, row.inspection.ratio);
  }
  return ratios;
});
const conflicts = computed(() => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { row, target } of selectedRows.value) {
    const key = batchTargetKey(row, target);
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return duplicates;
});
const canImport = computed(() => selectedRows.value.length > 0 && conflicts.value.size === 0 &&
  selectedRows.value.every(({ row, target }) => !isRouteRow(row) || baseRatios.value.has(target)));

const canCompose = computed(() => canImport.value && selectedRows.value.every(({row, target}) =>
  row.inspection?.role === "base_map" && target.startsWith("floor:")));
function compose() {
  if (canCompose.value) emit("layered", Object.fromEntries(selectedRows.value.map(({row,target}) =>
    [target.slice(6), props.files[row.index]])));
}
const kinds = { base_map: "底图", pure_route: "路线", merged_route_map: "含底图路线" };
function options(row: BatchRow) {
  const skip = { label: "跳过", value: "skip" };
  if (!row.inspection) return [skip];
  if (row.inspection.role === "merged_route_map") return [skip, ...slots.value.map(slot => ({
    label: `作为${slotLabel(slot, props.context.configuredFloors)}底图导入（无法单独隐藏路线）`,
    value: slot,
  }))];
  return [skip, ...slots.value.map(slot => ({
    label: slotLabel(slot, props.context.configuredFloors),
    value: slot,
    disabled: isRouteRow(row) && !baseRatios.value.has(slot),
  }))];
}
function status(row: BatchRow): { label: string; type: "warning" | "success" | "default"; text?: string } {
  const target = selections.get(row.index);
  if (target && conflicts.value.has(batchTargetKey(row, target))) {
    return { label: "位置重复", type: "warning", text: "请保留其中一个文件或改选位置" };
  }
  const notes = row.issues.filter(issue => issue.code !== "duplicate_target" &&
    (target === row.target || (issue.code !== "route_reassigned" && issue.code !== "route_ratio_mismatch" && issue.code !== "orientation_mismatch")));
  const details = notes.map(issue => issue.message);
  if (target && !isRouteRow(row) && getVectorView(props.context.presentation, target)?.routes?.length)
    details.push("底图摘要变更后，关联的命名路线将在所有视图撤回，需核对新底图后恢复");
  if (target && isRouteRow(row)) {
    const baseRatio = baseRatios.value.get(target);
    if (baseRatio === undefined) return { label: "缺少底图", type: "warning", text: "请选择已配底图的位置，或先为此位置选取底图" };
    if (!ratiosMatch(row.inspection!.ratio, baseRatio) && !notes.some(issue => issue.code === "route_ratio_mismatch")) {
      details.push("与所选底图比例不一致，叠加后可能错位");
    }
  }
  if (target && willReplaceSlot(props.context, target, isRouteRow(row))) {
    details.push("将替换当前已有内容（导入后仍可撤销）");
  }
  if (details.length) return { label: target ? "请核对" : "暂不导入", type: "warning", text: details.join("。") };
  return target ? { label: "可导入", type: "success" } : { label: "跳过", type: "default" };
}
const statuses = computed(() => new Map(sortedRows.map(row => [row.index, status(row)])));
function confirm() {
  if (canImport.value) emit("confirm", selectedRows.value.map(({ row, target }) => ({ index: row.index, target })));
}
</script>

<template>
  <n-modal :show="true" preset="card" title="确认导入位置" class="svg-import-modal"
    :closable="!busy" :close-on-esc="!busy" :mask-closable="false" @update:show="show => { if (!show && !busy) emit('cancel'); }">
    <ul class="svg-import-list">
      <li v-for="row in sortedRows" :key="row.index" class="svg-import-row">
        <div class="svg-import-name">
          <strong :title="row.filename">{{ row.filename }}</strong>
          <span class="muted">{{ row.inspection ? kinds[row.inspection.role] : row.isSvg ? '无法读取' : '普通图片' }}</span>
        </div>
        <n-select :disabled="!!busy" :value="selections.get(row.index) ?? 'skip'" :options="options(row)"
          :aria-label="`${row.filename}的导入位置`"
          @update:value="value => selections.set(row.index, value === 'skip' ? null : value)" />
        <div class="svg-import-status">
          <n-tag size="small" :bordered="false" :type="statuses.get(row.index)?.type">{{ statuses.get(row.index)?.label }}</n-tag>
          <span v-if="statuses.get(row.index)?.text" class="muted">{{ statuses.get(row.index)?.text }}</span>
          <n-button v-if="selections.get(row.index)" size="tiny" @click="previewIndex = previewIndex === row.index ? undefined : row.index">
            {{ previewIndex === row.index ? '收起预览' : '预览画面' }}
          </n-button>
        </div>
        <div v-if="previewIndex === row.index && preview" class="vector-layers candidate-preview" :style="{ '--map-ratio': preview.ratio }">
          <img v-for="src in preview.sources" :key="src" :src="src" alt="" />
        </div>
      </li>
    </ul>
    <template #footer>
      <div class="dialog-actions">
        <span class="spacer"></span>
        <n-button v-if="busy && canStop" @click="emit('stop')">取消剩余</n-button>
        <n-button v-else :disabled="!!busy" @click="emit('cancel')">取消</n-button>
        <n-button v-if="canCompose || layeredOnly" :disabled="!!busy || !canCompose" @click="compose">按楼层拼版</n-button>
        <n-button v-if="!layeredOnly" type="primary" :disabled="!!busy || !canImport" @click="confirm">{{ busy || `确认上传（${selectedRows.length} 个文件）` }}</n-button>
      </div>
    </template>
  </n-modal>
</template>
