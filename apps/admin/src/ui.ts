// Naive UI 主题与布局断点统一收口：采用暗室手记基调与古铜暖金强调色。
import type { GlobalThemeOverrides } from 'naive-ui';
import { ref, type Ref } from 'vue';

const fontStack =
  'Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, sans-serif';

export const themeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily: fontStack,
    fontWeightStrong: '600',
    fontSize: '14px',
    fontSizeMini: '13px',
    fontSizeTiny: '13px',
    fontSizeSmall: '13px',
    fontSizeMedium: '14px',
    fontSizeLarge: '15px',
    borderRadius: '10px',
    borderRadiusSmall: '8px',
    primaryColor: '#cfa762',
    primaryColorHover: '#dfbc7c',
    primaryColorPressed: '#b88f49',
    primaryColorSuppl: '#cfa762',
    infoColor: '#6fa3c7',
    infoColorHover: '#84b4d4',
    infoColorPressed: '#5a8eb3',
    infoColorSuppl: '#6fa3c7',
    successColor: '#52b788',
    successColorHover: '#66c79a',
    successColorPressed: '#409e73',
    successColorSuppl: '#52b788',
    warningColor: '#e0a94f',
    warningColorHover: '#ebb966',
    warningColorPressed: '#c9943d',
    warningColorSuppl: '#e0a94f',
    errorColor: '#e06c65',
    errorColorHover: '#eb817a',
    errorColorPressed: '#c95751',
    errorColorSuppl: '#e06c65',
    bodyColor: '#0e1013',
    cardColor: '#171b21',
    modalColor: '#171b21',
    popoverColor: '#1e232b',
    textColorBase: '#f0ece3',
    textColor1: '#f0ece3',
    textColor2: '#bab3a5',
    textColor3: '#968f82',
    textColorDisabled: '#948d80',
    opacityDisabled: '0.42',
    placeholderColor: '#867f73',
    borderColor: '#282e38',
    dividerColor: '#262c36',
    inputColor: '#12151a',
    inputColorDisabled: '#15191f',
    actionColor: '#1e232b',
    tableColor: '#171b21',
    tableHeaderColor: '#1b2027',
    tableColorHover: '#1d222b',
    hoverColor: '#1f252e',
    pressedColor: '#252b35',
  },
  Button: {
    fontSizeTiny: '13px',
    fontSizeSmall: '13px',
    fontSizeMedium: '14px',
    textColorPrimary: '#14110b',
    textColorHoverPrimary: '#14110b',
    textColorPressedPrimary: '#14110b',
    textColorFocusPrimary: '#14110b',
    textColorDisabledPrimary: '#14110b',
    colorSecondary: '#20252e',
    colorSecondaryHover: '#282e39',
    colorSecondaryPressed: '#191d24',
    textColor: '#e9e4da',
    textColorHover: '#f6f2ea',
    border: '1px solid #353d4b',
    borderHover: '1px solid #525d6e',
  },
  Menu: {
    borderRadius: '10px',
    fontSize: '14px',
    itemHeight: '42px',
    itemColorHover: '#1c2128',
    itemColorActive: 'rgba(207, 167, 98, 0.13)',
    itemColorActiveHover: 'rgba(207, 167, 98, 0.18)',
    itemTextColor: '#bab3a5',
    itemTextColorHover: '#f0ece3',
    itemTextColorActive: '#efd39c',
    itemTextColorActiveHover: '#f5dfb0',
    itemTextColorHorizontal: '#bab3a5',
    itemTextColorHoverHorizontal: '#f0ece3',
    itemTextColorActiveHorizontal: '#efd39c',
    itemTextColorActiveHoverHorizontal: '#f5dfb0',
  },
  Card: {
    color: '#171b21',
    colorModal: '#171b21',
    colorPopover: '#1e232b',
    borderColor: '#282e38',
    borderRadius: '14px',
    titleTextColor: '#f0ece3',
    titleFontWeight: '640',
  },
  DataTable: {
    fontSizeSmall: '13px',
    fontSizeMedium: '14px',
    thColor: '#1b2027',
    tdColor: '#171b21',
    tdColorHover: '#1d222b',
    borderColor: '#252b35',
    thTextColor: '#bab3a5',
    tdTextColor: '#f0ece3',
    thFontWeight: '600',
    thIconColorActive: '#cfa762',
    loadingColor: '#cfa762',
  },
  Table: {
    fontSizeSmall: '13px',
    fontSizeMedium: '14px',
    thColor: '#1b2027',
    thColorModal: '#1b2027',
    tdColor: '#171b21',
    tdColorModal: '#171b21',
    borderColor: '#252b35',
    borderColorModal: '#282e38',
    thTextColor: '#bab3a5',
    tdTextColor: '#f0ece3',
    thFontWeight: '600',
  },
  Tabs: {
    tabTextColorLine: '#968f82',
    tabTextColorHoverLine: '#f0ece3',
    tabTextColorActiveLine: '#efd39c',
    barColor: '#cfa762',
    tabBorderColor: '#282e38',
    tabColor: '#13161a',
    tabTextColorCard: '#968f82',
    tabTextColorHoverCard: '#f0ece3',
    tabTextColorActiveCard: '#efd39c',
    tabFontWeightActive: '600',
  },
  Radio: {
    buttonColor: '#12151a',
    buttonColorActive: 'rgba(207, 167, 98, 0.15)',
    buttonBorderColor: '#2d3440',
    buttonBorderColorHover: '#454f60',
    buttonBorderColorActive: '#cfa762',
    buttonTextColor: '#bab3a5',
    buttonTextColorHover: '#f0ece3',
    buttonTextColorActive: '#efd39c',
    buttonBoxShadowActive: 'none',
    buttonBoxShadowHover: 'none',
    buttonBoxShadowFocus: '0 0 0 2px rgba(207, 167, 98, 0.28)',
  },
  Switch: {
    railColor: '#2d3440',
    railColorActive: '#cfa762',
    buttonColor: '#f5f1e8',
    loadingColor: '#cfa762',
  },
  Alert: {
    borderRadius: '10px',
    colorInfo: 'rgba(111, 163, 199, 0.10)',
    borderInfo: '1px solid rgba(111, 163, 199, 0.28)',
    colorWarning: 'rgba(224, 169, 79, 0.11)',
    borderWarning: '1px solid rgba(224, 169, 79, 0.30)',
    colorError: 'rgba(224, 108, 101, 0.11)',
    borderError: '1px solid rgba(224, 108, 101, 0.30)',
  },
  Tag: {
    borderRadius: '6px',
    fontSizeTiny: '13px',
    fontSizeSmall: '13px',
    fontSizeMedium: '13px',
  },
  Dialog: {
    color: '#171b21',
    borderRadius: '14px',
    border: '1px solid #282e38',
  },
  Drawer: {
    color: '#13161a',
    textColor: '#f0ece3',
    titleTextColor: '#f0ece3',
    headerBorderBottom: '1px solid #282e38',
    footerBorderTop: '1px solid #282e38',
    bodyPadding: '0',
  },
};

const mq = window.matchMedia('(max-width: 719px)');
const narrow = ref(mq.matches);
mq.addEventListener('change', (e) => (narrow.value = e.matches));

/** 窄屏（手机竖屏 <720px）：表格换卡片、表单收成单列；iPad 按桌面布局 */
export function useIsNarrow(): Ref<boolean> {
  return narrow;
}

if (typeof window !== 'undefined') {
  const syncViewportHeight = () => {
    const h = Math.round(window.visualViewport?.height ?? window.innerHeight);
    if (h > 0) document.documentElement.style.setProperty('--app-vh', `${h}px`);
  };
  syncViewportHeight();
  window.visualViewport?.addEventListener('resize', syncViewportHeight);
  window.addEventListener('resize', syncViewportHeight);
}
