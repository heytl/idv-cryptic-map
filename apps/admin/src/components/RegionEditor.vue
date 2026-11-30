<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { NModal, useDialog } from 'naive-ui';
import type { PixelRect } from '@idv-map/shared';
import { adjustRect, clamp, imagePoint, normalizeRect, PointerGate, type Handle, type Point } from '../regionGeometry';
import RegionPreview from './RegionPreview.vue';

export interface RegionItem { id: string; label: string; rect?: PixelRect; reference?: string }
export interface RegionResult { imageWidth: number; imageHeight: number; regions: Record<string, PixelRect> }
const props = defineProps<{
  source: string; items: RegionItem[]; initialId?: string; title?: string;
  requiredConfirmation?: string[]; busy?: boolean; pendingSource?: boolean; square?: boolean; allowSquare?: boolean;
}>();
const emit = defineEmits<{ done: [result: RegionResult]; cancel: [] }>();
const dialog = useDialog();
const stage = ref<HTMLElement>();
const image = ref<HTMLImageElement>();
const activeId = ref(props.initialId ?? props.items[0]!.id);
const active = computed(() => props.items.find(i => i.id === activeId.value)!);
const natural = reactive({ width: 0, height: 0 });
const camera = reactive({ x: 0, y: 0, scale: 1 });
const boxes = reactive<Record<string, PixelRect>>({});
const confirmed = ref<string[]>([]);
const mode = ref<'edit' | 'pan'>('edit');
const showOthers = ref(false), showDetails = ref(false), showReference = ref(false);
const locked = ref(props.square ?? false);
const edge = ref<Handle>('move');
const step = ref(1);
const error = ref('');
const ready = ref(false);
const space = ref(false);
const dragging = ref(false);
const lens = ref<Point | null>(null);
const pointerScreen = ref<Point>({ x: 0, y: 0 });
const rect = computed(() => boxes[activeId.value]);
const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const handleNames: Record<string, string> = { nw: '左上角', n: '上边', ne: '右上角', e: '右边', se: '右下角', s: '下边', sw: '左下角', w: '左边' };
type Snapshot = { boxes: Record<string, PixelRect>; confirmed: string[]; locked: boolean };
const history = ref<Snapshot[]>([]), historyIndex = ref(0);
const snapshot = (): Snapshot => ({ boxes: JSON.parse(JSON.stringify(boxes)), confirmed: [...confirmed.value], locked: locked.value });
const initial = ref<Snapshot>();
const dirty = computed(() => props.pendingSource || (initial.value && JSON.stringify(snapshot()) !== JSON.stringify(initial.value)));
const complete = computed(() => ready.value && confirmed.value.length > 0 && !props.items.some(item =>
  !confirmed.value.includes(item.id) && (initial.value?.confirmed.includes(item.id) || JSON.stringify(boxes[item.id]) !== JSON.stringify(initial.value?.boxes[item.id]))
) && (props.requiredConfirmation ?? []).every(id => confirmed.value.includes(id)));

const currentConfirmed = computed(() => confirmed.value.includes(activeId.value));
const confirmedCount = computed(() => confirmed.value.length);
const nextUnconfirmed = computed(() => props.items.find(item => item.id !== activeId.value && !confirmed.value.includes(item.id)));
const zoomPercent = computed(() => (ready.value ? Math.round(camera.scale * 100) : 100));
const tagInside = computed(() => !rect.value || camera.y + rect.value.y * camera.scale < 36);
const statusText = computed(() => {
  if (!ready.value) return '等待图片加载';
  if (currentConfirmed.value) {
    return complete.value ? '已确认，点右上角「完成」应用（Ctrl+Z 撤销）' : '当前已确认，请继续确认其余区域';
  }
  return '拖动选区后请确认；双指/滚轮可缩放，Ctrl+Z 撤销';
});

