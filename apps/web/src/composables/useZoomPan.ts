// ==========================================================================
// 地图拖拽缩放与边缘切层交互：
// 滚轮以指针为锚缩放、左键拖拽、双指捏合（中点锚定 + 抬指接续单指拖）、
// clampScale/clampPosition 边界钳制、fitScale 自适应铺满
// ==========================================================================
import { clampPosition as clampAxis, fitScale as computeFitScale, rotatedSize, rotationOffset, type QuarterTurn } from "@idv-map/shared";
import { computed, onBeforeUnmount, onMounted, reactive, type Ref } from 'vue';
import { createFloorSwipe } from './floorSwipe';

// 缩放配置：最小/最大缩放均为相对“自适应铺满比例(fitScale)”的倍数
export const ZOOM_CONFIG = {
  minScaleRatio: 0.95,
  maxScaleRatio: 4,
  wheelZoomFactor: 1.1, // 滚轮每格缩放倍率
  buttonZoomFactor: 1.3, // 工具栏 +/- 按钮每次缩放倍率
};

interface Refs {
  viewport: Ref<HTMLElement | null>;
  wrapper: Ref<HTMLElement | null>;
  img: Ref<HTMLImageElement | null>;
  size?: () => { width: number; height: number } | undefined;
  interaction?: (active: boolean) => void;
  swipe?: {
    blocked: () => boolean;
    previous: () => boolean;
    next: () => boolean;
    move: (offset: number) => void;
    end: (step: number) => void;
    cancel: () => void;
  };
}

