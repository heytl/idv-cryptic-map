<script setup lang="ts">
import {
  layoutPublicationIssues,
  deriveOfficialLayoutPath,
  type GameMode,
  type Layout,
} from "@idv-map/shared/dynamic";
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSpin,
  NSelect,
  NSwitch,
  NTag,
  useMessage,
} from "naive-ui";
import Sortable from "sortablejs";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { mediaUrl } from "../layoutMedia";
import {
  activeMapsV2,
  clearPendingFocusLayout,
  dismissUndoRemoveV2,
  loadV2,
  markDirtyV2,
  nextIdV2,
  removeLayoutV2,
  storeV2,
  undoRemoveLayoutV2,
} from "../store-v2";
import { useIsNarrow } from "../ui";
import MapEditorV2 from "./MapEditorV2.vue";

const message = useMessage();
const narrow = useIsNarrow();
const editing = ref<Layout | null>(null);
const editingIsNew = ref(false);
const gameMapId = ref("lady-of-doom");
const searchKeyword = ref("");
const publishFilter = ref<"all" | "published" | "draft">("all");
const gameMapOptions = computed(() =>
  storeV2.gameMaps
    .filter((m) => !m.deletedAt)
    .map((m) => ({ label: m.name, value: m.id })),
);
watch(gameMapOptions, options=>{if(!options.some(m=>m.value===gameMapId.value))gameMapId.value=options[0]?.value??'';},{immediate:true});
const mapLayouts = computed(() =>
  activeMapsV2.value.filter((m) => m.gameMapId === gameMapId.value),
);
const activeMode = ref<GameMode>("hard");
const selectedGameMap = computed(() => storeV2.gameMaps.find(m => m.id === gameMapId.value));
const modeOptions = computed(() => selectedGameMap.value?.difficulties.filter(d=>!d.deletedAt).sort((a,b)=>a.sort-b.sort).map(d=>({value:d.difficultyId,label:storeV2.difficulties.find(v=>v.id===d.difficultyId)?.name??d.difficultyId}))??[]);
const modeSelectOptions = computed(() =>
  modeOptions.value.map((option) => ({
    value: option.value,
    label: `${option.label}（${mapLayouts.value.filter((l) => l.mode === option.value).length}）`,
  })),
);
const modeLabels = computed<Record<string,string>>(()=>Object.fromEntries(modeOptions.value.map(d=>[d.value,d.label])));
const entryLabels = computed<Record<string,string>>(()=>Object.fromEntries(storeV2.entranceTypes.map(e=>[e.id,e.name])));
watch(modeOptions, options=>{if(!options.some(o=>o.value===activeMode.value))activeMode.value=options[0]?.value??'';},{immediate:true});
const visibleMaps = computed(() =>
  mapLayouts.value.filter((map) => map.mode === activeMode.value),
);
function shortPath(map: Layout) {
  return deriveOfficialLayoutPath(map, { gameMaps: storeV2.gameMaps, difficulties: storeV2.difficulties });
}
const hasActiveFilter = computed(
  () => Boolean(searchKeyword.value.trim()) || publishFilter.value !== "all",
);
const filteredMaps = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase();
  return visibleMaps.value.filter((map) => {
    if (publishFilter.value === "published" && !map.published) return false;
    if (publishFilter.value === "draft" && map.published) return false;
    if (!keyword) return true;
    const text = `${map.displayName} ${map.remarks ?? ""} ${map.name} #${map.id} ${shortPath(map) ?? ""} ${map.officialLayoutId ?? ""}`.toLowerCase();
    return text.includes(keyword);
  });
});
function clearFilter(): void {
  searchKeyword.value = "";
  publishFilter.value = "all";
}
function layoutThumbUrl(map: Layout) {
  const entrance = map.entrances.find(e => !e.deletedAt && (e.vector?.svgKey || e.thumb?.key || e.image?.key));
  const key = entrance?.vector?.svgKey ?? entrance?.thumb?.key ?? entrance?.image?.key;
  return key ? { src: mediaUrl(key), vector: Boolean(entrance?.vector?.svgKey) } : undefined;
}
const layoutThumbs = computed(() => new Map(filteredMaps.value.map(map => [map.id, layoutThumbUrl(map)])));
function hasRoutes(map: Layout) {
  const { full, floors } = map.presentation ?? {};
  return [...Object.values(full ?? {}), ...Object.values(floors ?? {})].some(view =>
    Boolean(view?.routeSvgKey || view?.routes?.some(route => !route.deletedAt)),
  );
}
function singleOrientation(map: Layout) {
  const { horizontal, vertical } = map.presentation?.full ?? {};
  if (horizontal && !vertical) return " · 仅横屏全图";
  if (vertical && !horizontal) return " · 仅竖屏全图";
  return "";
}
const listWrap = ref<HTMLElement>();
let sortable: Sortable | null = null;

