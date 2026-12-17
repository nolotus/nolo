import * as stylex from "@stylexjs/stylex";

const cursorBlink = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0 },
});

/**
 * MessageLayout 样式 —— StyleX 迁移
 * （自原 MessageLayout.css 1:1 迁出）
 */
export const messageLayoutStyles = stylex.create({
  msg: {
    marginBottom: 0,
    position: "relative",
    zIndex: 1,
  },
  msgSelf: {
    zIndex: 3,
  },
  msgHover: {
    zIndex: 20,
  },
  msgInnerDesktop: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    width: "100%",
  },
  msgBubbleRow: {
    display: "flex",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: "var(--space-4)",
    width: "100%",
  },
  msgBubbleRowSelf: {
    flexDirection: "row-reverse",
    justifyContent: "flex-start",
    width: "auto",
    maxWidth: "100%",
  },
  avatarArea: {
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
    position: {
      default: "relative",
      "@media (hover: hover) and (pointer: fine)": "sticky",
    },
    top: {
      default: "auto",
      "@media (hover: hover) and (pointer: fine)": "var(--space-2)",
    },
    width: 32,
    alignSelf: "flex-start",
  },
  avatarWrapper: {
    position: "relative",
    display: "inline-flex",
    lineHeight: 1,
  },
  avatarIndicatorPos: {
    position: "absolute",
    bottom: -2,
    right: -2,
    zIndex: 2,
  },
  avatarIndicatorPosMobile: {
    bottom: -1,
    right: -1,
  },
  contentArea: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  contentAreaRobot: {
    alignItems: "flex-start",
  },
  contentAreaSelf: {
    alignItems: "flex-end",
  },
  msgActionsBelow: {
    display: "flex",
    width: "100%",
    minHeight: 28,
    boxSizing: "border-box",
    marginLeft: "calc(32px + var(--space-4))",
    paddingTop: 2,
    paddingBottom: 2,
  },
  msgActionsBelowSelf: {
    marginLeft: 0,
    marginRight: "calc(32px + var(--space-4))",
    justifyContent: "flex-end",
  },
  robotName: {
    fontSize: "var(--fontSize-sm)",
    color: "var(--textMuted, var(--textSecondary))",
    fontWeight: 500,
    lineHeight: "var(--leading-tight)",
    marginBottom: 6,
    marginLeft: 2,
    display: "inline-flex",
    alignItems: "center",
    gap: "var(--space-2)",
  },
  cliBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: 3,
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: 4,
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: "0.02em",
    color: "var(--textSecondary)",
    backgroundColor: "var(--surfaceInset, var(--surfaceRaised, var(--backgroundSecondary)))",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderMuted, var(--borderLight))",
    lineHeight: 1.4,
  },
  msgBody: {
    maxWidth: "100%",
    minWidth: 0,
    position: "relative",
    boxSizing: "border-box",
    borderRadius: "var(--radius-lg, 12px)",
    lineHeight: {
      default: "var(--leading-relaxed, 1.6)",
      "@media (max-width: 768px)": "var(--leading-relaxed, 1.6)",
    },
    fontSize: "var(--fontSize-base, 14px)",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
  },
  msgBodyRobot: {
    backgroundColor: "transparent",
    color: "var(--textPrimary, var(--text, #1a1a1a))",
    paddingTop: 2,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    width: "100%",
  },
  msgBodySelf: {
    backgroundColor: "var(--surfaceRaised, var(--backgroundSecondary, #f3f4f6))",
    color: "var(--textPrimary, var(--text, #111827))",
    paddingTop: "var(--space-3)",
    paddingBottom: "var(--space-3)",
    paddingLeft: "var(--space-4)",
    paddingRight: "var(--space-4)",
    borderRadius: "var(--radius-lg, 12px)",
    borderBottomRightRadius: "var(--radius-xs, 4px)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderLight, var(--border, transparent))",
    boxShadow: "0 1px 2px rgba(0, 0, 0, 0.04)",
    display: "inline-block",
    width: "fit-content",
    maxWidth: "min(720px, 85%)",
  },
  msgInnerMobile: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  msgHeader: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  robotNameMobile: {
    marginBottom: 0,
    marginLeft: 0,
  },
  contentAreaMobile: {
    paddingLeft: 0,
    alignItems: "stretch",
  },
  msgBodySelfMobile: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 12,
    paddingRight: 12,
    maxWidth: "92%",
    alignSelf: "flex-end",
  },
  msgBodyRobotMobile: {
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    maxWidth: "100%",
  },
  msgContent: {
    minWidth: 0,
  },
  messageText: {
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  simpleText: {
    // 与 streamingMessageText 对齐：流式结束切换到 .simple-text 时字号/行高/
    // 断词规则不再跳变。字距差异由 messagesStylexEscapeHatch.css 的
    // .simple-text { letter-spacing } 规则补齐（StyleX 原子类无法覆盖到
    // ReadOnlyMarkdownContent 内部深层文本节点，统一走 CSS）。
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    fontSize: "var(--fontSize-base, 14px)",
    lineHeight: "var(--leading-relaxed, 1.6)",
    color: "currentColor",
  },
  streamingMessageText: {
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    fontSize: "var(--fontSize-base, 14px)",
    lineHeight: "var(--leading-relaxed, 1.6)",
    color: "currentColor",
  },
  streamingMessageTextChar: {
    display: "inline",
    opacity: 1,
    transition: "opacity 150ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1))",
  },
  streamingMessageTextCursor: {
    display: "inline-block",
    width: 8,
    height: "1.05em",
    verticalAlign: "text-bottom",
    backgroundColor: "currentColor",
    marginLeft: 2,
    animationName: cursorBlink,
    animationDuration: "1s",
    animationTimingFunction: "step-end",
    animationIterationCount: "infinite",
  },
  streamingMessageTextCursorSteady: {
    animationName: "none",
    opacity: 1,
  },
});
