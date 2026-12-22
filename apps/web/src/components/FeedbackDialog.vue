<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CONTACT_MAX,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  FEEDBACK_COOLDOWN_MS,
  type FeedbackCategory,
  type FeedbackClientMeta,
  type FeedbackSubmissionReceipt,
} from "@idv-map/shared";
import { mapsV2Version } from "../data/maps-v2";
import {
  closeFeedbackModal,
  detachMapContext,
  useFeedbackModal,
} from "../composables/useFeedbackModal";

const COOLDOWN_STORAGE_KEY = "idv_feedback_cooldown_v1";
const CLIENT_TOKEN_STORAGE_KEY = "idv_feedback_client_v1";

const PLACEHOLDERS: Record<FeedbackCategory, string> = {
  map_error:
    "请描述路线偏差、点位错误或底图问题（例如：2楼右上角电机位置偏移、路线穿墙等），系统已自动附带当前地图与楼层信息。",
  entrance_error:
    "请描述入口参考图、方向特征或筛选分类问题（例如：某入口特征与实际对局不一致）。",
  bug: "请描述异常现象和复现步骤（例如：在哪个页面点什么按钮后出现卡顿、显示异常或白屏）。",
  suggestion:
    "欢迎分享你对整个手册的改进想法、希望新增的功能或交互体验优化建议。",
  other: "请详细描述你遇到的问题或想反馈的内容（至少 10 个字）。",
};

const { isOpen, initialCategory, context, summary } = useFeedbackModal();

const dialogEl = ref<HTMLDialogElement | null>(null);
const category = ref<FeedbackCategory>("suggestion");
const content = ref("");
const contact = ref("");
const honeypot = ref("");
const submitting = ref(false);
const errorMsg = ref("");
const receipt = ref<FeedbackSubmissionReceipt | null>(null);
const openedAt = ref(0);
const cooldownSeconds = ref(0);

let cooldownTimer: ReturnType<typeof setInterval> | null = null;

const trimmedLength = computed(() => content.value.trim().length);
const placeholder = computed(() => PLACEHOLDERS[category.value]);
const canSubmit = computed(
  () =>
    !submitting.value &&
    cooldownSeconds.value <= 0 &&
    trimmedLength.value > 0 &&
    trimmedLength.value <= FEEDBACK_CONTENT_MAX,
);

function syncContent(event: Event) {
  const target = event.target as HTMLTextAreaElement | null;
  if (!target) return;
  content.value = target.value;
  if (errorMsg.value) errorMsg.value = "";
}

function stopCooldownTimer() {
  if (cooldownTimer !== null) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
}

function readCooldownRemaining(): number {
  try {
    const raw = window.localStorage.getItem(COOLDOWN_STORAGE_KEY);
    if (!raw) return 0;
    const until = Number.parseInt(raw, 10);
    if (!Number.isFinite(until)) return 0;
    const diff = Math.ceil((until - Date.now()) / 1000);
    return diff > 0 ? diff : 0;
  } catch {
    return 0;
  }
}

function startCooldownTicker() {
  stopCooldownTimer();
  const update = () => {
    const rem = readCooldownRemaining();
    cooldownSeconds.value = rem;
    if (rem <= 0) stopCooldownTimer();
  };
  update();
  if (cooldownSeconds.value > 0) {
    cooldownTimer = setInterval(update, 1000);
  }
}

function markCooldown() {
  try {
    window.localStorage.setItem(
      COOLDOWN_STORAGE_KEY,
      String(Date.now() + FEEDBACK_COOLDOWN_MS),
    );
  } catch {
    // 存储不可用时忽略
  }
  startCooldownTicker();
}

