export const DESKTOP_DOCK_ACTIONS = {
  show: "dock:show",
  browser: "dock:browser",
} as const;

const MAX_NOTIFICATION_TITLE_CHARS = 160;
const MAX_NOTIFICATION_BODY_CHARS = 500;
const MAX_DOCK_BADGE_CHARS = 16;

type UtilsLike = {
  showNotification?: (options: {
    title: string;
    body?: string;
    subtitle?: string;
    silent?: boolean;
  }) => unknown;
  onNotificationClick?: (callback: (event: unknown) => void) => () => void;
};

type DockLike = {
  isSupported?: () => boolean;
  setBadge?: (label: string) => boolean;
  setProgress?: (progress: number | null) => boolean;
  setMenu?: (menu: Array<Record<string, unknown>> | null) => boolean;
  on?: (name: "dock-menu-clicked", handler: (event: unknown) => void) => void;
};

export type DesktopNotificationsAndDockHandle = {
  handleHostMessage: (detail: Record<string, unknown>) => boolean;
  dispose: () => void;
};

function boundedString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
}

export function normalizeDockProgress(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

export function setupDesktopNotificationsAndDock(options: {
  electrobunApi: {
    Utils?: UtilsLike;
    Dock?: DockLike;
  };
  disabled?: boolean;
  onFocusMainWindow: () => void;
  onOpenBrowser: () => void;
}): DesktopNotificationsAndDockHandle {
  if (options.disabled) {
    return {
      handleHostMessage: () => false,
      dispose: () => {},
    };
  }

  const utils = options.electrobunApi.Utils;
  const dock = options.electrobunApi.Dock;

  let unsubscribeNotificationClick: (() => void) | undefined;
  if (typeof utils?.onNotificationClick === "function") {
    try {
      unsubscribeNotificationClick = utils.onNotificationClick(() => {
        options.onFocusMainWindow();
      });
    } catch (error) {
      console.warn("[desktop] failed to subscribe to notification clicks", error);
    }
  }

  const dockSupported = typeof dock?.isSupported === "function" ? dock.isSupported() : false;
  if (dockSupported) {
    try {
      dock?.setMenu?.([
        { label: "Show Nolo", action: DESKTOP_DOCK_ACTIONS.show },
        { label: "Open Nolo Browser", action: DESKTOP_DOCK_ACTIONS.browser },
      ]);
      dock?.on?.("dock-menu-clicked", (event) => {
        const action = (event as { data?: { action?: string } })?.data?.action;
        if (action === DESKTOP_DOCK_ACTIONS.show) {
          options.onFocusMainWindow();
          return;
        }
        if (action === DESKTOP_DOCK_ACTIONS.browser) {
          options.onOpenBrowser();
        }
      });
    } catch (error) {
      console.warn("[desktop] failed to configure macOS Dock menu", error);
    }
  }

  const handleHostMessage = (detail: Record<string, unknown>): boolean => {
    if (detail.type === "nolo-desktop-notify") {
      const title = boundedString(detail.title, MAX_NOTIFICATION_TITLE_CHARS);
      if (!title || typeof utils?.showNotification !== "function") return true;
      const body = boundedString(detail.body, MAX_NOTIFICATION_BODY_CHARS);
      const subtitle = boundedString(detail.subtitle, MAX_NOTIFICATION_TITLE_CHARS);
      try {
        utils.showNotification({
          title,
          ...(body ? { body } : {}),
          ...(subtitle ? { subtitle } : {}),
          ...(typeof detail.silent === "boolean" ? { silent: detail.silent } : {}),
        });
      } catch (error) {
        console.warn("[desktop] showNotification failed", error);
      }
      return true;
    }

    if (detail.type === "nolo-desktop-dock") {
      if (!dockSupported) return true;
      try {
        if ("badge" in detail) {
          const label =
            detail.badge === null || detail.badge === ""
              ? ""
              : (boundedString(String(detail.badge), MAX_DOCK_BADGE_CHARS) ?? "");
          dock?.setBadge?.(label);
        }
        if ("progress" in detail) {
          const progress = normalizeDockProgress(detail.progress);
          if (progress !== undefined) {
            dock?.setProgress?.(progress);
          }
        }
      } catch (error) {
        console.warn("[desktop] Dock update failed", error);
      }
      return true;
    }

    return false;
  };

  let disposed = false;
  return {
    handleHostMessage,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try {
        unsubscribeNotificationClick?.();
      } catch {
        // Best-effort cleanup.
      }
      if (dockSupported) {
        try {
          dock?.setBadge?.("");
          dock?.setProgress?.(null);
        } catch {
          // Best-effort cleanup.
        }
      }
    },
  };
}
