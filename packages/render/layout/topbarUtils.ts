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

export interface TopBarProps {
  toggleSidebar?: () => void;
  isSidebarOpen?: boolean;
  hasRail?: boolean;
}

export const formatObjectAssistantShortcutHint = (isMac: boolean): string =>
  isMac ? "⌘J" : "Ctrl+J";

export const formatObjectAssistantTooltip = (
  label: string,
  isMac: boolean,
): string => `${label} (${formatObjectAssistantShortcutHint(isMac)})`;

export const getObjectAssistantLabels = (
  t: (key: string, fallback?: string) => string,
  type: ContentKeyType,
  isMac = false,
) => {
  let open: string;
  let hide: string;

  switch (type) {
    case "app":
      open = t("showAppAssistant", "打开应用 AI");
      hide = t("hideAppAssistant", "隐藏应用 AI");
      break;
    case "page":
      open = t("showDocAssistant", "打开文档 AI");
      hide = t("hideDocAssistant", "隐藏文档 AI");
      break;
    case "meta":
      open = t("showTableAssistant", "打开表格 AI");
      hide = t("hideTableAssistant", "隐藏表格 AI");
      break;
    case "image":
      open = t("showImageAssistant", "打开图片 AI");
      hide = t("hideImageAssistant", "隐藏图片 AI");
      break;
    case "file":
      open = t("showFileAssistant", "打开文件 AI");
      hide = t("hideFileAssistant", "隐藏文件 AI");
      break;
    default:
      open = t("showAssistant", "打开页面 AI");
      hide = t("hideAssistant", "隐藏页面 AI");
      break;
  }

  const shortcutHint = formatObjectAssistantShortcutHint(isMac);
  return {
    open,
    hide,
    shortcutHint,
    openTooltip: formatObjectAssistantTooltip(open, isMac),
    hideTooltip: formatObjectAssistantTooltip(hide, isMac),
  };
};

/** 判断是否 Mac，用于快捷键提示 */
export const useIsMac = (): boolean =>
  useMemo(
    () =>
      typeof window !== "undefined" &&
      /Mac|iPod|iPhone|iPad/.test(window.navigator?.platform ?? ""),
    []
  );

/** 纯函数：根据路由中的 pageKey 推断当前内容类型 */
export const getContentKeyType = (
  pageKey?: string,
  pageType?: string,
  appKey?: string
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

