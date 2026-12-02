import {
  DEFAULT_FONT_PRESET,
  DEFAULT_THEME_NAME,
  SYSTEM_DARK_MEDIA_QUERY,
  normalizeThemeName,
  readStoredFontPreset,
  readStoredThemeDensity,
  readStoredThemeMode,
  readStoredThemeName,
  resolveThemeModeIsDark,
  type ThemeDensity,
  type ThemeMode,
  type ThemeStorageLike,
} from "@nolo/theme";

export type { ThemeDensity, ThemeMode };
export {
  SYSTEM_DARK_MEDIA_QUERY,
  normalizeThemeName,
  readStoredFontPreset,
  readStoredThemeDensity,
  readStoredThemeMode,
  readStoredThemeName,
  resolveThemeModeIsDark,
};

export function resolveThemeModePreload({
  storage,
  systemPrefersDark,
}: {
  storage: ThemeStorageLike | null | undefined;
  systemPrefersDark: boolean;
}): { themeMode: ThemeMode; isDark: boolean } {
  const themeMode = readStoredThemeMode(storage);

  return {
    themeMode,
    isDark: resolveThemeModeIsDark(themeMode, systemPrefersDark),
  };
}

/** One read boundary for device appearance: shared by first-paint state and future Owner. */
export const resolveDeviceAppearancePreload = ({
  storage,
  systemPrefersDark,
}: {
  storage: ThemeStorageLike | null | undefined;
  systemPrefersDark: boolean;
}) => ({
  ...resolveThemeModePreload({ storage, systemPrefersDark }),
  themeName: readStoredThemeName(storage) ?? DEFAULT_THEME_NAME,
  density: readStoredThemeDensity(storage) ?? "compact",
  fontPreset: readStoredFontPreset(storage) ?? DEFAULT_FONT_PRESET,
});
