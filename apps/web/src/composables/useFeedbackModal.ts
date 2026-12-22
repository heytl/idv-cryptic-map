import { computed, ref } from "vue";
import {
  FEEDBACK_PAGE_TYPE_LABELS,
  type FeedbackCategory,
  type FeedbackContext,
} from "@idv-map/shared";

const isOpen = ref(false);
const initialCategory = ref<FeedbackCategory>("suggestion");
const context = ref<FeedbackContext>({ pageType: "unknown" });

export interface OpenFeedbackOptions {
  context: FeedbackContext;
  defaultCategory?: FeedbackCategory;
}

export function openFeedbackModal(options: OpenFeedbackOptions): void {
  context.value = { ...options.context };
  initialCategory.value =
    options.defaultCategory ??
    (options.context.pageType === "strategy" ? "map_error" : "suggestion");
  isOpen.value = true;
}

export function closeFeedbackModal(): void {
  isOpen.value = false;
}

export function detachMapContext(): void {
  const current = context.value;
  context.value = {
    pageType: current.pageType === "strategy" ? "unknown" : current.pageType,
    pageUrl: current.pageUrl,
  };
}

export function formatFeedbackContextSummary(ctx: FeedbackContext): {
  isMapSpecific: boolean;
  label: string;
} {
  if (ctx.layoutId || ctx.layoutName || (ctx.pageType === "strategy" && ctx.gameMapName)) {
    const parts: string[] = [];
    if (ctx.gameMapName || ctx.gameMapId) parts.push(ctx.gameMapName || ctx.gameMapId!);
    if (ctx.modeLabel || ctx.mode) parts.push(ctx.modeLabel || ctx.mode!);
    if (ctx.layoutName) parts.push(ctx.layoutName);
    const subParts: string[] = [];
    if (ctx.entranceLabel || ctx.entranceType) {
      subParts.push(`${ctx.entranceLabel || ctx.entranceType}入口`);
    }
    if (ctx.floorLabel || ctx.floor) subParts.push(ctx.floorLabel || ctx.floor!);
    if (ctx.routeName) subParts.push(ctx.routeName);
    else if (ctx.showRoute === false) subParts.push("隐藏路线");
    const suffix = subParts.length ? `（${subParts.join(" / ")}）` : "";
    return {
      isMapSpecific: true,
      label: `当前关联：${parts.join(" · ")}${suffix}`,
    };
  }
  const pageName = FEEDBACK_PAGE_TYPE_LABELS[ctx.pageType] || "全项目通用";
  const scopeParts: string[] = [pageName];
  if (ctx.gameMapName) scopeParts.push(ctx.gameMapName);
  if (ctx.modeLabel) scopeParts.push(ctx.modeLabel);
  if (ctx.entranceLabel) scopeParts.push(ctx.entranceLabel);
  return {
    isMapSpecific: false,
    label: `全项目通用反馈（来自：${scopeParts.join(" · ")}）`,
  };
}

export function useFeedbackModal() {
  const summary = computed(() => formatFeedbackContextSummary(context.value));
  return {
    isOpen,
    initialCategory,
    context,
    summary,
    openFeedbackModal,
    closeFeedbackModal,
    detachMapContext,
  };
}
