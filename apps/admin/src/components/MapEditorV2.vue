<script setup lang="ts">
import {
  allowedEntranceTypes,
  entranceFilterFor,
  layoutPublicationIssues,
  deriveOfficialLayoutPath,
  officialIdentityFromSourceId,
  officialLayoutScope,
  officialLayoutPath,
  validOfficialNumber,
  type EntranceV2,
  type EntranceType,
  type FloorType,
  type GameMode,
  type Layout,
  type RegionFloor,
  type PixelRect,
} from "@idv-map/shared/dynamic";
import {
  NAlert,
  NButton,
  NCollapse,
  NCollapseItem,
  NDropdown,
  NFormItem,
  NImage,
  NInput,
  NModal,
  NPopconfirm,
  NProgress,
  NSelect,
  NSwitch,
  NTag,
  useDialog,
  useMessage,
} from "naive-ui";
import { computed, defineAsyncComponent, reactive, ref, onBeforeUnmount } from "vue";
import { uploadImageV2 } from "../api-v2";
import { fileToWebp, makeThumb } from "../imageTools";
import { fetchMedia, mediaUrl, svgUpload, vectorGeometry } from "../layoutMedia";
import { floorSlot, FULL_SLOTS, fullSlotLabel, getVectorView, hasVectorViews, isSvgFile, otherFullSlot, rasterizeEntranceSvg, type ViewSlot } from "../svgTools";
import { useVectorMedia } from "../useVectorMedia";
import CropSingle from "./CropSingle.vue";
import RegionEditor, { type RegionItem, type RegionResult } from "./RegionEditor.vue";
import RegionPreview from "./RegionPreview.vue";
import SvgImportModal from "./SvgImportModal.vue";

import VectorLayers from "./VectorLayers.vue";
import VectorPreviewModal from "./VectorPreviewModal.vue";
import { storeV2 } from "../store-v2";
import { officialCatalogWarning, officialDifficulties } from "../officialLayoutCatalog";

const LayeredBatchModal = defineAsyncComponent(() => import("./LayeredBatchModal.vue"));
const layeredFiles = ref<Record<string, File>>({});
const layeredMode = ref<"base" | "routes">();
const editorVersion = storeV2.version;
const NamedRouteModal = defineAsyncComponent(() => import("./NamedRouteModal.vue"));

const props = defineProps<{ map: Layout; isNew?: boolean }>();
const emit = defineEmits<{ apply: [map: Layout]; cancel: [] }>();
const message = useMessage();
const dialog = useDialog();
// props 来自 Vue reactive store，structuredClone 不能复制 Proxy；先转成普通 JSON 数据。
const cloneMap = (map: Layout): Layout =>
  JSON.parse(JSON.stringify(map)) as Layout;
const draft = reactive<Layout>(cloneMap(props.map));
const originalOfficial = draft.officialLayoutId ?? draft.officialNumber ?? "";
const officialInput = ref(originalOfficial);
const editingOfficial = ref(!!originalOfficial);
const definitions = computed(() => ({ gameMaps: storeV2.gameMaps, difficulties: storeV2.difficulties }));
const officialScope = computed(() => officialLayoutScope(draft.gameMapId, draft.mode, definitions.value));
const sourceIdentity = computed(() => officialIdentityFromSourceId(officialInput.value));
const officialError = computed(() => {
  if (!editingOfficial.value) return "";
  if (!officialScope.value) return "请先在地图管理和难度字典设置官方赛季与难度码";
  const source = sourceIdentity.value;
  if (source) {
    if (source.season === officialScope.value.season && source.difficulty === officialScope.value.difficulty) return "";
    const mode = officialDifficulties.find(option => option.value === source.difficulty)?.label;
    return `编号 ${officialInput.value} 属于 ${source.season} / ${mode}，与当前布局的赛季或难度不符`;
  }
  return validOfficialNumber(officialInput.value) ? "" : "请输入无前导零的局内序号，或可识别的 6 位完整布局号";
});
const officialIdentity = computed(() =>
  editingOfficial.value && officialScope.value && !officialError.value
    ? { ...officialScope.value, number: sourceIdentity.value?.number ?? officialInput.value } : undefined);
const officialPath = computed(() => officialIdentity.value ? officialLayoutPath(officialIdentity.value) : "");
const officialConflict = computed(() => {
  const official = officialIdentity.value;
  if (!official) return "";
  const owner = storeV2.maps.find(layout => layout.id !== draft.id && !layout.deletedAt &&
    !storeV2.gameMaps.some(map => map.id === layout.gameMapId && (map.deletedAt || map.purgedAt)) &&
    (deriveOfficialLayoutPath(layout, definitions.value) === officialPath.value ||
      (sourceIdentity.value && layout.officialLayoutId === officialInput.value)));
  return owner ? `官方短链 ${officialPath.value} 冲突：已由布局 #${owner.id}「${owner.displayName}」占用` : "";
});
const officialWarning = computed(() =>
  officialIdentity.value ? officialCatalogWarning(officialIdentity.value) : "");
function startOfficialBinding() {
  officialInput.value = "";
  editingOfficial.value = true;
}
const initialSnapshot = JSON.stringify(draft);
const isDirty = computed(() => JSON.stringify(draft) !== initialSnapshot ||
  editingOfficial.value !== !!originalOfficial ||
  (editingOfficial.value && officialInput.value !== originalOfficial));
