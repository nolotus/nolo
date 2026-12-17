// Zero-DOM-dependency React 19 / SSR / React Native bindings for @nolo/theme.
// Depends only on `react` (no `react-dom`, no top-level DOM access).

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  SYSTEM_DARK_MEDIA_QUERY,
  THEME_STORAGE_KEYS,
  createThemeStore,
} from "./core";
import type {
  FontPreset,
  FontTokens,
  RadiusTokens,
  ResolvedTheme,
  ResolvedThemeMode,
  SemanticColorTokens,
  SpaceTokens,
  ThemeDensity,
  ThemeMode,
  ThemePalette,
  ThemeStorageLike,
  ThemeStore,
} from "./types";

const defaultFallbackStore: ThemeStore = createThemeStore();

export const ThemeContext = createContext<ThemeStore | null>(null);

export interface ThemeProviderProps {
  /** Optional external store for shared state or custom RN/Electrobun bridges. */
  store?: ThemeStore;
  /** Theme preset name (canonical or alias, default `"nature"`). */
  name?: string;
  /** Requested mode (`"system" | "light" | "dark"`, default `"system"`). */
  mode?: ThemeMode;
  /** Explicit system dark preference (e.g. SSR hint or React Native `useColorScheme() === "dark"`). */
  systemPrefersDark?: boolean;
  /** UI density (`"compact" | "spacious"`, default `"compact"`). */
  density?: ThemeDensity;
  /** Font preset (`"system" | "hei" | "song" | "kai" | "fang-song"`, default `"hei"`). */
  fontPreset?: string;
  /** Optional custom brand palettes keyed by theme name. */
  customPalettes?: Readonly<Record<string, ThemePalette>>;
  /** Optional persistence adapter (safe to omit on SSR / RN). */
  storage?: ThemeStorageLike | null;
  /** Storage key for mode persistence (default `"nolo-theme-mode"`). */
  storageKey?: string;
  /** Root attribute synchronized on Web when `syncDom` is enabled (default `"data-theme"`). */
  attribute?: string;
  /** Sync `document.documentElement` attribute & `colorScheme` on Web (default `true`; no-op in SSR/RN). */
  syncDom?: boolean;
  /** Subscribe to `window.matchMedia('(prefers-color-scheme: dark)')` on Web (default `true`; no-op in SSR/RN). */
  listenSystem?: boolean;
  children?: ReactNode;
}

export interface UseThemeResult {
  readonly theme: ResolvedTheme;
  readonly tokens: ResolvedTheme;
  readonly colors: SemanticColorTokens;
  readonly radius: RadiusTokens;
  readonly space: SpaceTokens;
  readonly font: FontTokens;
  readonly name: string;
  readonly mode: ThemeMode;
  readonly resolvedMode: ResolvedThemeMode;
  readonly isDark: boolean;
  readonly density: ThemeDensity;
  readonly fontPreset: FontPreset;
  readonly setMode: (mode: ThemeMode) => void;
  readonly setName: (name: string) => void;
  readonly setDensity: (density: ThemeDensity) => void;
  readonly setFontPreset: (preset: string) => void;
  readonly setSystemPrefersDark: (isDark: boolean) => void;
  readonly toggleMode: () => void;
}

