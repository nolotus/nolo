import { useMemo } from "react";

export type ContentKeyType =
  | "app"
  | "page"
  | "meta"
  | "dialog"
  | "image"
  | "file"
  | "agent"
  | "task"
  | "other"
  | "unknown";

export const formatObjectAssistantShortcutHint = (isMac: boolean): string =>
  isMac ? "⌘J" : "Ctrl+J";

export const formatObjectAssistantTooltip = (
  label: string,
  isMac: boolean,
  customShortcutHint?: string | null,
): string => {
  const resolvedHint =
    customShortcutHint === undefined
      ? formatObjectAssistantShortcutHint(isMac)
      : customShortcutHint;
  return resolvedHint ? `${label} (${resolvedHint})` : label;
};

const OBJECT_ASSISTANT_LABEL_KEYS: Partial<
  Record<ContentKeyType, readonly [string, string, string, string]>
> = {
  app: ["showAppAssistant", "打开应用 AI", "hideAppAssistant", "隐藏应用 AI"],
  page: ["showDocAssistant", "打开文档 AI", "hideDocAssistant", "隐藏文档 AI"],
  meta: [
    "showTableAssistant",
    "打开表格 AI",
    "hideTableAssistant",
    "隐藏表格 AI",
  ],
  image: [
    "showImageAssistant",
    "打开图片 AI",
    "hideImageAssistant",
    "隐藏图片 AI",
  ],
  file: [
    "showFileAssistant",
    "打开文件 AI",
    "hideFileAssistant",
    "隐藏文件 AI",
  ],
};

const DEFAULT_ASSISTANT_LABEL_KEYS = [
  "showAssistant",
  "打开页面 AI",
  "hideAssistant",
  "隐藏页面 AI",
] as const;

export const getObjectAssistantLabels = (
  t: (key: string, fallback?: string) => string,
  type: ContentKeyType,
  isMac = false,
  customShortcutHint?: string | null,
) => {
  const [openKey, openFallback, hideKey, hideFallback] =
    OBJECT_ASSISTANT_LABEL_KEYS[type] ?? DEFAULT_ASSISTANT_LABEL_KEYS;
  const open = t(openKey, openFallback);
  const hide = t(hideKey, hideFallback);
  const shortcutHint =
    customShortcutHint === undefined
      ? formatObjectAssistantShortcutHint(isMac)
      : (customShortcutHint ?? "");
  return {
    open,
    hide,
    shortcutHint,
    openTooltip: formatObjectAssistantTooltip(open, isMac, customShortcutHint),
    hideTooltip: formatObjectAssistantTooltip(hide, isMac, customShortcutHint),
  };
};

/** 判断是否 Mac，用于快捷键提示 */
export const useIsMac = (): boolean =>
  useMemo(
    () =>
      typeof window !== "undefined" &&
      /Mac|iPod|iPhone|iPad/.test(window.navigator?.platform ?? ""),
    [],
  );

/** 纯函数：根据路由中的 pageKey 推断当前内容类型 */
export const getContentKeyType = (
  pageKey?: string,
  pageType?: string,
  appKey?: string,
): ContentKeyType => {
  if (appKey) return "app";
  if (!pageKey) return "unknown";
  if (pageType === "image") return "image";
  if (pageType === "file") return "file";
  if (pageKey.startsWith("file")) return "file";
  if (pageKey.startsWith("image")) return "image";
  if (pageKey.startsWith("page")) return "page";
  if (pageKey.startsWith("app-")) return "app";
  if (pageKey.startsWith("meta")) return "meta";
  if (pageKey.startsWith("dialog")) return "dialog";
  if (pageKey.startsWith("task")) return "task";
  if (pageKey.startsWith("agent")) return "agent";
  return "other";
};