const nameCustomized = ref(!props.isNew && Boolean(draft.name.trim()));
// A first publication can finish while this editor holds an older draft.
const modeLocked = computed(() => draft.modeLocked || props.map.modeLocked);
const busy = ref("");
const previewFloor = ref<FloorType | null>(null);
const regionJob = ref<{ source: string; candidate?: Blob; initialId?: string; items: RegionItem[]; required: string[] } | null>(null);
function closeRegions() {
  if (regionJob.value?.candidate) URL.revokeObjectURL(regionJob.value.source);
  regionJob.value = null;
}
onBeforeUnmount(closeRegions);
const recrop = ref<
  | {
      target: "floor";
      floor: FloorType;
      label: string;
      currentSrc?: string;
      fullSrc?: string;
      initialFull?: boolean;
    }
  | {
      target: "entrance";
      entranceIndex: number;
      label: string;
      currentSrc?: string;
      fullSrc?: string;
      initialFull?: boolean;
    }
  | null
>(null);

const gameMap = computed(() => storeV2.gameMaps.find(m => m.id === draft.gameMapId));
const modeOptions = computed(() => gameMap.value?.difficulties.filter(d => !d.deletedAt).map(d => ({ value: d.difficultyId, label: storeV2.difficulties.find(v => v.id === d.difficultyId)?.name ?? d.difficultyId })) ?? []);
const configuredFloors = computed(() => gameMap.value?.difficulties.find(d => d.difficultyId === draft.mode)?.floors.filter(f => !f.deletedAt) ?? []);
const floorSlots = computed(() => [...new Set(['full', ...[...configuredFloors.value].sort((a,b) => a.sort-b.sort).map(f=>f.id), ...Object.keys(draft.floorImages), ...Object.keys(draft.floorRegions?.regions ?? {}), ...Object.keys(draft.presentation?.floors ?? {})])]);
const floorLabels = computed<Record<string,string>>(() => Object.fromEntries([['full','全图'], ...(gameMap.value?.difficulties.flatMap(d => d.floors.map(f => [f.id,f.name])) ?? []), ...configuredFloors.value.map(f=>[f.id,f.name])]));
const floorOrigins = reactive<Record<string,string>>(Object.fromEntries(configuredFloors.value.map(f => [f.id,f.name])));
const floorConflicts = computed(() => configuredFloors.value.filter(f => (draft.floorImages[f.id] || draft.floorRegions?.regions[f.id] || draft.presentation?.floors?.[f.id]) && floorOrigins[f.id] && floorOrigins[f.id] !== f.name));
function confirmFloorReuse() { for (const f of floorConflicts.value) floorOrigins[f.id] = f.name; }
const entryLabels = computed<Record<string,string>>(() => Object.fromEntries(storeV2.entranceTypes.map(e=>[e.id,e.name])));
const entryDefinition = (id:string) => entranceFilterFor(gameMap.value, draft.mode, id);
const filterOptions = (id:string) => entryDefinition(id)?.filterOptions.filter(f=>!f.deletedAt && (!f.archived || draft.entrances.some(e=>e.type===id && e.filterValue===f.id))).sort((a,b)=>a.sort-b.sort).map(f=>({label:f.name,value:f.id})) ?? [];
const activeEntrances = computed(() => draft.entrances.flatMap((entrance,index)=>entrance.deletedAt?[]:[{entrance,index}]));
const issues = computed(() => {
  const result = layoutPublicationIssues(draft, gameMap.value);
  for (const id of floorSlots.value) if (id !== 'full' && !configuredFloors.value.some(f => f.id === id)) result.push(`${floorLabels.value[id] ?? id}不属于目标难度，请移除或切回原难度`);
  for (const e of draft.entrances) if (!e.deletedAt && !allowedEntranceTypes(gameMap.value, draft.mode).includes(e.type))
    result.push(`${entryLabels.value[e.type]}不允许录入，请移除或调整难度`);
  return result;
});
const missingEntranceTypes = computed(() => {
  const expected = allowedEntranceTypes(gameMap.value, draft.mode);
  return expected.filter(
    (type) => !draft.entrances.some((entrance) => !entrance.deletedAt && entrance.type === type),
  );
});
const {
  context: importContext, pending: pendingImport, lastMediaUndo, batchProgress, rememberMedia, undoMedia,
  importFiles, confirmImport, cancelImport, uploadSlot, removeSlot,
} = useVectorMedia(draft, busy, configuredFloors, floorOrigins, () => storeV2.version);
const hasPresentation = computed(() => hasVectorViews(draft.presentation));
const hasLegacyMedia = computed(() => Boolean(draft.floorRegions || Object.keys(draft.floorImages).length));
const legacyFull = computed(() => draft.presentation?.full ? undefined : draft.floorImages.full);
const undoLabels = {
  batch: { status: "已导入文件", action: "撤销本次导入" },
  replace: { status: "已更新画面", action: "撤销更换" },
  remove: { status: "已移除画面", action: "撤销移除" },
};
const initialPreviewSlot = computed(() => FULL_SLOTS.find(slot => getVectorView(draft.presentation, slot)) ??
  floorSlots.value.filter(id => id !== "full").map(floorSlot).find(slot => getVectorView(draft.presentation, slot)));
const vectorPreview = ref<ViewSlot>();
const namedSlot = ref<{ slot: ViewSlot; label: string }>();
const batchInput = ref<HTMLInputElement>();
const mediaDragDepth = ref(0);
const entranceDrag = ref<number>();
const vectorGroups = computed(() => [
  { className: "vector-full-slots", slots: FULL_SLOTS.map(slot => ({
    slot, label: fullSlotLabel(slot),
    subtitle: slot === "full:horizontal" ? "电脑与横屏显示" : "竖屏手机显示",
    fallback: getVectorView(draft.presentation, otherFullSlot(slot)) ? fullSlotLabel(otherFullSlot(slot))
      : slot === "full:vertical" && legacyFull.value ? "旧全图" : undefined,
    view: getVectorView(draft.presentation, slot),
    legacy: slot === "full:horizontal" ? legacyFull.value : undefined,
    floor: undefined, region: undefined,
  })) },
  { className: "vector-floor-slots", slots: floorSlots.value.filter(id => id !== "full").map(id => {
    const slot = floorSlot(id);
    const view = getVectorView(draft.presentation, slot);
    const legacy = Object.hasOwn(draft.floorImages, id) ? draft.floorImages[id] : undefined;
    return {
      slot, floor: id, label: floorLabels.value[id] ?? id, view, legacy,
      region: !view && !legacy && draft.floorImages.full ? floorRect(id) : undefined,
      subtitle: undefined, fallback: undefined,
    };
  }) },
]);