function resolveDefaultWebStorage(
  explicitStorage: ThemeStorageLike | null | undefined,
): ThemeStorageLike | null {
  if (explicitStorage !== undefined) return explicitStorage;
  if (typeof globalThis !== "undefined") {
    try {
      const maybeStorage = (globalThis as { localStorage?: ThemeStorageLike }).localStorage;
      if (maybeStorage && typeof maybeStorage.getItem === "function") {
        return maybeStorage;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function ThemeProvider({
  store: externalStore,
  name,
  mode,
  systemPrefersDark,
  density,
  fontPreset,
  customPalettes,
  storage,
  storageKey = THEME_STORAGE_KEYS.mode,
  attribute = "data-theme",
  syncDom = true,
  listenSystem = true,
  children,
}: ThemeProviderProps) {
  const internalStoreRef = useRef<ThemeStore | null>(null);
  if (!externalStore && !internalStoreRef.current) {
    internalStoreRef.current = createThemeStore({
      name,
      mode,
      systemPrefersDark,
      density,
      fontPreset,
      customPalettes,
      storage: resolveDefaultWebStorage(storage),
      storageKey,
    });
  }

  const activeStore = externalStore ?? internalStoreRef.current!;

  // Sync controlled props into internal store ONLY when a prop actually changes after mount
  const prevPropsRef = useRef({ name, mode, density, fontPreset });
  useEffect(() => {
    const prev = prevPropsRef.current;
    prevPropsRef.current = { name, mode, density, fontPreset };
    if (externalStore) return;
    if (name !== undefined && name !== prev.name) activeStore.setName(name);
    if (mode !== undefined && mode !== prev.mode) activeStore.setMode(mode);
    if (density !== undefined && density !== prev.density) activeStore.setDensity(density);
    if (fontPreset !== undefined && fontPreset !== prev.fontPreset) {
      activeStore.setFontPreset(fontPreset);
    }
  }, [activeStore, externalStore, name, mode, density, fontPreset]);

  useEffect(() => {
    if (systemPrefersDark !== undefined) {
      activeStore.setSystemPrefersDark(systemPrefersDark);
    }
  }, [activeStore, systemPrefersDark]);

  // Web matchMedia subscription (safe no-op on SSR and React Native)
  useEffect(() => {
    if (!listenSystem || systemPrefersDark !== undefined) return;
    const win =
      typeof globalThis !== "undefined"
        ? (globalThis as {
            matchMedia?: (query: string) => {
              matches: boolean;
              addEventListener?: (type: string, cb: (e: { matches: boolean }) => void) => void;
              removeEventListener?: (type: string, cb: (e: { matches: boolean }) => void) => void;
              addListener?: (cb: (e: { matches: boolean }) => void) => void;
              removeListener?: (cb: (e: { matches: boolean }) => void) => void;
            };
          })
        : undefined;

    if (!win || typeof win.matchMedia !== "function") return;
    let mql: ReturnType<NonNullable<typeof win.matchMedia>> | null | undefined;
    try {
      mql = win.matchMedia(SYSTEM_DARK_MEDIA_QUERY);
    } catch {
      return;
    }
    if (!mql) return;
    activeStore.setSystemPrefersDark(Boolean(mql.matches));

    const handleChange = (event: { matches: boolean }) => {
      activeStore.setSystemPrefersDark(Boolean(event.matches));
    };

    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", handleChange);
      return () => mql.removeEventListener?.("change", handleChange);
    }
    if (typeof mql.addListener === "function") {
      mql.addListener(handleChange);
      return () => mql.removeListener?.(handleChange);
    }
    return undefined;
  }, [activeStore, listenSystem, systemPrefersDark]);

  const snapshot = useSyncExternalStore(
    activeStore.subscribe,
    activeStore.getState,
    activeStore.getServerSnapshot,
  );

  // Sync root element attribute & color-scheme on Web (safe no-op on SSR and React Native)
  useEffect(() => {
    if (!syncDom) return;
    const doc =
      typeof globalThis !== "undefined"
        ? (globalThis as {
            document?: {
              documentElement?: {
                setAttribute(name: string, value: string): void;
                style?: { colorScheme?: string };
              };
            };
          }).document
        : undefined;
    const root = doc?.documentElement;
    if (!root) return;
    const safeAttr = attribute.trim() || "data-theme";
    try {
      root.setAttribute(safeAttr, snapshot.resolvedMode);
    } catch {
      // Ignore invalid attribute name in non-standard DOM hosts
    }
    if (root.style) {
      try {
        root.style.colorScheme = snapshot.resolvedMode;
      } catch {
        // Ignore read-only style in restricted DOM hosts
      }
    }
  }, [syncDom, attribute, snapshot.resolvedMode]);

  return React.createElement(ThemeContext.Provider, { value: activeStore }, children);
}

/**
 * Subscribe to the active `@nolo/theme` store and return both resolved tokens
 * and state mutators (`setMode`, `toggleMode`, `setName`, `setDensity`, `setFontPreset`).
 */
export function useTheme(): UseThemeResult {
  const store = useContext(ThemeContext) ?? defaultFallbackStore;
  const theme = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getServerSnapshot,
  );

  return useMemo<UseThemeResult>(
    () => ({
      theme,
      tokens: theme,
      colors: theme.colors,
      radius: theme.radius,
      space: theme.space,
      font: theme.font,
      name: theme.name,
      mode: theme.mode,
      resolvedMode: theme.resolvedMode,
      isDark: theme.isDark,
      density: theme.density,
      fontPreset: theme.fontPreset,
      setMode: store.setMode,
      setName: store.setName,
      setDensity: store.setDensity,
      setFontPreset: store.setFontPreset,
      setSystemPrefersDark: store.setSystemPrefersDark,
      toggleMode: store.toggleMode,
    }),
    [theme, store],
  );
}

/**
 * Convenience hook returning the resolved `ResolvedTheme` token object directly.
 * Works identically in Web, Electrobun, SSR, and React Native `StyleSheet`.
 */
export function useThemeTokens(): ResolvedTheme {
  const store = useContext(ThemeContext) ?? defaultFallbackStore;
  return useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getServerSnapshot,
  );
}
