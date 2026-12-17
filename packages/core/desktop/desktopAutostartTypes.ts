export type DesktopAutostartPlatform = "darwin" | "win32" | "linux" | "unsupported";

export type DesktopAutostartChannel = "stable" | "canary" | "dev";

export type DesktopAutostartUnsupportedReason =
  | "dev-build"
  | "unsupported-platform"
  | "missing-launcher";

export type DesktopAutostartStatus = {
  supported: boolean;
  enabled: boolean;
  startMinimized: boolean;
  platform: DesktopAutostartPlatform;
  channel: DesktopAutostartChannel;
  targetPath: string | null;
  entryPath: string | null;
  reason?: DesktopAutostartUnsupportedReason;
};

export type DesktopAutostartUpdateInput = {
  enabled: boolean;
  startMinimized?: boolean;
};

export type DesktopAutostartUpdateResult =
  | {
      ok: true;
      status: DesktopAutostartStatus;
    }
  | {
      ok: false;
      status: DesktopAutostartStatus;
      error: string;
    };

export type DesktopStartupFlags = {
  autostart: boolean;
  startMinimized: boolean;
};

export const DESKTOP_AUTOSTART_FLAG = "--autostart";
export const DESKTOP_START_MINIMIZED_FLAG = "--start-minimized";

export function parseDesktopStartupFlags(argv: readonly string[]): DesktopStartupFlags {
  let autostart = false;
  let startMinimized = false;
  for (const arg of argv) {
    if (arg === DESKTOP_AUTOSTART_FLAG) {
      autostart = true;
    } else if (arg === DESKTOP_START_MINIMIZED_FLAG) {
      startMinimized = true;
    }
  }
  return { autostart, startMinimized };
}