function openLayered(mode: "base" | "routes", files: Record<string, File> = {}) {
  if (busy.value) return;
  if (floorConflicts.value.length) { message.warning("请先核对并确认楼层素材归属"); return; }
  if (storeV2.version !== editorVersion) { message.warning("配置版本已变化，请重新打开布局"); return; }
  if (!draft.displayName.trim()) { message.warning("请先填写布局展示名"); return; }
  if (!draft.name.trim()) draft.name = deriveLayoutSlug(draft.displayName, draft.id);
  layeredFiles.value = files;
  cancelImport();
  layeredMode.value = mode;
}
function onBatchPick(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void importFiles(files, prepareFull);
}
function onMediaDrag(event: DragEvent, delta = 0) {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy.value ? "none" : "copy";
  mediaDragDepth.value = Math.max(0, mediaDragDepth.value + delta);
}
function onMediaDrop(event: DragEvent) {
  event.preventDefault();
  mediaDragDepth.value = 0;
  void importFiles(Array.from(event.dataTransfer?.files ?? []), prepareFull);
}
function onEntranceDrag(event: DragEvent, index: number) {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy.value ? "none" : "copy";
  entranceDrag.value = index;
}
function onEntranceLeave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))) {
    entranceDrag.value = undefined;
  }
}
function onEntranceDrop(event: DragEvent, index: number) {
  entranceDrag.value = undefined;
  if (busy.value) return;
  const files = event.dataTransfer?.files;
  if (files && files.length > 1) return message.warning("每个入口一次只能上传一张图");
  if (files?.[0]) void replaceEntrance(index, files[0]);
}
function pickImage(accept = ".svg,image/*"): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    const finish = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.onchange = () => finish(input.files?.[0] ?? null);
    input.oncancel = () => finish(null);
    document.body.append(input);
    input.click();
  });
}

function floorRect(floor: FloorType): PixelRect | undefined {
  return floor === 'full' ? undefined : draft.floorRegions?.regions[floor];
}
function regionItems(): RegionItem[] {
  return floorSlots.value.filter(f => f !== 'full').map(f => ({
    id: f, label: floorLabels.value[f], rect: floorRect(f),
    reference: draft.floorImages[f] ? mediaUrl(draft.floorImages[f]!.key) : undefined,
  }));
}
function openRegions(floor?: FloorType, candidate?: Blob) {
  if (!candidate && !draft.floorImages.full) return;
  regionJob.value = {
    source: candidate ? URL.createObjectURL(candidate) : mediaUrl(draft.floorImages.full!.key), candidate,
    initialId: floor === 'full' ? undefined : floor,
    items: regionItems(), required: candidate ? Object.keys(draft.floorRegions?.regions ?? {}) : [],
  };
}
async function uploadFull() {
  const file = await pickImage();
  if (file) await importFiles([file], prepareFull);
}
async function prepareFull(file: File) {
  if (!file) return;
  busy.value = '正在准备全图…';
  try { openRegions(undefined, await fileToWebp(file)); }
  catch (e) { message.error(e instanceof Error ? e.message : '图片读取失败'); }
  finally { busy.value = ''; }
}
async function applyRegions(result: RegionResult) {
  const job = regionJob.value;
  if (!job) return;
  busy.value = '正在应用区域…';
  try {
    const asset = job.candidate ? (await uploadImageV2('full', job.candidate)).asset : draft.floorImages.full!;
    if (job.candidate) rememberMedia("replace");
    else lastMediaUndo.value = undefined;
    // Commit image + rectangles together only after upload succeeds.
    draft.floorImages.full = asset;
    draft.floorRegions = { sourceKey: asset.key, imageWidth: result.imageWidth, imageHeight: result.imageHeight, regions: result.regions };
    for (const id of Object.keys(result.regions)) floorOrigins[id] = configuredFloors.value.find(f => f.id === id)?.name ?? id;
    for (const floor of Object.keys(result.regions) as RegionFloor[]) delete draft.floorImages[floor];
    closeRegions();
    message.success('区域已应用到布局草稿，还需应用布局并保存内容');
  } catch (e) { message.error(e instanceof Error ? e.message : '应用失败，区域已保留，可重试'); }
  finally { busy.value = ''; }
}
function confirmRemoveFloor(floor: FloorType) {
  dialog.warning({
    title: `移除「${floorLabels.value[floor] ?? floor}」？`,
    content: floor === 'full' && draft.floorRegions ? "相关的楼层区域也会移除。" : undefined,
    positiveText: "确认移除",
    negativeText: "取消",
    positiveButtonProps: { type: "error" },
    onPositiveClick: () => {
      if (busy.value) return false;
      rememberMedia("remove");
      delete draft.floorImages[floor];
      if (floor === 'full') delete draft.floorRegions;
      else if (draft.floorRegions) delete draft.floorRegions.regions[floor];
    },
  });
}
async function pickVector(slot: ViewSlot, target: "base" | "route") {
  const file = await pickImage(".svg,image/svg+xml");
  if (file) await uploadSlot(slot, target, file);
}
function vectorMenu(slot: ViewSlot, key: string, floor?: string) {
  if (key === "legacy") confirmRemoveFloor(floor ?? "full");
  if (key === "base" || key === "route") void removeSlot(slot, key);
}
async function replaceEntrance(index: number, dropped?: File): Promise<void> {
  const file = dropped ?? await pickImage();
  if (!file || busy.value) return;
  const entrance = draft.entrances[index];
  busy.value = `正在上传${entryLabels.value[entrance.type]}…`;
  try {
    if (await isSvgFile(file)) {
      const uploaded = await uploadImageV2("entrance", svgUpload(file));
      const vector = { svgKey: uploaded.asset.key, ...vectorGeometry(uploaded) };
      const { image: imageBlob, thumb: thumbBlob } = await rasterizeEntranceSvg(await fetchMedia(uploaded.asset.key));
      const [image, thumb] = await Promise.all([
        uploadImageV2("entrance", imageBlob),
        uploadImageV2("entranceThumb", thumbBlob),
      ]);
      entrance.image = image.asset;
      entrance.thumb = thumb.asset;
      entrance.vector = vector;
    } else {
      const webp = await fileToWebp(file);
      const [image, thumb] = await Promise.all([
        uploadImageV2("entrance", webp),
        makeThumb(webp).then((blob) => uploadImageV2("entranceThumb", blob)),
      ]);
      entrance.image = image.asset;
      entrance.thumb = thumb.asset;
      delete entrance.vector;
    }
    message.success(`已更新「${entryLabels.value[entrance.type]}」入口图`);
  } catch (error) {
    message.error(error instanceof Error ? error.message : "入口图上传失败");
  } finally {
    busy.value = "";
  }
}

