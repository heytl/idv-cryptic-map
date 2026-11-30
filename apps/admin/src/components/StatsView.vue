<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  NAlert,
  NButton,
  NCard,
  NDataTable,
  NDatePicker,
  NEmpty,
  NPagination,
  NProgress,
  NSelect,
  NSpin,
  NTag,
  type DataTableColumns,
} from "naive-ui";
import {
  beijingDay,
  dayOffset,
  formatBeijingDateDot,
  type StatsReport,
  type StatRow,
} from "@idv-map/shared/dynamic";
import { API_BASE, request } from "../api-v2";
import { storeV2 } from "../store-v2";
import { useIsNarrow } from "../ui";

type NamedStatRow = StatRow & { label: string };
interface StatsQuery {
  from: string;
  to: string;
  gameMapId: string | null;
  mode: string | null;
}

const narrow = useIsNarrow();
const today = beijingDay();
const minDay = dayOffset(today, -89);
const from = ref(dayOffset(today, -6));
const to = ref(today);
const gameMapId = ref<string | null>(null);
const mode = ref<string | null>(null);
const report = ref<StatsReport | null>(null);
const appliedQuery = ref<StatsQuery | null>(null);
const busy = ref(false);
const exporting = ref(false);
const error = ref("");
const exportError = ref("");
const activeDay = ref<string | null>(null);
const layoutPage = ref(1);
const layoutPageSize = 8;
const layoutSortAsc = ref(false);
const localApi =
  ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
  (!API_BASE || API_BASE.includes("localhost") || API_BASE.includes("127.0.0.1"));

const mapOptions = computed(() =>
  storeV2.gameMaps.map((map) => ({
    label: map.deletedAt ? `${map.name}（已移除）` : map.name,
    value: map.id,
  })),
);
const fromDate = computed<number | null>({
  get: () => (from.value ? dateValue(from.value) : null),
  set: (value) => {
    from.value = value != null ? dateKey(value) : "";
  },
});
const toDate = computed<number | null>({
  get: () => (to.value ? dateValue(to.value) : null),
  set: (value) => {
    to.value = value != null ? dateKey(value) : "";
  },
});

