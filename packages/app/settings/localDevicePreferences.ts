import { useSyncExternalStore } from "react";
import { DEFAULT_SIDEBAR_WIDTH } from "./layoutConstants";

const STORAGE_KEY = "nolo.device.preferences";
type DevicePreferences = Readonly<{
  sidebarWidth: number;
  desktopChromeConnectorEnabled: boolean;
}>;
const defaults: DevicePreferences = Object.freeze({
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  desktopChromeConnectorEnabled: false,
});
type DevicePreferencesStorage = Pick<Storage, "getItem" | "setItem">;

const isSidebarWidth = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export const createLocalDevicePreferences = (storage: DevicePreferencesStorage | null) => {
  const read = (): DevicePreferences => {
    try {
      const stored = storage?.getItem(STORAGE_KEY);
      if (!stored) return defaults;
      const value = JSON.parse(stored);
      return {
        sidebarWidth: isSidebarWidth(value?.sidebarWidth) ? value.sidebarWidth : defaults.sidebarWidth,
        desktopChromeConnectorEnabled: value?.desktopChromeConnectorEnabled === true,
      };
    } catch {
      return defaults;
    }
  };
  let snapshot = read();
  const listeners = new Set<() => void>();
  const update = <Key extends keyof DevicePreferences>(key: Key, value: DevicePreferences[Key]) => {
    if (snapshot[key] === value) return;
    snapshot = { ...snapshot, [key]: value };
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Keep the current preference in memory if storage is blocked or full.
    }
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setSidebarWidth: (width: number) => {
      if (isSidebarWidth(width)) update("sidebarWidth", width);
    },
    setDesktopChromeConnectorEnabled: (enabled: boolean) => {
      if (typeof enabled === "boolean") update("desktopChromeConnectorEnabled", enabled);
    },
  };
};

const readBrowserStorage = (): DevicePreferencesStorage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

// Initialized lazily in the browser; SSR never reads or mutates a process-wide preference.
let browserPreferences: ReturnType<typeof createLocalDevicePreferences> | undefined;
const getBrowserPreferences = () => {
  if (typeof window === "undefined") return undefined;
  return browserPreferences ??= createLocalDevicePreferences(readBrowserStorage());
};
const subscribe = (listener: () => void) => getBrowserPreferences()?.subscribe(listener) ?? (() => {});

export const useSidebarWidth = () => useSyncExternalStore(
  subscribe,
  () => getBrowserPreferences()?.getSnapshot().sidebarWidth ?? defaults.sidebarWidth,
  () => defaults.sidebarWidth,
);
export const setSidebarWidth = (width: number) => getBrowserPreferences()?.setSidebarWidth(width);

export const useDesktopChromeConnectorEnabled = () => useSyncExternalStore(
  subscribe,
  () => getBrowserPreferences()?.getSnapshot().desktopChromeConnectorEnabled ?? defaults.desktopChromeConnectorEnabled,
  () => defaults.desktopChromeConnectorEnabled,
);
export const setDesktopChromeConnectorEnabled = (enabled: boolean) =>
  getBrowserPreferences()?.setDesktopChromeConnectorEnabled(enabled);
