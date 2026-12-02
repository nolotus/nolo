import * as stylex from "@stylexjs/stylex";

/**
 * sendMessage 动作按钮的样式：克制单色、与助手正文对齐，作为回复内容的自然延续。
 * 复用既有主题 CSS 变量 token（`--surfaceRaised` / `--borderMuted` / `--text`），
 * 仅靠状态样式拆分（buttonInteractive / buttonDisabled / buttonSettled）避免
 * 禁用态触发 hover 高亮。
 */
export const sendMessageActionStyles = stylex.create({
  wrap: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 6,
    maxWidth: "100%",
    minWidth: 0,
    marginTop: 2,
    marginBottom: 2,
  },
  button: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
    maxWidth: "100%",
    minWidth: 0,
    minHeight: 34,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 12,
    paddingRight: 11,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderMuted, var(--borderLight))",
    borderRadius: "var(--radius-sm, 8px)",
    backgroundColor: "var(--surfaceRaised, var(--backgroundSecondary))",
    color: "var(--text)",
    fontSize: "var(--fontSize-sm, 13px)",
    fontWeight: 500,
    lineHeight: 1.4,
    textAlign: "left",
    whiteSpace: "normal",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    transitionProperty: "background-color, border-color, color, box-shadow, opacity",
    transitionDuration: "140ms",
    ":focus-visible": {
      outlineWidth: 2,
      outlineStyle: "solid",
      outlineColor: "var(--borderFocus, color-mix(in srgb, var(--text) 28%, transparent))",
      outlineOffset: 2,
    },
  },
  buttonInteractive: {
    cursor: "pointer",
    boxShadow: "var(--shadow1, 0 1px 2px rgba(0, 0, 0, 0.04))",
    ":hover": {
      backgroundColor: "var(--surfaceInteractiveHover, var(--backgroundHover))",
      borderColor: "var(--borderStrong, var(--borderHover, var(--borderSubtle)))",
    },
    ":active": {
      backgroundColor: "var(--activeBg, var(--surfaceInteractiveHover, var(--backgroundHover)))",
    },
  },
  buttonDisabled: {
    backgroundColor: "var(--surfaceInset, color-mix(in srgb, var(--text) 3%, transparent))",
    borderColor: "var(--borderFaint, var(--borderMuted, var(--borderLight)))",
    color: "var(--textTertiary, var(--textSecondary))",
    cursor: "default",
    boxShadow: "none",
    opacity: 0.72,
  },
  buttonSettled: {
    backgroundColor: "transparent",
    borderColor: "var(--borderFaint, var(--borderMuted, var(--borderLight)))",
    color: "var(--textSecondary)",
    cursor: "default",
    boxShadow: "none",
  },
  label: {
    minWidth: 0,
    flexShrink: 1,
  },
  icon: {
    flexShrink: 0,
    color: "var(--textSecondary)",
    opacity: 0.72,
    transitionProperty: "color, opacity",
    transitionDuration: "140ms",
  },
  iconInteractive: {
    opacity: 0.85,
  },
  iconSettled: {
    color: "var(--textTertiary, var(--textSecondary))",
    opacity: 0.8,
  },
  preview: {
    maxWidth: "100%",
    minWidth: 0,
    color: "var(--text)",
    fontSize: "var(--fontSize-sm, 13px)",
  },
  previewText: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    marginBlock: 6,
  },
  previewActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  error: {
    color: "var(--error)",
    fontSize: "var(--fontSize-xs, 12px)",
    lineHeight: 1.4,
  },
});