function record() {
  const current = snapshot();
  if (JSON.stringify(current) === JSON.stringify(history.value[historyIndex.value])) return;
  history.value.splice(historyIndex.value + 1);
  history.value.push(current); historyIndex.value = history.value.length - 1;
}
function restore(s: Snapshot) {
  for (const key of Object.keys(boxes)) delete boxes[key];
  Object.assign(boxes, JSON.parse(JSON.stringify(s.boxes))); confirmed.value = [...s.confirmed]; locked.value = s.locked;
}
function undo() { if (historyIndex.value > 0) restore(history.value[--historyIndex.value]!); }
function redo() { if (historyIndex.value < history.value.length - 1) restore(history.value[++historyIndex.value]!); }
function reset() { if (initial.value) { restore(initial.value); record(); fitSelection(); } }
function changed(r: PixelRect) {
  boxes[activeId.value] = r;
  confirmed.value = confirmed.value.filter(id => id !== activeId.value);
}
function confirmCurrent() {
  if (!rect.value || !ready.value) return;
  boxes[activeId.value] = normalizeRect(rect.value, natural.width, natural.height);
  if (!confirmed.value.includes(activeId.value)) confirmed.value.push(activeId.value);
  record();
}
function done() {
  if (!complete.value || props.busy) return;
  const regions = Object.fromEntries(confirmed.value.map(id => [id, normalizeRect(boxes[id]!, natural.width, natural.height)]));
  emit('done', { imageWidth: natural.width, imageHeight: natural.height, regions });
}
const cancelDialogOpen = ref(false);
function cancel() {
  if (props.busy || cancelDialogOpen.value) return;
  if (!dirty.value) return emit('cancel');
  cancelDialogOpen.value = true;
  dialog.warning({
    title: '放弃本次修改？',
    content: '尚未应用的区域调整将丢失，已保存内容不变。',
    positiveText: '放弃修改',
    negativeText: '继续编辑',
    onPositiveClick: () => { cancelDialogOpen.value = false; emit('cancel'); },
    onNegativeClick: () => { cancelDialogOpen.value = false; },
    onClose: () => { cancelDialogOpen.value = false; },
    onMaskClick: () => { cancelDialogOpen.value = false; },
    onEsc: () => { cancelDialogOpen.value = false; },
  });
}
const fitScale = () => Math.min((stage.value!.clientWidth - 48) / natural.width, (stage.value!.clientHeight - 48) / natural.height);
function limitScale(s: number) { const fit = Math.max(0.001, fitScale()); return clamp(s, fit, Math.max(fit * 8, 2)); }
function fit(r: PixelRect) {
  if (!stage.value || !ready.value) return;
  const w = stage.value.clientWidth, h = stage.value.clientHeight;
  camera.scale = limitScale(Math.min((w - 96) / r.width, (h - 96) / r.height));
  camera.x = w / 2 - (r.x + r.width / 2) * camera.scale;
  camera.y = h / 2 - (r.y + r.height / 2) * camera.scale;
}
function fitFull() { fit({ x: 0, y: 0, width: natural.width, height: natural.height }); }
function fitSelection() { if (rect.value) fit(rect.value); }
function toggleFitView(e: MouseEvent) {
  if (!ready.value || !stage.value || (e.target as HTMLElement).closest('[data-handle]')) return;
  const fullScale = limitScale(Math.min((stage.value.clientWidth - 96) / natural.width, (stage.value.clientHeight - 96) / natural.height));
  if (Math.abs(camera.scale - fullScale) < fullScale * 0.08) fitSelection();
  else fitFull();
}
function zoom(factor: number, p?: Point) {
  if (!ready.value || !stage.value) return;
  const anchor = p ?? { x: stage.value.clientWidth / 2, y: stage.value.clientHeight / 2 };
  const point = imagePoint(anchor, camera);
  camera.scale = limitScale(camera.scale * factor);
  camera.x = anchor.x - point.x * camera.scale; camera.y = anchor.y - point.y * camera.scale;
}
function wheel(e: WheelEvent) { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.002), local(e)); }
async function select(id: string) { endGesture(); activeId.value = id; showReference.value = false; await nextTick(); fitSelection(); }
function loaded() {
  const img = image.value!;
  natural.width = img.naturalWidth; natural.height = img.naturalHeight;
  if (!natural.width || !natural.height) return;
  for (const item of props.items) {
    const size = Math.min(natural.width, natural.height) * 0.8;
    boxes[item.id] = normalizeRect(item.rect ?? (locked.value
      ? { x: (natural.width - size) / 2, y: (natural.height - size) / 2, width: size, height: size }
      : { x: natural.width * 0.1, y: natural.height * 0.1, width: natural.width * 0.8, height: natural.height * 0.8 }), natural.width, natural.height);
  }
  confirmed.value = props.items.filter(i => i.rect && !props.requiredConfirmation?.includes(i.id)).map(i => i.id);
  initial.value = snapshot(); history.value = [snapshot()]; historyIndex.value = 0;
  ready.value = true; error.value = '';
  nextTick(() => active.value.rect ? fitSelection() : fitFull());
}
function toggleSquare() {
  locked.value = !locked.value;
  if (locked.value && rect.value) {
    const r = rect.value, side = Math.min(r.width, r.height);
    changed({ x: r.x, y: r.y, width: side, height: side });
  }
  record();
}
function nudge(dx: number, dy: number, amount = step.value) {
  if (!rect.value || props.busy) return;
  changed(adjustRect(rect.value, edge.value, dx * amount, dy * amount, natural.width, natural.height, locked.value)); record();
}
function numeric(key: keyof PixelRect, event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value) || !rect.value) return;
  let next = normalizeRect({ ...rect.value, [key]: value }, natural.width, natural.height);
  if (locked.value) {
    const size = Math.min(key === 'height' ? next.height : next.width, natural.width - next.x, natural.height - next.y);
    next = { ...next, width: size, height: size };
  }
  changed(next); record();
}
function keydown(e: KeyboardEvent) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement || props.busy) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (key === 'y') {
      e.preventDefault();
      redo();
      return;
    }
  }
  const inStage = e.target instanceof Node && Boolean(stage.value?.contains(e.target));
  if (!inStage) return;
  if (e.code === 'Space') { e.preventDefault(); space.value = true; return; }
  if (e.key === 'Enter') { e.preventDefault(); confirmCurrent(); return; }
  if (e.key === '0') { e.preventDefault(); fitFull(); return; }
  if (e.key === '1') { e.preventDefault(); fitSelection(); return; }
  if (e.key === '=' || e.key === '+') { e.preventDefault(); zoom(1.25); return; }
  if (e.key === '-') { e.preventDefault(); zoom(1 / 1.25); return; }
  const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (directions[e.key]) { e.preventDefault(); nudge(...directions[e.key]!, e.shiftKey ? 10 : 1); }
}
function local(e: { clientX: number; clientY: number }): Point { const b = stage.value!.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }
const points = new Map<number, Point>(), gate = new PointerGate();
let gesture: { kind: Handle | 'pan'; start: Point; rect: PixelRect; x: number; y: number } | undefined;
let pinch: { distance: number; center: Point; image: Point; scale: number } | undefined;
function pair() { const [a, b] = [...points.values()] as [Point, Point]; return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; }
function startPointer(e: PointerEvent) {
  if (!ready.value || props.busy || (e.pointerType === 'mouse' && e.button !== 0)) return;
  stage.value!.focus({ preventScroll: true });
  stage.value!.setPointerCapture(e.pointerId);
  const p = local(e); points.set(e.pointerId, p); gate.down(e.pointerId);
  if (points.size === 2) {
    if (gesture && gesture.kind !== 'pan') record();
    gesture = undefined; dragging.value = false; lens.value = null;
    const pairState = pair(); pinch = { ...pairState, image: imagePoint(pairState.center, camera), scale: camera.scale }; return;
  }
  if (!gate.canEdit) return;
  const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined;
  gesture = { kind: mode.value === 'pan' || space.value ? 'pan' : handle ?? 'pan', start: p, rect: { ...rect.value! }, x: camera.x, y: camera.y };
}
function movePointer(e: PointerEvent) {
  if (!points.has(e.pointerId)) return;
  const p = local(e); points.set(e.pointerId, p); pointerScreen.value = p;
  if (points.size >= 2 && pinch) {
    const now = pair(); camera.scale = limitScale(pinch.scale * now.distance / pinch.distance);
    camera.x = now.center.x - pinch.image.x * camera.scale; camera.y = now.center.y - pinch.image.y * camera.scale; return;
  }
  if (!gesture || !gate.canEdit) return;
  const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
  if (Math.hypot(dx, dy) < 3) return;
  if (gesture.kind === 'pan') { camera.x = gesture.x + dx; camera.y = gesture.y + dy; return; }
  dragging.value = true;
  changed(adjustRect(gesture.rect, gesture.kind, dx / camera.scale, dy / camera.scale, natural.width, natural.height, locked.value));
  lens.value = gesture.kind === 'move' ? null : imagePoint(p, camera);
}
function endPointer(e: PointerEvent) {
  if (gesture && gesture.kind !== 'pan') record();
  points.delete(e.pointerId); gate.up(e.pointerId); gesture = undefined; pinch = undefined; dragging.value = false; lens.value = null;
  if (stage.value?.hasPointerCapture(e.pointerId)) stage.value.releasePointerCapture(e.pointerId);
}
function endGesture() { if (gesture && gesture.kind !== 'pan') record(); gesture = undefined; pinch = undefined; dragging.value = false; points.clear(); gate.clear(); lens.value = null; space.value = false; }
function boxStyle(r: PixelRect) { return { left: `${camera.x + r.x * camera.scale}px`, top: `${camera.y + r.y * camera.scale}px`, width: `${r.width * camera.scale}px`, height: `${r.height * camera.scale}px` }; }
function handleStyle(h: Handle) { return { left: h.includes('w') ? '0%' : h.includes('e') ? '100%' : '50%', top: h.includes('n') ? '0%' : h.includes('s') ? '100%' : '50%' }; }
const lensStyle = computed(() => ({ left: pointerScreen.value.x < (stage.value?.clientWidth ?? 0) / 2 ? 'auto' : '12px', right: pointerScreen.value.x < (stage.value?.clientWidth ?? 0) / 2 ? '12px' : 'auto' }));
let observer: ResizeObserver | undefined;
const viewportHeight = ref(0);
function viewportResize() { viewportHeight.value = window.visualViewport?.height ?? window.innerHeight; }
onMounted(() => {
  viewportResize();
  window.visualViewport?.addEventListener('resize', viewportResize);
  window.addEventListener('resize', viewportResize);
  window.addEventListener('blur', endGesture);
  observer = new ResizeObserver(() => { if (ready.value) fitSelection(); });
  if (stage.value) observer.observe(stage.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.visualViewport?.removeEventListener('resize', viewportResize);
  window.removeEventListener('resize', viewportResize);
  window.removeEventListener('blur', endGesture);
  endGesture();
});
</script>

<template>
  <n-modal :show="true" :mask-closable="false" :close-on-esc="false" @esc="cancel">
    <div class="region-editor" role="dialog" aria-modal="true" :aria-label="title || '选择楼层区域'" :style="{ '--editor-height': `${viewportHeight || 800}px` }" @keydown="keydown" @keyup.space="space = false">
      <header class="region-header">
        <button class="header-back" :disabled="busy" @click="cancel">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 3.5 5.5 8 10 12.5" />
          </svg>
          返回
        </button>

        <div class="region-header-center">
          <h2 class="region-title" :class="{ 'hide-on-multi-mobile': items.length > 1 }">{{ title || '选择楼层区域' }}</h2>
          <div v-if="items.length > 1" class="region-switcher">
            <select class="editor-select" :value="activeId" :disabled="busy || !ready" aria-label="当前编辑区域" @change="select(($event.target as HTMLSelectElement).value)">
              <option v-for="item in items" :key="item.id" :value="item.id">{{ item.label }} · {{ confirmed.includes(item.id) ? '已确认' : '待确认' }}</option>
            </select>
            <span class="region-progress" :class="{ done: complete }">{{ confirmedCount }}/{{ items.length }}</span>
          </div>
        </div>

        <button class="region-done-btn" :class="{ primary: complete }" :disabled="!complete || busy" @click="done">{{ busy ? '正在应用…' : '完成' }}</button>
      </header>

      <div v-if="error" role="alert" class="region-error">{{ error }} <button @click="image!.src = source">重试</button></div>

      <div class="region-body" :inert="busy">
        <div
          ref="stage"
          class="region-stage"
          tabindex="0"
          aria-label="图片编辑区：方向键微调，空格拖动图片，Enter 确认此区域，Ctrl+Z 撤销"
          :class="{ panning: mode === 'pan' || space }"
          @blur="space = false"
          @wheel="wheel"
          @dblclick="toggleFitView"
          @pointerdown.prevent="startPointer"
          @pointermove="movePointer"
          @pointerup="endPointer"
          @pointercancel="endPointer"
          @lostpointercapture="endPointer"
        >
          <img
            ref="image"
            class="region-source"
            :src="source"
            alt="待选择区域的全图"
            draggable="false"
            @load="loaded"
            @error="error = '图片加载失败，请重试'"
            :style="{ width: `${natural.width || 1}px`, height: `${natural.height || 1}px`, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }"
          />
          <template v-if="ready && rect">
            <template v-if="showOthers">
              <div v-for="item in items.filter(i => i.id !== activeId)" :key="item.id" class="other-region" :style="boxStyle(boxes[item.id]!)">{{ item.label }}</div>
            </template>
            <div class="active-region" :class="{ dragging, confirmed: currentConfirmed }" data-handle="move" :style="boxStyle(rect)">
              <div class="region-grid" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
              <span class="region-tag" :class="{ 'tag-inside': tagInside, confirmed: currentConfirmed }">{{ active.label }}</span>
              <button
                v-for="handle in handles"
                :key="handle"
                class="region-handle"
                :class="`handle-${handle}`"
                :data-handle="handle"
                :aria-label="`调整${handleNames[handle]}`"
                :style="handleStyle(handle)"
                :disabled="mode === 'pan' || busy"
                tabindex="-1"
              ><span></span></button>
            </div>
          </template>
          <div v-if="ready && rect" class="stage-metrics" aria-hidden="true">{{ Math.round(rect.width) }} × {{ Math.round(rect.height) }} px</div>
          <div v-if="!ready && !error" class="region-loading" role="status">正在加载图片…</div>
          <div v-if="lens" class="region-lens" :style="lensStyle" aria-hidden="true">
            <svg :viewBox="`${lens.x - 24} ${lens.y - 24} 48 48`"><image :href="source" :width="natural.width" :height="natural.height" /><rect v-if="rect" :x="rect.x" :y="rect.y" :width="rect.width" :height="rect.height" fill="none" stroke="#dfbc7c" stroke-width="0.5" /></svg><span>＋</span>
          </div>
        </div>

        <aside class="region-details" :class="{ expanded: showDetails }">
          <template v-if="ready && rect">
            <div class="detail-section detail-preview-section">
              <div class="region-preview-wrap">
                <RegionPreview :src="source" :width="natural.width" :height="natural.height" :rect="rect" label="当前区域预览" />
              </div>
              <div class="detail-metrics-bar">
                <strong>{{ Math.round(rect.width) }} × {{ Math.round(rect.height) }}</strong>
                <span>X {{ Math.round(rect.x) }} · Y {{ Math.round(rect.y) }}</span>
              </div>
              <button v-if="active.reference" class="detail-ref-btn" @click="showReference = !showReference">{{ showReference ? '收起旧楼层图' : '对照旧楼层图' }}</button>
              <img v-if="showReference && active.reference" :src="active.reference" class="region-reference" alt="转换前的楼层图片" />
            </div>

            <div class="detail-section detail-nudge-layout">
              <div class="nudge-controls">
                <label class="detail-field">
                  <span>调整对象</span>
                  <select v-model="edge" class="editor-select" aria-label="调整对象">
                    <option value="move">整体</option>
                    <option value="n">上边</option>
                    <option value="s">下边</option>
                    <option value="w">左边</option>
                    <option value="e">右边</option>
                  </select>
                </label>
                <label class="detail-field">
                  <span>每次调整</span>
                  <select v-model.number="step" class="editor-select" aria-label="每次调整">
                    <option :value="1">1 像素</option>
                    <option :value="10">10 像素</option>
                  </select>
                </label>
                <button v-if="allowSquare" class="ratio-lock-btn" :aria-pressed="locked" @click="toggleSquare">{{ locked ? '已锁定 1:1' : '自由比例' }}</button>
              </div>

              <div class="region-nudge">
                <button class="nudge-up" aria-label="向上微调" @click="nudge(0, -1)">↑</button>
                <button class="nudge-left" aria-label="向左微调" @click="nudge(-1, 0)">←</button>
                <span class="nudge-center" aria-hidden="true">{{ step }}px</span>
                <button class="nudge-right" aria-label="向右微调" @click="nudge(1, 0)">→</button>
                <button class="nudge-down" aria-label="向下微调" @click="nudge(0, 1)">↓</button>
              </div>
            </div>

            <details class="coords-details">
              <summary>精确坐标（原图像素）</summary>
              <div class="coords-grid">
                <label v-for="field in (['x', 'y', 'width', 'height'] as const)" :key="field" class="coord-field">
                  <span>{{ { x: '左侧 X', y: '顶部 Y', width: '宽度', height: '高度' }[field] }}</span>
                  <input type="number" :aria-label="field" :value="Math.round(rect[field])" @change="numeric(field, $event)" />
                </label>
              </div>
            </details>
          </template>
        </aside>
      </div>

      <footer class="region-footer" :inert="busy">
        <div class="region-tools">
          <div class="tool-group" role="group" aria-label="交互模式">
            <button :aria-pressed="mode === 'edit'" @click="mode = 'edit'">调整区域</button>
            <button :aria-pressed="mode === 'pan'" @click="mode = 'pan'">移动图片</button>
          </div>
          <div class="tool-group" role="group" aria-label="画布缩放">
            <button aria-label="缩小图片" @click="zoom(1 / 1.3)">−</button>
            <span class="zoom-readout" aria-hidden="true">{{ zoomPercent }}%</span>
            <button aria-label="放大图片" @click="zoom(1.3)">＋</button>
            <button @click="fitFull">查看全图</button>
            <button @click="fitSelection">放大选区</button>
          </div>
          <div class="tool-group" role="group" aria-label="编辑历史">
            <button :disabled="historyIndex === 0 || busy" @click="undo">撤销</button>
            <button :disabled="historyIndex === history.length - 1 || busy" @click="redo">重做</button>
            <button :disabled="!ready || busy" @click="reset">重置</button>
          </div>
          <div v-if="items.length > 1" class="tool-group">
            <button :aria-pressed="showOthers" @click="showOthers = !showOthers">显示其他楼层</button>
          </div>
        </div>

        <div class="region-confirm">
          <button class="details-toggle" :aria-expanded="showDetails" @click="showDetails = !showDetails">{{ showDetails ? '收起精调' : '精确调整' }}</button>
          <span class="confirm-status" role="status">{{ statusText }}</span>
          <div class="confirm-actions">
            <button v-if="currentConfirmed && nextUnconfirmed" class="next-region-btn" :disabled="busy" @click="select(nextUnconfirmed.id)">前往「{{ nextUnconfirmed.label }}」</button>
            <button class="confirm-btn" :class="{ primary: !currentConfirmed, confirmed: currentConfirmed }" :disabled="!ready || busy" @click="confirmCurrent">确认此区域</button>
          </div>
        </div>
      </footer>
    </div>
  </n-modal>
</template>

<style scoped>
.region-editor {
  width: min(1240px, 96vw);
  height: min(880px, calc(var(--editor-height) - 28px));
  display: flex;
  flex-direction: column;
  background: var(--bg-sidebar);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
}

.region-editor button,
.region-editor select,
.region-editor input {
  font: inherit;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--panel-raised);
  transition: background-color var(--motion-fast), border-color var(--motion-fast), color var(--motion-fast), opacity var(--motion-fast), box-shadow var(--motion-fast);
}

