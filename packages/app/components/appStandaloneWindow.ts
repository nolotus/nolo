export interface StandaloneWindowOptions {
  width?: number;
  height?: number;
  screenWidth?: number;
  screenHeight?: number;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 840;

export function isSafeStandaloneAppUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function buildStandaloneWindowFeatures(opts?: StandaloneWindowOptions): string {
  const sw = opts?.screenWidth ?? (typeof window !== "undefined" ? window.screen?.availWidth ?? 1440 : 1440);
  const sh = opts?.screenHeight ?? (typeof window !== "undefined" ? window.screen?.availHeight ?? 900 : 900);
  const width = Math.min(Math.max(480, Math.floor(opts?.width ?? DEFAULT_WIDTH)), Math.max(480, sw - 40));
  const height = Math.min(Math.max(480, Math.floor(opts?.height ?? DEFAULT_HEIGHT)), Math.max(480, sh - 60));
  const left = Math.max(0, Math.floor((sw - width) / 2));
  const top = Math.max(0, Math.floor((sh - height) / 2));
  return `popup=yes,noopener,noreferrer,width=${width},height=${height},left=${left},top=${top}`;
}

/**
 * Opens an owned or public Nolo App in a dedicated standalone desktop-like window
 * (paired with the App Host's `display: standalone` PWA manifest & 3-way icon parity).
 */
export function openStandaloneAppWindow(
  url: string,
  appId: string,
  opts?: StandaloneWindowOptions,
): boolean {
  if (!isSafeStandaloneAppUrl(url) || typeof window === "undefined") return false;
  const safeName = `nolo_app_${appId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40)}`;
  const win = window.open(url, safeName, buildStandaloneWindowFeatures(opts));
  return Boolean(win);
}
