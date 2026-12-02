import { atom } from "nanostores";
import { useSyncExternalStore } from "react";

// Create-menu onboarding is a device preference, not account/cloud settings.
const STORAGE_KEY = "nolo:create-menu-open-count";
const MAX_COUNT = 4; // The label disappears after the fourth counted opening.
const clampCount = (value: unknown): number => {
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) && count > 0
    ? Math.min(MAX_COUNT, Math.floor(count))
    : 0;
};
const readInitialCount = (): number => {
  try {
    return typeof window !== "undefined"
      ? clampCount(window.localStorage.getItem(STORAGE_KEY))
      : 0;
  } catch {
    return 0;
  }
};

export const $createMenuOpenCount = atom<number>(readInitialCount());
const subscribe = (listener: () => void) =>
  $createMenuOpenCount.listen(() => listener());
export const getCreateMenuOpenCount = (): number => $createMenuOpenCount.get();
export const incrementCreateMenuOpenCount = (): void => {
  const current = $createMenuOpenCount.get();
  if (current >= MAX_COUNT) return;
  const next = current + 1;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    }
  } catch {
    // Storage can be blocked in embedded or private contexts; keep session state.
  }
  $createMenuOpenCount.set(next);
};
export const useCreateMenuOpenCount = (): number =>
  useSyncExternalStore(subscribe, getCreateMenuOpenCount, () => 0);