.region-editor button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 36px;
  min-width: 36px;
  padding: 0 12px;
  cursor: pointer;
  touch-action: manipulation;
  white-space: nowrap;
}

.region-editor button:hover:not(:disabled) {
  border-color: #525d70;
  background: var(--panel-soft);
}

.region-editor button:disabled {
  opacity: 0.42;
  cursor: default;
}

.region-editor button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
  font-weight: 620;
}

.region-editor button.primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.region-editor button.confirmed {
  background: rgba(82, 183, 136, 0.14);
  border-color: rgba(82, 183, 136, 0.48);
  color: #8fd9b5;
}

.region-editor button[aria-pressed="true"] {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: #f4dca8;
}

.region-editor button[aria-pressed="true"]:hover:not(:disabled) {
  background: rgba(207, 167, 98, 0.20);
  border-color: var(--accent-hover);
}

.region-editor :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.editor-select {
  height: 36px;
  padding: 0 30px 0 11px;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%23bab3a5' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5l3 3 3-3'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  cursor: pointer;
}

.editor-select option {
  background: var(--panel);
  color: var(--text);
}

/* Header */
.region-header {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--panel);
  border-bottom: 1px solid var(--border);
}

.header-back {
  padding-left: 10px;
}

.region-header-center {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-width: 0;
}