function openFullCrop() {
  if (!draft.floorImages.full) return;
  recrop.value = { target: 'floor', floor: 'full', label: '全图', currentSrc: mediaUrl(draft.floorImages.full.key) };
}
function openEntranceRecrop(entranceIndex: number): void {
  const entrance = draft.entrances[entranceIndex];
  if (entrance.vector) return;
  const full = draft.floorImages.full;
  if (!entrance.image && !full) return;
  recrop.value = {
    target: "entrance",
    entranceIndex,
    label: `${entryLabels.value[entrance.type]}入口图`,
    currentSrc: entrance.image ? mediaUrl(entrance.image.key) : undefined,
    fullSrc: full ? mediaUrl(full.key) : undefined,
    initialFull: !entrance.image,
  };
}

async function onRecropped(blob: Blob): Promise<void> {
  const target = recrop.value;
  if (!target) return;
  busy.value = `正在上传${target.label}裁剪结果…`;
  try {
    if (target.target === "floor") {
      openRegions(undefined, blob);
    } else {
      const entrance = draft.entrances[target.entranceIndex];
      const [image, thumb] = await Promise.all([
        uploadImageV2("entrance", blob),
        makeThumb(blob).then((result) =>
          uploadImageV2("entranceThumb", result),
        ),
      ]);
      entrance.image = image.asset;
      entrance.thumb = thumb.asset;
      delete entrance.vector;
    }
    recrop.value = null;
  } catch (error) {
    message.error(error instanceof Error ? error.message : "裁剪结果上传失败");
  } finally {
    busy.value = "";
  }
}

function addEntrance(type: EntranceType): void {
  const entrance: EntranceV2 = { id: `entry-${crypto.randomUUID()}`, type };
  draft.entrances.push(entrance);
}

function removeEntrance(index: number): void {
  draft.entrances[index].deletedAt = new Date().toISOString();
}

function changeMode(mode: GameMode): void {
  if (busy.value || modeLocked.value || draft.published) return;
  draft.mode = mode;
  if (issues.value.length) message.info('请检查并移除不属于目标难度的楼层和入口；取消可保留原布局');
}
function changeGameMap(id: string) {
  if (busy.value || !props.isNew || modeLocked.value) return;
  draft.gameMapId = id;
  draft.mode = gameMap.value?.difficulties.find(d => !d.deletedAt)?.difficultyId ?? '';
  message.info('请检查目标地图的难度、楼层和入口；原布局不会改变');
}
async function uploadFloor(floor: string) {
  const file = await pickImage(); if (!file) return;
  busy.value = '正在上传楼层图…';
  try {
    if (await isSvgFile(file)) {
      busy.value = '';
      await uploadSlot(floorSlot(floor), "base", file);
      return;
    }
    if (draft.baseOnly && !await new Promise<boolean>(resolve => dialog.warning({
      title: '确认上传楼层底图？', content: file.name, positiveText: '确认上传', negativeText: '取消',
      onPositiveClick: () => resolve(true), onNegativeClick: () => resolve(false),
      onClose: () => resolve(false), onEsc: () => resolve(false), maskClosable: false,
    }))) return;
    const asset = (await uploadImageV2('floor', await fileToWebp(file))).asset;
    rememberMedia("replace");
    draft.floorImages[floor] = asset;
    floorOrigins[floor] = configuredFloors.value.find(f => f.id === floor)?.name ?? floor;
    if (draft.floorRegions) delete draft.floorRegions.regions[floor];
  }
  catch (error) { message.error(error instanceof Error ? error.message : '上传失败'); }
  finally { busy.value = ''; }
}

function setPublished(value: boolean): void {
  if (busy.value) return;
  const publicationIssues = [...new Set([...issues.value, ...layoutPublicationIssues(draft, gameMap.value)])];
  if (value && publicationIssues.length > 0) {
    message.warning(`还不能发布：${publicationIssues.join("；")}`, {
      duration: 8000,
      closable: true,
    });
    return;
  }
  draft.published = value;
}

function deriveLayoutSlug(displayName: string, id: number): string {
  const ascii = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "");
  return ascii ? `${ascii.slice(0, 40)}-${id}` : `layout-${id}`;
}

