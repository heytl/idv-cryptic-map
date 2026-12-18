import type { Layout } from "@idv-map/shared/dynamic";
import { useDialog, useMessage, type DialogOptions } from "naive-ui";
import { computed, ref, shallowRef, type Ref } from "vue";
import { updateVectorMedia, type LayoutMedia } from "./layoutMedia";
import {
  bestRatioSlot, classifyBatchFiles, floorSlot, FULL_SLOTS, fullSlotLabel, getVectorView, hasVectorViews, inspectSvgText,
  isFullSlot, isSvgFile, orientationSuggestion, ratiosMatch, slotLabel, willReplaceSlot,
  type BatchContext, type BatchRow, type SvgRole, type ViewSlot,
} from "./svgTools";

type Selection = { index: number; target: ViewSlot };
type ImportJob = { file: File; slot: ViewSlot; role: SvgRole };
type Floors = BatchContext["configuredFloors"];
type MediaUndoKind = "batch" | "replace" | "remove";

function snapshot({ floorImages, floorRegions, presentation }: LayoutMedia): LayoutMedia {
  return JSON.parse(JSON.stringify({ floorImages, floorRegions, presentation }));
}

export function useVectorMedia(draft: Layout, busy: Ref<string>, floors: Ref<Floors>, floorOrigins: Record<string, string>, version = () => 0) {
  const dialog = useDialog();
  const message = useMessage();
  const context = computed<BatchContext>(() => ({
    configuredFloors: floors.value, floorImages: draft.floorImages,
    floorRegions: draft.floorRegions, presentation: draft.presentation,
  }));
  const slots = computed(() => [...FULL_SLOTS, ...floors.value.map(floor => floorSlot(floor.id))]);
  const pending = shallowRef<{ files: File[]; rows: BatchRow[]; kind: "batch" | "replace" }>();
  const lastMediaUndo = shallowRef<{ media: LayoutMedia; origins: Record<string, string>; kind: MediaUndoKind }>();
  const batchProgress = ref<{ done: number; total: number; label: string; cancelled: boolean }>();
  const label = (slot: ViewSlot) => slotLabel(slot, floors.value);
  const needsReview = (slot: ViewSlot, role: SvgRole) =>
    draft.baseOnly || role !== "base_map" || Boolean(getVectorView(draft.presentation, slot)?.routeSvgKey || getVectorView(draft.presentation, slot)?.routes?.length);

  function ask(options: DialogOptions, kind: "warning" | "info" = "warning") {
    return new Promise<"positive" | "negative" | "close">(resolve => {
      dialog[kind]({
        negativeText: "取消",
        ...options,
        maskClosable: false,
        onPositiveClick: () => { resolve("positive"); },
        onNegativeClick: () => { resolve("negative"); },
        onClose: () => { resolve("close"); },
        onEsc: () => { resolve("close"); },
      });
    });
  }

  function commitMedia(media: LayoutMedia) {
    draft.floorImages = media.floorImages;
    if (media.floorRegions) draft.floorRegions = media.floorRegions;
    else delete draft.floorRegions;
    if (media.presentation) draft.presentation = media.presentation;
    else delete draft.presentation;
  }
  function rememberMedia(kind: MediaUndoKind) {
    lastMediaUndo.value = { media: snapshot(draft), origins: { ...floorOrigins }, kind };
  }
  function undoMedia() {
    const undo = lastMediaUndo.value;
    if (!undo || busy.value) return;
    commitMedia(undo.media);
    for (const id of Object.keys(floorOrigins)) delete floorOrigins[id];
    Object.assign(floorOrigins, undo.origins);
    lastMediaUndo.value = undefined;
    message.success("已还原到修改前的画面");
  }

  async function runJobs(jobs: ImportJob[], kind: "batch" | "replace") {
    if (!jobs.length) return false;
    if (draft.baseOnly && jobs.some(job => job.role !== "base_map")) {
      message.error("底图首发仅接受纯底图");
      return false;
    }
    // 带路线的候选整批暂存，全部派生图成功后才更新编辑中的布局。
    const staged = jobs.some(job => needsReview(job.slot, job.role)) ? snapshot(draft) : undefined;
    const baseline = () => JSON.stringify([version(), context.value, draft.gameMapId, draft.mode, draft.baseOnly]);
    const confirmed = staged && baseline();
    const migration = !draft.presentation?.full && Boolean(draft.floorImages.full || draft.floorRegions) &&
      jobs.some(job => isFullSlot(job.slot) && job.role !== "pure_route");
    const overlays = new Map(jobs.filter(job => job.role === "pure_route").map(job => [job.slot, job]));
    // 同槽底图与路线只生成并上传最终合成图。
    const ordered = jobs.filter(job => job.role !== "pure_route").map(job => {
      const overlay = overlays.get(job.slot);
      overlays.delete(job.slot);
      return { ...job, overlay };
    });
    for (const job of overlays.values()) ordered.push({ ...job, overlay: undefined });
    const errors: string[] = [];
    let applied = 0;
    busy.value = "正在准备导入…";
    try {
      if (migration && await ask({
        title: "切换为清晰分层地图？",
        content: "导入矢量全图后，将替换当前全图并移除已框选的楼层区域。导入后仍可撤销，正式保存前不会影响线上内容。",
        positiveText: "确认切换并导入",
      }) !== "positive") return;
      if (kind === "batch") batchProgress.value = { done: 0, total: jobs.length, label: "", cancelled: false };
      for (const { file, slot, role, overlay } of ordered) {
        if (batchProgress.value?.cancelled) break;
        busy.value = `正在处理${label(slot)}…`;
        if (batchProgress.value) batchProgress.value.label = file.name;
        try {
          if (staged && confirmed !== baseline()) throw new Error("布局已变化，请重新确认");
          const next = staged ?? snapshot(draft);
          if (migration && !next.presentation?.full && isFullSlot(slot) && role !== "pure_route") {
            delete next.floorImages.full;
            delete next.floorRegions;
          }
          await updateVectorMedia(next, slot, { file, role, overlay: overlay?.file });
          if (!staged) {
            if (!applied) rememberMedia(kind);
            commitMedia(next);
            if (slot.startsWith("floor:")) floorOrigins[slot.slice(6)] = label(slot);
          }
          applied++;
        } catch (error) {
          const files = overlay ? `${file.name}、${overlay.file.name}` : file.name;
          errors.push(`${files}：${error instanceof Error ? error.message : "上传失败，请重试"}`);
          if (staged) break;
        } finally {
          if (batchProgress.value) batchProgress.value.done += overlay ? 2 : 1;
        }
      }
      if (errors.length) message.error(errors.slice(0, 3).join("；") +
        (errors.length > 3 ? `（共 ${errors.length} 个文件未导入）` : ""), { duration: 8000, closable: true });
      if (batchProgress.value?.cancelled && !errors.length)
        message.info(staged ? "已取消本次候选" : `已导入 ${applied} 个文件，已取消剩余文件`);
      if (errors.length || batchProgress.value?.cancelled) return false;
      if (staged) {
        if (confirmed !== baseline()) {
          message.error("布局已变化，请重新确认");
          return false;
        }
        rememberMedia(kind);
        commitMedia(staged);
        for (const { slot } of jobs) if (slot.startsWith("floor:")) floorOrigins[slot.slice(6)] = label(slot);
      }
      return true;
    } finally {
      batchProgress.value = undefined;
      busy.value = "";
    }
  }

  async function importFiles(files: File[], useLegacyFull: (file: File) => Promise<void>) {
    if (!files.length || busy.value || pending.value) return;
    busy.value = "正在识别文件…";
    try {
      const details = [];
      for (const file of files) {
        const isSvg = await isSvgFile(file);
        if (!isSvg && files.length === 1 && !hasVectorViews(draft.presentation)) {
          await useLegacyFull(file);
          return;
        }
        try {
          const inspection = isSvg ? inspectSvgText(await file.text(), file.name) : undefined;
          details.push({ filename: file.name, isSvg, inspection });
        } catch (error) {
          details.push({ filename: file.name, isSvg, note: error instanceof Error ? error.message : "无法读取图片，请重新选择" });
        }
      }
      const result = classifyBatchFiles(details, context.value);
      pending.value = { files, rows: result.rows, kind: "batch" };
    } catch {
      message.error("无法读取所选文件，请重新选择");
    } finally {
      busy.value = "";
    }
  }
  async function confirmImport(selections: Selection[]) {
    const batch = pending.value;
    if (!batch || busy.value) return;
    const jobs = selections.map(({ index, target }) => ({
      file: batch.files[index], slot: target, role: batch.rows[index].inspection!.role,
    }));
    const reviewed = jobs.some(job => needsReview(job.slot, job.role));
    const done = await runJobs(jobs, batch.kind);
    if (done || !reviewed) pending.value = undefined;
  }
  function cancelImport() {
    if (!busy.value) pending.value = undefined;
  }

  async function uploadSlot(slot: ViewSlot, intended: "base" | "route", file: File) {
    if (busy.value || pending.value) return;
    busy.value = "正在识别文件…";
    try {
      if (!await isSvgFile(file)) throw new Error("请选择从地图工具导出的矢量图");
      const inspection = inspectSvgText(await file.text(), intended === "route" ? "route-" + file.name : file.name);
      const { role, ratio } = inspection;
      const current = getVectorView(draft.presentation, slot);
      let target = slot;
      if (role === "pure_route" && intended === "base") throw new Error("这是独立路线，请在底图下方选择“添加路线”");
      if (role === "base_map" && intended === "route") throw new Error("此文件包含底图，请通过“更换底图”上传");
      if (role !== "pure_route") {
        const suggestion = orientationSuggestion(slot, ratio);
        if (suggestion) {
          const choice = await ask({
            title: "方向似乎放反了",
            content: `这张画面更适合${suggestion === "full:vertical" ? "竖屏" : "横屏"}显示，要直接放到「${fullSlotLabel(suggestion)}」吗？`,
            positiveText: `放到${fullSlotLabel(suggestion)}`,
            negativeText: `仍放到${label(slot)}`,
          }, "info");
          if (choice === "close") return;
          if (choice === "positive") target = suggestion;
        }
      } else {
        if (!current) throw new Error("请先上传对应位置的底图");
        if (!ratiosMatch(ratio, current.logicalWidth / current.logicalHeight)) {
          const alternatives = new Map<ViewSlot, number>();
          for (const candidate of slots.value) {
            const view = getVectorView(draft.presentation, candidate);
            if (view && candidate !== slot) alternatives.set(candidate, view.logicalWidth / view.logicalHeight);
          }
          const better = bestRatioSlot(ratio, alternatives);
          const choice = await ask({
            title: "路线与底图比例不一致",
            content: better
              ? `叠加后可能错位。此路线与「${label(better)}」比例一致，要改配过去吗？`
              : "叠加后可能错位，建议核对后重导。",
            positiveText: better ? `改配到${label(better)}` : "仍然导入",
            negativeText: better ? "仍放到当前位置" : "取消",
          });
          if (choice === "close" || (choice === "negative" && !better)) return;
          if (choice === "positive" && better) target = better;
        }
      }
      if (target !== slot && willReplaceSlot(context.value, target, role === "pure_route") && await ask({
        title: `替换「${label(target)}」的${role === "pure_route" ? "路线" : "底图"}？`,
        content: "导入后仍可撤销。",
        positiveText: "确认替换",
      }) !== "positive") return;
      if (!needsReview(target, role)) await runJobs([{ file, slot: target, role }], "replace");
      else {
        const row: BatchRow = { filename: file.name, isSvg: true, inspection, index: 0, target,
          issues: [], willOverwrite: willReplaceSlot(context.value, target, role === "pure_route") };
        pending.value = { files: [file], rows: [row], kind: "replace" };
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "上传失败，请重试");
    } finally {
      busy.value = "";
    }
  }

  async function removeSlot(slot: ViewSlot, remove: "base" | "route") {
    const view = getVectorView(draft.presentation, slot);
    if (!view || busy.value) return;
    const name = label(slot);
    if (await ask({
      title: `移除「${name}」${remove === "route" ? "的路线" : "底图"}？`,
      content: remove === "base" && (view.routeSvgKey || view.routes?.length) ? `移除「${name}」将同时移除其路线图层，确定移除吗？` : undefined,
      positiveText: "确认移除",
      positiveButtonProps: { type: "error" },
    }) !== "positive" || busy.value) return;
    busy.value = "正在更新画面…";
    try {
      const next = snapshot(draft);
      await updateVectorMedia(next, slot, { remove });
      rememberMedia("remove");
      commitMedia(next);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "移除失败，请重试");
    } finally {
      busy.value = "";
    }
  }

  return {
    context, pending, lastMediaUndo, batchProgress, rememberMedia, undoMedia, importFiles, confirmImport, cancelImport, uploadSlot, removeSlot,
  };
}
