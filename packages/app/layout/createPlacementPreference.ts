// app/layout/createPlacementPreference.ts — Shared local-first & SSR-safe placement preference store.
import { useSyncExternalStore } from "react";

export type PanelPlacement = "start" | "end";

export function createPlacementPreference(
  storageKey: string,
  defaultPlacement: PanelPlacement
) {
  const alternatePlacement: PanelPlacement = defaultPlacement === "start" ? "end" : "start";
  const listeners = new Set<() => void>();
  let version = 0;
  let cachedPlacement: PanelPlacement = defaultPlacement;
  let hydrated = false;

  const normalize = (raw: unknown): PanelPlacement =>
    raw === alternatePlacement ? alternatePlacement : defaultPlacement;

  const hydrate = (): void => {
    if (hydrated) return;
    hydrated = true;
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      cachedPlacement = normalize(raw);
    } catch {
      /* ignore storage read error */
    }
  };

  const persist = (): void => {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(storageKey, cachedPlacement);
    } catch {
      /* storage full / blocked — keep in-memory only */
    }
  };

  const notify = (): void => {
    version += 1;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* subscriber errors must not break mutators */
      }
    }
  };

  const set = (placement: PanelPlacement): void => {
    hydrate();
    const normalized = normalize(placement);
    if (cachedPlacement === normalized) return;
    cachedPlacement = normalized;
    persist();
    notify();
  };

  const getSnapshot = (): number => {
    hydrate();
    return version;
  };

  const get = (): PanelPlacement => {
    hydrate();
    return cachedPlacement;
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const usePlacement = (): PanelPlacement =>
    useSyncExternalStore(subscribe, get, () => defaultPlacement);

  const resetForTests = (options?: { resetHydrated?: boolean }): void => {
    cachedPlacement = defaultPlacement;
    hydrated = !options?.resetHydrated;
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        /* ignore */
      }
    }
    notify();
  };

  return { normalize, set, getSnapshot, get, usePlacement, resetForTests };
}
