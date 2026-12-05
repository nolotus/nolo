import * as stylex from "@stylexjs/stylex";

export const paginationStyles = stylex.create({
  root: {
    display: "flex",
    alignItems: "center",
    justifyContent: {
      default: "space-between",
      "@media (max-width: 640px)": "center",
    },
    paddingBlock: 16,
    paddingInline: 0,
    gap: 16,
    flexWrap: "wrap",
  },
  info: {
    fontSize: "var(--fontSize-base)",
    color: "var(--textSecondary)",
    whiteSpace: "nowrap",
    width: {
      default: "auto",
      "@media (max-width: 640px)": "100%",
    },
    textAlign: {
      default: "start",
      "@media (max-width: 640px)": "center",
    },
    order: {
      default: 0,
      "@media (max-width: 640px)": 2,
    },
  },
  buttons: {
    display: "flex",
    gap: 8,
    alignItems: "center",
    flexWrap: "wrap",
    width: {
      default: "auto",
      "@media (max-width: 640px)": "100%",
    },
    justifyContent: {
      default: "flex-start",
      "@media (max-width: 640px)": "center",
    },
    order: {
      default: 0,
      "@media (max-width: 640px)": 1,
    },
  },
  ellipsis: {
    color: "var(--textSecondary)",
    paddingBlock: 0,
    paddingInline: 4,
    userSelect: "none",
  },
  pageButton: {
    minWidth: "var(--control-sm)",
    height: "var(--control-sm)",
    paddingBlock: 0,
    paddingInline: 8,
  },
});
