import * as stylex from "@stylexjs/stylex";

/**
 * RecycleBin 样式（回收站页与壳层规则 → StyleX 迁出）。
 *
 * 与原 CSS 保持 1:1：同一元素、同一声明、同值（var(--global-*) 原样保留）。
 * 全部 longhand：禁止 shorthand。
 * - background → backgroundColor；flex → flexGrow/flexShrink/flexBasis
 * - gap → rowGap/columnGap；margin/padding/border 拆方向 longhand
 */
export const recycleBinStyles = stylex.create({
  /* 原 .MyContentPage */
  page: {
    width: "100%",
    maxWidth: "1120px",
    marginTop: 0,
    marginBottom: 0,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: "28px",
    paddingRight: "20px",
    paddingBottom: "60px",
    paddingLeft: "20px",
    display: "flex",
    flexDirection: "column",
    rowGap: "18px",
    columnGap: "18px",
    height: "100%",
  },

  /* 原 .MyContentPage__header */
  header: {
    display: "flex",
    flexDirection: "column",
    rowGap: 0,
    columnGap: 0,
  },

  /* 原 .MyContentPage__header-row */
  headerRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    rowGap: "16px",
    columnGap: "16px",
  },

  /* 原 .MyContentPage__header-row > div */
  headerText: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    columnGap: "6px",
  },

  /* 原 .MyContentPage__header h1 */
  title: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: "clamp(1.6rem, 2.4vw, 2.1rem)",
    color: "var(--textHeading, var(--text))",
  },

  /* 原 .MyContentPage__header p */
  subtitle: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    color: "var(--textSecondary)",
    lineHeight: "var(--leading-relaxed)",
  },

  /* 原 .RecycleBin__toolbar */
  toolbar: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
    columnGap: "12px",
  },

  /* 原 .MyContentCollection__search */
  search: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "0%",
    minWidth: 0,
  },

  /* 原 .MyContentCollection__search-icon */
  searchIcon: {
    position: "absolute",
    left: "12px",
    color: "var(--textTertiary)",
    pointerEvents: "none",
  },

  /* 原 .MyContentCollection__search-input */
  searchInput: {
    width: "100%",
    height: "40px",
    borderRadius: 999,
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "1px",
    borderTopStyle: "solid",
    borderRightStyle: "solid",
    borderBottomStyle: "solid",
    borderLeftStyle: "solid",
    borderTopColor: {
      default: "var(--borderLight)",
      ":focus": "var(--primary)",
    },
    borderRightColor: {
      default: "var(--borderLight)",
      ":focus": "var(--primary)",
    },
    borderBottomColor: {
      default: "var(--borderLight)",
      ":focus": "var(--primary)",
    },
    borderLeftColor: {
      default: "var(--borderLight)",
      ":focus": "var(--primary)",
    },
    backgroundColor: {
      default: "var(--backgroundSecondary)",
      ":focus": "var(--background)",
    },
    color: "var(--text)",
    paddingTop: 0,
    paddingRight: "14px",
    paddingBottom: 0,
    paddingLeft: "36px",
    outline: "none",
    boxShadow: {
      default: "none",
      ":focus": "0 0 0 3px var(--primaryGhost)",
    },
  },

  /* 原 .RecycleBin__tabs */
  tabs: {
    display: "flex",
    rowGap: "8px",
    columnGap: "8px",
    overflowX: "auto",
    scrollbarWidth: "none",
    "::-webkit-scrollbar": {
      display: "none",
    },
  },

  /* 原 .RecycleBin__status */
  status: {
    paddingTop: "24px",
    paddingRight: "24px",
    paddingBottom: "24px",
    paddingLeft: "24px",
    textAlign: "center",
    color: "var(--textSecondary)",
  },

  /* 原 .RecycleBin__empty */
  empty: {
    paddingTop: "64px",
    paddingRight: "24px",
    paddingBottom: "64px",
    paddingLeft: "24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    rowGap: "8px",
    columnGap: "8px",
    textAlign: "center",
    color: "var(--textSecondary)",
  },

  /* 原 .RecycleBin__empty-title */
  emptyTitle: {
    fontSize: "1.05rem",
    fontWeight: 600,
    color: "var(--text)",
  },

  /* 原 .RecycleBin__empty-hint */
  emptyHint: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    maxWidth: "480px",
    lineHeight: "var(--leading-relaxed)",
  },

  /* 原 .RecycleBin__grid */
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
    rowGap: "14px",
    columnGap: "14px",
  },

  /* 原 .RecycleBin__card & :hover */
  card: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
    columnGap: "12px",
    paddingTop: "18px",
    paddingRight: "18px",
    paddingBottom: "18px",
    paddingLeft: "18px",
    borderRadius: "18px",
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "1px",
    borderTopStyle: "dashed",
    borderRightStyle: "dashed",
    borderBottomStyle: "dashed",
    borderLeftStyle: "dashed",
    borderTopColor: {
      default: "var(--borderSubtle)",
      ":hover": "var(--primaryAlpha)",
    },
    borderRightColor: {
      default: "var(--borderSubtle)",
      ":hover": "var(--primaryAlpha)",
    },
    borderBottomColor: {
      default: "var(--borderSubtle)",
      ":hover": "var(--primaryAlpha)",
    },
    borderLeftColor: {
      default: "var(--borderSubtle)",
      ":hover": "var(--primaryAlpha)",
    },
    backgroundColor: {
      default: "var(--backgroundSecondary)",
      ":hover": "var(--background)",
    },
    transitionProperty: "border-color, background-color",
    transitionDuration: "0.2s",
    transitionTimingFunction: "ease",
  },

  /* 原 .RecycleBin__card-head */
  cardHead: {
    display: "flex",
    alignItems: "center",
    rowGap: "10px",
    columnGap: "10px",
  },

  /* 原 .MyContentCollection__icon */
  cardIcon: {
    width: "40px",
    height: "40px",
    borderRadius: "var(--radius-lg)",
    display: "grid",
    placeItems: "center",
    backgroundColor: "var(--backgroundTertiary)",
    color: "var(--textSecondary)",
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "1px",
    borderTopStyle: "solid",
    borderRightStyle: "solid",
    borderBottomStyle: "solid",
    borderLeftStyle: "solid",
    borderTopColor: "var(--borderSubtle)",
    borderRightColor: "var(--borderSubtle)",
    borderBottomColor: "var(--borderSubtle)",
    borderLeftColor: "var(--borderSubtle)",
    flexShrink: 0,
    transitionProperty: "all",
    transitionDuration: "0.25s",
    transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
  },

  /* 原 .MyContentCollection__type */
  cardType: {
    display: "inline-flex",
    alignItems: "center",
    paddingTop: "4px",
    paddingRight: "8px",
    paddingBottom: "4px",
    paddingLeft: "8px",
    borderRadius: 999,
    backgroundColor: "var(--background)",
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "1px",
    borderTopStyle: "solid",
    borderRightStyle: "solid",
    borderBottomStyle: "solid",
    borderLeftStyle: "solid",
    borderTopColor: "var(--borderLight)",
    borderRightColor: "var(--borderLight)",
    borderBottomColor: "var(--borderLight)",
    borderLeftColor: "var(--borderLight)",
  },

  /* 原 .RecycleBin__title */
  cardTitle: {
    fontSize: "1rem",
    fontWeight: 600,
    color: "var(--text)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  /* 原 .RecycleBin__meta */
  cardMeta: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
    columnGap: "2px",
    fontSize: "0.78rem",
    color: "var(--textTertiary)",
  },

  /* 原 .RecycleBin__hint */
  cardHint: {
    fontSize: "0.75rem",
    color: "var(--warningText, #b45309)",
    backgroundColor: "var(--warningGhost, rgba(245, 158, 11, 0.08))",
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "1px",
    borderTopStyle: "solid",
    borderRightStyle: "solid",
    borderBottomStyle: "solid",
    borderLeftStyle: "solid",
    borderTopColor: "var(--warningBorder, rgba(245, 158, 11, 0.25))",
    borderRightColor: "var(--warningBorder, rgba(245, 158, 11, 0.25))",
    borderBottomColor: "var(--warningBorder, rgba(245, 158, 11, 0.25))",
    borderLeftColor: "var(--warningBorder, rgba(245, 158, 11, 0.25))",
    borderRadius: "10px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    lineHeight: 1.45,
  },

  /* 原 .RecycleBin__actions */
  cardActions: {
    display: "flex",
    rowGap: "8px",
    columnGap: "8px",
    marginTop: "auto",
    paddingTop: "8px",
  },
});