.region-title {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 640;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.region-switcher {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.region-switcher .editor-select {
  min-width: 0;
  max-width: 100%;
}

.region-progress {
  flex: 0 0 auto;
  color: var(--text-dim);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.region-progress.done {
  color: var(--success);
  font-weight: 600;
}

.region-done-btn {
  min-width: 74px;
}

/* Stage & Canvas */
.region-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.region-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  overflow: hidden;
  background:
    radial-gradient(circle at 50% 45%, #11151b 0%, #090b0e 78%);
  touch-action: none;
  user-select: none;
  cursor: grab;
}

.region-source {
  position: absolute;
  top: 0;
  left: 0;
  max-width: none;
  max-height: none;
  transform-origin: 0 0;
  pointer-events: none;
}

.active-region {
  position: absolute;
  border: 2px solid var(--accent-hover);
  box-shadow: 0 0 0 99999px rgba(8, 10, 13, 0.66);
  box-sizing: border-box;
  cursor: move;
}

.active-region.confirmed {
  border-color: #7ccca3;
}

.panning .active-region {
  cursor: grab;
}

.panning .region-handle {
  pointer-events: none;
}

.region-grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.14;
  transition: opacity var(--motion-fast);
}

.active-region.dragging .region-grid {
  opacity: 0.36;
}

.region-grid span {
  position: absolute;
  background: rgba(240, 236, 227, 0.85);
}

.region-grid span:nth-child(1) { top: 33.33%; left: 0; right: 0; height: 1px; }
.region-grid span:nth-child(2) { top: 66.66%; left: 0; right: 0; height: 1px; }
.region-grid span:nth-child(3) { left: 33.33%; top: 0; bottom: 0; width: 1px; }
.region-grid span:nth-child(4) { left: 66.66%; top: 0; bottom: 0; width: 1px; }

.region-tag {
  position: absolute;
  top: -30px;
  left: -2px;
  padding: 2px 9px;
  border: 1px solid var(--accent-border);
  border-radius: 6px;
  background: rgba(24, 21, 15, 0.92);
  color: #f4dca8;
  font-size: var(--text-sm);
  font-weight: 560;
  line-height: 1.45;
  white-space: nowrap;
  pointer-events: none;
}

.region-tag.tag-inside {
  top: 8px;
  left: 8px;
}

.region-tag.confirmed {
  border-color: rgba(82, 183, 136, 0.55);
  background: rgba(16, 28, 22, 0.92);
  color: #9de2bf;
}

.region-editor .region-handle {
  position: absolute;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  transform: translate(-50%, -50%);
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 0;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}

.region-editor .region-handle:hover:not(:disabled) {
  background: transparent;
}

.region-handle span {
  display: block;
  width: 12px;
  height: 12px;
  margin: auto;
  border: 2px solid #f7f3eb;
  background: var(--accent);
  border-radius: 3px;
  pointer-events: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
  transition: transform var(--motion-fast), background-color var(--motion-fast);
}

.region-handle:hover span {
  transform: scale(1.15);
  background: var(--accent-hover);
}

.handle-n span,
.handle-s span {
  width: 24px;
  height: 6px;
  border-radius: 3px;
}

.handle-e span,
.handle-w span {
  width: 6px;
  height: 24px;
  border-radius: 3px;
}

.handle-n, .handle-s { cursor: ns-resize !important; }
.handle-e, .handle-w { cursor: ew-resize !important; }
.handle-nw, .handle-se { cursor: nwse-resize !important; }
.handle-ne, .handle-sw { cursor: nesw-resize !important; }

.other-region {
  position: absolute;
  border: 1px dashed rgba(223, 188, 124, 0.55);
  background: rgba(207, 167, 98, 0.05);
  color: #f4dca8;
  font-size: var(--text-sm);
  padding: 2px 7px;
  pointer-events: none;
}

.stage-metrics {
  position: absolute;
  right: 12px;
  bottom: 10px;
  padding: 3px 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: rgba(14, 16, 19, 0.84);
  color: var(--text-dim);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.region-loading {
  position: absolute;
  inset: 45% 0 auto;
  text-align: center;
  color: var(--text-dim);
  font-size: var(--text-body);
}

.region-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 16px;
  color: #f2a29d;
  font-size: var(--text-sm);
  background: rgba(224, 108, 101, 0.12);
  border-bottom: 1px solid rgba(224, 108, 101, 0.25);
}

.region-lens {
  position: absolute;
  top: 12px;
  width: 120px;
  height: 120px;
  border: 2px solid var(--accent-hover);
  border-radius: 12px;
  overflow: hidden;
  pointer-events: none;
  background: #080a0d;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
}

.region-lens svg { width: 100%; height: 100%; }
.region-lens span { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); color: #f4dca8; }

/* Right Inspector Panel */
.region-details {
  flex: 0 0 280px;
  overflow-y: auto;
  padding: 14px;
  background: var(--bg-sidebar);
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: var(--text-sm);
  color: var(--text-dim);
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.detail-section + .detail-section,
.coords-details {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.region-preview-wrap {
  height: 138px;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #080a0d;
}

.detail-metrics-bar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}

.detail-metrics-bar strong {
  color: var(--text);
  font-weight: 620;
}

.detail-metrics-bar span {
  color: var(--muted);
}

.detail-ref-btn {
  width: 100%;
}

.region-reference {
  max-width: 100%;
  max-height: 220px;
  object-fit: contain;
  border-radius: 8px;
  border: 1px solid var(--border);
}

.nudge-controls {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.detail-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.detail-field > span {
  color: var(--text-dim);
  white-space: nowrap;
}

.detail-field .editor-select {
  width: 126px;
}

.ratio-lock-btn {
  width: 100%;
}

.region-nudge {
  display: grid;
  grid-template-columns: repeat(3, 40px);
  grid-template-rows: repeat(3, 40px);
  gap: 5px;
  justify-content: center;
  margin-top: 2px;
}

.region-nudge button {
  min-width: 40px;
  min-height: 40px;
  padding: 0;
  font-size: 15px;
}

.nudge-up { grid-column: 2; grid-row: 1; }
.nudge-left { grid-column: 1; grid-row: 2; }
.nudge-center {
  grid-column: 2;
  grid-row: 2;
  display: grid;
  place-items: center;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
.nudge-right { grid-column: 3; grid-row: 2; }
.nudge-down { grid-column: 2; grid-row: 3; }

.coords-details summary {
  cursor: pointer;
  padding: 4px 0;
  color: var(--text);
  font-weight: 560;
  user-select: none;
}

.coords-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 10px;
}

.coord-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.coord-field span {
  color: var(--muted);
  font-size: var(--text-sm);
}

.coord-field input {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 9px;
}

/* Footer Toolbar & Confirm Bar */
.region-footer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 16px 12px;
  background: var(--panel);
  border-top: 1px solid var(--border);
}

.region-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tool-group {
  display: inline-flex;
  align-items: stretch;
  flex-shrink: 0;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: var(--panel-raised);
  overflow: hidden;
}

.region-editor .tool-group button {
  min-height: 36px;
  min-width: 36px;
  padding: 0 11px;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.region-editor .tool-group > * + * {
  border-left: 1px solid var(--border);
}

.zoom-readout {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 52px;
  padding: 0 8px;
  color: var(--text-dim);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  user-select: none;
}

.region-confirm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.confirm-status {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--text-dim);
  font-size: var(--text-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.confirm-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.confirm-btn {
  min-width: 104px;
}

.details-toggle {
  display: none;
}

/* Mobile Portrait (<= 719px) */
@media (max-width: 719px) {
  .region-editor {
    width: 100vw;
    height: var(--editor-height);
    border: 0;
    border-radius: 0;
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
  }

  .region-header {
    padding: 8px 10px;
    gap: 8px;
  }

  .hide-on-multi-mobile {
    display: none;
  }

  .region-header-center {
    justify-content: stretch;
  }

  .region-switcher {
    width: 100%;
  }

  .region-switcher .editor-select {
    flex: 1 1 0;
  }

  .region-editor button {
    min-height: 40px;
    min-width: 40px;
    padding: 0 11px;
  }

  .editor-select {
    height: 40px;
  }

  .region-body {
    flex-direction: column;
  }

  .region-stage {
    flex: 1 1 160px;
    min-height: 150px;
  }

  .stage-metrics {
    right: 8px;
    bottom: 8px;
  }

  .region-details {
    display: none;
    flex: 0 0 auto;
    width: 100%;
    max-height: min(44%, 268px);
    border-left: 0;
    border-top: 1px solid var(--border);
    padding: 10px 12px;
    gap: 10px;
  }

  .region-details.expanded {
    display: flex;
  }

  .detail-preview-section .region-preview-wrap,
  .detail-preview-section .detail-metrics-bar {
    display: none;
  }

  .detail-preview-section:empty {
    display: none;
  }

  .detail-nudge-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px 12px;
    padding-top: 0 !important;
    border-top: 0 !important;
  }

  .nudge-controls {
    min-width: 0;
    gap: 8px;
  }

  .detail-field {
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
  }

  .detail-field .editor-select {
    width: 100%;
  }

  .region-nudge {
    grid-template-columns: repeat(3, 40px);
    grid-template-rows: repeat(3, 40px);
    gap: 4px;
    margin-top: 0;
  }

  .coords-details {
    padding-top: 10px;
  }

  .region-details select,
  .region-details input {
    font-size: 16px;
  }

  .region-footer {
    padding: 8px 10px 10px;
    gap: 8px;
  }

  .region-tools {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    gap: 6px;
    padding-bottom: 1px;
  }

  .region-tools::-webkit-scrollbar {
    display: none;
  }

  .region-editor .tool-group button {
    min-height: 38px;
    min-width: 38px;
    padding: 0 10px;
  }

  .region-confirm {
    flex-wrap: wrap;
    gap: 6px 8px;
  }

  .confirm-status {
    order: -1;
    flex-basis: 100%;
  }

  .details-toggle {
    display: inline-flex;
    flex-shrink: 0;
  }

  .confirm-actions {
    margin-left: auto;
  }
}

/* Compact Landscape (height <= 500px, covers 844x390 & 667x375) */
@media (max-height: 500px) {
  .region-editor {
    width: 100vw;
    height: var(--editor-height);
    border: 0;
    border-radius: 0;
  }

  .region-header {
    padding: 6px 10px;
    gap: 8px;
  }

  .region-editor button {
    min-height: 36px;
    min-width: 36px;
  }

  .editor-select {
    height: 36px;
  }

  .hide-on-multi-mobile {
    display: block;
  }

  .region-header-center {
    justify-content: center;
  }

  .region-switcher {
    width: auto;
  }

  .region-body {
    flex-direction: row;
  }

  .region-stage {
    flex: 1 1 0;
    min-height: 0;
  }

  .region-details {
    display: none;
    flex: 0 0 264px;
    max-height: none;
    border-top: 0;
    border-left: 1px solid var(--border);
    padding: 10px;
  }

  .region-details.expanded {
    display: flex;
  }

  .detail-preview-section .region-preview-wrap {
    display: none;
  }

  .detail-nudge-layout {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }

  .detail-field {
    flex-direction: row;
    align-items: center;
  }

  .detail-field .editor-select {
    width: 118px;
  }

  .region-footer {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
  }

  .region-tools {
    flex: 1 1 0;
    min-width: 0;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .region-tools::-webkit-scrollbar {
    display: none;
  }

  .region-confirm {
    flex: 0 0 auto;
    flex-wrap: nowrap;
  }

  .confirm-status {
    display: none;
  }

  .details-toggle {
    display: inline-flex;
  }
}
</style>
