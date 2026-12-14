import * as stylex from "@stylexjs/stylex";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const memoryFadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

/**
 * messages 共享样式 —— StyleX 迁移
 * （自原 messages.css 1:1 迁出）
 */
export const messagesStyles = stylex.create({
  iconPrimary: { color: "var(--primary)" },
  iconSuccess: { color: "var(--success)" },
  iconWarning: { color: "var(--warning)" },
  iconMuted: { color: "var(--textTertiary)" },
  iconError: { color: "var(--error)" },

  // ─── ToolRunProgress ─────────────────────────────────────
  trProgressSummary: {
    fontSize: "var(--fontSize-sm)",
    fontWeight: 600,
    color: "var(--textSecondary)",
  },
  trStepList: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  trStep: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    color: "var(--textSecondary, var(--text))",
  },
  trStepDot: {
    width: 9,
    height: 9,
    marginTop: 5,
    borderRadius: 999,
    backgroundColor: "var(--borderHover)",
    flexShrink: 0,
  },
  trStepRunning: {
    backgroundColor: "var(--primary)",
    boxShadow: "0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent)",
  },
  trStepCompleted: {
    backgroundColor: "var(--success, #16a34a)",
  },
  trStepFailed: {
    backgroundColor: "var(--error, #ef4444)",
  },
  trStepTexts: {
    minWidth: 0,
  },
  trStepLabel: {
    fontSize: "var(--fontSize-sm)",
    fontWeight: 500,
    color: "var(--textSecondary)",
  },
  trStepDetail: {
    marginTop: 2,
    fontSize: "var(--fontSize-sm)",
    lineHeight: "var(--leading-normal)",
    opacity: 0.76,
  },

  // ─── TopLoadingIndicator ─────────────────────────────────
  loadingIndicatorContainer: {
    display: "flex",
    justifyContent: "center",
    paddingTop: 10,
    paddingBottom: 10,
  },
  loadingIndicatorSpinner: {
    borderWidth: 3,
    borderStyle: "solid",
    borderColor: "rgba(0, 0, 0, 0.1)",
    borderTopColor: "var(--primary, #09f)",
    borderRadius: "50%",
    width: 20,
    height: 20,
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },

  // ─── UpdateAgentToolCard ─────────────────────────────────
  uatcCard: {
    position: "relative",
    width: "100%",
    maxWidth: 520,
    padding: 1,
    borderRadius: "var(--radius-sm)",
    backgroundColor: "var(--surfaceInset, var(--surfaceRaised, var(--backgroundSecondary)))",
    overflow: "hidden",
    transition: "border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "var(--borderMuted, var(--borderLight))",
      ":hover": "var(--borderSubtle)",
    },
    boxShadow: {
      default: "none",
      ":hover": "0 10px 24px -22px var(--shadowMedium)",
    },
    marginTop: 8,
    marginBottom: 8,
  },
  uatcGlow: {
    position: "absolute",
    top: "-30%",
    left: "-30%",
    width: "80%",
    height: "80%",
    backgroundImage: "radial-gradient(circle, rgba(245, 158, 11, 0.05), transparent 70%)",
    pointerEvents: "none",
  },
  uatcContent: {
    position: "relative",
    zIndex: 2,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 14,
    paddingBottom: 14,
    paddingLeft: 18,
    paddingRight: 18,
    backgroundColor: "var(--surfaceInset, var(--background))",
    borderRadius: "var(--radius-sm)",
    gap: 16,
  },
  uatcUpdatedBadge: {
    color: "#f59e0b",
    opacity: 0.9,
  },

  // ─── MessageList ─────────────────────────────────────────
  scrollToBottomButton: {
    position: "absolute",
    bottom: 16,
    right: 24,
    zIndex: 10,
    width: 36,
    height: 36,
    borderRadius: "50%",
    backgroundColor: {
      default: "var(--surfaceRaised, var(--background))",
      ":hover": "var(--surfaceInteractiveHover, var(--backgroundHover))",
    },
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderMuted, var(--borderLight))",
    boxShadow: "0 2px 8px rgba(0, 0, 0, 0.12)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "var(--textSecondary)",
    cursor: "pointer",
    opacity: 0,
    visibility: "hidden",
    transform: "translateY(8px)",
    transition: "opacity 0.2s ease, visibility 0.2s ease, transform 0.2s ease, background 0.15s ease",
  },

  // ─── MemorySavedIndicator ────────────────────────────────
  memorySavedContainer: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    marginTop: 8,
    marginBottom: 4,
  },
  memorySavedItem: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    fontSize: "var(--fontSize-xs)",
    color: "var(--textTertiary)",
    lineHeight: "1.4em",
  },
  memorySavedIcon: {
    display: "inline-flex",
    alignItems: "center",
    height: "1.4em",
    color: "var(--primary)",
    flexShrink: 0,
    opacity: 0.85,
  },
  memorySavedPrefix: {
    fontWeight: 500,
    color: "var(--textSecondary)",
    flexShrink: 0,
    height: "1.4em",
    display: "inline-flex",
    alignItems: "center",
  },
  memorySavedContent: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  memorySavedItemNew: {
    animationName: memoryFadeIn,
    animationDuration: "300ms",
    animationTimingFunction: "ease-out",
  },
  memorySavedTag: {
    flexShrink: 0,
    alignSelf: "flex-start",
    fontSize: "var(--fontSize-xs)",
    lineHeight: "1.2em",
    padding: "1px 6px",
    borderRadius: 4,
    color: "var(--textTertiary)",
    backgroundColor: "var(--backgroundHover)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
  },
  memorySavedToggle: {
    alignSelf: "flex-start",
    padding: 0,
    border: "none",
    background: "none",
    cursor: "pointer",
    fontSize: "var(--fontSize-xs)",
    color: "var(--textTertiary)",
    textDecoration: { default: "none", ":hover": "underline" },
  },

  // ─── ChildRunEventRow（后台 run 终态事件系统行）──────────
  wakeEventRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: "var(--fontSize-xs)",
    color: "var(--textTertiary)",
    lineHeight: "1.4em",
    paddingTop: 2,
    paddingBottom: 2,
  },
  wakeEventIcon: {
    display: "inline-flex",
    alignItems: "center",
    height: "1.4em",
    flexShrink: 0,
    opacity: 0.85,
  },
  wakeEventStatusDone: {
    color: "var(--success)",
  },
  wakeEventStatusFailed: {
    color: "var(--error)",
  },
  wakeEventStatusCancelled: {
    color: "var(--warning)",
  },
  wakeEventText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  // ─── ContextualStatusRow（后台完成通知状态行）──────────
  // 标题允许换行（长标题窄屏不截断），次要信息走弱化色；色调沿用 wakeEvent*。
  contextualFragmentRow: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 2,
  },
  contextualFragmentHead: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
  },
  // 标题与次要信息竖排：标题优先占满剩余宽度（长标题只换行、不截断），
  // 次要信息落到标题下一行，不再与标题挤成两列。
  contextualFragmentHeadline: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 2,
    minWidth: 0,
    flexGrow: 1,
  },
  contextualFragmentTitle: {
    minWidth: 0,
    whiteSpace: "normal",
    wordBreak: "break-word",
  },
  contextualFragmentMeta: {
    color: "var(--textTertiary)",
    fontSize: "var(--fontSize-xs)",
    whiteSpace: "normal",
  },
  contextualFragmentTasks: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    marginTop: 2,
    paddingLeft: 14,
  },
  contextualFragmentTask: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
  },
  contextualFragmentDetail: {
    alignSelf: "flex-start",
    marginTop: 2,
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: "var(--radius-sm)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderMuted, var(--borderLight))",
    backgroundColor: "transparent",
    color: "var(--textTertiary)",
    fontSize: "var(--fontSize-xs)",
    cursor: "pointer",
  },
  contextualFragmentFull: {
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    marginTop: 4,
    color: "var(--textTertiary)",
  },
  wakeEventStatusPartial: {
    color: "var(--warning)",
  },

  // ─── ApplyLineEditsPreviewViewer ─────────────────────────

  // ─── ToolMessageItem & Content ───────────────────────────
});
