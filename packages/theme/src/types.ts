export type ThemeMode = "system" | "light" | "dark";
export type ResolvedThemeMode = "light" | "dark";
export type ThemeDensity = "compact" | "spacious";

export type ThemeName =
  | "nature"
  | "catppuccin"
  | "trail"
  | "wave"
  | "iris"
  | "rose"
  | "mono";

export type FontPreset = "system" | "hei" | "song" | "kai" | "fang-song";

export interface ThemePaletteMeta {
  readonly radiusBoost?: number;
  readonly motionEase?: string;
}

export interface PaletteModeTokens {
  readonly primary: string;
  readonly primaryLight: string;
  readonly primaryDark: string;
  readonly primaryGradient: string;
  readonly primaryGhost: string;
  readonly primaryHover: string;
  readonly borderAccent: string;
  readonly success: string;
  readonly warning: string;
  readonly info: string;
  readonly error: string;
  readonly background: string;
  readonly backgroundSecondary: string;
  readonly backgroundTertiary: string;
  readonly backgroundGhost: string;
  readonly backgroundHover: string;
  readonly backgroundSelected: string;
  readonly backgroundElevated: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly textTertiary: string;
  readonly textQuaternary: string;
  readonly textLight: string;
  readonly placeholder: string;
  readonly border: string;
  readonly borderLight: string;
  readonly borderHover: string;
  readonly messageBackground: string;
  readonly codeBackground: string;
  readonly shadowLight: string;
  readonly shadowMedium: string;
  readonly shadowHeavy: string;
  readonly textHeading?: string;
  readonly textOnPrimary: string;
  readonly accentTrail?: string;
  readonly accentMoss?: string;
  readonly accentTrailGhost?: string;
  readonly accentMossGhost?: string;
}

export interface ThemePalette {
  readonly meta?: ThemePaletteMeta;
  readonly light: PaletteModeTokens;
  readonly dark: PaletteModeTokens;
}

export interface SemanticColorTokens {
  readonly bg: {
    readonly canvas: string;
    readonly subtle: string;
    readonly muted: string;
    readonly elevated: string;
    readonly hover: string;
    readonly selected: string;
    readonly ghost: string;
    readonly card: string;
    readonly code: string;
    readonly inset: string;
  };
  readonly surface: {
    readonly default: string;
    readonly raised: string;
    readonly elevated: string;
    readonly panel: string;
    readonly card: string;
    readonly inset: string;
    readonly code: string;
    readonly interactive: string;
    readonly interactiveHover: string;
  };
  readonly text: {
    readonly primary: string;
    readonly secondary: string;
    readonly muted: string;
    readonly subtle: string;
    readonly faint: string;
    readonly heading: string;
    readonly placeholder: string;
    readonly onAccent: string;
    readonly disabled: string;
  };
  readonly border: {
    readonly default: string;
    readonly subtle: string;
    readonly faint: string;
    readonly strong: string;
    readonly muted: string;
    readonly accent: string;
  };
  readonly accent: {
    readonly primary: string;
    readonly light: string;
    readonly dark: string;
    readonly soft: string;
    readonly ghost: string;
    readonly hover: string;
    readonly gradient: string;
    readonly border: string;
    readonly rgb: string;
    readonly focusRing: string;
    readonly selectionBg: string;
  };
  readonly status: {
    readonly success: string;
    readonly warning: string;
    readonly info: string;
    readonly error: string;
    readonly successGhost: string;
    readonly warningGhost: string;
    readonly infoGhost: string;
    readonly errorGhost: string;
  };
  readonly shadow: {
    readonly light: string;
    readonly medium: string;
    readonly heavy: string;
    readonly sm: string;
    readonly md: string;
    readonly lg: string;
  };
}

export interface RadiusTokens {
  readonly xs: number;
  readonly sm: number;
  readonly md: number;
  readonly lg: number;
  readonly xl: number;
  readonly full: number;
}