onMounted(() => {
  if (!storeV2.loaded && !storeV2.loading) void loadV2();
  void nextTick(initSortable);
});

watch(
  [activeMode, gameMapId, hasActiveFilter, () => filteredMaps.value.length],
  () => void nextTick(initSortable),
);
onBeforeUnmount(() => sortable?.destroy());

function initSortable(): void {
  sortable?.destroy();
  sortable = null;
  if (!listWrap.value || hasActiveFilter.value) return;
  sortable = Sortable.create(listWrap.value, {
    handle: ".drag-handle",
    animation: 150,
    ghostClass: "v2-sort-ghost",
    onEnd(event) {
      const { oldIndex, newIndex } = event;
      // Sortable 会直接移动 DOM；先还原，再让 Vue 根据数据顺序重新渲染。
      event.from.removeChild(event.item);
      event.from.insertBefore(
        event.item,
        event.from.children[oldIndex ?? 0] ?? null,
      );
      if (oldIndex == null || newIndex == null || oldIndex === newIndex) return;
      reorderVisibleMaps(oldIndex, newIndex);
    },
  });
}

/** 只调整当前难度内的相对顺序，不改变另一难度或已删除地图的位置。 */
function reorderVisibleMaps(oldIndex: number, newIndex: number): void {
  const current = visibleMaps.value;
  const moved = current[oldIndex];
  const target = current[newIndex];
  if (!moved || !target || moved === target) return;
  const from = storeV2.maps.indexOf(moved);
  storeV2.maps.splice(from, 1);
  const to = storeV2.maps.indexOf(target) + (newIndex > oldIndex ? 1 : 0);
  storeV2.maps.splice(to, 0, moved);
  visibleMaps.value.forEach((layout, index) => { layout.sort = (index + 1) * 10; });
  markDirtyV2();
  void nextTick(initSortable);
}

function moveMap(index: number, offset: -1 | 1): void {
  const nextIndex = index + offset;
  if (nextIndex < 0 || nextIndex >= visibleMaps.value.length) return;
  reorderVisibleMaps(index, nextIndex);
}

function togglePublish(map: Layout, value: boolean): void {
  if (value) {
    const issues = layoutPublicationIssues(map, selectedGameMap.value);
    if (issues.length > 0) {
      message.warning(
        `「${map.displayName}」还不能发布：${issues.join("；")}`,
        { duration: 10000, closable: true },
      );
      return;
    }
  }
  map.published = value;
  markDirtyV2();
}

function removeMap(map: Layout): void {
  removeLayoutV2(map);
  message.info(
    `已移除「${map.displayName}」，点击“保存修改”后生效；也可随时点击上方“撤销移除”。`,
    {
      duration: 6000,
      closable: true,
    },
  );
}

function undoRemoveMap(): void {
  const restored = undoRemoveLayoutV2();
  if (!restored) return;
  gameMapId.value = restored.gameMapId;
  activeMode.value = restored.mode;
  message.success(`已恢复「${restored.displayName}」`);
}

function createMap(): void {
  if (!activeMode.value) return;
  const id = nextIdV2();
  const mode = activeMode.value;
  editing.value = {
    id,
    gameMapId: gameMapId.value,
    mode,
    name: "",
    displayName: "",
    remarks: "",
    sort: (storeV2.maps.length + 1) * 10,
    published: false,
    modeLocked: false,
    floorImages: {},
    entrances: [],
  };
  editingIsNew.value = true;
}

function editMap(map: Layout): void {
  editingIsNew.value = false;
  editing.value = map;
}

