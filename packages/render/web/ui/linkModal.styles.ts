import * as stylex from "@stylexjs/stylex";

export const linkModalStyles = stylex.create({
  container: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
  },
  inputWrapper: {
    position: "relative",
  },
  inputIcon: {
    position: "absolute",
    top: "50%",
    left: 12,
    transform: "translateY(-50%)",
    color: "var(--theme-textTertiary, var(--textTertiary))",
    pointerEvents: "none",
  },
  input: {
    width: "100%",
    height: "var(--control-lg)",
    paddingBlock: 0,
    paddingLeft: 36,
    paddingRight: 12,
    boxSizing: "border-box",
    borderRadius: "var(--radius-md)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "var(--theme-border, var(--border, #e5e7eb))",
      ":focus": "var(--theme-primary, var(--primary, #3b82f6))",
    },
    backgroundColor:
      "var(--theme-backgroundSecondary, var(--backgroundSecondary, #f9fafb))",
    color: "var(--theme-text, var(--text, #111827))",
    fontSize: "var(--fontSize-base)",
    outline: "none",
    boxShadow: {
      default: "none",
      ":focus":
        "0 0 0 2px var(--theme-primary-light, rgba(59, 130, 246, 0.2))",
    },
    transition: "border-color 160ms ease, box-shadow 160ms ease",
  },
  actions: {
    display: "flex",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  spacer: {
    flexGrow: 1,
  },
  removeLabel: {
    marginLeft: 4,
  },
});
