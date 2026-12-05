import * as stylex from "@stylexjs/stylex";

export const fileUploadButtonStyles = stylex.create({
  button: {
    width: {
      default: 36,
      "@media (max-width: 768px)": 40,
    },
    height: {
      default: 36,
      "@media (max-width: 768px)": 40,
    },
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: {
      default: "transparent",
      ":hover":
        "var(--surfaceInteractiveHover, var(--backgroundHover, rgba(0, 0, 0, 0.05)))",
    },
    color: {
      default: "var(--textSecondary)",
      ":hover": "var(--primary)",
    },
    cursor: "pointer",
    transition: {
      default:
        "background-color 150ms ease, color 150ms ease, border-color 150ms ease, transform 150ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1))",
      "@media (prefers-reduced-motion: reduce)":
        "background-color 150ms ease, color 150ms ease, border-color 150ms ease",
    },
    flexShrink: 0,
    boxShadow: {
      default: "none",
      ":focus-visible": "0 0 0 2px var(--background), 0 0 0 4px var(--primary)",
    },
    outline: "none",
    ":active": {
      transform: {
        default: "scale(0.96)",
        "@media (prefers-reduced-motion: reduce)": "none",
      },
    },
  },
  round: {
    width: 32,
    height: 32,
    minWidth: 32,
    borderRadius: 999,
    padding: 0,
    display: "inline-flex",
  },
  disabled: {
    opacity: 0.4,
    cursor: "not-allowed",
    pointerEvents: "none",
  },
});