function onDisplayNameInput(value: string): void {
  draft.displayName = value;
  if (props.isNew && !nameCustomized.value) {
    draft.name = value.trim() ? deriveLayoutSlug(value, draft.id) : "";
  }
}

function onInternalNameInput(value: string): void {
  nameCustomized.value = Boolean(value.trim());
  draft.name = value;
}

const cancelConfirmOpen = ref(false);

function requestCancel(): void {
  if (busy.value || cancelConfirmOpen.value) return;
  if (!isDirty.value) {
    emit("cancel");
    return;
  }
  cancelConfirmOpen.value = true;
  dialog.warning({
    title: "放弃当前修改？",
    content: "布局中的改动还未应用到列表，关闭后这些修改将丢失。",
    positiveText: "放弃修改",
    negativeText: "继续编辑",
    positiveButtonProps: { type: "error" },
    onPositiveClick: () => {
      cancelConfirmOpen.value = false;
      emit("cancel");
    },
    onNegativeClick: () => {
      cancelConfirmOpen.value = false;
    },
    onClose: () => {
      cancelConfirmOpen.value = false;
    },
    onMaskClick: () => {
      cancelConfirmOpen.value = false;
    },
    onEsc: () => {
      cancelConfirmOpen.value = false;
    },
  });
}

function apply(): void {
  if (busy.value || pendingImport.value) return;
  if (officialError.value) {
    message.warning(officialError.value);
    return;
  }
  if (officialConflict.value) {
    message.error(officialConflict.value);
    return;
  }
  if (floorConflicts.value.length) { message.warning('请先核对并确认楼层素材归属'); return; }
  if (!gameMap.value?.difficulties.some(d => d.difficultyId === draft.mode && !d.deletedAt)) {
    message.warning('请先为目标地图添加难度'); return;
  }
  if (!draft.displayName.trim()) {
    message.warning("请填写展示名");
    return;
  }
  if (!draft.name.trim()) {
    draft.name = deriveLayoutSlug(draft.displayName, draft.id);
  }
  if (draft.entrances.some(e => !e.deletedAt && !allowedEntranceTypes(gameMap.value, draft.mode).includes(e.type))) {
    message.warning("存在当前难度不允许的入口，请移除或调整难度");
    return;
  }
  if (issues.value.some(i => i.includes('不属于目标难度')) || (draft.published && issues.value.length > 0)) {
    message.warning(`还不能发布：${issues.value.join("；")}`, {
      duration: 8000,
      closable: true,
    });
    return;
  }
  const candidate = { ...cloneMap(draft), modeLocked: modeLocked.value };
  if (officialIdentity.value) candidate.officialNumber = officialIdentity.value.number;
  else delete candidate.officialNumber;
  if (officialIdentity.value && sourceIdentity.value) candidate.officialLayoutId = officialInput.value;
  else delete candidate.officialLayoutId;
  emit("apply", candidate);
}
</script>