function copyLayout(map: Layout) {
  const clone: Layout = JSON.parse(JSON.stringify(map));
  clone.id = nextIdV2(); clone.published=false; clone.modeLocked=false; delete clone.deletedAt;
  delete clone.officialNumber;
  delete clone.officialLayoutId;
  // 新布局身份需要重新确认路线与底图的绑定。
  const withdrawnAt = new Date().toISOString();
  for (const view of [...Object.values(clone.presentation?.full ?? {}), ...Object.values(clone.presentation?.floors ?? {})])
    for (const route of view?.routes ?? []) route.deletedAt ??= withdrawnAt;
  delete clone.layeredSource;
  clone.name = '';
  clone.displayName += '（副本）'; clone.entrances = clone.entrances.filter(e=>!e.deletedAt).map(e=>({...e,id:`entry-${crypto.randomUUID()}`}));
  editing.value=clone; editingIsNew.value=true;
}
function applyMap(map: Layout): void {
  const index = storeV2.maps.findIndex((item) => item.id === map.id);
  if (index !== -1 && storeV2.maps[index].modeLocked) {
    if (map.mode !== storeV2.maps[index].mode) {
      message.warning('布局已发布，不能修改难度；请取消编辑后复制布局');
      return;
    }
    map.modeLocked = true;
  }
  if (index === -1) storeV2.maps.push(map);
  else storeV2.maps[index] = map;
  editing.value = null;
  editingIsNew.value = false;
  activeMode.value = map.mode;
  markDirtyV2();
  message.success("已应用到草稿列表，请点击右上角“保存修改”正式生效");
}

function closeEditor(): void {
  editing.value = null;
  editingIsNew.value = false;
}

watch(
  [() => storeV2.loaded, () => storeV2.pendingFocusLayoutId],
  ([loaded, focusId]) => {
    if (!loaded || focusId == null) return;
    const target = activeMapsV2.value.find((item) => item.id === focusId);
    clearPendingFocusLayout();
    if (!target) {
      message.warning(`未找到布局 #${focusId}，可能已被移除`);
      return;
    }
    gameMapId.value = target.gameMapId;
    activeMode.value = target.mode;
    clearFilter();
    editMap(target);
  },
  { immediate: true },
);

</script>

