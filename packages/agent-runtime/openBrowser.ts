import { spawn } from "node:child_process";

/**
 * Open a URL in the system default browser (macOS / Windows / Linux).
 * Shared across CLI auth commands and desktop-runtime OAuth handlers.
 */
export const defaultOpenBrowser = async (url: string): Promise<boolean> => {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args =
    process.platform === "win32"
      ? ["/c", "start", "", url.replace(/&/g, "^&")]
      : [url];

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
};
