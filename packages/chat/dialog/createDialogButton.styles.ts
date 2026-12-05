import * as stylex from "@stylexjs/stylex";

const spin = stylex.keyframes({
  "0%": { transform: "rotate(0deg)" },
  "100%": { transform: "rotate(360deg)" },
});

export const createDialogButtonStyles = stylex.create({
  button: {
    backgroundColor: {
      default: "transparent",
      ":hover": "var(--backgroundHover, #f0f0f0)",
    },
    borderWidth: 0,
    borderStyle: "none",
    cursor: "pointer",
    padding: 4,
    color: "inherit",
    borderRadius: 4,
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    transition: {
      default:
        "background-color 150ms ease, transform 150ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1))",
      "@media (prefers-reduced-motion: reduce)": "background-color 150ms ease",
    },
    ":active": {
      transform: {
        default: "scale(0.95)",
        "@media (prefers-reduced-motion: reduce)": "none",
      },
    },
    ":disabled": {
      opacity: 0.6,
      cursor: "not-allowed",
    },
  },
  spinner: {
    display: "inline-block",
    width: 16,
    height: 16,
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: "var(--border, #ccc)",
    borderTopColor: "var(--text, #333)",
    borderRadius: "50%",
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "0.9s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});
