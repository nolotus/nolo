import {
  DEFAULT_THEME_NAME,
  THEME_COLORS,
  THEME_NAME_ALIASES,
} from "@nolo/theme";

/**
 * 包含所有静态主题配置，包括间距、主题色、基础底色。
 * settingSlice 用这些常量动态构建当前主题。
 */

// 1. 空间尺寸系统（与 @nolo/theme COMPACT_SPACE 保持一致）
export const SPACE = {
  0: "0",
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  5: "20px",
  6: "24px",
  7: "28px",
  8: "32px",
  10: "40px",
  12: "48px",
  14: "56px",
  16: "64px",
  20: "80px",
  24: "96px",
};

// 2. 主题色系（7 个核心 — 单一数据源位于 @nolo/theme）
export { THEME_COLORS, THEME_NAME_ALIASES, DEFAULT_THEME_NAME };
