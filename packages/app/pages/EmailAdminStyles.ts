import * as stylex from "@stylexjs/stylex";

const slideInKeyframes = stylex.keyframes({
  "0%": { opacity: 0, transform: "translateY(-10px)" },
  "100%": { opacity: 1, transform: "translateY(0)" },
});

/**
 * EmailAdmin 页面样式。
 *
 * 全部 longhand：禁止 shorthand（background / border / animation / gap /
 * margin / padding / borderRadius 均拆开）。
 */
export const emailAdminStyles = stylex.create({
  root: {
    maxWidth: "1200px",
    marginTop: 0,
    marginRight: "auto",
    marginBottom: 0,
    marginLeft: "auto",
    paddingTop: {
      default: "28px",
      "@media (max-width: 720px)": "16px",
    },
    paddingRight: {
      default: "24px",
      "@media (max-width: 720px)": "14px",
    },
    paddingBottom: {
      default: "48px",
      "@media (max-width: 720px)": "32px",
    },
    paddingLeft: {
      default: "24px",
      "@media (max-width: 720px)": "14px",
    },
    minHeight: "100svh",
    color: "var(--text)",
  },

  unauthorized: {
    maxWidth: "640px",
    marginTop: "80px",
    marginRight: "auto",
    marginBottom: "80px",
    marginLeft: "auto",
    paddingTop: 0,
    paddingRight: "24px",
    paddingBottom: 0,
    paddingLeft: "24px",
    color: "var(--textSecondary)",
  },

  header: {
    display: "flex",
    flexDirection: {
      default: "row",
      "@media (max-width: 720px)": "column",
    },
    justifyContent: "space-between",
    alignItems: {
      default: "flex-start",
      "@media (max-width: 720px)": "stretch",
    },
    rowGap: "16px",
    columnGap: "24px",
    marginBottom: "20px",
    paddingBottom: "20px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
  },

  headerMain: {
    minWidth: 0,
  },

  title: {
    fontSize: {
      default: "1.5rem",
      "@media (max-width: 720px)": "1.25rem",
    },
    fontWeight: 700,
    lineHeight: 1.25,
    letterSpacing: "-0.02em",
    color: "var(--text)",
    marginTop: "6px",
    marginRight: 0,
    marginBottom: "6px",
    marginLeft: 0,
  },

  subtitle: {
    color: "var(--textSecondary)",
    fontSize: "0.9375rem",
    maxWidth: "680px",
    lineHeight: 1.5,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
  },

  headerControls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: {
      default: "flex-end",
      "@media (max-width: 720px)": "space-between",
    },
    rowGap: "8px",
    columnGap: "12px",
    flexShrink: 0,
  },

  metaTimestamp: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    fontVariantNumeric: "tabular-nums",
  },

  navWrapper: {
    marginBottom: "24px",
  },

  tabLabel: {
    display: "inline-flex",
    alignItems: "center",
    rowGap: "6px",
    columnGap: "6px",
  },

  tabCountBadge: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "18px",
    height: "18px",
    paddingTop: 0,
    paddingRight: "6px",
    paddingBottom: 0,
    paddingLeft: "6px",
    borderTopLeftRadius: "999px",
    borderTopRightRadius: "999px",
    borderBottomRightRadius: "999px",
    borderBottomLeftRadius: "999px",
    fontSize: "0.75rem",
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
    backgroundColor: "rgba(239, 68, 68, 0.14)",
    color: "#ef4444",
  },

  tabPanel: {
    outlineStyle: "none",
    display: "flex",
    flexDirection: "column",
    rowGap: "24px",
    columnGap: "24px",
    borderTopLeftRadius: "10px",
    borderTopRightRadius: "10px",
    borderBottomRightRadius: "10px",
    borderBottomLeftRadius: "10px",
    ":focus-visible": {
      boxShadow:
        "0 0 0 2px var(--background), 0 0 0 4px color-mix(in srgb, var(--primary) 50%, transparent)",
    },
  },

  status: {
    paddingTop: "12px",
    paddingRight: "16px",
    paddingBottom: "12px",
    paddingLeft: "16px",
    borderTopLeftRadius: "10px",
    borderTopRightRadius: "10px",
    borderBottomRightRadius: "10px",
    borderBottomLeftRadius: "10px",
    marginBottom: "20px",
    display: "flex",
    alignItems: "center",
    rowGap: "10px",
    columnGap: "10px",
    fontSize: "0.875rem",
    fontWeight: 500,
    animationName: slideInKeyframes,
    animationDuration: "0.25s",
    animationTimingFunction: "ease-out",
  },

  statusSuccess: {
    backgroundColor: "rgba(16, 185, 129, 0.1)",
    color: "#10b981",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "rgba(16, 185, 129, 0.25)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "rgba(16, 185, 129, 0.25)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "rgba(16, 185, 129, 0.25)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "rgba(16, 185, 129, 0.25)",
  },

  statusError: {
    backgroundColor: "rgba(239, 68, 68, 0.1)",
    color: "#ef4444",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "rgba(239, 68, 68, 0.25)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "rgba(239, 68, 68, 0.25)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "rgba(239, 68, 68, 0.25)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "rgba(239, 68, 68, 0.25)",
  },

  alertWarning: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    rowGap: "12px",
    columnGap: "16px",
    paddingTop: "14px",
    paddingRight: "18px",
    paddingBottom: "14px",
    paddingLeft: "18px",
    borderTopLeftRadius: "12px",
    borderTopRightRadius: "12px",
    borderBottomRightRadius: "12px",
    borderBottomLeftRadius: "12px",
    backgroundColor: "rgba(239, 68, 68, 0.06)",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "rgba(239, 68, 68, 0.28)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "rgba(239, 68, 68, 0.28)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "rgba(239, 68, 68, 0.28)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "rgba(239, 68, 68, 0.28)",
  },

  alertContent: {
    display: "flex",
    alignItems: "flex-start",
    rowGap: "10px",
    columnGap: "10px",
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "240px",
  },

  alertIcon: {
    color: "#ef4444",
    flexShrink: 0,
    marginTop: "2px",
  },

  alertTitle: {
    fontSize: "0.9375rem",
    fontWeight: 600,
    color: "var(--text)",
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    rowGap: "6px",
    columnGap: "8px",
  },

  alertBody: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    marginTop: "4px",
    lineHeight: 1.5,
  },

  alertFacts: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "6px",
    columnGap: "8px",
    marginTop: "8px",
  },

  monoChip: {
    fontFamily: "monospace",
    fontSize: "0.75rem",
    paddingTop: "2px",
    paddingRight: "7px",
    paddingBottom: "2px",
    paddingLeft: "7px",
    borderTopLeftRadius: "6px",
    borderTopRightRadius: "6px",
    borderBottomRightRadius: "6px",
    borderBottomLeftRadius: "6px",
    backgroundColor: "var(--background)",
    color: "var(--textSecondary)",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
    wordBreak: "break-all",
  },

  stateCard: {
    backgroundColor: "var(--backgroundSecondary)",
    borderTopLeftRadius: "12px",
    borderTopRightRadius: "12px",
    borderBottomRightRadius: "12px",
    borderBottomLeftRadius: "12px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
    paddingTop: "36px",
    paddingRight: "24px",
    paddingBottom: "36px",
    paddingLeft: "24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    rowGap: "12px",
    columnGap: "12px",
    textAlign: "center",
    color: "var(--textSecondary)",
    fontSize: "0.9375rem",
  },

  statsGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(5, minmax(0, 1fr))",
      "@media (max-width: 968px)": "repeat(auto-fit, minmax(140px, 1fr))",
    },
    rowGap: "12px",
    columnGap: "12px",
  },

  statCard: {
    paddingTop: "16px",
    paddingRight: "16px",
    paddingBottom: "16px",
    paddingLeft: "16px",
    backgroundColor: "var(--backgroundSecondary)",
    borderTopLeftRadius: "12px",
    borderTopRightRadius: "12px",
    borderBottomRightRadius: "12px",
    borderBottomLeftRadius: "12px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
  },

  statLabel: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    marginBottom: "6px",
    fontWeight: 500,
  },

  statValue: {
    fontSize: "1.625rem",
    fontWeight: 700,
    color: "var(--text)",
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1.2,
  },

  statValueSent: {
    color: "#10b981",
  },

  statValueFailed: {
    color: "#ef4444",
  },

  statValueRetried: {
    color: "#3b82f6",
  },

  overviewGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "1.35fr 0.65fr",
      "@media (max-width: 968px)": "1fr",
    },
    rowGap: "24px",
    columnGap: "24px",
    alignItems: "start",
  },

  card: {
    backgroundColor: "var(--background)",
    borderTopLeftRadius: "14px",
    borderTopRightRadius: "14px",
    borderBottomRightRadius: "14px",
    borderBottomLeftRadius: "14px",
    paddingTop: {
      default: "24px",
      "@media (max-width: 720px)": "16px",
    },
    paddingRight: {
      default: "24px",
      "@media (max-width: 720px)": "16px",
    },
    paddingBottom: {
      default: "24px",
      "@media (max-width: 720px)": "16px",
    },
    paddingLeft: {
      default: "24px",
      "@media (max-width: 720px)": "16px",
    },
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
  },

  sectionHeader: {
    marginBottom: "16px",
  },

  sectionTitle: {
    fontSize: "1.0625rem",
    fontWeight: 700,
    marginTop: 0,
    marginRight: 0,
    marginBottom: "4px",
    marginLeft: 0,
    display: "flex",
    alignItems: "center",
    rowGap: "8px",
    columnGap: "8px",
    color: "var(--text)",
  },

  sectionHint: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    lineHeight: 1.5,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
  },

  tableScroll: {
    width: "100%",
    overflowX: "auto",
  },

  usageTable: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "0.875rem",
  },

  usageTh: {
    textAlign: "left",
    fontSize: "0.75rem",
    fontWeight: 600,
    color: "var(--textSecondary)",
    paddingTop: "8px",
    paddingRight: "8px",
    paddingBottom: "10px",
    paddingLeft: 0,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    whiteSpace: "nowrap",
  },

  usageThNumeric: {
    textAlign: "right",
    paddingRight: 0,
    paddingLeft: "12px",
  },

  usageTd: {
    paddingTop: "12px",
    paddingRight: "8px",
    paddingBottom: "12px",
    paddingLeft: 0,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    verticalAlign: "middle",
  },

  usageTdLast: {
    borderBottomWidth: 0,
    borderBottomStyle: "none",
  },

  usageTdNumeric: {
    textAlign: "right",
    paddingRight: 0,
    paddingLeft: "12px",
    fontVariantNumeric: "tabular-nums",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },

  tagCell: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    rowGap: "4px",
    columnGap: "8px",
  },

  tagLabel: {
    fontWeight: 600,
    color: "var(--text)",
  },

  tagSlug: {
    fontFamily: "monospace",
    fontSize: "0.75rem",
    color: "var(--textSecondary)",
  },

  numSent: {
    color: "#10b981",
  },

  numFailed: {
    color: "#ef4444",
  },

  numRetried: {
    color: "#3b82f6",
  },

  numMuted: {
    color: "var(--textSecondary)",
    fontWeight: 500,
  },

  trendLegend: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "6px",
    columnGap: "12px",
    fontSize: "0.75rem",
    color: "var(--textSecondary)",
    marginBottom: "10px",
  },

  tableContainer: {
    backgroundColor: "var(--backgroundSecondary)",
    borderTopLeftRadius: "12px",
    borderTopRightRadius: "12px",
    borderBottomRightRadius: "12px",
    borderBottomLeftRadius: "12px",
    overflowX: "hidden",
    overflowY: "hidden",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
  },

  listItem: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    paddingTop: "11px",
    paddingRight: "16px",
    paddingBottom: "11px",
    paddingLeft: "16px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    alignItems: "center",
    rowGap: "6px",
    columnGap: "12px",
    fontSize: "0.875rem",
  },

  listItemLast: {
    borderBottomWidth: 0,
    borderBottomStyle: "none",
  },

  dayBlock: {
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
  },

  dayBlockLast: {
    borderBottomWidth: 0,
    borderBottomStyle: "none",
  },

  dayButton: {
    width: "100%",
    display: "grid",
    gridTemplateColumns: "1fr auto",
    alignItems: "center",
    rowGap: "6px",
    columnGap: "12px",
    paddingTop: "11px",
    paddingRight: "16px",
    paddingBottom: "11px",
    paddingLeft: "16px",
    borderTopWidth: 0,
    borderTopStyle: "none",
    borderRightWidth: 0,
    borderRightStyle: "none",
    borderBottomWidth: 0,
    borderBottomStyle: "none",
    borderLeftWidth: 0,
    borderLeftStyle: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": "rgba(var(--text-rgb, 0, 0, 0), 0.03)",
    },
    color: "var(--text)",
    fontSize: "0.875rem",
    textAlign: "left",
    cursor: "pointer",
    outlineStyle: "none",
    ":focus-visible": {
      boxShadow: "inset 0 0 0 2px var(--primary)",
    },
  },

  dayLabelWrap: {
    display: "inline-flex",
    alignItems: "center",
    rowGap: "6px",
    columnGap: "6px",
    minWidth: 0,
  },

  dayChevron: {
    color: "var(--textSecondary)",
    flexShrink: 0,
  },

  dayTagsPanel: {
    backgroundColor: "var(--background)",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    paddingTop: "8px",
    paddingRight: "16px",
    paddingBottom: "10px",
    paddingLeft: "34px",
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    columnGap: "6px",
  },

  dayTagRow: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    alignItems: "center",
    rowGap: "4px",
    columnGap: "12px",
    fontSize: "0.8125rem",
  },

  scopeCard: {
    backgroundColor: "var(--backgroundSecondary)",
    borderTopLeftRadius: "14px",
    borderTopRightRadius: "14px",
    borderBottomRightRadius: "14px",
    borderBottomLeftRadius: "14px",
    paddingTop: {
      default: "18px",
      "@media (max-width: 720px)": "14px",
    },
    paddingRight: {
      default: "20px",
      "@media (max-width: 720px)": "14px",
    },
    paddingBottom: {
      default: "18px",
      "@media (max-width: 720px)": "14px",
    },
    paddingLeft: {
      default: "20px",
      "@media (max-width: 720px)": "14px",
    },
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
    display: "flex",
    flexDirection: "column",
    rowGap: "16px",
    columnGap: "16px",
  },

  scopeNotice: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    lineHeight: 1.5,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    wordBreak: "break-word",
  },

  sampleCapNotice: {
    fontSize: "0.8125rem",
    color: "var(--textSecondary)",
    marginTop: "6px",
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    lineHeight: 1.5,
  },

  dayKeyText: {
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
  },

  trendValues: {
    fontVariantNumeric: "tabular-nums",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },

  emptyInline: {
    paddingTop: "28px",
    paddingRight: "16px",
    paddingBottom: "28px",
    paddingLeft: "16px",
    textAlign: "center",
    color: "var(--textSecondary)",
    fontSize: "0.875rem",
  },

  failureItem: {
    paddingTop: "14px",
    paddingRight: "16px",
    paddingBottom: "14px",
    paddingLeft: "16px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
  },

  failureItemLast: {
    borderBottomWidth: 0,
    borderBottomStyle: "none",
  },

  failureMeta: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: "4px",
    columnGap: "12px",
    fontSize: "0.75rem",
    color: "var(--textSecondary)",
    marginBottom: "6px",
  },

  failureSubject: {
    fontWeight: 600,
    fontSize: "0.875rem",
    marginBottom: "6px",
    wordBreak: "break-word",
  },

  failureError: {
    fontFamily: "monospace",
    fontSize: "0.75rem",
    color: "#ef4444",
    backgroundColor: "rgba(239, 68, 68, 0.06)",
    paddingTop: "6px",
    paddingRight: "8px",
    paddingBottom: "6px",
    paddingLeft: "8px",
    borderTopLeftRadius: "6px",
    borderTopRightRadius: "6px",
    borderBottomRightRadius: "6px",
    borderBottomLeftRadius: "6px",
    wordBreak: "break-all",
  },

  badge401: {
    display: "inline-block",
    fontFamily: "monospace",
    fontSize: "0.75rem",
    fontWeight: 600,
    paddingTop: "1px",
    paddingRight: "6px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    borderTopLeftRadius: "4px",
    borderTopRightRadius: "4px",
    borderBottomRightRadius: "4px",
    borderBottomLeftRadius: "4px",
    backgroundColor: "rgba(239, 68, 68, 0.14)",
    color: "#ef4444",
  },

  operationsGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "1fr 1fr",
      "@media (max-width: 968px)": "1fr",
    },
    rowGap: "20px",
    columnGap: "20px",
  },

  actionGroup: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "10px",
    columnGap: "10px",
    alignItems: "center",
  },

  segmentRow: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "10px",
    columnGap: "10px",
    alignItems: "center",
    marginTop: "14px",
    paddingTop: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
  },

  segmentInputWrap: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "220px",
    minWidth: 0,
  },

  segmentInput: {
    width: "100%",
    boxSizing: "border-box",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderTopLeftRadius: "8px",
    borderTopRightRadius: "8px",
    borderBottomRightRadius: "8px",
    borderBottomLeftRadius: "8px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
    backgroundColor: "var(--background)",
    color: "var(--text)",
    fontSize: "0.875rem",
  },

  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "1.15fr 0.85fr",
      "@media (max-width: 968px)": "1fr",
    },
    rowGap: "24px",
    columnGap: "24px",
    alignItems: "start",
  },

  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "20px",
    columnGap: "20px",
  },

  toggleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    rowGap: "12px",
    columnGap: "12px",
    paddingTop: "4px",
    paddingRight: 0,
    paddingBottom: "4px",
    paddingLeft: 0,
  },

  toggleTitle: {
    fontSize: "0.875rem",
    fontWeight: 600,
  },

  toggleHint: {
    fontSize: "0.75rem",
    color: "var(--textSecondary)",
  },

  previewSection: {
    position: {
      default: "sticky",
      "@media (max-width: 968px)": "static",
    },
    top: "24px",
  },

  previewWindow: {
    backgroundColor: "var(--backgroundSecondary)",
    borderTopLeftRadius: "12px",
    borderTopRightRadius: "12px",
    borderBottomRightRadius: "12px",
    borderBottomLeftRadius: "12px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--border)",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--border)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--border)",
    overflowX: "hidden",
    overflowY: "hidden",
  },

  previewHeader: {
    paddingTop: "12px",
    paddingRight: "16px",
    paddingBottom: "12px",
    paddingLeft: "16px",
    backgroundColor: "rgba(var(--text-rgb, 0, 0, 0), 0.03)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "var(--border)",
    fontSize: "0.875rem",
    wordBreak: "break-word",
  },

  previewBody: {
    paddingTop: "20px",
    paddingRight: "20px",
    paddingBottom: "20px",
    paddingLeft: "20px",
    minHeight: "320px",
    maxHeight: "560px",
    overflowY: "auto",
    backgroundColor: "var(--background)",
    color: "var(--text)",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    lineHeight: 1.6,
  },

  previewMuted: {
    color: "var(--textSecondary)",
  },

  previewEmpty: {
    color: "var(--textSecondary)",
    opacity: 0.6,
    textAlign: "center",
    marginTop: "96px",
  },
});