function getOrCreateClientToken(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_TOKEN_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
    let token = "";
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      token = crypto.randomUUID().split("-").join("");
    } else {
      token = `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
    }
    window.localStorage.setItem(CLIENT_TOKEN_STORAGE_KEY, token);
    return token;
  } catch {
    return "";
  }
}

function collectClientMeta(): FeedbackClientMeta {
  const width = typeof window !== "undefined" ? window.innerWidth : undefined;
  const height = typeof window !== "undefined" ? window.innerHeight : undefined;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio : undefined;
  const standalone =
    typeof window !== "undefined" &&
    (Boolean(window.matchMedia?.("(display-mode: standalone)").matches) ||
      Boolean((window.navigator as { standalone?: boolean }).standalone));
  return {
    viewportWidth: width,
    viewportHeight: height,
    dpr,
    orientation: width && height ? (width >= height ? "landscape" : "portrait") : undefined,
    isStandalonePwa: standalone,
    mapsDataVersion: mapsV2Version.value || undefined,
  };
}

function onDetachMap() {
  detachMapContext();
  if (category.value === "map_error" || category.value === "entrance_error") {
    category.value = "suggestion";
  }
}

function dismiss() {
  if (dialogEl.value?.open) {
    dialogEl.value.close();
  }
  closeFeedbackModal();
}

function onBackdropClick(event: MouseEvent) {
  const el = dialogEl.value;
  if (!el || event.target !== el) return;
  const box = el.getBoundingClientRect();
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  ) {
    dismiss();
  }
}

async function submitFeedback() {
  errorMsg.value = "";
  const trimmed = content.value.trim();
  if (trimmed.length < FEEDBACK_CONTENT_MIN) {
    errorMsg.value = `请至少填写 ${FEEDBACK_CONTENT_MIN} 个字，方便我们准确定位问题。`;
    return;
  }
  if (trimmed.length > FEEDBACK_CONTENT_MAX) {
    errorMsg.value = `问题描述请控制在 ${FEEDBACK_CONTENT_MAX} 字以内。`;
    return;
  }
  if (contact.value.trim().length > FEEDBACK_CONTACT_MAX) {
    errorMsg.value = `联系方式请控制在 ${FEEDBACK_CONTACT_MAX} 字以内。`;
    return;
  }
  if (cooldownSeconds.value > 0) {
    errorMsg.value = `提交过于频繁，请 ${cooldownSeconds.value} 秒后再试。`;
    return;
  }

  submitting.value = true;
  try {
    const response = await fetch("/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category: category.value,
        content: trimmed,
        contact: contact.value.trim() || undefined,
        website: honeypot.value || undefined,
        openedDurationMs: Math.max(0, Date.now() - openedAt.value),
        clientToken: getOrCreateClientToken() || undefined,
        context: context.value,
        clientMeta: collectClientMeta(),
      }),
    });
    if (!response.ok) {
      let detail = "";
      let code = "";
      try {
        const parsed = (await response.json()) as { detail?: string; error?: string };
        detail = parsed.detail || "";
        code = parsed.error || "";
      } catch {
        // 忽略非 JSON 错误体
      }
      if (detail) {
        errorMsg.value = detail;
      } else if (code === "duplicate_feedback") {
        errorMsg.value = "刚刚已收到相同内容的反馈，请勿重复提交。";
      } else if (code === "rate_limited" || response.status === 429) {
        errorMsg.value = "提交过于频繁，请稍后再试。";
      } else if (code === "origin_not_allowed" || response.status === 403) {
        errorMsg.value = "来源校验未通过，请在本站页面重试。";
      } else if (code === "submitted_too_fast") {
        errorMsg.value = "提交过快，请确认内容后再试。";
      } else {
        errorMsg.value = "提交未成功，请检查网络或稍后重试。";
      }
      return;
    }
    const created = (await response.json()) as FeedbackSubmissionReceipt;
    receipt.value = created;
    content.value = "";
    honeypot.value = "";
    markCooldown();
  } catch {
    errorMsg.value = "网络连接失败，请检查网络后重试。";
  } finally {
    submitting.value = false;
  }
}

watch(
  [isOpen, dialogEl],
  ([open, el], prev) => {
    const prevOpen = prev?.[0] ?? false;
    if (open) {
      if (!prevOpen) {
        category.value = initialCategory.value;
        errorMsg.value = "";
        receipt.value = null;
        honeypot.value = "";
        openedAt.value = Date.now();
        startCooldownTicker();
      }
      if (el && !el.open) {
        try {
          el.showModal();
        } catch {
          el.setAttribute("open", "");
        }
      }
    } else {
      stopCooldownTimer();
      if (el?.open) {
        el.close();
      }
    }
  },
  { flush: "post", immediate: true },
);

onBeforeUnmount(() => {
  stopCooldownTimer();
});
</script>

<template>
  <dialog
    ref="dialogEl"
    class="feedback-dialog"
    aria-labelledby="feedback-dialog-title"
    @close="closeFeedbackModal"
    @cancel.prevent="dismiss"
    @click="onBackdropClick"
  >
    <div v-if="isOpen" class="feedback-shell">
      <header class="feedback-header">
        <div>
          <span class="feedback-eyebrow en-font">HANDBOOK FEEDBACK</span>
          <h2 id="feedback-dialog-title">意见与问题反馈</h2>
        </div>
        <button
          type="button"
          class="feedback-close"
          aria-label="关闭反馈弹窗"
          @click="dismiss"
        >
          ×
        </button>
      </header>

      <div v-if="receipt" class="feedback-success">
        <div class="success-badge" aria-hidden="true">✓</div>
        <h3>感谢你的反馈！</h3>
        <p class="success-receipt">
          已收到你的提交（反馈编号 <strong>#{{ receipt.id }}</strong>），我们会尽快核实处理。
        </p>
        <p class="success-note">
          如留下了联系方式，必要时我们会与你核对细节或同步修复进度。
        </p>
        <div class="success-actions">
          <button type="button" class="btn-primary" @click="dismiss">完成关闭</button>
        </div>
      </div>

      <form v-else class="feedback-form" @submit.prevent="submitFeedback">
        <div class="context-banner" :class="{ 'is-map': summary.isMapSpecific }">
          <span class="context-text">{{ summary.label }}</span>
          <button
            v-if="summary.isMapSpecific"
            type="button"
            class="context-detach"
            @click="onDetachMap"
          >
            取消关联
          </button>
        </div>

        <fieldset class="field-group">
          <legend class="field-label">反馈类型</legend>
          <div class="category-pills">
            <button
              v-for="cat in FEEDBACK_CATEGORIES"
              :key="cat"
              type="button"
              class="category-pill"
              :class="{ active: category === cat }"
              :aria-pressed="category === cat"
              @click="category = cat"
            >
              {{ FEEDBACK_CATEGORY_LABELS[cat] }}
            </button>
          </div>
        </fieldset>

        <div class="field-group">
          <div class="field-label-row">
            <label for="feedback-content" class="field-label">问题描述 <span class="required">*</span></label>
            <span
              class="char-counter"
              :class="{
                warn: trimmedLength > 0 && trimmedLength < FEEDBACK_CONTENT_MIN,
                over: trimmedLength > FEEDBACK_CONTENT_MAX,
              }"
            >
              {{ trimmedLength }} / {{ FEEDBACK_CONTENT_MAX }}
            </span>
          </div>
          <textarea
            id="feedback-content"
            v-model="content"
            rows="5"
            :maxlength="FEEDBACK_CONTENT_MAX"
            :placeholder="placeholder"
            required
            @input="syncContent"
            @change="syncContent"
          ></textarea>
          <p
            v-if="trimmedLength > 0 && trimmedLength < FEEDBACK_CONTENT_MIN"
            class="field-hint"
            role="status"
          >
            还需输入 {{ FEEDBACK_CONTENT_MIN - trimmedLength }} 个字（至少 {{ FEEDBACK_CONTENT_MIN }} 个字）
          </p>
        </div>

        <div class="field-group">
          <label for="feedback-contact" class="field-label">联系方式（选填）</label>
          <input
            id="feedback-contact"
            v-model="contact"
            type="text"
            :maxlength="FEEDBACK_CONTACT_MAX"
            placeholder="QQ / 微信 / 邮箱 / B站ID（便于核实或同步进度）"
          />
          <p class="privacy-note">联系方式仅管理员可见，不会公开展示。</p>
        </div>

        <!-- 防脚本蜜罐字段（视觉移出视口，普通用户不可见） -->
        <div class="hp-field" aria-hidden="true">
          <label for="feedback-website">Website</label>
          <input
            id="feedback-website"
            v-model="honeypot"
            type="text"
            name="website"
            tabindex="-1"
            autocomplete="off"
          />
        </div>

        <p v-if="errorMsg" class="feedback-error" role="alert">{{ errorMsg }}</p>

        <footer class="feedback-footer">
          <button type="button" class="btn-secondary" @click="dismiss">取消</button>
          <button
            type="submit"
            class="btn-primary"
            :disabled="!canSubmit"
          >
            {{
              submitting
                ? "正在提交…"
                : cooldownSeconds > 0
                  ? `请稍候 (${cooldownSeconds}s)`
                  : "提交反馈"
            }}
          </button>
        </footer>
      </form>
    </div>
  </dialog>
</template>

<style scoped>
.feedback-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(540px, calc(100% - 28px));
  max-height: 86dvh;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--gold-dark);
  border-radius: 6px;
  background: #171a1d;
  color: var(--text-light);
  box-shadow: 0 22px 64px rgba(0, 0, 0, 0.74);
  font-family: "Noto Serif SC", "Songti SC", "PingFang SC", "Microsoft YaHei", serif;
}
.feedback-dialog::backdrop {
  background: rgba(8, 10, 12, 0.74);
  backdrop-filter: blur(2px);
}
.feedback-shell {
  display: flex;
  flex-direction: column;
  max-height: 86dvh;
}
.feedback-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid #30312c;
  background: linear-gradient(180deg, rgba(195, 161, 104, 0.08), transparent);
}
.feedback-eyebrow {
  display: block;
  font-size: 11px;
  letter-spacing: 1.8px;
  color: var(--gold);
  margin-bottom: 3px;
}
.feedback-header h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #efe5d3;
}
.feedback-close {
  width: 36px;
  height: 36px;
  margin: -6px -8px 0 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #afa99b;
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
}
.feedback-close:hover {
  color: var(--gold-hover);
  background: rgba(195, 161, 104, 0.1);
}
.feedback-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 20px 18px;
  overflow-y: auto;
}
.context-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid #32342f;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.03);
  color: #c5bcab;
  font-size: 12.5px;
  line-height: 1.5;
}
.context-banner.is-map {
  border-color: rgba(195, 161, 104, 0.45);
  background: rgba(195, 161, 104, 0.09);
  color: #efe2c8;
}
.context-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.context-detach {
  flex: none;
  padding: 4px 8px;
  border: 1px solid rgba(195, 161, 104, 0.45);
  border-radius: 3px;
  background: transparent;
  color: var(--gold);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.context-detach:hover {
  background: rgba(195, 161, 104, 0.14);
  color: var(--gold-hover);
}
.field-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 0;
  padding: 0;
  margin: 0;
}
.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.field-label {
  font-size: 13.5px;
  font-weight: 500;
  color: #e4d9c5;
}
.required {
  color: #d9736b;
}
.char-counter {
  font-size: 12px;
  color: #968f82;
  font-variant-numeric: tabular-nums;
}
.char-counter.warn {
  color: #e0a94f;
}
.char-counter.over {
  color: #e06c65;
}
.field-hint {
  margin: 0;
  color: #e0a94f;
  font-size: 12px;
  line-height: 1.5;
}
.category-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.category-pill {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid #3a3c36;
  border-radius: 999px;
  background: #1d2125;
  color: #cfc6b5;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: border-color 150ms, background-color 150ms, color 150ms;
}
.category-pill:hover {
  border-color: var(--gold-dark);
  color: #f3e7d1;
}
.category-pill.active {
  border-color: var(--gold);
  background: var(--gold);
  color: #16130e;
  font-weight: 600;
}
.feedback-form textarea,
.feedback-form input[type="text"] {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid #3a3c36;
  border-radius: 4px;
  background: #111417;
  color: #efe6d7;
  font: inherit;
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
}
.feedback-form textarea:focus,
.feedback-form input[type="text"]:focus {
  outline: none;
  border-color: var(--gold);
  box-shadow: 0 0 0 2px rgba(195, 161, 104, 0.2);
}
.feedback-form textarea::placeholder,
.feedback-form input[type="text"]::placeholder {
  color: #7d776c;
}
.privacy-note {
  margin: 0;
  font-size: 12px;
  color: #938b7d;
}
.hp-field {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
.feedback-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid rgba(224, 108, 101, 0.45);
  border-radius: 4px;
  background: rgba(224, 108, 101, 0.12);
  color: #f4b7b2;
  font-size: 13px;
  line-height: 1.5;
}
.feedback-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid #2c2e2a;
}
.btn-secondary,
.btn-primary {
  min-height: 40px;
  padding: 8px 18px;
  border-radius: 4px;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  transition: background-color 150ms, border-color 150ms, color 150ms, opacity 150ms;
}
.btn-secondary {
  border: 1px solid #444239;
  background: transparent;
  color: var(--text-light);
}
.btn-secondary:hover {
  border-color: var(--gold-dark);
  color: var(--gold-hover);
}
.btn-primary {
  border: 1px solid var(--gold);
  background: var(--gold);
  color: #16130e;
  font-weight: 600;
}
.btn-primary:hover:not(:disabled) {
  background: var(--gold-hover);
  border-color: var(--gold-hover);
}
.btn-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.feedback-success {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 28px 24px 24px;
}
.success-badge {
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  border: 1px solid #52b788;
  border-radius: 50%;
  background: rgba(82, 183, 136, 0.14);
  color: #79d4a7;
  font-size: 22px;
  font-weight: 700;
}
.feedback-success h3 {
  margin: 4px 0 0;
  color: #f3ead9;
  font-size: 18px;
}
.success-receipt {
  margin: 0;
  color: #e4d9c5;
  font-size: 14px;
  line-height: 1.65;
}
.success-receipt strong {
  color: var(--gold);
}
.success-note {
  margin: 0;
  color: #9e9687;
  font-size: 12.5px;
  line-height: 1.6;
}
.success-actions {
  margin-top: 10px;
}
@media (max-width: 680px) {
  .feedback-dialog {
    inset: auto 0 0;
    margin: 0;
    width: 100%;
    max-width: none;
    max-height: 88dvh;
    border-radius: 14px 14px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
  }
  .feedback-shell {
    max-height: 88dvh;
  }
  .feedback-form {
    padding-bottom: max(18px, env(safe-area-inset-bottom));
  }
}
</style>