<template>
  <n-modal
    :show="true"
    preset="card"
    class="editor-modal"
    :title="`布局 · #${draft.id} · ${draft.displayName || '新增布局'}`"
    :mask-closable="false"
    :closable="!busy"
    :close-on-esc="!busy"
    @update:show="(value: boolean) => { if (!value) requestCancel(); }"
  >
    <div class="editor-body">
      <section class="editor-section editor-form-grid">
        <div class="form-pair">
          <n-form-item label="所属地图" :show-feedback="false"><n-select role="combobox" :value="draft.gameMapId" :disabled="!isNew || !!busy" :options="storeV2.gameMaps.filter(m=>!m.deletedAt).map(m=>({label:m.name,value:m.id}))" aria-label="布局所属地图" @update:value="changeGameMap" /></n-form-item>
          <n-form-item label="难度" :show-feedback="false">
            <n-select role="combobox" :value="draft.mode" :options="modeOptions" :disabled="modeLocked || draft.published || !!busy" aria-label="布局难度" @update:value="changeMode" />
          </n-form-item>
        </div>
        <n-form-item label="展示名" :show-feedback="false">
          <n-input
            :value="draft.displayName"
            placeholder="前台和小程序展示的名称"
            @update:value="onDisplayNameInput"
          />
        </n-form-item>
        <n-form-item v-if="isNew || map.baseOnly" label="仅发布底图" :show-feedback="false">
          <n-switch aria-label="仅发布底图" :value="draft.baseOnly === true" :disabled="!!busy || !!pendingImport"
            @update:value="value => { if (value) draft.baseOnly = true; else delete draft.baseOnly }" />
        </n-form-item>
        <div class="editor-publish-bar">
          <div class="editor-publish-copy">
            <strong id="editor-publish-label">发布到前台</strong>
            <span id="editor-publish-desc" class="muted">草稿可以缺图；发布时才完整检查</span>
          </div>
          <n-switch
            :value="draft.published"
            :disabled="!!busy"
            aria-labelledby="editor-publish-label"
            aria-describedby="editor-publish-desc"
            @update:value="setPublished"
          />
        </div>
        <n-form-item label="备注" :show-feedback="false">
          <n-input v-model:value="draft.remarks" type="textarea" :rows="2" />
        </n-form-item>
        <div class="editor-publish-bar">
          <div class="editor-publish-copy">
            <strong>官方短链</strong>
            <code v-if="officialPath">{{ officialPath }}</code>
            <span v-else-if="!editingOfficial" class="muted">未绑定</span>
          </div>
          <n-button v-if="editingOfficial" size="small" :disabled="!!busy" @click="editingOfficial = false">清空解绑</n-button>
          <n-button v-else size="small" :disabled="!!busy || !officialScope" @click="startOfficialBinding">绑定短链</n-button>
        </div>
        <div v-if="officialScope" class="muted">短链前缀 <code>/{{ officialScope.season }}/{{ officialScope.difficulty }}/</code></div>
        <div v-else class="muted">请先在地图管理和难度字典设置官方赛季与难度码。</div>
        <template v-if="editingOfficial">
          <n-form-item label="完整布局号或局内序号" :show-feedback="false">
            <n-input :value="officialInput" :disabled="!!busy || !officialScope" placeholder="如 107016 或 16"
              :input-props="{ 'aria-label': '完整布局号或局内序号', inputmode: 'numeric' }" @update:value="value => { officialInput = value.trim() }" />
          </n-form-item>
          <n-alert v-if="officialError && officialInput" type="error">{{ officialError }}</n-alert>
          <n-alert v-else-if="officialConflict" type="error">{{ officialConflict }}</n-alert>
          <n-alert v-else-if="officialWarning" type="warning">{{ officialWarning }}</n-alert>
        </template>
        <n-collapse class="editor-advanced-collapse">
          <n-collapse-item title="高级设置（内部标识，通常自动生成）" name="advanced">
            <n-form-item label="内部标识" :show-feedback="false">
              <n-input
                :value="draft.name"
                placeholder="留空或自动生成稳定标识，如 layout-101"
                @update:value="onInternalNameInput"
              />
            </n-form-item>
          </n-collapse-item>
        </n-collapse>
      </section>

      <n-alert v-if="floorConflicts.length" type="warning">
        <div v-for="f in floorConflicts" :key="f.id">{{floorOrigins[f.id]}} → {{f.name}}</div>
        <n-button size="small" @click="confirmFloorReuse">确认沿用这些楼层素材</n-button>
      </n-alert>

      <section class="editor-section map-media-section" :class="{ 'media-dragging': mediaDragDepth > 0 && !busy }"
        @dragenter="onMediaDrag($event, 1)" @dragleave="onMediaDrag($event, -1)"
        @dragover="onMediaDrag($event)" @drop="onMediaDrop">
        <input ref="batchInput" type="file" multiple accept=".svg,image/*" hidden @change="onBatchPick" />
        <div class="editor-section-head">
          <div>
            <h3 class="section-title">{{ draft.baseOnly ? "地图底图" : "地图画面与路线" }}</h3>
            <p v-if="hasPresentation && !draft.baseOnly" class="editor-section-desc">支持横屏与竖屏全图自动适配，以及独立路线图层；拖入多个文件可自动归类。</p>
            <p v-else-if="hasLegacyMedia" class="editor-section-desc">上传完整全图后可直接框选楼层范围；也可拖入新版矢量地图文件直接替换。</p>
          </div>
          <div class="media-actions">
            <n-button size="small" :disabled="!!busy || !configuredFloors.length" @click="openLayered('base')">楼层拼版</n-button>
            <n-button v-if="draft.layeredSource && !draft.baseOnly" size="small" :disabled="!!busy" @click="openLayered('routes')">批量录入分层路线</n-button>
            <n-button v-if="initialPreviewSlot" size="small" :disabled="!!busy" @click="vectorPreview = initialPreviewSlot">双端预览</n-button>
            <n-button v-if="!draft.layeredSource" type="primary" size="small" :disabled="!!busy" @click="batchInput?.click()">批量导入文件</n-button>
          </div>
        </div>
        <div v-if="!hasPresentation && !hasLegacyMedia" class="map-drop-empty">
          <n-button text :disabled="!!busy" @click="batchInput?.click()">{{ draft.baseOnly ? "选择或拖入底图文件" : "拖入地图与路线文件，或点击选择（支持多选）" }}</n-button>
          <p v-if="!draft.baseOnly" class="muted">可一次放入横屏全图、竖屏全图、楼层图与路线文件，系统会自动归类；也可上传单张图片后框选楼层</p>
          <p class="muted">当前难度包含：{{ ['全图', ...configuredFloors.map(f => f.name)].join('、') }}</p>
          <n-button text type="primary" :disabled="!!busy" @click="uploadFull">上传传统单张全图并框选楼层</n-button>
        </div>
        <div v-else-if="hasPresentation && !draft.layeredSource" class="map-drop-strip">{{ draft.baseOnly ? "拖入底图文件" : "拖入文件可批量补充或更新底图与路线" }}</div>

        <n-alert v-if="lastMediaUndo" type="success" closable @close="lastMediaUndo = undefined">
          <div class="media-feedback">
            <span>{{ undoLabels[lastMediaUndo.kind].status }}</span>
            <n-button size="small" quaternary :disabled="!!busy" @click="undoMedia">
              {{ undoLabels[lastMediaUndo.kind].action }}
            </n-button>
          </div>
        </n-alert>
        <div v-if="batchProgress" class="media-progress" role="status">
          <div class="media-feedback">
            <span>{{ batchProgress.cancelled ? '正在完成当前文件…' : `正在处理（${batchProgress.done}/${batchProgress.total}）：${batchProgress.label}…` }}</span>
            <n-button size="small" :disabled="batchProgress.cancelled" @click="batchProgress.cancelled = true">取消剩余</n-button>
          </div>
          <n-progress type="line" :percentage="Math.round(100 * batchProgress.done / batchProgress.total)" :show-indicator="false" />
        </div>

        <template v-if="hasPresentation">
          <div v-for="group in vectorGroups" :key="group.className" :class="group.className">
            <article v-for="card in group.slots" :key="card.slot" class="vector-slot">
              <div class="vector-slot-header">
                <div>
                  <strong>{{ card.label }}{{ card.region ? ' · 沿用区域' : card.legacy && !card.view ? (card.floor ? ' · 独立图片' : ' · 旧全图') : '' }}</strong>
                  <div v-if="card.subtitle" class="muted">{{ card.subtitle }}</div>
                </div>
                <n-tag v-if="card.view?.routeSvgKey" size="small" :bordered="false" type="success">含路线</n-tag>
              </div>
              <button v-if="card.view" class="vector-slot-frame" type="button"
                :aria-label="`预览${card.label}`" @click="vectorPreview = card.slot">
                <VectorLayers :view="card.view" lazy />
              </button>
              <button v-else-if="card.region && card.floor && draft.floorRegions && draft.floorImages.full"
                class="vector-slot-frame" type="button" :aria-label="`预览${card.label}`" @click="previewFloor = card.floor">
                <RegionPreview :src="mediaUrl(draft.floorImages.full.key)" :width="draft.floorRegions.imageWidth"
                  :height="draft.floorRegions.imageHeight" :rect="card.region" :label="card.label" />
              </button>
              <div v-else class="vector-slot-frame">
                <n-image v-if="card.legacy" :src="mediaUrl(card.legacy.key)" object-fit="contain" lazy />
                <span v-else class="muted">{{ card.fallback ? `未设置（将自动使用${card.fallback}显示）` : '尚未设置' }}</span>
              </div>
              <div class="media-actions">
                <n-button v-if="card.view && !draft.baseOnly" size="small" :disabled="!!busy || !!card.floor && !configuredFloors.some(f => f.id === card.floor)" @click="namedSlot = {slot: card.slot, label: card.label}">命名路线{{ card.view.routes?.length ? `（${card.view.routes.length}）` : '' }}</n-button>
                <n-button v-if="card.view && !draft.baseOnly && !draft.layeredSource" size="small" secondary :disabled="!!busy || !!card.floor && !configuredFloors.some(f => f.id === card.floor)"
                  @click="pickVector(card.slot, 'route')">{{ card.view.routeSvgKey ? '更换路线' : '添加路线' }}</n-button>
                <n-button size="small" :secondary="!!card.view" :type="card.view ? 'default' : 'primary'"
                  :disabled="!!busy || !!card.floor && !configuredFloors.some(f => f.id === card.floor)" @click="draft.layeredSource ? openLayered('base') : pickVector(card.slot, 'base')">
                  {{ card.view || card.legacy || card.region ? '更换底图' : '上传底图' }}
                </n-button>
                <n-dropdown v-if="!draft.layeredSource && (card.view || card.legacy || card.region)" trigger="click" :options="[
                  ...(card.view?.routeSvgKey ? [{ key: 'route', label: '移除路线' }] : []),
                  { key: card.view ? 'base' : 'legacy', label: '移除底图' },
                ]" @select="key => vectorMenu(card.slot, key, card.floor)">
                  <n-button size="small" :disabled="!!busy">更多</n-button>
                </n-dropdown>
              </div>
            </article>
          </div>
        </template>

        <div v-else-if="hasLegacyMedia" class="img-slots">
          <div v-for="floor in floorSlots" :key="floor" class="img-slot" :class="{ missing: !draft.floorImages[floor] && !floorRect(floor) }">
            <div class="frame">
              <button v-if="floorRect(floor) && draft.floorRegions && draft.floorImages.full" class="region-preview-button" :aria-label="`预览${floorLabels[floor]}`" @click="previewFloor = floor"><RegionPreview :src="mediaUrl(draft.floorImages.full.key)" :width="draft.floorRegions.imageWidth" :height="draft.floorRegions.imageHeight" :rect="floorRect(floor)!" :label="floorLabels[floor]" /></button>
              <n-image v-else-if="draft.floorImages[floor]" :src="mediaUrl(draft.floorImages[floor]!.key)" object-fit="contain" lazy />
              <span v-else class="muted">尚未设置</span>
            </div>
            <div class="img-slot-body">
              <div class="k">{{ floorLabels[floor] ?? floor }}{{ floor === 'full' ? '（默认）' : floorRect(floor) ? ' · 区域' : draft.floorImages[floor] ? ' · 独立图片' : '' }}</div>
              <div class="row-actions v2-slot-actions">
                <template v-if="floor === 'full'">
                  <n-button size="small" secondary :disabled="!!busy" @click="uploadFull">{{ draft.floorImages.full ? '换图' : '上传全图并设置区域' }}</n-button>
                  <n-button size="small" :disabled="!!busy || !draft.floorImages.full" @click="openFullCrop">裁切全图</n-button>
                  <n-button v-if="draft.floorImages.full" size="small" quaternary type="error" :disabled="!!busy" @click="confirmRemoveFloor(floor)">移除</n-button>
                </template>
                <template v-else>
                  <n-button v-if="draft.floorImages.full" size="small" secondary :disabled="!!busy" @click="openRegions(floor)">{{ floorRect(floor) ? '调整区域' : '选择区域' }}</n-button>
                  <n-button v-else size="small" :disabled="!!busy" @click="uploadFloor(floor)">上传独立图片</n-button>
                  <n-dropdown v-if="draft.floorImages.full || draft.floorImages[floor] || floorRect(floor)" trigger="click" :options="[
                    ...(draft.floorImages.full ? [{ key: 'upload', label: '上传独立图片' }] : []),
                    { key: 'remove', label: '移除', disabled: !draft.floorImages[floor] && !floorRect(floor) },
                  ]" @select="key => key === 'upload' ? uploadFloor(floor) : confirmRemoveFloor(floor)">
                    <n-button size="small" :disabled="!!busy">更多</n-button>
                  </n-dropdown>
                </template>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-if="!draft.baseOnly" class="editor-section">
        <div class="editor-section-head">
          <div>
            <h3 class="section-title">入口选项图</h3>
          </div>
          <span class="stats-panel-count">{{ activeEntrances.length }} 个入口</span>
        </div>
        <div class="entrance-admin-list">
          <div
            v-for="{ entrance, index } in activeEntrances"
            :key="entrance.id"
            class="entrance-admin-row"
            :class="{ 'media-dragging': entranceDrag === index && !busy }"
            @dragover="onEntranceDrag($event, index)"
            @dragleave="onEntranceLeave"
            @drop.prevent="onEntranceDrop($event, index)"
          >
            <div class="entrance-admin-preview">
              <n-image
                v-if="entrance.vector || entrance.image"
                :src="mediaUrl(entrance.vector?.svgKey ?? entrance.image!.key)"
                :object-fit="entrance.vector ? 'contain' : 'cover'"
                lazy
              />
              <span v-else class="muted">缺图</span>
            </div>
            <strong class="entrance-admin-name">{{ entryLabels[entrance.type] }}</strong>
            <div v-if="filterOptions(entrance.type).length || entrance.filterValue" class="entrance-classifier">
              <span class="entrance-field-label">{{ entryDefinition(entrance.type)?.filterLabel }}</span>
              <n-select role="combobox" :value="entrance.filterValue ?? null" :options="filterOptions(entrance.type)" clearable placeholder="可后补" @update:value="value => entrance.filterValue = value ?? undefined" />
            </div>
            <div class="entrance-admin-actions">
              <n-button
                size="small"
                secondary
                :disabled="!!busy"
                @click="replaceEntrance(index)"
                >{{ entrance.image || entrance.vector ? '换图' : '上传图片' }}</n-button
              >
              <n-button
                v-if="!entrance.vector && (entrance.image || draft.floorImages.full)"
                size="small"
                secondary
                :disabled="!!busy"
                @click="openEntranceRecrop(index)"
              >
                {{ entrance.image ? '裁剪' : '从全图截取' }}
              </n-button>
              <span class="spacer"></span>
              <n-popconfirm v-if="entrance.image || entrance.vector || entrance.filterValue"
                positive-text="确认移除" negative-text="取消" @positive-click="removeEntrance(index)">
                <template #trigger><n-button size="small" quaternary type="error" :disabled="!!busy">移除入口</n-button></template>
                移除「{{ entryLabels[entrance.type] }}」{{ entrance.image || entrance.vector ? '及其图片？' : '及已选分类？' }}
              </n-popconfirm>
              <n-button v-else size="small" quaternary type="error" :disabled="!!busy" @click="removeEntrance(index)">移除入口</n-button>
            </div>
          </div>
          <div v-if="missingEntranceTypes.length" class="toolbar">
            <span class="muted">补充当前难度需要的入口：</span>
            <n-button
              v-for="type in missingEntranceTypes"
              :key="type"
              size="small"
              @click="addEntrance(type)"
            >
              + {{ entryLabels[type] }}
            </n-button>
          </div>
        </div>
      </section>

      <n-alert v-if="issues.length" type="warning">
        <div>当前可以保存为草稿；要发布还需处理：</div>
        <ul class="issue-list">
          <li v-for="issue in issues" :key="issue">{{ issue }}</li>
        </ul>
      </n-alert>
    </div>

    <template #footer>
      <div class="dialog-actions">
        <span v-if="busy" class="muted">{{ busy }}</span>
        <span class="spacer"></span>
        <n-button :disabled="!!busy" @click="requestCancel">取消</n-button>
        <n-button type="primary" :disabled="!!busy" @click="apply"
          >应用到列表</n-button
        >
      </div>
    </template>

    <LayeredBatchModal v-if="layeredMode" :initial-files="layeredFiles" :editor-version="editorVersion" :mode="layeredMode" :layout="draft" :version="storeV2.version" :floors="configuredFloors"
      @close="layeredMode = undefined" @saved="emit('cancel')" />
    <NamedRouteModal v-if="namedSlot" :layout="draft" :slot="namedSlot.slot" :label="namedSlot.label" :version="storeV2.version"
      @batch="namedSlot = undefined; openLayered('routes')" @changed="lastMediaUndo = undefined" @busy="busy = $event" @close="namedSlot = undefined" />
    <SvgImportModal v-if="pendingImport" :layered-only="!!draft.layeredSource" @layered="openLayered('base', $event)" :rows="pendingImport.rows" :files="pendingImport.files" :busy="busy" :context="importContext"
      :can-stop="!!batchProgress && !batchProgress.cancelled" @stop="batchProgress && (batchProgress.cancelled = true)"
      @cancel="cancelImport" @confirm="confirmImport" />
    <VectorPreviewModal v-if="vectorPreview && draft.presentation" :display-name="draft.displayName"
      :presentation="draft.presentation" :floor-labels="floorLabels" :initial-slot="vectorPreview"
      @close="vectorPreview = undefined" />
    <n-modal :show="!!previewFloor" preset="card" :title="previewFloor ? floorLabels[previewFloor] : ''" style="width: min(90vw, 900px)" @update:show="previewFloor = null">
      <div v-if="previewFloor && floorRect(previewFloor) && draft.floorRegions && draft.floorImages.full" class="region-preview-large"><RegionPreview :src="mediaUrl(draft.floorImages.full.key)" :width="draft.floorRegions.imageWidth" :height="draft.floorRegions.imageHeight" :rect="floorRect(previewFloor)!" :label="floorLabels[previewFloor]" /></div>
    </n-modal>
    <RegionEditor v-if="regionJob" :source="regionJob.source" :items="regionJob.items" :initial-id="regionJob.initialId" :required-confirmation="regionJob.required" :pending-source="!!regionJob.candidate" :busy="!!busy" @done="applyRegions" @cancel="closeRegions" />
    <CropSingle
      v-if="recrop"
      :busy="!!busy"
      :current-src="recrop.currentSrc"
      :full-src="recrop.fullSrc"
      :initial-full="recrop.initialFull"
      :label="recrop.label"
      :lock-square="recrop.target === 'entrance'"
      @done="onRecropped"
      @cancel="recrop = null"
    />
  </n-modal>
</template>
