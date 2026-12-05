import { existsSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_DESKTOP_GLOBAL_SHORTCUT = "CommandOrControl+Shift+Space";

export const DESKTOP_TRAY_ACTIONS = {
  show: "tray:show",
  browser: "tray:browser",
  openLogFolder: "tray:open-log-folder",
  toggleAlwaysOnTop: "tray:toggle-always-on-top",
  quit: "tray:quit",
} as const;

type TrayLike = {
  setMenu: (menu: Array<Record<string, unknown>>) => void;
  on: (name: "tray-clicked", handler: (event: unknown) => void) => void;
  remove: () => void;
};

type TrayCtorLike = new (opts?: {
  title?: string;
  image?: string;
  template?: boolean;
  width?: number;
  height?: number;
}) => TrayLike;

type GlobalShortcutLike = {
  register?: (accelerator: string, callback: () => void) => boolean;
  unregister?: (accelerator: string) => boolean;
};

export type DesktopTrayAndShortcutsHandle = {
  trayCreated: boolean;
  registeredShortcut: string | null;
  dispose: () => void;
};

export function resolveDesktopGlobalShortcut(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env.NOLO_DESKTOP_GLOBAL_SHORTCUT?.trim();
  if (!raw) return DEFAULT_DESKTOP_GLOBAL_SHORTCUT;
  if (/^(0|off|false|none|disabled)$/i.test(raw)) return null;
  return raw;
}

export function resolveDesktopTrayIconPath(options: {
  packagedResourcesDir: string;
  executableDir: string;
  sourceDir?: string;
}): string {
  const candidates = [
    join(options.packagedResourcesDir, "app", "public", "favicon.png"),
    join(options.packagedResourcesDir, "icon.png"),
    join(options.executableDir, "icon.png"),
    ...(options.sourceDir ? [join(options.sourceDir, "../../assets/icon.png")] : []),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "";
}

export function setupDesktopTrayAndShortcuts(options: {
  electrobunApi: {
    Tray?: TrayCtorLike;
    GlobalShortcut?: GlobalShortcutLike;
  };
  disabled?: boolean;
  env?: Record<string, string | undefined>;
  iconPath?: string;
  onShowMainWindow: () => void;
  onOpenBrowser: () => void;
  /** Linux/Windows 没有原生应用菜单，日志目录与置顶改由托盘承载。 */
  onOpenLogFolder?: () => void;
  onToggleAlwaysOnTop?: () => void;
  onQuit: () => void;
}): DesktopTrayAndShortcutsHandle {
  if (options.disabled) {
    return {
      trayCreated: false,
      registeredShortcut: null,
      dispose: () => {},
    };
  }

  let tray: TrayLike | null = null;
  let registeredShortcut: string | null = null;
  const TrayCtor = options.electrobunApi.Tray;
  const GlobalShortcut = options.electrobunApi.GlobalShortcut;

  if (typeof TrayCtor === "function") {
    try {
      tray = new TrayCtor({
        title: "Nolo",
        image: options.iconPath || "",
        template: process.platform === "darwin",
        width: 18,
        height: 18,
      });
      tray.setMenu([
        { label: "Show Nolo", action: DESKTOP_TRAY_ACTIONS.show },
        { label: "Open Nolo Browser", action: DESKTOP_TRAY_ACTIONS.browser },
        { type: "divider" },
        { label: "Open Log Folder", action: DESKTOP_TRAY_ACTIONS.openLogFolder },
        {
          label: "Toggle Always on Top",
          action: DESKTOP_TRAY_ACTIONS.toggleAlwaysOnTop,
        },
        { type: "divider" },
        { label: "Quit Nolo", action: DESKTOP_TRAY_ACTIONS.quit },
      ]);
      tray.on("tray-clicked", (event) => {
        const action = (event as { data?: { action?: string } })?.data?.action;
        if (!action || action === DESKTOP_TRAY_ACTIONS.show) {
          options.onShowMainWindow();
          return;
        }
        if (action === DESKTOP_TRAY_ACTIONS.browser) {
          options.onOpenBrowser();
          return;
        }
        if (action === DESKTOP_TRAY_ACTIONS.openLogFolder) {
          options.onOpenLogFolder?.();
          return;
        }
        if (action === DESKTOP_TRAY_ACTIONS.toggleAlwaysOnTop) {
          options.onToggleAlwaysOnTop?.();
          return;
        }
        if (action === DESKTOP_TRAY_ACTIONS.quit) {
          options.onQuit();
        }
      });
    } catch (error) {
      console.warn("[desktop] failed to initialize system tray", error);
      tray = null;
    }
  }

  const shortcut = resolveDesktopGlobalShortcut(options.env);
  if (shortcut && typeof GlobalShortcut?.register === "function") {
    try {
      const ok = GlobalShortcut.register(shortcut, () => {
        options.onShowMainWindow();
      });
      if (ok) {
        registeredShortcut = shortcut;
        console.log(`[desktop] global shortcut registered: ${shortcut}`);
      } else {
        console.warn(`[desktop] global shortcut unavailable: ${shortcut}`);
      }
    } catch (error) {
      console.warn(`[desktop] failed to register global shortcut ${shortcut}`, error);
    }
  }

  let disposed = false;
  return {
    trayCreated: tray !== null,
    registeredShortcut,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (registeredShortcut) {
        try {
          GlobalShortcut?.unregister?.(registeredShortcut);
        } catch {
          // Best-effort cleanup.
        }
      }
      if (tray) {
        try {
          tray.remove();
        } catch {
          // Best-effort cleanup.
        }
      }
    },
  };
}