export function useZoomPan({ viewport, wrapper, img, size, swipe, interaction }: Refs) {
  const floorSwipe = createFloorSwipe();
  let suppressClick = false;
  function cancelGesture() {
    isDragging = false;
    touchActive = false;
    if (viewport.value) viewport.value.style.cursor = 'grab';
    swipe?.cancel();
    interaction?.(false);
  }
  const state = reactive({
    scale: 1,
    x: 0,
    y: 0,
    fitScale: 1, // 当前图片在视口内自适应铺满的基准比例
    rotation: 0, // 旋转角度 (0, 90, 180, 270)
  });

  // 当前地图图片的自然尺寸 (带兜底值)
  function getMapSize() {
    return size?.() ?? {
      width: img.value?.naturalWidth || 900,
      height: img.value?.naturalHeight || 750,
    };
  }

  // 获取考虑当前旋转状态后的有效地图尺寸
  function getEffectiveMapSize() {
    const { width: mapW, height: mapH } = getMapSize();
    const effective = rotatedSize({ width: mapW, height: mapH }, state.rotation as QuarterTurn);
    return { mapW, mapH, effW: effective.width, effH: effective.height };
  }

  // 将缩放比例约束在 [fitScale * min, fitScale * max] 区间内
  function clampScale(scale: number) {
    const min = state.fitScale * ZOOM_CONFIG.minScaleRatio;
    const max = state.fitScale * ZOOM_CONFIG.maxScaleRatio;
    return Math.min(Math.max(scale, min), max);
  }

  // 将平移位置约束在地图边界内：
  // 某轴上缩放后的地图小于视口时居中，大于视口时不允许边缘拖进视口内
  function clampPosition() {
    const vp = viewport.value;
    if (!vp) return;
    const viewW = vp.clientWidth;
    const viewH = vp.clientHeight;
    const { effW, effH } = getEffectiveMapSize();
    const scaledW = effW * state.scale;
    const scaledH = effH * state.scale;

    state.x = clampAxis(state.x, scaledW, viewW);
    state.y = clampAxis(state.y, scaledH, viewH);
  }

  // 应用 transform 到 DOM (统一在此处做边界约束与旋转偏移)
  function applyTransform() {
    clampPosition();
    if (wrapper.value) {
      const { mapW, mapH } = getEffectiveMapSize();
      const s = state.scale;
      const r = state.rotation;

      const { x: offsetX, y: offsetY } = rotationOffset(
        { width: mapW * s, height: mapH * s }, r as QuarterTurn,
      );

      const tx = state.x + offsetX;
      const ty = state.y + offsetY;

      wrapper.value.style.transform = `translate(${tx}px, ${ty}px) scale(${s}) rotate(${r}deg)`;
    }
  }

  // 以视口内某点 (pointX, pointY) 为锚点缩放到 newScale，锚点下的地图内容保持不动
  function zoomAt(pointX: number, pointY: number, newScale: number) {
    newScale = clampScale(newScale);
    const mapX = (pointX - state.x) / state.scale;
    const mapY = (pointY - state.y) / state.scale;
    state.scale = newScale;
    state.x = pointX - mapX * newScale;
    state.y = pointY - mapY * newScale;
    applyTransform();
  }

  // 以视口中心为锚点按倍率缩放（工具栏 +/- 按钮）
  function zoomByFactor(factor: number) {
    cancelGesture();
    const vp = viewport.value;
    if (!vp) return;
    zoomAt(vp.clientWidth / 2, vp.clientHeight / 2, state.scale * factor);
  }

  // 顺时针旋转地图 90 度
  function rotateMap() {
    cancelGesture();
    const vp = viewport.value;
    if (!vp) return;
    state.rotation = (state.rotation + 90) % 360;

    const viewW = vp.clientWidth;
    const viewH = vp.clientHeight;
    const { effW, effH } = getEffectiveMapSize();

    // 重新计算在当前旋转方向下的自适应铺满基准
    state.fitScale = computeFitScale({ width: effW, height: effH }, { width: viewW, height: viewH });
    state.scale = clampScale(state.scale);

    // 水平与垂直居中
    state.x = (viewW - effW * state.scale) / 2;
    state.y = (viewH - effH * state.scale) / 2;

    applyTransform();
  }

  // 重置平移缩放 (铺满自适应并居中，resetRotation 控制是否重置旋转角度)
  function reset(resetRotation = false) {
    cancelGesture();
    const vp = viewport.value;
    if (!vp) return;
    if (resetRotation) {
      state.rotation = 0;
    }
    const viewW = vp.clientWidth;
    const viewH = vp.clientHeight;
    const { effW, effH } = getEffectiveMapSize();

    // 选择最限制的轴向比例作为自适应铺满基准
    state.fitScale = computeFitScale({ width: effW, height: effH }, { width: viewW, height: viewH });
    state.scale = state.fitScale;

    // 水平与垂直完全居中对齐
    state.x = (viewW - effW * state.scale) / 2;
    state.y = (viewH - effH * state.scale) / 2;

    applyTransform();
  }

  function syncViewportResize() {
    const vp = viewport.value;
    if (!vp || !vp.clientWidth || !vp.clientHeight) return;
    if (Math.abs(state.scale - state.fitScale) <= state.fitScale * 0.03 && state.rotation === 0) {
      reset(false);
      return;
    }
    const { effW, effH } = getEffectiveMapSize();
    state.fitScale = computeFitScale({ width: effW, height: effH }, { width: vp.clientWidth, height: vp.clientHeight });
    state.scale = clampScale(state.scale);
    applyTransform();
  }

  // ---- 事件绑定 ----
  let isDragging = false;
  let touchActive = false;
  let startX = 0;
  let startY = 0;
  let touchStartDist = 0;
  let touchStartScale = 1;
  let pinchMapX = 0; // 捏合起始中点对应的地图坐标
  let pinchMapY = 0;
  let pointerX = 0;
  let pointerY = 0;

  function begin(x: number, y: number) {
    pointerX = x; pointerY = y;
    suppressClick = false;
    floorSwipe.start(x, y, state.x);
  }
  function pan(x: number, y: number) {
    state.x = x - startX;
    state.y = y - startY;
    applyTransform();
    if (Math.hypot(x - pointerX, y - pointerY) > 8) suppressClick = true;
    const vp = viewport.value!;
    swipe?.move(floorSwipe.move(x, y, state.x, vp.clientWidth, swipe.previous(), swipe.next()));
  }

  function getTouchDistance(touches: TouchList) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  // 双指中点 (相对视口左上角的坐标)
  function getTouchMidpoint(touches: TouchList) {
    const rect = viewport.value!.getBoundingClientRect();
    return {
      x: (touches[0].clientX + touches[1].clientX) / 2 - rect.left,
      y: (touches[0].clientY + touches[1].clientY) / 2 - rect.top,
    };
  }

  function onMouseDown(e: MouseEvent) {
    if (e.button !== 0 || (e.target as Element)?.closest?.('button') || swipe?.blocked()) return;
    isDragging = true;
    interaction?.(true);
    begin(e.clientX, e.clientY);
    startX = e.clientX - state.x;
    startY = e.clientY - state.y;
    viewport.value!.style.cursor = 'grabbing';
    e.preventDefault();
  }

  function onMouseMove(e: MouseEvent) {
    if (!isDragging || swipe?.blocked()) return;
    pan(e.clientX, e.clientY);
  }

  function onMouseUp() {
    if (isDragging) {
      isDragging = false;
      if (!swipe?.blocked()) swipe?.end(floorSwipe.end(viewport.value!.clientWidth));
      if (viewport.value) viewport.value.style.cursor = 'grab';
      interaction?.(false);
    }
  }

  function onTouchStart(e: TouchEvent) {
    if ((e.target as Element)?.closest?.('button') || swipe?.blocked() || !e.touches.length) return;
    touchActive = true;
    interaction?.(true);
    if (e.touches.length === 1) {
      isDragging = true;
      begin(e.touches[0].clientX, e.touches[0].clientY);
      startX = e.touches[0].clientX - state.x;
      startY = e.touches[0].clientY - state.y;
    } else if (e.touches.length >= 2) {
      // 双指缩放
      isDragging = false;
      floorSwipe.multiple();
      suppressClick = true;
      swipe?.cancel();
      touchStartDist = getTouchDistance(e.touches);
      touchStartScale = state.scale;
      const mid = getTouchMidpoint(e.touches);
      pinchMapX = (mid.x - state.x) / state.scale;
      pinchMapY = (mid.y - state.y) / state.scale;
    }
  }

  function onTouchMove(e: TouchEvent) {
    if (!touchActive || (e.target as Element)?.closest?.('button') || swipe?.blocked()) return;
    if (isDragging && e.touches.length === 1) {
      pan(e.touches[0].clientX, e.touches[0].clientY);
      e.preventDefault();
    } else if (e.touches.length >= 2) {
      // 双指捏合缩放：以两指中点为锚点，同时支持双指平移
      const dist = getTouchDistance(e.touches);
      if (dist > 0 && touchStartDist > 0) {
        const mid = getTouchMidpoint(e.touches);
        state.scale = clampScale(touchStartScale * (dist / touchStartDist));
        state.x = mid.x - pinchMapX * state.scale;
        state.y = mid.y - pinchMapY * state.scale;
        applyTransform();
      }
      e.preventDefault();
    }
  }

  function onTouchEnd(e: TouchEvent) {
    if (!touchActive || (e.target as Element)?.closest?.('button') || swipe?.blocked()) return;
    if (e.touches.length >= 2) {
      onTouchStart(e);
    } else if (e.touches.length === 1) {
      // 双指抬起一指后无缝转为单指拖拽
      isDragging = true;
      startX = e.touches[0].clientX - state.x;
      startY = e.touches[0].clientY - state.y;
      floorSwipe.start(e.touches[0].clientX, e.touches[0].clientY, state.x);
      floorSwipe.multiple();
    } else {
      isDragging = false;
      touchActive = false;
      interaction?.(false);
      swipe?.end(floorSwipe.end(viewport.value!.clientWidth));
    }
  }

  function onTouchCancel() { suppressClick = true; cancelGesture(); }
  function onClick(e: MouseEvent) {
    if (suppressClick && !(e.target as Element)?.closest?.('button')) {
      e.preventDefault(); e.stopPropagation(); suppressClick = false;
    }
  }

  function onWheel(e: WheelEvent) {
    cancelGesture();
    e.preventDefault();
    const rect = viewport.value!.getBoundingClientRect();
    const factor = e.deltaY < 0 ? ZOOM_CONFIG.wheelZoomFactor : 1 / ZOOM_CONFIG.wheelZoomFactor;
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, state.scale * factor);
  }

  onMounted(() => {
    const vp = viewport.value;
    if (!vp) return;
    vp.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    vp.addEventListener('touchstart', onTouchStart, { passive: true });
    vp.addEventListener('touchmove', onTouchMove, { passive: false });
    vp.addEventListener('touchend', onTouchEnd);
    vp.addEventListener('touchcancel', onTouchCancel);
    vp.addEventListener('click', onClick, true);
    vp.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('blur', onTouchCancel);
  });

  onBeforeUnmount(() => {
    const vp = viewport.value;
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('blur', onTouchCancel);
    if (vp) {
      vp.removeEventListener('mousedown', onMouseDown);
      vp.removeEventListener('touchstart', onTouchStart);
      vp.removeEventListener('touchmove', onTouchMove);
      vp.removeEventListener('touchend', onTouchEnd);
      vp.removeEventListener('touchcancel', onTouchCancel);
      vp.removeEventListener('click', onClick, true);
      vp.removeEventListener('wheel', onWheel);
    }
  });

  const canZoomIn = computed(() => state.scale < state.fitScale * ZOOM_CONFIG.maxScaleRatio - 1e-4);
  const canZoomOut = computed(() => state.scale > state.fitScale * ZOOM_CONFIG.minScaleRatio + 1e-4);

  return { state, canZoomIn, canZoomOut, reset, syncViewportResize, rotateMap, zoomByFactor };
}