export interface SpaceTokens {
  readonly 0: number;
  readonly 1: number;
  readonly 2: number;
  readonly 3: number;
  readonly 4: number;
  readonly 5: number;
  readonly 6: number;
  readonly 7: number;
  readonly 8: number;
  readonly 10: number;
  readonly 12: number;
  readonly 14: number;
  readonly 16: number;
  readonly 20: number;
  readonly 24: number;
}

export interface FontTokens {
  readonly preset: FontPreset;
  readonly sans: string;
  readonly mono: string;
  readonly cssVariables: Readonly<Record<string, string>>;
}

export interface MotionTokens {
  readonly ease: string;
  readonly duration: string;
  readonly durationSlow: string;
}

export interface ResolvedTheme {
  readonly name: string;
  readonly mode: ThemeMode;
  readonly resolvedMode: ResolvedThemeMode;
  readonly isDark: boolean;
  readonly density: ThemeDensity;
  readonly fontPreset: FontPreset;
  readonly colors: SemanticColorTokens;
  readonly palette: PaletteModeTokens;
  readonly radius: RadiusTokens;
  readonly space: SpaceTokens;
  readonly font: FontTokens;
  readonly motion: MotionTokens;
}

export interface ResolveThemeOptions {
  readonly name?: string;
  readonly mode?: ThemeMode;
  readonly systemPrefersDark?: boolean;
  readonly density?: ThemeDensity;
  readonly fontPreset?: string;
  readonly customPalettes?: Readonly<Record<string, ThemePalette>>;
}

export interface ToCssVariablesOptions {
  /** Prefix prepended to variable names (default `"nolo"` → `--nolo-bg`). Pass `""` for unprefixed `--bg`. */
  readonly prefix?: string;
}

export interface GenerateThemeCssOptions {
  readonly name?: string;
  readonly density?: ThemeDensity;
  readonly fontPreset?: string;
  readonly prefix?: string;
  readonly lightSelector?: string;
  readonly darkSelector?: string;
  readonly includeSystemMediaQuery?: boolean;
  readonly includeHighContrastMediaQuery?: boolean;
  readonly includeColorScheme?: boolean;
  readonly customPalettes?: Readonly<Record<string, ThemePalette>>;
}

export interface ThemeBootstrapScriptOptions {
  /** Storage key for persisted ThemeMode (default `"nolo-theme-mode"`). */
  readonly storageKey?: string;
  /** Root element attribute for resolved light/dark mode (default `"data-theme"`). */
  readonly attribute?: string;
  /** Default mode when storage is empty or invalid (default `"system"`). */
  readonly defaultMode?: ThemeMode;
  /** Optional storage key for persisted theme preset name. */
  readonly themeNameStorageKey?: string;
  /** Optional root attribute for persisted theme preset name (default `"data-theme-name"` when `themeNameStorageKey` is set). */
  readonly themeNameAttribute?: string;
  /** Optional default theme preset name. */
  readonly defaultThemeName?: string;
  /** Whether to also set `document.documentElement.style.colorScheme` (default `true`). */
  readonly setColorScheme?: boolean;
}

export interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem?(key: string, value: string): void;
}

export interface CreateThemeStoreOptions extends ResolveThemeOptions {
  readonly storage?: ThemeStorageLike | null;
  readonly storageKey?: string;
  readonly themeNameStorageKey?: string;
  readonly densityStorageKey?: string;
  readonly fontPresetStorageKey?: string;
}

export interface ThemeStore {
  getState(): ResolvedTheme;
  getServerSnapshot(): ResolvedTheme;
  setMode(mode: ThemeMode): void;
  setName(name: string): void;
  setDensity(density: ThemeDensity): void;
  setFontPreset(preset: string): void;
  setSystemPrefersDark(isDark: boolean): void;
  toggleMode(): void;
  subscribe(listener: () => void): () => void;
}