<template>
  <n-alert v-if="storeV2.fatal" type="error" style="margin-bottom: 14px">
    {{ storeV2.fatal }}
    <n-button size="small" style="margin-left: 10px" @click="loadV2"
      >重试</n-button
    >
  </n-alert>
  <div v-else-if="storeV2.loading" class="loading-wrap"><n-spin /></div>

  <template v-else>
    <div class="toolbar v2-mode-toolbar">
      <div class="v2-toolbar-scope">
        <n-select
          v-model:value="gameMapId"
          :options="gameMapOptions"
          aria-label="所属地图"
          class="v2-map-select"
        />
        <n-select
          v-if="narrow || modeSelectOptions.length > 4"
          v-model:value="activeMode"
          :options="modeSelectOptions"
          aria-label="所属难度"
          class="v2-mode-select"
        />
        <n-radio-group v-else v-model:value="activeMode" name="v2-map-mode" class="v2-mode-group">
          <n-radio-button v-for="option in modeSelectOptions" :key="option.value" :value="option.value">{{ option.label }}</n-radio-button>
        </n-radio-group>
      </div>
      <div class="v2-toolbar-tools">
        <n-input
          v-model:value="searchKeyword"
          clearable
          placeholder="搜索布局名称或备注"
          aria-label="搜索布局"
          class="v2-search-input"
        />
        <n-select
          v-model:value="publishFilter"
          :options="[
            { label: '全部状态', value: 'all' },
            { label: '仅已发布', value: 'published' },
            { label: '仅草稿', value: 'draft' },
          ]"
          aria-label="筛选发布状态"
          class="v2-publish-filter"
        />
        <n-button
          type="primary"
          class="v2-create-btn"
          :disabled="!activeMode || !gameMapOptions.some((m) => m.value === gameMapId)"
          @click="createMap"
          >新增{{ modeLabels[activeMode] }}布局</n-button
        >
      </div>
    </div>

    <n-alert
      v-if="storeV2.lastRemoved"
      type="info"
      closable
      style="margin-bottom: 14px"
      @close="dismissUndoRemoveV2"
    >
      <div class="v2-undo-row">
        <span>已移除布局「{{ storeV2.lastRemoved.displayName }}」（保存修改后生效）。</span>
        <n-button size="small" type="primary" quaternary :disabled="storeV2.saving || storeV2.restoring" @click="undoRemoveMap">撤销移除</n-button>
      </div>
    </n-alert>

    <n-alert
      v-if="storeV2.version === 0"
      type="warning"
      style="margin-bottom: 14px"
    >
      当前尚未保存，请先选择地图并录入布局。
    </n-alert>

    <div
      v-if="filteredMaps.length"
      ref="listWrap"
      class="card-list v2-card-list"
      :aria-label="`${modeLabels[activeMode]}布局列表`"
    >
      <article
        v-for="(map, index) in filteredMaps"
        :key="map.id"
        class="map-card v2-map-card"
        :class="{ draft: !map.published }"
      >
        <div class="v2-order-controls">
          <span
            class="drag-handle"
            :class="{ disabled: hasActiveFilter }"
            :title="hasActiveFilter ? '筛选模式下暂停排序' : '拖动排序'"
            aria-hidden="true"
            >⠿</span
          >
          <div class="v2-order-buttons">
            <n-button
              size="tiny"
              quaternary
              :disabled="hasActiveFilter || index === 0"
              @click="moveMap(index, -1)"
              >上移</n-button
            >
            <n-button
              size="tiny"
              quaternary
              :disabled="hasActiveFilter || index === filteredMaps.length - 1"
              @click="moveMap(index, 1)"
            >
              下移
            </n-button>
          </div>
        </div>
        <div class="v2-card-thumb" :class="{ 'vector-thumb': layoutThumbs.get(map.id)?.vector }" aria-hidden="true">
          <img
            v-if="layoutThumbs.get(map.id)"
            :src="layoutThumbs.get(map.id)?.src"
            alt=""
            loading="lazy"
          />
          <span v-else class="v2-card-thumb-empty">无图</span>
        </div>
        <div class="meta">
          <div class="v2-card-title">
            <strong>{{ map.displayName }}</strong>
            <n-tag
              size="small"
              :bordered="false"
              :type="map.published ? 'success' : 'default'"
            >
              {{ map.published ? "已发布" : "草稿" }}
            </n-tag>
            <n-tag v-if="hasRoutes(map)" size="small" :bordered="false" type="info">含路线</n-tag>
          </div>
          <div class="sub">
            #{{ map.id }} · 入口：{{
              map.entrances
                .filter(item => !item.deletedAt).map((item) => entryLabels[item.type])
                .join("、") || "无"
            }}{{ singleOrientation(map) }}
          </div>
          <div class="sub">
            官方短链 <code v-if="shortPath(map)">{{ shortPath(map) }}</code><span v-else>未绑定</span>
            <span v-if="map.officialLayoutId"> · {{ map.officialLayoutId }}</span>
          </div>
          <div
            v-if="layoutPublicationIssues(map, selectedGameMap).length"
            class="sub v2-problem"
          >
            发布前还差：{{ layoutPublicationIssues(map, selectedGameMap).join("；") }}
          </div>
        </div>
        <div class="row-actions v2-map-actions">
          <label class="v2-publish-control">
            <span>发布</span>
            <n-switch
              size="small"
              :value="map.published"
              :aria-label="`${map.displayName}发布状态`"
              @update:value="(value: boolean) => togglePublish(map, value)"
            />
          </label>
          <n-button size="small" @click="editMap(map)">编辑</n-button><n-button size="small" @click="copyLayout(map)">复制</n-button>
          <n-popconfirm
            positive-text="确认移除"
            negative-text="取消"
            @positive-click="removeMap(map)"
          >
            <template #trigger>
              <n-button size="small" quaternary type="error">移除</n-button>
            </template>
            移除「{{ map.displayName }}」？保存修改
            后将从后台列表和前台隐藏，系统会自动保留上一版备份。
          </n-popconfirm>
        </div>
      </article>
    </div>
    <n-empty
      v-else-if="visibleMaps.length"
      description="没有符合当前搜索或筛选条件的布局"
      class="v2-empty"
    >
      <template #extra>
        <n-button @click="clearFilter">清除筛选条件</n-button>
      </template>
    </n-empty>
    <n-empty v-else :description="`还没有${modeLabels[activeMode]}布局`" class="v2-empty">
      <template #extra>
        <n-button type="primary" :disabled="!activeMode || !gameMapOptions.some((m) => m.value === gameMapId)" @click="createMap">
          新增{{ modeLabels[activeMode] }}布局
        </n-button>
      </template>
    </n-empty>

    <p v-if="filteredMaps.length" class="muted v2-list-hint">
      <template v-if="hasActiveFilter">
        正在筛选查看（共显示 {{ filteredMaps.length }} / {{ visibleMaps.length }} 项），清除筛选后可调整前台顺序；所有改动需点击“保存修改”生效。
      </template>
      <template v-else>
        按住 ⠿ 拖动，或使用“上移 / 下移”调整当前难度的前台顺序；排序、发布和移除都需点击“保存修改”生效。
      </template>
    </p>

  </template>

  <MapEditorV2
    v-if="editing"
    :map="editing"
    :is-new="editingIsNew"
    @apply="applyMap"
    @cancel="closeEditor"
  />
</template>
