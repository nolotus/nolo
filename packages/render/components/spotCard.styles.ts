import * as stylex from "@stylexjs/stylex";

export const spotCardStyles = stylex.create({
  card: {
    display: "block",
    boxShadow: {
      default: "0 2px 8px rgba(0, 0, 0, 0.08)",
      ":hover": "0 8px 16px rgba(0, 0, 0, 0.12)",
    },
    width: "100%",
    maxWidth: {
      default: 360,
      "@media (max-width: 768px)": "100%",
    },
    marginBlock: 0,
    marginInline: "auto",
    borderRadius: "var(--radius-lg)",
    overflow: "hidden",
    transition: {
      default:
        "transform 180ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 180ms ease, border-color 180ms ease",
      "@media (prefers-reduced-motion: reduce)":
        "box-shadow 180ms ease, border-color 180ms ease",
    },
    backgroundColor: "var(--background, #fff)",
    textDecoration: "none",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--borderLight, #eee)",
    ":hover": {
      transform: {
        default: "none",
        "@media (hover: hover) and (pointer: fine)": "translateY(-4px)",
        "@media (prefers-reduced-motion: reduce)": "none",
      },
    },
    ":active": {
      transform: {
        default: "scale(0.985)",
        "@media (prefers-reduced-motion: reduce)": "none",
      },
    },
  },
  imageBox: {
    position: "relative",
    width: "100%",
    paddingTop: "66.67%",
    backgroundColor: "var(--backgroundSecondary, #f5f5f5)",
  },
  image: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  imagePlaceholder: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    backgroundColor: "var(--backgroundSecondary, #f5f5f5)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    padding: {
      default: 16,
      "@media (max-width: 768px)": 12,
    },
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    justifyContent: "space-between",
  },
  title: {
    margin: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontSize: {
      default: "1.1rem",
      "@media (max-width: 768px)": "1rem",
    },
    fontWeight: 600,
    color: "var(--text, #333)",
    flex: 1,
    minWidth: 0,
    maxWidth: {
      default: 200,
      "@media (max-width: 768px)": 160,
    },
  },
  creatorWrapper: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  creator: {
    margin: 0,
    fontSize: {
      default: "var(--fontSize-base)",
      "@media (max-width: 768px)": "0.85rem",
    },
    color: "var(--textSecondary, #666)",
    maxWidth: {
      default: 80,
      "@media (max-width: 768px)": 60,
    },
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  avatar: {
    width: {
      default: 32,
      "@media (max-width: 768px)": 28,
    },
    height: {
      default: 32,
      "@media (max-width: 768px)": 28,
    },
    borderRadius: "50%",
    flexShrink: 0,
  },
});
