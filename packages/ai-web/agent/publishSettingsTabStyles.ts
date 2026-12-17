import * as stylex from "@stylexjs/stylex";

/**
 * 表单 Tab 布局包装样式（供 ReferencesTab.tsx 等消费）。
 */
export const publishSettingsTabStyles = stylex.create({
  tabContentWrapper: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-5)",
    padding: "var(--space-2) 0",
  },
});
