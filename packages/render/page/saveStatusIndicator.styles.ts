import * as stylex from "@stylexjs/stylex";

const spin = stylex.keyframes({
  to: { transform: "rotate(360deg)" },
});

const pendingPulse = stylex.keyframes({
  "0%": { transform: "scale(0.95)", opacity: 0.7 },
  "50%": { transform: "scale(1.05)", opacity: 1 },
  "100%": { transform: "scale(0.95)", opacity: 0.7 },
});

export const saveStatusIndicatorStyles = stylex.create({
  root: {
    position: "fixed",
    bottom: 16,
    right: 16,
    paddingBlock: 8,
    paddingInline: 12,
    backgroundColor: "var(--backgroundSecondary)",
    borderRadius: "var(--radius-md)",
    fontSize: "var(--fontSize-sm)",
    boxShadow: "0 2px 8px var(--shadowLight)",
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    transition: {
      default:
        "opacity 180ms ease, transform 180ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)), background-color 180ms ease",
      "@media (prefers-reduced-motion: reduce)": "opacity 150ms ease",
    },
  },
  content: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    color: "var(--textSecondary)",
  },
  contentPending: {
    color: "var(--warning, #faad14)",
  },
  contentError: {
    color: "var(--error)",
  },
  spinner: {
    width: 14,
    height: 14,
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: "transparent",
    borderTopColor: "var(--primary)",
    borderRadius: "50%",
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  pendingDot: {
    width: 8,
    height: 8,
    borderRadius: "50%",
    backgroundColor: "var(--warning, #faad14)",
    animationName: {
      default: pendingPulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "2s",
    animationIterationCount: "infinite",
  },
});
