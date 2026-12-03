import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidWindowFrame, type DesktopWindowFrame } from "./desktopWindowState";

export const DESKTOP_BROWSER_STATE_FILE = "browser-state.json";
export const DEFAULT_NOLO_BROWSER_URL = "https://www.douyin.com/";
export const DEFAULT_NOLO_BROWSER_FRAME: DesktopWindowFrame = {
  x: 120,
  y: 80,
  width: 1180,
  height: 820,
};

export type PersistedBrowserState = {
  lastUrl?: string;
  frame?: DesktopWindowFrame;
};

export function isPersistableBrowserUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function readPersistedBrowserState(channelDir: string): PersistedBrowserState {
  try {
    const statePath = join(channelDir, DESKTOP_BROWSER_STATE_FILE);
    if (!existsSync(statePath)) return {};
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object") return {};
    const record = raw as { lastUrl?: unknown; frame?: unknown };
    return {
      ...(isPersistableBrowserUrl(record.lastUrl) ? { lastUrl: record.lastUrl.trim() } : {}),
      ...(isValidWindowFrame(record.frame) ? { frame: record.frame } : {}),
    };
  } catch {
    return {};
  }
}

function writePersistedBrowserState(channelDir: string, next: PersistedBrowserState): void {
  try {
    mkdirSync(channelDir, { recursive: true });
    writeFileSync(
      join(channelDir, DESKTOP_BROWSER_STATE_FILE),
      JSON.stringify(next, null, 2),
      "utf8",
    );
  } catch (error) {
    console.warn("[desktop] failed to save browser state", error);
  }
}

export function readLastBrowserUrl(channelDir: string): string | null {
  return readPersistedBrowserState(channelDir).lastUrl ?? null;
}

export function saveLastBrowserUrl(channelDir: string, url: string): void {
  if (!isPersistableBrowserUrl(url)) return;
  const current = readPersistedBrowserState(channelDir);
  writePersistedBrowserState(channelDir, {
    ...current,
    lastUrl: url.trim(),
  });
}

export function resolveInitialBrowserFrame(channelDir: string): DesktopWindowFrame {
  return readPersistedBrowserState(channelDir).frame ?? DEFAULT_NOLO_BROWSER_FRAME;
}

export function saveBrowserWindowFrame(
  channelDir: string,
  frame?: DesktopWindowFrame,
): void {
  if (!isValidWindowFrame(frame)) return;
  const current = readPersistedBrowserState(channelDir);
  writePersistedBrowserState(channelDir, {
    ...current,
    frame,
  });
}

export function resolveInitialBrowserUrl(
  channelDir: string,
  targetUrl?: string,
): string {
  if (isPersistableBrowserUrl(targetUrl)) return targetUrl.trim();
  return readLastBrowserUrl(channelDir) ?? DEFAULT_NOLO_BROWSER_URL;
}