function dateValue(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year!, month! - 1, day!).getTime();
}
function dateKey(value: number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function dateDisabled(value: number, min: string, max: string): boolean {
  const key = dateKey(value);
  return key < min || key > max;
}
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function validateRange(f: string, t: string): string {
  if (!f || !t) return "请选择开始和结束日期";
  if (f > t) return "开始日期不能晚于结束日期";
  if (f < minDay || t > today) return "日期需在最近 90 天内";
  return "";
}

const currentQuery = (): StatsQuery => ({
  from: from.value,
  to: to.value,
  gameMapId: gameMapId.value,
  mode: mode.value,
});

const queryParams = (q: StatsQuery) =>
  new URLSearchParams({
    from: q.from,
    to: q.to,
    ...(q.gameMapId ? { gameMapId: q.gameMapId } : {}),
    ...(q.mode ? { mode: q.mode } : {}),
  });

const queryMatchesApplied = computed(() => {
  const a = appliedQuery.value;
  return (
    !!a &&
    a.from === from.value &&
    a.to === to.value &&
    a.gameMapId === gameMapId.value &&
    a.mode === mode.value
  );
});

let requestSeq = 0;
let exportSeq = 0;

async function load() {
  const seq = ++requestSeq;
  exportSeq++;
  exporting.value = false;
  exportError.value = "";
  const validation = validateRange(from.value, to.value);
  if (validation) {
    busy.value = false;
    report.value = null;
    appliedQuery.value = null;
    activeDay.value = null;
    error.value = validation;
    return;
  }
  const snapshot = currentQuery();
  busy.value = true;
  error.value = "";
  try {
    const data = await request<StatsReport>(`/api/admin/stats?${queryParams(snapshot)}`);
    if (seq !== requestSeq) return;
    report.value = data;
    appliedQuery.value = snapshot;
    activeDay.value = null;
    layoutPage.value = 1;
  } catch (e) {
    if (seq !== requestSeq) return;
    report.value = null;
    appliedQuery.value = null;
    activeDay.value = null;
    error.value = e instanceof Error ? e.message : "统计加载失败";
  } finally {
    if (seq === requestSeq) busy.value = false;
  }
}

function range(days: number) {
  const nextFrom = dayOffset(today, 1 - days);
  const changed = to.value !== today || from.value !== nextFrom;
  to.value = today;
  from.value = nextFrom;
  if (!changed) void load();
}

watch([from, to, gameMapId, mode], () => {
  void load();
});

async function download() {
  const q = appliedQuery.value;
  if (!q || !queryMatchesApplied.value || busy.value || exporting.value) return;
  const seq = ++exportSeq;
  const exportQuery = queryParams(q).toString();
  exporting.value = true;
  exportError.value = "";
  try {
    const data = await request(`/api/admin/stats/export?${exportQuery}`);
    if (seq !== exportSeq) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `visits-${q.from}-${q.to}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    if (seq !== exportSeq) return;
    exportError.value = e instanceof Error ? e.message : "导出失败";
  } finally {
    if (seq === exportSeq) exporting.value = false;
  }
}

const namedRows = (rows: StatRow[] = []): NamedStatRow[] => rows.map(row => ({...row,label:row.label ?? row.key}));
const mapRows = computed(() => namedRows(report.value?.gameMaps));
const layoutRows = computed(() => namedRows(report.value?.layouts));
const sortedLayoutRows = computed(() =>
  [...layoutRows.value].sort((a, b) => (layoutSortAsc.value ? a.count - b.count : b.count - a.count)),
);
const pagedLayoutRows = computed(() => {
  const start = (layoutPage.value - 1) * layoutPageSize;
  return sortedLayoutRows.value.slice(start, start + layoutPageSize);
});
const layoutRankBase = computed(() => (layoutPage.value - 1) * layoutPageSize);
const layoutRankNumber = (index: number) =>
  layoutSortAsc.value ? sortedLayoutRows.value.length - (layoutRankBase.value + index) : layoutRankBase.value + index + 1;
const modeRows = computed(() => namedRows(report.value?.modes));
const entranceRows = computed(() => namedRows(report.value?.entrances));
const modeOptions = computed(() => report.value?.modeOptions ?? []);
const average = computed(() => {
  const days = report.value?.daily.length ?? 0;
  return days ? ((report.value?.total ?? 0) / days).toFixed(1) : "0";
});
const peakDay = computed(() =>
  [...(report.value?.daily ?? [])].sort((a, b) => b.count - a.count)[0],
);

const chartWrapRef = ref<HTMLElement | null>(null);
const chartWidth = ref(0);
let chartObserver: ResizeObserver | undefined;
watch(chartWrapRef, (el, _, onCleanup) => {
  chartObserver?.disconnect();
  chartObserver = undefined;
  if (!el) return;
  const update = () => { chartWidth.value = Math.round(el.clientWidth); };
  update();
  if (typeof ResizeObserver !== "undefined") {
    chartObserver = new ResizeObserver(update);
    chartObserver.observe(el);
    onCleanup(() => {
      chartObserver?.disconnect();
      chartObserver = undefined;
    });
  }
});
onBeforeUnmount(() => {
  chartObserver?.disconnect();
  chartObserver = undefined;
});
const compactChart = computed(() => (chartWidth.value > 0 ? chartWidth.value < 600 : narrow.value));
const chartGeometry = computed(() =>
  compactChart.value
    ? { width: 420, height: 224, left: 44, right: 392, top: 18, bottom: 184, maxLabels: 5, labelY: 210 }
    : { width: 920, height: 300, left: 54, right: 890, top: 24, bottom: 244, maxLabels: 12, labelY: 278 },
);
const chartPoints = computed(() => {
  const days = report.value?.daily ?? [];
  if (!days.length) return [];
  const rawMax = Math.max(0, ...days.map((day) => day.count));
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, rawMax)));
  const max = rawMax <= 5 ? 5 : Math.ceil((rawMax / magnitude) * 2) / 2 * magnitude;
  const { left, right, top, bottom } = chartGeometry.value;
  const width = right - left;
  const height = bottom - top;
  return days.map((day, index) => ({
    day,
    x: days.length === 1 ? (left + right) / 2 : left + (index / (days.length - 1)) * width,
    y: bottom - (day.count / max) * height,
    peak: day.count > 0 && day.count === rawMax,
    max,
    left,
    right,
    top,
    bottom,
  }));
});
const chartMax = computed(() => chartPoints.value[0]?.max ?? 1);
const chartTicks = computed(() => {
  const { top, bottom } = chartGeometry.value;
  return Array.from({ length: 5 }, (_, index) => ({
    value: (chartMax.value * (4 - index)) / 4,
    y: top + ((bottom - top) * index) / 4,
  }));
});
const trendPath = computed(() =>
  chartPoints.value
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(" "),
);
const trendArea = computed(() => {
  const points = chartPoints.value;
  if (!points.length) return "";
  const { bottom } = chartGeometry.value;
  return `${trendPath.value} L${points[points.length - 1]!.x.toFixed(1)},${bottom} L${points[0]!.x.toFixed(1)},${bottom} Z`;
});
const xLabels = computed(() => {
  const points = chartPoints.value;
  const every = Math.max(1, Math.ceil(points.length / chartGeometry.value.maxLabels));
  return points.filter((_, index) => index === 0 || index === points.length - 1 || index % every === 0);
});
const activePoint = computed(
  () => chartPoints.value.find((point) => point.day.key === activeDay.value) ?? chartPoints.value.at(-1),
);

function topPercent(row: NamedStatRow, rows: NamedStatRow[]): number {
  const max = Math.max(1, ...rows.map((item) => item.count));
  return Math.max(2, (row.count / max) * 100);
}

const layoutColumns: DataTableColumns<NamedStatRow> = [
  {
    title: "排名",
    key: "rank",
    width: 72,
    render: (_row, index) =>
      h("span", { class: index < 3 ? "rank-number is-top" : "rank-number" }, String(index + 1).padStart(2, "0")),
  },
  { title: "地图布局", key: "label", ellipsis: { tooltip: true } },
  {
    title: "访问次数",
    key: "count",
    width: 150,
    align: "right",
    sorter: (a, b) => a.count - b.count,
    render: (row) => row.count.toLocaleString(),
  },
  {
    title: "占比",
    key: "share",
    width: 210,
    align: "right",
    render: (row) =>
      h("div", { class: "stats-share-cell" }, [
        h("span", { class: "stats-share-track" }, [
          h("span", { style: { width: percent(row.share) } }),
        ]),
        h("strong", percent(row.share)),
      ]),
  },
];

onMounted(load);
</script>

<template>
  <section class="admin-page stats-page">
    <div class="stats-source-notice">
      <n-tag v-if="localApi" size="small" type="warning" :bordered="false">本地演示数据</n-tag>
      <n-tag v-else size="small" type="info" :bordered="false">正式主站数据</n-tag>
      <span v-if="localApi">仅用于预览交互与图表，不代表线上访问情况；服务重启后重置。</span>
      <span v-else>记录在线查阅次数，不代表游戏内布局出现概率；刷新、重新进入分别计数，不统计访客个人身份。</span>
      <span v-if="report?.clients?.length" class="stats-client-summary">来源：{{ report.clients.map(row => `${row.key === 'wechat' ? '微信小程序' : 'Web'} ${row.count}`).join(' · ') }}</span>
      <span class="stats-source-spacer"></span>
      <span>北京时间 · 明细保留 90 天</span>
    </div>

    <form class="stats-filters" @submit.prevent="load">
      <div class="quick-ranges" aria-label="快速选择日期范围">
        <n-button size="small" secondary :disabled="busy" @click="range(7)">近 7 天</n-button>
        <n-button size="small" secondary :disabled="busy" @click="range(30)">近 30 天</n-button>
      </div>
      <label class="stats-filter-field">
        <span>开始日期</span>
        <n-date-picker v-model:value="fromDate" type="date" :is-date-disabled="(value: number) => dateDisabled(value, minDay, to || today)" />
      </label>
      <label class="stats-filter-field">
        <span>结束日期</span>
        <n-date-picker v-model:value="toDate" type="date" :is-date-disabled="(value: number) => dateDisabled(value, from || minDay, today)" />
      </label>
      <label class="stats-filter-field">
        <span>地图</span>
        <n-select v-model:value="gameMapId" :options="mapOptions" clearable placeholder="全部地图" aria-label="统计地图" />
      </label>
      <label class="stats-filter-field">
        <span>难度</span>
        <n-select
          v-model:value="mode"
          clearable
          placeholder="全部难度"
          aria-label="统计难度"
          :options="modeOptions"
        />
      </label>
      <n-button attr-type="submit" type="primary" :loading="busy">刷新</n-button>
      <n-button :disabled="busy || exporting || !report || !queryMatchesApplied || !!error" :loading="exporting" @click="download">导出明细</n-button>
    </form>

    <n-alert v-if="error" type="error" :show-icon="true">{{ error }}</n-alert>
    <n-alert v-if="exportError" type="error" :show-icon="true" closable @close="exportError = ''">{{ exportError }}</n-alert>
    <n-spin :show="busy" class="stats-spin">
      <template v-if="report">
        <div class="stats-kpis">
          <n-card class="surface-card stats-kpi" :bordered="false">
            <div class="stats-kpi-content">
              <span class="stats-kpi-label">总访问量</span>
              <strong>{{ report.total.toLocaleString() }}</strong>
              <span class="stats-kpi-foot">{{ report.query.from }} 至 {{ report.query.to }}</span>
            </div>
          </n-card>
          <n-card class="surface-card stats-kpi" :bordered="false">
            <div class="stats-kpi-content">
              <span class="stats-kpi-label">日均访问</span>
              <strong>{{ average }}</strong>
              <span class="stats-kpi-foot">按所选区间 {{ report.daily.length }} 天计算</span>
            </div>
          </n-card>
          <n-card class="surface-card stats-kpi" :bordered="false">
            <div class="stats-kpi-content">
              <span class="stats-kpi-label">访问峰值</span>
              <strong>{{ peakDay?.count.toLocaleString() ?? 0 }}</strong>
              <span class="stats-kpi-foot">{{ peakDay?.key ?? "暂无记录" }}</span>
            </div>
          </n-card>
          <n-card class="surface-card stats-kpi stats-kpi-start" :bordered="false">
            <div class="stats-kpi-content">
              <span class="stats-kpi-label">统计开始于</span>
              <strong>{{ report.startedAt ? (formatBeijingDateDot(report.startedAt) || "—") : "—" }}</strong>
              <span class="stats-kpi-foot">访问明细保留 90 天</span>
            </div>
          </n-card>
        </div>

        <n-card class="surface-card stats-trend-card" :bordered="false">
          <template #header>
            <div class="stats-panel-heading">
              <div>
                <h2>访问趋势</h2>
                <p>按天汇总 · {{ report.query.from }} 至 {{ report.query.to }}</p>
              </div>
              <div v-if="activePoint" class="trend-readout" aria-live="polite">
                <span>{{ activePoint.day.key }}</span>
                <strong>{{ activePoint.day.count.toLocaleString() }} 次</strong>
              </div>
            </div>
          </template>
          <n-empty v-if="report.total === 0" description="所选日期范围暂无访问记录" />
          <div v-else ref="chartWrapRef" class="trend-chart-wrap">
            <svg
              class="trend-chart"
              :class="{ compact: compactChart }"
              :viewBox="`0 0 ${chartGeometry.width} ${chartGeometry.height}`"
              role="img"
              :aria-label="`每日访问趋势图，共 ${report.total} 次访问`"
              @mouseleave="activeDay = null"
            >
              <defs>
                <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#cfa762" stop-opacity=".24" />
                  <stop offset="100%" stop-color="#cfa762" stop-opacity="0" />
                </linearGradient>
              </defs>
              <g v-for="tick in chartTicks" :key="tick.value" class="trend-gridline">
                <line :x1="chartGeometry.left" :x2="chartGeometry.right" :y1="tick.y" :y2="tick.y" />
                <text :x="chartGeometry.left - 10" :y="tick.y + 4" text-anchor="end">{{ Math.round(tick.value) }}</text>
              </g>
              <path class="trend-area" :d="trendArea" />
              <path class="trend-line" :d="trendPath" />
              <g v-for="point in chartPoints" :key="point.day.key">
                <circle
                  class="trend-point"
                  :class="{ active: activeDay === point.day.key, peak: point.peak }"
                  :cx="point.x"
                  :cy="point.y"
                  :r="activeDay === point.day.key || point.peak ? 5 : 3.5"
                  tabindex="0"
                  :aria-label="`${point.day.key}：${point.day.count} 次访问`"
                  @mouseenter="activeDay = point.day.key"
                  @focus="activeDay = point.day.key"
                  @blur="activeDay = null"
                >
                  <title>{{ point.day.key }} · {{ point.day.count }} 次</title>
                </circle>
              </g>
              <text v-for="point in xLabels" :key="`label-${point.day.key}`" class="trend-x-label" :x="point.x" :y="chartGeometry.labelY" text-anchor="middle">
                {{ point.day.key.slice(5) }}
              </text>
            </svg>
          </div>
          <div class="trend-legend"><span></span>访问次数</div>
        </n-card>

        <div class="stats-rankings-grid">
          <n-card class="surface-card stats-ranking-card" :bordered="false">
            <template #header>
              <div class="stats-panel-heading">
                <div><h2>地图排行</h2><p>按访问量由高到低</p></div>
                <span class="stats-panel-count">{{ mapRows.length }} 张</span>
              </div>
            </template>
            <div v-if="mapRows.length" class="compact-rank-list">
              <div v-for="(row, index) in mapRows" :key="row.key" class="compact-rank-row">
                <span class="rank-number" :class="{ 'is-top': index < 3 }">{{ String(index + 1).padStart(2, "0") }}</span>
                <div class="rank-main">
                  <div class="rank-label-line"><strong>{{ row.label }}</strong><span>{{ row.count.toLocaleString() }}</span></div>
                  <n-progress :percentage="topPercent(row, mapRows)" :show-indicator="false" :height="6" :border-radius="6" color="#cfa762" rail-color="#252b35" />
                </div>
                <span class="rank-share">{{ percent(row.share) }}</span>
              </div>
            </div>
            <n-empty v-else description="暂无地图访问" />
          </n-card>

          <n-card class="surface-card stats-ranking-card" :bordered="false">
            <template #header>
              <div class="stats-panel-heading">
                <div><h2>难度分布</h2><p>所选区间的访问组成</p></div>
                <span class="stats-panel-count">{{ modeRows.length }} 种</span>
              </div>
            </template>
            <div v-if="modeRows.length" class="compact-rank-list">
              <div v-for="(row, index) in modeRows" :key="row.key" class="compact-rank-row">
                <span class="rank-number" :class="{ 'is-top': index < 3 }">{{ String(index + 1).padStart(2, "0") }}</span>
                <div class="rank-main">
                  <div class="rank-label-line"><strong>{{ row.label }}</strong><span>{{ row.count.toLocaleString() }}</span></div>
                  <n-progress :percentage="topPercent(row, modeRows)" :show-indicator="false" :height="6" :border-radius="6" color="#52b788" rail-color="#252b35" />
                </div>
                <span class="rank-share">{{ percent(row.share) }}</span>
              </div>
            </div>
            <n-empty v-else description="暂无难度数据" />
          </n-card>
        </div>

        <n-card class="surface-card stats-layout-card" :bordered="false">
          <template #header>
            <div class="stats-panel-heading">
              <div><h2>布局排行</h2><p>按布局汇总访问，名称自动关联当前内容配置</p></div>
              <span class="stats-panel-count">{{ layoutRows.length }} 个布局</span>
            </div>
          </template>
          <template v-if="layoutRows.length && narrow">
            <div v-if="sortedLayoutRows.length > 1" class="mobile-rank-toolbar">
              <n-button size="tiny" quaternary @click="layoutSortAsc = !layoutSortAsc; layoutPage = 1">
                按访问量：{{ layoutSortAsc ? "由低到高 ↑" : "由高到低 ↓" }}
              </n-button>
            </div>
            <div class="compact-rank-list mobile-layout-rank-list">
              <div v-for="(row, index) in pagedLayoutRows" :key="row.key" class="compact-rank-row">
                <span class="rank-number" :class="{ 'is-top': layoutRankNumber(index) <= 3 }">{{ String(layoutRankNumber(index)).padStart(2, "0") }}</span>
                <div class="rank-main">
                  <div class="rank-label-line"><strong>{{ row.label }}</strong><span>{{ row.count.toLocaleString() }}</span></div>
                  <n-progress :percentage="topPercent(row, sortedLayoutRows)" :show-indicator="false" :height="6" :border-radius="6" color="#cfa762" rail-color="#252b35" />
                </div>
                <span class="rank-share">{{ percent(row.share) }}</span>
              </div>
            </div>
            <div v-if="sortedLayoutRows.length > layoutPageSize" class="mobile-pagination-wrap">
              <n-pagination v-model:page="layoutPage" :page-count="Math.ceil(sortedLayoutRows.length / layoutPageSize)" size="small" />
            </div>
          </template>
          <n-data-table
            v-else-if="layoutRows.length"
            :columns="layoutColumns"
            :data="layoutRows"
            :row-key="(row: NamedStatRow) => row.key"
            :bordered="false"
            :single-line="false"
            :pagination="{ pageSize: 8 }"
            size="small"
          />
          <n-empty v-else description="暂无布局访问记录" />
        </n-card>

        <n-card class="surface-card stats-entrance-card" :bordered="false">
          <template #header>
            <div class="stats-panel-heading">
              <div><h2>入口分布</h2><p>用户首次进入时选择的入口类型</p></div>
              <span class="stats-panel-count">{{ entranceRows.length }} 类</span>
            </div>
          </template>
          <div v-if="entranceRows.length" class="entrance-rank-grid">
            <div v-for="row in entranceRows" :key="row.key" class="entrance-rank-item">
              <div class="rank-label-line"><strong>{{ row.label }}</strong><span>{{ row.count.toLocaleString() }} · {{ percent(row.share) }}</span></div>
              <n-progress :percentage="topPercent(row, entranceRows)" :show-indicator="false" :height="7" :border-radius="7" color="#6fa3c7" rail-color="#252b35" />
            </div>
          </div>
          <n-empty v-else description="暂无入口统计" />
        </n-card>
      </template>
      <n-card v-else-if="!busy" class="surface-card" :bordered="false">
        <n-empty description="选择日期范围后查询访问统计" />
      </n-card>
    </n-spin>
  </section>
</template>
